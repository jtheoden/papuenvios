import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from '@/components/ui/use-toast';
import { listComboReactivationCandidates, reactivateCombos } from '@/lib/comboService';

/**
 * Admin-only panel at the top of the combos list: the combos the system switched off whose components are ALL
 * available again, each with a one-click "Activate" and an "Activate all". Unlike the dialog it stays visible while
 * there is something ready. The server revalidates availability on activation, so a stale row is refused, not wrongly
 * activated. Re-checks when `refreshKey` (combos) or `productsKey` (products) change: activating a product changes only the latter, and
 * that is exactly what makes combos ready; a failed check just hides the panel.
 */
const CombosReadyPanel = ({ refreshKey, productsKey, onReactivated }) => {
  const { t, language } = useLanguage();
  const { isAdmin } = useAuth();
  const [candidates, setCandidates] = useState([]);
  const [busyIds, setBusyIds] = useState(new Set());
  const headingRef = useRef(null);

  const load = useCallback(async () => {
    try {
      return await listComboReactivationCandidates();
    } catch {
      return []; // Informational: the service already logged it.
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    load().then((rows) => { if (!cancelled) setCandidates(rows); });
    return () => { cancelled = true; };
  }, [isAdmin, refreshKey, productsKey, load]);

  const name = (row, field) => (language === 'en' ? row[`${field}_en`] || row[`${field}_es`] : row[`${field}_es`]);

  const activate = async (ids) => {
    setBusyIds((current) => new Set([...current, ...ids]));
    try {
      const results = await reactivateCombos(ids);
      const done = results.filter((r) => r.reactivated).length;
      if (done > 0) toast({ title: t('vendor.comboReactivation.done'), description: `${done}` });
      if (results.length - done > 0) {
        toast({ variant: 'destructive', title: t('vendor.comboReactivation.notActivated'), description: t('vendor.comboReactivation.notActivatedHint') });
      }
      const remaining = await load();
      setCandidates(remaining);
      // The activated row disappears: keep keyboard/screen-reader focus inside the panel while it still exists.
      if (remaining.length > 0) requestAnimationFrame(() => headingRef.current?.focus());
      onReactivated?.();
    } catch {
      toast({ variant: 'destructive', title: t('vendor.comboReactivation.error') });
    } finally {
      setBusyIds((current) => new Set([...current].filter((id) => !ids.includes(id))));
    }
  };

  if (!isAdmin || candidates.length === 0) return null;

  return (
    <section aria-labelledby="combos-ready-title" className="rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-emerald-950">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 id="combos-ready-title" ref={headingRef} tabIndex={-1} className="text-base font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700">
            {t('vendor.comboReady.title')} ({candidates.length})
          </h3>
          <p className="mt-1 text-sm">{t('vendor.comboReady.description')}</p>
        </div>
        {candidates.length > 1 && (
          <Button
            className="min-h-[44px] w-full sm:w-auto disabled:opacity-60"
            onClick={() => activate(candidates.map((row) => row.combo_id))}
            disabled={busyIds.size > 0}
          >
            {t('vendor.comboReady.activateAll')} ({candidates.length})
          </Button>
        )}
      </div>
      <ul className="mt-3 space-y-2">
        {candidates.map((row) => (
          <li key={row.combo_id} className="flex flex-col gap-2 rounded-md border border-emerald-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-semibold">{name(row, 'name')}</p>
              <p className="text-xs text-gray-700">
                {t('vendor.comboReactivation.switchedOffBy')} <span className="font-semibold">{name(row, 'by_product_name')}</span>
              </p>
            </div>
            <Button
              variant="outline"
              className="min-h-[44px] w-full sm:w-auto disabled:opacity-60"
              onClick={() => activate([row.combo_id])}
              disabled={busyIds.has(row.combo_id)}
              aria-label={`${t('vendor.comboReady.activate')} ${name(row, 'name')}`}
            >
              {t('vendor.comboReady.activate')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default CombosReadyPanel;
