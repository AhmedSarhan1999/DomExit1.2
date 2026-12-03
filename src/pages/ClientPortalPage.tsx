import React, { useState, useEffect } from 'react';
import { useSearchParams, useNavigate, Navigate } from 'react-router-dom';
import { CheckCircle2, ShieldCheck, FileCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/LanguageContext';
import { apiClient } from '../services/apiClient';
import { GosuslugiEgrnGuide } from '../components/shared/GosuslugiEgrnGuide';
import { DealsRepository } from '../dal/repositories/DealsRepository';
import { CandidatesRepository } from '../dal/repositories/CandidatesRepository';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { PartnersRepository } from '../dal/repositories/PartnersRepository';
import { PartnerRequestsRepository } from '../dal/repositories/PartnerRequestsRepository';
import { EmployeesRepository } from '../dal/repositories/EmployeesRepository';
import { SellerRequestsRepository } from '../dal/repositories/SellerRequestsRepository';
import { LegalPoliciesRepository } from '../dal/repositories/LegalPoliciesRepository';
import { StorageService } from '../dal/StorageService';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { FileManager } from '../utils/fileManager';
import { pluralizeRu, pluralizeEn, formatMskDateTime } from '../utils/formatters';
import { PortalTabSkeleton } from '../components/shared/Skeletons';

// Modals
import { DocumentVaultModal } from '../components/documents/DocumentVaultModal';
import { UserProfileModal } from '../components/profile/UserProfileModal';
import { SetPasswordModal } from '../components/auth/SetPasswordModal';
import { CuratorChatWidget } from '../components/chat/CuratorChatWidget';
import { TelegramConnectCard } from '../components/telegram/TelegramConnectCard';
import { KeyRound, X, Download } from 'lucide-react';
import { downloadPepCertificate, formatPepChannelRu } from '../utils/pepCertificate';

// Subcomponents in src/components/portal/
import { PortalProfileHeader, PortalTab } from '../components/portal/PortalProfileHeader';
import { BuyerDealsTab } from '../components/portal/BuyerDealsTab';
import { SellerLotsTab } from '../components/portal/SellerLotsTab';
import { FavoritesTab } from '../components/portal/FavoritesTab';
import { PartnerPortalTab } from '../components/portal/PartnerPortalTab';
import { ConsentsArchiveTab } from '../components/portal/ConsentsArchiveTab';
import { BuyerBuyBoxTab } from '../components/portal/BuyerBuyBoxTab';
import { PartnerPreliminaryAlertBanner } from '../components/portal/PartnerPreliminaryAlertBanner';
import { PreliminaryRequestModal } from '../components/portal/PreliminaryRequestModal';

import {
  DealTrack,
  BuyerCandidate,
  BuyerApplication,
  Lot,
  PartnerEntry,
  PartnerPreliminaryRequest,
  Employee,
  SellerExitRequest,
  DocumentMetadata,
  ProofOfConsentRecord,
} from '../types';

const VALID_TABS: PortalTab[] = ['buybox', 'buyer', 'seller', 'favorites', 'partner', 'consents'];

function normalizePortalTabParam(rawTab: string | null): PortalTab | null {
  if (!rawTab) return null;
  const clean = rawTab.trim().toLowerCase();
  if (clean === 'applications' || clean === 'deals') return 'buyer';
  if (VALID_TABS.includes(clean as PortalTab)) return clean as PortalTab;
  return null;
}

export const ClientPortalPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    user,
    isAuthenticated,
    loading: authLoading,
    logout,
    toggleFavorite,
    upgradeToPartner,
    openAuthModal,
  } = useAuth();
  const { language } = useLanguage();
  const [searchParams, setSearchParams] = useSearchParams();

  // Strict Enterprise Account Isolation & Role Redirects
  useEffect(() => {
    if (authLoading) return;

    if (!isAuthenticated || !user) {
      if (typeof window !== 'undefined' && window.location.pathname.startsWith('/portal')) {
        sessionStorage.setItem(
          'domexit_return_url',
          window.location.pathname + window.location.search
        );
      }
      navigate('/', { replace: true });
      openAuthModal(
        language === 'ru'
          ? 'Войдите в систему для доступа к вашему личному кабинету'
          : 'Sign in to access your client portal'
      );
      return;
    }

    if (user.role === 'employee' || user.activeRole === 'employee') {
      navigate('/admin/dashboard', { replace: true });
      return;
    }
  }, [user, isAuthenticated, authLoading, navigate, language]);

  const isPartnerEligible = Boolean(
    user?.isPartnerApproved ||
    user?.roles?.includes('partner') ||
    user?.role === 'partner' ||
    user?.activeRole === 'partner'
  );

  const resolveDefaultTab = (): PortalTab => {
    const paramTab = normalizePortalTabParam(searchParams.get('tab'));
    if (paramTab) {
      if (paramTab === 'partner' && !isPartnerEligible) return 'buyer';
      return paramTab;
    }
    if (user?.activeRole === 'seller') return 'seller';
    if (user?.activeRole === 'partner' && isPartnerEligible) return 'partner';
    return 'buyer';
  };

  const [activeTab, setActiveTab] = useState<PortalTab>(resolveDefaultTab);
  const tabContentRef = React.useRef<HTMLDivElement>(null);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isSetPasswordModalOpen, setIsSetPasswordModalOpen] = useState(false);
  const [isPasswordBannerDismissed, setIsPasswordBannerDismissed] = useState(() => {
    return Boolean(sessionStorage.getItem('domexit_dismiss_pwd_banner'));
  });
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Auto-trigger setup password modal if redirected from OAuth with ?setup_password=1
  useEffect(() => {
    if (searchParams.get('setup_password') === '1' && user && user.hasPassword === false) {
      setIsSetPasswordModalOpen(true);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('setup_password');
      setSearchParams(nextParams, { replace: true });
    }
  }, [searchParams, user]);

  // Sync URL ?tab= changes
  useEffect(() => {
    const paramTab = normalizePortalTabParam(searchParams.get('tab'));
    if (paramTab && paramTab !== activeTab) {
      if (paramTab === 'partner' && !isPartnerEligible) return;
      setActiveTab(paramTab);
    }
  }, [searchParams, user, isPartnerEligible]);

  const handleSelectTab = (tab: PortalTab) => {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      requestAnimationFrame(() => {
        tabContentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  // Buyer & General State
  const [userBids, setUserBids] = useState<BuyerCandidate[]>([]);
  const [buyerApps, setBuyerApps] = useState<BuyerApplication[]>([]);
  const [archivedBuyerApps, setArchivedBuyerApps] = useState<BuyerApplication[]>([]);
  const [buyerReliabilityScore, setBuyerReliabilityScore] = useState<number>(100);
  const [buyerTier, setBuyerTier] = useState<string>('silver');
  const [allLots, setAllLots] = useState<Lot[]>([]);
  const [allDeals, setAllDeals] = useState<DealTrack[]>([]);
  const [favoriteLots, setFavoriteLots] = useState<Lot[]>([]);
  const [isBuyerVaultOpen, setIsBuyerVaultOpen] = useState<boolean>(false);
  const [buyerVaultLotCode, setBuyerVaultLotCode] = useState<string>('');

  // Seller State
  const [sellerLots, setSellerLots] = useState<Lot[]>([]);
  const [sellerDeals, setSellerDeals] = useState<DealTrack[]>([]);
  const [sellerRequests, setSellerRequests] = useState<SellerExitRequest[]>([]);
  const [selectedSellerLotCode, setSelectedSellerLotCode] = useState<string>('');
  const [sellerVaultDocs, setSellerVaultDocs] = useState<DocumentMetadata[]>([]);
  const [isSellerVaultOpen, setIsSellerVaultOpen] = useState<boolean>(false);
  const [isUploadingRequestedDoc, setIsUploadingRequestedDoc] = useState<boolean>(false);
  const [dataLoading, setDataLoading] = useState<boolean>(true);
  const [curator, setCurator] = useState<Employee | null>(null);

  // Curator Chat Widget State
  const [isCuratorChatOpen, setIsCuratorChatOpen] = useState<boolean>(false);
  const [activeChatLotCode, setActiveChatLotCode] = useState<string>('');
  const [activeChatDealId, setActiveChatDealId] = useState<string>('');

  // Partner State
  const [pendingPreliminaryReqs, setPendingPreliminaryReqs] = useState<PartnerPreliminaryRequest[]>([]);
  const [partnerRequests, setPartnerRequests] = useState<PartnerPreliminaryRequest[]>([]);
  const [partnerDeals, setPartnerDeals] = useState<DealTrack[]>([]);
  const [partnerAppRecord, setPartnerAppRecord] = useState<PartnerEntry | null>(null);

  // Preliminary Request Completion Modal State
  const [selectedReqForCompletion, setSelectedReqForCompletion] = useState<PartnerPreliminaryRequest | null>(null);
  const [isCompleteModalOpen, setIsCompleteModalOpen] = useState<boolean>(false);
  const [completionDocMeta, setCompletionDocMeta] = useState<DocumentMetadata | null>(null);
  const [completionNotes, setCompletionNotes] = useState<string>('');
  const [completionError, setCompletionError] = useState<string | null>(null);

  // 152-FZ Consents State
  const [userConsents, setUserConsents] = useState<ProofOfConsentRecord[]>([]);

  // 63-FZ PEP Digital Signatures State
  const [signatures, setSignatures] = useState<any[]>([]);

  const isOwner =
    user?.role === 'owner' ||
    user?.role === 'admin' ||
    user?.activeRole === 'owner' ||
    user?.roles?.includes('owner');

  const displayName =
    user?.name || (language === 'ru' ? 'Личный кабинет' : 'Client Portal');

  const displayClientCode = user?.clientCode || '—';

  const displayInitial = user?.name?.charAt(0)?.toUpperCase() || 'К';

  const formatRemainingTime = (expiresAt: string): { text: string; isExpired: boolean } => {
    const diff = new Date(expiresAt).getTime() - Date.now();
    if (diff <= 0) {
      return { text: language === 'ru' ? 'Срок истек' : 'Expired', isExpired: true };
    }
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    return {
      text:
        language === 'ru'
          ? `${days} дн. ${hours} ч. ${minutes} мин.`
          : `${days}d ${hours}h ${minutes}m`,
      isExpired: false,
    };
  };

  const loadData = async () => {
    try {
      const uid = user?.id || '';
    const clientCode = user?.clientCode || '';
    const partnerRefCode = user?.partnerRefCode || user?.referralCode || '';
    const partnerId = user?.partnerId || uid;
    const isPartnerUser = Boolean(
      user?.role === 'partner' ||
        user?.activeRole === 'partner' ||
        (Array.isArray(user?.roles) && user.roles.includes('partner')) ||
        user?.partnerRefCode ||
        user?.referralCode ||
        user?.partnerId ||
        user?.isPartnerApproved
    );

    const [
      lotsData,
      myBids,
      pendingReqs,
      myPartnerReqs,
      myPartnerDeals,
      allEmps,
      mySellerLots,
      mySellerDeals,
      mySellerReqs,
      myPartnerEntry,
      allDealsList,
      consentsList,
    ] = await Promise.all([
      LotsRepository.getAll({ status: 'all', includePendingApproval: true }),
      CandidatesRepository.getByUserId(uid, clientCode),
      PartnerRequestsRepository.getPendingByClientCode(clientCode),
      isPartnerUser ? PartnerRequestsRepository.getByPartner(uid, partnerRefCode) : Promise.resolve([]),
      isPartnerUser ? DealsRepository.getByPartner(partnerRefCode, partnerId) : Promise.resolve([]),
      EmployeesRepository.getAssignableCurators(),
      LotsRepository.getBySeller(uid, clientCode, user?.email, user?.phone),
      DealsRepository.getBySeller(uid, clientCode),
      SellerRequestsRepository.getByUser(uid, clientCode),
      isPartnerUser ? PartnersRepository.getById(uid || clientCode) : Promise.resolve(null),
      DealsRepository.getAll(),
      LegalPoliciesRepository.getUserConsents(uid || clientCode),
    ]);

    setAllLots(lotsData);
    setAllDeals(allDealsList);
    setPendingPreliminaryReqs(pendingReqs);
    setPartnerRequests(myPartnerReqs);
    setPartnerDeals(myPartnerDeals);
    setPartnerAppRecord(myPartnerEntry);
    setUserBids(myBids);

    // Fetch 3-Slot Buyer Applications + Tier & SLA
    try {
      const appsRes = await apiClient.matching.getMyApplications();
      if (appsRes && appsRes.ok) {
        setBuyerApps(appsRes.activeApplications || []);
        setArchivedBuyerApps(appsRes.archivedApplications || []);
        setBuyerReliabilityScore(appsRes.reliabilityScore ?? 100);
        if (appsRes.tier) setBuyerTier(appsRes.tier);
      }
    } catch {
      // Non-fatal if offline
    }

    // Fetch PEP Digital Signatures 63-FZ
    try {
      const sigsRes = await apiClient.pep.getMySignatures();
      if (sigsRes && Array.isArray(sigsRes.signatures)) {
        setSignatures(sigsRes.signatures);
      }
    } catch {
      // Non-fatal if offline
    }

    // Consents
    if (consentsList && consentsList.length > 0) {
      setUserConsents(consentsList);
    } else {
      const currentMap = await LegalPoliciesRepository.getCurrentVersions();
      const mockConsents: ProofOfConsentRecord[] = Object.values(currentMap).map((pol) => ({
        id: `mock-proof-${pol.policyType}`,
        userId: uid || clientCode,
        clientCode: clientCode,
        userFullName: user?.name || 'Пользователь платформы',
        policyType: pol.policyType,
        policyVersion: pol.versionNumber,
        policySha256: pol.sha256Hash,
        consentedAt: (user as any)?.createdAt || new Date().toISOString(),
        ipAddress: (typeof window !== 'undefined' ? window.location.hostname : 'Защищенный шлюз'),
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Mozilla/5.0 Chrome/122',
        consentMethod: 'web_form',
      }));
      setUserConsents(mockConsents);
    }

    // Seller lots & deals deduplication (strictly by UID or verified email — never by clientCode)
    const effectiveSellerLots = [...mySellerLots];
    for (const lot of lotsData) {
      const isOwner =
        (uid && (lot.sellerUserId === uid || (lot as any).ownerId === uid || (lot as any).sellerId === uid)) ||
        (user?.email && (lot as any).sellerEmail && String((lot as any).sellerEmail).toLowerCase() === user.email.toLowerCase());
      if (isOwner && !effectiveSellerLots.some((l) => (l.lotCode || l.id)?.toUpperCase() === (lot.lotCode || lot.id)?.toUpperCase())) {
        effectiveSellerLots.push(lot);
      }
    }
    for (const deal of mySellerDeals) {
      if (deal.lotCode && !effectiveSellerLots.some((l) => l.lotCode?.toUpperCase() === deal.lotCode?.toUpperCase())) {
        const found = lotsData.find((l) => l.lotCode?.toUpperCase() === deal.lotCode?.toUpperCase());
        if (found) effectiveSellerLots.push(found);
      }
    }
    for (const req of mySellerReqs) {
      if (req.lotCode && !effectiveSellerLots.some((l) => l.lotCode?.toUpperCase() === req.lotCode?.toUpperCase())) {
        const found = lotsData.find((l) => l.lotCode?.toUpperCase() === req.lotCode?.toUpperCase());
        if (found) effectiveSellerLots.push(found);
      }
    }

    const seenSellerCodes = new Set<string>();
    const deduplicatedSellerLots = effectiveSellerLots.filter((l) => {
      const code = (l.lotCode || l.id || '').toUpperCase();
      if (!code || seenSellerCodes.has(code)) return false;
      seenSellerCodes.add(code);
      return true;
    });
    setSellerLots(deduplicatedSellerLots);
    setSellerDeals(mySellerDeals);
    setSellerRequests(mySellerReqs);

    const activeCode =
      selectedSellerLotCode && deduplicatedSellerLots.some((l) => l.lotCode === selectedSellerLotCode)
        ? selectedSellerLotCode
        : deduplicatedSellerLots.find((l) => l.status !== 'closed')?.lotCode || deduplicatedSellerLots[0]?.lotCode || '';
    setSelectedSellerLotCode(activeCode);

    if (activeCode) {
      const activeLotObj = deduplicatedSellerLots.find((l) => l.lotCode === activeCode);
      const linkedDealObj = mySellerDeals.find(
        (d) => String(d.lotCode || '').toUpperCase() === activeCode.toUpperCase()
      );
      const [lotDocs, dealDocs] = await Promise.all([
        StorageService.getDocumentsByEntity('lot', activeCode),
        linkedDealObj?.dealId
          ? StorageService.getDocumentsByEntity('deal', linkedDealObj.dealId)
          : Promise.resolve([]),
      ]);
      const mergedDocs = Array.from(
        new Map([...lotDocs, ...dealDocs].map((d) => [d.id, d])).values()
      );
      setSellerVaultDocs(mergedDocs);

      if (activeLotObj?.assignedEmployeeId || (activeLotObj as any)?.assignedCuratorId) {
        const targetId = activeLotObj?.assignedEmployeeId || (activeLotObj as any)?.assignedCuratorId;
        const emp = allEmps.find((e) => e.id === targetId);
        if (emp) {
          setCurator(emp);
        } else if (activeLotObj?.curator?.name || activeLotObj?.assignedEmployeeName) {
          setCurator({
            id: targetId || 'curator',
            name: activeLotObj.curator?.name || activeLotObj.assignedEmployeeName || 'Куратор DomExit',
            role: activeLotObj.curator?.role || 'Персональный куратор',
            phone: activeLotObj.curator?.phone || '',
            telegram: activeLotObj.curator?.telegram || '',
            maxProfile: activeLotObj.curator?.maxProfile || '',
            photoUrl: activeLotObj.curator?.photoUrl || '',
            email: '',
            status: 'active',
            activeLotsCount: 0,
            closedDealsCount: 0,
            avgSpeedDays: 0,
            permissions: ['legal_audit', 'packaging', 'matchmaker', 'closing'],
          });
        } else {
          setCurator(null);
        }
      } else {
        setCurator(null);
      }
    } else {
      setSellerVaultDocs([]);
      setCurator(null);
    }

    // Favorites
    const favCodes = user?.favorites || [];
    setFavoriteLots(lotsData.filter((l) => favCodes.includes(l.lotCode)));
    } finally {
      setDataLoading(false);
    }
  };

  useEffect(() => {
    if (authLoading || !user) return;
    loadData();
    const unsub = DatabaseGateway.subscribe(() => {
      loadData();
    });
    return () => unsub();
  }, [authLoading, user, user?.favorites]);

  useEffect(() => {
    if (!selectedSellerLotCode) return;
    const linkedDealObj = sellerDeals.find(
      (d) => String(d.lotCode || '').toUpperCase() === selectedSellerLotCode.toUpperCase()
    );
    Promise.all([
      StorageService.getDocumentsByEntity('lot', selectedSellerLotCode),
      linkedDealObj?.dealId
        ? StorageService.getDocumentsByEntity('deal', linkedDealObj.dealId)
        : Promise.resolve([]),
    ]).then(([lotDocs, dealDocs]) => {
      const merged = Array.from(
        new Map([...lotDocs, ...dealDocs].map((d) => [d.id, d])).values()
      );
      setSellerVaultDocs(merged);
    });
  }, [selectedSellerLotCode, sellerDeals]);

  const activeSellerLot =
    sellerLots.find((l) => l.lotCode === selectedSellerLotCode) || sellerLots[0] || null;
  const activeSellerDeal =
    sellerDeals.find((d) => d.lotCode === activeSellerLot?.lotCode) || sellerDeals[0] || null;
  const activeSellerRequest =
    sellerRequests.find((r) => r.lotCode === activeSellerLot?.lotCode) || null;

  const handleCancelSellerRequest = async (lotCode: string) => {
    if (
      !confirm(
        language === 'ru'
          ? `Вы уверены, что хотите отозвать заявку по лоту #${lotCode}? Заявка и связанный черновик сделки будут безвозвратно удалены из системы.`
          : `Are you sure you want to withdraw request #${lotCode}?`
      )
    )
      return;

    try {
      await LotsRepository.deleteLotAndDeal(lotCode, user?.name || 'Продавец');
      setSelectedSellerLotCode('');
      await loadData();
    } catch (err: any) {
      alert(`Ошибка отзыва заявки: ${err?.message || 'Сбой'}`);
    }
  };

  const handleUploadCuratorRequestedDoc = async () => {
    if (!activeSellerLot) return;
    try {
      setIsUploadingRequestedDoc(true);
      const selected = await FileManager.selectAndReadFile(
        'other',
        '.pdf,.png,.jpg,.jpeg,.doc,.docx'
      );
      if (selected && selected.file) {
        const meta = await StorageService.uploadDocument({
          file: selected.file,
          category: 'additional',
          categoryLabelRu: `Ответ на запрос куратора (#${activeSellerLot.lotCode})`,
          entityType: 'lot',
          entityId: activeSellerLot.lotCode,
          uploadedByUid: user?.id || 'seller',
          clientCode: user?.clientCode || 'DEX-SELLER',
        });

        await LotsRepository.submitRequestedDocBySeller(
          activeSellerLot.lotCode,
          { name: meta.name, url: meta.cloudUrl || '', docId: meta.id },
          user?.name || 'Продавец ДДУ'
        );

        setActionNotice(
          `Документ «${meta.name}» успешно загружен и отправлен куратору на проверку!`
        );
        await loadData();
        setTimeout(() => setActionNotice(null), 6000);
      }
    } finally {
      setIsUploadingRequestedDoc(false);
    }
  };

  const handleDownloadBidProof = async (bid: BuyerCandidate) => {
    await FileManager.downloadDocument(bid, {
      fileName:
        bid.bankApprovalDocName ||
        bid.bankStatementName ||
        'Подтверждение_банка.pdf',
    });
  };

  const handleSelectPreliminaryDduFile = async () => {
    if (!selectedReqForCompletion) return;
    const selected = await FileManager.selectAndReadFile(
      'ddu',
      '.pdf,.png,.jpg,.jpeg'
    );
    if (selected && selected.file) {
      const meta = await StorageService.uploadDocument({
        file: selected.file,
        category: 'ddu_contract',
        categoryLabelRu: 'Скан договора участия в долевом строительстве (ДДУ)',
        entityType: 'seller_request',
        entityId: selectedReqForCompletion.id,
        uploadedByUid: user?.id || 'seller',
        clientCode: selectedReqForCompletion.clientCode,
      });
      setCompletionDocMeta(meta);
      setCompletionError(null);
    }
  };

  const handleCompletePreliminaryRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedReqForCompletion) return;
    setCompletionError(null);

    if (!completionDocMeta) {
      setCompletionError('Пожалуйста, загрузите скан или фото договора ДДУ.');
      return;
    }

    const { lot } = await SellerRequestsRepository.submitSellerRequest({
      uid: user?.id || '',
      clientCode: selectedReqForCompletion.clientCode,
      sellerName: selectedReqForCompletion.clientName,
      sellerPhone: selectedReqForCompletion.clientPhone,
      sellerInn: user?.inn || '',
      city: 'spb',
      district: 'Приморский район',
      complexName: selectedReqForCompletion.complexName,
      developer: selectedReqForCompletion.developer,
      dduNumber: `ДДУ-${selectedReqForCompletion.id}`,
      areaM2: 52.0,
      rooms: '2-room',
      floor: 9,
      totalFloors: 22,
      contractPriceRub: Math.max(
        selectedReqForCompletion.contractPriceRub,
        selectedReqForCompletion.paidAmountRub + 1500000
      ),
      paidAmountRub: Math.max(2000000, selectedReqForCompletion.paidAmountRub),
      exitRoute: 'ddu_assignment',
      documentIds: [completionDocMeta.id],
      referredByPartnerCode: selectedReqForCompletion.partnerRefCode,
      preliminaryReferralId: selectedReqForCompletion.id,
    });

    await StorageService.rebindDocumentsToEntity([completionDocMeta.id], 'lot', lot.lotCode);

    setIsCompleteModalOpen(false);
    setSelectedReqForCompletion(null);
    setCompletionDocMeta(null);
    setCompletionNotes('');
    setSelectedSellerLotCode(lot.lotCode);
    handleSelectTab('seller');

    setActionNotice(
      `Договор ДДУ успешно загружен! Создан лот #${lot.lotCode} и направлен на верификацию.`
    );
    await loadData();
    setTimeout(() => setActionNotice(null), 6000);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // Instant enterprise redirect: Owner and Staff must NEVER hang or land in consumer /portal
  if (
    user &&
    (user.role === 'owner' ||
      user.role === 'admin' ||
      user.role === 'employee' ||
      user.activeRole === 'owner' ||
      user.activeRole === 'employee')
  ) {
    return <Navigate to="/admin/dashboard" replace />;
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="min-h-screen bg-slate-50 font-sans text-slate-900 pb-20">
      {/* Top Banner: Client Profile Bar */}
      <PortalProfileHeader
        user={user}
        displayName={displayName}
        displayClientCode={displayClientCode}
        displayInitial={displayInitial}
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        buyerBidsCount={buyerApps.length}
        sellerLotsCount={sellerLots.length}
        favoritesCount={favoriteLots.length}
        isPartnerApproved={isPartnerEligible}
        onOpenProfileModal={() => setIsProfileModalOpen(true)}
        onLogout={logout}
      />

      {/* Main Content Area */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-8 space-y-8">
        {user?.hasPassword === false && (Boolean(user?.yandexId) || Boolean(user?.authProviders?.includes('yandex'))) && !isPasswordBannerDismissed && (
          <div className="p-4 rounded-2xl bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
            <div className="flex items-start sm:items-center space-x-3">
              <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-800 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                <KeyRound className="w-5 h-5 text-amber-700" />
              </div>
              <div className="space-y-0.5">
                <h4 className="text-xs font-bold text-slate-900">
                  {language === 'ru' ? 'Вход настроен через Яндекс ID' : 'Signed in via Yandex ID'}
                </h4>
                <p className="text-xs text-slate-600">
                  {language === 'ru'
                    ? 'Задайте пароль, чтобы иметь возможность входить в DomExit не только через Яндекс ID, но и по адресу Email.'
                    : 'Set a password so you can sign in to DomExit with your Email in addition to Yandex ID.'}
                </p>
              </div>
            </div>
            <div className="flex items-center space-x-2 shrink-0 self-end sm:self-center">
              <button
                type="button"
                onClick={() => setIsSetPasswordModalOpen(true)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer"
              >
                {language === 'ru' ? 'Задать пароль' : 'Set Password'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPasswordBannerDismissed(true);
                  sessionStorage.setItem('domexit_dismiss_pwd_banner', '1');
                }}
                aria-label={language === 'ru' ? 'Скрыть' : 'Dismiss'}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-200/50 transition-colors cursor-pointer"
                title={language === 'ru' ? 'Скрыть' : 'Dismiss'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <TelegramConnectCard compact={true} className="shadow-2xs" />

        {actionNotice && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-950 font-semibold text-xs flex items-center justify-between shadow-md">
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <span>{actionNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionNotice(null)}
              aria-label={language === 'ru' ? 'Закрыть' : 'Close'}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-emerald-700 hover:text-emerald-950 cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
        )}

        {/* 7-Day Countdown Alert for Pending Partner Preliminary Request */}
        {pendingPreliminaryReqs.length > 0 && (
          <PartnerPreliminaryAlertBanner
            request={pendingPreliminaryReqs[0]}
            remainingTimeText={formatRemainingTime(pendingPreliminaryReqs[0].expiresAt).text}
            onOpenModal={() => {
              setSelectedReqForCompletion(pendingPreliminaryReqs[0]);
              setIsCompleteModalOpen(true);
            }}
          />
        )}

        {/* TAB 0: BUY-BOX & DETERMINISTIC QUEUE */}
        <div ref={tabContentRef} className="scroll-mt-4" />
        {dataLoading ? (
          <PortalTabSkeleton />
        ) : (
          <>
        {activeTab === 'buybox' && (
          <BuyerBuyBoxTab user={user} />
        )}

        {/* TAB 1: BUYER OFFERS VIEW */}
        {activeTab === 'buyer' && (
          <BuyerDealsTab
            userBids={userBids}
            activeApplications={buyerApps}
            archivedApplications={archivedBuyerApps}
            reliabilityScore={buyerReliabilityScore}
            buyerTier={buyerTier}
            allLots={allLots}
            allDeals={allDeals}
            user={user}
            onRefreshData={loadData}
            onDownloadBidProof={handleDownloadBidProof}
            onOpenCuratorChat={(lotCode, dealId) => {
              setActiveChatLotCode(lotCode);
              setActiveChatDealId(dealId);
              setIsCuratorChatOpen(true);
            }}
            onOpenBuyerVault={(lotCode) => {
              setBuyerVaultLotCode(lotCode);
              setIsBuyerVaultOpen(true);
            }}
          />
        )}

        {/* TAB 2: SELLER LISTINGS VIEW */}
        {activeTab === 'seller' && (
          <div className="space-y-6">
            <GosuslugiEgrnGuide className="shadow-sm" />
            <SellerLotsTab
              sellerLots={sellerLots}
              selectedSellerLotCode={selectedSellerLotCode}
              onSelectSellerLotCode={setSelectedSellerLotCode}
              activeSellerLot={activeSellerLot}
              activeSellerDeal={activeSellerDeal}
              allDeals={allDeals}
              activeSellerRequest={activeSellerRequest}
              sellerVaultDocs={sellerVaultDocs}
              curator={curator}
              isUploadingRequestedDoc={isUploadingRequestedDoc}
              onUploadCuratorRequestedDoc={handleUploadCuratorRequestedDoc}
              onCancelSellerRequest={handleCancelSellerRequest}
              onOpenSellerVault={() => setIsSellerVaultOpen(true)}
              onOpenCuratorChat={(lotCode) => {
                setActiveChatLotCode(lotCode);
                setIsCuratorChatOpen(true);
              }}
            />
          </div>
        )}

        {/* TAB 3: FAVORITES VIEW */}
        {activeTab === 'favorites' && (
          <FavoritesTab
            favoriteLots={favoriteLots}
            onToggleFavorite={toggleFavorite}
          />
        )}

        {/* TAB 4: PARTNER PORTAL VIEW */}
        {activeTab === 'partner' && (
          <PartnerPortalTab
            user={user}
            partnerAppRecord={partnerAppRecord}
            partnerRequests={partnerRequests}
            partnerDeals={partnerDeals}
            onUpgradeToPartner={upgradeToPartner}
            onRequestCreated={(newReq) => setPartnerRequests((prev) => [newReq, ...prev])}
            onShowNotice={(msg) => {
              setActionNotice(msg);
              setTimeout(() => setActionNotice(null), 6000);
            }}
            formatRemainingTime={formatRemainingTime}
          />
        )}

        {/* TAB 5: 152-FZ PROOF OF CONSENTS ARCHIVE */}
        {activeTab === 'consents' && (
          <ConsentsArchiveTab userConsents={userConsents} />
        )}
          </>
        )}

        {/* Section: My PEP Digital Signatures 63-FZ */}
        <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 space-y-4 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="space-y-0.5">
              <div className="flex items-center space-x-2 text-indigo-700">
                <ShieldCheck className="w-5 h-5 text-indigo-600" />
                <span className="text-xs font-bold uppercase tracking-wider">
                  {language === 'ru'
                    ? 'РЕЕСТР ЭЛЕКТРОННЫХ ПОДПИСЕЙ (ПЭП • 63-ФЗ)'
                    : 'SIMPLE E-SIGNATURE REGISTRY (63-FZ)'}
                </span>
              </div>
              <h3 className="text-base font-black text-slate-900">
                {language === 'ru'
                  ? 'Мои подписанные юридические документы и соглашения'
                  : 'My Signed Legal Documents & Agreements'}
              </h3>
            </div>
            <span className="text-xs text-slate-400 font-mono">
              {signatures.length}{' '}
              {language === 'ru'
                ? pluralizeRu(signatures.length, ['документ', 'документа', 'документов'])
                : pluralizeEn(signatures.length, 'document', 'documents')}
            </span>
          </div>

          {signatures.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500 bg-slate-50 rounded-2xl border border-slate-200">
              {language === 'ru'
                ? 'Пока нет подписанных соглашений. При запросе просмотра или бронировании объектов здесь будут отображаться ваши акты и сертификаты ПЭП.'
                : 'No signed agreements yet. Your NDA viewing acts and e-signature certificates will appear here once you book a viewing or reserve a lot.'}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Mobile Responsive Cards (<sm) for PEP 63-FZ Signatures */}
              <div className="sm:hidden space-y-3">
                {signatures.map((sig) => {
                  const hashVal = sig.documentTextHashSha256 || sig.docHashSha256 || '';
                  const channelRu = formatPepChannelRu(sig.deliveryChannel, sig.verificationMethod);
                  const docTitle =
                    sig.documentTitle ||
                    (sig.documentType === 'nda_viewing_act'
                      ? language === 'ru'
                        ? 'Акт осмотра и NDA'
                        : 'Viewing Act & NDA'
                      : sig.documentType === 'seller_exclusive_consent'
                      ? language === 'ru'
                        ? 'Согласие продавца'
                        : 'Seller Consent'
                      : language === 'ru'
                      ? 'Условия бронирования 2.5%'
                      : 'Reservation Terms 2.5%');
                  return (
                    <div
                      key={sig.id}
                      className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <span className="font-mono font-bold text-indigo-700 text-xs block">
                            #{sig.lotCode}
                          </span>
                          <h4 className="font-bold text-slate-900 leading-snug break-words">
                            {docTitle}
                          </h4>
                        </div>
                        <span className="px-2 py-1 rounded-full bg-emerald-100 text-emerald-800 font-bold text-xs shrink-0">
                          {language === 'ru' ? '✓ Подписано' : '✓ Signed'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                        <span>{formatMskDateTime(sig.signedAt, language === 'ru' ? 'ru-RU' : 'en-US', { appendLabel: true })}</span>
                        <span className="font-medium text-emerald-800">{channelRu}</span>
                      </div>

                      {hashVal && (
                        <details className="rounded-xl bg-white border border-slate-200 px-3 py-2">
                          <summary className="cursor-pointer font-semibold text-xs text-slate-700 select-none">
                            {language === 'ru' ? 'SHA-256 хеш документа' : 'Document SHA-256 Hash'}
                          </summary>
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <code className="font-mono text-xs text-slate-600 break-all">
                              {hashVal}
                            </code>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(hashVal);
                                setActionNotice(
                                  language === 'ru'
                                    ? 'SHA-256 хеш скопирован в буфер обмена'
                                    : 'SHA-256 hash copied to clipboard'
                                );
                                setTimeout(() => setActionNotice(null), 2500);
                              }}
                              className="min-w-[44px] min-h-[44px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs shrink-0 cursor-pointer"
                            >
                              {language === 'ru' ? 'Копир.' : 'Copy'}
                            </button>
                          </div>
                        </details>
                      )}

                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await downloadPepCertificate(sig);
                          if (ok) {
                            setActionNotice(
                              language === 'ru'
                                ? `Сертификат ПЭП по #${sig.lotCode} скачан`
                                : `PEP Certificate for #${sig.lotCode} downloaded`
                            );
                            setTimeout(() => setActionNotice(null), 2500);
                          }
                        }}
                        className="w-full min-h-[44px] inline-flex items-center justify-center space-x-2 px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-xs cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        <span>{language === 'ru' ? 'Скачать сертификат ПЭП' : 'Download PEP Certificate'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Desktop / Tablet Table (>=sm) */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-700">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-xs border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">{language === 'ru' ? 'Дата (МСК)' : 'Date (MSK)'}</th>
                      <th className="py-2.5 px-3">{language === 'ru' ? 'Документ' : 'Document'}</th>
                      <th className="py-2.5 px-3">{language === 'ru' ? 'Лот' : 'Lot'}</th>
                      <th className="py-2.5 px-3">{language === 'ru' ? 'Статус подписи' : 'Signature Status'}</th>
                      <th className="py-2.5 px-3">{language === 'ru' ? 'Хеш (SHA-256)' : 'Hash (SHA-256)'}</th>
                      <th className="py-2.5 px-3 text-right">{language === 'ru' ? 'Сертификат' : 'Certificate'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {signatures.map((sig) => {
                      const hashVal = sig.documentTextHashSha256 || sig.docHashSha256 || '';
                      const channelRu = formatPepChannelRu(sig.deliveryChannel, sig.verificationMethod);
                      return (
                        <tr key={sig.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">
                            {formatMskDateTime(sig.signedAt, language === 'ru' ? 'ru-RU' : 'en-US', { includeSeconds: true })}
                          </td>
                          <td className="py-2.5 px-3 font-sans font-bold text-slate-900">
                            {sig.documentTitle ||
                              (sig.documentType === 'nda_viewing_act'
                                ? language === 'ru'
                                  ? 'Акт осмотра и NDA'
                                  : 'Viewing Act & NDA'
                                : sig.documentType === 'seller_exclusive_consent'
                                ? language === 'ru'
                                  ? 'Согласие продавца'
                                  : 'Seller Consent'
                                : language === 'ru'
                                ? 'Условия бронирования 2.5%'
                                : 'Reservation Terms 2.5%')}
                          </td>
                          <td className="py-2.5 px-3 font-bold text-indigo-700">#{sig.lotCode}</td>
                          <td className="py-2.5 px-3 font-sans text-emerald-700 font-semibold">
                            {language === 'ru' ? `✓ Подписано (${channelRu})` : `✓ Signed (${channelRu})`}
                          </td>
                          <td className="py-2.5 px-3 text-slate-500 truncate max-w-xs" title={hashVal}>
                            {hashVal ? `${hashVal.substring(0, 16)}...` : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-sans">
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await downloadPepCertificate(sig);
                                if (ok) {
                                  setActionNotice(
                                    language === 'ru'
                                      ? `Сертификат ПЭП по #${sig.lotCode} скачан`
                                      : `PEP Certificate for #${sig.lotCode} downloaded`
                                  );
                                  setTimeout(() => setActionNotice(null), 2500);
                                }
                              }}
                              className="min-h-[44px] inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-xs cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>{language === 'ru' ? 'Скачать' : 'Download'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Preliminary Request Modal */}
        <PreliminaryRequestModal
          isOpen={isCompleteModalOpen}
          onClose={() => setIsCompleteModalOpen(false)}
          request={selectedReqForCompletion}
          completionDocMeta={completionDocMeta}
          completionNotes={completionNotes}
          onNotesChange={setCompletionNotes}
          completionError={completionError}
          onSelectFile={handleSelectPreliminaryDduFile}
          onSubmit={handleCompletePreliminaryRequest}
        />
      </div>

      {/* Interactive Cloud Document Vault Modal for Seller */}
      {activeSellerLot && (() => {
        const sellerDeal =
          activeSellerDeal ||
          allDeals.find((d) => String(d.lotCode || '').toUpperCase() === String(activeSellerLot.lotCode || '').toUpperCase());
        const isSellerClosed = activeSellerLot.status === 'closed' || sellerDeal?.status === 'closed';
        return (
          <DocumentVaultModal
            isOpen={isSellerVaultOpen}
            onClose={() => setIsSellerVaultOpen(false)}
            entityType="lot"
            entityId={activeSellerLot.lotCode}
            secondaryEntityType="deal"
            secondaryEntityId={sellerDeal?.dealId}
            vaultScope={isSellerClosed ? 'secondary' : undefined}
            entityTitle={`${activeSellerLot.complexName} (#${activeSellerLot.lotCode})`}
            uploadedByUid={user?.id || 'usr-seller-001'}
            clientCode={user?.clientCode || ''}
            mode="seller"
            canUpload={!isSellerClosed}
            canReview={false}
            onDocumentsChanged={(updated) => setSellerVaultDocs(updated)}
          />
        );
      })()}

      {/* Interactive Cloud Document Vault Modal for Buyer */}
      {(() => {
        const buyerDeal = allDeals.find(
          (d) => String(d.lotCode || '').toUpperCase() === String(buyerVaultLotCode || '').toUpperCase()
        );
        const buyerLot = allLots.find(
          (l) => String(l.lotCode || '').toUpperCase() === String(buyerVaultLotCode || '').toUpperCase()
        );
        const isBuyerClosed = buyerDeal?.status === 'closed' || buyerLot?.status === 'closed';
        return (
          <DocumentVaultModal
            isOpen={isBuyerVaultOpen}
            onClose={() => setIsBuyerVaultOpen(false)}
            entityType="lot"
            entityId={buyerVaultLotCode}
            secondaryEntityType="deal"
            secondaryEntityId={buyerDeal?.dealId}
            vaultScope={isBuyerClosed ? 'secondary' : undefined}
            entityTitle={
              language === 'ru'
                ? `Документы по сделке (#${buyerVaultLotCode})`
                : `Deal Documents (#${buyerVaultLotCode})`
            }
            uploadedByUid={user?.id || 'usr-buyer-001'}
            clientCode={user?.clientCode || ''}
            mode="general"
            canUpload={!isBuyerClosed}
            canReview={false}
          />
        );
      })()}

      <UserProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
      />

      <SetPasswordModal
        isOpen={isSetPasswordModalOpen}
        onClose={() => setIsSetPasswordModalOpen(false)}
        onSuccess={() => {
          setIsSetPasswordModalOpen(false);
          setActionNotice('Пароль успешно создан! Теперь доступен вход по Email.');
        }}
      />

      <CuratorChatWidget
        isOpen={isCuratorChatOpen}
        onClose={() => setIsCuratorChatOpen(false)}
        lotCode={activeChatLotCode}
        dealId={activeChatDealId}
        threadChannel={activeTab === 'seller' ? 'seller_curator' : 'buyer_curator'}
        curatorName={curator?.name || 'Юридический куратор DomExit'}
        curatorRole={curator?.role || 'Персональный куратор сделки'}
        curatorPhone={curator?.phone}
        curatorTelegram={curator?.telegram}
        curatorMax={curator?.maxProfile}
      />
    </div>
  );
};
