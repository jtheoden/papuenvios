import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const fetchCartSnapshot = vi.fn();
vi.mock('@/lib/cartAvailabilityService', () => ({ fetchCartSnapshot: (...args) => fetchCartSnapshot(...args) }));

import { useCartAvailability } from '@/hooks/useCartAvailability';

const snapshotFor = (ids, { active = true, stock = 5 } = {}) => ({
  products: new Map(ids.map((id) => [id, { id, is_active: active }])),
  combos: new Map(),
  stock: new Map(ids.map((id) => [id, stock])),
  requestedIds: new Set(ids)
});

const line = (id, quantity = 1) => ({ id, quantity });

describe('useCartAvailability', () => {
  beforeEach(() => {
    fetchCartSnapshot.mockReset();
  });

  it('exposes no verdict while the first read is pending, so a new line never flashes as unavailable', async () => {
    let release;
    fetchCartSnapshot.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    const { result } = renderHook(() => useCartAvailability([line('p1')]));

    expect(result.current.status).toBe('loading');
    expect(result.current.result).toBeNull();

    await act(async () => release(snapshotFor(['p1'])));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.result.blocking).toBe(false);
  });

  it('flags an item the live read does not return', async () => {
    fetchCartSnapshot.mockResolvedValue({ products: new Map(), combos: new Map(), stock: new Map(), requestedIds: new Set(['p1']) });
    const { result } = renderHook(() => useCartAvailability([line('p1')]));

    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.result.unavailableIds).toEqual(['p1']);
  });

  it('re-reads when a line is added but only re-evaluates (no request) when a quantity changes', async () => {
    fetchCartSnapshot.mockImplementation(async (cart) => snapshotFor(cart.map((i) => i.id)));
    const { result, rerender } = renderHook(({ cart }) => useCartAvailability(cart), { initialProps: { cart: [line('p1', 1)] } });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(fetchCartSnapshot).toHaveBeenCalledTimes(1);

    rerender({ cart: [line('p1', 9)] });
    await waitFor(() => expect(result.current.result.insufficientIds).toEqual(['p1']));
    expect(fetchCartSnapshot).toHaveBeenCalledTimes(1);

    rerender({ cart: [line('p1', 1), line('p2', 1)] });
    await waitFor(() => expect(fetchCartSnapshot).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.result.lines.get('p2').status).toBe('ok'));
  });

  it('fails open on a read error: status error, no verdict, nothing blocks', async () => {
    fetchCartSnapshot.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useCartAvailability([line('p1')]));

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.result).toBeNull();
  });

  it('recheck() reads again and returns the fresh verdict for the current cart', async () => {
    fetchCartSnapshot.mockResolvedValueOnce(snapshotFor(['p1'], { active: true }));
    const { result } = renderHook(() => useCartAvailability([line('p1')]));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    fetchCartSnapshot.mockResolvedValueOnce(snapshotFor(['p1'], { active: false }));
    let fresh;
    await act(async () => { fresh = await result.current.recheck(); });

    expect(fresh.result.unavailableIds).toEqual(['p1']);
    expect(result.current.result.unavailableIds).toEqual(['p1']);
  });

  it('recheck() resolves to null on a read error instead of throwing', async () => {
    fetchCartSnapshot.mockResolvedValueOnce(snapshotFor(['p1']));
    const { result } = renderHook(() => useCartAvailability([line('p1')]));
    await waitFor(() => expect(result.current.status).toBe('ready'));

    fetchCartSnapshot.mockRejectedValueOnce(new Error('network'));
    let fresh;
    await act(async () => { fresh = await result.current.recheck(); });
    expect(fresh).toBeNull();
  });
});
