/**
 * Server-side Deal Closing Gates & Legal Audit Index Computation (`BUG-064, 065, 231, 239, 329`).
 */

import { UserProfile } from '../types.js';
import { isDealTerminalClosed } from './stateMachine.js';
import { stripHtmlTagsPlain, validateAndSanitizeClosingBankDetails } from './validationAndGuards.js';
import { hasEmployeeModuleAccess } from './rbac.js';

export interface ClosingGateFailure {
  ok: false;
  statusCode: number;
  code: string;
  error: string;
}

export interface ClosingGateSuccess {
  ok: true;
  pepSummary: {
    buyerNdaSigned: boolean;
    buyerOfferSigned: boolean;
    sellerConsentSigned: boolean;
    signedCount: number;
  };
  legalClearance: {
    fsspClear: boolean;
    efrsbClear: boolean;
    platformFeeConfirmed: boolean;
  };
}

export type ClosingGateResult = ClosingGateFailure | ClosingGateSuccess;

export function getClosingStepOrder(step?: string | number | null): number {
  if (typeof step === 'number' && Number.isFinite(step)) {
    const n = Math.trunc(step);
    if (n >= 1 && n <= 6) return n;
  }
  const s = String(step ?? '').trim();
  if (/^[1-6]$/.test(s)) return Number(s);
  if (s === 'pep_reservation' || s === 'curator_review') return 1;
  if (s === 'developer_consent') return 2;
  if (s === 'notary_and_sbr' || s === 'bank_escrow_deposit') return 3;
  if (s === 'rosreestr_filing' || s === 'signing_photos') return 4;
  if (s === 'egrn_and_payout' || s === 'bank_funds_release') return 5;
  if (s === 'platform_fee_and_close' || s === 'deal_finalized') return 6;
  return 1;
}

const VALID_CLOSING_STEP_VALUES = new Set<string>([
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  'pep_reservation',
  'curator_review',
  'developer_consent',
  'notary_and_sbr',
  'bank_escrow_deposit',
  'rosreestr_filing',
  'signing_photos',
  'egrn_and_payout',
  'bank_funds_release',
  'platform_fee_and_close',
  'deal_finalized',
  'deal_cancelled',
]);

function isValidClosingStepValue(step: unknown): boolean {
  if (step === undefined || step === null || step === '') return true;
  if (typeof step === 'number') return Number.isInteger(step) && step >= 1 && step <= 6;
  if (typeof step === 'string') return VALID_CLOSING_STEP_VALUES.has(step.trim());
  return false;
}

const NDA_TYPES = new Set(['nda_viewing_act', 'buyer_nda']);
const OFFER_TYPES = new Set(['buyer_reservation_terms', 'buyer_offer', 'application_offer', 'cession_preliminary']);
const SELLER_CONSENT_TYPES = new Set(['seller_exclusive_consent', 'seller_consent', 'agency_agreement']);

export async function fetchLotPepSignatures(
  ydb: any,
  lotCode: string,
  dealId?: string,
  buyerId?: string,
  sellerId?: string
): Promise<any[]> {
  const targetLot = String(lotCode || '').trim().toUpperCase();
  const targetDeal = String(dealId || '').trim();

  if (!ydb.isV2TablesEnabled()) {
    const all = (await ydb.scanAll('pep_signatures', 500).catch(() => [])) || [];
    return all;
  }

  const queries: Array<Promise<any[]>> = [];
  if (targetLot) {
    queries.push(
      ydb
        .queryAllByIndex({
          tableName: 'pep_signatures',
          indexName: 'dealId-signedAt-index',
          hashKey: 'dealId',
          hashValue: targetLot,
          limit: 100,
        })
        .catch(() => [])
    );
  }
  if (targetDeal && targetDeal.toUpperCase() !== targetLot) {
    queries.push(
      ydb
        .queryAllByIndex({
          tableName: 'pep_signatures',
          indexName: 'dealId-signedAt-index',
          hashKey: 'dealId',
          hashValue: targetDeal,
          limit: 100,
        })
        .catch(() => [])
    );
  }
  if (buyerId) {
    queries.push(
      ydb
        .queryAllByIndex({
          tableName: 'pep_signatures',
          indexName: 'userId-signedAt-index',
          hashKey: 'userId',
          hashValue: String(buyerId),
          limit: 100,
        })
        .catch(() => [])
    );
  }
  if (sellerId && sellerId !== buyerId) {
    queries.push(
      ydb
        .queryAllByIndex({
          tableName: 'pep_signatures',
          indexName: 'userId-signedAt-index',
          hashKey: 'userId',
          hashValue: String(sellerId),
          limit: 100,
        })
        .catch(() => [])
    );
  }

  const chunks = await Promise.all(queries);
  const dedup = new Map<string, any>();
  for (const sig of chunks.flat()) {
    if (sig && sig.id) {
      dedup.set(String(sig.id), sig);
    }
  }
  return Array.from(dedup.values());
}

const PLATFORM_FEE_DOC_CATEGORIES = new Set([
  'platform_fee_receipt',
  'commission_receipt',
  'platform_fee_confirmation',
  'fee_payment_proof',
]);

async function deriveLegalAuditClearance(
  ydb: any,
  lot?: Record<string, any> | null,
  existingDeal?: Record<string, any> | null
): Promise<{ fsspClear: boolean; efrsbClear: boolean; platformFeeConfirmed: boolean }> {
  const radarArr: any[] = Array.isArray(lot?.legalRadarChecks) ? lot!.legalRadarChecks : [];
  const radarMap = new Map<string, any>();
  for (const rc of radarArr) {
    const key = String(rc?.registryId || rc?.registry || '').trim().toLowerCase();
    if (key) radarMap.set(key, rc);
  }
  const isCleanStatus = (status: unknown) =>
    ['clean', 'clear', 'attention', 'warning'].includes(String(status || '').trim().toLowerCase());
  const isCriticalStatus = (status: unknown) =>
    ['critical', 'risk', 'critical_risk'].includes(String(status || '').trim().toLowerCase());

  const axesArr: any[] = Array.isArray(lot?.legalAuditAxes) ? lot!.legalAuditAxes : [];
  const bankruptcyAxis = axesArr.find((a) => a?.id === 'bankruptcy_debts');
  const hasCriticalBankruptcyAxis = bankruptcyAxis?.status === 'critical_risk';

  const fsspEntry = radarMap.get('fssp');
  const efrsbEntry = radarMap.get('fedresurs') || radarMap.get('efrsb');

  const passportFsspClean =
    lot?.legalPassport && typeof lot.legalPassport === 'object'
      ? isCleanStatus(lot.legalPassport.fsspStatus)
      : false;
  const passportEfrsbClean =
    lot?.legalPassport && typeof lot.legalPassport === 'object'
      ? isCleanStatus(lot.legalPassport.efrsbStatus)
      : false;

  const fsspClear =
    !hasCriticalBankruptcyAxis &&
    (fsspEntry
      ? isCleanStatus(fsspEntry.status) && !isCriticalStatus(fsspEntry.status)
      : passportFsspClean);

  const efrsbClear =
    !hasCriticalBankruptcyAxis &&
    (efrsbEntry
      ? isCleanStatus(efrsbEntry.status) && !isCriticalStatus(efrsbEntry.status)
      : passportEfrsbClean);

  let platformFeeConfirmed = Boolean(
    lot?.platformFeeConfirmed === true ||
      lot?.legalPassport?.platformFeeConfirmed === true ||
      existingDeal?.escrowWorkflow?.platformFeeReceiptDocKey ||
      existingDeal?.escrowWorkflow?.commissionReceiptDocKey
  );

  if (!platformFeeConfirmed && ydb) {
    const targetLotCode = String(lot?.lotCode || existingDeal?.lotCode || '').trim().toUpperCase();
    if (targetLotCode) {
      try {
        const lotDocs = ydb.isV2TablesEnabled?.()
          ? await ydb.queryAllByIndex({
              tableName: 'documents_vault',
              indexName: 'lotId-uploadedAt-index',
              hashKey: 'lotId',
              hashValue: targetLotCode,
              limit: 100,
            })
          : ((await ydb.scanAll('documents_vault', 300)) || []).filter(
              (d: any) => String(d?.lotCode || d?.lotId || '').trim().toUpperCase() === targetLotCode
            );

        platformFeeConfirmed = (lotDocs || []).some((d: any) => {
          const cat = String(d?.docCategory || d?.category || '').trim().toLowerCase();
          const status = String(d?.status || d?.moderationStatus || '').trim().toLowerCase();
          const isApproved =
            d?.isApproved === true ||
            status === 'approved' ||
            status === 'verified' ||
            status === 'confirmed';
          return PLATFORM_FEE_DOC_CATEGORIES.has(cat) && isApproved;
        });
      } catch {
        // non-fatal
      }
    }
  }

  return { fsspClear, efrsbClear, platformFeeConfirmed };
}

export async function verifyClosingGates(params: {
  ydb: any;
  existingDeal: Record<string, any>;
  nextDeal: Record<string, any>;
  lot?: Record<string, any> | null;
  authUser?: UserProfile | null;
  isFinalize?: boolean;
}): Promise<ClosingGateResult> {
  const { ydb, existingDeal, nextDeal, lot, authUser, isFinalize = false } = params;

  // 1. Read-only lock on already closed deals (BUG-239)
  if (isDealTerminalClosed(existingDeal)) {
    return {
      ok: false,
      statusCode: 409,
      code: 'DEAL_ALREADY_CLOSED',
      error: 'Сделка уже закрыта и переведена в архив (режим «Только чтение»). Повторная модификация запрещена.',
    };
  }

  const canMutatePlatformFee = Boolean(
    authUser &&
      (authUser.role === 'owner' ||
        authUser.role === 'admin' ||
        (authUser.role === 'employee' && hasEmployeeModuleAccess(authUser, 'closing')))
  );

  // 1b. Reject manual client mutation of server-derived legal audit fields (P1-5)
  // platformFeeConfirmed may be mutated by owner or employee with closing permissions.
  if (!isFinalize) {
    const forbiddenMutations: string[] = [];
    if (Boolean(nextDeal.fsspClear) !== Boolean(existingDeal.fsspClear)) {
      forbiddenMutations.push('fsspClear');
    }
    if (Boolean(nextDeal.efrsbClear) !== Boolean(existingDeal.efrsbClear)) {
      forbiddenMutations.push('efrsbClear');
    }
    const prevFee =
      existingDeal.platformFeeConfirmed === true ||
      existingDeal.escrowWorkflow?.platformFeeConfirmed === true;
    const nextFee =
      nextDeal.platformFeeConfirmed === true ||
      nextDeal.escrowWorkflow?.platformFeeConfirmed === true;
    if (nextFee !== prevFee && !canMutatePlatformFee) {
      forbiddenMutations.push('platformFeeConfirmed');
    }
    if (forbiddenMutations.length > 0) {
      return {
        ok: false,
        statusCode: 403,
        code: 'FORBIDDEN_FIELD_MUTATION',
        error: `Ручное изменение полей юридического аудита запрещено (${forbiddenMutations.join(', ')}).`,
      };
    }
  }

  const nextEw = nextDeal.escrowWorkflow || existingDeal.escrowWorkflow || {};
  if (!isFinalize && (!isValidClosingStepValue(nextEw.step) || !isValidClosingStepValue(nextDeal.closingStep))) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_CLOSING_STEP',
      error: 'Некорректное значение этапа закрытия сделки (closingStep / escrowWorkflow.step).',
    };
  }

  // 1c. Sanitize KUVD fields and validate bank details before advancing closingStep
  const kuvdKeys = ['rosreestrKuvdNumber', 'kuvd', 'kuvdNumber', 'rosreestrKuvd'] as const;
  for (const targetObj of [nextDeal, nextDeal.escrowWorkflow]) {
    if (!targetObj || typeof targetObj !== 'object') continue;
    for (const kField of kuvdKeys) {
      const val = targetObj[kField];
      if (typeof val === 'string' && val.length > 0) {
        const clean = stripHtmlTagsPlain(val, 120);
        if (!clean) {
          return {
            ok: false,
            statusCode: 400,
            code: 'BAD_REQUEST',
            error: 'Некорректный номер КУВД: значение пустое после очистки HTML-тегов',
          };
        }
        targetObj[kField] = clean;
      }
    }
  }

  const prevStepNum = Math.max(
    getClosingStepOrder(existingDeal?.escrowWorkflow?.step),
    getClosingStepOrder(existingDeal?.closingStep)
  );
  const nextEwStepNum = getClosingStepOrder(nextEw.step);
  const nextClosingStepNum =
    nextDeal.closingStep !== undefined && nextDeal.closingStep !== null && nextDeal.closingStep !== ''
      ? getClosingStepOrder(nextDeal.closingStep)
      : 1;
  const nextStepNum = isFinalize ? 6 : Math.max(nextEwStepNum, nextClosingStepNum);
  const nextStatus = String(nextDeal.status || existingDeal.status || '').trim();
  const nextStage = String(nextDeal.stage || existingDeal.stage || '').trim();

  const attemptsFinalStage =
    isFinalize ||
    nextClosingStepNum >= 6 ||
    nextStage === 'completed' ||
    nextStatus === 'closed' ||
    nextStatus === 'completed' ||
    nextStatus === 'payout_completed' ||
    nextStatus === 'registered_rosreestr' ||
    nextEw.step === 'platform_fee_and_close' ||
    nextEw.step === 'deal_finalized' ||
    nextDeal.closingStep === 'platform_fee_and_close' ||
    nextDeal.closingStep === 'deal_finalized';

  const isCancellingDeal =
    nextEw.step === 'deal_cancelled' || nextDeal.closingStep === 'deal_cancelled';

  if (!isCancellingDeal) {
    const bankCheckKeys = [
      'bik',
      'bankBik',
      'escrowBankBik',
      'sellerBik',
      'sellerBankBik',
      'escrowAccountNumber',
      'bankAccount',
      'bankAccountNumber',
      'accountNumber',
      'sbrAccountNumber',
      'settlementAccount',
      'sellerBankAccount',
      'correspondentAccount',
    ] as const;

    const hasBankFieldChange = (a: any, b: any): boolean => {
      for (const k of bankCheckKeys) {
        if ((a?.[k] ?? undefined) !== (b?.[k] ?? undefined)) return true;
      }
      return false;
    };

    const shouldValidateBankDetails =
      nextStepNum >= 4 ||
      attemptsFinalStage ||
      hasBankFieldChange(nextDeal, existingDeal) ||
      hasBankFieldChange(nextDeal.escrowWorkflow, existingDeal.escrowWorkflow) ||
      hasBankFieldChange(nextDeal.bankDetails, existingDeal.bankDetails) ||
      hasBankFieldChange(nextDeal.bankRequisites, existingDeal.bankRequisites);

    if (shouldValidateBankDetails) {
      const bankCheck = validateAndSanitizeClosingBankDetails(nextDeal);
      if (!bankCheck.valid) {
        return {
          ok: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: bankCheck.error || 'Некорректные банковские реквизиты',
        };
      }
      if (bankCheck.sanitizedPayload) {
        const sp = bankCheck.sanitizedPayload;
        if (sp.bankName !== undefined) nextDeal.bankName = sp.bankName;
        for (const k of [...bankCheckKeys, ...kuvdKeys]) {
          if (sp[k] !== undefined) nextDeal[k] = sp[k];
        }
        if (nextDeal.escrowWorkflow && sp.escrowWorkflow) {
          if (sp.escrowWorkflow.bankName !== undefined) {
            nextDeal.escrowWorkflow.bankName = sp.escrowWorkflow.bankName;
          }
          for (const k of [...bankCheckKeys, ...kuvdKeys]) {
            if (sp.escrowWorkflow[k] !== undefined) {
              nextDeal.escrowWorkflow[k] = sp.escrowWorkflow[k];
            }
          }
        }
        if (nextDeal.bankDetails && sp.bankDetails) {
          nextDeal.bankDetails = sp.bankDetails;
        }
        if (nextDeal.bankRequisites && sp.bankRequisites) {
          nextDeal.bankRequisites = sp.bankRequisites;
        }
      }
    }
  }

  const attemptsAdvancePastStep1 =
    attemptsFinalStage ||
    (nextEw.step !== 'deal_cancelled' && nextDeal.closingStep !== 'deal_cancelled' && nextStepNum >= 2);

  const targetLotCode = String(nextDeal.lotCode || existingDeal.lotCode || lot?.lotCode || '')
    .trim()
    .toUpperCase();
  const resolvedLot =
    lot ||
    (targetLotCode
      ? await ydb.getItem('lots', targetLotCode).catch(() => null)
      : null);

  const existingBuyerIds = [existingDeal.buyerId, existingDeal.buyerUserId]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  const fallbackBuyerIds =
    existingBuyerIds.length > 0
      ? existingBuyerIds
      : [nextDeal.buyerId, nextDeal.buyerUserId].map((v) => String(v || '').trim()).filter(Boolean);
  const buyerIds = new Set(fallbackBuyerIds);
  const sellerIds = new Set(
    [
      existingDeal.sellerId,
      existingDeal.sellerUserId,
      resolvedLot?.sellerUserId,
      resolvedLot?.sellerId,
    ]
      .map((v) => String(v || '').trim())
      .filter(Boolean)
  );
  const buyerId = Array.from(buyerIds)[0] || '';
  const sellerId = Array.from(sellerIds)[0] || '';

  const allSigs = await fetchLotPepSignatures(
    ydb,
    targetLotCode,
    existingDeal.dealId || existingDeal.id,
    buyerId || undefined,
    sellerId || undefined
  );

  const signedLotSigs = allSigs.filter((s: any) => {
    if (!s || s.status !== 'signed') return false;
    const sigLot = String(s.lotCode || '').trim().toUpperCase();
    const sigDeal = String(s.dealId || '').trim().toUpperCase();
    const targetDealCode = String(existingDeal.dealId || existingDeal.id || '').trim().toUpperCase();
    return sigLot === targetLotCode || (targetDealCode && sigDeal === targetDealCode);
  });

  const sellerConsentSigned = signedLotSigs.some((s: any) => {
    const docType = String(s.documentType || '').trim().toLowerCase();
    const sigUserId = String(s.userId || '').trim();
    return SELLER_CONSENT_TYPES.has(docType) && sellerIds.size > 0 && sellerIds.has(sigUserId);
  });
  const buyerNdaSigned = signedLotSigs.some((s: any) => {
    const docType = String(s.documentType || '').trim().toLowerCase();
    const sigUserId = String(s.userId || '').trim();
    return NDA_TYPES.has(docType) && buyerIds.size > 0 && buyerIds.has(sigUserId);
  });
  const buyerOfferSigned = signedLotSigs.some((s: any) => {
    const docType = String(s.documentType || '').trim().toLowerCase();
    const sigUserId = String(s.userId || '').trim();
    return OFFER_TYPES.has(docType) && buyerIds.size > 0 && buyerIds.has(sigUserId);
  });

  const signedCount =
    (buyerNdaSigned ? 1 : 0) + (buyerOfferSigned ? 1 : 0) + (sellerConsentSigned ? 1 : 0);

  const derivedClearance = await deriveLegalAuditClearance(ydb, resolvedLot, existingDeal);
  const explicitNextFee =
    nextDeal.platformFeeConfirmed !== undefined
      ? Boolean(nextDeal.platformFeeConfirmed)
      : nextDeal.escrowWorkflow?.platformFeeConfirmed !== undefined
      ? Boolean(nextDeal.escrowWorkflow.platformFeeConfirmed)
      : undefined;
  const existingFee = Boolean(
    existingDeal.platformFeeConfirmed === true ||
      existingDeal.escrowWorkflow?.platformFeeConfirmed === true
  );
  const effectivePlatformFeeConfirmed = canMutatePlatformFee
    ? (explicitNextFee !== undefined ? explicitNextFee : existingFee || derivedClearance.platformFeeConfirmed)
    : (existingFee || derivedClearance.platformFeeConfirmed);
  const effectiveClearance = {
    ...derivedClearance,
    platformFeeConfirmed: effectivePlatformFeeConfirmed,
  };

  if (nextEw.step === 'deal_cancelled' || nextDeal.closingStep === 'deal_cancelled') {
    nextDeal.fsspClear = derivedClearance.fsspClear;
    nextDeal.efrsbClear = derivedClearance.efrsbClear;
    nextDeal.platformFeeConfirmed = effectivePlatformFeeConfirmed;
    if (nextDeal.escrowWorkflow) {
      nextDeal.escrowWorkflow.platformFeeConfirmed = effectivePlatformFeeConfirmed;
    }
    return {
      ok: true,
      pepSummary: { buyerNdaSigned, buyerOfferSigned, sellerConsentSigned, signedCount },
      legalClearance: effectiveClearance,
    };
  }

  // 2. Step 1 -> 2 & Finalization PEP Gates (BUG-064, 065)
  if (attemptsAdvancePastStep1 || isFinalize) {
    if (!buyerId && attemptsFinalStage) {
      return {
        ok: false,
        statusCode: 409,
        code: 'CLOSING_GATE_BUYER_MISSING',
        error: 'К сделке не привязан покупатель (цессионарий). Завершение сделки невозможно.',
      };
    }

    if (!sellerConsentSigned) {
      return {
        ok: false,
        statusCode: 409,
        code: 'CLOSING_GATE_SELLER_CONSENT_REQUIRED',
        error: 'Ожидается подпись продавца (ПЭП 63-ФЗ — согласие на эксклюзивный выход / агентский договор). Переход заблокирован.',
      };
    }

    if (!buyerNdaSigned) {
      return {
        ok: false,
        statusCode: 409,
        code: 'CLOSING_GATE_BUYER_NDA_REQUIRED',
        error: 'Покупатель не подписал NDA (ПЭП 63-ФЗ). Переход по этапам закрытия заблокирован.',
      };
    }

    if (!buyerOfferSigned) {
      return {
        ok: false,
        statusCode: 409,
        code: 'CLOSING_GATE_BUYER_OFFER_REQUIRED',
        error: 'Покупатель не подписал оферту / предварительный договор цессии (ПЭП 63-ФЗ). Переход по этапам закрытия заблокирован.',
      };
    }
  }

  // 3. Intermediate Closing Step Document Gates
  if (nextStepNum > prevStepNum) {
    if (prevStepNum <= 2 && nextStepNum >= 3) {
      if (!nextEw.cessionDraftDocKey || !nextEw.developerConsentDocKey) {
        return {
          ok: false,
          statusCode: 400,
          code: 'CLOSING_GATE_DEV_CONSENT_REQUIRED',
          error: 'Этап 2: Загрузите проект Договора цессии и Согласие застройщика в S3.',
        };
      }
    }

    if (prevStepNum <= 3 && nextStepNum >= 4) {
      if (
        !nextEw.bankName ||
        !nextEw.escrowAccountNumber ||
        !nextEw.sbrReceiptDocKey ||
        (!nextEw.notaryConsentConfirmed && !nextEw.notaryConsentDocKey)
      ) {
        return {
          ok: false,
          statusCode: 400,
          code: 'CLOSING_GATE_SBR_REQUIRED',
          error: 'Этап 3: Укажите банк, номер счёта СБР/аккредитива, загрузите квитанцию в S3 и подтвердите нотариальное согласие.',
        };
      }
      if (!/^\d{20}$/.test(String(nextEw.escrowAccountNumber || '').trim())) {
        return {
          ok: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Этап 3: Номер счёта СБР/аккредитива должен состоять ровно из 20 цифр.',
        };
      }
      const stepBik = nextEw.bik ?? nextEw.bankBik ?? nextDeal.bik ?? nextDeal.bankBik;
      if (stepBik !== undefined && stepBik !== null && String(stepBik) !== '' && !/^\d{9}$/.test(String(stepBik).trim())) {
        return {
          ok: false,
          statusCode: 400,
          code: 'BAD_REQUEST',
          error: 'Этап 3: БИК банка должен состоять ровно из 9 цифр.',
        };
      }
    }

    if (prevStepNum <= 4 && nextStepNum >= 5) {
      const hasProof =
        (Array.isArray(nextEw.signingProofPhotos) && nextEw.signingProofPhotos.length > 0) ||
        (Array.isArray(nextEw.signingProofVideos) && nextEw.signingProofVideos.length > 0);
      if (!nextEw.rosreestrKuvdNumber || !hasProof) {
        return {
          ok: false,
          statusCode: 400,
          code: 'CLOSING_GATE_ROSREESTR_REQUIRED',
          error: 'Этап 4: Укажите номер КУВД Росреестра и загрузите фото/видео подписания в S3.',
        };
      }
    }

    if (prevStepNum <= 5 && nextStepNum >= 6) {
      if ((!nextEw.egrnExtractDocKey && !nextEw.rosreestrStampDocUrl) || !nextEw.sellerPayoutConfirmed) {
        return {
          ok: false,
          statusCode: 400,
          code: 'CLOSING_GATE_EGRN_REQUIRED',
          error: 'Этап 5: Загрузите выписку ЕГРН в S3 и подтвердите раскрытие СБР продавцу.',
        };
      }
    }
  }

  // 4. Finalization Legal Clearance & Closing Proofs Gate (BUG-064, 065, 329)
  const isActualClose =
    isFinalize ||
    nextStage === 'completed' ||
    nextStatus === 'closed' ||
    nextStatus === 'completed' ||
    nextStatus === 'payout_completed' ||
    nextStatus === 'registered_rosreestr' ||
    nextEw.step === 'deal_finalized' ||
    nextDeal.closingStep === 'deal_finalized';

  if (attemptsFinalStage) {
    if (
      !derivedClearance.fsspClear ||
      !derivedClearance.efrsbClear ||
      (isActualClose && !effectivePlatformFeeConfirmed)
    ) {
      return {
        ok: false,
        statusCode: 409,
        code: 'CLOSING_GATE_LEGAL_CLEARANCE_REQUIRED',
        error: 'Не подтверждены юридические проверки (ФССП, ЕФРСБ) или комиссия платформы. Финализация сделки заблокирована.',
      };
    }

    const hasSbr = Boolean(nextEw.sbrReceiptDocKey && nextEw.escrowAccountNumber);
    const hasRegistrationProof = Boolean(
      nextEw.egrnExtractDocKey || nextEw.rosreestrStampDocUrl || nextEw.rosreestrKuvdNumber
    );
    if (!hasSbr || !hasRegistrationProof) {
      return {
        ok: false,
        statusCode: 409,
        code: 'CLOSING_GATE_LEGAL_CLEARANCE_REQUIRED',
        error: 'Отсутствуют обязательные банковские и регистрационные документы (квитанция СБР и КУВД / выписка ЕГРН в S3).',
      };
    }
  }

  // Persist legal clearance & fee flags onto nextDeal
  nextDeal.fsspClear = derivedClearance.fsspClear;
  nextDeal.efrsbClear = derivedClearance.efrsbClear;
  nextDeal.platformFeeConfirmed = effectivePlatformFeeConfirmed;
  if (nextDeal.escrowWorkflow) {
    nextDeal.escrowWorkflow.platformFeeConfirmed = effectivePlatformFeeConfirmed;
  }

  return {
    ok: true,
    pepSummary: {
      buyerNdaSigned,
      buyerOfferSigned,
      sellerConsentSigned,
      signedCount,
    },
    legalClearance: effectiveClearance,
  };
}

/**
 * Authoritative server-side Legal Anti-Bankruptcy Index computation (`BUG-231`).
 * Never trusts client-provided `legalPassport.antiBankruptcyIndex`.
 */
export function computeServerLegalAuditIndex(params: {
  lot: Record<string, any>;
  approvedLotDocs: any[];
}): {
  computedIndex: number;
  missingRecords: string[];
  criticalRisks: string[];
} {
  const { lot, approvedLotDocs } = params;
  const missingRecords: string[] = [];
  const criticalRisks: string[] = [];

  const isSecondary = lot.dealTrack === 'secondary_dkp';
  let approvedMandatoryDocsCount = 0;
  const requiredMandatoryDocsTotal = isSecondary ? 1 : 2;

  if (isSecondary) {
    const hasTitleDoc = approvedLotDocs.some(
      (d) => d.category === 'rosreestr_extract' || d.category === 'ddu_contract'
    );
    if (hasTitleDoc) {
      approvedMandatoryDocsCount = 1;
    } else {
      missingRecords.push('Не одобрен скан правоустанавливающего документа / ЕГРН (rosreestr_extract) в documents_vault');
    }
  } else {
    const hasDdu = approvedLotDocs.some((d) => (d.docCategory || d.category) === 'ddu_contract');
    const hasDevCert = approvedLotDocs.some((d) => {
      const cat = d.docCategory || d.category;
      return cat === 'developer_payment_cert' || cat === 'payment_proof';
    });
    if (hasDdu) approvedMandatoryDocsCount++;
    else missingRecords.push('Не одобрен скан договора ДДУ (ddu_contract) в documents_vault');

    if (hasDevCert) approvedMandatoryDocsCount++;
    else missingRecords.push('Не одобрена справка об оплате от застройщика (developer_payment_cert) в documents_vault');
  }

  const axesArr: any[] = Array.isArray(lot.legalAuditAxes) ? lot.legalAuditAxes : [];
  const earlyAxes = new Set(['title_encumbrances', 'bankruptcy_debts', 'developer_settlement']);
  if (axesArr.length < 5) {
    missingRecords.push('Не заполнены все 5 разделов правовой экспертизы (legalAuditAxes)');
  } else {
    for (const ax of axesArr) {
      if (ax.status === 'critical_risk') {
        criticalRisks.push(`Критический риск в разделе «${ax.shortLabel || ax.id}»`);
      } else if (!ax.evaluated || !ax.status || ax.status === 'unverified' || !String(ax.notes || '').trim()) {
        missingRecords.push(`Раздел «${ax.shortLabel || ax.id}» не проверен или отсутствует комментарий`);
      } else if (earlyAxes.has(ax.id) && ax.status === 'required_at_deal') {
        missingRecords.push(
          `Раздел «${ax.shortLabel || ax.id}» должен быть проверен до сделки (недопустим статус required_at_deal)`
        );
      }
    }
  }

  const radarArr: any[] = Array.isArray(lot.legalRadarChecks) ? lot.legalRadarChecks : [];
  const radarMap = new Map<string, any>();
  for (const rc of radarArr) {
    const key = String(rc.registryId || rc.registry || '').trim();
    if (key) radarMap.set(key, rc);
  }
  const requiredRadarIds = [
    ['fssp', 'ФССП'],
    ['fedresurs', 'ЕФРСБ'],
    ['sudrf', 'ГАС Правосудие'],
    ['nash_dom_rf', 'Наш.Дом.РФ'],
  ] as const;

  for (const [rId, label] of requiredRadarIds) {
    const entry = radarMap.get(rId);
    if (!entry) {
      missingRecords.push(`Не проверен обязательный госреестр: ${label}`);
    } else if (entry.status === 'critical' || entry.status === 'risk') {
      criticalRisks.push(`Обнаружен критичный риск в госреестре ${label}`);
    } else if (!['clean', 'clear', 'attention', 'warning'].includes(String(entry.status))) {
      missingRecords.push(`Некорректный статус проверки в реестре ${label}`);
    }
  }
  for (const rc of radarArr) {
    if (rc.status === 'critical' || rc.status === 'risk') {
      criticalRisks.push(`Критический риск в реестре ${rc.registryId || rc.registry}`);
    }
  }

  // Derive weighted Anti-Bankruptcy Index (efrsb: 25%, fssp: 15%, courts: 15%, ddu_sfr: 45%)
  const isRadarPassed = (item: any) =>
    Boolean(item && ['clean', 'clear', 'attention', 'warning'].includes(String(item.status || '')));
  const isRadarCritical = (item: any) =>
    Boolean(item && (item.status === 'critical' || item.status === 'risk'));

  const efrsbRadar = radarMap.get('fedresurs');
  const fsspRadar = radarMap.get('fssp');
  const sudrfRadar = radarMap.get('sudrf');
  const kadRadar = radarMap.get('kad_arbitr');
  const nashDomRadar = radarMap.get('nash_dom_rf');

  const axisBankruptcy = axesArr.find((a) => a.id === 'bankruptcy_debts');
  const axisTitle = axesArr.find((a) => a.id === 'title_encumbrances');
  const axisDev = axesArr.find((a) => a.id === 'developer_settlement');
  const axisFamily = axesArr.find((a) => a.id === 'family_matkap');
  const axisCession = axesArr.find((a) => a.id === 'cession_escrow');

  let efrsbScore = 0;
  if (isRadarCritical(efrsbRadar) || axisBankruptcy?.status === 'critical_risk') {
    efrsbScore = 2;
  } else if (isRadarPassed(efrsbRadar)) {
    efrsbScore = efrsbRadar?.status === 'clean' || efrsbRadar?.status === 'clear' ? 10 : 7;
  }

  let fsspScore = 0;
  if (isRadarCritical(fsspRadar)) {
    fsspScore = 2;
  } else if (isRadarPassed(fsspRadar)) {
    fsspScore = fsspRadar?.status === 'clean' || fsspRadar?.status === 'clear' ? 10 : 7;
  }

  let courtsScore = 0;
  if (isRadarCritical(sudrfRadar) || isRadarCritical(kadRadar)) {
    courtsScore = 2;
  } else if (isRadarPassed(sudrfRadar)) {
    const cleanBoth =
      (sudrfRadar?.status === 'clean' || sudrfRadar?.status === 'clear') &&
      (!kadRadar || kadRadar.status === 'clean' || kadRadar.status === 'clear');
    courtsScore = cleanBoth ? 10 : 7;
  }

  let dduSfrScore = 0;
  const relevantAxes = [axisTitle, axisDev, axisFamily, axisCession].filter(Boolean);
  const anyCrit = relevantAxes.some((a) => a.status === 'critical_risk') || isRadarCritical(nashDomRadar);
  if (anyCrit) {
    dduSfrScore = 2;
  } else {
    const doneAxes = relevantAxes.filter(
      (a) => a.evaluated && a.status !== 'unverified' && String(a.notes || '').trim().length > 0
    ).length;
    const docsRatio = requiredMandatoryDocsTotal > 0 ? approvedMandatoryDocsCount / requiredMandatoryDocsTotal : 0;
    const radarDone = isRadarPassed(nashDomRadar) ? 1 : 0;
    const totalSignals = doneAxes + (docsRatio >= 1 ? 2 : docsRatio * 2) + radarDone; // max 7
    if (totalSignals > 0) {
      dduSfrScore = Math.min(10, Math.max(2, Math.round((totalSignals / 7) * 10)));
    }
  }

  const weightedIndex = Math.min(
    100,
    Math.max(
      0,
      Math.round(
        (efrsbScore / 10) * 25 +
          (fsspScore / 10) * 15 +
          (courtsScore / 10) * 15 +
          (dduSfrScore / 10) * 45
      )
    )
  );

  return {
    computedIndex: weightedIndex,
    missingRecords,
    criticalRisks,
  };
}
