import { memoryCache } from './memoryCache.js';

export const DEFAULT_COMPANY_PROFILE = {
  name: 'Общество с ограниченной ответственностью «ДОМЭКЗИТ»',
  shortName: 'ООО «ДОМЭКЗИТ»',
  ogrn: '1267800045120',
  inn: '7814892015',
  kpp: '781401001',
  legalAddress: '197342, Россия, г. Санкт-Петербург, Ланское шоссе, д. 14, корп. 1, лит. А, пом. 12-Н',
  moscowOffice: 'Москва, Пресненская наб., 12 (Башня Федерация)',
  bankDetails:
    'Северо-Западный банк ПАО Сбербанк г. Санкт-Петербург (БИК 044030653, р/с 40702810955000012345, к/с 30101810500000000653)',
  dpoName: 'Абдаллах Ахмед Мохамед',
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
  websiteUrl: 'https://domexit.ru',
  hostingInfo: 'Российская Федерация (Yandex Cloud, 152-ФЗ)',
} as const;

export function buildCompanyPlaceholderMap(profile?: Record<string, any> | null, publicBaseUrl?: string): Record<string, string> {
  const p = profile || {};
  const str = (key: string, fallback: string): string =>
    typeof p[key] === 'string' && p[key].trim() && !/\{\{/.test(p[key]) ? p[key].trim() : fallback;

  return {
    'company.name': str('fullLegalName', str('name', DEFAULT_COMPANY_PROFILE.name)),
    'company.short_name': str('shortName', DEFAULT_COMPANY_PROFILE.shortName),
    'company.ogrn': str('ogrn', DEFAULT_COMPANY_PROFILE.ogrn),
    'company.inn': str('inn', DEFAULT_COMPANY_PROFILE.inn),
    'company.kpp': str('kpp', DEFAULT_COMPANY_PROFILE.kpp),
    'company.address': str('legalAddress', DEFAULT_COMPANY_PROFILE.legalAddress),
    'company.legal_address': str('legalAddress', DEFAULT_COMPANY_PROFILE.legalAddress),
    'company.moscow_office': str('moscowOffice', DEFAULT_COMPANY_PROFILE.moscowOffice),
    'company.bank_details': str('bankDetails', DEFAULT_COMPANY_PROFILE.bankDetails),
    'company.dpo_name': str('dpoName', str('generalDirector', DEFAULT_COMPANY_PROFILE.dpoName)),
    'company.support_phone': str('supportPhone', DEFAULT_COMPANY_PROFILE.supportPhone),
    'company.phone': str('supportPhone', DEFAULT_COMPANY_PROFILE.supportPhone),
    'company.email': str('supportEmail', DEFAULT_COMPANY_PROFILE.supportEmail),
    'company.legal_email': str('legalEmail', str('supportEmail', DEFAULT_COMPANY_PROFILE.supportEmail)),
    'company.privacy_email': str('privacyEmail', DEFAULT_COMPANY_PROFILE.privacyEmail),
    'company.partners_email': str('partnersEmail', DEFAULT_COMPANY_PROFILE.partnersEmail),
    'company.banks_email': str('banksEmail', DEFAULT_COMPANY_PROFILE.banksEmail),
    'company.security_email': str('securityEmail', DEFAULT_COMPANY_PROFILE.securityEmail),
    'company.security_phone': str('securityPhone', str('supportPhone', DEFAULT_COMPANY_PROFILE.supportPhone)),
    'company.domain_url': str('websiteUrl', publicBaseUrl || DEFAULT_COMPANY_PROFILE.websiteUrl),
    'company.hosting_info': str('hostingInfo', DEFAULT_COMPANY_PROFILE.hostingInfo),
    'company.telegram_channel': str('telegramChannelUrl', DEFAULT_COMPANY_PROFILE.telegramChannelUrl),
    'company.telegram_bot': str('telegramBotUrl', DEFAULT_COMPANY_PROFILE.telegramBotUrl),
    'company.vk': str('vkUrl', DEFAULT_COMPANY_PROFILE.vkUrl),
    'company.max': str('maxUrl', DEFAULT_COMPANY_PROFILE.maxUrl),
  };
}

export function interpolateTemplateString(text: string, tokenMap: Record<string, string>): string {
  if (!text || typeof text !== 'string') return text;
  if (!text.includes('{{')) return text;
  return text.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (match, key) => {
    return tokenMap[key] !== undefined ? tokenMap[key] : match;
  });
}

export function interpolateRecordTemplates<T>(value: T, tokenMap: Record<string, string>): T {
  if (typeof value === 'string') {
    return interpolateTemplateString(value, tokenMap) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => interpolateRecordTemplates(entry, tokenMap)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      out[k] = interpolateRecordTemplates(v, tokenMap);
    }
    return out as T;
  }
  return value;
}

export async function getCompanyTemplateTokenMap(ydb: any, publicBaseUrl?: string): Promise<Record<string, string>> {
  const cacheKey = 'company_profile_default_map';
  const cached = memoryCache.get<Record<string, string>>(cacheKey);
  if (cached) return cached;

  let profile: Record<string, any> | null = null;
  try {
    profile = (await ydb.getItem('company_profile', 'default')) || null;
    if (!profile) {
      const list = await ydb.scanAll('company_profile', 5);
      profile = Array.isArray(list) && list.length > 0 ? list[0] : null;
    }
  } catch {
    profile = null;
  }

  const tokenMap = buildCompanyPlaceholderMap(profile, publicBaseUrl);
  memoryCache.set(cacheKey, tokenMap);
  return tokenMap;
}
