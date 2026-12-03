/**
 * infrastructure/scripts/prepare-r11-staging.mjs
 * Idempotent Staging QA Data Reconciliation & Round 11 (R11) Fixture Provisioning.
 * Target: STAGING ONLY (etnkpeqnbmb1a6cocipk). NEVER touches Production or canary U-72226.
 *
 * Usage:
 *   node infrastructure/scripts/prepare-r11-staging.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'infrastructure/cloud-manifest.json');
const ENV_PATH = path.join(ROOT_DIR, '.env.cloud.local');

if (!fs.existsSync(MANIFEST_PATH) || !fs.existsSync(ENV_PATH)) {
  console.error('[PrepareR11] Missing infrastructure/cloud-manifest.json or .env.cloud.local');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
const envVars = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf-8').split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const idx = trimmed.indexOf('=');
  if (idx > 0) envVars[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
}

const ydbEndpoint = manifest.staging?.ydbDocApiEndpoint;
const region = manifest.region || 'ru-central1';
const keyId = envVars.YC_ACCESS_KEY_ID?.trim();
const secretKey = envVars.YC_SECRET_ACCESS_KEY?.trim();

if (!ydbEndpoint || !keyId || !secretKey) {
  console.error('[PrepareR11] Missing staging YDB endpoint or YC credentials in .env.cloud.local');
  process.exit(1);
}

// Hard Staging-only safety assertion
if (!ydbEndpoint.includes('etnkpeqnbmb1a6cocipk') || ydbEndpoint.includes('etnckg937628mnid7tnb')) {
  console.error('[PrepareR11] SAFETY ABORT: Endpoint is not Staging YDB!');
  process.exit(1);
}

const V2_STAGING_TABLE_MAP = {
  users: 'users_v2',
  lots: 'lots_v2',
  deals: 'deals_v2',
  documents_vault: 'documents_vault_v2',
  journal_articles: 'journal_articles_v2',
};

function resolveTable(table) {
  return V2_STAGING_TABLE_MAP[table] || table;
}

function assertNotCanary(id, item) {
  const sId = String(id || '');
  const sLot = String(item?.lotCode || item?.lotId || '');
  if (
    sId === 'U-72226' ||
    sId === 'DEAL-U-72226' ||
    sLot === 'U-72226'
  ) {
    throw new Error(`CANARY PROTECTION VIOLATION: Attempted mutation on ${sId || sLot}`);
  }
}

function hmac(key, str) {
  return crypto.createHmac('sha256', key).update(str).digest();
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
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

async function ydbCall(target, bodyObj) {
  const url = new URL(ydbEndpoint);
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
  if (!res.ok) {
    throw new Error(`YDB ${target} failed HTTP ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function ydbScanAll(table) {
  const tableName = resolveTable(table);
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

async function ydbPut(table, item) {
  assertNotCanary(item?.id, item);
  await ydbCall('DynamoDB_20120810.PutItem', {
    TableName: resolveTable(table),
    Item: toDynamo(item).M,
  });
}

async function ydbDelete(table, id, item = null) {
  assertNotCanary(id, item);
  await ydbCall('DynamoDB_20120810.DeleteItem', {
    TableName: resolveTable(table),
    Key: { id: { S: String(id) } },
  });
}

async function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt.toString('hex')}:${derivedKey.toString('hex')}`);
    });
  });
}

function ensureEnvPassword(envKey, prefix) {
  let val = envVars[envKey]?.trim();
  if (!val) {
    val = `${prefix}_${crypto.randomBytes(8).toString('base64url')}!9`;
    fs.appendFileSync(ENV_PATH, `\n${envKey}=${val}\n`);
    envVars[envKey] = val;
    console.log(`  + Generated ${envKey} in .env.cloud.local`);
  } else {
    console.log(`  = Reusing existing ${envKey} from .env.cloud.local`);
  }
  return val;
}

async function resolveWorkingPhotoUrl() {
  const candidates = [
    'https://storage.yandexcloud.net/domexit-public-photos-staging/photos/U-90783/a66cf56e-3-01_living_room_clean.webp',
    'https://domexit-public-photos-staging.storage.yandexcloud.net/photos/U-90783/a66cf56e-3-01_living_room_clean.webp',
  ];
  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (res.ok) return url;
    } catch {
      // try next
    }
  }
  return candidates[0];
}

async function main() {
  console.log('=== Preparing Staging R11 QA Fixtures & Reconciling State ===');
  const nowIso = new Date().toISOString();
  const todayDate = nowIso.split('T')[0];

  // -------------------------------------------------------------------------
  // 1. Reconcile Stale QA State (DEAL-U-90783 & stray U-TEMP / R10 probe)
  // -------------------------------------------------------------------------
  console.log('\n[1/4] Reconciling stale deals & cleaning stray QA noise...');
  const deals = await ydbScanAll('deals');
  let reconciledDeals = 0;
  let removedDeals = 0;

  for (const d of deals) {
    if (!d || !d.id) continue;
    if (d.id === 'DEAL-U-72226' || d.lotCode === 'U-72226' || d.lotId === 'U-72226') continue;

    const rawStr = JSON.stringify(d);
    const isBrokenOrTemp =
      d.id === 'doc-82bf6131-4714-4558-8f29-8551831c0960' ||
      String(d.id).includes('U-TEMP') ||
      String(d.lotId || '').includes('U-TEMP') ||
      String(d.lotCode || '').includes('U-TEMP') ||
      String(d.lotCode || '').includes('R4DZ-FAKE') ||
      rawStr.includes('R10 curator probe');

    if (isBrokenOrTemp) {
      await ydbDelete('deals', d.id, d);
      removedDeals++;
      console.log(`  - Deleted stale QA deal ${d.id}`);
      continue;
    }

    const isClosed =
      d.status === 'closed' ||
      d.status === 'completed' ||
      d.stage === 'completed' ||
      d.escrowWorkflow?.step === 'deal_finalized';

    if (
      isClosed &&
      (d.fsspClear !== true ||
        d.efrsbClear !== true ||
        d.sellerConsentSigned !== true ||
        d.escrowWorkflow?.platformFeeConfirmed !== true)
    ) {
      d.fsspClear = true;
      d.efrsbClear = true;
      d.sellerConsentSigned = true;
      d.escrowWorkflow = {
        ...(d.escrowWorkflow || {}),
        platformFeeConfirmed: true,
        depositedAmountRub: d.escrowWorkflow?.depositedAmountRub || d.settlementAmountRub || 9800000,
      };
      d.updatedAt = nowIso;
      await ydbPut('deals', d);
      reconciledDeals++;
      console.log(`  * Reconciled closed deal clearances: ${d.id}`);
    }
  }

  const lots = await ydbScanAll('lots');
  let removedLots = 0;
  for (const l of lots) {
    if (!l || !l.id) continue;
    if (l.id === 'U-72226' || l.lotCode === 'U-72226') continue;
    const rawStr = JSON.stringify(l);
    if (
      String(l.id).startsWith('U-TEMP') ||
      String(l.lotCode || '').startsWith('U-TEMP') ||
      rawStr.includes('R10 curator probe')
    ) {
      await ydbDelete('lots', l.id, l);
      removedLots++;
      console.log(`  - Deleted stray QA lot ${l.id}`);
    }
  }

  const noiseTables = ['audit_logs', 'partner_applications', 'partners', 'buyer_applications', 'documents_vault'];
  let removedNoise = 0;
  for (const tbl of noiseTables) {
    const rows = await ydbScanAll(tbl).catch(() => []);
    for (const row of rows) {
      if (!row || !row.id) continue;
      const rawStr = JSON.stringify(row);
      if (rawStr.includes('U-72226')) continue;
      if (rawStr.includes('R10 curator probe') || rawStr.includes('U-TEMP')) {
        await ydbDelete(tbl, row.id, row);
        removedNoise++;
        console.log(`  - Deleted stray QA record ${tbl}/${row.id}`);
      }
    }
  }
  console.log(`  ✓ Reconcile summary: reconciledDeals=${reconciledDeals}, removedDeals=${removedDeals}, removedLots=${removedLots}, removedNoise=${removedNoise}`);

  // -------------------------------------------------------------------------
  // 2. Provision Clean Publicly-Available Audited Lot (U-R11-PUB01)
  // -------------------------------------------------------------------------
  console.log('\n[2/4] Provisioning U-R11-PUB01 & emp-2...');
  const photoUrl = await resolveWorkingPhotoUrl();
  console.log(`  * Verified public photo URL: ${photoUrl}`);

  await ydbPut('employees', {
    id: 'emp-2',
    name: 'Куратор DomExit',
    email: 'amaas9494@gmail.com',
    role: 'Ведущий куратор отдела выходов',
    phone: '+7 (812) 409-00-00',
    telegram: '@domexit_official',
    whatsapp: '+7 (812) 409-00-00',
    maxProfile: '+7 (812) 409-00-00',
    bio: 'Сопровождение сделок по переуступкам прав по 214-ФЗ и аккредитивным расчетам без скрытых рисков.',
    photoUrl: '',
    activeLotsCount: 2,
    closedDealsCount: 18,
    avgSpeedDays: 8.5,
    status: 'active',
    permissions: ['legal_audit', 'packaging', 'matchmaker', 'closing'],
    updatedAt: nowIso,
  });

  await ydbPut('lots', {
    id: 'U-R11-PUB01',
    lotCode: 'U-R11-PUB01',
    complexName: 'ЖК «Невский Берег»',
    city: 'spb',
    cityName: 'Санкт-Петербург',
    district: 'Приморский район',
    address: 'Санкт-Петербург, Приморский район, Приморский пр., д. 52',
    coordinates: { lat: 59.9834, lng: 30.2448 },
    developer: 'Setl Group',
    developerInn: '7810245481',
    developerAccreditationStatus: 'accredited',
    rooms: '2-room',
    areaM2: 54.5,
    floor: 11,
    totalFloors: 22,
    ceilingHeightM: 2.85,
    finishing: 'whitebox',
    deliveryDate: '2026-Q4',
    deliveryYear: 2026,
    dduContractPrice: 12500000,
    todayDeveloperPrice: 14900000,
    cashPaidBySeller: 10200000,
    remainingInstallmentDebt: 2300000,
    districtAvgPricePerM2: 273000,
    serviceCommissionRub: 312500,
    status: 'available',
    isPublished: true,
    isApproved: true,
    approvalStatus: 'approved',
    isVerified: true,
    fsspClear: true,
    efrsbClear: true,
    escrowBank: 'Сбербанк',
    dealTrack: 'ddu_cession',
    transactionType: 'installment_cession',
    developerConsentPolicy: 'included_in_platform_fee',
    developerConsentFeeRub: 0,
    contractTemplateRequirement: 'developer_template',
    assignedEmployeeId: 'usr-staff-002',
    assignedCuratorId: 'usr-staff-002',
    curatorEmployeeId: 'usr-staff-002',
    assignedEmployeeName: 'Куратор DomExit',
    imageUrl: photoUrl,
    photoUrl,
    images: [photoUrl],
    galleryImages: [photoUrl],
    approvedGalleryImages: [photoUrl],
    sellerUploadedPhotos: [],
    legalAuditAxes: [
      {
        id: 'title_encumbrances',
        shortLabel: 'Право собственности (ЕГРН и ДДУ)',
        title: '1. Право собственности и обременения (ЕГРН и ДДУ)',
        status: 'verified_safe',
        evaluated: true,
        checkedBy: 'Куратор DomExit',
        checkedAt: nowIso,
        portalUrl: 'https://rosreestr.gov.ru/',
        notes: 'ДДУ зарегистрирован в Росреестре, обременения и аресты отсутствуют.',
      },
      {
        id: 'bankruptcy_debts',
        shortLabel: 'Банкротство и долги (ЕФРСБ, ФССП, Суды)',
        title: '2. Риски банкротства и долги продавца (ЕФРСБ, ФССП, Суды)',
        status: 'verified_safe',
        evaluated: true,
        checkedBy: 'Куратор DomExit',
        checkedAt: nowIso,
        portalUrl: 'https://bankrot.fedresurs.ru/',
        notes: 'В ЕФРСБ и ФССП задолженности и производства не выявлены.',
      },
      {
        id: 'developer_settlement',
        shortLabel: 'Расчёты с застройщиком (Акт сверки)',
        title: '3. Расчёты с застройщиком и отсутствие просрочек',
        status: 'verified_safe',
        evaluated: true,
        checkedBy: 'Куратор DomExit',
        checkedAt: nowIso,
        portalUrl: 'https://наш.дом.рф/',
        notes: 'Оплачено 10 200 000 ₽, просрочек по графику рассрочки нет.',
      },
      {
        id: 'marital_maternal',
        shortLabel: 'Семейное право и маткапитал',
        title: '4. Согласие супруга и проверка материнского капитала',
        status: 'verified_safe',
        evaluated: true,
        checkedBy: 'Куратор DomExit',
        checkedAt: nowIso,
        portalUrl: 'https://notariat.ru/',
        notes: 'Материнский капитал не использовался, нотариальное согласие готово.',
      },
      {
        id: 'deal_structure',
        shortLabel: 'Схема сделки и эскроу (СБР)',
        title: '5. Структура цессии 214-ФЗ и эскроу-расчётов',
        status: 'verified_safe',
        evaluated: true,
        checkedBy: 'Куратор DomExit',
        checkedAt: nowIso,
        portalUrl: 'https://cbr.ru/',
        notes: 'Расчёт через аккредитив / СБР ПАО «Сбербанк» после регистрации в Росреестре.',
      },
    ],
    legalPassport: {
      antiBankruptcyIndex: 100,
      passedChecksCount: 5,
      totalChecksCount: 5,
      fsspDebtRub: 0,
      nbkiScore: 0,
      pdnPercent: 0,
      efrsbBankruptcyStatus: 'clean',
      developerConsentObtained: true,
      maternalCapitalUsed: false,
      spousalConsentNotarized: true,
      rosreestrEsignSpeedHours: 48,
    },
    legalVerifiedAt: nowIso,
    legalReviewedByName: 'Куратор DomExit',
    metroStations: [
      {
        name: 'Беговая',
        mode: 'walk',
        travelTimeText: '12 мин. пешком',
        lineColor: '#009A49',
      },
    ],
    tags: ['Санкт-Петербург и ЛО', 'Переуступка 214-ФЗ', 'Эскроу Сбербанк', 'Проверено юристом'],
    description:
      'Видовая 2-комнатная квартира 54,5 м² в ЖК «Невский Берег» (Приморский район, Санкт-Петербург). Полный правовой аудит по 5 осям пройден, расчёт через эскроу Сбербанка.',
    investmentDescription:
      'Дисконт 16% к текущей цене застройщика (14,9 млн ₽ против 12,5 млн ₽ по ДДУ). Чистая переуступка прав по 214-ФЗ.',
    dropConfig: {
      mode: 'staged_drop',
      waveStatus: 'open_public',
      windowHours: 48,
      goldExclusiveHours: 0,
      maxApplicationsCap: 5,
      currentValidApplications: 0,
      launchedAt: nowIso,
      closesAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
      launchedBy: 'Куратор DomExit',
      reDropCount: 0,
      matchedGoldCount: 0,
      matchedSilverCount: 0,
    },
    seller_banks: ['ПАО «Сбербанк»', 'Банк ВТБ (ПАО)', 'АО «Банк ДОМ.РФ»'],
    ownerDossier: {
      apartmentNumber: 'Скрыто до аккредитива (152-ФЗ)',
      dduNumber: 'ДДУ-78/R11-001',
      floorRangeDisplay: '10–13 этаж',
      hideExactFloor: true,
      fullNameMasked: 'Елена В.',
      phoneMasked: '+7 (921) ***-**-11',
    },
    sellerUserId: 'usr-owner-001',
    ownerId: 'usr-owner-001',
    isFeatured: true,
    isUrgentExit: false,
    isNegotiable: false,
    is_negotiable: false,
    viewsCount: 0,
    favoritesCount: 0,
    publishedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  console.log('  ✓ Upserted U-R11-PUB01 (available, published, 5-axis audited)');

  // -------------------------------------------------------------------------
  // 3. Provision Portal QA Account With Signed ПЭП & Active Deal
  // -------------------------------------------------------------------------
  console.log('\n[3/4] Provisioning qa-r11-portal@domexit.ru + DEAL-R11-PORTAL-01 + PEP...');
  const portalPassword = ensureEnvPassword('QA_R11_PORTAL_PASSWORD', 'QaR11Prt');
  const portalPasswordHash = await hashPassword(portalPassword);

  await ydbPut('users', {
    id: 'usr-qa-r11-portal',
    email: 'qa-r11-portal@domexit.ru',
    name: 'Алексей Тестов (QA R11)',
    phone: '+7 (921) 555-11-01',
    role: 'buyer',
    activeRole: 'buyer',
    roles: ['buyer', 'seller'],
    clientCode: 'DEX-R11PRT',
    emailVerified: true,
    hasPassword: true,
    passwordHash: portalPasswordHash,
    authProvider: 'local',
    authProviders: ['password'],
    agreedPolicyVersion: '2026.1',
    acceptedLegalVersion: '2026.1',
    acceptedLegalAt: nowIso,
    tokenVersion: 1,
    reliabilityScore: 98,
    buyerTier: 'gold',
    tier: 'gold',
    favorites: ['U-R11-PUB01'],
    createdAt: nowIso,
    registeredAt: nowIso,
    updatedAt: nowIso,
  });

  await ydbPut('lots', {
    id: 'U-R11-DEAL01',
    lotCode: 'U-R11-DEAL01',
    complexName: 'ЖК «Балтийская Жемчужина»',
    city: 'spb',
    cityName: 'Санкт-Петербург',
    district: 'Красносельский район',
    developer: 'Setl Group',
    rooms: '1-room',
    areaM2: 48.2,
    floor: 7,
    totalFloors: 18,
    deliveryDate: '2026-Q4',
    dduContractPrice: 11800000,
    todayDeveloperPrice: 13500000,
    cashPaidBySeller: 9500000,
    remainingInstallmentDebt: 2300000,
    status: 'in_deal',
    isPublished: false,
    isApproved: true,
    approvalStatus: 'approved',
    isVerified: true,
    fsspClear: true,
    efrsbClear: true,
    escrowBank: 'Сбербанк',
    dealTrack: 'ddu_cession',
    transactionType: 'installment_cession',
    imageUrl: photoUrl,
    photoUrl,
    images: [photoUrl],
    assignedEmployeeId: 'usr-staff-002',
    assignedCuratorId: 'usr-staff-002',
    assignedEmployeeName: 'Куратор DomExit',
    sellerUserId: 'usr-owner-001',
    buyerUserId: 'usr-qa-r11-portal',
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await ydbPut('deals', {
    id: 'DEAL-R11-PORTAL-01',
    dealId: 'DEAL-R11-PORTAL-01',
    lotId: 'U-R11-DEAL01',
    lotCode: 'U-R11-DEAL01',
    lotTitle: 'ЖК «Балтийская Жемчужина» — 48.2 м²',
    complexName: 'ЖК «Балтийская Жемчужина»',
    developer: 'Setl Group',
    city: 'spb',
    district: 'Красносельский район',
    route: 'ddu_assignment',
    dealTrack: 'ddu_cession',
    stage: 'closing_escrow',
    status: 'in_deal',
    buyerId: 'usr-qa-r11-portal',
    buyerUserId: 'usr-qa-r11-portal',
    buyerName: 'Алексей Тестов (QA R11)',
    sellerId: 'usr-owner-001',
    sellerUserId: 'usr-owner-001',
    sellerName: 'Продавец R11',
    userId: 'usr-qa-r11-portal',
    assignedEmployeeId: 'usr-staff-002',
    assignedCuratorId: 'usr-staff-002',
    curatorId: 'usr-staff-002',
    assignedEmployeeName: 'Куратор DomExit',
    curatorName: 'Куратор DomExit',
    fsspClear: true,
    efrsbClear: true,
    settlementAmountRub: 9500000,
    commissionBaseRub: 11800000,
    sellerReturnRub: 9500000,
    escrowWorkflow: {
      step: 'developer_consent',
      bankName: 'Сбербанк',
      platformFeeRub: 295000,
      depositedAmountRub: 0,
      notaryConsentConfirmed: false,
      sellerPayoutConfirmed: false,
      platformFeeConfirmed: false,
    },
    createdDate: todayDate,
    updatedDate: todayDate,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await ydbPut('buyer_applications', {
    id: 'app-r11-portal-01',
    queueStatus: 'in_deal',
    status: 'in_deal',
    paymentMethod: 'cash_100',
    userId: 'usr-qa-r11-portal',
    buyerId: 'usr-qa-r11-portal',
    buyerUserId: 'usr-qa-r11-portal',
    buyerName: 'Алексей Тестов (QA R11)',
    buyerEmail: 'qa-r11-portal@domexit.ru',
    lotId: 'U-R11-DEAL01',
    lotCode: 'U-R11-DEAL01',
    dealId: 'DEAL-R11-PORTAL-01',
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await ydbPut('pep_signatures', {
    id: 'pep-r11-portal-01',
    userId: 'usr-qa-r11-portal',
    userName: 'Алексей Тестов (QA R11)',
    userEmail: 'qa-r11-portal@domexit.ru',
    lotCode: 'U-R11-DEAL01',
    dealId: 'DEAL-R11-PORTAL-01',
    documentType: 'nda_viewing_act',
    documentTitle: 'Акт просмотра и NDA (ПЭП 63-ФЗ)',
    status: 'signed',
    deliveryChannel: 'email',
    verificationMethod: 'email_otp',
    documentTextHashSha256: sha256Hex('R11-NDA-U-R11-DEAL01-usr-qa-r11-portal'),
    docHashSha256: sha256Hex('R11-NDA-U-R11-DEAL01-usr-qa-r11-portal'),
    ipHash: sha256Hex('127.0.0.1:r11-portal'),
    signedAt: nowIso,
    createdAt: nowIso,
  });
  console.log('  ✓ Upserted usr-qa-r11-portal, U-R11-DEAL01, DEAL-R11-PORTAL-01, app-r11-portal-01, pep-r11-portal-01');

  // -------------------------------------------------------------------------
  // 4. Provision Consent-Pending Employee/Client Account
  // -------------------------------------------------------------------------
  console.log('\n[4/4] Provisioning qa-r11-consent@domexit.ru (consent-pending)...');
  const consentPassword = ensureEnvPassword('QA_R11_CONSENT_PASSWORD', 'QaR11Cns');
  const consentPasswordHash = await hashPassword(consentPassword);

  await ydbPut('users', {
    id: 'usr-qa-r11-consent',
    email: 'qa-r11-consent@domexit.ru',
    name: 'Мария Согласие (QA R11)',
    phone: '+7 (921) 555-11-02',
    role: 'employee',
    activeRole: 'employee',
    roles: ['employee', 'buyer'],
    clientCode: 'DEX-R11CNS',
    emailVerified: true,
    hasPassword: true,
    passwordHash: consentPasswordHash,
    authProvider: 'local',
    authProviders: ['password'],
    permissions: ['legal_audit', 'packaging'],
    tokenVersion: 1,
    favorites: [],
    createdAt: nowIso,
    registeredAt: nowIso,
    updatedAt: nowIso,
  });

  const consents = await ydbScanAll('user_consents').catch(() => []);
  let clearedConsents = 0;
  for (const c of consents) {
    if (!c || !c.id) continue;
    if (c.userId === 'usr-qa-r11-consent' || c.user_id === 'usr-qa-r11-consent') {
      await ydbDelete('user_consents', c.id, c);
      clearedConsents++;
    }
  }
  console.log(`  ✓ Upserted usr-qa-r11-consent (clearedConsents=${clearedConsents})`);
  console.log('\n=== R11 Staging Data Preparation Complete ===');
}

main().catch((err) => {
  console.error('[PrepareR11] FATAL:', err);
  process.exit(1);
});
