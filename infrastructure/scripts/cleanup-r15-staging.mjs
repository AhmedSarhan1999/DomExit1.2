/**
 * infrastructure/scripts/cleanup-r15-staging.mjs
 * Idempotent R15 Staging Test Data Cleanup & Canary Verification.
 *
 * Strict Safety Invariants:
 *  1. STAGING ONLY (reads manifest.staging.ydbDocApiEndpoint; aborts if production endpoint detected).
 *  2. CANARY PROTECTION: NEVER mutates or deletes U-72226, DEAL-U-72226, or sreq-U-72226.
 *  3. Emits explicit VERIFIED logs and exits 1 on any verification failure.
 *
 * Usage:
 *   node infrastructure/scripts/cleanup-r15-staging.mjs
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

const R15_EXPLICIT_LOT_IDS = ['U-702853', 'U-691376', 'U-642268'];
const R15_EXPLICIT_DEAL_IDS = ['DEAL-4FAE8132B789', 'DEAL-404A06E1B1A1'];
const R15_EXPLICIT_PARTNER_APP_IDS = ['papp-46912e500cb4', 'papp-36ef5811ee2c'];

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
  console.error('[R15Cleanup] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[R15Cleanup] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[R15Cleanup] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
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
  console.error('[R15Cleanup] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY in .env.cloud.local');
  process.exit(1);
}

function hmac(key, str) {
  return crypto.createHmac('sha256', key).update(str).digest();
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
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

function isR15TestUser(u) {
  if (!u?.id) return false;
  const role = String(u.role || '').toLowerCase();
  const activeRole = String(u.activeRole || '').toLowerCase();
  if (role === 'owner' || role === 'admin' || role === 'employee' || activeRole === 'owner' || activeRole === 'employee') {
    return false;
  }
  const email = String(u.email || '').trim().toLowerCase();
  const id = String(u.id || '').trim();
  const name = String(u.name || '').trim();
  return (
    /\+r15[a-z0-9_-]*@/i.test(email) ||
    /r15/i.test(id) ||
    /^r15\b/i.test(name)
  );
}

async function main() {
  console.log('=== DomExit R15 Staging Cleanup (STAGING ONLY) ===');
  console.log(`Target Staging YDB Endpoint: ${ydbEndpoint}`);

  // 1. Identify & Delete R15 Lots + linked seller_requests_v2 + buyer_applications_v2
  const allLots = await ydbScanAll('lots_v2');
  const lotIdsToDelete = new Set(R15_EXPLICIT_LOT_IDS);
  for (const l of allLots) {
    if (!l?.id) continue;
    const idNorm = String(l.id).trim().toUpperCase();
    if (idNorm === 'U-72226') continue;
    if (
      /r15/i.test(String(l.id || '')) ||
      /r15/i.test(String(l.lotCode || '')) ||
      /r15/i.test(String(l.complexName || ''))
    ) {
      lotIdsToDelete.add(l.id);
    }
  }

  console.log(`\n[1/5] Deleting ${lotIdsToDelete.size} R15 test lots (and linked seller_requests_v2)...`);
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

  const allSellerReqs = await ydbScanAll('seller_requests_v2');
  let deletedSellerReqsCount = 0;
  for (const sreq of allSellerReqs) {
    if (!sreq?.id) continue;
    if (
      lotIdsToDelete.has(String(sreq.lotCode || '').trim()) ||
      lotIdsToDelete.has(String(sreq.id || '').trim()) ||
      /r15/i.test(String(sreq.sellerName || '')) ||
      /r15/i.test(String(sreq.id || ''))
    ) {
      assertNotCanary(sreq.id);
      assertNotCanary(sreq.lotCode);
      await ydbDelete('seller_requests_v2', sreq.id);
      deletedSellerReqsCount++;
      console.log(`  - Deleted linked seller_requests_v2/${sreq.id} (lotCode=${sreq.lotCode || 'n/a'})`);
    }
  }

  const postLotChecks = await Promise.all(Array.from(lotIdsToDelete).map((id) => ydbGet('lots_v2', id)));
  const remainingLots = Array.from(lotIdsToDelete).filter((_, i) => Boolean(postLotChecks[i]));
  if (remainingLots.length > 0) {
    console.error(`[FAIL] R15 lots still present after delete: ${remainingLots.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${lotIdsToDelete.size} R15 lots absent from lots_v2 (deleted=${deletedLotsCount}, linkedSellerRequestsDeleted=${deletedSellerReqsCount}).`
  );

  // 2. Delete R15 Deals
  console.log(`\n[2/5] Deleting R15 test deals...`);
  const dealIdsToDelete = new Set(R15_EXPLICIT_DEAL_IDS);
  const allDeals = await ydbScanAll('deals_v2');
  for (const d of allDeals) {
    if (!d?.id) continue;
    if (String(d.id).trim().toUpperCase() === 'DEAL-U-72226' || String(d.lotCode || '').trim().toUpperCase() === 'U-72226') {
      continue;
    }
    if (
      lotIdsToDelete.has(String(d.lotCode || '').trim()) ||
      lotIdsToDelete.has(String(d.lotId || '').trim()) ||
      /r15/i.test(String(d.id || ''))
    ) {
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

  const postDealChecks = await Promise.all(Array.from(dealIdsToDelete).map((id) => ydbGet('deals_v2', id)));
  const remainingDeals = Array.from(dealIdsToDelete).filter((_, i) => Boolean(postDealChecks[i]));
  if (remainingDeals.length > 0) {
    console.error(`[FAIL] R15 deals still present after delete: ${remainingDeals.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${dealIdsToDelete.size} R15 deals absent from deals_v2 (deleted=${deletedDealsCount}).`
  );

  // 3. Delete R15 Test Accounts + linked buy_boxes_v2, buyer_applications_v2, pep_signatures_v2
  console.log(`\n[3/5] Deleting R15 test user accounts and linked records...`);
  const allUsers = await ydbScanAll('users_v2');
  const r15Users = allUsers.filter(isR15TestUser);
  const r15UserIds = new Set(r15Users.map((u) => u.id));
  const r15Emails = new Set(r15Users.map((u) => String(u.email || '').trim().toLowerCase()).filter(Boolean));

  let deletedUsersCount = 0;
  for (const u of r15Users) {
    await ydbDelete('users_v2', u.id);
    deletedUsersCount++;
    console.log(`  - Deleted user users_v2/${u.id} (${u.email || u.name || 'unnamed'})`);

    const bbId = `bb:${u.id}`;
    const existingBb = await ydbGet('buy_boxes_v2', bbId);
    if (existingBb) {
      await ydbDelete('buy_boxes_v2', bbId);
      console.log(`  - Deleted linked buy_boxes_v2/${bbId}`);
    }
  }

  const allBuyerApps = await ydbScanAll('buyer_applications_v2');
  let deletedBuyerAppsCount = 0;
  for (const app of allBuyerApps) {
    if (!app?.id) continue;
    const appLot = String(app.lotCode || '').trim();
    const appBuyerId = String(app.buyerUserId || '').trim();
    const appEmail = String(app.buyerEmail || '').trim().toLowerCase();
    if (lotIdsToDelete.has(appLot) || r15UserIds.has(appBuyerId) || r15Emails.has(appEmail) || /r15/i.test(appEmail)) {
      assertNotCanary(appLot);
      await ydbDelete('buyer_applications_v2', app.id);
      deletedBuyerAppsCount++;
      console.log(`  - Deleted buyer_applications_v2/${app.id}`);
    }
  }

  const allPepSigs = await ydbScanAll('pep_signatures_v2');
  let deletedPepSigsCount = 0;
  for (const sig of allPepSigs) {
    if (!sig?.id) continue;
    const sigLot = String(sig.lotCode || '').trim();
    const sigUid = String(sig.userId || '').trim();
    if (lotIdsToDelete.has(sigLot) || r15UserIds.has(sigUid)) {
      assertNotCanary(sigLot);
      await ydbDelete('pep_signatures_v2', sig.id);
      deletedPepSigsCount++;
      console.log(`  - Deleted pep_signatures_v2/${sig.id}`);
    }
  }

  const postUserChecks = await Promise.all(Array.from(r15UserIds).map((id) => ydbGet('users_v2', id)));
  const remainingUsers = Array.from(r15UserIds).filter((_, i) => Boolean(postUserChecks[i]));
  if (remainingUsers.length > 0) {
    console.error(`[FAIL] R15 test users still present after delete: ${remainingUsers.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${r15UserIds.size} R15 test accounts absent from users_v2 (deleted=${deletedUsersCount}, buyerAppsDeleted=${deletedBuyerAppsCount}, pepSigsDeleted=${deletedPepSigsCount}).`
  );

  // 4. Clear Pending / Stray Partner Applications
  console.log(`\n[4/5] Clearing pending/stray partner applications...`);
  const partnerTables = ['partners', 'partner_applications'];
  const partnerIdsToDelete = new Set(R15_EXPLICIT_PARTNER_APP_IDS);

  for (const tbl of partnerTables) {
    const rows = await ydbScanAll(tbl);
    for (const r of rows) {
      if (!r?.id) continue;
      if (
        /r15/i.test(String(r.id || '')) ||
        /r15/i.test(String(r.email || '')) ||
        /r15/i.test(String(r.name || ''))
      ) {
        partnerIdsToDelete.add(r.id);
      }
    }
  }

  let deletedPartnerAppsCount = 0;
  for (const tbl of partnerTables) {
    for (const pid of partnerIdsToDelete) {
      const existing = await ydbGet(tbl, pid);
      if (existing) {
        await ydbDelete(tbl, pid);
        deletedPartnerAppsCount++;
        console.log(`  - Deleted ${tbl}/${pid} (${existing.email || existing.status || 'stray'})`);
      }
    }
  }

  for (const tbl of partnerTables) {
    const checks = await Promise.all(Array.from(partnerIdsToDelete).map((id) => ydbGet(tbl, id)));
    const remaining = Array.from(partnerIdsToDelete).filter((_, i) => Boolean(checks[i]));
    if (remaining.length > 0) {
      console.error(`[FAIL] Partner applications still present in ${tbl}: ${remaining.join(', ')}`);
      process.exit(1);
    }
  }
  console.log(
    `VERIFIED: All ${partnerIdsToDelete.size} target partner applications absent from partners & partner_applications (deleted=${deletedPartnerAppsCount}).`
  );

  // 5. Verify Protected Canary (U-72226 & DEAL-U-72226) Untouched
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

  console.log('\n=== R15 Staging Cleanup Completed Successfully (0 errors) ===');
}

main().catch((err) => {
  console.error('[R15Cleanup] Fatal error:', err);
  process.exit(1);
});
