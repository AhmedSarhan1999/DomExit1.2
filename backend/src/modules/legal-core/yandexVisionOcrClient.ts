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

export const OCR_MULTIPAGE_PARSE_ERROR_RU = 'Ошибка обработки многостраничного документа';

export function formatOcrUserError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (
    err instanceof SyntaxError ||
    /Unexpected (?:non-whitespace|token|end)|JSON\.parse|is not valid JSON/i.test(msg)
  ) {
    return OCR_MULTIPAGE_PARSE_ERROR_RU;
  }
  return msg || 'Ошибка обработки документа';
}

function normalizeJsonInput(rawText: string): string {
  return String(rawText || '').replace(/^\uFEFF/, '').trim();
}

function pushParsedChunk(chunks: any[], parsed: unknown): void {
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        chunks.push(item);
      }
    }
    return;
  }
  if (parsed && typeof parsed === 'object') {
    chunks.push(parsed);
  }
}

/**
 * Extracts all balanced top-level JSON objects/arrays from a raw string.
 * Handles NDJSON, pretty-printed concatenated JSON blocks, back-to-back `{...}{...}`,
 * and JSON followed by trailing non-JSON text without throwing.
 */
export function extractBalancedJsonValues(rawText: string): any[] {
  const text = normalizeJsonInput(rawText);
  if (!text) return [];

  const chunks: any[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let startIdx = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      if (depth > 0) {
        inString = true;
      }
      continue;
    }

    if (ch === '{' || ch === '[') {
      if (depth === 0) {
        startIdx = i;
      }
      depth++;
      continue;
    }

    if (ch === '}' || ch === ']') {
      if (depth === 0) continue;
      depth--;
      if (depth === 0 && startIdx !== -1) {
        const candidate = text.slice(startIdx, i + 1);
        startIdx = -1;
        try {
          const parsed = JSON.parse(candidate);
          pushParsedChunk(chunks, parsed);
        } catch {
          logger.warn('[VisionOCR] Skipping malformed JSON block', {
            meta: { preview: candidate.slice(0, 120) },
          });
        }
      }
    }
  }

  return chunks;
}

export function parseVisionResponseChunks(rawText: string): any[] {
  const trimmed = normalizeJsonInput(rawText);
  if (!trimmed) return [];

  // Pass 1: single valid JSON object/array
  try {
    const single = JSON.parse(trimmed);
    const chunks: any[] = [];
    pushParsedChunk(chunks, single);
    return chunks;
  } catch {
    // Multi-page Vision OCR responses return NDJSON or concatenated JSON blocks
  }

  // Pass 2: balanced JSON object/array extraction (handles multi-line, back-to-back, trailing text)
  const balanced = extractBalancedJsonValues(trimmed);
  if (balanced.length > 0) {
    return balanced;
  }

  // Pass 3: line-by-line NDJSON fallback
  const chunks: any[] = [];
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    try {
      const parsed = JSON.parse(line);
      pushParsedChunk(chunks, parsed);
    } catch {
      const lineBalanced = extractBalancedJsonValues(line);
      if (lineBalanced.length > 0) {
        chunks.push(...lineBalanced);
      } else {
        logger.warn('[VisionOCR] Skipping malformed NDJSON line', {
          meta: { lineIndex, preview: line.slice(0, 120) },
        });
      }
    }
  }

  if (chunks.length === 0) {
    // Pass 4: last-resort regex extraction of outer JSON object if line-by-line failed
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        pushParsedChunk(chunks, parsed);
      } catch {
        // Ignore
      }
    }
  }

  return chunks;
}

export const parseVisionNdjson = parseVisionResponseChunks;

export function extractPagesFromVisionChunks(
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
      Array.isArray(chunk?.results) ||
      Boolean(chunk?.response?.textAnnotation)
  );

  if (!completed) {
    return { completed: false, pages: [] };
  }

  const rawPages: Array<OcrPageResult & { explicitPage?: number }> = [];
  for (const chunk of chunks) {
    if (rawPages.length >= maxPages) break;
    const resp = chunk?.response || chunk?.result || chunk;
    const resultsList = Array.isArray(resp?.results)
      ? resp.results
      : Array.isArray(chunk?.results)
      ? chunk.results
      : null;

    if (resultsList) {
      for (const item of resultsList) {
        if (rawPages.length >= maxPages) break;
        const ann = item?.textAnnotation || item;
        const { fullText, blocksCount } = extractTextFromAnnotation(ann);
        const rawPage = item?.page ?? item?.pageNumber;
        const parsedPage = rawPage !== undefined && rawPage !== null && rawPage !== '' ? Number(rawPage) : NaN;
        rawPages.push({
          pageNumber: rawPages.length + 1,
          explicitPage: Number.isInteger(parsedPage) && parsedPage >= 0 ? parsedPage : undefined,
          fullText,
          blocksCount,
          width: ann?.width,
          height: ann?.height,
        });
      }
    } else if (resp?.textAnnotation || chunk?.textAnnotation) {
      const ann = resp?.textAnnotation || chunk?.textAnnotation;
      const { fullText, blocksCount } = extractTextFromAnnotation(ann);
      const rawPage = resp?.page ?? chunk?.result?.page ?? chunk?.page ?? resp?.pageNumber;
      const parsedPage = rawPage !== undefined && rawPage !== null && rawPage !== '' ? Number(rawPage) : NaN;
      rawPages.push({
        pageNumber: rawPages.length + 1,
        explicitPage: Number.isInteger(parsedPage) && parsedPage >= 0 ? parsedPage : undefined,
        fullText,
        blocksCount,
        width: ann?.width,
        height: ann?.height,
      });
    }
  }

  const hasZeroBased = rawPages.some((p) => p.explicitPage === 0);
  const pages: OcrPageResult[] = rawPages.map((p, idx) => {
    const resolvedPage =
      p.explicitPage !== undefined
        ? hasZeroBased
          ? p.explicitPage + 1
          : p.explicitPage
        : idx + 1;
    return {
      pageNumber: resolvedPage > 0 ? resolvedPage : idx + 1,
      fullText: p.fullText,
      blocksCount: p.blocksCount,
      width: p.width,
      height: p.height,
    };
  });

  pages.sort((a, b) => a.pageNumber - b.pageNumber);

  // Deduplicate any colliding page numbers sequentially
  const seen = new Set<number>();
  for (let i = 0; i < pages.length; i++) {
    if (seen.has(pages[i].pageNumber)) {
      let next = i + 1;
      while (seen.has(next)) next++;
      pages[i].pageNumber = next;
    }
    seen.add(pages[i].pageNumber);
  }

  return { completed: true, pages };
}

export function parseVisionPagesFromRawResponse(
  rawText: string,
  maxPages = 15
): { completed: boolean; error?: any; pages: OcrPageResult[]; chunksCount: number } {
  const trimmed = normalizeJsonInput(rawText);
  if (!trimmed) {
    return { completed: false, pages: [], chunksCount: 0 };
  }

  const chunks = parseVisionResponseChunks(trimmed);
  if (chunks.length === 0) {
    const err = new Error(OCR_MULTIPAGE_PARSE_ERROR_RU);
    (err as any).code = 'OCR_PARSE_ERROR';
    (err as any).isUpstream = true;
    throw err;
  }

  const extracted = extractPagesFromVisionChunks(chunks, maxPages);
  return {
    ...extracted,
    chunksCount: chunks.length,
  };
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

    const rawText = await res.text();
    const extracted = parseVisionPagesFromRawResponse(rawText, maxPages);
    if (extracted.error) {
      const err = new Error(`Yandex Vision OCR error: ${JSON.stringify(extracted.error)}`);
      (err as any).isUpstream = true;
      throw err;
    }

    return extracted.pages.length > 0 ? extracted.pages : [{ pageNumber: 1, fullText: '', blocksCount: 0 }];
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
      const syncExtracted = parseVisionPagesFromRawResponse(syncRaw, maxPages);
      if (syncExtracted.error) {
        const err = new Error(`Yandex Vision OCR error: ${JSON.stringify(syncExtracted.error)}`);
        (err as any).isUpstream = true;
        throw err;
      }
      return syncExtracted.pages.length > 0 ? syncExtracted.pages : [{ pageNumber: 1, fullText: '', blocksCount: 0 }];
    }

    const err = new Error(`Failed to initiate Yandex Vision async OCR (${asyncInitRes.status}): ${errText}`);
    (err as any).isUpstream = true;
    throw err;
  }

  const initRawText = await asyncInitRes.text();
  const initChunks = parseVisionResponseChunks(initRawText);
  const asyncInitData = initChunks.find((c) => c && typeof c.id === 'string') || initChunks[0];
  const operationId = asyncInitData?.id;
  if (!operationId) {
    const err = new Error(
      initChunks.length === 0
        ? OCR_MULTIPAGE_PARSE_ERROR_RU
        : 'Yandex Vision OCR did not return an operation ID'
    );
    (err as any).isUpstream = true;
    throw err;
  }

  logger.info('[VisionOCR] Polling async recognition operation', { meta: { operationId } });

  // Poll for completion (up to 120s, interval 2s)
  const startTime = Date.now();
  const timeoutMs = 120000;
  const pollIntervalMs = 2000;
  let consecutiveParseFailures = 0;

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
    const chunks = parseVisionResponseChunks(rawPollText);
    if (chunks.length === 0) {
      if (rawPollText.trim().length > 0) {
        consecutiveParseFailures++;
        logger.warn('[VisionOCR] Empty or unparseable poll response', {
          meta: { operationId, consecutiveParseFailures },
        });
        if (consecutiveParseFailures >= 3) {
          const parseErr = new Error(OCR_MULTIPAGE_PARSE_ERROR_RU);
          (parseErr as any).code = 'OCR_PARSE_ERROR';
          (parseErr as any).isUpstream = true;
          throw parseErr;
        }
      }
      continue;
    }
    consecutiveParseFailures = 0;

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
