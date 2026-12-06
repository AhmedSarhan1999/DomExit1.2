import React, { useState, useEffect } from 'react';
import { useLanguage } from '../../i18n/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { Bell, User, Settings, LogOut } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { UserProfileModal } from '../profile/UserProfileModal';
import { apiClient } from '../../services/apiClient';
import { isOwnerUser } from '../../utils/rbacUi';

interface AdminHeaderProps {
  title: string;
  subtitle?: string;
}

export const AdminHeader: React.FC<AdminHeaderProps> = ({ title, subtitle }) => {
  const navigate = useNavigate();
  const { language, setLanguage } = useLanguage();
  const { user, logout } = useAuth();
  const isOwner = isOwnerUser(user);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  const handleLogout = async () => {
    try {
      await logout();
    } finally {
      navigate('/');
    }
  };

  const [ydbStatus, setYdbStatus] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
    error?: string;
  } | null>(null);
  const [isCheckingYdb, setIsCheckingYdb] = useState(false);

  const checkYdb = async () => {
    setIsCheckingYdb(true);
    const start = performance.now();
    try {
      const res = await apiClient.get<{ ok: boolean; env: string; region: string }>('/api/health');
      const latencyMs = Math.round(performance.now() - start);
      setYdbStatus({
        ok: res.ok,
        message: `Yandex Cloud (${res.region || 'ru-central1'}) [${res.env || 'live'}]`,
        latencyMs,
      });
    } catch (err: any) {
      setYdbStatus({
        ok: false,
        message: language === 'ru' ? 'Сбой соединения с сервером' : 'Server connection failure',
        error: err?.message,
      });
    } finally {
      setIsCheckingYdb(false);
    }
  };

  useEffect(() => {
    checkYdb();
  }, []);

  return (
    <>
      <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-4 space-y-2">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight break-words">
              {title}
            </h1>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
            {/* Active RU/EN Language Toggle */}
            <button
              type="button"
              data-testid="admin-lang-toggle"
              onClick={() => setLanguage(language === 'ru' ? 'en' : 'ru')}
              title={language === 'ru' ? 'Switch interface to English' : 'Переключить интерфейс на русский'}
              aria-label={language === 'ru' ? 'Switch interface to English' : 'Переключить интерфейс на русский'}
              className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
            >
              <span className={language === 'ru' ? 'text-emerald-700 font-black' : 'text-slate-400'}>RU</span>
              <span className="text-slate-300">/</span>
              <span className={language === 'en' ? 'text-emerald-700 font-black' : 'text-slate-400'}>EN</span>
            </button>
            {/* Clean Platform Service Status Indicator */}
            <button
              type="button"
              onClick={checkYdb}
              disabled={isCheckingYdb}
              title={language === 'ru' ? 'Нажмите для проверки статуса сервисов' : 'Click to check service health'}
              aria-label={language === 'ru' ? 'Проверить статус сервисов платформы' : 'Check platform service status'}
              className={`hidden sm:inline-flex items-center space-x-2 px-3 py-1.5 rounded-lg border text-xs font-bold transition-all cursor-pointer shadow-2xs ${
                ydbStatus?.ok
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 hover:bg-emerald-500/20'
                  : ydbStatus === null
                  ? 'bg-slate-100 border-slate-200 text-slate-600'
                  : 'bg-rose-50 border-rose-300 text-rose-700 hover:bg-rose-100'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  ydbStatus?.ok
                    ? 'bg-emerald-500'
                    : ydbStatus === null
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-rose-600'
                }`}
              />
              <span>
                {isCheckingYdb
                  ? language === 'ru'
                    ? 'Синхронизация сервисов...'
                    : 'Syncing services...'
                  : ydbStatus?.ok
                  ? language === 'ru'
                    ? 'Сервисы платформы активны'
                    : 'Platform services active'
                  : ydbStatus
                  ? language === 'ru'
                    ? 'Сбой подключения к данным'
                    : 'Data connection error'
                  : language === 'ru'
                  ? 'Инициализация...'
                  : 'Initializing...'}
              </span>
            </button>

            {/* Notification Bell -> Archive Logs (Owner Only) */}
            {isOwner && (
              <Link
                to="/admin/archive-logs"
                title={language === 'ru' ? 'Журнал решений и уведомлений' : 'Audit Logs & Alerts'}
                aria-label={language === 'ru' ? 'Журнал решений и уведомлений' : 'Audit Logs & Alerts'}
                className="relative p-2 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 hover:text-slate-900 hover:bg-slate-200 transition-colors cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                <span className="absolute top-1 right-1 w-2 h-2 bg-emerald-500 rounded-full" />
              </Link>
            )}

            {/* Personal Profile & Security Modal Button */}
            <button
              type="button"
              onClick={() => setIsProfileModalOpen(true)}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-all cursor-pointer shadow-xs"
              title={language === 'ru' ? 'Настройки профиля и безопасность' : 'Profile & Security Settings'}
            >
              <User className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden md:inline">
                {user?.name ? user.name.split(' ')[0] : language === 'ru' ? 'Профиль' : 'Profile'}
              </span>
              <Settings className="w-3 h-3 text-slate-400 ml-0.5" />
            </button>

            {/* Prominent LogOut Button */}
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-bold transition-all cursor-pointer shadow-2xs"
              title={language === 'ru' ? 'Выйти из учетной записи' : 'Sign out'}
            >
              <LogOut className="w-3.5 h-3.5 text-rose-600" />
              <span>{language === 'ru' ? 'Выйти' : 'Sign Out'}</span>
            </button>
          </div>
        </div>
      </div>

      <UserProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
      />
    </>
  );
};
