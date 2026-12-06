/**
 * infrastructure/scripts/clean-specific-orphans.mjs
 * STAGING ONLY:
 * 1. Deletes S3 objects under documents/DEAL-U-73690/ and documents/DEAL-U-35322/
 *    in Staging private docs bucket (domexit-private-docs-staging).
 * 2. Updates Staging YDB documents_vault_v2 records matching IMG_1617, IMG_1618, IMG_1620
 *    to set is_test = false (their parent lot U-882441 is real data).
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

const {
  S3Client,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} = require(path.join(ROOT_DIR, 'backend/node_modules/@aws-sdk/client-s3'));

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
const region = manifest.region || 'ru-central1';

if (!privateBucket || !ydbEndpoint) {
  console.error('Error: Missing staging bucket or YDB endpoint in cloud-manifest.json');
  process.exit(1);
}
if (/prod/i.test(privateBucket) || /prod/i.test(ydbEndpoint)) {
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

const S3_ORPHAN_PREFIXES = ['documents/DEAL-U-73690/', 'documents/DEAL-U-35322/'];
const TARGET_IMAGE_PATTERNS = ['IMG_1617', 'IMG_1618', 'IMG_1620'];

async function deleteS3Prefix(prefix) {
  let continuationToken;
  const keys = [];
  do {
    const res = await s3.send(
      new ListObjectsV2Command({
        Bucket: privateBucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );
    for (const obj of res.Contents || []) {
      if (obj.Key) keys.push({ Key: obj.Key });
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);

  if (keys.length === 0) {
    return 0;
  }

  let deleted = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: privateBucket,
        Delete: { Objects: chunk, Quiet: false },
      })
    );
    deleted += chunk.length;
  }
  return deleted;
}

async function unflagRealImageDocs() {
  let exclusiveStartKey;
  const matched = [];
  do {
    const res = await ydbCall('DynamoDB_20120810.Scan', {
      TableName: 'documents_vault_v2',
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    });
    for (const rawItem of res.Items || []) {
      const item = {};
      for (const k of Object.keys(rawItem)) {
        item[k] = fromDynamo(rawItem[k]);
      }
      const hay = [
        item.fileName,
        item.name,
        item.originalName,
        item.objectKey,
        item.s3Key,
      ]
        .filter(Boolean)
        .join(' ')
        .toUpperCase();
      if (TARGET_IMAGE_PATTERNS.some((pat) => hay.includes(pat))) {
        matched.push(item);
      }
    }
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  const nowIso = new Date().toISOString();
  const updatedIds = [];
  for (const item of matched) {
    if (item.is_test === false) {
      updatedIds.push({ id: item.id, status: 'already_false' });
      continue;
    }
    await ydbCall('DynamoDB_20120810.UpdateItem', {
      TableName: 'documents_vault_v2',
      Key: { id: { S: String(item.id) } },
      UpdateExpression: 'SET is_test = :f, updatedAt = :now',
      ExpressionAttributeValues: {
        ':f': { BOOL: false },
        ':now': { S: nowIso },
      },
    });
    updatedIds.push({
      id: item.id,
      fileName: item.fileName || item.name || item.originalName || '',
      lotId: item.lotId || item.entityId || '',
      status: 'updated_to_false',
    });
  }
  return updatedIds;
}

async function main() {
  console.log('=== Staging Targeted Orphan Cleanup ===');
  console.log('Bucket:', privateBucket);
  console.log('YDB Endpoint:', ydbEndpoint);

  const deletedByPrefix = {};
  for (const prefix of S3_ORPHAN_PREFIXES) {
    const count = await deleteS3Prefix(prefix);
    deletedByPrefix[prefix] = count;
  }

  const updatedDocs = await unflagRealImageDocs();

  console.log(
    JSON.stringify(
      {
        ok: true,
        deletedByPrefix,
        updatedDocs,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Cleanup failed:', err);
  process.exit(1);
});
