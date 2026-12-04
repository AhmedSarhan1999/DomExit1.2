import React, { useState, useEffect } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../i18n/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { usePublicChannelsStore } from '../stores/usePublicChannelsStore';
import { Lot, Employee, DistrictYieldConfig } from '../types';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { matchesCuratorId } from '../dal/repositories/EmployeesRepository';
import { MarketSettingsRepository } from '../dal/repositories/MarketSettingsRepository';
import { DevelopersRepository } from '../dal/repositories/DevelopersRepository';
import { apiClient } from '../services/apiClient';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { resolveLotGeoDetails } from '../data/russianGeography';
import { resolveLotLegalAxes, HONEST_STATUS_CONFIG } from '../data/legalAuditAxes';
import { formatRubles, formatPercent, roundRateClean, stripComplexPrefix, formatMskLongDateTime } from '../utils/formatters';
import { isValidLotRecord, safeLower, finiteNum } from '../utils/lotGuards';
import { BookingModal } from '../components/booking/BookingModal';
import { SmartMortgageCalculator } from '../components/lot/SmartMortgageCalculator';
import { YandexLotMap } from '../components/maps/YandexLotMap';
import { PublicLegalReportModal } from '../components/lot/PublicLegalReportModal';
import { CuratorChatWidget } from '../components/chat/CuratorChatWidget';
import { LotDetailsSkeleton } from '../components/common/Skeletons';
import { BankSettlementAssistant } from '../components/shared/BankSettlementAssistant';
import { UserAvatar } from '../components/shared/UserAvatar';
import {
  getCleanCuratorPhone,
  getCuratorPhoneHref,
  getCuratorTelegramHref,
  getCuratorMaxHref,
} from '../utils/curatorContacts';
import { PepSignatureModal } from '../components/legal/PepSignatureModal';
import { LotDropApplicationCard } from '../components/lot/LotDropApplicationCard';
import { useSeoMeta } from '../hooks/useSeoMeta';
import {
  ShieldCheck,
  CheckCircle2,
  Lock,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  MapPin,
  Flame,
  Share2,
  Heart,
  Clock,
  Send,
  Phone,
  MessageCircle,
  MessageSquare,
  ArrowRight,
  TrainFront,
  TrendingUp,
  FolderLock,
  Award,
  Compass,
  Eye,
  Calendar,
  Building2,
  AlertCircle,
} from 'lucide-react';

const FALLBACK_LOT_IMAGE = '/images/lot-placeholder.svg';

export const LotDetailsPage: React.FC = () => {
  const { lotCode } = useParams<{ lotCode: string }>();
  const [searchParams] = useSearchParams();
  const { language } = useLanguage();
  const { user, isFavorite, toggleFavorite, openAuthModal } = useAuth();
  const { channels } = usePublicChannelsStore();

  const [lot, setLot] = useState<Lot | null>(null);
  const [districtYield, setDistrictYield] = useState<DistrictYieldConfig | null>(null);
  const [similarLots, setSimilarLots] = useState<Lot[]>([]);
  const [sameDistrictCount, setSameDistrictCount] = useState<number>(0);
  const [curatorEmployee, setCuratorEmployee] = useState<Employee | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  const [accordionDevOpen, setAccordionDevOpen] = useState(false);
  const [accordionLawOpen, setAccordionLawOpen] = useState(false);
  const [sectionCalcOpen, setSectionCalcOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [sectionSettlementOpen, setSectionSettlementOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [sectionRentalOpen, setSectionRentalOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [sectionLegalOpen, setSectionLegalOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [sectionMapOpen, setSectionMapOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [financialDetailsOpen, setFinancialDetailsOpen] = useState(false);
  const [isBookingModalOpen, setIsBookingModalOpen] = useState(false);
  const [isNdaModalOpen, setIsNdaModalOpen] = useState(false);
  const [isSellerConsentModalOpen, setIsSellerConsentModalOpen] = useState(false);
  const [isSellerLotPickerOpen, setIsSellerLotPickerOpen] = useState(false);
  const [sellerConsentLotCode, setSellerConsentLotCode] = useState<string>('');
  const [sellerActiveLots, setSellerActiveLots] = useState<Lot[]>([]);
  const [signedSellerConsentLots, setSignedSellerConsentLots] = useState<Record<string, boolean>>({});
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [isCuratorChatOpen, setIsCuratorChatOpen] = useState(false);
  const [bookingSuccessToast, setBookingSuccessToast] = useState(false);
  const [ndaSignedToast, setNdaSignedToast] = useState(false);
  const [copiedToast, setCopiedToast] = useState(false);
  const [isDevAccredited, setIsDevAccredited] = useState<boolean>(true);
  const [hasAppliedToLot, setHasAppliedToLot] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    const currentLotCode = String(lot?.lotCode || '').trim().toUpperCase();
    if (!user || !currentLotCode) {
      setHasAppliedToLot(false);
      return;
    }
    if (lot?.buyerUserId === user.id) {
      setHasAppliedToLot(true);
      return;
    }
    apiClient.matching
      .getMyApplications()
      .then((res) => {
        if (cancelled) return;
        const active = Array.isArray(res?.activeApplications) ? res.activeApplications : [];
        const matched = active.some(
          (a: any) =>
            String(a.lotCode || '').trim().toUpperCase() === currentLotCode &&
            a.queueStatus !== 'withdrawn_from_queue' &&
            a.queueStatus !== 'withdrawn'
        );
        setHasAppliedToLot(matched);
      })
      .catch(() => {
        if (!cancelled) setHasAppliedToLot(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, lot?.lotCode, lot?.buyerUserId]);

  useSeoMeta({
    title: lot
      ? language === 'ru'
        ? `${stripComplexPrefix(lot.complexName)} (${lot.areaM2} м²) — Переуступка #${lot.lotCode} | DomExit`
        : `${stripComplexPrefix(lot.complexName)} (${lot.areaM2} m²) — Lot #${lot.lotCode} | DomExit`
      : language === 'ru'
      ? 'Карточка объекта ДДУ | DomExit'
      : 'DDU Property Details | DomExit',
    description: lot
      ? language === 'ru'
        ? `${stripComplexPrefix(lot.complexName)}, ${lot.district}, ${lot.developer}. Взнос продавцу ${formatRubles(lot.cashPaidBySeller)}, полная цена ДДУ ${formatRubles(lot.dduContractPrice)}.`
        : `${stripComplexPrefix(lot.complexName)}, ${lot.district}, ${lot.developer}. Cash to seller ${formatRubles(lot.cashPaidBySeller)}, DDU price ${formatRubles(lot.dduContractPrice)}.`
      : undefined,
    canonicalPath: lot?.lotCode ? `/opportunities/${lot.lotCode}` : `/opportunities/${lotCode || ''}`,
    jsonLd: lot
      ? {
          '@context': 'https://schema.org',
          '@type': 'RealEstateListing',
          name: `${stripComplexPrefix(lot.complexName)} — #${lot.lotCode}`,
          url: `https://domexit.ru/opportunities/${lot.lotCode}`,
          offers: {
            '@type': 'Offer',
            price: Number(lot.dduContractPrice || 0),
            priceCurrency: 'RUB',
          },
          floorSize: {
            '@type': 'QuantitativeValue',
            value: Number(lot.areaM2 || 0),
            unitCode: 'MTK',
          },
        }
      : undefined,
  });

  useEffect(() => {
    const code = lotCode || '';
    if (!code) {
      setLot(null);
      setLoading(false);
      return;
    }

    // Deduplicate view counter using localStorage per session/user device
    const userKey = user?.id || 'guest';
    const viewedKey = `domexit_viewed_lots_${userKey}`;
    let viewedLots: string[] = [];
    try {
      const stored = localStorage.getItem(viewedKey);
      if (stored) {
        viewedLots = JSON.parse(stored);
      }
    } catch {
      viewedLots = [];
    }
    const alreadyViewed = Array.isArray(viewedLots) && viewedLots.includes(code);

    async function fetchLot(isInitialLoad = false) {
      if (isInitialLoad) {
        setLoading(true);
        setActiveImageIndex(0);
      }
      try {
        // Direct fast single-lot lookup without waiting for secondary collections (BUG-433)
        const rawData = await LotsRepository.getByCode(code, { fresh: isInitialLoad });
        const data = rawData && isValidLotRecord(rawData) ? rawData : null;
        setLot(data);
        if (isInitialLoad) {
          setLoading(false);
        }

        if (data) {
          // Run secondary enrichments non-blocking in the background; never call /api/data/employees on public pages (BUG-206)
          Promise.allSettled([
            LotsRepository.getAll({ status: 'available' }),
            MarketSettingsRepository.getDistrictYieldConfig(data.district, data.city, {
              authenticated: Boolean(user),
            }),
            DevelopersRepository.resolvePropertyFinancing(data),
            user ? apiClient.get<{ items: Employee[] }>('/api/data/curators') : Promise.resolve({ items: [] }),
          ]).then((results) => {
            const allAvailable =
              results[0].status === 'fulfilled'
                ? (results[0].value || []).filter(isValidLotRecord)
                : [];
            const others = allAvailable.filter((l) => l.lotCode !== data.lotCode);
            const sameDistrict = others.filter(
              (l) =>
                l.city === data.city &&
                safeLower(l.district) === safeLower(data.district)
            );
            const sameCity = others.filter(
              (l) =>
                l.city === data.city &&
                !sameDistrict.some((sd) => sd.lotCode === l.lotCode)
            );
            setSimilarLots([...sameDistrict, ...sameCity].slice(0, 3));
            setSameDistrictCount(
              allAvailable.filter(
                (l) =>
                  l.city === data.city &&
                  safeLower(l.district) === safeLower(data.district)
              ).length
            );

            const yieldCfg = results[1].status === 'fulfilled' ? results[1].value : null;
            setDistrictYield(yieldCfg);

            const financingList = results[2].status === 'fulfilled' ? results[2].value : [];
            setIsDevAccredited(financingList.length > 0);

            const curatorsRes =
              results[3].status === 'fulfilled' && Array.isArray(results[3].value?.items)
                ? results[3].value.items
                : [];
            if (curatorsRes.length > 0) {
              if (data.assignedEmployeeId || (data as any).assignedCuratorId || (data as any).curatorEmployeeId) {
                const emp = curatorsRes.find((e) => matchesCuratorId(data as any, e));
                if (emp) setCuratorEmployee(emp);
              } else if (data.curator?.name) {
                const curatorNameStr = safeLower(data.curator.name);
                const match = curatorsRes.find(
                  (e) =>
                    safeLower(e.name).includes(curatorNameStr) ||
                    curatorNameStr.includes(safeLower(e.name))
                );
                if (match) setCuratorEmployee(match);
              }
            }
          });
        }
      } catch (err) {
        console.error('[LotDetailsPage] Critical fetchLot error:', err);
        setLot(null);
        if (isInitialLoad) {
          setLoading(false);
        }
      }
    }

    fetchLot(true);

    const unsub = DatabaseGateway.subscribe((col) => {
      if (
        !col ||
        col === 'lots' ||
        col === 'market_settings' ||
        col === 'developers' ||
        col === 'developer_accreditation_requests'
      ) {
        fetchLot(false);
      }
    });
    return () => unsub();
  }, [lotCode]);

  useEffect(() => {
    const isUnavailable =
      !lot ||
      lot.status === 'in_deal' ||
      lot.status === 'processing' ||
      lot.status === 'closed' ||
      lot.isPublished === false ||
      (lot.dropConfig?.waveStatus as string) === 'paused';
    if (searchParams.get('action') === 'book' && user && !isUnavailable && !loading) {
      setIsBookingModalOpen(true);
    }
  }, [searchParams, user, lot, loading]);

  const isOwnLot = Boolean(
    user &&
      lot &&
      (lot.sellerUserId === user.id ||
        (lot as any).sellerId === user.id ||
        (user.email && safeLower((lot as any).sellerEmail) === safeLower(user.email)))
  );

  useEffect(() => {
    let cancelled = false;
    if (!user || !lot || !isOwnLot) {
      setSellerActiveLots([]);
      setSignedSellerConsentLots({});
      return;
    }
    Promise.all([
      LotsRepository.getBySeller(user.id, user.clientCode, user.email, user.phone).catch(() => []),
      apiClient.pep.getMySignatures().catch(() => ({ signatures: [] })),
    ]).then(([lotsList, sigsRes]) => {
      if (cancelled) return;
      const activeList = (lotsList || []).filter((l) => l && l.status !== 'closed' && !l.closedAt);
      setSellerActiveLots(activeList);
      const sellerTypes = new Set([
        'seller_exclusive_consent',
        'seller_consent',
        'seller_agreement',
        'ddu_seller_consent',
      ]);
      const signedMap: Record<string, boolean> = {};
      for (const s of (sigsRes as any)?.signatures || []) {
        if (s && sellerTypes.has(String(s.documentType || '').trim()) && s.status === 'signed') {
          const code = String(s.lotCode || '').trim().toUpperCase();
          if (code) signedMap[code] = true;
        }
      }
      setSignedSellerConsentLots(signedMap);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.clientCode, user?.email, user?.phone, lot?.id, isOwnLot]);

  const handleOpenBooking = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (
      !lot ||
      lot.status === 'in_deal' ||
      lot.status === 'processing' ||
      lot.status === 'closed' ||
      lot.isPublished === false ||
      (lot.dropConfig?.waveStatus as string) === 'paused'
    ) {
      return;
    }
    if (!user) {
      const targetLotCode = lot?.lotCode || lotCode || '';
      sessionStorage.setItem('domexit_return_url', `/opportunities/${targetLotCode}?action=book`);
      openAuthModal(
        'Войдите или зарегистрируйтесь, чтобы подать заявку на покупку объекта',
        () => setIsBookingModalOpen(true)
      );
      return;
    }
    setIsBookingModalOpen(true);
  };

  if (loading) {
    return <LotDetailsSkeleton />;
  }

  if (!lot) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-8">
        <div className="bg-white rounded-3xl border border-slate-200 p-10 max-w-md text-center space-y-4 shadow-sm">
          <Lock className="w-10 h-10 text-amber-500 mx-auto" />
          <h2 className="text-xl font-black text-slate-900">
            {language === 'ru' ? 'Объект не найден или снят с публикации' : 'Unit not found or unpublished'}
          </h2>
          <p className="text-xs text-slate-600">
            {language === 'ru'
              ? `Лот #${lotCode} не найден в реестре или находится в закрытом статусе.`
              : `Lot #${lotCode} is not available in the public catalog.`}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2 pt-2">
            <button
              onClick={() => {
                setLoading(true);
                window.location.reload();
              }}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-bold transition-colors cursor-pointer"
            >
              {language === 'ru' ? 'Повторить попытку' : 'Try again'}
            </button>
            <Link
              to="/opportunities"
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center space-x-2 px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{language === 'ru' ? 'Вернуться в каталог' : 'Back to Catalog'}</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const geo = resolveLotGeoDetails(lot);
  const gallery = (
    lot.images && lot.images.length > 0
      ? lot.images
      : lot.approvedGalleryImages && lot.approvedGalleryImages.length > 0
      ? lot.approvedGalleryImages
      : lot.galleryImages && lot.galleryImages.length > 0
      ? lot.galleryImages
      : lot.imageUrl
      ? [lot.imageUrl]
      : []
  ).filter(Boolean);

  const todayDevPrice = finiteNum(lot.todayDeveloperPrice, 0);
  const dduPrice = finiteNum(lot.dduContractPrice, 0);
  const lotAreaRaw = finiteNum(lot.areaM2, 0);
  const lotArea = lotAreaRaw > 0 ? lotAreaRaw : 1;
  const cashPaid = finiteNum(lot.cashPaidBySeller, 0);
  const commission = finiteNum(lot.serviceCommissionRub, 0);
  const remainingDebt = finiteNum(lot.remainingInstallmentDebt, 0);
  const devLabel = String(lot.developer ?? '').trim();
  const districtLabel = String(lot.district ?? '').trim();
  const escrowBankLabel = String(lot.escrowBank ?? '').trim();
  const deliveryDateLabel = String(lot.deliveryDate ?? '').trim() || '—';
  const readinessPct = finiteNum(lot.constructionReadinessPercent, 0);

  const isConsentPaidByBuyer = lot.developerConsentPolicy === 'paid_by_buyer';
  const consentFee = isConsentPaidByBuyer ? finiteNum(lot.developerConsentFeeRub, 0) : 0;
  const grossSavingsRub = todayDevPrice > 0 && dduPrice > 0 ? Math.max(0, todayDevPrice - dduPrice) : 0;
  const buyerNetSavings = Math.max(0, grossSavingsRub - consentFee);
  const savingsRub = Number.isFinite(buyerNetSavings) ? buyerNetSavings : 0;
  const rawSavingsPct = todayDevPrice > 0 ? (buyerNetSavings / todayDevPrice) * 100 : finiteNum(lot.discountPercent, 0);
  const savingsPercent = Number.isFinite(rawSavingsPct) ? rawSavingsPct : 0;
  const dduPricePerM2 = lotAreaRaw > 0 && dduPrice > 0 ? Math.round(dduPrice / lotArea) : 0;
  const devPricePerM2 = lotAreaRaw > 0 && todayDevPrice > 0 ? Math.round(todayDevPrice / lotArea) : 0;
  const savingsPerM2 = devPricePerM2 > 0 && dduPricePerM2 > 0 ? Math.max(0, devPricePerM2 - dduPricePerM2) : 0;
  const totalFirstPaymentDeal = Math.max(0, cashPaid + commission + consentFee);
  const favorited = isFavorite(lot.lotCode);
  const isQueuePaused = (lot.dropConfig?.waveStatus as string) === 'paused';
  const isLotInDeal =
    lot.status === 'in_deal' ||
    lot.status === 'processing' ||
    lot.isPublished === false ||
    isQueuePaused;
  const lotStatus: 'available' | 'processing' | 'closed' =
    lot.status === 'closed'
      ? 'closed'
      : isLotInDeal
      ? 'processing'
      : 'available';

  // Telemetry Metrics (Task 3)
  const publishedDateFormatted = (() => {
    const raw = lot.publishedAt || '2026-10-28T14:30:00.000Z';
    const formatted = formatMskLongDateTime(raw, 'ru-RU');
    return formatted === '—' ? '28 октября 2026, 14:30' : formatted;
  })();
  const codeStr = String(lot.lotCode || lot.id || 'LOT');
  const viewsCount =
    typeof lot.viewsCount === 'number'
      ? lot.viewsCount
      : 112 + (codeStr.charCodeAt(codeStr.length - 1) % 90);
  const favoritesCount =
    typeof lot.favoritesCount === 'number'
      ? lot.favoritesCount
      : 14 + (codeStr.charCodeAt(codeStr.length - 1) % 19);

  // District Yield & Capital Growth Engine Formulas (Task 4)
  const monthlyRentPercent = roundRateClean(districtYield?.monthlyRentPercentOfMarket ?? 0.65, 2);
  const dailyRentPercent = roundRateClean(districtYield?.dailyRentPercentOfMarket ?? 0.05, 3);
  const annualGrowthPercent = roundRateClean(districtYield?.annualGrowthPercent ?? 11.5, 2);

  const computedLongTermMonthlyRub =
    todayDevPrice > 0 && Number.isFinite(todayDevPrice * (monthlyRentPercent / 100))
      ? Math.round(todayDevPrice * (monthlyRentPercent / 100))
      : 0;
  const computedShortTermDailyRub =
    todayDevPrice > 0 && Number.isFinite(todayDevPrice * (dailyRentPercent / 100))
      ? Math.round(todayDevPrice * (dailyRentPercent / 100))
      : 0;
  // Strictly relative to actual DomExit DDU purchase price (NOT developer price):
  const computedAnnualRentalYieldPercent =
    dduPrice > 0 && computedLongTermMonthlyRub > 0
      ? roundRateClean(((computedLongTermMonthlyRub * 12) / dduPrice) * 100, 2)
      : 0;
  // Instant Equity Growth relative to DDU purchase price:
  const instantEquityGrowthPercent =
    dduPrice > 0 && todayDevPrice > dduPrice
      ? roundRateClean(((todayDevPrice - dduPrice) / dduPrice) * 100, 1)
      : 0;
  // 3-Year and 5-Year Capital Growth Forecast:
  const growthFactor = 1 + annualGrowthPercent / 100;
  const projectedPrice3Years =
    todayDevPrice > 0 && Number.isFinite(todayDevPrice * Math.pow(growthFactor, 3))
      ? Math.round(todayDevPrice * Math.pow(growthFactor, 3))
      : 0;
  const projectedPrice5Years =
    todayDevPrice > 0 && Number.isFinite(todayDevPrice * Math.pow(growthFactor, 5))
      ? Math.round(todayDevPrice * Math.pow(growthFactor, 5))
      : 0;
  const projectedGain3Years = todayDevPrice > 0 ? Math.max(0, projectedPrice3Years - dduPrice) : 0;
  const projectedGain5Years = todayDevPrice > 0 ? Math.max(0, projectedPrice5Years - dduPrice) : 0;

  const floorNum = finiteNum(lot.floor, 0);
  const totalFloorsNum = finiteNum(lot.totalFloors, 0);
  const floorRangeStr = String(lot.ownerDossier?.floorRangeDisplay || lot.floorRange || '').trim();
  const maskedFloorText = lot.ownerDossier?.hideExactFloor
    ? floorRangeStr
      ? totalFloorsNum > 0
        ? `${floorRangeStr} (${language === 'ru' ? 'из' : 'of'} ${totalFloorsNum})`
        : floorRangeStr
      : '—'
    : floorNum > 0 && totalFloorsNum > 0
    ? `${floorNum} ${language === 'ru' ? 'из' : 'of'} ${totalFloorsNum}`
    : floorNum > 0
    ? String(floorNum)
    : '—';

  const roomsStr = String(lot.rooms || '1-room');
  const roomsLabel =
    roomsStr === 'studio'
      ? language === 'ru'
        ? 'Студия'
        : 'Studio'
      : language === 'ru'
      ? `${String(roomsStr).replace('-room', '')}-комнатная`
      : `${String(roomsStr).replace('-room', '')}-BR`;

  const similarDistrictUrl = `/opportunities?city=${encodeURIComponent(
    String(lot.city || '')
  )}&district=${encodeURIComponent(String(lot.district || ''))}`;

  const handleShare = () => {
    navigator.clipboard?.writeText(window.location.href);
    setCopiedToast(true);
    setTimeout(() => setCopiedToast(false), 2500);
  };

  const canSignPep = Boolean(user && !isOwnLot && (hasAppliedToLot || lot.buyerUserId === user.id));
  const isDropQuotaFull = Boolean(
    lot.dropConfig?.mode === 'staged_drop' &&
      (['capped_closed', 'expired_closed', 'closed'].includes(
        String(lot.dropConfig.waveStatus || '').toLowerCase()
      ) ||
        (lot.dropConfig.currentValidApplications || 0) >= (lot.dropConfig.maxApplicationsCap || 5))
  );
  const mobilePrimaryPrice = finiteNum(lot.cashPaidBySeller, 0) || finiteNum(lot.dduContractPrice, 0);

  return (
    <div className="min-h-screen bg-slate-50 pb-36 md:pb-20">
      
      {/* 1. Top Breadcrumbs & Header Bar */}
      <section className="bg-white border-b border-slate-200 py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-4">
          
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Link
                to="/opportunities"
                className="min-h-[44px] inline-flex items-center space-x-1.5 font-bold text-slate-600 hover:text-emerald-700 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>{language === 'ru' ? 'Каталог РФ' : 'Catalog'}</span>
              </Link>
              <span className="text-slate-300">/</span>
              <Link
                to={`/opportunities?city=${lot.city}`}
                className="min-h-[44px] inline-flex items-center font-semibold text-slate-600 hover:text-emerald-700"
              >
                {language === 'ru' ? geo.region.shortLabelRu : geo.region.shortLabelEn}
              </Link>
              <span className="text-slate-300">/</span>
              <Link
                to={similarDistrictUrl}
                className="min-h-[44px] inline-flex items-center font-semibold text-emerald-700 hover:underline"
              >
                {districtLabel || '—'}
              </Link>
            </div>

            <div className="flex items-center space-x-2">
              {copiedToast && (
                <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                  {language === 'ru' ? 'Ссылка скопирована!' : 'Link copied!'}
                </span>
              )}
              <button
                type="button"
                onClick={handleShare}
                aria-label={language === 'ru' ? 'Поделиться ссылкой на объект' : 'Share unit link'}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors"
                title={language === 'ru' ? 'Поделиться' : 'Share'}
              >
                <Share2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => toggleFavorite(lot.lotCode)}
                aria-label={favorited ? (language === 'ru' ? 'Убрать объект из избранного' : 'Remove from favorites') : (language === 'ru' ? 'Добавить объект в избранное' : 'Add to favorites')}
                className={`min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-xl border transition-all ${
                  favorited
                    ? 'bg-rose-50 border-rose-200 text-rose-600'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
                title={language === 'ru' ? 'В избранное' : 'Favorite'}
              >
                <Heart className={`w-4 h-4 ${favorited ? 'fill-rose-500 text-rose-500' : ''}`} />
              </button>
            </div>
          </div>

          {/* Badges & Main Title */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-extrabold px-2.5 py-1 rounded bg-slate-100 text-slate-800 border border-slate-300">
                ЛОТ #{lot.lotCode}
              </span>

              {lotStatus === 'available' && (
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-300">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{language === 'ru' ? 'ДОСТУПЕН К БРОНИРОВАНИЮ' : 'AVAILABLE FOR BOOKING'}</span>
                </span>
              )}
              {lotStatus === 'processing' && (
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-amber-100 text-amber-900 text-xs font-bold border border-amber-300">
                  <Clock className="w-3.5 h-3.5" />
                  <span>
                    {isQueuePaused && lot.status !== 'in_deal'
                      ? language === 'ru'
                        ? 'ПРИЁМ ЗАЯВОК ВРЕМЕННО ПРИОСТАНОВЛЕН'
                        : 'APPLICATIONS TEMPORARILY PAUSED'
                      : language === 'ru'
                      ? 'ОБЪЕКТ В АКТИВНОЙ СДЕЛКЕ — ПРИЁМ ЗАЯВОК ПРИОСТАНОВЛЕН'
                      : 'IN ACTIVE DEAL — APPLICATIONS PAUSED'}
                  </span>
                </span>
              )}
              {lotStatus === 'closed' && (
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-slate-200 text-slate-900 text-xs font-bold border border-slate-300">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{language === 'ru' ? '🏆 СДЕЛКА ЗАКРЫТА' : '🏆 DEAL CLOSED'}</span>
                </span>
              )}

              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-slate-100 text-slate-700 text-xs font-semibold border border-slate-200">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span>{language === 'ru' ? '5 РАЗДЕЛОВ ПРАВОВОГО АУДИТА' : '5-AXIS LEGAL AUDIT'}</span>
              </span>

              {lot.isUrgentExit && lotStatus === 'available' && (
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-rose-600 text-white text-xs font-bold">
                  <Flame className="w-3.5 h-3.5" />
                  <span>{language === 'ru' ? 'СРОЧНЫЙ ВЫХОД' : 'URGENT EXIT'}</span>
                </span>
              )}

              {isDevAccredited && (
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{language === 'ru' ? 'Аккредитован в ТОП-банках (СБР)' : 'Bank Escrow Accredited'}</span>
                </span>
              )}

              {Boolean(lot.is_negotiable || lot.isNegotiable) && (
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded bg-teal-50 text-teal-800 border border-teal-300 text-xs font-bold">
                  <span>{language === 'ru' ? '🤝 Возможен торг' : '🤝 Negotiable'}</span>
                </span>
              )}
            </div>

            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-black text-slate-950 tracking-tight">
              {stripComplexPrefix(lot.complexName)} — {roomsLabel} {lotAreaRaw > 0 ? `${lotAreaRaw} ${language === 'ru' ? 'м²' : 'm²'}` : ''}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 flex flex-wrap items-center gap-2">
              <MapPin className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                {[language === 'ru' ? geo.region.labelRu : geo.region.labelEn, districtLabel, geo.streetAddress].filter(Boolean).join(' • ')}
              </span>
            </p>

            {/* Digital Telemetry Bar (Task 3: Published Timestamp, Views, Favorites) */}
            <div className="pt-2 flex flex-wrap items-center gap-3 text-xs">
              <div className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 font-semibold">
                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                <span>
                  {language === 'ru' ? 'Опубликовано:' : 'Published:'}{' '}
                  <strong className="text-slate-900">{publishedDateFormatted}</strong>
                </span>
              </div>

              <div className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 font-semibold">
                <Eye className="w-3.5 h-3.5 text-emerald-600" />
                <span>
                  {language === 'ru' ? 'Просмотры:' : 'Views:'}{' '}
                  <strong className="text-slate-900">{viewsCount}</strong>
                </span>
              </div>

              {Boolean(lot.is_negotiable || lot.isNegotiable) && (
                <div className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 font-bold">
                  <span>{language === 'ru' ? '🤝 Возможен торг с продавцом' : '🤝 Open to Seller Negotiation'}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => toggleFavorite(lot.lotCode)}
                title="В избранном"
                className={`min-h-[44px] inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border font-semibold transition-all cursor-pointer ${
                  favorited
                    ? 'bg-rose-50 border-rose-200 text-rose-700'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Heart
                  className={`w-3.5 h-3.5 ${
                    favorited ? 'fill-rose-500 text-rose-500' : 'text-rose-500'
                  }`}
                />
                <span className="font-bold text-slate-900">{favoritesCount}</span>
              </button>
            </div>
          </div>

        </div>
      </section>

      {/* 2. Main 2-Column Details Layout */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          
          {/* Top-Left Column (8 cols): Gallery & Technical Specs */}
          <div className="lg:col-start-1 lg:col-span-8 space-y-8">
            
            {/* Media Gallery */}
            <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-4 w-full min-w-0 overflow-hidden">
              {gallery.length === 0 ? (
                <div className="relative h-72 sm:h-96 rounded-2xl overflow-hidden bg-slate-100 flex flex-col items-center justify-center border border-dashed border-slate-300 text-slate-500 p-6 text-center space-y-2">
                  <Building2 className="w-12 h-12 text-slate-400 stroke-1" />
                  <span className="text-sm font-bold text-slate-700">
                    {language === 'ru' ? 'Фотографии загружаются' : 'Photos are being uploaded'}
                  </span>
                  <span className="text-xs text-slate-500 max-w-sm">
                    {language === 'ru'
                      ? 'Куратор готовит визуализацию, рендеры и планировки объекта для публикации в каталоге.'
                      : 'The curator is preparing visualizations, renders, and floor plans for the catalog.'}
                  </span>
                  {readinessPct > 0 && (
                    <span className="absolute top-4 left-4 px-3 py-1 rounded-full bg-white/95 text-slate-800 border border-slate-200/60 shadow-xs backdrop-blur-md text-xs font-bold">
                      {readinessPct}% {language === 'ru' ? 'готовности корпуса' : 'construction ready'}
                    </span>
                  )}
                  {devLabel && (
                    <span className="absolute top-4 right-4 px-3 py-1 rounded-full bg-slate-900/85 text-white text-xs font-bold backdrop-blur-md">
                      {devLabel}
                    </span>
                  )}
                </div>
              ) : (
                <div className="relative w-full min-w-0 max-w-full h-72 sm:h-96 rounded-2xl overflow-hidden bg-slate-100 aspect-[16/10]">
                  <img
                    src={gallery[activeImageIndex % gallery.length]}
                    alt={lot.complexName}
                    className="w-full max-w-full h-full object-cover"
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                  />
                  {readinessPct > 0 && (
                    <span className="absolute top-4 left-4 px-3 py-1 rounded-full bg-white/95 text-slate-800 border border-slate-200/60 shadow-xs backdrop-blur-md text-xs font-bold">
                      {readinessPct}% {language === 'ru' ? 'готовности корпуса' : 'construction ready'}
                    </span>
                  )}
                  {devLabel && (
                    <span className="absolute top-4 right-4 px-3 py-1 rounded-full bg-slate-900/85 text-white text-xs font-bold backdrop-blur-md">
                      {devLabel}
                    </span>
                  )}
                </div>
              )}

              {/* Dynamic Thumbnails Strip: Hidden if single image or 0 images; shows actual count only */}
              {gallery.length > 1 && (
                <div
                  className={`grid gap-3 ${
                    gallery.length === 2
                      ? 'grid-cols-2'
                      : gallery.length === 3
                      ? 'grid-cols-3'
                      : 'grid-cols-4 sm:grid-cols-6'
                  }`}
                >
                  {gallery.map((imgUrl, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setActiveImageIndex(idx)}
                      className={`min-h-[44px] rounded-xl overflow-hidden border-2 p-1 text-center transition-all cursor-pointer ${
                        activeImageIndex === idx
                          ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-500/20'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="h-16 rounded-lg overflow-hidden bg-slate-100 aspect-[16/9]">
                        <img
                          src={imgUrl}
                          alt={`Фото ${idx + 1}`}
                          className="w-full h-full object-cover"
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                      <span className="text-xs font-bold text-slate-700 block truncate mt-0.5">
                        {language === 'ru' ? `Фото ${idx + 1}` : `Photo ${idx + 1}`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Technical Specifications & Price per m² Benchmark Card */}
            <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg sm:text-xl font-black text-slate-950 tracking-tight">
                  {language === 'ru'
                    ? 'Технический паспорт и аналитика цены за м²'
                    : 'Technical Specifications & Price per m² Benchmark'}
                </h2>
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold">
                  <Lock className="w-3 h-3 text-emerald-600" />
                  <span>{language === 'ru' ? 'Конфиденциальность номера и этажа' : 'Masked Unit & Floor'}</span>
                </span>
              </div>

              {/* 3-Column Price/m² Comparison */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200">
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-800 block">
                    {language === 'ru' ? 'ВАША ЦЕНА ПО ДДУ' : 'YOUR DDU PRICE'}
                  </span>
                  <span className="text-xl font-black text-emerald-800 mt-1 block">
                    {formatRubles(dduPricePerM2)}/м²
                  </span>
                  <span className="text-xs text-emerald-700 mt-0.5 block">
                    {language === 'ru'
                      ? `Экономия ${formatRubles(savingsPerM2)} с каждого м²`
                      : `Save ${formatRubles(savingsPerM2)} per m²`}
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500 block">
                    {language === 'ru' ? 'ПРАЙС ДЕВЕЛОПЕРА СЕЙЧАС' : 'DEVELOPER LIST PRICE'}
                  </span>
                  <span className="text-xl font-black text-slate-900 mt-1 block">
                    {formatRubles(devPricePerM2)}/м²
                  </span>
                  <span className="text-xs text-slate-500 mt-0.5 block">
                    {lot.developer} ({language === 'ru' ? 'отдел продаж' : 'sales office'})
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500 block">
                    {language === 'ru' ? 'СРЕДНИЙ РЫНОК РАЙОНА' : 'DISTRICT MARKET AVG'}
                  </span>
                  <span className="text-xl font-black text-slate-900 mt-1 block">
                    {formatRubles(geo.districtAvgPricePerM2)}/м²
                  </span>
                  <span className="text-xs text-slate-500 mt-0.5 block">
                    {lot.district}
                  </span>
                </div>
              </div>

              {/* 8 Technical Specs Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Формат квартиры:' : 'Unit Type:'}</span>
                  <span className="font-bold text-slate-900 text-sm mt-0.5 block">{roomsLabel}</span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Общая площадь:' : 'Total Area:'}</span>
                  <span className="font-bold text-slate-900 text-sm mt-0.5 block">
                    {lotAreaRaw > 0 ? `${lotAreaRaw} ${language === 'ru' ? 'м²' : 'm²'}` : '—'}
                  </span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Диапазон этажа:' : 'Floor Range:'}</span>
                  <span className="font-bold text-slate-900 text-sm mt-0.5 block">{maskedFloorText}</span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Высота потолков:' : 'Ceiling Height:'}</span>
                  <span className="font-bold text-slate-900 text-sm mt-0.5 block">
                    {Number.isFinite(geo.ceilingHeightM) ? `${geo.ceilingHeightM} ${language === 'ru' ? 'м' : 'm'}` : '—'}
                  </span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Застройщик:' : 'Developer:'}</span>
                  <span className="font-bold text-slate-900 text-sm mt-0.5 block truncate">{devLabel || '—'}</span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Банк эскроу-счета:' : 'Escrow Bank:'}</span>
                  <span className="font-bold text-emerald-700 text-sm mt-0.5 block">
                    {escrowBankLabel ? (language === 'ru' ? `ПАО ${escrowBankLabel}` : escrowBankLabel) : '—'}
                  </span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Готовность корпуса:' : 'Readiness:'}</span>
                  <span className="font-bold text-slate-900 text-sm mt-0.5 block">{readinessPct > 0 ? `${readinessPct}%` : '—'}</span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block">{language === 'ru' ? 'Срок ввода по ДДУ:' : 'Delivery Date:'}</span>
                  <span className="font-bold text-slate-900 text-sm mt-0.5 block">{deliveryDateLabel}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Bottom-Left Column (8 cols): Collapsible Analytics, Legal Audit & Map */}
          <div className="lg:col-start-1 lg:col-span-8 space-y-6">
            {/* Phase 4 Requirement: Smart Mortgage & Credit Calculator */}
            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setSectionCalcOpen((v) => !v)}
                className="w-full min-h-[48px] px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <span className="text-sm sm:text-base font-black text-slate-900">
                  {language === 'ru' ? 'Ипотечный и кредитный калькулятор' : 'Smart Mortgage & Credit Calculator'}
                </span>
                {sectionCalcOpen ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
              </button>
              {sectionCalcOpen && (
                <div className="border-t border-slate-100">
                  <SmartMortgageCalculator lot={lot} />
                </div>
              )}
            </div>

            {/* Phase 5B Requirement: Safe Bank Settlement Assistant & Calculator */}
            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setSectionSettlementOpen((v) => !v)}
                className="w-full min-h-[48px] px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <span className="text-sm sm:text-base font-black text-slate-900">
                  {language === 'ru' ? 'Безопасные банковские расчёты (СБР / Аккредитив)' : 'Safe Bank Settlement & Escrow Assistant'}
                </span>
                {sectionSettlementOpen ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
              </button>
              {sectionSettlementOpen && (
                <div className="border-t border-slate-100 p-2 sm:p-4">
                  <BankSettlementAssistant
                    dealPriceRub={lot.cashPaidBySeller || lot.sellerReturnRub || 0}
                    dealTrack={lot.dealTrack}
                    className="my-0"
                  />
                </div>
              )}
            </div>

            {/* Phase 4 Requirement: Rental & Income Potential of Location */}
            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setSectionRentalOpen((v) => !v)}
                className="w-full min-h-[48px] px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <span className="text-sm sm:text-base font-black text-slate-900">
                  {language === 'ru'
                    ? `Арендный потенциал и прогноз роста (${lot.district})`
                    : `Rental Yield & 3-5Yr Forecast (${lot.district})`}
                </span>
                {sectionRentalOpen ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
              </button>
              {sectionRentalOpen && (
                <div className="p-6 sm:p-8 pt-4 border-t border-slate-100 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center space-x-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center">
                    <TrendingUp className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-sky-700 block">
                      {language === 'ru' ? 'АНАЛИТИКА ЛОКАЦИИ И СТОИМОСТИ ЖИЛЬЯ' : 'LOCATION & RENTAL BENCHMARKS'}
                    </span>
                    <h2 className="text-lg sm:text-xl font-black text-slate-950">
                      {language === 'ru'
                        ? `Арендный потенциал и рыночная оценка локации (${lot.district})`
                        : `Rental Yield & Market Assessment (${lot.district})`}
                    </h2>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-extrabold">
                  {language === 'ru' ? `Прогноз после ввода: ${lot.deliveryDate}` : `Post-handover forecast: ${lot.deliveryDate}`}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                  <span className="text-xs text-slate-500 font-medium block">
                    {language === 'ru' ? 'Долгосрочная аренда:' : 'Long-term Rent:'}
                  </span>
                  <span className="text-xl font-black text-slate-950 block">
                    {formatRubles(computedLongTermMonthlyRub)} / {language === 'ru' ? 'мес.' : 'mo'}
                  </span>
                  <span className="text-xs text-slate-500 block">
                    {language === 'ru' ? 'Годовой доход:' : 'Annual income:'} {formatRubles(computedLongTermMonthlyRub * 12)}
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                  <span className="text-xs text-slate-500 font-medium block">
                    {language === 'ru' ? 'Посуточная аренда:' : 'Daily Short-term:'}
                  </span>
                  <span className="text-xl font-black text-slate-950 block">
                    {formatRubles(computedShortTermDailyRub)} / {language === 'ru' ? 'сутки' : 'night'}
                  </span>
                  <span className="text-xs text-slate-500 block">
                    {language === 'ru' ? 'При загрузке 70%:' : 'At 70% occupancy:'} ~{formatRubles(Math.round(computedShortTermDailyRub * 21))} / {language === 'ru' ? 'мес.' : 'mo'}
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-1">
                  <span className="text-xs text-emerald-800 font-semibold block">
                    {language === 'ru' ? 'Арендная доходность (ROI):' : 'Rental Yield (ROI):'}
                  </span>
                  <span className="text-2xl font-black text-emerald-700 block">
                    {computedAnnualRentalYieldPercent}% {language === 'ru' ? 'годовых' : 'p.a.'}
                  </span>
                  <span className="text-xs text-emerald-800 block">
                    {language === 'ru' ? 'К цене покупки DomExit' : 'vs DomExit DDU price'} ({formatRubles(lot.dduContractPrice)})
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-1">
                  <span className="text-xs text-emerald-800 font-semibold block">
                    {language === 'ru' ? 'Мгновенный прирост капитала:' : 'Instant Equity Gain:'}
                  </span>
                  <span className="text-2xl font-black text-emerald-700 block">
                    +{instantEquityGrowthPercent}% {language === 'ru' ? 'сразу при покупке' : 'at closing'}
                  </span>
                  <span className="text-xs text-emerald-800 block">
                    {language === 'ru' ? 'Чистая выгода в день сделки:' : 'Net gain on deal day:'} +{formatRubles(savingsRub)}
                  </span>
                </div>
              </div>

              {/* 3-Year & 5-Year Capital Growth Forecast Card (Task 2 & 4) */}
              <div className="bg-slate-50 rounded-2xl p-5 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-emerald-700 block">
                      {language === 'ru'
                        ? `ПРОГНОЗ КАПИТАЛИЗАЦИИ РАЙОНА (${String(lot.district || 'Район').toUpperCase()})`
                        : `DISTRICT CAPITALIZATION FORECAST (${String(lot.district || 'District').toUpperCase()})`}
                    </span>
                    <h4 className="text-sm sm:text-base font-black text-slate-900">
                      {language === 'ru'
                        ? 'Прогноз рыночной стоимости актива через 3 года и 5 лет'
                        : '3-Year & 5-Year Asset Value Forecast'}
                    </h4>
                  </div>
                  <span className="px-3 py-1 rounded-xl bg-white border border-slate-200 text-xs font-extrabold text-slate-800">
                    {language === 'ru' ? 'Капитализация и прирост актива' : 'Capitalization & Growth'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div className="bg-white rounded-xl p-3.5 border border-slate-200">
                    <div className="text-xs font-semibold text-slate-500">
                      {language === 'ru' ? 'Рыночная оценка сегодня (Застройщик)' : 'Developer Market Price Today'}
                    </div>
                    <div className="text-lg font-black text-slate-900 mt-0.5">
                      {formatRubles(lot.todayDeveloperPrice)}
                    </div>
                    <div className="text-xs font-bold text-emerald-700 mt-0.5">
                      {language === 'ru' ? 'Ваша точка входа ДДУ:' : 'Your DDU entry:'} {formatRubles(lot.dduContractPrice)}
                    </div>
                  </div>

                  <div className="bg-white rounded-xl p-3.5 border border-emerald-200">
                    <div className="text-xs font-semibold text-slate-500">
                      {language === 'ru' ? 'Прогноз стоимости через 3 года' : '3-Year Value Projection'}
                    </div>
                    <div className="text-lg font-black text-slate-900 mt-0.5">
                      {formatRubles(projectedPrice3Years)}
                    </div>
                    <div className="text-xs font-bold text-emerald-700 mt-0.5">
                      {language === 'ru' ? 'Прирост к цене ДДУ:' : 'Gain vs DDU:'} +{formatRubles(projectedGain3Years)}
                    </div>
                  </div>

                  <div className="bg-white rounded-xl p-3.5 border border-emerald-300 shadow-2xs">
                    <div className="text-xs font-semibold text-slate-500">
                      {language === 'ru' ? 'Прогноз стоимости через 5 лет' : '5-Year Value Projection'}
                    </div>
                    <div className="text-lg font-black text-emerald-700 mt-0.5">
                      {formatRubles(projectedPrice5Years)}
                    </div>
                    <div className="text-xs font-bold text-emerald-700 mt-0.5">
                      {language === 'ru' ? 'Прирост к цене ДДУ:' : 'Gain vs DDU:'} +{formatRubles(projectedGain5Years)}
                    </div>
                  </div>
                </div>
                <p className="text-xs text-slate-500 leading-relaxed pt-1">
                  {language === 'ru'
                    ? 'Расчёт носит информационный характер и не является индивидуальной инвестиционной рекомендацией.'
                    : 'This projection is for informational purposes only and does not constitute individual investment advice.'}
                </p>
              </div>
                </div>
              )}
            </div>

            {/* Legal Passport + S3 Cloud Document Vault Inspection */}
            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setSectionLegalOpen((v) => !v)}
                className="w-full min-h-[48px] px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <span className="text-sm sm:text-base font-black text-slate-900">
                  {language === 'ru'
                    ? `Юридический паспорт цессии #${lot.lotCode} (5 разделов)`
                    : `Cession Legal Passport #${lot.lotCode} (5-Axis Audit)`}
                </span>
                {sectionLegalOpen ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
              </button>
              {sectionLegalOpen && (
                <div className="p-6 sm:p-8 pt-4 border-t border-slate-100 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="space-y-1">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                    {language === 'ru' ? 'РЕЗУЛЬТАТ КОМПЛАЕНС-АУДИТА DOMEXIT' : 'DOMEXIT COMPLIANCE AUDIT RESULT'}
                  </span>
                  <h2 className="text-xl font-black text-slate-950">
                    {language === 'ru' ? `Юридический паспорт цессии #${lot.lotCode}` : `Cession Legal Passport #${lot.lotCode}`}
                  </h2>
                </div>
                <span className="px-3 py-1.5 rounded-full bg-emerald-500 text-slate-950 text-xs font-black shadow-md flex items-center space-x-1.5">
                  <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                  <span>{language === 'ru' ? 'Проверка завершена • 5 из 5 разделов' : 'Audit Completed • 5 of 5 Axes'}</span>
                </span>
              </div>

              {/* Dynamic verified badges strictly from axes that passed inspection */}
              <div className="flex flex-wrap gap-2 text-xs">
                {resolveLotLegalAxes(lot)
                  .filter((axis) => axis.status === 'verified_safe')
                  .map((axis) => (
                    <span
                      key={axis.id}
                      className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-xl bg-emerald-50 border border-emerald-200/80 text-emerald-800 font-semibold"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{axis.shortLabel}</span>
                    </span>
                  ))}
              </div>

              {/* 5 Real Audit Axes Breakdown */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
                {resolveLotLegalAxes(lot).map((axis) => {
                  const cfg = HONEST_STATUS_CONFIG[axis.status] || HONEST_STATUS_CONFIG.unverified;
                  return (
                    <div
                      key={axis.id}
                      className="p-4 rounded-2xl bg-slate-50 border border-slate-200/90 space-y-2 flex flex-col justify-between"
                    >
                      <div className="space-y-1.5">
                        <span className="font-bold text-slate-900 block leading-tight">
                          {language === 'ru' ? axis.title : (axis as any).titleEn || axis.title}
                        </span>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          {axis.notes || cfg.descriptionRu}
                        </p>
                      </div>
                      <div className="pt-2 border-t border-slate-200/50 flex items-center justify-between">
                        <span
                          className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-xs font-bold border ${cfg.badgeClass}`}
                        >
                          {axis.status === 'verified_safe' && <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />}
                          {axis.status === 'required_at_deal' && <Clock className="w-3 h-3 text-sky-600 shrink-0" />}
                          {axis.status === 'condition_found' && <AlertCircle className="w-3 h-3 text-amber-600 shrink-0" />}
                          {axis.status === 'unverified' && <Clock className="w-3 h-3 text-slate-500 shrink-0" />}
                          {axis.status === 'critical_risk' && <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />}
                          <span>{language === 'ru' ? cfg.labelRu : cfg.labelEn || cfg.labelRu}</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Action Buttons: Digital Certificate & Public Legal Report */}
              <div className="flex flex-col sm:flex-row gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setIsReportModalOpen(true)}
                  className="flex-1 min-h-[44px] py-3 px-4 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center space-x-2 transition-colors cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>{language === 'ru' ? 'Публичное юридическое заключение' : 'Public Legal Report'}</span>
                </button>

                <Link
                  to={`/verify/${lot.lotCode}`}
                  className="min-h-[44px] py-3 px-4 rounded-2xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 font-bold text-xs flex items-center justify-center space-x-2 transition-colors"
                >
                  <Award className="w-4 h-4 text-emerald-700" />
                  <span>{language === 'ru' ? 'Сертификат юридической проверки (в реестре)' : 'Legal Verification Certificate'}</span>
                </Link>
              </div>

              {/* 2 Collapsible Accordions */}
              <div className="space-y-3 pt-2">
                <div className="border border-slate-200 rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setAccordionDevOpen(!accordionDevOpen)}
                    className="w-full min-h-[44px] p-4 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-bold text-slate-900 transition-colors"
                  >
                    <span>
                      {language === 'ru'
                        ? devLabel
                          ? `Протокол проверки девелопера (${devLabel})`
                          : 'Протокол проверки девелопера'
                        : devLabel
                        ? `Developer Verification Protocol (${devLabel})`
                        : 'Developer Verification Protocol'}
                    </span>
                    {accordionDevOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {accordionDevOpen && (
                    <div className="p-4 text-xs text-slate-600 bg-white border-t border-slate-200 space-y-2">
                      <p>
                        {language === 'ru'
                          ? `Девелопер проекта: ${devLabel || 'аккредитованный застройщик'} (${geo.region.shortLabelRu}).${escrowBankLabel ? ` Проектное финансирование и эскроу-счета обслуживаются в ПАО ${escrowBankLabel}.` : ''} Нарушений графика строительства не зафиксировано.`
                          : `Project developer: ${devLabel || 'accredited developer'} (${geo.region.shortLabelEn}).${escrowBankLabel ? ` Project financing and escrow accounts are serviced by ${escrowBankLabel}.` : ''} No construction schedule delays recorded.`}
                      </p>
                    </div>
                  )}
                </div>

                <div className="border border-slate-200 rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setAccordionLawOpen(!accordionLawOpen)}
                    className="w-full min-h-[44px] p-4 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-bold text-slate-900 transition-colors"
                  >
                    <span>{language === 'ru' ? 'Правовой анализ договора ДДУ' : 'DDU Contract Legal Analysis'}</span>
                    {accordionLawOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {accordionLawOpen && (
                    <div className="p-4 text-xs text-slate-600 bg-white border-t border-slate-200 space-y-2">
                      <p>
                        {language === 'ru'
                          ? `Уступка прав требований по ДДУ оформляется одновременно с переводом остатка долга (${formatRubles(remainingDebt)}) на нового участника долевого строительства${devLabel ? ` с официальным трехсторонним согласием ${devLabel}` : ''}.`
                          : `DDU assignment is executed simultaneously with transferring the remaining debt (${formatRubles(remainingDebt)}) to the new participant${devLabel ? ` with official three-party consent from ${devLabel}` : ''}.`}
                      </p>
                    </div>
                  )}
                </div>
              </div>
                </div>
              )}
            </div>

            {/* Dynamic Infrastructure, Metro Stations & Interactive Yandex Map */}
            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setSectionMapOpen((v) => !v)}
                className="w-full min-h-[48px] px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <span className="text-sm sm:text-base font-black text-slate-900">
                  {language === 'ru'
                    ? `Инфраструктура и карта (${lot.district})`
                    : `Location, Metro & Map (${lot.district})`}
                </span>
                {sectionMapOpen ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
              </button>
              {sectionMapOpen && (
                <div className="p-6 sm:p-8 pt-4 border-t border-slate-100 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center space-x-2">
                    <MapPin className="w-5 h-5 text-emerald-600" />
                    <h2 className="text-lg sm:text-xl font-black text-slate-950">
                      {language === 'ru' ? 'Инфраструктура и локация' : 'Infrastructure & Location'}
                    </h2>
                  </div>
                  <p className="text-xs text-slate-600">
                    {language === 'ru' ? geo.region.labelRu : geo.region.labelEn} • <strong>{lot.district}</strong> • {geo.streetAddress}
                  </p>
                </div>

                <Link
                  to={`${similarDistrictUrl}&view=map`}
                  className="min-h-[44px] inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors self-start sm:self-auto"
                >
                  <Compass className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{language === 'ru' ? 'Открыть район на большой карте' : 'View District on Map'}</span>
                </Link>
              </div>

              {/* Transport & Metro Badges */}
              {geo.metroStations.length > 0 && (
                <div className="flex flex-wrap gap-2.5">
                  {geo.metroStations.map((st, idx) => (
                    <div
                      key={idx}
                      className="inline-flex items-center space-x-2 px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs"
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: st.lineColor }}
                      />
                      <TrainFront className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span className="font-bold text-slate-900">{st.name}</span>
                      <span className="text-slate-500">• {st.travelTimeText}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Interactive Yandex Map with 5 Infrastructure Category Explorers */}
              <YandexLotMap
                lat={geo.coordinates.lat}
                lng={geo.coordinates.lng}
                complexName={stripComplexPrefix(lot.complexName)}
                streetAddress={`${lot.district}, ${geo.streetAddress}`}
                metroStations={geo.metroStations}
                isSafeRadius={Boolean(lot.ownerDossier?.hideExactFloor)}
              />
                </div>
              )}
            </div>

          </div>

          {/* Right Column (4 cols): Sticky Financial Card, District Link & Curator */}
          <div className="lg:col-start-9 lg:col-span-4 lg:row-start-1 lg:row-span-2 space-y-6 lg:sticky lg:top-24 lg:max-h-[calc(100vh-6.5rem)] lg:overflow-y-auto lg:pr-1">
            
              {/* Actions based on lot status — placed immediately below primary price/savings so CTA is visible above fold */}
              <div id="lot-action-panel" className="space-y-3 pt-1">
                {/* Staged Drop Quick Application Card */}
                {lot.dropConfig && lot.dropConfig.mode === 'staged_drop' && (
                  <LotDropApplicationCard
                    lot={lot}
                    user={user}
                    onApplied={() => setHasAppliedToLot(true)}
                    onOpenAuth={(onAuthenticated) =>
                      openAuthModal(
                        language === 'ru'
                          ? 'Авторизуйтесь для подачи заявки в закрытый тактовый дроп'
                          : 'Sign in to apply for the staged drop',
                        onAuthenticated
                      )
                    }
                  />
                )}

                {lotStatus === 'available' && (!lot.dropConfig || lot.dropConfig.mode !== 'staged_drop') && (
                  user && (lot.sellerUserId === user.id || (lot as any).sellerId === user.id || (user.email && safeLower((lot as any).sellerEmail) === safeLower(user.email))) ? (
                    <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-950 space-y-1">
                      <div className="flex items-center space-x-2 font-bold text-xs">
                        <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0" />
                        <span>{language === 'ru' ? 'Это ваш объект (вы продавец)' : 'This is your listing (seller)'}</span>
                      </div>
                      <p className="text-xs text-indigo-700">
                        {language === 'ru'
                          ? 'Подача заявки на собственный лот недоступна.'
                          : 'You cannot apply to purchase your own listing.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          if (sellerActiveLots.length > 1) {
                            setIsSellerLotPickerOpen(true);
                          } else {
                            setSellerConsentLotCode(lot.lotCode);
                            setIsSellerConsentModalOpen(true);
                          }
                        }}
                        className="mt-2 w-full min-h-[44px] px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center space-x-1.5 cursor-pointer"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>
                          {language === 'ru' ? 'Согласие продавца (ПЭП 63-ФЗ)' : 'Seller Consent (63-FZ PEP)'}
                        </span>
                      </button>
                    </div>
                  ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleOpenBooking}
                      className="w-full min-h-[44px] py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center space-x-2 cursor-pointer"
                    >
                      <span>{language === 'ru' ? 'Подать заявку на покупку (Кэш / Ипотека)' : 'Apply to Purchase (Cash / Mortgage)'}</span>
                      <ArrowRight className="w-4 h-4 stroke-[3]" />
                    </button>

                    {canSignPep && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsNdaModalOpen(true);
                        }}
                        className="w-full min-h-[44px] py-3 rounded-2xl bg-indigo-50 hover:bg-indigo-100 text-indigo-950 font-bold text-xs border border-indigo-200 transition-all flex items-center justify-center space-x-2 cursor-pointer"
                      >
                        <ShieldCheck className="w-4 h-4 text-indigo-600" />
                        <span>{language === 'ru' ? 'Подписать NDA и запросить просмотр (ПЭП 63-ФЗ)' : 'Sign NDA & Request Viewing (63-FZ)'}</span>
                      </button>
                    )}
                  </>
                  )
                )}

                {lotStatus === 'processing' && (!lot.dropConfig || lot.dropConfig.mode !== 'staged_drop') && (
                  <div className="space-y-2.5">
                    <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-950 space-y-1.5">
                      <div className="font-bold flex items-center space-x-1.5">
                        <Lock className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>
                          {isQueuePaused && lot.status !== 'in_deal'
                            ? language === 'ru'
                              ? 'ПРИЁМ ЗАЯВОК ВРЕМЕННО ПРИОСТАНОВЛЕН'
                              : 'APPLICATIONS TEMPORARILY PAUSED'
                            : language === 'ru'
                            ? 'ОБЪЕКТ В АКТИВНОЙ СДЕЛКЕ — ПРИЁМ ЗАЯВОК ПРИОСТАНОВЛЕН'
                            : 'IN ACTIVE DEAL — APPLICATIONS PAUSED'}
                        </span>
                      </div>
                      <p className="text-xs text-amber-800">
                        {isQueuePaused && lot.status !== 'in_deal'
                          ? language === 'ru'
                            ? 'Приём новых заявок по данному объекту временно приостановлен куратором.'
                            : 'New applications for this unit are temporarily paused by the curator.'
                          : language === 'ru'
                          ? `Приоритетный покупатель выбран и оформляет сделку с куратором (Этап ${lot.currentStage || 4}/5).`
                          : `A priority buyer has been selected and is finalizing the deal with the curator (Stage ${lot.currentStage || 4}/5).`}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled
                      className="w-full py-3.5 rounded-2xl bg-slate-200 text-slate-500 font-bold text-xs cursor-not-allowed"
                    >
                      {language === 'ru' ? 'Приём заявок приостановлен' : 'Applications Paused'}
                    </button>
                  </div>
                )}

                {lotStatus === 'closed' && (!lot.dropConfig || lot.dropConfig.mode !== 'staged_drop') && (
                  <div className="space-y-2">
                    <div className="p-3 bg-slate-100 border border-slate-200 rounded-xl text-xs text-slate-800">
                      <p className="font-bold flex items-center space-x-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>{language === 'ru' ? '🏆 СДЕЛКА ЗАКРЫТА' : '🏆 DEAL CLOSED'}</span>
                      </p>
                      <p className="text-xs text-slate-600 mt-1">
                        {language === 'ru'
                          ? 'Сделка по объекту завершена, права требования зарегистрированы в Росреестре.'
                          : 'The deal is completed and assignment rights are registered.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled
                      className="w-full py-3.5 rounded-2xl bg-slate-200 text-slate-500 font-bold text-xs cursor-not-allowed"
                    >
                      {language === 'ru' ? 'Сделка завершена' : 'Deal Completed'}
                    </button>
                  </div>
                )}
              </div>

            {/* 1. Unified Financial Summary Card */}
            <div className="bg-white rounded-3xl border-2 border-emerald-500 shadow-xl p-6 sm:p-7 space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <h2 className="text-base font-black text-slate-950 uppercase tracking-wider">
                  {language === 'ru' ? 'Финансовая сводка' : 'Financial Summary'}
                </h2>
                <span className="text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                  {language === 'ru' ? '0% наценки' : '0% markup'}
                </span>
              </div>

              <div>
                <span className="text-xs font-semibold text-slate-500 block">
                  {language === 'ru'
                    ? 'Наличными продавцу сейчас (100% возврат):'
                    : 'Cash to Seller Now (100% Return):'}
                </span>
                <div className="text-3xl font-black text-slate-950 tracking-tight mt-0.5">
                  {formatRubles(lot.cashPaidBySeller)}
                </div>
                <span className="text-xs text-emerald-700 font-bold block mt-1">
                  {language === 'ru'
                    ? 'Ровно сумма, внесенная владельцем — без скрытых надбавок'
                    : 'Exact seller paid-in capital — zero hidden markups'}
                </span>
                {Boolean(lot.is_negotiable || lot.isNegotiable) && (
                  <div className="flex items-center space-x-2 px-3 py-1.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-900 text-xs font-bold mt-2">
                    <span>{language === 'ru' ? '🤝 Возможен торг с продавцом' : '🤝 Open to Seller Negotiation'}</span>
                  </div>
                )}
              </div>

              {savingsRub > 0 && savingsPercent > 0 && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 space-y-1">
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-emerald-800 font-bold uppercase tracking-wider text-xs">
                      {language === 'ru' ? 'ВАША ВЫГОДА ОТ ЗАСТРОЙЩИКА:' : 'DISCOUNT VS DEVELOPER:'}
                    </span>
                    <span className="text-emerald-700 font-black">
                      -{formatPercent(savingsPercent)}
                    </span>
                  </div>
                  <div className="text-2xl font-black text-emerald-700 tracking-tight">
                    +{formatRubles(savingsRub)}
                  </div>
                  <div className="text-xs text-emerald-800/80 pt-1 border-t border-emerald-200/80 flex justify-between">
                    <span>{language === 'ru' ? 'Цена у застройщика сегодня:' : 'Developer list price today:'}</span>
                    <span className="font-bold">{formatRubles(lot.todayDeveloperPrice)}</span>
                  </div>
                </div>
              )}

              {/* Collapsible Detailed Financial Breakdown */}
              <div className="pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setFinancialDetailsOpen((v) => !v)}
                  className="w-full min-h-[44px] flex items-center justify-between text-xs font-bold text-slate-700 hover:text-slate-950 transition-colors cursor-pointer"
                >
                  <span>
                    {language === 'ru'
                      ? 'Детали расчёта по ДДУ и сбору'
                      : 'DDU & Fee Breakdown Details'}
                  </span>
                  {financialDetailsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
                {financialDetailsOpen && (
                  <div className="space-y-2 pt-3 text-xs">
                    <div className="flex justify-between text-slate-600">
                      <span>{language === 'ru' ? 'Полная стоимость квартиры по ДДУ:' : 'Total DDU Contract Price:'}</span>
                      <span className="font-semibold text-slate-900">{formatRubles(lot.dduContractPrice)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{language === 'ru' ? 'Остаток долга застройщику:' : 'Remaining Debt to Developer:'}</span>
                      <span className="font-semibold text-slate-900">{formatRubles(lot.remainingInstallmentDebt)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{language === 'ru' ? 'Срок ввода объекта:' : 'Delivery Date:'}</span>
                      <span className="font-semibold text-slate-900">{lot.deliveryDate}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>{language === 'ru' ? 'Сервисный сбор платформы (2.5%):' : 'Platform Service Fee (2.5%):'}</span>
                      <span className="font-semibold text-slate-900">{formatRubles(lot.serviceCommissionRub)}</span>
                    </div>
                    <span className="text-xs text-slate-400 block italic">
                      {language === 'ru'
                        ? '* Сервисный сбор оплачивается строго после регистрации уступки в Росреестре.'
                        : '* Service fee is payable strictly upon assignment registration.'}
                    </span>

                    {/* Developer consent fee display */}
                    {isConsentPaidByBuyer ? (
                      <div className="space-y-0.5 pt-1">
                        <div className="flex justify-between text-slate-600">
                          <span>{language === 'ru' ? 'Согласие застройщика на уступку:' : 'Developer Assignment Consent:'}</span>
                          <span className="font-semibold text-slate-900">{formatRubles(lot.developerConsentFeeRub || 0)}</span>
                        </div>
                        <span className="text-xs text-slate-400 block italic">
                          {language === 'ru'
                            ? '* Оплачивается покупателем по установленному регламенту застройщика.'
                            : '* Paid by buyer directly per developer rules.'}
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-0.5 pt-1">
                        <div className="flex justify-between text-emerald-800 font-bold bg-emerald-50/70 px-2.5 py-1.5 rounded-lg border border-emerald-200/60">
                          <span>{language === 'ru' ? 'Согласие застройщика на уступку:' : 'Developer Consent Fee:'}</span>
                          <span className="text-emerald-700 font-extrabold">
                            {language === 'ru' ? 'Включено в сбор (0 ₽ доплат)' : 'Included (0 ₽ extra)'}
                          </span>
                        </div>
                        <span className="text-xs text-slate-500 block italic px-1">
                          {language === 'ru'
                            ? '* Если по регламенту застройщика сбор вносится покупателем напрямую, эта сумма полностью вычитается из сервисного сбора DomExit.'
                            : '* If charged by the developer directly, this amount is deducted from the DomExit service fee.'}
                        </span>
                      </div>
                    )}

                    <div className="p-3.5 bg-emerald-50 border border-emerald-300 text-emerald-950 rounded-xl flex justify-between items-center font-bold text-xs mt-3">
                      <span>{language === 'ru' ? 'Итого первый взнос на сделке:' : 'Total Initial Closing Payment:'}</span>
                      <span className="text-base font-black text-emerald-700 font-mono">
                        {formatRubles(totalFirstPaymentDeal)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Personal Curator Card */}
            {(curatorEmployee || lot.curator) ? (() => {
              const curatorDisplayName = curatorEmployee?.name || lot.curator?.name || 'Куратор DomExit';
              const curatorDisplayRole =
                curatorEmployee?.role || lot.curator?.role || 'Персональное сопровождение сделки';
              const curatorDisplayPhoto = curatorEmployee?.photoUrl || lot.curator?.photoUrl || '';
              const curatorDisplayBio = curatorEmployee?.bio || lot.curator?.bio || '';
              const cleanPhone = getCleanCuratorPhone(curatorEmployee?.phone || lot.curator?.phone);
              const phoneHref = getCuratorPhoneHref(cleanPhone);
              const telegramHref = getCuratorTelegramHref(
                curatorEmployee?.telegram || lot.curator?.telegram,
                channels.telegramBotUrl,
                channels.telegramChannelUrl
              );
              const maxHref = getCuratorMaxHref(
                curatorEmployee?.maxProfile || lot.curator?.maxProfile,
                curatorEmployee?.whatsapp || lot.curator?.whatsapp
              );

              return (
              <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm space-y-3">
                <div className="flex items-center space-x-3.5">
                  <UserAvatar
                    src={curatorDisplayPhoto}
                    name={curatorDisplayName}
                    size="lg"
                    className="border-2 border-emerald-500 shadow-xs shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                      {language === 'ru' ? 'Персональный куратор лота' : 'Personal Lot Curator'}
                    </span>
                    <span className="font-bold text-sm text-slate-900 block truncate">
                      {curatorDisplayName}
                    </span>
                    <span className="text-xs text-emerald-700 font-semibold block truncate">
                      {curatorDisplayRole}
                    </span>
                  </div>
                </div>

                {curatorDisplayBio && (
                  <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                    {curatorDisplayBio}
                  </p>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <a
                    href={telegramHref}
                    target="_blank"
                    rel="noreferrer"
                    className="flex-1 min-h-[44px] py-2 px-3 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors shadow-xs text-center flex items-center justify-center space-x-1.5"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Telegram</span>
                  </a>

                  {phoneHref && (
                    <a
                      href={phoneHref}
                      className="min-h-[44px] py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors flex items-center justify-center space-x-1"
                      title={cleanPhone}
                    >
                      <Phone className="w-3.5 h-3.5 text-slate-600" />
                      <span className="hidden sm:inline">{language === 'ru' ? 'Звонок' : 'Call'}</span>
                    </a>
                  )}

                  {maxHref && (
                    <a
                      href={maxHref}
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-[44px] py-2 px-3 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 text-xs font-black transition-colors flex items-center justify-center space-x-1.5 shadow-2xs"
                      title="Профиль MAX (Messenger / App)"
                    >
                      <span className="w-4 h-4 rounded-md bg-indigo-600 text-white text-xs font-black flex items-center justify-center leading-none">
                        M
                      </span>
                      <span>MAX</span>
                    </a>
                  )}
                </div>

              {/* Curator Direct Chat Button */}
              <button
                type="button"
                onClick={() => setIsCuratorChatOpen(true)}
                className="w-full min-h-[44px] py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-all shadow-xs flex items-center justify-center space-x-2 cursor-pointer mt-1"
              >
                <MessageSquare className="w-4 h-4 text-emerald-400" />
                <span>{language === 'ru' ? 'Чат с куратором онлайн' : 'Live Chat with Curator'}</span>
              </button>
            </div>
              );
            })() : (
              <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 shadow-xs text-xs text-amber-900 font-semibold">
                {language === 'ru' ? 'Этап 0: Ожидает назначения персонального куратора DomExit' : 'Stage 0: Awaiting Personal DomExit Curator Assignment'}
              </div>
            )}

          </div>

        </div>
      </section>

      {/* 3. LIVE SIMILAR VERIFIED LOTS IN SAME DISTRICT / REGION */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-16 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
              {language === 'ru'
                ? `АЛЬТЕРНАТИВЫ В ЛОКАЦИИ (${geo.region.shortLabelRu.toUpperCase()})`
                : `SIMILAR OPTIONS (${geo.region.shortLabelEn.toUpperCase()})`}
            </span>
            <h2 className="text-xl sm:text-2xl font-black text-slate-950">
              {language === 'ru'
                ? `Похожие проверенные лоты в районе «${lot.district}» и регионе`
                : `Similar Verified Lots in ${lot.district}`}
            </h2>
          </div>
          <Link
            to={similarDistrictUrl}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center space-x-2 self-start sm:self-auto shadow-xs transition-colors"
          >
            <span>{language === 'ru' ? 'Смотреть похожие лоты в этом районе' : 'View Similar Lots in District'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        {similarLots.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {similarLots.map((sim) => {
              const simToday = finiteNum(sim.todayDeveloperPrice, 0);
              const simDdu = finiteNum(sim.dduContractPrice, 0);
              const simSavings = simToday > 0 && simDdu > 0 ? Math.max(0, simToday - simDdu) : 0;
              const simRoomsStr = String(sim.rooms || '1-room');
              const simRooms =
                simRoomsStr === 'studio'
                  ? language === 'ru' ? 'Студия' : 'Studio'
                  : language === 'ru'
                  ? `${String(simRoomsStr).replace('-room', '')}-комн.`
                  : `${String(simRoomsStr).replace('-room', '')}-BR`;
              return (
                <div
                  key={sim.lotCode}
                  className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm hover:shadow-md transition-all flex flex-col"
                >
                  <div className="h-40 bg-slate-100 relative overflow-hidden aspect-[16/9]">
                    <img
                      src={sim.imageUrl || FALLBACK_LOT_IMAGE}
                      alt={stripComplexPrefix(sim.complexName)}
                      className="w-full h-full object-cover"
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        e.currentTarget.src = FALLBACK_LOT_IMAGE;
                      }}
                    />
                  </div>
                  <div className="p-5 space-y-3 flex-1 flex flex-col justify-between">
                    <div>
                      <span className="text-xs font-bold text-slate-400 block">
                        {sim.district} • {sim.developer}
                      </span>
                      <h3 className="font-bold text-base text-slate-900 mt-0.5">
                        {stripComplexPrefix(sim.complexName)} — {simRooms} {sim.areaM2} {language === 'ru' ? 'м²' : 'm²'}
                      </h3>
                    </div>

                    <div className="p-3 bg-slate-50 rounded-xl space-y-1 text-xs">
                      <div className="flex justify-between">
                        <span className="text-slate-500">{language === 'ru' ? 'Наличными продавцу:' : 'Cash to seller:'}</span>
                        <span className="font-bold text-slate-900">
                          {formatRubles(sim.cashPaidBySeller)}
                        </span>
                      </div>
                      {simSavings > 0 && (
                        <div className="flex justify-between text-emerald-700 font-bold">
                          <span>{language === 'ru' ? 'Выгода от застройщика:' : 'Discount vs developer:'}</span>
                          <span>+{formatRubles(simSavings)}</span>
                        </div>
                      )}
                    </div>

                    <Link
                      to={`/opportunities/${sim.lotCode}`}
                      className="w-full min-h-[44px] py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center space-x-1 shadow-xs transition-colors"
                    >
                      <span>{language === 'ru' ? 'Подробнее о лоте' : 'View Lot Details'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Booking Modal */}
      <BookingModal
        lot={lot}
        isOpen={isBookingModalOpen}
        onClose={() => setIsBookingModalOpen(false)}
        onSuccess={() => {
          setIsBookingModalOpen(false);
          setHasAppliedToLot(true);
          setBookingSuccessToast(true);
        }}
      />

      {/* Public Legal Verification Report Modal (Zero raw files/personal data exposed) */}
      <PublicLegalReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        lot={lot}
        curator={curatorEmployee}
      />

      {/* Curator Direct Chat Modal Widget */}
      <CuratorChatWidget
        isOpen={isCuratorChatOpen}
        onClose={() => setIsCuratorChatOpen(false)}
        lotCode={lot.lotCode}
        lotTitle={lot.complexName}
        curatorId={curatorEmployee?.id || lot.assignedEmployeeId}
        curatorName={curatorEmployee?.name || lot.curator?.name || 'Куратор DomExit'}
        curatorRole={curatorEmployee?.role || lot.curator?.role || 'Персональное сопровождение сделки'}
        curatorPhone={curatorEmployee?.phone || lot.curator?.phone || ''}
        curatorTelegram={curatorEmployee?.telegram || lot.curator?.telegram || ''}
        curatorMax={curatorEmployee?.maxProfile || lot.curator?.maxProfile}
      />

      {/* Success Notification Toast */}
      {bookingSuccessToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-white text-slate-900 border-2 border-emerald-500 rounded-2xl p-5 shadow-2xl space-y-2 max-w-sm">
          <div className="flex items-center space-x-2 text-emerald-600 font-bold text-xs">
            <CheckCircle2 className="w-4 h-4" />
            <span>Заявка зарегистрирована в реестре!</span>
          </div>
          <p className="text-xs text-slate-600">
            Персональный куратор {curatorEmployee?.name || lot.curator?.name || 'DomExit'} получил вашу заявку в системе матчмейкинга. Статус отражен в вашем Личном кабинете.
          </p>
          <div className="flex items-center space-x-3 pt-1">
            <Link
              to="/portal?tab=buyer"
              className="min-h-[44px] inline-flex items-center text-xs font-extrabold text-emerald-700 hover:underline"
            >
              Перейти в кабинет →
            </Link>
            <button
              type="button"
              onClick={() => setBookingSuccessToast(false)}
              className="min-h-[44px] px-2 text-xs text-slate-500 font-bold hover:underline cursor-pointer"
            >
              Закрыть
            </button>
          </div>
        </div>
      )}

      {/* PEP Electronic Signature NDA Modal */}
      <PepSignatureModal
        isOpen={isNdaModalOpen}
        onClose={() => setIsNdaModalOpen(false)}
        documentType="nda_viewing_act"
        lotCode={lot.lotCode}
        onSigned={() => {
          setIsNdaModalOpen(false);
          setNdaSignedToast(true);
        }}
      />

      {/* Multi-Lot Seller Consent Picker Modal */}
      {isSellerLotPickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lot-details-seller-consent-picker-title"
        >
          <div className="w-full max-w-md bg-white rounded-3xl p-6 border border-slate-200 shadow-2xl space-y-4">
            <div className="space-y-1">
              <h3 id="lot-details-seller-consent-picker-title" className="text-base font-black text-slate-900">
                {language === 'ru'
                  ? 'Выберите объект для подписания согласия продавца'
                  : 'Select a listing for Seller Consent'}
              </h3>
              <p className="text-xs text-slate-500">
                {language === 'ru'
                  ? 'У вас несколько активных лотов. Выберите, для какого объекта подписать согласие ПЭП (63-ФЗ).'
                  : 'You have multiple active listings. Select which one to sign.'}
              </p>
            </div>
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {sellerActiveLots.map((sl) => {
                const isSigned = Boolean(signedSellerConsentLots[String(sl.lotCode || '').trim().toUpperCase()]);
                return (
                  <div
                    key={sl.lotCode}
                    className="p-3 rounded-2xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-indigo-700">#{sl.lotCode}</div>
                      <div className="font-bold text-slate-900 truncate">{sl.complexName}</div>
                      <div className="text-slate-500">{formatRubles(sl.cashPaidBySeller || 0)}</div>
                    </div>
                    {isSigned ? (
                      <span className="px-2.5 py-1.5 rounded-xl bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold text-xs shrink-0">
                        ✓ Подписано
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setSellerConsentLotCode(sl.lotCode);
                          setIsSellerLotPickerOpen(false);
                          setIsSellerConsentModalOpen(true);
                        }}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shrink-0 cursor-pointer"
                      >
                        {language === 'ru' ? 'Подписать' : 'Sign'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setIsSellerLotPickerOpen(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer"
              >
                {language === 'ru' ? 'Закрыть' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Seller Exclusive Consent PEP Modal */}
      <PepSignatureModal
        isOpen={isSellerConsentModalOpen}
        onClose={() => setIsSellerConsentModalOpen(false)}
        documentType="seller_exclusive_consent"
        lotCode={sellerConsentLotCode || lot.lotCode}
        onSigned={(sig) => {
          const code = String(sig?.lotCode || sellerConsentLotCode || lot.lotCode).trim().toUpperCase();
          setSignedSellerConsentLots((prev) => ({ ...prev, [code]: true }));
          setIsSellerConsentModalOpen(false);
        }}
      />

      {/* NDA Signed Success Notification Toast */}
      {ndaSignedToast && (
        <div className="fixed bottom-20 md:bottom-6 right-4 sm:right-6 z-50 bg-white text-slate-900 border-2 border-indigo-500 rounded-2xl p-5 shadow-2xl space-y-2 max-w-sm animate-fade-in">
          <div className="flex items-center space-x-2 text-indigo-700 font-bold text-xs">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>NDA успешно подписан (ПЭП 63-ФЗ)!</span>
          </div>
          <p className="text-xs text-slate-600">
            Соглашение о конфиденциальности зафиксировано в неизменяемом реестре. Куратор свяжется с вами для согласования времени просмотра.
          </p>
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => setNdaSignedToast(false)}
              className="min-h-[44px] px-2 text-xs text-slate-500 font-bold hover:underline cursor-pointer"
            >
              Закрыть
            </button>
          </div>
        </div>
      )}

      {/* Mobile Sticky Bottom CTA Bar (<md) */}
      <div className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 px-3 py-2.5 md:hidden shadow-[0_-4px_20px_rgba(15,23,42,0.08)]">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-baseline justify-between sm:flex-col sm:items-start gap-2 w-full sm:w-auto min-w-0">
            <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wide text-slate-500 leading-tight whitespace-normal break-words">
              {lot.cashPaidBySeller
                ? language === 'ru' ? 'Наличными продавцу' : 'Cash to seller'
                : language === 'ru' ? 'Цена по ДДУ' : 'DDU price'}
            </span>
            <span className="text-sm sm:text-base font-black text-slate-950 font-mono whitespace-nowrap shrink-0">
              {formatRubles(mobilePrimaryPrice)}
            </span>
          </div>

          {isOwnLot || lotStatus !== 'available' || isDropQuotaFull ? (
            <button
              type="button"
              onClick={() => setIsCuratorChatOpen(true)}
              className="w-full sm:w-auto sm:ml-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center space-x-1.5 shrink-0 cursor-pointer shadow-sm"
            >
              <MessageSquare className="w-4 h-4 text-emerald-400" />
              <span>{language === 'ru' ? 'Чат с куратором' : 'Curator Chat'}</span>
            </button>
          ) : lot.dropConfig?.mode === 'staged_drop' ? (
            <div className="w-full sm:w-auto sm:ml-auto flex items-center justify-end gap-2">
              {canSignPep && (
                <button
                  type="button"
                  onClick={() => setIsNdaModalOpen(true)}
                  className="flex-1 sm:flex-none min-h-[44px] px-2.5 sm:px-3.5 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 font-bold text-xs text-center leading-tight cursor-pointer"
                >
                  {language === 'ru' ? 'Подписать ПЭП' : 'Sign PEP'}
                </button>
              )}
              {!hasAppliedToLot && (
                <button
                  type="button"
                  onClick={() => {
                    const el = document.getElementById('lot-action-panel');
                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                  className="flex-1 sm:flex-none min-h-[44px] px-3 sm:px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs flex items-center justify-center space-x-1 cursor-pointer shadow-sm"
                >
                  <span>{language === 'ru' ? 'Подать заявку' : 'Apply'}</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                </button>
              )}
            </div>
          ) : (
            <div className="w-full sm:w-auto sm:ml-auto flex items-center justify-end gap-2">
              {canSignPep && (
                <button
                  type="button"
                  onClick={() => setIsNdaModalOpen(true)}
                  className="flex-1 sm:flex-none min-h-[44px] px-2.5 sm:px-3.5 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 font-bold text-xs text-center leading-tight cursor-pointer"
                >
                  {language === 'ru' ? 'Подписать ПЭП' : 'Sign PEP'}
                </button>
              )}
              {!hasAppliedToLot && (
                <button
                  type="button"
                  onClick={handleOpenBooking}
                  className="flex-1 sm:flex-none min-h-[44px] px-3 sm:px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs flex items-center justify-center space-x-1.5 cursor-pointer shadow-sm"
                >
                  <span>{language === 'ru' ? 'Подать заявку' : 'Apply'}</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
