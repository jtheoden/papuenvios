/**
 * Client contract of the combo auto-deactivation feature:
 * - listComboReactivationCandidates / reactivateCombos call the admin RPCs and surface errors,
 * - reactivateCombos is registered in catalogCache.invalidation.test.js (the storefront must see the combos again),
 * - countCombosDeactivatedByProduct is informational: it counts, and returns 0 instead of throwing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const rpcMock = vi.fn();
const fromMock = vi.fn();

vi.mock('@/lib/supabase', () => ({ supabase: { rpc: (...a) => rpcMock(...a), from: (...a) => fromMock(...a) } }));
vi.mock('@/lib/activityLogger', () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));

import { listComboReactivationCandidates, reactivateCombos } from '@/lib/comboService';
import { countCombosDeactivatedByProduct } from '@/lib/productService';

const countChain = (result) => {
  const c = { select: vi.fn(() => c), eq: vi.fn(async () => result) };
  return c;
};

describe('combo reactivation service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists the candidates through the admin RPC', async () => {
    rpcMock.mockResolvedValue({ data: [{ combo_id: 'x' }], error: null });

    await expect(listComboReactivationCandidates()).resolves.toEqual([{ combo_id: 'x' }]);
    expect(rpcMock).toHaveBeenCalledWith('list_combo_reactivation_candidates');
  });

  it('returns an empty list when the RPC returns nothing, and throws when it fails', async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    await expect(listComboReactivationCandidates()).resolves.toEqual([]);

    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'forbidden: admin only', code: '42501' } });
    await expect(listComboReactivationCandidates()).rejects.toBeTruthy();
  });

  it('reactivates through the RPC with the ids and returns one row per combo', async () => {
    rpcMock.mockResolvedValue({ data: [{ combo_id: 'x', reactivated: true, reason: null }], error: null });

    await expect(reactivateCombos(['x', 'y'])).resolves.toEqual([{ combo_id: 'x', reactivated: true, reason: null }]);
    expect(rpcMock).toHaveBeenCalledWith('reactivate_combos', { p_combo_ids: ['x', 'y'] });
  });

  it('surfaces the error when the reactivation fails', async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: 'too_many_combos', code: '22023' } });

    await expect(reactivateCombos(['x'])).rejects.toBeTruthy();
  });

  it('counts the combos the system switched off because of a product', async () => {
    const chain = countChain({ count: 3, error: null });
    fromMock.mockReturnValue(chain);

    await expect(countCombosDeactivatedByProduct('p1')).resolves.toBe(3);
    expect(fromMock).toHaveBeenCalledWith('combo_products');
    expect(chain.select).toHaveBeenCalledWith('id', { count: 'exact', head: true });
    expect(chain.eq).toHaveBeenCalledWith('auto_deactivated_by_product_id', 'p1');
  });

  it('returns 0 instead of throwing when the count cannot be read', async () => {
    fromMock.mockReturnValue(countChain({ count: null, error: { message: 'boom' } }));
    await expect(countCombosDeactivatedByProduct('p1')).resolves.toBe(0);
  });
});
