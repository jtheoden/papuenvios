import { describe, it, expect } from 'vitest';
import { computeComboPricing, evaluateComboPricing } from '@/lib/comboUtils';

// The DB keeps a saved combo's base_total_price in step with its products (and any premium it already had), so the
// admin cards show that stored price; the form being edited must keep pricing from the components on screen.
const catalog = [
  { id: 'a', base_price: 5, final_price: 7, base_currency_id: 'usd', profit_margin: 40 },
  { id: 'b', base_price: 3, final_price: 4.2, base_currency_id: 'usd', profit_margin: 40 }
];
const convert = (amount, from, to) => (from === to ? amount : amount * 2);
// components add up to 5*2 + 3 = 13; stored total is 20 (a premium over the products), margin 25 %
const savedCombo = { products: ['a', 'b'], productQuantities: { a: 2, b: 1 }, baseTotalPrice: 20, profitMargin: 25 };
const price = (combo, extra = {}) =>
  computeComboPricing({ combo, products: catalog, convert, baseCurrencyId: 'usd', selectedCurrencyId: 'usd', ...extra });

describe('computeComboPricing: stored base total vs components', () => {
  it('by default prices from the components even when a stored total exists (the form being edited)', () => {
    expect(price(savedCombo)).toEqual({ basePrice: 13, finalPrice: 16.25 });
  });

  it('with useStoredBase prices a saved combo at its stored total and applies its own margin', () => {
    expect(price(savedCombo, { useStoredBase: true })).toEqual({ basePrice: 20, finalPrice: 25 });
  });

  it('falls back to the components when the stored total is missing or zero', () => {
    expect(price({ ...savedCombo, baseTotalPrice: 0 }, { useStoredBase: true })).toEqual({ basePrice: 13, finalPrice: 16.25 });
    expect(price({ ...savedCombo, baseTotalPrice: undefined }, { useStoredBase: true })).toEqual({ basePrice: 13, finalPrice: 16.25 });
  });

  it('reads the snake_case column too (admin rows)', () => {
    const row = { products: ['a'], productQuantities: { a: 1 }, base_total_price: 9, profit_margin: 0 };
    expect(price(row, { useStoredBase: true })).toEqual({ basePrice: 9, finalPrice: 9 });
  });

  it('converts the stored total (base currency) to the selected currency', () => {
    expect(price(savedCombo, { useStoredBase: true, selectedCurrencyId: 'eur' })).toEqual({ basePrice: 40, finalPrice: 50 });
  });

  it('a form copied from a saved combo (still carrying baseTotalPrice) follows the components that are edited', () => {
    const edited = { ...savedCombo, products: ['a'], productQuantities: { a: 1 } };
    expect(price(edited)).toEqual({ basePrice: 5, finalPrice: 6.25 });
  });
});

describe('evaluateComboPricing: stored base total', () => {
  const evaluate = (extra = {}) =>
    evaluateComboPricing({ combo: savedCombo, products: catalog, convert, baseCurrencyId: 'usd', ...extra });

  it('compares the stored combo price against the products bought separately', () => {
    const stored = evaluate({ useStoredBase: true });
    const computed = evaluate();
    expect(stored.comboPrice).toBe(25);
    expect(computed.comboPrice).toBe(16.25);
    expect(stored.individualTotal).toBe(computed.individualTotal); // 7*2 + 4.2 = 18.2
    expect(stored.individualTotal).toBe(18.2);
    expect(stored.isMoreExpensive).toBe(true); // the premium makes the saved combo dearer than its parts
    expect(computed.isMoreExpensive).toBe(false);
  });
});

describe('computeComboPricing: stored final price (DB rounding)', () => {
  // 0.18 x 1.25 = 0.225: the DB rounds half up to 0.23, JS float math gives 0.22
  const halfCent = { products: ['a'], productQuantities: { a: 1 }, baseTotalPrice: 0.18, profitMargin: 25, finalPrice: 0.23 };
  const run = (combo, extra = {}) =>
    computeComboPricing({ combo, products: catalog, convert, baseCurrencyId: 'usd', selectedCurrencyId: 'usd', useStoredBase: true, ...extra });

  it('shows the exact price the DB sells at in the base currency', () => {
    expect(run(halfCent).finalPrice).toBe(0.23);
  });

  it('reads the snake_case final_price too', () => {
    const { finalPrice, ...rest } = halfCent;
    expect(run({ ...rest, final_price: 0.23 }).finalPrice).toBe(0.23);
  });

  it('computes from the stored base when the final price is missing or the currency is converted', () => {
    expect(run({ ...halfCent, finalPrice: undefined }).finalPrice).toBe(0.23 - 0.01); // JS float rounding fallback
    expect(run(halfCent, { selectedCurrencyId: 'eur' }).finalPrice).toBe(0.45); // 0.36 x 1.25
  });

  it('never uses the stored final price for the form (default)', () => {
    expect(run(halfCent, { useStoredBase: false }).finalPrice).toBe(1.25 * 5); // priced from the component, not the stored values
  });
});
