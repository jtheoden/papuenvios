import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const svc = vi.hoisted(() => ({ get: vi.fn() }));
const auth = vi.hoisted(() => ({ isSuperAdmin: false }));
const lang = vi.hoisted(() => ({ language: 'es' }));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/maintenanceService', async (orig) => ({ ...(await orig()), getMaintenanceMode: (...a) => svc.get(...a) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isSuperAdmin: auth.isSuperAdmin }) }));
vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (k) => k, language: lang.language }) }));

import MaintenanceGate from '@/components/MaintenanceGate';

const OPEN = { active: false, isEnabled: false, messageEs: null, messageEn: null, expectedEndAt: null, autoDisable: false };
const ON = { ...OPEN, active: true, isEnabled: true, messageEs: 'Volvemos pronto', messageEn: 'Back soon' };

const renderGate = (page = 'home', onNavigate = vi.fn()) =>
  render(
    <MaintenanceGate currentPage={page} onNavigate={onNavigate}>
      <div>the store</div>
    </MaintenanceGate>
  );

describe('MaintenanceGate', () => {
  beforeEach(() => {
    svc.get.mockReset();
    auth.isSuperAdmin = false;
    lang.language = 'es';
  });

  it('shows the store when maintenance is off', async () => {
    svc.get.mockResolvedValue(OPEN);
    renderGate();
    await waitFor(() => expect(svc.get).toHaveBeenCalled());
    expect(screen.getByText('the store')).toBeInTheDocument();
  });

  it('shows the custom message in the visitor language instead of the store when maintenance is active', async () => {
    svc.get.mockResolvedValue(ON);
    renderGate();
    expect(await screen.findByText('Volvemos pronto')).toBeInTheDocument();
    expect(screen.queryByText('the store')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('maintenance.page.title');
  });

  it('uses the English message for English visitors and the default text when none is set', async () => {
    lang.language = 'en';
    svc.get.mockResolvedValue(ON);
    const { unmount } = renderGate();
    expect(await screen.findByText('Back soon')).toBeInTheDocument();
    unmount();
    svc.get.mockResolvedValue({ ...ON, messageEn: null });
    renderGate();
    expect(await screen.findByText('maintenance.page.defaultMessage')).toBeInTheDocument();
  });

  it('a super admin keeps full access to the store', async () => {
    auth.isSuperAdmin = true;
    svc.get.mockResolvedValue(ON);
    renderGate();
    await waitFor(() => expect(svc.get).toHaveBeenCalled());
    expect(screen.getByText('the store')).toBeInTheDocument();
    expect(screen.queryByText('Volvemos pronto')).toBeNull();
  });

  it('the login and auth callback pages stay reachable so a super admin can sign in', async () => {
    svc.get.mockResolvedValue(ON);
    for (const page of ['login', 'auth/callback']) {
      const { unmount } = renderGate(page);
      await waitFor(() => expect(svc.get).toHaveBeenCalled());
      expect(screen.getByText('the store')).toBeInTheDocument();
      unmount();
    }
  });

  it('the team sign-in link opens the login page', async () => {
    svc.get.mockResolvedValue(ON);
    const onNavigate = vi.fn();
    renderGate('home', onNavigate);
    fireEvent.click(await screen.findByText('maintenance.page.staffSignIn'));
    expect(onNavigate).toHaveBeenCalledWith('login');
  });

  it('keeps the store open when the state cannot be read (a network error must not lock the site)', async () => {
    svc.get.mockResolvedValue({ ...OPEN, failed: true });
    renderGate();
    await waitFor(() => expect(svc.get).toHaveBeenCalled());
    expect(screen.getByText('the store')).toBeInTheDocument();
  });

  it('"check again" reopens the site once maintenance ended', async () => {
    svc.get.mockResolvedValueOnce(ON).mockResolvedValue(OPEN);
    renderGate();
    fireEvent.click(await screen.findByText('maintenance.page.checkAgain'));
    expect(await screen.findByText('the store')).toBeInTheDocument();
  });

  it('"check again" says so when it is still closed', async () => {
    svc.get.mockResolvedValue(ON);
    renderGate();
    fireEvent.click(await screen.findByText('maintenance.page.checkAgain'));
    expect(await screen.findByText('maintenance.page.stillClosed')).toBeInTheDocument();
  });

  it('shows the scheduled return time when there is one', async () => {
    svc.get.mockResolvedValue({ ...ON, expectedEndAt: '2027-03-05T15:30:00Z' });
    renderGate();
    expect(await screen.findByText('maintenance.page.expectedReturn')).toBeInTheDocument();
  });

  it('does not use hardcoded blue/purple Tailwind colors (theme tokens only)', async () => {
    svc.get.mockResolvedValue(ON);
    const { container } = renderGate();
    await screen.findByText('Volvemos pronto');
    expect(container.innerHTML).not.toMatch(/(?:bg|text|border|from|to|via|ring)-(?:blue|purple|indigo|violet)-\d/);
  });
});
