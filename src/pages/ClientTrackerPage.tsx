import React, { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useLanguage } from '../i18n/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { formatRubles } from '../utils/formatters';
import { DealsRepository } from '../dal/repositories/DealsRepository';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { CandidatesRepository } from '../dal/repositories/CandidatesRepository';
import { EmployeesRepository } from '../dal/repositories/EmployeesRepository';
import { StorageService } from '../dal/StorageService';
import { apiClient } from '../services/apiClient';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { usePublicChannelsStore } from '../stores/usePublicChannelsStore';
import { DocumentVaultModal } from '../components/documents/DocumentVaultModal';
import { UserAvatar } from '../components/shared/UserAvatar';
import {
  getCleanCuratorPhone,
  getCuratorPhoneHref,
  getCuratorTelegramHref,
  getCuratorMaxHref,
} from '../utils/curatorContacts';
import { BuyerCandidate, DealTrack, DocumentMetadata, Employee, Lot } from '../types';
import { securityLogger } from '../dal/telemetry/securityLogger';
import {
  ShieldCheck,
  CheckCircle2,
  Clock,
  Download,
  FolderLock,
  Plus,
  Send,
  Phone,
  MessageSquare,
  ArrowLeft,
  Check,
  FileText,
  ShieldAlert,
  Lock,
  AlertCircle,
} from 'lucide-react';

const STAGE_INDEX_MAP: Record<DealTrack['stage'], number> = {
  initial_audit: 1,
  document_check: 2,
  packaging: 3,
  buyer_matching: 4,
  closing_escrow: 5,
  completed: 5,
};

export const ClientTrackerPage: React.FC = () => {
  const { dealId, token } = useParams<{ dealId?: string; token?: string }>();
  const { language } = useLanguage();
  const { user, openAuthModal } = useAuth();
  const { channels } = usePublicChannelsStore();

  const [deal, setDeal] = useState<DealTrack | null>(null);
  const [lot, setLot] = useState<Lot | null>(null);
  const [offers, setOffers] = useState<BuyerCandidate[]>([]);
  const [docs, setDocs] = useState<DocumentMetadata[]>([]);
  const [curator, setCurator] = useState<Employee | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isVaultOpen, setIsVaultOpen] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const loadTracker = async () => {
    setLoading(true);
    const targetId = dealId || token || user?.activeDealId;
    if (!targetId) {
      setDeal(null);
      setLot(null);
      setOffers([]);
      setDocs([]);
      setLoading(false);
      return;
    }
    const loadedDeal = await DealsRepository.getById(targetId);

    if (!loadedDeal) {
      setDeal(null);
      setLot(null);
      setOffers([]);
      setDocs([]);
      setLoading(false);
      return;
    }

    // IDOR Defense (DomExit Shield 2): Verify user is either deal participant or platform staff
    const isStaff = Boolean(user && (user.role === 'owner' || user.role === 'employee' || user.role === 'admin' || user.activeRole === 'owner' || user.activeRole === 'employee'));
    const isDealParticipant = Boolean(
      user &&
        (user.id === loadedDeal.sellerUserId ||
          user.clientCode?.toUpperCase() === loadedDeal.sellerClientCode?.toUpperCase() ||
          user.id === loadedDeal.buyerUserId ||
          user.clientCode?.toUpperCase() === loadedDeal.buyerClientCode?.toUpperCase())
    );

    if (!isStaff && !isDealParticipant) {
      securityLogger.log(
        'IDOR_ACCESS_DENIED',
        `Попытка несанкционированного доступа к сделке #${targetId} (Пользователь: ${user?.clientCode || 'Аноним'})`,
        'high',
        user?.clientCode
      );
      setDeal(null);
      setLot(null);
      setOffers([]);
      setDocs([]);
      setLoading(false);
      return;
    }

    setDeal(loadedDeal);

    const lotCode = loadedDeal.lotCode;
    const [loadedLot, lotOffers, queueRes, vaultDocs, emps] = await Promise.all([
      LotsRepository.getByCode(lotCode),
      CandidatesRepository.getByLotCode(lotCode),
      apiClient.matching.getLotQueue(lotCode).catch(() => null),
      StorageService.getDocumentsByEntity('lot', lotCode),
      EmployeesRepository.getAssignableCurators(),
    ]);

    const mergedOffers: BuyerCandidate[] =
      queueRes?.ok && Array.isArray(queueRes.queue) && queueRes.queue.length > 0
        ? queueRes.queue.map((app: any) => ({
            id: app.id,
            lotCode: app.lotCode || lotCode,
            code: app.userClientCode || app.userId,
            name: app.userName || app.userEmail || 'Покупатель',
            location: app.city || 'СПб',
            fundingType: 'cash',
            readinessTimeline: '48 ч',
            availableLiquidity: app.offeredPriceRub || loadedLot?.cashPaidBySeller || 0,
            amountRub: app.offeredPriceRub || loadedLot?.cashPaidBySeller || 0,
            requestedTimestamp: app.createdAt || new Date().toISOString(),
            status: (
              app.queueStatus === 'priority_1' || app.queueStatus === 'in_deal' || app.queueStatus === 'completed'
                ? 'priority_reserved'
                : app.queueStatus === 'rejected'
                ? 'declined'
                : 'pending'
            ) as BuyerCandidate['status'],
            timestamp: app.createdAt || new Date().toISOString(),
            matchScore: app.closingScore || app.matchScore || 90,
          }))
        : lotOffers;

    setLot(loadedLot);
    setOffers(mergedOffers);
    setDocs(vaultDocs);

    const assignedId = loadedLot?.assignedEmployeeId || loadedLot?.assignedCuratorId;
    if (assignedId) {
      const assigned = emps.find((e: any) => e.id === assignedId);
      setCurator(
        assigned ||
          (loadedLot?.curator
            ? ({
                id: assignedId,
                name: loadedLot.curator.name,
                role: loadedLot.curator.role,
                phone: loadedLot.curator.phone,
                telegram: loadedLot.curator.telegram,
                photoUrl: loadedLot.curator.photoUrl,
              } as Employee)
            : null)
      );
    } else {
      setCurator(null);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadTracker();
    const unsub = DatabaseGateway.subscribe((col) => {
      if (!col || col === 'deals' || col === 'lots' || col === 'candidates') {
        loadTracker();
      }
    });
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, user?.id]);

  // Authorization check (BOLA / IDOR Protection - OWASP API1 & 152-FZ)
  const isAuthorized = Boolean(
    user &&
      deal &&
      (user.id === deal.sellerUserId ||
        user.id === deal.buyerUserId ||
        user.clientCode === deal.sellerClientCode ||
        user.clientCode === deal.buyerClientCode ||
        user.activeDealId === deal.dealId ||
        user.activeDealId === deal.id ||
        user.activeRole === 'owner' ||
        user.activeRole === 'admin' ||
        user.activeRole === 'employee' ||
        user.role === 'owner' ||
        user.role === 'admin' ||
        user.role === 'employee')
  );

  const handleApproveOffer = async (candidate: BuyerCandidate) => {
    if (!deal || !isAuthorized) return;
    await CandidatesRepository.acceptCandidate(
      deal.lotCode,
      candidate.id,
      user?.name || deal.sellerName || 'Продавец ДДУ'
    );
    setToastMessage(
      `Кандидат ${candidate.code} (${candidate.name}) согласован для открытия аккредитива!`
    );
    await loadTracker();
    setTimeout(() => setToastMessage(null), 5000);
  };

  const handleDeclineOffer = async (candidate: BuyerCandidate) => {
    if (!deal || !isAuthorized) return;
    await CandidatesRepository.updateStatus(candidate.id, 'declined');
    setToastMessage(`Оффер ${candidate.code} отклонен.`);
    await loadTracker();
    setTimeout(() => setToastMessage(null), 3500);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // If deal not found at all
  if (!deal) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl p-8 border border-slate-200 shadow-xl text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center">
            <AlertCircle className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-black text-slate-900">
            {language === 'ru' ? 'Сделка не найдена' : 'Deal Not Found'}
          </h2>
          <p className="text-xs text-slate-500">
            {language === 'ru'
              ? 'Запрошенный идентификатор сделки отсутствует в реестре или был архивирован.'
              : 'The requested deal ID was not found in the registry or has been archived.'}
          </p>
          <Link
            to="/portal"
            className="min-h-[44px] inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{language === 'ru' ? 'Вернуться в личный кабинет' : 'Back to Client Portal'}</span>
          </Link>
        </div>
      </div>
    );
  }

  // If deal exists but user is not authenticated or not party to this deal (BOLA gate)
  if (!isAuthorized) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center px-4 py-12 relative overflow-hidden">
        <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-[500px] h-[500px] bg-rose-600/10 rounded-full blur-3xl pointer-events-none" />

        <div className="max-w-md w-full relative z-10 bg-slate-900/90 border border-slate-800 rounded-3xl p-8 shadow-2xl backdrop-blur-md text-center space-y-6">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-400 shadow-inner">
            <ShieldAlert className="w-8 h-8" />
          </div>

          <div className="space-y-2">
            <span className="px-3 py-1 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/20 text-xs font-bold uppercase tracking-widest inline-block">
              {language === 'ru' ? 'Защищенный контур' : 'Protected Perimeter'}
            </span>
            <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              {language === 'ru' ? 'Доступ к сделке ограничен' : 'Deal Access Restricted'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
              {language === 'ru' ? (
                <>Карточка сделки <span className="text-white font-mono font-bold">{deal.dealId}</span> содержит конфиденциальные персональные данные сторон, сумму договора ДДУ и банковские реквизиты эскроу.</>
              ) : (
                <>Deal <span className="text-white font-mono font-bold">{deal.dealId}</span> contains confidential party data, DDU contract price, and bank escrow details.</>
              )}
            </p>
          </div>

          <div className="pt-2">
            <button
              type="button"
              onClick={() =>
                openAuthModal(
                  language === 'ru'
                    ? 'Авторизуйтесь для доступа к материалам сделки'
                    : 'Sign in to access deal materials'
                )
              }
              className="w-full min-h-[44px] px-5 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center space-x-2 shadow-lg transition-all cursor-pointer"
            >
              <span>{language === 'ru' ? 'Авторизоваться как участник сделки' : 'Sign In as Deal Participant'}</span>
            </button>
          </div>

          <div>
            <Link
              to="/portal"
              className="min-h-[44px] inline-flex items-center space-x-2 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{language === 'ru' ? 'Перейти в личный кабинет' : 'Go to Client Portal'}</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const activeStageNum = deal ? STAGE_INDEX_MAP[deal.stage] || 4 : 4;
  const progressPercent = deal?.stage === 'completed' ? 100 : Math.min(95, activeStageNum * 20);
  const sellerPayout = deal?.sellerReturnRub ?? lot?.cashPaidBySeller ?? 0;
  const estimatedPenaltySaved = Math.round((lot?.dduContractPrice || sellerPayout * 3) * 0.15);
  const targetLotCode = deal?.lotCode || lot?.lotCode || '';

  return (
    <div className="flex flex-col min-h-screen bg-slate-50 pb-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-6 w-full">
        
        {/* Top Breadcrumb */}
        <div className="flex items-center justify-between">
          <Link
            to="/portal?tab=seller"
            className="inline-flex items-center space-x-1.5 text-xs font-bold text-slate-600 hover:text-emerald-700 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{language === 'ru' ? 'Назад в Личный кабинет продавца' : 'Back to Seller Portal'}</span>
          </Link>

          <span className="font-mono text-xs font-bold text-slate-500">
            ID: {deal?.dealId || dealId || '—'}
          </span>
        </div>

        {toastMessage && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-950 text-xs font-bold flex items-center justify-between shadow-sm">
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{toastMessage}</span>
            </div>
            <button type="button" onClick={() => setToastMessage(null)}>
              ✕
            </button>
          </div>
        )}

        {/* 1. Welcome Card & Dedicated Curator */}
        <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                <span>{language === 'ru' ? 'Юридическая проверка пройдена' : 'Legal Audit Passed'}</span>
              </span>
              <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-800 text-xs font-bold">
                <ShieldCheck className="w-3.5 h-3.5 text-sky-600" />
                <span>
                  {language === 'ru' ? 'Эскроу-банк:' : 'Escrow Bank:'}{' '}
                  {lot?.escrowBank ? (language === 'ru' ? `ПАО ${lot.escrowBank}` : lot.escrowBank) : (language === 'ru' ? 'Согласован' : 'Approved')}
                </span>
              </span>
            </div>

            <h1 className="text-xl sm:text-2xl font-black text-slate-950">
              {language === 'ru' ? 'Трекер чистого выхода:' : 'Clean Exit Tracker:'}{' '}
              {lot?.complexName || deal?.lotTitle || (language === 'ru' ? 'Объект ДДУ' : 'DDU Unit')} ({language === 'ru' ? 'Лот' : 'Lot'} #{targetLotCode})
            </h1>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <span className="text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-xl">
                {language === 'ru' ? 'Сумма возврата:' : 'Capital Return:'} {formatRubles(sellerPayout)}
              </span>
              <span className="text-xs font-bold text-slate-700 bg-slate-100 px-3 py-1 rounded-xl">
                {language === 'ru' ? '0 ₽ комиссия продавца (100% возврат)' : '0 ₽ Seller Fee (100% Return)'}
              </span>
            </div>
          </div>

          {/* Dedicated Curator Card */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4 shrink-0 w-full lg:w-auto">
            <div className="flex items-center space-x-3.5">
              <UserAvatar
                src={curator?.photoUrl}
                name={curator?.name || deal?.curatorName || 'Куратор DomExit'}
                size="lg"
                className="border-2 border-emerald-500 shadow-xs shrink-0"
              />
              <div>
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                  {language === 'ru' ? 'Персональный куратор' : 'Dedicated Curator'}
                </span>
                <span className="text-xs font-bold text-slate-900 block">
                  {curator?.name || deal?.curatorName || 'Назначается куратор платформы'}
                </span>
                <span className="text-xs text-emerald-700 font-semibold block">
                  {curator?.role || 'Персональное сопровождение сделки'}
                </span>
              </div>
            </div>

            {(() => {
              const cleanPhone = getCleanCuratorPhone(curator?.phone);
              const phoneHref = getCuratorPhoneHref(cleanPhone);
              const telegramHref = getCuratorTelegramHref(
                curator?.telegram,
                channels.telegramBotUrl,
                channels.telegramChannelUrl
              );
              const maxHref = getCuratorMaxHref(curator?.maxProfile, curator?.whatsapp);
              return (
                <div className="flex items-center gap-2 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-200">
                  <a
                    href={telegramHref}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center space-x-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-all flex-1 sm:flex-initial"
                  >
                    <Send className="w-3 h-3 text-white" />
                    <span>Telegram</span>
                  </a>

                  {phoneHref && (
                    <a
                      href={phoneHref}
                      className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 transition-colors"
                      title={cleanPhone}
                    >
                      <Phone className="w-3.5 h-3.5" />
                    </a>
                  )}

                  {maxHref && (
                    <a
                      href={maxHref}
                      target="_blank"
                      rel="noreferrer"
                      className="p-1.5 rounded-lg bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 text-indigo-800 transition-colors flex items-center justify-center font-bold text-xs"
                      title="Профиль MAX"
                    >
                      <span className="w-4 h-4 rounded bg-indigo-600 text-white font-black flex items-center justify-center text-xs">
                        M
                      </span>
                    </a>
                  )}
                </div>
              );
            })()}
          </div>
        </div>

        {/* 2. Live 5-Step Progress Card & Live Buyer Offers */}
        <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-8">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <h2 className="font-bold text-slate-900 uppercase tracking-wider text-sm">
                {language === 'ru' ? 'Статус сделки в реальном времени' : 'Live Deal Status'}
              </h2>
              <span className="font-bold text-emerald-700 bg-emerald-50 px-3 py-1 rounded-lg">
                {language === 'ru'
                  ? `Прогресс: ${progressPercent}% • Этап ${activeStageNum} из 5`
                  : `Progress: ${progressPercent}% • Stage ${activeStageNum} of 5`}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              {[
                { num: 1, title: language === 'ru' ? '1. Оценка ДДУ' : '1. DDU Valuation', sub: language === 'ru' ? '100% возврат' : '100% return' },
                { num: 2, title: language === 'ru' ? '2. Правовой аудит' : '2. Legal Audit', sub: language === 'ru' ? '5 разделов 214-ФЗ' : '5 axes 214-FZ' },
                { num: 3, title: language === 'ru' ? '3. Упаковка лота' : '3. Lot Packaging', sub: language === 'ru' ? 'Публикация в реестре' : 'Registry listing' },
                { num: 4, title: language === 'ru' ? '4. Подбор покупателя' : '4. Buyer Matching', sub: language === 'ru' ? `${offers.length} офферов` : `${offers.length} offers` },
                { num: 5, title: language === 'ru' ? '5. Аккредитив и ЕГРН' : '5. Escrow & EGRN', sub: language === 'ru' ? 'Выплата кэша' : 'Cash release' },
              ].map((st) => {
                const isDone = deal?.stage === 'completed' || st.num < activeStageNum;
                const isCurrent = deal?.stage !== 'completed' && st.num === activeStageNum;
                return (
                  <div
                    key={st.num}
                    className={`rounded-2xl p-3.5 space-y-1 border ${
                      isCurrent
                        ? 'bg-emerald-50 border-2 border-emerald-500 shadow-sm'
                        : isDone
                        ? 'bg-slate-50 border-slate-200'
                        : 'bg-slate-50 border-slate-200 opacity-60'
                    }`}
                  >
                    <span
                      className={`text-xs font-bold flex items-center space-x-1 ${
                        isCurrent
                          ? 'text-emerald-950 font-black'
                          : isDone
                          ? 'text-emerald-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {isDone && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                      {isCurrent && <Clock className="w-3.5 h-3.5 text-emerald-600" />}
                      <span>{st.title}</span>
                    </span>
                    <span className="text-xs text-slate-500 block">{st.sub}</span>
                  </div>
                );
              })}
            </div>

            {deal && deal.escrowWorkflow && (
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center space-x-2 font-bold text-emerald-950">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    {deal.escrowWorkflow.step === 'curator_review' &&
                      'Подготовка пакета документов куратором перед передачей в банк'}
                    {deal.escrowWorkflow.step === 'bank_escrow_deposit' &&
                      'Шаг 1: Документы переданы в банк • Открывается аккредитив СБР'}
                    {deal.escrowWorkflow.step === 'signing_photos' &&
                      'Шаг 2: Банк подтвердил депонирование средств покупателя на СБР • Сессия подписания'}
                    {deal.escrowWorkflow.step === 'bank_funds_release' &&
                      'Шаг 3: Штамп Росреестра загружен • Передано в банк на раскрытие СБР'}
                    {deal.escrowWorkflow.step === 'deal_finalized' &&
                      `Шаг 4 завершён: Аккредитив СБР раскрыт! Транш ${formatRubles(
                        sellerPayout
                      )} (100% кэш) выплачен продавцу. Сделка официально закрыта.`}
                  </span>
                </div>
                <span className="font-mono text-xs font-bold text-emerald-700 shrink-0">
                  {deal.escrowWorkflow.bankName} • {deal.escrowWorkflow.escrowAccountNumber}
                </span>
              </div>
            )}

            {deal && (() => {
              const cleanPhone = getCleanCuratorPhone(curator?.phone);
              const phoneHref = getCuratorPhoneHref(cleanPhone);
              const telegramHref = getCuratorTelegramHref(
                curator?.telegram,
                channels.telegramBotUrl,
                channels.telegramChannelUrl
              );
              const maxHref = getCuratorMaxHref(curator?.maxProfile, curator?.whatsapp);
              return (
              <div className="p-4 sm:p-5 rounded-2xl bg-white border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs shadow-xs">
                <div className="flex items-center space-x-3.5">
                  <UserAvatar
                    src={curator?.photoUrl}
                    name={deal.assignedEmployeeName || deal.curatorName || curator?.name || 'Куратор DomExit'}
                    size="lg"
                    className="border-2 border-emerald-500 shadow-xs shrink-0"
                  />
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-emerald-700 block">
                      Ваш персональный куратор сделки
                    </span>
                    <h4 className="font-bold text-sm text-slate-900">
                      {deal.assignedEmployeeName || deal.curatorName || curator?.name || 'Назначается куратор платформы'}
                    </h4>
                    <p className="text-xs text-slate-500 max-w-lg mt-0.5">
                      Сопровождение открытия аккредитива в банке, согласование с застройщиком и регистрация в Росреестре
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {phoneHref && (
                    <a
                      href={phoneHref}
                      className="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-xs flex items-center space-x-1.5 transition-colors"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>{cleanPhone}</span>
                    </a>
                  )}
                  <a
                    href={telegramHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center space-x-1.5 shadow-xs transition-colors"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
                    <span>Telegram</span>
                  </a>
                  {maxHref && (
                    <a
                      href={maxHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center space-x-1.5 shadow-xs transition-colors"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                      <span>MAX</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsVaultOpen(true)}
                    className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 font-bold text-xs flex items-center space-x-1.5 transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Документы сделки</span>
                  </button>
                </div>
              </div>
              );
            })()}
          </div>

          {/* Live Incoming Buyer Offers */}
          <div className="pt-4 border-t border-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                Поступившие предложения покупателей ({offers.length})
              </h3>
              <span className="text-xs text-slate-500">
                Живые заявки из реестра матчмейкинга
              </span>
            </div>

            {offers.length === 0 ? (
              <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-500">
                Лот проходит этап подготовки / ожидания входящих заявок в ежедневном окне отбора.
              </div>
            ) : (
              <div className="space-y-3">
                {offers.map((cand) => {
                  const isReserved = cand.status === 'priority_reserved';
                  const isDeclined = cand.status === 'declined';
                  return (
                    <div
                      key={cand.id}
                      className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${
                        isReserved
                          ? 'border-2 border-emerald-500 bg-emerald-50/50'
                          : isDeclined
                          ? 'border-slate-200 bg-slate-50 opacity-60'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-black text-sm text-slate-900">
                            Кандидат #{cand.code} ({cand.name})
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-black uppercase ${
                              cand.buyerTrack === 'full_cash'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-sky-100 text-sky-800'
                            }`}
                          >
                            {cand.buyerTrack === 'full_cash' ? '100% КЭШ' : 'КЭШ + ИПОТЕКА'}
                          </span>
                          {isReserved && (
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 text-xs font-bold">
                              ✓ ВЫБРАН ДЛЯ СДЕЛКИ
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600">
                          Подтвержденная ликвидность: <strong>{formatRubles(cand.availableLiquidity)}</strong> •{' '}
                          {cand.readinessTimeline}
                        </p>
                      </div>

                      {!isReserved && !isDeclined && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleApproveOffer(cand)}
                            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition-all cursor-pointer"
                          >
                            ✓ Согласовать кандидата
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeclineOffer(cand)}
                            className="px-3 py-2 rounded-xl border border-slate-300 hover:bg-rose-50 hover:text-rose-600 text-slate-600 font-semibold text-xs transition-colors cursor-pointer"
                          >
                            Отклонить
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 3. Bottom 2 Parallel Sections: Live S3 Document Vault & Financial Benefit Summary */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          
          {/* Left: Live S3 Document Vault */}
          <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-7 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="space-y-0.5">
                <h3 className="font-bold text-sm text-slate-900 flex items-center space-x-1.5">
                  <FolderLock className="w-4 h-4 text-emerald-600" />
                  <span>{language === 'ru' ? 'Документы по объекту сделки' : 'Deal Documents Vault'}</span>
                </h3>
                <span className="text-xs text-slate-500">
                  {language === 'ru' ? `Загружено документов: ${docs.length}` : `Uploaded documents: ${docs.length}`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsVaultOpen(true)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{language === 'ru' ? 'Управление документами' : 'Manage Documents'}</span>
              </button>
            </div>

            <div className="space-y-2 text-xs">
              {docs.length === 0 ? (
                <div className="p-5 bg-slate-50 rounded-xl border border-dashed border-slate-300 text-center text-slate-500">
                  В сейфе пока нет загруженных сканов. Нажмите «Управление сейфом» для загрузки ДДУ и справок.
                </div>
              ) : (
                docs.map((doc) => (
                  <div
                    key={doc.id}
                    className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center space-x-2.5 min-w-0">
                      <FileText className="w-4 h-4 text-emerald-600 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 block truncate">
                          {doc.name}
                        </span>
                        <span className="text-xs text-slate-400">
                          {doc.categoryLabelRu || doc.category} • {(doc.sizeBytes / 1024).toFixed(0)} КБ
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center space-x-2 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-bold ${
                          doc.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800'
                            : doc.status === 'rejected'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {doc.status === 'approved'
                          ? 'Одобрен'
                          : doc.status === 'rejected'
                          ? 'Отклонен'
                          : 'В сейфе'}
                      </span>
                      <button
                        type="button"
                        onClick={() => StorageService.downloadDocument(doc)}
                        title="Скачать оригинал"
                        className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-emerald-700 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Right: Benefit Summary & Analytics */}
          <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-7 shadow-sm space-y-4">
            <h3 className="font-bold text-sm text-slate-900 pb-3 border-b border-slate-100">
              {language === 'ru' ? 'Финансовая сводка чистого выхода' : 'Clean Exit Financial Summary'}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl space-y-0.5">
                <span className="text-xs text-emerald-800 font-bold block">
                  {language === 'ru' ? 'СУММА К ВЫПЛАТЕ НА РУКИ:' : 'NET CASH PAYOUT:'}
                </span>
                <span className="text-xl font-black text-emerald-700 block">
                  {formatRubles(sellerPayout)}
                </span>
                <span className="text-xs text-emerald-800/80 block">
                  {language === 'ru' ? '100% возврат вложенных средств' : '100% return of paid-in capital'}
                </span>
              </div>

              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl space-y-0.5">
                <span className="text-xs text-amber-800 font-bold block">
                  {language === 'ru' ? 'ПРЕДОТВРАЩЕННЫЙ УБЫТОК:' : 'PENALTY AVOIDED:'}
                </span>
                <span className="text-xl font-black text-amber-700 block">
                  +{formatRubles(estimatedPenaltySaved)}
                </span>
                <span className="text-xs text-amber-800/80 block">
                  {language === 'ru' ? 'Штраф девелопера при расторжении' : 'Developer cancellation penalty'}
                </span>
              </div>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs flex justify-between items-center">
              <span className="text-slate-600">Застройщик и банк эскроу:</span>
              <span className="font-bold text-slate-900">
                {lot?.developer || '—'} • {lot?.escrowBank ? `ПАО ${lot.escrowBank}` : 'Банк-партнер'}
              </span>
            </div>

            <div className="space-y-1.5 pt-2 text-xs">
              <div className="flex justify-between font-semibold">
                <span className="text-rose-600">
                  Штраф расторжения: -{formatRubles(estimatedPenaltySaved)}
                </span>
                <span className="text-emerald-700">
                  Чистый выход DomExit: {formatRubles(sellerPayout)}
                </span>
              </div>
              <div className="w-full bg-slate-200 h-2.5 rounded-full overflow-hidden flex">
                <div className="bg-rose-500 h-full w-[35%]" />
                <div className="bg-emerald-500 h-full w-[65%]" />
              </div>
            </div>
          </div>

        </div>

      </div>

      {/* Interactive Document Vault Modal */}
      <DocumentVaultModal
        isOpen={isVaultOpen}
        onClose={() => setIsVaultOpen(false)}
        entityType="lot"
        entityId={targetLotCode}
        entityTitle={`${lot?.complexName || deal?.lotTitle || 'Объект ДДУ'} (#${targetLotCode})`}
        uploadedByUid={user?.id || deal?.sellerUserId || ''}
        clientCode={user?.clientCode || deal?.sellerClientCode || ''}
        mode="seller"
        canUpload={true}
        canReview={false}
        onDocumentsChanged={(updated) => setDocs(updated)}
      />
    </div>
  );
};
