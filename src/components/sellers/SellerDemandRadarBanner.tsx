import React, { useState, useEffect, useRef } from 'react';
import { Sparkles } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { formatRubles } from '../../utils/formatters';
import { useLanguage } from '../../i18n/LanguageContext';

export interface SellerDemandRadarBannerProps {
  city?: string;
  priceRub?: number;
  dealTrack?: string;
}

export const SellerDemandRadarBanner: React.FC<SellerDemandRadarBannerProps> = ({
  city = 'spb',
  priceRub = 12500000,
  dealTrack = 'ddu_cession',
}) => {
  const { language } = useLanguage();
  const isRu = language === 'ru';
  const [loading, setLoading] = useState<boolean>(true);
  const [radarData, setRadarData] = useState<{
    totalMatched: number;
    goldCount: number;
    silverCount: number;
    totalDeclaredLiquidityRub: number;
  } | null>(null);

  const debounceTimerRef = useRef<any>(null);

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await apiClient.matching.getDemandRadar({
          city,
          maxBudget: priceRub > 0 ? priceRub : undefined,
          dealTrack,
        });

        if (res.ok) {
          setRadarData({
            totalMatched: res.totalMatched || 0,
            goldCount: res.goldCount || 0,
            silverCount: res.silverCount || 0,
            totalDeclaredLiquidityRub: res.totalDeclaredLiquidityRub || 0,
          });
        }
      } catch (err) {
        console.warn('[SellerDemandRadarBanner] Non-fatal demand radar fetch error:', err);
      } finally {
        setLoading(false);
      }
    }, 500);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [city, priceRub, dealTrack]);

  const totalMatched = radarData?.totalMatched ?? 0;
  const goldCount = radarData?.goldCount ?? 0;
  const silverCount = radarData?.silverCount ?? 0;
  const liquidity = radarData?.totalDeclaredLiquidityRub ?? 0;

  return (
    <div className="mb-6 p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-emerald-50 to-teal-50 text-emerald-950 border border-emerald-300 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center space-x-2 text-emerald-700">
            <Sparkles className="w-4 h-4 shrink-0" />
            <span className="text-xs font-black uppercase tracking-wider">
              {isRu ? 'РАДАР ЛИКВИДНОСТИ DOMEXIT В ВАШЕМ РЕГИОНЕ' : 'DOMEXIT LIQUIDITY RADAR IN YOUR REGION'}
            </span>
          </div>

          <p className="text-xs sm:text-sm font-bold text-slate-800">
            {loading ? (
              <span className="text-slate-500">
                {isRu ? 'Калибровка пула покупателей по вашим параметрам...' : 'Calibrating buyer pool for your parameters...'}
              </span>
            ) : totalMatched > 0 ? (
              isRu ? (
                <span>
                  В базе DomExit сейчас{' '}
                  <strong className="text-emerald-700 font-extrabold text-sm sm:text-base underline decoration-emerald-400 underline-offset-4">
                    {totalMatched} проверенных инвесторов
                  </strong>{' '}
                  с подтвержденным бюджетом под ваш объект
                </span>
              ) : (
                <span>
                  DomExit currently has{' '}
                  <strong className="text-emerald-700 font-extrabold text-sm sm:text-base underline decoration-emerald-400 underline-offset-4">
                    {totalMatched} verified investors
                  </strong>{' '}
                  with confirmed budget matching your property
                </span>
              )
            ) : (
              <span>
                {isRu
                  ? 'В базе DomExit зарегистрированы инвесторы с открытым лимитом ликвидности в вашем регионе'
                  : 'DomExit has registered investors with open liquidity limits in your region'}
              </span>
            )}
          </p>
        </div>

        {/* Aggregate Stats Badges (Strictly ZERO PII) */}
        {!loading && (
          <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
            {goldCount > 0 && (
              <span className="px-2.5 py-1 rounded-xl bg-amber-100/80 text-amber-900 border border-amber-300 font-bold flex items-center space-x-1">
                <span>{isRu ? `🥇 Gold: ${goldCount} (100% кэш)` : `🥇 Gold: ${goldCount} (100% cash)`}</span>
              </span>
            )}
            {silverCount > 0 && (
              <span className="px-2.5 py-1 rounded-xl bg-slate-200/80 text-slate-800 border border-slate-300 font-bold flex items-center space-x-1">
                <span>{isRu ? `🥈 Silver: ${silverCount} (Ипотека)` : `🥈 Silver: ${silverCount} (Mortgage)`}</span>
              </span>
            )}
            {liquidity > 0 && (
              <span className="px-2.5 py-1 rounded-xl bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold font-mono">
                {formatRubles(liquidity)}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
