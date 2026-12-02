import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useLanguage } from '../../i18n/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { hasEmployeeModuleAccess, StaffModuleKey } from '../../utils/rbacUi';
import {
  LayoutDashboard,
  GitPullRequest,
  FileText,
  PackageCheck,
  Scale,
  Users,
  Building2,
  Bot,
  Search,
  ExternalLink,
  Menu,
  X,
  Crown,
  Briefcase,
  UserCheck,
} from 'lucide-react';

export const AdminSidebar: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { language } = useLanguage();
  const { user, switchRole } = useAuth();
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');
  const [isBlockingModalOpen, setIsBlockingModalOpen] = useState(false);

  useEffect(() => {
    const handleModalToggle = (e: any) => {
      setIsBlockingModalOpen(Boolean(e.detail?.open));
    };
    window.addEventListener('domexit:blocking_modal_toggle', handleModalToggle);
    window.addEventListener('domexit:legal_wall_toggle', handleModalToggle);
    return () => {
      window.removeEventListener('domexit:blocking_modal_toggle', handleModalToggle);
      window.removeEventListener('domexit:legal_wall_toggle', handleModalToggle);
    };
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('domexit:admin_drawer_toggle', { detail: { open: mobileDrawerOpen } })
      );
    }
    return () => {
      if (typeof window !== 'undefined' && mobileDrawerOpen) {
        window.dispatchEvent(
          new CustomEvent('domexit:admin_drawer_toggle', { detail: { open: false } })
        );
      }
    };
  }, [mobileDrawerOpen]);

  const isEmployee = Boolean(user && user.activeRole === 'employee');
  const isOwner = Boolean(
    user &&
      (user.activeRole === 'owner' ||
        user.activeRole === 'admin' ||
        user.role === 'owner' ||
        user.role === 'admin' ||
        user.roles?.includes('owner'))
  );

  const allNavItems: Array<{
    path: string;
    matchPrefix: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    roles: string[];
    moduleKey: StaffModuleKey;
  }> = [
    {
      path: '/admin/dashboard',
      matchPrefix: '/admin/dashboard',
      label: isOwner
        ? language === 'ru'
          ? 'Дашборд Владельца'
          : 'Owner Dashboard'
        : language === 'ru'
        ? 'Мои назначенные объекты'
        : 'My Assigned Lots',
      icon: LayoutDashboard,
      roles: ['owner', 'employee'],
      moduleKey: 'dashboard',
    },
    {
      path: '/admin/pipeline',
      matchPrefix: '/admin/pipeline',
      label: isOwner
        ? language === 'ru'
          ? 'Воронка всех сделок'
          : 'Platform Pipeline'
        : language === 'ru'
        ? 'Моя воронка сделок'
        : 'My Deal Pipeline',
      icon: GitPullRequest,
      roles: ['owner', 'employee'],
      moduleKey: 'pipeline',
    },
    {
      path: '/admin/matchmaker',
      matchPrefix: '/admin/matchmaker',
      label: isOwner
        ? language === 'ru'
          ? 'Матчмейкер и Очередь'
          : 'Matchmaker & Queue'
        : language === 'ru'
        ? 'Матчмейкер (Заявки на мои лоты)'
        : 'My Lots Buyer Offers',
      icon: Users,
      roles: ['owner', 'employee'],
      moduleKey: 'matchmaker',
    },
    {
      path: '/admin/packaging',
      matchPrefix: '/admin/packaging',
      label: language === 'ru' ? 'Каталог и упаковка лотов' : 'Packaging Studio',
      icon: PackageCheck,
      roles: ['owner', 'employee'],
      moduleKey: 'packaging',
    },
    {
      path: '/admin/legal-audit',
      matchPrefix: '/admin/legal-audit',
      label: language === 'ru' ? 'Юридический аудит (5 разделов)' : 'Legal Audit (5 Sections)',
      icon: Scale,
      roles: ['owner', 'employee'],
      moduleKey: 'legal_audit',
    },
    {
      path: '/admin/closing',
      matchPrefix: '/admin/closing',
      label: language === 'ru' ? 'Сделки в банках (Эскроу)' : 'Bank Escrow Closing',
      icon: Building2,
      roles: ['owner', 'employee'],
      moduleKey: 'closing',
    },
    {
      path: '/admin/brokers',
      matchPrefix: '/admin/brokers',
      label: language === 'ru' ? 'Сеть брокеров и агентов' : 'Brokers & Agent Network',
      icon: Users,
      roles: ['owner'],
      moduleKey: 'brokers',
    },
  ];

  const visibleNavItems = allNavItems.filter((item) => {
    const allowedByRole =
      isEmployee || (!isOwner && user?.role === 'employee')
        ? item.roles.includes('employee') && hasEmployeeModuleAccess(user, item.moduleKey)
        : true;
    if (!allowedByRole) return false;
    const q = quickSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.path.toLowerCase().includes(q)
    );
  });

  const isActive = (prefix: string) => location.pathname.startsWith(prefix);

  const handleQuickSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = quickSearch.trim();
    if (!q) return;
    const normalized = q.replace(/^#/, '');
    if (/^DEAL-/i.test(normalized)) {
      navigate(`/admin/closing/${normalized.toUpperCase()}`);
    } else {
      navigate(`/admin/pipeline?q=${encodeURIComponent(q)}`);
    }
    setMobileDrawerOpen(false);
  };

  const displayName =
    user?.name || (isOwner ? 'Владелец платформы' : 'Куратор DomExit');
  const initials = displayName
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] || '')
    .join('')
    .toUpperCase();

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white text-slate-700">
      {/* Brand Header */}
      <div className="h-20 flex items-center justify-between px-6 border-b border-slate-200">
        <Link to="/" className="flex items-center space-x-2">
          <span className="text-xl font-black text-slate-900 tracking-tight">DomExit</span>
          <span className="bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold px-1.5 py-0.5 rounded uppercase">
            {isOwner ? 'OWNER / CEO' : 'STAFF / CURATOR'}
          </span>
        </Link>
        <Link to="/" title="Открыть сайт" className="text-slate-400 hover:text-slate-700">
          <ExternalLink className="w-4 h-4" />
        </Link>
      </div>

      {/* Role Indicator */}
      <div className="p-3 bg-slate-50 border-b border-slate-200">
        <div className="flex items-center space-x-2">
          {isOwner ? (
            <Crown className="w-4 h-4 text-indigo-600 shrink-0" />
          ) : (
            <Briefcase className="w-4 h-4 text-emerald-600 shrink-0" />
          )}
          <div className="text-[11px] font-bold truncate">
            {isOwner ? '👑 Владелец платформы' : '👔 Куратор (Сотрудник)'}
          </div>
        </div>
        <p className="text-[10px] text-slate-400 mt-1">
          {isOwner
            ? 'Полный доступ: выручка 2.5%, новые заявки, назначение сотрудников'
            : 'Рабочий контур: только назначенные вам объекты и заявки'}
        </p>
      </div>

      {/* Quick Search */}
      <form onSubmit={handleQuickSearchSubmit} className="p-4">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={quickSearch}
            onChange={(e) => setQuickSearch(e.target.value)}
            placeholder={language === 'ru' ? 'Поиск лота (#U-...) или ФИО...' : 'Search lot or name...'}
            className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-9 pr-3 py-1.5 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </form>

      {/* Nav Links */}
      <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
        {visibleNavItems.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.matchPrefix);
          return (
            <Link
              key={item.path}
              to={item.path}
              onClick={() => setMobileDrawerOpen(false)}
              className={`flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
                active
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Icon className={`w-4 h-4 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
              <span>{item.label}</span>
            </Link>
          );
        })}

        <div className="pt-4 pb-2 px-3">
          <span className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
            {language === 'ru' ? 'Журналы и комплаенс' : 'Logs & Compliance'}
          </span>
        </div>

        {/* Архив сделок и журнал решений */}
        <Link
          to="/admin/archive-logs"
          onClick={() => setMobileDrawerOpen(false)}
          className={`flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
            isActive('/admin/archive-logs')
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80 shadow-2xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <FileText className="w-4 h-4 text-emerald-600" />
          <span>{language === 'ru' ? 'Архив сделок и журнал решений' : 'Deals Archive & Audit Logs'}</span>
        </Link>

        {/* Мой профиль куратора */}
        <Link
          to="/admin/profile"
          onClick={() => setMobileDrawerOpen(false)}
          className={`flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
            isActive('/admin/profile')
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80 shadow-2xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <UserCheck className="w-4 h-4 text-indigo-600" />
          <span>{language === 'ru' ? 'Мой профиль куратора' : 'My Curator Profile'}</span>
        </Link>
      </nav>

      {/* Bottom Compliance Indicator */}
      <div className="p-4 border-t border-slate-200 bg-slate-50/80">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-600 flex items-center space-x-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>ЕИСЖС (Наш.дом.рф)</span>
          </span>
          <span className="text-emerald-700 font-bold">Активна</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden md:flex w-64 bg-white border-r border-slate-200 text-slate-700 flex-col shrink-0 min-h-screen">
        {sidebarContent}
      </aside>

      {!isBlockingModalOpen && (
        <div className="md:hidden sticky top-0 z-30 h-14 px-3 w-full bg-white/95 backdrop-blur-md border-b border-slate-200 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            className="min-h-[44px] px-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 hover:bg-slate-100 flex items-center space-x-2 cursor-pointer"
            aria-label="Открыть меню CRM"
          >
            <Menu className="w-5 h-5 text-emerald-600" />
            <span className="text-xs font-bold">Меню CRM</span>
          </button>
          <Link to="/" className="text-sm font-black text-slate-900 tracking-tight">
            DomExit <span className="text-[10px] font-bold text-amber-700 uppercase">CRM</span>
          </Link>
        </div>
      )}

      {mobileDrawerOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <div className="relative w-72 max-w-[85vw] bg-white h-full shadow-2xl z-10 flex flex-col">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(false)}
              aria-label="Закрыть меню CRM"
              className="absolute top-3 right-3 min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-500 hover:text-slate-700 rounded-full hover:bg-slate-100 z-20 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
};
