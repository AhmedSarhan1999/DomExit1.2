import {
  LegalSettings,
  LegalDocument,
  LegalRevision,
  UserConsentLog,
  LegalDocumentStage,
} from '../../types/legal';
import { DatabaseGateway } from '../DatabaseGateway';
import { computeSha256 } from '../../utils/crypto';
import { COMPANY_PROFILE, interpolateCompanyTemplates } from '../../config/companyProfile';

const SETTINGS_COLLECTION = 'legal_settings';
const DOCUMENTS_COLLECTION = 'legal_documents';
const REVISIONS_COLLECTION = 'legal_revisions';
const CONSENT_LOGS_COLLECTION = 'user_consents';

const SETTINGS_SINGLETON_ID = 'legal_settings_singleton';

export const DEFAULT_LEGAL_SETTINGS: LegalSettings = {
  id: SETTINGS_SINGLETON_ID,
  company_name: COMPANY_PROFILE.name,
  company_short_name: COMPANY_PROFILE.shortName,
  ogrn: COMPANY_PROFILE.ogrn,
  inn: COMPANY_PROFILE.inn,
  kpp: COMPANY_PROFILE.kpp,
  legal_address: COMPANY_PROFILE.legalAddress,
  moscow_office: COMPANY_PROFILE.moscowOffice,
  bank_details: COMPANY_PROFILE.bankDetails,
  dpo_name: COMPANY_PROFILE.dpoName,
  support_phone: COMPANY_PROFILE.supportPhone,
  legal_email: COMPANY_PROFILE.supportEmail,
  privacy_email: COMPANY_PROFILE.privacyEmail,
  partners_email: COMPANY_PROFILE.partnersEmail,
  banks_email: COMPANY_PROFILE.banksEmail,
  security_email: COMPANY_PROFILE.securityEmail,
  security_phone: COMPANY_PROFILE.supportPhone,
  domain_url: COMPANY_PROFILE.websiteUrl,
  hosting_info: COMPANY_PROFILE.hostingInfo,
  social_links: {
    telegram_channel: COMPANY_PROFILE.telegramChannelUrl,
    telegram_bot: COMPANY_PROFILE.telegramBotUrl,
    vk: COMPANY_PROFILE.vkUrl,
    max: COMPANY_PROFILE.maxUrl,
  },
  updated_at: new Date().toISOString(),
};

/**
 * Intelligent template parser for substituting company tags into raw legal text
 */
export function substituteLegalVariables(text: string, settings: LegalSettings): string {
  if (!text) return '';
  const cleanShortName =
    settings.company_short_name?.replace(/\s*\(DomExit LLC\)/g, '').trim() ||
    COMPANY_PROFILE.shortName;
  const overrides: Record<string, string> = {
    'company.name': settings.company_name || COMPANY_PROFILE.name,
    'company.short_name': cleanShortName,
    'company.ogrn': settings.ogrn || COMPANY_PROFILE.ogrn,
    'company.inn': settings.inn || COMPANY_PROFILE.inn,
    'company.kpp': settings.kpp || COMPANY_PROFILE.kpp,
    'company.address': settings.legal_address || COMPANY_PROFILE.legalAddress,
    'company.legal_address': settings.legal_address || COMPANY_PROFILE.legalAddress,
    'company.moscow_office': settings.moscow_office || COMPANY_PROFILE.moscowOffice,
    'company.bank_details': settings.bank_details || COMPANY_PROFILE.bankDetails,
    'company.dpo_name': settings.dpo_name || COMPANY_PROFILE.dpoName,
    'company.support_phone': settings.support_phone || COMPANY_PROFILE.supportPhone,
    'company.phone': settings.support_phone || COMPANY_PROFILE.supportPhone,
    'company.email': settings.legal_email || COMPANY_PROFILE.supportEmail,
    'company.legal_email': settings.legal_email || COMPANY_PROFILE.supportEmail,
    'company.privacy_email': settings.privacy_email || COMPANY_PROFILE.privacyEmail,
    'company.partners_email': settings.partners_email || COMPANY_PROFILE.partnersEmail,
    'company.banks_email': settings.banks_email || COMPANY_PROFILE.banksEmail,
    'company.security_email': settings.security_email || COMPANY_PROFILE.securityEmail,
    'company.security_phone': settings.security_phone || COMPANY_PROFILE.supportPhone,
    'company.domain_url': settings.domain_url || COMPANY_PROFILE.websiteUrl,
    'company.hosting_info': settings.hosting_info || COMPANY_PROFILE.hostingInfo,
    'company.telegram_channel': settings.social_links?.telegram_channel || COMPANY_PROFILE.telegramChannelUrl,
    'company.telegram_bot': settings.social_links?.telegram_bot || COMPANY_PROFILE.telegramBotUrl,
    'company.vk': settings.social_links?.vk || COMPANY_PROFILE.vkUrl,
    'company.max': settings.social_links?.max || COMPANY_PROFILE.maxUrl,
  };

  return interpolateCompanyTemplates(text, overrides);
}

export const INITIAL_LEGAL_DOCUMENTS: LegalDocument[] = [
  // ==========================================
  // Раздел 1. Базовые и пользовательские регламенты (1.1 - 1.5)
  // ==========================================
  {
    id: 'doc-terms',
    code: '1.1',
    slug: 'terms',
    title: 'Пользовательское соглашение и публичная оферта платформы «DomExit»',
    short_title: 'Пользовательское соглашение',
    subtitle_badge: 'ПУБЛИЧНАЯ ОФЕРТА И ПРАВИЛА ИСПОЛЬЗОВАНИЯ СЕРВИСА (СТ. 437 ГК РФ)',
    legal_basis: 'Гражданский кодекс РФ (ст. 428, 435, 437, 438), Федеральный закон от 30.12.2004 № 214-ФЗ',
    summary_box_title: 'Ключевые принципы регламента DomExit:',
    summary_box_items: [
      'Сделки исключительно по 214-ФЗ: работа только с зарегистрированными договорами участия в долевом строительстве (ДДУ).',
      '0% комиссии для продавца: продавец получает 100% заявленной суммы возврата средств без скрытых удержаний.',
      'Комиссия сервиса 2.5%: оплачивается покупателем строго как 3-й транш безотзывного СБР/аккредитива после государственной регистрации перехода прав в Росреестре.',
      'Банковская изоляция: все расчеты проводятся через лицензированные банки-партнеры (ПАО Сбербанк, Банк ВТБ, ДОМ.РФ, Альфа-Банк).',
    ],
    category: 'basic_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-terms-2.1',
    active_version: '2.1',
    active_sha256: 'e89c094d4850c95ef3930438cf15d3fa96637ce02047ff5b97d1052219762111',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-pep',
    code: '1.2',
    slug: 'pep',
    title: 'Соглашение об использовании простой электронной подписи (ПЭП)',
    short_title: 'Соглашение о ПЭП',
    subtitle_badge: 'ФЕДЕРАЛЬНЫЙ ЗАКОН № 63-ФЗ «ОБ ЭЛЕКТРОННОЙ ПОДПИСИ» • СТ. 160 ГК РФ',
    legal_basis: 'Федеральный закон от 06.04.2011 № 63-ФЗ «Об электронной подписи», ст. 160 Гражданского кодекса РФ',
    summary_box_title: 'Стандарты юридической силы простой электронной подписи:',
    summary_box_items: [
      'Приравнивание к собственноручной подписи: действия в ЛК и SMS/push-коды признаются аналогом собственноручной подписи.',
      'Аутентификация через подтвержденный номер телефона и персональный одноразовый ключ сессии.',
      'Фиксация метаданных: логирование точного времени, IP-адреса и идентификатора сессии при акцепте любого документа.',
    ],
    category: 'basic_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-pep-1.0',
    active_version: '1.0',
    active_sha256: '8b7f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa231',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-listing-rules',
    code: '1.3',
    slug: 'listing-rules',
    title: 'Правила размещения объявлений, премодерации и верификации Лотов',
    short_title: 'Правила размещения и модерации',
    subtitle_badge: 'РЕГЛАМЕНТ ПРОВЕРКИ И ПУБЛИКАЦИИ ЛОТОВ УСТУПКИ ПРАВ ПО ДДУ',
    legal_basis: 'Гражданский кодекс РФ (гл. 24), Федеральный закон от 30.12.2004 № 214-ФЗ',
    summary_box_title: 'Требования к публикации лотов уступки прав по ДДУ:',
    summary_box_items: [
      'Обязательная премодерация: публикация только после первичной сверки выписки ЕГРН и подтверждения оплаты договора.',
      'Запрет лотов с маткапиталом: переуступка прав с использованием средств материнского капитала не допускается (256-ФЗ).',
      'Достоверность финансовых параметров: дисконт от цены застройщика рассчитывается строго на дату публикации.',
    ],
    category: 'basic_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-listing-rules-1.0',
    active_version: '1.0',
    active_sha256: '9c8f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa232',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-recommendations',
    code: '1.4',
    slug: 'recommendations',
    title: 'Правила применения рекомендательных технологий на платформе «DomExit»',
    short_title: 'Рекомендательные технологии (149-ФЗ)',
    subtitle_badge: 'СТАТЬЯ 10.2-2 ФЕДЕРАЛЬНОГО ЗАКОНА № 149-ФЗ (В РЕД. ФЗ № 408-ФЗ)',
    legal_basis: 'Федеральный закон от 27.07.2006 № 149-ФЗ «Об информации, информтехнологиях и о защите информации»',
    summary_box_title: 'Принципы работы алгоритмов подбора объектов:',
    summary_box_items: [
      'Прозрачность критериев: ранжирование лотов базируется исключительно на совпадении бюджета, локации и параметров ипотеки.',
      'Запрет дискриминации: алгоритмы не применяют скрытые приоритеты и не манипулируют предпочтениями пользователей.',
      'Контактный адрес для обращений по рекомендательным технологиям: {{company.privacy_email}}.',
    ],
    category: 'basic_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-recommendations-1.0',
    active_version: '1.0',
    active_sha256: 'ad9f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa233',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-calculators-ai',
    code: '1.5',
    slug: 'calculators-ai',
    title: 'Правила использования расчетных инструментов и калькуляторов',
    short_title: 'Расчетные инструменты и калькуляторы',
    subtitle_badge: 'ИНФОРМАЦИОННЫЙ РАСЧЕТ И ОГРАНИЧЕНИЕ ОТВЕТСТВЕННОСТИ',
    legal_basis: 'Гражданский кодекс РФ (ст. 432, 779), Федеральный закон № 149-ФЗ, Федеральный закон № 152-ФЗ',
    summary_box_title: 'Статус расчетных инструментов и сервисов:',
    summary_box_items: [
      'Информационный характер: расчеты доходности, дисконта и платежей носят предварительный характер и не являются публичной офертой банка.',
      'Обезличивание данных: система автоматически применяет маскирование и защиту персональных данных по ГОСТ Р 57580 и 152-ФЗ.',
      'Окончательные условия фиксируются исключительно в договоре уступки и кредитном договоре уполномоченного банка.',
    ],
    category: 'basic_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-calculators-ai-1.0',
    active_version: '1.0',
    active_sha256: 'be0f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa234',
    updated_at: '2026-03-01T00:00:00.000Z',
  },

  // ==========================================
  // Раздел 2. Договорная база и регламенты сделок уступки по ДДУ (2.1 - 2.5)
  // ==========================================
  {
    id: 'doc-deal-regulation',
    code: '2.1',
    slug: 'deal-regulation',
    title: 'Регламент сопровождения сделок уступки прав требования по ДДУ (Цессии)',
    short_title: 'Регламент сделок цессии (214-ФЗ)',
    subtitle_badge: 'ПРОТОКОЛ БЕЗОПАСНЫХ СДЕЛОК • СБР И ЭСКРОУ-СЧЕТА (214-ФЗ)',
    legal_basis: 'Гражданский кодекс РФ (гл. 24, ст. 382–390), Федеральный закон от 30.12.2004 № 214-ФЗ',
    summary_box_title: 'Этапы и стандарты сопровождения сделки:',
    summary_box_items: [
      'Проверка чистоты объекта: аудит банкротства цедента, судебных исков и истории оплаты ДДУ застройщику.',
      'Траншевый расчет через СБР/аккредитив: деньги покупателя замораживаются до регистрации перехода прав в Росреестре.',
      'Согласование с застройщиком и банком: получение официального согласия девелопера и банка кредитора.',
    ],
    category: 'deal_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-deal-regulation-1.0',
    active_version: '1.0',
    active_sha256: 'cf1f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa235',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-seller-offer',
    code: '2.2',
    slug: 'seller-offer',
    title: 'Оферта и соглашение с Продавцом (Цедентом) — 0% комиссии и защита цены',
    short_title: 'Оферта Продавцу (0% сбор)',
    subtitle_badge: 'УСЛОВИЯ СЕРВИСА ДЛЯ ПРОДАВЦОВ КВАРТИР В СТРОЙКЕ',
    legal_basis: 'Гражданский кодекс РФ (ст. 428, 437, 779, 1005)',
    summary_box_title: 'Гарантии для продавца (Цедента):',
    summary_box_items: [
      '0% комиссии: сервис не удерживает комиссионных вознаграждений из средств продавца.',
      'Защита фиксированной цены: сумма выплаты фиксируется на момент подписания соглашения.',
      'Безопасное раскрытие аккредитива: средства зачисляются на счет продавца в течение 24 часов после отметки Росреестра.',
    ],
    category: 'deal_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-seller-offer-1.0',
    active_version: '1.0',
    active_sha256: 'd02f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa236',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-buyer-offer',
    code: '2.3',
    slug: 'buyer-offer',
    title: 'Договор-оферта оказания услуг и агентское поручение с Покупателем (Цессионарием)',
    short_title: 'Оферта Покупателю (2.5% сбор)',
    subtitle_badge: 'СЕРВИСНЫЙ СБОР 2.5% СТРОГО ПОСЛЕ РОСРЕЕСТРА',
    legal_basis: 'Гражданский кодекс РФ (ст. 437, 779, 971, 1005), Закон № 214-ФЗ',
    summary_box_title: 'Условия для покупателя (Цессионария):',
    summary_box_items: [
      'Оплата сервисного сбора 2.5% осуществляется третьим траншем СБР/аккредитива только ПОСЛЕ успешной регистрации в Росреестре.',
      'Агентское поручение на оплату согласования застройщику: платформа организует согласование без скрытых переплат.',
      'Полная юридическая экспертиза объекта и эскроу-счетов входит в сервисный сбор.',
    ],
    category: 'deal_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-buyer-offer-1.0',
    active_version: '1.0',
    active_sha256: 'e13f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa237',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-escrow-registration',
    code: '2.4',
    slug: 'escrow-registration',
    title: 'Регламент расчетов через банковские аккредитивы и электронной регистрации в Росреестре',
    short_title: 'Аккредитивы и Росреестр',
    subtitle_badge: 'МЕЖВЕДОМСТВЕННОЕ ВЗАИМОДЕЙСТВИЕ И РАСЧЕТЫ ПО СБР',
    legal_basis: 'Федеральный закон от 13.07.2015 № 218-ФЗ, Положение Банка России № 762-П',
    summary_box_title: 'Порядок безналичных взаиморасчетов:',
    summary_box_items: [
      'Раскрытие аккредитива исключительно по факту электронной выписки ЕГРН с регистрационной записью уступки.',
      'Уполномоченные банки: ПАО Сбербанк, Банк ВТБ, АО «Банк ДОМ.РФ», АО «АЛЬФА-БАНК».',
      'Возврат средств покупателю при отказе или приостановке регистрации Росреестром.',
    ],
    category: 'deal_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-escrow-registration-1.0',
    active_version: '1.0',
    active_sha256: 'f24f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa238',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-legal-audit-rules',
    code: '2.5',
    slug: 'legal-audit-rules',
    title: 'Регламент юридической проверки объекта ДДУ и пределы ответственности Оператора',
    short_title: 'Регламент юр. проверки ДДУ',
    subtitle_badge: '5 РАЗДЕЛОВ БЕЗОПАСНОСТИ • ЕФРСБ • ФССП • 214-ФЗ / 127-ФЗ',
    legal_basis: 'Федеральный закон № 127-ФЗ «О несостоятельности (банкротстве)», ст. 390 ГК РФ',
    summary_box_title: 'Глубина юридического аудита цессии:',
    summary_box_items: [
      'Проверка банкротства по ЕФРСБ и реестрам субсидиарной ответственности.',
      'Проверка задолженностей по ФССП и исполнительным листам цедента.',
      'Сверка остатка долга и фактического поступления средств на эскроу-счет застройщика.',
    ],
    category: 'deal_regulations',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-legal-audit-rules-1.0',
    active_version: '1.0',
    active_sha256: '035f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa239',
    updated_at: '2026-03-01T00:00:00.000Z',
  },

  // ==========================================
  // Раздел 3. Защита персональных данных (152-ФЗ), согласия и связь (3.1 - 3.7)
  // ==========================================
  {
    id: 'doc-privacy',
    code: '3.1',
    slug: 'privacy',
    title: 'Политика в отношении обработки и защиты персональных данных (152-ФЗ)',
    short_title: 'Политика конфиденциальности',
    subtitle_badge: 'ФЕДЕРАЛЬНЫЙ ЗАКОН № 152-ФЗ «О ПЕРСОНАЛЬНЫХ ДАННЫХ» • ТРЕБОВАНИЯ РОСКОМНАДЗОРА',
    legal_basis: 'Федеральный закон от 27.07.2006 № 152-ФЗ, Приказ ФСТЭК России от 18.02.2013 № 21, Приказ Роскомнадзора от 28.10.2022 № 179',
    summary_box_title: 'Гарантии конфиденциальности и защиты данных субъектов:',
    summary_box_items: [
      'Локализация баз данных в РФ: серверы и хранилища размещены в защищенном контуре Yandex Cloud (ЦОД Владимир / Сасово / Мытищи, уровень УЗ-1).',
      'Запрет трансграничной передачи: персональные данные не передаются за пределы территории Российской Федерации.',
      'Строгое целевое использование: сбор данных ведется исключительно для экспресс-оценки ДДУ, сопровождения уступки прав и комплаенса 115-ФЗ.',
      'Безусловное право на отзыв: прекращение обработки и уничтожение данных в течение 30 дней с электронным актом по приказу № 179.',
    ],
    category: 'privacy_consents',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-privacy-2.1',
    active_version: '2.1',
    active_sha256: 'd64bb73f1d2e1c944855cf830c6a51d8b63e9f4561726a8d8e72fb4d01b1e843',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-consent-pd',
    code: '3.2',
    slug: 'consent-pd',
    title: 'Согласие на обработку персональных данных на платформе «DomExit»',
    short_title: 'Согласие на обработку ПД',
    subtitle_badge: 'СТАТЬЯ 9 ФЕДЕРАЛЬНОГО ЗАКОНА № 152-ФЗ «О ПЕРСОНАЛЬНЫХ ДАННЫХ»',
    legal_basis: 'Статья 9 Федерального закона от 27.07.2006 № 152-ФЗ «О персональных данных»',
    summary_box_title: 'Существенные условия согласия субъекта:',
    summary_box_items: [
      'Конкретное, информированное и сознательное выражение воли субъекта персональных данных при отправке веб-форм.',
      'Перечень обрабатываемых данных: ФИО, телефон, email, паспортные реквизиты, сведения о ДДУ, объекте и эскроу-счете.',
      'Срок действия: бессрочно до момента отзыва субъектом через личный кабинет либо по заявлению на email оператора.',
    ],
    category: 'privacy_consents',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-consent-pd-1.0',
    active_version: '1.0',
    active_sha256: '9f23b7c8466b0932bb41e9765ec1239aa8774e112d7c0012e8312019ab3f518e',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-consent-transfer',
    code: '3.3',
    slug: 'consent-transfer',
    title: 'Согласие на передачу персональных данных третьим лицам (банкам, застройщикам и операторам ЭДО)',
    short_title: 'Передача ПД третьим лицам',
    subtitle_badge: 'СТАТЬЯ 6 И 9 ФЕДЕРАЛЬНОГО ЗАКОНА № 152-ФЗ',
    legal_basis: 'Федеральный закон от 27.07.2006 № 152-ФЗ «О персональных данных»',
    summary_box_title: 'Целевая передача уполномоченным контрагентам:',
    summary_box_items: [
      'Банки-партнеры: передача данных для открытия счета СБР/аккредитива и проверки платежеспособности.',
      'Застройщики-девелоперы: согласование перевода долга и уступки прав по зарегистрированному ДДУ.',
      'Операторы ЭДО и Росреестр: электронная подача пакета документов на государственную регистрацию.',
    ],
    category: 'privacy_consents',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-consent-transfer-1.0',
    active_version: '1.0',
    active_sha256: '146f1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa240',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-consent-distribution',
    code: '3.4',
    slug: 'consent-distribution',
    title: 'Согласие на обработку персональных данных, разрешенных субъектом для распространения (ст. 10.1 ФЗ-152)',
    short_title: 'Распространение ПД (ст. 10.1)',
    subtitle_badge: 'СТАТЬЯ 10.1 ФЕДЕРАЛЬНОГО ЗАКОНА № 152-ФЗ',
    legal_basis: 'Статья 10.1 Федерального закона от 27.07.2006 № 152-ФЗ «О персональных данных»',
    summary_box_title: 'Правила публикации отзывов и историй закрытия сделок:',
    summary_box_items: [
      'Обезличенная форма по умолчанию: фамилии, точные номера квартир и паспортные данные публично не раскрываются.',
      'Публикуемые категории: имя и первая буква фамилии, город, ЖК, сумма сэкономленного капитала, текст согласованного отзыва.',
      'Право на установление запретов: субъект вправе запретить передачу данных третьим лицам или отозвать согласие в любой момент.',
    ],
    category: 'privacy_consents',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-consent-distribution-1.0',
    active_version: '1.0',
    active_sha256: '1a547b9d3e8e2fa51c890123be87332da1e766bca501239aa8774e112d7c0012',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-consent-ads',
    code: '3.5',
    slug: 'consent-ads',
    title: 'Согласие на получение информационных и рекламных рассылок (ст. 18 ФЗ-38)',
    short_title: 'Согласие на рекламу (ФЗ-38)',
    subtitle_badge: 'СТАТЬЯ 18 ФЕДЕРАЛЬНОГО ЗАКОНА № 38-ФЗ «О РЕКЛАМЕ»',
    legal_basis: 'Статья 18 Федерального закона от 13.03.2006 № 38-ФЗ «О рекламе»',
    summary_box_title: 'Особенности рекламного согласия:',
    summary_box_items: [
      'Добровольный и отдельный характер: согласие не является условием доступа к основным сервисам платформы.',
      'Каналы связи: SMS, мессенджеры Telegram/MAX, email-рассылки, push-уведомления о дисконтных объектах уступки.',
      'Отписка в 1 клик: мгновенный отзыв в личном кабинете, по ссылке в письме либо сообщением оператору с прекращением за 24 часа.',
    ],
    category: 'privacy_consents',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-consent-ads-1.0',
    active_version: '1.0',
    active_sha256: '417b1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa237',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-cookies',
    code: '3.6',
    slug: 'cookies',
    title: 'Соглашение об использовании файлов-cookie и сервиса веб-аналитики «Яндекс.Метрика»',
    short_title: 'Файлы Cookie и аналитика',
    subtitle_badge: 'ПРИНЦИП ПРЕДВАРИТЕЛЬНОГО СОГЛАСИЯ (BLOCK-BEFORE-CONSENT) • 152-ФЗ РФ',
    legal_basis: 'Федеральный закон от 27.07.2006 № 152-ФЗ, разъяснения Роскомнадзора по веб-аналитике',
    summary_box_title: 'Категории и правила обработки cookie:',
    summary_box_items: [
      'Технические (сессионные): строго необходимы для работы защищенного личного кабинета, авторизации и сессии эскроу.',
      'Аналитические (Яндекс.Метрика): собираются строго после явного согласия в баннере с маскированием IP-адресов.',
      'Маркетинговые трекеры: активируются исключительно при выборе соответствующей опции в окне настройки cookie.',
    ],
    category: 'privacy_consents',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-cookies-1.0',
    active_version: '1.0',
    active_sha256: 'c3901b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa238',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-call-recording',
    code: '3.7',
    slug: 'call-recording',
    title: 'Правила использования подменных номеров телефонов и записи телефонных переговоров',
    short_title: 'Запись звонков и телеком',
    subtitle_badge: 'СТАТЬЯ 23 КОНСТИТУЦИИ РФ • ФЕДЕРАЛЬНЫЙ ЗАКОН № 126-ФЗ «О СВЯЗИ»',
    legal_basis: 'Конституция РФ (ст. 23), Федеральный закон от 07.07.2003 № 126-ФЗ «О связи», Закон № 152-ФЗ',
    summary_box_title: 'Цели и стандарты аудиофиксации переговоров:',
    summary_box_items: [
      'Обязательное голосовое предупреждение в начале разговора: «В целях контроля качества и безопасности сделок разговор записывается».',
      'Защита телефонных номеров: использование временных виртуальных номеров для предотвращения утечек баз и спама.',
      'Срок хранения аудиозаписей: до 3 лет в шифрованном архиве исключительно для урегулирования возможных спорных ситуаций.',
      'Доступ к записям имеют исключительно сотрудники комплаенс-службы и юристы сопровождения.',
    ],
    category: 'privacy_consents',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-call-recording-1.0',
    active_version: '1.0',
    active_sha256: '517b1b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa237',
    updated_at: '2026-03-01T00:00:00.000Z',
  },

  // ==========================================
  // Раздел 4. Партнерские модули B2B — Этап 2 (4.1 - 4.5)
  // ==========================================
  {
    id: 'doc-developers',
    code: '4.1',
    slug: 'developers',
    title: 'Соглашение о сотрудничестве с Застройщиками и использовании ЛКЗ',
    short_title: 'Соглашение с застройщиками',
    subtitle_badge: 'ПАРТНЕРСКИЙ РЕГЛАМЕНТ ДЛЯ ДЕВЕЛОПЕРОВ И ЗАСТРОЙЩИКОВ (214-ФЗ)',
    legal_basis: 'Федеральный закон от 30.12.2004 № 214-ФЗ, Гражданский кодекс РФ (гл. 39)',
    summary_box_title: 'Регламент взаимодействия с застройщиком:',
    summary_box_items: [
      'Уведомительный и согласовательный порядок перевода долга и уступки прав по ДДУ.',
      'Электронный документооборот (ЭДО) через личный кабинет застройщика (ЛКЗ).',
      'Сверка остатков задолженности по эскроу-счетам в течение 24 часов.',
    ],
    category: 'partners_b2b',
    stage: 'stage_2',
    is_visible: false,
    show_in_footer: false,
    active_revision_id: 'rev-developers-1.0',
    active_version: '1.0',
    active_sha256: '721b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa23766',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-banks-api',
    code: '4.2',
    slug: 'banks-api',
    title: 'Соглашение об информационно-технологическом взаимодействии с банками и условия API',
    short_title: 'Интеграция банковского API',
    subtitle_badge: 'МЕЖВЕДОМСТВЕННЫЙ БАНКОВСКИЙ ПРОТОКОЛ • СБР И ЭСКРОУ-ШЛЮЗ',
    legal_basis: 'Федеральный закон от 02.12.1990 № 395-1 «О банках и банковской деятельности», Положение Банка России № 762-П',
    summary_box_title: 'Стандарты финансовой интеграции:',
    summary_box_items: [
      'Автоматическая проверка статуса депонирования денежных средств на специальном счете СБР.',
      'Двухфакторное подтверждение раскрытия аккредитива после проверки штампа Росреестра.',
      'Изоляция платежных реквизитов и соответствие ГОСТ Р 57580.1.',
    ],
    category: 'partners_b2b',
    stage: 'stage_2',
    is_visible: false,
    show_in_footer: false,
    active_revision_id: 'rev-banks-api-1.0',
    active_version: '1.0',
    active_sha256: '831b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa23777',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-agents-b2b',
    code: '4.3',
    slug: 'agents-b2b',
    title: 'Агентский договор-оферта для партнеров — юридических лиц и ИП (ЮЛ/ИП)',
    short_title: 'Агентский договор (ЮЛ / ИП)',
    subtitle_badge: 'ПАРТНЕРСКАЯ ПРОГРАММА ДЛЯ АГЕНТСТВ И БРОКЕРОВ (B2B)',
    legal_basis: 'Гражданский кодекс РФ (гл. 52 «Агентирование», ст. 1005–1011)',
    summary_box_title: 'Правила работы сертифицированных агентств:',
    summary_box_items: [
      'Выплата партнерского вознаграждения строго по безналичному расчету на расчетный счет партнера.',
      'Предоставление закрывающих документов (акты, отчеты агента) через аккредитованные системы ЭДО.',
      'Защита закрепления клиента за партнером на срок 90 календарных дней.',
    ],
    category: 'partners_b2b',
    stage: 'stage_2',
    is_visible: false,
    show_in_footer: false,
    active_revision_id: 'rev-agents-b2b-1.0',
    active_version: '1.0',
    active_sha256: '941b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa23788',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-agents-smz',
    code: '4.4',
    slug: 'agents-smz',
    title: 'Агентский договор-оферта для партнеров — физических лиц и самозанятых (ФЛ/СМЗ)',
    short_title: 'Агентский договор (ФЛ / СМЗ)',
    subtitle_badge: 'ФЕДЕРАЛЬНЫЙ ЗАКОН № 422-ФЗ «О НАЛОГЕ НА ПРОФЕССИОНАЛЬНЫЙ ДОХОД»',
    legal_basis: 'Федеральный закон от 27.11.2018 № 422-ФЗ, Гражданский кодекс РФ (ст. 1005)',
    summary_box_title: 'Условия взаимодействия с самозанятыми партнерами:',
    summary_box_items: [
      'Обязательное формирование электронного чека в приложении «Мой налог» при получении бонуса.',
      'Прямая выплата вознаграждения 30 000 ₽ на банковскую карту или по СБП в течение 3 рабочих дней.',
      'Автоматическая проверка статуса плательщика НПД в ФНС перед каждой транзакцией.',
    ],
    category: 'partners_b2b',
    stage: 'stage_2',
    is_visible: false,
    show_in_footer: false,
    active_revision_id: 'rev-agents-smz-1.0',
    active_version: '1.0',
    active_sha256: 'a51b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa23799',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-cybersecurity',
    code: '4.5',
    slug: 'cybersecurity',
    title: 'Соглашение о кибербезопасности и информационной безопасности для партнеров (СОКБ)',
    short_title: 'Кибербезопасность партнеров',
    subtitle_badge: 'СТАНДАРТЫ ГОСТ Р 57580.1 • ТРЕБОВАНИЯ ФСТЭК И БАНКА РОССИИ',
    legal_basis: 'Федеральный закон от 26.07.2017 № 187-ФЗ «О безопасности КИИ РФ», ГОСТ Р 57580.1-2017',
    summary_box_title: 'Обязательные требования ИБ к внешним системам:',
    summary_box_items: [
      'Использование защищенных TLS 1.3 каналов связи с шифрованием по ГОСТ.',
      'Двухфакторная аутентификация (2FA) для всех сотрудников партнеров, имеющих доступ к реестрам.',
      'Немедленное информирование об инцидентах в течение 2 часов на security@domexit.ru.',
    ],
    category: 'partners_b2b',
    stage: 'stage_2',
    is_visible: false,
    show_in_footer: false,
    active_revision_id: 'rev-cybersecurity-1.0',
    active_version: '1.0',
    active_sha256: 'b61b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa23700',
    updated_at: '2026-03-01T00:00:00.000Z',
  },

  // ==========================================
  // Разделы 5–7. Комплаенс, ПОД/ФТ, акции и архив редакций (5.1 - 6.1)
  // ==========================================
  {
    id: 'doc-aml-kyc',
    code: '5.1',
    slug: 'aml-kyc',
    title: 'Политика должной осмотрительности, проверки контрагентов и соблюдения 115-ФЗ (ПОД/ФТ)',
    short_title: 'Комплаенс ПОД/ФТ (115-ФЗ)',
    subtitle_badge: 'ФЕДЕРАЛЬНЫЙ ЗАКОН № 115-ФЗ • РОСФИНМОНИТОРИНГ',
    legal_basis: 'Федеральный закон от 07.08.2001 № 115-ФЗ, Положение Банка России № 499-П',
    summary_box_title: 'Стандарты противодействия нелегальным операциям:',
    summary_box_items: [
      'Идентификация выгодоприобретателей и бенефициарных владельцев по сделкам.',
      'Проверка по спискам лиц, причастных к экстремистской деятельности или терроризму (Росфинмониторинг).',
      'Фиксация источников происхождения средств при сделках с недвижимостью свыше 5 000 000 ₽.',
    ],
    category: 'compliance_aml',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-aml-kyc-1.0',
    active_version: '1.0',
    active_sha256: 'c72b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa241',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-anti-corruption',
    code: '5.2',
    slug: 'anti-corruption',
    title: 'Антикоррупционная политика и кодекс этики ООО «ДОМЭКЗИТ»',
    short_title: 'Антикоррупционная политика',
    subtitle_badge: 'СТАТЬЯ 13.3 ФЕДЕРАЛЬНОГО ЗАКОНА № 273-ФЗ «О ПРОТИВОДЕЙСТВИИ КОРРУПЦИИ»',
    legal_basis: 'Федеральный закон от 25.12.2008 № 273-ФЗ «О противодействии коррупции»',
    summary_box_title: 'Нулевая толерантность к коррупционным рискам:',
    summary_box_items: [
      'Категорический запрет любых неофициальных вознаграждений кураторам или представителям застройщиков.',
      'Прозрачный регламент партнерских выплат: строго по официальным агентским договорам и актам выполненных работ.',
      'Горячая линия службы комплаенса: {{company.privacy_email}}.',
    ],
    category: 'compliance_aml',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-anti-corruption-1.0',
    active_version: '1.0',
    active_sha256: 'd83b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa242',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-operator-card',
    code: '5.3',
    slug: 'operator-card',
    title: 'Официальная карточка реквизитов Оператора и правовая информация (ст. 10.2 ФЗ-149)',
    short_title: 'Карточка реквизитов Оператора',
    subtitle_badge: 'СТАТЬЯ 10.2 ФЕДЕРАЛЬНОГО ЗАКОНА № 149-ФЗ • ИДЕНТИФИКАЦИЯ ВЛАДЕЛЬЦА САЙТА',
    legal_basis: 'Федеральный закон от 27.07.2006 № 149-ФЗ «Об информации, информационных технологиях и о защите информации»',
    summary_box_title: 'Сведения о владельце и операторе платформы:',
    summary_box_items: [
      'Полное наименование: {{company.name}} ({{company.short_name}}).',
      'Регистрационные данные: ОГРН {{company.ogrn}}, ИНН {{company.inn}}, КПП {{company.kpp}}.',
      'Местонахождение: {{company.legal_address}}.',
      'Официальные контакты: {{company.support_phone}}, {{company.legal_email}}.',
    ],
    category: 'compliance_aml',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: true,
    active_revision_id: 'rev-operator-card-1.0',
    active_version: '1.0',
    active_sha256: 'e94b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa243',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
  {
    id: 'doc-promotions',
    code: '6.1',
    slug: 'promotions',
    title: 'Общие правила проведения маркетинговых акций и специальных предложений',
    short_title: 'Правила маркетинговых акций',
    subtitle_badge: 'ПУБЛИЧНЫЙ РЕГЛАМЕНТ ПРОГРАММ ЛОЯЛЬНОСТИ И БОНУСОВ',
    legal_basis: 'Гражданский кодекс РФ (ст. 1055), Федеральный закон № 38-ФЗ «О рекламе»',
    summary_box_title: 'Условия предоставления скидок и бонусов:',
    summary_box_items: [
      'Партнерский бонус 30 000 ₽: выплачивается агентам/брокерам по факту закрытия сделки привлеченного продавца.',
      'Сроки и бюджеты акций публикуются на официальном сайте и не подлежат одностороннему пересмотру задним числом.',
      'Денежный эквивалент невыплаченных бонусов регулируется персональным договором участника программы.',
    ],
    category: 'promotions',
    stage: 'stage_1',
    is_visible: true,
    show_in_footer: false,
    active_revision_id: 'rev-promotions-1.0',
    active_version: '1.0',
    active_sha256: 'fa5b01c37b003a8d46e9102c819a864d26210f44bb51fa904b5038c11aa244',
    updated_at: '2026-03-01T00:00:00.000Z',
  },
];

export const INITIAL_LEGAL_RAW_CONTENTS: Record<string, string> = {
  terms: `## 1. ПРЕДМЕТ СОГЛАШЕНИЯ И СТАТУС ПЛАТФОРМЫ

1.1. Настоящее Пользовательское соглашение (далее — «Соглашение») регулирует отношения между {{company.name}} (ОГРН: {{company.ogrn}}, ИНН: {{company.inn}}, далее — «Компания», «Сервис», «Оператор») и любым дееспособным физическим или юридическим лицом, использующим сервисы интернет-платформы DomExit (далее — «Пользователь»).

1.2. Платформа «DomExit — Чистый Выход» представляет собой специализированный программно-аппаратный комплекс и электронную витрину для структурирования и безопасного проведения сделок по уступке прав требований по договорам участия в долевом строительстве (214-ФЗ), предварительного правового аудита и синхронизации взаиморасчетов через Сервис безопасных расчетов (СБР) уполномоченных банков-партнеров.

1.3. Компания НЕ является кредитной организацией, банком, ломбардом, застройщиком или стороной договора уступки прав требования (цессии). Все денежные средства участников депонируются исключительно на номинальных счетах и безотзывных аккредитивах лицензированных банков РФ.

## 2. РЕГЛАМЕНТ РАСЧЕТОВ И ФИНАНСОВАЯ МОДЕЛЬ «ЧИСТЫЙ ВЫХОД»

2.1. Размещение заявок на срочный выход из долевого строительства и поиск покупателей для продавцов прав по ДДУ осуществляется на безвозмездной основе (комиссия с продавца составляет 0%). Продавец получает 100% заявленной суммы возврата средств (кэша) в день регистрации уступки прав в Росреестре.

2.2. Вознаграждение Компании за организацию процесса, правовой комплаенс (5 разделов проверки 214-ФЗ / 127-ФЗ) и техническое сопровождение сделки составляет 2.5% от суммы сделки и оплачивается покупателем прав.

2.3. Схема трех траншей в банковском аккредитиве СБР:
- **Транш 1:** Погашение задолженности продавца перед банком или застройщиком (при наличии долга/ипотеки);
- **Транш 2:** Выплата продавцу заявленного остатка собственных средств (100% кэш продавца);
- **Транш 3:** Вознаграждение Компании за сопровождение сделки (2.5%).

2.4. Раскрытие всех трех траншей осуществляется банком строго синхронно и безакцептно исключительно на основании электронной выписки из ЕГРН с регистрационной записью о переходе прав на имя покупателя.

## 3. ПРАВА И ОБЯЗАННОСТИ ПОЛЬЗОВАТЕЛЕЙ

3.1. Продавец гарантирует достоверность предоставляемых сведений, подлинность договора участия в долевом строительстве (ДДУ), полноту внесенных застройщику платежей и отсутствие судебных арестов либо притязаний третьих лиц.

3.2. В случае использования средств материнского (семейного) капитала при оплате ДДУ продавец обязан уведомить Компанию до момента публикации лота и строго соблюдать регламент уполномоченных органов.

3.3. Покупатель обязуется обеспечить своевременное депонирование всей суммы договора на счете СБР в согласованном банке-партнере в течение 48 часов с момента подписания предварительного соглашения.

## 4. ОТВЕТСТВЕННОСТЬ СТОРОН И ФОРС-МАЖОР

4.1. Компания несет ответственность за надлежащее функционирование программной платформы и корректность юридической проверки правоустанавливающих документов в объеме представленных сведений.

4.2. Споры, возникающие в связи с исполнением настоящего Соглашения, подлежат разрешению в досудебном претензионном порядке со сроком ответа на претензию 10 (десять) рабочих дней. При недостижении согласия спор передается в суд по месту нахождения Компании (г. Санкт-Петербург).

## 5. РЕКВИЗИТЫ ОПЕРАТОРА ПЛАТФОРМЫ

| Параметр | Значение |
| :--- | :--- |
| **Полное наименование** | {{company.name}} |
| **Сокращенное наименование** | {{company.short_name}} |
| **ОГРН** | {{company.ogrn}} |
| **ИНН / КПП** | {{company.inn}} / {{company.kpp}} |
| **Юридический адрес** | {{company.address}} |
| **Офис в Москве** | {{company.moscow_office}} |
| **Банковские реквизиты** | {{company.bank_details}} |
| **Официальный email** | {{company.legal_email}} |
| **Телефон горячей линии** | {{company.support_phone}} |`,

  privacy: `## 1. ОБЩИЕ ПОЛОЖЕНИЯ

1.1. Настоящая Политика в отношении обработки персональных данных (далее — «Политика») издана и применяется {{company.name}} (далее — «Оператор») в соответствии с требованиями Федерального закона от 27.07.2006 № 152-ФЗ «О персональных данных» (далее — «Закон № 152-ФЗ»).

1.2. Настоящая Политика определяет порядок сбора, систематизации, накопления, хранения, уточнения, использования, передачи, обезличивания, блокирования и уничтожения персональных данных пользователей сервиса DomExit (сайт {{company.domain_url}}).

1.3. Базы данных информации, содержащей персональные данные граждан Российской Федерации, размещены исключительно на территории РФ в отказоустойчивом защищенном облачном контуре {{company.hosting_info}}, аттестованном в соответствии с требованиями безопасности ФСТЭК России по первому уровню защищенности (УЗ-1).

1.4. Оператор категорически НЕ осуществляет трансграничную передачу персональных данных и не передает сведения иностранным юридическим лицам или сервисам.

## 2. ЦЕЛИ ОБРАБОТКИ ПЕРСОНАЛЬНЫХ ДАННЫХ

2.1. Оператор осуществляет обработку персональных данных исключительно в следующих законных целях:
- Проведение предварительной юридической экспертизы прав требований по договорам участия в долевом строительстве (214-ФЗ);
- Формирование пакета документов для согласования уступки прав с банками-партнерами и застройщиками;
- Организация безопасных взаиморасчетов через номинальные счета СБР;
- Предоставление доступа к персональному кабинету и трекеру сделки;
- Исполнение требований законодательства о противодействии легализации преступных доходов (115-ФЗ).

## 3. КАТЕГОРИИ ОБРАБАТЫВАЕМЫХ ДАННЫХ

3.1. Оператор обрабатывает следующие персональные данные субъектов:
- Фамилия, имя, отчество;
- Номер контактного мобильного телефона;
- Адрес электронной почты (email);
- Сведения паспорта гражданина РФ (при оформлении договоров уступки и подаче на государственную регистрацию);
- Данные договора участия в долевом строительстве (номер, дата, строительный адрес объекта, цена договора, реквизиты эскроу-счета);
- Справки застройщика о взаиморасчетах и согласия банков.

3.2. Обработка биометрических персональных данных и специальных категорий данных (расовая принадлежность, политические взгляды, религиозные убеждения, интимная жизнь) Оператором НЕ производится.

## 4. ПРАВА СУБЪЕКТА ПЕРСОНАЛЬНЫХ ДАННЫХ

4.1. Субъект персональных данных имеет безусловное право:
- Получать полную информацию, касающуюся обработки его персональных данных;
- Требовать уточнения, блокирования или уничтожения данных в случае, если они являются неполными, устаревшими, неточными или незаконно полученными;
- Отозвать ранее данное согласие на обработку персональных данных в любой момент.

4.2. Запросы субъектов персональных данных направляются лицу, ответственному за организацию обработки персональных данных (DPO): {{company.dpo_name}}, на электронную почту {{company.privacy_email}} либо письменно по адресу: {{company.address}}.

4.3. Уничтожение персональных данных производится в срок, не превышающий 30 календарных дней со дня получения отзыва согласия, с оформлением электронного акта об уничтожении в соответствии с Приказом Роскомнадзора от 28.10.2022 № 179.`,

  'consent-pd': `## СОГЛАСИЕ НА ОБРАБОТКУ ПЕРСОНАЛЬНЫХ ДАННЫХ
(в соответствии со статьей 9 Федерального закона № 152-ФЗ)

1. Я, регистрируясь на сайте {{company.domain_url}} либо заполняя любые электронные формы заявок (на экспресс-выход из ДДУ, подбор лота, бронирование или партнерство), свободно, своей волей и в своем интересе даю настоящее конкретное, информированное и сознательное согласие оператору {{company.name}} (ИНН: {{company.inn}}, ОГРН: {{company.ogrn}}, адрес: {{company.address}}) на обработку моих персональных данных.

2. Перечень персональных данных, на обработку которых дается согласие:
- Фамилия, имя, отчество;
- Контактный номер телефона;
- Адрес электронной почты;
- Паспортные данные (серия, номер, кем и когда выдан, код подразделения, адрес регистрации);
- Сведения об объекте долевого строительства и договоре участия в долевом строительстве (ДДУ);
- Сведения об остатке задолженности и банке-кредиторе.

3. Действия с персональными данными:
Сбор, запись, систематизация, накопление, хранение, уточнение (обновление, изменение), извлечение, использование, передача (предоставление уполномоченным банкам-партнерам и Росреестру исключительно в целях проведения сделки цессии), обезличивание, блокирование, удаление и уничтожение.

4. Срок действия согласия:
Настоящее согласие действует с момента его акцепта на сайте до момента его отзыва путем направления письменного заявления оператору по адресу {{company.address}} либо на электронную почту {{company.privacy_email}}.`,

  'consent-ads': `## 1. ОБЩИЕ УСЛОВИЯ РЕКЛАМНОГО СОГЛАСИЯ

1.1. Настоящим я, действуя своей волей и в своем интересе, в соответствии со статьей 18 Федерального закона от 13.03.2006 № 38-ФЗ «О рекламе», даю согласие {{company.name}} (ИНН: {{company.inn}}, ОГРН: {{company.ogrn}}) на получение сообщений информационного и рекламного характера.

1.2. Предоставление настоящего согласия является строго добровольным и отдельным. Непредоставление данного согласия не ограничивает пользователя в правах на использование основных функций платформы DomExit.

## 2. КАНАЛЫ И ФОРМАТЫ РАСПРОСТРАНЕНИЯ

2.1. Сообщения могут направляться посредством:
- Сетей электросвязи (SMS-сообщения на указанный номер телефона);
- Электронной почты (информационные дайджесты на указанный email);
- Мессенджеров (Telegram, MAX);
- Push-уведомлений в веб-браузере.

## 3. ТЕМАТИКА СООБЩЕНИЙ

3.1. Уведомления о появлении новых дисконтных лотов переуступки по ценам ниже застройщика на 15–35%;
3.2. Аналитика доходности локаций, динамика ставок проектного финансирования и семейной ипотеки;
3.3. Специальные партнерские предложения банков по экспресс-одобрению сделок.

## 4. ПОРЯДОК БЕЗУСЛОВНОГО ОТЗЫВА

4.1. Пользователь имеет право отказаться от рассылки в любой момент:
- Нажатием кнопки «Отписаться» в теле любого электронного письма;
- Отключением уведомлений в настройках профиля;
- Отправкой письма с темой «Отказ от рассылки» на адрес {{company.privacy_email}}.
4.2. Оператор обязуется прекратить отправку рекламных сообщений не позднее 24 часов с момента получения уведомления.`,

  'consent-distribution': `## СОГЛАСИЕ НА ОБРАБОТКУ ПЕРСОНАЛЬНЫХ ДАННЫХ ДЛЯ РАСПРОСТРАНЕНИЯ
(в соответствии со статьей 10.1 Федерального закона № 152-ФЗ)

1. Настоящее согласие оформляется субъектом персональных данных отдельно от иных согласий в строгом соответствии с требованиями ст. 10.1 Федерального закона № 152-ФЗ.

2. Оператор: {{company.name}} (ОГРН: {{company.ogrn}}, ИНН: {{company.inn}}, адрес: {{company.address}}).

3. Категории данных, разрешенных к распространению в обезличенном виде (публикация отзывов и закрытых кейсов):
- Имя и первая буква фамилии (например: Алексей С.);
- Город и наименование жилого комплекса (без указания номера квартиры и этажа);
- Финансовые показатели сделки (сумма возвращенного продавцу капитала, размер полученного покупателем дисконта);
- Срок структурирования сделки и наименование финансирующего банка;
- Текст добровольно оставленного отзыва и согласованное фото/видео.

4. Установление запретов:
Субъект персональных данных вправе установить запреты на передачу (кроме предоставления доступа) этих данных оператором третьим лицам.

5. Срок действия согласия:
До момента направления требования о прекращении передачи (распространения) данных на адрес {{company.privacy_email}}.`,

  cookies: `## 1. НАЗНАЧЕНИЕ И КЛАССИФИКАЦИЯ ФАЙЛОВ COOKIE

1.1. Сайт {{company.domain_url}} использует файлы cookie (куки) для обеспечения надежной работы систем аутентификации, безопасного проведения платежей и сбора статистических данных.

1.2. Классификация используемых cookie:

| Категория | Назначение | Обязательность |
| :--- | :--- | :--- |
| **Технические (Essential)** | Поддержание авторизованной сессии, защита от CSRF-атак, хранение статуса согласий | Обязательно для работы сайта |
| **Аналитические (Analytics)** | Обезличенная статистика посещаемости через счетчики Яндекс.Метрика с маскированием IP | Опционально (с согласия) |
| **Маркетинговые (Marketing)** | Персонализация предложений по дисконтным лотам уступок | Опционально (с согласия) |

## 2. ПРИНЦИП ПРЕДВАРИТЕЛЬНОГО СОГЛАСИЯ (BLOCK-BEFORE-CONSENT)

2.1. До момента выражения явного согласия пользователя в баннере аналитические и маркетинговые скрипты НЕ запускаются и не передают технические идентификаторы.

2.2. Серверы сбора аналитики расположены исключительно в РФ (Яндекс Cloud). Передача cookie за пределы РФ запрещена.

## 3. УПРАВЛЕНИЕ НАСТРОЙКАМИ

3.1. Пользователь может в любой момент изменить настройки через баннер в нижней части экрана или кликом на «Файлы Cookie» в подвале сайта.`,

  'call-recording': `## 1. ПРАВОВЫЕ ОСНОВАНИЯ АУДИОЗАПИСИ ПЕРЕГОВОРОВ

1.1. В соответствии со статьей 23 Конституции Российской Федерации и Федеральным законом от 07.07.2003 № 126-ФЗ «О связи» {{company.name}} информирует всех участников телефонных переговоров о ведении аудиозаписи.

1.2. При каждом входящем и исходящем звонке с использованием телефонных номеров сервиса {{company.support_phone}} воспроизводится автоматическое звуковое уведомление: *«В целях контроля качества и безопасности сделок разговор записывается»*.

## 2. ИСПОЛЬЗОВАНИЕ ПОДМЕННЫХ И ВИРТУАЛЬНЫХ НОМЕРОВ

2.1. В целях предотвращения несанкционированного распространения прямых контактных данных продавцов и покупателей платформа использует механизм динамических виртуальных номеров-посредников.

2.2. Записи переговоров шифруются по стандарту AES-256 и хранятся на изолированных серверах в течение 3 (трех) лет для защиты законных интересов сторон при возникновении споров.`,

  developers: `## 1. ПРЕДМЕТ СОГЛАШЕНИЯ С ЗАСТРОЙЩИКАМИ

1.1. Настоящее Соглашение регламентирует информационно-технологическое взаимодействие между {{company.name}} (Оператор) и профессиональными застройщиками (девелоперами), осуществляющими строительство многоквартирных домов в соответствии с требованиями Федерального закона от 30.12.2004 № 214-ФЗ.

1.2. Оператор обеспечивает застройщику защищенный доступ к Личному кабинету застройщика (ЛКЗ) для оперативного согласования перевода долга и уступки прав по договорам участия в долевом строительстве.

## 2. ЭЛЕКТРОННЫЙ ДОКУМЕНТООБОРОТ И СВЕРКА

2.1. Застройщик осуществляет верификацию отсутствия задолженностей дольщика и подтверждает статус эскроу-счетов через защищенный шлюз API или электронную цифровую подпись (КЭП).`,

  'banks-api': `## 1. ИНТЕГРАЦИЯ БАНКОВСКОГО API И СБР

1.1. Настоящий регламент определяет протокол взаимодействия платформы DomExit с уполномоченными банками, осуществляющими открытие эскроу-счетов и проведение расчетов через Сервис безопасных расчетов (СБР).

1.2. Взаимодействие осуществляется по защищенному каналу TLS 1.3 с использованием взаимной аутентификации сторон (mTLS) и отечественных криптографических стандартов.

## 2. БЕЗАКЦЕПТНОЕ РАСКРЫТИЕ АККРЕДИТИВОВ

2.1. Банк раскрывает аккредитив на основании валидированного электронного штампа Федеральной службы государственной регистрации, кадастра и картографии (Росреестр) о регистрации перехода прав требований.`,

  'agents-b2b': `## 1. АГЕНТСКИЙ ДОГОВОР B2B (ЮЛ И ИП)

1.1. Агент (юридическое лицо или индивидуальный предприниматель) обязуется по поручению Принципала ({{company.name}}) привлекать потенциальных продавцов и покупателей прав требований по договорам участия в долевом строительстве (214-ФЗ).

1.2. Принципал выплачивает Агенту партнерское вознаграждение за каждый закрытый лот в соответствии с Тарифами партнерской сети, размещенными на сайте {{company.domain_url}}.`,

  'agents-smz': `## 1. АГЕНТСКИЙ ДОГОВОР-ОФЕРТА ДЛЯ САМОЗАНЯТЫХ (ФЛ И НПД)

1.1. Настоящий договор регулирует отношения между {{company.name}} и физическими лицами, применяющими специальный налоговый режим «Налог на профессиональный доход» (НПД) в соответствии с Федеральным законом от 27.11.2018 № 422-ФЗ.

1.2. Самозанятый агент обязуется формировать и передавать чек из мобильного приложения «Мой налог» не позднее дня получения партнерского вознаграждения. В случае непредставления чека Принципал удерживает компенсацию в соответствии со ст. 406.1 ГК РФ.`,

  cybersecurity: `## 1. СТАНДАРТЫ ИНФОРМАЦИОННОЙ БЕЗОПАСНОСТИ

1.1. Настоящий Регламент устанавливает политику информационной безопасности информационных систем {{company.name}} в соответствии с ГОСТ Р 57580.1-2017 и требованиями ФСТЭК России.

1.2. Все сотрудники и партнеры, имеющие доступ к закрытым контурам платформы, обязаны соблюдать режим коммерческой тайны и использовать многофакторную аутентификацию (2FA).

## 2. ПРОТОКОЛ РЕАГИРОВАНИЯ НА ИНЦИДЕНТЫ (SLA 6 ЧАСОВ)

2.1. При обнаружении любого факта несанкционированного доступа либо утечки данных служба безопасности обязана локализовать инцидент, уведомить руководство и направить отчет в уполномоченные органы в течение 6 (шести) часов.`,

  // Section 1: Basic Regulations
  'pep': `## 1. СФЕРА ДЕЙСТВИЯ СОГЛАШЕНИЯ
1.1. Настоящее Соглашение об использовании простой электронной подписи (далее — «Соглашение») регулирует порядок и условия применения простой электронной подписи (ПЭП) между Оператором платформы {{company.name}} (ОГРН {{company.ogrn}}, ИНН {{company.inn}}) и Пользователями сервиса.
1.2. Применение ПЭП осуществляется в строгом соответствии с Федеральным законом от 06.04.2011 № 63-ФЗ «Об электронной подписи» и статьей 160 Гражданского кодекса РФ.

## 2. ПРИЗНАНИЕ ЮРИДИЧЕСКОЙ СИЛЫ
2.1. Стороны безоговорочно признают, что любые электронные документы, заявления, оферты и согласия, подписанные Пользователем с использованием ключа ПЭП в личном кабинете или посредством одноразового SMS-кода / Push-уведомления, признаются равнозначными документам на бумажном носителе, подписанным собственноручной подписью.
2.2. Ключом ПЭП признается уникальная комбинация логина (номера мобильного телефона Пользователя) и одноразового авторизационного кода (пароля сессии).

## 3. ПОРЯДОК ПОДПИСАНИЯ ДОКУМЕНТОВ
3.1. Перед подписанием документа Пользователю предоставляется полный текст документа на экране устройства с возможностью ознакомления и сохранения.
3.2. Нажатие кнопки подтверждения («Подтвердить», «Отправить заявку», «Принять условия») с вводом проверочного кода фиксирует волеизъявление Пользователя в системном журнале платформы с сохранением временной метки (UTC+3), IP-адреса и криптографического хэша текста документа.`,

  'listing-rules': `## 1. ОБЩИЕ ТРЕБОВАНИЯ К ЛОТАМ
1.1. Настоящие Правила определяют требования к публикации предложений о переуступке прав требования по договорам участия в долевом строительстве (ДДУ) на платформе «DomExit».
1.2. К публикации допускаются исключительно объекты жилой и коммерческой недвижимости в строящихся многоквартирных домах, возводимых в соответствии с требованиями Федерального закона от 30.12.2004 № 214-ФЗ.

## 2. ПРЕМОДЕРАЦИЯ И ПРОВЕРКА ЧИСТОТЫ
2.1. Каждый Лот проходит обязательную предварительную юридическую модерацию куратором платформы до его появления в публичном каталоге.
2.2. Продавец обязан предоставить скан-копию зарегистрированного ДДУ с отметкой Росреестра и платежные поручения о внесении средств на эскроу-счет девелопера.
2.3. К публикации категорически не допускаются объекты, при приобретении которых были использованы средства материнского (семейного) капитала (256-ФЗ), либо объекты, обремененные притязаниями третьих лиц или судебными арестами.

## 3. ДОСТОВЕРНОСТЬ ПАРАМЕТРОВ
3.1. Указанный дисконт и рыночная цена сверяются с официальным прайс-листом застройщика на дату публикации. При изменении цен девелопера карточка Лота подлежит перерасчету.`,

  'recommendations': `## 1. ПРИМЕНЕНИЕ РЕКОМЕНДАТЕЛЬНЫХ ТЕХНОЛОГИЙ
1.1. Настоящие Правила разработаны во исполнение требований статьи 10.2-2 Федерального закона от 27.07.2006 № 149-ФЗ «Об информации, информационных технологиях и о защите информации» (в редакции Федерального закона от 31.07.2023 № 408-ФЗ).
1.2. Платформа «DomExit» использует алгоритмические рекомендательные технологии для персонализированного подбора инвестиционных лотов и встречных предложений покупки.

## 2. АЛГОРИТМЫ И КРИТЕРИИ РАНЖИРОВАНИЯ
2.1. Рекомендации формируются исключительно на основе явных параметров поиска, указанных Пользователем:
- Предпочтительный регион, город и административный район;
- Бюджет покупки (сумма наличных средств или лимит одобренной ипотеки);
- Срок выхода на сделку (48 часов или 1–2 недели);
- Статус аккредитации эскроу-банка (Сбербанк, ВТБ, ДОМ.РФ, Альфа-Банк).
2.2. Алгоритмы платформы не используют скрытые приоритеты и не ранжируют объекты на основании личных характеристик, не связанных с параметрами сделки цессии.
2.3. Адрес электронной почты для направления юридически значимых сообщений по вопросам рекомендательных технологий: {{company.privacy_email}}.`,

  'calculators-ai': `## 1. СТАТУС РАСЧЕТНЫХ ИНСТРУМЕНТОВ
1.1. Финансовые калькуляторы (расчет дисконта от цены застройщика, экономии по семейной ипотеке, доходности уступки и сервисного сбора 2.5%) носят исключительно информационно-ознакомительный характер и не являются офертой по смыслу ст. 437 ГК РФ.
1.2. Окончательные финансовые условия, график платежей и процентные ставки фиксируются исключительно в кредитном договоре уполномоченного банка и соглашении об уступке прав (цессии).

## 2. АЛГОРИТМИЧЕСКАЯ ОБРАБОТКА И ЗАЩИТА ДАННЫХ
2.1. Автоматизированные расчетные модули платформы осуществляют математический анализ и предварительную классификацию финансовых параметров сделки.
2.2. В соответствии со стандартами ГОСТ Р 57580 и требованиями ст. 7 Федерального закона № 152-ФЗ обработка любых данных Пользователя осуществляется в защищенном контуре с обязательным обезличиванием и защитой персональных сведений.`,

  // Section 2: Deal Regulations
  'deal-regulation': `## 1. ОБЩИЕ ПОЛОЖЕНИЯ
1.1. Настоящий Регламент устанавливает единый порядок подготовки, согласования и проведения сделок уступки прав требования (цессии) по договорам участия в долевом строительстве (ДДУ), заключаемым в рамках 214-ФЗ с применением безопасных расчетов СБР и счетов эскроу.
1.2. Оператор платформы {{company.name}} обеспечивает сквозное юридическое сопровождение, координацию сторон, взаимодействие с банками и регистрацию в Росреестре.

## 2. ЭТАПЫ СДЕЛКИ
2.1. **Этап 1: Юридический аудит.** Проверка правоспособности сторон, банкротных рисков по ЕФРСБ, истории платежей по ДДУ и задолженности перед застройщиком.
2.2. **Этап 2: Согласование с застройщиком.** Получение официальной справки о полной оплате (или остатке долга) и письменного согласия девелопера на перевод долга/уступку.
2.3. **Этап 3: Депонирование средств.** Открытие безотзывного аккредитива или сервиса безопасных расчетов (СБР) в уполномоченном банке. Средства покупателя блокируются до регистрации.
2.4. **Этап 4: Электронная регистрация.** Подача документов на государственную регистрацию в Росреестр через аккредитованный канал ЭДО.
2.5. **Этап 5: Раскрытие расчетов.** Перечисление средств продавцу (100% чистой цены) и сервисного сбора платформы 2.5% строго ПОСЛЕ внесения регистрационной записи в ЕГРН.`,

  'seller-offer': `## 1. ПРЕДМЕТ СОГЛАШЕНИЯ С ПРОДАВЦОМ
1.1. Оператор платформы {{company.name}} обязуется оказать Продавцу (Цеденту) комплекс услуг по поиску покупателя, предпродажной подготовке Лота, согласованию с девелопером и сопровождению сделки уступки по 214-ФЗ.
1.2. Сервисный сбор с Продавца составляет **0% (Ноль рублей)**. Продавец получает полную сумму, согласованную в паспорте Лота, без каких-либо скрытых вычетов или удержаний.

## 2. ГАРАНТИЯ БЕЗОПАСНОСТИ РАСЧЕТОВ
2.1. Переход прав требования регистрируется в Росреестре только после 100% депонирования покупной цены на защищенном банковском счете (аккредитив / СБР).
2.2. Раскрытие денежных средств в пользу Продавца осуществляется банком в автоматическом режиме в течение 24 часов с момента получения выписки из ЕГРН.`,

  'buyer-offer': `## 1. ПРЕДМЕТ ДОГОВОРА-ОФЕРТЫ С ПОКУПАТЕЛЕМ
1.1. Настоящая публичная оферта регулирует оказание Покупателю (Цессионарию) услуг по бронированию Лота, проведению 42-параметрического аудита чистоты ДДУ, организации безопасных расчетов и сопровождению перехода прав в Росреестре.
1.2. Стоимость услуг Оператора составляет фиксированные **2.5% (два с половиной процента)** от суммы договора уступки.

## 2. УСЛОВИЕ ОПЛАТЫ ПОСЛЕ РЕГИСТРАЦИИ
2.1. Вознаграждение Оператора выплачивается Покупателем исключительно как третий транш банковского аккредитива / СБР строго ПОСЛЕ успешной государственной регистрации договора уступки в Росреестре.
2.2. В случае отказа Росреестра в регистрации либо выявления неустранимых юридических пороков объекта, денежные средства Покупателя в полном объеме возвращаются банком со специального счета.`,

  'escrow-registration': `## 1. РЕГЛАМЕНТ БЕЗНАЛИЧНЫХ РАСЧЕТОВ
1.1. Все денежные расчеты между Цедентом и Цессионарием производятся исключительно в безналичном порядке через лицензированные банковские учреждения Российской Федерации с использованием безотзывных покрытых аккредитивов либо Сервиса безопасных расчетов (СБР).
1.2. Расчеты наличными денежными средствами категорически исключены и не сопровождаются платформой.

## 2. ЭЛЕКТРОННОЕ ВЗАИМОДЕЙСТВИЕ С РОСРЕЕСТРОМ
2.1. Пакет документов направляется на государственную регистрацию в территориальное управление Росреестра в форме электронных документов, подписанных усиленными квалифицированными электронными подписями (УКЭП) сторон либо через уполномоченного оператора ЭДО.
2.2. Моментом надлежащего исполнения сделки признается дата внесения в Единый государственный реестр недвижимости (ЕГРН) записи о государственной регистрации соглашения об уступке прав по ДДУ.`,

  'legal-audit-rules': `## 1. МЕТОДОЛОГИЯ ЮРИДИЧЕСКОЙ ПРОВЕРКИ
1.1. Настоящий Регламент закрепляет единые стандарты проверки юридической чистоты объектов ДДУ, реализуемых через сервис «DomExit». Аудит осуществляется по 5 ключевым разделам правовой безопасности (214-ФЗ / 127-ФЗ).

## 2. КЛЮЧЕВЫЕ БЛОКИ АУДИТА
2.1. **Банкротный аудит:** проверка Цедента и застройщика по Единому федеральному реестру сведений о банкротстве (ЕФРСБ), реестру дисквалифицированных лиц и картотеке арбитражных дел (КАД Арбитр).
2.2. **Судебный и долговой аудит:** проверка исполнительных производств Федеральной службы судебных приставов (ФССП), дел судов общей юрисдикции по месту регистрации продавца и нахождения объекта.
2.3. **Финансовая выверка по ДДУ:** проверка выписок по счету эскроу, справок девелопера об исполнении обязательств по оплате и согласий супругов/сособственников.`,

  // Section 3: Privacy Consents
  'consent-transfer': `## СОГЛАСИЕ НА ПЕРЕДАЧУ ПЕРСОНАЛЬНЫХ ДАННЫХ ТРЕТЬИМ ЛИЦАМ
Действуя свободно, своей волей и в своем интересе, Пользователь дает согласие Оператору {{company.name}} (ИНН {{company.inn}}, ОГРН {{company.ogrn}}, адрес: {{company.legal_address}}) на передачу своих персональных данных следующим категориям третьих лиц:
1. **Уполномоченным банкам-партнерам** (ПАО Сбербанк, Банк ВТБ (ПАО), АО «Банк ДОМ.РФ», АО «АЛЬФА-БАНК») — в целях открытия аккредитива, эскроу-расчетов и проверки кредитоспособности;
2. **Застройщикам (девелоперам)** многоквартирных домов — в целях уведомления о намерении уступки прав по ДДУ, получения согласия застройщика и сверки взаиморасчетов;
3. **Операторам электронного документооборота и удостоверяющим центрам** — в целях выпуска электронных подписей и подачи документов на регистрацию в Росреестр.
Настоящее согласие действует до достижения целей обработки либо до момента его отзыва Пользователем.`,

  // Section 5: Compliance and AML
  'aml-kyc': `## 1. ПОЛИТИКА ПРОТИВОДЕЙСТВИЯ ЛЕГАЛИЗАЦИИ ДОХОДОВ (ПОД/ФТ)
1.1. Настоящая Политика регламентирует меры должной осмотрительности и процедуры идентификации клиентов платформы «DomExit» в соответствии с Федеральным законом от 07.08.2001 № 115-ФЗ «О противодействии легализации (отмыванию) доходов, полученных преступным путем, и финансированию терроризма».
1.2. Оператор {{company.name}} придерживается принципа абсолютного соблюдения законодательства и нулевой толерантности к сомнительным операциям.

## 2. ИДЕНТИФИКАЦИЯ И ПРОВЕРКА КОНТРАГЕНТОВ
2.1. До проведения сделки цессии Оператор осуществляет идентификацию физических и юридических лиц, бенефициарных владельцев и представителей сторон.
2.2. Проводится проверка участников сделки по перечням лиц, причастных к экстремистской деятельности или терроризму, формируемым Росфинмониторингом, а также санкционным спискам.
2.3. Операции на сумму 5 000 000 рублей и более подлежат дополнительному финансовому контролю в соответствии с требованиями Банка России и законодательства РФ.`,

  'anti-corruption': `## 1. ЦЕЛИ И ПРИНЦИПЫ АНТИКОРРУПЦИОННОЙ ПОЛИТИКИ
1.1. Антикоррупционная политика ООО «ДОМЭКЗИТ» разработана в соответствии со статьей 13.3 Федерального закона от 25.12.2008 № 273-ФЗ «О противодействии коррупции» и методическими рекомендациями Министерства труда и социальной защиты РФ.
1.2. Компания провозглашает принцип неприятия коррупции в любых формах и проявлениях (принцип «нулевой терпимости») при взаимодействии с государственными органами, застройщиками, банками и клиентами.

## 2. ОБЯЗАННОСТИ СОТРУДНИКОВ И КУРАТОРОВ
2.1. Сотрудникам и партнерам платформы строго запрещается предлагать, обещать, давать или принимать незаконные финансовые вознаграждения, подарки или преференции.
2.2. Любые выплаты агентам и партнерам осуществляются исключительно на основании официальных договоров по безналичному расчету с уплатой всех установленных налогов и сборов.
2.3. Лица, располагающие сведениями о коррупционных правонарушениях, могут направить сообщение на конфиденциальный адрес комплаенс-контроля: {{company.privacy_email}}.`,

  'operator-card': `## ОФИЦИАЛЬНАЯ КАРТОЧКА РЕКВИЗИТОВ ОПЕРАТОРА ПЛАТФОРМЫ
В соответствии с требованиями статьи 10.2 Федерального закона от 27.07.2006 № 149-ФЗ «Об информации, информационных технологиях и о защите информации»:

| Реквизит | Официальные сведения |
| :--- | :--- |
| **Полное наименование** | {{company.name}} |
| **Сокращенное наименование** | {{company.short_name}} |
| **Организационно-правовая форма** | Общество с ограниченной ответственностью |
| **ОГРН** | {{company.ogrn}} |
| **ИНН / КПП** | {{company.inn}} / {{company.kpp}} |
| **Юридический адрес** | {{company.legal_address}} |
| **Офис урегулирования расчетов (Москва)** | {{company.moscow_office}} |
| **Генеральный директор** | {{company.dpo_name}} |
| **Ответственный за обработку ПДн (DPO)** | {{company.dpo_name}} ({{company.privacy_email}}) |
| **Телефон горячей линии** | {{company.support_phone}} |
| **Официальный email** | {{company.legal_email}} |
| **Банковские реквизиты** | {{company.bank_details}} |
| **Официальный веб-сайт** | {{company.domain_url}} |
| **Хостинг и ЦОД** | {{company.hosting_info}} |`,

  'promotions': `## 1. РЕГЛАМЕНТ ПРОВЕДЕНИЯ АКЦИЙ
1.1. Настоящие Правила регулируют порядок проведения рекламных акций, программ мотивации партнеров и специальных предложений на платформе «DomExit».
1.2. Организатором всех маркетинговых акций выступает {{company.name}} (ОГРН {{company.ogrn}}).

## 2. ПАРТНЕРСКАЯ ПРОГРАММА (БОНУС 30 000 РУБЛЕЙ)
2.1. В рамках постоянно действующей программы лояльности партнерам-брокерам, риелторам и агентам выплачивается вознаграждение в размере 30 000 (тридцать тысяч) рублей за каждого привлеченного Продавца ДДУ, вышедшего на сделку.
2.2. Выплата вознаграждения производится в безналичном порядке в течение 3 рабочих дней после завершения взаиморасчетов по сделке в Росреестре.
2.3. Условия текущих промо-акций публикуются на странице {{company.domain_url}}/partners.`,

};

export class LegalRepository {
  /**
   * 1. Legal Settings Management
   */
  static async getSettings(): Promise<LegalSettings> {
    const existing = await DatabaseGateway.getById<LegalSettings>(
      SETTINGS_COLLECTION,
      SETTINGS_SINGLETON_ID,
      [DEFAULT_LEGAL_SETTINGS]
    );
    if (!existing) {
      return DEFAULT_LEGAL_SETTINGS;
    }
    return existing;
  }

  static async updateSettings(updates: Partial<LegalSettings>): Promise<LegalSettings> {
    const current = await this.getSettings();
    const merged: LegalSettings = {
      ...current,
      ...updates,
      id: SETTINGS_SINGLETON_ID,
      updated_at: new Date().toISOString(),
    };
    await DatabaseGateway.save<LegalSettings>(SETTINGS_COLLECTION, merged);
    return merged;
  }

  /**
   * 2. Legal Documents Management
   */
  private static interpolateDoc(doc: LegalDocument, settings: LegalSettings): LegalDocument {
    return {
      ...doc,
      title: substituteLegalVariables(doc.title, settings),
      short_title: substituteLegalVariables(doc.short_title, settings),
      subtitle_badge: substituteLegalVariables(doc.subtitle_badge, settings),
      legal_basis: substituteLegalVariables(doc.legal_basis, settings),
      summary_box_title: doc.summary_box_title
        ? substituteLegalVariables(doc.summary_box_title, settings)
        : doc.summary_box_title,
      summary_box_items: Array.isArray(doc.summary_box_items)
        ? doc.summary_box_items.map((item) => substituteLegalVariables(item, settings))
        : doc.summary_box_items,
    };
  }

  static async getDocuments(filter?: {
    stage?: LegalDocumentStage;
    is_visible?: boolean;
  }): Promise<LegalDocument[]> {
    const [all, settings] = await Promise.all([
      DatabaseGateway.getAll<LegalDocument>(DOCUMENTS_COLLECTION, INITIAL_LEGAL_DOCUMENTS),
      this.getSettings(),
    ]);
    const list = all && all.length > 0 ? all : INITIAL_LEGAL_DOCUMENTS;
    return list
      .filter((doc) => {
        if (filter?.stage && doc.stage !== filter.stage) return false;
        if (filter?.is_visible !== undefined && doc.is_visible !== filter.is_visible) return false;
        return true;
      })
      .map((doc) => this.interpolateDoc(doc, settings));
  }

  static async getDocumentBySlug(slug: string): Promise<LegalDocument | null> {
    const cleanSlug = (slug || '').toLowerCase().trim();
    if (!cleanSlug) return null;
    const [all, settings] = await Promise.all([
      DatabaseGateway.getAll<LegalDocument>(DOCUMENTS_COLLECTION, INITIAL_LEGAL_DOCUMENTS),
      this.getSettings(),
    ]);
    const list = all && all.length > 0 ? all : INITIAL_LEGAL_DOCUMENTS;
    const match = (d: LegalDocument) =>
      d.slug.toLowerCase() === cleanSlug ||
      d.id.toLowerCase() === cleanSlug ||
      d.id.toLowerCase() === `doc-${cleanSlug}` ||
      cleanSlug === `doc-${d.slug.toLowerCase()}`;

    const found = list.find(match) || INITIAL_LEGAL_DOCUMENTS.find(match) || null;
    return found ? this.interpolateDoc(found, settings) : null;
  }

  static async saveDocument(doc: Partial<LegalDocument> & { slug: string; title: string }): Promise<LegalDocument> {
    await this.ensureInitialized();
    const existing = await this.getDocumentBySlug(doc.slug);
    const updated: LegalDocument = {
      id: existing?.id || doc.id || `doc-${doc.slug}-${Date.now()}`,
      code: doc.code || existing?.code || '1.0',
      slug: doc.slug,
      title: doc.title,
      short_title: doc.short_title || existing?.short_title || doc.title,
      subtitle_badge: doc.subtitle_badge || existing?.subtitle_badge || 'ФЕДЕРАЛЬНЫЙ ЗАКОН № 152-ФЗ',
      legal_basis: doc.legal_basis || existing?.legal_basis || 'Законодательство РФ',
      summary_box_title: doc.summary_box_title || existing?.summary_box_title || 'Ключевые условия:',
      summary_box_items: doc.summary_box_items || existing?.summary_box_items || [],
      category: doc.category || existing?.category || 'general',
      stage: doc.stage || existing?.stage || 'stage_1',
      is_visible: doc.is_visible !== undefined ? doc.is_visible : existing?.is_visible ?? true,
      show_in_footer: doc.show_in_footer !== undefined ? doc.show_in_footer : existing?.show_in_footer ?? false,
      active_revision_id: doc.active_revision_id || existing?.active_revision_id || '',
      active_version: doc.active_version || existing?.active_version || '1.0',
      active_sha256: doc.active_sha256 || existing?.active_sha256 || '',
      updated_at: new Date().toISOString(),
    };
    await DatabaseGateway.save<LegalDocument>(DOCUMENTS_COLLECTION, updated);
    return updated;
  }

  /**
   * 3. Revisions & Cryptographic Hash Management
   */
  static async getRevisions(documentSlug?: string): Promise<LegalRevision[]> {
    const all = await DatabaseGateway.getAll<LegalRevision>(REVISIONS_COLLECTION, []);
    if (!documentSlug) return all;
    return all.filter((r) => r.document_slug.toLowerCase() === documentSlug.toLowerCase());
  }

  static async getRevisionById(id: string): Promise<LegalRevision | null> {
    return DatabaseGateway.getById<LegalRevision>(REVISIONS_COLLECTION, id, []);
  }

  static async getRevisionBySlugAndVersion(slug: string, version: string): Promise<LegalRevision | null> {
    const revs = await this.getRevisions(slug);
    return revs.find((r) => r.version_number === version) || null;
  }

  static async getActiveRevisionForDocument(documentSlug: string): Promise<LegalRevision | null> {
    const doc = await this.getDocumentBySlug(documentSlug);
    if (!doc) return null;

    let active: LegalRevision | null = null;
    if (doc.active_revision_id) {
      active = await this.getRevisionById(doc.active_revision_id);
    }
    if (!active) {
      const all = await this.getRevisions(doc.slug);
      active =
        all.find((r) => r.status === 'published') ||
        all[0] ||
        null;
    }

    if (!active) {
      // Instant synthetic revision fallback from canonical bundled markdown (0ms latency, zero 401/403)
      const settings = await this.getSettings();
      const raw =
        INITIAL_LEGAL_RAW_CONTENTS[doc.slug] ||
        `## 1. ОБЩИЕ ПОЛОЖЕНИЯ\n\n1.1. Документ ${doc.title}. Утвержден в установленном законом порядке.`;
      const rendered = substituteLegalVariables(raw, settings);
      active = {
        id: doc.active_revision_id || `rev-${doc.slug}-${doc.active_version.replace(/\./g, '_')}`,
        document_id: doc.id,
        document_slug: doc.slug,
        document_title: doc.title,
        version_number: doc.active_version,
        status: 'published',
        change_note: 'Базовая утвержденная редакция платформы',
        is_material_change: false,
        raw_content: raw,
        rendered_snapshot: rendered,
        company_variables_snapshot: settings,
        sha256_hash: doc.active_sha256 || 'e89c094d4850c95ef3930438cf15d3fa96637ce02047ff5b97d1052219762111',
        effective_from: doc.updated_at || '2026-03-01T00:00:00.000Z',
        effective_to: null,
        created_by: 'Генеральный директор',
        created_at: doc.updated_at || '2026-03-01T00:00:00.000Z',
      };
    } else {
      const settings = await this.getSettings();
      active = {
        ...active,
        raw_content: substituteLegalVariables(active.raw_content || active.rendered_snapshot || '', settings),
        rendered_snapshot: substituteLegalVariables(active.rendered_snapshot || active.raw_content || '', settings),
      };
    }

    return active;
  }

  /**
   * Save a draft revision (does NOT affect the public published version)
   */
  static async saveDraftRevision(params: {
    documentId: string;
    documentSlug: string;
    documentTitle: string;
    versionNumber: string;
    rawContent: string;
    changeNote?: string;
    isMaterialChange?: boolean;
    createdBy?: string;
  }): Promise<LegalRevision> {
    await this.ensureInitialized();
    const settings = await this.getSettings();
    const rendered = substituteLegalVariables(params.rawContent, settings);
    const hash = await computeSha256(rendered);

    const draft: LegalRevision = {
      id: `rev-${params.documentSlug}-draft-${Date.now()}`,
      document_id: params.documentId,
      document_slug: params.documentSlug,
      document_title: params.documentTitle,
      version_number: params.versionNumber,
      status: 'draft',
      change_note: params.changeNote || 'Черновик изменений',
      is_material_change: Boolean(params.isMaterialChange),
      raw_content: params.rawContent,
      rendered_snapshot: rendered,
      company_variables_snapshot: settings,
      sha256_hash: hash,
      effective_from: new Date().toISOString(),
      effective_to: null,
      created_by: params.createdBy || 'Администратор DomExit',
      created_at: new Date().toISOString(),
    };

    await DatabaseGateway.save<LegalRevision>(REVISIONS_COLLECTION, draft);
    return draft;
  }

  /**
   * Publishes a new revision:
   * 1. Freezes company variables into rendered snapshot.
   * 2. Computes true SHA-256 cryptographic hash.
   * 3. Sets previous active revision status to 'archived' with effective_to = now.
   * 4. Updates legal_documents with active_revision_id, active_version, active_sha256.
   */
  static async publishNewRevision(params: {
    documentSlug: string;
    versionNumber: string;
    changeNote: string;
    isMaterialChange: boolean;
    rawContent: string;
    createdBy?: string;
  }): Promise<{ document: LegalDocument; revision: LegalRevision }> {
    await this.ensureInitialized();
    const doc = await this.getDocumentBySlug(params.documentSlug);
    if (!doc) {
      throw new Error(`Документ со slug "${params.documentSlug}" не найден`);
    }

    const settings = await this.getSettings();
    const renderedSnapshot = substituteLegalVariables(params.rawContent, settings);
    const sha256 = await computeSha256(renderedSnapshot);
    const nowIso = new Date().toISOString();

    // 1. Archive the previous active revision
    const existingRevs = await this.getRevisions(params.documentSlug);
    for (const rev of existingRevs) {
      if (rev.status === 'published') {
        rev.status = 'archived';
        rev.effective_to = nowIso;
        await DatabaseGateway.save<LegalRevision>(REVISIONS_COLLECTION, rev);
      }
    }

    // 2. Create and save the new published revision
    const newRevId = `rev-${params.documentSlug}-${params.versionNumber.replace(/\./g, '_')}-${Date.now()}`;
    const newRevision: LegalRevision = {
      id: newRevId,
      document_id: doc.id,
      document_slug: doc.slug,
      document_title: doc.title,
      version_number: params.versionNumber,
      status: 'published',
      change_note: params.changeNote,
      is_material_change: params.isMaterialChange,
      raw_content: params.rawContent,
      rendered_snapshot: renderedSnapshot,
      company_variables_snapshot: settings,
      sha256_hash: sha256,
      effective_from: nowIso,
      effective_to: null,
      created_by: params.createdBy || 'Генеральный директор',
      created_at: nowIso,
    };
    await DatabaseGateway.save<LegalRevision>(REVISIONS_COLLECTION, newRevision);

    // 3. Update the parent document
    doc.active_revision_id = newRevId;
    doc.active_version = params.versionNumber;
    doc.active_sha256 = sha256;
    doc.updated_at = nowIso;
    await DatabaseGateway.save<LegalDocument>(DOCUMENTS_COLLECTION, doc);

    return { document: doc, revision: newRevision };
  }

  /**
   * 4. User Consent Logging (152-FZ / 38-FZ)
   */
  static async logUserConsent(consent: {
    user_id?: string;
    user_name?: string;
    phone?: string;
    email?: string;
    action_type: UserConsentLog['action_type'];
    consented_documents: {
      document_slug: string;
      revision_version?: string;
      sha256_hash?: string;
      is_accepted: boolean;
    }[];
    user_agent?: string;
    ip_masked?: string;
  }): Promise<UserConsentLog> {
    const docs = await this.getDocuments();
    const docMap = new Map<string, LegalDocument>();
    docs.forEach((d) => docMap.set(d.slug, d));

    const enrichedConsents = consent.consented_documents.map((c) => {
      const parent = docMap.get(c.document_slug);
      return {
        document_slug: c.document_slug,
        revision_version: c.revision_version || parent?.active_version || '1.0',
        sha256_hash: c.sha256_hash || parent?.active_sha256 || 'sha256-pending',
        is_accepted: c.is_accepted,
      };
    });

    const log: UserConsentLog = {
      id: `consent-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      user_id: consent.user_id || 'guest',
      user_name: consent.user_name || 'Посетитель сайта',
      phone: consent.phone || '',
      email: consent.email || '',
      action_type: consent.action_type,
      consented_documents: enrichedConsents,
      user_agent: consent.user_agent || (typeof navigator !== 'undefined' ? navigator.userAgent : 'Server'),
      ip_masked: consent.ip_masked || '127.0.0.1 (Локальный контур РФ)',
      created_at: new Date().toISOString(),
    };

    await DatabaseGateway.create<UserConsentLog>(CONSENT_LOGS_COLLECTION, log);
    return log;
  }

  static async getUserConsentLogs(searchQuery?: string): Promise<UserConsentLog[]> {
    const all = await DatabaseGateway.getAll<UserConsentLog>(CONSENT_LOGS_COLLECTION, []);
    // Sort latest first
    const sorted = [...all].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
    if (!searchQuery) return sorted;
    const q = searchQuery.toLowerCase().trim();
    return sorted.filter(
      (l) =>
        l.user_name.toLowerCase().includes(q) ||
        l.phone.toLowerCase().includes(q) ||
        l.email.toLowerCase().includes(q) ||
        l.action_type.toLowerCase().includes(q)
    );
  }

  /**
   * Helper: Seeds initial legal documents and revisions if database is empty
   */
  private static isInitialized = false;
  static async ensureInitialized(): Promise<void> {
    if (this.isInitialized) return;
    try {
      // 1. Ensure settings exist
      const existingSettings = await DatabaseGateway.getById<LegalSettings>(
        SETTINGS_COLLECTION,
        SETTINGS_SINGLETON_ID,
        []
      );
      if (!existingSettings) {
        await DatabaseGateway.save<LegalSettings>(SETTINGS_COLLECTION, DEFAULT_LEGAL_SETTINGS);
      }

      // 2. Ensure all 26 canonical documents exist and are synchronized
      const existingDocs = await DatabaseGateway.getAll<LegalDocument>(DOCUMENTS_COLLECTION, []);
      const existingMap = new Map<string, LegalDocument>();
      existingDocs.forEach((d) => existingMap.set(d.slug.toLowerCase(), d));

      for (const initialDoc of INITIAL_LEGAL_DOCUMENTS) {
        const existing = existingMap.get(initialDoc.slug.toLowerCase());
        if (!existing) {
          await DatabaseGateway.save<LegalDocument>(DOCUMENTS_COLLECTION, initialDoc);
        } else if (existing.code !== initialDoc.code || existing.category !== initialDoc.category) {
          // Keep code and category strictly synced to the 7-section canonical map
          await DatabaseGateway.save<LegalDocument>(DOCUMENTS_COLLECTION, {
            ...existing,
            code: initialDoc.code,
            category: initialDoc.category,
            stage: initialDoc.stage,
          });
        }
      }

      // 3. Ensure initial revisions exist with computed SHA-256 hashes
      const existingRevisions = await DatabaseGateway.getAll<LegalRevision>(REVISIONS_COLLECTION, []);
      if (existingRevisions.length === 0) {
        const settings = existingSettings || DEFAULT_LEGAL_SETTINGS;
        for (const doc of INITIAL_LEGAL_DOCUMENTS) {
          const raw = INITIAL_LEGAL_RAW_CONTENTS[doc.slug] || `## 1. ОБЩИЕ ПОЛОЖЕНИЯ\n\n1.1. Документ ${doc.title}.`;
          const rendered = substituteLegalVariables(raw, settings);
          const hash = await computeSha256(rendered);

          const rev: LegalRevision = {
            id: doc.active_revision_id,
            document_id: doc.id,
            document_slug: doc.slug,
            document_title: doc.title,
            version_number: doc.active_version,
            status: 'published',
            change_note: 'Базовая утвержденная редакция платформы',
            is_material_change: false,
            raw_content: raw,
            rendered_snapshot: rendered,
            company_variables_snapshot: settings,
            sha256_hash: hash,
            effective_from: '2026-03-01T00:00:00.000Z',
            effective_to: null,
            created_by: 'Генеральный директор',
            created_at: '2026-03-01T00:00:00.000Z',
          };
          await DatabaseGateway.save<LegalRevision>(REVISIONS_COLLECTION, rev);
        }
      }

      this.isInitialized = true;
    } catch (err) {
      console.warn('[LegalRepository] Initialization notice:', err);
    }
  }
}

export interface LegalEnTranslation {
  title: string;
  short_title: string;
  subtitle_badge: string;
  legal_basis: string;
  summary_box_title: string;
  summary_box_items: string[];
  body: string;
}

export const LEGAL_EN_TRANSLATIONS: Record<string, LegalEnTranslation> = {
  terms: {
    title: 'Terms of Service & Public Offer of the DomExit Platform',
    short_title: 'Terms of Service',
    subtitle_badge: 'PUBLIC OFFER & PLATFORM RULES (ART. 437 CIVIL CODE RF)',
    legal_basis: 'Civil Code of the Russian Federation (Arts. 428, 435, 437, 438), Federal Law No. 214-FZ',
    summary_box_title: 'Key DomExit Terms:',
    summary_box_items: [
      'Strictly 214-FZ deals: only state-registered Shared Construction Agreements (DDU).',
      '0% seller commission: the seller receives 100% of the declared capital return with zero hidden deductions.',
      '2.5% buyer service fee: paid by the buyer strictly as the 3rd tranche of the bank letter of credit / escrow AFTER Rosreestr registration.',
      'Bank-isolated settlements: all funds are processed via licensed partner banks (Sberbank, VTB, DOM.RF, Alfa-Bank).',
    ],
    body: `## 1. GENERAL PROVISIONS\n\n1.1. This Public Offer governs the use of the DomExit platform operated by {{company.name}} (OGRN {{company.ogrn}}, INN {{company.inn}}).\n\n1.2. The platform provides digital matching, 5-axis 214-FZ/127-FZ legal due diligence, and escrow/letter-of-credit coordination for DDU assignments.\n\n## 2. FEES & SETTLEMENT\n\n2.1. Seller participation is 0% commission (100% capital return).\n\n2.2. Buyer pays a 2.5% service fee strictly upon state registration of the assignment in Rosreestr.\n\n## 3. OPERATOR CONTACT\n\n3.1. Legal address: {{company.legal_address}}. Inquiries: {{company.legal_email}}.`,
  },
  privacy: {
    title: 'Personal Data Processing & Protection Policy (152-FZ)',
    short_title: 'Privacy Policy',
    subtitle_badge: 'FEDERAL LAW NO. 152-FZ ON PERSONAL DATA • ROSKOMNADZOR COMPLIANCE',
    legal_basis: 'Federal Law No. 152-FZ of 27.07.2006, FSTEC Order No. 21, Roskomnadzor Order No. 179',
    summary_box_title: 'Data Protection & Localization Guarantees:',
    summary_box_items: [
      'Russian data localization: databases and S3 vaults are hosted in Yandex Cloud (Russia, UZ-1 security level).',
      'No cross-border transfers: personal data is never transferred outside the Russian Federation.',
      'Purpose limitation: data is processed solely for DDU evaluation, assignment execution, and 115-FZ compliance.',
      'Right of revocation: processing stops and data is destroyed within 30 days upon request.',
    ],
    body: `## 1. DATA CONTROLLER\n\n1.1. Personal data operator: {{company.name}} (OGRN {{company.ogrn}}, INN {{company.inn}}, DPO: {{company.dpo_name}}).\n\n1.2. Privacy inquiries: {{company.privacy_email}}.\n\n## 2. LOCALIZATION & SECURITY\n\n2.1. All primary databases are localized within the Russian Federation in compliance with Art. 18(5) of Federal Law No. 152-FZ.\n\n2.2. Access to sensitive documents is encrypted and restricted to authorized compliance curators.`,
  },
  'consent-pd': {
    title: 'Consent to Personal Data Processing on DomExit',
    short_title: 'PD Processing Consent',
    subtitle_badge: 'ARTICLE 9 OF FEDERAL LAW NO. 152-FZ',
    legal_basis: 'Article 9 of Federal Law No. 152-FZ of 27.07.2006',
    summary_box_title: 'Scope of Personal Data Consent:',
    summary_box_items: [
      'Explicit, informed consent given upon submitting web forms on DomExit.',
      'Data categories: full name, phone, email, passport details, DDU and escrow information.',
      'Valid until revoked by the data subject via the Client Portal or email to {{company.privacy_email}}.',
    ],
    body: `## 1. SUBJECT & OPERATOR\n\n1.1. The user grants {{company.name}} ({{company.legal_address}}) consent to process personal data for DDU assignment evaluation, matching, and deal execution.\n\n## 2. REVOCATION\n\n2.1. Consent may be revoked at any time by sending a notice to {{company.privacy_email}}.`,
  },
  'consent-ads': {
    title: 'Consent to Informational & Marketing Communications (Art. 18, 38-FZ)',
    short_title: 'Advertising Consent (38-FZ)',
    subtitle_badge: 'ARTICLE 18 OF FEDERAL LAW NO. 38-FZ ON ADVERTISING',
    legal_basis: 'Article 18 of Federal Law No. 38-FZ of 13.03.2006',
    summary_box_title: 'Optional Marketing Consent:',
    summary_box_items: [
      'Strictly optional: not required to access core DomExit services.',
      'Channels: SMS, Telegram/MAX, email digests, and discounted assignment alerts.',
      '1-click opt-out: instant unsubscribe in the Client Portal or within 24 hours via {{company.privacy_email}}.',
    ],
    body: `## 1. VOLUNTARY COMMUNICATIONS\n\n1.1. By opting in, the user agrees to receive notifications about new verified DDU assignments and bank rates from {{company.short_name}}.\n\n1.2. You can unsubscribe at any time in your Client Portal or by emailing {{company.privacy_email}}.`,
  },
  'consent-distribution': {
    title: 'Consent to Processing Personal Data Permitted for Dissemination (Art. 10.1, 152-FZ)',
    short_title: 'Data Dissemination Consent',
    subtitle_badge: 'ARTICLE 10.1 OF FEDERAL LAW NO. 152-FZ',
    legal_basis: 'Article 10.1 of Federal Law No. 152-FZ of 27.07.2006',
    summary_box_title: 'Anonymized Publication Rules:',
    summary_box_items: [
      'Anonymized by default: surnames, apartment numbers, and passport details are never published.',
      'Published fields: first name, city, residential complex, capital saved, and approved review text.',
      'Subject may prohibit third-party transfer or revoke consent at any time.',
    ],
    body: `## 1. DISSEMINATION TERMS\n\n1.1. Applies strictly to anonymized case studies and verified client testimonials published on {{company.domain_url}}.\n\n1.2. Revocation is processed immediately upon notice to {{company.privacy_email}}.`,
  },
  cookies: {
    title: 'Cookie & Web Analytics Usage Policy',
    short_title: 'Cookie Policy',
    subtitle_badge: 'BLOCK-BEFORE-CONSENT PRINCIPLE • 152-FZ',
    legal_basis: 'Federal Law No. 152-FZ, Roskomnadzor Web Analytics Guidelines',
    summary_box_title: 'Cookie Categories:',
    summary_box_items: [
      'Essential session cookies: required for authentication, security, and Client Portal state.',
      'Analytics cookies: enabled only after explicit banner consent with IP anonymization.',
      'Marketing trackers: activated strictly upon explicit opt-in.',
    ],
    body: `## 1. COOKIE CATEGORIES\n\n1.1. Essential cookies ensure secure session handling on {{company.domain_url}}.\n\n1.2. Analytical cookies are blocked prior to explicit user consent.`,
  },
  'call-recording': {
    title: 'Virtual Phone Numbers & Call Recording Policy',
    short_title: 'Call Recording Policy',
    subtitle_badge: 'ARTICLE 23 CONSTITUTION RF • FEDERAL LAW NO. 126-FZ ON COMMUNICATIONS',
    legal_basis: 'Constitution RF (Art. 23), Federal Law No. 126-FZ, Federal Law No. 152-FZ',
    summary_box_title: 'Call Recording Standards:',
    summary_box_items: [
      'Mandatory voice notice at the start of every call for quality and deal security.',
      'Virtual proxy numbers protect client phone numbers from spam and leaks.',
      'Encrypted retention up to 3 years for dispute resolution, accessible only to compliance officers.',
    ],
    body: `## 1. AUDIO RECORDING & PROXY NUMBERS\n\n1.1. All calls with {{company.short_name}} curators are preceded by a recording notice and stored encrypted for dispute resolution.`,
  },
  pep: {
    title: 'Simple Electronic Signature (PEP) Agreement (63-FZ)',
    short_title: 'PEP Agreement (63-FZ)',
    subtitle_badge: 'FEDERAL LAW NO. 63-FZ ON ELECTRONIC SIGNATURE • ART. 160 CIVIL CODE RF',
    legal_basis: 'Federal Law No. 63-FZ of 06.04.2011, Art. 160 Civil Code RF',
    summary_box_title: 'Legal Equivalence of PEP:',
    summary_box_items: [
      'Actions confirmed via one-time SMS/email codes in the Client Portal carry full legal force.',
      'Authentication via verified phone/email and session key.',
      'Immutable audit log records timestamp, IP, and SHA-256 document digest.',
    ],
    body: `## 1. ELECTRONIC SIGNATURE RECOGNITION\n\n1.1. Under Federal Law No. 63-FZ, documents signed with a one-time verification code in {{company.domain_url}} are legally equivalent to handwritten signatures.`,
  },
  'listing-rules': {
    title: 'Lot Listing, Pre-Moderation & Verification Rules',
    short_title: 'Listing & Moderation Rules',
    subtitle_badge: 'DDU ASSIGNMENT VERIFICATION STANDARD',
    legal_basis: 'Civil Code RF (Ch. 24), Federal Law No. 214-FZ',
    summary_box_title: 'Listing Requirements:',
    summary_box_items: [
      'Mandatory pre-moderation: EGRN extract and developer payment certificate checked prior to publishing.',
      'No maternity capital lots (256-FZ restriction).',
      'Discount vs developer list price is calculated strictly as of the publication date.',
    ],
    body: `## 1. PRE-MODERATION\n\n1.1. Every DDU unit undergoes 5-axis verification by {{company.short_name}} legal curators before appearing in the catalog.`,
  },
  recommendations: {
    title: 'Recommendation Technologies Rules (149-FZ)',
    short_title: 'Recommendation Rules (149-FZ)',
    subtitle_badge: 'ARTICLE 10.2-2 OF FEDERAL LAW NO. 149-FZ',
    legal_basis: 'Federal Law No. 149-FZ of 27.07.2006',
    summary_box_title: 'Algorithm Transparency:',
    summary_box_items: [
      'Ranking is based strictly on budget, location, discount, and financing criteria.',
      'No hidden paid prioritization or manipulation of user preferences.',
      'Contact for recommendation inquiries: {{company.privacy_email}}.',
    ],
    body: `## 1. MATCHING & RANKING\n\n1.1. DomExit matching algorithms rank units deterministically based on user-selected Buy-Box parameters.`,
  },
  'calculators-ai': {
    title: 'Financial Calculators & Analytical Tools Rules',
    short_title: 'Calculators & Tools Rules',
    subtitle_badge: 'INFORMATIONAL ESTIMATES & LIABILITY DISCLAIMER',
    legal_basis: 'Civil Code RF (Arts. 432, 779), Federal Laws No. 149-FZ & 152-FZ',
    summary_box_title: 'Status of Calculations:',
    summary_box_items: [
      'Yield, discount, and mortgage estimates are informational and not a binding bank offer.',
      'Personal data is masked under GOST R 57580 and 152-FZ.',
      'Final terms are fixed exclusively in the assignment agreement and bank loan contract.',
    ],
    body: `## 1. INFORMATIONAL NATURE\n\n1.1. Mortgage and yield calculators on {{company.domain_url}} provide preliminary estimates only.`,
  },
  'deal-regulation': {
    title: 'DDU Assignment Deal Execution Regulation (214-FZ)',
    short_title: 'Assignment Deal Regulation',
    subtitle_badge: 'SAFE DEAL PROTOCOL • ESCROW & LETTER OF CREDIT',
    legal_basis: 'Civil Code RF (Ch. 24, Arts. 382–390), Federal Law No. 214-FZ',
    summary_box_title: 'Deal Execution Standards:',
    summary_box_items: [
      '5-axis legal check: bankruptcy (EFRSB), FSSP enforcement, and developer payment history.',
      'Tranche settlement via bank letter of credit / SBR frozen until Rosreestr registration.',
      'Official three-party consent from developer and creditor bank.',
    ],
    body: `## 1. ESCROW & REGISTRATION\n\n1.1. All DDU assignment settlements are executed exclusively via bank escrow/SBR mechanisms.`,
  },
  'seller-offer': {
    title: 'Seller (Assignor) Service Offer — 0% Commission & Price Protection',
    short_title: 'Seller Offer (0% Fee)',
    subtitle_badge: 'TERMS FOR DDU & INSTALLMENT SELLERS',
    legal_basis: 'Civil Code RF (Arts. 428, 437, 779, 1005)',
    summary_box_title: 'Seller Guarantees:',
    summary_box_items: [
      '0% commission: zero fees deducted from seller funds.',
      'Fixed payout protection: return amount is locked upon agreement.',
      'Escrow release within 24 hours after Rosreestr registration stamp.',
    ],
    body: `## 1. ZERO SELLER COMMISSION\n\n1.1. {{company.name}} charges 0% commission to sellers; 100% of verified paid-in capital is returned via bank escrow.`,
  },
  'buyer-offer': {
    title: 'Buyer (Assignee) Service Offer & Agency Mandate (2.5% Fee)',
    short_title: 'Buyer Offer (2.5% Fee)',
    subtitle_badge: '2.5% SERVICE FEE PAYABLE STRICTLY AFTER ROSREESTR',
    legal_basis: 'Civil Code RF (Arts. 437, 779, 971, 1005), Law No. 214-FZ',
    summary_box_title: 'Buyer Terms:',
    summary_box_items: [
      '2.5% fee is paid as the 3rd tranche strictly AFTER state registration in Rosreestr.',
      'Full 5-axis legal audit and escrow coordination included.',
      'Zero hidden markups above the original DDU contract price.',
    ],
    body: `## 1. POST-REGISTRATION FEE\n\n1.1. The 2.5% buyer service fee is released only upon confirmed Rosreestr registration of the DDU assignment.`,
  },
  'escrow-registration': {
    title: 'Bank Letter of Credit & Electronic Rosreestr Registration Regulation',
    short_title: 'Escrow & Rosreestr Rules',
    subtitle_badge: 'INTERBANK SETTLEMENT & SBR PROTOCOL',
    legal_basis: 'Federal Law No. 218-FZ, Bank of Russia Regulation No. 762-P',
    summary_box_title: 'Cashless Settlement Rules:',
    summary_box_items: [
      'Funds release strictly upon electronic EGRN extract confirming assignment registration.',
      'Authorized banks: Sberbank, VTB, Bank DOM.RF, Alfa-Bank.',
      'Full refund to buyer if Rosreestr registration is refused.',
    ],
    body: `## 1. BANK SETTLEMENT\n\n1.1. Funds remain frozen in a covered letter of credit / SBR account until EGRN confirmation.`,
  },
  'legal-audit-rules': {
    title: 'DDU Legal Due Diligence & Operator Liability Regulation',
    short_title: 'Legal Audit Regulation',
    subtitle_badge: '5 SECURITY AXES • EFRSB • FSSP • 214-FZ / 127-FZ',
    legal_basis: 'Federal Law No. 127-FZ on Insolvency, Art. 390 Civil Code RF',
    summary_box_title: 'Audit Scope:',
    summary_box_items: [
      'Bankruptcy screening via EFRSB and subsidiary liability registries.',
      'Debt and enforcement check via FSSP.',
      'Verification of escrow account deposits and remaining developer debt.',
    ],
    body: `## 1. 5-AXIS AUDIT\n\n1.1. Every listed unit passes bankruptcy, litigation, family/matkap, escrow, and developer consent checks.`,
  },
  'consent-transfer': {
    title: 'Consent to Transfer Personal Data to Partner Banks, Developers & EDO Operators',
    short_title: 'Third-Party Transfer Consent',
    subtitle_badge: 'ARTICLES 6 & 9 OF FEDERAL LAW NO. 152-FZ',
    legal_basis: 'Federal Law No. 152-FZ of 27.07.2006',
    summary_box_title: 'Authorized Counterparties:',
    summary_box_items: [
      'Partner banks: opening SBR/letter-of-credit accounts.',
      'Developers: approving DDU assignment and debt transfer.',
      'EDO operators & Rosreestr: electronic filing for state registration.',
    ],
    body: `## 1. TARGETED TRANSFER\n\n1.1. Data is shared strictly with the specific bank, developer, and EDO operator involved in your transaction.`,
  },
  'aml-kyc': {
    title: 'Due Diligence & Anti-Money Laundering Policy (115-FZ)',
    short_title: 'AML / KYC Compliance (115-FZ)',
    subtitle_badge: 'FEDERAL LAW NO. 115-FZ • ROSFINMONITORING',
    legal_basis: 'Federal Law No. 115-FZ of 07.08.2001, Bank of Russia Regulation No. 499-P',
    summary_box_title: 'AML/KYC Controls:',
    summary_box_items: [
      'Beneficial owner identification across all transactions.',
      'Screening against Rosfinmonitoring sanctions lists.',
      'Verification of lawful origin of funds.',
    ],
    body: `## 1. AML COMPLIANCE\n\n1.1. {{company.name}} enforces strict KYC and source-of-funds verification in accordance with Federal Law No. 115-FZ.`,
  },
  'anti-corruption': {
    title: 'Anti-Corruption & Conflict of Interest Policy',
    short_title: 'Anti-Corruption Policy',
    subtitle_badge: 'FEDERAL LAW NO. 273-FZ ON COMBATING CORRUPTION',
    legal_basis: 'Federal Law No. 273-FZ of 25.12.2008',
    summary_box_title: 'Zero Tolerance:',
    summary_box_items: [
      'Prohibition of commercial bribery and undisclosed kickbacks.',
      'Mandatory disclosure of curator conflicts of interest.',
      'Compliance hotline: {{company.security_email}}.',
    ],
    body: `## 1. ETHICS & COMPLIANCE\n\n1.1. Report any suspected violations to {{company.security_email}}.`,
  },
  'operator-card': {
    title: 'Platform Operator Card & Official Requisites (DomExit LLC)',
    short_title: 'Operator Requisites',
    subtitle_badge: 'OFFICIAL ENTITY DETAILS & BANKING REQUISITES',
    legal_basis: 'Federal Law No. 129-FZ, Art. 10 Law on Consumer Protection',
    summary_box_title: 'Official Requisites:',
    summary_box_items: [
      'Legal Entity: {{company.name}}',
      'OGRN: {{company.ogrn}} • INN: {{company.inn}} • KPP: {{company.kpp}}',
      'Legal Address: {{company.legal_address}}',
    ],
    body: `## 1. ENTITY DETAILS\n\n1.1. Operator: {{company.name}}, OGRN {{company.ogrn}}, INN {{company.inn}}, KPP {{company.kpp}}.\n\n1.2. Bank: {{company.bank_details}}.`,
  },
  promotions: {
    title: 'Promotions, Referral Bonuses & Partner Rewards Rules',
    short_title: 'Promotions & Bonuses Rules',
    subtitle_badge: 'PARTNER REFERRAL REWARDS • ART. 437 CIVIL CODE RF',
    legal_basis: 'Civil Code RF, Federal Law No. 38-FZ',
    summary_box_title: 'Bonus Terms:',
    summary_box_items: [
      'Partner referral bonus of 30,000 ₽ is paid upon successful Rosreestr registration.',
      'Tax compliance: 422-FZ self-employed receipt or B2B agency act required.',
    ],
    body: `## 1. REFERRAL REWARDS\n\n1.1. Verified partners receive a fixed bonus upon completed assignment closing.`,
  },
};

export function getLocalizedLegalDoc(doc: LegalDocument, lang: 'ru' | 'en'): LegalDocument {
  if (lang !== 'en') return doc;
  const en = LEGAL_EN_TRANSLATIONS[String(doc.slug || '').toLowerCase()];
  if (!en) return doc;
  return {
    ...doc,
    title: en.title,
    short_title: en.short_title,
    subtitle_badge: en.subtitle_badge,
    legal_basis: en.legal_basis,
    summary_box_title: en.summary_box_title,
    summary_box_items: en.summary_box_items,
  };
}

export function getLocalizedLegalBody(slug: string, fallbackRuBody: string, lang: 'ru' | 'en'): string {
  if (lang !== 'en') return fallbackRuBody;
  const en = LEGAL_EN_TRANSLATIONS[String(slug || '').toLowerCase()];
  return en?.body || fallbackRuBody;
}
