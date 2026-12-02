/**
 * Idempotent YDB state reconciliation script (`BUG-054, BUG-624, BUG-329`).
 * Reconciles desynchronized `lots`, `deals`, and `buyer_applications`:
 *  1) If a `deal` is closed/completed, marks linked `lot.status = 'closed'`, `isPublished = false`,
 *     `dropConfig.waveStatus = 'closed'`, and closes stale active `buyer_applications` for that lot.
 *  2) If a `lot` is published (`isPublished === true && status === 'available'`) while its linked `deal`
 *     is stuck on `initial_audit`/`document_check`/`packaging`, advances `deal.stage = 'published_matching'`.
 *
 * Usage:
 *   node infrastructure/scripts/reconcile-lot-deal-states.mjs --env staging --dry-run
 *   node infrastructure/scripts/reconcile-lot-deal-states.mjs --env staging
 *   node infrastructure/scripts/reconcile-lot-deal-states.mjs --env prod --confirm-prod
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

const isDryRun = process.argv.includes('--dry-run');
const envArgIdx = process.argv.indexOf('--env');
const targetEnv =
  envArgIdx !== -1 && process.argv[envArgIdx + 1]
    ? process.argv[envArgIdx + 1].trim().toLowerCase()
    : 'staging';

if (targetEnv !== 'staging' && targetEnv !== 'prod') {
  console.error('[ReconcileLotDealStates] ERROR: --env must be "staging" or "prod".');
  process.exit(1);
}

if (targetEnv === 'prod' && !isDryRun && !process.argv.includes('--confirm-prod')) {
  console.error(
    '[ReconcileLotDealStates] SAFETY ERROR: Production write requires --confirm-prod (or run with --dry-run).'
  );
  process.exit(1);
}

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[ReconcileLotDealStates] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const envVars = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const idx = trimmed.indexOf('=');
  if (idx > 0) {
    envVars[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
}

const envConfig = targetEnv === 'prod' ? manifest.production : manifest.staging;
const endpoint = envConfig?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';
const keyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretKey = envVars.YC_SECRET_ACCESS_KEY?.trim();

if (!endpoint || !keyId || !secretKey) {
  console.error(`[ReconcileLotDealStates] Missing endpoint or credentials for env=${targetEnv}.`);
  process.exit(1);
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

function hmac(key, str) {
  return crypto.createHmac('sha256', key).update(str).digest();
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

async function ydbCall(target, bodyObj) {
  const url = new URL(endpoint);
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
  const authorization = `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.0',
      'X-Amz-Date': amzDate,
      'X-Amz-Target': target,
      Authorization: authorization,
    },
    body,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`YDB ${target} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function scanTable(tableName) {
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

async function scanTableWithFallback(primary, fallback) {
  try {
    const items = await scanTable(primary);
    return { tableName: primary, items };
  } catch {
    const items = await scanTable(fallback);
    return { tableName: fallback, items };
  }
}

async function putItem(tableName, item) {
  if (isDryRun) return;
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: tableName,
    Item: toDynamo(item).M,
  });
}

function isDealClosed(deal) {
  return Boolean(
    deal &&
      (deal.status === 'closed' ||
        deal.status === 'completed' ||
        deal.stage === 'completed' ||
        deal.escrowWorkflow?.step === 'deal_finalized')
  );
}

async function main() {
  console.log(`[ReconcileLotDealStates] Env=${targetEnv} | DryRun=${isDryRun} | Endpoint=${endpoint}`);
  const { tableName: lotsTable, items: lots } = await scanTableWithFallback('lots_v2', 'lots');
  const { tableName: dealsTable, items: deals } = await scanTableWithFallback('deals_v2', 'deals');
  const { tableName: appsTable, items: apps } = await scanTableWithFallback(
    'buyer_applications_v2',
    'buyer_applications'
  );

  const nowIso = new Date().toISOString();
  const todayDate = nowIso.split('T')[0];

  const lotByCode = new Map();
  const lotById = new Map();
  for (const l of lots) {
    if (!l || !l.id) continue;
    lotById.set(String(l.id), l);
    if (l.lotCode) lotByCode.set(String(l.lotCode).trim().toUpperCase(), l);
  }

  let closedLotsFixed = 0;
  let publishedDealsSynced = 0;
  let appsClosed = 0;
  const closedLotCodes = new Set();

  for (const d of deals) {
    if (!d || !d.id) continue;
    const dCode = String(d.lotCode || '').trim().toUpperCase();
    const linkedLot = (d.lotId && lotById.get(String(d.lotId))) || (dCode && lotByCode.get(dCode)) || null;
    if (!linkedLot) continue;

    if (isDealClosed(d)) {
      if (dCode) closedLotCodes.add(dCode);
      if (linkedLot.lotCode) closedLotCodes.add(String(linkedLot.lotCode).trim().toUpperCase());

      if (
        linkedLot.status !== 'closed' ||
        linkedLot.isPublished === true ||
        linkedLot.dropConfig?.waveStatus !== 'closed'
      ) {
        linkedLot.status = 'closed';
        linkedLot.isPublished = false;
        linkedLot.isApproved = false;
        linkedLot.closedAt = linkedLot.closedAt || d.closedAt || nowIso;
        linkedLot.updatedAt = nowIso;
        if (linkedLot.dropConfig) {
          linkedLot.dropConfig.waveStatus = 'closed';
          linkedLot.dropConfig.closesAt = linkedLot.dropConfig.closesAt || nowIso;
        }
        await putItem(lotsTable, linkedLot);
        closedLotsFixed++;
        console.log(`  [FIX LOT CLOSED] ${linkedLot.lotCode || linkedLot.id} <- deal ${d.dealId || d.id}`);
      }
    } else if (
      linkedLot.status === 'available' &&
      linkedLot.isPublished === true &&
      ['initial_audit', 'document_check', 'packaging'].includes(String(d.stage || 'initial_audit'))
    ) {
      d.stage = 'published_matching';
      if (linkedLot.isVerified === true) {
        d.fsspClear = true;
        d.efrsbClear = true;
      }
      d.updatedDate = todayDate;
      d.updatedAt = nowIso;
      await putItem(dealsTable, d);
      publishedDealsSynced++;
      console.log(`  [FIX DEAL STAGE] ${d.dealId || d.id} -> published_matching (lot ${linkedLot.lotCode})`);
    }
  }

  for (const l of lots) {
    if (l && (l.status === 'closed' || l.status === 'sold') && l.lotCode) {
      closedLotCodes.add(String(l.lotCode).trim().toUpperCase());
    }
  }

  const closedAppStatuses = new Set(['closed', 'lot_closed', 'completed', 'rejected', 'withdrawn', 'expired']);
  for (const app of apps) {
    if (!app || !app.id) continue;
    const appCode = String(app.lotCode || '').trim().toUpperCase();
    if (!appCode || !closedLotCodes.has(appCode)) continue;
    const qStatus = String(app.queueStatus || '');
    const st = String(app.status || '');
    if (!closedAppStatuses.has(qStatus) || (st && !closedAppStatuses.has(st))) {
      app.queueStatus = 'lot_closed';
      app.status = 'closed';
      app.updatedAt = nowIso;
      await putItem(appsTable, app);
      appsClosed++;
      console.log(`  [FIX APP CLOSED] ${app.id} on closed lot #${appCode}`);
    }
  }

  console.log(
    `[ReconcileLotDealStates] Complete (DryRun=${isDryRun}): closedLotsFixed=${closedLotsFixed}, publishedDealsSynced=${publishedDealsSynced}, appsClosed=${appsClosed}`
  );
}

main().catch((err) => {
  console.error('[ReconcileLotDealStates] FATAL:', err);
  process.exit(1);
});
