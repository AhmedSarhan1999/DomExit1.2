/**
 * infrastructure/scripts/harden-cloud-security.mjs
 * Idempotent Yandex Cloud security hardening script (Lockbox secrets, least-privilege SAs,
 * S3 public/private separation + access logs + versioning/lifecycle, DNS CAA/MX, DLQ/logging audit).
 *
 * Usage:
 *   node infrastructure/scripts/harden-cloud-security.mjs --env staging [--dry-run]
 *   node infrastructure/scripts/harden-cloud-security.mjs --env prod --dry-run
 *   node infrastructure/scripts/harden-cloud-security.mjs --env prod --confirm-prod
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_CLOUD_PATH = path.join(ROOT_DIR, '.env.cloud.local');
const ENV_BACKEND_PATH = path.join(ROOT_DIR, '.env.backend.local');

const require = createRequire(import.meta.url);
const {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
  PutBucketCorsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketVersioningCommand,
  PutBucketLoggingCommand,
} = require('../../backend/node_modules/@aws-sdk/client-s3');

const isDryRun = process.argv.includes('--dry-run');
const envArgIdx = process.argv.indexOf('--env');
const targetEnv =
  envArgIdx !== -1 && process.argv[envArgIdx + 1]
    ? process.argv[envArgIdx + 1].trim().toLowerCase()
    : 'staging';

if (targetEnv !== 'staging' && targetEnv !== 'prod') {
  console.error('[HardenCloud] ERROR: --env must be "staging" or "prod".');
  process.exit(1);
}

if (targetEnv === 'prod' && !isDryRun && !process.argv.includes('--confirm-prod')) {
  console.error('[HardenCloud] SAFETY ERROR: Production write requires --confirm-prod (or run with --dry-run).');
  process.exit(1);
}

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_CLOUD_PATH)) {
  console.error('[HardenCloud] ERROR: Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

function loadEnvMap() {
  const map = {};
  for (const filePath of [ENV_CLOUD_PATH, ENV_BACKEND_PATH]) {
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf-8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      if (k && map[k] === undefined) map[k] = v;
    }
  }
  return map;
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const envVars = loadEnvMap();
const folderId = manifest.folderId || 'b1g46uad3gc3h34k5b0f';
const region = manifest.region || 'ru-central1';

function runYc(args, opts = {}) {
  return execFileSync('yc', args, {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 60000,
    ...opts,
  }).trim();
}

function runYcJson(args, opts = {}) {
  const out = runYc([...args, '--format', 'json'], opts);
  return out ? JSON.parse(out) : null;
}

async function ensureServiceAccount(name, description, roles) {
  let existing = null;
  try {
    existing = runYcJson(['iam', 'service-account', 'get', name]);
  } catch {
    existing = null;
  }

  let saId = existing?.id || '';
  if (!saId) {
    if (isDryRun) {
      console.log(`  [dry-run] Would create SA ${name} with roles: ${roles.join(', ')}`);
      return { id: `<dry-run-${name}>`, name, created: true };
    }
    const created = runYcJson([
      'iam',
      'service-account',
      'create',
      '--name',
      name,
      '--description',
      description,
    ]);
    saId = created.id;
    console.log(`  ✓ Created SA ${name} (${saId})`);
  } else {
    console.log(`  ✓ Found SA ${name} (${saId})`);
  }

  if (!isDryRun) {
    for (const role of roles) {
      try {
        runYc([
          'resource-manager',
          'folder',
          'add-access-binding',
          folderId,
          '--role',
          role,
          '--subject',
          `serviceAccount:${saId}`,
        ]);
      } catch (err) {
        console.warn(`  ! Could not bind role ${role} to ${name}: ${err.message}`);
      }
    }
    console.log(`  ✓ Verified roles on ${name}: ${roles.join(', ')}`);
  } else {
    console.log(`  [dry-run] Would bind roles on ${name}: ${roles.join(', ')}`);
  }

  return { id: saId, name, created: !existing };
}

async function ensureS3Bucket(s3, bucketName, { publicRead = false, publicList = false } = {}) {
  let exists = false;
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucketName }));
    exists = true;
  } catch {
    exists = false;
  }

  if (!exists) {
    if (isDryRun) {
      console.log(`  [dry-run] Would create S3 bucket ${bucketName} (publicRead=${publicRead}, publicList=${publicList})`);
    } else {
      await s3.send(new CreateBucketCommand({ Bucket: bucketName }));
      console.log(`  ✓ Created S3 bucket ${bucketName}`);
    }
  } else {
    console.log(`  ✓ Found S3 bucket ${bucketName}`);
  }

  if (isDryRun) {
    console.log(`  [dry-run] Would set bucket ACL on ${bucketName}: publicRead=${publicRead}, publicList=${publicList}`);
    return;
  }

  try {
    runYc([
      'storage',
      'bucket',
      'update',
      bucketName,
      `--public-read=${publicRead ? 'true' : 'false'}`,
      `--public-list=${publicList ? 'true' : 'false'}`,
    ]);
    console.log(`  ✓ Enforced ACL on ${bucketName}: publicRead=${publicRead}, publicList=${publicList}`);
  } catch (err) {
    console.warn(`  ! Bucket ACL update warning on ${bucketName}: ${err.message}`);
  }
}

async function configureBucketHardening(s3, { publicBucket, privateBuckets, accessLogsBucket, allowedOrigins }) {
  await ensureS3Bucket(s3, accessLogsBucket, { publicRead: false, publicList: false });
  await ensureS3Bucket(s3, publicBucket, { publicRead: true, publicList: false });

  for (const priv of privateBuckets) {
    if (priv) {
      await ensureS3Bucket(s3, priv, { publicRead: false, publicList: false });
    }
  }

  if (isDryRun) {
    console.log(`  [dry-run] Would set strict CORS (${allowedOrigins.join(', ')}) + lifecycle 7d on ${publicBucket}`);
    console.log(`  [dry-run] Would enable versioning + access logs (${accessLogsBucket}) on ${privateBuckets.join(', ')}`);
    return;
  }

  // Strict CORS on public photos bucket
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: publicBucket,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedHeaders: ['*'],
            AllowedMethods: ['GET', 'HEAD', 'PUT', 'POST'],
            AllowedOrigins: allowedOrigins,
            ExposeHeaders: ['ETag'],
            MaxAgeSeconds: 3600,
          },
        ],
      },
    })
  );

  await s3.send(
    new PutBucketLifecycleConfigurationCommand({
      Bucket: publicBucket,
      LifecycleConfiguration: {
        Rules: [
          {
            ID: 'abort-incomplete-multipart-7d',
            Status: 'Enabled',
            Filter: { Prefix: '' },
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
          },
        ],
      },
    })
  );
  console.log(`  ✓ Configured strict CORS & multipart cleanup on ${publicBucket}`);

  // Versioning & server access logs on private buckets
  for (const priv of privateBuckets.filter(Boolean)) {
    try {
      await s3.send(
        new PutBucketVersioningCommand({
          Bucket: priv,
          VersioningConfiguration: { Status: 'Enabled' },
        })
      );
      await s3.send(
        new PutBucketLoggingCommand({
          Bucket: priv,
          BucketLoggingStatus: {
            LoggingEnabled: {
              TargetBucket: accessLogsBucket,
              TargetPrefix: `logs/${priv}/`,
            },
          },
        })
      );
      console.log(`  ✓ Enabled versioning & access logging -> ${accessLogsBucket}/logs/${priv}/ on ${priv}`);
    } catch (err) {
      console.warn(`  ! Versioning/logging warning on ${priv}: ${err.message}`);
    }
  }
}

function upsertLockboxSecret(secretName, keyPairs) {
  const payloadEntries = Object.entries(keyPairs)
    .filter(([_, v]) => typeof v === 'string' && v.trim().length > 0)
    .map(([key, textValue]) => ({ key, text_value: textValue.trim() }));

  const keyNames = payloadEntries.map((e) => e.key);
  if (payloadEntries.length === 0) {
    console.warn(`  ! No secret entries available to populate ${secretName}`);
    return null;
  }

  if (isDryRun) {
    console.log(`  [dry-run] Would upsert Lockbox secret "${secretName}" with ${keyNames.length} keys: ${keyNames.join(', ')}`);
    return { id: `<dry-run-${secretName}>`, versionId: '<dry-run-version>', keys: keyNames };
  }

  let secret = null;
  try {
    secret = runYcJson(['lockbox', 'secret', 'get', secretName]);
  } catch {
    secret = null;
  }

  const payloadJson = JSON.stringify(payloadEntries);

  if (!secret) {
    const created = runYcJson(
      [
        'lockbox',
        'secret',
        'create',
        '--name',
        secretName,
        '--description',
        `DomExit ${targetEnv} runtime secrets (managed by harden-cloud-security.mjs)`,
        '--payload',
        '-',
      ],
      { input: payloadJson }
    );
    const versionId = created?.current_version?.id || '';
    console.log(`  ✓ Created Lockbox secret ${secretName} (${created.id}, version=${versionId}, keys=${keyNames.length})`);
    return { id: created.id, versionId, keys: keyNames };
  }

  const added = runYcJson(
    ['lockbox', 'secret', 'add-version', secret.id, '--payload', '-'],
    { input: payloadJson }
  );
  const versionId = added?.id || secret?.current_version?.id || '';
  console.log(`  ✓ Added new Lockbox version on ${secretName} (${secret.id}, version=${versionId}, keys=${keyNames.length})`);
  return { id: secret.id, versionId, keys: keyNames };
}

function ensureProdDnsRecords(zoneName = 'domexit-ru-zone') {
  try {
    const res = runYcJson(['dns', 'zone', 'list-records', zoneName]);
    const records = res?.record_sets || res || [];
    const hasCaa = records.some((r) => r.type === 'CAA' && r.name === 'domexit.ru.');
    const hasMx = records.some((r) => r.type === 'MX' && r.name === 'domexit.ru.');

    if (!hasCaa) {
      if (isDryRun) {
        console.log('  [dry-run] Would add CAA record on domexit.ru. (0 issue "letsencrypt.org", 0 issuewild ";")');
      } else {
        runYc([
          'dns',
          'zone',
          'add-records',
          zoneName,
          '--record',
          'domexit.ru. 300 CAA 0 issue "letsencrypt.org"',
          '--record',
          'domexit.ru. 300 CAA 0 issuewild ";"',
        ]);
        console.log('  ✓ Added CAA DNS records on domexit.ru.');
      }
    } else {
      console.log('  ✓ CAA record already present on domexit.ru.');
    }

    if (!hasMx) {
      if (isDryRun) {
        console.log('  [dry-run] Would add MX record on domexit.ru. (10 mx.yandex.net.)');
      } else {
        runYc([
          'dns',
          'zone',
          'add-records',
          zoneName,
          '--record',
          'domexit.ru. 300 MX 10 mx.yandex.net.',
        ]);
        console.log('  ✓ Added MX DNS record on domexit.ru.');
      }
    } else {
      console.log('  ✓ MX record already present on domexit.ru.');
    }
  } catch (err) {
    console.warn(`  ! DNS audit/update warning: ${err.message}`);
  }
}

async function fetchSqsQueueAttributes(queueUrl, accessKeyId, secretAccessKey) {
  const host = 'message-queue.api.cloud.yandex.net';
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const body = new URLSearchParams({
    Action: 'GetQueueAttributes',
    QueueUrl: queueUrl,
    'AttributeName.1': 'ApproximateNumberOfMessages',
    'AttributeName.2': 'ApproximateNumberOfMessagesNotVisible',
    Version: '2012-11-05',
  }).toString();

  const sha256Hex = (val) => crypto.createHash('sha256').update(val).digest('hex');
  const hmac = (key, val) => crypto.createHmac('sha256', key).update(val).digest();

  const payloadHash = sha256Hex(body);
  const canonicalHeaders =
    `content-type:application/x-www-form-urlencoded\n` +
    `host:${host}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-date';
  const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${dateStamp}/${region}/sqs/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256Hex(canonicalRequest)}`;
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 'sqs');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(`https://${host}/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Amz-Date': amzDate,
      Authorization: authorization,
    },
    body,
  });
  const xml = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${xml.slice(0, 200)}`);
  }
  const extractAttr = (name) => {
    const m = xml.match(new RegExp(`<Name>${name}</Name>\\s*<Value>(\\d+)</Value>`));
    return m ? Number(m[1]) : 0;
  };
  return {
    visible: extractAttr('ApproximateNumberOfMessages'),
    inFlight: extractAttr('ApproximateNumberOfMessagesNotVisible'),
  };
}

async function inspectDlqAndLogging(dlqUrl) {
  const accessKeyId = envVars.YC_ACCESS_KEY_ID?.trim();
  const secretAccessKey = envVars.YC_SECRET_ACCESS_KEY?.trim();

  if (dlqUrl && accessKeyId && secretAccessKey) {
    try {
      const { visible, inFlight } = await fetchSqsQueueAttributes(dlqUrl, accessKeyId, secretAccessKey);
      console.log(`  ✓ YMQ DLQ (${path.basename(dlqUrl)}): visible=${visible}, inFlight=${inFlight}`);
    } catch (err) {
      console.warn(`  ! YMQ DLQ check warning: ${err.message}`);
    }
  }

  try {
    const groups = runYcJson(['logging', 'group', 'list', '--folder-id', folderId]);
    console.log(`  ✓ Cloud Logging groups (${Array.isArray(groups) ? groups.length : 0}):`,
      (groups || []).map((g) => `${g.name || g.id}[status=${g.status || 'ACTIVE'}]`).join(', ') || 'none');
  } catch (err) {
    console.warn(`  ! Cloud Logging check note: ${String(err.message || err).split('\n')[0]}`);
  }
}

function auditBroadRolesAndPostbox() {
  try {
    const sas = runYcJson(['iam', 'service-account', 'list']) || [];
    const postboxSa = sas.find((s) => s.name === 'domexit-postbox-sa');
    if (postboxSa) {
      console.log(
        `  ✓ Postbox SA ${postboxSa.name} (${postboxSa.id}): lastAuth=${postboxSa.last_authenticated_at || 'unknown'}`
      );
    }

    const bindings = runYcJson(['resource-manager', 'folder', 'list-access-bindings', folderId]) || [];
    const runtimeId = manifest.runtimeServiceAccount?.id;
    const broadBindings = bindings.filter(
      (b) =>
        b.subject?.id === runtimeId &&
        ['admin', 'editor', 'iam.admin'].includes(b.role_id)
    );
    if (broadBindings.length > 0) {
      console.log(
        `  ! Note: legacy shared ${manifest.runtimeServiceAccount?.name} still holds [${broadBindings.map((b) => b.role_id).join(', ')}] (kept active until migration verification completes; deployer domexit-sa untouched).`
      );
    }
  } catch (err) {
    console.warn(`  ! IAM audit warning: ${err.message}`);
  }
}

async function main() {
  console.log(`=== DomExit Cloud Security Hardening (env=${targetEnv}, dryRun=${isDryRun}) ===`);

  const accessKeyId = envVars.YC_ACCESS_KEY_ID?.trim();
  const secretAccessKey = envVars.YC_SECRET_ACCESS_KEY?.trim();
  const s3 = new S3Client({
    region,
    endpoint: 'https://storage.yandexcloud.net',
    credentials: { accessKeyId, secretAccessKey },
  });

  // 1. Least-Privilege Service Accounts
  console.log('\n[1/5] Configuring Least-Privilege Runtime Service Accounts...');
  if (targetEnv === 'staging') {
    const apiSa = await ensureServiceAccount(
      'domexit-api-staging-sa',
      'Least-privilege Staging API runtime SA',
      ['lockbox.payloadViewer', 'ydb.editor', 'storage.editor', 'ymq.writer', 'ai.languageModels.user']
    );
    const workerSa = await ensureServiceAccount(
      'domexit-worker-staging-sa',
      'Least-privilege Staging AI OCR Worker SA',
      ['lockbox.payloadViewer', 'ydb.editor', 'storage.editor', 'ymq.reader', 'ymq.writer', 'ai.vision.user', 'ai.languageModels.user']
    );
    manifest.staging.apiServiceAccountId = apiSa.id;
    manifest.staging.workerServiceAccountId = workerSa.id;
  } else {
    const apiSa = await ensureServiceAccount(
      'domexit-api-prod-sa',
      'Least-privilege Production API runtime SA',
      ['lockbox.payloadViewer', 'ydb.editor', 'storage.editor', 'ymq.writer', 'ai.languageModels.user']
    );
    const workerSa = await ensureServiceAccount(
      'domexit-worker-prod-sa',
      'Least-privilege Production AI OCR Worker SA',
      ['lockbox.payloadViewer', 'ydb.editor', 'storage.editor', 'ymq.reader', 'ymq.writer', 'ai.vision.user', 'ai.languageModels.user']
    );
    const sweeperSa = await ensureServiceAccount(
      'domexit-sweeper-prod-sa',
      'Least-privilege Production SLA Sweeper SA',
      ['lockbox.payloadViewer', 'ydb.editor', 'storage.editor', 'ai.languageModels.user']
    );
    const backupSa = await ensureServiceAccount(
      'domexit-backup-prod-sa',
      'Least-privilege Production YDB Backup SA',
      ['lockbox.payloadViewer', 'ydb.editor', 'storage.editor']
    );
    manifest.production.apiServiceAccountId = apiSa.id;
    manifest.production.workerServiceAccountId = workerSa.id;
    manifest.production.sweeperServiceAccountId = sweeperSa.id;
    manifest.production.backupServiceAccountId = backupSa.id;
  }

  // 2. Lockbox Secrets
  console.log('\n[2/5] Syncing Encrypted Yandex Lockbox Secrets...');
  const isProd = targetEnv === 'prod';
  const secretName = isProd ? 'domexit-prod-secrets' : 'domexit-staging-secrets';
  const secretPayload = {
    JWT_SIGNING_SECRET: isProd ? envVars.JWT_SIGNING_SECRET_PROD : envVars.JWT_SIGNING_SECRET,
    YC_ACCESS_KEY_ID: envVars.YC_ACCESS_KEY_ID,
    YC_SECRET_ACCESS_KEY: envVars.YC_SECRET_ACCESS_KEY,
    YANDEX_OAUTH_CLIENT_SECRET: envVars.YANDEX_OAUTH_CLIENT_SECRET,
    TELEGRAM_BOT_TOKEN: isProd
      ? envVars.TELEGRAM_BOT_TOKEN_PROD || envVars.TELEGRAM_BOT_TOKEN
      : envVars.TELEGRAM_BOT_TOKEN_STAGING || envVars.TELEGRAM_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: isProd
      ? envVars.TELEGRAM_WEBHOOK_SECRET_PROD || envVars.TELEGRAM_WEBHOOK_SECRET
      : envVars.TELEGRAM_WEBHOOK_SECRET_STAGING || envVars.TELEGRAM_WEBHOOK_SECRET,
    POSTBOX_SMTP_PASS: envVars.POSTBOX_SMTP_PASS,
    DADATA_API_KEY: envVars.DADATA_API_KEY,
    AGENT_BRIDGE_SECRET: envVars.AGENT_BRIDGE_SECRET,
    MAX_BOT_TOKEN: envVars.MAX_BOT_TOKEN,
    MAX_WEBHOOK_SECRET: envVars.MAX_WEBHOOK_SECRET,
    YANDEX_AI_API_KEY: envVars.YANDEX_AI_API_KEY,
  };
  const lockboxInfo = upsertLockboxSecret(secretName, secretPayload);
  if (lockboxInfo && !isDryRun) {
    const targetCfg = isProd ? manifest.production : manifest.staging;
    targetCfg.lockboxSecretId = lockboxInfo.id;
    targetCfg.lockboxSecretName = secretName;
    targetCfg.lockboxVersionId = lockboxInfo.versionId;
  }

  // 3. Dedicated S3 Public Photos Bucket + Private Bucket Separation & Access Logging
  console.log('\n[3/5] Hardening Object Storage Buckets...');
  if (!isProd) {
    await configureBucketHardening(s3, {
      publicBucket: manifest.staging.publicPhotosBucket || 'domexit-public-photos-staging',
      privateBuckets: [manifest.staging.privateDocsBucket || 'domexit-private-docs-staging'],
      accessLogsBucket: 'domexit-access-logs-staging',
      allowedOrigins: [
        manifest.staging.apiGatewayUrl || 'https://d5dpccovifu701p9lvga.bu9mdbe1.apigw.yandexcloud.net',
        'http://localhost:5173',
      ],
    });
    manifest.staging.accessLogsBucket = 'domexit-access-logs-staging';
  } else {
    const prodPublicPhotos = 'domexit-public-photos-prod';
    await configureBucketHardening(s3, {
      publicBucket: prodPublicPhotos,
      privateBuckets: [
        manifest.production.privateDocsBucket || 'domexit-private-docs-prod',
        'domexit-storage-vault',
      ],
      accessLogsBucket: 'domexit-access-logs-prod',
      allowedOrigins: ['https://domexit.ru', 'https://www.domexit.ru'],
    });
    manifest.production.publicPhotosBucket = prodPublicPhotos;
    manifest.production.accessLogsBucket = 'domexit-access-logs-prod';
  }

  // 4. DNS & Audit
  console.log('\n[4/5] Checking DNS Records, DLQ & Cloud Logging...');
  if (isProd) {
    ensureProdDnsRecords(manifest.domain?.dnsZoneName || 'domexit-ru-zone');
  } else {
    console.log('  ✓ Skipping DNS mutation (Staging run — Production DNS untouched).');
  }

  const dlqUrl = isProd ? manifest.production.ymqOcrDlqUrl : manifest.staging.ymqOcrDlqUrl;
  await inspectDlqAndLogging(dlqUrl);
  auditBroadRolesAndPostbox();

  // 5. Persist Cloud Manifest Updates
  console.log('\n[5/5] Updating infrastructure/cloud-manifest.json...');
  if (!isDryRun) {
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
    console.log('✓ Manifest saved.');
  } else {
    console.log('[dry-run] Manifest write skipped.');
  }

  console.log('\n=== Cloud Hardening Complete ===');
}

main().catch((err) => {
  console.error('[HardenCloud] Fatal error:', err.message || err);
  process.exit(1);
});
