/**
 * infrastructure/scripts/nuke-s3-orphans.mjs
 * STAGING ONLY: Directly lists and deletes stubborn S3 orphans under:
 *   - documents/DEAL-U-73690/
 *   - documents/DEAL-U-35322/
 */

import fs from 'node:fs';
import path from 'node:path';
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
const prodBucket = manifest.production?.privateDocsBucket;
const region = manifest.region || 'ru-central1';

if (!privateBucket) {
  console.error('Error: Missing manifest.staging.privateDocsBucket');
  process.exit(1);
}
if (/prod/i.test(privateBucket) || (prodBucket && privateBucket === prodBucket)) {
  console.error('ABORT: Refusing to run against non-staging bucket!');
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

const TARGET_PREFIXES = ['documents/DEAL-U-73690/', 'documents/DEAL-U-35322/'];

async function nukePrefix(prefix) {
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
      if (obj.Key) keys.push(obj.Key);
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);

  if (keys.length === 0) {
    return { prefix, deletedCount: 0, deletedKeys: [] };
  }

  const deletedKeys = [];
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    await s3.send(
      new DeleteObjectsCommand({
        Bucket: privateBucket,
        Delete: {
          Objects: chunk.map((Key) => ({ Key })),
          Quiet: false,
        },
      })
    );
    deletedKeys.push(...chunk);
  }

  return { prefix, deletedCount: deletedKeys.length, deletedKeys };
}

async function main() {
  console.log('=== Staging Direct S3 Orphan Nuke ===');
  console.log('Bucket:', privateBucket);

  const results = [];
  let totalDeleted = 0;
  for (const prefix of TARGET_PREFIXES) {
    const res = await nukePrefix(prefix);
    results.push(res);
    totalDeleted += res.deletedCount;
    for (const k of res.deletedKeys) {
      console.log('DELETED:', k);
    }
  }

  console.log(JSON.stringify({ ok: true, totalDeleted, results }, null, 2));
}

main().catch((err) => {
  console.error('S3 nuke failed:', err);
  process.exit(1);
});
