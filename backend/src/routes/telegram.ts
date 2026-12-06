import crypto from 'node:crypto';
import { YcHttpEvent, YcHttpResponse } from '../types.js';
import { json, parseBody, normalizeHeaders } from '../lib/http.js';
import { getYdbClient } from '../lib/ydbClient.js';
import { getAuthenticatedUser } from '../lib/cryptoAuth.js';
import { getConfig } from '../lib/config.js';
import { telegramClient, callTelegramApi, escapeHtml, popPendingWebhookReply } from '../lib/telegramClient.js';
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

  // 2. Distributed L2 check in YDB rate_limits (atomic conditional PutItem when available)
  try {
    const key = `tg_update:${updateId}`;
    const nowMs = Date.now();
    const expiresAt = nowMs + 3600_000;

    if (typeof ydb?.callApi === 'function') {
      try {
        await ydb.callApi('DynamoDB_20120810.PutItem', {
          TableName: ydb.resolveTableName('rate_limits'),
          Item: {
            id: { S: key },
            scope: { S: 'tg_update_dedupe' },
            expiresAt: { N: String(expiresAt) },
            createdAt: { S: new Date(nowMs).toISOString() },
          },
          ConditionExpression: 'attribute_not_exists(id) OR expiresAt < :now',
          ExpressionAttributeValues: {
            ':now': { N: String(nowMs) },
          },
        });
        return false;
      } catch (condErr: any) {
        const msg = String(condErr?.message || condErr || '');
        if (/ConditionalCheckFailed|condition/i.test(msg)) {
          seenUpdates.add(updateId);
          return true;
        }
      }
    }

    const existing = await ydb.getItem('rate_limits', key).catch(() => null);
    if (existing) {
      seenUpdates.add(updateId);
      return true;
    }
    await ydb.putItem('rate_limits', {
      id: key,
      expiresAt,
      createdAt: new Date(nowMs).toISOString(),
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

  // POST /api/telegram/test (Authenticated bound user - strict 2s timeout guard + immediate email fallback)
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
    const sendFallbackEmail = async (reason: string): Promise<boolean> => {
      if (!authUser.email) return false;
      let emailTimeoutHandle: ReturnType<typeof setTimeout> | undefined;
      try {
        const emailRes = await Promise.race([
          sendEmail({
            to: authUser.email,
            subject: 'DomExit: резервное тестовое уведомление (Telegram недоступен)',
            html: [
              `<p>Здравствуйте!</p>`,
              `<p>Тестовое уведомление в Telegram не удалось доставить (окружение: <code>${escapeHtml(cfg.APP_ENV)}</code>, время: <code>${nowMsk}</code>).</p>`,
              `<p>Причина: ${escapeHtml(reason || 'Таймаут или недоступность Telegram API')}.</p>`,
              `<p>Ваши уведомления в личном кабинете и по email работают в штатном режиме.</p>`,
            ].join('\n'),
          }),
          new Promise<{ success: false }>((resolve) => {
            emailTimeoutHandle = setTimeout(() => resolve({ success: false }), 2500);
          }),
        ]);
        return Boolean(emailRes?.success);
      } catch (emailErr: any) {
        logger.warn('Telegram test email fallback failed', {
          meta: { userId: authUser.id, error: emailErr?.message },
        });
        return false;
      } finally {
        if (emailTimeoutHandle) clearTimeout(emailTimeoutHandle);
      }
    };

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const sendRes = await Promise.race([
        callTelegramApi(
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
          { timeoutMs: 2000, retryOnTimeout: false }
        ),
        new Promise<{ ok: false; description: string; timedOut: true }>((resolve) => {
          timeoutHandle = setTimeout(() => {
            resolve({
              ok: false,
              timedOut: true,
              description: 'Не удалось доставить в Telegram за 2 сек — проверьте доступность Telegram',
            });
          }, 2200);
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

        const emailFallbackSent = await sendFallbackEmail(
          sendRes.description || 'Таймаут или недоступность Telegram API'
        );

        const baseMsg = isTimeout
          ? 'Не удалось доставить в Telegram за 2 сек — проверьте доступность Telegram'
          : sendRes.description || 'Не удалось доставить уведомление в Telegram';
        const msg = emailFallbackSent ? `${baseMsg}. Отправлено резервное письмо на email.` : baseMsg;

        return json(event, 200, {
          ok: true,
          delivered: false,
          timedOut: isTimeout,
          emailFallbackSent,
          message: msg,
        });
      }

      return json(event, 200, {
        ok: true,
        success: true,
        sent: true,
        delivered: true,
        telegramDelivered: true,
        emailFallbackSent: false,
        message: 'Тестовое уведомление отправлено',
      });
    } catch (err: any) {
      logger.error('Telegram test delivery threw exception', {
        event: 'TELEGRAM_TEST_ERROR',
        meta: { userId: authUser.id, error: err?.message },
      });
      const emailFallbackSent = await sendFallbackEmail(
        err?.message || 'Ошибка при отправке уведомления в Telegram'
      );
      const msg = err?.message || 'Ошибка при отправке уведомления в Telegram';
      return json(event, 200, {
        ok: true,
        delivered: false,
        emailFallbackSent,
        message: emailFallbackSent ? `${msg}. Отправлено резервное письмо на email.` : msg,
      });
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  return json(event, 404, { error: `Endpoint /api/telegram/${action} не найден` });
}
