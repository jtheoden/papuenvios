import { useCallback, useEffect, useRef, useState } from 'react';
import { getMaintenanceMode, MAINTENANCE_OPEN } from '@/lib/maintenanceService';

export const MAINTENANCE_POLL_MS = 60000;

/**
 * Current maintenance state. Polls while the tab is visible and re-checks when it becomes visible again, so a
 * visitor sees the notice (or the reopened site) within a minute without a reload. A failed read keeps the last known
 * state, or "open" on first load: the store must never be locked by a network error.
 */
export const useMaintenanceMode = (intervalMs = MAINTENANCE_POLL_MS) => {
  const [state, setState] = useState({ ...MAINTENANCE_OPEN });
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const next = await getMaintenanceMode();
    if (!mounted.current) return next;
    if (next.failed) return next; // keep what we already know
    setState(next);
    return next;
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') refresh();
    }, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh, intervalMs]);

  return { ...state, refresh };
};
