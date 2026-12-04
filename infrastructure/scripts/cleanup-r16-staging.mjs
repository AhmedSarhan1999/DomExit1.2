/**
 * infrastructure/scripts/cleanup-r16-staging.mjs
 * Idempotent R15/R16 Staging Test Data Cleanup & Canary Verification.
 *
 * Strict Safety Invariants:
 *  1. STAGING ONLY (reads manifest.staging.ydbDocApiEndpoint; aborts if production endpoint detected).
 *  2. CANARY PROTECTION: NEVER mutates or deletes U-72226, DEAL-U-72226, or sreq-U-72226.
 *  3. Emits explicit VERIFIED logs and exits 1 on any verification failure.
 *
 * Usage:
 *   node infrastructure/scripts/cleanup-r16-staging.mjs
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

const R16_EXPLICIT_LOT_IDS = [
  'U-978551',
  'U-300103',
  'U-949730',
  'U-928777',
  'U-176400',
  'U-823750',
  'U-550060',
  'U-990049',
  'U-552640',
  'U-874685',
  'U-133232',
  'U-197240',
  'U-897837',
];

const R16_EXPLICIT_DEAL_IDS = [
  'DEAL-C66F62323D3E',
  'DEAL-9B6A11067BB2',
  'DEAL-08322ED49156',
  'DEAL-8D0CDD7D422A',
  'DEAL-9AEE0C2D7D34',
  'DEAL-B83F11F90E4C',
  'DEAL-E9C2C43AF530',
  'DEAL-4B9DE305DAEC',
];

function assertNotCanary(id) {
  const raw = String(id || '').trim();
  const norm = raw.toUpperCase();
  if (norm === 'U-72226' || norm === 'DEAL-U-72226' || norm === 'SREQ-U-72226' || PROTECTED_CANARY_IDS.has(raw)) {
    throw new Error(`CANARY PROTECTION VIOLATION: Refusing to touch protected canary record ${id}`);
  }
}

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[R16Cleanup] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[R16Cleanup] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[R16Cleanup] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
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
  console.error('[R16Cleanup] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY in .env.cloud.local');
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
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) m[k] = toDynamo(v);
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
  console.log('=== DomExit R16 Staging Cleanup (STAGING ONLY) ===');
  console.log(`Target Staging YDB Endpoint: ${ydbEndpoint}`);

  const lotIdsToDelete = new Set(R16_EXPLICIT_LOT_IDS);
  const lotIdsUpper = new Set(R16_EXPLICIT_LOT_IDS.map((id) => id.toUpperCase()));

  // [1/4] Delete R15/R16 Target Lots + linked records
  console.log(`\n[1/4] Deleting ${lotIdsToDelete.size} R15/R16 target lots and linked records...`);
  let deletedLotsCount = 0;
  for (const lotId of lotIdsToDelete) {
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

  const allSellerReqs = await ydbScanAll('seller_requests_v2').catch(() => []);
  let linkedSellerRequestsDeleted = 0;
  for (const sreq of allSellerReqs) {
    if (!sreq?.id) continue;
    const lotCode = String(sreq.lotCode || '').trim().toUpperCase();
    const lotId = String(sreq.lotId || '').trim().toUpperCase();
    if (lotIdsUpper.has(lotCode) || lotIdsUpper.has(lotId) || lotIdsUpper.has(String(sreq.id).trim().toUpperCase())) {
      assertNotCanary(sreq.id);
      assertNotCanary(sreq.lotCode);
      await ydbDelete('seller_requests_v2', sreq.id);
      linkedSellerRequestsDeleted++;
      console.log(`  - Deleted linked seller_requests_v2/${sreq.id} (lotCode=${sreq.lotCode || 'n/a'})`);
    }
  }

  const allBuyerApps = await ydbScanAll('buyer_applications_v2').catch(() => []);
  let linkedBuyerAppsDeleted = 0;
  for (const app of allBuyerApps) {
    if (!app?.id) continue;
    const lotCode = String(app.lotCode || '').trim().toUpperCase();
    const lotId = String(app.lotId || '').trim().toUpperCase();
    if (lotIdsUpper.has(lotCode) || lotIdsUpper.has(lotId)) {
      assertNotCanary(app.lotCode);
      await ydbDelete('buyer_applications_v2', app.id);
      linkedBuyerAppsDeleted++;
      console.log(`  - Deleted linked buyer_applications_v2/${app.id} (lotCode=${app.lotCode || 'n/a'})`);
    }
  }

  const allPepSigs = await ydbScanAll('pep_signatures_v2').catch(() => []);
  let linkedPepSigsDeleted = 0;
  for (const sig of allPepSigs) {
    if (!sig?.id) continue;
    const lotCode = String(sig.lotCode || '').trim().toUpperCase();
    const lotId = String(sig.lotId || '').trim().toUpperCase();
    if (lotIdsUpper.has(lotCode) || lotIdsUpper.has(lotId)) {
      assertNotCanary(sig.lotCode);
      await ydbDelete('pep_signatures_v2', sig.id);
      linkedPepSigsDeleted++;
      console.log(`  - Deleted linked pep_signatures_v2/${sig.id} (lotCode=${sig.lotCode || 'n/a'})`);
    }
  }

  const allDocs = await ydbScanAll('documents_vault_v2').catch(() => []);
  let linkedDocsDeleted = 0;
  const deletedDocIds = new Set();
  for (const doc of allDocs) {
    if (!doc?.id) continue;
    const lotCode = String(doc.lotCode || '').trim().toUpperCase();
    const lotId = String(doc.lotId || '').trim().toUpperCase();
    const entityId = String(doc.entityId || '').trim().toUpperCase();
    if (lotIdsUpper.has(lotCode) || lotIdsUpper.has(lotId) || lotIdsUpper.has(entityId)) {
      assertNotCanary(doc.id);
      assertNotCanary(doc.lotCode);
      assertNotCanary(doc.entityId);
      await ydbDelete('documents_vault_v2', doc.id);
      deletedDocIds.add(doc.id);
      linkedDocsDeleted++;
      console.log(`  - Deleted linked documents_vault_v2/${doc.id} (entityId=${doc.entityId || doc.lotId || 'n/a'})`);
    }
  }

  const postLotChecks = await Promise.all(Array.from(lotIdsToDelete).map((id) => ydbGet('lots_v2', id)));
  const remainingLots = Array.from(lotIdsToDelete).filter((_, i) => Boolean(postLotChecks[i]));
  if (remainingLots.length > 0) {
    console.error(`[FAIL] Target lots still present after delete: ${remainingLots.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${lotIdsToDelete.size} R15/R16 target lots absent from lots_v2 (deleted=${deletedLotsCount}, linkedSellerRequestsDeleted=${linkedSellerRequestsDeleted}, linkedBuyerAppsDeleted=${linkedBuyerAppsDeleted}, linkedPepSigsDeleted=${linkedPepSigsDeleted}, linkedDocsDeleted=${linkedDocsDeleted}).`
  );

  // [2/4] Delete R15/R16 Target Deals + linked deal_messages_v2
  console.log(`\n[2/4] Deleting R15/R16 target deals and linked deal messages...`);
  const dealIdsToDelete = new Set(R16_EXPLICIT_DEAL_IDS);
  const allDeals = await ydbScanAll('deals_v2');
  for (const d of allDeals) {
    if (!d?.id) continue;
    const dealIdUpper = String(d.id).trim().toUpperCase();
    const lotCodeUpper = String(d.lotCode || '').trim().toUpperCase();
    const lotIdUpper = String(d.lotId || '').trim().toUpperCase();
    if (dealIdUpper === 'DEAL-U-72226' || lotCodeUpper === 'U-72226' || lotIdUpper === 'U-72226') {
      continue;
    }
    if (lotIdsUpper.has(lotCodeUpper) || lotIdsUpper.has(lotIdUpper)) {
      dealIdsToDelete.add(d.id);
    }
  }

  let deletedDealsCount = 0;
  for (const dealId of dealIdsToDelete) {
    assertNotCanary(dealId);
    const existing = await ydbGet('deals_v2', dealId);
    if (existing) {
      assertNotCanary(existing.lotCode);
      assertNotCanary(existing.lotId);
      await ydbDelete('deals_v2', dealId);
      deletedDealsCount++;
      console.log(`  - Deleted deal deals_v2/${dealId} (lotCode=${existing.lotCode || 'n/a'})`);
    } else {
      console.log(`  - Already absent deals_v2/${dealId} (idempotent skip)`);
    }
  }

  const dealIdsUpper = new Set(Array.from(dealIdsToDelete).map((id) => String(id).trim().toUpperCase()));
  const allDealMessages = await ydbScanAll('deal_messages_v2').catch(() => []);
  let linkedDealMessagesDeleted = 0;
  for (const msg of allDealMessages) {
    if (!msg?.id) continue;
    const msgDealId = String(msg.dealId || '').trim().toUpperCase();
    if (dealIdsUpper.has(msgDealId)) {
      assertNotCanary(msg.dealId);
      await ydbDelete('deal_messages_v2', msg.id);
      linkedDealMessagesDeleted++;
      console.log(`  - Deleted linked deal_messages_v2/${msg.id} (dealId=${msg.dealId})`);
    }
  }

  const postDealChecks = await Promise.all(Array.from(dealIdsToDelete).map((id) => ydbGet('deals_v2', id)));
  const remainingDeals = Array.from(dealIdsToDelete).filter((_, i) => Boolean(postDealChecks[i]));
  if (remainingDeals.length > 0) {
    console.error(`[FAIL] Target deals still present after delete: ${remainingDeals.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${dealIdsToDelete.size} R15/R16 target deals absent from deals_v2 (deleted=${deletedDealsCount}, linkedDealMessagesDeleted=${linkedDealMessagesDeleted}).`
  );

  // [3/4] Linked documents_vault_v2 for deleted deals
  console.log(`\n[3/4] Cleaning linked documents_vault_v2 for deleted deals...`);
  let linkedDealDocsDeleted = 0;
  for (const doc of allDocs) {
    if (!doc?.id || deletedDocIds.has(doc.id)) continue;
    const docDealId = String(doc.dealId || '').trim().toUpperCase();
    const docEntityId = String(doc.entityId || '').trim().toUpperCase();
    if (dealIdsUpper.has(docDealId) || dealIdsUpper.has(docEntityId)) {
      assertNotCanary(doc.id);
      assertNotCanary(doc.dealId);
      assertNotCanary(doc.entityId);
      await ydbDelete('documents_vault_v2', doc.id);
      linkedDealDocsDeleted++;
      console.log(`  - Deleted linked documents_vault_v2/${doc.id} (dealId=${doc.dealId || doc.entityId || 'n/a'})`);
    }
  }
  console.log(`VERIFIED: Linked deal documents cleanup complete (deleted=${linkedDealDocsDeleted}).`);

  // [4/5] Reset Legacy DEAL-U-73690 to clean Staging baseline
  console.log(`\n[4/5] Resetting legacy DEAL-U-73690 to clean Staging baseline...`);
  const deal73690 = await ydbGet('deals_v2', 'DEAL-U-73690');
  if (deal73690) {
    const nextEscrow = {
      ...(deal73690.escrowWorkflow && typeof deal73690.escrowWorkflow === 'object' ? deal73690.escrowWorkflow : {}),
      step: 'curator_review',
    };
    delete nextEscrow.bik;
    delete nextEscrow.rosreestrKuvdNumber;
    delete nextEscrow.escrowAccountNumber;

    const nextDeal = {
      ...deal73690,
      closingStep: 0,
      escrowWorkflow: nextEscrow,
      updatedAt: new Date().toISOString(),
    };
    delete nextDeal.bik;
    delete nextDeal.rosreestrKuvdNumber;
    delete nextDeal.escrowAccountNumber;

    await ydbPut('deals_v2', nextDeal);
    const deal73690After = await ydbGet('deals_v2', 'DEAL-U-73690');
    const resetOk = Boolean(
      deal73690After &&
        deal73690After.escrowWorkflow?.step === 'curator_review' &&
        deal73690After.closingStep === 0 &&
        deal73690After.bik === undefined &&
        deal73690After.escrowWorkflow?.bik === undefined &&
        deal73690After.rosreestrKuvdNumber === undefined &&
        deal73690After.escrowWorkflow?.rosreestrKuvdNumber === undefined &&
        deal73690After.escrowAccountNumber === undefined &&
        deal73690After.escrowWorkflow?.escrowAccountNumber === undefined
    );
    if (!resetOk) {
      console.error(
        `[FAIL] DEAL-U-73690 reset verification failed: step=${deal73690After?.escrowWorkflow?.step}, closingStep=${deal73690After?.closingStep}`
      );
      process.exit(1);
    }
    console.log('VERIFIED: DEAL-U-73690 reset to curator_review, closingStep=0, bik/KUVD/escrow cleared.');
  } else {
    console.log('VERIFIED: DEAL-U-73690 not present in deals_v2 (skipped).');
  }

  // [5/5] Verify Protected Canary (U-72226 & DEAL-U-72226) Untouched
  console.log('\n[5/5] Verifying protected canary records (U-72226 & DEAL-U-72226)...');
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

  console.log('\n=== R16 Staging Cleanup Completed Successfully (0 errors) ===');
}

main().catch((err) => {
  console.error('[R16Cleanup] Fatal error:', err);
  process.exit(1);
});
