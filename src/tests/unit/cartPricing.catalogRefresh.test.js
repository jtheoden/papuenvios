import { describe, it, expect } from 'vitest';
import { getCartItemUnitPrice, refreshCartFromCatalog } from '@/lib/cartPricing';

// A cart item is a copy of the catalog row taken when it was added. After a repricing the copy is stale, so the
// checkout compares every line with the live catalog price and refreshes the ones that moved.
const priceItem = (item) => getCartItemUnitPrice(item, { baseCurrencyId: 'usd', convertAmount: (a) => a });
const live = (products = [], combos = []) => ({
  products: new Map(products.map((p) => [p.id, p])),
  combos: new Map(combos.map((c) => [c.id, c]))
});

describe('refreshCartFromCatalog', () => {
  it('refreshes a product whose catalog price moved and reports it', () => {
    const cart = [{ id: 'p1', quantity: 2, base_currency_id: 'usd', final_price: '10.00' }];
    const result = refreshCartFromCatalog(cart, live([{ id: 'p1', base_currency_id: 'usd', final_price: '9.50' }]), priceItem);
    expect(result.changedIds).toEqual(['p1']);
    expect(result.cart[0]).toMatchObject({ id: 'p1', quantity: 2, final_price: '9.50' });
    expect(priceItem(result.cart[0])).toBe(9.5);
  });

  it('drops the add-time snapshot so a stale displayed_price cannot win over the catalog', () => {
    const cart = [{
      id: 'p1', quantity: 1, base_currency_id: 'usd', final_price: '10',
      displayed_price: '10', displayed_currency_id: 'usd', calculated_price_usd: '10'
    }];
    expect(priceItem(cart[0])).toBe(10);
    const result = refreshCartFromCatalog(cart, live([{ id: 'p1', base_currency_id: 'usd', final_price: '8.25' }]), priceItem);
    expect(result.cart[0].displayed_price).toBeUndefined();
    expect(result.cart[0].displayed_currency_id).toBeUndefined();
    expect(result.cart[0].calculated_price_usd).toBeUndefined();
    expect(priceItem(result.cart[0])).toBe(8.25);
  });

  it('refreshes a combo from its live final_price', () => {
    const cart = [{ id: 'c1', quantity: 1, products: [{ id: 'p1' }], finalPrice: 100 }];
    const result = refreshCartFromCatalog(cart, live([], [{ id: 'c1', final_price: '88.89' }]), priceItem);
    expect(result.changedIds).toEqual(['c1']);
    expect(priceItem(result.cart[0])).toBe(88.89);
  });

  it('keeps the very same item object and reports nothing when the price did not move', () => {
    const cart = [{ id: 'p1', quantity: 1, base_currency_id: 'usd', final_price: '10', displayed_price: '10', displayed_currency_id: 'usd' }];
    const result = refreshCartFromCatalog(cart, live([{ id: 'p1', base_currency_id: 'usd', final_price: '10.00' }]), priceItem);
    expect(result.changedIds).toEqual([]);
    expect(result.cart[0]).toBe(cart[0]);
  });

  it('leaves an item missing from the live catalog untouched and lists it', () => {
    const cart = [{ id: 'gone', quantity: 1, base_currency_id: 'usd', final_price: '5' }];
    const result = refreshCartFromCatalog(cart, live(), priceItem);
    expect(result.changedIds).toEqual([]);
    expect(result.missingIds).toEqual(['gone']);
    expect(result.cart[0]).toBe(cart[0]);
  });

  it('ignores a live row without a usable price (fail closed elsewhere, never overwrite with garbage)', () => {
    const cart = [{ id: 'p1', quantity: 1, base_currency_id: 'usd', final_price: '10' }];
    const result = refreshCartFromCatalog(cart, live([{ id: 'p1', base_currency_id: 'usd', final_price: null }]), priceItem);
    expect(result.changedIds).toEqual([]);
    expect(result.cart[0]).toBe(cart[0]);
  });

  it('keeps quantities and order of the remaining lines', () => {
    const cart = [
      { id: 'a', quantity: 3, base_currency_id: 'usd', final_price: '1' },
      { id: 'b', quantity: 4, base_currency_id: 'usd', final_price: '2' }
    ];
    const result = refreshCartFromCatalog(cart, live([
      { id: 'a', base_currency_id: 'usd', final_price: '1' },
      { id: 'b', base_currency_id: 'usd', final_price: '2.5' }
    ]), priceItem);
    expect(result.cart.map((i) => [i.id, i.quantity])).toEqual([['a', 3], ['b', 4]]);
    expect(result.changedIds).toEqual(['b']);
  });
});
