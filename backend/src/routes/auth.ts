import crypto from 'node:crypto';
import { UserProfile, UserRole, YcHttpEvent, YcHttpResponse } from '../types.js';
import {
  json,
  redirect,
  parseBody,
  parseCookies,
  getClientIp,
  createSessionCookie,
  clearSessionCookie,
  createOAuthStateCookie,
  clearOAuthStateCookie,
  DEFAULT_SESSION_TTL_SECONDS,
} from '../lib/http.js';
import { getConfig } from '../lib/config.js';
import { getYdbClient } from '../lib/ydbClient.js';
import {
  hashPassword,
  verifyPassword,
  createJwt,
  verifyJwt,
  getAuthenticatedUser,
  resolveAuthenticatedUser,
  SESSION_REFRESH_THRESHOLD_SECONDS,
  invalidateAuthUserCache,
  checkLoginRateLimit,
  recordFailedLogin,
  resetFailedLogin,
} from '../lib/cryptoAuth.js';
import { consumeQuota, recordSecurityIncident } from '../lib/anomalyDetector.js';
import {
  sendEmail,
  renderPasswordResetEmail,
  renderPasswordChangedSecurityEmail,
  renderWelcomeVerificationEmail,
  maskEmail,
} from '../lib/emailService.js';
import { logger } from '../lib/logger.js';
import { checkRateLimit } from '../lib/rateLimit.js';
import { memoryCache, appCache } from '../lib/memoryCache.js';
import { writeServerAuditLog } from '../lib/auditLogger.js';
import { validateTelegramHandle } from '../lib/validationAndGuards.js';

const CLIENT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CANONICAL_POLICY_VERSION = '2026.1';

export function isEmailVerificationRequired(user: UserProfile | null | undefined): boolean {
  if (!user) return true;
  if (user.emailVerified === false) return true;
  if (user.role !== 'owner' && user.role !== 'employee' && user.emailVerified !== true) {
    return true;
  }
  return false;
}

/**
 * Strips sensitive authentication & verification secrets from a user record
 * before returning it to any client.
 */
export function sanitizeUserForClient(user: Record<string, any>): UserProfile {
  const hasPassword = Boolean(
    user.hasPassword || (user.passwordHash && String(user.passwordHash).length > 0)
  );
  const cleanUser: Record<string, any> = {
    ...user,
    hasPassword,
    emailVerified: Boolean(user.emailVerified),
    favorites: Array.isArray(user.favorites) ? user.favorites : [],
    agreedPolicyVersion: user.agreedPolicyVersion || CANONICAL_POLICY_VERSION,
    acceptedLegalVersion: user.acceptedLegalVersion || CANONICAL_POLICY_VERSION,
  };
  delete cleanUser.passwordHash;
  delete cleanUser.emailVerificationTokenHash;
  delete cleanUser.emailVerificationExpiresAt;
  delete cleanUser.passwordResetTokenHash;
  delete cleanUser.otpHash;
  delete cleanUser.otpSalt;
  // Strip legacy HTML markup from stored telegram handles on read (stored-XSS hardening)
  for (const field of ['telegram', 'telegramUsername'] as const) {
    if (typeof cleanUser[field] === 'string' && /[<>]/.test(cleanUser[field])) {
      cleanUser[field] = String(cleanUser[field])
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<[^>]*>/g, '')
        .replace(/[<>]/g, '')
        .trim()
        .slice(0, 100);
    }
  }
  return cleanUser as UserProfile;
}

async function generateUniqueClientCode(ydb: ReturnType<typeof getYdbClient>): Promise<string> {
  for (let attempt = 0; attempt < 6; attempt++) {
    let suffix = '';
    for (let i = 0; i < 6; i++) {
      suffix += CLIENT_CODE_ALPHABET[crypto.randomInt(0, CLIENT_CODE_ALPHABET.length)];
    }
    const candidate = `DEX-${suffix}`;
    try {
      const existing = await ydb.findByField<UserProfile>('users', 'clientCode', candidate);
      if (!existing || existing.length === 0) {
        return candidate;
      }
    } catch {
      return candidate;
    }
  }
  return `DEX-${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}

export function normalizeRussianPhone(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return undefined;
  let normalized = digits;
  if (normalized.startsWith('8') || normalized.startsWith('7')) {
    normalized = normalized.slice(1);
  }
  normalized = normalized.slice(0, 10);
  if (normalized.length === 10) {
    return `+7 (${normalized.slice(0, 3)}) ${normalized.slice(3, 6)}-${normalized.slice(6, 8)}-${normalized.slice(8, 10)}`;
  }
  return raw.trim();
}

export function normalizeE164Phone(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return undefined;
  let normalized = digits;
  if (normalized.startsWith('8') && normalized.length === 11) {
    normalized = '7' + normalized.slice(1);
  } else if (normalized.length === 10) {
    normalized = '7' + normalized;
  }
  if (normalized.length >= 11) {
    return `+${normalized}`;
  }
  return undefined;
}

export async function handleAuth(event: YcHttpEvent, subPath: string): Promise<YcHttpResponse> {
  const method = event.httpMethod.toUpperCase();
  const cfg = getConfig();
  const ydb = getYdbClient();

  // POST /api/auth/register
  if (subPath === '/register' && method === 'POST') {
    const rateCheck = checkRateLimit(event, {
      scope: 'auth_register',
      limit: 10,
      windowSec: 900,
      customMessageRu: 'Превышен лимит регистраций с вашего IP-адреса. Пожалуйста, подождите 15 минут.',
    });
    if (!rateCheck.allowed) return rateCheck.response!;

    const clientIp = getClientIp(event);
    const regQuota = await consumeQuota({
      scope: 'auth_register_ip',
      actorKey: clientIp || 'unknown_ip',
      limit: 10,
      windowSec: 900,
      event,
    });
    if (!regQuota.allowed) {
      await recordSecurityIncident({
        type: 'auth_bruteforce_or_probe',
        severity: 'medium',
        clientIp,
        endpoint: '/api/auth/register',
        summary: 'Превышен лимит регистраций с одного IP адреса (максимум 5 в час)',
      });
      return json(
        event,
        429,
        {
          error: 'Превышен лимит регистраций с вашего IP-адреса. Пожалуйста, подождите.',
          retryAfter: regQuota.retryAfterSec,
        },
        { extraHeaders: { 'Retry-After': String(regQuota.retryAfterSec) } }
      );
    }

    const body = parseBody<{
      email?: unknown;
      password?: unknown;
      name?: unknown;
      phone?: unknown;
      role?: unknown;
      consents?: unknown;
      pdProcessing?: unknown;
      termsAgreed?: unknown;
      acceptedPrivacy?: unknown;
      acceptedTerms?: unknown;
      consentPd?: unknown;
      consentTerms?: unknown;
      consentAccepted?: unknown;
      consentsAccepted?: unknown;
      acceptedLegal?: unknown;
      agreedPolicyVersion?: unknown;
      acceptedLegalVersion?: unknown;
    }>(event);

    if (
      typeof body?.email !== 'string' ||
      typeof body?.password !== 'string' ||
      typeof body?.name !== 'string' ||
      (body?.phone !== undefined && typeof body.phone !== 'string') ||
      (body?.role !== undefined && typeof body.role !== 'string')
    ) {
      return json(event, 400, { error: 'Некорректный тип параметров регистрации (ожидаются строки)' });
    }

    const consentsObj =
      body.consents && typeof body.consents === 'object' ? (body.consents as Record<string, unknown>) : null;
    if (consentsObj && (consentsObj.pdProcessing !== true || consentsObj.termsAgreed !== true)) {
      return json(event, 400, {
        code: 'CONSENT_REQUIRED',
        error: 'Для регистрации необходимо согласие на обработку персональных данных и принятие Пользовательского соглашения.',
      });
    }
    const pdAccepted =
      consentsObj?.pdProcessing === true ||
      body.pdProcessing === true ||
      body.acceptedPrivacy === true ||
      body.consentPd === true;
    const termsAccepted =
      consentsObj?.termsAgreed === true ||
      body.termsAgreed === true ||
      body.acceptedTerms === true ||
      body.consentTerms === true;
    const unifiedAccepted =
      body.consentAccepted === true ||
      body.consentsAccepted === true ||
      body.acceptedLegal === true;
    if (!((pdAccepted && termsAccepted) || unifiedAccepted)) {
      return json(event, 400, {
        code: 'CONSENT_REQUIRED',
        error: 'Для регистрации необходимо согласие на обработку персональных данных и принятие Пользовательского соглашения.',
      });
    }

    const email = body.email.trim().toLowerCase();
    const password = body.password;
    const rawName = body.name.trim();
    const cleanName = rawName.replace(/<[^>]*>/g, '').trim();
    const rawPhone = typeof body.phone === 'string' ? body.phone.trim() : '';

    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json(event, 400, { error: 'Некорректный адрес электронной почты' });
    }
    if (/[<>]/.test(rawName) || cleanName.length < 2 || cleanName.length > 120) {
      return json(event, 400, { error: 'Имя должно содержать от 2 до 120 символов без HTML-тегов' });
    }
    if (password.length < 8 || password.length > 128) {
      return json(event, 400, { error: 'Пароль должен содержать от 8 до 128 символов' });
    }
    if (!/[A-Za-zА-Яа-яЁё]/.test(password) || !/\d/.test(password)) {
      return json(event, 400, { error: 'Пароль должен содержать как буквы, так и цифры' });
    }
    if (rawPhone) {
      const phoneDigits = rawPhone.replace(/\D/g, '');
      if (
        /[A-Za-zА-Яа-яЁё]/.test(rawPhone) ||
        (phoneDigits.length !== 10 &&
          !(phoneDigits.length === 11 && (phoneDigits.startsWith('7') || phoneDigits.startsWith('8'))))
      ) {
        return json(event, 400, { error: 'Укажите корректный российский номер телефона (+7 XXX XXX-XX-XX)' });
      }
    }

    const name = cleanName;
    const phone = normalizeRussianPhone(rawPhone || undefined);

    // Role security check: public registration creates unified client (buyer + seller), allowing activeRole choice between buyer/seller only
    const requestedActiveRole = body.role === 'seller' ? 'seller' : 'buyer';
    const assignedRole: UserRole = requestedActiveRole;
    const clientRoles: UserRole[] = ['buyer', 'seller'];

    // Check if user already exists
    const existingList = await ydb.findByField<UserProfile>('users', 'email', email);
    const existingWithPass = existingList.find((u) => Boolean(u.passwordHash));

    if (existingWithPass) {
      return json(event, 409, { error: 'Пользователь с таким email уже зарегистрирован' });
    }

    const passwordHash = await hashPassword(password);
    const now = new Date().toISOString();
    const phoneNormalized = normalizeE164Phone(rawPhone || undefined);

    let userToSave: UserProfile;
    if (existingList.length > 0) {
      // User existed (e.g. from OAuth) without password: safe merge without duplicate record
      const existing = existingList[0];
      const existingCode = existing.clientCode;
      const clientCode =
        existingCode && existingCode !== 'DEX-000000' && existingCode !== 'DEX-784105'
          ? existingCode
          : await generateUniqueClientCode(ydb);
      const providers = new Set(existing.authProviders || []);
      providers.add('password');
      if (existing.yandexId || existing.authProvider === 'yandex') providers.add('yandex');
      userToSave = {
        ...existing,
        email,
        name: name || existing.name,
        phone: phone || existing.phone,
        phoneNormalized: phoneNormalized || existing.phoneNormalized,
        clientCode,
        passwordHash,
        emailVerified: existing.emailVerified ?? false,
        favorites: Array.isArray(existing.favorites) ? existing.favorites : [],
        authProviders: Array.from(providers) as Array<'password' | 'yandex' | 'phone'>,
        tokenVersion: (existing.tokenVersion ?? 1) + 1,
        authProvider: existing.authProvider || 'local',
        agreedPolicyVersion: CANONICAL_POLICY_VERSION,
        acceptedLegalVersion: CANONICAL_POLICY_VERSION,
        acceptedLegalAt: existing.acceptedLegalAt || now,
      };
    } else {
      const userId = `usr-${crypto.randomUUID().substring(0, 12)}`;
      const clientCode = await generateUniqueClientCode(ydb);
      userToSave = {
        id: userId,
        email,
        name,
        phone,
        phoneNormalized,
        clientCode,
        role: 'buyer',
        activeRole: assignedRole,
        roles: clientRoles,
        registeredAt: now,
        authProvider: 'local',
        authProviders: ['password'],
        emailVerified: false,
        tokenVersion: 1,
        favorites: [],
        passwordHash,
        agreedPolicyVersion: CANONICAL_POLICY_VERSION,
        acceptedLegalVersion: CANONICAL_POLICY_VERSION,
        acceptedLegalAt: now,
      };
    }

    // Auto-link accredited partner if approved in partners
    try {
      const allPartners = await ydb.scanAll<any>('partners');
      const cleanEmail = (userToSave.email || '').trim().toLowerCase();
      const approvedPartner = allPartners.find(
        (p: any) =>
          p.email &&
          p.email.trim().toLowerCase() === cleanEmail &&
          (p.status === 'approved' || p.isApproved)
      );
      if (approvedPartner) {
        if (!userToSave.roles.includes('partner')) {
          userToSave.roles.push('partner');
        }
        userToSave.isPartnerApproved = true;
        userToSave.partnerId = approvedPartner.id;
        userToSave.partnerRefCode = approvedPartner.referralCode || userToSave.partnerRefCode;
        userToSave.referralCode = approvedPartner.referralCode || userToSave.referralCode;
        if (!approvedPartner.userId) {
          approvedPartner.userId = userToSave.id;
          await ydb.putItem('partners', approvedPartner);
        }
      }
    } catch (partnerErr) {
      console.warn('[auth] Non-fatal partner auto-link error:', partnerErr);
    }

    // Generate 24h email verification token (stored strictly as SHA-256 hash)
    const rawVerifyToken = crypto.randomBytes(32).toString('hex');
    const verifyTokenHash = crypto.createHash('sha256').update(rawVerifyToken).digest('hex');
    const verifyExpiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    (userToSave as any).emailVerificationTokenHash = verifyTokenHash;
    (userToSave as any).emailVerificationExpiresAt = verifyExpiresAt;
    if (userToSave.emailVerified !== true) {
      userToSave.emailVerified = false;
    }

    await ydb.putItem('users', userToSave);

    // Send Welcome + Verification email inside a bounded 6s window before Cloud Function freeze
    let verificationEmailSent = false;
    let verificationEmailChannel: string | undefined;
    if (userToSave.email && !userToSave.emailVerified) {
      const appBaseUrl = (cfg.PUBLIC_BASE_URL || cfg.FRONTEND_URL || 'https://domexit.ru').replace(/\/+$/, '');
      const verifyUrl = `${appBaseUrl}/verify-email?token=${encodeURIComponent(rawVerifyToken)}`;
      const welcomeTpl = renderWelcomeVerificationEmail({
        name: userToSave.name,
        verifyUrl,
        expiresHours: 24,
      });
      try {
        const sendRes = await Promise.race([
          sendEmail({
            to: userToSave.email,
            subject: welcomeTpl.subject,
            html: welcomeTpl.html,
            text: welcomeTpl.text,
          }),
          new Promise<{ success: boolean; channel: 'postbox' | 'smtp' | 'console'; error?: string }>((resolve) =>
            setTimeout(() => resolve({ success: false, channel: 'postbox', error: 'SMTP_TIMEOUT_6S' }), 6000)
          ),
        ]);
        verificationEmailSent = Boolean(sendRes.success);
        verificationEmailChannel = sendRes.channel;
        if (!sendRes.success) {
          logger.warn('[auth/register] Welcome verification email did not succeed', {
            meta: { to: maskEmail(userToSave.email), channel: sendRes.channel, error: sendRes.error },
          });
        }
      } catch (mailErr: any) {
        logger.error('[auth/register] Welcome verification email error', {
          meta: { to: maskEmail(userToSave.email), error: mailErr?.message || String(mailErr) },
        });
      }
    }

    await writeServerAuditLog({
      actionType: 'auth_register',
      title: `Регистрация нового пользователя: ${name || email}`,
      description: `Создана учётная запись (${userToSave.role}, ${maskEmail(email)}).`,
      authUser: userToSave,
      entityType: 'user',
      entityId: userToSave.id,
      payload: { emailMasked: maskEmail(userToSave.email), role: userToSave.role, verificationEmailSent },
    });

    const tokenVersion = userToSave.tokenVersion ?? 1;
    const sessionToken = createJwt(
      {
        userId: userToSave.id,
        email: userToSave.email,
        role: userToSave.role,
        activeRole: userToSave.activeRole,
        roles: userToSave.roles,
        tv: tokenVersion,
      },
      cfg.JWT_SIGNING_SECRET
    );

    const cleanUser = sanitizeUserForClient({
      ...userToSave,
      hasPassword: true,
      authProviders: userToSave.authProviders || ['password'],
      tokenVersion,
    });

    return json(
      event,
      201,
      {
        success: true,
        user: cleanUser,
        verificationEmailSent,
        verificationEmailChannel,
      },
      { cookies: [createSessionCookie(sessionToken)] }
    );
  }

  // POST /api/auth/login
  if (subPath === '/login' && method === 'POST') {
    const rateCheck = checkRateLimit(event, {
      scope: 'auth_login',
      limit: 10,
      windowSec: 900,
      customMessageRu: 'Слишком много попыток входа. Пожалуйста, подождите 15 минут.',
    });
    if (!rateCheck.allowed) return rateCheck.response!;

    const clientIp = getClientIp(event);
    const body = parseBody<{ email?: unknown; password?: unknown }>(event);
    if (typeof body?.email !== 'string' || typeof body?.password !== 'string') {
      return json(event, 400, { error: 'Укажите email и пароль в строковом формате' }, { extraHeaders: rateCheck.headers });
    }
    const email = body.email.trim().toLowerCase();
    const password = body.password;

    if (!email || !password) {
      return json(event, 400, { error: 'Укажите email и пароль' }, { extraHeaders: rateCheck.headers });
    }

    const rateKey = `${clientIp}:${email}`;
    const accountCheck = checkRateLimit(event, {
      scope: `auth_account_${email}`,
      limit: 5,
      windowSec: 300,
      customMessageRu: 'Слишком много неудачных попыток входа. Пожалуйста, подождите 5 минут.',
    });
    if (!accountCheck.allowed) {
      await recordSecurityIncident({
        type: 'auth_bruteforce_or_probe',
        severity: 'high',
        clientIp,
        endpoint: '/api/auth/login',
        summary: `Блокировка перебора паролей для аккаунта: ${email}`,
        details: { email, clientIp },
      });
      return accountCheck.response!;
    }

    const matchingUsers = await ydb.findByField<UserProfile>('users', 'email', email);
    // If user account was created via OAuth (Yandex) without a local password
    if (matchingUsers.length > 0 && !matchingUsers.some((u) => Boolean(u.passwordHash))) {
      return json(event, 400, {
        error: 'Для этого аккаунта вход настроен через Яндекс ID. Войдите через Яндекс ID и задайте пароль в профиле, либо воспользуйтесь восстановлением пароля.',
        code: 'oauth_only_account',
      });
    }

    // Prioritize record containing passwordHash if multiple duplicates exist
    const user = matchingUsers.find((u) => Boolean(u.passwordHash)) || matchingUsers[0];

    if (!user || !user.passwordHash) {
      recordFailedLogin(rateKey);
      return json(event, 401, { error: 'Неверный адрес эл. почты или пароль' }, { extraHeaders: rateCheck.headers });
    }

    const isValid = await verifyPassword(password, user.passwordHash);
    if (!isValid) {
      recordFailedLogin(rateKey);
      return json(event, 401, { error: 'Неверный адрес эл. почты или пароль' }, { extraHeaders: rateCheck.headers });
    }

    resetFailedLogin(rateKey);

    await writeServerAuditLog({
      actionType: 'auth_login',
      title: `Вход в систему: ${user.name || maskEmail(user.email)}`,
      description: `Авторизация по паролю (${user.role}).`,
      authUser: user,
      entityType: 'user',
      entityId: user.id,
      payload: { emailMasked: maskEmail(user.email), role: user.role },
    });

    const tokenVersion = user.tokenVersion ?? 1;
    const sessionToken = createJwt(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        activeRole: user.activeRole || user.role,
        roles: user.roles || [user.role],
        tv: tokenVersion,
      },
      cfg.JWT_SIGNING_SECRET
    );

    const cleanUser = sanitizeUserForClient({
      ...user,
      hasPassword: true,
      authProviders: user.authProviders || ['password'],
      tokenVersion,
      agreedPolicyVersion: CANONICAL_POLICY_VERSION,
      acceptedLegalVersion: CANONICAL_POLICY_VERSION,
    });

    return json(
      event,
      200,
      { success: true, user: cleanUser },
      { cookies: [createSessionCookie(sessionToken)] }
    );
  }

  // POST /api/auth/set-password
  if (subPath === '/set-password' && method === 'POST') {
    const rateCheck = checkRateLimit(event, {
      scope: 'auth_set_password',
      limit: 5,
      windowSec: 900,
      customMessageRu: 'Превышен лимит запросов на установку пароля. Попробуйте через 15 минут.',
    });
    if (!rateCheck.allowed) return rateCheck.response!;

    const user = await getAuthenticatedUser(event);
    if (!user) {
      return json(event, 401, { error: 'Не авторизован' });
    }

    const body = parseBody<{
      newPassword?: unknown;
      confirmPassword?: unknown;
    }>(event);

    if (
      typeof body?.newPassword !== 'string' ||
      (body?.confirmPassword !== undefined && typeof body.confirmPassword !== 'string')
    ) {
      return json(event, 400, { error: 'Некорректный формат пароля' });
    }

    const newPassword = body.newPassword.trim();
    const confirmPassword =
      typeof body.confirmPassword === 'string' ? body.confirmPassword.trim() : newPassword;

    if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
      return json(event, 400, { error: 'Новый пароль должен содержать от 8 до 128 символов' });
    }
    if (!/[A-Za-zА-Яа-яЁё]/.test(newPassword) || !/\d/.test(newPassword)) {
      return json(event, 400, { error: 'Пароль должен содержать как буквы, так и цифры' });
    }
    if (newPassword !== confirmPassword) {
      return json(event, 400, { error: 'Новый пароль и подтверждение пароля не совпадают' });
    }

    const dbUser = await ydb.getItem<UserProfile>('users', user.id);
    if (!dbUser) {
      return json(event, 404, { error: 'Пользователь не найден' });
    }
    if (dbUser.passwordHash && dbUser.passwordHash.length > 0) {
      return json(event, 400, {
        error: 'Пароль уже установлен. Для его смены укажите текущий пароль через change-password.',
        code: 'CURRENT_PASSWORD_REQUIRED',
      });
    }

    const passwordHash = await hashPassword(newPassword);
    dbUser.passwordHash = passwordHash;
    const currentProviders = new Set(dbUser.authProviders || []);
    currentProviders.add('password');
    if (dbUser.yandexId || dbUser.authProvider === 'yandex') {
      currentProviders.add('yandex');
    }
    dbUser.authProviders = Array.from(currentProviders) as Array<'password' | 'yandex' | 'phone'>;
    const nextTokenVersion = (dbUser.tokenVersion ?? 1) + 1;
    dbUser.tokenVersion = nextTokenVersion;
    dbUser.updatedAt = new Date().toISOString();

    await ydb.putItem('users', dbUser);
    invalidateAuthUserCache(dbUser.id);

    await writeServerAuditLog({
      actionType: 'password_changed',
      title: `Установка пароля учётной записи: ${dbUser.name || maskEmail(dbUser.email)}`,
      description: 'Пользователь впервые установил пароль входа (токен-версия увеличена).',
      authUser: dbUser,
      entityType: 'user',
      entityId: dbUser.id,
    });

    if (dbUser.email) {
      const alertEmail = renderPasswordChangedSecurityEmail({
        name: dbUser.name,
        email: dbUser.email,
        method: 'set',
        ip: getClientIp(event),
      });
      void sendEmail({
        to: dbUser.email,
        subject: alertEmail.subject,
        html: alertEmail.html,
        text: alertEmail.text,
      }).catch(() => {});
    }

    const sessionToken = createJwt(
      {
        userId: dbUser.id,
        email: dbUser.email,
        role: dbUser.role,
        activeRole: dbUser.activeRole || dbUser.role,
        roles: dbUser.roles || [dbUser.role],
        tv: nextTokenVersion,
      },
      cfg.JWT_SIGNING_SECRET
    );

    const cleanUser = sanitizeUserForClient({
      ...dbUser,
      hasPassword: true,
      authProviders: dbUser.authProviders,
      tokenVersion: nextTokenVersion,
      agreedPolicyVersion: CANONICAL_POLICY_VERSION,
      acceptedLegalVersion: CANONICAL_POLICY_VERSION,
    });

    return json(
      event,
      200,
      { success: true, user: cleanUser, message: 'Пароль успешно установлен' },
      { cookies: [createSessionCookie(sessionToken)] }
    );
  }

  // POST /api/auth/change-password
  if (subPath === '/change-password' && method === 'POST') {
    const rateCheck = checkRateLimit(event, {
      scope: 'auth_change_password',
      limit: 5,
      windowSec: 900,
      customMessageRu: 'Превышен лимит запросов на смену пароля. Попробуйте через 15 минут.',
    });
    if (!rateCheck.allowed) return rateCheck.response!;

    const user = await getAuthenticatedUser(event);
    if (!user) {
      return json(event, 401, { error: 'Не авторизован' });
    }

    const body = parseBody<{
      currentPassword?: unknown;
      newPassword?: unknown;
      confirmPassword?: unknown;
    }>(event);

    if (
      (body?.currentPassword !== undefined && typeof body.currentPassword !== 'string') ||
      typeof body?.newPassword !== 'string' ||
      (body?.confirmPassword !== undefined && typeof body.confirmPassword !== 'string')
    ) {
      return json(event, 400, { error: 'Некорректный формат пароля' });
    }

    const currentPassword = body.currentPassword;
    const newPassword = body.newPassword.trim();
    const confirmPassword =
      typeof body.confirmPassword === 'string' ? body.confirmPassword.trim() : newPassword;

    const dbUser = await ydb.getItem<UserProfile>('users', user.id);
    if (!dbUser) {
      return json(event, 404, { error: 'Пользователь не найден' });
    }

    // If user already has a password, verify current password
    if (dbUser.passwordHash) {
      if (!currentPassword) {
        return json(event, 400, { error: 'Введите текущий пароль' });
      }
      const isValid = await verifyPassword(currentPassword, dbUser.passwordHash);
      if (!isValid) {
        return json(event, 400, { error: 'Неверный текущий пароль' });
      }
    }

    if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
      return json(event, 400, { error: 'Новый пароль должен содержать от 8 до 128 символов' });
    }
    if (!/[A-Za-zА-Яа-яЁё]/.test(newPassword) || !/\d/.test(newPassword)) {
      return json(event, 400, { error: 'Пароль должен содержать как буквы, так и цифры' });
    }
    if (newPassword !== confirmPassword) {
      return json(event, 400, { error: 'Новый пароль и подтверждение пароля не совпадают' });
    }
    if (
      (currentPassword && (newPassword === currentPassword || newPassword === currentPassword.trim())) ||
      (dbUser.passwordHash && (await verifyPassword(newPassword, dbUser.passwordHash)))
    ) {
      return json(event, 400, {
        code: 'PASSWORD_SAME_AS_CURRENT',
        error: 'Новый пароль не должен совпадать с текущим паролем',
      });
    }

    const passwordHash = await hashPassword(newPassword);
    dbUser.passwordHash = passwordHash;
    const currentProviders = new Set(dbUser.authProviders || []);
    currentProviders.add('password');
    if (dbUser.yandexId || dbUser.authProvider === 'yandex') {
      currentProviders.add('yandex');
    }
    dbUser.authProviders = Array.from(currentProviders) as Array<'password' | 'yandex' | 'phone'>;
    const nextTokenVersion = (dbUser.tokenVersion ?? 1) + 1;
    dbUser.tokenVersion = nextTokenVersion;
    dbUser.updatedAt = new Date().toISOString();

    await ydb.putItem('users', dbUser);
    invalidateAuthUserCache(dbUser.id);

    await writeServerAuditLog({
      actionType: 'password_changed',
      title: `Смена пароля учётной записи: ${dbUser.name || maskEmail(dbUser.email)}`,
      description: 'Пользователь изменил пароль входа (токен-версия увеличена).',
      authUser: dbUser,
      entityType: 'user',
      entityId: dbUser.id,
    });

    if (dbUser.email) {
      const alertEmail = renderPasswordChangedSecurityEmail({
        name: dbUser.name,
        email: dbUser.email,
        method: 'change',
        ip: getClientIp(event),
      });
      void sendEmail({
        to: dbUser.email,
        subject: alertEmail.subject,
        html: alertEmail.html,
        text: alertEmail.text,
      }).catch(() => {});
    }

    const sessionToken = createJwt(
      {
        userId: dbUser.id,
        email: dbUser.email,
        role: dbUser.role,
        activeRole: dbUser.activeRole || dbUser.role,
        roles: dbUser.roles || [dbUser.role],
        tv: nextTokenVersion,
      },
      cfg.JWT_SIGNING_SECRET
    );

    const cleanUser = sanitizeUserForClient({
      ...dbUser,
      hasPassword: true,
      authProviders: dbUser.authProviders,
      tokenVersion: nextTokenVersion,
      agreedPolicyVersion: CANONICAL_POLICY_VERSION,
      acceptedLegalVersion: CANONICAL_POLICY_VERSION,
    });

    return json(
      event,
      200,
      { success: true, user: cleanUser, message: 'Пароль успешно обновлен' },
      { cookies: [createSessionCookie(sessionToken)] }
    );
  }

  // POST /api/auth/dismiss-password-setup
  if (subPath === '/dismiss-password-setup' && method === 'POST') {
    const user = await getAuthenticatedUser(event);
    if (!user) {
      return json(event, 401, { error: 'Не авторизован' });
    }
    const dbUser = await ydb.getItem<UserProfile>('users', user.id);
    if (dbUser) {
      dbUser.passwordSetupDismissedAt = new Date().toISOString();
      await ydb.putItem('users', dbUser);
      invalidateAuthUserCache(dbUser.id);
    }
    return json(event, 200, { success: true });
  }

  // POST /api/auth/logout
  if (subPath === '/logout' && method === 'POST') {
    const cookies = parseCookies(event);
    let token = cookies['domexit_session'];
    if (!token) {
      const hdrs = event.headers || {};
      const authHdr = hdrs['authorization'] || hdrs['Authorization'] || '';
      if (authHdr.toLowerCase().startsWith('bearer ')) {
        token = authHdr.slice(7).trim();
      }
    }
    if (token) {
      const payload = verifyJwt<{ userId?: string }>(token, cfg.JWT_SIGNING_SECRET);
      if (payload?.userId) {
        try {
          const dbUser = await ydb.getItem<UserProfile>('users', payload.userId);
          if (dbUser) {
            dbUser.tokenVersion = (dbUser.tokenVersion ?? 1) + 1;
            dbUser.updatedAt = new Date().toISOString();
            await ydb.putItem('users', dbUser);
          }
        } catch (err: any) {
          logger.warn('[auth:logout] Non-fatal tokenVersion bump error:', { meta: { error: err?.message } });
        }
        invalidateAuthUserCache(payload.userId);
      }
    }
    return json(event, 200, { success: true }, { cookies: [clearSessionCookie()] });
  }

  // POST /api/auth/forgot-password
  if (subPath === '/forgot-password' && method === 'POST') {
    const clientIp = getClientIp(event);
    const body = parseBody<{ email?: unknown }>(event);
    if (typeof body?.email !== 'string') {
      return json(event, 400, { error: 'Укажите корректный адрес электронной почты' });
    }
    const email = body.email.trim().toLowerCase();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json(event, 400, { error: 'Укажите корректный адрес электронной почты' });
    }

    // Strict 60-second cooldown per email (BUG-617)
    const emailCooldown = await consumeQuota({
      scope: 'auth_forgot_cooldown',
      actorKey: email,
      limit: 1,
      windowSec: 60,
      event,
    });
    if (!emailCooldown.allowed) {
      return json(
        event,
        429,
        {
          error: `Повторный запрос кода для этого адреса возможен через ${emailCooldown.retryAfterSec} сек.`,
          code: 'FORGOT_PASSWORD_COOLDOWN',
          retryAfter: emailCooldown.retryAfterSec,
        },
        { extraHeaders: { 'Retry-After': String(emailCooldown.retryAfterSec) } }
      );
    }

    // Rate Limiting: max 5 requests per 15 minutes per IP
    const ipQuota = await consumeQuota({
      scope: 'auth_forgot_ip',
      actorKey: clientIp || 'unknown_ip',
      limit: 5,
      windowSec: 900,
      event,
    });
    if (!ipQuota.allowed) {
      return json(
        event,
        429,
        {
          error: 'Слишком много запросов на восстановление пароля. Пожалуйста, подождите 15 минут.',
          retryAfter: ipQuota.retryAfterSec,
        },
        { extraHeaders: { 'Retry-After': String(ipQuota.retryAfterSec) } }
      );
    }

    // Rate Limiting: max 3 requests per 15 minutes per email
    const emailQuota = await consumeQuota({
      scope: 'auth_forgot_email',
      actorKey: email,
      limit: 3,
      windowSec: 900,
      event,
    });
    if (!emailQuota.allowed) {
      return json(
        event,
        429,
        {
          error: 'Слишком много запросов для этого адреса. Пожалуйста, подождите 15 минут.',
          retryAfter: emailQuota.retryAfterSec,
        },
        { extraHeaders: { 'Retry-After': String(emailQuota.retryAfterSec) } }
      );
    }

    // Generic anti-enumeration response message
    const genericSuccessMessage =
      'Если аккаунт существует, код восстановления отправлен на указанный email.';

    try {
      const users = await ydb.findByField<UserProfile>('users', 'email', email);
      const user = users.find((u) => Boolean(u.passwordHash)) || users[0];

      if (user) {
        // Generate random 6-digit code
        const rawCode = crypto.randomInt(100000, 1000000).toString();
        const otpSalt = crypto.randomBytes(16).toString('hex');
        const otpHash = crypto
          .createHash('sha256')
          .update(`${rawCode}:${otpSalt}`)
          .digest('hex');

        const now = Date.now();
        const expiresAt = new Date(now + 15 * 60 * 1000).toISOString(); // 15 minutes
        const otpRecordKey = `pwreset:${email}`;

        await ydb.putItem('pep_otps', {
          id: otpRecordKey,
          userId: user.id,
          email,
          type: 'password_reset',
          otpSalt,
          otpHash,
          attempts: 0,
          maxAttempts: 5,
          createdAt: new Date(now).toISOString(),
          expiresAt,
          used: false,
        });

        // Send email with emerald template
        const emailContent = renderPasswordResetEmail({
          code: rawCode,
          expiresInMinutes: 15,
        });

        await sendEmail({
          to: email,
          subject: emailContent.subject,
          html: emailContent.html,
          text: emailContent.text,
        });
      }
    } catch (err: any) {
      console.warn('[auth:forgot-password] Error processing reset request:', err.message);
    }

    return json(event, 200, {
      ok: true,
      message: genericSuccessMessage,
    });
  }

  // POST /api/auth/reset-password
  if (subPath === '/reset-password' && method === 'POST') {
    const clientIp = getClientIp(event);
    const body = parseBody<{
      email?: unknown;
      code?: unknown;
      newPassword?: unknown;
    }>(event);

    if (
      typeof body?.email !== 'string' ||
      (typeof body?.code !== 'string' && typeof body?.code !== 'number') ||
      typeof body?.newPassword !== 'string'
    ) {
      return json(event, 400, { error: 'Некорректный тип данных для сброса пароля' });
    }

    const email = body.email.trim().toLowerCase();
    const code = String(body.code).trim();
    const newPassword = body.newPassword.trim();

    if (!email || !code || !newPassword) {
      return json(event, 400, { error: 'Укажите email, код подтверждения и новый пароль' });
    }

    if (newPassword.length < 8 || newPassword.length > 128) {
      return json(event, 400, { error: 'Новый пароль должен содержать от 8 до 128 символов' });
    }
    if (!/[A-Za-zА-Яа-яЁё]/.test(newPassword) || !/\d/.test(newPassword)) {
      return json(event, 400, { error: 'Пароль должен содержать как буквы, так и цифры' });
    }

    if (!/^\d{6}$/.test(code)) {
      return json(event, 400, { error: 'Код подтверждения должен состоять из 6 цифр' });
    }

    const otpRecordKey = `pwreset:${email}`;
    const otpRecord = await ydb.getItem<any>('pep_otps', otpRecordKey);

    if (!otpRecord || otpRecord.used) {
      return json(event, 400, {
        error: 'Код восстановления не запрашивался или уже был использован. Запросите новый код.',
      });
    }

    if (new Date(otpRecord.expiresAt).getTime() < Date.now()) {
      return json(event, 400, {
        error: 'Срок действия кода восстановления истек (15 минут). Запросите новый код.',
      });
    }

    if (otpRecord.attempts >= 5) {
      return json(event, 423, {
        error: 'Превышено максимальное количество попыток (5). Код заблокирован. Запросите новый.',
        locked: true,
      });
    }

    // Timing-safe comparison
    const candidateHash = crypto
      .createHash('sha256')
      .update(`${code}:${otpRecord.otpSalt}`)
      .digest('hex');

    const isMatch = crypto.timingSafeEqual(
      Buffer.from(candidateHash),
      Buffer.from(otpRecord.otpHash)
    );

    if (!isMatch) {
      const newAttempts = (otpRecord.attempts || 0) + 1;
      const isLocked = newAttempts >= 5;

      await ydb.putItem('pep_otps', {
        ...otpRecord,
        attempts: newAttempts,
        used: isLocked ? true : otpRecord.used,
      });

      if (isLocked) {
        await recordSecurityIncident({
          type: 'auth_bruteforce_or_probe',
          severity: 'high',
          clientIp,
          endpoint: '/api/auth/reset-password',
          summary: `Блокировка подбора кода сброса пароля для: ${maskEmail(email)}`,
        });
        return json(event, 423, {
          error: 'Превышено максимальное число неверных попыток (5). Код аннулирован.',
          locked: true,
        });
      }

      return json(event, 400, {
        error: `Неверный код подтверждения. Осталось попыток: ${5 - newAttempts}`,
        remainingAttempts: 5 - newAttempts,
      });
    }

    // Code is valid! Mark used
    await ydb.putItem('pep_otps', {
      ...otpRecord,
      used: true,
      usedAt: new Date().toISOString(),
    });

    // Update user password
    const users = await ydb.findByField<UserProfile>('users', 'email', email);
    const user = users.find((u) => Boolean(u.passwordHash)) || users[0];

    if (!user) {
      return json(event, 404, { error: 'Пользователь не найден' });
    }

    const newPasswordHash = await hashPassword(newPassword);
    user.passwordHash = newPasswordHash;
    user.tokenVersion = (user.tokenVersion ?? 1) + 1;
    (user as any).updatedAt = new Date().toISOString();
    await ydb.putItem('users', user);
    invalidateAuthUserCache(user.id);

    // Audit log
    await writeServerAuditLog({
      actionType: 'password_changed',
      title: `Сброс пароля по одноразовому коду: ${user.name || maskEmail(email)}`,
      description: `Пароль обновлён через восстановление (${maskEmail(email)}).`,
      authUser: user,
      entityType: 'user',
      entityId: user.id,
      payload: { targetEmailMasked: maskEmail(email) },
    });

    if (user.email) {
      const alertEmail = renderPasswordChangedSecurityEmail({
        name: user.name,
        email: user.email,
        method: 'reset',
        ip: clientIp,
      });
      void sendEmail({
        to: user.email,
        subject: alertEmail.subject,
        html: alertEmail.html,
        text: alertEmail.text,
      }).catch(() => {});
    }

    return json(event, 200, {
      ok: true,
      message: 'Пароль успешно обновлен. Теперь вы можете войти в систему с новым паролем.',
    });
  }

  // GET /api/auth/me
  if (subPath === '/me' && method === 'GET') {
    const authResult = await resolveAuthenticatedUser(event);
    if (authResult.status === 'transient_error') {
      return json(event, 503, {
        error: 'Временная ошибка проверки сессии, повторите запрос',
        code: 'SESSION_CHECK_TRANSIENT_ERROR',
      });
    }
    if (authResult.status === 'unauthenticated') {
      const hasSessionCookie = Boolean(parseCookies(event)['domexit_session']);
      return json(
        event,
        401,
        { error: 'Не авторизован' },
        hasSessionCookie ? { cookies: [clearSessionCookie()] } : undefined
      );
    }
    const user = authResult.user;

    // Auto-sync Telegram binding into user profile if missing in users table
    if (!user.telegram || !user.telegramUsername) {
      try {
        const binding = await ydb.getItem<any>('telegram_bindings', `user:${user.id}`);
        if (binding?.telegramUsername) {
          const rawUname = binding.telegramUsername.replace(/^@+/, '');
          user.telegram = user.telegram || `@${rawUname}`;
          user.telegramUsername = user.telegramUsername || rawUname;
          user.telegramChatId = user.telegramChatId || String(binding.chatId || '');
          user.telegramBotUsername = user.telegramBotUsername || rawUname;
          user.updatedAt = new Date().toISOString();
          void ydb.putItem('users', user);
        }
      } catch (err: any) {
        logger.warn('Failed to auto-sync telegram binding in /api/auth/me', { meta: { error: err.message, userId: user.id } });
      }
    }

    // Auto-sync unified Buy-Box tier & reliabilityScore into user response
    try {
      const { getUnifiedBuyBox } = await import('../lib/buyBoxSync.js');
      const bb = await getUnifiedBuyBox(ydb, user.id);
      if (bb) {
        (user as any).buyerTier = bb.tier;
        (user as any).reliabilityScore = bb.reliabilityScore ?? 100;
      } else {
        (user as any).buyerTier = (user as any).buyerTier || 'silver';
        (user as any).reliabilityScore = (user as any).reliabilityScore ?? 100;
      }
    } catch {
      // Non-fatal
    }

    const isPlaceholderClientCode =
      !user.clientCode ||
      user.clientCode === 'DEX-000000' ||
      user.clientCode === 'DEX-784105';
    if (isPlaceholderClientCode) {
      try {
        user.clientCode = await generateUniqueClientCode(ydb);
        user.updatedAt = new Date().toISOString();
        await ydb.putItem('users', user);
        invalidateAuthUserCache(user.id);
      } catch (ccErr: any) {
        logger.warn('Failed to backfill clientCode in /api/auth/me', { meta: { error: ccErr.message, userId: user.id } });
      }
    }

    const cleanMe = sanitizeUserForClient({
      ...user,
      acceptedLegalVersion: CANONICAL_POLICY_VERSION,
      agreedPolicyVersion: CANONICAL_POLICY_VERSION,
      acceptedLegalAt: user.acceptedLegalAt,
      ...((user as any).employeeAliases ? { employeeAliases: (user as any).employeeAliases } : {}),
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const shouldRefreshSession =
      !authResult.payload.iat || nowSec - authResult.payload.iat >= SESSION_REFRESH_THRESHOLD_SECONDS;
    const refreshCookies = shouldRefreshSession
      ? [
          createSessionCookie(
            createJwt(
              {
                userId: user.id,
                role: user.role,
                email: user.email,
                tv: user.tokenVersion ?? 1,
              },
              cfg.JWT_SIGNING_SECRET,
              DEFAULT_SESSION_TTL_SECONDS
            ),
            DEFAULT_SESSION_TTL_SECONDS
          ),
        ]
      : undefined;

    return json(
      event,
      200,
      { user: cleanMe },
      refreshCookies ? { cookies: refreshCookies } : undefined
    );
  }

  // POST /api/auth/refresh — silent sliding session renewal
  if (subPath === '/refresh' && method === 'POST') {
    const authResult = await resolveAuthenticatedUser(event);
    if (authResult.status === 'transient_error') {
      return json(event, 503, {
        error: 'Временная ошибка обновления сессии, повторите запрос',
        code: 'SESSION_REFRESH_TRANSIENT_ERROR',
      });
    }
    if (authResult.status === 'unauthenticated') {
      return json(event, 401, { error: 'Не авторизован' });
    }
    const user = authResult.user;
    const refreshedToken = createJwt(
      {
        userId: user.id,
        role: user.role,
        email: user.email,
        tv: user.tokenVersion ?? 1,
      },
      cfg.JWT_SIGNING_SECRET,
      DEFAULT_SESSION_TTL_SECONDS
    );
    return json(
      event,
      200,
      {
        ok: true,
        expiresInSeconds: DEFAULT_SESSION_TTL_SECONDS,
        user: sanitizeUserForClient(user),
      },
      { cookies: [createSessionCookie(refreshedToken, DEFAULT_SESSION_TTL_SECONDS)] }
    );
  }

  // PATCH /api/auth/profile
  if (subPath === '/profile' && method === 'PATCH') {
    const user = await getAuthenticatedUser(event);
    if (!user) {
      return json(event, 401, { error: 'Не авторизован' });
    }

    const body = parseBody<Record<string, any>>(event);
    if (!body) {
      return json(event, 400, { error: 'Отсутствуют данные для обновления' });
    }

    // Strict boundary: Only allow safe fields for profile update
    const allowedKeys = ['name', 'phone', 'phoneNormalized', 'inn', 'favorites', 'photoURL', 'telegram', 'telegramUsername'];
    const updates: Record<string, any> = {};

    if (body.photoURL !== undefined && typeof body.photoURL !== 'string') {
      return json(event, 400, { error: 'Поле photoURL должно быть строкой' });
    }
    if (typeof body.photoURL === 'string' && body.photoURL.trim().startsWith('data:')) {
      return json(event, 400, {
        error: 'Хранение Base64 в профиле запрещено. Загружайте фото аватара в облако S3.',
        code: 'BASE64_NOT_ALLOWED',
      });
    }

    if (body.name !== undefined) {
      if (typeof body.name !== 'string') {
        return json(event, 400, { error: 'Имя должно быть строкой', code: 'INVALID_TYPE' });
      }
      const rawName = body.name.trim();
      const cleanName = rawName.replace(/<[^>]*>/g, '').trim();
      if (/[<>]/.test(rawName) || cleanName.length < 2 || cleanName.length > 120) {
        return json(event, 400, {
          error: 'Имя должно содержать от 2 до 120 символов без HTML-тегов',
          code: 'INVALID_NAME',
        });
      }
      updates.name = cleanName;
    }

    if (body.favorites !== undefined) {
      if (!Array.isArray(body.favorites) || body.favorites.length > 100) {
        return json(event, 400, {
          error: 'Избранное (favorites) должно быть массивом (не более 100 лотов)',
          code: 'INVALID_FAVORITES',
        });
      }
      const cleanFavs: string[] = [];
      const seenFavs = new Set<string>();
      for (const fav of body.favorites) {
        if (typeof fav !== 'string') {
          return json(event, 400, { error: 'Коды избранных лотов должны быть строками', code: 'INVALID_FAVORITES' });
        }
        const trimmedFav = fav.trim();
        if (!trimmedFav || trimmedFav.length > 64 || /[<>]/.test(trimmedFav)) {
          return json(event, 400, { error: 'Некорректный код лота в избранном', code: 'INVALID_FAVORITES' });
        }
        if (!seenFavs.has(trimmedFav)) {
          seenFavs.add(trimmedFav);
          cleanFavs.push(trimmedFav);
        }
      }
      updates.favorites = cleanFavs;
    }

    for (const key of allowedKeys) {
      if (key === 'name' || key === 'favorites') continue;
      if (body[key] !== undefined) {
        if (typeof body[key] !== 'string') {
          return json(event, 400, { error: `Поле ${key} должно быть строкой`, code: 'INVALID_TYPE' });
        }
        updates[key] = body[key].trim();
      }
    }

    // Auto-normalize Russian phone if provided; reject invalid phones with 400 (do not silently wipe)
    if (body.phone !== undefined) {
      const rawPhone = String(body.phone).trim();
      if (rawPhone.length > 0) {
        const digits = rawPhone.replace(/\D/g, '');
        if (
          /[A-Za-zА-Яа-яЁё]/.test(rawPhone) ||
          digits.length === 0 ||
          (digits.length !== 10 && !(digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))))
        ) {
          return json(event, 400, { error: 'Некорректный российский номер телефона', code: 'INVALID_PHONE' });
        }
        const normPhone = normalizeRussianPhone(rawPhone);
        const normE164 = normalizeE164Phone(rawPhone);
        if (!normPhone || !normE164) {
          return json(event, 400, { error: 'Некорректный российский номер телефона', code: 'INVALID_PHONE' });
        }
        updates.phone = normPhone;
        updates.phoneNormalized = normE164;
      } else {
        updates.phone = '';
        updates.phoneNormalized = '';
      }
    } else if (body.phoneNormalized !== undefined) {
      const rawPhoneNorm = String(body.phoneNormalized).trim();
      if (rawPhoneNorm.length > 0) {
        const digits = rawPhoneNorm.replace(/\D/g, '');
        if (
          /[A-Za-zА-Яа-яЁё]/.test(rawPhoneNorm) ||
          digits.length === 0 ||
          (digits.length !== 10 && !(digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))))
        ) {
          return json(event, 400, { error: 'Некорректный российский номер телефона', code: 'INVALID_PHONE' });
        }
        const normE164 = normalizeE164Phone(rawPhoneNorm);
        if (!normE164) {
          return json(event, 400, { error: 'Некорректный российский номер телефона', code: 'INVALID_PHONE' });
        }
        updates.phoneNormalized = normE164;
      } else {
        updates.phoneNormalized = '';
      }
    }

    // Strict regex validation & harmonization for Telegram account (@username and username)
    if (body.telegram !== undefined || body.telegramUsername !== undefined) {
      const candidateTg = body.telegram !== undefined ? body.telegram : body.telegramUsername;
      if (body.telegram !== undefined) {
        const tgRes = validateTelegramHandle(body.telegram);
        if (!tgRes.valid) {
          return json(event, 400, { code: 'INVALID_TELEGRAM', error: tgRes.error });
        }
      }
      if (body.telegramUsername !== undefined) {
        const tgUserRes = validateTelegramHandle(body.telegramUsername);
        if (!tgUserRes.valid) {
          return json(event, 400, { code: 'INVALID_TELEGRAM', error: tgUserRes.error });
        }
      }
      const tgFinal = validateTelegramHandle(candidateTg);
      if (tgFinal.username) {
        updates.telegram = tgFinal.normalizedHandle;
        updates.telegramUsername = tgFinal.username;
      } else {
        updates.telegram = '';
        updates.telegramUsername = '';
      }
    }

    // Fetch full existing record to strictly preserve passwordHash
    const existing = await ydb.getItem<UserProfile>('users', user.id);
    if (!existing) {
      return json(event, 404, { error: 'Пользователь не найден' });
    }

    const updatedUser: UserProfile = {
      ...existing,
      ...updates,
      // CRITICAL: Strictly preserve passwordHash and immutable roles
      passwordHash: existing.passwordHash,
      role: existing.role,
      roles: existing.roles,
      activeRole: existing.activeRole,
      isPartnerApproved: existing.isPartnerApproved,
      isInvestorApproved: existing.isInvestorApproved,
      registeredAt: existing.registeredAt,
      authProvider: existing.authProvider,
      agreedPolicyVersion: CANONICAL_POLICY_VERSION,
      acceptedLegalVersion: CANONICAL_POLICY_VERSION,
    };

    await ydb.putItem('users', updatedUser);
    invalidateAuthUserCache(updatedUser.id);
    memoryCache.invalidate('curators');
    appCache.invalidatePrefix('curators');

    if (updates.telegramUsername !== undefined) {
      try {
        const bindingId = `user:${updatedUser.id}`;
        const existingBinding = await ydb.getItem<any>('telegram_bindings', bindingId).catch(() => null);
        if (existingBinding) {
          await ydb.putItem('telegram_bindings', {
            ...existingBinding,
            telegramUsername: String(updates.telegramUsername || '').replace(/^@+/, ''),
            updatedAt: new Date().toISOString(),
          });
        }
      } catch {
        // Non-fatal
      }
    }

    // Synchronize employee card if owner/employee updates profile
    if (updatedUser.role === 'employee' || updatedUser.role === 'owner') {
      try {
        const empId = updatedUser.assignedEmployeeId || updatedUser.id;
        const existingEmp = await ydb.getItem<any>('employees', empId);
        if (existingEmp) {
          await ydb.putItem('employees', {
            ...existingEmp,
            name: updatedUser.name || existingEmp.name,
            phone: updatedUser.phone !== undefined ? updatedUser.phone : existingEmp.phone,
            telegram: updatedUser.telegram !== undefined ? updatedUser.telegram : existingEmp.telegram,
            photoUrl: updatedUser.photoURL !== undefined ? updatedUser.photoURL : existingEmp.photoUrl,
          });
          memoryCache.invalidate('employees');
        }
      } catch {
        // Non-fatal
      }
    }

    const cleanUser = sanitizeUserForClient(updatedUser);

    return json(event, 200, { success: true, user: cleanUser });
  }

  // POST /api/auth/switch-role
  if (subPath === '/switch-role' && method === 'POST') {
    const user = await getAuthenticatedUser(event);
    if (!user) {
      return json(event, 401, { error: 'Не авторизован' });
    }

    const body = parseBody<{ targetRole?: UserRole }>(event);
    const targetRole = body?.targetRole;

    if (!targetRole) {
      return json(event, 400, { error: 'Укажите целевую роль' });
    }

    const userRoles = user.roles || [user.role];
    if (!userRoles.includes(targetRole)) {
      return json(event, 403, {
        error: 'Запрошенная роль не назначена вашему профилю',
      });
    }

    const existing = await ydb.getItem<UserProfile>('users', user.id);
    if (!existing) {
      return json(event, 404, { error: 'Пользователь не найден' });
    }

    existing.activeRole = targetRole;
    // ensure existing record is saved with passwordHash intact
    await ydb.putItem('users', existing);
    invalidateAuthUserCache(existing.id);

    await writeServerAuditLog({
      actionType: 'role_switched',
      title: `Смена активной роли: ${existing.name || maskEmail(existing.email)} → ${targetRole}`,
      description: `Активный режим переключён на роль «${targetRole}».`,
      authUser: existing,
      entityType: 'user',
      entityId: existing.id,
      payload: { targetRole },
    });

    const sessionToken = createJwt(
      {
        userId: existing.id,
        email: existing.email,
        role: existing.role,
        activeRole: targetRole,
        roles: existing.roles,
        tv: existing.tokenVersion ?? 1,
      },
      cfg.JWT_SIGNING_SECRET
    );

    return json(
      event,
      200,
      { success: true, activeRole: targetRole },
      { cookies: [createSessionCookie(sessionToken)] }
    );
  }

  // GET /api/auth/yandex/start
  if (subPath === '/yandex/start' && method === 'GET') {
    const state = crypto.randomBytes(24).toString('hex');
    const redirectUri = cfg.YANDEX_REDIRECT_URI || `${cfg.PUBLIC_BASE_URL}/api/auth/yandex/callback`;
    const yandexAuthUrl = `https://oauth.yandex.ru/authorize?response_type=code&client_id=${
      cfg.YANDEX_OAUTH_CLIENT_ID
    }&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;

    return redirect(event, yandexAuthUrl, [createOAuthStateCookie(state)], cfg.PUBLIC_BASE_URL);
  }

  // GET /api/auth/yandex/callback
  if (subPath === '/yandex/callback' && method === 'GET') {
    const query = event.queryStringParameters || {};
    const code = query['code'];
    const state = query['state'];

    const cookies = parseCookies(event);
    const storedState = cookies['domexit_oauth_state'];

    if (!state || !storedState || state !== storedState) {
      return json(event, 400, { error: 'Недействительный параметр состояния OAuth (state mismatch)' });
    }

    if (!code) {
      return json(event, 400, { error: 'Отсутствует код авторизации Yandex' });
    }

    const redirectUri = cfg.YANDEX_REDIRECT_URI || `${cfg.PUBLIC_BASE_URL}/api/auth/yandex/callback`;

    // Exchange code for token
    const tokenRes = await fetch('https://oauth.yandex.ru/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: cfg.YANDEX_OAUTH_CLIENT_ID,
        client_secret: cfg.YANDEX_OAUTH_CLIENT_SECRET,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      console.error('[Yandex OAuth] Token exchange failed:', errText);
      return json(event, 400, { error: 'Ошибка обмена токена Yandex OAuth' });
    }

    const tokenData = (await tokenRes.json()) as any;
    const accessToken = tokenData.access_token;

    // Fetch user info from Yandex Login API
    const userRes = await fetch('https://login.yandex.ru/info?format=json', {
      headers: {
        Authorization: `OAuth ${accessToken}`,
      },
    });

    if (!userRes.ok) {
      return json(event, 400, { error: 'Не удалось получить данные профиля из Yandex' });
    }

    const yandexProfile = (await userRes.json()) as any;
    const yandexEmail = (yandexProfile.default_email || yandexProfile.emails?.[0])?.trim().toLowerCase();
    const yandexName =
      yandexProfile.real_name ||
      yandexProfile.display_name ||
      `${yandexProfile.first_name || ''} ${yandexProfile.last_name || ''}`.trim() ||
      'Пользователь Yandex';
    const yandexAvatar = yandexProfile.default_avatar_id
      ? `https://avatars.yandex.net/get-yapic/${yandexProfile.default_avatar_id}/islands-200`
      : undefined;

    if (!yandexEmail) {
      return json(event, 400, { error: 'В профиле Yandex отсутствует адрес электронной почты' });
    }

    const rawYandexPhone = yandexProfile.default_phone?.number || yandexProfile.phone;
    const yandexPhone = normalizeRussianPhone(rawYandexPhone);
    const yandexPhoneNormalized = normalizeE164Phone(rawYandexPhone);

    // Check if user already exists
    const existingList = await ydb.findByField<UserProfile>('users', 'email', yandexEmail);
    // Prioritize user with passwordHash if multiple duplicate records exist
    let user = existingList.find((u) => Boolean(u.passwordHash)) || existingList[0];

    const bootstrapOwnerEmail = (process.env.BOOTSTRAP_OWNER_EMAIL || '').trim().toLowerCase();
    const isMasterOwnerEmail = Boolean(bootstrapOwnerEmail) && yandexEmail === bootstrapOwnerEmail;

    if (user) {
      // Existing user: preserve existing passwordHash & roles, ensure master owner role if env matches
      if (isMasterOwnerEmail && user.role !== 'owner') {
        user.role = 'owner';
        user.roles = ['owner', 'employee', 'seller', 'buyer'];
        user.activeRole = 'owner';
      }
      user.yandexId = yandexProfile.id;
      user.emailVerified = true;
      if (!user.photoURL && yandexAvatar) user.photoURL = yandexAvatar;
      if (!user.phone && yandexPhone) user.phone = yandexPhone;
      if (!user.phoneNormalized && yandexPhoneNormalized) user.phoneNormalized = yandexPhoneNormalized;
      const providers = new Set(user.authProviders || []);
      providers.add('yandex');
      if (user.passwordHash) providers.add('password');
      user.authProviders = Array.from(providers) as Array<'password' | 'yandex' | 'phone'>;
      user.tokenVersion = user.tokenVersion ?? 1;
      user.agreedPolicyVersion = CANONICAL_POLICY_VERSION;
      user.acceptedLegalVersion = CANONICAL_POLICY_VERSION;
      if (!user.acceptedLegalAt) user.acceptedLegalAt = new Date().toISOString();
      // Do NOT erase passwordHash!
      await ydb.putItem('users', user);
      invalidateAuthUserCache(user.id);
    } else {
      // New user: unified client by default
      const assignedRole: UserRole = isMasterOwnerEmail ? 'owner' : 'buyer';
      const assignedRoles: UserRole[] = isMasterOwnerEmail
        ? ['owner', 'employee', 'seller', 'buyer']
        : ['buyer', 'seller'];

      const clientCode = await generateUniqueClientCode(ydb);
      const nowIso = new Date().toISOString();
      user = {
        id: `usr-yx-${crypto.randomUUID().substring(0, 10)}`,
        email: yandexEmail,
        name: yandexName,
        phone: yandexPhone,
        phoneNormalized: yandexPhoneNormalized,
        clientCode,
        role: assignedRole,
        activeRole: assignedRole,
        roles: assignedRoles,
        yandexId: yandexProfile.id,
        photoURL: yandexAvatar,
        emailVerified: true,
        favorites: [],
        registeredAt: nowIso,
        authProvider: 'yandex',
        authProviders: ['yandex'],
        tokenVersion: 1,
        agreedPolicyVersion: CANONICAL_POLICY_VERSION,
        acceptedLegalVersion: CANONICAL_POLICY_VERSION,
        acceptedLegalAt: nowIso,
      };
      await ydb.putItem('users', user);
      invalidateAuthUserCache(user.id);
    }

    // Auto-link accredited partner if approved in partners
    try {
      const allPartners = await ydb.scanAll<any>('partners');
      const cleanEmail = yandexEmail.trim().toLowerCase();
      const approvedPartner = allPartners.find(
        (p: any) =>
          p.email &&
          p.email.trim().toLowerCase() === cleanEmail &&
          (p.status === 'approved' || p.isApproved)
      );
      if (approvedPartner) {
        if (!user.roles.includes('partner')) {
          user.roles.push('partner');
        }
        user.isPartnerApproved = true;
        user.partnerId = approvedPartner.id;
        user.partnerRefCode = approvedPartner.referralCode || user.partnerRefCode;
        user.referralCode = approvedPartner.referralCode || user.referralCode;
        if (!approvedPartner.userId) {
          approvedPartner.userId = user.id;
          await ydb.putItem('partners', approvedPartner);
        }
        await ydb.putItem('users', user);
        invalidateAuthUserCache(user.id);
    invalidateAuthUserCache(user.id);
      }
    } catch (partnerErr) {
      console.warn('[auth] Non-fatal partner auto-link in yandex callback:', partnerErr);
    }

    const sessionToken = createJwt(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        activeRole: user.activeRole || user.role,
        roles: user.roles,
        tv: user.tokenVersion ?? 1,
      },
      cfg.JWT_SIGNING_SECRET
    );

    const isStaff = user.role === 'owner' || user.role === 'employee';
    const hasNoPassword = !user.passwordHash;
    const redirectPath = isStaff
      ? '/admin/dashboard'
      : hasNoPassword
      ? '/portal?setup_password=1'
      : '/portal';
    const finalUrl = `${cfg.FRONTEND_URL || cfg.PUBLIC_BASE_URL}${redirectPath}`;

    return redirect(
      event,
      finalUrl,
      [createSessionCookie(sessionToken), clearOAuthStateCookie()],
      cfg.FRONTEND_URL || cfg.PUBLIC_BASE_URL
    );
  }

  // POST /api/auth/verify-email or GET /api/auth/verify-email?token=...
  if (subPath === '/verify-email' && (method === 'POST' || method === 'GET')) {
    const body = method === 'POST' ? parseBody<{ token?: string }>(event) : null;
    const rawToken = String(body?.token || event.queryStringParameters?.token || '').trim();
    if (!rawToken || rawToken.length < 16) {
      return json(event, 400, {
        ok: false,
        code: 'INVALID_VERIFICATION_TOKEN',
        error: 'Некорректная или отсутствующая ссылка подтверждения email',
      });
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const allUsers = await ydb.scanAll<any>('users', 1000).catch(() => []);
    const matchedUser = (allUsers || []).find(
      (u: any) => u && u.emailVerificationTokenHash && u.emailVerificationTokenHash === tokenHash
    );

    if (!matchedUser) {
      return json(event, 400, {
        ok: false,
        code: 'VERIFICATION_TOKEN_NOT_FOUND',
        error: 'Ссылка подтверждения недействительна или уже использована',
      });
    }

    const expiresMs = matchedUser.emailVerificationExpiresAt
      ? new Date(matchedUser.emailVerificationExpiresAt).getTime()
      : 0;
    if (!expiresMs || Date.now() > expiresMs) {
      return json(event, 400, {
        ok: false,
        code: 'VERIFICATION_TOKEN_EXPIRED',
        error: 'Срок действия ссылки подтверждения (24 часа) истёк. Запросите новое письмо в личном кабинете.',
      });
    }

    const verifiedAt = new Date().toISOString();
    matchedUser.emailVerified = true;
    matchedUser.emailVerifiedAt = verifiedAt;
    delete matchedUser.emailVerificationTokenHash;
    delete matchedUser.emailVerificationExpiresAt;
    matchedUser.updatedAt = verifiedAt;

    await ydb.putItem('users', matchedUser);
    invalidateAuthUserCache(matchedUser.id);

    await writeServerAuditLog({
      actionType: 'other',
      title: `Подтверждён email пользователя: ${matchedUser.name || maskEmail(matchedUser.email)}`,
      description: `Email ${maskEmail(matchedUser.email)} успешно подтверждён по одноразовой ссылке.`,
      authUser: matchedUser,
      entityType: 'user',
      entityId: matchedUser.id,
    });

    return json(event, 200, {
      ok: true,
      emailVerified: true,
      emailVerifiedAt: verifiedAt,
    });
  }

  // POST /api/auth/resend-verification (authenticated, 60s per-email cooldown)
  if (subPath === '/resend-verification' && method === 'POST') {
    const authUser = await getAuthenticatedUser(event);
    if (!authUser) {
      return json(event, 401, { error: 'Требуется авторизация' });
    }

    const freshUser = (await ydb.getItem<any>('users', authUser.id).catch(() => null)) || authUser;
    if (!freshUser.email) {
      return json(event, 400, { error: 'У учётной записи не указан email для подтверждения' });
    }
    if (freshUser.emailVerified === true) {
      return json(event, 200, { ok: true, alreadyVerified: true, emailVerified: true });
    }

    const quota = await consumeQuota({
      scope: 'email_verify_resend_60s',
      actorKey: String(freshUser.email).trim().toLowerCase(),
      limit: 1,
      windowSec: 60,
      event,
    });
    if (!quota.allowed) {
      return json(
        event,
        429,
        {
          ok: false,
          code: 'RESEND_COOLDOWN',
          error: `Повторная отправка доступна через ${quota.retryAfterSec} сек.`,
          retryAfter: quota.retryAfterSec,
        },
        { extraHeaders: { 'Retry-After': String(quota.retryAfterSec) } }
      );
    }

    const rawVerifyToken = crypto.randomBytes(32).toString('hex');
    const verifyTokenHash = crypto.createHash('sha256').update(rawVerifyToken).digest('hex');
    freshUser.emailVerificationTokenHash = verifyTokenHash;
    freshUser.emailVerificationExpiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    freshUser.updatedAt = new Date().toISOString();

    await ydb.putItem('users', freshUser);
    invalidateAuthUserCache(freshUser.id);

    const appBaseUrl = (cfg.PUBLIC_BASE_URL || cfg.FRONTEND_URL || 'https://domexit.ru').replace(/\/+$/, '');
    const verifyUrl = `${appBaseUrl}/verify-email?token=${encodeURIComponent(rawVerifyToken)}`;
    const welcomeTpl = renderWelcomeVerificationEmail({
      name: freshUser.name,
      verifyUrl,
      expiresHours: 24,
    });

    const sendRes = await Promise.race([
      sendEmail({
        to: freshUser.email,
        subject: welcomeTpl.subject,
        html: welcomeTpl.html,
        text: welcomeTpl.text,
      }),
      new Promise<{ success: boolean; channel: 'postbox' | 'smtp' | 'console'; error?: string }>((resolve) =>
        setTimeout(() => resolve({ success: false, channel: 'postbox', error: 'SMTP_TIMEOUT_6S' }), 6000)
      ),
    ]);

    return json(event, 200, {
      ok: true,
      emailSent: Boolean(sendRes.success),
      channel: sendRes.channel,
      error: sendRes.success ? undefined : sendRes.error,
    });
  }

  return json(event, 404, { error: 'Auth route not found' });
}
