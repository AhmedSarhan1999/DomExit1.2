import React, { useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  Users,
  Handshake,
  Award,
  CheckCircle,
  DollarSign,
  ShieldCheck,
  ArrowRight,
  Building2,
  AlertCircle,
} from 'lucide-react';
import { PartnersRepository } from '../dal/repositories/PartnersRepository';
import { useLanguage } from '../i18n/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { RUSSIAN_REGIONS } from '../data/russianGeography';
import {
  formatRussianPhoneInput,
  isValidRussianPhone,
  sanitizeDigitsOnly,
  validateRussianInn,
  validateTextEntityName,
} from '../utils/validators';
import { RussianCityCode } from '../types';
import { showErrorToast } from '../utils/globalToast';
import { useMarketSettings } from '../utils/useMarketSettings';
import { useSeoMeta } from '../hooks/useSeoMeta';

export const PartnersPublicPage: React.FC = () => {
  const { language } = useLanguage();
  const { user, login } = useAuth();

  useSeoMeta({
    title:
      language === 'ru'
        ? 'Партнёрам B2B — Вознаграждение 30 000 ₽ за закрытый лот | DomExit'
        : 'B2B Partners — Fixed 30,000 RUB Reward per Closed Exit | DomExit',
    description:
      language === 'ru'
        ? 'Партнерская программа DomExit для ипотечных брокеров, юристов и агентств недвижимости: передавайте сложные кейсы ДДУ и получайте 30 000 ₽ за закрытую сделку.'
        : 'DomExit B2B partner program for brokers and real estate lawyers: refer DDU exit cases and earn a fixed 30,000 RUB bonus.',
    canonicalPath: '/partners',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: language === 'ru' ? 'Партнёрская программа DomExit B2B' : 'DomExit B2B Partner Program',
      url: 'https://domexit.ru/partners',
    },
  });
  const marketSettings = useMarketSettings();
  const cbrRateLabel = Number.isFinite(Number(marketSettings?.cbrKeyRatePercent))
    ? `${Number(marketSettings.cbrKeyRatePercent)}%`
    : 'ЦБ РФ';
  const buyerCommissionLabel = Number.isFinite(Number(marketSettings?.buyerCommissionPercent))
    ? `${Number(marketSettings.buyerCommissionPercent)}%`
    : '2.5%';

  const [fullName, setFullName] = useState(user?.name || '');
  const [phone, setPhone] = useState(user?.phone ? formatRussianPhoneInput(user.phone) : '+7 (');
  const [email, setEmail] = useState(user?.email || '');
  const [organization, setOrganization] = useState('');
  const [inn, setInn] = useState('');
  const [city, setCity] = useState<RussianCityCode>('spb');
  const [category, setCategory] = useState<
    'developer_cancellation' | 'mortgage_broker' | 'lawyer' | 'trade_in_developer'
  >('mortgage_broker');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef<boolean>(false);
  const fullNameInputRef = useRef<HTMLInputElement>(null);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const innInputRef = useRef<HTMLInputElement>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'fullName' | 'phone' | 'email' | 'inn', string>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [assignedCode, setAssignedCode] = useState<string | null>(null);

  const focusField = (field: 'fullName' | 'phone' | 'email' | 'inn') => {
    const refMap = {
      fullName: fullNameInputRef,
      phone: phoneInputRef,
      email: emailInputRef,
      inn: innInputRef,
    };
    const el = refMap[field].current;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => el.focus(), 120);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isSubmitting) {
      return;
    }
    setErrorMsg(null);
    const nextErrors: Partial<Record<'fullName' | 'phone' | 'email' | 'inn', string>> = {};
    let firstInvalid: 'fullName' | 'phone' | 'email' | 'inn' | null = null;

    const nameCheck = validateTextEntityName(fullName, 'ФИО партнера');
    if (!nameCheck.valid) {
      nextErrors.fullName = nameCheck.messageRu || 'Укажите корректное ФИО партнера.';
      firstInvalid = firstInvalid || 'fullName';
    }

    if (!isValidRussianPhone(phone)) {
      nextErrors.phone = 'Введите номер телефона РФ в стандарте +7 (XXX) XXX-XX-XX.';
      firstInvalid = firstInvalid || 'phone';
    }

    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      nextErrors.email = 'Укажите корректный рабочий email для уведомлений и доступа.';
      firstInvalid = firstInvalid || 'email';
    }

    if (inn.trim().length > 0) {
      const innCheck = validateRussianInn(inn);
      if (!innCheck.valid) {
        nextErrors.inn = innCheck.messageRu || 'Некорректный ИНН (10 или 12 цифр).';
        firstInvalid = firstInvalid || 'inn';
      }
    }

    setFieldErrors(nextErrors);
    if (firstInvalid) {
      setErrorMsg(nextErrors[firstInvalid] || 'Проверьте выделенные поля формы.');
      focusField(firstInvalid);
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      let activeUser = user;
      if (!activeUser) {
        activeUser = await login({
          name: fullName.trim(),
          phone,
          email: email.trim().toLowerCase() || undefined,
          role: 'buyer',
        });
      }

      const idempotencyKey = `partner-${activeUser.id}-${Date.now()}`;
      const partnerSpecialization =
        category === 'developer_cancellation'
          ? 'Отдел расторжений застройщика'
          : category === 'mortgage_broker'
          ? 'Ипотечный брокер'
          : category === 'lawyer'
          ? 'Юрист по недвижимости'
          : 'Менеджер Trade-in';
      const partner = await PartnersRepository.add(
        {
          uid: activeUser.id,
          userId: activeUser.id,
          clientCode: activeUser.clientCode,
          name: fullName.trim(),
          email: (email || activeUser.email || '').trim().toLowerCase() || undefined,
          organization: organization.trim() || 'Независимый партнер DomExit',
          inn: inn.trim() || undefined,
          city,
          partnerType: partnerSpecialization,
          specialization: partnerSpecialization,
          category,
          phone,
        } as any,
        { idempotencyKey }
      );

      setAssignedCode(partner.referralCode);
      setSubmitted(true);
    } catch (err: any) {
      console.error('Failed to submit partner application:', err);
      const msg = showErrorToast(
        err,
        'Ошибка отправки заявки на партнерство. Пожалуйста, проверьте правильность введенных данных.'
      );
      setErrorMsg(msg);
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="py-12 px-4 sm:px-6 lg:px-8 max-w-6xl mx-auto w-full space-y-12">
      
      {/* Hero Section */}
      <div className="bg-gradient-to-br from-white via-slate-50 to-emerald-50/40 text-slate-900 border border-slate-200/90 rounded-3xl p-8 sm:p-12 shadow-sm relative overflow-hidden">
        <div className="max-w-2xl space-y-4">
          <span className="inline-flex items-center gap-2 px-3 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full text-xs font-bold uppercase tracking-wider">
            <Handshake className="w-3.5 h-3.5" />
            {language === 'ru' ? 'Партнерская программа DomExit B2B' : 'DomExit Partner Program'}
          </span>

          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black tracking-tight leading-tight text-slate-900">
            {language === 'ru'
              ? 'Фиксированное вознаграждение 30 000 ₽ за каждый переданный ДДУ'
              : 'Fixed 30,000 ₽ Reward for Every Referred DDU Contract'}
          </h1>

          <p className="text-slate-600 text-sm sm:text-base leading-relaxed">
            {language === 'ru'
              ? 'Для менеджеров отделов расторжений застройщиков, ипотечных центров, агентств недвижимости и юристов в 7 регионах РФ. Помогите клиенту сохранить 100% капитала и получите фиксированное вознаграждение после регистрации в Росреестре и раскрытия аккредитива.'
              : 'For developer cancellation managers, mortgage centers, real estate agencies, and attorneys across 7 Russian regions. Help your client preserve 100% of capital and earn a fixed 30,000 ₽ reward upon closing.'}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-8 pt-8 border-t border-slate-200">
          <div>
            <span className="text-xs text-slate-500">
              {language === 'ru' ? 'Вознаграждение партнера' : 'Partner Reward'}
            </span>
            <div className="text-2xl font-black text-emerald-600 mt-0.5">30 000 ₽</div>
            <span className="text-xs text-slate-500">
              {language === 'ru' ? 'Фиксированно за закрытый лот' : 'Fixed per closed deal'}
            </span>
          </div>
          <div>
            <span className="text-xs text-slate-500">
              {language === 'ru' ? 'Срок закрытия сделки' : 'Closing Window'}
            </span>
            <div className="text-2xl font-black text-slate-900 mt-0.5">
              {language === 'ru' ? '7–14 дней' : '7–14 days'}
            </div>
            <span className="text-xs text-slate-500">
              {language === 'ru' ? 'Прямой пул покупателей' : 'Verified buyer pool'}
            </span>
          </div>
          <div>
            <span className="text-xs text-slate-500">
              {language === 'ru' ? 'Условия комиссий' : 'Commission Terms'}
            </span>
            <div className="text-2xl font-black text-emerald-600 mt-0.5">
              {language === 'ru' ? '0% / 2.5%' : '0% / 2.5%'}
            </div>
            <span className="text-xs text-slate-500">
              {language === 'ru'
                ? `0% для продавца, ${buyerCommissionLabel} для покупателя при успешном закрытии`
                : `0% for seller, ${buyerCommissionLabel} for buyer on closing`}
            </span>
          </div>
          <div>
            <span className="text-xs text-slate-500">
              {language === 'ru' ? 'Безопасность' : 'Escrow Security'}
            </span>
            <div className="text-2xl font-black text-slate-900 mt-0.5">
              {language === 'ru' ? 'Эскроу' : 'Escrow'}
            </div>
            <span className="text-xs text-slate-500">
              {language === 'ru' ? 'Сбербанк / ВТБ' : 'Sberbank / VTB'}
            </span>
          </div>
        </div>
      </div>

      {/* 2-Column: Benefits on Left, Registration Form on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        
        {/* Left Column: Benefits (7 cols) */}
        <div className="lg:col-span-7 space-y-6">
          <h2 className="text-2xl font-bold text-slate-900">
            {language === 'ru' ? 'Кому подходит партнерство с DomExit?' : 'Who is DomExit Partnership For?'}
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
              <div className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center">
                <Building2 className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-slate-900 text-sm">Менеджерам застройщиков</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Клиент хочет расторгнуть ДДУ? Сохраните баланс эскроу застройщика и передайте лот на чистую переуступку с переводом долга.
              </p>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
              <div className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center">
                <Users className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-slate-900 text-sm">
                {language === 'ru' ? 'Ипотечным брокерам' : 'Mortgage Brokers'}
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                {language === 'ru'
                  ? `Помогите клиенту, получившему отказ банка по ПДН или при высокой ключевой ставке ${cbrRateLabel}, вернуть 100% внесенных средств.`
                  : `Help clients facing high CBR key rates (${cbrRateLabel}) or DTI refusals recover 100% of their paid capital.`}
              </p>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
              <div className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-slate-900 text-sm">
                {language === 'ru' ? 'Юристам и адвокатам' : 'Attorneys & Legal Counsel'}
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                {language === 'ru'
                  ? 'Обеспечьте доверителю защиту от исполнительных производств и штрафов девелопера через согласованную уступку прав.'
                  : 'Protect clients from enforcement proceedings and developer penalties via approved assignment.'}
              </p>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-2">
              <div className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center">
                <DollarSign className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-slate-900 text-sm">
                {language === 'ru' ? 'Риелторам и агентствам' : 'Real Estate Agencies'}
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                {language === 'ru'
                  ? 'Переуступки с траншевой ипотекой или рассрочкой мы упаковываем, проверяем по 5 разделам правового аудита и реализуем за 7–14 дней.'
                  : 'We package installment assignments, run 5 legal audit axes, and close within 7–14 days.'}
              </p>
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
              Прозрачный антифрод-регламент выплат
            </h3>
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">1</span>
                <p className="text-xs text-slate-600">
                  <strong className="text-slate-900">Фиксация по ID клиента (DEX-XXXXXX):</strong> Передайте клиента через Кабинет Партнера. У дольщика включается 7-дневное окно загрузки ДДУ.
                </p>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">2</span>
                <p className="text-xs text-slate-600">
                  <strong className="text-slate-900">Аудит и матчмейкинг:</strong> Юристы DomExit проверяют объект и закрепляют проверенного покупателя. Статус сделки виден в вашем кабинете онлайн.
                </p>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">3</span>
                <p className="text-xs text-slate-600">
                  <strong className="text-slate-900">Гарантированная выплата:</strong> В день регистрации уступки в Росреестре и раскрытия аккредитива ваше вознаграждение перечисляется по реквизитам ИП/СЗ/ООО.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Registration Card (5 cols) */}
        <div className="lg:col-span-5">
          <div className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-xl space-y-6">
            
            {!submitted ? (
              <>
                <div className="border-b border-slate-100 pb-4">
                  <h2 className="text-xl font-bold text-slate-900">
                    {language === 'ru' ? 'Аккредитация партнера B2B' : 'Register as Lead Partner'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Заявка поступает напрямую в панель Владельца платформы
                  </p>
                </div>

                {errorMsg && (
                  <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                )}

                <form onSubmit={handleSubmit} noValidate className="space-y-4">
                  <div>
                    <label htmlFor="partner-full-name" className="block text-xs font-bold text-slate-700 mb-1">
                      Ваше ФИО *
                    </label>
                    <input
                      id="partner-full-name"
                      autoComplete="name"
                      ref={fullNameInputRef}
                      type="text"
                      aria-invalid={Boolean(fieldErrors.fullName)}
                      placeholder="Лебедев Константин Игоревич"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (fieldErrors.fullName) setFieldErrors((prev) => ({ ...prev, fullName: undefined }));
                      }}
                      className={`w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border rounded-xl text-base sm:text-sm focus:outline-none ${
                        fieldErrors.fullName
                          ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                          : 'border-slate-200 focus:border-emerald-500'
                      }`}
                    />
                    {fieldErrors.fullName && (
                      <p className="text-xs text-rose-600 font-semibold mt-1">{fieldErrors.fullName}</p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="partner-phone" className="block text-xs font-bold text-slate-700 mb-1">
                      Номер телефона РФ (+7) *
                    </label>
                    <input
                      id="partner-phone"
                      autoComplete="tel"
                      ref={phoneInputRef}
                      type="tel"
                      aria-invalid={Boolean(fieldErrors.phone)}
                      placeholder="+7 (921) 345-67-89"
                      value={phone}
                      onChange={(e) => {
                        setPhone(formatRussianPhoneInput(e.target.value));
                        if (fieldErrors.phone) setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                      }}
                      className={`w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border rounded-xl text-base sm:text-sm font-mono focus:outline-none ${
                        fieldErrors.phone
                          ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                          : 'border-slate-200 focus:border-emerald-500'
                      }`}
                    />
                    {fieldErrors.phone && (
                      <p className="text-xs text-rose-600 font-semibold mt-1">{fieldErrors.phone}</p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="partner-email" className="block text-xs font-bold text-slate-700 mb-1">
                      Email для уведомлений и доступа *
                    </label>
                    <input
                      id="partner-email"
                      autoComplete="email"
                      ref={emailInputRef}
                      type="email"
                      aria-invalid={Boolean(fieldErrors.email)}
                      placeholder="partner@agency.ru"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
                      }}
                      className={`w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border rounded-xl text-base sm:text-sm focus:outline-none ${
                        fieldErrors.email
                          ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                          : 'border-slate-200 focus:border-emerald-500'
                      }`}
                    />
                    {fieldErrors.email && (
                      <p className="text-xs text-rose-600 font-semibold mt-1">{fieldErrors.email}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="partner-city" className="block text-xs font-bold text-slate-700 mb-1">
                        Регион работы *
                      </label>
                      <select
                        id="partner-city"
                        value={city}
                        onChange={(e) => setCity(e.target.value as RussianCityCode)}
                        className="w-full min-h-[44px] px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base sm:text-xs font-semibold focus:outline-none focus:border-emerald-500"
                      >
                        {RUSSIAN_REGIONS.map((reg) => (
                          <option key={reg.code} value={reg.code}>
                            {reg.labelRu}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="partner-inn" className="block text-xs font-bold text-slate-700 mb-1">
                        ИНН ИП/ООО (опц.)
                      </label>
                      <input
                        id="partner-inn"
                        autoComplete="off"
                        ref={innInputRef}
                        type="text"
                        inputMode="numeric"
                        maxLength={12}
                        aria-invalid={Boolean(fieldErrors.inn)}
                        placeholder="781012345678"
                        value={inn}
                        onChange={(e) => {
                          setInn(sanitizeDigitsOnly(e.target.value, 12));
                          if (fieldErrors.inn) setFieldErrors((prev) => ({ ...prev, inn: undefined }));
                        }}
                        className={`w-full min-h-[44px] px-3 py-2.5 bg-slate-50 border rounded-xl text-base sm:text-xs font-mono focus:outline-none ${
                          fieldErrors.inn
                            ? 'border-rose-500 ring-2 ring-rose-500/20 focus:border-rose-600'
                            : 'border-slate-200 focus:border-emerald-500'
                        }`}
                      />
                      {fieldErrors.inn && (
                        <p className="text-xs text-rose-600 font-semibold mt-1">{fieldErrors.inn}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="partner-organization" className="block text-xs font-bold text-slate-700 mb-1">
                      Организация / агентство / девелопер
                    </label>
                    <input
                      id="partner-organization"
                      autoComplete="organization"
                      type="text"
                      placeholder="АН «Петербургская Недвижимость» / Ипотечный центр"
                      value={organization}
                      onChange={(e) => setOrganization(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="partner-category" className="block text-xs font-bold text-slate-700 mb-1">
                      Сфера деятельности
                    </label>
                    <select
                      id="partner-category"
                      value={category}
                      onChange={(e: any) => setCategory(e.target.value)}
                      className="w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                    >
                      <option value="developer_cancellation">Отдел расторжений застройщика</option>
                      <option value="mortgage_broker">Ипотечный брокер / Центр кредитования</option>
                      <option value="lawyer">Юрист / Адвокатское бюро</option>
                      <option value="trade_in_developer">Менеджер программы Trade-in</option>
                    </select>
                  </div>

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      <Award className="w-4 h-4" />
                      <span>
                        {isSubmitting
                          ? 'Регистрация в реестре...'
                          : language === 'ru'
                          ? 'Подать заявку и получить реф-код'
                          : 'Apply & Get Partner Code'}
                      </span>
                    </button>
                  </div>

                  <p className="text-xs text-slate-400 text-center">
                    Нажимая кнопку, вы соглашаетесь с регламентом B2B-выплат и политикой конфиденциальности.
                  </p>
                </form>
              </>
            ) : (
              <div className="text-center py-6 space-y-4">
                <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
                  <CheckCircle className="w-8 h-8" />
                </div>
                <h2 className="text-xl font-bold text-slate-900">
                  Заявка партнера зарегистрирована!
                </h2>
                <p className="text-xs text-slate-600">
                  Ваш предварительный реферальный код закреплен в системе:
                </p>

                <div className="p-4 bg-emerald-50 border border-emerald-300 rounded-2xl font-mono text-lg font-bold text-emerald-900">
                  {assignedCode}
                </div>

                <p className="text-xs text-slate-500">
                  Заявка направлена Владельцу платформы на верификацию. Вы уже можете отслеживать статус в своем Кабинете Партнера.
                </p>

                <div className="space-y-2 pt-2">
                  <Link
                    to="/portal?tab=partner"
                    className="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center space-x-2"
                  >
                    <span>Открыть Кабинет Партнера</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => setSubmitted(false)}
                    className="text-xs text-slate-500 hover:text-slate-800 underline font-medium"
                  >
                    Отправить еще одну заявку
                  </button>
                </div>
              </div>
            )}

          </div>
        </div>

      </div>
    </div>
  );
};
