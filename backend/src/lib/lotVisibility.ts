/**
 * Public lot visibility & canary filtering helpers (P1-11).
 */

export const CANARY_LOT_CODES = new Set<string>(['U-72226']);

export function isCanaryLot(lotCode: string | null | undefined): boolean {
  const normalized = String(lotCode || '').trim().toUpperCase();
  if (!normalized) return false;
  return CANARY_LOT_CODES.has(normalized);
}

export function isPubliclyVisibleLot(lot: Record<string, any> | null | undefined): boolean {
  if (!lot || typeof lot !== 'object') return false;
  if (isCanaryLot(lot.lotCode) || isCanaryLot(lot.code) || isCanaryLot(lot.id)) {
    return false;
  }
  return lot.status === 'available' && lot.isPublished === true;
}
