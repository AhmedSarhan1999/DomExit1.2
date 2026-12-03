import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../i18n/LanguageContext';
import { formatRubles } from '../utils/formatters';
import { getStoredReferralCode, setStoredReferralCode } from '../utils/referralTracker';
import { SellerRequestsRepository } from '../dal/repositories/SellerRequestsRepository';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { MarketSettingsRepository } from '../dal/repositories/MarketSettingsRepository';
import { DevelopersRepository } from '../dal/repositories/DevelopersRepository';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { StorageService, isPaymentProofCategory } from '../dal/StorageService';
import { showErrorToast, showSuccessToast } from '../utils/globalToast';
import { validateFileSignature } from '../utils/fileSignatureValidator';
import { DocumentVaultModal } from '../components/documents/DocumentVaultModal';
import {
  getDistrictsForRegion,
  getRegionByCode,
} from '../data/russianGeography';
import {
  cleanDeveloperName,
  formatRussianPhoneInput,
  isValidRussianPhone,
  sanitizeDigitsOnly,
  validateDduOrLotCode,
  validateDeveloperInn,
  validateIndividualInn,
  validateRightHolderInn,
  validateSellerFinancials,
  validateTextEntityName,
} from '../utils/validators';
import {
  isValidInn,
  getInnValidationError,
  withAsyncTimeout,
  ASYNC_NETWORK_TIMEOUT_MESSAGE,
} from '../utils/asyncGuard';
import { useAuth } from '../context/AuthContext';
import { usePublicChannelsStore } from '../stores/usePublicChannelsStore';
import { ConsentState } from '../components/compliance/ConsentCheckboxes';
import { UserConsentsRepository } from '../dal/repositories/UserConsentsRepository';
import { optimizeImageFile } from '../utils/imageOptimizer';
import { AccreditedDeveloper, DocumentCategory, DocumentMetadata, Lot, RussianCityCode, PropertyDealTrack } from '../types';
import { DEFAULT_SETTLEMENT_BANKS } from '../data/russianBanks';
import {
  ShieldCheck,
  CheckCircle2,
  Lock,
  Send,
  Building,
  Home,
  ChevronDown,
} from 'lucide-react';
import { GosuslugiEgrnGuide } from '../components/shared/GosuslugiEgrnGuide';

// Modular Subcomponents
import { SellerStepProperty } from '../components/sellers/SellerStepProperty';
import { SellerLiveAuditCard } from '../components/sellers/SellerLiveAuditCard';
import { SellerStepIdentity } from '../components/sellers/SellerStepIdentity';
import { SellerStepDocuments } from '../components/sellers/SellerStepDocuments';
import { SellerStepConfirmation } from '../components/sellers/SellerStepConfirmation';
import { SellerDemandRadarBanner } from '../components/sellers/SellerDemandRadarBanner';
import { SellerAvmQuickCard } from '../components/sellers/SellerAvmQuickCard';
import { useSeoMeta } from '../hooks/useSeoMeta';
import { useAiFeatureFlags } from '../hooks/useAiFeatureFlags';

export const SellersPage: React.FC = () => {
  const { language } = useLanguage();

  useSeoMeta({
    title:
      language === 'ru'
        ? 'Продавцам ДДУ — Калькулятор возврата 100% капитала | DomExit'
        : 'For DDU Sellers — 100% Capital Return Calculator | DomExit',
    description:
      language === 'ru'
        ? 'Выйдите из рассрочки или договора ДДУ без штрафов застройщика с возвратом 100% вложенных средств (0% комиссии продавцу).'
        : 'Exit a developer installment or DDU contract with 0% seller commission and 100% return of paid-in funds.',
    canonicalPath: '/sellers',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Service',
      name: language === 'ru' ? 'Безопасный выход из ДДУ DomExit' : 'DomExit Safe DDU Exit',
      provider: { '@type': 'Organization', name: 'DomExit' },
    },
  });
  const { user, login, openAuthModal, updateUserProfile } = useAuth();
  const { channels } = usePublicChannelsStore();
  const navigate = useNavigate();
  const { isFeatureEnabled } = useAiFeatureFlags();

  // Wizard Step (1 to 4)
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [draftLotCode, setDraftLotCode] = useState<string>(
    () => `U-${Math.floor(12000 + Math.random() * 87000)}`
  );

  // Geographic & Property Parameters (Phase 1 & 2)
  const [locationRegion, setLocationRegion] = useState<RussianCityCode>('spb');
  const [district, setDistrict] = useState<string>('Приморский район');
  const [streetAddress, setStreetAddress] = useState<string>('');
  const [metroName, setMetroName] = useState<string>('');
  const [metroTime, setMetroTime] = useState<string>('10');
  const [metroTransport, setMetroTransport] = useState<'walk' | 'transport'>('walk');
  const [coordinates, setCoordinates] = useState<{ lat: number; lng: number } | undefined>(undefined);

  // Field interaction tracking
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const markTouched = (field: string) => {
    setTouched((prev) => (prev[field] ? prev : { ...prev, [field]: true }));
  };

  // Double-submit prevention lock
  const submitLockRef = useRef<boolean>(false);

  const [accreditedDevelopers, setAccreditedDevelopers] = useState<AccreditedDeveloper[]>([]);
  const [isAddingNewDeveloper, setIsAddingNewDeveloper] = useState<boolean>(false);
  const [developerName, setDeveloperName] = useState<string>('');
  const [developerInn, setDeveloperInn] = useState<string>('');
  const [complexName, setComplexName] = useState<string>('');
  const [dduCode, setDduCode] = useState<string>('');
  const [rooms, setRooms] = useState<Lot['rooms']>('1-room');
  const [areaM2, setAreaM2] = useState<string>('');
  const [floor, setFloor] = useState<string>('');
  const [totalFloors, setTotalFloors] = useState<string>('');
  const [exitRoute, setExitRoute] = useState<'ddu_assignment' | 'fast_cash' | 'trade_in_6'>(
    'ddu_assignment'
  );
  const [dealTrack, setDealTrack] = useState<PropertyDealTrack>('ddu_cession');

  // Financial Parameters
  const [contractPriceStr, setContractPriceStr] = useState<string>('');
  const [paidAmountStr, setPaidAmountStr] = useState<string>('');
  const [todayMarketPriceStr, setTodayMarketPriceStr] = useState<string>('');
  const [usedMatkap, setUsedMatkap] = useState<'no' | 'yes'>('no');
  const [agreeTerms, setAgreeTerms] = useState<boolean>(false);
  const [penaltyRatePercent, setPenaltyRatePercent] = useState<number>(15);
  const [isNegotiable, setIsNegotiable] = useState<boolean>(false);
  const [sellerBanks, setSellerBanks] = useState<string[]>(DEFAULT_SETTLEMENT_BANKS);

  // Step 2 Seller Identity & Russian Validation (never prefill owner/employee staff accounts)
  const isStaffAccount = user?.role === 'owner' || user?.role === 'employee';
  const [sellerName, setSellerName] = useState<string>(isStaffAccount ? '' : (user?.name || ''));
  const [sellerPhone, setSellerPhone] = useState<string>(
    !isStaffAccount && user?.phone ? formatRussianPhoneInput(user.phone) : '+7 ('
  );
  const [sellerInn, setSellerInn] = useState<string>(isStaffAccount ? '' : (user?.inn || ''));
  const [partnerRefCode, setPartnerRefCode] = useState<string>('');
  const [isPartnerLocked, setIsPartnerLocked] = useState<boolean>(false);
  const [searchParams] = useSearchParams();

  useEffect(() => {
    if (!user || user.role === 'owner' || user.role === 'employee') return;
    if (user.name && !sellerName) setSellerName(user.name);
    if (user.phone && (sellerPhone === '+7 (' || !sellerPhone)) setSellerPhone(formatRussianPhoneInput(user.phone));
    if (user.inn && !sellerInn) setSellerInn(user.inn);
  }, [user]);

  useEffect(() => {
    const refParam = searchParams.get('ref') || searchParams.get('partner');
    if (refParam && refParam.trim()) {
      const cleanRef = refParam.trim().toUpperCase();
      setPartnerRefCode(cleanRef);
      setIsPartnerLocked(true);
      setStoredReferralCode(cleanRef);
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('domexit_partner_ref', cleanRef);
      }
    } else {
      let stored = getStoredReferralCode();
      if (!stored && typeof window !== 'undefined') {
        stored = sessionStorage.getItem('domexit_partner_ref');
      }
      if (stored) {
        setPartnerRefCode(stored);
        setIsPartnerLocked(true);
      }
    }
  }, [searchParams]);

  // Secondary Real Estate Checklist States
  const [ownershipDuration, setOwnershipDuration] = useState<'less_3_5' | 'more_3_5'>('more_3_5');
  const [secondaryMatkapOrKids, setSecondaryMatkapOrKids] = useState<'no' | 'yes'>('no');
  const [registeredTenants, setRegisteredTenants] = useState<'no' | 'yes'>('no');
  const [readyPndAndFullPrice, setReadyPndAndFullPrice] = useState<boolean>(false);

  // Clean scroll-to-top on wizard step transition
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [currentStep]);

  const focusSellerField = (field: string) => {
    if (typeof document === 'undefined') return;
    const selectorMap: Record<string, string> = {
      developerName: '[data-seller-field="developerName"], #seller-developer-select',
      totalFloors: '[data-seller-field="totalFloors"], #seller-total-floors',
      documents: '[data-doc-slot-card="ddu_contract"], [data-doc-slot="ddu_contract"]',
    };
    const selector = selectorMap[field] || `[data-seller-field="${field}"]`;
    const el = document.querySelector<HTMLElement>(selector);
    if (el) {
      if (el.tabIndex < 0 && !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A'].includes(el.tagName)) {
        el.tabIndex = -1;
      }
      el.focus({ preventScroll: true });
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => el.focus({ preventScroll: true }));
      }
    }
  };

  const markAllStep1Touched = () => {
    setTouched((prev) => ({
      ...prev,
      developerName: true,
      developerInn: true,
      complexName: true,
      dduCode: true,
      areaM2: true,
      floor: true,
      totalFloors: true,
      contractPrice: true,
      paidAmount: true,
      readyPndAndFullPrice: true,
      agreeTerms: true,
    }));
  };

  // Validation Error State
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [step3Error, setStep3Error] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // Step 3 Cloud Document Vault & Photos
  const [isVaultOpen, setIsVaultOpen] = useState<boolean>(false);
  const [vaultDocs, setVaultDocs] = useState<DocumentMetadata[]>([]);
  const [uploadingDocSlot, setUploadingDocSlot] = useState<DocumentCategory | null>(null);
  const [slotErrors, setSlotErrors] = useState<Record<string, string>>({});
  const [uploadedPhotos, setUploadedPhotos] = useState<string[]>([]);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState<boolean>(false);
  const [photoNeedsAuth, setPhotoNeedsAuth] = useState<boolean>(false);
  const [consents, setConsents] = useState<ConsentState>({
    pdProcessing: false,
    termsAgreed: false,
    ads: false,
  });

  useEffect(() => {
    if (typeof document === 'undefined' || currentStep !== 3) return;
    const cards = document.querySelectorAll<HTMLElement>('[data-doc-slot-card]');
    cards.forEach((card) => {
      const cat = card.getAttribute('data-doc-slot-card') || '';
      const hasErr = Boolean(
        slotErrors[cat] ||
          (isPaymentProofCategory(cat) && (slotErrors['payment_proof'] || slotErrors['developer_payment_cert']))
      );
      const inputEl = card.querySelector<HTMLElement>('input[data-doc-slot]');
      if (hasErr) {
        card.setAttribute('aria-invalid', 'true');
        if (inputEl) inputEl.setAttribute('aria-invalid', 'true');
      } else {
        card.removeAttribute('aria-invalid');
        if (inputEl) inputEl.removeAttribute('aria-invalid');
      }
    });
  }, [currentStep, slotErrors, step3Error, vaultDocs.length]);

  // Step 4 Created IDs
  const [createdDealId, setCreatedDealId] = useState<string>('');
  const [createdLotCode, setCreatedLotCode] = useState<string>('');
  const [auditExpandedMobile, setAuditExpandedMobile] = useState<boolean>(false);
  const [guaranteesExpandedMobile, setGuaranteesExpandedMobile] = useState<boolean>(false);

  const saveSellerDraft = (stepOverride?: number) => {
    try {
      sessionStorage.setItem(
        'domexit_seller_draft',
        JSON.stringify({
          draftLotCode,
          dealTrack,
          locationRegion,
          district,
          streetAddress,
          metroName,
          metroTime,
          metroTransport,
          developerName,
          developerInn,
          isAddingNewDeveloper,
          complexName,
          dduCode,
          rooms,
          areaM2,
          floor,
          totalFloors,
          contractPriceStr,
          paidAmountStr,
          todayMarketPriceStr,
          exitRoute,
          usedMatkap,
          isNegotiable,
          sellerBanks,
          agreeTerms,
          sellerName,
          sellerPhone,
          sellerInn,
          partnerRefCode,
          currentStep: stepOverride ?? currentStep,
        })
      );
    } catch {
      // ignore storage errors
    }
  };

  // Restore draft from sessionStorage on mount (e.g. after guest auth redirect)
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('domexit_seller_draft');
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d.draftLotCode) setDraftLotCode(d.draftLotCode);
      if (d.dealTrack) setDealTrack(d.dealTrack);
      if (d.locationRegion) setLocationRegion(d.locationRegion);
      if (d.district) setDistrict(d.district);
      if (d.streetAddress !== undefined) setStreetAddress(d.streetAddress);
      if (d.metroName !== undefined) setMetroName(d.metroName);
      if (d.metroTime !== undefined) setMetroTime(d.metroTime);
      if (d.metroTransport) setMetroTransport(d.metroTransport);
      if (d.developerName !== undefined) setDeveloperName(d.developerName);
      if (d.developerInn !== undefined) setDeveloperInn(d.developerInn);
      if (typeof d.isAddingNewDeveloper === 'boolean') setIsAddingNewDeveloper(d.isAddingNewDeveloper);
      if (d.complexName !== undefined) setComplexName(d.complexName);
      if (d.dduCode !== undefined) setDduCode(d.dduCode);
      if (d.rooms) setRooms(d.rooms);
      if (d.areaM2 !== undefined) setAreaM2(d.areaM2);
      if (d.floor !== undefined) setFloor(d.floor);
      if (d.totalFloors !== undefined) setTotalFloors(d.totalFloors);
      if (d.contractPriceStr !== undefined) setContractPriceStr(d.contractPriceStr);
      if (d.paidAmountStr !== undefined) setPaidAmountStr(d.paidAmountStr);
      if (d.todayMarketPriceStr !== undefined) setTodayMarketPriceStr(d.todayMarketPriceStr);
      if (d.exitRoute) setExitRoute(d.exitRoute);
      if (d.usedMatkap) setUsedMatkap(d.usedMatkap);
      if (typeof d.isNegotiable === 'boolean') setIsNegotiable(d.isNegotiable);
      if (Array.isArray(d.sellerBanks) && d.sellerBanks.length > 0) setSellerBanks(d.sellerBanks);
      if (typeof d.agreeTerms === 'boolean') setAgreeTerms(d.agreeTerms);
      if (d.sellerName !== undefined) setSellerName(d.sellerName);
      if (d.sellerPhone !== undefined) setSellerPhone(d.sellerPhone);
      if (d.sellerInn !== undefined) setSellerInn(d.sellerInn);
      if (d.partnerRefCode !== undefined) setPartnerRefCode(d.partnerRefCode);
      if (typeof d.currentStep === 'number' && d.currentStep >= 1 && d.currentStep <= 3) {
        setCurrentStep(d.currentStep);
      }
    } catch {
      // ignore invalid draft JSON
    }
  }, []);

  useEffect(() => {
    MarketSettingsRepository.getSettings().then((s) => {
      if (s?.developerPenaltyPercent) setPenaltyRatePercent(s.developerPenaltyPercent);
    });
    const loadDevs = () => {
      DevelopersRepository.getAllDevelopers().then((rawDevs) => {
        const devs = rawDevs.filter((d) => d.isActive !== false);
        setAccreditedDevelopers(devs);
        if (devs.length === 0) {
          setIsAddingNewDeveloper(true);
          setDeveloperName('');
          setDeveloperInn('');
        } else if (devs.length > 0 && !developerName) {
          setDeveloperName(devs[0].name);
          setDeveloperInn(devs[0].inn || '');
        }
      });
    };
    loadDevs();
    const unsub = DatabaseGateway.subscribe((col) => {
      if (!col || col === 'developers') loadDevs();
    });
    return () => unsub();
  }, []);

  const activeRegionConfig = getRegionByCode(locationRegion);

  const handleRegionChange = (newRegionCode: RussianCityCode) => {
    setLocationRegion(newRegionCode);
    const districts = getDistrictsForRegion(newRegionCode);
    if (districts.length > 0) {
      setDistrict(districts[0].nameRu);
    }
    const reg = getRegionByCode(newRegionCode);
    if (reg.majorDevelopers.length > 0) {
      setDeveloperName(reg.majorDevelopers[0]);
    }
  };

  const contractPrice = Number(contractPriceStr) || 0;
  const paidAmount = Number(paidAmountStr) || 0;
  const todayMarketPrice = Number(todayMarketPriceStr) || Math.round(contractPrice * 1.24);

  const isSecondary = dealTrack === 'secondary_dkp';
  const financialValidation = validateSellerFinancials(paidAmount, contractPrice, isSecondary);
  const devPenalty = isSecondary ? Math.round(contractPrice * 0.08) : Math.round(contractPrice * (penaltyRatePercent / 100));
  const cleanReturnDomExit = paidAmount;
  const netFamilyBenefit = devPenalty;

  const clientCode = user?.clientCode || (user?.id ? `DEX-${user.id.slice(-6)}` : `DEX-${String(Date.now()).slice(-6)}`);
  const currentUid = user?.id || '';

  const handleGoToStep2 = async () => {
    setStep1Error(null);

    if (!isSecondary) {
      const cleanDev = cleanDeveloperName(developerName);
      const devCheck = validateTextEntityName(cleanDev, 'Наименование застройщика');
      if (!devCheck.valid) {
        markAllStep1Touched();
        setStep1Error(language === 'ru' ? devCheck.messageRu! : devCheck.messageEn!);
        focusSellerField('developerName');
        return;
      }

      let effectiveDevInn = developerInn;
      if (!isAddingNewDeveloper) {
        const matched = accreditedDevelopers.find(
          (d) => cleanDeveloperName(d.name) === cleanDev || d.name === developerName
        );
        if (matched?.inn) {
          effectiveDevInn = matched.inn;
          if (developerInn !== matched.inn) {
            setDeveloperInn(matched.inn);
          }
        }
      }

      const devInnCheck = validateDeveloperInn(effectiveDevInn);
      if (!devInnCheck.valid) {
        markAllStep1Touched();
        setStep1Error(language === 'ru' ? devInnCheck.messageRu! : devInnCheck.messageEn!);
        focusSellerField('developerInn');
        return;
      }

      const complexCheck = validateTextEntityName(complexName, 'Название жилого комплекса');
      if (!complexCheck.valid) {
        markAllStep1Touched();
        setStep1Error(language === 'ru' ? complexCheck.messageRu! : complexCheck.messageEn!);
        focusSellerField('complexName');
        return;
      }

      if (usedMatkap === 'yes') {
        markAllStep1Touched();
        setStep1Error(
          language === 'ru'
            ? 'Объекты с использованием материнского капитала требуют предварительного разрешения органов опеки и не принимаются на платформу DomExit.'
            : 'Units bought with maternity capital require guardianship approval and are not accepted on DomExit.'
        );
        return;
      }
    } else {
      if (!complexName.trim()) {
        setComplexName(streetAddress.trim() ? `Объект: ${streetAddress.trim()}` : 'Вторичное жилье');
      }
      if (!developerName.trim()) {
        setDeveloperName('Собственник / Вторичный фонд');
      }
    }

    const dduCheck = validateDduOrLotCode(dduCode, isSecondary);
    if (!dduCheck.valid) {
      markAllStep1Touched();
      setStep1Error(
        isSecondary
          ? (language === 'ru'
              ? 'Укажите кадастровый номер или номер права собственности (например: 78:34:0004123:4567).'
              : 'Enter a valid cadastral number or ownership title (e.g. 78:34:0004123:4567).')
          : (language === 'ru' ? dduCheck.messageRu! : dduCheck.messageEn!)
      );
      focusSellerField('dduCode');
      return;
    }

    const parsedArea = Number(areaM2);
    const parsedFloor = Number(floor);
    const parsedTotalFloors = Number(totalFloors);

    if (!Number.isFinite(parsedArea) || parsedArea < 16 || parsedArea > 500) {
      markAllStep1Touched();
      setStep1Error(
        language === 'ru'
          ? 'Укажите корректную площадь квартиры (от 16 до 500 м²).'
          : 'Please enter a valid apartment area (16–500 m²).'
      );
      focusSellerField('areaM2');
      return;
    }

    if (
      !Number.isInteger(parsedFloor) ||
      !Number.isInteger(parsedTotalFloors) ||
      parsedFloor < 1 ||
      parsedTotalFloors < parsedFloor ||
      parsedTotalFloors > 110
    ) {
      markAllStep1Touched();
      setStep1Error(
        language === 'ru'
          ? 'Проверьте корректность этажа и общей этажности корпуса (этаж не может превышать этажность дома).'
          : 'Floor must be between 1 and total building floors.'
      );
      const focusFloorField =
        Number.isInteger(parsedFloor) && parsedFloor >= 1 && (!Number.isInteger(parsedTotalFloors) || parsedTotalFloors < parsedFloor || parsedTotalFloors > 110)
          ? 'totalFloors'
          : 'floor';
      focusSellerField(focusFloorField);
      return;
    }

    if (!financialValidation.valid) {
      markAllStep1Touched();
      setStep1Error(
        language === 'ru'
          ? financialValidation.paidErrorRu || financialValidation.contractErrorRu!
          : financialValidation.paidErrorEn || financialValidation.contractErrorEn!
      );
      focusSellerField(financialValidation.contractErrorRu ? 'contractPrice' : 'paidAmount');
      return;
    }

    if (isSecondary && !readyPndAndFullPrice) {
      markAllStep1Touched();
      setStep1Error(
        language === 'ru'
          ? 'Для вторичного жилья подтвердите готовность предоставить справки ПНД/НД и указать полную стоимость в ДКП.'
          : 'For secondary properties, confirm readiness to provide PND/ND certificates and state the full price in the SPA.'
      );
      focusSellerField('readyPndAndFullPrice');
      return;
    }

    if (!agreeTerms) {
      markAllStep1Touched();
      setStep1Error(
        isSecondary
          ? (language === 'ru'
              ? 'Для продолжения подтвердите согласие на срочную реализацию объекта через платформу DomExit с расчетом через аккредитив / СБР.'
              : 'Please agree to terms for secondary exit via bank settlement.')
          : (language === 'ru'
              ? 'Для продолжения подтвердите согласие на реализацию объекта по цене договора ДДУ без наценки.'
              : 'Please agree to sell at the original DDU contract price.')
      );
      focusSellerField('agreeTerms');
      return;
    }

    setCurrentStep(2);
  };

  const handleGoToStep3 = async () => {
    setStep2Error(null);

    const nameCheck = validateTextEntityName(sellerName, 'ФИО дольщика');
    const phoneValid = isValidRussianPhone(sellerPhone);
    const rightHolderCheck = validateRightHolderInn(sellerInn, false);

    if (!nameCheck.valid || !phoneValid || !rightHolderCheck.valid) {
      setTouched((prev) => ({
        ...prev,
        sellerName: true,
        sellerPhone: true,
        sellerInn: true,
      }));

      if (!nameCheck.valid) {
        setStep2Error(language === 'ru' ? nameCheck.messageRu! : nameCheck.messageEn!);
        focusSellerField('sellerName');
      } else if (!phoneValid) {
        setStep2Error(
          language === 'ru'
            ? 'Введите корректный телефон РФ в формате +7 (XXX) XXX-XX-XX (без фиктивных кодов 000 и повторяющихся цифр).'
            : 'Phone must match Russian standard: +7 (XXX) XXX-XX-XX.'
        );
        focusSellerField('sellerPhone');
      } else {
        setStep2Error(language === 'ru' ? rightHolderCheck.messageRu! : rightHolderCheck.messageEn!);
        focusSellerField('sellerInn');
      }
      return;
    }

    if (user && !isStaffAccount && !user.inn && sellerInn.trim() && updateUserProfile) {
      updateUserProfile({ inn: sellerInn.trim() }).catch((err) =>
        console.warn('[SellersPage] Non-fatal auto-save INN to profile:', err)
      );
    }

    const existingDocs = await StorageService.getDocumentsByEntity('lot', draftLotCode);
    setVaultDocs(existingDocs);
    setCurrentStep(3);
  };

  const handleUploadSlotDocument = async (
    file: File,
    category: DocumentCategory,
    categoryLabelRu: string
  ) => {
    const normalizedCategory: DocumentCategory = isPaymentProofCategory(category)
      ? 'developer_payment_cert'
      : category;

    setStep3Error(null);
    setSlotErrors((prev) => {
      const next = { ...prev };
      delete next[category];
      delete next[normalizedCategory];
      if (isPaymentProofCategory(category)) {
        delete next['payment_proof'];
        delete next['developer_payment_cert'];
      }
      return next;
    });
    setPhotoNeedsAuth(false);

    if (!user) {
      saveSellerDraft(3);
      const authMsg =
        language === 'ru'
          ? 'Войдите в аккаунт для защищённой загрузки документов.'
          : 'Sign in to securely upload documents.';
      setPhotoNeedsAuth(true);
      setStep3Error(authMsg);
      setSlotErrors((prev) => ({ ...prev, [category]: authMsg, [normalizedCategory]: authMsg }));
      showErrorToast(authMsg);
      openAuthModal(authMsg);
      return;
    }

    setUploadingDocSlot(category);
    try {
      const uploadedDoc = await StorageService.uploadDocument({
        file,
        uploadedByUid: user.id || 'usr-seller',
        clientCode: user.clientCode || '',
        entityType: 'lot',
        entityId: draftLotCode,
        isDraft: true,
        category: normalizedCategory,
        docCategory: normalizedCategory,
        categoryLabelRu,
      });
      setVaultDocs((prev) => {
        const filtered = prev.filter((d) => {
          if (d.id === uploadedDoc.id) return false;
          if (d.status === 'rejected') return true;
          const dCat = d.docCategory || d.category;
          if (dCat === category) return false;
          if (isPaymentProofCategory(category) && isPaymentProofCategory(dCat)) return false;
          return true;
        });
        return [...filtered, uploadedDoc];
      });
      showSuccessToast(
        language === 'ru' ? `Документ «${file.name}» загружен` : `Document "${file.name}" uploaded`
      );
    } catch (err: any) {
      console.error('[SellersPage] Failed to upload slot document:', err);
      const status = err?.status || err?.statusCode;
      const isAuthErr = status === 401 || String(err?.message || '').includes('авторизац');
      const authMsg =
        language === 'ru'
          ? 'Войдите в аккаунт для защищённой загрузки документов.'
          : 'Sign in to securely upload documents.';
      const msg = isAuthErr
        ? authMsg
        : showErrorToast(err, language === 'ru' ? 'Ошибка загрузки документа в хранилище' : 'Document upload failed');
      if (isAuthErr) {
        setPhotoNeedsAuth(true);
        showErrorToast(msg);
      }
      setStep3Error(msg);
      setSlotErrors((prev) => ({ ...prev, [category]: msg }));
    } finally {
      setUploadingDocSlot(null);
    }
  };

  const handleAddCustomPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files[0]) {
      const file = files[0];
      setStep3Error(null);
      setPhotoNeedsAuth(false);

      if (!user) {
        saveSellerDraft(3);
        const authMsg =
          language === 'ru'
            ? 'Войдите в аккаунт для защищённой загрузки фото и документов.'
            : 'Sign in to securely upload photos and documents.';
        setPhotoNeedsAuth(true);
        setStep3Error(authMsg);
        openAuthModal(authMsg);
        return;
      }

      setIsUploadingPhoto(true);
      try {
        const sig = await validateFileSignature(file);
        if (!sig.valid) {
          throw new Error(sig.error || 'Файл поврежден или имеет недопустимую бинарную сигнатуру.');
        }
        const isPdf =
          sig.detectedType === 'application/pdf' ||
          file.type === 'application/pdf' ||
          file.name.toLowerCase().endsWith('.pdf');
        if (isPdf) {
          const uploadedDoc = await StorageService.uploadDocument({
            file,
            uploadedByUid: user.id || 'usr-seller',
            clientCode: user.clientCode || '',
            entityType: 'lot',
            entityId: draftLotCode,
            isDraft: true,
            category: 'additional',
            categoryLabelRu: 'Планировка / дополнительный документ (PDF)',
          });
          setVaultDocs((prev) =>
            prev.some((d) => d.id === uploadedDoc.id) ? prev : [...prev, uploadedDoc]
          );
        } else {
          const optimized = await optimizeImageFile(file);
          const { publicUrl } = await StorageService.uploadPhoto({
            file: optimized,
            fileName: optimized.name,
            lotCode: draftLotCode,
            isDraft: true,
            contentType: optimized.type || 'image/webp',
            purpose: 'lot_photo',
            category: 'public_photos',
          });
          setUploadedPhotos((prev) => [...prev, publicUrl]);
        }
      } catch (err: any) {
        console.error('[SellersPage] Failed to upload photo to S3:', err);
        const status = err?.status || err?.statusCode;
        if (status === 401 || String(err?.message || '').includes('авторизац')) {
          setPhotoNeedsAuth(true);
          setStep3Error('Войдите в аккаунт для защищённой загрузки фото и документов.');
        } else {
          setStep3Error(err?.message || 'Сбой загрузки фото в облако S3. Проверьте формат файла и повторите попытку.');
        }
      } finally {
        setIsUploadingPhoto(false);
        e.target.value = '';
      }
    }
  };

  const handleSubmitFinal = async () => {
    setStep3Error(null);
    if (submitLockRef.current || isSubmitting) {
      return;
    }
    if (usedMatkap === 'yes') {
      setStep3Error(
        language === 'ru'
          ? 'Отправка заявки заблокирована: переуступка прав по ДДУ с использованием материнского капитала не поддерживается.'
          : 'Submission blocked: maternity capital exits are not accepted.'
      );
      return;
    }

    if (vaultDocs.length === 0) {
      const missingDocMsg =
        language === 'ru'
          ? 'Загрузите обязательный документ (Скан договора ДДУ / Справку об оплате) в хранилище документов перед отправкой.'
          : 'Please upload at least your DDU scan in the Document Vault before submitting.';
      setStep3Error(missingDocMsg);
      setSlotErrors(
        isSecondary
          ? { ddu_contract: missingDocMsg, additional: missingDocMsg }
          : {
              ddu_contract: missingDocMsg,
              payment_proof: missingDocMsg,
              developer_payment_cert: missingDocMsg,
            }
      );
      focusSellerField('documents');
      return;
    }

    if (!consents.pdProcessing || !consents.termsAgreed) {
      setStep3Error(
        language === 'ru'
          ? 'Пожалуйста, подтвердите согласие на обработку персональных данных и согласие с условиями сервиса перед отправкой.'
          : 'Please accept personal data processing and terms of service before submitting.'
      );
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      await withAsyncTimeout(
        (async () => {
          const activeUser = user
            ? user
            : await login({
                name: sellerName.trim(),
                phone: sellerPhone,
                roles: ['seller', 'buyer'],
                activeRole: 'seller',
              });

          const effectiveDeveloper = isSecondary
            ? (developerName.trim() || 'Собственник / Вторичный фонд')
            : cleanDeveloperName(developerName.trim());
          const effectiveComplex = isSecondary
            ? (complexName.trim() || (streetAddress.trim() ? `Объект: ${streetAddress.trim()}` : 'Вторичное жилье'))
            : complexName.trim();

          const result = await SellerRequestsRepository.submitSellerRequest({
            uid: activeUser.id,
            clientCode: activeUser.clientCode,
            draftLotCode,
            sellerName: sellerName.trim(),
            sellerPhone,
            sellerInn: sellerInn.trim(),
            city: locationRegion,
            district,
            streetAddress: streetAddress.trim() || undefined,
            metroName: metroName.trim() || undefined,
            metroTime: metroTime ? Number(metroTime) || 10 : undefined,
            metroTransport,
            coordinates,
            todayDeveloperPrice: todayMarketPrice > 0 ? todayMarketPrice : undefined,
            complexName: effectiveComplex,
            developer: effectiveDeveloper,
            developerInn: developerInn.trim() || undefined,
            dduNumber: dduCode.trim(),
            areaM2: Number(areaM2),
            rooms,
            floor: Number(floor),
            totalFloors: Number(totalFloors),
            contractPriceRub: contractPrice,
            paidAmountRub: isSecondary ? (paidAmount || contractPrice) : paidAmount,
            dealTrack,
            exitRoute,
            isNegotiable,
            sellerBanks,
            documentIds: vaultDocs.map((d) => d.id),
            photos: uploadedPhotos,
            sellerUploadedPhotos: uploadedPhotos,
            matCapitalUsed: !isSecondary ? false : secondaryMatkapOrKids === 'yes',
            referredByPartnerCode: partnerRefCode.trim() || undefined,
            idempotencyKey: `seller-${draftLotCode}-${activeUser.id}`,
          });

          if (!isSecondary && isAddingNewDeveloper) {
            try {
              await DevelopersRepository.createAccreditationRequest({
                developerName: cleanDeveloperName(developerName.trim()),
                developerInn: developerInn.trim() || '7700000000',
                lotId: result.lot.id,
                lotCode: result.lot.lotCode,
                complexName: complexName.trim(),
                city: locationRegion,
                district,
                contractPriceRub: contractPrice,
                sellerName: sellerName.trim(),
                sellerClientCode: activeUser.clientCode || (activeUser.id ? `DEX-${activeUser.id.slice(-6)}` : `DEX-${String(Date.now()).slice(-6)}`),
                documentIds: vaultDocs.map((d) => d.id),
              });
            } catch (devErr) {
              console.warn('[SellersPage] Non-fatal developer accreditation submit:', devErr);
            }
          }

          if (!isStaffAccount) {
            await login({
              ...activeUser,
              name: sellerName.trim(),
              phone: sellerPhone,
              inn: activeUser.inn || sellerInn.trim() || undefined,
              roles: activeUser.roles.includes('seller')
                ? activeUser.roles
                : [...activeUser.roles, 'seller'],
              activeRole: 'seller',
              activeDealId: result.dealId,
            });
          }

          try {
            await UserConsentsRepository.recordConsent({
              userId: activeUser.id,
              phone: sellerPhone,
              email: activeUser.email,
              consents,
              context: 'seller_wizard_submission',
            });
          } catch (consentErr) {
            console.warn('[SellersPage] Non-fatal consent record notice:', consentErr);
          }

          try {
            sessionStorage.removeItem('domexit_seller_draft');
          } catch {}

          setCreatedDealId(result.dealId);
          setCreatedLotCode(result.lot.lotCode);
          setCurrentStep(4);
          if (typeof window !== 'undefined') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        })(),
        15000
      );
    } catch (err: any) {
      setStep3Error(err?.message || ASYNC_NETWORK_TIMEOUT_MESSAGE);
    } finally {
      setIsSubmitting(false);
      submitLockRef.current = false;
    }
  };

  return (
    <div className={`flex flex-col min-h-screen bg-slate-50 ${currentStep === 1 ? 'pb-20 md:pb-0' : ''}`}>
      {/* 1. Header & 4 Guarantee Badges (collapsed on Step 4 confirmation screen) */}
      {currentStep !== 4 && (
      <section className="bg-white text-slate-900 pt-10 pb-12 border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
          <div className="space-y-2 max-w-3xl">
            <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>
                {language === 'ru'
                  ? 'Экспресс-аудит договоров цессии и рассрочки • 7 регионов РФ'
                  : 'Express Assignment Audit • 7 Russian Regions'}
              </span>
            </span>
            <h1 className="text-2xl sm:text-4xl font-black text-slate-900 tracking-tight">
              {language === 'ru'
                ? 'Хотите выйти из договора ДДУ? Рассчитаем всё с точностью до рубля'
                : 'Want to Exit DDU Contract? We Calculate Everything to the Exact Ruble'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600">
              {language === 'ru'
                ? 'Верните 100% внесенных денег наличными через банковский аккредитив без удержания штрафа девелопера (10%–15%) и без уплаты НДФЛ.'
                : 'Recover 100% of deposited cash via bank letter of credit without 10%-15% developer penalty and 0% personal income tax.'}
            </p>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 text-xs">
            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs">
              <span className="font-bold text-slate-900 block">
                {language === 'ru' ? '100% ВОЗВРАТ' : '100% RETURN'}
              </span>
              <span className="text-xs text-slate-500">
                {language === 'ru' ? 'Без скрытых комиссий' : 'Zero hidden fees'}
              </span>
            </div>
            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs">
              <span className="font-bold text-slate-900 block">
                {language === 'ru' ? '0 ₽ НДФЛ*' : '0 ₽ Income Tax*'}
              </span>
              <span className="text-xs text-slate-500 block">
                {language === 'ru' ? 'Уступка по цене ДДУ без наценки' : 'Assignment at DDU price (0% markup)'}
              </span>
              <span className="text-xs text-slate-400 leading-tight block mt-1">
                {language === 'ru'
                  ? '* При уступке по цене, не превышающей цену ДДУ (ст. 220 НК РФ); не является индивидуальной налоговой консультацией.'
                  : '* When assigned at or below original DDU price (Art. 220 Tax Code RF); not individual tax advice.'}
              </span>
            </div>
            <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs">
              <span className="font-bold text-slate-900 block">
                {language === 'ru' ? '7–14 ДНЕЙ' : '7–14 DAYS'}
              </span>
              <span className="text-xs text-slate-500">
                {language === 'ru' ? 'Электронная регистрация Росреестра' : 'Electronic Rosreestr registration'}
              </span>
            </div>
            <div className="bg-emerald-50 text-emerald-950 p-3.5 rounded-xl font-bold border border-emerald-300 shadow-xs">
              <span className="font-black text-emerald-800 block">
                {language === 'ru' ? 'ГАРАНТИЯ 0%:' : '0% GUARANTEE:'}
              </span>
              <span className="text-xs text-emerald-700 leading-tight block">
                {language === 'ru'
                  ? '100% бесплатно продавцу — комиссию 2.5% платит покупатель'
                  : '100% free for seller — buyer pays the 2.5% platform fee'}
              </span>
            </div>
          </div>
        </div>
      </section>
      )}

      {/* 2. Interactive 4-Step Operational Wizard */}
      <section className="py-12 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 w-full">
        <div className="bg-white rounded-3xl border border-slate-200 shadow-xl p-6 sm:p-8 space-y-8">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-500 uppercase tracking-wider flex-wrap">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span
                  data-testid="seller-step-badge"
                  className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 font-black text-xs normal-case tracking-normal"
                >
                  {language === 'ru' ? `Шаг ${currentStep} из 4` : `Step ${currentStep} of 4`}
                </span>
                <span>
                  {language === 'ru'
                    ? currentStep === 1
                      ? 'География, параметры объекта ДДУ и финансовый расчет'
                      : currentStep === 2
                      ? 'Верификация дольщика (ФИО, телефон РФ, ИНН)'
                      : currentStep === 3
                      ? 'Защищенное хранилище документов сделки'
                      : 'Заявка зарегистрирована в реестре сделок'
                    : currentStep === 1
                    ? 'Location, DDU unit details & financial calculation'
                    : currentStep === 2
                    ? 'Seller verification (Full name, Phone, INN)'
                    : currentStep === 3
                    ? 'Protected deal document vault'
                    : 'Request registered in deal registry'}
                </span>
              </div>
              <span className="text-emerald-600 font-extrabold">{currentStep * 25}%</span>
            </div>

            <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
              <div
                className="bg-emerald-500 h-full transition-all duration-500"
                style={{ width: `${currentStep * 25}%` }}
              />
            </div>

            <div className="flex items-center justify-between flex-wrap gap-2 p-3 bg-sky-50 border border-sky-200 rounded-xl text-xs text-sky-900">
              <div className="flex items-center space-x-2">
                <Lock className="w-4 h-4 text-sky-600 shrink-0" />
                <span>
                  {language === 'ru'
                    ? 'Конфиденциальный сервис платформы. Точный этаж и номер квартиры маскируются в публичном каталоге.'
                    : 'Confidential service. Exact floor and apartment number are masked in the public catalog.'}
                </span>
              </div>
              <span className="font-mono font-bold text-indigo-800 bg-white px-2.5 py-0.5 rounded border border-sky-200">
                {currentStep === 4 && createdLotCode
                  ? (language === 'ru' ? `Лот #${createdLotCode}` : `Lot #${createdLotCode}`)
                  : (language === 'ru' ? 'Черновик заявки' : 'Application Draft')}
              </span>
            </div>
          </div>

          {/* STEP 1: Geography, Property Details & Financial Truth Validation */}
          {currentStep === 1 && (
            <div className="flex flex-col lg:flex-row lg:items-start gap-6 xl:gap-8 w-full">
              <div className="w-full lg:flex-1 min-w-0">
                {/* Real-time Liquidity Demand Radar Banner */}
                <div className="mb-4">
                  <SellerDemandRadarBanner
                    city={locationRegion}
                    priceRub={Number(contractPriceStr || 0)}
                    dealTrack={dealTrack}
                  />
                </div>

                {partnerRefCode && (
                  <div className="mb-4 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-950 text-xs font-bold flex items-center space-x-2.5 animate-fade-in shadow-xs">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      {language === 'ru' ? 'Приглашение аккредитованного партнёра:' : 'Accredited partner referral:'}{' '}
                      <strong>{partnerRefCode}</strong>
                    </span>
                  </div>
                )}

                <SellerStepProperty
                  dealTrack={dealTrack}
                  onDealTrackChange={setDealTrack}
                  ownershipDuration={ownershipDuration}
                  onOwnershipDurationChange={setOwnershipDuration}
                  secondaryMatkapOrKids={secondaryMatkapOrKids}
                  onSecondaryMatkapOrKidsChange={setSecondaryMatkapOrKids}
                  registeredTenants={registeredTenants}
                  onRegisteredTenantsChange={setRegisteredTenants}
                  readyPndAndFullPrice={readyPndAndFullPrice}
                  onReadyPndAndFullPriceChange={setReadyPndAndFullPrice}
                  user={user}
                  onOpenAuthModal={() => {
                    saveSellerDraft(1);
                    openAuthModal(
                      language === 'ru'
                        ? 'Авторизуйтесь в личном кабинете для подачи заявки на выход из ДДУ'
                        : 'Sign in to submit your DDU exit request'
                    );
                  }}
                  step1Error={step1Error}
                  locationRegion={locationRegion}
                  onRegionChange={handleRegionChange}
                  district={district}
                  onDistrictChange={setDistrict}
                  streetAddress={streetAddress}
                  onStreetAddressChange={setStreetAddress}
                  onSelectAddressDetails={(details) => {
                    setStreetAddress(details.address);
                    if (details.coordinates) setCoordinates(details.coordinates);
                    if (details.nearestMetro) {
                      setMetroName(details.nearestMetro.name);
                      const travelMatch = details.nearestMetro.travelTimeText.match(/^(\d+)/);
                      if (travelMatch) setMetroTime(travelMatch[1]);
                      setMetroTransport(details.nearestMetro.mode === 'drive' ? 'transport' : 'walk');
                    }
                    if (details.district) {
                      const regionDistricts = getDistrictsForRegion(locationRegion);
                      const matchedDist = regionDistricts.find(
                        (d) =>
                          d.nameRu.toLowerCase().includes(details.district!.toLowerCase()) ||
                          details.district!.toLowerCase().includes(d.nameRu.toLowerCase())
                      );
                      if (matchedDist) setDistrict(matchedDist.nameRu);
                    }
                  }}
                  metroName={metroName}
                  onMetroNameChange={setMetroName}
                  metroTime={metroTime}
                  onMetroTimeChange={setMetroTime}
                  metroTransport={metroTransport}
                  onMetroTransportChange={setMetroTransport}
                  developerName={developerName}
                  onDeveloperNameChange={setDeveloperName}
                  developerInn={developerInn}
                  onDeveloperInnChange={setDeveloperInn}
                  isAddingNewDeveloper={isAddingNewDeveloper}
                  onToggleAddingNewDeveloper={() => {
                    if (!isAddingNewDeveloper) {
                      setIsAddingNewDeveloper(true);
                      setDeveloperName('');
                      setDeveloperInn('');
                    } else {
                      setIsAddingNewDeveloper(false);
                      setDeveloperName(accreditedDevelopers[0]?.name || 'Сетл Групп');
                      setDeveloperInn(accreditedDevelopers[0]?.inn || '7810245481');
                    }
                  }}
                  accreditedDevelopers={accreditedDevelopers}
                  complexName={complexName}
                  onComplexNameChange={setComplexName}
                  dduCode={dduCode}
                  onDduCodeChange={setDduCode}
                  rooms={rooms}
                  onRoomsChange={setRooms}
                  areaM2={areaM2}
                  onAreaM2Change={setAreaM2}
                  floor={floor}
                  onFloorChange={setFloor}
                  totalFloors={totalFloors}
                  onTotalFloorsChange={setTotalFloors}
                  contractPriceStr={contractPriceStr}
                  onContractPriceStrChange={setContractPriceStr}
                  paidAmountStr={paidAmountStr}
                  onPaidAmountStrChange={setPaidAmountStr}
                  todayMarketPriceStr={todayMarketPriceStr}
                  onTodayMarketPriceStrChange={setTodayMarketPriceStr}
                  contractPrice={contractPrice}
                  paidAmount={paidAmount}
                  financialValidation={financialValidation}
                  exitRoute={exitRoute}
                  onExitRouteChange={setExitRoute}
                  usedMatkap={usedMatkap}
                  onUsedMatkapChange={setUsedMatkap}
                  isNegotiable={isNegotiable}
                  onIsNegotiableChange={setIsNegotiable}
                  sellerBanks={sellerBanks}
                  onSellerBanksChange={setSellerBanks}
                  agreeTerms={agreeTerms}
                  onAgreeTermsChange={setAgreeTerms}
                  touched={touched}
                  markTouched={markTouched}
                  onGoToStep2={handleGoToStep2}
                />
              </div>

              <div className="w-full lg:w-[380px] xl:w-[420px] lg:shrink-0 lg:sticky lg:top-24">
                <button
                  type="button"
                  onClick={() => setAuditExpandedMobile((v) => !v)}
                  aria-expanded={auditExpandedMobile}
                  className="md:hidden w-full min-h-[44px] flex items-center justify-between px-4 py-3 rounded-2xl bg-slate-100 border border-slate-200 text-xs font-black text-slate-900 mb-3 cursor-pointer"
                >
                  <span>
                    {language === 'ru'
                      ? 'Сравнительный финансовый аудит и AVM-оценка'
                      : 'Comparative Financial Audit & AVM Valuation'}
                  </span>
                  <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform ${auditExpandedMobile ? 'rotate-180' : ''}`} />
                </button>

                <div className={auditExpandedMobile ? 'block' : 'hidden md:block'}>
                  <SellerLiveAuditCard
                    dealTrack={dealTrack}
                    contractPrice={contractPrice}
                    paidAmount={paidAmount}
                    todayMarketPrice={todayMarketPrice}
                    penaltyRatePercent={penaltyRatePercent}
                    activeRegionConfig={activeRegionConfig}
                    district={district}
                    cleanReturnDomExit={cleanReturnDomExit}
                    devPenalty={devPenalty}
                    netFamilyBenefit={netFamilyBenefit}
                  />

                  {isFeatureEnabled('avmValuation') && (
                    <SellerAvmQuickCard
                      complexName={complexName}
                      developerName={developerName}
                      region={locationRegion}
                      areaSqm={Number(areaM2) || 0}
                      dduFullPriceRub={contractPrice}
                      paidToDeveloperRub={paidAmount}
                      todayMarketPrice={todayMarketPrice}
                    />
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Strict Seller Contact & ИНН Validation */}
          {currentStep === 2 && (
            <SellerStepIdentity
              dealTrack={dealTrack}
              sellerName={sellerName}
              onSellerNameChange={setSellerName}
              sellerPhone={sellerPhone}
              onSellerPhoneChange={setSellerPhone}
              sellerInn={sellerInn}
              onSellerInnChange={setSellerInn}
              partnerRefCode={partnerRefCode}
              onPartnerRefCodeChange={setPartnerRefCode}
              isPartnerLocked={isPartnerLocked}
              step2Error={step2Error}
              touched={touched}
              markTouched={markTouched}
              onBackToStep1={() => setCurrentStep(1)}
              onGoToStep3={handleGoToStep3}
            />
          )}

          {/* STEP 3: Production-Ready Cloud Document Vault */}
          {currentStep === 3 && (
            <>
              {photoNeedsAuth && !user && (
                <div className="mb-4 p-4 rounded-2xl bg-amber-50 border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
                  <span className="font-bold">
                    {language === 'ru'
                      ? 'Войдите в аккаунт для защищённой загрузки фото и документов (введённые данные сохранены).'
                      : 'Sign in to securely upload photos and documents (your entered data is saved).'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      openAuthModal(
                        language === 'ru'
                          ? 'Войдите в аккаунт для защищённой загрузки фото и документов'
                          : 'Sign in to securely upload photos and documents'
                      )
                    }
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black shrink-0 cursor-pointer"
                  >
                    {language === 'ru' ? 'Войти и продолжить' : 'Sign In & Continue'}
                  </button>
                </div>
              )}
              <SellerStepDocuments
              dealTrack={dealTrack}
              draftLotCode={draftLotCode}
              step3Error={step3Error}
              vaultDocs={vaultDocs}
              onOpenVault={() => setIsVaultOpen(true)}
              uploadingDocSlot={uploadingDocSlot}
              slotErrors={slotErrors}
              onUploadSlotDocument={handleUploadSlotDocument}
              uploadedPhotos={uploadedPhotos}
              isUploadingPhoto={isUploadingPhoto}
              onAddCustomPhoto={handleAddCustomPhoto}
              onRemovePhoto={(index) => setUploadedPhotos((prev) => prev.filter((_, i) => i !== index))}
              consents={consents}
              onConsentsChange={setConsents}
              isSubmitting={isSubmitting}
              usedMatkap={usedMatkap}
              onBackToStep2={() => setCurrentStep(2)}
              onSubmitFinal={handleSubmitFinal}
            />
            </>
          )}

          {/* STEP 4: Live Confirmation */}
          {currentStep === 4 && (
            <SellerStepConfirmation
              createdDealId={createdDealId}
              createdLotCode={createdLotCode}
              cleanReturnDomExit={cleanReturnDomExit}
              activeRegionConfig={activeRegionConfig}
              complexName={complexName}
              district={district}
              sellerName={sellerName}
              sellerInn={sellerInn}
              vaultDocsCount={vaultDocs.length}
              onOpenSellerPortal={() => navigate('/portal?tab=seller')}
              onOpenTracker={(dealId) => navigate(`/client/tracker/${dealId}`)}
              onResetNewCalculation={() => {
                try {
                  sessionStorage.removeItem('domexit_seller_draft');
                } catch {}
                setDraftLotCode(`U-${Math.floor(12000 + Math.random() * 87000)}`);
                setVaultDocs([]);
                setCurrentStep(1);
              }}
            />
          )}
        </div>
      </section>

      {/* 3. Bottom 3 Guarantee Cards & Telegram Banner */}
      <section className="py-12 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6 sm:space-y-8">
        <button
          type="button"
          onClick={() => setGuaranteesExpandedMobile((v) => !v)}
          aria-expanded={guaranteesExpandedMobile}
          className="md:hidden w-full min-h-[44px] flex items-center justify-between px-4 py-3 rounded-2xl bg-white border border-slate-200 text-xs font-black text-slate-900 shadow-xs cursor-pointer"
        >
          <span>
            {language === 'ru'
              ? 'Юридические гарантии сделки DomExit (3 пункта)'
              : 'DomExit Deal Legal Guarantees (3 items)'}
          </span>
          <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform ${guaranteesExpandedMobile ? 'rotate-180' : ''}`} />
        </button>

        <div className={`${guaranteesExpandedMobile ? 'grid' : 'hidden md:grid'} grid-cols-1 md:grid-cols-3 gap-6`}>
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
            <ShieldCheck className="w-6 h-6 text-emerald-600" />
            <h2 className="font-bold text-sm text-slate-900">
              {language === 'ru' ? 'Государственная регистрация' : 'State Registration'}
            </h2>
            <p className="text-xs text-slate-600">
              {language === 'ru'
                ? 'Сделка и уступка прав регистрируются в Росреестре с полной юридической защитой участников.'
                : 'The assignment deal is registered in Rosreestr with full legal protection for all parties.'}
            </p>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
            <CheckCircle2 className="w-6 h-6 text-emerald-600" />
            <h2 className="font-bold text-sm text-slate-900">
              {language === 'ru' ? 'Сбербанк / ВТБ аккредитив' : 'Sberbank / VTB Letter of Credit'}
            </h2>
            <p className="text-xs text-slate-600">
              {language === 'ru'
                ? 'Деньги депонируются покупателем до подписания договора и выплачиваются продавцу автоматически.'
                : 'Funds are deposited by the buyer prior to signing and released to the seller automatically.'}
            </p>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
            <Lock className="w-6 h-6 text-emerald-600" />
            <h2 className="font-bold text-sm text-slate-900">
              {language === 'ru' ? '0 ₽ комиссий с продавца' : '0 ₽ Seller Commission'}
            </h2>
            <p className="text-xs text-slate-600">
              {language === 'ru'
                ? 'Все расходы по юридическому оформлению и вознаграждению сервиса несет покупатель.'
                : 'All legal processing and platform service fees are covered by the buyer.'}
            </p>
          </div>
        </div>

        <div className="bg-gradient-to-r from-sky-50 via-teal-50 to-emerald-50 border border-sky-200 text-slate-900 rounded-3xl p-6 sm:p-8 flex flex-col sm:flex-row items-center justify-between gap-6 shadow-sm">
          <div className="space-y-1 text-center sm:text-left">
            <h2 className="text-lg font-bold text-slate-900">
              {language === 'ru' ? 'Сложная ситуация с ДДУ?' : 'Complex DDU Situation?'}
            </h2>
            <p className="text-xs text-slate-600 max-w-lg">
              {language === 'ru'
                ? 'Использован материнский капитал, есть просроченный платеж или застройщик отказывает в уступке? Дежурный юрист решит вопрос индивидуально.'
                : 'Maternity capital used, overdue installment, or developer refusing assignment? Our duty lawyer will review your case individually.'}
            </p>
          </div>
          <a
            href={channels.telegramBotUrl || channels.telegramChannelUrl}
            target="_blank"
            rel="noreferrer"
            className="min-h-[44px] px-5 py-3 rounded-xl bg-sky-500 hover:bg-sky-600 text-white font-bold text-xs shadow-md transition-all flex items-center space-x-2 shrink-0"
          >
            <Send className="w-4 h-4" />
            <span>{language === 'ru' ? 'Консультация в Telegram' : 'Telegram Consultation'}</span>
          </a>
        </div>
      </section>

      {/* Mobile Step 1 Sticky Live Summary Strip (<md) */}
      {currentStep === 1 && (
        <div className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 px-4 py-2.5 md:hidden shadow-[0_-4px_20px_rgba(15,23,42,0.08)]">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 text-xs">
            <div className="min-w-0">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500 block leading-none">
                {language === 'ru' ? 'Возврат 100%' : '100% Return'}
              </span>
              <span className="text-sm font-black text-emerald-700 font-mono whitespace-nowrap">
                {paidAmount > 0 && (contractPrice <= 0 || paidAmount <= contractPrice)
                  ? formatRubles(cleanReturnDomExit)
                  : '—'}
              </span>
            </div>
            <div className="text-right min-w-0">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500 block leading-none">
                {isSecondary
                  ? language === 'ru' ? 'Комиссия' : 'Fee'
                  : language === 'ru' ? 'Экономия на штрафе' : 'Penalty Saved'}
              </span>
              <span className="text-sm font-black text-slate-950 font-mono whitespace-nowrap">
                {!isSecondary
                  ? contractPrice > 0
                    ? `+${formatRubles(netFamilyBenefit)}`
                    : '—'
                  : '0\u00A0₽'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Production-Ready Cloud Document Vault Modal */}
      <DocumentVaultModal
        isOpen={isVaultOpen}
        onClose={() => setIsVaultOpen(false)}
        entityType="lot"
        entityId={draftLotCode}
        isDraft={true}
        entityTitle={`${complexName} (${developerName})`}
        uploadedByUid={currentUid}
        clientCode={clientCode}
        mode="seller"
        canUpload={true}
        canReview={false}
        onDocumentsChanged={(docs) => setVaultDocs(docs)}
      />
    </div>
  );
};
