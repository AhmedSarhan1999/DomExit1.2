import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  Download,
  CheckCircle2,
  MessageSquare,
  Phone,
  FileText,
  ArrowRight,
  ShieldCheck,
  AlertTriangle,
  Clock,
  Archive,
  XCircle,
  Award,
  Lock,
  FileSignature,
} from 'lucide-react';
import { BuyerCandidate, BuyerApplication, Lot, DealTrack, UserProfile, Employee } from '../../types';
import { formatRubles } from '../../utils/formatters';
import { showDownloadToast } from '../../utils/downloadManager';
import { apiClient } from '../../services/apiClient';
import { openSignedDocument } from '../../utils/openSignedDocument';
import { EmployeesRepository, matchesCuratorId } from '../../dal/repositories/EmployeesRepository';
import { useLanguage } from '../../i18n/LanguageContext';
import { usePublicChannelsStore } from '../../stores/usePublicChannelsStore';
import { PepSignatureModal } from '../legal/PepSignatureModal';
import { CLOSING_STEPS_6, normalizeClosingStepNum } from '../../utils/closingWorkflow';
import { DealActionItemsCard } from './DealActionItemsCard';
import {
  getCleanCuratorPhone,
  getCuratorPhoneHref,
  getCuratorTelegramHref,
  getCuratorMaxHref,
} from '../../utils/curatorContacts';

export interface BuyerDealsTabProps {
  userBids: BuyerCandidate[];
  activeApplications?: BuyerApplication[];
  archivedApplications?: BuyerApplication[];
  reliabilityScore?: number;
  buyerTier?: string;
  allLots: Lot[];
  allDeals: DealTrack[];
  user: UserProfile | null;
  onRefreshData?: () => Promise<void> | void;
  onDownloadBidProof: (bid: BuyerCandidate) => void;
  onOpenCuratorChat: (lotCode: string, dealId: string) => void;
  onOpenBuyerVault: (lotCode: string) => void;
}

const PAYMENT_LABEL: Record<string, string> = {
  cash_100: '100% Кэш / СБР',
  family_mortgage_approved: 'Семейная ипотека (одобрена)',
  standard_mortgage_approved: 'Стандартная ипотека (одобрена)',
  alternative: 'Альтернативная сделка',
  cash_plus_mortgage: 'Кэш + Ипотека (Семейная / Рыночная)',
  family_mortgage: 'Семейная ипотека',
  mortgage_substitution: 'Кэш + Ипотека',
};

const APP_STATUS_META: Record<
  string,
  { label: string; className: string }
> = {
  in_deal: {
    label: 'В активной сделке',
    className: 'bg-emerald-600 text-white shadow-xs',
  },
  priority_1: {
    label: 'Приоритет №1 (Окно 24ч / Депозит 48ч)',
    className: 'bg-amber-500 text-slate-950 font-black shadow-xs',
  },
  reserve_2: {
    label: '⏳ В листе ожидания (Резерв №2)',
    className: 'bg-sky-100 text-sky-900 border border-sky-200',
  },
  reserve_3: {
    label: '⏳ В листе ожидания (Резерв №3)',
    className: 'bg-sky-100 text-sky-800 border border-sky-200',
  },
  standby_in_other_deal: {
    label: 'Заморожена (вы в другой сделке)',
    className: 'bg-amber-50 text-amber-900 border border-amber-300',
  },
  pending_review: {
    label: 'В очереди на отбор (Активна)',
    className: 'bg-sky-100 text-sky-900 border border-sky-200',
  },
  waitlist: {
    label: '⏳ В листе ожидания',
    className: 'bg-sky-100 text-sky-900 border border-sky-200',
  },
  withdrawn_from_queue: {
    label: 'Отозвана из очереди (без штрафа)',
    className: 'bg-slate-100 text-slate-600 border border-slate-200',
  },
  withdrawn_from_deal: {
    label: 'Отказ от сделки (-15 SLA)',
    className: 'bg-rose-100 text-rose-800 border border-rose-200',
  },
  rejected: {
    label: 'Отклонена / выбран другой кандидат',
    className: 'bg-slate-100 text-slate-600 border border-slate-200',
  },
  completed: {
    label: 'Сделка успешно закрыта',
    className: 'bg-emerald-100 text-emerald-900 border border-emerald-200',
  },
  lot_closed: {
    label: 'Лот закрыт / продан',
    className: 'bg-slate-100 text-slate-600 border border-slate-200',
  },
  expired: {
    label: 'Истек срок SLA',
    className: 'bg-rose-50 text-rose-700 border border-rose-200',
  },
  withdrawn: {
    label: 'Отозвана заявителем',
    className: 'bg-slate-100 text-slate-600 border border-slate-200',
  },
};

function toAsciiPdfText(val: unknown): string {
  const map: Record<string, string> = {
    А:'A',Б:'B',В:'V',Г:'G',Д:'D',Е:'E',Ё:'E',Ж:'Zh',З:'Z',И:'I',Й:'Y',К:'K',Л:'L',М:'M',Н:'N',О:'O',П:'P',Р:'R',С:'S',Т:'T',У:'U',Ф:'F',Х:'Kh',Ц:'Ts',Ч:'Ch',Ш:'Sh',Щ:'Sch',Ъ:'',Ы:'Y',Ь:'',Э:'E',Ю:'Yu',Я:'Ya',
    а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'kh',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya',
  };
  return String(val ?? '')
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/[()\\]/g, (m) => `\\${m}`);
}

function buildPepPdfBlob(sig: Record<string, any>): Blob {
  const lines = [
    'DomExit - PEP 63-FZ Electronic Signature Certificate',
    `Signature ID: ${sig.id || 'pep-record'}`,
    `Lot Code: #${sig.lotCode || '-'}`,
    `Document: ${sig.documentTitle || sig.documentType || 'PEP 63-FZ'}`,
    `Signer: ${sig.userName || 'DomExit User'}${sig.userEmail ? ` (${sig.userEmail})` : ''}`,
    `Signed At: ${sig.signedAt ? new Date(sig.signedAt).toISOString() : '-'}`,
    `SHA-256: ${sig.documentTextHashSha256 || sig.docHashSha256 || '-'}`,
    'Verified under Federal Law No. 63-FZ (PEP).',
  ];
  const contentOps = [
    'BT',
    '/F1 13 Tf',
    '48 760 Td',
    `(${toAsciiPdfText(lines[0])}) Tj`,
    '/F1 10 Tf',
    ...lines.slice(1).map((ln) => `0 -20 Td (${toAsciiPdfText(ln)}) Tj`),
    'ET',
  ].join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${contentOps.length} >>\nstream\n${contentOps}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefStart = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return new Blob([body], { type: 'application/pdf' });
}

async function downloadPepCertificatePdf(sig: {
  id?: string;
  documentTitle?: string;
  documentType?: string;
  lotCode?: string;
  userName?: string;
  userEmail?: string;
  signedAt?: string;
  documentTextHashSha256?: string;
  docHashSha256?: string;
  certificateFileKey?: string;
  pdfKey?: string;
  objectKey?: string;
}): Promise<void> {
  const safeLot = String(sig.lotCode || 'doc').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeId = String(sig.id || 'cert').replace(/[^a-zA-Z0-9_-]/g, '_');
  const pdfFileName = `PEP_Certificate_${safeLot}_${safeId}.pdf`;

  const triggerBlobDownload = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = url;
    a.download = pdfFileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showDownloadToast('Сертификат ПЭП (63-ФЗ, PDF) скачан', 'success');
  };

  const remoteKey = sig.certificateFileKey || sig.pdfKey || sig.objectKey;
  if (remoteKey) {
    try {
      const presign = await apiClient.get<{ url?: string; downloadUrl?: string }>(
        `/api/storage/presign-download?key=${encodeURIComponent(remoteKey)}&lotCode=${encodeURIComponent(
          sig.lotCode || ''
        )}&filename=${encodeURIComponent(pdfFileName)}&download=1`,
        {
          headers: { Accept: 'application/pdf, application/json' },
          skipCache: true,
        }
      );
      const targetUrl = presign?.downloadUrl || presign?.url;
      if (targetUrl) {
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = targetUrl;
        a.download = pdfFileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        showDownloadToast('Сертификат ПЭП (63-ФЗ, PDF) скачан', 'success');
        return;
      }
    } catch {
      // fall through
    }
  }

  if (sig.id) {
    try {
      const apiBase = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
      const res = await fetch(
        `${apiBase}/api/pep/certificate/${encodeURIComponent(sig.id)}?download=1&format=pdf`,
        {
          method: 'GET',
          credentials: 'include',
          headers: { Accept: 'application/pdf' },
        }
      );
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && contentType.includes('application/pdf')) {
        const buf = await res.arrayBuffer();
        triggerBlobDownload(new Blob([buf], { type: 'application/pdf' }));
        return;
      }
    } catch {
      // fall through to client PDF generation
    }
  }

  triggerBlobDownload(buildPepPdfBlob(sig));
}

export const BuyerDealsTab: React.FC<BuyerDealsTabProps> = ({
  userBids,
  activeApplications = [],
  archivedApplications = [],
  reliabilityScore = 100,
  buyerTier,
  allLots,
  allDeals,
  user,
  onRefreshData,
  onDownloadBidProof,
  onOpenCuratorChat,
  onOpenBuyerVault,
}) => {
  const { language } = useLanguage();
  const { channels } = usePublicChannelsStore();
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [queueWithdrawConfirmId, setQueueWithdrawConfirmId] = useState<string | null>(null);
  const [dealWithdrawTarget, setDealWithdrawTarget] = useState<BuyerApplication | null>(null);
  const [withdrawReason, setWithdrawReason] = useState<string>('');
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showArchive, setShowArchive] = useState<boolean>(false);
  const [pepSignatures, setPepSignatures] = useState<any[]>([]);
  const [curatorsMap, setCuratorsMap] = useState<Record<string, Employee>>({});
  const [pepModal, setPepModal] = useState<{
    isOpen: boolean;
    documentType: 'nda_viewing_act' | 'buyer_reservation_terms';
    lotCode: string;
  }>({ isOpen: false, documentType: 'nda_viewing_act', lotCode: '' });

  const loadBuyerPepSignatures = async () => {
    try {
      const res = await apiClient.pep.getMySignatures();
      setPepSignatures((res as any)?.signatures || []);
    } catch {
      setPepSignatures([]);
    }
  };

  useEffect(() => {
    let mounted = true;
    EmployeesRepository.getAssignableCurators()
      .then((list) => {
        if (!mounted) return;
        const map: Record<string, Employee> = {};
        list.forEach((emp) => {
          if (emp.id) map[emp.id] = emp;
        });
        setCuratorsMap(map);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (user?.id) {
      loadBuyerPepSignatures();
    }
  }, [user?.id, activeApplications.length]);

  const effectiveTier = (buyerTier || (user as any)?.buyerTier || 'silver').toLowerCase();
  const activeSlotCount = activeApplications.length;

  const handleQueueWithdraw = async (app: BuyerApplication) => {
    setWithdrawingId(app.id);
    setFeedbackMsg(null);
    try {
      const res = await apiClient.matching.withdrawApplication(
        app.id,
        'Отзыв заявки из очереди покупателем'
      );
      setFeedbackMsg({
        type: 'ok',
        text: res.message || `Заявка по лоту #${app.lotCode} отозвана без штрафа. Слот освобожден.`,
      });
      await onRefreshData?.();
    } catch (err: any) {
      setFeedbackMsg({
        type: 'err',
        text: err?.message || 'Не удалось отозвать заявку',
      });
    } finally {
      setWithdrawingId(null);
      setQueueWithdrawConfirmId(null);
    }
  };

  const handleConfirmDealWithdraw = async () => {
    if (!dealWithdrawTarget) return;
    setWithdrawingId(dealWithdrawTarget.id);
    setFeedbackMsg(null);
    try {
      const res = await apiClient.matching.withdrawApplication(
        dealWithdrawTarget.id,
        withdrawReason.trim() || 'Отказ победителя от выхода на сделку'
      );
      setDealWithdrawTarget(null);
      setWithdrawReason('');
      setFeedbackMsg({
        type: 'ok',
        text:
          res.message ||
          `Вы отказались от сделки по лоту #${dealWithdrawTarget.lotCode}. Списано -15 баллов SLA.`,
      });
      await onRefreshData?.();
    } catch (err: any) {
      setFeedbackMsg({
        type: 'err',
        text: err?.message || 'Ошибка при отказе от сделки',
      });
    } finally {
      setWithdrawingId(null);
      setQueueWithdrawConfirmId(null);
    }
  };

  // Fallback to legacy candidates only for lots not represented in buyer_applications
  const representedLotCodes = new Set(
    [...activeApplications, ...archivedApplications].map((a) => String(a.lotCode || '').toUpperCase())
  );
  const legacyOnlyBids = userBids.filter(
    (b) => !representedLotCodes.has(String(b.lotCode || '').toUpperCase())
  );

  return (
    <div className="space-y-6">
      {/* Main 3-Slot Active Applications Card */}
      <div className="bg-white rounded-3xl p-6 sm:p-8 border border-slate-200 shadow-xl space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-black text-slate-900 tracking-tight">
                Мои заявки на покупку ({activeSlotCount} из макс. 3 активных)
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-black border ${
                  effectiveTier === 'gold'
                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                    : effectiveTier === 'bronze'
                    ? 'bg-orange-50 text-orange-900 border-orange-200'
                    : 'bg-slate-100 text-slate-800 border-slate-300'
                }`}
              >
                {effectiveTier === 'gold' ? '🥇 Gold' : effectiveTier === 'bronze' ? '🥉 Bronze' : '🥈 Silver'} • SLA {reliabilityScore}/100
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Одновременно можно участвовать не более чем в 3 активных лотах. Отзыв из очереди свободен и без штрафов; отказ после победы снижает SLA на -15 баллов.
            </p>
          </div>
          <Link
            to="/opportunities"
            className="min-h-[44px] inline-flex items-center px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs shadow-xs transition-colors shrink-0"
          >
            Открыть каталог лотов РФ →
          </Link>
        </div>

        {feedbackMsg && (
          <div
            className={`p-3.5 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-3 ${
              feedbackMsg.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <span>{feedbackMsg.text}</span>
            <button
              type="button"
              onClick={() => setFeedbackMsg(null)}
              aria-label="Закрыть уведомление"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-800 cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
        )}

        {activeApplications.length === 0 && legacyOnlyBids.length === 0 ? (
          <div className="p-10 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-3">
            <p className="text-sm font-bold text-slate-700">
              У вас пока нет активных заявок на покупку
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Выберите проверенную квартиру в каталоге переуступок и подайте заявку в окно отбора (до 3 активных слотов одновременно).
            </p>
            <Link
              to="/opportunities"
              className="min-h-[44px] inline-flex items-center space-x-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold"
            >
              <span>Перейти к выбору объекта</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {activeApplications.map((app) => {
              const matchedLot = allLots.find(
                (l) => l.lotCode.toUpperCase() === (app.lotCode || '').toUpperCase()
              );
              const linkedDeal = allDeals.find(
                (d) => d.lotCode.toUpperCase() === (app.lotCode || '').toUpperCase()
              );
              const lotDisplayTitle =
                app.lotTitle ||
                (matchedLot ? `${matchedLot.complexName} (${matchedLot.district})` : `Лот #${app.lotCode}`);
              const formattedDate = app.createdAt
                ? new Date(app.createdAt).toLocaleString('ru-RU')
                : 'Недавно';
              const statusKey = app.queueStatus || 'pending_review';
              const statusMeta = APP_STATUS_META[statusKey] || {
                label: statusKey,
                className: 'bg-slate-100 text-slate-800',
              };
              const isWinner = app.queueStatus === 'priority_1' || app.queueStatus === 'in_deal';
              const isStandby = app.queueStatus === 'standby_in_other_deal';
              const isWaitlist =
                app.queueStatus === 'reserve_2' ||
                app.queueStatus === 'reserve_3' ||
                app.queueStatus === 'waitlist';
              const isWithdrawing = withdrawingId === app.id;

              const liquidityAmount =
                app.confirmedCashRub || app.availableLiquidityRub || app.offeredPriceRub || app.lotPriceRub || 0;
              const paymentLabel =
                PAYMENT_LABEL[app.paymentMethod || 'cash_100'] || '100% Кэш / СБР';
              const proofDocs = Array.isArray(app.proofDocuments) ? app.proofDocuments : [];

              const curatorData = matchedLot?.curator;
              const liveCurator = matchedLot
                ? curatorsMap[matchedLot.assignedEmployeeId || ''] ||
                  Object.values(curatorsMap).find((c) => matchesCuratorId(matchedLot as any, c))
                : undefined;
              const curatorName =
                liveCurator?.name ||
                app.curatorName ||
                linkedDeal?.assignedEmployeeName ||
                linkedDeal?.curatorName ||
                curatorData?.name ||
                'Персональный куратор DomExit';
              const cleanPhone = getCleanCuratorPhone(liveCurator?.phone || curatorData?.phone);
              const curatorPhoneHref = getCuratorPhoneHref(cleanPhone);
              const curatorTelegramHref = getCuratorTelegramHref(
                liveCurator?.telegram || curatorData?.telegram,
                channels.telegramBotUrl,
                channels.telegramChannelUrl
              );
              const curatorMaxHref = getCuratorMaxHref(
                liveCurator?.maxProfile || curatorData?.maxProfile,
                liveCurator?.whatsapp || curatorData?.whatsapp
              );

              const lotSigs = pepSignatures.filter(
                (s) =>
                  String(s.lotCode || '').toUpperCase() === String(app.lotCode || '').toUpperCase() &&
                  s.status === 'signed'
              );
              const ndaSigned =
                lotSigs.some(
                  (s) => s.documentType === 'nda_viewing_act' || s.documentType === 'buyer_nda'
                ) || Boolean(app.ndaSigned);
              const offerSigned = lotSigs.some(
                (s) =>
                  s.documentType === 'buyer_reservation_terms' ||
                  s.documentType === 'buyer_offer' ||
                  s.documentType === 'application_offer'
              );
              const bothPepSigned = ndaSigned && offerSigned;

              return (
                <div
                  key={app.id}
                  className={`p-5 rounded-2xl border space-y-4 transition-all ${
                    isWinner
                      ? 'border-emerald-300 bg-emerald-50/40 shadow-sm'
                      : isStandby
                      ? 'border-amber-200 bg-amber-50/30'
                      : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/opportunities/${app.lotCode}`}
                          className="font-mono font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-0.5 rounded text-xs"
                        >
                          #{app.lotCode}
                        </Link>
                        <Link
                          to={`/opportunities/${app.lotCode}`}
                          className="font-bold text-sm text-slate-900 hover:text-emerald-700"
                        >
                          {lotDisplayTitle}
                        </Link>
                      </div>
                      <span className="text-xs text-slate-500 mt-1 block">
                        Подано: {formattedDate} • Заявитель: {app.userName || user?.name} ({user?.clientCode || app.userEmail})
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-1 rounded-full bg-white border border-slate-200 text-slate-800 text-xs font-bold">
                        Score: {app.closingScore ?? 0}/105 • Match {app.matchScore ?? 0}%
                      </span>
                      <span className={`px-3 py-1 rounded-full text-xs font-bold ${statusMeta.className}`}>
                        {statusMeta.label}
                        {isStandby && app.activeDealLotCode ? ` (#${app.activeDealLotCode})` : ''}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-3.5 bg-white rounded-xl border border-slate-200 text-xs">
                    <div>
                      <span className="text-slate-500 block text-xs">Подтвержденный бюджет:</span>
                      <span className="font-mono font-bold text-slate-900">
                        {liquidityAmount > 0 ? formatRubles(liquidityAmount) : 'По Buy-Box профилю'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-xs">Формат расчетов:</span>
                      <span className="font-bold text-slate-800">{paymentLabel}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-xs">Условия и SLA:</span>
                      <span className="font-semibold text-slate-800">
                        {app.readiness24h ? 'Выход за 24ч' : 'Стандарт'} • {app.deposit48h ? 'Депозит 48ч' : 'По договору'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-xs">Цифровая подпись:</span>
                      <span className="inline-flex items-center space-x-1 font-bold text-emerald-700 mt-0.5">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                        <span>{app.ndaSigned ? 'ПЭП 63-ФЗ + NDA' : 'Оформляется'}</span>
                      </span>
                    </div>
                  </div>

                  {isWaitlist && (
                    <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-950 flex items-start space-x-2">
                      <Clock className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
                      <span>
                        <strong>
                          Вы в листе ожидания (
                          {app.queueStatus === 'reserve_2'
                            ? 'Резерв №2'
                            : app.queueStatus === 'reserve_3'
                            ? 'Резерв №3'
                            : 'Приоритетная очередь'}
                          ).
                        </strong>{' '}
                        Объект сейчас забронирован другим кандидатом. Если текущая сделка не состоится, куратор передаст лот в вашу пользу согласно очереди.
                      </span>
                    </div>
                  )}

                  {(app.curatorVerificationStatus === 'verified' ||
                    app.curatorVerificationStatus === 'needs_clarification' ||
                    app.buyerComment ||
                    proofDocs.length > 0) && (
                    <div className="p-3 rounded-xl bg-white border border-slate-200 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-600">
                          Проверка и материалы заявки:
                        </span>
                        {app.curatorVerificationStatus === 'verified' && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                            ✓ Проверено куратором
                          </span>
                        )}
                        {app.curatorVerificationStatus === 'needs_clarification' && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-xs font-bold">
                            📝 Требуется уточнение куратора
                          </span>
                        )}
                      </div>
                      {app.curatorVerificationNote && (
                        <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950">
                          <strong>Комментарий куратора:</strong> {app.curatorVerificationNote}
                        </div>
                      )}
                      {app.buyerComment && (
                        <div className="text-xs text-slate-600">
                          <strong>Ваш комментарий:</strong> {app.buyerComment}
                        </div>
                      )}
                      {proofDocs.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {proofDocs.map((doc, idx) => (
                            <button
                              key={`${doc.objectKey}-${idx}`}
                              type="button"
                              onClick={async () => {
                                const ok = await openSignedDocument({
                                  objectKey: doc.objectKey,
                                  fileName: doc.name,
                                  lotCode: app.lotCode,
                                  mode: 'view',
                                });
                                if (!ok) {
                                  setFeedbackMsg({
                                    type: 'err',
                                    text: 'Не удалось открыть документ',
                                  });
                                }
                              }}
                              className="min-h-[44px] inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-indigo-50 border border-slate-200 text-xs font-bold text-indigo-700 cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              <span className="truncate max-w-[180px]">{doc.name}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {isStandby && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start space-x-2">
                      <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        Вы уже выбраны победителем по лоту <strong>#{app.activeDealLotCode}</strong>. Эта заявка временно переведена в лист ожидания и автоматически вернется к активному отбору, если та сделка сорвется.
                      </span>
                    </div>
                  )}

                  {isWinner && (
                    <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-950 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center space-x-2 font-bold">
                          <Award className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span>
                            Поздравляем! Вы зафиксированы как Приоритет №1 по объекту #{app.lotCode}. Куратор сопровождает выход на аккредитив и ДДУ.
                          </span>
                        </div>
                        <Link
                          to={`/opportunities/${app.lotCode}`}
                          className="min-h-[44px] inline-flex items-center px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shrink-0"
                        >
                          Паспорт лота →
                        </Link>
                      </div>

                      {/* Mandatory PEP 63-FZ Step before unlocking private Seller Vault */}
                      <div className="p-3.5 rounded-xl bg-white border border-emerald-300 space-y-2.5 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                          <span className="text-xs font-black tracking-wide text-slate-800 flex items-center space-x-1.5 min-w-0">
                            <FileSignature className="w-4 h-4 text-indigo-600 shrink-0" />
                            <span>Подписание ПЭП (63-ФЗ) для доступа к документам:</span>
                          </span>
                          {bothPepSigned && (
                            <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-black">
                              ✓ Доступ к документам открыт
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setPepModal({
                                isOpen: true,
                                documentType: 'nda_viewing_act',
                                lotCode: app.lotCode,
                              })
                            }
                            className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-black flex items-center space-x-1.5 cursor-pointer transition-colors ${
                              ndaSigned
                                ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                                : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs'
                            }`}
                          >
                            {ndaSigned ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <FileSignature className="w-3.5 h-3.5 shrink-0" />}
                            <span>{ndaSigned ? '✓ NDA подписано (63-ФЗ)' : '1. Подписать NDA (ПЭП 63-ФЗ)'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setPepModal({
                                isOpen: true,
                                documentType: 'buyer_reservation_terms',
                                lotCode: app.lotCode,
                              })
                            }
                            className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-black flex items-center space-x-1.5 cursor-pointer transition-colors ${
                              offerSigned
                                ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                                : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs'
                            }`}
                          >
                            {offerSigned ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <FileSignature className="w-3.5 h-3.5 shrink-0" />}
                            <span>
                              {offerSigned
                                ? '✓ Оферта 2.5% подписана (63-ФЗ)'
                                : '2. Подписать оферту 2.5% (ПЭП)'}
                            </span>
                          </button>

                          {(() => {
                            const lotUpper = String(app.lotCode || '').trim().toUpperCase();
                            const ndaSig = pepSignatures.find(
                              (s) =>
                                String(s.lotCode || '').trim().toUpperCase() === lotUpper &&
                                s.status === 'signed' &&
                                (s.documentType === 'nda_viewing_act' || s.documentType === 'buyer_nda')
                            );
                            const offerSig = pepSignatures.find(
                              (s) =>
                                String(s.lotCode || '').trim().toUpperCase() === lotUpper &&
                                s.status === 'signed' &&
                                (s.documentType === 'buyer_reservation_terms' ||
                                  s.documentType === 'buyer_offer' ||
                                  s.documentType === 'application_offer')
                            );
                            return (
                              <>
                                {ndaSig && (
                                  <button
                                    type="button"
                                    onClick={() => void downloadPepCertificatePdf(ndaSig)}
                                    className="min-h-[44px] px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs font-bold flex items-center space-x-1.5 cursor-pointer transition-colors"
                                  >
                                    <Download className="w-3.5 h-3.5 shrink-0" />
                                    <span>Скачать сертификат NDA</span>
                                  </button>
                                )}
                                {offerSig && (
                                  <button
                                    type="button"
                                    onClick={() => void downloadPepCertificatePdf(offerSig)}
                                    className="min-h-[44px] px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs font-bold flex items-center space-x-1.5 cursor-pointer transition-colors"
                                  >
                                    <Download className="w-3.5 h-3.5 shrink-0" />
                                    <span>Скачать сертификат оферты</span>
                                  </button>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </div>

                      {linkedDeal?.escrowWorkflow?.step && (
                        <div className="bg-white/90 border border-emerald-200 rounded-xl p-3 space-y-2">
                          <div className="text-xs font-black uppercase tracking-wider text-emerald-800">
                            Статус банковского закрытия сделки ({linkedDeal.escrowWorkflow.bankName || 'Эскроу / СБР'}):
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5 text-xs">
                            {CLOSING_STEPS_6.map((st) => {
                              const currentNum = normalizeClosingStepNum(linkedDeal.escrowWorkflow!.step);
                              const passed = st.num <= currentNum;
                              return (
                                <div
                                  key={st.id}
                                  className={`min-h-[40px] px-2 py-1.5 rounded-lg font-bold text-center border flex items-center justify-center ${
                                    passed
                                      ? 'bg-emerald-600 text-white border-emerald-700'
                                      : 'bg-slate-100 text-slate-600 border-slate-300'
                                  }`}
                                >
                                  {st.shortTitle}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <DealActionItemsCard
                        deal={linkedDeal}
                        assignee="buyer"
                        userId={user?.id}
                        clientCode={user?.clientCode}
                        onTaskUpdated={onRefreshData}
                        onOpenPep={(docType, code) =>
                          setPepModal({
                            isOpen: true,
                            documentType:
                              docType === 'nda_viewing_act' ? 'nda_viewing_act' : 'buyer_reservation_terms',
                            lotCode: code,
                          })
                        }
                      />

                      <div className="pt-2.5 border-t border-emerald-200/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-emerald-100">
                        <div>
                          <span className="text-xs font-bold uppercase tracking-wider text-emerald-700 block">
                            Персональный куратор сделки
                          </span>
                          <h5 className="font-bold text-xs text-slate-900">{curatorName}</h5>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenCuratorChat(app.lotCode, linkedDeal?.dealId || '')}
                            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center space-x-1.5 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Чат с куратором</span>
                          </button>
                          {curatorPhoneHref && (
                            <a
                              href={curatorPhoneHref}
                              className="min-h-[44px] px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-xs flex items-center space-x-1.5"
                            >
                              <Phone className="w-3.5 h-3.5 text-emerald-600" />
                              <span>{cleanPhone}</span>
                            </a>
                          )}
                          <a
                            href={curatorTelegramHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center space-x-1.5"
                          >
                            <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
                            <span>Telegram</span>
                          </a>
                          {curatorMaxHref && (
                            <a
                              href={curatorMaxHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[44px] px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 font-bold text-xs flex items-center space-x-1.5"
                            >
                              <MessageSquare className="w-3.5 h-3.5 text-indigo-600" />
                              <span>MAX</span>
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={!bothPepSigned}
                            onClick={() => onOpenBuyerVault(app.lotCode)}
                            title={
                              bothPepSigned
                                ? 'Открыть документы сделки (ДДУ и закрытие)'
                                : 'Сначала подпишите NDA и Оферту 2.5% (ПЭП 63-ФЗ)'
                            }
                            className={`min-h-[44px] px-3 py-2 rounded-xl font-bold text-xs flex items-center space-x-1.5 border ${
                              bothPepSigned
                                ? 'bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border-indigo-200 cursor-pointer'
                                : 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                            }`}
                          >
                            {bothPepSigned ? <FileText className="w-3.5 h-3.5 text-indigo-600" /> : <Lock className="w-3.5 h-3.5" />}
                            <span>{bothPepSigned ? 'Документы сделки' : 'Документы (требуется ПЭП)'}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Footer actions: Withdraw from queue (0 penalty) OR Withdraw from active deal (-15 SLA modal) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80">
                    <Link
                      to={`/opportunities/${app.lotCode}`}
                      className="min-h-[44px] inline-flex items-center text-xs font-bold text-indigo-700 hover:text-indigo-900 hover:underline"
                    >
                      Перейти к карточке объекта #{app.lotCode} →
                    </Link>

                    {isWinner ? (
                      <button
                        type="button"
                        disabled={isWithdrawing}
                        onClick={() => {
                          setDealWithdrawTarget(app);
                          setWithdrawReason('');
                        }}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-bold text-xs flex items-center space-x-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5 text-rose-600" />
                        <span>Отказаться от сделки</span>
                      </button>
                    ) : queueWithdrawConfirmId === app.id ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-rose-800">
                          Точно отозвать заявку?
                        </span>
                        <button
                          type="button"
                          disabled={isWithdrawing}
                          onClick={() => handleQueueWithdraw(app)}
                          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isWithdrawing ? 'Отзыв...' : 'Подтвердить отзыв'}
                        </button>
                        <button
                          type="button"
                          disabled={isWithdrawing}
                          onClick={() => setQueueWithdrawConfirmId(null)}
                          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs transition-colors cursor-pointer"
                        >
                          Отмена
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={isWithdrawing}
                        onClick={() => setQueueWithdrawConfirmId(app.id)}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs flex items-center space-x-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5 text-slate-500" />
                        <span>{isWithdrawing ? 'Отзыв...' : 'Отозвать заявку (без штрафа)'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Legacy Candidate Records Fallback */}
            {legacyOnlyBids.map((bid) => {
              const matchedLot = allLots.find(
                (l) => l.lotCode.toUpperCase() === (bid.lotCode || '').toUpperCase()
              );
              const lotDisplayTitle = matchedLot
                ? `${matchedLot.complexName} (${matchedLot.district})`
                : `Лот #${bid.lotCode}`;
              const formattedDate = bid.timestamp
                ? new Date(bid.timestamp).toLocaleString('ru-RU')
                : bid.requestedTimestamp;

              return (
                <div
                  key={bid.id}
                  className="p-5 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/opportunities/${bid.lotCode}`}
                          className="font-mono font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-0.5 rounded text-xs"
                        >
                          #{bid.lotCode}
                        </Link>
                        <Link
                          to={`/opportunities/${bid.lotCode}`}
                          className="font-bold text-sm text-slate-900 hover:text-emerald-700"
                        >
                          {lotDisplayTitle}
                        </Link>
                      </div>
                      <span className="text-xs text-slate-500 mt-1 block">
                        Подано: {formattedDate} • Заявитель: {bid.name} ({bid.clientCode || user?.clientCode})
                      </span>
                    </div>

                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-sky-100 text-sky-800">
                      {bid.status === 'priority_reserved'
                        ? '✓ Утверждено куратором'
                        : 'На рассмотрении куратора'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-white rounded-xl border border-slate-200 text-xs">
                    <div>
                      <span className="text-slate-500 block text-xs">Подтвержденный кэш:</span>
                      <span className="font-mono font-bold text-slate-900">
                        {formatRubles(bid.availableLiquidity)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-xs">Регламент выхода:</span>
                      <span className="font-bold text-slate-800">{bid.readinessTimeline}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-xs">Документ к заявке:</span>
                      {bid.documentId || bid.bankApprovalDocUrl ? (
                        <button
                          type="button"
                          onClick={() => onDownloadBidProof(bid)}
                          className="min-h-[44px] text-sky-700 hover:underline font-bold flex items-center space-x-1 mt-0.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span className="truncate">
                            {bid.bankApprovalDocName || 'Подтверждение_ликвидности.pdf'}
                          </span>
                        </button>
                      ) : (
                        <span className="text-slate-400">В обработке</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Archive Section */}
      {archivedApplications.length > 0 && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setShowArchive((v) => !v)}
              className="min-h-[44px] flex items-center space-x-2 text-sm font-black text-slate-800 hover:text-indigo-700 cursor-pointer"
            >
              <Archive className="w-4 h-4 text-slate-500" />
              <span>
                {language === 'ru'
                  ? `Архив заявок (${archivedApplications.length})`
                  : `Applications Archive (${archivedApplications.length})`}
              </span>
              <span className="text-xs font-semibold text-slate-400">
                {showArchive
                  ? language === 'ru'
                    ? '▲ Свернуть'
                    : '▲ Collapse'
                  : language === 'ru'
                  ? '▼ Показать'
                  : '▼ Show'}
              </span>
            </button>
          </div>

          {showArchive && (
            <div className="space-y-3 pt-2 border-t border-slate-100">
              {archivedApplications.map((app) => {
                const statusKey = app.queueStatus || 'withdrawn';
                const isCompletedWin = statusKey === 'completed' || app.status === 'completed';
                const isRejectedArchive = statusKey === 'rejected' || app.status === 'rejected';
                const statusMeta = APP_STATUS_META[statusKey] || {
                  label: statusKey,
                  className: 'bg-slate-100 text-slate-600',
                };
                return (
                  <div
                    key={app.id}
                    className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                      isCompletedWin
                        ? 'bg-emerald-50/70 border-emerald-300 shadow-xs'
                        : isRejectedArchive
                        ? 'bg-rose-50/60 border-rose-200'
                        : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/opportunities/${app.lotCode}`}
                          className="font-mono font-bold text-indigo-700 hover:underline"
                        >
                          #{app.lotCode}
                        </Link>
                        <span className="font-bold text-slate-900">{app.lotTitle || `Лот #${app.lotCode}`}</span>
                        {isCompletedWin && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-black">
                            🏆 Вы победили — сделка успешно закрыта
                          </span>
                        )}
                      </div>
                      <p className="text-slate-500">
                        Подана: {app.createdAt ? new Date(app.createdAt).toLocaleString('ru-RU') : '—'}
                        {(app.completedAt || app.withdrawnAt || app.rejectedAt)
                          ? ` • Завершена: ${new Date(app.completedAt || app.withdrawnAt || app.rejectedAt || '').toLocaleString('ru-RU')}`
                          : ''}
                      </p>
                      {isRejectedArchive && app.rejectionReason && (
                        <p className="text-xs text-rose-800 bg-white/80 border border-rose-200 rounded-lg px-2.5 py-1 inline-block">
                          <strong>Причина отклонения:</strong> {app.rejectionReason}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 self-start sm:self-center">
                      {isCompletedWin && (
                        <button
                          type="button"
                          onClick={() => onOpenBuyerVault(app.lotCode)}
                          className="min-h-[44px] px-3 py-1.5 rounded-xl bg-white hover:bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold text-xs flex items-center space-x-1.5 cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Документы закрытия</span>
                        </button>
                      )}
                      <span className={`px-3 py-1 rounded-full font-bold ${statusMeta.className}`}>
                        {statusMeta.label}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modal for Winner Deal Withdrawal (-15 SLA Warning) */}
      {dealWithdrawTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 border border-rose-200 shadow-2xl space-y-4">
            <div className="flex items-start space-x-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-black text-slate-900">
                  Отказ от активной сделки по лоту #{dealWithdrawTarget.lotCode}
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Вы уже закреплены победителем (Приоритет №1). При отказе от выхода на сделку:
                </p>
              </div>
            </div>

            <ul className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-950 space-y-1.5 list-disc pl-6">
              <li>
                Ваш рейтинг надежности (<strong>SLA</strong>) будет снижен на <strong>-15 баллов</strong>.
              </li>
              <li>
                Объект <strong>#{dealWithdrawTarget.lotCode}</strong> вернется в активную продажу и перейдет следующему кандидату.
              </li>
              <li>
                Ваши замороженные заявки по другим лотам будут разморожены и вернутся в очередь отбора.
              </li>
            </ul>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 block">
                Причина отказа (необязательно):
              </label>
              <input
                type="text"
                value={withdrawReason}
                onChange={(e) => setWithdrawReason(e.target.value)}
                placeholder="Например: изменились условия одобрения ипотеки"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-base md:text-xs focus:outline-none focus:border-rose-500"
              />
            </div>

            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                disabled={withdrawingId === dealWithdrawTarget.id}
                onClick={() => setDealWithdrawTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer"
              >
                Остаться в сделке
              </button>
              <button
                type="button"
                disabled={withdrawingId === dealWithdrawTarget.id}
                onClick={handleConfirmDealWithdraw}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-sm cursor-pointer disabled:opacity-50"
              >
                {withdrawingId === dealWithdrawTarget.id
                  ? 'Оформляем отказ...'
                  : 'Подтвердить отказ (-15 SLA)'}
              </button>
            </div>
          </div>
        </div>
      )}

      <PepSignatureModal
        isOpen={pepModal.isOpen}
        onClose={() => setPepModal((prev) => ({ ...prev, isOpen: false }))}
        documentType={pepModal.documentType}
        lotCode={pepModal.lotCode}
        onSigned={() => {
          loadBuyerPepSignatures();
          onRefreshData?.();
        }}
      />
    </div>
  );
};
