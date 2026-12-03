import crypto from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { YcHttpEvent, YcHttpResponse } from '../types.js';

try {
  dns.setDefaultResultOrder?.('ipv4first');
} catch {
  // ignore if unsupported
}

async function postTelegramApiIpv4(
  method: string,
  payload: Record<string, any>,
  timeoutMs = 15_000
): Promise<{
  ok: boolean;
  result?: any;
  description?: string;
  statusCode?: number;
  timedOut?: boolean;
  networkError?: { code?: string; errno?: number; syscall?: string };
}> {
  const cfg = getConfig();
  const token = cfg.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !telegramClient.isConfigured()) {
    return { ok: false, description: 'Telegram bot not configured' };
  }

  const baseUrl = (cfg.TELEGRAM_API_BASE_URL?.trim() || 'https://api.telegram.org').replace(/\/+$/, '');
  const targetUrl = `${baseUrl}/bot${token}/${method}`;

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reqRef: http.ClientRequest | undefined;

    const finish = (res: {
      ok: boolean;
      result?: any;
      description?: string;
      statusCode?: number;
      timedOut?: boolean;
      networkError?: { code?: string; errno?: number; syscall?: string };
    }) => {
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(res);
      }
    };

    timer = setTimeout(() => {
      try {
        reqRef?.destroy();
      } catch {
        // ignore
      }
      finish({
        ok: false,
        timedOut: true,
        description: `Не удалось доставить в Telegram за ${Math.round(timeoutMs / 1000)} сек — проверьте доступность Telegram`,
        networkError: { code: 'ETIMEDOUT', syscall: 'request' },
      });
    }, timeoutMs);

    try {
      const parsedUrl = new URL(targetUrl);
      const isHttps = parsedUrl.protocol === 'https:';
      const postData = JSON.stringify(payload);
      const transport = isHttps ? https : http;

      const reqOptions: https.RequestOptions & { autoSelectFamily?: boolean } = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'POST',
        family: 4,
        lookup: (hostname, _options, callback) => {
          dns.lookup(hostname, { family: 4, all: false }, (err, address, family) => {
            callback(err, address, family || 4);
          });
        },
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
        ...(isHttps ? { autoSelectFamily: false } : {}),
      };

      const req = transport.request(reqOptions, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          const statusCode = res.statusCode || 0;
          let parsed: any = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            parsed = null;
          }
          if (statusCode === 200) {
            if (parsed && parsed.ok === false) {
              finish({
                ok: false,
                statusCode,
                description: parsed.description || 'Telegram API error',
              });
              return;
            }
            finish({ ok: true, result: parsed?.result, statusCode: 200 });
            return;
          }
          finish({
            ok: false,
            statusCode,
            description: parsed?.description || `Telegram API HTTP ${statusCode}`,
          });
        });
      });
      reqRef = req;

      req.on('timeout', () => {
        req.destroy();
        finish({
          ok: false,
          timedOut: true,
          description: `Не удалось доставить в Telegram за ${Math.round(timeoutMs / 1000)} сек — проверьте доступность Telegram`,
          networkError: { code: 'ETIMEDOUT', syscall: 'request' },
        });
      });

      req.on('error', (err) => {
        const e = err as NodeJS.ErrnoException;
        finish({
          ok: false,
          timedOut: e.code === 'ETIMEDOUT' || e.code === 'ESOCKETTIMEDOUT',
          description: err.message,
          networkError: { code: e.code, errno: e.errno, syscall: e.syscall },
        });
      });

      req.write(postData);
      req.end();
    } catch (err: any) {
      finish({ ok: false, description: err?.message || 'Telegram request error' });
    }
  });
}
import { json, parseBody, normalizeHeaders } from '../lib/http.js';
import { getYdbClient } from '../lib/ydbClient.js';
import { getAuthenticatedUser } from '../lib/cryptoAuth.js';
import { getConfig } from '../lib/config.js';
import { telegramClient, escapeHtml, popPendingWebhookReply } from '../lib/telegramClient.js';
import {
  findTelegramBindingByUser,
  findTelegramBindingByChat,
  assignCuratorToLot,
  transitionLotStage,
  clearUserTelegramFields,
} from '../lib/telegramWorkflow.js';
import { logger } from '../lib/logger.js';
import { consumeQuota } from '../lib/anomalyDetector.js';
import { processTelegramUpdate } from '../lib/telegramCommands.js';
import { formatMskDateTime } from '../lib/dateFormat.js';
import { sendEmail } from '../lib/emailService.js';

// In-memory replay de-duplication buffer (up to 500 recent update IDs)
const seenUpdates = new Set<number>();
const updateIdsQueue: number[] = [];

function isDuplicateUpdateL1(updateId: number): boolean {
  if (!updateId) return false;
  if (seenUpdates.has(updateId)) return true;
  seenUpdates.add(updateId);
  updateIdsQueue.push(updateId);
  if (updateIdsQueue.length > 500) {
    const oldest = updateIdsQueue.shift();
    if (oldest !== undefined) seenUpdates.delete(oldest);
  }
  return false;
}

/**
 * Distributed deduplication across serverless instances using rate_limits_v2 table.
 * TTL is 1 hour (3600_000 ms), fail-safe with L1 in-memory fallback.
 */
async function isDuplicateUpdateDistributed(updateId: number, ydb: any): Promise<boolean> {
  if (!updateId) return false;
  // 1. Fast L1 memory check
  if (isDuplicateUpdateL1(updateId)) return true;

  // 2. Distributed L2 check in YDB rate_limits
  try {
    const key = `tg_update:${updateId}`;
    const existing = await ydb.getItem('rate_limits', key).catch(() => null);
    if (existing) {
      seenUpdates.add(updateId);
      return true;
    }
    const expiresAt = Date.now() + 3600_000;
    await ydb.putItem('rate_limits', {
      id: key,
      expiresAt,
      createdAt: new Date().toISOString(),
    }).catch(() => null);
  } catch (err: any) {
    logger.warn('Distributed telegram dedupe fallback to L1 memory', { meta: { error: err.message, updateId } });
  }

  return false;
}

export async function handleTelegram(event: YcHttpEvent, subPath: string): Promise<YcHttpResponse> {
  const method = (event.httpMethod || 'GET').toUpperCase();
  const cfg = getConfig();
  const ydb = getYdbClient();

  // Normalize subPath: e.g. /api/telegram/webhook or /telegram/status
  const action = subPath.replace(/^\/(?:api\/)?telegram\/?/, '').split('?')[0].toLowerCase();

  // -------------------------------------------------------------
  // 1. PUBLIC WEBHOOK (Telegram -> Cloud Function)
  // -------------------------------------------------------------
  if (action === 'webhook') {
    if (method !== 'POST') {
      return json(event, 405, { error: 'Method Not Allowed' });
    }

    // Verify secret token from Telegram header case-insensitively
    const normHeaders = normalizeHeaders(event.headers, event.multiValueHeaders);
    const incomingSecret = (normHeaders['x-telegram-bot-api-secret-token'] || '').trim();
    const expectedSecret = cfg.TELEGRAM_WEBHOOK_SECRET?.trim() || '';

    if (
      !expectedSecret ||
      Buffer.byteLength(incomingSecret) !== Buffer.byteLength(expectedSecret)
    ) {
      logger.warn('Telegram webhook rejected: secret mismatch or empty', {
        event: 'TELEGRAM_WEBHOOK_UNAUTHORIZED',
      });
      return json(event, 403, { error: 'Forbidden: invalid webhook secret' });
    }

    const isAuthorized = crypto.timingSafeEqual(
      Buffer.from(incomingSecret),
      Buffer.from(expectedSecret)
    );
    if (!isAuthorized) {
      logger.warn('Telegram webhook rejected: secret mismatch', {
        event: 'TELEGRAM_WEBHOOK_UNAUTHORIZED',
      });
      return json(event, 403, { error: 'Forbidden: invalid webhook secret' });
    }

    const body = parseBody(event);
    if (!body || typeof body !== 'object') {
      return json(event, 200, { ok: true, skipped: 'empty_body' });
    }

    // Distributed De-duplicate update_id (L1 Memory + L2 YDB rate_limits)
    if (body.update_id && (await isDuplicateUpdateDistributed(Number(body.update_id), ydb))) {
      return json(event, 200, { ok: true, skipped: 'duplicate_update' });
    }

    // Reset any previous webhook reply
    popPendingWebhookReply();

    try {
      await processTelegramUpdate(body, ydb, cfg);
    } catch (err: any) {
      logger.error('Error processing telegram update', {
        event: 'TELEGRAM_PROCESS_ERROR',
        meta: { error: err.message },
      });
    }

    const inlineReply = popPendingWebhookReply();
    if (inlineReply && inlineReply.method) {
      return json(event, 200, inlineReply);
    }

    return json(event, 200, { ok: true });
  }

  // -------------------------------------------------------------
  // 2. REST API (Authenticated Web Client -> Server)
  // -------------------------------------------------------------
  const authUser = await getAuthenticatedUser(event);

  // GET /api/telegram/status
  if (action === 'status' && method === 'GET') {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    const binding = await findTelegramBindingByUser(authUser.id);
    const botUsername = String(cfg.TELEGRAM_BOT_USERNAME || '').replace(/^@+/, '').trim();
    const channelUrl = String(cfg.TELEGRAM_CHANNEL_URL || '').trim();
    const masterEnabled = binding?.notificationsEnabled !== false;
    const rawPrefs = binding?.preferences && typeof binding.preferences === 'object' ? binding.preferences : {};
    const preferences = {
      matchingLots: typeof rawPrefs.matchingLots === 'boolean' ? rawPrefs.matchingLots : masterEnabled,
      dealStatuses: typeof rawPrefs.dealStatuses === 'boolean' ? rawPrefs.dealStatuses : masterEnabled,
      slaReminders: typeof rawPrefs.slaReminders === 'boolean' ? rawPrefs.slaReminders : masterEnabled,
    };

    return json(event, 200, {
      configured: telegramClient.isConfigured(),
      appEnv: cfg.APP_ENV,
      botUsername,
      channelUrl,
      linked: Boolean(binding && binding.chatId),
      telegramUsername: binding?.telegramUsername || undefined,
      notificationsEnabled: masterEnabled,
      preferences,
      boundAt: binding?.boundAt || undefined,
    });
  }

  // POST /api/telegram/link-token
  if (action === 'link-token' && method === 'POST') {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    const tokenQuota = await consumeQuota({
      scope: 'telegram_link_token',
      actorKey: authUser.id,
      limit: 5,
      windowSec: 3600,
      event,
    });
    if (!tokenQuota.allowed) {
      return json(
        event,
        429,
        {
          error: 'Превышен лимит генерации токенов Telegram (максимум 5 в час).',
          retryAfter: tokenQuota.retryAfterSec,
        },
        { extraHeaders: { 'Retry-After': String(tokenQuota.retryAfterSec) } }
      );
    }

    // Generate 32-character hex token (16 bytes) so bind_<token> is 37 chars <= 64 chars
    const token = crypto.randomBytes(16).toString('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString(); // 10 minutes

    await ydb.putItem('telegram_link_tokens', {
      id: token,
      token,
      userId: authUser.id,
      userEmail: authUser.email,
      role: authUser.role,
      used: false,
      createdAt: now.toISOString(),
      expiresAt,
    });

    const botUser = String(cfg.TELEGRAM_BOT_USERNAME || '').replace(/^@+/, '').trim();
    if (!botUser) {
      return json(event, 503, {
        error: 'Telegram-бот для текущего окружения не настроен. Обратитесь к администратору.',
      });
    }
    const deepLink = `https://t.me/${botUser}?start=bind_${token}`;

    return json(event, 200, {
      success: true,
      token,
      deepLink,
      expiresInSec: 600,
      configured: telegramClient.isConfigured(),
      botUsername: botUser,
    });
  }

  // DELETE / POST /api/telegram/unlink
  if (action === 'unlink' && (method === 'POST' || method === 'DELETE')) {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    const binding = await findTelegramBindingByUser(authUser.id);
    if (binding) {
      if (binding.chatId) {
        await ydb.deleteItem('telegram_bindings', `chat:${binding.chatId}`);
      }
      await ydb.deleteItem('telegram_bindings', `user:${authUser.id}`);
    }
    await clearUserTelegramFields(ydb, authUser.id);

    return json(event, 200, { success: true });
  }

  // PATCH / POST /api/telegram/preferences
  if (action === 'preferences' && (method === 'PATCH' || method === 'POST')) {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    const body = parseBody(event) || {};
    const binding = await findTelegramBindingByUser(authUser.id);
    const prevMaster = binding?.notificationsEnabled !== false;
    const prevPrefs = binding?.preferences && typeof binding.preferences === 'object' ? binding.preferences : {};

    const nextPrefs = {
      matchingLots:
        typeof body.preferences?.matchingLots === 'boolean'
          ? body.preferences.matchingLots
          : typeof body.notificationsEnabled === 'boolean'
          ? body.notificationsEnabled
          : typeof prevPrefs.matchingLots === 'boolean'
          ? prevPrefs.matchingLots
          : prevMaster,
      dealStatuses:
        typeof body.preferences?.dealStatuses === 'boolean'
          ? body.preferences.dealStatuses
          : typeof body.notificationsEnabled === 'boolean'
          ? body.notificationsEnabled
          : typeof prevPrefs.dealStatuses === 'boolean'
          ? prevPrefs.dealStatuses
          : prevMaster,
      slaReminders:
        typeof body.preferences?.slaReminders === 'boolean'
          ? body.preferences.slaReminders
          : typeof body.notificationsEnabled === 'boolean'
          ? body.notificationsEnabled
          : typeof prevPrefs.slaReminders === 'boolean'
          ? prevPrefs.slaReminders
          : prevMaster,
    };

    const enabled =
      typeof body.notificationsEnabled === 'boolean'
        ? body.notificationsEnabled
        : nextPrefs.matchingLots || nextPrefs.dealStatuses || nextPrefs.slaReminders;

    if (binding) {
      const updated = {
        ...binding,
        notificationsEnabled: enabled,
        preferences: nextPrefs,
        updatedAt: new Date().toISOString(),
      };
      await ydb.putItem('telegram_bindings', { ...updated, id: `user:${authUser.id}` });
      if (binding.chatId) {
        await ydb.putItem('telegram_bindings', { ...updated, id: `chat:${binding.chatId}` });
      }
    }

    return json(event, 200, { success: true, notificationsEnabled: enabled, preferences: nextPrefs });
  }

  // POST /api/telegram/assign (Staff / Owner only)
  if (action === 'assign' && method === 'POST') {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    if (authUser.role !== 'owner' && authUser.role !== 'employee') {
      return json(event, 403, { error: 'Назначение доступно только сотрудникам и владельцу' });
    }

    const body = parseBody(event) || {};
    const { lotCode, employeeId } = body;

    if (!lotCode || !employeeId) {
      return json(event, 400, { error: 'Не указан lotCode или employeeId' });
    }

    try {
      const result = await assignCuratorToLot({
        lotCode,
        employeeId,
        actor: {
          id: authUser.id,
          role: authUser.role,
          name: authUser.name,
          email: authUser.email,
        },
      });
      return json(event, 200, { success: true, ...result });
    } catch (err: any) {
      return json(event, 400, { error: err.message });
    }
  }

  // POST /api/telegram/stage (Owner or assigned curator)
  if (action === 'stage' && method === 'POST') {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    const body = parseBody(event) || {};
    const { lotCode, nextStage, reason } = body;

    if (!lotCode || !nextStage) {
      return json(event, 400, { error: 'Не указан lotCode или nextStage' });
    }

    try {
      const result = await transitionLotStage({
        lotCode,
        nextStage,
        reason,
        actor: {
          id: authUser.id,
          role: authUser.role,
          name: authUser.name,
          email: authUser.email,
          assignedEmployeeId: authUser.assignedEmployeeId,
        },
      });
      return json(event, 200, { success: true, ...result });
    } catch (err: any) {
      return json(event, 400, { error: err.message });
    }
  }

  // POST /api/telegram/test (Authenticated bound user - 15s IPv4 timeout guard + email fallback)
  if (action === 'test' && method === 'POST') {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    const testQuota = await consumeQuota({
      scope: 'telegram_test_ping',
      actorKey: authUser.id,
      limit: 10,
      windowSec: 3600,
      event,
    });
    if (!testQuota.allowed) {
      return json(event, 429, { error: 'Слишком много тестовых запросов. Повторите через несколько минут.' });
    }

    const binding = await findTelegramBindingByUser(authUser.id);
    if (!binding || !binding.chatId) {
      return json(event, 400, {
        error: 'Telegram аккаунт еще не привязан. Нажмите «Подключить Telegram» в панели.',
      });
    }

    const nowMsk = formatMskDateTime(new Date());
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const sendRes = await Promise.race([
        postTelegramApiIpv4(
          'sendMessage',
          {
            chat_id: binding.chatId,
            parse_mode: 'HTML',
            text: [
              `⚡ <b>Тестовое уведомление DomExit OS</b>`,
              `Связь установлена успешно!`,
              `Окружение: <code>${escapeHtml(cfg.APP_ENV)}</code>`,
              `Время проверки: <code>${nowMsk}</code>`,
              `Пользователь: <b>${escapeHtml(authUser.email)}</b>`,
            ].join('\n'),
          },
          15_000
        ),
        new Promise<{ ok: false; description: string; timedOut: true }>((resolve) => {
          timeoutHandle = setTimeout(() => {
            resolve({
              ok: false,
              timedOut: true,
              description: 'Не удалось доставить в Telegram за 15 сек (лимит 26 сек) — проверьте доступность Telegram',
            });
          }, 16_000);
        }),
      ]);

      if (!sendRes.ok) {
        const isTimeout = Boolean((sendRes as any).timedOut);
        const netErr = (sendRes as any).networkError;
        logger.warn('Telegram test delivery failed', {
          event: 'TELEGRAM_TEST_FAIL',
          meta: {
            userId: authUser.id,
            chatId: binding.chatId,
            timedOut: isTimeout,
            code: netErr?.code,
            errno: netErr?.errno,
            syscall: netErr?.syscall,
            description: sendRes.description,
          },
        });

        let emailFallbackSent = false;
        if (authUser.email) {
          try {
            const emailRes = await sendEmail({
              to: authUser.email,
              subject: 'DomExit: резервное тестовое уведомление (Telegram недоступен)',
              html: [
                `<p>Здравствуйте!</p>`,
                `<p>Тестовое уведомление в Telegram не удалось доставить (окружение: <code>${escapeHtml(cfg.APP_ENV)}</code>, время: <code>${nowMsk}</code>).</p>`,
                `<p>Причина: ${escapeHtml(sendRes.description || 'Таймаут или недоступность Telegram API')}.</p>`,
                `<p>Ваши уведомления в личном кабинете и по email работают в штатном режиме.</p>`,
              ].join('\n'),
            });
            emailFallbackSent = Boolean(emailRes?.success);
          } catch (emailErr: any) {
            logger.warn('Telegram test email fallback failed', {
              meta: { userId: authUser.id, error: emailErr?.message },
            });
          }
        }

        const baseMsg = isTimeout
          ? 'Не удалось доставить в Telegram за 15 сек (лимит 26 сек) — проверьте доступность Telegram'
          : sendRes.description || 'Не удалось доставить уведомление в Telegram';
        const msg = emailFallbackSent ? `${baseMsg}. Отправлено резервное письмо на email.` : baseMsg;

        return json(event, isTimeout ? 504 : 502, {
          ok: false,
          success: false,
          sent: false,
          telegramDelivered: false,
          emailFallbackSent,
          error: msg,
          description: msg,
          code: isTimeout ? 'TELEGRAM_DELIVERY_TIMEOUT' : 'TELEGRAM_DELIVERY_FAILED',
        });
      }

      return json(event, 200, {
        ok: true,
        success: true,
        sent: true,
        telegramDelivered: true,
        message: 'Тестовое уведомление отправлено',
      });
    } catch (err: any) {
      return json(event, 502, {
        ok: false,
        success: false,
        sent: false,
        telegramDelivered: false,
        emailFallbackSent: false,
        error: err?.message || 'Ошибка при отправке уведомления в Telegram',
        code: 'TELEGRAM_DELIVERY_FAILED',
      });
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  return json(event, 404, { error: `Endpoint /api/telegram/${action} не найден` });
}
