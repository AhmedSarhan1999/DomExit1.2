import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, AlertCircle, Loader2, ArrowRight, MailCheck } from 'lucide-react';
import { apiClient } from '../services/apiClient';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../i18n/LanguageContext';
import { useSeoMeta } from '../hooks/useSeoMeta';

export const VerifyEmailPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = (searchParams.get('token') || '').trim();
  const { refreshUserProfile } = useAuth();
  const { language } = useLanguage();

  useSeoMeta({
    title: language === 'ru' ? 'Подтверждение email — DomExit' : 'Email Verification — DomExit',
    noindex: true,
  });

  const [status, setStatus] = useState<'loading' | 'success' | 'error'>(() =>
    token ? 'loading' : 'error'
  );
  const [errorMsg, setErrorMsg] = useState<string>(
    token
      ? ''
      : language === 'ru'
      ? 'Ссылка подтверждения отсутствует или повреждена.'
      : 'Verification token is missing or invalid.'
  );

  useEffect(() => {
    if (!token) return;
    let active = true;
    setStatus('loading');
    apiClient.auth
      .verifyEmail(token)
      .then(async () => {
        if (!active) return;
        await refreshUserProfile().catch(() => {});
        if (!active) return;
        setStatus('success');
      })
      .catch((err: any) => {
        if (!active) return;
        setStatus('error');
        setErrorMsg(
          err?.message ||
            (language === 'ru'
              ? 'Ссылка подтверждения недействительна или срок её действия истёк.'
              : 'Verification link is invalid or has expired.')
        );
      });
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-12 bg-slate-50">
      <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 shadow-xl p-6 sm:p-8 text-center space-y-5">
        {status === 'loading' && (
          <>
            <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
              <Loader2 className="w-8 h-8 animate-spin" />
            </div>
            <h1 className="text-xl font-black text-slate-900">
              {language === 'ru' ? 'Проверяем ссылку...' : 'Verifying your email...'}
            </h1>
            <p className="text-sm text-slate-600">
              {language === 'ru'
                ? 'Пожалуйста, подождите несколько секунд.'
                : 'Please wait a few seconds.'}
            </p>
          </>
        )}

        {status === 'success' && (
          <>
            <div className="w-16 h-16 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <MailCheck className="w-8 h-8" />
            </div>
            <h1 className="text-xl font-black text-slate-950">
              {language === 'ru' ? 'Email успешно подтверждён!' : 'Email Verified!'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {language === 'ru'
                ? 'Ваш профиль DomExit получил подтверждённый статус. Уведомления по сделкам и заявкам активны.'
                : 'Your DomExit account email is now verified and deal notifications are active.'}
            </p>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>{language === 'ru' ? 'Верифицированный профиль' : 'Verified Profile'}</span>
            </div>
            <div className="pt-2">
              <Link
                to="/portal"
                className="min-h-[44px] w-full px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <span>{language === 'ru' ? 'Перейти в личный кабинет' : 'Go to Client Portal'}</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </>
        )}

        {status === 'error' && (
          <>
            <div className="w-16 h-16 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <AlertCircle className="w-8 h-8" />
            </div>
            <h1 className="text-xl font-black text-slate-950">
              {language === 'ru' ? 'Не удалось подтвердить email' : 'Verification Failed'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">{errorMsg}</p>
            <div className="pt-2">
              <Link
                to="/portal"
                className="min-h-[44px] w-full px-5 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <span>
                  {language === 'ru'
                    ? 'Открыть кабинет и запросить новое письмо'
                    : 'Open Portal to Resend Email'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
