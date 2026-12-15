/**
 * Rates the database derives (one configured rate gives every other active currency a rate) are labelled in Settings,
 * with text and not only color, and cannot be "deactivated" (the mechanism would recreate them at once). Editing one
 * stays possible: saving it makes it the owner's rate.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import EN from '@/translations/EN.json';
import ES from '@/translations/ES.json';
import { ConfirmWrapper } from './helpers/confirmDialog';

const svc = vi.hoisted(() => ({
  getAllExchangeRates: vi.fn(),
  getAllCurrencies: vi.fn(),
  fetchReference: vi.fn()
}));

vi.mock('@/components/ui/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/lib/financialSettingsService', () => ({ saveMarginSettings: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isSuperAdmin: true }) }));
vi.mock('@/contexts/LanguageContext', async () => {
  const { makeRealT: build } = await import('./helpers/realTranslator');
  const t = build('en');
  return { useLanguage: () => ({ t, language: 'en' }) };
});
vi.mock('@/contexts/BusinessContext', () => ({ useBusiness: () => ({ visualSettings: {}, applyMarginSettings: vi.fn() }) }));
vi.mock('@/lib/currencyService', () => ({
  getCurrencies: vi.fn().mockResolvedValue([]),
  getAllCurrencies: (...a) => svc.getAllCurrencies(...a),
  createCurrency: vi.fn(),
  updateCurrency: vi.fn(),
  deleteCurrency: vi.fn(),
  getAllExchangeRates: (...a) => svc.getAllExchangeRates(...a),
  saveExchangeRate: vi.fn(),
  saveExchangeRatePair: vi.fn(),
  deleteExchangeRate: vi.fn(),
  deleteExchangeRatePair: vi.fn(),
  updateExchangeRatePair: vi.fn()
}));
vi.mock('@/lib/fxReference', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchUsdEurReference: (...a) => svc.fetchReference(...a)
}));
vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn(), auth: { refreshSession: vi.fn() } } }));

import SettingsPageFinancial from '@/components/settings/SettingsPageFinancial';

const cur = (id, code, extra = {}) => ({ id, code, name_es: code, name_en: code, symbol: '$', is_active: true, ...extra });
const USD = cur('usd', 'USD', { is_base: true });
const CUP = cur('cup', 'CUP');
const EUR = cur('eur', 'EUR');
const rateRow = (id, from, to, rate, extra = {}) => ({
  id, rate, effective_date: '2026-10-12', updated_at: '2026-10-12T10:00:00Z', is_active: true,
  from_currency_id: from.id, to_currency_id: to.id, from_currency: from, to_currency: to, ...extra
});

const renderPage = async (rates) => {
  svc.getAllExchangeRates.mockResolvedValue(rates);
  render(<SettingsPageFinancial localFinancial={{ productProfit: 40, comboProfit: 30 }} setLocalFinancial={vi.fn()} />, { wrapper: ConfirmWrapper });
  await screen.findByText('1 USD = 915.0000 CUP');
};

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.getAllCurrencies.mockResolvedValue([USD, CUP, EUR]);
  svc.fetchReference.mockRejectedValue(new Error('no reference in this test'));
});

describe('translations', () => {
  it.each([['EN', EN], ['ES', ES]])('%s has the derived label and note', (_n, dict) => {
    expect(dict.settings.financial.derivedRateBadge).toEqual(expect.any(String));
    expect(dict.settings.financial.derivedRateNote).toEqual(expect.any(String));
  });
});

describe('Settings > Financial: derived rates', () => {
  it('labels a derived pair with visible text and explains where it comes from', async () => {
    await renderPage([
      rateRow('r1', USD, CUP, 915),
      rateRow('r2', EUR, USD, 1.08, { is_derived: true })
    ]);

    expect(screen.getAllByText(EN.settings.financial.derivedRateBadge)).toHaveLength(1);
    expect(screen.getByText(EN.settings.financial.derivedRateNote)).toBeInTheDocument();
  });

  it('does not offer to deactivate a derived pair (it would be recreated at once), but keeps Edit', async () => {
    await renderPage([rateRow('r2', EUR, USD, 1.08, { is_derived: true }), rateRow('r1', USD, CUP, 915)]);

    // one pair is the owner's (has Deactivate), the derived one only has Edit
    expect(screen.getAllByTitle('Deactivate rate pair')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Edit/ })).toHaveLength(2);
  });

  it('shows a derived pair once: no inverse-rate card and no "Not configured" alarm', async () => {
    await renderPage([rateRow('r1', USD, CUP, 915), rateRow('r2', EUR, USD, 1.08, { is_derived: true })]);

    // the owner's pair shows both cards (inverse configured or "Not configured"); the derived one adds neither
    expect(screen.getAllByText('Inverse rate')).toHaveLength(1);
  });

  it('shows no derived label when every rate is the owner\'s', async () => {
    await renderPage([rateRow('r1', USD, CUP, 915)]);

    expect(screen.queryByText(EN.settings.financial.derivedRateBadge)).toBeNull();
  });

  // The derived pair has ONE row (USD->EUR is never derived), and updateExchangeRatePair needs both legs: editing one
  // used to fail with "incomplete" and leave the pair frozen. Saving it is "set my own rate", i.e. the create path.
  it('saves an edited derived pair through the create path (both legs), never through updateExchangeRatePair', async () => {
    const svcMod = await import('@/lib/currencyService');
    svcMod.saveExchangeRatePair.mockResolvedValue({});
    await renderPage([rateRow('r1', USD, CUP, 915), rateRow('r2', EUR, USD, 1.08, { is_derived: true })]);

    const card = screen.getByText(EN.settings.financial.derivedRateBadge).closest('.border.rounded-lg');
    fireEvent.click(within(card).getByTitle('Edit rate pair'));
    const rateInput = await screen.findByDisplayValue('1.08');
    fireEvent.change(rateInput, { target: { value: '1.09' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));

    await waitFor(() => expect(svcMod.saveExchangeRatePair).toHaveBeenCalledTimes(1));
    expect(svcMod.saveExchangeRatePair.mock.calls[0][0]).toMatchObject({ fromCurrencyId: 'eur', toCurrencyId: 'usd', rate: '1.09' });
    expect(svcMod.updateExchangeRatePair).not.toHaveBeenCalled();
  });

  it('lets the owner create a rate for a pair that is only derived (no "delete it first" dead end)', async () => {
    await renderPage([rateRow('r1', USD, CUP, 915), rateRow('r2', EUR, USD, 1.08, { is_derived: true })]);

    fireEvent.click(screen.getAllByRole('button', { name: /New rate/i })[0]);
    const [fromSelect, toSelect] = await screen.findAllByRole('combobox');
    fireEvent.change(fromSelect, { target: { value: 'usd' } });
    fireEvent.change(toSelect, { target: { value: 'eur' } });

    expect(screen.queryByText(/already exists|Delete it first/i)).toBeNull();
  });

  it('still blocks a duplicate when the existing rate is the owner\'s', async () => {
    await renderPage([rateRow('r1', USD, CUP, 915), rateRow('r3', EUR, USD, 1.08)]);

    fireEvent.click(screen.getAllByRole('button', { name: /New rate/i })[0]);
    const [fromSelect, toSelect] = await screen.findAllByRole('combobox');
    fireEvent.change(fromSelect, { target: { value: 'usd' } });
    fireEvent.change(toSelect, { target: { value: 'eur' } });

    expect(await screen.findByText(/already exists/i)).toBeInTheDocument();
  });
});
