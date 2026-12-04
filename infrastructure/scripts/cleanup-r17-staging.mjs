/**
 * infrastructure/scripts/cleanup-r17-staging.mjs
 * Idempotent R16/R17 Staging QA Data Cleanup & Canary Verification (STAGING ONLY).
 * Never touches U-72226 / DEAL-U-72226 / sreq-U-72226. Exits 1 on any failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_PATH = path.join(ROOT_DIR, '.env.cloud.local');

const LOT_IDS = ['U-239370', 'U-790713', 'U-146475'];
const DEAL_IDS = ['DEAL-D48C4EC4E294'];
const DOC_PREFIX = 'doc-r17-';

function assertNotCanary(id) {
  const norm = String(id || '').trim().toUpperCase();
  if (norm === 'U-72226' || norm === 'DEAL-U-72226' || norm === 'SREQ-U-72226') {
    throw new Error(`CANARY PROTECTION VIOLATION: Refusing to touch protected canary record ${id}`);
  }
}

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[R17Cleanup] Missing cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';
if (!ydbEndpoint) {
  console.error('[R17Cleanup] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[R17Cleanup] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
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
  console.error('[R17Cleanup] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY');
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
  const canonicalRequest = ['POST', url.pathname || '/', '', canonicalHeaders, signedHeaders, sha256Hex(body)].join('\n');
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
  if (!res.ok) throw new Error(`YDB ${target} failed HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

async function ydbGet(table, id) {
  const res = await ydbCall('DynamoDB_20120810.GetItem', { TableName: table, Key: { id: { S: String(id) } } });
  return res.Item ? fromDynamo({ M: res.Item }) : null;
}

async function ydbDelete(table, id) {
  assertNotCanary(id);
  await ydbCall('DynamoDB_20120810.DeleteItem', { TableName: table, Key: { id: { S: String(id) } } });
}

async function ydbScanAll(table) {
  const items = [];
  let start;
  do {
    const payload = { TableName: table };
    if (start) payload.ExclusiveStartKey = start;
    const res = await ydbCall('DynamoDB_20120810.Scan', payload);
    for (const row of res.Items || []) items.push(fromDynamo({ M: row }));
    start = res.LastEvaluatedKey;
  } while (start);
  return items;
}

async function main() {
  console.log('=== DomExit R17 Staging Cleanup (STAGING ONLY) ===');
  console.log(`Target Staging YDB Endpoint: ${ydbEndpoint}`);
  const lotsUpper = new Set(LOT_IDS.map((x) => x.toUpperCase()));

  // [1/4] Lots + linked seller_requests / buyer_applications / pep_signatures
  console.log(`\n[1/4] Deleting ${LOT_IDS.length} R16/R17 lots and linked records...`);
  let lotsDeleted = 0;
  for (const id of LOT_IDS) {
    assertNotCanary(id);
    const ex = await ydbGet('lots_v2', id);
    if (ex) {
      await ydbDelete('lots_v2', id);
      lotsDeleted++;
      console.log(`  - Deleted lots_v2/${id} (${ex.complexName || 'unnamed'})`);
    } else {
      console.log(`  - Already absent lots_v2/${id} (idempotent skip)`);
    }
  }
  const linked = { seller_requests_v2: 0, buyer_applications_v2: 0, pep_signatures_v2: 0 };
  for (const tbl of Object.keys(linked)) {
    for (const r of await ydbScanAll(tbl).catch(() => [])) {
      if (!r?.id) continue;
      const code = String(r.lotCode || '').trim().toUpperCase();
      const lid = String(r.lotId || '').trim().toUpperCase();
      if (lotsUpper.has(code) || lotsUpper.has(lid)) {
        assertNotCanary(r.lotCode);
        await ydbDelete(tbl, r.id);
        linked[tbl]++;
        console.log(`  - Deleted linked ${tbl}/${r.id}`);
      }
    }
  }
  const lotChecks = await Promise.all(LOT_IDS.map((id) => ydbGet('lots_v2', id)));
  const lotsLeft = LOT_IDS.filter((_, i) => lotChecks[i]);
  if (lotsLeft.length) {
    console.error(`[FAIL] Lots still present: ${lotsLeft.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `VERIFIED: All ${LOT_IDS.length} R16/R17 lots absent from lots_v2 (deleted=${lotsDeleted}, linked=${JSON.stringify(linked)}).`
  );

  // [2/4] Deals (+ any deal on target lots)
  console.log('\n[2/4] Deleting R16/R17 deals...');
  const dealIds = new Set(DEAL_IDS);
  for (const d of await ydbScanAll('deals_v2')) {
    if (!d?.id) continue;
    const code = String(d.lotCode || '').trim().toUpperCase();
    const lid = String(d.lotId || '').trim().toUpperCase();
    if (String(d.id).toUpperCase() === 'DEAL-U-72226' || code === 'U-72226' || lid === 'U-72226') continue;
    if (lotsUpper.has(code) || lotsUpper.has(lid)) dealIds.add(d.id);
  }
  let dealsDeleted = 0;
  for (const id of dealIds) {
    assertNotCanary(id);
    const ex = await ydbGet('deals_v2', id);
    if (ex) {
      assertNotCanary(ex.lotCode);
      await ydbDelete('deals_v2', id);
      dealsDeleted++;
      console.log(`  - Deleted deals_v2/${id} (lotCode=${ex.lotCode || 'n/a'})`);
    } else {
      console.log(`  - Already absent deals_v2/${id} (idempotent skip)`);
    }
  }
  const dealChecks = await Promise.all([...dealIds].map((id) => ydbGet('deals_v2', id)));
  const dealsLeft = [...dealIds].filter((_, i) => dealChecks[i]);
  if (dealsLeft.length) {
    console.error(`[FAIL] Deals still present: ${dealsLeft.join(', ')}`);
    process.exit(1);
  }
  console.log(`VERIFIED: All ${dealIds.size} R16/R17 deals absent from deals_v2 (deleted=${dealsDeleted}).`);

  // [3/4] Test documents doc-r17-* (plus docs linked to deleted lots/deals)
  console.log(`\n[3/4] Deleting test documents (${DOC_PREFIX}*)...`);
  const dealsUpper = new Set([...dealIds].map((x) => String(x).toUpperCase()));
  let docsDeleted = 0;
  const docTargets = [];
  for (const doc of await ydbScanAll('documents_vault_v2').catch(() => [])) {
    if (!doc?.id) continue;
    const refs = [doc.lotCode, doc.lotId, doc.entityId, doc.dealId].map((x) => String(x || '').trim().toUpperCase());
    if (
      String(doc.id).startsWith(DOC_PREFIX) ||
      refs.some((r) => lotsUpper.has(r) || dealsUpper.has(r))
    ) {
      assertNotCanary(doc.id);
      refs.forEach(assertNotCanary);
      await ydbDelete('documents_vault_v2', doc.id);
      docTargets.push(doc.id);
      docsDeleted++;
      console.log(`  - Deleted documents_vault_v2/${doc.id}`);
    }
  }
  const docChecks = await Promise.all(docTargets.map((id) => ydbGet('documents_vault_v2', id)));
  if (docChecks.some(Boolean)) {
    console.error('[FAIL] Test documents still present after delete');
    process.exit(1);
  }
  console.log(`VERIFIED: Test documents cleanup complete (deleted=${docsDeleted}).`);

  // [4/4] Canary
  console.log('\n[4/4] Verifying protected canary records (U-72226 & DEAL-U-72226)...');
  const [cLot, cDeal] = await Promise.all([ydbGet('lots_v2', 'U-72226'), ydbGet('deals_v2', 'DEAL-U-72226')]);
  if (!cLot || !cDeal) {
    console.error(`[FAIL] Canary check failed: U-72226=${Boolean(cLot)}, DEAL-U-72226=${Boolean(cDeal)}`);
    process.exit(1);
  }
  console.log(`VERIFIED: Protected canary intact (U-72226 status=${cLot.status}, DEAL-U-72226 stage=${cDeal.stage}).`);
  console.log('\n=== R17 Staging Cleanup Completed Successfully (0 errors) ===');
}

main().catch((err) => {
  console.error('[R17Cleanup] Fatal error:', err);
  process.exit(1);
});
