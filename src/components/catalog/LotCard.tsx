import React, { useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Lot } from '../../types';
import { formatRubles, formatPercent, stripComplexPrefix } from '../../utils/formatters';
import { finiteNum } from '../../utils/lotGuards';
import { useLanguage } from '../../i18n/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { resolveLotGeoDetails } from '../../data/russianGeography';
import { ShieldCheck, Flame, ArrowRight, Heart, MapPin, TrainFront, Building2 } from 'lucide-react';
import { LotThumbnail } from '../shared/LotThumbnail';
import { apiClient } from '../../services/apiClient';

interface LotCardProps {
  lot: Lot;
}

const FALLBACK_LOT_IMAGE = '/images/lot-placeholder.svg';

export const LotCardComponent: React.FC<LotCardProps> = ({ lot }) => {
  const { language, t } = useLanguage();
  const { isFavorite, toggleFavorite } = useAuth();
  const favorited = isFavorite(lot.lotCode);
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (prefetchTimerRef.current) {
        clearTimeout(prefetchTimerRef.current);
      }
    };
  }, []);

  const handleMouseEnter = () => {
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = setTimeout(() => {
      apiClient.prefetchLot(lot.lotCode || lot.id);
    }, 150);
  };

  const handleMouseLeave = () => {
    if (prefetchTimerRef.current) {
      clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
  };

  const geo = resolveLotGeoDetails(lot);
  const primaryMetro = geo.metroStations[0];

  const todayDev = finiteNum(lot.todayDeveloperPrice, 0);
  const dduPrice = finiteNum(lot.dduContractPrice, 0);
  const cashPaid = finiteNum(lot.cashPaidBySeller, 0);
  const publicDisplayPrice = finiteNum(lot.publicPrice ?? lot.todayDeveloperPrice, 0);
  const remainingDebt = finiteNum(lot.remainingInstallmentDebt, 0);
  const savingsRub = todayDev > 0 && dduPrice > 0 ? Math.max(0, todayDev - dduPrice) : 0;
  const savingsPercent =
    todayDev > 0 && dduPrice > 0
      ? Math.max(0, (savingsRub / todayDev) * 100)
      : finiteNum(lot.discountPercent ?? (lot as any).savingsPercent, 0);

  const lotStatus = lot.status || 'available';
  const cardImage =
    lot.imageUrl ||
    (lot.images && lot.images[0]) ||
    (lot.approvedGalleryImages && lot.approvedGalleryImages[0]) ||
    (lot.curatorApprovedImages && (lot.curatorApprovedImages as any)[0]) ||
    (lot.photos && (lot.photos as any)[0]) ||
    '';
  const floorLabel = lot.ownerDossier?.hideExactFloor
    ? `${lot.ownerDossier.floorRangeDisplay || lot.floorRange || '—'} ${language === 'ru' ? 'эт.' : 'fl.'}`
    : lot.floor && (lot.totalFloors || (lot as any).floorsTotal)
    ? language === 'ru'
      ? `Этаж ${lot.floor} из ${lot.totalFloors || (lot as any).floorsTotal}`
      : `Floor ${lot.floor}/${lot.totalFloors || (lot as any).floorsTotal}`
    : lot.floor
    ? `${language === 'ru' ? 'Этаж' : 'Floor'} ${lot.floor}`
    : '';

  return (
    <div
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className="bg-white rounded-2xl border border-slate-200 shadow-sm hover:shadow-xl transition-all duration-300 flex flex-col overflow-hidden group"
    >
      
      {/* Top Image Container */}
      <div className="relative h-44 sm:h-52 overflow-hidden bg-slate-100 aspect-[16/9]">
        <LotThumbnail
          src={cardImage}
          alt={lot.complexName}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
          fallbackClassName="w-full h-full flex flex-col items-center justify-center bg-slate-100 text-slate-400 p-4 text-center"
        />

        {/* Top Badges */}
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between pointer-events-none">
          <div className="flex flex-wrap items-center gap-1.5">
            {lotStatus === 'available' && (
              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-md bg-emerald-500 text-slate-950 text-xs font-bold shadow-md">
                <ShieldCheck className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>{language === 'ru' ? 'Доступен' : 'Available'}</span>
              </span>
            )}
            {lotStatus === 'processing' || lotStatus === 'in_deal' ? (
              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-md bg-amber-500 text-white text-xs font-bold shadow-md">
                <span>{language === 'ru' ? `В сделке (${lot.currentStage || 3}/5)` : `In Deal (${lot.currentStage || 3}/5)`}</span>
              </span>
            ) : null}
            {lotStatus === 'closed' && (
              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-md bg-slate-700 text-white text-xs font-bold shadow-md">
                <span>{language === 'ru' ? 'Сделка закрыта' : 'Closed Deal'}</span>
              </span>
            )}

            {lot.isUrgentExit && lotStatus === 'available' && (
              <span className="inline-flex items-center space-x-1 px-2 py-1 rounded-md bg-rose-600 text-white text-xs font-bold shadow-md animate-pulse">
                <Flame className="w-3 h-3" />
                <span>{language === 'ru' ? 'Срочный' : 'Urgent'}</span>
              </span>
            )}
          </div>

          {/* Favorite Heart Button */}
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              toggleFavorite(lot.lotCode);
            }}
            aria-label={favorited ? (language === 'ru' ? 'Удалить из избранного' : 'Remove favorite') : (language === 'ru' ? 'В избранное' : 'Add favorite')}
            className={`pointer-events-auto min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-xl backdrop-blur-md transition-all shadow-sm ${
              favorited
                ? 'bg-rose-50 text-rose-600 border border-rose-200 shadow-md scale-105'
                : 'bg-white/80 hover:bg-white text-slate-600 hover:text-rose-500 border border-slate-200/60'
            }`}
            title={favorited ? (language === 'ru' ? 'Удалить из избранного' : 'Remove favorite') : (language === 'ru' ? 'В избранное' : 'Add favorite')}
          >
            <Heart className={`w-4 h-4 transition-transform active:scale-125 ${favorited ? 'fill-rose-500 text-rose-500' : ''}`} />
          </button>
        </div>

        {/* Bottom Badges over Image */}
        <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-xs font-bold pointer-events-none">
          {lot.deliveryDate ? (
            <span className="px-2.5 py-0.5 rounded-md bg-white/95 text-slate-800 shadow-xs border border-slate-200/60 backdrop-blur-sm">
              {language === 'ru' ? `Сдача: ${lot.deliveryDate}` : `Handover: ${lot.deliveryDate}`}
            </span>
          ) : <span />}
          {lot.escrowBank ? (
            <span className="px-2.5 py-0.5 rounded-md bg-emerald-50/95 text-emerald-800 border border-emerald-300 shadow-xs backdrop-blur-sm">
              {lot.escrowBank} {language === 'ru' ? 'Эскроу' : 'Escrow'}
            </span>
          ) : null}
        </div>
      </div>

      {/* Content Body */}
      <div className="p-5 flex-1 flex flex-col space-y-3.5">
        
        {/* Region, District & Complex */}
        <div>
          <div className="flex items-start gap-1.5 text-xs text-slate-700 font-semibold mb-1.5 min-w-0">
            <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
            <span className="min-w-0 whitespace-normal break-words leading-snug">
              {(language === 'ru' ? geo.region?.shortLabelRu : geo.region?.shortLabelEn) || (language === 'ru' ? 'РФ' : 'Russia')}
              {lot.district ? ` • ${lot.district}` : ''}
            </span>
          </div>
          <div className="flex items-start justify-between gap-2 min-w-0">
            <h3 className="text-lg font-bold text-slate-900 group-hover:text-emerald-700 transition-colors min-w-0 break-words">
              {stripComplexPrefix(lot.complexName) || (language === 'ru' ? 'Объект DomExit' : 'DomExit Property')}
            </h3>
            {lot.lotCode && lot.lotCode.length <= 12 && !/^[0-9a-f]{8}-/i.test(lot.lotCode) && !/^doc-/i.test(lot.lotCode) && (
              <span className="font-mono text-xs font-bold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded shrink-0 mt-0.5">
                #{lot.lotCode}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-600 mt-0.5">
            {lot.developer || lot.developerName || (language === 'ru' ? 'Застройщик' : 'Developer')}
            {(lot.areaM2 || (lot as any).area) ? ` • ${lot.areaM2 || (lot as any).area} ${language === 'ru' ? 'м²' : 'm²'}` : ''}
            {lot.rooms ? ` • ${lot.rooms === 'studio' ? (language === 'ru' ? 'Студия' : 'Studio') : `${String(lot.rooms ?? '').replace('-room', '')}-${language === 'ru' ? 'комн.' : 'rm'}`}` : ''}
            {floorLabel ? ` • ${floorLabel}` : ''}
          </p>

          {primaryMetro && (
            <div className="mt-1.5 inline-flex items-center space-x-1.5 text-xs text-slate-600 bg-slate-50 border border-slate-200/70 px-2 py-0.5 rounded-md">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: primaryMetro.lineColor }}
              />
              <TrainFront className="w-3 h-3 text-slate-400 shrink-0" />
              <span className="font-medium truncate">{primaryMetro.name}</span>
              <span className="text-slate-400 shrink-0">({primaryMetro.travelTimeText})</span>
            </div>
          )}
        </div>

        {/* Cash Box (Light Gray) */}
        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-500 font-medium">
              {cashPaid > 0
                ? t.common.cashToSeller
                : language === 'ru'
                ? 'Цена у застройщика'
                : 'Developer Price'}
            </span>
            {Boolean(lot.is_negotiable || lot.isNegotiable) ? (
              <span className="text-xs font-bold text-amber-700 bg-amber-100 border border-amber-200 px-1.5 py-0.5 rounded">
                {language === 'ru' ? 'Возможен торг' : 'Negotiable'}
              </span>
            ) : (
              <span className="text-xs font-bold text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded">
                {language === 'ru' ? '0 ₽ комиссия' : '0% Seller Fee'}
              </span>
            )}
          </div>
          <div className="text-xl font-black text-slate-950 tracking-tight mt-0.5">
            {cashPaid > 0
              ? formatRubles(cashPaid)
              : publicDisplayPrice > 0
              ? formatRubles(publicDisplayPrice)
              : language === 'ru'
              ? 'По запросу'
              : 'On request'}
          </div>
        </div>

        {/* Green Savings Box (never render -0% or -0 ₽) */}
        {savingsRub > 0 && savingsPercent > 0 ? (
          <div className="bg-emerald-50/80 border border-emerald-200 rounded-xl p-3 space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-emerald-800 font-semibold">{t.common.marketAdvantage}</span>
              <span className="text-emerald-700 font-extrabold">
                -{formatPercent(savingsPercent)}
              </span>
            </div>
            <div className="text-lg font-black text-emerald-800 tracking-tight">
              +{formatRubles(savingsRub)}
            </div>
            {todayDev > 0 && (
              <div className="text-xs text-emerald-700/80 pt-1 border-t border-emerald-200/60 flex justify-between">
                <span>{t.common.todayPrice}</span>
                <span className="font-semibold">{formatRubles(todayDev)}</span>
              </div>
            )}
          </div>
        ) : cashPaid > 0 && todayDev > 0 ? (
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 text-xs flex justify-between items-center">
            <span className="text-slate-600 font-medium">{t.common.todayPrice}</span>
            <span className="font-bold text-slate-900">{formatRubles(todayDev)}</span>
          </div>
        ) : null}

        {/* 3-Row Compact Specifications Table */}
        <div className="text-xs space-y-1.5 pt-1 text-slate-600 border-t border-slate-100">
          {dduPrice > 0 ? (
            <>
              <div className="flex justify-between">
                <span className="text-slate-400">{language === 'ru' ? 'Цена м² по ДДУ:' : 'DDU Price / m²:'}</span>
                <span className="font-bold text-emerald-700">
                  {formatRubles(Math.round(dduPrice / Math.max(finiteNum(lot.areaM2, 1), 1)))}/{language === 'ru' ? 'м²' : 'm²'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">{language === 'ru' ? 'Остаток застройщику:' : 'Remaining to Dev:'}</span>
                <span className="font-medium text-slate-800">{formatRubles(remainingDebt)}</span>
              </div>
            </>
          ) : publicDisplayPrice > 0 ? (
            <>
              <div className="flex justify-between">
                <span className="text-slate-400">{language === 'ru' ? 'Ориентир цены м²:' : 'Est. Price / m²:'}</span>
                <span className="font-bold text-emerald-700">
                  {formatRubles(Math.round(publicDisplayPrice / Math.max(finiteNum(lot.areaM2 || (lot as any).area, 1), 1)))}/{language === 'ru' ? 'м²' : 'm²'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">{language === 'ru' ? 'Условия выкупа:' : 'Assignment Terms:'}</span>
                <span className="font-medium text-slate-800">{language === 'ru' ? 'После входа в кабинет' : 'Sign in to view'}</span>
              </div>
            </>
          ) : null}
        </div>

        {/* Action Button: Emerald CTA */}
        <div className="pt-1 mt-auto">
          <Link
            to={`/opportunities/${lot.lotCode}`}
            className="w-full min-h-[44px] py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center space-x-2 transition-all shadow-xs hover:shadow-md"
          >
            <span>{t.common.details}</span>
            <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
          </Link>
        </div>

      </div>

    </div>
  );
};

export const LotCard = React.memo(LotCardComponent);
