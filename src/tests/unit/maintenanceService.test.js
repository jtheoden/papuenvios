import { describe, it, expect, vi, beforeEach } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: (...a) => rpc(...a) } }));
vi.mock('@/lib/errorHandler', async (orig) => ({ ...(await orig()), logError: vi.fn(), parseSupabaseError: (e) => new Error(e?.message || 'db') }));

import {
  getMaintenanceMode,
  setMaintenanceMode,
  validateMaintenance,
  pickMaintenanceMessage,
  MAINTENANCE_OPEN,
  MAINTENANCE_MESSAGE_MAX
} from '@/lib/maintenanceService';

const row = { active: true, is_enabled: true, message_es: 'Hola', message_en: 'Hi', expected_end_at: '2027-01-01T10:00:00Z', auto_disable: true };

describe('getMaintenanceMode', () => {
  beforeEach(() => { rpc.mockReset(); });

  it('maps the database row', async () => {
    rpc.mockResolvedValue({ data: row, error: null });
    expect(await getMaintenanceMode()).toEqual({ active: true, isEnabled: true, messageEs: 'Hola', messageEn: 'Hi', expectedEndAt: '2027-01-01T10:00:00Z', autoDisable: true });
    expect(rpc).toHaveBeenCalledWith('get_maintenance_mode');
  });

  it('opens the site (and says the read failed) when the RPC errors: a network error must never lock the store', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect(await getMaintenanceMode()).toEqual({ ...MAINTENANCE_OPEN, failed: true });
  });

  it('opens the site when the call throws', async () => {
    rpc.mockImplementation(async () => { throw new Error('offline'); });
    expect(await getMaintenanceMode()).toMatchObject({ active: false, failed: true });
  });

  it('treats an empty answer as open', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await getMaintenanceMode()).toEqual(MAINTENANCE_OPEN);
  });
});

describe('pickMaintenanceMessage', () => {
  it('uses the visitor language and returns null when there is no custom message', () => {
    const s = { messageEs: 'es', messageEn: 'en' };
    expect(pickMaintenanceMessage(s, 'es')).toBe('es');
    expect(pickMaintenanceMessage(s, 'en')).toBe('en');
    expect(pickMaintenanceMessage({ messageEs: null, messageEn: '' }, 'en')).toBeNull();
    expect(pickMaintenanceMessage(null, 'es')).toBeNull();
  });
});

describe('validateMaintenance', () => {
  const now = new Date('2027-01-01T00:00:00Z').getTime();
  const base = { enabled: true, messageEs: '', messageEn: '', expectedEndAt: '', autoDisable: false };

  it('accepts a plain switch on', () => expect(validateMaintenance(base, now)).toEqual({}));
  it('flags messages over the limit', () => {
    const long = 'x'.repeat(MAINTENANCE_MESSAGE_MAX + 1);
    expect(validateMaintenance({ ...base, messageEs: long, messageEn: long }, now)).toEqual({ messageEs: 'tooLong', messageEn: 'tooLong' });
    expect(validateMaintenance({ ...base, messageEs: 'x'.repeat(MAINTENANCE_MESSAGE_MAX) }, now)).toEqual({});
  });
  it('auto reopen needs a date, and it must be in the future', () => {
    expect(validateMaintenance({ ...base, autoDisable: true }, now)).toEqual({ expectedEndAt: 'autoNeedsDate' });
    expect(validateMaintenance({ ...base, autoDisable: true, expectedEndAt: '2026-12-31T23:00' }, now)).toEqual({ expectedEndAt: 'past' });
    expect(validateMaintenance({ ...base, autoDisable: true, expectedEndAt: '2027-01-01T05:00' }, now)).toEqual({});
  });
  it('does not require the date when switching off or when auto reopen is off', () => {
    expect(validateMaintenance({ ...base, enabled: false, autoDisable: true }, now)).toEqual({});
    expect(validateMaintenance({ ...base, expectedEndAt: '2020-01-01T00:00' }, now)).toEqual({});
  });
});

describe('setMaintenanceMode', () => {
  beforeEach(() => { rpc.mockReset(); });

  it('sends the RPC arguments (trimmed text, ISO date) and returns the mapped state', async () => {
    rpc.mockResolvedValue({ data: row, error: null });
    const end = '2999-01-01T10:00';
    const out = await setMaintenanceMode({ enabled: true, messageEs: ' Hola ', messageEn: '', expectedEndAt: end, autoDisable: true });
    expect(rpc).toHaveBeenCalledWith('set_maintenance_mode', {
      p_is_enabled: true, p_message_es: 'Hola', p_message_en: null, p_expected_end_at: new Date(end).toISOString(), p_auto_disable: true
    });
    expect(out.isEnabled).toBe(true);
  });

  it('does not call the server with an invalid form', async () => {
    await expect(setMaintenanceMode({ enabled: true, messageEs: '', messageEn: '', expectedEndAt: '', autoDisable: true })).rejects.toMatchObject({ code: expect.any(String) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('maps permission and validation errors from the database', async () => {
    const form = { enabled: false, messageEs: '', messageEn: '', expectedEndAt: '', autoDisable: false };
    rpc.mockResolvedValueOnce({ data: null, error: { code: '42501' } });
    await expect(setMaintenanceMode(form)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    rpc.mockResolvedValueOnce({ data: null, error: { code: '22023', message: 'bad' } });
    await expect(setMaintenanceMode(form)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
