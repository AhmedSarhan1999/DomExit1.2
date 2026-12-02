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

    const byEmail = new Map<string, PartnerEntry>();
    const deduped: PartnerEntry[] = [];
    for (const item of merged.values()) {
      const emailKey = String(item.email || '').trim().toLowerCase();
      if (!emailKey) {
        deduped.push(item);
        continue;
      }
      const prev = byEmail.get(emailKey);
      if (!prev) {
        byEmail.set(emailKey, item);
      } else if (
        (item.status === 'approved' || item.isApproved) &&
        prev.status !== 'approved' &&
        !prev.isApproved
      ) {
        byEmail.set(emailKey, item);
      }
    }

    return [...deduped, ...byEmail.values()].sort(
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
    partner: Partial<PartnerEntry> & { partnerType?: string; specialization?: string },
    options?: { idempotencyKey?: string }
  ): Promise<PartnerEntry> {
    const uid = partner.uid || partner.userId;
    const specialization =
      partner.partnerType || partner.specialization || partner.role || 'Ипотечный брокер';

    // Strictly omit server-managed / privilege fields (role, status, isApproved, approvedBy, referralCode, bonuses)
    const createPayload: Record<string, any> = {
      name: partner.name || 'Новый партнер',
      partnerType: specialization,
      specialization,
      organization: partner.organization || 'Независимый эксперт',
      category: partner.category || 'mortgage_broker',
      phone: partner.phone || '',
      documentIds: partner.documentIds || [],
    };
    if (partner.inn) createPayload.inn = partner.inn;
    if (partner.email) createPayload.email = partner.email.trim().toLowerCase();
    if (partner.city) createPayload.city = partner.city;
    if (partner.clientCode) createPayload.clientCode = partner.clientCode;

    // Submit to canonical partner_applications; backend assigns status=pending, referralCode & mirrors to partners
    const createdPrimary = await DatabaseGateway.create<Record<string, any>>(
      COLLECTION,
      createPayload,
      options?.idempotencyKey ? { idempotencyKey: `${options.idempotencyKey}-papps` } : undefined
    );

    const newPartner = createdPrimary as PartnerEntry;

    swrCache.invalidatePrefix('getAll:partners');
    swrCache.invalidatePrefix('getAll:partner_applications');
    clientCache.invalidatePrefix('/api/data/partners');
    clientCache.invalidatePrefix('/api/data/partner_applications');

    await AuditLogsRepository.addLog({
      operatorId: uid || newPartner.id,
      operatorName: `${newPartner.name} (${newPartner.clientCode || '—'})`,
      operatorRole: 'client',
      actionType: 'partner_application_submitted',
      title: `Подана заявка на аккредитацию партнера: ${newPartner.name}`,
      description: `Организация: ${newPartner.organization}. Категория: ${newPartner.category}. Реф-код: ${newPartner.referralCode || '—'}.`,
    }).catch(() => {});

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
