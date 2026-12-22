import React, { createContext, useContext } from 'react';

const CartContext = createContext();

const useLocalStorage = (key, initialValue) => {
  const [storedValue, setStoredValue] = React.useState(() => {
    try {
      const item = window.localStorage.getItem(key);
      return item ? JSON.parse(item) : initialValue;
    } catch (error) {
      return initialValue;
    }
  });

  // The updater runs on React's latest state, so several calls in the same tick chain on each other
  // (reading the render-time value made the last call win and drop the others).
  const setValue = (value) => {
    setStoredValue((previous) => {
      const valueToStore = value instanceof Function ? value(previous) : value;
      try {
        window.localStorage.setItem(key, JSON.stringify(valueToStore));
      } catch (error) {
        // Storage can be full or blocked: the in-memory cart still works.
      }
      return valueToStore;
    });
  };

  return [storedValue, setValue];
};

/**
 * CartContext
 * Manages shopping cart state stored in localStorage
 * Separated from BusinessContext for better performance
 *
 * Only re-renders components that depend on cart data
 */
export const CartProvider = ({ children }) => {
  const [cart, setCart] = useLocalStorage('cart', []);

  const addToCart = (product) => {
    setCart(prev => {
      const existingItem = prev.find(item => item.id === product.id);
      if (existingItem) {
        return prev.map(item =>
          item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, { ...product, quantity: 1 }];
    });
  };

  const removeFromCart = (productId) => {
    setCart(prev => prev.filter(item => item.id !== productId));
  };

  const updateCartQuantity = (productId, quantity) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setCart(prev =>
      prev.map(item =>
        item.id === productId ? { ...item, quantity } : item
      )
    );
  };

  const clearCart = () => setCart([]);

  // Whole-cart swap used by the catalog sync (price refresh); callers pass an already-built array.
  const replaceCart = (nextCart) => setCart(nextCart);

  const value = {
    cart,
    addToCart,
    removeFromCart,
    updateCartQuantity,
    clearCart,
    replaceCart
  };

  return (
    <CartContext.Provider value={value}>
      {children}
    </CartContext.Provider>
  );
};

export const useCart = () => {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
};
