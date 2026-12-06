import { UserProfile } from '../types.js';
import { deleteS3Object, deleteS3ObjectsByPrefix } from './s3Client.js';
import { writeServerAuditLog } from './auditLogger.js';
import { memoryCache } from './memoryCache.js';
import { appCache } from './cache.js';
import { invalidateAuthUserCache } from './cryptoAuth.js';
import { logger } from './logger.js';

export const TEST_TAGGED_TABLES = new Set([
  'users',
  'lots',
  'deals',
  'deal_messages',
  'curator_messages',
  'ai_ocr_jobs',
]);

const QA_KEYWORD_REGEX = /(?:^|[^a-zа-яё0-9])qa(?:$|[^a-zа-яё0-9])|\+qa|qastaff/i;

function containsTestKeyword(val: unknown): boolean {
  if (typeof val !== 'string' || !val) return false;
  const lower = val.toLowerCase();
  return lower.includes('test') || lower.includes('тест') || QA_KEYWORD_REGEX.test(val);
}

/**
 * Computes whether a record is test data (`is_test = true`).
 * Auto-sets `is_test = true` if explicitly flagged or if email/name/title contains "TEST" (case-insensitive).
 */
export function computeIsTestFlag(tableName: string, item: Record<string, any>): boolean {
  if (!item || typeof item !== 'object') return false;
  if (item.is_test === true || item.isTest === true) return true;

  const base = tableName.endsWith('_v2') ? tableName.slice(0, -3) : tableName;
  if (base === 'users') {
    return (
      containsTestKeyword(item.email) ||
      containsTestKeyword(item.name) ||
      containsTestKeyword(item.fullName) ||
      containsTestKeyword(item.login)
    );
  }
  if (base === 'lots') {
    return (
      containsTestKeyword(item.complexName) ||
      containsTestKeyword(item.lotTitle) ||
      containsTestKeyword(item.title) ||
      containsTestKeyword(item.sellerName) ||
      containsTestKeyword(item.sellerEmail) ||
      containsTestKeyword(item.lotCode)
    );
  }
  if (base === 'deals') {
    return (
      containsTestKeyword(item.lotTitle) ||
      containsTestKeyword(item.complexName) ||
      containsTestKeyword(item.sellerName) ||
      containsTestKeyword(item.buyerName) ||
      containsTestKeyword(item.sellerEmail) ||
      containsTestKeyword(item.buyerEmail) ||
      containsTestKeyword(item.lotCode)
    );
  }
  if (base === 'deal_messages' || base === 'curator_messages') {
    return (
      containsTestKeyword(item.senderName) ||
      containsTestKeyword(item.senderEmail) ||
      containsTestKeyword(item.userName) ||
      containsTestKeyword(item.userEmail) ||
      containsTestKeyword(item.lotCode)
    );
  }
  if (base === 'ai_ocr_jobs') {
    return (
      containsTestKeyword(item.lotCode) ||
      containsTestKeyword(item.requestedBy) ||
      containsTestKeyword(item.objectKey)
    );
  }
  return false;
}

/**
 * Pure helper invoked in YdbClient.putItem to stamp `is_test: boolean` on tagged collections.
 */
export function applyIsTestFlag(tableName: string, item: Record<string, any>): Record<string, any> {
  const base = tableName.endsWith('_v2') ? tableName.slice(0, -3) : tableName;
  if (!TEST_TAGGED_TABLES.has(base)) {
    return item;
  }
  return {
    ...item,
    is_test: computeIsTestFlag(base, item),
  };
}

export interface TestS3FileItem {
  id: string;
  bucket: string;
  key: string;
  fileName: string;
  linkedType: 'documents_vault' | 'ai_ocr_jobs' | 'lot_photo';
  linkedId: string;
  lotCode?: string;
  is_test: true;
  createdAt?: string;
}

export interface TestDataInventory {
  accounts: any[];
  lots: any[];
  deals: any[];
  orphanChats: any[];
  failedJobs: any[];
  s3Files: TestS3FileItem[];
  counts: {
    accounts: number;
    lots: number;
    deals: number;
    orphanChats: number;
    failedJobs: number;
    s3Files: number;
    total: number;
  };
}

function normalizeS3KeyFromUrl(rawUrl: string, endpoint: string, bucket: string): string | null {
  const val = String(rawUrl || '').trim();
  if (!val) return null;
  const cleanEndpoint = String(endpoint || '').replace(/\/+$/, '');
  const prefix = `${cleanEndpoint}/${bucket}/`;
  if (val.startsWith(prefix)) {
    return val.slice(prefix.length);
  }
  if (/^(photos|documents|_ai_ocr|drafts)\//i.test(val)) {
    return val;
  }
  return null;
}

/**
 * Lists all `is_test === true` records across Accounts, Lots, Deals, Orphan Chats, OCR Jobs, and S3 Files.
 */
export async function listTestDataInventory(ydb: any, cfg: any): Promise<TestDataInventory> {
  const [users, lots, deals, dealMsgs, curatorMsgs, ocrJobs, vaultDocs] = await Promise.all([
    ydb.scanAll('users', 1000).catch(() => []),
    ydb.scanAll('lots', 1000).catch(() => []),
    ydb.scanAll('deals', 1000).catch(() => []),
    ydb.scanAll('deal_messages', 1000).catch(() => []),
    ydb.scanAll('curator_messages', 1000).catch(() => []),
    ydb.scanAll('ai_ocr_jobs', 1000).catch(() => []),
    ydb.scanAll('documents_vault', 1000).catch(() => []),
  ]);

  const existingLotKeys = new Set<string>();
  const testLotCodes = new Set<string>();
  const testLots: any[] = [];
  for (const l of lots || []) {
    if (!l) continue;
    const lc = String(l.lotCode || '').trim().toUpperCase();
    const lid = String(l.id || '').trim().toUpperCase();
    if (lc) existingLotKeys.add(lc);
    if (lid) existingLotKeys.add(lid);
    if (l.is_test === true) {
      testLots.push(l);
      if (lc) testLotCodes.add(lc);
      if (lid) testLotCodes.add(lid);
    }
  }

  const existingDealIds = new Set<string>();
  const testDeals: any[] = [];
  for (const d of deals || []) {
    if (!d) continue;
    const did = String(d.dealId || d.id || '').trim().toUpperCase();
    const id = String(d.id || '').trim().toUpperCase();
    if (did) existingDealIds.add(did);
    if (id) existingDealIds.add(id);
    if (d.is_test === true) {
      testDeals.push(d);
    }
  }

  const testUserIds = new Set<string>();
  const testAccounts: any[] = [];
  for (const u of users || []) {
    if (!u || u.is_test !== true || u.role === 'owner') continue;
    testUserIds.add(String(u.id));
    const safeUser = { ...u };
    delete safeUser.passwordHash;
    delete safeUser.emailVerificationTokenHash;
    testAccounts.push(safeUser);
  }

  const orphanChats: any[] = [];
  for (const [sourceTable, rows] of [
    ['deal_messages', dealMsgs || []],
    ['curator_messages', curatorMsgs || []],
  ] as const) {
    for (const m of rows) {
      if (!m || m.is_test !== true) continue;
      const lc = String(m.lotCode || m.lotId || '').trim().toUpperCase();
      const did = String(m.dealId || '').trim().toUpperCase();
      const hasLot = Boolean(lc && existingLotKeys.has(lc));
      const hasDeal = Boolean(did && (existingDealIds.has(did) || existingLotKeys.has(did)));
      orphanChats.push({
        ...m,
        sourceTable,
        isOrphan: !hasLot && !hasDeal,
      });
    }
  }

  const nowMs = Date.now();
  const failedJobs = (ocrJobs || [])
    .filter((j: any) => j && j.is_test === true)
    .map((j: any) => {
      const ts = new Date(j.updatedAt || j.createdAt || 0).getTime();
      const ageDays = Number.isFinite(ts) && ts > 0 ? Math.floor((nowMs - ts) / 86400000) : 0;
      return { ...j, ageDays };
    });

  const s3Files: TestS3FileItem[] = [];
  const seenS3Ids = new Set<string>();

  for (const doc of vaultDocs || []) {
    if (!doc || !doc.id) continue;
    const key = String(doc.objectKey || doc.s3Key || '').trim();
    if (!key) continue;
    const docLot = String(doc.lotCode || doc.lotId || doc.entityId || '').trim().toUpperCase();
    const isTestDoc =
      doc.is_test === true ||
      (doc.is_test !== false &&
        ((docLot && testLotCodes.has(docLot)) ||
          (doc.ownerId && testUserIds.has(String(doc.ownerId))) ||
          (doc.uploadedByUid && testUserIds.has(String(doc.uploadedByUid)))));
    if (!isTestDoc) continue;
    const fileId = `doc:${doc.id}`;
    if (seenS3Ids.has(fileId)) continue;
    seenS3Ids.add(fileId);
    s3Files.push({
      id: fileId,
      bucket: doc.bucket || cfg.S3_PRIVATE_BUCKET,
      key,
      fileName: doc.fileName || doc.name || key.split('/').pop() || key,
      linkedType: 'documents_vault',
      linkedId: String(doc.id),
      lotCode: docLot || undefined,
      is_test: true,
      createdAt: doc.uploadedAt || doc.createdAt,
    });
  }

  for (const job of ocrJobs || []) {
    if (!job || job.is_test !== true || !job.rawTextS3Key) continue;
    const fileId = `ocr:${job.id}`;
    if (seenS3Ids.has(fileId)) continue;
    seenS3Ids.add(fileId);
    s3Files.push({
      id: fileId,
      bucket: cfg.S3_PRIVATE_BUCKET,
      key: String(job.rawTextS3Key),
      fileName: String(job.rawTextS3Key).split('/').pop() || `${job.id}.json`,
      linkedType: 'ai_ocr_jobs',
      linkedId: String(job.id),
      lotCode: job.lotCode,
      is_test: true,
      createdAt: job.createdAt,
    });
  }

  for (const lot of testLots) {
    const rawPhotos = Array.from(
      new Set([
        ...(Array.isArray(lot.photos) ? lot.photos : []),
        ...(Array.isArray(lot.images) ? lot.images : []),
        ...(Array.isArray(lot.galleryImages) ? lot.galleryImages : []),
        ...(Array.isArray(lot.sellerUploadedPhotos) ? lot.sellerUploadedPhotos : []),
        ...(Array.isArray(lot.curatorApprovedImages) ? lot.curatorApprovedImages : []),
        ...(lot.imageUrl ? [lot.imageUrl] : []),
      ])
    );
    rawPhotos.forEach((rawUrl, idx) => {
      const key = normalizeS3KeyFromUrl(String(rawUrl), cfg.S3_ENDPOINT, cfg.S3_PUBLIC_BUCKET);
      if (!key) return;
      const fileId = `photo:${lot.id}:${idx}`;
      if (seenS3Ids.has(fileId)) return;
      seenS3Ids.add(fileId);
      s3Files.push({
        id: fileId,
        bucket: cfg.S3_PUBLIC_BUCKET,
        key,
        fileName: key.split('/').pop() || key,
        linkedType: 'lot_photo',
        linkedId: String(lot.id),
        lotCode: lot.lotCode || lot.id,
        is_test: true,
        createdAt: lot.createdAt,
      });
    });
  }

  const counts = {
    accounts: testAccounts.length,
    lots: testLots.length,
    deals: testDeals.length,
    orphanChats: orphanChats.length,
    failedJobs: failedJobs.length,
    s3Files: s3Files.length,
    total:
      testAccounts.length +
      testLots.length +
      testDeals.length +
      orphanChats.length +
      failedJobs.length +
      s3Files.length,
  };

  return {
    accounts: testAccounts,
    lots: testLots,
    deals: testDeals,
    orphanChats,
    failedJobs,
    s3Files,
    counts,
  };
}

function normalizeTestDataType(rawType: string): string {
  const t = String(rawType || '').trim().toLowerCase();
  if (t === 'accounts' || t === 'account' || t === 'users' || t === 'user') return 'account';
  if (t === 'lots' || t === 'lot') return 'lot';
  if (t === 'deals' || t === 'deal') return 'deal';
  if (t === 'orphan_chats' || t === 'orphan_chat' || t === 'chats' || t === 'chat') return 'chat';
  if (t === 'failed_jobs' || t === 'failed_job' || t === 'ocr_jobs' || t === 'ocr_job') return 'ocr_job';
  if (t === 's3_files' || t === 's3_file') return 's3_file';
  return t;
}

/**
 * Deletes a single `is_test === true` record with full DB + S3 cascade and audit logging.
 * Strictly rejects any record where `is_test` is false or missing.
 */
export async function deleteTestDataRecord(params: {
  type: string;
  id: string;
  authUser: UserProfile;
  ydb: any;
  cfg: any;
}): Promise<{
  ok: true;
  type: string;
  id: string;
  deletedDbCount: number;
  deletedS3Count: number;
  lotFilesDeleted: number;
  dealFilesDeleted: number;
}> {
  const { id, authUser, ydb, cfg } = params;
  const normalizedType = normalizeTestDataType(params.type);
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    const err = new Error('Не указан идентификатор записи');
    (err as any).statusCode = 400;
    throw err;
  }

  let record: any = null;
  let chatSourceTable: 'deal_messages' | 'curator_messages' | null = null;
  let s3Resolved: { bucket: string; key: string; linkedType: 'doc' | 'ocr' | 'photo'; backing: any; photoIdx?: number } | null = null;

  if (normalizedType === 'account') {
    record = await ydb.getItem('users', cleanId);
  } else if (normalizedType === 'lot') {
    record = await ydb.getItem('lots', cleanId);
  } else if (normalizedType === 'deal') {
    record = await ydb.getItem('deals', cleanId);
  } else if (normalizedType === 'chat') {
    record = await ydb.getItem('deal_messages', cleanId);
    if (record) {
      chatSourceTable = 'deal_messages';
    } else {
      record = await ydb.getItem('curator_messages', cleanId);
      if (record) chatSourceTable = 'curator_messages';
    }
  } else if (normalizedType === 'ocr_job') {
    record = await ydb.getItem('ai_ocr_jobs', cleanId);
  } else if (normalizedType === 's3_file') {
    if (cleanId.startsWith('doc:')) {
      const docId = cleanId.slice(4);
      const doc = await ydb.getItem('documents_vault', docId);
      if (doc) {
        const docLotCode = String(doc.lotCode || doc.lotId || doc.entityId || '').trim();
        const linkedLot = docLotCode ? await ydb.getItem('lots', docLotCode).catch(() => null) : null;
        const linkedOwner = doc.ownerId ? await ydb.getItem('users', doc.ownerId).catch(() => null) : null;
        const isTestLinked = Boolean(
          doc.is_test === true ||
            (doc.is_test !== false && (linkedLot?.is_test === true || linkedOwner?.is_test === true))
        );
        record = { ...doc, is_test: isTestLinked };
        s3Resolved = {
          bucket: doc.bucket || cfg.S3_PRIVATE_BUCKET,
          key: String(doc.objectKey || doc.s3Key || ''),
          linkedType: 'doc',
          backing: doc,
        };
      }
    } else if (cleanId.startsWith('ocr:')) {
      const jobId = cleanId.slice(4);
      const job = await ydb.getItem('ai_ocr_jobs', jobId);
      if (job) {
        record = job;
        s3Resolved = {
          bucket: cfg.S3_PRIVATE_BUCKET,
          key: String(job.rawTextS3Key || ''),
          linkedType: 'ocr',
          backing: job,
        };
      }
    } else if (cleanId.startsWith('photo:')) {
      const rest = cleanId.slice(6);
      const lastColon = rest.lastIndexOf(':');
      const lotId = lastColon > 0 ? rest.slice(0, lastColon) : rest;
      const photoIdx = lastColon > 0 ? Number(rest.slice(lastColon + 1)) : -1;
      const lot = await ydb.getItem('lots', lotId);
      if (lot) {
        const rawPhotos = Array.from(
          new Set([
            ...(Array.isArray(lot.photos) ? lot.photos : []),
            ...(Array.isArray(lot.images) ? lot.images : []),
            ...(Array.isArray(lot.sellerUploadedPhotos) ? lot.sellerUploadedPhotos : []),
            ...(Array.isArray(lot.curatorApprovedImages) ? lot.curatorApprovedImages : []),
            ...(lot.imageUrl ? [lot.imageUrl] : []),
          ])
        );
        const targetUrl = photoIdx >= 0 ? rawPhotos[photoIdx] : undefined;
        const key = targetUrl ? normalizeS3KeyFromUrl(String(targetUrl), cfg.S3_ENDPOINT, cfg.S3_PUBLIC_BUCKET) : null;
        if (key) {
          record = lot;
          s3Resolved = {
            bucket: cfg.S3_PUBLIC_BUCKET,
            key,
            linkedType: 'photo',
            backing: lot,
            photoIdx,
          };
        }
      }
    }
  } else {
    const err = new Error(`Неизвестный тип тестовых данных: ${params.type}`);
    (err as any).statusCode = 400;
    throw err;
  }

  if (!record) {
    const err = new Error(`Запись ${normalizedType}:${cleanId} не найдена`);
    (err as any).statusCode = 404;
    throw err;
  }

  // HARDCODED REGRESSION GUARD: Never delete real production/user data
  if (record.is_test !== true || (normalizedType === 'account' && record.role === 'owner')) {
    await writeServerAuditLog({
      actionType: 'test_data_deletion_rejected',
      userId: authUser.id,
      authUser,
      entityType: normalizedType,
      entityId: cleanId,
      title: `Отклонена попытка удаления реальных данных (${normalizedType}: ${cleanId})`,
      description: `Попытка удаления записи без флага is_test=true (is_test=${String(record.is_test ?? null)}) пользователем ${authUser.email} заблокирована (403 Forbidden).`,
      payload: {
        action: 'test_data_deletion_rejected',
        userId: authUser.id,
        targetId: cleanId,
        targetType: normalizedType,
        is_test: record.is_test ?? null,
        role: record.role ?? null,
        rejectedAt: new Date().toISOString(),
      },
    });
    const err = new Error('Cannot delete real data');
    (err as any).statusCode = 403;
    (err as any).code = 'FORBIDDEN_REAL_DATA';
    throw err;
  }

  let deletedDbCount = 0;
  let deletedS3Count = 0;
  let lotFilesDeleted = 0;
  let dealFilesDeleted = 0;

  const safeDeleteDb = async (table: string, itemId: string) => {
    if (!itemId) return;
    await ydb.deleteItem(table, itemId).catch(() => {});
    deletedDbCount++;
  };

  const safeDeleteS3Key = async (bucket: string, key?: string, category: 'lot' | 'deal' = 'lot') => {
    const cleanKey = String(key || '').trim();
    if (!bucket || !cleanKey) return;
    try {
      await deleteS3Object(bucket, cleanKey);
      deletedS3Count++;
      if (category === 'deal') dealFilesDeleted++;
      else lotFilesDeleted++;
    } catch {
      // non-fatal if object already absent
    }
  };

  const safeDeleteS3Prefix = async (bucket: string, prefix: string, category: 'lot' | 'deal' = 'lot') => {
    if (!bucket || !prefix) return;
    const count = await deleteS3ObjectsByPrefix(bucket, prefix).catch(() => 0);
    if (count > 0) {
      deletedS3Count += count;
      if (category === 'deal') dealFilesDeleted += count;
      else lotFilesDeleted += count;
    }
  };

  const cascadeDeleteDealByRecord = async (deal: any) => {
    const dealRowId = String(deal?.id || '').trim();
    const dealIdUpper = String(deal?.dealId || deal?.id || '').trim().toUpperCase();
    if (!dealRowId && !dealIdUpper) return;
    if (dealRowId) await safeDeleteDb('deals', dealRowId);

    const [dealMsgs, curatorMsgs, pepSigs, vaultDocs, ocrJobs, legalAnalyses] = await Promise.all([
      ydb.scanAll('deal_messages', 1000).catch(() => []),
      ydb.scanAll('curator_messages', 1000).catch(() => []),
      ydb.scanAll('pep_signatures', 1000).catch(() => []),
      ydb.scanAll('documents_vault', 1000).catch(() => []),
      ydb.scanAll('ai_ocr_jobs', 1000).catch(() => []),
      ydb.scanAll('ai_legal_analyses', 1000).catch(() => []),
    ]);

    const matchesDeal = (r: any) => {
      if (!r || !dealIdUpper) return false;
      const rDeal = String(r.dealId || '').trim().toUpperCase();
      const rEntity = String(r.entityId || '').trim().toUpperCase();
      return (
        rDeal === dealIdUpper ||
        (r.entityType === 'deal' && rEntity === dealIdUpper) ||
        rEntity === dealIdUpper
      );
    };

    for (const dm of (dealMsgs || []).filter(matchesDeal)) await safeDeleteDb('deal_messages', dm.id);
    for (const cm of (curatorMsgs || []).filter(matchesDeal)) await safeDeleteDb('curator_messages', cm.id);
    for (const ps of (pepSigs || []).filter(matchesDeal)) await safeDeleteDb('pep_signatures', ps.id);

    const deletedDocIds = new Set<string>();
    for (const doc of (vaultDocs || []).filter(matchesDeal)) {
      if (doc.id) deletedDocIds.add(String(doc.id));
      await safeDeleteS3Key(doc.bucket || cfg.S3_PRIVATE_BUCKET, doc.objectKey || doc.s3Key, 'deal');
      await safeDeleteDb('documents_vault', doc.id);
    }

    const deletedOcrJobIds = new Set<string>();
    for (const job of ocrJobs || []) {
      if (!job?.id) continue;
      if (matchesDeal(job) || (job.documentId && deletedDocIds.has(String(job.documentId)))) {
        deletedOcrJobIds.add(String(job.id));
        await safeDeleteS3Key(cfg.S3_PRIVATE_BUCKET, job.rawTextS3Key, 'deal');
        await safeDeleteDb('ai_ocr_jobs', job.id);
      }
    }

    for (const an of legalAnalyses || []) {
      if (!an?.id) continue;
      if (matchesDeal(an) || (an.ocrJobId && deletedOcrJobIds.has(String(an.ocrJobId)))) {
        await safeDeleteDb('ai_legal_analyses', an.id);
      }
    }

    const dealLotCode = String(deal?.lotCode || deal?.lotId || '').trim().toUpperCase();
    const dealLotCodeRaw = String(deal?.lotCode || deal?.lotId || '').trim();
    const dealPrefixIds = new Set<string>();
    if (dealIdUpper) dealPrefixIds.add(dealIdUpper);
    if (deal?.id) dealPrefixIds.add(String(deal.id).trim());
    if (deal?.dealId) dealPrefixIds.add(String(deal.dealId).trim());
    if (dealLotCode) dealPrefixIds.add(`DEAL-${dealLotCode}`);
    if (dealLotCodeRaw) dealPrefixIds.add(`DEAL-${dealLotCodeRaw}`);
    for (const dId of dealPrefixIds) {
      await safeDeleteS3Prefix(cfg.S3_PRIVATE_BUCKET, `documents/${dId}/`, 'deal');
    }
    if (dealLotCode) {
      const linkedLot = await ydb.getItem('lots', dealLotCode).catch(() => null);
      if (!linkedLot || linkedLot.is_test === true) {
        await safeDeleteS3Prefix(cfg.S3_PRIVATE_BUCKET, `documents/${dealLotCode}/`, 'lot');
      }
    }
  };

  const cascadeDeleteLotByRecord = async (lot: any) => {
    const lotId = String(lot.id || '');
    const lotCode = String(lot.lotCode || lot.id || '').trim().toUpperCase();
    await safeDeleteDb('lots', lotId);

    const [deals, sellerReqs, buyerApps, dealMsgs, curatorMsgs, pepSigs, vaultDocs, ocrJobs, legalAnalyses, packagingResults] =
      await Promise.all([
        ydb.scanAll('deals', 1000).catch(() => []),
        ydb.scanAll('seller_requests', 1000).catch(() => []),
        ydb.scanAll('buyer_applications', 1000).catch(() => []),
        ydb.scanAll('deal_messages', 1000).catch(() => []),
        ydb.scanAll('curator_messages', 1000).catch(() => []),
        ydb.scanAll('pep_signatures', 1000).catch(() => []),
        ydb.scanAll('documents_vault', 1000).catch(() => []),
        ydb.scanAll('ai_ocr_jobs', 1000).catch(() => []),
        ydb.scanAll('ai_legal_analyses', 1000).catch(() => []),
        ydb.scanAll('ai_packaging_results', 1000).catch(() => []),
      ]);

    const matchesLot = (item: any) => {
      const lc = String(item?.lotCode || '').trim().toUpperCase();
      const lid = String(item?.lotId || '').trim().toUpperCase();
      const eid = String(item?.entityId || '').trim().toUpperCase();
      return (
        (lotCode && (lc === lotCode || lid === lotCode || eid === lotCode)) ||
        (lotId && (lid === lotId.toUpperCase() || eid === lotId.toUpperCase()))
      );
    };

    const matchedDeals = (deals || []).filter(matchesLot);
    const matchedDealIds = new Set<string>();
    for (const d of matchedDeals) {
      const dId = String(d.id || '').trim().toUpperCase();
      const dDealId = String(d.dealId || '').trim().toUpperCase();
      if (dId) matchedDealIds.add(dId);
      if (dDealId) matchedDealIds.add(dDealId);
      await safeDeleteDb('deals', d.id);
    }

    const matchesLotOrDeal = (item: any) => {
      if (matchesLot(item)) return true;
      const did = String(item?.dealId || '').trim().toUpperCase();
      const eid = String(item?.entityId || '').trim().toUpperCase();
      return (did && matchedDealIds.has(did)) || (eid && matchedDealIds.has(eid));
    };

    for (const sr of (sellerReqs || []).filter(matchesLot)) await safeDeleteDb('seller_requests', sr.id);
    for (const ba of (buyerApps || []).filter(matchesLot)) await safeDeleteDb('buyer_applications', ba.id);
    for (const dm of (dealMsgs || []).filter(matchesLotOrDeal)) await safeDeleteDb('deal_messages', dm.id);
    for (const cm of (curatorMsgs || []).filter(matchesLotOrDeal)) await safeDeleteDb('curator_messages', cm.id);
    for (const ps of (pepSigs || []).filter(matchesLotOrDeal)) await safeDeleteDb('pep_signatures', ps.id);

    const deletedDocIds = new Set<string>();
    for (const doc of (vaultDocs || []).filter(matchesLotOrDeal)) {
      if (doc.id) deletedDocIds.add(String(doc.id));
      const docKey = String(doc.objectKey || doc.s3Key || '').trim();
      const docDid = String(doc.dealId || '').trim().toUpperCase();
      const docEid = String(doc.entityId || '').trim().toUpperCase();
      const isDealDoc =
        doc.entityType === 'deal' ||
        (docDid && matchedDealIds.has(docDid)) ||
        (docEid && matchedDealIds.has(docEid)) ||
        docKey.toUpperCase().startsWith('DOCUMENTS/DEAL-');
      await safeDeleteS3Key(doc.bucket || cfg.S3_PRIVATE_BUCKET, docKey, isDealDoc ? 'deal' : 'lot');
      await safeDeleteDb('documents_vault', doc.id);
    }

    const deletedOcrJobIds = new Set<string>();
    for (const job of ocrJobs || []) {
      if (!job?.id) continue;
      if (matchesLotOrDeal(job) || (job.documentId && deletedDocIds.has(String(job.documentId)))) {
        deletedOcrJobIds.add(String(job.id));
        await safeDeleteS3Key(cfg.S3_PRIVATE_BUCKET, job.rawTextS3Key, 'lot');
        await safeDeleteDb('ai_ocr_jobs', job.id);
      }
    }

    for (const an of legalAnalyses || []) {
      if (!an?.id) continue;
      if (matchesLotOrDeal(an) || (an.ocrJobId && deletedOcrJobIds.has(String(an.ocrJobId)))) {
        await safeDeleteDb('ai_legal_analyses', an.id);
      }
    }
    for (const pkg of (packagingResults || []).filter(matchesLot)) {
      await safeDeleteDb('ai_packaging_results', pkg.id);
    }

    const rawPhotos = Array.from(
      new Set([
        ...(Array.isArray(lot.photos) ? lot.photos : []),
        ...(Array.isArray(lot.images) ? lot.images : []),
        ...(Array.isArray(lot.galleryImages) ? lot.galleryImages : []),
        ...(Array.isArray(lot.sellerUploadedPhotos) ? lot.sellerUploadedPhotos : []),
        ...(Array.isArray(lot.curatorApprovedImages) ? lot.curatorApprovedImages : []),
        ...(lot.imageUrl ? [lot.imageUrl] : []),
      ])
    );
    for (const rawUrl of rawPhotos) {
      const key = normalizeS3KeyFromUrl(String(rawUrl), cfg.S3_ENDPOINT, cfg.S3_PUBLIC_BUCKET);
      if (key) await safeDeleteS3Key(cfg.S3_PUBLIC_BUCKET, key, 'lot');
    }

    const lotKeys = Array.from(new Set([lotCode, lotId, lotId.toUpperCase()].filter(Boolean)));
    const dealPrefixIds = new Set<string>(matchedDealIds);
    for (const k of lotKeys) {
      dealPrefixIds.add(`DEAL-${k}`);
      dealPrefixIds.add(`DEAL-${k.toUpperCase()}`);
      await safeDeleteS3Prefix(cfg.S3_PUBLIC_BUCKET, `photos/${k}/`, 'lot');
      await safeDeleteS3Prefix(cfg.S3_PRIVATE_BUCKET, `documents/${k}/`, 'lot');
      await safeDeleteS3Prefix(cfg.S3_PRIVATE_BUCKET, `_ai_ocr/${k}/`, 'lot');
    }
    for (const dealId of dealPrefixIds) {
      await safeDeleteS3Prefix(cfg.S3_PRIVATE_BUCKET, `documents/${dealId}/`, 'deal');
    }
  };

  if (normalizedType === 'account') {
    await safeDeleteDb('users', cleanId);
    invalidateAuthUserCache(cleanId);

    const binding = await ydb.getItem('telegram_bindings', `user:${cleanId}`).catch(() => null);
    if (binding) {
      if (binding.chatId) await safeDeleteDb('telegram_bindings', `chat:${binding.chatId}`);
      await safeDeleteDb('telegram_bindings', `user:${cleanId}`);
    }
    await ydb.deleteItem('buy_boxes', `bb:${cleanId}`).catch(() => {});

    const [lots, deals, buyerApps, sellerReqs, dealMsgs, curatorMsgs, vaultDocs, ocrJobs, pepSigs, tierReqs] =
      await Promise.all([
        ydb.scanAll('lots', 1000).catch(() => []),
        ydb.scanAll('deals', 1000).catch(() => []),
        ydb.scanAll('buyer_applications', 1000).catch(() => []),
        ydb.scanAll('seller_requests', 1000).catch(() => []),
        ydb.scanAll('deal_messages', 1000).catch(() => []),
        ydb.scanAll('curator_messages', 1000).catch(() => []),
        ydb.scanAll('documents_vault', 1000).catch(() => []),
        ydb.scanAll('ai_ocr_jobs', 1000).catch(() => []),
        ydb.scanAll('pep_signatures', 1000).catch(() => []),
        ydb.scanAll('tier_verification_requests', 1000).catch(() => []),
      ]);

    const belongsToUser = (r: any) =>
      r &&
      (r.userId === cleanId ||
        r.ownerId === cleanId ||
        r.sellerId === cleanId ||
        r.sellerUserId === cleanId ||
        r.buyerId === cleanId ||
        r.buyerUserId === cleanId ||
        r.senderId === cleanId ||
        r.uploadedByUid === cleanId ||
        r.requestedBy === cleanId);

    for (const l of lots || []) {
      if (belongsToUser(l) && l.is_test === true) {
        await cascadeDeleteLotByRecord(l);
      }
    }
    for (const d of deals || []) {
      if (belongsToUser(d) && d.is_test === true) {
        await cascadeDeleteDealByRecord(d);
      }
    }
    for (const ba of buyerApps || []) {
      if (belongsToUser(ba)) await safeDeleteDb('buyer_applications', ba.id);
    }
    for (const sr of sellerReqs || []) {
      if (belongsToUser(sr)) await safeDeleteDb('seller_requests', sr.id);
    }
    for (const dm of dealMsgs || []) {
      if (belongsToUser(dm)) await safeDeleteDb('deal_messages', dm.id);
    }
    for (const cm of curatorMsgs || []) {
      if (belongsToUser(cm)) await safeDeleteDb('curator_messages', cm.id);
    }
    for (const ps of pepSigs || []) {
      if (belongsToUser(ps)) await safeDeleteDb('pep_signatures', ps.id);
    }
    for (const tr of tierReqs || []) {
      if (belongsToUser(tr)) {
        if (tr.documentKey) await safeDeleteS3Key(cfg.S3_PRIVATE_BUCKET, tr.documentKey);
        await safeDeleteDb('tier_verification_requests', tr.id);
      }
    }
    for (const doc of vaultDocs || []) {
      if (belongsToUser(doc)) {
        await safeDeleteS3Key(doc.bucket || cfg.S3_PRIVATE_BUCKET, doc.objectKey || doc.s3Key);
        await safeDeleteDb('documents_vault', doc.id);
      }
    }
    for (const job of ocrJobs || []) {
      if (belongsToUser(job) && job.is_test === true) {
        await safeDeleteS3Key(cfg.S3_PRIVATE_BUCKET, job.rawTextS3Key);
        await safeDeleteDb('ai_ocr_jobs', job.id);
      }
    }
  } else if (normalizedType === 'lot') {
    await cascadeDeleteLotByRecord(record);
  } else if (normalizedType === 'deal') {
    await cascadeDeleteDealByRecord(record);
  } else if (normalizedType === 'chat' && chatSourceTable) {
    await safeDeleteDb(chatSourceTable, cleanId);
  } else if (normalizedType === 'ocr_job') {
    await safeDeleteS3Key(cfg.S3_PRIVATE_BUCKET, record.rawTextS3Key);
    await safeDeleteDb('ai_ocr_jobs', cleanId);
    const analyses = await ydb.scanAll('ai_legal_analyses', 300).catch(() => []);
    for (const an of analyses || []) {
      if (an?.ocrJobId === cleanId) await safeDeleteDb('ai_legal_analyses', an.id);
    }
  } else if (normalizedType === 's3_file' && s3Resolved) {
    await safeDeleteS3Key(s3Resolved.bucket, s3Resolved.key);
    if (s3Resolved.linkedType === 'doc') {
      await safeDeleteDb('documents_vault', s3Resolved.backing.id);
    } else if (s3Resolved.linkedType === 'ocr') {
      const updatedJob = { ...s3Resolved.backing };
      delete updatedJob.rawTextS3Key;
      updatedJob.updatedAt = new Date().toISOString();
      await ydb.putItem('ai_ocr_jobs', updatedJob).catch(() => {});
    } else if (s3Resolved.linkedType === 'photo') {
      const lot = { ...s3Resolved.backing };
      const keySuffix = s3Resolved.key;
      const filterPhotos = (arr: any) =>
        Array.isArray(arr) ? arr.filter((u: any) => !String(u || '').includes(keySuffix)) : arr;
      lot.photos = filterPhotos(lot.photos);
      lot.images = filterPhotos(lot.images);
      lot.sellerUploadedPhotos = filterPhotos(lot.sellerUploadedPhotos);
      lot.curatorApprovedImages = filterPhotos(lot.curatorApprovedImages);
      if (typeof lot.imageUrl === 'string' && lot.imageUrl.includes(keySuffix)) {
        lot.imageUrl = (Array.isArray(lot.photos) && lot.photos[0]) || '';
      }
      lot.updatedAt = new Date().toISOString();
      await ydb.putItem('lots', lot).catch(() => {});
    }
  }

  for (const col of [
    'users',
    'lots',
    'deals',
    'documents_vault',
    'buyer_applications',
    'seller_requests',
    'pep_signatures',
    'tier_verification_requests',
  ]) {
    memoryCache.invalidate(col);
    appCache.invalidatePrefix(col);
  }
  appCache.invalidatePrefix('lot:');

  const nowIso = new Date().toISOString();
  if (normalizedType === 'lot' || normalizedType === 'deal' || lotFilesDeleted > 0 || dealFilesDeleted > 0) {
    await writeServerAuditLog({
      actionType: 'test_data_s3_cascade_deleted',
      userId: authUser.id,
      authUser,
      entityType: normalizedType,
      entityId: cleanId,
      ...(record.lotCode ? { lotCode: String(record.lotCode) } : {}),
      ...(normalizedType === 'deal' ? { dealId: cleanId } : {}),
      title: `Каскадная очистка S3 (${normalizedType}: ${cleanId})`,
      description: `Удалено объектов S3: лот=${lotFilesDeleted}, сделка=${dealFilesDeleted} (всего=${deletedS3Count}).`,
      payload: {
        action: 'test_data_s3_cascade_deleted',
        details: { lotFilesDeleted, dealFilesDeleted },
        lotFilesDeleted,
        dealFilesDeleted,
        totalS3Deleted: deletedS3Count,
        deletedAt: nowIso,
      },
    });
  }

  await writeServerAuditLog({
    actionType: 'test_data_deleted',
    title: `Удалены тестовые данные (${normalizedType}: ${cleanId})`,
    description: `Владелец ${authUser.email} выполнил каскадное удаление тестовой записи (DB: ${deletedDbCount}, S3: ${deletedS3Count}).`,
    authUser,
    entityType: normalizedType,
    entityId: cleanId,
    payload: {
      deletedType: normalizedType,
      deletedId: cleanId,
      deletedDbCount,
      deletedS3Count,
      lotFilesDeleted,
      dealFilesDeleted,
      deletedAt: nowIso,
    },
  });

  return {
    ok: true,
    type: normalizedType,
    id: cleanId,
    deletedDbCount,
    deletedS3Count,
    lotFilesDeleted,
    dealFilesDeleted,
  };
}

/**
 * Bulk deletion of test data records or an entire test data group. Requires exact `confirmation === 'DELETE'`.
 */
export async function bulkDeleteTestData(params: {
  group?: string;
  items?: Array<{ type: string; id: string }>;
  confirmation?: string;
  authUser: UserProfile;
  ydb: any;
  cfg: any;
}): Promise<{
  ok: true;
  deletedCount: number;
  deletedDbCount: number;
  deletedS3Count: number;
  lotFilesDeleted: number;
  dealFilesDeleted: number;
  errors: Array<{ type: string; id: string; error: string }>;
}> {
  if (params.confirmation !== 'DELETE') {
    const err = new Error('Для массового удаления требуется точное подтверждение: DELETE');
    (err as any).statusCode = 400;
    throw err;
  }

  let targets = Array.isArray(params.items) ? params.items : [];
  if (targets.length === 0) {
    const inv = await listTestDataInventory(params.ydb, params.cfg);
    const g = String(params.group || '').trim().toLowerCase();
    if (g === 'accounts') {
      targets = inv.accounts.map((a) => ({ type: 'account', id: a.id }));
    } else if (g === 'lots') {
      targets = inv.lots.map((l) => ({ type: 'lot', id: l.id }));
    } else if (g === 'deals') {
      targets = inv.deals.map((d) => ({ type: 'deal', id: d.id }));
    } else if (g === 'orphan_chats' || g === 'chats') {
      targets = inv.orphanChats.map((c) => ({ type: 'chat', id: c.id }));
    } else if (g === 'failed_jobs' || g === 'ocr_jobs') {
      targets = inv.failedJobs.map((j) => ({ type: 'ocr_job', id: j.id }));
    } else if (g === 's3_files') {
      targets = inv.s3Files.map((f) => ({ type: 's3_file', id: f.id }));
    } else if (g === 'all') {
      targets = [
        ...inv.s3Files.map((f) => ({ type: 's3_file', id: f.id })),
        ...inv.failedJobs.map((j) => ({ type: 'ocr_job', id: j.id })),
        ...inv.orphanChats.map((c) => ({ type: 'chat', id: c.id })),
        ...inv.deals.map((d) => ({ type: 'deal', id: d.id })),
        ...inv.lots.map((l) => ({ type: 'lot', id: l.id })),
        ...inv.accounts.map((a) => ({ type: 'account', id: a.id })),
      ];
    } else {
      const err = new Error(`Неизвестная группа тестовых данных: ${params.group}`);
      (err as any).statusCode = 400;
      throw err;
    }
  }

  let deletedCount = 0;
  let deletedDbCount = 0;
  let deletedS3Count = 0;
  let lotFilesDeleted = 0;
  let dealFilesDeleted = 0;
  const errors: Array<{ type: string; id: string; error: string; statusCode?: number }> = [];

  for (const t of targets) {
    try {
      const res = await deleteTestDataRecord({
        type: t.type,
        id: t.id,
        authUser: params.authUser,
        ydb: params.ydb,
        cfg: params.cfg,
      });
      deletedCount++;
      deletedDbCount += res.deletedDbCount;
      deletedS3Count += res.deletedS3Count;
      lotFilesDeleted += res.lotFilesDeleted || 0;
      dealFilesDeleted += res.dealFilesDeleted || 0;
    } catch (err: any) {
      if (err?.statusCode === 404) continue; // Already deleted via earlier cascade
      errors.push({
        type: t.type,
        id: t.id,
        error: err?.message || 'Delete failed',
        statusCode: err?.statusCode,
      });
    }
  }

  if (deletedCount === 0 && errors.some((e) => e.statusCode === 403)) {
    const err = new Error('Cannot delete real data');
    (err as any).statusCode = 403;
    (err as any).code = 'FORBIDDEN_REAL_DATA';
    throw err;
  }

  return { ok: true, deletedCount, deletedDbCount, deletedS3Count, lotFilesDeleted, dealFilesDeleted, errors };
}

/**
 * Deletes orphan chat messages linked to a deleted lot.
 */
export async function cleanupOrphanChatsForLot(
  ydb: any,
  lotCode: string,
  lotId?: string
): Promise<number> {
  const codeUpper = String(lotCode || '').trim().toUpperCase();
  const idUpper = String(lotId || '').trim().toUpperCase();
  if (!codeUpper && !idUpper) return 0;

  let deleted = 0;
  for (const table of ['deal_messages', 'curator_messages'] as const) {
    const msgs = await ydb.scanAll(table, 500).catch(() => []);
    for (const m of msgs || []) {
      const mc = String(m?.lotCode || '').trim().toUpperCase();
      const ml = String(m?.lotId || '').trim().toUpperCase();
      const md = String(m?.dealId || '').trim().toUpperCase();
      const matches =
        (codeUpper && (mc === codeUpper || ml === codeUpper || md === codeUpper)) ||
        (idUpper && (mc === idUpper || ml === idUpper || md === idUpper));
      if (matches && m?.id) {
        await ydb.deleteItem(table, m.id).catch(() => {});
        deleted++;
      }
    }
  }
  return deleted;
}

/**
 * Background/cron maintenance:
 * 1. Deletes orphan chats whose referenced lot/deal no longer exists.
 * 2. Deletes failed OCR jobs older than 30 days (including S3 transcript if present).
 */
export async function runOrphanAndFailedJobsMaintenance(
  ydb: any,
  cfg: any,
  options: { dryRun?: boolean; maxFailedJobAgeDays?: number } = {}
): Promise<{
  prunedOrphanChatsCount: number;
  prunedFailedOcrJobsCount: number;
  deletedS3Count: number;
}> {
  const dryRun = Boolean(options.dryRun);
  const maxAgeDays = options.maxFailedJobAgeDays ?? 30;
  const cutoffMs = Date.now() - maxAgeDays * 86400 * 1000;

  const [lots, deals, dealMsgs, curatorMsgs, ocrJobs] = await Promise.all([
    ydb.scanAll('lots', 500).catch(() => []),
    ydb.scanAll('deals', 500).catch(() => []),
    ydb.scanAll('deal_messages', 500).catch(() => []),
    ydb.scanAll('curator_messages', 500).catch(() => []),
    ydb.scanAll('ai_ocr_jobs', 500).catch(() => []),
  ]);

  const validLotKeys = new Set<string>();
  for (const l of lots || []) {
    if (l?.lotCode) validLotKeys.add(String(l.lotCode).trim().toUpperCase());
    if (l?.id) validLotKeys.add(String(l.id).trim().toUpperCase());
  }
  const validDealKeys = new Set<string>();
  for (const d of deals || []) {
    if (d?.dealId) validDealKeys.add(String(d.dealId).trim().toUpperCase());
    if (d?.id) validDealKeys.add(String(d.id).trim().toUpperCase());
  }

  let prunedOrphanChatsCount = 0;
  if (validLotKeys.size > 0 || validDealKeys.size > 0) {
    for (const [table, rows] of [
      ['deal_messages', dealMsgs || []],
      ['curator_messages', curatorMsgs || []],
    ] as const) {
      for (const m of rows) {
        if (!m?.id) continue;
        const lc = String(m.lotCode || m.lotId || '').trim().toUpperCase();
        const did = String(m.dealId || '').trim().toUpperCase();
        if (!lc && !did) continue;
        const hasLot = Boolean(lc && validLotKeys.has(lc));
        const hasDeal = Boolean(did && (validDealKeys.has(did) || validLotKeys.has(did)));
        if (!hasLot && !hasDeal) {
          prunedOrphanChatsCount++;
          if (!dryRun) {
            await ydb.deleteItem(table, m.id).catch(() => {});
          }
        }
      }
    }
  }

  let prunedFailedOcrJobsCount = 0;
  let deletedS3Count = 0;
  for (const job of ocrJobs || []) {
    if (!job?.id || job.status !== 'failed') continue;
    const ts = new Date(job.updatedAt || job.createdAt || 0).getTime();
    if (!Number.isFinite(ts) || ts <= 0 || ts >= cutoffMs) continue;
    prunedFailedOcrJobsCount++;
    if (!dryRun) {
      if (job.rawTextS3Key) {
        try {
          await deleteS3Object(cfg.S3_PRIVATE_BUCKET, String(job.rawTextS3Key));
          deletedS3Count++;
        } catch {
          // non-fatal
        }
      }
      await ydb.deleteItem('ai_ocr_jobs', job.id).catch(() => {});
    }
  }

  logger.info('[TestDataMaintenance] Completed orphan chat & failed OCR cleanup', {
    meta: { prunedOrphanChatsCount, prunedFailedOcrJobsCount, deletedS3Count, dryRun },
  });

  return { prunedOrphanChatsCount, prunedFailedOcrJobsCount, deletedS3Count };
}
