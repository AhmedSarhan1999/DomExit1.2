import { PartnerEntry } from '../../types';
import { DatabaseGateway } from '../DatabaseGateway';
import { PaginatedResult } from '../../services/apiClient';
import { clientCache } from '../../services/clientCache';
import { swrCache } from '../cache/SWRCache';
import { AuditLogsRepository } from './AuditLogsRepository';

const COLLECTION = 'partner_applications';
const LEGACY_COLLECTION = 'partners';

export class PartnersRepository {
  static async getAll(): Promise<PartnerEntry[]> {
    const [canonical, legacy] = await Promise.all([
      DatabaseGateway.getAll<PartnerEntry>(COLLECTION, []),
      DatabaseGateway.getAll<PartnerEntry>(LEGACY_COLLECTION, []),
    ]);

    const merged = new Map<string, PartnerEntry>();
    for (const item of [...legacy, ...canonical]) {
      merged.set(item.id, item);
    }

    return Array.from(merged.values()).sort(
      (a, b) =>
        new Date(b.timestamp || '2026-10-01').getTime() -
        new Date(a.timestamp || '2026-10-01').getTime()
    );
  }

  static async getPaginated(params: {
    page?: number;
    limit?: number;
    status?: string;
    search?: string;
  } = {}): Promise<PaginatedResult<PartnerEntry>> {
    return DatabaseGateway.getPaginated<PartnerEntry>(COLLECTION, {
      ...params,
      limit: params.limit || 25,
    });
  }

  static async getById(partnerId: string): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    return (
      list.find(
        (p) =>
          p.id === partnerId ||
          p.referralCode === partnerId ||
          p.uid === partnerId ||
          p.userId === partnerId ||
          (p.clientCode && p.clientCode.toUpperCase() === partnerId.toUpperCase())
      ) || null
    );
  }

  static async add(
    partner: Partial<PartnerEntry>,
    options?: { idempotencyKey?: string }
  ): Promise<PartnerEntry> {
    const nowIso = new Date().toISOString();
    const uid = partner.uid || partner.userId;

    const createPayload: Partial<PartnerEntry> & { id: string } = {
      id: partner.id || `partner-${Date.now()}`,
      userId: uid,
      uid,
      clientCode: partner.clientCode || undefined,
      timestamp: nowIso,
      name: partner.name || 'Новый партнер',
      role: partner.role || 'Ипотечный брокер',
      organization: partner.organization || 'Независимый эксперт',
      inn: partner.inn,
      email: partner.email?.trim().toLowerCase(),
      city: partner.city,
      category: partner.category || 'mortgage_broker',
      leadsCountMonthly: 0,
      phone: partner.phone || '',
      documentIds: partner.documentIds || [],
      status: 'pending',
    };

    // Save to both collections via strict POST with Idempotency-Key (BUG-339, BUG-514)
    const [createdPrimary] = await Promise.all([
      DatabaseGateway.create<Partial<PartnerEntry> & { id: string }>(
        COLLECTION,
        createPayload,
        options?.idempotencyKey ? { idempotencyKey: `${options.idempotencyKey}-partners` } : undefined
      ),
      DatabaseGateway.create<Partial<PartnerEntry> & { id: string }>(
        LEGACY_COLLECTION,
        createPayload,
        options?.idempotencyKey ? { idempotencyKey: `${options.idempotencyKey}-papps` } : undefined
      ),
    ]);

    const newPartner = createdPrimary as PartnerEntry;

    swrCache.invalidatePrefix('getAll:partners');
    swrCache.invalidatePrefix('getAll:partner_applications');
    clientCache.invalidatePrefix('/api/data/partners');
    clientCache.invalidatePrefix('/api/data/partner_applications');

    await AuditLogsRepository.addLog({
      operatorId: uid || newPartner.id,
      operatorName: `${newPartner.name} (${newPartner.clientCode})`,
      operatorRole: 'client',
      actionType: 'partner_application_submitted',
      title: `Подана заявка на аккредитацию партнера: ${newPartner.name}`,
      description: `Организация: ${newPartner.organization}. Категория: ${newPartner.category}. Реф-код: ${newPartner.referralCode}.`,
    });

    return newPartner;
  }

  static async approve(
    partnerId: string,
    operatorName: string = 'Владелец платформы'
  ): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    const existing = list.find((p) => p.id === partnerId);
    if (!existing) return null;

    const nowIso = new Date().toISOString();
    const cleanRef = existing.referralCode && existing.referralCode.startsWith('PART-') && existing.referralCode !== 'PART-0000'
      ? existing.referralCode
      : `PART-${Math.floor(1000 + Math.random() * 9000)}`;

    const updatedPartner: PartnerEntry = {
      ...existing,
      status: 'approved',
      isApproved: true,
      referralCode: cleanRef,
      fixedRewardPerDealRub: 30000,
      approvedAt: nowIso,
      approvedBy: operatorName,
      rejectionReason: undefined,
    };

    // Persist to primary collection; backend atomically syncs sibling table, user role, audit, email & Telegram
    const saved = await DatabaseGateway.save<PartnerEntry>(COLLECTION, updatedPartner);
    DatabaseGateway.save<PartnerEntry>(LEGACY_COLLECTION, updatedPartner).catch(() => null);

    swrCache.invalidatePrefix('getAll:partners');
    swrCache.invalidatePrefix('getAll:partner_applications');
    clientCache.invalidatePrefix('/api/data/partners');
    clientCache.invalidatePrefix('/api/data/partner_applications');

    return saved || updatedPartner;
  }

  static async reject(
    partnerId: string,
    reason: string,
    _operatorName: string = 'Владелец платформы'
  ): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    const existing = list.find((p) => p.id === partnerId);
    if (!existing) return null;

    const updatedPartner: PartnerEntry = {
      ...existing,
      status: 'rejected',
      isApproved: false,
      rejectionReason: reason,
    };

    const saved = await DatabaseGateway.save<PartnerEntry>(COLLECTION, updatedPartner);
    DatabaseGateway.save<PartnerEntry>(LEGACY_COLLECTION, updatedPartner).catch(() => null);

    swrCache.invalidatePrefix('getAll:partners');
    swrCache.invalidatePrefix('getAll:partner_applications');
    clientCache.invalidatePrefix('/api/data/partners');
    clientCache.invalidatePrefix('/api/data/partner_applications');

    return saved || updatedPartner;
  }

  static async requestDocs(
    partnerId: string,
    notes: string,
    operatorName: string = 'Владелец платформы'
  ): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    const partner = list.find((p) => p.id === partnerId);
    if (!partner) return null;

    partner.status = 'docs_requested';
    partner.requestedDocsNotes = notes;

    await Promise.all([
      DatabaseGateway.save<PartnerEntry>(COLLECTION, partner),
      DatabaseGateway.save<PartnerEntry>(LEGACY_COLLECTION, partner),
    ]);

    await AuditLogsRepository.addLog({
      operatorName,
      operatorRole: 'owner',
      actionType: 'doc_requested',
      title: `Запрошены дополнительные документы у партнера: ${partner.name}`,
      description: `Комментарий комплаенса: ${notes}`,
    });

    return partner;
  }

  static async recordReferral(refCode: string, leadReward: number = 30000): Promise<void> {
    const list = await this.getAll();
    const clean = refCode.trim().toUpperCase();
    const partner = list.find(
      (p) =>
        p.referralCode.toUpperCase() === clean ||
        p.id.toUpperCase() === clean ||
        p.clientCode?.toUpperCase() === clean
    );
    if (partner) {
      partner.leadsCountMonthly = (partner.leadsCountMonthly || 0) + 1;
      partner.pendingBonusesRub = (partner.pendingBonusesRub || 0) + leadReward;
      await Promise.all([
        DatabaseGateway.save<PartnerEntry>(COLLECTION, partner),
        DatabaseGateway.save<PartnerEntry>(LEGACY_COLLECTION, partner),
      ]);
    }
  }

  static async confirmPayout(
    partnerId: string,
    payoutAmountRub: number,
    transactionNumber: string,
    bankName: string,
    operatorName: string = 'Владелец платформы'
  ): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    const partner = list.find((p) => p.id === partnerId);
    if (!partner) return null;

    const actualAmount = payoutAmountRub > 0 ? payoutAmountRub : partner.pendingBonusesRub || 30000;
    partner.pendingBonusesRub = Math.max(0, (partner.pendingBonusesRub || 0) - actualAmount);
    partner.paidBonusesRub = (partner.paidBonusesRub || 0) + actualAmount;
    partner.lastPayoutAmountRub = actualAmount;
    partner.lastPayoutDate = new Date().toISOString();
    partner.lastPayoutTransactionNumber = transactionNumber;
    partner.lastPayoutBankName = bankName;

    await Promise.all([
      DatabaseGateway.save<PartnerEntry>(COLLECTION, partner),
      DatabaseGateway.save<PartnerEntry>(LEGACY_COLLECTION, partner),
    ]);

    await AuditLogsRepository.addLog({
      operatorName,
      operatorRole: 'owner',
      actionType: 'partner_payout_confirmed',
      title: `Подтверждена выплата комиссии партнеру: ${partner.name}`,
      description: `Сумма: ${actualAmount.toLocaleString('ru-RU')} ₽. ПП № ${transactionNumber} (${bankName}). Выплачено на реквизиты партнера.`,
    });

    return partner;
  }
}
