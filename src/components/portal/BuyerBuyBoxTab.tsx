import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  Sliders,
  Sparkles,
  ShieldCheck,
  CheckCircle2,
  Clock,
  ArrowRight,
  AlertCircle,
  Building2,
  MapPin,
  TrendingDown,
  FileCheck,
  Save,
  Check,
  Lock,
  Layers,
  Award,
  UploadCloud,
  HelpCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { formatRubles } from '../../utils/formatters';
import { sanitizeDigitsOnly } from '../../utils/validators';
import { useLanguage } from '../../i18n/LanguageContext';
import { BuyerBuyBox, BuyBoxTier, BuyBoxPaymentMethod, BuyerApplication, TierVerificationRequest } from '../../types';
import { RUSSIAN_REGIONS } from '../../data/russianGeography';
import { PepSignatureModal } from '../legal/PepSignatureModal';
import { GoldUpgradeModal } from './GoldUpgradeModal';

export interface BuyerBuyBoxTabProps {
  user: any;
  onOpenAuthModal?: () => void;
}

const DEFAULT_BUY_BOX: Partial<BuyerBuyBox> = {
  active: true,
  cities: ['spb'],
  districts: [],
  complexNames: [],
  dealTracks: ['ddu_cession'],
  rooms: ['1-room', '2-room'],
  maxBudgetRub: 16000000,
  minDiscountPercent: 10,
  paymentMethod: 'cash_100',
  preferredBanks: [],
  goal: 'living',
  readinessHours: 24,
  tier: 'silver',
  reliabilityScore: 100,
  noShowCount: 0,
  completedViewingsCount: 0,
};

export const BuyerBuyBoxTab: React.FC<BuyerBuyBoxTabProps> = ({ user }) => {
  const { language } = useLanguage();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [buyBox, setBuyBox] = useState<Partial<BuyerBuyBox>>(DEFAULT_BUY_BOX);
  const [tier, setTier] = useState<BuyBoxTier>('silver');
  const [matches, setMatches] = useState<any[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // NDA modal state
  const [ndaModalOpen, setNdaModalOpen] = useState(false);
  const [selectedLotForNda, setSelectedLotForNda] = useState<string>('');

  // Tier Verification (Gold Request) state
  const [tierModalOpen, setTierModalOpen] = useState(false);
  const [currentTierRequest, setCurrentTierRequest] = useState<TierVerificationRequest | null>(null);
  const [showRulesGuide, setShowRulesGuide] = useState(false);

  // Active Applications / Queue Status
  const [applications, setApplications] = useState<BuyerApplication[]>([]);

  const loadBuyBoxAndMatches = async () => {
    setLoading(true);
    try {
      const [bbRes, matchesRes, appsRes, tierReqsRes] = await Promise.allSettled([
        apiClient.matching.getMyBuyBox(),
        apiClient.matching.getMyMatches({ limit: 10 }),
        apiClient.matching.getMyApplications(),
        apiClient.tierVerification.getMyRequests(),
      ]);

      let resolvedTier: BuyBoxTier = (user?.buyerTier as BuyBoxTier) || 'silver';

      if (bbRes.status === 'fulfilled' && bbRes.value.ok) {
        if (bbRes.value.buyBox) {
          setBuyBox(bbRes.value.buyBox);
          if (bbRes.value.buyBox.tier) resolvedTier = bbRes.value.buyBox.tier;
        }
        if (bbRes.value.tier) {
          resolvedTier = bbRes.value.tier;
        }
      }

      if (matchesRes.status === 'fulfilled' && matchesRes.value.ok) {
        setMatches(matchesRes.value.matches || []);
        setTotalMatches(matchesRes.value.totalMatches || 0);
        if (matchesRes.value.buyBoxTier) {
          resolvedTier = matchesRes.value.buyBoxTier;
        } else if (matchesRes.value.tier) {
          resolvedTier = matchesRes.value.tier;
        }
      }

      if (appsRes.status === 'fulfilled' && appsRes.value.ok) {
        setApplications(appsRes.value.activeApplications || []);
        if (appsRes.value.tier) {
          resolvedTier = appsRes.value.tier;
        }
      }

      if (tierReqsRes.status === 'fulfilled' && tierReqsRes.value.ok) {
        const currentReq = tierReqsRes.value.currentRequest || null;
        const reqList = (tierReqsRes.value as any).requests || [];
        const hasApprovedReq =
          currentReq?.status === 'approved' ||
          reqList.some((r: any) => r.status === 'approved');
        setCurrentTierRequest(currentReq);
        if (resolvedTier === 'gold' && !hasApprovedReq) {
          resolvedTier = 'silver';
        }
      } else if (resolvedTier === 'gold') {
        resolvedTier = 'silver';
      }

      setTier(resolvedTier);
    } catch (err: any) {
      console.warn('[BuyerBuyBoxTab] Non-fatal load error:', err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBuyBoxAndMatches();
  }, [user?.id]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSaveSuccess(false);

    try {
      const res = await apiClient.matching.saveMyBuyBox(buyBox);
      if (res.ok) {
        setBuyBox(res.buyBox);
        setTier(res.tier);
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 5000);
        // Refresh matches with updated parameters
        const matchesRes = await apiClient.matching.getMyMatches({ limit: 10 });
        if (matchesRes.ok) {
          setMatches(matchesRes.matches || []);
          setTotalMatches(matchesRes.totalMatches || 0);
        }
      }
    } catch (err: any) {
      setSaveError(err.message || 'Не удалось сохранить параметры Buy-Box');
    } finally {
      setSaving(false);
    }
  };

  const toggleCity = (cityCode: string) => {
    setBuyBox((prev) => {
      const current = prev.cities || [];
      const updated = current.includes(cityCode)
        ? current.filter((c) => c !== cityCode)
        : [...current, cityCode];
      return { ...prev, cities: updated.length ? updated : ['spb'] };
    });
  };

  const toggleDealTrack = (track: 'ddu_cession' | 'secondary_dkp') => {
    setBuyBox((prev) => {
      const current = prev.dealTracks || [];
      const updated = current.includes(track)
        ? current.filter((t) => t !== track)
        : [...current, track];
      return { ...prev, dealTracks: updated.length ? updated : ['ddu_cession'] };
    });
  };

  const toggleRoom = (roomCode: string) => {
    setBuyBox((prev) => {
      const current = prev.rooms || [];
      const updated = current.includes(roomCode)
        ? current.filter((r) => r !== roomCode)
        : [...current, roomCode];
      return { ...prev, rooms: updated.length ? updated : ['1-room'] };
    });
  };

  if (loading) {
    return (
      <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center shadow-xs">
        <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        <p className="text-xs text-slate-500 font-bold">Загрузка вашего инвестиционного профиля Buy-Box...</p>
      </div>
    );
  }

  const priority1App = applications.find((a) => a.queueStatus === 'priority_1');
  const reserveApps = applications.filter((a) => a.queueStatus?.startsWith('reserve') || a.queueStatus === 'waitlist');

  return (
    <div className="space-y-8 animate-fade-in">
      {/* 1. Header & Verification Tier Banner */}
      <div className="bg-gradient-to-r from-emerald-50 via-white to-teal-50 rounded-3xl p-6 sm:p-8 text-slate-900 shadow-xs border-2 border-emerald-200/80 flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="space-y-2 max-w-2xl">
          <div className="flex items-center space-x-2">
            <span className="px-3 py-1 rounded-full bg-emerald-100/80 text-emerald-800 border border-emerald-300/60 text-xs font-bold uppercase tracking-wider flex items-center space-x-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
              <span>ДЕТЕРМИНИРОВАННЫЙ BUY-BOX & ОЧЕРЕДЬ</span>
            </span>
            <span
              className={`px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider border ${
                tier === 'gold'
                  ? 'bg-amber-100 text-amber-900 border-amber-300'
                  : tier === 'bronze'
                  ? 'bg-orange-100 text-orange-900 border-orange-300'
                  : 'bg-slate-100 text-slate-800 border-slate-300'
              }`}
            >
              {tier === 'gold' ? '🥇 РАНГ GOLD' : tier === 'bronze' ? '🥉 РАНГ BRONZE' : '🥈 РАНГ SILVER'}
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900">
            Инвестиционные критерии подбора и статус в тактовых дропах
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            {tier === 'gold'
              ? 'Вам открыт эксклюзивный ранний доступ 24 часа ко всем закрытым дропам с максимальным дисконтом.'
              : 'Для перехода в ранг Gold подтвердите наличие 100% собственных средств или одобренной ипотеки у куратора.'}
          </p>
        </div>

        {/* Reliability Score Meter */}
        <div className="bg-white/90 backdrop-blur-md rounded-2xl p-4 sm:p-5 border border-emerald-200/80 shadow-xs flex flex-col items-center justify-center text-center shrink-0 min-w-[200px]">
          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block mb-1">
            РЕЙТИНГ НАДЕЖНОСТИ (SLA)
          </span>
          <div className="text-3xl font-black text-emerald-600 font-mono">
            {buyBox.reliabilityScore ?? 100}/100
          </div>
          <span className="text-xs text-slate-500 mt-1">
            {(buyBox.noShowCount || 0) > 0 ? (
              <span className="text-amber-700 font-bold">
                ⚠️ Штраф за неявку: -{buyBox.noShowCount! * 15} баллов
              </span>
            ) : (
              '100% соблюдение обязательств'
            )}
          </span>
        </div>
      </div>

      {/* 1b. TIER STATUS & GOLD UPGRADE WORKFLOW BANNER */}
      {tier === 'gold' ? (
        <div className="p-4 sm:p-5 rounded-3xl bg-amber-50/80 border-2 border-amber-300 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500 text-slate-950 flex items-center justify-center shrink-0 font-black text-lg">
              🥇
            </div>
            <div>
              <div className="text-sm font-black text-amber-950 flex items-center space-x-2">
                <span>Инвестиционный статус Gold подтвержден ✓</span>
              </div>
              <p className="text-xs text-amber-900/80 mt-0.5">
                Вам открыт эксклюзивный доступ к закрытым лотам в первые 24 часа (Стадия P1) с максимальным инвестиционным дисконтом.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowRulesGuide(!showRulesGuide)}
            className="min-h-[44px] inline-flex items-center text-xs font-bold text-amber-900 hover:text-amber-950 underline underline-offset-4 cursor-pointer shrink-0 self-start sm:self-auto"
          >
            {showRulesGuide ? 'Скрыть регламент' : 'Правила рангов и SLA'}
          </button>
        </div>
      ) : currentTierRequest?.status === 'pending' ? (
        <div className="p-5 rounded-3xl bg-indigo-50/80 border-2 border-indigo-200 text-indigo-950 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 font-bold">
              <Clock className="w-5 h-5 animate-pulse" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-black text-indigo-950">
                Заявка на статус Gold находится на рассмотрении у куратора
              </div>
              <p className="text-xs text-indigo-900/80 leading-relaxed">
                Заявленный бюджет: <strong>{currentTierRequest.declaredBudgetRub?.toLocaleString('ru-RU')} ₽</strong> •
                Документ: <strong>{currentTierRequest.documentName}</strong> ({currentTierRequest.proofType === 'cash_100_statement' ? '100% средств' : 'Одобрение ипотеки'}).
                Куратор проверяет подлинность документов. Решение принимается обычно в течение нескольких часов.
              </p>
            </div>
          </div>
          <span className="px-3 py-1.5 rounded-xl bg-indigo-100 text-indigo-900 font-bold text-xs shrink-0 self-start sm:self-auto">
            Ожидает решения
          </span>
        </div>
      ) : currentTierRequest?.status === 'rejected' ? (
        <div className="p-5 rounded-3xl bg-red-50 border-2 border-red-200 text-red-950 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-red-100 text-red-700 flex items-center justify-center shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-black text-red-950">
                Заявка на получение статуса Gold была отклонена
              </div>
              <p className="text-xs text-red-900/80 leading-relaxed">
                <strong>Причина куратора:</strong> <i>{currentTierRequest.reviewNote || 'Предоставленные документы не подтверждают заявленный объем ликвидности'}</i>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTierModalOpen(true)}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs shadow-xs transition-all flex items-center space-x-1.5 cursor-pointer shrink-0 self-start sm:self-auto"
          >
            <UploadCloud className="w-4 h-4" />
            <span>Подать заявку повторно</span>
          </button>
        </div>
      ) : (
        <div className="p-5 rounded-3xl bg-gradient-to-r from-amber-50/90 via-white to-amber-50/50 border-2 border-amber-200 text-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0 font-black">
              🥇
            </div>
            <div>
              <div className="text-sm font-black text-slate-900">
                Желаете получать лоты раньше всех? Подайте заявку на статус Gold
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Загрузите выписку 100% средств или одобрение ипотеки для открытия закрытой стадии P1 (24 часа до публичной премьеры).
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-2 shrink-0 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setShowRulesGuide(!showRulesGuide)}
              className="min-h-[44px] px-3 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold text-xs transition-colors cursor-pointer"
            >
              {language === 'ru' ? 'Регламент' : 'Rules'}
            </button>
            <button
              type="button"
              onClick={() => setTierModalOpen(true)}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs shadow-xs transition-all flex items-center space-x-1.5 cursor-pointer"
            >
              <Award className="w-4 h-4" />
              <span>{language === 'ru' ? 'Подать заявку на Gold' : 'Apply for Gold'}</span>
            </button>
          </div>
        </div>
      )}

      {/* 1c. EDUCATIONAL & GOVERNANCE GUIDE (RULES FOR BRONZE / SILVER / GOLD & SLA) */}
      {showRulesGuide && (
        <div className="bg-slate-50 rounded-3xl p-6 border border-slate-200 text-slate-900 space-y-4 shadow-inner animate-fade-in">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <div className="flex items-center space-x-2">
              <ShieldCheck className="w-5 h-5 text-indigo-600" />
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                РЕГЛАМЕНТ РАНЖИРОВАНИЯ И СИСТЕМА НАДЕЖНОСТИ (SLA)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowRulesGuide(false)}
              className="text-xs text-slate-400 hover:text-slate-600 font-bold cursor-pointer"
            >
              Закрыть
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Bronze */}
            <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-2">
              <div className="flex items-center space-x-1.5 text-xs font-black text-orange-950">
                <span>🥉 Ранг Bronze (Базовый)</span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Доступ к объектам после завершения закрытых дропов и публикации в общем каталоге. Оплата стандартной ипотекой без предварительного подтверждения собственных средств.
              </p>
            </div>

            {/* Silver */}
            <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-2">
              <div className="flex items-center space-x-1.5 text-xs font-black text-slate-800">
                <span>🥈 Ранг Silver (Стандарт)</span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Доступ к дропам через 24 часа после старта (Стадия P2). Присваивается автоматически при заполнении параметров Buy-Box и указании готовности к сделке.
              </p>
            </div>

            {/* Gold */}
            <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-300 space-y-2">
              <div className="flex items-center space-x-1.5 text-xs font-black text-amber-950">
                <span>🥇 Ранг Gold (Институциональный)</span>
              </div>
              <p className="text-xs text-amber-900/90 leading-relaxed">
                Эксклюзивный доступ в первые 24 часа (Стадия P1) к самым доходным срочным лотам. Присваивается только после проверки выписки 100% средств или одобрения банка куратором.
              </p>
            </div>
          </div>

          {/* SLA Rules Box */}
          <div className="p-4 rounded-2xl bg-indigo-50/70 border border-indigo-200 text-indigo-950 space-y-1.5 text-xs leading-relaxed">
            <div className="font-bold flex items-center space-x-1.5 text-indigo-900">
              <Clock className="w-4 h-4 text-indigo-600" />
              <span>Динамический рейтинг надежности SLA (0–100 баллов):</span>
            </div>
            <p className="text-xs text-indigo-900/80">
              Каждый инвестор начинает со 100 баллов надежности. Если инвестор подтвердил дату показа и не явился на просмотр без предупреждения — начисляется штраф <strong>-15 баллов</strong>.
              За каждый успешно проведенный просмотр или подтвержденный шаг сделки рейтинг восстанавливается: <strong>+5 баллов</strong> (до максимума 100). Высокий SLA гарантирует первенство в очереди распределения лотов.
            </p>
          </div>
        </div>
      )}

      {/* 2. PRIORITY #1 BANNER (If Buyer is #1 for any lot) */}
      {priority1App && (
        <div className="bg-gradient-to-r from-amber-500 via-amber-600 to-amber-500 rounded-3xl p-6 text-slate-950 shadow-xl border-2 border-amber-300 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-slate-950 text-amber-300 font-black text-xs">
              <Award className="w-4 h-4" />
              <span>ВЫ ВЫБРАНЫ КАНДИДАТОМ №1 (ПРИОРИТЕТ)</span>
            </div>
            <h3 className="text-lg font-black tracking-tight">
              Лот #{priority1App.lotCode} готов к согласованию просмотра и внесению задатка!
            </h3>
            <p className="text-xs font-semibold text-slate-900/90">
              Дедлайн просмотра: <strong>24 часа</strong> • Дедлайн депозита: <strong>48 часов</strong>.
              Подпишите акт осмотра и соглашение о конфиденциальности ПЭП 63-ФЗ:
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedLotForNda(priority1App.lotCode);
              setNdaModalOpen(true);
            }}
            className="min-h-[44px] px-5 py-3 rounded-2xl bg-slate-950 hover:bg-slate-900 text-white font-black text-xs shadow-md transition-all flex items-center space-x-2 shrink-0 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Подписать ПЭП NDA (63-ФЗ)</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 3. RESERVE QUEUE STATUS (If buyer has applications in reserve) */}
      {reserveApps.length > 0 && !priority1App && (
        <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-3 shadow-xs">
          <div className="flex items-center space-x-2 text-indigo-700 font-bold text-xs">
            <Clock className="w-4 h-4" />
            <span>ВАШЕ МЕСТО В ОЧЕРЕДИ ЗАКРЫТЫХ ДРОПОВ</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {reserveApps.map((app) => (
              <div
                key={app.id}
                className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between"
              >
                <div>
                  <span className="font-bold text-xs text-slate-900 block">
                    Лот #{app.lotCode}
                  </span>
                  <span className="text-xs text-slate-500">
                    Статус: <strong>{app.queueStatus === 'reserve_2' ? '№2 в резерве' : 'В листе ожидания'}</strong>
                  </span>
                </div>
                <span className="text-xs font-mono font-bold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-lg border border-indigo-100">
                  Closing: {app.closingScore}/105
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. BUY-BOX CONFIGURATION FORM */}
      <form onSubmit={handleSave} className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 space-y-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-lg font-black text-slate-900 flex items-center space-x-2">
              <Sliders className="w-5 h-5 text-indigo-600" />
              <span>Параметры автоматического поиска (Buy-Box)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Система автоматически матчит новые лоты с дисконтом и присылает уведомления в Telegram.
            </p>
          </div>

          <label className="inline-flex items-center space-x-2 text-xs font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={buyBox.active !== false}
              onChange={(e) => setBuyBox((prev) => ({ ...prev, active: e.target.checked }))}
              className="w-4 h-4 rounded text-indigo-600 border-slate-300 focus:ring-indigo-500"
            />
            <span>Активный поиск включен</span>
          </label>
        </div>

        {saveSuccess && (
          <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Критерии Buy-Box успешно сохранены! Подбор объектов обновлен.</span>
          </div>
        )}

        {saveError && (
          <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-bold flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Target Cities */}
          <div className="space-y-2">
            <span className="text-xs font-bold text-slate-700 block">
              1. Регионы поиска (выберите один или несколько):
            </span>
            <div className="grid grid-cols-2 gap-2">
              {RUSSIAN_REGIONS.map((reg) => {
                const isSelected = (buyBox.cities || []).includes(reg.code);
                return (
                  <button
                    key={reg.code}
                    type="button"
                    onClick={() => toggleCity(reg.code)}
                    className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left leading-snug ${
                      isSelected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {reg.shortLabelRu || reg.labelRu}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Deal Tracks */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-700 block">
              2. Формат сделки:
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => toggleDealTrack('ddu_cession')}
                className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                  (buyBox.dealTracks || []).includes('ddu_cession')
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {language === 'ru' ? 'ДДУ / Переуступка (214-ФЗ)' : 'DDU Assignment (214-FZ)'}
              </button>
              <button
                type="button"
                onClick={() => toggleDealTrack('secondary_dkp')}
                className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                  (buyBox.dealTracks || []).includes('secondary_dkp')
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {language === 'ru' ? 'Вторичное жилье (ДКП)' : 'Resale (SPA)'}
              </button>
            </div>
          </div>

          {/* Rooms */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-700 block">
              3. Тип планировки:
            </label>
            <div className="flex flex-wrap gap-2">
              {[
                { code: 'studio', label: 'Студия' },
                { code: '1-room', label: '1к' },
                { code: '2-room', label: '2к' },
                { code: '3-room', label: '3к' },
                { code: '4-room', label: '4к+' },
              ].map((r) => {
                const isSelected = (buyBox.rooms || []).includes(r.code);
                return (
                  <button
                    key={r.code}
                    type="button"
                    onClick={() => toggleRoom(r.code)}
                    className={`min-h-[44px] min-w-[44px] px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {r.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Payment Method */}
          <div className="space-y-2">
            <label htmlFor="buybox-payment-method" className="text-xs font-bold text-slate-700 block">
              4. Форма оплаты и ликвидность:
            </label>
            <select
              id="buybox-payment-method"
              value={buyBox.paymentMethod || 'cash_100'}
              onChange={(e) =>
                setBuyBox((prev) => ({
                  ...prev,
                  paymentMethod: e.target.value as BuyBoxPaymentMethod,
                }))
              }
              className="w-full min-h-[44px] px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-base md:text-sm font-bold text-slate-800 focus:outline-none focus:border-indigo-500 cursor-pointer"
            >
              <option value="cash_100">100% свои средства (Кэш / аккредитив)</option>
              <option value="family_mortgage_approved">Семейная ипотека (одобрена, ПВ 20%+)</option>
              <option value="standard_mortgage_approved">Стандартная ипотека (одобрена)</option>
              <option value="alternative">Альтернативная сделка</option>
            </select>
          </div>

          {/* Max Budget */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="buybox-max-budget" className="text-xs font-bold text-slate-700">
                5. Максимальный бюджет (₽):
              </label>
              <span className="text-xs font-bold text-indigo-700 font-mono whitespace-nowrap shrink-0">
                {formatRubles(buyBox.maxBudgetRub || 0)}
              </span>
            </div>
            <input
              id="buybox-max-budget"
              type="text"
              inputMode="numeric"
              value={
                buyBox.maxBudgetRub && buyBox.maxBudgetRub > 0
                  ? Number(buyBox.maxBudgetRub).toLocaleString('ru-RU')
                  : ''
              }
              placeholder="15 000 000"
              onChange={(e) => {
                const digits = sanitizeDigitsOnly(e.target.value, 9);
                setBuyBox((prev) => ({
                  ...prev,
                  maxBudgetRub: digits ? Number(digits) : 0,
                }));
              }}
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-base md:text-sm font-bold font-mono text-slate-900 focus:outline-none focus:border-indigo-500"
            />
          </div>

          {/* Min Discount Percent */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700">
              <span>6. Минимальный требуемый дисконт:</span>
              <span className="text-indigo-600 font-mono text-sm">{buyBox.minDiscountPercent || 10}%</span>
            </div>
            <input
              type="range"
              min="5"
              max="35"
              step="1"
              value={buyBox.minDiscountPercent || 10}
              onChange={(e) =>
                setBuyBox((prev) => ({
                  ...prev,
                  minDiscountPercent: Number(e.target.value),
                }))
              }
              className="w-full accent-indigo-600 cursor-pointer"
            />
            <div className="flex justify-between text-xs text-slate-400 font-bold">
              <span>От -5% (рыночные)</span>
              <span>От -15% (срочные)</span>
              <span>От -35% (дистресс)</span>
            </div>
          </div>
        </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={saving}
              className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-md transition-all flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
            >
              {saving ? (
                <span>{language === 'ru' ? 'Сохранение...' : 'Saving...'}</span>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{language === 'ru' ? 'Сохранить критерии Buy-Box' : 'Save Buy-Box Criteria'}</span>
                </>
              )}
            </button>
          </div>
      </form>

      {/* 5. MATCHED CLOSED LOTS SECTION */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200">
          <div>
            <h3 className="text-lg font-black text-slate-900 flex items-center space-x-2">
              <Sparkles className="w-5 h-5 text-amber-500" />
              <span>Подходящие закрытые лоты по вашему Buy-Box ({totalMatches})</span>
            </h3>
            <p className="text-xs text-slate-500">
              Лоты отобраны математическим движком по совпадению цены, локации и дисконта.
            </p>
          </div>
          <span className="text-xs font-bold text-slate-500">
            Показано {matches.length} из {totalMatches}
          </span>
        </div>

        {matches.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2 shadow-xs">
            <Building2 className="w-12 h-12 text-slate-300 mx-auto stroke-1" />
            <p className="text-sm font-bold text-slate-800">Пока нет совпадений по текущим критериям</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Попробуйте расширить диапазон бюджета или снизить минимальный дисконт, либо дождитесь появления новых лотов от продавцов.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {matches.map(({ lot, score, eligibleForDrop, canApplyNow, waveStatus, remainingSeats }) => (
              <div
                key={lot.id || lot.lotCode}
                className="bg-white rounded-3xl border border-slate-200 p-5 space-y-4 shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold uppercase tracking-wider">
                      Совпадение: {score}%
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded-full text-xs font-bold uppercase tracking-wider border ${
                        waveStatus === 'gold_wave'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : waveStatus === 'silver_wave'
                          ? 'bg-slate-100 text-slate-800 border-slate-200'
                          : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      }`}
                    >
                      {waveStatus === 'gold_wave' ? '🥇 Gold Волна' : waveStatus === 'silver_wave' ? '🥈 Silver Волна' : '🟢 Открыто'}
                    </span>
                  </div>

                  <div>
                    <h4 className="font-black text-slate-900 text-base">{lot.complexName}</h4>
                    <span className="text-xs text-slate-500 flex items-center space-x-1 mt-0.5">
                      <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                      <span>
                        {(lot.city || 'spb').toUpperCase()} • {lot.district}
                      </span>
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-2xl space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs text-slate-500">Цена предложения:</span>
                      <span className="font-mono font-black text-slate-900 text-sm whitespace-nowrap">
                        {formatRubles(lot.cashPaidBySeller || lot.dduContractPrice || lot.priceRub || lot.price)}
                      </span>
                    </div>
                    {lot.discountPercent && (
                      <div className="flex items-baseline justify-between text-emerald-600 text-xs font-bold">
                        <span>Дисконт от рынка:</span>
                        <span>-{lot.discountPercent}%</span>
                      </div>
                    )}
                    {remainingSeats !== null && remainingSeats !== undefined && (
                      <div className="flex items-baseline justify-between text-indigo-700 text-xs font-bold">
                        <span>Свободных мест в очереди:</span>
                        <span>{remainingSeats} мест</span>
                      </div>
                    )}
                  </div>
                </div>

                <Link
                  to={`/catalog/${lot.lotCode || lot.id}`}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs text-center transition-all flex items-center justify-center space-x-2 shadow-2xs"
                >
                  <span>Посмотреть объект & Подать заявку</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 6. PEP Signature Modal */}
      {ndaModalOpen && (
        <PepSignatureModal
          isOpen={ndaModalOpen}
          onClose={() => setNdaModalOpen(false)}
          documentType="nda_viewing_act"
          lotCode={selectedLotForNda}
          onSigned={() => {
            setNdaModalOpen(false);
            loadBuyBoxAndMatches();
          }}
        />
      )}

      {/* 7. Gold Upgrade Modal */}
      {tierModalOpen && (
        <GoldUpgradeModal
          isOpen={tierModalOpen}
          onClose={() => setTierModalOpen(false)}
          currentTier={tier}
          onSuccess={(newReq) => {
            setCurrentTierRequest(newReq);
            loadBuyBoxAndMatches();
          }}
        />
      )}
    </div>
  );
};
