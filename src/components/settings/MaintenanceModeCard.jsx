/**
 * Maintenance mode card (Settings -> System, super_admin only). Switches the storefront to a maintenance notice with a
 * custom ES/EN message and an optional scheduled reopening. The database authorizes and validates again
 * (set_maintenance_mode); this component only drives the form.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { motion } from 'framer-motion';
import { Wrench, Loader } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from '@/components/ui/use-toast';
import {
  MAINTENANCE_MESSAGE_MAX,
  getMaintenanceMode,
  setMaintenanceMode,
  validateMaintenance
} from '@/lib/maintenanceService';

/** ISO instant -> value of a datetime-local input (the admin's local time). */
const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

const toForm = (state) => ({
  enabled: state.isEnabled,
  messageEs: state.messageEs || '',
  messageEn: state.messageEn || '',
  expectedEndAt: toLocalInput(state.expectedEndAt),
  autoDisable: state.autoDisable
});

const sameForm = (a, b) => Object.keys(a).every((key) => a[key] === b[key]);

const statusKey = (state) => {
  if (!state.isEnabled) return 'statusOff';
  if (!state.active) return 'statusExpired';
  return state.autoDisable && state.expectedEndAt ? 'statusScheduled' : 'statusOn';
};

const MaintenanceModeCard = () => {
  const { t } = useLanguage();
  const { isSuperAdmin } = useAuth();
  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const load = useCallback(async () => {
    const loaded = await getMaintenanceMode();
    if (loaded.failed) {
      setLoadFailed(true);
      return;
    }
    setState(loaded);
    setForm(toForm(loaded));
    setLoadFailed(false);
  }, []);

  useEffect(() => {
    if (isSuperAdmin) load();
  }, [isSuperAdmin, load]);

  const errors = useMemo(() => (form ? validateMaintenance(form) : {}), [form]);
  const dirty = Boolean(state && form) && !sameForm(toForm(state), form);
  const canSave = dirty && Object.keys(errors).length === 0 && !saving;

  if (!isSuperAdmin) return null;

  const update = (patch) => setForm((prev) => ({ ...prev, ...patch }));

  const save = async () => {
    setShowConfirm(false);
    setSaving(true);
    try {
      const result = await setMaintenanceMode(form);
      setState(result);
      setForm(toForm(result));
      toast({
        title: t(result.isEnabled ? 'maintenance.card.savedOn' : 'maintenance.card.savedOff'),
        description: t('maintenance.card.savedDescription')
      });
    } catch (error) {
      toast({
        title: t('common.error'),
        description: error?.code === 'FORBIDDEN' ? t('maintenance.card.forbidden') : t('maintenance.card.saveError'),
        variant: 'destructive'
      });
    } finally {
      setSaving(false);
    }
  };

  // Turning maintenance ON hides the store from customers, so it asks first; every other change saves directly.
  const handleSave = () => (form.enabled && !state.isEnabled ? setShowConfirm(true) : save());

  const errorText = (name) => {
    const code = errors[name];
    return code ? t(`maintenance.card.errors.${code}`).replace('{max}', String(MAINTENANCE_MESSAGE_MAX)) : null;
  };

  const messageField = (name, id, labelKey) => {
    const message = errorText(name);
    return (
      <div className="space-y-1">
        <label htmlFor={id} className="block text-sm font-medium text-gray-900">
          {t(labelKey)}
        </label>
        <textarea
          id={id}
          rows={3}
          value={form[name]}
          onChange={(e) => update({ [name]: e.target.value })}
          aria-invalid={message ? 'true' : 'false'}
          aria-describedby={`${id}-meta${message ? ` ${id}-error` : ''}`}
          className={`w-full border rounded px-3 py-2 text-sm ${message ? 'border-red-500' : 'border-gray-300'}`}
        />
        <p id={`${id}-meta`} className="text-xs text-gray-500">
          {t('maintenance.card.counter').replace('{used}', String(form[name].length)).replace('{max}', String(MAINTENANCE_MESSAGE_MAX))}
        </p>
        {message && (
          <p id={`${id}-error`} role="alert" className="text-xs text-red-600">
            {message}
          </p>
        )}
      </div>
    );
  };

  const endError = errorText('expectedEndAt');

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="glass-effect p-8 rounded-2xl space-y-6">
      <div className="flex items-center gap-2 text-gray-900">
        <Wrench className="h-6 w-6" />
        <h2 className="text-xl font-semibold">{t('maintenance.card.title')}</h2>
      </div>
      <p className="text-sm text-gray-600">{t('maintenance.card.intro')}</p>

      {loadFailed && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800">
          {t('maintenance.card.loadError')}
        </div>
      )}

      {!state && !loadFailed && <Loader className="h-5 w-5 animate-spin text-gray-400" />}

      {state && form && (
        <fieldset className="space-y-6">
          <legend className="sr-only">{t('maintenance.card.title')}</legend>

          <p
            role="status"
            data-testid="maintenance-status"
            data-active={state.active ? 'true' : 'false'}
            className={`rounded-lg border p-4 text-sm ${
              state.active ? 'border-theme-accent-line bg-theme-accent-soft text-gray-900' : 'border-gray-200 bg-gray-50 text-gray-600'
            }`}
          >
            {t(`maintenance.card.${statusKey(state)}`)}
          </p>

          <label className="flex items-center gap-3 text-sm font-medium text-gray-900">
            <input type="checkbox" checked={form.enabled} onChange={(e) => update({ enabled: e.target.checked })} className="h-4 w-4" />
            {t('maintenance.card.toggle')}
          </label>

          {messageField('messageEs', 'maintenance-message-es', 'maintenance.card.messageEs')}
          {messageField('messageEn', 'maintenance-message-en', 'maintenance.card.messageEn')}
          <p className="text-sm text-gray-600">{t('maintenance.card.messageHelp')}</p>

          <div className="space-y-1">
            <label htmlFor="maintenance-end" className="block text-sm font-medium text-gray-900">
              {t('maintenance.card.endLabel')}
            </label>
            <input
              id="maintenance-end"
              type="datetime-local"
              value={form.expectedEndAt}
              onChange={(e) => update({ expectedEndAt: e.target.value })}
              aria-invalid={endError ? 'true' : 'false'}
              aria-describedby={`maintenance-end-help${endError ? ' maintenance-end-error' : ''}`}
              className={`border rounded px-3 py-2 text-sm ${endError ? 'border-red-500' : 'border-gray-300'}`}
            />
            <p id="maintenance-end-help" className="text-sm text-gray-600">
              {t('maintenance.card.endHelp')}
            </p>
            {endError && (
              <p id="maintenance-end-error" role="alert" className="text-xs text-red-600">
                {endError}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <label className="flex items-center gap-3 text-sm font-medium text-gray-900">
              <input type="checkbox" checked={form.autoDisable} onChange={(e) => update({ autoDisable: e.target.checked })} className="h-4 w-4" />
              {t('maintenance.card.autoLabel')}
            </label>
            <p className="text-sm text-gray-600">{t('maintenance.card.autoHelp')}</p>
          </div>

          <Button onClick={handleSave} disabled={!canSave}>
            {saving ? t('maintenance.card.saving') : t('maintenance.card.save')}
          </Button>
        </fieldset>
      )}

      {showConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowConfirm(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="maintenance-confirm-title"
            className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="maintenance-confirm-title" className="text-lg font-semibold">
              {t('maintenance.card.confirmTitle')}
            </h3>
            <p className="text-sm text-gray-700">{t('maintenance.card.confirmMessage')}</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowConfirm(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={save}>{t('maintenance.card.confirm')}</Button>
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
};

export default MaintenanceModeCard;
