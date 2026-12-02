/**
 * Server-side Deal Closing Gates & Legal Audit Index Computation (`BUG-064, 065, 231, 239, 329`).
 */

import { UserProfile } from '../types.js';
import { isDealTerminalClosed } from './stateMachine.js';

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
}

export type ClosingGateResult = ClosingGateFailure | ClosingGateSuccess;

export function getClosingStepOrder(step?: string): number {
  if (step === 'pep_reservation' || step === 'curator_review') return 1;
  if (step === 'developer_consent') return 2;
  if (step === 'notary_and_sbr' || step === 'bank_escrow_deposit') return 3;
  if (step === 'rosreestr_filing' || step === 'signing_photos') return 4;
  if (step === 'egrn_and_payout' || step === 'bank_funds_release') return 5;
  if (step === 'platform_fee_and_close' || step === 'deal_finalized') return 6;
  return 1;
}

const NDA_TYPES = new Set(['nda_viewing_act', 'buyer_nda']);
const OFFER_TYPES = new Set(['buyer_reservation_terms', 'buyer_offer', 'application_offer']);
const SELLER_CONSENT_TYPES = new Set(['seller_exclusive_consent', 'seller_consent']);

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

function hasValidLegalClearance(deal: Record<string, any>, lot?: Record<string, any> | null): boolean {
  const fsspClear = (deal?.fsspClear ?? lot?.fsspClear) === true;
  const efrsbClear = (deal?.efrsbClear ?? lot?.efrsbClear) === true;
  return fsspClear && efrsbClear;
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

  const nextEw = nextDeal.escrowWorkflow || existingDeal.escrowWorkflow || {};
  const prevStepNum = getClosingStepOrder(existingDeal?.escrowWorkflow?.step);
  const nextStepNum = isFinalize ? 6 : getClosingStepOrder(nextEw.step);
  const nextStatus = String(nextDeal.status || existingDeal.status || '').trim();
  const nextStage = String(nextDeal.stage || existingDeal.stage || '').trim();

  const attemptsFinalStage =
    isFinalize ||
    nextStage === 'completed' ||
    nextStatus === 'closed' ||
    nextStatus === 'completed' ||
    nextStatus === 'payout_completed' ||
    nextStatus === 'registered_rosreestr' ||
    nextEw.step === 'deal_finalized';

  const attemptsAdvancePastStep1 =
    attemptsFinalStage ||
    (nextEw.step !== 'deal_cancelled' && nextStepNum >= 2 && (nextStepNum > prevStepNum || nextStepNum >= 2));

  const targetLotCode = String(nextDeal.lotCode || existingDeal.lotCode || lot?.lotCode || '')
    .trim()
    .toUpperCase();
  const resolvedLot =
    lot ||
    (targetLotCode
      ? await ydb.getItem('lots', targetLotCode).catch(() => null)
      : null);

  const buyerIds = new Set(
    [nextDeal.buyerId, nextDeal.buyerUserId, existingDeal.buyerId, existingDeal.buyerUserId]
      .map((v) => String(v || '').trim())
      .filter(Boolean)
  );
  const sellerIds = new Set(
    [
      nextDeal.sellerId,
      nextDeal.sellerUserId,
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
    const docType = String(s.documentType || '').trim();
    const sigUserId = String(s.userId || '').trim();
    return SELLER_CONSENT_TYPES.has(docType) && sellerIds.size > 0 && sellerIds.has(sigUserId);
  });
  const buyerNdaSigned = signedLotSigs.some((s: any) => {
    const docType = String(s.documentType || '').trim();
    const sigUserId = String(s.userId || '').trim();
    return NDA_TYPES.has(docType) && buyerIds.size > 0 && buyerIds.has(sigUserId);
  });
  const buyerOfferSigned = signedLotSigs.some((s: any) => {
    const docType = String(s.documentType || '').trim();
    const sigUserId = String(s.userId || '').trim();
    return OFFER_TYPES.has(docType) && buyerIds.size > 0 && buyerIds.has(sigUserId);
  });

  const signedCount =
    (buyerNdaSigned ? 1 : 0) + (buyerOfferSigned ? 1 : 0) + (sellerConsentSigned ? 1 : 0);

  if (nextEw.step === 'deal_cancelled') {
    return {
      ok: true,
      pepSummary: { buyerNdaSigned, buyerOfferSigned, sellerConsentSigned, signedCount },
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

    const ownerPaperOverride =
      !isFinalize &&
      !attemptsFinalStage &&
      authUser?.role === 'owner' &&
      Boolean(nextEw.pepOverrideDocKey && String(nextEw.pepOverrideReason || '').trim());

    if (attemptsFinalStage) {
      if (!sellerConsentSigned || !buyerNdaSigned || !buyerOfferSigned) {
        return {
          ok: false,
          statusCode: 409,
          code: 'CLOSING_GATE_PARTY_SIGNATURES_MISSING',
          error: 'Не все 3 подписи ПЭП (NDA покупателя, Оферта 2.5%, Согласие продавца) подписаны реальными сторонами сделки.',
        };
      }
    } else {
      if (!sellerConsentSigned) {
        return {
          ok: false,
          statusCode: 409,
          code: 'CLOSING_GATE_PARTY_SIGNATURES_MISSING',
          error: 'Ожидается подпись продавца (ПЭП 63-ФЗ — согласие на эксклюзивный выход). Переход заблокирован.',
        };
      }

      if ((!buyerNdaSigned || !buyerOfferSigned) && !ownerPaperOverride) {
        return {
          ok: false,
          statusCode: 409,
          code: 'CLOSING_GATE_PARTY_SIGNATURES_MISSING',
          error: 'Покупатель не подписал NDA и Оферту 2.5% (ПЭП 63-ФЗ). Переход по этапам закрытия заблокирован.',
        };
      }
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
  if (attemptsFinalStage) {
    if (!hasValidLegalClearance(nextDeal, resolvedLot)) {
      return {
        ok: false,
        statusCode: 409,
        code: 'CLOSING_GATE_LEGAL_CLEARANCE_MISSING',
        error: 'Не подтверждены юридические проверки (ФССП, ЕФРСБ / правовой аудит лота). Финализация сделки заблокирована.',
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
        code: 'CLOSING_GATE_LEGAL_CLEARANCE_MISSING',
        error: 'Отсутствуют обязательные банковские и регистрационные документы (квитанция СБР и КУВД / выписка ЕГРН в S3).',
      };
    }
  }

  return {
    ok: true,
    pepSummary: {
      buyerNdaSigned,
      buyerOfferSigned,
      sellerConsentSigned,
      signedCount,
    },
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
