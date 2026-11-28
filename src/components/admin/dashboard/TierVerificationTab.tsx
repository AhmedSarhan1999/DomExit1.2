import React, { useState, useEffect } from 'react';
import {
  Award,
  CheckCircle2,
  XCircle,
  FileText,
  ExternalLink,
  Clock,
  AlertCircle,
  Loader2,
  Search,
  Filter,
  ShieldCheck,
  Building,
  CreditCard,
  Archive,
  RefreshCw,
  Bot,
  Sparkles,
} from 'lucide-react';
import { apiClient } from '../../../services/apiClient';
import { clientCache } from '../../../services/clientCache';
import { TierVerificationRequest } from '../../../types';
import { TierVerificationRepository } from '../../../dal/repositories/TierVerificationRepository';
import { PaginationControls } from '../PaginationControls';
import { formatRubles } from '../../../utils/formatters';

export interface TierVerificationTabProps {
  operatorName: string;
  showToast: (msg: string) => void;
  showError: (msg: string) => void;
  onPendingCountChange?: (count: number) => void;
}

export const TierVerificationTab: React.FC<TierVerificationTabProps> = ({
  operatorName,
  showToast,
  showError,
  onPendingCountChange,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'pending' | 'archive'>('pending');
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [openingDocId, setOpeningDocId] = useState<string | null>(null);

  // Pagination & Filtering
  const [items, setItems] = useState<TierVerificationRequest[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(25);
  const [pendingCount, setPendingCount] = useState<number>(0);

  // Rejection Modal State
  const [rejectingItem, setRejectingItem] = useState<TierVerificationRequest | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');
  const [rejectError, setRejectError] = useState<string | null>(null);

  // Approval Modal State (Replaces window.confirm)
  const [approvingItem, setApprovingItem] = useState<TierVerificationRequest | null>(null);

  // AI Verification State (Yandex Vision OCR + YandexGPT Lite)
  const [aiVerifications, setAiVerifications] = useState<Record<string, any>>({});
  const [aiVerifyError, setAiVerifyError] = useState<Record<string, string>>({});
  const [verifyingId, setVerifyingId] = useState<string | null>(null);

  const handleVerifyWithAi = async (req: TierVerificationRequest) => {
    setVerifyingId(req.id);
    setAiVerifyError((prev) => {
      const next = { ...prev };
      delete next[req.id];
      return next;
    });
    try {
      const res = await apiClient.aiLab.verifyBuyerProof({
        targetType: 'tier_request',
        targetId: req.id,
        objectKey: req.documentKey,
      });
      const v = res?.verification || (res as any)?.result;
      if (res?.ok && v) {
        setAiVerifications((prev) => ({
          ...prev,
          [req.id]: v,
        }));
        showToast(
          v.isCached
            ? '✓ Результат проверки загружен из кэша (0 ₽)'
            : '✓ ИИ-проверка документа завершена успешно!'
        );
      } else {
        throw new Error((res as any)?.error || (res as any)?.message || 'Не удалось выполнить проверку документа');
      }
    } catch (err: any) {
      const errMsg =
        err?.status === 403 || err?.message?.includes('AI_FEATURE_DISABLED') || err?.error === 'AI_FEATURE_DISABLED'
          ? 'Модуль ИИ-проверки платежеспособности отключен в настройках платформы.'
          : err?.message || 'Ошибка запуска ИИ-проверки документа';
      setAiVerifyError((prev) => ({ ...prev, [req.id]: errMsg }));
      showError(errMsg);
    } finally {
      setVerifyingId(null);
    }
  };

  const loadData = async (targetSubTab = activeSubTab, targetPage = page, targetLimit = limit) => {
    setLoading(true);
    try {
      const res = await TierVerificationRepository.getRequests({
        status: targetSubTab,
        page: targetPage,
        limit: targetLimit,
      });

      setItems(res.items || []);
      setTotal(res.total || 0);

      // Also get pending count for tab badge
      if (targetSubTab === 'pending') {
        setPendingCount(res.total || 0);
        onPendingCountChange?.(res.total || 0);
      } else {
        // Query pending count in background
        TierVerificationRepository.getRequests({ status: 'pending', limit: 1 })
          .then((pRes) => {
            setPendingCount(pRes.total || 0);
            onPendingCountChange?.(pRes.total || 0);
          })
          .catch(() => {});
      }
    } catch (err: any) {
      showError(err.message || 'Не удалось загрузить заявки на верификацию');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData(activeSubTab, page, limit);
  }, [activeSubTab, page, limit]);

  const handleSubTabChange = (newSubTab: 'pending' | 'archive') => {
    setActiveSubTab(newSubTab);
    setPage(1);
  };

  const handleOpenDocument = async (req: TierVerificationRequest) => {
    setOpeningDocId(req.id);
    try {
      const downloadUrl = await TierVerificationRepository.getDocumentUrl(req.id);
      if (downloadUrl) {
        window.open(downloadUrl, '_blank', 'noopener,noreferrer');
      } else {
        throw new Error('Ссылка на документ недоступна');
      }
    } catch (err: any) {
      showError(err.message || 'Не удалось открыть документ (истек срок ссылки или ошибка S3)');
    } finally {
      setOpeningDocId(null);
    }
  };

  const handleApprove = (req: TierVerificationRequest) => {
    setApprovingItem(req);
  };

  const handleConfirmApprove = async () => {
    if (!approvingItem) return;
    const req = approvingItem;
    const investorName = req.userName || req.userEmail || 'инвестора';

    setActionLoadingId(req.id);
    try {
      await TierVerificationRepository.makeDecision(req.id, 'approved');
      clientCache.invalidatePrefix('/api/tier-requests');
      
      // Optimistic list update
      if (activeSubTab === 'pending') {
        setItems((prev) => prev.filter((item) => item.id !== req.id));
        setPendingCount((prev) => Math.max(0, prev - 1));
        onPendingCountChange?.(Math.max(0, pendingCount - 1));
      } else {
        setItems((prev) =>
          prev.map((item) => (item.id === req.id ? { ...item, status: 'approved' } : item))
        );
      }

      showToast(`Статус Gold успешно подтвержден для ${investorName}!`);
      setApprovingItem(null);
      await loadData();
    } catch (err: any) {
      showError(err.message || 'Не удалось подтвердить статус Gold');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectingItem) return;
    const trimmed = rejectReason.trim();
    if (trimmed.length < 3) {
      setRejectError('Укажите причину отказа (минимум 3 символа)');
      return;
    }

    const targetId = rejectingItem.id;
    setActionLoadingId(targetId);
    setRejectError(null);
    try {
      await TierVerificationRepository.makeDecision(targetId, 'rejected', trimmed);
      clientCache.invalidatePrefix('/api/tier-requests');

      // Optimistic list update
      if (activeSubTab === 'pending') {
        setItems((prev) => prev.filter((item) => item.id !== targetId));
        setPendingCount((prev) => Math.max(0, prev - 1));
        onPendingCountChange?.(Math.max(0, pendingCount - 1));
      } else {
        setItems((prev) =>
          prev.map((item) => (item.id === targetId ? { ...item, status: 'rejected', reviewNote: trimmed } : item))
        );
      }

      showToast(`Заявка ${targetId} отклонена.`);
      setRejectingItem(null);
      setRejectReason('');
      await loadData();
    } catch (err: any) {
      setRejectError(err.message || 'Не удалось отклонить заявку');
    } finally {
      setActionLoadingId(null);
    }
  };

  const totalPages = Math.ceil(total / limit) || 1;

  return (
    <div className="space-y-6">
      {/* 1. Header Banner */}
      <div className="bg-white rounded-3xl p-6 sm:p-7 border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center space-x-2">
            <span className="px-3 py-1 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-black uppercase tracking-wider flex items-center space-x-1.5">
              <Award className="w-3.5 h-3.5 text-amber-600" />
              <span>ИНВЕСТИЦИОННЫЙ РЕГЛАМЕНТ & ХРАНИЛИЩЕ 152-ФЗ</span>
            </span>
            {pendingCount > 0 && (
              <span className="px-2.5 py-0.5 rounded-full bg-red-500 text-white font-black text-xs animate-pulse">
                {pendingCount} {pendingCount === 1 ? 'новая' : 'новых'}
              </span>
            )}
          </div>
          <h2 className="text-xl font-black text-slate-900 tracking-tight">
            Верификация платежеспособности инвесторов (Статус Gold)
          </h2>
          <p className="text-xs text-slate-500 max-w-2xl leading-relaxed">
            Проверка выписок 100% собственных средств и писем об одобрении ипотеки. После одобрения инвестору автоматически присваивается ранг Gold с ранним доступом к стадии P1.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadData()}
          disabled={loading}
          className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors flex items-center space-x-1.5 shrink-0 self-start md:self-auto cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Обновить</span>
        </button>
      </div>

      {/* 2. Sub-Tabs */}
      <div className="flex items-center space-x-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => handleSubTabChange('pending')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center space-x-2 cursor-pointer ${
            activeSubTab === 'pending'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>Ожидают проверки</span>
          {pendingCount > 0 && (
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                activeSubTab === 'pending' ? 'bg-white/20 text-white' : 'bg-red-100 text-red-700'
              }`}
            >
              {pendingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => handleSubTabChange('archive')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center space-x-2 cursor-pointer ${
            activeSubTab === 'archive'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Archive className="w-4 h-4" />
          <span>Архив решений</span>
        </button>
      </div>

      {/* 3. Requests Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-slate-500 text-xs">
            <Loader2 className="w-7 h-7 text-indigo-600 animate-spin mx-auto mb-2" />
            <span>Загрузка заявок на верификацию...</span>
          </div>
        ) : items.length === 0 ? (
          <div className="py-16 text-center text-slate-500 text-xs">
            <Award className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="font-bold text-slate-700">
              {activeSubTab === 'pending'
                ? 'Нет заявок, ожидающих рассмотрения'
                : 'В архиве пока нет обработанных заявок'}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              {activeSubTab === 'pending'
                ? 'Все заявки инвесторов рассмотрены кураторами.'
                : 'Здесь будут отображаться одобренные и отклоненные заявки.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-700">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4 font-bold">Дата подачи</th>
                  <th className="py-3 px-4 font-bold">Инвестор</th>
                  <th className="py-3 px-4 font-bold">Тип подтверждения</th>
                  <th className="py-3 px-4 font-bold">Заявленный бюджет</th>
                  <th className="py-3 px-4 font-bold">Документ (S3)</th>
                  {activeSubTab === 'archive' ? (
                    <>
                      <th className="py-3 px-4 font-bold">Статус / Решение</th>
                      <th className="py-3 px-4 font-bold">Куратор</th>
                    </>
                  ) : (
                    <th className="py-3 px-4 font-bold text-right">Действия</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((req) => {
                  const isPending = req.status === 'pending';
                  const isApproved = req.status === 'approved';
                  const isRejected = req.status === 'rejected';

                  return (
                    <React.Fragment key={req.id}>
                      <tr className="hover:bg-slate-50/60 transition-colors">
                      {/* Date */}
                      <td className="py-3.5 px-4 font-mono text-slate-600">
                        <div>{new Date(req.createdAt).toLocaleDateString('ru-RU')}</div>
                        <div className="text-[10px] text-slate-400">
                          {new Date(req.createdAt).toLocaleTimeString('ru-RU', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </div>
                      </td>

                      {/* Client */}
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900">{req.userName || 'Инвестор'}</div>
                        <div className="text-[11px] text-slate-500 font-mono">{req.userEmail}</div>
                        <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                          ID: {req.userId?.slice(-6) || 'usr'} • Ранг: {isApproved ? 'GOLD' : req.currentTier.toUpperCase()}
                        </div>
                      </td>

                      {/* Proof Type */}
                      <td className="py-3.5 px-4">
                        {req.proofType === 'cash_100_statement' ? (
                          <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold">
                            <CreditCard className="w-3 h-3 text-emerald-600" />
                            <span>100% средств</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 border border-blue-200 text-[11px] font-bold">
                            <Building className="w-3 h-3 text-blue-600" />
                            <span>Ипотека банка</span>
                          </span>
                        )}
                        {req.comment && (
                          <div className="text-[10px] text-slate-500 italic mt-1 max-w-[200px] truncate" title={req.comment}>
                            «{req.comment}»
                          </div>
                        )}
                      </td>

                      {/* Declared Budget */}
                      <td className="py-3.5 px-4 font-mono font-bold text-slate-900 text-sm">
                        {formatRubles(req.declaredBudgetRub)}
                      </td>

                      {/* Document Viewer Button */}
                      <td className="py-3.5 px-4">
                        <button
                          type="button"
                          disabled={openingDocId === req.id}
                          onClick={() => handleOpenDocument(req)}
                          className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-indigo-700 font-bold text-[11px] transition-colors flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                          title={`Открыть зашифрованный файл: ${req.documentName}`}
                        >
                          {openingDocId === req.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                          ) : (
                            <FileText className="w-3.5 h-3.5 text-indigo-600" />
                          )}
                          <span className="truncate max-w-[120px]">{req.documentName}</span>
                          <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
                        </button>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          {(req.documentSize / (1024 * 1024)).toFixed(2)} МБ • 5-мин токен
                        </div>
                      </td>

                      {/* Archive Columns */}
                      {activeSubTab === 'archive' && (
                        <>
                          <td className="py-3.5 px-4">
                            {isApproved ? (
                              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-900 border border-amber-300 text-[11px] font-black">
                                <CheckCircle2 className="w-3.5 h-3.5 text-amber-600" />
                                <span>🥇 Одобрено (Gold)</span>
                              </span>
                            ) : (
                              <div>
                                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-red-50 text-red-800 border border-red-200 text-[11px] font-bold">
                                  <XCircle className="w-3.5 h-3.5 text-red-600" />
                                  <span>Отклонено</span>
                                </span>
                                {req.reviewNote && (
                                  <div className="text-[11px] text-red-700 mt-1 max-w-[200px]" title={req.reviewNote}>
                                    Причина: {req.reviewNote}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-[11px] text-slate-600">
                            <div className="font-bold text-slate-800">{req.reviewedByName || 'Куратор'}</div>
                            {req.reviewedAt && (
                              <div className="text-[10px] text-slate-400 font-mono">
                                {new Date(req.reviewedAt).toLocaleDateString('ru-RU')}{' '}
                                {new Date(req.reviewedAt).toLocaleTimeString('ru-RU', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </div>
                            )}
                          </td>
                        </>
                      )}

                      {/* Pending Actions */}
                      {activeSubTab === 'pending' && (
                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end space-x-2">
                            <button
                              type="button"
                              disabled={verifyingId === req.id}
                              onClick={() => handleVerifyWithAi(req)}
                              className="px-2.5 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs transition-colors flex items-center space-x-1 cursor-pointer disabled:opacity-50"
                              title="Проверить выписку/одобрение через OCR + YandexGPT Lite"
                            >
                              {verifyingId === req.id ? (
                                <Loader2 className="w-3 h-3 animate-spin text-indigo-600" />
                              ) : (
                                <Bot className="w-3.5 h-3.5 text-indigo-600" />
                              )}
                              <span>ИИ-проверка</span>
                            </button>

                            <button
                              type="button"
                              disabled={actionLoadingId === req.id}
                              onClick={() => handleApprove(req)}
                              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors flex items-center space-x-1 shadow-2xs cursor-pointer disabled:opacity-50"
                              title="Присвоить ранг Gold и открыть доступ к стадии P1"
                            >
                              {actionLoadingId === req.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                              <span>Одобрить Gold</span>
                            </button>

                            <button
                              type="button"
                              disabled={actionLoadingId === req.id}
                              onClick={() => {
                                setRejectingItem(req);
                                setRejectReason('');
                                setRejectError(null);
                              }}
                              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-red-50 text-red-700 font-bold text-xs border border-slate-200 hover:border-red-200 transition-colors flex items-center space-x-1 cursor-pointer disabled:opacity-50"
                              title="Отклонить с указанием причины"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Отклонить</span>
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>

                    {aiVerifyError[req.id] && (
                      <tr key={`ai-err-${req.id}`} className="bg-rose-50/50 border-b border-rose-100">
                        <td colSpan={activeSubTab === 'archive' ? 7 : 6} className="py-2.5 px-4">
                          <div className="flex items-center space-x-2 text-xs text-rose-800">
                            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                            <span><strong>Ошибка ИИ-проверки:</strong> {aiVerifyError[req.id]}</span>
                          </div>
                        </td>
                      </tr>
                    )}

                    {aiVerifications[req.id] && (() => {
                      const v = aiVerifications[req.id];
                      const ext = v.extracted || v;
                      const isMatch = ext.nameMatchStatus === 'exact' || ext.nameMatchStatus === 'matches';
                      const isPartial = ext.nameMatchStatus === 'partial';

                      return (
                        <tr key={`ai-${req.id}`} className="bg-indigo-50/40 border-b border-indigo-100">
                          <td colSpan={activeSubTab === 'archive' ? 7 : 6} className="py-2.5 px-4">
                            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                              <div className="flex flex-wrap items-center gap-3">
                                <div className="flex items-center space-x-1.5 font-black text-indigo-900">
                                  <Bot className="w-4 h-4 text-indigo-600" />
                                  <span>YandexGPT Lite аудит документа:</span>
                                </div>

                                <div className="flex items-center space-x-1">
                                  <span className="text-slate-500">Банк:</span>
                                  <span className="font-bold text-slate-800">
                                    {ext.bankName || ext.bankNameRu || 'Не определён'}
                                  </span>
                                </div>

                                <div className="flex items-center space-x-1">
                                  <span className="text-slate-500">Сумма в документе:</span>
                                  <span className="font-mono font-bold text-slate-900">
                                    {formatRubles(ext.confirmedAmountRub || ext.extractedAmountRub || 0)}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                      ext.amountSufficient ?? ext.budgetSufficient
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : 'bg-rose-100 text-rose-800'
                                    }`}
                                  >
                                    {ext.amountSufficient ?? ext.budgetSufficient
                                      ? '✓ Достаточно'
                                      : '⚠ Меньше бюджета'}
                                  </span>
                                </div>

                                <div className="flex items-center space-x-1">
                                  <span className="text-slate-500">ФИО:</span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                      isMatch
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : isPartial
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-rose-100 text-rose-800'
                                    }`}
                                  >
                                    {isMatch
                                      ? '✓ Совпадает'
                                      : isPartial
                                      ? '~ Частично'
                                      : '⚠ Не совпадает'}
                                  </span>
                                  {(ext.holderFullName || ext.extractedNameRu) && (
                                    <span className="text-slate-600 font-mono text-[11px]">
                                      ({ext.holderFullName || ext.extractedNameRu})
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center space-x-1">
                                  <span className="text-slate-500">Срок:</span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                      ext.isExpired
                                        ? 'bg-rose-100 text-rose-800'
                                        : 'bg-emerald-100 text-emerald-800'
                                    }`}
                                  >
                                    {ext.isExpired ? '⚠ Истёк' : '✓ Действует'}
                                  </span>
                                  {ext.expiryDate && (
                                    <span className="text-slate-500 text-[10px]">
                                      до {ext.expiryDate}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center space-x-2 text-[10px] text-slate-500 font-mono">
                                {v.isCached ? (
                                  <span className="bg-slate-200/80 px-1.5 py-0.5 rounded text-slate-700">
                                    Кэш (0 ₽)
                                  </span>
                                ) : (
                                  <span>~{v.estimatedCostRub} ₽</span>
                                )}
                                <span>{v.inputTokens || 0} токенов</span>
                              </div>
                            </div>
                            {ext.summaryRu && (
                              <p className="mt-1.5 text-[11px] text-indigo-950 font-sans">
                                <strong className="text-indigo-900">Вывод ИИ:</strong>{' '}
                                {ext.summaryRu}
                              </p>
                            )}
                            {ext.recommendationRu && (
                              <p className="mt-1 text-[11px] text-emerald-900 font-sans">
                                <strong className="text-emerald-800">Рекомендация:</strong>{' '}
                                {ext.recommendationRu}
                              </p>
                            )}
                            {Array.isArray(ext.warnings) && ext.warnings.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {ext.warnings.map((w: string, idx: number) => (
                                  <span key={idx} className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-semibold">
                                    ⚠ {w}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })()}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* 4. Pagination Controls */}
        <PaginationControls
          currentPage={page}
          totalPages={totalPages}
          totalItems={total}
          pageSize={limit}
          onPageChange={(newPage) => setPage(newPage)}
          onPageSizeChange={(newLimit) => {
            setLimit(newLimit);
            setPage(1);
          }}
          pageSizeOptions={[10, 25, 50]}
          isLoading={loading}
        />
      </div>

      {/* 5. Mandatory Rejection Modal */}
      {rejectingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-start justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2 text-red-600">
                <XCircle className="w-5 h-5" />
                <h3 className="text-base font-black text-slate-900">
                  Отклонение заявки на Gold
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRejectingItem(null)}
                className="text-slate-400 hover:text-slate-600 text-xs font-bold"
              >
                Отмена
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Инвестор: <strong>{rejectingItem.userName || rejectingItem.userEmail}</strong>
              <br />
              Укажите официальную причину отклонения. Причина будет отправлена пользователю и зафиксирована в протоколе <strong>audit_logs</strong>.
            </p>

            {rejectError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-800 text-xs rounded-xl flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{rejectError}</span>
              </div>
            )}

            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Например: Недостаточный остаток средств на выписке для подтверждения бюджета 15 млн ₽..."
              rows={3}
              maxLength={400}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900 focus:border-red-500 focus:outline-hidden resize-none"
            />

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setRejectingItem(null)}
                className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold text-xs"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={actionLoadingId === rejectingItem.id || rejectReason.trim().length < 3}
                onClick={handleConfirmReject}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs shadow-xs transition-colors flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
              >
                {actionLoadingId === rejectingItem.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <XCircle className="w-3.5 h-3.5" />
                )}
                <span>Подтвердить отказ</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Approval Confirmation Modal (Replaces window.confirm) */}
      {approvingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <Award className="w-5 h-5 text-amber-500" />
                <h3 className="text-base font-black text-slate-900">
                  Подтверждение статуса Gold
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setApprovingItem(null)}
                className="text-slate-400 hover:text-slate-600 text-xs font-bold"
              >
                Отмена
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Инвестор: <strong>{approvingItem.userName || approvingItem.userEmail || 'инвестор'}</strong>
              <br />
              Заявленный бюджет: <strong className="text-emerald-700">{(approvingItem.declaredBudgetRub || 0).toLocaleString('ru-RU')} ₽</strong>
              <br />
              Тип подтверждения: <strong>{approvingItem.proofType === 'cash_100_statement' ? 'Выписка 100% средств' : 'Одобрение ипотеки'}</strong>
            </p>

            <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl">
              Пользователю будет открыт эксклюзивный приоритетный доступ к закрытым лотам стадии <strong>P1</strong>. Клиенту будет направлено автоматическое уведомление в Telegram.
            </div>

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setApprovingItem(null)}
                className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold text-xs cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={actionLoadingId === approvingItem.id}
                onClick={handleConfirmApprove}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition-colors flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
              >
                {actionLoadingId === approvingItem.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>Подтвердить Gold</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
