/**
 * Strict server-side state machines & invariants for `lots` and `deals` (`BUG-319, 329, 330, 337`).
 */

export const LOT_STATUSES = [
  'draft',
  'intake_moderation',
  'pending_curator_assignment',
  'pending_legal_audit',
  'legal_audit',
  'approved_for_packaging',
  'packaging',
  'pending_owner_approval',
  'approved_assigned',
  'available',
  'active',
  'reserved',
  'in_deal',
  'deal_closing',
  'closed',
  'sold',
  'withdrawn',
  'rejected',
  'blocked',
  'archived',
] as const;

export type LotStatusValue = (typeof LOT_STATUSES)[number];
const LOT_STATUS_SET = new Set<string>(LOT_STATUSES);

export const DEAL_STATUSES = [
  'active',
  'in_deal',
  'in_closing',
  'escrow_closing',
  'pending',
  'signed',
  'registered_rosreestr',
  'payout_completed',
  'completed',
  'closed',
  'cancelled',
  'failed_audit',
] as const;

export type DealStatusValue = (typeof DEAL_STATUSES)[number];
const DEAL_STATUS_SET = new Set<string>(DEAL_STATUSES);

export const DEAL_STAGES = [
  'initial_audit',
  'document_check',
  'packaging',
  'published_matching',
  'active_catalog',
  'buyer_matching',
  'closing_escrow',
  'completed',
  'cancelled',
] as const;

export type DealStageValue = (typeof DEAL_STAGES)[number];
const DEAL_STAGE_SET = new Set<string>(DEAL_STAGES);

export const DEAL_ROUTES = [
  'ddu_assignment',
  'fast_cash',
  'trade_in_6',
  'trade_in',
  'escrow_safe',
  'ddu_cession',
  'secondary_dkp',
  'installment_cession',
  'mortgage_cession',
  'direct_sale_140fz',
  'cession',
  'dkp',
  'escrow',
  'bank_installment',
] as const;

export type DealRouteValue = (typeof DEAL_ROUTES)[number];
const DEAL_ROUTE_SET = new Set<string>(DEAL_ROUTES);

const EARLY_NON_FINAL_LOT_STATUSES = new Set<string>([
  'draft',
  'intake_moderation',
  'pending_curator_assignment',
  'pending_legal_audit',
  'legal_audit',
  'rejected',
  'withdrawn',
  'blocked',
]);

const FINAL_LOT_STATUSES = new Set<string>(['closed', 'sold', 'archived']);
const PUBLISH_GATED_PREV_STATUSES = new Set<string>(['draft', 'intake_moderation', 'packaging']);
const EARLY_AUDIT_AXES = new Set<string>(['title_encumbrances', 'bankruptcy_debts', 'developer_settlement']);
const REQUIRED_RADAR_REGISTRIES = ['fssp', 'fedresurs', 'sudrf', 'nash_dom_rf'] as const;
const PASSED_RADAR_STATUSES = new Set<string>(['clean', 'clear', 'attention', 'warning']);

export function isLegalAuditFullyChecked(lot: Record<string, any> | null | undefined): boolean {
  if (!lot || typeof lot !== 'object') return false;
  if (lot.isVerified !== true) return false;

  const axes = Array.isArray(lot.legalAuditAxes) ? lot.legalAuditAxes : [];
  if (axes.length < 5) return false;
  for (const ax of axes) {
    if (!ax || ax.evaluated !== true) return false;
    const status = String(ax.status || '').trim();
    if (!status || status === 'unverified' || status === 'critical_risk') return false;
    if (EARLY_AUDIT_AXES.has(String(ax.id || '').trim()) && status === 'required_at_deal') return false;
    if (!String(ax.notes || '').trim()) return false;
  }

  const radar = Array.isArray(lot.legalRadarChecks) ? lot.legalRadarChecks : [];
  const radarMap = new Map<string, any>();
  for (const rc of radar) {
    if (!rc || typeof rc !== 'object') continue;
    const status = String(rc.status || '').trim();
    if (status === 'critical' || status === 'risk') return false;
    const key = String(rc.registryId || rc.registry || '').trim();
    if (key) radarMap.set(key, rc);
  }
  for (const regId of REQUIRED_RADAR_REGISTRIES) {
    const entry = radarMap.get(regId);
    if (!entry || !PASSED_RADAR_STATUSES.has(String(entry.status || '').trim())) {
      return false;
    }
  }

  return true;
}

export const ALLOWED_LOT_TRANSITIONS: Record<string, ReadonlySet<string>> = {
  draft: new Set([
    'draft',
    'intake_moderation',
    'pending_curator_assignment',
    'pending_legal_audit',
    'legal_audit',
    'approved_for_packaging',
    'packaging',
    'approved_assigned',
    'available',
    'rejected',
    'withdrawn',
  ]),
  intake_moderation: new Set([
    'intake_moderation',
    'pending_curator_assignment',
    'pending_legal_audit',
    'legal_audit',
    'approved_for_packaging',
    'packaging',
    'pending_owner_approval',
    'approved_assigned',
    'available',
    'rejected',
    'withdrawn',
    'blocked',
  ]),
  pending_curator_assignment: new Set([
    'draft',
    'intake_moderation',
    'pending_curator_assignment',
    'pending_legal_audit',
    'legal_audit',
    'approved_for_packaging',
    'packaging',
    'pending_owner_approval',
    'approved_assigned',
    'available',
    'rejected',
    'withdrawn',
    'blocked',
  ]),
  pending_legal_audit: new Set([
    'draft',
    'pending_legal_audit',
    'legal_audit',
    'approved_for_packaging',
    'packaging',
    'pending_owner_approval',
    'approved_assigned',
    'available',
    'rejected',
    'withdrawn',
    'blocked',
  ]),
  legal_audit: new Set([
    'draft',
    'pending_legal_audit',
    'legal_audit',
    'approved_for_packaging',
    'packaging',
    'pending_owner_approval',
    'approved_assigned',
    'available',
    'rejected',
    'withdrawn',
    'blocked',
  ]),
  approved_for_packaging: new Set([
    'approved_for_packaging',
    'packaging',
    'pending_owner_approval',
    'approved_assigned',
    'available',
    'active',
    'in_deal',
    'rejected',
    'withdrawn',
  ]),
  packaging: new Set([
    'approved_for_packaging',
    'packaging',
    'pending_owner_approval',
    'approved_assigned',
    'available',
    'active',
    'in_deal',
    'rejected',
    'withdrawn',
  ]),
  pending_owner_approval: new Set([
    'pending_owner_approval',
    'approved_for_packaging',
    'packaging',
    'approved_assigned',
    'available',
    'active',
    'rejected',
    'withdrawn',
  ]),
  approved_assigned: new Set([
    'draft',
    'approved_assigned',
    'approved_for_packaging',
    'packaging',
    'available',
    'active',
    'in_deal',
    'rejected',
    'withdrawn',
  ]),
  available: new Set([
    'available',
    'active',
    'reserved',
    'in_deal',
    'deal_closing',
    'closed',
    'sold',
    'withdrawn',
    'rejected',
    'archived',
  ]),
  active: new Set([
    'available',
    'active',
    'reserved',
    'in_deal',
    'deal_closing',
    'closed',
    'sold',
    'withdrawn',
    'rejected',
    'archived',
  ]),
  reserved: new Set([
    'reserved',
    'available',
    'in_deal',
    'deal_closing',
    'closed',
    'sold',
    'withdrawn',
  ]),
  in_deal: new Set([
    'in_deal',
    'deal_closing',
    'available',
    'closed',
    'sold',
    'withdrawn',
  ]),
  deal_closing: new Set([
    'deal_closing',
    'in_deal',
    'available',
    'closed',
    'sold',
    'withdrawn',
  ]),
  closed: new Set(['closed', 'sold', 'archived']),
  sold: new Set(['closed', 'sold', 'archived']),
  archived: new Set(['archived', 'closed']),
  withdrawn: new Set(['withdrawn', 'intake_moderation', 'pending_legal_audit']),
  rejected: new Set(['rejected', 'intake_moderation', 'pending_legal_audit']),
  blocked: new Set(['blocked', 'intake_moderation', 'withdrawn']),
};

export const ALLOWED_DEAL_TRANSITIONS: Record<string, ReadonlySet<string>> = {
  active: new Set(['active', 'in_closing', 'cancelled', 'failed_audit']),
  in_closing: new Set([
    'in_closing',
    'active',
    'signed',
    'registered_rosreestr',
    'payout_completed',
    'completed',
    'closed',
    'cancelled',
    'failed_audit',
  ]),
  signed: new Set(['signed', 'registered_rosreestr', 'payout_completed', 'completed', 'closed', 'cancelled']),
  registered_rosreestr: new Set(['registered_rosreestr', 'payout_completed', 'completed', 'closed', 'cancelled']),
  payout_completed: new Set(['payout_completed', 'completed', 'closed']),
  completed: new Set(['completed', 'closed']),
  closed: new Set(['closed']),
  cancelled: new Set(['cancelled']),
  failed_audit: new Set(['failed_audit', 'cancelled']),
};

export interface StateValidationFailure {
  ok: false;
  statusCode: number;
  code: string;
  error: string;
}

export interface StateValidationSuccess {
  ok: true;
}

export type StateValidationResult = StateValidationSuccess | StateValidationFailure;

export function isDealTerminalClosed(deal: Record<string, any> | null | undefined): boolean {
  if (!deal) return false;
  return (
    deal.status === 'closed' ||
    deal.status === 'completed' ||
    deal.stage === 'completed' ||
    deal.escrowWorkflow?.step === 'deal_finalized'
  );
}

function validateFiniteNonNegativeNumber(
  value: unknown,
  fieldName: string,
  maxAllowed = 5_000_000_000
): StateValidationFailure | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean' || typeof value === 'object') {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_NUMERIC_FIELD',
      error: `Поле «${fieldName}» должно быть корректным числом`,
    };
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > maxAllowed) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_NUMERIC_FIELD',
      error: `Поле «${fieldName}» должно быть неотрицательным числом в допустимом диапазоне (0..${maxAllowed})`,
    };
  }
  return null;
}

export function validateLotMutation(params: {
  method: string;
  rawPayload: Record<string, any>;
  mergedItem: Record<string, any>;
  existingRecord: Record<string, any> | null;
  callerRole?: string;
}): StateValidationResult {
  const { method, rawPayload, mergedItem, existingRecord, callerRole } = params;

  const numFields = [
    ['discountRub', 'Дисконт (₽)'],
    ['sellerReturnRub', 'Возврат продавцу (₽)'],
    ['cashPaidBySeller', 'Внесенный кэш продавцом (₽)'],
    ['dduContractPrice', 'Цена ДДУ (₽)'],
    ['todayDeveloperPrice', 'Цена застройщика (₽)'],
    ['price', 'Цена (₽)'],
  ] as const;

  for (const [key, label] of numFields) {
    const rawCheck = validateFiniteNonNegativeNumber(rawPayload[key], label, 1_000_000_000);
    if (rawCheck) return rawCheck;
    const mergedCheck = validateFiniteNonNegativeNumber(mergedItem[key], label, 1_000_000_000);
    if (mergedCheck) return mergedCheck;
  }

  const mergedPrice = Number(
    mergedItem.dduContractPrice ?? mergedItem.contractPriceRub ?? mergedItem.priceRub ?? mergedItem.price
  );
  if (Number.isFinite(mergedPrice) && mergedPrice > 0) {
    for (const paidKey of ['cashPaidBySeller', 'paidAmountRub', 'paidBySellerRub'] as const) {
      const val = mergedItem[paidKey];
      if (val !== undefined && val !== null && Number.isFinite(Number(val)) && Number(val) > mergedPrice) {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_PRICE_RELATION',
          error: `Внесенная продавцом сумма (${paidKey}) не может превышать цену договора`,
        };
      }
    }
  }

  if (rawPayload.status !== undefined && rawPayload.status !== null && rawPayload.status !== '') {
    if (typeof rawPayload.status !== 'string' || !LOT_STATUS_SET.has(rawPayload.status.trim())) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_STATUS',
        error: `Недопустимый статус лота: «${String(rawPayload.status)}»`,
      };
    }
  }

  const nextStatus = mergedItem.status ? String(mergedItem.status).trim() : '';
  if (nextStatus && !LOT_STATUS_SET.has(nextStatus)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_STATUS',
      error: `Недопустимый статус лота: «${nextStatus}»`,
    };
  }

  if (method !== 'POST' && existingRecord) {
    const isExistingClosed =
      existingRecord.status === 'closed' ||
      existingRecord.status === 'sold' ||
      Boolean(existingRecord.closedAt);
    const isAuthorizedClosedUnpublish =
      callerRole === 'owner' &&
      rawPayload._allowClosedUnpublish === true &&
      mergedItem.status === 'closed' &&
      mergedItem.isPublished === false &&
      mergedItem.isApproved === false;
    if (isExistingClosed && !isAuthorizedClosedUnpublish) {
      return {
        ok: false,
        statusCode: 409,
        code: 'LOT_ALREADY_CLOSED',
        error: 'Лот уже закрыт и не может быть изменён или повторно опубликован',
      };
    }

    const prevStatus = String(existingRecord.status || 'intake_moderation').trim();
    let effectiveNextStatus = nextStatus;
    const hasIncomingCurator = Boolean(
      rawPayload.assignedEmployeeId ||
        rawPayload.assignedCuratorId ||
        rawPayload.curatorEmployeeId ||
        rawPayload.curatorId
    );
    if (
      (prevStatus === 'intake_moderation' || prevStatus === 'pending_curator_assignment') &&
      effectiveNextStatus === 'draft' &&
      hasIncomingCurator
    ) {
      mergedItem.status = prevStatus;
      effectiveNextStatus = prevStatus;
    }

    if (effectiveNextStatus && prevStatus !== effectiveNextStatus) {
      if (EARLY_NON_FINAL_LOT_STATUSES.has(prevStatus) && FINAL_LOT_STATUSES.has(effectiveNextStatus)) {
        return {
          ok: false,
          statusCode: 409,
          code: 'INVALID_LOT_TRANSITION',
          error: `Недопустимый переход статуса лота из «${prevStatus}» в «${effectiveNextStatus}» без прохождения аудита и сделки`,
        };
      }
      const allowed = ALLOWED_LOT_TRANSITIONS[prevStatus];
      if (allowed && !allowed.has(effectiveNextStatus)) {
        return {
          ok: false,
          statusCode: 409,
          code: 'INVALID_LOT_TRANSITION',
          error: `Переход статуса лота из «${prevStatus}» в «${effectiveNextStatus}» запрещён`,
        };
      }
      if (effectiveNextStatus === 'available' && PUBLISH_GATED_PREV_STATUSES.has(prevStatus)) {
        const hasPackagingApproval =
          existingRecord.approvalStatus === 'approved_for_packaging' ||
          existingRecord.approvalStatus === 'approved' ||
          mergedItem.approvalStatus === 'approved_for_packaging' ||
          mergedItem.approvalStatus === 'approved';
        if (!hasPackagingApproval) {
          return {
            ok: false,
            statusCode: 409,
            code: 'INVALID_LOT_TRANSITION',
            error: 'Переход статуса лота в «available» разрешён только при approvalStatus === "approved_for_packaging"',
          };
        }
        const hasAssignedCurator = Boolean(
          String(
            mergedItem.assignedEmployeeId ||
              mergedItem.assignedCuratorId ||
              mergedItem.curatorEmployeeId ||
              mergedItem.curatorId ||
              existingRecord.assignedEmployeeId ||
              existingRecord.assignedCuratorId ||
              existingRecord.curatorEmployeeId ||
              existingRecord.curatorId ||
              ''
          ).trim()
        );
        if (!hasAssignedCurator) {
          return {
            ok: false,
            statusCode: 409,
            code: 'CURATOR_ASSIGNMENT_REQUIRED',
            error: 'Переход статуса лота в «available» запрещён без назначенного куратора',
          };
        }
        if (!isLegalAuditFullyChecked(mergedItem)) {
          return {
            ok: false,
            statusCode: 409,
            code: 'LEGAL_AUDIT_REQUIRED',
            error: 'Переход статуса лота в «available» запрещён до полного прохождения правового аудита',
          };
        }
      }
    }
  }

  return { ok: true };
}

export function validateDealMutation(params: {
  method: string;
  rawPayload: Record<string, any>;
  mergedItem: Record<string, any>;
  existingRecord: Record<string, any> | null;
}): StateValidationResult {
  const { method, rawPayload, mergedItem, existingRecord } = params;

  // 1. Numeric field invariants (BUG-330)
  const numChecks = [
    validateFiniteNonNegativeNumber(rawPayload.discountRub, 'discountRub', 1_000_000_000),
    validateFiniteNonNegativeNumber(rawPayload.sellerReturnRub, 'sellerReturnRub', 1_000_000_000),
    validateFiniteNonNegativeNumber(rawPayload.settlementAmountRub, 'settlementAmountRub', 1_000_000_000),
    validateFiniteNonNegativeNumber(mergedItem.discountRub, 'discountRub', 1_000_000_000),
    validateFiniteNonNegativeNumber(mergedItem.sellerReturnRub, 'sellerReturnRub', 1_000_000_000),
  ];
  for (const err of numChecks) {
    if (err) return err;
  }

  // 2. Strict allowlists for stage, route / dealTrack, and status (BUG-319, 329)
  const rawStage = rawPayload.stage !== undefined ? rawPayload.stage : mergedItem.stage;
  if (rawStage !== undefined && rawStage !== null && String(rawStage).trim() !== '') {
    const stageStr = String(rawStage).trim();
    if (!DEAL_STAGE_SET.has(stageStr)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_DEAL_STAGE',
        error: `Недопустимый этап сделки (stage): «${stageStr}»`,
      };
    }
  }

  const rawRoute = rawPayload.route !== undefined ? rawPayload.route : mergedItem.route;
  if (rawRoute !== undefined && rawRoute !== null && String(rawRoute).trim() !== '') {
    const routeStr = String(rawRoute).trim().toLowerCase();
    if (!DEAL_ROUTE_SET.has(routeStr)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_DEAL_ROUTE',
        error: `Недопустимый трек/маршрут сделки (route): «${String(rawRoute).trim()}»`,
      };
    }
  }

  const rawDealTrack = rawPayload.dealTrack !== undefined ? rawPayload.dealTrack : mergedItem.dealTrack;
  if (rawDealTrack !== undefined && rawDealTrack !== null && String(rawDealTrack).trim() !== '') {
    const trackStr = String(rawDealTrack).trim().toLowerCase();
    if (!DEAL_ROUTE_SET.has(trackStr)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_DEAL_ROUTE',
        error: `Недопустимый формат сделки (dealTrack): «${String(rawDealTrack).trim()}»`,
      };
    }
  }

  const nextStatus =
    rawPayload.status !== undefined && rawPayload.status !== null && String(rawPayload.status).trim() !== ''
      ? String(rawPayload.status).trim()
      : mergedItem.status
      ? String(mergedItem.status).trim()
      : '';

  if (nextStatus && !DEAL_STATUS_SET.has(nextStatus)) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_DEAL_STATUS',
      error: `Недопустимый статус сделки: «${nextStatus}»`,
    };
  }

  // 3. Existing Deal invariants (BUG-239, BUG-329, BUG-330)
  if (method !== 'POST' && existingRecord) {
    if (isDealTerminalClosed(existingRecord)) {
      return {
        ok: false,
        statusCode: 409,
        code: 'DEAL_ALREADY_CLOSED',
        error: 'Сделка уже закрыта и заблокирована в режиме «Только чтение» (архив). Изменения запрещены.',
      };
    }

    // Immutable lotId / lotCode check on raw client payload before allowlist stripping
    if (rawPayload.lotId !== undefined && existingRecord.lotId) {
      const reqLotId = String(rawPayload.lotId || '').trim();
      const curLotId = String(existingRecord.lotId || '').trim();
      if (reqLotId && curLotId && reqLotId !== curLotId) {
        return {
          ok: false,
          statusCode: 400,
          code: 'IMMUTABLE_LOT_LINK',
          error: 'Поле lotId сделки неизменяемо после создания (IMMUTABLE_LOT_LINK)',
        };
      }
    }
    if (rawPayload.lotCode !== undefined && existingRecord.lotCode) {
      const reqLotCode = String(rawPayload.lotCode || '').trim().toUpperCase();
      const curLotCode = String(existingRecord.lotCode || '').trim().toUpperCase();
      if (reqLotCode && curLotCode && reqLotCode !== curLotCode) {
        return {
          ok: false,
          statusCode: 400,
          code: 'IMMUTABLE_LOT_LINK',
          error: 'Поле lotCode сделки неизменяемо после создания (IMMUTABLE_LOT_LINK)',
        };
      }
    }

    const prevStatus = String(existingRecord.status || 'active').trim();
    if (nextStatus && prevStatus !== nextStatus) {
      const allowed = ALLOWED_DEAL_TRANSITIONS[prevStatus];
      if (allowed && !allowed.has(nextStatus)) {
        return {
          ok: false,
          statusCode: 409,
          code: 'INVALID_DEAL_TRANSITION',
          error: `Переход статуса сделки из «${prevStatus}» в «${nextStatus}» запрещён`,
        };
      }
    }
  }

  return { ok: true };
}
