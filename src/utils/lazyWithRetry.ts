import React, { ComponentType } from 'react';

const RETRY_DELAY_MS = 600;
export const CHUNK_RELOAD_STORAGE_KEY = 'domexit_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /dynamically imported module|failed to fetch dynamically imported module|loading chunk|loading css chunk|importing a module script failed/i.test(
    msg
  );
}

export function attemptChunkReloadOnce(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const lastReloadRaw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
    const now = Date.now();
    if (!Number.isFinite(lastReloadAt) || now - lastReloadAt > CHUNK_RELOAD_COOLDOWN_MS) {
      window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
      window.location.reload();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Wraps React.lazy dynamic imports with a single automatic retry after 600ms
 * and a single sessionStorage-guarded page reload on chunk/module load errors.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  retryDelayMs = RETRY_DELAY_MS
): React.LazyExoticComponent<T> {
  return React.lazy(async () => {
    try {
      return await importer();
    } catch (firstErr) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      try {
        return await importer();
      } catch (secondErr) {
        if (isChunkLoadError(secondErr) && attemptChunkReloadOnce()) {
          return new Promise<{ default: T }>(() => {});
        }
        throw firstErr;
      }
    }
  });
}
