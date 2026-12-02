import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck, Loader2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { LegalPoliciesRepository } from '../../dal/repositories/LegalPoliciesRepository';
import { UserConsentsRepository } from '../../dal/repositories/UserConsentsRepository';
import { clientCache } from '../../services/clientCache';
import { LegalPolicyVersion } from '../../types';
import { withAsyncTimeout, ASYNC_NETWORK_TIMEOUT_MESSAGE } from '../../utils/asyncGuard';
import { useFocusTrap } from '../../hooks/useFocusTrap';

const CURRENT_POLICY_VERSION = '2026.1';

export const ConsentGateModal: React.FC = () => {
  const { user, refreshUserProfile } = useAuth();
  const [unconsentedPolicies, setUnconsentedPolicies] = useState<LegalPolicyVersion[]>([]);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [acceptedCheck, setAcceptedCheck] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isScrolledToBottom, setIsScrolledToBottom] = useState<boolean>(false);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const dialogRef = React.useRef<HTMLDivElement>(null);

  const isGateVisible = Boolean(user && !((typeof window !== 'undefined' ? localStorage.getItem(`last_agreed_version_${user?.id || user?.clientCode || 'guest'}`) : null) === CURRENT_POLICY_VERSION && Boolean(user?.id)) && user?.acceptedLegalVersion !== CURRENT_POLICY_VERSION && user?.agreedPolicyVersion !== CURRENT_POLICY_VERSION && isOpen && unconsentedPolicies.length > 0);
  useFocusTrap({
    isOpen: isGateVisible,
    containerRef: dialogRef,
    nonDismissible: true,
  });

  const checkScrollBottom = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    if (atBottom) setIsScrolledToBottom(true);
  }, []);

  const scrollToConsent = () => {
    if (contentRef.current) {
      contentRef.current.scrollTo({ top: contentRef.current.scrollHeight, behavior: 'smooth' });
      setIsScrolledToBottom(true);
    }
  };

  // Synchronous guard scoped per user (checks server acceptedLegalVersion / agreedPolicyVersion + local cache)
  const userKey = user?.id || user?.clientCode || 'guest';
  const userAgreedKey = `last_agreed_version_${userKey}`;
  const localAgreedVersion = typeof window !== 'undefined' ? localStorage.getItem(userAgreedKey) : null;
  const isAlreadyAgreed =
    (localAgreedVersion === CURRENT_POLICY_VERSION && Boolean(user?.id)) ||
    user?.acceptedLegalVersion === CURRENT_POLICY_VERSION ||
    user?.agreedPolicyVersion === CURRENT_POLICY_VERSION;

  useEffect(() => {
    if (isAlreadyAgreed || !user) {
      setIsOpen(false);
      return;
    }

    const checkConsents = async () => {
      try {
        const userId = user.id || user.email || user.clientCode || 'anon-client';
        const pending = await LegalPoliciesRepository.checkUserUnconsentedMaterialPolicies(userId);
        if (pending && pending.length > 0) {
          setUnconsentedPolicies(pending);
          setIsOpen(true);
        } else {
          setIsOpen(false);
        }
      } catch (e) {
        console.warn('Consent check failed', e);
      }
    };

    checkConsents();
  }, [user, isAlreadyAgreed]);

  // Broadcast modal visibility so floating pills/drawers/cookie banner hide & lock body scroll on mobile/desktop
  useEffect(() => {
    const isBlockingOpen = Boolean(!isAlreadyAgreed && isOpen && unconsentedPolicies.length > 0);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('domexit:legal_wall_toggle', { detail: { open: isBlockingOpen } })
      );
      window.dispatchEvent(
        new CustomEvent('domexit:blocking_modal_toggle', { detail: { open: isBlockingOpen } })
      );
    }

    let prevOverflow: string | null = null;
    if (typeof document !== 'undefined' && isBlockingOpen) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      requestAnimationFrame(checkScrollBottom);
    }

    return () => {
      if (typeof document !== 'undefined' && prevOverflow !== null) {
        document.body.style.overflow = prevOverflow;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('domexit:legal_wall_toggle', { detail: { open: false } })
        );
        window.dispatchEvent(
          new CustomEvent('domexit:blocking_modal_toggle', { detail: { open: false } })
        );
      }
    };
  }, [isAlreadyAgreed, isOpen, unconsentedPolicies.length, checkScrollBottom]);

  if (isAlreadyAgreed || !isOpen || unconsentedPolicies.length === 0) {
    return null;
  }

  const handleAcceptAll = async () => {
    if (!acceptedCheck || !user) return;
    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      await withAsyncTimeout(
        (async () => {
          const userId = user.id || user.email || user.clientCode || 'anon-client';

          // 1. Append-only server persistence (server atomically stamps acceptedLegalVersion & agreedPolicyVersion on user)
          await UserConsentsRepository.recordConsent({
            userId: user.id,
            clientCode: user.clientCode,
            email: user.email,
            phone: user.phone,
            policyVersion: CURRENT_POLICY_VERSION,
            formSource: 'consent_gate_modal_v2.1',
            consents: {
              pdProcessing: true,
              termsAgreed: true,
              ads: false,
              distribution: false,
            },
          });

          // 2. Record client proof-of-consent records in vault
          for (const pol of unconsentedPolicies) {
            await LegalPoliciesRepository.recordProofOfConsent({
              userId,
              clientCode: user.clientCode,
              userFullName: user.name || user.email || 'Пользователь DomExit',
              policyType: pol.policyType,
              policyVersion: pol.versionNumber,
              policySha256: pol.sha256Hash,
              consentMethod: 'reconsent_modal',
            });
          }

          localStorage.setItem(userAgreedKey, CURRENT_POLICY_VERSION);
          clientCache.invalidatePrefix('/api/data/user_consents');
          clientCache.invalidatePrefix('/api/data/users');
          await refreshUserProfile();
        })(),
        15000,
        ASYNC_NETWORK_TIMEOUT_MESSAGE
      );

      setIsOpen(false);
    } catch (err: any) {
      setErrorMsg(err?.message || ASYNC_NETWORK_TIMEOUT_MESSAGE);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[95] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto overscroll-contain"
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-gate-title"
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-3xl max-w-xl w-full max-h-[90dvh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-800 to-teal-900 text-white p-5 sm:p-7 space-y-2.5 shrink-0">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-white/10 text-emerald-300 flex items-center justify-center font-bold shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold tracking-wider text-emerald-300">
                152-ФЗ «О персональных данных» • Роскомнадзор
              </span>
              <h2 id="consent-gate-title" className="text-lg sm:text-xl font-black text-white">
                Обновление юридических документов
              </h2>
            </div>
          </div>
          <p className="text-xs text-slate-200 leading-relaxed">
            В регламент платформы внесены существенные изменения в соответствии с требованиями законодательства РФ. Для продолжения работы в защищенном контуре ознакомьтесь с обновленными редакциями.
          </p>
        </div>

        {/* Scrollable Updated Policies & Consent Body */}
        <div
          ref={contentRef}
          onScroll={checkScrollBottom}
          className="p-4 sm:p-6 space-y-4 min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="space-y-3">
            {unconsentedPolicies.map((pol) => (
              <div
                key={pol.id}
                className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">{pol.policyNameRu}</span>
                  <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono font-bold text-[10px] shrink-0">
                    v{pol.versionNumber}
                  </span>
                </div>
                <p className="text-slate-600">{pol.changeSummary}</p>
                <div className="text-[11px] font-mono text-slate-400 truncate">
                  SHA-256: {pol.sha256Hash}
                </div>
              </div>
            ))}
          </div>

          {/* Accessible 44px+ Mobile Tap-Target Checkbox */}
          <div className="pt-1">
            <label
              className={`flex items-start gap-3 p-3.5 rounded-2xl border transition-colors min-h-[44px] cursor-pointer group ${
                acceptedCheck
                  ? 'bg-emerald-50/70 border-emerald-300'
                  : 'bg-slate-50 border-slate-200 hover:border-slate-300'
              }`}
            >
              <input
                type="checkbox"
                checked={acceptedCheck}
                onChange={(e) => setAcceptedCheck(e.target.checked)}
                disabled={isSubmitting}
                className="mt-0.5 w-5 h-5 shrink-0 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
              />
              <span className="text-xs text-slate-700 leading-relaxed group-hover:text-slate-900 select-none">
                Я подтверждаю ознакомление с обновленными редакциями документов, согласен с условиями обработки данных в защищенном контуре Yandex Cloud и даю согласие на продолжение работы.
              </span>
            </label>
          </div>
        </div>

        {/* Sticky Footer Actions + Always-Visible Error Banner */}
        <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-200 shrink-0 space-y-3">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/legal/archive"
                target="_blank"
                className="text-xs font-bold text-slate-600 hover:text-emerald-700 underline transition-colors"
              >
                Архив и журнал версий
              </Link>
              {!acceptedCheck && !isScrolledToBottom && (
                <button
                  type="button"
                  onClick={scrollToConsent}
                  className="text-[11px] font-bold text-amber-800 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 px-2.5 py-1 rounded-lg border border-amber-300 transition-colors cursor-pointer"
                >
                  Прокрутите вниз и отметьте согласие ↓
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleAcceptAll}
              disabled={!acceptedCheck || isSubmitting}
              className={`w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl font-bold text-xs shadow-md transition-all flex items-center justify-center space-x-2 ${
                acceptedCheck && !isSubmitting
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Фиксация согласия...</span>
                </>
              ) : (
                <span>Принять и продолжить</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
