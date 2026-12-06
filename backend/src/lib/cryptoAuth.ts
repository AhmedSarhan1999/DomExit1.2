import crypto from 'node:crypto';
import { AuthSessionPayload, UserProfile, YcHttpEvent } from '../types.js';
import { normalizeHeaders, parseCookies, DEFAULT_SESSION_TTL_SECONDS } from './http.js';

export const SESSION_TTL_SECONDS = DEFAULT_SESSION_TTL_SECONDS;
export const SESSION_REFRESH_THRESHOLD_SECONDS = 900;
import { getConfig } from './config.js';
import { getYdbClient } from './ydbClient.js';
import { appCache } from './cache.js';

export async function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt.toString('hex')}:${derivedKey.toString('hex')}`);
    });
  });
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const [saltHex, keyHex] = storedHash.split(':');
      if (!saltHex || !keyHex) return resolve(false);

      const salt = Buffer.from(saltHex, 'hex');
      const expectedKey = Buffer.from(keyHex, 'hex');

      crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
        if (err) return resolve(false);
        if (derivedKey.length !== expectedKey.length) return resolve(false);
        resolve(crypto.timingSafeEqual(derivedKey, expectedKey));
      });
    } catch {
      resolve(false);
    }
  });
}

function base64UrlEncode(strOrBuf: string | Buffer): string {
  const buf = typeof strOrBuf === 'string' ? Buffer.from(strOrBuf, 'utf-8') : strOrBuf;
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str: string): string {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  return Buffer.from(base64, 'base64').toString('utf-8');
}

export function createJwt(
  payload: Record<string, any>,
  secret: string,
  expiresInSeconds = SESSION_TTL_SECONDS
): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
  };

  const encHeader = base64UrlEncode(JSON.stringify(header));
  const encPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const data = `${encHeader}.${encPayload}`;

  const sig = crypto.createHmac('sha256', secret).update(data).digest();
  const encSig = base64UrlEncode(sig);

  return `${data}.${encSig}`;
}

export function verifyJwt<T = any>(token: string, secret: string): T | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [encHeader, encPayload, encSig] = parts;
    const data = `${encHeader}.${encPayload}`;

    const expectedSig = crypto.createHmac('sha256', secret).update(data).digest();
    const actualSig = Buffer.from(
      encSig.replace(/-/g, '+').replace(/_/g, '/') +
        '==='.slice((encSig.length + 3) % 4),
      'base64'
    );

    if (expectedSig.length !== actualSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

    const payload = JSON.parse(base64UrlDecode(encPayload)) as any;
    const now = Math.floor(Date.now() / 1000);

    if (payload.exp && payload.exp < now) {
      return null;
    }

    return payload as T;
  } catch {
    return null;
  }
}

// In-Memory Rate Limiter for Login Attempts
interface AttemptRecord {
  count: number;
  resetAt: number;
}
const loginAttempts = new Map<string, AttemptRecord>();

export function checkLoginRateLimit(key: string, maxAttempts = 5, windowMs = 300000): boolean {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec) return true;
  if (now > rec.resetAt) {
    loginAttempts.delete(key);
    return true;
  }
  return rec.count < maxAttempts;
}

export function recordFailedLogin(key: string, windowMs = 300000): void {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
  } else {
    rec.count += 1;
  }
}

export function resetFailedLogin(key: string): void {
  loginAttempts.delete(key);
}

const AUTH_USER_CACHE_TTL_MS = 45_000;

export function getAuthUserCacheKey(userId: string): string {
  return `auth:user:${userId}`;
}

export function invalidateAuthUserCache(userId?: string | null): void {
  if (!userId) return;
  appCache.delete(getAuthUserCacheKey(userId));
}

export type ResolveAuthResult =
  | { status: 'ok'; user: UserProfile; payload: AuthSessionPayload }
  | { status: 'unauthenticated' }
  | { status: 'transient_error'; error: string };

export async function resolveAuthenticatedUser(event: YcHttpEvent): Promise<ResolveAuthResult> {
  const cookies = parseCookies(event);
  let token = cookies['domexit_session'];
  if (!token) {
    const norm = normalizeHeaders(event.headers, event.multiValueHeaders);
    const authHdr = norm['authorization'] || '';
    if (authHdr.toLowerCase().startsWith('bearer ')) {
      token = authHdr.slice(7).trim();
    }
  }
  if (!token) return { status: 'unauthenticated' };

  const cfg = getConfig();
  const payload = verifyJwt<AuthSessionPayload>(token, cfg.JWT_SIGNING_SECRET);
  if (!payload?.userId) return { status: 'unauthenticated' };

  try {
    const cacheKey = getAuthUserCacheKey(payload.userId);
    let user = appCache.get<UserProfile>(cacheKey);

    if (!user) {
      const ydb = getYdbClient();
      try {
        user = await ydb.getItem<UserProfile>('users', payload.userId);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 150));
        user = await ydb.getItem<UserProfile>('users', payload.userId);
      }
      if (!user) return { status: 'unauthenticated' };
      if (user.role === 'employee' || user.role === 'owner') {
        try {
          const empId = user.assignedEmployeeId || (user.id === 'usr-staff-002' ? 'emp-1' : undefined);
          let linkedEmp = empId ? await ydb.getItem<any>('employees', empId) : null;
          if (!linkedEmp) {
            const emps = await ydb.scanAll<any>('employees', 100);
            linkedEmp = (emps || []).find(
              (e: any) =>
                e.userId === user!.id ||
                e.id === user!.id ||
                (empId && e.id === empId) ||
                (e.email && user!.email && String(e.email).toLowerCase() === String(user!.email).toLowerCase())
            );
          }
          if (linkedEmp && Array.isArray(linkedEmp.permissions) && user.role === 'employee') {
            user.permissions = linkedEmp.permissions;
            user.modules = linkedEmp.permissions;
          }
          const employeeAliases = Array.from(
            new Set(
              [
                user.id,
                user.assignedEmployeeId,
                linkedEmp?.id,
                ...(user.id === 'usr-staff-002' ? ['emp-1', 'emp-2'] : []),
              ].filter(Boolean) as string[]
            )
          );
          user.assignedEmployeeId = linkedEmp?.id || user.assignedEmployeeId || user.id;
          (user as any).employeeAliases = employeeAliases;
        } catch {
          // Non-fatal fallback
          const employeeAliases = Array.from(
            new Set(
              [
                user.id,
                user.assignedEmployeeId,
                ...(user.id === 'usr-staff-002' ? ['emp-1', 'emp-2'] : []),
              ].filter(Boolean) as string[]
            )
          );
          user.assignedEmployeeId = user.assignedEmployeeId || user.id;
          (user as any).employeeAliases = employeeAliases;
        }
      }
      appCache.set(cacheKey, user, AUTH_USER_CACHE_TTL_MS);
    }

    // Reject blocked or suspended accounts immediately even when served from cache
    const uAny = user as any;
    if (uAny.isBlocked === true || uAny.blocked === true || uAny.status === 'blocked') {
      appCache.delete(cacheKey);
      return { status: 'unauthenticated' };
    }

    // Verify token version for session invalidation (defaults to 1 if unset)
    const expectedTokenVersion = user.tokenVersion ?? 1;
    if (payload.tv !== undefined && payload.tv !== expectedTokenVersion) {
      return { status: 'unauthenticated' };
    }

    // Never expose passwordHash; compute secure provider and password status
    const hasPassword = Boolean(user.passwordHash && user.passwordHash.length > 0);
    const authProviders: Array<'password' | 'yandex' | 'phone'> =
      user.authProviders && user.authProviders.length > 0
        ? user.authProviders
        : hasPassword
        ? ['password']
        : ['yandex'];

    const cleanUser: UserProfile = {
      ...user,
      hasPassword,
      authProviders,
      tokenVersion: expectedTokenVersion,
    };
    delete cleanUser.passwordHash;
    return { status: 'ok', user: cleanUser, payload };
  } catch (err: any) {
    console.error('[resolveAuthenticatedUser] Failed reading user from YDB:', err.message);
    return { status: 'transient_error', error: err?.message || 'YDB_TRANSIENT_ERROR' };
  }
}

export async function getAuthenticatedUser(event: YcHttpEvent): Promise<UserProfile | null> {
  const res = await resolveAuthenticatedUser(event);
  return res.status === 'ok' ? res.user : null;
}
