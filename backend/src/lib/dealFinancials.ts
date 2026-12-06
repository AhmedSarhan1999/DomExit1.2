/**
 * Unified Deal Financials Calculation Engine (Single Source of Truth)
 * Shared across matching endpoints, closing wizard, and client portal archives.
 */

export interface DealFinancialSummary {
  settlementAmountRub: number;
  sellerCashRub: number;
  commissionBaseRub: number;
  platformFeePercent: number;
  platformFeeRub: number;
  totalEscrowDepositRub: number;
  depositedAmountRub: number;
  sellerPayoutRub: number;
  sellerFeePercent: number;
  developerConsentFeeRub: number;
  netPlatformRevenueRub: number;
}

function positiveFinite(val: unknown): number | undefined {
  if (val === null || val === undefined || val === '') return undefined;
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function nonNegativeFinite(val: unknown): number | undefined {
  if (val === null || val === undefined || val === '') return undefined;
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

export function calculateDealFinancials(deal?: any, lot?: any): DealFinancialSummary {
  // 1. Settlement Amount / Seller Cash: single source of truth derived from Lot's economic fields first
  const settlementAmountRub =
    positiveFinite(lot?.cashPaidBySeller) ??
    positiveFinite(lot?.sellerReturnRub) ??
    positiveFinite(deal?.sellerCashRub) ??
    positiveFinite(deal?.settlementAmountRub) ??
    positiveFinite(deal?.sellerReturnRub) ??
    positiveFinite(deal?.agreedPriceRub) ??
    0;

  // 2. Commission Base: always unified with seller cash payout
  const commissionBaseRub = settlementAmountRub;

  // 3. Platform Fee: 2.5% of commissionBaseRub (never trust stale stored platformFeeRub)
  const platformFeePercent = positiveFinite(deal?.commissionPercent) ?? 2.5;
  const platformFeeRub = Math.round(commissionBaseRub * (platformFeePercent / 100));

  // 4. Total Escrow Deposit required from buyer: settlement + platform fee (never trust stale stored depositedAmountRub)
  const totalEscrowDepositRub = settlementAmountRub + platformFeeRub;

  // 5. Developer Consent Fee (if any)
  const developerConsentFeeRub =
    nonNegativeFinite(lot?.developerConsentFeeRub) ??
    nonNegativeFinite(deal?.developerConsentFeeRub) ??
    0;

  // 6. Net Platform Revenue after developer consent fee
  const netPlatformRevenueRub = platformFeeRub - developerConsentFeeRub;

  return {
    settlementAmountRub,
    sellerCashRub: settlementAmountRub,
    commissionBaseRub,
    platformFeePercent,
    platformFeeRub,
    totalEscrowDepositRub,
    depositedAmountRub: totalEscrowDepositRub,
    sellerPayoutRub: settlementAmountRub,
    sellerFeePercent: 0,
    developerConsentFeeRub,
    netPlatformRevenueRub,
  };
}
