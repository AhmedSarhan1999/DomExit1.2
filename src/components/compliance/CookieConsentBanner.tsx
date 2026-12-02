import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Cookie, ShieldCheck, Sliders, X } from 'lucide-react';
import { CookieConsentPreferences } from '../../types';
import { useLanguage } from '../../i18n/LanguageContext';
import { useModalHistory } from '../../hooks/useModalHistory';
import { useFocusTrap } from '../../hooks/useFocusTrap';

const STORAGE_KEY = 'domexit_cookie_consent';

export const CookieConsentBanner: React.FC = () => {
  const { language } = useLanguage();
  const [isVisible, setIsVisible] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const settingsModalRef = React.useRef<HTMLDivElement>(null);

  useModalHistory({
    isOpen: showSettingsModal,
    onClose: () => setShowSettingsModal(false),
    modalKey: 'cookie-settings',
  });
  useFocusTrap({
    isOpen: showSettingsModal,
    containerRef: settingsModalRef,
    onClose: () => setShowSettingsModal(false),
  });
  const [isLegalWallOpen, setIsLegalWallOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isBlockingModalOpen, setIsBlockingModalOpen] = useState(false);
  const [preferences, setPreferences] = useState<CookieConsentPreferences>({
    essential: true,
    analytics: false,
    marketing: false,
    updatedAt: '',
  });

  useEffect(() => {
    const handleLegalWallToggle = (e: any) => {
      setIsLegalWallOpen(Boolean(e.detail?.open));
    };
    const handleAuthModalToggle = (e: any) => {
      setIsAuthModalOpen(Boolean(e.detail?.open));
    };
    const handleBlockingModalToggle = (e: any) => {
      setIsBlockingModalOpen(Boolean(e.detail?.open));
    };

    window.addEventListener('domexit:legal_wall_toggle', handleLegalWallToggle);
    window.addEventListener('domexit:auth_modal_toggle', handleAuthModalToggle);
    window.addEventListener('domexit:blocking_modal_toggle', handleBlockingModalToggle);

    return () => {
      window.removeEventListener('domexit:legal_wall_toggle', handleLegalWallToggle);
      window.removeEventListener('domexit:auth_modal_toggle', handleAuthModalToggle);
      window.removeEventListener('domexit:blocking_modal_toggle', handleBlockingModalToggle);
    };
  }, []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed: CookieConsentPreferences = JSON.parse(stored);
        setPreferences(parsed);
        if (parsed.analytics) {
          enableAnonymizedAnalytics();
        }
      } else {
        // Show banner if not yet consented
        setIsVisible(true);
      }
    } catch {
      setIsVisible(true);
    }
  }, []);

  const enableAnonymizedAnalytics = () => {
    if (typeof window === 'undefined') return;
    const initTask = () => {
      const win = window as any;
      if (!win.ymInitialized) {
        win.ymInitialized = true;
        if (typeof win.ym === 'function') {
          win.ym(99999999, 'init', {
            clickmap: false,
            trackLinks: true,
            accurateTrackBounce: true,
            webvisor: false, // privacy friendly
            ipAnonymization: true, // Roskomnadzor requirement
          });
        }
      }
    };

    if ('requestIdleCallback' in window) {
      (window as any).requestIdleCallback(initTask, { timeout: 2000 });
    } else {
      setTimeout(initTask, 500);
    }
  };

  const handleSavePreferences = (prefs: CookieConsentPreferences) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage error
    }
    setPreferences(prefs);
    setIsVisible(false);
    setShowSettingsModal(false);
    if (prefs.analytics) {
      enableAnonymizedAnalytics();
    }
  };

  const handleAcceptAll = () => {
    handleSavePreferences({
      essential: true,
      analytics: true,
      marketing: true,
      updatedAt: new Date().toISOString(),
    });
  };

  const handleEssentialOnly = () => {
    handleSavePreferences({
      essential: true,
      analytics: false,
      marketing: false,
      updatedAt: new Date().toISOString(),
    });
  };

  if (isLegalWallOpen || isAuthModalOpen || isBlockingModalOpen || (!isVisible && !showSettingsModal)) return null;

  return (
    <>
      {isVisible && (
        <aside
          role="region"
          aria-label="Настройки файлов cookie"
          className="fixed bottom-0 left-0 right-0 z-35 p-2.5 sm:p-4 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-2xl animate-fade-in"
        >
          <div className="max-w-7xl mx-auto flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 md:gap-4">
            <div className="flex items-start space-x-2.5 sm:space-x-3.5 min-w-0">
              <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                <Cookie className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <div className="space-y-1 text-xs text-slate-600 max-w-3xl leading-snug sm:leading-relaxed min-w-0">
                <div className="font-black text-slate-900 text-xs sm:text-sm flex flex-wrap items-center gap-1.5">
                  <span>Файлы Cookie и конфиденциальность</span>
                  <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full text-xs bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                    {language === 'ru' ? 'Безопасный просмотр' : 'Safe Browsing'}
                  </span>
                </div>
                <p className="md:hidden text-xs text-slate-600 line-clamp-2">
                  Мы используем технические cookie и (с согласия) аналитику.{' '}
                  <button
                    type="button"
                    onClick={() => setShowSettingsModal(true)}
                    className="text-emerald-700 underline font-semibold cursor-pointer"
                  >
                    Подробнее
                  </button>
                </p>
                <p className="hidden md:block">
                  Платформа DomExit использует необходимые технические файлы cookie для безопасной
                  авторизации и работы расчетов эскроу. Аналитические трекеры запускаются только с
                  вашего явного согласия с анонимизацией IP-адресов. Подробнее в нашей{' '}
                  <Link
                    to="/legal/cookies"
                    className="text-emerald-700 underline font-semibold hover:text-emerald-800"
                  >
                    Политике файлов cookie
                  </Link>
                  {' '}и{' '}
                  <Link
                    to="/legal/privacy"
                    className="text-emerald-700 underline font-semibold hover:text-emerald-800"
                  >
                    Политике конфиденциальности
                  </Link>
                  .
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 justify-end">
              <button
                type="button"
                onClick={() => setShowSettingsModal(true)}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all flex items-center space-x-1.5 cursor-pointer"
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>Настроить</span>
              </button>

              <button
                type="button"
                onClick={handleEssentialOnly}
                className="hidden sm:inline-flex min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-xs font-bold transition-all cursor-pointer items-center"
              >
                Только технические
              </button>

              <button
                type="button"
                onClick={handleAcceptAll}
                className="min-h-[44px] px-4 sm:px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition-all cursor-pointer"
              >
                Принять
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Settings Modal */}
      {showSettingsModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cookie-settings-title"
        >
          <div
            ref={settingsModalRef}
            className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-5 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <h3 id="cookie-settings-title" className="text-base font-black text-slate-900">
                  Настройки файлов cookie и трекинга
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                aria-label="Закрыть настройки cookie"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs text-slate-700">
              {/* Category 1: Essential */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-bold text-slate-900 flex items-center space-x-2">
                    <span>Технические cookie (Обязательные)</span>
                    <span className="text-[10px] text-emerald-700 font-bold bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                      Всегда активны
                    </span>
                  </div>
                  <p className="text-slate-500 text-[11px]">
                    Обеспечивают сессию, безопасное депонирование эскроу-траншей и защиту от CSRF-атак.
                  </p>
                </div>
                <input type="checkbox" checked disabled className="w-4 h-4 rounded text-emerald-600" />
              </div>

              {/* Category 2: Analytics */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-bold text-slate-900">Аналитика и веб-визор (Анонимно)</div>
                  <p className="text-slate-500 text-[11px]">
                    Сбор обезличенной статистики посещаемости с автоматической маскировкой IP-адресов
                    в соответствии с политикой конфиденциальности.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.analytics}
                  onChange={(e) =>
                    setPreferences({ ...preferences, analytics: e.target.checked })
                  }
                  className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
              </div>

              {/* Category 3: Marketing */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-bold text-slate-900">Рекламные сервисы (ФЗ-38)</div>
                  <p className="text-slate-500 text-[11px]">
                    Персонализация предложений по дисконтным лотам уступки и скидкам банков.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.marketing}
                  onChange={(e) =>
                    setPreferences({ ...preferences, marketing: e.target.checked })
                  }
                  className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                className="px-4 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() =>
                  handleSavePreferences({
                    ...preferences,
                    updatedAt: new Date().toISOString(),
                  })
                }
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md cursor-pointer"
              >
                Сохранить настройки
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
