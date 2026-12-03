/**
 * DomExitConciergeWidget.tsx
 *
 * Floating Web Concierge Widget for DomExit.
 * Strictly gated behind `aiConciergeRag` feature flag (hidden if disabled).
 * Features:
 * - 4 starter quick-action prompt buttons.
 * - Source citation pills linking to verified platform pages.
 * - Guided Buy-Box extraction card with one-click "Сохранить в мой Buy-Box" confirmation.
 * - Warm Human Handoff button to call a live curator.
 * - 152-FZ PII safety and 600-character input bounds.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { useLanguage } from '../../i18n/LanguageContext';
import {
  MessageSquare,
  X,
  Send,
  Loader2,
  Sparkles,
  ShieldCheck,
  UserCheck,
  CheckCircle2,
  ExternalLink,
  ChevronDown,
  Building,
  ArrowRight,
  Bot,
  AlertCircle,
} from 'lucide-react';
import { useAiFeatureFlags } from '../../hooks/useAiFeatureFlags';
import { apiClient } from '../../services/apiClient';
import { useModalHistory } from '../../hooks/useModalHistory';
import { useFocusTrap } from '../../hooks/useFocusTrap';

interface MessageItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: Array<{ title: string; url: string; sourceType: string }>;
  matchedLots?: any[];
  suggestedBuyBox?: Record<string, any> | null;
  createdAt: string;
}

const STARTER_PROMPTS_RU = [
  'Как работает переуступка ДДУ?',
  'Подобрать квартиру в Buy-Box',
  'Как защищена сделка через СБР?',
  'Продать свою квартиру с 0% комиссии',
];

const STARTER_PROMPTS_EN = [
  'How does DDU assignment work?',
  'Find an apartment in my Buy-Box',
  'How is the deal protected via Escrow?',
  'Sell my apartment with 0% commission',
];

export const DomExitConciergeWidget: React.FC = () => {
  const location = useLocation();
  const { language } = useLanguage();
  const isRu = language === 'ru';
  const starterPrompts = isRu ? STARTER_PROMPTS_RU : STARTER_PROMPTS_EN;
  const { isFeatureEnabled, loading: flagsLoading } = useAiFeatureFlags();
  const isEnabled = isFeatureEnabled('aiConciergeRag');

  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [anonymousId] = useState(() => {
    let aid = localStorage.getItem('domexit_anon_id');
    if (!aid) {
      aid = 'anon_' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem('domexit_anon_id', aid);
    }
    return aid;
  });

  const [savingBuyBox, setSavingBuyBox] = useState(false);
  const [buyBoxSaved, setBuyBoxSaved] = useState(false);
  const [requestingHandoff, setRequestingHandoff] = useState(false);
  const [handoffDone, setHandoffDone] = useState(false);
  const [quotaRemaining, setQuotaRemaining] = useState<number | null>(null);
  const [dailyUsageText, setDailyUsageText] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isHiddenByModal, setIsHiddenByModal] = useState<boolean>(false);

  useEffect(() => {
    const handleModalToggle = (e: any) => {
      setIsHiddenByModal(Boolean(e.detail?.open));
    };
    window.addEventListener('domexit:blocking_modal_toggle', handleModalToggle);
    window.addEventListener('domexit:legal_wall_toggle', handleModalToggle);
    window.addEventListener('domexit:auth_modal_toggle', handleModalToggle);
    window.addEventListener('domexit:admin_drawer_toggle', handleModalToggle);
    return () => {
      window.removeEventListener('domexit:blocking_modal_toggle', handleModalToggle);
      window.removeEventListener('domexit:legal_wall_toggle', handleModalToggle);
      window.removeEventListener('domexit:auth_modal_toggle', handleModalToggle);
      window.removeEventListener('domexit:admin_drawer_toggle', handleModalToggle);
    };
  }, []);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chatDialogRef = useRef<HTMLDivElement>(null);

  useModalHistory({
    isOpen,
    onClose: () => setIsOpen(false),
    modalKey: 'concierge',
  });
  useFocusTrap({
    isOpen,
    containerRef: chatDialogRef,
    onClose: () => setIsOpen(false),
  });

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
      inputRef.current?.focus();
    }
  }, [isOpen, messages]);

  // Initial welcome message
  useEffect(() => {
    const welcomeText = isRu
      ? 'Здравствуйте! Я официальный AI-Консьерж DomExit. Отвечу на любые вопросы о безопасной покупке и продаже переуступок по 214-ФЗ, расчетах через эскроу/СБР и помогу сформировать ваш Buy-Box.'
      : 'Hello! I am the official DomExit AI Concierge. I can answer questions about safe buying and selling of 214-FZ DDU assignments, escrow/SBR settlements, and help build your Buy-Box.';
    if (messages.length === 0) {
      setMessages([
        {
          id: 'welcome',
          role: 'assistant',
          text: welcomeText,
          createdAt: new Date().toISOString(),
        },
      ]);
    } else if (messages.length === 1 && messages[0].id === 'welcome' && messages[0].text !== welcomeText) {
      setMessages([{ ...messages[0], text: welcomeText }]);
    }
  }, [messages.length, isRu]);

  const handleSendMessage = useCallback(
    async (textToSend?: string) => {
      const text = (textToSend || inputText).trim();
      if (!text || sending) return;

      setErrorMessage(null);
      setInputText('');
      setSending(true);

      const userMsgId = 'msg_' + Date.now();
      const userMsg: MessageItem = {
        id: userMsgId,
        role: 'user',
        text,
        createdAt: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, userMsg]);

      try {
        const res = await apiClient.aiLab.sendConciergeMessage({
          messageText: text,
          sessionId: sessionId || undefined,
          anonymousId,
        });

        if (res.ok) {
          if (!sessionId && res.sessionId) {
            setSessionId(res.sessionId);
          }
          if (res.remainingDailyQuota !== undefined) {
            setQuotaRemaining(res.remainingDailyQuota);
          }
          if ((res as any).dailyMessagesUsed !== undefined && (res as any).dailyMessagesCap !== undefined) {
            setDailyUsageText(`${(res as any).dailyMessagesUsed} / ${(res as any).dailyMessagesCap}`);
          }

          const assistantMsg: MessageItem = {
            id: 'asst_' + Date.now(),
            role: 'assistant',
            text: res.replyRu,
            citations: res.citations,
            matchedLots: res.matchedLots,
            suggestedBuyBox: res.suggestedBuyBox,
            createdAt: new Date().toISOString(),
          };

          setMessages((prev) => [...prev, assistantMsg]);
        }
      } catch (err: any) {
        setErrorMessage(
          err.message || (isRu ? 'Не удалось получить ответ. Попробуйте еще раз.' : 'Failed to get a response. Please try again.')
        );
      } finally {
        setSending(false);
      }
    },
    [inputText, sending, sessionId, anonymousId, isRu]
  );

  const handleApplyBuyBox = async () => {
    if (!sessionId || savingBuyBox) return;
    setErrorMessage(null);
    try {
      setSavingBuyBox(true);
      const res = await apiClient.aiLab.applyConciergeBuyBox(sessionId);
      if (res?.ok && res?.buyBox) {
        setBuyBoxSaved(true);
        try {
          window.dispatchEvent(new CustomEvent('domexit:buybox_updated', { detail: res.buyBox }));
        } catch {
          // non-browser safe
        }
      } else {
        setErrorMessage(
          isRu
            ? 'Не удалось подтвердить сохранение Buy-Box. Попробуйте ещё раз.'
            : 'Failed to confirm Buy-Box save. Please try again.'
        );
      }
    } catch (err: any) {
      if (err.status === 401 || err.message?.includes('AUTH_REQUIRED')) {
        setErrorMessage(
          isRu
            ? 'Для сохранения критериев Buy-Box войдите в личный кабинет на сайте.'
            : 'Please sign in to your account to save Buy-Box criteria.'
        );
      } else {
        setErrorMessage(err.message || (isRu ? 'Ошибка сохранения Buy-Box' : 'Failed to save Buy-Box'));
      }
    } finally {
      setSavingBuyBox(false);
    }
  };

  const handleRequestHandoff = async () => {
    if (!sessionId || requestingHandoff) return;
    try {
      setRequestingHandoff(true);
      const res = await apiClient.aiLab.requestConciergeHandoff(sessionId, {
        contactNote: isRu ? 'Вызов из веб-виджета AI-Консьержа' : 'Requested from AI Concierge web widget',
      });
      if (res.ok) {
        setHandoffDone(true);
      }
    } catch (err: any) {
      setErrorMessage(err.message || (isRu ? 'Ошибка вызова куратора' : 'Failed to request curator'));
    } finally {
      setRequestingHandoff(false);
    }
  };

  if (location.pathname.startsWith('/admin') || flagsLoading || !isEnabled || (isHiddenByModal && !isOpen)) {
    return null;
  }

  return (
    <div className={isOpen ? 'fixed inset-0 sm:inset-auto sm:bottom-5 sm:right-5 z-[90] font-sans' : 'fixed bottom-4 right-4 sm:bottom-5 sm:right-5 z-30 font-sans'}>
      {/* Floating Trigger Button: compact 48x48 circle on <sm, pill on >=sm */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="group relative w-12 h-12 sm:w-auto sm:h-auto flex items-center justify-center sm:space-x-2.5 bg-gradient-to-r from-indigo-600 via-indigo-700 to-slate-900 text-white sm:px-4 sm:py-3 rounded-full shadow-xl hover:shadow-2xl hover:scale-105 transition-all duration-200 cursor-pointer border border-indigo-400/30"
          aria-label={isRu ? 'Открыть AI-Консьерж DomExit' : 'Open DomExit AI Concierge'}
        >
          <div className="relative flex items-center justify-center">
            <Bot className="w-5 h-5 text-indigo-200 group-hover:rotate-12 transition-transform" />
            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-emerald-400 rounded-full animate-pulse border-2 border-slate-900" />
          </div>
          <span className="hidden sm:inline text-xs font-bold tracking-wide">
            {isRu ? 'AI-Консьерж' : 'AI Concierge'}
          </span>
        </button>
      )}

      {/* Full-screen mobile sheet (<sm) / floating panel (>=sm) */}
      {isOpen && (
        <div
          ref={chatDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="concierge-dialog-title"
          className="fixed inset-0 w-full h-[100dvh] rounded-none z-[90] sm:static sm:w-[420px] sm:h-[580px] sm:max-h-[82vh] sm:rounded-3xl bg-white shadow-2xl border border-slate-200 flex flex-col overflow-hidden animate-in fade-in slide-in-from-bottom-5 duration-200"
        >
          {/* Header */}
          <div className="px-4 sm:px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0">
            <div className="flex items-center space-x-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
                <Bot className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center space-x-1.5">
                  <h4 id="concierge-dialog-title" className="text-xs font-bold text-white">
                    {isRu ? 'AI-Консьерж DomExit' : 'DomExit AI Concierge'}
                  </h4>
                  <span className="px-1.5 py-0.2 bg-emerald-500/20 text-emerald-300 rounded text-xs font-bold border border-emerald-500/30">
                    {isRu ? '152-ФЗ' : '152-FZ'}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  {isRu ? 'RAG • YandexGPT • Суверенная база' : 'RAG • YandexGPT • Sovereign Base'}
                </p>
              </div>
            </div>

            <div className="flex items-center space-x-1">
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="w-7 h-7 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                title={isRu ? 'Свернуть' : 'Minimize'}
              >
                <ChevronDown className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="w-7 h-7 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                title={isRu ? 'Закрыть' : 'Close'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Messages Area */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs bg-slate-50/60">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 shadow-2xs leading-relaxed whitespace-pre-wrap ${
                    msg.role === 'user'
                      ? 'bg-indigo-600 text-white rounded-tr-xs'
                      : 'bg-white text-slate-800 border border-slate-200/80 rounded-tl-xs'
                  }`}
                >
                  {msg.text}
                </div>

                {/* Citations Pill List */}
                {msg.citations && msg.citations.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1 max-w-[88%]">
                    {msg.citations.map((c, i) => (
                      <a
                        key={i}
                        href={c.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center space-x-1 px-2 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200/80 rounded-md text-xs font-medium transition-colors"
                      >
                        <ExternalLink className="w-2.5 h-2.5" />
                        <span className="truncate max-w-[140px]">{c.title}</span>
                      </a>
                    ))}
                  </div>
                )}

                {/* Matched Lots Cards */}
                {msg.matchedLots && msg.matchedLots.length > 0 && (
                  <div className="mt-2 space-y-1.5 w-full max-w-[88%]">
                    {msg.matchedLots.map((lot, idx) => (
                      <a
                        key={idx}
                        href={`/opportunities/${lot.lotCode}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-2 bg-white rounded-xl border border-slate-200/80 hover:border-indigo-300 shadow-2xs flex items-center justify-between text-xs transition-all group"
                      >
                        <div className="flex items-center space-x-2">
                          <Building className="w-3.5 h-3.5 text-indigo-500" />
                          <div>
                            <span className="font-bold text-slate-800">{isRu ? `Лот #${lot.lotCode}` : `Lot #${lot.lotCode}`}</span>
                            <span className="text-slate-400 ml-1.5 text-xs">{lot.district}</span>
                          </div>
                        </div>
                        <ArrowRight className="w-3 h-3 text-slate-400 group-hover:text-indigo-600 transition-transform group-hover:translate-x-0.5" />
                      </a>
                    ))}
                  </div>
                )}

                {/* Suggested Buy-Box Card */}
                {msg.suggestedBuyBox && (
                  <div className="mt-2.5 p-3 bg-gradient-to-br from-emerald-50 via-white to-emerald-50/50 rounded-2xl border border-emerald-200 text-xs text-slate-800 shadow-xs max-w-[92%] space-y-2">
                    <div className="flex items-center space-x-1.5 text-emerald-800 font-bold text-xs">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{isRu ? 'Параметры для вашего Buy-Box:' : 'Parameters for your Buy-Box:'}</span>
                    </div>

                    <div className="text-xs text-slate-600 space-y-0.5">
                      {msg.suggestedBuyBox.targetCity && (
                        <p>📍 {isRu ? 'Город:' : 'City:'} <span className="font-semibold text-slate-800">{msg.suggestedBuyBox.targetCity}</span></p>
                      )}
                      {msg.suggestedBuyBox.districts && msg.suggestedBuyBox.districts.length > 0 && (
                        <p>🏙️ {isRu ? 'Районы:' : 'Districts:'} <span className="font-semibold text-slate-800">{msg.suggestedBuyBox.districts.join(', ')}</span></p>
                      )}
                      {msg.suggestedBuyBox.maxBudgetRub && (
                        <p>
                          💰 {isRu ? 'Бюджет:' : 'Budget:'}{' '}
                          <span className="font-semibold text-slate-800">
                            {isRu
                              ? `до ${(msg.suggestedBuyBox.maxBudgetRub / 1000000).toFixed(1)} млн ₽`
                              : `up to ${(msg.suggestedBuyBox.maxBudgetRub / 1000000).toFixed(1)}M ₽`}
                          </span>
                        </p>
                      )}
                    </div>

                    {!buyBoxSaved ? (
                      <button
                        type="button"
                        onClick={handleApplyBuyBox}
                        disabled={savingBuyBox}
                        className="w-full mt-1.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs flex items-center justify-center space-x-1.5 transition-colors cursor-pointer shadow-2xs"
                      >
                        {savingBuyBox ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                        <span>{isRu ? '✓ Сохранить параметры в мой Buy-Box' : '✓ Save parameters to my Buy-Box'}</span>
                      </button>
                    ) : (
                      <div className="p-1.5 bg-emerald-100/60 rounded-xl text-center text-emerald-800 font-bold text-xs">
                        {isRu ? '✓ Критерии успешно сохранены в ваш профиль!' : '✓ Criteria saved to your profile!'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}

            {/* Loading Indicator */}
            {sending && (
              <div className="flex items-center space-x-2 text-slate-400 text-xs py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                <span>{isRu ? 'AI-Консьерж формирует ответ из базы...' : 'AI Concierge is generating an answer...'}</span>
              </div>
            )}

            {/* Error Banner */}
            {errorMessage && (
              <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-start space-x-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-rose-500 flex-shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Handoff Confirmation */}
            {handoffDone && (
              <div className="p-2.5 bg-sky-50 border border-sky-200 text-sky-800 rounded-xl text-xs text-center font-bold">
                {isRu
                  ? '✓ Куратор уведомлен о вашем диалоге и свяжется с вами в течение 10 минут!'
                  : '✓ A curator has been notified and will contact you within 10 minutes!'}
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Quick Starter Prompts */}
          {messages.length <= 2 && (
            <div className="px-4 py-2.5 bg-white border-t border-slate-100 flex flex-wrap gap-2 shrink-0">
              {starterPrompts.map((prompt, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleSendMessage(prompt)}
                  className="min-h-[44px] px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-medium transition-colors cursor-pointer text-left"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}

          {/* Bottom Bar: Human Handoff button & Message Input */}
          <div className="p-3 bg-white border-t border-slate-200/80 space-y-2">
            {!handoffDone && (
              <button
                type="button"
                onClick={handleRequestHandoff}
                disabled={requestingHandoff}
                className="w-full py-1 text-slate-500 hover:text-slate-800 text-xs font-bold flex items-center justify-center space-x-1 cursor-pointer transition-colors"
              >
                <UserCheck className="w-3 h-3 text-slate-400" />
                <span>{isRu ? 'Позвать живого куратора платформы' : 'Call a live platform curator'}</span>
              </button>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
              className="flex items-center space-x-2"
            >
              <input
                ref={inputRef}
                type="text"
                maxLength={600}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={isRu ? 'Задайте вопрос о переуступке ДДУ...' : 'Ask a question about DDU assignment...'}
                className="flex-1 min-h-[44px] bg-slate-100 border border-slate-200 rounded-xl px-3.5 py-2 text-base md:text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
              <button
                type="submit"
                disabled={!inputText.trim() || sending}
                aria-label={isRu ? 'Отправить сообщение' : 'Send message'}
                className="min-w-[44px] min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 shrink-0"
              >
                {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </form>

            {(quotaRemaining !== null || dailyUsageText) && (
              <p className="text-xs text-center text-slate-400">
                {quotaRemaining !== null
                  ? isRu
                    ? `Осталось запросов на сегодня: ${quotaRemaining}`
                    : `Requests left today: ${quotaRemaining}`
                  : ''}
                {quotaRemaining !== null && dailyUsageText ? ' • ' : ''}
                {dailyUsageText ? (isRu ? `Всего сегодня: ${dailyUsageText}` : `Total today: ${dailyUsageText}`) : ''}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
