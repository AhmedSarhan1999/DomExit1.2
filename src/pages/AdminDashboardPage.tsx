import React, { useState, useEffect, useMemo, useCallback, Suspense } from 'react';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/LanguageContext';
import { formatRubles } from '../utils/formatters';
import { AdminSidebar } from '../components/layout/AdminSidebar';
import { AdminHeader } from '../components/layout/AdminHeader';
import { DocumentVaultModal } from '../components/documents/DocumentVaultModal';
import { AnalyticsRepository } from '../dal/repositories/AnalyticsRepository';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { DealsRepository } from '../dal/repositories/DealsRepository';
import { SellerRequestsRepository } from '../dal/repositories/SellerRequestsRepository';
import { EmployeesRepository } from '../dal/repositories/EmployeesRepository';
import { UsersRepository } from '../dal/repositories/UsersRepository';
import { CandidatesRepository } from '../dal/repositories/CandidatesRepository';
import { PartnersRepository } from '../dal/repositories/PartnersRepository';
import { DevelopersRepository } from '../dal/repositories/DevelopersRepository';
import { MarketSettingsRepository } from '../dal/repositories/MarketSettingsRepository';
import { CuratorChatRepository } from '../dal/repositories/CuratorChatRepository';
import { CuratorChatWidget } from '../components/chat/CuratorChatWidget';
import { TelegramConnectCard } from '../components/telegram/TelegramConnectCard';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { apiClient } from '../services/apiClient';
import { showSuccessToast, showErrorToast } from '../utils/globalToast';
import { isValidLotRecord, safeLower } from '../utils/lotGuards';
import { getEmployeeAliases, matchesEmployeeAliases } from '../components/admin/employeeAliasMatcher';

// Modular Dashboard Subcomponents
import { AdminGovernanceCard } from '../components/admin/AdminGovernanceCard';
import { AdminSlimStatusBar } from '../components/admin/dashboard/AdminSlimStatusBar';
import { TableRowsSkeleton } from '../components/shared/Skeletons';
import { AdminTabBar, OwnerTab } from '../components/admin/dashboard/AdminTabBar';
import { DashboardOverviewTab } from '../components/admin/dashboard/DashboardOverviewTab';
import { SellerRequestsTableTab } from '../components/admin/dashboard/SellerRequestsTableTab';
import { MarketSettingsTab } from '../components/admin/dashboard/MarketSettingsTab';
import { UsersRbacTab } from '../components/admin/dashboard/UsersRbacTab';
import { LegalAndChannelsTab } from '../components/admin/dashboard/LegalAndChannelsTab';
import { AiLabControlTab } from '../components/admin/dashboard/AiLabControlTab';
import { CuratorEmployeeView } from '../components/admin/dashboard/CuratorEmployeeView';

const LegalCmsManager = lazyWithRetry(() =>
  import('../components/admin/LegalCmsManager').then((m) => ({ default: m.LegalCmsManager }))
);

import {
  KPIStats,
  Lot,
  DealTrack,
  SellerExitRequest,
  Employee,
  BuyerCandidate,
  PartnerEntry,
  MarketSettings,
  UserProfile,
  DeveloperAccreditationRequest,
  AccreditedDeveloper,
  DocumentMetadata,
} from '../types';
import { CheckCircle2, Crown, Briefcase, AlertCircle, Server, Shield, Scale, Activity, Loader2 } from 'lucide-react';

export const AdminDashboardPage: React.FC = () => {
  const { user, switchRole } = useAuth();
  const { language } = useLanguage();
  const isEn = language === 'en';

  const [kpis, setKpis] = useState<KPIStats | null>(null);
  const [lots, setLots] = useState<Lot[]>([]);
  const [sellerRequests, setSellerRequests] = useState<SellerExitRequest[]>([]);
  const [employeeDeals, setEmployeeDeals] = useState<DealTrack[]>([]);
  const [allDeals, setAllDeals] = useState<DealTrack[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [candidates, setCandidates] = useState<BuyerCandidate[]>([]);
  const [partners, setPartners] = useState<PartnerEntry[]>([]);
  const [developerRequests, setDeveloperRequests] = useState<DeveloperAccreditationRequest[]>([]);
  const [developersList, setDevelopersList] = useState<AccreditedDeveloper[]>([]);
  const [usersList, setUsersList] = useState<UserProfile[]>([]);

  const [notificationMsg, setNotificationMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkingServicesHealth, setCheckingServicesHealth] = useState<boolean>(false);

  // Market Settings State
  const [marketSettings, setMarketSettings] = useState<MarketSettings>({
    id: 'market_parameters',
    cbrKeyRatePercent: 21.0,
    familyMortgageRatePercent: 6.0,
    developerPenaltyPercent: 15.0,
    buyerCommissionPercent: 2.5,
    updatedAt: new Date().toISOString(),
  });

  // Navigation Tabs State
  const [activeOwnerTab, setActiveOwnerTab] = useState<OwnerTab>('overview');
  const [activeSystemSubTab, setActiveSystemSubTab] = useState<'infra' | 'security' | 'legal'>('infra');

  // Curator dialogs & Chat modal State
  const [curatorDialogs, setCuratorDialogs] = useState<
    Array<{
      lotCode: string;
      dealId?: string;
      senderName: string;
      senderRole: string;
      lastMessage: any;
      unreadCount: number;
    }>
  >([]);
  const [activeCuratorChatLot, setActiveCuratorChatLot] = useState<string | null>(null);

  // Modal inspection state for lots
  const [modalLot, setModalLot] = useState<Lot | null>(null);
  const [loadingData, setLoadingData] = useState<boolean>(true);

  // Cloud Document Vault Modal State
  const [vaultConfig, setVaultConfig] = useState<{
    isOpen: boolean;
    entityType: DocumentMetadata['entityType'];
    entityId: string;
    entityTitle: string;
    mode: 'seller' | 'general';
  }>({
    isOpen: false,
    entityType: 'lot',
    entityId: '',
    entityTitle: '',
    mode: 'seller',
  });

  const operatorName = user?.name || user?.email || 'Владелец платформы';
  const isOwner = user?.role === 'owner' || user?.activeRole === 'owner';
  const isEmployee = user?.role === 'employee' || user?.activeRole === 'employee';
  const currentEmployeeId = user?.assignedEmployeeId || user?.id || '';

  const showToast = useCallback((msg: string) => {
    setNotificationMsg(msg);
    setTimeout(() => setNotificationMsg(null), 4000);
  }, []);

  const showError = useCallback((msg: string) => {
    setErrorMsg(msg);
    setTimeout(() => setErrorMsg(null), 5000);
  }, []);

  const handleCheckPlatformServices = async () => {
    if (checkingServicesHealth) return;
    setCheckingServicesHealth(true);
    try {
      const health = await apiClient.admin
        .getSystemHealth()
        .catch(() => apiClient.get<any>('/api/health', { skipCache: true }));
      const ydbOk = health?.ydb ? Boolean(health.ydb.ok) : Boolean(health?.ok ?? true);
      const ydbLatency = health?.ydb?.latencyMs ?? null;
      const s3Ok = health?.storage
        ? Boolean(health.storage.publicBucketOk && health.storage.privateBucketOk)
        : true;
      const backupOk = health?.backups ? Boolean(health.backups.isHealthy) : true;
      const allHealthy =
        (health?.status ? health.status === 'healthy' : ydbOk) && ydbOk && s3Ok;

      if (allHealthy) {
        const msg = `✓ Сервисы платформы работают штатно: YDB ${ydbLatency !== null ? `${ydbLatency} ms` : 'OK'}, S3 OK, Бэкапы ${backupOk ? 'OK' : 'внимание'}`;
        showToast(msg);
        showSuccessToast(msg);
      } else {
        const issues: string[] = [];
        if (!ydbOk) issues.push('YDB');
        if (!s3Ok) issues.push('S3');
        if (!backupOk) issues.push('Бэкапы');
        const msg = `Обнаружена деградация сервисов: ${issues.join(', ') || 'проверьте журнал'}`;
        showError(msg);
        showErrorToast(new Error(msg), msg);
      }
    } catch (err: any) {
      const msg = showErrorToast(err, 'Не удалось проверить статус сервисов платформы');
      showError(msg);
    } finally {
      setCheckingServicesHealth(false);
    }
  };

  // Data Loading
  const loadAllData = async () => {
    try {
      if (isEmployee && !isOwner) {
        const [lotsData, candData, allDealsData] = await Promise.all([
          LotsRepository.getSummary(),
          CandidatesRepository.getAll(),
          DealsRepository.getSummary(),
        ]);

        const seenLotCodes = new Set<string>();
        const deduplicatedLots = [...lotsData].filter((l) => {
          const code = (l.lotCode || l.id || '').toUpperCase();
          if (!code || seenLotCodes.has(code)) return false;
          seenLotCodes.add(code);
          return true;
        });

        setLots(deduplicatedLots);
        setCandidates(candData);
        setAllDeals(allDealsData);

        const aliases = getEmployeeAliases(user);
        const myLotCodes = new Set(
          deduplicatedLots
            .filter((l) => matchesEmployeeAliases(l, aliases))
            .map((l) => String(l.lotCode || '').toUpperCase())
        );
        const myDeals = allDealsData.filter(
          (d) =>
            matchesEmployeeAliases(d, aliases) ||
            (d.lotCode && myLotCodes.has(String(d.lotCode).toUpperCase()))
        );
        setEmployeeDeals(myDeals);
        return;
      }

      const [
        kpiData,
        lotsData,
        sellerReqs,
        empData,
        candData,
        partData,
        mSettings,
        allUsers,
        allDealsData,
        devReqsData,
        allDevsData,
      ] = await Promise.all([
        AnalyticsRepository.getKPIs(),
        LotsRepository.getSummary(),
        SellerRequestsRepository.getAll(),
        EmployeesRepository.getAssignableCurators(),
        CandidatesRepository.getAll(),
        PartnersRepository.getAll(),
        MarketSettingsRepository.getSettings(),
        UsersRepository.getAll(),
        DealsRepository.getSummary(),
        DevelopersRepository.getAllAccreditationRequests(),
        DevelopersRepository.getAllDevelopers(),
      ]);

      const sortedLots = [...lotsData].sort((a, b) => {
        const rank = (l: Lot) =>
          l.approvalStatus === 'pending_owner_approval'
            ? 0
            : l.additionalDocsRequested?.status === 'pending'
            ? 1
            : !l.assignedEmployeeId
            ? 2
            : l.approvalStatus === 'rejected'
            ? 4
            : 3;
        return rank(a) - rank(b);
      });

      const seenLotCodes = new Set<string>();
      const deduplicatedLots = sortedLots.filter((l) => {
        const code = (l.lotCode || l.id || '').toUpperCase();
        if (!code || seenLotCodes.has(code)) return false;
        seenLotCodes.add(code);
        return true;
      });

      setKpis(kpiData);
      setLots(deduplicatedLots);
      setSellerRequests(sellerReqs);
      setEmployees(empData);
      setCandidates(candData);
      setPartners(partData);
      setMarketSettings(mSettings);
      setUsersList(allUsers);
      setAllDeals(allDealsData);
      setDeveloperRequests(devReqsData);
      setDevelopersList(allDevsData);
    } catch (err) {
      console.error('Failed to load dashboard data:', err);
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    loadAllData();
    const unsub = DatabaseGateway.subscribe(() => {
      loadAllData();
    });
    return unsub;
  }, [user?.activeRole, currentEmployeeId]);

  useEffect(() => {
    async function fetchDialogs() {
      const d = await CuratorChatRepository.getRecentDialogs(
        isOwner ? undefined : user?.assignedEmployeeId || user?.id,
        isOwner
      );
      setCuratorDialogs(d);
    }
    fetchDialogs();
    const unsub = CuratorChatRepository.subscribe(() => {
      fetchDialogs();
    });
    return unsub;
  }, [user, isOwner]);

  // Isolated employee collections
  const employeeAliases = useMemo(() => getEmployeeAliases(user), [user]);
  const employeeLots = isEmployee
    ? lots.filter((l) => matchesEmployeeAliases(l, employeeAliases))
    : [];
  const employeeLotCodes = employeeLots.map((l) => l.lotCode.toUpperCase());
  const employeeCandidates = isEmployee
    ? candidates.filter((c) => c.lotCode && employeeLotCodes.includes(c.lotCode.toUpperCase()))
    : [];
  const employeeEscrowCount = isEmployee
    ? employeeDeals.filter((d) => d.stage === 'closing_escrow').length
    : 0;

  const pendingSellerCount = useMemo(() => {
    const validLots = lots.filter(isValidLotRecord);
    const existingLotCodes = new Set(
      validLots.map((l) => safeLower(l.lotCode || l.id).toUpperCase())
    );
    const missingSellerLots = sellerRequests
      .filter(
        (sr) =>
          sr.lotCode &&
          !safeLower(sr.id).startsWith('doc-') &&
          !safeLower(sr.lotCode).startsWith('doc-') &&
          !existingLotCodes.has(safeLower(sr.lotCode).toUpperCase())
      )
      .map((sr: any) => ({
        id: sr.id,
        lotCode: sr.lotCode,
        complexName: sr.complexName || `Заявка #${sr.lotCode}`,
        developer: sr.developer || 'Застройщик РФ',
        approvalStatus:
          sr.status === 'pending_owner_review' || sr.status === 'new' || sr.status === 'intake_moderation'
            ? 'pending_curator_assignment'
            : 'pending_owner_approval',
        assignedEmployeeId: sr.assignedEmployeeId || sr.assignedCuratorId,
        assignedCuratorId: sr.assignedCuratorId,
      }));

    const mergedRows = [...validLots, ...missingSellerLots];
    return mergedRows.filter((lot: any) => {
      const srMatch = sellerRequests.find(
        (r) => safeLower(r.lotCode) === safeLower(lot.lotCode)
      );
      const rawCuratorId =
        lot.assignedEmployeeId ||
        lot.assignedCuratorId ||
        lot.curatorId ||
        srMatch?.assignedEmployeeId ||
        (srMatch as any)?.assignedCuratorId;
      const matchedEmp = employees.find(
        (e) =>
          e.id === rawCuratorId ||
          (e as any).userId === rawCuratorId ||
          (e as any).assignedEmployeeId === rawCuratorId ||
          (rawCuratorId &&
            ((e.email && rawCuratorId.includes(e.email)) ||
              (e.name && rawCuratorId.includes(e.name))))
      );
      const hasCurator = Boolean(matchedEmp ? matchedEmp.id : rawCuratorId);
      return (
        lot.approvalStatus === 'pending_owner_approval' ||
        lot.approvalStatus === 'pending_curator_assignment' ||
        !hasCurator
      );
    }).length;
  }, [lots, sellerRequests, employees]);
  const pendingPartnerCount = partners.filter((p) => p.status === 'pending').length;
  const pendingDevReqCount = developerRequests.filter((r) => r.status === 'pending').length;

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 text-slate-900 pb-20">
      <AdminSidebar />

      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <AdminHeader
          title={
            isOwner
              ? isEn
                ? 'Owner Dashboard — Requests, Deals & Revenue Control'
                : 'Панель Владельца — Контроль заявок, сделок и выручки'
              : isEn
              ? 'Staff Cabinet — Assigned Properties Management'
              : 'Кабинет Сотрудника — Управление назначенными объектами'
          }
          subtitle={
            isOwner
              ? isEn
                ? 'Executive platform overview: seller & partner verification, curator assignment, and 2.5% fee tracking'
                : 'Генеральный обзор платформы: верификация новых продавцов и партнеров, назначение кураторов и учет комиссии 2.5%'
              : isEn
              ? `Curator: ${operatorName} | Scoped workspace: assigned lots and buyer applications only`
              : `Куратор: ${operatorName} | Конфиденциальный контур: только закрепленные лоты и заявки покупателей`
          }
        />

        {/* Global Notification Banners */}
        {notificationMsg && (
          <div className="mx-6 mt-4 p-4 rounded-2xl bg-emerald-600 text-white font-bold text-xs shadow-lg flex items-center justify-between animate-fade-in">
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-5 h-5 text-white shrink-0" />
              <span>{notificationMsg}</span>
            </div>
            <button onClick={() => setNotificationMsg(null)} aria-label="Закрыть уведомление" className="min-w-[44px] min-h-[44px] flex items-center justify-center text-white/80 hover:text-white ml-2 cursor-pointer">
              ✕
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="mx-6 mt-4 p-4 rounded-2xl bg-rose-600 text-white font-bold text-xs shadow-lg flex items-center justify-between animate-fade-in">
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-5 h-5 text-white shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg(null)} aria-label="Закрыть ошибку" className="min-w-[44px] min-h-[44px] flex items-center justify-center text-white/80 hover:text-white ml-2 cursor-pointer">
              ✕
            </button>
          </div>
        )}

        <div className="p-4 sm:p-6 space-y-6 max-w-7xl">
          {/* Executive Slim Status Bar (Single Row, ~52px, Light Emerald System) */}
          {isOwner && (
            <div className="flex flex-col lg:flex-row lg:items-center gap-3 mb-4">
              <AdminSlimStatusBar
                onNavigateToSystem={() => setActiveOwnerTab('system_cms')}
                className="flex-1"
              />
              <button
                type="button"
                onClick={handleCheckPlatformServices}
                disabled={checkingServicesHealth}
                className="min-h-[44px] px-4 py-2 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-xs flex items-center justify-center space-x-2 transition-colors cursor-pointer disabled:opacity-60 shrink-0"
              >
                {checkingServicesHealth ? (
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                ) : (
                  <Activity className="w-4 h-4 text-emerald-400" />
                )}
                <span>
                  {checkingServicesHealth
                    ? 'Проверка сервисов...'
                    : 'Проверить статус сервисов платформы'}
                </span>
              </button>
            </div>
          )}

          {/* =========================================================================
              OWNER MODE: Full platform financial view & Triage Desk
          ========================================================================= */}
          {isOwner && loadingData && <TableRowsSkeleton rows={6} cols={5} />}

          {isOwner && !loadingData && (
            <>
              {/* Executive Tab Navigation Bar (5 tabs, zero horizontal clipping) */}
              <AdminTabBar
                activeOwnerTab={activeOwnerTab}
                setActiveOwnerTab={setActiveOwnerTab}
                pendingSellerCount={pendingSellerCount}
                usersAndStaffCount={employees.length + usersList.length}
                isOwner={isOwner}
              />

              {/* TAB 1: Сводка и метрики */}
              {activeOwnerTab === 'overview' && (
                <DashboardOverviewTab
                  kpis={kpis}
                  sellerRequests={sellerRequests}
                  pendingSellerCount={pendingSellerCount}
                  lots={lots}
                  allDeals={allDeals}
                  curatorDialogs={curatorDialogs}
                  onNavigateToSellers={() => setActiveOwnerTab('sellers')}
                  onInspectLot={(lot) => {
                    setModalLot(lot);
                    setActiveOwnerTab('sellers');
                  }}
                  onOpenCuratorChat={(lotCode) => setActiveCuratorChatLot(lotCode)}
                />
              )}

              {/* TAB 2: Заявки продавцов & Управление застройщиками */}
              {activeOwnerTab === 'sellers' && (
                <SellerRequestsTableTab
                  lots={lots}
                  sellerRequests={sellerRequests}
                  pendingSellerCount={pendingSellerCount}
                  employees={employees}
                  partners={partners}
                  pendingPartnerCount={pendingPartnerCount}
                  developerRequests={developerRequests}
                  pendingDevReqCount={pendingDevReqCount}
                  developersList={developersList}
                  isOwner={isOwner}
                  operatorName={operatorName}
                  loadAllData={loadAllData}
                  showToast={showToast}
                  showError={showError}
                  onOpenDocumentVault={setVaultConfig}
                  modalLotExternal={modalLot}
                  onCloseExternalModalLot={() => setModalLot(null)}
                />
              )}

              {/* TAB 3: Рынок и ставки */}
              {activeOwnerTab === 'market' && (
                <MarketSettingsTab
                  marketSettings={marketSettings}
                  operatorName={operatorName}
                  loadAllData={loadAllData}
                  showToast={showToast}
                  showError={showError}
                />
              )}

              {/* TAB 4: Штат и RBAC */}
              {activeOwnerTab === 'users_rbac' && (
                <UsersRbacTab
                  usersList={usersList}
                  employees={employees}
                  lots={lots}
                  operatorName={operatorName}
                  loadAllData={loadAllData}
                  switchRole={switchRole}
                  showToast={showToast}
                  showError={showError}
                />
              )}

              {/* TAB 5: Система, Telegram и CMS (26 актов) */}
              {activeOwnerTab === 'system_cms' && (
                <div className="space-y-6 animate-fade-in">
                  {/* Sub-tab Navigation Bar */}
                  <div className="flex flex-wrap items-center gap-2 p-1.5 bg-slate-100 rounded-2xl border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setActiveSystemSubTab('infra')}
                      className={`min-h-[44px] flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeSystemSubTab === 'infra'
                          ? 'bg-white text-slate-900 shadow-sm border border-slate-200/80'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                      }`}
                    >
                      <Server className="w-4 h-4 text-sky-600" />
                      <span>{isEn ? '5.1 Infrastructure & Backups' : '5.1 Инфраструктура и Бэкап'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveSystemSubTab('security')}
                      className={`min-h-[44px] flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeSystemSubTab === 'security'
                          ? 'bg-white text-slate-900 shadow-sm border border-slate-200/80'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                      }`}
                    >
                      <Shield className="w-4 h-4 text-rose-600" />
                      <span>{isEn ? '5.2 Cybersecurity & 152-FZ' : '5.2 Кибербезопасность и 152-ФЗ'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveSystemSubTab('legal')}
                      className={`min-h-[44px] flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        activeSystemSubTab === 'legal'
                          ? 'bg-white text-slate-900 shadow-sm border border-slate-200/80'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                      }`}
                    >
                      <Scale className="w-4 h-4 text-indigo-600" />
                      <span>{isEn ? '5.3 Legal CMS & Requisites' : '5.3 Правовой CMS и Реквизиты'}</span>
                    </button>
                  </div>

                  {/* Sub-tab 5.1: Инфраструктура и Бэкап */}
                  {activeSystemSubTab === 'infra' && (
                    <div className="space-y-6">
                      <AdminGovernanceCard viewSection="infra_backups" showToast={showToast} />
                      <TelegramConnectCard />
                    </div>
                  )}

                  {/* Sub-tab 5.2: Кибербезопасность и 152-ФЗ */}
                  {activeSystemSubTab === 'security' && (
                    <div className="space-y-6">
                      <AdminGovernanceCard viewSection="security_waf" showToast={showToast} />
                      <LegalAndChannelsTab
                        section="pdn_incidents"
                        operatorName={operatorName}
                        showToast={showToast}
                        showError={showError}
                      />
                    </div>
                  )}

                  {/* Sub-tab 5.3: Правовой CMS и Реквизиты */}
                  {activeSystemSubTab === 'legal' && (
                    <div className="space-y-6">
                      <LegalAndChannelsTab
                        section="legal_requisites"
                        operatorName={operatorName}
                        showToast={showToast}
                        showError={showError}
                      />
                      <Suspense
                        fallback={
                          <div className="p-8 text-center text-slate-500 font-bold bg-white rounded-3xl border border-slate-200">
                            Загрузка Правового CMS (26 актов)...
                          </div>
                        }
                      >
                        <LegalCmsManager />
                      </Suspense>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 6: AI Лаборатория (Beta) — Owner Only */}
              {activeOwnerTab === 'ai_lab' && isOwner && (
                <AiLabControlTab showToast={showToast} showError={showError} />
              )}
            </>
          )}

          {/* =========================================================================
              EMPLOYEE MODE: Data Isolation (Only Assigned Lots & Inbound Bids)
          ========================================================================= */}
          {!isOwner && loadingData && <TableRowsSkeleton rows={5} cols={4} />}

          {!isOwner && !loadingData && (
            <CuratorEmployeeView
              currentEmployeeId={currentEmployeeId}
              employeeLots={employeeLots}
              employeeCandidates={employeeCandidates}
              employeeEscrowCount={employeeEscrowCount}
              employeeDeals={employeeDeals}
              formatRubles={formatRubles}
            />
          )}
        </div>
      </div>

      {/* Cloud Document Vault Modal */}
      <DocumentVaultModal
        isOpen={vaultConfig.isOpen}
        onClose={() => setVaultConfig((prev) => ({ ...prev, isOpen: false }))}
        entityType={vaultConfig.entityType}
        entityId={vaultConfig.entityId}
        entityTitle={vaultConfig.entityTitle}
        uploadedByUid={user?.id || 'owner-review'}
        clientCode={user?.clientCode || 'DEX-CEO-001'}
        mode={vaultConfig.mode}
        canUpload={true}
        canReview={true}
        reviewerName={operatorName}
      />

      {/* Curator Chat Widget Modal */}
      {activeCuratorChatLot && (
        <CuratorChatWidget
          lotCode={activeCuratorChatLot}
          isOpen={true}
          onClose={() => setActiveCuratorChatLot(null)}
          curatorName={operatorName}
          curatorRole="Куратор платформы DomExit"
        />
      )}
    </div>
  );
};
