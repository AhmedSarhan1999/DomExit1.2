import { Lot, DealTrack, SellerExitRequest, RussianCityCode } from '../types';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { AuditLogsRepository } from '../dal/repositories/AuditLogsRepository';
import { getRegionByCode, getDistrictGeo } from '../data/russianGeography';
import { DevelopersRepository, PARTNER_BANKS } from '../dal/repositories/DevelopersRepository';
import { MarketSettingsRepository } from '../dal/repositories/MarketSettingsRepository';
import { PartnersRepository } from '../dal/repositories/PartnersRepository';
import { PartnerRequestsRepository } from '../dal/repositories/PartnerRequestsRepository';
import { apiClient } from './apiClient';
import { swrCache } from '../dal/cache/SWRCache';
import { createInitialLegalAuditAxes } from '../data/legalAuditAxes';
import { createInitialCheckpoints } from '../components/admin/legal-audit/legalAuditConstants';

function maskFullName152Fz(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Дольщик 214-ФЗ';
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} ${parts[1][0]}.`;
  return `${parts[0]} ${parts[1]} ${parts[2][0]}.`;
}

function maskPhone152Fz(phone: string): string {
  if (!phone) return '+7 (999) ***-**-**';
  const clean = phone.replace(/[^\d+]/g, '');
  if (clean.length < 11) return '+7 (***) ***-**-**';
  return `+7 (${clean.slice(1, 4)}) ***-**-${clean.slice(-2)}`;
}

export interface CreatePropertyAndDealPayload {
  uid: string;
  clientCode?: string;
  draftLotCode?: string;
  sellerName: string;
  sellerPhone: string;
  sellerInn?: string;
  city: RussianCityCode;
  district: string;
  streetAddress?: string;
  metroName?: string;
  metroTime?: number | string;
  metroTransport?: 'walk' | 'transport';
  coordinates?: { lat: number; lng: number };
  todayDeveloperPrice?: number;
  complexName: string;
  developer: string;
  developerInn?: string;
  dduNumber: string;
  areaM2: number;
  rooms: string;
  floor: number;
  totalFloors: number;
  ceilingHeightM?: number;
  contractPriceRub: number;
  paidAmountRub: number;
  exitRoute: 'ddu_assignment' | 'fast_cash' | 'trade_in_6';
  isNegotiable?: boolean;
  sellerBanks?: string[];
  documentIds?: string[];
  photos?: string[];
  sellerUploadedPhotos?: string[];
  matCapitalUsed?: boolean;
  dealTrack?: 'ddu_cession' | 'secondary_dkp';
  referredByPartnerCode?: string;
  preliminaryReferralId?: string;
  deliveryDate?: string;
  deliveryYear?: number;
  finishing?: string;
  idempotencyKey?: string;
}

export class PropertyLifecycleService {
  private static inFlightCreations = new Map<
    string,
    Promise<{ lot: Lot; deal: DealTrack; request: SellerExitRequest }>
  >();

  /**
   * Deterministic 1:1 Canonical Creation:
   * - lot.id === lotCode (e.g. "U-93579")
   * - deal.id === "DEAL-" + lotCode (e.g. "DEAL-U-93579")
   * - deal.dealId === "DEAL-" + lotCode
   * - deal.lotId === lotCode
   * - deal.lotCode === lotCode
   * - request.id === "sreq-" + lotCode
   *
   * Atomically writes to lots, deals, and seller_requests. Rolls back completely on failure.
   */
  static async createPropertyAndDeal(payload: CreatePropertyAndDealPayload): Promise<{
    lot: Lot;
    deal: DealTrack;
    request: SellerExitRequest;
  }> {
    const rawDraft = payload.draftLotCode?.trim().toUpperCase() || '';
    if (rawDraft && this.inFlightCreations.has(rawDraft)) {
      return this.inFlightCreations.get(rawDraft)!;
    }

    const run = this._createPropertyAndDealInternal(payload);
    if (rawDraft) {
      this.inFlightCreations.set(rawDraft, run);
      run.finally(() => {
        this.inFlightCreations.delete(rawDraft);
      }).catch(() => {});
    }
    return run;
  }

  private static async _createPropertyAndDealInternal(payload: CreatePropertyAndDealPayload): Promise<{
    lot: Lot;
    deal: DealTrack;
    request: SellerExitRequest;
  }> {
    const nowIso = new Date().toISOString();

    // 1. Generate Canonical Deterministic lotCode
    const numericSuffix =
      payload.draftLotCode?.replace(/[^0-9]/g, '') ||
      String(Math.floor(12000 + Math.random() * 87000));
    const lotCode = payload.draftLotCode?.toUpperCase().startsWith('U-')
      ? payload.draftLotCode.toUpperCase()
      : `U-${numericSuffix}`;
    const lotId = lotCode;
    const dealId = `DEAL-${lotCode}`;
    const sreqId = `sreq-${lotCode}`;

    const remainingDebtRub = Math.max(0, payload.contractPriceRub - payload.paidAmountRub);
    const marketSettings = MarketSettingsRepository.getSync();
    const dynamicCommissionPercent = marketSettings?.buyerCommissionPercent ?? 2.5;
    const dynamicPenaltyPercent = marketSettings?.developerPenaltyPercent ?? 15.0;

    const todayDeveloperPrice =
      payload.todayDeveloperPrice && payload.todayDeveloperPrice > payload.contractPriceRub
        ? payload.todayDeveloperPrice
        : Math.round(payload.contractPriceRub * 1.24);
    const serviceCommissionRub = Math.round(payload.contractPriceRub * (dynamicCommissionPercent / 100));
    const quarterlyInstallment = Math.max(95000, Math.round(remainingDebtRub / 24));

    const region = getRegionByCode(payload.city);
    const districtGeo = getDistrictGeo(payload.city, payload.district);
    const minFloor = Math.max(1, payload.floor - 1);
    const maxFloor = Math.min(Math.max(payload.totalFloors, payload.floor + 1), payload.floor + 2);

    const isAccreditedDev = await DevelopersRepository.isDeveloperAccredited(payload.developer);
    const lotTags: string[] = [
      region.shortLabelRu,
      payload.exitRoute === 'fast_cash' ? 'Срочный выход' : 'Переуступка 214-ФЗ',
      'Эскроу Сбербанк',
    ];
    if (!isAccreditedDev) {
      lotTags.push('Ожидает аккредитации банков');
    }

    const streetAddress = payload.streetAddress?.trim() || '';

    let metroStations: Array<{ name: string; travelTimeText: string; mode: 'walk' | 'drive'; lineColor?: string }> = [];
    if (payload.metroName && payload.metroName.trim()) {
      const cleanStationName = payload.metroName.trim().replace(/^м\.\s*/i, '').replace(/^метро\s*/i, '');
      const travelTimeNum = Number(payload.metroTime) || 10;
      const isWalk = payload.metroTransport !== 'transport';
      metroStations = [
        {
          name: cleanStationName,
          travelTimeText: `${travelTimeNum} мин. ${isWalk ? 'пешком' : 'транспортом'}`,
          mode: isWalk ? ('walk' as const) : ('drive' as const),
          lineColor: payload.city === 'msk' ? '#ED1B35' : '#0078C9',
        },
      ];
    } else if (districtGeo.metroStations && districtGeo.metroStations.length > 0) {
      metroStations = districtGeo.metroStations;
    }

    const coordinates =
      payload.coordinates && payload.coordinates.lat && payload.coordinates.lng
        ? payload.coordinates
        : {
            lat: Number((districtGeo.coordinates.lat + 0.0012).toFixed(5)),
            lng: Number((districtGeo.coordinates.lng + 0.0015).toFixed(5)),
          };

    const userPhotos =
      payload.sellerUploadedPhotos && payload.sellerUploadedPhotos.length > 0
        ? payload.sellerUploadedPhotos
        : payload.photos && payload.photos.length > 0
        ? payload.photos
        : [];

    const lot: Lot = {
      id: lotId,
      lotCode,
      complexName: payload.complexName.startsWith('ЖК')
        ? payload.complexName
        : `ЖК «${payload.complexName}»`,
      developer: payload.developer,
      developerInn: payload.developerInn,
      developerAccreditationStatus: isAccreditedDev ? 'accredited' : 'pending_bank_accreditation',
      publishedAt: nowIso,
      viewsCount: 1,
      favoritesCount: 0,
      city: payload.city,
      district: payload.district || districtGeo.nameRu,
      streetAddress,
      areaM2: payload.areaM2,
      rooms: payload.rooms,
      floor: payload.floor,
      totalFloors: Math.max(payload.totalFloors, payload.floor),
      ceilingHeightM:
        payload.ceilingHeightM ||
        (payload.contractPriceRub / Math.max(payload.areaM2, 25) > 310000 ? 3.05 : 2.78),
      districtAvgPricePerM2: districtGeo.avgMarketPricePerM2,
      coordinates,
      metroStations,
      deliveryDate: payload.deliveryDate || `4 кв. ${payload.deliveryYear || 2026} г.`,
      deliveryYear: payload.deliveryYear || 2026,
      finishing: payload.finishing || 'clean',
      imageUrl: '',
      images: [],
      galleryImages: [],
      sellerUploadedPhotos: userPhotos,
      sellerSubmittedImages: userPhotos,
      approvedGalleryImages: [],
      constructionReadinessPercent: 80,
      dduContractPrice: payload.contractPriceRub,
      cashPaidBySeller: payload.paidAmountRub,
      remainingInstallmentDebt: remainingDebtRub,
      todayDeveloperPrice,
      installmentQuarterlyPayment: quarterlyInstallment,
      serviceCommissionRate: 2.5,
      serviceCommissionRub,
      dealTrack: payload.dealTrack || 'ddu_cession',
      isVerified: false,
      isUrgentExit: payload.exitRoute === 'fast_cash',
      isNegotiable: payload.isNegotiable || false,
      sellerBanks: payload.sellerBanks,
      isFeatured: false,
      isPublished: false,
      escrowBank: 'Сбербанк',
      tags: lotTags,
      status: 'draft',
      currentStage: 0,
      approvalStatus: 'pending_curator_assignment',
      sellerUserId: payload.uid,
      sellerClientCode: payload.clientCode,
      sellerInn: payload.sellerInn,
      sellerName: payload.sellerName,
      sellerPhone: payload.sellerPhone,
      referredByPartnerCode: payload.referredByPartnerCode,
      documentIds: payload.documentIds || [],
      legalAuditAxes: createInitialLegalAuditAxes(),
      legalAuditCheckpoints: createInitialCheckpoints(),
      legalPassport: {
        passedChecksCount: 0,
        totalChecksCount: 5,
        antiBankruptcyIndex: 0,
        maternalCapitalUsed: Boolean(payload.matCapitalUsed),
        spousalConsentNotarized: false,
        fsspDebtRub: 0,
        efrsbBankruptcyStatus: 'pending',
        nbkiScore: 0,
        pdnPercent: 0,
        developerConsentObtained: false,
        rosreestrEsignSpeedHours: 48,
      },
      ownerDossier: {
        fullNameMasked: maskFullName152Fz(payload.sellerName),
        phoneMasked: maskPhone152Fz(payload.sellerPhone),
        dduNumber: payload.dduNumber,
        apartmentNumber: 'Скрыто до аккредитива (152-ФЗ)',
        hideExactFloor: true,
        floorRangeDisplay: `${minFloor}–${maxFloor} этаж`,
      },
      curator: undefined,
    };

    const request: SellerExitRequest = {
      id: sreqId,
      uid: payload.uid,
      clientCode: payload.clientCode || '',
      lotId,
      lotCode,
      dealId,
      timestamp: nowIso,
      sellerName: payload.sellerName,
      sellerPhone: payload.sellerPhone,
      sellerInn: payload.sellerInn || '',
      city: payload.city,
      district: lot.district,
      streetAddress: lot.streetAddress,
      metroName: payload.metroName,
      metroTime: payload.metroTime,
      metroTransport: payload.metroTransport,
      coordinates: lot.coordinates,
      todayDeveloperPrice: lot.todayDeveloperPrice,
      deliveryDate: lot.deliveryDate,
      finishing: lot.finishing,
      ceilingHeightM: lot.ceilingHeightM,
      photos: userPhotos,
      sellerUploadedPhotos: userPhotos,
      matCapitalUsed: Boolean(payload.matCapitalUsed),
      complexName: lot.complexName,
      developer: payload.developer,
      developerInn: payload.developerInn,
      dduNumber: payload.dduNumber,
      areaM2: payload.areaM2,
      rooms: payload.rooms,
      floor: payload.floor,
      totalFloors: lot.totalFloors,
      contractPriceRub: payload.contractPriceRub,
      paidAmountRub: payload.paidAmountRub,
      remainingDebtRub,
      exitRoute: payload.exitRoute,
      dealTrack: payload.dealTrack || 'ddu_cession',
      isNegotiable: payload.isNegotiable || false,
      sellerBanks: payload.sellerBanks,
      documentIds: payload.documentIds || [],
      status: 'pending_owner_review',
      referredByPartnerCode: payload.referredByPartnerCode,
    };

    const deal: DealTrack = {
      id: dealId,
      dealId,
      lotId,
      lotCode,
      lotTitle: `${lot.complexName} — ${payload.areaM2} м²`,
      complexName: lot.complexName,
      developer: payload.developer,
      city: payload.city,
      district: lot.district,
      sellerName: payload.sellerName,
      sellerUserId: payload.uid,
      sellerClientCode: payload.clientCode,
      partnerRefCode: payload.referredByPartnerCode,
      partnerRewardRub: payload.referredByPartnerCode ? 30000 : undefined,
      partnerPayoutStatus: payload.referredByPartnerCode ? 'pending' : undefined,
      route: payload.exitRoute,
      dealTrack: payload.dealTrack || 'ddu_cession',
      stage: 'initial_audit',
      daysLeft: 14,
      sellerReturnRub: payload.paidAmountRub,
      discountRub: Math.max(500000, todayDeveloperPrice - payload.contractPriceRub),
      fsspClear: false,
      efrsbClear: false,
      matchingCandidatesCount: 0,
      clientName: maskFullName152Fz(payload.sellerName),
      curatorName: 'Ожидает назначения куратора',
      createdDate: nowIso.split('T')[0],
      updatedDate: nowIso.split('T')[0],
      escrowWorkflow: {
        step: 'curator_review',
        bankName: 'Сбербанк',
        escrowAccountNumber: '',
        depositedAmountRub: 0,
        signingProofPhotos: [],
        signingProofVideos: [],
      },
    };

    // 2. Atomic Persistence via strict POST (BUG-500, BUG-514) with Rollback Guard
    let savedLot: Lot = lot;
    try {
      savedLot = await DatabaseGateway.create<Lot>(
        'lots',
        lot,
        payload.idempotencyKey ? { idempotencyKey: `${payload.idempotencyKey}-lot` } : undefined
      );
    } catch (lotErr: any) {
      console.error('[PropertyLifecycleService] Failed to save lot:', lotErr);
      throw new Error(`Ошибка создания лота: ${lotErr.message || 'Сбой базы данных'}`);
    }

    const persistedLotId = savedLot.id || lot.id;
    const persistedLotCode = savedLot.lotCode || lot.lotCode;
    const syncedDeal: DealTrack = {
      ...deal,
      id: `DEAL-${persistedLotCode}`,
      dealId: `DEAL-${persistedLotCode}`,
      lotId: persistedLotId,
      lotCode: persistedLotCode,
    };
    const syncedRequest: SellerExitRequest = {
      ...request,
      id: `sreq-${persistedLotCode}`,
      lotId: persistedLotId,
      lotCode: persistedLotCode,
      dealId: syncedDeal.dealId,
    };

    try {
      await DatabaseGateway.create<DealTrack>(
        'deals',
        syncedDeal,
        payload.idempotencyKey ? { idempotencyKey: `${payload.idempotencyKey}-deal` } : undefined
      );
    } catch (dealErr: any) {
      console.error('[PropertyLifecycleService] Failed to save deal, rolling back lot:', dealErr);
      try {
        await DatabaseGateway.remove('lots', persistedLotId);
      } catch {}
      throw new Error(`Ошибка создания сделки: ${dealErr.message || 'Сбой базы данных'}`);
    }

    try {
      await DatabaseGateway.create<SellerExitRequest>(
        'seller_requests',
        syncedRequest,
        payload.idempotencyKey ? { idempotencyKey: `${payload.idempotencyKey}-sreq` } : undefined
      );
    } catch (reqErr: any) {
      console.error('[PropertyLifecycleService] Failed to save seller_requests, rolling back deal and lot:', reqErr);
      try {
        await DatabaseGateway.remove('deals', syncedDeal.dealId);
      } catch {}
      try {
        await DatabaseGateway.remove('lots', persistedLotId);
      } catch {}
      throw new Error(`Ошибка регистрации заявки продавца: ${reqErr?.message || 'Сбой базы данных'}`);
    }

    if (payload.referredByPartnerCode) {
      try {
        await PartnersRepository.recordReferral(payload.referredByPartnerCode, 30000);
      } catch {}
    }
    if (payload.preliminaryReferralId) {
      try {
        await PartnerRequestsRepository.completeByClient(
          payload.preliminaryReferralId,
          lotId,
          lotCode,
          dealId
        );
      } catch {}
    }

    try {
      await AuditLogsRepository.addLog({
        lotCode,
        dealId,
        operatorId: payload.uid,
        operatorName: `${payload.sellerName} (${payload.clientCode || 'DEX-CLIENT'})`,
        operatorRole: 'client',
        actionType: 'seller_request_submitted',
        title: `Подана заявка продавца #${lotCode} (${lot.complexName})`,
        description: `Регион: ${region.shortLabelRu}, ${lot.district}. Возврат: ${payload.paidAmountRub.toLocaleString('ru-RU')} ₽. Документов: ${(payload.documentIds || []).length}.`,
      });
    } catch {}

    return { lot: savedLot, deal: syncedDeal, request: syncedRequest };
  }

  /**
   * Cascade deletes a property and every related record across all collections:
   * - lots
   * - deals
   * - seller_requests
   * - candidates / buyer_applications
   * - documents_vault
   * - deal_messages / curator_messages
   * - developer_accreditation_requests
   * - bank_special_approvals
   *
   * Also wipes out local browser caches so the entity never re-appears on refresh (F5).
   */
  static async deletePropertyCascade(
    lotIdOrCode: string,
    operatorName: string = 'Владелец платформы'
  ): Promise<boolean> {
    if (!lotIdOrCode) return false;
    const cleanCode = lotIdOrCode.trim().toUpperCase();
    const numericSuffix = cleanCode.replace(/[^0-9]/g, '');
    const canonicalLotCode = cleanCode.startsWith('U-') ? cleanCode : `U-${numericSuffix}`;
    const expectedDealId = `DEAL-${canonicalLotCode}`;

    // 1. Call secure server-side cascade delete endpoint (deletes YDB records + physical S3 objects)
    try {
      await apiClient.delete(`/api/lots/${encodeURIComponent(canonicalLotCode)}/cascade`);
    } catch (err: any) {
      console.warn('[PropertyLifecycleService] Server cascade delete endpoint fallback:', err.message);
      // Fallback direct cleanup if needed
      try {
        await DatabaseGateway.remove('lots', canonicalLotCode);
        await DatabaseGateway.remove('deals', expectedDealId);
        await DatabaseGateway.remove('seller_requests', `sreq-${canonicalLotCode}`);
      } catch {}
    }

    // 2. Invalidate SWR Cache completely across all related collections
    const collectionsToInvalidate = [
      'lots',
      'deals',
      'seller_requests',
      'buyer_applications',
      'candidates',
      'documents_vault',
      'curator_messages',
      'deal_messages',
    ];
    for (const col of collectionsToInvalidate) {
      swrCache.invalidatePrefix(`getAll:${col}`);
      swrCache.invalidatePrefix(`getById:${col}`);
    }

    // 3. Clear any legacy localStorage cache keys
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        for (const col of collectionsToInvalidate) {
          window.localStorage.removeItem(`domexit_ydb_${col}`);
          window.localStorage.removeItem(`domexit_cache_${col}`);
          window.localStorage.removeItem(`domexit_${col}`);
        }
      } catch {}
    }

    // 4. Dispatch global synchronizing event for UI reactivity
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('domexit:dal_updated', {
          detail: {
            collectionName: 'lots',
            baseCollection: 'lots',
            id: canonicalLotCode,
            action: 'cascade_delete',
          },
        })
      );
    }

    // 5. Audit log
    try {
      await AuditLogsRepository.addLog({
        lotCode: canonicalLotCode,
        dealId: expectedDealId,
        operatorName,
        operatorRole: 'owner',
        actionType: 'deal_cancelled_relisted',
        title: `Каскадное удаление объекта #${canonicalLotCode}`,
        description: `Лот, сделка #${expectedDealId}, документы и связанные заявки безвозвратно удалены оператором ${operatorName}.`,
      });
    } catch {}

    return true;
  }
}
