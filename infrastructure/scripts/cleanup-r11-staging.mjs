/**
 * infrastructure/scripts/cleanup-r11-staging.mjs
 * Staging QA Cleanup & Reconciliation Script for Round 11 (R11).
 * Target: STAGING ONLY (etnkpeqnbmb1a6cocipk). NEVER touches Production or canary U-72226.
 *
 * Usage:
 *   node infrastructure/scripts/cleanup-r11-staging.mjs            # --dry-run (default)
 *   node infrastructure/scripts/cleanup-r11-staging.mjs --dry-run  # explicit dry-run
 *   node infrastructure/scripts/cleanup-r11-staging.mjs --apply    # apply mutations to Staging YDB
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

const APPLY = process.argv.includes('--apply');
const MODE_LABEL = APPLY ? 'APPLY' : 'DRY-RUN';

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[CleanupR11] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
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
  console.error('[CleanupR11] Missing staging YDB endpoint or YC credentials in .env.cloud.local');
  process.exit(1);
}

// Hard Staging-only safety assertion
if (!ydbEndpoint.includes('etnkpeqnbmb1a6cocipk') || ydbEndpoint.includes('etnckg937628mnid7tnb')) {
  console.error('[CleanupR11] SAFETY ABORT: Endpoint is not Staging YDB!');
  process.exit(1);
}

const V2_STAGING_TABLE_MAP = {
  users: 'users_v2',
  lots: 'lots_v2',
  deals: 'deals_v2',
  documents_vault: 'documents_vault_v2',
  journal_articles: 'journal_articles_v2',
};

function resolveTable(table) {
  return V2_STAGING_TABLE_MAP[table] || table;
}

function assertNotCanary(id, item) {
  const sId = String(id || '');
  const sLot = String(item?.lotCode || item?.lotId || '');
  const sDeal = String(item?.dealId || '');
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

const ORPHAN_LOT_CODES = new Set(['U-31745', 'U-92997', 'U-795321']);
const ORPHAN_DEAL_IDS = new Set(['DEAL-U-31745', 'DEAL-U-92997', 'DEAL-U-795321']);
const TERMINAL_APP_STATUSES = new Set(['closed', 'cancelled', 'rejected', 'expired', 'withdrawn']);

function isQaLeftoverPartner(row) {
  if (!row) return false;
  const raw = JSON.stringify(row);
  if (raw.includes('U-72226')) return false;
  const name = String(row.name || '').trim();
  const org = String(row.organization || row.company || '').trim();
  const email = String(row.email || '').trim();
  const phone = String(row.phone || '').trim();

  const hasXssOrEncoded =
    raw.includes('XSSMARK') ||
    raw.includes('&lt;b&gt;') ||
    raw.includes('&amp;quot;') ||
    raw.includes('<script');
  const isEmptyR4dProbe =
    (raw.includes('R4D') && !email && !phone) ||
    (String(row.id || '').includes('R4D') && (!name || !org)) ||
    (!name && !org && !email && !phone);

  return hasXssOrEncoded || isEmptyR4dProbe;
}

function stripStaleDomexitOwner(obj) {
  let changed = false;
  const next = { ...obj };
  const chatId = String(next.telegramChatId || next.chatId || '').trim();
  const isAhmedChat = chatId === '5705774365';

  if (next.telegramUsername === 'domexit_owner' || next.telegram === '@domexit_owner' || next.username === 'domexit_owner') {
    if (isAhmedChat) {
      if ('telegramUsername' in next && next.telegramUsername !== 'ahmed_spb') {
        next.telegramUsername = 'ahmed_spb';
        changed = true;
      }
      if ('telegram' in next && next.telegram !== '@ahmed_spb') {
        next.telegram = '@ahmed_spb';
        changed = true;
      }
      if ('username' in next && next.username !== 'ahmed_spb') {
        next.username = 'ahmed_spb';
        changed = true;
      }
    } else {
      if (next.telegramUsername === 'domexit_owner') {
        delete next.telegramUsername;
        changed = true;
      }
      if (next.telegram === '@domexit_owner') {
        delete next.telegram;
        changed = true;
      }
      if (next.username === 'domexit_owner') {
        delete next.username;
        changed = true;
      }
    }
  }
  return { next, changed };
}

async function main() {
  console.log(`=== Staging R11 Cleanup & Reconciliation (${MODE_LABEL}) ===`);
  console.log(`Target YDB: ${ydbEndpoint}`);
  const nowIso = new Date().toISOString();

  // 1. Delete R11 orphan lots & deals + linked buyer_applications / documents_vault_v2
  console.log('\n[1/7] Cleaning R11 orphan lots/deals (U-31745, U-92997, U-795321)...');
  const [lots, deals, buyerApps, docsVault] = await Promise.all([
    ydbScanAll('lots'),
    ydbScanAll('deals'),
    ydbScanAll('buyer_applications').catch(() => []),
    ydbScanAll('documents_vault').catch(() => []),
  ]);

  const orphanLotIds = new Set(ORPHAN_LOT_CODES);
  const orphanDealIds = new Set(ORPHAN_DEAL_IDS);

  for (const l of lots) {
    if (!l?.id) continue;
    if (ORPHAN_LOT_CODES.has(String(l.id)) || ORPHAN_LOT_CODES.has(String(l.lotCode || ''))) {
      orphanLotIds.add(String(l.id));
      await ydbDelete('lots', l.id, l, 'R11 orphan lot');
    }
  }

  for (const d of deals) {
    if (!d?.id) continue;
    if (
      ORPHAN_DEAL_IDS.has(String(d.id)) ||
      ORPHAN_LOT_CODES.has(String(d.lotCode || '')) ||
      orphanLotIds.has(String(d.lotId || ''))
    ) {
      orphanDealIds.add(String(d.id));
      await ydbDelete('deals', d.id, d, 'R11 orphan deal');
    }
  }

  for (const app of buyerApps) {
    if (!app?.id) continue;
    if (
      orphanLotIds.has(String(app.lotId || '')) ||
      ORPHAN_LOT_CODES.has(String(app.lotCode || '')) ||
      orphanDealIds.has(String(app.dealId || ''))
    ) {
      await ydbDelete('buyer_applications', app.id, app, 'orphan buyer_application');
    }
  }

  for (const doc of docsVault) {
    if (!doc?.id) continue;
    if (
      orphanLotIds.has(String(doc.lotId || '')) ||
      orphanLotIds.has(String(doc.entityId || '')) ||
      ORPHAN_LOT_CODES.has(String(doc.lotCode || '')) ||
      orphanDealIds.has(String(doc.dealId || '')) ||
      orphanDealIds.has(String(doc.entityId || ''))
    ) {
      await ydbDelete('documents_vault', doc.id, doc, 'orphan documents_vault_v2');
    }
  }

  // 2. Revert closed lot U-90783 & reconcile active buyer_applications on U-90783
  console.log('\n[2/7] Reverting closed lot U-90783 & reconciling buyer_applications...');
  for (const l of lots) {
    if (!l?.id) continue;
    if (l.id === 'U-90783' || l.lotCode === 'U-90783') {
      const needsUpdate =
        l.status !== 'closed' ||
        l.isPublished !== false ||
        l.isApproved !== false ||
        l.dropConfig?.waveStatus !== 'closed';
      if (needsUpdate) {
        const updatedLot = {
          ...l,
          status: 'closed',
          isPublished: false,
          isApproved: false,
          dropConfig: {
            ...(l.dropConfig || {}),
            waveStatus: 'closed',
          },
          updatedAt: nowIso,
        };
        await ydbPut('lots', updatedLot, 'revert U-90783 to closed');
      } else {
        console.log('  = U-90783 already closed & unpublished');
      }
    }
  }

  for (const app of buyerApps) {
    if (!app?.id) continue;
    if (app.lotId === 'U-90783' || app.lotCode === 'U-90783') {
      const st = String(app.status || '').toLowerCase();
      const qst = String(app.queueStatus || '').toLowerCase();
      if (!TERMINAL_APP_STATUSES.has(st) || !TERMINAL_APP_STATUSES.has(qst)) {
        await ydbPut(
          'buyer_applications',
          {
            ...app,
            status: 'closed',
            queueStatus: 'closed',
            updatedAt: nowIso,
          },
          'reconcile stale active buyer_application on U-90783'
        );
      }
    }
  }

  // 3. Normalize U-R11-PUB01 curator fields & deduplicate U-927272
  console.log('\n[3/7] Normalizing U-R11-PUB01 curator fields & checking U-927272 duplicates...');
  for (const l of lots) {
    if (!l?.id) continue;
    if (l.id === 'U-R11-PUB01' || l.lotCode === 'U-R11-PUB01') {
      if (
        l.assignedEmployeeId !== 'usr-staff-002' ||
        l.assignedCuratorId !== 'usr-staff-002' ||
        l.curatorEmployeeId !== 'usr-staff-002'
      ) {
        await ydbPut(
          'lots',
          {
            ...l,
            assignedEmployeeId: 'usr-staff-002',
            assignedCuratorId: 'usr-staff-002',
            curatorEmployeeId: 'usr-staff-002',
            updatedAt: nowIso,
          },
          'normalize U-R11-PUB01 curator fields to usr-staff-002'
        );
      } else {
        console.log('  = U-R11-PUB01 curator fields already canonical');
      }
    }
  }

  const dup927272 = lots
    .filter((l) => l && l.lotCode === 'U-927272')
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
  if (dup927272.length > 1) {
    console.log(`  * Found ${dup927272.length} rows with lotCode=U-927272; keeping newest ${dup927272[0].id}`);
    for (const older of dup927272.slice(1)) {
      await ydbDelete('lots', older.id, older, 'older duplicate lotCode=U-927272');
    }
  } else {
    console.log(`  = lotCode=U-927272 count is ${dup927272.length} (no duplicates)`);
  }

  // 4. Clean QA leftovers in partner_applications & partners
  console.log('\n[4/7] Cleaning QA leftovers in partner_applications & partners...');
  for (const tbl of ['partner_applications', 'partners']) {
    const rows = await ydbScanAll(tbl).catch(() => []);
    for (const row of rows) {
      if (!row?.id) continue;
      if (isQaLeftoverPartner(row)) {
        await ydbDelete(tbl, row.id, row, 'QA/XSS leftover');
      }
    }
  }

  // 5. Fix stale telegramUsername: 'domexit_owner' / '@domexit_owner' on usr-owner-001
  console.log('\n[5/7] Fixing stale domexit_owner Telegram handle on usr-owner-001...');
  const ownerUser = await ydbGet('users', 'usr-owner-001');
  if (ownerUser) {
    const { next, changed } = stripStaleDomexitOwner(ownerUser);
    if (changed) {
      next.updatedAt = nowIso;
      await ydbPut('users', next, 'fix stale domexit_owner');
    } else {
      console.log('  = users_v2/usr-owner-001 has no stale domexit_owner');
    }
  }

  const employees = await ydbScanAll('employees').catch(() => []);
  for (const emp of employees) {
    if (!emp?.id) continue;
    if (
      emp.id === 'usr-owner-001' ||
      emp.userId === 'usr-owner-001' ||
      emp.telegram === '@domexit_owner' ||
      emp.telegramUsername === 'domexit_owner'
    ) {
      const { next, changed } = stripStaleDomexitOwner(emp);
      if (changed) {
        next.updatedAt = nowIso;
        await ydbPut('employees', next, 'fix stale domexit_owner');
      }
    }
  }

  const bindings = await ydbScanAll('telegram_bindings').catch(() => []);
  for (const b of bindings) {
    if (!b?.id) continue;
    if (
      b.userId === 'usr-owner-001' ||
      b.id === 'user:usr-owner-001' ||
      b.id === 'chat:5705774365' ||
      b.username === 'domexit_owner' ||
      b.telegramUsername === 'domexit_owner'
    ) {
      const { next, changed } = stripStaleDomexitOwner(b);
      if (changed) {
        next.updatedAt = nowIso;
        await ydbPut('telegram_bindings', next, 'fix stale domexit_owner');
      }
    }
  }

  // 6. Backfill missing pep_signed entries into audit_logs for existing pep_signatures (518)
  console.log('\n[6/7] Backfilling missing pep_signed entries into audit_logs...');
  const [pepSigs, auditLogs] = await Promise.all([
    ydbScanAll('pep_signatures').catch(() => []),
    ydbScanAll('audit_logs').catch(() => []),
  ]);
  const existingPepAuditIds = new Set();
  for (const al of auditLogs) {
    const act = String(al?.action || al?.actionType || '');
    if (act === 'pep_signed') {
      if (al.entityId) existingPepAuditIds.add(String(al.entityId));
      if (al.metadata?.pepSignatureId) existingPepAuditIds.add(String(al.metadata.pepSignatureId));
    }
  }
  let backfilledCount = 0;
  for (const sig of pepSigs) {
    if (!sig?.id) continue;
    if (sig.status && sig.status !== 'signed') continue;
    if (existingPepAuditIds.has(String(sig.id))) continue;
    const auditId = `audit-pep-${sig.id}`;
    await ydbPut(
      'audit_logs',
      {
        id: auditId,
        action: 'pep_signed',
        actionType: 'pep_signed',
        actionLabel: 'Подписан документ ПЭП',
        entityType: 'pep_signature',
        entityId: sig.id,
        userId: sig.userId || '',
        userName: sig.userName || '',
        lotCode: sig.lotCode || '',
        dealId: sig.dealId || '',
        metadata: {
          pepSignatureId: sig.id,
          documentType: sig.documentType || 'nda_viewing_act',
          lotCode: sig.lotCode || '',
          dealId: sig.dealId || '',
          backfilled: true,
        },
        createdAt: sig.signedAt || sig.createdAt || nowIso,
      },
      'backfill pep_signed audit_log'
    );
    backfilledCount++;
  }
  console.log(`  ✓ Checked ${pepSigs.length} pep_signatures, backfilled=${backfilledCount}`);

  // 7. Ensure usr-qa-r11-consent has NO agreedPolicyVersion/acceptedLegalVersion & 0 user_consents;
  //    ensure usr-qa-r11-portal has its PEP signature + doc fixture intact.
  console.log('\n[7/7] Verifying usr-qa-r11-consent & usr-qa-r11-portal fixtures...');
  const consentUser = await ydbGet('users', 'usr-qa-r11-consent');
  if (consentUser) {
    if (
      consentUser.agreedPolicyVersion !== undefined ||
      consentUser.acceptedLegalVersion !== undefined ||
      consentUser.acceptedLegalAt !== undefined
    ) {
      const cleanedUser = { ...consentUser, updatedAt: nowIso };
      delete cleanedUser.agreedPolicyVersion;
      delete cleanedUser.acceptedLegalVersion;
      delete cleanedUser.acceptedLegalAt;
      await ydbPut('users', cleanedUser, 'strip legal version fields from usr-qa-r11-consent');
    } else {
      console.log('  = usr-qa-r11-consent already clean of agreedPolicyVersion/acceptedLegalVersion');
    }
  } else {
    console.log('  ! usr-qa-r11-consent not found (run prepare-r11-staging.mjs to provision)');
  }

  const consents = await ydbScanAll('user_consents').catch(() => []);
  for (const c of consents) {
    if (!c?.id) continue;
    if (c.userId === 'usr-qa-r11-consent' || c.user_id === 'usr-qa-r11-consent') {
      await ydbDelete('user_consents', c.id, c, 'clear user_consents for usr-qa-r11-consent');
    }
  }

  const portalPep = await ydbGet('pep_signatures', 'pep-r11-portal-01');
  const portalDeal = await ydbGet('deals', 'DEAL-R11-PORTAL-01');
  const portalLot = await ydbGet('lots', 'U-R11-DEAL01');
  console.log(
    `  * usr-qa-r11-portal fixtures: pep-r11-portal-01=${Boolean(portalPep)}, DEAL-R11-PORTAL-01=${Boolean(portalDeal)}, U-R11-DEAL01=${Boolean(portalLot)}`
  );

  console.log(`\n=== Staging R11 Cleanup Complete (${MODE_LABEL}) ===`);
}

main().catch((err) => {
  console.error('[CleanupR11] FATAL:', err);
  process.exit(1);
});
