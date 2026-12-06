import { isEmployeeAssignedToRecord } from './rbac.js';

const PUBLIC_LOT_ALLOWLIST = [
  'id',
  'lotCode',
  'status',
  'dealTrack',
  'city',
  'district',
  'complexName',
  'developerName',
  'rooms',
  'roomsCount',
  'areaM2',
  'area',
  'totalFloors',
  'floorRange',
  'deliveryDate',
  'deadline',
  'metroStation',
  'metroTimeMinutes',
  'metroTransportType',
  'imageUrl',
  'thumbnailUrl',
  'images',
  'photos',
  'photoUrls',
  'floorPlanUrl',
  'isVerified',
  'legalVerifiedAt',
  'headline',
  'description',
  'highlights',
  'todayDeveloperPrice',
  'discountPercent',
  'savingsPercent',
  'developerConsentPolicy',
  'developerConsentFeeRub',
  'publishedAt',
  'createdAt',
] as const;

const DRAFT_OR_USER_PATH_RE =
  /\/drafts\/|^drafts\/|photos\/drafts\/|documents\/drafts\/|\/draft-[a-z0-9_-]+|\/usr-[a-z0-9_-]+/i;

export function sanitizePublicPhotoUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (DRAFT_OR_USER_PATH_RE.test(trimmed)) return undefined;
  return trimmed;
}

export function sanitizePublicPhotoArray(arr: unknown): string[] | undefined {
  if (!Array.isArray(arr)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const clean = sanitizePublicPhotoUrl(item);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function roundGeoCoord(val: unknown): number | undefined {
  if (val === null || val === undefined || val === '') return undefined;
  const num = Number(val);
  if (!Number.isFinite(num)) return undefined;
  return Math.round(num * 100) / 100;
}

function sanitizeDropConfigForPublic(dropConfig: any): Record<string, any> | undefined {
  if (!dropConfig || typeof dropConfig !== 'object') return undefined;
  return {
    mode: dropConfig.mode,
    waveStatus: dropConfig.waveStatus,
    goldExclusiveUntil: dropConfig.goldExclusiveUntil,
    closesAt: dropConfig.closesAt,
    maxApplicationsCap: dropConfig.maxApplicationsCap,
    currentValidApplications: dropConfig.currentValidApplications,
  };
}

/**
 * Strict allowlist projector for public/unauthenticated & non-participating buyer views.
 * Never exposes seller PII, broker commissions, buyer identities, exact address, or internal logs.
 */
export function toPublicLotDto(lot: Record<string, any>): Record<string, any> {
  if (!lot || typeof lot !== 'object') return {};
  const dto: Record<string, any> = {};

  for (const key of PUBLIC_LOT_ALLOWLIST) {
    if (lot[key] !== undefined) {
      dto[key] = lot[key];
    }
  }

  // Fallback mapping for normalized public metro/developer/deadline aliases if primary missing
  if (dto.developerName === undefined && lot.developer !== undefined) {
    dto.developerName = lot.developer;
  }
  if (dto.areaM2 === undefined && lot.area !== undefined) {
    dto.areaM2 = lot.area;
  }
  if (dto.area === undefined && lot.areaM2 !== undefined) {
    dto.area = lot.areaM2;
  }
  if (dto.deliveryDate === undefined && lot.deadline !== undefined) {
    dto.deliveryDate = lot.deadline;
  }
  if (dto.deadline === undefined && lot.deliveryDate !== undefined) {
    dto.deadline = lot.deliveryDate;
  }
  if (dto.metroStation === undefined) {
    const firstMetro = Array.isArray(lot.metroStations) ? lot.metroStations[0] : undefined;
    const mName = lot.metro || firstMetro?.name;
    if (mName !== undefined) dto.metroStation = mName;
  }

  // Include exact floor ONLY if explicitly marked hideExactFloor === false
  if (lot.hideExactFloor === false && lot.floor !== undefined) {
    dto.floor = lot.floor;
  }

  // Round geo coordinates to 2 decimal places (~1.1km precision)
  const rawLat = lot.geoLat ?? lot.coordinates?.lat;
  const rawLon = lot.geoLon ?? lot.coordinates?.lng ?? lot.coordinates?.lon;
  const lat = roundGeoCoord(rawLat);
  const lon = roundGeoCoord(rawLon);
  if (lat !== undefined) dto.geoLat = lat;
  if (lon !== undefined) dto.geoLon = lon;

  // Sanitized dropConfig summary only
  const cleanDrop = sanitizeDropConfigForPublic(lot.dropConfig);
  if (cleanDrop) {
    dto.dropConfig = cleanDrop;
  }

  // Sanitize public photo URLs (strip draft S3 paths / user IDs)
  const cleanImageUrl = sanitizePublicPhotoUrl(dto.imageUrl);
  if (cleanImageUrl) dto.imageUrl = cleanImageUrl;
  else delete dto.imageUrl;

  const cleanThumbUrl = sanitizePublicPhotoUrl(dto.thumbnailUrl);
  if (cleanThumbUrl) dto.thumbnailUrl = cleanThumbUrl;
  else delete dto.thumbnailUrl;

  const cleanFloorPlanUrl = sanitizePublicPhotoUrl(dto.floorPlanUrl);
  if (cleanFloorPlanUrl) dto.floorPlanUrl = cleanFloorPlanUrl;
  else delete dto.floorPlanUrl;

  const cleanImages = sanitizePublicPhotoArray(dto.images);
  if (cleanImages !== undefined) dto.images = cleanImages;

  const cleanPhotos = sanitizePublicPhotoArray(dto.photos);
  if (cleanPhotos !== undefined) dto.photos = cleanPhotos;

  const cleanPhotoUrls = sanitizePublicPhotoArray(dto.photoUrls);
  if (cleanPhotoUrls !== undefined) dto.photoUrls = cleanPhotoUrls;

  if (!dto.imageUrl) {
    const firstSafe = dto.images?.[0] || dto.photos?.[0] || dto.photoUrls?.[0];
    if (firstSafe) dto.imageUrl = firstSafe;
  }

  // Server-computed non-sensitive placeholder flag & public reference display price
  const rawDdu = Number(lot.dduContractPrice || 0);
  const rawCash = Number(lot.cashPaidBySeller || 0);
  const rawToday = Number(lot.todayDeveloperPrice || 0);
  dto.isPlaceholder = rawDdu <= 0 && rawCash <= 0;
  if (rawToday > 0) {
    dto.publicPrice = rawToday;
  }

  // Defense-in-depth: never leak internal seller financials in public catalog DTOs
  delete dto.dduContractPrice;
  delete dto.cashPaidBySeller;
  delete dto.remainingInstallmentDebt;

  return dto;
}

/**
 * Role- & party-scoped Lot DTO projector.
 */
export function toScopedLotDto(
  lot: Record<string, any>,
  authUser: { id?: string; userId?: string; role?: string; assignedEmployeeId?: string; email?: string } | null | undefined,
  options?: { isVerifiedWinner?: boolean }
): Record<string, any> | null {
  if (!lot || typeof lot !== 'object') return null;

  if (authUser?.role === 'owner') {
    return lot;
  }

  if (authUser?.role === 'employee') {
    return isEmployeeAssignedToRecord(authUser, lot) ? lot : null;
  }

  const uid = authUser?.id || authUser?.userId;
  const userEmail = authUser?.email?.trim().toLowerCase();

  const isSeller = Boolean(
    uid &&
      (lot.sellerId === uid ||
        lot.sellerUserId === uid ||
        lot.ownerId === uid ||
        (userEmail && lot.sellerEmail && String(lot.sellerEmail).trim().toLowerCase() === userEmail))
  );

  if (isSeller) {
    const sellerDto = { ...lot };
    delete sellerDto.buyerName;
    delete sellerDto.buyerUserId;
    delete sellerDto.buyerId;
    delete sellerDto.buyerEmail;
    delete sellerDto.buyerPhone;
    delete sellerDto.competingBuyers;
    delete sellerDto.applications;
    delete sellerDto.bids;
    delete sellerDto.partnerId;
    delete sellerDto.partnerRefCode;
    delete sellerDto.partnerRewardRub;
    delete sellerDto.referredByPartnerId;
    delete sellerDto.referredByPartnerCode;
    delete sellerDto.createdBy;
    delete sellerDto.ownerDossier;
    return sellerDto;
  }

  const isWinnerBuyer = Boolean(
    options?.isVerifiedWinner ||
      (uid && (lot.buyerId === uid || lot.buyerUserId === uid))
  );

  if (isWinnerBuyer) {
    const buyerDto = { ...lot };
    delete buyerDto.sellerName;
    delete buyerDto.sellerPhone;
    delete buyerDto.sellerEmail;
    delete buyerDto.sellerInn;
    delete buyerDto.sellerBanks;
    delete buyerDto.sellerUserId;
    delete buyerDto.sellerId;
    delete buyerDto.ownerId;
    delete buyerDto.createdBy;
    delete buyerDto.ownerDossier;
    delete buyerDto.partnerId;
    delete buyerDto.partnerRefCode;
    delete buyerDto.partnerRewardRub;
    delete buyerDto.referredByPartnerId;
    delete buyerDto.referredByPartnerCode;
    delete buyerDto.curatorOperationsLog;
    delete buyerDto.legalRadarChecks;
    return buyerDto;
  }

  return toPublicLotDto(lot);
}

export function maskPersonNameInitial(fullName?: string): string {
  const clean = String(fullName || '').trim();
  if (!clean) return 'Покупатель';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[1][0].toUpperCase()}.`;
}

/**
 * Role- & party-scoped Deal DTO projector (BUG-214).
 */
export function toScopedDealDto(
  deal: Record<string, any>,
  authUser: { id?: string; userId?: string; role?: string; assignedEmployeeId?: string; email?: string } | null | undefined,
  linkedLot?: Record<string, any> | null
): Record<string, any> | null {
  if (!deal || typeof deal !== 'object') return null;

  if (authUser?.role === 'owner') {
    return deal;
  }

  if (authUser?.role === 'employee') {
    const assigned =
      isEmployeeAssignedToRecord(authUser, deal) ||
      isEmployeeAssignedToRecord(authUser, linkedLot);
    return assigned ? deal : null;
  }

  const uid = authUser?.id || authUser?.userId;
  if (!uid) return null;

  const isSeller = deal.sellerId === uid || deal.sellerUserId === uid;
  const isBuyer = deal.buyerId === uid || deal.buyerUserId === uid;

  if (!isSeller && !isBuyer) {
    return null;
  }

  const scoped = { ...deal };

  // Never expose internal broker commissions, matching analytics, or generic PII to either client party
  delete scoped.partnerId;
  delete scoped.partnerRefCode;
  delete scoped.partnerRewardRub;
  delete scoped.referredByPartnerId;
  delete scoped.referredByPartnerCode;
  delete scoped.partnerPayoutStatus;
  delete scoped.userId;
  delete scoped.uid;
  delete scoped.ownerId;
  delete scoped.createdBy;
  delete scoped.clientName;
  delete scoped.phone;
  delete scoped.email;
  delete scoped.clientPhone;
  delete scoped.clientEmail;

  if (scoped.escrowWorkflow && typeof scoped.escrowWorkflow === 'object') {
    const ew = { ...scoped.escrowWorkflow };
    delete ew.platformFeeRub;
    delete ew.sellerName;
    delete ew.buyerName;
    delete ew.sellerPhone;
    delete ew.buyerPhone;
    delete ew.sellerEmail;
    delete ew.buyerEmail;
    delete ew.clientName;
    delete ew.phone;
    delete ew.email;
    delete ew.userId;
    scoped.escrowWorkflow = ew;
  }

  if (isSeller && !isBuyer) {
    scoped.buyerName = 'Покупатель (верифицирован)';
    delete scoped.buyerUserId;
    delete scoped.buyerId;
    delete scoped.buyerPhone;
    delete scoped.buyerEmail;
    delete scoped.buyerClientCode;
    delete scoped.commissionBaseRub;
    delete scoped.platformCommissionRub;
    delete scoped.efrsbClear;
    delete scoped.fsspClear;
    delete scoped.matchingCandidatesCount;
  } else if (isBuyer && !isSeller) {
    scoped.sellerName = 'Продавец (верифицирован)';
    delete scoped.sellerUserId;
    delete scoped.sellerId;
    delete scoped.sellerPhone;
    delete scoped.sellerEmail;
    delete scoped.sellerInn;
    delete scoped.sellerClientCode;
    delete scoped.commissionBaseRub;
    delete scoped.platformCommissionRub;
  }

  return scoped;
}

/**
 * Public-safe Curator DTO projector (BUG-327).
 * Unauthenticated or unlinked callers only see { id, name, roleTitle, avatarUrl }.
 */
export function toPublicCuratorDto(
  curator: Record<string, any>,
  options?: { isStaff?: boolean; isAssignedParty?: boolean }
): Record<string, any> {
  if (!curator || typeof curator !== 'object') return {};

  const publicBase = {
    id: curator.id,
    ...(curator.userId ? { userId: curator.userId } : {}),
    ...(curator.employeeId ? { employeeId: curator.employeeId } : {}),
    name: curator.name,
    roleTitle: curator.roleTitle || curator.role || 'Куратор сделок',
    avatarUrl: curator.avatarUrl || curator.photoUrl || '',
  };

  if (options?.isStaff) {
    return {
      ...publicBase,
      role: curator.role,
      phone: curator.phone || '',
      telegram: curator.telegram || '',
      whatsapp: curator.whatsapp || '',
      maxProfile: curator.maxProfile || '',
      photoUrl: curator.photoUrl || publicBase.avatarUrl,
      bio: curator.bio || '',
      status: curator.status || 'active',
      userId: curator.userId,
      email: curator.email,
      permissions: curator.permissions,
      isOwner: Boolean(curator.isOwner),
    };
  }

  if (options?.isAssignedParty) {
    return {
      ...publicBase,
      role: curator.role,
      phone: curator.phone || '',
      telegram: curator.telegram || '',
      whatsapp: curator.whatsapp || '',
      maxProfile: curator.maxProfile || '',
      photoUrl: curator.photoUrl || publicBase.avatarUrl,
      bio: curator.bio || '',
      status: curator.status || 'active',
    };
  }

  return publicBase;
}

const BLOCKED_PLATFORM_SETTING_IDS = new Set([
  'ai_lab_config',
  'ai_rag_index_meta',
  'eiszh_sync_meta',
  'datalens_export_meta',
]);

const ALLOWED_PUBLIC_PLATFORM_SETTING_IDS = new Set([
  'public_channels',
  'public_ui_toggles',
  'ui_toggles',
  'platform_public_config',
]);

/**
 * Guards platform_settings entries from leaking internal AI Lab / sync metadata to non-owners (BUG-328).
 */
export function toPublicPlatformSettingsDto(
  item: Record<string, any> | null | undefined,
  isOwner = false
): Record<string, any> | null {
  if (!item || typeof item !== 'object') return null;
  if (isOwner) return item;

  const key = String(item.id || '').trim();
  if (!key) return null;
  if (BLOCKED_PLATFORM_SETTING_IDS.has(key) || key.startsWith('ai_') || key.endsWith('_meta')) {
    return null;
  }
  if (ALLOWED_PUBLIC_PLATFORM_SETTING_IDS.has(key)) {
    return item;
  }
  return null;
}
