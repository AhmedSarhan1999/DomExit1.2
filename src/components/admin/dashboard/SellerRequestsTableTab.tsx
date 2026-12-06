import React, { useState } from 'react';
import { useLanguage } from '../../../i18n/LanguageContext';
import { Link } from 'react-router-dom';
import {
  UserCheck,
  Eye,
  EyeOff,
  Ban,
  Trash2,
  Users,
  Check,
  Crown,
  Building2,
  Edit,
  Save,
  X,
  Lock,
  HardDrive,
  FileText,
} from 'lucide-react';
import {
  AccreditedDeveloper,
  DeveloperAccreditationRequest,
  DeveloperBankTerms,
  DocumentMetadata,
  Employee,
  Lot,
  PartnerEntry,
  RussianCityCode,
  SellerExitRequest,
} from '../../../types';
import { formatRubles, pluralizeRu } from '../../../utils/formatters';
import { formatCuratorOptionLabel } from '../../../utils/curatorContacts';
import { isValidLotRecord, safeLower } from '../../../utils/lotGuards';
import { getRegionByCode } from '../../../data/russianGeography';
import { LotsRepository } from '../../../dal/repositories/LotsRepository';
import { SellerRequestsRepository } from '../../../dal/repositories/SellerRequestsRepository';
import { PartnersRepository } from '../../../dal/repositories/PartnersRepository';
import { DevelopersRepository } from '../../../dal/repositories/DevelopersRepository';
import { apiClient } from '../../../services/apiClient';
import { clientCache } from '../../../services/clientCache';

const SELLER_REQUEST_IMMUTABLE_KEYS = new Set<string>([
  'sellerUserId',
  'createdBy',
  'ownerId',
  'sellerId',
  'userId',
  'uid',
  'id',
  'createdAt',
  'updatedAt',
  'timestamp',
  'lotId',
  'lotCode',
  'dealId',
]);

function stripSellerRequestImmutableFields(payload: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!SELLER_REQUEST_IMMUTABLE_KEYS.has(k) && v !== undefined) {
      clean[k] = v;
    }
  }
  return clean;
}

export interface SellerRequestsTableTabProps {
  lots: Lot[];
  sellerRequests: SellerExitRequest[];
  pendingSellerCount: number;
  employees: Employee[];
  partners: PartnerEntry[];
  pendingPartnerCount: number;
  developerRequests: DeveloperAccreditationRequest[];
  pendingDevReqCount: number;
  developersList: AccreditedDeveloper[];
  isOwner: boolean;
  operatorName: string;
  loadAllData: () => Promise<void>;
  showToast: (msg: string) => void;
  showError: (msg: string) => void;
  onOpenDocumentVault: (config: {
    isOpen: boolean;
    entityType: DocumentMetadata['entityType'];
    entityId: string;
    entityTitle: string;
    mode: 'seller' | 'general';
  }) => void;
  modalLotExternal?: Lot | null;
  onCloseExternalModalLot?: () => void;
}

export const SellerRequestsTableTab: React.FC<SellerRequestsTableTabProps> = ({
  lots,
  sellerRequests,
  pendingSellerCount,
  employees,
  partners,
  pendingPartnerCount,
  developerRequests,
  pendingDevReqCount,
  developersList,
  isOwner,
  operatorName,
  loadAllData,
  showToast,
  showError,
  onOpenDocumentVault,
  modalLotExternal,
  onCloseExternalModalLot,
}) => {
  const { language } = useLanguage();
  const isEn = language === 'en';
  const [selectedEmployees, setSelectedEmployees] = useState<Record<string, string>>({});

  const onSelectEmployeeForLot = (lotId: string, employeeId: string) => {
    setSelectedEmployees((prev) => ({ ...prev, [lotId]: employeeId }));
  };

  const handleApproveAndAssignLot = async (lot: Lot, specificEmpId?: string) => {
    const srMatch = findSellerRequestForLot(lot.lotCode);
    const empId =
      specificEmpId ||
      selectedEmployees[lot.id] ||
      lot.assignedEmployeeId ||
      (lot as any).assignedCuratorId ||
      srMatch?.assignedEmployeeId ||
      (srMatch as any)?.assignedCuratorId;
    if (!empId) {
      showError('Выберите штатного куратора для закрепления объекта перед одобрением.');
      return;
    }
    const emp = employees.find(
      (e) =>
        e.id === empId ||
        (e as any).userId === empId ||
        (e as any).assignedEmployeeId === empId
    );
    if (!emp) {
      showError('Выбранный куратор не найден в актуальном штате. Обновите список.');
      return;
    }

    try {
      const realLot = validLots.find(
        (l) => l.id === lot.id || safeLower(l.lotCode) === safeLower(lot.lotCode)
      );
      const targetLotId = realLot ? realLot.id : lot.lotCode;

      if (targetLotId) {
        const lotPayload: Record<string, any> = {
          assignedEmployeeId: emp.id,
          assignedCuratorId: emp.id,
          curatorId: emp.id,
          assignedEmployeeName: emp.name,
          assignedCuratorName: emp.name,
          curator: {
            id: emp.id,
            name: emp.name,
            role: emp.role,
            phone: emp.phone,
            telegram: emp.telegram,
            photoUrl: emp.photoUrl,
            whatsapp: emp.whatsapp,
            bio: emp.bio,
          },
        };
        const currentLotStatus = String(realLot?.status || lot.status || '').trim();
        if (
          ['', 'draft', 'intake_moderation', 'pending_curator_assignment', 'pending_owner_approval', 'pending_owner_review'].includes(
            currentLotStatus
          )
        ) {
          lotPayload.status = 'pending_legal_audit';
          lotPayload.currentStage = Math.max(Number(realLot?.currentStage || lot.currentStage) || 0, 1);
        }
        const currentApprovalStatus = realLot?.approvalStatus || lot.approvalStatus;
        if (
          !currentApprovalStatus ||
          currentApprovalStatus === 'pending_owner_approval' ||
          currentApprovalStatus === 'pending_curator_assignment'
        ) {
          lotPayload.approvalStatus = 'pending_legal_audit';
        }
        await apiClient.put(`/api/data/lots/${encodeURIComponent(targetLotId)}`, lotPayload);
      }

      if (srMatch) {
        const srPayload = stripSellerRequestImmutableFields({
          status: 'approved_assigned',
          assignedEmployeeId: emp.id,
          assignedEmployeeName: emp.name,
          assignedCuratorId: emp.id,
          assignedCuratorName: emp.name,
          curatorId: emp.id,
        });
        await apiClient.put(`/api/data/seller_requests/${encodeURIComponent(srMatch.id)}`, srPayload);
      }

      clientCache.invalidatePrefix('/api/data/lots');
      clientCache.invalidatePrefix('/api/data/seller_requests');
      clientCache.invalidatePrefix('/api/data/deals');

      showToast(`Заявка #${lot.lotCode} одобрена и закреплена за куратором: ${emp.name}`);
      setModalLot(null);
      await loadAllData();
    } catch (err: any) {
      showError(err?.data?.error || err?.message || 'Ошибка при одобрении заявки и назначении куратора');
    }
  };

  const handleUnpublishLot = async (lot: Lot) => {
    if (!confirm(`Снять лот #${lot.lotCode} с публикации? Он перестанет отображаться в каталоге и на витрине.`)) return;
    try {
      await LotsRepository.unpublishLot(lot.lotCode, operatorName);
      showToast(`Лот #${lot.lotCode} снят с публикации и переведен в черновик.`);
      await loadAllData();
    } catch (err: any) {
      showError(err?.message || 'Ошибка при снятии с публикации');
    }
  };

  const handleBlockLot = async (lot: Lot) => {
    const reason = prompt(`Укажите причину блокировки лота #${lot.lotCode}:`, 'Нарушение регламента платформы или правил публикации');
    if (!reason) return;
    try {
      await LotsRepository.blockLot(lot.lotCode, reason, operatorName);
      showToast(`Лот #${lot.lotCode} успешно заблокирован.`);
      await loadAllData();
    } catch (err: any) {
      showError(err?.message || 'Ошибка блокировки лота');
    }
  };

  const handleDeleteLot = async (lot: Lot) => {
    if (!confirm(`ВНИМАНИЕ! Безвозвратно удалить лот #${lot.lotCode}, связанную сделку и все заявки? Это действие необратимо.`)) return;
    try {
      await LotsRepository.deleteLotAndDeal(lot.lotCode, operatorName);
      showToast(`Лот #${lot.lotCode} и связанные сущности успешно удалены.`);
      await loadAllData();
    } catch (err: any) {
      showError(err?.message || 'Ошибка удаления лота');
    }
  };

  const handleApprovePartner = async (partnerId: string) => {
    await PartnersRepository.approve(partnerId, operatorName);
    showToast('Статус Партнера B2B одобрен! Реферальный кабинет активирован.');
    await loadAllData();
  };

  const handleApproveDeveloperRequest = async (requestId: string) => {
    try {
      const res = await DevelopersRepository.approveAccreditationRequest(requestId, operatorName);
      if (res) {
        showToast(`Застройщик «${res.developer.name}» успешно аккредитован и добавлен в общий реестр!`);
      }
      await loadAllData();
    } catch (e: any) {
      showError(`Ошибка при аккредитации: ${e?.message || 'Сбой'}`);
    }
  };

  const handleRejectDeveloperRequest = async (requestId: string) => {
    if (!confirm('Отклонить заявку на добавление застройщика?')) return;
    try {
      await DevelopersRepository.rejectAccreditationRequest(requestId, operatorName);
      showToast('Заявка на добавление застройщика отклонена.');
      await loadAllData();
    } catch (e: any) {
      showError(`Ошибка при отклонении: ${e?.message || 'Сбой'}`);
    }
  };

  const handleSaveDeveloperEdit = async (id: string, name: string, inn: string) => {
    try {
      const updated = await DevelopersRepository.updateDeveloper(id, { name, inn }, operatorName);
      if (updated) {
        showToast(`Застройщик «${updated.name}» успешно обновлен!`);
        await loadAllData();
      }
    } catch (e: any) {
      showError(`Ошибка при сохранении: ${e?.message || 'Сбой'}`);
    }
  };

  const handleToggleDeveloperActive = async (developerId: string) => {
    try {
      const updated = await DevelopersRepository.toggleDeveloperActive(developerId, operatorName);
      if (updated) {
        showToast(
          updated.isActive !== false
            ? `Застройщик «${updated.name}» теперь активен и отображается в анкетах продавцов.`
            : `Застройщик «${updated.name}» скрыт из списка в анкетах продавцов.`
        );
        await loadAllData();
      }
    } catch (e: any) {
      showError(`Ошибка изменения статуса застройщика: ${e?.message || 'Сбой'}`);
    }
  };

  const handleDeleteDeveloper = async (developerId: string, devName: string) => {
    if (!confirm(`ВНИМАНИЕ! Вы действительно хотите безвозвратно удалить застройщика «${devName}» из реестра платформы?`)) {
      return;
    }
    try {
      const ok = await DevelopersRepository.deleteDeveloper(developerId, operatorName);
      if (ok) {
        showToast(`Застройщик «${devName}» безвозвратно удален из базы данных.`);
        await loadAllData();
      }
    } catch (e: any) {
      showError(`Ошибка при удалении застройщика: ${e?.message || 'Сбой'}`);
    }
  };

  // Modal states
  const [internalModalLot, setInternalModalLot] = useState<Lot | null>(null);
  const modalLot = modalLotExternal !== undefined ? modalLotExternal : internalModalLot;
  const setModalLot = (lot: Lot | null) => {
    setInternalModalLot(lot);
    if (!lot && onCloseExternalModalLot) {
      onCloseExternalModalLot();
    }
  };

  const [lotActionMode, setLotActionMode] = useState<'approve' | 'request_docs' | 'reject'>('approve');
  const [lotRequestedDocs, setLotRequestedDocs] = useState<string[]>([
    'Скан договора ДДУ со штампом Росреестра',
    'Справка об оплате от застройщика с печатью',
  ]);
  const [lotDocsNotes, setLotDocsNotes] = useState<string>('');
  const [lotRejectReason, setLotRejectReason] = useState<string>('');

  const [modalPartner, setModalPartner] = useState<PartnerEntry | null>(null);
  const [partnerActionMode, setPartnerActionMode] = useState<'approve' | 'request_docs' | 'reject'>('approve');
  const [partnerActionNote, setPartnerActionNote] = useState<string>('');

  const [editingDeveloper, setEditingDeveloper] = useState<{ id: string; name: string; inn: string } | null>(null);

  // Merge lots with any valid sellerRequests that don't have a lot entry so no valid seller request is dropped
  const validLots = lots.filter(isValidLotRecord);
  const existingLotCodes = new Set(validLots.map((l) => safeLower(l.lotCode || l.id).toUpperCase()));
  const missingSellerLots: Lot[] = sellerRequests
    .filter((sr) => sr.lotCode && !safeLower(sr.id).startsWith('doc-') && !safeLower(sr.lotCode).startsWith('doc-') && !existingLotCodes.has(safeLower(sr.lotCode).toUpperCase()))
    .map((sr: any) => ({
      id: sr.id,
      lotCode: sr.lotCode,
      city: sr.city || 'msk',
      district: sr.district || '—',
      complexName: sr.complexName || 'Новый объект от продавца',
      developer: sr.developer || '—',
      areaM2: sr.areaM2 || 0,
      floor: sr.floor || 1,
      totalFloors: sr.totalFloors || 1,
      rooms: sr.rooms || '1k',
      dduContractPrice: sr.contractPriceRub || sr.dduContractPrice || 0,
      cashPaidBySeller: sr.paidAmountRub || sr.cashPaidBySeller || sr.sellerReturnRub || 0,
      remainingMortgageDebt: sr.remainingDebtRub || sr.remainingMortgageDebt || 0,
      todayDeveloperPrice: sr.todayDeveloperPrice || sr.contractPriceRub || 0,
      marketPrice: sr.contractPriceRub || 0,
      status: sr.status || 'intake_moderation',
      approvalStatus: sr.approvalStatus || 'pending_owner_approval',
      assignedEmployeeId: sr.assignedEmployeeId || (sr as any).assignedCuratorId || (sr as any).curatorId,
      assignedCuratorId: (sr as any).assignedCuratorId || sr.assignedEmployeeId || (sr as any).curatorId,
      createdAt: sr.timestamp || new Date().toISOString(),
      updatedAt: sr.timestamp || new Date().toISOString(),
      isPublished: false,
      photos: [],
      sellerName: sr.sellerName,
      sellerPhone: sr.sellerPhone,
      deliveryDate: sr.deliveryDate || '2026-12-31',
      deliveryYear: 2026,
      finishing: sr.finishing || 'subordinated',
      imageUrl: '',
      tags: [],
    } as unknown as Lot))
    .filter(isValidLotRecord);

  const allDisplayLots = [...validLots, ...missingSellerLots];

  const findSellerRequestForLot = (lotCode: string): SellerExitRequest | undefined => {
    const target = safeLower(lotCode);
    return sellerRequests.find((r) => safeLower(r.lotCode) === target);
  };

  const getLotRowMeta = (lot: Lot) => {
    const region = getRegionByCode(lot.city);
    const srMatch = findSellerRequestForLot(lot.lotCode);
    const rawCuratorId =
      lot.assignedEmployeeId ||
      (lot as any).assignedCuratorId ||
      (lot as any).curatorId ||
      srMatch?.assignedEmployeeId ||
      (srMatch as any)?.assignedCuratorId;
    const matchedEmp = employees.find(
      (e) =>
        e.id === rawCuratorId ||
        (e as any).userId === rawCuratorId ||
        (e as any).assignedEmployeeId === rawCuratorId ||
        (rawCuratorId && ((e.email && rawCuratorId.includes(e.email)) || (e.name && rawCuratorId.includes(e.name))))
    );
    const effectiveCuratorId = selectedEmployees[lot.id] || (matchedEmp ? matchedEmp.id : rawCuratorId) || '';
    const hasCurator = Boolean(effectiveCuratorId);
    const isPendingOwner =
      lot.approvalStatus === 'pending_owner_approval' ||
      lot.approvalStatus === 'pending_curator_assignment' ||
      !hasCurator;
    const isDocsReq = lot.additionalDocsRequested?.status === 'pending';
    const isRejected = lot.approvalStatus === 'rejected';
    return { region, effectiveCuratorId, hasCurator, isPendingOwner, isDocsReq, isRejected };
  };

  const handlePartnerModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalPartner) return;
    if (partnerActionMode === 'approve') {
      await handleApprovePartner(modalPartner.id);
    } else if (partnerActionMode === 'request_docs') {
      await PartnersRepository.requestDocs(modalPartner.id, partnerActionNote.trim(), operatorName);
      showToast(`Запрос дополнительных документов отправлен партнеру.`);
      await loadAllData();
    } else {
      await PartnersRepository.reject(modalPartner.id, partnerActionNote.trim(), operatorName);
      showToast(`Заявка партнера отклонена.`);
      await loadAllData();
    }
    setModalPartner(null);
  };

  const handleRequestSellerDocsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalLot) return;
    await SellerRequestsRepository.requestAdditionalDocs(
      modalLot.lotCode,
      lotRequestedDocs,
      lotDocsNotes.trim() || 'Требуется загрузить читаемые оригиналы сканов для юридической верификации.',
      operatorName
    );
    showToast(`Запрос дополнительных документов отправлен продавцу по лоту #${modalLot.lotCode}!`);
    setModalLot(null);
    await loadAllData();
  };

  const handleRejectSellerLotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalLot) return;
    await SellerRequestsRepository.rejectRequest(modalLot.lotCode, lotRejectReason.trim(), operatorName);
    showToast(`Заявка по лоту #${modalLot.lotCode} отклонена. Причина зафиксирована в журнале аудита.`);
    setModalLot(null);
    await loadAllData();
  };

  return (
    <div className="space-y-6">
      {/* OWNER TRIAGE DESK 1: Seller Exit Requests & Curator Assignment */}
      <div className="bg-white border border-slate-200 rounded-3xl p-6 space-y-5 shadow-xs">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <UserCheck className="w-5 h-5 text-indigo-600" />
              <span>
                {isEn
                  ? 'Seller Requests Triage & Curator Assignment (Owner Only)'
                  : 'Стол рассмотрения заявок продавцов и назначения куратора (Owner Only)'}
              </span>
              {pendingSellerCount > 0 && (
                <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-xs font-black">
                  {pendingSellerCount}{' '}
                  {isEn
                    ? 'awaiting decision'
                    : `${pluralizeRu(pendingSellerCount, ['ожидает', 'ожидают', 'ожидают'])} решения`}
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500">
              {isEn
                ? 'Verify seller-uploaded DDU/SFR originals in Document Vault, assign a curator, request extra docs, or reject with reason.'
                : 'Проверьте загруженные продавцом оригиналы ДДУ/СФР в хранилище документов, закрепите куратора, запросите доп. документы или отклоните с причиной.'}
            </p>
          </div>
          <span className="px-3 py-1 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-full text-xs font-bold">
            {isEn ? `Staff: ${employees.length} curators` : `Штат: ${employees.length} кураторов`}
          </span>
        </div>

        {/* Mobile Card View (<md) — zero hidden horizontal-scroll actions (BUG-717) */}
        <div className="md:hidden space-y-3">
          {allDisplayLots.map((lot) => {
            const {
              region,
              effectiveCuratorId,
              hasCurator,
              isPendingOwner,
              isDocsReq,
              isRejected,
            } = getLotRowMeta(lot);

            return (
              <div
                key={`mob-${lot.id}`}
                className={`p-4 rounded-2xl border space-y-3 ${
                  isPendingOwner
                    ? 'bg-amber-50/60 border-amber-200'
                    : 'bg-slate-50/70 border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-bold text-slate-900 text-xs">#{lot.lotCode}</span>
                      {isPendingOwner && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-xs font-black uppercase">
                          НОВАЯ ЗАЯВКА
                        </span>
                      )}
                    </div>
                    <h4 className="font-bold text-sm text-slate-900 mt-1 break-words">{lot.complexName}</h4>
                    <p className="text-xs text-slate-600 break-words">
                      {region.shortLabelRu}, {lot.district} • {lot.developer} • {lot.areaM2} м²
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="font-mono font-black text-emerald-700 text-sm whitespace-nowrap block">
                      {formatRubles(lot.cashPaidBySeller)}
                    </span>
                    <span className="font-mono text-xs text-slate-500 whitespace-nowrap block">
                      ДДУ: {formatRubles(lot.dduContractPrice)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {lot.status === 'blocked' ? (
                    <span className="px-2 py-0.5 rounded text-xs font-bold bg-rose-100 text-rose-800 border border-rose-200">
                      Заблокирован
                    </span>
                  ) : isRejected ? (
                    <span className="px-2 py-0.5 rounded text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
                      Отклонен
                    </span>
                  ) : isDocsReq ? (
                    <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-50 text-amber-800 border border-amber-300">
                      Запрошены док-ты
                    </span>
                  ) : !hasCurator ? (
                    <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300">
                      Этап 0: Без куратора
                    </span>
                  ) : isPendingOwner ? (
                    <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300">
                      Ожидает решения
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Одобрен ✓
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600">
                    Ответственный куратор:
                  </label>
                  <select
                    value={effectiveCuratorId}
                    onChange={(e) => onSelectEmployeeForLot(lot.id, e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-slate-800 text-base md:text-xs font-semibold focus:outline-none focus:border-indigo-500"
                  >
                    <option value="">Не назначен</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {formatCuratorOptionLabel(emp.name, emp.role || 'Куратор', 18)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Link
                    to={`/admin/legal-audit/${lot.lotCode}`}
                    className="min-h-[44px] px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-xs font-semibold border border-slate-200 inline-flex items-center"
                  >
                    Юр. аудит
                  </Link>
                  <Link
                    to={`/admin/packaging/${lot.lotCode}`}
                    className="min-h-[44px] px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-xs font-semibold border border-slate-200 inline-flex items-center"
                  >
                    Упаковка
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setModalLot(lot);
                      setLotActionMode('approve');
                    }}
                    className="min-h-[44px] px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-xs font-semibold border border-slate-200 cursor-pointer"
                  >
                    Досье
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApproveAndAssignLot(lot, selectedEmployees[lot.id])}
                    className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-xs cursor-pointer"
                  >
                    {isPendingOwner ? 'Одобрить' : 'Закрепить'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop Table View (>=md) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700">
            <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-xs border-b border-slate-200">
              <tr>
                <th className="py-3 px-3">Код лота</th>
                <th className="py-3 px-3">Регион / ЖК / Застройщик</th>
                <th className="py-3 px-3">Возврат продавцу</th>
                <th className="py-3 px-3">Статус комплаенса</th>
                <th className="py-3 px-3">Ответственный куратор</th>
                <th className="py-3 px-3 text-right">Полный аудит / Решение</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {allDisplayLots.map((lot) => {
                const {
                  region,
                  effectiveCuratorId,
                  hasCurator,
                  isPendingOwner,
                  isDocsReq,
                  isRejected,
                } = getLotRowMeta(lot);

                return (
                  <tr
                    key={lot.id}
                    className={`transition-colors ${
                      isPendingOwner
                        ? 'bg-amber-50/40 hover:bg-amber-50/80'
                        : 'hover:bg-slate-50/80'
                    }`}
                  >
                    <td className="py-3 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                      <div>#{lot.lotCode}</div>
                      {isPendingOwner && (
                        <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-xs font-black uppercase">
                          НОВАЯ ЗАЯВКА
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <span className="font-semibold text-slate-900 block">{lot.complexName}</span>
                      <span className="text-xs text-slate-500">
                        {region.shortLabelRu}, {lot.district} • {lot.developer} • {lot.areaM2} м²
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono whitespace-nowrap">
                      <span className="font-bold text-emerald-700 block">
                        {formatRubles(lot.cashPaidBySeller)}
                      </span>
                      <span className="text-xs text-slate-400">
                        ДДУ: {formatRubles(lot.dduContractPrice)}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      {lot.status === 'blocked' ? (
                        <span className="px-2 py-0.5 rounded text-xs font-bold bg-rose-100 text-rose-800 border border-rose-200">
                          Заблокирован
                        </span>
                      ) : isRejected ? (
                        <span className="px-2 py-0.5 rounded text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
                          Отклонен
                        </span>
                      ) : isDocsReq ? (
                        <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-50 text-amber-800 border border-amber-300">
                          Запрошены док-ты
                        </span>
                      ) : !hasCurator ? (
                        <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300">
                          Этап 0: Без куратора
                        </span>
                      ) : isPendingOwner ? (
                        <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300">
                          Ожидает решения
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Одобрен ✓
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <select
                        value={effectiveCuratorId}
                        onChange={(e) => onSelectEmployeeForLot(lot.id, e.target.value)}
                        className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-slate-800 text-xs font-semibold focus:outline-none focus:border-indigo-500 cursor-pointer max-w-[210px] truncate"
                      >
                        <option value="">Не назначен</option>
                        {employees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {formatCuratorOptionLabel(emp.name, emp.role || 'Куратор', 18)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-3 text-right">
                      <div className="flex items-center justify-end space-x-1.5">
                        <Link
                          to={`/admin/legal-audit/${lot.lotCode}`}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-xs font-semibold border border-slate-200 transition-colors"
                          title="Юридический аудит (5 разделов)"
                         aria-label="Юридический аудит (5 разделов)">
                          Юр. аудит
                        </Link>
                        <Link
                          to={`/admin/packaging/${lot.lotCode}`}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-xs font-semibold border border-slate-200 transition-colors"
                          title="Упаковка и витрина лота"
                         aria-label="Упаковка и витрина лота">
                          Упаковка
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            setModalLot(lot);
                            setLotActionMode(isPendingOwner ? 'approve' : 'approve');
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-xs font-semibold border border-slate-200 transition-colors cursor-pointer"
                        >
                          Досье
                        </button>

                        <button
                          type="button"
                          onClick={() => handleApproveAndAssignLot(lot, selectedEmployees[lot.id])}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-xs transition-colors cursor-pointer"
                        >
                          {isPendingOwner ? 'Одобрить' : 'Закрепить'}
                        </button>

                        {isOwner && (
                          <div className="flex items-center space-x-1 pl-1 border-l border-slate-200">
                            {lot.isPublished && lot.status !== 'draft' && (
                              <button
                                type="button"
                                onClick={() => handleUnpublishLot(lot)}
                                title="Снять с публикации (в черновик)"
                                className="p-1.5 rounded-lg bg-slate-100 hover:bg-amber-50 text-slate-600 hover:text-amber-700 border border-slate-200 transition-colors cursor-pointer"
                              >
                                <EyeOff className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {lot.status !== 'blocked' && (
                              <button
                                type="button"
                                onClick={() => handleBlockLot(lot)}
                                title="Заблокировать лот"
                                className="p-1.5 rounded-lg bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-700 border border-slate-200 transition-colors cursor-pointer"
                              >
                                <Ban className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteLot(lot)}
                              title="Удалить лот и сделку навсегда"
                              className="p-1.5 rounded-lg bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 border border-slate-200 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* OWNER TRIAGE DESK 2: Partners */}
      <div className="grid grid-cols-1 gap-6">
        {/* Partners Approval Desk */}
        <div className="bg-white border border-slate-200 rounded-3xl p-6 space-y-4 shadow-xs">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <Users className="w-4 h-4 text-purple-600" />
              <span>Заявки на статус Партнера B2B ({partners.length})</span>
              {pendingPartnerCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 text-xs font-bold">
                  +{pendingPartnerCount} новых
                </span>
              )}
            </h3>
            <span className="text-xs font-mono font-bold text-purple-700">
              30 000 – 50 000 ₽ / выход
            </span>
          </div>

          <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
            {partners.map((p) => (
              <div
                key={p.id}
                className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-bold text-xs text-slate-900 truncate">{p.name}</div>
                  <div className="text-xs text-slate-500 truncate">
                    {p.organization} • {p.phone}
                    {p.inn ? ` • ИНН ${p.inn}` : ''}
                  </div>
                  <div className="text-xs text-purple-700 font-mono mt-0.5">
                    Код: {p.referralCode}
                  </div>
                </div>
                <div className="flex items-center space-x-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setModalPartner(p);
                      setPartnerActionMode('approve');
                      setPartnerActionNote('');
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold text-xs cursor-pointer"
                  >
                    Досье
                  </button>
                  {p.status === 'approved' ? (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold flex items-center space-x-1">
                      <Check className="w-3 h-3" />
                      <span>Одобрен</span>
                    </span>
                  ) : p.status === 'rejected' ? (
                    <span className="px-2.5 py-1 rounded-full bg-rose-50 text-rose-800 border border-rose-200 text-xs font-bold">
                      Отклонен
                    </span>
                  ) : p.status === 'docs_requested' ? (
                    <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-bold">
                      Доп. док-ты
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleApprovePartner(p.id)}
                      className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs shadow-xs transition-colors cursor-pointer"
                    >
                      Одобрить
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* OWNER TRIAGE DESK 4: Developer Accreditation Requests */}
      <div className="bg-white border border-slate-200 rounded-3xl p-6 space-y-4 shadow-xs">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <Building2 className="w-4 h-4 text-emerald-600" />
              <span>Заявки на добавление застройщиков (Аккредитация) ({developerRequests.length})</span>
              {pendingDevReqCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs font-bold">
                  +{pendingDevReqCount} новых
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500">
              Проверка ИНН застройщика и добавление в официальный реестр аккредитованных девелоперов платформы.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Верификация ФНС / ЕРЗ
          </span>
        </div>

        {developerRequests.length === 0 ? (
          <div className="text-center py-8 text-slate-400 text-xs">
            Нет активных заявок на добавление застройщиков
          </div>
        ) : (
          <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
            {developerRequests.map((req) => (
              <div
                key={req.id}
                className="p-4 bg-slate-50 border border-slate-200 rounded-2xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center space-x-2">
                    <span className="font-bold text-xs text-slate-900">{req.developerName}</span>
                    <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 font-mono text-xs font-medium">
                      ИНН: {req.developerInn || 'не указан'}
                    </span>
                    <span className="text-xs text-slate-400">
                      {new Date(req.requestedAt).toLocaleDateString('ru-RU')}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600">
                    ЖК: <span className="font-semibold text-slate-800">{req.complexName || 'Не указан'}</span>
                    {req.district && ` • Район: ${req.district}`}
                    {req.city && ` • ${req.city}`}
                  </div>
                  <div className="text-xs text-slate-500">
                    Продавец: <span className="font-medium text-slate-700">{req.sellerName}</span> ({req.sellerClientCode})
                    {req.contractPriceRub > 0 && ` • Цена ДДУ: ${req.contractPriceRub.toLocaleString('ru-RU')} ₽`}
                  </div>
                </div>

                <div className="flex items-center space-x-2 shrink-0 self-end md:self-center">
                  {req.status === 'approved' ? (
                    <span className="px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold flex items-center space-x-1">
                      <Check className="w-3.5 h-3.5" />
                      <span>Аккредитован</span>
                    </span>
                  ) : req.status === 'rejected' ? (
                    <span className="px-3 py-1.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200 text-xs font-bold">
                      Отклонен
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleApproveDeveloperRequest(req.id)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition-colors cursor-pointer flex items-center space-x-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Одобрить и добавить в список</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRejectDeveloperRequest(req.id)}
                        className="px-3 py-1.5 rounded-xl bg-white border border-rose-200 hover:bg-rose-50 text-rose-700 font-semibold text-xs shadow-xs transition-colors cursor-pointer"
                      >
                        Отклонить
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* OWNER TRIAGE DESK 5: Accredited Developers Registry & Visibility Management */}
      <div className="bg-white border border-slate-200 rounded-3xl p-6 space-y-4 shadow-xs">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <Building2 className="w-4 h-4 text-indigo-600" />
              <span>Реестр аккредитованных застройщиков (Управление списком) ({developersList.length})</span>
            </h3>
            <p className="text-xs text-slate-500">
              Централизованный каталог девелоперов: скрывайте застройщиков из выпадающего списка продавцов или удаляйте навсегда.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Верификация застройщика
          </span>
        </div>

        {developersList.length === 0 ? (
          <div className="text-center py-8 text-slate-400 text-xs">
            В реестре пока нет девелоперов
          </div>
        ) : (
          <>
          {/* Mobile Cards (<md) — zero horizontal overflow at 390px (BUG-717) */}
          <div className="md:hidden space-y-3">
            {developersList.map((dev: AccreditedDeveloper) => {
              const isActive = dev.isActive !== false;
              const activeBanks = (dev.bankTerms || []).filter((b: DeveloperBankTerms) => b.isAccredited);
              const isEditing = editingDeveloper?.id === dev.id;

              return (
                <div
                  key={`mob-dev-${dev.id}`}
                  className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200 space-y-3 text-xs"
                >
                  {isEditing ? (
                    <div className="space-y-2.5">
                      <input
                        type="text"
                        value={editingDeveloper.name}
                        onChange={(e) =>
                          setEditingDeveloper({ ...editingDeveloper, name: e.target.value })
                        }
                        placeholder="Название застройщика"
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-indigo-300 text-base font-bold text-slate-900 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      />
                      <input
                        type="text"
                        value={editingDeveloper.inn}
                        onChange={(e) =>
                          setEditingDeveloper({ ...editingDeveloper, inn: e.target.value })
                        }
                        placeholder="ИНН (10 или 12 цифр)"
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-indigo-300 text-base font-mono text-slate-800 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      />
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            handleSaveDeveloperEdit(editingDeveloper.id, editingDeveloper.name, editingDeveloper.inn);
                            setEditingDeveloper(null);
                          }}
                          className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs cursor-pointer flex items-center justify-center space-x-1"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>Сохранить</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingDeveloper(null)}
                          className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold text-xs cursor-pointer"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-bold text-sm text-slate-900 block break-words">{dev.name}</span>
                          <span className="text-xs font-mono text-slate-500 block mt-0.5">ИНН: {dev.inn || '—'}</span>
                        </div>
                        {isActive ? (
                          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center space-x-1 shrink-0">
                            <Check className="w-3 h-3" />
                            <span>Активен</span>
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-500 border border-slate-200 inline-flex items-center space-x-1 shrink-0">
                            <EyeOff className="w-3 h-3" />
                            <span>Скрыт</span>
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {dev.regions && dev.regions.length > 0 ? (
                          dev.regions.map((r: RussianCityCode) => (
                            <span key={r} className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 text-xs font-medium">
                              {getRegionByCode(r).shortLabelRu}
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-500 text-xs">Все регионы РФ</span>
                        )}
                      </div>

                      <div className="text-xs text-slate-600">
                        <span className="text-slate-400">Банки: </span>
                        {activeBanks.length > 0
                          ? activeBanks.map((b: DeveloperBankTerms) => b.bankName).join(', ')
                          : 'Ожидает аккредитации'}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            setEditingDeveloper({ id: dev.id, name: dev.name, inn: dev.inn || '' })
                          }
                          className="min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 cursor-pointer flex items-center space-x-1.5"
                        >
                          <Edit className="w-3.5 h-3.5 text-indigo-600" />
                          <span>Редактировать</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleDeveloperActive(dev.id)}
                          className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer flex items-center space-x-1.5 ${
                            isActive
                              ? 'bg-white hover:bg-amber-50 text-slate-700 border-slate-300'
                              : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
                          }`}
                        >
                          {isActive ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          <span>{isActive ? 'Скрыть' : 'Активировать'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteDeveloper(dev.id, dev.name)}
                          className="min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 cursor-pointer flex items-center space-x-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop Table (>=md) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-400 font-semibold uppercase text-xs">
                  <th className="py-2.5 px-3">Застройщик / ИНН</th>
                  <th className="py-2.5 px-3">Регионы присутствия</th>
                  <th className="py-2.5 px-3">Банки-партнеры</th>
                  <th className="py-2.5 px-3">Статус показа</th>
                  <th className="py-2.5 px-3 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {developersList.map((dev: AccreditedDeveloper) => {
                  const isActive = dev.isActive !== false;
                  const activeBanks = (dev.bankTerms || []).filter((b: DeveloperBankTerms) => b.isAccredited);
                  const isEditing = editingDeveloper?.id === dev.id;

                  if (isEditing) {
                    return (
                      <tr key={dev.id} className="bg-indigo-50/50">
                        <td className="py-3 px-3" colSpan={2}>
                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={editingDeveloper.name}
                              onChange={(e) =>
                                setEditingDeveloper({ ...editingDeveloper, name: e.target.value })
                              }
                              placeholder="Название застройщика"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-300 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500"
                            />
                            <input
                              type="text"
                              value={editingDeveloper.inn}
                              onChange={(e) =>
                                setEditingDeveloper({ ...editingDeveloper, inn: e.target.value })
                              }
                              placeholder="ИНН (10 или 12 цифр)"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-300 text-xs font-mono text-slate-800 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-500"
                            />
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <span className="text-xs text-slate-500">Редактирование реквизитов</span>
                        </td>
                        <td className="py-3 px-3">
                          <span className="text-xs text-slate-500">
                            {isActive ? 'Статус: Активен' : 'Статус: Скрыт'}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <div className="flex items-center justify-end space-x-2">
                            <button
                              type="button"
                              onClick={() => {
                                handleSaveDeveloperEdit(editingDeveloper.id, editingDeveloper.name, editingDeveloper.inn);
                                setEditingDeveloper(null);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition-colors cursor-pointer flex items-center space-x-1"
                            >
                              <Save className="w-3 h-3" />
                              <span>Сохранить</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingDeveloper(null)}
                              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold text-xs transition-colors cursor-pointer"
                            >
                              Отмена
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={dev.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-3">
                        <span className="font-bold text-slate-900 block">{dev.name}</span>
                        <span className="text-xs font-mono text-slate-500">ИНН: {dev.inn || '—'}</span>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-wrap gap-1">
                          {dev.regions && dev.regions.length > 0 ? (
                            dev.regions.map((r: RussianCityCode) => (
                              <span key={r} className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-medium">
                                {getRegionByCode(r).shortLabelRu}
                              </span>
                            ))
                          ) : (
                            <span className="text-slate-400 text-xs">Все регионы РФ</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="text-slate-700 text-xs">
                          {activeBanks.length > 0
                            ? activeBanks.map((b: DeveloperBankTerms) => b.bankName).join(', ')
                            : 'Ожидает аккредитации'}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        {isActive ? (
                          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center space-x-1">
                            <Check className="w-3 h-3" />
                            <span>Активен</span>
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-500 border border-slate-200 inline-flex items-center space-x-1">
                            <EyeOff className="w-3 h-3" />
                            <span>Скрыт</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="flex items-center justify-end space-x-1.5">
                          {/* 1. Редактировать */}
                          <button
                            type="button"
                            onClick={() =>
                              setEditingDeveloper({ id: dev.id, name: dev.name, inn: dev.inn || '' })
                            }
                            title="Редактировать название или ИНН"
                            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 transition-colors cursor-pointer flex items-center space-x-1"
                          >
                            <Edit className="w-3 h-3 text-indigo-600" />
                            <span>Редактировать</span>
                          </button>

                          {/* 2. Активен / Скрыт */}
                          <button
                            type="button"
                            onClick={() => handleToggleDeveloperActive(dev.id)}
                            title={isActive ? 'Скрыть из анкет продавцов' : 'Активировать показ'}
                            className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer flex items-center space-x-1 ${
                              isActive
                                ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                            }`}
                          >
                            {isActive ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                            <span>{isActive ? 'Скрыть' : 'Активен'}</span>
                          </button>

                          {/* 3. Удалить */}
                          <button
                            type="button"
                            onClick={() => handleDeleteDeveloper(dev.id, dev.name)}
                            title="Безвозвратно удалить из базы данных"
                            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition-colors cursor-pointer flex items-center space-x-1"
                          >
                            <Trash2 className="w-3 h-3 text-rose-600" />
                            <span>Удалить</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      {/* 1. Seller Lot Dossier & 3-Way Decision Modal */}
      {modalLot && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 space-y-5 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <span className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-mono font-bold text-xs">
                  #{modalLot.lotCode}
                </span>
                <h3 className="text-base font-bold text-slate-900">
                  Досье продавца, облачный сейф и решение Владельца
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setModalLot(null)}
                aria-label="Закрыть карточку лота"
                className="p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {(() => {
              const sReq = findSellerRequestForLot(modalLot.lotCode);
              const region = getRegionByCode(modalLot.city);
              return (
                <div className="space-y-4 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 bg-slate-50 rounded-2xl border border-slate-200">
                    <div>
                      <span className="text-slate-500 block">Регион и район:</span>
                      <strong className="text-slate-900">
                        {region.shortLabelRu}, {modalLot.district}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">ЖК / Девелопер:</span>
                      <strong className="text-slate-900">
                        {modalLot.complexName} ({modalLot.developer})
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Площадь / Сдача:</span>
                      <strong className="text-slate-900">
                        {modalLot.areaM2} м² • {modalLot.deliveryDate}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Цена по ДДУ:</span>
                      <strong className="text-slate-900 font-mono">
                        {formatRubles(modalLot.dduContractPrice)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Выплачено продавцом (Кэш):</span>
                      <strong className="text-emerald-700 font-mono">
                        {formatRubles(modalLot.cashPaidBySeller)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Остаток долга застройщику:</span>
                      <strong className="text-slate-800 font-mono">
                        {formatRubles(modalLot.remainingInstallmentDebt)}
                      </strong>
                    </div>
                  </div>

                  {/* 152-FZ Owner Dossier */}
                  <div className="p-4 bg-amber-50/60 rounded-2xl border border-amber-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center space-x-2 text-amber-900 font-bold">
                        <Lock className="w-4 h-4 text-amber-700" />
                        <span>Персональные данные дольщика:</span>
                      </div>
                      {(sReq?.referredByPartnerCode || modalLot.referredByPartnerCode) && (
                        <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 font-mono text-xs font-bold">
                          Реф: {sReq?.referredByPartnerCode || modalLot.referredByPartnerCode}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-slate-700">
                      <div>
                        ФИО:{' '}
                        <strong>
                          {sReq?.sellerName || modalLot.ownerDossier?.fullNameMasked}
                        </strong>
                      </div>
                      <div>
                        Телефон:{' '}
                        <strong>
                          {sReq?.sellerPhone || modalLot.ownerDossier?.phoneMasked}
                        </strong>
                      </div>
                      <div>
                        ИНН дольщика:{' '}
                        <strong className="font-mono">
                          {sReq?.sellerInn || modalLot.sellerInn || '781432994102'}
                        </strong>
                      </div>
                      <div>
                        Договор ДДУ:{' '}
                        <strong>
                          {sReq?.dduNumber || modalLot.ownerDossier?.dduNumber}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* Yandex S3 Cloud Document Vault Trigger */}
                  <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <span className="font-bold text-indigo-950 flex items-center space-x-1.5">
                        <HardDrive className="w-4 h-4 text-indigo-600" />
                        <span>Хранилище документов объекта</span>
                      </span>
                      <p className="text-xs text-indigo-800/80">
                        Просмотр, скачивание и индивидуальное утверждение сканов ДДУ, справок об оплате и СФР.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onOpenDocumentVault({
                          isOpen: true,
                          entityType: 'lot',
                          entityId: modalLot.lotCode,
                          entityTitle: `Досье объекта #${modalLot.lotCode} (${modalLot.complexName})`,
                          mode: 'seller',
                        })
                      }
                      className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition-colors shrink-0 flex items-center space-x-1.5 cursor-pointer"
                    >
                      <FileText className="w-4 h-4" />
                      <span>Открыть сейф документов</span>
                    </button>
                  </div>

                  {/* 3-Way Decision Switcher */}
                  <div className="space-y-3 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setLotActionMode('approve')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                          lotActionMode === 'approve'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        1. Одобрить и назначить куратора
                      </button>
                      <button
                        type="button"
                        onClick={() => setLotActionMode('request_docs')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                          lotActionMode === 'request_docs'
                            ? 'bg-amber-500 text-slate-950 border-amber-500'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        2. Запросить доп. документы
                      </button>
                      <button
                        type="button"
                        onClick={() => setLotActionMode('reject')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                          lotActionMode === 'reject'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        3. Отклонить с причиной
                      </button>
                    </div>

                    {lotActionMode === 'approve' && (
                      <div className="p-4 bg-emerald-50/60 border border-emerald-200 rounded-2xl space-y-3">
                        <label className="block font-bold text-slate-800">
                          Выберите ответственного штатного куратора для ведения объекта:
                        </label>
                        <select
                          value={
                            selectedEmployees[modalLot.id] ||
                            (() => {
                              const modalSrMatch = findSellerRequestForLot(modalLot.lotCode);
                              const rawId =
                                modalLot.assignedEmployeeId ||
                                (modalLot as any).assignedCuratorId ||
                                (modalLot as any).curatorId ||
                                modalSrMatch?.assignedEmployeeId ||
                                (modalSrMatch as any)?.assignedCuratorId;
                              const matched = employees.find(
                                (e) =>
                                  e.id === rawId ||
                                  (e as any).userId === rawId ||
                                  (e as any).assignedEmployeeId === rawId ||
                                  (rawId && ((e.email && rawId.includes(e.email)) || (e.name && rawId.includes(e.name))))
                              );
                              return matched ? matched.id : rawId || '';
                            })()
                          }
                          onChange={(e) => onSelectEmployeeForLot(modalLot.id, e.target.value)}
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs bg-white text-slate-900 font-semibold"
                        >
                          <option value="">Выберите куратора...</option>
                          {employees.map((emp) => (
                            <option key={emp.id} value={emp.id}>
                              {emp.name} — {emp.role || 'Куратор'}
                            </option>
                          ))}
                        </select>
                        <div className="flex justify-end space-x-2">
                          <button
                            type="button"
                            onClick={() => setModalLot(null)}
                            className="px-4 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            Отмена
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              handleApproveAndAssignLot(modalLot, selectedEmployees[modalLot.id]);
                            }}
                            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md cursor-pointer"
                          >
                            ✓ Утвердить заявку и закрепить куратора
                          </button>
                        </div>
                      </div>
                    )}

                    {lotActionMode === 'request_docs' && (
                      <form
                        onSubmit={handleRequestSellerDocsSubmit}
                        className="p-4 bg-amber-50/70 border border-amber-200 rounded-2xl space-y-3"
                      >
                        <span className="font-bold text-amber-950 block">
                          Отметьте документы для дозагрузки в Личном кабинете продавца:
                        </span>
                        <div className="space-y-1.5">
                          {[
                            'Скан договора ДДУ со штампом Росреестра',
                            'Справка об оплате от застройщика с печатью',
                            'Справка СФР об остатке материнского капитала',
                            'Нотариальное согласие супруги / заявление',
                          ].map((docItem) => (
                            <label key={docItem} className="flex items-center space-x-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={lotRequestedDocs.includes(docItem)}
                                onChange={() =>
                                  setLotRequestedDocs((prev) =>
                                    prev.includes(docItem)
                                      ? prev.filter((x) => x !== docItem)
                                      : [...prev, docItem]
                                  )
                                }
                                className="w-4 h-4 accent-amber-600 rounded"
                              />
                              <span className="text-slate-800">{docItem}</span>
                            </label>
                          ))}
                        </div>
                        <textarea
                          rows={2}
                          required
                          value={lotDocsNotes}
                          onChange={(e) => setLotDocsNotes(e.target.value)}
                          placeholder="Комментарий для продавца (например: приложите страницу ДДУ с графиком рассрочки)..."
                          className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white focus:outline-none"
                        />
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs shadow-sm cursor-pointer"
                          >
                            Направить запрос продавцу
                          </button>
                        </div>
                      </form>
                    )}

                    {lotActionMode === 'reject' && (
                      <form
                        onSubmit={handleRejectSellerLotSubmit}
                        className="p-4 bg-rose-50/70 border border-rose-200 rounded-2xl space-y-3"
                      >
                        <label className="block font-bold text-rose-950">
                          Причина отклонения заявки продавца *:
                        </label>
                        <textarea
                          rows={3}
                          required
                          value={lotRejectReason}
                          onChange={(e) => setLotRejectReason(e.target.value)}
                          placeholder="Укажите юридическое или финансовое основание отказа (например: выявлены исполнительные производства ФССП / использован маткапитал без выделения долей)..."
                          className="w-full px-3 py-2 rounded-xl border border-rose-300 bg-white focus:outline-none"
                        />
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-sm cursor-pointer"
                          >
                            ✕ Подтвердить отклонение заявки
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* 2. Partner B2B Dossier & 3-Way Decision Modal */}
      {modalPartner && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                Досье партнера B2B: {modalPartner.name}
              </h3>
              <button
                type="button"
                onClick={() => setModalPartner(null)}
                aria-label="Закрыть карточку партнера"
                className="p-1 rounded-full text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handlePartnerModalSubmit} className="space-y-4 text-xs">
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-1.5">
                <div>
                  Организация: <strong>{modalPartner.organization}</strong>
                </div>
                <div>
                  Профиль: <strong>{modalPartner.role}</strong>
                </div>
                {modalPartner.inn && (
                  <div>
                    ИНН организации / ИП: <strong className="font-mono">{modalPartner.inn}</strong>
                  </div>
                )}
                {modalPartner.city && (
                  <div>
                    Регион: <strong>{getRegionByCode(modalPartner.city as any).labelRu}</strong>
                  </div>
                )}
                <div>
                  Телефон: <strong>{modalPartner.phone}</strong>
                </div>
                <div>
                  Реферальный код:{' '}
                  <strong className="font-mono text-purple-700">{modalPartner.referralCode}</strong>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  onOpenDocumentVault({
                    isOpen: true,
                    entityType: 'partner_application',
                    entityId: modalPartner.clientCode || modalPartner.id,
                    entityTitle: `Документы партнера ${modalPartner.name}`,
                    mode: 'general',
                  })
                }
                className="w-full py-2.5 px-4 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-xs flex items-center justify-center space-x-2 cursor-pointer"
              >
                <HardDrive className="w-4 h-4 text-indigo-600" />
                <span>Открыть документы партнера</span>
              </button>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPartnerActionMode('approve')}
                  className={`flex-1 py-1.5 rounded-xl font-bold border cursor-pointer ${
                    partnerActionMode === 'approve'
                      ? 'bg-purple-600 text-white border-purple-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200'
                  }`}
                >
                  Одобрить
                </button>
                <button
                  type="button"
                  onClick={() => setPartnerActionMode('request_docs')}
                  className={`flex-1 py-1.5 rounded-xl font-bold border cursor-pointer ${
                    partnerActionMode === 'request_docs'
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-slate-50 text-slate-700 border-slate-200'
                  }`}
                >
                  Запросить док-ты
                </button>
                <button
                  type="button"
                  onClick={() => setPartnerActionMode('reject')}
                  className={`flex-1 py-1.5 rounded-xl font-bold border cursor-pointer ${
                    partnerActionMode === 'reject'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200'
                  }`}
                >
                  Отклонить
                </button>
              </div>

              {partnerActionMode !== 'approve' && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {partnerActionMode === 'request_docs'
                      ? 'Какие реквизиты или свидетельства ИП/ООО запросить *:'
                      : 'Причина отказа в партнерской аккредитации *:'}
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={partnerActionNote}
                    onChange={(e) => setPartnerActionNote(e.target.value)}
                    placeholder="Введите комментарий комплаенс-службы..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none"
                  />
                </div>
              )}

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setModalPartner(null)}
                  className="px-4 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  className={`px-5 py-2 rounded-xl font-bold text-xs shadow-md cursor-pointer ${
                    partnerActionMode === 'approve'
                      ? 'bg-purple-600 hover:bg-purple-700 text-white'
                      : partnerActionMode === 'request_docs'
                      ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                      : 'bg-rose-600 hover:bg-rose-700 text-white'
                  }`}
                >
                  {partnerActionMode === 'approve'
                    ? '✓ Одобрить и активировать кабинет'
                    : partnerActionMode === 'request_docs'
                    ? 'Отправить запрос документов'
                    : 'Подтвердить отказ'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
