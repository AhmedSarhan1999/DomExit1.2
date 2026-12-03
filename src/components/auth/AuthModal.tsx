import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { 
  X, 
  ShieldCheck, 
  Phone, 
  Mail, 
  Lock, 
  User, 
  ArrowRight,
  ArrowLeft,
  AlertCircle,
  CheckCircle2,
  KeyRound
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../i18n/LanguageContext';
import { apiClient } from '../../services/apiClient';
import { ConsentCheckboxes, ConsentState } from '../compliance/ConsentCheckboxes';
import { LegalRepository } from '../../dal/repositories/LegalRepository';
import { sanitizeReturnUrl } from '../../utils/securityGuards';
import { formatRussianPhoneInput, isValidRussianPhone } from '../../utils/validators';
import { useModalHistory } from '../../hooks/useModalHistory';
import { useFocusTrap } from '../../hooks/useFocusTrap';

const CANONICAL_POLICY_VERSION = '2026.1';

export const AuthModal: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { 
    isAuthModalOpen, 
    authModalMode,
    closeAuthModal, 
    loginWithYandex,
    loginWithEmail, 
    refreshUserProfile,
    completeExternalAuth,
    authIntentText,
    loading,
    authError
  } = useAuth();
  
  const { language } = useLanguage();

  const [mode, setMode] = useState<'signin' | 'register' | 'forgot'>(authModalMode || 'signin');
  const [registerLoading, setRegisterLoading] = useState(false);

  useEffect(() => {
    if (isAuthModalOpen) {
      setMode(authModalMode || 'signin');
      setLocalError(null);
      setFieldErrors({});
    }
  }, [isAuthModalOpen, authModalMode]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('+7 ');
  const [localError, setLocalError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    name?: string;
    phone?: string;
    email?: string;
    password?: string;
    consents?: string;
  }>({});
  const [consents, setConsents] = useState<ConsentState>({
    pdProcessing: false,
    termsAgreed: false,
    ads: false,
  });

  const nameInputRef = React.useRef<HTMLInputElement>(null);
  const phoneInputRef = React.useRef<HTMLInputElement>(null);
  const emailInputRef = React.useRef<HTMLInputElement>(null);
  const passwordInputRef = React.useRef<HTMLInputElement>(null);
  const consentsRef = React.useRef<HTMLDivElement>(null);
  const submitErrorRef = React.useRef<HTMLDivElement>(null);

  // Password recovery state (2 steps)
  const [forgotStep, setForgotStep] = useState<1 | 2>(1);
  const [forgotCode, setForgotCode] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [forgotSuccess, setForgotSuccess] = useState<string | null>(null);
  const [forgotLoading, setForgotLoading] = useState(false);

  // Notify system (e.g. CookieConsentBanner) when AuthModal toggles to prevent banner overlap
  useEffect(() => {
    if (isAuthModalOpen && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('domexit:auth_modal_toggle', { detail: { open: true } }));
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('domexit:auth_modal_toggle', { detail: { open: false } }));
      }
    };
  }, [isAuthModalOpen]);

  // Lock body scroll while AuthModal is open (BUG-729)
  useEffect(() => {
    if (!isAuthModalOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isAuthModalOpen]);

  // Scroll error banner into view when server/form error appears
  useEffect(() => {
    if (authError || localError) {
      submitErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [authError, localError]);

  const dialogRef = React.useRef<HTMLDivElement>(null);

  useModalHistory({
    isOpen: isAuthModalOpen,
    onClose: closeAuthModal,
    modalKey: 'auth',
  });
  useFocusTrap({
    isOpen: isAuthModalOpen,
    containerRef: dialogRef,
    onClose: closeAuthModal,
  });

  if (!isAuthModalOpen) return null;

  const handleRequestResetCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setForgotSuccess(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setLocalError(language === 'ru' ? 'Введите корректный email' : 'Please provide a valid email');
      return;
    }

    try {
      setForgotLoading(true);
      const res = await apiClient.auth.forgotPassword(cleanEmail);
      setForgotSuccess(
        res.message ||
          (language === 'ru'
            ? 'Код восстановления отправлен на ваш email.'
            : 'Recovery code has been sent to your email.')
      );
      setForgotStep(2);
    } catch (err: any) {
      setLocalError(
        err?.message ||
          (language === 'ru'
            ? 'Не удалось отправить код восстановления'
            : 'Failed to send recovery code')
      );
    } finally {
      setForgotLoading(false);
    }
  };

  const handlePerformPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setForgotSuccess(null);

    const cleanEmail = email.trim().toLowerCase();
    const cleanCode = forgotCode.trim();

    if (!cleanCode || cleanCode.length !== 6) {
      setLocalError(language === 'ru' ? 'Введите 6-значный проверочный код' : 'Enter 6-digit verification code');
      return;
    }

    if (!forgotNewPassword || forgotNewPassword.length < 8) {
      setLocalError(language === 'ru' ? 'Пароль должен содержать минимум 8 символов' : 'Password must be at least 8 characters');
      return;
    }

    if (forgotNewPassword !== forgotConfirmPassword) {
      setLocalError(language === 'ru' ? 'Пароли не совпадают' : 'Passwords do not match');
      return;
    }

    try {
      setForgotLoading(true);
      const res = await apiClient.auth.resetPassword(cleanEmail, cleanCode, forgotNewPassword);
      setForgotSuccess(
        res.message ||
          (language === 'ru'
            ? 'Пароль успешно изменен! Вход с новым паролем...'
            : 'Password updated successfully! Signing you in...')
      );
      setPassword(forgotNewPassword);
      setTimeout(() => {
        setMode('signin');
        setForgotStep(1);
        setForgotCode('');
        setForgotNewPassword('');
        setForgotConfirmPassword('');
        setForgotSuccess(
          language === 'ru'
            ? 'Пароль успешно обновлен! Войдите в личный кабинет.'
            : 'Password updated! Please sign in to your account.'
        );
      }, 1500);
    } catch (err: any) {
      setLocalError(
        err?.message ||
          (language === 'ru'
            ? 'Ошибка сброса пароля. Проверьте код.'
            : 'Failed to reset password. Check the verification code.')
      );
    } finally {
      setForgotLoading(false);
    }
  };

  const validateField = (
    field: 'name' | 'phone' | 'email' | 'password' | 'consents',
    overrideMode?: 'signin' | 'register' | 'forgot'
  ): string | undefined => {
    const activeMode = overrideMode || mode;
    const isRu = language === 'ru';
    if (field === 'name' && activeMode === 'register') {
      const trimmed = name.trim();
      if (trimmed.length < 2 || trimmed.length > 120) {
        return isRu ? 'Имя должно содержать от 2 до 120 символов' : 'Name must be between 2 and 120 characters';
      }
      if (!/[a-zA-Zа-яА-ЯёЁ]/.test(trimmed) || /[<>]/.test(trimmed)) {
        return isRu ? 'Укажите корректное имя без спецсимволов < >' : 'Enter a valid name containing letters and no < >';
      }
      return undefined;
    }
    if (field === 'phone' && activeMode === 'register') {
      if (!isValidRussianPhone(phone.trim())) {
        return isRu
          ? 'Номер телефона должен соответствовать стандарту РФ: +7 (XXX) XXX-XX-XX'
          : 'Phone number must match format: +7 (XXX) XXX-XX-XX';
      }
      return undefined;
    }
    if (field === 'email') {
      const cleanEmail = email.trim();
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return isRu ? 'Введите корректный email' : 'Enter a valid email';
      }
      return undefined;
    }
    if (field === 'password') {
      if (!password) {
        return isRu ? 'Введите пароль' : 'Password is required';
      }
      if (activeMode === 'register') {
        if (password.length < 8 || !/[a-zA-Zа-яА-ЯёЁ]/.test(password) || !/\d/.test(password)) {
          return isRu
            ? 'Пароль должен содержать минимум 8 символов, включая букву и цифру'
            : 'Password must be at least 8 characters and include a letter and a digit';
        }
      }
      return undefined;
    }
    if (field === 'consents' && activeMode === 'register') {
      if (!consents.pdProcessing || !consents.termsAgreed) {
        return isRu
          ? 'Необходимо согласие на обработку ПД и принятие Пользовательского соглашения'
          : 'Please accept terms and personal data processing to register';
      }
      return undefined;
    }
    return undefined;
  };

  const handleFieldBlur = (field: 'name' | 'phone' | 'email' | 'password') => {
    const err = validateField(field);
    setFieldErrors((prev) => ({ ...prev, [field]: err }));
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const cleanEmail = email.trim();
    const nextErrors: typeof fieldErrors = {};

    if (mode === 'register') {
      const nameErr = validateField('name', 'register');
      if (nameErr) nextErrors.name = nameErr;
      const phoneErr = validateField('phone', 'register');
      if (phoneErr) nextErrors.phone = phoneErr;
    }
    const emailErr = validateField('email');
    if (emailErr) nextErrors.email = emailErr;
    const passwordErr = validateField('password');
    if (passwordErr) nextErrors.password = passwordErr;
    if (mode === 'register') {
      const consentsErr = validateField('consents', 'register');
      if (consentsErr) nextErrors.consents = consentsErr;
    }

    setFieldErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      if (nextErrors.name) {
        nameInputRef.current?.focus();
        nameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (nextErrors.phone) {
        phoneInputRef.current?.focus();
        phoneInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (nextErrors.email) {
        emailInputRef.current?.focus();
        emailInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (nextErrors.password) {
        passwordInputRef.current?.focus();
        passwordInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (nextErrors.consents) {
        consentsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }

    const navigateAfterClientAuth = () => {
      const rawReturnUrl =
        sessionStorage.getItem('domexit_return_url') ||
        (typeof window !== 'undefined'
          ? new URLSearchParams(window.location.search).get('redirect')
          : null);
      sessionStorage.removeItem('domexit_return_url');
      if (rawReturnUrl) {
        navigate(sanitizeReturnUrl(rawReturnUrl, '/'));
      } else if (location.pathname === '/login' || location.pathname === '/register') {
        navigate('/portal');
      }
      // Otherwise stay on the current route (e.g., /opportunities/:lotCode)
    };

    try {
      if (mode === 'signin') {
        const loggedUser = await loginWithEmail(cleanEmail, password);
        if (loggedUser) {
          const isStaffOrOwner =
            loggedUser.role === 'owner' ||
            loggedUser.role === 'admin' ||
            loggedUser.role === 'employee' ||
            loggedUser.activeRole === 'owner' ||
            loggedUser.activeRole === 'employee';
          if (isStaffOrOwner) {
            navigate('/admin/dashboard');
          } else {
            navigateAfterClientAuth();
          }
        }
      } else {
        setRegisterLoading(true);
        let registered: any = null;
        try {
          const res = await apiClient.post<{ success: boolean; user: any }>(
            '/api/auth/register',
            {
              email: cleanEmail,
              password,
              name: name.trim(),
              phone,
              role: 'buyer',
              consents: {
                pdProcessing: consents.pdProcessing,
                termsAgreed: consents.termsAgreed,
                ads: consents.ads,
              },
              pdProcessing: consents.pdProcessing,
              termsAgreed: consents.termsAgreed,
              policyVersion: CANONICAL_POLICY_VERSION,
              agreedPolicyVersion: CANONICAL_POLICY_VERSION,
              acceptedLegalVersion: CANONICAL_POLICY_VERSION,
            }
          );
          registered = res?.user;
          if (!registered) {
            throw new Error('Ошибка создания профиля пользователя');
          }
        } finally {
          setRegisterLoading(false);
        }
        if (registered) {
          if (typeof window !== 'undefined') {
            localStorage.setItem(
              `last_agreed_version_${registered.id || registered.clientCode || 'guest'}`,
              CANONICAL_POLICY_VERSION
            );
          }
          try {
            await LegalRepository.logUserConsent({
              user_id: registered.id || registered.clientCode,
              user_name: name || registered.name,
              phone: phone || registered.phone,
              email: cleanEmail,
              action_type: 'registration',
              consented_documents: [
                { document_slug: 'terms', is_accepted: consents.termsAgreed },
                { document_slug: 'privacy', is_accepted: consents.pdProcessing },
                { document_slug: 'consent-pd', is_accepted: consents.pdProcessing },
                { document_slug: 'consent-ads', is_accepted: consents.ads },
              ],
            });
          } catch (logErr) {
            console.warn('[AuthModal] Consent log sync notice:', logErr);
          }
          completeExternalAuth(registered);
          void refreshUserProfile();
          navigateAfterClientAuth();
        }
      }
    } catch (err: any) {
      console.warn('Email auth notice:', err);
      const errorMsg =
        err?.response?.data?.error ||
        err?.message ||
        (language === 'ru' ? 'Неверный email или пароль' : 'Invalid email or password');
      setLocalError(errorMsg);
    }
  };



  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-slate-900/40 backdrop-blur-xs animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="flex min-h-full items-center justify-center p-3 sm:p-4">
      <div
        ref={dialogRef}
        className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden my-auto"
      >
        
        {/* Top Accent Gradient & Sticky 44x44px Close Button */}
        <div className="h-2 bg-gradient-to-r from-emerald-500 via-sky-500 to-indigo-600" />
        
        <div className="sticky top-0 z-20 flex justify-end px-3 pt-2 pointer-events-none">
          <button
            type="button"
            onClick={closeAuthModal}
            className="pointer-events-auto min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full bg-white/95 backdrop-blur-xs text-slate-500 hover:text-slate-900 hover:bg-slate-100 border border-slate-200/80 shadow-xs transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="-mt-9 p-5 sm:p-8 space-y-5">
          
          {/* Header & Badges */}
          <div className="space-y-1.5">
            <div className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>{language === 'ru' ? 'Единая защищенная авторизация' : 'Unified Secure Auth'}</span>
            </div>
            
            <h2 id="auth-modal-title" className="text-2xl font-black text-slate-950 tracking-tight">
              {language === 'ru' ? 'Вход в платформу DomExit' : 'Sign In to DomExit'}
            </h2>

            <p className="text-xs text-slate-600 leading-relaxed">
              {authIntentText || (language === 'ru'
                ? 'Войдите через Яндекс ID или по электронной почте для участия в сделках, бронирования лотов или подачи заявки партнера.'
                : 'Sign in with Yandex ID or Email to reserve properties, submit bids, or access partner benefits.')}
            </p>
          </div>

          {/* Error & Success Banners */}
          {(authError || localError) && (
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start space-x-2.5">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="leading-relaxed">
                {authError || localError}
              </div>
            </div>
          )}

          {forgotSuccess && mode !== 'forgot' && (
            <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start space-x-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="leading-relaxed font-medium">
                {forgotSuccess}
              </div>
            </div>
          )}

          {mode === 'forgot' ? (
            /* FORGOT PASSWORD 2-STEP FLOW */
            <div className="space-y-4 animate-fade-in">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    setMode('signin');
                    setForgotStep(1);
                    setLocalError(null);
                    setForgotSuccess(null);
                  }}
                  className="min-h-[44px] inline-flex items-center space-x-1.5 text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>{language === 'ru' ? 'Назад ко входу' : 'Back to Sign In'}</span>
                </button>
                <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
                  {forgotStep === 1
                    ? (language === 'ru' ? 'Шаг 1 из 2: Запрос кода' : 'Step 1 of 2')
                    : (language === 'ru' ? 'Шаг 2 из 2: Новый пароль' : 'Step 2 of 2')}
                </span>
              </div>

              {forgotSuccess && (
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-start space-x-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="leading-relaxed font-medium">{forgotSuccess}</div>
                </div>
              )}

              {forgotStep === 1 ? (
                /* Step 1: Request OTP code */
                <form noValidate onSubmit={handleRequestResetCode} className="space-y-4">
                  <div className="space-y-1">
                    <h3 className="text-base font-extrabold text-slate-900">
                      {language === 'ru' ? 'Восстановление доступа' : 'Password Recovery'}
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {language === 'ru'
                        ? 'Укажите email вашей учетной записи. Мы отправим 6-значный одноразовый проверочный код.'
                        : 'Enter your account email. We will send a 6-digit one-time verification code.'}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {language === 'ru' ? 'Электронная почта (Email)' : 'Email'} *
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                      <input
                        type="email"
                        required
                        autoFocus
                        placeholder="name@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 text-base md:text-sm focus:outline-none focus:border-emerald-500 bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={forgotLoading}
                    className="w-full min-h-[44px] py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center space-x-2 disabled:opacity-60 cursor-pointer"
                  >
                    {forgotLoading ? (
                      <span>{language === 'ru' ? 'Отправка...' : 'Sending...'}</span>
                    ) : (
                      <>
                        <span>{language === 'ru' ? 'Отправить проверочный код' : 'Send Recovery Code'}</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </form>
              ) : (
                /* Step 2: Verify OTP and Set New Password */
                <form noValidate onSubmit={handlePerformPasswordReset} className="space-y-3.5">
                  <div className="space-y-1">
                    <h3 className="text-base font-extrabold text-slate-900">
                      {language === 'ru' ? 'Установка нового пароля' : 'Set New Password'}
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {language === 'ru'
                        ? `Проверьте почту ${email} и введите 6-значный код.`
                        : `Check ${email} and enter the 6-digit code.`}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {language === 'ru' ? 'Код из письма (6 цифр)' : '6-digit Code'} *
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                      <input
                        type="text"
                        required
                        autoFocus
                        maxLength={6}
                        placeholder="123456"
                        value={forgotCode}
                        onChange={(e) => setForgotCode(e.target.value.replace(/\D/g, ''))}
                        className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 text-base md:text-sm font-mono tracking-widest text-center font-black focus:outline-none focus:border-emerald-500 bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {language === 'ru' ? 'Новый пароль (минимум 8 символов)' : 'New Password (min 8 chars)'} *
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                      <input
                        type="password"
                        required
                        placeholder="••••••••"
                        value={forgotNewPassword}
                        onChange={(e) => setForgotNewPassword(e.target.value)}
                        className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 text-base md:text-sm focus:outline-none focus:border-emerald-500 bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      {language === 'ru' ? 'Повторите новый пароль' : 'Confirm New Password'} *
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                      <input
                        type="password"
                        required
                        placeholder="••••••••"
                        value={forgotConfirmPassword}
                        onChange={(e) => setForgotConfirmPassword(e.target.value)}
                        className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 text-base md:text-sm focus:outline-none focus:border-emerald-500 bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={forgotLoading || forgotCode.length !== 6}
                    className="w-full min-h-[44px] py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center space-x-2 disabled:opacity-60 cursor-pointer"
                  >
                    {forgotLoading ? (
                      <span>{language === 'ru' ? 'Сохранение...' : 'Saving...'}</span>
                    ) : (
                      <>
                        <span>{language === 'ru' ? 'Сохранить новый пароль' : 'Save New Password'}</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => setForgotStep(1)}
                      className="min-h-[44px] px-3 inline-flex items-center text-xs font-semibold text-emerald-600 hover:underline cursor-pointer"
                    >
                      {language === 'ru' ? 'Запросить код повторно' : 'Request code again'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <>
              {/* OFFICIAL YANDEX ID SIGN-IN BUTTON (149-FZ Compliant) */}
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => loginWithYandex()}
              disabled={loading}
              className="w-full py-3.5 px-4 rounded-2xl border-2 border-red-500/20 hover:border-red-500/40 bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-extrabold text-sm shadow-md shadow-red-600/20 transition-all flex items-center justify-center space-x-3 active:scale-[0.99] disabled:opacity-60 cursor-pointer"
            >
              <span className="flex items-center justify-center w-6 h-6 rounded-lg bg-white text-red-600 font-black text-sm leading-none shadow-xs">
                Я
              </span>
              <span>{language === 'ru' ? 'Войти через Яндекс ID' : 'Continue with Yandex ID'}</span>
            </button>
            <p className="text-xs text-center text-slate-500">
              {language === 'ru'
                ? 'Быстрый и защищенный вход через аккаунт Яндекс'
                : 'Instant secure domestic authorization via Yandex'}
            </p>
          </div>

          {/* Divider */}
          <div className="flex items-center gap-3">
            <div className="flex-1 h-px bg-slate-200" />
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider whitespace-nowrap">
              {language === 'ru' ? 'или по электронной почте' : 'or with email'}
            </span>
            <div className="flex-1 h-px bg-slate-200" />
          </div>

          {/* Tabs: Sign In vs Register */}
          <div className="grid grid-cols-2 gap-1 bg-slate-100 p-1 rounded-xl text-xs font-bold">
            <button
              type="button"
              onClick={() => { setMode('signin'); setLocalError(null); setFieldErrors({}); }}
              className={`min-h-[44px] py-2 rounded-lg transition-all cursor-pointer ${
                mode === 'signin'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              {language === 'ru' ? 'Вход по паролю' : 'Sign In'}
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setLocalError(null); setFieldErrors({}); }}
              className={`min-h-[44px] py-2 rounded-lg transition-all cursor-pointer ${
                mode === 'register'
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              {language === 'ru' ? 'Регистрация' : 'Create Account'}
            </button>
          </div>

          {/* Email / Password Form */}
          <form noValidate onSubmit={handleEmailAuth} className="space-y-3.5">
            {mode === 'register' && (
              <>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    {language === 'ru' ? 'Ваше имя' : 'Full Name'} *
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <input
                      ref={nameInputRef}
                      type="text"
                      required
                      autoComplete="name"
                      aria-invalid={Boolean(fieldErrors.name)}
                      placeholder={language === 'ru' ? 'Иван Сергеевич' : 'John Doe'}
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }));
                      }}
                      onBlur={() => handleFieldBlur('name')}
                      className={`w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border text-base md:text-sm focus:outline-none bg-slate-50 focus:bg-white ${
                        fieldErrors.name ? 'border-rose-400 focus:border-rose-500' : 'border-slate-200 focus:border-emerald-500'
                      }`}
                    />
                  </div>
                  {fieldErrors.name && (
                    <p role="alert" className="text-xs text-rose-600 mt-1">
                      {fieldErrors.name}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    {language === 'ru' ? 'Номер телефона (+7)' : 'Phone (+7)'} *
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <input
                      ref={phoneInputRef}
                      type="tel"
                      required
                      autoComplete="tel"
                      aria-invalid={Boolean(fieldErrors.phone)}
                      placeholder="+7 (911) 000-00-00"
                      value={phone}
                      onChange={(e) => {
                        setPhone(formatRussianPhoneInput(e.target.value));
                        if (fieldErrors.phone) setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                      }}
                      onBlur={() => handleFieldBlur('phone')}
                      className={`w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border text-base md:text-sm focus:outline-none bg-slate-50 focus:bg-white font-mono ${
                        fieldErrors.phone ? 'border-rose-400 focus:border-rose-500' : 'border-slate-200 focus:border-emerald-500'
                      }`}
                    />
                  </div>
                  {fieldErrors.phone && (
                    <p role="alert" className="text-xs text-rose-600 mt-1">
                      {fieldErrors.phone}
                    </p>
                  )}
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {language === 'ru' ? 'Электронная почта (Email)' : 'Email'} *
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  ref={emailInputRef}
                  type="email"
                  required
                  autoComplete="email"
                  aria-invalid={Boolean(fieldErrors.email)}
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
                  }}
                  onBlur={() => handleFieldBlur('email')}
                  className={`w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border text-base md:text-sm focus:outline-none bg-slate-50 focus:bg-white ${
                    fieldErrors.email ? 'border-rose-400 focus:border-rose-500' : 'border-slate-200 focus:border-emerald-500'
                  }`}
                />
              </div>
              {fieldErrors.email && (
                <p role="alert" className="text-xs text-rose-600 mt-1">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-bold text-slate-700">
                  {language === 'ru' ? 'Пароль' : 'Password'} *
                </label>
                {mode === 'signin' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode('forgot');
                      setForgotStep(1);
                      setLocalError(null);
                      setFieldErrors({});
                      setForgotSuccess(null);
                    }}
                    className="min-h-[44px] inline-flex items-center text-xs font-semibold text-emerald-600 hover:text-emerald-700 hover:underline cursor-pointer transition-colors"
                  >
                    {language === 'ru' ? 'Забыли пароль?' : 'Forgot password?'}
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  ref={passwordInputRef}
                  type="password"
                  required
                  autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                  aria-invalid={Boolean(fieldErrors.password)}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
                  }}
                  onBlur={() => handleFieldBlur('password')}
                  className={`w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border text-base md:text-sm focus:outline-none bg-slate-50 focus:bg-white ${
                    fieldErrors.password ? 'border-rose-400 focus:border-rose-500' : 'border-slate-200 focus:border-emerald-500'
                  }`}
                />
              </div>
              {fieldErrors.password && (
                <p role="alert" className="text-xs text-rose-600 mt-1">
                  {fieldErrors.password}
                </p>
              )}
            </div>

            {mode === 'register' && (
              <div ref={consentsRef} className="pt-1">
                <ConsentCheckboxes
                  value={consents}
                  onChange={(next) => {
                    setConsents(next);
                    if (fieldErrors.consents && next.pdProcessing && next.termsAgreed) {
                      setFieldErrors((prev) => ({ ...prev, consents: undefined }));
                    }
                  }}
                />
                {fieldErrors.consents && (
                  <p role="alert" className="text-xs text-rose-600 mt-1">
                    {fieldErrors.consents}
                  </p>
                )}
              </div>
            )}

            {(authError || localError) && (
              <div
                ref={submitErrorRef}
                role="alert"
                className="p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start space-x-2"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">{authError || localError}</div>
              </div>
            )}

            <div className={mode === 'register' ? 'pt-3 pb-1 border-t border-slate-100' : ''}>
              <button
                type="submit"
                disabled={loading || registerLoading}
                className="w-full min-h-[44px] py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm shadow-md shadow-emerald-500/20 transition-all flex items-center justify-center space-x-2 disabled:opacity-60 cursor-pointer"
              >
                {loading || registerLoading ? (
                  <span>{language === 'ru' ? 'Обработка...' : 'Processing...'}</span>
                ) : (
                  <>
                    <span>
                      {mode === 'signin' 
                        ? (language === 'ru' ? 'Войти в личный кабинет' : 'Sign In')
                        : (language === 'ru' ? 'Зарегистрироваться' : 'Create Account')}
                    </span>
                    <ArrowRight className="w-4 h-4 stroke-[3]" />
                  </>
                )}
              </button>
            </div>
          </form>
          </>
          )}

          {/* Privacy Footnote */}
          <p className="text-xs text-slate-400 text-center leading-snug">
            {language === 'ru'
              ? 'Авторизация защищена современными протоколами шифрования. Данные сохраняются в защищенном облачном контуре.'
              : 'Secure authorization. Data is synchronized with a protected cloud perimeter.'}
          </p>

        </div>

      </div>
      </div>
    </div>
  );
};

