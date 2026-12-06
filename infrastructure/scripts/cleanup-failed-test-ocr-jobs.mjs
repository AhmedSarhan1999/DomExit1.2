/**
 * infrastructure/scripts/cleanup-failed-test-ocr-jobs.mjs
 * Staging-only cleanup of failed OCR jobs (`is_test === true && status === 'failed'`)
 * and any linked `ai_legal_analyses_v2` records.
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
  console.error('[CleanupFailedTestOcr] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[CleanupFailedTestOcr] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[CleanupFailedTestOcr] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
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
  console.error('[CleanupFailedTestOcr] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY');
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

async function ydbScanAll(table) {
  const items = [];
  let start;
  do {
    const payload = { TableName: table };
    if (start) payload.ExclusiveStartKey = start;
    const res = await ydbCall('DynamoDB_20120810.Scan', payload);
    for (const row of res.Items || []) items.push(fromDynamo({ M: row }));
    start = res.LastEvaluatedKey;
  } while (start);
  return items;
}

async function ydbDelete(table, id) {
  await ydbCall('DynamoDB_20120810.DeleteItem', {
    TableName: table,
    Key: { id: { S: String(id) } },
  });
}

async function main() {
  console.log('=== Cleanup Failed Test OCR Jobs (STAGING ONLY) ===');
  const jobs = await ydbScanAll('ai_ocr_jobs_v2');
  const targets = jobs.filter((j) => j && j.is_test === true && j.status === 'failed');

  if (targets.length === 0) {
    console.log('Cleared failed is_test OCR jobs: 0');
    return;
  }

  const targetIds = new Set(targets.map((j) => String(j.id)));
  const analyses = await ydbScanAll('ai_legal_analyses_v2').catch(() => []);
  let deletedAnalyses = 0;
  for (const an of analyses) {
    if (an?.id && an.ocrJobId && targetIds.has(String(an.ocrJobId))) {
      await ydbDelete('ai_legal_analyses_v2', an.id);
      deletedAnalyses++;
    }
  }

  for (const job of targets) {
    await ydbDelete('ai_ocr_jobs_v2', job.id);
    console.log(`  - Deleted ai_ocr_jobs_v2/${job.id} (lot=${job.lotCode || '—'})`);
  }

  console.log(`Cleared failed is_test OCR jobs: ${targets.length} (linked_analyses_deleted=${deletedAnalyses})`);
}

main().catch((err) => {
  console.error('[CleanupFailedTestOcr] Fatal error:', err);
  process.exit(1);
});
