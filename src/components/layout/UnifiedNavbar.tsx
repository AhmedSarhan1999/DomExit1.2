import React, { useState, useRef, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useLanguage } from '../../i18n/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { usePublicChannelsStore } from '../../stores/usePublicChannelsStore';
import { useAiFeatureFlags } from '../../hooks/useAiFeatureFlags';
import { 
  ShieldCheck, 
  User, 
  Menu, 
  X, 
  ArrowUpRight, 
  ChevronDown, 
  Briefcase, 
  Crown, 
  Building2,
  Sparkles,
  CheckCircle2,
  Lock,
  Send
} from 'lucide-react';

export const UnifiedNavbar: React.FC = () => {
  const { language, setLanguage, t } = useLanguage();
  const { user, isAuthenticated, openAuthModal, switchRole } = useAuth();
  const { channels } = usePublicChannelsStore();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (language !== 'ru') {
      setLanguage('ru');
    }
  }, [language, setLanguage]);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [roleSwitcherOpen, setRoleSwitcherOpen] = useState(false);
  const [servicesDropdownOpen, setServicesDropdownOpen] = useState(false);
  const [hasStaffAccess, setHasStaffAccess] = useState<boolean>(false);
  const { isFeatureEnabled } = useAiFeatureFlags();
  const isJournalVisible = isFeatureEnabled('publicJournalSeo');

  const dropdownRef = useRef<HTMLDivElement>(null);
  const roleSwitcherRef = useRef<HTMLDivElement>(null);

  const isActive = (path: string) => location.pathname === path;

  // Core Operational & Client Roles
  const roleOptions: Array<{
    id: 'owner' | 'employee' | 'buyer' | 'seller';
    title: string;
    badge: string;
    subtitle: string;
    icon: string;
    targetPath: string;
  }> = [
    {
      id: 'owner',
      title: 'Владелец платформы',
      badge: 'Владелец',
      subtitle: 'Выручка 2.5%, назначения, полный доступ',
      icon: '👑',
      targetPath: '/admin/dashboard',
    },
    {
      id: 'employee',
      title: 'Сотрудник / Куратор',
      badge: 'Куратор',
      subtitle: 'Правовой аудит (5 разделов), упаковка, отбор',
      icon: '👨‍💼',
      targetPath: '/admin/dashboard',
    },
    {
      id: 'buyer',
      title: 'Покупатель',
      badge: 'Покупатель',
      subtitle: 'Buy-Box, заявки и сделки',
      icon: '🔍',
      targetPath: '/portal?tab=buyer',
    },
    {
      id: 'seller',
      title: 'Продавец',
      badge: 'Продавец',
      subtitle: 'Мои объекты и выход из ДДУ',
      icon: '🏠',
      targetPath: '/portal?tab=seller',
    },
  ];

  const formatRoleCount = (n: number) => {
    if (n % 10 === 1 && n % 100 !== 11) return `${n} роль`;
    if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) return `${n} роли`;
    return `${n} ролей`;
  };

  const userRolesSet = new Set([
    ...(user?.roles || []),
    ...(user?.role ? [user.role] : []),
    ...(user?.activeRole ? [user.activeRole] : []),
  ]);
  const visibleRoleOptions = roleOptions.filter((o) => userRolesSet.has(o.id as any));
  const canSwitchRole = Boolean(user && visibleRoleOptions.length >= 2);
  const currentRoleOption =
    visibleRoleOptions.find((o) => o.id === user?.activeRole) ||
    visibleRoleOptions.find((o) => o.id === user?.role) ||
    visibleRoleOptions[0];

  // Verify staff / owner access strictly from session roles (zero 403 /api/data/employees calls on public pages)
  useEffect(() => {
    if (!isAuthenticated || !user) {
      setHasStaffAccess(false);
      return;
    }
    const hasAccess =
      user.role === 'owner' ||
      user.role === 'admin' ||
      user.role === 'employee' ||
      user.activeRole === 'owner' ||
      user.activeRole === 'employee' ||
      Boolean(user.roles?.includes('owner')) ||
      Boolean(user.roles?.includes('admin' as any)) ||
      Boolean(user.roles?.includes('employee'));
    setHasStaffAccess(hasAccess);
  }, [isAuthenticated, user?.role, user?.activeRole, user?.roles]);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setServicesDropdownOpen(false);
      }
      if (roleSwitcherRef.current && !roleSwitcherRef.current.contains(event.target as Node)) {
        setRoleSwitcherOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('domexit:admin_drawer_toggle', { detail: { open: mobileMenuOpen } })
      );
    }
    return () => {
      if (typeof window !== 'undefined' && mobileMenuOpen) {
        window.dispatchEvent(
          new CustomEvent('domexit:admin_drawer_toggle', { detail: { open: false } })
        );
      }
    };
  }, [mobileMenuOpen]);

  const handleProfileClick = () => {
    if (isAuthenticated) {
      navigate('/portal');
    } else {
      openAuthModal(
        'Войдите в систему для доступа к вашему единому кабинету дольщика и отслеживания сделок',
        () => navigate('/portal')
      );
    }
  };

  const handleRoleSelect = (opt: typeof roleOptions[0]) => {
    switchRole(opt.id);
    setRoleSwitcherOpen(false);
    navigate(opt.targetPath);
  };

  const handleServicesSelect = (role: 'owner' | 'employee') => {
    switchRole(role);
    setServicesDropdownOpen(false);
    navigate('/admin/dashboard');
  };

  return (
    <header className="domexit-global-header sticky top-0 z-50 bg-[#0F172A]/95 backdrop-blur-md text-slate-100 border-b border-slate-800 shadow-md transition-all min-w-0 max-w-full overflow-x-clip">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 min-w-0">
        <div className="domexit-global-header-inner flex items-center justify-between h-14 sm:h-20 gap-2 min-w-0">
          
          {/* Left: Brand Logo & Emerald Badge */}
          <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0 shrink-1 overflow-hidden">
            <Link to="/" className="min-h-[44px] flex items-center space-x-2.5 sm:space-x-3 group min-w-0">
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-emerald-600 p-0.5 shadow-md shadow-emerald-900/40 group-hover:scale-105 transition-transform flex items-center justify-center shrink-0">
                <span className="font-extrabold text-white tracking-wider text-lg sm:text-xl">D</span>
              </div>
              <div className="flex flex-col min-w-0 overflow-hidden">
                <div className="flex items-center space-x-1.5 sm:space-x-2 min-w-0">
                  <span className="text-lg sm:text-2xl font-black tracking-tight text-white truncate">DomExit</span>
                  <span className="hidden 2xl:inline-flex bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-xs font-bold px-1.5 sm:px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0">
                    {t.brandTagline}
                  </span>
                </div>
                <span className="text-xs text-slate-400 font-medium hidden 2xl:block truncate">
                  Выход из ДДУ и рассрочек 0% наценки
                </span>
              </div>
            </Link>
          </div>

          {/* Center: Main Navigation (Unified single xl breakpoint >=1280px) */}
          <nav className="hidden xl:flex items-center space-x-0.5 2xl:space-x-1.5 shrink-0">
            <Link
              to="/sellers"
              className={`px-2.5 2xl:px-3 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                isActive('/sellers')
                  ? 'bg-slate-800 text-emerald-400 border border-slate-700'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {t.nav.sellers}
            </Link>
            <Link
              to="/opportunities"
              className={`px-2.5 2xl:px-3 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                isActive('/opportunities')
                  ? 'bg-slate-800 text-emerald-400 border border-slate-700'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {t.nav.catalog}
            </Link>
            <Link
              to="/how-it-works"
              className={`px-2.5 2xl:px-3 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                isActive('/how-it-works')
                  ? 'bg-slate-800 text-emerald-400 border border-slate-700'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {t.nav.howItWorks}
            </Link>
            <Link
              to="/story"
              className={`px-2.5 2xl:px-3 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                isActive('/story')
                  ? 'bg-slate-800 text-emerald-400 border border-slate-700'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {t.nav.story}
            </Link>

            {isJournalVisible && (
              <Link
                to="/journal"
                className={`px-2.5 2xl:px-3 py-2 rounded-xl text-xs font-bold transition-colors whitespace-nowrap ${
                  isActive('/journal')
                    ? 'bg-slate-800 text-indigo-400 border border-slate-700'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
                }`}
              >
                Журнал
              </Link>
            )}

            {/* Operational Services Dropdown */}
            {hasStaffAccess && (
              <div className="relative" ref={dropdownRef}>
                <button
                  type="button"
                  onClick={() => setServicesDropdownOpen(!servicesDropdownOpen)}
                  className={`px-2.5 2xl:px-3 py-2 rounded-xl text-xs font-bold transition-colors flex items-center space-x-1.5 cursor-pointer whitespace-nowrap ${
                    location.pathname.startsWith('/admin')
                      ? 'bg-amber-950/80 text-amber-300 border border-amber-600/70'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
                  }`}
                >
                  <span>Управление</span>
                  <span className="px-1.5 py-0.2 bg-amber-500/20 text-amber-300 text-xs font-bold rounded border border-amber-500/30">
                    PRO
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                </button>

                {servicesDropdownOpen && (
                  <div className="absolute top-full mt-2 w-68 bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-2 z-50 animate-fade-in space-y-1 text-slate-100">
                    <div className="px-3 py-2 text-xs font-bold text-slate-400 uppercase tracking-wider border-b border-slate-800">
                      Операционные кабинеты:
                    </div>
                    
                    <button
                      type="button"
                      onClick={() => handleServicesSelect('owner')}
                      className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-indigo-950/70 text-slate-200 hover:text-indigo-200 transition-colors flex items-start space-x-3 cursor-pointer group"
                    >
                      <Crown className="w-4 h-4 text-indigo-400 mt-0.5 shrink-0 group-hover:scale-110 transition-transform" />
                      <div>
                        <div className="text-xs font-bold text-white">
                          Панель Владельца
                        </div>
                        <div className="text-xs text-slate-400 leading-tight">
                          Выручка 2.5%, назначения и настройки
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleServicesSelect('employee')}
                      className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-emerald-950/70 text-slate-200 hover:text-emerald-200 transition-colors flex items-start space-x-3 cursor-pointer group"
                    >
                      <Briefcase className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0 group-hover:scale-110 transition-transform" />
                      <div>
                        <div className="text-xs font-bold text-white">
                          Кабинет Сотрудника
                        </div>
                        <div className="text-xs text-slate-400 leading-tight">
                          Назначенные лоты, заявки и эскроу
                        </div>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            )}
          </nav>

          {/* Right: Instant Role Switcher (visible on lg+), Direct Actions, Language & Profile */}
          <div className="flex items-center space-x-1.5 2xl:space-x-2.5 shrink-0">
            
            {/* MISSION 2.1: Instant Account & Role Switcher */}
            {canSwitchRole && currentRoleOption && (
              <div className="hidden lg:block relative" ref={roleSwitcherRef}>
                <button
                  type="button"
                  onClick={() => setRoleSwitcherOpen(!roleSwitcherOpen)}
                  className="h-9 px-2.5 2xl:px-3 rounded-xl bg-gradient-to-r from-indigo-950 via-slate-900 to-indigo-950 hover:from-indigo-900 hover:to-indigo-900 border border-indigo-500/50 text-indigo-200 text-xs font-bold transition-all flex items-center space-x-1.5 2xl:space-x-2 shadow-xs cursor-pointer group"
                  title="Сменить аккаунт / Роль платформы"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-400 group-hover:rotate-12 transition-transform shrink-0" />
                  <span className="hidden 2xl:inline text-slate-400 text-xs">Роль:</span>
                  <span className="text-white font-extrabold flex items-center space-x-1 truncate max-w-[110px]">
                    <span>{currentRoleOption.icon}</span>
                    <span className="truncate">{currentRoleOption.badge.replace(/^[^\w\sа-яА-ЯёЁ]+/, '') || currentRoleOption.title}</span>
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                </button>

                {roleSwitcherOpen && (
                  <div className="absolute right-0 top-full mt-2 w-80 bg-slate-900/98 border border-slate-700/80 rounded-2xl shadow-2xl p-2.5 z-50 animate-fade-in space-y-1 text-slate-100 backdrop-blur-xl">
                    <div className="px-3 py-2 text-xs font-bold text-slate-400 uppercase tracking-wider border-b border-slate-800 flex items-center justify-between">
                      <span>Сменить аккаунт / Роль:</span>
                      <span className="text-xs text-emerald-400 font-mono">{formatRoleCount(visibleRoleOptions.length)}</span>
                    </div>

                    <div className="max-h-[380px] overflow-y-auto space-y-1 pt-1">
                      {visibleRoleOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleRoleSelect(opt)}
                          className={`w-full text-left p-2.5 rounded-xl transition-all flex items-start space-x-3 cursor-pointer ${
                            user?.activeRole === opt.id
                              ? 'bg-emerald-950/60 border border-emerald-500/40 text-emerald-200'
                              : 'hover:bg-slate-800/80 text-slate-200'
                          }`}
                        >
                          <span className="text-xl shrink-0 mt-0.5">{opt.icon}</span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-white">{opt.title}</span>
                              <span className="text-xs font-mono font-semibold px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                                {opt.badge}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 leading-tight mt-0.5 truncate">
                              {opt.subtitle}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="hidden xl:flex items-center space-x-1.5 2xl:space-x-2.5 shrink-0">
            {/* Dynamic Telegram Channel Shortcut */}
            <a
              href={channels.telegramChannelUrl}
              target="_blank"
              rel="noreferrer"
              title="Telegram-канал проверенных лотов"
              className="hidden 2xl:inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-sky-300 text-xs font-bold transition-all"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Telegram</span>
            </a>

            {/* "Want to Buy" Button */}
            <Link
              to="/opportunities"
              className="h-9 px-2.5 2xl:px-3.5 rounded-xl text-xs font-bold text-slate-200 bg-slate-800/80 hover:bg-slate-700 border border-slate-700 shadow-xs transition-colors flex items-center justify-center whitespace-nowrap"
            >
              {t.nav.wantBuy}
            </Link>

            {/* Prominent Emerald Green "Want to Sell" Button */}
            <Link
              to="/sellers"
              className="h-9 px-3 2xl:px-4 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 shadow-sm shadow-emerald-900/40 hover:shadow-emerald-900/60 transition-all flex items-center justify-center space-x-1.5 whitespace-nowrap"
            >
              <span>{t.nav.wantSell}</span>
              <ArrowUpRight className="w-3.5 h-3.5 stroke-[2.5]" />
            </Link>

            {/* Unified Client Profile / Portal Button */}
            <button
              type="button"
              onClick={handleProfileClick}
              title={
                isAuthenticated
                  ? `Кабинет: ${user?.name}`
                  : 'Войти / Вход'
              }
              className={`h-9 px-2.5 2xl:px-3 rounded-xl border transition-all flex items-center space-x-1.5 2xl:space-x-2 cursor-pointer ${
                isAuthenticated 
                  ? location.pathname.startsWith('/portal')
                    ? 'bg-emerald-900/90 border-emerald-400 text-emerald-200 ring-2 ring-emerald-500/40 shadow-xs'
                    : 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300 hover:bg-emerald-900/60 shadow-xs'
                  : 'bg-slate-800/90 border-slate-700 hover:border-slate-600 text-slate-200 hover:text-white shadow-xs'
              }`}
            >
              <User className={`w-4 h-4 ${isAuthenticated ? 'text-emerald-400' : 'text-slate-400'}`} />
              <span className="text-xs font-bold truncate max-w-[90px]">
                {isAuthenticated ? user?.name.split(' ')[0] : 'Войти'}
              </span>
            </button>
            </div>

          {/* Mobile Hamburger & Compact Actions (<xl / <1280px) */}
          <div className="flex xl:hidden items-center space-x-1.5 sm:space-x-2 shrink-0">
            {isAuthenticated && (
              <button
                type="button"
                onClick={handleProfileClick}
                aria-label="Личный кабинет"
                title={user?.name || 'Личный кабинет'}
                className="min-w-[44px] min-h-[44px] px-2 rounded-xl bg-emerald-950/80 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <span className="w-6 h-6 rounded-full bg-emerald-600 text-white text-xs font-black flex items-center justify-center shrink-0">
                  {(user?.name || 'U').trim().charAt(0).toUpperCase()}
                </span>
                <span className="hidden sm:inline truncate max-w-[80px]">{user?.name?.split(' ')[0]}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="min-w-[44px] min-h-[44px] p-2 rounded-xl bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer flex items-center justify-center shrink-0"
              aria-label="Открыть меню"
            >
              {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>
          </div>

        </div>
      </div>

      {/* Mobile / Tablet Drawer Menu (<xl) */}
      {mobileMenuOpen && (
        <div className="xl:hidden bg-[#0F172A] border-b border-slate-800 px-4 pt-3 pb-6 space-y-2 shadow-2xl animate-fade-in text-white max-h-[80vh] overflow-y-auto">
          <Link
            to="/sellers"
            onClick={() => setMobileMenuOpen(false)}
            className={`min-h-[44px] flex items-center px-3 py-2.5 rounded-xl text-sm font-bold transition-colors ${
              isActive('/sellers')
                ? 'text-emerald-300 bg-emerald-950/60 border border-emerald-500/40'
                : 'text-slate-200 hover:bg-slate-800'
            }`}
          >
            {t.nav.sellers} (0% комиссии)
          </Link>
          <Link
            to="/opportunities"
            onClick={() => setMobileMenuOpen(false)}
            className={`min-h-[44px] flex items-center px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${
              isActive('/opportunities')
                ? 'text-emerald-300 bg-emerald-950/60 border border-emerald-500/40'
                : 'text-slate-200 hover:bg-slate-800'
            }`}
          >
            {t.nav.catalog}
          </Link>
          <Link
            to="/how-it-works"
            onClick={() => setMobileMenuOpen(false)}
            className={`min-h-[44px] flex items-center px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${
              isActive('/how-it-works')
                ? 'text-emerald-300 bg-emerald-950/60 border border-emerald-500/40'
                : 'text-slate-200 hover:bg-slate-800'
            }`}
          >
            {t.nav.howItWorks}
          </Link>
          <Link
            to="/story"
            onClick={() => setMobileMenuOpen(false)}
            className={`min-h-[44px] flex items-center px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${
              isActive('/story')
                ? 'text-emerald-300 bg-emerald-950/60 border border-emerald-500/40'
                : 'text-slate-200 hover:bg-slate-800'
            }`}
          >
            {t.nav.story}
          </Link>
          {isJournalVisible && (
            <Link
              to="/journal"
              onClick={() => setMobileMenuOpen(false)}
              className={`min-h-[44px] flex items-center px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${
                isActive('/journal')
                  ? 'text-indigo-300 bg-indigo-950/60 border border-indigo-500/40'
                  : 'text-slate-200 hover:bg-slate-800'
              }`}
            >
              Журнал
            </Link>
          )}

          {/* Mobile Client Portal Link */}
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              handleProfileClick();
            }}
            className={`w-full min-h-[44px] text-left flex items-center px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${
              location.pathname.startsWith('/portal')
                ? 'text-emerald-300 bg-emerald-950/60 border border-emerald-500/40'
                : 'text-slate-200 hover:bg-slate-800'
            }`}
          >
            {isAuthenticated
              ? 'Личный кабинет'
              : 'Войти / Личный кабинет'}
          </button>

          {/* Mobile Quick Actions: Telegram Channel */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
            {channels.telegramChannelUrl && (
              <a
                href={channels.telegramChannelUrl}
                target="_blank"
                rel="noreferrer"
                onClick={() => setMobileMenuOpen(false)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-sky-300 text-xs font-bold inline-flex items-center space-x-2"
              >
                <Send className="w-4 h-4" />
                <span>Telegram-канал</span>
              </a>
            )}
          </div>

          {/* Mobile Role Switcher */}
          {canSwitchRole && currentRoleOption && (
            <div className="pt-2 border-t border-slate-800 space-y-1">
              <div className="text-xs font-bold text-slate-400 uppercase px-3 py-1 flex items-center justify-between">
                <span>Быстрая смена роли:</span>
                <span className="text-emerald-400 font-mono">{formatRoleCount(visibleRoleOptions.length)}</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 pt-1">
                {visibleRoleOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      handleRoleSelect(opt);
                    }}
                    className={`min-h-[44px] p-2 rounded-xl text-left text-xs font-bold flex items-center space-x-2 border transition-all ${
                      user?.activeRole === opt.id
                        ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-300'
                        : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span className="text-base">{opt.icon}</span>
                    <span className="truncate">{opt.badge}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </header>
  );
};
