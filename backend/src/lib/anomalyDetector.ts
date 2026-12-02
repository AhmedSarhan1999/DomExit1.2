import crypto from 'node:crypto';
import { getYdbClient } from './ydbClient.js';
import { telegramClient, escapeHtml } from './telegramClient.js';
import { findTelegramBindingByUser } from './telegramWorkflow.js';
import { getConfig } from './config.js';
import { logger } from './logger.js';
import { formatMskDateTime } from './dateFormat.js';

// In-Memory Fast Fallback Cache for Rate Limits
const memoryRateLimits = new Map<string, { count: number; expiresAt: number }>();

// In-Memory Alert Cooldowns (10 minutes)
const alertCooldowns = new Map<string, number>();

/**
 * 152-FZ Privacy Compliance helper:
 * Masks email address for incident logs, summaries and telemetry (e.g., a***d@e***.ru).
 */
export function maskEmail(email?: string): string {
  if (!email || typeof email !== 'string') return 'unknown_user';
  const parts = email.trim().split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const maskedLocal =
    local.length <= 2
      ? `${local.charAt(0)}*`
      : `${local.charAt(0)}***${local.charAt(local.length - 1)}`;
  const domainParts = domain.split('.');
  const maskedDomain =
    domainParts.length >= 2
      ? `${domainParts[0].charAt(0)}***.${domainParts.slice(1).join('.')}`
      : domain;
  return `${maskedLocal}@${maskedDomain}`;
}

export interface QuotaConsumeParams {
  scope: string;
  actorKey: string;
  limit: number;
  windowSec: number;
  event?: any;
}

export interface QuotaConsumeResult {
  allowed: boolean;
  currentCount: number;
  limit: number;
  remaining: number;
  resetEpochSec: number;
  retryAfterSec: number;
}

const eventQuotaMap = new WeakMap<object, QuotaConsumeResult>();

export function getLastQuotaForEvent(event?: any): QuotaConsumeResult | undefined {
  if (!event || typeof event !== 'object') return undefined;
  return eventQuotaMap.get(event);
}

export function formatRateLimitHeaders(quota?: QuotaConsumeResult): Record<string, string> {
  if (!quota) return {};
  return {
    'X-RateLimit-Limit': String(quota.limit),
    'X-RateLimit-Remaining': String(quota.remaining),
    'X-RateLimit-Reset': String(quota.resetEpochSec),
    ...(quota.allowed ? {} : { 'Retry-After': String(quota.retryAfterSec) }),
  };
}

/**
 * Distributed Rate Limiting & Quota Consumption Engine.
 * Operates on YDB table 'rate_limits' with fail-safe in-memory fallback.
 */
export async function consumeQuota(params: QuotaConsumeParams): Promise<QuotaConsumeResult> {
  const { scope, actorKey, limit, windowSec } = params;
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const bucket = Math.floor(nowSec / windowSec);
  const key = `rl:${scope}:${actorKey}:${bucket}`;
  const windowEndSec = (bucket + 1) * windowSec;
  const retryAfterSec = Math.max(1, windowEndSec - nowSec);

  let currentCount = 1;

  try {
    const ydb = getYdbClient();
    const existing = await ydb.getItem<{ id: string; count: number; expiresAt: number }>('rate_limits', key);

    if (existing && typeof existing.count === 'number') {
      currentCount = existing.count + 1;
      await ydb.putItem('rate_limits', {
        id: key,
        count: currentCount,
        scope,
        actorKey,
        expiresAt: (bucket + 2) * windowSec * 1000,
        updatedAt: new Date().toISOString(),
      });
    } else {
      currentCount = 1;
      await ydb.putItem('rate_limits', {
        id: key,
        count: 1,
        scope,
        actorKey,
        expiresAt: (bucket + 2) * windowSec * 1000,
        createdAt: new Date().toISOString(),
      });
    }
  } catch (ydbErr: any) {
    // Fail-safe In-Memory Fallback if YDB rate_limits is temporarily degraded
    logger.warn('YDB rate_limits degraded, using memory fallback', {
      meta: { error: ydbErr.message, key },
    });

    const mem = memoryRateLimits.get(key);
    if (mem && mem.expiresAt > now) {
      currentCount = mem.count + 1;
      mem.count = currentCount;
    } else {
      currentCount = 1;
      memoryRateLimits.set(key, { count: 1, expiresAt: now + windowSec * 1000 });
    }
  }

  const allowed = currentCount <= limit;
  const remaining = Math.max(0, limit - currentCount);

  const result: QuotaConsumeResult = {
    allowed,
    currentCount,
    limit,
    remaining,
    resetEpochSec: windowEndSec,
    retryAfterSec,
  };

  if (params.event && typeof params.event === 'object') {
    eventQuotaMap.set(params.event, result);
  }

  return result;
}

export interface SecurityIncidentParams {
  type: string;
  category?: 'waf_security_event' | 'pdn_breach_152fz';
  severity: 'low' | 'medium' | 'high' | 'critical';
  actorUserId?: string;
  actorRole?: string;
  actorEmail?: string;
  clientIp?: string;
  endpoint?: string;
  collection?: string;
  summary: string;
  details?: any;
  affectedRecordsCount?: number;
}

/**
 * Records a security incident in 'security_incidents' and triggers real-time Telegram alert to owner.
 */
export async function recordSecurityIncident(params: SecurityIncidentParams): Promise<void> {
  const {
    type,
    category = 'waf_security_event',
    severity,
    actorUserId = 'anonymous',
    actorRole = 'guest',
    actorEmail,
    clientIp = '',
    endpoint = '',
    collection = '',
    summary,
    details = {},
    affectedRecordsCount = 0,
  } = params;
  const maskedActorEmail = maskEmail(actorEmail);

  const now = new Date();
  const iso = now.toISOString();
  const rand = crypto.randomBytes(3).toString('hex');
  const incidentId = `inc-${Date.now()}-${rand}`;

  // 152-FZ Privacy Compliance: Hash IP address, never store raw visitor IP in incident logs
  const ipHash = clientIp
    ? crypto.createHash('sha256').update(clientIp).digest('hex').substring(0, 16)
    : 'unknown_ip';

  const isPdnBreach = category === 'pdn_breach_152fz';
  const deadline24h = isPdnBreach
    ? new Date(now.getTime() + 24 * 3600 * 1000).toISOString()
    : undefined;

  const incidentRecord: Record<string, any> = {
    id: incidentId,
    category,
    type,
    severity,
    status: 'open',
    title: summary,
    summary,
    description: typeof details === 'string' ? details : JSON.stringify(details || {}),
    details: {
      ...(typeof details === 'object' && details !== null ? details : { rawDetails: details }),
      ...(actorEmail ? { actorEmailMasked: maskedActorEmail } : {}),
    },
    actorUserId,
    actorRole,
    actorEmailMasked: maskedActorEmail,
    ipHash,
    endpoint,
    collection,
    timestamp: iso,
    createdAt: iso,
    requiresRknNotification: isPdnBreach,
    reportedToRoskomnadzor: false,
    affectedRecordsCount: isPdnBreach ? Math.max(1, affectedRecordsCount) : 0,
  };

  if (isPdnBreach) {
    incidentRecord.deadline24h = deadline24h;
  }

  try {
    const ydb = getYdbClient();
    await ydb.putItem('security_incidents', incidentRecord);

    logger.warn(`[SecurityIncident] ${severity.toUpperCase()} - ${type}: ${summary}`, {
      event: 'SECURITY_INCIDENT_RECORDED',
      meta: { incidentId, type, severity, actorUserId, endpoint },
    });
  } catch (err: any) {
    logger.error('Failed to save security incident in YDB', {
      meta: { error: err.message, incidentId },
    });
  }

  // Telegram Alert for high/critical or repeated incidents (with 10-minute cooldown)
  const isHighSeverity = severity === 'high' || severity === 'critical';
  if (isHighSeverity || severity === 'medium') {
    const cooldownKey = `${type}:${actorUserId || ipHash}`;
    const lastAlert = alertCooldowns.get(cooldownKey) || 0;
    const cooldownMs = 10 * 60 * 1000; // 10 minutes

    if (now.getTime() - lastAlert > cooldownMs) {
      alertCooldowns.set(cooldownKey, now.getTime());
      try {
        await notifyOwnerSecurityIncident(incidentRecord);
      } catch (err: any) {
        logger.warn('Failed to notify owner of security incident', { meta: { error: err.message } });
      }
    }
  }
}

/**
 * Dispatches an instant security push notification to owner's Telegram account.
 */
async function notifyOwnerSecurityIncident(incident: Record<string, any>): Promise<void> {
  try {
    if (!telegramClient.isConfigured()) return;
    const cfg = getConfig();
    const ydb = getYdbClient();

    // Find platform owner
    const users = ydb.isV2TablesEnabled()
      ? await ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'owner' })
      : await ydb.scanAll('users', 200);
    const owner = users.find((u: any) => u.role === 'owner');
    if (!owner) return;

    const binding = await findTelegramBindingByUser(owner.id);
    if (!binding || !binding.chatId || binding.notificationsEnabled === false) return;

    const severityIcon =
      incident.severity === 'critical'
        ? '🚨🚨🚨'
        : incident.severity === 'high'
        ? '🚨'
        : '⚠️';

    const text = [
      `${severityIcon} <b>РАДАР БЕЗОПАСНОСТИ DOMEXIT</b>`,
      `Уровень: <b>${escapeHtml(incident.severity.toUpperCase())}</b>`,
      `Тип: <code>${escapeHtml(incident.type)}</code>`,
      `Описание: <b>${escapeHtml(incident.summary)}</b>`,
      ``,
      `• Субъект: <code>${escapeHtml(incident.actorRole)} (${escapeHtml(incident.actorUserId)}${incident.actorEmailMasked && incident.actorEmailMasked !== 'unknown_user' ? `, ${escapeHtml(incident.actorEmailMasked)}` : ''})</code>`,
      `• Эндпоинт: <code>${escapeHtml(incident.endpoint || 'N/A')}</code>`,
      `• Время: <code>${formatMskDateTime(incident.createdAt)}</code>`,
      ``,
      `<i>Инцидент зарегистрирован в журнале аудита. Вход на портал защищен.</i>`,
    ].join('\n');

    await telegramClient.sendMessage({
      chat_id: binding.chatId,
      text,
      reply_markup: {
        inline_keyboard: [
          [{ text: '🛡 Открыть панель управления', url: `${cfg.PUBLIC_BASE_URL}/admin/dashboard` }],
        ],
      },
    });
  } catch (err: any) {
    logger.warn('Failed to dispatch Telegram security alert to owner', {
      meta: { error: err.message },
    });
  }
}
