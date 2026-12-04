import React from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';

export interface ConsentState {
  pdProcessing: boolean;
  termsAgreed: boolean;
  ads: boolean;
}

interface ConsentCheckboxesProps {
  value: ConsentState;
  onChange: (updated: ConsentState) => void;
  className?: string;
  disabled?: boolean;
}

export const ConsentCheckboxes: React.FC<ConsentCheckboxesProps> = ({
  value,
  onChange,
  className = '',
  disabled = false,
}) => {
  return (
    <div
      className={`bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 text-xs text-slate-700 ${className}`}
    >
      <div className="flex items-center space-x-2 text-slate-800 font-bold border-b border-slate-200 pb-2">
        <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
        <span className="text-xs uppercase tracking-wider text-slate-600">
          Правовое согласие и защита данных
        </span>
      </div>

      {/* Checkbox 1: Mandatory Personal Data Processing */}
      <label className="flex items-start gap-3 py-2 min-h-[44px] cursor-pointer select-none">
        <span className="relative inline-flex items-center justify-center min-w-[44px] min-h-[44px] -m-2.5 shrink-0">
          <input
            type="checkbox"
            required
            disabled={disabled}
            checked={value.pdProcessing}
            onChange={(e) => onChange({ ...value, pdProcessing: e.target.checked })}
            className="peer absolute inset-0 w-full h-full min-w-[44px] min-h-[44px] opacity-0 cursor-pointer z-10 m-0 disabled:cursor-not-allowed"
          />
          <span
            aria-hidden="true"
            className="w-5 h-5 rounded border-2 border-slate-300 bg-white flex items-center justify-center transition-colors peer-checked:bg-emerald-600 peer-checked:border-emerald-600 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-500 peer-disabled:opacity-50"
          >
            {value.pdProcessing && <span className="w-2.5 h-1.5 border-b-2 border-l-2 border-white -rotate-45 -mt-0.5" />}
          </span>
        </span>
        <span className="leading-snug">
          <strong className="text-slate-900">Я даю согласие</strong> на обработку моих персональных
          данных в соответствии с{' '}
          <Link
            to="/legal/consent-pd"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-700 underline font-semibold hover:text-emerald-800 inline-flex items-center min-h-[44px] py-2"
          >
            Согласием на обработку ПД
          </Link>{' '}
          и ознакомлен с{' '}
          <Link
            to="/legal/privacy"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-700 underline font-semibold hover:text-emerald-800 inline-flex items-center min-h-[44px] py-2"
          >
            Политикой конфиденциальности
          </Link>
          <span className="text-rose-600 ml-0.5">*</span>
        </span>
      </label>

      {/* Checkbox 2: Mandatory Terms of Service Agreement */}
      <label className="flex items-start gap-3 py-2 min-h-[44px] cursor-pointer select-none">
        <span className="relative inline-flex items-center justify-center min-w-[44px] min-h-[44px] -m-2.5 shrink-0">
          <input
            type="checkbox"
            required
            disabled={disabled}
            checked={value.termsAgreed}
            onChange={(e) => onChange({ ...value, termsAgreed: e.target.checked })}
            className="peer absolute inset-0 w-full h-full min-w-[44px] min-h-[44px] opacity-0 cursor-pointer z-10 m-0 disabled:cursor-not-allowed"
          />
          <span
            aria-hidden="true"
            className="w-5 h-5 rounded border-2 border-slate-300 bg-white flex items-center justify-center transition-colors peer-checked:bg-emerald-600 peer-checked:border-emerald-600 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-500 peer-disabled:opacity-50"
          >
            {value.termsAgreed && <span className="w-2.5 h-1.5 border-b-2 border-l-2 border-white -rotate-45 -mt-0.5" />}
          </span>
        </span>
        <span className="leading-snug">
          <strong className="text-slate-900">Я принимаю</strong> условия{' '}
          <Link
            to="/legal/terms"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-700 underline font-semibold hover:text-emerald-800 inline-flex items-center min-h-[44px] py-2"
          >
            Пользовательского соглашения платформы
          </Link>{' '}
          и регламент расчетов через эскроу/СБР
          <span className="text-rose-600 ml-0.5">*</span>
        </span>
      </label>

      {/* Checkbox 3: Strictly Optional Marketing & Ads under 38-FZ */}
      <label className="flex items-start gap-3 py-2 min-h-[44px] cursor-pointer select-none border-t border-slate-100">
        <span className="relative inline-flex items-center justify-center min-w-[44px] min-h-[44px] -m-2.5 shrink-0">
          <input
            type="checkbox"
            disabled={disabled}
            checked={value.ads}
            onChange={(e) => onChange({ ...value, ads: e.target.checked })}
            className="peer absolute inset-0 w-full h-full min-w-[44px] min-h-[44px] opacity-0 cursor-pointer z-10 m-0 disabled:cursor-not-allowed"
          />
          <span
            aria-hidden="true"
            className="w-5 h-5 rounded border-2 border-slate-300 bg-white flex items-center justify-center transition-colors peer-checked:bg-emerald-600 peer-checked:border-emerald-600 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-500 peer-disabled:opacity-50"
          >
            {value.ads && <span className="w-2.5 h-1.5 border-b-2 border-l-2 border-white -rotate-45 -mt-0.5" />}
          </span>
        </span>
        <span className="text-slate-600 leading-snug">
          Я согласен получать информационные и рекламные уведомления о новых дисконтных объектах,
          ставках банков и статусе сделок в соответствии со ст. 18 ФЗ-38 «О рекламе» (
          <Link
            to="/legal/consent-ads"
            target="_blank"
            rel="noreferrer"
            className="text-slate-700 underline hover:text-emerald-700 inline-flex items-center min-h-[44px] min-w-[44px] py-2"
          >
            Согласие на рассылку
          </Link>
          , опционально)
        </span>
      </label>
    </div>
  );
};
