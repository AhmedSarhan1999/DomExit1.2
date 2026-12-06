/**
 * Canonical guard rejecting stray document metadata (`doc-*`) or empty stub records
 * from ever appearing as property lots in public catalogs or admin selectors.
 */
export function isTestNoiseLot(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const lc = String(item.lotCode ?? item.code ?? '').trim();
  if (/^U-TEMP/i.test(lc)) return true;
  const textBlob = `${item.complexName || ''} ${item.developer || item.developerName || ''} ${item.lotTitle || ''}`.toLowerCase();
  if (/(qa\s*тест|тест\s*раунд)/i.test(textBlob)) return true;

  // Prefer server-computed placeholder flag on public DTOs where seller financials are stripped
  if (typeof item.isPlaceholder === 'boolean') {
    return item.isPlaceholder;
  }

  // If seller financial fields were stripped from a public payload, do not treat the lot as noise
  const hasSellerFinancialKeys =
    item.dduContractPrice !== undefined || item.cashPaidBySeller !== undefined;
  if (!hasSellerFinancialKeys) {
    return false;
  }

  const ddu = Number(item.dduContractPrice || 0);
  const cash = Number(item.cashPaidBySeller || 0);
  if (ddu <= 0 && cash <= 0) return true;
  return false;
}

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
