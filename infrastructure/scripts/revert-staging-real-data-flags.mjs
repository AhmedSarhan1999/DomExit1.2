/**
 * infrastructure/scripts/revert-staging-real-data-flags.mjs
 * Ensures protected real-data records on Staging have `is_test = false`.
 * STAGING ONLY. Absolutely NEVER touches Production.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_PATH = path.join(ROOT_DIR, '.env.cloud.local');

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[RevertRealFlags] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[RevertRealFlags] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[RevertRealFlags] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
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
  console.error('[RevertRealFlags] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY');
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
  const text = await res.text();
  if (!res.ok) throw new Error(`YDB ${target} failed HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function setIsTestFalse(table, id) {
  const key = { id: { S: String(id) } };
  const got = await ydbCall('DynamoDB_20120810.GetItem', { TableName: table, Key: key });
  if (!got?.Item) {
    return { status: 'absent' };
  }
  const currentFlag = fromDynamo(got.Item.is_test);
  if (currentFlag === false) {
    return { status: 'already_false' };
  }
  try {
    await ydbCall('DynamoDB_20120810.UpdateItem', {
      TableName: table,
      Key: key,
      UpdateExpression: 'SET #is_test = :f',
      ExpressionAttributeNames: { '#is_test': 'is_test' },
      ExpressionAttributeValues: { ':f': { BOOL: false } },
    });
  } catch {
    await ydbCall('DynamoDB_20120810.PutItem', {
      TableName: table,
      Item: { ...got.Item, is_test: { BOOL: false } },
    });
  }
  return { status: 'reverted_to_false', prev: currentFlag };
}

async function main() {
  console.log('=== Revert Protected Real-Data Flags on Staging (is_test = false) ===');

  const targets = [
    { table: 'lots_v2', id: 'U-882441' },
    { table: 'lots_v2', id: 'U-R11-PUB01' },
    { table: 'lots_v2', id: 'U-R11-DEAL01' },
    { table: 'lots_v2', id: 'U-67603' },
    { table: 'lots_v2', id: 'U-90783' },
    { table: 'deals_v2', id: 'DEAL-BC54F9E68817' },
    { table: 'deals_v2', id: 'DEAL-R11-PORTAL-01' },
    { table: 'deals_v2', id: 'DEAL-U-67603' },
    { table: 'deals_v2', id: 'DEAL-U-90783' },
    { table: 'users_v2', id: 'usr-owner-001' },
    { table: 'users_v2', id: 'usr-yx-c39015c7-8' },
  ];

  let updated = 0;
  for (const t of targets) {
    const res = await setIsTestFalse(t.table, t.id);
    if (res.status === 'reverted_to_false') updated++;
    console.log(`  - ${t.table}/${t.id}: ${res.status}${res.prev !== undefined ? ` (was ${String(res.prev)})` : ''}`);
  }

  console.log(`Done. Reverted ${updated} records to is_test=false.`);
}

main().catch((err) => {
  console.error('[RevertRealFlags] Fatal error:', err);
  process.exit(1);
});
