import crypto from 'node:crypto';
import { YcHttpEvent, UserProfile } from '../types.js';
import { getConfig } from './config.js';
import { putS3JsonObject } from './s3Client.js';
import { normalizeHeaders } from './http.js';
import { appCache } from './cache.js';
import { logger } from './logger.js';
import { hasEmployeeModuleAccess } from './rbac.js';

/**
 * Collections where POST MUST ignore any client-supplied ID and generate a unique server-side ID (BUG-500).
 */
export const CLIENT_ID_IGNORED_COLLECTIONS = new Set<string>([
  'lots',
  'seller_requests',
  'buyer_applications',
  'partner_applications',
  'tier_verification_requests',
  'user_consents',
]);

/**
 * Operational collections where PUT/PATCH MUST require an existing record (no blind upsert -> 404).
 * Singleton settings collections (e.g. market_settings, platform_settings) allow owner upsert.
 */
export const OPERATIONAL_NO_UPSERT_COLLECTIONS = new Set<string>([
  'lots',
  'deals',
  'partners',
  'partner_applications',
  'buyer_applications',
  'seller_requests',
  'users',
  'user_consents',
]);

/**
 * Collections that are strictly Append-Only (PUT/PATCH/DELETE forbidden).
 */
export const APPEND_ONLY_COLLECTIONS = new Set<string>([
  'user_consents',
  'pep_signatures',
  'audit_logs',
]);

/**
 * Collections whose prior state is snapshotted append-only into S3_PRIVATE_BUCKET/_revisions on every update.
 */
export const REVISIONED_COLLECTIONS = new Set<string>([
  'lots',
  'deals',
  'users',
  'partners',
  'market_settings',
]);

/**
 * Financial/system fields on partner records that non-owner clients MUST NOT supply (BUG-339).
 */
export const FORBIDDEN_CLIENT_PARTNER_FIELDS = [
  'approvedBy',
  'referralCode',
  'fixedRewardPerDealRub',
  'paidBonusesRub',
  'pendingBonusesRub',
] as const;

const SYSTEM_READONLY_KEYS = new Set<string>([
  'id',
  'createdAt',
  'updatedAt',
  'publishedAt',
  'viewsCount',
  'favoritesCount',
  'timestamp',
  'antiBankruptcyIndex',
  'lotCode',
  'lotId',
  'userId',
]);

const LOT_STAFF_MUTABLE_FIELDS = new Set<string>([
  'complexName',
  'developer',
  'developerInn',
  'developerAccreditationStatus',
  'city',
  'district',
  'address',
  'streetAddress',
  'areaM2',
  'area',
  'rooms',
  'floor',
  'totalFloors',
  'ceilingHeightM',
  'districtAvgPricePerM2',
  'coordinates',
  'metroStations',
  'rentalPotential',
  'deliveryDate',
  'deliveryYear',
  'finishing',
  'imageUrl',
  'images',
  'galleryImages',
  'constructionReadinessPercent',
  'dduContractPrice',
  'contractPriceRub',
  'contractPrice',
  'priceRub',
  'price',
  'developerConsentFeeRub',
  'developerConsentPolicy',
  'contractTemplateRequirement',
  'cashPaidBySeller',
  'paidAmountRub',
  'paidBySellerRub',
  'paidAmount',
  'sellerReturnRub',
  'remainingInstallmentDebt',
  'todayDeveloperPrice',
  'discountPercent',
  'discountRub',
  'installmentQuarterlyPayment',
  'serviceCommissionRate',
  'serviceCommissionRub',
  'isVerified',
  'isUrgentExit',
  'isNegotiable',
  'is_negotiable',
  'sellerBanks',
  'seller_banks',
  'isFeatured',
  'isPublished',
  'isApproved',
  'approvedAt',
  'dealTrack',
  'dropConfig',
  'cadastralNumber',
  'headline',
  'description',
  'investmentDescription',
  'notes',
  'secondaryRiskChecklist',
  'legalRadarChecks',
  'transactionType',
  'escrowBank',
  'tags',
  'status',
  'currentStage',
  'approvalStatus',
  'rejectionReason',
  'blockedReason',
  'moderationReason',
  'assignedEmployeeId',
  'assignedCuratorId',
  'curatorEmployeeId',
  'curatorId',
  'assignedEmployeeName',
  'assignedCuratorName',
  'closedAt',
  'buyerUserId',
  'buyerName',
  'buyerPhone',
  'buyerEmail',
  'referredByPartnerCode',
  'documentIds',
  'sellerUploadedPhotos',
  'sellerSubmittedImages',
  'approvedGalleryImages',
  'curatorApprovedImages',
  'approvedPhotos',
  'photos',
  'floorRange',
  'legalReviewedByName',
  'legalReviewedById',
  'legalVerifiedAt',
  'publishedById',
  'publishedByName',
  'additionalDocsRequested',
  'curatorOperationsLog',
  'specialApprovalStatus',
  'specialApprovalBank',
  'approvedBankFinancing',
  'approvedFinancingBanks',
  'legalPassport',
  'legalAuditCheckpoints',
  'legalAuditAxes',
  'ownerDossier',
  'curator',
  'sellerRequestId',
  'exitRoute',
  'eiszhStatus',
  'eiszhCheckedAt',
  'eiszhData',
  'eiszhError',
  'eiszhSyncedAt',
  'is_test',
]);

const LOT_SELLER_MUTABLE_FIELDS = new Set<string>([
  'headline',
  'description',
  'notes',
  'isNegotiable',
  'is_negotiable',
  'sellerBanks',
  'seller_banks',
  'photos',
  'sellerUploadedPhotos',
  'sellerSubmittedImages',
  'documentIds',
  'additionalDocsRequested',
  'streetAddress',
  'todayDeveloperPrice',
]);

const LOT_KNOWN_READONLY_FIELDS = new Set<string>([
  ...SYSTEM_READONLY_KEYS,
  'lotCode',
  'lotId',
  'sellerUserId',
  'sellerId',
  'ownerId',
  'createdBy',
  'sellerClientCode',
  'sellerInn',
  'sellerName',
  'sellerPhone',
  'sellerEmail',
  'legalVerification',
  'legalPassport',
  'antiBankruptcyIndex',
  'curatorEmployeeId',
]);

const DEAL_STAFF_MUTABLE_FIELDS = new Set<string>([
  'lotTitle',
  'complexName',
  'developer',
  'city',
  'district',
  'sellerName',
  'buyerName',
  'buyerUserId',
  'buyerId',
  'buyerClientCode',
  'buyerPhone',
  'buyerEmail',
  'status',
  'closedAt',
  'route',
  'dealTrack',
  'stage',
  'daysLeft',
  'sellerReturnRub',
  'settlementAmountRub',
  'commissionBaseRub',
  'commissionPercent',
  'developerConsentFeeRub',
  'discountRub',
  'fsspClear',
  'efrsbClear',
  'paperSignedOverride',
  'matchingCandidatesCount',
  'clientName',
  'curatorName',
  'assignedEmployeeId',
  'assignedEmployeeName',
  'assignedCuratorId',
  'assignedCuratorName',
  'curatorId',
  'updatedDate',
  'rosreestrPackageNumber',
  'escrowNumber',
  'escrowWorkflow',
  'platformFeeConfirmed',
  'sbrDetails',
  'bik',
  'bankBik',
  'escrowAccountNumber',
  'bankAccount',
  'bankAccountNumber',
  'accountNumber',
  'bankDetails',
  'bankRequisites',
  'kuvdNumber',
  'spousalConsent',
  'signingProofVideos',
  'signingProofPhotos',
  'closingStep',
  'actionItems',
  'partnerPayoutStatus',
  'partnerRewardRub',
  'notes',
  'is_test',
]);

const DEAL_PARTICIPANT_MUTABLE_FIELDS = new Set<string>([
  'actionItems',
]);

const DEAL_KNOWN_READONLY_FIELDS = new Set<string>([
  ...SYSTEM_READONLY_KEYS,
  'dealId',
  'lotId',
  'lotCode',
  'userId',
  'uid',
  'clientCode',
  'sellerUserId',
  'sellerId',
  'ownerId',
  'sellerClientCode',
  'partnerId',
  'partnerRefCode',
  'createdDate',
  'commissionPaid',
  'payoutStatus',
]);

const PARTNER_OWNER_MUTABLE_FIELDS = new Set<string>([
  'name',
  'role',
  'partnerType',
  'specialization',
  'activityType',
  'organization',
  'companyName',
  'inn',
  'email',
  'city',
  'region',
  'category',
  'phone',
  'comment',
  'documentIds',
  'status',
  'isApproved',
  'approvedAt',
  'approvedBy',
  'rejectionReason',
  'requestedDocsNotes',
  'referralCode',
  'fixedRewardPerDealRub',
  'paidBonusesRub',
  'pendingBonusesRub',
  'leadsCountMonthly',
  'lastPayoutAmountRub',
  'lastPayoutDate',
  'lastPayoutTransactionNumber',
  'lastPayoutBankName',
  'notes',
]);

const PARTNER_KNOWN_READONLY_FIELDS = new Set<string>([
  ...SYSTEM_READONLY_KEYS,
  'userId',
  'uid',
  'user_id',
  'ownerId',
  'clientCode',
  'phoneNormalized',
  'fullName',
  'contactTelegramOrPhone',
  'customProposal',
  'partnerType',
  'agreement',
  'agreedAt',
  'agreedPolicyVersion',
]);

const BUYER_APP_STAFF_MUTABLE_FIELDS = new Set<string>([
  'status',
  'closingScore',
  'matchScore',
  'scoreBreakdown',
  'queuePosition',
  'queueStatus',
  'activeDealLotCode',
  'withdrawnAt',
  'completedAt',
  'withdrawalReason',
  'curatorVerificationStatus',
  'curatorVerificationNote',
  'curatorVerifiedAt',
  'curatorVerifiedBy',
  'rejectionReason',
  'rejectedAt',
  'rejectedBy',
  'dealStage',
  'curatorName',
  'viewingDeadlineAt',
  'depositDeadlineAt',
  'deadlineAlertedAt',
  'promotedFromReserveAt',
  'notes',
]);

const BUYER_APP_OWNER_CLIENT_MUTABLE_FIELDS = new Set<string>([
  'buyerComment',
  'paymentMethod',
  'confirmedCashRub',
  'availableLiquidity',
  'availableLiquidityRub',
  'proofDocuments',
  'readiness24h',
  'deposit48h',
  'priceAcceptance',
  'offeredPriceRub',
  'status',
  'withdrawalReason',
]);

const BUYER_APP_KNOWN_READONLY_FIELDS = new Set<string>([
  ...SYSTEM_READONLY_KEYS,
  'lotCode',
  'lotId',
  'userId',
  'uid',
  'userEmail',
  'userName',
  'userPhone',
  'buyerPhone',
  'buyerEmail',
  'buyerTelegram',
  'telegramUsername',
  'telegramChatId',
  'buyBoxId',
  'tier',
  'reliabilityScore',
  'lotTitle',
  'lotDistrict',
  'lotPriceRub',
  'lotDduPriceRub',
  'lotStatus',
  'ndaSigned',
  'source',
  'assignedEmployeeId',
  'curatorId',
]);

const SELLER_REQ_STAFF_MUTABLE_FIELDS = new Set<string>([
  'status',
  'rejectionReason',
  'requestedDocsList',
  'requestedDocsNotes',
  'assignedEmployeeId',
  'assignedEmployeeName',
  'assignedCuratorId',
  'assignedCuratorName',
  'curatorId',
  'notes',
  'headline',
  'description',
  'dealTrack',
  'exitRoute',
  'contractPriceRub',
  'dduContractPrice',
  'priceRub',
  'paidAmountRub',
  'cashPaidBySeller',
  'paidBySellerRub',
  'todayDeveloperPrice',
  'developer',
  'developerInn',
  'complexName',
  'streetAddress',
  'district',
  'areaM2',
  'floor',
  'totalFloors',
  'rooms',
  'photos',
  'sellerUploadedPhotos',
  'documentIds',
  'isNegotiable',
  'is_negotiable',
  'sellerBanks',
  'seller_banks',
]);

const SELLER_REQ_CLIENT_MUTABLE_FIELDS = new Set<string>([
  'notes',
  'headline',
  'description',
  'streetAddress',
  'isNegotiable',
  'is_negotiable',
  'sellerBanks',
  'seller_banks',
  'photos',
  'sellerUploadedPhotos',
  'documentIds',
]);

const SELLER_REQ_KNOWN_READONLY_FIELDS = new Set<string>([
  ...SYSTEM_READONLY_KEYS,
  'uid',
  'userId',
  'sellerUserId',
  'ownerId',
  'createdBy',
  'sellerId',
  'clientCode',
  'lotId',
  'lotCode',
  'dealId',
  'partnerId',
  'partnerRefCode',
  'sellerName',
  'sellerPhone',
  'sellerEmail',
  'sellerInn',
  'city',
  'metroName',
  'metroTime',
  'metroTransport',
  'coordinates',
  'ceilingHeightM',
  'finishing',
  'deliveryDate',
  'remainingDebtRub',
  'matCapitalUsed',
  'referredByPartnerCode',
  'dduNumber',
  'secondaryRiskChecklist',
  'dropConfig',
  'cadastralNumber',
  'investmentDescription',
  'email',
  'phone',
  'urgency',
  'targetPrice',
  'title',
  'address',
  'metro',
  'metroAccessType',
  'area',
  'price',
  'draftCode',
  'draftLotCode',
  'sellerReturnRub',
  'remainingMortgageDebt',
  'approvalStatus',
  'approvedAt',
  'approvedBy',
  'assignedAt',
  'curatorEmployeeId',
  'isApproved',
  'isPublished',
]);

export const CURATOR_ID_FIELDS = [
  'assignedEmployeeId',
  'assignedCuratorId',
  'curatorEmployeeId',
  'curatorId',
] as const;

export function extractIncomingCuratorAssignment(
  payload: Record<string, any> | null | undefined
): {
  hasCuratorField: boolean;
  invalidType: boolean;
  curatorIds: string[];
  hasOnlyCuratorFields: boolean;
} {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      hasCuratorField: false,
      invalidType: false,
      curatorIds: [],
      hasOnlyCuratorFields: false,
    };
  }

  let hasCuratorField = false;
  let invalidType = false;
  const ids = new Set<string>();

  for (const field of CURATOR_ID_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
    const val = payload[field];
    if (val === undefined || val === null) continue;
    hasCuratorField = true;
    if (typeof val !== 'string') {
      invalidType = true;
      continue;
    }
    const trimmed = val.trim();
    if (trimmed) {
      ids.add(trimmed);
    }
  }

  const keys = Object.keys(payload);
  const hasOnlyCuratorFields =
    keys.length > 0 &&
    keys.every(
      (k) =>
        (CURATOR_ID_FIELDS as readonly string[]).includes(k) ||
        k === 'id' ||
        k === 'assignedEmployeeName' ||
        k === 'assignedCuratorName' ||
        k === 'curator'
    );

  return {
    hasCuratorField,
    invalidType,
    curatorIds: Array.from(ids),
    hasOnlyCuratorFields,
  };
}

const USER_OWNER_MUTABLE_FIELDS = new Set<string>([
  'name',
  'email',
  'phone',
  'inn',
  'role',
  'roles',
  'activeRole',
  'isPartnerApproved',
  'partnerId',
  'partnerRefCode',
  'referralCode',
  'assignedEmployeeId',
  'permissions',
  'modules',
  'agreedPolicyVersion',
  'tier',
  'reliabilityScore',
  'favorites',
  'blocked',
  'isBlocked',
  'notes',
  'telegramUsername',
  'telegramChatId',
  'avatarUrl',
  'photoUrl',
  'is_test',
]);

const USER_KNOWN_READONLY_FIELDS = new Set<string>([
  ...SYSTEM_READONLY_KEYS,
  'clientCode',
  'passwordHash',
  'registeredAt',
  'authProvider',
  'lastLoginAt',
]);

const MARKET_SETTINGS_OWNER_MUTABLE_FIELDS = new Set<string>([
  'cbrKeyRatePercent',
  'familyMortgageRatePercent',
  'developerPenaltyPercent',
  'buyerCommissionPercent',
  'districtYieldConfigs',
  'updatedBy',
]);

export function generateServerRecordId(collection: string): string {
  const shortUuid = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  switch (collection) {
    case 'lots':
      return `U-${crypto.randomInt(100000, 999999)}`;
    case 'seller_requests':
      return `sreq-${shortUuid}`;
    case 'buyer_applications':
      return `bapp-${shortUuid}`;
    case 'partner_applications':
      return `papp-${shortUuid}`;
    case 'tier_verification_requests':
      return `tvr-${shortUuid}`;
    case 'user_consents':
      return `consent-${shortUuid}`;
    case 'deals':
      return `DEAL-${shortUuid.toUpperCase()}`;
    default:
      return `doc-${shortUuid}`;
  }
}

export function isValidBik(val: unknown): boolean {
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  return /^\d{9}$/.test(String(val).trim());
}

export function isValidBankAccount(val: unknown): boolean {
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  return /^\d{20}$/.test(String(val).trim());
}

const DEAL_BIK_KEYS = ['bik', 'bankBik', 'escrowBankBik', 'sellerBik', 'sellerBankBik'] as const;
const DEAL_ACCOUNT_KEYS = [
  'escrowAccountNumber',
  'escrowNumber',
  'bankAccount',
  'bankAccountNumber',
  'accountNumber',
  'account',
  'sbrAccount',
  'sbrAccountNumber',
  'settlementAccount',
  'sellerBankAccount',
  'correspondentAccount',
] as const;

export function validateDealBankFields(
  payload: Record<string, any> | null | undefined
): { ok: true } | { ok: false; statusCode: 400; code: 'BAD_REQUEST'; error: string } {
  if (!payload || typeof payload !== 'object') return { ok: true };

  const targets: Array<Record<string, any>> = [payload];
  for (const nk of ['escrowWorkflow', 'sbrDetails', 'bankDetails', 'bankRequisites'] as const) {
    const sub = payload[nk];
    if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
      targets.push(sub);
    }
  }

  for (const obj of targets) {
    for (const key of DEAL_BIK_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const val = obj[key];
      if (val === undefined || val === null || String(val) === '') continue;
      if (!isValidBik(val)) {
        return {
          ok: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный БИК банка: требуется ровно 9 цифр',
        };
      }
    }
    for (const key of DEAL_ACCOUNT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const val = obj[key];
      if (val === undefined || val === null || String(val) === '') continue;
      if (!isValidBankAccount(val)) {
        return {
          ok: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный номер банковского счёта: требуется ровно 20 цифр',
        };
      }
    }
  }

  return { ok: true };
}

export interface MergePrepResult {
  ok: boolean;
  statusCode?: number;
  code?: string;
  error?: string;
  merged?: Record<string, any>;
}

/**
 * Prepares a strictly allowlisted merge for PUT/PATCH operations (BUG-104, BUG-508, BUG-509).
 * Rejects empty bodies, rejects invented/unknown fields, blocks read-only fields like `views`,
 * and preserves all existing fields on `existing`.
 */
export function prepareWhitelistedUpdate(params: {
  collection: string;
  payload: Record<string, any>;
  existing: Record<string, any> | null;
  authUser: UserProfile | null;
}): MergePrepResult {
  const { collection, payload, existing, authUser } = params;

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'EMPTY_OR_INVALID_PAYLOAD',
      error: 'Тело запроса должно быть непустым JSON-объектом',
    };
  }

  const keys = Object.keys(payload);
  if (keys.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'EMPTY_OR_INVALID_PAYLOAD',
      error: 'Пустое тело запроса недопустимо при обновлении записи',
    };
  }

  if (collection === 'lots' && Object.prototype.hasOwnProperty.call(payload, 'views')) {
    return {
      ok: false,
      statusCode: 400,
      code: 'FIELD_READ_ONLY',
      error: 'Поле views доступно только для чтения',
    };
  }

  const isOwner = authUser?.role === 'owner' || authUser?.role === 'admin';
  const isStaff = isOwner || authUser?.role === 'employee';

  let mutableSet: Set<string> | null = null;
  let staffMutableSet: Set<string> | null = null;
  let knownReadonlySet: Set<string> = SYSTEM_READONLY_KEYS;

  if (collection === 'lots') {
    staffMutableSet = LOT_STAFF_MUTABLE_FIELDS;
    mutableSet = isStaff ? LOT_STAFF_MUTABLE_FIELDS : LOT_SELLER_MUTABLE_FIELDS;
    knownReadonlySet = LOT_KNOWN_READONLY_FIELDS;
  } else if (collection === 'deals') {
    staffMutableSet = DEAL_STAFF_MUTABLE_FIELDS;
    mutableSet = isStaff ? DEAL_STAFF_MUTABLE_FIELDS : DEAL_PARTICIPANT_MUTABLE_FIELDS;
    knownReadonlySet = DEAL_KNOWN_READONLY_FIELDS;
  } else if (collection === 'partners' || collection === 'partner_applications') {
    staffMutableSet = PARTNER_OWNER_MUTABLE_FIELDS;
    mutableSet = PARTNER_OWNER_MUTABLE_FIELDS;
    knownReadonlySet = PARTNER_KNOWN_READONLY_FIELDS;
  } else if (collection === 'buyer_applications') {
    staffMutableSet = BUYER_APP_STAFF_MUTABLE_FIELDS;
    mutableSet = isStaff ? BUYER_APP_STAFF_MUTABLE_FIELDS : BUYER_APP_OWNER_CLIENT_MUTABLE_FIELDS;
    knownReadonlySet = BUYER_APP_KNOWN_READONLY_FIELDS;
  } else if (collection === 'seller_requests') {
    staffMutableSet = SELLER_REQ_STAFF_MUTABLE_FIELDS;
    mutableSet = isStaff ? SELLER_REQ_STAFF_MUTABLE_FIELDS : SELLER_REQ_CLIENT_MUTABLE_FIELDS;
    knownReadonlySet = SELLER_REQ_KNOWN_READONLY_FIELDS;
  } else if (collection === 'users') {
    staffMutableSet = USER_OWNER_MUTABLE_FIELDS;
    mutableSet = USER_OWNER_MUTABLE_FIELDS;
    knownReadonlySet = USER_KNOWN_READONLY_FIELDS;
  } else if (collection === 'market_settings') {
    staffMutableSet = MARKET_SETTINGS_OWNER_MUTABLE_FIELDS;
    mutableSet = MARKET_SETTINGS_OWNER_MUTABLE_FIELDS;
    knownReadonlySet = new Set<string>([...SYSTEM_READONLY_KEYS, 'id']);
  }

  if (!mutableSet || !staffMutableSet) {
    // Non-strict legacy/auxiliary collections: preserve existing and reject blank `{ id }` only updates
    const nonMetaKeys = keys.filter((k) => k !== 'id' && k !== 'updatedAt' && payload[k] !== undefined);
    if (nonMetaKeys.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        code: 'EMPTY_OR_INVALID_PAYLOAD',
        error: 'Не передано ни одного изменяемого поля для обновления записи',
      };
    }
    return {
      ok: true,
      merged: {
        ...(existing || {}),
        ...payload,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  // Reject invented/unknown fields explicitly (BUG-508, BUG-227)
  const allCollectionKnownFields = new Set<string>([
    ...mutableSet,
    ...staffMutableSet,
    ...knownReadonlySet,
    ...SYSTEM_READONLY_KEYS,
  ]);
  const unknownFields = keys.filter((k) => !allCollectionKnownFields.has(k));
  if (unknownFields.length > 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'UNKNOWN_FIELD',
      error: `Недопустимые или несуществующие поля для ${collection}: ${unknownFields.join(', ')}`,
    };
  }

  // Reject explicit attempts to mutate disallowed/staff-only/readonly fields instead of silently dropping
  const forbiddenMutations = keys.filter((k) => {
    if (mutableSet!.has(k) || SYSTEM_READONLY_KEYS.has(k)) return false;
    if (payload[k] === undefined) return false;
    if (
      collection === 'seller_requests' &&
      knownReadonlySet.has(k) &&
      (isStaff || ['sellerUserId', 'createdBy', 'ownerId', 'sellerId', 'userId', 'uid'].includes(k))
    ) {
      return false;
    }
    const prevVal = existing ? existing[k] : undefined;
    return JSON.stringify(payload[k]) !== JSON.stringify(prevVal);
  });
  if (forbiddenMutations.length > 0) {
    return {
      ok: false,
      statusCode: 403,
      code: 'FORBIDDEN_FIELD_MUTATION',
      error: `Изменение полей (${forbiddenMutations.join(', ')}) запрещено для вашей роли в коллекции ${collection}`,
    };
  }

  if (collection === 'deals') {
    const canMutatePlatformFee =
      isOwner ||
      (authUser?.role === 'employee' && hasEmployeeModuleAccess(authUser, 'closing'));
    const touchesTopLevelFee =
      Object.prototype.hasOwnProperty.call(payload, 'platformFeeConfirmed') &&
      payload.platformFeeConfirmed !== undefined &&
      Boolean(payload.platformFeeConfirmed) !== Boolean(existing?.platformFeeConfirmed);
    const touchesNestedFee =
      payload.escrowWorkflow &&
      typeof payload.escrowWorkflow === 'object' &&
      Object.prototype.hasOwnProperty.call(payload.escrowWorkflow, 'platformFeeConfirmed') &&
      payload.escrowWorkflow.platformFeeConfirmed !== undefined &&
      Boolean(payload.escrowWorkflow.platformFeeConfirmed) !==
        Boolean(existing?.escrowWorkflow?.platformFeeConfirmed);

    if ((touchesTopLevelFee || touchesNestedFee) && !canMutatePlatformFee) {
      return {
        ok: false,
        statusCode: 403,
        code: 'FORBIDDEN_FIELD_MUTATION',
        error:
          'Изменение поля platformFeeConfirmed разрешено только владельцу или сотруднику с правами закрытия сделок',
      };
    }

    const bankCheck = validateDealBankFields(payload);
    if (!bankCheck.ok) {
      return bankCheck;
    }
  }

  // Extract only mutable fields explicitly allowed for caller role (stripping echoed read-only fields)
  const merged: Record<string, any> = { ...(existing || {}) };
  let appliedMutableCount = 0;

  for (const key of mutableSet) {
    if (SYSTEM_READONLY_KEYS.has(key)) continue;
    if (Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined) {
      merged[key] = payload[key];
      appliedMutableCount++;
    }
  }

  if (appliedMutableCount === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'EMPTY_OR_INVALID_PAYLOAD',
      error: 'Запрос не содержит ни одного разрешённого изменяемого поля',
    };
  }

  merged.updatedAt = new Date().toISOString();
  return { ok: true, merged };
}

const CREATE_EXTRA_FIELDS: Record<string, readonly string[]> = {
  lots: [
    'title',
    'code',
    'housingComplex',
    'developerName',
    'metro',
    'metroTime',
    'metroAccessType',
    'completionYear',
    'completionQuarter',
    'propertyType',
    'livingArea',
    'kitchenArea',
    'renovation',
    'oldPrice',
    'currentPrice',
    'discount',
    'badges',
    'region',
    'floorsTotal',
    'specs',
    'phone',
    'email',
    'urgency',
    'targetPrice',
    'lotTitle',
    'dduNumber',
    'remainingDebtRub',
    'matCapitalUsed',
    'hideExactFloor',
    'geoLat',
    'geoLon',
    'highlights',
    'roomsCount',
    'savingsPercent',
    'thumbnailUrl',
    'floorPlanUrl',
    'priceRub',
    'paidBySellerRub',
    'createdBy',
    'draftCode',
    'draftLotCode',
    'is_test',
  ],
  deals: [
    'commissionRub',
    'dduContractPrice',
    'referredByPartnerId',
    'referredByPartnerCode',
    'escrowAccountNumber',
    'buyerId',
    'sellerId',
    'is_test',
  ],
  seller_requests: [
    'priceRub',
    'paidBySellerRub',
    'phone',
    'email',
    'urgency',
    'targetPrice',
    'title',
    'address',
    'metro',
    'metroAccessType',
    'area',
    'price',
    'dduContractPrice',
    'cashPaidBySeller',
    'draftCode',
    'draftLotCode',
  ],
  buyer_applications: [
    'offeredPrice',
    'budget',
    'price',
    'comment',
    'clientName',
    'name',
    'phone',
    'email',
    'dealId',
  ],
  partners: ['company', 'agencyName', 'strategy', 'budget', 'source', 'telegram', 'whatsapp', 'website', 'experienceYears'],
  partner_applications: ['company', 'agencyName', 'strategy', 'budget', 'source', 'telegram', 'whatsapp', 'website', 'experienceYears'],
  users: ['password', 'login', 'photoURL', 'acceptedLegalVersion', 'acceptedLegalAt', 'buyerTier', 'is_test'],
  market_settings: ['keyRate', 'districtYields', 'cbrPenaltyFraction'],
};

/**
 * Validates POST (create) payloads against strict per-collection allowlists (BUG-508).
 * Rejects any invented/unknown field with 400 UNKNOWN_FIELD.
 */
export function validateWhitelistedCreate(params: {
  collection: string;
  payload: Record<string, any>;
}): { ok: boolean; statusCode?: number; code?: string; error?: string } {
  const { collection, payload } = params;
  let allowedBase: Set<string> | null = null;
  let readonlyBase: Set<string> = SYSTEM_READONLY_KEYS;

  if (collection === 'lots') {
    allowedBase = LOT_STAFF_MUTABLE_FIELDS;
    readonlyBase = LOT_KNOWN_READONLY_FIELDS;
  } else if (collection === 'deals') {
    allowedBase = DEAL_STAFF_MUTABLE_FIELDS;
    readonlyBase = DEAL_KNOWN_READONLY_FIELDS;
  } else if (collection === 'partners' || collection === 'partner_applications') {
    allowedBase = PARTNER_OWNER_MUTABLE_FIELDS;
    readonlyBase = PARTNER_KNOWN_READONLY_FIELDS;
  } else if (collection === 'buyer_applications') {
    allowedBase = new Set<string>([
      ...BUYER_APP_STAFF_MUTABLE_FIELDS,
      ...BUYER_APP_OWNER_CLIENT_MUTABLE_FIELDS,
    ]);
    readonlyBase = BUYER_APP_KNOWN_READONLY_FIELDS;
  } else if (collection === 'seller_requests') {
    allowedBase = new Set<string>([
      ...SELLER_REQ_STAFF_MUTABLE_FIELDS,
      ...SELLER_REQ_CLIENT_MUTABLE_FIELDS,
    ]);
    readonlyBase = SELLER_REQ_KNOWN_READONLY_FIELDS;
  } else if (collection === 'users') {
    allowedBase = USER_OWNER_MUTABLE_FIELDS;
    readonlyBase = USER_KNOWN_READONLY_FIELDS;
  } else if (collection === 'market_settings') {
    allowedBase = MARKET_SETTINGS_OWNER_MUTABLE_FIELDS;
    readonlyBase = new Set<string>([...SYSTEM_READONLY_KEYS, 'id']);
  }

  if (!allowedBase) {
    return { ok: true };
  }

  const extras = CREATE_EXTRA_FIELDS[collection] || [];
  const allowedCreateSet = new Set<string>([
    ...allowedBase,
    ...readonlyBase,
    ...SYSTEM_READONLY_KEYS,
    ...extras,
  ]);

  const unknownFields = Object.keys(payload || {}).filter((k) => !allowedCreateSet.has(k));
  if (unknownFields.length > 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'UNKNOWN_FIELD',
      error: `Недопустимые или несуществующие поля для ${collection}: ${unknownFields.join(', ')}`,
    };
  }

  return { ok: true };
}

/**
 * Append-only snapshot of record prior state into S3_PRIVATE_BUCKET/_revisions (BUG-104).
 * Fail-safe: logs warning on S3 error without blocking legitimate DB writes.
 */
export async function saveRecordRevisionNonBlocking(params: {
  collection: string;
  id: string;
  existing: Record<string, any> | null;
  actorId: string;
}): Promise<void> {
  const { collection, id, existing, actorId } = params;
  if (!existing || !REVISIONED_COLLECTIONS.has(collection)) return;

  try {
    const cfg = getConfig();
    const safeCollection = collection.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeId = String(id).replace(/[^a-zA-Z0-9._:-]/g, '_');
    const safeActor = String(actorId || 'system').replace(/[^a-zA-Z0-9._:-]/g, '_');
    const revKey = `_revisions/${safeCollection}/${safeId}/${Date.now()}-${safeActor}.json`;

    await putS3JsonObject(cfg.S3_PRIVATE_BUCKET, revKey, {
      collection,
      recordId: id,
      actorId: safeActor,
      archivedAt: new Date().toISOString(),
      snapshot: existing,
    });
  } catch (err: any) {
    logger.warn('Non-blocking S3 revision snapshot failed', {
      meta: { collection, id, error: err?.message || String(err) },
    });
  }
}

export interface IdempotencyRecord {
  cacheKey: string;
  statusCode: number;
  body: any;
}

function getIdempotencyHeader(event: YcHttpEvent): string | null {
  const headers = normalizeHeaders(event.headers, event.multiValueHeaders);
  const raw = (headers['idempotency-key'] || headers['x-idempotency-key'] || '').trim();
  if (!raw) return null;
  return raw.slice(0, 128);
}

export async function lookupIdempotencyResponse(params: {
  event: YcHttpEvent;
  actorId: string;
  routeKey: string;
  ydb: any;
}): Promise<{ key: string | null; cached: { statusCode: number; body: any } | null }> {
  const rawKey = getIdempotencyHeader(params.event);
  if (!rawKey) return { key: null, cached: null };

  const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 32);
  const cacheKey = `idem:${params.actorId}:${params.routeKey}:${keyHash}`;

  const memCached = appCache.get<{ statusCode: number; body: any }>(cacheKey);
  if (memCached) {
    return { key: cacheKey, cached: memCached };
  }

  try {
    const stored = await params.ydb.getItem('rate_limits', cacheKey);
    if (stored && Number(stored.expiresAt || 0) > Date.now() && stored.responseJson) {
      const parsed = JSON.parse(stored.responseJson);
      appCache.set(cacheKey, parsed, 600_000);
      return { key: cacheKey, cached: parsed };
    }
  } catch {
    // Non-fatal fallback
  }

  return { key: cacheKey, cached: null };
}

export async function storeIdempotencyResponse(params: {
  cacheKey: string | null;
  statusCode: number;
  body: any;
  ydb: any;
  actorId: string;
  routeKey: string;
}): Promise<void> {
  if (!params.cacheKey) return;
  if (params.statusCode >= 500) return;

  const entry = { statusCode: params.statusCode, body: params.body };
  appCache.set(params.cacheKey, entry, 600_000);

  try {
    const responseJson = JSON.stringify(entry);
    if (responseJson.length <= 250_000) {
      await params.ydb.putItem('rate_limits', {
        id: params.cacheKey,
        scope: `idempotency_${params.routeKey}`,
        actorKey: params.actorId,
        state: 'completed',
        count: 1,
        expiresAt: Date.now() + 600_000,
        responseJson,
        createdAt: new Date().toISOString(),
      });
    }
  } catch {
    // Non-fatal fallback
  }
}

export interface IdempotencyLockResult {
  key: string | null;
  cached: { statusCode: number; body: any } | null;
  release?: (result?: { statusCode: number; body: any }) => Promise<void>;
}

const inFlightIdempotencyLocks = new Map<string, Promise<{ statusCode: number; body: any } | null>>();

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function acquireIdempotencyLock(params: {
  event: YcHttpEvent;
  actorId: string;
  routeKey: string;
  ydb: any;
}): Promise<IdempotencyLockResult> {
  const rawKey = getIdempotencyHeader(params.event);
  if (!rawKey) return { key: null, cached: null };

  const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 32);
  const cacheKey = `idem:${params.actorId}:${params.routeKey}:${keyHash}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const memCached = appCache.get<{ statusCode: number; body: any }>(cacheKey);
    if (memCached) {
      return { key: cacheKey, cached: memCached };
    }

    const existingFlight = inFlightIdempotencyLocks.get(cacheKey);
    if (existingFlight) {
      const awaited = await existingFlight;
      if (awaited) {
        return { key: cacheKey, cached: awaited };
      }
      continue;
    }

    // Register local in-flight lock synchronously before any await
    let resolveDeferred!: (val: { statusCode: number; body: any } | null) => void;
    const deferredPromise = new Promise<{ statusCode: number; body: any } | null>((resolve) => {
      resolveDeferred = resolve;
    });
    inFlightIdempotencyLocks.set(cacheKey, deferredPromise);

    let localFinished = false;
    const finishLocal = (res: { statusCode: number; body: any } | null) => {
      if (localFinished) return;
      localFinished = true;
      if (inFlightIdempotencyLocks.get(cacheKey) === deferredPromise) {
        inFlightIdempotencyLocks.delete(cacheKey);
      }
      resolveDeferred(res);
    };

    const lockToken = crypto.randomUUID();
    const nowMs = Date.now();
    let distributedLockClaimed = false;

    if (typeof params.ydb?.callApi === 'function') {
      try {
        await params.ydb.callApi('DynamoDB_20120810.PutItem', {
          TableName: params.ydb.resolveTableName('rate_limits'),
          Item: {
            id: { S: cacheKey },
            scope: { S: `idempotency_${params.routeKey}` },
            actorKey: { S: params.actorId },
            state: { S: 'in_flight' },
            lockToken: { S: lockToken },
            count: { N: '1' },
            expiresAt: { N: String(nowMs + 30_000) },
            createdAt: { S: new Date(nowMs).toISOString() },
          },
          ConditionExpression: 'attribute_not_exists(id) OR expiresAt < :now',
          ExpressionAttributeValues: {
            ':now': { N: String(nowMs) },
          },
        });
        distributedLockClaimed = true;
      } catch (err: any) {
        const msg = String(err?.message || err || '');
        if (/ConditionalCheckFailed|condition/i.test(msg)) {
          // Another process/request holds the distributed lock or already completed
          let shouldRetry = false;
          for (let poll = 0; poll < 25; poll++) {
            try {
              const stored = await params.ydb.getItem('rate_limits', cacheKey);
              if (stored && Number(stored.expiresAt || 0) > Date.now() && stored.responseJson) {
                const parsed = JSON.parse(stored.responseJson);
                appCache.set(cacheKey, parsed, 600_000);
                finishLocal(parsed);
                return { key: cacheKey, cached: parsed };
              }
              if (!stored || Number(stored.expiresAt || 0) <= Date.now()) {
                shouldRetry = true;
                break;
              }
            } catch {
              // ignore transient read errors while polling
            }
            await sleepMs(150);
          }

          finishLocal(null);
          if (shouldRetry && attempt === 0) {
            continue;
          }
          return {
            key: cacheKey,
            cached: {
              statusCode: 409,
              body: {
                error: 'Запрос с этим Idempotency-Key уже выполняется. Повторите через секунду.',
                code: 'IDEMPOTENCY_IN_FLIGHT',
              },
            },
          };
        }

        // Non-conditional YDB error (e.g. table degraded): check once for cached response
        try {
          const stored = await params.ydb.getItem('rate_limits', cacheKey);
          if (stored && Number(stored.expiresAt || 0) > Date.now() && stored.responseJson) {
            const parsed = JSON.parse(stored.responseJson);
            appCache.set(cacheKey, parsed, 600_000);
            finishLocal(parsed);
            return { key: cacheKey, cached: parsed };
          }
        } catch {
          // ignore
        }
      }
    }

    let released = false;
    const release = async (result?: { statusCode: number; body: any }): Promise<void> => {
      if (released) return;
      released = true;
      try {
        if (result && result.statusCode < 500) {
          await storeIdempotencyResponse({
            cacheKey,
            statusCode: result.statusCode,
            body: result.body,
            ydb: params.ydb,
            actorId: params.actorId,
            routeKey: params.routeKey,
          });
          finishLocal(result);
        } else {
          if (distributedLockClaimed && typeof params.ydb?.deleteItem === 'function') {
            await params.ydb.deleteItem('rate_limits', cacheKey).catch(() => {});
          }
          finishLocal(null);
        }
      } catch {
        finishLocal(result && result.statusCode < 500 ? result : null);
      }
    };

    return { key: cacheKey, cached: null, release };
  }

  return { key: cacheKey, cached: null };
}

export function isActiveOwnerRecord(user: Record<string, any> | null | undefined): boolean {
  if (!user || typeof user !== 'object') return false;
  if (
    user.blocked === true ||
    user.isBlocked === true ||
    ['blocked', 'deleted', 'disabled'].includes(String(user.status || '').toLowerCase())
  ) {
    return false;
  }
  return (
    user.role === 'owner' ||
    (Array.isArray(user.roles) && user.roles.includes('owner'))
  );
}

export function hasOtherActiveOwner(
  allUsers: Array<Record<string, any>>,
  excludeUserId: string
): boolean {
  return (allUsers || []).some(
    (u) => u && String(u.id || '') !== String(excludeUserId) && isActiveOwnerRecord(u)
  );
}

export async function guardSelfDeletionOrOwnerLockout(params: {
  action: 'DELETE' | 'UPDATE';
  collection: 'users' | 'employees';
  targetId: string;
  authUser: UserProfile;
  existingTarget: Record<string, any> | null;
  nextTarget?: Record<string, any> | null;
  ydb: any;
}): Promise<{ ok: true } | { ok: false; statusCode: number; code: string; error: string }> {
  const { action, collection, targetId, authUser, existingTarget, nextTarget, ydb } = params;

  if (action === 'DELETE') {
    if (String(targetId) === String(authUser.id)) {
      return {
        ok: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        error: 'Cannot delete self (удаление собственной учётной записи запрещено)',
      };
    }

    if (collection === 'employees') {
      const isOwnEmployeeCard =
        (authUser.assignedEmployeeId && String(targetId) === String(authUser.assignedEmployeeId)) ||
        (existingTarget?.userId && String(existingTarget.userId) === String(authUser.id)) ||
        (existingTarget?.email &&
          authUser.email &&
          String(existingTarget.email).trim().toLowerCase() === String(authUser.email).trim().toLowerCase());

      if (isOwnEmployeeCard) {
        return {
          ok: false,
          statusCode: 403,
          code: 'FORBIDDEN',
          error: 'Cannot delete self (удаление собственной карточки сотрудника запрещено)',
        };
      }
    }

    if (collection === 'users' && isActiveOwnerRecord(existingTarget)) {
      const allUsers = await ydb.scanAll('users', 500).catch(() => []);
      if (!hasOtherActiveOwner(allUsers, String(existingTarget?.id || targetId))) {
        return {
          ok: false,
          statusCode: 409,
          code: 'OWNER_LOCKOUT_PREVENTED',
          error: 'Нельзя удалить последнего активного владельца платформы. Сначала назначьте другого владельца.',
        };
      }
    }

    if (collection === 'employees' && existingTarget) {
      const allUsers = await ydb.scanAll('users', 500).catch(() => []);
      const empEmail = String(existingTarget.email || '').trim().toLowerCase();
      const linkedUser = (allUsers || []).find(
        (u: any) =>
          u &&
          ((existingTarget.userId && u.id === existingTarget.userId) ||
            (empEmail && String(u.email || '').trim().toLowerCase() === empEmail))
      );
      if (
        linkedUser &&
        isActiveOwnerRecord(linkedUser) &&
        !hasOtherActiveOwner(allUsers, String(linkedUser.id))
      ) {
        return {
          ok: false,
          statusCode: 409,
          code: 'OWNER_LOCKOUT_PREVENTED',
          error: 'Нельзя удалить профиль последнего активного владельца платформы.',
        };
      }
    }

    return { ok: true };
  }

  if (action === 'UPDATE' && collection === 'users') {
    if (isActiveOwnerRecord(existingTarget) && nextTarget) {
      const nextRoleStripsOwner = nextTarget.role !== undefined && nextTarget.role !== 'owner';
      const nextRolesStripsOwner = Array.isArray(nextTarget.roles) && !nextTarget.roles.includes('owner');
      const nextBlocksOwner = nextTarget.blocked === true || nextTarget.isBlocked === true;

      if (nextRoleStripsOwner || nextRolesStripsOwner || nextBlocksOwner) {
        const allUsers = await ydb.scanAll('users', 500).catch(() => []);
        if (!hasOtherActiveOwner(allUsers, String(existingTarget?.id || targetId))) {
          return {
            ok: false,
            statusCode: 409,
            code: 'OWNER_LOCKOUT_PREVENTED',
            error: 'Нельзя снять роль владельца или заблокировать последнего активного владельца платформы.',
          };
        }
      }
    }
  }

  return { ok: true };
}
