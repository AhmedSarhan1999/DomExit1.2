import React, { useEffect, useLayoutEffect, Suspense } from 'react';
import { BrowserRouter, Routes, Route, useLocation, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { LanguageProvider, useLanguage } from './i18n/LanguageContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { PublicLayout } from './components/layout/PublicLayout';
import { PageSkeletonLoader } from './components/common/Skeletons';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { sanitizeReturnUrl } from './utils/securityGuards';
import { useSeoMeta } from './hooks/useSeoMeta';

// Public User-Facing Pages (Lazy Loaded with 1x auto-retry)
const HomePage = lazyWithRetry(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const SellersPage = lazyWithRetry(() => import('./pages/SellersPage').then((m) => ({ default: m.SellersPage })));
const OpportunitiesPage = lazyWithRetry(() => import('./pages/OpportunitiesPage').then((m) => ({ default: m.OpportunitiesPage })));
const LotDetailsPage = lazyWithRetry(() => import('./pages/LotDetailsPage').then((m) => ({ default: m.LotDetailsPage })));
const HowItWorksPage = lazyWithRetry(() => import('./pages/HowItWorksPage').then((m) => ({ default: m.HowItWorksPage })));
const StoryPage = lazyWithRetry(() => import('./pages/StoryPage').then((m) => ({ default: m.StoryPage })));
const PartnersPublicPage = lazyWithRetry(() => import('./pages/PartnersPublicPage').then((m) => ({ default: m.PartnersPublicPage })));
const VerifyCertificatePage = lazyWithRetry(() => import('./pages/VerifyCertificatePage').then((m) => ({ default: m.VerifyCertificatePage })));
const VerifyEmailPage = lazyWithRetry(() => import('./pages/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage })));
const NotFoundPage = lazyWithRetry(() => import('./pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })));

// Unified Client Portal (Interface 11 & User Account)
const ClientPortalPage = lazyWithRetry(() => import('./pages/ClientPortalPage').then((m) => ({ default: m.ClientPortalPage })));
const ClientTrackerPage = lazyWithRetry(() => import('./pages/ClientTrackerPage').then((m) => ({ default: m.ClientTrackerPage })));

// Admin, CRM & Operations Pages (Interfaces 12 to 18)
const AdminDashboardPage = lazyWithRetry(() => import('./pages/AdminDashboardPage').then((m) => ({ default: m.AdminDashboardPage })));
const AdminPipelinePage = lazyWithRetry(() => import('./pages/AdminPipelinePage').then((m) => ({ default: m.AdminPipelinePage })));
const AdminPackagingPage = lazyWithRetry(() => import('./pages/AdminPackagingPage').then((m) => ({ default: m.AdminPackagingPage })));
const AdminLegalAuditPage = lazyWithRetry(() => import('./pages/AdminLegalAuditPage').then((m) => ({ default: m.AdminLegalAuditPage })));
const AdminMatchmakerPage = lazyWithRetry(() => import('./pages/AdminMatchmakerPage').then((m) => ({ default: m.AdminMatchmakerPage })));
const AdminClosingPage = lazyWithRetry(() => import('./pages/AdminClosingPage').then((m) => ({ default: m.AdminClosingPage })));
const AdminBrokersPage = lazyWithRetry(() => import('./pages/AdminBrokersPage').then((m) => ({ default: m.AdminBrokersPage })));
const AdminArchiveLogsPage = lazyWithRetry(() => import('./pages/AdminArchiveLogsPage').then((m) => ({ default: m.AdminArchiveLogsPage })));
const AdminTestDataPage = lazyWithRetry(() => import('./pages/AdminTestDataPage').then((m) => ({ default: m.AdminTestDataPage })));
const AdminCuratorProfilePage = lazyWithRetry(() => import('./pages/AdminCuratorProfilePage').then((m) => ({ default: m.AdminCuratorProfilePage })));
const AdminNotFoundPage = lazyWithRetry(() => import('./pages/AdminNotFoundPage').then((m) => ({ default: m.AdminNotFoundPage })));

// Federal Law 152-FZ & 38-FZ Legal Engine & Unified /legal/* Routes
const LegalIndexPage = lazyWithRetry(() => import('./pages/legal/LegalIndexPage').then((m) => ({ default: m.LegalIndexPage })));
const LegalDocumentReaderPage = lazyWithRetry(() => import('./pages/legal/LegalDocumentReaderPage').then((m) => ({ default: m.LegalDocumentReaderPage })));
const LegalArchivePage = lazyWithRetry(() => import('./pages/legal/LegalArchivePage').then((m) => ({ default: m.LegalArchivePage })));
const LegalArchiveSnapshotPage = lazyWithRetry(() => import('./pages/legal/LegalArchiveSnapshotPage').then((m) => ({ default: m.LegalArchiveSnapshotPage })));

// SEO Legal Knowledge Hub & FAQ
const KnowledgeHubPage = lazyWithRetry(() => import('./pages/knowledge/KnowledgeHubPage').then((m) => ({ default: m.KnowledgeHubPage })));
const ArticleDetailPage = lazyWithRetry(() => import('./pages/knowledge/ArticleDetailPage').then((m) => ({ default: m.ArticleDetailPage })));
const FAQPage = lazyWithRetry(() => import('./pages/knowledge/FAQPage').then((m) => ({ default: m.FAQPage })));

// DomExit Journal & SEO Engine (Phase 5 — Order 08)
const JournalListPage = lazyWithRetry(() => import('./pages/JournalListPage'));
const JournalArticlePage = lazyWithRetry(() => import('./pages/JournalArticlePage'));

// AI Concierge Floating Widget (Phase 5 — Order 09)
const DomExitConciergeWidget = lazyWithRetry(() =>
  import('./components/ai/DomExitConciergeWidget').then((m) => ({ default: m.DomExitConciergeWidget }))
);

import { AdminRouteGuard } from './components/auth/AdminRouteGuard';
import { AuthModal } from './components/auth/AuthModal';
import { CookieConsentBanner } from './components/compliance/CookieConsentBanner';
import { ConsentGateModal } from './components/compliance/ConsentGateModal';
import { AppErrorBoundary } from './components/common/AppErrorBoundary';
import { GlobalToastViewport } from './components/common/GlobalToastViewport';

const OpportunityRedirect: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/opportunities/${id || ''}`} replace />;
};

const AdminOpsAuditRedirect: React.FC = () => {
  const { lotId } = useParams<{ lotId: string }>();
  return <Navigate to={`/admin/legal-audit/${lotId || ''}`} replace />;
};

const AuthDeepLinkPage: React.FC<{ mode: 'signin' | 'register' }> = ({ mode }) => {
  const [searchParams] = useSearchParams();
  const { isAuthenticated, loading, openAuthModal } = useAuth();
  const { language } = useLanguage();
  const redirectTarget = sanitizeReturnUrl(searchParams.get('redirect'), '/portal');

  useSeoMeta({
    title:
      mode === 'register'
        ? language === 'ru'
          ? 'Регистрация аккаунта | DomExit'
          : 'Create Account | DomExit'
        : language === 'ru'
        ? 'Вход в личный кабинет | DomExit'
        : 'Sign In | DomExit',
    description:
      mode === 'register'
        ? language === 'ru'
          ? 'Создайте аккаунт DomExit для доступа к каталогу переуступок ДДУ, заявкам и ПЭП 63-ФЗ.'
          : 'Create a DomExit account to access verified DDU assignments, bids, and 63-FZ e-signatures.'
        : language === 'ru'
        ? 'Войдите в личный кабинет DomExit для управления заявками и сделками цессии ДДУ.'
        : 'Sign in to your DomExit client portal to manage DDU assignment bids and deals.',
    canonicalPath: mode === 'register' ? '/register' : '/login',
    noindex: true,
  });

  useEffect(() => {
    if (loading || isAuthenticated) return;
    openAuthModal(
      mode === 'register'
        ? language === 'ru'
          ? 'Создайте аккаунт DomExit для доступа к каталогу, заявкам и ПЭП 63-ФЗ'
          : 'Create a DomExit account to access catalog, bids, and 63-FZ e-signatures'
        : language === 'ru'
        ? 'Войдите в личный кабинет DomExit'
        : 'Sign in to your DomExit account',
      undefined,
      mode
    );
  }, [loading, isAuthenticated, mode, language]);

  if (!loading && isAuthenticated) {
    return <Navigate to={redirectTarget} replace />;
  }

  return <HomePage skipSeoMeta />;
};

const EnDeepLinkRedirect: React.FC = () => {
  const { setLanguage } = useLanguage();
  const location = useLocation();

  useEffect(() => {
    setLanguage('en');
  }, [setLanguage]);

  const strippedPath = location.pathname.replace(/^\/en(?=\/|$)/, '') || '/';
  const params = new URLSearchParams(location.search);
  params.set('lang', 'en');
  const nextSearch = params.toString();

  return <Navigate to={`${strippedPath}${nextSearch ? `?${nextSearch}` : ''}`} replace />;
};

// Helper component to scroll to top on every route change
const ScrollToTop: React.FC = () => {
  const { pathname } = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return null;
};

const SkipToMainLink: React.FC = () => {
  const { language } = useLanguage();
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[120] focus:bg-white focus:px-4 focus:py-2 focus:rounded focus:shadow-lg focus:text-slate-900"
    >
      {language === 'ru' ? 'Перейти к основному содержимому' : 'Skip to main content'}
    </a>
  );
};

// Per-route document.title synchronization for internal/CRM routes (public pages manage SEO via useSeoMeta)
const RouteTitleSync: React.FC = () => {
  const { pathname } = useLocation();
  const { language } = useLanguage();

  useLayoutEffect(() => {
    const isRu = language === 'ru';
    const exactTitles: Record<string, string> = {
      '/login': isRu ? 'Вход в личный кабинет | DomExit' : 'Sign In | DomExit',
      '/register': isRu ? 'Регистрация аккаунта | DomExit' : 'Create Account | DomExit',
      '/portal': isRu ? 'Личный кабинет | DomExit' : 'Client Portal | DomExit',
      '/legal/archive': isRu ? 'Архив версий правовых документов | DomExit' : 'Legal Document Archive | DomExit',
      '/admin/dashboard': isRu ? 'Дашборд — DomExit CRM' : 'Dashboard — DomExit CRM',
      '/admin/pipeline': isRu ? 'Пайплайн сделок — DomExit CRM' : 'Deal Pipeline — DomExit CRM',
      '/admin/packaging': isRu ? 'Упаковка лотов — DomExit CRM' : 'Lot Packaging — DomExit CRM',
      '/admin/legal-audit': isRu ? 'Юридический аудит — DomExit CRM' : 'Legal Audit — DomExit CRM',
      '/admin/matchmaker': isRu ? 'Матчмейкер и очереди — DomExit CRM' : 'Matchmaker & Queues — DomExit CRM',
      '/admin/closing': isRu ? 'Закрытие сделок — DomExit CRM' : 'Deal Closing — DomExit CRM',
      '/admin/brokers': isRu ? 'Брокеры и партнёры — DomExit CRM' : 'Brokers & Partners — DomExit CRM',
      '/admin/archive-logs': isRu ? 'Архив и журнал решений — DomExit CRM' : 'Archive & Decision Journal — DomExit CRM',
      '/admin/test-data': isRu ? 'Тестовые данные — DomExit CRM' : 'Test Data Cleanup — DomExit CRM',
      '/admin/profile': isRu ? 'Профиль куратора — DomExit CRM' : 'Curator Profile — DomExit CRM',
    };

    if (exactTitles[pathname]) {
      document.title = exactTitles[pathname];
      return;
    }

    if (pathname.startsWith('/admin/packaging/')) {
      document.title = isRu ? 'Упаковка лота — DomExit CRM' : 'Lot Packaging — DomExit CRM';
    } else if (pathname.startsWith('/admin/legal-audit/')) {
      document.title = isRu ? 'Юридический аудит — DomExit CRM' : 'Legal Audit — DomExit CRM';
    } else if (pathname.startsWith('/admin/matchmaker/')) {
      document.title = isRu ? 'Матчмейкер лота — DomExit CRM' : 'Lot Matchmaker — DomExit CRM';
    } else if (pathname.startsWith('/admin/closing/')) {
      document.title = isRu ? 'Закрытие сделки — DomExit CRM' : 'Deal Closing — DomExit CRM';
    } else if (pathname === '/admin' || pathname === '/admin/partners-bot') {
      document.title = isRu ? 'CRM DomExit — Панель управления' : 'DomExit CRM — Control Panel';
    } else if (pathname.startsWith('/admin/')) {
      document.title = isRu ? '404 — Раздел CRM не найден | DomExit CRM' : '404 — CRM Section Not Found | DomExit CRM';
    } else if (pathname.startsWith('/portal/')) {
      document.title = isRu ? 'Личный кабинет | DomExit' : 'Client Portal | DomExit';
    } else if (pathname.startsWith('/track/') || pathname.startsWith('/client/tracker/')) {
      document.title = isRu ? 'Трекер сделки | DomExit' : 'Deal Tracker | DomExit';
    } else if (pathname.startsWith('/verify/')) {
      document.title = isRu ? 'Проверка сертификата ПЭП | DomExit' : 'PEP Certificate Verification | DomExit';
    } else {
      const knownPublicPrefixes = [
        '/',
        '/sellers',
        '/opportunities',
        '/how-it-works',
        '/story',
        '/partners',
        '/verify-email',
        '/knowledge',
        '/faq',
        '/journal',
        '/legal',
        '/legal-archive',
        '/archive',
        '/terms',
        '/privacy',
        '/consent-pd',
        '/cookies',
        '/consent-ads',
        '/consent-distribution',
        '/call-recording',
        '/en',
        '/catalog',
        '/invest',
        '/dossier',
      ];
      const isKnownPublic = knownPublicPrefixes.some((p) =>
        p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`)
      );
      if (!isKnownPublic) {
        document.title = isRu ? '404 — Страница не найдена | DomExit' : '404 — Page Not Found | DomExit';
      }
    }
  }, [pathname, language]);

  return null;
};

const RouteResetBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname, search } = useLocation();
  return <AppErrorBoundary resetKey={`${pathname}${search}`}>{children}</AppErrorBoundary>;
};

export const App: React.FC = () => {
  return (
    <AppErrorBoundary>
      <LanguageProvider>
        <AuthProvider>
        <BrowserRouter>
          <SkipToMainLink />
          <ScrollToTop />
          <RouteTitleSync />
          <CookieConsentBanner />
          <ConsentGateModal />
          <AuthModal />
          <RouteResetBoundary>
          <Suspense fallback={<PageSkeletonLoader />}>
            <Routes>
              {/* Public Layout Wrapping Global Header & Footer */}
              <Route element={<PublicLayout />}>
                <Route path="/" element={<HomePage />} />
                <Route path="/sellers" element={<SellersPage />} />
                <Route path="/opportunities" element={<OpportunitiesPage />} />
                <Route path="/opportunities/:lotCode" element={<LotDetailsPage />} />
                <Route path="/how-it-works" element={<HowItWorksPage />} />
                <Route path="/story" element={<StoryPage />} />
                <Route path="/partners" element={<PartnersPublicPage />} />
                <Route path="/verify/:lotCode" element={<VerifyCertificatePage />} />
                <Route path="/verify-email" element={<VerifyEmailPage />} />

                {/* SEO Knowledge Center & FAQ */}
                <Route path="/knowledge" element={<KnowledgeHubPage />} />
                <Route path="/knowledge/:articleSlug" element={<ArticleDetailPage />} />
                <Route path="/faq" element={<FAQPage />} />

                {/* DomExit Journal & SEO Engine */}
                <Route path="/journal" element={<JournalListPage />} />
                <Route path="/journal/:slug" element={<JournalArticlePage />} />

                {/* Unified Federal Law 152-FZ / 38-FZ Legal Engine */}
                <Route path="/legal" element={<LegalIndexPage />} />
                <Route path="/legal/:slug" element={<LegalDocumentReaderPage />} />
                <Route path="/legal/archive" element={<LegalArchivePage />} />
                <Route path="/legal/archive/:archiveId" element={<LegalArchiveSnapshotPage />} />
                <Route path="/legal-archive" element={<Navigate to="/legal/archive" replace />} />
                <Route path="/legal-archive/:archiveId" element={<LegalArchiveSnapshotPage />} />
                <Route path="/archive" element={<Navigate to="/legal/archive" replace />} />

                {/* Direct Root Legal Shorthands */}
                <Route path="/terms" element={<Navigate to="/legal/terms" replace />} />
                <Route path="/privacy" element={<Navigate to="/legal/privacy" replace />} />
                <Route path="/consent-pd" element={<Navigate to="/legal/consent-pd" replace />} />
                <Route path="/cookies" element={<Navigate to="/legal/cookies" replace />} />
                <Route path="/consent-ads" element={<Navigate to="/legal/consent-ads" replace />} />
                <Route path="/consent-distribution" element={<Navigate to="/legal/consent-distribution" replace />} />
                <Route path="/call-recording" element={<Navigate to="/legal/call-recording" replace />} />

                {/* Client & Buyer Portal */}
                <Route path="/portal" element={<ClientPortalPage />} />
                <Route path="/portal/:tab" element={<ClientPortalPage />} />
                <Route path="/track/:token" element={<ClientTrackerPage />} />
                <Route path="/client/tracker/:dealId" element={<ClientTrackerPage />} />

                {/* Legacy / Direct URL Redirects & Deep Links */}
                <Route path="/login" element={<AuthDeepLinkPage mode="signin" />} />
                <Route path="/register" element={<AuthDeepLinkPage mode="register" />} />
                <Route path="/en" element={<EnDeepLinkRedirect />} />
                <Route path="/en/*" element={<EnDeepLinkRedirect />} />
                <Route path="/catalog" element={<Navigate to="/opportunities" replace />} />
                <Route path="/catalog/:id" element={<OpportunityRedirect />} />
                <Route path="/invest" element={<Navigate to="/opportunities" replace />} />
                <Route path="/dossier/:lotId" element={<AdminOpsAuditRedirect />} />

                {/* Real 404 Page for unknown public routes (no Soft-404 redirect) */}
                <Route path="*" element={<NotFoundPage />} />
              </Route>

              {/* Protected Operations & Admin Desk (Guarded by AdminRouteGuard) */}
              <Route element={<AdminRouteGuard />}>
                <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />
                <Route path="/admin/dashboard" element={<AdminDashboardPage />} />
                
                <Route path="/admin/pipeline" element={<AdminPipelinePage />} />
                
                <Route path="/admin/packaging" element={<AdminPackagingPage />} />
                <Route path="/admin/packaging/:lotId" element={<AdminPackagingPage />} />
                
                <Route path="/admin/legal-audit" element={<AdminLegalAuditPage />} />
                <Route path="/admin/legal-audit/:lotId" element={<AdminLegalAuditPage />} />
                
                <Route path="/admin/matchmaker" element={<AdminMatchmakerPage />} />
                <Route path="/admin/matchmaker/:lotId" element={<AdminMatchmakerPage />} />
                
                <Route path="/admin/closing" element={<AdminClosingPage />} />
                <Route path="/admin/closing/:dealId" element={<AdminClosingPage />} />
                
                <Route path="/admin/brokers" element={<AdminBrokersPage />} />
                <Route path="/admin/partners-bot" element={<Navigate to="/admin/brokers" replace />} />

                {/* Archive Logs & Decision Journal */}
                <Route path="/admin/archive-logs" element={<AdminArchiveLogsPage />} />

                {/* Owner-Only Test Data Cleanup */}
                <Route path="/admin/test-data" element={<AdminTestDataPage />} />

                {/* Curator Professional Profile */}
                <Route path="/admin/profile" element={<AdminCuratorProfilePage />} />

                {/* 404 for unknown /admin/* routes */}
                <Route path="/admin/*" element={<AdminNotFoundPage />} />
              </Route>
            </Routes>

            {/* AI Concierge Floating Widget */}
            <DomExitConciergeWidget />
          </Suspense>
          </RouteResetBoundary>
          <GlobalToastViewport />
        </BrowserRouter>
      </AuthProvider>
      </LanguageProvider>
    </AppErrorBoundary>
  );
};

export default App;
