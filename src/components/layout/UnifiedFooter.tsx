import React from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../../i18n/LanguageContext';
import { ShieldCheck, Phone, Mail, MapPin, Send, Building2, MessageCircle, Bot } from 'lucide-react';
import { useCompanyProfileStore } from '../../stores/useCompanyProfileStore';
import { usePublicChannelsStore } from '../../stores/usePublicChannelsStore';
import { useAiFeatureFlags } from '../../hooks/useAiFeatureFlags';
import { COMPANY_PROFILE } from '../../config/companyProfile';

export const UnifiedFooter: React.FC = () => {
  const { language, t } = useLanguage();
  const { profile } = useCompanyProfileStore();
  const { channels } = usePublicChannelsStore();
  const { isFeatureEnabled } = useAiFeatureFlags();
  const isJournalVisible = isFeatureEnabled('publicJournalSeo');

  return (
    <footer className="bg-[#F8FAFC] border-t border-slate-200 text-slate-700 pt-16 pb-12 transition-colors">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* 4 Columns Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-10 mb-12">
          
          {/* Column 1: Brand & Overview */}
          <div className="space-y-4">
            <div className="flex items-center space-x-2">
              <span className="text-2xl font-black text-slate-900 tracking-tight">DomExit</span>
              <span className="bg-emerald-100 text-emerald-800 text-xs font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider border border-emerald-300">
                {t.brandTagline}
              </span>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">
              {t.footer.legalDescription}
            </p>
          </div>

          {/* Column 2: Navigation Links */}
          <div className="space-y-4">
            <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
              {t.footer.navTitle}
            </h4>
            <ul className="space-y-0.5 text-sm">
              <li>
                <Link to="/sellers" className="min-h-[44px] inline-flex items-center text-slate-600 hover:text-emerald-600 transition-colors">
                  {t.footer.urgentBuyout}
                </Link>
              </li>
              <li>
                <Link to="/opportunities" className="min-h-[44px] inline-flex items-center text-slate-600 hover:text-emerald-600 transition-colors">
                  {t.footer.verifiedCatalog}
                </Link>
              </li>
              <li>
                <Link to="/how-it-works" className="min-h-[44px] inline-flex items-center text-slate-600 hover:text-emerald-600 transition-colors">
                  {t.footer.safeDealProtocol}
                </Link>
              </li>
              <li>
                <Link to="/partners" className="min-h-[44px] inline-flex items-center text-slate-600 hover:text-emerald-600 transition-colors">
                  {language === 'ru' ? 'Партнерская сеть (бонус 30 000 ₽)' : 'Partner Network (30,000 ₽ bonus)'}
                </Link>
              </li>
              <li>
                <Link to="/knowledge" className="min-h-[44px] inline-flex items-center text-slate-600 hover:text-emerald-600 transition-colors">
                  {language === 'ru' ? 'База знаний по переуступкам' : 'Knowledge Hub'}
                </Link>
              </li>
              {isJournalVisible && (
                <li>
                  <Link to="/journal" className="min-h-[44px] inline-flex items-center text-indigo-600 hover:text-indigo-800 font-bold transition-colors">
                    {language === 'ru' ? 'DomExit Журнал (Статьи)' : 'DomExit Journal'}
                  </Link>
                </li>
              )}
              <li>
                <Link to="/faq" className="min-h-[44px] inline-flex items-center text-slate-600 hover:text-emerald-600 transition-colors">
                  {language === 'ru' ? 'Частые вопросы (FAQ)' : 'FAQ & Legal Answers'}
                </Link>
              </li>
            </ul>
          </div>

          {/* Column 3: Service Offices */}
          <div className="space-y-4">
            <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
              {t.footer.officesTitle}
            </h4>
            <div className="space-y-3 text-xs text-slate-600 leading-relaxed">
              <div className="flex items-start space-x-2">
                <MapPin className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>{profile.postalAddress || COMPANY_PROFILE.postalAddress}</span>
              </div>
              <div className="flex items-start space-x-2">
                <Building2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  {language === 'ru'
                    ? `Офис урегулирования расчетов: ${COMPANY_PROFILE.moscowOffice}`
                    : `Settlement Office: ${COMPANY_PROFILE.moscowOffice}`}
                </span>
              </div>
            </div>
          </div>

          {/* Column 4: Contact & Support */}
          <div className="space-y-4">
            <h4 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
              {t.footer.supportTitle}
            </h4>
            <div className="space-y-1 text-sm">
              <div className="flex items-center space-x-2 text-slate-900 font-semibold">
                <Phone className="w-4 h-4 text-emerald-600 shrink-0" />
                <a
                  href={`tel:+${(channels.hotlinePhone || profile.officialPhone || COMPANY_PROFILE.supportPhone).replace(/\D/g, '')}`}
                  className="min-h-[44px] inline-flex items-center hover:text-emerald-600 font-mono"
                >
                  {channels.hotlinePhone || profile.officialPhone || COMPANY_PROFILE.supportPhone}
                </a>
              </div>
              <div className="flex items-center space-x-2 text-slate-600">
                <Mail className="w-4 h-4 text-emerald-600 shrink-0" />
                <a
                  href={`mailto:${channels.supportEmail || COMPANY_PROFILE.supportEmail}`}
                  className="min-h-[44px] inline-flex items-center hover:text-emerald-600"
                >
                  {channels.supportEmail || COMPANY_PROFILE.supportEmail}
                </a>
              </div>
            </div>

            {/* Social & Messaging Channels (Institutional Minimalist Style — only render links with valid href) */}
            <div className="grid grid-cols-2 gap-2 mt-3 pt-1">
              {(channels.telegramChannelUrl || COMPANY_PROFILE.telegramChannelUrl) && (
                <a
                  href={channels.telegramChannelUrl || COMPANY_PROFILE.telegramChannelUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[44px] bg-slate-100 hover:bg-slate-200/80 text-slate-700 border border-slate-200/90 rounded-lg px-3 py-2 text-xs font-medium transition-colors flex items-center gap-2"
                >
                  <Send className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span className="truncate">{t.footer.tgChannel}</span>
                </a>
              )}
              {(channels.telegramBotUrl || COMPANY_PROFILE.telegramBotUrl) && (
                <a
                  href={channels.telegramBotUrl || COMPANY_PROFILE.telegramBotUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[44px] bg-slate-100 hover:bg-slate-200/80 text-slate-700 border border-slate-200/90 rounded-lg px-3 py-2 text-xs font-medium transition-colors flex items-center gap-2"
                >
                  <Bot className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span className="truncate">{language === 'ru' ? 'Бот' : 'Bot'}</span>
                </a>
              )}
              {(channels.vkCommunityUrl || COMPANY_PROFILE.vkUrl) && (
                <a
                  href={channels.vkCommunityUrl || COMPANY_PROFILE.vkUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[44px] bg-slate-100 hover:bg-slate-200/80 text-slate-700 border border-slate-200/90 rounded-lg px-3 py-2 text-xs font-medium transition-colors flex items-center gap-2"
                >
                  <span className="font-bold text-xs text-emerald-700 shrink-0">VK</span>
                  <span className="truncate">{language === 'ru' ? 'ВКонтакте' : 'VK'}</span>
                </a>
              )}
              {(channels.maxProfileUrl || COMPANY_PROFILE.maxUrl) && (
                <a
                  href={channels.maxProfileUrl || COMPANY_PROFILE.maxUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[44px] bg-slate-100 hover:bg-slate-200/80 text-slate-700 border border-slate-200/90 rounded-lg px-3 py-2 text-xs font-medium transition-colors flex items-center gap-2"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span className="truncate">MAX</span>
                </a>
              )}
            </div>
          </div>

        </div>

        {/* Legal Disclaimer Divider & Official Entity Card */}
        <div className="pt-8 border-t border-slate-200 space-y-4 text-xs text-slate-500 leading-relaxed">
          <div className="bg-slate-100/70 rounded-2xl p-4 border border-slate-200/80 text-xs text-slate-600 space-y-1">
            <div className="font-bold text-slate-800">
              {profile.fullName || COMPANY_PROFILE.name}
            </div>
            <div>
              {language === 'ru' ? 'ОГРН' : 'OGRN'}: <span className="font-mono">{profile.ogrn || COMPANY_PROFILE.ogrn}</span> •{' '}
              {language === 'ru' ? 'ИНН' : 'INN'}: <span className="font-mono">{profile.inn || COMPANY_PROFILE.inn}</span> •{' '}
              {language === 'ru' ? 'КПП' : 'KPP'}: <span className="font-mono">{profile.kpp || COMPANY_PROFILE.kpp}</span>
            </div>
            <div>
              {language === 'ru' ? 'Юридический адрес:' : 'Legal Address:'} {profile.legalAddress || COMPANY_PROFILE.legalAddress}
            </div>
            <div>
              {language === 'ru' ? 'Расчетный банк:' : 'Settlement Bank:'} {profile.bankName || COMPANY_PROFILE.bankName} (
              {language === 'ru' ? 'БИК' : 'BIK'}: <span className="font-mono">{profile.bik || COMPANY_PROFILE.bik}</span>,{' '}
              {language === 'ru' ? 'р/с' : 'Acc'}: <span className="font-mono">{profile.checkingAccount || COMPANY_PROFILE.checkingAccount}</span>)
            </div>
          </div>

          <div className="flex flex-col lg:flex-row items-center justify-between gap-4 pt-3 pb-14 sm:pb-4 text-xs text-slate-500 border-t border-slate-200/80">
            <div>
              {language === 'ru'
                ? `© 2026 ${COMPANY_PROFILE.shortName}. Все права защищены. Безопасные расчеты через банковский аккредитив.`
                : `© 2026 ${COMPANY_PROFILE.shortNameEn}. All rights reserved. Secure settlements via bank letter of credit.`}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium">
              <Link to="/legal" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline font-semibold text-emerald-900">
                {language === 'ru' ? 'Правовой центр' : 'Legal Center'}
              </Link>
              <Link to="/legal/privacy" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline">
                {language === 'ru' ? 'Политика конфиденциальности' : 'Privacy Policy'}
              </Link>
              <Link to="/legal/terms" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline">
                {language === 'ru' ? 'Пользовательское соглашение' : 'Terms of Service'}
              </Link>
              <Link to="/legal/consent-pd" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline">
                {language === 'ru' ? 'Согласие на обработку ПД' : 'PD Consent'}
              </Link>
              <Link to="/legal/consent-ads" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline">
                {language === 'ru' ? 'Реклама (ФЗ-38)' : 'Ad Consent (38-FZ)'}
              </Link>
              <Link to="/legal/consent-distribution" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline">
                {language === 'ru' ? 'Распространение ПД (ст. 10.1)' : 'Distribution Consent'}
              </Link>
              <Link to="/legal/cookies" className="min-h-[44px] min-w-[44px] px-2 inline-flex items-center justify-center hover:text-emerald-700 underline">
                Cookie
              </Link>
              <Link to="/legal/call-recording" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline">
                {language === 'ru' ? 'Запись звонков' : 'Call Recording'}
              </Link>
              <Link to="/legal/archive" className="min-h-[44px] inline-flex items-center hover:text-emerald-700 underline text-emerald-800 font-bold">
                {language === 'ru' ? 'Архив редакций (SHA-256)' : 'Version Archive (SHA-256)'}
              </Link>
            </div>
          </div>
        </div>

      </div>
    </footer>
  );
};
