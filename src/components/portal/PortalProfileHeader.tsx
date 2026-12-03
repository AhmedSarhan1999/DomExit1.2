import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  User,
  LogOut,
  Check,
  Copy,
  Heart,
  Users,
  ArrowRight,
  MailCheck,
} from 'lucide-react';
import { UserProfile } from '../../types';
import { useLanguage } from '../../i18n/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { UserAvatar } from '../shared/UserAvatar';
import { apiClient } from '../../services/apiClient';
import { showDownloadToast } from '../../utils/downloadManager';
import { showErrorToast } from '../../utils/globalToast';

export type PortalTab = 'buyer' | 'seller' | 'favorites' | 'partner' | 'consents' | 'buybox';

export interface PortalProfileHeaderProps {
  user: UserProfile | null;
  displayName: string;
  displayClientCode: string;
  displayInitial: string;
  activeTab: PortalTab;
  onSelectTab: (tab: PortalTab) => void;
  buyerBidsCount: number;
  sellerLotsCount: number;
  favoritesCount: number;
  isPartnerApproved: boolean;
  onOpenProfileModal: () => void;
  onLogout: () => void;
}

export const PortalProfileHeader: React.FC<PortalProfileHeaderProps> = ({
  user,
  displayName,
  displayClientCode,
  displayInitial,
  activeTab,
  onSelectTab,
  buyerBidsCount,
  sellerLotsCount,
  favoritesCount,
  isPartnerApproved,
  onOpenProfileModal,
  onLogout,
}) => {
  const { language } = useLanguage();
  const { switchRole } = useAuth();
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [resendingEmail, setResendingEmail] = useState<boolean>(false);
  const [switchingRole, setSwitchingRole] = useState<boolean>(false);

  const userRoles = Array.isArray(user?.roles) && user.roles.length > 0 ? user.roles : [];
  const activeRole = user?.activeRole || user?.role || 'buyer';
  const roleLabelMap: Record<string, { ru: string; en: string }> = {
    buyer: { ru: 'Покупатель', en: 'Buyer' },
    seller: { ru: 'Продавец', en: 'Seller' },
    partner: { ru: 'Партнёр', en: 'Partner' },
    employee: { ru: 'Сотрудник', en: 'Staff' },
    curator: { ru: 'Куратор', en: 'Curator' },
    owner: { ru: 'Владелец', en: 'Owner' },
  };

  const handleRoleSwitch = async (targetRole: string) => {
    if (!switchRole || switchingRole || targetRole === activeRole) return;
    setSwitchingRole(true);
    try {
      await switchRole(targetRole as any);
      const label = roleLabelMap[targetRole]?.[language] || targetRole;
      showDownloadToast(
        language === 'ru' ? `Роль переключена: ${label}` : `Switched role: ${label}`,
        'success'
      );
    } catch (err: any) {
      showErrorToast(err, language === 'ru' ? 'Не удалось переключить роль' : 'Failed to switch role');
    } finally {
      setSwitchingRole(false);
    }
  };

  const handleResendVerification = async () => {
    if (resendingEmail) return;
    setResendingEmail(true);
    try {
      const res = await apiClient.auth.resendVerification();
      if (res?.alreadyVerified) {
        showDownloadToast(
          language === 'ru' ? 'Ваш email уже подтверждён.' : 'Your email is already verified.',
          'success'
        );
      } else if (res?.emailSent) {
        showDownloadToast(
          language === 'ru'
            ? 'Письмо с подтверждением отправлено на ваш email.'
            : 'Verification email sent to your inbox.',
          'success'
        );
      } else {
        showDownloadToast(
          language === 'ru'
            ? 'Запрос принят. Проверьте почту или повторите через 60 секунд.'
            : 'Request received. Check your inbox or retry in 60 seconds.',
          'info'
        );
      }
    } catch (err: any) {
      showErrorToast(err, language === 'ru' ? 'Не удалось отправить письмо' : 'Failed to send verification email');
    } finally {
      setResendingEmail(false);
    }
  };

  const handleCopyClientCode = () => {
    navigator.clipboard?.writeText(displayClientCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2500);
  };

  return (
    <>
    <section className="bg-white text-slate-900 pt-8 pb-6">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center space-x-4">
            <div
              onClick={onOpenProfileModal}
              className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-emerald-500 to-indigo-600 p-0.5 shadow-md cursor-pointer hover:opacity-90 transition-opacity"
              title="Редактировать профиль и аватар"
            >
              <UserAvatar
                src={user?.photoURL}
                name={displayName}
                className="w-full h-full object-cover rounded-[14px]"
                initialsClassName="w-full h-full bg-emerald-600 rounded-[14px] flex items-center justify-center font-bold text-white text-xl"
              />
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-black text-slate-950">
                  {displayName}
                </h1>
                {Boolean(
                  (user as any)?.emailVerified === true ||
                    (user as any)?.buyerTier === 'gold' ||
                    (user as any)?.tier === 'gold'
                ) ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold uppercase tracking-wider">
                    {language === 'ru' ? 'Верифицированный профиль' : 'Verified Profile'}
                  </span>
                ) : (
                  <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 text-xs font-bold uppercase tracking-wider">
                    {language === 'ru' ? 'Базовый профиль' : 'Standard Profile'}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-1.5">
                <span className="text-xs text-slate-500">
                  {user?.email || user?.phone || '+7 (911) 234-56-78'}
                </span>
                <span className="text-slate-300">•</span>
                <div className="inline-flex items-center space-x-1.5 bg-slate-100 hover:bg-slate-200/90 text-slate-900 border border-slate-300 px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all shadow-xs max-w-full">
                  <span className="text-slate-500 font-sans font-medium text-xs whitespace-nowrap">
                    {language === 'ru' ? 'ID клиента:' : 'Client ID:'}
                  </span>
                  <span className="text-indigo-700 tracking-wide font-black whitespace-nowrap">
                    {displayClientCode}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyClientCode}
                    aria-label={language === 'ru' ? 'Скопировать ID клиента' : 'Copy Client ID'}
                    className="min-w-[44px] min-h-[44px] -my-2 -mr-1.5 flex items-center justify-center hover:bg-white rounded-lg transition-colors cursor-pointer text-slate-600 hover:text-indigo-600 shrink-0"
                    title={language === 'ru' ? 'Скопировать ID клиента' : 'Copy Client ID'}
                  >
                    {copiedCode ? (
                      <span className="text-emerald-600 text-xs font-sans flex items-center space-x-0.5">
                        <Check className="w-3.5 h-3.5" />
                        <span>OK</span>
                      </span>
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {userRoles.length > 1 && (
              <div
                className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200"
                role="group"
                aria-label={language === 'ru' ? 'Переключение роли' : 'Role switcher'}
              >
                {userRoles.map((r) => {
                  const isActive = r === activeRole;
                  const label = roleLabelMap[r]?.[language] || r;
                  return (
                    <button
                      key={r}
                      type="button"
                      disabled={switchingRole}
                      onClick={() => handleRoleSwitch(r)}
                      className={`min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                        isActive
                          ? 'bg-emerald-600 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
            {user?.email && !Boolean((user as any)?.emailVerified) && (
              <button
                type="button"
                onClick={handleResendVerification}
                disabled={resendingEmail}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold transition-colors flex items-center space-x-1.5 cursor-pointer shadow-xs disabled:opacity-60"
              >
                <MailCheck className="w-3.5 h-3.5 text-amber-700" />
                <span>
                  {resendingEmail
                    ? language === 'ru'
                      ? 'Отправка...'
                      : 'Sending...'
                    : language === 'ru'
                    ? 'Подтвердить email'
                    : 'Verify Email'}
                </span>
              </button>
            )}
            <div className="hidden sm:flex items-center space-x-2 px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span>{language === 'ru' ? 'Безопасный контур' : 'Secure Perimeter'}</span>
            </div>

            <button
              type="button"
              onClick={onOpenProfileModal}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold transition-colors flex items-center space-x-1.5 cursor-pointer shadow-xs"
            >
              <User className="w-3.5 h-3.5 text-emerald-600" />
              <span>{language === 'ru' ? 'Мой профиль и безопасность' : 'Profile & Security'}</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900 border border-slate-200 text-xs font-semibold transition-colors flex items-center space-x-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{language === 'ru' ? 'Выйти' : 'Sign Out'}</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    {/* Dynamic Portal Tabs (Sticky below navbar on mobile <md) */}
    <div className="domexit-portal-tabs sticky top-[56px] md:static z-20 bg-white border-b border-slate-200 shadow-2xs md:shadow-none">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center gap-1 overflow-x-auto flex-nowrap md:flex-wrap">
          <button
            type="button"
            onClick={() => onSelectTab('buybox')}
            className={`min-h-[44px] pb-3 pt-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center space-x-2 cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'buybox'
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            <span>{language === 'ru' ? 'Buy-Box & Очередь' : 'Buy-Box & Queue'}</span>
            <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-xs font-black uppercase">
              SMART
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('buyer')}
            className={`min-h-[44px] pb-3 pt-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center space-x-2 cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'buyer'
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            <span>{language === 'ru' ? 'Мои заявки на покупку' : 'My Purchase Offers'}</span>
            <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 text-xs">
              {buyerBidsCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('seller')}
            className={`min-h-[44px] pb-3 pt-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center space-x-2 cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'seller'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            <span>{language === 'ru' ? 'Мои объекты на выход (0%)' : 'My Seller Exits'}</span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs">
              {sellerLotsCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab('favorites')}
            className={`min-h-[44px] pb-3 pt-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center space-x-2 cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'favorites'
                ? 'border-rose-600 text-rose-700'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            <Heart className="w-3.5 h-3.5" />
            <span>{language === 'ru' ? 'Избранное' : 'Favorites'}</span>
            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-xs">
              {favoritesCount}
            </span>
          </button>

          {/* Partner Tab strictly conditionally rendered */}
          {isPartnerApproved && (
            <button
              type="button"
              onClick={() => onSelectTab('partner')}
              className={`min-h-[44px] pb-3 pt-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 transition-all flex items-center space-x-2 cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'partner'
                  ? 'border-emerald-600 text-emerald-700'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              <Users className="w-3.5 h-3.5 text-emerald-600" />
              <span>{language === 'ru' ? 'Кабинет Партнера' : 'Partner Portal'}</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                PRO
              </span>
            </button>
          )}

          {activeTab === 'consents' && (
            <button
              type="button"
              onClick={() => onSelectTab('consents')}
              className="min-h-[44px] pb-3 pt-2.5 px-3 sm:px-4 text-xs font-bold border-b-2 border-emerald-600 text-emerald-700 flex items-center space-x-2 cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>{language === 'ru' ? '152-ФЗ Согласия' : '152-FZ Consents'}</span>
            </button>
          )}
      </div>
    </div>
    </>
  );
};
