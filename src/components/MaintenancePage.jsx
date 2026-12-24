import { useState } from 'react';
import { Wrench, Clock, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';
import { pickMaintenanceMessage } from '@/lib/maintenanceService';

const formatReturn = (iso, language) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'es-ES', { dateStyle: 'long', timeStyle: 'short' }).format(date);
};

/**
 * Full-page notice shown to visitors while the site is in maintenance. Colors come from the theme tokens only, so it
 * follows the active look. `onRetry` re-reads the state and resolves to it; `onStaffSignIn` opens the login page so a
 * super admin can get in and switch maintenance off.
 */
const MaintenancePage = ({ state, onRetry, onStaffSignIn }) => {
  const { t, language } = useLanguage();
  const [checking, setChecking] = useState(false);
  const [stillClosed, setStillClosed] = useState(false);

  const message = pickMaintenanceMessage(state, language) || t('maintenance.page.defaultMessage');
  const returnAt = state?.expectedEndAt ? formatReturn(state.expectedEndAt, language) : null;

  const handleRetry = async () => {
    setChecking(true);
    setStillClosed(false);
    try {
      const next = await onRetry();
      setStillClosed(Boolean(next?.active));
    } finally {
      setChecking(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="glass-effect max-w-lg w-full rounded-2xl p-8 sm:p-10 text-center space-y-6">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-theme-accent-soft text-theme-link-strong" aria-hidden="true">
          <Wrench className="h-8 w-8" />
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">{t('maintenance.page.title')}</h1>
        <p className="text-base text-gray-700 whitespace-pre-line">{message}</p>

        {returnAt && (
          <p className="inline-flex items-center gap-2 rounded-full border border-theme-accent-line bg-theme-accent-soft px-4 py-2 text-sm text-gray-900">
            <Clock className="h-4 w-4" aria-hidden="true" />
            <span>
              {t('maintenance.page.expectedReturn')} <strong>{returnAt}</strong>
            </span>
          </p>
        )}

        <div className="space-y-3">
          <Button onClick={handleRetry} disabled={checking}>
            <RefreshCw className={`h-4 w-4 mr-2 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
            {checking ? t('maintenance.page.checking') : t('maintenance.page.checkAgain')}
          </Button>
          <p role="status" className="min-h-[1.25rem] text-sm text-gray-600">
            {stillClosed ? t('maintenance.page.stillClosed') : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={onStaffSignIn}
          className="text-xs text-theme-link underline underline-offset-2 hover:text-theme-link-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-theme-focus rounded"
        >
          {t('maintenance.page.staffSignIn')}
        </button>
      </div>
    </main>
  );
};

export default MaintenancePage;
