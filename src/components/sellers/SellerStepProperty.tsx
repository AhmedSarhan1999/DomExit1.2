import React from 'react';
import {
  Lock,
  AlertCircle,
  MapPin,
  Compass,
  Train,
  Clock,
  Building2,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Building,
  Home,
  ShieldCheck,
  FileCheck,
} from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';
import {
  RUSSIAN_REGIONS,
  getDistrictsForRegion,
  getRegionByCode,
} from '../../data/russianGeography';
import { formatDeveloperOption, normalizeDeveloperName } from '../../dal/repositories/DevelopersRepository';
import {
  sanitizeDigitsOnly,
  cleanDeveloperName,
  validateDeveloperInn,
  validateTextEntityName,
  validateDduOrLotCode,
} from '../../utils/validators';
import { formatRubles } from '../../utils/formatters';
import { AddressAutocompleteInput } from '../maps/AddressAutocompleteInput';
import { RUSSIAN_BANKS } from '../../data/russianBanks';
import { AccreditedDeveloper, Lot, PropertyDealTrack, RussianCityCode, UserProfile } from '../../types';

export interface SellerStepPropertyProps {
  dealTrack: PropertyDealTrack;
  onDealTrackChange: (track: PropertyDealTrack) => void;
  user: UserProfile | null;
  onOpenAuthModal: () => void;
  step1Error: string | null;
  locationRegion: RussianCityCode;
  onRegionChange: (region: RussianCityCode) => void;
  district: string;
  onDistrictChange: (district: string) => void;
  streetAddress: string;
  onStreetAddressChange: (address: string) => void;
  onSelectAddressDetails: (details: {
    address: string;
    coordinates?: { lat: number; lng: number };
    nearestMetro?: { name: string; lineColor?: string; travelTimeText: string; mode?: 'walk' | 'drive' };
    district?: string;
  }) => void;
  metroName: string;
  onMetroNameChange: (metro: string) => void;
  metroTime: string;
  onMetroTimeChange: (time: string) => void;
  metroTransport: 'walk' | 'transport';
  onMetroTransportChange: (transport: 'walk' | 'transport') => void;
  developerName: string;
  onDeveloperNameChange: (dev: string) => void;
  developerInn: string;
  onDeveloperInnChange: (inn: string) => void;
  isAddingNewDeveloper: boolean;
  onToggleAddingNewDeveloper: () => void;
  accreditedDevelopers: AccreditedDeveloper[];
  complexName: string;
  onComplexNameChange: (complex: string) => void;
  dduCode: string;
  onDduCodeChange: (ddu: string) => void;
  rooms: Lot['rooms'];
  onRoomsChange: (rooms: Lot['rooms']) => void;
  areaM2: string;
  onAreaM2Change: (area: string) => void;
  floor: string;
  onFloorChange: (floor: string) => void;
  totalFloors: string;
  onTotalFloorsChange: (total: string) => void;
  contractPriceStr: string;
  onContractPriceStrChange: (price: string) => void;
  paidAmountStr: string;
  onPaidAmountStrChange: (paid: string) => void;
  todayMarketPriceStr: string;
  onTodayMarketPriceStrChange: (today: string) => void;
  contractPrice: number;
  paidAmount: number;
  financialValidation: {
    valid: boolean;
    paidErrorRu?: string;
    paidErrorEn?: string;
    contractErrorRu?: string;
    contractErrorEn?: string;
  };
  exitRoute: 'ddu_assignment' | 'fast_cash' | 'trade_in_6';
  onExitRouteChange: (route: 'ddu_assignment' | 'fast_cash' | 'trade_in_6') => void;
  usedMatkap: 'no' | 'yes';
  onUsedMatkapChange: (val: 'no' | 'yes') => void;
  ownershipDuration?: 'less_3_5' | 'more_3_5';
  onOwnershipDurationChange?: (val: 'less_3_5' | 'more_3_5') => void;
  secondaryMatkapOrKids?: 'no' | 'yes';
  onSecondaryMatkapOrKidsChange?: (val: 'no' | 'yes') => void;
  registeredTenants?: 'no' | 'yes';
  onRegisteredTenantsChange?: (val: 'no' | 'yes') => void;
  readyPndAndFullPrice?: boolean;
  onReadyPndAndFullPriceChange?: (val: boolean) => void;
  isNegotiable: boolean;
  onIsNegotiableChange: (val: boolean) => void;
  sellerBanks: string[];
  onSellerBanksChange: (banks: string[]) => void;
  agreeTerms: boolean;
  onAgreeTermsChange: (agree: boolean) => void;
  touched: Record<string, boolean>;
  markTouched: (field: string) => void;
  onGoToStep2: () => void;
}

export const SellerStepProperty: React.FC<SellerStepPropertyProps> = ({
  dealTrack,
  onDealTrackChange,
  user,
  onOpenAuthModal,
  step1Error,
  locationRegion,
  onRegionChange,
  district,
  onDistrictChange,
  streetAddress,
  onStreetAddressChange,
  onSelectAddressDetails,
  metroName,
  onMetroNameChange,
  metroTime,
  onMetroTimeChange,
  metroTransport,
  onMetroTransportChange,
  developerName,
  onDeveloperNameChange,
  developerInn,
  onDeveloperInnChange,
  isAddingNewDeveloper,
  onToggleAddingNewDeveloper,
  accreditedDevelopers,
  complexName,
  onComplexNameChange,
  dduCode,
  onDduCodeChange,
  rooms,
  onRoomsChange,
  areaM2,
  onAreaM2Change,
  floor,
  onFloorChange,
  totalFloors,
  onTotalFloorsChange,
  contractPriceStr,
  onContractPriceStrChange,
  paidAmountStr,
  onPaidAmountStrChange,
  todayMarketPriceStr,
  onTodayMarketPriceStrChange,
  contractPrice,
  paidAmount,
  financialValidation,
  exitRoute,
  onExitRouteChange,
  usedMatkap,
  onUsedMatkapChange,
  ownershipDuration = 'more_3_5',
  onOwnershipDurationChange,
  secondaryMatkapOrKids = 'no',
  onSecondaryMatkapOrKidsChange,
  registeredTenants = 'no',
  onRegisteredTenantsChange,
  readyPndAndFullPrice = false,
  onReadyPndAndFullPriceChange,
  isNegotiable,
  onIsNegotiableChange,
  sellerBanks,
  onSellerBanksChange,
  agreeTerms,
  onAgreeTermsChange,
  touched,
  markTouched,
  onGoToStep2,
}) => {
  const { language } = useLanguage();
  const [showAllBanks, setShowAllBanks] = React.useState(false);
  const regionDistricts = getDistrictsForRegion(locationRegion);
  const activeRegionConfig = getRegionByCode(locationRegion);
  const isSecondary = dealTrack === 'secondary_dkp';

  return (
    <div className="min-w-0 space-y-5">
      {!user && (
        <div className="p-4 bg-sky-50 border border-sky-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs animate-fade-in">
          <div className="flex items-center space-x-2.5">
            <Lock className="w-5 h-5 text-sky-600 shrink-0" />
            <div>
              <span className="font-bold text-sky-950 block">Вы оформляете заявку в гостевом режиме</span>
              <span className="text-sky-800 text-xs">Войдите в личный кабинет, чтобы сохранить черновик и отслеживать статус выхода</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined') {
                sessionStorage.setItem('domexit_return_url', '/sellers');
              }
              onOpenAuthModal();
            }}
            className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold shrink-0 transition-colors cursor-pointer text-center"
          >
            Войти / Регистрация
          </button>
        </div>
      )}

      {step1Error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 text-xs font-bold flex items-start space-x-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{step1Error}</span>
        </div>
      )}

      {/* DYNAMIC PROPERTY TYPE & DEAL FORMAT SELECTOR */}
      <div className="p-4 sm:p-5 rounded-2xl bg-white border-2 border-emerald-500/40 shadow-xs space-y-2">
        <label htmlFor="seller-deal-track" className="block text-xs font-black text-slate-900 flex items-center space-x-2">
          {isSecondary ? (
            <Home className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <Building className="w-4 h-4 text-emerald-600 shrink-0" />
          )}
          <span>{language === 'ru' ? 'Тип объекта и формат сделки *' : 'Property Type & Deal Format *'}</span>
        </label>
        <select
          id="seller-deal-track"
          value={dealTrack}
          onChange={(e) => {
            const nextTrack = e.target.value as PropertyDealTrack;
            onDealTrackChange(nextTrack);
            if (nextTrack === 'secondary_dkp' && contractPriceStr && !paidAmountStr) {
              onPaidAmountStrChange(contractPriceStr);
            }
          }}
          className="w-full px-4 py-3 rounded-xl border border-slate-300 bg-slate-50 text-base md:text-sm font-black text-slate-900 focus:outline-none focus:border-emerald-500 focus:bg-white transition-all shadow-inner cursor-pointer"
        >
          <option value="ddu_cession">
            Новостройка — переуступка по ДДУ / рассрочка (214-ФЗ)
          </option>
          <option value="secondary_dkp">
            Вторичное жилье — готовая собственность (ДКП / ГК РФ)
          </option>
        </select>
        <div className="flex items-center gap-2 text-xs text-slate-600 pt-0.5">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>
            {isSecondary
              ? 'Готовая квартира с оформленным правом собственности. Без комиссий с продавца, расчет через безопасный аккредитив Сбербанк/ВТБ.'
              : 'Строящийся дом по 214-ФЗ. Возврат 100% внесенных застройщику средств без штрафов и потери капитала.'}
          </span>
        </div>
      </div>

      {/* Hierarchical Russian Region, District, Address & Metro */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-200">
        <div>
          <label htmlFor="seller-region" className="block text-xs font-bold text-slate-800 mb-1.5 flex items-center space-x-1">
            <MapPin className="w-3.5 h-3.5 text-emerald-600" />
            <span>{language === 'ru' ? 'Город / Субъект РФ *' : 'Region / City *'}</span>
          </label>
          <select
            id="seller-region"
            value={locationRegion}
            onChange={(e) => onRegionChange(e.target.value as RussianCityCode)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-500"
          >
            {RUSSIAN_REGIONS.map((reg) => (
              <option key={reg.code} value={reg.code}>
                {language === 'ru' ? reg.labelRu : reg.labelEn}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="seller-district" className="block text-xs font-bold text-slate-800 mb-1.5">
            {language === 'ru' ? 'Район / Локация *' : 'District *'}
          </label>
          <select
            id="seller-district"
            value={district}
            onChange={(e) => onDistrictChange(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-500"
          >
            {regionDistricts.map((dist) => (
              <option key={dist.nameRu} value={dist.nameRu}>
                {language === 'ru' ? dist.nameRu : dist.nameEn}
              </option>
            ))}
          </select>
        </div>

        {/* Complete Location Address Input with Yandex Suggest & Geocoder */}
        <div className="sm:col-span-2">
          <label htmlFor="seller-street-address" className="block text-xs font-bold text-slate-800 mb-1 flex items-center space-x-1">
            <Compass className="w-3.5 h-3.5 text-emerald-600" />
            <span>{language === 'ru' ? 'Адрес объекта: улица, дом / корпус' : 'Property Address: Street, House / Building'}</span>
          </label>
          <AddressAutocompleteInput
            id="seller-street-address"
            autoComplete="street-address"
            value={streetAddress}
            onChange={onStreetAddressChange}
            onBlur={() => markTouched('streetAddress')}
            cityCode={locationRegion}
            placeholder="Например: Комендантский пр-т, д. 62, к. 1"
            onSelectAddress={onSelectAddressDetails}
          />
        </div>

        {/* Nearest Metro Station */}
        <div>
          <label htmlFor="seller-metro-name" className="block text-xs font-bold text-slate-800 mb-1 flex items-center space-x-1">
            <Train className="w-3.5 h-3.5 text-sky-600" />
            <span>{language === 'ru' ? 'Ближайшая станция метро' : 'Nearest Metro Station'}</span>
          </label>
          <input
            id="seller-metro-name"
            type="text"
            value={metroName}
            onChange={(e) => onMetroNameChange(e.target.value)}
            onBlur={() => markTouched('metroName')}
            placeholder="Например: Комендантский проспект"
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
          />
        </div>

        {/* Travel Time & Mode */}
        <div>
          <label htmlFor="seller-metro-time" className="block text-xs font-bold text-slate-800 mb-1 flex items-center space-x-1">
            <Clock className="w-3.5 h-3.5 text-slate-500" />
            <span>{language === 'ru' ? 'Время и способ до метро' : 'Time & Mode to Metro'}</span>
          </label>
          <div className="flex items-center space-x-2">
            <div className="relative w-1/2">
              <input
                id="seller-metro-time"
                type="text"
                inputMode="numeric"
                value={metroTime}
                onChange={(e) => onMetroTimeChange(sanitizeDigitsOnly(e.target.value, 2))}
                placeholder="10"
                className="w-full px-3 py-2.5 pr-8 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-mono font-bold text-slate-900 placeholder:text-slate-400 text-center focus:outline-none focus:border-emerald-500"
              />
              <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 font-bold">
                мин
              </span>
            </div>
            <div className="w-1/2 flex rounded-xl border border-slate-300 bg-white p-0.5">
              <button
                type="button"
                onClick={() => onMetroTransportChange('walk')}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  metroTransport === 'walk'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Пешком
              </button>
              <button
                type="button"
                onClick={() => onMetroTransportChange('transport')}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  metroTransport === 'transport'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Транспорт
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Developer & Complex Name (Conditional for DDU vs Secondary) */}
      {!isSecondary ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={isAddingNewDeveloper ? 'seller-new-developer-name' : 'seller-developer-select'} className="block text-xs font-bold text-slate-800">
                {language === 'ru' ? 'Застройщик *' : 'Developer *'}
              </label>
              <button
                type="button"
                onClick={onToggleAddingNewDeveloper}
                className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
              >
                {isAddingNewDeveloper
                  ? '← Выбрать из списка застройщиков'
                  : '+ Добавить нового застройщика'}
              </button>
            </div>

            {!isAddingNewDeveloper ? (
              <>
                <select
                  id="seller-developer-select"
                  value={developerName}
                  onChange={(e) => {
                    if (e.target.value === '__ADD_NEW__') {
                      onToggleAddingNewDeveloper();
                    } else {
                      const cleanName = cleanDeveloperName(e.target.value);
                      onDeveloperNameChange(cleanName);
                      const matched = accreditedDevelopers.find(
                        (d) => d.name === e.target.value || cleanDeveloperName(d.name) === cleanName
                      );
                      if (matched?.inn) onDeveloperInnChange(matched.inn);
                    }
                  }}
                  className="w-full px-4 py-3 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-semibold text-slate-900 focus:outline-none focus:border-emerald-500"
                >
                  {accreditedDevelopers.length === 0 ? (
                    <option value="" disabled>
                      -- Нет аккредитованных застройщиков (0) --
                    </option>
                  ) : (
                    accreditedDevelopers.map((d) => (
                      <option key={d.id} value={cleanDeveloperName(d.name)}>
                        {formatDeveloperOption(d)}
                      </option>
                    ))
                  )}
                  <option value="__ADD_NEW__" className="font-bold text-emerald-700 bg-emerald-50">
                    + Добавить нового застройщика
                  </option>
                </select>
                {developerInn && !isAddingNewDeveloper && (
                  <div className="mt-2 flex items-center gap-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 px-3 py-1.5 rounded-xl border border-emerald-200">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>ИНН застройщика: <strong className="font-mono">{developerInn}</strong> (аккредитован, проверен ФНС)</span>
                  </div>
                )}
                {accreditedDevelopers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {activeRegionConfig.majorDevelopers
                      .filter((dev) => accreditedDevelopers.some((a) => cleanDeveloperName(a.name) === cleanDeveloperName(dev)))
                      .slice(0, 4)
                      .map((dev) => {
                        const cleanDev = cleanDeveloperName(dev);
                        return (
                          <button
                            key={dev}
                            type="button"
                            onClick={() => {
                              onDeveloperNameChange(cleanDev);
                              const matched = accreditedDevelopers.find(
                                (d) => cleanDeveloperName(d.name) === cleanDev || normalizeDeveloperName(d.name) === normalizeDeveloperName(dev)
                              );
                              if (matched?.inn) onDeveloperInnChange(matched.inn);
                            }}
                            className={`px-2 py-0.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                              cleanDeveloperName(developerName) === cleanDev
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}
                          >
                            {cleanDev}
                          </button>
                        );
                      })}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-3 bg-amber-50/80 border border-amber-200 rounded-2xl p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-amber-700" />
                    <span>Добавление нового застройщика</span>
                  </span>
                  {accreditedDevelopers.length > 0 && (
                    <button
                      type="button"
                      onClick={onToggleAddingNewDeveloper}
                      className="text-xs font-bold text-amber-800 hover:text-amber-950 underline cursor-pointer"
                    >
                      Выбрать из списка ({accreditedDevelopers.length})
                    </button>
                  )}
                </div>

                <div>
                  <label htmlFor="seller-new-developer-name" className="block text-xs font-bold text-slate-700 mb-1">
                    Наименование нового застройщика *
                  </label>
                  <input
                    id="seller-new-developer-name"
                    autoComplete="organization"
                    data-seller-field="developerName"
                    aria-invalid={Boolean(touched['developerName'] && !validateTextEntityName(developerName, 'Застройщик').valid)}
                    type="text"
                    value={developerName}
                    onChange={(e) => onDeveloperNameChange(e.target.value)}
                    onBlur={() => markTouched('developerName')}
                    placeholder="Например: СК «Северный Горизонт» или А101"
                    className={`w-full px-3.5 py-2.5 rounded-xl border bg-white text-base md:text-sm font-semibold focus:outline-none ${
                      touched['developerName'] && !validateTextEntityName(developerName, 'Застройщик').valid
                        ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                        : 'border-slate-300 focus:border-emerald-500'
                    }`}
                  />
                  {touched['developerName'] && !validateTextEntityName(developerName, 'Застройщик').valid && (
                    <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                      <AlertCircle className="w-3 h-3 shrink-0" />
                      <span>{validateTextEntityName(developerName, 'Застройщик').messageRu}</span>
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="seller-new-developer-inn" className="block text-xs font-bold text-slate-700 mb-1">
                    ИНН застройщика (10 цифр) *
                  </label>
                  <input
                    id="seller-new-developer-inn"
                    data-seller-field="developerInn"
                    aria-invalid={Boolean(touched['developerInn'] && !validateDeveloperInn(developerInn).valid)}
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    value={developerInn}
                    onChange={(e) => onDeveloperInnChange(sanitizeDigitsOnly(e.target.value, 10))}
                    onBlur={() => markTouched('developerInn')}
                    placeholder="Например: 7813654901"
                    className={`w-full px-3.5 py-2.5 rounded-xl border bg-white text-base md:text-sm font-mono font-bold focus:outline-none ${
                      touched['developerInn'] && !validateDeveloperInn(developerInn).valid
                        ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                        : 'border-slate-300 focus:border-emerald-500'
                    }`}
                  />
                  {developerInn.length === 10 && validateDeveloperInn(developerInn).valid && (
                    <p className="text-xs text-emerald-700 mt-1 flex items-center gap-1 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>ИНН застройщика подтвержден (10 цифр, КС верна)</span>
                    </p>
                  )}
                  {touched['developerInn'] && !validateDeveloperInn(developerInn).valid && (
                    <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                      <AlertCircle className="w-3 h-3 shrink-0" />
                      <span>{validateDeveloperInn(developerInn).messageRu}</span>
                    </p>
                  )}
                </div>

                <div className="p-3 bg-white/90 border border-amber-300/80 rounded-xl text-xs text-amber-950 leading-relaxed font-medium">
                  «Заявка на добавление застройщика отправлена администратору платформы. После проверки ИНН застройщик появится в общем списке».
                </div>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="seller-complex-name" className="block text-xs font-bold text-slate-800 mb-1">
              {language === 'ru' ? 'Название Жилого Комплекса *' : 'Residential Complex *'}
            </label>
            <input
              id="seller-complex-name"
              data-seller-field="complexName"
              aria-invalid={Boolean(touched['complexName'] && !validateTextEntityName(complexName, 'Название жилого комплекса').valid)}
              type="text"
              value={complexName}
              onChange={(e) => onComplexNameChange(e.target.value)}
              onBlur={() => markTouched('complexName')}
              placeholder="Например: ЖК «Чистое Небо»"
              className={`w-full px-4 py-3 rounded-xl border text-base md:text-sm font-semibold placeholder:text-slate-400 focus:outline-none ${
                touched['complexName'] && !validateTextEntityName(complexName, 'Название жилого комплекса').valid
                  ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                  : 'border-slate-300 focus:border-emerald-500'
              }`}
            />
            {touched['complexName'] && !validateTextEntityName(complexName, 'Название жилого комплекса').valid && (
              <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                <AlertCircle className="w-3 h-3 shrink-0" />
                <span>{validateTextEntityName(complexName, 'Название жилого комплекса').messageRu}</span>
              </p>
            )}
          </div>
        </div>
      ) : (
        /* Secondary Housing: Developer is not required, Complex is optional/landmark */
        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
          <label htmlFor="seller-complex-name" className="block text-xs font-bold text-slate-800 mb-1">
            {language === 'ru' ? 'ЖК или ориентир (необязательно)' : 'Complex or Landmark (Optional)'}
          </label>
          <input
            id="seller-complex-name"
            type="text"
            value={complexName}
            onChange={(e) => onComplexNameChange(e.target.value)}
            onBlur={() => markTouched('complexName')}
            placeholder="Например: ЖК «Приморский квартал», дом старого фонда или ориентир"
            className="w-full px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-semibold placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
          />
        </div>
      )}

      {/* DDU Number / Cadastral Number + Rooms + Area + Floors */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="col-span-2 sm:col-span-1">
          <label htmlFor="seller-ddu-code" className="block text-xs font-bold text-slate-700 mb-1">
            {isSecondary
              ? 'Кадастровый номер / Право собственности *'
              : language === 'ru'
              ? 'Номер договора ДДУ *'
              : 'DDU Number *'}
          </label>
          <input
            id="seller-ddu-code"
            data-seller-field="dduCode"
            aria-invalid={Boolean(touched['dduCode'] && !validateDduOrLotCode(dduCode, isSecondary).valid)}
            type="text"
            value={dduCode}
            onChange={(e) => onDduCodeChange(e.target.value)}
            onBlur={() => markTouched('dduCode')}
            placeholder={isSecondary ? '78:34:0004123:4567' : 'Например: ДДУ-78/10566'}
            className={`w-full px-3 py-2.5 rounded-xl border text-base md:text-sm font-mono font-bold placeholder:text-slate-400 focus:outline-none ${
              touched['dduCode'] && !validateDduOrLotCode(dduCode, isSecondary).valid
                ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                : 'border-slate-300 focus:border-emerald-500'
            }`}
          />
          {touched['dduCode'] && !validateDduOrLotCode(dduCode, isSecondary).valid && (
            <p className="text-xs text-rose-600 mt-1">
              {validateDduOrLotCode(dduCode, isSecondary).messageRu}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="seller-rooms" className="block text-xs font-bold text-slate-700 mb-1">
            {language === 'ru' ? 'Комнатность' : 'Rooms'}
          </label>
          <select
            id="seller-rooms"
            value={rooms}
            onChange={(e) => onRoomsChange(e.target.value as Lot['rooms'])}
            className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-bold focus:outline-none focus:border-emerald-500"
          >
            <option value="studio">Студия</option>
            <option value="1-room">1-комн.</option>
            <option value="euro">Евро-2 / Евро-3</option>
            <option value="2-room">2-комн.</option>
            <option value="3-room">3-комн.+</option>
          </select>
        </div>

        <div>
          <label htmlFor="seller-area-m2" className="block text-xs font-bold text-slate-700 mb-1">
            {language === 'ru' ? 'Площадь (м²) *' : 'Area (m²) *'}
          </label>
          <input
            id="seller-area-m2"
            data-seller-field="areaM2"
            aria-invalid={Boolean(touched['areaM2'] && (!Number.isFinite(Number(areaM2)) || Number(areaM2) < 16 || Number(areaM2) > 500))}
            type="text"
            inputMode="decimal"
            value={areaM2}
            onChange={(e) =>
              onAreaM2Change(e.target.value.replace(/[^0-9.]/g, '').slice(0, 6))
            }
            onBlur={() => markTouched('areaM2')}
            placeholder="Например: 42.5"
            className={`w-full px-3 py-2.5 rounded-xl border text-base md:text-sm font-mono font-bold placeholder:text-slate-400 focus:outline-none ${
              touched['areaM2'] && (!Number.isFinite(Number(areaM2)) || Number(areaM2) < 16 || Number(areaM2) > 500)
                ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                : 'border-slate-300 focus:border-emerald-500'
            }`}
          />
          {touched['areaM2'] && (!Number.isFinite(Number(areaM2)) || Number(areaM2) < 16 || Number(areaM2) > 500) && (
            <p className="text-xs text-rose-600 mt-1">От 16 до 500 м²</p>
          )}
        </div>

        <div>
          <label htmlFor="seller-floor" className="block text-xs font-bold text-slate-700 mb-1">
            {language === 'ru' ? 'Этаж / Всего' : 'Floor / Total'}
          </label>
          <div className="flex items-center space-x-1">
            <input
              id="seller-floor"
              data-seller-field="floor"
              aria-invalid={Boolean(
                (touched['floor'] || touched['totalFloors']) &&
                (!Number.isInteger(Number(floor)) || Number(floor) < 1 || Number(totalFloors) < Number(floor))
              )}
              type="text"
              inputMode="numeric"
              value={floor}
              onChange={(e) => onFloorChange(sanitizeDigitsOnly(e.target.value, 3))}
              onBlur={() => markTouched('floor')}
              className={`w-1/2 px-2.5 py-2.5 rounded-xl border text-base md:text-sm font-mono font-bold text-center placeholder:text-slate-400 focus:outline-none ${
                (touched['floor'] || touched['totalFloors']) &&
                (!Number.isInteger(Number(floor)) || Number(floor) < 1 || Number(totalFloors) < Number(floor))
                  ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                  : 'border-slate-300 focus:border-emerald-500'
              }`}
              placeholder="9"
            />
            <span className="text-slate-400 font-bold">/</span>
            <input
              id="seller-total-floors"
              aria-label={language === 'ru' ? 'Общая этажность дома' : 'Total building floors'}
              type="text"
              inputMode="numeric"
              value={totalFloors}
              onChange={(e) => onTotalFloorsChange(sanitizeDigitsOnly(e.target.value, 3))}
              onBlur={() => markTouched('totalFloors')}
              className="w-1/2 px-2.5 py-2.5 rounded-xl border border-slate-300 text-base md:text-sm font-mono font-bold text-center placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
              placeholder="24"
            />
          </div>
        </div>
      </div>

      {/* Dynamic Financial Inputs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="seller-contract-price" className="block text-xs font-bold text-slate-800 mb-1">
            {isSecondary
              ? 'Рыночная стоимость аналогов (₽) *'
              : language === 'ru'
              ? 'Полная цена договора ДДУ (₽) *'
              : 'Total DDU Contract Price (₽) *'}
          </label>
          <input
            id="seller-contract-price"
            data-seller-field="contractPrice"
            aria-invalid={Boolean(touched.contractPrice && financialValidation.contractErrorRu)}
            type="text"
            inputMode="numeric"
            value={contractPriceStr}
            placeholder={isSecondary ? 'Например: 11 000 000' : 'Например: 10 500 000'}
            onChange={(e) => {
              const val = sanitizeDigitsOnly(e.target.value, 10);
              onContractPriceStrChange(val);
              if (isSecondary && (!paidAmountStr || paidAmountStr === contractPriceStr)) {
                onPaidAmountStrChange(val);
              }
            }}
            onBlur={() => markTouched('contractPrice')}
            className={`w-full px-4 py-3 rounded-xl border text-base md:text-sm font-mono font-bold placeholder:text-slate-400 placeholder:font-sans placeholder:font-normal focus:outline-none transition-colors ${
              touched.contractPrice && financialValidation.contractErrorRu
                ? 'border-rose-400 bg-rose-50/40 text-slate-900'
                : 'border-slate-300 bg-white text-slate-900 focus:border-emerald-500'
            }`}
          />
          <span className="text-xs text-slate-500 font-mono block mt-1">
            {contractPrice > 0 ? formatRubles(contractPrice) : '—'}
          </span>
        </div>

        <div>
          <div className="flex justify-between items-center mb-1">
            <label htmlFor="seller-paid-amount" className="text-xs font-bold text-slate-800">
              {isSecondary
                ? 'Желаемая цена срочного выхода (₽) *'
                : language === 'ru'
                ? 'Выплачено застройщику (₽) *'
                : 'Paid to Developer (₽) *'}
            </label>
            <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">
              {isSecondary ? 'Срочная выплата' : '2 – 50 млн ₽'}
            </span>
          </div>
          <input
            id="seller-paid-amount"
            data-seller-field="paidAmount"
            aria-invalid={Boolean(touched.paidAmount && financialValidation.paidErrorRu)}
            type="text"
            inputMode="numeric"
            value={paidAmountStr}
            placeholder={isSecondary ? 'Например: 10 200 000' : 'Например: 3 500 000'}
            onChange={(e) => onPaidAmountStrChange(sanitizeDigitsOnly(e.target.value, 10))}
            onBlur={() => markTouched('paidAmount')}
            className={`w-full px-4 py-3 rounded-xl border text-base md:text-sm font-mono font-bold placeholder:text-slate-400 placeholder:font-sans placeholder:font-normal focus:outline-none transition-colors ${
              touched.paidAmount && financialValidation.paidErrorRu
                ? 'border-rose-500 bg-rose-50/40 text-slate-900'
                : 'border-slate-300 bg-white text-slate-900 focus:border-emerald-500'
            }`}
          />
          <span className="text-xs text-emerald-700 font-mono font-bold block mt-1">
            {paidAmount > 0 ? (
              isSecondary ? (
                <>К получению на аккредитив / СБР: {formatRubles(paidAmount)} (0% комиссии с продавца)</>
              ) : (
                <>
                  На руки 100%: {formatRubles(paidAmount)} • Остаток долга:{' '}
                  {contractPrice - paidAmount === 0 ? '0 ₽ (оплачено 100%)' : formatRubles(Math.max(0, contractPrice - paidAmount))}
                </>
              )
            ) : (
              <span className="text-slate-400 font-normal">Сумма к получению на аккредитив</span>
            )}
          </span>
        </div>
      </div>

      {(touched.contractPrice || touched.paidAmount || step1Error) &&
        !financialValidation.valid &&
        (contractPrice > 0 || paidAmount > 0) && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-semibold">
            {language === 'ru'
              ? financialValidation.paidErrorRu || financialValidation.contractErrorRu
              : financialValidation.paidErrorEn || financialValidation.contractErrorEn}
          </div>
        )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="seller-today-price" className="block text-xs font-bold text-slate-800 mb-1">
            {isSecondary
              ? 'Ориентировочная скидка для срочной продажи (₽)'
              : language === 'ru'
              ? 'Текущая цена аналога у застройщика (₽)'
              : 'Current Developer Price (₽)'}
          </label>
          <input
            id="seller-today-price"
            type="text"
            inputMode="numeric"
            value={todayMarketPriceStr}
            placeholder={
              isSecondary
                ? (contractPrice > 0 ? `Дисконт: ${formatRubles(Math.max(0, contractPrice - paidAmount))}` : '0')
                : (contractPrice > 0 ? `Например: ${Math.round(contractPrice * 1.24)}` : 'Например: 13 200 000')
            }
            onChange={(e) =>
              onTodayMarketPriceStrChange(sanitizeDigitsOnly(e.target.value, 10))
            }
            className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-base md:text-sm font-mono font-semibold placeholder:text-slate-400 placeholder:font-sans placeholder:font-normal focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div>
          <label htmlFor="seller-exit-route" className="block text-xs font-bold text-slate-800 mb-1">
            {isSecondary ? 'Формат срочного выхода' : language === 'ru' ? 'Маршрут выхода из ДДУ' : 'Exit Route'}
          </label>
          <select
            id="seller-exit-route"
            value={exitRoute}
            onChange={(e) => onExitRouteChange(e.target.value as any)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base md:text-sm font-bold focus:outline-none focus:border-emerald-500"
          >
            {isSecondary ? (
              <>
                <option value="ddu_assignment">Срочный выход через DomExit (закрытие 7–14 дней, 0% комиссии)</option>
                <option value="fast_cash">Экспресс-выкуп за наличные / СБР (3–5 дней)</option>
                <option value="trade_in_6">Trade-In / Обмен вторички на новостройку</option>
              </>
            ) : (
              <>
                <option value="ddu_assignment">Классическая уступка прав (100% возврат)</option>
                <option value="fast_cash">Срочный выход за 5–7 дней (приоритетный пул)</option>
                <option value="trade_in_6">Обмен / Перевод на Семейную ипотеку 6%</option>
              </>
            )}
          </select>
        </div>
      </div>

      {/* DYNAMIC LEGAL CHECKLIST: DDU Maternal Capital vs Russian Secondary 4-question checklist */}
      {!isSecondary ? (
        /* Maternal Capital Check (Deal-Breaker for DDU) */
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <label className="text-xs font-black text-slate-900 flex items-center gap-1.5">
              <span className="text-rose-600">*</span>
              <span>Использовался ли материнский капитал (Маткапитал) при оплате договора ДДУ?</span>
            </label>
            <span className="text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-200 text-slate-700">
              Маткапитал
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              onClick={() => onUsedMatkapChange('no')}
              className={`px-4 py-3 rounded-xl border text-xs font-bold flex items-center justify-between transition-all cursor-pointer ${
                usedMatkap === 'no'
                  ? 'bg-emerald-50 border-emerald-500 text-emerald-950 ring-2 ring-emerald-500/20 shadow-xs'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2">
                <CheckCircle2 className={`w-4 h-4 ${usedMatkap === 'no' ? 'text-emerald-600' : 'text-slate-400'}`} />
                <span>Нет, не использовался</span>
              </span>
              <span className="text-xs font-semibold text-emerald-700">✓ Подходит для DomExit</span>
            </button>

            <button
              type="button"
              onClick={() => onUsedMatkapChange('yes')}
              className={`px-4 py-3 rounded-xl border text-xs font-bold flex items-center justify-between transition-all cursor-pointer ${
                usedMatkap === 'yes'
                  ? 'bg-rose-50 border-rose-500 text-rose-950 ring-2 ring-rose-500/20 shadow-xs'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className={`w-4 h-4 ${usedMatkap === 'yes' ? 'text-rose-600' : 'text-slate-400'}`} />
                <span>Да, использовался</span>
              </span>
              <span className="text-xs font-semibold text-rose-700">Ограничение платформы</span>
            </button>
          </div>

          {usedMatkap === 'yes' && (
            <div className="p-4 rounded-xl bg-rose-50 border-2 border-rose-300 text-rose-950 space-y-2 animate-fade-in">
              <div className="flex items-center space-x-2 font-bold text-xs text-rose-900">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>Переуступка прав с материнским капиталом не осуществляется</span>
              </div>
              <p className="text-xs text-rose-800 leading-relaxed">
                Переуступка прав по ДДУ с использованием материнского капитала требует предварительного разрешения органов опеки и обязательного выделения долей детям. В целях защиты участников и соблюдения регламента сроков платформа DomExit не принимает такие объекты в работу.
              </p>
            </div>
          )}
        </div>
      ) : (
        /* Secondary Market 4-Question Real Legal Checklist */
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center space-x-2 pb-2 border-b border-slate-200">
            <FileCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <h4 className="text-xs font-black text-slate-900">
              Юридический аудит вторичного жилья (ДКП / Росреестр)
            </h4>
          </div>

          {/* 1. Ownership Duration */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-800 block">
              1. Срок владения квартирой в собственности *
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onOwnershipDurationChange?.('more_3_5')}
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between cursor-pointer transition-all ${
                  ownershipDuration === 'more_3_5'
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-950 ring-2 ring-emerald-500/20'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span>Более 3–5 лет (без налога НДФЛ)</span>
                {ownershipDuration === 'more_3_5' && <span className="text-emerald-700">✓</span>}
              </button>
              <button
                type="button"
                onClick={() => onOwnershipDurationChange?.('less_3_5')}
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between cursor-pointer transition-all ${
                  ownershipDuration === 'less_3_5'
                    ? 'bg-amber-50 border-amber-500 text-amber-950 ring-2 ring-amber-500/20'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span>Менее 3–5 лет (с налогом / зачет)</span>
                {ownershipDuration === 'less_3_5' && <span className="text-amber-700">✓</span>}
              </button>
            </div>
          </div>

          {/* 2. Children / Maternal Capital */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-800 block">
              2. Использовался ли материнский капитал / выделены доли детям? *
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onSecondaryMatkapOrKidsChange?.('no')}
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between cursor-pointer transition-all ${
                  secondaryMatkapOrKids === 'no'
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-950 ring-2 ring-emerald-500/20'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span>Нет, детских долей нет</span>
                {secondaryMatkapOrKids === 'no' && <span className="text-emerald-700">✓</span>}
              </button>
              <button
                type="button"
                onClick={() => onSecondaryMatkapOrKidsChange?.('yes')}
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between cursor-pointer transition-all ${
                  secondaryMatkapOrKids === 'yes'
                    ? 'bg-amber-50 border-amber-500 text-amber-950 ring-2 ring-amber-500/20'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span>Да, есть детские доли / маткапитал</span>
                {secondaryMatkapOrKids === 'yes' && <span className="text-amber-700">⚠</span>}
              </button>
            </div>
            {secondaryMatkapOrKids === 'yes' && (
              <p className="text-xs text-amber-800 bg-amber-50 p-2.5 rounded-xl border border-amber-200">
                Потребуется согласование приказа органов опеки. Сделка проводится через нотариуса и аккредитив.
              </p>
            )}
          </div>

          {/* 3. Registered Tenants (Form 9) */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-800 block">
              3. Зарегистрированные лица (Справка Форма 9) *
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onRegisteredTenantsChange?.('no')}
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between cursor-pointer transition-all ${
                  registeredTenants === 'no'
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-950 ring-2 ring-emerald-500/20'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span>Никто не прописан (свободна)</span>
                {registeredTenants === 'no' && <span className="text-emerald-700">✓</span>}
              </button>
              <button
                type="button"
                onClick={() => onRegisteredTenantsChange?.('yes')}
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between cursor-pointer transition-all ${
                  registeredTenants === 'yes'
                    ? 'bg-amber-50 border-amber-500 text-amber-950 ring-2 ring-amber-500/20'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span>Есть прописанные (выписка до сделки)</span>
                {registeredTenants === 'yes' && <span className="text-amber-700">✓</span>}
              </button>
            </div>
          </div>

          {/* 4. Willingness to provide PND/ND certificates & full price */}
          <div
            className={`pt-1 p-2.5 rounded-xl border transition-colors ${
              touched['readyPndAndFullPrice'] && !readyPndAndFullPrice
                ? 'border-rose-400 bg-rose-50/60'
                : 'border-transparent'
            }`}
          >
            <label className="flex items-start space-x-2.5 cursor-pointer text-xs font-bold text-slate-800">
              <input
                data-seller-field="readyPndAndFullPrice"
                aria-invalid={Boolean(touched['readyPndAndFullPrice'] && !readyPndAndFullPrice)}
                type="checkbox"
                checked={readyPndAndFullPrice}
                onChange={(e) => onReadyPndAndFullPriceChange?.(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-emerald-600 accent-emerald-600"
              />
              <span className="leading-snug">
                Готовность предоставить справки ПНД / НД и указать полную стоимость в договоре купли-продажи (ДКП) *
              </span>
            </label>
          </div>
        </div>
      )}

      {/* Commercial Conditions: Negotiation & Settlement Banks */}
      <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
        <div>
          <label className="text-xs font-black text-slate-900 block mb-1">
            {language === 'ru' ? 'Возможен ли торг по цене выхода?' : 'Is price negotiation allowed?'}
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              onClick={() => onIsNegotiableChange(false)}
              className={`px-4 py-3 rounded-xl border text-xs font-bold flex items-center justify-between transition-all cursor-pointer ${
                !isNegotiable
                  ? 'bg-emerald-50 border-emerald-500 text-emerald-950 ring-2 ring-emerald-500/20 shadow-xs'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span>Нет, цена фиксированная (без торга)</span>
              {!isNegotiable && <span className="text-emerald-700 text-xs">✓</span>}
            </button>

            <button
              type="button"
              onClick={() => onIsNegotiableChange(true)}
              className={`px-4 py-3 rounded-xl border text-xs font-bold flex items-center justify-between transition-all cursor-pointer ${
                isNegotiable
                  ? 'bg-amber-50 border-amber-500 text-amber-950 ring-2 ring-amber-500/20 shadow-xs'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span>Да, возможен торг</span>
              {isNegotiable && <span className="text-amber-700 text-xs font-black">🤝</span>}
            </button>
          </div>
        </div>

        <div>
          <span className="text-xs font-black text-slate-900 block mb-1">
            {language === 'ru'
              ? 'Банки продавца для проведения аккредитивных расчетов'
              : 'Seller Banks for Letter of Credit Settlements'}
          </span>
          <p className="text-xs text-slate-500 mb-2">
            Покупатель сможет выбрать один из этих банков при подаче предложения о покупке:
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(showAllBanks ? RUSSIAN_BANKS : RUSSIAN_BANKS.slice(0, 6)).map((b) => {
              const isSelected = sellerBanks.includes(b.name);
              const bankInputId = `seller-bank-${b.id}`;
              return (
                <label
                  key={b.id}
                  htmlFor={bankInputId}
                  className={`min-h-[44px] flex items-center space-x-2.5 px-3 py-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-emerald-50 border-emerald-500 text-emerald-950 font-bold'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <input
                    id={bankInputId}
                    type="checkbox"
                    checked={isSelected}
                    onChange={(e) => {
                      if (e.target.checked) {
                        onSellerBanksChange([...sellerBanks, b.name]);
                      } else {
                        if (sellerBanks.length <= 1) return;
                        onSellerBanksChange(sellerBanks.filter((n) => n !== b.name));
                      }
                    }}
                    className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4 shrink-0"
                  />
                  <span className="truncate">{b.shortName || b.name}</span>
                </label>
              );
            })}
          </div>
          {RUSSIAN_BANKS.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAllBanks((v) => !v)}
              className="mt-2.5 min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-700 transition-colors cursor-pointer"
            >
              {showAllBanks
                ? 'Свернуть список банков'
                : `Показать все банки (${RUSSIAN_BANKS.length})`}
            </button>
          )}
        </div>
      </div>

      <div
        className={`p-3 rounded-xl border transition-colors ${
          touched['agreeTerms'] && !agreeTerms
            ? 'border-rose-400 bg-rose-50/70'
            : 'border-transparent pt-1'
        }`}
      >
        <label htmlFor="seller-agree-terms" className="flex items-start space-x-3 cursor-pointer text-xs text-slate-700">
          <input
            id="seller-agree-terms"
            data-seller-field="agreeTerms"
            aria-invalid={Boolean(touched['agreeTerms'] && !agreeTerms)}
            type="checkbox"
            checked={agreeTerms}
            onChange={(e) => onAgreeTermsChange(e.target.checked)}
            className="mt-0.5 w-4 h-4 rounded text-emerald-600 accent-emerald-600"
          />
          <span className="leading-snug">
            {isSecondary
              ? 'Согласен на срочную реализацию объекта через платформу DomExit с расчетом через банковский аккредитив / СБР (0% комиссии с продавца).'
              : language === 'ru'
              ? 'Согласен на реализацию лота по цене старого договора ДДУ без наценки (0 ₽ НДФЛ) с расчетом через банковский аккредитив.'
              : 'I agree to sell the lot at original DDU contract price with 0% markup via bank letter of credit.'}
          </span>
        </label>
        {!agreeTerms && (
          <p className="text-xs text-amber-700 font-semibold mt-1.5 pl-7">
            Отметьте это обязательное согласие для перехода к данным продавца.
          </p>
        )}
      </div>

      {step1Error && (
        <div
          role="alert"
          data-testid="step1-error-banner"
          className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 text-xs font-bold flex items-start space-x-2.5"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{step1Error}</span>
        </div>
      )}

      <div className="pt-2">
        <button
          type="button"
          disabled={!isSecondary && usedMatkap === 'yes'}
          onClick={onGoToStep2}
          className={`w-full py-4 rounded-2xl font-bold text-sm shadow-md transition-all flex items-center justify-center space-x-2 ${
            !isSecondary && usedMatkap === 'yes'
              ? 'bg-slate-200 text-slate-400 cursor-not-allowed border border-slate-300 shadow-none'
              : 'bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer'
          }`}
        >
          <span>
            {isSecondary
              ? 'Подтвердить параметры и перейти к данным собственника'
              : language === 'ru'
              ? 'Подтвердить расчет и перейти к данным дольщика'
              : 'Confirm Calculation & Proceed'}
          </span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
