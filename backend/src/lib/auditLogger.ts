import crypto from 'node:crypto';
import { UserProfile } from '../types.js';
import { getYdbClient } from './ydbClient.js';
import { logger } from './logger.js';

export const AUDIT_ACTION_TYPES = [
  'lot_created',
  'lot_updated',
  'lot_published',
  'lot_unpublished',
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
  'test_data_deleted',
  'test_data_deletion_rejected',
  'test_data_s3_cascade_deleted',
  'other',
] as const;

export type AuditActionType = (typeof AUDIT_ACTION_TYPES)[number];

export const CLIENT_AUDIT_ACTION_LABELS: Record<string, string> = {
  lot_created: 'Создание объекта',
  lot_updated: 'Обновление объекта',
  lot_published: 'Публикация лота в каталоге',
  lot_unpublished: 'Снятие лота с публикации',
  packaging_published: 'Публикация лота в каталоге',
  curator_assigned: 'Назначение куратора',
  legal_approved: 'Юридическое одобрение',
  legal_rejected: 'Юридическое отклонение',
  doc_requested: 'Запрос дополнительных документов',
  document_uploaded: 'Загрузка документа',
  doc_uploaded: 'Загрузка документа',
  buyer_applied: 'Подача заявки покупателя',
  buyer_selected: 'Отбор покупателя',
  deal_closed: 'Закрытие сделки / СБР',
  escrow_transferred_to_bank: 'Передача сделки в банк (СБР)',
  escrow_funds_deposited: 'Внесение средств на эскроу/СБР',
  signing_proof_uploaded: 'Загрузка подтверждения подписания',
  escrow_released: 'Раскрытие эскроу/СБР',
  deal_cancelled_relisted: 'Отмена сделки и возврат лота',
  pep_signed: 'Подписание ПЭП (63-ФЗ)',
  pep_paper_override: 'Замена ПЭП бумажным носителем',
  partner_submitted: 'Подача заявки партнёра',
  partner_approved: 'Аккредитация партнёра',
  partner_payout_confirmed: 'Выплата партнёрского вознаграждения',
  developer_accreditation_submitted: 'Заявка на аккредитацию застройщика',
  developer_accreditation_decided: 'Решение по аккредитации застройщика',
  seller_request_submitted: 'Заявка продавца на выход',
  seller_request_decided: 'Решение по заявке продавца',
  employee_created: 'Создание сотрудника',
  employee_updated: 'Обновление сотрудника',
  market_settings_updated: 'Обновление макропараметров рынка',
  company_profile_updated: 'Обновление реквизитов платформы',
  ai_config_updated: 'Обновление конфигурации AI Lab',
  test_data_deleted: 'Удаление тестовых данных',
  test_data_deletion_rejected: 'Блокировка удаления реальных данных',
  test_data_s3_cascade_deleted: 'Каскадная очистка S3 тестовых данных',
  client_portal_view: 'Просмотр клиентского портала',
  ui_telemetry_event: 'Телеметрия интерфейса',
};

export interface WriteServerAuditLogParams {
  actionType: AuditActionType;
  category?: string;
  actionLabel?: string;
  userId?: string;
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
      ...(params.category ? { category: params.category } : {}),
      ...(params.actionLabel ? { actionLabel: params.actionLabel } : {}),
      ...(params.userId ? { userId: params.userId } : {}),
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
