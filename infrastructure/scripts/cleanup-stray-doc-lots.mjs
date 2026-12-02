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
  console.error('[CleanupStrayDocLots] ERROR: --env must be "staging" or "prod".');
  process.exit(1);
}

if (targetEnv === 'prod' && !isDryRun && !process.argv.includes('--confirm-prod')) {
  console.error(
    '[CleanupStrayDocLots] SAFETY ERROR: Production write requires --confirm-prod (or run with --dry-run).'
  );
  process.exit(1);
}

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[CleanupStrayDocLots] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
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
  console.error(`[CleanupStrayDocLots] Missing endpoint or credentials for env=${targetEnv}.`);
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

async function main() {
  console.log(`[CleanupStrayDocLots] Env=${targetEnv} | DryRun=${isDryRun} | Endpoint=${endpoint}`);
  const { tableName: lotsTable, items: lots } = await scanTableWithFallback('lots_v2', 'lots');
  const { tableName: dealsTable, items: deals } = await scanTableWithFallback('deals_v2', 'deals');
  const { tableName: vaultTable, items: docsVault } = await scanTableWithFallback('documents_vault_v2', 'documents_vault');
  const { items: users } = await scanTableWithFallback('users_v2', 'users');

  const realStaff =
    users.find((u) => u.id === 'usr-staff-002') ||
    users.find((u) => u.role === 'employee' && u.status !== 'blocked' && !u.isBlocked);
  const canonicalStaffId = realStaff?.id || 'usr-staff-002';

  const strayLots = lots.filter((l) => {
    const id = String(l?.id || '').trim().toLowerCase();
    const lc = String(l?.lotCode || l?.code || '').trim().toLowerCase();
    return !lc || id.startsWith('doc-') || lc.startsWith('doc-');
  });

  const legacyCuratorLots = lots.filter(
    (l) =>
      l?.assignedEmployeeId === 'emp-1' ||
      l?.assignedCuratorId === 'emp-1' ||
      l?.curatorId === 'emp-1'
  );
  const legacyCuratorDeals = deals.filter(
    (d) =>
      d?.assignedEmployeeId === 'emp-1' ||
      d?.assignedCuratorId === 'emp-1' ||
      d?.curatorId === 'emp-1'
  );

  console.log(`Found stray doc-* / invalid lots: ${strayLots.length}`);
  console.log(
    `Found emp-1 curator references -> ${canonicalStaffId}: lots=${legacyCuratorLots.length}, deals=${legacyCuratorDeals.length}`
  );

  if (isDryRun) {
    console.log('Dry run summary:', {
      strayIds: strayLots.map((l) => l.id),
      legacyLotIds: legacyCuratorLots.map((l) => l.id),
      legacyDealIds: legacyCuratorDeals.map((d) => d.id),
    });
    return;
  }

  for (const stray of strayLots) {
    if (String(stray.id || '').startsWith('doc-')) {
      const existsInVault = docsVault.some((d) => d.id === stray.id);
      if (!existsInVault && stray.objectKey) {
        await ydbCall('DynamoDB_20120810.PutItem', {
          TableName: vaultTable,
          Item: toDynamo(stray).M,
        });
      }
    }
    await ydbCall('DynamoDB_20120810.DeleteItem', {
      TableName: lotsTable,
      Key: toDynamo({ id: stray.id }).M,
    });
    console.log(`Removed stray pseudo-lot ${stray.id}`);
  }

  for (const lot of legacyCuratorLots) {
    const nextLot = {
      ...lot,
      assignedEmployeeId: lot.assignedEmployeeId === 'emp-1' ? canonicalStaffId : lot.assignedEmployeeId,
      assignedCuratorId: lot.assignedCuratorId === 'emp-1' ? canonicalStaffId : lot.assignedCuratorId,
      curatorId: lot.curatorId === 'emp-1' ? canonicalStaffId : lot.curatorId,
    };
    await ydbCall('DynamoDB_20120810.PutItem', {
      TableName: lotsTable,
      Item: toDynamo(nextLot).M,
    });
    console.log(`Reconciled curator on lot ${lot.id}`);
  }

  for (const deal of legacyCuratorDeals) {
    const nextDeal = {
      ...deal,
      assignedEmployeeId: deal.assignedEmployeeId === 'emp-1' ? canonicalStaffId : deal.assignedEmployeeId,
      assignedCuratorId: deal.assignedCuratorId === 'emp-1' ? canonicalStaffId : deal.assignedCuratorId,
      curatorId: deal.curatorId === 'emp-1' ? canonicalStaffId : deal.curatorId,
    };
    await ydbCall('DynamoDB_20120810.PutItem', {
      TableName: dealsTable,
      Item: toDynamo(nextDeal).M,
    });
    console.log(`Reconciled curator on deal ${deal.id}`);
  }

  console.log('[CleanupStrayDocLots] Completed cleanly.');
}

main().catch((err) => {
  console.error('[CleanupStrayDocLots] Fatal error:', err);
  process.exit(1);
});
