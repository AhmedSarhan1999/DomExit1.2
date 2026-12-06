/**
 * infrastructure/scripts/cleanup-forged-consents-staging.mjs
 * Hard-deletes forged user_consents records on Staging YDB.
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
  console.error('[CleanupForgedConsents] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[CleanupForgedConsents] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[CleanupForgedConsents] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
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
  console.error('[CleanupForgedConsents] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY');
  process.exit(1);
}

const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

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
  if (!res.ok) {
    throw new Error(`YDB ${target} failed HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function deleteAndVerify(tableName, id) {
  try {
    const before = await ydbCall('DynamoDB_20120810.GetItem', {
      TableName: tableName,
      Key: { id: { S: id } },
    });
    const existed = Boolean(before?.Item);
    await ydbCall('DynamoDB_20120810.DeleteItem', {
      TableName: tableName,
      Key: { id: { S: id } },
    });
    const after = await ydbCall('DynamoDB_20120810.GetItem', {
      TableName: tableName,
      Key: { id: { S: id } },
    });
    if (after?.Item) {
      throw new Error(`Record ${tableName}/${id} still exists after DeleteItem`);
    }
    console.log(`  - ${tableName}/${id}: ${existed ? 'deleted' : 'absent'} (verified absent)`);
  } catch (err) {
    const msg = String(err?.message || err);
    if (/ResourceNotFoundException|non-existent table|Cannot do operations/i.test(msg)) {
      console.log(`  - ${tableName}/${id}: table not present (skipped)`);
      return;
    }
    throw err;
  }
}

async function main() {
  console.log('=== Cleanup Forged Consents on Staging YDB ===');
  const forgedIds = ['consent-df602e132dbb', 'consent-219484669874'];
  const tables = ['user_consents', 'user_consents_v2'];

  for (const table of tables) {
    for (const id of forgedIds) {
      await deleteAndVerify(table, id);
    }
  }
  console.log('Done. All forged consent records removed and verified absent.');
}

main().catch((err) => {
  console.error('[CleanupForgedConsents] Fatal error:', err);
  process.exit(1);
});
