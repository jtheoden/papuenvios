/**
 * Combo auto-deactivation: deactivating a product switches off every ACTIVE combo that contains it and marks
 * those combos as "switched off by the system". The admin can later list the marked combos whose components are
 * ALL available again and reactivate them. Combos the admin switched off by hand are never touched or offered.
 *
 * Migration under test: 20261222140000_combo_auto_deactivation.sql
 * Not listed in `needs`: a missing migration fails loudly (red phase).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dbSuiteSkipReason, connectAdmin, connectAs, connectAnon, endAll } from './db';
import { loadActors, createTracker, seedProduct, seedCombo, seedBatch, cleanup } from './fixtures';

const MIGRATION = 'supabase/migrations/20261222140000_combo_auto_deactivation.sql';
const ROLLBACK = 'supabase/rollbacks/20261222140000_combo_auto_deactivation_down.sql';

const skipReason = await dbSuiteSkipReason({ tables: ['products', 'combo_products', 'combo_items', 'inventory'] });
const describeDb = skipReason ? describe.skip : describe;

describeDb('combo auto-deactivation (local Postgres)', () => {
  let admin;
  let actors;
  const tracker = createTracker();
  const clients = [];

  const asAdmin = async () => {
    const c = await connectAs(actors.adminId);
    clients.push(c);
    return c;
  };
  const product = async (quantity = 5, name = 'Producto') => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity });
    await admin.query('UPDATE public.products SET name_es = $2, name_en = $2 WHERE id = $1', [productId, name]);
    return productId;
  };
  const comboRow = async (id) =>
    (await admin.query(
      'SELECT is_active, auto_deactivated_by_product_id AS by_product, auto_deactivated_at FROM public.combo_products WHERE id = $1',
      [id]
    )).rows[0];
  const deactivate = (productId) => admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [productId]);
  const reactivate = (productId) => admin.query('UPDATE public.products SET is_active = true WHERE id = $1', [productId]);
  const candidates = async (client) => (await client.query('SELECT * FROM public.list_combo_reactivation_candidates()')).rows;

  beforeAll(async () => {
    admin = await connectAdmin();
    actors = await loadActors(admin);
  });
  afterEach(async () => {
    await endAll(clients.splice(0));
    await cleanup(admin, tracker);
  });
  afterAll(async () => {
    await admin.end();
  });

  describe('switching combos off', () => {
    it('switches off every active combo that contains the product, and marks them with that product', async () => {
      const p3 = await product();
      const other = await product();
      const x = await seedCombo(admin, tracker, [{ productId: p3, quantity: 1 }, { productId: other, quantity: 1 }]);
      const y = await seedCombo(admin, tracker, [{ productId: p3, quantity: 2 }]);

      await deactivate(p3);

      for (const id of [x, y]) {
        const row = await comboRow(id);
        expect(row.is_active).toBe(false);
        expect(row.by_product).toBe(p3);
        expect(row.auto_deactivated_at).not.toBeNull();
      }
    });

    it('leaves combos without that product untouched', async () => {
      const p = await product();
      const q = await product();
      const unrelated = await seedCombo(admin, tracker, [{ productId: q, quantity: 1 }]);

      await deactivate(p);

      expect((await comboRow(unrelated)).is_active).toBe(true);
    });

    it('does not mark a combo the admin had already switched off by hand', async () => {
      const p = await product();
      const manual = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
      await admin.query('UPDATE public.combo_products SET is_active = false WHERE id = $1', [manual]);

      await deactivate(p);

      const row = await comboRow(manual);
      expect(row.is_active).toBe(false);
      expect(row.by_product).toBeNull();
    });

    it('does NOT switch combos off when a component only runs out of stock', async () => {
      const p = await product(1);
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);

      await admin.query('UPDATE public.inventory SET quantity = 0 WHERE product_id = $1', [p]);

      expect((await comboRow(combo)).is_active).toBe(true);
    });

    it('does nothing when other columns of the product change, or when it is activated', async () => {
      const p = await product();
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);

      await admin.query(`UPDATE public.products SET name_es = 'Renombrado' WHERE id = $1`, [p]);
      await reactivate(p);

      expect((await comboRow(combo)).is_active).toBe(true);
    });

    it('keeps the first marker when a second component is deactivated later', async () => {
      const a = await product();
      const b = await product();
      const combo = await seedCombo(admin, tracker, [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }]);

      await deactivate(a);
      await deactivate(b);

      expect((await comboRow(combo)).by_product).toBe(a);
    });
  });

  describe('reactivation candidates (the example: combo X with items 3 and 7, combo Y with item 3)', () => {
    it('offers a combo only when ALL its components are available again', async () => {
      const i3 = await product(5, 'Elemento 3');
      const i7 = await product(5, 'Elemento 7');
      const i1 = await product(5, 'Elemento 1');
      const x = await seedCombo(admin, tracker, [{ productId: i3, quantity: 1 }, { productId: i7, quantity: 1 }]);
      const y = await seedCombo(admin, tracker, [{ productId: i3, quantity: 1 }, { productId: i1, quantity: 1 }]);
      await deactivate(i3);
      await deactivate(i7);
      await deactivate(i1);
      await reactivate(i3);
      await reactivate(i1);
      // item 7 is still off: X is incomplete, Y is complete
      const adminClient = await asAdmin();

      const rows = await candidates(adminClient);
      const ids = rows.map((r) => r.combo_id);

      expect(ids).toContain(y);
      expect(ids).not.toContain(x);
    });

    it('does not offer a combo when a component is active but without enough stock for the combo quantity', async () => {
      const p = await product(1);
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 3 }]);
      await deactivate(p);
      await reactivate(p);

      expect((await candidates(await asAdmin())).map((r) => r.combo_id)).not.toContain(combo);

      await seedBatch(admin, p, { quantity: 5 });
      expect((await candidates(await asAdmin())).map((r) => r.combo_id)).toContain(combo);
    });

    it('ignores reserved units, inactive batches and expired batches', async () => {
      const p = await product(0);
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
      await admin.query('UPDATE public.inventory SET quantity = 5, reserved_quantity = 5 WHERE product_id = $1', [p]);
      await seedBatch(admin, p, { quantity: 9, expiry: '2000-01-01' });
      await admin.query(
        `INSERT INTO public.inventory (product_id, quantity, reserved_quantity, is_active) VALUES ($1, 9, 0, false)`,
        [p]
      );
      await deactivate(p);
      await reactivate(p);

      expect((await candidates(await asAdmin())).map((r) => r.combo_id)).not.toContain(combo);
    });

    it('never offers a combo the admin switched off by hand', async () => {
      const p = await product();
      const manual = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
      await admin.query('UPDATE public.combo_products SET is_active = false WHERE id = $1', [manual]);

      expect((await candidates(await asAdmin())).map((r) => r.combo_id)).not.toContain(manual);
    });

    it('reports which product switched it off, with its name', async () => {
      const p = await product(5, 'Huevos');
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
      await deactivate(p);
      await reactivate(p);

      const row = (await candidates(await asAdmin())).find((r) => r.combo_id === combo);

      expect(row).toMatchObject({ by_product_id: p, by_product_name_es: 'Huevos' });
    });

    it('stops offering a combo once it was reactivated by hand (the marker is cleared)', async () => {
      const p = await product();
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
      await deactivate(p);
      await reactivate(p);

      await admin.query('UPDATE public.combo_products SET is_active = true WHERE id = $1', [combo]);

      const row = await comboRow(combo);
      expect(row.by_product).toBeNull();
      expect(row.auto_deactivated_at).toBeNull();
      expect((await candidates(await asAdmin())).map((r) => r.combo_id)).not.toContain(combo);
    });

    it('stops offering a combo whose marker product was deleted', async () => {
      const p = await product();
      const q = await product();
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }, { productId: q, quantity: 1 }]);
      await deactivate(p);
      await admin.query('DELETE FROM public.combo_items WHERE product_id = $1', [p]);
      await admin.query(
        'DELETE FROM public.inventory_movements WHERE inventory_id IN (SELECT id FROM public.inventory WHERE product_id = $1)',
        [p]
      );
      await admin.query('DELETE FROM public.inventory WHERE product_id = $1', [p]);
      await admin.query('DELETE FROM public.products WHERE id = $1', [p]);
      tracker.products = tracker.products.filter((id) => id !== p);

      expect((await comboRow(combo)).by_product).toBeNull();
      expect((await candidates(await asAdmin())).map((r) => r.combo_id)).not.toContain(combo);
    });
  });

  describe('reactivate_combos', () => {
    const reactivateCombos = (client, ids) => client.query('SELECT * FROM public.reactivate_combos($1::uuid[])', [ids]);

    it('reactivates the complete ones and reports each combo that could not be', async () => {
      const i3 = await product();
      const i7 = await product();
      const done = await seedCombo(admin, tracker, [{ productId: i3, quantity: 1 }]);
      const incomplete = await seedCombo(admin, tracker, [{ productId: i3, quantity: 1 }, { productId: i7, quantity: 1 }]);
      await deactivate(i3);
      await deactivate(i7);
      await reactivate(i3);

      const { rows } = await reactivateCombos(await asAdmin(), [done, incomplete]);

      expect(Object.fromEntries(rows.map((r) => [r.combo_id, [r.reactivated, r.reason]]))).toEqual({
        [done]: [true, null],
        [incomplete]: [false, 'not_available']
      });
      expect((await comboRow(done)).is_active).toBe(true);
      expect((await comboRow(done)).by_product).toBeNull();
      expect((await comboRow(incomplete)).is_active).toBe(false);
    });

    it('re-checks availability on the server: stale data cannot activate an incomplete combo', async () => {
      const p = await product();
      const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
      await deactivate(p);
      await reactivate(p);
      const adminClient = await asAdmin();
      expect((await candidates(adminClient)).map((r) => r.combo_id)).toContain(combo);

      await deactivate(p); // it went off again between listing and clicking

      const { rows } = await reactivateCombos(adminClient, [combo]);
      expect(rows[0]).toMatchObject({ reactivated: false, reason: 'not_available' });
    });

    it('refuses combos that were not switched off by the system', async () => {
      const p = await product();
      const manual = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
      await admin.query('UPDATE public.combo_products SET is_active = false WHERE id = $1', [manual]);

      const { rows } = await reactivateCombos(await asAdmin(), [manual, '00000000-0000-0000-0000-000000000000']);

      expect(rows.map((r) => [r.reactivated, r.reason])).toEqual([[false, 'not_eligible'], [false, 'not_eligible']]);
      expect((await comboRow(manual)).is_active).toBe(false);
    });

    it('refuses a list longer than 50', async () => {
      const ids = Array.from({ length: 51 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
      await expect(reactivateCombos(await asAdmin(), ids)).rejects.toThrow(/too_many_combos/);
    });
  });

  describe('permissions', () => {
    it('is admin only: customer and anonymous callers are refused', async () => {
      const customer = await connectAs(actors.customerId);
      const anon = await connectAnon();
      clients.push(customer, anon);

      await expect(candidates(customer)).rejects.toThrow(/forbidden|permission|admin/i);
      await expect(candidates(anon)).rejects.toThrow(/permission denied|forbidden|admin/i);
      await expect(customer.query('SELECT * FROM public.reactivate_combos($1::uuid[])', [[]])).rejects.toThrow(/forbidden|permission|admin/i);
      await expect(anon.query('SELECT * FROM public.reactivate_combos($1::uuid[])', [[]])).rejects.toThrow(/permission denied|forbidden|admin/i);
    });

    it('does not let the internal availability helper be called from the API roles', async () => {
      const customer = await connectAs(actors.customerId);
      clients.push(customer);
      await expect(customer.query('SELECT public._combo_is_fully_available($1::uuid)', [actors.customerId])).rejects.toThrow(/permission denied/i);
    });
  });

  it('ships SECURITY DEFINER functions with a fixed search_path, and a rollback', () => {
    const up = readFileSync(MIGRATION, 'utf8');
    expect(up).toMatch(/SECURITY DEFINER/);
    expect(up).toMatch(/SET search_path = public, pg_temp/);
    expect(up).toMatch(/REVOKE ALL ON FUNCTION public\.list_combo_reactivation_candidates\(\) FROM PUBLIC/);
    expect(up).toMatch(/REVOKE ALL ON FUNCTION public\.reactivate_combos\(uuid\[\]\) FROM PUBLIC/);
    expect(up).toMatch(/REVOKE ALL ON FUNCTION public\._combo_is_fully_available\(uuid\) FROM PUBLIC/);
    const down = readFileSync(ROLLBACK, 'utf8');
    expect(down).toMatch(/DROP TRIGGER IF EXISTS/);
    expect(down).toMatch(/DROP FUNCTION IF EXISTS public\.reactivate_combos/);
    expect(down).toMatch(/DROP COLUMN IF EXISTS auto_deactivated_by_product_id/);
  });
});
