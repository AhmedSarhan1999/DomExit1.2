/**
 * infrastructure/scripts/clear-staging-incidents.mjs
 * Marks all open QA security_incidents as closed and strips stale draft photo duplicates from U-590614 on Staging YDB.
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
  console.error('[ClearStagingIncidents] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const prodEndpoint = manifest.production?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';

if (!ydbEndpoint) {
  console.error('[ClearStagingIncidents] Missing manifest.staging.ydbDocApiEndpoint');
  process.exit(1);
}
if (prodEndpoint && ydbEndpoint === prodEndpoint) {
  console.error('[ClearStagingIncidents] SAFETY ABORT: Staging YDB endpoint matches Production endpoint!');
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
  console.error('[ClearStagingIncidents] Missing YC_ACCESS_KEY_ID or YC_SECRET_ACCESS_KEY');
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

async function scanAllItems(tableName) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const res = await ydbCall('DynamoDB_20120810.Scan', {
      TableName: tableName,
      Limit: 500,
      ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
    });
    items.push(...(res.Items || []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function closeIncidentsInTable(tableName) {
  let items;
  try {
    items = await scanAllItems(tableName);
  } catch (err) {
    if (/ResourceNotFoundException|non-existent table|Cannot do operations/i.test(String(err?.message || err))) {
      console.log(`- ${tableName}: table not present (skipped)`);
      return;
    }
    throw err;
  }

  const nowIso = new Date().toISOString();
  let closedCount = 0;
  for (const item of items) {
    const id = item.id?.S;
    if (!id) continue;
    const status = item.status?.S || 'open';
    if (status === 'closed') continue;

    await ydbCall('DynamoDB_20120810.UpdateItem', {
      TableName: tableName,
      Key: { id: { S: id } },
      UpdateExpression: 'SET #st = :closed, closedAt = :now, closedReason = :reason',
      ExpressionAttributeNames: { '#st': 'status' },
      ExpressionAttributeValues: {
        ':closed': { S: 'closed' },
        ':now': { S: nowIso },
        ':reason': { S: 'QA staging pre-prod cleanup (C2)' },
      },
    });
    closedCount += 1;
  }

  const verifiedItems = await scanAllItems(tableName);
  const remainingOpen = verifiedItems.filter((it) => (it.status?.S || 'open') !== 'closed').length;
  console.log(`✓ ${tableName}: scanned=${items.length}, closed=${closedCount}, remainingOpen=${remainingOpen}`);
  if (remainingOpen > 0) {
    throw new Error(`${tableName} still has ${remainingOpen} open incidents`);
  }
}

async function repairLotU590614Photos() {
  for (const tableName of ['lots_v2', 'lots']) {
    let res;
    try {
      res = await ydbCall('DynamoDB_20120810.GetItem', {
        TableName: tableName,
        Key: { id: { S: 'U-590614' } },
      });
    } catch {
      continue;
    }
    const item = res?.Item;
    if (!item) continue;

    const filterAttrList = (attr) => {
      if (!attr?.L) return null;
      const urls = attr.L.map((x) => x?.S).filter(Boolean);
      const canonical = urls.filter((u) => !/\/(?:photos\/)?drafts\//i.test(u));
      if (canonical.length === 0 || canonical.length === urls.length) return null;
      return { L: canonical.map((u) => ({ S: u })) };
    };

    const updates = {};
    for (const field of [
      'images',
      'photos',
      'photoUrls',
      'approvedGalleryImages',
      'galleryImages',
      'curatorApprovedImages',
      'sellerUploadedPhotos',
      'sellerSubmittedImages',
    ]) {
      const cleaned = filterAttrList(item[field]);
      if (cleaned) updates[field] = cleaned;
    }

    if (Object.keys(updates).length === 0) {
      console.log(`✓ ${tableName}/U-590614: photo arrays already clean`);
      continue;
    }

    const exprParts = [];
    const exprNames = {};
    const exprValues = {};
    let idx = 0;
    for (const [k, v] of Object.entries(updates)) {
      const nk = `#f${idx}`;
      const vk = `:v${idx}`;
      exprParts.push(`${nk} = ${vk}`);
      exprNames[nk] = k;
      exprValues[vk] = v;
      idx += 1;
    }

    await ydbCall('DynamoDB_20120810.UpdateItem', {
      TableName: tableName,
      Key: { id: { S: 'U-590614' } },
      UpdateExpression: `SET ${exprParts.join(', ')}`,
      ExpressionAttributeNames: exprNames,
      ExpressionAttributeValues: exprValues,
    });
    console.log(`✓ ${tableName}/U-590614: stripped stale draft duplicate URLs from ${Object.keys(updates).join(', ')}`);
  }
}

async function main() {
  console.log(`[ClearStagingIncidents] Target Staging YDB: ${ydbEndpoint}`);
  await closeIncidentsInTable('security_incidents');
  await closeIncidentsInTable('security_incidents_v2');
  await repairLotU590614Photos();
}

main().catch((err) => {
  console.error('[ClearStagingIncidents] Fatal error:', err);
  process.exit(1);
});
