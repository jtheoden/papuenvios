/**
 * Coherence in Settings > Financial (anchor model): when the owner's rates contradict each other the page says so in
 * TEXT (not only color), shows the value that would restore coherence, and lets the owner review it in the existing
 * edit form (nothing is saved silently). The new/edit forms preview the same contradictions while typing, and a
 * USD<->EUR pair warns that it also sets the Bizum central rate.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
  await screen.findByText('1 USD = 120.0000 CUP');
};

const contradicting = () => [rateRow('r1', EUR, CUP, 130), rateRow('r2', USD, CUP, 120), rateRow('r3', EUR, USD, 1.1)];
const coherent = () => [rateRow('r1', EUR, CUP, 130), rateRow('r2', USD, CUP, 120), rateRow('r3', EUR, USD, 130 / 120)];

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.getAllCurrencies.mockResolvedValue([USD, CUP, EUR]);
  svc.fetchReference.mockRejectedValue(new Error('no reference in this test'));
});

describe('translations', () => {
  it.each([['EN', EN], ['ES', ES]])('%s has every coherence text', (_n, dict) => {
    const c = dict.settings.financial.coherence;
    ['title', 'conflict', 'involved', 'anchored', 'ambiguous', 'review', 'reviewAria', 'bizumNote'].forEach((key) => {
      expect(c[key]).toEqual(expect.any(String));
    });
    expect(c.conflict).toContain('{from}');
    expect(c.conflict).toContain('{suggested}');
  });
});

describe('Settings > Financial: contradicting rates', () => {
  it('says in text which rate contradicts the others and what value would fix it', async () => {
    await renderPage(contradicting());

    expect(screen.getByText(EN.settings.financial.coherence.title)).toBeInTheDocument();
    expect(screen.getByText(/EUR to CUP is 130\.0000, but your other rates imply 132\.0000 \(1\.52% difference\)/)).toBeInTheDocument();
  });

  it('shows nothing when the configured rates agree', async () => {
    await renderPage(coherent());

    expect(screen.queryByText(EN.settings.financial.coherence.title)).toBeNull();
  });

  it('"Review suggested rate" opens the edit form with the suggested value and saves nothing', async () => {
    await renderPage(contradicting());

    fireEvent.click(screen.getByRole('button', { name: 'Review suggested rate for EUR to CUP' }));

    expect(await screen.findByDisplayValue('132')).toBeInTheDocument();
    const service = await import('@/lib/currencyService');
    expect(service.updateExchangeRatePair).not.toHaveBeenCalled();
    expect(service.saveExchangeRatePair).not.toHaveBeenCalled();
  });
});

describe('Settings > Financial: live preview while typing', () => {
  const openNewRate = async (from, to) => {
    fireEvent.click(screen.getAllByRole('button', { name: /New rate/i })[0]);
    const [fromSelect, toSelect] = await screen.findAllByRole('combobox');
    fireEvent.change(fromSelect, { target: { value: from } });
    fireEvent.change(toSelect, { target: { value: to } });
    return screen.getByPlaceholderText('1.0000');
  };

  it('warns about the contradiction before saving, and links it to the rate field', async () => {
    await renderPage([rateRow('r1', EUR, CUP, 130), rateRow('r2', USD, CUP, 120)]);
    const input = await openNewRate('eur', 'usd');

    fireEvent.change(input, { target: { value: '1.1' } });

    const notice = await screen.findByText(/EUR to CUP is 130\.0000, but your other rates imply 132\.0000/);
    expect(input.getAttribute('aria-describedby')).toContain(notice.closest('[id]').id);
  });

  it('stays silent when the typed rate agrees with the rest', async () => {
    await renderPage([rateRow('r1', EUR, CUP, 130), rateRow('r2', USD, CUP, 120)]);
    const input = await openNewRate('eur', 'usd');

    fireEvent.change(input, { target: { value: String(130 / 120) } });

    expect(screen.queryByText(/your other rates imply/)).toBeNull();
  });

  it('tells that a USD<->EUR pair also sets the Bizum central rate', async () => {
    await renderPage([rateRow('r1', EUR, CUP, 130), rateRow('r2', USD, CUP, 120)]);

    await openNewRate('eur', 'usd');

    expect(screen.getByText(EN.settings.financial.coherence.bizumNote)).toBeInTheDocument();
  });

  it('does not mention Bizum for any other pair', async () => {
    await renderPage([rateRow('r1', EUR, CUP, 130), rateRow('r2', USD, CUP, 120)]);

    await openNewRate('usd', 'cup');

    expect(screen.queryByText(EN.settings.financial.coherence.bizumNote)).toBeNull();
  });
});
