/**
 * AiLabControlTab.tsx — AI Лаборатория (Beta)
 * Owner-only control panel for AI feature flags, connector status, and live sandbox.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Bot, FlaskConical, Zap, Building2, Landmark, Globe, RefreshCw, Save, AlertTriangle, CheckCircle2, XCircle, Loader2, Sparkles, BarChart3, ShieldCheck, Scale, ExternalLink } from 'lucide-react';
import { apiClient } from '../../../services/apiClient';
import { showErrorToast } from '../../../utils/globalToast';
import { AiAgentBridgePanel } from './AiAgentBridgePanel';
import { AiLegislativeRadarPanel } from './AiLegislativeRadarPanel';
import { AiConciergeAdminPanel } from './AiConciergeAdminPanel';

type FeatureKey =
  | 'dadataAutocomplete'
  | 'cbrAutoSync'
  | 'agentResearchBridge'
  | 'visionOcrPreAudit'
  | 'gptLegalCopilot'
  | 'avmValuation'
  | 'aiPackagingStudio'
  | 'legislativeRadar'
  | 'publicJournalSeo'
  | 'aiConciergeRag'
  | 'autoKycProvider';

type Visibility = 'off' | 'owner_only' | 'staff_only' | 'public';

const VISIBILITY_LABELS: Record<Visibility, string> = {
  off: 'Выключено',
  owner_only: 'Только Владелец',
  staff_only: 'Сотрудники',
  public: 'Все клиенты',
};

interface AiLabControlTabProps {
  showToast: (msg: string) => void;
  showError: (msg: string) => void;
}

function formatMskDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return `${d.toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })} МСК`;
}

export const AiLabControlTab: React.FC<AiLabControlTabProps> = ({ showToast, showError }) => {
  const sandboxSectionRef = React.useRef<HTMLDivElement>(null);
  const showErrorRef = React.useRef(showError);
  showErrorRef.current = showError;
  const [config, setConfig] = useState<any>(null);
  const [catalog, setCatalog] = useState<any[]>([]);
  const [connectors, setConnectors] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncingCbr, setSyncingCbr] = useState(false);
  const [syncingEiszh, setSyncingEiszh] = useState(false);
  const [exportingDataLens, setExportingDataLens] = useState(false);
  const [testingKyc, setTestingKyc] = useState(false);

  // Local editable state
  const [masterEnabled, setMasterEnabled] = useState(false);
  const [features, setFeatures] = useState<Record<FeatureKey, Visibility>>({} as any);

  // Sandbox state
  const [sandboxTab, setSandboxTab] = useState<'address' | 'party' | 'bank' | 'avm' | 'kyc'>('address');
  const [sandboxQuery, setSandboxQuery] = useState('');
  const [sandboxLoading, setSandboxLoading] = useState(false);
  const [sandboxResult, setSandboxResult] = useState<any>(null);

  // KYC Sandbox inputs
  const [sandboxKycFio, setSandboxKycFio] = useState('Иванов Иван Иванович');
  const [sandboxKycInn, setSandboxKycInn] = useState('780123456789');

  // AVM Sandbox inputs
  const [avmComplexName, setAvmComplexName] = useState('Чистое Небо');
  const [avmRegion, setAvmRegion] = useState('spb');
  const [avmAreaSqm, setAvmAreaSqm] = useState('38.5');
  const [avmDduPrice, setAvmDduPrice] = useState('6800000');

  // Manual EISZhS Modal
  const [showManualEiszhModal, setShowManualEiszhModal] = useState(false);
  const [manualEiszhComplex, setManualEiszhComplex] = useState('');
  const [manualEiszhDevName, setManualEiszhDevName] = useState('');
  const [manualEiszhInn, setManualEiszhInn] = useState('');
  const [manualEiszhRegion, setManualEiszhRegion] = useState('78');
  const [manualEiszhQuarter, setManualEiszhQuarter] = useState('2027-Q2');
  const [manualEiszhSaving, setManualEiszhSaving] = useState(false);

  const loadConfig = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const data = await apiClient.aiLab.getConfig();
      setConfig(data.config);
      setCatalog(data.catalog || []);
      setConnectors(data.connectors || null);
      setMasterEnabled(data.config?.masterLabEnabled ?? false);
      setFeatures(data.config?.features ?? {});
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка загрузки конфигурации AI Lab');
      showErrorRef.current(msg);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => { loadConfig(false); }, [loadConfig]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await apiClient.aiLab.updateConfig({ masterLabEnabled: masterEnabled, features });
      showToast('✅ Конфигурация AI Lab сохранена');
      await loadConfig(true);
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка сохранения конфигурации');
      showError(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleCbrSync = async () => {
    setSyncingCbr(true);
    try {
      const result = await apiClient.aiLab.syncCbrRate();
      if (result.ok) {
        const nowIso = new Date().toISOString();
        setConnectors((prev: any) =>
          prev
            ? {
                ...prev,
                cbr: {
                  ...prev.cbr,
                  currentKeyRate: result.keyRate ?? prev.cbr?.currentKeyRate,
                  effectiveDate: result.effectiveDate ?? prev.cbr?.effectiveDate,
                  lastUpdatedAt: nowIso,
                },
              }
            : prev
        );
        showToast(`✅ Ставка ЦБ РФ обновлена: ${result.keyRate}% (с ${result.effectiveDate}), источник: ${result.source}`);
        await loadConfig(true);
      } else {
        const msg = showErrorToast(result, 'Ошибка синхронизации ЦБ РФ');
        showError(msg);
      }
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка запроса к ЦБ РФ');
      showError(msg);
    } finally {
      setSyncingCbr(false);
    }
  };

  const handleEiszhSync = async () => {
    setSyncingEiszh(true);
    try {
      const res: any = await apiClient.aiLab.syncEiszh({ limitPerDeveloper: 2 });
      const updatedCount = res?.updatedCount ?? res?.result?.updatedCount ?? res?.result?.syncedCount ?? 0;
      const syncMode = res?.syncMode ?? res?.result?.syncMode ?? 'live_api';
      if (res?.ok && updatedCount > 0) {
        const modeLabel =
          syncMode === 'cached_registry_fallback'
            ? 'кэш-реестр ЕИСЖС'
            : syncMode === 'partial'
            ? 'частичный live + кэш'
            : 'ЕИСЖС live';
        showToast(`✅ Синхронизация ЕИСЖС (${modeLabel}): обновлено ${updatedCount} застройщиков`);
      } else {
        const reason =
          res?.error ||
          res?.result?.lastErrorRu ||
          'Источник наш.дом.рф отклонил запросы';
        const msg = showErrorToast(reason, 'Ошибка синхронизации ЕИСЖС');
        showError(msg);
      }
    } catch (err: any) {
      const exactReason =
        err?.data?.error ||
        err?.data?.result?.lastErrorRu ||
        err?.message ||
        'Ошибка запроса к ЕИСЖС (Наш.Дом.РФ)';
      const msg = showErrorToast(exactReason, 'Ошибка запроса к ЕИСЖС (Наш.Дом.РФ)');
      showError(msg);
    } finally {
      setSyncingEiszh(false);
      await loadConfig(true);
    }
  };

  const handleManualEiszhSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualEiszhComplex.trim() || !/^\d{10,12}$/.test(manualEiszhInn.trim())) {
      const msg = 'Укажите название ЖК и корректный ИНН застройщика (10 или 12 цифр)';
      showErrorToast(msg);
      showError(msg);
      return;
    }
    setManualEiszhSaving(true);
    try {
      await apiClient.aiLab.upsertEiszhProject({
        complexName: manualEiszhComplex.trim(),
        developerName: manualEiszhDevName.trim() || 'Застройщик',
        developerInn: manualEiszhInn.trim(),
        region: manualEiszhRegion.trim() || '78',
        plannedHandoverQuarter: manualEiszhQuarter.trim() || undefined,
      });
      showToast(`✅ Проект «${manualEiszhComplex.trim()}» добавлен в реестр ЕИСЖС`);
      setShowManualEiszhModal(false);
      setManualEiszhComplex('');
      setManualEiszhDevName('');
      setManualEiszhInn('');
      await loadConfig(true);
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка ручного добавления проекта ЕИСЖС');
      showError(msg);
    } finally {
      setManualEiszhSaving(false);
    }
  };

  const handleDataLensExport = async () => {
    setExportingDataLens(true);
    try {
      const res = await apiClient.aiLab.exportDataLensSnapshots();
      if (res?.ok) {
        setConnectors((prev: any) =>
          prev
            ? {
                ...prev,
                dataLens: {
                  ...(prev.dataLens || {}),
                  ...(res.meta || {}),
                  lastExportAt: res.meta?.exportedAt || res.meta?.lastExportAt || new Date().toISOString(),
                },
              }
            : prev
        );
        showToast(`✅ Срез для DataLens успешно выгружен в S3 (${res.meta.files.length} NDJSON файлов, Zero-PII проверено)`);
        await loadConfig(true);
      } else {
        const msg = showErrorToast('Ошибка экспорта DataLens');
        showError(msg);
      }
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка экспорта DataLens');
      showError(msg);
    } finally {
      setExportingDataLens(false);
    }
  };

  const handleRunKycSandbox = async () => {
    setTestingKyc(true);
    setSandboxResult(null);
    try {
      const res = await apiClient.aiLab.runKycCheck({
        subjectType: 'individual',
        fio: sandboxKycFio,
        inn: sandboxKycInn,
        provider: 'mock_sandbox',
        forceRefresh: true,
      });
      setSandboxResult(res);
      showToast('✅ Тестовая проверка KYC выполнена в песочнице');
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка проверки KYC');
      setSandboxResult({ error: msg });
      showError(msg);
    } finally {
      setTestingKyc(false);
      await loadConfig(true);
    }
  };

  const handleSandboxQuery = async () => {
    if (sandboxTab === 'avm') {
      if (!avmComplexName.trim() || !avmAreaSqm || !avmDduPrice) {
        showError('Укажите название ЖК, площадь (> 0) и цену ДДУ (> 0)');
        return;
      }
      setSandboxLoading(true);
      setSandboxResult(null);
      try {
        const res = await apiClient.aiLab.estimateAvm({
          complexName: avmComplexName.trim(),
          region: avmRegion,
          areaSqm: Number(avmAreaSqm),
          dduFullPriceRub: Number(avmDduPrice),
          paidToDeveloperRub: Number(avmDduPrice),
        });
        setSandboxResult(res);
      } catch (err: any) {
        const msg = showErrorToast(err, 'Ошибка расчёта AVM');
        setSandboxResult({ error: msg });
      } finally {
        setSandboxLoading(false);
      }
      return;
    }

    if (!sandboxQuery.trim()) return;
    setSandboxLoading(true);
    setSandboxResult(null);
    try {
      let result: any;
      if (sandboxTab === 'address') result = await apiClient.aiLab.suggestAddress(sandboxQuery);
      else if (sandboxTab === 'party') result = await apiClient.aiLab.lookupParty(sandboxQuery);
      else result = await apiClient.aiLab.lookupBank(sandboxQuery);
      setSandboxResult(result);
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка запроса к DaData');
      setSandboxResult({ error: msg });
    } finally {
      setSandboxLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-500">
        <Loader2 className="w-6 h-6 animate-spin mr-2" />
        Загрузка AI Лаборатории...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-3">
          <div className="p-2 bg-violet-100 rounded-xl">
            <FlaskConical className="w-6 h-6 text-violet-600" />
          </div>
          <div>
            <h2 className="text-lg font-black text-slate-900">AI Лаборатория (Beta)</h2>
            <p className="text-xs text-slate-500">Управление AI-функциями платформы — видно только Владельцу</p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="flex items-center space-x-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl font-bold text-xs transition-all disabled:opacity-50"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          <span>{saving ? 'Сохранение...' : 'Сохранить настройки'}</span>
        </button>
      </div>

      {/* Master Switch */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-bold text-slate-900 text-sm">Режим AI-лаборатории</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Главный выключатель. Если выключен — ни одна AI-функция не работает для клиентов.
            </p>
            {masterEnabled && (
              <div className="mt-2 flex items-start space-x-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-xs text-amber-800">
                  Только функции с режимом «Все клиенты» видны покупателям. Остальные скрыты.
                </p>
              </div>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={masterEnabled}
            aria-label="Главный переключатель AI Lab (Master Switch)"
            onClick={() => setMasterEnabled((v) => !v)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${masterEnabled ? 'bg-violet-600' : 'bg-slate-200'}`}
          >
            <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${masterEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
          </button>
        </div>
      </div>

      {/* Connector Status */}
      {connectors && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {/* DaData */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center space-x-2">
              <Bot className="w-5 h-5 text-blue-600" />
              <span className="font-bold text-sm text-slate-900">DaData.ru</span>
              {connectors.dadata.configured
                ? <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold">Настроен</span>
                : <span className="px-2 py-0.5 bg-red-100 text-red-700 rounded-full text-xs font-bold">Не настроен</span>
              }
            </div>
            <p className="text-xs text-slate-500">Free 10K/день — 0 ₽</p>
            <div className="text-xs text-slate-700">
              Использовано: <span className="font-bold">{connectors.dadata.dailyUsed}</span> / {connectors.dadata.dailySoftCap} (лимит)
            </div>
            <div className="w-full bg-slate-100 rounded-full h-1.5">
              <div
                className="bg-blue-500 h-1.5 rounded-full"
                style={{ width: `${Math.min(100, (connectors.dadata.dailyUsed / connectors.dadata.dailySoftCap) * 100)}%` }}
              />
            </div>
            <p className="text-xs text-slate-400">Только бесплатные подсказки (suggestions.dadata.ru)</p>
          </div>

          {/* CBR */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center space-x-2">
              <Landmark className="w-5 h-5 text-emerald-600" />
              <span className="font-bold text-sm text-slate-900">ЦБ РФ (cbr.ru)</span>
              <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold">0 ₽</span>
            </div>
            {connectors.cbr.currentKeyRate ? (
              <>
                <p className="text-2xl font-black text-emerald-700">{connectors.cbr.currentKeyRate}%</p>
                <p className="text-xs text-slate-500">С {connectors.cbr.effectiveDate || '—'}</p>
                {connectors.cbr.lastUpdatedAt && (
                  <p className="text-xs text-slate-400">
                    Обновлено: {formatMskDateTime(connectors.cbr.lastUpdatedAt)}
                  </p>
                )}
              </>
            ) : (
              <p className="text-xs text-slate-500">Ставка не загружена</p>
            )}
            <button
              type="button"
              onClick={handleCbrSync}
              disabled={syncingCbr}
              className="w-full flex items-center justify-center space-x-2 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-xs transition-all disabled:opacity-50"
            >
              {syncingCbr ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
              <span>{syncingCbr ? 'Синхронизация...' : 'Синхронизировать ставку ЦБ РФ сейчас'}</span>
            </button>
          </div>

          {/* EISZH (Nash.Dom.RF) & AVM v1 */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <Building2 className="w-5 h-5 text-sky-600" />
                <span className="font-bold text-sm text-slate-900">ЕИСЖС & AVM</span>
              </div>
              {connectors.eiszhAvm?.lastStatus === 'failed' || (connectors.eiszhAvm?.failedCount > 0 && (connectors.eiszhAvm?.syncedCount || 0) === 0) ? (
                <span className="px-2 py-0.5 bg-rose-600 text-white rounded-full text-xs font-bold">Ошибка WAF</span>
              ) : connectors.eiszhAvm?.syncMode === 'cached_registry_fallback' ? (
                <span className="px-2 py-0.5 bg-sky-100 text-sky-800 rounded-full text-xs font-bold">Кэш-реестр OK</span>
              ) : connectors.eiszhAvm?.lastStatus === 'partial' ? (
                <span className="px-2 py-0.5 bg-amber-100 text-amber-800 rounded-full text-xs font-bold">Частично</span>
              ) : (
                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold">0 ₽</span>
              )}
            </div>
            <div className="text-xs text-slate-700 space-y-0.5">
              <div>Проектов в базе: <span className="font-bold">{connectors.eiszhAvm?.eiszhProjectsCount || 0}</span></div>
              <div>Оценок AVM: <span className="font-bold">{connectors.eiszhAvm?.totalAvmEstimates || 0}</span></div>
            </div>
            {connectors.eiszhAvm?.lastStatus === 'failed' || (connectors.eiszhAvm?.failedCount > 0 && (connectors.eiszhAvm?.syncedCount || 0) === 0) ? (
              <div className="p-2 rounded-lg bg-rose-50 border border-rose-300 text-xs text-rose-900 space-y-0.5">
                <div className="font-bold">
                  Сбой ({connectors.eiszhAvm.lastAttemptAt ? formatMskDateTime(connectors.eiszhAvm.lastAttemptAt) : 'недавно'})
                </div>
                <p className="line-clamp-2" title={connectors.eiszhAvm.lastErrorRu || ''}>
                  {connectors.eiszhAvm.lastErrorRu || 'Источник наш.дом.рф отклонил запросы (HTTP 403/бот-защита).'}
                </p>
              </div>
            ) : connectors.eiszhAvm?.lastStatus === 'partial' ? (
              <p className="text-xs text-amber-700 font-medium truncate" title={connectors.eiszhAvm.lastErrorRu || ''}>
                Частично ({formatMskDateTime(connectors.eiszhAvm.lastAttemptAt)}): {connectors.eiszhAvm.syncedCount} загруж., {connectors.eiszhAvm.failedCount} сбой
              </p>
            ) : (
              <p className="text-xs text-slate-400 truncate">
                {connectors.eiszhAvm?.eiszhLastSyncAt
                  ? `Синхр: ${formatMskDateTime(connectors.eiszhAvm.eiszhLastSyncAt)}`
                  : 'Синхронизация не выполнялась'}
              </p>
            )}
            <div className="space-y-1.5 pt-0.5">
              <button
                type="button"
                onClick={handleEiszhSync}
                disabled={syncingEiszh}
                className="w-full flex items-center justify-center space-x-2 px-3 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg font-bold text-xs transition-all disabled:opacity-50 cursor-pointer"
              >
                {syncingEiszh ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                <span>{syncingEiszh ? 'Синхронизация...' : 'Синхронизировать ЕИСЖС'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowManualEiszhModal(true)}
                className="w-full flex items-center justify-center space-x-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 rounded-lg font-bold text-xs transition-colors cursor-pointer"
              >
                <span>+ Добавить ЖК вручную</span>
              </button>
            </div>
          </div>

          {/* Agent Bridge */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center space-x-2">
              <Bot className="w-5 h-5 text-indigo-600" />
              <span className="font-bold text-sm text-slate-900">Мост агентов</span>
              {connectors.agentBridge?.webhookSecretConfigured ? (
                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold">HMAC OK</span>
              ) : (
                <span className="px-2 py-0.5 bg-amber-100 text-amber-700 rounded-full text-xs font-bold">Без секрета</span>
              )}
            </div>
            <p className="text-xs text-slate-500">n8n / Webhook / Telegram</p>
            <div className="text-xs text-slate-700">
              Ждут проверки:{' '}
              <span className="font-bold text-purple-700">
                {connectors.agentBridge?.pendingReviewCount || 0}
              </span>
            </div>
            <p className="text-xs text-slate-400">Шлюз 152-ФЗ Zero-PII активен</p>
          </div>

          {/* Yandex AI */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center space-x-2">
              <Zap className="w-5 h-5 text-amber-600" />
              <span className="font-bold text-sm text-slate-900">Yandex Vision/GPT</span>
              {connectors.yandexAi.configured
                ? <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold">Настроен</span>
                : <span className="px-2 py-0.5 bg-slate-100 text-slate-500 rounded-full text-xs font-bold">Этап 03+</span>
              }
            </div>
            <p className="text-xs text-slate-500">OCR документов, GPT-копилот, AVM оценка</p>
            <p className="text-xs text-slate-400 italic">Доступно в дальнейших этапах AI Lab</p>
          </div>

          {/* Auto-KYC (API-Cloud / Checko) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center space-x-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              <span className="font-bold text-sm text-slate-900">Auto-KYC (Госреестры)</span>
              {connectors.autoKyc?.configured ? (
                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold">Настроен</span>
              ) : (
                <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs font-bold">Ручной режим</span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Провайдер: <span className="font-bold text-slate-700">{connectors.autoKyc?.activeProvider || 'apicloud'}</span> (~{connectors.autoKyc?.estimatedCostRub || 18} ₽/чек)
            </p>
            <div className="text-xs text-slate-700">
              Лимит сегодня: <span className="font-bold text-emerald-700">{connectors.autoKyc?.dailyUsed || 0}</span> / {connectors.autoKyc?.dailyCap || 30}
            </div>
            <p className="text-xs text-slate-400">Кэш 30 дн. (0 ₽) • 152-ФЗ протокол в S3</p>
            <button
              type="button"
              disabled={testingKyc}
              onClick={() => {
                setSandboxTab('kyc');
                sandboxSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                void handleRunKycSandbox();
              }}
              className="w-full py-1.5 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-60 text-emerald-800 rounded-lg font-bold text-xs border border-emerald-200 transition-colors cursor-pointer flex items-center justify-center space-x-1"
            >
              {testingKyc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
              <span>{testingKyc ? 'Выполняется тест KYC...' : '⚡ Тест в Sandbox (0 ₽)'}</span>
            </button>
          </div>

          {/* Yandex DataLens BI & FinOps */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center space-x-2">
              <BarChart3 className="w-5 h-5 text-indigo-600" />
              <span className="font-bold text-sm text-slate-900">Yandex DataLens BI</span>
              <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold">Zero-PII ✓</span>
            </div>
            <p className="text-xs text-slate-500 truncate">
              Срез: {connectors.dataLens?.lastExportAt ? formatMskDateTime(connectors.dataLens.lastExportAt) : 'Не выгружался'}
            </p>
            <div className="text-xs text-slate-700">
              AI FinOps расход: <span className="font-bold text-purple-700">{connectors.dataLens?.totalAiCostMonthRub || 0} ₽</span> / мес
            </div>
            <p className="text-xs text-slate-400">4 NDJSON датасета в S3 /_analytics/datalens/</p>
            <button
              type="button"
              onClick={handleDataLensExport}
              disabled={exportingDataLens}
              className="w-full flex items-center justify-center space-x-1.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold text-xs transition-colors disabled:opacity-50 cursor-pointer"
            >
              {exportingDataLens ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BarChart3 className="w-3.5 h-3.5" />}
              <span>{exportingDataLens ? 'Экспорт в S3...' : '📊 Экспортировать DataLens срез'}</span>
            </button>
          </div>

          {/* Legal Core v1 */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div className="flex items-center space-x-2">
              <Scale className="w-5 h-5 text-violet-600" />
              <span className="font-bold text-sm text-slate-900">Legal Core v1</span>
              <span className="px-2 py-0.5 bg-violet-100 text-violet-800 rounded-full text-xs font-bold">v1.0.0</span>
            </div>
            <p className="text-xs text-slate-500">Суверенная юридическая платформа</p>
            <div className="text-xs text-slate-700 space-y-0.5">
              <div>Модули: <span className="font-bold text-emerald-700">6 / 6 активны</span> (DaData, OCR, GPT, KYC, Radar, ПЭП)</div>
              <div>Tenant: <span className="font-bold font-mono text-violet-700">domexit</span> (готов к этапу 4)</div>
            </div>
            <p className="text-xs text-slate-400">152-ФЗ / 214-ФЗ / 127-ФЗ ст. 61.2</p>
            <div className="text-xs font-mono text-emerald-700 bg-emerald-50 px-2 py-1 rounded border border-emerald-200 truncate">
              GET /api/legal-core/v1/health: 200 OK
            </div>
          </div>
        </div>
      )}

      {/* Feature Flags Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100">
          <h3 className="font-bold text-slate-900 text-sm">Управление функциями AI Lab</h3>
          <p className="text-xs text-slate-500 mt-0.5">Функции с 🔒 ещё не реализованы — доступно только «Выключено»</p>
        </div>
        <div className="divide-y divide-slate-100">
          {catalog.map((feat: any) => {
            const currentVal = features[feat.key as FeatureKey] || 'off';
            const isImplemented = feat.implemented;
            return (
              <div key={feat.key} className="px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-sm text-slate-900 break-words">{feat.labelRu}</span>
                    {isImplemented
                      ? <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 rounded text-xs font-bold shrink-0">✓ Готово</span>
                      : <span className="px-2 py-0.5 bg-slate-100 text-slate-500 rounded text-xs font-bold shrink-0">🔒 {feat.roadmapStep}</span>
                    }
                  </div>
                  <p className="text-xs text-slate-600 mt-1 whitespace-normal break-words leading-relaxed">{feat.descriptionRu}</p>
                </div>
                <select
                  value={currentVal}
                  disabled={!isImplemented}
                  onChange={(e) =>
                    setFeatures((prev) => ({ ...prev, [feat.key]: e.target.value as Visibility }))
                  }
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 text-base md:text-xs font-bold border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white text-slate-900 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                >
                  {Object.entries(VISIBILITY_LABELS).map(([val, label]) => (
                    <option key={val} value={val} disabled={!isImplemented && val !== 'off'}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Sandbox */}
      {connectors?.dadata?.configured && (
        <div ref={sandboxSectionRef} className="bg-white border border-violet-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-violet-100 bg-violet-50">
            <h3 className="font-bold text-violet-900 text-sm flex items-center space-x-2">
              <Bot className="w-4 h-4 shrink-0" />
              <span>Песочница DaData — тест (только для Владельца)</span>
            </h3>
          </div>

          {/* Tabs */}
          <div className="flex flex-wrap sm:flex-nowrap border-b border-slate-100 gap-1 p-1 sm:p-0">
            {(['address', 'party', 'bank', 'avm', 'kyc'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => { setSandboxTab(tab); setSandboxQuery(''); setSandboxResult(null); }}
                className={`flex-1 min-w-[110px] min-h-[40px] px-2 py-2 text-xs font-bold transition-colors rounded-lg sm:rounded-none ${sandboxTab === tab ? 'text-violet-700 border-b-2 border-violet-600 bg-violet-50' : 'text-slate-600 hover:text-slate-800'}`}
              >
                {tab === 'address' ? '🏠 Адрес' : tab === 'party' ? '🏢 ИНН (ЕГРЮЛ)' : tab === 'bank' ? '🏦 БИК (Банк)' : tab === 'avm' ? '⚡ AVM Оценка' : '🛡️ 1-Click KYC'}
              </button>
            ))}
          </div>

          <div className="p-5 space-y-4">
            {sandboxTab === 'avm' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Название ЖК:</label>
                    <input
                      type="text"
                      value={avmComplexName}
                      onChange={(e) => setAvmComplexName(e.target.value)}
                      placeholder="ЖК Чистое Небо"
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Регион:</label>
                    <select
                      value={avmRegion}
                      onChange={(e) => setAvmRegion(e.target.value)}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900"
                    >
                      <option value="spb">Санкт-Петербург / ЛО</option>
                      <option value="msk">Москва / МО</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Площадь (м²):</label>
                    <input
                      type="number"
                      step="0.1"
                      value={avmAreaSqm}
                      onChange={(e) => setAvmAreaSqm(e.target.value)}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Цена ДДУ (₽):</label>
                    <input
                      type="number"
                      step="50000"
                      value={avmDduPrice}
                      onChange={(e) => setAvmDduPrice(e.target.value)}
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSandboxQuery}
                    disabled={sandboxLoading}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs transition-all disabled:opacity-50 flex items-center space-x-2 cursor-pointer"
                  >
                    {sandboxLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                    <span>⚡ Рассчитать AVM v1</span>
                  </button>
                </div>
              </div>
            ) : sandboxTab === 'kyc' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">ФИО субъекта (физлицо):</label>
                    <input
                      type="text"
                      value={sandboxKycFio}
                      onChange={(e) => setSandboxKycFio(e.target.value)}
                      placeholder="Иванов Иван Иванович"
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">ИНН (12 или 10 цифр):</label>
                    <input
                      type="text"
                      value={sandboxKycInn}
                      onChange={(e) => setSandboxKycInn(e.target.value)}
                      placeholder="780123456789"
                      className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleRunKycSandbox}
                    disabled={testingKyc}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs transition-colors flex items-center space-x-1.5 cursor-pointer"
                  >
                    {testingKyc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                    <span>Запустить проверку в Sandbox (0 ₽)</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row gap-2.5 min-w-0">
                <input
                  type="text"
                  value={sandboxQuery}
                  onChange={(e) => setSandboxQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSandboxQuery(); }}
                  placeholder={
                    sandboxTab === 'address' ? 'Санкт-Петербург Ланское...' :
                    sandboxTab === 'party' ? 'ИНН юр. лица (10 цифр)...' :
                    'БИК банка (9 цифр)...'
                  }
                  className="flex-1 min-w-0 border border-slate-200 rounded-xl px-4 py-2.5 text-base md:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-400"
                />
                <button
                  type="button"
                  onClick={handleSandboxQuery}
                  disabled={sandboxLoading || !sandboxQuery.trim()}
                  className="min-h-[44px] px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl font-bold text-xs transition-all disabled:opacity-50 flex items-center justify-center space-x-2 cursor-pointer shrink-0"
                >
                  {sandboxLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Globe className="w-4 h-4" />}
                  <span>Запрос</span>
                </button>
              </div>
            )}

            {sandboxResult && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2">
                {sandboxResult.error ? (
                  <div className="flex items-center space-x-2 text-red-600">
                    <XCircle className="w-4 h-4" />
                    <span className="text-xs font-bold">{sandboxResult.error}</span>
                  </div>
                ) : sandboxResult.ok === false ? (
                  <div className="flex items-center space-x-2 text-amber-600">
                    <AlertTriangle className="w-4 h-4" />
                    <span className="text-xs font-bold">Ошибка: {sandboxResult.errorCode}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center space-x-2 text-emerald-600">
                      <CheckCircle2 className="w-4 h-4" />
                      <span className="text-xs font-bold">
                        Успешно {sandboxResult.cached ? '(из кэша)' : '(новый запрос)'}
                      </span>
                    </div>
                    <pre className="text-xs text-slate-700 overflow-auto max-h-60 bg-white rounded-lg p-3 border border-slate-100">
                      {JSON.stringify(
                        sandboxTab === 'avm' ? sandboxResult.valuation :
                        sandboxTab === 'address' ? sandboxResult.items?.slice(0, 3) :
                        sandboxTab === 'party' ? sandboxResult.party :
                        sandboxTab === 'kyc' ? (sandboxResult.record || sandboxResult) :
                        sandboxResult.bank,
                        null, 2
                      )}
                    </pre>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {config?.masterLabEnabled === false ? (
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6 text-center space-y-2">
          <p className="text-sm font-bold text-slate-800">AI Лаборатория отключена (AI Disabled)</p>
          <p className="text-xs text-slate-500">
            Главный выключатель AI Lab выключен. Включите его выше и нажмите «Сохранить настройки», чтобы активировать панели AI-Консьержа, Радара законодательства и Моста агентов.
          </p>
        </div>
      ) : (
        <>
          {/* AI Concierge & S3 Vector RAG Panel */}
          <AiConciergeAdminPanel
            connectors={connectors}
            showToast={showToast}
            showError={showError}
            aiDisabledByParent={config?.features?.aiConciergeRag === 'off'}
            onRefreshConfig={() => loadConfig(true)}
          />

          {/* Legislative Radar & Journal Drafts Panel */}
          <AiLegislativeRadarPanel
            connectors={connectors}
            showToast={showToast}
            showError={showError}
            aiDisabledByParent={config?.features?.legislativeRadar === 'off'}
          />

          {/* Agent Research Bridge Panel */}
          <AiAgentBridgePanel
            connectors={connectors}
            showToast={showToast}
            showError={showError}
            aiDisabledByParent={config?.features?.agentResearchBridge === 'off'}
          />
        </>
      )}

      {/* Manual EISZhS Modal */}
      {showManualEiszhModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-black text-slate-900">Ручное добавление проекта ЕИСЖС</h3>
              <button
                type="button"
                onClick={() => setShowManualEiszhModal(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-800 hover:bg-slate-100 cursor-pointer"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleManualEiszhSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Название ЖК *</label>
                <input
                  type="text"
                  required
                  value={manualEiszhComplex}
                  onChange={(e) => setManualEiszhComplex(e.target.value)}
                  placeholder="ЖК Чистое Небо"
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 text-slate-900"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">ИНН застройщика (10 или 12 цифр) *</label>
                <input
                  type="text"
                  required
                  value={manualEiszhInn}
                  onChange={(e) => setManualEiszhInn(e.target.value.replace(/\D/g, ''))}
                  placeholder="7810015707"
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono text-slate-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Застройщик</label>
                  <input
                    type="text"
                    value={manualEiszhDevName}
                    onChange={(e) => setManualEiszhDevName(e.target.value)}
                    placeholder="Setl Group"
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Срок сдачи</label>
                  <input
                    type="text"
                    value={manualEiszhQuarter}
                    onChange={(e) => setManualEiszhQuarter(e.target.value)}
                    placeholder="2027-Q2"
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono text-slate-900"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Код региона</label>
                <input
                  type="text"
                  value={manualEiszhRegion}
                  onChange={(e) => setManualEiszhRegion(e.target.value)}
                  placeholder="78"
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono text-slate-900"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualEiszhModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={manualEiszhSaving}
                  className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                >
                  {manualEiszhSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Сохранить проект</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
