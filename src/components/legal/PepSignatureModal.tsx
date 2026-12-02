import React, { useState, useEffect, useRef } from 'react';
import {
  FileCheck,
  Shield,
  X,
  Send,
  Mail,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Lock,
  ExternalLink,
  Clock,
  Key,
  Download,
} from 'lucide-react';
import { apiClient, ApiError } from '../../services/apiClient';
import { TelegramConnectCard } from '../telegram/TelegramConnectCard';
import { downloadPepCertificate, formatPepChannelRu } from '../../utils/pepCertificate';
import { showErrorToast, showSuccessToast } from '../../utils/globalToast';

export type PepModalDocumentType =
  | 'nda_viewing_act'
  | 'seller_exclusive_consent'
  | 'buyer_reservation_terms'
  | 'buyer_nda'
  | 'buyer_offer'
  | 'application_offer'
  | 'seller_consent'
  | 'agency_agreement'
  | 'cession_preliminary';

interface PepSignatureModalProps {
  isOpen: boolean;
  onClose: () => void;
  documentType: PepModalDocumentType;
  lotCode: string;
  onSigned?: (signatureRecord: any) => void;
}

export const PepSignatureModal: React.FC<PepSignatureModalProps> = ({
  isOpen,
  onClose,
  documentType,
  lotCode,
  onSigned,
}) => {
  const [loading, setLoading] = useState(true);
  const [docPreview, setDocPreview] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);

  // OTP flow state
  const [deliveryChannel, setDeliveryChannel] = useState<'email' | 'telegram'>('email');
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [signLoading, setSignLoading] = useState(false);
  const submitLockRef = useRef<boolean>(false);
  const [timerSec, setTimerSec] = useState(300);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [rateLimitSec, setRateLimitSec] = useState(0);
  const [deliveryTargetText, setDeliveryTargetText] = useState('');
  const [needsTelegramLink, setNeedsTelegramLink] = useState(false);
  const [signedCertificate, setSignedCertificate] = useState<any | null>(null);

  useEffect(() => {
    // Full state reset on open, close, or document/lot switch (BUG-042, 043, 060, 116)
    setError(null);
    setNeedsTelegramLink(false);
    setDeliveryChannel('email');
    setOtpRequested(false);
    setOtpLoading(false);
    setOtpCode('');
    setSignLoading(false);
    submitLockRef.current = false;
    setTimerSec(300);
    setResendCooldownSec(0);
    setRateLimitSec(0);
    setDeliveryTargetText('');
    setSignedCertificate(null);
    if (!isOpen) return;
    setDocPreview(null);
    loadPreview();
  }, [isOpen, documentType, lotCode]);

  // Countdown timer for OTP expiry (only runs after server confirms 200 OK)
  useEffect(() => {
    if (!otpRequested || timerSec <= 0 || signedCertificate) return;
    const interval = setInterval(() => {
      setTimerSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [otpRequested, timerSec, signedCertificate]);

  // Countdown timer for resend button cooldown (60s)
  useEffect(() => {
    if (!otpRequested || resendCooldownSec <= 0 || signedCertificate) return;
    const interval = setInterval(() => {
      setResendCooldownSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [otpRequested, resendCooldownSec, signedCertificate]);

  // Countdown timer for HTTP 429 rate-limit wait time
  useEffect(() => {
    if (rateLimitSec <= 0) return;
    const interval = setInterval(() => {
      setRateLimitSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [rateLimitSec]);

  const loadPreview = async () => {
    try {
      setLoading(true);
      setError(null);
      setNeedsTelegramLink(false);

      const res = await apiClient.pep.getPreview(documentType, lotCode);
      const previewObj = res.preview || {
        documentType: res.documentType || documentType,
        documentTitle: res.title || 'Юридический документ (ПЭП 63-ФЗ)',
        documentVersion: res.version || '1.0',
        canonicalText: res.text || '',
        documentTextHashSha256: res.sha256Hex || '',
      };
      setDocPreview(previewObj);

      const sigRec = res.signatureRecord || res.existingSignature;
      if (res.alreadySigned && sigRec) {
        setSignedCertificate({
          id: sigRec.id,
          lotCode: sigRec.lotCode || lotCode,
          signedAt: sigRec.signedAt,
          documentType: sigRec.documentType,
          documentTitle: sigRec.documentTitle || previewObj.documentTitle,
          documentTextHashSha256: sigRec.documentTextHashSha256 || sigRec.docHashSha256 || previewObj.documentTextHashSha256,
          deliveryChannel: sigRec.deliveryChannel,
          verificationMethod: sigRec.verificationMethod || 'email_otp_63fz',
          ipHash: sigRec.ipHash,
          userName: sigRec.userName || sigRec.userNameMasked || 'Пользователь',
          userEmail: sigRec.userEmail,
          legalNote:
            'Документ ранее подписан простой электронной подписью (ПЭП) в соответствии со ст. 5 и 9 Федерального закона № 63-ФЗ «Об электронной подписи».',
        });
      } else {
        setSignedCertificate(null);
      }
    } catch (err: any) {
      const msg = showErrorToast(err, 'Не удалось загрузить проект документа');
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleRequestOtp = async (channelToUse?: 'email' | 'telegram') => {
    if (otpLoading || rateLimitSec > 0) return;
    const ch = channelToUse || deliveryChannel;
    try {
      setOtpLoading(true);
      setError(null);
      setNeedsTelegramLink(false);

      const res = await apiClient.pep.requestOtp(documentType, lotCode, ch);
      if (!res || res.ok === false) {
        throw new ApiError(400, (res as any)?.error || 'Не удалось отправить проверочный код', res);
      }

      // Transition to OTP entry state ONLY after actual 200 OK { ok: true }
      setOtpRequested(true);
      setOtpCode('');
      setRateLimitSec(0);
      setTimerSec(res.expiresInSec || 300);
      setResendCooldownSec(60);

      if (res.deliveryChannel === 'telegram') {
        const target = res.telegramUsername ? `@${res.telegramUsername}` : 'Telegram';
        setDeliveryTargetText(target);
        showSuccessToast(`✓ Код ПЭП отправлен в Telegram (${target})`);
      } else {
        const target = res.targetEmailMasked || 'ваш адрес эл. почты';
        setDeliveryTargetText(target);
        showSuccessToast(`✓ Код ПЭП отправлен на ${target}`);
      }
    } catch (err: any) {
      const status = err instanceof ApiError ? err.status : err?.status;
      if (status === 412) {
        setNeedsTelegramLink(true);
        const msg = 'Для получения кода в Telegram необходимо привязать аккаунт. Вы также можете получить код прямо на ваш Email.';
        setError(msg);
        showErrorToast(msg);
      } else if (status === 429) {
        const waitSec = Number(err?.retryAfterSec || err?.data?.retryAfterSec || err?.data?.retryAfter || 60);
        setRateLimitSec(Math.max(1, Math.ceil(waitSec)));
        const msg = showErrorToast(err, 'Превышен лимит отправки кодов ПЭП');
        setError(msg);
      } else {
        const msg = showErrorToast(err, 'Не удалось отправить проверочный код');
        setError(msg);
      }
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyAndSign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || signLoading) {
      return;
    }
    if (timerSec <= 0) {
      setError('Срок действия кода подтверждения истёк. Нажмите «Запросить новый код».');
      return;
    }
    if (!otpCode || otpCode.length !== 6) {
      setError('Введите 6-значный проверочный код');
      return;
    }

    submitLockRef.current = true;
    try {
      setSignLoading(true);
      setError(null);
      const idempotencyKey = `pep-${documentType}-${lotCode}-${Date.now()}`;
      const res = await apiClient.pep.verifyAndSign(documentType, lotCode, otpCode.trim(), idempotencyKey);
      const sigRec = res.signature || res.certificate || {};
      setSignedCertificate({
        id: sigRec.id,
        lotCode: sigRec.lotCode || lotCode,
        signedAt: sigRec.signedAt || new Date().toISOString(),
        documentType: sigRec.documentType || documentType,
        documentTitle: sigRec.documentTitle || docPreview?.documentTitle || 'Документ ПЭП',
        documentTextHashSha256: sigRec.documentTextHashSha256 || sigRec.docHashSha256 || docPreview?.documentTextHashSha256 || '',
        deliveryChannel: sigRec.deliveryChannel || deliveryChannel,
        verificationMethod: sigRec.verificationMethod || 'email_otp_63fz',
        ipHash: sigRec.ipHash,
        userName: sigRec.userName || sigRec.signatory?.name || 'Пользователь',
        userEmail: sigRec.userEmail,
        legalNote:
          'Документ подписан простой электронной подписью (ПЭП) в соответствии со ст. 5 и 9 Федерального закона № 63-ФЗ «Об электронной подписи».',
      });
      if (onSigned) {
        onSigned(sigRec);
      }
    } catch (err: any) {
      const msg = showErrorToast(err, 'Ошибка проверки кода подтверждения');
      setError(msg);
    } finally {
      submitLockRef.current = false;
      setSignLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/70 backdrop-blur-xs animate-fade-in overflow-y-auto">
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-2xl w-full p-6 sm:p-8 space-y-6 my-8 max-h-[92vh] overflow-y-auto font-sans">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 pb-4">
          <div className="space-y-1">
            <div className="flex items-center space-x-2 text-emerald-700">
              <Shield className="w-5 h-5 text-emerald-600" />
              <span className="text-xs font-bold uppercase tracking-wider">
                ПРОСТАЯ ЭЛЕКТРОННАЯ ПОДПИСЬ (ПЭП • 63-ФЗ)
              </span>
            </div>
            <h3 className="text-lg font-black text-slate-900">
              {docPreview?.documentTitle || 'Подписание юридического соглашения'}
            </h3>
            <p className="text-xs text-slate-500">
              Объект #{lotCode} • Равнозначно собственноручной подписи на бумажном носителе
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {(error || rateLimitSec > 0) && (
          <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-start space-x-2.5 animate-fade-in">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              {rateLimitSec > 0 ? (
                <span className="font-mono font-bold text-rose-700 block">
                  Превышен лимит (5 кодов/час). Повторите через {Math.floor(rateLimitSec / 60)}:
                  {(rateLimitSec % 60).toString().padStart(2, '0')}
                </span>
              ) : (
                error && <span className="font-bold block">{error}</span>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center space-y-3 text-slate-500">
            <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
            <span className="text-xs font-bold">Подготовка юридического проекта документа...</span>
          </div>
        ) : signedCertificate ? (
          /* Signature Certificate Screen */
          <div className="p-6 rounded-3xl bg-emerald-50/80 border-2 border-emerald-300 space-y-5 animate-fade-in text-xs">
            <div className="flex items-center space-x-3 text-emerald-900">
              <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div>
                <h4 className="text-base font-black">ДОКУМЕНТ УСПЕШНО ПОДПИСАН</h4>
                <p className="text-emerald-800 font-medium">
                  Юридический сертификат ПЭП зарегистрирован в защищенном реестре платформы
                </p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-emerald-200 space-y-2 font-mono text-[11px] text-slate-800">
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Реестровый ID:</span>
                <span className="font-bold">{signedCertificate.id || '—'}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Документ:</span>
                <span className="font-bold text-right">{signedCertificate.documentTitle}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Подписант:</span>
                <span className="font-bold">{signedCertificate.userName}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Дата и время (МСК):</span>
                <span className="font-bold">{new Date(signedCertificate.signedAt).toLocaleString('ru-RU')}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">SHA-256 хеш текста:</span>
                <span className="font-bold truncate max-w-xs">{signedCertificate.documentTextHashSha256}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Канал доставки OTP:</span>
                <span className="font-bold text-emerald-800">
                  {formatPepChannelRu(signedCertificate.deliveryChannel, signedCertificate.verificationMethod)}
                </span>
              </div>
              <div className="flex justify-between pt-0.5">
                <span className="text-slate-500">Правовой статус:</span>
                <span className="font-bold text-emerald-700">ст. 5, 6, 9 ФЗ № 63-ФЗ</span>
              </div>
            </div>

            <p className="text-emerald-950 font-sans leading-relaxed text-[11px]">
              {signedCertificate.legalNote}
            </p>

            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={() => downloadPepCertificate(signedCertificate)}
                className="flex-1 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors cursor-pointer shadow-sm flex items-center justify-center space-x-2"
              >
                <Download className="w-4 h-4" />
                <span>Скачать сертификат ПЭП</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="flex-1 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs transition-colors cursor-pointer shadow-md"
              >
                Закрыть окно сертификата
              </button>
            </div>
          </div>
        ) : needsTelegramLink ? (
          /* Telegram Binding Option with 1-click Email fallback */
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-2">
              <span className="font-bold block text-amber-950">Telegram не привязан к вашему аккаунту:</span>
              <p>
                Вы можете привязать Telegram-бота ниже, либо сразу получить проверочный код на ваш Email без дополнительных привязок.
              </p>
              <button
                type="button"
                onClick={() => {
                  setDeliveryChannel('email');
                  handleRequestOtp('email');
                }}
                className="mt-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs inline-flex items-center space-x-1.5 cursor-pointer shadow-xs"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Получить код на Email прямо сейчас</span>
              </button>
            </div>
            <TelegramConnectCard onLinkComplete={() => loadPreview()} />
          </div>
        ) : (
          /* Document Preview & OTP Signing Flow */
          <div className="space-y-5">
            {/* Canonical Document Text */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>Канонический текст документа ({docPreview?.documentVersion || '1.0'}):</span>
                <span className="font-mono truncate max-w-xs">
                  SHA-256: {docPreview?.documentTextHashSha256 || '—'}
                </span>
              </div>
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-xs font-mono text-slate-700 max-h-56 overflow-y-auto whitespace-pre-line leading-relaxed">
                {docPreview?.canonicalText || 'Загрузка текста документа...'}
              </div>
            </div>

            {/* OTP Section */}
            {!otpRequested ? (
              <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-3">
                <div className="space-y-0.5">
                  <span className="font-black text-xs text-emerald-950 block">
                    Подписание через одноразовый проверочный код (ПЭП • 63-ФЗ)
                  </span>
                  <p className="text-[11px] text-emerald-900/80">
                    Выберите удобный способ получения 6-значного кода подтверждения:
                  </p>
                </div>

                {/* Channel Selector */}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setDeliveryChannel('email')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center space-x-2.5 ${
                      deliveryChannel === 'email'
                        ? 'border-emerald-500 bg-white text-emerald-950 font-bold shadow-xs'
                        : 'border-emerald-200/60 bg-emerald-50/50 text-slate-600 hover:bg-white'
                    }`}
                  >
                    <Mail className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div>
                      <div className="text-xs">На Email (63-ФЗ)</div>
                      <div className="text-[10px] text-slate-500 font-normal">Основной канал</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDeliveryChannel('telegram')}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center space-x-2.5 ${
                      deliveryChannel === 'telegram'
                        ? 'border-emerald-500 bg-white text-emerald-950 font-bold shadow-xs'
                        : 'border-emerald-200/60 bg-emerald-50/50 text-slate-600 hover:bg-white'
                    }`}
                  >
                    <Send className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div>
                      <div className="text-xs">В Telegram-бот</div>
                      <div className="text-[10px] text-slate-500 font-normal">Для привязанных</div>
                    </div>
                  </button>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={otpLoading || rateLimitSec > 0}
                    onClick={() => handleRequestOtp()}
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 disabled:text-slate-600 text-white font-bold text-xs flex items-center justify-center space-x-1.5 transition-colors cursor-pointer shadow-xs"
                  >
                    {otpLoading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Отправка...</span>
                      </>
                    ) : rateLimitSec > 0 ? (
                      <>
                        <Clock className="w-3.5 h-3.5" />
                        <span>
                          Ожидайте {Math.floor(rateLimitSec / 60)}:{(rateLimitSec % 60).toString().padStart(2, '0')}
                        </span>
                      </>
                    ) : (
                      <>
                        {deliveryChannel === 'email' ? <Mail className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                        <span>
                          {deliveryChannel === 'email' ? 'Получить код на Email' : 'Получить код в Telegram'}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleVerifyAndSign} className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-emerald-950">
                    Код отправлен: {deliveryTargetText}
                  </span>
                  <span className="font-mono text-emerald-800 flex items-center space-x-1">
                    <Clock className="w-3.5 h-3.5" />
                    <span>
                      {Math.floor(timerSec / 60)}:{(timerSec % 60).toString().padStart(2, '0')}
                    </span>
                  </span>
                </div>

                <div className="flex items-center space-x-3">
                  <div className="relative flex-1">
                    <Key className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      autoFocus
                      required
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="6 цифр из сообщения"
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-white border border-slate-300 font-mono font-bold text-base tracking-widest text-slate-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={signLoading || otpCode.length !== 6 || timerSec <= 0}
                    className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-black text-xs transition-colors cursor-pointer shadow-xs shrink-0 flex items-center space-x-1.5"
                  >
                    {signLoading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Подписание...</span>
                      </>
                    ) : (
                      <>
                        <FileCheck className="w-3.5 h-3.5" />
                        <span>Подписать (ПЭП 63-ФЗ)</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1">
                  <span>Осталось попыток: 3 (после 3 неверных попыток код аннулируется)</span>
                  {rateLimitSec > 0 ? (
                    <span className="font-mono font-bold text-rose-700">
                      Лимит исчерпан • Повтор через {Math.floor(rateLimitSec / 60)}:{(rateLimitSec % 60).toString().padStart(2, '0')}
                    </span>
                  ) : resendCooldownSec > 0 && timerSec > 0 ? (
                    <span className="font-mono text-slate-500">
                      Запросить новый код через {resendCooldownSec} сек.
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={otpLoading || rateLimitSec > 0}
                      onClick={() => handleRequestOtp()}
                      className="text-emerald-700 hover:text-emerald-800 hover:underline font-bold cursor-pointer inline-flex items-center space-x-1 disabled:opacity-50"
                    >
                      {otpLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>{otpLoading ? 'Отправка...' : 'Запросить новый код'}</span>
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
