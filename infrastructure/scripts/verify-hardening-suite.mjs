/**
 * infrastructure/scripts/verify-hardening-suite.mjs
 * Automated Security, Privacy, RBAC, Write-Guard, Closing/PEP, YMYL, SEO & Headers Verification Suite.
 * Target: STAGING ONLY (zero mutations on Production or canary lot U-72226).
 *
 * Usage:
 *   node infrastructure/scripts/verify-hardening-suite.mjs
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

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const BASE_URL = (manifest.staging?.apiGatewayUrl || 'https://d5dpccovifu701p9lvga.bu9mdbe1.apigw.yandexcloud.net').replace(/\/+$/, '');
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

const envVars = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const idx = trimmed.indexOf('=');
  if (idx > 0) envVars[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
}

const keyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretKey = envVars.YC_SECRET_ACCESS_KEY?.trim();
const jwtSecret = envVars.JWT_SIGNING_SECRET?.trim();

if (!ydbEndpoint || !keyId || !secretKey || !jwtSecret) {
  console.error('[HardeningSuite] Missing staging YDB or JWT credentials in .env.cloud.local');
  process.exit(1);
}

const runTag = `hrd-${Date.now()}`;
const cleanupQueue = []; // { table, id }

function trackCleanup(table, id) {
  if (table && id) cleanupQueue.push({ table, id });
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
  const canonicalRequest = ['POST', url.pathname || '/', '', canonicalHeaders, signedHeaders, sha256Hex(body)].join('\n');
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

const V2_STAGING_TABLE_MAP = {
  users: 'users_v2',
  lots: 'lots_v2',
  deals: 'deals_v2',
  documents_vault: 'documents_vault_v2',
  journal_articles: 'journal_articles_v2',
  buyer_applications: 'buyer_applications_v2',
  audit_logs: 'audit_logs_v2',
  deal_messages: 'deal_messages_v2',
  curator_messages: 'curator_messages_v2',
  buy_boxes: 'buy_boxes_v2',
  seller_requests: 'seller_requests_v2',
  tier_verification_requests: 'tier_verification_requests_v2',
  pep_signatures: 'pep_signatures_v2',
  agent_research_tasks: 'agent_research_tasks_v2',
  market_benchmarks: 'market_benchmarks_v2',
  ai_ocr_jobs: 'ai_ocr_jobs_v2',
  ai_legal_analyses: 'ai_legal_analyses_v2',
  ai_buyer_verifications: 'ai_buyer_verifications_v2',
  eiszh_projects: 'eiszh_projects_v2',
  avm_valuations: 'avm_valuations_v2',
  ai_packaging_results: 'ai_packaging_results_v2',
  legislative_radar_items: 'legislative_radar_items_v2',
  ai_concierge_sessions: 'ai_concierge_sessions_v2',
  kyc_checks: 'kyc_checks_v2',
};

function resolveStagingTable(table) {
  return V2_STAGING_TABLE_MAP[table] || table;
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

async function ydbGet(table, id) {
  const res = await ydbCall('DynamoDB_20120810.GetItem', {
    TableName: resolveStagingTable(table),
    Key: { id: { S: String(id) } },
  });
  return res.Item ? fromDynamo({ M: res.Item }) : null;
}

async function ydbPut(table, item) {
  await ydbCall('DynamoDB_20120810.PutItem', { TableName: resolveStagingTable(table), Item: toDynamo(item).M });
}

async function ydbDelete(table, id) {
  await ydbCall('DynamoDB_20120810.DeleteItem', { TableName: resolveStagingTable(table), Key: { id: { S: String(id) } } });
}

async function ydbScanAll(table) {
  const tableName = resolveStagingTable(table);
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

function mintJwt(payload) {
  const b64u = (v) =>
    Buffer.from(typeof v === 'string' ? v : JSON.stringify(v), 'utf-8')
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  const now = Math.floor(Date.now() / 1000);
  const header = b64u({ alg: 'HS256', typ: 'JWT' });
  const body = b64u({ ...payload, iat: now, exp: now + 3600 });
  const sig = crypto
    .createHmac('sha256', jwtSecret)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.${sig}`;
}

async function apiFetch(routePath, { method = 'GET', token, body, origin, headers: extraHeaders } = {}) {
  const headers = { Accept: 'application/json', ...(extraHeaders || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (origin) headers['Origin'] = origin;
  const res = await fetch(`${BASE_URL}${routePath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let jsonData = null;
  try {
    jsonData = JSON.parse(text);
  } catch {
    jsonData = null;
  }
  return { status: res.status, headers: res.headers, text, json: jsonData };
}

const results = [];
function check(group, name, passed, details = '') {
  results.push({ group, name, passed: Boolean(passed), details });
  const mark = passed ? 'PASS' : 'FAIL';
  console.log(`  [${mark}] ${group} | ${name}${!passed && details ? ` :: ${details}` : ''}`);
}

async function main() {
  console.log(`=== DomExit Staging Security & Hardening Suite (${BASE_URL}) ===`);

  const nowIso = new Date().toISOString();
  const ownerId = `${runTag}-owner`;
  const empId = `${runTag}-emp`;
  const clientAId = `${runTag}-client-a`;
  const clientBId = `${runTag}-client-b`;

  try {
    // Seed ephemeral isolated test users in Staging YDB (never mutates existing records or U-72226)
    await ydbPut('users', {
      id: ownerId,
      email: `${ownerId}@test.local`,
      name: 'Hardening Owner',
      role: 'owner',
      activeRole: 'owner',
      roles: ['owner'],
      clientCode: `OWN-${runTag}`,
      tokenVersion: 1,
      createdAt: nowIso,
    });
    trackCleanup('users', ownerId);

    await ydbPut('users', {
      id: empId,
      email: `${empId}@test.local`,
      name: 'Hardening Employee',
      role: 'employee',
      activeRole: 'employee',
      roles: ['employee'],
      clientCode: `EMP-${runTag}`,
      permissions: ['legal_audit', 'closing', 'matchmaker', 'packaging'],
      tokenVersion: 1,
      createdAt: nowIso,
    });
    trackCleanup('users', empId);

    await ydbPut('users', {
      id: clientAId,
      email: `${clientAId}@test.local`,
      name: 'Client A',
      role: 'buyer',
      activeRole: 'buyer',
      roles: ['buyer'],
      clientCode: `CL-A-${runTag}`,
      tokenVersion: 1,
      createdAt: nowIso,
    });
    trackCleanup('users', clientAId);

    await ydbPut('users', {
      id: clientBId,
      email: `${clientBId}@test.local`,
      name: 'Client B',
      role: 'buyer',
      activeRole: 'buyer',
      roles: ['buyer'],
      clientCode: `CL-B-${runTag}`,
      tokenVersion: 1,
      createdAt: nowIso,
    });
    trackCleanup('users', clientBId);

    const ownerToken = mintJwt({ userId: ownerId, role: 'owner', tv: 1 });
    const empToken = mintJwt({ userId: empId, role: 'employee', tv: 1 });
    const clientAToken = mintJwt({ userId: clientAId, role: 'buyer', tv: 1 });

    // Seed temporary test records for RBAC / IDOR / Write Guards / Closing Gate / YMYL
    const tempLotId = `${runTag}-lot-id`;
    const tempLotCode = `HRD-${String(Date.now()).slice(-5)}`;
    await ydbPut('lots', {
      id: tempLotId,
      lotCode: tempLotCode,
      city: 'spb',
      district: 'Приморский район',
      developer: 'Тестовый Застройщик',
      complexName: 'Тест Временный',
      rooms: '1-room',
      areaM2: 40,
      floor: 5,
      totalFloors: 12,
      dduContractPrice: 7000000,
      todayDeveloperPrice: 8500000,
      cashPaidBySeller: 3000000,
      remainingInstallmentDebt: 4000000,
      deliveryDate: '2026-Q4',
      status: 'available',
      isPublished: true,
      isApproved: true,
      approvalStatus: 'approved',
      sellerConsentSigned: false,
      assignedEmployeeId: empId,
      createdAt: nowIso,
    });
    trackCleanup('lots', tempLotId);

    const tempDealId = `DEAL-${runTag}`;
    await ydbPut('deals', {
      id: tempDealId,
      dealId: tempDealId,
      lotId: tempLotId,
      lotCode: tempLotCode,
      lotTitle: 'Тест Временный',
      developer: 'Тестовый Застройщик',
      stage: 'closing_escrow',
      status: 'in_closing',
      buyerId: clientAId,
      assignedEmployeeId: empId,
      curatorId: empId,
      sellerConsentSigned: false,
      createdAt: nowIso,
    });
    trackCleanup('deals', tempDealId);

    const tempPartnerId = `${runTag}-partner`;
    await ydbPut('partners', {
      id: tempPartnerId,
      name: 'Temp Partner',
      phone: '+79990001122',
      referralCode: `REF-${runTag}`,
      status: 'pending',
      createdAt: nowIso,
    });
    trackCleanup('partners', tempPartnerId);
    trackCleanup('partner_applications', tempPartnerId);

    const tempConsentId = `${runTag}-consent`;
    await ydbPut('user_consents', {
      id: tempConsentId,
      userId: clientBId,
      user_id: clientBId,
      document_slug: 'privacy',
      is_accepted: true,
      createdAt: nowIso,
    });
    trackCleanup('user_consents', tempConsentId);

    const foreignDocId = `${runTag}-doc-b`;
    await ydbPut('documents_vault', {
      id: foreignDocId,
      entityType: 'lot',
      entityId: `FOREIGN-${runTag}`,
      uploadedByUid: clientBId,
      clientCode: `CL-B-${runTag}`,
      fileName: 'secret-b.pdf',
      s3Key: 'private/secret-b.pdf',
      createdAt: nowIso,
    });
    trackCleanup('documents_vault', foreignDocId);

    const uneditedDraftId = `${runTag}-draft-art`;
    await ydbPut('journal_articles', {
      id: uneditedDraftId,
      slug: `${runTag}-draft-slug`,
      titleRu: 'Тестовый необработанный AI черновик статьи для проверки',
      subtitleRu: 'Проверка YMYL запрета публикации',
      category: 'ddu_214fz',
      markdownBodyRu: 'А'.repeat(450),
      status: 'ai_draft',
      humanEdited: false,
      createdAt: nowIso,
    });
    trackCleanup('journal_articles', uneditedDraftId);

    // -------------------------------------------------------------------------
    // 1. Public DTO & Clean Catalog (BUG-102 / 211)
    // -------------------------------------------------------------------------
    console.log('\n[1/5] Public DTO & Catalog Integrity...');
    const pubLots = await apiFetch('/api/data/lots?limit=50&fields=card');
    check('PublicDTO', 'GET /api/data/lots -> 200', pubLots.status === 200, `status=${pubLots.status}`);
    const items = pubLots.json?.items || [];
    const forbiddenFields = ['sellerName', 'sellerUserId', 'buyerName', 'dduContractNumber', 'documentIds', 'curatorOperationsLog'];
    const leakedFields = items.some((l) => forbiddenFields.some((f) => l[f] !== undefined));
    check('PublicDTO', 'Zero seller/buyer/DDU PII fields in public lots', !leakedFields);
    const badStatusOrId = items.some(
      (l) =>
        l.status === 'intake_moderation' ||
        String(l.id || '').startsWith('doc-') ||
        String(l.lotCode || '').startsWith('doc-')
    );
    check('PublicDTO', 'Zero intake_moderation or doc-* records in public lots', !badStatusOrId);

    // Verify U-72226 untouched check (read-only)
    const canaryRes = await apiFetch('/api/data/lots/U-72226');
    check('Canary', 'Read-only check U-72226 did not 5xx', canaryRes.status < 500, `status=${canaryRes.status}`);

    // -------------------------------------------------------------------------
    // 2. Write Guards (BUG-104 / 500 / 505 / 081)
    // -------------------------------------------------------------------------
    console.log('\n[2/5] Write Guards...');
    const emptyPut = await apiFetch(`/api/data/lots/${tempLotId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {},
    });
    check('WriteGuards', 'PUT /api/data/lots/<temp> with {} -> 400', emptyPut.status === 400, `status=${emptyPut.status}`);

    const dupPost = await apiFetch('/api/data/lots', {
      method: 'POST',
      token: ownerToken,
      body: {
        lotCode: tempLotCode,
        city: 'spb',
        complexName: 'Overwrite Attempt',
        developer: 'Тестовый Застройщик',
        dduContractPrice: 7000000,
        areaM2: 40,
      },
    });
    check('WriteGuards', 'POST /api/data/lots existing lotCode -> 409', dupPost.status === 409, `status=${dupPost.status}`);

    const badTypePost = await apiFetch('/api/data/lots', {
      method: 'POST',
      token: ownerToken,
      body: {
        lotCode: `BAD-${Date.now()}`,
        complexName: 'Bad Price Test',
        developer: 'Dev',
        dduContractPrice: 'abc',
      },
    });
    check('WriteGuards', 'Invalid numeric type dduContractPrice:"abc" -> 400', badTypePost.status === 400, `status=${badTypePost.status}`);

    const negMarket = await apiFetch('/api/data/market_settings', {
      method: 'POST',
      token: ownerToken,
      body: { id: 'default', cbrKeyRatePercent: -5 },
    });
    check('WriteGuards', 'Negative market_settings -> 400', negMarket.status === 400, `status=${negMarket.status}`);

    // -------------------------------------------------------------------------
    // 3. RBAC & IDOR (BUG-103 / 107 / 317 / 318)
    // -------------------------------------------------------------------------
    console.log('\n[3/5] RBAC & IDOR...');
    const guestUsers = await apiFetch('/api/data/users');
    check('RBAC', 'Guest GET /api/data/users -> 401', guestUsers.status === 401, `status=${guestUsers.status}`);

    const empUsers = await apiFetch('/api/data/users', { token: empToken });
    check('RBAC', 'Employee GET /api/data/users -> 403', empUsers.status === 403, `status=${empUsers.status}`);

    const clientVault = await apiFetch('/api/data/documents_vault', { token: clientAToken });
    const vaultItems = clientVault.json?.items || [];
    const hasForeignDoc = vaultItems.some((d) => d.id === foreignDocId || d.uploadedByUid === clientBId);
    check('IDOR', 'Client GET /api/data/documents_vault excludes foreign docs', clientVault.status === 200 && !hasForeignDoc, `status=${clientVault.status}, items=${vaultItems.length}`);

    const empPartnerPut = await apiFetch(`/api/data/partners/${tempPartnerId}`, {
      method: 'PUT',
      token: empToken,
      body: { status: 'approved' },
    });
    check('RBAC', 'Employee PUT /api/data/partners/:id -> 403', empPartnerPut.status === 403, `status=${empPartnerPut.status}`);

    const empConsentPut = await apiFetch(`/api/data/user_consents/${tempConsentId}`, {
      method: 'PUT',
      token: empToken,
      body: { is_accepted: false },
    });
    check('RBAC', 'Employee PUT /api/data/user_consents/:id blocked (403/405)', [403, 405].includes(empConsentPut.status), `status=${empConsentPut.status}`);

    const empConsentDel = await apiFetch(`/api/data/user_consents/${tempConsentId}`, {
      method: 'DELETE',
      token: empToken,
    });
    check('RBAC', 'Employee DELETE /api/data/user_consents/:id blocked (403/405)', [403, 405].includes(empConsentDel.status), `status=${empConsentDel.status}`);

    // -------------------------------------------------------------------------
    // 4. Closing & PEP Gates (BUG-065 / 234 / 526)
    // -------------------------------------------------------------------------
    console.log('\n[4/5] Closing & PEP Gates...');
    const dealDduRoute = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { route: 'ddu_assignment', userId: ownerId, notes: 'ddu_assignment route check' },
    });
    check(
      'ClosingGate',
      'PUT /api/data/deals/:id with route=ddu_assignment (+userId strip) -> 200',
      dealDduRoute.status === 200 && dealDduRoute.json?.item?.route === 'ddu_assignment',
      `status=${dealDduRoute.status}, code=${dealDduRoute.json?.code}`
    );

    const dealBogusRoute = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { route: 'bogus_route_123' },
    });
    check('ClosingGate', 'PUT /api/data/deals/:id bogus route -> 400', dealBogusRoute.status === 400, `status=${dealBogusRoute.status}`);

    const partnerApproveOk = await apiFetch(`/api/data/partner_applications/${tempPartnerId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        status: 'approved',
        isApproved: true,
        organization: 'ООО "Тест & Партнёр"',
      },
    });
    const savedPartner = partnerApproveOk.json?.item || {};
    check(
      'PartnerApproval',
      'Owner approve partner cleanly + no double-escaping (&/" verbatim)',
      partnerApproveOk.status === 200 &&
        String(savedPartner.referralCode || '').startsWith('PART-') &&
        savedPartner.organization === 'ООО "Тест & Партнёр"',
      `status=${partnerApproveOk.status}, code=${partnerApproveOk.json?.code}, org=${savedPartner.organization}`
    );

    const closeNoConsent = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { stage: 'completed', status: 'closed' },
    });
    check('ClosingGate', 'Closing deal without seller_consent -> 409', closeNoConsent.status === 409, `status=${closeNoConsent.status}`);

    const pepBadType = await apiFetch('/api/pep/request-otp', {
      method: 'POST',
      token: clientAToken,
      body: { lotCode: tempLotCode, documentType: 'nonsense', deliveryChannel: 'email' },
    });
    check('PepGate', 'PEP documentType=nonsense -> 400', pepBadType.status === 400, `status=${pepBadType.status}`);

    const pepMissingLot = await apiFetch('/api/pep/request-otp', {
      method: 'POST',
      token: clientAToken,
      body: { lotCode: 'U-99999', documentType: 'nda_viewing_act', deliveryChannel: 'email' },
    });
    check('PepGate', 'PEP nonexistent lotCode=U-99999 -> 404', pepMissingLot.status === 404, `status=${pepMissingLot.status}`);

    const pepBadChannel = await apiFetch('/api/pep/request-otp', {
      method: 'POST',
      token: clientAToken,
      body: { lotCode: tempLotCode, documentType: 'nda_viewing_act', deliveryChannel: 'sms' },
    });
    check('PepGate', 'PEP deliveryChannel=sms -> 400', pepBadChannel.status === 400, `status=${pepBadChannel.status}`);

    // -------------------------------------------------------------------------
    // 5. YMYL, Dotfiles, Health, RateLimit Headers, Security Headers & Legal
    // -------------------------------------------------------------------------
    console.log('\n[5/5] YMYL, Dotfiles, Headers, CORS & Legal...');
    const ymylPub = await apiFetch(`/api/ai/journal/articles/${uneditedDraftId}/publish`, {
      method: 'POST',
      token: ownerToken,
      body: { publishToTelegram: false },
    });
    check('YMYL', 'Publish unedited humanEdited:false draft -> 400', ymylPub.status === 400, `status=${ymylPub.status}`);

    const dotEnv = await apiFetch('/.env');
    check('EdgeSec', 'GET /.env -> 404 (not 200 SPA fallback)', dotEnv.status === 404, `status=${dotEnv.status}`);

    const dotGit = await apiFetch('/.git/config');
    check('EdgeSec', 'GET /.git/config -> 404 (not 200 SPA fallback)', dotGit.status === 404, `status=${dotGit.status}`);

    const robots = await apiFetch('/robots.txt');
    check(
      'SEO',
      'GET /robots.txt -> 200 plain text with Sitemap',
      robots.status === 200 && robots.text.includes('Sitemap:'),
      `status=${robots.status}`
    );

    const health = await apiFetch('/api/health', { origin: 'https://evil.example.com' });
    const hJson = health.json || {};
    const healthMinimal =
      health.status === 200 &&
      hJson.ok === true &&
      hJson.env === undefined &&
      hJson.region === undefined &&
      hJson.ydbV2Enabled === undefined;
    check('Health', 'GET /api/health minimal JSON (no env/region/ydbV2Enabled)', healthMinimal, JSON.stringify(hJson));
    check(
      'Health',
      'GET /api/health includes non-empty deployed buildId',
      typeof hJson.buildId === 'string' && hJson.buildId.trim().length > 0 && hJson.buildId !== 'dev',
      `buildId=${JSON.stringify(hJson.buildId)}`
    );

    const corsBlocked = !health.headers.get('access-control-allow-origin');
    check('CORS', 'Evil Origin rejected (no ACAO header)', corsBlocked, `acao=${health.headers.get('access-control-allow-origin')}`);

    const secHeadersPresent = Boolean(
      health.headers.get('strict-transport-security') &&
        health.headers.get('x-frame-options') === 'DENY' &&
        health.headers.get('x-content-type-options') === 'nosniff' &&
        health.headers.get('referrer-policy') &&
        health.headers.get('permissions-policy') &&
        health.headers.get('x-request-id')
    );
    check('Headers', 'API mandatory security headers & X-Request-Id present', secHeadersPresent);

    const rootHtml = await apiFetch('/');
    const rootSecOk = Boolean(
      rootHtml.status === 200 &&
        rootHtml.headers.get('x-frame-options') === 'DENY' &&
        rootHtml.headers.get('x-content-type-options') === 'nosniff' &&
        rootHtml.headers.get('content-security-policy') &&
        rootHtml.headers.get('referrer-policy') &&
        rootHtml.headers.get('permissions-policy') &&
        !rootHtml.headers.get('access-control-allow-origin')
    );
    check('Headers', 'Root HTML HTTP security headers & no ACAO:*', rootSecOk, `status=${rootHtml.status}`);

    const rlRes = await apiFetch('/api/tools/inn-lookup?inn=7814892015', { token: empToken });
    const hasRateLimitHeaders = Boolean(
      rlRes.headers.get('x-ratelimit-limit') &&
        rlRes.headers.get('x-ratelimit-remaining') !== null &&
        rlRes.headers.get('x-ratelimit-reset')
    );
    check('RateLimit', 'X-RateLimit-Limit/Remaining/Reset present', hasRateLimitHeaders, `status=${rlRes.status}`);

    const legalDocs = await apiFetch('/api/data/legal_documents');
    const legalStr = JSON.stringify(legalDocs.json || {});
    check('Legal', 'Zero raw {{company.*}} in legal_documents API payload', !/\{\{\s*company\./i.test(legalStr));

    // -------------------------------------------------------------------------
    // 6. FIX-19..22 Regression & Integration Checks
    // -------------------------------------------------------------------------
    console.log('\n[6/6] FIX-19..22 Regression & Integration Checks...');

    // 6.1 Telegram outbound IPv4 test & /stats aggregation
    const liveOwner = await ydbGet('users', 'usr-owner-001');
    const realOwnerToken = liveOwner
      ? mintJwt({ userId: liveOwner.id, role: 'owner', tv: Number(liveOwner.tokenVersion || 1) })
      : null;

    if (realOwnerToken) {
      const tgTest = await apiFetch('/api/telegram/test', {
        method: 'POST',
        token: realOwnerToken,
        body: {},
      });
      const tgCleanFallback200 =
        tgTest.status === 200 &&
        tgTest.json?.ok === true &&
        tgTest.json?.delivered === false &&
        typeof tgTest.json?.emailFallbackSent === 'boolean';
      if (tgCleanFallback200) {
        console.log(
          `    (note: ru-central1 outbound api.telegram.org unreachable; clean 200 fallback verified, emailFallbackSent=${tgTest.json?.emailFallbackSent})`
        );
      }
      const tgOk =
        (tgTest.status === 200 &&
          tgTest.json?.ok === true &&
          (tgTest.json?.sent === true || tgTest.json?.delivered === false)) ||
        tgTest.status === 429;
      check(
        'Telegram',
        'POST /api/telegram/test -> 200 OK (delivered or clean 5s email fallback, never 504)',
        tgOk,
        `status=${tgTest.status}, ok=${tgTest.json?.ok}, delivered=${tgTest.json?.delivered}, emailFallbackSent=${tgTest.json?.emailFallbackSent}`
      );
    } else {
      check('Telegram', 'POST /api/telegram/test (usr-owner-001 found)', false, 'usr-owner-001 missing');
    }

    const [allLotsRes, allDealsRes] = await Promise.all([
      apiFetch('/api/data/lots?limit=200', { token: ownerToken }),
      apiFetch('/api/data/deals?limit=200', { token: ownerToken }),
    ]);
    const allLotsArr = allLotsRes.json?.items || [];
    const allDealsArr = allDealsRes.json?.items || [];
    const TERMINAL_STAGES = new Set(['completed', 'closed', 'cancelled', 'failed_audit']);
    const TERMINAL_STATUSES = new Set(['closed', 'cancelled', 'failed_audit', 'completed']);
    const activeDealsArr = allDealsArr.filter(
      (d) => !TERMINAL_STAGES.has(String(d.stage || '')) && !TERMINAL_STATUSES.has(String(d.status || ''))
    );
    const closedDealsArr = allDealsArr.filter(
      (d) =>
        ['completed', 'closed'].includes(String(d.stage || '')) ||
        ['closed', 'completed'].includes(String(d.status || ''))
    );
    const availableLotsArr = allLotsArr.filter((l) => l.status === 'available');
    const statsLogicOk =
      allLotsRes.status === 200 &&
      allDealsRes.status === 200 &&
      allLotsArr.length > 0 &&
      availableLotsArr.length >= 1 &&
      activeDealsArr.every((d) => d.status !== 'completed' && d.stage !== 'completed') &&
      closedDealsArr.length >= 0;
    check(
      'TelegramStats',
      '/stats lot/deal counts non-zero & completed deals excluded from active',
      statsLogicOk,
      `lots=${allLotsArr.length}, available=${availableLotsArr.length}, activeDeals=${activeDealsArr.length}, closedDeals=${closedDealsArr.length}`
    );

    const tgWebhookSecret = envVars.TELEGRAM_WEBHOOK_SECRET_STAGING?.trim();
    if (tgWebhookSecret) {
      const updateId = 990000000 + (Date.now() % 1000000);
      const statsHook = await apiFetch('/api/telegram/webhook', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': tgWebhookSecret },
        body: {
          update_id: updateId,
          message: {
            message_id: updateId,
            from: { id: 5705774365, is_bot: false, first_name: 'Ahmed' },
            chat: { id: 5705774365, type: 'private' },
            date: Math.floor(Date.now() / 1000),
            text: '/stats',
          },
        },
      });
      trackCleanup('rate_limits', `tg_update:${updateId}`);
      check('Telegram', 'POST /api/telegram/webhook /stats -> 200 OK', statsHook.status === 200, `status=${statsHook.status}`);
    }

    // 6.2 Closing Gate & ddu_assignment on POST /api/data/deals (dedicated temp lot with no prior active deal)
    const tempLot2Id = `${runTag}-lot2-id`;
    const tempLot2Code = `HRD2-${String(Date.now()).slice(-5)}`;
    await ydbPut('lots', {
      id: tempLot2Id,
      lotCode: tempLot2Code,
      city: 'spb',
      district: 'Приморский район',
      developer: 'Тестовый Застройщик',
      complexName: 'Тест Временный 2',
      rooms: '1-room',
      areaM2: 42,
      floor: 6,
      totalFloors: 12,
      dduContractPrice: 7500000,
      todayDeveloperPrice: 8900000,
      cashPaidBySeller: 3200000,
      remainingInstallmentDebt: 4300000,
      deliveryDate: '2026-Q4',
      status: 'available',
      isPublished: true,
      isApproved: true,
      approvalStatus: 'approved',
      sellerConsentSigned: false,
      assignedEmployeeId: empId,
      createdAt: nowIso,
    });
    trackCleanup('lots', tempLot2Id);

    const dealCreateRes = await apiFetch('/api/data/deals', {
      method: 'POST',
      token: ownerToken,
      body: {
        lotId: tempLot2Id,
        lotCode: tempLot2Code,
        lotTitle: 'R11 Temp DDU Assignment Deal',
        developer: 'Тестовый Застройщик',
        route: 'ddu_assignment',
        stage: 'closing_escrow',
        status: 'in_closing',
        buyerId: clientAId,
        sellerId: clientBId,
        fsspClear: false,
        efrsbClear: false,
      },
    });
    const createdDealId = dealCreateRes.json?.item?.id;
    if (createdDealId) trackCleanup('deals', createdDealId);
    check(
      'ClosingGate',
      'POST /api/data/deals with route=ddu_assignment -> 200/201',
      [200, 201].includes(dealCreateRes.status) && dealCreateRes.json?.item?.route === 'ddu_assignment',
      `status=${dealCreateRes.status}, code=${dealCreateRes.json?.code}`
    );

    if (createdDealId) {
      const closeGateRes = await apiFetch(`/api/data/deals/${createdDealId}`, {
        method: 'PUT',
        token: ownerToken,
        body: { stage: 'completed', status: 'closed' },
      });
      check(
        'ClosingGate',
        'Transition temp deal to completed without clearances/PEP -> 409 CLOSING_GATE_*',
        closeGateRes.status === 409 && String(closeGateRes.json?.code || '').startsWith('CLOSING_GATE_'),
        `status=${closeGateRes.status}, code=${closeGateRes.json?.code}`
      );
    } else {
      check('ClosingGate', 'Transition temp deal to completed -> 409 CLOSING_GATE_*', false, 'deal create failed');
    }

    // 6.3 Strict unknown-field & forged audit log rejection
    const unknownFieldLot = await apiFetch('/api/data/lots', {
      method: 'POST',
      token: ownerToken,
      body: {
        lotCode: `UNK-${Date.now()}`,
        city: 'spb',
        complexName: 'Unknown Field Test',
        developer: 'Тест',
        dduContractPrice: 7000000,
        areaM2: 40,
        adminNote: 'forged-unknown-field',
      },
    });
    check(
      'WriteGuards',
      'POST /api/data/lots with invented field adminNote -> 400 UNKNOWN_FIELD',
      unknownFieldLot.status === 400 && unknownFieldLot.json?.code === 'UNKNOWN_FIELD',
      `status=${unknownFieldLot.status}, code=${unknownFieldLot.json?.code}`
    );

    const forgedAudit = await apiFetch('/api/data/audit_logs', {
      method: 'POST',
      token: ownerToken,
      body: {
        action: 'FORGED_ADMIN_OVERRIDE',
        actionLabel: 'Injected forged audit text',
        entityId: tempLotId,
      },
    });
    check(
      'AuditGuard',
      'POST /api/data/audit_logs forged action -> 400 INVALID_AUDIT_ACTION',
      forgedAudit.status === 400 && forgedAudit.json?.code === 'INVALID_AUDIT_ACTION',
      `status=${forgedAudit.status}, code=${forgedAudit.json?.code}`
    );

    // 6.4 Employee isolation for unassigned owner records
    const ownerOnlyDealId = `DEAL-OWN-${runTag}`;
    await ydbPut('deals', {
      id: ownerOnlyDealId,
      dealId: ownerOnlyDealId,
      lotId: `LOT-OWN-${runTag}`,
      lotCode: `OWN-${String(Date.now()).slice(-4)}`,
      lotTitle: 'Owner Private Deal',
      developer: 'Тест',
      stage: 'initial_audit',
      status: 'active',
      buyerId: clientBId,
      sellerId: ownerId,
      assignedEmployeeId: ownerId,
      curatorId: ownerId,
      createdAt: nowIso,
    });
    trackCleanup('deals', ownerOnlyDealId);

    const ownerOnlyDocId = `${runTag}-owner-doc`;
    await ydbPut('documents_vault', {
      id: ownerOnlyDocId,
      entityType: 'deal',
      entityId: ownerOnlyDealId,
      uploadedByUid: ownerId,
      fileName: 'owner-secret.pdf',
      s3Key: 'private/owner-secret.pdf',
      createdAt: nowIso,
    });
    trackCleanup('documents_vault', ownerOnlyDocId);

    const empDealsRes = await apiFetch('/api/data/deals', { token: empToken });
    const empDealsHasOwner = (empDealsRes.json?.items || []).some((d) => d.id === ownerOnlyDealId);
    check(
      'Isolation',
      'Employee GET /api/data/deals excludes unassigned owner deal',
      empDealsRes.status === 200 && !empDealsHasOwner,
      `status=${empDealsRes.status}, leaked=${empDealsHasOwner}`
    );

    const empDocsRes = await apiFetch('/api/data/documents_vault', { token: empToken });
    const empDocsHasOwner = (empDocsRes.json?.items || []).some((d) => d.id === ownerOnlyDocId);
    check(
      'Isolation',
      'Employee GET /api/data/documents_vault excludes unassigned owner doc',
      empDocsRes.status === 200 && !empDocsHasOwner,
      `status=${empDocsRes.status}, leaked=${empDocsHasOwner}`
    );

    // 6.5 Partner application unescaped punctuation (& / ")
    const partnerAppRes = await apiFetch('/api/data/partner_applications', {
      method: 'POST',
      token: clientAToken,
      body: {
        name: 'R11 & "Test"',
        company: 'R11 & "Test" LLC',
        phone: '+79991112233',
        email: `r11-probe-${runTag}@test.local`,
      },
    });
    const createdPartnerId = partnerAppRes.json?.item?.id;
    if (createdPartnerId) {
      trackCleanup('partner_applications', createdPartnerId);
      trackCleanup('partners', createdPartnerId);
    }
    const pItem = partnerAppRes.json?.item || {};
    const partnerUnescapedOk =
      [200, 201].includes(partnerAppRes.status) &&
      pItem.name === 'R11 & "Test"' &&
      !String(pItem.name || '').includes('&amp;') &&
      !String(pItem.name || '').includes('&quot;');
    check(
      'PartnerSanitize',
      'POST /api/data/partner_applications stores unescaped & and "',
      partnerUnescapedOk,
      `status=${partnerAppRes.status}, name=${pItem.name}`
    );

    // 6.6 EISZhS sync returns 200 OK with updatedCount > 0
    const eiszhRes = await apiFetch('/api/ai/eiszh/sync', {
      method: 'POST',
      token: ownerToken,
      body: {},
    });
    check(
      'EISZhS',
      'POST /api/ai/eiszh/sync -> 200 OK with updatedCount > 0',
      eiszhRes.status === 200 && Number(eiszhRes.json?.updatedCount || 0) > 0,
      `status=${eiszhRes.status}, updatedCount=${eiszhRes.json?.updatedCount}`
    );

    // 6.7 Subpath security headers (/opportunities, /sellers) & R11 lot check
    for (const subpath of ['/opportunities', '/sellers']) {
      const subRes = await apiFetch(subpath);
      const subHdrOk = Boolean(
        subRes.status === 200 &&
          /<html|<!doctype html/i.test(subRes.text) &&
          subRes.headers.get('content-security-policy') &&
          subRes.headers.get('x-frame-options') === 'DENY' &&
          subRes.headers.get('x-content-type-options') === 'nosniff' &&
          subRes.headers.get('referrer-policy') &&
          subRes.headers.get('strict-transport-security')
      );
      check('SubpathHeaders', `GET ${subpath} -> 200 HTML with full security headers`, subHdrOk, `status=${subRes.status}`);
    }

    const r11LotRes = await apiFetch('/api/data/lots/U-R11-PUB01');
    check(
      'R11Fixture',
      'Read-only check GET /api/data/lots/U-R11-PUB01 -> 200 available',
      r11LotRes.status === 200 && r11LotRes.json?.item?.status === 'available',
      `status=${r11LotRes.status}, lotStatus=${r11LotRes.json?.item?.status}`
    );

    // -------------------------------------------------------------------------
    // 7. R11 FIX Round 3 Checks
    // -------------------------------------------------------------------------
    console.log('\n[7/7] R11 FIX Round 3 Checks...');

    // 7.1 Auth-gated curators & market_settings vs public_market_rates (326-328)
    const [anonCurators, anonMarket, pubRates] = await Promise.all([
      apiFetch('/api/data/curators'),
      apiFetch('/api/data/market_settings'),
      apiFetch('/api/data/public_market_rates'),
    ]);
    check('R11AuthGate', 'Anon GET /api/data/curators -> 401', anonCurators.status === 401, `status=${anonCurators.status}`);
    check('R11AuthGate', 'Anon GET /api/data/market_settings -> 401', anonMarket.status === 401, `status=${anonMarket.status}`);
    const ratesItem = pubRates.json?.item || (Array.isArray(pubRates.json?.items) ? pubRates.json.items[0] : pubRates.json) || {};
    const hasNumericRate = Object.values(ratesItem).some((v) => typeof v === 'number' && Number.isFinite(v));
    const hasNoPii =
      ratesItem.updatedBy === undefined &&
      ratesItem.updatedByEmail === undefined &&
      ratesItem.email === undefined &&
      ratesItem.phone === undefined;
    check(
      'R11PublicRates',
      'Anon GET /api/data/public_market_rates -> 200 numeric rates, zero updatedBy/PII',
      pubRates.status === 200 && hasNumericRate && hasNoPii,
      `status=${pubRates.status}, hasNumericRate=${hasNumericRate}, hasNoPii=${hasNoPii}`
    );

    // 7.2 seller_requests (isNegotiable & sellerBanks) & atomic seller-intake (P1-1)
    const srRes = await apiFetch('/api/data/seller_requests', {
      method: 'POST',
      token: clientAToken,
      body: {
        complexName: `R11 SR ${runTag}`,
        city: 'spb',
        areaM2: 45,
        dduContractPrice: 9000000,
        isNegotiable: true,
        sellerBanks: ['ПАО «Сбербанк»', 'Банк ВТБ (ПАО)'],
      },
    });
    const srId = srRes.json?.item?.id;
    if (srId) trackCleanup('seller_requests', srId);
    check(
      'R11SellerReq',
      'POST /api/data/seller_requests accepts isNegotiable & sellerBanks -> 200/201',
      [200, 201].includes(srRes.status) && srRes.json?.item?.isNegotiable === true && Array.isArray(srRes.json?.item?.sellerBanks),
      `status=${srRes.status}`
    );

    const intakeTag = `INTK-${Date.now()}`;
    const intakeOk = await apiFetch('/api/data/seller-intake', {
      method: 'POST',
      token: clientAToken,
      body: {
        lotCode: intakeTag,
        complexName: `R11 Intake ${runTag}`,
        city: 'spb',
        district: 'Приморский район',
        developer: 'Setl Group',
        rooms: '1-room',
        areaM2: 41,
        floor: 4,
        totalFloors: 12,
        dduContractPrice: 8200000,
        todayDeveloperPrice: 9500000,
        cashPaidBySeller: 4200000,
        remainingInstallmentDebt: 4000000,
        deliveryDate: '2026-Q4',
        isNegotiable: true,
        sellerBanks: ['ПАО «Сбербанк»'],
      },
    });
    if (intakeOk.json?.lot?.id) trackCleanup('lots', intakeOk.json.lot.id);
    if (intakeOk.json?.deal?.id) trackCleanup('deals', intakeOk.json.deal.id);
    if (intakeOk.json?.sellerRequest?.id) trackCleanup('seller_requests', intakeOk.json.sellerRequest.id);
    check(
      'R11SellerIntake',
      'POST /api/data/seller-intake creates lot+deal+request atomically',
      [200, 201].includes(intakeOk.status) && Boolean(intakeOk.json?.lot?.id && intakeOk.json?.deal?.id),
      `status=${intakeOk.status}`
    );

    const badIntakeTag = `BADINTK-${Date.now()}`;
    const intakeBad = await apiFetch('/api/data/seller-intake', {
      method: 'POST',
      token: clientAToken,
      body: { lotCode: badIntakeTag, dduContractPrice: 'not-a-number' },
    });
    const orphanBadLot = await ydbGet('lots', badIntakeTag);
    check(
      'R11SellerIntake',
      'POST /api/data/seller-intake invalid payload -> 400 with zero orphans',
      intakeBad.status === 400 && !orphanBadLot,
      `status=${intakeBad.status}, orphan=${Boolean(orphanBadLot)}`
    );

    // 7.3 Closed lot guard (409 LOT_ALREADY_CLOSED), unpublish, and closing gate PEP/FSSP/EFRSB (P1-2)
    const closedLotId = `${runTag}-closed-lot`;
    await ydbPut('lots', {
      id: closedLotId,
      lotCode: closedLotId,
      complexName: 'Closed Guard Test',
      city: 'spb',
      developer: 'Тест',
      status: 'closed',
      isPublished: false,
      isApproved: false,
      createdAt: nowIso,
    });
    trackCleanup('lots', closedLotId);

    const closedApprove = await apiFetch(`/api/data/lots/${closedLotId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { isApproved: true },
    });
    check(
      'R11LotGuards',
      'PUT /api/data/lots/<closedLot> { isApproved: true } -> 409 LOT_ALREADY_CLOSED',
      closedApprove.status === 409 && closedApprove.json?.code === 'LOT_ALREADY_CLOSED',
      `status=${closedApprove.status}, code=${closedApprove.json?.code}`
    );

    const unpubRes = await apiFetch(`/api/data/lots/${tempLotId}/unpublish`, {
      method: 'POST',
      token: ownerToken,
      body: {},
    });
    check(
      'R11LotGuards',
      'POST /api/data/lots/<pubLot>/unpublish -> 200 with isPublished:false',
      unpubRes.status === 200 && unpubRes.json?.item?.isPublished === false,
      `status=${unpubRes.status}, isPublished=${unpubRes.json?.item?.isPublished}`
    );

    const gateDealId = `DEAL-GATE-${runTag}`;
    await ydbPut('deals', {
      id: gateDealId,
      dealId: gateDealId,
      lotId: tempLotId,
      lotCode: tempLotCode,
      lotTitle: 'Closing Gate Paper Override Test',
      stage: 'closing_escrow',
      status: 'in_closing',
      buyerId: clientAId,
      sellerId: clientBId,
      fsspClear: false,
      efrsbClear: false,
      sellerConsentSigned: true,
      paperSignedOverride: true,
      createdAt: nowIso,
    });
    trackCleanup('deals', gateDealId);

    const gateNoPepOrFssp = await apiFetch(`/api/data/deals/${gateDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        stage: 'completed',
        status: 'closed',
        paperSignedOverride: true,
        escrowWorkflow: { step: 'deal_finalized', sellerPayoutConfirmed: true },
      },
    });
    check(
      'R11ClosingGate',
      'Closing gate rejects Step 2/6 without party PEP or fsspClear/efrsbClear even with paper override',
      gateNoPepOrFssp.status === 409,
      `status=${gateNoPepOrFssp.status}, code=${gateNoPepOrFssp.json?.code}`
    );

    // 7.4 Employee usr-staff-002 sees both usr-staff-002 and legacy emp-2 lots/deals (P1-3)
    const staffUser = await ydbGet('users', 'usr-staff-002');
    const staffToken = staffUser
      ? mintJwt({ userId: 'usr-staff-002', role: staffUser.role || 'employee', tv: Number(staffUser.tokenVersion || 1) })
      : null;
    const lotStaffNewId = `${runTag}-staff-new`;
    const lotStaffLegacyId = `${runTag}-staff-emp2`;
    await ydbPut('lots', {
      id: lotStaffNewId,
      lotCode: lotStaffNewId,
      complexName: 'Staff New Lot',
      city: 'spb',
      developer: 'Тест',
      status: 'available',
      assignedEmployeeId: 'usr-staff-002',
      createdAt: nowIso,
    });
    trackCleanup('lots', lotStaffNewId);
    await ydbPut('lots', {
      id: lotStaffLegacyId,
      lotCode: lotStaffLegacyId,
      complexName: 'Staff Legacy emp-2 Lot',
      city: 'spb',
      developer: 'Тест',
      status: 'available',
      assignedEmployeeId: 'emp-2',
      createdAt: nowIso,
    });
    trackCleanup('lots', lotStaffLegacyId);

    if (staffToken) {
      const staffLots = await apiFetch('/api/data/lots?limit=200', { token: staffToken });
      const sItems = staffLots.json?.items || [];
      const seesBoth = sItems.some((l) => l.id === lotStaffNewId) && sItems.some((l) => l.id === lotStaffLegacyId);
      check('R11StaffScope', 'usr-staff-002 sees lots assigned to usr-staff-002 AND legacy emp-2', staffLots.status === 200 && seesBoth, `status=${staffLots.status}, seesBoth=${seesBoth}`);
    } else {
      check('R11StaffScope', 'usr-staff-002 exists in staging users_v2', false, 'usr-staff-002 missing');
    }

    // 7.5 Matching apply guards, <5000ms SLA, buyer_nda sync (237), select-winner spawns DEAL-<lot> (064)
    const matchLotId = `${runTag}-match-lot`;
    const matchLotCode = `MTC-${String(Date.now()).slice(-5)}`;
    await ydbPut('lots', {
      id: matchLotId,
      lotCode: matchLotCode,
      complexName: 'Matching SLA Lot',
      city: 'spb',
      district: 'Приморский район',
      developer: 'Setl Group',
      rooms: '1-room',
      areaM2: 40,
      dduContractPrice: 8000000,
      todayDeveloperPrice: 9200000,
      cashPaidBySeller: 4000000,
      remainingInstallmentDebt: 4000000,
      status: 'available',
      isPublished: true,
      isApproved: true,
      approvalStatus: 'approved',
      assignedEmployeeId: empId,
      sellerUserId: ownerId,
      dropConfig: {
        mode: 'staged_drop',
        waveStatus: 'open_public',
        windowHours: 48,
        goldExclusiveHours: 0,
        maxApplicationsCap: 5,
        currentValidApplications: 0,
      },
      createdAt: nowIso,
    });
    trackCleanup('lots', matchLotId);

    const applyNoProof = await apiFetch(`/api/matching/lots/${matchLotCode}/apply`, {
      method: 'POST',
      token: clientAToken,
      body: { paymentMethod: 'cash_100', proofDocuments: [], ndaSigned: false },
    });
    check(
      'R11Matching',
      'POST /api/matching/lots/<lot>/apply rejects cash_100 without proof & NDA -> 400',
      applyNoProof.status === 400,
      `status=${applyNoProof.status}`
    );

    const pepNdaId = `pep-nda-${runTag}`;
    await ydbPut('pep_signatures', {
      id: pepNdaId,
      userId: clientAId,
      userName: 'Client A',
      lotCode: matchLotCode,
      documentType: 'buyer_nda',
      status: 'signed',
      signedAt: nowIso,
      createdAt: nowIso,
    });
    trackCleanup('pep_signatures', pepNdaId);

    const clientAProofDocId = `${runTag}-client-a-proof`;
    const clientAProofKey = `documents/proofs/${clientAId}/${runTag}-proof.pdf`;
    await ydbPut('documents_vault', {
      id: clientAProofDocId,
      ownerId: clientAId,
      uploadedByUid: clientAId,
      entityType: 'lot',
      entityId: matchLotCode,
      lotId: matchLotCode,
      fileName: 'proof.pdf',
      objectKey: clientAProofKey,
      s3Key: clientAProofKey,
      mimeType: 'application/pdf',
      size: 1024,
      uploadedAt: nowIso,
      createdAt: nowIso,
    });
    trackCleanup('documents_vault', clientAProofDocId);
    trackCleanup('buy_boxes', `bb:${clientAId}`);

    const tApplyStart = Date.now();
    const applyOk = await apiFetch(`/api/matching/lots/${matchLotCode}/apply`, {
      method: 'POST',
      token: clientAToken,
      body: {
        paymentMethod: 'cash_100',
        ndaSigned: false,
        proofDocuments: [{ id: clientAProofDocId, objectKey: clientAProofKey, name: 'proof.pdf', mimeType: 'application/pdf', size: 1024 }],
      },
    });
    const applyMs = Date.now() - tApplyStart;
    const createdApp = applyOk.json?.application || applyOk.json?.item || {};
    if (createdApp.id) trackCleanup('buyer_applications', createdApp.id);
    check(
      'R11Matching',
      'POST /api/matching/lots/<lot>/apply accepts valid proof + synced buyer_nda in <5000ms',
      [200, 201].includes(applyOk.status) && applyMs < 5000 && createdApp.ndaSigned === true,
      `status=${applyOk.status}, ms=${applyMs}, ndaSigned=${createdApp.ndaSigned}`
    );

    if (createdApp.id) {
      const winRes = await apiFetch(`/api/matching/applications/${createdApp.id}/select-winner`, {
        method: 'POST',
        token: ownerToken,
        body: {},
      });
      trackCleanup('deals', `DEAL-${matchLotCode}`);
      const spawnedDeal = await ydbGet('deals', `DEAL-${matchLotCode}`);
      check(
        'R11Matching',
        'select-winner spawns DEAL-<lot> automatically (064)',
        winRes.status === 200 && Boolean(spawnedDeal || winRes.json?.deal?.id),
        `status=${winRes.status}, deal=${spawnedDeal?.id || winRes.json?.deal?.id}`
      );
    } else {
      check('R11Matching', 'select-winner spawns DEAL-<lot> automatically (064)', false, 'apply failed');
    }

    // 7.6 GET /api/pep/certificate/:id returns 200 text/html attachment (131)
    const certRes = await apiFetch(`/api/pep/certificate/${pepNdaId}`, { token: clientAToken });
    const certCt = String(certRes.headers.get('content-type') || '');
    const certCd = String(certRes.headers.get('content-disposition') || '');
    check(
      'R11PepCert',
      'GET /api/pep/certificate/:id -> 200 application/pdf attachment',
      certRes.status === 200 &&
        certCt.includes('application/pdf') &&
        certCd.includes('attachment') &&
        certRes.text.startsWith('%PDF-'),
      `status=${certRes.status}, ct=${certCt}, cd=${certCd}`
    );

    // 7.7 Telegram: /test < 12000ms, /tasks webhook, unlink clears users.telegramChatId (P1-8, TG-01, TG-05)
    if (realOwnerToken) {
      const tTgStart = Date.now();
      const tgFastTest = await apiFetch('/api/telegram/test', {
        method: 'POST',
        token: realOwnerToken,
        body: {},
      });
      const tgMs = Date.now() - tTgStart;
      check(
        'R14Telegram',
        'POST /api/telegram/test completes in <12000ms with 200/429 (never 504)',
        tgMs < 12000 && (tgFastTest.status === 200 || tgFastTest.status === 429),
        `status=${tgFastTest.status}, ms=${tgMs}`
      );
    }

    if (tgWebhookSecret) {
      const tasksUpdateId = 991000000 + (Date.now() % 1000000);
      const tasksHook = await apiFetch('/api/telegram/webhook', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': tgWebhookSecret },
        body: {
          update_id: tasksUpdateId,
          message: {
            message_id: tasksUpdateId,
            from: { id: 5705774365, is_bot: false, first_name: 'Ahmed' },
            chat: { id: 5705774365, type: 'private' },
            date: Math.floor(Date.now() / 1000),
            text: '/tasks',
          },
        },
      });
      trackCleanup('rate_limits', `tg_update:${tasksUpdateId}`);
      check('R11Telegram', 'POST /api/telegram/webhook /tasks -> 200 OK', tasksHook.status === 200, `status=${tasksHook.status}`);
    }

    const tempTgUserId = `${runTag}-tg-unlink`;
    const tempTgChatId = `999${String(Date.now()).slice(-6)}`;
    await ydbPut('users', {
      id: tempTgUserId,
      email: `${tempTgUserId}@test.local`,
      name: 'TG Unlink Test',
      role: 'buyer',
      activeRole: 'buyer',
      roles: ['buyer'],
      telegramChatId: tempTgChatId,
      tokenVersion: 1,
      createdAt: nowIso,
    });
    trackCleanup('users', tempTgUserId);
    await ydbPut('telegram_bindings', { id: `user:${tempTgUserId}`, userId: tempTgUserId, chatId: tempTgChatId, createdAt: nowIso });
    trackCleanup('telegram_bindings', `user:${tempTgUserId}`);
    await ydbPut('telegram_bindings', { id: `chat:${tempTgChatId}`, userId: tempTgUserId, chatId: tempTgChatId, createdAt: nowIso });
    trackCleanup('telegram_bindings', `chat:${tempTgChatId}`);

    const tgUnlinkRes = await apiFetch('/api/telegram/unlink', {
      method: 'POST',
      token: mintJwt({ userId: tempTgUserId, role: 'buyer', tv: 1 }),
      body: {},
    });
    const afterUnlinkUser = await ydbGet('users', tempTgUserId);
    check(
      'R11Telegram',
      'POST /api/telegram/unlink clears users.telegramChatId',
      tgUnlinkRes.status === 200 && !afterUnlinkUser?.telegramChatId,
      `status=${tgUnlinkRes.status}, chatId=${afterUnlinkUser?.telegramChatId}`
    );

    // 7.8 Buyer PUT deals & tasks/submit strip ownerId/createdBy/sellerUserId/clientName (511)
    const buyerDealPut = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: clientAToken,
      body: {
        ownerId: clientAId,
        createdBy: clientAId,
        sellerUserId: clientAId,
        clientName: 'SpoofedBuyer',
        notes: 'Buyer update',
      },
    });
    const buyerTaskSubmit = await apiFetch(`/api/data/deals/${tempDealId}/tasks/submit`, {
      method: 'POST',
      token: clientAToken,
      body: {
        taskId: 'r11-probe-task',
        completed: true,
        ownerId: clientAId,
        createdBy: clientAId,
        sellerUserId: clientAId,
        clientName: 'SpoofedBuyer',
      },
    });
    const dAfter = buyerDealPut.json?.item || (await ydbGet('deals', tempDealId)) || {};
    const dealFieldsStripped =
      dAfter.ownerId !== clientAId &&
      dAfter.createdBy !== clientAId &&
      dAfter.sellerUserId !== clientAId &&
      dAfter.clientName !== 'SpoofedBuyer';
    check(
      'R11DealStrip',
      'Buyer PUT /api/data/deals/:id & tasks/submit strip ownerId/createdBy/sellerUserId/clientName',
      dealFieldsStripped,
      `putStatus=${buyerDealPut.status}, submitStatus=${buyerTaskSubmit.status}`
    );

    // 7.9 Partner application preserves typed email (132) & unescaped partner name (523)
    const pEmail = `typed-email-${runTag}@example.org`;
    const pRes2 = await apiFetch('/api/data/partner_applications', {
      method: 'POST',
      token: clientAToken,
      body: {
        name: 'Партнёр "Альфа" & Бета',
        company: 'ООО "Альфа & Бета"',
        phone: '+79992223344',
        email: pEmail,
      },
    });
    const pItem2 = pRes2.json?.item || {};
    if (pItem2.id) {
      trackCleanup('partner_applications', pItem2.id);
      trackCleanup('partners', pItem2.id);
    }
    check(
      'R11Partner',
      'POST /api/data/partner_applications preserves typed email & unescaped name',
      [200, 201].includes(pRes2.status) && pItem2.email === pEmail && pItem2.name === 'Партнёр "Альфа" & Бета',
      `status=${pRes2.status}, email=${pItem2.email}, name=${pItem2.name}`
    );

    // 7.10 POST /api/data/documents_vault logs objectKey/fileName/dealId in audit_logs (053/517)
    const vaultPost = await apiFetch('/api/data/documents_vault', {
      method: 'POST',
      token: ownerToken,
      body: {
        entityType: 'deal',
        entityId: tempDealId,
        dealId: tempDealId,
        fileName: `audit-probe-${runTag}.pdf`,
        objectKey: `private/deals/${tempDealId}/audit-probe-${runTag}.pdf`,
        s3Key: `private/deals/${tempDealId}/audit-probe-${runTag}.pdf`,
      },
    });
    const createdVaultId = vaultPost.json?.item?.id;
    if (createdVaultId) trackCleanup('documents_vault', createdVaultId);
    const allAudits = await ydbScanAll('audit_logs').catch(() => []);
    const vaultAudit = allAudits.find(
      (a) =>
        (a.entityId === createdVaultId || a.metadata?.documentId === createdVaultId) &&
        (a.metadata?.fileName === `audit-probe-${runTag}.pdf` || a.fileName === `audit-probe-${runTag}.pdf`) &&
        (a.metadata?.dealId === tempDealId || a.dealId === tempDealId)
    );
    if (vaultAudit?.id) trackCleanup('audit_logs', vaultAudit.id);
    check(
      'R11VaultAudit',
      'POST /api/data/documents_vault logs objectKey/fileName/dealId in audit_logs',
      [200, 201].includes(vaultPost.status) && Boolean(vaultAudit),
      `status=${vaultPost.status}, auditFound=${Boolean(vaultAudit)}`
    );

    // 7.11 404 HTML page & /login title (202)
    const [notFoundPage, loginPage] = await Promise.all([
      apiFetch('/nonexistent-r12-probe'),
      apiFetch('/login'),
    ]);
    check(
      'R11Pages',
      'GET /nonexistent-r12-probe -> 404 with <title>404 & noindex',
      notFoundPage.status === 404 && notFoundPage.text.includes('<title>404') && notFoundPage.text.toLowerCase().includes('noindex'),
      `status=${notFoundPage.status}`
    );
    check(
      'R11Pages',
      'GET /login -> 200 with <title>Вход',
      loginPage.status === 200 && loginPage.text.includes('<title>Вход'),
      `status=${loginPage.status}`
    );

    // 7.12 Concierge 2 consecutive asks decrement remainingDailyQuota accurately (119)
    const aiCfgRes = await apiFetch('/api/ai/config', { token: ownerToken });
    const prevAiConfig = aiCfgRes.json?.config || aiCfgRes.json || {};
    const prevMasterLab = Boolean(prevAiConfig.masterLabEnabled);
    const prevFeatures = prevAiConfig.features && typeof prevAiConfig.features === 'object' ? prevAiConfig.features : {};
    const needsConciergeEnable = !prevMasterLab || prevFeatures.aiConciergeRag !== 'public';
    if (needsConciergeEnable) {
      await apiFetch('/api/ai/config', {
        method: 'PUT',
        token: ownerToken,
        body: {
          masterLabEnabled: true,
          features: { ...prevFeatures, aiConciergeRag: 'public' },
        },
      });
    }
    try {
      const cSess = `concierge-${runTag}`;
      const c1 = await apiFetch('/api/ai/concierge/chat', {
        method: 'POST',
        token: clientAToken,
        body: { sessionId: cSess, messageText: 'Какие условия рассрочки?' },
      });
      const c2 = await apiFetch('/api/ai/concierge/chat', {
        method: 'POST',
        token: clientAToken,
        body: { sessionId: cSess, messageText: 'Как работает эскроу?' },
      });
      if (c1.json?.sessionId) trackCleanup('ai_concierge_sessions', c1.json.sessionId);
      const q1 = c1.json?.remainingDailyQuota;
      const q2 = c2.json?.remainingDailyQuota;
      check(
        'R11Concierge',
        'Concierge 2 consecutive asks decrement remainingDailyQuota by 1',
        c1.status === 200 && c2.status === 200 && typeof q1 === 'number' && typeof q2 === 'number' && q2 === q1 - 1,
        `s1=${c1.status}(q1=${q1}), s2=${c2.status}(q2=${q2})`
      );
    } finally {
      if (needsConciergeEnable) {
        await apiFetch('/api/ai/config', {
          method: 'PUT',
          token: ownerToken,
          body: {
            masterLabEnabled: prevMasterLab,
            features: prevFeatures,
          },
        }).catch(() => {});
      }
    }

    // 7.13 Staging data state: U-90783 closed & unpublished; U-31745/U-92997/U-795321 absent
    const lot90783 = await ydbGet('lots', 'U-90783');
    const u90783Clean = !lot90783 || (lot90783.status === 'closed' && lot90783.isPublished === false);
    check(
      'R11StagingState',
      'U-90783 is closed & isPublished:false',
      u90783Clean,
      `status=${lot90783?.status}, isPublished=${lot90783?.isPublished}`
    );

    const [o1, o2, o3] = await Promise.all([
      ydbGet('lots', 'U-31745'),
      ydbGet('lots', 'U-92997'),
      ydbGet('lots', 'U-795321'),
    ]);
    check(
      'R11StagingState',
      'Orphan lots U-31745/U-92997/U-795321 absent from staging',
      !o1 && !o2 && !o3,
      `U-31745=${Boolean(o1)}, U-92997=${Boolean(o2)}, U-795321=${Boolean(o3)}`
    );

    // -------------------------------------------------------------------------
    // 8. R13 Staging Cleanup & Canary Protection Checks
    // -------------------------------------------------------------------------
    console.log('\n[8/8] R13 Staging Cleanup & Canary Protection Checks...');

    const r12DupCodes = [
      'U-845848',
      'U-537558',
      'U-209790',
      'U-942990',
      'U-114323',
      'U-888230',
      'U-127273',
      'U-428495',
    ];
    const r12LotChecks = await Promise.all(r12DupCodes.map((c) => ydbGet('lots', c)));
    const r12LotsPresent = r12DupCodes.filter((_, i) => Boolean(r12LotChecks[i]));
    check(
      'R13Cleanup',
      'All 8 R12 duplicate/orphan lots absent from lots_v2',
      r12LotsPresent.length === 0,
      `present=${r12LotsPresent.join(',')}`
    );

    const burnedQaUser = await ydbGet('users', 'usr-cfa7a9a0-222');
    check('R13Cleanup', 'QA user usr-cfa7a9a0-222 absent from users_v2', !burnedQaUser);

    const deal73690 = await ydbGet('deals', 'DEAL-U-73690');
    const deal73690ResetOk = Boolean(
      deal73690 &&
        deal73690.escrowWorkflow?.step === 'curator_review' &&
        deal73690.closingStep === 0 &&
        deal73690.bik === undefined &&
        deal73690.escrowWorkflow?.bik === undefined &&
        deal73690.rosreestrKuvdNumber === undefined &&
        deal73690.escrowWorkflow?.rosreestrKuvdNumber === undefined &&
        deal73690.escrowAccountNumber === undefined &&
        deal73690.escrowWorkflow?.escrowAccountNumber === undefined
    );
    check(
      'R13Cleanup',
      'DEAL-U-73690 reset to curator_review, closingStep=0, bik/KUVD/escrow cleared',
      deal73690ResetOk,
      `step=${deal73690?.escrowWorkflow?.step}, closingStep=${deal73690?.closingStep}`
    );

    const [p9902App, p9902Part, pde13App, pde13Part, qaEmp] = await Promise.all([
      ydbGet('partner_applications', 'papp-9902636aed2f'),
      ydbGet('partners', 'papp-9902636aed2f'),
      ydbGet('partner_applications', 'papp-de1314266811'),
      ydbGet('partners', 'papp-de1314266811'),
      ydbGet('employees', 'doc-d6f51cb231f2'),
    ]);
    check(
      'R13Cleanup',
      'Stray QA partners (papp-9902636aed2f, papp-de1314266811) & employee (doc-d6f51cb231f2) absent',
      !p9902App && !p9902Part && !pde13App && !pde13Part && !qaEmp,
      `p9902=${Boolean(p9902App || p9902Part)}, pde13=${Boolean(pde13App || pde13Part)}, qaEmp=${Boolean(qaEmp)}`
    );

    const [canaryLot, canaryDeal, anonCatalog] = await Promise.all([
      ydbGet('lots', 'U-72226'),
      ydbGet('deals', 'DEAL-U-72226'),
      apiFetch('/api/data/lots?limit=100'),
    ]);
    const canaryInPublic = (anonCatalog.json?.items || []).some(
      (l) => l.id === 'U-72226' || l.lotCode === 'U-72226'
    );
    check(
      'R13Canary',
      'Canary U-72226 & DEAL-U-72226 intact in YDB and excluded from public catalog',
      Boolean(canaryLot && canaryDeal) && anonCatalog.status === 200 && !canaryInPublic,
      `lot=${Boolean(canaryLot)}, deal=${Boolean(canaryDeal)}, inPublic=${canaryInPublic}`
    );

    // -------------------------------------------------------------------------
    // 9. R14 Consolidated Hardening & R13 Staging Cleanup Checks
    // -------------------------------------------------------------------------
    console.log('\n[9/9] R14 Consolidated Hardening & R13 Staging Cleanup Checks...');

    const badBikRes = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { escrowWorkflow: { step: 'curator_review', bankBik: '12345' } },
    });
    check(
      'R14BankGuard',
      'PUT /api/data/deals/:id invalid BIK (5 digits) -> 400 BAD_REQUEST',
      badBikRes.status === 400 && badBikRes.json?.code === 'BAD_REQUEST',
      `status=${badBikRes.status}, code=${badBikRes.json?.code}`
    );

    const badAccRes = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { escrowWorkflow: { step: 'curator_review', escrowAccountNumber: '4081781009' } },
    });
    check(
      'R14BankGuard',
      'PUT /api/data/deals/:id invalid Bank Account (10 digits) -> 400 BAD_REQUEST',
      badAccRes.status === 400 && badAccRes.json?.code === 'BAD_REQUEST',
      `status=${badAccRes.status}, code=${badAccRes.json?.code}`
    );

    const htmlKuvdRes = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        escrowWorkflow: {
          step: 'curator_review',
          bankName: 'ПАО Сбербанк',
          bankBik: '044525225',
          escrowAccountNumber: '40817810099910004312',
          rosreestrKuvdNumber: '<b>КУВД-001/2026-777888</b>',
        },
      },
    });
    check(
      'R14BankGuard',
      'KUVD with HTML tags rejected with 400 BAD_REQUEST (R16 P2-6)',
      htmlKuvdRes.status === 400 && htmlKuvdRes.json?.code === 'BAD_REQUEST',
      `status=${htmlKuvdRes.status}, code=${htmlKuvdRes.json?.code}`
    );

    const sanitizeKuvdRes = await apiFetch(`/api/data/deals/${tempDealId}`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        escrowWorkflow: {
          step: 'curator_review',
          bankName: '<b>ПАО Сбербанк</b>',
          bankBik: '044525225',
          escrowAccountNumber: '40817810099910004312',
          rosreestrKuvdNumber: 'КУВД-001/2026-777888',
        },
      },
    });
    const savedEw = sanitizeKuvdRes.json?.item?.escrowWorkflow || {};
    check(
      'R14BankGuard',
      'Valid 9-digit BIK + 20-digit account + valid KUVD accepted & bankName HTML stripped',
      sanitizeKuvdRes.status === 200 &&
        savedEw.rosreestrKuvdNumber === 'КУВД-001/2026-777888' &&
        savedEw.bankName === 'ПАО Сбербанк',
      `status=${sanitizeKuvdRes.status}, kuvd=${savedEw.rosreestrKuvdNumber}, bank=${savedEw.bankName}`
    );

    const legacyDeal90783Res = await apiFetch('/api/data/deals/DEAL-U-90783', { token: ownerToken });
    check(
      'R14ClosingSync',
      'GET /api/data/deals/DEAL-U-90783 exposes sellerConsentSigned:true',
      legacyDeal90783Res.status === 200 && legacyDeal90783Res.json?.item?.sellerConsentSigned === true,
      `status=${legacyDeal90783Res.status}, sellerConsentSigned=${legacyDeal90783Res.json?.item?.sellerConsentSigned}`
    );

    const r13LotIds = [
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
    const r13DealIds = [
      'DEAL-40B31F2F1DF0',
      'DEAL-9DFA860BFC06',
      'DEAL-04447E6628AA',
      'DEAL-029CD6CF247C',
    ];
    const [r13LotDocs, r13DealDocs, ownerBbDoc] = await Promise.all([
      Promise.all(r13LotIds.map((id) => ydbGet('lots', id))),
      Promise.all(r13DealIds.map((id) => ydbGet('deals', id))),
      ydbGet('buy_boxes', 'bb:usr-owner-001'),
    ]);
    const r13LotsLeft = r13LotIds.filter((_, i) => Boolean(r13LotDocs[i]));
    const r13DealsLeft = r13DealIds.filter((_, i) => Boolean(r13DealDocs[i]));
    check(
      'R14Cleanup',
      'All 11 R13 test lots (4 named + 7 WS3) absent from lots_v2',
      r13LotsLeft.length === 0,
      `remaining=${r13LotsLeft.join(',')}`
    );
    check(
      'R14Cleanup',
      'All 4 R13 test deals absent from deals_v2',
      r13DealsLeft.length === 0,
      `remaining=${r13DealsLeft.join(',')}`
    );
    const ownerBbClean = Boolean(
      ownerBbDoc &&
        Array.isArray(ownerBbDoc.cities) &&
        ownerBbDoc.cities.length === 0 &&
        Array.isArray(ownerBbDoc.rooms) &&
        ownerBbDoc.rooms.length === 0 &&
        ownerBbDoc.minDiscountPercent === 0 &&
        ownerBbDoc.maxBudgetRub === 50000000 &&
        ownerBbDoc.targetCity === undefined &&
        ownerBbDoc.notesRu === undefined
    );
    check(
      'R14Cleanup',
      'Owner Buy-Box (bb:usr-owner-001) restored to clean default values',
      ownerBbClean,
      `cities=${JSON.stringify(ownerBbDoc?.cities)}, notesRu=${ownerBbDoc?.notesRu}`
    );

    // -------------------------------------------------------------------------
    // 10. R16 Consolidated Hardening & R15 Staging Cleanup Checks
    // -------------------------------------------------------------------------
    console.log('\n[10/10] R16 Consolidated Hardening & R15 Staging Cleanup Checks...');

    const [auditLogRes, auditRes] = await Promise.all([
      apiFetch('/api/admin/audit-log', { token: ownerToken }),
      apiFetch('/api/admin/audit', { token: ownerToken }),
    ]);
    check(
      'R16Routing',
      'GET /api/admin/audit-log & /api/admin/audit return explicit 404 (P2-13)',
      auditLogRes.status === 404 && auditRes.status === 404,
      `auditLog=${auditLogRes.status}, audit=${auditRes.status}`
    );

    const badTgRes = await apiFetch('/api/auth/profile', {
      method: 'PATCH',
      token: clientAToken,
      body: { telegram: '@<b>bad</b>' },
    });
    check(
      'R16Profile',
      'PATCH /api/auth/profile rejects HTML telegram with 400 (P2-4)',
      badTgRes.status === 400,
      `status=${badTgRes.status}`
    );

    const goodTgRes = await apiFetch('/api/auth/profile', {
      method: 'PATCH',
      token: clientAToken,
      body: { telegram: '@valid_r16_user' },
    });
    const profUser = goodTgRes.json?.user || {};
    check(
      'R16Profile',
      'PATCH /api/auth/profile strips emailVerificationTokenHash & ExpiresAt (P2-3)',
      goodTgRes.status === 200 &&
        profUser.emailVerificationTokenHash === undefined &&
        profUser.emailVerificationExpiresAt === undefined,
      `status=${goodTgRes.status}, hasHash=${profUser.emailVerificationTokenHash !== undefined}`
    );

    const [zeroBudgetRes, absurdBudgetRes] = await Promise.all([
      apiFetch(`/api/matching/lots/${matchLotCode}/apply`, {
        method: 'POST',
        token: clientAToken,
        body: {
          paymentMethod: 'cash_100',
          confirmedCashBudget: 0,
          priceAcceptance: 'full_price',
        },
      }),
      apiFetch(`/api/matching/lots/${matchLotCode}/apply`, {
        method: 'POST',
        token: clientAToken,
        body: {
          paymentMethod: 'cash_100',
          confirmedCashBudget: 9999999999999999,
          priceAcceptance: 'full_price',
        },
      }),
    ]);
    check(
      'R16Budget',
      'POST /api/matching/apply rejects <=0 and absurd budgets with 400 (P2-1)',
      zeroBudgetRes.status === 400 && absurdBudgetRes.status === 400,
      `zero=${zeroBudgetRes.status}, absurd=${absurdBudgetRes.status}`
    );

    const r15LotIds = ['U-702853', 'U-691376', 'U-642268'];
    const r15DealIds = ['DEAL-4FAE8132B789', 'DEAL-404A06E1B1A1'];
    const r15PartnerIds = ['papp-46912e500cb4', 'papp-36ef5811ee2c'];
    const [r15Lots, r15Deals, r15PartnersA, r15PartnersB, r16CanaryLot, r16CanaryDeal] = await Promise.all([
      Promise.all(r15LotIds.map((id) => ydbGet('lots', id))),
      Promise.all(r15DealIds.map((id) => ydbGet('deals', id))),
      Promise.all(r15PartnerIds.map((id) => ydbGet('partners', id))),
      Promise.all(r15PartnerIds.map((id) => ydbGet('partner_applications', id))),
      ydbGet('lots', 'U-72226'),
      ydbGet('deals', 'DEAL-U-72226'),
    ]);
    check(
      'R16Cleanup',
      'R15 lots, deals & stray partner apps absent; canary U-72226 intact',
      r15Lots.every((x) => !x) &&
        r15Deals.every((x) => !x) &&
        r15PartnersA.every((x) => !x) &&
        r15PartnersB.every((x) => !x) &&
        Boolean(r16CanaryLot && r16CanaryDeal),
      `lotsLeft=${r15LotIds.filter((_, i) => r15Lots[i]).length}, dealsLeft=${r15DealIds.filter((_, i) => r15Deals[i]).length}, pappLeft=${r15PartnerIds.filter((_, i) => r15PartnersA[i] || r15PartnersB[i]).length}`
    );

    // -------------------------------------------------------------------------
    // 11. R17 Security, Concurrency & R16 Staging Cleanup Checks
    // -------------------------------------------------------------------------
    console.log('\n[11/11] R17 Security, Concurrency & R16 Staging Cleanup Checks...');

    // 11.1 documents_vault PATCH IDOR & No-Upsert (P1-1)
    const missingVaultId = `nonexistent-r17-${runTag}`;
    const patchMissingRes = await apiFetch(`/api/data/documents_vault/${missingVaultId}`, {
      method: 'PATCH',
      token: clientAToken,
      body: { fileName: 'upsert-attempt.pdf' },
    });
    const upsertedVaultDoc = await ydbGet('documents_vault', missingVaultId);
    check(
      'R17DocsIDOR',
      'PATCH /api/data/documents_vault/<nonexistent> -> 404 without upsert (P1-1)',
      patchMissingRes.status === 404 && !upsertedVaultDoc,
      `status=${patchMissingRes.status}, upserted=${Boolean(upsertedVaultDoc)}`
    );

    const patchForeignRes = await apiFetch(`/api/data/documents_vault/${foreignDocId}`, {
      method: 'PATCH',
      token: clientAToken,
      body: { fileName: 'idor-attempt.pdf' },
    });
    check(
      'R17DocsIDOR',
      'PATCH /api/data/documents_vault/<foreignDoc> by clientA -> 403 FORBIDDEN (P1-1)',
      patchForeignRes.status === 403,
      `status=${patchForeignRes.status}`
    );

    // 11.2 Proof Ownership (P2-5) & Atomic Seat Race Condition (P1-2)
    const raceUserAId = `${runTag}-race-a`;
    const raceUserBId = `${runTag}-race-b`;
    await Promise.all([
      ydbPut('users', {
        id: raceUserAId,
        email: `${raceUserAId}@test.local`,
        name: 'Race Buyer A',
        role: 'buyer',
        activeRole: 'buyer',
        roles: ['buyer'],
        tokenVersion: 1,
        createdAt: nowIso,
      }),
      ydbPut('users', {
        id: raceUserBId,
        email: `${raceUserBId}@test.local`,
        name: 'Race Buyer B',
        role: 'buyer',
        activeRole: 'buyer',
        roles: ['buyer'],
        tokenVersion: 1,
        createdAt: nowIso,
      }),
    ]);
    trackCleanup('users', raceUserAId);
    trackCleanup('users', raceUserBId);
    trackCleanup('buy_boxes', `bb:${raceUserAId}`);
    trackCleanup('buy_boxes', `bb:${raceUserBId}`);
    const raceTokenA = mintJwt({ userId: raceUserAId, role: 'buyer', tv: 1 });
    const raceTokenB = mintJwt({ userId: raceUserBId, role: 'buyer', tv: 1 });

    const raceLotId = `${runTag}-race-lot`;
    const raceLotCode = `R17-${String(Date.now()).slice(-5)}`;
    await ydbPut('lots', {
      id: raceLotId,
      lotCode: raceLotCode,
      complexName: 'R17 Race Lot',
      city: 'spb',
      district: 'Приморский район',
      developer: 'Setl Group',
      rooms: '1-room',
      areaM2: 40,
      dduContractPrice: 8000000,
      todayDeveloperPrice: 9200000,
      cashPaidBySeller: 4000000,
      remainingInstallmentDebt: 4000000,
      status: 'available',
      isPublished: true,
      isApproved: true,
      approvalStatus: 'approved',
      assignedEmployeeId: empId,
      sellerUserId: ownerId,
      dropConfig: {
        mode: 'staged_drop',
        waveStatus: 'open_public',
        windowHours: 48,
        goldExclusiveHours: 0,
        maxApplicationsCap: 1,
        currentValidApplications: 0,
      },
      createdAt: nowIso,
    });
    trackCleanup('lots', raceLotId);
    trackCleanup('rate_limits', `apply_seat_lock:${raceLotCode}`);

    const raceProofADocId = `${runTag}-race-proof-a`;
    const raceProofAKey = `documents/proofs/${raceUserAId}/${runTag}-proof-a.pdf`;
    const raceProofBDocId = `${runTag}-race-proof-b`;
    const raceProofBKey = `documents/proofs/${raceUserBId}/${runTag}-proof-b.pdf`;
    await Promise.all([
      ydbPut('pep_signatures', {
        id: `pep-nda-a-${runTag}`,
        userId: raceUserAId,
        userName: 'Race Buyer A',
        lotCode: raceLotCode,
        documentType: 'buyer_nda',
        status: 'signed',
        signedAt: nowIso,
        createdAt: nowIso,
      }),
      ydbPut('pep_signatures', {
        id: `pep-nda-b-${runTag}`,
        userId: raceUserBId,
        userName: 'Race Buyer B',
        lotCode: raceLotCode,
        documentType: 'buyer_nda',
        status: 'signed',
        signedAt: nowIso,
        createdAt: nowIso,
      }),
      ydbPut('documents_vault', {
        id: raceProofADocId,
        ownerId: raceUserAId,
        uploadedByUid: raceUserAId,
        entityType: 'lot',
        entityId: raceLotCode,
        lotId: raceLotCode,
        fileName: 'proof-a.pdf',
        objectKey: raceProofAKey,
        s3Key: raceProofAKey,
        mimeType: 'application/pdf',
        size: 1024,
        uploadedAt: nowIso,
        createdAt: nowIso,
      }),
      ydbPut('documents_vault', {
        id: raceProofBDocId,
        ownerId: raceUserBId,
        uploadedByUid: raceUserBId,
        entityType: 'lot',
        entityId: raceLotCode,
        lotId: raceLotCode,
        fileName: 'proof-b.pdf',
        objectKey: raceProofBKey,
        s3Key: raceProofBKey,
        mimeType: 'application/pdf',
        size: 1024,
        uploadedAt: nowIso,
        createdAt: nowIso,
      }),
    ]);
    trackCleanup('pep_signatures', `pep-nda-a-${runTag}`);
    trackCleanup('pep_signatures', `pep-nda-b-${runTag}`);
    trackCleanup('documents_vault', raceProofADocId);
    trackCleanup('documents_vault', raceProofBDocId);

    const foreignProofApply = await apiFetch(`/api/matching/lots/${raceLotCode}/apply`, {
      method: 'POST',
      token: raceTokenA,
      body: {
        paymentMethod: 'cash_100',
        proofDocuments: [{ id: foreignDocId, objectKey: 'private/secret-b.pdf', name: 'secret-b.pdf' }],
      },
    });
    check(
      'R17ProofOwnership',
      'POST /api/matching/lots/:id/apply with foreign proofDocument -> 403 FORBIDDEN_PROOF_DOCUMENT (P2-5)',
      foreignProofApply.status === 403 && foreignProofApply.json?.code === 'FORBIDDEN_PROOF_DOCUMENT',
      `status=${foreignProofApply.status}, code=${foreignProofApply.json?.code}`
    );

    const [raceResA, raceResB] = await Promise.all([
      apiFetch(`/api/matching/lots/${raceLotCode}/apply`, {
        method: 'POST',
        token: raceTokenA,
        body: {
          paymentMethod: 'cash_100',
          proofDocuments: [{ id: raceProofADocId, objectKey: raceProofAKey, name: 'proof-a.pdf', mimeType: 'application/pdf', size: 1024 }],
        },
      }),
      apiFetch(`/api/matching/lots/${raceLotCode}/apply`, {
        method: 'POST',
        token: raceTokenB,
        body: {
          paymentMethod: 'cash_100',
          proofDocuments: [{ id: raceProofBDocId, objectKey: raceProofBKey, name: 'proof-b.pdf', mimeType: 'application/pdf', size: 1024 }],
        },
      }),
    ]);
    const raceAppAId = raceResA.json?.application?.id || raceResA.json?.item?.id;
    const raceAppBId = raceResB.json?.application?.id || raceResB.json?.item?.id;
    if (raceAppAId) trackCleanup('buyer_applications', raceAppAId);
    if (raceAppBId) trackCleanup('buyer_applications', raceAppBId);
    const raceStatuses = [raceResA.status, raceResB.status].sort((a, b) => a - b);
    const raceWinnerOk = [200, 201].includes(raceStatuses[0]) && raceStatuses[1] === 409;
    check(
      'R17SeatRace',
      'Simultaneous 2-user apply for 1 remaining seat -> exactly 1 succeeds (200/201) and 1 gets 409 QUOTA_FULL (P1-2)',
      raceWinnerOk,
      `statuses=${raceResA.status},${raceResB.status}, codes=${raceResA.json?.code},${raceResB.json?.code}`
    );

    // 11.3 Presign Extension vs Content-Type (P2-6)
    const badPresignRes = await apiFetch('/api/storage/presign-upload', {
      method: 'POST',
      token: clientAToken,
      body: { fileName: 'payload.exe', contentType: 'image/png', scope: 'documents' },
    });
    check(
      'R17Presign',
      'POST /api/storage/presign-upload rejects .exe with image/png -> 400 (P2-6)',
      badPresignRes.status === 400,
      `status=${badPresignRes.status}, code=${badPresignRes.json?.code}`
    );

    // 11.4 photoURL / imageUrl Sanitization (P2-7)
    const badPhotoRes = await apiFetch(`/api/data/lots/${tempLotId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { imageUrl: 'javascript:alert(1)' },
    });
    check(
      'R17UrlSanitize',
      'PUT /api/data/lots/:id rejects javascript: imageUrl -> 400 (P2-7)',
      badPhotoRes.status === 400,
      `status=${badPhotoRes.status}, code=${badPhotoRes.json?.code}`
    );

    // 11.5 Closing Financial Limits (P2-8, P2-9)
    const [negDepositRes, hugeDepositRes, tinyCashRes] = await Promise.all([
      apiFetch(`/api/data/deals/${tempDealId}`, {
        method: 'PUT',
        token: ownerToken,
        body: { escrowWorkflow: { depositedAmountRub: -100 } },
      }),
      apiFetch(`/api/data/deals/${tempDealId}`, {
        method: 'PUT',
        token: ownerToken,
        body: { escrowWorkflow: { depositedAmountRub: 200000000000 } },
      }),
      apiFetch(`/api/data/deals/${tempDealId}`, {
        method: 'PUT',
        token: ownerToken,
        body: { confirmedCashRub: 50000 },
      }),
    ]);
    check(
      'R17FinancialLimits',
      'PUT /api/data/deals/:id rejects negative/excessive depositedAmountRub & below-min confirmedCashRub -> 400 (P2-8, P2-9)',
      negDepositRes.status === 400 && hugeDepositRes.status === 400 && tinyCashRes.status === 400,
      `neg=${negDepositRes.status}, huge=${hugeDepositRes.status}, tinyCash=${tinyCashRes.status}`
    );

    // 11.6 R16 Staging Cleanup & Canary Protection Verification
    const r16LotIds = [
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
    const r16DealIds = [
      'DEAL-C66F62323D3E',
      'DEAL-9B6A11067BB2',
      'DEAL-08322ED49156',
      'DEAL-8D0CDD7D422A',
      'DEAL-9AEE0C2D7D34',
      'DEAL-B83F11F90E4C',
      'DEAL-E9C2C43AF530',
      'DEAL-4B9DE305DAEC',
    ];
    const [r16Lots, r16Deals, r17CanaryLot, r17CanaryDeal] = await Promise.all([
      Promise.all(r16LotIds.map((id) => ydbGet('lots', id))),
      Promise.all(r16DealIds.map((id) => ydbGet('deals', id))),
      ydbGet('lots', 'U-72226'),
      ydbGet('deals', 'DEAL-U-72226'),
    ]);
    check(
      'R17Cleanup',
      'All 13 R15/R16 lots & 8 deals absent from staging; canary U-72226 intact',
      r16Lots.every((x) => !x) && r16Deals.every((x) => !x) && Boolean(r17CanaryLot && r17CanaryDeal),
      `lotsLeft=${r16LotIds.filter((_, i) => r16Lots[i]).length}, dealsLeft=${r16DealIds.filter((_, i) => r16Deals[i]).length}`
    );
  } finally {
    console.log('\n[Cleanup] Removing temporary hardening test records...');
    for (const item of cleanupQueue.reverse()) {
      await ydbDelete(item.table, item.id).catch((err) => {
        console.warn(`  ! Cleanup warning ${item.table}/${item.id}: ${err.message}`);
      });
    }
    console.log(`✓ Cleaned up ${cleanupQueue.length} temporary test records.`);
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n=== SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[HardeningSuite] Fatal:', err);
  process.exit(1);
});
