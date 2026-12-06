import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const ENV_FILE = path.join(ROOT_DIR, '.env.cloud.local');
const MANIFEST_FILE = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const SEED_DATA_FILE = path.join(__dirname, 'legal-revisions-seed-data.json');

const args = process.argv.slice(2);
let targetEnv = 'production';
let dryRun = false;
let force = false;
for (const arg of args) {
  if (arg.startsWith('--env=')) targetEnv = arg.split('=')[1].trim();
  if (arg === '--dry-run') dryRun = true;
  if (arg === '--force') force = true;
}

if (!fs.existsSync(ENV_FILE)) {
  console.error('[SeedLegalRevisions] Error: .env.cloud.local does not exist!');
  process.exit(1);
}
if (!fs.existsSync(SEED_DATA_FILE)) {
  console.error('[SeedLegalRevisions] Error: legal-revisions-seed-data.json is missing!');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf-8'));
const envContent = fs.readFileSync(ENV_FILE, 'utf-8');
const envVars = {};
for (const line of envContent.split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const [k, ...vParts] = trimmed.split('=');
  envVars[k] = vParts.join('=');
}

const envConfig = targetEnv === 'staging' ? manifest.staging : manifest.production;
const ydbEndpoint = envConfig?.ydbDocApiEndpoint;
const databaseId = envConfig?.ydbDatabaseId;
const accessKeyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretAccessKey = envVars.YC_SECRET_ACCESS_KEY?.trim();
const region = manifest.region || envVars.YC_REGION || 'ru-central1';

if (!ydbEndpoint || !accessKeyId || !secretAccessKey) {
  console.error('[SeedLegalRevisions] Missing critical credentials for target YDB!');
  process.exit(1);
}

const DEFAULT_COMPANY_PROFILE = {
  name: 'Общество с ограниченной ответственностью «ДОМЭКЗИТ»',
  shortName: 'ООО «ДОМЭКЗИТ»',
  ogrn: '1267800045120',
  inn: '7814892015',
  kpp: '781401001',
  legalAddress: '197342, Россия, г. Санкт-Петербург, Ланское шоссе, д. 14, корп. 1, лит. А, пом. 12-Н',
  moscowOffice: 'Москва, Пресненская наб., 12 (Башня Федерация)',
  bankDetails:
    'Северо-Западный банк ПАО Сбербанк г. Санкт-Петербург (БИК 044030653, р/с 40702810955000012345, к/с 30101810500000000653)',
  dpoName: 'Абдаллах Ахмед Мохамед',
  supportPhone: '+7 (999) 249-98-59',
  supportEmail: 'info@domexit.ru',
  privacyEmail: 'privacy@domexit.ru',
  partnersEmail: 'partners@domexit.ru',
  banksEmail: 'banks@domexit.ru',
  securityEmail: 'security@domexit.ru',
  telegramChannelUrl: 'https://t.me/domexit_official',
  telegramBotUrl: 'https://t.me/domexit_bot',
  vkUrl: 'https://vk.com/domexit',
  maxUrl: 'https://max.im/domexit',
  websiteUrl: 'https://domexit.ru',
  hostingInfo: 'Российская Федерация (Yandex Cloud, 152-ФЗ)',
};

function buildPlaceholderMap(profile = {}) {
  const p = profile || {};
  const str = (key, fallback) =>
    typeof p[key] === 'string' && p[key].trim() && !/\{\{/.test(p[key]) ? p[key].trim() : fallback;

  return {
    'company.name': str('fullLegalName', str('name', DEFAULT_COMPANY_PROFILE.name)),
    'company.short_name': str('shortName', DEFAULT_COMPANY_PROFILE.shortName),
    'company.ogrn': str('ogrn', DEFAULT_COMPANY_PROFILE.ogrn),
    'company.inn': str('inn', DEFAULT_COMPANY_PROFILE.inn),
    'company.kpp': str('kpp', DEFAULT_COMPANY_PROFILE.kpp),
    'company.address': str('legalAddress', DEFAULT_COMPANY_PROFILE.legalAddress),
    'company.legal_address': str('legalAddress', DEFAULT_COMPANY_PROFILE.legalAddress),
    'company.moscow_office': str('moscowOffice', DEFAULT_COMPANY_PROFILE.moscowOffice),
    'company.bank_details': str('bankDetails', DEFAULT_COMPANY_PROFILE.bankDetails),
    'company.dpo_name': str('dpoName', str('generalDirector', DEFAULT_COMPANY_PROFILE.dpoName)),
    'company.support_phone': str('supportPhone', DEFAULT_COMPANY_PROFILE.supportPhone),
    'company.phone': str('supportPhone', DEFAULT_COMPANY_PROFILE.supportPhone),
    'company.email': str('supportEmail', DEFAULT_COMPANY_PROFILE.supportEmail),
    'company.legal_email': str('legalEmail', str('supportEmail', DEFAULT_COMPANY_PROFILE.supportEmail)),
    'company.privacy_email': str('privacyEmail', DEFAULT_COMPANY_PROFILE.privacyEmail),
    'company.partners_email': str('partnersEmail', DEFAULT_COMPANY_PROFILE.partnersEmail),
    'company.banks_email': str('banksEmail', DEFAULT_COMPANY_PROFILE.banksEmail),
    'company.security_email': str('securityEmail', DEFAULT_COMPANY_PROFILE.securityEmail),
    'company.security_phone': str('securityPhone', str('supportPhone', DEFAULT_COMPANY_PROFILE.supportPhone)),
    'company.domain_url': str('websiteUrl', DEFAULT_COMPANY_PROFILE.websiteUrl),
    'company.hosting_info': str('hostingInfo', DEFAULT_COMPANY_PROFILE.hostingInfo),
    'company.telegram_channel': str('telegramChannelUrl', DEFAULT_COMPANY_PROFILE.telegramChannelUrl),
    'company.telegram_bot': str('telegramBotUrl', DEFAULT_COMPANY_PROFILE.telegramBotUrl),
    'company.vk': str('vkUrl', DEFAULT_COMPANY_PROFILE.vkUrl),
    'company.max': str('maxUrl', DEFAULT_COMPANY_PROFILE.maxUrl),
  };
}

function interpolateTemplate(text, tokenMap) {
  if (!text || typeof text !== 'string' || !text.includes('{{')) return text;
  return text.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (match, key) =>
    tokenMap[key] !== undefined ? tokenMap[key] : match
  );
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function getSigningKey(secret, dateStamp, reg, service) {
  const kDate = hmac('AWS4' + secret, dateStamp);
  const kRegion = hmac(kDate, reg);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

function toDynamo(val) {
  if (val === null) return { NULL: true };
  if (typeof val === 'string') return { S: val };
  if (typeof val === 'number') return { N: String(val) };
  if (typeof val === 'boolean') return { BOOL: val };
  if (Array.isArray(val)) return { L: val.map(toDynamo) };
  if (typeof val === 'object') {
    const m = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) m[k] = toDynamo(v);
    }
    return { M: m };
  }
  return { S: String(val) };
}

function fromDynamo(attr) {
  if (!attr || typeof attr !== 'object') return attr;
  if ('S' in attr) return attr.S;
  if ('N' in attr) return Number(attr.N);
  if ('BOOL' in attr) return Boolean(attr.BOOL);
  if ('NULL' in attr) return null;
  if ('L' in attr) return attr.L.map(fromDynamo);
  if ('M' in attr) {
    const obj = {};
    for (const [k, v] of Object.entries(attr.M)) {
      obj[k] = fromDynamo(v);
    }
    return obj;
  }
  return attr;
}

function parseItem(dynItem) {
  if (!dynItem) return null;
  const out = {};
  for (const [k, v] of Object.entries(dynItem)) {
    out[k] = fromDynamo(v);
  }
  return out;
}

async function callDocApi(target, bodyObj, retries = 3) {
  const url = new URL(ydbEndpoint);
  const canonicalHost = url.host;
  const canonicalPath = url.pathname;

  for (let attempt = 1; attempt <= retries; attempt++) {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.substring(0, 8);
    const body = JSON.stringify(bodyObj);
    const bodyHash = sha256Hex(body);

    const canonicalHeaders =
      [
        'content-type:application/x-amz-json-1.0',
        `host:${canonicalHost}`,
        `x-amz-date:${amzDate}`,
        `x-amz-target:${target}`,
      ].join('\n') + '\n';

    const signedHeaders = 'content-type;host;x-amz-date;x-amz-target';
    const canonicalRequest = ['POST', canonicalPath, '', canonicalHeaders, signedHeaders, bodyHash].join('\n');

    const credentialScope = `${dateStamp}/${region}/dynamodb/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
    const signingKey = getSigningKey(secretAccessKey, dateStamp, region, 'dynamodb');
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');
    const authHeader = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    try {
      const res = await fetch(ydbEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-amz-json-1.0',
          'X-Amz-Target': target,
          'X-Amz-Date': amzDate,
          Authorization: authHeader,
        },
        body,
      });

      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text };
      }
      if (!res.ok) {
        const err = new Error(data?.message || data?.Message || `HTTP ${res.status}`);
        err.code = data?.__type || data?.code || '';
        throw err;
      }
      return data;
    } catch (err) {
      if (attempt === retries) throw err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
}

async function ensureLegalRevisionsTable() {
  try {
    await callDocApi('DynamoDB_20120810.CreateTable', {
      TableName: 'legal_revisions',
      KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
      AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
    });
    console.log('[SeedLegalRevisions] Created table legal_revisions');
  } catch (err) {
    const msg = String(err?.message || '') + ' ' + String(err?.code || '');
    if (msg.includes('ResourceInUseException') || msg.includes('already exists')) {
      return;
    }
    throw err;
  }
}

async function scanAll(tableName) {
  const items = [];
  let exclusiveStartKey;
  do {
    const payload = { TableName: tableName, Limit: 100 };
    if (exclusiveStartKey) payload.ExclusiveStartKey = exclusiveStartKey;
    const res = await callDocApi('DynamoDB_20120810.Scan', payload);
    for (const raw of res?.Items || []) {
      items.push(parseItem(raw));
    }
    exclusiveStartKey = res?.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

async function main() {
  console.log(`=== Seed Legal Revisions [${targetEnv.toUpperCase()}] ===`);
  console.log('Database:', databaseId);
  console.log('Options :', { dryRun, force });

  const canonicalDocs = JSON.parse(fs.readFileSync(SEED_DATA_FILE, 'utf-8'));

  if (!dryRun) {
    await ensureLegalRevisionsTable();
  }

  let companyProfile = null;
  try {
    const profRes = await callDocApi('DynamoDB_20120810.GetItem', {
      TableName: 'company_profile',
      Key: { id: { S: 'default' } },
    });
    companyProfile = parseItem(profRes?.Item);
  } catch {
    companyProfile = null;
  }
  const tokenMap = buildPlaceholderMap(companyProfile);

  let existingDocs = [];
  try {
    existingDocs = await scanAll('legal_documents');
  } catch (err) {
    console.warn('[SeedLegalRevisions] Could not scan legal_documents, using canonical list:', err.message);
  }
  const docsBySlug = new Map();
  for (const d of existingDocs) {
    if (d?.slug) docsBySlug.set(String(d.slug).toLowerCase(), d);
  }

  let existingRevs = [];
  try {
    existingRevs = await scanAll('legal_revisions');
  } catch {
    existingRevs = [];
  }
  const existingRevIds = new Set(existingRevs.map((r) => String(r?.id || '')).filter(Boolean));

  let created = 0;
  let skipped = 0;

  for (const canon of canonicalDocs) {
    const dbDoc = docsBySlug.get(String(canon.slug).toLowerCase());
    const revId = dbDoc?.active_revision_id || canon.active_revision_id;
    const docId = dbDoc?.id || canon.id;
    const docSlug = dbDoc?.slug || canon.slug;
    const docTitle = dbDoc?.title || canon.title;
    const version = dbDoc?.active_version || canon.active_version || '1.0';

    if (!force && existingRevIds.has(revId)) {
      skipped++;
      continue;
    }

    const rawContent = canon.raw_content || `## 1. ОБЩИЕ ПОЛОЖЕНИЯ\n\n1.1. Документ ${docTitle}.`;
    const renderedSnapshot = interpolateTemplate(rawContent, tokenMap);
    const sha256Hash = sha256Hex(renderedSnapshot);

    const revisionRecord = {
      id: revId,
      document_id: docId,
      document_slug: docSlug,
      document_title: docTitle,
      version_number: version,
      status: 'published',
      change_note: 'Базовая утвержденная редакция платформы',
      is_material_change: false,
      raw_content: rawContent,
      rendered_snapshot: renderedSnapshot,
      company_variables_snapshot: companyProfile || DEFAULT_COMPANY_PROFILE,
      sha256_hash: sha256Hash,
      effective_from: '2026-03-01T00:00:00.000Z',
      effective_to: null,
      created_by: 'Генеральный директор',
      created_at: '2026-03-01T00:00:00.000Z',
    };

    if (dryRun) {
      console.log(`[DRY-RUN] Would seed revision ${revId} (${docSlug} v${version})`);
    } else {
      const dynamoItem = {};
      for (const [k, v] of Object.entries(revisionRecord)) {
        if (v !== undefined) dynamoItem[k] = toDynamo(v);
      }
      await callDocApi('DynamoDB_20120810.PutItem', {
        TableName: 'legal_revisions',
        Item: dynamoItem,
      });
      console.log(`[SeedLegalRevisions] Seeded ${revId} (${docSlug} v${version})`);
    }
    created++;
  }

  console.log(`=== Completed: ${created} seeded, ${skipped} skipped (total canonical: ${canonicalDocs.length}) ===`);
}

main().catch((err) => {
  console.error('[SeedLegalRevisions] Fatal error:', err);
  process.exit(1);
});
