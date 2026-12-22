import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { fetchCartSnapshot } from '@/lib/cartAvailabilityService';
import { evaluateCartAvailability } from '@/lib/cartAvailability';

const covers = (snapshot, cart) => Boolean(snapshot) && cart.every((item) => snapshot.requestedIds.has(item.id));

/**
 * Keeps the cart judged against the LIVE catalog.
 * - Reads again when a line is added or removed, when the tab becomes visible again and on recheck().
 * - A quantity change only re-evaluates the snapshot already held (no request).
 * - No verdict (result null) until the snapshot covers every line, so a line just added never flashes as unavailable.
 * - Fails open: a read error leaves status 'error' and no verdict. The server still refuses what cannot be sold.
 *
 * @param {Array<object>} cart
 * @returns {{status: 'idle'|'loading'|'ready'|'error', result: object|null, snapshot: object|null, recheck: () => Promise<{snapshot: object, result: object}|null>}}
 */
export const useCartAvailability = (cart) => {
  const [snapshot, setSnapshot] = useState(null);
  const [failed, setFailed] = useState(false);
  const cartRef = useRef(cart);
  cartRef.current = cart;
  const latestRequest = useRef(0);

  const lineKey = (cart || []).map((item) => item.id).join('|');

  const recheck = useCallback(async () => {
    const current = cartRef.current || [];
    const requestId = ++latestRequest.current;
    try {
      const fresh = await fetchCartSnapshot(current);
      if (requestId === latestRequest.current) {
        setSnapshot(fresh);
        setFailed(false);
      }
      return { snapshot: fresh, result: evaluateCartAvailability(cartRef.current || [], fresh) };
    } catch {
      if (requestId === latestRequest.current) setFailed(true);
      return null;
    }
  }, []);

  useEffect(() => {
    if (!lineKey) return;
    recheck();
  }, [lineKey, recheck]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && (cartRef.current || []).length > 0) recheck();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [recheck]);

  const result = useMemo(
    () => (covers(snapshot, cart || []) && (cart || []).length > 0 ? evaluateCartAvailability(cart, snapshot) : null),
    [cart, snapshot]
  );

  let status = 'idle';
  if (lineKey) status = result ? 'ready' : failed ? 'error' : 'loading';
  return { status, result, snapshot, recheck };
};
