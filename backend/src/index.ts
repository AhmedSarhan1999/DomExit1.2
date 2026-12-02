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

let cachedHtmlEntry: { html: string; bucket: string; fetchedAt: number } | null = null;

function isSpaHtmlSubpath(p: string): boolean {
  if (p === '/' || p === '/index.html') return true;
  if (p === '/api' || p.startsWith('/api/') || p === '/health' || p === '/sitemap.xml') return false;
  if (/\.(js|mjs|cjs|css|map|png|jpg|jpeg|gif|webp|avif|svg|ico|woff|woff2|ttf|eot|pdf|zip|tar|gz|php|env|bak|sql|xml|txt|json)$/i.test(p)) {
    return false;
  }
  return true;
}

async function serveRootHtmlWithHeaders(event: YcHttpEvent, cfg: any): Promise<YcHttpResponse> {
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

  return {
    statusCode: 200,
    headers: {
      ...MANDATORY_SECURITY_HEADERS,
      ...resolveCorsHeaders(event, cfg.PUBLIC_BASE_URL, cfg.APP_ENV, cfg.PROD_CUSTOM_DOMAIN),
      'Content-Security-Policy': PUBLIC_HTML_CSP,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    },
    body: html,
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
    // 0. Root HTML & all public SPA subpaths with strict HTTP security headers (BUG-203, 403)
    if (method === 'GET' && isSpaHtmlSubpath(path)) {
      response = await serveRootHtmlWithHeaders(event, cfg);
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
