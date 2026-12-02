/**
 * Single Source of Truth (SSOT) for DomExit operator & contact details.
 * Used across footer, legal center, operator card, consent records, and template interpolation.
 */
export const COMPANY_PROFILE = {
  name: 'Общество с ограниченной ответственностью «ДОМЭКЗИТ»',
  shortName: 'ООО «ДОМЭКЗИТ»',
  shortNameEn: 'DomExit LLC',
  entityType: 'ООО',
  ogrn: '1267800045120',
  inn: '7814892015',
  kpp: '781401001',
  legalAddress: '197342, Россия, г. Санкт-Петербург, Ланское шоссе, д. 14, корп. 1, лит. А, пом. 12-Н',
  postalAddress: '197342, г. Санкт-Петербург, Ланское шоссе, д. 14, корп. 1',
  moscowOffice: 'Москва, Пресненская наб., 12 (Башня Федерация)',
  bankName: 'Северо-Западный банк ПАО Сбербанк г. Санкт-Петербург',
  bik: '044030653',
  checkingAccount: '40702810955000012345',
  correspondentAccount: '30101810500000000653',
  bankDetails:
    'Северо-Западный банк ПАО Сбербанк г. Санкт-Петербург (БИК 044030653, р/с 40702810955000012345, к/с 30101810500000000653)',
  dpoName: 'Абдаллах Ахмед Мохамед',
  generalDirector: 'Абдаллах Ахмед Мохамед',
  supportPhone: '+7 (999) 249-98-59',
  supportEmail: 'info@domexit.ru',
  privacyEmail: 'privacy@domexit.ru',
  partnersEmail: 'partners@domexit.ru',
  banksEmail: 'banks@domexit.ru',
  securityEmail: 'security@domexit.ru',
  telegramChannelUrl: 'https://t.me/domexit_official',
  telegramBotUrl: 'https://t.me/domexit_bot',
  vkUrl: 'https://vk.com/domexit',
  maxUrl: 'https://max.im/domexit',
  websiteUrl:
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://domexit.ru',
  hostingInfo: 'Российская Федерация (Yandex Cloud, 152-ФЗ)',
} as const;

/**
 * Deterministically interpolates `{{company.*}}` placeholders in legal documents,
 * operator cards, and summary boxes (149-ФЗ ст. 10.2).
 */
export function interpolateCompanyTemplates(
  text: string,
  overrides?: Partial<Record<string, string>>
): string {
  if (!text) return '';
  const map: Record<string, string> = {
    'company.name': COMPANY_PROFILE.name,
    'company.short_name': COMPANY_PROFILE.shortName,
    'company.ogrn': COMPANY_PROFILE.ogrn,
    'company.inn': COMPANY_PROFILE.inn,
    'company.kpp': COMPANY_PROFILE.kpp,
    'company.address': COMPANY_PROFILE.legalAddress,
    'company.legal_address': COMPANY_PROFILE.legalAddress,
    'company.moscow_office': COMPANY_PROFILE.moscowOffice,
    'company.bank_details': COMPANY_PROFILE.bankDetails,
    'company.dpo_name': COMPANY_PROFILE.dpoName,
    'company.support_phone': COMPANY_PROFILE.supportPhone,
    'company.phone': COMPANY_PROFILE.supportPhone,
    'company.email': COMPANY_PROFILE.supportEmail,
    'company.legal_email': COMPANY_PROFILE.supportEmail,
    'company.privacy_email': COMPANY_PROFILE.privacyEmail,
    'company.partners_email': COMPANY_PROFILE.partnersEmail,
    'company.banks_email': COMPANY_PROFILE.banksEmail,
    'company.security_email': COMPANY_PROFILE.securityEmail,
    'company.security_phone': COMPANY_PROFILE.supportPhone,
    'company.domain_url': COMPANY_PROFILE.websiteUrl,
    'company.hosting_info': COMPANY_PROFILE.hostingInfo,
    'company.telegram_channel': COMPANY_PROFILE.telegramChannelUrl,
    'company.telegram_bot': COMPANY_PROFILE.telegramBotUrl,
    'company.vk': COMPANY_PROFILE.vkUrl,
    'company.max': COMPANY_PROFILE.maxUrl,
    ...(overrides || {}),
  };

  return text
    .replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (match, key) => {
      return map[key] !== undefined ? map[key] : match;
    })
    .replace(/ООО «ДОМЭКЗИТ»\s*\(DomExit LLC\)/g, COMPANY_PROFILE.shortName);
}
