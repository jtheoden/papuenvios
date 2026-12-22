import React from 'react';
import { fireEvent, render, screen, act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import HelpCenter from '@/components/help/HelpCenter';
import { FINANCIAL_RISK_WARNING_EVENT } from '@/lib/financialRiskWarnings';
import { OPEN_HELP_EVENT, helpLauncherStorageKey } from '@/lib/adminHelpPreference';
import ES from '@/translations/ES.json';
import EN from '@/translations/EN.json';

const esT = key => key.split('.').reduce((value, part) => value?.[part], ES);
const TRIGGER = 'Ayuda para administración';
const HIDE = ES.helpCenter.hideLauncher;

describe('hiding the floating help launcher', () => {
  beforeEach(() => localStorage.clear());

  it('shows the launcher by default', () => {
    render(<HelpCenter userRole="admin" userId="u1" t={esT} />);
    expect(screen.getByTestId('help-center-floating-trigger')).toBeInTheDocument();
  });

  it('hides the launcher from the checkbox inside the dialog and remembers it for that user', () => {
    const { unmount } = render(<HelpCenter userRole="admin" userId="u1" t={esT} />);
    fireEvent.click(screen.getByRole('button', { name: TRIGGER }));
    fireEvent.click(screen.getByRole('checkbox', { name: HIDE }));

    expect(localStorage.getItem(helpLauncherStorageKey('u1'))).toBe('hidden');
    fireEvent.keyDown(window, { key: 'F1' }); // close
    expect(screen.queryByTestId('help-center-floating-trigger')).toBeNull();

    unmount();
    render(<HelpCenter userRole="admin" userId="u1" t={esT} />);
    expect(screen.queryByTestId('help-center-floating-trigger')).toBeNull();
  });

  it('does not hide it for another user of the same browser', () => {
    localStorage.setItem(helpLauncherStorageKey('u1'), 'hidden');
    render(<HelpCenter userRole="admin" userId="u2" t={esT} />);
    expect(screen.getByTestId('help-center-floating-trigger')).toBeInTheDocument();
  });

  it('still opens with F1 and from the "open help" event while the launcher is hidden', () => {
    localStorage.setItem(helpLauncherStorageKey('u1'), 'hidden');
    render(<HelpCenter userRole="admin" userId="u1" t={esT} />);
    expect(screen.queryByTestId('help-center-floating-trigger')).toBeNull();

    fireEvent.keyDown(window, { key: 'F1' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'F1' });
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => { window.dispatchEvent(new Event(OPEN_HELP_EVENT)); });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('keeps showing financial risk warnings even with the launcher hidden', () => {
    localStorage.setItem(helpLauncherStorageKey('u1'), 'hidden');
    render(<HelpCenter userRole="admin" userId="u1" t={esT} />);

    act(() => {
      window.dispatchEvent(new CustomEvent(FINANCIAL_RISK_WARNING_EVENT, { detail: { title: 'Riesgo', message: 'Revisa el margen' } }));
    });

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('financial-risk-warning')).toHaveTextContent('Revisa el margen');
    // The launcher comes back (with the red indicator) while the warning is pending, so it cannot be missed.
    expect(screen.getByTestId('help-center-floating-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('financial-risk-indicator')).toBeInTheDocument();
  });

  it('gives focus back to what opened the help when the launcher is hidden', () => {
    localStorage.setItem(helpLauncherStorageKey('u1'), 'hidden');
    render(
      <>
        <button type="button" id="opener">menu</button>
        <HelpCenter userRole="admin" userId="u1" t={esT} />
      </>
    );
    const opener = document.getElementById('opener');
    opener.focus();
    act(() => { window.dispatchEvent(new Event(OPEN_HELP_EVENT)); });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    return waitFor(() => expect(opener).toHaveFocus());
  });

  it('lets the user bring the launcher back from the same checkbox', () => {
    localStorage.setItem(helpLauncherStorageKey('u1'), 'hidden');
    render(<HelpCenter userRole="admin" userId="u1" t={esT} />);
    fireEvent.keyDown(window, { key: 'F1' });
    const box = screen.getByRole('checkbox', { name: HIDE });
    expect(box).toBeChecked();
    fireEvent.click(box);

    expect(localStorage.getItem(helpLauncherStorageKey('u1'))).toBeNull();
    expect(screen.getByTestId('help-center-floating-trigger')).toBeInTheDocument();
  });

  it('explains how to reopen the help, in both languages', () => {
    expect(ES.helpCenter.hideLauncherHint).toMatch(/F1/);
    expect(EN.helpCenter.hideLauncher).toBeTruthy();
    expect(EN.helpCenter.hideLauncherHint).toMatch(/F1/);
  });
});
