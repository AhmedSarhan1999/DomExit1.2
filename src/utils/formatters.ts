/**
 * DomExit Currency & Math Formatter
 * Strict compliance with Russian financial notation:
 * Separated by non-breaking spaces, ending with ₽
 */
export function formatRubles(amount: number | undefined | null): string {
  if (amount === undefined || amount === null || isNaN(amount)) {
    return '0\u00A0₽';
  }
  return new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 0,
  }).format(amount) + '\u00A0₽';
}

export function formatNumberClean(amount: number | undefined | null): string {
  if (amount === undefined || amount === null || isNaN(amount)) {
    return '0';
  }
  return new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 1,
  }).format(amount);
}

export function formatPercent(value: number | undefined | null): string {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '0.0%';
}

/**
 * Standard Russian grammatical pluralization:
 * forms: [one, few, many] e.g. ['заявка', 'заявки', 'заявок']
 */
export function pluralizeRu(n: number, forms: [string, string, string]): string {
  const abs = Math.abs(Math.round(n)) % 100;
  const num = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (num > 1 && num < 5) return forms[1];
  if (num === 1) return forms[0];
  return forms[2];
}

/**
 * Standard English grammatical pluralization.
 */
export function pluralizeEn(n: number, singular: string, plural?: string): string {
  return Math.abs(Math.round(n)) === 1 ? singular : plural || `${singular}s`;
}

/**
 * Strips duplicate `ЖК «ЖК «...»` prefixes from residential complex names.
 */
export function stripComplexPrefix(name: string | undefined | null): string {
  if (!name) return '';
  let clean = String(name ?? '').trim();
  // Collapse repeated ЖК prefix (e.g. `ЖК «ЖК «Чистое Небо»»` -> `ЖК «Чистое Небо»`)
  clean = clean.replace(/^ЖК\s*[«"]\s*ЖК\s*[«"]([^»"]+)[»"]\s*[»"]$/i, 'ЖК «$1»');
  clean = clean.replace(/^(ЖК\s+){2,}/i, 'ЖК ');
  return clean.trim();
}

/**
 * Rounds floating-point percentage/rate values cleanly without IEEE-754 noise (e.g. 0.037999998 -> 0.038).
 */
export function roundRateClean(val: number | undefined | null, decimals = 3): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(decimals));
}

/**
 * Removes any markdown or latex math artifacts like $\ge 50\%$
 * and formats clean professional Russian legal/banking text
 */
export function cleanMathText(input: string | undefined | null): string {
  return String(input ?? '')
    .replace(/\$\\ge\s*(\d+)%\$/g, 'Требуется не менее $1% (≥ $1%)')
    .replace(/\$\\le\s*(\d+)%\$/g, 'Не более $1% (≤ $1%)')
    .replace(/\\ge/g, '≥')
    .replace(/\\le/g, '≤')
    .replace(/\$/g, '');
}

/**
 * Normalizes developer names across the entire platform.
 * Strips legal forms (ООО, ПАО, АО, ГК, Группа), quotes, extra spaces,
 * and canonicalizes major Russian real estate developers.
 */
export function normalizeDeveloperName(name: string | undefined | null): string {
  if (!name) return '';
  let s = String(name ?? '').toLowerCase().replace(/ё/g, 'е').trim();
  s = s.replace(/[«»"'`,\.\-\(\)\/]/g, ' ');

  const legalTokens = [
    'группа компаний',
    'группа',
    'девелопмент',
    'холдинг',
    'недвижимость',
    'ооо',
    'пао',
    'зао',
    'оао',
    'гк',
    'ск',
    'ао',
    'development',
    'group',
    'holding',
  ];

  for (const token of legalTokens) {
    const regex = new RegExp(`(^|\\s)${token}(\\s|$)`, 'g');
    s = s.replace(regex, ' ');
  }

  s = s.replace(/\s+/g, ' ').trim();

  // Canonical mapping for top developers
  if (s === 'лср' || s.includes('лср')) return 'лср';
  if (s === 'пик' || s.includes('пик')) return 'пик';
  if (s === 'самолет' || s.includes('самолет')) return 'самолет';
  if (s === 'сетл' || s === 'setl' || s.includes('setl') || s.includes('сетл')) return 'setl group';
  if (s === 'фск' || s.includes('фск')) return 'фск';
  if (s === 'эталон' || s.includes('эталон')) return 'эталон';
  if (s === 'а101' || s.includes('а101') || s.includes('a101')) return 'а101';
  if (s === 'брусника' || s.includes('брусника')) return 'брусника';
  if (s === 'главстрой' || s.includes('главстрой')) return 'главстрой';
  if (s === 'rbi' || s === 'рби' || s.includes('rbi') || s.includes('рби')) return 'rbi';
  if (s === 'квс' || s.includes('квс')) return 'квс';
  if (s === 'пионер' || s.includes('пионер')) return 'пионер';
  if (s === 'mr' || s.includes('mr') || s.includes('мр')) return 'mr group';
  if (s === 'sminex' || s.includes('sminex') || s.includes('смайнекс')) return 'sminex';
  if (s === 'донстрой' || s.includes('донстрой')) return 'донстрой';

  return s;
}

/**
 * Formats an ISO timestamp or Date explicitly in Moscow Time (UTC+3 / Europe/Moscow).
 */
export function formatMskDateTime(
  iso?: string | Date | null,
  locale: string = 'ru-RU',
  options?: { includeSeconds?: boolean; appendLabel?: boolean }
): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const formatted = new Intl.DateTimeFormat(locale, {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(options?.includeSeconds ? { second: '2-digit' } : {}),
  }).format(d);
  if (options?.appendLabel) {
    return `${formatted} ${locale.startsWith('ru') ? 'МСК' : 'MSK'}`;
  }
  return formatted;
}

/**
 * Formats an ISO timestamp or Date in long readable form explicitly in Moscow Time (Europe/Moscow).
 */
export function formatMskLongDateTime(
  iso?: string | Date | null,
  locale: string = 'ru-RU'
): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'Europe/Moscow',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

