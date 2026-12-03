import React from 'react';
import { Clock } from 'lucide-react';
import { RussianRegionConfig } from '../../data/russianGeography';
import { formatRubles } from '../../utils/formatters';
import { useLanguage } from '../../i18n/LanguageContext';
import { PropertyDealTrack } from '../../types';

export interface SellerLiveAuditCardProps {
  dealTrack?: PropertyDealTrack;
  contractPrice: number;
  paidAmount: number;
  todayMarketPrice: number;
  penaltyRatePercent: number;
  activeRegionConfig: RussianRegionConfig;
  district: string;
  cleanReturnDomExit: number;
  devPenalty: number;
  netFamilyBenefit: number;
}

export const SellerLiveAuditCard: React.FC<SellerLiveAuditCardProps> = ({
  dealTrack = 'ddu_cession',
  contractPrice,
  paidAmount,
  todayMarketPrice,
  penaltyRatePercent,
  activeRegionConfig,
  district,
  cleanReturnDomExit,
  devPenalty,
  netFamilyBenefit,
}) => {
  const { language } = useLanguage();
  const isRu = language === 'ru';
  const isSecondary = dealTrack === 'secondary_dkp';
  const regionLabel = isRu ? activeRegionConfig.shortLabelRu : activeRegionConfig.shortLabelEn || activeRegionConfig.shortLabelRu;

  return (
    <aside className="w-full space-y-5">
      <div className="bg-slate-50 border border-slate-200 rounded-3xl p-5 sm:p-6 space-y-4 shadow-xs">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 leading-tight">
            {isSecondary
              ? (isRu ? 'СРАВНИТЕЛЬНЫЙ АУДИТ ВТОРИЧНОГО РЫНКА — LIVE' : 'SECONDARY MARKET AUDIT — LIVE')
              : (isRu ? 'СРАВНИТЕЛЬНЫЙ ФИНАНСОВЫЙ АУДИТ — LIVE РАСЧЕТ' : 'COMPARATIVE AUDIT — LIVE CALC')}
          </h3>
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0 ml-2" />
        </div>

        {/* 1. Comparison with traditional/developer alternative */}
        {!isSecondary ? (
          <div className="bg-[#FEF2F2] border border-rose-200 rounded-2xl p-4 space-y-1.5">
            <div className="flex justify-between items-center gap-2">
              <span className="font-bold text-rose-950 text-xs sm:text-sm leading-snug">
                {isRu ? 'Односторонний разрыв с девелопером' : 'Direct Cancellation with Developer'}
              </span>
              <span className="px-2 py-0.5 rounded bg-rose-600 text-white text-xs font-extrabold shrink-0 whitespace-nowrap">
                {isRu ? `штраф ${penaltyRatePercent}%` : `${penaltyRatePercent}% penalty`}
              </span>
            </div>
            <div className="text-2xl sm:text-3xl font-black text-rose-600 tracking-tight font-mono whitespace-nowrap">
              {contractPrice > 0 ? `-${formatRubles(devPenalty)}` : '—'}
            </div>
            <p className="text-xs text-rose-800/80 leading-normal">
              {contractPrice > 0
                ? isRu
                  ? 'Прямая безвозвратная потеря из внесенных средств при расторжении'
                  : 'Direct non-refundable loss from deposited capital'
                : isRu
                ? 'Укажите стоимость ДДУ для расчета возможного штрафа'
                : 'Enter DDU contract price to calculate penalty'}
            </p>
          </div>
        ) : (
          <div className="bg-[#FEF2F2] border border-rose-200 rounded-2xl p-4 space-y-1.5">
            <div className="flex justify-between items-center gap-2">
              <span className="font-bold text-rose-950 text-xs sm:text-sm leading-snug">
                {isRu ? 'Обычная продажа (Авито / Циан)' : 'Standard Sale (Avito / Cian)'}
              </span>
              <span className="px-2 py-0.5 rounded bg-rose-600 text-white text-xs font-extrabold shrink-0 whitespace-nowrap">
                {isRu ? '4–9 мес., торг и простой' : '4–9 mo., haggling & idle'}
              </span>
            </div>
            <div className="text-2xl sm:text-3xl font-black text-rose-600 tracking-tight font-mono whitespace-nowrap">
              {contractPrice > 0 ? `-${formatRubles(Math.round(contractPrice * 0.08))}` : '—'}
            </div>
            <p className="text-xs text-rose-800/80 leading-normal">
              {isRu
                ? 'Скрытые потери: скидка при торге (5–10%), комиссия риелтора 3–5%, простой и коммунальные платежи'
                : 'Hidden losses: price negotiation (5–10%), realtor fee (3–5%), idle time & utility bills'}
            </p>
          </div>
        )}

        {/* 2. DomExit Clean Return */}
        {!isSecondary ? (
          <div className="bg-[#ECFDF5] border border-emerald-300 rounded-2xl p-4 space-y-1.5">
            <div className="flex justify-between items-center gap-2">
              <span className="font-bold text-emerald-950 text-xs sm:text-sm leading-snug">
                {isRu ? 'Чистый возврат через DomExit' : 'Clean Return via DomExit'}
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500 text-slate-950 text-xs font-extrabold shrink-0 whitespace-nowrap">
                {isRu ? '100% средств' : '100% funds'}
              </span>
            </div>
            <div className="text-2xl sm:text-3xl font-black text-emerald-700 tracking-tight font-mono whitespace-nowrap">
              {paidAmount > 0 && (contractPrice <= 0 || paidAmount <= contractPrice)
                ? formatRubles(cleanReturnDomExit)
                : '—'}
            </div>
            <p className="text-xs text-emerald-800/80 leading-normal">
              {paidAmount > 0 && contractPrice > 0 && paidAmount > contractPrice
                ? isRu
                  ? 'Проверьте: выплаченная сумма не может превышать полную цену договора ДДУ.'
                  : 'Check: paid amount cannot exceed total DDU contract price.'
                : paidAmount > 0
                ? isRu
                  ? 'Полная выплата с аккредитива Сбербанка / ВТБ в день регистрации Росреестра'
                  : 'Full payout from Sberbank / VTB escrow on Rosreestr registration day'
                : isRu
                ? 'Укажите выплаченную застройщику сумму'
                : 'Enter amount paid to developer'}
            </p>
          </div>
        ) : (
          <div className="bg-[#ECFDF5] border border-emerald-300 rounded-2xl p-4 space-y-1.5">
            <div className="flex justify-between items-center gap-2">
              <span className="font-bold text-emerald-950 text-xs sm:text-sm leading-snug">
                {isRu ? 'Срочный выход через DomExit' : 'Fast Exit via DomExit'}
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500 text-slate-950 text-xs font-extrabold shrink-0 whitespace-nowrap">
                {isRu ? '100% на аккредитив/СБР' : '100% via Escrow/SBR'}
              </span>
            </div>
            <div className="text-2xl sm:text-3xl font-black text-emerald-700 tracking-tight font-mono whitespace-nowrap">
              {paidAmount > 0 && (contractPrice <= 0 || paidAmount <= contractPrice)
                ? formatRubles(paidAmount)
                : contractPrice > 0
                ? formatRubles(contractPrice)
                : '—'}
            </div>
            <p className="text-xs text-emerald-800/80 leading-normal">
              {paidAmount > 0 && contractPrice > 0 && paidAmount > contractPrice
                ? isRu
                  ? 'Проверьте: желаемая сумма не может превышать рыночную стоимость аналогов.'
                  : 'Check: target payout cannot exceed market price of comparables.'
                : isRu
                ? 'Закрытие за 7–14 дней, 100% на аккредитив/СБР, 0% комиссии с продавца'
                : 'Closed in 7–14 days, 100% to escrow/SBR, 0% seller commission'}
            </p>
          </div>
        )}

        {/* 3. Hero Net Benefit Card */}
        <div className="bg-gradient-to-br from-emerald-600 to-teal-700 text-white rounded-2xl p-5 space-y-3.5 shadow-lg">
          <span className="text-xs text-emerald-100 font-semibold block uppercase tracking-wider leading-snug">
            {isSecondary
              ? (isRu ? 'ВАША ВЫГОДА ПО СКОРОСТИ И БЕЗОПАСНОСТИ' : 'YOUR SPEED & SECURITY BENEFIT')
              : (isRu ? 'ВАША ЧИСТАЯ ВЫГОДА (Сохранение капитала)' : 'YOUR NET BENEFIT (Capital Preserved)')}
          </span>
          <div className="text-2xl sm:text-3xl font-black text-white tracking-tight font-mono whitespace-nowrap">
            {!isSecondary
              ? contractPrice > 0
                ? `+${formatRubles(netFamilyBenefit)}`
                : '—'
              : (isRu ? '0% комиссии' : '0% commission')}
          </div>

          <div className="space-y-1.5 pt-2 border-t border-emerald-500/50 text-xs">
            <div className="flex justify-between items-center text-emerald-100 gap-2">
              <span className="shrink-0">{isRu ? 'Регион размещения:' : 'Listing Region:'}</span>
              <span className="font-bold text-white text-right truncate">
                {regionLabel} • {district}
              </span>
            </div>
            <div className="flex justify-between items-center text-emerald-100 gap-2">
              <span className="shrink-0">
                {isSecondary
                  ? (isRu ? 'Формат расчетов:' : 'Settlement Format:')
                  : (isRu ? 'Дисконт для покупателя:' : 'Buyer Discount:')}
              </span>
              <span className="font-bold text-white text-right whitespace-nowrap">
                {isSecondary
                  ? (isRu ? 'Аккредитив / СБР Сбера' : 'Letter of Credit / Sber SBR')
                  : contractPrice > 0 && todayMarketPrice > contractPrice
                  ? formatRubles(todayMarketPrice - contractPrice)
                  : '—'}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-emerald-100 pt-1">
            <span className="flex items-center space-x-1.5">
              <Clock className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              <span>{isRu ? 'Срок закрытия:' : 'Closing time:'}</span>
            </span>
            <span className="font-bold text-white whitespace-nowrap">
              {isSecondary
                ? (isRu ? '7–14 рабочих дней' : '7–14 business days')
                : (isRu ? '9 рабочих дней' : '9 business days')}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
};
