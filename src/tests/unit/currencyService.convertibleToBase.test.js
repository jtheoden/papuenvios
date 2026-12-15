/**
 * getCurrenciesWithRates({ convertibleToBase: true }) is the storefront selector's list: a currency is offered only if
 * it can be converted to/from the base currency (a direct or inverse active rate). Otherwise every product shows
 * "price unavailable" in it. The default call (remittance forms) keeps listing every currency that has any rate.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ rates: [], currencies: [] }));

vi.mock('@/lib/supabase', () => {
  const makeChain = (table) => {
    const chain = {};
    ['select', 'eq', 'or', 'in', 'order'].forEach((m) => { chain[m] = () => chain; });
    chain.then = (resolve, reject) =>
      Promise.resolve({ data: table === 'exchange_rates' ? db.rates : db.currencies, error: null }).then(resolve, reject);
    return chain;
  };
  return { supabase: { from: (table) => makeChain(table) } };
});

import { getCurrenciesWithRates } from '@/lib/currencyService';

const cur = (id, code, extra = {}) => ({ id, code, is_active: true, ...extra });
const USD = cur('usd', 'USD', { is_base: true });
const CUP = cur('cup', 'CUP');
const EUR = cur('eur', 'EUR');
const rate = (from, to) => ({ from_currency_id: from.id, to_currency_id: to.id });

beforeEach(() => {
  db.currencies = [CUP, EUR, USD];
});

describe('getCurrenciesWithRates convertibleToBase', () => {
  it('drops a currency whose only rate is with a non-base currency (no way to price in it)', async () => {
    db.rates = [rate(EUR, CUP), rate(USD, CUP)]; // EUR<->CUP and USD<->CUP, but no EUR<->USD

    const codes = (await getCurrenciesWithRates({ convertibleToBase: true })).map((c) => c.code);

    expect(codes).toEqual(['CUP', 'USD']);
  });

  it('keeps it once a derived or owner rate links it to the base, in either direction', async () => {
    db.rates = [rate(EUR, CUP), rate(USD, CUP), rate(EUR, USD)];
    expect((await getCurrenciesWithRates({ convertibleToBase: true })).map((c) => c.code)).toEqual(['CUP', 'EUR', 'USD']);

    db.rates = [rate(EUR, CUP), rate(USD, CUP), rate(USD, EUR)];
    expect((await getCurrenciesWithRates({ convertibleToBase: true })).map((c) => c.code)).toEqual(['CUP', 'EUR', 'USD']);
  });

  it('without the option it still lists every currency that has any rate (remittance forms)', async () => {
    db.rates = [rate(EUR, CUP), rate(USD, CUP)];

    expect((await getCurrenciesWithRates()).map((c) => c.code)).toEqual(['CUP', 'EUR', 'USD']);
  });
});
