import React, { useState, useEffect } from 'react';
import { AdminSidebar } from '../components/layout/AdminSidebar';
import { AdminHeader } from '../components/layout/AdminHeader';
import { PartnersRepository } from '../dal/repositories/PartnersRepository';
import { PartnerRequestsRepository } from '../dal/repositories/PartnerRequestsRepository';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { DealsRepository } from '../dal/repositories/DealsRepository';
import { AuditLogsRepository } from '../dal/repositories/AuditLogsRepository';
import { PartnerEntry } from '../types';
import { formatRubles, pluralizeRu, pluralizeEn } from '../utils/formatters';
import { useLanguage } from '../i18n/LanguageContext';
import { formatRussianPhoneInput, isValidRussianPhone } from '../utils/validators';
import { generateBrokerReferralLink } from '../utils/referralTracker';
import { useAuth } from '../context/AuthContext';
import { showDownloadToast } from '../utils/downloadManager';
import {
  Users,
  Copy,
  CheckCircle2,
  Plus,
  ShieldCheck,
  Search,
  ExternalLink,
  Crown,
  Banknote,
  Landmark,
  Building2,
  Phone,
  Briefcase,
  TrendingUp,
  AlertCircle,
  X,
  FileText,
  Printer,
  Clock,
  ArrowUpRight,
} from 'lucide-react';

const decodeHtmlEntities = (value?: string | null): string => {
  if (!value) return '';
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»');
};

export const AdminBrokersPage: React.FC = () => {
  const { user } = useAuth();
  const { language } = useLanguage();
  const isEn = language === 'en';
  const [partners, setPartners] = useState<PartnerEntry[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'developer_cancellation' | 'mortgage_broker' | 'lawyer' | 'trade_in_developer'>('all');
  const [commissionStatusFilter, setCommissionStatusFilter] = useState<'all' | 'in_progress' | 'payable' | 'paid'>('all');

  const [notice, setNotice] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);

  // Add Partner Modal State
  const [showAddPartnerModal, setShowAddPartnerModal] = useState(false);
  const [newPartnerName, setNewPartnerName] = useState('');
  const [newPartnerOrg, setNewPartnerOrg] = useState('');
  const [newPartnerCategory, setNewPartnerCategory] = useState<
    'developer_cancellation' | 'mortgage_broker' | 'lawyer' | 'trade_in_developer'
  >('mortgage_broker');
  const [newPartnerPhone, setNewPartnerPhone] = useState('+7 (');
  const [partnerFormError, setPartnerFormError] = useState<string | null>(null);
  const [isSubmittingPartner, setIsSubmittingPartner] = useState(false);

  // Payout Modal State
  const [showPayoutModal, setShowPayoutModal] = useState(false);
  const [payoutPartner, setPayoutPartner] = useState<PartnerEntry | null>(null);
  const [payoutAmountRub, setPayoutAmountRub] = useState<number>(30000);
  const [payoutTxNumber, setPayoutTxNumber] = useState<string>('');
  const [payoutBankName, setPayoutBankName] = useState<string>('Сбербанк');
  const [payoutDate, setPayoutDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [payoutNotes, setPayoutNotes] = useState<string>('');
  const [isSubmittingPayout, setIsSubmittingPayout] = useState(false);

  // Reconciliation Statement Modal State
  const [showReconciliationModal, setShowReconciliationModal] = useState(false);
  const [reconciliationPartner, setReconciliationPartner] = useState<PartnerEntry | null>(null);

  // Non-blocking Approve / Reject state
  const [approvingPartnerId, setApprovingPartnerId] = useState<string | null>(null);
  const [actionErrorMsg, setActionErrorMsg] = useState<string | null>(null);
  const [rejectModalPartnerId, setRejectModalPartnerId] = useState<string | null>(null);
  const [rejectReasonInput, setRejectReasonInput] = useState<string>('Несоответствие критериям аккредитации');
  const [isRejectingPartner, setIsRejectingPartner] = useState(false);

  const [partnerLeadCounts, setPartnerLeadCounts] = useState<Record<string, number>>({});

  const loadData = async () => {
    const [list, prelimReqs, allLots, allDeals] = await Promise.all([
      PartnersRepository.getAll(),
      PartnerRequestsRepository.getAll().catch(() => []),
      LotsRepository.getAll({ status: 'all', includePendingApproval: true }).catch(() => []),
      DealsRepository.getAll().catch(() => []),
    ]);

    const countsMap: Record<string, number> = {};
    for (const p of list) {
      const refClean = (p.referralCode || '').trim().toUpperCase();
      const seenKeys = new Set<string>();

      for (const r of prelimReqs) {
        const rRef = (r.partnerRefCode || '').trim().toUpperCase();
        if ((p.id && r.partnerId === p.id) || (refClean && rRef === refClean)) {
          seenKeys.add(`req:${r.id || (r as any).lotCode || r.clientCode}`);
        }
      }
      for (const l of allLots) {
        const lRef = ((l as any).referralPartnerCode || (l as any).partnerRefCode || '').trim().toUpperCase();
        const lPid = (l as any).partnerId;
        if ((p.id && lPid === p.id) || (refClean && lRef === refClean)) {
          seenKeys.add(`lot:${(l.lotCode || l.id || '').toUpperCase()}`);
        }
      }
      for (const d of allDeals) {
        const dRef = ((d as any).partnerRefCode || '').trim().toUpperCase();
        const dPid = (d as any).partnerId;
        if ((p.id && dPid === p.id) || (refClean && dRef === refClean)) {
          const lotKey = (d.lotCode || '').toUpperCase();
          if (lotKey && seenKeys.has(`lot:${lotKey}`)) continue;
          seenKeys.add(`deal:${d.dealId || d.id || lotKey}`);
        }
      }

      countsMap[p.id] = Math.max(seenKeys.size, p.leadsCountMonthly || 0);
    }

    setPartnerLeadCounts(countsMap);
    setPartners(list);
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleCopyReferralLink = (referralCode: string) => {
    const link = generateBrokerReferralLink(referralCode);
    navigator.clipboard?.writeText(link);
    setCopiedLink(referralCode);
    setNotice(`✓ Ссылка скопирована: ${link}`);
    setTimeout(() => {
      setCopiedLink(null);
      setNotice(null);
    }, 4000);
  };

  const handleOpenPayoutModal = (partner: PartnerEntry) => {
    setPayoutPartner(partner);
    setPayoutAmountRub(partner.pendingBonusesRub > 0 ? partner.pendingBonusesRub : 30000);
    setPayoutTxNumber(`ПП-${Math.floor(10000 + Math.random() * 90000)}`);
    setPayoutNotes(`Агентское вознаграждение за привлечение продавца по реф-коду ${partner.referralCode}`);
    setShowPayoutModal(true);
  };

  const handleConfirmPayoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutPartner) return;

    if (!payoutTxNumber.trim()) {
      alert('Укажите номер банковского платежного поручения.');
      return;
    }

    try {
      setIsSubmittingPayout(true);
      await PartnersRepository.confirmPayout(
        payoutPartner.id,
        payoutAmountRub,
        payoutTxNumber.trim(),
        payoutBankName,
        user?.name || 'Владелец платформы'
      );

      setShowPayoutModal(false);
      setPayoutPartner(null);
      setNotice(`✓ Выплата ${formatRubles(payoutAmountRub)} партнеру ${payoutPartner.name} успешно зафиксирована в реестре!`);
      loadData();
      setTimeout(() => setNotice(null), 5000);
    } catch (err: any) {
      console.error('Payout failed:', err);
      alert('Ошибка при фиксации выплаты');
    } finally {
      setIsSubmittingPayout(false);
    }
  };

  const handleApprovePartner = async (partnerId: string) => {
    if (approvingPartnerId) return;
    setActionErrorMsg(null);
    setApprovingPartnerId(partnerId);
    try {
      const updated = await PartnersRepository.approve(partnerId, user?.name || 'Владелец DomExit');
      if (updated) {
        setPartners((prev) => prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)));
        const okMsg = `✓ Партнер ${updated.name} успешно одобрен! Сгенерирован код: ${updated.referralCode}. Роль partner присвоена.`;
        setNotice(okMsg);
        showDownloadToast(okMsg, 'success');
        await loadData();
        setTimeout(() => setNotice(null), 6000);
      }
    } catch (err: any) {
      const errMsg = `Ошибка при одобрении партнера: ${err?.message || 'Сбой сохранения'}`;
      setActionErrorMsg(errMsg);
      showDownloadToast(errMsg, 'error');
    } finally {
      setApprovingPartnerId(null);
    }
  };

  const handleRejectPartner = (partnerId: string) => {
    setActionErrorMsg(null);
    setRejectReasonInput('Несоответствие критериям аккредитации');
    setRejectModalPartnerId(partnerId);
  };

  const handleConfirmRejectPartner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectModalPartnerId || !rejectReasonInput.trim()) return;
    setIsRejectingPartner(true);
    setActionErrorMsg(null);
    try {
      const updated = await PartnersRepository.reject(
        rejectModalPartnerId,
        rejectReasonInput.trim(),
        user?.name || 'Владелец DomExit'
      );
      if (updated) {
        setPartners((prev) => prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)));
        setNotice(`Заявка партнера ${updated.name} отклонена.`);
        void loadData();
        setTimeout(() => setNotice(null), 5000);
      }
      setRejectModalPartnerId(null);
    } catch (err: any) {
      setActionErrorMsg(`Ошибка при отклонении заявки: ${err?.message || 'Сбой сохранения'}`);
    } finally {
      setIsRejectingPartner(false);
    }
  };

  const handleCreatePartner = async (e: React.FormEvent) => {
    e.preventDefault();
    setPartnerFormError(null);

    if (!newPartnerName.trim() || !newPartnerOrg.trim()) {
      setPartnerFormError('Заполните ФИО и название организации.');
      return;
    }

    if (!isValidRussianPhone(newPartnerPhone)) {
      setPartnerFormError('Укажите корректный российский номер телефона (+7 XXX XXX-XX-XX).');
      return;
    }

    try {
      setIsSubmittingPartner(true);
      const generatedCode = `PART-${Math.floor(1000 + Math.random() * 9000)}`;

      await PartnersRepository.add({
        name: newPartnerName.trim(),
        organization: newPartnerOrg.trim(),
        category: newPartnerCategory,
        phone: newPartnerPhone,
        referralCode: generatedCode,
        status: 'approved',
      });

      setShowAddPartnerModal(false);
      setNewPartnerName('');
      setNewPartnerOrg('');
      setNewPartnerPhone('+7 (');
      setNotice(`✓ Новый брокер ${newPartnerName} успешно зарегистрирован с кодом ${generatedCode}!`);
      loadData();
      setTimeout(() => setNotice(null), 5000);
    } catch (err: any) {
      setPartnerFormError(err?.message || 'Ошибка регистрации партнера');
    } finally {
      setIsSubmittingPartner(false);
    }
  };

  // Metrics
  const getPartnerLeads = (p: PartnerEntry) => partnerLeadCounts[p.id] ?? p.leadsCountMonthly ?? 0;
  const totalPaidRub = partners.reduce((sum, p) => sum + (p.paidBonusesRub || 0), 0);
  const totalPendingRub = partners.reduce((sum, p) => sum + (p.pendingBonusesRub || 0), 0);
  const totalLeads = partners.reduce((sum, p) => sum + getPartnerLeads(p), 0);

  // Filtered partners
  const pendingPartners = partners.filter((p) => p.status === 'pending' || (!p.isApproved && p.status !== 'rejected'));
  const approvedPartners = partners.filter((p) => p.status === 'approved' || p.isApproved);

  const filteredPartners = approvedPartners.filter((p) => {
    if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;

    if (commissionStatusFilter === 'in_progress' && (getPartnerLeads(p) === 0 || p.pendingBonusesRub === 0)) {
      return false;
    }
    if (commissionStatusFilter === 'payable' && (!p.pendingBonusesRub || p.pendingBonusesRub <= 0)) {
      return false;
    }
    if (commissionStatusFilter === 'paid' && (!p.paidBonusesRub || p.paidBonusesRub <= 0)) {
      return false;
    }

    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.organization.toLowerCase().includes(q) ||
      p.referralCode.toLowerCase().includes(q) ||
      (p.phone && p.phone.includes(q))
    );
  });

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 text-slate-900 pb-20">
      <AdminSidebar />

      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <AdminHeader
          title={
            isEn
              ? 'Broker, Agent Network & Partner Commissions'
              : 'Сеть брокеров, агентов и партнерские вознаграждения'
          }
          subtitle={
            isEn
              ? 'Accredited agents registry, referred sellers tracking, 30-day attribution window & payouts (30,000 ₽ / deal)'
              : 'Реестр аккредитованных агентов, учет направленных продавцов, 30-дневное окно атрибуции и выплаты (30 000 ₽ / сделка)'
          }
        />

        <div className="p-4 sm:p-6 space-y-6 max-w-[1500px] w-full">
          {notice && (
            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-950 font-semibold text-xs flex items-center justify-between shadow-xs animate-fade-in">
              <div className="flex items-center space-x-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>{notice}</span>
              </div>
              <button onClick={() => setNotice(null)} className="text-emerald-700 hover:text-emerald-950 cursor-pointer">
                ✕
              </button>
            </div>
          )}

          {actionErrorMsg && (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 font-semibold text-xs flex items-center justify-between shadow-xs">
              <span>{actionErrorMsg}</span>
              <button onClick={() => setActionErrorMsg(null)} className="text-rose-700 hover:text-rose-950 cursor-pointer">
                ✕
              </button>
            </div>
          )}

          {/* Top Metrics Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs space-y-1">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider">
                <span>Всего партнеров сети</span>
                <Users className="w-4 h-4 text-purple-600" />
              </div>
              <div className="text-2xl font-black text-slate-900 font-mono">
                {partners.length}{' '}
                {isEn
                  ? pluralizeEn(partners.length, 'agent', 'agents')
                  : pluralizeRu(partners.length, ['агент', 'агента', 'агентов'])}
              </div>
              <p className="text-xs text-slate-500">
                Брокеры, юристы и отделы отмен застройщиков
              </p>
            </div>

            <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs space-y-1">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider">
                <span>Выплачено вознаграждений</span>
                <Banknote className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-black text-emerald-700 font-mono">
                {formatRubles(totalPaidRub || 0)}
              </div>
              <p className="text-xs text-emerald-800 font-semibold">
                ✓ Проведено по безналичному расчету
              </p>
            </div>

            <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs space-y-1">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider">
                <span>К выплате (Готовы к переводу)</span>
                <Clock className="w-4 h-4 text-amber-500" />
              </div>
              <div className="text-2xl font-black text-amber-600 font-mono">
                {formatRubles(totalPendingRub || 0)}
              </div>
              <p className="text-xs text-slate-500">
                Фиксированная ставка: 30 000 ₽ за закрытый лот
              </p>
            </div>

            <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs space-y-1">
              <div className="flex items-center justify-between text-slate-500 text-xs font-bold uppercase tracking-wider">
                <span>Передано клиентов за месяц</span>
                <TrendingUp className="w-4 h-4 text-indigo-600" />
              </div>
              <div className="text-2xl font-black text-indigo-700 font-mono">
                {totalLeads}{' '}
                {isEn
                  ? pluralizeEn(totalLeads, 'lead', 'leads')
                  : pluralizeRu(totalLeads, ['лид', 'лида', 'лидов'])}
              </div>
              <p className="text-xs text-indigo-800 font-semibold">
                30-дневное окно cookie/localStorage атрибуции
              </p>
            </div>
          </div>

          {/* Pending Partner Applications Section (Awaiting Owner Approval) */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between flex-wrap gap-2 bg-slate-50/60">
              <div className="flex items-center space-x-2.5">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <h3 className="font-black text-sm text-slate-900">
                  Заявки на партнёрство (Ожидают одобрения)
                </h3>
              </div>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-black ${
                pendingPartners.length > 0
                  ? 'bg-amber-100 text-amber-900 border border-amber-300'
                  : 'bg-slate-100 text-slate-600'
              }`}>
                {pendingPartners.length} {pluralizeRu(pendingPartners.length, ['заявка', 'заявки', 'заявок'])}
              </span>
            </div>

            {pendingPartners.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Нет ожидающих заявок на партнерство. Все поступившие анкеты обработаны.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {pendingPartners.map((p) => (
                  <div key={p.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/80 transition-colors">
                    <div className="space-y-1.5 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-black text-sm text-slate-900">{p.name}</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold">
                          {p.category === 'mortgage_broker' && 'Ипотечный брокер'}
                          {p.category === 'developer_cancellation' && 'Отдел отмен застройщика'}
                          {p.category === 'lawyer' && 'Юрист по недвижимости'}
                          {p.category === 'trade_in_developer' && 'Трейд-ин партнер'}
                          {!['mortgage_broker', 'developer_cancellation', 'lawyer', 'trade_in_developer'].includes(p.category) && p.category}
                        </span>
                        <span className="text-xs text-slate-400 font-mono">
                          {p.timestamp ? new Date(p.timestamp).toLocaleString('ru-RU') : ''}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2 text-xs text-slate-600">
                        <div>
                          <span className="text-slate-400 block text-xs">Организация / Опыт:</span>
                          <span className="font-semibold text-slate-800">{p.organization || 'Не указана'}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-xs">Телефон:</span>
                          <span className="font-mono font-semibold text-slate-800">{p.phone}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-xs">Email:</span>
                          <span className="font-mono text-slate-800">{p.email || 'Не указан'}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-xs">ИНН:</span>
                          <span className="font-mono text-slate-800">{p.inn || 'Не указан'}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={approvingPartnerId === p.id}
                        onClick={() => handleApprovePartner(p.id)}
                        className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold text-xs shadow-xs transition-colors flex items-center space-x-1.5 cursor-pointer"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{approvingPartnerId === p.id ? 'Одобрение...' : 'Одобрить партнёра'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={approvingPartnerId === p.id}
                        onClick={() => handleRejectPartner(p.id)}
                        className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white hover:bg-rose-50 disabled:opacity-60 text-rose-700 border border-rose-300 font-bold text-xs transition-colors cursor-pointer"
                      >
                        <span>Отклонить</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Controls: Search, Filters & Add Partner Button */}
          <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-xs flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  placeholder="Поиск по имени, организации, коду..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-purple-500 bg-slate-50 focus:bg-white"
                />
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as any)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white focus:outline-none"
              >
                <option value="all">Все категории партнеров</option>
                <option value="mortgage_broker">Ипотечные брокеры</option>
                <option value="developer_cancellation">Отделы отмен застройщиков</option>
                <option value="lawyer">Юристы по недвижимости</option>
                <option value="trade_in_developer">Трейд-ин агентства</option>
              </select>

              <select
                value={commissionStatusFilter}
                onChange={(e) => setCommissionStatusFilter(e.target.value as any)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white focus:outline-none"
              >
                <option value="all">Все статусы выплат</option>
                <option value="payable">К выплате (Есть остаток)</option>
                <option value="in_progress">В обработке</option>
                <option value="paid">Выплачено</option>
              </select>
            </div>

            <div className="flex items-center space-x-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setReconciliationPartner(filteredPartners[0] || null);
                  setShowReconciliationModal(true);
                }}
                className="px-3.5 py-2.5 rounded-2xl bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs flex items-center justify-center space-x-1.5 transition-colors shadow-xs cursor-pointer"
                title="Сформировать единый или индивидуальный акт сверки расчетов"
              >
                <FileText className="w-4 h-4 text-purple-400" />
                <span>Сформировать акт сверки</span>
              </button>

              <button
                type="button"
                onClick={() => setShowAddPartnerModal(true)}
                className="px-4 py-2.5 rounded-2xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs flex items-center justify-center space-x-1.5 transition-colors shadow-xs cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Зарегистрировать брокера</span>
              </button>
            </div>
          </div>

          {/* Brokers & Referral Ledger Table */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-xs border-b border-slate-200 font-bold">
                  <tr>
                    <th className="py-3 px-4">Брокер / Партнер</th>
                    <th className="py-3 px-4">Категория</th>
                    <th className="py-3 px-4">Персональная реф-ссылка (30 дней)</th>
                    <th className="py-3 px-4">Передано лидов</th>
                    <th className="py-3 px-4">Начислено / Выплачено</th>
                    <th className="py-3 px-4 text-right">Действие</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPartners.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        Партнеров по заданному фильтру не найдено.
                      </td>
                    </tr>
                  ) : (
                    filteredPartners.map((partner) => {
                      const hasPending = (partner.pendingBonusesRub || 0) > 0;

                      return (
                        <tr key={partner.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="font-bold text-slate-900 text-sm">
                              {decodeHtmlEntities(partner.name)}
                            </div>
                            <div className="text-xs text-slate-500 flex items-center space-x-1 mt-0.5">
                              <Building2 className="w-3 h-3 text-slate-400" />
                              <span>{partner.organization}</span>
                            </div>
                            <div className="text-xs text-slate-400 font-mono mt-0.5">
                              {partner.phone}
                            </div>
                          </td>

                          <td className="py-3.5 px-4">
                            <span className="px-2.5 py-1 rounded-md bg-purple-50 text-purple-800 text-xs font-bold border border-purple-200">
                              {partner.category === 'mortgage_broker' && 'Ипотечный брокер'}
                              {partner.category === 'developer_cancellation' && 'Отдел отмен застройщика'}
                              {partner.category === 'lawyer' && 'Юрист по недвижимости'}
                              {partner.category === 'trade_in_developer' && 'Трейд-ин партнер'}
                              {!['mortgage_broker', 'developer_cancellation', 'lawyer', 'trade_in_developer'].includes(partner.category) && partner.category}
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <div className="flex items-center space-x-2">
                              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-mono font-bold text-xs border border-slate-200">
                                {partner.referralCode}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyReferralLink(partner.referralCode)}
                                className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold border border-slate-300 flex items-center space-x-1 transition-colors cursor-pointer"
                                title="Скопировать партнерскую ссылку на анкету продавца"
                              >
                                <Copy className="w-3 h-3 text-purple-600" />
                                <span>{copiedLink === partner.referralCode ? 'Скопировано!' : 'Копировать ссылку'}</span>
                              </button>
                            </div>
                            <span className="text-xs text-slate-400 block mt-1 font-mono">
                              /sellers?ref={partner.referralCode}
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <div className="font-mono font-bold text-slate-900 text-sm">
                              {getPartnerLeads(partner)} {pluralizeRu(getPartnerLeads(partner), ['заявка', 'заявки', 'заявок'])}
                            </div>
                            <span className="text-xs text-slate-500">
                              30 000 ₽ за закрытый лот
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <div className="space-y-0.5">
                              <div className="flex items-center space-x-1.5">
                                <span className="text-xs text-slate-500">К выплате:</span>
                                <span className={`font-mono font-bold text-xs ${
                                  hasPending ? 'text-amber-600' : 'text-slate-400'
                                }`}>
                                  {formatRubles(partner.pendingBonusesRub || 0)}
                                </span>
                              </div>
                              <div className="flex items-center space-x-1.5">
                                <span className="text-xs text-slate-500">Выплачено:</span>
                                <span className="font-mono font-bold text-xs text-emerald-700">
                                  {formatRubles(partner.paidBonusesRub || 0)}
                                </span>
                              </div>
                            </div>
                          </td>

                          <td className="py-3.5 px-4 text-right">
                            <div className="flex items-center justify-end space-x-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setReconciliationPartner(partner);
                                  setShowReconciliationModal(true);
                                }}
                                className="p-2 text-slate-500 hover:text-purple-600 rounded-xl hover:bg-purple-50 transition-colors border border-slate-200"
                                title="Сформировать акт сверки по партнеру"
                              >
                                <Printer className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenPayoutModal(partner)}
                                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer ${
                                  hasPending
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200'
                                }`}
                              >
                                {hasPending ? 'Оформить выплату' : 'Провести расчет'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* MODAL: ADD PARTNER */}
      {showAddPartnerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 sm:p-8 space-y-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                <Users className="w-5 h-5 text-purple-600" />
                <span>Регистрация нового партнера сети</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowAddPartnerModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                ✕
              </button>
            </div>

            {partnerFormError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">
                {partnerFormError}
              </div>
            )}

            <form onSubmit={handleCreatePartner} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  ФИО брокера / руководителя *
                </label>
                <input
                  type="text"
                  required
                  placeholder="Иванов Михаил Андреевич"
                  value={newPartnerName}
                  onChange={(e) => setNewPartnerName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-purple-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Название организации / Агентства недвижимости *
                </label>
                <input
                  type="text"
                  required
                  placeholder="АН «Главный Квартал» / ИП Иванов"
                  value={newPartnerOrg}
                  onChange={(e) => setNewPartnerOrg(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-purple-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Категория:
                  </label>
                  <select
                    value={newPartnerCategory}
                    onChange={(e) => setNewPartnerCategory(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white"
                  >
                    <option value="mortgage_broker">Ипотечный брокер</option>
                    <option value="developer_cancellation">Отдел отмен застройщика</option>
                    <option value="lawyer">Юрист по недвижимости</option>
                    <option value="trade_in_developer">Трейд-ин партнер</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Телефон (+7) *
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="+7 (999) 000-00-00"
                    value={newPartnerPhone}
                    onChange={(e) => setNewPartnerPhone(formatRussianPhoneInput(e.target.value))}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:border-purple-500"
                  />
                </div>
              </div>

              <div className="p-3 bg-purple-50 rounded-2xl border border-purple-200 text-xs text-purple-900 space-y-1">
                <span className="font-bold block">Правила партнерской программы DomExit:</span>
                <p className="text-xs text-purple-800">
                  Партнеру присваивается уникальный реферальный код. При переходе клиента по ссылке код сохраняется в браузере на 30 дней. При закрытии сделки начисляется 30 000 ₽.
                </p>
              </div>

              <div className="flex justify-end space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddPartnerModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPartner}
                  className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                >
                  {isSubmittingPartner ? 'Сохранение...' : 'Зарегистрировать'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: PAYOUT CONFIRMATION */}
      {showPayoutModal && payoutPartner && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 sm:p-8 space-y-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2 text-emerald-600">
                <Banknote className="w-5 h-5" />
                <h3 className="text-base font-bold text-slate-900">
                  Оформление выплаты вознаграждения
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowPayoutModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-1">
              <div className="font-bold text-slate-900">
                Партнер: {decodeHtmlEntities(payoutPartner.name)} ({decodeHtmlEntities(payoutPartner.organization)})
              </div>
              <div className="text-slate-500 font-mono">
                Реф-код: {payoutPartner.referralCode} • Телефон: {payoutPartner.phone}
              </div>
            </div>

            <form onSubmit={handleConfirmPayoutSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Сумма выплаты (₽) *
                  </label>
                  <input
                    type="number"
                    required
                    min={1000}
                    value={payoutAmountRub}
                    onChange={(e) => setPayoutAmountRub(Number(e.target.value))}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-mono font-bold focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Банк отправитель:
                  </label>
                  <select
                    value={payoutBankName}
                    onChange={(e) => setPayoutBankName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold bg-white"
                  >
                    <option value="Сбербанк">Сбербанк</option>
                    <option value="ВТБ">Банк ВТБ</option>
                    <option value="Альфа-Банк">Альфа-Банк</option>
                    <option value="ДОМ.РФ">Банк ДОМ.РФ</option>
                    <option value="Т-Банк">Т-Банк (Тинькофф)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Номер ПП (Платежки) *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="ПП-49210"
                    value={payoutTxNumber}
                    onChange={(e) => setPayoutTxNumber(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Дата перевода:
                  </label>
                  <input
                    type="date"
                    required
                    value={payoutDate}
                    onChange={(e) => setPayoutDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Назначение платежа / Примечание:
                </label>
                <textarea
                  rows={2}
                  value={payoutNotes}
                  onChange={(e) => setPayoutNotes(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex justify-end space-x-3 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowPayoutModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPayout}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                >
                  {isSubmittingPayout ? 'Фиксация...' : 'Подтвердить исполнение выплаты'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* MODAL: RECONCILIATION STATEMENT */}
      {showReconciliationModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-2xl w-full p-6 sm:p-8 space-y-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2 text-purple-600">
                <FileText className="w-5 h-5" />
                <h3 className="text-base font-bold text-slate-900">
                  Акт сверки взаимных расчетов с агентом
                </h3>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 rounded-xl bg-purple-50 text-purple-700 hover:bg-purple-100 font-bold text-xs flex items-center space-x-1.5 transition-colors cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Печать / Экспорт</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowReconciliationModal(false)}
                  className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            </div>

            {reconciliationPartner ? (
              <div className="space-y-4 text-xs text-slate-700">
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-slate-200 pb-2">
                    <span className="font-bold text-slate-900 text-sm">{decodeHtmlEntities(reconciliationPartner.name)}</span>
                    <span className="font-mono text-purple-700 font-bold bg-purple-50 px-2 py-0.5 rounded border border-purple-200">
                      Код партнера: {reconciliationPartner.referralCode}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-600">
                    <div>Организация: <strong className="text-slate-800">{reconciliationPartner.organization}</strong></div>
                    <div>Телефон: <strong className="text-slate-800">{reconciliationPartner.phone}</strong></div>
                    <div>Статус договора: <strong className="text-emerald-700">Активен (Оферта партнерской программы)</strong></div>
                    <div>Дата акта: <strong className="text-slate-800">{new Date().toLocaleDateString('ru-RU')}</strong></div>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-2xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-100 text-slate-600 font-bold text-xs">
                      <tr>
                        <th className="py-2.5 px-3">Параметр взаиморасчетов</th>
                        <th className="py-2.5 px-3 text-right">Показатель</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      <tr>
                        <td className="py-2.5 px-3">Количество переданных заявок (лидов)</td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {getPartnerLeads(reconciliationPartner)}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-3">Тариф вознаграждения за закрытый лот</td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-700">30 000 ₽</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-3">Сумма фактически выплаченных средств</td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                          {formatRubles(reconciliationPartner.paidBonusesRub || 0)}
                        </td>
                      </tr>
                      <tr className="bg-amber-50/50">
                        <td className="py-2.5 px-3 font-bold text-slate-800">Текущий остаток к перечислению</td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-amber-700 text-sm">
                          {formatRubles(reconciliationPartner.pendingBonusesRub || 0)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="p-3 bg-purple-50/50 rounded-xl border border-purple-100 text-xs text-purple-950">
                  Настоящий акт фиксирует состояние расчетов между платформой «DomExit» и партнером на текущую дату. Выплата комиссионного вознаграждения осуществляется безналичным расчетом в соответствии с агентским соглашением.
                </div>
              </div>
            ) : (
              <div className="py-8 text-center text-slate-400">
                Выберите партнера для формирования акта сверки.
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowReconciliationModal(false)}
                className="px-5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}

      {rejectModalPartnerId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <form
            onSubmit={handleConfirmRejectPartner}
            className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4"
          >
            <h3 className="text-base font-black text-slate-900">Отклонение заявки партнёра</h3>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Причина отклонения *
              </label>
              <textarea
                rows={3}
                required
                value={rejectReasonInput}
                onChange={(e) => setRejectReasonInput(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-rose-500"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRejectModalPartnerId(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={isRejectingPartner || !rejectReasonInput.trim()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
              >
                {isRejectingPartner ? 'Отклонение...' : 'Подтвердить отклонение'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
