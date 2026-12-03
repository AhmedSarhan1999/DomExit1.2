import React, { useState, useEffect } from 'react';
import {
  X,
  User,
  ShieldCheck,
  Lock,
  Phone,
  Mail,
  Send,
  Upload,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  Camera,
  Trash2,
  KeyRound,
  FileCheck,
  LogOut,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../i18n/LanguageContext';
import { apiClient } from '../../services/apiClient';
import { TelegramConnectCard } from '../telegram/TelegramConnectCard';
import { StorageService } from '../../dal/StorageService';
import { optimizeAvatarToWebP } from '../../utils/imageOptimizer';
import { UserAvatar } from '../shared/UserAvatar';
import { formatRussianPhoneInput, isValidRussianPhone, validateIndividualInn, sanitizeDigitsOnly } from '../../utils/validators';
import { UserProfile, Employee } from '../../types';
import { EmployeesRepository } from '../../dal/repositories/EmployeesRepository';
import { LotsRepository } from '../../dal/repositories/LotsRepository';
import { useModalHistory } from '../../hooks/useModalHistory';
import { useFocusTrap } from '../../hooks/useFocusTrap';

interface UserProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ProfileModalTab = 'general' | 'avatar' | 'security' | 'roles';

export const UserProfileModal: React.FC<UserProfileModalProps> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const { user, updateUserProfile, updateUserPassword, setPassword, switchRole, logout } = useAuth();
  const { language } = useLanguage();
  const isRu = language === 'ru';

  const handleLogout = async () => {
    onClose();
    try {
      if (logout) {
        await logout();
      }
    } finally {
      navigate('/');
    }
  };

  const [activeTab, setActiveTab] = useState<ProfileModalTab>('general');

  // Fallback profile only when unauthenticated
  const currentUser: UserProfile = user || {
    id: 'usr-guest',
    clientCode: 'DEX-GUEST',
    name: 'Гость',
    email: '',
    phone: '',
    telegram: '',
    role: 'buyer',
    roles: ['buyer'],
    activeRole: 'buyer',
    isPartnerApproved: false,
    isInvestorApproved: false,
    favorites: [],
    registeredAt: '',
  };

  // Form states
  const [name, setName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [telegram, setTelegram] = useState<string>('');
  const [inn, setInn] = useState<string>('');
  const [photoURL, setPhotoURL] = useState<string>('');
  const [customPhotoInput, setCustomPhotoInput] = useState<string>('');

  // Password states
  const [currentPassword, setCurrentPassword] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showCurrentPass, setShowCurrentPass] = useState<boolean>(false);
  const [showNewPass, setShowNewPass] = useState<boolean>(false);
  const [showConfirmPass, setShowConfirmPass] = useState<boolean>(false);

  // Status & Feedback states
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState<boolean>(false);
  const [isChangingPass, setIsChangingPass] = useState<boolean>(false);
  const [switchingRole, setSwitchingRole] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const profileDialogRef = React.useRef<HTMLDivElement>(null);

  useModalHistory({
    isOpen,
    onClose,
    modalKey: 'user-profile',
  });
  useFocusTrap({
    isOpen,
    containerRef: profileDialogRef,
    onClose,
  });

  // Initialize data on modal open
  useEffect(() => {
    if (isOpen) {
      setName(String(currentUser.name || ''));
      setPhone(currentUser.phone ? formatRussianPhoneInput(String(currentUser.phone)) : '+7 ');
      const tgUser = String(currentUser.telegramUsername || '').replace(/^@+/, '');
      const rawTg = String(currentUser.telegram || (tgUser ? `@${tgUser}` : ''));
      setTelegram(rawTg);
      setInn(String(currentUser.inn || ''));
      setPhotoURL(String(currentUser.photoURL || ''));
      setCustomPhotoInput(String(currentUser.photoURL || ''));
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMessage(null);
      setErrorMessage(null);

      // Auto-populate Telegram handle from live bot status if missing
      apiClient.telegram.getStatus().then((st) => {
        if (st?.telegramUsername) {
          setTelegram((prev) => prev || `@${String(st.telegramUsername).replace(/^@+/, '')}`);
        }
      }).catch(() => {});
    }
  }, [currentUser.name, currentUser.phone, currentUser.photoURL, currentUser.telegram, currentUser.telegramUsername, currentUser.inn, isOpen]);

  if (!isOpen) return null;

  const roleLabelsRu: Record<string, string> = {
    owner: 'Владелец платформы (CEO)',
    employee: 'Куратор сделок (DomExit)',
    buyer: 'Покупатель / Дольщик',
    seller: 'Продавец ДДУ',
    investor: 'Инвестор (Персональный подбор)',
    partner: 'Аккредитованный партнер',
    admin: 'Системный администратор',
  };
  const roleLabelsEn: Record<string, string> = {
    owner: 'Platform Owner (CEO)',
    employee: 'Deal Curator (DomExit)',
    buyer: 'Buyer',
    seller: 'DDU Seller',
    investor: 'Investor',
    partner: 'Accredited Partner',
    admin: 'Administrator',
  };

  const isVerifiedProfile = Boolean(
    (currentUser as any).emailVerified === true ||
      (currentUser as any).buyerTier === 'gold' ||
      (currentUser as any).tier === 'gold'
  );

  const handleSwitchRole = async (targetRole: string) => {
    if (!switchRole || switchingRole || targetRole === activeRoleName) return;
    setSwitchingRole(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await switchRole(targetRole as any);
      const label = (isRu ? roleLabelsRu : roleLabelsEn)[targetRole] || targetRole;
      setSuccessMessage(isRu ? `Активная роль переключена: ${label}` : `Active role switched to: ${label}`);
    } catch (err: any) {
      setErrorMessage(err?.message || (isRu ? 'Не удалось переключить роль' : 'Failed to switch role'));
    } finally {
      setSwitchingRole(false);
    }
  };

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const formatted = formatRussianPhoneInput(e.target.value);
    setPhone(formatted);
  };

  const handleAvatarFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setErrorMessage('Пожалуйста, выберите файл изображения (PNG, JPG, WebP)');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setErrorMessage('Размер файла аватара не должен превышать 15 МБ');
      return;
    }

    setIsUploadingAvatar(true);
    setErrorMessage(null);
    try {
      const optimized = await optimizeAvatarToWebP(file, 400, 0.85);
      const { publicUrl } = await StorageService.uploadPhoto({
        file: optimized,
        fileName: optimized.name,
        lotCode: currentUser.id || 'avatar',
        contentType: optimized.type || 'image/webp',
        purpose: 'avatar',
      });
      setPhotoURL(publicUrl);
      setCustomPhotoInput(publicUrl);
      if (updateUserProfile) {
        await updateUserProfile({ photoURL: publicUrl } as any);
      }
      setSuccessMessage('Аватар загружен в облако S3 и сохранён!');
      setTimeout(() => setSuccessMessage(null), 4000);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Ошибка загрузки аватара в облако S3');
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setPhotoURL('');
    setCustomPhotoInput('');
    if (updateUserProfile) {
      try {
        await updateUserProfile({ photoURL: '' } as any);
        setSuccessMessage('Аватар удалён из профиля.');
        setTimeout(() => setSuccessMessage(null), 3000);
      } catch (err: any) {
        setErrorMessage(err?.message || 'Не удалось удалить аватар');
      }
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const cleanName = name.trim();
    if (!cleanName || cleanName.length < 2) {
      setErrorMessage('Введите корректное имя или ФИО (не менее 2 символов)');
      return;
    }

    const cleanPhone = phone.trim();
    if (cleanPhone && cleanPhone !== '+7 ' && !isValidRussianPhone(cleanPhone)) {
      setErrorMessage('Номер телефона должен соответствовать стандарту РФ: +7 (XXX) XXX-XX-XX');
      return;
    }

    const cleanInn = inn.trim();
    if (cleanInn) {
      const innCheck = validateIndividualInn(cleanInn, true);
      if (!innCheck.valid) {
        setErrorMessage(innCheck.messageRu || 'ИНН физического лица должен содержать ровно 12 цифр');
        return;
      }
    }

    setIsSaving(true);
    try {
      const cleanTg = telegram
        .replace(/^https?:\/\/t\.me\//i, '')
        .replace(/^t\.me\//i, '')
        .replace(/^@+/, '')
        .trim();
      const formattedTg = cleanTg ? `@${cleanTg}` : '';

      if (updateUserProfile) {
        await updateUserProfile({
          name: cleanName,
          phone: cleanPhone,
          telegram: formattedTg,
          telegramUsername: cleanTg || undefined,
          inn: cleanInn || undefined,
          photoURL: photoURL.trim(),
        } as any);
      }

      // Synchronize with EmployeesRepository and assigned lots if employee
      if (
        currentUser.role === 'employee' ||
        currentUser.activeRole === 'employee' ||
        currentUser.assignedEmployeeId
      ) {
        const empId = currentUser.assignedEmployeeId || currentUser.id;
        const existingEmp = await EmployeesRepository.getById(empId);
        const updatedEmp: Employee = {
          id: empId,
          name: cleanName,
          email: currentUser.email || existingEmp?.email || 'curator@domexit.ru',
          role: existingEmp?.role || 'Ведущий куратор отдела выходов',
          phone: cleanPhone,
          telegram: formattedTg,
          whatsapp: existingEmp?.whatsapp || cleanPhone,
          maxProfile: existingEmp?.maxProfile || cleanPhone,
          photoUrl: photoURL.trim() || existingEmp?.photoUrl || '',
          bio:
            existingEmp?.bio ||
            'Специалист по сделкам с уступкой прав и аккредитивным расчетам.',
          activeLotsCount: existingEmp?.activeLotsCount || 0,
          closedDealsCount: existingEmp?.closedDealsCount || 0,
          avgSpeedDays: existingEmp?.avgSpeedDays || 8.0,
          status: existingEmp?.status || 'active',
          permissions: existingEmp?.permissions || ['legal_audit', 'packaging', 'matchmaker', 'closing'],
        };
        await EmployeesRepository.update(updatedEmp);
        await LotsRepository.updateCuratorProfileForAssignedLots(updatedEmp);
      }

      setSuccessMessage('Профиль успешно обновлен и синхронизирован!');
      setTimeout(() => {
        setSuccessMessage(null);
      }, 3500);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Не удалось сохранить профиль');
    } finally {
      setIsSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (newPassword.length < 8) {
      setErrorMessage('Новый пароль должен содержать минимум 8 символов');
      return;
    }

    if (!/[A-Za-zА-Яа-я]/.test(newPassword) || !/\d/.test(newPassword)) {
      setErrorMessage('Новый пароль должен содержать как буквы, так и цифры');
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage('Новый пароль и подтверждение пароля не совпадают');
      return;
    }

    setIsChangingPass(true);
    try {
      if (currentUser.hasPassword === false) {
        if (setPassword) {
          await setPassword(newPassword);
        } else if (updateUserPassword) {
          await updateUserPassword('', newPassword);
        }
        setSuccessMessage('Пароль успешно создан! Теперь доступен вход по Email.');
      } else {
        if (updateUserPassword) {
          await updateUserPassword(currentPassword, newPassword);
        }
        setSuccessMessage('Пароль учетной записи успешно изменен!');
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => {
        setSuccessMessage(null);
      }, 4000);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Ошибка обновления пароля');
    } finally {
      setIsChangingPass(false);
    }
  };

  const activeRoleName = currentUser.activeRole || currentUser.role || 'buyer';
  const roleDisplay = (isRu ? roleLabelsRu : roleLabelsEn)[activeRoleName] || activeRoleName;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-profile-modal-title"
    >
      <div
        ref={profileDialogRef}
        className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]"
      >
        
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 sm:py-5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center font-bold shadow-md shadow-emerald-600/20 shrink-0">
              <User className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h2 id="user-profile-modal-title" className="text-sm sm:text-base font-black text-slate-900">
                  {language === 'ru' ? 'Профиль и безопасность' : 'Profile & Security'}
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 font-mono whitespace-nowrap shrink-0">
                  {currentUser.clientCode || '—'}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                {roleDisplay} •{' '}
                {isVerifiedProfile
                  ? isRu
                    ? 'Верифицирован'
                    : 'Verified'
                  : isRu
                  ? 'Базовый профиль'
                  : 'Standard Profile'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isRu ? 'Закрыть профиль' : 'Close profile'}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-500 hover:text-slate-700 hover:bg-slate-200/60 rounded-xl transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs inside Modal */}
        <div className="flex flex-wrap sm:flex-nowrap border-b border-slate-200 px-3 sm:px-6 bg-white sm:overflow-x-auto gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('general')}
            className={`min-h-[44px] py-2.5 px-3 text-xs font-bold border-b-2 transition-colors shrink-0 flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'general'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <User className="w-3.5 h-3.5" />
            <span>{isRu ? 'Личные данные' : 'Personal Info'}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('avatar')}
            className={`min-h-[44px] py-2.5 px-3 text-xs font-bold border-b-2 transition-colors shrink-0 flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'avatar'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>{isRu ? 'Аватар' : 'Avatar'}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('security')}
            className={`min-h-[44px] py-2.5 px-3 text-xs font-bold border-b-2 transition-colors shrink-0 flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'security'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{isRu ? 'Смена пароля' : 'Password'}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('roles')}
            className={`min-h-[44px] py-2.5 px-3 text-xs font-bold border-b-2 transition-colors shrink-0 flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'roles'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{isRu ? 'Роли и доступы' : 'Roles & Access'}</span>
          </button>
        </div>

        {/* Notifications */}
        {successMessage && (
          <div className="mx-6 mt-4 p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="mx-6 mt-4 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {/* TAB 1: General Info */}
          {activeTab === 'general' && (
            <form id="profile-form" onSubmit={handleSaveProfile} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  ФИО пользователя / Полное наименование <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    placeholder="Иванов Иван Иванович"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Телефон (стандарт РФ +7)
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    autoComplete="tel"
                    value={phone}
                    onChange={handlePhoneChange}
                    placeholder="+7 (999) 000-00-00"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-mono focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Используется для двухфакторных SMS-кодов и согласования договоров уступки прав.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  ИНН физического лица (12 цифр)
                </label>
                <div className="relative">
                  <FileCheck className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="numeric"
                    value={inn}
                    onChange={(e) => setInn(sanitizeDigitsOnly(e.target.value, 12))}
                    placeholder="Например: 781432994102"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-mono focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Используется для автоматической сверки по базам ФССП/ЕФРСБ и автозаполнения в договорах цессии.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Telegram аккаунт
                </label>
                <div className="relative">
                  <Send className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={telegram}
                    onChange={(e) => setTelegram(e.target.value)}
                    placeholder="@username"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600 font-medium"
                  />
                </div>
                {/* Live Telegram Bot Connection Status Card */}
                <div className="mt-2.5">
                  <TelegramConnectCard
                    compact={true}
                    onLinkComplete={() => {
                      apiClient.telegram.getStatus().then((st) => {
                        if (st?.telegramUsername) {
                          setTelegram(`@${st.telegramUsername.replace(/^@+/, '')}`);
                        }
                      }).catch(() => {});
                    }}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Электронная почта (Логин)
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    autoComplete="email"
                    value={currentUser.email || 'Не указана'}
                    disabled
                    className="w-full pl-10 pr-10 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-xs text-slate-600 cursor-not-allowed select-none"
                  />
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Для смены адреса электронной почты обратитесь в службу поддержки.
                </p>
              </div>
            </form>
          )}

          {/* TAB 2: Avatar */}
          {activeTab === 'avatar' && (
            <div className="space-y-6">
              <div className="flex items-center space-x-5">
                <div className="relative w-24 h-24 rounded-3xl bg-slate-100 border-2 border-emerald-500/40 overflow-hidden shadow-inner flex items-center justify-center shrink-0">
                  <UserAvatar
                    src={photoURL}
                    name={name}
                    className="w-full h-full object-cover"
                    initialsClassName="text-3xl font-black text-emerald-700"
                  />
                </div>

                <div className="space-y-2">
                  <h4 className="text-sm font-bold text-slate-900">Аватар профиля</h4>
                  <p className="text-xs text-slate-500">
                    Отображается в личных кабинетах, чате сделки и реестре участников.
                  </p>
                  {photoURL && (
                    <button
                      type="button"
                      onClick={handleRemoveAvatar}
                      className="inline-flex items-center space-x-1.5 text-xs text-rose-600 hover:text-rose-700 font-bold cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Удалить аватар</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Upload Drop Area */}
              <label className="border-2 border-dashed border-slate-300 hover:border-emerald-500 rounded-2xl p-6 flex flex-col items-center justify-center space-y-2 bg-slate-50 hover:bg-slate-50/50 cursor-pointer transition-colors block text-center">
                <Upload className="w-8 h-8 text-emerald-600" />
                <span className="text-xs font-bold text-slate-800">
                  {isUploadingAvatar ? 'Сжатие WebP и загрузка в S3...' : 'Нажмите для выбора файла с устройства'}
                </span>
                <span className="text-xs text-slate-400">
                  Поддерживаются PNG, JPG, WebP до 15 МБ (автоконвертация в WebP)
                </span>
                <input
                  type="file"
                  accept="image/png, image/jpeg, image/webp"
                  onChange={handleAvatarFileUpload}
                  className="hidden"
                />
              </label>

              {/* Direct URL Alternative */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Либо укажите прямую ссылку на фото:
                </label>
                <div className="flex space-x-2">
                  <input
                    type="url"
                    value={customPhotoInput}
                    onChange={(e) => setCustomPhotoInput(e.target.value)}
                    placeholder="https://example.com/avatar.jpg"
                    className="flex-1 px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (customPhotoInput.trim()) {
                        setPhotoURL(customPhotoInput.trim());
                        setSuccessMessage('Ссылка на аватар применена!');
                        setTimeout(() => setSuccessMessage(null), 3000);
                      }
                    }}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold rounded-xl cursor-pointer"
                  >
                    Применить
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: Security & Password */}
          {activeTab === 'security' && (
            <form onSubmit={handleChangePassword} className="space-y-4">
              {/* Connected Auth Providers Badges */}
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
                <span className="text-xs font-black uppercase tracking-wider text-slate-400 block">
                  Подключенные способы входа
                </span>
                <div className="flex flex-wrap gap-2 text-xs">
                  {currentUser.authProviders?.includes('yandex') || currentUser.yandexId ? (
                    <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-red-50 text-red-700 border border-red-200 font-bold">
                      <CheckCircle2 className="w-3.5 h-3.5 text-red-600" />
                      <span>Яндекс ID</span>
                    </span>
                  ) : null}
                  {currentUser.hasPassword !== false ? (
                    <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Email + пароль</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-slate-200/70 text-slate-600 border border-slate-300 font-medium text-xs">
                      <span>Email + пароль (не задан)</span>
                    </span>
                  )}
                  <span className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-slate-100 text-slate-400 border border-slate-200 text-xs">
                    <span>Телефон (скоро)</span>
                  </span>
                </div>
              </div>

              {currentUser.hasPassword === false && (Boolean(currentUser.yandexId) || Boolean(currentUser.authProviders?.includes('yandex'))) ? (
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 space-y-1">
                  <span className="font-bold flex items-center space-x-1.5 text-emerald-800">
                    <KeyRound className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Создание пароля для входа по Email</span>
                  </span>
                  <p className="text-xs text-emerald-700 leading-relaxed">
                    Вы вошли через Яндекс ID. Задайте постоянный пароль, чтобы иметь возможность входить также по электронной почте.
                  </p>
                </div>
              ) : (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                  <span className="font-bold flex items-center space-x-1.5">
                    <Lock className="w-3.5 h-3.5 text-amber-700" />
                    <span>Требования к безопасности пароля</span>
                  </span>
                  <p className="text-xs text-slate-600">
                    Минимум 8 символов, обязательное сочетание букв латиницы или кириллицы и арабских цифр.
                  </p>
                </div>
              )}

              {currentUser.hasPassword !== false && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Текущий пароль
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={showCurrentPass ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Введите текущий пароль"
                      className="w-full pl-10 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCurrentPass(!showCurrentPass)}
                      aria-label={isRu ? 'Показать или скрыть текущий пароль' : 'Toggle current password visibility'}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {showCurrentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {isRu ? 'Новый пароль' : 'New Password'}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showNewPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={isRu ? 'Не менее 8 символов' : 'At least 8 characters'}
                    className="w-full pl-10 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPass(!showNewPass)}
                    aria-label={isRu ? 'Показать или скрыть новый пароль' : 'Toggle new password visibility'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {isRu ? 'Повторите новый пароль' : 'Confirm New Password'}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showConfirmPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={isRu ? 'Повторите новый пароль' : 'Repeat new password'}
                    className="w-full pl-10 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPass(!showConfirmPass)}
                    aria-label={isRu ? 'Показать или скрыть подтверждение пароля' : 'Toggle confirm password visibility'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showConfirmPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={isChangingPass || !newPassword}
                  className={`w-full py-3 rounded-xl ${
                    currentUser.hasPassword === false
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-slate-900 hover:bg-slate-800'
                  } disabled:opacity-50 text-white font-bold text-xs transition-colors flex items-center justify-center space-x-2 cursor-pointer shadow-md`}
                >
                  <KeyRound className="w-4 h-4" />
                  <span>
                    {isChangingPass
                      ? isRu
                        ? 'Сохранение...'
                        : 'Saving...'
                      : currentUser.hasPassword === false
                      ? isRu
                        ? 'Задать пароль для входа по Email'
                        : 'Set Email Login Password'
                      : isRu
                      ? 'Обновить пароль учетной записи'
                      : 'Update Account Password'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 4: Roles & Compliance */}
          {activeTab === 'roles' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600">
                    {isRu ? 'Текущая активная роль:' : 'Current Active Role:'}
                  </span>
                  <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                    {roleDisplay}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600">
                    {isRu ? 'ID клиента (Client Code):' : 'Client ID:'}
                  </span>
                  <span className="font-mono font-bold text-xs text-slate-900">
                    {currentUser.clientCode || '—'}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600">
                    {isRu ? 'Дата регистрации:' : 'Registered:'}
                  </span>
                  <span className="text-xs text-slate-700">
                    {currentUser.registeredAt
                      ? new Date(currentUser.registeredAt).toLocaleDateString(isRu ? 'ru-RU' : 'en-US')
                      : '—'}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600">
                    {isRu ? 'Статус профиля:' : 'Verification Status:'}
                  </span>
                  <span className="text-xs text-emerald-700 font-bold flex items-center space-x-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {isVerifiedProfile
                        ? isRu
                          ? 'Верифицирован'
                          : 'Verified'
                        : isRu
                        ? 'Базовый профиль'
                        : 'Standard Profile'}
                    </span>
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  {isRu ? 'Доступные роли в системе (нажмите для переключения)' : 'Available Roles (Click to Switch)'}
                </h4>
                <div className="grid grid-cols-2 gap-2">
                  {(Array.isArray(currentUser.roles) && currentUser.roles.length > 0 ? currentUser.roles : [activeRoleName]).map((r) => {
                    const isCurrent = r === activeRoleName;
                    return (
                      <button
                        key={r}
                        type="button"
                        disabled={switchingRole || isCurrent}
                        onClick={() => handleSwitchRole(r)}
                        className={`min-h-[44px] p-3 rounded-xl border text-xs flex items-center space-x-2 text-left transition-colors ${
                          isCurrent
                            ? 'bg-emerald-50 border-emerald-500 text-emerald-900 cursor-default'
                            : 'bg-white border-slate-200 hover:border-emerald-400 hover:bg-slate-50 text-slate-800 cursor-pointer'
                        }`}
                      >
                        <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span className="font-bold truncate">
                          {(isRu ? roleLabelsRu : roleLabelsEn)[r] || r}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center justify-between sm:justify-start gap-3">
            <button
              type="button"
              onClick={handleLogout}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-white hover:bg-rose-50 border border-rose-200 text-rose-700 font-semibold text-xs transition-colors flex items-center space-x-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 text-rose-600" />
              <span>{isRu ? 'Выйти из аккаунта' : 'Sign Out'}</span>
            </button>
            <span className="hidden lg:inline text-xs text-slate-400">
              TLS 1.3 • DomExit ID
            </span>
          </div>

          <div className="flex items-center justify-end gap-2.5 w-full sm:w-auto">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 font-bold text-xs transition-colors cursor-pointer"
            >
              {isRu ? 'Закрыть' : 'Close'}
            </button>

            {(activeTab === 'general' || activeTab === 'avatar') && (
              <button
                type={activeTab === 'general' ? 'submit' : 'button'}
                form={activeTab === 'general' ? 'profile-form' : undefined}
                onClick={activeTab === 'general' ? undefined : handleSaveProfile}
                disabled={isSaving}
                className="flex-1 sm:flex-initial min-h-[44px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                {isSaving ? (
                  <span>{isRu ? 'Сохранение...' : 'Saving...'}</span>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isRu ? 'Сохранить профиль' : 'Save Profile'}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
};
