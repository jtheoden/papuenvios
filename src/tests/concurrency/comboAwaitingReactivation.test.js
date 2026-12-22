/**
 * get_combos_awaiting_reactivation: which of the given combos the system switched off whose components are ALL
 * available again, i.e. only the admin's reactivation is missing. The cart uses it to say "the products are back,
 * the combo returns soon" instead of the generic "no longer available". Exposes only combo ids the caller already has.
 *
 * Migration under test: 20261222150000_get_combos_awaiting_reactivation.sql
 * Not listed in `needs`: a missing migration fails loudly (red phase).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dbSuiteSkipReason, connectAdmin, connectAnon, connectAs, endAll } from './db';
import { loadActors, createTracker, seedProduct, seedCombo, cleanup } from './fixtures';

const MIGRATION = 'supabase/migrations/20261222150000_get_combos_awaiting_reactivation.sql';
const ROLLBACK = 'supabase/rollbacks/20261222150000_get_combos_awaiting_reactivation_down.sql';

const skipReason = await dbSuiteSkipReason({ tables: ['products', 'combo_products', 'combo_items', 'inventory'] });
const describeDb = skipReason ? describe.skip : describe;

const call = (client, ids) => client.query('SELECT combo_id FROM public.get_combos_awaiting_reactivation($1::uuid[])', [ids]);

describeDb('get_combos_awaiting_reactivation (local Postgres)', () => {
  let admin;
  let actors;
  const tracker = createTracker();
  const clients = [];

  const anon = async () => {
    const c = await connectAnon();
    clients.push(c);
    return c;
  };
  const product = async (quantity = 5) => (await seedProduct(admin, actors, tracker, { quantity })).productId;
  const off = (id) => admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [id]);
  const on = (id) => admin.query('UPDATE public.products SET is_active = true WHERE id = $1', [id]);
  const ids = async (client, list) => (await call(client, list)).rows.map((r) => r.combo_id);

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

  it('returns a combo the system switched off whose components are all available again', async () => {
    const p = await product();
    const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
    await off(p);
    await on(p);

    expect(await ids(await anon(), [combo])).toEqual([combo]);
  });

  it('does not return it while a component is still inactive', async () => {
    const a = await product();
    const b = await product();
    const combo = await seedCombo(admin, tracker, [{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }]);
    await off(a);
    await off(b);
    await on(a);

    expect(await ids(await anon(), [combo])).toEqual([]);
  });

  it('does not return it when a component is active but short of stock for the combo quantity', async () => {
    const p = await product(1);
    const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 3 }]);
    await off(p);
    await on(p);

    expect(await ids(await anon(), [combo])).toEqual([]);
  });

  it('does not return a combo switched off by hand, an active combo, or an unknown id', async () => {
    const p = await product();
    const manual = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
    await admin.query('UPDATE public.combo_products SET is_active = false WHERE id = $1', [manual]);
    const q = await product();
    const active = await seedCombo(admin, tracker, [{ productId: q, quantity: 1 }]);

    expect(await ids(await anon(), [manual, active, '00000000-0000-0000-0000-000000000000'])).toEqual([]);
  });

  it('stops returning it once the admin reactivated it', async () => {
    const p = await product();
    const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
    await off(p);
    await on(p);
    await admin.query('UPDATE public.combo_products SET is_active = true WHERE id = $1', [combo]);

    expect(await ids(await anon(), [combo])).toEqual([]);
  });

  it('works for a logged-in customer, accepts an empty list and refuses more than 50 ids', async () => {
    const customer = await connectAs(actors.customerId);
    clients.push(customer);
    expect(await ids(customer, [])).toEqual([]);
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
    await expect(call(await anon(), many)).rejects.toThrow(/too_many_combos/);
  });

  it('exposes nothing but the combo ids it was given', async () => {
    const p = await product();
    const combo = await seedCombo(admin, tracker, [{ productId: p, quantity: 1 }]);
    await off(p);
    await on(p);

    const { fields } = await (await anon()).query('SELECT * FROM public.get_combos_awaiting_reactivation($1::uuid[])', [[combo]]);
    expect(fields.map((f) => f.name)).toEqual(['combo_id']);
  });

  it('ships a SECURITY DEFINER function with a fixed search_path, anon+authenticated EXECUTE, and a rollback', () => {
    const up = readFileSync(MIGRATION, 'utf8');
    expect(up).toMatch(/SECURITY DEFINER/);
    expect(up).toMatch(/SET search_path = public, pg_temp/);
    expect(up).toMatch(/REVOKE ALL ON FUNCTION public\.get_combos_awaiting_reactivation\(uuid\[\]\) FROM PUBLIC/);
    expect(up).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_combos_awaiting_reactivation\(uuid\[\]\) TO anon, authenticated/);
    expect(readFileSync(ROLLBACK, 'utf8')).toMatch(/DROP FUNCTION IF EXISTS public\.get_combos_awaiting_reactivation\(uuid\[\]\)/);
  });
});
