import { PartnerEntry } from '../../types';
import { DatabaseGateway } from '../DatabaseGateway';
import { apiClient, ApiError, PaginatedResult } from '../../services/apiClient';
import { clientCache } from '../../services/clientCache';
import { swrCache } from '../cache/SWRCache';
import { AuditLogsRepository } from './AuditLogsRepository';

const COLLECTION = 'partner_applications';
const LEGACY_COLLECTION = 'partners';

async function putPartnerPatch(
  partnerId: string,
  patch: Record<string, any>
): Promise<PartnerEntry | null> {
  const cleanId = encodeURIComponent(partnerId);
  let savedItem: PartnerEntry | null = null;
  try {
    const res = await apiClient.put<{ success?: boolean; item?: PartnerEntry }>(
      `/api/data/${COLLECTION}/${cleanId}`,
      patch
    );
    savedItem = res?.item || null;
  } catch (err: any) {
    if (err instanceof ApiError && err.status === 404) {
      const fallbackRes = await apiClient.put<{ success?: boolean; item?: PartnerEntry }>(
        `/api/data/${LEGACY_COLLECTION}/${cleanId}`,
        patch
      );
      savedItem = fallbackRes?.item || null;
    } else {
      throw err;
    }
  }

  swrCache.invalidatePrefix('getAll:partners');
  swrCache.invalidatePrefix('getAll:partner_applications');
  swrCache.invalidatePrefix(`getById:partners:${partnerId}`);
  swrCache.invalidatePrefix(`getById:partner_applications:${partnerId}`);
  clientCache.invalidatePrefix('/api/data/partners');
  clientCache.invalidatePrefix('/api/data/partner_applications');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('domexit:dal_updated', {
        detail: { collectionName: COLLECTION, baseCollection: COLLECTION, id: partnerId },
      })
    );
  }
  return savedItem;
}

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
    _operatorName: string = 'Владелец платформы'
  ): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    const existing = list.find((p) => p.id === partnerId);

    // Send strictly allowlisted mutable fields; backend computes approvedBy, referralCode, and rewards
    const saved = await putPartnerPatch(partnerId, {
      status: 'approved',
      isApproved: true,
      rejectionReason: '',
    });

    if (saved) return saved;
    if (!existing) return null;
    return {
      ...existing,
      status: 'approved',
      isApproved: true,
    };
  }

  static async reject(
    partnerId: string,
    reason: string,
    _operatorName: string = 'Владелец платформы'
  ): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    const existing = list.find((p) => p.id === partnerId);

    const saved = await putPartnerPatch(partnerId, {
      status: 'rejected',
      isApproved: false,
      rejectionReason: reason,
    });

    if (saved) return saved;
    if (!existing) return null;
    return {
      ...existing,
      status: 'rejected',
      isApproved: false,
      rejectionReason: reason,
    };
  }

  static async requestDocs(
    partnerId: string,
    notes: string,
    operatorName: string = 'Владелец платформы'
  ): Promise<PartnerEntry | null> {
    const list = await this.getAll();
    const partner = list.find((p) => p.id === partnerId);
    if (!partner) return null;

    const saved = await putPartnerPatch(partnerId, {
      status: 'docs_requested',
      requestedDocsNotes: notes,
    });

    await AuditLogsRepository.addLog({
      operatorName,
      operatorRole: 'owner',
      actionType: 'doc_requested',
      title: `Запрошены дополнительные документы у партнера: ${partner.name}`,
      description: `Комментарий комплаенса: ${notes}`,
    });

    return saved || { ...partner, status: 'docs_requested', requestedDocsNotes: notes };
  }

  static async recordReferral(refCode: string, leadReward: number = 30000): Promise<void> {
    const list = await this.getAll();
    const clean = refCode.trim().toUpperCase();
    const partner = list.find(
      (p) =>
        String(p.referralCode || '').toUpperCase() === clean ||
        p.id.toUpperCase() === clean ||
        p.clientCode?.toUpperCase() === clean
    );
    if (partner) {
      await putPartnerPatch(partner.id, {
        leadsCountMonthly: (partner.leadsCountMonthly || 0) + 1,
        pendingBonusesRub: (partner.pendingBonusesRub || 0) + leadReward,
      });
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
    const nextPending = Math.max(0, (partner.pendingBonusesRub || 0) - actualAmount);
    const nextPaid = (partner.paidBonusesRub || 0) + actualAmount;
    const payoutDate = new Date().toISOString();

    const saved = await putPartnerPatch(partnerId, {
      pendingBonusesRub: nextPending,
      paidBonusesRub: nextPaid,
      lastPayoutAmountRub: actualAmount,
      lastPayoutDate: payoutDate,
      lastPayoutTransactionNumber: transactionNumber,
      lastPayoutBankName: bankName,
    });

    await AuditLogsRepository.addLog({
      operatorName,
      operatorRole: 'owner',
      actionType: 'partner_payout_confirmed',
      title: `Подтверждена выплата комиссии партнеру: ${partner.name}`,
      description: `Сумма: ${actualAmount.toLocaleString('ru-RU')} ₽. ПП № ${transactionNumber} (${bankName}). Выплачено на реквизиты партнера.`,
    });

    return (
      saved || {
        ...partner,
        pendingBonusesRub: nextPending,
        paidBonusesRub: nextPaid,
        lastPayoutAmountRub: actualAmount,
        lastPayoutDate: payoutDate,
        lastPayoutTransactionNumber: transactionNumber,
        lastPayoutBankName: bankName,
      }
    );
  }
}
