import crypto from 'node:crypto';
import { UserProfile } from '../types.js';
import { getYdbClient } from './ydbClient.js';
import { logger } from './logger.js';

export const AUDIT_ACTION_TYPES = [
  'lot_created',
  'lot_updated',
  'lot_published',
  'curator_assigned',
  'legal_approved',
  'legal_rejected',
  'buyer_applied',
  'buyer_selected',
  'deal_closed',
  'pep_signed',
  'document_uploaded',
  'partner_submitted',
  'partner_approved',
  'employee_created',
  'employee_updated',
  'market_settings_updated',
  'auth_login',
  'auth_register',
  'role_switched',
  'password_changed',
  'sla_drop_closed',
  'ai_config_updated',
  'other',
] as const;

export type AuditActionType = (typeof AUDIT_ACTION_TYPES)[number];

export interface WriteServerAuditLogParams {
  actionType: AuditActionType;
  title: string;
  description: string;
  authUser?: UserProfile | null;
  actorId?: string;
  actorName?: string;
  actorRole?: string;
  entityType?: string;
  entityId?: string;
  lotCode?: string;
  dealId?: string;
  beforeSummary?: string;
  afterSummary?: string;
  payload?: Record<string, any>;
}

/**
 * Unified fail-safe server-side audit logger writing one canonical schema to `audit_logs`.
 * Always populates actor fields from verified authUser or explicit system identity.
 * Never throws so primary operations cannot fail due to telemetry I/O.
 */
export async function writeServerAuditLog(params: WriteServerAuditLogParams): Promise<void> {
  try {
    const ydb = getYdbClient();
    const nowIso = new Date().toISOString();

    const resolvedActorId =
      params.authUser?.id || params.actorId || 'system';
    const resolvedActorName =
      params.authUser?.name ||
      params.authUser?.email ||
      params.actorName ||
      (resolvedActorId === 'system' ? 'SLA Sweeper' : 'Пользователь DomExit');
    const resolvedActorRole =
      params.authUser?.role || params.actorRole || 'system';

    const resolvedOperatorRole =
      resolvedActorRole === 'owner' || resolvedActorRole === 'admin'
        ? 'owner'
        : resolvedActorRole === 'employee' || resolvedActorRole === 'curator'
        ? 'curator'
        : resolvedActorRole === 'system'
        ? 'system'
        : 'client';

    const cleanTargetId =
      params.lotCode ||
      params.dealId ||
      params.entityId ||
      'SYSTEM';

    const record: Record<string, any> = {
      id: `aud-${crypto.randomUUID()}`,
      partitionKey: 'AUDIT',
      timestamp: nowIso,
      actionType: params.actionType,
      action: params.actionType,
      title: params.title,
      description: params.description,
      actorId: resolvedActorId,
      actorName: resolvedActorName,
      actorRole: resolvedActorRole,
      operatorId: resolvedActorId,
      operatorName: resolvedActorName,
      operatorRole: resolvedOperatorRole,
      entityType: params.entityType || 'system',
      entityId: params.entityId || cleanTargetId,
      targetId: String(cleanTargetId).toUpperCase(),
      ...(params.lotCode ? { lotCode: params.lotCode } : {}),
      ...(params.dealId ? { dealId: params.dealId } : {}),
      ...(params.beforeSummary ? { beforeSummary: params.beforeSummary } : {}),
      ...(params.afterSummary ? { afterSummary: params.afterSummary } : {}),
      ...(params.payload ? { payload: JSON.stringify(params.payload), metadata: params.payload } : {}),
    };

    await ydb.putItem('audit_logs', record);
  } catch (err: any) {
    logger.error('Failed to write server audit log', {
      meta: { error: err?.message || String(err), actionType: params.actionType },
    });
  }
}
