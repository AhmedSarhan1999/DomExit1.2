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
};

function resolveStagingTable(table) {
  return V2_STAGING_TABLE_MAP[table] || table;
}

async function ydbPut(table, item) {
  await ydbCall('DynamoDB_20120810.PutItem', { TableName: resolveStagingTable(table), Item: toDynamo(item).M });
}

async function ydbDelete(table, id) {
  await ydbCall('DynamoDB_20120810.DeleteItem', { TableName: resolveStagingTable(table), Key: { id: { S: String(id) } } });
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

async function apiFetch(routePath, { method = 'GET', token, body, origin } = {}) {
  const headers = { Accept: 'application/json' };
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
