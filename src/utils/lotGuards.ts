/**
 * Canonical guard rejecting stray document metadata (`doc-*`) or empty stub records
 * from ever appearing as property lots in public catalogs or admin selectors.
 */
export function isValidLotRecord(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const id = String(item.id ?? '').trim();
  const lotCode = String(item.lotCode ?? item.code ?? '').trim();
  if (!lotCode) return false;
  if (id.toLowerCase().startsWith('doc-') || lotCode.toLowerCase().startsWith('doc-')) {
    return false;
  }
  return true;
}

export function safeLower(val: unknown): string {
  return String(val ?? '').trim().toLowerCase();
}

export function finiteNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}
