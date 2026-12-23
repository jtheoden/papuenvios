import React, { useState, useEffect, Suspense } from 'react';
import { Helmet, HelmetProvider } from 'react-helmet-async';
import { motion, AnimatePresence } from 'framer-motion';
import { Toaster } from '@/components/ui/toaster';
import StartupGate from '@/components/StartupGate';
import ErrorBoundary from '@/components/ErrorBoundary';
import { lazyWithRetry } from '@/lib/lazyWithRetry';
import { diagnostics } from '@/lib/diagnostics';
import Header from '@/components/Header';
import HomePage from '@/components/HomePage';
import ProductsPage from '@/components/ProductsPage';
import ProductDetailPage from '@/components/ProductDetailPage';
import RemittancesPage from '@/components/RemittancesPage';
import SendRemittancePage from '@/components/SendRemittancePage';
import MyRemittancesPage from '@/components/MyRemittancesPage';
import MyRecipientsPage from '@/components/MyRecipientsPage';
import CartPage from '@/components/CartPage';
import LoginPage from '@/components/LoginPage';
import UserPanel from '@/components/UserPanel';
import AuthCallback from '@/components/AuthCallback';
import BlogPage from '@/components/BlogPage';
import PrivacyPage from '@/components/PrivacyPage';
import TermsPage from '@/components/TermsPage';
import Footer from '@/components/Footer';
import BusinessClosedBanner from '@/components/BusinessClosedBanner';
import MaintenancePage from '@/components/MaintenancePage';
import { withProtectedRoute } from '@/components/withProtectedRoute';
import { getMaintenanceMode, subscribeToMaintenanceMode } from '@/lib/businessStatusService';
import { LanguageProvider } from '@/contexts/LanguageContext';
import { BusinessProvider, useBusiness } from '@/contexts/BusinessContext';
import { AuthProvider } from '@/contexts/AuthContext';
import { ModalProvider } from '@/contexts/ModalContext';
import { ConfirmProvider } from '@/components/ui/ConfirmDialog';
import { LegalAcceptanceProvider } from '@/contexts/LegalAcceptanceContext';
import { CurrencyProvider } from '@/contexts/CurrencyContext';
import { useAuth } from '@/contexts/AuthContext';
import { trackPageVisit } from '@/lib/analyticsService';
import { normalizePath, resolvePageFromPathname, pageToPath, shouldShowFooterNotice } from '@/lib/routes';

// Lightweight fallback for lazy-loaded routes (admin area) — a full LoadingScreen
// splash on every navigation between admin tabs would be a heavier UX than the
// chunk fetch it's covering for.
const RouteLoadingFallback = () => (
  <div className="flex items-center justify-center min-h-[50vh]">
    <div className="h-8 w-8 rounded-full border-2 border-gray-300 border-t-blue-600 animate-spin" />
  </div>
);

// Component to dynamically update page title and apply visual settings
function DynamicVisualSettings() {
  const { visualSettings } = useBusiness();

  useEffect(() => {
    // Update document title
    document.title = visualSettings.siteTitle || visualSettings.companyName || 'PapuEnvíos';

    // The body background is NOT set here: applyVisualSettingsToDOM does it (with its fallback) once the settings
    // load. Doing it from the default state painted #f9fafb over the brand ivory before they arrived.

    // Apply favicon
    if (visualSettings.favicon) {
      const link = document.querySelector("link[rel='icon']") || document.createElement('link');
      link.rel = 'icon';
      link.href = visualSettings.favicon;
      if (!document.querySelector("link[rel='icon']")) {
        document.head.appendChild(link);
      }
    }

    // Set CSS custom properties for global access
    const root = document.documentElement;
    if (visualSettings.primaryColor) {
      root.style.setProperty('--color-primary', visualSettings.primaryColor);
    }
    if (visualSettings.secondaryColor) {
      root.style.setProperty('--color-secondary', visualSettings.secondaryColor);
    }
    if (visualSettings.accentColor) {
      root.style.setProperty('--color-accent', visualSettings.accentColor);
    }
    if (visualSettings.pageBgColor) {
      root.style.setProperty('--color-page-bg', visualSettings.pageBgColor);
    }
  }, [visualSettings]);

  return (
    <Helmet>
      <title>{visualSettings.siteTitle || visualSettings.companyName || 'PapuEnvíos'}</title>
      <meta name="description" content="Plataforma completa de comercio digital con vendedores independientes, remesas y gestión de ganancias" />
    </Helmet>
  );
}

const PageAnalyticsTracker = ({ currentPage }) => {
  const { user } = useAuth();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    trackPageVisit({ pageUrl: window.location.pathname, userId: user?.id });
  }, [currentPage, user?.id]);

  return null;
};

const MaintenanceGate = ({ maintenanceMode, maintenanceLoading, children }) => {
  const { isSuperAdmin, loading: authLoading } = useAuth();

  if (maintenanceLoading || authLoading) {
    return children;
  }

  if (maintenanceMode?.is_enabled && !isSuperAdmin) {
    return <MaintenancePage />;
  }

  return children;
};

function App() {
  const [currentPage, setCurrentPage] = useState('home');
  const [detailParams, setDetailParams] = useState({ itemId: null, itemType: null });
  const [maintenanceMode, setMaintenanceMode] = useState(null);
  const [maintenanceLoading, setMaintenanceLoading] = useState(true);

  // Create protected routes inside App to ensure they have access to context providers
  // This prevents HMR issues where context might not be available
  const ProtectedUserManagement = React.useMemo(() => withProtectedRoute(UserManagement, 'admin'), []);
  const ProtectedDashboard = React.useMemo(() => withProtectedRoute(DashboardPage, 'admin'), []);
  const ProtectedAdmin = React.useMemo(() => withProtectedRoute(AdminPage, 'admin'), []);
  const ProtectedSettings = React.useMemo(() => withProtectedRoute(SettingsPage, 'admin'), []);
  const ProtectedUserPanel = React.useMemo(() => withProtectedRoute(UserPanel, 'user'), []);
  // SendRemittancePage no longer protected - guests can see Step 1, auth required at Step 2
  const ProtectedMyRemittances = React.useMemo(() => withProtectedRoute(MyRemittancesPage, 'user'), []);
  const ProtectedMyRecipients = React.useMemo(() => withProtectedRoute(MyRecipientsPage, 'user'), []);

  const resolvePageFromPath = (path) => {
    const normalizedPath = normalizePath(path);
    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.substring(1));

    if (
      normalizedPath === '/auth/callback' ||
      searchParams.has('access_token') ||
      hashParams.has('access_token') ||
      searchParams.has('code')
    ) {
      return { page: 'auth/callback' };
    }

    return resolvePageFromPathname(normalizedPath);
  };

  // Handle URL-based routing for OAuth callback
  useEffect(() => {
    const { page, params } = resolvePageFromPath(window.location.pathname);

    setCurrentPage(page);
    if (page === 'product-detail' && params) {
      setDetailParams(params);
    }

    const handlePopState = (event) => {
      const newPath = event?.state?.path || window.location.pathname;
      const { page, params } = resolvePageFromPath(newPath);

      setCurrentPage(page);
      if (page === 'product-detail' && params) {
        setDetailParams(params);
      }
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  // TODO: Run diagnostics on app startup (remove in production)
  useEffect(() => {
    if (import.meta.env.DEV) {
      diagnostics.runAll().then(report => {
        // Store report for debugging
        window.__papuDiagnosticsReport = report;
      });
    }
  }, []);

  // Check and subscribe to maintenance mode
  useEffect(() => {
    const checkMaintenance = async () => {
      try {
        const status = await getMaintenanceMode();
        setMaintenanceMode(status);
      } catch (error) {
        console.error('Failed to check maintenance mode:', error);
      } finally {
        setMaintenanceLoading(false);
      }
    };

    checkMaintenance();

    const unsubscribe = subscribeToMaintenanceMode((newStatus) => {
      setMaintenanceMode(newStatus);
    });

    return () => unsubscribe();
  }, []);

  const handleNavigate = (page, params = {}) => {
    setCurrentPage(page);

    // Handle detail page navigation
    if (page === 'product-detail' && params.itemId && params.itemType) {
      setDetailParams({ itemId: params.itemId, itemType: params.itemType });
      const url = `/${params.itemType}/${params.itemId}`;
      window.history.pushState({ path: url }, '', url);
      return;
    }

    const newPath = pageToPath(page);

    if (newPath !== window.location.pathname) {
      window.history.pushState({ path: newPath }, '', newPath);
    }
  };

  const renderPage = () => {
    switch (currentPage) {
      case 'home':
        return <HomePage onNavigate={handleNavigate} />;
      case 'products':
        return <ProductsPage onNavigate={handleNavigate} />;
      case 'product-detail':
        return <ProductDetailPage onNavigate={handleNavigate} itemId={detailParams.itemId} itemType={detailParams.itemType} />;
      case 'remittances':
        return <RemittancesPage onNavigate={handleNavigate} />;
      case 'send-remittance':
        return <SendRemittancePage onNavigate={handleNavigate} />;
      case 'my-remittances':
        return <ProtectedMyRemittances onNavigate={handleNavigate} />;
      case 'recipients':
        return <ProtectedMyRecipients onNavigate={handleNavigate} />;
      case 'dashboard':
        return <ProtectedDashboard onNavigate={handleNavigate} />;
      case 'admin':
        return <ProtectedAdmin onNavigate={handleNavigate} />;
      case 'settings':
        return <ProtectedSettings onNavigate={handleNavigate} />;
      case 'cart':
        return <CartPage onNavigate={handleNavigate} />;
      case 'login':
        return <LoginPage onNavigate={handleNavigate} />;
      case 'user-panel':
        return <ProtectedUserPanel onNavigate={handleNavigate} />;
      case 'blog':
        return <BlogPage onNavigate={handleNavigate} />;
      case 'privacy':
        return <PrivacyPage onNavigate={handleNavigate} />;
      case 'terms':
        return <TermsPage onNavigate={handleNavigate} />;
      case 'user-management':
        return <ProtectedUserManagement onNavigate={handleNavigate} />;
      case 'auth/callback':
        return <AuthCallback onNavigate={handleNavigate} />; // Pasar la prop aquí
      default:
        return <HomePage onNavigate={handleNavigate} />;
    }
  };

  return (
    <ErrorBoundary>
      <HelmetProvider>
        <LanguageProvider>
          <AuthProvider>
            <BusinessProvider>
              <CurrencyProvider>
                <ModalProvider>
                <ConfirmProvider>
                <LegalAcceptanceProvider>
                <div className="min-h-screen">
                  <DynamicVisualSettings />
                  <PageAnalyticsTracker currentPage={currentPage} />

                <StartupGate>
                  <MaintenanceGate maintenanceMode={maintenanceMode} maintenanceLoading={maintenanceLoading}>
                    <motion.div
                      key="main"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.5 }}
                      className="min-h-screen"
                    >
                      {currentPage !== 'auth/callback' && (
                        <Header currentPage={currentPage} onNavigate={handleNavigate} />
                      )}
                      {currentPage !== 'auth/callback' && (
                        <BusinessClosedBanner variant="banner" />
                      )}
                      <main className={currentPage !== 'auth/callback' ? 'pt-20' : ''}>
                        <AnimatePresence mode="wait">
                          <motion.div
                            key={currentPage}
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -20 }}
                            transition={{ duration: 0.3 }}
                          >
                            <Suspense fallback={<RouteLoadingFallback />}>
                              {renderPage()}
                            </Suspense>
                          </motion.div>
                        </AnimatePresence>
                      </main>
                      {currentPage !== 'auth/callback' && <Footer onNavigate={handleNavigate} showNotice={shouldShowFooterNotice(currentPage)} />}
                    </motion.div>
                  </MaintenanceGate>
                </StartupGate>

                <ConsentBanner suppressed={!shouldShowFooterNotice(currentPage)} onNavigate={handleNavigate} />
                <Toaster />
              </div>
                </LegalAcceptanceProvider>
                </ConfirmProvider>
              </ModalProvider>
              </CurrencyProvider>
            </BusinessProvider>
          </AuthProvider>
        </LanguageProvider>
      </HelmetProvider>
    </ErrorBoundary>
  );
}

export default App;
