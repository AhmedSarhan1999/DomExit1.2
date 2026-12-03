import React from 'react';
import { CheckCircle2, ArrowRight } from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';
import { formatRubles } from '../../utils/formatters';
import { RussianRegionConfig } from '../../data/russianGeography';
import { TelegramConnectCard } from '../telegram/TelegramConnectCard';
import { GosuslugiEgrnGuide } from '../shared/GosuslugiEgrnGuide';

export interface SellerStepConfirmationProps {
  createdDealId: string;
  createdLotCode: string;
  cleanReturnDomExit: number;
  activeRegionConfig: RussianRegionConfig;
  complexName: string;
  district: string;
  sellerName: string;
  sellerInn: string;
  vaultDocsCount: number;
  onOpenSellerPortal: () => void;
  onOpenTracker: (dealId: string) => void;
  onResetNewCalculation: () => void;
}

export const SellerStepConfirmation: React.FC<SellerStepConfirmationProps> = ({
  createdDealId,
  createdLotCode,
  cleanReturnDomExit,
  activeRegionConfig,
  complexName,
  district,
  sellerName,
  sellerInn,
  vaultDocsCount,
  onOpenSellerPortal,
  onOpenTracker,
  onResetNewCalculation,
}) => {
  const { language } = useLanguage();
  const isRu = language === 'ru';
  const regionLabel = isRu ? activeRegionConfig.shortLabelRu : activeRegionConfig.shortLabelEn || activeRegionConfig.shortLabelRu;

  return (
    <div className="max-w-xl mx-auto py-8 text-center space-y-6">
      <div className="w-20 h-20 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto shadow-inner">
        <CheckCircle2 className="w-10 h-10 stroke-[2.5]" />
      </div>

      <div className="space-y-2">
        <span className="px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-800 text-xs font-bold font-mono">
          {isRu ? `Сделка #${createdDealId} • Лот #${createdLotCode}` : `Deal #${createdDealId} • Lot #${createdLotCode}`}
        </span>
        <h1 className="text-2xl sm:text-3xl font-black text-slate-950">
          {isRu
            ? 'Заявка сохранена в живом реестре DomExit!'
            : 'Request Saved in Live DomExit Registry!'}
        </h1>
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
          {isRu ? (
            <>
              Зафиксирована сумма чистого возврата{' '}
              <strong>{formatRubles(cleanReturnDomExit)}</strong>. Заявка поступила на стол
              Владельца платформы для назначения профильного юриста-куратора по региону{' '}
              <strong>{regionLabel}</strong>.
            </>
          ) : (
            <>
              Net return amount locked at{' '}
              <strong>{formatRubles(cleanReturnDomExit)}</strong>. Your request has been routed to the
              Platform Owner desk to assign a dedicated legal curator for{' '}
              <strong>{regionLabel}</strong>.
            </>
          )}
        </p>
      </div>

      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-2.5 text-left">
        <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 border-b border-slate-200/60 pb-2 sm:border-0 sm:pb-0">
          <span className="text-slate-500 shrink-0">{isRu ? 'Объект и регион:' : 'Property & Region:'}</span>
          <span className="font-bold text-slate-900 sm:text-right break-words">
            {complexName} ({regionLabel}, {district})
          </span>
        </div>
        <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 border-b border-slate-200/60 pb-2 sm:border-0 sm:pb-0">
          <span className="text-slate-500 shrink-0">{isRu ? 'Правообладатель / ИНН:' : 'Right Holder / INN:'}</span>
          <span className="font-mono font-bold text-slate-900 sm:text-right break-words">
            {sellerName} • {isRu ? 'ИНН' : 'INN'} {sellerInn}
          </span>
        </div>
        <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4 border-b border-slate-200/60 pb-2 sm:border-0 sm:pb-0">
          <span className="text-slate-500 shrink-0">{isRu ? 'Выплата на руки (100%):' : 'Net Payout (100%):'}</span>
          <span className="font-black text-emerald-700 font-mono sm:text-right whitespace-nowrap">
            {formatRubles(cleanReturnDomExit)}
          </span>
        </div>
        <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5 sm:gap-4">
          <span className="text-slate-500 shrink-0">{isRu ? 'Документов к заявке:' : 'Attached Documents:'}</span>
          <span className="font-bold text-indigo-700 sm:text-right">
            {isRu ? `${vaultDocsCount} шт.` : `${vaultDocsCount} files`}
          </span>
        </div>
      </div>

      <TelegramConnectCard className="text-left my-4 shadow-sm" />

      <GosuslugiEgrnGuide className="text-left my-4 shadow-sm" />

      <div className="flex flex-col sm:flex-row gap-3 pt-2">
        <button
          type="button"
          onClick={onOpenSellerPortal}
          className="min-h-[44px] flex-1 py-3.5 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-all flex items-center justify-center space-x-2 shadow-xs cursor-pointer"
        >
          <span>{isRu ? 'Открыть кабинет продавца' : 'Open Seller Portal'}</span>
          <ArrowRight className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => onOpenTracker(createdDealId)}
          className="min-h-[44px] py-3.5 px-5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs cursor-pointer"
        >
          {isRu ? 'Трекер сделки 5 этапов' : '5-Stage Deal Tracker'}
        </button>
        <button
          type="button"
          onClick={onResetNewCalculation}
          className="min-h-[44px] py-3.5 px-4 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          {isRu ? 'Новый расчет' : 'New Calculation'}
        </button>
      </div>
    </div>
  );
};
