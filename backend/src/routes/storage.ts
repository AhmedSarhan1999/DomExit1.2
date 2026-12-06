import crypto from 'node:crypto';
import { YcHttpEvent, YcHttpResponse } from '../types.js';
import { json, parseBody, getClientIp } from '../lib/http.js';
import { getAuthenticatedUser } from '../lib/cryptoAuth.js';
import { getConfig } from '../lib/config.js';
import { createPresignedUploadUrl, createPresignedDownloadUrl } from '../lib/s3Client.js';
import { getYdbClient } from '../lib/ydbClient.js';
import { consumeQuota, recordSecurityIncident } from '../lib/anomalyDetector.js';
import { isEmployeeAssignedToRecord, getEmployeeAssignedScope } from '../lib/rbac.js';

const ALLOWED_PHOTO_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png']);

const ALLOWED_DOCUMENT_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

const MIME_TO_ALLOWED_EXTENSIONS: Record<string, Set<string>> = {
  'image/jpeg': new Set(['.jpg', '.jpeg']),
  'image/png': new Set(['.png']),
  'image/webp': new Set(['.webp']),
  'application/pdf': new Set(['.pdf']),
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': new Set(['.docx']),
  'video/mp4': new Set(['.mp4']),
  'video/quicktime': new Set(['.mov']),
  'video/webm': new Set(['.webm']),
};

const DANGEROUS_EXTENSIONS = new Set([
  '.exe',
  '.sh',
  '.bash',
  '.zsh',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.xml',
  '.php',
  '.phtml',
  '.py',
  '.rb',
  '.pl',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.dll',
  '.scr',
  '.ps1',
  '.vbs',
  '.jar',
  '.war',
  '.jsp',
  '.asp',
  '.aspx',
  '.cgi',
  '.htaccess',
  '.env',
  '.swf',
]);

function validatePresignFileExtension(fileName: string, contentType: string): { valid: boolean; error?: string } {
  const lower = fileName.trim().toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === lower.length - 1) {
    return { valid: false, error: 'Имя файла должно содержать корректное расширение' };
  }

  const parts = lower.split('.');
  for (let i = 1; i < parts.length; i++) {
    const seg = `.${parts[i]}`;
    if (DANGEROUS_EXTENSIONS.has(seg)) {
      return { valid: false, error: `Запрещённое расширение файла: ${seg}` };
    }
  }

  const ext = lower.slice(lastDot);
  const allowedExts = MIME_TO_ALLOWED_EXTENSIONS[contentType];
  if (!allowedExts || !allowedExts.has(ext)) {
    return {
      valid: false,
      error: `Расширение файла (${ext}) не соответствует типу контента (${contentType})`,
    };
  }

  return { valid: true };
}

const MAX_PHOTO_SIZE = 15 * 1024 * 1024; // 15MB
const MAX_DOC_SIZE = 25 * 1024 * 1024; // 25MB
const MAX_VIDEO_SIZE = 50 * 1024 * 1024; // 50MB

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
}

export async function handleStorage(
  event: YcHttpEvent,
  subPath: string
): Promise<YcHttpResponse> {
  const method = event.httpMethod.toUpperCase();
  const cfg = getConfig();
  const authUser = await getAuthenticatedUser(event);

  if (!authUser) {
    return json(event, 401, { error: 'Требуется авторизация' });
  }

  // POST /api/storage/presign-upload
  if (subPath === '/presign-upload' && method === 'POST') {
    const isStaff = authUser.role === 'owner' || authUser.role === 'employee';
    const uploadLimit = isStaff ? 200 : 30;
    const uploadQuota = await consumeQuota({
      scope: 'storage_upload_hour',
      actorKey: authUser.id,
      limit: uploadLimit,
      windowSec: 3600,
      event,
    });
    if (!uploadQuota.allowed) {
      return json(
        event,
        429,
        {
          error: `Превышен часовой лимит загрузки файлов (максимум ${uploadLimit} в час).`,
          retryAfter: uploadQuota.retryAfterSec,
        },
        { extraHeaders: { 'Retry-After': String(uploadQuota.retryAfterSec) } }
      );
    }

    const body = parseBody<{
      scope?: 'photo' | 'document';
      category?: string;
      purpose?: 'avatar' | 'lot_photo' | 'document';
      lotCode?: string;
      entityId?: string;
      isDraft?: boolean;
      fileName?: string;
      contentType?: string;
      fileSize?: number;
      includeCacheControl?: boolean;
    }>(event);

    const category = typeof body?.category === 'string' ? body.category.trim().toLowerCase() : '';
    const purpose = body?.purpose;
    const scope =
      category === 'public_photos' || category === 'avatars'
        ? 'photo'
        : category === 'private_docs' || category === 'closing_docs'
        ? 'document'
        : body?.scope || (purpose === 'avatar' || purpose === 'lot_photo' ? 'photo' : undefined);
    const rawFileName = typeof body?.fileName === 'string' ? body.fileName : '';
    const rawLotCode = typeof body?.lotCode === 'string' ? body.lotCode : (typeof body?.entityId === 'string' ? body.entityId : '');

    if (!rawFileName || !rawFileName.trim()) {
      return json(event, 400, { error: 'Укажите fileName и contentType' });
    }

    const hasDangerousChars = (val: string) =>
      val.includes('..') || val.includes('/') || val.includes('\\') || /[\x00-\x1f\x7f]/.test(val);

    if (hasDangerousChars(rawFileName) || (rawLotCode && hasDangerousChars(rawLotCode))) {
      return json(event, 400, {
        error: 'Недопустимые символы (.., /, \\ или управляющие символы) в имени файла или lotCode',
        code: 'INVALID_FILENAME',
      });
    }

    const lotCode = rawLotCode.trim() || 'general';
    let effectiveLotCode = lotCode;
    const fileName = rawFileName.trim();
    const contentType = body?.contentType?.trim().toLowerCase();
    const fileSize = body?.fileSize;

    if (!scope || (scope !== 'photo' && scope !== 'document')) {
      return json(event, 400, { error: 'Некорректная область scope (допустимо photo или document)' });
    }
    if (!fileName || !contentType) {
      return json(event, 400, { error: 'Укажите fileName и contentType' });
    }

    if (scope === 'photo' && !ALLOWED_PHOTO_TYPES.has(contentType)) {
      return json(event, 400, {
        code: 'BAD_REQUEST',
        error: 'Недопустимый формат изображения (разрешены WebP, JPEG, PNG)',
      });
    }
    if (scope === 'document' && !ALLOWED_DOCUMENT_TYPES.has(contentType)) {
      return json(event, 400, {
        code: 'BAD_REQUEST',
        error: 'Недопустимый формат документа (разрешены PDF, JPG, PNG, WebP, DOCX, MP4/MOV/WEBM)',
      });
    }

    const extValidation = validatePresignFileExtension(fileName, contentType);
    if (!extValidation.valid) {
      return json(event, 400, {
        code: 'BAD_REQUEST',
        error: extValidation.error || 'Недопустимое расширение файла',
      });
    }

    // Lot/entity upload authorization check (BUG-516)
    const isOwner = authUser.role === 'owner';
    const requiresLotAuth =
      purpose !== 'avatar' &&
      lotCode !== 'general' &&
      lotCode !== 'tier-verification';

    if (requiresLotAuth && !isOwner) {
      const ydb = getYdbClient();
      const targetUpper = lotCode.toUpperCase();
      let lotRecord = await ydb.getItem<any>('lots', lotCode).catch(() => null);
      if (!lotRecord) {
        if (ydb.isV2TablesEnabled()) {
          lotRecord =
            (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: lotCode, limit: 5 }))[0] ||
            (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: targetUpper, limit: 5 }))[0] ||
            null;
        } else {
          const allLots = await ydb.scanAll<any>('lots', 500);
          lotRecord = (allLots || []).find((l: any) => String(l.lotCode || l.id || '').toUpperCase() === targetUpper) || null;
        }
      }

      let dealRecord: any = null;
      if (!lotRecord) {
        dealRecord = await ydb.getItem<any>('deals', lotCode).catch(() => null);
        if (!dealRecord && !ydb.isV2TablesEnabled()) {
          const allDeals = await ydb.scanAll<any>('deals', 300).catch(() => []);
          dealRecord =
            (allDeals || []).find(
              (d: any) =>
                String(d.id || d.dealId || '').toUpperCase() === targetUpper ||
                String(d.lotCode || '').toUpperCase() === targetUpper
            ) || null;
        }
        if (dealRecord) {
          const dealLotKey = String(dealRecord.lotCode || dealRecord.lotId || '').trim();
          if (dealLotKey) {
            lotRecord = await ydb.getItem<any>('lots', dealLotKey).catch(() => null);
            if (!lotRecord && ydb.isV2TablesEnabled()) {
              lotRecord =
                (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: dealLotKey.toUpperCase(), limit: 5 }))[0] ||
                null;
            }
          }
          effectiveLotCode = String(dealRecord.lotCode || lotRecord?.lotCode || lotCode).trim();
        }
      } else {
        effectiveLotCode = String(lotRecord.lotCode || lotCode).trim();
      }

      if (isStaff) {
        const isOwnSellerLot =
          Boolean(lotRecord) &&
          (lotRecord.sellerUserId === authUser.id ||
            lotRecord.sellerId === authUser.id ||
            lotRecord.ownerId === authUser.id);
        const authorizedLot =
          Boolean(lotRecord) && (isEmployeeAssignedToRecord(authUser, lotRecord) || isOwnSellerLot);
        const authorizedDeal =
          Boolean(dealRecord) && isEmployeeAssignedToRecord(authUser, dealRecord);
        if ((!lotRecord && !dealRecord) || (!authorizedLot && !authorizedDeal)) {
          return json(event, 403, {
            error: 'У вас нет прав на загрузку файлов для данного объекта',
            code: 'FORBIDDEN_LOT_UPLOAD',
          });
        }
      } else if (lotRecord || dealRecord) {
        const isLotSeller =
          Boolean(lotRecord) &&
          (lotRecord.sellerUserId === authUser.id ||
            lotRecord.sellerId === authUser.id ||
            lotRecord.ownerId === authUser.id);
        const isDealParty =
          Boolean(dealRecord) &&
          (dealRecord.buyerId === authUser.id ||
            dealRecord.buyerUserId === authUser.id ||
            dealRecord.sellerId === authUser.id ||
            dealRecord.sellerUserId === authUser.id);
        let isVerifiedDealBuyer =
          Boolean(lotRecord) && (lotRecord.buyerUserId === authUser.id || lotRecord.buyerId === authUser.id);
        if (!isVerifiedDealBuyer && !isDealParty) {
          const buyerDeals = ydb.isV2TablesEnabled()
            ? await ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'buyerId-createdAt-index', hashKey: 'buyerId', hashValue: authUser.id })
            : await ydb.scanAll<any>('deals', 300);
          isVerifiedDealBuyer = (buyerDeals || []).some(
            (d: any) =>
              (String(d.lotCode || d.lotId || '').toUpperCase() === targetUpper ||
                String(d.id || d.dealId || '').toUpperCase() === targetUpper) &&
              (d.buyerId === authUser.id || d.buyerUserId === authUser.id)
          );
        }
        if (!isLotSeller && !isDealParty && !isVerifiedDealBuyer) {
          return json(event, 403, {
            error: 'Загрузка документов и фото разрешена только владельцу лота или покупателю по сделке',
            code: 'FORBIDDEN_LOT_UPLOAD',
          });
        }
      } else if (!body?.isDraft) {
        return json(event, 403, {
          error: 'Объект не найден или загрузка файлов для него запрещена',
          code: 'FORBIDDEN_LOT_UPLOAD',
        });
      }
    }

    const uuid = crypto.randomUUID();
    const safeName = sanitizeFileName(fileName);

    if (scope === 'photo') {
      if (!ALLOWED_PHOTO_TYPES.has(contentType)) {
        return json(event, 400, {
          error: 'Недопустимый формат изображения (разрешены WebP, JPEG, PNG)',
        });
      }
      const parsedFileSize = Number(fileSize);
      if (
        fileSize === undefined ||
        fileSize === null ||
        !Number.isFinite(parsedFileSize) ||
        !Number.isInteger(parsedFileSize) ||
        parsedFileSize < 1 ||
        parsedFileSize > MAX_PHOTO_SIZE
      ) {
        return json(event, 400, {
          code: 'INVALID_FILE_SIZE',
          error: `Укажите корректный размер фото fileSize (от 1 байта до ${MAX_PHOTO_SIZE / (1024 * 1024)} МБ)`,
        });
      }

      const key =
        purpose === 'avatar'
          ? `avatars/${authUser.id}/${uuid}-${safeName || 'avatar.webp'}`
          : body?.isDraft
          ? `photos/drafts/${authUser.id}/${uuid}-${safeName || 'photo.webp'}`
          : `photos/${effectiveLotCode}/${uuid}-${safeName || 'photo.webp'}`;
      const cacheControl = body?.includeCacheControl ? 'public, max-age=86400' : undefined;
      const uploadUrl = await createPresignedUploadUrl({
        bucket: cfg.S3_PUBLIC_BUCKET,
        key,
        contentType,
        contentLength: parsedFileSize,
        expiresInSeconds: 300,
        cacheControl,
      });

      const publicUrl = `${cfg.S3_ENDPOINT}/${cfg.S3_PUBLIC_BUCKET}/${key}`;

      return json(event, 200, {
        success: true,
        uploadUrl,
        storageKey: key,
        bucketType: 'public-photos',
        publicUrl,
        cdnUrl: publicUrl,
        enforcedContentType: contentType,
        enforcedContentLength: parsedFileSize,
        contentLengthRange: [1, MAX_PHOTO_SIZE],
        ...(cacheControl
          ? {
              uploadHeaders: {
                'Content-Type': contentType,
                'Cache-Control': cacheControl,
              },
            }
          : {}),
      });
    }

    // scope === 'document' (Private 100%)
    if (!ALLOWED_DOCUMENT_TYPES.has(contentType)) {
      return json(event, 400, {
        error: 'Недопустимый формат документа (разрешены PDF, JPG, PNG, WebP, DOCX, MP4/MOV)',
      });
    }
    const maxDocLimit = contentType.startsWith('video/') ? MAX_VIDEO_SIZE : MAX_DOC_SIZE;
    const parsedFileSize = Number(fileSize);
    if (
      fileSize === undefined ||
      fileSize === null ||
      !Number.isFinite(parsedFileSize) ||
      !Number.isInteger(parsedFileSize) ||
      parsedFileSize < 1 ||
      parsedFileSize > maxDocLimit
    ) {
      return json(event, 400, {
        code: 'INVALID_FILE_SIZE',
        error: `Укажите корректный размер файла fileSize (от 1 байта до ${maxDocLimit / (1024 * 1024)} МБ)`,
      });
    }

    const key = body?.isDraft
      ? `documents/drafts/${authUser.id}/${uuid}-${safeName}`
      : effectiveLotCode === 'general' || effectiveLotCode === 'tier-verification'
      ? `documents/${effectiveLotCode}/${authUser.id}/${uuid}-${safeName}`
      : `documents/${effectiveLotCode}/${uuid}-${safeName}`;
    const uploadUrl = await createPresignedUploadUrl({
      bucket: cfg.S3_PRIVATE_BUCKET,
      key,
      contentType,
      contentLength: parsedFileSize,
      expiresInSeconds: 300,
    });

    return json(event, 200, {
      success: true,
      uploadUrl,
      storageKey: key,
      bucketType: 'private-docs',
      publicUrl: null, // Private documents NEVER have publicUrl
      enforcedContentType: contentType,
      enforcedContentLength: parsedFileSize,
      contentLengthRange: [1, maxDocLimit],
    });
  }

  // GET /api/storage/presign-download?key=...&lotCode=...
  if (subPath === '/presign-download' && method === 'GET') {
    const query = event.queryStringParameters || {};
    const key = query['key'];
    const lotCode = query['lotCode'];
    const filename = query['filename'];
    const disposition = query['disposition'] === 'inline' ? 'inline' : 'attachment';

    if (!key) {
      return json(event, 400, { error: 'Укажите параметр key' });
    }

    const cleanKey = String(key).trim();
    if (
      cleanKey.includes('..') ||
      cleanKey.startsWith('/') ||
      cleanKey.includes('\\') ||
      /[\x00-\x1f\x7f]/.test(cleanKey)
    ) {
      return json(event, 400, { error: 'Некорректный ключ документа', code: 'INVALID_KEY' });
    }

    // Strict Authorization Check: Only owner, assigned employee, or authorized applicant/seller/buyer can download private documents
    const isOwner = authUser.role === 'owner';
    const isStaff = isOwner || authUser.role === 'employee';
    const ydb = getYdbClient();

    const findLotOrDeal = async (code: string): Promise<{ lotRecord: any | null; dealRecord: any | null }> => {
      const cleanCode = String(code || '').trim();
      const targetUpper = cleanCode.toUpperCase();
      if (!cleanCode) return { lotRecord: null, dealRecord: null };

      let lotRecord = await ydb.getItem<any>('lots', cleanCode).catch(() => null);
      if (!lotRecord && targetUpper !== cleanCode) {
        lotRecord = await ydb.getItem<any>('lots', targetUpper).catch(() => null);
      }
      if (!lotRecord) {
        if (ydb.isV2TablesEnabled()) {
          lotRecord =
            (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: cleanCode, limit: 5 }).catch(() => []))[0] ||
            (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: targetUpper, limit: 5 }).catch(() => []))[0] ||
            null;
        } else {
          const allLots = await ydb.scanAll<any>('lots', 500).catch(() => []);
          lotRecord = (allLots || []).find(
            (l: any) => String(l.lotCode || l.id || '').toUpperCase() === targetUpper
          ) || null;
        }
      }

      let dealRecord = await ydb.getItem<any>('deals', cleanCode).catch(() => null);
      if (!dealRecord && targetUpper !== cleanCode) {
        dealRecord = await ydb.getItem<any>('deals', targetUpper).catch(() => null);
      }
      if (!dealRecord) {
        if (ydb.isV2TablesEnabled()) {
          dealRecord =
            (await ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'lotId-createdAt-index', hashKey: 'lotId', hashValue: cleanCode, limit: 5 }).catch(() => []))[0] ||
            (await ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'lotId-createdAt-index', hashKey: 'lotId', hashValue: targetUpper, limit: 5 }).catch(() => []))[0] ||
            null;
        } else {
          const allDeals = await ydb.scanAll<any>('deals', 300).catch(() => []);
          dealRecord = (allDeals || []).find(
            (d: any) =>
              String(d.id || d.dealId || '').toUpperCase() === targetUpper ||
              String(d.lotCode || '').toUpperCase() === targetUpper
          ) || null;
        }
      }

      if (!lotRecord && dealRecord) {
        const dealLotKey = String(dealRecord.lotCode || dealRecord.lotId || '').trim();
        if (dealLotKey) {
          lotRecord = await ydb.getItem<any>('lots', dealLotKey).catch(() => null);
          if (!lotRecord && ydb.isV2TablesEnabled()) {
            lotRecord =
              (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: dealLotKey.toUpperCase(), limit: 5 }).catch(() => []))[0] ||
              null;
          }
        }
      }

      return { lotRecord, dealRecord };
    };

    const userScopedMatch = cleanKey.match(/^documents\/(drafts|general|tier-verification)\/([^/]+)\//i);
    const keyOwnerUid = userScopedMatch ? userScopedMatch[2] : null;
    const entityScopedMatch = !userScopedMatch ? cleanKey.match(/^documents\/([^/]+)\//i) : null;
    const keyEntityCode = entityScopedMatch ? entityScopedMatch[1] : null;

    if (authUser.role === 'employee') {
      const denyEmployee = async (summary: string) => {
        await recordSecurityIncident({
          type: 'auth_bruteforce_or_probe',
          severity: 'high',
          actorUserId: authUser.id,
          actorRole: authUser.role,
          clientIp: getClientIp(event),
          endpoint: '/api/storage/presign-download',
          summary,
          details: { key: cleanKey, lotCode },
        }).catch(() => {});
        return json(event, 403, {
          error: 'Доступ запрещён: вы не назначены куратором данного объекта или клиента',
          code: 'FORBIDDEN',
        });
      };

      if (keyEntityCode) {
        const { lotRecord, dealRecord } = await findLotOrDeal(keyEntityCode);
        if (lotCode) {
          const reqUpper = String(lotCode).trim().toUpperCase();
          const validCodes = new Set(
            [
              keyEntityCode,
              lotRecord?.id,
              lotRecord?.lotCode,
              dealRecord?.id,
              dealRecord?.dealId,
              dealRecord?.lotCode,
            ]
              .filter(Boolean)
              .map((v) => String(v).trim().toUpperCase())
          );
          if (!validCodes.has(reqUpper)) {
            return await denyEmployee(`Несоответствие lotCode (${lotCode}) ключу документа (${cleanKey})`);
          }
        }

        const isOwnSellerLot = Boolean(
          lotRecord &&
            (lotRecord.sellerUserId === authUser.id ||
              lotRecord.sellerId === authUser.id ||
              lotRecord.ownerId === authUser.id)
        );
        const authorized =
          (Boolean(lotRecord) && (isEmployeeAssignedToRecord(authUser, lotRecord) || isOwnSellerLot)) ||
          (Boolean(dealRecord) && isEmployeeAssignedToRecord(authUser, dealRecord));

        if (!authorized) {
          return await denyEmployee(`Попытка сотрудника ${authUser.id} скачать документ неназначенного лота/сделки: ${cleanKey}`);
        }
      } else if (keyOwnerUid) {
        if (keyOwnerUid !== authUser.id) {
          const scope = await getEmployeeAssignedScope(authUser, ydb);
          if (lotCode) {
            const reqUpper = String(lotCode).trim().toUpperCase();
            if (!scope.assignedLotCodes.has(reqUpper) && !scope.assignedDealIds.has(reqUpper)) {
              const { lotRecord, dealRecord } = await findLotOrDeal(lotCode);
              const lotAuth = Boolean(lotRecord && isEmployeeAssignedToRecord(authUser, lotRecord));
              const dealAuth = Boolean(dealRecord && isEmployeeAssignedToRecord(authUser, dealRecord));
              if (!lotAuth && !dealAuth) {
                return await denyEmployee(`Попытка сотрудника ${authUser.id} скачать документ клиента ${keyOwnerUid} по неназначенному lotCode ${lotCode}`);
              }
            }
          }

          const linkedOnLotOrDeal =
            scope.assignedLots.some(
              (l: any) =>
                l?.sellerUserId === keyOwnerUid ||
                l?.sellerId === keyOwnerUid ||
                l?.ownerId === keyOwnerUid ||
                l?.buyerUserId === keyOwnerUid ||
                l?.buyerId === keyOwnerUid
            ) ||
            scope.assignedDeals.some(
              (d: any) =>
                d?.sellerUserId === keyOwnerUid ||
                d?.sellerId === keyOwnerUid ||
                d?.buyerUserId === keyOwnerUid ||
                d?.buyerId === keyOwnerUid
            );

          let linkedOnApp = false;
          if (!linkedOnLotOrDeal) {
            const clientApps = ydb.isV2TablesEnabled()
              ? await ydb.queryAllByIndex<any>({
                  tableName: 'buyer_applications',
                  indexName: 'userId-createdAt-index',
                  hashKey: 'userId',
                  hashValue: keyOwnerUid,
                  limit: 100,
                }).catch(() => [])
              : ((await ydb.scanAll<any>('buyer_applications', 500).catch(() => [])) || []).filter(
                  (a: any) => a?.userId === keyOwnerUid
                );
            linkedOnApp = (clientApps || []).some((a: any) => {
              const lc = String(a?.lotCode || a?.lotId || '').trim().toUpperCase();
              if (!lc || !scope.assignedLotCodes.has(lc)) return false;
              if (lotCode && lc !== String(lotCode).trim().toUpperCase()) return false;
              return true;
            });
          }

          if (!linkedOnLotOrDeal && !linkedOnApp) {
            return await denyEmployee(`Попытка сотрудника ${authUser.id} скачать документ несвязанного пользователя ${keyOwnerUid}: ${cleanKey}`);
          }
        }
      } else {
        let matchedVaultDoc: any = null;
        if (ydb.isV2TablesEnabled()) {
          if (lotCode) {
            const docs = await ydb.queryAllByIndex<any>({
              tableName: 'documents_vault',
              indexName: 'lotId-uploadedAt-index',
              hashKey: 'lotId',
              hashValue: String(lotCode).trim().toUpperCase(),
              limit: 100,
            }).catch(() => []);
            matchedVaultDoc = (docs || []).find((d: any) => d?.objectKey === cleanKey || d?.s3Key === cleanKey) || null;
          }
        } else {
          const docs = await ydb.scanAll<any>('documents_vault', 300).catch(() => []);
          matchedVaultDoc = (docs || []).find((d: any) => d?.objectKey === cleanKey || d?.s3Key === cleanKey) || null;
        }

        const isOwnDoc =
          Boolean(matchedVaultDoc) &&
          (matchedVaultDoc.uploadedByUid === authUser.id || matchedVaultDoc.ownerId === authUser.id);
        let authorizedByVault = isOwnDoc;
        if (!authorizedByVault && matchedVaultDoc) {
          const targetCode = String(
            matchedVaultDoc.lotCode || matchedVaultDoc.lotId || matchedVaultDoc.entityId || matchedVaultDoc.dealId || ''
          ).trim();
          if (targetCode) {
            const { lotRecord, dealRecord } = await findLotOrDeal(targetCode);
            authorizedByVault =
              (Boolean(lotRecord) && isEmployeeAssignedToRecord(authUser, lotRecord)) ||
              (Boolean(dealRecord) && isEmployeeAssignedToRecord(authUser, dealRecord));
          }
        }

        if (!authorizedByVault) {
          return await denyEmployee(`Попытка сотрудника ${authUser.id} скачать документ с неразрешённым ключом: ${cleanKey}`);
        }
      }
    }

    if (!isStaff) {
      const downloadQuota = await consumeQuota({
        scope: 'storage_download_hour',
        actorKey: authUser.id,
        limit: 60,
        windowSec: 3600,
        event,
      });
      if (!downloadQuota.allowed) {
        return json(
          event,
          429,
          {
            error: 'Превышен часовой лимит скачивания файлов (максимум 60 в час).',
            retryAfter: downloadQuota.retryAfterSec,
          },
          { extraHeaders: { 'Retry-After': String(downloadQuota.retryAfterSec) } }
        );
      }

      if (!lotCode) {
        const clientIp = getClientIp(event);
        await recordSecurityIncident({
          type: 'auth_bruteforce_or_probe',
          severity: 'medium',
          actorUserId: authUser.id,
          actorRole: authUser.role,
          clientIp,
          endpoint: '/api/storage/presign-download',
          summary: `Попытка несанкционированного доступа к приватному документу без lotCode: ${key}`,
        });
        return json(event, 403, { error: 'Доступ к документу ограничен' });
      }

      const lot = await ydb.getItem('lots', lotCode);
      const isSeller =
        lot && (lot.sellerUserId === authUser.id || lot.sellerId === authUser.id);

      if (!isSeller) {
        const targetCode = String(lotCode).toUpperCase();
        const [deals, apps, vaultDocs] = ydb.isV2TablesEnabled()
          ? await Promise.all([
              Promise.all([
                ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'buyerId-createdAt-index', hashKey: 'buyerId', hashValue: authUser.id }),
                ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'sellerId-createdAt-index', hashKey: 'sellerId', hashValue: authUser.id }),
              ]).then(([b, s]) => [...b, ...s]),
              ydb.queryAllByIndex<any>({ tableName: 'buyer_applications', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: authUser.id }),
              ydb.queryAllByIndex<any>({ tableName: 'documents_vault', indexName: 'lotId-uploadedAt-index', hashKey: 'lotId', hashValue: targetCode }),
            ])
          : await Promise.all([
              ydb.scanAll<any>('deals', 300),
              ydb.scanAll<any>('buyer_applications', 500),
              ydb.scanAll<any>('documents_vault', 300),
            ]);
        const userDeal = (deals || []).find(
          (d: any) =>
            (String(d.lotCode || d.lotId || '').toUpperCase() === targetCode ||
             String(d.id || d.dealId || '').toUpperCase() === targetCode) &&
            (d.buyerId === authUser.id || d.buyerUserId === authUser.id || d.sellerId === authUser.id || d.sellerUserId === authUser.id)
        );
        const isWinningBuyer = (apps || []).some(
          (a: any) =>
            String(a.lotCode || '').toUpperCase() === targetCode &&
            String(a.userId) === String(authUser.id) &&
            ['priority_1', 'in_deal', 'completed'].includes(String(a.status || a.queueStatus || ''))
        );
        const isApplicantOwnProof =
          (apps || []).some(
            (a: any) =>
              String(a.lotCode || '').toUpperCase() === targetCode &&
              String(a.userId) === String(authUser.id) &&
              Array.isArray(a.proofDocuments) &&
              a.proofDocuments.some((pd: any) => pd?.objectKey === key)
          ) ||
          (vaultDocs || []).some(
            (d: any) =>
              (String(d.entityId || d.lotId || '').toUpperCase() === targetCode ||
               String(d.dealId || '').toUpperCase() === targetCode) &&
              String(d.uploadedByUid || d.ownerId || '') === String(authUser.id) &&
              (d.objectKey === key || d.id === key)
          );
        const isVaultDocForUser = (vaultDocs || []).some(
          (d: any) =>
            (d.objectKey === key || d.id === key) &&
            (userDeal || isWinningBuyer) &&
            (d.status === 'approved' || d.entityType === 'deal' || d.category === 'lot_passport')
        );

        if (!userDeal && !isWinningBuyer && !isApplicantOwnProof && !isVaultDocForUser) {
          const clientIp = getClientIp(event);
          await recordSecurityIncident({
            type: 'auth_bruteforce_or_probe',
            severity: 'medium',
            actorUserId: authUser.id,
            actorRole: authUser.role,
            clientIp,
            endpoint: '/api/storage/presign-download',
            summary: `Попытка несанкционированного скачивания приватного документа чужого лота/сделки: ${key}`,
            details: { key, lotCode },
          });
          return json(event, 403, { error: 'У вас нет доступа к этому приватному документу' });
        }
      }

      if (keyEntityCode) {
        const validClientCodes = new Set(
          [lotCode, lot?.id, lot?.lotCode]
            .filter(Boolean)
            .map((v) => String(v).trim().toUpperCase())
        );
        if (!validClientCodes.has(keyEntityCode.toUpperCase())) {
          return json(event, 403, { error: 'Доступ к документу ограничен', code: 'FORBIDDEN' });
        }
      }
    }

    const downloadUrl = await createPresignedDownloadUrl({
      bucket: cfg.S3_PRIVATE_BUCKET,
      key,
      originalFilename: filename,
      disposition,
      expiresInSeconds: 900,
    });

    return json(event, 200, {
      success: true,
      downloadUrl,
      key,
      expiresIn: 900,
    });
  }

  return json(event, 404, { error: 'Storage route not found' });
}
