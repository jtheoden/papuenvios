import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ result: { data: [], error: null }, table: null, eq: null }));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table) => {
      state.table = table;
      return { select: () => ({ eq: (col, val) => { state.eq = [col, val]; return Promise.resolve(state.result); } }) };
    }
  }
}));
vi.mock('@/lib/errorHandler', async (orig) => ({ ...(await orig()), logError: vi.fn(), parseSupabaseError: (e) => e }));

import { countCombosContainingProduct } from '@/lib/productService';

describe('countCombosContainingProduct', () => {
  beforeEach(() => { state.result = { data: [], error: null }; });

  it('counts distinct combos (a product listed twice in one combo counts once)', async () => {
    state.result = { data: [{ combo_id: 'c1' }, { combo_id: 'c1' }, { combo_id: 'c2' }], error: null };
    expect(await countCombosContainingProduct('p1')).toBe(2);
    expect(state.table).toBe('combo_items');
    expect(state.eq).toEqual(['product_id', 'p1']);
  });

  it('is 0 when no combo contains the product', async () => {
    expect(await countCombosContainingProduct('p1')).toBe(0);
  });

  it('is 0 (and never throws) when the query fails', async () => {
    state.result = { data: null, error: { message: 'boom' } };
    expect(await countCombosContainingProduct('p1')).toBe(0);
  });
});
