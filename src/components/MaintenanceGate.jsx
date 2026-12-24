import { useMaintenanceMode } from '@/hooks/useMaintenanceMode';
import { useAuth } from '@/contexts/AuthContext';
import MaintenancePage from '@/components/MaintenancePage';

// Pages that stay reachable during maintenance: a super admin must be able to sign in to switch it off.
const ALWAYS_OPEN_PAGES = ['login', 'auth/callback'];

/**
 * Renders the site, or the maintenance notice when maintenance is active and the visitor is not a super admin.
 * Sits inside AuthProvider, which only mounts its children once the session is resolved, so isSuperAdmin is final here.
 */
const MaintenanceGate = ({ currentPage, onNavigate, children }) => {
  const maintenance = useMaintenanceMode();
  const { isSuperAdmin } = useAuth();

  const blocked = maintenance.active && !isSuperAdmin && !ALWAYS_OPEN_PAGES.includes(currentPage);
  if (!blocked) return children;

  return (
    <MaintenancePage
      state={maintenance}
      onRetry={maintenance.refresh}
      onStaffSignIn={() => onNavigate('login')}
    />
  );
};

export default MaintenanceGate;
