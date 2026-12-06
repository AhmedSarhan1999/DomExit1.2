/**
 * infrastructure/scripts/seed-qa-verification.mjs
 * STAGING ONLY: Seeds two verification scenarios for QA:
 *   - Scenario A (403 Guard): Lot with is_test = false, title "SAFE TO TEST DELETE 403"
 *   - Scenario B (S3 Deal Cascade): Lot + Deal with is_test = true, title "CASCADE S3 TEST",
 *     plus 3 dummy text files in Staging S3 under documents/DEAL-<lotId>/
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

const { S3Client, PutObjectCommand } = require(
  path.join(ROOT_DIR, 'backend/node_modules/@aws-sdk/client-s3')
);

const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_PATH = path.join(ROOT_DIR, '.env.cloud.local');

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('Error: infrastructure/cloud-manifest.json or .env.cloud.local not found.');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const envVars = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const eqIdx = trimmed.indexOf('=');
  if (eqIdx > 0) {
    envVars[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
  }
}

const privateBucket = manifest.staging?.privateDocsBucket;
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodBucket = manifest.production?.privateDocsBucket;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!privateBucket || !ydbEndpoint) {
  console.error('Error: Missing staging bucket or YDB endpoint in cloud-manifest.json');
  process.exit(1);
}
if (
  /prod/i.test(privateBucket) ||
  /prod/i.test(ydbEndpoint) ||
  (prodBucket && privateBucket === prodBucket) ||
  (prodEndpoint && ydbEndpoint === prodEndpoint)
) {
  console.error('ABORT: Refusing to run against non-staging resource!');
  process.exit(1);
}

const accessKeyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretAccessKey = envVars.YC_SECRET_ACCESS_KEY?.trim();
if (!accessKeyId || !secretAccessKey) {
  console.error('Error: YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY missing in .env.cloud.local');
  process.exit(1);
}

const s3 = new S3Client({
  region,
  endpoint: 'https://storage.yandexcloud.net',
  credentials: { accessKeyId, secretAccessKey },
});

const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

function toDynamo(val) {
  if (val === null || val === undefined) return { NULL: true };
  if (typeof val === 'string') return { S: val };
  if (typeof val === 'number') return { N: String(val) };
  if (typeof val === 'boolean') return { BOOL: val };
  if (Array.isArray(val)) return { L: val.map(toDynamo) };
  if (typeof val === 'object') {
    const M = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) M[k] = toDynamo(v);
    }
    return { M };
  }
  return { S: String(val) };
}

function toDynamoItem(obj) {
  const item = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) item[k] = toDynamo(v);
  }
  return item;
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
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), 'dynamodb'), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const res = await fetch(ydbEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.0',
      'X-Amz-Date': amzDate,
      'X-Amz-Target': target,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`YDB ${target} failed HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function pickUnusedLotId(preferred) {
  const got = await ydbCall('DynamoDB_20120810.GetItem', {
    TableName: 'lots_v2',
    Key: { id: { S: preferred } },
  });
  if (!got?.Item) return preferred;
  return `U-${Math.floor(100000 + Math.random() * 899999)}`;
}

async function main() {
  console.log('=== Seeding QA Verification Data on Staging ===');
  const nowIso = new Date().toISOString();

  // Scenario A: Generic lot with is_test = false
  const lotAId = await pickUnusedLotId('U-990403');
  const lotA = {
    id: lotAId,
    lotCode: lotAId,
    title: 'SAFE TO TEST DELETE 403',
    lotTitle: 'SAFE TO TEST DELETE 403',
    complexName: 'SAFE TO TEST DELETE 403',
    developer: 'QA Guard Verification',
    city: 'Москва',
    status: 'intake_moderation',
    isApproved: false,
    dduContractPrice: 12000000,
    cashPaidBySeller: 3000000,
    ownerId: 'usr-owner-001',
    createdBy: 'usr-owner-001',
    sellerUserId: 'usr-owner-001',
    is_test: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: 'lots_v2',
    Item: toDynamoItem(lotA),
  });

  // Scenario B: Test lot + deal (is_test = true) + 3 S3 files under documents/DEAL-<dealSuffix>/
  const lotBId = await pickUnusedLotId('U-990888');
  const dealBId = `DEAL-${lotBId}`;

  const lotB = {
    id: lotBId,
    lotCode: lotBId,
    title: 'CASCADE S3 TEST',
    lotTitle: 'CASCADE S3 TEST',
    complexName: 'CASCADE S3 TEST',
    developer: 'QA Cascade Verification',
    city: 'Москва',
    status: 'intake_moderation',
    isApproved: false,
    dduContractPrice: 15000000,
    cashPaidBySeller: 4000000,
    ownerId: 'usr-owner-001',
    createdBy: 'usr-owner-001',
    sellerUserId: 'usr-owner-001',
    is_test: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: 'lots_v2',
    Item: toDynamoItem(lotB),
  });

  const dealB = {
    id: dealBId,
    dealId: dealBId,
    lotId: lotBId,
    lotCode: lotBId,
    lotTitle: 'CASCADE S3 TEST',
    complexName: 'CASCADE S3 TEST',
    stage: 'initial_audit',
    status: 'active',
    ownerId: 'usr-owner-001',
    createdBy: 'usr-owner-001',
    sellerUserId: 'usr-owner-001',
    is_test: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: 'deals_v2',
    Item: toDynamoItem(dealB),
  });

  const s3Prefix = `documents/${dealBId}/`;
  const s3Keys = [];
  for (let i = 1; i <= 3; i++) {
    const key = `${s3Prefix}dummy-${i}.txt`;
    await s3.send(
      new PutObjectCommand({
        Bucket: privateBucket,
        Key: key,
        Body: Buffer.from(`QA Cascade S3 verification dummy file #${i} for ${dealBId}\n`, 'utf-8'),
        ContentType: 'text/plain; charset=utf-8',
      })
    );
    s3Keys.push(key);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        scenarioA: { lotId: lotAId, is_test: false, title: lotA.title },
        scenarioB: { lotId: lotBId, dealId: dealBId, is_test: true, title: lotB.title, s3Prefix, s3Keys },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
