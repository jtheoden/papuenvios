/**
 * getAllExchangeRates flags the rows the database derives (exchange_rates.is_derived) so Settings can tell them from
 * the owner's. The flag is read in a SEPARATE, fail-soft query: until the migration is applied the column does not
 * exist, and the rates list must keep loading.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ derived: { data: [], error: null }, rates: [], calls: [] }));

vi.mock('@/lib/supabase', () => {
  const makeChain = () => {
    const chain = { columns: null, filters: [] };
    chain.select = (columns) => {
      chain.columns = columns;
      return chain;
    };
    chain.eq = (column, value) => {
      chain.filters.push([column, value]);
      return chain;
    };
    chain.order = () => chain;
    chain.then = (resolve, reject) => {
      const isDerivedRead = chain.filters.some(([column]) => column === 'is_derived');
      db.calls.push(isDerivedRead ? 'derived' : 'rates');
      const result = isDerivedRead ? db.derived : { data: db.rates, error: null };
      return Promise.resolve(result).then(resolve, reject);
    };
    return chain;
  };
  return { supabase: { from: () => makeChain() } };
});

import { getAllExchangeRates } from '@/lib/currencyService';

beforeEach(() => {
  db.derived = { data: [], error: null };
  db.rates = [{ id: 'r1', rate: 1.08 }, { id: 'r2', rate: 120 }];
  db.calls = [];
});

describe('getAllExchangeRates derived flag', () => {
  it('marks the rows the database derived, and only those', async () => {
    db.derived = { data: [{ id: 'r1' }], error: null };

    const rows = await getAllExchangeRates();

    expect(rows.find((r) => r.id === 'r1').is_derived).toBe(true);
    expect(rows.find((r) => r.id === 'r2').is_derived).toBeFalsy();
  });

  it('keeps loading the rates when the column does not exist yet (migration not applied)', async () => {
    db.derived = { data: null, error: { code: '42703', message: 'column exchange_rates.is_derived does not exist' } };

    const rows = await getAllExchangeRates();

    expect(rows.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(rows.every((r) => !r.is_derived)).toBe(true);
  });

  // Swallowing every error hid real outages: the derived pairs lost their label and offered "Deactivate".
  it('does not hide a real failure of the derived read (only a missing column is tolerated)', async () => {
    db.derived = { data: null, error: { code: '42501', message: 'permission denied for table exchange_rates' } };

    await expect(getAllExchangeRates()).rejects.toBeTruthy();
  });
});
