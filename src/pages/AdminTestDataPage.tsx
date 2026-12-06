import React, { useCallback, useEffect, useState } from 'react';
import {
  Trash2,
  RefreshCw,
  ShieldAlert,
  Users,
  MessageSquareOff,
  AlertTriangle,
  HardDrive,
  Building2,
  Briefcase,
  Loader2,
  CheckCircle2,
  Sparkles,
  X,
} from 'lucide-react';
import { AdminSidebar } from '../components/layout/AdminSidebar';
import { AdminHeader } from '../components/layout/AdminHeader';
import { useAuth } from '../context/AuthContext';
import { apiClient } from '../services/apiClient';
import { showErrorToast, showSuccessToast } from '../utils/globalToast';

type TestDataGroupKey =
  | 'accounts'
  | 'orphan_chats'
  | 'failed_jobs'
  | 's3_files'
  | 'lots'
  | 'deals'
  | 'all';

interface DeleteModalState {
  mode: 'single' | 'group';
  type?: string;
  id?: string;
  group?: TestDataGroupKey;
  title: string;
  subtitle: string;
}

export const AdminTestDataPage: React.FC = () => {
  const { user } = useAuth();
  const isOwner = Boolean(
    user &&
      (user.role === 'owner' ||
        user.activeRole === 'owner' ||
        user.roles?.includes('owner'))
  );

  const [loading, setLoading] = useState(true);
  const [inventory, setInventory] = useState<any>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [runningMaint, setRunningMaint] = useState(false);

  const [deleteModal, setDeleteModal] = useState<DeleteModalState | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const loadInventory = useCallback(async () => {
    if (!isOwner) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.admin.getTestData();
      setInventory(res);
    } catch (err: any) {
      const msg = showErrorToast(err, 'Не удалось загрузить реестр тестовых данных');
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [isOwner]);

  useEffect(() => {
    void loadInventory();
  }, [loadInventory]);

  const openSingleDeleteModal = (type: string, id: string, title: string, subtitle: string) => {
    setConfirmText('');
    setDeleteModal({ mode: 'single', type, id, title, subtitle });
  };

  const openGroupDeleteModal = (group: TestDataGroupKey, title: string, subtitle: string) => {
    setConfirmText('');
    setDeleteModal({ mode: 'group', group, title, subtitle });
  };

  const handleConfirmDelete = async () => {
    if (!deleteModal || confirmText !== 'DELETE') return;
    setDeleting(true);
    setErrorMsg(null);
    try {
      if (deleteModal.mode === 'single' && deleteModal.type && deleteModal.id) {
        const res = await apiClient.admin.deleteTestDataItem(deleteModal.type, deleteModal.id);
        const s3Total = res.deletedS3Count ?? ((res.lotFilesDeleted || 0) + (res.dealFilesDeleted || 0));
        const msg = `Удалено: DB ${res.deletedDbCount || 0}, S3 ${s3Total}`;
        setNotice(msg);
        showSuccessToast(msg);
      } else if (deleteModal.mode === 'group' && deleteModal.group) {
        const res = await apiClient.admin.bulkDeleteTestData({
          group: deleteModal.group,
          confirmation: 'DELETE',
        });
        const s3Total = res.deletedS3Count ?? ((res.lotFilesDeleted || 0) + (res.dealFilesDeleted || 0));
        const msg = `Массовое удаление завершено: записей ${res.deletedCount || 0}, DB ${res.deletedDbCount || 0}, S3 ${s3Total}`;
        setNotice(msg);
        showSuccessToast(msg);
      }
      setDeleteModal(null);
      setConfirmText('');
      await loadInventory();
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка при удалении тестовых данных');
      setErrorMsg(msg);
    } finally {
      setDeleting(false);
    }
  };

  const handleRunMaintenance = async () => {
    setRunningMaint(true);
    setErrorMsg(null);
    try {
      const res = await apiClient.admin.runTestDataMaintenance();
      const msg = `Фоновая очистка: удалено orphan-чатов ${res.prunedOrphanChatsCount || 0}, старых сбойных OCR (>30 дн.) ${res.prunedFailedOcrJobsCount || 0}, S3 ${res.deletedS3Count || 0}`;
      setNotice(msg);
      showSuccessToast(msg);
      await loadInventory();
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка фоновой очистки');
      setErrorMsg(msg);
    } finally {
      setRunningMaint(false);
    }
  };

  if (!isOwner) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-rose-200 rounded-2xl p-6 text-center space-y-3 shadow-sm">
          <ShieldAlert className="w-10 h-10 text-rose-600 mx-auto" />
          <h1 className="text-lg font-black text-slate-900">Доступ ограничен (Owner Only)</h1>
          <p className="text-xs text-slate-600">
            Управление и удаление тестовых данных доступно исключительно владельцу платформы.
          </p>
        </div>
      </div>
    );
  }

  const accounts: any[] = inventory?.accounts || [];
  const orphanChats: any[] = inventory?.orphanChats || [];
  const failedJobs: any[] = inventory?.failedJobs || [];
  const s3Files: any[] = inventory?.s3Files || [];
  const lots: any[] = inventory?.lots || [];
  const deals: any[] = inventory?.deals || [];
  const counts = inventory?.counts || {
    accounts: accounts.length,
    orphanChats: orphanChats.length,
    failedJobs: failedJobs.length,
    s3Files: s3Files.length,
    lots: lots.length,
    deals: deals.length,
    total: 0,
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col md:flex-row">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <AdminHeader
          title="Очистка тестовых данных (Test Data)"
          subtitle="Каскадное удаление записей с флагом is_test=true (YDB + S3 + Audit Log)"
        />

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-6">
          {/* Action Bar */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="space-y-0.5">
              <div className="flex items-center space-x-2">
                <ShieldAlert className="w-4 h-4 text-amber-600" />
                <span className="text-sm font-black text-slate-900">
                  Защита реальных данных активна
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Сервер блокирует удаление любых записей без <code className="font-mono text-slate-700">is_test: true</code>. Каждое удаление фиксируется в <code className="font-mono text-slate-700">audit_logs</code>.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadInventory()}
                disabled={loading}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Обновить</span>
              </button>

              <button
                type="button"
                onClick={handleRunMaintenance}
                disabled={runningMaint}
                className="px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
              >
                {runningMaint ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>Очистить orphan-чаты и OCR &gt;30 дн.</span>
              </button>

              {counts.total > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    openGroupDeleteModal(
                      'all',
                      'Удалить ВСЕ тестовые данные',
                      `Будет удалено записей: ${counts.total} (аккаунты, лоты, сделки, чаты, OCR-задачи и S3-файлы).`
                    )
                  }
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer shadow-xs"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Удалить всё ({counts.total})</span>
                </button>
              )}
            </div>
          </div>

          {notice && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-bold flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* KPI Summary */}
          <div translate="no" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Аккаунты', value: counts.accounts, icon: Users },
              { label: 'Orphan / Тест-чаты', value: counts.orphanChats, icon: MessageSquareOff },
              { label: 'OCR-задачи', value: counts.failedJobs, icon: AlertTriangle },
              { label: 'S3-файлы', value: counts.s3Files, icon: HardDrive },
              { label: 'Тест-лоты', value: counts.lots, icon: Building2 },
              { label: 'Тест-сделки', value: counts.deals, icon: Briefcase },
            ].map((kpi) => {
              const Icon = kpi.icon;
              return (
                <div key={kpi.label} className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1 shadow-2xs">
                  <div className="flex items-center justify-between text-slate-400">
                    <span className="text-xs font-bold uppercase">{kpi.label}</span>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="text-2xl font-black text-slate-900">{kpi.value}</div>
                </div>
              );
            })}
          </div>

          {loading ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-12 flex items-center justify-center text-xs text-slate-500 space-x-2">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
              <span>Сканирование тестовых записей в YDB и S3...</span>
            </div>
          ) : (
            <div className="space-y-6">
              {/* 1. Accounts */}
              <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                  <div className="flex items-center space-x-2">
                    <Users className="w-4 h-4 text-indigo-600" />
                    <h2 className="text-sm font-black text-slate-900">Тестовые аккаунты ({accounts.length})</h2>
                  </div>
                  {accounts.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        openGroupDeleteModal(
                          'accounts',
                          'Удалить все тестовые аккаунты',
                          `Будет удалено ${accounts.length} тестовых аккаунтов и связанные с ними заявки, чаты и файлы.`
                        )
                      }
                      className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center space-x-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Удалить группу</span>
                    </button>
                  )}
                </div>
                {accounts.length === 0 ? (
                  <p className="p-5 text-xs text-slate-400">Тестовых аккаунтов не найдено.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {accounts.map((acc) => (
                      <div key={acc.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">
                            {acc.name || acc.email || acc.id}{' '}
                            <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-mono">
                              {acc.role}
                            </span>
                          </div>
                          <div className="text-slate-500 font-mono truncate">
                            {acc.email} • {acc.id}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            openSingleDeleteModal(
                              'account',
                              acc.id,
                              `Удалить аккаунт ${acc.email || acc.id}`,
                              'Каскадно удалит профиль, заявки, чаты и тестовые объекты пользователя.'
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center space-x-1 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 2. Orphan & Test Chats */}
              <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                  <div className="flex items-center space-x-2">
                    <MessageSquareOff className="w-4 h-4 text-amber-600" />
                    <h2 className="text-sm font-black text-slate-900">Тестовые и Orphan чаты ({orphanChats.length})</h2>
                  </div>
                  {orphanChats.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        openGroupDeleteModal(
                          'orphan_chats',
                          'Удалить все тестовые чаты',
                          `Будет удалено ${orphanChats.length} сообщений из deal_messages и curator_messages.`
                        )
                      }
                      className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center space-x-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Удалить группу</span>
                    </button>
                  )}
                </div>
                {orphanChats.length === 0 ? (
                  <p className="p-5 text-xs text-slate-400">Тестовых и осиротевших сообщений чата не найдено.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {orphanChats.map((msg) => (
                      <div key={msg.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">
                            {msg.text || msg.message || '(без текста)'}
                            {msg.isOrphan && (
                              <span className="ml-2 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-xs">
                                ORPHAN
                              </span>
                            )}
                          </div>
                          <div className="text-slate-500 font-mono truncate">
                            {msg.sourceTable} • {msg.lotCode || msg.dealId || 'без лота'} • {msg.senderName || msg.senderId || msg.id}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            openSingleDeleteModal(
                              'chat',
                              msg.id,
                              `Удалить сообщение ${msg.id}`,
                              `Источник: ${msg.sourceTable}`
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center space-x-1 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 3. Failed & Test OCR Jobs */}
              <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                  <div className="flex items-center space-x-2">
                    <AlertTriangle className="w-4 h-4 text-rose-600" />
                    <h2 className="text-sm font-black text-slate-900">Сбойные и тестовые OCR-задачи ({failedJobs.length})</h2>
                  </div>
                  {failedJobs.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        openGroupDeleteModal(
                          'failed_jobs',
                          'Удалить все тестовые OCR-задачи',
                          `Будет удалено ${failedJobs.length} задач OCR и связанные расшифровки в S3.`
                        )
                      }
                      className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center space-x-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Удалить группу</span>
                    </button>
                  )}
                </div>
                {failedJobs.length === 0 ? (
                  <p className="p-5 text-xs text-slate-400">Тестовых OCR-задач не найдено.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {failedJobs.map((job) => (
                      <div key={job.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">
                            {job.id} • Лот #{job.lotCode || '—'}{' '}
                            <span
                              className={`ml-1 px-1.5 py-0.5 rounded font-mono ${
                                job.status === 'failed'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {job.status}
                            </span>
                          </div>
                          <div className="text-slate-500 truncate">
                            {job.errorMessage || job.objectKey || '—'} ({job.ageDays ?? 0} дн.)
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            openSingleDeleteModal(
                              'ocr_job',
                              job.id,
                              `Удалить OCR-задачу ${job.id}`,
                              'Удалит запись в ai_ocr_jobs, связанные анализы и S3-расшифровку.'
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center space-x-1 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 4. S3 Files */}
              <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                  <div className="flex items-center space-x-2">
                    <HardDrive className="w-4 h-4 text-sky-600" />
                    <h2 className="text-sm font-black text-slate-900">Тестовые файлы S3 ({s3Files.length})</h2>
                  </div>
                  {s3Files.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        openGroupDeleteModal(
                          's3_files',
                          'Удалить все тестовые файлы S3',
                          `Будет физически удалено ${s3Files.length} объектов из S3 и очищены ссылки в БД.`
                        )
                      }
                      className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center space-x-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Удалить группу</span>
                    </button>
                  )}
                </div>
                {s3Files.length === 0 ? (
                  <p className="p-5 text-xs text-slate-400">Тестовых файлов в S3 не найдено.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {s3Files.map((f) => (
                      <div key={f.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">{f.fileName}</div>
                          <div className="text-slate-500 font-mono truncate">
                            s3://{f.bucket}/{f.key}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            openSingleDeleteModal(
                              's3_file',
                              f.id,
                              `Удалить файл ${f.fileName}`,
                              `Удалит объект s3://${f.bucket}/${f.key} и ссылку в ${f.linkedType}.`
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center space-x-1 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 5. Test Lots & Deals (if present) */}
              {(lots.length > 0 || deals.length > 0) && (
                <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                  <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center space-x-2">
                      <Building2 className="w-4 h-4 text-emerald-600" />
                      <h2 className="text-sm font-black text-slate-900">
                        Тестовые лоты ({lots.length}) и сделки ({deals.length})
                      </h2>
                    </div>
                    <div className="flex items-center gap-2">
                      {lots.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            openGroupDeleteModal(
                              'lots',
                              'Удалить все тестовые лоты',
                              `Каскадно удалит ${lots.length} лотов, их сделки, чаты, документы и S3-префиксы.`
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center space-x-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить лоты</span>
                        </button>
                      )}
                      {deals.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            openGroupDeleteModal(
                              'deals',
                              'Удалить все тестовые сделки',
                              `Каскадно удалит ${deals.length} сделок, их чаты и документы.`
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center space-x-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить сделки</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {lots.map((l) => (
                      <div key={l.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">
                            Лот #{l.lotCode || l.id} — {l.complexName || l.lotTitle || 'Без названия'}
                          </div>
                          <div className="text-slate-500 font-mono truncate">{l.id}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            openSingleDeleteModal(
                              'lot',
                              l.id,
                              `Удалить лот #${l.lotCode || l.id}`,
                              'Полное каскадное удаление лота, сделок, чатов, документов и файлов S3.'
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center space-x-1 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить</span>
                        </button>
                      </div>
                    ))}
                    {deals.map((d) => (
                      <div key={d.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">
                            Сделка {d.dealId || d.id} — {d.complexName || d.lotTitle || 'Без названия'}
                          </div>
                          <div className="text-slate-500 font-mono truncate">{d.id}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            openSingleDeleteModal(
                              'deal',
                              d.id,
                              `Удалить сделку ${d.dealId || d.id}`,
                              'Удалит сделку, связанные чаты и документы.'
                            )
                          }
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center space-x-1 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Удалить</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Strict DELETE Confirmation Modal */}
      {deleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center space-x-2 text-rose-700">
                <ShieldAlert className="w-5 h-5 shrink-0" />
                <h3 className="text-base font-black text-slate-900">{deleteModal.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setDeleteModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">{deleteModal.subtitle}</p>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-800">
                Введите <code className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-mono">DELETE</code> для подтверждения:
              </label>
              <input
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="DELETE"
                autoFocus
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:border-rose-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteModal(null)}
                disabled={deleting}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting || confirmText !== 'DELETE'}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Подтвердить удаление</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
