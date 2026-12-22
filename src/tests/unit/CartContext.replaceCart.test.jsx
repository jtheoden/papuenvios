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

  it('applies several updates made in the same tick on top of each other (remove many, add many)', () => {
    const { result } = renderHook(() => useCart(), { wrapper });
    act(() => {
      result.current.addToCart({ id: 'a' });
      result.current.addToCart({ id: 'b' });
      result.current.addToCart({ id: 'c' });
    });
    expect(result.current.cart.map((i) => i.id)).toEqual(['a', 'b', 'c']);

    act(() => {
      result.current.removeFromCart('a');
      result.current.removeFromCart('c');
    });

    expect(result.current.cart.map((i) => i.id)).toEqual(['b']);
    expect(JSON.parse(window.localStorage.getItem('cart')).map((i) => i.id)).toEqual(['b']);
  });

  it('chains a quantity change and a removal made in the same tick', () => {
    const { result } = renderHook(() => useCart(), { wrapper });
    act(() => {
      result.current.addToCart({ id: 'a' });
      result.current.addToCart({ id: 'b' });
    });

    act(() => {
      result.current.updateCartQuantity('a', 5);
      result.current.removeFromCart('b');
    });

    expect(result.current.cart).toEqual([{ id: 'a', quantity: 5 }]);
  });
});
