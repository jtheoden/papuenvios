import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { CartProvider, useCart } from '@/contexts/CartContext';

const wrapper = ({ children }) => <CartProvider>{children}</CartProvider>;

describe('CartContext.replaceCart', () => {
  beforeEach(() => window.localStorage.clear());

  it('replaces the whole cart and persists it', () => {
    const { result } = renderHook(() => useCart(), { wrapper });
    act(() => result.current.addToCart({ id: 'p1', name: 'Old' }));

    act(() => result.current.replaceCart([{ id: 'p1', name: 'New', quantity: 3 }]));

    expect(result.current.cart).toEqual([{ id: 'p1', name: 'New', quantity: 3 }]);
    expect(JSON.parse(window.localStorage.getItem('cart'))).toEqual([{ id: 'p1', name: 'New', quantity: 3 }]);
  });

  it('keeps the existing operations working (add, update quantity, remove, clear)', () => {
    const { result } = renderHook(() => useCart(), { wrapper });
    act(() => result.current.addToCart({ id: 'p1' }));
    act(() => result.current.updateCartQuantity('p1', 4));
    expect(result.current.cart[0].quantity).toBe(4);
    act(() => result.current.removeFromCart('p1'));
    expect(result.current.cart).toEqual([]);
    act(() => result.current.addToCart({ id: 'p2' }));
    act(() => result.current.clearCart());
    expect(result.current.cart).toEqual([]);
  });
});
