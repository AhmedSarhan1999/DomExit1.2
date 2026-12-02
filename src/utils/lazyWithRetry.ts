import React, { ComponentType } from 'react';

const RETRY_DELAY_MS = 600;

/**
 * Wraps React.lazy dynamic imports with a single automatic retry after 600ms
 * to absorb transient CDN/network hiccups before delegating to AppErrorBoundary.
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
      return importer().catch(() => {
        throw firstErr;
      });
    }
  });
}
