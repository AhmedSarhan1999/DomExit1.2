import React, { useEffect, useState, useRef } from 'react';
import { formatRubles, pluralizeRu } from '../../utils/formatters';
import { useLanguage } from '../../i18n/LanguageContext';
import { RUSSIAN_REGIONS, getDistrictsForRegion } from '../../data/russianGeography';
import { DevelopersRepository } from '../../dal/repositories/DevelopersRepository';
import { AccreditedDeveloper } from '../../types';
import { SlidersHorizontal, RotateCcw, Bookmark, Check, MapPin, X } from 'lucide-react';
import { useModalHistory } from '../../hooks/useModalHistory';
import { useFocusTrap } from '../../hooks/useFocusTrap';

interface AdvancedFilterDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onApply: (filters: any) => void;
  lotsCount: number;
  selectedCity?: string;
  selectedDistrict?: string;
  onLocationChange?: (city: string, district: string) => void;
  activeQuickFilter?: string;
  onQuickFilterChange?: (key: string) => void;
  statusFilter?: 'all' | 'available' | 'processing' | 'closed';
  onStatusFilterChange?: (status: 'all' | 'available' | 'processing' | 'closed') => void;
}

export const AdvancedFilterDrawer: React.FC<AdvancedFilterDrawerProps> = ({
  isOpen,
  onClose,
  onApply,
  lotsCount,
  selectedCity = 'all',
  selectedDistrict = 'all',
  onLocationChange,
  activeQuickFilter = 'all',
  onQuickFilterChange,
  statusFilter = 'all',
  onStatusFilterChange,
}) => {
  const { language } = useLanguage();

  const [city, setCity] = useState<string>(selectedCity);
  const [district, setDistrict] = useState<string>(selectedDistrict);
  const [developer, setDeveloper] = useState<string>('all');
  const [accreditedDevs, setAccreditedDevs] = useState<AccreditedDeveloper[]>([]);
  const [rooms, setRooms] = useState<string>('all');
  const [maxCash, setMaxCash] = useState<number>(15000000);
  const [maxMonthly, setMaxMonthly] = useState<number>(250000);
  const [interestFreeOnly, setInterestFreeOnly] = useState<boolean>(false);
  const [deliveryYear, setDeliveryYear] = useState<string>('all');
  const [aaaDevelopersOnly, setAaaDevelopersOnly] = useState<boolean>(true);
  const [cessionAssistIncluded, setCessionAssistIncluded] = useState<boolean>(true);
  const [minDiscount, setMinDiscount] = useState<number>(0);
  const [urgentOnly, setUrgentOnly] = useState<boolean>(false);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsMobileViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useModalHistory({
    isOpen: isOpen && isMobileViewport,
    onClose,
    modalKey: 'catalog-filters',
  });
  useFocusTrap({
    isOpen: isOpen && isMobileViewport,
    containerRef: drawerRef,
    onClose,
  });

  useEffect(() => {
    setCity(selectedCity);
  }, [selectedCity]);

  useEffect(() => {
    setDistrict(selectedDistrict);
  }, [selectedDistrict]);

  useEffect(() => {
    DevelopersRepository.getAccreditedDevelopers().then((devs) => {
      setAccreditedDevs(devs);
    });
  }, [isOpen]);

  if (!isOpen) return null;

  const availableDistricts = city !== 'all' ? getDistrictsForRegion(city) : [];

  const handleCitySelect = (nextCity: string) => {
    setCity(nextCity);
    setDistrict('all');
    onLocationChange?.(nextCity, 'all');
  };

  const handleDistrictSelect = (nextDistrict: string) => {
    setDistrict(nextDistrict);
    onLocationChange?.(city, nextDistrict);
  };

  const handleReset = () => {
    setCity('all');
    setDistrict('all');
    setDeveloper('all');
    setRooms('all');
    setMaxCash(15000000);
    setMaxMonthly(250000);
    setInterestFreeOnly(false);
    setDeliveryYear('all');
    setAaaDevelopersOnly(false);
    setCessionAssistIncluded(false);
    setMinDiscount(0);
    setUrgentOnly(false);
    onQuickFilterChange?.('all');
    onStatusFilterChange?.('all');
    onLocationChange?.('all', 'all');
    onApply({});
  };

  const handleApply = () => {
    onLocationChange?.(city, district);
    onApply({
      city: city !== 'all' ? city : undefined,
      district: district !== 'all' ? district : undefined,
      developer: developer !== 'all' ? developer : undefined,
      rooms: rooms !== 'all' ? rooms : undefined,
      maxCash: maxCash < 15000000 ? maxCash : undefined,
      maxMonthly: maxMonthly < 250000 ? maxMonthly : undefined,
      interestFreeOnly,
      deliveryYear,
      aaaDevelopersOnly,
      cessionAssistIncluded,
      minDiscount: minDiscount > 0 ? minDiscount : undefined,
      urgentOnly,
    });
    onClose();
  };

  const handleSaveSubscription = () => {
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3500);
  };

  return (
    <div
      className="fixed inset-0 z-[85] flex flex-col bg-white md:static md:inset-auto md:z-auto md:bg-transparent md:block md:my-6"
      role={isMobileViewport ? 'dialog' : undefined}
      aria-modal={isMobileViewport ? 'true' : undefined}
      aria-labelledby="catalog-filters-title"
    >
      <div
        ref={drawerRef}
        className="w-full h-full md:h-auto md:rounded-3xl bg-white text-slate-900 md:border md:border-slate-200 md:shadow-xl flex flex-col overflow-hidden transition-all animate-fadeIn"
      >
        {/* Sticky Sheet Header */}
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3.5 md:px-8 md:pt-7 md:pb-4 border-b border-slate-200 bg-white">
          <div className="flex items-center space-x-2 min-w-0">
            <SlidersHorizontal className="w-5 h-5 text-emerald-600 shrink-0" />
            <h3 id="catalog-filters-title" className="text-sm sm:text-base font-bold text-slate-900 tracking-tight truncate">
              {language === 'ru'
                ? 'Параметры поиска и география'
                : 'Search Parameters & Geography'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={language === 'ru' ? 'Закрыть фильтры' : 'Close filters'}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Filter Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:px-8 md:py-5 space-y-5">
          {/* Mobile-only Quick Category & Status Filters */}
          {(onQuickFilterChange || onStatusFilterChange) && (
            <div className="md:hidden space-y-3 pb-3 border-b border-slate-200">
              {onQuickFilterChange && (
                <div>
                  <span className="block text-xs font-bold text-slate-700 mb-1.5">
                    {language === 'ru' ? 'Быстрые категории:' : 'Quick Categories:'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { id: 'all', label: language === 'ru' ? 'Все' : 'All' },
                      { id: 'urgent', label: language === 'ru' ? '🔥 Срочные' : '🔥 Urgent' },
                      { id: 'ready2026', label: language === 'ru' ? '🔑 2025–2026' : '🔑 2025–2026' },
                      { id: 'under3m', label: language === 'ru' ? '💰 До 3 млн ₽' : '💰 <3M ₽' },
                      { id: 'subsidized', label: language === 'ru' ? '🏦 Ипотека / 0%' : '🏦 0% / Mortgage' },
                    ].map((pill) => (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => onQuickFilterChange(pill.id)}
                        className={`min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                          activeQuickFilter === pill.id
                            ? 'bg-emerald-600 text-white border-emerald-600 font-bold'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        {pill.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {onStatusFilterChange && (
                <div>
                  <span className="block text-xs font-bold text-slate-700 mb-1.5">
                    {language === 'ru' ? 'Статус объектов:' : 'Property Status:'}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { id: 'all', label: language === 'ru' ? 'Все статусы' : 'All' },
                      { id: 'available', label: language === 'ru' ? '🟢 Доступные' : '🟢 Available' },
                      { id: 'processing', label: language === 'ru' ? '🟡 В сделке' : '🟡 In Deal' },
                      { id: 'closed', label: language === 'ru' ? '⚪ Закрытые' : '⚪ Closed' },
                    ].map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => onStatusFilterChange(st.id as any)}
                        className={`min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                          statusFilter === st.id
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Location Row inside Drawer */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="filter-city-select" className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center space-x-1">
                <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                <span>{language === 'ru' ? 'Регион / Город РФ:' : 'Region / City:'}</span>
              </label>
              <select
                id="filter-city-select"
                value={city}
                onChange={(e) => handleCitySelect(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-xs font-semibold text-slate-800 focus:outline-none focus:border-emerald-500"
              >
                <option value="all">
                  {language === 'ru' ? 'Все регионы России (7 агломераций)' : 'All Russian Regions'}
                </option>
                {RUSSIAN_REGIONS.map((reg) => (
                  <option key={reg.code} value={reg.code}>
                    {language === 'ru' ? reg.labelRu : reg.labelEn}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="filter-district-select" className="block text-xs font-bold text-slate-700 mb-1.5">
                {language === 'ru' ? 'Район города / локация:' : 'City District:'}
              </label>
              <select
                id="filter-district-select"
                value={district}
                onChange={(e) => handleDistrictSelect(e.target.value)}
                disabled={city === 'all'}
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-xs font-semibold text-slate-800 focus:outline-none focus:border-emerald-500 disabled:bg-slate-100 disabled:text-slate-400"
              >
                <option value="all">
                  {city === 'all'
                    ? language === 'ru'
                      ? 'Сначала выберите город'
                      : 'Select city first'
                    : language === 'ru'
                    ? 'Все районы выбранного региона'
                    : 'All districts in region'}
                </option>
                {availableDistricts.map((dist) => (
                  <option key={dist.nameRu} value={dist.nameRu}>
                    {language === 'ru' ? dist.nameRu : dist.nameEn}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-xs font-bold text-slate-700 mb-1.5">
                {language === 'ru' ? 'Комнатность лота:' : 'Unit Format:'}
              </span>
              <div className="grid grid-cols-5 gap-1.5">
                {[
                  { id: 'all', label: language === 'ru' ? 'Все' : 'All' },
                  { id: 'studio', label: language === 'ru' ? 'Студия' : 'Studio' },
                  { id: '1-room', label: '1К' },
                  { id: '2-room', label: '2К' },
                  { id: '3-room', label: '3К+' },
                ].map((rm) => (
                  <button
                    key={rm.id}
                    type="button"
                    onClick={() => setRooms(rm.id)}
                    className={`min-h-[44px] py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                      rooms === rm.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-50 border border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {rm.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 3 Vertical Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            
            {/* Column 1: Financial Profile */}
            <div className="bg-slate-50/80 rounded-2xl p-4 sm:p-5 border border-slate-200/80 space-y-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                {language === 'ru' ? '1. Финансовый профиль' : '1. Financial Profile'}
              </h4>

              {/* Max Cash Slider */}
              <div>
                <div className="flex items-center justify-between gap-3 text-xs mb-1.5">
                  <span className="text-slate-600">
                    {language === 'ru' ? 'Макс. наличными продавцу:' : 'Max cash to seller:'}
                  </span>
                  <span className="font-bold text-emerald-700 whitespace-nowrap shrink-0">
                    {maxCash >= 15000000
                      ? language === 'ru'
                        ? 'Без лимита'
                        : 'No limit'
                      : formatRubles(maxCash)}
                  </span>
                </div>
                <div className="min-h-[44px] flex items-center">
                  <input
                    type="range"
                    aria-label={language === 'ru' ? 'Максимальная сумма наличными продавцу' : 'Max cash to seller'}
                    min="1500000"
                    max="15000000"
                    step="250000"
                    value={maxCash}
                    onChange={(e) => setMaxCash(Number(e.target.value))}
                    className="w-full accent-emerald-600 cursor-pointer h-2 bg-slate-200 rounded-lg"
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
                  {[
                    { label: language === 'ru' ? '2.5 млн' : '2.5M', val: 2500000 },
                    { label: language === 'ru' ? '4 млн' : '4M', val: 4000000 },
                    { label: language === 'ru' ? '7 млн' : '7M', val: 7000000 },
                    { label: language === 'ru' ? 'Все' : 'All', val: 15000000 },
                  ].map((pill) => (
                    <button
                      key={pill.label}
                      type="button"
                      onClick={() => setMaxCash(pill.val)}
                      className={`min-h-[44px] py-1.5 px-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                        maxCash === pill.val
                          ? 'bg-emerald-600 text-white font-bold shadow-xs'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Monthly Installment Slider */}
              <div className="pt-2 border-t border-slate-200">
                <div className="flex items-center justify-between gap-3 text-xs mb-1.5">
                  <span className="text-slate-600">
                    {language === 'ru' ? 'Макс. платеж / мес.:' : 'Max monthly equivalent:'}
                  </span>
                  <span className="font-bold text-slate-900 whitespace-nowrap shrink-0">
                    {maxMonthly >= 250000
                      ? language === 'ru'
                        ? 'Любой'
                        : 'Any'
                      : `${formatRubles(maxMonthly)} ${language === 'ru' ? '/ мес.' : '/ mo'}`}
                  </span>
                </div>
                <div className="min-h-[44px] flex items-center">
                  <input
                    type="range"
                    aria-label={language === 'ru' ? 'Максимальный ежемесячный эквивалент' : 'Max monthly equivalent'}
                    min="30000"
                    max="250000"
                    step="5000"
                    value={maxMonthly}
                    onChange={(e) => setMaxMonthly(Number(e.target.value))}
                    className="w-full accent-emerald-600 cursor-pointer h-2 bg-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <label className="min-h-[44px] flex items-center space-x-2.5 text-xs text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={interestFreeOnly}
                  onChange={(e) => setInterestFreeOnly(e.target.checked)}
                  className="w-4 h-4 rounded text-emerald-600 accent-emerald-600 shrink-0"
                />
                <span>{language === 'ru' ? 'Только беспроцентная рассрочка 0%' : 'Interest-free installment only'}</span>
              </label>
            </div>

            {/* Column 2: Terms and Readiness */}
            <div className="bg-slate-50/80 rounded-2xl p-4 sm:p-5 border border-slate-200/80 space-y-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-sky-800">
                {language === 'ru' ? '2. Сроки и готовность' : '2. Terms & Handover'}
              </h4>

              <div>
                <span className="block text-xs text-slate-600 mb-2">
                  {language === 'ru' ? 'Срок сдачи дома:' : 'Completion deadline:'}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'all', label: language === 'ru' ? 'Все' : 'All' },
                    { id: 'ready', label: language === 'ru' ? 'Сдан / 2025' : 'Ready / 2025' },
                    { id: '2026', label: language === 'ru' ? 'Сдача 2026' : '2026' },
                    { id: '2027+', label: language === 'ru' ? 'Сдача 2027+' : '2027+' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setDeliveryYear(item.id)}
                      className={`min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                        deliveryYear === item.id
                          ? 'bg-sky-600 text-white font-bold shadow-xs'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5 pt-2 border-t border-slate-200 text-xs text-slate-700">
                <div>
                  <label htmlFor="filter-developer-select" className="block text-xs text-slate-600 mb-1.5 font-semibold">
                    {language === 'ru'
                      ? 'Застройщик (Единый реестр банков):'
                      : 'Accredited Developer:'}
                  </label>
                  <select
                    id="filter-developer-select"
                    value={developer}
                    onChange={(e) => setDeveloper(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-base md:text-xs font-bold text-slate-800 focus:outline-none focus:border-emerald-500"
                  >
                    <option value="all">
                      {language === 'ru'
                        ? `Все застройщики (${accreditedDevs.length || 15} в реестре)`
                        : 'All Developers'}
                    </option>
                    {accreditedDevs.map((dev) => (
                      <option key={dev.id} value={dev.name}>
                        {dev.name} ({language === 'ru' ? 'ИНН' : 'INN'} {dev.inn})
                      </option>
                    ))}
                  </select>
                </div>
                <label className="min-h-[44px] flex items-center space-x-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={aaaDevelopersOnly}
                    onChange={(e) => setAaaDevelopersOnly(e.target.checked)}
                    className="w-4 h-4 rounded text-emerald-600 accent-emerald-600 shrink-0"
                  />
                  <span>{language === 'ru' ? 'Только аккредитованные застройщики AAA' : 'Only AAA Accredited Developers'}</span>
                </label>
                <label className="min-h-[44px] flex items-center space-x-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cessionAssistIncluded}
                    onChange={(e) => setCessionAssistIncluded(e.target.checked)}
                    className="w-4 h-4 rounded text-emerald-600 accent-emerald-600 shrink-0"
                  />
                  <span>{language === 'ru' ? 'Согласование цессии девелопером 0 ₽' : 'Free developer assignment approval'}</span>
                </label>
              </div>
            </div>

            {/* Column 3: Discount & Urgency */}
            <div className="bg-slate-50/80 rounded-2xl p-4 sm:p-5 border border-slate-200/80 space-y-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                {language === 'ru' ? '3. Скидка и параметры выгоды' : '3. Discount & Financial Advantage'}
              </h4>

              <div>
                <span className="block text-xs text-slate-600 mb-2">
                  {language === 'ru' ? 'Минимальная скидка от цены застройщика:' : 'Min developer discount:'}
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[0, 10, 15, 22].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setMinDiscount(d)}
                      className={`min-h-[44px] py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                        minDiscount === d
                          ? 'bg-emerald-600 text-white font-bold shadow-xs'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {d === 0 ? (language === 'ru' ? 'Любая' : 'Any') : language === 'ru' ? `От ${d}%` : `${d}%+`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 text-xs text-slate-700 space-y-2">
                <label className="min-h-[44px] flex items-center space-x-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={urgentOnly}
                    onChange={(e) => setUrgentOnly(e.target.checked)}
                    className="w-4 h-4 rounded text-emerald-600 accent-emerald-600 shrink-0"
                  />
                  <span className="font-semibold text-slate-800">
                    {language === 'ru' ? 'Только срочный выход (максимальный дисконт)' : 'Urgent exits only (max discount)'}
                  </span>
                </label>
                <p className="text-xs text-slate-500 leading-relaxed bg-white p-2.5 rounded-xl border border-slate-200">
                  {language === 'ru'
                    ? 'Способ финансирования (100% кэш или банковская ипотека на остаток ДДУ) моделируется в кредитном калькуляторе карточки лота.'
                    : 'Funding method (100% cash or mortgage on remaining DDU debt) is modeled in the unit credit calculator.'}
                </p>
              </div>
            </div>

          </div>
        </div>

        {/* Sticky Bottom Bar */}
        <div className="shrink-0 border-t border-slate-200 bg-white p-3 md:px-8 md:py-5 flex flex-wrap items-center gap-2 sm:justify-between">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleReset}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 md:border-transparent flex items-center space-x-1.5 text-xs font-bold text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{language === 'ru' ? 'Сбросить' : 'Reset'}</span>
            </button>
            <button
              type="button"
              onClick={handleSaveSubscription}
              className="hidden sm:inline-flex min-h-[44px] px-3 py-2 rounded-xl items-center space-x-1.5 text-xs text-sky-600 hover:text-sky-700 hover:bg-sky-50 font-semibold transition-colors cursor-pointer"
            >
              <Bookmark className="w-3.5 h-3.5" />
              <span>
                {savedNotice
                  ? language === 'ru'
                    ? '✓ Подписка активирована'
                    : '✓ Alert activated'
                  : language === 'ru'
                  ? 'Сохранить подписку'
                  : 'Save search alert'}
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleApply}
            className="min-h-[44px] flex-1 sm:flex-initial px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center space-x-2 cursor-pointer"
          >
            <Check className="w-4 h-4 stroke-[3]" />
            <span>
              {language === 'ru'
                ? `Показать ${lotsCount} ${pluralizeRu(lotsCount, ['объект', 'объекта', 'объектов'])}`
                : `Show ${lotsCount} units`}
            </span>
          </button>
        </div>

      </div>
    </div>
  );
};
