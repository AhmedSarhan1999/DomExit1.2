import {
  BuyerBuyBox,
  BuyBoxTier,
  BuyerApplication,
  LotDropConfig,
  PriceAcceptance,
  TierVerificationRequest,
  TierVerificationProofType,
} from '../types';
import { clientCache } from './clientCache';

/**
 * Unified Client API Gateway Client for DomExit Platform
 *
 * Enforces:
 * - credentials: 'include' for HttpOnly secure session cookies (domexit_session)
 * - Same-Origin API routes when deployed (/api/*)
 * - Configurable base URL via VITE_API_BASE_URL (for localhost dev / proxy)
 * - Structured ApiError with HTTP status and localized server messages
 * - Timeout handling via AbortController
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requestId?: string;
  readonly retryAfterSec?: number;
  readonly details?: any;
  readonly data?: any;

  constructor(
    status: number,
    message: string,
    data?: any,
    extra?: { code?: string; requestId?: string; retryAfterSec?: number; details?: any }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.code = extra?.code ?? (data?.code || data?.errorCode);
    this.requestId = extra?.requestId ?? (typeof data?.requestId === 'string' ? data.requestId : undefined);
    this.retryAfterSec =
      extra?.retryAfterSec ??
      (data?.retryAfterSec !== undefined
        ? Number(data.retryAfterSec)
        : data?.retryAfter !== undefined
        ? Number(data.retryAfter)
        : undefined);
    this.details =
      extra?.details ??
      data?.details ??
      data?.missingRequirements ??
      data?.blockers;
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
  skipCache?: boolean;
  ttlMs?: number;
  idempotencyKey?: string;
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

async function executeFetch<T = any>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const {
    timeoutMs = 25000,
    headers = {},
    skipCache: _skipCache,
    ttlMs: _ttlMs,
    idempotencyKey,
    ...customOptions
  } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${API_BASE}${cleanEndpoint}`;

  const defaultHeaders: Record<string, string> = {
    Accept: 'application/json',
  };

  if (!(customOptions.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
  }
  if (idempotencyKey) {
    defaultHeaders['Idempotency-Key'] = idempotencyKey;
  }

  try {
    const res = await fetch(url, {
      credentials: 'include',
      signal: controller.signal,
      ...customOptions,
      headers: {
        ...defaultHeaders,
        ...(headers as Record<string, string>),
      },
    });

    clearTimeout(timer);

    let data: any = null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        data = await res.json();
      } catch {
        data = null;
      }
    } else {
      const text = await res.text();
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!res.ok) {
      const retryHeader = res.headers.get('Retry-After');
      let retryAfterSec: number | undefined;
      if (retryHeader) {
        const parsedNum = Number(retryHeader);
        if (Number.isFinite(parsedNum) && parsedNum > 0) {
          retryAfterSec = Math.ceil(parsedNum);
        } else {
          const parsedDate = Date.parse(retryHeader);
          if (!Number.isNaN(parsedDate)) {
            retryAfterSec = Math.max(1, Math.ceil((parsedDate - Date.now()) / 1000));
          }
        }
      }
      if (retryAfterSec === undefined) {
        const bodyRetry = data?.retryAfterSec ?? data?.retryAfter;
        if (bodyRetry !== undefined && Number.isFinite(Number(bodyRetry)) && Number(bodyRetry) > 0) {
          retryAfterSec = Math.ceil(Number(bodyRetry));
        }
      }

      const code =
        typeof data?.code === 'string'
          ? data.code
          : typeof data?.errorCode === 'string'
          ? data.errorCode
          : undefined;
      const requestId = res.headers.get('X-Request-Id') || (typeof data?.requestId === 'string' ? data.requestId : undefined);
      const details =
        data?.details ??
        data?.missingRequirements ??
        data?.blockers ??
        undefined;

      const errMsg =
        data?.message ||
        data?.error ||
        `HTTP ${res.status}: ${res.statusText || 'Request failed'}`;
      throw new ApiError(res.status, errMsg, data, { code, requestId, retryAfterSec, details });
    }

    return data as T;
  } catch (err: any) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new ApiError(408, 'Превышено время ожидания ответа сервера (Timeout)');
    }
    if (err instanceof ApiError) {
      throw err;
    }
    throw new ApiError(0, err.message || 'Ошибка сети при обращении к серверу');
  }
}

async function request<T = any>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const method = (options.method || 'GET').toUpperCase();

  if (method === 'GET') {
    if (options.skipCache) {
      return clientCache.dedupe(cleanEndpoint, () => executeFetch<T>(cleanEndpoint, options));
    }
    const effectiveTtl =
      options.ttlMs !== undefined ? options.ttlMs : clientCache.resolveTtlMs(cleanEndpoint);
    return clientCache.getOrFetch<T>(
      cleanEndpoint,
      () => executeFetch<T>(cleanEndpoint, options),
      effectiveTtl
    );
  }

  try {
    return await executeFetch<T>(cleanEndpoint, options);
  } finally {
    // Immediately invalidate related caches on any mutation (POST/PUT/PATCH/DELETE)
    clientCache.invalidateByEndpoint(cleanEndpoint);
  }
}

export interface PaginatedResult<T> {
  items: T[];
  total?: number;
  totalMatching?: number;
  page?: number;
  limit: number;
  totalPages?: number;
  hasMore: boolean;
  nextCursor?: string | null;
  stats?: {
    totalCount: number;
    activeCount: number;
  };
}

export interface PaginationParams {
  page?: number;
  limit?: number;
  cursor?: string | null;
  fields?: 'card' | 'summary' | 'full';
  status?: string;
  category?: string;
  role?: string;
  lotCode?: string;
  city?: string;
  region?: string;
  district?: string;
  developer?: string;
  rooms?: string;
  priceMin?: number;
  priceMax?: number;
  search?: string;
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'discount_desc' | string;
  fresh?: boolean;
}

export const apiClient = {
  get: <T = any>(endpoint: string, options?: RequestOptions) =>
    request<T>(endpoint, { method: 'GET', ...options }),

  /**
   * Quietly prefetches lot details into clientCache at most once per 30s per lotCode.
   */
  prefetchLot: (lotCode?: string | null): void => {
    const clean = String(lotCode || '').trim().toUpperCase();
    if (!clean) return;
    if (!clientCache.shouldPrefetch(`lot:${clean}`, 30_000)) return;
    void request(`/api/data/lots/${encodeURIComponent(clean)}`, {
      method: 'GET',
      ttlMs: 30_000,
    }).catch(() => {});
  },

  clearCache: (): void => {
    clientCache.clear();
  },

  getPaginated: <T = any>(collection: string, params: PaginationParams = {}, options?: RequestOptions) => {
    const query = new URLSearchParams({ paginated: '1' });
    if (params.page !== undefined) query.set('page', String(params.page));
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.cursor) query.set('cursor', params.cursor);
    if (params.fields) query.set('fields', params.fields);
    if (params.status) query.set('status', params.status);
    if (params.category) query.set('category', params.category);
    if (params.role) query.set('role', params.role);
    if (params.lotCode) query.set('lotCode', params.lotCode);
    if (params.city) query.set('city', params.city);
    if (params.region) query.set('region', params.region);
    if (params.district) query.set('district', params.district);
    if (params.developer) query.set('developer', params.developer);
    if (params.rooms) query.set('rooms', params.rooms);
    if (params.priceMin !== undefined) query.set('priceMin', String(params.priceMin));
    if (params.priceMax !== undefined) query.set('priceMax', String(params.priceMax));
    if (params.search) query.set('search', params.search);
    if (params.sort) query.set('sort', params.sort);
    if (params.fresh) query.set('fresh', '1');

    const cleanCol = collection.startsWith('/api/data/')
      ? collection
      : collection.startsWith('api/data/')
      ? `/${collection}`
      : `/api/data/${collection}`;

    return request<PaginatedResult<T>>(`${cleanCol}?${query.toString()}`, { method: 'GET', ...options });
  },

  post: <T = any>(endpoint: string, body?: any, options?: RequestOptions) =>
    request<T>(endpoint, {
      method: 'POST',
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
      ...options,
    }),

  put: <T = any>(endpoint: string, body?: any, options?: RequestOptions) =>
    request<T>(endpoint, {
      method: 'PUT',
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
      ...options,
    }),

  patch: <T = any>(endpoint: string, body?: any, options?: RequestOptions) =>
    request<T>(endpoint, {
      method: 'PATCH',
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
      ...options,
    }),

  delete: <T = any>(endpoint: string, options?: RequestOptions) =>
    request<T>(endpoint, { method: 'DELETE', ...options }),

  // Data & Intake helpers
  data: {
    submitSellerIntake: (
      payload: { lot: any; deal: any; sellerRequest: any },
      options?: { idempotencyKey?: string }
    ) =>
      request<{ ok?: boolean; success?: boolean; lot: any; deal: any; sellerRequest: any }>(
        '/api/data/seller-intake',
        {
          method: 'POST',
          idempotencyKey: options?.idempotencyKey,
          body: JSON.stringify(payload),
        }
      ),

    unpublishLot: (lotId: string) =>
      request<{ ok?: boolean; success?: boolean; lot?: any }>(
        `/api/data/lots/${encodeURIComponent(lotId)}/unpublish`,
        {
          method: 'POST',
        }
      ),

    getPublicMarketRates: () =>
      request<any>('/api/data/public_market_rates', {
        method: 'GET',
      }),
  },

  // Authentication & Recovery helpers
  auth: {
    forgotPassword: (email: string) =>
      request<{ ok: boolean; message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    resetPassword: (email: string, code: string, newPassword: string) =>
      request<{ ok: boolean; message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email, code, newPassword }),
      }),
    verifyEmail: (token: string) =>
      request<{ ok: boolean; emailVerified: boolean; emailVerifiedAt?: string }>('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token }),
      }),
    resendVerification: () =>
      request<{ ok: boolean; alreadyVerified?: boolean; emailSent?: boolean; channel?: string; error?: string }>(
        '/api/auth/resend-verification',
        { method: 'POST' }
      ),
  },

  // Telegram Operating System helpers
  telegram: {
    getStatus: () =>
      request<{
        configured: boolean;
        appEnv?: 'staging' | 'production';
        botUsername: string;
        channelUrl?: string;
        linked: boolean;
        telegramUsername?: string;
        notificationsEnabled: boolean;
        preferences?: {
          matchingLots: boolean;
          dealStatuses: boolean;
          slaReminders: boolean;
        };
        boundAt?: string;
      }>('/api/telegram/status', { method: 'GET' }),

    createLinkToken: () =>
      request<{
        success: boolean;
        token: string;
        deepLink: string;
        expiresInSec: number;
        configured: boolean;
        botUsername: string;
      }>('/api/telegram/link-token', { method: 'POST' }),

    unlink: () =>
      request<{ success: boolean }>('/api/telegram/unlink', { method: 'POST' }),

    updatePreferences: (
      payload:
        | boolean
        | {
            notificationsEnabled?: boolean;
            preferences?: {
              matchingLots?: boolean;
              dealStatuses?: boolean;
              slaReminders?: boolean;
            };
          }
    ) => {
      const bodyPayload =
        typeof payload === 'boolean' ? { notificationsEnabled: payload } : payload;
      return request<{
        success: boolean;
        notificationsEnabled: boolean;
        preferences?: {
          matchingLots: boolean;
          dealStatuses: boolean;
          slaReminders: boolean;
        };
      }>('/api/telegram/preferences', {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      });
    },

    assignCurator: (lotCode: string, employeeId: string) =>
      request<{ success: boolean; lot: any; employee: any }>('/api/telegram/assign', {
        method: 'POST',
        body: JSON.stringify({ lotCode, employeeId }),
      }),

    transitionStage: (lotCode: string, nextStage: string, reason?: string) =>
      request<{ success: boolean; lot: any; previousStage: string; currentStage: string }>(
        '/api/telegram/stage',
        {
          method: 'POST',
          body: JSON.stringify({ lotCode, nextStage, reason }),
        }
      ),

    testNotification: () =>
      request<{
        success: boolean;
        sent: boolean;
        emailFallbackSent?: boolean;
        message?: string;
        error?: string;
        description?: string;
      }>('/api/telegram/test', {
        method: 'POST',
        timeoutMs: 16000,
      }),
  },

  // Owner Governance & Admin helpers
  admin: {
    getSystemHealth: () => request<any>('/api/admin/system-health', { method: 'GET' }),
    getBackups: () =>
      request<{ success: boolean; total: number; backups: any[] }>('/api/admin/backups', { method: 'GET' }),
    runBackupNow: () =>
      request<{ success: boolean; message?: string; key?: string; totalRecords?: number }>('/api/admin/backups/run', {
        method: 'POST',
      }),
    getTestData: () => request<any>('/api/admin/test-data', { method: 'GET', skipCache: true }),
    deleteTestDataItem: (type: string, id: string) =>
      request<any>(`/api/admin/test-data/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        skipCache: true,
      }),
    bulkDeleteTestData: (payload: {
      group?: string;
      items?: Array<{ type: string; id: string }>;
      confirmation: string;
    }) =>
      request<any>('/api/admin/test-data/bulk-delete', {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),
    runTestDataMaintenance: () =>
      request<any>('/api/admin/test-data/run-maintenance', {
        method: 'POST',
        skipCache: true,
      }),
  },

  // Free Russian Legal Toolkit
  tools: {
    lookupInn: (inn: string) =>
      request<{
        success: boolean;
        inn: string;
        type: 'individual_or_entrepreneur' | 'legal_entity';
        valid: boolean;
        source: 'local_database' | 'dadata_free' | 'algorithm_checksum';
        entity?: {
          name: string;
          ogrn?: string;
          status?: string;
          address?: string;
          management?: string;
        };
        message?: string;
      }>(`/api/tools/inn-lookup?inn=${encodeURIComponent(inn)}`, { method: 'GET' }),
  },

  // PEP Electronic Signatures (63-FZ) via Telegram OTP
  pep: {
    getPreview: (documentType: string, lotCode: string) =>
      request<{
        ok?: boolean;
        success?: boolean;
        preview?: {
          documentType: string;
          documentTitle: string;
          documentVersion: string;
          canonicalText: string;
          documentTextHashSha256: string;
        };
        documentType?: string;
        title?: string;
        lotCode?: string;
        version?: string;
        text?: string;
        sha256Hex?: string;
        alreadySigned: boolean;
        signatureRecord?: any;
        existingSignature?: any;
      }>(`/api/pep/preview?documentType=${encodeURIComponent(documentType)}&lotCode=${encodeURIComponent(lotCode)}`, {
        method: 'GET',
      }),

    requestOtp: (documentType: string, lotCode: string, deliveryChannel: 'email' | 'telegram' | 'both' = 'email') =>
      request<{
        ok?: boolean;
        success?: boolean;
        deliveryChannel?: 'email' | 'telegram' | 'both';
        targetEmailMasked?: string;
        telegramUsername?: string | null;
        emailDelivered?: boolean;
        telegramDelivered?: boolean;
        expiresInSec: number;
        documentType?: string;
        lotCode?: string;
        documentTextHashSha256?: string;
        docHashSha256?: string;
      }>('/api/pep/request-otp', {
        method: 'POST',
        body: JSON.stringify({ documentType, lotCode, deliveryChannel }),
      }),

    verifyAndSign: (documentType: string, lotCode: string, otpCode: string, idempotencyKey?: string) =>
      request<{
        ok?: boolean;
        success: boolean;
        signature: any;
        certificate?: {
          signedAt: string;
          documentType: string;
          title: string;
          docHashSha256: string;
          signatory: {
            name: string;
            email: string;
            phone: string;
          };
          legalNote: string;
        };
      }>('/api/pep/verify-and-sign', {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify({ documentType, lotCode, otpCode }),
      }),

    getMySignatures: (lotCode?: string) => {
      const qs = lotCode ? `?lotCode=${encodeURIComponent(lotCode)}` : '';
      return request<{
        success: boolean;
        total: number;
        signatures: any[];
      }>(`/api/pep/my-signatures${qs}`, { method: 'GET' });
    },

    downloadCertificate: async (sigId: string): Promise<Blob> => {
      const url = `${API_BASE}/api/pep/certificate/${encodeURIComponent(sigId)}?download=1`;
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/pdf' },
      });

      if (!res.ok) {
        let data: any = null;
        try {
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          data = ct.includes('application/json') ? await res.json() : await res.text();
        } catch {
          data = null;
        }
        const errMsg =
          (typeof data === 'object' && (data?.message || data?.error)) ||
          (res.status === 401
            ? 'Требуется авторизация для скачивания сертификата ПЭП.'
            : `HTTP ${res.status}: Не удалось скачать сертификат ПЭП`);
        throw new ApiError(res.status, errMsg, data);
      }

      const blob = await res.blob();
      const contentType = (res.headers.get('content-type') || blob.type || '').toLowerCase();
      const headerText = await blob.slice(0, 5).text().catch(() => '');
      if (!contentType.includes('application/pdf') && !headerText.startsWith('%PDF-')) {
        throw new ApiError(502, 'Сервер вернул некорректный формат сертификата (ожидался PDF)');
      }

      return new Blob([blob], { type: 'application/pdf' });
    },
  },

  // Hybrid Queue & Buy-Box Matching System (Phase 6)
  matching: {
    getMyBuyBox: () =>
      request<{ ok: boolean; buyBox: BuyerBuyBox | null; tier: BuyBoxTier; reliabilityScore?: number }>(
        '/api/matching/my-buy-box',
        { method: 'GET' }
      ),

    saveMyBuyBox: (data: Partial<BuyerBuyBox>) =>
      request<{ ok: boolean; buyBox: BuyerBuyBox; tier: BuyBoxTier; reliabilityScore?: number }>(
        '/api/matching/my-buy-box',
        {
          method: 'POST',
          body: JSON.stringify(data),
        }
      ),

    getMyApplications: () =>
      request<{
        ok: boolean;
        activeApplications: BuyerApplication[];
        archivedApplications: BuyerApplication[];
        activeCount: number;
        maxSlots: number;
        hasActiveDeal: boolean;
        activeDealLotCode: string | null;
        tier: BuyBoxTier;
        reliabilityScore: number;
      }>('/api/matching/my-applications', { method: 'GET' }),

    withdrawApplication: (appId: string, reason?: string) =>
      request<{
        ok: boolean;
        application: BuyerApplication;
        wasWinner: boolean;
        penaltyApplied: number;
        reliabilityScore: number | null;
        unfrozenCount: number;
        message: string;
      }>(`/api/matching/applications/${encodeURIComponent(appId)}/withdraw`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }),

    getMyMatches: (options?: { limit?: number }) => {
      const qs = options?.limit ? `?limit=${options.limit}` : '';
      return request<{
        ok: boolean;
        buyBoxTier: BuyBoxTier;
        tier?: BuyBoxTier;
        reliabilityScore?: number;
        totalMatches: number;
        matches: Array<{
          lot: any;
          score: number;
          breakdown: any;
          eligibleForDrop: boolean;
          canApplyNow: boolean;
          waveStatus: string;
          remainingSeats: number | null;
          goldExclusiveUntil?: string;
          closesAt?: string;
          reasons: string[];
        }>;
      }>(`/api/matching/my-matches${qs}`, { method: 'GET' });
    },

    launchLotDrop: (
      lotCode: string,
      params: { goldExclusiveHours?: number; windowHours?: number; maxApplicationsCap?: number } = {}
    ) =>
      request<{
        ok: boolean;
        lotCode?: string;
        dropConfig: LotDropConfig;
        matchedGoldCount?: number;
        matchedSilverCount?: number;
      }>(`/api/matching/lots/${encodeURIComponent(lotCode)}/launch-drop`, {
        method: 'POST',
        body: JSON.stringify(params),
      }),

    applyToLotDrop: (
      lotCode: string,
      params: {
        priceAcceptance: PriceAcceptance;
        paymentMethod?: 'cash_100' | 'family_mortgage_approved' | 'standard_mortgage_approved' | 'alternative';
        confirmedCashRub?: number;
        buyerComment?: string;
        proofDocuments?: Array<{
          name: string;
          objectKey: string;
          mimeType: string;
          size: number;
          uploadedAt: string;
        }>;
        readiness24h: boolean;
        deposit48h: boolean;
        ndaSigned?: boolean;
        offeredPriceRub?: number;
      },
      idempotencyKey?: string
    ) =>
      request<{
        ok: boolean;
        application: BuyerApplication;
        waveStatus: string;
        currentValidApplications?: number;
      }>(
        `/api/matching/lots/${encodeURIComponent(lotCode)}/apply`,
        {
          method: 'POST',
          idempotencyKey,
          body: JSON.stringify(params),
        }
      ),

    getLotQueue: (lotCode: string) =>
      request<{
        ok: boolean;
        lotCode: string;
        totalApplications: number;
        activeApplicationsCount?: number;
        archivedCount?: number;
        queue: Array<
          BuyerApplication & {
            tier: BuyBoxTier;
            reliabilityScore: number;
            noShowCount: number;
            completedViewingsCount?: number;
            totalPlatformAppsCount?: number;
            offerSigned?: boolean;
            buyBoxSummary?: {
              maxBudgetRub?: number;
              availableLiquidityRub?: number;
              paymentMethod?: string;
              cities?: string[];
              preferredBanks?: string[];
              goal?: string;
            } | null;
            goldVerification?: {
              requestId: string;
              proofType?: string;
              declaredBudgetRub?: number;
              documentName?: string;
              reviewedAt?: string;
            } | null;
          }
        >;
        archivedQueue?: Array<BuyerApplication & { tier: BuyBoxTier; reliabilityScore: number }>;
      }>(`/api/matching/lots/${encodeURIComponent(lotCode)}/queue`, { method: 'GET' }),

    verifyApplication: (
      appId: string,
      params: {
        curatorVerificationStatus: 'pending' | 'verified' | 'needs_clarification';
        curatorVerificationNote?: string;
      }
    ) =>
      request<{ ok: boolean; application: BuyerApplication }>(
        `/api/matching/applications/${encodeURIComponent(appId)}/verify`,
        {
          method: 'PATCH',
          body: JSON.stringify(params),
        }
      ),

    selectWinnerApplication: (appId: string, params?: { replaceExistingWinner?: boolean }) =>
      request<{
        ok: boolean;
        lotCode: string;
        application: BuyerApplication;
        frozenAppsCount: number;
        viewingDeadlineAt?: string;
        depositDeadlineAt?: string;
      }>(`/api/matching/applications/${encodeURIComponent(appId)}/select-winner`, {
        method: 'POST',
        body: JSON.stringify(params || {}),
      }),

    setWaitlistApplication: (
      appId: string,
      params: {
        targetStatus: 'reserve_2' | 'reserve_3' | 'waitlist' | 'pending_review';
        note?: string;
      }
    ) =>
      request<{ ok: boolean; application: BuyerApplication; wasWinner: boolean }>(
        `/api/matching/applications/${encodeURIComponent(appId)}/set-waitlist`,
        {
          method: 'POST',
          body: JSON.stringify(params),
        }
      ),

    rejectApplication: (appId: string, params: { rejectionReason: string }) =>
      request<{
        ok: boolean;
        application: BuyerApplication;
        wasWinner: boolean;
        unfrozenCount: number;
        currentValidApplications: number;
        waveStatus: string;
      }>(`/api/matching/applications/${encodeURIComponent(appId)}/reject`, {
        method: 'POST',
        body: JSON.stringify(params),
      }),

    selectLotPriority: (
      lotCode: string,
      param1: { priority1AppId: string; reserve2AppId?: string; reserve3AppId?: string } | string,
      reserve2AppId?: string,
      reserve3AppId?: string
    ) => {
      const payload =
        typeof param1 === 'string'
          ? { priority1AppId: param1, reserve2AppId, reserve3AppId }
          : param1;
      return request<{
        ok: boolean;
        lotCode: string;
        priority1: any;
        priority1UserId?: string;
        reserve2?: any;
        reserve3?: any;
        viewingDeadlineAt?: string;
        depositDeadlineAt?: string;
      }>(`/api/matching/lots/${encodeURIComponent(lotCode)}/select-priority`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    promoteNextInQueue: (
      lotCode: string,
      param?:
        | {
            previousPriority1AppId?: string;
            reason?: 'no_show' | 'passed' | 'timeout' | 'rejected';
          }
        | string
    ) => {
      const payload = typeof param === 'string' ? { reason: param } : param || {};
      return request<{
        ok: boolean;
        lotCode: string;
        newPriority1?: any;
        promotedApp?: any;
        demotedApp?: any;
        demotedUserId?: string;
      }>(`/api/matching/lots/${encodeURIComponent(lotCode)}/promote-next`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    updateBuyerTier: (
      targetUserId: string,
      params: { tier: BuyBoxTier; reliabilityScore?: number; tierNote?: string; reason?: string }
    ) =>
      request<{ ok: boolean; buyBox: BuyerBuyBox }>(
        `/api/matching/buyers/${encodeURIComponent(targetUserId)}/tier`,
        {
          method: 'POST',
          body: JSON.stringify(params),
        }
      ),

    confirmStep: (params: {
      lotCode?: string;
      userId: string;
      step: 'completed_viewing' | 'escrow_confirmed';
      notes?: string;
    }) =>
      request<{
        ok: boolean;
        message: string;
        reliabilityScore: number;
        completedViewingsCount: number;
        buyBox: BuyerBuyBox;
      }>('/api/matching/confirm-step', {
        method: 'POST',
        body: JSON.stringify(params),
      }),

    runSlaSweep: (options?: { dryRun?: boolean; forceDailyTasks?: boolean }) =>
      request<{
        ok: boolean;
        lotsScanCount?: number;
        dailyTasksExecuted?: boolean;
        silverWaveOpenedCount?: number;
        expiredDropsClosedCount?: number;
        priority1DeadlinesAlertedCount?: number;
        sellerSlaEscalatedCount?: number;
        partnerReservationsExpiredCount?: number;
        staleLotsAlertedCount?: number;
        prunedRateLimitsCount?: number;
        prunedPepOtpsCount?: number;
        scannedLotsCount?: number;
        promotedCount?: number;
        penalizedCount?: number;
        results?: any[];
      }>('/api/matching/run-sla-sweep', {
        method: 'POST',
        body: JSON.stringify(options || {}),
      }),

    finalizeDeal: (dealId: string, bankOfficerName?: string, platformFeeConfirmed?: boolean) =>
      request<{
        ok: boolean;
        deal: any;
        lot?: any;
        closedApplicationsCount: number;
        unfrozenApplicationsCount: number;
      }>(`/api/matching/deals/${encodeURIComponent(dealId)}/finalize`, {
        method: 'POST',
        body: JSON.stringify({ bankOfficerName, platformFeeConfirmed }),
      }),

    createDealTask: (
      dealId: string,
      payload: {
        title: string;
        assignee: 'seller' | 'buyer';
        kind?: 'upload_doc' | 'sign_pep' | 'confirm';
        pepDocumentType?: 'nda_viewing_act' | 'buyer_reservation_terms' | 'seller_exclusive_consent';
      }
    ) =>
      request<{ ok: boolean; task: any; deal: any }>(
        `/api/matching/deals/${encodeURIComponent(dealId)}/tasks`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      ),

    submitDealTask: (
      dealId: string,
      taskId: string,
      payload?: { uploadedDocKey?: string; uploadedDocName?: string; note?: string }
    ) =>
      request<{ ok: boolean; task: any; deal: any }>(
        `/api/matching/deals/${encodeURIComponent(dealId)}/tasks/${encodeURIComponent(taskId)}/submit`,
        {
          method: 'POST',
          body: JSON.stringify(payload || {}),
        }
      ),

    approveDealTask: (dealId: string, taskId: string) =>
      request<{ ok: boolean; task: any; deal: any }>(
        `/api/matching/deals/${encodeURIComponent(dealId)}/tasks/${encodeURIComponent(taskId)}/approve`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      ),

    getDemandRadar: (params?: { city?: string; maxBudget?: number; dealTrack?: string }) => {
      const sp = new URLSearchParams();
      if (params?.city) sp.set('city', params.city);
      if (params?.maxBudget) sp.set('maxBudget', String(params.maxBudget));
      if (params?.dealTrack) sp.set('dealTrack', params.dealTrack);
      const qs = sp.toString() ? `?${sp.toString()}` : '';
      return request<{
        ok: boolean;
        totalMatched: number;
        goldCount: number;
        silverCount: number;
        bronzeCount: number;
        totalDeclaredLiquidityRub: number;
        distributionByCity: Record<string, number>;
        distributionByTrack: Record<string, number>;
        averageBudgetRub: number;
        averageExpectedDiscountPercent: number;
      }>(`/api/matching/demand-radar${qs}`, { method: 'GET' });
    },
  },

  // Tier Verification & Governance
  tierVerification: {
    getMyRequests: () =>
      request<{
        ok: boolean;
        requests: TierVerificationRequest[];
        currentRequest: TierVerificationRequest | null;
      }>('/api/tier-requests/my', { method: 'GET' }),

    submitRequest: (data: {
      proofType: TierVerificationProofType;
      declaredBudgetRub: number;
      documentKey: string;
      documentName: string;
      documentMime?: string;
      documentSize?: number;
      comment?: string;
    }) =>
      request<{
        ok: boolean;
        request: TierVerificationRequest;
        message: string;
      }>('/api/tier-requests', {
        method: 'POST',
        body: JSON.stringify(data),
      }),

    getRequests: (params?: { status?: 'pending' | 'archive'; page?: number; limit?: number }) => {
      const sp = new URLSearchParams();
      if (params?.status) sp.set('status', params.status);
      if (params?.page) sp.set('page', String(params.page));
      if (params?.limit) sp.set('limit', String(params.limit));
      const qs = sp.toString() ? `?${sp.toString()}` : '';
      return request<PaginatedResult<TierVerificationRequest>>(`/api/tier-requests${qs}`, {
        method: 'GET',
      });
    },

    getDocumentUrl: (id: string) =>
      request<{
        ok: boolean;
        downloadUrl: string;
        expiresIn: number;
        filename?: string;
      }>(`/api/tier-requests/${encodeURIComponent(id)}/document-url`, {
        method: 'GET',
      }),

    makeDecision: (
      id: string,
      data: { decision: 'approved' | 'rejected'; reviewNote?: string }
    ) =>
      request<{
        ok: boolean;
        request: TierVerificationRequest;
        message: string;
      }>(`/api/tier-requests/${encodeURIComponent(id)}/decision`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
  },

  // AI Laboratory — Feature Flags & Connectors
  aiLab: {
    getConfig: () =>
      request<any>('/api/ai/config', { method: 'GET', ttlMs: 60_000 }),

    updateConfig: (payload: { masterLabEnabled: boolean; features: Record<string, string> }) =>
      request<any>('/api/ai/config', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),

    suggestAddress: (query: string, region?: string) =>
      request<any>('/api/ai/dadata/address', {
        method: 'POST',
        body: JSON.stringify({ query, region, count: 5 }),
        skipCache: true,
      }),

    lookupParty: (inn: string) =>
      request<any>('/api/ai/dadata/party', {
        method: 'POST',
        body: JSON.stringify({ inn }),
        skipCache: true,
      }),

    lookupBank: (bik: string) =>
      request<any>('/api/ai/dadata/bank', {
        method: 'POST',
        body: JSON.stringify({ bik }),
        skipCache: true,
      }),

    syncCbrRate: () =>
      request<any>('/api/ai/cbr/sync', {
        method: 'POST',
        body: JSON.stringify({}),
        skipCache: true,
      }),

    getTasks: (params?: { status?: string; lotCode?: string; limit?: number }) => {
      const sp = new URLSearchParams();
      if (params?.status) sp.set('status', params.status);
      if (params?.lotCode) sp.set('lotCode', params.lotCode);
      if (params?.limit) sp.set('limit', String(params.limit));
      const qs = sp.toString() ? `?${sp.toString()}` : '';
      return request<{ ok: boolean; tasks: any[] }>(`/api/ai/agent-bridge/tasks${qs}`, {
        method: 'GET',
        skipCache: true,
      });
    },

    createTask: (payload: {
      taskType: string;
      lotCode?: string;
      title?: string;
      publicQueryPayload: any;
      deliveryChannel?: string;
      autoDispatch?: boolean;
    }) =>
      request<{ ok: boolean; task: any }>(`/api/ai/agent-bridge/tasks`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    dispatchTask: (taskId: string, channel?: string) =>
      request<{ ok: boolean; channel?: string; error?: string }>(
        `/api/ai/agent-bridge/tasks/${encodeURIComponent(taskId)}/dispatch`,
        {
          method: 'POST',
          body: JSON.stringify({ channel }),
          skipCache: true,
        }
      ),

    submitManualResult: (taskId: string, payload: { rawResultText?: string; result?: any }) =>
      request<{ ok: boolean; task: any }>(
        `/api/ai/agent-bridge/tasks/${encodeURIComponent(taskId)}/submit-manual`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
          skipCache: true,
        }
      ),

    reviewTask: (
      taskId: string,
      payload: { decision: 'approve' | 'reject'; applyToLotPrice?: boolean; reviewNotes?: string }
    ) =>
      request<{ ok: boolean; task: any; benchmark?: any }>(
        `/api/ai/agent-bridge/tasks/${encodeURIComponent(taskId)}/review`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
          skipCache: true,
        }
      ),

    getBenchmarks: (params?: { lotCode?: string; complexKey?: string; limit?: number }) => {
      const sp = new URLSearchParams();
      if (params?.lotCode) sp.set('lotCode', params.lotCode);
      if (params?.complexKey) sp.set('complexKey', params.complexKey);
      if (params?.limit) sp.set('limit', String(params.limit));
      const qs = sp.toString() ? `?${sp.toString()}` : '';
      return request<{ ok: boolean; benchmarks: any[] }>(`/api/ai/benchmarks${qs}`, {
        method: 'GET',
        skipCache: true,
      });
    },

    startOcrJob: (payload: { lotCode: string; documentId: string; forceReprocess?: boolean }) =>
      request<{ ok: boolean; job: any; isExisting?: boolean }>(`/api/ai/ocr/jobs`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getOcrJobs: (lotCode: string) =>
      request<{ ok: boolean; jobs: any[] }>(`/api/ai/ocr/jobs?lotCode=${encodeURIComponent(lotCode)}`, {
        method: 'GET',
        skipCache: true,
      }),

    getOcrJob: (jobId: string) =>
      request<{ ok: boolean; job: any }>(`/api/ai/ocr/jobs/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        skipCache: true,
      }),

    analyzeDduContract: (payload: { lotCode: string; ocrJobId?: string; forceReanalyze?: boolean }) =>
      request<{ ok: boolean; analysis: any }>(`/api/ai/legal-copilot/analyze`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getLegalAnalyses: (lotCode: string) =>
      request<{ ok: boolean; analyses: any[] }>(
        `/api/ai/legal-copilot/analyses?lotCode=${encodeURIComponent(lotCode)}`,
        {
          method: 'GET',
          skipCache: true,
        }
      ),

    verifyBuyerProof: (payload: {
      targetType: 'tier_request' | 'buyer_application';
      targetId: string;
      objectKey?: string;
      forceReanalyze?: boolean;
    }) =>
      request<{ ok: boolean; verification: any }>(`/api/ai/buyer-verify/run`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getBuyerVerifications: (targetId: string) =>
      request<{ ok: boolean; results: any[] }>(
        `/api/ai/buyer-verify/results?targetId=${encodeURIComponent(targetId)}`,
        {
          method: 'GET',
          skipCache: true,
        }
      ),

    syncEiszh: (payload?: { developerInn?: string; limitPerDeveloper?: number }) =>
      request<{ ok: boolean; result?: any; error?: string }>(`/api/ai/eiszh/sync`, {
        method: 'POST',
        body: JSON.stringify(payload || {}),
        skipCache: true,
      }),

    getEiszhProjects: (params?: { complexName?: string; developerInn?: string; region?: string; limit?: number }) => {
      const sp = new URLSearchParams();
      if (params?.complexName) sp.set('complexName', params.complexName);
      if (params?.developerInn) sp.set('developerInn', params.developerInn);
      if (params?.region) sp.set('region', params.region);
      if (params?.limit) sp.set('limit', String(params.limit));
      const qs = sp.toString() ? `?${sp.toString()}` : '';
      return request<{ ok: boolean; project?: any; projects?: any[] }>(`/api/ai/eiszh/projects${qs}`, {
        method: 'GET',
        skipCache: true,
      });
    },

    upsertEiszhProject: (payload: any) =>
      request<{ ok: boolean; project: any }>(`/api/ai/eiszh/projects/manual`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    estimateAvm: (payload: {
      lotCode?: string;
      complexName: string;
      developerName?: string;
      developerInn?: string;
      region: string;
      areaSqm: number;
      rooms?: number;
      floor?: number;
      totalFloors?: number;
      dduFullPriceRub: number;
      paidToDeveloperRub?: number;
      remainingDebtRub?: number;
      handoverQuarter?: string;
      familyMortgageEligible?: boolean;
      developerConsentFeeRub?: number;
      developerPriceTodayRub?: number;
      curatorOverrideBenchmarkSqmRub?: number;
      saveHistory?: boolean;
    }) =>
      request<{ ok: boolean; valuation: any }>(`/api/ai/avm/estimate`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getAvmHistory: (lotCode: string) =>
      request<{ ok: boolean; history: any[] }>(
        `/api/ai/avm/history?lotCode=${encodeURIComponent(lotCode)}`,
        {
          method: 'GET',
          skipCache: true,
        }
      ),

    runPhotoQa: (payload: { lotCode: string; photoUrls?: string[]; forceReprocess?: boolean }) =>
      request<{ ok: boolean; report: any }>(`/api/ai/packaging/photo-qa`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    enrichGeo: (payload: { lotCode?: string; address?: string; city?: string; lat?: number; lon?: number }) =>
      request<{ ok: boolean; geo: any }>(`/api/ai/packaging/geo-enrich`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    generateListingCopy: (payload: {
      lotCode: string;
      complexName: string;
      developerName?: string;
      region: string;
      district?: string;
      address?: string;
      areaSqm: number;
      rooms?: number | string;
      floor?: number;
      totalFloors?: number;
      handoverQuarter?: string;
      dduPriceRub: number;
      cashToSellerRub?: number;
      debtToDevRub?: number;
      todayDeveloperPriceRub?: number;
      buyerNetSavingsRub?: number;
      isNegotiable?: boolean;
      nearestMetroName?: string;
      nearestMetroDistanceKm?: number;
      nearestMetroWalkMinutes?: number;
      nearestMetroTransportMinutes?: number;
      infraTags?: string[];
      tone?: 'investor' | 'family' | 'balanced';
      forceReprocess?: boolean;
    }) =>
      request<{ ok: boolean; draft: any }>(`/api/ai/packaging/generate-copy`, {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getPackagingResults: (lotCode: string) =>
      request<{ ok: boolean; lotCode: string; photoQa?: any; geo?: any; copyDraft?: any }>(
        `/api/ai/packaging/results?lotCode=${encodeURIComponent(lotCode)}`,
        {
          method: 'GET',
          skipCache: true,
        }
      ),

    scanRadar: () =>
      request<{ ok: boolean; result: any }>('/api/ai/radar/scan', {
        method: 'POST',
        skipCache: true,
      }),

    ingestManualRadar: (payload: {
      originalTitle: string;
      originalUrl?: string;
      excerptRaw?: string;
      category?: string;
    }) =>
      request<{ ok: boolean; item: any }>('/api/ai/radar/manual', {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getRadarItems: (params?: { status?: string; category?: string; limit?: number }) => {
      const q = new URLSearchParams();
      if (params?.status) q.set('status', params.status);
      if (params?.category) q.set('category', params.category);
      if (params?.limit) q.set('limit', String(params.limit));
      const qs = q.toString() ? `?${q.toString()}` : '';
      return request<{ ok: boolean; items: any[] }>(`/api/ai/radar/items${qs}`, {
        method: 'GET',
        skipCache: true,
      });
    },

    updateRadarItem: (id: string, payload: { status?: string; reviewNotes?: string; complianceActionPlanRu?: string }) =>
      request<{ ok: boolean; item: any }>(`/api/ai/radar/items/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    generateRadarDraft: (id: string, payload?: { customAngleRu?: string; forceRegenerate?: boolean }) =>
      request<{ ok: boolean; article: any; usageTokens?: number; estimatedCostRub?: number; isCached?: boolean }>(
        `/api/ai/radar/items/${encodeURIComponent(id)}/generate-draft`,
        {
          method: 'POST',
          body: JSON.stringify(payload || {}),
          skipCache: true,
        }
      ),

    getJournalDrafts: (params?: { status?: string; limit?: number }) => {
      const q = new URLSearchParams();
      if (params?.status) q.set('status', params.status);
      if (params?.limit) q.set('limit', String(params.limit));
      const qs = q.toString() ? `?${q.toString()}` : '';
      return request<{ ok: boolean; drafts: any[] }>(`/api/ai/journal/drafts${qs}`, {
        method: 'GET',
        skipCache: true,
      });
    },

    updateJournalDraft: (
      id: string,
      payload: {
        titleRu?: string;
        subtitleRu?: string;
        markdownBodyRu?: string;
        telegramPostDraftRu?: string;
        newsletterSnippetRu?: string;
        status?: string;
        tagsRu?: string[];
      }
    ) =>
      request<{ ok: boolean; article: any }>(`/api/ai/journal/drafts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    // --- DomExit Journal Public & SEO Methods ---
    getPublicJournalArticles: (params?: { category?: string; limit?: number; cursor?: string }) => {
      const q = new URLSearchParams();
      if (params?.category) q.set('category', params.category);
      if (params?.limit) q.set('limit', String(params.limit));
      if (params?.cursor) q.set('cursor', params.cursor);
      const qs = q.toString() ? `?${q.toString()}` : '';
      return request<{ ok: boolean; items: any[]; nextCursor: string | null; hasMore: boolean }>(
        `/api/public/journal${qs}`,
        { method: 'GET', skipCache: true }
      );
    },

    getPublicJournalArticle: (slug: string, preview?: boolean) => {
      const q = preview ? '?preview=1' : '';
      return request<{
        ok: boolean;
        article: any;
        relatedArticles: any[];
        featuredLots: any[];
        isPreview?: boolean;
      }>(`/api/public/journal/${encodeURIComponent(slug)}${q}`, {
        method: 'GET',
        skipCache: true,
      });
    },

    createJournalArticle: (payload: any) =>
      request<{ ok: boolean; article: any }>('/api/ai/journal/articles', {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    validateJournalArticle: (id: string) =>
      request<{ ok: boolean; validation: { ready: boolean; blockers: string[]; warnings: string[] } }>(
        `/api/ai/journal/articles/${encodeURIComponent(id)}/validate`,
        { method: 'POST', skipCache: true }
      ),

    publishJournalArticle: (
      id: string,
      payload?: { publishToTelegram?: boolean; telegramDryRun?: boolean; forceTelegramRepost?: boolean }
    ) =>
      request<{
        ok: boolean;
        article: any;
        telegramSent: boolean;
        telegramDryRun?: boolean;
        telegramMessagePreview?: string;
        telegramNotice?: string;
        warnings?: string[];
      }>(`/api/ai/journal/articles/${encodeURIComponent(id)}/publish`, {
        method: 'POST',
        body: JSON.stringify(payload || {}),
        skipCache: true,
      }),

    unpublishJournalArticle: (id: string) =>
      request<{ ok: boolean; article: any }>(
        `/api/ai/journal/articles/${encodeURIComponent(id)}/unpublish`,
        { method: 'POST', skipCache: true }
      ),

    deleteJournalArticle: (id: string) =>
      request<{ ok: boolean; deleted: string }>(
        `/api/ai/journal/articles/${encodeURIComponent(id)}`,
        { method: 'DELETE', skipCache: true }
      ),

    // --- DomExit AI Concierge & RAG Methods ---
    rebuildRagIndex: () =>
      request<{
        ok: boolean;
        meta: {
          chunksCount: number;
          embeddedNewCount: number;
          reusedCachedCount: number;
          compressedSizeKb: number;
          sourcesBreakdown: Record<string, number>;
          lastIndexedAt: string;
        };
      }>('/api/ai/rag/reindex', { method: 'POST', skipCache: true }),

    sendConciergeMessage: (payload: { messageText: string; sessionId?: string; anonymousId?: string }) =>
      request<{
        ok: boolean;
        sessionId: string;
        replyRu: string;
        citations: Array<{ title: string; url: string; sourceType: string }>;
        matchedLots: any[];
        suggestedBuyBox: Record<string, any> | null;
        shouldOfferHandoff: boolean;
        remainingDailyQuota: number;
      }>('/api/ai/concierge/chat', {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getConciergeSession: (sessionId: string) =>
      request<{ ok: boolean; session: any }>(`/api/ai/concierge/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        skipCache: true,
      }),

    applyConciergeBuyBox: (sessionId: string) =>
      request<{ ok: boolean; buyBox: any }>(
        `/api/ai/concierge/sessions/${encodeURIComponent(sessionId)}/apply-buybox`,
        { method: 'POST', skipCache: true }
      ),

    requestConciergeHandoff: (sessionId: string, payload?: { contactNote?: string }) =>
      request<{ ok: boolean; handoffSummaryRu: string }>(
        `/api/ai/concierge/sessions/${encodeURIComponent(sessionId)}/handoff`,
        {
          method: 'POST',
          body: JSON.stringify(payload || {}),
          skipCache: true,
        }
      ),

    getConciergeHandoffs: () =>
      request<{ ok: boolean; handoffs: any[] }>('/api/ai/concierge/handoffs', {
        method: 'GET',
        skipCache: true,
      }),

    resolveConciergeHandoff: (sessionId: string) =>
      request<{ ok: boolean }>(`/api/ai/concierge/handoffs/${encodeURIComponent(sessionId)}`, {
        method: 'PATCH',
        skipCache: true,
      }),

    // --- 1-Click KYC/KYB & Legal Core Methods ---
    runKycCheck: (payload: {
      lotCode?: string;
      subjectType: 'individual' | 'legal_entity';
      fio?: string;
      birthDate?: string;
      passportSeries?: string;
      passportNumber?: string;
      inn?: string;
      ogrn?: string;
      companyName?: string;
      regionCode?: string;
      forceRefresh?: boolean;
      provider?: string;
    }) =>
      request<{
        ok: boolean;
        record?: any;
        hintRu?: string;
        configured?: boolean;
        provider?: string;
      }>('/api/ai/kyc/check', {
        method: 'POST',
        body: JSON.stringify(payload),
        skipCache: true,
      }),

    getKycHistory: (lotCode?: string) =>
      request<{ ok: boolean; records: any[] }>(
        `/api/ai/kyc/history${lotCode ? `?lotCode=${encodeURIComponent(lotCode)}` : ''}`,
        { method: 'GET', skipCache: true }
      ),

    getKycProtocolUrl: (checkId: string) =>
      request<{ ok: boolean; checkId: string; protocolS3Key: string; downloadUrl: string | null }>(
        `/api/ai/kyc/protocol/${encodeURIComponent(checkId)}`,
        { method: 'GET', skipCache: true }
      ),

    exportDataLensSnapshots: () =>
      request<{ ok: boolean; meta: any }>('/api/ai/datalens/export', {
        method: 'POST',
        skipCache: true,
      }),

    getDataLensMeta: () =>
      request<{ ok: boolean; meta: any }>('/api/ai/datalens/meta', {
        method: 'GET',
        skipCache: true,
      }),

    getLegalCoreHealth: () =>
      request<{ ok: boolean; health: any }>('/api/legal-core/v1/health', {
        method: 'GET',
        skipCache: true,
      }),
  },
};
