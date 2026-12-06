import crypto from 'node:crypto';
import { CopyObjectCommand, DeleteObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { UserProfile, YcHttpEvent, YcHttpResponse } from '../types.js';
import { json, notModified, normalizeHeaders, parseBody, getClientIp } from '../lib/http.js';
import { getYdbClient } from '../lib/ydbClient.js';
import { getAuthenticatedUser, invalidateAuthUserCache } from '../lib/cryptoAuth.js';
import { getConfig } from '../lib/config.js';
import { deleteS3ObjectsByPrefix, getS3Client, checkS3ObjectExists } from '../lib/s3Client.js';
import { memoryCache, CACHEABLE_COLLECTIONS } from '../lib/memoryCache.js';
import { appCache, generateETag } from '../lib/cache.js';
import { checkRateLimit } from '../lib/rateLimit.js';
import { recordJournalEvent } from '../lib/journal.js';
import { telegramNotifier } from '../lib/telegramNotifier.js';
import { sendEmail, renderNotificationEmail } from '../lib/emailService.js';
import {
  stripHtmlTagsPlain,
  validateAndSanitizeImageUrlsInPayload,
  validateCollectionPayload,
  validateDealClosingFinancialLimits,
  validateRussianInn,
  validateRussianPhone,
} from '../lib/validationAndGuards.js';
import { consumeQuota, recordSecurityIncident } from '../lib/anomalyDetector.js';
import {
  CLIENT_ID_IGNORED_COLLECTIONS,
  OPERATIONAL_NO_UPSERT_COLLECTIONS,
  APPEND_ONLY_COLLECTIONS,
  FORBIDDEN_CLIENT_PARTNER_FIELDS,
  generateServerRecordId,
  prepareWhitelistedUpdate,
  validateWhitelistedCreate,
  saveRecordRevisionNonBlocking,
  acquireIdempotencyLock,
  extractIncomingCuratorAssignment,
  guardSelfDeletionOrOwnerLockout,
  isValidBik,
  isValidBankAccount,
  validateDealBankFields,
} from '../lib/writeGuards.js';
import {
  isEmployeeAssignedToRecord,
  getVisibleChatMessages,
  hasEmployeeModuleAccess,
  getEmployeeAssignedScope,
  hasExplicitCuratorAssignment,
  getEmployeeStaffIds,
  invalidateEmployeeScopeCache,
} from '../lib/rbac.js';
import { validateArticleForPublish } from '../modules/proptech-ai/journalSeoService.js';
import { writeServerAuditLog, CLIENT_AUDIT_ACTION_LABELS } from '../lib/auditLogger.js';
import {
  toPublicLotDto,
  toScopedLotDto,
  toScopedDealDto,
  toPublicCuratorDto,
  toPublicPlatformSettingsDto,
} from '../lib/dtoProjectors.js';
import { validateLotMutation, validateDealMutation } from '../lib/stateMachine.js';
import { verifyClosingGates, computeServerLegalAuditIndex } from '../lib/closingGates.js';
import { getCompanyTemplateTokenMap, interpolateRecordTemplates } from '../lib/companyTemplateInterpolator.js';
import { isPubliclyVisibleLot } from '../lib/lotVisibility.js';
import { sanitizeUserForClient, isEmailVerificationRequired } from './auth.js';
import { cleanupOrphanChatsForLot } from '../lib/testDataService.js';
import { calculateDealFinancials } from '../lib/dealFinancials.js';

const LOT_PHOTO_ARRAY_FIELDS = [
  'images',
  'photos',
  'approvedGalleryImages',
  'galleryImages',
  'curatorApprovedImages',
  'sellerUploadedPhotos',
  'sellerSubmittedImages',
] as const;

function extractPublicS3PhotoKey(rawUrl: string, cfg: ReturnType<typeof getConfig>): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  if (/^(?:photos|drafts)\/[a-zA-Z0-9._/-]+$/i.test(trimmed)) {
    return trimmed.replace(/^\/+/, '');
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const cleanPath = decodeURIComponent(parsed.pathname || '').replace(/^\/+/, '');
    if (!cleanPath) return null;
    const bucket = String(cfg.S3_PUBLIC_BUCKET || '').trim();
    if (bucket && cleanPath.startsWith(`${bucket}/`)) {
      return cleanPath.slice(bucket.length + 1);
    }
    const host = parsed.hostname.toLowerCase();
    if (bucket && host.startsWith(`${bucket.toLowerCase()}.`)) {
      return cleanPath;
    }
    if (/^(?:photos|drafts)\//i.test(cleanPath)) {
      return cleanPath;
    }
    const idx = cleanPath.search(/(?:photos|drafts)\//i);
    if (idx >= 0) {
      return cleanPath.slice(idx);
    }
  } catch {
    return null;
  }
  return null;
}

function isInvalidOrPlaceholderPhotoUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return true;
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('blob:') ||
    lower.startsWith('data:') ||
    lower.startsWith('javascript:') ||
    lower.includes('lot-placeholder.svg')
  ) {
    return true;
  }
  if (/^(?:photos|drafts)\/[a-zA-Z0-9._/-]+$/i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol !== 'https:' && parsed.protocol !== 'http:';
  } catch {
    return true;
  }
}

async function inspectAndPurgeLotPhotosForPublish(
  lotRecord: Record<string, any>,
  cfg: ReturnType<typeof getConfig>
): Promise<{
  validPhotos: string[];
  brokenPhotos: string[];
  failedRecordsCount: number;
}> {
  const failedUrls = new Set<string>();
  let failedRecordsCount = 0;

  for (const metaKey of ['photoRecords', 'uploadResults', 'mediaRecords'] as const) {
    const metaList = lotRecord[metaKey];
    if (!Array.isArray(metaList)) continue;
    for (const entry of metaList) {
      if (!entry || typeof entry !== 'object') continue;
      const st = String(entry.status || entry.uploadStatus || '').trim().toLowerCase();
      if (st === 'failed' || st === 'error' || entry.error || entry.failed === true) {
        failedRecordsCount++;
        const u = String(entry.url || entry.publicUrl || entry.cdnUrl || entry.objectKey || '').trim();
        if (u) failedUrls.add(u);
      }
    }
  }

  const candidateSet = new Set<string>();
  for (const field of LOT_PHOTO_ARRAY_FIELDS) {
    if (Array.isArray(lotRecord[field])) {
      for (const item of lotRecord[field]) {
        if (typeof item === 'string' && item.trim()) {
          candidateSet.add(item.trim());
        } else if (item !== undefined && item !== null && item !== '') {
          failedRecordsCount++;
        }
      }
    }
  }
  if (typeof lotRecord.imageUrl === 'string' && lotRecord.imageUrl.trim()) {
    candidateSet.add(lotRecord.imageUrl.trim());
  }

  const brokenSet = new Set<string>(failedUrls);
  const candidatesToCheck: Array<{ url: string; s3Key: string | null }> = [];

  for (const url of candidateSet) {
    if (failedUrls.has(url) || isInvalidOrPlaceholderPhotoUrl(url)) {
      brokenSet.add(url);
      continue;
    }
    const s3Key = extractPublicS3PhotoKey(url, cfg);
    if (!s3Key) {
      // Must be a valid S3 URL / key
      brokenSet.add(url);
      continue;
    }
    candidatesToCheck.push({ url, s3Key });
  }

  const s3Results = await Promise.all(
    candidatesToCheck.map(async ({ url, s3Key }) => {
      if (!s3Key || !cfg.S3_PUBLIC_BUCKET) return { url, status: 'exists' as const };
      const status = await checkS3ObjectExists(cfg.S3_PUBLIC_BUCKET, s3Key);
      return { url, status };
    })
  );

  const validPhotos: string[] = [];
  for (const res of s3Results) {
    if (res.status === 'exists') {
      validPhotos.push(res.url);
    } else {
      brokenSet.add(res.url);
    }
  }

  // Automatically purge dead/invalid photo references from all lot photo arrays
  for (const field of LOT_PHOTO_ARRAY_FIELDS) {
    if (Array.isArray(lotRecord[field])) {
      lotRecord[field] = lotRecord[field]
        .filter((item: unknown): item is string => typeof item === 'string')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !brokenSet.has(s));
    }
  }
  if (typeof lotRecord.imageUrl === 'string') {
    const trimmedCover = lotRecord.imageUrl.trim();
    if (!trimmedCover || brokenSet.has(trimmedCover)) {
      lotRecord.imageUrl = validPhotos[0] || '';
    }
  } else if (validPhotos.length > 0) {
    lotRecord.imageUrl = validPhotos[0];
  }

  return {
    validPhotos,
    brokenPhotos: Array.from(brokenSet),
    failedRecordsCount,
  };
}

const CANONICAL_POLICY_VERSION = '2026.1';

const OWNER_ONLY_WRITE_COLLECTIONS = new Set([
  'partners',
  'developers',
  'legal_documents',
  'legal_revisions',
  'legal_settings',
  'public_channels',
  'company_profile',
  'market_settings',
  'platform_settings',
]);

function normalizeDocCategory(cat?: unknown): string | undefined {
  if (typeof cat !== 'string') return undefined;
  const trimmed = cat.trim();
  if (!trimmed) return undefined;
  if (trimmed === 'payment_proof') return 'developer_payment_cert';
  return trimmed;
}

function encodeS3CopySource(bucket: string, key: string): string {
  return `${bucket}/${key.split('/').map((part) => encodeURIComponent(part)).join('/')}`;
}

async function rekeyDraftAssetsToLot(params: {
  ydb: ReturnType<typeof getYdbClient>;
  cfg: ReturnType<typeof getConfig>;
  authUser: UserProfile;
  isStaff: boolean;
  draftCode?: string;
  lotCode: string;
  lotItem: Record<string, any>;
  sellerRequestItem: Record<string, any>;
}): Promise<void> {
  const { ydb, cfg, authUser, isStaff, draftCode, lotCode, lotItem, sellerRequestItem } = params;
  const cleanDraft = String(draftCode || '').trim();
  const cleanDraftUpper = cleanDraft.toUpperCase();
  const s3 = getS3Client();

  const candidateDocIds = new Set<string>(
    [
      ...(Array.isArray(lotItem.documentIds) ? lotItem.documentIds : []),
      ...(Array.isArray(sellerRequestItem.documentIds) ? sellerRequestItem.documentIds : []),
    ]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
  );

  let matchedDocs: any[] = [];
  try {
    if (ydb.isV2TablesEnabled()) {
      const queries: Array<Promise<any[]>> = [];
      if (cleanDraft) {
        queries.push(
          ydb.queryAllByIndex<any>({
            tableName: 'documents_vault',
            indexName: 'lotId-uploadedAt-index',
            hashKey: 'lotId',
            hashValue: cleanDraft,
            limit: 100,
          }).catch(() => [])
        );
        if (cleanDraftUpper !== cleanDraft) {
          queries.push(
            ydb.queryAllByIndex<any>({
              tableName: 'documents_vault',
              indexName: 'lotId-uploadedAt-index',
              hashKey: 'lotId',
              hashValue: cleanDraftUpper,
              limit: 100,
            }).catch(() => [])
          );
        }
      }
      queries.push(
        ydb.queryAllByIndex<any>({
          tableName: 'documents_vault',
          indexName: 'ownerId-uploadedAt-index',
          hashKey: 'ownerId',
          hashValue: authUser.id,
          limit: 100,
        }).catch(() => [])
      );
      const docChunks = await Promise.all(queries);
      const byId = new Map<string, any>();
      for (const d of docChunks.flat()) {
        if (d?.id) byId.set(String(d.id), d);
      }
      for (const docId of candidateDocIds) {
        if (!byId.has(docId)) {
          const direct = await ydb.getItem<any>('documents_vault', docId).catch(() => null);
          if (direct?.id) byId.set(String(direct.id), direct);
        }
      }
      matchedDocs = Array.from(byId.values());
    } else {
      matchedDocs = (await ydb.scanAll<any>('documents_vault', 500).catch(() => [])) || [];
    }
  } catch {
    matchedDocs = [];
  }

  const rekeyedDocIds = new Set<string>(candidateDocIds);
  let vaultUpdated = false;

  for (const doc of matchedDocs) {
    if (!doc || !doc.id) continue;
    const isAuthorizedDoc =
      isStaff ||
      doc.ownerId === authUser.id ||
      doc.uploadedByUid === authUser.id ||
      doc.uploadedBy === authUser.id ||
      doc.userId === authUser.id ||
      (authUser.clientCode && doc.clientCode === authUser.clientCode);
    if (!isAuthorizedDoc) continue;

    const docEntityUpper = String(doc.entityId || '').trim().toUpperCase();
    const docLotIdUpper = String(doc.lotId || '').trim().toUpperCase();
    const docLotCodeUpper = String(doc.lotCode || '').trim().toUpperCase();
    const matchesDraft =
      candidateDocIds.has(String(doc.id)) ||
      (cleanDraftUpper &&
        (docEntityUpper === cleanDraftUpper ||
          docLotIdUpper === cleanDraftUpper ||
          docLotCodeUpper === cleanDraftUpper));
    if (!matchesDraft) continue;

    const nextDoc: Record<string, any> = { ...doc };
    const normCat = normalizeDocCategory(nextDoc.docCategory || nextDoc.category);
    if (normCat) {
      nextDoc.category = normCat;
      nextDoc.docCategory = normCat;
    }

    const oldKey = String(nextDoc.objectKey || nextDoc.s3Key || '').trim();
    if (oldKey) {
      let tail = '';
      const docDraftMatch = oldKey.match(/^documents\/drafts\/[^/]+\/(.+)$/i);
      const genericDraftMatch = oldKey.match(/^drafts\/[^/]+\/(.+)$/i);
      if (docDraftMatch) {
        tail = docDraftMatch[1];
      } else if (genericDraftMatch) {
        tail = genericDraftMatch[1];
      } else if (cleanDraft && oldKey.toLowerCase().startsWith(`documents/${cleanDraft.toLowerCase()}/`)) {
        tail = oldKey.slice(`documents/${cleanDraft}/`.length);
      }

      if (tail) {
        const newKey = `documents/${lotCode}/${tail}`;
        const bucket = nextDoc.bucket || cfg.S3_PRIVATE_BUCKET;
        if (newKey !== oldKey) {
          try {
            await s3.send(
              new CopyObjectCommand({
                Bucket: bucket,
                CopySource: encodeS3CopySource(bucket, oldKey),
                Key: newKey,
              })
            );
            await s3.send(
              new DeleteObjectCommand({
                Bucket: bucket,
                Key: oldKey,
              })
            ).catch(() => {});
            nextDoc.objectKey = newKey;
            if (nextDoc.s3Key !== undefined) nextDoc.s3Key = newKey;
          } catch (copyErr: any) {
            console.warn('[seller-intake] Non-fatal S3 document re-key error:', copyErr?.message || copyErr);
          }
        } else {
          nextDoc.objectKey = oldKey;
          if (nextDoc.s3Key !== undefined) nextDoc.s3Key = oldKey;
        }
      }
    }

    nextDoc.entityId = lotCode;
    nextDoc.lotId = lotCode;
    nextDoc.lotCode = lotCode;
    nextDoc.isDraft = false;
    nextDoc.updatedAt = new Date().toISOString();
    await ydb.putItem('documents_vault', nextDoc).catch(() => {});
    rekeyedDocIds.add(String(nextDoc.id));
    vaultUpdated = true;
  }

  if (vaultUpdated) {
    memoryCache.invalidate('documents_vault');
    appCache.invalidatePrefix('documents_vault');
  }

  const mergedDocIds = Array.from(rekeyedDocIds);
  if (mergedDocIds.length > 0) {
    lotItem.documentIds = mergedDocIds;
    sellerRequestItem.documentIds = mergedDocIds;
  }

  // Re-key photos from draft paths to photos/{lotCode}/...
  const rawPhotoCandidates = [
    ...(Array.isArray(lotItem.photos) ? lotItem.photos : []),
    ...(Array.isArray(lotItem.photoUrls) ? lotItem.photoUrls : []),
    ...(Array.isArray(lotItem.images) ? lotItem.images : []),
    ...(Array.isArray(lotItem.approvedGalleryImages) ? lotItem.approvedGalleryImages : []),
    ...(Array.isArray(lotItem.galleryImages) ? lotItem.galleryImages : []),
    ...(Array.isArray(lotItem.curatorApprovedImages) ? lotItem.curatorApprovedImages : []),
    ...(Array.isArray(lotItem.sellerUploadedPhotos) ? lotItem.sellerUploadedPhotos : []),
    ...(Array.isArray(lotItem.sellerSubmittedImages) ? lotItem.sellerSubmittedImages : []),
    ...(lotItem.imageUrl ? [lotItem.imageUrl] : []),
    ...(Array.isArray(sellerRequestItem.photos) ? sellerRequestItem.photos : []),
    ...(Array.isArray(sellerRequestItem.sellerUploadedPhotos) ? sellerRequestItem.sellerUploadedPhotos : []),
  ]
    .map((x) => String(x || '').trim())
    .filter(Boolean);

  const endpointPrefix = `${cfg.S3_ENDPOINT.replace(/\/+$/, '')}/${cfg.S3_PUBLIC_BUCKET}/`;
  const rekeyedPhotos: string[] = [];
  const seenPhotos = new Set<string>();

  const pushPhoto = (url: string) => {
    if (url && !seenPhotos.has(url)) {
      seenPhotos.add(url);
      rekeyedPhotos.push(url);
    }
  };

  for (const rawPhoto of rawPhotoCandidates) {
    let oldKey = '';
    if (rawPhoto.startsWith(endpointPrefix)) {
      oldKey = rawPhoto.slice(endpointPrefix.length);
    } else if (/^(photos\/|drafts\/)/i.test(rawPhoto)) {
      oldKey = rawPhoto;
    }

    if (oldKey) {
      let tail = '';
      const photoDraftMatch = oldKey.match(/^photos\/drafts\/[^/]+\/(.+)$/i);
      const genericDraftMatch = oldKey.match(/^drafts\/[^/]+\/(.+)$/i);
      if (photoDraftMatch) {
        tail = photoDraftMatch[1];
      } else if (genericDraftMatch) {
        tail = genericDraftMatch[1];
      } else if (cleanDraft && oldKey.toLowerCase().startsWith(`photos/${cleanDraft.toLowerCase()}/`)) {
        tail = oldKey.slice(`photos/${cleanDraft}/`.length);
      }

      if (tail) {
        const newKey = `photos/${lotCode}/${tail}`;
        if (newKey !== oldKey) {
          try {
            await s3.send(
              new CopyObjectCommand({
                Bucket: cfg.S3_PUBLIC_BUCKET,
                CopySource: encodeS3CopySource(cfg.S3_PUBLIC_BUCKET, oldKey),
                Key: newKey,
              })
            );
            await s3.send(
              new DeleteObjectCommand({
                Bucket: cfg.S3_PUBLIC_BUCKET,
                Key: oldKey,
              })
            ).catch(() => {});
            pushPhoto(`${endpointPrefix}${newKey}`);
            continue;
          } catch (copyErr: any) {
            console.warn('[seller-intake] Non-fatal S3 photo re-key error:', copyErr?.message || copyErr);
          }
        } else {
          pushPhoto(`${endpointPrefix}${oldKey}`);
          continue;
        }
      }
    }

    pushPhoto(rawPhoto);
  }

  if (cleanDraft && cleanDraftUpper !== lotCode.toUpperCase()) {
    for (const prefix of [`drafts/${cleanDraft}/`, `photos/drafts/${cleanDraft}/`]) {
      try {
        const listed = await s3.send(
          new ListObjectsV2Command({
            Bucket: cfg.S3_PUBLIC_BUCKET,
            Prefix: prefix,
          })
        );
        for (const obj of listed.Contents || []) {
          const oldKey = obj.Key;
          if (!oldKey || oldKey.endsWith('/')) continue;
          const tail = oldKey.slice(prefix.length);
          if (!tail) continue;
          const newKey = `photos/${lotCode}/${tail}`;
          try {
            await s3.send(
              new CopyObjectCommand({
                Bucket: cfg.S3_PUBLIC_BUCKET,
                CopySource: encodeS3CopySource(cfg.S3_PUBLIC_BUCKET, oldKey),
                Key: newKey,
              })
            );
            await s3.send(
              new DeleteObjectCommand({
                Bucket: cfg.S3_PUBLIC_BUCKET,
                Key: oldKey,
              })
            ).catch(() => {});
            pushPhoto(`${endpointPrefix}${newKey}`);
          } catch {
            // non-fatal
          }
        }
      } catch {
        // non-fatal
      }
    }
  }

  if (rekeyedPhotos.length > 0) {
    const cleanRekeyed = normalizeLotPhotoList(rekeyedPhotos, lotCode);
    lotItem.imageUrl = cleanRekeyed[0] || '';
    lotItem.images = cleanRekeyed;
    lotItem.photos = cleanRekeyed;
    lotItem.photoUrls = cleanRekeyed;
    lotItem.approvedGalleryImages = cleanRekeyed;
    lotItem.galleryImages = cleanRekeyed;
    lotItem.sellerUploadedPhotos = cleanRekeyed;
    lotItem.sellerSubmittedImages = cleanRekeyed;
    sellerRequestItem.photos = cleanRekeyed;
    sellerRequestItem.sellerUploadedPhotos = cleanRekeyed;
  }

  if (mergedDocIds.length > 0 || rekeyedPhotos.length > 0) {
    await Promise.all([
      ydb.putItem('lots', lotItem).catch(() => {}),
      ydb.putItem('seller_requests', sellerRequestItem).catch(() => {}),
    ]);
  }
}

async function rollbackOrphanEmployeeIfUnlinked(
  ydb: ReturnType<typeof getYdbClient>,
  employeeId: string
): Promise<void> {
  const cleanId = String(employeeId || '').trim();
  if (!cleanId) return;
  try {
    const emp = await ydb.getItem<any>('employees', cleanId).catch(() => null);
    if (!emp) return;
    const users = await ydb.scanAll<any>('users', 500).catch(() => []);
    const hasLinkedUser = (users || []).some((u: any) => u && u.assignedEmployeeId === cleanId);
    if (!hasLinkedUser) {
      await ydb.deleteItem('employees', cleanId).catch(() => {});
      memoryCache.invalidate('employees');
      appCache.invalidatePrefix('employees');
      memoryCache.invalidate('curators');
      appCache.invalidatePrefix('curators');
    }
  } catch {
    // Non-fatal cleanup
  }
}

function isEmployeeOwnDraftLot(authUser: UserProfile | null, lot: Record<string, any> | null | undefined): boolean {
  if (!authUser || !lot || authUser.role !== 'employee') return false;
  const hasSellerRole =
    authUser.activeRole === 'seller' ||
    (Array.isArray(authUser.roles) && authUser.roles.includes('seller'));
  if (!hasSellerRole) return false;

  const isCreatorOrSeller =
    lot.sellerUserId === authUser.id ||
    lot.sellerId === authUser.id ||
    lot.createdBy === authUser.id ||
    lot.ownerId === authUser.id;
  if (!isCreatorOrSeller) return false;

  const st = String(lot.status || 'draft').trim();
  const isDraftOrPreAssignment = ['draft', 'intake_moderation', 'pending_curator_assignment', ''].includes(st);
  const isUnassigned = !lot.assignedEmployeeId && !lot.assignedCuratorId && !lot.curatorId;
  return isDraftOrPreAssignment || isUnassigned;
}

export function normalizeDraftLotId(raw: unknown): string | null {
  const cleaned = String(raw || '').trim().replace(/^#+/, '').toUpperCase();
  if (!cleaned) return null;
  if (cleaned.startsWith('DOC-') || /^U-TEMP/i.test(cleaned)) return null;
  if (!/^U-[A-Z0-9-]{4,24}$/.test(cleaned)) return null;
  return cleaned;
}

export function isValidLotRecord(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const id = String(item.id || '').trim().toLowerCase();
  const lc = String(item.lotCode || item.code || '').trim();
  return Boolean(lc) && !id.startsWith('doc-') && !lc.toLowerCase().startsWith('doc-');
}

export function isTestNoiseLot(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const lc = String(item.lotCode || item.code || '').trim();
  if (/^U-TEMP/i.test(lc)) return true;
  const textBlob = `${item.complexName || ''} ${item.developer || ''} ${item.lotTitle || ''}`.toLowerCase();
  if (/(qa\s*тест|тест\s*раунд)/i.test(textBlob)) return true;
  const ddu = Number(item.dduContractPrice || 0);
  const cash = Number(item.cashPaidBySeller || 0);
  if (ddu <= 0 && cash <= 0) return true;
  return false;
}

function resolveEnvAwarePublicChannels(rawItem?: Record<string, any> | null): Record<string, any> {
  const cfg = getConfig();
  const envBotUser = String(cfg.TELEGRAM_BOT_USERNAME || '').replace(/^@+/, '').trim();
  const envChannelUrl = String(cfg.TELEGRAM_CHANNEL_URL || '').trim();
  const base = rawItem && typeof rawItem === 'object' ? { ...rawItem } : {};

  const fallbackBotUrl = envBotUser ? `https://t.me/${envBotUser}` : base.telegramBotUrl || '';
  const fallbackChannelUrl = envChannelUrl || base.telegramChannelUrl || '';

  return {
    ...base,
    id: 'public_channels',
    telegramBotUrl:
      cfg.APP_ENV !== 'production' && envBotUser
        ? `https://t.me/${envBotUser}`
        : fallbackBotUrl,
    telegramChannelUrl:
      cfg.APP_ENV !== 'production' && envChannelUrl
        ? envChannelUrl
        : fallbackChannelUrl,
    botUsername: envBotUser || base.botUsername || '',
    appEnv: cfg.APP_ENV,
    updatedAt: base.updatedAt || new Date().toISOString(),
  };
}

const DEFAULT_MARKET_SETTINGS = {
  id: 'main',
  cbrKeyRatePercent: 14,
  keyRate: 14,
  familyMortgageRatePercent: 6,
  buyerCommissionPercent: 2.5,
  developerPenaltyPercent: 15,
  cbrPenaltyFraction: 1 / 150,
};

function unwrapNestedSettingItem(raw: any): Record<string, any> {
  let curr = raw && typeof raw === 'object' ? { ...raw } : {};
  let depth = 0;
  while (curr && typeof curr === 'object' && curr.item && typeof curr.item === 'object' && depth < 4) {
    const outerId = curr.id;
    curr = { ...curr.item };
    if (outerId && !curr.id) curr.id = outerId;
    depth++;
  }
  return curr;
}

function toFiniteSettingNumber(val: unknown, fallback: number): number {
  if (val === null || val === undefined || val === '') return fallback;
  const n = typeof val === 'string' ? Number(val.replace(',', '.')) : Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function normalizeMarketSettings(raw: any): Record<string, any> {
  const curr = unwrapNestedSettingItem(raw);
  const cbrRate = toFiniteSettingNumber(
    curr.cbrKeyRatePercent ?? curr.keyRate,
    DEFAULT_MARKET_SETTINGS.cbrKeyRatePercent
  );
  const familyRate = toFiniteSettingNumber(
    curr.familyMortgageRatePercent,
    DEFAULT_MARKET_SETTINGS.familyMortgageRatePercent
  );
  const commission = toFiniteSettingNumber(
    curr.buyerCommissionPercent,
    DEFAULT_MARKET_SETTINGS.buyerCommissionPercent
  );
  const penalty = toFiniteSettingNumber(
    curr.developerPenaltyPercent,
    DEFAULT_MARKET_SETTINGS.developerPenaltyPercent
  );
  const fraction = toFiniteSettingNumber(
    curr.cbrPenaltyFraction,
    DEFAULT_MARKET_SETTINGS.cbrPenaltyFraction
  );

  return {
    id: String(curr.id || raw?.id || 'main'),
    cbrKeyRatePercent: cbrRate,
    keyRate: cbrRate,
    familyMortgageRatePercent: familyRate,
    buyerCommissionPercent: commission,
    developerPenaltyPercent: penalty,
    cbrPenaltyFraction: fraction,
    districtYields: Array.isArray(curr.districtYields) ? curr.districtYields : [],
    updatedAt: curr.updatedAt || new Date().toISOString(),
    ...(curr.updatedBy ? { updatedBy: curr.updatedBy } : {}),
  };
}

function validateMarketSettingsWrite(raw: any): { ok: boolean; error?: string; normalized?: Record<string, any> } {
  const curr = unwrapNestedSettingItem(raw);
  const fields: Array<{ key: string; altKey?: string; label: string; min: number; max: number }> = [
    { key: 'cbrKeyRatePercent', altKey: 'keyRate', label: 'Ключевая ставка ЦБ РФ (%)', min: 0, max: 100 },
    { key: 'familyMortgageRatePercent', label: 'Ставка семейной ипотеки (%)', min: 0, max: 100 },
    { key: 'buyerCommissionPercent', label: 'Комиссия с покупателя (%)', min: 0, max: 50 },
    { key: 'developerPenaltyPercent', label: 'Штраф застройщика при расторжении (%)', min: 0, max: 100 },
  ];

  for (const f of fields) {
    const rawVal = curr[f.key] ?? (f.altKey ? curr[f.altKey] : undefined);
    if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
      return { ok: false, error: `Поле «${f.label}» обязательно и должно быть числом.` };
    }
    const num = typeof rawVal === 'string' ? Number(rawVal.replace(',', '.')) : Number(rawVal);
    if (!Number.isFinite(num) || num < f.min || num > f.max) {
      return {
        ok: false,
        error: `Некорректное значение поля «${f.label}» (допустимо от ${f.min} до ${f.max}).`,
      };
    }
  }

  return { ok: true, normalized: normalizeMarketSettings(curr) };
}

async function withNonBlockingTimeout<T>(promise: Promise<T>, timeoutMs = 1500): Promise<void> {
  await Promise.race([
    promise.then(() => undefined).catch((err) => {
      console.warn('[data] Non-blocking async dispatch warning:', err?.message || err);
    }),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

const PUBLIC_COLLECTIONS = new Set([
  'lots',
  'developers',
  'legal_settings',
  'legal_documents',
  'legal_revisions',
  'company_profile',
  'public_channels',
  'platform_settings',
]);

const LEGACY_EMP_ID_RE = /^emp-\d+$/i;
const CANONICAL_USR_ID_RE = /^usr-[a-z0-9._-]+$/i;

function stripLegacyTelegramHtml<T>(record: T): T {
  if (!record || typeof record !== 'object') return record;
  const out: any = { ...(record as any) };
  for (const field of ['telegram', 'telegramUsername'] as const) {
    if (typeof out[field] === 'string' && /[<>]/.test(out[field])) {
      out[field] = stripHtmlTagsPlain(out[field], 100).trim();
    }
  }
  return out;
}

function stripLegacyEmpCuratorIds(record: Record<string, any>): void {
  if (!record || typeof record !== 'object') return;
  for (const field of ['assignedEmployeeId', 'assignedCuratorId', 'curatorEmployeeId', 'curatorId'] as const) {
    if (typeof record[field] === 'string' && LEGACY_EMP_ID_RE.test(record[field].trim())) {
      delete record[field];
    }
  }
  if (
    record.curator &&
    typeof record.curator === 'object' &&
    typeof record.curator.id === 'string' &&
    LEGACY_EMP_ID_RE.test(record.curator.id.trim())
  ) {
    delete record.curator.id;
  }
}

const PRE_ASSIGNMENT_LOT_STATUSES = new Set([
  '',
  'draft',
  'intake_moderation',
  'pending_curator_assignment',
  'pending_owner_approval',
  'pending_owner_review',
]);

const LOT_CREATE_STRIPPED_TRUST_FIELDS = [
  'legalVerifiedAt',
  'isFeatured',
  'dropConfig',
  'publishedAt',
  'userId',
  'assignedCuratorId',
] as const;

async function normalizeCuratorAssignmentOnRecord(
  ydb: ReturnType<typeof getYdbClient>,
  record: Record<string, any>,
  explicitCuratorId?: string
): Promise<{ valid: boolean; checkedId?: string; matchedUser?: any; matchedEmp?: any; error?: string }> {
  if (explicitCuratorId !== undefined) {
    const trimmedExplicit = String(explicitCuratorId).trim();
    if (!trimmedExplicit || LEGACY_EMP_ID_RE.test(trimmedExplicit) || !CANONICAL_USR_ID_RE.test(trimmedExplicit)) {
      return {
        valid: false,
        checkedId: trimmedExplicit,
        error: 'Идентификатор куратора должен иметь формат usr-* (устаревший формат emp-N запрещён)',
      };
    }
  }

  const candidateFields = [
    record.assignedCuratorId,
    record.assignedEmployeeId,
    record.curatorId,
    record.curatorEmployeeId,
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);

  const rawEmp =
    explicitCuratorId !== undefined
      ? String(explicitCuratorId).trim()
      : candidateFields.find((v) => CANONICAL_USR_ID_RE.test(v)) || candidateFields[0] || '';

  if (!rawEmp) {
    stripLegacyEmpCuratorIds(record);
    return { valid: true };
  }

  try {
    let allUsers: any[] = [];
    if (ydb.isV2TablesEnabled()) {
      const [directUser, ownerUsers, empUsers, adminUsers] = await Promise.all([
        ydb.getItem<any>('users', rawEmp).catch(() => null),
        ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'owner' }).catch(() => []),
        ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'employee' }).catch(() => []),
        ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'admin' }).catch(() => []),
      ]);
      const userMap = new Map<string, any>();
      for (const u of [directUser, ...(ownerUsers || []), ...(empUsers || []), ...(adminUsers || [])]) {
        if (u?.id && !userMap.has(u.id)) userMap.set(u.id, u);
      }
      allUsers = Array.from(userMap.values());
    }
    if (allUsers.length === 0) {
      allUsers = (await ydb.scanAll<any>('users', 300).catch(() => [])) || [];
    }
    const allEmployees = await ydb.scanAll<any>('employees', 200).catch(() => []);
    const staffUsers = (allUsers || []).filter((u: any) => {
      if (!u) return false;
      const r = String(u.role || '').toLowerCase();
      const ar = String(u.activeRole || '').toLowerCase();
      const rolesArr: string[] = Array.isArray(u.roles) ? u.roles.map((x: string) => String(x).toLowerCase()) : [];
      return (
        r === 'owner' ||
        r === 'employee' ||
        r === 'admin' ||
        ar === 'owner' ||
        ar === 'employee' ||
        ar === 'admin' ||
        rolesArr.includes('owner') ||
        rolesArr.includes('employee') ||
        rolesArr.includes('admin')
      );
    });
    const matchedEmp = (allEmployees || []).find(
      (e: any) => e && (e.id === rawEmp || e.userId === rawEmp)
    );
    const matchedUser =
      explicitCuratorId !== undefined
        ? staffUsers.find((u: any) => u.id === rawEmp && CANONICAL_USR_ID_RE.test(String(u.id || '')))
        : staffUsers.find(
            (u: any) =>
              CANONICAL_USR_ID_RE.test(String(u.id || '')) &&
              (u.id === rawEmp ||
                u.assignedEmployeeId === rawEmp ||
                (matchedEmp?.userId && u.id === matchedEmp.userId) ||
                (matchedEmp?.email &&
                  u.email &&
                  String(u.email).toLowerCase() === String(matchedEmp.email).toLowerCase()))
          );

    if (!matchedUser) {
      stripLegacyEmpCuratorIds(record);
      if (explicitCuratorId !== undefined || !LEGACY_EMP_ID_RE.test(rawEmp)) {
        return { valid: false, checkedId: rawEmp };
      }
      return { valid: true };
    }

    const canonicalUsrId = String(matchedUser.id).trim();
    record.assignedEmployeeId = canonicalUsrId;
    record.assignedCuratorId = canonicalUsrId;
    record.curatorId = canonicalUsrId;
    if (record.curatorEmployeeId !== undefined) {
      record.curatorEmployeeId = canonicalUsrId;
    }
    const resolvedName =
      String(
        record.assignedCuratorName ||
          record.assignedEmployeeName ||
          matchedEmp?.name ||
          matchedUser?.name ||
          ''
      ).trim();
    if (resolvedName) {
      record.assignedCuratorName = resolvedName;
      record.assignedEmployeeName = resolvedName;
    }
    if (record.curator && typeof record.curator === 'object') {
      record.curator.id = canonicalUsrId;
    }
    stripLegacyEmpCuratorIds(record);

    return { valid: true, checkedId: rawEmp, matchedUser, matchedEmp };
  } catch {
    stripLegacyEmpCuratorIds(record);
    return { valid: false, checkedId: rawEmp };
  }
}

const CLIENT_ISOLATED_COLLECTIONS = new Set([
  'deals',
  'seller_requests',
  'buyer_applications',
  'documents_vault',
  'curator_messages',
  'deal_messages',
  'user_consents',
  'pep_signatures',
  'buy_boxes',
]);

const STAFF_COLLECTIONS = new Set([
  'candidates',
  'employees',
  'partners',
  'partner_applications',
  'partner_preliminary_requests',
  'investor_applications',
  'escrow_bridge_chats',
  'partner_banks',
  'bank_employees',
  'bank_special_approvals',
  'developer_accreditation_requests',
]);

const OWNER_ONLY_COLLECTIONS = new Set([
  'audit_logs',
  'security_incidents',
  'users',
]);

export function normalizeLotPhotoList(rawUrls: unknown, lotCode?: string): string[] {
  if (!Array.isArray(rawUrls)) return [];
  const cleaned = rawUrls
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean);
  if (cleaned.length === 0) return [];

  const canonicalFilenames = new Set<string>();
  const lotPrefixRe = lotCode
    ? new RegExp(`/photos/${String(lotCode).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([^/?#]+)`, 'i')
    : /\/photos\/(?!drafts\/)[^/]+\/([^/?#]+)/i;

  for (const url of cleaned) {
    const m = url.match(lotPrefixRe);
    if (m?.[1]) {
      canonicalFilenames.add(m[1].toLowerCase());
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of cleaned) {
    const draftMatch = url.match(/\/(?:photos\/)?drafts\/[^/]+\/([^/?#]+)/i);
    if (draftMatch) {
      const draftFile = draftMatch[1]?.toLowerCase();
      if (canonicalFilenames.size > 0 && (canonicalFilenames.has(draftFile) || lotCode)) {
        continue;
      }
    }
    if (!seen.has(url)) {
      seen.add(url);
      result.push(url);
    }
  }
  return result.slice(0, 20);
}

export function sanitizeLotPhotoFields(lot: Record<string, any>): Record<string, any> {
  if (!lot || typeof lot !== 'object') return lot;
  const lotCode = String(lot.lotCode || lot.code || lot.id || '').trim() || undefined;
  const out: Record<string, any> = { ...lot };
  for (const field of [
    'images',
    'photos',
    'photoUrls',
    'approvedGalleryImages',
    'galleryImages',
    'curatorApprovedImages',
    'sellerUploadedPhotos',
    'sellerSubmittedImages',
  ] as const) {
    if (Array.isArray(out[field])) {
      out[field] = normalizeLotPhotoList(out[field], lotCode);
    }
  }
  const primaryPool =
    (Array.isArray(out.curatorApprovedImages) && out.curatorApprovedImages.length > 0 && out.curatorApprovedImages) ||
    (Array.isArray(out.approvedGalleryImages) && out.approvedGalleryImages.length > 0 && out.approvedGalleryImages) ||
    (Array.isArray(out.images) && out.images.length > 0 && out.images) ||
    (Array.isArray(out.photos) && out.photos.length > 0 && out.photos) ||
    [];
  if (typeof out.imageUrl === 'string' && /\/(?:photos\/)?drafts\//i.test(out.imageUrl) && primaryPool[0]) {
    out.imageUrl = primaryPool[0];
  } else if (!out.imageUrl && primaryPool[0]) {
    out.imageUrl = primaryPool[0];
  }
  return out;
}

export function sanitizeLotForPublic(lot: Record<string, any>, authUser: UserProfile | null): Record<string, any> {
  return toScopedLotDto(lot, authUser) ?? toPublicLotDto(lot);
}

export function projectLotForCard(lot: Record<string, any>): Record<string, any> {
  const lotCode = String(lot.lotCode || lot.code || lot.id || '').trim() || undefined;
  const rawPhotos = Array.isArray(lot.curatorApprovedImages) && lot.curatorApprovedImages.length > 0
    ? lot.curatorApprovedImages
    : Array.isArray(lot.approvedGalleryImages) && lot.approvedGalleryImages.length > 0
    ? lot.approvedGalleryImages
    : Array.isArray(lot.photos) && lot.photos.length > 0
    ? lot.photos
    : Array.isArray(lot.images) && lot.images.length > 0
    ? lot.images
    : [];

  const cleanPhotos = normalizeLotPhotoList(rawPhotos, lotCode);
  const photos = cleanPhotos.slice(0, 12);
  const images = cleanPhotos.slice(0, 12);
  const imageUrl =
    (lot.imageUrl && !/\/(?:photos\/)?drafts\//i.test(String(lot.imageUrl)) ? lot.imageUrl : '') ||
    cleanPhotos[0] ||
    '';

  const areaM2 = lot.areaM2 ?? lot.area ?? 0;
  const totalFloors = lot.totalFloors ?? lot.floorsTotal ?? 0;
  const cashPaidBySeller = lot.cashPaidBySeller ?? lot.sellerReturnRub ?? lot.price ?? 0;
  const dduContractPrice = lot.dduContractPrice ?? lot.oldPrice ?? 0;
  const todayDeveloperPrice = lot.todayDeveloperPrice ?? lot.currentPrice ?? lot.price ?? 0;
  const remainingInstallmentDebt =
    lot.remainingInstallmentDebt ?? Math.max(0, dduContractPrice - cashPaidBySeller);

  const deliveryDate =
    lot.deliveryDate ||
    lot.deadline ||
    (lot.completionQuarter && lot.completionYear
      ? `${lot.completionQuarter} кв. ${lot.completionYear} г.`
      : lot.completionYear
      ? `${lot.completionYear} г.`
      : '');

  const metroName =
    lot.metro ||
    (Array.isArray(lot.metroStations) && lot.metroStations[0]?.name) ||
    '';
  const metroTime =
    lot.metroTime ||
    (Array.isArray(lot.metroStations) && lot.metroStations[0]?.travelTimeText) ||
    '';
  const metroAccessType =
    lot.metroAccessType ||
    (Array.isArray(lot.metroStations) && lot.metroStations[0]?.mode) ||
    'walk';

  const discountRub =
    lot.discountRub ?? Math.max(0, todayDeveloperPrice - dduContractPrice);
  const discountPercent =
    lot.discountPercent ??
    lot.discount ??
    (todayDeveloperPrice > 0 ? Math.round((discountRub / todayDeveloperPrice) * 100) : 0);

  return {
    id: lot.id,
    lotCode: lot.lotCode || lot.code || lot.id,
    code: lot.code || lot.lotCode || lot.id,
    title: lot.title || lot.complexName || 'Лот DomExit',
    description: lot.description ? String(lot.description).slice(0, 200) : '',
    propertyType: lot.propertyType || 'apartment',
    rooms: lot.rooms || '1-room',
    floor: lot.floor ?? 0,
    floorsTotal: totalFloors,
    totalFloors,
    floorRange: lot.floorRange || lot.ownerDossier?.floorRangeDisplay || '',
    ownerDossier: lot.ownerDossier
      ? {
          hideExactFloor: Boolean(lot.ownerDossier.hideExactFloor),
          floorRangeDisplay: lot.ownerDossier.floorRangeDisplay || '',
        }
      : undefined,
    area: areaM2,
    areaM2,
    livingArea: lot.livingArea,
    kitchenArea: lot.kitchenArea,
    price: cashPaidBySeller,
    currentPrice: todayDeveloperPrice,
    oldPrice: dduContractPrice,
    dduContractPrice,
    cashPaidBySeller,
    sellerReturnRub: cashPaidBySeller,
    todayDeveloperPrice,
    remainingInstallmentDebt,
    serviceCommissionRate: lot.serviceCommissionRate ?? 2.5,
    serviceCommissionRub:
      lot.serviceCommissionRub ?? Math.round((dduContractPrice || cashPaidBySeller) * 0.025),
    developerConsentFeeRub: lot.developerConsentFeeRub ?? 0,
    developerConsentPolicy: lot.developerConsentPolicy || 'included_in_platform_fee',
    discount: discountPercent,
    discountPercent,
    discountRub,
    city: lot.city || 'spb',
    region: lot.region || 'spb',
    district: lot.district || '',
    address: lot.address || lot.streetAddress || '',
    streetAddress: lot.streetAddress || lot.address || '',
    complexName: lot.complexName || lot.housingComplex || '',
    housingComplex: lot.housingComplex || lot.complexName || '',
    developer: lot.developer || lot.developerName || '',
    developerName: lot.developerName || lot.developer || '',
    developerInn: lot.developerInn || '',
    deadline: deliveryDate,
    deliveryDate,
    completionYear: lot.completionYear || lot.deliveryYear,
    deliveryYear: lot.deliveryYear || lot.completionYear,
    completionQuarter: lot.completionQuarter,
    renovation: lot.renovation,
    metro: metroName,
    metroTime,
    metroAccessType,
    metroStations: Array.isArray(lot.metroStations) ? lot.metroStations.slice(0, 2) : [],
    escrowBank: lot.escrowBank || 'Сбербанк',
    coordinates: lot.coordinates,
    imageUrl,
    images,
    photos,
    curatorApprovedImages: photos,
    approvedGalleryImages: images,
    tags: lot.tags || [],
    badges: lot.badges || [],
    status: lot.status || 'available',
    approvalStatus: lot.approvalStatus || 'approved',
    isApproved: Boolean(lot.isApproved ?? (lot.approvalStatus === 'approved')),
    isPublished: Boolean(lot.isPublished ?? (lot.status === 'available' || lot.status === 'in_deal')),
    isUrgentExit: Boolean(lot.isUrgentExit),
    isFeatured: Boolean(lot.isFeatured),
    isVerified: Boolean(lot.isVerified),
    isNegotiable: Boolean(lot.isNegotiable || lot.is_negotiable),
    is_negotiable: Boolean(lot.is_negotiable || lot.isNegotiable),
    currentStage: lot.currentStage ?? 3,
    dropConfig: lot.dropConfig,
    publishedAt: lot.publishedAt,
    createdAt: lot.createdAt,
    updatedAt: lot.updatedAt,
    assignedEmployeeId: lot.assignedEmployeeId,
  };
}

export function projectLotForAdminSummary(lot: Record<string, any>): Record<string, any> {
  const card = projectLotForCard(lot);
  const firstPhoto = card.imageUrl || (Array.isArray(card.photos) && card.photos[0]) || '';
  return {
    ...card,
    photos: firstPhoto ? [firstPhoto] : [],
    images: firstPhoto ? [firstPhoto] : [],
    curatorApprovedImages: firstPhoto ? [firstPhoto] : [],
    approvedGalleryImages: firstPhoto ? [firstPhoto] : [],
    assignedEmployeeId: lot.assignedEmployeeId || lot.assignedCuratorId || lot.curatorId,
    assignedCuratorId: lot.assignedCuratorId || lot.assignedEmployeeId || lot.curatorId,
    curatorId: lot.curatorId || lot.assignedCuratorId || lot.assignedEmployeeId,
    assignedEmployeeName: lot.assignedEmployeeName || lot.assignedCuratorName,
    assignedCuratorName: lot.assignedCuratorName || lot.assignedEmployeeName,
    curator: lot.curator ? { id: lot.curator.id, name: lot.curator.name, phone: lot.curator.phone } : undefined,
    sellerId: lot.sellerId,
    sellerUserId: lot.sellerUserId,
    sellerClientCode: lot.sellerClientCode,
    sellerName: lot.sellerName,
    sellerPhone: lot.sellerPhone,
    sellerEmail: lot.sellerEmail,
    approvalNote: lot.approvalNote,
    rejectionReason: lot.rejectionReason,
    additionalDocsRequested: lot.additionalDocsRequested,
    viewsCount: lot.viewsCount ?? lot.views ?? 0,
    views: lot.views ?? lot.viewsCount ?? 0,
  };
}

export function projectDealForAdminSummary(deal: Record<string, any>): Record<string, any> {
  const ew = deal.escrowWorkflow;
  return {
    id: deal.id,
    dealId: deal.dealId || deal.id,
    lotCode: deal.lotCode,
    lotId: deal.lotId,
    complexName: deal.complexName,
    city: deal.city,
    district: deal.district,
    stage: deal.stage,
    status: deal.status,
    assignedEmployeeId: deal.assignedEmployeeId,
    curatorName: deal.curatorName,
    sellerId: deal.sellerId,
    sellerUserId: deal.sellerUserId,
    sellerClientCode: deal.sellerClientCode,
    sellerName: deal.sellerName,
    buyerId: deal.buyerId,
    buyerUserId: deal.buyerUserId,
    buyerName: deal.buyerName,
    buyerClientCode: deal.buyerClientCode,
    partnerId: deal.partnerId,
    partnerRefCode: deal.partnerRefCode,
    referredByPartnerId: deal.referredByPartnerId,
    referredByPartnerCode: deal.referredByPartnerCode,
    sellerReturnRub: deal.sellerReturnRub,
    dduContractPrice: deal.dduContractPrice,
    commissionRub: deal.commissionRub,
    closingStep: deal.closingStep,
    sellerConsentSigned: deal.sellerConsentSigned,
    buyerNdaSigned: deal.buyerNdaSigned,
    buyerOfferSigned: deal.buyerOfferSigned,
    fsspClear: deal.fsspClear,
    efrsbClear: deal.efrsbClear,
    platformFeeConfirmed: deal.platformFeeConfirmed,
    escrowWorkflow: ew
      ? {
          step: ew.step,
          bankName: ew.bankName,
          depositedAmountRub: ew.depositedAmountRub,
          curatorHandoverAt: ew.curatorHandoverAt,
          closingCompletedAt: ew.closingCompletedAt,
          signingProofPhotosCount: Array.isArray(ew.signingProofPhotos) ? ew.signingProofPhotos.length : 0,
          signingProofVideosCount: Array.isArray(ew.signingProofVideos) ? ew.signingProofVideos.length : 0,
        }
      : undefined,
    createdDate: deal.createdDate,
    updatedDate: deal.updatedDate,
    createdAt: deal.createdAt,
    updatedAt: deal.updatedAt,
    closedAt: deal.closedAt,
  };
}

export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset })).toString('base64url');
}

export function decodeCursor(cursor?: string): number {
  if (!cursor) return 0;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf-8');
    const parsed = JSON.parse(raw);
    return Math.max(0, parseInt(parsed.offset, 10) || 0);
  } catch {
    return 0;
  }
}

function applyPaginationAndFilters(
  items: any[],
  query: Record<string, string> | undefined
): { items: any[]; total: number; page: number; limit: number; totalPages: number; hasMore: boolean } {
  const q = query || {};
  const page = Math.max(1, parseInt(q['page'] || '1', 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(q['limit'] || '12', 10) || 12));
  const status = q['status']?.trim()?.toLowerCase();
  const category = q['category']?.trim()?.toLowerCase();
  const role = q['role']?.trim()?.toLowerCase();
  const lotCode = q['lotCode']?.trim()?.toLowerCase();
  const city = (q['city'] || q['region'])?.trim()?.toLowerCase();
  const search = (q['q'] || q['search'])?.trim()?.toLowerCase();
  const sort = q['sort']?.trim()?.toLowerCase();

  let filtered = items;

  if (category) {
    const normalizedFilterCategory = category === 'payment_proof' ? 'developer_payment_cert' : category;
    filtered = filtered.filter((item) => {
      const itemCat = String(normalizeDocCategory(item.docCategory || item.category) || '').toLowerCase();
      return itemCat === normalizedFilterCategory;
    });
  }
  if (status) {
    filtered = filtered.filter((item) => String(item.status || '').toLowerCase() === status);
  }
  if (role) {
    filtered = filtered.filter((item) => {
      const itemRole = String(item.role || '').toLowerCase();
      const roles = Array.isArray(item.roles) ? item.roles.map((r: any) => String(r).toLowerCase()) : [];
      return itemRole === role || roles.includes(role);
    });
  }
  if (lotCode) {
    filtered = filtered.filter(
      (item) =>
        String(item.lotCode || '').toLowerCase() === lotCode ||
        String(item.id || '').toLowerCase() === lotCode ||
        String(item.code || '').toLowerCase() === lotCode
    );
  }
  if (city) {
    filtered = filtered.filter(
      (item) =>
        String(item.city || '').toLowerCase().includes(city) ||
        String(item.region || '').toLowerCase().includes(city) ||
        String(item.address || '').toLowerCase().includes(city)
    );
  }
  if (search) {
    filtered = filtered.filter((item) => {
      const searchTarget = [
        item.title,
        item.complexName,
        item.developerName,
        item.city,
        item.address,
        item.district,
        item.description,
        item.lotCode,
        item.name,
        item.email,
        item.phone,
        item.clientCode,
        item.inn,
        item.developerInn,
        item.clientInn,
        item.id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return searchTarget.includes(search);
    });
  }

  if (sort) {
    filtered = [...filtered].sort((a, b) => {
      if (sort === 'price_asc') {
        const pa = Number(a.price ?? a.currentPrice ?? 0);
        const pb = Number(b.price ?? b.currentPrice ?? 0);
        return pa - pb;
      }
      if (sort === 'price_desc') {
        const pa = Number(a.price ?? a.currentPrice ?? 0);
        const pb = Number(b.price ?? b.currentPrice ?? 0);
        return pb - pa;
      }
      if (sort === 'discount_desc') {
        const da = Number(a.discount ?? a.discountPercent ?? a.discountRub ?? 0);
        const db = Number(b.discount ?? b.discountPercent ?? b.discountRub ?? 0);
        return db - da;
      }
      if (sort === 'newest') {
        const ta = a.createdAt || a.publishedAt || a.updatedAt ? new Date(a.createdAt || a.publishedAt || a.updatedAt).getTime() : 0;
        const tb = b.createdAt || b.publishedAt || b.updatedAt ? new Date(b.createdAt || b.publishedAt || b.updatedAt).getTime() : 0;
        return tb - ta;
      }
      return 0;
    });
  }

  const total = filtered.length;
  const totalPages = Math.ceil(total / limit) || 1;
  const rawOffset = q['offset'] !== undefined ? parseInt(q['offset'], 10) : NaN;
  const startIndex = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : (page - 1) * limit;
  const paginatedItems = filtered.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + paginatedItems.length < total;

  return {
    items: paginatedItems,
    total,
    page,
    limit,
    totalPages,
    hasMore,
  };
}

export async function handleData(
  event: YcHttpEvent,
  subPath: string
): Promise<YcHttpResponse> {
  const method = event.httpMethod.toUpperCase();
  const cfg = getConfig();
  const ydb = getYdbClient();
  const authUser = await getAuthenticatedUser(event);

  // Check for cascade lot delete: DELETE /api/lots/:lotCode/cascade
  const cascadeMatch = subPath.match(/^\/lots\/([^/]+)\/cascade$/);
  if (cascadeMatch && method === 'DELETE') {
    if (!authUser || authUser.role !== 'owner') {
      return json(event, 403, { error: 'Каскадное удаление доступно только владельцу платформы (owner)' });
    }

    const lotCode = decodeURIComponent(cascadeMatch[1]);
    const lotCodeUpper = lotCode.trim().toUpperCase();
    const cfg = getConfig();

    // BUG-1: Enforce strict is_test === true guard on cascade delete
    let targetLot = await ydb.getItem<any>('lots', lotCode).catch(() => null);
    if (!targetLot && ydb.isV2TablesEnabled()) {
      const byCode = await ydb
        .queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: lotCode })
        .catch(() => []);
      targetLot = byCode[0] || null;
    }
    const directDeal = await ydb.getItem<any>('deals', `DEAL-${lotCodeUpper}`).catch(() => null);
    if ((targetLot && targetLot.is_test !== true) || (!targetLot && directDeal && directDeal.is_test !== true)) {
      const targetRecord = targetLot || directDeal;
      await writeServerAuditLog({
        actionType: 'test_data_deletion_rejected',
        userId: authUser.id,
        authUser,
        entityType: 'lot',
        entityId: lotCode,
        lotCode,
        title: `Отклонена попытка каскадного удаления реального лота (${lotCode})`,
        description: `Заблокирована попытка DELETE /api/lots/${lotCode}/cascade для записи с is_test=${String(targetRecord?.is_test ?? null)}.`,
        payload: {
          action: 'test_data_deletion_rejected',
          userId: authUser.id,
          targetId: lotCode,
          is_test: targetRecord?.is_test ?? null,
        },
      });
      return json(event, 403, { error: 'Cannot delete real data', code: 'FORBIDDEN_REAL_DATA' });
    }

    let deletedDbCount = 0;
    const matchedDealIds = new Set<string>([`DEAL-${lotCodeUpper}`, `DEAL-${lotCode}`]);
    const collectionsToClean = [
      'lots',
      'deals',
      'seller_requests',
      'buyer_applications',
      'candidates',
      'deal_messages',
      'curator_messages',
      'documents_vault',
    ];

    for (const col of collectionsToClean) {
      try {
        let toDelete: any[] = [];
        if (ydb.isV2TablesEnabled()) {
          if (col === 'lots') {
            const direct = await ydb.getItem(col, lotCode);
            const byCode = await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: lotCode });
            toDelete = Array.from(new Map([...(direct ? [direct] : []), ...byCode].map((x: any) => [x.id, x])).values());
          } else if (col === 'buyer_applications') {
            toDelete = await ydb.queryAllByIndex<any>({ tableName: 'buyer_applications', indexName: 'lotId-createdAt-index', hashKey: 'lotId', hashValue: lotCode.toUpperCase() });
          } else if (col === 'deals' || col === 'documents_vault' || col === 'deal_messages' || col === 'curator_messages' || col === 'pep_signatures') {
            const mapCfg: Record<string, { indexName: string; hashKey: string }> = {
              deals: { indexName: 'lotId-createdAt-index', hashKey: 'lotId' },
              documents_vault: { indexName: 'lotId-uploadedAt-index', hashKey: 'lotId' },
              deal_messages: { indexName: 'dealId-createdAt-index', hashKey: 'dealId' },
              curator_messages: { indexName: 'dealId-createdAt-index', hashKey: 'dealId' },
              pep_signatures: { indexName: 'dealId-signedAt-index', hashKey: 'dealId' },
            };
            const m = mapCfg[col];
            const direct = await ydb.getItem(col, lotCode).catch(() => null);
            const byIdx = await ydb.queryAllByIndex<any>({ tableName: col, indexName: m.indexName, hashKey: m.hashKey, hashValue: lotCode });
            toDelete = Array.from(new Map([...(direct ? [direct] : []), ...byIdx].map((x: any) => [x.id, x])).values());
          } else if (col === 'audit_logs') {
            toDelete = await ydb.queryAllByIndex<any>({ tableName: 'audit_logs', indexName: 'targetId-timestamp-index', hashKey: 'targetId', hashValue: lotCode });
          } else {
            const items = await ydb.scanAll(col, 500);
            toDelete = items.filter((item: any) => item.lotCode === lotCode || item.id === lotCode || item.code === lotCode);
          }
        } else {
          const items = await ydb.scanAll(col, 500);
          toDelete = items.filter(
            (item: any) =>
              item.lotCode === lotCode ||
              item.id === lotCode ||
              item.code === lotCode
          );
        }
        for (const item of toDelete) {
          if (col === 'deals') {
            if (item?.id) matchedDealIds.add(String(item.id).trim());
            if (item?.dealId) matchedDealIds.add(String(item.dealId).trim());
          }
          await ydb.deleteItem(col, item.id);
          deletedDbCount++;
        }
      } catch (err: any) {
        console.warn(`[CascadeDelete] Error cleaning ${col} for ${lotCode}:`, err.message);
      }
    }

    await cleanupOrphanChatsForLot(ydb, lotCode, lotCode).catch(() => 0);

    // Invalidate lots cache
    memoryCache.invalidate('lots');
    appCache.invalidatePrefix('lots');
    appCache.invalidatePrefix('lot:');

    // Record immutable journal cascade event
    await recordJournalEvent({
      action: 'CASCADE_DELETE',
      collection: 'lots',
      recordId: lotCode,
      actor: { userId: authUser.id, role: authUser.role, email: authUser.email },
      payload: { targetLotCode: lotCode, deletedDbCount },
    });

    // Delete physical files from S3 buckets (lot + deal prefixes)
    let lotFilesDeleted = 0;
    let dealFilesDeleted = 0;
    let deletedS3Count = 0;
    try {
      const lotPrefixes = Array.from(new Set([lotCode, lotCodeUpper].filter(Boolean)));
      for (const lp of lotPrefixes) {
        lotFilesDeleted += await deleteS3ObjectsByPrefix(cfg.S3_PUBLIC_BUCKET, `photos/${lp}/`).catch(() => 0);
        lotFilesDeleted += await deleteS3ObjectsByPrefix(cfg.S3_PRIVATE_BUCKET, `documents/${lp}/`).catch(() => 0);
        lotFilesDeleted += await deleteS3ObjectsByPrefix(cfg.S3_PRIVATE_BUCKET, `_ai_ocr/${lp}/`).catch(() => 0);
      }
      for (const dealPrefixId of matchedDealIds) {
        dealFilesDeleted += await deleteS3ObjectsByPrefix(
          cfg.S3_PRIVATE_BUCKET,
          `documents/${dealPrefixId}/`
        ).catch(() => 0);
      }
      deletedS3Count = lotFilesDeleted + dealFilesDeleted;
    } catch (s3Err: any) {
      console.warn(`[CascadeDelete] S3 deletion error:`, s3Err.message);
    }

    await writeServerAuditLog({
      actionType: 'test_data_s3_cascade_deleted',
      userId: authUser.id,
      authUser,
      entityType: 'lot',
      entityId: lotCode,
      lotCode,
      title: `Каскадная очистка S3 лота ${lotCode}`,
      description: `Удалено объектов S3: лот=${lotFilesDeleted}, сделка=${dealFilesDeleted} (всего=${deletedS3Count}).`,
      payload: {
        action: 'test_data_s3_cascade_deleted',
        details: { lotFilesDeleted, dealFilesDeleted },
        lotFilesDeleted,
        dealFilesDeleted,
        totalS3Deleted: deletedS3Count,
      },
    });

    // Write audit log
    try {
      await ydb.putItem('audit_logs', {
        id: `aud-${crypto.randomUUID()}`,
        action: 'CASCADE_DELETE_LOT',
        performedBy: authUser.id,
        userEmail: authUser.email,
        targetLotCode: lotCode,
        deletedDbCount,
        deletedS3Count,
        lotFilesDeleted,
        dealFilesDeleted,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // ignore
    }

    return json(event, 200, {
      success: true,
      lotCode,
      deletedDbRecords: deletedDbCount,
      deletedS3Objects: deletedS3Count,
      deletedS3Count,
      lotFilesDeleted,
      dealFilesDeleted,
    });
  }

  // Atomic Seller Intake: POST /api/data/seller-intake (P1-1)
  if (subPath === '/data/seller-intake' && method === 'POST') {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }
    if (isEmailVerificationRequired(authUser)) {
      return json(event, 403, {
        error: 'Для создания объекта необходимо подтвердить email',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }
    const intakeIdem = await acquireIdempotencyLock({
      event,
      actorId: authUser.id,
      routeKey: 'data_post_seller_intake',
      ydb,
    });
    if (intakeIdem.cached) {
      return json(event, intakeIdem.cached.statusCode, intakeIdem.cached.body);
    }
    let intakeIdemReleased = false;
    const sendIntakeJson = async (statusCode: number, respBody: any): Promise<YcHttpResponse> => {
      if (intakeIdem.release && !intakeIdemReleased) {
        intakeIdemReleased = true;
        await intakeIdem.release({ statusCode, body: respBody });
      }
      return json(event, statusCode, respBody);
    };

    try {
      const body = parseBody<Record<string, any>>(event);
      if (!body || typeof body !== 'object') {
        return await sendIntakeJson(400, { error: 'Некорректное тело запроса', code: 'INVALID_BODY' });
      }
      const isNestedPayload =
        body.lot && typeof body.lot === 'object' && !Array.isArray(body.lot) &&
        body.deal && typeof body.deal === 'object' && !Array.isArray(body.deal) &&
        body.sellerRequest && typeof body.sellerRequest === 'object' && !Array.isArray(body.sellerRequest);

      let rawLot: Record<string, any> | undefined;
      let rawDeal: Record<string, any> | undefined;
      let rawSellerReq: Record<string, any> | undefined;

      if (isNestedPayload) {
        rawLot = { ...body.lot };
        rawDeal = { ...body.deal };
        rawSellerReq = { ...body.sellerRequest };
      } else if (!body.lot && !body.deal && !body.sellerRequest) {
        // Support flat seller-intake payload by projecting into lot, deal, and sellerRequest
        const { remainingInstallmentDebt, draftCode: _dc, draftLotCode: _dlc, ...restFlat } = body;
        rawLot = { ...body };
        delete rawLot.draftCode;
        delete rawLot.draftLotCode;
        rawDeal = {
          ...(body.complexName !== undefined ? { complexName: body.complexName } : {}),
          ...(body.city !== undefined ? { city: body.city } : {}),
          ...(body.district !== undefined ? { district: body.district } : {}),
          ...(body.developer !== undefined ? { developer: body.developer } : {}),
          ...(body.dduContractPrice !== undefined ? { dduContractPrice: body.dduContractPrice } : {}),
          ...(body.route !== undefined ? { route: body.route } : {}),
          ...(body.dealTrack !== undefined ? { dealTrack: body.dealTrack } : {}),
        };
        rawSellerReq = {
          ...restFlat,
          ...(remainingInstallmentDebt !== undefined ? { remainingDebtRub: remainingInstallmentDebt } : {}),
        };
      }

      const incomingDraftCode = String(
        body.draftId ||
          body.draftCode ||
          body.draftLotCode ||
          rawLot?.draftId ||
          rawLot?.draftCode ||
          rawLot?.draftLotCode ||
          rawSellerReq?.draftId ||
          rawSellerReq?.draftCode ||
          rawSellerReq?.draftLotCode ||
          rawLot?.lotCode ||
          rawSellerReq?.lotCode ||
          rawLot?.id ||
          ''
      ).trim();

      if (rawLot) {
        delete rawLot.draftId;
        delete rawLot.draftCode;
        delete rawLot.draftLotCode;
      }
      if (rawDeal) {
        delete rawDeal.draftId;
        delete rawDeal.draftCode;
        delete rawDeal.draftLotCode;
      }
      if (rawSellerReq) {
        delete rawSellerReq.draftId;
        delete rawSellerReq.draftCode;
        delete rawSellerReq.draftLotCode;
      }

      if (
        !rawLot || typeof rawLot !== 'object' || Array.isArray(rawLot) ||
        !rawDeal || typeof rawDeal !== 'object' || Array.isArray(rawDeal) ||
        !rawSellerReq || typeof rawSellerReq !== 'object' || Array.isArray(rawSellerReq)
      ) {
        return await sendIntakeJson(400, {
          error: 'Необходимо передать объекты lot, deal и sellerRequest',
          code: 'INVALID_SELLER_INTAKE_PAYLOAD',
        });
      }

      const isOwner = authUser.role === 'owner';
      const isStaff = isOwner || authUser.role === 'employee';
      const clientIp = getClientIp(event);

      // 1. Validate ALL THREE payloads completely BEFORE consuming quota or writing anything to YDB
      const targets: Array<{ collection: string; payload: Record<string, any> }> = [
        { collection: 'lots', payload: rawLot },
        { collection: 'deals', payload: rawDeal },
        { collection: 'seller_requests', payload: rawSellerReq },
      ];
      for (const t of targets) {
        const valResult = await validateCollectionPayload({
          collection: t.collection,
          payload: t.payload,
          method: 'POST',
          authUser,
          ydb,
        });
        if (!valResult.valid) {
          return await sendIntakeJson(valResult.statusCode || 400, {
            error: valResult.error || `Ошибка валидации ${t.collection}`,
            code: valResult.code || valResult.incidentType,
          });
        }
        if (valResult.sanitizedPayload) {
          Object.assign(t.payload, valResult.sanitizedPayload);
        }
        const createSchemaCheck = validateWhitelistedCreate({
          collection: t.collection,
          payload: t.payload,
        });
        if (!createSchemaCheck.ok) {
          return await sendIntakeJson(createSchemaCheck.statusCode || 400, {
            error: createSchemaCheck.error,
            code: createSchemaCheck.code,
          });
        }
      }

      const nowIso = new Date().toISOString();
      const candidateDraftLotId = normalizeDraftLotId(incomingDraftCode);
      let lotId = '';
      if (candidateDraftLotId) {
        const existingById = await ydb.getItem<any>('lots', candidateDraftLotId).catch(() => null);
        const existingByCode = existingById
          ? existingById
          : ydb.isV2TablesEnabled()
          ? (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: candidateDraftLotId, limit: 1 }).catch(() => []))[0] || null
          : null;
        if (!existingByCode) {
          lotId = candidateDraftLotId;
        }
      }
      if (!lotId) {
        lotId = generateServerRecordId('lots');
      }
      const lotCode = lotId;
      const candidateDealId = `DEAL-${lotCode}`;
      const existingDeal = await ydb.getItem<any>('deals', candidateDealId).catch(() => null);
      const dealId = existingDeal ? generateServerRecordId('deals') : candidateDealId;
      const sellerReqId = generateServerRecordId('seller_requests');

      const lotItem: Record<string, any> = {
        ...rawLot,
        id: lotId,
        lotCode,
        ownerId: authUser.id,
        createdBy: authUser.id,
        sellerUserId: authUser.id,
        sellerId: authUser.id,
        sellerRequestId: sellerReqId,
        ...(authUser.is_test === true ? { is_test: true } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      for (const trustField of LOT_CREATE_STRIPPED_TRUST_FIELDS) {
        delete lotItem[trustField];
      }
      if (!isStaff) {
        lotItem.isApproved = false;
        lotItem.status = 'intake_moderation';
        delete lotItem.curatorApprovedImages;
        delete lotItem.legalVerification;
      } else if (!lotItem.status) {
        lotItem.status = 'intake_moderation';
      }
      if (lotItem.complexName) lotItem.complexName = stripHtmlTagsPlain(String(lotItem.complexName), 160);
      if (lotItem.developer) lotItem.developer = stripHtmlTagsPlain(String(lotItem.developer), 160);
      if (lotItem.sellerName) lotItem.sellerName = stripHtmlTagsPlain(String(lotItem.sellerName), 160);
      if (lotItem.buyerName) lotItem.buyerName = stripHtmlTagsPlain(String(lotItem.buyerName), 160);

      if (!isValidLotRecord(lotItem)) {
        return await sendIntakeJson(400, {
          error: 'Некорректная запись лота: отсутствует lotCode или передан ID документа',
          code: 'INVALID_LOT_RECORD',
        });
      }
      const lotStateCheck = validateLotMutation({
        method: 'POST',
        rawPayload: rawLot,
        mergedItem: lotItem,
        existingRecord: null,
        callerRole: authUser.role,
      });
      if (!lotStateCheck.ok) {
        return await sendIntakeJson(lotStateCheck.statusCode, {
          error: lotStateCheck.error,
          code: lotStateCheck.code,
        });
      }

      const dealItem: Record<string, any> = {
        ...rawDeal,
        id: dealId,
        dealId,
        lotId,
        lotCode,
        ownerId: authUser.id,
        createdBy: authUser.id,
        userId: rawDeal.userId || authUser.id,
        sellerUserId: authUser.id,
        sellerId: authUser.id,
        sellerRequestId: sellerReqId,
        stage: rawDeal.stage || 'initial_audit',
        status: rawDeal.status || 'active',
        ...(authUser.is_test === true ? { is_test: true } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const dealStateCheck = validateDealMutation({
        method: 'POST',
        rawPayload: rawDeal,
        mergedItem: dealItem,
        existingRecord: null,
      });
      if (!dealStateCheck.ok) {
        return await sendIntakeJson(dealStateCheck.statusCode, {
          error: dealStateCheck.error,
          code: dealStateCheck.code,
        });
      }

      const sellerRequestItem: Record<string, any> = {
        ...rawSellerReq,
        id: sellerReqId,
        lotId,
        lotCode,
        dealId,
        ownerId: authUser.id,
        createdBy: authUser.id,
        userId: authUser.id,
        sellerUserId: authUser.id,
        sellerId: authUser.id,
        ...(authUser.is_test === true ? { is_test: true } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const srPrice = Number(sellerRequestItem.contractPriceRub ?? sellerRequestItem.dduContractPrice ?? sellerRequestItem.priceRub ?? 0);
      const srPaid = Number(sellerRequestItem.paidAmountRub ?? sellerRequestItem.cashPaidBySeller ?? sellerRequestItem.paidBySellerRub ?? 0);
      if (Number.isFinite(srPrice) && srPrice > 0 && Number.isFinite(srPaid) && srPaid > srPrice) {
        return await sendIntakeJson(400, {
          error: 'Внесенная сумма не может превышать цену договора',
          code: 'INVALID_PRICE_RELATION',
        });
      }

      // 2. Check rate-limit & quota ONLY AFTER all 3 validations pass
      const rateCheck = checkRateLimit(event, {
        scope: 'submit_seller_requests',
        limit: 15,
        windowSec: 900,
        customMessageRu: 'Превышен лимит создания заявок. Пожалуйста, подождите 15 минут.',
      });
      if (!rateCheck.allowed) return rateCheck.response!;

      const isStaging = cfg.APP_ENV === 'staging' || process.env.NODE_ENV === 'staging';
      if (!isOwner && !isStaff) {
        const actorKey = authUser.id || clientIp || 'anonymous';
        const qDay = await consumeQuota({
          scope: 'seller_sub_day',
          actorKey,
          limit: isStaging ? 100 : 3,
          windowSec: isStaging ? 60 : 86400,
          event,
        });
        if (!qDay.allowed) {
          return json(
            event,
            429,
            { error: 'Превышен лимит создания объектов (максимум 3 в сутки)', retryAfter: qDay.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qDay.retryAfterSec) } }
          );
        }
        const qTen = await consumeQuota({
          scope: 'seller_sub_10m',
          actorKey,
          limit: isStaging ? 100 : 1,
          windowSec: isStaging ? 1 : 600,
          event,
        });
        if (!qTen.allowed) {
          return json(
            event,
            429,
            { error: 'Пожалуйста, подождите 10 минут перед добавлением следующего объекта', retryAfter: qTen.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qTen.retryAfterSec) } }
          );
        }
      }

      // 3. Write lots -> deals -> seller_requests with server-side rollback on failure
      const written: Array<{ col: string; id: string }> = [];
      try {
        await ydb.putItem('lots', lotItem);
        written.push({ col: 'lots', id: lotId });
        await ydb.putItem('deals', dealItem);
        written.push({ col: 'deals', id: dealId });
        await ydb.putItem('seller_requests', sellerRequestItem);
        written.push({ col: 'seller_requests', id: sellerReqId });
      } catch (writeErr: any) {
        for (const w of written.reverse()) {
          await ydb.deleteItem(w.col, w.id).catch(() => {});
        }
        return json(event, 500, {
          error: writeErr?.message || 'Ошибка при сохранении заявки продавца',
          code: 'SELLER_INTAKE_WRITE_FAILED',
        });
      }

      // 4. Re-key draft S3 documents & photos to final lotCode and normalize vault records (P1-1, P1-3)
      await rekeyDraftAssetsToLot({
        ydb,
        cfg,
        authUser,
        isStaff,
        draftCode: incomingDraftCode,
        lotCode,
        lotItem,
        sellerRequestItem,
      });

      memoryCache.invalidate('lots');
      memoryCache.invalidate('deals');
      memoryCache.invalidate('seller_requests');
      appCache.invalidatePrefix('lots');
      appCache.invalidatePrefix('lot:');
      appCache.invalidatePrefix('deals');
      appCache.invalidatePrefix('seller_requests');

      await writeServerAuditLog({
        actionType: 'lot_created',
        title: `Создан объект #${lotCode}`,
        description: `Заявка продавца #${lotCode}. ЖК: ${lotItem.complexName || sellerRequestItem.complexName || 'Не указан'}.`,
        authUser,
        entityType: 'lot',
        entityId: lotId,
        lotCode,
        dealId,
      });
      void telegramNotifier.notifyNewSellerSubmission(sellerRequestItem);

      return await sendIntakeJson(200, {
        ok: true,
        lot: lotItem,
        deal: dealItem,
        sellerRequest: sellerRequestItem,
      });
    } finally {
      if (intakeIdem.release && !intakeIdemReleased) {
        await intakeIdem.release();
      }
    }
  }

  // Explicit staff/owner lot unpublish: POST /api/data/lots/:id/unpublish (P1-2)
  const unpublishMatch = subPath.match(/^\/data\/lots\/([^/]+)\/unpublish$/);
  if (unpublishMatch && method === 'POST') {
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }
    const isOwner = authUser.role === 'owner';
    const isStaff = isOwner || authUser.role === 'employee';
    if (!isStaff) {
      return json(event, 403, { error: 'Снятие лота с публикации доступно только сотрудникам платформы' });
    }
    const targetLotId = decodeURIComponent(unpublishMatch[1]);
    const existingLot = await ydb.getItem<any>('lots', targetLotId).catch(() => null);
    if (!existingLot) {
      return json(event, 404, { error: `Лот #${targetLotId} не найден`, code: 'RECORD_NOT_FOUND' });
    }
    if (authUser.role === 'employee' && !isEmployeeAssignedToRecord(authUser, existingLot)) {
      return json(event, 403, { error: 'У вас нет доступа к этому лоту', code: 'NOT_ASSIGNED_TO_LOT' });
    }

    const isClosed =
      existingLot.status === 'closed' ||
      existingLot.status === 'sold' ||
      Boolean(existingLot.closedAt);
    const updatedLot = {
      ...existingLot,
      isPublished: false,
      isApproved: false,
      status: isClosed ? 'closed' : 'packaging',
      dropConfig: {
        ...(existingLot.dropConfig && typeof existingLot.dropConfig === 'object' ? existingLot.dropConfig : {}),
        waveStatus: 'closed',
      },
      updatedAt: new Date().toISOString(),
    };
    await ydb.putItem('lots', updatedLot);
    memoryCache.invalidate('lots');
    appCache.invalidatePrefix('lots');
    appCache.invalidatePrefix('lot:');

    await writeServerAuditLog({
      actionType: 'lot_unpublished',
      title: `Лот #${updatedLot.lotCode || targetLotId} снят с публикации`,
      description: `Статус установлен в ${updatedLot.status}, isPublished=false.`,
      authUser,
      entityType: 'lot',
      entityId: targetLotId,
      lotCode: updatedLot.lotCode || targetLotId,
    });

    return json(event, 200, { ok: true, item: updatedLot, lot: updatedLot });
  }

  // Parse path: /data/:collection or /data/:collection/:id
  const parts = subPath.replace(/^\/data\/?/, '').split('/').filter(Boolean);
  const collection = parts[0];
  const id = parts[1]
    ? decodeURIComponent(parts[1])
    : event.queryStringParameters?.id
    ? decodeURIComponent(event.queryStringParameters.id)
    : undefined;

  if (!collection) {
    return json(event, 400, { error: 'Не указана коллекция' });
  }

  if (collection === 'curators' && method !== 'GET') {
    return json(event, 405, {
      error: 'Коллекция curators является проекцией только для чтения',
      code: 'READ_ONLY_PROJECTION',
    });
  }

  if (collection === 'user_consent_logs' && method !== 'GET') {
    return json(event, 405, {
      error: 'Коллекция user_consent_logs является проекцией только для чтения (используйте user_consents)',
      code: 'READ_ONLY_PROJECTION',
    });
  }

  const isPaginated = event.queryStringParameters?.paginated === '1';

  // --- GET Collection or Document ---
  if (method === 'GET') {
    if (collection === 'public_market_rates') {
      const mRaw = await ydb.getItem<any>('market_settings', 'main').catch(() => null);
      const m = normalizeMarketSettings(mRaw || { id: 'main' });
      return json(event, 200, {
        cbrKeyRatePercent: m.cbrKeyRatePercent,
        familyMortgageRatePercent: m.familyMortgageRatePercent,
        buyerCommissionPercent: m.buyerCommissionPercent,
        developerPenaltyPercent: m.developerPenaltyPercent,
        districtYieldConfigs: m.districtYieldConfigs,
      });
    }

    if (collection === 'user_consent_logs') {
      if (!authUser) {
        return json(event, 401, { error: 'Требуется авторизация' });
      }
      if (authUser.role !== 'owner') {
        return json(event, 403, { error: 'Доступ к реестру согласий 152-ФЗ ограничен владельцем платформы (owner)' });
      }
      if (id) {
        const item = await ydb.getItem('user_consents', id).catch(() => null);
        if (!item) return json(event, 404, { error: 'Запись не найдена' });
        return json(event, 200, { item });
      }
      const allConsents = ((await ydb.scanAll<any>('user_consents', 500).catch(() => [])) || []).sort(
        (a: any, b: any) => String(b?.timestamp || b?.createdAt || '').localeCompare(String(a?.timestamp || a?.createdAt || ''))
      );
      if (isPaginated) {
        return json(event, 200, applyPaginationAndFilters(allConsents, event.queryStringParameters));
      }
      return json(event, 200, { items: allConsents, total: allConsents.length });
    }
    // 0. Unified Assignable & Public-Safe Curators List (Owner + real Employees from users & employees tables)
    if (collection === 'curators') {
      if (!authUser) {
        return json(event, 401, { error: 'Требуется авторизация' });
      }
      const isStaff = Boolean(authUser && (authUser.role === 'owner' || authUser.role === 'employee'));

      const [allUsers, allEmployees] = await Promise.all([
        ydb.isV2TablesEnabled()
          ? Promise.all([
              ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'owner', scanIndexForward: false }),
              ydb.queryAllByIndex<any>({ tableName: 'users', indexName: 'role-createdAt-index', hashKey: 'role', hashValue: 'employee', scanIndexForward: false }),
            ]).then(([owners, emps]) => [...owners, ...emps])
          : ydb.scanAll<any>('users', 300),
        ydb.scanAll<any>('employees', 200),
      ]);

      const empById = new Map<string, any>();
      const empByEmail = new Map<string, any>();
      for (const emp of allEmployees || []) {
        const email = (emp.email || '').toLowerCase().trim();
        if (email.includes('test')) continue;
        if (emp.id) empById.set(emp.id, emp);
        if (email) empByEmail.set(email, emp);
      }

      const sanitizeCuratorPhone = (val?: string) => {
        const s = String(val || '').trim();
        const digits = s.replace(/[^\d]/g, '');
        return !s || digits === '78124090000' || digits === '79214567890' ? '' : s;
      };
      const sanitizeCuratorTg = (val?: string) => {
        const s = stripHtmlTagsPlain(String(val || ''), 100).trim();
        const low = s.toLowerCase();
        return !s || low === '@domexit_official' || low === 'domexit_official' || low === '@domexit_curator' || low === 'domexit_curator'
          ? ''
          : s;
      };

      const curatorMap = new Map<string, any>();

      // First add Owner & Employee accounts from users (prioritizing Owner at the top)
      const staffUsers = (allUsers || []).filter((u: any) => {
        const email = (u.email || '').toLowerCase().trim();
        if (email.includes('test')) return false;
        const r = String(u.role || '').toLowerCase();
        const ar = String(u.activeRole || '').toLowerCase();
        const rolesArr: string[] = Array.isArray(u.roles) ? u.roles.map((x: string) => String(x).toLowerCase()) : [];
        return r === 'owner' || r === 'employee' || ar === 'owner' || ar === 'employee' || rolesArr.includes('owner') || rolesArr.includes('employee');
      });

      // Sort owners first, then employees
      staffUsers.sort((a: any, b: any) => {
        const aIsOwner = a.role === 'owner' || a.activeRole === 'owner' ? 0 : 1;
        const bIsOwner = b.role === 'owner' || b.activeRole === 'owner' ? 0 : 1;
        return aIsOwner - bIsOwner;
      });

      for (const u of staffUsers) {
        const email = (u.email || '').toLowerCase().trim();
        const linkedEmp = (u.assignedEmployeeId && empById.get(u.assignedEmployeeId)) || (email ? empByEmail.get(email) : null);
        const isUserOwner = u.role === 'owner' || u.activeRole === 'owner';
        const employeeId = linkedEmp?.id || u.assignedEmployeeId || u.id;
        const dedupKey = email || u.id;
        if (curatorMap.has(dedupKey)) continue;

        const baseName =
          isUserOwner && String(u.name || '').includes('Ahmed Abdallah')
            ? 'Ahmed Abdallah (Владелец / CEO)'
            : isUserOwner
            ? `${u.name || 'Владелец'} (Владелец / CEO)`
            : linkedEmp?.name || u.name || 'Куратор DomExit';

        curatorMap.set(dedupKey, {
          id: u.id,
          userId: u.id,
          employeeId,
          ...(isStaff ? { email: u.email, permissions: linkedEmp?.permissions || ['legal_audit', 'packaging', 'matchmaker', 'closing'] } : {}),
          name: baseName,
          role: isUserOwner ? 'Владелец / CEO' : linkedEmp?.role || 'Куратор сделок',
          phone: sanitizeCuratorPhone(linkedEmp?.phone) || sanitizeCuratorPhone(u.phone),
          telegram: sanitizeCuratorTg(linkedEmp?.telegram) || sanitizeCuratorTg(u.telegram),
          whatsapp: sanitizeCuratorPhone(linkedEmp?.whatsapp) || sanitizeCuratorPhone(u.phone),
          maxProfile: linkedEmp?.maxProfile || '',
          photoUrl: linkedEmp?.photoUrl || u.photoURL || '',
          bio: linkedEmp?.bio || '',
          status: linkedEmp?.status || 'active',
          isOwner: isUserOwner,
        });
      }

      // Include any standalone active employees from employees table not already merged by email/id
      for (const emp of allEmployees || []) {
        const email = (emp.email || '').toLowerCase().trim();
        if (email.includes('test')) continue;
        const alreadyMerged =
          (email && curatorMap.has(email)) ||
          Array.from(curatorMap.values()).some((c: any) => c.id === emp.id);
        if (!alreadyMerged) {
          curatorMap.set(email || emp.id, {
            id: emp.id,
            name: emp.name,
            role: emp.role,
            phone: sanitizeCuratorPhone(emp.phone),
            telegram: sanitizeCuratorTg(emp.telegram),
            whatsapp: sanitizeCuratorPhone(emp.whatsapp),
            maxProfile: emp.maxProfile || '',
            photoUrl: emp.photoUrl || '',
            bio: emp.bio || '',
            status: emp.status || 'active',
            ...(isStaff ? { email: emp.email, permissions: emp.permissions } : {}),
            isOwner: false,
          });
        }
      }

      let assignedCuratorIds = new Set<string>();
      if (authUser && !isStaff) {
        try {
          const [buyerDeals, sellerDeals, userLots] = ydb.isV2TablesEnabled()
            ? await Promise.all([
                ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'buyerId-createdAt-index', hashKey: 'buyerId', hashValue: authUser.id }).catch(() => []),
                ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'sellerId-createdAt-index', hashKey: 'sellerId', hashValue: authUser.id }).catch(() => []),
                ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'ownerId-createdAt-index', hashKey: 'ownerId', hashValue: authUser.id }).catch(() => []),
              ])
            : [[], [], []];
          for (const rec of [...buyerDeals, ...sellerDeals, ...userLots]) {
            if (rec?.assignedEmployeeId) assignedCuratorIds.add(String(rec.assignedEmployeeId));
            if (rec?.assignedCuratorId) assignedCuratorIds.add(String(rec.assignedCuratorId));
            if (rec?.curator?.id) assignedCuratorIds.add(String(rec.curator.id));
          }
        } catch {
          // non-fatal
        }
      }

      const projectedCurators = Array.from(curatorMap.values()).map((c: any) =>
        toPublicCuratorDto(c, {
          isStaff,
          isAssignedParty:
            assignedCuratorIds.has(String(c.id)) ||
            (c.employeeId ? assignedCuratorIds.has(String(c.employeeId)) : false) ||
            (c.userId ? assignedCuratorIds.has(String(c.userId)) : false),
        })
      );

      return json(event, 200, { items: projectedCurators });
    }

    // 1. Owner-only & Append-Only Audit Logs collections
    if (OWNER_ONLY_COLLECTIONS.has(collection)) {
      const isOwner = authUser?.role === 'owner';
      const isEmployee = authUser?.role === 'employee';
      if (collection === 'audit_logs') {
        if (!authUser) {
          return json(event, 401, { error: 'Требуется авторизация' });
        }
        if (!isOwner && !isEmployee) {
          return json(event, 403, { error: 'Доступ к журналу аудита разрешен только сотрудникам платформы' });
        }
        const q = event.queryStringParameters || {};
        const qOperatorId = q['operatorId']?.trim();
        const qLotCode = q['lotCode']?.trim().toUpperCase();
        const qActionType = q['actionType']?.trim();
        const qCategory = q['category']?.trim();

        let visibleLogs: any[] = [];
        if (ydb.isV2TablesEnabled()) {
          if (qLotCode) {
            visibleLogs = await ydb.queryAllByIndex<any>({
              tableName: 'audit_logs',
              indexName: 'targetId-timestamp-index',
              hashKey: 'targetId',
              hashValue: qLotCode,
              scanIndexForward: false,
              limit: 500,
            });
          } else if (qOperatorId && isOwner) {
            visibleLogs = await ydb.queryAllByIndex<any>({
              tableName: 'audit_logs',
              indexName: 'actorId-timestamp-index',
              hashKey: 'actorId',
              hashValue: qOperatorId,
              scanIndexForward: false,
              limit: 500,
            });
          } else {
            // Query newest logs via partitionKey-timestamp-index and fallback to scanAll for legacy rows
            const [byPartition, scanned] = await Promise.all([
              ydb
                .queryAllByIndex<any>({
                  tableName: 'audit_logs',
                  indexName: 'partitionKey-timestamp-index',
                  hashKey: 'partitionKey',
                  hashValue: 'AUDIT',
                  scanIndexForward: false,
                  limit: 1000,
                })
                .catch(() => []),
              ydb.scanAll<any>('audit_logs', 1000).catch(() => []),
            ]);
            const mergedMap = new Map<string, any>();
            for (const row of [...(byPartition || []), ...(scanned || [])]) {
              if (row?.id) mergedMap.set(String(row.id), row);
            }
            visibleLogs = Array.from(mergedMap.values());
          }
        } else {
          visibleLogs = (await ydb.scanAll<any>('audit_logs', 1000)) || [];
        }

        visibleLogs = [...visibleLogs].sort((a: any, b: any) =>
          String(b?.timestamp || '').localeCompare(String(a?.timestamp || ''))
        );

        if (isEmployee) {
          const aliasSet = new Set<string>(
            [
              authUser.id,
              authUser.assignedEmployeeId,
              ...(Array.isArray((authUser as any).employeeAliases) ? (authUser as any).employeeAliases : []),
            ].filter(Boolean) as string[]
          );
          let assignedLots: any[] = [];
          if (ydb.isV2TablesEnabled()) {
            const staffIds = Array.from(aliasSet);
            const lotLists = await Promise.all(
              staffIds.map((sid) =>
                ydb.queryAllByIndex<any>({
                  tableName: 'lots',
                  indexName: 'assignedCuratorId-createdAt-index',
                  hashKey: 'assignedCuratorId',
                  hashValue: sid,
                })
              )
            );
            assignedLots = lotLists.flat();
          } else {
            assignedLots = (await ydb.scanAll<any>('lots', 500)) || [];
          }
          const myLotCodes = new Set(
            assignedLots
              .filter((l: any) => isEmployeeAssignedToRecord(authUser, l))
              .map((l: any) => String(l.lotCode || l.id || '').toUpperCase())
          );
          visibleLogs = visibleLogs.filter(
            (log: any) =>
              (log.operatorId && aliasSet.has(String(log.operatorId))) ||
              (log.actorId && aliasSet.has(String(log.actorId))) ||
              (log.performedBy && aliasSet.has(String(log.performedBy))) ||
              (log.lotCode && myLotCodes.has(String(log.lotCode).toUpperCase()))
          );
        }

        // Enrich document_uploaded rows missing payload.objectKey & merge historical pep_signatures (P2)
        try {
          const needsDocEnrich = visibleLogs.some(
            (l: any) => l?.actionType === 'document_uploaded' && !l?.payload?.objectKey
          );
          const [vaultDocs, pepSigs] = await Promise.all([
            needsDocEnrich ? ydb.scanAll<any>('documents_vault', 500).catch(() => []) : Promise.resolve([]),
            ydb.scanAll<any>('pep_signatures', 500).catch(() => []),
          ]);

          if (needsDocEnrich && vaultDocs.length > 0) {
            const docsById = new Map<string, any>();
            for (const d of vaultDocs) {
              if (d?.id) docsById.set(String(d.id), d);
            }
            visibleLogs = visibleLogs.map((l: any) => {
              if (l?.actionType !== 'document_uploaded' || l?.payload?.objectKey) return l;
              const matchedDoc =
                (l.entityId && docsById.get(String(l.entityId))) ||
                vaultDocs.find(
                  (d: any) =>
                    (l.dealId && d.dealId === l.dealId) ||
                    (l.lotCode && String(d.lotCode || d.lotId || '').toUpperCase() === String(l.lotCode).toUpperCase())
                );
              if (!matchedDoc) return l;
              return {
                ...l,
                payload: {
                  ...(l.payload || {}),
                  docId: matchedDoc.id,
                  objectKey: matchedDoc.objectKey || matchedDoc.s3Key || '',
                  fileName: matchedDoc.fileName || matchedDoc.name || '',
                  bucket: matchedDoc.bucket || '',
                  category: matchedDoc.category || '',
                  mimeType: matchedDoc.mimeType || '',
                },
              };
            });
          }

          if (pepSigs.length > 0) {
            const existingPepSigIds = new Set(
              visibleLogs
                .filter((l: any) => l?.actionType === 'pep_signed' && l?.payload?.signatureId)
                .map((l: any) => String(l.payload.signatureId))
            );
            const syntheticPepLogs: any[] = [];
            for (const sig of pepSigs) {
              if (!sig?.id || existingPepSigIds.has(String(sig.id))) continue;
              const sigLot = String(sig.lotCode || '').trim().toUpperCase();
              if (isEmployee && sigLot) {
                // Only include if assigned or actor matches
                const aliasSet = new Set<string>(
                  [
                    authUser.id,
                    authUser.assignedEmployeeId,
                    ...(Array.isArray((authUser as any).employeeAliases) ? (authUser as any).employeeAliases : []),
                  ].filter(Boolean) as string[]
                );
                if (!aliasSet.has(String(sig.userId || '')) && !visibleLogs.some((vl: any) => String(vl.lotCode || '').toUpperCase() === sigLot)) {
                  continue;
                }
              }
              syntheticPepLogs.push({
                id: `aud-pep-${sig.id}`,
                action: 'PEP_SIGNED',
                actionType: 'pep_signed',
                category: 'pep',
                title: `Подписан документ ПЭП: ${sig.documentTitle || sig.documentType || 'Документ'}`,
                description: `Сертификат ПЭП #${sig.id}`,
                actorId: sig.userId || 'client',
                actorName: sig.signerName || sig.userName || 'Подписант',
                actorRole: sig.signerRole || 'client',
                entityType: 'pep_signature',
                entityId: sig.id,
                lotCode: sigLot || undefined,
                dealId: sig.dealId || undefined,
                timestamp: sig.signedAt || sig.createdAt || new Date().toISOString(),
                payload: {
                  signatureId: sig.id,
                  documentType: sig.documentType,
                  certificateUrl: `/api/pep/certificate/${sig.id}`,
                  fileName: `PEP-Certificate-${sigLot || sig.id}.html`,
                },
              });
            }
            if (syntheticPepLogs.length > 0) {
              visibleLogs = [...visibleLogs, ...syntheticPepLogs].sort((a: any, b: any) =>
                String(b?.timestamp || '').localeCompare(String(a?.timestamp || ''))
              );
            }
          }
        } catch {
          // Non-fatal enrichment
        }
        if (qOperatorId) {
          visibleLogs = visibleLogs.filter(
            (l: any) => l.operatorId === qOperatorId || l.actorId === qOperatorId || l.performedBy === qOperatorId
          );
        }
        if (qLotCode) {
          visibleLogs = visibleLogs.filter((l: any) => String(l.lotCode || '').toUpperCase() === qLotCode);
        }
        if (qActionType || qCategory) {
          visibleLogs = visibleLogs.filter((l: any) => {
            if (qActionType === 'pep_signed' || qCategory === 'pep') {
              return (
                l.actionType === 'pep_signed' ||
                l.category === 'pep' ||
                String(l.actionLabel || l.title || '').includes('ПЭП')
              );
            }
            if (qActionType && l.actionType !== qActionType && l.action !== qActionType) {
              return false;
            }
            if (qCategory && l.category !== qCategory) {
              return false;
            }
            return true;
          });
        }
        if (isPaginated) {
          return json(event, 200, applyPaginationAndFilters(visibleLogs, event.queryStringParameters));
        }
        return json(event, 200, { items: visibleLogs, total: visibleLogs.length });
      }

      if (!authUser) {
        return json(event, 401, { error: 'Требуется авторизация' });
      }
      if (!isOwner) {
        return json(event, 403, { error: 'Доступ ограничен владельцем платформы (owner)' });
      }

      if (id) {
        const item = await ydb.getItem(collection, id);
        if (!item) return json(event, 404, { error: 'Запись не найдена' });
        if (collection === 'users') return json(event, 200, { item: stripLegacyTelegramHtml(sanitizeUserForClient(item)) });
        return json(event, 200, { item });
      }

      const roleFilter = event.queryStringParameters?.role?.trim();
      let all =
        collection === 'users' && ydb.isV2TablesEnabled() && roleFilter
          ? await ydb.queryAllByIndex({
              tableName: 'users',
              indexName: 'role-createdAt-index',
              hashKey: 'role',
              hashValue: roleFilter,
              scanIndexForward: false,
            })
          : await ydb.scanAll(collection);
      if (collection === 'users') {
        all = (all || []).map((u: any) => stripLegacyTelegramHtml(sanitizeUserForClient(u)));
      }

      if (collection === 'legal_documents' || collection === 'legal_revisions') {
        try {
          const tokenMap = await getCompanyTemplateTokenMap(ydb, cfg.PUBLIC_BASE_URL);
          const interpolated = (all || []).map((entry: any) => interpolateRecordTemplates(entry, tokenMap));
          if (isPaginated) {
            return json(event, 200, applyPaginationAndFilters(interpolated, event.queryStringParameters));
          }
          return json(event, 200, { items: interpolated });
        } catch {
          if (isPaginated) {
            return json(event, 200, applyPaginationAndFilters(all, event.queryStringParameters));
          }
          return json(event, 200, { items: all });
        }
      }

      if (isPaginated) {
        return json(event, 200, applyPaginationAndFilters(all, event.queryStringParameters));
      }
      return json(event, 200, { items: all });
    }

    // 2. Staff collections (with accredited partner access to own partner records & preliminary requests)
    if (STAFF_COLLECTIONS.has(collection)) {
      if (!authUser) {
        return json(event, 401, { error: 'Требуется авторизация' });
      }

      const isOwner = authUser.role === 'owner';
      const isStaff = isOwner || authUser.role === 'employee';
      const isPartner = Boolean(
        authUser.isPartnerApproved ||
        authUser.roles?.includes('partner') ||
        authUser.role === 'partner' ||
        authUser.activeRole === 'partner'
      );

      // Partners & partner_applications full access is owner-only (employees get 403; partners only see self)
      if ((collection === 'partners' || collection === 'partner_applications') && !isOwner && !isPartner) {
        return json(event, 403, { error: 'Доступ к партнерской базе разрешен только владельцу платформы' });
      }

      const isPartnerAllowedCol =
        collection === 'partners' ||
        collection === 'partner_applications' ||
        collection === 'partner_preliminary_requests';

      if (!isStaff && (!isPartner || !isPartnerAllowedCol)) {
        return json(event, 403, { error: 'Доступ разрешен только сотрудникам платформы' });
      }

      if (id) {
        const item = await ydb.getItem(collection, id);
        if (!item) return json(event, 404, { error: 'Запись не найдена' });

        if (!isOwner && (collection === 'partners' || collection === 'partner_applications')) {
          const cleanEmail = (authUser.email || '').trim().toLowerCase();
          const partnerId = authUser.partnerId || authUser.id;
          const partnerRef = authUser.partnerRefCode || authUser.referralCode;
          const isSelf =
            item.userId === authUser.id ||
            item.uid === authUser.id ||
            (cleanEmail && item.email?.trim().toLowerCase() === cleanEmail) ||
            item.id === partnerId ||
            (partnerRef && item.referralCode === partnerRef);
          if (!isSelf) return json(event, 403, { error: 'Доступ к чужой партнерской записи запрещен' });
        } else if (!isStaff && isPartner && collection === 'partner_preliminary_requests') {
          const partnerId = authUser.partnerId || authUser.id;
          const partnerRef = authUser.partnerRefCode || authUser.referralCode;
          const isMyRequest =
            item.partnerId === authUser.id ||
            item.partnerId === partnerId ||
            item.userId === authUser.id ||
            (partnerRef && item.partnerRefCode === partnerRef);
          if (!isMyRequest) return json(event, 403, { error: 'Доступ к чужой брони запрещен' });
        }

        return json(event, 200, { item: collection === 'employees' ? stripLegacyTelegramHtml(item) : item });
      }

      if (collection === 'deal_messages' || collection === 'curator_messages') {
        const items = await getVisibleChatMessages(authUser, ydb);
        return json(event, 200, { items, total: items.length });
      }

      const all = await ydb.scanAll(collection);
      let visibleItems = all;

      if (collection === 'employees') {
        const allUsers = ydb.isV2TablesEnabled()
          ? await Promise.all([
              ydb
                .queryAllByIndex<any>({
                  tableName: 'users',
                  indexName: 'role-createdAt-index',
                  hashKey: 'role',
                  hashValue: 'owner',
                  scanIndexForward: false,
                })
                .catch(() => []),
              ydb
                .queryAllByIndex<any>({
                  tableName: 'users',
                  indexName: 'role-createdAt-index',
                  hashKey: 'role',
                  hashValue: 'employee',
                  scanIndexForward: false,
                })
                .catch(() => []),
            ]).then(([owners, emps]) => [...owners, ...emps])
          : await ydb.scanAll<any>('users', 300).catch(() => []);

        const userById = new Map<string, any>();
        const userByAssignedEmpId = new Map<string, any>();
        const userByEmail = new Map<string, any>();
        for (const u of allUsers || []) {
          if (!u) continue;
          if (u.id) userById.set(String(u.id), u);
          if (u.assignedEmployeeId) userByAssignedEmpId.set(String(u.assignedEmployeeId), u);
          const uEmail = String(u.email || '').trim().toLowerCase();
          if (uEmail) userByEmail.set(uEmail, u);
        }

        const scoreEmployee = (emp: any): number => {
          let score = 0;
          if (emp?.id && userByAssignedEmpId.has(String(emp.id))) score += 100;
          if (emp?.userId && userById.has(String(emp.userId))) score += 50;
          if (emp?.id && userById.has(String(emp.id))) score += 25;
          const eEmail = String(emp?.email || '').trim().toLowerCase();
          if (eEmail && userByEmail.has(eEmail)) score += 15;
          if (emp?.status === 'active') score += 10;
          if (emp?.phone || emp?.telegram || emp?.photoUrl) score += 5;
          return score;
        };

        const dedupByEmail = new Map<string, any>();
        const noEmailById = new Map<string, any>();
        for (const emp of visibleItems || []) {
          if (!emp) continue;
          const eEmail = String(emp.email || '').trim().toLowerCase();
          if (!eEmail) {
            const key = String(emp.id || Math.random());
            if (!noEmailById.has(key)) noEmailById.set(key, emp);
            continue;
          }
          const existing = dedupByEmail.get(eEmail);
          if (!existing) {
            dedupByEmail.set(eEmail, emp);
            continue;
          }
          const nextScore = scoreEmployee(emp);
          const prevScore = scoreEmployee(existing);
          if (nextScore > prevScore) {
            dedupByEmail.set(eEmail, emp);
          } else if (nextScore === prevScore) {
            const nextTs = String(emp.updatedAt || emp.createdAt || '');
            const prevTs = String(existing.updatedAt || existing.createdAt || '');
            if (nextTs > prevTs) {
              dedupByEmail.set(eEmail, emp);
            }
          }
        }
        visibleItems = [...dedupByEmail.values(), ...noEmailById.values()];
      }

      if (!isOwner && (collection === 'partners' || collection === 'partner_applications')) {
        const cleanEmail = (authUser.email || '').trim().toLowerCase();
        const partnerId = authUser.partnerId || authUser.id;
        const partnerRef = authUser.partnerRefCode || authUser.referralCode;
        visibleItems = all.filter((item: any) =>
          item.userId === authUser.id ||
          item.uid === authUser.id ||
          (cleanEmail && item.email?.trim().toLowerCase() === cleanEmail) ||
          item.id === partnerId ||
          (partnerRef && item.referralCode === partnerRef)
        );
      } else if (!isStaff && isPartner && collection === 'partner_preliminary_requests') {
        const partnerId = authUser.partnerId || authUser.id;
        const partnerRef = authUser.partnerRefCode || authUser.referralCode;
        visibleItems = all.filter((item: any) =>
          item.partnerId === authUser.id ||
          item.partnerId === partnerId ||
          item.userId === authUser.id ||
          (partnerRef && item.partnerRefCode === partnerRef)
        );
      }

      if (collection === 'partners' || collection === 'partner_applications') {
        const decodePartnerFields = (rec: any) => {
          if (!rec || typeof rec !== 'object') return rec;
          const out = { ...rec };
          for (const field of ['companyName', 'company', 'agencyName', 'specialization', 'comment', 'notes', 'name', 'fullName', 'organization']) {
            if (typeof out[field] === 'string' && out[field].includes('&')) {
              out[field] = stripHtmlTagsPlain(out[field], 2000);
            }
          }
          return out;
        };
        visibleItems = visibleItems.map(decodePartnerFields);
      }

      if (collection === 'employees') {
        visibleItems = (visibleItems || []).map((e: any) => stripLegacyTelegramHtml(e));
      }

      if (isPaginated) {
        return json(event, 200, applyPaginationAndFilters(visibleItems, event.queryStringParameters));
      }
      return json(event, 200, { items: visibleItems });
    }

    // 3. Client isolated collections (with partner deal & request attribution)
    if (CLIENT_ISOLATED_COLLECTIONS.has(collection)) {
      if (!authUser) {
        return json(event, 401, { error: 'Требуется авторизация' });
      }

      const isOwner = authUser.role === 'owner';
      const isStaff = isOwner || authUser.role === 'employee';
      const isPartner = Boolean(
        authUser.isPartnerApproved ||
        authUser.roles?.includes('partner') ||
        authUser.role === 'partner' ||
        authUser.activeRole === 'partner'
      );
      const partnerRef = authUser.partnerRefCode || authUser.referralCode;
      const partnerId = authUser.partnerId || authUser.id;

      if (id) {
        const item = await ydb.getItem(collection, id);
        if (!item) return json(event, 404, { error: 'Запись не найдена' });

        // user_consents strict privacy: only owner can view arbitrary users' consents (clients/employees see only self)
        if (collection === 'user_consents' && authUser.role !== 'owner') {
          if (item.userId !== authUser.id && (!authUser.clientCode || item.clientCode !== authUser.clientCode)) {
            return json(event, 403, { error: 'Доступ к чужим согласиям 152-ФЗ запрещен' });
          }
          return json(event, 200, { item });
        }

        if (!isStaff) {
          if (collection === 'documents_vault') {
            const isSelfDoc =
              item.ownerId === authUser.id ||
              item.uploadedByUid === authUser.id ||
              item.uploadedBy === authUser.id ||
              item.userId === authUser.id ||
              (authUser.clientCode && item.clientCode === authUser.clientCode);

            if (!isSelfDoc) {
              // Check seller ownership or verified winner / deal participant access
              const targetCode = String(item.lotCode || item.lotId || item.entityId || '').trim().toUpperCase();
              const targetDealId = String(item.dealId || (item.entityType === 'deal' ? item.entityId : '') || '').trim().toUpperCase();
              const [buyerDeals, sellerDeals, buyerApps, sellerLots] = ydb.isV2TablesEnabled()
                ? await Promise.all([
                    ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'buyerId-createdAt-index', hashKey: 'buyerId', hashValue: authUser.id }).catch(() => []),
                    ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'sellerId-createdAt-index', hashKey: 'sellerId', hashValue: authUser.id }).catch(() => []),
                    ydb.queryAllByIndex<any>({ tableName: 'buyer_applications', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: authUser.id }).catch(() => []),
                    ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'ownerId-createdAt-index', hashKey: 'ownerId', hashValue: authUser.id }).catch(() => []),
                  ])
                : await Promise.all([
                    ydb.scanAll<any>('deals', 300),
                    Promise.resolve([]),
                    ydb.scanAll<any>('buyer_applications', 300),
                    ydb.scanAll<any>('lots', 300),
                  ]);

              const ownsLot = (sellerLots || []).some(
                (l: any) =>
                  (l.sellerId === authUser.id || l.sellerUserId === authUser.id || l.ownerId === authUser.id) &&
                  (String(l.lotCode || '').trim().toUpperCase() === targetCode || String(l.id || '').trim().toUpperCase() === targetCode)
              );

              const inDeal = [...(buyerDeals || []), ...(sellerDeals || [])].some(
                (d: any) =>
                  (d.buyerId === authUser.id || d.buyerUserId === authUser.id || d.sellerId === authUser.id || d.sellerUserId === authUser.id) &&
                  ((targetCode && (String(d.lotCode || '').trim().toUpperCase() === targetCode || String(d.lotId || '').trim().toUpperCase() === targetCode)) ||
                    (targetDealId && (String(d.id || '').trim().toUpperCase() === targetDealId || String(d.dealId || '').trim().toUpperCase() === targetDealId)))
              );

              const isVerifiedWinner = (buyerApps || []).some((a: any) => {
                const st = String(a.status || a.queueStatus || '');
                return (
                  String(a.userId) === String(authUser.id) &&
                  ['priority_1', 'in_deal', 'completed'].includes(st) &&
                  ((targetCode && (String(a.lotCode || '').trim().toUpperCase() === targetCode || String(a.lotId || '').trim().toUpperCase() === targetCode)) ||
                    (targetDealId && String(a.dealId || '').trim().toUpperCase() === targetDealId))
                );
              });

              const docVisibleToWinner =
                item.status === 'approved' ||
                item.entityType === 'deal' ||
                item.category === 'lot_passport' ||
                item.category === 'investment_memo' ||
                item.category === 'audit_report';

              if (!ownsLot && !((inDeal || isVerifiedWinner) && docVisibleToWinner)) {
                return json(event, 403, { error: 'Доступ к чужому документу запрещен' });
              }
            }
            return json(event, 200, { item });
          }

          if (collection === 'deals') {
            const scopedDeal = toScopedDealDto(item, authUser);
            if (!scopedDeal) {
              return json(event, 403, { error: 'Доступ к чужой сделке запрещен' });
            }
            return json(event, 200, { item: scopedDeal });
          }

          const isOwnerOfRecord =
            item.userId === authUser.id ||
            item.sellerId === authUser.id ||
            item.buyerId === authUser.id ||
            item.senderId === authUser.id;

          const isPartnerOfRecord = isPartner && (
            (partnerRef && (
              item.partnerRefCode?.toUpperCase() === partnerRef.toUpperCase() ||
              item.referredByPartnerCode?.toUpperCase() === partnerRef.toUpperCase()
            )) ||
            (partnerId && (
              item.partnerId === partnerId ||
              item.referredByPartnerId === partnerId
            ))
          );

          if (!isOwnerOfRecord && !isPartnerOfRecord) {
            return json(event, 403, { error: 'Доступ к чужой записи запрещен' });
          }
        } else if (authUser.role === 'employee') {
          const scope = await getEmployeeAssignedScope(authUser, ydb);
          const itemLotCode = String(item.lotCode || item.lotId || (item.entityType === 'lot' ? item.entityId : '') || '').trim().toUpperCase();
          const itemDealId = String(item.dealId || (collection === 'deals' ? item.id : '') || (item.entityType === 'deal' ? item.entityId : '') || '').trim().toUpperCase();
          const itemEntityId = String(item.entityId || '').trim().toUpperCase();
          const isOwnClientRecord = Boolean(
            item.sellerUserId === authUser.id ||
              item.sellerId === authUser.id ||
              item.buyerUserId === authUser.id ||
              item.buyerId === authUser.id ||
              item.userId === authUser.id ||
              item.uid === authUser.id ||
              item.ownerId === authUser.id
          );

          let isAssignedDocOrRecord = false;
          if (collection === 'deals') {
            isAssignedDocOrRecord = Boolean(
              isEmployeeAssignedToRecord(authUser, item) ||
                (!hasExplicitCuratorAssignment(item) &&
                  ((itemLotCode && scope.assignedLotCodes.has(itemLotCode)) ||
                    (itemDealId && scope.assignedDealIds.has(itemDealId))))
            );
          } else if (collection === 'documents_vault') {
            isAssignedDocOrRecord = Boolean(
              (itemLotCode && scope.assignedLotCodes.has(itemLotCode)) ||
                (itemDealId && scope.assignedDealIds.has(itemDealId)) ||
                (itemEntityId && (scope.assignedLotCodes.has(itemEntityId) || scope.assignedDealIds.has(itemEntityId)))
            );
          } else if (isOwnClientRecord) {
            isAssignedDocOrRecord = true;
          } else if (hasExplicitCuratorAssignment(item)) {
            isAssignedDocOrRecord = isEmployeeAssignedToRecord(authUser, item);
          } else {
            isAssignedDocOrRecord = Boolean(
              (itemLotCode && scope.assignedLotCodes.has(itemLotCode)) ||
                (itemDealId && scope.assignedDealIds.has(itemDealId)) ||
                (itemEntityId && (scope.assignedLotCodes.has(itemEntityId) || scope.assignedDealIds.has(itemEntityId)))
            );
          }

          if (!isAssignedDocOrRecord) {
            return json(event, 403, {
              error: 'Доступ ограничен: объект или сделка не назначены вам',
              code: 'NOT_ASSIGNED_TO_LOT',
            });
          }
        }
        return json(event, 200, { item });
      }

      // Full GET user_consents is restricted: 403 for employees, own records for clients, all for owner
      if (collection === 'user_consents' && authUser.role === 'employee') {
        return json(event, 403, { error: 'Реестр согласий пользователей доступен только владельцу платформы' });
      }

      if (collection === 'deal_messages' || collection === 'curator_messages') {
        const items = await getVisibleChatMessages(authUser, ydb);
        return json(event, 200, { items, total: items.length });
      }

      // Employee server-side scoping across ALL client-isolated operational collections (BUG-314 & BUG-105 self-seller)
      if (authUser.role === 'employee') {
        const scope = await getEmployeeAssignedScope(authUser, ydb);
        const staffIds = getEmployeeStaffIds(authUser);
        const statusParamEmp = event.queryStringParameters?.status?.trim()?.toLowerCase();
        const isOwnClientRecord = (item: any): boolean =>
          Boolean(
            item &&
              (item.sellerUserId === authUser.id ||
                item.sellerId === authUser.id ||
                item.buyerUserId === authUser.id ||
                item.buyerId === authUser.id ||
                item.userId === authUser.id ||
                item.uid === authUser.id ||
                item.ownerId === authUser.id)
          );
        const isRecordAssignedOrOwnedByEmployee = (item: any): boolean => {
          if (!item) return false;
          if (isOwnClientRecord(item)) return true;
          if (hasExplicitCuratorAssignment(item)) {
            return isEmployeeAssignedToRecord(authUser, item);
          }
          const lc = String(item.lotCode || item.lotId || (item.entityType === 'lot' ? item.entityId : '') || '').trim().toUpperCase();
          const did = String(item.dealId || (item.entityType === 'deal' ? item.entityId : '') || '').trim().toUpperCase();
          const eid = String(item.entityId || '').trim().toUpperCase();
          return Boolean(
            (lc && scope.assignedLotCodes.has(lc)) ||
              (did && scope.assignedDealIds.has(did)) ||
              (eid && (scope.assignedLotCodes.has(eid) || scope.assignedDealIds.has(eid)))
          );
        };

        let empItems: any[] = [];
        if (collection === 'deals') {
          const byId = new Map<string, any>();
          for (const d of scope.assignedDeals) {
            if (d?.id) byId.set(d.id, d);
          }
          empItems = Array.from(byId.values());
        } else if (collection === 'buyer_applications') {
          let candidateApps: any[] = [];
          if (ydb.isV2TablesEnabled()) {
            const lotKeys = Array.from(scope.assignedLotCodes).slice(0, 50);
            const [byCurator, byLot, byUser] = await Promise.all([
              Promise.all(
                staffIds.map((sid) =>
                  ydb.queryAllByIndex<any>({
                    tableName: 'buyer_applications',
                    indexName: 'assignedCuratorId-createdAt-index',
                    hashKey: 'assignedCuratorId',
                    hashValue: sid,
                    scanIndexForward: false,
                  }).catch(() => [])
                )
              ),
              Promise.all(
                lotKeys.map((lk) =>
                  ydb.queryAllByIndex<any>({
                    tableName: 'buyer_applications',
                    indexName: 'lotId-createdAt-index',
                    hashKey: 'lotId',
                    hashValue: lk,
                    scanIndexForward: false,
                  }).catch(() => [])
                )
              ),
              ydb.queryAllByIndex<any>({
                tableName: 'buyer_applications',
                indexName: 'userId-createdAt-index',
                hashKey: 'userId',
                hashValue: authUser.id,
                scanIndexForward: false,
              }).catch(() => []),
            ]);
            const byId = new Map<string, any>();
            for (const a of [...byCurator.flat(), ...byLot.flat(), ...(byUser || [])]) {
              if (a?.id && !byId.has(a.id)) byId.set(a.id, a);
            }
            candidateApps = Array.from(byId.values());
          } else {
            candidateApps = (await ydb.scanAll<any>('buyer_applications', 500).catch(() => [])) || [];
          }
          empItems = candidateApps.filter(isRecordAssignedOrOwnedByEmployee);
        } else if (collection === 'seller_requests') {
          let candidateReqs: any[] = [];
          if (ydb.isV2TablesEnabled()) {
            const sellerReqIds = Array.from(
              new Set(
                scope.assignedLots
                  .map((l: any) => String(l?.sellerRequestId || '').trim())
                  .filter(Boolean)
              )
            ).slice(0, 50);
            const [byCurator, byUser, byDirectIds] = await Promise.all([
              Promise.all(
                staffIds.map((sid) =>
                  ydb.queryAllByIndex<any>({
                    tableName: 'seller_requests',
                    indexName: 'assignedCuratorId-createdAt-index',
                    hashKey: 'assignedCuratorId',
                    hashValue: sid,
                    scanIndexForward: false,
                  }).catch(() => [])
                )
              ),
              ydb.queryAllByIndex<any>({
                tableName: 'seller_requests',
                indexName: 'userId-createdAt-index',
                hashKey: 'userId',
                hashValue: authUser.id,
                scanIndexForward: false,
              }).catch(() => []),
              Promise.all(
                sellerReqIds.map((reqId) => ydb.getItem<any>('seller_requests', reqId).catch(() => null))
              ),
            ]);
            const byId = new Map<string, any>();
            for (const r of [...byCurator.flat(), ...(byUser || []), ...byDirectIds]) {
              if (r?.id && !byId.has(r.id)) byId.set(r.id, r);
            }
            candidateReqs = Array.from(byId.values());
          } else {
            candidateReqs = (await ydb.scanAll<any>('seller_requests', 500).catch(() => [])) || [];
          }
          empItems = candidateReqs.filter(isRecordAssignedOrOwnedByEmployee);
        } else {
          const allCol = await ydb.scanAll<any>(collection, 500);
          if (collection === 'buy_boxes') {
            const appsCol = await ydb.scanAll<any>('buyer_applications', 500);
            const allowedBuyerIds = new Set(
              (appsCol || [])
                .filter((a: any) => {
                  const lc = String(a.lotCode || a.lotId || '').trim().toUpperCase();
                  return lc && scope.assignedLotCodes.has(lc);
                })
                .map((a: any) => String(a.userId || ''))
                .filter(Boolean)
            );
            empItems = (allCol || []).filter(
              (bb: any) => isOwnClientRecord(bb) || (bb.userId && allowedBuyerIds.has(String(bb.userId)))
            );
          } else if (collection === 'documents_vault') {
            empItems = (allCol || []).filter((item: any) => {
              const lc = String(item.lotCode || item.lotId || (item.entityType === 'lot' ? item.entityId : '') || '').trim().toUpperCase();
              const did = String(item.dealId || (item.entityType === 'deal' ? item.entityId : '') || '').trim().toUpperCase();
              const eid = String(item.entityId || '').trim().toUpperCase();
              return (
                (lc && scope.assignedLotCodes.has(lc)) ||
                (did && scope.assignedDealIds.has(did)) ||
                (eid && (scope.assignedLotCodes.has(eid) || scope.assignedDealIds.has(eid)))
              );
            });
          } else {
            empItems = (allCol || []).filter(isRecordAssignedOrOwnedByEmployee);
          }
        }

        if (statusParamEmp && !isPaginated) {
          empItems = empItems.filter(
            (item: any) => String(item?.status || '').trim().toLowerCase() === statusParamEmp
          );
        }

        const fields = event.queryStringParameters?.fields;
        if (collection === 'deals' && fields === 'summary') {
          empItems = empItems.map(projectDealForAdminSummary);
        }
        return isPaginated
          ? json(event, 200, applyPaginationAndFilters(empItems, event.queryStringParameters), {
              extraHeaders: { 'Cache-Control': 'private, no-store' },
            })
          : json(event, 200, { items: empItems }, {
              extraHeaders: { 'Cache-Control': 'private, no-store' },
            });
      }

      const statusParam = event.queryStringParameters?.status?.trim();
      let all: any[] = [];

      if (ydb.isV2TablesEnabled()) {
        if (!isOwner && !isPartner) {
          if (collection === 'buy_boxes' || collection === 'buyer_applications' || collection === 'seller_requests') {
            all = await ydb.queryAllByIndex<any>({
              tableName: collection,
              indexName: 'userId-createdAt-index',
              hashKey: 'userId',
              hashValue: authUser.id,
              scanIndexForward: false,
            });
          } else if (collection === 'pep_signatures') {
            all = await ydb.queryAllByIndex<any>({
              tableName: 'pep_signatures',
              indexName: 'userId-signedAt-index',
              hashKey: 'userId',
              hashValue: authUser.id,
              scanIndexForward: false,
            });
          } else if (collection === 'deals') {
            const [asBuyer, asSeller] = await Promise.all([
              ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'buyerId-createdAt-index', hashKey: 'buyerId', hashValue: authUser.id, scanIndexForward: false }),
              ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'sellerId-createdAt-index', hashKey: 'sellerId', hashValue: authUser.id, scanIndexForward: false }),
            ]);
            all = Array.from(new Map([...asBuyer, ...asSeller].map((d: any) => [d.id, d])).values());
          } else if (collection === 'documents_vault') {
            // Fetch user's own uploaded documents
            const ownDocs = await ydb.queryAllByIndex<any>({
              tableName: 'documents_vault',
              indexName: 'ownerId-uploadedAt-index',
              hashKey: 'ownerId',
              hashValue: authUser.id,
              scanIndexForward: false,
            }).catch(() => []);

            // Identify all lots and deals where user is winning buyer, deal participant, or seller
            const [asBuyerDeals, asSellerDeals, buyerApps, sellerLots] = await Promise.all([
              ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'buyerId-createdAt-index', hashKey: 'buyerId', hashValue: authUser.id, scanIndexForward: false }).catch(() => []),
              ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'sellerId-createdAt-index', hashKey: 'sellerId', hashValue: authUser.id, scanIndexForward: false }).catch(() => []),
              ydb.queryAllByIndex<any>({ tableName: 'buyer_applications', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: authUser.id, scanIndexForward: false }).catch(() => []),
              ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'ownerId-createdAt-index', hashKey: 'ownerId', hashValue: authUser.id, scanIndexForward: false }).catch(() => []),
            ]);

            const authorizedLotCodes = new Set<string>();
            const authorizedDealIds = new Set<string>();

            for (const d of [...asBuyerDeals, ...asSellerDeals]) {
              if (d.id) authorizedDealIds.add(String(d.id).trim().toUpperCase());
              if (d.dealId) authorizedDealIds.add(String(d.dealId).trim().toUpperCase());
              if (d.lotCode) authorizedLotCodes.add(String(d.lotCode).trim().toUpperCase());
              if (d.lotId) authorizedLotCodes.add(String(d.lotId).trim().toUpperCase());
            }

            for (const a of buyerApps) {
              const status = String(a.status || a.queueStatus || '');
              if (['priority_1', 'in_deal', 'completed'].includes(status)) {
                if (a.lotCode) authorizedLotCodes.add(String(a.lotCode).trim().toUpperCase());
                if (a.lotId) authorizedLotCodes.add(String(a.lotId).trim().toUpperCase());
                if (a.dealId) authorizedDealIds.add(String(a.dealId).trim().toUpperCase());
              }
            }

            for (const l of sellerLots) {
              if (l.lotCode) authorizedLotCodes.add(String(l.lotCode).trim().toUpperCase());
              if (l.id) authorizedLotCodes.add(String(l.id).trim().toUpperCase());
            }

            const qEntityId = String(event.queryStringParameters?.entityId || event.queryStringParameters?.lotId || '').trim().toUpperCase();
            if (qEntityId && (authorizedLotCodes.has(qEntityId) || authorizedDealIds.has(qEntityId))) {
              authorizedLotCodes.add(qEntityId);
            }

            const externalDocLists = await Promise.all([
              ...Array.from(authorizedLotCodes).map((code) =>
                ydb.queryAllByIndex<any>({ tableName: 'documents_vault', indexName: 'lotId-uploadedAt-index', hashKey: 'lotId', hashValue: code, scanIndexForward: false }).catch(() => [])
              ),
              ...Array.from(authorizedDealIds).map((dealId) =>
                ydb.queryAllByIndex<any>({ tableName: 'documents_vault', indexName: 'lotId-uploadedAt-index', hashKey: 'lotId', hashValue: dealId, scanIndexForward: false }).catch(() => [])
              ),
            ]);

            const docMap = new Map<string, any>();
            for (const doc of ownDocs) {
              if (doc.id) docMap.set(doc.id, doc);
            }
            for (const doc of externalDocLists.flat()) {
              if (!doc || !doc.id) continue;
              const isApproved = doc.status === 'approved';
              const isDealDoc = doc.entityType === 'deal';
              const isLotPassportOrReport = doc.category === 'lot_passport' || doc.category === 'investment_memo' || doc.category === 'audit_report';
              if (isApproved || isDealDoc || isLotPassportOrReport) {
                docMap.set(doc.id, doc);
              }
            }
            all = Array.from(docMap.values());
          } else {
            all = await ydb.scanAll(collection);
          }
        } else if (
          isOwner &&
          statusParam &&
          (collection === 'deals' || collection === 'buyer_applications' || collection === 'seller_requests' || collection === 'buy_boxes')
        ) {
          all = await ydb.queryAllByIndex<any>({
            tableName: collection,
            indexName: 'status-createdAt-index',
            hashKey: 'status',
            hashValue: statusParam,
            scanIndexForward: false,
          });
        } else {
          all = await ydb.scanAll(collection);
        }
      } else {
        all = await ydb.scanAll(collection);
      }

      let visibleItems = isOwner
        ? all
        : all.filter((item: any) => {
            const isOwnerOfRecord =
              item.userId === authUser.id ||
              item.ownerId === authUser.id ||
              item.uploadedByUid === authUser.id ||
              (authUser.clientCode && item.clientCode === authUser.clientCode) ||
              item.sellerId === authUser.id ||
              item.buyerId === authUser.id ||
              item.senderId === authUser.id;
            if (isOwnerOfRecord) return true;

            if (collection === 'documents_vault') {
              // Any item in `all` for documents_vault was specifically verified for authorized lots/deals
              return true;
            }

            if (isPartner) {
              const isPartnerOfRecord =
                (partnerRef && (
                  item.partnerRefCode?.toUpperCase() === partnerRef.toUpperCase() ||
                  item.referredByPartnerCode?.toUpperCase() === partnerRef.toUpperCase()
                )) ||
                (partnerId && (
                  item.partnerId === partnerId ||
                  item.referredByPartnerId === partnerId
                ));
              if (isPartnerOfRecord) return true;
            }
            return false;
          });

      const fields = event.queryStringParameters?.fields;
      if (collection === 'deals') {
        if (isOwner) {
          if (fields === 'summary') {
            visibleItems = visibleItems.map(projectDealForAdminSummary);
          }
        } else {
          visibleItems = visibleItems
            .map((d: any) => toScopedDealDto(d, authUser))
            .filter(Boolean);
        }
      }

      if (collection === 'partners' || collection === 'partner_applications') {
        const decodePartnerFields = (rec: any) => {
          if (!rec || typeof rec !== 'object') return rec;
          const out = { ...rec };
          for (const field of ['companyName', 'company', 'agencyName', 'specialization', 'comment', 'notes', 'name', 'fullName', 'organization']) {
            if (typeof out[field] === 'string' && out[field].includes('&')) {
              out[field] = stripHtmlTagsPlain(out[field], 2000);
            }
          }
          return out;
        };
        visibleItems = visibleItems.map(decodePartnerFields);
      }

      if (isPaginated) {
        return json(event, 200, applyPaginationAndFilters(visibleItems, event.queryStringParameters));
      }
      return json(event, 200, { items: visibleItems });
    }

    // 4. Public collections (and authenticated market_settings)
    if (PUBLIC_COLLECTIONS.has(collection) || collection === 'market_settings') {
      if (collection === 'market_settings' && !authUser) {
        return json(event, 401, { error: 'Требуется авторизация' });
      }
      const isStaff = authUser?.role === 'owner' || authUser?.role === 'employee';
      const isFresh = event.queryStringParameters?.fresh === '1';
      const ifNoneMatch = normalizeHeaders(event.headers, event.multiValueHeaders)['if-none-match'];

      if (id) {
        let item: any = null;
        try {
          item = await ydb.getItem(collection, id);
        } catch (getErr: any) {
          if (collection === 'legal_revisions' || collection === 'legal_documents') {
            console.warn(`[data] Non-fatal ${collection} getItem error for "${id}":`, getErr?.message || getErr);
            item = null;
          } else {
            throw getErr;
          }
        }
        if (!item && collection === 'legal_documents') {
          const cleanId = id.trim().toLowerCase();
          const candidateIds = [cleanId, `doc-${cleanId}`, cleanId.replace(/^doc-/, '')];
          for (const cand of candidateIds) {
            if (!cand) continue;
            try {
              item = await ydb.getItem('legal_documents', cand);
              if (item) break;
            } catch {
              item = null;
            }
          }
          if (!item) {
            try {
              const allDocs = await ydb.scanAll('legal_documents', 100);
              item = (allDocs || []).find((d: any) =>
                (typeof d?.slug === 'string' && d.slug.toLowerCase() === cleanId) ||
                (typeof d?.id === 'string' && d.id.toLowerCase() === cleanId) ||
                (typeof d?.id === 'string' && d.id.toLowerCase() === `doc-${cleanId}`)
              ) || null;
            } catch {
              item = null;
            }
          }
        }
        if (!item && collection === 'legal_revisions') {
          const cleanId = id.trim().toLowerCase();
          const candidateIds = [cleanId, `rev-${cleanId}`, cleanId.replace(/^rev-/, '')];
          for (const cand of candidateIds) {
            if (!cand) continue;
            try {
              item = await ydb.getItem('legal_revisions', cand);
              if (item) break;
            } catch {
              item = null;
            }
          }
          if (!item) {
            try {
              const allRevs = await ydb.scanAll('legal_revisions', 100);
              item = (allRevs || []).find((r: any) =>
                (typeof r?.document_slug === 'string' && r.document_slug.toLowerCase() === cleanId) ||
                (typeof r?.id === 'string' && r.id.toLowerCase() === cleanId) ||
                (typeof r?.document_id === 'string' && r.document_id.toLowerCase() === cleanId)
              ) || null;
            } catch {
              item = null;
            }
          }
          if (!item) {
            return json(event, 404, {
              error: 'Редакция документа не найдена',
              code: 'LEGAL_REVISION_NOT_FOUND',
            });
          }
        }
        if (!item && collection === 'lots') {
          if (ydb.isV2TablesEnabled()) {
            const cleanId = id.trim();
            const upperId = cleanId.toUpperCase();
            const [exactRes, upperRes] = await Promise.all([
              ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: cleanId, limit: 5 }),
              upperId !== cleanId
                ? ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: upperId, limit: 5 })
                : Promise.resolve([]),
            ]);
            item = exactRes[0] || upperRes[0] || null;
          } else {
            // Fallback: search by lotCode or id case-insensitively
            const allLots = await ydb.scanAll('lots');
            const target = id.trim().toUpperCase();
            item = (allLots || []).find(
              (l: any) =>
                (l.lotCode && String(l.lotCode).trim().toUpperCase() === target) ||
                (l.id && String(l.id).trim().toUpperCase() === target)
            );
          }
        }
        if (!item && collection === 'platform_settings' && id === 'public_channels') {
          return json(event, 200, {
            item: resolveEnvAwarePublicChannels(),
          });
        }
        if (!item && collection === 'market_settings') {
          return json(event, 200, { item: normalizeMarketSettings({ id }) });
        }
        if (!item) return json(event, 404, { error: 'Запись не найдена' });

        if (collection === 'market_settings') {
          return json(event, 200, { item: normalizeMarketSettings(item) });
        }

        if (collection === 'platform_settings') {
          const isOwner = authUser?.role === 'owner';
          const scopedSetting = toPublicPlatformSettingsDto(item, isOwner);
          if (!scopedSetting) {
            if (!authUser) return json(event, 401, { error: 'Требуется авторизация' });
            return json(event, 403, { error: 'Доступ к внутренней конфигурации ограничен владельцем' });
          }
          const finalSetting =
            id === 'public_channels' || scopedSetting.id === 'public_channels'
              ? resolveEnvAwarePublicChannels(scopedSetting)
              : scopedSetting;
          return json(event, 200, { item: finalSetting });
        }

        if (collection === 'lots') {
          if (!isValidLotRecord(item)) {
            return json(event, 404, { error: 'Запись лота не найдена' });
          }
          if (authUser?.role === 'employee') {
            const isAssignedEmp = isEmployeeAssignedToRecord(authUser, item);
            const isOwnUnassignedDraft = isEmployeeOwnDraftLot(authUser, item);
            if (!isAssignedEmp && !isOwnUnassignedDraft) {
              return json(event, 403, {
                error: 'Доступ ограничен: вы не назначены куратором этого объекта',
                code: 'NOT_ASSIGNED_TO_LOT',
              });
            }
            const lotRespDto = sanitizeLotPhotoFields(isAssignedEmp ? toScopedLotDto(item, authUser)! : item);
            return json(event, 200, { item: lotRespDto }, {
              extraHeaders: { 'Cache-Control': 'private, no-store' },
            });
          }

          if (authUser?.role === 'owner') {
            return json(event, 200, { item: sanitizeLotPhotoFields(item) }, {
              extraHeaders: { 'Cache-Control': 'private, no-store' },
            });
          }

          // Public or Client (Buyer / Seller) caller
          const isPublicAvailable =
            isPubliclyVisibleLot(item) &&
            item.isApproved === true &&
            !isTestNoiseLot(item);

          const isSeller = Boolean(
            authUser?.id && (
              item.sellerId === authUser.id ||
              item.sellerUserId === authUser.id ||
              item.ownerId === authUser.id ||
              (authUser.email && item.sellerEmail && String(item.sellerEmail).trim().toLowerCase() === authUser.email.toLowerCase())
            )
          );

          let isWinnerBuyer = Boolean(
            authUser?.id && (item.buyerId === authUser.id || item.buyerUserId === authUser.id)
          );

          if (!isWinnerBuyer && authUser?.id && !isSeller) {
            try {
              const targetCode = String(item.lotCode || item.id || '').trim().toUpperCase();
              const apps = ydb.isV2TablesEnabled()
                ? await ydb.queryAllByIndex<any>({ tableName: 'buyer_applications', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: authUser.id })
                : await ydb.scanAll<any>('buyer_applications', 300);
              isWinnerBuyer = (apps || []).some(
                (a: any) =>
                  String(a.userId) === String(authUser.id) &&
                  ['priority_1', 'in_deal', 'completed'].includes(String(a.status || a.queueStatus || '')) &&
                  (String(a.lotCode || '').trim().toUpperCase() === targetCode || String(a.lotId || '').trim().toUpperCase() === targetCode)
              );
            } catch {
              // non-fatal
            }
          }

          if (!isPublicAvailable && !isSeller && !isWinnerBuyer) {
            return json(event, 404, { error: 'Объект не найден или снят с публикации' });
          }

          if (isSeller || isWinnerBuyer) {
            return json(event, 200, { item: toScopedLotDto(item, authUser, { isVerifiedWinner: isWinnerBuyer }) }, {
              extraHeaders: { 'Cache-Control': 'private, no-store' },
            });
          }

          // Strict public DTO cached cleanly (zero PII / internal fields)
          const cacheKey = `lot:public:${id}`;
          const cached = !isFresh ? appCache.getWithMeta(cacheKey) : null;
          const publicDto = cached ? cached.data : toPublicLotDto(item);
          const etag = cached?.etag || generateETag(publicDto);
          const cacheHeaders = {
            'Cache-Control': 'no-cache, max-age=0, must-revalidate',
            Vary: 'Cookie, Authorization',
            ETag: etag,
            'X-Cache': cached ? 'HIT' : 'MISS',
          };

          if (cached && ifNoneMatch && ifNoneMatch === cached.etag) {
            return notModified(event, cacheHeaders);
          }

          if (!cached) {
            appCache.set(cacheKey, publicDto, 60000, etag);
          }

          return json(event, 200, { item: publicDto }, {
            extraHeaders: cacheHeaders,
          });
        }
        if (collection === 'legal_documents' || collection === 'legal_revisions') {
          try {
            const tokenMap = await getCompanyTemplateTokenMap(ydb, cfg.PUBLIC_BASE_URL);
            return json(event, 200, { item: interpolateRecordTemplates(item, tokenMap) });
          } catch {
            return json(event, 200, { item });
          }
        }
        return json(event, 200, { item });
      }

      if (collection === 'lots') {
        const q = event.queryStringParameters || {};
        const isOwner = authUser?.role === 'owner';
        const isEmployee = authUser?.role === 'employee';
        const cursor = q['cursor'];
        const pageStr = q['page'];
        const rawOffsetParam = q['offset'];
        const fields = q['fields']; // 'card' | 'summary' | 'full'
        const isSummaryStaff = isStaff && fields === 'summary';
        const defaultLimit = isSummaryStaff ? 200 : 12;
        const maxLimit = isSummaryStaff ? 200 : 50;
        const limit = Math.min(maxLimit, Math.max(1, parseInt(q['limit'] || String(defaultLimit), 10) || defaultLimit));
        const statusFilter = isStaff ? q['status']?.trim()?.toLowerCase() : undefined;
        const clientPassedStatus = q['status']?.trim()?.toLowerCase();
        const lotCodeFilter = q['lotCode']?.trim()?.toLowerCase();
        const locationFilter = (q['city'] || q['region'] || q['district'])?.trim()?.toLowerCase();
        const developerFilter = q['developer']?.trim()?.toLowerCase();
        const roomsFilter = q['rooms']?.trim()?.toLowerCase();
        const priceMin = q['priceMin'] ? Number(q['priceMin']) : undefined;
        const priceMax = q['priceMax'] ? Number(q['priceMax']) : undefined;
        const searchFilter = (q['q'] || q['search'])?.trim()?.toLowerCase();
        const sortFilter = q['sort']?.trim()?.toLowerCase();

        let offset = 0;
        if (rawOffsetParam !== undefined) {
          offset = Math.max(0, parseInt(rawOffsetParam, 10) || 0);
        } else if (cursor !== undefined) {
          offset = decodeCursor(cursor);
        } else if (pageStr) {
          const pageNum = Math.max(1, parseInt(pageStr, 10) || 1);
          offset = (pageNum - 1) * limit;
        }

        // Strict public cache key (only served to unauthenticated guests or public buyers with no private owner/seller data)
        const isPublicCacheEligible = !authUser && !isFresh && !clientPassedStatus && !lotCodeFilter && !developerFilter && priceMin === undefined && priceMax === undefined;
        const publicCacheKey = `lots:public:${limit}:${offset}:${cursor || ''}:${searchFilter || ''}:${locationFilter || ''}:${roomsFilter || ''}:${sortFilter || ''}:${fields || ''}`;

        if (isPublicCacheEligible) {
          const cached = appCache.getWithMeta(publicCacheKey);
          if (cached) {
            const cacheHeaders = {
              'Cache-Control': 'no-cache, max-age=0, must-revalidate',
              Vary: 'Cookie, Authorization',
              ETag: cached.etag || '',
              'X-Cache': 'HIT',
            };
            if (ifNoneMatch && ifNoneMatch === cached.etag) {
              return notModified(event, cacheHeaders);
            }
            return json(event, 200, cached.data, { extraHeaders: cacheHeaders });
          }
        }

        let all: any[] = [];
        if (isEmployee) {
          // Strict employee scoping (BUG-314) + self-submitted seller lots (BUG-105)
          const scope = await getEmployeeAssignedScope(authUser!, ydb);
          const ownSubmittedLots = ydb.isV2TablesEnabled()
            ? await ydb
                .queryAllByIndex<any>({
                  tableName: 'lots',
                  indexName: 'ownerId-createdAt-index',
                  hashKey: 'ownerId',
                  hashValue: authUser!.id,
                  limit: 100,
                })
                .catch(() => [])
            : [];
          const byId = new Map<string, any>();
          for (const l of scope.assignedLots) {
            if (l?.id) byId.set(l.id, l);
          }
          for (const l of ownSubmittedLots || []) {
            if (l?.id && (l.sellerUserId === authUser!.id || l.sellerId === authUser!.id || l.ownerId === authUser!.id)) {
              byId.set(l.id, l);
            }
          }
          all = Array.from(byId.values());
        } else if (ydb.isV2TablesEnabled()) {
          if (lotCodeFilter) {
            const rawCode = q['lotCode']!.trim();
            const [exactMatches, upperMatches] = await Promise.all([
              ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: rawCode }),
              rawCode.toUpperCase() !== rawCode
                ? ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: rawCode.toUpperCase() })
                : Promise.resolve([]),
            ]);
            all = Array.from(new Map([...exactMatches, ...upperMatches].map((l: any) => [l.id, l])).values());
          } else {
            const statusesToFetch = statusFilter
              ? [statusFilter]
              : isOwner
              ? [
                  'available',
                  'in_deal',
                  'reserved',
                  'active',
                  'deal_closing',
                  'draft',
                  'pending_legal',
                  'pending_legal_audit',
                  'legal_audit',
                  'approved_for_packaging',
                  'packaging',
                  'sold',
                  'closed',
                  'completed',
                  'rejected',
                  'blocked',
                  'withdrawn',
                  'archived',
                  'intake_moderation',
                  'new',
                  'pending_owner_review',
                  'pending_owner_approval',
                  'pending_curator_assignment',
                  'docs_requested',
                  'approved_assigned',
                  'pending_moderation',
                ]
              : ['available'];

            const queries: Promise<any[]>[] = statusesToFetch.map((st) =>
              ydb.queryAllByIndex<any>({
                tableName: 'lots',
                indexName: 'status-publishedAt-index',
                hashKey: 'status',
                hashValue: st,
                scanIndexForward: false,
                limit: 200,
              })
            );
            // Only fetch authenticated seller's own lots when they are not attempting to probe draft/moderation filters
            if (!isStaff && authUser?.id && !clientPassedStatus) {
              queries.push(
                ydb.queryAllByIndex<any>({
                  tableName: 'lots',
                  indexName: 'ownerId-createdAt-index',
                  hashKey: 'ownerId',
                  hashValue: authUser.id,
                  scanIndexForward: false,
                  limit: 100,
                })
              );
            }
            const chunks = await Promise.all(queries);
            all = Array.from(new Map(chunks.flat().map((l: any) => [l.id, l])).values());
            all.sort((a: any, b: any) =>
              String(b.publishedAt || b.createdAt || '').localeCompare(String(a.publishedAt || a.createdAt || ''))
            );
          }
        } else {
          all = await ydb.scanAll('lots');
        }

        all = (all || []).filter(isValidLotRecord);

        // Strict layer enforcement & DTO projection BEFORE any caching
        let projectedList: any[] = [];
        let containsPrivateUserData = false;

        if (isOwner) {
          projectedList = all;
          containsPrivateUserData = true;
        } else if (isEmployee) {
          projectedList = all.filter(
            (lot: any) => isEmployeeAssignedToRecord(authUser, lot) || isEmployeeOwnDraftLot(authUser, lot)
          );
          containsPrivateUserData = true;
        } else {
          for (const lot of all) {
            const isPublicCatalogLot =
              isPubliclyVisibleLot(lot) &&
              lot.isApproved === true &&
              !isTestNoiseLot(lot);

            const isOwnSellerLot = Boolean(
              authUser?.id &&
              !clientPassedStatus &&
              (lot.sellerId === authUser.id ||
                lot.sellerUserId === authUser.id ||
                lot.ownerId === authUser.id ||
                (authUser.email && lot.sellerEmail && String(lot.sellerEmail).trim().toLowerCase() === authUser.email.toLowerCase()))
            );

            if (isPublicCatalogLot) {
              if (isOwnSellerLot) {
                projectedList.push(toScopedLotDto(lot, authUser)!);
                containsPrivateUserData = true;
              } else {
                projectedList.push(toPublicLotDto(lot));
              }
            } else if (isOwnSellerLot) {
              projectedList.push(toScopedLotDto(lot, authUser)!);
              containsPrivateUserData = true;
            }
          }
        }

        // Apply query filters & sort
        let matching = projectedList;

        if (statusFilter) {
          matching = matching.filter((l: any) => String(l.status || '').toLowerCase() === statusFilter);
        }
        if (lotCodeFilter) {
          matching = matching.filter(
            (l: any) =>
              String(l.lotCode || '').toLowerCase() === lotCodeFilter ||
              String(l.code || '').toLowerCase() === lotCodeFilter ||
              String(l.id || '').toLowerCase() === lotCodeFilter
          );
        }
        if (locationFilter) {
          matching = matching.filter(
            (l: any) =>
              String(l.city || '').toLowerCase().includes(locationFilter) ||
              String(l.region || '').toLowerCase().includes(locationFilter) ||
              String(l.district || '').toLowerCase().includes(locationFilter) ||
              String(l.address || '').toLowerCase().includes(locationFilter)
          );
        }
        if (developerFilter) {
          matching = matching.filter(
            (l: any) =>
              String(l.developer || '').toLowerCase().includes(developerFilter) ||
              String(l.developerName || '').toLowerCase().includes(developerFilter) ||
              String(l.developerInn || '').includes(developerFilter)
          );
        }
        if (roomsFilter) {
          matching = matching.filter((l: any) => {
            if (roomsFilter === 'studio') return String(l.rooms || '').toLowerCase().includes('ст') || l.rooms === 0 || l.rooms === '0';
            return String(l.rooms) === roomsFilter || String(l.roomsCount ?? '') === roomsFilter;
          });
        }
        if (priceMin !== undefined && !isNaN(priceMin)) {
          matching = matching.filter((l: any) => (l.cashPaidBySeller ?? l.price ?? l.todayDeveloperPrice ?? 0) >= priceMin);
        }
        if (priceMax !== undefined && !isNaN(priceMax)) {
          matching = matching.filter((l: any) => (l.cashPaidBySeller ?? l.price ?? l.todayDeveloperPrice ?? 0) <= priceMax);
        }
        if (searchFilter) {
          matching = matching.filter((l: any) => {
            const str = [
              l.headline,
              l.title,
              l.complexName,
              l.housingComplex,
              l.developerName,
              l.city,
              l.district,
              l.description,
              l.lotCode,
              l.code,
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            return str.includes(searchFilter);
          });
        }

        // Sorting
        if (sortFilter) {
          matching = [...matching].sort((a: any, b: any) => {
            if (sortFilter === 'price_asc') {
              return Number(a.cashPaidBySeller ?? a.price ?? 0) - Number(b.cashPaidBySeller ?? b.price ?? 0);
            }
            if (sortFilter === 'price_desc') {
              return Number(b.cashPaidBySeller ?? b.price ?? 0) - Number(a.cashPaidBySeller ?? a.price ?? 0);
            }
            if (sortFilter === 'discount_desc') {
              const da = Number(a.discountPercent ?? a.savingsPercent ?? a.discount ?? 0);
              const db = Number(b.discountPercent ?? b.savingsPercent ?? b.discount ?? 0);
              return db - da;
            }
            if (sortFilter === 'newest') {
              const ta = a.publishedAt || a.createdAt ? new Date(a.publishedAt || a.createdAt).getTime() : 0;
              const tb = b.publishedAt || b.createdAt ? new Date(b.publishedAt || b.createdAt).getTime() : 0;
              return tb - ta;
            }
            return 0;
          });
        }

        const totalMatching = matching.length;
        const stats = {
          totalCount: totalMatching,
          activeCount: matching.filter((l: any) => l.status === 'active' || l.status === 'available').length,
        };

        const sliced = matching.slice(offset, offset + limit).map(sanitizeLotPhotoFields);
        const finalItems =
          isStaff && fields === 'summary'
            ? sliced.map(projectLotForAdminSummary)
            : sliced;
        const hasMore = offset + sliced.length < totalMatching;
        const nextCursor = hasMore ? encodeCursor(offset + sliced.length) : null;

        let responsePayload: any;
        if (cursor !== undefined || (isPaginated && (fields === 'card' || fields === 'summary'))) {
          responsePayload = {
            items: finalItems,
            nextCursor,
            hasMore,
            totalMatching,
            stats,
          };
        } else if (pageStr) {
          const pageNum = Math.max(1, parseInt(pageStr, 10) || 1);
          responsePayload = {
            items: finalItems,
            total: totalMatching,
            page: pageNum,
            limit,
            totalPages: Math.ceil(totalMatching / limit) || 1,
            hasMore,
          };
        } else if (isPaginated) {
          responsePayload = {
            items: finalItems,
            nextCursor,
            hasMore,
            totalMatching,
            total: totalMatching,
            page: 1,
            limit,
            totalPages: Math.ceil(totalMatching / limit) || 1,
            stats,
          };
        } else {
          responsePayload = {
            items: finalItems,
            total: totalMatching,
            limit,
            offset,
            hasMore,
          };
        }

        const etag = generateETag(responsePayload);
        const canCachePublic = isPublicCacheEligible && !containsPrivateUserData;
        const cacheControl = canCachePublic
          ? 'no-cache, max-age=0, must-revalidate'
          : 'private, no-store';
        const headers: Record<string, string> = {
          'Cache-Control': cacheControl,
          Vary: 'Cookie, Authorization',
          ETag: etag,
          'X-Cache': canCachePublic ? 'MISS' : 'BYPASS',
        };

        if (canCachePublic) {
          appCache.set(publicCacheKey, responsePayload, 60000, etag);
        }

        if (canCachePublic && ifNoneMatch && ifNoneMatch === etag) {
          return notModified(event, headers);
        }

        return json(event, 200, responsePayload, { extraHeaders: headers });
      }

      if (collection === 'platform_settings') {
        const isOwner = authUser?.role === 'owner';
        let rawSettings: any[] = [];
        try {
          rawSettings = await ydb.scanAll(collection);
        } catch {
          rawSettings = [];
        }
        const safeSettings = rawSettings
          .map((s: any) => toPublicPlatformSettingsDto(s, isOwner))
          .filter(Boolean)
          .map((s: any) => (s.id === 'public_channels' ? resolveEnvAwarePublicChannels(s) : s));
        return json(event, 200, isPaginated ? applyPaginationAndFilters(safeSettings, event.queryStringParameters) : { items: safeSettings }, {
          extraHeaders: { 'Cache-Control': isOwner ? 'private, no-store' : 'public, max-age=60' },
        });
      }

      let all: any[] | null = !isStaff && !isFresh && CACHEABLE_COLLECTIONS.has(collection)
        ? memoryCache.get(collection)
        : null;
      if (!all) {
        try {
          all = await ydb.scanAll(collection);
        } catch {
          all = [];
        }
        if (!isStaff && CACHEABLE_COLLECTIONS.has(collection)) {
          memoryCache.set(collection, all);
        }
      }

      if (collection === 'developers') {
        const etag = generateETag(all);
        const cacheControl = isStaff ? 'private, no-store' : 'public, max-age=60, stale-while-revalidate=120';
        const headers: Record<string, string> = {
          'Cache-Control': cacheControl,
          'ETag': etag,
          'X-Cache': 'MISS',
        };

        if (!isStaff && ifNoneMatch && ifNoneMatch === etag) {
          return notModified(event, headers);
        }

        if (!isStaff) {
          appCache.set('developers:all', all, 300000, etag);
        }

        const resp = isPaginated ? applyPaginationAndFilters(all, event.queryStringParameters) : { items: all };
        return json(event, 200, resp, { extraHeaders: headers });
      }

      if (collection === 'market_settings') {
        const normalizedList = (all || []).length > 0
          ? all.map((entry: any) => normalizeMarketSettings(entry))
          : [normalizeMarketSettings({ id: 'main' })];
        if (isPaginated) {
          return json(event, 200, applyPaginationAndFilters(normalizedList, event.queryStringParameters));
        }
        return json(event, 200, { items: normalizedList });
      }

      if (collection === 'legal_documents' || collection === 'legal_revisions') {
        try {
          const tokenMap = await getCompanyTemplateTokenMap(ydb, cfg.PUBLIC_BASE_URL);
          const interpolated = (all || []).map((entry: any) => interpolateRecordTemplates(entry, tokenMap));
          if (isPaginated) {
            return json(event, 200, applyPaginationAndFilters(interpolated, event.queryStringParameters));
          }
          return json(event, 200, { items: interpolated });
        } catch {
          if (isPaginated) {
            return json(event, 200, applyPaginationAndFilters(all, event.queryStringParameters));
          }
          return json(event, 200, { items: all });
        }
      }

      if (isPaginated) {
        return json(event, 200, applyPaginationAndFilters(all, event.queryStringParameters));
      }
      return json(event, 200, { items: all });
    }

    return json(event, 404, { error: `Коллекция ${collection} не поддерживается` });
  }

  // --- POST Create or PUT/PATCH Update ---
  const isUpdate = method === 'PUT' || method === 'PATCH';
  if (method === 'POST' || isUpdate) {
    // Unauthenticated PUT/PATCH requests should be rejected immediately before privilege tampering checks
    if (isUpdate && !authUser) {
      return json(event, 401, { error: 'Требуется авторизация для изменения данных' });
    }

    if (collection === 'pep_signatures') {
      return json(event, 403, {
        error: 'Прямая модификация pep_signatures запрещена. Используйте /api/pep/verify-and-sign',
      });
    }

    if (collection === 'user_consents' && isUpdate) {
      return json(event, 405, {
        error: 'Записи согласий user_consents неизменяемы (Append-Only, 152-ФЗ)',
        code: 'USER_CONSENTS_APPEND_ONLY',
      });
    }

    if (collection === 'user_consents' && !authUser) {
      return json(event, 401, {
        error: 'Требуется авторизация для сохранения согласия',
        code: 'UNAUTHORIZED',
      });
    }

    if (OWNER_ONLY_WRITE_COLLECTIONS.has(collection)) {
      if (!authUser) {
        return json(event, 401, { error: 'Требуется авторизация' });
      }
      if (authUser.role !== 'owner') {
        return json(event, 403, {
          error: `Модификация коллекции ${collection} доступна только владельцу платформы`,
          code: 'OWNER_ONLY_WRITE',
        });
      }
    }

    if (collection === 'lots' && method === 'POST' && !authUser) {
      return json(event, 401, { error: 'Требуется авторизация для создания лота' });
    }

    if ((collection === 'partners' || collection === 'partner_applications') && isUpdate && authUser?.role !== 'owner') {
      return json(event, 403, {
        error: 'Модификация партнёров и заявок доступна только владельцу платформы',
        code: 'OWNER_ONLY_WRITE',
      });
    }

    if (collection === 'journal_articles') {
      const payload = parseBody<Record<string, any>>(event);
      if (payload && payload.status === 'published') {
        const validation = validateArticleForPublish(payload as any);
        if (!validation.ready) {
          const isHumanEditMissing = payload.humanEdited !== true;
          return json(event, 400, {
            ok: false,
            code: isHumanEditMissing ? 'ARTICLE_YMYL_NOT_HUMAN_EDITED' : 'ARTICLE_YMYL_PLACEHOLDER_UNEDITED',
            error: validation.blockers.join(' | '),
            blockers: validation.blockers,
          });
        }
      }
    }

    const body = parseBody<Record<string, any>>(event);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json(event, 400, { error: 'Тело запроса отсутствует или не в формате JSON' });
    }

    if (isUpdate && Object.keys(body).length === 0) {
      return json(event, 400, {
        error: 'Пустое тело запроса недопустимо при обновлении записи',
        code: 'EMPTY_OR_INVALID_PAYLOAD',
      });
    }

    const clientIp = getClientIp(event);
    const isOwner = authUser?.role === 'owner';
    const isStaff = isOwner || authUser?.role === 'employee';
    const isStaging = cfg.APP_ENV === 'staging';
    const actorKey = authUser ? authUser.id : clientIp || 'anonymous';

    const idemLock =
      method === 'POST'
        ? await acquireIdempotencyLock({
            event,
            actorId: actorKey,
            routeKey: `data_post_${collection}`,
            ydb,
          })
        : { key: null, cached: null };

    if (idemLock.cached) {
      return json(event, idemLock.cached.statusCode, idemLock.cached.body);
    }

    let idemReleased = false;
    const sendPostOrUpdateJson = async (statusCode: number, respBody: any): Promise<YcHttpResponse> => {
      if (method === 'POST' && idemLock.release && !idemReleased) {
        idemReleased = true;
        await idemLock.release({ statusCode, body: respBody });
      }
      return json(event, statusCode, respBody);
    };

    try {
      if (collection === 'lots' && method === 'POST' && body.status !== undefined && body.status !== null && body.status !== '') {
        const earlyStatusCheck = validateLotMutation({
          method: 'POST',
          rawPayload: body,
          mergedItem: body,
          existingRecord: null,
          callerRole: authUser?.role,
        });
        if (!earlyStatusCheck.ok) {
          return await sendPostOrUpdateJson(earlyStatusCheck.statusCode, {
            error: earlyStatusCheck.error,
            code: earlyStatusCheck.code,
          });
        }
      }

    // Rate Limiting on public submission endpoints (15 submissions / 15 min per IP)
    if (
      method === 'POST' &&
      (collection === 'seller_requests' ||
        collection === 'investor_applications' ||
        collection === 'partner_preliminary_requests' ||
        collection === 'partner_applications')
    ) {
      const rateCheck = checkRateLimit(event, {
        scope: `submit_${collection}`,
        limit: 15,
        windowSec: 900,
        customMessageRu: 'Превышен лимит создания заявок. Пожалуйста, подождите 15 минут.',
      });
      if (!rateCheck.allowed) return rateCheck.response!;
    }

    // Rate Limiting on user_consents submission (20 / hour per IP)
    if (method === 'POST' && collection === 'user_consents') {
      const quotaRes = await consumeQuota({
        scope: 'user_consents_ip_hour',
        actorKey: clientIp || 'unknown',
        limit: 20,
        windowSec: 3600,
        event,
      });
      if (!quotaRes.allowed) {
        return json(event, 429, {
          error: 'Превышен лимит сохранения согласий (не более 20 в час). Пожалуйста, повторите позже.',
        });
      }
    }

    const incomingGenericDraftId =
      collection === 'lots' && method === 'POST'
        ? normalizeDraftLotId(body?.draftId || body?.draftCode || body?.draftLotCode)
        : null;
    if (collection === 'lots' && method === 'POST' && body && typeof body === 'object') {
      delete body.draftId;
      delete body.draftCode;
      delete body.draftLotCode;
    }

    // 1. Central Schema Validation, Size Cap & Privilege Tampering Check
    const valResult = await validateCollectionPayload({
      collection,
      payload: body,
      method,
      authUser,
      ydb,
    });

    if (!valResult.valid) {
      if (valResult.incidentType) {
        const sev =
          valResult.incidentType === 'privilege_tampering'
            ? 'critical'
            : valResult.incidentType === 'xss_or_injection_attempt'
            ? 'high'
            : valResult.incidentType === 'chat_contact_leak_attempt'
            ? 'medium'
            : 'low';

        await recordSecurityIncident({
          category: 'waf_security_event',
          type: valResult.incidentType,
          severity: sev,
          actorUserId: authUser?.id || 'anonymous',
          actorRole: authUser?.role || 'guest',
          actorEmail: authUser?.email,
          clientIp,
          endpoint: subPath,
          collection,
          summary: valResult.error || 'Ошибка валидации полезной нагрузки',
          details: { collection, method, error: valResult.error },
        });
      }

      if (collection === 'users' && method === 'POST' && typeof body.assignedEmployeeId === 'string' && body.assignedEmployeeId.trim()) {
        await rollbackOrphanEmployeeIfUnlinked(ydb, body.assignedEmployeeId);
      }
      return json(event, valResult.statusCode || 400, {
        error: valResult.error || 'Некорректные данные запроса',
        code: valResult.code || valResult.incidentType,
      });
    }

    if (method === 'POST') {
      const createSchemaCheck = validateWhitelistedCreate({
        collection,
        payload: body,
      });
      if (!createSchemaCheck.ok) {
        if (collection === 'users' && typeof body.assignedEmployeeId === 'string' && body.assignedEmployeeId.trim()) {
          await rollbackOrphanEmployeeIfUnlinked(ydb, body.assignedEmployeeId);
        }
        return json(event, createSchemaCheck.statusCode || 400, {
          error: createSchemaCheck.error,
          code: createSchemaCheck.code,
        });
      }
    }

    // 2. Distributed Quota & Rate Limit Enforcement on POST for valid requests
    if (method === 'POST' && !isOwner) {
      // 2a. Buyer Applications
      if (collection === 'buyer_applications') {
        const qDay = await consumeQuota({
          scope: 'buyer_app_day',
          actorKey,
          limit: isStaging ? 100 : 5,
          windowSec: isStaging ? 60 : 86400,
          event,
        });
        if (!qDay.allowed) {
          await recordSecurityIncident({
            type: 'quota_exhaustion_or_spam',
            severity: 'medium',
            actorUserId: authUser?.id,
            actorRole: authUser?.role,
            clientIp,
            endpoint: subPath,
            collection,
            summary: 'Превышена дневная квота подачи заявок покупателя (макс. 5 в сутки)',
          });
          return json(
            event,
            429,
            { error: 'Превышен дневной лимит заявок покупателя (максимум 5 в сутки)', retryAfter: qDay.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qDay.retryAfterSec) } }
          );
        }

        const qHour = await consumeQuota({
          scope: 'buyer_app_hour',
          actorKey,
          limit: isStaging ? 100 : 2,
          windowSec: isStaging ? 60 : 3600,
          event,
        });
        if (!qHour.allowed) {
          await recordSecurityIncident({
            type: 'quota_exhaustion_or_spam',
            severity: 'medium',
            actorUserId: authUser?.id,
            actorRole: authUser?.role,
            clientIp,
            endpoint: subPath,
            collection,
            summary: 'Превышена часовая квота подачи заявок покупателя (макс. 2 в час)',
          });
          return json(
            event,
            429,
            { error: 'Превышен лимит заявок в час (максимум 2 в час)', retryAfter: qHour.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qHour.retryAfterSec) } }
          );
        }
      }

      // 2b. Seller Requests & Lots (Non-Staff)
      if ((collection === 'seller_requests' || collection === 'lots') && !isStaff) {
        const qDay = await consumeQuota({
          scope: 'seller_sub_day',
          actorKey,
          limit: isStaging ? 100 : 3,
          windowSec: isStaging ? 60 : 86400,
          event,
        });
        if (!qDay.allowed) {
          await recordSecurityIncident({
            type: 'quota_exhaustion_or_spam',
            severity: 'medium',
            actorUserId: authUser?.id,
            actorRole: authUser?.role,
            clientIp,
            endpoint: subPath,
            collection,
            summary: 'Превышена дневная квота создания заявок/объектов продавца (макс. 3 в сутки)',
          });
          return json(
            event,
            429,
            { error: 'Превышен лимит создания объектов (максимум 3 в сутки)', retryAfter: qDay.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qDay.retryAfterSec) } }
          );
        }

        const qTen = await consumeQuota({
          scope: 'seller_sub_10m',
          actorKey,
          limit: isStaging ? 100 : 1,
          windowSec: isStaging ? 1 : 600,
          event,
        });
        if (!qTen.allowed) {
          await recordSecurityIncident({
            type: 'quota_exhaustion_or_spam',
            severity: 'medium',
            actorUserId: authUser?.id,
            actorRole: authUser?.role,
            clientIp,
            endpoint: subPath,
            collection,
            summary: 'Превышена частота подачи объектов продавца (макс. 1 за 10 минут)',
          });
          return json(
            event,
            429,
            { error: 'Пожалуйста, подождите 10 минут перед добавлением следующего объекта', retryAfter: qTen.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qTen.retryAfterSec) } }
          );
        }
      }

      // 2c. Partner Preliminary Requests
      if (collection === 'partner_preliminary_requests' && !isStaff) {
        const qDay = await consumeQuota({
          scope: 'partner_pre_day',
          actorKey,
          limit: isStaging ? 100 : 10,
          windowSec: isStaging ? 60 : 86400,
          event,
        });
        if (!qDay.allowed) {
          return json(
            event,
            429,
            { error: 'Превышен дневной лимит фиксации предварительных заявок (максимум 10 в день)', retryAfter: qDay.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qDay.retryAfterSec) } }
          );
        }
      }

      // 2d. Partner & Investor Applications
      if ((collection === 'partner_applications' || collection === 'investor_applications') && !isStaff) {
        const qDay = await consumeQuota({
          scope: 'partner_inv_app_day',
          actorKey,
          limit: isStaging ? 100 : 2,
          windowSec: isStaging ? 60 : 86400,
          event,
        });
        if (!qDay.allowed) {
          return json(
            event,
            429,
            { error: 'Превышен лимит отправки анкет (максимум 2 в день)', retryAfter: qDay.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qDay.retryAfterSec) } }
          );
        }
      }

      // 2e. Curator Messages & Deal Messages (Non-Staff)
      if ((collection === 'curator_messages' || collection === 'deal_messages') && !isStaff) {
        const qMin = await consumeQuota({
          scope: 'chat_msg_min',
          actorKey: authUser?.id || clientIp,
          limit: 15,
          windowSec: 60,
          event,
        });
        if (!qMin.allowed) {
          return json(
            event,
            429,
            { error: 'Слишком частая отправка сообщений. Подождите 1 минуту.', retryAfter: qMin.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qMin.retryAfterSec) } }
          );
        }

        const qHour = await consumeQuota({
          scope: 'chat_msg_hour',
          actorKey,
          limit: 150,
          windowSec: 3600,
          event,
        });
        if (!qHour.allowed) {
          return json(
            event,
            429,
            { error: 'Превышен часовой лимит сообщений в чате.', retryAfter: qHour.retryAfterSec },
            { extraHeaders: { 'Retry-After': String(qHour.retryAfterSec) } }
          );
        }
      }
    }

    const payloadToSave = valResult.sanitizedPayload || body;
    let docId = '';
    let existingRecord: Record<string, any> | null = null;
    let itemToSave: Record<string, any> = {};

    if (method === 'POST') {
      const requestedId =
        id ||
        (typeof payloadToSave.id === 'string' && payloadToSave.id.trim()
          ? payloadToSave.id.trim()
          : '');

      if (CLIENT_ID_IGNORED_COLLECTIONS.has(collection)) {
        docId = generateServerRecordId(collection);
        if (collection === 'lots') {
          const requestedCode = String(payloadToSave.lotCode || '').trim().toUpperCase();
          if (requestedCode) {
            const dupById = await ydb.getItem<any>('lots', requestedCode).catch(() => null);
            const dupByCode = dupById
              ? dupById
              : ydb.isV2TablesEnabled()
              ? (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: requestedCode, limit: 2 }).catch(() => []))[0] || null
              : null;
            if (dupByCode) {
              return json(event, 409, {
                error: `Лот с кодом #${requestedCode} уже существует`,
                code: 'RECORD_ALREADY_EXISTS',
              });
            }
            const validRequestedId = normalizeDraftLotId(requestedCode);
            if (validRequestedId) {
              docId = validRequestedId;
              payloadToSave.lotCode = validRequestedId;
            }
          } else if (incomingGenericDraftId) {
            const dupById = await ydb.getItem<any>('lots', incomingGenericDraftId).catch(() => null);
            const dupByCode = dupById
              ? dupById
              : ydb.isV2TablesEnabled()
              ? (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: incomingGenericDraftId, limit: 2 }).catch(() => []))[0] || null
              : null;
            if (!dupByCode) {
              docId = incomingGenericDraftId;
              payloadToSave.lotCode = incomingGenericDraftId;
            } else {
              payloadToSave.lotCode = docId;
            }
          } else {
            payloadToSave.lotCode = docId;
          }
        }
      } else {
        if (requestedId) {
          const alreadyExists = await ydb.getItem<any>(collection, requestedId).catch(() => null);
          if (alreadyExists) {
            return json(event, 409, {
              error: 'Запись с таким идентификатором уже существует. Используйте PUT/PATCH для обновления.',
              code: 'RECORD_ALREADY_EXISTS',
            });
          }
        }
        docId = requestedId || generateServerRecordId(collection);
      }

      itemToSave = {
        ...payloadToSave,
        id: docId,
        createdAt: payloadToSave.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (collection === 'lots') {
        for (const trustField of LOT_CREATE_STRIPPED_TRUST_FIELDS) {
          delete payloadToSave[trustField];
          delete itemToSave[trustField];
        }
      }

      // Bind ownership strictly from authenticated actor on POST (BUG-500, BUG-105)
      if (authUser) {
        itemToSave.ownerId = authUser.id;
        itemToSave.createdBy = authUser.id;
        if (!isStaff || authUser.role === 'employee') {
          if (collection !== 'lots') {
            itemToSave.userId = itemToSave.userId || authUser.id;
          }
          if (collection === 'lots' || collection === 'seller_requests') {
            itemToSave.sellerUserId = itemToSave.sellerUserId || authUser.id;
            itemToSave.sellerId = itemToSave.sellerId || authUser.id;
          }
        }
      }

      // Secure documents_vault POST attribution: never trust client-provided identity/storage fields (R17 sweep)
      if (collection === 'documents_vault') {
        if (!authUser) {
          return json(event, 401, { error: 'Требуется авторизация', code: 'UNAUTHORIZED' });
        }
        itemToSave.uploadedByUid = authUser.id;
        if (authUser.clientCode) {
          itemToSave.clientCode = authUser.clientCode;
        } else {
          delete itemToSave.clientCode;
        }
        const rawKeys = [itemToSave.objectKey, itemToSave.s3Key]
          .filter((k) => k !== undefined && k !== null && String(k).trim() !== '')
          .map((k) => String(k).trim());
        const KEY_RE = /^(documents|private)\/[A-Za-z0-9._\-\/\u0400-\u04FF ()+]+$/;
        for (const k of rawKeys) {
          const keyUserMatch = k.match(/^documents\/(?:drafts|general|tier-verification|users|proofs)\/([^/]+)\//i);
          if (
            k.length > 512 ||
            k.includes('..') ||
            k.includes('//') ||
            !KEY_RE.test(k) ||
            (keyUserMatch && keyUserMatch[1] !== authUser.id && !isStaff)
          ) {
            return json(event, 400, {
              error: 'Недопустимый objectKey документа',
              code: 'BAD_REQUEST',
            });
          }
        }
        if (rawKeys.length > 0) {
          itemToSave.bucket = cfg.S3_PRIVATE_BUCKET;
        } else if (itemToSave.bucket !== undefined) {
          delete itemToSave.bucket;
        }
      }
    } else {
      // PUT or PATCH update: strict lookup + allowlisted merge + no empty wipes (BUG-104, BUG-508, BUG-509)
      docId =
        id ||
        (typeof payloadToSave.id === 'string' && payloadToSave.id.trim()
          ? payloadToSave.id.trim()
          : '');
      if (!docId) {
        return json(event, 400, {
          error: 'Не указан ID записи для обновления',
          code: 'MISSING_RECORD_ID',
        });
      }

      existingRecord = await ydb.getItem<any>(collection, docId).catch(() => null);
      if (!existingRecord && collection === 'lots' && ydb.isV2TablesEnabled()) {
        const upperCode = docId.trim().toUpperCase();
        const [exactRes, upperRes] = await Promise.all([
          ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: docId.trim(), limit: 2 }).catch(() => []),
          upperCode !== docId.trim()
            ? ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: upperCode, limit: 2 }).catch(() => [])
            : Promise.resolve([]),
        ]);
        const matchedLot = exactRes[0] || upperRes[0] || null;
        if (matchedLot) {
          existingRecord = matchedLot;
          docId = matchedLot.id || docId;
        }
      }
      if (!existingRecord && isOwner && (collection === 'partners' || collection === 'partner_applications')) {
        const siblingCol = collection === 'partners' ? 'partner_applications' : 'partners';
        existingRecord = await ydb.getItem<any>(siblingCol, docId).catch(() => null);
        if (!existingRecord) {
          const bodyEmail = String(payloadToSave.email || '').trim().toLowerCase();
          const bodyInn = String(payloadToSave.inn || '').trim();
          const [pApps, pPartners] = await Promise.all([
            ydb.scanAll<any>('partner_applications', 300).catch(() => []),
            ydb.scanAll<any>('partners', 300).catch(() => []),
          ]);
          const matchCandidate = [...(pApps || []), ...(pPartners || [])].find(
            (r: any) =>
              r &&
              (r.id === docId ||
                r.applicationId === docId ||
                (bodyEmail && String(r.email || '').trim().toLowerCase() === bodyEmail) ||
                (bodyInn && String(r.inn || '').trim() === bodyInn))
          );
          if (matchCandidate) {
            existingRecord = matchCandidate;
            docId = matchCandidate.id || docId;
          }
        }
      }
      if (!existingRecord && OPERATIONAL_NO_UPSERT_COLLECTIONS.has(collection)) {
        return json(event, 404, {
          error: `Запись #${docId} в коллекции ${collection} не найдена`,
          code: 'RECORD_NOT_FOUND',
        });
      }

      if (collection === 'documents_vault') {
        if (!existingRecord) {
          return json(event, 404, {
            error: `Документ #${docId} не найден`,
            code: 'NOT_FOUND',
          });
        }
        if (!isStaff) {
          const existingOwnerId = String(existingRecord.ownerId || '').trim();
          if (!authUser || !existingOwnerId || existingOwnerId !== String(authUser.id)) {
            return json(event, 403, {
              error: 'Редактирование чужого документа запрещено',
              code: 'FORBIDDEN',
            });
          }
        }
      }

      // Ownership check before merging updates for non-staff callers
      if (!isStaff && existingRecord && authUser) {
        if (collection === 'lots' || collection === 'seller_requests') {
          const isOwnLot =
            existingRecord.sellerUserId === authUser.id ||
            existingRecord.sellerId === authUser.id ||
            existingRecord.ownerId === authUser.id ||
            existingRecord.userId === authUser.id;
          if (!isOwnLot) {
            return json(event, 403, {
              error: 'Редактирование чужого объекта или заявки запрещено',
              code: 'FORBIDDEN_OWNER_CHECK',
            });
          }
        } else if (collection === 'buyer_applications' || collection === 'buy_boxes') {
          const isOwnApp =
            existingRecord.userId === authUser.id ||
            existingRecord.uid === authUser.id ||
            existingRecord.ownerId === authUser.id;
          if (!isOwnApp) {
            return json(event, 403, {
              error: 'Редактирование чужой заявки запрещено',
              code: 'FORBIDDEN_OWNER_CHECK',
            });
          }
        } else if (collection === 'deals') {
          const isDealParticipant =
            existingRecord.sellerUserId === authUser.id ||
            existingRecord.sellerId === authUser.id ||
            existingRecord.buyerUserId === authUser.id ||
            existingRecord.buyerId === authUser.id;
          if (!isDealParticipant) {
            return json(event, 403, {
              error: 'Редактирование чужой сделки запрещено',
              code: 'FORBIDDEN_OWNER_CHECK',
            });
          }
        }
      }

      if (collection === 'documents_vault') {
        for (const f of ['uploadedByUid', 'userId', 'clientCode', 'ownerId', 'createdBy']) {
          if (payloadToSave && typeof payloadToSave === 'object') delete (payloadToSave as any)[f];
        }
      }

      const mergeRes = prepareWhitelistedUpdate({
        collection,
        payload: payloadToSave,
        existing: existingRecord,
        authUser,
      });
      if (!mergeRes.ok) {
        return json(event, mergeRes.statusCode || 400, {
          error: mergeRes.error,
          code: mergeRes.code,
        });
      }

      itemToSave = { ...mergeRes.merged!, id: docId };

      if (collection === 'documents_vault' && existingRecord) {
        for (const f of ['uploadedByUid', 'userId', 'clientCode'] as const) {
          if (existingRecord[f] !== undefined) {
            itemToSave[f] = existingRecord[f];
          } else {
            delete itemToSave[f];
          }
        }
      }
      if (collection === 'documents_vault' && existingRecord && !isStaff) {
        itemToSave.ownerId = existingRecord.ownerId;
        itemToSave.createdBy = existingRecord.createdBy;
        if (existingRecord.uploadedByUid !== undefined) {
          itemToSave.uploadedByUid = existingRecord.uploadedByUid;
        }
        itemToSave.status = existingRecord.status;
        itemToSave.isApproved = existingRecord.isApproved;
        itemToSave.moderationStatus = existingRecord.moderationStatus;
        itemToSave.approvedBy = existingRecord.approvedBy;
        itemToSave.approvedAt = existingRecord.approvedAt;
        itemToSave.verifiedBy = existingRecord.verifiedBy;
      }

      if (existingRecord) {
        await saveRecordRevisionNonBlocking({
          collection,
          id: docId,
          existing: existingRecord,
          actorId: authUser?.id || 'system',
        });
      }
    }

    // Invalidate cache for this collection
    memoryCache.invalidate(collection);
    appCache.invalidatePrefix(collection);
    if (collection === 'lots') {
      appCache.invalidatePrefix('lot:');
    }
    if (collection === 'users' || collection === 'employees') {
      memoryCache.invalidate('curators');
      appCache.invalidatePrefix('curators');
    }

    // 1. Owner-only & Append-Only Audit Logs write
    if (OWNER_ONLY_COLLECTIONS.has(collection)) {
      if (collection === 'audit_logs') {
        const isStaff = authUser && (authUser.role === 'owner' || authUser.role === 'employee');
        if (!isStaff) {
          return json(event, 403, { error: 'Запись в журнал аудита разрешена только сотрудникам платформы' });
        }
        if (method !== 'POST') {
          return json(event, 403, { error: 'Изменение записей журнала аудита запрещено (Append-Only)' });
        }

        const requestedAction = String(payloadToSave.actionType || payloadToSave.action || '').trim();
        const serverActionLabel = CLIENT_AUDIT_ACTION_LABELS[requestedAction];
        if (!requestedAction || !serverActionLabel) {
          return json(event, 400, {
            error: `Недопустимый тип события аудита: «${requestedAction || 'empty'}»`,
            code: 'INVALID_AUDIT_ACTION',
          });
        }
        const rawClientLabel = typeof payloadToSave.actionLabel === 'string' ? payloadToSave.actionLabel.trim() : '';
        if (rawClientLabel && rawClientLabel !== serverActionLabel) {
          return json(event, 400, {
            error: 'Произвольный текст actionLabel запрещён; значение определяется сервером',
            code: 'INVALID_AUDIT_ACTION',
          });
        }

        const safeLog = {
          id: `aud-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
          partitionKey: 'AUDIT',
          actionType: requestedAction,
          action: requestedAction,
          actionLabel: serverActionLabel,
          title: serverActionLabel,
          description:
            typeof payloadToSave.description === 'string'
              ? stripHtmlTagsPlain(payloadToSave.description, 500)
              : serverActionLabel,
          category: requestedAction === 'pep_signed' ? 'pep' : 'client_telemetry',
          lotCode: typeof payloadToSave.lotCode === 'string' ? payloadToSave.lotCode.trim().toUpperCase().slice(0, 64) : undefined,
          dealId: typeof payloadToSave.dealId === 'string' ? payloadToSave.dealId.trim().slice(0, 64) : undefined,
          entityId: typeof payloadToSave.entityId === 'string' ? payloadToSave.entityId.trim().slice(0, 64) : undefined,
          actorId: authUser.id,
          userId: authUser.id,
          actorName: authUser.name || authUser.email || 'Сотрудник DomExit',
          actorRole: authUser.role,
          operatorId: authUser.id,
          performedBy: authUser.id,
          operatorName: authUser.name || authUser.email || 'Сотрудник DomExit',
          operatorRole: authUser.role === 'owner' ? 'owner' : 'curator',
          targetId: String(payloadToSave.lotCode || payloadToSave.dealId || payloadToSave.entityId || 'SYSTEM').toUpperCase(),
          timestamp: new Date().toISOString(),
        };
        await ydb.putItem('audit_logs', safeLog);
        return sendPostOrUpdateJson(201, { success: true, item: safeLog });
      }

      if (!authUser || authUser.role !== 'owner') {
        return json(event, 403, { error: 'Модификация разрешена только владельцу платформы' });
      }

      if (collection === 'users') {
        if (itemToSave.name) itemToSave.name = stripHtmlTagsPlain(String(itemToSave.name), 160);
        const userUrlCheck = validateAndSanitizeImageUrlsInPayload(itemToSave);
        if (!userUrlCheck.valid) {
          return json(event, userUrlCheck.statusCode || 400, {
            error: userUrlCheck.error || 'Некорректный URL изображения профиля',
            code: userUrlCheck.code || 'INVALID_URL',
          });
        }
        if (userUrlCheck.sanitizedPayload) {
          Object.assign(itemToSave, userUrlCheck.sanitizedPayload);
        }
        const cleanUserEmail = String(itemToSave.email || '').trim().toLowerCase();
        if (method === 'POST' && cleanUserEmail) {
          const existingUsersByEmail = await ydb.findByField<any>('users', 'email', cleanUserEmail).catch(() => []);
          if ((existingUsersByEmail || []).length > 0) {
            if (typeof body.assignedEmployeeId === 'string' && body.assignedEmployeeId.trim()) {
              await rollbackOrphanEmployeeIfUnlinked(ydb, body.assignedEmployeeId);
            }
            return json(event, 409, {
              error: `Пользователь с email ${cleanUserEmail} уже существует`,
              code: 'EMAIL_ALREADY_EXISTS',
            });
          }
        }

        let existingUser = await ydb.getItem<any>('users', docId);
        if (!existingUser && cleanUserEmail) {
          const byEmail = await ydb.findByField<any>('users', 'email', cleanUserEmail);
          existingUser = byEmail.find((u: any) => Boolean(u.passwordHash)) || byEmail[0];
        }

        if (existingUser) {
          // Strictly protect and preserve passwordHash and critical metadata
          if (!itemToSave.passwordHash && existingUser.passwordHash) {
            itemToSave.passwordHash = existingUser.passwordHash;
          }
          if (!itemToSave.registeredAt && existingUser.registeredAt) {
            itemToSave.registeredAt = existingUser.registeredAt;
          }
          if (!itemToSave.authProvider && existingUser.authProvider) {
            itemToSave.authProvider = existingUser.authProvider;
          }
          if (!itemToSave.roles && existingUser.roles) {
            itemToSave.roles = existingUser.roles;
          }
          if (!itemToSave.role && existingUser.role) {
            itemToSave.role = existingUser.role;
          }

          if (method === 'PUT' || method === 'PATCH') {
            const ownerUpdateGuard = await guardSelfDeletionOrOwnerLockout({
              action: 'UPDATE',
              collection: 'users',
              targetId: docId,
              authUser,
              existingTarget: existingUser,
              nextTarget: itemToSave,
              ydb,
            });
            if (!ownerUpdateGuard.ok) {
              return json(event, ownerUpdateGuard.statusCode, {
                error: ownerUpdateGuard.error,
                code: ownerUpdateGuard.code,
              });
            }
          }
        }
      }

      // Duplicate email guard for creating employees (BUG-343)
      if (method === 'POST' && collection === 'employees') {
        const cleanEmpEmail = String(itemToSave.email || '').trim().toLowerCase();
        if (cleanEmpEmail) {
          const [existingUsersByEmail, allEmps] = await Promise.all([
            ydb.findByField<any>('users', 'email', cleanEmpEmail).catch(() => []),
            ydb.scanAll<any>('employees', 300).catch(() => []),
          ]);
          const empExists = (allEmps || []).some(
            (e: any) => String(e.email || '').trim().toLowerCase() === cleanEmpEmail
          );
          if (empExists || (existingUsersByEmail || []).length > 0) {
            return json(event, 409, {
              error: `Сотрудник или пользователь с email ${cleanEmpEmail} уже зарегистрирован`,
              code: 'EMAIL_ALREADY_EXISTS',
            });
          }
        }
      }

      if (collection === 'deals') {
        await normalizeCuratorAssignmentOnRecord(ydb, itemToSave);
      }

      try {
        if (method === 'POST' && authUser?.is_test === true) {
          itemToSave.is_test = true;
        }

        if (collection === 'lots') {
        itemToSave = sanitizeLotPhotoFields(itemToSave);
      }

      await ydb.putItem(collection, itemToSave);
      if (collection === 'lots' || collection === 'deals' || collection === 'seller_requests') {
        invalidateEmployeeScopeCache();
      }
      } catch (putErr: any) {
        if (collection === 'users' && method === 'POST' && typeof body.assignedEmployeeId === 'string' && body.assignedEmployeeId.trim()) {
          await rollbackOrphanEmployeeIfUnlinked(ydb, body.assignedEmployeeId);
        }
        throw putErr;
      }
      if (collection === 'users') {
        invalidateAuthUserCache(itemToSave.id || docId);
      } else if (collection === 'employees') {
        appCache.invalidatePrefix('auth:user:');
        await writeServerAuditLog({
          actionType: method === 'POST' ? 'employee_created' : 'employee_updated',
          title:
            method === 'POST'
              ? `Добавлен сотрудник: ${itemToSave.name || itemToSave.email}`
              : `Обновлён профиль сотрудника: ${itemToSave.name || itemToSave.email}`,
          description: `Email: ${itemToSave.email || '—'}, Должность: ${itemToSave.role || 'Куратор'}.`,
          authUser,
          entityType: 'employee',
          entityId: docId,
        });
      }

      const safeItem = collection === 'users' ? sanitizeUserForClient(itemToSave) : { ...itemToSave };
      return sendPostOrUpdateJson(200, { success: true, item: safeItem });
    }

    // 2. Staff-only collections write (with partner applications & reservations allowed for clients/partners)
    if (STAFF_COLLECTIONS.has(collection)) {
      const isStaff = authUser?.role === 'owner' || authUser?.role === 'employee';
      const isPartner = Boolean(
        authUser?.isPartnerApproved ||
        authUser?.roles?.includes('partner') ||
        authUser?.role === 'partner' ||
        authUser?.activeRole === 'partner'
      );

      // Check non-staff submissions:
      // a) partner_applications: allow non-staff (including public visitors) to submit pending applications on POST
      if (!isStaff && collection === 'partner_applications') {
        for (const forbiddenField of FORBIDDEN_CLIENT_PARTNER_FIELDS) {
          delete itemToSave[forbiddenField];
        }
        itemToSave.status = 'pending';
        itemToSave.isApproved = false;
        itemToSave.paidBonusesRub = 0;
        itemToSave.pendingBonusesRub = 0;
        itemToSave.fixedRewardPerDealRub = 30000;
        delete itemToSave.approvedAt;
        itemToSave.userId = authUser ? authUser.id : `guest-${crypto.randomUUID().substring(0, 8)}`;
        itemToSave.uid = itemToSave.userId;
        if (!itemToSave.email && authUser?.email) itemToSave.email = authUser.email;
        itemToSave.referralCode = `PART-${Math.floor(1000 + Math.random() * 9000)}`;
      }
      // b) partner_preliminary_requests: allow accredited partner to submit 7-day preliminary request
      else if (!isStaff && collection === 'partner_preliminary_requests') {
        if (!authUser) return json(event, 401, { error: 'Требуется авторизация' });
        if (!isPartner) {
          return json(event, 403, { error: 'Фиксация клиентов доступна только аккредитованным партнерам' });
        }
        itemToSave.partnerId = authUser.id;
        itemToSave.partnerRefCode = authUser.partnerRefCode || authUser.referralCode || itemToSave.partnerRefCode || '';
        if (!itemToSave.partnerRefCode) {
          return json(event, 400, { error: 'У партнёра отсутствует активный реферальный код' });
        }
        itemToSave.status = 'pending_client';
        itemToSave.fixedRewardPerDealRub = 30000;
        itemToSave.expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
      }
      // c) other staff collections or non-partner: block non-staff
      else if (!isStaff) {
        if (!authUser) return json(event, 401, { error: 'Требуется авторизация' });
        return json(event, 403, { error: 'Модификация разрешена только сотрудникам платформы' });
      }

      // Guard employees collection: employees may only update their own card (cannot edit peers or elevate permissions)
      if (isStaff && authUser?.role === 'employee' && collection === 'employees') {
        const targetId = String(itemToSave.id || '').trim();
        const targetEmail = String(itemToSave.email || '').trim().toLowerCase();
        const myEmail = String(authUser.email || '').trim().toLowerCase();
        const isSelfCard =
          targetId === authUser.id ||
          (authUser.assignedEmployeeId && targetId === authUser.assignedEmployeeId) ||
          (Boolean(targetEmail) && targetEmail === myEmail);

        if (!isSelfCard) {
          return json(event, 403, {
            error: 'Сотрудник может редактировать только собственную карточку профиля',
            code: 'FORBIDDEN_EMPLOYEE_EDIT',
          });
        }

        const existingEmp = targetId ? await ydb.getItem<any>('employees', targetId) : null;
        if (existingEmp) {
          itemToSave.status = existingEmp.status || 'active';
          itemToSave.permissions = existingEmp.permissions;
        }
      }

      if (collection === 'partners' || collection === 'partner_applications') {
        if (itemToSave.name) itemToSave.name = stripHtmlTagsPlain(String(itemToSave.name), 160);
        if (itemToSave.fullName) itemToSave.fullName = stripHtmlTagsPlain(String(itemToSave.fullName), 160);
        if (itemToSave.organization) itemToSave.organization = stripHtmlTagsPlain(String(itemToSave.organization), 160);
        if (itemToSave.customProposal) itemToSave.customProposal = stripHtmlTagsPlain(String(itemToSave.customProposal), 2000);
      }

      // If owner is approving a partner in partners or partner_applications:
      let partnerJustApproved = false;
      if (isOwner && (collection === 'partners' || collection === 'partner_applications')) {
        if (itemToSave.status === 'approved' || itemToSave.isApproved === true) {
          const cleanName = stripHtmlTagsPlain(
            String(
              itemToSave.name ||
                itemToSave.fullName ||
                existingRecord?.name ||
                existingRecord?.fullName ||
                ''
            ),
            160
          );
          const rawPhone = String(
            itemToSave.phone ||
              itemToSave.contactTelegramOrPhone ||
              existingRecord?.phone ||
              existingRecord?.contactTelegramOrPhone ||
              ''
          ).trim();
          const phoneRes = validateRussianPhone(rawPhone);
          const innRes = itemToSave.inn ? validateRussianInn(itemToSave.inn) : { valid: true };
          if (!cleanName || !phoneRes.valid || !innRes.valid) {
            return json(event, 400, {
              error: 'Для одобрения партнёра требуются корректные ФИО и телефон РФ (+7 XXX XXX-XX-XX), а при указании ИНН — его валидная контрольная сумма',
              code: 'PARTNER_APPROVAL_VALIDATION_FAILED',
            });
          }

          partnerJustApproved = true;
          itemToSave.name = cleanName;
          itemToSave.phone = rawPhone;
          if (phoneRes.normalized) itemToSave.phoneNormalized = phoneRes.normalized;
          itemToSave.isApproved = true;
          itemToSave.status = 'approved';
          itemToSave.fixedRewardPerDealRub = 30000;
          if (!itemToSave.referralCode || !itemToSave.referralCode.startsWith('PART-') || itemToSave.referralCode === 'PART-0000') {
            itemToSave.referralCode = `PART-${Math.floor(1000 + Math.random() * 9000)}`;
          }
          itemToSave.approvedAt = itemToSave.approvedAt || new Date().toISOString();
          itemToSave.approvedBy = authUser.email || authUser.name || 'owner';

          // Atomic upgrade of matching user in users table while strictly preserving passwordHash
          try {
            let targetUser: UserProfile | null = null;
            if (itemToSave.userId || itemToSave.uid) {
              targetUser = await ydb.getItem<UserProfile>('users', itemToSave.userId || itemToSave.uid);
            }
            if (!targetUser && itemToSave.email) {
              const usersByEmail = await ydb.findByField<UserProfile>('users', 'email', itemToSave.email.trim().toLowerCase());
              targetUser = usersByEmail[0] || null;
            }
            if (!targetUser && itemToSave.clientCode) {
              const usersByCode = await ydb.findByField<UserProfile>('users', 'clientCode', itemToSave.clientCode);
              targetUser = usersByCode[0] || null;
            }

            if (targetUser) {
              targetUser.isPartnerApproved = true;
              targetUser.partnerId = itemToSave.id;
              targetUser.partnerRefCode = itemToSave.referralCode;
              targetUser.referralCode = itemToSave.referralCode;
              if (!targetUser.roles) targetUser.roles = [targetUser.role];
              if (!targetUser.roles.includes('partner')) {
                targetUser.roles.push('partner');
              }
              // STRICTLY preserve passwordHash!
              await ydb.putItem('users', targetUser);
              invalidateAuthUserCache(targetUser.id);
            }
          } catch (uErr) {
            console.warn('[data] Non-fatal user role update on partner approval:', uErr);
          }
        }
      }

      // Duplicate email guard for creating employees (BUG-343)
      if (method === 'POST' && collection === 'employees') {
        const cleanEmpEmail = String(itemToSave.email || '').trim().toLowerCase();
        if (cleanEmpEmail) {
          const [existingUsersByEmail, allEmps] = await Promise.all([
            ydb.findByField<any>('users', 'email', cleanEmpEmail).catch(() => []),
            ydb.scanAll<any>('employees', 300).catch(() => []),
          ]);
          const empExists = (allEmps || []).some(
            (e: any) => String(e.email || '').trim().toLowerCase() === cleanEmpEmail
          );
          if (empExists || (existingUsersByEmail || []).length > 0) {
            return json(event, 409, {
              error: `Сотрудник или пользователь с email ${cleanEmpEmail} уже зарегистрирован`,
              code: 'EMAIL_ALREADY_EXISTS',
            });
          }
        }
      }

      if (collection === 'deals') {
        await normalizeCuratorAssignmentOnRecord(ydb, itemToSave);
      }
      if (method === 'POST' && authUser?.is_test === true) {
        itemToSave.is_test = true;
      }

      if (collection === 'lots') {
        itemToSave = sanitizeLotPhotoFields(itemToSave);
      }

      await ydb.putItem(collection, itemToSave);
      if (collection === 'lots' || collection === 'deals' || collection === 'seller_requests') {
        invalidateEmployeeScopeCache();
      }
      if (collection === 'employees') {
        appCache.invalidatePrefix('auth:user:');
        memoryCache.invalidate('curators');
        appCache.invalidatePrefix('curators');

        // Synchronize employee name / contact / suspend revocation to linked user account (BUG-311, BUG-333)
        try {
          const empEmail = String(itemToSave.email || '').trim().toLowerCase();
          const allUsersForSync = empEmail
            ? await ydb.findByField<UserProfile>('users', 'email', empEmail).catch(() => [])
            : [];
          const directUser =
            (await ydb.getItem<UserProfile>('users', docId).catch(() => null)) ||
            allUsersForSync[0] ||
            null;
          let linkedUser: UserProfile | null = directUser;
          if (!linkedUser) {
            const scannedUsers = await ydb.scanAll<UserProfile>('users', 300).catch(() => []);
            linkedUser =
              (scannedUsers || []).find(
                (u) =>
                  u.assignedEmployeeId === docId ||
                  (empEmail && String(u.email || '').trim().toLowerCase() === empEmail)
              ) || null;
          }
          if (linkedUser) {
            let dirty = false;
            if (itemToSave.name && linkedUser.name !== itemToSave.name) {
              linkedUser.name = itemToSave.name;
              dirty = true;
            }
            if (itemToSave.phone !== undefined && linkedUser.phone !== itemToSave.phone) {
              linkedUser.phone = itemToSave.phone;
              dirty = true;
            }
            if (itemToSave.telegram !== undefined && linkedUser.telegram !== itemToSave.telegram) {
              linkedUser.telegram = itemToSave.telegram;
              dirty = true;
            }
            if (isOwner && itemToSave.status === 'suspended' && !(linkedUser as any).isBlocked) {
              (linkedUser as any).isBlocked = true;
              linkedUser.tokenVersion = (linkedUser.tokenVersion ?? 1) + 1;
              dirty = true;
            } else if (isOwner && itemToSave.status === 'active' && (linkedUser as any).isBlocked) {
              (linkedUser as any).isBlocked = false;
              dirty = true;
            }
            if (dirty) {
              linkedUser.updatedAt = new Date().toISOString();
              await ydb.putItem('users', linkedUser);
            }
            invalidateAuthUserCache(linkedUser.id);
          }
        } catch (syncErr) {
          console.warn('[data] Non-fatal employee -> user sync notice:', syncErr);
        }

        await writeServerAuditLog({
          actionType: method === 'POST' ? 'employee_created' : 'employee_updated',
          title:
            method === 'POST'
              ? `Добавлен сотрудник: ${itemToSave.name || itemToSave.email}`
              : `Обновлён профиль сотрудника: ${itemToSave.name || itemToSave.email}`,
          description: `Email: ${itemToSave.email || '—'}, Должность: ${itemToSave.role || 'Куратор'}.`,
          authUser,
          entityType: 'employee',
          entityId: docId,
        });
      } else if (collection === 'partners' || collection === 'partner_applications') {
        const siblingCollection = collection === 'partners' ? 'partner_applications' : 'partners';
        try {
          await ydb.putItem(siblingCollection, itemToSave);
          if (existingRecord?.applicationId && existingRecord.applicationId !== docId) {
            await ydb.putItem('partner_applications', {
              ...itemToSave,
              id: existingRecord.applicationId,
            });
          }
        } catch (sibErr) {
          console.warn(`[data] Non-fatal mirror sync to ${siblingCollection}:`, sibErr);
        }

        const approvedAction = partnerJustApproved || itemToSave.status === 'approved' || itemToSave.isApproved === true;
        if (method === 'POST' || approvedAction) {
          await writeServerAuditLog({
            actionType: approvedAction ? 'partner_approved' : 'partner_submitted',
            title: approvedAction
              ? `Одобрен B2B-партнёр: ${itemToSave.name || itemToSave.email}`
              : `Подана заявка на партнёрство: ${itemToSave.name || itemToSave.email}`,
            description: `Организация: ${itemToSave.organization || 'Независимый партнёр'}, Код: ${itemToSave.referralCode || '—'}.`,
            authUser: authUser || undefined,
            actorId: authUser?.id || itemToSave.userId || 'guest',
            actorName: authUser?.name || itemToSave.name || 'Заявитель',
            actorRole: authUser?.role || 'client',
            entityType: collection,
            entityId: docId,
          });
        }

        if (partnerJustApproved) {
          const baseUrl = getConfig().PUBLIC_BASE_URL || 'https://domexit.ru';
          const partnerEmail = String(itemToSave.email || '').trim().toLowerCase();
          await withNonBlockingTimeout(
            Promise.all([
              partnerEmail
                ? (async () => {
                    const tpl = renderNotificationEmail({
                      title: 'Ваша партнёрская заявка DomExit одобрена',
                      message: `Здравствуйте, ${itemToSave.name || 'коллега'}! Вы аккредитованы в партнёрской программе DomExit с фиксированным вознаграждением 30 000 ₽ за каждую закрытую сделку.`,
                      actionUrl: `${baseUrl}/portal?tab=partner`,
                      actionLabel: 'Открыть партнёрский кабинет',
                      highlightDetails: {
                        'Реферальный код': itemToSave.referralCode || '—',
                        'Партнёрская ссылка': `${baseUrl}/sellers?ref=${itemToSave.referralCode || ''}`,
                        'Вознаграждение': '30 000 ₽ / сделка',
                      },
                    });
                    await sendEmail({ to: partnerEmail, subject: tpl.subject, html: tpl.html, text: tpl.text });
                  })()
                : Promise.resolve(),
              telegramNotifier.notifyPartnerApproved(itemToSave),
            ]),
            1500
          );
        }
      }

      // Record immutable journal event if collection is journaled
      await recordJournalEvent({
        action: method === 'POST' ? 'CREATE' : 'UPDATE',
        collection,
        recordId: docId,
        actor: {
          userId: authUser ? authUser.id : (itemToSave.userId || 'guest'),
          role: authUser ? authUser.role : 'guest',
          email: authUser?.email || itemToSave.email,
        },
        payload: itemToSave,
      });

      // Telegram notifications for staff applications
      if (method === 'POST') {
        if (collection === 'partner_applications' || collection === 'partners') {
          void telegramNotifier.notifyNewPartnerOrInvestor('partner', itemToSave);
        } else if (collection === 'investor_applications') {
          void telegramNotifier.notifyNewPartnerOrInvestor('investor', itemToSave);
        }
      }

      const successStatus = method === 'POST' && collection === 'partner_applications' ? 201 : 200;
      return sendPostOrUpdateJson(successStatus, { success: true, item: itemToSave });
    }

    // 3. Client isolated collections write
    if (CLIENT_ISOLATED_COLLECTIONS.has(collection)) {
      if (!authUser && collection !== 'seller_requests') {
        return json(event, 401, { error: 'Требуется авторизация' });
      }
      const isStaff = authUser?.role === 'owner' || authUser?.role === 'employee';

      if (!isStaff) {
        // Enforce user ownership of the document
        if (authUser) {
          itemToSave.userId = authUser.id;
          if (collection === 'seller_requests') itemToSave.sellerId = authUser.id;
          if (collection === 'curator_messages' || collection === 'deal_messages') {
            itemToSave.senderId = authUser.id;
            const lc = String(itemToSave.lotCode || itemToSave.lotId || '').trim().toUpperCase();
            const [lots, deals] = ydb.isV2TablesEnabled()
              ? await Promise.all([
                  lc
                    ? ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: lc, limit: 5 })
                    : ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'ownerId-createdAt-index', hashKey: 'ownerId', hashValue: authUser.id, limit: 20 }),
                  ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'sellerId-createdAt-index', hashKey: 'sellerId', hashValue: authUser.id, limit: 20 }),
                ])
              : await Promise.all([
                  ydb.scanAll<any>('lots', 500),
                  ydb.scanAll<any>('deals', 500),
                ]);
            const isSellerOnLot =
              (lots || []).some(
                (l: any) =>
                  String(l.lotCode || l.id || '').toUpperCase() === lc &&
                  (l.sellerUserId === authUser.id || l.sellerId === authUser.id)
              ) ||
              (deals || []).some(
                (d: any) =>
                  (String(d.lotCode || '').toUpperCase() === lc || d.dealId === itemToSave.dealId) &&
                  (d.sellerUserId === authUser.id || d.sellerId === authUser.id)
              );
            itemToSave.threadChannel = isSellerOnLot ? 'seller_curator' : 'buyer_curator';
            itemToSave.senderRole = isSellerOnLot ? 'seller' : 'buyer';
          }
        } else {
          itemToSave.userId = itemToSave.userId || `guest-${crypto.randomUUID().substring(0, 8)}`;
          if (collection === 'seller_requests') itemToSave.sellerId = itemToSave.userId;
        }
      } else if (collection === 'curator_messages' || collection === 'deal_messages') {
        itemToSave.threadChannel =
          itemToSave.threadChannel === 'buyer_curator' ? 'buyer_curator' : 'seller_curator';
      }

      if (collection === 'seller_requests' && method === 'POST' && authUser && isEmailVerificationRequired(authUser)) {
        return json(event, 403, {
          error: 'Для подачи заявки продавца необходимо подтвердить email',
          code: 'EMAIL_NOT_VERIFIED',
        });
      }

      // Strict guard on buyer applications: cannot apply to closed/unpublished lots (BUG-054)
      if (collection === 'buyer_applications' && method === 'POST') {
        if (authUser && isEmailVerificationRequired(authUser)) {
          return json(event, 403, {
            error: 'Для подачи заявки необходимо подтвердить email',
            code: 'EMAIL_NOT_VERIFIED',
          });
        }
        const targetLotCode = String(itemToSave.lotCode || itemToSave.lotId || '').trim();
        if (targetLotCode) {
          let lotForCheck: any = null;
          if (ydb.isV2TablesEnabled()) {
            lotForCheck =
              (await ydb.getItem<any>('lots', targetLotCode).catch(() => null)) ||
              (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: targetLotCode, limit: 5 }))[0] ||
              (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: targetLotCode.toUpperCase(), limit: 5 }))[0] ||
              null;
          } else {
            const allLots = await ydb.scanAll<any>('lots', 500);
            lotForCheck = (allLots || []).find((l: any) => String(l.lotCode || l.id || '').toUpperCase() === targetLotCode.toUpperCase());
          }
          if (lotForCheck && (lotForCheck.status === 'closed' || lotForCheck.status !== 'available' || lotForCheck.isPublished !== true)) {
            return json(event, 400, {
              code: 'LOT_NOT_AVAILABLE',
              error: 'Этот лот уже закрыт или недоступен для подачи заявок',
            });
          }
        }
      }

      // Server-side validation & strict construction for user_consents (152-FZ, anti-forgery)
      if (collection === 'user_consents') {
        if (!authUser) {
          return json(event, 401, { error: 'Требуется авторизация для сохранения согласия', code: 'UNAUTHORIZED' });
        }
        if (payloadToSave.is_accepted === false || payloadToSave.isAccepted === false) {
          return json(event, 400, { error: 'Согласие должно быть подтверждено', code: 'CONSENT_NOT_ACCEPTED' });
        }
        if (!Array.isArray(payloadToSave.consented_documents) || payloadToSave.consented_documents.length === 0) {
          return json(event, 400, {
            error: 'Список документов consented_documents обязателен и не может быть пустым',
            code: 'INVALID_CONSENT_DOCUMENTS',
          });
        }

        const cachedDocs = memoryCache.get<any[]>('legal_documents');
        const allLegalDocs = cachedDocs || (await ydb.scanAll<any>('legal_documents', 200).catch(() => [])) || [];
        const docBySlug = new Map<string, any>();
        for (const d of allLegalDocs) {
          if (d?.slug) docBySlug.set(String(d.slug).trim().toLowerCase(), d);
        }

        const CANONICAL_CONSENT_SLUGS = new Set([
          'terms',
          'privacy',
          'consent-pd',
          'consent-ads',
          'consent-distribution',
          'consent-transfer',
          'listing-rules',
          'recommendations',
          'calculators-ai',
          'deal-regulation',
          'seller-offer',
          'buyer-offer',
          'partner-offer',
          'pep-agreement',
          'cookies',
          'aml-kyc',
          'anti-corruption',
          'operator-card',
          'promotions',
          'legal-audit-rules',
          'escrow-settlement',
          'kyc-policy',
        ]);
        const OPTIONAL_MARKETING_SLUGS = new Set(['consent-ads', 'consent-distribution']);
        const SLUG_RE = /^[a-z0-9_-]{2,64}$/i;
        const SHA256_RE = /^[a-f0-9]{64}$/i;

        const validatedDocs: Array<{
          document_slug: string;
          revision_version: string;
          sha256_hash: string;
          is_accepted: boolean;
        }> = [];

        for (const entry of payloadToSave.consented_documents) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return json(event, 400, {
              error: 'Некорректный формат элемента consented_documents',
              code: 'INVALID_CONSENT_DOCUMENTS',
            });
          }
          const rawSlug = typeof entry.document_slug === 'string' ? entry.document_slug.trim().toLowerCase() : '';
          if (!rawSlug || !SLUG_RE.test(rawSlug)) {
            return json(event, 400, {
              error: 'Некорректный slug документа согласия',
              code: 'INVALID_DOCUMENT_SLUG',
            });
          }
          const canonicalDoc = docBySlug.get(rawSlug);
          if (!canonicalDoc && !CANONICAL_CONSENT_SLUGS.has(rawSlug)) {
            return json(event, 400, {
              error: `Неизвестный документ согласия: ${rawSlug}`,
              code: 'INVALID_DOCUMENT_SLUG',
            });
          }
          if (entry.is_accepted === false) {
            if (OPTIONAL_MARKETING_SLUGS.has(rawSlug)) {
              continue;
            }
            return json(event, 400, {
              error: 'Обязательные правовые документы должны быть приняты',
              code: 'CONSENT_NOT_ACCEPTED',
            });
          }
          if (entry.is_accepted !== true) {
            return json(event, 400, {
              error: 'Обязательные правовые документы должны быть приняты',
              code: 'CONSENT_NOT_ACCEPTED',
            });
          }

          const clientHash =
            typeof entry.sha256_hash === 'string'
              ? entry.sha256_hash.trim()
              : typeof entry.sha256Hash === 'string'
              ? entry.sha256Hash.trim()
              : '';
          const canonicalHash = canonicalDoc?.active_sha256 ? String(canonicalDoc.active_sha256).trim() : '';

          if (clientHash) {
            if (!SHA256_RE.test(clientHash)) {
              return json(event, 400, {
                error: 'Некорректный формат SHA-256 хэша документа',
                code: 'INVALID_DOCUMENT_HASH',
              });
            }
            if (canonicalHash && clientHash.toLowerCase() !== canonicalHash.toLowerCase()) {
              return json(event, 400, {
                error: 'Хэш (SHA-256) документа не совпадает с актуальной редакцией',
                code: 'INVALID_DOCUMENT_HASH',
              });
            }
          }

          const resolvedVersion = String(canonicalDoc?.active_version || CANONICAL_POLICY_VERSION);
          const serverHash =
            canonicalHash ||
            clientHash ||
            crypto.createHash('sha256').update(`${rawSlug}:${resolvedVersion}`).digest('hex');

          validatedDocs.push({
            document_slug: rawSlug,
            revision_version: resolvedVersion,
            sha256_hash: serverHash,
            is_accepted: true,
          });
        }

        if (validatedDocs.length === 0) {
          return json(event, 400, {
            error: 'Необходимо подтвердить хотя бы один правовой документ',
            code: 'INVALID_CONSENT_DOCUMENTS',
          });
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const consentClientIp = getClientIp(event) || '0.0.0.0';
        const normHeaders = normalizeHeaders(event.headers, event.multiValueHeaders);
        const serverUserAgent = String(normHeaders['user-agent'] || 'Unknown Browser').slice(0, 512);
        const safeFormSource =
          typeof payloadToSave.formSource === 'string' && payloadToSave.formSource.trim()
            ? stripHtmlTagsPlain(payloadToSave.formSource, 120)
            : typeof payloadToSave.action_type === 'string' && payloadToSave.action_type.trim()
            ? stripHtmlTagsPlain(payloadToSave.action_type, 120)
            : 'platform_consent';

        itemToSave = {
          id: docId,
          userId: authUser.id,
          user_id: authUser.id,
          ownerId: authUser.id,
          createdBy: authUser.id,
          userEmail: authUser.email || '',
          email: authUser.email || '',
          user_name: authUser.name || authUser.email || '',
          ...(authUser.phone ? { phone: authUser.phone } : {}),
          ...(authUser.clientCode ? { clientCode: authUser.clientCode } : {}),
          ip: consentClientIp,
          ipAddress: consentClientIp,
          ip_masked: consentClientIp,
          userAgent: serverUserAgent,
          user_agent: serverUserAgent,
          timestamp: nowMs,
          timestampIso: nowIso,
          createdAt: nowIso,
          created_at: nowIso,
          updatedAt: nowIso,
          is_accepted: true,
          policyVersion: CANONICAL_POLICY_VERSION,
          agreedPolicyVersion: CANONICAL_POLICY_VERSION,
          acceptedLegalVersion: CANONICAL_POLICY_VERSION,
          formSource: safeFormSource,
          action_type: safeFormSource,
          consented_documents: validatedDocs,
          consentItems: {
            pdProcessing: validatedDocs.some((d) => d.document_slug === 'privacy' || d.document_slug === 'consent-pd'),
            termsAgreed: validatedDocs.some((d) => d.document_slug === 'terms'),
            ads: validatedDocs.some((d) => d.document_slug === 'consent-ads'),
            distribution: validatedDocs.some((d) => d.document_slug === 'consent-distribution'),
          },
          ...(authUser.is_test === true ? { is_test: true } : {}),
        };
      }

      const incomingSrCurator =
        collection === 'seller_requests' && isUpdate
          ? extractIncomingCuratorAssignment(payloadToSave)
          : { hasCuratorField: false, invalidType: false, curatorIds: [], hasOnlyCuratorFields: false };

      if (collection === 'seller_requests' && isUpdate && incomingSrCurator.hasCuratorField) {
        if (
          incomingSrCurator.invalidType ||
          (incomingSrCurator.curatorIds.length === 0 && incomingSrCurator.hasOnlyCuratorFields)
        ) {
          return json(event, 400, {
            error: 'Указан некорректный идентификатор куратора',
            code: 'INVALID_CURATOR',
          });
        }
        for (const cid of incomingSrCurator.curatorIds) {
          const curatorCheck = await normalizeCuratorAssignmentOnRecord(ydb, itemToSave, cid);
          if (!curatorCheck.valid) {
            return json(event, 400, {
              error: curatorCheck.error || `Куратор «${cid}» не найден в списке пользователей или сотрудников`,
              code: 'INVALID_CURATOR',
            });
          }
        }
      }

      // Auto-match preliminary requests on seller_requests submission
      if (collection === 'seller_requests') {
        if (!itemToSave.partnerRefCode && itemToSave.referredByPartnerCode) {
          itemToSave.partnerRefCode = itemToSave.referredByPartnerCode;
        }
        if (!itemToSave.partnerRefCode) {
          try {
            const sellerPhoneDigits = (itemToSave.sellerPhone || itemToSave.phone || '').replace(/\D/g, '');
            if (sellerPhoneDigits.length >= 10) {
              const last10 = sellerPhoneDigits.slice(-10);
              const allPre = await ydb.scanAll<any>('partner_preliminary_requests');
              const nowMs = Date.now();
              const activeMatch = allPre.find((p: any) => {
                if (p.status === 'expired' || p.status === 'converted_to_lot') return false;
                if (new Date(p.expiresAt).getTime() < nowMs) return false;
                const preDigits = (p.clientPhone || '').replace(/\D/g, '');
                return preDigits.length >= 10 && preDigits.slice(-10) === last10;
              });

              if (activeMatch) {
                itemToSave.partnerId = activeMatch.partnerId;
                itemToSave.partnerRefCode = activeMatch.partnerRefCode;
                itemToSave.referredByPartnerCode = activeMatch.partnerRefCode;
                activeMatch.status = 'converted_to_lot';
                activeMatch.activatedLotCode = itemToSave.lotCode || itemToSave.id;
                activeMatch.activatedAt = new Date().toISOString();
                await ydb.putItem('partner_preliminary_requests', activeMatch);
              }
            }
          } catch (mErr) {
            console.warn('[data] Non-fatal preliminary request matching in seller_requests:', mErr);
          }
        }
      }

      // RBAC Assignment Guard for employees modifying documents_vault or deals
      if (authUser?.role === 'employee') {
        if (collection === 'deals' && isUpdate) {
          if (!hasEmployeeModuleAccess(authUser, 'closing')) {
            return json(event, 403, {
              error: 'Доступ к модулю «Сделки в банках (Эскроу)» не выдан вашему профилю',
              code: 'MODULE_ACCESS_DENIED',
            });
          }
          const existingDealRec = await ydb.getItem<any>('deals', docId).catch(() => null);
          const targetCode = String(itemToSave.lotCode || existingDealRec?.lotCode || '').trim().toUpperCase();
          let linkedLot: any = null;
          if (targetCode) {
            if (ydb.isV2TablesEnabled()) {
              linkedLot =
                (await ydb.getItem<any>('lots', targetCode).catch(() => null)) ||
                (await ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: targetCode, limit: 5 }))[0] ||
                null;
            } else {
              const allLots = await ydb.scanAll<any>('lots', 500);
              linkedLot = (allLots || []).find(
                (l: any) => String(l.lotCode || l.id || '').trim().toUpperCase() === targetCode
              );
            }
          }
          if (
            (existingDealRec || linkedLot) &&
            !isEmployeeAssignedToRecord(authUser, existingDealRec) &&
            !isEmployeeAssignedToRecord(authUser, linkedLot)
          ) {
            return json(event, 403, {
              error: 'Доступ ограничен: вы не назначены куратором этой сделки',
              code: 'NOT_ASSIGNED_TO_LOT',
            });
          }
        }
        if (collection === 'documents_vault' && isUpdate) {
          const existingDoc = existingRecord || (await ydb.getItem<any>('documents_vault', docId).catch(() => null));
          const targetEntityId = String(itemToSave.entityId || existingDoc?.entityId || '').trim().toUpperCase();
          if (targetEntityId) {
            let linkedLot: any = null;
            let linkedDeal: any = null;
            if (ydb.isV2TablesEnabled()) {
              const [directLot, lotMatches, directDeal, dealMatches] = await Promise.all([
                ydb.getItem<any>('lots', targetEntityId).catch(() => null),
                ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: targetEntityId, limit: 5 }),
                ydb.getItem<any>('deals', targetEntityId).catch(() => null),
                ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'lotId-createdAt-index', hashKey: 'lotId', hashValue: targetEntityId, limit: 5 }),
              ]);
              linkedLot = directLot || lotMatches[0] || null;
              linkedDeal = directDeal || dealMatches[0] || null;
            } else {
              const [allLots, allDeals] = await Promise.all([
                ydb.scanAll<any>('lots', 500),
                ydb.scanAll<any>('deals', 500),
              ]);
              linkedLot = (allLots || []).find(
                (l: any) => String(l.lotCode || l.id || '').trim().toUpperCase() === targetEntityId
              );
              linkedDeal = (allDeals || []).find(
                (d: any) => String(d.dealId || d.id || '').trim().toUpperCase() === targetEntityId || String(d.lotCode || '').trim().toUpperCase() === targetEntityId
              );
            }
            if (
              (linkedLot || linkedDeal) &&
              !isEmployeeAssignedToRecord(authUser, linkedLot) &&
              !isEmployeeAssignedToRecord(authUser, linkedDeal)
            ) {
              return json(event, 403, {
                error: 'Доступ ограничен: вы не назначены куратором этого объекта',
                code: 'NOT_ASSIGNED_TO_LOT',
              });
            }
          }
        }
      }

      // Deals creation & update invariants + 6-step closing room gates (BUG-064, 065, 239, 319, 329, 330, 337)
      if (collection === 'deals') {
        // Explicit strict BIK (9 digits) & Bank Account (20 digits) validation BEFORE saving
        const rawBikCandidate =
          payloadToSave.bik ??
          payloadToSave.bankBik ??
          payloadToSave.escrowBankBik ??
          payloadToSave.escrowWorkflow?.bik ??
          payloadToSave.escrowWorkflow?.bankBik ??
          payloadToSave.sbrDetails?.bik ??
          payloadToSave.bankDetails?.bik;
        if (rawBikCandidate !== undefined && rawBikCandidate !== null && String(rawBikCandidate) !== '' && !isValidBik(rawBikCandidate)) {
          return json(event, 400, {
            error: 'Некорректный БИК банка: требуется ровно 9 цифр',
            code: 'BAD_REQUEST',
          });
        }
        const rawAccountCandidate =
          payloadToSave.escrowAccountNumber ??
          payloadToSave.escrowNumber ??
          payloadToSave.bankAccount ??
          payloadToSave.bankAccountNumber ??
          payloadToSave.accountNumber ??
          payloadToSave.escrowWorkflow?.escrowAccountNumber ??
          payloadToSave.sbrDetails?.account ??
          payloadToSave.sbrDetails?.escrowAccountNumber ??
          payloadToSave.bankDetails?.accountNumber;
        if (rawAccountCandidate !== undefined && rawAccountCandidate !== null && String(rawAccountCandidate) !== '' && !isValidBankAccount(rawAccountCandidate)) {
          return json(event, 400, {
            error: 'Некорректный номер банковского счёта: требуется ровно 20 цифр',
            code: 'BAD_REQUEST',
          });
        }
        const dealBankValidation = validateDealBankFields(payloadToSave);
        if (!dealBankValidation.ok) {
          return json(event, dealBankValidation.statusCode, {
            error: dealBankValidation.error,
            code: dealBankValidation.code,
          });
        }

        const incomingDealCurator = extractIncomingCuratorAssignment(payloadToSave);
        if (incomingDealCurator.hasCuratorField) {
          if (
            incomingDealCurator.invalidType ||
            (incomingDealCurator.curatorIds.length === 0 && incomingDealCurator.hasOnlyCuratorFields)
          ) {
            return json(event, 400, {
              error: 'Указан некорректный идентификатор куратора',
              code: 'INVALID_CURATOR',
            });
          }
          for (const cid of incomingDealCurator.curatorIds) {
            const curatorCheck = await normalizeCuratorAssignmentOnRecord(ydb, itemToSave, cid);
            if (!curatorCheck.valid) {
              return json(event, 400, {
                error: curatorCheck.error || `Куратор «${cid}» не найден в списке пользователей (ожидается usr-*)`,
                code: 'INVALID_CURATOR',
              });
            }
          }
        }

        if (method === 'POST' && payloadToSave.route === undefined && itemToSave.route === undefined) {
          itemToSave.route = 'ddu_assignment';
        }
        const dealStateCheck = validateDealMutation({
          method,
          rawPayload: payloadToSave,
          mergedItem: itemToSave,
          existingRecord,
        });
        if (!dealStateCheck.ok) {
          return json(event, dealStateCheck.statusCode, {
            error: dealStateCheck.error,
            code: dealStateCheck.code,
          });
        }

        const ew = itemToSave.escrowWorkflow;
        if (ew) {
          const hasBase64 =
            (Array.isArray(ew.signingProofPhotos) && ew.signingProofPhotos.some((p: any) => typeof p === 'string' && p.startsWith('data:'))) ||
            (Array.isArray(ew.signingProofVideos) && ew.signingProofVideos.some((v: any) => typeof v === 'string' && v.startsWith('data:')));
          if (hasBase64) {
            return json(event, 400, {
              error: 'Хранение Base64 в YDB запрещено. Загружайте файлы только в S3 через StorageService.',
              code: 'BASE64_NOT_ALLOWED',
            });
          }
        }

        const targetDealLotId = String(itemToSave.lotId || existingRecord?.lotId || '').trim();
        const targetDealLotCode = String(itemToSave.lotCode || existingRecord?.lotCode || '').trim().toUpperCase();

        const resolveTargetLotForDeal = async (): Promise<any> => {
          if (targetDealLotId) {
            const byId = await ydb.getItem<any>('lots', targetDealLotId).catch(() => null);
            if (byId) return byId;
          }
          if (targetDealLotCode) {
            const byDirect = await ydb.getItem<any>('lots', targetDealLotCode).catch(() => null);
            if (byDirect) return byDirect;
            if (ydb.isV2TablesEnabled()) {
              const idx = await ydb
                .queryAllByIndex<any>({
                  tableName: 'lots',
                  indexName: 'lotCode-index',
                  hashKey: 'lotCode',
                  hashValue: targetDealLotCode,
                  limit: 2,
                })
                .catch(() => []);
              if (idx[0]) return idx[0];
            }
          }
          return null;
        };

        if (method === 'POST') {
          if (!targetDealLotId && !targetDealLotCode) {
            return json(event, 404, {
              error: 'Целевой лот не указан или не найден',
              code: 'LOT_NOT_FOUND',
            });
          }
          const targetLot = await resolveTargetLotForDeal();
          if (!targetLot) {
            return json(event, 404, {
              error: `Целевой лот ${targetDealLotCode || targetDealLotId} не найден`,
              code: 'LOT_NOT_FOUND',
            });
          }
          if (
            !isStaff &&
            authUser &&
            targetLot.sellerUserId !== authUser.id &&
            targetLot.sellerId !== authUser.id &&
            targetLot.ownerId !== authUser.id
          ) {
            return json(event, 403, {
              error: 'Создание сделки по чужому объекту запрещено',
              code: 'FORBIDDEN_DEAL_CREATE',
            });
          }

          const canonicalCode = String(targetLot.lotCode || targetLot.id || targetDealLotCode).trim().toUpperCase();
          const candidateDeals = ydb.isV2TablesEnabled()
            ? await ydb
                .queryAllByIndex<any>({
                  tableName: 'deals',
                  indexName: 'lotId-createdAt-index',
                  hashKey: 'lotId',
                  hashValue: String(targetLot.id || canonicalCode),
                  limit: 20,
                })
                .catch(() => [])
            : await ydb.scanAll<any>('deals', 300).catch(() => []);

          const openDeal = (candidateDeals || []).find((d: any) => {
            if (!d || d.id === docId) return false;
            const dCode = String(d.lotCode || '').trim().toUpperCase();
            const dLotId = String(d.lotId || '').trim();
            const sameLot =
              (canonicalCode && dCode === canonicalCode) ||
              (targetLot.id && dLotId === String(targetLot.id));
            if (!sameLot) return false;
            return !['closed', 'cancelled', 'failed_audit', 'completed'].includes(String(d.status || 'active')) &&
              d.stage !== 'completed';
          });
          if (openDeal) {
            return json(event, 409, {
              error: `По лоту #${canonicalCode} уже существует открытая сделка (${openDeal.dealId || openDeal.id})`,
              code: 'ACTIVE_DEAL_ALREADY_EXISTS',
              existingDealId: openDeal.dealId || openDeal.id,
            });
          }

          itemToSave.lotId = targetLot.id || itemToSave.lotId;
          itemToSave.lotCode = canonicalCode;

          const syncedFin = calculateDealFinancials(itemToSave, targetLot);
          itemToSave.settlementAmountRub = syncedFin.settlementAmountRub;
          itemToSave.sellerReturnRub = syncedFin.sellerCashRub;
          itemToSave.sellerCashRub = syncedFin.sellerCashRub;
          itemToSave.commissionBaseRub = syncedFin.commissionBaseRub;
          if (itemToSave.escrowWorkflow && typeof itemToSave.escrowWorkflow === 'object') {
            itemToSave.escrowWorkflow = {
              ...itemToSave.escrowWorkflow,
              platformFeeRub: syncedFin.platformFeeRub,
              depositedAmountRub: syncedFin.depositedAmountRub,
            };
          }

          const postFinLimitsCheck = validateDealClosingFinancialLimits({
            payload: payloadToSave,
            deal: itemToSave,
            lot: targetLot,
          });
          if (!postFinLimitsCheck.valid) {
            return json(event, postFinLimitsCheck.statusCode || 400, {
              error: postFinLimitsCheck.error || 'Некорректная финансовая сумма закрытия сделки',
              code: postFinLimitsCheck.code || 'BAD_REQUEST',
            });
          }
        }

        if (itemToSave.platformFeeConfirmed !== undefined) {
          const feeVal = Boolean(itemToSave.platformFeeConfirmed);
          itemToSave.platformFeeConfirmed = feeVal;
          itemToSave.escrowWorkflow = {
            ...(itemToSave.escrowWorkflow || {}),
            platformFeeConfirmed: feeVal,
          };
        } else if (itemToSave.escrowWorkflow?.platformFeeConfirmed !== undefined) {
          itemToSave.platformFeeConfirmed = Boolean(itemToSave.escrowWorkflow.platformFeeConfirmed);
        }

        if (isUpdate && existingRecord) {
          const linkedLotForGate = await resolveTargetLotForDeal();
          if (linkedLotForGate) {
            const syncedFin = calculateDealFinancials(itemToSave, linkedLotForGate);
            itemToSave.settlementAmountRub = syncedFin.settlementAmountRub;
            itemToSave.sellerReturnRub = syncedFin.sellerCashRub;
            itemToSave.sellerCashRub = syncedFin.sellerCashRub;
            itemToSave.commissionBaseRub = syncedFin.commissionBaseRub;
            if (itemToSave.escrowWorkflow && typeof itemToSave.escrowWorkflow === 'object') {
              itemToSave.escrowWorkflow = {
                ...itemToSave.escrowWorkflow,
                platformFeeRub: syncedFin.platformFeeRub,
                depositedAmountRub: syncedFin.depositedAmountRub,
              };
            }
          }
          const finLimitsCheck = validateDealClosingFinancialLimits({
            payload: payloadToSave,
            deal: itemToSave,
            lot: linkedLotForGate,
          });
          if (!finLimitsCheck.valid) {
            return json(event, finLimitsCheck.statusCode || 400, {
              error: finLimitsCheck.error || 'Некорректная финансовая сумма закрытия сделки',
              code: finLimitsCheck.code || 'BAD_REQUEST',
            });
          }
          const gateRes = await verifyClosingGates({
            ydb,
            existingDeal: existingRecord,
            nextDeal: itemToSave,
            lot: linkedLotForGate,
            authUser,
            isFinalize: false,
          });
          if (!gateRes.ok) {
            return json(event, gateRes.statusCode, {
              error: gateRes.error,
              code: gateRes.code,
            });
          }
        }

        if (itemToSave.stage === 'completed' || itemToSave.status === 'completed' || itemToSave.status === 'closed') {
          if (itemToSave.partnerRefCode || itemToSave.partnerId) {
            itemToSave.partnerPayoutStatus = 'payable';
            itemToSave.partnerRewardRub = 30000;
          }
        }
      }

      // Normalize payment proof category & deduplicate documents_vault uploads (P1-3, BUG-038)
      if (collection === 'documents_vault') {
        const normCat = normalizeDocCategory(itemToSave.docCategory || itemToSave.category);
        if (normCat) {
          itemToSave.category = normCat;
          itemToSave.docCategory = normCat;
        }
      }
      if (collection === 'documents_vault' && method === 'POST') {
        const sha = String(itemToSave.fileSha256 || itemToSave.sha256Hash || '').trim();
        const entityKey = String(itemToSave.lotCode || itemToSave.lotId || itemToSave.entityId || '').trim();
        const docCategory = normalizeDocCategory(itemToSave.docCategory || itemToSave.category) || '';
        if (sha) {
          itemToSave.fileSha256 = sha;
          itemToSave.sha256Hash = itemToSave.sha256Hash || sha;
        }
        if (entityKey && !itemToSave.lotId) {
          itemToSave.lotId = entityKey;
        }
        if (sha && entityKey) {
          const candidates = ydb.isV2TablesEnabled()
            ? await Promise.all([
                ydb.queryAllByIndex<any>({ tableName: 'documents_vault', indexName: 'lotId-uploadedAt-index', hashKey: 'lotId', hashValue: entityKey, limit: 100 }).catch(() => []),
                entityKey.toUpperCase() !== entityKey
                  ? ydb.queryAllByIndex<any>({ tableName: 'documents_vault', indexName: 'lotId-uploadedAt-index', hashKey: 'lotId', hashValue: entityKey.toUpperCase(), limit: 100 }).catch(() => [])
                  : Promise.resolve([]),
              ]).then(([a, b]) => [...a, ...b])
            : await ydb.scanAll<any>('documents_vault', 300).catch(() => []);
          const existingDup = (candidates || []).find((d: any) => {
            if (!d || d.status === 'rejected') return false;
            const dSha = String(d.fileSha256 || d.sha256Hash || '').trim();
            const dCat = normalizeDocCategory(d.docCategory || d.category) || '';
            const dEnt = String(d.lotCode || d.lotId || d.entityId || '').trim().toUpperCase();
            return dSha === sha && dCat === docCategory && dEnt === entityKey.toUpperCase();
          });
          if (existingDup) {
            return sendPostOrUpdateJson(200, { success: true, item: existingDup, deduplicated: true });
          }
        }
      }

      if (collection === 'deals') {
        await normalizeCuratorAssignmentOnRecord(ydb, itemToSave);
      }
      if (method === 'POST' && authUser?.is_test === true) {
        itemToSave.is_test = true;
      }

      if (collection === 'lots') {
        itemToSave = sanitizeLotPhotoFields(itemToSave);
      }

      await ydb.putItem(collection, itemToSave);
      if (collection === 'lots' || collection === 'deals' || collection === 'seller_requests') {
        invalidateEmployeeScopeCache();
      }
      if (collection === 'seller_requests' && isUpdate) {
        const nextSrCurator = itemToSave.assignedCuratorId || itemToSave.assignedEmployeeId || itemToSave.curatorId;
        if (
          nextSrCurator &&
          (incomingSrCurator.hasCuratorField ||
            itemToSave.status === 'approved' ||
            itemToSave.status === 'approved_assigned')
        ) {
          try {
            const srLotCode = String(itemToSave.lotCode || itemToSave.lotId || '').trim().toUpperCase();
            let linkedLot: any = null;
            if (itemToSave.lotId) {
              linkedLot = await ydb.getItem<any>('lots', String(itemToSave.lotId)).catch(() => null);
            }
            if (!linkedLot && srLotCode) {
              linkedLot = await ydb.getItem<any>('lots', srLotCode).catch(() => null);
              if (!linkedLot && ydb.isV2TablesEnabled()) {
                linkedLot =
                  (await ydb.queryAllByIndex<any>({
                    tableName: 'lots',
                    indexName: 'lotCode-index',
                    hashKey: 'lotCode',
                    hashValue: srLotCode,
                    limit: 2,
                  }).catch(() => []))[0] || null;
              }
            }
            if (linkedLot && linkedLot.status !== 'closed' && linkedLot.status !== 'sold') {
              linkedLot.assignedCuratorId = nextSrCurator;
              linkedLot.assignedEmployeeId = nextSrCurator;
              linkedLot.curatorId = nextSrCurator;
              if (itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName) {
                const cName = itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName;
                linkedLot.assignedCuratorName = cName;
                linkedLot.assignedEmployeeName = cName;
              }
              if (PRE_ASSIGNMENT_LOT_STATUSES.has(String(linkedLot.status || '').trim())) {
                linkedLot.status = 'pending_legal_audit';
                linkedLot.currentStage = Math.max(Number(linkedLot.currentStage) || 0, 1);
              }
              if (
                !linkedLot.approvalStatus ||
                linkedLot.approvalStatus === 'pending_owner_approval' ||
                linkedLot.approvalStatus === 'pending_curator_assignment'
              ) {
                linkedLot.approvalStatus = 'pending_legal_audit';
              }
              linkedLot.updatedAt = new Date().toISOString();
              await ydb.putItem('lots', linkedLot);
              memoryCache.invalidate('lots');
              appCache.invalidatePrefix('lots');
              appCache.invalidatePrefix('lot:');
            }
            if (srLotCode) {
              const dealCandidates = ydb.isV2TablesEnabled()
                ? await Promise.all([
                    ydb.getItem<any>('deals', `DEAL-${srLotCode}`).catch(() => null),
                    ydb.queryAllByIndex<any>({
                      tableName: 'deals',
                      indexName: 'lotId-createdAt-index',
                      hashKey: 'lotId',
                      hashValue: String(linkedLot?.id || srLotCode),
                      limit: 5,
                    }).catch(() => []),
                  ]).then(([d, l]) => [d, ...l].filter(Boolean))
                : await ydb.scanAll<any>('deals', 300).catch(() => []);
              const seenDeals = new Set<string>();
              for (const d of dealCandidates || []) {
                if (!d?.id || seenDeals.has(d.id)) continue;
                seenDeals.add(d.id);
                if (
                  String(d.lotCode || '').trim().toUpperCase() !== srLotCode &&
                  String(d.lotId || '').trim() !== String(linkedLot?.id || '')
                ) {
                  continue;
                }
                if (d.status === 'closed' || d.status === 'cancelled' || d.stage === 'completed') continue;
                d.assignedCuratorId = nextSrCurator;
                d.assignedEmployeeId = nextSrCurator;
                d.curatorId = nextSrCurator;
                if (itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName) {
                  const cName = itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName;
                  d.assignedCuratorName = cName;
                  d.assignedEmployeeName = cName;
                  d.curatorName = cName;
                }
                d.updatedAt = new Date().toISOString();
                d.updatedDate = d.updatedAt.split('T')[0];
                await ydb.putItem('deals', d);
                memoryCache.invalidate('deals');
                appCache.invalidatePrefix('deals');
              }
            }
            await writeServerAuditLog({
              actionType: 'curator_assigned',
              title: `Куратор ${itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName || nextSrCurator} закреплён за лотом #${srLotCode || docId}`,
              description: `Заявка ${docId}, статус лота: ${linkedLot?.status || itemToSave.status}.`,
              authUser: authUser || undefined,
              entityType: 'lot',
              entityId: linkedLot?.id || srLotCode || docId,
              lotCode: srLotCode || undefined,
              payload: {
                assignedCuratorId: nextSrCurator,
                curatorId: nextSrCurator,
                sellerRequestId: docId,
                status: linkedLot?.status || itemToSave.status,
              },
            });
          } catch (srSyncErr) {
            console.warn('[data] Non-fatal seller_requests -> lot/deal curator sync:', srSyncErr);
          }
        }
      }
      if (collection === 'user_consents' && method === 'POST' && authUser) {
        try {
          const dbUser = await ydb.getItem<UserProfile>('users', authUser.id);
          if (dbUser) {
            const legalVer = CANONICAL_POLICY_VERSION;
            dbUser.agreedPolicyVersion = legalVer;
            dbUser.acceptedLegalVersion = legalVer;
            dbUser.acceptedLegalAt = itemToSave.timestampIso || new Date().toISOString();
            dbUser.updatedAt = new Date().toISOString();
            await ydb.putItem('users', dbUser);
            invalidateAuthUserCache(dbUser.id);
          }
        } catch (consentSyncErr) {
          console.warn('[data] Non-fatal user_consents -> user legal version sync notice:', consentSyncErr);
        }
      }
      if (collection === 'documents_vault' && method === 'POST') {
        const resolvedDealId = itemToSave.dealId || (itemToSave.entityType === 'deal' ? String(itemToSave.entityId || '') : undefined);
        const resolvedLotCode = itemToSave.lotCode || (itemToSave.entityType === 'lot' ? String(itemToSave.entityId || '') : undefined);
        await writeServerAuditLog({
          actionType: 'document_uploaded',
          title: `Загружен документ: ${itemToSave.name || docId}`,
          description: `Категория: ${itemToSave.categoryLabelRu || itemToSave.category || 'Документ'}. Объект: ${itemToSave.entityId || '—'}.`,
          authUser: authUser || undefined,
          actorId: authUser?.id || itemToSave.uploadedByUid || 'client',
          actorName: authUser?.name || authUser?.email || itemToSave.clientCode || 'Клиент',
          actorRole: authUser?.role || 'client',
          entityType: 'documents_vault',
          entityId: docId,
          dealId: resolvedDealId,
          lotCode: resolvedLotCode,
          payload: {
            docId,
            objectKey: itemToSave.objectKey || itemToSave.s3Key || '',
            fileName: itemToSave.fileName || itemToSave.name || '',
            bucket: itemToSave.bucket || '',
            category: itemToSave.category || '',
            mimeType: itemToSave.mimeType || '',
          },
        });
      } else if (collection === 'buyer_applications' && method === 'POST') {
        await writeServerAuditLog({
          actionType: 'buyer_applied',
          title: `Подана заявка покупателя по лоту #${itemToSave.lotCode || itemToSave.lotId || ''}`,
          description: `Создана заявка ${docId}.`,
          authUser: authUser || undefined,
          actorId: authUser?.id || itemToSave.userId || 'client',
          actorName: authUser?.name || authUser?.email || 'Покупатель',
          actorRole: authUser?.role || 'buyer',
          entityType: 'buyer_application',
          entityId: docId,
          lotCode: itemToSave.lotCode || itemToSave.lotId,
        });
      } else if (collection === 'seller_requests' && method === 'POST') {
        await writeServerAuditLog({
          actionType: 'other',
          title: `Подана заявка продавца #${itemToSave.lotCode || docId}`,
          description: `ЖК: ${itemToSave.complexName || 'Не указан'}, Стоимость: ${Number(itemToSave.contractPriceRub || 0).toLocaleString('ru-RU')} ₽.`,
          authUser: authUser || undefined,
          actorId: authUser?.id || itemToSave.userId || 'guest',
          actorName: authUser?.name || itemToSave.sellerName || 'Продавец',
          actorRole: authUser?.role || 'seller',
          entityType: 'seller_request',
          entityId: docId,
          lotCode: itemToSave.lotCode,
        });
      } else if (
        collection === 'deals' &&
        isUpdate &&
        (itemToSave.stage === 'completed' || itemToSave.status === 'closed' || itemToSave.status === 'completed') &&
        existingRecord?.status !== 'closed'
      ) {
        await writeServerAuditLog({
          actionType: 'deal_closed',
          title: `Сделка ${docId} переведена в закрытый статус`,
          description: `Лот #${itemToSave.lotCode || existingRecord?.lotCode || ''}.`,
          authUser,
          entityType: 'deal',
          entityId: docId,
          lotCode: itemToSave.lotCode || existingRecord?.lotCode,
          dealId: docId,
        });
      }

      // Record immutable journal event
      await recordJournalEvent({
        action: method === 'POST' ? 'CREATE' : 'UPDATE',
        collection,
        recordId: docId,
        actor: {
          userId: authUser ? authUser.id : (itemToSave.userId || 'guest'),
          role: authUser ? authUser.role : 'guest',
          email: authUser?.email || itemToSave.sellerEmail || itemToSave.email,
        },
        payload: itemToSave,
      });

      // Telegram notifications and chat bridge
      if (method === 'POST') {
        if (collection === 'seller_requests') {
          void telegramNotifier.notifyNewSellerSubmission(itemToSave);
        } else if (collection === 'buyer_applications' || collection === 'deals') {
          void telegramNotifier.notifyNewBuyerApplication(itemToSave);
        } else if (collection === 'curator_messages' || collection === 'deal_messages') {
          void telegramNotifier.handleWebCuratorMessage({
            lotCode: itemToSave.lotCode,
            dealId: itemToSave.dealId,
            threadChannel: itemToSave.threadChannel || 'seller_curator',
            senderUser: {
              id: authUser?.id || itemToSave.senderId || 'guest',
              role: authUser?.role || 'buyer',
              name: authUser?.name || authUser?.email || 'Пользователь',
            },
            text: itemToSave.text || '',
            skipDbWrite: true,
          });
        }
      }

      const successStatus = method === 'POST' && collection === 'partner_applications' ? 201 : 200;
      const responseItem =
        collection === 'deals' && !isStaff
          ? (toScopedDealDto(itemToSave, authUser) ?? itemToSave)
          : itemToSave;
      return sendPostOrUpdateJson(successStatus, { success: true, item: responseItem });
    }

    // 4. Public collections (and market_settings) write
    if (PUBLIC_COLLECTIONS.has(collection) || collection === 'market_settings') {
      const isOwner = authUser?.role === 'owner';
      const isStaff = isOwner || authUser?.role === 'employee';

      // Settings and policies can ONLY be updated by owner
      const isSettingCol =
        collection === 'market_settings' ||
        collection === 'legal_settings' ||
        collection === 'legal_documents' ||
        collection === 'platform_settings' ||
        collection === 'company_profile' ||
        collection === 'public_channels' ||
        collection === 'developers';

      if (isSettingCol && !isOwner) {
        return json(event, 403, { error: 'Изменение настроек платформы доступно только владельцу' });
      }

      if (collection === 'market_settings') {
        const msValidation = validateMarketSettingsWrite(body || itemToSave);
        if (!msValidation.ok || !msValidation.normalized) {
          return json(event, 400, {
            error: msValidation.error || 'Некорректные макроэкономические параметры',
            code: 'INVALID_MARKET_SETTINGS',
          });
        }
        itemToSave = {
          ...msValidation.normalized,
          id: docId,
          updatedAt: new Date().toISOString(),
          updatedBy: authUser?.email || authUser?.id || 'owner',
        };
      }

      // Lots special business logic
      if (collection === 'lots') {
        if (!authUser) return json(event, 401, { error: 'Требуется авторизация' });
        if (method === 'POST' && isEmailVerificationRequired(authUser)) {
          return json(event, 403, {
            error: 'Для создания объекта необходимо подтвердить email',
            code: 'EMAIL_NOT_VERIFIED',
          });
        }

        if (!isValidLotRecord({ ...itemToSave, id: itemToSave.id || docId })) {
          return json(event, 400, {
            error: 'Некорректная запись лота: отсутствует lotCode или передан ID документа (doc-*)',
            code: 'INVALID_LOT_RECORD',
          });
        }

        // Strict State Machine & Numeric Invariants for Lots (BUG-319, BUG-330)
        const lotStateCheck = validateLotMutation({
          method,
          rawPayload: payloadToSave,
          mergedItem: itemToSave,
          existingRecord,
          callerRole: authUser.role,
        });
        if (!lotStateCheck.ok) {
          return json(event, lotStateCheck.statusCode, {
            error: lotStateCheck.error,
            code: lotStateCheck.code,
          });
        }

        const incomingCurator = extractIncomingCuratorAssignment(payloadToSave);
        if (isUpdate && incomingCurator.hasCuratorField) {
          if (
            incomingCurator.invalidType ||
            (incomingCurator.curatorIds.length === 0 && incomingCurator.hasOnlyCuratorFields)
          ) {
            return json(event, 400, {
              error: 'Указан некорректный идентификатор куратора',
              code: 'INVALID_CURATOR',
            });
          }
          for (const cid of incomingCurator.curatorIds) {
            const curatorCheck = await normalizeCuratorAssignmentOnRecord(ydb, itemToSave, cid);
            if (!curatorCheck.valid) {
              return json(event, 400, {
                error: curatorCheck.error || `Куратор «${cid}» не найден в списке пользователей или сотрудников`,
                code: 'INVALID_CURATOR',
              });
            }
          }
          const resolvedAssignedCurator =
            itemToSave.assignedCuratorId || itemToSave.assignedEmployeeId || itemToSave.curatorId;
          if (resolvedAssignedCurator) {
            const existingLotStatus = String(existingRecord?.status || '').trim();
            const requestedLotStatus =
              typeof payloadToSave.status === 'string' ? payloadToSave.status.trim() : '';
            if (
              PRE_ASSIGNMENT_LOT_STATUSES.has(existingLotStatus) &&
              (!requestedLotStatus || PRE_ASSIGNMENT_LOT_STATUSES.has(requestedLotStatus))
            ) {
              itemToSave.status = 'pending_legal_audit';
              itemToSave.currentStage = Math.max(Number(itemToSave.currentStage) || 0, 1);
            }
            if (
              !itemToSave.approvalStatus ||
              itemToSave.approvalStatus === 'pending_owner_approval' ||
              itemToSave.approvalStatus === 'pending_curator_assignment'
            ) {
              itemToSave.approvalStatus = 'pending_legal_audit';
            }
          }
        } else if (isUpdate) {
          await normalizeCuratorAssignmentOnRecord(ydb, itemToSave);
        }

        if (itemToSave.complexName) itemToSave.complexName = stripHtmlTagsPlain(String(itemToSave.complexName), 160);
        if (itemToSave.developer) itemToSave.developer = stripHtmlTagsPlain(String(itemToSave.developer), 160);
        if (itemToSave.sellerName) itemToSave.sellerName = stripHtmlTagsPlain(String(itemToSave.sellerName), 160);
        if (itemToSave.buyerName) itemToSave.buyerName = stripHtmlTagsPlain(String(itemToSave.buyerName), 160);

        if (!isStaff && method === 'POST') {
          // Regular seller submitting a lot: force moderation status and link sellerId
          itemToSave.sellerUserId = authUser.id;
          itemToSave.sellerId = authUser.id;
          itemToSave.isApproved = false;
          itemToSave.status = 'intake_moderation';
          // Disallow modifying curator approved fields
          delete itemToSave.curatorApprovedImages;
          delete itemToSave.legalVerification;
        }

        // Backend State Guards for Lots:
        const existingLotRecord: Record<string, any> | null = isUpdate ? existingRecord : null;

      // RBAC Assignment & Module Guards for employees updating existing lots (BUG-321, BUG-109)
      if (isUpdate && authUser.role === 'employee') {
        const isAssignedEmp = existingLotRecord ? isEmployeeAssignedToRecord(authUser, existingLotRecord) : false;
        const isOwnDraft = existingLotRecord ? isEmployeeOwnDraftLot(authUser, existingLotRecord) : false;
        if (existingLotRecord && !isAssignedEmp && !isOwnDraft) {
          return json(event, 403, {
            error: 'Доступ ограничен: вы не назначены куратором этого объекта',
            code: 'NOT_ASSIGNED_TO_LOT',
          });
        }
        const touchesLegalAudit =
          itemToSave.isVerified === true ||
          itemToSave.approvalStatus === 'approved_for_packaging' ||
          itemToSave.approvalStatus === 'rejected' ||
          itemToSave.legalAuditAxes !== undefined ||
          itemToSave.legalRadarChecks !== undefined;
        const touchesPackaging =
          itemToSave.isPublished === true ||
          itemToSave.status === 'available' ||
          itemToSave.approvedPhotos !== undefined ||
          itemToSave.curatorApprovedImages !== undefined ||
          itemToSave.headline !== undefined;

        if (touchesLegalAudit && !hasEmployeeModuleAccess(authUser, 'legal_audit')) {
          return json(event, 403, {
            error: 'Доступ к модулю «Юридический аудит» не выдан вашему профилю',
            code: 'MODULE_ACCESS_DENIED',
          });
        }
        if (touchesPackaging && !hasEmployeeModuleAccess(authUser, 'packaging')) {
          return json(event, 403, {
            error: 'Доступ к модулю «Упаковка и публикация лотов» не выдан вашему профилю',
            code: 'MODULE_ACCESS_DENIED',
          });
        }
      }

      const wasAlreadyVerified = Boolean(existingLotRecord?.isVerified === true);
        const attemptsLegalVerificationOrStage2 =
          itemToSave.isVerified === true ||
          itemToSave.approvalStatus === 'approved_for_packaging' ||
          itemToSave.approvalStatus === 'approved' ||
          (itemToSave.currentStage !== undefined && Number(itemToSave.currentStage) >= 2) ||
          itemToSave.isPublished === true ||
          itemToSave.status === 'available';

        const hasAssignedCurator = Boolean(
          itemToSave.assignedEmployeeId ||
            itemToSave.assignedCuratorId ||
            existingLotRecord?.assignedEmployeeId ||
            existingLotRecord?.assignedCuratorId
        );

        // Stage 0 Mandatory Curator Assignment Gate
        if (isUpdate && !wasAlreadyVerified && !hasAssignedCurator && attemptsLegalVerificationOrStage2) {
          return json(event, 400, {
            error: 'Сначала назначьте персонального куратора (можно назначить себя) на этапе 0.',
            code: 'CURATOR_ASSIGNMENT_REQUIRED',
          });
        }

        // Strict Server-Side Legal Audit Score & Verification Gate (BUG-231)
        const touchesLegalScoreOrVerification =
          attemptsLegalVerificationOrStage2 ||
          payloadToSave.legalPassport?.antiBankruptcyIndex !== undefined;

        if (isUpdate && touchesLegalScoreOrVerification) {
          const lotCodeTarget = String(itemToSave.lotCode || itemToSave.id || docId).trim().toUpperCase();
          const allVaultDocs = ydb.isV2TablesEnabled()
            ? await Promise.all([
                ydb
                  .queryAllByIndex<any>({
                    tableName: 'documents_vault',
                    indexName: 'lotId-uploadedAt-index',
                    hashKey: 'lotId',
                    hashValue: lotCodeTarget,
                  })
                  .catch(() => []),
                itemToSave.id && String(itemToSave.id).toUpperCase() !== lotCodeTarget
                  ? ydb
                      .queryAllByIndex<any>({
                        tableName: 'documents_vault',
                        indexName: 'lotId-uploadedAt-index',
                        hashKey: 'lotId',
                        hashValue: String(itemToSave.id),
                      })
                      .catch(() => [])
                  : Promise.resolve([]),
              ]).then(([a, b]) => [...a, ...b])
            : await ydb.scanAll<any>('documents_vault', 500).catch(() => []);

          const approvedLotDocs = (allVaultDocs || []).filter((d: any) => {
            if (!d || d.status !== 'approved') return false;
            const dEnt = String(d.entityId || '').trim().toUpperCase();
            const dCode = String(d.lotCode || '').trim().toUpperCase();
            const dLotId = String(d.lotId || '').trim().toUpperCase();
            return (
              dEnt === lotCodeTarget ||
              dCode === lotCodeTarget ||
              dLotId === lotCodeTarget ||
              (itemToSave.id && dLotId === String(itemToSave.id).trim().toUpperCase())
            );
          });

          const { computedIndex, missingRecords, criticalRisks } = computeServerLegalAuditIndex({
            lot: itemToSave,
            approvedLotDocs,
          });

          // Never trust client-submitted antiBankruptcyIndex
          itemToSave.legalPassport = {
            ...(itemToSave.legalPassport || {}),
            antiBankruptcyIndex: computedIndex,
          };

          const transitionsToVerifiedOrPublish =
            !wasAlreadyVerified ||
            (!existingLotRecord?.isPublished && itemToSave.isPublished === true) ||
            (existingLotRecord?.status !== 'available' && itemToSave.status === 'available') ||
            (!existingLotRecord?.isVerified && itemToSave.isVerified === true);

          if (transitionsToVerifiedOrPublish && attemptsLegalVerificationOrStage2) {
            if (missingRecords.length > 0) {
              return json(event, 409, {
                error:
                  'Отсутствуют обязательные записи юридического аудита или одобренные документы в documents_vault.',
                code: 'LEGAL_AUDIT_RECORDS_MISSING',
                missingRequirements: missingRecords,
              });
            }

            if (criticalRisks.length > 0 || computedIndex < 85) {
              const blockers = [
                ...criticalRisks,
                ...(computedIndex < 85
                  ? [`Индекс антибанкротной чистоты (${computedIndex}%) ниже требуемого порога 85%`]
                  : []),
              ];
              return json(event, 400, {
                error: 'Правовой аудит не прошёл строгую проверку готовности. Устраните все риски перед выдачей штампа.',
                code: 'LEGAL_VERIFICATION_GATE_BLOCKED',
                missingRequirements: blockers,
              });
            }
          }
        }

        // Publishing or setting available strictly requires verified legal audit and complete packaging (P1-2)
        const isExistingClosedLot =
          existingLotRecord?.status === 'closed' ||
          existingLotRecord?.status === 'sold' ||
          Boolean(existingLotRecord?.closedAt);
        const nonPublishedIncomingStatuses = new Set([
          'closed',
          'sold',
          'rejected',
          'cancelled',
          'archived',
          'draft',
          'packaging',
        ]);
        const incomingSetsNonPublished =
          payloadToSave.isPublished === false ||
          (typeof payloadToSave.status === 'string' && nonPublishedIncomingStatuses.has(payloadToSave.status.trim()));
        const explicitlyTransitionsToPublished =
          (payloadToSave.isPublished === true && existingLotRecord?.isPublished !== true) ||
          (payloadToSave.status === 'available' && existingLotRecord?.status !== 'available') ||
          (payloadToSave.status === 'published' && existingLotRecord?.status !== 'published') ||
          (!isUpdate && (payloadToSave.isPublished === true || payloadToSave.status === 'available' || payloadToSave.status === 'published'));

        if (!isExistingClosedLot && !incomingSetsNonPublished && explicitlyTransitionsToPublished) {
          const isLegallyApproved =
            itemToSave.isVerified === true ||
            itemToSave.approvalStatus === 'approved_for_packaging' ||
            itemToSave.approvalStatus === 'approved';

          if (!isLegallyApproved) {
            return json(event, 400, {
              error: 'Правовой аудит не завершен. Публикация лота или переход к подбору покупателя запрещены до проверки юристом.',
              code: 'LEGAL_AUDIT_REQUIRED',
            });
          }

          const hasDeveloper = Boolean(itemToSave.developer && String(itemToSave.developer).trim());
          const hasComplex = Boolean(itemToSave.complexName && String(itemToSave.complexName).trim());
          const hasArea = Boolean(
            itemToSave.areaM2 ||
            itemToSave.area ||
            (itemToSave.specs && (itemToSave.specs.totalArea || itemToSave.specs.areaM2 || itemToSave.specs.area))
          );
          const hasPrice = Boolean(
            itemToSave.cashPaidBySeller ||
            itemToSave.sellerReturnRub ||
            itemToSave.price ||
            itemToSave.dduContractPrice ||
            itemToSave.todayDeveloperPrice
          );

          // Ghost Photos Publish Guard: verify S3 objects & purge dead/failed references
          const photoAudit = await inspectAndPurgeLotPhotosForPublish(itemToSave, cfg);
          if (photoAudit.brokenPhotos.length > 0 || photoAudit.failedRecordsCount > 0) {
            if (isUpdate && existingLotRecord?.id) {
              try {
                const purgedExisting: Record<string, any> = { ...existingLotRecord };
                for (const field of LOT_PHOTO_ARRAY_FIELDS) {
                  if (Array.isArray(itemToSave[field])) {
                    purgedExisting[field] = itemToSave[field];
                  }
                }
                if (typeof itemToSave.imageUrl === 'string') {
                  purgedExisting.imageUrl = itemToSave.imageUrl;
                }
                await ydb.putItem('lots', purgedExisting);
                memoryCache.invalidate('lots');
                appCache.invalidatePrefix('lots');
                appCache.invalidatePrefix('lot:');
              } catch {
                // non-fatal cleanup error
              }
            }
            return json(event, 400, {
              error: `Публикация заблокирована: обнаружены битые или незагруженные фото в S3 (${photoAudit.brokenPhotos.length + photoAudit.failedRecordsCount} шт.). Битые ссылки автоматически очищены.`,
              code: 'GHOST_PHOTOS_DETECTED',
              removedBrokenPhotos: photoAudit.brokenPhotos,
              remainingValidPhotosCount: photoAudit.validPhotos.length,
            });
          }

          const imageList = photoAudit.validPhotos;
          const hasImage = imageList.length > 0;
          if (hasImage) {
            if (!itemToSave.imageUrl || String(itemToSave.imageUrl).trim() === '') {
              itemToSave.imageUrl = imageList[0];
            }
            if (!Array.isArray(itemToSave.images) || itemToSave.images.length === 0) {
              itemToSave.images = imageList;
            }
            if (!Array.isArray(itemToSave.approvedGalleryImages) || itemToSave.approvedGalleryImages.length === 0) {
              itemToSave.approvedGalleryImages = imageList;
            }
          }

          const lotUrlCheck = validateAndSanitizeImageUrlsInPayload(itemToSave);
          if (!lotUrlCheck.valid) {
            return json(event, lotUrlCheck.statusCode || 400, {
              error: lotUrlCheck.error || 'Некорректный URL изображения лота',
              code: lotUrlCheck.code || 'INVALID_URL',
            });
          }
          if (lotUrlCheck.sanitizedPayload) {
            Object.assign(itemToSave, lotUrlCheck.sanitizedPayload);
          }

          const missingFields: string[] = [];
          if (!hasDeveloper) missingFields.push('Застройщик');
          if (!hasComplex) missingFields.push('ЖК');
          if (!hasArea) missingFields.push('Площадь');
          if (!hasPrice) missingFields.push('Цена');
          if (!hasImage) missingFields.push('Фотографии');

          if (missingFields.length > 0) {
            return json(event, 400, {
              error: `Упаковка лота не завершена (отсутствуют обязательные поля: ${missingFields.join(', ')})`,
              code: 'PACKAGING_INCOMPLETE',
              missingFields,
            });
          }

          // Force full publication state attributes
          itemToSave.status = 'available';
          itemToSave.isPublished = true;
          itemToSave.isApproved = true;
          itemToSave.currentStage = Math.max(Number(itemToSave.currentStage) || 3, 3);
          itemToSave.approvalStatus = 'approved';
          if (!itemToSave.publishedAt) {
            itemToSave.publishedAt = new Date().toISOString();
          }
          if (!itemToSave.dropConfig) {
            itemToSave.dropConfig = {
              mode: 'staged_drop',
              launchedAt: new Date().toISOString(),
              launchedBy: authUser?.name || 'Куратор DomExit',
              goldExclusiveHours: 0,
              goldExclusiveUntil: new Date().toISOString(),
              windowHours: 48,
              closesAt: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
              maxApplicationsCap: 5,
              currentValidApplications: 0,
              waveStatus: 'silver_wave',
              matchedGoldCount: 0,
              matchedSilverCount: 0,
              reDropCount: 1,
            };
          }
        }

        // Auto-match preliminary requests on lot creation if not explicitly passed
        if (!itemToSave.partnerRefCode) {
          try {
            const sellerPhoneDigits = (itemToSave.sellerPhone || itemToSave.phone || '').replace(/\D/g, '');
            if (sellerPhoneDigits.length >= 10) {
              const last10 = sellerPhoneDigits.slice(-10);
              const allPre = await ydb.scanAll<any>('partner_preliminary_requests');
              const nowMs = Date.now();
              const activeMatch = allPre.find((p: any) => {
                if (p.status === 'expired' || p.status === 'converted_to_lot') return false;
                if (new Date(p.expiresAt).getTime() < nowMs) return false;
                const preDigits = (p.clientPhone || '').replace(/\D/g, '');
                return preDigits.length >= 10 && preDigits.slice(-10) === last10;
              });

              if (activeMatch) {
                itemToSave.partnerId = activeMatch.partnerId;
                itemToSave.partnerRefCode = activeMatch.partnerRefCode;
                itemToSave.referredByPartnerCode = activeMatch.partnerRefCode;
                activeMatch.status = 'converted_to_lot';
                activeMatch.activatedLotCode = itemToSave.lotCode || itemToSave.id;
                activeMatch.activatedAt = new Date().toISOString();
                await ydb.putItem('partner_preliminary_requests', activeMatch);
              }
            }
          } catch (mErr) {
            console.warn('[data] Non-fatal preliminary request matching in lots:', mErr);
          }
        }

        if (method === 'POST') {
          for (const trustField of LOT_CREATE_STRIPPED_TRUST_FIELDS) {
            delete itemToSave[trustField];
          }
          if (authUser?.is_test === true) {
            itemToSave.is_test = true;
          }
        }

        if (collection === 'lots') {
        itemToSave = sanitizeLotPhotoFields(itemToSave);
      }

      await ydb.putItem(collection, itemToSave);
      if (collection === 'lots' || collection === 'deals' || collection === 'seller_requests') {
        invalidateEmployeeScopeCache();
      }

        const nextCurator = itemToSave.assignedCuratorId || itemToSave.assignedEmployeeId || itemToSave.curatorId;
        const prevCurator =
          existingLotRecord?.assignedCuratorId ||
          existingLotRecord?.assignedEmployeeId ||
          existingLotRecord?.curatorId;

        // Auto-sync status & curator with linked seller_requests
        try {
          const lotCode = itemToSave.lotCode || itemToSave.id;
          let linkedReq: any = itemToSave.sellerRequestId
            ? await ydb.getItem<any>('seller_requests', itemToSave.sellerRequestId).catch(() => null)
            : null;
          if (!linkedReq) {
            const sellerUid = itemToSave.sellerUserId || itemToSave.sellerId;
            const candidateReqs =
              ydb.isV2TablesEnabled() && sellerUid
                ? await ydb.queryAllByIndex<any>({ tableName: 'seller_requests', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: String(sellerUid) })
                : await ydb.scanAll<any>('seller_requests');
            linkedReq = (candidateReqs || []).find((r: any) =>
              (itemToSave.sellerRequestId && r.id === itemToSave.sellerRequestId) ||
              (r.lotCode && String(r.lotCode).trim().toUpperCase() === String(lotCode).trim().toUpperCase()) ||
              (r.lotId && (String(r.lotId).trim().toUpperCase() === String(itemToSave.id).trim().toUpperCase() || String(r.lotId).trim().toUpperCase() === String(lotCode).trim().toUpperCase()))
            );
          }

          if (linkedReq) {
            let reqChanged = false;
            if ((itemToSave.isPublished || itemToSave.status === 'available') && linkedReq.status !== 'published') {
              linkedReq.status = 'published';
              reqChanged = true;
            } else if (itemToSave.status === 'in_deal' && linkedReq.status !== 'in_deal') {
              linkedReq.status = 'in_deal';
              reqChanged = true;
            } else if ((itemToSave.status === 'closed' || itemToSave.status === 'completed' || Number(itemToSave.currentStage) === 5) && linkedReq.status !== 'closed') {
              linkedReq.status = 'closed';
              reqChanged = true;
            }
            if (isUpdate && nextCurator) {
              if (linkedReq.assignedCuratorId !== nextCurator) {
                linkedReq.assignedCuratorId = nextCurator;
                reqChanged = true;
              }
              if (linkedReq.assignedEmployeeId !== nextCurator) {
                linkedReq.assignedEmployeeId = nextCurator;
                reqChanged = true;
              }
              if (linkedReq.curatorId !== nextCurator) {
                linkedReq.curatorId = nextCurator;
                reqChanged = true;
              }
              const cName = itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName;
              if (cName && linkedReq.assignedCuratorName !== cName) {
                linkedReq.assignedCuratorName = cName;
                linkedReq.assignedEmployeeName = cName;
                reqChanged = true;
              }
              if (
                ['', 'new', 'pending_owner_review', 'pending_owner_approval', 'pending_curator_assignment', 'intake_moderation'].includes(
                  String(linkedReq.status || '').trim()
                )
              ) {
                linkedReq.status = 'approved_assigned';
                reqChanged = true;
              }
            }
            if (reqChanged) {
              linkedReq.updatedAt = new Date().toISOString();
              await ydb.putItem('seller_requests', linkedReq);
              memoryCache.invalidate('seller_requests');
              appCache.invalidatePrefix('seller_requests');
            }
          }
        } catch (srErr) {
          console.warn('[data] Non-fatal seller_requests sync in lots:', srErr);
        }

        // Auto-sync linked deal curator, stage & legal clearance flags (BUG-624)
        if (
          (isUpdate && nextCurator) ||
          itemToSave.isVerified === true ||
          itemToSave.isPublished === true ||
          itemToSave.status === 'available'
        ) {
          try {
            const lotCodeNorm = String(itemToSave.lotCode || itemToSave.id || docId).trim().toUpperCase();
            const dealCandidates = ydb.isV2TablesEnabled()
              ? await Promise.all([
                  ydb.getItem<any>('deals', `DEAL-${lotCodeNorm}`).catch(() => null),
                  ydb
                    .queryAllByIndex<any>({
                      tableName: 'deals',
                      indexName: 'lotId-createdAt-index',
                      hashKey: 'lotId',
                      hashValue: String(itemToSave.id || docId),
                      limit: 10,
                    })
                    .catch(() => []),
                ]).then(([direct, byIdx]) => [direct, ...byIdx].filter(Boolean))
              : await ydb.scanAll<any>('deals', 300).catch(() => []);

            const seenDealIds = new Set<string>();
            for (const d of dealCandidates || []) {
              if (!d || !d.id || seenDealIds.has(d.id)) continue;
              seenDealIds.add(d.id);
              const dCode = String(d.lotCode || '').trim().toUpperCase();
              const dLotId = String(d.lotId || '').trim();
              if (dCode !== lotCodeNorm && dLotId !== String(itemToSave.id || docId)) continue;
              if (d.status === 'closed' || d.status === 'cancelled' || d.stage === 'completed') continue;

              let dealChanged = false;
              if (isUpdate && nextCurator) {
                if (d.assignedCuratorId !== nextCurator) {
                  d.assignedCuratorId = nextCurator;
                  dealChanged = true;
                }
                if (d.assignedEmployeeId !== nextCurator) {
                  d.assignedEmployeeId = nextCurator;
                  dealChanged = true;
                }
                if (d.curatorId !== nextCurator) {
                  d.curatorId = nextCurator;
                  dealChanged = true;
                }
                const cName = itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName;
                if (cName && d.assignedCuratorName !== cName) {
                  d.assignedCuratorName = cName;
                  d.assignedEmployeeName = cName;
                  d.curatorName = cName;
                  dealChanged = true;
                }
              }
              if (itemToSave.isVerified === true && (!d.fsspClear || !d.efrsbClear)) {
                d.fsspClear = true;
                d.efrsbClear = true;
                dealChanged = true;
              }
              if (
                (itemToSave.isPublished === true || itemToSave.status === 'available') &&
                ['initial_audit', 'document_check', 'packaging'].includes(String(d.stage || 'initial_audit'))
              ) {
                d.stage = 'published_matching';
                dealChanged = true;
              }
              if (dealChanged) {
                d.updatedAt = new Date().toISOString();
                d.updatedDate = d.updatedAt.split('T')[0];
                await ydb.putItem('deals', d);
                memoryCache.invalidate('deals');
                appCache.invalidatePrefix('deals');
              }
            }
          } catch (dealSyncErr) {
            console.warn('[data] Non-fatal deal stage sync on lot update:', dealSyncErr);
          }
        }

        // Record immutable journal event for lots
        await recordJournalEvent({
          action: method === 'POST' ? 'CREATE' : 'UPDATE',
          collection: 'lots',
          recordId: docId,
          actor: { userId: authUser.id, role: authUser.role, email: authUser.email },
          payload: itemToSave,
        });

        const lotCodeVal = itemToSave.lotCode || existingLotRecord?.lotCode || docId;
        const isCuratorAssignedNow = Boolean(
          isUpdate && nextCurator && (nextCurator !== prevCurator || incomingCurator.hasCuratorField)
        );
        const isLegalApprovedNow = Boolean(isUpdate && itemToSave.isVerified === true && existingLotRecord?.isVerified !== true);
        const isLegalRejectedNow = Boolean(isUpdate && itemToSave.approvalStatus === 'rejected' && existingLotRecord?.approvalStatus !== 'rejected');
        const isPublishedNow = Boolean(isUpdate && itemToSave.isPublished === true && existingLotRecord?.isPublished !== true);

        const lotAuditAction =
          method === 'POST'
            ? 'lot_created'
            : isPublishedNow
            ? 'lot_published'
            : isLegalApprovedNow
            ? 'legal_approved'
            : isLegalRejectedNow
            ? 'legal_rejected'
            : isCuratorAssignedNow
            ? 'curator_assigned'
            : 'lot_updated';

        const lotAuditTitle =
          method === 'POST'
            ? `Создан объект #${lotCodeVal}`
            : isPublishedNow
            ? `Лот #${lotCodeVal} опубликован в открытом каталоге`
            : isLegalApprovedNow
            ? `Выдан правовой штамп по лоту #${lotCodeVal}`
            : isLegalRejectedNow
            ? `Лот #${lotCodeVal} отклонён по итогам проверки`
            : isCuratorAssignedNow
            ? `Куратор ${itemToSave.assignedCuratorName || itemToSave.assignedEmployeeName || nextCurator} закреплён за лотом #${lotCodeVal}`
            : `Обновлены данные лота #${lotCodeVal}`;

        await writeServerAuditLog({
          actionType: lotAuditAction,
          title: lotAuditTitle,
          description: `Статус: ${itemToSave.status || existingLotRecord?.status || 'draft'}, ЖК: ${itemToSave.complexName || existingLotRecord?.complexName || '—'}.`,
          authUser,
          entityType: 'lot',
          entityId: docId,
          lotCode: lotCodeVal,
          payload: {
            assignedCuratorId: nextCurator || null,
            curatorId: nextCurator || null,
            previousCuratorId: prevCurator || null,
            status: itemToSave.status || existingLotRecord?.status || 'draft',
            approvalStatus: itemToSave.approvalStatus || null,
          },
        });

        // Notify staff on newly submitted lot
        if (method === 'POST') {
          void telegramNotifier.notifyNewSellerSubmission(itemToSave);
        }

        memoryCache.invalidate('lots');
        appCache.invalidatePrefix('lots:');
        appCache.invalidatePrefix('lot:');

        return sendPostOrUpdateJson(200, { success: true, item: itemToSave });
      }

      if (collection === 'deals') {
        await normalizeCuratorAssignmentOnRecord(ydb, itemToSave);
      }
      if (method === 'POST' && authUser?.is_test === true) {
        itemToSave.is_test = true;
      }

      if (collection === 'lots') {
        itemToSave = sanitizeLotPhotoFields(itemToSave);
      }

      await ydb.putItem(collection, itemToSave);
      if (collection === 'lots' || collection === 'deals' || collection === 'seller_requests') {
        invalidateEmployeeScopeCache();
      }
      if (collection === 'market_settings') {
        memoryCache.invalidate('market_settings');
        appCache.invalidatePrefix('market_settings');
        await writeServerAuditLog({
          actionType: 'market_settings_updated',
          title: `Обновлены макроэкономические параметры (Ключевая ставка: ${itemToSave.cbrKeyRatePercent ?? '—'}%, Семейная: ${itemToSave.familyMortgageRatePercent ?? '—'}%)`,
          description: `Комиссия покупателя: ${itemToSave.buyerCommissionPercent ?? '—'}%, Штраф застройщика: ${itemToSave.developerPenaltyPercent ?? '—'}%.`,
          authUser,
          entityType: 'market_settings',
          entityId: docId,
        });
      }
      const successStatus = method === 'POST' && collection === 'partner_applications' ? 201 : 200;
      return sendPostOrUpdateJson(successStatus, { success: true, item: itemToSave });
    }

    return json(event, 404, { error: `Коллекция ${collection} не найдена` });
    } finally {
      if (method === 'POST' && idemLock.release && !idemReleased) {
        await idemLock.release();
      }
    }
  }

  // --- DELETE Document ---
  if (method === 'DELETE') {
    if (APPEND_ONLY_COLLECTIONS.has(collection)) {
      if (collection === 'user_consents') {
        return json(event, 405, {
          error: 'Удаление записей согласий пользователей запрещено (Append-Only, 152-ФЗ)',
          code: 'USER_CONSENTS_APPEND_ONLY',
        });
      }
      if (collection === 'pep_signatures') {
        return json(event, 403, {
          error: 'Удаление записей электронных подписей ПЭП строго запрещено (63-ФЗ)',
        });
      }
      return json(event, 403, {
        error: 'Удаление записей журнала аудита строго запрещено (Append-Only)',
      });
    }

    if (!id) return json(event, 400, { error: 'Не указан ID для удаления' });
    if (!authUser) return json(event, 401, { error: 'Требуется авторизация' });

    const isOwner = authUser.role === 'owner';
    const isStaff = isOwner || authUser.role === 'employee';

    if (collection === 'partners' || collection === 'partner_applications') {
      if (!isOwner) {
        return json(event, 403, {
          error: 'Удаление партнёров и заявок разрешено только владельцу платформы',
          code: 'OWNER_ONLY_WRITE',
        });
      }
    }

    // Settings, audit_logs, users, employees, and owner-only collections require owner for deletion
    if (
      OWNER_ONLY_COLLECTIONS.has(collection) ||
      OWNER_ONLY_WRITE_COLLECTIONS.has(collection) ||
      collection === 'employees' ||
      collection.includes('settings')
    ) {
      if (!isOwner) return json(event, 403, { error: 'Удаление разрешено только владельцу', code: 'OWNER_ONLY_WRITE' });
    } else if (!isStaff) {
      if (collection === 'lots' || collection === 'deals') {
        const existingToDelete = await ydb.getItem<any>(collection, id);
        if (!existingToDelete) {
          return json(event, 404, { error: 'Запись не найдена' });
        }
        const createdMs = Date.parse(String(existingToDelete.createdAt || ''));
        const ageMs = Number.isFinite(createdMs) ? Date.now() - createdMs : Infinity;
        const isFresh = ageMs >= 0 && ageMs < 10 * 60 * 1000;
        const isOwnSellerRecord =
          existingToDelete.ownerId === authUser.id ||
          existingToDelete.sellerUserId === authUser.id ||
          existingToDelete.sellerId === authUser.id;
        const isDraftLotRollback =
          collection === 'lots' &&
          ['draft', 'intake_moderation', 'pending_curator_assignment'].includes(String(existingToDelete.status || ''));
        const isDraftDealRollback =
          collection === 'deals' &&
          String(existingToDelete.stage || '') === 'initial_audit';

        if (!isFresh || !isOwnSellerRecord || (!isDraftLotRollback && !isDraftDealRollback)) {
          return json(event, 403, { error: 'Удаление разрешено только сотрудникам платформы' });
        }
      } else {
        return json(event, 403, { error: 'Удаление разрешено только сотрудникам платформы' });
      }
    }

    if (!isOwner && (collection === 'lots' || collection === 'deals' || collection === 'documents_vault')) {
      const existingToDelete = await ydb.getItem<any>(collection, id);
      const canDeleteOwnDraft = collection === 'lots' && isEmployeeOwnDraftLot(authUser, existingToDelete);
      if (existingToDelete && !isEmployeeAssignedToRecord(authUser, existingToDelete) && !canDeleteOwnDraft) {
        return json(event, 403, {
          error: 'У вас нет доступа к удалению чужого лота или сделки',
          code: 'NOT_ASSIGNED_TO_LOT',
        });
      }
    }

    let deletedPartnerRecord: any = null;
    if (collection === 'partners' || collection === 'partner_applications') {
      deletedPartnerRecord = await ydb.getItem<any>(collection, id);
    }

    let deletedLotRecord: any = null;
    if (collection === 'lots') {
      deletedLotRecord = await ydb.getItem<any>('lots', id).catch(() => null);
    }

    // BUG-1: Global is_test guard on ALL generic DELETE /api/data/:collection/:id
    const existingTargetForDelete =
      deletedLotRecord || deletedPartnerRecord || (await ydb.getItem<any>(collection, id).catch(() => null));
    if (!existingTargetForDelete) {
      return json(event, 404, { error: 'Запись не найдена' });
    }
    if (existingTargetForDelete.is_test !== true) {
      await writeServerAuditLog({
        actionType: 'test_data_deletion_rejected',
        userId: authUser.id,
        authUser,
        entityType: collection,
        entityId: id,
        title: `Отклонена попытка удаления реальной записи (${collection}: ${id})`,
        description: `Заблокирована попытка DELETE /api/data/${collection}/${id} для записи с is_test=${String(existingTargetForDelete.is_test ?? null)}.`,
        payload: {
          action: 'test_data_deletion_rejected',
          userId: authUser.id,
          targetId: id,
          collection,
          is_test: existingTargetForDelete.is_test ?? null,
        },
      });
      return json(event, 403, { error: 'Cannot delete real data', code: 'FORBIDDEN_REAL_DATA' });
    }

    if (collection === 'users' || collection === 'employees') {
      const existingTarget = await ydb.getItem<any>(collection, id).catch(() => null);
      const delGuard = await guardSelfDeletionOrOwnerLockout({
        action: 'DELETE',
        collection,
        targetId: id,
        authUser,
        existingTarget,
        ydb,
      });
      if (!delGuard.ok) {
        return json(event, delGuard.statusCode, {
          error: delGuard.error,
          code: delGuard.code,
        });
      }
    }

    await ydb.deleteItem(collection, id);
    if (collection === 'lots') {
      await cleanupOrphanChatsForLot(ydb, deletedLotRecord?.lotCode || id, id).catch(() => 0);
    }
    if (collection === 'users') {
      invalidateAuthUserCache(id);
    }

    // Cleanup sibling partner table & linked user partner flags when deleting a partner (BUG-331)
    if (collection === 'partners' || collection === 'partner_applications') {
      const siblingCollection = collection === 'partners' ? 'partner_applications' : 'partners';
      try {
        if (!deletedPartnerRecord) {
          deletedPartnerRecord = await ydb.getItem<any>(siblingCollection, id);
        }
        await ydb.deleteItem(siblingCollection, id);
      } catch {
        // non-fatal
      }

      try {
        const targetUid = deletedPartnerRecord?.uid || deletedPartnerRecord?.userId;
        const targetRef = deletedPartnerRecord?.referralCode;
        const usersList = await ydb.scanAll<any>('users', 500);
        const linkedUsers = (usersList || []).filter(
          (u: any) =>
            (targetUid && u.id === targetUid) ||
            (targetRef && u.partnerRefCode === targetRef)
        );
        for (const linkedUser of linkedUsers) {
          const nextRoles = Array.isArray(linkedUser.roles)
            ? linkedUser.roles.filter((r: string) => r !== 'partner')
            : [];
          const nextUser = {
            ...linkedUser,
            isPartnerApproved: false,
            partnerRefCode: undefined,
            roles: nextRoles.length > 0 ? nextRoles : ['buyer'],
            activeRole: linkedUser.activeRole === 'partner' ? 'buyer' : linkedUser.activeRole,
            role: linkedUser.role === 'partner' ? 'buyer' : linkedUser.role,
          };
          await ydb.putItem('users', nextUser);
          invalidateAuthUserCache(linkedUser.id);
        }
        memoryCache.invalidate('users');
        appCache.invalidatePrefix('users');
      } catch {
        // non-fatal
      }

      memoryCache.invalidate(siblingCollection);
      appCache.invalidatePrefix(siblingCollection);
    }

    // Invalidate cache
    memoryCache.invalidate(collection);
    appCache.invalidatePrefix(collection);
    if (collection === 'lots') {
      appCache.invalidatePrefix('lot:');
    }

    // Record immutable journal event for deletes on sensitive collections
    await recordJournalEvent({
      action: 'DELETE',
      collection,
      recordId: id,
      actor: { userId: authUser.id, role: authUser.role, email: authUser.email },
    });

    // Audit log
    try {
      await ydb.putItem('audit_logs', {
        id: `aud-${crypto.randomUUID()}`,
        action: 'DELETE_ITEM',
        performedBy: authUser.id,
        userEmail: authUser.email,
        targetCollection: collection,
        targetId: id,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // ignore
    }

    return json(event, 200, { success: true, id, collection });
  }

  return json(event, 405, { error: `Метод ${method} не поддерживается` });
}
