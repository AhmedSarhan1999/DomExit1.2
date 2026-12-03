/**
 * infrastructure/scripts/emergency-restore-and-cleanup.mjs
 * Emergency Owner Restore (usr-owner-001) & Deep QA Cleanup on STAGING ONLY.
 *
 * Strict Safety Invariants:
 *  1. STAGING ONLY (aborts if Staging YDB endpoint matches Production).
 *  2. CANARY & CORE PROTECTION: NEVER deletes/mutates U-72226, DEAL-U-72226,
 *     U-73690, U-R11-PUB01, U-R11-DEAL01, U-90783, usr-staff-002, emp-1, emp-2, partner-1795844543327.
 *  3. Salted scrypt password hash via backend/src/lib/cryptoAuth.ts (`hashPassword`).
 *
 * Usage:
 *   node infrastructure/scripts/emergency-restore-and-cleanup.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_PATH = path.join(ROOT_DIR, '.env.cloud.local');

const SHARED_TEST_PASSWORD = 'DomExit shared test password';

const PROTECTED_LOTS = new Set([
  'U-72226',
  'U-73690',
  'U-R11-PUB01',
  'U-R11-DEAL01',
  'U-90783',
  'U-57366',
  'U-35322',
]);

const PROTECTED_DEALS = new Set([
  'DEAL-U-72226',
  'DEAL-U-73690',
  'DEAL-U-90783',
  'DEAL-R11-PORTAL-01',
  'DEAL-U-67603',
  'DEAL-U-35322',
]);

const PROTECTED_USERS = new Set([
  'usr-owner-001',
  'usr-staff-002',
  'usr-yx-fbdfbc94-c',
  'usr-bed1d1e4-17c',
  'usr-edec3c51-ea6',
  'usr-41491406-c13',
  'usr-client-001',
]);

const PROTECTED_EMPLOYEES = new Set(['emp-1', 'emp-2', 'emp-owner-001']);
const PROTECTED_PARTNERS = new Set(['partner-1795844543327', 'partner-qa-r3-001']);
const PROTECTED_SREQ = new Set(['sreq-U-72226', 'sreq-U-73690', 'sreq-U-90783', 'sreq-U-35322']);

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[EmergencyHotfix] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[EmergencyHotfix] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[EmergencyHotfix] SAFETY ABORT: Staging YDB endpoint matches Production!');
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
  console.error('[EmergencyHotfix] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY');
  process.exit(1);
}

async function resolveHashPasswordFn() {
  try {
    const mod = await import(pathToFileURL(path.join(ROOT_DIR, 'backend/src/lib/cryptoAuth.ts')).href);
    if (typeof mod.hashPassword === 'function') {
      return mod.hashPassword;
    }
  } catch {
    // Fallback to identical scrypt algorithm if Node ESM TS loader cannot resolve .js relative imports
  }
  return async function hashPasswordFallback(password) {
    return new Promise((resolve, reject) => {
      const salt = crypto.randomBytes(16);
      crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
        if (err) return reject(err);
        resolve(`${salt.toString('hex')}:${derivedKey.toString('hex')}`);
      });
    });
  };
}

async function verifyScryptHash(password, storedHash) {
  const [saltHex, keyHex] = String(storedHash || '').split(':');
  if (!saltHex || !keyHex) return false;
  return new Promise((resolve) => {
    const salt = Buffer.from(saltHex, 'hex');
    const keyBuf = Buffer.from(keyHex, 'hex');
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) return resolve(false);
      resolve(keyBuf.length === derivedKey.length && crypto.timingSafeEqual(keyBuf, derivedKey));
    });
  });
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
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: tableName,
    Item: toDynamo(item).M,
  });
}

async function ydbDelete(tableName, id) {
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
  console.log('=== DomExit R14-Hotfix: Emergency Owner Restore & Deep QA Cleanup (STAGING ONLY) ===');
  console.log(`Target Staging YDB: ${ydbEndpoint}`);
  const nowIso = new Date().toISOString();

  // ---------------------------------------------------------------------------
  // 1. Restore Owner (usr-owner-001) + Matching Employee & Telegram Bindings
  // ---------------------------------------------------------------------------
  console.log('\n[1/8] Restoring Owner usr-owner-001...');
  const hashPassword = await resolveHashPasswordFn();
  const passwordHash = await hashPassword(SHARED_TEST_PASSWORD);
  const hashValid = await verifyScryptHash(SHARED_TEST_PASSWORD, passwordHash);
  if (!hashValid) {
    throw new Error('Self-check failed for generated owner passwordHash');
  }

  const existingOwner = await ydbGet('users_v2', 'usr-owner-001');
  const ownerRecord = {
    id: 'usr-owner-001',
    email: 'amaas9499@gmail.com',
    name: 'Абдаллах Ахмед Мохамед',
    role: 'owner',
    activeRole: 'owner',
    roles: ['owner', 'employee', 'seller', 'buyer', 'bank', 'partner', 'investor'],
    telegramChatId: '5705774365',
    telegramUsername: 'ahmed_spb',
    telegramBotUsername: 'DomExitStageBot',
    notificationsEnabled: true,
    telegramPreferences: { matchingLots: true, dealStatuses: true, slaReminders: true },
    partnerId: 'partner-1795844543327',
    isPartnerApproved: true,
    agreedPolicyVersion: '2026.1',
    acceptedLegalVersion: '2026.1',
    tokenVersion: 1,
    passwordHash,
    authProvider: 'email',
    emailVerified: true,
    clientCode: existingOwner?.clientCode || 'DEX-OWN-001',
    createdAt: existingOwner?.createdAt || '2026-11-22T11:18:37.435Z',
    updatedAt: nowIso,
  };
  await ydbPut('users_v2', ownerRecord);

  // Ensure Telegram bindings exist for usr-owner-001
  const [tgUserBinding, tgChatBinding] = await Promise.all([
    ydbGet('telegram_bindings', 'user:usr-owner-001'),
    ydbGet('telegram_bindings', 'chat:5705774365'),
  ]);
  if (!tgUserBinding) {
    await ydbPut('telegram_bindings', {
      id: 'user:usr-owner-001',
      userId: 'usr-owner-001',
      chatId: 5705774365,
      role: 'owner',
      active: true,
      notificationsEnabled: true,
      preferences: { matchingLots: true, dealStatuses: true, slaReminders: true },
      telegramUsername: 'ahmed_spb',
      telegramFirstName: 'Ahmed',
      linkedAt: '2026-11-22T11:18:37.435Z',
      updatedAt: nowIso,
    });
  }
  if (!tgChatBinding) {
    await ydbPut('telegram_bindings', {
      id: 'chat:5705774365',
      userId: 'usr-owner-001',
      chatId: 5705774365,
      role: 'owner',
      active: true,
      notificationsEnabled: true,
      preferences: { matchingLots: true, dealStatuses: true, slaReminders: true },
      telegramUsername: 'ahmed_spb',
      telegramFirstName: 'Ahmed',
      linkedAt: '2026-11-22T11:18:37.435Z',
      updatedAt: nowIso,
    });
  }

  // Upsert matching employees record if missing
  const allEmployeesInitial = await ydbScanAll('employees');
  const hasOwnerEmp = allEmployeesInitial.some(
    (e) =>
      e &&
      (e.userId === 'usr-owner-001' ||
        String(e.email || '').trim().toLowerCase() === 'amaas9499@gmail.com')
  );
  let ownerEmpStatus = 'already_present';
  if (!hasOwnerEmp) {
    await ydbPut('employees', {
      id: 'emp-owner-001',
      userId: 'usr-owner-001',
      email: 'amaas9499@gmail.com',
      name: 'Абдаллах Ахмед Мохамед',
      role: 'Владелец платформы',
      status: 'active',
      permissions: ['legal_audit', 'packaging', 'matchmaker', 'closing', 'support'],
      telegram: '@ahmed_spb',
      phone: '+7 (812) 409-00-00',
      ownerId: 'usr-owner-001',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    ownerEmpStatus = 'created_emp-owner-001';
  }
  // Check optional legacy curators table safely
  try {
    await ydbGet('curators', 'emp-owner-001');
  } catch {
    // curators table not present in staging YDB v2
  }

  const verifiedOwner = await ydbGet('users_v2', 'usr-owner-001');
  if (
    !verifiedOwner ||
    verifiedOwner.email !== 'amaas9499@gmail.com' ||
    verifiedOwner.role !== 'owner' ||
    !Array.isArray(verifiedOwner.roles) ||
    verifiedOwner.roles.length !== 7 ||
    verifiedOwner.telegramChatId !== '5705774365' ||
    verifiedOwner.agreedPolicyVersion !== '2026.1' ||
    verifiedOwner.acceptedLegalVersion !== '2026.1' ||
    !verifiedOwner.passwordHash
  ) {
    console.error('[FAIL] Restored owner verification failed:', JSON.stringify(verifiedOwner));
    process.exit(1);
  }
  console.log(
    `VERIFIED Owner Restored: id=${verifiedOwner.id}, email=${verifiedOwner.email}, role=${verifiedOwner.role}, roles=[${verifiedOwner.roles.join(',')}], telegramChatId=${verifiedOwner.telegramChatId}, employee=${ownerEmpStatus}`
  );

  // ---------------------------------------------------------------------------
  // 2. Lots Cleanup (U-183996, U-927272, U-61681 + R4-R12/R14 QA sweep)
  // ---------------------------------------------------------------------------
  console.log('\n[2/8] Sweeping QA lots (protecting U-R11-PUB01, U-73690, U-72226)...');
  const explicitDeleteLots = new Set(['U-183996', 'U-927272', 'U-61681']);
  const qaLotRegex =
    /\b(qa|r4[a-z]?|r5|r6|r7|r8|r9|r10|r12|r13|r14)\b|тест\s*раунд\s*(4|5|6|7|8|9|10|12|13|14)|qa-?r(4|5|6|7|8|9|10|12|13|14)/i;
  const allLots = await ydbScanAll('lots_v2');
  const deletedLotIds = new Set();

  for (const lot of allLots) {
    if (!lot?.id) continue;
    if (PROTECTED_LOTS.has(lot.id) || PROTECTED_LOTS.has(lot.lotCode)) continue;
    const textBlob = `${lot.id || ''} ${lot.lotCode || ''} ${lot.complexName || ''} ${lot.developer || ''}`;
    if (explicitDeleteLots.has(lot.id) || explicitDeleteLots.has(lot.lotCode) || qaLotRegex.test(textBlob)) {
      await ydbDelete('lots_v2', lot.id);
      deletedLotIds.add(lot.id);
      if (lot.lotCode) deletedLotIds.add(lot.lotCode);
      console.log(`  - Deleted lot lots_v2/${lot.id} (${lot.complexName || 'unnamed'})`);
    }
  }

  // Delete deals linked to deleted QA lots
  const allDeals = await ydbScanAll('deals_v2');
  let deletedDealsCount = 0;
  for (const deal of allDeals) {
    if (!deal?.id) continue;
    if (PROTECTED_DEALS.has(deal.id) || PROTECTED_DEALS.has(deal.dealId)) continue;
    if (deletedLotIds.has(deal.lotCode) || deletedLotIds.has(deal.lotId)) {
      await ydbDelete('deals_v2', deal.id);
      deletedDealsCount++;
      console.log(`  - Deleted QA deal deals_v2/${deal.id} (lotCode=${deal.lotCode})`);
    }
  }
  console.log(`VERIFIED Lots Cleanup: deletedLots=${deletedLotIds.size}, deletedLinkedDeals=${deletedDealsCount}`);

  // ---------------------------------------------------------------------------
  // 3. Users Cleanup (>1000 chars, <script>, QA/R12/R13/R14)
  // ---------------------------------------------------------------------------
  console.log('\n[3/8] Cleaning QA / malformed users...');
  const allUsers = await ydbScanAll('users_v2');
  let deletedUsersCount = 0;
  const qaUserRegex = /qa|r12|r13|r14|р13|р14|r4d|r4a|r4e|\+r\d|\+qa/i;
  for (const u of allUsers) {
    if (!u?.id) continue;
    if (PROTECTED_USERS.has(u.id) || u.role === 'owner') continue;
    const nameStr = String(u.name || '');
    const emailStr = String(u.email || '');
    const isOversized = nameStr.length > 1000;
    const hasXss = /<script|<\/?b\b/i.test(nameStr);
    const isQa = qaUserRegex.test(`${emailStr} ${nameStr}`) || emailStr.endsWith('.invalid');
    if (isOversized || hasXss || isQa) {
      await ydbDelete('users_v2', u.id);
      deletedUsersCount++;
      console.log(`  - Deleted user users_v2/${u.id} (${emailStr}, nameLen=${nameStr.length})`);
    }
  }
  console.log(`VERIFIED Users Cleanup: deletedUsers=${deletedUsersCount}`);

  // ---------------------------------------------------------------------------
  // 4. Employees Cleanup
  // ---------------------------------------------------------------------------
  console.log('\n[4/8] Cleaning QA employees...');
  const allEmployees = await ydbScanAll('employees');
  const explicitDeleteEmps = new Set(['emp-1796307412265', 'emp-1796307428243']);
  let deletedEmployeesCount = 0;
  for (const emp of allEmployees) {
    if (!emp?.id) continue;
    if (PROTECTED_EMPLOYEES.has(emp.id)) continue;
    const empBlob = `${emp.id || ''} ${emp.name || ''} ${emp.email || ''} ${emp.telegram || ''}`;
    if (explicitDeleteEmps.has(emp.id) || /r14e|r13ws|qa_r13/i.test(empBlob)) {
      await ydbDelete('employees', emp.id);
      deletedEmployeesCount++;
      console.log(`  - Deleted employee employees/${emp.id} (${emp.name || emp.email})`);
    }
  }
  console.log(`VERIFIED Employees Cleanup: deletedEmployees=${deletedEmployeesCount}`);

  // ---------------------------------------------------------------------------
  // 5. Partner Applications Cleanup (6 pending/QA papp-* records)
  // ---------------------------------------------------------------------------
  console.log('\n[5/8] Cleaning pending/QA partner_applications...');
  const allPartnerApps = await ydbScanAll('partner_applications');
  let deletedPartnerAppsCount = 0;
  for (const pa of allPartnerApps) {
    if (!pa?.id) continue;
    if (PROTECTED_PARTNERS.has(pa.id)) continue;
    const paBlob = `${pa.id || ''} ${pa.name || ''} ${pa.email || ''}`;
    if (
      String(pa.id).startsWith('papp-') &&
      (pa.status === 'pending' || !pa.status || /r13|r14|probe|qa|a&b/i.test(paBlob))
    ) {
      await ydbDelete('partner_applications', pa.id);
      deletedPartnerAppsCount++;
      console.log(`  - Deleted partner_applications/${pa.id} (${pa.email || pa.name || 'unnamed'})`);
    }
  }
  console.log(`VERIFIED Partner Applications Cleanup: deletedPartnerApps=${deletedPartnerAppsCount}`);

  // ---------------------------------------------------------------------------
  // 6. Probe Docs Cleanup (developers & public_channels)
  // ---------------------------------------------------------------------------
  console.log('\n[6/8] Cleaning R13 probe docs in developers & public_channels...');
  let deletedDevelopersCount = 0;
  const allDevs = await ydbScanAll('developers');
  for (const dev of allDevs) {
    if (!dev?.id) continue;
    if (String(dev.id).startsWith('doc-') || /probe|r13|r14/i.test(`${dev.name || ''}`)) {
      await ydbDelete('developers', dev.id);
      deletedDevelopersCount++;
      console.log(`  - Deleted developers/${dev.id} (${dev.name || 'unnamed'})`);
    }
  }

  let deletedPublicChannelsCount = 0;
  const allChannels = await ydbScanAll('public_channels');
  for (const ch of allChannels) {
    if (!ch?.id) continue;
    if (
      String(ch.id).startsWith('doc-') ||
      /probe|r13|r14/i.test(`${ch.name || ''} ${ch.url || ''}`)
    ) {
      await ydbDelete('public_channels', ch.id);
      deletedPublicChannelsCount++;
      console.log(`  - Deleted public_channels/${ch.id} (${ch.name || ch.url || 'unnamed'})`);
    }
  }
  console.log(
    `VERIFIED Probe Docs Cleanup: deletedDevelopers=${deletedDevelopersCount}, deletedPublicChannels=${deletedPublicChannelsCount}`
  );

  // ---------------------------------------------------------------------------
  // 7. Seller Requests & Buyer Applications Cleanup
  // ---------------------------------------------------------------------------
  console.log('\n[7/8] Cleaning orphan/QA seller_requests_v2 & orphan buyer_applications_v2...');
  const survivingLots = await ydbScanAll('lots_v2');
  const survivingLotCodes = new Set();
  for (const l of survivingLots) {
    if (l?.id) survivingLotCodes.add(String(l.id).trim());
    if (l?.lotCode) survivingLotCodes.add(String(l.lotCode).trim());
  }

  const allSellerReqs = await ydbScanAll('seller_requests_v2');
  let deletedSellerReqsCount = 0;
  for (const sr of allSellerReqs) {
    if (!sr?.id) continue;
    if (PROTECTED_SREQ.has(sr.id) || PROTECTED_LOTS.has(sr.lotCode)) continue;
    const isOrphan = sr.lotCode && !survivingLotCodes.has(String(sr.lotCode).trim());
    const isPendingQa =
      sr.status === 'pending_owner_review' &&
      (isOrphan || /qa|r\d+|тест/i.test(`${sr.complexName || ''}`));
    if (isOrphan || isPendingQa || deletedLotIds.has(sr.lotCode)) {
      await ydbDelete('seller_requests_v2', sr.id);
      deletedSellerReqsCount++;
      console.log(`  - Deleted seller_requests_v2/${sr.id} (lotCode=${sr.lotCode}, status=${sr.status})`);
    }
  }

  const allBuyerApps = await ydbScanAll('buyer_applications_v2');
  let deletedBuyerAppsCount = 0;
  for (const ba of allBuyerApps) {
    if (!ba?.id) continue;
    const targetCode = String(ba.lotCode || ba.lotId || '').trim();
    if (!targetCode || !survivingLotCodes.has(targetCode)) {
      await ydbDelete('buyer_applications_v2', ba.id);
      deletedBuyerAppsCount++;
      console.log(`  - Deleted orphan buyer_applications_v2/${ba.id} (lotCode=${targetCode || 'none'})`);
    }
  }
  console.log(
    `VERIFIED Requests & Apps Cleanup: deletedSellerRequests=${deletedSellerReqsCount}, deletedOrphanBuyerApps=${deletedBuyerAppsCount}`
  );

  // ---------------------------------------------------------------------------
  // 8. Final Integrity Check (Protected Records Intact)
  // ---------------------------------------------------------------------------
  console.log('\n[8/8] Verifying protected Staging records...');
  const [chkOwner, chkCanaryLot, chkCanaryDeal, chk73690, chkPub01] = await Promise.all([
    ydbGet('users_v2', 'usr-owner-001'),
    ydbGet('lots_v2', 'U-72226'),
    ydbGet('deals_v2', 'DEAL-U-72226'),
    ydbGet('lots_v2', 'U-73690'),
    ydbGet('lots_v2', 'U-R11-PUB01'),
  ]);
  if (!chkOwner || !chkCanaryLot || !chkCanaryDeal || !chk73690 || !chkPub01) {
    console.error('[FAIL] Protected record missing:', {
      usrOwner001: Boolean(chkOwner),
      U72226: Boolean(chkCanaryLot),
      DEALU72226: Boolean(chkCanaryDeal),
      U73690: Boolean(chk73690),
      UR11PUB01: Boolean(chkPub01),
    });
    process.exit(1);
  }

  console.log('VERIFIED Protected Records: usr-owner-001, U-72226, DEAL-U-72226, U-73690, U-R11-PUB01 all intact.');
  console.log('\n=== SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        restoredOwner: {
          id: verifiedOwner.id,
          email: verifiedOwner.email,
          role: verifiedOwner.role,
          roles: verifiedOwner.roles,
          telegramChatId: verifiedOwner.telegramChatId,
          agreedPolicyVersion: verifiedOwner.agreedPolicyVersion,
          acceptedLegalVersion: verifiedOwner.acceptedLegalVersion,
          tokenVersion: verifiedOwner.tokenVersion,
          employeeRecord: ownerEmpStatus,
        },
        deletedCounts: {
          lots: deletedLotIds.size,
          deals: deletedDealsCount,
          users: deletedUsersCount,
          employees: deletedEmployeesCount,
          partnerApplications: deletedPartnerAppsCount,
          developers: deletedDevelopersCount,
          publicChannels: deletedPublicChannelsCount,
          sellerRequests: deletedSellerReqsCount,
          buyerApplications: deletedBuyerAppsCount,
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('[EmergencyHotfix] Fatal error:', err);
  process.exit(1);
});
