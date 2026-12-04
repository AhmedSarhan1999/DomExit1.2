import { UserProfile } from '../types.js';

export interface MaliciousPatternCheck {
  malicious: boolean;
  field?: string;
  pattern?: string;
}

const MALICIOUS_PATTERNS = [
  /<script\b[^>]*>/i,
  /<\/script>/i,
  /javascript:/i,
  /data\s*:\s*text\/html/i,
  /vbscript\s*:/i,
  /onerror\s*=/i,
  /onload\s*=/i,
  /<iframe\b[^>]*>/i,
  /;\s*DROP\s+TABLE/i,
  /UNION\s+SELECT/i,
  /--\s*$/m,
  /\bexec\s*\(/i,
];

/**
 * Scans object recursively for common XSS and Injection vectors.
 */
export function detectMaliciousPatterns(obj: any, path = ''): MaliciousPatternCheck {
  if (obj === null || obj === undefined) return { malicious: false };

  if (typeof obj === 'string') {
    for (const pattern of MALICIOUS_PATTERNS) {
      if (pattern.test(obj)) {
        return {
          malicious: true,
          field: path || 'root',
          pattern: pattern.toString(),
        };
      }
    }
    return { malicious: false };
  }

  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const res = detectMaliciousPatterns(obj[i], `${path}[${i}]`);
      if (res.malicious) return res;
    }
    return { malicious: false };
  }

  if (typeof obj === 'object') {
    for (const [key, val] of Object.entries(obj)) {
      // Also check keys
      for (const pattern of MALICIOUS_PATTERNS) {
        if (pattern.test(key)) {
          return { malicious: true, field: `${path}.${key}`, pattern: pattern.toString() };
        }
      }
      const res = detectMaliciousPatterns(val, path ? `${path}.${key}` : key);
      if (res.malicious) return res;
    }
  }

  return { malicious: false };
}

/**
 * Decodes HTML entities (including doubly-escaped strings), strips HTML tags and control chars,
 * and returns safe plain text without re-encoding quotes/ampersands.
 */
export function stripHtmlTagsPlain(str: string, maxLen = 2000): string {
  if (typeof str !== 'string') return '';
  let decoded = str;
  for (let i = 0; i < 3; i++) {
    const next = decoded
      .replace(/&#(\d+);/g, (_m, dec) => {
        const cp = Number(dec);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _m;
      })
      .replace(/&#x([0-9a-fA-F]+);/gi, (_m, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _m;
      })
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#x27;/gi, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    if (next === decoded) break;
    decoded = next;
  }
  return decoded
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?[^>]+(>|$)/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLen);
}

/**
 * Sanitizes plain text input: decodes legacy entities, strips scripts/HTML tags & control chars,
 * and stores plain UTF-8 text without HTML-entity double-escaping (BUG-523).
 */
export function sanitizeText(str: string, maxLen = 2000): string {
  return stripHtmlTagsPlain(str, maxLen);
}

/**
 * Mathematical validation of Russian INN (10 or 12 digits).
 */
export function validateRussianInn(inn: string | number): { valid: boolean; type?: 'legal_entity' | 'individual_or_entrepreneur'; message?: string } {
  const clean = String(inn || '').trim();
  if (!/^\d{10}$|^\d{12}$/.test(clean)) {
    return { valid: false, message: 'ИНН должен состоять ровно из 10 (юрлицо) или 12 (физлицо/ИП) цифр' };
  }

  const digits = clean.split('').map(Number);

  // 10-digit legal entity
  if (digits.length === 10) {
    const weights = [2, 4, 10, 3, 5, 9, 4, 6, 8];
    const sum = weights.reduce((acc, w, i) => acc + w * digits[i], 0);
    const checkDigit = (sum % 11) % 10;
    if (checkDigit !== digits[9]) {
      return { valid: false, message: 'Неверная контрольная сумма 10-значного ИНН' };
    }
    return { valid: true, type: 'legal_entity' };
  }

  // 12-digit individual / entrepreneur
  if (digits.length === 12) {
    const weights11 = [7, 2, 4, 10, 3, 5, 9, 4, 6, 8];
    const sum11 = weights11.reduce((acc, w, i) => acc + w * digits[i], 0);
    const check11 = (sum11 % 11) % 10;

    const weights12 = [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8];
    const sum12 = weights12.reduce((acc, w, i) => acc + w * digits[i], 0);
    const check12 = (sum12 % 11) % 10;

    if (check11 !== digits[10] || check12 !== digits[11]) {
      return { valid: false, message: 'Неверная контрольная сумма 12-значного ИНН' };
    }
    return { valid: true, type: 'individual_or_entrepreneur' };
  }

  return { valid: false, message: 'Некорректная длина ИНН' };
}

/**
 * Validates and normalizes Russian phone numbers.
 */
export function validateRussianPhone(phone: string): { valid: boolean; normalized?: string } {
  if (typeof phone !== 'string') return { valid: false };
  const digits = phone.replace(/\D/g, '');

  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) {
    const national = digits.slice(1);
    if (/^[3489]\d{9}$/.test(national) && !/^(\d)\1{9}$/.test(national)) {
      return { valid: true, normalized: `+7${national}` };
    }
    return { valid: false };
  }
  if (digits.length === 10 && /^[3489]\d{9}$/.test(digits) && !/^(\d)\1{9}$/.test(digits)) {
    return { valid: true, normalized: `+7${digits}` };
  }

  return { valid: false };
}

/**
 * Detects contact leaks (phone numbers, external chat links, non-official handles) in chat messages.
 * Carefully avoids false positives on financial prices, DDU numbers, and property areas.
 */
export function detectContactLeakInChat(text: string): { leaked: boolean; reason?: string } {
  if (!text || typeof text !== 'string') return { leaked: false };

  // 1. External messenger links
  const linkPatterns = [
    /\bt\.me\/[a-zA-Z0-9_+]+/i,
    /\btelegram\.me\/[a-zA-Z0-9_+]+/i,
    /\bwa\.me\/[0-9]+/i,
    /\bwhatsapp\.com/i,
    /\bvk\.com\/[a-zA-Z0-9_+.]+/i,
    /\binstagram\.com/i,
    /\bviber\.com/i,
  ];
  for (const lp of linkPatterns) {
    if (lp.test(text)) {
      return { leaked: true, reason: 'Внешние ссылки на мессенджеры и социальные сети запрещены в чате' };
    }
  }

  // 2. Telegram username handles (excluding official @domexit*)
  const handleMatches = text.match(/@([a-zA-Z0-9_]{4,})/g);
  if (handleMatches) {
    for (const h of handleMatches) {
      if (!h.toLowerCase().startsWith('@domexit')) {
        return { leaked: true, reason: 'Передача прямых никнеймов Telegram запрещена в чате' };
      }
    }
  }

  // 3. Russian mobile numbers (+7 / 8 / 79 / 89 / 9XX mobile prefixes)
  // Formats: +7 (9XX) XXX-XX-XX, 89XXXXXXXXX, +79XXXXXXXXX, 9XX-XXX-XX-XX
  const formattedMobilePattern = /(?:\+7|8)[\s\-\(\)]*9\d{2}[\s\-\(\)]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}/;
  if (formattedMobilePattern.test(text)) {
    return { leaked: true, reason: 'Передача личных номеров телефонов в чате запрещена' };
  }

  const rawMobilePattern = /\b(?:79|89)\d{9}\b/;
  if (rawMobilePattern.test(text)) {
    return { leaked: true, reason: 'Передача личных номеров телефонов в чате запрещена' };
  }

  const tenDigitMobilePattern = /\b9\d{2}[\s\-\.]\d{3}[\s\-\.]\d{2}[\s\-\.]\d{2}\b/;
  if (tenDigitMobilePattern.test(text)) {
    return { leaked: true, reason: 'Передача личных номеров телефонов в чате запрещена' };
  }

  return { leaked: false };
}

/**
 * Checks for unauthorized privilege tampering / mass assignment.
 */
export function checkPrivilegeTampering(
  collection: string,
  payload: Record<string, any>,
  authUser: UserProfile | null
): { tampered: boolean; field?: string } {
  const isStaff = authUser?.role === 'owner' || authUser?.role === 'employee';

  if (!isStaff) {
    // Universal privilege escalations
    if (payload.role && payload.role !== authUser?.role) {
      return { tampered: true, field: 'role' };
    }
    if (payload.roles && Array.isArray(payload.roles)) {
      if (payload.roles.includes('owner') || payload.roles.includes('employee')) {
        return { tampered: true, field: 'roles' };
      }
    }

    if (collection === 'lots') {
      const protectedLotFields = ['isApproved', 'isPublished', 'isVerified', 'approvedAt', 'assignedEmployeeId', 'curatorId', 'legalStatus'];
      for (const f of protectedLotFields) {
        if (payload[f] !== undefined && payload[f] !== null && payload[f] !== false && payload[f] !== '') {
          return { tampered: true, field: f };
        }
      }
      if (payload.approvalStatus === 'approved' || payload.approvalStatus === 'approved_for_packaging') {
        return { tampered: true, field: 'approvalStatus' };
      }
    }

    if (collection === 'deals' || collection === 'buyer_applications' || collection === 'seller_requests') {
      const protectedDealFields = ['assignedEmployeeId', 'curatorId', 'commissionPaid', 'payoutStatus'];
      for (const f of protectedDealFields) {
        if (payload[f] !== undefined && payload[f] !== null) {
          return { tampered: true, field: f };
        }
      }
    }

    if (collection === 'partners' || collection === 'partner_applications') {
      if (payload.isApproved === true || payload.status === 'approved') {
        return { tampered: true, field: 'partner_approval_tampering' };
      }
      const forbiddenPartnerFields = ['approvedBy', 'referralCode', 'fixedRewardPerDealRub', 'paidBonusesRub', 'pendingBonusesRub'];
      for (const f of forbiddenPartnerFields) {
        if (payload[f] !== undefined) {
          return { tampered: true, field: f };
        }
      }
    }

    if (collection === 'buy_boxes') {
      const protectedBuyBoxFields = ['tier', 'tierVerifiedAt', 'tierVerifiedBy', 'tierNote', 'reliabilityScore', 'noShowCount', 'completedViewingsCount'];
      for (const f of protectedBuyBoxFields) {
        if (payload[f] !== undefined && payload[f] !== null) {
          return { tampered: true, field: f };
        }
      }
    }

    if (collection === 'documents_vault') {
      if (
        payload.isApproved === true ||
        payload.status === 'approved' ||
        payload.moderationStatus === 'approved' ||
        payload.approvedBy !== undefined ||
        payload.verifiedBy !== undefined
      ) {
        return { tampered: true, field: 'document_approval_tampering' };
      }
    }
  }

  return { tampered: false };
}

export function requireStrictFiniteNumber(
  val: unknown,
  fieldName: string,
  min: number,
  max: number
): string | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return `Поле ${fieldName} должно быть конечным числом`;
  }
  if (val < min || val > max) {
    return `Поле ${fieldName} должно быть в диапазоне от ${min} до ${max}`;
  }
  return null;
}

export function requireStrictString(
  val: unknown,
  fieldName: string,
  maxLen: number,
  required = false
): string | null {
  if (typeof val !== 'string') {
    return `Поле ${fieldName} должно быть строкой`;
  }
  const trimmed = val.trim();
  if (required && trimmed.length === 0) {
    return `Поле ${fieldName} обязательно и не может быть пустым`;
  }
  if (trimmed.length > maxLen) {
    return `Поле ${fieldName} превышает максимальную длину ${maxLen} символов`;
  }
  return null;
}

const VALID_LOT_ROOM_STRINGS = new Set<string>([
  'studio',
  '1-room',
  '2-room',
  '3-room',
  '4-room',
  '4+-room',
  'euro',
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
]);

export interface ValidationResult {
  valid: boolean;
  statusCode?: number;
  error?: string;
  code?: string;
  sanitizedPayload?: Record<string, any>;
  incidentType?: string;
}

export const TELEGRAM_HANDLE_REGEX = /^@?[A-Za-z0-9_]{5,32}$/;

/**
 * Validates and normalizes a Telegram handle (`^@?[A-Za-z0-9_]{5,32}$`),
 * rejecting HTML tags and invalid characters.
 */
export function validateTelegramHandle(val: unknown): {
  valid: boolean;
  normalizedHandle?: string;
  username?: string;
  error?: string;
} {
  if (val === undefined || val === null) return { valid: true };
  if (typeof val !== 'string') {
    return {
      valid: false,
      error: 'Некорректный формат Telegram: ожидается строка вида @username (5–32 латинских символа, цифры или _)',
    };
  }
  const raw = val.trim();
  if (raw === '') {
    return { valid: true, normalizedHandle: '', username: '' };
  }
  if (/[<>]/.test(raw)) {
    return {
      valid: false,
      error: 'Некорректный Telegram-аккаунт: HTML-теги запрещены (допустимы @username, 5–32 латинских символа, цифры и _)',
    };
  }
  const stripped = raw
    .replace(/^https?:\/\/t\.me\//i, '')
    .replace(/^t\.me\//i, '')
    .trim();
  if (!TELEGRAM_HANDLE_REGEX.test(stripped)) {
    return {
      valid: false,
      error: 'Некорректный Telegram-аккаунт: допустимы только латинские буквы, цифры и «_» длиной от 5 до 32 символов (например, @username)',
    };
  }
  const cleanUsername = stripped.replace(/^@/, '');
  return {
    valid: true,
    normalizedHandle: `@${cleanUsername}`,
    username: cleanUsername,
  };
}

export const KUVD_REGEX = /^(?:КУВД|KUVD)-[0-9]{2,6}(?:\/[0-9]{4})?-[0-9]{3,12}(?:-[0-9]{1,4})?$/i;

const BIK_FIELDS = ['bik', 'bankBik', 'escrowBankBik', 'sellerBik', 'sellerBankBik'] as const;
const BANK_ACCOUNT_FIELDS = [
  'escrowAccountNumber',
  'escrowNumber',
  'bankAccount',
  'bankAccountNumber',
  'accountNumber',
  'account',
  'sbrAccount',
  'sbrAccountNumber',
  'settlementAccount',
  'sellerBankAccount',
  'correspondentAccount',
] as const;
const KUVD_FIELDS = ['rosreestrKuvdNumber', 'kuvd', 'kuvdNumber', 'rosreestrKuvd'] as const;

export function validateAndSanitizeClosingBankDetails(payload: Record<string, any>): ValidationResult {
  if (!payload || typeof payload !== 'object') {
    return { valid: true, sanitizedPayload: payload };
  }

  const cloned: Record<string, any> = { ...payload };
  const nestedKeys = ['escrowWorkflow', 'sbrDetails', 'bankDetails', 'bankRequisites'] as const;
  const targets: Array<Record<string, any>> = [cloned];

  for (const nk of nestedKeys) {
    const sub = cloned[nk];
    if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
      cloned[nk] = { ...sub };
      targets.push(cloned[nk]);
    }
  }

  for (const obj of targets) {
    for (const field of BIK_FIELDS) {
      const val = obj[field];
      if (val === undefined || val === null) continue;
      if (typeof val !== 'string' && typeof val !== 'number') {
        return {
          valid: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный БИК банка: требуется ровно 9 цифр',
        };
      }
      const raw = String(val);
      if (raw === '') continue;
      const trimmed = raw.trim();
      if (!/^\d{9}$/.test(trimmed)) {
        return {
          valid: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный БИК банка: требуется ровно 9 цифр',
        };
      }
      obj[field] = trimmed;
    }

    for (const field of BANK_ACCOUNT_FIELDS) {
      const val = obj[field];
      if (val === undefined || val === null) continue;
      if (typeof val !== 'string' && typeof val !== 'number') {
        return {
          valid: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный номер банковского счёта: требуется ровно 20 цифр',
        };
      }
      const raw = String(val);
      if (raw === '') continue;
      const trimmed = raw.trim();
      if (!/^\d{20}$/.test(trimmed)) {
        return {
          valid: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный номер банковского счёта: требуется ровно 20 цифр',
        };
      }
      obj[field] = trimmed;
    }

    for (const field of KUVD_FIELDS) {
      const val = obj[field];
      if (val === undefined || val === null) continue;
      if (typeof val !== 'string') {
        return {
          valid: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный номер КУВД: ожидается строка',
        };
      }
      if (val === '') continue;
      const trimmedRaw = val.trim();
      if (trimmedRaw === '') continue;
      if (/[<>]/.test(trimmedRaw)) {
        return {
          valid: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный номер КУВД: HTML-теги запрещены (ожидается формат КУВД-001/2026-123456)',
        };
      }
      const clean = stripHtmlTagsPlain(trimmedRaw, 120);
      if (!clean || !KUVD_REGEX.test(clean)) {
        return {
          valid: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Некорректный номер КУВД: укажите номер в формате КУВД-001/2026-123456',
        };
      }
      obj[field] = clean;
    }

    if (typeof obj.bankName === 'string' && obj.bankName.length > 0) {
      obj.bankName = stripHtmlTagsPlain(obj.bankName, 160);
    }
  }

  return { valid: true, sanitizedPayload: cloned };
}

const IMAGE_URL_SINGLE_FIELDS = [
  'photoURL',
  'photoUrl',
  'avatarUrl',
  'imageUrl',
  'thumbnailUrl',
  'floorPlanUrl',
  'primaryPhotoUrl',
] as const;

const IMAGE_URL_ARRAY_FIELDS = [
  'photos',
  'images',
  'galleryImages',
  'approvedGalleryImages',
  'curatorApprovedImages',
  'approvedPhotos',
  'sellerUploadedPhotos',
  'sellerSubmittedImages',
] as const;

const IMAGE_URL_NESTED_CONTAINERS = ['curator', 'seller', 'buyer', 'escrowWorkflow'] as const;

/**
 * Validates and sanitizes an HTTP/HTTPS URL, rejecting javascript:, data:, vbscript:, file:,
 * control characters, and HTML/quote markup.
 */
export function validateAndSanitizeHttpUrl(
  rawUrl: unknown,
  fieldName: string
): { valid: boolean; sanitized?: string; error?: string; code?: string } {
  if (rawUrl === undefined || rawUrl === null) {
    return { valid: true };
  }
  if (typeof rawUrl !== 'string') {
    return {
      valid: false,
      code: 'INVALID_URL',
      error: `Поле ${fieldName} должно быть строкой URL`,
    };
  }
  const trimmed = rawUrl.trim();
  if (trimmed === '') {
    return { valid: true, sanitized: '' };
  }

  if (trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed) || /[<>"'`]/.test(trimmed)) {
    return {
      valid: false,
      code: 'INVALID_URL',
      error: `Недопустимый URL в поле ${fieldName}: разрешены только безопасные ссылки http:// или https:// без HTML-разметки`,
    };
  }

  const collapsedLower = trimmed.replace(/[\x00-\x20]+/g, '').toLowerCase();
  if (
    collapsedLower.startsWith('javascript:') ||
    collapsedLower.startsWith('vbscript:') ||
    collapsedLower.startsWith('data:') ||
    collapsedLower.startsWith('file:')
  ) {
    return {
      valid: false,
      code: 'INVALID_URL',
      error: `Недопустимый URL в поле ${fieldName}: разрешены только безопасные ссылки http:// или https:// без HTML-разметки`,
    };
  }

  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return {
        valid: false,
        code: 'INVALID_URL',
        error: `Недопустимый URL в поле ${fieldName}: разрешены только безопасные ссылки http:// или https:// без HTML-разметки`,
      };
    }
  } catch {
    return {
      valid: false,
      code: 'INVALID_URL',
      error: `Недопустимый URL в поле ${fieldName}: разрешены только безопасные ссылки http:// или https:// без HTML-разметки`,
    };
  }

  return { valid: true, sanitized: trimmed };
}

function isSafeRelativeStoragePhotoKey(val: string): boolean {
  if (!val || val.length > 512) return false;
  if (/[\x00-\x1f\x7f]/.test(val) || /[<>"'`]/.test(val) || val.includes('..')) return false;
  const lower = val.replace(/[\x00-\x20]+/g, '').toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:')) {
    return false;
  }
  return /^(?:photos|drafts|avatars)\/[a-zA-Z0-9._/-]+$/.test(val);
}

/**
 * Validates and sanitizes image/photo URLs across top-level fields, nested objects, and photo arrays.
 */
export function validateAndSanitizeImageUrlsInPayload(payload: Record<string, any>): ValidationResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: true, sanitizedPayload: payload };
  }

  const cloned: Record<string, any> = { ...payload };

  for (const field of IMAGE_URL_SINGLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(cloned, field) || cloned[field] === undefined || cloned[field] === null) {
      continue;
    }
    const check = validateAndSanitizeHttpUrl(cloned[field], field);
    if (!check.valid) {
      return {
        valid: false,
        statusCode: 400,
        code: check.code || 'INVALID_URL',
        error: check.error,
      };
    }
    cloned[field] = check.sanitized;
  }

  for (const containerKey of IMAGE_URL_NESTED_CONTAINERS) {
    const sub = cloned[containerKey];
    if (!sub || typeof sub !== 'object' || Array.isArray(sub)) continue;
    const subCloned = { ...sub };
    let subTouched = false;
    for (const field of IMAGE_URL_SINGLE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(subCloned, field) || subCloned[field] === undefined || subCloned[field] === null) {
        continue;
      }
      const check = validateAndSanitizeHttpUrl(subCloned[field], `${containerKey}.${field}`);
      if (!check.valid) {
        return {
          valid: false,
          statusCode: 400,
          code: check.code || 'INVALID_URL',
          error: check.error,
        };
      }
      subCloned[field] = check.sanitized;
      subTouched = true;
    }
    if (subTouched) {
      cloned[containerKey] = subCloned;
    }
  }

  for (const arrField of IMAGE_URL_ARRAY_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(cloned, arrField) || cloned[arrField] === undefined || cloned[arrField] === null) {
      continue;
    }
    const arrVal = cloned[arrField];
    if (!Array.isArray(arrVal)) {
      return {
        valid: false,
        statusCode: 400,
        code: 'INVALID_URL',
        error: `Поле ${arrField} должно быть массивом URL`,
      };
    }
    const sanitizedArr: string[] = [];
    for (let i = 0; i < arrVal.length; i++) {
      const elem = arrVal[i];
      if (typeof elem !== 'string') {
        return {
          valid: false,
          statusCode: 400,
          code: 'INVALID_URL',
          error: `Элемент ${arrField}[${i}] должен быть строкой URL`,
        };
      }
      const trimmed = elem.trim();
      if (!trimmed) continue;
      if (isSafeRelativeStoragePhotoKey(trimmed)) {
        sanitizedArr.push(trimmed);
        continue;
      }
      const check = validateAndSanitizeHttpUrl(trimmed, `${arrField}[${i}]`);
      if (!check.valid) {
        return {
          valid: false,
          statusCode: 400,
          code: check.code || 'INVALID_URL',
          error: check.error,
        };
      }
      if (check.sanitized) {
        sanitizedArr.push(check.sanitized);
      }
    }
    cloned[arrField] = sanitizedArr;
  }

  return { valid: true, sanitizedPayload: cloned };
}

export const MAX_CLOSING_FINANCIAL_AMOUNT_RUB = 100_000_000_000;
export const MIN_CONFIRMED_CASH_RUB = 100_000;
export const MIN_CONFIRMED_CASH_LOT_PRICE_RATIO = 0.05;

/**
 * Computes the minimum acceptable confirmedCashRub based on lot/deal prices and the absolute floor.
 */
export function computeMinConfirmedCashRub(
  lot?: Record<string, any> | null,
  deal?: Record<string, any> | null
): number {
  const lotRefPrice = Number(
    lot?.dduContractPrice ||
      lot?.todayDeveloperPrice ||
      lot?.cashPaidBySeller ||
      lot?.price ||
      deal?.dduContractPrice ||
      deal?.settlementAmountRub ||
      deal?.sellerReturnRub ||
      deal?.cashPaidBySeller ||
      0
  );
  const sellerPaid = Number(lot?.cashPaidBySeller || deal?.cashPaidBySeller || 0);
  const ratioMin =
    Number.isFinite(lotRefPrice) && lotRefPrice > 0
      ? Math.round(lotRefPrice * MIN_CONFIRMED_CASH_LOT_PRICE_RATIO)
      : MIN_CONFIRMED_CASH_RUB;

  if (Number.isFinite(sellerPaid) && sellerPaid > 0 && sellerPaid < ratioMin) {
    return Math.max(MIN_CONFIRMED_CASH_RUB, Math.min(ratioMin, sellerPaid));
  }
  return Math.max(MIN_CONFIRMED_CASH_RUB, ratioMin);
}

function parseStrictFiniteAmount(val: unknown): number | null {
  if (val === null || typeof val === 'boolean') return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  return num;
}

/**
 * Enforces strict numeric limits on depositedAmountRub and confirmedCashRub across deal payloads.
 */
export function validateDealClosingFinancialLimits(params: {
  payload: Record<string, any>;
  deal?: Record<string, any> | null;
  lot?: Record<string, any> | null;
}): ValidationResult {
  const { payload, deal, lot } = params;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: true };
  }

  const targets: Array<{ obj: Record<string, any>; prefix: string }> = [{ obj: payload, prefix: '' }];
  for (const nk of ['escrowWorkflow', 'sbrDetails', 'bankDetails', 'bankRequisites'] as const) {
    const sub = payload[nk];
    if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
      targets.push({ obj: sub, prefix: `${nk}.` });
    }
  }

  const minConfirmedCash = computeMinConfirmedCashRub(lot, deal);

  for (const { obj, prefix } of targets) {
    if (Object.prototype.hasOwnProperty.call(obj, 'depositedAmountRub') && obj.depositedAmountRub !== undefined) {
      const num = parseStrictFiniteAmount(obj.depositedAmountRub);
      if (num === null || num < 0 || num > MAX_CLOSING_FINANCIAL_AMOUNT_RUB) {
        return {
          valid: false,
          statusCode: 400,
          code: 'INVALID_FINANCIAL_AMOUNT',
          error: `Поле ${prefix}depositedAmountRub должно быть числом от 0 до ${MAX_CLOSING_FINANCIAL_AMOUNT_RUB.toLocaleString('ru-RU')} ₽`,
        };
      }
    }

    if (Object.prototype.hasOwnProperty.call(obj, 'confirmedCashRub') && obj.confirmedCashRub !== undefined) {
      const num = parseStrictFiniteAmount(obj.confirmedCashRub);
      if (num === null || num < minConfirmedCash || num > MAX_CLOSING_FINANCIAL_AMOUNT_RUB) {
        return {
          valid: false,
          statusCode: 400,
          code: 'INVALID_FINANCIAL_AMOUNT',
          error: `Поле ${prefix}confirmedCashRub должно быть числом от ${minConfirmedCash.toLocaleString('ru-RU')} до ${MAX_CLOSING_FINANCIAL_AMOUNT_RUB.toLocaleString('ru-RU')} ₽`,
        };
      }
    }
  }

  return { valid: true };
}

/**
 * Central schema validation engine for data operations.
 */
export async function validateCollectionPayload(params: {
  collection: string;
  payload: Record<string, any>;
  method: string;
  authUser: UserProfile | null;
  ydb: any;
}): Promise<ValidationResult> {
  const { collection, payload, method, authUser, ydb } = params;

  // 1. Payload Size Cap (256 KB)
  const rawSize = JSON.stringify(payload).length;
  if (rawSize > 262144) {
    return {
      valid: false,
      statusCode: 413,
      error: 'Превышен максимальный размер полезной нагрузки (макс. 256 КБ)',
      incidentType: 'payload_size_exceeded',
    };
  }

  // 2. Malicious Patterns Check (XSS / Injections)
  const malCheck = detectMaliciousPatterns(payload);
  if (malCheck.malicious) {
    return {
      valid: false,
      statusCode: 400,
      error: `Обнаружен недопустимый или потенциально опасный фрагмент данных в поле: ${malCheck.field}`,
      incidentType: 'xss_or_injection_attempt',
    };
  }

  // 3. Privilege Tampering Check
  const privCheck = checkPrivilegeTampering(collection, payload, authUser);
  if (privCheck.tampered) {
    return {
      valid: false,
      statusCode: 403,
      error: `Попытка несанкционированной модификации защищенного поля: ${privCheck.field}`,
      incidentType: 'privilege_tampering',
    };
  }

  const isStaff = authUser?.role === 'owner' || authUser?.role === 'employee';
  const sanitized = { ...payload };

  const urlCheck = validateAndSanitizeImageUrlsInPayload(sanitized);
  if (!urlCheck.valid) {
    return urlCheck;
  }
  if (urlCheck.sanitizedPayload) {
    Object.assign(sanitized, urlCheck.sanitizedPayload);
  }

  // 4. Per-Collection Validation Rules
  if (collection === 'lots') {
    if (Object.prototype.hasOwnProperty.call(sanitized, 'views')) {
      return { valid: false, statusCode: 400, code: 'FIELD_READ_ONLY', error: 'Поле views доступно только для чтения' };
    }

    if (method === 'POST') {
      const cityErr = requireStrictString(sanitized.city, 'city', 80, true);
      if (cityErr) return { valid: false, statusCode: 400, error: cityErr };

      const locSource = sanitized.complexName ?? sanitized.address ?? sanitized.streetAddress;
      const locErr = requireStrictString(locSource, 'complexName', 160, true);
      if (locErr) return { valid: false, statusCode: 400, error: 'Укажите название ЖК (complexName) или адрес (address)' };

      const rawPostPrice = sanitized.dduContractPrice ?? sanitized.contractPriceRub ?? sanitized.contractPrice ?? sanitized.priceRub ?? sanitized.price;
      const postPriceErr = requireStrictFiniteNumber(rawPostPrice, 'dduContractPrice', 1000000, 500000000);
      if (postPriceErr) return { valid: false, statusCode: 400, error: postPriceErr };

      const rawPostArea = sanitized.areaM2 ?? sanitized.area;
      const postAreaErr = requireStrictFiniteNumber(rawPostArea, 'areaM2', 15, 600);
      if (postAreaErr) return { valid: false, statusCode: 400, error: postAreaErr };
    }

    if (sanitized.dealTrack !== undefined) {
      if (sanitized.dealTrack !== 'ddu_cession' && sanitized.dealTrack !== 'secondary_dkp') {
        if (typeof sanitized.dealTrack !== 'string') {
          return { valid: false, statusCode: 400, error: 'Поле dealTrack должно быть строкой' };
        }
        sanitized.dealTrack = 'ddu_cession';
      }
    } else if (method === 'POST') {
      sanitized.dealTrack = 'ddu_cession';
    }

    const isSecondary = sanitized.dealTrack === 'secondary_dkp';
    const rawContractPrice =
      sanitized.dduContractPrice ??
      sanitized.contractPriceRub ??
      sanitized.contractPrice ??
      sanitized.priceRub ??
      sanitized.price;
    if (rawContractPrice !== undefined) {
      const priceFieldName =
        sanitized.dduContractPrice !== undefined
          ? 'dduContractPrice'
          : sanitized.contractPriceRub !== undefined
          ? 'contractPriceRub'
          : sanitized.contractPrice !== undefined
          ? 'contractPrice'
          : sanitized.priceRub !== undefined
          ? 'priceRub'
          : 'price';
      const err = requireStrictFiniteNumber(rawContractPrice, priceFieldName, 1000000, 500000000);
      if (err) {
        return {
          valid: false,
          statusCode: 400,
          error: isSecondary
            ? `${err} (стоимость недвижимости по ДКП от 1 000 000 до 500 000 000 ₽)`
            : `${err} (стоимость ДДУ от 1 000 000 до 500 000 000 ₽)`,
        };
      }
    }

    const paidFields: Array<[string, unknown]> = [
      ['cashPaidBySeller', sanitized.cashPaidBySeller],
      ['paidAmountRub', sanitized.paidAmountRub],
      ['paidBySellerRub', sanitized.paidBySellerRub],
      ['paidAmount', sanitized.paidAmount],
    ];
    for (const [paidFieldName, paidVal] of paidFields) {
      if (paidVal !== undefined && paidVal !== null) {
        const paidErr = requireStrictFiniteNumber(paidVal, paidFieldName, 1, 500000000);
        if (paidErr) {
          return { valid: false, statusCode: 400, error: paidErr };
        }
        if (typeof rawContractPrice === 'number' && Number.isFinite(rawContractPrice) && Number(paidVal) > rawContractPrice) {
          return {
            valid: false,
            statusCode: 400,
            code: 'INVALID_PRICE_RELATION',
            error: isSecondary
              ? `Внесенная продавцом сумма (${paidFieldName}) не может превышать стоимость недвижимости по ДКП`
              : `Внесенная продавцом сумма (${paidFieldName}) не может превышать стоимость договора ДДУ`,
          };
        }
      }
    }

    if (sanitized.todayDeveloperPrice !== undefined) {
      const err = requireStrictFiniteNumber(sanitized.todayDeveloperPrice, 'todayDeveloperPrice', 1000000, 700000000);
      if (err) return { valid: false, statusCode: 400, error: err };
    }

    const rawArea = sanitized.areaM2 ?? sanitized.area;
    if (rawArea !== undefined) {
      const areaField = sanitized.areaM2 !== undefined ? 'areaM2' : 'area';
      const err = requireStrictFiniteNumber(rawArea, areaField, 15, 600);
      if (err) return { valid: false, statusCode: 400, error: err };
    }

    if (sanitized.rooms !== undefined) {
      if (typeof sanitized.rooms === 'number') {
        if (!Number.isFinite(sanitized.rooms) || !Number.isInteger(sanitized.rooms) || sanitized.rooms < 0 || sanitized.rooms > 10) {
          return { valid: false, statusCode: 400, error: 'Поле rooms должно быть целым числом от 0 до 10' };
        }
      } else if (typeof sanitized.rooms === 'string') {
        if (!VALID_LOT_ROOM_STRINGS.has(sanitized.rooms.trim())) {
          return { valid: false, statusCode: 400, error: 'Поле rooms содержит недопустимое значение комнатности' };
        }
      } else {
        return { valid: false, statusCode: 400, error: 'Поле rooms должно быть целым числом (0..10) или допустимым кодом комнатности' };
      }
    }

    if (sanitized.constructionReadinessPercent !== undefined) {
      const err = requireStrictFiniteNumber(sanitized.constructionReadinessPercent, 'constructionReadinessPercent', 0, 100);
      if (err) return { valid: false, statusCode: 400, error: err };
    }

    if (sanitized.serviceCommissionRate !== undefined) {
      const err = requireStrictFiniteNumber(sanitized.serviceCommissionRate, 'serviceCommissionRate', 0, 10);
      if (err) return { valid: false, statusCode: 400, error: err };
    }

    if (sanitized.floor !== undefined) {
      const flErr = requireStrictFiniteNumber(sanitized.floor, 'floor', 1, 120);
      if (flErr) return { valid: false, statusCode: 400, error: flErr };
      if (!Number.isInteger(sanitized.floor)) {
        return { valid: false, statusCode: 400, error: 'Поле floor должно быть целым числом' };
      }
    }

    if (sanitized.totalFloors !== undefined) {
      const tfErr = requireStrictFiniteNumber(sanitized.totalFloors, 'totalFloors', 1, 120);
      if (tfErr) return { valid: false, statusCode: 400, error: tfErr };
      if (!Number.isInteger(sanitized.totalFloors)) {
        return { valid: false, statusCode: 400, error: 'Поле totalFloors должно быть целым числом' };
      }
    }

    if (sanitized.floor !== undefined && sanitized.totalFloors !== undefined && sanitized.floor > sanitized.totalFloors) {
      return { valid: false, statusCode: 400, error: `Недопустимый этаж (${sanitized.floor}) для здания в ${sanitized.totalFloors} этажей` };
    }

    const stringBounds: Array<[string, number]> = [
      ['headline', 200],
      ['complexName', 160],
      ['address', 300],
      ['streetAddress', 300],
      ['description', 5000],
      ['notes', 2000],
    ];
    for (const [field, maxLen] of stringBounds) {
      if (sanitized[field] !== undefined && sanitized[field] !== null) {
        const sErr = requireStrictString(sanitized[field], field, maxLen);
        if (sErr) return { valid: false, statusCode: 400, error: sErr };
      }
    }

    if (sanitized.tags !== undefined) {
      if (!Array.isArray(sanitized.tags) || sanitized.tags.length > 15) {
        return { valid: false, statusCode: 400, error: 'Поле tags должно быть массивом (не более 15 элементов)' };
      }
      for (const tag of sanitized.tags) {
        const tErr = requireStrictString(tag, 'tags', 40, true);
        if (tErr) return { valid: false, statusCode: 400, error: tErr };
      }
    }

    if (sanitized.sellerInn) {
      const innRes = validateRussianInn(sanitized.sellerInn);
      if (!innRes.valid) {
        return {
          valid: false,
          statusCode: 400,
          error: 'Неверная контрольная сумма ИНН правообладателя (12 или 10 цифр)',
        };
      }
    }
    if (sanitized.developerInn) {
      const innRes = validateRussianInn(sanitized.developerInn);
      if (!innRes.valid || innRes.type !== 'legal_entity') {
        return {
          valid: false,
          statusCode: 400,
          error: 'Неверная контрольная сумма ИНН застройщика (10 цифр)',
        };
      }
    }

    // Force non-staff submission defaults
    if (!isStaff && method === 'POST') {
      sanitized.status = 'intake_moderation';
      sanitized.isApproved = false;
      delete sanitized.curatorApprovedImages;
      delete sanitized.legalVerification;
    }
  }

  if (collection === 'market_settings') {
    const percentFields = [
      'familyMortgageRatePercent',
      'cbrKeyRatePercent',
      'buyerCommissionPercent',
      'developerPenaltyPercent',
    ];
    for (const key of Object.keys(sanitized)) {
      if (percentFields.includes(key) || key.endsWith('Percent')) {
        if (sanitized[key] !== undefined) {
          const pErr = requireStrictFiniteNumber(sanitized[key], key, 0, 100);
          if (pErr) return { valid: false, statusCode: 400, error: pErr };
        }
      }
    }
    if (sanitized.districtYieldConfigs !== undefined) {
      if (typeof sanitized.districtYieldConfigs !== 'object' || sanitized.districtYieldConfigs === null || Array.isArray(sanitized.districtYieldConfigs)) {
        return { valid: false, statusCode: 400, error: 'Поле districtYieldConfigs должно быть объектом' };
      }
      for (const [dKey, cfgItem] of Object.entries(sanitized.districtYieldConfigs as Record<string, any>)) {
        if (!cfgItem || typeof cfgItem !== 'object') {
          return { valid: false, statusCode: 400, error: `Некорректная конфигурация districtYieldConfigs.${dKey}` };
        }
        for (const subField of ['dailyRentPercentOfMarket', 'monthlyRentPercentOfMarket', 'annualGrowthPercent']) {
          if (cfgItem[subField] !== undefined) {
            const subErr = requireStrictFiniteNumber(cfgItem[subField], `districtYieldConfigs.${dKey}.${subField}`, 0, 100);
            if (subErr) return { valid: false, statusCode: 400, error: subErr };
          }
        }
      }
    }
  }

  if (collection === 'seller_requests') {
    if (sanitized.dealTrack) {
      if (sanitized.dealTrack !== 'ddu_cession' && sanitized.dealTrack !== 'secondary_dkp') {
        sanitized.dealTrack = 'ddu_cession';
      }
    } else {
      sanitized.dealTrack = 'ddu_cession';
    }

    const isSecondary = sanitized.dealTrack === 'secondary_dkp';
    const rawContractPrice =
      sanitized.contractPriceRub ??
      sanitized.dduContractPrice ??
      sanitized.contractPrice ??
      sanitized.priceRub ??
      sanitized.price;
    const hasContractPrice = rawContractPrice !== undefined && rawContractPrice !== null;

    if (!isStaff || hasContractPrice) {
      const contractPrice = Number(rawContractPrice);
      if (isNaN(contractPrice) || contractPrice < 1000000 || contractPrice > 500000000) {
        return {
          valid: false,
          statusCode: 400,
          error: isSecondary
            ? 'Стоимость объекта (ДКП) должна быть от 1 000 000 до 500 000 000 ₽'
            : 'Стоимость договора ДДУ должна быть от 1 000 000 до 500 000 000 ₽',
        };
      }

      const paidCandidates = [
        sanitized.paidAmountRub,
        sanitized.cashPaidBySeller,
        sanitized.paidBySellerRub,
        sanitized.paidAmount,
      ].filter((v) => v !== undefined && v !== null);
      for (const candidateVal of paidCandidates) {
        const paidAmount = Number(candidateVal);
        if (isNaN(paidAmount) || paidAmount <= 0) {
          return { valid: false, statusCode: 400, error: 'Укажите фактически внесенную сумму (больше 0 ₽)' };
        }
        if (paidAmount > contractPrice) {
          return {
            valid: false,
            statusCode: 400,
            code: 'INVALID_PRICE_RELATION',
            error: isSecondary
              ? 'Внесенная сумма не может быть больше стоимости объекта по ДКП'
              : 'Внесенная сумма не может быть больше стоимости договора',
          };
        }
      }
    }

    if (sanitized.areaM2 !== undefined) {
      const area = Number(sanitized.areaM2);
      if (area < 15 || area > 600) {
        return { valid: false, statusCode: 400, error: 'Площадь квартиры должна быть от 15 до 600 м²' };
      }
    }

    if (sanitized.floor !== undefined && sanitized.totalFloors !== undefined) {
      const fl = Number(sanitized.floor);
      const tf = Number(sanitized.totalFloors);
      if (fl < 1 || tf < 1 || tf > 120 || fl > tf) {
        return { valid: false, statusCode: 400, error: `Этаж ${fl} не может быть больше общей этажности ${tf}` };
      }
    }

    if (sanitized.sellerPhone || sanitized.phone) {
      const phRes = validateRussianPhone(sanitized.sellerPhone || sanitized.phone);
      if (!phRes.valid) return { valid: false, statusCode: 400, error: 'Укажите корректный номер телефона РФ' };
    }

    if (sanitized.sellerInn) {
      const innRes = validateRussianInn(sanitized.sellerInn);
      if (!innRes.valid) {
        return {
          valid: false,
          statusCode: 400,
          error: 'Неверная контрольная сумма ИНН правообладателя (12 или 10 цифр)',
        };
      }
    }

    if (sanitized.developerInn) {
      const innRes = validateRussianInn(sanitized.developerInn);
      if (!innRes.valid || innRes.type !== 'legal_entity') {
        return {
          valid: false,
          statusCode: 400,
          error: 'Неверная контрольная сумма ИНН застройщика (10 цифр)',
        };
      }
    }

    if (sanitized.complexName) sanitized.complexName = sanitizeText(sanitized.complexName, 160);
    if (sanitized.developer) sanitized.developer = sanitizeText(sanitized.developer, 160);
    if (sanitized.dduNumber) sanitized.dduNumber = sanitizeText(sanitized.dduNumber, 80);
    if (sanitized.notes) sanitized.notes = sanitizeText(sanitized.notes, 2000);
  }

  if (collection === 'buyer_applications') {
    const lotCode = (sanitized.lotCode || sanitized.lotId || '').trim();
    if (!lotCode) {
      return { valid: false, statusCode: 400, error: 'Не указан обязательный идентификатор лота (lotCode)' };
    }

    // Server-side YDB existence check
    let lot = await ydb.getItem('lots', lotCode);
    if (!lot) {
      if (ydb.isV2TablesEnabled()) {
        const clean = String(lotCode).trim();
        lot =
          (await ydb.queryAllByIndex({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: clean, limit: 5 }))[0] ||
          (await ydb.queryAllByIndex({ tableName: 'lots', indexName: 'lotCode-index', hashKey: 'lotCode', hashValue: clean.toUpperCase(), limit: 5 }))[0] ||
          null;
      } else {
        const allLots = await ydb.scanAll('lots', 500);
        lot = allLots.find((l: any) => l.lotCode === lotCode || l.id === lotCode || l.code === lotCode);
      }
    }

    if (!lot) {
      return { valid: false, statusCode: 404, error: `Объект с кодом ${lotCode} не найден в каталоге` };
    }

    if (!isStaff) {
      const validStatuses = new Set(['active', 'available', 'reserved']);
      if (!lot.isApproved || !validStatuses.has(lot.status)) {
        return { valid: false, statusCode: 400, code: 'LOT_NOT_AVAILABLE', error: `Этот лот (#${lotCode}) уже закрыт или недоступен для подачи заявок` };
      }
    }

    const lotRefPrice = Number(lot.dduContractPrice || lot.todayDeveloperPrice || lot.cashPaidBySeller || lot.price || 0);
    const maxAllowedBudgetRub =
      lotRefPrice > 0 ? Math.min(1_000_000_000, Math.round(lotRefPrice * 10)) : 500_000_000;
    const minConfirmedCash = computeMinConfirmedCashRub(lot);

    for (const budgetField of ['availableLiquidity', 'availableLiquidityRub', 'confirmedCashRub', 'offeredPriceRub'] as const) {
      if (sanitized[budgetField] !== undefined) {
        const rawVal = sanitized[budgetField];
        if (rawVal === null || typeof rawVal === 'boolean' || (typeof rawVal === 'string' && rawVal.trim() === '')) {
          return {
            valid: false,
            statusCode: 400,
            code: 'BAD_REQUEST',
            error: `Поле ${budgetField} должно быть положительным числом до ${maxAllowedBudgetRub.toLocaleString('ru-RU')} ₽`,
          };
        }
        const numVal = Number(rawVal);
        if (budgetField === 'confirmedCashRub') {
          const maxConfirmedCash = Math.min(maxAllowedBudgetRub, MAX_CLOSING_FINANCIAL_AMOUNT_RUB);
          if (!Number.isFinite(numVal) || numVal < minConfirmedCash || numVal > maxConfirmedCash) {
            return {
              valid: false,
              statusCode: 400,
              code: 'INVALID_FINANCIAL_AMOUNT',
              error: `Поле confirmedCashRub должно быть от ${minConfirmedCash.toLocaleString('ru-RU')} до ${maxConfirmedCash.toLocaleString('ru-RU')} ₽`,
            };
          }
        } else if (!Number.isFinite(numVal) || numVal <= 0 || numVal > maxAllowedBudgetRub) {
          return {
            valid: false,
            statusCode: 400,
            code: 'BAD_REQUEST',
            error: `Сумма (${budgetField}) должна быть больше 0 и не превышать ${maxAllowedBudgetRub.toLocaleString('ru-RU')} ₽`,
          };
        }
      }
    }

    // Duplicate Bid Guard for clients on POST
    if (!isStaff && method === 'POST' && authUser) {
      const userBids = ydb.isV2TablesEnabled()
        ? await ydb.queryAllByIndex({ tableName: 'buyer_applications', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: authUser.id })
        : await ydb.scanAll('buyer_applications', 500);
      const existingActiveBid = userBids.find(
        (b: any) =>
          (b.userId === authUser.id || b.uid === authUser.id) &&
          (b.lotCode === lotCode || b.lotId === lotCode) &&
          b.status !== 'cancelled' &&
          b.status !== 'declined' &&
          b.status !== 'rejected'
      );

      if (existingActiveBid) {
        return {
          valid: false,
          statusCode: 409,
          error: `Вы уже подали активную заявку на лот #${lotCode}. Повторная заявка не требуется.`,
        };
      }
    }
  }

  if (collection === 'curator_messages' || collection === 'deal_messages') {
    const rawText = String(sanitized.text || '').trim();
    if (!rawText) {
      return { valid: false, statusCode: 400, error: 'Сообщение не может быть пустым' };
    }
    if (rawText.length > 2000) {
      return { valid: false, statusCode: 400, error: 'Длина сообщения не должна превышать 2000 символов' };
    }

    // Check contact leak for clients
    if (!isStaff) {
      const leakCheck = detectContactLeakInChat(rawText);
      if (leakCheck.leaked) {
        return {
          valid: false,
          statusCode: 400,
          error:
            'В целях безопасности сделки обмен личными телефонами и внешними ссылками в чате ограничен. Все контакты координирует куратор DomExit.',
          incidentType: 'chat_contact_leak_attempt',
        };
      }
    }

    sanitized.text = sanitizeText(rawText, 2000);
  }

  if (collection === 'partner_preliminary_requests') {
    if (sanitized.clientPhone) {
      const phRes = validateRussianPhone(sanitized.clientPhone);
      if (!phRes.valid) return { valid: false, statusCode: 400, error: 'Укажите корректный номер телефона клиента' };
    }

    if (!isStaff && method === 'POST') {
      const now = new Date();
      sanitized.createdAt = now.toISOString();
      sanitized.expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();
      sanitized.fixedRewardPerDealRub = 30000;
      sanitized.status = 'pending_client';

      // Check duplicate client phone or code
      const cleanPhone = (sanitized.clientPhone || '').replace(/\D/g, '');
      const cleanClientCode = (sanitized.clientCode || '').trim().toUpperCase();

      if (cleanPhone || cleanClientCode) {
        const allPre = await ydb.scanAll('partner_preliminary_requests', 500);
        const nowMs = Date.now();
        const activeDuplicate = allPre.find((p: any) => {
          if (p.status === 'expired' || new Date(p.expiresAt).getTime() < nowMs) return false;
          const pPhone = (p.clientPhone || '').replace(/\D/g, '');
          const pCode = (p.clientCode || '').trim().toUpperCase();
          return (cleanPhone && pPhone === cleanPhone) || (cleanClientCode && pCode === cleanClientCode);
        });

        if (activeDuplicate) {
          return {
            valid: false,
            statusCode: 409,
            error: 'Клиент с такими данными уже зафиксирован действующей предварительной заявкой на 7 дней.',
          };
        }
      }
    }
  }

  if (collection === 'partners' || collection === 'partner_applications' || collection === 'investor_applications') {
    if (sanitized.phone || sanitized.contactTelegramOrPhone) {
      const ph = sanitized.phone || sanitized.contactTelegramOrPhone;
      // If looks like phone number, check format
      if (/\d{7,}/.test(ph)) {
        const phRes = validateRussianPhone(ph);
        if (!phRes.valid) return { valid: false, statusCode: 400, error: 'Укажите корректный номер телефона РФ' };
      }
    }

    if (sanitized.inn) {
      const innRes = validateRussianInn(sanitized.inn);
      if (!innRes.valid) return { valid: false, statusCode: 400, error: innRes.message };
    }

    if (sanitized.name) sanitized.name = stripHtmlTagsPlain(sanitized.name, 160);
    if (sanitized.fullName) sanitized.fullName = stripHtmlTagsPlain(sanitized.fullName, 160);
    if (sanitized.email) sanitized.email = stripHtmlTagsPlain(sanitized.email, 160).toLowerCase();
    if (sanitized.organization) sanitized.organization = stripHtmlTagsPlain(sanitized.organization, 160);
    if (sanitized.companyName) sanitized.companyName = stripHtmlTagsPlain(sanitized.companyName, 160);
    if (sanitized.company) sanitized.company = stripHtmlTagsPlain(sanitized.company, 160);
    if (sanitized.agencyName) sanitized.agencyName = stripHtmlTagsPlain(sanitized.agencyName, 160);
    if (sanitized.specialization) sanitized.specialization = stripHtmlTagsPlain(sanitized.specialization, 300);
    if (sanitized.comment) sanitized.comment = stripHtmlTagsPlain(sanitized.comment, 2000);
    if (sanitized.notes) sanitized.notes = stripHtmlTagsPlain(sanitized.notes, 2000);
    if (sanitized.customProposal) sanitized.customProposal = stripHtmlTagsPlain(sanitized.customProposal, 2000);
  }

  if (collection === 'developer_accreditation_requests' || collection === 'developers') {
    const rawDevInn = sanitized.developerInn ?? sanitized.inn;
    if (rawDevInn) {
      const innRes = validateRussianInn(rawDevInn);
      if (!innRes.valid || innRes.type !== 'legal_entity') {
        return {
          valid: false,
          statusCode: 400,
          error: 'Неверная контрольная сумма ИНН застройщика (10 цифр)',
        };
      }
    }
    if (sanitized.developerName) sanitized.developerName = sanitizeText(sanitized.developerName, 160);
    if (sanitized.name) sanitized.name = sanitizeText(sanitized.name, 160);
  }

  if (collection === 'employees' || collection === 'users') {
    if (sanitized.telegram !== undefined) {
      const tgRes = validateTelegramHandle(sanitized.telegram);
      if (!tgRes.valid) {
        return {
          valid: false,
          statusCode: 400,
          code: 'INVALID_TELEGRAM',
          error: tgRes.error,
        };
      }
      sanitized.telegram = tgRes.normalizedHandle;
    }
    if (sanitized.telegramUsername !== undefined) {
      const tgUserRes = validateTelegramHandle(sanitized.telegramUsername);
      if (!tgUserRes.valid) {
        return {
          valid: false,
          statusCode: 400,
          code: 'INVALID_TELEGRAM',
          error: tgUserRes.error,
        };
      }
      sanitized.telegramUsername = tgUserRes.username;
    }
  }

  if (collection === 'employees' || (collection === 'users' && (sanitized.role === 'employee' || sanitized.role === 'admin'))) {
    if (method === 'POST' || sanitized.name !== undefined) {
      const rawEmpName = typeof sanitized.name === 'string' ? sanitized.name.replace(/<[^>]*>/g, '').trim() : '';
      if (!rawEmpName || rawEmpName.length < 2 || rawEmpName.length > 160) {
        return {
          valid: false,
          statusCode: 400,
          error: 'Укажите корректное ФИО сотрудника (от 2 до 160 символов без HTML-тегов)',
        };
      }
      sanitized.name = sanitizeText(rawEmpName, 160);
    }

    if (method === 'POST' || sanitized.phone !== undefined) {
      const phRes = validateRussianPhone(String(sanitized.phone || ''));
      if (!phRes.valid) {
        return {
          valid: false,
          statusCode: 400,
          code: 'INVALID_PHONE',
          error: 'Укажите корректный российский номер телефона сотрудника (+7 ...)',
        };
      }
      if (phRes.normalized) {
        sanitized.phone = phRes.normalized;
      }
    }

    if (sanitized.email !== undefined) {
      if (typeof sanitized.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sanitized.email.trim())) {
        return {
          valid: false,
          statusCode: 400,
          error: 'Укажите корректный email сотрудника',
        };
      }
      sanitized.email = sanitized.email.trim().toLowerCase();
    }
  }

  if (collection === 'deals') {
    const dealBankCheck = validateAndSanitizeClosingBankDetails(sanitized);
    if (!dealBankCheck.valid) {
      return dealBankCheck;
    }
    if (dealBankCheck.sanitizedPayload) {
      Object.assign(sanitized, dealBankCheck.sanitizedPayload);
    }
    const dealFinCheck = validateDealClosingFinancialLimits({ payload: sanitized });
    if (!dealFinCheck.valid) {
      return dealFinCheck;
    }
  }

  return { valid: true, sanitizedPayload: sanitized };
}
