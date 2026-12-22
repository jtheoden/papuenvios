import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Button } from '@/components/ui/button';
import Checkbox from '@/components/ui/Checkbox';
import { useLanguage } from '@/contexts/LanguageContext';
import { toast } from '@/components/ui/use-toast';
import { listComboReactivationCandidates, reactivateCombos } from '@/lib/comboService';

const keyOf = (ids) => [...ids].sort().join(',');

/**
 * Offers the admin to put back on sale the combos the system switched off (a component product was deactivated)
 * once ALL their components are available again. Checks on mount and whenever `refreshKey` changes (the catalog
 * was refreshed after a stock entry or a product activation). "Not now" is remembered for the combos already
 * offered, so the dialog only comes back for a new one. The check never blocks the page.
 */
const ComboReactivationPrompt = ({ refreshKey, onReactivated }) => {
  const { t, language } = useLanguage();
  const [candidates, setCandidates] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const dismissed = useRef(new Set());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await listComboReactivationCandidates();
        if (cancelled) return;
        if (!rows.some((row) => !dismissed.current.has(row.combo_id))) {
          setOpen(false);
          return;
        }
        setCandidates(rows);
        setSelected(new Set(rows.map((row) => row.combo_id)));
        setOpen(true);
      } catch {
        // Informational check: the service already logged it.
      }
    })();
    return () => { cancelled = true; };
  }, [refreshKey]);

  const name = (row, field) => (language === 'en' ? row[`${field}_en`] || row[`${field}_es`] : row[`${field}_es`]);

  const toggle = (id, checked) => setSelected((current) => {
    const next = new Set(current);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });

  const notNow = () => {
    candidates.forEach((row) => dismissed.current.add(row.combo_id));
    setOpen(false);
  };

  const activate = async () => {
    setBusy(true);
    try {
      const results = await reactivateCombos([...selected]);
      const done = results.filter((r) => r.reactivated).length;
      const failed = results.length - done;
      if (done > 0) toast({ title: t('vendor.comboReactivation.done'), description: `${done}` });
      if (failed > 0) {
        toast({ variant: 'destructive', title: t('vendor.comboReactivation.notActivated'), description: t('vendor.comboReactivation.notActivatedHint') });
      }
      candidates.forEach((row) => dismissed.current.add(row.combo_id));
      setOpen(false);
      onReactivated?.();
    } catch {
      toast({ variant: 'destructive', title: t('vendor.comboReactivation.error') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) notNow(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg bg-background p-6 text-foreground shadow-xl focus:outline-none">
          <Dialog.Title className="text-lg font-semibold">{t('vendor.comboReactivation.title')}</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted-foreground">{t('vendor.comboReactivation.description')}</Dialog.Description>
          <ul className="mt-4 space-y-3">
            {candidates.map((row) => (
              <li key={row.combo_id} className="rounded-md border border-border p-3">
                <Checkbox
                  id={`reactivate-${row.combo_id}`}
                  checked={selected.has(row.combo_id)}
                  onChange={(checked) => toggle(row.combo_id, checked)}
                  label={name(row, 'name')}
                />
                <p className="ml-7 mt-1 text-xs text-muted-foreground">
                  {t('vendor.comboReactivation.switchedOffBy')} <span className="font-semibold">{name(row, 'by_product_name')}</span>
                </p>
              </li>
            ))}
          </ul>
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button variant="outline" className="w-full sm:w-auto" onClick={notNow} disabled={busy}>
              {t('vendor.comboReactivation.later')}
            </Button>
            <Button className="w-full sm:w-auto" onClick={activate} disabled={busy || selected.size === 0}>
              {t('vendor.comboReactivation.activate')} ({selected.size})
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default ComboReactivationPrompt;
