import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = { tables: {}, calls: [] };

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table) => {
      const call = { table, filters: [] };
      state.calls.push(call);
      const builder = {
        select: (columns) => { call.columns = columns; return builder; },
        in: (column, values) => { call.filters.push(['in', column, values]); return builder; },
        eq: (column, value) => { call.filters.push(['eq', column, value]); return builder; },
        then: (resolve, reject) => Promise.resolve(state.tables[table] ?? { data: [], error: null }).then(resolve, reject)
      };
      return builder;
    }
  }
}));

import { fetchCartSnapshot } from '@/lib/cartAvailabilityService';

const productLine = (id) => ({ id, quantity: 1 });
const comboLine = (id) => ({ id, quantity: 1, products: ['x'], type: 'combo' });
const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const yesterday = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);

describe('fetchCartSnapshot', () => {
  beforeEach(() => {
    state.tables = {};
    state.calls = [];
  });

  it('reads products, combo components and active inventory for exactly the ids in the cart', async () => {
    state.tables = {
      combo_products: { data: [{ id: 'c1', is_active: true, final_price: 20, combo_items: [{ product_id: 'p2', quantity: 2 }] }], error: null },
      products: { data: [{ id: 'p1', is_active: true, final_price: 5 }, { id: 'p2', is_active: true, final_price: 3 }], error: null },
      inventory: { data: [], error: null }
    };

    const snapshot = await fetchCartSnapshot([productLine('p1'), comboLine('c1')]);

    const products = state.calls.find((c) => c.table === 'products');
    expect(products.filters).toContainEqual(['in', 'id', expect.arrayContaining(['p1', 'p2'])]);
    const inventory = state.calls.find((c) => c.table === 'inventory');
    expect(inventory.filters).toContainEqual(['eq', 'is_active', true]);
    expect(inventory.filters).toContainEqual(['in', 'product_id', expect.arrayContaining(['p1', 'p2'])]);
    expect(snapshot.combos.get('c1').items).toEqual([{ product_id: 'p2', quantity: 2 }]);
    expect([...snapshot.requestedIds].sort()).toEqual(['c1', 'p1']);
  });

  it('sums the available units of every active batch and ignores expired batches', async () => {
    state.tables = {
      products: { data: [{ id: 'p1', is_active: true }], error: null },
      inventory: {
        data: [
          { product_id: 'p1', available_quantity: 3, expiry_date: null },
          { product_id: 'p1', available_quantity: 4, expiry_date: tomorrow() },
          { product_id: 'p1', available_quantity: 9, expiry_date: yesterday() }
        ],
        error: null
      }
    };

    const snapshot = await fetchCartSnapshot([productLine('p1')]);

    expect(snapshot.stock.get('p1')).toBe(7);
  });

  it('does not query combos when the cart has none, and returns an empty snapshot for an empty cart without any request', async () => {
    state.tables = { products: { data: [], error: null } };
    await fetchCartSnapshot([productLine('p1')]);
    expect(state.calls.some((c) => c.table === 'combo_products')).toBe(false);

    state.calls = [];
    const empty = await fetchCartSnapshot([]);
    expect(state.calls).toEqual([]);
    expect(empty.products.size).toBe(0);
  });

  it('throws when a read fails, so the caller can fail open instead of blocking the customer on a network error', async () => {
    state.tables = { products: { data: null, error: { message: 'boom', code: '500' } } };
    await expect(fetchCartSnapshot([productLine('p1')])).rejects.toBeTruthy();
  });
});
