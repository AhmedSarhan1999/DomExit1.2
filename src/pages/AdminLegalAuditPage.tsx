import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/LanguageContext';
import { isValidLotRecord } from '../utils/lotGuards';
import { AdminSidebar } from '../components/layout/AdminSidebar';
import { AdminHeader } from '../components/layout/AdminHeader';
import { DocumentVaultModal } from '../components/documents/DocumentVaultModal';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { StorageService } from '../dal/StorageService';
import { apiClient } from '../services/apiClient';
import { showErrorToast } from '../utils/globalToast';
import { openSignedDocument } from '../utils/openSignedDocument';
import {
  DocumentMetadata,
  Lot,
  LegalAuditAxis,
  LegalAuditAxisStatus,
  LegalRadarCheckItem,
  SecondaryRiskChecklist,
} from '../types';
import { createInitialLegalAuditAxes, HONEST_STATUS_CONFIG } from '../data/legalAuditAxes';
import { LegalRadarPanel } from '../components/admin/legal-audit/LegalRadarPanel';
import { LegalAuditAxesSection } from '../components/admin/legal-audit/LegalAuditAxesSection';
import { LegalCheckpointsMatrix } from '../components/admin/legal-audit/LegalCheckpointsMatrix';
import { LegalAuditHeaderCard } from '../components/admin/legal-audit/LegalAuditHeaderCard';
import { LegalMemoGenerator } from '../components/admin/legal-audit/LegalMemoGenerator';
import { LegalOperationsLog } from '../components/admin/legal-audit/LegalOperationsLog';
import { LegalDecisionBar } from '../components/admin/legal-audit/LegalDecisionBar';
import { InlineSellerDocumentsPanel } from '../components/admin/legal-audit/InlineSellerDocumentsPanel';
import { Stage0CuratorBanner } from '../components/admin/Stage0CuratorBanner';
import { getEmployeeAliases, matchesEmployeeAliases } from '../components/admin/employeeAliasMatcher';
import { computeLegalVerificationProgress } from '../components/admin/legal-audit/legalAuditGate';
import {
  RequestDocsModal,
  RejectModal,
} from '../components/admin/legal-audit/LegalAuditModals';
import {
  AiLegalCopilotCard,
  AiLegalAnalysisData,
} from '../components/admin/legal-audit/AiLegalCopilotCard';
import {
  CheckCircle2,
  FileSearch,
  Scale,
  ShieldCheck,
  AlertCircle,
  Radar,
  Bot,
  Sparkles,
  Loader2,
} from 'lucide-react';
import { FileManager } from '../utils/fileManager';

type LegalAuditTab = 1 | 2 | 3;

export const AdminLegalAuditPage: React.FC = () => {
  const { lotId } = useParams<{ lotId: string }>();
  const [searchParams] = useSearchParams();
  const requestedLotParam = (lotId || searchParams.get('lot') || '').trim();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { language } = useLanguage();
  const isEn = language === 'en';

  const [lot, setLot] = useState<Lot | null>(null);
  const [accessibleLots, setAccessibleLots] = useState<Lot[]>([]);
  const [activeTab, setActiveTab] = useState<LegalAuditTab>(1);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isVaultOpen, setIsVaultOpen] = useState<boolean>(false);
  const [isApproving, setIsApproving] = useState<boolean>(false);

  // Documents Vault State
  const [vaultDocs, setVaultDocs] = useState<DocumentMetadata[]>([]);
  const [loadingDocs, setLoadingDocs] = useState<boolean>(false);

  // Axes & Radar State (True Zero-State Default)
  const [axes, setAxes] = useState<LegalAuditAxis[]>(() => createInitialLegalAuditAxes());
  const [radarChecks, setRadarChecks] = useState<LegalRadarCheckItem[]>([]);
  const [uploadingAxisId, setUploadingAxisId] = useState<string | null>(null);

  // AI Legal Copilot State
  const [copilotAnalysis, setCopilotAnalysis] = useState<AiLegalAnalysisData | null>(null);
  const [copilotLoading, setCopilotLoading] = useState<boolean>(false);
  const [copilotError, setCopilotError] = useState<string | null>(null);
  const [suggestedDrafts, setSuggestedDrafts] = useState<Record<string, string>>({});

  // Modals State
  const [isRequestDocsModalOpen, setIsRequestDocsModalOpen] = useState(false);
  const [selectedDocsList, setSelectedDocsList] = useState<string[]>([
    'Справка об отсутствии задолженности от застройщика',
    'Справка из СФР об остатке материнского капитала',
  ]);
  const [docsNotes, setDocsNotes] = useState('');
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');

  const isOwner = user?.role === 'owner' || user?.activeRole === 'owner';
  const isEmployee = user?.activeRole === 'employee' && !isOwner;
  const currentEmployeeId = user?.assignedEmployeeId || (isEmployee ? user?.id || '' : '');
  const curatorName =
    user?.name || (isEmployee ? 'Куратор DomExit (Юрист)' : 'Руководство платформы DomExit');

  const showToast = (msg: string) => {
    setErrorMsg(null);
    setNotice(msg);
    setTimeout(() => setNotice(null), 5000);
  };

  const loadDocumentsForLot = async (code: string) => {
    if (!code) {
      setVaultDocs([]);
      return;
    }
    setLoadingDocs(true);
    try {
      const docs = await StorageService.getDocumentsByEntity('lot', code);
      setVaultDocs(docs || []);
    } catch {
      setVaultDocs([]);
    } finally {
      setLoadingDocs(false);
    }
  };

  const loadCopilotAnalysis = async (code: string) => {
    if (!code) {
      setCopilotAnalysis(null);
      setSuggestedDrafts({});
      return;
    }
    try {
      const res = await apiClient.aiLab.getLegalAnalyses(code);
      if (res.ok && Array.isArray(res.analyses) && res.analyses.length > 0) {
        const latest = res.analyses[0];
        setCopilotAnalysis(latest);
        const drafts: Record<string, string> = {};
        if (Array.isArray(latest.suggestedAxes)) {
          for (const item of latest.suggestedAxes) {
            if (item.axisId && item.draftNoteRu) {
              drafts[item.axisId] = item.draftNoteRu;
            }
          }
        }
        setSuggestedDrafts(drafts);
      } else {
        setCopilotAnalysis(null);
        setSuggestedDrafts({});
      }
    } catch {
      setCopilotAnalysis(null);
      setSuggestedDrafts({});
    }
  };

  const handleRunCopilot = async (force = false) => {
    if (!lot) return;
    setCopilotLoading(true);
    setErrorMsg(null);
    setCopilotError(null);
    try {
      const res = await apiClient.aiLab.analyzeDduContract({
        lotCode: lot.lotCode,
        forceReanalyze: force,
      });
      if (res.ok && res.analysis) {
        setCopilotAnalysis(res.analysis);
        const drafts: Record<string, string> = {};
        if (Array.isArray(res.analysis.suggestedAxes)) {
          for (const item of res.analysis.suggestedAxes) {
            if (item.axisId && item.draftNoteRu) {
              drafts[item.axisId] = item.draftNoteRu;
            }
          }
        }
        setSuggestedDrafts(drafts);
        showToast(
          res.analysis.isCached
            ? '✓ Анализ ДДУ загружен из кэша (0 ₽)'
            : '✓ Анализ YandexGPT Pro успешно завершён!'
        );
      } else {
        throw new Error('Не удалось сформировать анализ договора ДДУ');
      }
    } catch (err: any) {
      const exactMsg =
        err?.data?.message ||
        err?.data?.error ||
        err?.message ||
        'Ошибка запуска YandexGPT Legal Copilot';
      const msg = showErrorToast(exactMsg, 'Ошибка запуска YandexGPT Legal Copilot');
      setCopilotError(msg);
      setErrorMsg(msg);
    } finally {
      setCopilotLoading(false);
    }
  };

  const normalizeLoadedLot = (raw: Lot): Lot => {
    const canonicalCode = String(raw.lotCode || (raw as any).code || raw.id || '').trim();
    const assignedId =
      raw.assignedEmployeeId ||
      raw.assignedCuratorId ||
      (raw as any).curatorEmployeeId ||
      (raw as any).curatorId ||
      undefined;
    return {
      ...raw,
      lotCode: canonicalCode,
      assignedEmployeeId: assignedId,
      assignedCuratorId: raw.assignedCuratorId || assignedId,
    };
  };

  const loadLotData = async () => {
    if (!user) return;
    const allLots = await LotsRepository.getAll({ includePendingApproval: true });
    const employeeAliases = getEmployeeAliases(user);
    let pool = isEmployee
      ? allLots.filter((l) => matchesEmployeeAliases(l, employeeAliases))
      : allLots;

    pool = pool
      .filter(isValidLotRecord)
      .map(normalizeLoadedLot)
      .sort((a, b) =>
        String((b as any).updatedAt || (b as any).createdAt || b.publishedAt || '').localeCompare(
          String((a as any).updatedAt || (a as any).createdAt || a.publishedAt || '')
        )
      );

    const code = requestedLotParam.toUpperCase();
    let found: Lot | null = code
      ? pool.find((l) => l.lotCode.toUpperCase() === code || l.id.toUpperCase() === code) || null
      : pool[0] || null;

    if (code) {
      const fetched = await LotsRepository.getByCode(code, { fresh: true });
      if (fetched && isValidLotRecord(fetched)) {
        found = normalizeLoadedLot(fetched);
        const existingIdx = pool.findIndex(
          (p) => p.lotCode.toUpperCase() === found!.lotCode.toUpperCase()
        );
        if (existingIdx >= 0) {
          pool[existingIdx] = found;
        } else {
          pool = [found, ...pool];
        }
      }
    } else if (found) {
      const freshSelected = await LotsRepository.getByCode(found.lotCode, { fresh: true });
      if (freshSelected && isValidLotRecord(freshSelected)) {
        found = normalizeLoadedLot(freshSelected);
      }
    }

    if (!found && !code && pool.length > 0) {
      found = pool[0];
    }

    const seenPoolCodes = new Set<string>();
    pool = pool.filter((l) => {
      const c = (l.lotCode || l.id || '').toUpperCase();
      if (!c || seenPoolCodes.has(c)) return false;
      seenPoolCodes.add(c);
      return true;
    });

    setAccessibleLots(pool);

    if (found) {
      setLot(found);
      if (!lotId || (found.lotCode && found.lotCode.toUpperCase() !== code)) {
        navigate(`/admin/legal-audit/${found.lotCode}`, { replace: true });
      }
      const loadedAxes =
        Array.isArray(found.legalAuditAxes) && found.legalAuditAxes.length === 5
          ? found.legalAuditAxes
          : createInitialLegalAuditAxes();
      setAxes(loadedAxes);
      setRadarChecks(Array.isArray(found.legalRadarChecks) ? found.legalRadarChecks : []);
      await Promise.all([
        loadDocumentsForLot(found.lotCode || found.id),
        loadCopilotAnalysis(found.lotCode),
      ]);
    } else {
      setLot(null);
      setVaultDocs([]);
      setAxes(createInitialLegalAuditAxes());
      setRadarChecks([]);
      setCopilotAnalysis(null);
      setSuggestedDrafts({});
    }
  };

  useEffect(() => {
    loadLotData();
  }, [requestedLotParam, isEmployee, currentEmployeeId, user?.id]);

  const progress = useMemo(() => {
    if (!lot) {
      return {
        approvedMandatoryDocsCount: 0,
        requiredMandatoryDocsTotal: 2,
        hasApprovedDdu: false,
        hasApprovedDevCert: false,
        passedRequiredRadarCount: 0,
        requiredRadarTotal: 4,
        hasCriticalRadar: false,
        evaluatedAxesCount: 0,
        axesTotal: 5,
        hasCriticalAxis: false,
        weightedIndex: 0,
        derivedCheckpoints: [],
        missingItems: [],
        canApprove: false,
      };
    }
    return computeLegalVerificationProgress({
      lot,
      axes,
      radarChecks,
      documents: vaultDocs,
    });
  }, [lot, axes, radarChecks, vaultDocs]);

  const currentLotCode = lot?.lotCode || '';
  const sellerInn = lot?.sellerInn || '—';
  const sellerFullName = lot?.ownerDossier?.fullNameMasked || 'Правообладатель';

  const handleOpenProofDoc = async (docInfo: {
    proofDocKey?: string;
    proofDocUrl?: string;
    proofDocName?: string;
  }) => {
    if (!lot) return;
    if (!docInfo.proofDocKey && !docInfo.proofDocUrl) {
      setErrorMsg('Скан подтверждения ещё не загружен в защищённое хранилище S3.');
      return;
    }
    await openSignedDocument({
      objectKey: docInfo.proofDocKey,
      fileName: docInfo.proofDocName || 'proof.pdf',
      lotCode: lot.lotCode,
      fallbackUrl: docInfo.proofDocUrl,
      mode: 'view',
    });
  };

  const handleUploadAxisProof = async (axisId: string, file: File) => {
    if (!lot || !file) return;
    const axis = axes.find((a) => a.id === axisId);
    if (!axis) return;
    try {
      setUploadingAxisId(axisId);
      const meta = await StorageService.uploadDocument({
        file,
        category: 'rosreestr_extract',
        categoryLabelRu: `Подтверждение (${axis.shortLabel}) #${lot.lotCode}`,
        entityType: 'lot',
        entityId: lot.lotCode,
        uploadedByUid: user?.id || 'curator',
        clientCode: 'DEX-LEGAL',
      });
      const objectKey = meta.key || meta.objectKey || '';
      const updatedAxes = axes.map((a) =>
        a.id === axisId
          ? {
              ...a,
              proofDocName: meta.name,
              proofDocKey: objectKey,
              proofDocUrl: meta.url || '',
            }
          : a
      );
      setAxes(updatedAxes);
      const updatedProgress = computeLegalVerificationProgress({
        lot,
        axes: updatedAxes,
        radarChecks,
        documents: vaultDocs,
      });
      lot.legalAuditAxes = updatedAxes;
      lot.legalAuditCheckpoints = updatedProgress.derivedCheckpoints;
      lot.legalPassport.antiBankruptcyIndex = updatedProgress.weightedIndex;
      await LotsRepository.update(lot);
      await loadDocumentsForLot(lot.lotCode);
      showToast(`✓ Скан «${meta.name}» прикреплён к разделу «${axis.shortLabel}».`);
    } catch (err: any) {
      const msg = showErrorToast(err, 'Не удалось загрузить файл подтверждения');
      setErrorMsg(msg);
    } finally {
      setUploadingAxisId(null);
    }
  };

  const handleAxisStatusChange = (axisId: string, newStatus: LegalAuditAxisStatus) => {
    setAxes((prev) =>
      prev.map((ax) =>
        ax.id === axisId
          ? {
              ...ax,
              status: newStatus,
              evaluated: newStatus === 'unverified' ? false : ax.evaluated,
            }
          : ax
      )
    );
  };

  const handleAxisNotesChange = (axisId: string, newNotes: string) => {
    setAxes((prev) => prev.map((ax) => (ax.id === axisId ? { ...ax, notes: newNotes } : ax)));
  };

  const handleSaveAxis = async (axisId: string) => {
    if (!lot) return;
    const targetAxis = axes.find((a) => a.id === axisId);
    if (!targetAxis) return;
    if (targetAxis.status === 'unverified') {
      setErrorMsg('Выберите итоговый статус раздела перед сохранением.');
      return;
    }
    if (!targetAxis.notes || targetAxis.notes.trim().length < 3) {
      setErrorMsg('Добавьте фактическое заключение/комментарий юриста по разделу.');
      return;
    }

    const updatedAxes: LegalAuditAxis[] = axes.map((a) =>
      a.id === axisId
        ? { ...a, checkedAt: new Date().toISOString(), checkedBy: curatorName, evaluated: true }
        : a
    );
    setAxes(updatedAxes);

    const updatedProgress = computeLegalVerificationProgress({
      lot,
      axes: updatedAxes,
      radarChecks,
      documents: vaultDocs,
    });

    lot.legalAuditAxes = updatedAxes;
    lot.legalAuditCheckpoints = updatedProgress.derivedCheckpoints;
    lot.legalPassport.antiBankruptcyIndex = updatedProgress.weightedIndex;
    lot.legalPassport.passedChecksCount = updatedProgress.evaluatedAxesCount;
    await LotsRepository.update(lot);
    setLot({ ...lot });

    showToast(
      `✓ Раздел «${targetAxis.shortLabel}» зафиксирован: ${HONEST_STATUS_CONFIG[targetAxis.status].labelRu} (Индекс: ${updatedProgress.weightedIndex}%)`
    );
  };

  const handleDownloadProtocol = (registryType: 'EFRSB' | 'FSSP') => {
    if (!lot) return;
    const timestamp = new Date().toLocaleString('ru-RU');
    const innValue = lot.sellerInn || 'Не указан';
    const content =
      registryType === 'EFRSB'
        ? `ПРОТОКОЛ ПРОВЕРКИ ЕФРСБ / ФЕДРЕСУРС (127-ФЗ)\nОбъект: Лот #${lot.lotCode} (${lot.complexName})\nДольщик: ${lot.ownerDossier.fullNameMasked}\nИНН: ${innValue}\nДата: ${timestamp}\nЮрист: ${curatorName}\n`
        : `ВЫПИСКА ИЗ БАЗЫ ИСПОЛНИТЕЛЬНЫХ ПРОИЗВОДСТВ ФССП РФ\nОбъект: Лот #${lot.lotCode} (${lot.complexName})\nДольщик: ${lot.ownerDossier.fullNameMasked}\nИНН: ${innValue}\nДата: ${timestamp}\nЮрист: ${curatorName}\n`;

    FileManager.downloadFile(
      `data:text/plain;charset=utf-8,${encodeURIComponent(content)}`,
      `Протокол_${registryType}_${lot.lotCode}.txt`
    );
    showToast(`Протокол проверки ${registryType} сформирован и скачан.`);
  };

  const handleUpdateRadarChecks = async (checksList: LegalRadarCheckItem[]) => {
    if (!lot) return;
    const prevLot = lot;
    setRadarChecks(checksList);
    const updatedProgress = computeLegalVerificationProgress({
      lot,
      axes,
      radarChecks: checksList,
      documents: vaultDocs,
    });
    const nextLot: Lot = {
      ...lot,
      legalRadarChecks: checksList,
      legalAuditCheckpoints: updatedProgress.derivedCheckpoints,
      legalPassport: {
        ...(lot.legalPassport || {
          ownershipHistoryYears: 0,
          encumbrancesClear: false,
          developerBankruptcyRisk: 'low',
          dduAssignmentValid: false,
          antiBankruptcyIndex: updatedProgress.weightedIndex,
        }),
        antiBankruptcyIndex: updatedProgress.weightedIndex,
      },
    };
    setLot(nextLot);
    try {
      const saved = await LotsRepository.update(nextLot);
      setLot(saved);
    } catch (err: any) {
      setLot(prevLot);
      setRadarChecks(Array.isArray(prevLot.legalRadarChecks) ? prevLot.legalRadarChecks : []);
      showErrorToast(err, 'Не удалось сохранить статус проверки реестра');
    }
  };

  const handleUpdateSecondaryChecklist = async (checklist: SecondaryRiskChecklist) => {
    if (!lot) return;
    lot.secondaryRiskChecklist = checklist;
    await LotsRepository.update(lot);
    showToast('✓ Чек-лист рисков вторичного рынка обновлён.');
  };

  const hasAssignedCurator = Boolean(
    lot?.assignedEmployeeId || lot?.assignedCuratorId || (lot as any)?.curatorId
  );

  const handleApproveLegal = async () => {
    if (!lot) return;
    if (!hasAssignedCurator) {
      setErrorMsg('Этап 0: Сначала назначьте персонального куратора (можно назначить себя).');
      return;
    }
    if (!progress.canApprove) {
      setErrorMsg('Завершите все обязательные проверки документов, госреестров и разделов перед выдачей штампа.');
      return;
    }

    setIsApproving(true);
    setErrorMsg(null);
    try {
      const nowIso = new Date().toISOString();
      const verifiedAxes: LegalAuditAxis[] = axes.map((ax) => ({
        ...ax,
        evaluated: true,
        checkedAt: ax.checkedAt || nowIso,
        checkedBy: ax.checkedBy || curatorName,
      }));
      setAxes(verifiedAxes);

      await LotsRepository.approveLotLegal(
        lot.lotCode,
        curatorName,
        progress.weightedIndex,
        progress.derivedCheckpoints,
        verifiedAxes,
        radarChecks
      );

      showToast('✓ Штамп «Документы проверены» выдан! Переходим на этап упаковки лота...');
      navigate(`/admin/packaging/${lot.lotCode}`);
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка при утверждении правового аудита');
      setErrorMsg(msg);
    } finally {
      setIsApproving(false);
    }
  };

  const handleRejectLegal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lot) return;
    try {
      await LotsRepository.rejectLotLegal(
        lot.lotCode,
        rejectionReason || 'Высокий риск судебного оспаривания',
        curatorName
      );
      setIsRejectModalOpen(false);
      showToast('Объект отклонён по комплаенс-рискам.');
      await loadLotData();
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка отклонения объекта');
      setErrorMsg(msg);
    }
  };

  const handleRequestDocsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lot) return;
    try {
      await LotsRepository.requestAdditionalDocs(lot.lotCode, selectedDocsList, docsNotes, curatorName);
      setIsRequestDocsModalOpen(false);
      showToast('Запрос дополнительных документов отправлен продавцу.');
      await loadLotData();
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка отправки запроса документов');
      setErrorMsg(msg);
    }
  };

  const isAuditCompleted = Boolean(
    lot?.isVerified ||
    lot?.approvalStatus === 'approved_for_packaging' ||
    lot?.approvalStatus === 'approved' ||
    lot?.status === 'available' ||
    (lot as any)?.status === 'published'
  );

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 text-slate-900 pb-20">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <AdminHeader
          title={
            isAuditCompleted
              ? isEn
                ? `Legal Audit Completed ✓ — Lot #${currentLotCode}`
                : `Юридический аудит завершён ✓ — Лот #${currentLotCode}`
              : isEn
              ? `Legal Audit & Compliance — Lot #${currentLotCode}`
              : `Юридический аудит и комплаенс — Лот #${currentLotCode}`
          }
          subtitle={
            isAuditCompleted
              ? isEn
                ? 'Legal audit passed: verification stamp issued, property ready for packaging'
                : 'Правовой аудит успешно пройден: штамп верификации выдан, объект готов к упаковке'
              : isEn
              ? 'Step-by-step 214-FZ / 127-FZ legal audit: Documents & Registries → 5 Axes → Decision & Handover to Packaging'
              : 'Поэтапный правовой аудит 214-ФЗ / 127-ФЗ: Документы и Реестры → 5 Разделов → Решение и Передача в упаковку'
          }
        />

        <div className="p-4 sm:p-6 space-y-6 max-w-[1500px] w-full">
          {notice && (
            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-950 font-semibold text-xs flex items-center justify-between shadow-xs animate-fade-in">
              <div className="flex items-center space-x-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>{notice}</span>
              </div>
              <button onClick={() => setNotice(null)} className="text-emerald-700 hover:text-emerald-950 cursor-pointer">
                ✕
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-950 font-semibold text-xs flex items-center justify-between shadow-xs animate-fade-in">
              <div className="flex items-center space-x-2">
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                <span>{errorMsg}</span>
              </div>
              <button onClick={() => setErrorMsg(null)} className="text-rose-700 hover:text-rose-950 cursor-pointer">
                ✕
              </button>
            </div>
          )}

          {!lot ? (
            <div className="bg-white border border-slate-200 rounded-3xl p-10 text-center space-y-2">
              <p className="text-sm font-bold text-slate-800">
                {isOwner ? 'Объект для правового аудита не найден' : 'Нет закреплённых объектов для юридического аудита'}
              </p>
            </div>
          ) : (
            <>
              {/* Fixed Progress & Property Header Card */}
              <LegalAuditHeaderCard
                lot={lot}
                accessibleLots={accessibleLots}
                sellerFullName={sellerFullName}
                sellerInn={sellerInn}
                progress={progress}
                onSelectLotCode={(code) => navigate(`/admin/legal-audit/${code}`)}
              />

              <Stage0CuratorBanner
                lot={lot}
                operatorName={curatorName}
                onAssigned={(updated) => {
                  const normalized = normalizeLoadedLot(updated);
                  setLot(normalized);
                  setAccessibleLots((prev) =>
                    prev.map((item) =>
                      item.lotCode.toUpperCase() === normalized.lotCode.toUpperCase()
                        ? normalized
                        : item
                    )
                  );
                  showToast(`✓ Куратор ${normalized.assignedEmployeeName || ''} закреплён. Лот переведён на Этап 1.`);
                }}
              />

              {/* 3-Tab Sequential Navigation Bar */}
              <div className="bg-white border border-slate-200 rounded-2xl p-2 flex flex-wrap gap-2 shadow-xs">
                <button
                  type="button"
                  onClick={() => setActiveTab(1)}
                  className={`flex-1 min-w-[210px] px-4 py-3 rounded-xl text-xs font-black flex items-center justify-between transition-all cursor-pointer ${
                    activeTab === 1
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex items-center space-x-2">
                    <Radar className={`w-4 h-4 ${activeTab === 1 ? 'text-emerald-400' : 'text-indigo-600'}`} />
                    <span>1. Документы и Госреестры</span>
                  </span>
                  <span
                    translate="no"
                    className={`px-2 py-0.5 rounded-full text-xs font-mono ${
                      activeTab === 1 ? 'bg-white/15 text-white' : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {`${progress.approvedMandatoryDocsCount}/${progress.requiredMandatoryDocsTotal} одобрено • ${progress.passedRequiredRadarCount}/${progress.requiredRadarTotal} рег`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab(2)}
                  className={`flex-1 min-w-[210px] px-4 py-3 rounded-xl text-xs font-black flex items-center justify-between transition-all cursor-pointer ${
                    activeTab === 2
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex items-center space-x-2">
                    <FileSearch className={`w-4 h-4 ${activeTab === 2 ? 'text-emerald-400' : 'text-emerald-600'}`} />
                    <span>2. Юридическая проверка (5 разделов)</span>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-mono ${
                      activeTab === 2 ? 'bg-white/15 text-white' : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {progress.evaluatedAxesCount} из {progress.axesTotal}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab(3)}
                  className={`flex-1 min-w-[210px] px-4 py-3 rounded-xl text-xs font-black flex items-center justify-between transition-all cursor-pointer ${
                    activeTab === 3
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex items-center space-x-2">
                    <Scale className={`w-4 h-4 ${activeTab === 3 ? 'text-emerald-400' : 'text-amber-600'}`} />
                    <span>3. Заключение 61.2 ФЗ-127 и Решение</span>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-mono ${
                      progress.canApprove
                        ? 'bg-emerald-500 text-slate-950'
                        : activeTab === 3
                        ? 'bg-white/15 text-white'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {progress.canApprove ? 'Готово ✓' : `${progress.weightedIndex}%`}
                  </span>
                </button>
              </div>

              {/* TAB 1: Inline Seller Documents + INN Lookup + 6 Government Registries Radar */}
              {activeTab === 1 && (
                <div className="space-y-6">
                  <InlineSellerDocumentsPanel
                    lot={lot}
                    documents={vaultDocs}
                    loading={loadingDocs}
                    curatorName={curatorName}
                    onRefreshDocuments={() => loadDocumentsForLot(lot.lotCode)}
                    onOpenFullVault={() => setIsVaultOpen(true)}
                    onOpenRequestDocsModal={() => setIsRequestDocsModalOpen(true)}
                    onNotice={showToast}
                  />

                  <LegalRadarPanel
                    lot={lot}
                    curatorName={curatorName}
                    onUpdateChecks={handleUpdateRadarChecks}
                    onDownloadProtocol={handleDownloadProtocol}
                  />
                </div>
              )}

              {/* TAB 2: 5 Legal Audit Axes + Proof Scans + Auto-Computed Index Summary */}
              {activeTab === 2 && (
                <div className="space-y-6">
                  {/* YandexGPT Legal Copilot Trigger Banner */}
                  <div className="bg-white rounded-3xl p-5 border border-indigo-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center space-x-3">
                      <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                        <Bot className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h4 className="text-sm font-black text-slate-900">
                            YandexGPT Legal Copilot (анализ ДДУ)
                          </h4>
                          <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                            214-ФЗ / 127-ФЗ
                          </span>
                        </div>
                        <p className="text-xs text-slate-500">
                          Автоматическое извлечение рисков, условий уступки, маткапитала и генерация черновиков 5 разделов экспертизы.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={copilotLoading}
                      onClick={() => handleRunCopilot(false)}
                      className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center space-x-2 transition-colors cursor-pointer shadow-xs disabled:opacity-50 shrink-0"
                    >
                      {copilotLoading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Анализ YandexGPT...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-4 h-4" />
                          <span>{copilotAnalysis ? 'Обновить анализ ИИ' : 'Запустить YandexGPT Copilot'}</span>
                        </>
                      )}
                    </button>
                  </div>

                  {copilotError && (
                    <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 text-xs font-semibold flex items-start justify-between gap-3">
                      <div className="flex items-start space-x-2">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        <span>{copilotError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCopilotError(null)}
                        className="text-rose-700 hover:text-rose-950 font-bold cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  )}

                  {copilotAnalysis && (
                    <AiLegalCopilotCard
                      analysis={copilotAnalysis}
                      loading={copilotLoading}
                      onReanalyze={() => handleRunCopilot(true)}
                      onApplyAxisDraft={(axisId, note) => handleAxisNotesChange(axisId, note)}
                      onApplyMemo={(_memo, _penalty) => {
                        setActiveTab(3);
                        showToast('✓ Черновик перенесён в раздел 3 (Обоснование 61.2 ФЗ-127)');
                      }}
                    />
                  )}

                  <LegalAuditAxesSection
                    lot={lot}
                    axes={axes}
                    curatorName={curatorName}
                    uploadingAxisId={uploadingAxisId}
                    suggestedDrafts={suggestedDrafts}
                    onAxisStatusChange={handleAxisStatusChange}
                    onAxisNotesChange={handleAxisNotesChange}
                    onSaveAxis={handleSaveAxis}
                    onUploadAxisProof={handleUploadAxisProof}
                    onOpenProofDoc={handleOpenProofDoc}
                    onUpdateSecondaryChecklist={handleUpdateSecondaryChecklist}
                  />

                  <LegalCheckpointsMatrix
                    checkpoints={progress.derivedCheckpoints}
                    weightedIndex={progress.weightedIndex}
                    onOpenProofDoc={handleOpenProofDoc}
                  />
                </div>
              )}

              {/* TAB 3: Stamp Readiness Checklist + Legal Memo 61.2 FZ-127 + Audit Operations Log */}
              {activeTab === 3 && (
                <div className="space-y-6">
                  <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-8 space-y-4 shadow-xs">
                    <div className="flex items-center space-x-2 text-indigo-700">
                      <ShieldCheck className="w-5 h-5 text-indigo-600" />
                      <h3 className="text-base font-black text-slate-900">
                        Чек-лист готовности к выдаче штампа «Документы проверены»
                      </h3>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div
                        className={`p-3.5 rounded-2xl border flex items-center justify-between ${
                          progress.approvedMandatoryDocsCount >= progress.requiredMandatoryDocsTotal
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-slate-50 border-slate-200 text-slate-700'
                        }`}
                      >
                        <span className="font-bold">Обязательные документы продавца (S3 Vault)</span>
                        <span translate="no" className="font-mono font-black">
                          {progress.approvedMandatoryDocsCount >= progress.requiredMandatoryDocsTotal
                            ? `✓ ${progress.approvedMandatoryDocsCount}/${progress.requiredMandatoryDocsTotal} одобрено`
                            : `✗ ${progress.approvedMandatoryDocsCount}/${progress.requiredMandatoryDocsTotal} одобрено`}
                        </span>
                      </div>

                      <div
                        className={`p-3.5 rounded-2xl border flex items-center justify-between ${
                          progress.passedRequiredRadarCount >= progress.requiredRadarTotal && !progress.hasCriticalRadar
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-slate-50 border-slate-200 text-slate-700'
                        }`}
                      >
                        <span className="font-bold">4 обязательных госреестра РФ (ФССП, ЕФРСБ, Суды, Дом.РФ)</span>
                        <span className="font-mono font-black">
                          {progress.passedRequiredRadarCount >= progress.requiredRadarTotal && !progress.hasCriticalRadar
                            ? '✓ Проверено'
                            : `✗ ${progress.passedRequiredRadarCount}/${progress.requiredRadarTotal}`}
                        </span>
                      </div>

                      <div
                        className={`p-3.5 rounded-2xl border flex items-center justify-between ${
                          progress.evaluatedAxesCount === progress.axesTotal && !progress.hasCriticalAxis
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-slate-50 border-slate-200 text-slate-700'
                        }`}
                      >
                        <span className="font-bold">5 разделов юридической экспертизы (с комментариями)</span>
                        <span className="font-mono font-black">
                          {progress.evaluatedAxesCount === progress.axesTotal && !progress.hasCriticalAxis
                            ? '✓ 5 из 5'
                            : `✗ ${progress.evaluatedAxesCount}/${progress.axesTotal}`}
                        </span>
                      </div>

                      <div
                        className={`p-3.5 rounded-2xl border flex items-center justify-between ${
                          progress.weightedIndex >= 85
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-slate-50 border-slate-200 text-slate-700'
                        }`}
                      >
                        <span className="font-bold">Индекс антибанкротной чистоты (порог ≥ 85%)</span>
                        <span className="font-mono font-black">{progress.weightedIndex}%</span>
                      </div>
                    </div>
                  </div>

                  <LegalMemoGenerator
                    lot={lot}
                    aiProtectionMemo={copilotAnalysis?.draftProtectionMemo612Ru}
                    aiPenaltyPercent={copilotAnalysis?.developerPenaltyPct}
                  />
                  <LegalOperationsLog lot={lot} />
                </div>
              )}

              {/* Persistent Bottom Decision & Strict Gate Bar */}
              <LegalDecisionBar
                lot={lot}
                curatorName={curatorName}
                canApprove={hasAssignedCurator && progress.canApprove}
                isApproving={isApproving}
                missingItems={progress.missingItems}
                onSwitchTab={setActiveTab}
                onOpenRequestDocsModal={() => setIsRequestDocsModalOpen(true)}
                onOpenRejectModal={() => setIsRejectModalOpen(true)}
                onApproveLegal={handleApproveLegal}
              />
            </>
          )}
        </div>
      </div>

      {/* Request Docs & Rejection Modals */}
      <RequestDocsModal
        isOpen={isRequestDocsModalOpen}
        onClose={() => setIsRequestDocsModalOpen(false)}
        selectedDocsList={selectedDocsList}
        setSelectedDocsList={setSelectedDocsList}
        docsNotes={docsNotes}
        setDocsNotes={setDocsNotes}
        onSubmit={handleRequestDocsSubmit}
      />

      <RejectModal
        isOpen={isRejectModalOpen}
        onClose={() => setIsRejectModalOpen(false)}
        rejectionReason={rejectionReason}
        setRejectionReason={setRejectionReason}
        onSubmit={handleRejectLegal}
      />

      {/* Full Cloud S3 Document Vault Modal */}
      {lot && (
        <DocumentVaultModal
          isOpen={isVaultOpen}
          onClose={() => setIsVaultOpen(false)}
          entityType="lot"
          entityId={lot.lotCode}
          entityTitle={`${lot.complexName} (${lot.district})`}
          uploadedByUid={user?.id || 'curator'}
          clientCode={user?.clientCode || 'DEX-LEGAL'}
          canReview={true}
          reviewerName={curatorName}
          onDocumentsChanged={(docs) => setVaultDocs(docs)}
        />
      )}
    </div>
  );
};
