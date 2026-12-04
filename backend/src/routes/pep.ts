import crypto from 'node:crypto';
import { YcHttpEvent, YcHttpResponse } from '../types.js';
import { json, parseBody, getClientIp, resolveCorsHeaders } from '../lib/http.js';
import { getYdbClient } from '../lib/ydbClient.js';
import { getAuthenticatedUser } from '../lib/cryptoAuth.js';
import { getConfig } from '../lib/config.js';
import { telegramClient, escapeHtml } from '../lib/telegramClient.js';
import { formatMskDateTime } from '../lib/dateFormat.js';
import { findTelegramBindingByUser } from '../lib/telegramWorkflow.js';
import {
  generatePepDocument,
  PepDocumentType,
  VALID_PEP_DOCUMENT_TYPES,
  normalizePepDocumentType,
  isSellerPepDocumentType,
} from '../lib/pepTemplates.js';
import { memoryCache, appCache } from '../lib/memoryCache.js';
import { consumeQuota, recordSecurityIncident } from '../lib/anomalyDetector.js';
import { recordJournalEvent } from '../lib/journal.js';
import { logger } from '../lib/logger.js';
import { sendEmail, renderPepOtpEmail, maskEmail } from '../lib/emailService.js';
import { lookupIdempotencyResponse, storeIdempotencyResponse } from '../lib/writeGuards.js';
import { writeServerAuditLog } from '../lib/auditLogger.js';

async function findLotByCodeStrict(ydb: any, rawLotCode: string): Promise<any | null> {
  const code = String(rawLotCode || '').trim();
  const upper = code.toUpperCase();
  if (!code) return null;

  const direct =
    (await ydb.getItem('lots', code).catch(() => null)) ||
    (upper !== code ? await ydb.getItem('lots', upper).catch(() => null) : null);
  if (direct) return direct;

  if (ydb.isV2TablesEnabled?.()) {
    const [byUpper, byExact] = await Promise.all([
      ydb
        .queryAllByIndex({
          tableName: 'lots',
          indexName: 'lotCode-index',
          hashKey: 'lotCode',
          hashValue: upper,
          limit: 5,
        })
        .catch(() => []),
      code !== upper
        ? ydb
            .queryAllByIndex({
              tableName: 'lots',
              indexName: 'lotCode-index',
              hashKey: 'lotCode',
              hashValue: code,
              limit: 5,
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    return byUpper[0] || byExact[0] || null;
  }

  const allLots = (await ydb.scanAll('lots', 500).catch(() => [])) || [];
  return (
    allLots.find(
      (l: any) =>
        String(l.lotCode || '').trim().toUpperCase() === upper ||
        String(l.id || '').trim().toUpperCase() === upper
    ) || null
  );
}

function isUserLotSeller(lot: any, authUser: any): boolean {
  if (!lot || !authUser) return false;
  const userEmail = String(authUser.email || '').trim().toLowerCase();
  const sellerEmail = String(lot.sellerEmail || '').trim().toLowerCase();
  return Boolean(
    lot.sellerUserId === authUser.id ||
      lot.sellerId === authUser.id ||
      lot.ownerId === authUser.id ||
      (userEmail && sellerEmail && sellerEmail === userEmail)
  );
}

async function authorizePepParty(params: {
  ydb: any;
  lot: any;
  authUser: any;
  documentType: PepDocumentType;
}): Promise<{ ok: true } | { ok: false; statusCode: number; code: string; error: string }> {
  const { ydb, lot, authUser, documentType } = params;
  const lotCodeUpper = String(lot.lotCode || lot.id || '').trim().toUpperCase();
  const sellerFlag = isUserLotSeller(lot, authUser);

  if (isSellerPepDocumentType(documentType)) {
    if (!sellerFlag) {
      return {
        ok: false,
        statusCode: 403,
        code: 'FORBIDDEN_SIGNER_ROLE',
        error: 'Подписание документов продавца разрешено только собственнику/продавцу этого лота.',
      };
    }
    return { ok: true };
  }

  // Buyer side documents (buyer_nda, nda_viewing_act, buyer_offer, application_offer, buyer_reservation_terms, cession_preliminary)
  if (sellerFlag) {
    return {
      ok: false,
      statusCode: 403,
      code: 'SELLER_CANNOT_SIGN_BUYER_DOC',
      error: 'Продавец объекта не может подписывать документы стороны покупателя.',
    };
  }

  if (lot.buyerUserId === authUser.id) {
    return { ok: true };
  }

  const [userApps, lotDeals] = ydb.isV2TablesEnabled?.()
    ? await Promise.all([
        ydb
          .queryAllByIndex({
            tableName: 'buyer_applications',
            indexName: 'userId-createdAt-index',
            hashKey: 'userId',
            hashValue: String(authUser.id),
            limit: 100,
          })
          .catch(() => []),
        ydb
          .queryAllByIndex({
            tableName: 'deals',
            indexName: 'lotId-createdAt-index',
            hashKey: 'lotId',
            hashValue: String(lot.id || lotCodeUpper),
            limit: 20,
          })
          .catch(() => []),
      ])
    : await Promise.all([
        ydb.scanAll('buyer_applications', 500).catch(() => []),
        ydb.scanAll('deals', 300).catch(() => []),
      ]);

  const inactiveStatuses = new Set(['withdrawn', 'rejected', 'expired', 'lot_closed']);
  const hasActiveApp = (userApps || []).some((a: any) => {
    if (!a || a.userId !== authUser.id) return false;
    const sameLot = String(a.lotCode || '').trim().toUpperCase() === lotCodeUpper;
    if (!sameLot) return false;
    return !inactiveStatuses.has(String(a.queueStatus || ''));
  });

  const isDealBuyer = (lotDeals || []).some((d: any) => {
    if (!d) return false;
    const sameLot =
      String(d.lotCode || '').trim().toUpperCase() === lotCodeUpper ||
      (lot.id && String(d.lotId || '') === String(lot.id));
    return sameLot && (d.buyerId === authUser.id || d.buyerUserId === authUser.id);
  });

  if (!hasActiveApp && !isDealBuyer) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN_SIGNER_ROLE',
      error: 'Подписание доступно только покупателю, подавшему заявку или участвующему в сделке по этому лоту.',
    };
  }

  return { ok: true };
}

async function findExistingSignedPepSignature(
  ydb: any,
  userId: string,
  lotCode: string,
  canonicalDocType: string
): Promise<any | null> {
  const upperLot = String(lotCode || '').trim().toUpperCase();
  const userSigs = ydb.isV2TablesEnabled?.()
    ? await ydb
        .queryAllByIndex({
          tableName: 'pep_signatures',
          indexName: 'userId-signedAt-index',
          hashKey: 'userId',
          hashValue: String(userId),
          limit: 200,
        })
        .catch(() => [])
    : ((await ydb.scanAll('pep_signatures', 300).catch(() => [])) || []);

  return (
    (userSigs || []).find(
      (s: any) =>
        s &&
        s.userId === userId &&
        String(s.lotCode || '').trim().toUpperCase() === upperLot &&
        normalizePepDocumentType(s.documentType) === canonicalDocType &&
        s.status === 'signed'
    ) || null
  );
}

export async function handlePep(event: YcHttpEvent, subPath: string): Promise<YcHttpResponse> {
  const method = (event.httpMethod || 'GET').toUpperCase();
  const authUser = await getAuthenticatedUser(event);

  if (!authUser) {
    return json(event, 401, { error: 'Требуется авторизация' });
  }

  const ydb = getYdbClient();
  const cfg = getConfig();
  const clientIp = getClientIp(event);

  // 1. GET /api/pep/preview?documentType=...&lotCode=...
  if (subPath === '/preview' && method === 'GET') {
    const rawDocType = event.queryStringParameters?.documentType;
    const requestedDocType = rawDocType !== undefined ? String(rawDocType).trim() : 'nda_viewing_act';
    if (!requestedDocType || !VALID_PEP_DOCUMENT_TYPES.has(requestedDocType)) {
      return json(event, 400, {
        ok: false,
        code: 'INVALID_DOCUMENT_TYPE',
        error: `Недопустимый тип документа ПЭП: «${requestedDocType || 'empty'}»`,
      });
    }

    const docType = requestedDocType as PepDocumentType;
    const rawLotCode = (event.queryStringParameters?.lotCode || '').trim();
    if (!rawLotCode || rawLotCode.length > 64) {
      return json(event, 400, { ok: false, code: 'MISSING_LOT_CODE', error: 'Укажите параметр lotCode' });
    }

    const lot = await findLotByCodeStrict(ydb, rawLotCode);
    if (!lot) {
      return json(event, 404, {
        ok: false,
        code: 'LOT_NOT_FOUND',
        error: `Объект #${rawLotCode} не найден`,
      });
    }

    const authz = await authorizePepParty({ ydb, lot, authUser, documentType: docType });
    if (!authz.ok) {
      return json(event, authz.statusCode, { ok: false, code: authz.code, error: authz.error });
    }

    const canonicalLotCode = String(lot.lotCode || rawLotCode).trim();
    const canonicalDocType = normalizePepDocumentType(docType);

    const doc = generatePepDocument({
      documentType: docType,
      lotCode: canonicalLotCode,
      userEmail: authUser.email,
      userName: authUser.name,
      userPhone: authUser.phone,
    });

    let signatureRecord: any = null;
    try {
      signatureRecord = await findExistingSignedPepSignature(
        ydb,
        authUser.id,
        canonicalLotCode,
        canonicalDocType
      );
    } catch (err: any) {
      logger.warn('Error checking existing pep signature', { meta: { error: err.message, lotCode: canonicalLotCode } });
    }

    return json(event, 200, {
      ok: true,
      preview: doc,
      alreadySigned: Boolean(signatureRecord),
      signatureRecord,
    });
  }

  // 2. POST /api/pep/request-otp
  if (subPath === '/request-otp' && method === 'POST') {
    const body = parseBody<{
      documentType?: string;
      lotCode?: string;
      deliveryChannel?: string;
    }>(event);

    if (body?.lotCode !== undefined && typeof body.lotCode !== 'string') {
      return json(event, 400, { error: 'Параметр lotCode должен быть строкой', code: 'INVALID_TYPE' });
    }
    if (body?.documentType !== undefined && typeof body.documentType !== 'string') {
      return json(event, 400, { error: 'Параметр documentType должен быть строкой', code: 'INVALID_DOCUMENT_TYPE' });
    }
    if (body?.deliveryChannel !== undefined && typeof body.deliveryChannel !== 'string') {
      return json(event, 400, { error: 'Параметр deliveryChannel должен быть строкой', code: 'INVALID_DELIVERY_CHANNEL' });
    }

    const rawDocType =
      body?.documentType !== undefined ? body.documentType.trim() : 'nda_viewing_act';
    if (!rawDocType || !VALID_PEP_DOCUMENT_TYPES.has(rawDocType)) {
      return json(event, 400, {
        ok: false,
        code: 'INVALID_DOCUMENT_TYPE',
        error: `Недопустимый тип документа ПЭП: «${rawDocType || 'empty'}»`,
      });
    }

    const documentType = rawDocType as PepDocumentType;
    const rawLotCode = (typeof body?.lotCode === 'string' ? body.lotCode : '').trim();
    const requestedChannel = String(body?.deliveryChannel || 'email').trim().toLowerCase();

    if (!rawLotCode || rawLotCode.length > 64) {
      return json(event, 400, { ok: false, code: 'MISSING_LOT_CODE', error: 'Укажите корректный lotCode' });
    }

    // Reject SMS or any unconfigured channel (BUG-235)
    if (requestedChannel === 'sms') {
      return json(event, 400, {
        ok: false,
        code: 'SMS_CHANNEL_UNAVAILABLE',
        error: 'Отправка SMS-кодов временно недоступна. Используйте Email (63-ФЗ) или Telegram.',
      });
    }
    if (requestedChannel !== 'email' && requestedChannel !== 'telegram' && requestedChannel !== 'both') {
      return json(event, 400, {
        ok: false,
        code: 'INVALID_DELIVERY_CHANNEL',
        error: `Неподдерживаемый канал доставки кода: «${requestedChannel}». Допустимы: email, telegram.`,
      });
    }

    const lot = await findLotByCodeStrict(ydb, rawLotCode);
    if (!lot) {
      return json(event, 404, {
        ok: false,
        code: 'LOT_NOT_FOUND',
        error: `Объект #${rawLotCode} не найден`,
      });
    }

    const authz = await authorizePepParty({ ydb, lot, authUser, documentType });
    if (!authz.ok) {
      return json(event, authz.statusCode, { ok: false, code: authz.code, error: authz.error });
    }

    const canonicalLotCode = String(lot.lotCode || rawLotCode).trim().toUpperCase();
    const canonicalDocType = normalizePepDocumentType(documentType);

    // Prevent duplicate OTP dispatch if the user has already signed this document for the lot (P2-5)
    const existingSigned = await findExistingSignedPepSignature(
      ydb,
      authUser.id,
      canonicalLotCode,
      canonicalDocType
    );
    if (existingSigned) {
      return json(event, 409, {
        ok: false,
        code: 'DOCUMENT_ALREADY_SIGNED',
        error: 'Этот документ уже подписан вашей простой электронной подписью по данному лоту.',
        existingSignatureId: existingSigned.id,
      });
    }

    // Rate Limit: 5 OTP requests / hour per user (BUG-040)
    const quota = await consumeQuota({
      scope: 'pep_otp_request',
      actorKey: authUser.id,
      limit: 5,
      windowSec: 3600,
      event,
    });
    if (!quota.allowed) {
      const mins = Math.floor(quota.retryAfterSec / 60);
      const secs = quota.retryAfterSec % 60;
      const waitStr = mins > 0 ? `${mins} мин. ${secs} сек.` : `${secs} сек.`;
      return json(
        event,
        429,
        {
          ok: false,
          code: 'OTP_RATE_LIMITED',
          retryAfterSec: quota.retryAfterSec,
          retryAfter: quota.retryAfterSec,
          error: `Превышен лимит запросов кода (максимум 5 в час). Повторите через ${waitStr}`,
        },
        { extraHeaders: { 'Retry-After': String(quota.retryAfterSec) } }
      );
    }

    // Check Telegram binding
    const binding = await findTelegramBindingByUser(authUser.id);
    const hasTelegram = Boolean(binding?.chatId);

    if (requestedChannel === 'telegram' && !hasTelegram) {
      return json(event, 412, {
        ok: false,
        error: 'Для подтверждения подписи через Telegram необходимо привязать Telegram-аккаунт.',
        code: 'TELEGRAM_NOT_LINKED',
      });
    }

    const effectiveChannel: 'email' | 'telegram' | 'both' =
      requestedChannel === 'both' ? (hasTelegram ? 'both' : 'email') : (requestedChannel as 'email' | 'telegram');

    const doc = generatePepDocument({
      documentType,
      lotCode: canonicalLotCode,
      userEmail: authUser.email,
      userName: authUser.name,
      userPhone: authUser.phone,
    });

    // Generate 6-digit random code and salt
    const rawOtp = crypto.randomInt(100000, 1000000).toString();
    const otpSalt = crypto.randomBytes(16).toString('hex');
    const otpHash = crypto
      .createHash('sha256')
      .update(`${rawOtp}:${otpSalt}`)
      .digest('hex');

    const now = Date.now();
    const expiresAt = new Date(now + 5 * 60 * 1000).toISOString(); // 5 minutes
    const otpRecordKey = `otp:${authUser.id}:${documentType}:${canonicalLotCode}`;

    await ydb.putItem('pep_otps', {
      id: otpRecordKey,
      userId: authUser.id,
      documentType: canonicalDocType,
      requestedDocumentType: documentType,
      lotCode: canonicalLotCode,
      documentTextSha256: doc.documentTextHashSha256,
      documentTextHashSha256: doc.documentTextHashSha256,
      deliveryChannel: effectiveChannel,
      otpSalt,
      otpHash,
      attempts: 0,
      maxAttempts: 3,
      createdAt: new Date(now).toISOString(),
      expiresAt,
      used: false,
    });

    let emailDelivered = false;
    let telegramDelivered = false;

    // 1. Deliver via Email (Default / Primary)
    if (effectiveChannel === 'email' || effectiveChannel === 'both') {
      try {
        const emailContent = renderPepOtpEmail({
          code: rawOtp,
          documentTitle: doc.documentTitle,
          lotCode: canonicalLotCode,
          sha256Fingerprint: doc.documentTextHashSha256,
          expiresInMinutes: 5,
        });

        const sendRes = await sendEmail({
          to: authUser.email,
          subject: emailContent.subject,
          html: emailContent.html,
          text: emailContent.text,
        });
        emailDelivered = sendRes.success;
      } catch (emailErr: any) {
        logger.error('Failed to send PEP OTP email', {
          meta: { error: emailErr.message, userId: authUser.id },
        });
      }
    }

    // 2. Deliver via Telegram (Optional)
    if ((effectiveChannel === 'telegram' || effectiveChannel === 'both') && hasTelegram && binding?.chatId) {
      const tgText = [
        `🔐 <b>КОД ПОДТВЕРЖДЕНИЯ ПЭП (63-ФЗ)</b>`,
        `Документ: <b>${escapeHtml(doc.documentTitle)}</b>`,
        `Объект: <code>#${escapeHtml(canonicalLotCode)}</code>`,
        ``,
        `Ваш одноразовый код: <code>${rawOtp}</code>`,
        `Срок действия: <b>5 минут</b>`,
        ``,
        `⚠️ <i>Никому не сообщайте этот код! Вводя его на портале DomExit, вы подписываете документ простой электронной подписью (ст. 5 и 9 Федерального закона № 63-ФЗ).</i>`,
      ].join('\n');

      try {
        await telegramClient.sendMessage({
          chat_id: binding.chatId,
          text: tgText,
        });
        telegramDelivered = true;
      } catch (tgErr: any) {
        logger.error('Failed to send Telegram OTP message', {
          meta: { error: tgErr.message, userId: authUser.id },
        });
        if (effectiveChannel === 'telegram') {
          return json(event, 502, {
            error: 'Не удалось доставить код в Telegram. Попробуйте выбрать получение по email.',
          });
        }
      }
    }

    return json(event, 200, {
      ok: true,
      deliveryChannel: effectiveChannel,
      targetEmailMasked: maskEmail(authUser.email),
      telegramUsername: binding?.telegramUsername || null,
      emailDelivered,
      telegramDelivered,
      expiresInSec: 300,
      documentTextHashSha256: doc.documentTextHashSha256,
    });
  }

  // 3. POST /api/pep/verify-and-sign
  if (subPath === '/verify-and-sign' && method === 'POST') {
    const idem = await lookupIdempotencyResponse({
      event,
      actorId: authUser.id,
      routeKey: 'pep_verify_and_sign',
      ydb,
    });
    if (idem.cached) {
      return json(event, idem.cached.statusCode, idem.cached.body);
    }

    const body = parseBody<{
      documentType?: string;
      lotCode?: string;
      otpCode?: string;
    }>(event);

    const rawDocType =
      body?.documentType !== undefined ? String(body.documentType).trim() : 'nda_viewing_act';
    if (!rawDocType || !VALID_PEP_DOCUMENT_TYPES.has(rawDocType)) {
      return json(event, 400, {
        ok: false,
        code: 'INVALID_DOCUMENT_TYPE',
        error: `Недопустимый тип документа ПЭП: «${rawDocType || 'empty'}»`,
      });
    }

    const documentType = rawDocType as PepDocumentType;
    const rawLotCode = String(body?.lotCode || '').trim();
    const otpCode = String(body?.otpCode || '').trim();

    if (!rawLotCode || !otpCode) {
      return json(event, 400, { ok: false, code: 'MISSING_FIELDS', error: 'Укажите lotCode и otpCode' });
    }

    const lot = await findLotByCodeStrict(ydb, rawLotCode);
    if (!lot) {
      return json(event, 404, {
        ok: false,
        code: 'LOT_NOT_FOUND',
        error: `Объект #${rawLotCode} не найден`,
      });
    }

    const authz = await authorizePepParty({ ydb, lot, authUser, documentType });
    if (!authz.ok) {
      return json(event, authz.statusCode, { ok: false, code: authz.code, error: authz.error });
    }

    const canonicalLotCode = String(lot.lotCode || rawLotCode).trim().toUpperCase();
    const canonicalDocType = normalizePepDocumentType(documentType);

    // Prevent duplicate signatures per (userId, canonicalDocType, lotCode) -> 409 CONFLICT
    const duplicateSig = await findExistingSignedPepSignature(
      ydb,
      authUser.id,
      canonicalLotCode,
      canonicalDocType
    );
    if (duplicateSig) {
      return json(event, 409, {
        ok: false,
        code: 'DOCUMENT_ALREADY_SIGNED',
        error: 'Этот документ уже подписан вашей простой электронной подписью по данному лоту.',
        existingSignatureId: duplicateSig.id,
      });
    }

    const otpRecordKey = `otp:${authUser.id}:${documentType}:${canonicalLotCode}`;
    const otpRecord = await ydb.getItem<any>('pep_otps', otpRecordKey);

    if (!otpRecord || otpRecord.used) {
      return json(event, 400, {
        ok: false,
        code: 'OTP_NOT_FOUND_OR_USED',
        error: 'Одноразовый код не запрашивался для этого документа или уже был использован. Запросите новый код.',
      });
    }

    const doc = generatePepDocument({
      documentType,
      lotCode: canonicalLotCode,
      userEmail: authUser.email,
      userName: authUser.name,
      userPhone: authUser.phone,
      dateStr: otpRecord.createdAt ? String(otpRecord.createdAt).split('T')[0] : undefined,
    });

    const expectedSha = otpRecord.documentTextSha256 || otpRecord.documentTextHashSha256;
    if (
      otpRecord.userId !== authUser.id ||
      otpRecord.documentType !== canonicalDocType ||
      (otpRecord.requestedDocumentType && otpRecord.requestedDocumentType !== documentType) ||
      String(otpRecord.lotCode || '').trim().toUpperCase() !== canonicalLotCode ||
      (expectedSha && expectedSha !== doc.documentTextHashSha256)
    ) {
      return json(event, 400, {
        ok: false,
        code: 'OTP_CONTEXT_MISMATCH',
        error: 'Одноразовый код выдан для другого документа, лота или пользователя.',
      });
    }

    if (new Date(otpRecord.expiresAt).getTime() < Date.now()) {
      return json(event, 400, {
        ok: false,
        code: 'OTP_EXPIRED',
        error: 'Срок действия одноразового кода истек (5 минут). Запросите новый код.',
      });
    }

    if (otpRecord.attempts >= 3) {
      return json(event, 423, {
        ok: false,
        error: 'Превышено максимальное число попыток ввода (3). Код заблокирован.',
        locked: true,
      });
    }

    // Timing-safe Hash Comparison
    const candidateHash = crypto
      .createHash('sha256')
      .update(`${otpCode}:${otpRecord.otpSalt}`)
      .digest('hex');

    const candidateBuf = Buffer.from(candidateHash);
    const storedBuf = Buffer.from(String(otpRecord.otpHash || ''));
    const isMatch =
      candidateBuf.length === storedBuf.length && crypto.timingSafeEqual(candidateBuf, storedBuf);

    if (!isMatch) {
      const newAttempts = (otpRecord.attempts || 0) + 1;
      if (newAttempts >= 3) {
        await ydb.putItem('pep_otps', {
          ...otpRecord,
          attempts: newAttempts,
          used: true,
          lockedAt: new Date().toISOString(),
        });

        await recordSecurityIncident({
          type: 'pep_otp_bruteforce',
          severity: 'high',
          actorUserId: authUser.id,
          actorRole: authUser.role,
          clientIp,
          endpoint: '/api/pep/verify-and-sign',
          summary: `Блокировка попыток подбора кода ПЭП для документа ${documentType} лота #${canonicalLotCode}`,
          details: { documentType, lotCode: canonicalLotCode, attempts: newAttempts },
        });

        return json(event, 423, {
          error: 'Превышено максимальное количество неверных попыток (3). Код аннулирован.',
          locked: true,
        });
      }

      await ydb.putItem('pep_otps', {
        ...otpRecord,
        attempts: newAttempts,
      });

      return json(event, 400, {
        error: `Неверный код. Осталось попыток: ${3 - newAttempts}.`,
        remainingAttempts: 3 - newAttempts,
      });
    }

    // OTP Verified! Mark used
    await ydb.putItem('pep_otps', {
      ...otpRecord,
      used: true,
      usedAt: new Date().toISOString(),
    });

    const sigId = `pep-${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const binding = await findTelegramBindingByUser(authUser.id);
    const ipHash = crypto.createHash('sha256').update(clientIp).digest('hex').substring(0, 16);
    const userAgentShort = String(
      event.headers?.['user-agent'] ||
        event.requestContext?.identity?.userAgent ||
        'Web Client'
    ).slice(0, 100);

    const channelUsed = otpRecord.deliveryChannel || 'email';
    const verificationMethod =
      channelUsed === 'email'
        ? 'email_otp_63fz'
        : channelUsed === 'telegram'
        ? 'telegram_otp_63fz'
        : 'hybrid_otp_63fz';

    const signatureRecord = {
      id: sigId,
      documentType: documentType,
      canonicalDocumentType: canonicalDocType,
      requestedDocumentType: documentType,
      documentVersion: doc.documentVersion || '1.0',
      lotCode: canonicalLotCode,
      userId: authUser.id,
      userRole: authUser.role,
      userEmail: authUser.email,
      userName: authUser.name,
      deliveryChannel: channelUsed,
      telegramChatId: binding?.chatId || undefined,
      telegramUsername: binding?.telegramUsername || undefined,
      documentTitle: doc.documentTitle,
      documentTextHashSha256: doc.documentTextHashSha256,
      signedAt: nowIso,
      ipHash,
      userAgentShort,
      verificationMethod,
      status: 'signed',
    };

    // Save into YDB 'pep_signatures'
    await ydb.putItem('pep_signatures', signatureRecord);

    // Sync ndaSigned on buyer_applications immediately when buyer NDA is signed (BUG-237)
    if (canonicalDocType === 'nda_viewing_act') {
      try {
        const buyerApps = ydb.isV2TablesEnabled?.()
          ? await ydb
              .queryAllByIndex<any>({
                tableName: 'buyer_applications',
                indexName: 'userId-createdAt-index',
                hashKey: 'userId',
                hashValue: String(authUser.id),
                limit: 100,
              })
              .catch(() => [])
          : ((await ydb.scanAll<any>('buyer_applications', 500).catch(() => [])) || []);

        for (const app of buyerApps || []) {
          if (!app) continue;
          const appOwnerId = app.userId || app.uid;
          if (appOwnerId !== authUser.id) continue;
          const appLotCode = String(app.lotCode || app.lotId || '').trim().toUpperCase();
          if (appLotCode !== canonicalLotCode) continue;
          app.ndaSigned = true;
          app.ndaSignedAt = nowIso;
          app.ndaSignatureId = sigId;
          app.updatedAt = nowIso;
          await ydb.putItem('buyer_applications', app);
        }
        memoryCache.invalidate('buyer_applications');
        appCache.invalidatePrefix('buyer_applications');
      } catch (ndaSyncErr: any) {
        logger.warn('Non-fatal ndaSigned sync notice', {
          meta: { error: ndaSyncErr.message, lotCode: canonicalLotCode, userId: authUser.id },
        });
      }
    }

    // Save into Immutable Journal in S3
    await recordJournalEvent({
      action: 'CREATE',
      collection: 'pep_signatures',
      recordId: sigId,
      actor: { userId: authUser.id, role: authUser.role, email: authUser.email },
      payload: signatureRecord,
    });

    await writeServerAuditLog({
      actionType: 'pep_signed',
      category: 'pep',
      actionLabel: 'Подписание ПЭП (63-ФЗ)',
      userId: authUser.id,
      actorRole: authUser.role,
      title: `Подписание ПЭП (63-ФЗ): ${doc.documentTitle}`,
      description: `Объект #${canonicalLotCode}, канал: ${channelUsed}, номер подписи: ${sigId}.`,
      authUser,
      entityType: 'pep_signature',
      entityId: sigId,
      lotCode: canonicalLotCode,
      payload: {
        signatureId: sigId,
        documentType,
        canonicalDocumentType: canonicalDocType,
        requestedDocumentType: documentType,
        deliveryChannel: channelUsed,
        certificateUrl: `/api/pep/certificate/${sigId}`,
        fileName: `PEP-Certificate-${canonicalLotCode}.pdf`,
      },
    });

    // Record user consent in user_consents table
    try {
      await ydb.putItem('user_consents', {
        id: `consent-${sigId}`,
        userId: authUser.id,
        userEmail: authUser.email,
        consentType: documentType,
        lotCode: canonicalLotCode,
        signatureId: sigId,
        timestamp: nowIso,
      });
    } catch {}

    const pepRespBody = {
      ok: true,
      success: true,
      signature: signatureRecord,
    };
    await storeIdempotencyResponse({
      cacheKey: idem.key,
      statusCode: 200,
      body: pepRespBody,
      ydb,
      actorId: authUser.id,
      routeKey: 'pep_verify_and_sign',
    });

    // Send Telegram Signed Receipt + Staff Notifications in parallel, bounded <= 2500ms (P1-5)
    const sendTelegramNotifications = async () => {
      const tasks: Array<Promise<any>> = [];

      if (binding?.chatId) {
        const receiptText = [
          `✍️ <b>ДОКУМЕНТ УСПЕШНО ПОДПИСАН (ПЭП 63-ФЗ)</b>`,
          `Документ: <b>${escapeHtml(doc.documentTitle)}</b>`,
          `Объект: <code>#${escapeHtml(canonicalLotCode)}</code>`,
          `Реестровый номер: <code>${sigId}</code>`,
          `Хэш SHA-256: <code>${doc.documentTextHashSha256.substring(0, 16)}...</code>`,
          `Время подписи: <code>${formatMskDateTime(nowIso)}</code>`,
          ``,
          `<i>Электронный акт сохранен в вашем личном кабинете DomExit и защищен неизменяемым реестром.</i>`,
        ].join('\n');

        tasks.push(
          Promise.race([
            telegramClient
              .sendMessage({
                chat_id: binding.chatId,
                text: receiptText,
              })
              .catch((err: any) => {
                logger.warn('Failed to send PEP signed receipt via Telegram', {
                  event: 'PEP_RECEIPT_TG_FAIL',
                  meta: { error: err.message, sigId },
                });
              }),
            new Promise((r) => setTimeout(r, 2200)),
          ])
        );
      }

      tasks.push(
        (async () => {
          try {
            const users = ydb.isV2TablesEnabled()
              ? await Promise.all([
                  ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'owner' }),
                  ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'employee' }),
                ]).then(([o, e]) => [...o, ...e])
              : await ydb.scanAll<any>('users', 200);
            const staffIds = (users || [])
              .filter((u: any) => u.role === 'owner' || u.role === 'employee')
              .map((u: any) => u.id);
            const staffNote =
              `✍️ <b>ПОДПИСАН ДОКУМЕНТ ПЭП (63-ФЗ): #${escapeHtml(canonicalLotCode)}</b>\n` +
              `Подписант: <b>${escapeHtml(authUser.name || authUser.email)}</b> (${escapeHtml(authUser.role)})\n` +
              `Документ: <b>${escapeHtml(doc.documentTitle)}</b>\n` +
              `Канал: <code>${escapeHtml(channelUsed)}</code> • SHA-256: <code>${doc.documentTextHashSha256.substring(0, 12)}...</code>`;
            await Promise.allSettled(
              staffIds.map(async (sid: string) => {
                const sb = await findTelegramBindingByUser(sid).catch(() => null);
                if (sb?.chatId) {
                  await Promise.race([
                    telegramClient.sendMessage({ chat_id: sb.chatId, text: staffNote }).catch(() => {}),
                    new Promise((r) => setTimeout(r, 2200)),
                  ]);
                }
              })
            );
          } catch {}
        })()
      );

      await Promise.allSettled(tasks);
    };

    await Promise.race([sendTelegramNotifications(), new Promise<void>((r) => setTimeout(r, 2500))]);

    return json(event, 200, pepRespBody);
  }

  // 4. GET /api/pep/my-signatures
  if (subPath === '/my-signatures' && method === 'GET') {
    const isStaff = authUser.role === 'owner' || authUser.role === 'employee';
    const filterLotCode = event.queryStringParameters?.lotCode?.trim();
    const filterUpper = filterLotCode ? filterLotCode.toUpperCase() : '';

    let visible: any[] = [];
    if (ydb.isV2TablesEnabled()) {
      if (!isStaff) {
        visible = await ydb.queryAllByIndex<any>({ tableName: 'pep_signatures', indexName: 'userId-signedAt-index', hashKey: 'userId', hashValue: authUser.id, scanIndexForward: false });
      } else if (filterUpper) {
        visible = await ydb.queryAllByIndex<any>({ tableName: 'pep_signatures', indexName: 'dealId-signedAt-index', hashKey: 'dealId', hashValue: filterUpper, scanIndexForward: false });
      } else {
        visible = await ydb.scanAll('pep_signatures', 500);
      }
    } else {
      const allSigs = await ydb.scanAll('pep_signatures', 500);
      visible = isStaff
        ? allSigs
        : allSigs.filter((s: any) => s.userId === authUser.id);
    }

    if (filterUpper) {
      visible = visible.filter((s: any) => String(s.lotCode || '').trim().toUpperCase() === filterUpper);
    }

    return json(event, 200, {
      ok: true,
      total: visible.length,
      signatures: visible,
    });
  }

const RU_TO_LATIN: Record<string, string> = {
  А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Е: 'E', Ё: 'Yo', Ж: 'Zh', З: 'Z', И: 'I', Й: 'Y',
  К: 'K', Л: 'L', М: 'M', Н: 'N', О: 'O', П: 'P', Р: 'R', С: 'S', Т: 'T', У: 'U', Ф: 'F',
  Х: 'Kh', Ц: 'Ts', Ч: 'Ch', Ш: 'Sh', Щ: 'Shch', Ъ: '', Ы: 'Y', Ь: '', Э: 'E', Ю: 'Yu', Я: 'Ya',
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  '№': 'No.', '«': '"', '»': '"', '—': '-', '–': '-', '•': '*',
};

function transliterateRuToAscii(input: string): string {
  const plain = String(input || '').replace(/<[^>]*>/g, ' ');
  let out = '';
  for (const ch of plain) {
    if (RU_TO_LATIN[ch] !== undefined) {
      out += RU_TO_LATIN[ch];
    } else {
      const code = ch.charCodeAt(0);
      out += code >= 32 && code <= 126 ? ch : ' ';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function pdfEscapeString(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapAsciiText(text: string, maxChars: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let curr = '';
  for (const w of words) {
    if (!w) continue;
    if (w.length > maxChars) {
      if (curr) {
        lines.push(curr);
        curr = '';
      }
      for (let i = 0; i < w.length; i += maxChars) {
        lines.push(w.slice(i, i + maxChars));
      }
      continue;
    }
    if (!curr) {
      curr = w;
    } else if (curr.length + 1 + w.length <= maxChars) {
      curr += ` ${w}`;
    } else {
      lines.push(curr);
      curr = w;
    }
  }
  if (curr) lines.push(curr);
  return lines.length > 0 ? lines : ['-'];
}

function buildPepCertificatePdfBuffer(sig: any, certId: string): Buffer {
  const docTitle =
    sig.documentTitle ||
    (sig.documentType === 'nda_viewing_act'
      ? 'Akt prosmotra i NDA (PEP 63-FZ)'
      : sig.documentType === 'seller_exclusive_consent'
      ? 'Soglasie prodavtsa na soprovozhdenie (PEP 63-FZ)'
      : 'Oferta bronirovaniya 2.5% (PEP 63-FZ)');
  const hash = String(sig.documentTextHashSha256 || sig.docHashSha256 || '-');
  const signedDate = sig.signedAt ? new Date(sig.signedAt).toISOString() : '-';
  const signer = `${sig.userName || 'DomExit User'}${sig.userEmail ? ` (${sig.userEmail})` : ''}`;
  const channel = String(sig.deliveryChannel || sig.verificationMethod || 'email');
  const lotCode = String(sig.lotCode || '-');
  const sigId = String(sig.id || certId);

  const ops: string[] = [
    '0.06 0.09 0.16 rg',
    '48 778 499 2 re f',
    'BT /F2 10 Tf 0.02 0.37 0.27 rg 48 796 Td (DOMEXIT * PEP 63-FZ CERTIFICATE) Tj ET',
    'BT /F2 18 Tf 0.06 0.09 0.16 rg 48 750 Td (Simple Electronic Signature Certificate) Tj ET',
    'BT /F1 10 Tf 0.39 0.45 0.55 rg 48 732 Td (Federal Law No. 63-FZ "On Electronic Signature") Tj ET',
    '0.89 0.91 0.94 RG 1 w 48 718 m 547 718 l S',
  ];

  let y = 692;
  const addRow = (label: string, value: string, mono = false) => {
    const cleanVal = transliterateRuToAscii(value);
    const wrapped = wrapAsciiText(cleanVal, mono ? 54 : 58);
    ops.push(`BT /F2 10 Tf 0.39 0.45 0.55 rg 48 ${y} Td (${pdfEscapeString(label)}) Tj ET`);
    const font = mono ? '/F3' : '/F1';
    for (let i = 0; i < wrapped.length; i++) {
      ops.push(
        `BT ${font} 10 Tf 0.06 0.09 0.16 rg 185 ${y - i * 14} Td (${pdfEscapeString(wrapped[i])}) Tj ET`
      );
    }
    const rowHeight = Math.max(1, wrapped.length) * 14 + 10;
    const lineY = y - rowHeight + 6;
    ops.push(`0.91 0.93 0.96 RG 0.5 w 48 ${lineY} m 547 ${lineY} l S`);
    y -= rowHeight + 6;
  };

  addRow('Signature ID:', sigId, true);
  addRow('Document:', docTitle, false);
  addRow('Lot Code:', `#${lotCode}`, true);
  addRow('Signatory:', signer, false);
  addRow('Signed At (UTC):', signedDate, true);
  addRow('OTP Channel:', channel, false);
  addRow('SHA-256 Hash:', hash, true);
  if (sig.ipHash) {
    addRow('IP Hash:', String(sig.ipHash), true);
  }

  y -= 12;
  ops.push(`0.95 0.97 0.99 rg 48 ${y - 54} 499 66 re f`);
  ops.push(`BT /F1 9 Tf 0.20 0.25 0.33 rg 58 ${y - 6} Td (This certificate confirms that the electronic document was signed with a Simple Electronic) Tj ET`);
  ops.push(`BT /F1 9 Tf 0.20 0.25 0.33 rg 58 ${y - 20} Td (Signature under Articles 5, 6 and 9 of Federal Law No. 63-FZ and is legally equivalent) Tj ET`);
  ops.push(`BT /F1 9 Tf 0.20 0.25 0.33 rg 58 ${y - 34} Td (to a handwritten signature on paper.) Tj ET`);

  const contentStream = ops.join('\n');
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n',
    `7 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'latin1')} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const chunks: Buffer[] = [Buffer.from(header, 'latin1')];
  const offsets: number[] = [0];
  let byteOffset = chunks[0].length;

  for (const objStr of objects) {
    offsets.push(byteOffset);
    const objBuf = Buffer.from(objStr, 'latin1');
    chunks.push(objBuf);
    byteOffset += objBuf.length;
  }

  const xrefOffset = byteOffset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'latin1'));
  return Buffer.concat(chunks);
}

  // 5. GET /api/pep/certificate/:id — Download verifiable PDF certificate (BUG-131)
  if (subPath.startsWith('/certificate/') && method === 'GET') {
    const certId = decodeURIComponent(subPath.replace('/certificate/', '').trim()).replace(/\.pdf$/i, '');
    if (!certId) {
      return json(event, 400, { error: 'Укажите ID сертификата ПЭП' });
    }
    const sig = await ydb.getItem<any>('pep_signatures', certId).catch(() => null);
    if (!sig) {
      return json(event, 404, { error: 'Сертификат ПЭП не найден' });
    }
    const isStaff = authUser.role === 'owner' || authUser.role === 'employee';
    if (!isStaff && sig.userId !== authUser.id) {
      return json(event, 403, { error: 'Нет доступа к сертификату ПЭП другого пользователя' });
    }

    const pdfBuffer = buildPepCertificatePdfBuffer(sig, certId);
    const fileName = `PEP_Certificate_${String(sig.lotCode || 'doc').replace(/[^a-zA-Z0-9_-]/g, '_')}_${String(certId).replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    const isInline =
      event.queryStringParameters?.inline === '1' ||
      event.queryStringParameters?.preview === '1';
    const corsHeaders = resolveCorsHeaders(event);
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Length': String(pdfBuffer.length),
        'Content-Disposition': `${isInline ? 'inline' : 'attachment'}; filename="${fileName}"`,
        'Access-Control-Expose-Headers': 'Content-Disposition, Content-Type, Content-Length',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
        ...corsHeaders,
      },
      body: pdfBuffer.toString('base64'),
      isBase64Encoded: true,
    };
  }

  return json(event, 404, { error: `Endpoint /api/pep${subPath} не найден` });
}
