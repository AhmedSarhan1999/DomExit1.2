import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lot } from '../../types';
import { getRegionByCode, resolveLotGeoDetails } from '../../data/russianGeography';
import { formatRubles } from '../../utils/formatters';
import { useLanguage } from '../../i18n/LanguageContext';
import { LotThumbnail } from '../shared/LotThumbnail';
import {
  loadYandexMapsScript,
  getYandexMapsPinUrl,
} from '../../services/yandexMapsService';
import {
  ArrowRight,
  Building2,
  ExternalLink,
  MapPin,
  Navigation,
  ShieldCheck,
  TrainFront,
  X,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';

interface YandexCatalogMapProps {
  lots: Lot[];
  selectedCity?: string;
  onSelectCity?: (cityCode: string) => void;
}

function formatCompactMillions(amount: number | undefined | null, lang: string): string {
  const safeAmount = Number(amount ?? 0);
  const millions = Number.isFinite(safeAmount) ? safeAmount / 1_000_000 : 0;
  const formatted =
    millions >= 10
      ? millions.toFixed(1)
      : String(millions.toFixed(2) ?? '0').replace(/\.?0+$/, '');
  return lang === 'ru' ? `${formatted} млн ₽` : `${formatted}M ₽`;
}

function formatLotRoomsLabel(rooms: unknown, lang: string): string {
  const raw = String(rooms ?? '').trim();
  if (!raw) return lang === 'ru' ? 'Квартира / ДДУ' : 'Unit / DDU';
  if (raw === 'studio') return lang === 'ru' ? 'Студия' : 'Studio';
  const count = String(raw).replace('-room', '');
  return lang === 'ru' ? `${count}-комн.` : `${count}-room`;
}

export const YandexCatalogMap: React.FC<YandexCatalogMapProps> = ({
  lots,
  selectedCity = 'all',
  onSelectCity,
}) => {
  const { language } = useLanguage();
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<any>(null);
  const markersRef = useRef<any[]>([]);

  const [selectedLot, setSelectedLot] = useState<Lot | null>(lots[0] || null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isMapReady, setIsMapReady] = useState<boolean>(false);

  // Sync selected lot when filter changes
  useEffect(() => {
    if (lots.length === 0) {
      setSelectedLot(null);
      return;
    }
    if (!selectedLot || !lots.some((l) => l.lotCode === selectedLot.lotCode)) {
      setSelectedLot(lots[0]);
    }
  }, [lots]);

  // Initialize Yandex Maps JS API v3
  useEffect(() => {
    let isCancelled = false;

    async function initMap() {
      if (!mapContainerRef.current) return;
      setLoadError(null);

      try {
        const ymaps3 = await loadYandexMapsScript();
        if (isCancelled || !mapContainerRef.current) return;

        // Clear existing map instance
        if (mapInstanceRef.current) {
          try {
            mapInstanceRef.current.destroy?.();
          } catch (_) {}
          mapInstanceRef.current = null;
          markersRef.current = [];
          if (mapContainerRef.current) {
            mapContainerRef.current.innerHTML = '';
          }
        }

        const cityConfig =
          selectedCity && selectedCity !== 'all'
            ? getRegionByCode(selectedCity)
            : getRegionByCode('spb');

        const initialCenter: [number, number] = [
          cityConfig.center.lng,
          cityConfig.center.lat,
        ];
        const initialZoom = selectedCity && selectedCity !== 'all' ? cityConfig.defaultZoom : 6;

        const { YMap, YMapDefaultSchemeLayer, YMapDefaultFeaturesLayer } = ymaps3;

        const map = new YMap(mapContainerRef.current, {
          location: {
            center: initialCenter,
            zoom: initialZoom,
          },
        });

        map.addChild(new YMapDefaultSchemeLayer({}));
        map.addChild(new YMapDefaultFeaturesLayer({}));

        mapInstanceRef.current = map;
        setIsMapReady(true);
      } catch (err: any) {
        console.warn('[YandexCatalogMap] Failed to load Yandex Maps v3:', err);
        setLoadError(
          err?.message ||
            (language === 'ru'
              ? 'Не удалось загрузить интерактивную карту Яндекс. Доступен автономный режим гео-каталога.'
              : 'Failed to load Yandex interactive map. Offline geo-catalog mode is active.')
        );
      }
    }

    initMap();

    return () => {
      isCancelled = true;
      if (mapInstanceRef.current) {
        try {
          mapInstanceRef.current.destroy?.();
        } catch (_) {}
        mapInstanceRef.current = null;
        markersRef.current = [];
      }
    };
  }, []);

  // Update center and zoom when selectedCity changes
  useEffect(() => {
    if (!mapInstanceRef.current || !isMapReady) return;

    const cityConfig =
      selectedCity && selectedCity !== 'all'
        ? getRegionByCode(selectedCity)
        : getRegionByCode('spb');

    const targetCenter: [number, number] = [cityConfig.center.lng, cityConfig.center.lat];
    const targetZoom = selectedCity && selectedCity !== 'all' ? cityConfig.defaultZoom : 6;

    try {
      mapInstanceRef.current.setLocation({
        center: targetCenter,
        zoom: targetZoom,
        duration: 400,
      });
    } catch (e) {
      console.warn('[YandexCatalogMap] setLocation error:', e);
    }
  }, [selectedCity, isMapReady]);

  // Render / Update custom markers on the YMap
  useEffect(() => {
    if (!mapInstanceRef.current || !isMapReady || typeof window === 'undefined' || !window.ymaps3) {
      return;
    }

    const { YMapMarker } = window.ymaps3;
    if (!YMapMarker) return;

    // Remove old markers
    for (const marker of markersRef.current) {
      try {
        mapInstanceRef.current.removeChild(marker);
      } catch (_) {}
    }
    markersRef.current = [];

    // Create marker for each lot
    lots.forEach((lot) => {
      if (!lot) return;
      const geo = resolveLotGeoDetails(lot);
      if (!Number.isFinite(geo.coordinates.lat) || !Number.isFinite(geo.coordinates.lng)) return;
      const isSelected = selectedLot?.lotCode === lot.lotCode;
      const displayPrice = Number(lot.cashPaidBySeller || lot.publicPrice || lot.todayDeveloperPrice || 0);
      const priceText = formatCompactMillions(displayPrice, language);

      // Create custom HTML marker DOM
      const markerEl = document.createElement('div');
      markerEl.className = 'domexit-yandex-marker';
      markerEl.style.cursor = 'pointer';
      markerEl.style.transform = 'translate(-50%, -100%)';
      markerEl.style.transition = 'all 0.2s ease';

      markerEl.innerHTML = `
        <div style="
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 10px;
          border-radius: 9999px;
          background: ${isSelected ? '#059669' : '#0f172a'};
          color: #ffffff;
          font-family: ui-sans-serif, system-ui, sans-serif;
          font-size: 12px;
          font-weight: 800;
          border: 2px solid ${isSelected ? '#34d399' : '#e2e8f0'};
          box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.3);
          white-space: nowrap;
        ">
          <span style="
            width: 6px;
            height: 6px;
            border-radius: 50%;
            background: ${isSelected ? '#ffffff' : '#34d399'};
          "></span>
          <span>${priceText}</span>
        </div>
      `;

      markerEl.addEventListener('click', (e) => {
        e.stopPropagation();
        setSelectedLot(lot);
      });

      try {
        const marker = new YMapMarker(
          {
            coordinates: [geo.coordinates.lng, geo.coordinates.lat],
          },
          markerEl
        );

        mapInstanceRef.current.addChild(marker);
        markersRef.current.push(marker);
      } catch (err) {
        console.warn('[YandexCatalogMap] Add marker error:', err);
      }
    });
  }, [lots, selectedLot, isMapReady, language]);

  return (
    <div className="relative -mx-4 sm:mx-0 w-[calc(100%+2rem)] sm:w-full min-h-[420px] h-[540px] md:h-[620px] rounded-none sm:rounded-3xl overflow-hidden border-y sm:border border-slate-200 bg-slate-900 shadow-xl">
      {/* City Switcher Overlay */}
      {onSelectCity && (
        <div className="sticky sm:absolute top-3 sm:top-4 left-3 sm:left-4 z-20 inline-flex flex-wrap gap-1.5 p-1.5 bg-slate-900/90 backdrop-blur-md border border-slate-700/80 rounded-2xl shadow-xl max-w-[calc(100%-1.5rem)] m-3 sm:m-0">
          <button
            type="button"
            onClick={() => onSelectCity('all')}
            className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              selectedCity === 'all'
                ? 'bg-emerald-500 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            {language === 'ru' ? 'Все города' : 'All Cities'} ({lots.length})
          </button>
          <button
            type="button"
            onClick={() => onSelectCity('spb')}
            className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              selectedCity === 'spb'
                ? 'bg-emerald-500 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            {language === 'ru' ? 'СПб' : 'Saint Petersburg'}
          </button>
          <button
            type="button"
            onClick={() => onSelectCity('msk')}
            className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              selectedCity === 'msk'
                ? 'bg-emerald-500 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            {language === 'ru' ? 'Москва' : 'Moscow'}
          </button>
        </div>
      )}

      {/* Main Map Container */}
      {!loadError ? (
        <div ref={mapContainerRef} className="w-full h-full z-0" />
      ) : (
        /* Graceful Russian Fallback Catalog List when Yandex Maps v3 cannot load */
        <div className="w-full h-full flex flex-col p-5 pt-20 sm:p-6 sm:pt-20 text-white bg-gradient-to-b from-slate-900 via-slate-800 to-slate-900 overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-700/70 shrink-0">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                <MapPin className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm sm:text-base font-bold text-white">
                  {language === 'ru'
                    ? 'Интерактивная карта временно недоступна — список объектов по комплексам'
                    : 'Interactive map unavailable — property list by complex'}
                </h4>
                <p className="text-xs text-slate-300 mt-0.5">
                  {language === 'ru' ? (
                    <>В подборке: <strong>{lots.length}</strong> проверенных лотов. Нажмите на объект, чтобы открыть карточку или Яндекс.Карты.</>
                  ) : (
                    <>Selection: <strong>{lots.length}</strong> verified units. Click any unit to open details or Yandex Maps.</>
                  )}
                </p>
              </div>
            </div>
            {selectedLot && (
              <a
                href={getYandexMapsPinUrl(
                  resolveLotGeoDetails(selectedLot).coordinates.lat,
                  resolveLotGeoDetails(selectedLot).coordinates.lng,
                  String(selectedLot.complexName || '')
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs shadow-lg transition-all inline-flex items-center space-x-2 shrink-0"
              >
                <span>{language === 'ru' ? 'Открыть на Яндекс.Картах' : 'Open on Yandex Maps'}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>

          <div className="flex-1 overflow-y-auto pt-4 pb-24 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {lots.map((lot) => {
              const isSelected = selectedLot?.lotCode === lot.lotCode;
              return (
                <div
                  key={lot.id || lot.lotCode}
                  onClick={() => setSelectedLot(lot)}
                  className={`p-3 rounded-2xl border transition-all cursor-pointer flex items-center gap-3 ${
                    isSelected
                      ? 'bg-emerald-950/60 border-emerald-400 shadow-md'
                      : 'bg-slate-800/70 border-slate-700/80 hover:border-slate-500'
                  }`}
                >
                  <LotThumbnail
                    src={lot.imageUrl}
                    images={lot.images}
                    approvedImages={lot.approvedGalleryImages}
                    photos={lot.galleryImages}
                    alt={lot.complexName}
                    className="w-16 h-16 rounded-xl object-cover shrink-0 border border-slate-700"
                    fallbackClassName="w-16 h-16 rounded-xl bg-slate-800 text-slate-400 flex items-center justify-center shrink-0 border border-slate-700"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono font-bold text-emerald-400">
                        #{lot.lotCode}
                      </span>
                      <span className="text-xs text-slate-400 truncate">{lot.district}</span>
                    </div>
                    <div className="text-xs font-bold text-white leading-snug break-words">
                      {lot.complexName}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-xs font-black text-emerald-300 font-mono">
                        {formatRubles(lot.cashPaidBySeller || lot.publicPrice || lot.todayDeveloperPrice || 0)}
                      </span>
                      <Link
                        to={`/opportunities/${lot.lotCode || lot.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="min-h-[44px] text-xs font-bold text-sky-300 hover:underline inline-flex items-center gap-1"
                      >
                        <span>{language === 'ru' ? 'Открыть' : 'Open'}</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Selected Lot Compact Floating Card */}
      {selectedLot && (
        <div className="absolute bottom-3 left-3 right-3 sm:bottom-5 sm:left-5 sm:right-auto sm:max-w-md z-20 bg-white/95 backdrop-blur-md border border-slate-200/80 rounded-2xl sm:rounded-3xl p-3.5 sm:p-4 shadow-2xl animate-fade-in text-slate-900">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center flex-wrap gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-slate-900 text-emerald-400 font-mono text-xs font-bold">
                #{selectedLot.lotCode}
              </span>
              <span className="text-xs font-semibold text-slate-500">
                {selectedLot.district}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedLot(null)}
              aria-label={language === 'ru' ? 'Закрыть карточку объекта' : 'Close property card'}
              title={language === 'ru' ? 'Закрыть' : 'Close'}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-100 cursor-pointer transition-colors shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex gap-3.5 mt-1.5">
            <LotThumbnail
              src={selectedLot.imageUrl}
              images={selectedLot.images}
              approvedImages={selectedLot.approvedGalleryImages}
              photos={selectedLot.galleryImages}
              alt={selectedLot.complexName}
              className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl object-cover shrink-0 border border-slate-200"
              fallbackClassName="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center shrink-0 border border-slate-200"
            />
            <div className="flex-1 min-w-0 space-y-1">
              <h4 className="font-extrabold text-sm text-slate-950 leading-snug break-words">
                {String(selectedLot.complexName ?? (language === 'ru' ? 'Объект DomExit' : 'DomExit Unit'))}
              </h4>
              <p className="text-xs text-slate-500 leading-snug break-words">
                {String(selectedLot.developer ?? '—')} • {String(selectedLot.deliveryDate ?? '—')}
              </p>

              <div className="pt-1">
                {(() => {
                  const hasCash = Number(selectedLot.cashPaidBySeller || 0) > 0;
                  const displayVal = hasCash
                    ? selectedLot.cashPaidBySeller
                    : selectedLot.publicPrice || selectedLot.todayDeveloperPrice || 0;
                  return (
                    <>
                      <span className="text-xs text-slate-500 block uppercase font-bold tracking-wider">
                        {hasCash
                          ? language === 'ru'
                            ? 'Кэш продавцу (100%):'
                            : 'Cash to seller (100%):'
                          : language === 'ru'
                          ? 'Цена у застройщика:'
                          : 'Developer price:'}
                      </span>
                      <div className="text-base font-black text-emerald-700 font-mono">
                        {formatRubles(displayVal)}
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-3 mt-3 border-t border-slate-100 text-xs">
            <div className="flex items-center space-x-1.5 text-slate-600 min-w-0">
              <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="break-words">
                {Number.isFinite(Number(selectedLot.areaM2)) ? selectedLot.areaM2 : '—'} {language === 'ru' ? 'м²' : 'm²'} • {formatLotRoomsLabel(selectedLot.rooms, language)}
              </span>
            </div>

            <Link
              to={`/opportunities/${selectedLot.lotCode || selectedLot.id}`}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center space-x-1.5 transition-colors shrink-0"
            >
              <span>{language === 'ru' ? 'Смотреть лот' : 'View Lot'}</span>
              <ArrowRight className="w-3.5 h-3.5 text-emerald-400" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
};
