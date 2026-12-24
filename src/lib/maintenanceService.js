/**
 * Maintenance mode service.
 * Thin wrapper over get_maintenance_mode() (readable by anyone, so logged-out visitors see the notice) and
 * set_maintenance_mode() (super_admin only; the database authorizes and validates again, see
 * supabase/migrations/20261224100000_maintenance_mode.sql).
 */

import { supabase } from '@/lib/supabase';
import { AppError, ERROR_CODES, logError, parseSupabaseError } from '@/lib/errorHandler';

export const MAINTENANCE_MESSAGE_MAX = 500;

/** The "site is open" state, also what a failed read falls back to (a network hiccup must never lock the store). */
export const MAINTENANCE_OPEN = Object.freeze({
  active: false,
  isEnabled: false,
  messageEs: null,
  messageEn: null,
  expectedEndAt: null,
  autoDisable: false
});

const mapState = (row) =>
  row
    ? {
        active: Boolean(row.active),
        isEnabled: Boolean(row.is_enabled),
        messageEs: row.message_es ?? null,
        messageEn: row.message_en ?? null,
        expectedEndAt: row.expected_end_at ?? null,
        autoDisable: Boolean(row.auto_disable)
      }
    : { ...MAINTENANCE_OPEN };

/** @returns {Promise<typeof MAINTENANCE_OPEN & {failed?: boolean}>} never throws */
export const getMaintenanceMode = async () => {
  try {
    const { data, error } = await supabase.rpc('get_maintenance_mode');
    if (error) throw error;
    return mapState(data);
  } catch (error) {
    logError(parseSupabaseError(error), { operation: 'getMaintenanceMode' });
    return { ...MAINTENANCE_OPEN, failed: true };
  }
};

/** Message for the visitor's language, or null so the caller shows its translated default. */
export const pickMaintenanceMessage = (state, language) =>
  (language === 'en' ? state?.messageEn : state?.messageEs) || null;

/**
 * Validate the super_admin form.
 * @param {{enabled: boolean, messageEs: string, messageEn: string, expectedEndAt: string, autoDisable: boolean}} values
 *   expectedEndAt is the value of a datetime-local input ('' when empty)
 * @returns {{messageEs?: 'tooLong', messageEn?: 'tooLong', expectedEndAt?: 'autoNeedsDate'|'past'}}
 */
export const validateMaintenance = (values, now = Date.now()) => {
  const errors = {};
  if ((values.messageEs || '').length > MAINTENANCE_MESSAGE_MAX) errors.messageEs = 'tooLong';
  if ((values.messageEn || '').length > MAINTENANCE_MESSAGE_MAX) errors.messageEn = 'tooLong';
  if (values.enabled && values.autoDisable) {
    const end = values.expectedEndAt ? new Date(values.expectedEndAt).getTime() : NaN;
    if (Number.isNaN(end)) errors.expectedEndAt = 'autoNeedsDate';
    else if (end <= now) errors.expectedEndAt = 'past';
  }
  return errors;
};

/**
 * Switch maintenance on/off (super_admin).
 * @throws {AppError} VALIDATION_FAILED (local or server) / FORBIDDEN
 */
export const setMaintenanceMode = async (values) => {
  const errors = validateMaintenance(values);
  if (Object.keys(errors).length > 0) {
    throw new AppError('Invalid maintenance settings', ERROR_CODES.VALIDATION_FAILED, 400, { fieldErrors: errors });
  }
  const { data, error } = await supabase.rpc('set_maintenance_mode', {
    p_is_enabled: Boolean(values.enabled),
    p_message_es: values.messageEs?.trim() || null,
    p_message_en: values.messageEn?.trim() || null,
    p_expected_end_at: values.expectedEndAt ? new Date(values.expectedEndAt).toISOString() : null,
    p_auto_disable: Boolean(values.autoDisable)
  });
  if (error) {
    if (error.code === '42501') {
      throw new AppError('Only a super admin can change maintenance mode', ERROR_CODES.FORBIDDEN, 403, { operation: 'setMaintenanceMode' });
    }
    if (error.code === '22023') {
      throw new AppError(error.message || 'Invalid maintenance settings', ERROR_CODES.VALIDATION_FAILED, 400, { operation: 'setMaintenanceMode' });
    }
    const appError = parseSupabaseError(error);
    logError(appError, { operation: 'setMaintenanceMode' });
    throw appError;
  }
  return mapState(data);
};
