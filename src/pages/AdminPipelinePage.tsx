import React, { useState, useEffect } from 'react';

import { Link, useSearchParams } from 'react-router-dom';

import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/LanguageContext';

import { formatRubles } from '../utils/formatters';

import { AdminSidebar } from '../components/layout/AdminSidebar';

import { AdminHeader } from '../components/layout/AdminHeader';

import { DealsRepository } from '../dal/repositories/DealsRepository';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { EmployeesRepository } from '../dal/repositories/EmployeesRepository';
import { apiClient } from '../services/apiClient';

import { DatabaseGateway } from '../dal/DatabaseGateway';

import { AuditLogsRepository } from '../dal/repositories/AuditLogsRepository';

import { DealTrack, Lot, DocumentMetadata } from '../types';
import { StorageService } from '../dal/StorageService';
import { CuratorChatRepository } from '../dal/repositories/CuratorChatRepository';
import { CuratorChatWidget } from '../components/chat/CuratorChatWidget';
import { downloadDocumentFile } from '../utils/downloadManager';
import { getEmployeeAliases, matchesEmployeeAliases } from '../components/admin/employeeAliasMatcher';

import {
  CheckCircle2,
  AlertTriangle,
  Plus,
  X,
  MessageSquare,
  FileText,
  Download,
  Eye,
  ExternalLink,
  ShieldCheck,
  Building2,
  User,
  Sliders,
  Clock,
  ChevronRight,
} from 'lucide-react';



export const AdminPipelinePage: React.FC = () => {

  const { user } = useAuth();
  const { language } = useLanguage();
  const isEn = language === 'en';
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearchQuery = (searchParams.get('q') || '').trim();

  const [deals, setDeals] = useState<DealTrack[]>([]);

  const [activeRouteFilter, setActiveRouteFilter] = useState<string>('all');

  const [urgentOnly, setUrgentOnly] = useState<boolean>(false);

  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // CRM Slide-Over Drawer & Curator Chat State
  const [selectedDealForDrawer, setSelectedDealForDrawer] = useState<DealTrack | null>(null);
  const [drawerTab, setDrawerTab] = useState<'overview' | 'chat'>('overview');
  const [drawerLot, setDrawerLot] = useState<Lot | null>(null);
  const [drawerDocs, setDrawerDocs] = useState<DocumentMetadata[]>([]);
  const [loadingDrawerDocs, setLoadingDrawerDocs] = useState<boolean>(false);
  const [unreadMap, setUnreadMap] = useState<Record<string, number>>({});



  const isEmployee = Boolean(
    user && (user.activeRole === 'employee' || (user.role === 'employee' && user.activeRole !== 'owner'))
  );

  const currentEmployeeId = user?.assignedEmployeeId || (isEmployee ? user?.id || '' : '');

  const operatorName =
    user?.name || (isEmployee ? (isEn ? 'DomExit Curator' : 'Куратор DomExit') : isEn ? 'Platform Owner' : 'Владелец платформы');



  useEffect(() => {

    async function loadDeals() {
      const employeeAliases = getEmployeeAliases(user);
      const [allDeals, allLots, curators] = await Promise.all([
        apiClient
          .get<{ items?: DealTrack[] }>('/api/data/deals?fields=summary', { skipCache: true })
          .then((r) => (Array.isArray(r?.items) ? r.items : []))
          .catch(() => DealsRepository.getSummary()),
        LotsRepository.getAll({ includePendingApproval: true }),
        EmployeesRepository.getAssignableCurators().catch(() => []),
      ]);

      const curatorNameById = new Map<string, string>();
      for (const c of curators) {
        if (c?.id && c?.name) curatorNameById.set(String(c.id), c.name);
        if ((c as any)?.userId && c?.name) curatorNameById.set(String((c as any).userId), c.name);
        if ((c as any)?.assignedEmployeeId && c?.name) curatorNameById.set(String((c as any).assignedEmployeeId), c.name);
      }
      const lotByCode = new Map<string, Lot>();
      for (const l of allLots) {
        if (l.lotCode) lotByCode.set(String(l.lotCode).toUpperCase(), l);
      }

      const enrichedDeals = allDeals.map((d) => {
        const linkedLot = d.lotCode ? lotByCode.get(String(d.lotCode).toUpperCase()) : undefined;
        const assignedId = String(
          (d as any).assignedCuratorId ||
            d.assignedEmployeeId ||
            (linkedLot as any)?.assignedCuratorId ||
            linkedLot?.assignedEmployeeId ||
            ''
        ).trim();
        const rawCuratorName = String(
          (d as any).assignedCuratorName ||
            (d as any).assignedEmployeeName ||
            d.curatorName ||
            (linkedLot as any)?.assignedCuratorName ||
            linkedLot?.assignedEmployeeName ||
            linkedLot?.curator?.name ||
            ''
        ).trim();
        const resolvedCuratorName =
          rawCuratorName && rawCuratorName !== 'Ожидает назначения куратора'
            ? rawCuratorName
            : (assignedId && curatorNameById.get(assignedId)) ||
              (isEmployee &&
              (matchesEmployeeAliases(d, employeeAliases) || matchesEmployeeAliases(linkedLot, employeeAliases))
                ? user?.name || ''
                : '') ||
              rawCuratorName ||
              'Ожидает назначения куратора';
        const normalizedStage =
          (d.stage as string) === 'buyer_selected' ? ('closing_escrow' as DealTrack['stage']) : d.stage;
        return {
          ...d,
          stage: normalizedStage,
          assignedEmployeeId: d.assignedEmployeeId || assignedId || undefined,
          curatorName: resolvedCuratorName,
        };
      });

      let data: DealTrack[];
      if (isEmployee) {
        const assignedLotCodes = new Set(
          allLots
            .filter((l) => matchesEmployeeAliases(l, employeeAliases))
            .map((l) => String(l.lotCode || '').toUpperCase())
        );
        data = enrichedDeals.filter(
          (d) =>
            matchesEmployeeAliases(d, employeeAliases) ||
            (d.lotCode && assignedLotCodes.has(String(d.lotCode).toUpperCase())) ||
            Boolean(user?.name && d.curatorName === user.name)
        );
      } else {
        data = enrichedDeals;
      }

      const seenDealKeys = new Set<string>();
      const deduplicatedDeals = data.filter((d) => {
        const key = (d.dealId || d.id || d.lotCode || '').toUpperCase();
        if (!key || seenDealKeys.has(key)) return false;
        seenDealKeys.add(key);
        return true;
      });
      setDeals(deduplicatedDeals);

    }

    loadDeals();

    const unsub = DatabaseGateway.subscribe(() => {

      loadDeals();

    });

    return unsub;
  }, [isEmployee, currentEmployeeId]);

  // Load details & documents when a deal is selected in Slide-Over Drawer
  useEffect(() => {
    const isOpen = Boolean(selectedDealForDrawer);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('domexit:admin_drawer_toggle', { detail: { open: isOpen } })
      );
    }
    if (!selectedDealForDrawer) {
      setDrawerLot(null);
      setDrawerDocs([]);
      return;
    }
    async function loadDrawerDetails() {
      setLoadingDrawerDocs(true);
      try {
        const [lot, docs] = await Promise.all([
          LotsRepository.getByCode(selectedDealForDrawer!.lotCode),
          StorageService.getDocumentsByEntity('lot', selectedDealForDrawer!.lotCode),
        ]);
        setDrawerLot(lot);
        setDrawerDocs(docs);
      } catch (err) {
        console.warn('Failed to load drawer info:', err);
      } finally {
        setLoadingDrawerDocs(false);
      }
    }
    loadDrawerDetails();
    return () => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('domexit:admin_drawer_toggle', { detail: { open: false } })
        );
      }
    };
  }, [selectedDealForDrawer]);

  // Track unread messages for badges
  useEffect(() => {
    async function loadUnreads() {
      const dialogs = await CuratorChatRepository.getRecentDialogs(
        isEmployee ? currentEmployeeId : undefined,
        !isEmployee
      );
      const map: Record<string, number> = {};
      dialogs.forEach((d) => {
        map[d.lotCode] = d.unreadCount;
        if (d.dealId) map[d.dealId] = d.unreadCount;
      });
      setUnreadMap(map);
    }
    loadUnreads();
    const unsub = CuratorChatRepository.subscribe(() => {
      loadUnreads();
    });
    return unsub;
  }, [isEmployee, currentEmployeeId]);



  const moveDealStage = async (deal: DealTrack, nextStage: DealTrack['stage'], nextLabel: string) => {

    const updated = await DealsRepository.updateStage(deal.dealId, nextStage);

    if (updated) {

      setDeals((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));

      const stageNumMap: Record<DealTrack['stage'], number> = {
        initial_audit: 1,
        document_check: 1,
        packaging: 2,
        buyer_matching: 3,
        closing_escrow: 4,
        completed: 5,
      };
      try {
        const lot = await LotsRepository.getByCode(deal.lotCode);
        if (lot) {
          lot.currentStage = stageNumMap[nextStage] || 3;
          if (nextStage === 'closing_escrow') lot.status = 'in_deal';
          else if (nextStage === 'completed') lot.status = 'closed';
          else if (nextStage === 'buyer_matching') lot.status = 'available';
          await LotsRepository.update(lot);
        }
      } catch (lotErr) {
        console.warn('[AdminPipelinePage] Failed to sync lot stage:', lotErr);
      }

      await AuditLogsRepository.addLog({

        lotCode: deal.lotCode,

        dealId: deal.dealId,

        operatorName,

        operatorRole: isEmployee ? 'curator' : 'owner',

        actionType: 'packaging_published',

        title: isEn
          ? `Deal ${deal.dealId} (#${deal.lotCode}) moved to stage: ${nextLabel}`
          : `Сделка ${deal.dealId} (#${deal.lotCode}) переведена на этап: ${nextLabel}`,

        description: isEn
          ? `Operator ${operatorName} updated deal stage in Kanban pipeline.`
          : `Оператор ${operatorName} обновил статус сделки в канбан-воронке.`,

      });



      setToastMsg(
        isEn
          ? `Deal #${deal.lotCode} moved: ${nextLabel}`
          : `Сделка #${deal.lotCode} переведена: ${nextLabel}`
      );

      setTimeout(() => setToastMsg(null), 4000);

    }

  };



  const normalizeRoute = (r?: string) => r || 'ddu_assignment';

  const dduCount = deals.filter((d) => normalizeRoute(d.route) === 'ddu_assignment').length;

  const fastCashCount = deals.filter((d) => normalizeRoute(d.route) === 'fast_cash').length;

  const tradeInCount = deals.filter((d) => normalizeRoute(d.route) === 'trade_in_6').length;

  const urgentCount = deals.filter((d) => {
    const days = Number(d.daysLeft);
    return Number.isFinite(days) && days > 0 && days <= 14;
  }).length;

  const validDayDeals = deals.filter((d) => Number.isFinite(Number(d.daysLeft)) && Number(d.daysLeft) > 0);

  const avgDays =
    validDayDeals.length > 0
      ? (validDayDeals.reduce((acc, d) => acc + Number(d.daysLeft), 0) / validDayDeals.length).toFixed(1)
      : '—';

  const filteredDeals = deals.filter((d) => {
    if (activeRouteFilter !== 'all' && normalizeRoute(d.route) !== activeRouteFilter) return false;

    const days = Number(d.daysLeft);
    if (urgentOnly && (!Number.isFinite(days) || days <= 0 || days > 14)) return false;

    if (urlSearchQuery) {
      const q = urlSearchQuery.toLowerCase();
      const hay = [d.dealId, d.lotCode, d.lotTitle, d.complexName, d.clientName, d.buyerName, d.curatorName]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });



  const columns: {

    stage: DealTrack['stage'];

    title: string;

    next?: DealTrack['stage'];

    nextTitle?: string;

  }[] = [

    {
      stage: 'initial_audit',
      title: isEn ? '1. DDU Legal Audit' : '1. Юридический аудит ДДУ',
      next: 'packaging',
      nextTitle: isEn ? 'To Packaging →' : 'В упаковку →',
    },
    {
      stage: 'packaging',
      title: isEn ? '2. Packaging & Pricing' : '2. Упаковка и ценообразование',
      next: 'buyer_matching',
      nextTitle: isEn ? 'To Matchmaker / Drop →' : 'В подбор / дроп →',
    },
    {
      stage: 'buyer_matching',
      title: isEn ? '3. Staged Matchmaking' : '3. Тактовый подбор (Матчмейкер)',
      next: 'closing_escrow',
      nextTitle: isEn ? 'To Escrow / SBR →' : 'На эскроу / СБР →',
    },
    {
      stage: 'closing_escrow',
      title: isEn ? '4. Escrow Deposit & Closing' : '4. Депонирование и сделка (СБР)',
      next: 'completed',
      nextTitle: isEn ? 'Close Deal →' : 'Завершить сделку →',
    },
    {
      stage: 'completed',
      title: isEn ? '5. Deal Closed (Rosreestr)' : '5. Сделка закрыта (Росреестр)',
    },

  ];



  return (

    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 text-slate-900 pb-20">

      <AdminSidebar />



      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">

        <AdminHeader

          title={

            isEmployee

              ? isEn
                ? 'My Deal Pipeline (Scoped Workspace)'
                : 'Моя воронка сопровождения сделок (Изолированный контур)'

              : isEn
              ? 'Global Exit & Deal Pipeline'
              : 'Глобальная воронка сопровождения выходов и сделок'

          }

          subtitle={
            isEn
              ? 'Kanban management of 214-FZ assignment stages, 152-FZ compliance, and bank escrow settlements'
              : 'Канбан-управление этапами переуступок 214-ФЗ, комплаенса 152-ФЗ и банковских расчетов'
          }

        />



        {toastMsg && (

          <div className="mx-6 mt-4 p-3.5 rounded-2xl bg-emerald-600 text-white font-bold text-xs shadow-lg flex items-center justify-between">

            <div className="flex items-center space-x-2">

              <CheckCircle2 className="w-4 h-4 shrink-0" />

              <span>{toastMsg}</span>

            </div>

            <button onClick={() => setToastMsg(null)} className="text-white/80 hover:text-white cursor-pointer">

              ✕

            </button>

          </div>

        )}



        <div className="p-6 space-y-6 max-w-[1600px] w-full">

          {/* Top Conversion Bar */}

          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">

            <div>

              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">

                {isEmployee
                  ? isEn
                    ? `CURATOR: ${operatorName}`
                    : `КУРАТОР: ${operatorName}`
                  : isEn
                  ? 'INSTITUTIONAL CONTROL'
                  : 'ИНСТИТУЦИОНАЛЬНЫЙ КОНТРОЛЬ'}

              </span>

              <h2 className="text-xl font-black text-slate-900">

                {isEn
                  ? `5-Stage Kanban Pipeline (${deals.length} deals)`
                  : `Канбан-воронка 5 этапов (${deals.length} сделок)`}

              </h2>

            </div>



            <div className="flex items-center space-x-4">

              <div className="bg-white border border-slate-200 rounded-xl px-4 py-2 text-right shadow-xs">

                <span className="text-xs text-slate-500 uppercase block">
                  {isEn ? 'Active in Progress' : 'Активных в работе'}
                </span>

                <span className="text-base font-black text-emerald-700">{deals.length}</span>

              </div>

              <div className="bg-white border border-slate-200 rounded-xl px-4 py-2 text-right shadow-xs">

                <span className="text-xs text-slate-500 uppercase block">
                  {isEn ? 'Avg. Reserve' : 'Средний резерв'}
                </span>

                <span className="text-base font-black text-sky-700">
                  {avgDays === '—' || avgDays === 'NaN' || isNaN(Number(avgDays))
                    ? '—'
                    : isEn
                    ? `${avgDays} d.`
                    : `${avgDays} дн.`}
                </span>

              </div>

            </div>

          </div>



          {/* Route Filters & Controls */}

          <div className="flex flex-wrap items-center justify-between gap-3">

            <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-xl border border-slate-200 text-xs font-semibold">

              {[

                { id: 'all', label: isEn ? `All Routes (${deals.length})` : `Все маршруты (${deals.length})` },

                { id: 'ddu_assignment', label: isEn ? `Route 1: DDU Assignment (${dduCount})` : `Маршрут 1: ДДУ Переуступка (${dduCount})` },

                { id: 'fast_cash', label: isEn ? `Route 2: Fast Cash (${fastCashCount})` : `Маршрут 2: Быстрый кэш (${fastCashCount})` },

                { id: 'trade_in_6', label: isEn ? `Route 3: Trade-In 6% (${tradeInCount})` : `Маршрут 3: Трейд-ин 6% (${tradeInCount})` },

              ].map((r) => (

                <button

                  key={r.id}

                  type="button"

                  onClick={() => setActiveRouteFilter(r.id)}

                  className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${

                    activeRouteFilter === r.id

                      ? 'bg-white text-emerald-800 font-bold shadow-xs'

                      : 'text-slate-600 hover:text-slate-900'

                  }`}

                >

                  {r.label}

                </button>

              ))}

            </div>



            <div className="flex items-center space-x-2">

              <button

                type="button"

                onClick={() => setUrgentOnly(!urgentOnly)}

                className={`px-3 py-2 rounded-xl text-xs font-bold border transition-colors flex items-center space-x-1.5 cursor-pointer shadow-xs ${

                  urgentOnly

                    ? 'bg-rose-600 text-white border-rose-600'

                    : 'bg-white border-rose-200 text-rose-700 hover:bg-rose-50'

                }`}

              >

                <AlertTriangle className="w-3.5 h-3.5" />

                <span>{isEn ? `≤14 days (${urgentCount})` : `≤14 дней (${urgentCount})`}</span>

              </button>



              {urlSearchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    const next = new URLSearchParams(searchParams);
                    next.delete('q');
                    setSearchParams(next);
                  }}
                  className="px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
                  title={isEn ? 'Reset search filter' : 'Сбросить фильтр поиска'}
                >
                  <span>{isEn ? `Search: “${urlSearchQuery}”` : `Поиск: «${urlSearchQuery}»`}</span>
                  <X className="w-3.5 h-3.5" />
                </button>
              )}

              <Link

                to="/sellers"

                title={isEn ? 'Open new seller property intake form' : 'Открыть анкету добавления нового объекта продавца'}

                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all flex items-center space-x-1.5 shadow-md shadow-emerald-600/20"

               aria-label={isEn ? 'Open new seller property intake form' : 'Открыть анкету добавления нового объекта продавца'}>

                <Plus className="w-3.5 h-3.5 stroke-[3]" />

                <span>{isEn ? 'Add Property (Seller Form)' : 'Добавить объект (форма продавца)'}</span>

              </Link>

            </div>

          </div>



          {/* Zero-State or 5 Interactive Kanban Columns */}

          {deals.length === 0 ? (

            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-4 my-8 shadow-xs">

              <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-200 flex items-center justify-center mx-auto shadow-xs">

                <CheckCircle2 className="w-8 h-8" />

              </div>

              <div className="max-w-md mx-auto space-y-2">

                <h3 className="text-lg font-bold text-slate-900">

                  {isEn
                    ? 'No active deals in audit — awaiting incoming seller requests'
                    : 'Нет активных сделок на аудите — ожидаются входящие заявки от дольщиков'}

                </h3>

                <p className="text-xs text-slate-500">

                  {isEn
                    ? 'All incoming 214-FZ assignment requests automatically enter this Kanban after initial scoring.'
                    : 'Все входящие запросы на переуступку по 214-ФЗ автоматически поступают в этот канбан после первичного скоринга.'}

                </p>

              </div>

              <Link

                to="/sellers"

                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-md inline-flex items-center space-x-2"

              >

                <Plus className="w-4 h-4" />

                <span>{isEn ? 'Submit DDU Exit Request' : 'Подать заявку на выход из ДДУ'}</span>

              </Link>

            </div>

          ) : (

            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4 items-start">

            {columns.map((col) => {

              const colDeals = filteredDeals.filter(

                (d) =>

                  d.stage === col.stage ||
                  (col.stage === 'initial_audit' && (d.stage as any) === 'document_check')

              );

              const colVolume = colDeals.reduce((sum, d) => sum + d.sellerReturnRub, 0);



              return (

                <div

                  key={col.stage}

                  className="bg-slate-100/70 rounded-2xl border border-slate-200 p-3.5 space-y-3 min-h-[550px] flex flex-col justify-between"

                >

                  <div className="space-y-1 pb-2 border-b border-slate-200">

                    <div className="flex justify-between items-center">

                      <h4 className="text-xs font-bold text-slate-900 tracking-tight truncate">

                        {col.title}

                      </h4>

                      <span className="w-5 h-5 rounded-full bg-white border border-slate-200 text-emerald-700 font-mono font-bold text-xs flex items-center justify-center shadow-xs">

                        {colDeals.length}

                      </span>

                    </div>

                    <span className="text-xs text-slate-500 block font-mono">

                      {isEn ? 'Volume' : 'Объем'}: {formatRubles(colVolume)}

                    </span>

                  </div>



                  <div className="space-y-3 flex-1 overflow-y-auto">

                    {colDeals.length === 0 ? (

                      <div className="py-12 text-center text-xs text-slate-400">

                        {isEn ? 'No active deals at this stage' : 'Нет активных сделок на этапе'}

                      </div>

                    ) : (

                      colDeals.map((deal) => (

                        <div

                          key={deal.id}

                          className="bg-white border border-slate-200/90 hover:border-emerald-300 rounded-xl p-3.5 space-y-2.5 transition-all shadow-xs"

                        >

                          <div className="flex justify-between items-center text-xs">
                            <span className="font-mono font-bold text-slate-800">
                              #{deal.lotCode}
                            </span>

                            <div className="flex items-center space-x-1.5">
                              {unreadMap[deal.lotCode] > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full bg-emerald-500 text-slate-950 font-black text-xs flex items-center space-x-0.5 animate-pulse">
                                  <MessageSquare className="w-2.5 h-2.5" />
                                  <span>{unreadMap[deal.lotCode]}</span>
                                </span>
                              )}
                              <span
                                className={`px-1.5 py-0.5 rounded text-xs font-bold ${
                                  deal.daysLeft <= 6
                                    ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {deal.daysLeft === 0
                                  ? isEn
                                    ? 'Closed'
                                    : 'Закрыто'
                                  : Number.isFinite(Number(deal.daysLeft))
                                  ? isEn
                                    ? `SLA: ${deal.daysLeft} d.`
                                    : `SLA: ${deal.daysLeft} дн.`
                                  : 'SLA: —'}
                              </span>
                            </div>
                          </div>



                          <div>

                            <h5 className="font-bold text-xs text-slate-900 leading-tight">

                              {deal.lotTitle}

                            </h5>

                            <span className="text-xs text-slate-500 block mt-0.5">

                              {deal.developer} • {isEn ? 'Client' : 'Клиент'}:{' '}
                              {deal.clientName?.trim() || (isEn ? 'Not specified' : 'Не указан')}

                            </span>

                          </div>



                          <div className="p-2 bg-slate-50 border border-slate-100 rounded-lg text-xs space-y-0.5 font-mono">

                            <div className="flex justify-between text-emerald-700 font-bold">

                              <span>{isEn ? 'Return:' : 'Возврат:'}</span>

                              <span>{formatRubles(deal.sellerReturnRub)}</span>

                            </div>

                            <div className="flex justify-between text-slate-500">

                              <span>{isEn ? 'Discount:' : 'Дисконт:'}</span>

                              <span>-{formatRubles(deal.discountRub)}</span>

                            </div>

                          </div>



                          {/* Direct Operational Links */}

                          <div className="grid grid-cols-2 gap-1.5 text-xs font-bold">

                            <Link

                              to={`/admin/legal-audit/${deal.lotCode}`}

                              className="py-1 px-2 rounded bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-center"

                            >

                              {isEn ? '⚖️ Audit' : '⚖️ Аудит'}

                            </Link>

                            <Link

                              to={

                                deal.stage === 'closing_escrow'

                                  ? `/admin/closing/${deal.dealId}`

                                  : deal.stage === 'buyer_matching'

                                  ? `/admin/matchmaker/${deal.lotCode}`

                                  : `/admin/packaging/${deal.lotCode}`

                              }

                              className="py-1 px-2 rounded bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-center"

                            >

                              {deal.stage === 'closing_escrow'

                                ? isEn
                                  ? '🏦 Escrow'
                                  : '🏦 Эскроу'

                                : deal.stage === 'buyer_matching'

                                ? isEn
                                  ? '👥 Matching'
                                  : '👥 Подбор'

                                : isEn
                                ? '📦 Packaging'
                                : '📦 Упаковка'}

                            </Link>

                          </div>



                          <div className="flex items-center space-x-2 text-xs text-slate-500">

                            <span className="text-emerald-700 flex items-center space-x-1 font-semibold">

                              <CheckCircle2 className="w-3 h-3" />

                              <span>{isEn ? 'FSSP: Clear' : 'ФССП: Чисто'}</span>

                            </span>

                            <span>•</span>

                            <span className="truncate">{deal.curatorName}</span>

                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDealForDrawer(deal);
                              setDrawerTab('overview');
                            }}
                            className="w-full py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-all flex items-center justify-center space-x-1.5 shadow-2xs cursor-pointer"
                          >
                            <Sliders className="w-3 h-3 text-emerald-400" />
                            <span>Панель сделки & Чат</span>
                          </button>

                          {col.next && (

                            <button

                              type="button"

                              onClick={() =>

                                moveDealStage(deal, col.next!, col.nextTitle || col.next!)

                              }

                              className="w-full py-1.5 rounded-lg bg-slate-100 hover:bg-emerald-600 hover:text-white text-slate-700 text-xs font-bold transition-all flex items-center justify-center space-x-1 border border-slate-200 shadow-xs cursor-pointer"

                            >

                              <span>{col.nextTitle}</span>

                            </button>

                          )}

                        </div>

                      ))

                    )}

                  </div>

                </div>

              );

            })}

          </div>

          )}

        </div>

      </div>

      {/* CRM SLIDE-OVER DRAWER FOR DEAL & CURATOR CHAT */}
      {selectedDealForDrawer && (
        <div className="fixed inset-0 z-50 overflow-hidden bg-slate-950/60 backdrop-blur-xs animate-fade-in flex justify-end">
          <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
            {/* Drawer Header */}
            <div className="p-5 bg-gradient-to-r from-slate-900 via-slate-800 to-emerald-950 text-white flex items-center justify-between shrink-0">
              <div>
                <div className="flex items-center space-x-2">
                  <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono text-xs font-bold border border-emerald-400/30">
                    #{selectedDealForDrawer.lotCode}
                  </span>
                  <span className="text-xs text-slate-300">
                    {isEn ? `Deal ${selectedDealForDrawer.dealId}` : `Сделка ${selectedDealForDrawer.dealId}`}
                  </span>
                </div>
                <h3 className="text-lg font-black text-white mt-1">
                  {selectedDealForDrawer.lotTitle || selectedDealForDrawer.developer}
                </h3>
                <p className="text-xs text-slate-300">
                  {isEn ? 'Client' : 'Клиент'}:{' '}
                  {selectedDealForDrawer.clientName?.trim() || (isEn ? 'Not specified' : 'Не указан')} •{' '}
                  {isEn ? 'Assigned' : 'Ответственный'}:{' '}
                  {selectedDealForDrawer.curatorName?.trim() || (isEn ? 'DomExit Curator' : 'Куратор DomExit')}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedDealForDrawer(null)}
                aria-label={isEn ? 'Close deal drawer' : 'Закрыть панель сделки'}
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex items-center border-b border-slate-200 px-6 pt-3 bg-slate-50 gap-4 shrink-0">
              <button
                type="button"
                onClick={() => setDrawerTab('overview')}
                className={`pb-3 text-xs font-bold border-b-2 flex items-center space-x-2 transition-colors cursor-pointer ${
                  drawerTab === 'overview'
                    ? 'border-emerald-600 text-emerald-800'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <FileText className="w-4 h-4" />
                <span>{isEn ? `Dossier & Documents (${drawerDocs.length})` : `Досье и документы (${drawerDocs.length})`}</span>
              </button>

              <button
                type="button"
                onClick={() => setDrawerTab('chat')}
                className={`pb-3 text-xs font-bold border-b-2 flex items-center space-x-2 transition-colors cursor-pointer relative ${
                  drawerTab === 'chat'
                    ? 'border-emerald-600 text-emerald-800'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <MessageSquare className="w-4 h-4 text-emerald-600" />
                <span>{isEn ? 'Client Chat' : 'Чат с клиентом'}</span>
                {(unreadMap[selectedDealForDrawer.lotCode] || 0) > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-500 text-slate-950 font-black text-xs">
                    {unreadMap[selectedDealForDrawer.lotCode]}
                  </span>
                )}
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {drawerTab === 'overview' && (
                <div className="space-y-6">
                  {/* Financial Overview */}
                  <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 space-y-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400 block">
                      {isEn ? 'Deal Financial Parameters' : 'Финансовые параметры сделки'}
                    </span>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                      <div>
                        <span className="text-slate-500 block">{isEn ? 'Seller Return:' : 'Возврат продавцу:'}</span>
                        <span className="font-bold text-slate-900 text-sm">
                          {formatRubles(selectedDealForDrawer.sellerReturnRub)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">{isEn ? 'Buyer Discount:' : 'Дисконт покупателю:'}</span>
                        <span className="font-bold text-emerald-700 text-sm">
                          -{formatRubles(selectedDealForDrawer.discountRub)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">{isEn ? 'Route:' : 'Маршрут:'}</span>
                        <span className="font-bold text-slate-900 text-sm">
                          {selectedDealForDrawer.route}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Quick Actions */}
                  <div className="grid grid-cols-3 gap-2">
                    <Link
                      to={`/admin/legal-audit/${selectedDealForDrawer.lotCode}`}
                      className="py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold text-center flex items-center justify-center space-x-1.5 border border-slate-200"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{isEn ? 'Legal Audit' : 'Юр. аудит'}</span>
                    </Link>
                    <Link
                      to={`/admin/packaging/${selectedDealForDrawer.lotCode}`}
                      className="py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold text-center flex items-center justify-center space-x-1.5 border border-slate-200"
                    >
                      <Sliders className="w-3.5 h-3.5 text-indigo-600" />
                      <span>{isEn ? 'Packaging' : 'Упаковка'}</span>
                    </Link>
                    <Link
                      to={`/admin/closing/${selectedDealForDrawer.dealId}`}
                      className="py-2.5 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold text-center flex items-center justify-center space-x-1.5 border border-emerald-200"
                    >
                      <Building2 className="w-3.5 h-3.5 text-emerald-700" />
                      <span>{isEn ? 'Escrow Room' : 'Эскроу комната'}</span>
                    </Link>
                  </div>

                  {/* Document Vault in Drawer */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center space-x-2">
                        <FileText className="w-4 h-4 text-emerald-600" />
                        <span>{isEn ? `Deal Documents (${drawerDocs.length})` : `Документы по сделке (${drawerDocs.length})`}</span>
                      </h4>
                    </div>

                    {loadingDrawerDocs ? (
                      <div className="py-8 text-center text-xs text-slate-500">
                        {isEn ? 'Loading documents...' : 'Загрузка документов...'}
                      </div>
                    ) : drawerDocs.length === 0 ? (
                      <div className="p-6 bg-slate-50 border border-slate-200 rounded-2xl text-center text-xs text-slate-500 space-y-1">
                        <p>
                          {isEn
                            ? `No scans uploaded yet in the secure vault for lot #${selectedDealForDrawer.lotCode}.`
                            : `В защищенном хранилище пока нет загруженных сканов по лоту #${selectedDealForDrawer.lotCode}.`}
                        </p>
                        <p className="text-xs text-slate-400">
                          {isEn ? 'The seller can upload them via the Client Cabinet.' : 'Продавец может загрузить их через Личный кабинет.'}
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {drawerDocs.map((doc) => (
                          <div
                            key={doc.id}
                            className="p-3.5 bg-white border border-slate-200 rounded-2xl flex items-center justify-between gap-3 shadow-2xs hover:border-slate-300 transition-colors"
                          >
                            <div className="flex items-center space-x-3 min-w-0">
                              <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center shrink-0">
                                <FileText className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <span className="text-xs font-bold text-slate-900 block truncate">{doc.name}</span>
                                <span className="text-xs text-slate-400 block">
                                  {doc.categoryLabelRu || doc.category} • {(doc.sizeBytes / 1024).toFixed(1)} {isEn ? 'KB' : 'КБ'}
                                </span>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => downloadDocumentFile(doc)}
                              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center space-x-1.5 shrink-0 transition-colors cursor-pointer"
                              title={isEn ? 'Download document' : 'Скачать документ'}
                              aria-label={isEn ? 'Download document' : 'Скачать документ'}
                            >
                              <Download className="w-3.5 h-3.5 text-emerald-600" />
                              <span>{isEn ? 'Download' : 'Скачать'}</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {drawerTab === 'chat' && (
                <div className="h-[520px]">
                  <CuratorChatWidget
                    isOpen={true}
                    onClose={() => {}}
                    embedded={true}
                    lotCode={selectedDealForDrawer.lotCode}
                    dealId={selectedDealForDrawer.dealId}
                    lotTitle={selectedDealForDrawer.lotTitle}
                    curatorId={selectedDealForDrawer.assignedEmployeeId || currentEmployeeId}
                    curatorName={operatorName}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

    </div>

  );

};

