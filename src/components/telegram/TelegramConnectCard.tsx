import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../i18n/LanguageContext';
import { apiClient } from '../../services/apiClient';
import { usePublicChannelsStore } from '../../stores/usePublicChannelsStore';
import {
  Send,
  CheckCircle2,
  Bell,
  Unlink,
  RefreshCw,
  ExternalLink,
  ShieldCheck,
  Zap,
} from 'lucide-react';

interface TelegramNotificationPreferences {
  matchingLots: boolean;
  dealStatuses: boolean;
  slaReminders: boolean;
}

const DEFAULT_PREFERENCES: TelegramNotificationPreferences = {
  matchingLots: true,
  dealStatuses: true,
  slaReminders: true,
};

const PREFERENCE_ITEMS: Array<{
  key: keyof TelegramNotificationPreferences;
  label: string;
}> = [
  { key: 'matchingLots', label: 'Новые подходящие лоты' },
  { key: 'dealStatuses', label: 'Статусы сделок' },
  { key: 'slaReminders', label: 'Напоминания SLA' },
];

interface TelegramConnectCardProps {
  className?: string;
  compact?: boolean;
  onLinkComplete?: () => void;
}

export const TelegramConnectCard: React.FC<TelegramConnectCardProps> = ({
  className = '',
  compact = false,
  onLinkComplete,
}) => {
  const { isAuthenticated, loading: authLoading, openAuthModal } = useAuth();
  const { language } = useLanguage();
  const { channels } = usePublicChannelsStore();

  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [botUsername, setBotUsername] = useState('');
  const [channelUrl, setChannelUrl] = useState('');
  const [linked, setLinked] = useState(false);
  const [telegramUsername, setTelegramUsername] = useState<string | undefined>();
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [preferences, setPreferences] = useState<TelegramNotificationPreferences>(DEFAULT_PREFERENCES);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [connecting, setConnecting] = useState(false);
  const [deepLink, setDeepLink] = useState<string | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const onLinkCompleteRef = useRef(onLinkComplete);

  useEffect(() => {
    onLinkCompleteRef.current = onLinkComplete;
  }, [onLinkComplete]);

  const resolvedBotHref = (() => {
    const cleanUser = botUsername.replace(/^@+/, '').trim();
    if (cleanUser) return `https://t.me/${cleanUser}`;
    return channels.telegramBotUrl || channelUrl || channels.telegramChannelUrl || '';
  })();

  const fetchStatus = useCallback(async () => {
    if (authLoading) return;
    if (!isAuthenticated) {
      setLoading(false);
      return;
    }

    try {
      setErrorMsg(null);
      const res = await apiClient.telegram.getStatus();
      setConfigured(res.configured);
      setBotUsername(res.botUsername || '');
      setChannelUrl(res.channelUrl || '');
      setLinked(res.linked);
      if (res.linked && onLinkCompleteRef.current) {
        onLinkCompleteRef.current();
      }
      setTelegramUsername(res.telegramUsername);
      const master = res.notificationsEnabled !== false;
      setNotificationsEnabled(master);
      setPreferences({
        matchingLots: res.preferences?.matchingLots ?? master,
        dealStatuses: res.preferences?.dealStatuses ?? master,
        slaReminders: res.preferences?.slaReminders ?? master,
      });
    } catch (err: any) {
      console.warn('Failed to load telegram status:', err.message);
    } finally {
      setLoading(false);
    }
  }, [authLoading, isAuthenticated]);

  useEffect(() => {
    fetchStatus();
    const handleFocus = () => {
      fetchStatus();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [fetchStatus]);

  useEffect(() => {
    if (!deepLink || linked) return;
    const interval = setInterval(() => {
      fetchStatus();
    }, 3000);
    const timeout = setTimeout(() => {
      clearInterval(interval);
    }, 120000);
    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [deepLink, linked, fetchStatus]);

  const handleStartConnect = async () => {
    if (!isAuthenticated) {
      openAuthModal('Авторизуйтесь для привязки Telegram к вашему аккаунту');
      return;
    }

    try {
      setConnecting(true);
      setErrorMsg(null);
      const data = await apiClient.telegram.createLinkToken();
      setDeepLink(data.deepLink);
      window.open(data.deepLink, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setErrorMsg(err.message || 'Не удалось сгенерировать ссылку для привязки');
    } finally {
      setConnecting(false);
    }
  };

  const handleToggleMasterNotifications = async () => {
    const nextVal = !notificationsEnabled;
    const prevPrefs = preferences;
    const nextPrefs = {
      matchingLots: nextVal,
      dealStatuses: nextVal,
      slaReminders: nextVal,
    };
    setNotificationsEnabled(nextVal);
    setPreferences(nextPrefs);
    setSavingPrefs(true);
    try {
      await apiClient.telegram.updatePreferences({
        notificationsEnabled: nextVal,
        preferences: nextPrefs,
      });
    } catch {
      setNotificationsEnabled(!nextVal);
      setPreferences(prevPrefs);
      setErrorMsg('Не удалось сохранить настройки уведомлений');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleTogglePreference = async (key: keyof TelegramNotificationPreferences) => {
    const prevPrefs = preferences;
    const nextPrefs = { ...preferences, [key]: !preferences[key] };
    const nextMaster = nextPrefs.matchingLots || nextPrefs.dealStatuses || nextPrefs.slaReminders;
    setPreferences(nextPrefs);
    setNotificationsEnabled(nextMaster);
    setSavingPrefs(true);
    setErrorMsg(null);
    try {
      await apiClient.telegram.updatePreferences({
        notificationsEnabled: nextMaster,
        preferences: nextPrefs,
      });
    } catch {
      setPreferences(prevPrefs);
      setNotificationsEnabled(prevPrefs.matchingLots || prevPrefs.dealStatuses || prevPrefs.slaReminders);
      setErrorMsg('Не удалось сохранить выбранную категорию уведомлений');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleUnlink = async () => {
    try {
      setUnlinking(true);
      setErrorMsg(null);
      await apiClient.telegram.unlink();
      setLinked(false);
      setTelegramUsername(undefined);
      setDeepLink(null);
      setConfirmUnlink(false);
      setTestResult(null);
      await fetchStatus();
    } catch (err: any) {
      setErrorMsg(err.message || 'Ошибка при отключении Telegram');
    } finally {
      setUnlinking(false);
    }
  };

  const handleSendTest = async () => {
    try {
      setTestSending(true);
      setTestResult(null);
      const res = await apiClient.telegram.testNotification();
      if (res.sent) {
        setTestResult({
          ok: true,
          text:
            res.message ||
            (language === 'ru' ? 'Тестовое уведомление отправлено' : 'Test notification sent'),
        });
      } else {
        const emailNote = res.emailFallbackSent
          ? language === 'ru'
            ? ' Резервное письмо отправлено на ваш Email.'
            : ' A fallback notification was sent to your Email.'
          : '';
        setTestResult({
          ok: false,
          text: `${
            res.error ||
            res.description ||
            res.message ||
            (language === 'ru'
              ? 'Не удалось доставить за 10 сек — проверьте доступность Telegram'
              : 'Delivery failed within 10s — check Telegram availability')
          }${emailNote}`,
        });
      }
    } catch (err: any) {
      const rawMsg = String(err?.message || '');
      const isTimeout = /timeout|превышен|timed out|abort/i.test(rawMsg);
      setTestResult({
        ok: false,
        text: isTimeout
          ? language === 'ru'
            ? 'Не удалось доставить за 10 сек — проверьте доступность Telegram'
            : 'Delivery timed out (10s) — check Telegram availability'
          : rawMsg ||
            (language === 'ru'
              ? 'Не удалось доставить тестовое уведомление'
              : 'Failed to deliver test notification'),
      });
    } finally {
      setTestSending(false);
    }
  };

  if (compact) {
    if (!isAuthenticated) {
      return (
        <div className={`p-3 rounded-2xl bg-white border border-slate-200 text-slate-800 shadow-xs flex items-center justify-between gap-3 ${className}`}>
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-xl bg-sky-50 text-sky-600 border border-sky-200/60 flex items-center justify-center shrink-0">
              <Send className="w-4 h-4 -rotate-12 translate-x-0.5" />
            </div>
            <div>
              <span className="text-xs font-bold text-slate-900 block">Telegram OS</span>
              <span className="text-xs text-slate-500">Войдите для мгновенных пуш-уведомлений и чата</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openAuthModal('Авторизуйтесь для привязки Telegram')}
            className="min-h-[44px] px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer shrink-0"
          >
            Войти
          </button>
        </div>
      );
    }

    if (loading) {
      return (
        <div className={`p-3 rounded-2xl bg-white border border-slate-200 text-slate-600 shadow-xs flex items-center justify-center space-x-2 text-xs ${className}`}>
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-sky-500" />
          <span>Проверка подключения к Telegram...</span>
        </div>
      );
    }

    return (
      <div className={`p-3.5 rounded-2xl bg-gradient-to-r from-emerald-50/70 via-white to-sky-50/50 border border-emerald-200/80 text-slate-900 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${className}`}>
        <div className="flex items-center space-x-3">
          <div className="w-8 h-8 rounded-xl bg-sky-100 text-sky-600 border border-sky-200 flex items-center justify-center shrink-0">
            <Send className="w-4 h-4 -rotate-12 translate-x-0.5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="font-bold text-xs text-slate-900">Telegram OS:</span>
              {linked ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                  <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                  <span>{telegramUsername ? `@${telegramUsername}` : (language === 'ru' ? 'Подключен' : 'Connected')}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                  {language === 'ru' ? 'Не подключен' : 'Not connected'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {linked
                ? language === 'ru'
                  ? 'Мгновенные статусы сделок и прямая связь с куратором в Telegram'
                  : 'Instant deal statuses and direct curator chat in Telegram'
                : language === 'ru'
                ? 'Подключите Telegram для получения статусов проверки и уведомлений'
                : 'Connect Telegram for audit updates and notifications'}
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2 shrink-0">
          {linked ? (
            resolvedBotHref ? (
              <a
                href={resolvedBotHref}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-sky-600 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
              >
                <span>{language === 'ru' ? 'Диалог с ботом' : 'Open Bot'}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : null
          ) : (
            <button
              type="button"
              onClick={handleStartConnect}
              disabled={connecting}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5 -rotate-12" />
              <span>
                {connecting
                  ? language === 'ru' ? 'Генерация...' : 'Generating...'
                  : language === 'ru' ? 'Подключить Telegram' : 'Connect Telegram'}
              </span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className={`p-5 rounded-2xl bg-white border border-slate-200 text-slate-900 shadow-xs ${className}`}>
        <div className="flex items-center space-x-3 mb-3">
          <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-600 border border-sky-200 flex items-center justify-center shrink-0">
            <Send className="w-5 h-5 -rotate-12 translate-x-0.5" />
          </div>
          <div>
            <h4 className="font-bold text-sm text-slate-900">Telegram Operating System</h4>
            <p className="text-xs text-slate-500">Мгновенные уведомления и чат с куратором</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => openAuthModal('Авторизуйтесь для привязки Telegram')}
          className="w-full min-h-[44px] py-2.5 px-4 bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer shadow-xs"
        >
          Войти для подключения Telegram
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className={`p-5 rounded-2xl bg-white border border-slate-200 text-slate-600 shadow-xs ${className}`}>
        <div className="flex items-center justify-center space-x-2 py-4 text-xs text-slate-500">
          <RefreshCw className="w-4 h-4 animate-spin text-sky-500" />
          <span>Проверка подключения к Telegram...</span>
        </div>
      </div>
    );
  }

  return (
    <div className={`p-5 sm:p-6 rounded-2xl bg-white border border-slate-200 text-slate-900 shadow-xs ${className}`}>
      {/* Header */}
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-600 border border-sky-200 flex items-center justify-center shrink-0 shadow-2xs">
            <Send className="w-5 h-5 -rotate-12 translate-x-0.5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h4 className="font-bold text-sm text-slate-900">DomExit Telegram OS</h4>
              {linked ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                  <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                  Подключен
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                  Не подключен
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {linked
                ? telegramUsername
                  ? `@${telegramUsername}`
                  : 'Аккаунт привязан к боту'
                : 'Синхронизация статусов, сделок и прямой чат'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={fetchStatus}
          title="Обновить статус"
          aria-label="Обновить статус подключения Telegram"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer border border-slate-200 shrink-0"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>

      {errorMsg && (
        <div className="mb-3 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
          {errorMsg}
        </div>
      )}

      {/* State 1: Linked */}
      {linked ? (
        <div className="space-y-3.5">
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-700 font-semibold flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-sky-600" />
                Мгновенные уведомления:
              </span>
              <button
                type="button"
                disabled={savingPrefs}
                onClick={handleToggleMasterNotifications}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60 ${
                  notificationsEnabled
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : 'bg-slate-200 text-slate-600'
                }`}
              >
                {notificationsEnabled ? 'Включены' : 'Выключены'}
              </button>
            </div>

            {/* Granular Notification Categories */}
            <div className="space-y-2 pt-2 border-t border-slate-200/80">
              {PREFERENCE_ITEMS.map((item) => (
                <label
                  key={item.key}
                  className="flex items-center justify-between gap-2 text-xs text-slate-700 cursor-pointer select-none"
                >
                  <span>{item.label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(preferences[item.key])}
                    disabled={savingPrefs}
                    onChange={() => handleTogglePreference(item.key)}
                    className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                  />
                </label>
              ))}
            </div>

            <div className="text-xs text-slate-500 flex items-center gap-1.5 pt-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              Шифрование сессии и защита персональных данных (152-ФЗ)
            </div>
          </div>

          {/* Live Test Notification Ping (10s server timeout) */}
          <div className="space-y-2">
            <button
              type="button"
              onClick={handleSendTest}
              disabled={testSending}
              className="w-full min-h-[44px] py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-xs font-bold text-sky-700 flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Zap className="w-3.5 h-3.5 text-sky-600" />
              {testSending
                ? language === 'ru'
                  ? 'Отправка тестового пинга...'
                  : 'Sending test ping...'
                : language === 'ru'
                ? 'Отправить тестовый пинг в Telegram'
                : 'Send Test Telegram Ping'}
            </button>
            {testResult && (
              <p
                className={`text-xs text-center p-2 rounded-lg border ${
                  testResult.ok
                    ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
                    : 'text-rose-700 bg-rose-50 border-rose-200'
                }`}
              >
                {testResult.text}
              </p>
            )}
          </div>

          {/* Bot Dialogue Link & Inline Unlink Confirmation */}
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              {resolvedBotHref ? (
                <a
                  href={resolvedBotHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-sky-600 hover:text-sky-700 font-bold inline-flex items-center gap-1 transition-colors"
                >
                  <span>Открыть диалог с ботом</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : (
                <span className="text-xs text-slate-400">Бот подключён</span>
              )}

              {!confirmUnlink && (
                <button
                  type="button"
                  onClick={() => setConfirmUnlink(true)}
                  className="text-xs text-slate-500 hover:text-rose-600 font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Unlink className="w-3 h-3" />
                  <span>Отключить Telegram</span>
                </button>
              )}
            </div>

            {confirmUnlink && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 space-y-2">
                <p className="text-xs font-semibold text-rose-900">
                  Отключить привязку Telegram от вашего аккаунта? Уведомления перестанут приходить в мессенджер.
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={unlinking}
                    onClick={() => setConfirmUnlink(false)}
                    className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Отмена
                  </button>
                  <button
                    type="button"
                    disabled={unlinking}
                    onClick={handleUnlink}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                  >
                    {unlinking ? 'Отключение...' : 'Подтвердить отключение'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* State 2: Not Linked */
        <div className="space-y-3">
          <p className="text-xs text-slate-600 leading-relaxed">
            Подключите Telegram, чтобы мгновенно получать статус проверки документов, уведомления о бронированиях и отвечать куратору прямо из мессенджера.
          </p>

          <button
            type="button"
            onClick={handleStartConnect}
            disabled={connecting}
            className="w-full min-h-[44px] py-3 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-xs transition-all cursor-pointer disabled:opacity-50"
          >
            <Send className="w-4 h-4 -rotate-12 translate-x-0.5" />
            <span>{connecting ? 'Генерация защищенной ссылки...' : 'Подключить Telegram'}</span>
          </button>

          {deepLink && (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
              <p className="text-slate-700 font-semibold">Ссылка сгенерирована! Нажмите кнопку ниже:</p>
              <a
                href={deepLink}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sky-600 hover:underline font-mono text-xs break-all block"
              >
                {deepLink}
              </a>
              <p className="text-xs text-slate-500">
                После запуска бота (/start) статус обновится автоматически через несколько секунд.
              </p>
            </div>
          )}

          {!configured && (
            <p className="text-xs text-amber-700 bg-amber-50 p-2 rounded-lg border border-amber-200">
              Режим настройки: ссылка будет активирована сразу после добавления токена бота на сервере.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
