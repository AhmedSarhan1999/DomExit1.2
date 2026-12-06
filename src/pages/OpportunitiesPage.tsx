import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLanguage } from '../i18n/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { Lot } from '../types';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { RUSSIAN_REGIONS, getDistrictsForRegion, getRegionByCode } from '../data/russianGeography';
import { isValidLotRecord, isTestNoiseLot, safeLower, finiteNum } from '../utils/lotGuards';
import { pluralizeRu, pluralizeEn } from '../utils/formatters';
import { LotCard } from '../components/catalog/LotCard';
import { YandexCatalogMap } from '../components/maps/YandexCatalogMap';
import { AdvancedFilterDrawer } from '../components/catalog/AdvancedFilterDrawer';
import { QuickMatchModal } from '../components/catalog/QuickMatchModal';
import { LotCardSkeleton } from '../components/shared/Skeletons';
import { useDebounce } from '../hooks/useDebounce';
import { useSeoMeta } from '../hooks/useSeoMeta';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  Sparkles,
  Search,
  SlidersHorizontal,
  Flame,
  Key,
  Wallet,
  Building,
  RotateCcw,
  Zap,
  Send,
  LayoutGrid,
  Map as MapIcon,
  MapPin,
  ChevronLeft,
  ChevronRight,
  PlusCircle,
  Loader2,
  AlertTriangle,
} from 'lucide-react';

interface CatalogMapBoundaryProps {
  language: string;
  onSwitchToGrid: () => void;
  children: React.ReactNode;
}

class CatalogMapErrorBoundary extends React.Component<
  CatalogMapBoundaryProps,
  { hasError: boolean }
> {
  public state = { hasError: false };

  public static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  public componentDidCatch(error: Error): void {
    console.error('[CatalogMapErrorBoundary] Map render error:', error);
  }

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-[400px] rounded-3xl border border-slate-200 bg-white p-8 flex flex-col items-center justify-center text-center space-y-4 shadow-xs">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1 max-w-md">
            <h3 className="text-base font-black text-slate-900">
              {this.props.language === 'ru'
                ? 'Не удалось отобразить интерактивную карту'
                : 'Could not display interactive map'}
            </h3>
            <p className="text-xs text-slate-600">
              {this.props.language === 'ru'
                ? 'Вы можете вернуться к просмотру каталога в виде карточек — все фильтры и объекты сохранены.'
                : 'You can switch back to the grid view — all filters and properties are preserved.'}
            </p>
          </div>
          <button
            type="button"
            onClick={this.props.onSwitchToGrid}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer transition-colors"
          >
            {this.props.language === 'ru' ? 'Переключить на вид сеткой' : 'Switch to Grid View'}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const OpportunitiesPage: React.FC = () => {
  const { language } = useLanguage();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  useSeoMeta({
    title:
      language === 'ru'
        ? 'Каталог переуступок ДДУ без наценки | DomExit'
        : 'Verified DDU Assignments Catalog (0% Markup) | DomExit',
    description:
      language === 'ru'
        ? 'Проверенные квартиры по переуступке ДДУ и рассрочек от застройщиков с дисконтом до 30% и 5-ступенчатым юридическим аудитом 214-ФЗ.'
        : 'Verified developer installment & DDU assignment apartments with 0% seller markup and 5-axis 214-FZ legal audit.',
    canonicalPath: '/opportunities',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: language === 'ru' ? 'Каталог переуступок DomExit' : 'DomExit Assignments Catalog',
      url: 'https://domexit.ru/opportunities',
    },
  });

  const initialCity = searchParams.get('city') || 'all';
  const initialDistrict = searchParams.get('district') || 'all';
  const initialView = searchParams.get('view') === 'map' ? 'map' : 'grid';

  const [allRegistryLots, setAllRegistryLots] = useState<Lot[]>([]);
  const [lots, setLots] = useState<Lot[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  const [selectedCity, setSelectedCity] = useState<string>(initialCity);
  const [selectedDistrict, setSelectedDistrict] = useState<string>(initialDistrict);
  const [viewMode, setViewMode] = useState<'grid' | 'map'>(initialView);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  const [activeQuickFilter, setActiveQuickFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'available' | 'processing' | 'closed'>('all');
  const [isFilterDrawerOpen, setIsFilterDrawerOpen] = useState<boolean>(false);
  const [isQuickMatchOpen, setIsQuickMatchOpen] = useState<boolean>(false);

  // Dynamic Adaptive Cursor Pagination State
  const [pageSize, setPageSize] = useState<number>(12);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [totalMatching, setTotalMatching] = useState<number>(0);

  // Active drawer filter state
  const [appliedFilters, setAppliedFilters] = useState<any>({});

  // Sync URL query params -> state when navigated from LotDetailsPage ("Смотреть похожие лоты в этом районе")
  useEffect(() => {
    const paramCity = searchParams.get('city') || 'all';
    const paramDistrict = searchParams.get('district') || 'all';
    if (paramCity !== selectedCity || paramDistrict !== selectedDistrict) {
      setSelectedCity(paramCity);
      setSelectedDistrict(paramDistrict);
      loadLots(appliedFilters, searchQuery, activeQuickFilter, statusFilter, paramCity, paramDistrict);
    }
  }, [searchParams]);

  const syncUrlParams = (cityVal: string, districtVal: string, viewVal: 'grid' | 'map' = viewMode) => {
    const next = new URLSearchParams();
    if (cityVal && cityVal !== 'all') next.set('city', cityVal);
    if (districtVal && districtVal !== 'all') next.set('district', districtVal);
    if (viewVal === 'map') next.set('view', 'map');
    setSearchParams(next, { replace: true });
  };

  const loadLots = async (
    customFilter = appliedFilters,
    search = searchQuery,
    quick = activeQuickFilter,
    status = statusFilter,
    city = selectedCity,
    district = selectedDistrict
  ) => {
    setLoading(true);
    setNextCursor(null);

    const filterObj: any = {
      ...customFilter,
      searchQuery: search,
      status: status !== 'all' ? status : undefined,
      city: city !== 'all' ? city : customFilter.city,
      district: district !== 'all' ? district : customFilter.district,
      limit: pageSize,
      cursor: null,
      fields: 'card',
    };

    if (quick === 'urgent') filterObj.urgentOnly = true;
    if (quick === 'ready2026') filterObj.readyYear = 2026;
    if (quick === 'under3m') filterObj.maxCash = 3000000;

    try {
      const [baselineRes, paginatedRes] = await Promise.allSettled([
        LotsRepository.getAll({ status: 'all' }),
        LotsRepository.getPaginated(filterObj),
      ]);
      if (baselineRes.status === 'fulfilled') {
        setAllRegistryLots((baselineRes.value || []).filter((l) => isValidLotRecord(l) && !isTestNoiseLot(l)));
      }
      if (paginatedRes.status === 'fulfilled') {
        const paginated = paginatedRes.value;
        setLots((paginated.items || []).filter((l) => isValidLotRecord(l) && !isTestNoiseLot(l)));
        setNextCursor(paginated.nextCursor);
        setHasMore(paginated.hasMore);
        setTotalMatching(paginated.totalMatching);
      }
    } catch (err) {
      console.error('[OpportunitiesPage] Failed to load lots:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore || !hasMore) return;
    setLoadingMore(true);

    const filterObj: any = {
      ...appliedFilters,
      searchQuery: searchQuery,
      status: statusFilter !== 'all' ? statusFilter : undefined,
      city: selectedCity !== 'all' ? selectedCity : appliedFilters.city,
      district: selectedDistrict !== 'all' ? selectedDistrict : appliedFilters.district,
      limit: pageSize,
      cursor: nextCursor,
      fields: 'card',
    };

    if (activeQuickFilter === 'urgent') filterObj.urgentOnly = true;
    if (activeQuickFilter === 'ready2026') filterObj.readyYear = 2026;
    if (activeQuickFilter === 'under3m') filterObj.maxCash = 3000000;

    try {
      const paginated = await LotsRepository.getPaginated(filterObj);
      setLots((prev) => [...prev, ...(paginated.items || []).filter((l) => isValidLotRecord(l) && !isTestNoiseLot(l))]);
      setNextCursor(paginated.nextCursor);
      setHasMore(paginated.hasMore);
      setTotalMatching(paginated.totalMatching);
    } catch (err) {
      console.error('[OpportunitiesPage] Failed to load more lots:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    loadLots();
    const unsub = DatabaseGateway.subscribe(() => {
      loadLots();
    });
    return unsub;
  }, [user]);

  const handleCityChange = (nextCity: string) => {
    setSelectedCity(nextCity);
    setSelectedDistrict('all');
    syncUrlParams(nextCity, 'all');
    loadLots(appliedFilters, searchQuery, activeQuickFilter, statusFilter, nextCity, 'all');
  };

  const handleDistrictChange = (nextDistrict: string) => {
    setSelectedDistrict(nextDistrict);
    syncUrlParams(selectedCity, nextDistrict);
    loadLots(appliedFilters, searchQuery, activeQuickFilter, statusFilter, selectedCity, nextDistrict);
  };

  const handleViewModeChange = (mode: 'grid' | 'map') => {
    setViewMode(mode);
    syncUrlParams(selectedCity, selectedDistrict, mode);
  };

  useEffect(() => {
    // Re-fetch only after debounce stabilizes
    loadLots(appliedFilters, debouncedSearchQuery, activeQuickFilter, statusFilter, selectedCity, selectedDistrict);
  }, [debouncedSearchQuery]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  };

  const handleQuickFilterClick = (filterKey: string) => {
    setActiveQuickFilter(filterKey);
    loadLots(appliedFilters, searchQuery, filterKey, statusFilter, selectedCity, selectedDistrict);
  };

  const handleStatusFilterClick = (statusKey: 'all' | 'available' | 'processing' | 'closed') => {
    setStatusFilter(statusKey);
    loadLots(appliedFilters, searchQuery, activeQuickFilter, statusKey, selectedCity, selectedDistrict);
  };

  const handleApplyDrawerFilters = (filters: any) => {
    const isReset = !filters || Object.keys(filters).length === 0;
    const nextCity = isReset ? 'all' : (filters.city || selectedCity);
    const nextDistrict = isReset ? 'all' : (filters.district || (filters.city ? 'all' : selectedDistrict));
    if (isReset) {
      setSelectedCity('all');
      setSelectedDistrict('all');
    }
    setAppliedFilters(filters);
    syncUrlParams(nextCity, nextDistrict);
    loadLots(filters, searchQuery, activeQuickFilter, statusFilter, nextCity, nextDistrict);
  };

  const handleQuickMatchApply = (criteria: any) => {
    let maxCashVal = 15000000;
    if (criteria.cashLimit === '1.5m') maxCashVal = 2500000;
    if (criteria.cashLimit === '3m') maxCashVal = 3500000;
    if (criteria.cashLimit === '5m') maxCashVal = 5500000;

    const newFilters = {
      ...appliedFilters,
      maxCash: maxCashVal,
    };
    setAppliedFilters(newFilters);
    loadLots(newFilters, searchQuery, activeQuickFilter, statusFilter, selectedCity, selectedDistrict);
  };

  const handleResetAll = () => {
    setSearchQuery('');
    setActiveQuickFilter('all');
    setStatusFilter('all');
    setSelectedCity('all');
    setSelectedDistrict('all');
    setAppliedFilters({});
    syncUrlParams('all', 'all');
    loadLots({}, '', 'all', 'all', 'all', 'all');
  };

  const effectiveRegistryLots = useMemo(() => {
    const map = new Map<string, Lot>();
    for (const l of allRegistryLots) {
      if (!isValidLotRecord(l) || isTestNoiseLot(l)) continue;
      const key = String(l.lotCode || l.id || '').toUpperCase();
      if (key) map.set(key, l);
    }
    for (const l of lots) {
      if (!isValidLotRecord(l) || isTestNoiseLot(l)) continue;
      const key = String(l.lotCode || l.id || '').toUpperCase();
      if (key && !map.has(key)) map.set(key, l);
    }
    return Array.from(map.values());
  }, [allRegistryLots, lots]);

  // Filter baseline array with all active search/city/district/quick/drawer filters so chips & Found count derive from the same filtered pool
  const filteredRegistryBase = useMemo(() => {
    const cleanQuery = safeLower(debouncedSearchQuery);
    const activeCity = selectedCity !== 'all' ? selectedCity : appliedFilters.city;
    const activeDist = safeLower(selectedDistrict !== 'all' ? selectedDistrict : appliedFilters.district);
    return effectiveRegistryLots.filter((l) => {
      if (!isValidLotRecord(l) || isTestNoiseLot(l)) return false;
      if (activeCity && activeCity !== 'all' && l.city !== activeCity) return false;
      if (activeDist && activeDist !== 'all' && safeLower(l.district) !== activeDist) return false;
      if (activeQuickFilter === 'urgent' && !l.isUrgentExit) return false;
      if (activeQuickFilter === 'ready2026' && finiteNum(l.deliveryYear, 9999) > 2026) return false;
      if (activeQuickFilter === 'under3m' && finiteNum(l.cashPaidBySeller, 0) > 3_000_000) return false;
      if (
        activeQuickFilter === 'subsidized' &&
        !(l as any).familyMortgageEligible &&
        !(l as any).isInstallment &&
        (l as any).installmentInterestRate !== 0 &&
        !safeLower(l.dealTrack).includes('installment')
      ) {
        return false;
      }
      if (appliedFilters.developer && appliedFilters.developer !== 'all') {
        if (!safeLower(l.developer || l.developerName).includes(safeLower(appliedFilters.developer))) return false;
      }
      if (appliedFilters.maxCash && finiteNum(l.cashPaidBySeller, 0) > finiteNum(appliedFilters.maxCash, 0)) return false;
      if (
        appliedFilters.maxMonthly &&
        Math.round(finiteNum(l.installmentQuarterlyPayment, 0) / 3) > finiteNum(appliedFilters.maxMonthly, 0)
      ) {
        return false;
      }
      if (appliedFilters.minDiscount && finiteNum(appliedFilters.minDiscount, 0) > 0) {
        const today = finiteNum(l.todayDeveloperPrice, 0);
        const ddu = finiteNum(l.dduContractPrice, 0);
        if (today <= 0 || ddu <= 0) return false;
        const disc = ((today - ddu) / today) * 100;
        if (disc < finiteNum(appliedFilters.minDiscount, 0)) return false;
      }
      if (appliedFilters.deliveryYear && appliedFilters.deliveryYear !== 'all') {
        const dy = finiteNum(l.deliveryYear, 0);
        if (appliedFilters.deliveryYear === 'ready') {
          if (dy > 2025 && !safeLower(l.deliveryDate).includes('сдан')) return false;
        } else if (appliedFilters.deliveryYear === '2025' && dy !== 2025) {
          return false;
        } else if (appliedFilters.deliveryYear === '2026' && dy !== 2026) {
          return false;
        } else if (appliedFilters.deliveryYear === '2027+' && dy < 2027) {
          return false;
        }
      }
      if (appliedFilters.interestFreeOnly) {
        if (!(l as any).isInstallment && (l as any).installmentInterestRate !== 0 && !safeLower(l.dealTrack).includes('installment')) {
          return false;
        }
      }
      if (appliedFilters.rooms && appliedFilters.rooms !== 'all' && l.rooms !== appliedFilters.rooms) return false;
      if (appliedFilters.urgentOnly && !l.isUrgentExit) return false;
      if (cleanQuery) {
        const hay = [l.complexName, l.developer, l.developerName, l.district, l.lotCode, l.streetAddress]
          .map(safeLower)
          .join(' ');
        if (!hay.includes(cleanQuery)) return false;
      }
      return true;
    });
  }, [effectiveRegistryLots, selectedCity, selectedDistrict, debouncedSearchQuery, activeQuickFilter, appliedFilters]);

  const filteredRegistryByStatus = useMemo(() => {
    if (statusFilter === 'all') return filteredRegistryBase;
    if (statusFilter === 'processing') {
      return filteredRegistryBase.filter((l) => l.status === 'processing' || l.status === 'in_deal');
    }
    return filteredRegistryBase.filter((l) => (l.status || 'available') === statusFilter);
  }, [filteredRegistryBase, statusFilter]);

  const hasClientOnlyFilter = Boolean(
    activeQuickFilter !== 'all' ||
      appliedFilters.maxCash ||
      appliedFilters.maxMonthly ||
      appliedFilters.minDiscount ||
      (appliedFilters.deliveryYear && appliedFilters.deliveryYear !== 'all') ||
      appliedFilters.interestFreeOnly ||
      appliedFilters.urgentOnly
  );

  const displayedLots = useMemo(() => {
    if (allRegistryLots.length > 0 && hasClientOnlyFilter) {
      return filteredRegistryByStatus.slice(0, Math.max(pageSize, lots.length || pageSize));
    }
    return lots;
  }, [allRegistryLots.length, hasClientOnlyFilter, filteredRegistryByStatus, lots, pageSize]);

  // Live Registry Metrics (100% NaN-safe, never 0 when lots are rendered)
  const registryMetrics = useMemo(() => {
    const pool = filteredRegistryBase.length > 0 ? filteredRegistryBase : displayedLots;
    const totalCount = pool.length;
    const availableCount = pool.filter((l) => (l.status || 'available') === 'available').length;
    const processingCount = pool.filter((l) => l.status === 'processing' || l.status === 'in_deal').length;
    const closedCount = pool.filter((l) => l.status === 'closed' || (l.status as string) === 'sold').length;
    const totalVolumeRub = pool.reduce(
      (acc, l) => acc + finiteNum(l.dduContractPrice || l.publicPrice || l.todayDeveloperPrice || l.cashPaidBySeller || (l as any).price, 0),
      0
    );
    const maxSavingsPct =
      pool.length > 0
        ? pool.reduce((max, l) => {
            const today = finiteNum(l.todayDeveloperPrice, 0);
            const ddu = finiteNum(l.dduContractPrice, 0);
            if (today > 0 && ddu > 0 && today > ddu) {
              const pct = Math.round(((today - ddu) / today) * 100);
              return Number.isFinite(pct) && pct > max ? pct : max;
            }
            const fallbackPct = Math.round(finiteNum(l.discountPercent ?? (l as any).savingsPercent, 0));
            return Number.isFinite(fallbackPct) && fallbackPct > max ? fallbackPct : max;
          }, 0)
        : 0;
    const volMillions = totalVolumeRub / 1_000_000;
    return {
      totalCount,
      availableCount,
      processingCount,
      closedCount,
      totalVolumeMillions: Number.isFinite(volMillions) ? volMillions.toFixed(1) : '0.0',
      maxSavingsPct: Number.isFinite(maxSavingsPct) ? maxSavingsPct : 0,
    };
  }, [filteredRegistryBase, displayedLots]);

  const activeMatchingCount =
    effectiveRegistryLots.length > 0
      ? statusFilter === 'available'
        ? registryMetrics.availableCount
        : statusFilter === 'processing'
        ? registryMetrics.processingCount
        : statusFilter === 'closed'
        ? registryMetrics.closedCount
        : registryMetrics.totalCount
      : Math.max(lots.length, totalMatching);

  const availableDistricts = selectedCity !== 'all' ? getDistrictsForRegion(selectedCity) : [];

  const activeFilterCount = [
    selectedCity !== 'all',
    selectedDistrict !== 'all',
    appliedFilters.maxCash,
    appliedFilters.maxMonthly,
    appliedFilters.minDiscount,
    appliedFilters.rooms,
    appliedFilters.urgentOnly,
    appliedFilters.deliveryYear && appliedFilters.deliveryYear !== 'all',
  ].filter(Boolean).length;

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      
      {/* 1. Header & 4 Live Metric Cards */}
      <section className="bg-white text-slate-900 pt-10 pb-10 border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
          
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-2 max-w-3xl">
              <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>
                  {language === 'ru'
                    ? 'Верифицированный каталог переуступок • 7 регионов РФ'
                    : 'Verified Assignment Catalog • 7 Russian Regions'}
                </span>
              </span>
              <h1 className="text-2xl sm:text-4xl font-black text-slate-900 tracking-tight">
                {language === 'ru'
                  ? 'Доступные возможности — переуступки ДДУ без наценки'
                  : 'Verified Opportunities: Clean DDU Assignments (0% Markup)'}
              </h1>
              <p className="text-xs sm:text-sm text-slate-600">
                {language === 'ru'
                  ? 'Каждый лот прошел комплексный правовой аудит (5 ключевых разделов 214-ФЗ / 127-ФЗ). Покупка по цене старого договора ДДУ с защитой персональных данных.'
                  : 'Every property vetted across 5 key legal audit sections (214-FZ / 127-FZ). Buy at original DDU contract price with privacy protection.'}
              </p>
            </div>
          </div>

          {/* 4 Live Registry Metric Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
            
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
                {language === 'ru' ? 'ЛОТЫ В РЕЕСТРЕ' : 'LIVE REGISTRY UNITS'}
              </span>
              <span className="text-2xl sm:text-3xl font-black text-slate-900 mt-1 block">
                {registryMetrics.totalCount}{' '}
                <span className="text-sm font-semibold text-slate-500">
                  {language === 'ru'
                    ? pluralizeRu(registryMetrics.totalCount, ['объект', 'объекта', 'объектов'])
                    : pluralizeEn(registryMetrics.totalCount, 'unit', 'units')}
                </span>
              </span>
              <span className="text-xs text-slate-400 mt-0.5 block">
                {language === 'ru'
                  ? `СПб, Москва, Сочи, Казань, ЕКБ, НСК, НН`
                  : '7 Major Russian Regions'}
              </span>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
                {language === 'ru' ? 'ОБЪЕМ АКТИВНОГО РЕЕСТРА' : 'VERIFIED ESCROW VOLUME'}
              </span>
              <span className="text-2xl sm:text-3xl font-black text-slate-900 mt-1 block">
                {registryMetrics.totalVolumeMillions}{' '}
                <span className="text-sm font-semibold text-slate-500">
                  {language === 'ru' ? 'млн ₽' : 'M RUB'}
                </span>
              </span>
              <span className="text-xs text-slate-400 mt-0.5 block">
                {language === 'ru' ? 'Безопасные счета эскроу' : 'Verified Escrow Accounts'}
              </span>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">
                {language === 'ru' ? 'КОМИССИЯ ПРОДАВЦАМ' : 'SELLER COMMISSION'}
              </span>
              <span className="text-2xl sm:text-3xl font-black text-emerald-600 mt-1 block">
                0 ₽
              </span>
              <span className="text-xs text-slate-400 mt-0.5 block">
                {language === 'ru' ? '100% возврат вложенного капитала' : '100% Seller Capital Return'}
              </span>
            </div>

            <div className="bg-emerald-50/80 text-emerald-950 border border-emerald-200 rounded-2xl p-5 shadow-xs">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-800 block">
                {language === 'ru' ? 'ЧИСТАЯ ВЫГОДА' : 'NET ADVANTAGE'}
              </span>
              <span className="text-2xl sm:text-3xl font-black text-emerald-700 mt-1 block">
                {registryMetrics.maxSavingsPct > 0
                  ? language === 'ru'
                    ? `до -${registryMetrics.maxSavingsPct}%`
                    : `up to -${registryMetrics.maxSavingsPct}%`
                  : (language === 'ru' ? 'Дисконт ДДУ' : 'DDU Discount')}
              </span>
              <span className="text-xs font-medium text-emerald-700 mt-0.5 block">
                {registryMetrics.maxSavingsPct > 0
                  ? (language === 'ru' ? 'От текущего прайса застройщика' : 'Below developer list price')
                  : (language === 'ru' ? 'Проверенные объекты ДДУ с дисконтом' : 'Verified DDU units with discount')}
              </span>
            </div>

          </div>

        </div>
      </section>

      {/* 2. Search, Geography Selectors, Quick Filters & Catalog View */}
      <section className="py-8 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-5 w-full">
        
        {/* Search + Geography Selectors + Quick Match + Drawer */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          
          {/* Search Input */}
          <div className="relative lg:col-span-5">
            <Search className="w-5 h-5 text-slate-400 absolute left-4 top-3.5" />
            <input
              type="text"
              placeholder={
                language === 'ru'
                  ? 'Поиск по ЖК, коду лота, району или девелоперу...'
                  : 'Search complex, lot code, district, developer...'
              }
              value={searchQuery}
              onChange={handleSearchChange}
              className="w-full min-h-[44px] pl-12 pr-4 py-3 rounded-2xl border border-slate-300 bg-white text-base md:text-sm font-medium shadow-xs focus:outline-none focus:border-emerald-500"
            />
          </div>

          {/* City / Region Dropdown (Desktop >=md; mobile uses Filter Sheet) */}
          <div className="hidden md:block relative lg:col-span-2">
            <MapPin className="w-4 h-4 text-emerald-600 absolute left-3.5 top-4 pointer-events-none" />
            <select
              value={selectedCity}
              onChange={(e) => handleCityChange(e.target.value)}
              className="w-full min-h-[44px] pl-9 pr-3 py-3 rounded-2xl border border-slate-300 bg-white text-base md:text-xs font-bold text-slate-800 shadow-xs focus:outline-none focus:border-emerald-500"
            >
              <option value="all">
                {language === 'ru' ? 'Все регионы РФ (7)' : 'All Regions (7)'}
              </option>
              {RUSSIAN_REGIONS.map((reg) => (
                <option key={reg.code} value={reg.code}>
                  {language === 'ru' ? reg.shortLabelRu : reg.shortLabelEn}
                </option>
              ))}
            </select>
          </div>

          {/* Dynamic District Dropdown (Desktop >=md; mobile uses Filter Sheet) */}
          <div className="hidden md:block lg:col-span-2">
            <select
              value={selectedDistrict}
              onChange={(e) => handleDistrictChange(e.target.value)}
              disabled={selectedCity === 'all'}
              className="w-full min-h-[44px] px-3.5 py-3 rounded-2xl border border-slate-300 bg-white text-base md:text-xs font-bold text-slate-800 shadow-xs focus:outline-none focus:border-emerald-500 disabled:bg-slate-100 disabled:text-slate-400"
            >
              <option value="all">
                {selectedCity === 'all'
                  ? language === 'ru'
                    ? 'Район (выберите город)'
                    : 'District (pick city)'
                  : language === 'ru'
                  ? 'Все районы города'
                  : 'All Districts'}
              </option>
              {availableDistricts.map((dist) => (
                <option key={dist.nameRu} value={dist.nameRu}>
                  {language === 'ru' ? dist.nameRu : dist.nameEn}
                </option>
              ))}
            </select>
          </div>

          {/* Action Buttons */}
          <div className="lg:col-span-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsQuickMatchOpen(true)}
              className="min-h-[44px] flex-1 px-3.5 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center space-x-1.5 shadow-xs transition-colors"
            >
              <Zap className="w-4 h-4 text-emerald-200 shrink-0" />
              <span>{language === 'ru' ? '10-сек подбор' : '10s Match'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsFilterDrawerOpen(!isFilterDrawerOpen)}
              className={`min-h-[44px] px-4 py-2.5 rounded-2xl font-bold text-xs flex items-center space-x-1.5 border transition-all shrink-0 ${
                isFilterDrawerOpen || activeFilterCount > 0
                  ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                  : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>
                {language === 'ru'
                  ? `Фильтры${activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}`
                  : `Filters${activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}`}
              </span>
            </button>
          </div>

        </div>

        {/* Active Region / District Breadcrumb Strip */}
        {(selectedCity !== 'all' || selectedDistrict !== 'all') && (
          <div className="flex flex-wrap items-center gap-2 bg-emerald-50/70 border border-emerald-200 rounded-2xl px-4 py-2.5 text-xs">
            <MapPin className="w-4 h-4 text-emerald-700" />
            <span className="font-bold text-emerald-950">
              {language === 'ru' ? 'Активная локация:' : 'Active Location:'}
            </span>
            {selectedCity !== 'all' && (
              <span className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 font-semibold text-slate-800">
                {language === 'ru' ? getRegionByCode(selectedCity).labelRu : getRegionByCode(selectedCity).labelEn}
              </span>
            )}
            {selectedDistrict !== 'all' && (
              <span className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold">
                {selectedDistrict}
              </span>
            )}
            <button
              type="button"
              onClick={() => handleCityChange('all')}
              className="ml-auto min-h-[44px] px-2 inline-flex items-center text-emerald-800 hover:text-emerald-950 font-bold underline cursor-pointer"
            >
              {language === 'ru' ? 'Показать всю Россию' : 'Show All Russia'}
            </button>
          </div>
        )}

        {/* Popular Regions & Developers Quick Row (Desktop >=md; mobile uses Filter Sheet) */}
        <div className="hidden md:flex items-center space-x-2 text-xs text-slate-500 overflow-x-auto pb-1">
          <span className="font-semibold text-slate-700 shrink-0">
            {language === 'ru' ? 'Быстрый переход:' : 'Quick Jump:'}
          </span>
          {RUSSIAN_REGIONS.map((reg) => (
            <button
              key={reg.code}
              type="button"
              onClick={() => handleCityChange(selectedCity === reg.code ? 'all' : reg.code)}
              className={`min-h-[44px] px-3 py-2 rounded-xl border shrink-0 transition-colors font-semibold ${
                selectedCity === reg.code
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white border-slate-200 text-slate-600 hover:text-emerald-700 hover:border-emerald-300'
              }`}
            >
              {language === 'ru' ? reg.shortLabelRu : reg.shortLabelEn}
            </button>
          ))}
        </div>

        {/* Status Filter Pills + Page Size Selector */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-1 border-b border-slate-200/70 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-slate-700 mr-1">
              {language === 'ru' ? 'Статус объектов:' : 'Property Status:'}
            </span>
            {[
              {
                id: 'all',
                label:
                  language === 'ru'
                    ? `Все статусы (${registryMetrics.totalCount})`
                    : `All (${registryMetrics.totalCount})`,
              },
              {
                id: 'available',
                label:
                  language === 'ru'
                    ? `🟢 Доступные (${registryMetrics.availableCount})`
                    : `🟢 Available (${registryMetrics.availableCount})`,
              },
              {
                id: 'processing',
                label:
                  language === 'ru'
                    ? `🟡 В сделке (${registryMetrics.processingCount})`
                    : `🟡 In Deal (${registryMetrics.processingCount})`,
              },
              {
                id: 'closed',
                label:
                  language === 'ru'
                    ? `⚪ Закрытые (${registryMetrics.closedCount})`
                    : `⚪ Closed (${registryMetrics.closedCount})`,
              },
            ].map((statusPill) => {
              const active = statusFilter === statusPill.id;
              return (
                <button
                  key={statusPill.id}
                  type="button"
                  onClick={() => handleStatusFilterClick(statusPill.id as any)}
                  className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center space-x-1.5 ${
                    active
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <span>{statusPill.label}</span>
                </button>
              );
            })}
          </div>

          {/* View Mode Switcher + Results Counter & Page Size Selector [12 | 24 | 48] */}
          <div className="flex flex-wrap items-center justify-between md:justify-end gap-3 text-xs">
            {/* View Mode Switcher: Grid vs Interactive Map */}
            <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 shrink-0 gap-1">
              <button
                type="button"
                onClick={() => handleViewModeChange('grid')}
                className={`min-w-[44px] min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition-all cursor-pointer ${
                  viewMode === 'grid'
                    ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5 text-emerald-600" />
                <span>{language === 'ru' ? 'Вид сеткой' : 'Grid View'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleViewModeChange('map')}
                className={`min-w-[44px] min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition-all cursor-pointer ${
                  viewMode === 'map'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MapIcon className="w-3.5 h-3.5 text-emerald-400" />
                <span>{language === 'ru' ? 'Интерактивная карта' : 'Interactive Map'}</span>
              </button>
            </div>

            <span className="font-semibold text-slate-600">
              {language === 'ru' ? `Найдено: ${activeMatchingCount}` : `Found: ${activeMatchingCount}`}
            </span>
            {viewMode === 'grid' && (
              <div className="inline-flex items-center bg-white border border-slate-200 rounded-xl p-0.5">
                {([12, 24, 48] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => {
                      setPageSize(sz);
                    }}
                    className={`min-w-[44px] min-h-[44px] px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                      pageSize === sz
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
                <span className="px-2 text-xs text-slate-400">
                  {language === 'ru' ? 'на стр.' : '/ page'}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Quick Filter Category Pills (Desktop >=md; mobile uses Filter Sheet) */}
        <div className="hidden md:flex flex-wrap items-center gap-2">
          {[
            { id: 'all', label: language === 'ru' ? 'Все категории' : 'All Categories', icon: null },
            { id: 'urgent', label: language === 'ru' ? '🔥 Срочный выход / Торг' : '🔥 Urgent Exit', icon: Flame },
            { id: 'ready2026', label: language === 'ru' ? '🔑 Сдача в 2025–2026 гг.' : '🔑 Handover 2025–2026', icon: Key },
            { id: 'under3m', label: language === 'ru' ? '💰 До 3 млн ₽ наличными' : '💰 Under 3M ₽ Cash', icon: Wallet },
            { id: 'subsidized', label: language === 'ru' ? '🏦 Семейная ипотека / Рассрочка 0%' : '🏦 0% Installment / Mortgage', icon: Building },
          ].map((pill) => {
            const active = activeQuickFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => handleQuickFilterClick(pill.id)}
                className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold transition-all flex items-center space-x-1.5 ${
                  active
                    ? 'bg-emerald-600 text-white font-bold shadow-xs'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{pill.label}</span>
              </button>
            );
          })}
        </div>

        {/* Advanced Filter Drawer */}
        <AdvancedFilterDrawer
          isOpen={isFilterDrawerOpen}
          onClose={() => setIsFilterDrawerOpen(false)}
          onApply={handleApplyDrawerFilters}
          lotsCount={activeMatchingCount}
          selectedCity={selectedCity}
          selectedDistrict={selectedDistrict}
          onLocationChange={(city, district) => {
            setSelectedCity(city);
            setSelectedDistrict(district);
          }}
          activeQuickFilter={activeQuickFilter}
          onQuickFilterChange={(key) => setActiveQuickFilter(key)}
          statusFilter={statusFilter}
          onStatusFilterChange={(st) => setStatusFilter(st)}
        />

        {/* 3. Main Content: Grid View OR Interactive Map View */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 py-6">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <LotCardSkeleton key={n} />
            ))}
          </div>
        ) : displayedLots.length === 0 ? (
          allRegistryLots.length === 0 ? (
            <div className="bg-white rounded-3xl border-2 border-emerald-500/20 p-10 sm:p-14 text-center space-y-6 my-8 shadow-xs">
              <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-200 flex items-center justify-center mx-auto shadow-xs">
                <ShieldCheck className="w-8 h-8" />
              </div>
              <div className="max-w-xl mx-auto space-y-2">
                <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-200 uppercase tracking-wider">
                  {language === 'ru' ? 'КАТАЛОГ ПЕРЕУСТУПОК' : 'ASSIGNMENT CATALOG'}
                </span>
                <h2 className="text-xl sm:text-2xl font-black text-slate-900">
                  {language === 'ru' ? 'Каталог лотов формируется' : 'Verified Catalog Is Being Curated'}
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {language === 'ru'
                    ? 'Каталог лотов формируется — ведется юридический аудит первых объектов. Вы можете подать заявку на безопасный выход из ДДУ или запросить подбор встречного лота.'
                    : 'Our legal team is currently completing the 5-axis audit of incoming properties. You can submit an asset for a 0% seller exit or request a custom Buy-Box match.'}
                </p>
              </div>
              <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
                <Link
                  to="/sellers"
                  className="w-full sm:w-auto min-h-[44px] px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-emerald-600/20 transition-all inline-flex items-center justify-center gap-2"
                >
                  <Building className="w-4 h-4" />
                  <span>{language === 'ru' ? 'Подать заявку на безопасный выход' : 'Submit Seller Exit Request'}</span>
                </Link>
                <button
                  type="button"
                  onClick={() => setIsQuickMatchOpen(true)}
                  className="w-full sm:w-auto min-h-[44px] px-6 py-3 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md transition-all inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <span>{language === 'ru' ? 'Запросить подбор встречного лота' : 'Request Custom Buy-Box Match'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-4 my-8">
              <div className="w-16 h-16 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <Search className="w-8 h-8" />
              </div>
              <h2 className="text-lg font-bold text-slate-900">
                {language === 'ru' ? 'По заданным критериям лоты не найдены' : 'No lots found matching criteria'}
              </h2>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                {language === 'ru'
                  ? 'Попробуйте выбрать другой район/регион, увеличить лимит наличных или сбросить фильтры поиска.'
                  : 'Try selecting another district/region, increasing your cash budget, or resetting filters.'}
              </p>
              <button
                type="button"
                onClick={handleResetAll}
                className="min-h-[44px] px-5 py-2.5 bg-emerald-500 text-slate-950 font-bold text-xs rounded-xl shadow-md inline-flex items-center space-x-2 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>{language === 'ru' ? 'Сбросить все фильтры' : 'Reset All Filters'}</span>
              </button>
            </div>
          )
        ) : viewMode === 'map' ? (
          <div className="py-2">
            <CatalogMapErrorBoundary
              language={language}
              onSwitchToGrid={() => handleViewModeChange('grid')}
            >
              <YandexCatalogMap
                lots={allRegistryLots.length > 0 ? filteredRegistryByStatus : displayedLots}
                selectedCity={selectedCity}
                onSelectCity={(cityCode) => handleCityChange(cityCode)}
              />
            </CatalogMapErrorBoundary>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 py-4">
              {displayedLots.map((lot) => (
                <LotCard key={lot.id} lot={lot} />
              ))}
            </div>

            {/* 4. Enterprise Cursor Pagination + Load More */}
            <div className="pt-6 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="text-xs text-slate-500 font-medium">
                {language === 'ru'
                  ? `Показано ${displayedLots.length} из ${activeMatchingCount || displayedLots.length} верифицированных лотов`
                  : `Showing ${displayedLots.length} of ${activeMatchingCount || displayedLots.length} verified lots`}
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2">
                {(hasClientOnlyFilter ? displayedLots.length < filteredRegistryByStatus.length : hasMore) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (hasClientOnlyFilter) {
                        setPageSize((prev) => prev + 12);
                      } else {
                        handleLoadMore();
                      }
                    }}
                    disabled={loadingMore}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center space-x-2 transition-all shadow-xs cursor-pointer disabled:opacity-50"
                  >
                    {loadingMore ? (
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                    ) : (
                      <PlusCircle className="w-4 h-4 text-white" />
                    )}
                    <span>
                      {language === 'ru'
                        ? `Показать ещё (${Math.min(12, Math.max(1, (activeMatchingCount || 0) - displayedLots.length))})`
                        : `Show more (${Math.min(12, Math.max(1, (activeMatchingCount || 0) - displayedLots.length))})`}
                    </span>
                  </button>
                )}
              </div>

              <div className="inline-flex items-center space-x-1 text-xs text-slate-500">
                <span>{language === 'ru' ? 'Лотов на странице:' : 'Lots per page:'}</span>
                {([12, 24, 48] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => {
                      setPageSize(sz);
                    }}
                    className={`min-w-[44px] min-h-[44px] px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                      pageSize === sz
                        ? 'bg-slate-900 text-white'
                        : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </section>

      {/* Quick Discovery Modal */}
      <QuickMatchModal
        isOpen={isQuickMatchOpen}
        onClose={() => setIsQuickMatchOpen(false)}
        onFindMatches={handleQuickMatchApply}
      />
    </div>
  );
};
