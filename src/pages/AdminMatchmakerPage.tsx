import React, { useState, useEffect } from 'react';
import { useParams, useSearchParams, Link, useNavigate } from 'react-router-dom';
import { isValidLotRecord } from '../utils/lotGuards';
import { useLanguage } from '../i18n/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { formatRubles } from '../utils/formatters';
import { AdminSidebar } from '../components/layout/AdminSidebar';
import { AdminHeader } from '../components/layout/AdminHeader';
import { DocumentVaultModal } from '../components/documents/DocumentVaultModal';
import { LotsRepository } from '../dal/repositories/LotsRepository';
import { DealsRepository } from '../dal/repositories/DealsRepository';
import { DatabaseGateway } from '../dal/DatabaseGateway';
import { apiClient } from '../services/apiClient';
import { showDownloadToast } from '../utils/downloadManager';
import { Lot } from '../types';
import { StagedDropQueueManager } from '../components/admin/StagedDropQueueManager';
import { getEmployeeAliases, matchesEmployeeAliases } from '../components/admin/employeeAliasMatcher';
import { LotThumbnail } from '../components/shared/LotThumbnail';
import {
  CheckCircle2,
  ArrowRight,
  ShieldCheck,
  HardDrive,
  FileSignature,
  Download,
} from 'lucide-react';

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

export const AdminMatchmakerPage: React.FC = () => {
  const { lotId } = useParams<{ lotId: string }>();
  const [searchParams] = useSearchParams();
  const currentLotCode = (lotId || searchParams.get('lot') || '').trim();
  const { language } = useLanguage();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [lot, setLot] = useState<Lot | null>(null);
  const [allLots, setAllLots] = useState<Lot[]>([]);
  const [linkedDealId, setLinkedDealId] = useState<string>('');
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [warningToast, setWarningToast] = useState<string | null>(null);
  const [isBuyerVaultOpen, setIsBuyerVaultOpen] = useState<boolean>(false);
  const [lotPepSignatures, setLotPepSignatures] = useState<any[]>([]);
  const [pepPartyIds, setPepPartyIds] = useState<{ buyers: string[]; sellers: string[] }>({ buyers: [], sellers: [] });

  const isEmployee = user?.activeRole === 'employee';
  const employeeAliases = getEmployeeAliases(user);
  const currentEmployeeId = user?.assignedEmployeeId || (isEmployee ? user?.id || '' : '');
  const curatorName =
    user?.name || (isEmployee ? 'Куратор DomExit' : 'Владелец платформы');

  const normalizeLot = (raw: Lot): Lot => {
    const canonicalCode = String(raw.lotCode || (raw as any).code || raw.id || '').trim();
    const assignedId =
      raw.assignedEmployeeId || raw.assignedCuratorId || (raw as any).curatorEmployeeId || (raw as any).curatorId || undefined;
    return {
      ...raw,
      lotCode: canonicalCode,
      assignedEmployeeId: assignedId,
      assignedCuratorId: raw.assignedCuratorId || assignedId,
    };
  };

  const loadData = async () => {
    if (!user) return;
    const [freshLotsRes, repoLots] = await Promise.all([
      apiClient.get<{ items?: Lot[] }>('/api/data/lots?limit=500', { skipCache: true }).catch(() => ({ items: [] })),
      LotsRepository.getAll({ status: 'all', includePendingApproval: true }).catch(() => []),
    ]);
    const mergedMap = new Map<string, Lot>();
    for (const item of [...(repoLots || []), ...(Array.isArray(freshLotsRes?.items) ? freshLotsRes.items : [])]) {
      if (!item || !isValidLotRecord(item)) continue;
      const norm = normalizeLot(item);
      const key = norm.lotCode.toUpperCase();
      if (key) mergedMap.set(key, norm);
    }
    const allRawLots = Array.from(mergedMap.values());
    const rawLots = isEmployee
      ? allRawLots.filter((l) => matchesEmployeeAliases(l, employeeAliases))
      : allRawLots;

    const upperCode = currentLotCode.toUpperCase();
    const getLotPriority = (l: Lot) => {
      const st = String(l.status || '').toLowerCase();
      if (st === 'available' || st === 'active' || l.isPublished === true) return 0;
      if (st === 'in_deal' || st === 'reserved' || st === 'deal_closing') return 1;
      if (st === 'closed' || st === 'sold') return 3;
      return 2;
    };

    let lotsData = rawLots
      .filter((l) => {
        const st = String(l.status || '').toLowerCase();
        if (upperCode && l.lotCode.toUpperCase() === upperCode) return true;
        return st !== 'rejected' && st !== 'blocked';
      })
      .sort((a, b) => {
        const pd = getLotPriority(a) - getLotPriority(b);
        if (pd !== 0) return pd;
        return String((b as any).updatedAt || (b as any).createdAt || b.publishedAt || '').localeCompare(
          String((a as any).updatedAt || (a as any).createdAt || a.publishedAt || '')
        );
      });
    let current = upperCode
      ? lotsData.find(
          (l) =>
            l.lotCode.toUpperCase() === upperCode ||
            l.id.toUpperCase() === upperCode
        ) || null
      : lotsData[0] || null;

    if (upperCode) {
      const fetched = await LotsRepository.getByCode(upperCode, { fresh: true });
      if (fetched && isValidLotRecord(fetched)) {
        current = normalizeLot(fetched);
        const idx = lotsData.findIndex(
          (l) => l.lotCode.toUpperCase() === current!.lotCode.toUpperCase()
        );
        if (idx >= 0) {
          lotsData[idx] = current;
        } else {
          lotsData = [current, ...lotsData];
        }
      }
    }

    if (!current && !upperCode && lotsData.length > 0) {
      current = lotsData[0];
    }

    setAllLots(lotsData);
    setLot(current || null);

    if (current) {
      if (!lotId || current.lotCode.toUpperCase() !== upperCode) {
        navigate(`/admin/matchmaker/${current.lotCode}`, { replace: true });
      }
      const [deal, pepRes] = await Promise.all([
        DealsRepository.getById(current.lotCode),
        apiClient.pep.getMySignatures(current.lotCode).catch(() => null),
      ]);
      if (deal) {
        setLinkedDealId(deal.dealId);
      } else {
        setLinkedDealId('');
      }
      const buyerIds = new Set(
        [
          (deal as any)?.buyerId,
          deal?.buyerUserId,
          ...(Array.isArray((current as any).buyerApplications)
            ? (current as any).buyerApplications
                .filter((app: any) => !app?.status || app.status !== 'rejected')
                .map((app: any) => app?.buyerId || app?.userId)
            : []),
        ]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      const sellerIds = new Set(
        [(deal as any)?.sellerId, deal?.sellerUserId, current.sellerUserId, (current as any).sellerId]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      const rawSigs = Array.isArray((pepRes as any)?.signatures) ? (pepRes as any).signatures : [];
      const partySigs = rawSigs.filter((s: any) => {
        const uid = String(s?.userId || '').trim();
        return Boolean(uid && (buyerIds.has(uid) || sellerIds.has(uid)));
      });
      setPepPartyIds({ buyers: Array.from(buyerIds), sellers: Array.from(sellerIds) });
      setLotPepSignatures(partySigs);
    }
  };

  useEffect(() => {
    loadData();
    const unsub = DatabaseGateway.subscribe(() => {
      loadData();
    });
    return unsub;
  }, [currentLotCode, isEmployee, currentEmployeeId, user?.id]);

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 text-slate-900 pb-20">
      <AdminSidebar />

      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <AdminHeader
          title={
            lot?.lotCode || currentLotCode
              ? language === 'en'
                ? `Matchmaker & Staged Buyer Selection — Lot #${lot?.lotCode || currentLotCode}`
                : `Матчмейкер и тактовый отбор покупателей — Лот #${lot?.lotCode || currentLotCode}`
              : language === 'en'
              ? 'Matchmaker & Queue — Staged Buyer Selection'
              : 'Матчмейкер и очередь — Тактовый отбор покупателей'
          }
          subtitle={
            language === 'en'
              ? 'Closed drop, hybrid buyer queue, and deposit priority management'
              : 'Закрытый дроп, гибридная очередь покупателей и управление приоритетом депонирования'
          }
        />

        {successToast && (
          <div className="mx-6 mt-4 p-4 rounded-2xl bg-emerald-600 text-white font-bold text-xs shadow-xl flex items-center justify-between animate-fade-in">
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-5 h-5 text-white shrink-0" />
              <span>{successToast}</span>
            </div>
            <button onClick={() => setSuccessToast(null)} aria-label="Закрыть уведомление" className="min-w-[44px] min-h-[44px] flex items-center justify-center text-white/80 hover:text-white cursor-pointer">
              ✕
            </button>
          </div>
        )}

        {warningToast && (
          <div className="mx-6 mt-4 p-4 rounded-2xl bg-amber-500 text-white font-bold text-xs shadow-xl flex items-center justify-between animate-fade-in">
            <span>{warningToast}</span>
            <button
              onClick={() => setWarningToast(null)}
              aria-label="Закрыть предупреждение"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-white/80 hover:text-white cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        <div className="p-4 sm:p-6 space-y-6 max-w-[1500px] w-full">
          {!lot ? (
            <div className="bg-white border border-slate-200 rounded-3xl p-12 text-center space-y-3 my-6 shadow-xs">
              <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-200 flex items-center justify-center mx-auto shadow-xs">
                <ShieldCheck className="w-8 h-8" />
              </div>
              <p className="text-base font-bold text-slate-900">
                Нет активных сделок на аудите — ожидаются входящие заявки от дольщиков
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Новые лоты появятся здесь автоматически после прохождения юридического комплаенса и первичного юридического аудита.
              </p>
            </div>
          ) : (
            <>
              {/* 1. Target Lot Summary Box + Lot Selector */}
              <div className="bg-white border border-slate-200 rounded-3xl p-5 space-y-4 shadow-xs">
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-3 border-b border-slate-100">
                  <div className="flex items-center space-x-3">
                    <div className="w-14 h-14 rounded-2xl bg-slate-100 overflow-hidden shrink-0 border border-slate-200">
                      <LotThumbnail
                        src={lot.imageUrl}
                        images={lot.images}
                        photos={(lot as any).photos}
                        approvedImages={(lot as any).curatorApprovedImages}
                        alt={lot.complexName || 'ЖК'}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div>
                      <div className="flex items-center space-x-2">
                        <h2 className="text-base font-black text-slate-950">{lot.complexName}</h2>
                        {(() => {
                          const st = String(lot.status || '');
                          const badgeClass =
                            st === 'available' || st === 'active'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : st === 'closed' || st === 'sold'
                              ? 'bg-slate-100 text-slate-700 border-slate-300'
                              : st === 'in_deal' || st === 'deal_closing' || st === 'reserved'
                              ? 'bg-amber-50 text-amber-700 border-amber-200'
                              : 'bg-indigo-50 text-indigo-700 border-indigo-200';
                          const label =
                            st === 'available' || st === 'active'
                              ? 'Доступен (Открыто окно приема)'
                              : st === 'closed' || st === 'sold'
                              ? 'Закрыт / Продан'
                              : st === 'in_deal' || st === 'deal_closing' || st === 'reserved'
                              ? 'В сделке'
                              : st === 'rejected' || st === 'withdrawn'
                              ? 'Отклонён / Снят'
                              : 'На аудите / упаковке';
                          return (
                            <span className={`px-2 py-0.5 rounded text-xs font-bold border ${badgeClass}`}>
                              {label}
                            </span>
                          );
                        })()}
                      </div>
                      <span className="text-xs text-slate-500">
                        {lot.developer} • {lot.areaM2} м² • #{lot.lotCode} • Куратор:{' '}
                        <strong>{lot.assignedEmployeeName || curatorName}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Quick Lot Selector & S3 Buyer Docs Vault */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsBuyerVaultOpen(true)}
                      className="min-h-[44px] px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
                    >
                      <HardDrive className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Документы покупателей</span>
                    </button>

                    <select
                      value={lot.lotCode}
                      onChange={(e) => navigate(`/admin/matchmaker/${e.target.value}`)}
                      className="w-full sm:w-auto max-w-full min-h-[44px] truncate px-3 py-1.5 rounded-xl border border-slate-200 text-base md:text-xs bg-slate-50 font-bold text-slate-800 focus:outline-none focus:border-emerald-500 cursor-pointer"
                    >
                      {allLots.map((l) => {
                        const st = String(l.status || '').toLowerCase();
                        const stLabel =
                          st === 'available' || st === 'active' || l.isPublished === true
                            ? 'Доступен'
                            : st === 'in_deal' || st === 'reserved' || st === 'deal_closing'
                            ? 'В сделке'
                            : st === 'closed' || st === 'sold'
                            ? 'Закрыт'
                            : 'Аудит';
                        return (
                          <option key={l.id} value={l.lotCode}>
                            #{l.lotCode} — {l.complexName || 'Объект без названия'} ({stLabel})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {/* 4 Financial Metric Boxes */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-slate-500 text-xs block font-sans">Кэш продавцу:</span>
                    <span className="text-base font-black text-slate-900 mt-0.5 block">
                      {formatRubles(lot.cashPaidBySeller)}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-slate-500 text-xs block font-sans">
                      Остаток по ДДУ:
                    </span>
                    <span className="text-base font-black text-slate-700 mt-0.5 block">
                      {formatRubles(lot.remainingInstallmentDebt)}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-slate-500 text-xs block font-sans">
                      Суммарно по ДДУ:
                    </span>
                    <span className="text-base font-black text-slate-900 mt-0.5 block">
                      {formatRubles(lot.dduContractPrice)}
                    </span>
                  </div>

                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800">
                    <span className="text-xs block font-sans font-bold">
                      Выгода от застройщика:
                    </span>
                    <span className="text-base font-black mt-0.5 block">
                      +{formatRubles(Math.max(0, lot.todayDeveloperPrice - lot.dduContractPrice))}
                    </span>
                  </div>
                </div>
              </div>

              {/* Staged Drop & Hybrid Queue Manager (Phase 6 - Single Source of Truth) */}
              <StagedDropQueueManager
                lot={lot}
                onLotUpdated={loadData}
                onShowToast={(msg) => {
                  setSuccessToast(msg);
                  setTimeout(() => setSuccessToast(null), 5000);
                }}
                onShowWarning={(msg) => {
                  setWarningToast(msg);
                  setTimeout(() => setWarningToast(null), 5000);
                }}
              />

              {/* Live PEP 63-FZ Signatures Panel */}
              <div className="bg-white border border-slate-200 rounded-3xl p-5 space-y-3 shadow-xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center space-x-2">
                    <FileSignature className="w-4 h-4 text-emerald-600" />
                    <span>Статус электронных подписей ПЭП (63-ФЗ) по лоту #{lot.lotCode}</span>
                  </h3>
                  <span className="text-xs font-mono text-slate-500">{lotPepSignatures.length} подписей</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  {[
                    { types: ['nda_viewing_act', 'buyer_nda'], party: 'buyer' as const, label: 'NDA покупателя (ПЭП)' },
                    { types: ['buyer_reservation_terms', 'buyer_offer', 'application_offer'], party: 'buyer' as const, label: 'Оферта бронирования 2.5%' },
                    { types: ['seller_exclusive_consent', 'seller_consent'], party: 'seller' as const, label: 'Согласие продавца (ПЭП)' },
                  ].map((docItem) => {
                    const allowedSet = new Set(docItem.party === 'buyer' ? pepPartyIds.buyers : pepPartyIds.sellers);
                    const sig = lotPepSignatures.find(
                      (s) =>
                        docItem.types.includes(String(s.documentType || '')) &&
                        s.status === 'signed' &&
                        allowedSet.has(String(s.userId || '').trim())
                    );
                    return (
                      <div
                        key={docItem.types[0]}
                        className={`p-3.5 rounded-2xl border flex items-center justify-between gap-2 ${
                          sig ? 'bg-emerald-50 border-emerald-200 text-emerald-950' : 'bg-slate-50 border-slate-200 text-slate-600'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-bold truncate">{docItem.label}</div>
                          <div className="text-xs font-mono truncate">
                            {sig
                              ? `✓ ${new Date(sig.signedAt).toLocaleDateString('ru-RU')} • ${(sig.documentTextHashSha256 || '').slice(0, 10)}...`
                              : 'Не подписано'}
                          </div>
                        </div>
                        {sig && (
                          <button
                            type="button"
                            onClick={() => void downloadPepCertificatePdf(sig)}
                            className="min-w-[44px] min-h-[44px] flex items-center justify-center p-1.5 rounded-lg bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 cursor-pointer shrink-0"
                            title="Скачать сертификат ПЭП (PDF)"
                            aria-label="Скачать сертификат ПЭП (PDF)"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Linked Deal and Closing Quick Navigation */}
              {linkedDealId && (
                <div className="flex justify-end pt-2">
                  <Link
                    to={`/admin/closing/${linkedDealId}`}
                    className="min-h-[44px] py-3 px-5 rounded-2xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-800 font-bold text-xs inline-flex items-center space-x-2 transition-colors shadow-2xs"
                  >
                    <span>Перейти в зал банковского эскроу ({linkedDealId})</span>
                    <ArrowRight className="w-4 h-4 text-emerald-600" />
                  </Link>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Buyer Applications S3 Vault */}
      {lot && (
        <DocumentVaultModal
          isOpen={isBuyerVaultOpen}
          onClose={() => setIsBuyerVaultOpen(false)}
          entityType="buyer_application"
          entityId={lot.lotCode}
          entityTitle={`Банковские справки покупателей по лоту #${lot.lotCode}`}
          uploadedByUid={user?.id || 'matchmaker-curator'}
          clientCode={user?.clientCode || 'DEX-STAFF'}
          mode="general"
          canUpload={false}
          canReview={true}
          reviewerName={curatorName}
        />
      )}
    </div>
  );
};
