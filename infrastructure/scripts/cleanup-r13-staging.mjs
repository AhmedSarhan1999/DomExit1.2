/**
 * infrastructure/scripts/cleanup-r13-staging.mjs
 * Idempotent R13 Staging Test Data Cleanup & Owner Buy-Box Restoration.
 *
 * Strict Safety Invariants:
 *  1. STAGING ONLY (reads manifest.staging.ydbDocApiEndpoint; aborts if production endpoint detected).
 *  2. CANARY PROTECTION: NEVER mutates or deletes U-72226 or DEAL-U-72226.
 *  3. Emits explicit VERIFIED logs and exits 1 on any verification failure.
 *
 * Usage:
 *   node infrastructure/scripts/cleanup-r13-staging.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_PATH = path.join(ROOT_DIR, '.env.cloud.local');

const PROTECTED_CANARY_IDS = new Set(['U-72226', 'DEAL-U-72226', 'sreq-U-72226']);

// 4 named R13 QA lots + 7 WS3 burst lots (usr-b3ccb70f-2e3, complexName="X")
const R13_LOT_IDS = [
  'U-858138',
  'U-727095',
  'U-889599',
  'U-433993',
  'U-565155',
  'U-290163',
  'U-424445',
  'U-818356',
  'U-706309',
  'U-567544',
  'U-312087',
];

const R13_DEAL_IDS = [
  'DEAL-40B31F2F1DF0',
  'DEAL-9DFA860BFC06',
  'DEAL-04447E6628AA',
  'DEAL-029CD6CF247C',
];

const OWNER_BUY_BOX_ID = 'bb:usr-owner-001';

function assertNotCanary(id) {
  const norm = String(id || '').trim().toUpperCase();
  if (norm === 'U-72226' || norm === 'DEAL-U-72226' || norm === 'SREQ-U-72226') {
    throw new Error(`CANARY PROTECTION VIOLATION: Refusing to touch protected canary record ${id}`);
  }
  if (PROTECTED_CANARY_IDS.has(String(id || '').trim())) {
    throw new Error(`CANARY PROTECTION VIOLATION: Refusing to touch protected canary record ${id}`);
  }
}

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[R13Cleanup] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[R13Cleanup] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[R13Cleanup] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
  process.exit(1);
}

const envVars = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const idx = trimmed.indexOf('=');
  if (idx > 0) envVars[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
}

const keyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretKey = envVars.YC_SECRET_ACCESS_KEY?.trim();
if (!keyId || !secretKey) {
  console.error('[R13Cleanup] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY in .env.cloud.local');
  process.exit(1);
}

function hmac(key, str) {
  return crypto.createHmac('sha256', key).update(str).digest();
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

function toDynamo(val) {
  if (val === null || val === undefined) return { NULL: true };
  if (typeof val === 'string') return { S: val };
  if (typeof val === 'number') return { N: String(val) };
  if (typeof val === 'boolean') return { BOOL: val };
  if (Array.isArray(val)) return { L: val.map(toDynamo) };
  if (typeof val === 'object') {
    const m = {};
    for (const k of Object.keys(val)) {
      if (val[k] !== undefined) m[k] = toDynamo(val[k]);
    }
    return { M: m };
  }
  return { S: String(val) };
}

function fromDynamo(attr) {
  if (!attr) return null;
  if ('S' in attr) return attr.S;
  if ('N' in attr) return Number(attr.N);
  if ('BOOL' in attr) return attr.BOOL;
  if ('NULL' in attr) return null;
  if ('L' in attr && Array.isArray(attr.L)) return attr.L.map(fromDynamo);
  if ('M' in attr && typeof attr.M === 'object') {
    const obj = {};
    for (const k of Object.keys(attr.M)) {
      obj[k] = fromDynamo(attr.M[k]);
    }
    return obj;
  }
  return null;
}

async function ydbCall(target, bodyObj) {
  const url = new URL(ydbEndpoint);
  const body = JSON.stringify(bodyObj);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const canonicalHeaders =
    `content-type:application/x-amz-json-1.0\n` +
    `host:${url.host}\n` +
    `x-amz-date:${amzDate}\n` +
    `x-amz-target:${target}\n`;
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
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 'dynamodb');
  const kSigning = hmac(kService, 'aws4_request');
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
  if (!res.ok) {
    throw new Error(`YDB ${target} failed HTTP ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function ydbGet(tableName, id) {
  const res = await ydbCall('DynamoDB_20120810.GetItem', {
    TableName: tableName,
    Key: { id: { S: String(id) } },
  });
  return res.Item ? fromDynamo({ M: res.Item }) : null;
}

async function ydbPut(tableName, item) {
  assertNotCanary(item?.id);
  assertNotCanary(item?.lotCode);
  assertNotCanary(item?.dealId);
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: tableName,
    Item: toDynamo(item).M,
  });
}

async function ydbDelete(tableName, id) {
  assertNotCanary(id);
  await ydbCall('DynamoDB_20120810.DeleteItem', {
    TableName: tableName,
    Key: { id: { S: String(id) } },
  });
}

async function ydbScanAll(tableName) {
  const items = [];
  let exclusiveStartKey;
  do {
    const payload = { TableName: tableName };
    if (exclusiveStartKey) payload.ExclusiveStartKey = exclusiveStartKey;
    const res = await ydbCall('DynamoDB_20120810.Scan', payload);
    for (const row of res.Items || []) {
      items.push(fromDynamo({ M: row }));
    }
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

async function main() {
  console.log('=== DomExit R13 Staging Cleanup & Buy-Box Restoration (STAGING ONLY) ===');
  console.log(`Target Staging YDB Endpoint: ${ydbEndpoint}`);

  const r13LotSet = new Set(R13_LOT_IDS);

  // 1. Delete R13 Lots (4 named + 7 WS3 lots) & associated seller_requests_v2
  console.log(`\n[1/4] Deleting ${R13_LOT_IDS.length} R13 test lots (and linked seller_requests_v2)...`);
  let deletedLotsCount = 0;
  for (const lotId of R13_LOT_IDS) {
    assertNotCanary(lotId);
    const existing = await ydbGet('lots_v2', lotId);
    if (existing) {
      await ydbDelete('lots_v2', lotId);
      deletedLotsCount++;
      console.log(`  - Deleted lot lots_v2/${lotId} (${existing.complexName || 'unnamed'})`);
    } else {
      console.log(`  - Already absent lots_v2/${lotId} (idempotent skip)`);
    }
  }

  const allSellerReqs = await ydbScanAll('seller_requests_v2');
  let deletedSellerReqsCount = 0;
  for (const sreq of allSellerReqs) {
    if (!sreq?.id) continue;
    if (r13LotSet.has(String(sreq.lotCode || '').trim()) || r13LotSet.has(String(sreq.id || '').trim())) {
      assertNotCanary(sreq.id);
      assertNotCanary(sreq.lotCode);
      await ydbDelete('seller_requests_v2', sreq.id);
      deletedSellerReqsCount++;
      console.log(`  - Deleted linked seller_requests_v2/${sreq.id} (lotCode=${sreq.lotCode})`);
    }
  }

  const postLotChecks = await Promise.all(R13_LOT_IDS.map((id) => ydbGet('lots_v2', id)));
  const remainingLots = R13_LOT_IDS.filter((_, i) => Boolean(postLotChecks[i]));
  if (remainingLots.length > 0) {
    console.error(`[FAIL] R13 lots still present after delete: ${remainingLots.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${R13_LOT_IDS.length} R13 lots absent from lots_v2 (deleted=${deletedLotsCount}, linkedSellerRequestsDeleted=${deletedSellerReqsCount}).`
  );

  // 2. Delete R13 Deals
  console.log(`\n[2/4] Deleting ${R13_DEAL_IDS.length} R13 test deals...`);
  const dealIdsToDelete = new Set(R13_DEAL_IDS);
  const allDeals = await ydbScanAll('deals_v2');
  for (const d of allDeals) {
    if (!d?.id) continue;
    if (r13LotSet.has(String(d.lotCode || '').trim()) || r13LotSet.has(String(d.lotId || '').trim())) {
      dealIdsToDelete.add(d.id);
    }
  }

  let deletedDealsCount = 0;
  for (const dealId of dealIdsToDelete) {
    assertNotCanary(dealId);
    const existing = await ydbGet('deals_v2', dealId);
    if (existing) {
      assertNotCanary(existing.lotCode);
      await ydbDelete('deals_v2', dealId);
      deletedDealsCount++;
      console.log(`  - Deleted deal deals_v2/${dealId} (lotCode=${existing.lotCode || 'n/a'})`);
    } else {
      console.log(`  - Already absent deals_v2/${dealId} (idempotent skip)`);
    }
  }

  const postDealChecks = await Promise.all(
    Array.from(dealIdsToDelete).map((id) => ydbGet('deals_v2', id))
  );
  const remainingDeals = Array.from(dealIdsToDelete).filter((_, i) => Boolean(postDealChecks[i]));
  if (remainingDeals.length > 0) {
    console.error(`[FAIL] R13 deals still present after delete: ${remainingDeals.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${dealIdsToDelete.size} R13 deals absent from deals_v2 (deleted=${deletedDealsCount}).`
  );

  // 3. Restore Owner's Buy-Box (bb:usr-owner-001) to clean default test values
  console.log(`\n[3/4] Restoring Owner Buy-Box (${OWNER_BUY_BOX_ID}) to clean default test values...`);
  const existingBb = await ydbGet('buy_boxes_v2', OWNER_BUY_BOX_ID);
  const nowIso = new Date().toISOString();
  const cleanOwnerBuyBox = {
    id: OWNER_BUY_BOX_ID,
    userId: 'usr-owner-001',
    active: true,
    tier: 'silver',
    cities: [],
    districts: [],
    rooms: [],
    complexNames: [],
    preferredBanks: [],
    dealTracks: ['ddu_cession', 'secondary_dkp'],
    maxBudgetRub: 50000000,
    minDiscountPercent: 0,
    paymentMethod: 'cash_100',
    readinessHours: 24,
    goal: 'living',
    reliabilityScore: 100,
    completedViewingsCount: 0,
    completedDealsCount: 0,
    noShowCount: 0,
    withdrawalCount: 0,
    createdAt: existingBb?.createdAt || '2026-11-28T18:24:43.988Z',
    updatedAt: nowIso,
  };
  await ydbPut('buy_boxes_v2', cleanOwnerBuyBox);

  const verifiedBb = await ydbGet('buy_boxes_v2', OWNER_BUY_BOX_ID);
  const bbOk = Boolean(
    verifiedBb &&
      verifiedBb.id === OWNER_BUY_BOX_ID &&
      verifiedBb.userId === 'usr-owner-001' &&
      Array.isArray(verifiedBb.cities) &&
      verifiedBb.cities.length === 0 &&
      Array.isArray(verifiedBb.rooms) &&
      verifiedBb.rooms.length === 0 &&
      Array.isArray(verifiedBb.districts) &&
      verifiedBb.districts.length === 0 &&
      verifiedBb.minDiscountPercent === 0 &&
      verifiedBb.maxBudgetRub === 50000000 &&
      verifiedBb.targetCity === undefined &&
      verifiedBb.notesRu === undefined
  );
  if (!bbOk) {
    console.error('[FAIL] Owner Buy-Box verification failed:', JSON.stringify(verifiedBb));
    process.exit(1);
  }
  console.log(
    `VERIFIED: ${OWNER_BUY_BOX_ID} restored to default empty filters (cities=[], rooms=[], maxBudgetRub=50000000, minDiscountPercent=0).`
  );

  // 4. Verify Protected Canary (U-72226 & DEAL-U-72226) Untouched
  console.log('\n[4/4] Verifying protected canary records (U-72226 & DEAL-U-72226)...');
  const [canaryLot, canaryDeal] = await Promise.all([
    ydbGet('lots_v2', 'U-72226'),
    ydbGet('deals_v2', 'DEAL-U-72226'),
  ]);
  if (!canaryLot || !canaryDeal) {
    console.error(
      `[FAIL] Canary check failed: U-72226=${Boolean(canaryLot)}, DEAL-U-72226=${Boolean(canaryDeal)}`
    );
    process.exit(1);
  }
  console.log(
    `VERIFIED: Protected canary intact (U-72226 status=${canaryLot.status}, DEAL-U-72226 stage=${canaryDeal.stage}).`
  );

  console.log('\n=== R13 Staging Cleanup Completed Successfully (0 errors) ===');
}

main().catch((err) => {
  console.error('[R13Cleanup] Fatal error:', err);
  process.exit(1);
});
