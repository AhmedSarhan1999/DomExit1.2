import { YcHttpEvent, YcHttpResponse } from '../types.js';
import { formatRateLimitHeaders, getLastQuotaForEvent } from './anomalyDetector.js';

const PROD_ALLOWED_ORIGINS = new Set<string>([
  'https://domexit.ru',
  'https://www.domexit.ru',
]);

const DEFAULT_STAGING_ORIGIN = 'https://d5dpccovifu701p9lvga.bu9mdbe1.apigw.yandexcloud.net';

export function normalizeHeaders(
  headers?: Record<string, string>,
  multiValueHeaders?: Record<string, string[]>
): Record<string, string> {
  const norm: Record<string, string> = {};
  if (headers) {
    for (const [k, v] of Object.entries(headers)) {
      norm[k.toLowerCase()] = v;
    }
  }
  if (multiValueHeaders) {
    for (const [k, vList] of Object.entries(multiValueHeaders)) {
      if (vList && vList.length > 0) {
        norm[k.toLowerCase()] = vList.join('; ');
      }
    }
  }
  return norm;
}

export function parseCookies(event: YcHttpEvent): Record<string, string> {
  const norm = normalizeHeaders(event.headers, event.multiValueHeaders);
  const cookieHeader = norm['cookie'] || '';
  const result: Record<string, string> = {};

  if (!cookieHeader) return result;

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx > -1) {
      const key = pair.substring(0, idx).trim();
      const val = pair.substring(idx + 1).trim();
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

export function parseBody<T = any>(event: YcHttpEvent): T | null {
  if (!event.body) return null;
  try {
    let raw = event.body;
    if (event.isBase64Encoded) {
      raw = Buffer.from(raw, 'base64').toString('utf-8');
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function getClientIp(event: YcHttpEvent): string {
  const norm = normalizeHeaders(event.headers, event.multiValueHeaders);
  return (
    norm['x-forwarded-for']?.split(',')[0]?.trim() ||
    norm['x-real-ip']?.trim() ||
    event.requestContext?.identity?.sourceIp ||
    '127.0.0.1'
  );
}

export function resolveCorsHeaders(
  event: YcHttpEvent,
  publicBaseUrl?: string,
  appEnv: 'staging' | 'production' = (process.env.APP_ENV || 'staging') as 'staging' | 'production',
  customDomain?: string
): Record<string, string> {
  const norm = normalizeHeaders(event.headers, event.multiValueHeaders);
  const origin = (norm['origin'] || '').trim();

  const cors: Record<string, string> = {
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, If-None-Match, Idempotency-Key',
    'Access-Control-Expose-Headers':
      'ETag, X-Cache, X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After',
  };

  const allowedOrigins = new Set<string>();
  const normalizedBase = (publicBaseUrl || process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  const normalizedFrontend = (process.env.FRONTEND_URL || '').replace(/\/+$/, '');
  const normalizedCustom = (customDomain || process.env.PROD_CUSTOM_DOMAIN || '').replace(/\/+$/, '');

  if (appEnv === 'production') {
    for (const o of PROD_ALLOWED_ORIGINS) allowedOrigins.add(o);
    if (normalizedBase && !normalizedBase.includes('.apigw.yandexcloud.net')) {
      allowedOrigins.add(normalizedBase);
    }
    if (normalizedCustom && !normalizedCustom.includes('.apigw.yandexcloud.net')) {
      allowedOrigins.add(normalizedCustom);
    }
  } else {
    allowedOrigins.add(DEFAULT_STAGING_ORIGIN);
    allowedOrigins.add('http://localhost:5173');
    if (normalizedBase) allowedOrigins.add(normalizedBase);
    if (normalizedFrontend) allowedOrigins.add(normalizedFrontend);
    if (normalizedCustom) allowedOrigins.add(normalizedCustom);
  }

  if (origin && allowedOrigins.has(origin)) {
    cors['Access-Control-Allow-Origin'] = origin;
    cors['Access-Control-Allow-Credentials'] = 'true';
  }

  return cors;
}

export const DEFAULT_SESSION_TTL_SECONDS = Math.max(
  86400,
  Number(process.env.SESSION_TTL_SECONDS) || 86400
);

export const MANDATORY_SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self), payment=()',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export const PUBLIC_HTML_CSP =
  "default-src 'self' https://storage.yandexcloud.net https://*.yandexcloud.net https://login.yandex.ru https://oauth.yandex.ru https://*.yandex.ru https://*.yandex.net; script-src 'self' https://api-maps.yandex.ru https://*.yandex.ru https://*.yandex.net https://yastatic.net; style-src 'self' 'unsafe-inline' https://yastatic.net; img-src 'self' data: blob: https://storage.yandexcloud.net https://*.yandexcloud.net https://avatars.yandex.net https://*.yandex.net https://*.yandex.ru https://avatars.mds.yandex.net https://api-maps.yandex.ru https://yastatic.net; font-src 'self' data: https://yastatic.net; connect-src 'self' https://storage.yandexcloud.net https://*.yandexcloud.net https://login.yandex.ru https://oauth.yandex.ru https://*.yandex.ru https://*.yandex.net https://suggest-maps.yandex.ru https://geocode-maps.yandex.ru https://api-maps.yandex.ru https://yastatic.net; worker-src 'self' blob:; child-src 'self' blob: https://storage.yandexcloud.net https://*.yandexcloud.net; frame-src 'self' blob: https://storage.yandexcloud.net https://*.yandexcloud.net; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests;";

export function json(
  event: YcHttpEvent,
  statusCode: number,
  data: any,
  options?: {
    cookies?: string[];
    extraHeaders?: Record<string, string>;
    publicBaseUrl?: string;
  }
): YcHttpResponse {
  const cors = resolveCorsHeaders(event, options?.publicBaseUrl);
  const quotaHeaders = formatRateLimitHeaders(getLastQuotaForEvent(event));

  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    ...MANDATORY_SECURITY_HEADERS,
    ...cors,
    ...quotaHeaders,
    ...(options?.extraHeaders || {}),
  };

  const res: YcHttpResponse = {
    statusCode,
    headers,
    body: JSON.stringify(data),
  };

  if (options?.cookies && options.cookies.length > 0) {
    res.multiValueHeaders = {
      'Set-Cookie': options.cookies,
    };
  }

  return res;
}

export function notModified(
  event: YcHttpEvent,
  extraHeaders?: Record<string, string>,
  publicBaseUrl?: string
): YcHttpResponse {
  const cors = resolveCorsHeaders(event, publicBaseUrl);
  return {
    statusCode: 304,
    headers: {
      ...MANDATORY_SECURITY_HEADERS,
      ...cors,
      ...(extraHeaders || {}),
    },
    body: '',
  };
}

export function redirect(
  event: YcHttpEvent,
  location: string,
  cookies?: string[],
  publicBaseUrl?: string
): YcHttpResponse {
  const cors = resolveCorsHeaders(event, publicBaseUrl);
  const headers: Record<string, string> = {
    Location: location,
    ...MANDATORY_SECURITY_HEADERS,
    ...cors,
  };

  const res: YcHttpResponse = {
    statusCode: 302,
    headers,
    body: '',
  };

  if (cookies && cookies.length > 0) {
    res.multiValueHeaders = {
      'Set-Cookie': cookies,
    };
  }

  return res;
}

export function handleOptions(
  event: YcHttpEvent,
  publicBaseUrl?: string,
  appEnv: 'staging' | 'production' = (process.env.APP_ENV || 'staging') as 'staging' | 'production',
  customDomain?: string
): YcHttpResponse {
  const cors = resolveCorsHeaders(event, publicBaseUrl, appEnv, customDomain);
  return {
    statusCode: 204,
    headers: {
      ...MANDATORY_SECURITY_HEADERS,
      ...cors,
      'Access-Control-Max-Age': '86400',
    },
    body: '',
  };
}

export function createSessionCookie(token: string, maxAgeSeconds = DEFAULT_SESSION_TTL_SECONDS): string {
  return `domexit_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookie(): string {
  return `domexit_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

export function createOAuthStateCookie(state: string): string {
  return `domexit_oauth_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`;
}

export function clearOAuthStateCookie(): string {
  return `domexit_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}
