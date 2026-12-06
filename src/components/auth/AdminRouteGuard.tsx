import React from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ShieldAlert, ArrowLeft, Loader2, LogIn, Lock } from 'lucide-react';
import { securityLogger } from '../../dal/telemetry/securityLogger';
import { getRequiredModuleForAdminPath, hasEmployeeModuleAccess, isOwnerUser } from '../../utils/rbacUi';

interface AdminRouteGuardProps {
  children?: React.ReactNode;
}

/**
 * Enterprise Admin Route Guard (SEC-01 & SEC-02)
 *
 * Strictly blocks unauthenticated or non-staff users from accessing /admin/* routes.
 * Enforces clean, strict authentication modal without demo buttons or persona switchers.
 */
export const AdminRouteGuard: React.FC<AdminRouteGuardProps> = ({ children }) => {
  const { user, loading, openAuthModal } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const staffRoles = new Set(['owner', 'admin', 'employee']);
  const isOwner = isOwnerUser(user);
  const isStaff = isOwner || Boolean(
    user &&
      ((user.activeRole && staffRoles.has(user.activeRole)) ||
        (user.role && staffRoles.has(user.role)))
  );

  const requiredModule = getRequiredModuleForAdminPath(location.pathname);
  const hasModulePermission =
    isOwner || !requiredModule || hasEmployeeModuleAccess(user, requiredModule);

  React.useEffect(() => {
    if (!loading && !isStaff) {
      securityLogger.log(
        'UNAUTHORIZED_ADMIN_ATTEMPT',
        `Попытка несанкционированного доступа к закрытому контуру /admin (Пользователь: ${user?.clientCode || 'Аноним'})`,
        'high',
        user?.clientCode
      );
    } else if (!loading && isStaff && !hasModulePermission) {
      securityLogger.log(
        'UNAUTHORIZED_ADMIN_ATTEMPT',
        `Попытка доступа сотрудника к запрещённому модулю ${requiredModule} (${location.pathname})`,
        'medium',
        user?.clientCode
      );
    }
  }, [loading, isStaff, hasModulePermission, requiredModule, location.pathname, user]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center">
        <div className="flex flex-col items-center space-y-3">
          <Loader2 className="w-8 h-8 text-emerald-500 animate-spin" />
          <span className="text-xs text-slate-400 font-medium tracking-wide">
            Проверка прав доступа к закрытому контуру...
          </span>
        </div>
      </div>
    );
  }

  if (isStaff && !hasModulePermission) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center px-4 py-12">
        <div className="max-w-md w-full bg-slate-900/90 border border-slate-800 rounded-3xl p-8 shadow-2xl text-center space-y-5">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
            <Lock className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <span className="px-3 py-1 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20 text-xs font-bold uppercase tracking-widest inline-block">
              HTTP 403 • Модуль ограничен
            </span>
            <h2 className="text-xl font-black text-white tracking-tight">
              Нет прав на этот раздел CRM
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
              Ваша учётная запись сотрудника не имеет разрешения на доступ к модулю «{requiredModule}». Обратитесь к владельцу платформы для выдачи прав.
            </p>
          </div>
          <Link
            to="/admin/dashboard"
            className="inline-flex items-center justify-center space-x-2 px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Вернуться в дашборд</span>
          </Link>
        </div>
      </div>
    );
  }

  if (isStaff) {
    return (
      <main id="main-content" tabIndex={-1} className="outline-none">
        {children || <Outlet />}
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center px-4 py-12 relative overflow-hidden">
      {/* Background Glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-[500px] h-[500px] bg-rose-600/10 rounded-full blur-3xl pointer-events-none" />

      <div className="max-w-md w-full relative z-10 bg-slate-900/90 border border-slate-800 rounded-3xl p-8 shadow-2xl backdrop-blur-md text-center space-y-6">
        <div className="mx-auto w-16 h-16 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-400 shadow-inner">
          <ShieldAlert className="w-8 h-8" />
        </div>

        <div className="space-y-2">
          <span className="px-3 py-1 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/20 text-xs font-bold uppercase tracking-widest inline-block">
            Контур безопасности
          </span>
          <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Доступ ограничен
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
            Раздел предназначен исключительно для авторизованных сотрудников платформы DomExit, комплаенс-кураторов и руководства.
          </p>
        </div>

        <div className="pt-2">
          <button
            type="button"
            onClick={() => {
              const targetRoute = `${location.pathname}${location.search}`;
              if (openAuthModal) {
                openAuthModal('Авторизуйтесь с учетной записью сотрудника для доступа к CRM', () => {
                  navigate(targetRoute, { replace: true });
                });
              } else {
                navigate(`/?auth=login&redirect=${encodeURIComponent(targetRoute)}`);
              }
            }}
            className="w-full px-5 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center space-x-2 shadow-lg transition-all cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            <span>Войти с учетной записью сотрудника</span>
          </button>
        </div>

        <div>
          <Link
            to="/"
            className="inline-flex items-center space-x-2 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Вернуться на главную витрину</span>
          </Link>
        </div>
      </div>
    </div>
  );
};
