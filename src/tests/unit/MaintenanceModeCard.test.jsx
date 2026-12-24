import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const svc = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
const auth = vi.hoisted(() => ({ isSuperAdmin: true }));
const toast = vi.hoisted(() => vi.fn());

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/maintenanceService', async (orig) => ({
  ...(await orig()),
  getMaintenanceMode: (...a) => svc.get(...a),
  setMaintenanceMode: (...a) => svc.set(...a)
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isSuperAdmin: auth.isSuperAdmin }) }));
vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k) => k, language: 'es' }) }));
vi.mock('@/components/ui/use-toast', () => ({ toast: (...a) => toast(...a) }));

import MaintenanceModeCard from '@/components/settings/MaintenanceModeCard';

const OFF = { active: false, isEnabled: false, messageEs: null, messageEn: null, expectedEndAt: null, autoDisable: false };
const ON = { active: true, isEnabled: true, messageEs: 'Volvemos', messageEn: 'Back', expectedEndAt: null, autoDisable: false };

const toggle = () => screen.getByLabelText('maintenance.card.toggle');
const save = () => screen.getByText('maintenance.card.save').closest('button');
const ready = async () => screen.findByTestId('maintenance-status');

describe('MaintenanceModeCard', () => {
  beforeEach(() => {
    svc.get.mockReset().mockResolvedValue(OFF);
    svc.set.mockReset();
    toast.mockReset();
    auth.isSuperAdmin = true;
  });

  it('renders nothing (and reads nothing) for anyone who is not a super admin', () => {
    auth.isSuperAdmin = false;
    const { container } = render(<MaintenanceModeCard />);
    expect(container).toBeEmptyDOMElement();
    expect(svc.get).not.toHaveBeenCalled();
  });

  it('shows the current state and keeps Save disabled until something changes', async () => {
    render(<MaintenanceModeCard />);
    expect((await ready()).dataset.active).toBe('false');
    expect(screen.getByText('maintenance.card.statusOff')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('asks for confirmation before turning maintenance on, then saves the form', async () => {
    svc.set.mockResolvedValue(ON);
    render(<MaintenanceModeCard />);
    await ready();
    fireEvent.click(toggle());
    fireEvent.change(screen.getByLabelText('maintenance.card.messageEs'), { target: { value: 'Volvemos' } });
    fireEvent.change(screen.getByLabelText('maintenance.card.messageEn'), { target: { value: 'Back' } });
    fireEvent.click(save());

    expect(svc.set).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByText('maintenance.card.confirm'));

    await waitFor(() => expect(svc.set).toHaveBeenCalledWith({ enabled: true, messageEs: 'Volvemos', messageEn: 'Back', expectedEndAt: '', autoDisable: false }));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'maintenance.card.savedOn' }));
    expect((await screen.findByTestId('maintenance-status')).dataset.active).toBe('true');
  });

  it('cancelling the confirmation changes nothing', async () => {
    render(<MaintenanceModeCard />);
    await ready();
    fireEvent.click(toggle());
    fireEvent.click(save());
    fireEvent.click(screen.getByText('common.cancel'));
    expect(svc.set).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('turning maintenance off saves straight away, without a confirmation', async () => {
    svc.get.mockResolvedValue(ON);
    svc.set.mockResolvedValue(OFF);
    render(<MaintenanceModeCard />);
    await ready();
    fireEvent.click(toggle());
    fireEvent.click(save());
    await waitFor(() => expect(svc.set).toHaveBeenCalledWith(expect.objectContaining({ enabled: false })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'maintenance.card.savedOff' }));
  });

  it('blocks saving, with an inline alert, when auto reopen has no future date', async () => {
    render(<MaintenanceModeCard />);
    await ready();
    fireEvent.click(toggle());
    fireEvent.click(screen.getByLabelText('maintenance.card.autoLabel'));
    expect(save()).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('maintenance.card.errors.autoNeedsDate');
    fireEvent.change(screen.getByLabelText('maintenance.card.endLabel'), { target: { value: '2000-01-01T10:00' } });
    expect(screen.getByRole('alert')).toHaveTextContent('maintenance.card.errors.past');
    fireEvent.change(screen.getByLabelText('maintenance.card.endLabel'), { target: { value: '2999-01-01T10:00' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(save()).not.toBeDisabled();
  });

  it('flags an over-long message', async () => {
    render(<MaintenanceModeCard />);
    await ready();
    fireEvent.change(screen.getByLabelText('maintenance.card.messageEs'), { target: { value: 'x'.repeat(501) } });
    expect(screen.getByRole('alert')).toHaveTextContent('maintenance.card.errors.tooLong');
    expect(save()).toBeDisabled();
  });

  it('shows the forbidden message when the database refuses', async () => {
    svc.get.mockResolvedValue(ON);
    svc.set.mockRejectedValue(Object.assign(new Error('x'), { code: 'FORBIDDEN' }));
    render(<MaintenanceModeCard />);
    await ready();
    fireEvent.click(toggle());
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'maintenance.card.forbidden', variant: 'destructive' })));
  });

  it('shows a load error (and no form) when the state cannot be read', async () => {
    svc.get.mockResolvedValue({ ...OFF, failed: true });
    render(<MaintenanceModeCard />);
    expect(await screen.findByText('maintenance.card.loadError')).toBeInTheDocument();
    expect(screen.queryByTestId('maintenance-status')).toBeNull();
  });

  it('says when a scheduled reopening already passed', async () => {
    svc.get.mockResolvedValue({ ...ON, active: false, autoDisable: true, expectedEndAt: '2020-01-01T00:00:00Z' });
    render(<MaintenanceModeCard />);
    expect(await screen.findByText('maintenance.card.statusExpired')).toBeInTheDocument();
  });
});
