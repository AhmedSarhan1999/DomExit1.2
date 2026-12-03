import { apiClient } from '../services/apiClient';
import { showDownloadToast } from './downloadManager';

export interface OpenSignedDocumentOptions {
  objectKey?: string;
  fileName?: string;
  lotCode?: string;
  fallbackUrl?: string;
  mode?: 'view' | 'download';
}

const PRESIGN_CACHE_TTL_MS = 120_000;
const inFlightPresignMap = new Map<string, Promise<string>>();
const presignUrlCache = new Map<string, { url: string; expiresAt: number }>();

export function fetchPresignedDocumentUrl(options: {
  objectKey: string;
  fileName?: string;
  lotCode?: string;
  mode?: 'view' | 'download';
}): Promise<string> {
  const mode = options.mode === 'download' ? 'download' : 'view';
  const disposition = mode === 'download' ? 'attachment' : 'inline';
  const ttlKey = `${disposition}:${options.objectKey}|${options.lotCode || ''}`;
  const cached = presignUrlCache.get(ttlKey);
  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.url);
  }

  const cacheKey = `${ttlKey}:${options.fileName || ''}`;

  const existing = inFlightPresignMap.get(cacheKey);
  if (existing) return existing;

  const qs = new URLSearchParams({
    key: options.objectKey,
    disposition,
  });
  if (options.lotCode) qs.set('lotCode', options.lotCode);
  if (options.fileName) qs.set('filename', options.fileName);

  const reqPromise = apiClient
    .get<{ success?: boolean; downloadUrl?: string }>(`/api/storage/presign-download?${qs.toString()}`)
    .then((res) => {
      if (!res?.downloadUrl) {
        throw new Error('Не удалось получить защищённую ссылку S3');
      }
      presignUrlCache.set(ttlKey, {
        url: res.downloadUrl,
        expiresAt: Date.now() + PRESIGN_CACHE_TTL_MS,
      });
      return res.downloadUrl;
    })
    .finally(() => {
      inFlightPresignMap.delete(cacheKey);
    });

  inFlightPresignMap.set(cacheKey, reqPromise);
  return reqPromise;
}

/**
 * Unified safe opener/downloader for private S3 documents.
 * Prevents stranded `about:blank` tabs and deduplicates concurrent presign requests.
 */
export async function openSignedDocument(options: OpenSignedDocumentOptions): Promise<boolean> {
  const { objectKey, fileName = 'document.pdf', lotCode, fallbackUrl, mode = 'view' } = options;

  let preOpenedTab: Window | null = null;
  if (mode === 'view' && typeof window !== 'undefined') {
    preOpenedTab = window.open('', '_blank');
    if (preOpenedTab) {
      try {
        preOpenedTab.document.write(
          '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Загрузка документа...</title></head>' +
            '<body style="margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;background:#f8fafc;color:#334155;font-size:14px;font-weight:600;">' +
            'Загрузка защищённого документа из Yandex S3...' +
            '</body></html>'
        );
        preOpenedTab.document.close();
      } catch {
        // Ignore cross-origin edge cases
      }
    }
  }

  try {
    let targetUrl = '';
    if (objectKey) {
      targetUrl = await fetchPresignedDocumentUrl({
        objectKey,
        fileName,
        lotCode,
        mode,
      });
    } else if (fallbackUrl) {
      targetUrl = fallbackUrl;
    }

    if (!targetUrl) {
      throw new Error('Файл не найден в хранилище S3');
    }

    if (mode === 'download') {
      const a = document.createElement('a');
      a.href = targetUrl;
      a.download = fileName;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return true;
    }

    if (preOpenedTab && !preOpenedTab.closed) {
      preOpenedTab.location.replace(targetUrl);
    } else {
      const opened = window.open(targetUrl, '_blank', 'noopener,noreferrer');
      if (!opened) {
        showDownloadToast(
          'Браузер заблокировал всплывающее окно. Разрешите pop-up или скачайте документ.',
          'error'
        );
        return false;
      }
    }
    return true;
  } catch (err: any) {
    if (preOpenedTab && !preOpenedTab.closed) {
      try {
        preOpenedTab.close();
      } catch {
        // Ignore close errors
      }
    }
    const msg = err?.message || 'Ошибка получения защищённой ссылки S3';
    showDownloadToast(msg, 'error');
    return false;
  }
}
