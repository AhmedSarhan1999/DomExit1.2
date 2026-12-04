import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  Building2,
  Plus,
  Upload,
  Trash2,
  ExternalLink,
  CheckCircle2,
  Clock,
  ShieldCheck,
  MessageSquare,
  Phone,
  Send,
  FolderLock,
  Download,
  Eye,
  FileSignature,
} from 'lucide-react';
import {
  Lot,
  DealTrack,
  SellerExitRequest,
  DocumentMetadata,
  Employee,
} from '../../types';
import { formatRubles } from '../../utils/formatters';
import { StorageService } from '../../dal/StorageService';
import { openSignedDocument } from '../../utils/openSignedDocument';
import { apiClient } from '../../services/apiClient';
import { useLanguage } from '../../i18n/LanguageContext';
import { PepSignatureModal } from '../legal/PepSignatureModal';
import { downloadPepCertificate } from '../../utils/pepCertificate';
import { CLOSING_STEPS_6, normalizeClosingStepNum } from '../../utils/closingWorkflow';
import { DealActionItemsCard } from './DealActionItemsCard';
import { UserAvatar } from '../shared/UserAvatar';
import { usePublicChannelsStore } from '../../stores/usePublicChannelsStore';

const STAGE_LABEL_RU: Record<DealTrack['stage'], string> = {
  initial_audit: '1. Первичный комплаенс',
  document_check: '2. Правовой аудит документов',
  packaging: '3. Упаковка и публикация',
  buyer_matching: '4. Подбор покупателя',
  closing_escrow: '5. Аккредитив и Эскроу',
  completed: '✓ Зарегистрировано в Росреестре',
};

const STAGE_NUM_MAP: Record<DealTrack['stage'], number> = {
  initial_audit: 1,
  document_check: 2,
  packaging: 3,
  buyer_matching: 4,
  closing_escrow: 5,
  completed: 5,
};

export interface SellerLotsTabProps {
  sellerLots: Lot[];
  selectedSellerLotCode: string;
  onSelectSellerLotCode: (lotCode: string) => void;
  activeSellerLot: Lot | null;
  activeSellerDeal: DealTrack | null;
  allDeals?: DealTrack[];
  activeSellerRequest: SellerExitRequest | null;
  sellerVaultDocs: DocumentMetadata[];
  curator: Employee | null;
  isUploadingRequestedDoc: boolean;
  onUploadCuratorRequestedDoc: () => void;
  onCancelSellerRequest: (lotCode: string) => void;
  onOpenSellerVault: () => void;
  onOpenCuratorChat: (lotCode: string) => void;
}

export const SellerLotsTab: React.FC<SellerLotsTabProps> = ({
  sellerLots,
  selectedSellerLotCode,
  onSelectSellerLotCode,
  activeSellerLot,
  activeSellerDeal,
  allDeals = [],
  activeSellerRequest,
  sellerVaultDocs,
  curator,
  isUploadingRequestedDoc,
  onUploadCuratorRequestedDoc,
  onCancelSellerRequest,
  onOpenSellerVault,
  onOpenCuratorChat,
}) => {
  const { language } = useLanguage();
  const { channels } = usePublicChannelsStore();
  const [sellerPepSig, setSellerPepSig] = useState<any | null>(null);
  const [signedSellerPepByLot, setSignedSellerPepByLot] = useState<Record<string, any>>({});
  const [isSellerPepOpen, setIsSellerPepOpen] = useState<boolean>(false);
  const [isLotPickerOpen, setIsLotPickerOpen] = useState<boolean>(false);
  const [pepTargetLotCode, setPepTargetLotCode] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const sellerPepTypes = new Set([
      'seller_exclusive_consent',
      'seller_consent',
      'seller_agreement',
      'ddu_seller_consent',
    ]);
    apiClient.pep
      .getMySignatures()
      .then((res) => {
        if (!active) return;
        const list = (res as any)?.signatures || [];
        const map: Record<string, any> = {};
        for (const s of list) {
          if (s && sellerPepTypes.has(String(s.documentType || '').trim()) && s.status === 'signed') {
            const lc = String(s.lotCode || '').trim().toUpperCase();
            if (lc && !map[lc]) map[lc] = s;
          }
        }
        setSignedSellerPepByLot(map);
        const currentKey = String(activeSellerLot?.lotCode || '').trim().toUpperCase();
        setSellerPepSig(currentKey ? map[currentKey] || null : null);
      })
      .catch(() => {
        if (active) setSellerPepSig(null);
      });
    return () => {
      active = false;
    };
  }, [activeSellerLot?.lotCode]);

  const activeStageNum = activeSellerDeal ? STAGE_NUM_MAP[activeSellerDeal.stage] || 1 : 2;

  const isClosedLot = (l: Lot) =>
    l.status === 'closed' ||
    Boolean(l.closedAt) ||
    (activeSellerDeal?.lotCode === l.lotCode && activeSellerDeal?.stage === 'completed');

  const activeLots = sellerLots.filter((l) => !isClosedLot(l));
  const closedLots = sellerLots.filter((l) => isClosedLot(l));

  if (sellerLots.length === 0) {
    return (
      <div className="space-y-6">
        <div className="bg-white rounded-3xl p-10 border border-slate-200 shadow-sm text-center max-w-xl mx-auto space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center mx-auto">
            <Building2 className="w-8 h-8" />
          </div>
          <div className="space-y-1">
            <h3 className="text-lg font-bold text-slate-900">
              У вас пока нет выставленных объектов ДДУ
            </h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              Если у вас есть строящаяся квартира по договору ДДУ и вы хотите безопасно уступить права через банковский аккредитив без штрафов застройщика — подайте заявку на экспресс-выход.
            </p>
          </div>
          <Link
            to="/sellers"
            className="inline-flex items-center space-x-2 px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-md transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4 text-emerald-400" />
            <span>Подать заявку на выход из ДДУ</span>
          </Link>
        </div>
      </div>
    );
  }

  // Seller has only closed lots: show success banner and closed archive
  if (activeLots.length === 0 && closedLots.length > 0) {
    return (
      <div className="space-y-6">
        <div className="bg-gradient-to-r from-emerald-900 to-slate-900 text-white rounded-3xl p-6 sm:p-8 border border-emerald-500/30 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center space-x-2 px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-bold border border-emerald-500/30">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Все сделки успешно закрыты</span>
            </div>
            <h3 className="text-lg sm:text-xl font-black">
              Поздравляем с успешным выходом из ДДУ!
            </h3>
            <p className="text-xs text-slate-300 max-w-xl leading-relaxed">
              Все ваши объекты переданы покупателям, аккредитивы раскрыты, а выплаты перечислены вам в полном объеме (100% кэш, 0% комиссии платформы).
            </p>
          </div>
          <Link
            to="/sellers"
            className="px-5 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center space-x-2 shrink-0 shadow-lg cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Подать еще один объект</span>
          </Link>
        </div>

        {/* Closed Sales Archive Card */}
        <div className="bg-white rounded-3xl p-6 border border-emerald-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>
                🏆 Архив завершённых продаж ({closedLots.length})
              </span>
            </h4>
          </div>
          <div className="space-y-3">
            {closedLots.map((closedLot) => {
              const closedDeal =
                allDeals.find(
                  (d) => String(d.lotCode || '').toUpperCase() === String(closedLot.lotCode || '').toUpperCase()
                ) || (activeSellerDeal?.lotCode === closedLot.lotCode ? activeSellerDeal : null);
              return (
              <div
                key={closedLot.id}
                className="p-5 rounded-2xl bg-emerald-50/60 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-emerald-800 bg-emerald-100/80 px-2.5 py-0.5 rounded">
                      #{closedLot.lotCode}
                    </span>
                    <span className="font-black text-slate-900 text-sm">
                      {closedLot.complexName}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-bold">
                      {language === 'ru' ? '✓ Сделка закрыта' : '✓ Deal Closed'}
                    </span>
                  </div>
                  <p className="text-slate-700 text-xs">
                    {language === 'ru' ? 'Выплата продавцу:' : 'Seller payout:'}{' '}
                    <strong className="text-emerald-900">
                      {formatRubles(closedLot.cashPaidBySeller || closedDeal?.sellerReturnRub || 0)}
                    </strong>{' '}
                    <span className="text-slate-500">
                      {language === 'ru' ? '(100% кэш, 0% комиссии)' : '(100% cash, 0% fee)'}
                    </span>
                    {closedLot.closedAt
                      ? ` • ${language === 'ru' ? 'Закрыта:' : 'Closed:'} ${new Date(closedLot.closedAt).toLocaleDateString(
                          language === 'ru' ? 'ru-RU' : 'en-US'
                        )}`
                      : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSellerLotCode(closedLot.lotCode);
                      onOpenSellerVault();
                    }}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs inline-flex items-center space-x-1.5 cursor-pointer shadow-xs transition-colors"
                  >
                    <FolderLock className="w-3.5 h-3.5 text-emerald-400" />
                    <span>{language === 'ru' ? 'Документы сделки →' : 'Deal Documents →'}</span>
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Switcher if Seller submitted multiple lots + New Exit CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {sellerLots.map((sl) => (
            <button
              key={sl.lotCode}
              type="button"
              onClick={() => onSelectSellerLotCode(sl.lotCode)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                activeSellerLot?.lotCode === sl.lotCode
                  ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              #{sl.lotCode} • {sl.complexName}
            </button>
          ))}
        </div>

        <Link
          to="/sellers"
          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center space-x-1.5 shadow-xs"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Подать еще один объект ДДУ</span>
        </Link>
      </div>

      {/* URGENT ALERT: Curator or Owner Requested Additional Documents */}
      {activeSellerLot?.additionalDocsRequested?.status === 'pending' && (
        <div className="p-5 sm:p-6 rounded-3xl bg-amber-50 border-2 border-amber-400 shadow-lg space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="px-2.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-xs font-black uppercase">
                Требуется действие продавца • Проверка документов
              </span>
              <h3 className="text-base sm:text-lg font-black text-slate-950">
                Куратор запросил дополнительные документы по лоту #{activeSellerLot.lotCode}
              </h3>
              <p className="text-xs text-slate-700">
                <strong>Список:</strong>{' '}
                {activeSellerLot.additionalDocsRequested.requestedList.join(', ')}
              </p>
              {activeSellerLot.additionalDocsRequested.notes && (
                <p className="text-xs text-amber-900 bg-white/80 p-2.5 rounded-xl border border-amber-200">
                  Комментарий юриста: {activeSellerLot.additionalDocsRequested.notes}
                </p>
              )}
            </div>

            <button
              type="button"
              disabled={isUploadingRequestedDoc}
              onClick={onUploadCuratorRequestedDoc}
              className="px-5 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center space-x-2 shrink-0 cursor-pointer"
            >
              <Upload className="w-4 h-4 text-emerald-400" />
              <span>
                {isUploadingRequestedDoc
                  ? 'Загрузка...'
                  : 'Загрузить запрошенный файл'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Rejection Notice if Rejected */}
      {activeSellerLot?.approvalStatus === 'rejected' && (
        <div className="p-5 rounded-3xl bg-rose-50 border border-rose-300 text-xs text-rose-900 space-y-1">
          <span className="font-black text-sm block">
            Заявка по лоту #{activeSellerLot.lotCode} отклонена комплаенсом
          </span>
          <p>
            Причина: {activeSellerLot.rejectionReason || activeSellerRequest?.rejectionReason || 'Несоответствие критериям отбора'}
          </p>
        </div>
      )}

      {/* Main Seller Exit Dossier Card */}
      {activeSellerLot && (
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-slate-200 shadow-xl space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-6 border-b border-slate-100">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold font-mono text-slate-700 bg-slate-100 px-2.5 py-0.5 rounded">
                  ЛОТ #{activeSellerLot.lotCode}
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                    activeSellerLot.approvalStatus === 'pending_curator_assignment' ||
                    activeSellerLot.approvalStatus === 'pending_owner_approval' ||
                    !(activeSellerLot.assignedEmployeeId || (activeSellerLot as any).assignedCuratorId)
                      ? 'bg-amber-100 text-amber-900'
                      : activeSellerLot.approvalStatus === 'rejected'
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {!(activeSellerLot.assignedEmployeeId || (activeSellerLot as any).assignedCuratorId)
                    ? 'Этап 0: Ожидает назначения персонального куратора'
                    : activeSellerLot.approvalStatus === 'pending_owner_approval'
                    ? 'Ожидает одобрения Владельцем платформы'
                    : activeSellerLot.approvalStatus === 'rejected'
                    ? 'Отклонен'
                    : 'Одобрен и закреплен за куратором'}
                </span>
                {(activeSellerLot.approvalStatus === 'pending_owner_approval' || activeSellerLot.status === 'draft') && (
                  <button
                    type="button"
                    onClick={() => onCancelSellerRequest(activeSellerLot.lotCode)}
                    className="min-h-[44px] px-3.5 py-2 rounded-full border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-colors cursor-pointer inline-flex items-center space-x-1.5"
                    title={language === 'ru' ? 'Отозвать заявку и удалить черновик' : 'Withdraw request & delete draft'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{language === 'ru' ? 'Отозвать заявку / Удалить' : 'Withdraw Request'}</span>
                  </button>
                )}
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-950 tracking-tight mt-1.5">
                {activeSellerLot.complexName} — {activeSellerLot.areaM2} м² ({activeSellerLot.district})
              </h2>
              <span className="text-xs text-slate-500">
                Застройщик: {activeSellerLot.developer} • Эскроу: ПАО {activeSellerLot.escrowBank}
              </span>
            </div>

            <div className="flex items-center space-x-4">
              <div className="text-right">
                <span className="text-xs text-slate-500 block font-medium">
                  Сумма к возврату на руки:
                </span>
                <span className="text-2xl font-black text-emerald-700 font-mono">
                  {formatRubles(activeSellerLot.cashPaidBySeller)}
                </span>
              </div>
              <div className="h-10 w-px bg-slate-200" />
              <div className="text-right">
                <span className="text-xs text-slate-500 block font-medium">Комиссия продавца:</span>
                <span className="text-xl font-black text-slate-900">0 ₽</span>
              </div>
            </div>
          </div>

          {/* Live 5-Step Timeline */}
          <div className="space-y-3">
            <div className="flex flex-wrap justify-between items-center gap-2 text-xs font-bold text-slate-700">
              <span>Текущая стадия сделки ({activeSellerDeal?.dealId || 'В обработке'}):</span>
              <div className="flex items-center space-x-3">
                <span className="text-emerald-700">
                  {activeSellerDeal
                    ? STAGE_LABEL_RU[activeSellerDeal.stage]
                    : `Этап ${activeStageNum} из 5`}
                </span>
                {activeSellerDeal && (
                  <Link
                    to={`/client/tracker/${activeSellerDeal.dealId}`}
                    className="inline-flex items-center space-x-1 text-indigo-700 hover:underline"
                  >
                    <span>Детальный трекер офферов</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              {[
                { num: 1, title: '1. Оценка ДДУ', sub: '100% возврат' },
                { num: 2, title: '2. Проверка', sub: '5 разделов 214-ФЗ' },
                { num: 3, title: '3. Упаковка', sub: 'Публикация' },
                { num: 4, title: '4. Подбор', sub: 'Матчмейкинг' },
                { num: 5, title: '5. Выплата', sub: 'Аккредитив банка' },
              ].map((st) => {
                const isDone = activeSellerDeal?.stage === 'completed' || st.num < activeStageNum;
                const isCurrent = activeSellerDeal?.stage !== 'completed' && st.num === activeStageNum;
                return (
                  <div
                    key={st.num}
                    className={`p-3 rounded-2xl text-xs border ${
                      isCurrent
                        ? 'bg-emerald-500 text-slate-950 font-bold border-emerald-600 shadow-md'
                        : isDone
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-slate-100 border-slate-200 text-slate-400'
                    }`}
                  >
                    <div className="flex items-center space-x-1.5 font-bold mb-1">
                      {isDone && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                      {isCurrent && <Clock className="w-4 h-4 text-slate-950" />}
                      <span>{st.title}</span>
                    </div>
                    <span className="text-xs opacity-85">{st.sub}</span>
                  </div>
                );
              })}
            </div>
            {activeSellerDeal?.escrowWorkflow && (
              <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center space-x-2 font-bold text-emerald-950">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    {activeSellerDeal.escrowWorkflow.step === 'curator_review' &&
                      'Подготовка пакета документов куратором перед передачей в банк'}
                    {activeSellerDeal.escrowWorkflow.step === 'bank_escrow_deposit' &&
                      'Шаг 1: Документы переданы в банк • Ожидается подтверждение депонирования средств покупателя на СБР'}
                    {activeSellerDeal.escrowWorkflow.step === 'signing_photos' &&
                      'Шаг 2: Банк подтвердил депонирование средств покупателя на эскроу/СБР • Назначена сессия подписания'}
                    {activeSellerDeal.escrowWorkflow.step === 'bank_funds_release' &&
                      'Шаг 3: Штамп Росреестра загружен куратором • Передано в банк на раскрытие аккредитива и выплату вашего кэша'}
                    {activeSellerDeal.escrowWorkflow.step === 'deal_finalized' &&
                      `Шаг 4: Аккредитив СБР раскрыт! Транш ${formatRubles(
                        activeSellerDeal.sellerReturnRub
                      )} (100% кэш, 0% комиссии) перечислен вам. Сделка закрыта.`}
                  </span>
                </div>
                <span className="font-mono text-xs font-bold text-emerald-700 shrink-0">
                  {activeSellerDeal.escrowWorkflow.bankName} •{' '}
                  {activeSellerDeal.escrowWorkflow.escrowAccountNumber}
                </span>
              </div>
            )}
          </div>

          {/* Assigned Curator Contact Card */}
          <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs">
            <div className="flex items-center space-x-3.5">
              <UserAvatar
                src={curator?.photoUrl || activeSellerLot.curator?.photoUrl}
                name={curator?.name || activeSellerLot.curator?.name || 'КД'}
                className="w-12 h-12 rounded-full object-cover border-2 border-emerald-500 shadow-xs shrink-0"
                initialsClassName="w-12 h-12 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 text-sm"
              />
              <div>
                <span className="text-slate-500 block text-xs">
                  Ответственный сотрудник DomExit:
                </span>
                <span className="font-bold text-slate-900 text-sm">
                  {(activeSellerLot.assignedEmployeeId || (activeSellerLot as any).assignedCuratorId)
                    ? curator?.name ||
                      activeSellerLot.assignedEmployeeName ||
                      activeSellerLot.curator?.name ||
                      'Персональный куратор DomExit'
                    : 'Этап 0: Ожидает назначения персонального куратора'}
                </span>
                <span className="text-emerald-700 font-semibold block text-xs">
                  {curator?.role || activeSellerLot.curator?.role || 'Персональный куратор'}
                </span>
              </div>
            </div>

            {(() => {
              const livePhone = String(curator?.phone || activeSellerLot.curator?.phone || '').trim();
              const validPhone = livePhone && !livePhone.includes('409-00-00') ? livePhone : '';
              const liveTg = String(curator?.telegram || activeSellerLot.curator?.telegram || '').trim();
              const cleanTg = liveTg && !liveTg.includes('domexit_official') ? liveTg.replace(/^@+/, '') : '';
              const tgHref = cleanTg
                ? (cleanTg.startsWith('http') ? cleanTg : `https://t.me/${cleanTg}`)
                : channels.telegramBotUrl || channels.telegramChannelUrl || '';
              const liveMax = String(curator?.maxProfile || activeSellerLot.curator?.maxProfile || '').trim();
              const validMax = liveMax && liveMax !== livePhone && (liveMax.startsWith('http') || liveMax.startsWith('max://') || !liveMax.startsWith('+')) ? liveMax : '';

              return (
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => onOpenCuratorChat(activeSellerLot.lotCode)}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl flex items-center justify-center space-x-1.5 transition-colors text-xs cursor-pointer shadow-xs"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Чат с куратором</span>
                  </button>
                  {validPhone && (
                    <a
                      href={`tel:${validPhone.replace(/[^\d+]/g, '')}`}
                      className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold rounded-xl flex items-center justify-center space-x-1.5 transition-colors text-xs"
                      title={validPhone}
                    >
                      <Phone className="w-3.5 h-3.5 text-slate-600" />
                      <span>{language === 'ru' ? 'Позвонить' : 'Call'}</span>
                    </a>
                  )}

                  <a
                    href={tgHref}
                    target="_blank"
                    rel="noreferrer"
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl flex items-center justify-center space-x-1.5 transition-colors shadow-xs text-xs"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Telegram</span>
                  </a>

                  {validMax && (
                    <a
                      href={
                        validMax.startsWith('http') || validMax.startsWith('max://')
                          ? validMax
                          : `https://max.ru/${validMax.replace(/^@+/, '')}`
                      }
                      target="_blank"
                      rel="noreferrer"
                      className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl flex items-center justify-center space-x-1.5 transition-colors text-xs"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-emerald-400" />
                      <span>MAX</span>
                    </a>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Seller PEP 63-FZ Exclusive Consent Strip */}
          {(() => {
            const unsignedActiveLots = activeLots.filter(
              (l) => !signedSellerPepByLot[String(l.lotCode || '').trim().toUpperCase()]
            );
            const signedCount = activeLots.length - unsignedActiveLots.length;
            const handleOpenSellerConsent = () => {
              if (activeLots.length > 1) {
                setIsLotPickerOpen(true);
              } else {
                setPepTargetLotCode(activeSellerLot.lotCode);
                setIsSellerPepOpen(true);
              }
            };
            return (
              <div className="p-4 rounded-2xl bg-indigo-50/70 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start space-x-2.5 text-xs">
                  <FileSignature className="w-4 h-4 text-indigo-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-black text-indigo-950 flex flex-wrap items-center gap-2">
                      <span>Согласие продавца на сопровождение (ПЭП 63-ФЗ)</span>
                      {activeLots.length > 1 && (
                        <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-xs font-bold">
                          Подписано {signedCount} из {activeLots.length}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-indigo-800">
                      {sellerPepSig
                        ? `✓ Подписано для #${activeSellerLot.lotCode} (${new Date(sellerPepSig.signedAt).toLocaleString('ru-RU')}) • SHA-256: ${(sellerPepSig.documentTextHashSha256 || '').slice(0, 12)}...`
                        : 'Подпишите электронное согласие ПЭП (63-ФЗ) для ускорения передачи лота на сделку и СБР.'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {sellerPepSig ? (
                    <>
                      <span className="px-3 py-1.5 rounded-xl bg-emerald-100 text-emerald-900 border border-emerald-300 font-black text-xs">
                        ✓ Подписано (63-ФЗ)
                      </span>
                      <button
                        type="button"
                        onClick={() => downloadPepCertificate(sellerPepSig)}
                        className="min-h-[44px] px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-100 text-indigo-900 border border-indigo-300 font-bold text-xs flex items-center space-x-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Сертификат</span>
                      </button>
                      {activeLots.length > 1 && unsignedActiveLots.length > 0 && (
                        <button
                          type="button"
                          onClick={handleOpenSellerConsent}
                          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs flex items-center space-x-1.5 cursor-pointer shadow-xs"
                        >
                          <FileSignature className="w-3.5 h-3.5" />
                          <span>Подписать для другого лота ({unsignedActiveLots.length})</span>
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={handleOpenSellerConsent}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs flex items-center space-x-1.5 cursor-pointer shadow-xs"
                    >
                      <FileSignature className="w-3.5 h-3.5" />
                      <span>Согласие продавца</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          {isLotPickerOpen && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
              role="dialog"
              aria-modal="true"
              aria-labelledby="seller-consent-lot-picker-title"
            >
              <div className="w-full max-w-md bg-white rounded-3xl p-6 border border-slate-200 shadow-2xl space-y-4">
                <div className="space-y-1">
                  <h3 id="seller-consent-lot-picker-title" className="text-base font-black text-slate-900">
                    Выберите объект для подписания согласия продавца
                  </h3>
                  <p className="text-xs text-slate-500">
                    У вас несколько активных лотов. Выберите конкретный лот для подписания ПЭП (63-ФЗ) или скачивания сертификата.
                  </p>
                </div>
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {activeLots.map((l) => {
                    const lcUpper = String(l.lotCode || '').trim().toUpperCase();
                    const sigForLot = signedSellerPepByLot[lcUpper];
                    return (
                      <div
                        key={l.lotCode}
                        className="p-3 rounded-2xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-indigo-700">#{l.lotCode}</div>
                          <div className="font-bold text-slate-900 truncate">{l.complexName}</div>
                          <div className="text-slate-500">{formatRubles(l.cashPaidBySeller || 0)}</div>
                        </div>
                        {sigForLot ? (
                          <button
                            type="button"
                            onClick={() => downloadPepCertificate(sigForLot)}
                            className="min-h-[44px] px-3 py-1.5 rounded-xl bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold text-xs shrink-0 cursor-pointer"
                          >
                            ✓ PDF
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              onSelectSellerLotCode(l.lotCode);
                              setPepTargetLotCode(l.lotCode);
                              setIsLotPickerOpen(false);
                              setIsSellerPepOpen(true);
                            }}
                            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shrink-0 cursor-pointer"
                          >
                            Подписать
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => setIsLotPickerOpen(false)}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer"
                  >
                    Закрыть
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeSellerLot && (
            <PepSignatureModal
              isOpen={isSellerPepOpen}
              onClose={() => setIsSellerPepOpen(false)}
              documentType="seller_exclusive_consent"
              lotCode={pepTargetLotCode || activeSellerLot.lotCode}
              onSigned={(sig) => {
                const signedCode = String(sig?.lotCode || pepTargetLotCode || activeSellerLot.lotCode).trim().toUpperCase();
                setSignedSellerPepByLot((prev) => ({ ...prev, [signedCode]: sig }));
                if (signedCode === String(activeSellerLot.lotCode || '').trim().toUpperCase()) {
                  setSellerPepSig(sig);
                }
              }}
            />
          )}

          <DealActionItemsCard
            deal={activeSellerDeal}
            assignee="seller"
            userId={activeSellerLot.sellerUserId}
            clientCode={activeSellerLot.sellerClientCode}
            onOpenPep={(_docType, _code) => setIsSellerPepOpen(true)}
          />

          {activeSellerDeal?.escrowWorkflow?.step && (
            <div className="p-4 rounded-2xl bg-emerald-50/50 border border-emerald-200 space-y-2">
              <div className="text-xs font-black uppercase tracking-wider text-emerald-900">
                Прогресс закрытия сделки (Переуступка ДДУ 214-ФЗ):
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5 text-xs">
                {CLOSING_STEPS_6.map((st) => {
                  const currentNum = normalizeClosingStepNum(activeSellerDeal.escrowWorkflow!.step);
                  const passed = st.num <= currentNum;
                  return (
                    <div
                      key={st.id}
                      className={`px-2 py-1.5 rounded-lg font-bold text-center border ${
                        passed
                          ? 'bg-emerald-600 text-white border-emerald-700'
                          : 'bg-white text-slate-400 border-slate-200'
                      }`}
                    >
                      {st.shortTitle}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live Document Vault */}
          <div className="space-y-3 pt-4 border-t border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 className="font-bold text-sm text-slate-900 flex items-center space-x-2">
                <FolderLock className="w-4 h-4 text-emerald-600" />
                <span>
                  Документы по объекту ({sellerVaultDocs.length} загружено):
                </span>
              </h4>
              <button
                type="button"
                onClick={onOpenSellerVault}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Открыть хранилище документов</span>
              </button>
            </div>

            {sellerVaultDocs.length === 0 ? (
              <div className="p-6 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-2 text-xs text-slate-500">
                <p>Документы по данному лоту еще не загружены в хранилище.</p>
                <button
                  type="button"
                  onClick={onOpenSellerVault}
                  className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold cursor-pointer"
                >
                  Загрузить обязательный пакет (ДДУ, Справка об оплате, СФР)
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {sellerVaultDocs.map((doc) => (
                  <div
                    key={doc.id}
                    className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between text-xs gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-bold text-slate-800 block truncate">
                        {doc.name}
                      </span>
                      <span className="text-xs text-slate-500 block truncate">
                        {doc.categoryLabelRu || doc.category} • {(doc.sizeBytes / 1024).toFixed(0)} КБ
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-bold ${
                          doc.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800'
                            : doc.status === 'rejected'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {doc.status === 'approved'
                          ? 'Одобрен'
                          : doc.status === 'rejected'
                          ? 'Отклонен'
                          : 'В сейфе'}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          openSignedDocument({
                            objectKey: doc.objectKey || (doc as any).storageKey,
                            fileName: doc.name,
                            lotCode: doc.entityId || activeSellerLot?.lotCode,
                            fallbackUrl: doc.cloudUrl,
                            mode: 'view',
                          })
                        }
                        aria-label={language === 'ru' ? 'Предпросмотр' : 'Preview'}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-indigo-700 hover:text-indigo-900 hover:bg-indigo-50 font-bold shrink-0 cursor-pointer"
                        title={language === 'ru' ? 'Предпросмотр' : 'Preview'}
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => StorageService.downloadDocument(doc)}
                        aria-label={language === 'ru' ? 'Скачать' : 'Download'}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-emerald-700 hover:text-emerald-900 hover:bg-emerald-50 font-bold shrink-0 cursor-pointer"
                        title={language === 'ru' ? 'Скачать' : 'Download'}
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Completed / Closed Seller Archive */}
      {closedLots.length > 0 && (
        <div className="bg-white rounded-3xl p-6 border border-emerald-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>
                🏆 Архив завершённых продаж ({closedLots.length})
              </span>
            </h4>
          </div>
          <div className="space-y-3">
            {closedLots.map((closedLot) => {
              const closedDeal =
                allDeals.find(
                  (d) => String(d.lotCode || '').toUpperCase() === String(closedLot.lotCode || '').toUpperCase()
                ) || (activeSellerDeal?.lotCode === closedLot.lotCode ? activeSellerDeal : null);
              return (
              <div
                key={closedLot.id}
                className="p-4 rounded-2xl bg-emerald-50/60 border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-emerald-800">#{closedLot.lotCode}</span>
                    <span className="font-black text-slate-900">{closedLot.complexName}</span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-bold">
                      {language === 'ru' ? '✓ Сделка закрыта' : '✓ Deal Closed'}
                    </span>
                  </div>
                  <p className="text-slate-600">
                    {language === 'ru' ? 'Выплата продавцу:' : 'Seller payout:'}{' '}
                    <strong>{formatRubles(closedLot.cashPaidBySeller || closedDeal?.sellerReturnRub || 0)}</strong>{' '}
                    <span className="text-slate-500">
                      {language === 'ru' ? '(100% кэш, 0% комиссии)' : '(100% cash, 0% fee)'}
                    </span>
                    {closedLot.closedAt
                      ? ` • ${language === 'ru' ? 'Закрыта:' : 'Closed:'} ${new Date(closedLot.closedAt).toLocaleDateString(
                          language === 'ru' ? 'ru-RU' : 'en-US'
                        )}`
                      : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSellerLotCode(closedLot.lotCode);
                      onOpenSellerVault();
                    }}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white hover:bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold text-xs cursor-pointer inline-flex items-center space-x-1.5"
                  >
                    <FolderLock className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{language === 'ru' ? 'Документы закрытия →' : 'Closing Documents →'}</span>
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
