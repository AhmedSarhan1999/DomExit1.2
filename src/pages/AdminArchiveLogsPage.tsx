import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { useLanguage } from '../i18n/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { AdminSidebar } from '../components/layout/AdminSidebar';
import { AdminHeader } from '../components/layout/AdminHeader';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { DealsRepository } from '../dal/repositories/DealsRepository';
import { apiClient } from '../services/apiClient';
import { FileManager } from '../utils/fileManager';
import { openSignedDocument } from '../utils/openSignedDocument';
import { AuditLogEntry } from '../types';
import { PaginationControls } from '../components/admin/PaginationControls';
import { getEmployeeAliases, matchesEmployeeAliases } from '../components/admin/employeeAliasMatcher';
import {
  FileText,
  Search,
  Clock,
  Download,
  X,
  CheckCircle2,
  ShieldCheck,
  Loader2,
} from 'lucide-react';

const LEGACY_ACTION_MAP: Record<string, { actionType: string; title: string }> = {
  AI_LAB_CONFIG_UPDATED: {
    actionType: 'ai_config_updated',
    title: 'Обновлена конфигурация AI Lab',
  },
  CBR_KEY_RATE_SYNCED: {
    actionType: 'market_settings_updated',
    title: 'Синхронизация ключевой ставки ЦБ РФ',
  },
  PASSWORD_RESET: {
    actionType: 'password_changed',
    title: 'Сброс пароля пользователя',
  },
  CASCADE_DELETE_LOT: {
    actionType: 'lot_updated',
    title: 'Каскадное удаление объекта',
  },
  DELETE_ITEM: {
    actionType: 'lot_updated',
    title: 'Удаление записи из коллекции',
  },
};

const ACTION_FILTER_ALIASES: Record<string, string[]> = {
  buyer_selected: ['buyer_selected', 'buyer_matched', 'buyer_winner_selected'],
  lot_published: ['lot_published', 'packaging_published'],
  deal_closed: ['deal_closed', 'escrow_released', 'funds_released_closed'],
  legal_approved: ['legal_approved'],
  legal_rejected: ['legal_rejected'],
  buyer_applied: ['buyer_applied', 'buyer_bid_submitted'],
  pep_signed: ['pep_signed'],
  partner_submitted: ['partner_submitted', 'partner_application_submitted'],
  partner_approved: ['partner_approved', 'partner_application_decided'],
  curator_assigned: ['curator_assigned', 'lot_assigned_to_curator', 'seller_request_decided'],
  document_uploaded: ['document_uploaded', 'document_vault_action', 'doc_uploaded'],
  market_settings_updated: ['market_settings_updated', 'CBR_KEY_RATE_SYNCED'],
  ai_config_updated: ['ai_config_updated', 'AI_LAB_CONFIG_UPDATED'],
};

function normalizeAuditRow(raw: any, index: number): AuditLogEntry {
  const safeRaw = raw && typeof raw === 'object' ? raw : {};
  const legacyAction = String(safeRaw.action || '').trim();
  const legacyMapped = LEGACY_ACTION_MAP[legacyAction];

  const resolvedActionType = String(
    safeRaw.actionType || legacyMapped?.actionType || (legacyAction ? legacyAction.toLowerCase() : 'other')
  ).trim() || 'other';

  const resolvedActorRole = String(
    safeRaw.operatorRole || safeRaw.actorRole || (safeRaw.actorId === 'system' ? 'system' : 'system')
  ).trim();

  const resolvedOperatorName = String(
    safeRaw.operatorName ||
      safeRaw.actorName ||
      (resolvedActorRole === 'system' || safeRaw.actorId === 'system'
        ? 'SLA Sweeper / Система'
        : safeRaw.operatorId || safeRaw.actorId || safeRaw.performedBy || 'Системный процесс')
  ).trim();

  let parsedPayload: Record<string, any> | undefined =
    safeRaw.metadata && typeof safeRaw.metadata === 'object' && !Array.isArray(safeRaw.metadata)
      ? safeRaw.metadata
      : undefined;

  if (!parsedPayload && typeof safeRaw.payload === 'string' && safeRaw.payload.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(safeRaw.payload);
      if (obj && typeof obj === 'object') parsedPayload = obj;
    } catch {
      // ignore non-JSON payload
    }
  } else if (!parsedPayload && safeRaw.payload && typeof safeRaw.payload === 'object') {
    parsedPayload = safeRaw.payload;
  }

  const resolvedLotCode =
    safeRaw.lotCode ||
    safeRaw.targetLotCode ||
    (safeRaw.targetId && String(safeRaw.targetId).startsWith('U-') ? String(safeRaw.targetId) : undefined);

  const resolvedTitle = String(
    safeRaw.title ||
      legacyMapped?.title ||
      (legacyAction ? `Системное событие: ${legacyAction}` : `Операция: ${resolvedActionType}`)
  ).trim();

  const resolvedDescription = String(
    safeRaw.description ||
      (safeRaw.targetCollection ? `Коллекция: ${safeRaw.targetCollection}, ID: ${safeRaw.targetId || '—'}` : '') ||
      (safeRaw.targetEmailMasked ? `Субъект: ${safeRaw.targetEmailMasked}` : '') ||
      (parsedPayload ? JSON.stringify(parsedPayload) : 'Операция зафиксирована в журнале аудита')
  ).trim();

  const directAttachments: Array<{ name: string; url: string; objectKey?: string }> = Array.isArray(safeRaw.attachments)
    ? safeRaw.attachments
    : [];
  const rawFileKeys: string[] = [
    ...(Array.isArray(safeRaw.fileKeys) ? safeRaw.fileKeys : []),
    ...(Array.isArray(safeRaw.documentKeys) ? safeRaw.documentKeys : []),
    ...(Array.isArray(parsedPayload?.fileKeys) ? parsedPayload.fileKeys : []),
    ...(Array.isArray(parsedPayload?.documentKeys) ? parsedPayload.documentKeys : []),
    ...(typeof safeRaw.documentKey === 'string' && safeRaw.documentKey.trim() ? [safeRaw.documentKey.trim()] : []),
    ...(typeof safeRaw.fileKey === 'string' && safeRaw.fileKey.trim() ? [safeRaw.fileKey.trim()] : []),
    ...(typeof safeRaw.objectKey === 'string' && safeRaw.objectKey.trim() ? [safeRaw.objectKey.trim()] : []),
    ...(typeof parsedPayload?.documentKey === 'string' && parsedPayload.documentKey.trim() ? [parsedPayload.documentKey.trim()] : []),
    ...(typeof parsedPayload?.objectKey === 'string' && parsedPayload.objectKey.trim() ? [parsedPayload.objectKey.trim()] : []),
  ].filter(Boolean);

  const attachmentMap = new Map<string, { name: string; url: string; objectKey?: string }>();
  for (const att of directAttachments) {
    if (!att) continue;
    const key = att.objectKey || att.url || att.name;
    if (key) attachmentMap.set(key, att);
  }
  for (const fk of rawFileKeys) {
    if (!attachmentMap.has(fk)) {
      const fallbackName = String(parsedPayload?.fileName || safeRaw.fileName || fk.split('/').pop() || 'Документ.pdf');
      const fallbackUrl = String(parsedPayload?.certificateUrl || safeRaw.certificateUrl || fk);
      attachmentMap.set(fk, { name: fallbackName, url: fallbackUrl, objectKey: fk });
    }
  }
  const certUrl = String(parsedPayload?.certificateUrl || safeRaw.certificateUrl || '').trim();
  if (certUrl && !attachmentMap.has(certUrl)) {
    const certName = String(parsedPayload?.fileName || safeRaw.fileName || certUrl.split('/').pop() || 'Сертификат.pdf');
    attachmentMap.set(certUrl, {
      name: certName,
      url: certUrl,
      objectKey: typeof parsedPayload?.objectKey === 'string' ? parsedPayload.objectKey : undefined,
    });
  }

  return {
    id: String(safeRaw.id || `aud-${index}-${safeRaw.timestamp || '0'}`),
    timestamp: String(safeRaw.timestamp || safeRaw.createdAt || new Date(0).toISOString()),
    lotCode: resolvedLotCode ? String(resolvedLotCode) : undefined,
    dealId: safeRaw.dealId ? String(safeRaw.dealId) : undefined,
    operatorId: String(safeRaw.operatorId || safeRaw.actorId || safeRaw.performedBy || 'system'),
    operatorName: resolvedOperatorName,
    operatorRole: (['owner', 'curator', 'system', 'client'].includes(resolvedActorRole)
      ? resolvedActorRole
      : resolvedActorRole === 'employee'
      ? 'curator'
      : 'system') as AuditLogEntry['operatorRole'],
    actionType: resolvedActionType as AuditLogEntry['actionType'],
    title: resolvedTitle,
    description: resolvedDescription,
    attachments: Array.from(attachmentMap.values()),
    metadata: {
      ...(parsedPayload || {}),
      ...(safeRaw.category ? { category: safeRaw.category } : {}),
      ...(safeRaw.actionLabel ? { actionLabel: safeRaw.actionLabel } : {}),
    },
  };
}

export const AdminArchiveLogsPage: React.FC = () => {
  const { language } = useLanguage();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const isEmployee = Boolean(user && user.activeRole === 'employee' && user.role !== 'owner');
  const isOwner = Boolean(
    user &&
      (user.role === 'owner' ||
        user.role === 'admin' ||
        user.activeRole === 'owner' ||
        user.activeRole === 'admin' ||
        user.roles?.includes('owner'))
  );

  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>(searchParams.get('q') || '');
  const [selectedOperator, setSelectedOperator] = useState<string>('all');
  const [selectedActionType, setSelectedActionType] = useState<string>('all');
  const [selectedLog, setSelectedLog] = useState<AuditLogEntry | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);

  useEffect(() => {
    const urlQuery = searchParams.get('q') || '';
    setSearchQuery(urlQuery);
    setCurrentPage(1);
  }, [searchParams]);

  // Close inspector modal on Escape key (BUG-305)
  useEffect(() => {
    if (!selectedLog) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedLog(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedLog]);

  useEffect(() => {
    if (!user) return;
    let active = true;

    async function load() {
      setLoading(true);
      setLoadError(null);
      try {
        const [res, vaultRes] = await Promise.all([
          apiClient.get<{ items?: any[] }>('/api/data/audit_logs', { skipCache: true }),
          apiClient.get<{ items?: any[] }>('/api/data/documents_vault', { skipCache: true }).catch(() => ({ items: [] })),
        ]);
        const vaultDocs = Array.isArray(vaultRes?.items) ? vaultRes.items : [];
        const docsByEntityKey = new Map<string, Array<{ name: string; url: string; objectKey?: string; lotCode?: string }>>();
        for (const doc of vaultDocs) {
          if (!doc) continue;
          const docAttachment = {
            name: String(doc.name || 'Документ.pdf'),
            url: String(doc.cloudUrl || doc.objectKey || ''),
            objectKey: doc.objectKey || doc.storageKey || doc.key,
            lotCode: String(doc.lotCode || doc.lotId || doc.entityId || ''),
          };
          const keys = [doc.id, doc.lotCode, doc.lotId, doc.dealId, doc.entityId]
            .filter(Boolean)
            .map((k: any) => String(k).trim().toUpperCase());
          for (const k of keys) {
            const arr = docsByEntityKey.get(k) || [];
            if (!arr.some((a) => a.objectKey && a.objectKey === docAttachment.objectKey)) {
              arr.push(docAttachment);
              docsByEntityKey.set(k, arr);
            }
          }
        }

        const rawItems = Array.isArray(res?.items) ? res.items : [];
        const normalized = rawItems
          .map((row, idx) => {
            const entry = normalizeAuditRow(row, idx);
            if (!entry.attachments || entry.attachments.length === 0) {
              const lookupKeys = [
                entry.lotCode,
                entry.dealId,
                (row as any)?.lotId,
                (row as any)?.entityId,
                (row as any)?.targetId,
              ]
                .filter(Boolean)
                .map((k: any) => String(k).trim().toUpperCase());
              const matchedDocs = new Map<string, any>();
              for (const lk of lookupKeys) {
                for (const d of docsByEntityKey.get(lk) || []) {
                  matchedDocs.set(d.objectKey || d.name, d);
                }
              }
              if (matchedDocs.size > 0) {
                entry.attachments = Array.from(matchedDocs.values());
              }
            }
            return entry;
          })
          .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

        if (!active) return;

        if (isEmployee) {
          const employeeAliases = getEmployeeAliases(user);
          const [allLots, allDeals] = await Promise.all([
            LotsRepository.getAll({ includePendingApproval: true }),
            DealsRepository.getAll(),
          ]);
          const assignedLots = allLots.filter((l) => matchesEmployeeAliases(l, employeeAliases));
          const allowedLotCodes = new Set(assignedLots.map((l) => String(l.lotCode || '').toUpperCase()));
          const assignedDeals = allDeals.filter(
            (d) =>
              matchesEmployeeAliases(d, employeeAliases) ||
              (d.lotCode && allowedLotCodes.has(String(d.lotCode).toUpperCase()))
          );
          const allowedDealIds = new Set(assignedDeals.map((d) => String(d.dealId || '').toUpperCase()));
          const currentUserName = String(user?.name || '').toLowerCase();

          const scopedLogs = normalized.filter((log) => {
            if (log.lotCode && allowedLotCodes.has(String(log.lotCode).toUpperCase())) return true;
            if (log.dealId && allowedDealIds.has(String(log.dealId).toUpperCase())) return true;
            if (currentUserName && String(log.operatorName || '').toLowerCase().includes(currentUserName)) {
              return true;
            }
            return Boolean(log.operatorId && employeeAliases.has(String(log.operatorId)));
          });
          if (active) setLogs(scopedLogs);
        } else {
          setLogs(normalized);
        }
      } catch (err: any) {
        if (active) {
          setLoadError(err?.message || 'Не удалось загрузить журнал аудита');
          setLogs([]);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [user?.id, user?.role, user?.activeRole, isEmployee, user?.assignedEmployeeId, user?.name]);

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    setCurrentPage(1);
    if (value.trim()) {
      setSearchParams({ q: value }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  };

  const filteredLogs = useMemo(() => {
    return logs.filter((log) => {
      if (searchQuery.trim()) {
        const q = String(searchQuery || '').toLowerCase().replace(/^#/, '');
        const matchText =
          String(log.title ?? '').toLowerCase().includes(q) ||
          String(log.description ?? '').toLowerCase().includes(q) ||
          String(log.lotCode ?? '').toLowerCase().includes(q) ||
          String(log.dealId ?? '').toLowerCase().includes(q) ||
          String(log.operatorName ?? '').toLowerCase().includes(q) ||
          String(log.actionType ?? '').toLowerCase().includes(q);
        if (!matchText) return false;
      }

      if (selectedOperator !== 'all') {
        if (String(log.operatorName ?? '') !== selectedOperator) return false;
      }

      if (selectedActionType !== 'all') {
        const act = String(log.actionType ?? '');
        if (selectedActionType === 'pep_signed') {
          const cat = String((log.metadata as any)?.category ?? '');
          const label = String((log.metadata as any)?.actionLabel ?? log.title ?? '');
          const isPep =
            act === 'pep_signed' ||
            cat === 'pep' ||
            label.includes('ПЭП') ||
            String(log.title ?? '').includes('ПЭП');
          if (!isPep) return false;
        } else {
          const accepted = ACTION_FILTER_ALIASES[selectedActionType] || [selectedActionType];
          if (!accepted.includes(act)) return false;
        }
      }

      return true;
    });
  }, [logs, searchQuery, selectedOperator, selectedActionType]);

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedLogs = filteredLogs.slice((safePage - 1) * pageSize, safePage * pageSize);

  const formatTimestamp = (iso: string) => {
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso || '—');
      return d.toLocaleString('ru-RU', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return String(iso || '—');
    }
  };

  const getActionBadgeColor = (action?: string) => {
    switch (action) {
      case 'legal_approved':
      case 'lot_published':
      case 'packaging_published':
      case 'escrow_released':
      case 'deal_closed':
      case 'funds_released_closed':
      case 'credit_limit_granted':
      case 'curator_assigned':
      case 'seller_request_decided':
      case 'partner_approved':
      case 'partner_application_decided':
      case 'investor_application_decided':
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
      case 'escrow_transferred_to_bank':
      case 'escrow_funds_deposited':
      case 'signing_proof_uploaded':
      case 'document_uploaded':
      case 'document_vault_action':
      case 'pep_signed':
      case 'vip_telegram_broadcast':
        return 'bg-sky-50 text-sky-800 border-sky-200';
      case 'deal_cancelled_relisted':
      case 'legal_rejected':
      case 'sla_drop_closed':
        return 'bg-rose-50 text-rose-800 border-rose-200';
      case 'doc_requested':
      case 'seller_request_submitted':
      case 'partner_submitted':
      case 'partner_application_submitted':
      case 'investor_application_submitted':
      case 'buyer_applied':
      case 'buyer_bid_submitted':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      default:
        return 'bg-slate-100 text-slate-800 border-slate-200';
    }
  };

  const handleExportAuditCsv = () => {
    if (filteredLogs.length === 0) return;

    const headers = [
      'ID',
      'Timestamp_ISO',
      'LotCode',
      'DealID',
      'Operator',
      'Role',
      'ActionType',
      'Title',
      'Description',
    ];
    // Neutralize CSV formula injection (=, +, -, @) and escape quotes (BUG-341)
    const escapeCsv = (val: unknown) => {
      const str = String(val ?? '');
      const neutralized = /^[=+\-@]/.test(str) ? `'${str}` : str;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };

    const rows = filteredLogs.map((l) =>
      [
        escapeCsv(l.id),
        escapeCsv(l.timestamp),
        escapeCsv(l.lotCode || ''),
        escapeCsv(l.dealId || ''),
        escapeCsv(l.operatorName),
        escapeCsv(l.operatorRole),
        escapeCsv(l.actionType),
        escapeCsv(l.title),
        escapeCsv(l.description),
      ].join(';')
    );
    const csvContent = '\uFEFF' + [headers.join(';'), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const blobUrl = URL.createObjectURL(blob);
    const fileName = `DomExit_Audit_Journal_${new Date().toISOString().slice(0, 10)}.csv`;

    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

    setExportNotice(
      `Выгружено записей в CSV-реестр: ${filteredLogs.length} (${fileName})`
    );
    setTimeout(() => setExportNotice(null), 4000);
  };

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 text-slate-900 pb-20">
      {/* Sidebar */}
      <AdminSidebar />

      {/* Main Container */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <AdminHeader
          title={
            language === 'ru'
              ? 'Архив сделок и журнал решений'
              : 'Deals Archive & Decision Audit Log'
          }
          subtitle={
            isEmployee
              ? language === 'en'
                ? 'Personal operational log for your assigned properties'
                : 'Персональный журнал операционных действий по закрепленным за вами объектам'
              : language === 'en'
              ? 'End-to-end registry of legal, banking, and operational actions with timestamps'
              : 'Сквозной реестр юридических, банковских и операционных действий с фиксацией времени'
          }
        />

        <div className="p-4 sm:p-6 space-y-6 max-w-7xl">
          {exportNotice && (
            <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{exportNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setExportNotice(null)}
                className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          {/* Top Filter and Search Bar */}
          <div className="bg-white border border-slate-200 rounded-3xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
              {/* Search Bar */}
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Поиск по коду лота (#U-10566), сделке, ФИО сотрудника или событию..."
                  className="w-full pl-10 pr-8 py-2.5 rounded-xl border border-slate-200 text-xs bg-slate-50 focus:bg-white focus:outline-none focus:border-emerald-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => handleSearchChange('')}
                    aria-label="Очистить поиск"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Operator Filter */}
              <select
                value={selectedOperator}
                onChange={(e) => {
                  setSelectedOperator(e.target.value);
                  setCurrentPage(1);
                }}
                className="px-3 py-2.5 rounded-xl border border-slate-200 text-xs bg-slate-50 text-slate-800 focus:bg-white cursor-pointer"
              >
                <option value="all">Все сотрудники и операторы</option>
                {Array.from(new Set(logs.map((l) => l.operatorName))).map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>

              {/* Action Type Filter */}
              <select
                value={selectedActionType}
                onChange={(e) => {
                  setSelectedActionType(e.target.value);
                  setCurrentPage(1);
                }}
                className="px-3 py-2.5 rounded-xl border border-slate-200 text-xs bg-slate-50 text-slate-800 focus:bg-white cursor-pointer"
              >
                <option value="all">Все типы решений</option>
                <option value="lot_created">Создание объектов</option>
                <option value="lot_updated">Обновление объектов</option>
                <option value="curator_assigned">Назначение куратора</option>
                <option value="legal_approved">Юр. одобрение</option>
                <option value="legal_rejected">Юр. отклонение</option>
                <option value="doc_requested">Запрос доп. документов</option>
                <option value="document_uploaded">Документы и хранилище</option>
                <option value="lot_published">Публикация в каталоге</option>
                <option value="buyer_applied">Предложения покупателей</option>
                <option value="buyer_selected">Отбор покупателя</option>
                <option value="pep_signed">Подписание ПЭП (63-ФЗ)</option>
                <option value="deal_closed">Закрытие сделки / СБР</option>
                <option value="sla_drop_closed">Автозакрытие дропов SLA</option>
                <option value="other">Прочее</option>
                {isOwner && (
                  <>
                    <option value="partner_submitted">Заявки B2B-партнеров</option>
                    <option value="partner_approved">Аккредитация B2B-партнеров</option>
                    <option value="employee_created">Создание сотрудников</option>
                    <option value="employee_updated">Обновление сотрудников</option>
                    <option value="market_settings_updated">Обновление ставок ЦБ / рынка</option>
                    <option value="ai_config_updated">Конфигурация AI Lab</option>
                    <option value="auth_login">Входы в систему</option>
                    <option value="auth_register">Регистрации</option>
                  </>
                )}
              </select>

              {/* CSV Export CTA */}
              <button
                type="button"
                disabled={filteredLogs.length === 0}
                onClick={handleExportAuditCsv}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Экспорт CSV</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1 border-t border-slate-100">
              <div className="flex items-center gap-2">
                <span>
                  Найдено записей: <strong className="text-slate-900">{filteredLogs.length}</strong> из{' '}
                  {logs.length}
                </span>
                {isEmployee && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold">
                    <ShieldCheck className="w-3 h-3" />
                    Контур куратора
                  </span>
                )}
              </div>
              <div className="flex items-center space-x-1.5 text-emerald-700 font-semibold text-xs">
                <Clock className="w-3.5 h-3.5 text-emerald-600" />
                <span>Хронология: по убыванию даты (новейшие сверху)</span>
              </div>
            </div>
          </div>

          {/* Logs Table */}
          <div className="bg-white border border-slate-200 rounded-3xl shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-xs border-b border-slate-200">
                  <tr>
                    <th className="py-3.5 px-4 font-bold">Точное время (Timestamp)</th>
                    <th className="py-3.5 px-4 font-bold">Лот / Сделка</th>
                    <th className="py-3.5 px-4 font-bold">Ответственный оператор</th>
                    <th className="py-3.5 px-4 font-bold">Принятое решение / Событие</th>
                    <th className="py-3.5 px-4 font-bold">Файлы / Приложения</th>
                    <th className="py-3.5 px-4 text-right font-bold">Действие</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-500 text-xs">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                          <span>Загрузка журнала решений...</span>
                        </span>
                      </td>
                    </tr>
                  ) : loadError ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-rose-600 text-xs font-semibold">
                        {loadError}
                      </td>
                    </tr>
                  ) : filteredLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-500 text-xs">
                        По заданным параметрам фильтрации записей в журнале аудита не найдено.
                      </td>
                    </tr>
                  ) : (
                    paginatedLogs.map((log) => (
                      <tr
                        key={log.id}
                        onClick={() => setSelectedLog(log)}
                        className="hover:bg-slate-50/80 transition-colors cursor-pointer group"
                      >
                        {/* Timestamp */}
                        <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                          <div className="flex items-center space-x-1.5">
                            <Clock className="w-3.5 h-3.5 text-slate-400 group-hover:text-emerald-600" />
                            <span>{formatTimestamp(log.timestamp)}</span>
                          </div>
                        </td>

                        {/* Lot / Deal */}
                        <td className="py-3 px-4 font-mono">
                          {log.lotCode && (
                            <span className="font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded text-xs mr-1.5">
                              #{log.lotCode}
                            </span>
                          )}
                          {log.dealId && (
                            <span className="text-xs text-slate-500 block sm:inline">
                              {log.dealId}
                            </span>
                          )}
                          {!log.lotCode && !log.dealId && (
                            <span className="text-xs text-slate-400">Общий контур</span>
                          )}
                        </td>

                        {/* Operator */}
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{log.operatorName}</div>
                          <span className="text-xs text-slate-500">
                            {log.operatorRole === 'curator'
                              ? 'Куратор отдела выходов'
                              : log.operatorRole === 'owner'
                              ? 'Владелец платформы'
                              : log.operatorRole === 'client'
                              ? 'Клиент / Заявитель'
                              : 'Системный шлюз'}
                          </span>
                        </td>

                        {/* Decision & Title */}
                        <td className="py-3 px-4 max-w-md">
                          <div className="flex items-center space-x-2">
                            <span
                              className={`px-2 py-0.5 rounded border text-xs font-bold ${getActionBadgeColor(
                                log.actionType
                              )}`}
                            >
                              {log.title}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 mt-1 line-clamp-1">
                            {log.description}
                          </p>
                        </td>

                        {/* Attachments */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          {log.attachments && log.attachments.length > 0 ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const first: any = log.attachments![0];
                                if (first?.objectKey) {
                                  void openSignedDocument({
                                    objectKey: first.objectKey,
                                    fileName: first.name,
                                    lotCode: first.lotCode || log.lotCode || log.dealId,
                                    fallbackUrl: first.url,
                                    mode: 'download',
                                  });
                                } else if (first?.url) {
                                  FileManager.downloadFile(first.name, first.url);
                                } else {
                                  setSelectedLog(log);
                                }
                              }}
                              className="inline-flex items-center space-x-1 text-emerald-700 hover:bg-emerald-100 font-semibold bg-emerald-50 px-2.5 py-1 rounded text-xs border border-emerald-200 cursor-pointer transition-colors"
                              title={log.attachments[0]?.name || 'Открыть документ'}
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span>{log.attachments.length} файл(а)</span>
                            </button>
                          ) : (
                            <span className="text-slate-400 text-xs">Нет файлов</span>
                          )}
                        </td>

                        {/* Action */}
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedLog(log);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                          >
                            Подробнее
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="border-t border-slate-100 px-4 py-2 bg-slate-50/50">
              <PaginationControls
                currentPage={safePage}
                totalPages={totalPages}
                totalItems={filteredLogs.length}
                pageSize={pageSize}
                onPageChange={(p) => setCurrentPage(p)}
                onPageSizeChange={(sz) => {
                  setPageSize(sz);
                  setCurrentPage(1);
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Log Detail Inspector Modal */}
      {selectedLog && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 space-y-5 shadow-2xl animate-scale-in max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <FileText className="w-5 h-5 text-emerald-600" />
                <h3 className="text-base font-bold text-slate-900">
                  Карточка операции и протокол решения
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                aria-label="Закрыть карточку операции"
                className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              {/* Event Badge & Title */}
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                <div className="flex justify-between items-start gap-2">
                  <span
                    className={`px-2.5 py-1 rounded-lg border font-bold text-xs ${getActionBadgeColor(
                      selectedLog.actionType
                    )}`}
                  >
                    {selectedLog.title}
                  </span>
                  <span className="font-mono text-slate-500 text-xs shrink-0">
                    ID: {selectedLog.id}
                  </span>
                </div>
                <p className="text-xs text-slate-700 leading-relaxed pt-1">
                  {selectedLog.description}
                </p>
              </div>

              {/* Metadata Grid */}
              <div className="grid grid-cols-2 gap-3 p-4 bg-slate-50 rounded-2xl border border-slate-200">
                <div>
                  <span className="text-slate-500 block">Точное время операции:</span>
                  <strong className="text-slate-900 font-mono">
                    {formatTimestamp(selectedLog.timestamp)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Ответственный оператор:</span>
                  <strong className="text-slate-900">{selectedLog.operatorName}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Код объекта (Лот):</span>
                  {selectedLog.lotCode ? (
                    <Link
                      to={`/admin/legal-audit/${selectedLog.lotCode}`}
                      onClick={() => setSelectedLog(null)}
                      className="text-indigo-700 hover:underline font-bold font-mono"
                    >
                      #{selectedLog.lotCode} →
                    </Link>
                  ) : (
                    <strong className="text-slate-700 font-mono">Общий контур</strong>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Номер сделки (CRM):</span>
                  {selectedLog.dealId ? (
                    <Link
                      to={`/admin/closing/${selectedLog.dealId}`}
                      onClick={() => setSelectedLog(null)}
                      className="text-emerald-700 hover:underline font-bold font-mono"
                    >
                      {selectedLog.dealId} →
                    </Link>
                  ) : (
                    <strong className="text-slate-800 font-mono">N/A</strong>
                  )}
                </div>
              </div>

              {/* Additional Context Metadata if available */}
              {selectedLog.metadata && Object.keys(selectedLog.metadata).length > 0 && (
                <div className="p-4 bg-indigo-50/50 rounded-2xl border border-indigo-200 space-y-2">
                  <span className="font-bold text-indigo-900 uppercase tracking-wider text-xs block">
                    Параметры и числовые показатели:
                  </span>
                  <div className="grid grid-cols-2 gap-2 text-slate-800">
                    {Object.entries(selectedLog.metadata).map(([k, v]) => (
                      <div key={k}>
                        <span className="text-slate-500 block capitalize">{k}:</span>
                        <strong>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Attached Scans and Documents */}
              {selectedLog.attachments && selectedLog.attachments.length > 0 && (
                <div className="space-y-2">
                  <span className="font-bold text-slate-800 uppercase tracking-wider text-xs block">
                    Прикрепленные сканы и протоколы ({selectedLog.attachments.length}):
                  </span>
                  <div className="space-y-2">
                    {selectedLog.attachments.map((f, i) => (
                      <div
                        key={i}
                        className="p-3 bg-white border border-slate-200 rounded-xl flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center space-x-2 truncate">
                          <FileText className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span className="font-medium text-slate-800 truncate">{f.name}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const att: any = f;
                            if (att.objectKey) {
                              openSignedDocument({
                                objectKey: att.objectKey,
                                fileName: att.name,
                                lotCode: att.lotCode || selectedLog.lotCode || selectedLog.dealId,
                                fallbackUrl: att.url,
                                mode: 'download',
                              });
                            } else {
                              FileManager.downloadFile(f.name, f.url);
                            }
                          }}
                          className="px-3 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-bold hover:bg-emerald-100 transition-colors flex items-center space-x-1 shrink-0 cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>Скачать</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSelectedLog(null)}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 text-white font-bold text-xs hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  Закрыть карточку
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
