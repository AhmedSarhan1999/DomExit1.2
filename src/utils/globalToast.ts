export type GlobalToastType = 'error' | 'success' | 'info' | 'warning';

export interface GlobalToastPayload {
  id: string;
  type: GlobalToastType;
  message: string;
  details?: string[];
  code?: string;
  requestId?: string;
  status?: number;
  durationMs: number;
}

export const GLOBAL_TOAST_EVENT = 'domexit:global-toast';

export function formatWaitTimeRu(totalSec: number): string {
  const sec = Math.max(1, Math.ceil(totalSec));
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins > 0 && remSec > 0) {
    return `${mins} мин. ${remSec} сек.`;
  }
  if (mins > 0) {
    return `${mins} мин.`;
  }
  return `${remSec} сек.`;
}

function humanizeStatusCodeRu(status?: number): string {
  switch (status) {
    case 401:
      return 'Требуется авторизация (401). Пожалуйста, войдите в систему повторно.';
    case 403:
      return 'Доступ запрещён (403). У вас недостаточно прав для этого действия.';
    case 404:
      return 'Запрошенная запись или маршрут не найдены (404).';
    case 429:
      return 'Превышен лимит запросов (429). Повторите попытку позже.';
    case 500:
      return 'Внутренняя ошибка сервера (500). Повторите попытку позже.';
    case 502:
      return 'Внешний сервис временно недоступен или отклонил запрос (502 Bad Gateway).';
    case 504:
      return 'Превышено время ожидания шлюза (504 Gateway Timeout).';
    case 408:
      return 'Превышено время ожидания ответа от сервера (Timeout).';
    case 0:
      return 'Ошибка сетевого соединения. Проверьте подключение к интернету.';
    default:
      return '';
  }
}

/**
 * Extracts a human-readable Russian error message from any ApiError, Error, or API JSON response.
 */
export function extractApiErrorMessage(err: any, fallbackRu = 'Произошла ошибка при выполнении запроса'): string {
  if (!err) return fallbackRu;

  if (typeof err === 'string') {
    return err.trim() || fallbackRu;
  }

  const status: number | undefined =
    typeof err.status === 'number'
      ? err.status
      : typeof err.statusCode === 'number'
      ? err.statusCode
      : typeof err.response?.status === 'number'
      ? err.response.status
      : undefined;

  const data = err.data ?? err.response?.data ?? (typeof err === 'object' && ('error' in err || 'message' in err || 'blockers' in err) ? err : undefined);

  const retryAfterSecRaw =
    err.retryAfterSec ??
    data?.retryAfterSec ??
    data?.retryAfter;
  const retryAfterSec =
    retryAfterSecRaw !== undefined && Number.isFinite(Number(retryAfterSecRaw)) && Number(retryAfterSecRaw) > 0
      ? Number(retryAfterSecRaw)
      : undefined;

  // For 429, prioritize explicit countdown message without double periods (e.g. "сек..")
  if (status === 429) {
    const serverMsg = String(data?.message || data?.error || '').trim().replace(/\.+$/, '');
    if (retryAfterSec !== undefined) {
      const waitText = formatWaitTimeRu(retryAfterSec);
      const rawServerMsg = String(data?.message || data?.error || '').trim();
      if (rawServerMsg && (rawServerMsg.includes('Повторите') || rawServerMsg.includes('через'))) {
        return rawServerMsg.replace(/\.\.$/, '.');
      }
      return serverMsg
        ? `${serverMsg}. Повторите через ${waitText}`
        : `Превышен лимит запросов. Повторите через ${waitText}`;
    }
    if (serverMsg) return `${serverMsg}.`;
    return humanizeStatusCodeRu(429);
  }

  // Extract main text in strict order: data.message -> data.error -> err.message
  let baseMessage =
    (typeof data?.message === 'string' && data.message.trim()) ||
    (typeof data?.error === 'string' && data.error.trim()) ||
    (typeof err.message === 'string' && err.message.trim() && !err.message.startsWith('HTTP ') ? err.message.trim() : '') ||
    '';

  // Extract missingRequirements / blockers / details list if present
  const listItems: string[] = [];
  if (Array.isArray(data?.missingRequirements) && data.missingRequirements.length > 0) {
    for (const req of data.missingRequirements) {
      if (typeof req === 'string' && req.trim()) listItems.push(req.trim());
    }
  }
  if (Array.isArray(data?.blockers) && data.blockers.length > 0) {
    for (const blk of data.blockers) {
      if (typeof blk === 'string' && blk.trim() && !listItems.includes(blk.trim())) {
        listItems.push(blk.trim());
      }
    }
  }

  if (listItems.length > 0) {
    const joined = listItems.join('; ');
    if (!baseMessage) {
      baseMessage = joined;
    } else if (!baseMessage.includes(listItems[0])) {
      baseMessage = `${baseMessage}: ${joined}`;
    }
  }

  if (!baseMessage) {
    const statusText = humanizeStatusCodeRu(status);
    if (statusText) return statusText;
    if (typeof err.message === 'string' && err.message.trim()) {
      return err.message.trim();
    }
    return fallbackRu;
  }

  // Avoid generic raw HTTP prefix without context
  if (/^HTTP \d{3}/.test(baseMessage) && status) {
    const translated = humanizeStatusCodeRu(status);
    if (translated) return translated;
  }

  return baseMessage;
}

function dispatchToast(payload: Omit<GlobalToastPayload, 'id'>): void {
  if (typeof window === 'undefined') return;
  const fullPayload: GlobalToastPayload = {
    ...payload,
    id: `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  };
  window.dispatchEvent(new CustomEvent<GlobalToastPayload>(GLOBAL_TOAST_EVENT, { detail: fullPayload }));
}

export function showErrorToast(err: any, fallbackRu?: string): string {
  const message = extractApiErrorMessage(err, fallbackRu);
  const status = typeof err?.status === 'number' ? err.status : undefined;
  const code = err?.code || err?.data?.code || err?.data?.errorCode;
  const requestId = err?.requestId || err?.data?.requestId;
  const suppressTransportMeta = status === 429;
  dispatchToast({
    type: 'error',
    message,
    code: !suppressTransportMeta && typeof code === 'string' ? code : undefined,
    requestId: !suppressTransportMeta && typeof requestId === 'string' ? requestId : undefined,
    status: suppressTransportMeta ? undefined : status,
    durationMs: 8500,
  });
  return message;
}

export function showSuccessToast(message: string, durationMs = 5000): void {
  if (!message) return;
  dispatchToast({
    type: 'success',
    message,
    durationMs,
  });
}

export function showInfoToast(message: string, durationMs = 5000): void {
  if (!message) return;
  dispatchToast({
    type: 'info',
    message,
    durationMs,
  });
}
