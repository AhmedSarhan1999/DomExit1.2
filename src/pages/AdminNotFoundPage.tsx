import React from 'react';
import { Link } from 'react-router-dom';
import { AdminSidebar } from '../components/layout/AdminSidebar';
import { AdminHeader } from '../components/layout/AdminHeader';
import { AlertCircle, ArrowLeft, LayoutDashboard } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { useSeoMeta } from '../hooks/useSeoMeta';

export const AdminNotFoundPage: React.FC = () => {
  const { language } = useLanguage();
  useSeoMeta({
    title: language === 'ru' ? '404 — Раздел не найден | DomExit' : '404 — Section Not Found | DomExit',
    noindex: true,
  });

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 text-slate-900 pb-20">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <AdminHeader
          title={language === 'ru' ? '404 — Раздел не найден' : '404 — Section Not Found'}
          subtitle={
            language === 'ru'
              ? 'Ошибка маршрутизации операционной панели'
              : 'Operational Dashboard Routing Notice'
          }
        />

        <div className="p-6 sm:p-12 flex items-center justify-center min-h-[60vh]">
          <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 p-8 text-center space-y-6 shadow-sm">
            <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
              <AlertCircle className="w-8 h-8" />
            </div>

            <div className="space-y-2">
              <h2 className="text-2xl font-black text-slate-900">
                {language === 'ru' ? '404 — Раздел не найден' : '404 — Section Not Found'}
              </h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                {language === 'ru'
                  ? 'Запрашиваемый раздел панели управления не существует или был перемещен в соответствии с регламентом платформы.'
                  : 'The requested dashboard section does not exist or has been relocated.'}
              </p>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
              <Link
                to="/admin/dashboard"
                className="w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center space-x-2"
              >
                <LayoutDashboard className="w-4 h-4" />
                <span>
                  {language === 'ru' ? 'Вернуться в панель управления' : 'Back to Dashboard'}
                </span>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
