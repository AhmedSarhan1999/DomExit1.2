import React from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Home, Search } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { useSeoMeta } from '../hooks/useSeoMeta';

export const NotFoundPage: React.FC = () => {
  const { language } = useLanguage();

  useSeoMeta({
    title: language === 'ru' ? '404 — Страница не найдена | DomExit' : '404 — Page Not Found | DomExit',
    description:
      language === 'ru'
        ? 'Запрошенная страница не найдена или была перемещена.'
        : 'The requested page does not exist or has been relocated.',
    noindex: true,
  });

  return (
    <div className="min-h-[70vh] bg-slate-50 flex items-center justify-center px-4 py-16">
      <div className="max-w-lg w-full bg-white rounded-3xl border border-slate-200 p-8 sm:p-10 text-center space-y-6 shadow-sm">
        <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
          <AlertCircle className="w-8 h-8" />
        </div>

        <div className="space-y-2">
          <span className="inline-block px-3 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-mono font-bold">
            HTTP 404
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
            {language === 'ru' ? '404 — Страница не найдена' : '404 — Page Not Found'}
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            {language === 'ru'
              ? 'Запрашиваемая страница не существует, была перемещена или ссылка устарела.'
              : 'The page you requested does not exist, has been moved, or the link is outdated.'}
          </p>
        </div>

        <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
          <Link
            to="/"
            className="w-full sm:w-auto min-h-[44px] px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition-all flex items-center justify-center space-x-2"
          >
            <Home className="w-4 h-4" />
            <span>{language === 'ru' ? 'На главную' : 'Home Page'}</span>
          </Link>
          <Link
            to="/opportunities"
            className="w-full sm:w-auto min-h-[44px] px-6 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 font-bold text-xs transition-all flex items-center justify-center space-x-2"
          >
            <Search className="w-4 h-4" />
            <span>{language === 'ru' ? 'Каталог переуступок' : 'Browse Catalog'}</span>
          </Link>
          <button
            type="button"
            onClick={() => window.history.back()}
            className="w-full sm:w-auto min-h-[44px] px-4 py-3 rounded-xl bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 font-semibold text-xs transition-all flex items-center justify-center space-x-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{language === 'ru' ? 'Назад' : 'Back'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default NotFoundPage;
