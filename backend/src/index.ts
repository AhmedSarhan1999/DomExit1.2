import dns from 'node:dns';
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

import { GetObjectCommand } from '@aws-sdk/client-s3';
import { YcHttpEvent, YcHttpResponse } from './types.js';
import { json, handleOptions, resolveCorsHeaders, MANDATORY_SECURITY_HEADERS, PUBLIC_HTML_CSP } from './lib/http.js';
import { getS3Client } from './lib/s3Client.js';
import { getConfig } from './lib/config.js';
import { logger } from './lib/logger.js';
import { handleHealth } from './routes/health.js';
import { handleAuth } from './routes/auth.js';
import { handleData } from './routes/data.js';
import { handleStorage } from './routes/storage.js';
import { handleAdmin } from './routes/admin.js';
import { handleTelegram } from './routes/telegram.js';
import { handleTools } from './routes/tools.js';
import { handlePep } from './routes/pep.js';
import { handleMatching } from './routes/matching.js';
import { handleMessenger } from './routes/messenger.js';
import { handleTierVerification } from './routes/tierVerification.js';
import { handleAiLab } from './routes/aiLab.js';
import { handlePublicJournal } from './routes/publicJournal.js';
import { handleLegalCoreV1 } from './routes/legalCoreV1.js';
import { setRuntimeIamToken } from './lib/runtimeIam.js';
import { getYdbClient } from './lib/ydbClient.js';
import { isCanaryLot, isPubliclyVisibleLot } from './lib/lotVisibility.js';

let cachedHtmlEntry: { html: string; bucket: string; fetchedAt: number } | null = null;

function isSpaHtmlSubpath(p: string): boolean {
  if (p === '/' || p === '/index.html') return true;
  if (p === '/api' || p.startsWith('/api/') || p === '/health' || p === '/sitemap.xml') return false;
  if (/\.(js|mjs|cjs|css|map|png|jpg|jpeg|gif|webp|avif|svg|ico|woff|woff2|ttf|eot|pdf|zip|tar|gz|php|env|bak|sql|xml|txt|json)$/i.test(p)) {
    return false;
  }
  return true;
}

interface SpaRouteMeta {
  matched: boolean;
  title: string;
  noindex: boolean;
}

const KNOWN_LEGAL_SLUGS = new Set([
  'privacy',
  'terms',
  'consent-pd',
  'consent-ads',
  'consent-distribution',
  'cookies',
  'call-recording',
  'archive',
]);

const KNOWN_SHORTHAND_ROUTES = new Set([
  '/terms',
  '/privacy',
  '/consent-pd',
  '/cookies',
  '/consent-ads',
  '/consent-distribution',
  '/call-recording',
  '/legal-archive',
  '/archive',
  '/catalog',
  '/invest',
]);

async function resolveSpaRouteMeta(rawPathname: string): Promise<SpaRouteMeta> {
  const cleaned = rawPathname === '/index.html' ? '/' : (rawPathname.replace(/\/+$/, '') || '/');

  if (cleaned === '/') {
    return { matched: true, title: 'DomExit — Платформа выкупа и переуступки квартир ДДУ в СПб и Москве', noindex: false };
  }
  if (cleaned === '/en' || cleaned.startsWith('/en/')) {
    return { matched: true, title: 'DomExit — Платформа выкупа и переуступки квартир ДДУ в СПб и Москве', noindex: true };
  }
  if (cleaned === '/login') {
    return { matched: true, title: 'Вход в личный кабинет — DomExit', noindex: true };
  }
  if (cleaned === '/register') {
    return { matched: true, title: 'Регистрация — DomExit', noindex: true };
  }
  if (cleaned === '/opportunities') {
    return { matched: true, title: 'Каталог закрытых лотов ДДУ с дисконтом — DomExit', noindex: false };
  }
  if (/^\/opportunities\/[^/]+$/.test(cleaned)) {
    const code = decodeURIComponent(cleaned.split('/')[2] || '').trim().toUpperCase();
    if (!code || isCanaryLot(code)) {
      return { matched: false, title: '404 — Лот не найден | DomExit', noindex: true };
    }
    try {
      const ydb = getYdbClient();
      let lot = await ydb.getItem<any>('lots', code).catch(() => null);
      if (!lot && ydb.isV2TablesEnabled?.()) {
        const byCode = await ydb
          .queryAllByIndex<any>({
            tableName: 'lots',
            indexName: 'lotCode-index',
            hashKey: 'lotCode',
            hashValue: code,
            limit: 5,
          })
          .catch(() => []);
        lot = byCode[0] || null;
      }
      const isAllowedStatus =
        isPubliclyVisibleLot(lot) ||
        (lot &&
          !isCanaryLot(lot.lotCode || lot.id) &&
          lot.isPublished === true &&
          ['available', 'in_deal', 'reserved'].includes(String(lot.status || '')));
      if (!lot || !isAllowedStatus) {
        return { matched: false, title: '404 — Лот не найден | DomExit', noindex: true };
      }
    } catch {
      return { matched: false, title: '404 — Лот не найден | DomExit', noindex: true };
    }
    return { matched: true, title: `Лот ${code} — Переуступка ДДУ | DomExit`, noindex: false };
  }
  if (cleaned === '/sellers') {
    return { matched: true, title: 'Продавцам квартир по ДДУ — DomExit', noindex: false };
  }
  if (cleaned === '/partners') {
    return { matched: true, title: 'Партнёрам и брокерам — DomExit', noindex: false };
  }
  if (cleaned === '/how-it-works') {
    return { matched: true, title: 'Как работает платформа DomExit — Переуступка ДДУ по 214-ФЗ', noindex: false };
  }
  if (cleaned === '/story') {
    return { matched: true, title: 'О проекте DomExit — История и миссия', noindex: false };
  }
  if (cleaned === '/journal') {
    return { matched: true, title: 'Журнал DomExit — Аналитика рынка новостроек и переуступок', noindex: false };
  }
  if (/^\/journal\/[^/]+$/.test(cleaned)) {
    const slug = decodeURIComponent(cleaned.split('/')[2] || '').trim();
    try {
      const ydb = getYdbClient();
      const articles = await ydb.findByField<any>('journal_articles', 'slug', slug).catch(() => []);
      const published = (articles || []).find((a: any) => a && a.status === 'published');
      if (!published) {
        return { matched: false, title: '404 — Статья не найдена | DomExit', noindex: true };
      }
      return { matched: true, title: `${published.titleRu || 'Статья'} — Журнал DomExit`, noindex: false };
    } catch {
      return { matched: false, title: '404 — Статья не найдена | DomExit', noindex: true };
    }
  }
  if (cleaned === '/faq') {
    return { matched: true, title: 'Частые вопросы (FAQ) — DomExit', noindex: false };
  }
  if (cleaned === '/knowledge' || cleaned.startsWith('/knowledge/')) {
    return { matched: true, title: 'База знаний 214-ФЗ — DomExit', noindex: false };
  }
  if (cleaned === '/legal') {
    return { matched: true, title: 'Правовая информация — DomExit', noindex: false };
  }
  if (/^\/legal\/archive\/[^/]+$/.test(cleaned)) {
    const archiveId = decodeURIComponent(cleaned.split('/')[3] || '').trim();
    try {
      const ydb = getYdbClient();
      const rev = archiveId ? await ydb.getItem<any>('legal_revisions', archiveId).catch(() => null) : null;
      if (!rev) {
        return { matched: false, title: '404 — Редакция документа не найдена | DomExit', noindex: true };
      }
      return { matched: true, title: 'Архив редакции документа — DomExit', noindex: false };
    } catch {
      return { matched: false, title: '404 — Редакция документа не найдена | DomExit', noindex: true };
    }
  }
  if (/^\/legal\/[^/]+$/.test(cleaned)) {
    const slug = decodeURIComponent(cleaned.split('/')[2] || '').trim().toLowerCase();
    if (!KNOWN_LEGAL_SLUGS.has(slug)) {
      return { matched: false, title: '404 — Страница не найдена | DomExit', noindex: true };
    }
    return { matched: true, title: 'Правовая информация — DomExit', noindex: false };
  }
  if (KNOWN_SHORTHAND_ROUTES.has(cleaned) || /^\/legal-archive\/[^/]+$/.test(cleaned)) {
    return { matched: true, title: 'DomExit — Правовая информация и каталог', noindex: false };
  }
  if (cleaned === '/portal') {
    return { matched: true, title: 'Личный кабинет — DomExit', noindex: true };
  }
  if (cleaned === '/track' || cleaned.startsWith('/track/')) {
    return { matched: true, title: 'Статус заявки — DomExit', noindex: true };
  }
  if (cleaned === '/verify-email' || cleaned.startsWith('/verify/')) {
    return { matched: true, title: 'Подтверждение — DomExit', noindex: true };
  }
  if (cleaned === '/admin' || cleaned.startsWith('/admin/')) {
    return { matched: true, title: 'Панель управления — DomExit OS', noindex: true };
  }

  return { matched: false, title: '404 — Страница не найдена | DomExit', noindex: true };
}

function applySeoMetaToHtml(html: string, meta: SpaRouteMeta): string {
  let out = html;
  if (/<title>[\s\S]*?<\/title>/i.test(out)) {
    out = out.replace(/<title>[\s\S]*?<\/title>/i, `<title>${meta.title}</title>`);
  } else if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `<title>${meta.title}</title></head>`);
  }

  if (meta.noindex) {
    const robotsTag = '<meta name="robots" content="noindex, nofollow">';
    if (/<meta\s+name=["']robots["'][^>]*>/i.test(out)) {
      out = out.replace(/<meta\s+name=["']robots["'][^>]*>/i, robotsTag);
    } else if (/<\/head>/i.test(out)) {
      out = out.replace(/<\/head>/i, `${robotsTag}</head>`);
    }
  }
  return out;
}

async function serveRootHtmlWithHeaders(event: YcHttpEvent, cfg: any, pathname: string): Promise<YcHttpResponse> {
  const webBucket =
    process.env.S3_WEB_BUCKET ||
    (cfg.APP_ENV === 'production' ? 'domexit-web-prod' : 'domexit-web-staging');

  let html = '';
  const now = Date.now();
  if (cachedHtmlEntry && cachedHtmlEntry.bucket === webBucket && now - cachedHtmlEntry.fetchedAt < 5000) {
    html = cachedHtmlEntry.html;
  } else {
    try {
      const s3 = getS3Client();
      const obj = await s3.send(new GetObjectCommand({ Bucket: webBucket, Key: 'index.html' }));
      html = await obj.Body!.transformToString('utf-8');
      cachedHtmlEntry = { html, bucket: webBucket, fetchedAt: now };
    } catch {
      html = '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>DomExit</title></head><body><p>Service loading...</p></body></html>';
    }
  }

  const routeMeta = await resolveSpaRouteMeta(pathname);
  const effectiveMeta: SpaRouteMeta =
    cfg.APP_ENV !== 'production' ? { ...routeMeta, noindex: true } : routeMeta;
  const renderedHtml = applySeoMetaToHtml(html, effectiveMeta);

  return {
    statusCode: effectiveMeta.matched ? 200 : 404,
    headers: {
      ...MANDATORY_SECURITY_HEADERS,
      ...resolveCorsHeaders(event, cfg.PUBLIC_BASE_URL, cfg.APP_ENV, cfg.PROD_CUSTOM_DOMAIN),
      'Content-Security-Policy': PUBLIC_HTML_CSP,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      ...(effectiveMeta.noindex ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
    },
    body: renderedHtml,
    isBase64Encoded: false,
  };
}

export async function handler(event: YcHttpEvent, context?: any): Promise<YcHttpResponse> {
  const startTime = Date.now();

  // Capture Serverless runtime IAM token from invocation context if available
  const contextIamToken =
    context?.token?.access_token ||
    context?.token?.accessToken ||
    (typeof context?.token === 'string' ? context.token : null) ||
    event.headers?.['x-yc-iam-token'] ||
    event.headers?.['X-Yc-Iam-Token'];
  if (contextIamToken) {
    setRuntimeIamToken(contextIamToken);
  }

  const cfg = getConfig();

  // Normalize path
  let path = event.path || event.url || '';
  if (path.includes('{proxy+}') || path.includes('{') || !path) {
    if (event.params?.proxy) {
      path = `/api/${event.params.proxy}`;
    } else if (event.params?.file) {
      path = `/${String(event.params.file).replace(/^\/+/, '')}`;
    } else if (event.url) {
      path = event.url;
    }
  }
  // Strip query string if present in path
  if (path.includes('?')) {
    path = path.split('?')[0];
  }

  const method = (event.httpMethod || 'GET').toUpperCase();
  const requestId = event.requestContext?.requestId || event.headers?.['x-request-id'] || `req-${Date.now()}`;

  // Hard 404 block for sensitive dotfiles and common scanner paths (BUG-401)
  if (/^\/\.env(\.|$)|^\/\.git(\/|$)|^\/\.htaccess$|^\/wp-login\.php$/i.test(path)) {
    return {
      statusCode: 404,
      headers: {
        ...MANDATORY_SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
      body: '404 Not Found',
      isBase64Encoded: false,
    };
  }

  // Immediate CORS Preflight handling
  if (method === 'OPTIONS') {
    return handleOptions(event, cfg.PUBLIC_BASE_URL, cfg.APP_ENV, cfg.PROD_CUSTOM_DOMAIN);
  }

  let response: YcHttpResponse;

  try {
    // -1. Environment-aware robots.txt (Staging strictly Disallow: /)
    if (path === '/robots.txt' && (method === 'GET' || method === 'HEAD')) {
      const robotsBody =
        cfg.APP_ENV !== 'production'
          ? 'User-agent: *\nDisallow: /\n'
          : [
              'User-agent: *',
              'Allow: /',
              'Disallow: /admin',
              'Disallow: /portal',
              'Disallow: /login',
              'Disallow: /register',
              'Disallow: /api/',
              'Sitemap: https://domexit.ru/sitemap.xml',
              '',
            ].join('\n');
      response = {
        statusCode: 200,
        headers: {
          ...MANDATORY_SECURITY_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          ...(cfg.APP_ENV !== 'production' ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
        },
        body: method === 'HEAD' ? '' : robotsBody,
        isBase64Encoded: false,
      };
    }
    // 0. Root HTML & all public SPA subpaths with strict HTTP security headers (BUG-203, 403)
    else if (method === 'GET' && isSpaHtmlSubpath(path)) {
      response = await serveRootHtmlWithHeaders(event, cfg, path);
    }
    // 1. Health Check
    else if (path === '/api/health' || path === '/health') {
      response = await handleHealth(event);
    }
    // 2. Auth Routes (/api/auth/*)
    else if (path.startsWith('/api/auth')) {
      const subPath = path.substring('/api/auth'.length) || '/';
      response = await handleAuth(event, subPath);
    }
    // 2b. Explicitly reject legacy/missing /api/admin/audit-log & /api/admin/audit with 404 (P2-13)
    else if (
      path === '/api/admin/audit-log' ||
      path.startsWith('/api/admin/audit-log/') ||
      path === '/api/admin/audit' ||
      path.startsWith('/api/admin/audit/')
    ) {
      response = json(event, 404, {
        error: 'Not Found',
        code: 'LEGACY_PATH_REMOVED',
        message: 'Используйте актуальный маршрут /api/data/audit_logs',
      });
    }
    // 3. Admin Routes (/api/admin/*)
    else if (path.startsWith('/api/admin')) {
      const subPath = path.substring('/api/admin'.length) || '/';
      response = await handleAdmin(event, subPath);
    }
    // 4. Storage Routes (/api/storage/*)
    else if (path.startsWith('/api/storage')) {
      const subPath = path.substring('/api/storage'.length) || '/';
      response = await handleStorage(event, subPath);
    }
    // 5. Cascade lot delete (/api/lots/:lotCode/cascade)
    else if (/^\/api\/lots\/[^/]+\/cascade$/.test(path)) {
      const subPath = path.substring('/api'.length);
      response = await handleData(event, subPath);
    }
    // Reject dead legacy paths /api/lots* and /api/public/lots* consistently
    else if (
      path === '/api/lots' ||
      path.startsWith('/api/lots/') ||
      path === '/api/public/lots' ||
      path.startsWith('/api/public/lots/')
    ) {
      response = json(event, 404, {
        error: 'Not Found',
        code: 'LEGACY_PATH_REMOVED',
        message: 'Используйте актуальный маршрут /api/data/lots',
      });
    }
    // 6. Telegram Engine & Webhooks (/api/telegram/*)
    else if (path.startsWith('/api/telegram')) {
      const subPath = path.substring('/api'.length);
      response = await handleTelegram(event, subPath);
    }
    // 6b. Messenger Multi-Provider Engine & Webhooks (/api/messenger/*)
    else if (path.startsWith('/api/messenger')) {
      const subPath = path.substring('/api/messenger'.length) || '/';
      response = await handleMessenger(event, subPath);
    }
    // 7. Tools & Registry Lookups (/api/tools/*)
    else if (path.startsWith('/api/tools')) {
      const subPath = path.substring('/api/tools'.length) || '/';
      response = await handleTools(event, subPath);
    }
    // 8. PEP Digital Signatures 63-FZ (/api/pep/*)
    else if (path.startsWith('/api/pep')) {
      const subPath = path.substring('/api/pep'.length) || '/';
      response = await handlePep(event, subPath);
    }
    // 9. Buy-Box & Matching Engine (/api/matching/*)
    else if (path.startsWith('/api/matching')) {
      const subPath = path.substring('/api/matching'.length) || '/';
      response = await handleMatching(event, subPath);
    }
    // 9b. Tier Verification & Governance (/api/tier-requests/*)
    else if (path.startsWith('/api/tier-requests')) {
      const subPath = path.substring('/api/tier-requests'.length) || '/';
      response = await handleTierVerification(event, subPath);
    }
    // 10b. AI Laboratory (/api/ai/*)
    else if (path.startsWith('/api/ai')) {
      const subPath = path.substring('/api/ai'.length) || '/';
      response = await handleAiLab(event, subPath);
      if (
        subPath === '/concierge/chat' &&
        method === 'POST' &&
        response.statusCode === 500 &&
        typeof response.body === 'string' &&
        (response.body.includes('MESSAGE_TOO_LONG') || response.body.includes('MESSAGE_EMPTY'))
      ) {
        const isEmpty = response.body.includes('MESSAGE_EMPTY');
        response = json(event, 400, {
          ok: false,
          code: isEmpty ? 'MESSAGE_EMPTY' : 'MESSAGE_TOO_LONG',
          error: isEmpty
            ? 'Текст сообщения не может быть пустым.'
            : 'Сообщение слишком длинное (максимум 600 символов).',
        });
      }
    }
    // 10c. Public SEO & Journal (/api/public/* and /sitemap.xml)
    else if (path.startsWith('/api/public') || path === '/sitemap.xml') {
      const subPath = path.startsWith('/api/public')
        ? path.substring('/api/public'.length) || '/'
        : path;
      response = await handlePublicJournal(event, subPath);
    }
    // 10d. Legal Core v1 Independent Facade (/api/legal-core/v1/*)
    else if (path.startsWith('/api/legal-core/v1')) {
      const subPath = path.substring('/api/legal-core/v1'.length) || '/';
      response = await handleLegalCoreV1(event, subPath);
    }
    // 10. Data Gateway (/api/data/*)
    else if (path.startsWith('/api/data')) {
      const subPath = path.substring('/api'.length);
      response = await handleData(event, subPath);
    } else {
      response = json(event, 404, {
        error: 'Not Found',
        path,
        method,
      });
    }

    const durationMs = Date.now() - startTime;
    if (response.statusCode >= 500) {
      logger.error(`${method} ${path} -> ${response.statusCode}`, {
        method,
        path,
        statusCode: response.statusCode,
        durationMs,
        requestId,
      });
    } else if (response.statusCode >= 400) {
      logger.warn(`${method} ${path} -> ${response.statusCode}`, {
        method,
        path,
        statusCode: response.statusCode,
        durationMs,
        requestId,
      });
    } else {
      logger.info(`${method} ${path} -> ${response.statusCode}`, {
        event: 'HTTP_ACCESS',
        method,
        path,
        statusCode: response.statusCode,
        durationMs,
        requestId,
      });
    }

    response.headers = {
      ...MANDATORY_SECURITY_HEADERS,
      ...(response.headers || {}),
      'X-Request-Id': requestId,
    };

    return response;
  } catch (err: any) {
    const durationMs = Date.now() - startTime;
    logger.error(`[UnhandledError] ${method} ${path}: ${err.message}`, {
      method,
      path,
      statusCode: 500,
      durationMs,
      requestId,
      meta: { error: err.message, stack: err.stack },
    });

    return json(
      event,
      500,
      {
        error: 'Internal Server Error',
        requestId,
        message: cfg.APP_ENV === 'staging' ? err.message : 'Произошла непредвиденная ошибка на сервере',
      },
      { extraHeaders: { 'X-Request-Id': requestId } }
    );
  }
}
