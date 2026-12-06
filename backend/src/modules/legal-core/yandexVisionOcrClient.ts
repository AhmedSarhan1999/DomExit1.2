/**
 * backend/src/modules/legal-core/yandexVisionOcrClient.ts
 *
 * Yandex Vision OCR API Client (152-FZ Compliant - 100% in ru-central1).
 * Supports sync recognition for images/single-page and async polling for multi-page PDFs.
 */

import { execSync } from 'node:child_process';
import { logger } from '../../lib/logger.js';
import { getConfig } from '../../lib/config.js';
import { getRuntimeIamToken } from '../../lib/runtimeIam.js';

export interface OcrPageResult {
  pageNumber: number;
  fullText: string;
  blocksCount: number;
  width?: number;
  height?: number;
}

export interface VisionOcrClientOptions {
  iamToken?: string;
  folderId?: string;
  maxPages?: number;
}

// In-memory cached IAM token for CLI / local runs
let cachedCliToken: { token: string; expiresAt: number } | null = null;

export async function resolveVisionIamToken(overrideToken?: string): Promise<string> {
  if (overrideToken && overrideToken.trim()) return overrideToken.trim();

  // 1. Check runtime IAM token from Serverless function context
  const runtimeToken = getRuntimeIamToken();
  if (runtimeToken) return runtimeToken;

  const cfg = getConfig();
  if (process.env.YC_AI_IAM_TOKEN) return process.env.YC_AI_IAM_TOKEN.trim();
  if (process.env.YC_IAM_TOKEN) return process.env.YC_IAM_TOKEN.trim();
  if (cfg.YC_AI_IAM_TOKEN) return cfg.YC_AI_IAM_TOKEN.trim();

  const isServerless = Boolean(process.env.YC_FUNCTION_ID || process.env._HANDLER || process.env.LAMBDA_TASK_ROOT);

  if (!isServerless) {
    // 2. Try compute metadata (when running inside Compute VM)
    try {
      const metaRes = await fetch('http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token', {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(1500),
      });
      if (metaRes.ok) {
        const data = await metaRes.json() as any;
        if (data?.access_token) return data.access_token;
      }
    } catch {
      // Ignore metadata failure outside compute
    }

    // 3. Try yc CLI token (cached 10 min)
    if (cachedCliToken && Date.now() < cachedCliToken.expiresAt) {
      return cachedCliToken.token;
    }

    try {
      const token = execSync('yc iam create-token', {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
      }).trim();
      if (token) {
        cachedCliToken = { token, expiresAt: Date.now() + 10 * 60 * 1000 };
        return token;
      }
    } catch {
      // CLI not available
    }
  }

  throw new Error(
    'Yandex Vision IAM Token could not be resolved. Ensure function context token, YC_AI_IAM_TOKEN or yc CLI is configured.'
  );
}

/**
 * Extracts full text from Yandex Vision textAnnotation response object.
 */
function extractTextFromAnnotation(annotation: any): { fullText: string; blocksCount: number } {
  if (!annotation) return { fullText: '', blocksCount: 0 };

  const blocks = annotation.blocks || [];
  const lines: string[] = [];

  for (const block of blocks) {
    for (const line of block.lines || []) {
      if (line.text) {
        lines.push(line.text);
      } else if (Array.isArray(line.words)) {
        const lineText = line.words.map((w: any) => w.text || '').filter(Boolean).join(' ');
        if (lineText) lines.push(lineText);
      }
    }
  }

  const fullText = lines.join('\n').trim() || (typeof annotation.fullText === 'string' ? annotation.fullText.trim() : '');
  return {
    fullText,
    blocksCount: blocks.length,
  };
}

function formatNetworkCause(err: any): string {
  const cause = err?.cause;
  const code = cause?.code ? `[${cause.code}] ` : '';
  const msg = cause?.message || err?.message || 'Network error';
  return `${code}${msg}`.trim();
}

async function fetchVisionWithRetry(
  url: string,
  init: RequestInit,
  step: string,
  retries = 1
): Promise<Response> {
  let lastErr: any = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err: any) {
      lastErr = err;
      const causeMsg = formatNetworkCause(err);
      logger.warn(`[VisionOCR] Network error at step [${step}] (attempt ${attempt + 1}/${retries + 1})`, {
        meta: { url, step, cause: causeMsg },
      });
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }
  }
  const upstreamErr = new Error(`[${step}] Сетевой сбой обращения к Yandex Vision OCR: ${formatNetworkCause(lastErr)}`);
  (upstreamErr as any).isUpstream = true;
  (upstreamErr as any).step = step;
  throw upstreamErr;
}

function parseVisionNdjson(rawText: string): any[] {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return [];

  try {
    const single = JSON.parse(trimmed);
    return single ? [single] : [];
  } catch {
    // Multi-page Vision OCR responses return NDJSON (newline-delimited JSON)
  }

  const chunks: any[] = [];
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') {
        chunks.push(parsed);
      }
    } catch {
      logger.warn('[VisionOCR] Skipping malformed NDJSON line', {
        meta: { lineIndex, preview: line.slice(0, 120) },
      });
    }
  }

  return chunks;
}

function extractPagesFromVisionChunks(
  chunks: any[],
  maxPages: number
): { completed: boolean; error?: any; pages: OcrPageResult[] } {
  for (const chunk of chunks) {
    if (chunk?.error) {
      return { completed: true, error: chunk.error, pages: [] };
    }
  }

  const completed = chunks.some(
    (chunk) =>
      chunk?.done === true ||
      Boolean(chunk?.result?.textAnnotation) ||
      Boolean(chunk?.textAnnotation) ||
      Array.isArray(chunk?.result?.results) ||
      Array.isArray(chunk?.response?.results) ||
      Boolean(chunk?.response?.textAnnotation)
  );

  if (!completed) {
    return { completed: false, pages: [] };
  }

  const pages: OcrPageResult[] = [];
  for (const chunk of chunks) {
    if (pages.length >= maxPages) break;
    const resp = chunk?.response || chunk?.result || chunk;

    if (Array.isArray(resp?.results)) {
      for (const item of resp.results) {
        if (pages.length >= maxPages) break;
        const ann = item?.textAnnotation || item;
        const { fullText, blocksCount } = extractTextFromAnnotation(ann);
        const explicitPage = Number(item?.page);
        pages.push({
          pageNumber: Number.isInteger(explicitPage) && explicitPage > 0 ? explicitPage : pages.length + 1,
          fullText,
          blocksCount,
          width: ann?.width,
          height: ann?.height,
        });
      }
    } else if (resp?.textAnnotation) {
      const { fullText, blocksCount } = extractTextFromAnnotation(resp.textAnnotation);
      const explicitPage = Number(resp?.page ?? chunk?.result?.page ?? chunk?.page);
      pages.push({
        pageNumber: Number.isInteger(explicitPage) && explicitPage > 0 ? explicitPage : pages.length + 1,
        fullText,
        blocksCount,
        width: resp.textAnnotation?.width,
        height: resp.textAnnotation?.height,
      });
    }
  }

  pages.sort((a, b) => a.pageNumber - b.pageNumber);
  return { completed: true, pages };
}

/**
 * Recognizes a document (image or PDF) using Yandex Vision OCR.
 */
export async function recognizeDocumentWithYandexVision(
  buffer: Buffer,
  rawMimeType: string,
  options: VisionOcrClientOptions = {}
): Promise<OcrPageResult[]> {
  const cfg = getConfig();
  const folderId = options.folderId || process.env.YC_FOLDER_ID || cfg.YC_FOLDER_ID || 'b1g46uad3gc3h34k5b0f';
  const iamToken = await resolveVisionIamToken(options.iamToken);
  const maxPages = options.maxPages || 15;

  let mimeType = (rawMimeType || '').toLowerCase();
  if (mimeType.includes('pdf')) mimeType = 'application/pdf';
  else if (mimeType.includes('png')) mimeType = 'image/png';
  else if (mimeType.includes('webp')) mimeType = 'image/webp';
  else mimeType = 'image/jpeg';

  const base64Content = buffer.toString('base64');

  // Images & 1-page documents can be processed synchronously
  if (mimeType.startsWith('image/')) {
    logger.info('[VisionOCR] Calling sync recognizeText for image', { meta: { mimeType, sizeBytes: buffer.length } });
    const res = await fetchVisionWithRetry(
      'https://ocr.api.cloud.yandex.net/ocr/v1/recognizeText',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${iamToken}`,
          'x-folder-id': folderId,
          'x-data-logging-enabled': 'true',
        },
        body: JSON.stringify({
          mimeType,
          languageCodes: ['ru', 'en'],
          model: 'page',
          content: base64Content,
        }),
        signal: AbortSignal.timeout(30000),
      },
      'vision_sync_image'
    );

    if (!res.ok) {
      const errText = await res.text();
      const err = new Error(`Yandex Vision OCR error (${res.status}): ${errText}`);
      (err as any).isUpstream = true;
      throw err;
    }

    const data = await res.json() as any;
    const annotation = data?.result?.textAnnotation;
    const { fullText, blocksCount } = extractTextFromAnnotation(annotation);

    return [
      {
        pageNumber: 1,
        fullText,
        blocksCount,
        width: annotation?.width,
        height: annotation?.height,
      },
    ];
  }

  // Multi-page PDF or complex documents: use recognizeTextAsync with explicit mimeType: 'application/pdf'
  logger.info('[VisionOCR] Calling recognizeTextAsync for PDF', { meta: { sizeBytes: buffer.length, mimeType: 'application/pdf' } });
  const asyncInitRes = await fetchVisionWithRetry(
    'https://ocr.api.cloud.yandex.net/ocr/v1/recognizeTextAsync',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${iamToken}`,
        'x-folder-id': folderId,
        'x-data-logging-enabled': 'true',
      },
      body: JSON.stringify({
        mimeType: 'application/pdf',
        languageCodes: ['ru', 'en'],
        model: 'page',
        content: base64Content,
      }),
      signal: AbortSignal.timeout(35000),
    },
    'vision_async_pdf_init'
  );

  if (!asyncInitRes.ok) {
    const errText = await asyncInitRes.text();
    // Fallback: If recognizeTextAsync is unavailable, attempt synchronous recognizeText for single-page PDF
    logger.warn('[VisionOCR] recognizeTextAsync returned error, attempting sync recognizeText fallback', {
      meta: { status: asyncInitRes.status, error: errText },
    });
    const syncFallback = await fetchVisionWithRetry(
      'https://ocr.api.cloud.yandex.net/ocr/v1/recognizeText',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${iamToken}`,
          'x-folder-id': folderId,
          'x-data-logging-enabled': 'true',
        },
        body: JSON.stringify({
          mimeType: 'application/pdf',
          languageCodes: ['ru', 'en'],
          model: 'page',
          content: base64Content,
        }),
        signal: AbortSignal.timeout(45000),
      },
      'vision_sync_pdf_fallback'
    );

    if (syncFallback.ok) {
      const syncRaw = await syncFallback.text();
      const syncChunks = parseVisionNdjson(syncRaw);
      const syncExtracted = extractPagesFromVisionChunks(syncChunks, maxPages);
      return syncExtracted.pages.length > 0 ? syncExtracted.pages : [{ pageNumber: 1, fullText: '', blocksCount: 0 }];
    }

    const err = new Error(`Failed to initiate Yandex Vision async OCR (${asyncInitRes.status}): ${errText}`);
    (err as any).isUpstream = true;
    throw err;
  }

  const asyncInitData = await asyncInitRes.json() as any;
  const operationId = asyncInitData?.id;
  if (!operationId) {
    const err = new Error('Yandex Vision OCR did not return an operation ID');
    (err as any).isUpstream = true;
    throw err;
  }

  logger.info('[VisionOCR] Polling async recognition operation', { meta: { operationId } });

  // Poll for completion (up to 120s, interval 2s)
  const startTime = Date.now();
  const timeoutMs = 120000;
  const pollIntervalMs = 2000;

  while (Date.now() - startTime < timeoutMs) {
    await new Promise((r) => setTimeout(r, pollIntervalMs));

    let pollRes: Response | null = null;
    const pollEndpoints = [
      `https://ocr.api.cloud.yandex.net/ocr/v1/getRecognition?operationId=${encodeURIComponent(operationId)}`,
      `https://operation.api.cloud.yandex.net/operations/${encodeURIComponent(operationId)}`,
    ];

    for (const pollUrl of pollEndpoints) {
      try {
        const resCandidate = await fetch(pollUrl, {
          headers: {
            Authorization: `Bearer ${iamToken}`,
            'x-folder-id': folderId,
          },
          signal: AbortSignal.timeout(20000),
        });
        if (resCandidate.ok) {
          pollRes = resCandidate;
          break;
        }
      } catch (pollErr: any) {
        logger.warn('[VisionOCR] Poll endpoint transient error', {
          meta: { pollUrl, cause: formatNetworkCause(pollErr) },
        });
      }
    }

    if (!pollRes) continue;

    const rawPollText = await pollRes.text();
    const chunks = parseVisionNdjson(rawPollText);
    if (chunks.length === 0) {
      logger.warn('[VisionOCR] Empty or unparseable poll response', { meta: { operationId } });
      continue;
    }

    const extracted = extractPagesFromVisionChunks(chunks, maxPages);
    if (extracted.error) {
      const err = new Error(`Yandex Vision OCR operation failed: ${JSON.stringify(extracted.error)}`);
      (err as any).isUpstream = true;
      throw err;
    }

    if (extracted.completed) {
      logger.info('[VisionOCR] Recognition completed successfully', {
        meta: { operationId, pagesCount: extracted.pages.length, chunksCount: chunks.length, durationMs: Date.now() - startTime },
      });

      return extracted.pages.length > 0 ? extracted.pages : [{ pageNumber: 1, fullText: '', blocksCount: 0 }];
    }
  }

  const timeoutErr = new Error(`Yandex Vision OCR timed out after 120s for operation: ${operationId}`);
  (timeoutErr as any).isUpstream = true;
  throw timeoutErr;
}
