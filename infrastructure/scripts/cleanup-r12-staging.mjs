/**
 * infrastructure/scripts/cleanup-r12-staging.mjs
 * Staging QA Cleanup & Verification Script for Round 12 (R12 / P3-5).
 * Target: STAGING ONLY (etnkpeqnbmb1a6cocipk). NEVER touches Production or canary U-72226 / DEAL-U-72226.
 *
 * Usage:
 *   node infrastructure/scripts/cleanup-r12-staging.mjs            # executes cleanup & verifies (default)
 *   node infrastructure/scripts/cleanup-r12-staging.mjs --dry-run  # preview without mutating YDB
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

const DRY_RUN = process.argv.includes('--dry-run');
const APPLY = !DRY_RUN;
const MODE_LABEL = APPLY ? 'APPLY' : 'DRY-RUN';

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[CleanupR12] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const envVars = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const idx = trimmed.indexOf('=');
  if (idx > 0) envVars[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
}

const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';
const keyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretKey = envVars.YC_SECRET_ACCESS_KEY?.trim();

if (!ydbEndpoint || !keyId || !secretKey) {
  console.error('[CleanupR12] Missing staging YDB endpoint or YC credentials in .env.cloud.local');
  process.exit(1);
}

// Hard Staging-only safety assertion
if (!ydbEndpoint.includes('etnkpeqnbmb1a6cocipk') || ydbEndpoint.includes('etnckg937628mnid7tnb')) {
  console.error('[CleanupR12] SAFETY ABORT: Endpoint is not Staging YDB!');
  process.exit(1);
}

const V2_STAGING_TABLE_MAP = {
  users: 'users_v2',
  lots: 'lots_v2',
  deals: 'deals_v2',
  buyer_applications: 'buyer_applications_v2',
  seller_requests: 'seller_requests_v2',
  documents_vault: 'documents_vault_v2',
  pep_signatures: 'pep_signatures_v2',
  audit_logs: 'audit_logs_v2',
};

function resolveTable(table) {
  return V2_STAGING_TABLE_MAP[table] || table;
}

function assertNotCanary(id, item) {
  const sId = String(id || '').trim();
  const sLot = String(item?.lotCode || item?.lotId || '').trim();
  const sDeal = String(item?.dealId || '').trim();
  if (
    sId === 'U-72226' ||
    sId === 'DEAL-U-72226' ||
    sLot === 'U-72226' ||
    sDeal === 'DEAL-U-72226'
  ) {
    throw new Error(`CANARY PROTECTION VIOLATION: Attempted mutation on ${sId || sLot || sDeal}`);
  }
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

async function ydbScanAll(table) {
  const tableName = resolveTable(table);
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

async function ydbGet(table, id) {
  const res = await ydbCall('DynamoDB_20120810.GetItem', {
    TableName: resolveTable(table),
    Key: { id: { S: String(id) } },
  });
  return res.Item ? fromDynamo({ M: res.Item }) : null;
}

async function ydbPut(table, item, reason = '') {
  assertNotCanary(item?.id, item);
  const resolved = resolveTable(table);
  if (!APPLY) {
    console.log(`  [DRY-RUN] PUT ${resolved}/${item.id}${reason ? ` (${reason})` : ''}`);
    return;
  }
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: resolved,
    Item: toDynamo(item).M,
  });
  console.log(`  [APPLIED] PUT ${resolved}/${item.id}${reason ? ` (${reason})` : ''}`);
}

async function ydbDelete(table, id, item = null, reason = '') {
  assertNotCanary(id, item);
  const resolved = resolveTable(table);
  if (!APPLY) {
    console.log(`  [DRY-RUN] DELETE ${resolved}/${id}${reason ? ` (${reason})` : ''}`);
    return;
  }
  await ydbCall('DynamoDB_20120810.DeleteItem', {
    TableName: resolved,
    Key: { id: { S: String(id) } },
  });
  console.log(`  [APPLIED] DELETE ${resolved}/${id}${reason ? ` (${reason})` : ''}`);
}

let verifiedCount = 0;
let failedCount = 0;

function verify(label, passed, detail = '') {
  if (passed) {
    verifiedCount++;
    console.log(`  [VERIFIED] ${label}${detail ? ` (${detail})` : ''}`);
  } else {
    failedCount++;
    console.error(`  [FAILED]   ${label}${detail ? ` :: ${detail}` : ''}`);
  }
}

const R12_DUPLICATE_LOT_CODES = [
  'U-845848',
  'U-537558',
  'U-209790',
  'U-942990',
  'U-114323',
  'U-888230',
  'U-127273',
  'U-428495',
];
const R12_DUPLICATE_LOT_SET = new Set(R12_DUPLICATE_LOT_CODES);
const R12_DUPLICATE_DEAL_SET = new Set(R12_DUPLICATE_LOT_CODES.map((c) => `DEAL-${c}`));

const QA_BURNED_USER_ID = 'usr-cfa7a9a0-222';

const PRESERVED_PARTNER_IDS = new Set(['partner-qa-r3-001', 'partner-1795844543327']);
const EXPLICIT_STRAY_PARTNER_IDS = [
  'papp-9902636aed2f',
  'papp-de1314266811',
  'papp-c403ca873650',
  'papp-b0467eaa616f',
  'papp-569cee1b869e',
  'papp-d7d48fef0ed3',
  'papp-35bcaa0740e9',
  'papp-f895d2628af2',
  'papp-4ae7eb15bb97',
  'papp-4682c5f0d50c',
  'papp-73dd561d8d93',
  'doc-47f4de8d-e83b-4cde-ad2e-d0c3f512a709',
  'doc-b426550c-b5e7-4781-bce7-76f0e4d4eb30',
  'doc-fc56cf37-ac9c-4352-b376-f9ab59c59c6e',
  'doc-7a9bbbad-4600-4c39-97c0-1688aae46f5b',
];
const EXPLICIT_STRAY_PARTNER_SET = new Set(EXPLICIT_STRAY_PARTNER_IDS);

function isStrayQaPartner(row) {
  if (!row || !row.id) return false;
  const id = String(row.id);
  if (PRESERVED_PARTNER_IDS.has(id)) return false;
  if (EXPLICIT_STRAY_PARTNER_SET.has(id)) return true;

  const name = String(row.name || '').trim();
  const org = String(row.organization || row.company || '').trim();
  const email = String(row.email || '').trim().toLowerCase();

  if (name === '' && email) return true;
  if (email === 'notanemail') return true;
  if (
    email.includes('+r12') ||
    email.includes('+r10partner') ||
    email.includes('+r11fresh') ||
    email.includes('+r4d')
  ) {
    return true;
  }
  if (name.includes('QA R12') || org.includes('QA R12') || name.startsWith('R4D ')) {
    return true;
  }
  return false;
}

const PRESERVED_EMPLOYEE_IDS = new Set(['emp-1', 'emp-2']);

function isStrayQaEmployee(row) {
  if (!row || !row.id) return false;
  const id = String(row.id);
  if (PRESERVED_EMPLOYEE_IDS.has(id)) return false;
  if (id === 'doc-d6f51cb231f2' || id.startsWith('doc-')) return true;

  const email = String(row.email || '').trim().toLowerCase();
  const name = String(row.name || '').trim();
  if (email.includes('+r12') || name.includes('QA R12')) return true;
  return false;
}

async function main() {
  console.log(`=== DomExit Staging R12 Cleanup & Verification (${MODE_LABEL}) ===`);
  console.log(`Target YDB: ${ydbEndpoint}`);
  const nowIso = new Date().toISOString();

  // -------------------------------------------------------------------------
  // 1. Delete R12 Duplicate / Orphan Lots & linked records
  // -------------------------------------------------------------------------
  console.log('\n[1/6] Deleting R12 duplicate/orphan lots & linked records...');
  const [lots, deals, buyerApps, sellerReqs, docsVault, pepSigs] = await Promise.all([
    ydbScanAll('lots'),
    ydbScanAll('deals'),
    ydbScanAll('buyer_applications').catch(() => []),
    ydbScanAll('seller_requests').catch(() => []),
    ydbScanAll('documents_vault').catch(() => []),
    ydbScanAll('pep_signatures').catch(() => []),
  ]);

  const targetLotIds = new Set(R12_DUPLICATE_LOT_CODES);
  const targetDealIds = new Set(R12_DUPLICATE_DEAL_SET);
  let deletedLotsCount = 0;

  for (const lot of lots) {
    if (!lot?.id) continue;
    if (R12_DUPLICATE_LOT_SET.has(String(lot.id)) || R12_DUPLICATE_LOT_SET.has(String(lot.lotCode || ''))) {
      targetLotIds.add(String(lot.id));
      targetDealIds.add(`DEAL-${lot.id}`);
      await ydbDelete('lots', lot.id, lot, 'R12 duplicate/orphan lot');
      deletedLotsCount++;
    }
  }

  for (const deal of deals) {
    if (!deal?.id) continue;
    if (
      targetDealIds.has(String(deal.id)) ||
      targetLotIds.has(String(deal.lotId || '')) ||
      R12_DUPLICATE_LOT_SET.has(String(deal.lotCode || ''))
    ) {
      targetDealIds.add(String(deal.id));
      await ydbDelete('deals', deal.id, deal, 'linked R12 orphan deal');
    }
  }

  for (const app of buyerApps) {
    if (!app?.id) continue;
    if (
      targetLotIds.has(String(app.lotId || '')) ||
      R12_DUPLICATE_LOT_SET.has(String(app.lotCode || '')) ||
      targetDealIds.has(String(app.dealId || ''))
    ) {
      await ydbDelete('buyer_applications', app.id, app, 'linked R12 buyer_application');
    }
  }

  for (const req of sellerReqs) {
    if (!req?.id) continue;
    if (
      targetLotIds.has(String(req.lotId || '')) ||
      R12_DUPLICATE_LOT_SET.has(String(req.lotCode || '')) ||
      targetDealIds.has(String(req.dealId || ''))
    ) {
      await ydbDelete('seller_requests', req.id, req, 'linked R12 seller_request');
    }
  }

  for (const doc of docsVault) {
    if (!doc?.id) continue;
    if (
      targetLotIds.has(String(doc.lotId || '')) ||
      targetLotIds.has(String(doc.entityId || '')) ||
      R12_DUPLICATE_LOT_SET.has(String(doc.lotCode || '')) ||
      targetDealIds.has(String(doc.dealId || '')) ||
      targetDealIds.has(String(doc.entityId || ''))
    ) {
      await ydbDelete('documents_vault', doc.id, doc, 'linked R12 documents_vault');
    }
  }

  for (const sig of pepSigs) {
    if (!sig?.id) continue;
    if (
      R12_DUPLICATE_LOT_SET.has(String(sig.lotCode || '')) ||
      targetLotIds.has(String(sig.lotId || '')) ||
      targetDealIds.has(String(sig.dealId || ''))
    ) {
      await ydbDelete('pep_signatures', sig.id, sig, 'linked R12 pep_signature');
    }
  }

  console.log(`  * Processed ${deletedLotsCount} R12 lot deletions.`);
  for (const code of R12_DUPLICATE_LOT_CODES) {
    const remaining = await ydbGet('lots', code);
    verify(`Lot ${code} absent from lots_v2`, remaining === null, remaining ? `still exists` : 'deleted');
  }

  // -------------------------------------------------------------------------
  // 2. Delete QA User usr-cfa7a9a0-222 (burned password)
  // -------------------------------------------------------------------------
  console.log(`\n[2/6] Deleting QA user ${QA_BURNED_USER_ID}...`);
  const burnedUser = await ydbGet('users', QA_BURNED_USER_ID);
  if (burnedUser) {
    await ydbDelete('users', QA_BURNED_USER_ID, burnedUser, 'burned password QA user');
  } else {
    console.log(`  = users_v2/${QA_BURNED_USER_ID} already absent`);
  }

  const [consents, bindings] = await Promise.all([
    ydbScanAll('user_consents').catch(() => []),
    ydbScanAll('telegram_bindings').catch(() => []),
  ]);
  for (const c of consents) {
    if (c?.id && (c.userId === QA_BURNED_USER_ID || c.user_id === QA_BURNED_USER_ID)) {
      await ydbDelete('user_consents', c.id, c, `consent for ${QA_BURNED_USER_ID}`);
    }
  }
  for (const b of bindings) {
    if (b?.id && (b.userId === QA_BURNED_USER_ID || b.id === `user:${QA_BURNED_USER_ID}`)) {
      await ydbDelete('telegram_bindings', b.id, b, `telegram binding for ${QA_BURNED_USER_ID}`);
    }
  }

  const burnedUserAfter = await ydbGet('users', QA_BURNED_USER_ID);
  verify(
    `User ${QA_BURNED_USER_ID} absent from users_v2`,
    burnedUserAfter === null,
    burnedUserAfter ? 'still exists' : 'deleted'
  );

  // -------------------------------------------------------------------------
  // 3. Reset Legacy DEAL-U-73690
  // -------------------------------------------------------------------------
  console.log('\n[3/6] Resetting legacy DEAL-U-73690...');
  const deal73690 = await ydbGet('deals', 'DEAL-U-73690');
  if (!deal73690) {
    verify('DEAL-U-73690 exists in deals_v2 before reset', false, 'DEAL-U-73690 not found');
  } else {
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
      updatedAt: nowIso,
    };
    delete nextDeal.bik;
    delete nextDeal.rosreestrKuvdNumber;
    delete nextDeal.escrowAccountNumber;

    await ydbPut('deals', nextDeal, 'reset DEAL-U-73690 to curator_review / closingStep 0');

    const dealAfter = await ydbGet('deals', 'DEAL-U-73690');
    const resetOk = Boolean(
      dealAfter &&
        dealAfter.escrowWorkflow?.step === 'curator_review' &&
        dealAfter.closingStep === 0 &&
        dealAfter.bik === undefined &&
        dealAfter.escrowWorkflow?.bik === undefined &&
        dealAfter.rosreestrKuvdNumber === undefined &&
        dealAfter.escrowWorkflow?.rosreestrKuvdNumber === undefined &&
        dealAfter.escrowAccountNumber === undefined &&
        dealAfter.escrowWorkflow?.escrowAccountNumber === undefined
    );
    verify(
      'DEAL-U-73690 reset (step=curator_review, closingStep=0, bik/rosreestrKuvdNumber/escrowAccountNumber cleared)',
      resetOk,
      `step=${dealAfter?.escrowWorkflow?.step}, closingStep=${dealAfter?.closingStep}`
    );
  }

  // -------------------------------------------------------------------------
  // 4. Delete Stray QA Partners (partner_applications & partners)
  // -------------------------------------------------------------------------
  console.log('\n[4/6] Deleting stray QA partners...');
  for (const tbl of ['partner_applications', 'partners']) {
    const rows = await ydbScanAll(tbl).catch(() => []);
    for (const row of rows) {
      if (isStrayQaPartner(row)) {
        await ydbDelete(tbl, row.id, row, 'stray QA partner');
      }
    }
  }

  let partnerFail = 0;
  for (const pid of EXPLICIT_STRAY_PARTNER_IDS) {
    const [inApp, inPartners] = await Promise.all([
      ydbGet('partner_applications', pid),
      ydbGet('partners', pid),
    ]);
    if (inApp !== null || inPartners !== null) {
      partnerFail++;
      verify(`Stray partner ${pid} absent`, false, `partner_applications=${Boolean(inApp)}, partners=${Boolean(inPartners)}`);
    }
  }
  if (partnerFail === 0) {
    verify(
      `All ${EXPLICIT_STRAY_PARTNER_IDS.length} explicit stray QA partners absent from partner_applications & partners`,
      true
    );
  }

  // -------------------------------------------------------------------------
  // 5. Delete Stray QA Employees (employees & companion users_v2)
  // -------------------------------------------------------------------------
  console.log('\n[5/6] Deleting stray QA employees...');
  const employees = await ydbScanAll('employees').catch(() => []);
  for (const emp of employees) {
    if (isStrayQaEmployee(emp)) {
      await ydbDelete('employees', emp.id, emp, 'stray QA employee');
    }
  }

  const qaEmpUser = await ydbGet('users', 'doc-5db724353a23');
  if (qaEmpUser) {
    await ydbDelete('users', 'doc-5db724353a23', qaEmpUser, 'stray QA R12 employee user');
  }

  const [qaEmpAfter, qaEmpUserAfter, emp1, emp2] = await Promise.all([
    ydbGet('employees', 'doc-d6f51cb231f2'),
    ydbGet('users', 'doc-5db724353a23'),
    ydbGet('employees', 'emp-1'),
    ydbGet('employees', 'emp-2'),
  ]);

  verify('Employee doc-d6f51cb231f2 absent from employees', qaEmpAfter === null);
  verify('User doc-5db724353a23 absent from users_v2', qaEmpUserAfter === null);
  verify('Canonical employees emp-1 & emp-2 preserved', Boolean(emp1 && emp2));

  // -------------------------------------------------------------------------
  // 6. Canary Protection Verification
  // -------------------------------------------------------------------------
  console.log('\n[6/6] Verifying canary protection (U-72226 & DEAL-U-72226)...');
  const [canaryLot, canaryDeal] = await Promise.all([
    ydbGet('lots', 'U-72226'),
    ydbGet('deals', 'DEAL-U-72226'),
  ]);
  verify(
    'Canary U-72226 & DEAL-U-72226 intact',
    Boolean(canaryLot && canaryDeal),
    `lot=${Boolean(canaryLot)}, deal=${Boolean(canaryDeal)}`
  );

  console.log(`\n=== Staging R12 Cleanup Summary (${MODE_LABEL}): ${verifiedCount} VERIFIED, ${failedCount} FAILED ===`);
  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[CleanupR12] FATAL:', err);
  process.exit(1);
});
