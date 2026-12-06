import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  FileText,
  CheckCircle2,
  XCircle,
  Clock,
  Eye,
  HardDrive,
  RefreshCw,
  AlertCircle,
  FolderOpen,
  Sparkles,
} from 'lucide-react';
import { DocumentMetadata, Lot } from '../../../types';
import { SELLER_MANDATORY_DOC_SLOTS, StorageService, isPaymentProofCategory } from '../../../dal/StorageService';
import { useAiFeatureFlags } from '../../../hooks/useAiFeatureFlags';
import { apiClient } from '../../../services/apiClient';
import { AiOcrPreAuditCard, AiOcrJobData } from './AiOcrPreAuditCard';
import { showErrorToast } from '../../../utils/globalToast';
import { openSignedDocument } from '../../../utils/openSignedDocument';

interface InlineSellerDocumentsPanelProps {
  lot: Lot;
  documents: DocumentMetadata[];
  loading: boolean;
  curatorName: string;
  onRefreshDocuments: () => Promise<void>;
  onOpenFullVault: () => void;
  onOpenRequestDocsModal: () => void;
  onNotice: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

export const InlineSellerDocumentsPanel: React.FC<InlineSellerDocumentsPanelProps> = ({
  lot,
  documents,
  loading,
  curatorName,
  onRefreshDocuments,
  onOpenFullVault,
  onOpenRequestDocsModal,
  onNotice,
}) => {
  const { isFeatureEnabled } = useAiFeatureFlags();
  const isOcrEnabled = isFeatureEnabled('visionOcrPreAudit');
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [rejectingDocId, setRejectingDocId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>(
    'Нечитаемый скан или отсутствуют все страницы / штамп Росреестра.'
  );

  const [ocrJobs, setOcrJobs] = useState<Record<string, AiOcrJobData>>({});
  const [ocrLoadingDocId, setOcrLoadingDocId] = useState<string | null>(null);
  const [expandedOcrDocId, setExpandedOcrDocId] = useState<string | null>(null);
  const [aiOcrDisabled, setAiOcrDisabled] = useState<boolean>(false);
  const prevJobsRef = useRef<Record<string, AiOcrJobData>>({});

  const isAiDisabledErr = (err: any): boolean =>
    err?.status === 403 ||
    String(err?.code || err?.data?.error || err?.message || '').includes('AI_FEATURE_DISABLED');

  const fetchOcrJobs = useCallback(async () => {
    if (!isOcrEnabled || aiOcrDisabled || !lot?.lotCode) return;
    try {
      const res = await apiClient.aiLab.getOcrJobs(lot.lotCode);
      if (res?.jobs) {
        const map: Record<string, AiOcrJobData> = {};
        for (const j of res.jobs) {
          if (!map[j.documentId] || new Date(j.createdAt) > new Date(map[j.documentId].createdAt)) {
            map[j.documentId] = j;
          }
        }
        for (const [docId, nextJob] of Object.entries(map)) {
          const prevJob = prevJobsRef.current[docId];
          const wasActive = prevJob?.status === 'queued' || prevJob?.status === 'processing';
          if (wasActive && nextJob.status === 'completed') {
            onNotice(`✓ AI OCR завершён (${nextJob.pagesProcessed || 1} стр.)`);
          } else if (wasActive && nextJob.status === 'failed') {
            onNotice(`⚠ Сбой AI OCR: ${nextJob.errorMessage || 'не удалось распознать документ'}`);
          }
        }
        prevJobsRef.current = map;
        setOcrJobs(map);
      }
    } catch (err: any) {
      if (isAiDisabledErr(err)) {
        setAiOcrDisabled(true);
        return;
      }
      console.error('Failed to load OCR jobs:', err);
    }
  }, [isOcrEnabled, aiOcrDisabled, lot?.lotCode, onNotice]);

  useEffect(() => {
    void fetchOcrJobs();
  }, [fetchOcrJobs]);

  const hasActiveOcrJob = Object.values(ocrJobs).some(
    (j) => j.status === 'queued' || j.status === 'processing'
  );

  useEffect(() => {
    if (!isOcrEnabled || aiOcrDisabled || !lot?.lotCode || !hasActiveOcrJob) return;
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
      if (ticks > 60) {
        clearInterval(interval);
        return;
      }
      void fetchOcrJobs();
    }, 3000);
    return () => clearInterval(interval);
  }, [isOcrEnabled, aiOcrDisabled, lot?.lotCode, hasActiveOcrJob, fetchOcrJobs]);

  const handleTriggerOcr = async (docId: string, force = false) => {
    if (aiOcrDisabled) return;
    setOcrLoadingDocId(docId);
    try {
      const res = await apiClient.aiLab.startOcrJob({ lotCode: lot.lotCode, documentId: docId, forceReprocess: force });
      onNotice(res?.isExisting ? 'Найдена существующая задача OCR' : 'Задача OCR успешно поставлена в очередь');
      await fetchOcrJobs();
      setExpandedOcrDocId(docId);
    } catch (err: any) {
      if (isAiDisabledErr(err)) {
        setAiOcrDisabled(true);
        return;
      }
      const msg = showErrorToast(err, 'Не удалось запустить распознавание OCR');
      onNotice(`Ошибка OCR: ${msg}`);
    } finally {
      setOcrLoadingDocId(null);
    }
  };

  const isSecondary = lot.dealTrack === 'secondary_dkp';
  const getDocCategory = (d: DocumentMetadata): string =>
    String(d.docCategory || d.category || '').trim().toLowerCase();
  const isDocApproved = (d: DocumentMetadata): boolean =>
    String(d.status || '').trim().toLowerCase() === 'approved';
  const hasApprovedDdu = documents.some((d) => getDocCategory(d) === 'ddu_contract' && isDocApproved(d));
  const hasApprovedDevCert = documents.some((d) => isPaymentProofCategory(getDocCategory(d)) && isDocApproved(d));
  const hasApprovedEgrn = documents.some((d) => {
    const cat = getDocCategory(d);
    return (cat === 'rosreestr_extract' || cat === 'ddu_contract') && isDocApproved(d);
  });
  const requiredMandatoryTotal = isSecondary ? 1 : 2;
  const approvedMandatoryCount = isSecondary
    ? (hasApprovedEgrn ? 1 : 0)
    : (hasApprovedDdu ? 1 : 0) + (hasApprovedDevCert ? 1 : 0);

  const handlePreviewDoc = async (doc: DocumentMetadata) => {
    const objKey = doc.objectKey || (doc as any).storageKey || (doc as any).key;
    const ok = await openSignedDocument({
      objectKey: objKey,
      fileName: doc.name,
      lotCode: doc.entityId || lot.lotCode,
      fallbackUrl: doc.cloudUrl || (doc as any).downloadUrl || doc.previewDataUrl,
      mode: 'view',
    });
    if (!ok) {
      onNotice('Не удалось получить защищённую ссылку для просмотра файла.');
    }
  };

  const handleApproveDoc = async (doc: DocumentMetadata) => {
    setBusyDocId(doc.id);
    try {
      await StorageService.updateDocumentStatus(doc.id, 'approved', curatorName);
      await onRefreshDocuments();
      onNotice(`✓ Документ «${doc.name}» проверен и одобрен.`);
    } catch (err: any) {
      const msg = showErrorToast(err, 'Не удалось одобрить документ');
      onNotice(`Ошибка одобрения: ${msg}`);
    } finally {
      setBusyDocId(null);
    }
  };

  const handleConfirmRejectDoc = async (docId: string) => {
    setBusyDocId(docId);
    try {
      await StorageService.updateDocumentStatus(
        docId,
        'rejected',
        curatorName,
        rejectReason.trim() || 'Документ отклонён юристом'
      );
      setRejectingDocId(null);
      await onRefreshDocuments();
      onNotice('Документ отклонён с указанием причины.');
    } catch (err: any) {
      const msg = showErrorToast(err, 'Не удалось отклонить документ');
      onNotice(`Ошибка отклонения: ${msg}`);
    } finally {
      setBusyDocId(null);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-8 space-y-5 shadow-xs">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
        <div className="space-y-1">
          <div className="flex items-center space-x-2 text-indigo-700">
            <HardDrive className="w-5 h-5 text-indigo-600" />
            <span className="text-xs font-bold uppercase tracking-wider">
              ОБЯЗАТЕЛЬНЫЕ ДОКУМЕНТЫ ПРОДАВЦА (S3 PRIVATE VAULT)
            </span>
          </div>
          <h3 className="text-lg font-black text-slate-900 flex flex-wrap items-center gap-2">
            <span>Проверка оригиналов и сканов по лоту #{lot.lotCode}</span>
            <span
              translate="no"
              className={`px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border ${
                approvedMandatoryCount >= requiredMandatoryTotal
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              {`${approvedMandatoryCount}/${requiredMandatoryTotal} одобрено`}
            </span>
          </h3>
          <p className="text-xs text-slate-500">
            Для допуска к упаковке и выдачи штампа необходимо просмотреть и одобрить обязательные документы продавца.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onRefreshDocuments()}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold border border-slate-200 flex items-center space-x-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Обновить</span>
          </button>
          <button
            type="button"
            onClick={onOpenRequestDocsModal}
            className="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold border border-amber-200 cursor-pointer"
          >
            Запросить доп. файлы у продавца
          </button>
          <button
            type="button"
            onClick={onOpenFullVault}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
            <span>Загрузить / Все слоты S3</span>
          </button>
        </div>
      </div>

      {/* Mandatory checklist summary pills */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        {isSecondary ? (
          <div
            className={`p-3.5 rounded-2xl border flex items-center justify-between ${
              hasApprovedEgrn
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50/70 border-amber-200 text-amber-950'
            }`}
          >
            <div className="flex items-center space-x-2 font-bold">
              {hasApprovedEgrn ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
              )}
              <span>Правоустанавливающий документ / Выписка ЕГРН</span>
            </div>
            <span className="font-mono text-xs font-bold">
              {hasApprovedEgrn ? 'Одобрен ✓' : 'Требуется одобрение'}
            </span>
          </div>
        ) : (
          <>
            <div
              className={`p-3.5 rounded-2xl border flex items-center justify-between ${
                hasApprovedDdu
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50/70 border-amber-200 text-amber-950'
              }`}
            >
              <div className="flex items-center space-x-2 font-bold">
                {hasApprovedDdu ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                )}
                <span>1. Договор ДДУ (ddu_contract)</span>
              </div>
              <span className="font-mono text-xs font-bold">
                {hasApprovedDdu ? 'Одобрен ✓' : 'Требуется одобрение'}
              </span>
            </div>

            <div
              className={`p-3.5 rounded-2xl border flex items-center justify-between ${
                hasApprovedDevCert
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50/70 border-amber-200 text-amber-950'
              }`}
            >
              <div className="flex items-center space-x-2 font-bold">
                {hasApprovedDevCert ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                )}
                <span>2. Справка оплаты застройщика (developer_payment_cert)</span>
              </div>
              <span className="font-mono text-xs font-bold">
                {hasApprovedDevCert ? 'Одобрена ✓' : 'Требуется одобрение'}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Uploaded Files List */}
      {loading ? (
        <div className="p-8 text-center text-xs text-slate-500">Загрузка файлов из защищённого хранилища S3...</div>
      ) : documents.length === 0 ? (
        <div className="p-8 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-2">
          <p className="text-xs font-bold text-slate-700">
            По лоту #{lot.lotCode} пока нет загруженных документов в S3.
          </p>
          <p className="text-xs text-slate-500">
            Запросите сканы у продавца или загрузите их через кнопку «Загрузить / Все слоты S3».
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {documents.map((doc) => {
            const slotMeta = SELLER_MANDATORY_DOC_SLOTS.find((s) => s.category === doc.category);
            const isApprovedDoc = isDocApproved(doc);
            const isRejectedDoc = String(doc.status || '').trim().toLowerCase() === 'rejected';
            const isBusy = busyDocId === doc.id;

            return (
              <div
                key={doc.id}
                className={`p-4 rounded-2xl border transition-all space-y-3 ${
                  isApprovedDoc
                    ? 'bg-emerald-50/40 border-emerald-200'
                    : isRejectedDoc
                    ? 'bg-rose-50/50 border-rose-200'
                    : 'bg-slate-50/70 border-slate-200'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex items-start space-x-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center shrink-0">
                      <FileText
                        className={`w-5 h-5 ${
                          isApprovedDoc
                            ? 'text-emerald-600'
                            : isRejectedDoc
                            ? 'text-rose-600'
                            : 'text-indigo-600'
                        }`}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-black text-slate-900 truncate">{doc.name}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-bold border ${
                            isApprovedDoc
                              ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                              : isRejectedDoc
                              ? 'bg-rose-100 text-rose-900 border-rose-300'
                              : 'bg-amber-100 text-amber-900 border-amber-300'
                          }`}
                        >
                          {isApprovedDoc
                            ? '✓ Одобрен'
                            : isRejectedDoc
                            ? '✕ Отклонён'
                            : '⏳ Ожидает проверки'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {slotMeta?.titleRu || doc.categoryLabelRu || doc.category} • {formatBytes(doc.sizeBytes)} •{' '}
                        {doc.uploadedAt ? new Date(doc.uploadedAt).toLocaleString('ru-RU') : '—'}
                      </p>
                      {doc.reviewedBy && (
                        <p className="text-xs text-slate-500 font-mono mt-0.5">
                          Проверил: {doc.reviewedBy}
                          {doc.rejectionReason ? ` • Причина: ${doc.rejectionReason}` : ''}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isOcrEnabled && !aiOcrDisabled ? (
                      <>
                        {(() => {
                          const job = ocrJobs[doc.id];
                          const isLoadingThis = ocrLoadingDocId === doc.id;
                          if (job?.status === 'processing' || job?.status === 'queued' || isLoadingThis) {
                            return (
                              <button
                                type="button"
                                onClick={() => setExpandedOcrDocId(expandedOcrDocId === doc.id ? null : doc.id)}
                                className="px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-bold flex items-center space-x-1 cursor-pointer animate-pulse"
                              >
                                <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                                <span>{job?.status === 'queued' ? '⏳ В очереди' : '⚙ Распознавание...'}</span>
                              </button>
                            );
                          }
                          if (job?.status === 'completed') {
                            const riskCount = job.extractedFields?.riskFlags?.length || 0;
                            return (
                              <button
                                type="button"
                                onClick={() => setExpandedOcrDocId(expandedOcrDocId === doc.id ? null : doc.id)}
                                className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center space-x-1 cursor-pointer ${
                                  expandedOcrDocId === doc.id
                                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                                    : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border-indigo-200'
                                }`}
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                                <span>✓ OCR ({job.pagesProcessed || 1} стр.){riskCount > 0 ? ` • ${riskCount} риск` : ''}</span>
                              </button>
                            );
                          }
                          return (
                            <button
                              type="button"
                              onClick={() => handleTriggerOcr(doc.id)}
                              disabled={isBusy || isLoadingThis}
                              className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold flex items-center space-x-1 cursor-pointer disabled:opacity-50"
                            >
                              <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                              <span>AI OCR</span>
                            </button>
                          );
                        })()}
                      </>
                    ) : (
                      <span className="px-2.5 py-1 rounded-xl bg-slate-100 border border-slate-200 text-slate-500 text-xs font-semibold">
                        AI OCR отключён
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() => handlePreviewDoc(doc)}
                      className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-bold flex items-center space-x-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Открыть</span>
                    </button>

                    {!isApprovedDoc && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleApproveDoc(doc)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center space-x-1 shadow-2xs cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{isBusy ? 'Сохранение...' : 'Одобрить документ'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setRejectingDocId(rejectingDocId === doc.id ? null : doc.id)}
                      className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-xs font-bold flex items-center space-x-1 cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5 text-rose-600" />
                      <span>Отклонить</span>
                    </button>
                  </div>
                </div>

                {isOcrEnabled && !aiOcrDisabled && expandedOcrDocId === doc.id && ocrJobs[doc.id] && (
                  <div className="pt-2">
                    <AiOcrPreAuditCard
                      job={ocrJobs[doc.id]}
                      lot={lot}
                      onReprocess={() => handleTriggerOcr(doc.id, true)}
                      isReprocessing={ocrLoadingDocId === doc.id}
                    />
                  </div>
                )}

                {rejectingDocId === doc.id && (
                  <div className="p-3 bg-white rounded-xl border border-rose-200 flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Укажите причину отклонения документа..."
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs focus:outline-none focus:border-rose-500"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleConfirmRejectDoc(doc.id)}
                      className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Подтвердить отказ
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
