/**
 * infrastructure/scripts/migrate-staging-qa-data.mjs
 * One-time Staging YDB migration script to retroactively set `is_test = true`
 * on legacy QA records (R1-R17F, QA, TEST, Тест, Северный Парк QA, DEAL-U-72226, U-315309, etc.)
 * and all related/child records (deals, orphan chats, OCR jobs, S3 vault docs, buyer/seller/employee QA accounts).
 *
 * STAGING ONLY. Absolutely NEVER touches Production.
 * Usage:
 *   node infrastructure/scripts/migrate-staging-qa-data.mjs --dry-run
 *   node infrastructure/scripts/migrate-staging-qa-data.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_PATH = path.join(ROOT_DIR, '.env.cloud.local');

const DRY_RUN = process.argv.includes('--dry-run');

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[MigrateQA] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[MigrateQA] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[MigrateQA] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
  process.exit(1);
}

const envVars = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split('\n')) {
  const t = line.trim();
  if (!t || t.startsWith('#')) continue;
  const i = t.indexOf('=');
  if (i > 0) envVars[t.slice(0, i).trim()] = t.slice(i + 1).trim();
}

const keyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretKey = envVars.YC_SECRET_ACCESS_KEY?.trim();
if (!keyId || !secretKey) {
  console.error('[MigrateQA] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY in .env.cloud.local');
  process.exit(1);
}

const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

function fromDynamo(attr) {
  if (!attr) return null;
  if ('S' in attr) return attr.S;
  if ('N' in attr) return Number(attr.N);
  if ('BOOL' in attr) return attr.BOOL;
  if ('NULL' in attr) return null;
  if ('L' in attr) return attr.L.map(fromDynamo);
  if ('M' in attr) {
    const o = {};
    for (const k of Object.keys(attr.M)) o[k] = fromDynamo(attr.M[k]);
    return o;
  }
  return null;
}

async function ydbCall(target, bodyObj) {
  const url = new URL(ydbEndpoint);
  const body = JSON.stringify(bodyObj);
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const canonicalHeaders =
    `content-type:application/x-amz-json-1.0\nhost:${url.host}\nx-amz-date:${amzDate}\nx-amz-target:${target}\n`;
  const signedHeaders = 'content-type;host;x-amz-date;x-amz-target';
  const canonicalRequest = [
    'POST',
    url.pathname || '/',
    '',
    canonicalHeaders,
    signedHeaders,
    sha256Hex(body),
  ].join('\n');
  const scope = `${dateStamp}/${region}/dynamodb/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), 'dynamodb'), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const res = await fetch(ydbEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.0',
      'X-Amz-Date': amzDate,
      'X-Amz-Target': target,
      Authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body,
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`YDB ${target} failed HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function ydbScanAll(table) {
  const items = [];
  let start;
  try {
    do {
      const payload = { TableName: table };
      if (start) payload.ExclusiveStartKey = start;
      const res = await ydbCall('DynamoDB_20120810.Scan', payload);
      for (const row of res.Items || []) items.push(fromDynamo({ M: row }));
      start = res.LastEvaluatedKey;
    } while (start);
  } catch (err) {
    const msg = String(err?.message || err);
    if (
      msg.includes('non-existent table') ||
      msg.includes('ResourceNotFoundException') ||
      msg.includes('Cannot do operations')
    ) {
      return [];
    }
    throw err;
  }
  return items;
}

async function ydbMarkIsTestTrue(table, id) {
  await ydbCall('DynamoDB_20120810.UpdateItem', {
    TableName: table,
    Key: { id: { S: String(id) } },
    UpdateExpression: 'SET is_test = :t',
    ExpressionAttributeValues: { ':t': { BOOL: true } },
  });
}

const EXPLICIT_QA_LOTS = new Set(['U-315309', 'U-72226']);
const EXPLICIT_QA_DEALS = new Set(['DEAL-U-72226']);
const PROTECTED_REAL_LOTS = new Set(['U-882441', 'U-R11-PUB01', 'U-R11-DEAL01', 'U-67603', 'U-90783']);
const PROTECTED_REAL_DEALS = new Set(['DEAL-BC54F9E68817', 'DEAL-R11-PORTAL-01', 'DEAL-U-67603', 'DEAL-U-90783']);
const PROTECTED_REAL_EMAILS = new Set(['amaas9499@gmail.com', 'katya2583@yandex.ru']);

const QA_DIRECT_SUBSTRINGS = [
  'test',
  'тест',
  'северный парк qa',
  'r14',
  'r17',
  'r17f',
  'tmp-ocr-stage',
];
const QA_TOKEN_REGEX = /(?:^|[^a-zа-яё0-9])qa(?:$|[^a-zа-яё0-9])|[+_.-]qa|qa[+_.-]|qastaff/i;
const QA_ROUND_REGEX =
  /(?:^|[^a-zа-яё0-9])(?:r|р)(?:[1-9]|1[0-8])f?(?:$|[^a-zа-яё0-9])|\+(?:r(?:[1-9]|1[0-8])|qa)/i;

function matchesQaText(val) {
  if (typeof val !== 'string' || !val.trim()) return false;
  const lower = val.toLowerCase();
  if (QA_DIRECT_SUBSTRINGS.some((s) => lower.includes(s))) return true;
  if (QA_TOKEN_REGEX.test(val)) return true;
  if (QA_ROUND_REGEX.test(val)) return true;
  return false;
}

function anyFieldMatchesQa(fields) {
  return fields.some((f) => matchesQaText(f));
}

function upper(val) {
  return String(val || '').trim().toUpperCase();
}

function recordLabel(table, item) {
  if (table === 'users_v2') return `${item.name || item.fullName || '—'} <${item.email || '—'}> (${item.role || '—'})`;
  if (table === 'lots_v2') return `${item.lotCode || item.id} — ${item.complexName || '—'} (seller=${item.sellerName || '—'})`;
  if (table === 'deals_v2') return `${item.dealId || item.id} (lot=${item.lotCode || '—'}, buyer=${item.buyerName || '—'})`;
  if (table === 'documents_vault_v2') return `${item.name || '—'} (lot=${item.lotCode || item.lotId || item.entityId || '—'}, key=${item.objectKey || item.s3Key || '—'})`;
  if (table === 'ai_ocr_jobs_v2') return `lot=${item.lotCode || '—'}, doc=${item.documentId || '—'}, status=${item.status || '—'}`;
  if (table === 'deal_messages_v2' || table === 'curator_messages_v2') {
    return `deal=${item.dealId || '—'}, lot=${item.lotCode || '—'}, sender=${item.senderName || item.userName || '—'}`;
  }
  return `lot=${item.lotCode || item.lotId || '—'}, deal=${item.dealId || '—'}, user=${item.userId || item.ownerId || '—'}`;
}

async function main() {
  console.log('=== DomExit Staging Legacy QA Data Migration ===');
  console.log(`Mode: ${DRY_RUN ? 'DRY-RUN (read-only, 0 writes)' : 'LIVE UPDATE (SET is_test = true)'}`);
  console.log(`Target Staging YDB Endpoint: ${ydbEndpoint}\n`);

  const tableNames = [
    'users_v2',
    'lots_v2',
    'deals_v2',
    'deal_messages_v2',
    'curator_messages_v2',
    'ai_ocr_jobs_v2',
    'documents_vault_v2',
    'seller_requests_v2',
    'buyer_applications_v2',
    'ai_legal_analyses_v2',
    'pep_signatures_v2',
    'buy_boxes_v2',
    'tier_verification_requests_v2',
  ];

  const scanned = {};
  for (const t of tableNames) {
    scanned[t] = await ydbScanAll(t);
  }

  const matched = Object.fromEntries(tableNames.map((t) => [t, new Map()]));
  const addMatch = (t, item) => {
    if (item?.id) matched[t].set(String(item.id), item);
  };

  // 1. users_v2 (STRICT GUARD: NEVER match role === 'owner' or protected real emails)
  const qaUserIds = new Set();
  for (const u of scanned.users_v2) {
    if (!u?.id) continue;
    if (u.role === 'owner' || PROTECTED_REAL_EMAILS.has(String(u.email || '').trim().toLowerCase())) continue;
    if (
      u.is_test === true ||
      anyFieldMatchesQa([u.name, u.fullName, u.email, u.login, u.id])
    ) {
      qaUserIds.add(String(u.id));
      addMatch('users_v2', u);
    }
  }

  // 2. lots_v2
  const allExistingLotCodes = new Set();
  const qaLotCodes = new Set(EXPLICIT_QA_LOTS);
  const lotsByCode = new Map();
  for (const l of scanned.lots_v2) {
    if (!l?.id) continue;
    const idU = upper(l.id);
    const codeU = upper(l.lotCode);
    if (idU) {
      allExistingLotCodes.add(idU);
      lotsByCode.set(idU, l);
    }
    if (codeU) {
      allExistingLotCodes.add(codeU);
      lotsByCode.set(codeU, l);
    }
    if (PROTECTED_REAL_LOTS.has(idU) || PROTECTED_REAL_LOTS.has(codeU)) continue;
    const sellerMatched = [l.sellerId, l.sellerUserId, l.ownerId, l.createdBy].some(
      (uid) => uid && qaUserIds.has(String(uid))
    );
    if (
      l.is_test === true ||
      EXPLICIT_QA_LOTS.has(idU) ||
      EXPLICIT_QA_LOTS.has(codeU) ||
      sellerMatched ||
      anyFieldMatchesQa([
        l.id,
        l.lotCode,
        l.complexName,
        l.lotTitle,
        l.title,
        l.sellerName,
        l.sellerEmail,
        l.streetAddress,
        l.ownerDossier?.dduNumber,
      ])
    ) {
      if (idU) qaLotCodes.add(idU);
      if (codeU) qaLotCodes.add(codeU);
      addMatch('lots_v2', l);
    }
  }

  // 3. deals_v2 (and propagate deal's lot back into qaLotCodes)
  const allExistingDealIds = new Set();
  const qaDealIds = new Set(EXPLICIT_QA_DEALS);
  for (const d of scanned.deals_v2) {
    if (!d?.id) continue;
    const idU = upper(d.id);
    const dealIdU = upper(d.dealId);
    const lotCodeU = upper(d.lotCode);
    const lotIdU = upper(d.lotId);
    if (idU) allExistingDealIds.add(idU);
    if (dealIdU) allExistingDealIds.add(dealIdU);
    if (
      PROTECTED_REAL_DEALS.has(idU) ||
      PROTECTED_REAL_DEALS.has(dealIdU) ||
      PROTECTED_REAL_LOTS.has(lotCodeU) ||
      PROTECTED_REAL_LOTS.has(lotIdU)
    ) {
      continue;
    }

    const userMatched = [d.buyerId, d.buyerUserId, d.sellerId, d.sellerUserId].some(
      (uid) => uid && qaUserIds.has(String(uid))
    );
    const lotMatched = (lotCodeU && qaLotCodes.has(lotCodeU)) || (lotIdU && qaLotCodes.has(lotIdU));
    if (
      d.is_test === true ||
      EXPLICIT_QA_DEALS.has(idU) ||
      EXPLICIT_QA_DEALS.has(dealIdU) ||
      lotMatched ||
      userMatched ||
      anyFieldMatchesQa([
        d.id,
        d.dealId,
        d.lotCode,
        d.complexName,
        d.lotTitle,
        d.buyerName,
        d.sellerName,
        d.buyerEmail,
        d.sellerEmail,
      ])
    ) {
      if (idU) qaDealIds.add(idU);
      if (dealIdU) qaDealIds.add(dealIdU);
      if (lotCodeU) {
        qaLotCodes.add(lotCodeU);
        if (lotsByCode.has(lotCodeU)) addMatch('lots_v2', lotsByCode.get(lotCodeU));
      }
      if (lotIdU) {
        qaLotCodes.add(lotIdU);
        if (lotsByCode.has(lotIdU)) addMatch('lots_v2', lotsByCode.get(lotIdU));
      }
      addMatch('deals_v2', d);
    }
  }

  // 4. deal_messages_v2 & curator_messages_v2
  for (const msgTable of ['deal_messages_v2', 'curator_messages_v2']) {
    for (const m of scanned[msgTable]) {
      if (!m?.id) continue;
      const lc = upper(m.lotCode || m.lotId);
      const did = upper(m.dealId);
      const hasLot = Boolean(lc && allExistingLotCodes.has(lc));
      const hasDeal = Boolean(did && (allExistingDealIds.has(did) || allExistingLotCodes.has(did)));
      const isOrphan = (Boolean(lc) && !hasLot) || (!hasLot && !hasDeal);
      const userMatched = [m.senderId, m.userId].some((uid) => uid && qaUserIds.has(String(uid)));

      if (
        m.is_test === true ||
        (lc && qaLotCodes.has(lc)) ||
        (did && (qaDealIds.has(did) || qaLotCodes.has(did))) ||
        userMatched ||
        isOrphan ||
        anyFieldMatchesQa([m.senderName, m.senderEmail, m.userName, m.userEmail, m.lotCode, m.dealId, m.text])
      ) {
        addMatch(msgTable, m);
      }
    }
  }

  // 5. documents_vault_v2
  const qaDocIds = new Set();
  for (const doc of scanned.documents_vault_v2) {
    if (!doc?.id) continue;
    const lc = upper(doc.lotCode || doc.lotId);
    const eid = upper(doc.entityId);
    const did = upper(doc.dealId);
    const userMatched = [doc.ownerId, doc.uploadedByUid].some((uid) => uid && qaUserIds.has(String(uid)));
    const isOrphanLotDoc =
      ((lc && lc.startsWith('U-') && !allExistingLotCodes.has(lc)) ||
        (doc.entityType === 'lot' && eid && eid.startsWith('U-') && !allExistingLotCodes.has(eid)));

    if (
      doc.is_test === true ||
      (lc && qaLotCodes.has(lc)) ||
      (eid && (qaLotCodes.has(eid) || qaDealIds.has(eid))) ||
      (did && qaDealIds.has(did)) ||
      userMatched ||
      isOrphanLotDoc ||
      anyFieldMatchesQa([doc.id, doc.name, doc.categoryLabelRu, doc.objectKey, doc.s3Key, doc.lotCode])
    ) {
      qaDocIds.add(String(doc.id));
      addMatch('documents_vault_v2', doc);
    }
  }

  // 6. ai_ocr_jobs_v2
  const qaOcrJobIds = new Set();
  for (const job of scanned.ai_ocr_jobs_v2) {
    if (!job?.id) continue;
    const lc = upper(job.lotCode);
    const did = upper(job.dealId);
    const docId = String(job.documentId || '').trim();
    const isOrphanJob = Boolean(lc && !allExistingLotCodes.has(lc));

    if (
      job.is_test === true ||
      (lc && qaLotCodes.has(lc)) ||
      (did && qaDealIds.has(did)) ||
      (docId && qaDocIds.has(docId)) ||
      isOrphanJob ||
      anyFieldMatchesQa([job.id, job.lotCode, job.objectKey, job.rawTextS3Key])
    ) {
      qaOcrJobIds.add(String(job.id));
      addMatch('ai_ocr_jobs_v2', job);
    }
  }

  // 7. Child tables
  for (const childTable of [
    'seller_requests_v2',
    'buyer_applications_v2',
    'ai_legal_analyses_v2',
    'pep_signatures_v2',
    'buy_boxes_v2',
    'tier_verification_requests_v2',
  ]) {
    for (const row of scanned[childTable]) {
      if (!row?.id) continue;
      const lc = upper(row.lotCode || row.lotId);
      const did = upper(row.dealId);
      const userMatched = [row.userId, row.ownerId, row.sellerId, row.buyerId].some(
        (uid) => uid && qaUserIds.has(String(uid))
      );
      const ocrMatched = Boolean(row.ocrJobId && qaOcrJobIds.has(String(row.ocrJobId)));

      if (
        row.is_test === true ||
        (lc && qaLotCodes.has(lc)) ||
        (did && qaDealIds.has(did)) ||
        userMatched ||
        ocrMatched ||
        anyFieldMatchesQa([row.id, row.lotCode, row.dealId, row.complexName, row.userName, row.userEmail, row.name])
      ) {
        addMatch(childTable, row);
      }
    }
  }

  // Report grouped by table
  let totalMatched = 0;
  let totalAlreadyFlagged = 0;
  let totalPendingUpdate = 0;

  for (const t of tableNames) {
    const items = Array.from(matched[t].values());
    const already = items.filter((i) => i.is_test === true).length;
    const pending = items.length - already;
    totalMatched += items.length;
    totalAlreadyFlagged += already;
    totalPendingUpdate += pending;

    console.log(`[${t}] matched=${items.length} (already_is_test=${already}, to_update=${pending}, scanned=${scanned[t].length})`);
    for (const item of items) {
      console.log(`  - ${item.id} | ${recordLabel(t, item)} [is_test=${String(item.is_test)}]`);
    }
  }

  // S3 summary
  const s3Keys = [];
  for (const doc of matched.documents_vault_v2.values()) {
    const k = doc.objectKey || doc.s3Key;
    if (k) s3Keys.push(`private:${k}`);
  }
  for (const job of matched.ai_ocr_jobs_v2.values()) {
    if (job.rawTextS3Key) s3Keys.push(`private:${job.rawTextS3Key}`);
  }
  for (const lot of matched.lots_v2.values()) {
    const urls = new Set([
      ...(Array.isArray(lot.photos) ? lot.photos : []),
      ...(Array.isArray(lot.images) ? lot.images : []),
      ...(Array.isArray(lot.galleryImages) ? lot.galleryImages : []),
      ...(Array.isArray(lot.sellerUploadedPhotos) ? lot.sellerUploadedPhotos : []),
      ...(Array.isArray(lot.curatorApprovedImages) ? lot.curatorApprovedImages : []),
      ...(lot.imageUrl ? [lot.imageUrl] : []),
    ]);
    for (const u of urls) {
      if (u) s3Keys.push(`public:${String(u)}`);
    }
  }
  console.log(`\n[S3 Related Objects] count=${s3Keys.length}`);

  console.log(`\nSummary: totalMatched=${totalMatched}, alreadyIsTest=${totalAlreadyFlagged}, pendingUpdate=${totalPendingUpdate}`);

  if (DRY_RUN) {
    console.log('\nDRY-RUN COMPLETE: 0 records modified.');
    return;
  }

  let updatedCount = 0;
  for (const t of tableNames) {
    for (const item of matched[t].values()) {
      if (item.is_test === true) continue;
      await ydbMarkIsTestTrue(t, item.id);
      updatedCount++;
    }
  }

  console.log(`\nLIVE MIGRATION COMPLETE: Updated ${updatedCount} Staging records with is_test = true.`);
}

main().catch((err) => {
  console.error('[MigrateQA] Fatal error:', err);
  process.exit(1);
});
