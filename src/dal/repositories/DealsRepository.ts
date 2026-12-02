import { DealTrack } from '../../types';
import { DatabaseGateway } from '../DatabaseGateway';
import { swrCache } from '../cache/SWRCache';
import { apiClient, PaginatedResult } from '../../services/apiClient';
import { LotsRepository } from './LotsRepository';
import { CandidatesRepository } from './CandidatesRepository';
import { AuditLogsRepository } from './AuditLogsRepository';
import { calculateDealFinancials } from '../../utils/dealFinancials';

const COLLECTION = 'deals';

const DEAL_MUTABLE_PUT_KEYS: ReadonlyArray<keyof DealTrack | string> = [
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
  'matchingCandidatesCount',
  'clientName',
  'curatorName',
  'assignedEmployeeId',
  'assignedEmployeeName',
  'assignedCuratorId',
  'assignedCuratorName',
  'updatedDate',
  'rosreestrPackageNumber',
  'escrowNumber',
  'escrowWorkflow',
  'platformFeeConfirmed',
  'actionItems',
  'partnerPayoutStatus',
  'partnerRewardRub',
  'notes',
];

function buildDealUpdatePayload(deal: DealTrack): Record<string, any> {
  const patch: Record<string, any> = {};
  const src = deal as Record<string, any>;
  for (const key of DEAL_MUTABLE_PUT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined) {
      patch[key] = src[key];
    }
  }
  patch.updatedDate = new Date().toISOString().split('T')[0];
  return patch;
}

export class DealsRepository {
  static async getAll(): Promise<DealTrack[]> {
    return DatabaseGateway.getAll<DealTrack>(COLLECTION, []);
  }

  static async getSummary(): Promise<DealTrack[]> {
    try {
      const res = await apiClient.get<{ items?: DealTrack[] }>('/api/data/deals?fields=summary');
      return Array.isArray(res?.items) ? res.items : [];
    } catch {
      return this.getAll();
    }
  }

  static async getPaginated(params: {
    page?: number;
    limit?: number;
    status?: string;
    search?: string;
  } = {}): Promise<PaginatedResult<DealTrack>> {
    return DatabaseGateway.getPaginated<DealTrack>(COLLECTION, {
      ...params,
      limit: params.limit || 25,
    });
  }

  static async getById(dealId: string): Promise<DealTrack | null> {
    if (!dealId) return null;
    const deals = await this.getAll();
    const cleanId = dealId.trim().toUpperCase();
    const found = deals.find(
      (d) =>
        d.dealId.toUpperCase() === cleanId ||
        d.lotCode.toUpperCase() === cleanId ||
        d.id.toUpperCase() === cleanId
    );
    return found || null;
  }

  static async getByEmployee(employeeId: string, useSummary = false): Promise<DealTrack[]> {
    const [deals, assignedLots] = await Promise.all([
      useSummary ? this.getSummary() : this.getAll(),
      LotsRepository.getByAssignedEmployee(employeeId),
    ]);
    const assignedLotCodes = new Set(assignedLots.map((l) => l.lotCode.toUpperCase()));
    return deals.filter(
      (d) =>
        d.assignedEmployeeId === employeeId ||
        assignedLotCodes.has(d.lotCode.toUpperCase())
    );
  }

  static async getBySeller(uid: string, clientCode?: string): Promise<DealTrack[]> {
    const deals = await this.getAll();
    return deals.filter(
      (d) =>
        (uid && d.sellerUserId === uid) ||
        (clientCode && d.sellerClientCode?.toUpperCase() === clientCode.toUpperCase())
    );
  }

  static async getByPartner(partnerRefCode?: string, partnerId?: string): Promise<DealTrack[]> {
    if (!partnerRefCode && !partnerId) return [];
    const cleanRef = partnerRefCode?.trim().toUpperCase();
    const cleanId = partnerId?.trim().toUpperCase();
    const deals = await this.getAll();
    return deals.filter(
      (d) =>
        (cleanRef && d.partnerRefCode?.trim().toUpperCase() === cleanRef) ||
        (cleanId && (d.partnerId?.trim().toUpperCase() === cleanId || (d as any).referredByPartnerId?.trim().toUpperCase() === cleanId))
    );
  }

  static async updateStage(dealId: string, stage: DealTrack['stage']): Promise<DealTrack | null> {
    const deals = await this.getAll();
    const clean = dealId.trim().toUpperCase();
    const deal = deals.find(
      (d) =>
        d.dealId.toUpperCase() === clean ||
        d.id.toUpperCase() === clean ||
        d.lotCode.toUpperCase() === clean
    );
    if (!deal) return null;
    const nextDeal: DealTrack = {
      ...deal,
      stage,
      updatedDate: new Date().toISOString().split('T')[0],
    };
    return this.update(nextDeal);
  }

  static async updatePatch(
    dealId: string,
    patch: Record<string, any>
  ): Promise<DealTrack | null> {
    const cleanPatch: Record<string, any> = {};
    for (const key of DEAL_MUTABLE_PUT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined) {
        cleanPatch[key] = patch[key];
      }
    }
    cleanPatch.updatedDate = new Date().toISOString().split('T')[0];
    const res = await apiClient.put<{ success?: boolean; item?: DealTrack }>(
      `/api/data/${COLLECTION}/${encodeURIComponent(dealId)}`,
      cleanPatch
    );
    swrCache.invalidatePrefix(`getAll:${COLLECTION}`);
    swrCache.invalidatePrefix(`getById:${COLLECTION}:${dealId}`);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('domexit:dal_updated', {
          detail: { collectionName: COLLECTION, baseCollection: COLLECTION, id: dealId },
        })
      );
    }
    return res?.item || null;
  }

  static async update(deal: DealTrack): Promise<DealTrack> {
    const targetId = deal.id || deal.dealId;
    const updatedDate = new Date().toISOString().split('T')[0];
    const patch = buildDealUpdatePayload({ ...deal, updatedDate });
    const res = await apiClient.put<{ success?: boolean; item?: DealTrack }>(
      `/api/data/${COLLECTION}/${encodeURIComponent(targetId)}`,
      patch
    );
    swrCache.invalidatePrefix(`getAll:${COLLECTION}`);
    swrCache.invalidatePrefix(`getById:${COLLECTION}:${targetId}`);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('domexit:dal_updated', {
          detail: { collectionName: COLLECTION, baseCollection: COLLECTION, id: targetId },
        })
      );
    }
    return res?.item || { ...deal, updatedDate };
  }

  static async handoverToBank(
    dealId: string,
    curatorName: string,
    bankName: string = ''
  ): Promise<DealTrack | null> {
    const deal = await this.getById(dealId);
    if (!deal) return null;

    deal.stage = 'closing_escrow';
    deal.escrowWorkflow = deal.escrowWorkflow || {
      step: 'bank_escrow_deposit',
      bankName: bankName || '',
      escrowAccountNumber: '',
      depositedAmountRub: Math.round(deal.sellerReturnRub + deal.sellerReturnRub * 0.025),
      signingProofPhotos: [],
      signingProofVideos: [],
    };
    deal.escrowWorkflow.bankName = bankName || deal.escrowWorkflow.bankName || '';
    deal.escrowWorkflow.step = 'bank_escrow_deposit';
    deal.escrowWorkflow.curatorHandoverAt = new Date().toISOString();

    await this.update(deal);

    await AuditLogsRepository.addLog({
      lotCode: deal.lotCode,
      dealId: deal.dealId,
      operatorName: curatorName,
      operatorRole: 'curator',
      actionType: 'escrow_transferred_to_bank',
      title: `Сделка передана в ${bankName || 'банк эскроу'} на открытие аккредитива`,
      description: `Куратор проверил пакет цессии и передал реквизиты в банковский шлюз.`,
    });

    return deal;
  }

  static async confirmBankDeposit(
    dealId: string,
    bankOfficerName: string,
    escrowAccount?: string,
    amount?: number,
    bankName?: string
  ): Promise<DealTrack | null> {
    const deal = await this.getById(dealId);
    if (!deal) return null;

    const resolvedBank = bankName || deal.escrowWorkflow?.bankName || '';
    deal.escrowWorkflow = deal.escrowWorkflow || {
      step: 'signing_photos',
      bankName: resolvedBank,
      escrowAccountNumber: escrowAccount || '',
      depositedAmountRub: amount || Math.round(deal.sellerReturnRub * 1.025),
      signingProofPhotos: [],
      signingProofVideos: [],
    };
    deal.escrowWorkflow.step = 'signing_photos';
    deal.escrowWorkflow.depositConfirmedAt = new Date().toISOString();
    if (escrowAccount) deal.escrowWorkflow.escrowAccountNumber = escrowAccount;
    if (bankName) deal.escrowWorkflow.bankName = bankName;
    if (escrowAccount) deal.escrowWorkflow.escrowAccountNumber = escrowAccount;
    if (amount) deal.escrowWorkflow.depositedAmountRub = amount;

    await this.update(deal);

    await AuditLogsRepository.addLog({
      lotCode: deal.lotCode,
      dealId: deal.dealId,
      operatorName: bankOfficerName,
      operatorRole: 'curator',
      actionType: 'escrow_funds_deposited',
      title: `Банк подтвердил депонирование средств: ${deal.escrowWorkflow.depositedAmountRub.toLocaleString('ru-RU')} ₽`,
      description: `Средства заблокированы на номинальном счете ${deal.escrowWorkflow.escrowAccountNumber} до регистрации Росреестра.`,
    });

    return deal;
  }

  static async submitSigningProof(
    dealId: string,
    curatorName: string,
    photos: string[],
    videos: string[],
    rosreestrStampDocUrl: string
  ): Promise<DealTrack | null> {
    const deal = await this.getById(dealId);
    if (!deal) return null;

    deal.escrowWorkflow = deal.escrowWorkflow || {
      step: 'bank_funds_release',
      bankName: '',
      escrowAccountNumber: '',
      depositedAmountRub: Math.round(deal.sellerReturnRub * 1.025),
      signingProofPhotos: [],
      signingProofVideos: [],
    };
    deal.escrowWorkflow.step = 'bank_funds_release';
    deal.escrowWorkflow.signingProofPhotos = photos;
    deal.escrowWorkflow.signingProofVideos = videos;
    deal.escrowWorkflow.rosreestrStampDocUrl = rosreestrStampDocUrl;

    await this.update(deal);

    await AuditLogsRepository.addLog({
      lotCode: deal.lotCode,
      dealId: deal.dealId,
      operatorName: curatorName,
      operatorRole: 'curator',
      actionType: 'signing_proof_uploaded',
      title: 'Фото/видеофиксация подписания и штамп Росреестра загружены',
      description: `Загружено ${photos.length} фото подписания, ${videos.length} видеозаписей и скан выписки ЕГРН с ЭЦП регистратора.`,
    });

    return deal;
  }

  static async releaseEscrowFunds(
    dealId: string,
    bankOfficerName: string,
    platformFeeConfirmed = true
  ): Promise<DealTrack | null> {
    try {
      const res = await apiClient.matching.finalizeDeal(
        dealId,
        bankOfficerName,
        Boolean(platformFeeConfirmed)
      );
      if (res?.ok && res.deal) {
        LotsRepository.invalidateLotCache(res.deal.lotCode);
        return res.deal as DealTrack;
      }
    } catch (err) {
      console.warn('[DealsRepository] Atomic finalizeDeal failed, falling back to local sequence:', err);
    }

    const deal = await this.getById(dealId);
    if (!deal) return null;

    const lot = await LotsRepository.getByCode(deal.lotCode);
    const financials = calculateDealFinancials(deal, lot);
    const nowIso = new Date().toISOString();

    // Call server-side atomic finalization endpoint
    try {
      await apiClient.matching.finalizeDeal(dealId, bankOfficerName, Boolean(platformFeeConfirmed));
    } catch (apiErr) {
      console.warn('[DealsRepository] finalizeDeal API call warning:', apiErr);
    }

    deal.settlementAmountRub = financials.settlementAmountRub;
    deal.commissionBaseRub = financials.commissionBaseRub;
    deal.sellerReturnRub = financials.settlementAmountRub;
    (deal as any).platformFeeConfirmed = Boolean(platformFeeConfirmed);
    deal.escrowWorkflow = deal.escrowWorkflow || {
      step: 'deal_finalized',
      bankName: '',
      escrowAccountNumber: '',
      depositedAmountRub: financials.totalEscrowDepositRub,
      signingProofPhotos: [],
      signingProofVideos: [],
    };
    deal.escrowWorkflow.step = 'deal_finalized';
    deal.escrowWorkflow.platformFeeConfirmed = Boolean(platformFeeConfirmed);
    deal.escrowWorkflow.fundsReleasedAt = nowIso;
    deal.escrowWorkflow.platformFeeRub = financials.platformFeeRub;
    deal.escrowWorkflow.depositedAmountRub = financials.totalEscrowDepositRub;
    deal.stage = 'completed';
    deal.status = 'closed';
    deal.closedAt = nowIso;
    deal.daysLeft = 0;
    if (deal.partnerRefCode) {
      deal.partnerPayoutStatus = 'paid';
    }

    if (lot) {
      lot.status = 'closed';
      lot.isPublished = false;
      lot.isApproved = false;
      lot.currentStage = 5;
      lot.closedAt = nowIso;
      if (lot.dropConfig) {
        lot.dropConfig.waveStatus = 'closed';
        lot.dropConfig.closesAt = nowIso;
      }
      await LotsRepository.update(lot);
    }

    await this.update(deal);

    await AuditLogsRepository.addLog({
      lotCode: deal.lotCode,
      dealId: deal.dealId,
      operatorName: bankOfficerName,
      operatorRole: 'curator',
      actionType: 'escrow_released',
      title: `Аккредитив раскрыт: ${deal.sellerReturnRub.toLocaleString('ru-RU')} ₽ выплачено продавцу`,
      description: `Сделка успешно завершена. Комиссия DomExit (2.5% = ${deal.escrowWorkflow.platformFeeRub?.toLocaleString('ru-RU')} ₽) перечислена.`,
    });

    return deal;
  }

  static async cancelDealAndRelist(
    dealId: string,
    curatorName: string,
    reason: string
  ): Promise<DealTrack | null> {
    const deal = await this.getById(dealId);
    if (!deal) return null;

    deal.escrowWorkflow = deal.escrowWorkflow || {
      step: 'deal_cancelled',
      bankName: 'ПАО Сбербанк',
      escrowAccountNumber: '',
      depositedAmountRub: 0,
      signingProofPhotos: [],
      signingProofVideos: [],
    };
    deal.escrowWorkflow.step = 'deal_cancelled';
    deal.stage = 'buyer_matching';

    await LotsRepository.relistLot(deal.lotCode, curatorName, reason);

    const candidates = await CandidatesRepository.getByLot(deal.lotCode);
    for (const c of candidates) {
      if (c.status === 'declined' || c.status === 'under_review' || c.status === 'priority_reserved') {
        c.status = 'pending';
        c.priorityBadge = 'Лот снова доступен (Спец-уведомление)';
        await CandidatesRepository.update(c);
      }
    }

    await this.update(deal);

    await AuditLogsRepository.addLog({
      lotCode: deal.lotCode,
      dealId: deal.dealId,
      operatorName: curatorName,
      operatorRole: 'curator',
      actionType: 'deal_cancelled_relisted',
      title: `Срыв сделки: Лот #${deal.lotCode} возвращен в открытый каталог`,
      description: `Причина: ${reason}. Всем ${candidates.length} прежним кандидатам направлен пуш о повторной доступности лота.`,
    });

    return deal;
  }

  static async addDeal(deal: Partial<DealTrack>): Promise<DealTrack> {
    const generatedLotCode = deal.lotCode || `U-${Math.floor(10000 + Math.random() * 90000)}`;
    const newDeal: DealTrack = {
      id: deal.id || `deal-${Date.now()}`,
      dealId:
        deal.dealId ||
        `DEAL-${new Date().getFullYear()}-${generatedLotCode.replace(/[^0-9]/g, '') || Math.floor(10000 + Math.random() * 90000)}`,
      lotCode: generatedLotCode,
      lotTitle: deal.lotTitle || 'Новый выход ДДУ',
      complexName: deal.complexName,
      developer: deal.developer || 'Застройщик РФ',
      city: deal.city,
      district: deal.district,
      sellerName: deal.sellerName,
      sellerUserId: deal.sellerUserId,
      sellerClientCode: deal.sellerClientCode,
      buyerName: deal.buyerName,
      buyerUserId: deal.buyerUserId,
      buyerClientCode: deal.buyerClientCode,
      partnerRefCode: deal.partnerRefCode,
      partnerRewardRub: deal.partnerRewardRub,
      partnerPayoutStatus: deal.partnerPayoutStatus,
      route: deal.route || 'ddu_assignment',
      stage: deal.stage || 'initial_audit',
      daysLeft: deal.daysLeft ?? 14,
      sellerReturnRub: deal.sellerReturnRub || 2500000,
      discountRub: deal.discountRub || 1500000,
      fsspClear: deal.fsspClear ?? true,
      efrsbClear: deal.efrsbClear ?? true,
      matchingCandidatesCount: deal.matchingCandidatesCount ?? 0,
      clientName: deal.clientName || deal.sellerName || 'Новый клиент',
      curatorName: deal.curatorName || 'Ожидает назначения куратора',
      assignedEmployeeId: deal.assignedEmployeeId,
      createdDate: deal.createdDate || new Date().toISOString().split('T')[0],
      updatedDate: new Date().toISOString().split('T')[0],
      escrowWorkflow: deal.escrowWorkflow || {
        step: 'curator_review',
        bankName: '',
        escrowAccountNumber: '',
        depositedAmountRub: Math.round((deal.sellerReturnRub || 0) * 1.025),
        signingProofPhotos: [],
        signingProofVideos: [],
      },
    };
    await DatabaseGateway.save<DealTrack>(COLLECTION, newDeal);
    return newDeal;
  }
}
