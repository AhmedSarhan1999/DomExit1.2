/**
 * Unified Deal Financials Calculation Engine (Single Source of Truth)
 * Shared across matching endpoints, closing wizard, and client portal archives.
 */

export interface DealFinancialSummary {
  settlementAmountRub: number;
  commissionBaseRub: number;
  platformFeePercent: number;
  platformFeeRub: number;
  totalEscrowDepositRub: number;
  sellerPayoutRub: number;
  sellerFeePercent: number;
  developerConsentFeeRub: number;
  netPlatformRevenueRub: number;
}

export function calculateDealFinancials(deal?: any, lot?: any): DealFinancialSummary {
  // 1. Settlement Amount: the agreed net cash payout to the seller
  const settlementAmountRub = Number(
    deal?.settlementAmountRub ??
    deal?.sellerReturnRub ??
    lot?.cashPaidBySeller ??
    deal?.agreedPriceRub ??
    0
  );

  // 2. Commission Base: unified base for platform fee (defaults to settlementAmountRub)
  const commissionBaseRub = Number(
    deal?.commissionBaseRub ??
    settlementAmountRub
  );

  // 3. Platform Fee: exactly 2.5% of the commissionBaseRub
  const platformFeePercent = Number(
    deal?.commissionPercent ??
    2.5
  );

  const platformFeeRub = Number(
    deal?.escrowWorkflow?.platformFeeRub ??
    Math.round(commissionBaseRub * (platformFeePercent / 100))
  );

  // 4. Total Escrow Deposit required from the buyer: settlement + platform fee
  const totalEscrowDepositRub = Number(
    deal?.escrowWorkflow?.depositedAmountRub ??
    (settlementAmountRub + platformFeeRub)
  );

  // 5. Developer Consent Fee (if any)
  const developerConsentFeeRub = Number(
    deal?.developerConsentFeeRub ??
    lot?.developerConsentFeeRub ??
    0
  );

  // 6. Net Platform Revenue after developer consent fee
  const netPlatformRevenueRub = platformFeeRub - developerConsentFeeRub;

  return {
    settlementAmountRub,
    commissionBaseRub,
    platformFeePercent,
    platformFeeRub,
    totalEscrowDepositRub,
    sellerPayoutRub: settlementAmountRub,
    sellerFeePercent: 0,
    developerConsentFeeRub,
    netPlatformRevenueRub,
  };
}
