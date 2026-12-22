import { describe, it, expect } from 'vitest';
import { evaluateCartAvailability, AVAILABILITY } from '@/lib/cartAvailability';

const product = (id, extra = {}) => ({ id, is_active: true, ...extra });
const combo = (id, items, extra = {}) => ({ id, is_active: true, items, ...extra });

const snapshot = ({ products = [], combos = [], stock = {}, names = {}, switchedOff = {}, awaiting = [] } = {}) => ({
  products: new Map(products.map((p) => [p.id, p])),
  combos: new Map(combos.map((c) => [c.id, c])),
  stock: new Map(Object.entries(stock)),
  names: new Map(Object.entries(names)),
  switchedOff: new Map(Object.entries(switchedOff)),
  awaitingReactivation: new Set(awaiting)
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

  describe('combo switched off by the system because of its components', () => {
    const names = { p2: { name_es: 'Huevos', name_en: 'Eggs' } };

    it('still lists the components that caused it when the combo row is hidden from the visitor', () => {
      const result = evaluateCartAvailability(
        [comboLine('c1')],
        snapshot({ switchedOff: { c1: ['p2'] }, names })
      );
      expect(result.lines.get('c1')).toEqual({
        status: AVAILABILITY.UNAVAILABLE,
        components: [{ id: 'p2', status: 'inactive', name_es: 'Huevos', name_en: 'Eggs' }]
      });
      expect(result.blocking).toBe(true);
    });

    it('lists them too when the row is readable but inactive (admin view)', () => {
      const result = evaluateCartAvailability(
        [comboLine('c1')],
        snapshot({ combos: [combo('c1', [{ product_id: 'p2', quantity: 1 }], { is_active: false })], switchedOff: { c1: ['p2'] }, names })
      );
      expect(result.lines.get('c1').components).toEqual([{ id: 'p2', status: 'inactive', name_es: 'Huevos', name_en: 'Eggs' }]);
    });

    it('shows no list for a combo switched off by hand (the server reports no components for it)', () => {
      const result = evaluateCartAvailability([comboLine('c1')], snapshot({ names }));
      expect(result.lines.get('c1')).toEqual({ status: AVAILABILITY.UNAVAILABLE });
    });
  });

  describe('combo waiting only for the admin to reactivate it', () => {
    it('is unavailable but flagged: its products are back and the combo returns soon', () => {
      const result = evaluateCartAvailability([comboLine('c1')], snapshot({ awaiting: ['c1'] }));
      expect(result.lines.get('c1')).toEqual({ status: AVAILABILITY.UNAVAILABLE, pendingReactivation: true });
      expect(result.blocking).toBe(true);
      expect(result.unavailableIds).toEqual(['c1']);
    });

    it('names the components instead when some are still off (never both messages)', () => {
      const result = evaluateCartAvailability(
        [comboLine('c1')],
        snapshot({ awaiting: ['c1'], switchedOff: { c1: ['p2'] }, names: { p2: { name_es: 'Huevos', name_en: 'Eggs' } } })
      );
      const line = result.lines.get('c1');
      expect(line.pendingReactivation).toBeUndefined();
      expect(line.components).toHaveLength(1);
    });

    it('does not flag a combo switched off by hand, nor a plain product with the same id', () => {
      expect(evaluateCartAvailability([comboLine('c1')], snapshot()).lines.get('c1')).toEqual({ status: AVAILABILITY.UNAVAILABLE });
      expect(evaluateCartAvailability([productLine('c1')], snapshot({ awaiting: ['c1'] })).lines.get('c1')).toEqual({ status: AVAILABILITY.UNAVAILABLE });
    });
  });

  describe('component detail of a combo line', () => {
    const items = [{ product_id: 'p1', quantity: 2 }, { product_id: 'p2', quantity: 1 }, { product_id: 'p3', quantity: 1 }];
    const names = { p1: { name_es: 'Arroz', name_en: 'Rice' }, p2: { name_es: 'Huevos', name_en: 'Eggs' }, p3: { name_es: 'Aceite', name_en: 'Oil' } };

    it('lists exactly the inactive components of an unavailable combo, with their names', () => {
      const result = evaluateCartAvailability(
        [comboLine('c1')],
        snapshot({
          products: [product('p1'), product('p2', { is_active: false }), product('p3')],
          combos: [combo('c1', items)],
          stock: { p1: 9, p2: 9, p3: 9 },
          names
        })
      );
      expect(result.lines.get('c1').components).toEqual([
        { id: 'p2', status: 'inactive', name_es: 'Huevos', name_en: 'Eggs' }
      ]);
    });

    it('lists every failing component, and a component missing from the live catalog as missing', () => {
      const result = evaluateCartAvailability(
        [comboLine('c1')],
        snapshot({
          products: [product('p1', { is_active: false })],
          combos: [combo('c1', items)],
          stock: { p1: 9 },
          names
        })
      );
      expect(result.lines.get('c1').components.map((c) => [c.id, c.status])).toEqual([
        ['p1', 'inactive'], ['p2', 'missing'], ['p3', 'missing']
      ]);
    });

    it('leaves the name empty when it is not known instead of inventing one', () => {
      const result = evaluateCartAvailability(
        [comboLine('c1')],
        snapshot({ products: [product('p1'), product('p3')], combos: [combo('c1', items)], stock: { p1: 9, p3: 9 } })
      );
      expect(result.lines.get('c1').components).toEqual([{ id: 'p2', status: 'missing' }]);
    });

    it('lists the components that run short for an insufficient combo, with the units left and the units needed', () => {
      const result = evaluateCartAvailability(
        [comboLine('c1', 3)],
        snapshot({
          products: [product('p1'), product('p2'), product('p3')],
          combos: [combo('c1', items)],
          stock: { p1: 5, p2: 10, p3: 2 },
          names
        })
      );
      expect(result.lines.get('c1')).toMatchObject({ status: AVAILABILITY.INSUFFICIENT, available: 2 });
      expect(result.lines.get('c1').components).toEqual([
        { id: 'p1', status: 'insufficient', available: 5, needed: 6, name_es: 'Arroz', name_en: 'Rice' },
        { id: 'p3', status: 'insufficient', available: 2, needed: 3, name_es: 'Aceite', name_en: 'Oil' }
      ]);
    });

    it('counts a product bought alone toward the shortage of the component (shared demand)', () => {
      const result = evaluateCartAvailability(
        [productLine('p1', 3), comboLine('c1', 1)],
        snapshot({
          products: [product('p1'), product('p2'), product('p3')],
          combos: [combo('c1', items)],
          stock: { p1: 4, p2: 9, p3: 9 },
          names
        })
      );
      expect(result.lines.get('c1').components).toEqual([
        { id: 'p1', status: 'insufficient', available: 4, needed: 5, name_es: 'Arroz', name_en: 'Rice' }
      ]);
    });

    it('does not add components to a plain product line nor to an available line', () => {
      const result = evaluateCartAvailability(
        [productLine('gone'), productLine('p1')],
        snapshot({ products: [product('p1')], stock: { p1: 5 } })
      );
      expect(result.lines.get('gone').components).toBeUndefined();
      expect(result.lines.get('p1').components).toBeUndefined();
    });
  });
});
