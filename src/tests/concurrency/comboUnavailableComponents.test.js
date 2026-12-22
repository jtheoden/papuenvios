/**
 * get_combo_unavailable_components: names of the components of a combo that are no longer on sale.
 *
 * The public catalog hides inactive products (RLS), so the cart cannot read their names. This function
 * returns ONLY the name of the inactive components of ACTIVE combos, so the cart can say exactly which
 * product of a combo is missing. Migration under test: 20261222130000_get_combo_unavailable_components.sql
 *
 * The suite does not list the new function in `needs`: a missing migration fails loudly (red phase).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dbSuiteSkipReason, connectAdmin, connectAs, connectAnon, endAll } from './db';
import { loadActors, createTracker, seedProduct, seedCombo, cleanup } from './fixtures';

const MIGRATION = 'supabase/migrations/20261222130000_get_combo_unavailable_components.sql';
const ROLLBACK = 'supabase/rollbacks/20261222130000_get_combo_unavailable_components_down.sql';

const skipReason = await dbSuiteSkipReason({
  tables: ['products', 'combo_products', 'combo_items']
});
const describeDb = skipReason ? describe.skip : describe;

const call = (client, ids) => client.query('SELECT * FROM public.get_combo_unavailable_components($1::uuid[])', [ids]);

describeDb('get_combo_unavailable_components (local Postgres)', () => {
  let admin;
  let actors;
  const tracker = createTracker();
  const clients = [];

  const anon = async () => {
    const c = await connectAnon();
    clients.push(c);
    return c;
  };
  const named = async (name_es, name_en) => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity: 5 });
    await admin.query('UPDATE public.products SET name_es = $2, name_en = $3 WHERE id = $1', [productId, name_es, name_en]);
    return productId;
  };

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

  it('gives an anonymous visitor the name of an inactive component, and only of the inactive ones', async () => {
    const ok = await named('Arroz', 'Rice');
    const off = await named('Huevos', 'Eggs');
    const comboId = await seedCombo(admin, tracker, [{ productId: ok, quantity: 1 }, { productId: off, quantity: 2 }]);
    await admin.query('UPDATE public.combo_products SET is_active = true WHERE id = $1', [comboId]);
    await admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [off]);

    const { rows } = await call(await anon(), [comboId]);

    expect(rows).toEqual([{ combo_id: comboId, product_id: off, name_es: 'Huevos', name_en: 'Eggs' }]);
  });

  it('returns nothing for a combo whose components are all on sale', async () => {
    const ok = await named('Arroz', 'Rice');
    const comboId = await seedCombo(admin, tracker, [{ productId: ok, quantity: 1 }]);

    expect((await call(await anon(), [comboId])).rows).toEqual([]);
  });

  it('does not reveal anything about a combo that is itself off sale', async () => {
    const off = await named('Huevos', 'Eggs');
    const comboId = await seedCombo(admin, tracker, [{ productId: off, quantity: 1 }]);
    // switched off by hand FIRST: the product going off afterwards must not mark it as a system switch-off
    await admin.query('UPDATE public.combo_products SET is_active = false WHERE id = $1', [comboId]);
    await admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [off]);

    expect((await call(await anon(), [comboId])).rows).toEqual([]);
  });

  it('keeps naming the components of a combo the SYSTEM switched off because of them', async () => {
    const ok = await named('Arroz', 'Rice');
    const off = await named('Huevos', 'Eggs');
    const comboId = await seedCombo(admin, tracker, [{ productId: ok, quantity: 1 }, { productId: off, quantity: 2 }]);
    await admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [off]); // trigger switches the combo off

    expect((await admin.query('SELECT is_active FROM public.combo_products WHERE id = $1', [comboId])).rows[0].is_active).toBe(false);
    expect((await call(await anon(), [comboId])).rows).toEqual([{ combo_id: comboId, product_id: off, name_es: 'Huevos', name_en: 'Eggs' }]);
  });

  it('stops naming them once the admin switched the combo back on and the component is available again', async () => {
    const off = await named('Huevos', 'Eggs');
    const comboId = await seedCombo(admin, tracker, [{ productId: off, quantity: 1 }]);
    await admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [off]);
    await admin.query('UPDATE public.products SET is_active = true WHERE id = $1', [off]);
    await admin.query('UPDATE public.combo_products SET is_active = true WHERE id = $1', [comboId]);

    expect((await call(await anon(), [comboId])).rows).toEqual([]);
  });

  it('works for a logged-in customer too, and ignores unknown ids and an empty list', async () => {
    const off = await named('Huevos', 'Eggs');
    const comboId = await seedCombo(admin, tracker, [{ productId: off, quantity: 1 }]);
    await admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [off]);
    const customer = await connectAs(actors.customerId);
    clients.push(customer);

    expect((await call(customer, [comboId, '00000000-0000-0000-0000-000000000000'])).rows).toHaveLength(1);
    expect((await call(customer, [])).rows).toEqual([]);
  });

  it('refuses a list longer than the cart can hold, so it cannot be used to sweep the catalog', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
    await expect(call(await anon(), ids)).rejects.toThrow(/too_many_combos/);
  });

  it('adds no way to read the product table directly: inactive products stay hidden from anon', async () => {
    const off = await named('Huevos', 'Eggs');
    await admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [off]);

    const { rows } = await (await anon()).query('SELECT id FROM public.products WHERE id = $1', [off]);
    expect(rows).toEqual([]);
  });

  it('ships a migration that is SECURITY DEFINER with a fixed search_path, and a rollback that drops it', () => {
    const up = readFileSync(MIGRATION, 'utf8');
    expect(up).toMatch(/SECURITY DEFINER/);
    expect(up).toMatch(/SET search_path = public, pg_temp/);
    expect(up).toMatch(/REVOKE ALL ON FUNCTION public\.get_combo_unavailable_components\(uuid\[\]\) FROM PUBLIC/);
    expect(up).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_combo_unavailable_components\(uuid\[\]\) TO anon, authenticated/);
    expect(readFileSync(ROLLBACK, 'utf8')).toMatch(/DROP FUNCTION IF EXISTS public\.get_combo_unavailable_components\(uuid\[\]\)/);
  });
});
