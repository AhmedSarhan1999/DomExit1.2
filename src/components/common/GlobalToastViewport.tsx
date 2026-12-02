import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, ShieldAlert } from 'lucide-react';
import { GLOBAL_TOAST_EVENT, GlobalToastPayload } from '../../utils/globalToast';

export const GlobalToastViewport: React.FC = () => {
  const [toasts, setToasts] = useState<GlobalToastPayload[]>([]);

  useEffect(() => {
    const handleToast = (e: Event) => {
      const custom = e as CustomEvent<GlobalToastPayload>;
      const payload = custom.detail;
      if (!payload || !payload.message) return;

      setToasts((prev) => {
        // Prevent flooding identical messages back-to-back
        const deduped = prev.filter((t) => t.message !== payload.message);
        return [...deduped.slice(-4), payload];
      });

      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== payload.id));
      }, payload.durationMs || 6000);
    };

    window.addEventListener(GLOBAL_TOAST_EVENT, handleToast);
    return () => window.removeEventListener(GLOBAL_TOAST_EVENT, handleToast);
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-5 right-5 z-[100] flex flex-col gap-2.5 max-w-md w-[calc(100vw-2.5rem)] pointer-events-none"
      role="region"
      aria-live="assertive"
      aria-label="Уведомления системы"
    >
      {toasts.map((toast) => {
        const isError = toast.type === 'error';
        const isWarning = toast.type === 'warning';
        const isSuccess = toast.type === 'success';

        const containerStyle = isError
          ? 'bg-rose-950/95 border-rose-500/60 text-white shadow-2xl shadow-rose-950/30'
          : isWarning
          ? 'bg-amber-950/95 border-amber-500/60 text-white shadow-2xl shadow-amber-950/30'
          : isSuccess
          ? 'bg-emerald-950/95 border-emerald-500/60 text-white shadow-2xl shadow-emerald-950/30'
          : 'bg-slate-900/95 border-slate-700 text-white shadow-2xl';

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto rounded-2xl border p-4 backdrop-blur-md flex items-start gap-3 transition-all animate-fade-in ${containerStyle}`}
          >
            <div className="shrink-0 mt-0.5">
              {isError ? (
                <AlertTriangle className="w-5 h-5 text-rose-400" />
              ) : isWarning ? (
                <ShieldAlert className="w-5 h-5 text-amber-400" />
              ) : isSuccess ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-400" />
              ) : (
                <Info className="w-5 h-5 text-sky-400" />
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-1">
              {(toast.status || toast.code || toast.requestId) && isError && (
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-rose-300">
                  {toast.status ? <span>HTTP {toast.status}</span> : null}
                  {toast.status && toast.code ? <span>•</span> : null}
                  {toast.code ? <span>{toast.code}</span> : null}
                  {toast.requestId ? <span>• ID: {toast.requestId}</span> : null}
                </div>
              )}
              <p className="text-xs font-bold leading-relaxed break-words">
                {toast.message}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              aria-label="Закрыть уведомление"
              className="shrink-0 p-1 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
