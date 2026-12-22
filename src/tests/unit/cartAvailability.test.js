import { describe, it, expect } from 'vitest';
import { evaluateCartAvailability, AVAILABILITY } from '@/lib/cartAvailability';

const product = (id, extra = {}) => ({ id, is_active: true, ...extra });
const combo = (id, items, extra = {}) => ({ id, is_active: true, items, ...extra });

const snapshot = ({ products = [], combos = [], stock = {} } = {}) => ({
  products: new Map(products.map((p) => [p.id, p])),
  combos: new Map(combos.map((c) => [c.id, c])),
  stock: new Map(Object.entries(stock))
});

const productLine = (id, quantity = 1) => ({ id, quantity, name: id });
const comboLine = (id, quantity = 1) => ({ id, quantity, name: id, products: ['x'], type: 'combo' });

const statusOf = (result, id) => result.lines.get(id)?.status;

describe('evaluateCartAvailability', () => {
  it('marks a product that is active and in stock as ok and does not block', () => {
    const result = evaluateCartAvailability(
      [productLine('p1', 2)],
      snapshot({ products: [product('p1')], stock: { p1: 5 } })
    );
    expect(statusOf(result, 'p1')).toBe(AVAILABILITY.OK);
    expect(result.blocking).toBe(false);
  });

  it('marks a product missing from the live catalog as unavailable (deleted, or hidden because it is inactive)', () => {
    const result = evaluateCartAvailability([productLine('gone')], snapshot());
    expect(statusOf(result, 'gone')).toBe(AVAILABILITY.UNAVAILABLE);
    expect(result.unavailableIds).toEqual(['gone']);
    expect(result.blocking).toBe(true);
  });

  it('marks an inactive product as unavailable even when its batch still has stock (admin view returns inactive rows)', () => {
    const result = evaluateCartAvailability(
      [productLine('p1')],
      snapshot({ products: [product('p1', { is_active: false })], stock: { p1: 9 } })
    );
    expect(statusOf(result, 'p1')).toBe(AVAILABILITY.UNAVAILABLE);
  });

  it('reports insufficient stock with the units that are left', () => {
    const result = evaluateCartAvailability(
      [productLine('p1', 4)],
      snapshot({ products: [product('p1')], stock: { p1: 3 } })
    );
    expect(result.lines.get('p1')).toMatchObject({ status: AVAILABILITY.INSUFFICIENT, available: 3 });
    expect(result.insufficientIds).toEqual(['p1']);
    expect(result.blocking).toBe(true);
  });

  it('treats a product with no inventory row as zero stock', () => {
    const result = evaluateCartAvailability([productLine('p1')], snapshot({ products: [product('p1')] }));
    expect(result.lines.get('p1')).toMatchObject({ status: AVAILABILITY.INSUFFICIENT, available: 0 });
  });

  it('marks an inactive or missing combo as unavailable', () => {
    const items = [{ product_id: 'p1', quantity: 1 }];
    const inactive = evaluateCartAvailability(
      [comboLine('c1')],
      snapshot({ products: [product('p1')], combos: [combo('c1', items, { is_active: false })], stock: { p1: 9 } })
    );
    expect(statusOf(inactive, 'c1')).toBe(AVAILABILITY.UNAVAILABLE);
    expect(statusOf(evaluateCartAvailability([comboLine('c1')], snapshot()), 'c1')).toBe(AVAILABILITY.UNAVAILABLE);
  });

  it('marks an active combo as unavailable when one of its components is inactive or missing', () => {
    const items = [{ product_id: 'p1', quantity: 1 }, { product_id: 'p2', quantity: 1 }];
    const inactiveComponent = evaluateCartAvailability(
      [comboLine('c1')],
      snapshot({
        products: [product('p1'), product('p2', { is_active: false })],
        combos: [combo('c1', items)],
        stock: { p1: 9, p2: 9 }
      })
    );
    expect(statusOf(inactiveComponent, 'c1')).toBe(AVAILABILITY.UNAVAILABLE);

    const missingComponent = evaluateCartAvailability(
      [comboLine('c1')],
      snapshot({ products: [product('p1')], combos: [combo('c1', items)], stock: { p1: 9 } })
    );
    expect(statusOf(missingComponent, 'c1')).toBe(AVAILABILITY.UNAVAILABLE);
  });

  it('limits a combo by its scarcest component (floor of stock / units per combo)', () => {
    const items = [{ product_id: 'p1', quantity: 2 }, { product_id: 'p2', quantity: 1 }];
    const result = evaluateCartAvailability(
      [comboLine('c1', 3)],
      snapshot({ products: [product('p1'), product('p2')], combos: [combo('c1', items)], stock: { p1: 5, p2: 10 } })
    );
    expect(result.lines.get('c1')).toMatchObject({ status: AVAILABILITY.INSUFFICIENT, available: 2 });
  });

  it('adds up the demand of a product bought alone and inside a combo (the server reserves the sum)', () => {
    const items = [{ product_id: 'p1', quantity: 2 }];
    const result = evaluateCartAvailability(
      [productLine('p1', 3), comboLine('c1', 1)],
      snapshot({ products: [product('p1')], combos: [combo('c1', items)], stock: { p1: 4 } })
    );
    expect(statusOf(result, 'p1')).toBe(AVAILABILITY.INSUFFICIENT);
    expect(statusOf(result, 'c1')).toBe(AVAILABILITY.INSUFFICIENT);
  });

  it('does not block an empty cart and ignores lines it cannot classify without crashing', () => {
    expect(evaluateCartAvailability([], snapshot()).blocking).toBe(false);
    expect(() => evaluateCartAvailability([{ id: 'x' }], snapshot())).not.toThrow();
  });
});
