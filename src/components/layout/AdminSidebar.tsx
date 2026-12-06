import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useLanguage } from '../../i18n/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { isOwnerUser, hasEmployeeModuleAccess, StaffModuleKey } from '../../utils/rbacUi';
import { apiClient } from '../../services/apiClient';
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
  Trash2,
} from 'lucide-react';

export const AdminSidebar: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { language } = useLanguage();
  const { user, switchRole } = useAuth();
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoaded, setSearchLoaded] = useState(false);
  const [searchLots, setSearchLots] = useState<any[]>([]);
  const [searchDeals, setSearchDeals] = useState<any[]>([]);
  const [searchUsers, setSearchUsers] = useState<any[]>([]);
  const [isBlockingModalOpen, setIsBlockingModalOpen] = useState(false);
  const searchContainerRef = useRef<HTMLFormElement>(null);
  const searchSeqRef = useRef(0);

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

  const isOwner = isOwnerUser(user);
  const isEmployee = !isOwner && Boolean(user && (user.activeRole === 'employee' || user.role === 'employee'));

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
    return allowedByRole;
  });

  const runBackendSearch = async (rawQuery: string) => {
    const seq = ++searchSeqRef.current;
    const cleanQ = rawQuery.trim().replace(/^#/, '');
    setSearchLoading(true);
    try {
      const [lotsSearchRes, lotsAllRes, dealsRes, usersRes] = await Promise.all([
        cleanQ
          ? apiClient
              .get<{ items?: any[] }>(
                `/api/data/lots?limit=500&search=${encodeURIComponent(cleanQ)}`,
                { skipCache: true }
              )
              .catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
        apiClient
          .get<{ items?: any[] }>('/api/data/lots?limit=500', { skipCache: true })
          .catch(() => ({ items: [] })),
        apiClient
          .get<{ items?: any[] }>('/api/data/deals?limit=500', { skipCache: true })
          .catch(() => ({ items: [] })),
        isOwner
          ? apiClient
              .get<{ items?: any[] }>('/api/data/users?limit=500', { skipCache: true })
              .catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
      ]);
      if (seq !== searchSeqRef.current) return;

      const lotMap = new Map<string, any>();
      for (const l of [
        ...(Array.isArray(lotsAllRes?.items) ? lotsAllRes.items : []),
        ...(Array.isArray(lotsSearchRes?.items) ? lotsSearchRes.items : []),
      ]) {
        if (!l) continue;
        const code = String(l.lotCode || l.id || '').trim().toUpperCase();
        if (code) lotMap.set(code, l);
      }

      setSearchLots(Array.from(lotMap.values()));
      setSearchDeals(Array.isArray(dealsRes?.items) ? dealsRes.items : []);
      setSearchUsers(Array.isArray(usersRes?.items) ? usersRes.items : []);
      setSearchLoaded(true);
    } finally {
      if (seq === searchSeqRef.current) {
        setSearchLoading(false);
      }
    }
  };

  useEffect(() => {
    const trimmed = quickSearch.trim();
    if (trimmed.length < 2) return;
    const timer = setTimeout(() => {
      void runBackendSearch(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [quickSearch, isOwner]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSearchOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const liveMatches = useMemo(() => {
    const raw = quickSearch.trim().toLowerCase().replace(/^#/, '');
    if (raw.length < 2) return { lots: [] as any[], deals: [] as any[], users: [] as any[] };
    const matchedLots = searchLots
      .filter((l) =>
        [l.lotCode, l.id, l.complexName, l.sellerName, l.buyerName, l.developer, l.district, l.assignedEmployeeName]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(raw))
      )
      .slice(0, 6);
    const matchedDeals = searchDeals
      .filter((d) =>
        [d.dealId, d.id, d.lotCode, d.buyerName, d.sellerName]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(raw))
      )
      .slice(0, 4);
    const matchedUsers = searchUsers
      .filter((u) =>
        [u.name, u.email, u.phone, u.clientCode]
          .filter(Boolean)
          .some((f) => String(f).toLowerCase().includes(raw))
      )
      .slice(0, 5);
    return { lots: matchedLots, deals: matchedDeals, users: matchedUsers };
  }, [quickSearch, searchLots, searchDeals, searchUsers]);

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
    user?.name ||
    (isOwner
      ? language === 'ru'
        ? 'Владелец платформы'
        : 'Platform Owner'
      : language === 'ru'
      ? 'Куратор DomExit'
      : 'DomExit Curator');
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
          <span className="bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold px-1.5 py-0.5 rounded uppercase">
            {isOwner ? (language === 'ru' ? 'ВЛАДЕЛЕЦ' : 'OWNER') : language === 'ru' ? 'КУРАТОР' : 'CURATOR'}
          </span>
        </Link>
        <Link
          to="/"
          title={language === 'ru' ? 'Открыть сайт' : 'Open website'}
          aria-label={language === 'ru' ? 'Открыть сайт' : 'Open website'}
          className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-slate-700"
        >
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
          <div className="text-xs font-bold truncate">
            {isOwner
              ? language === 'ru'
                ? '👑 Владелец платформы'
                : '👑 Platform Owner'
              : language === 'ru'
              ? '👔 Куратор (Сотрудник)'
              : '👔 Curator (Staff)'}
          </div>
        </div>
        <p className="text-xs text-slate-400 mt-1">
          {isOwner
            ? language === 'ru'
              ? 'Полный доступ: выручка 2.5%, новые заявки, назначение сотрудников'
              : 'Full access: 2.5% revenue, incoming requests, staff assignment'
            : language === 'ru'
            ? 'Рабочий контур: только назначенные вам объекты и заявки'
            : 'Scoped workspace: only your assigned lots and requests'}
        </p>
      </div>

      {/* Quick Search */}
      <form ref={searchContainerRef} onSubmit={handleQuickSearchSubmit} className="p-4 relative">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
          <input
            type="text"
            value={quickSearch}
            onFocus={() => {
              setSearchOpen(true);
              if (quickSearch.trim().length >= 2) {
                void runBackendSearch(quickSearch);
              }
            }}
            onChange={(e) => {
              setQuickSearch(e.target.value);
              setSearchOpen(true);
            }}
            placeholder={language === 'ru' ? 'Поиск лота (#U-...) или ФИО...' : 'Search lot or name...'}
            className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-lg pl-9 pr-3 py-2 text-base md:text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:border-emerald-500"
          />
        </div>

        {searchOpen && quickSearch.trim().length >= 2 && (
          <div className="absolute left-4 right-4 top-16 z-50 bg-white border border-slate-200 rounded-xl shadow-xl max-h-72 overflow-y-auto p-1.5 space-y-1">
            {searchLoading && !searchLoaded ? (
              <div className="px-3 py-2 text-xs text-slate-500">
                {language === 'ru' ? 'Поиск...' : 'Searching...'}
              </div>
            ) : liveMatches.lots.length === 0 && liveMatches.deals.length === 0 && liveMatches.users.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-500">
                {language === 'ru' ? 'Ничего не найдено' : 'Nothing found'}
              </div>
            ) : (
              <>
                {liveMatches.lots.map((l) => {
                  const code = l.lotCode || l.id;
                  return (
                    <button
                      key={`lot-${code}`}
                      type="button"
                      onClick={() => {
                        setSearchOpen(false);
                        setMobileDrawerOpen(false);
                        navigate(`/admin/legal-audit/${code}`);
                      }}
                      className="w-full min-h-[44px] text-left px-2.5 py-2 rounded-lg hover:bg-emerald-50 transition-colors flex flex-col justify-center cursor-pointer"
                    >
                      <span className="text-xs font-bold text-slate-900 truncate">
                        #{code} — {l.complexName || 'Объект'}
                      </span>
                      {(l.sellerName || l.buyerName) && (
                        <span className="text-xs text-slate-500 truncate">
                          {l.sellerName || l.buyerName}
                        </span>
                      )}
                    </button>
                  );
                })}
                {liveMatches.deals.map((d) => {
                  const dId = d.dealId || d.id;
                  return (
                    <button
                      key={`deal-${dId}`}
                      type="button"
                      onClick={() => {
                        setSearchOpen(false);
                        setMobileDrawerOpen(false);
                        navigate(`/admin/closing/${dId}`);
                      }}
                      className="w-full min-h-[44px] text-left px-2.5 py-2 rounded-lg hover:bg-amber-50 transition-colors flex flex-col justify-center cursor-pointer"
                    >
                      <span className="text-xs font-bold text-slate-900 truncate">
                        Сделка {dId} {d.lotCode ? `(#${d.lotCode})` : ''}
                      </span>
                      {(d.buyerName || d.sellerName) && (
                        <span className="text-xs text-slate-500 truncate">
                          {d.buyerName || d.sellerName}
                        </span>
                      )}
                    </button>
                  );
                })}
                {liveMatches.users.map((u) => (
                  <button
                    key={`usr-${u.id}`}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      setMobileDrawerOpen(false);
                      navigate(`/admin/pipeline?q=${encodeURIComponent(u.name || u.email || u.clientCode || '')}`);
                    }}
                    className="w-full min-h-[44px] text-left px-2.5 py-2 rounded-lg hover:bg-indigo-50 transition-colors flex flex-col justify-center cursor-pointer"
                  >
                    <span className="text-xs font-bold text-slate-900 truncate">
                      {u.name || u.email}
                    </span>
                    <span className="text-xs text-slate-500 truncate">
                      {u.clientCode ? `${u.clientCode} • ` : ''}{u.email || ''}
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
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
              className={`min-h-[44px] flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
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

        {isOwner && (
          <>
            <div className="pt-4 pb-2 px-3">
              <span className="text-xs font-bold tracking-wider text-slate-400 uppercase">
                {language === 'ru' ? 'Журналы и комплаенс' : 'Logs & Compliance'}
              </span>
            </div>

            {/* Архив сделок и журнал решений */}
            <Link
              to="/admin/archive-logs"
              onClick={() => setMobileDrawerOpen(false)}
              className={`min-h-[44px] flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
                isActive('/admin/archive-logs')
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <FileText className="w-4 h-4 text-emerald-600" />
              <span>{language === 'ru' ? 'Архив сделок и журнал решений' : 'Deals Archive & Audit Logs'}</span>
            </Link>

            {/* Очистка тестовых данных (Owner Only) */}
            <Link
              to="/admin/test-data"
              onClick={() => setMobileDrawerOpen(false)}
              className={`min-h-[44px] flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
                isActive('/admin/test-data')
                  ? 'bg-rose-50 text-rose-800 border border-rose-200/80 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Trash2 className="w-4 h-4 text-rose-600" />
              <span>{language === 'ru' ? 'Тестовые данные (Очистка)' : 'Test Data Cleanup'}</span>
            </Link>
          </>
        )}

        {!isOwner && <div className="pt-3 border-t border-slate-200/70 mt-3" />}

        {/* Мой профиль куратора */}
        <Link
          to="/admin/profile"
          onClick={() => setMobileDrawerOpen(false)}
          className={`min-h-[44px] flex items-center space-x-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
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
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-600 flex items-center space-x-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>{language === 'ru' ? 'ЕИСЖС (Наш.дом.рф)' : 'EISZhS (Nash.dom.rf)'}</span>
          </span>
          <span className="text-emerald-700 font-bold">{language === 'ru' ? 'Активна' : 'Active'}</span>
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
            aria-label={language === 'ru' ? 'Открыть меню CRM' : 'Open CRM menu'}
          >
            <Menu className="w-5 h-5 text-emerald-600" />
            <span className="text-xs font-bold">{language === 'ru' ? 'Меню CRM' : 'CRM Menu'}</span>
          </button>
          <Link to="/" className="text-sm font-black text-slate-900 tracking-tight">
            DomExit <span className="text-xs font-bold text-amber-700 uppercase">CRM</span>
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
              aria-label={language === 'ru' ? 'Закрыть меню CRM' : 'Close CRM menu'}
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
