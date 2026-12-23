/**
 * Combo prices follow their products: changing products.base_price moves base_total_price of every combo that
 * contains the product by (new - old) * quantity, so the combo's final_price (its own margin applied on top)
 * follows. A delta (not a recomputed sum) keeps any premium/discount a combo already has over its products.
 *
 * Migration under test: 20261223100000_combo_price_follows_products.sql
 * Not listed in `needs`: a missing migration fails loudly (red phase).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dbSuiteSkipReason, connectAdmin, connectAs, endAll } from './db';
import { loadActors, createTracker, seedProduct, seedCombo, seedOrder, cleanup } from './fixtures';

const MIGRATION = 'supabase/migrations/20261223100000_combo_price_follows_products.sql';
const ROLLBACK = 'supabase/rollbacks/20261223100000_combo_price_follows_products_down.sql';

const skipReason = await dbSuiteSkipReason({ tables: ['products', 'combo_products', 'combo_items', 'currencies'] });
const describeDb = skipReason ? describe.skip : describe;

describeDb('combo price follows products (local Postgres)', () => {
  let admin;
  let actors;
  const tracker = createTracker();
  const clients = [];
  const extraCurrencies = [];

  const product = async (price = 5) => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity: 5 });
    await admin.query('UPDATE public.products SET base_price = $2 WHERE id = $1', [productId, price]);
    return productId;
  };
  /** seedCombo stores base_total_price = 10; override it so the arithmetic in each test is explicit. */
  const combo = async (components, { base = 10, margin = 40, active = true } = {}) => {
    const id = await seedCombo(admin, tracker, components);
    await admin.query(
      'UPDATE public.combo_products SET base_total_price = $2, profit_margin = $3, is_active = $4 WHERE id = $1',
      [id, base, margin, active]
    );
    return id;
  };
  const setPrice = (productId, price) => admin.query('UPDATE public.products SET base_price = $2 WHERE id = $1', [productId, price]);
  const row = async (id) =>
    (await admin.query(
      'SELECT base_total_price::text AS base, final_price::text AS final, updated_at FROM public.combo_products WHERE id = $1',
      [id]
    )).rows[0];

  beforeAll(async () => {
    admin = await connectAdmin();
    actors = await loadActors(admin);
  });
  afterEach(async () => {
    await endAll(clients.splice(0));
    await cleanup(admin, tracker);
    if (extraCurrencies.length) {
      await admin.query('DELETE FROM public.currencies WHERE id = ANY($1)', [extraCurrencies.splice(0)]);
    }
  });
  afterAll(async () => {
    await admin.end();
  });

  describe('propagation', () => {
    it('moves the combo by the price difference times the quantity in the combo', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 3 }], { base: 10, margin: 0 });

      await setPrice(p, 7); // +2 x 3

      expect((await row(c)).base).toBe('16.00');
      expect((await row(c)).final).toBe('16.00');
    });

    it('lowers the combo when the product gets cheaper', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 2 }], { base: 20, margin: 0 });

      await setPrice(p, 4); // -1 x 2

      expect((await row(c)).base).toBe('18.00');
    });

    it('only moves by the changed product when the combo has several', async () => {
      const a = await product(5);
      const b = await product(3);
      const c = await combo([{ productId: a, quantity: 1 }, { productId: b, quantity: 4 }], { base: 17, margin: 0 });

      await setPrice(b, 4); // +1 x 4

      expect((await row(c)).base).toBe('21.00');
    });

    it('moves every combo that contains the product, each by its own quantity, and leaves the others alone', async () => {
      const p = await product(5);
      const other = await product(5);
      const x = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0 });
      const y = await combo([{ productId: p, quantity: 5 }], { base: 30, margin: 0 });
      const untouched = await combo([{ productId: other, quantity: 1 }], { base: 10, margin: 0 });

      await setPrice(p, 6); // +1

      expect((await row(x)).base).toBe('11.00');
      expect((await row(y)).base).toBe('35.00');
      expect((await row(untouched)).base).toBe('10.00');
    });

    it('applies the combo\'s own margin on top of the new total (final_price follows)', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 2 }], { base: 10, margin: 25 });

      await setPrice(p, 10); // +5 x 2 -> 20

      expect((await row(c)).base).toBe('20.00');
      expect((await row(c)).final).toBe('25.00'); // 20 * 1.25
    });

    it('keeps the premium a combo already has over the sum of its products', async () => {
      const p = await product(5);
      // components sum to 5 but the combo is stored at 10 (a 5 premium), as real catalog data had
      const c = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0 });

      await setPrice(p, 7); // +2

      expect((await row(c)).base).toBe('12.00'); // 10 + 2, not the recomputed sum (7)
    });

    it('also updates combos that are switched off, so a later reactivation is already right', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0, active: false });

      await setPrice(p, 6);

      expect((await row(c)).base).toBe('11.00');
    });

    it('is symmetric: moving the price and putting it back restores the combo exactly', async () => {
      const p = await product(5.35);
      const c = await combo([{ productId: p, quantity: 3 }], { base: 33.33, margin: 40 });
      const before = await row(c);

      await setPrice(p, 9.99);
      await setPrice(p, 5.35);

      const after = await row(c);
      expect(after.base).toBe(before.base);
      expect(after.final).toBe(before.final);
    });

    it('never goes below zero (base_total_price must stay >= 0)', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 3 }], { base: 10, margin: 0 });

      await setPrice(p, 0); // -5 x 3 = -15 -> floor

      expect((await row(c)).base).toBe('0.00');
    });

    it('works when an admin session (RLS) edits the product', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 2 }], { base: 10, margin: 0 });
      const asAdmin = await connectAs(actors.adminId);
      clients.push(asAdmin);

      await asAdmin.query('UPDATE public.products SET base_price = 8 WHERE id = $1', [p]);

      expect((await row(c)).base).toBe('16.00'); // +3 x 2
    });
  });

  describe('when nothing should move', () => {
    it('ignores updates that do not change base_price (and does not touch updated_at)', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0 });
      const before = await row(c);

      await admin.query('UPDATE public.products SET name_es = $2 WHERE id = $1', [p, 'Otro nombre']);
      await setPrice(p, 5); // same value

      const after = await row(c);
      expect(after.base).toBe(before.base);
      expect(after.updated_at.getTime()).toBe(before.updated_at.getTime());
    });

    it('does not propagate a change of base currency (a delta across currencies is meaningless)', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0 });
      const code = `T${randomUUID().slice(0, 5)}`.toUpperCase();
      const created = await admin.query(
        `INSERT INTO public.currencies (code, name_es, name_en, symbol) VALUES ($1, $1, $1, '#') RETURNING id`,
        [code]
      );
      extraCurrencies.push(created.rows[0].id);

      await admin.query('UPDATE public.products SET base_price = 50, base_currency_id = $2 WHERE id = $1', [p, created.rows[0].id]);

      expect((await row(c)).base).toBe('10.00');
    });

    it('leaves the combos to the catalog reprice while it runs (app.catalog_reprice = on): no double adjustment', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0 });

      await admin.query('BEGIN');
      try {
        await admin.query(`SELECT set_config('app.catalog_reprice', 'on', true)`);
        await admin.query('UPDATE public.products SET base_price = 9 WHERE id = $1', [p]);
        await admin.query('COMMIT');
      } catch (error) {
        await admin.query('ROLLBACK');
        throw error;
      }
      expect((await row(c)).base).toBe('10.00');

      await setPrice(p, 10); // outside the reprice it propagates again: +1
      expect((await row(c)).base).toBe('11.00');
    });

    it('does not change orders already placed (order_items keep the price paid)', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0 });
      const orderId = await seedOrder(admin, actors, tracker, [{ type: 'combo', id: c, quantity: 1 }]);
      const lines = () => admin.query('SELECT unit_price::text AS u, total_price::text AS t FROM public.order_items WHERE order_id = $1', [orderId]);
      const before = (await lines()).rows;
      expect(before.length).toBeGreaterThan(0);

      await setPrice(p, 20);

      expect((await lines()).rows).toEqual(before);
    });
  });

  describe('concurrency', () => {
    it('two products of the same combo changed at the same time both land (row lock + additive delta)', async () => {
      const a = await product(5);
      const b = await product(5);
      const c = await combo([{ productId: a, quantity: 1 }, { productId: b, quantity: 2 }], { base: 100, margin: 0 });
      const first = await connectAdmin();
      const second = await connectAdmin();
      clients.push(first, second);

      await first.query('BEGIN');
      await first.query('UPDATE public.products SET base_price = 6 WHERE id = $1', [a]); // +1 x 1, holds the combo lock
      let secondDone = false;
      const pending = second.query('UPDATE public.products SET base_price = 8 WHERE id = $1', [b]).then(() => { secondDone = true; }); // +3 x 2
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(secondDone).toBe(false); // waiting for the combo row, not racing it
      await first.query('COMMIT');
      await pending;

      expect((await row(c)).base).toBe('107.00'); // 100 + 1 + 6
    });

    it('opposite lock order across two combos does not deadlock', async () => {
      const a = await product(5);
      const b = await product(5);
      const both = [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }];
      const x = await combo(both, { base: 10, margin: 0 });
      const y = await combo(both, { base: 10, margin: 0 });
      const one = await connectAdmin();
      const two = await connectAdmin();
      clients.push(one, two);

      const results = await Promise.allSettled([
        one.query('UPDATE public.products SET base_price = 6 WHERE id = $1', [a]),
        two.query('UPDATE public.products SET base_price = 7 WHERE id = $1', [b])
      ]);

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect((await row(x)).base).toBe('13.00'); // +1 +2
      expect((await row(y)).base).toBe('13.00');
    });
  });

  describe('hardening and rollback', () => {
    it('the trigger function cannot be called by the API roles', async () => {
      const { rows } = await admin.query(`
        SELECT has_function_privilege('anon', 'public.trg_sync_combo_price_on_product_price()', 'EXECUTE') AS anon,
               has_function_privilege('authenticated', 'public.trg_sync_combo_price_on_product_price()', 'EXECUTE') AS auth`);
      expect(rows[0]).toEqual({ anon: false, auth: false });
    });

    it('the rollback stops the propagation and the migration restores it', async () => {
      const p = await product(5);
      const c = await combo([{ productId: p, quantity: 1 }], { base: 10, margin: 0 });
      try {
        await admin.query(readFileSync(ROLLBACK, 'utf8'));
        await setPrice(p, 6);
        expect((await row(c)).base).toBe('10.00');
      } finally {
        await admin.query(readFileSync(MIGRATION, 'utf8'));
      }
      await setPrice(p, 7); // +1 again
      expect((await row(c)).base).toBe('11.00');
    });
  });
});
