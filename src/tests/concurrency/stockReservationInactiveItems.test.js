/**
 * Reserving stock must refuse items that are no longer on sale.
 *
 * Incident (2026-12-22): products with is_active = false (and combos holding them) were bought because
 * _order_stock_needs only checked that the product / combo EXISTS, plus the batch stock.
 * Migration under test: 20261222120000_reserve_refuses_inactive_items.sql
 *   - inactive product, inactive combo, or an active combo with an inactive component => invalid_item
 *   - consume / release keep working on orders reserved BEFORE the item was deactivated
 *
 * The suite does not list new objects in `needs`: a missing migration fails loudly (red phase).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dbSuiteSkipReason, connectAdmin, connectAs, endAll } from './db';
import { loadActors, createTracker, seedProduct, seedCombo, seedOrder, cleanup, readInventory, readOrder } from './fixtures';

const MIGRATION = 'supabase/migrations/20261222120000_reserve_refuses_inactive_items.sql';
const ROLLBACK = 'supabase/rollbacks/20261222120000_reserve_refuses_inactive_items_down.sql';

const skipReason = await dbSuiteSkipReason({
  functions: ['reserve_order_inventory', 'consume_order_inventory', 'release_order_inventory', 'is_admin_user'],
  tables: ['orders', 'order_items', 'inventory', 'combo_products', 'combo_items', 'products']
});
const describeDb = skipReason ? describe.skip : describe;

const reserveSql = 'public.reserve_order_inventory($1::uuid)';

describeDb('reserve_order_inventory refuses inactive items (local Postgres)', () => {
  let admin;
  let actors;
  const tracker = createTracker();
  const clients = [];

  const asCustomer = async () => {
    const c = await connectAs(actors.customerId);
    clients.push(c);
    return c;
  };
  const asAdmin = async () => {
    const c = await connectAs(actors.adminId);
    clients.push(c);
    return c;
  };
  const deactivateProduct = (id) => admin.query('UPDATE public.products SET is_active = false WHERE id = $1', [id]);
  const deactivateCombo = (id) => admin.query('UPDATE public.combo_products SET is_active = false WHERE id = $1', [id]);
  const allocations = async (orderId) =>
    (await admin.query('SELECT count(*)::int AS n FROM public.order_stock_allocations WHERE order_id = $1', [orderId])).rows[0].n;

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

  it('refuses an inactive product even when its batch is active and has stock, and cancels the order', async () => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity: 5 });
    await deactivateProduct(productId);
    const orderId = await seedOrder(admin, actors, tracker, [{ type: 'product', id: productId, quantity: 1 }]);
    const customer = await asCustomer();

    const { rows } = await customer.query(`SELECT ${reserveSql} AS r`, [orderId]);

    expect(rows[0].r).toMatchObject({ ok: false, reason: 'invalid_item' });
    expect(await readOrder(admin, orderId)).toMatchObject({ status: 'cancelled', rejection_reason: 'invalid_item' });
    expect((await readInventory(admin, productId))[0].reserved).toBe(0);
    expect(await allocations(orderId)).toBe(0);
  });

  it('refuses an inactive combo', async () => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const comboId = await seedCombo(admin, tracker, [{ productId, quantity: 1 }]);
    await deactivateCombo(comboId);
    const orderId = await seedOrder(admin, actors, tracker, [{ type: 'combo', id: comboId, quantity: 1 }]);
    const customer = await asCustomer();

    const { rows } = await customer.query(`SELECT ${reserveSql} AS r`, [orderId]);

    expect(rows[0].r).toMatchObject({ ok: false, reason: 'invalid_item' });
    expect((await readInventory(admin, productId))[0].reserved).toBe(0);
  });

  it('refuses an active combo that holds an inactive component and reserves nothing for the other components', async () => {
    const active = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const inactive = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const comboId = await seedCombo(admin, tracker, [
      { productId: active.productId, quantity: 1 },
      { productId: inactive.productId, quantity: 1 }
    ]);
    await deactivateProduct(inactive.productId);
    const orderId = await seedOrder(admin, actors, tracker, [{ type: 'combo', id: comboId, quantity: 1 }]);
    const customer = await asCustomer();

    const { rows } = await customer.query(`SELECT ${reserveSql} AS r`, [orderId]);

    expect(rows[0].r).toMatchObject({ ok: false, reason: 'invalid_item' });
    expect((await readInventory(admin, active.productId))[0].reserved).toBe(0);
    expect((await readInventory(admin, inactive.productId))[0].reserved).toBe(0);
  });

  it('refuses a combo mislabeled as product when the combo is inactive', async () => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const comboId = await seedCombo(admin, tracker, [{ productId, quantity: 1 }]);
    await deactivateCombo(comboId);
    const orderId = await seedOrder(admin, actors, tracker, [{ type: 'product', id: comboId, quantity: 1 }]);
    const customer = await asCustomer();

    const { rows } = await customer.query(`SELECT ${reserveSql} AS r`, [orderId]);

    expect(rows[0].r).toMatchObject({ ok: false, reason: 'invalid_item' });
  });

  it('still reserves an active product and an active combo of active components (previous behaviour)', async () => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const comboId = await seedCombo(admin, tracker, [{ productId, quantity: 2 }]);
    const orderId = await seedOrder(admin, actors, tracker, [
      { type: 'product', id: productId, quantity: 1 },
      { type: 'combo', id: comboId, quantity: 1 }
    ]);
    const customer = await asCustomer();

    const { rows } = await customer.query(`SELECT ${reserveSql} AS r`, [orderId]);

    expect(rows[0].r.ok).toBe(true);
    expect((await readInventory(admin, productId))[0].reserved).toBe(3);
  });

  it('an order reserved BEFORE the product was deactivated can still be consumed and released (allocation based)', async () => {
    const consumed = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const released = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const orderToConsume = await seedOrder(admin, actors, tracker, [{ type: 'product', id: consumed.productId, quantity: 2 }]);
    const orderToRelease = await seedOrder(admin, actors, tracker, [{ type: 'product', id: released.productId, quantity: 2 }]);
    const customer = await asCustomer();
    expect((await customer.query(`SELECT ${reserveSql} AS r`, [orderToConsume])).rows[0].r.ok).toBe(true);
    expect((await customer.query(`SELECT ${reserveSql} AS r`, [orderToRelease])).rows[0].r.ok).toBe(true);

    await deactivateProduct(consumed.productId);
    await deactivateProduct(released.productId);

    await admin.query(
      `UPDATE public.orders SET payment_status = 'validated', status = 'processing' WHERE id = $1`,
      [orderToConsume]
    );
    await admin.query(`UPDATE public.orders SET status = 'cancelled' WHERE id = $1`, [orderToRelease]);
    const adminClient = await asAdmin();
    const consume = await adminClient.query('SELECT public.consume_order_inventory($1::uuid) AS r', [orderToConsume]);
    expect(consume.rows[0].r).toMatchObject({ ok: true, consumed: true });
    const release = await adminClient.query('SELECT public.release_order_inventory($1::uuid) AS r', [orderToRelease]);
    expect(release.rows[0].r.ok).toBe(true);
    expect((await readInventory(admin, released.productId))[0].reserved).toBe(0);
  });

  it('re-reserving an order that is already reserved stays idempotent after the product is deactivated', async () => {
    const { productId } = await seedProduct(admin, actors, tracker, { quantity: 5 });
    const orderId = await seedOrder(admin, actors, tracker, [{ type: 'product', id: productId, quantity: 1 }]);
    const customer = await asCustomer();
    expect((await customer.query(`SELECT ${reserveSql} AS r`, [orderId])).rows[0].r.ok).toBe(true);
    await deactivateProduct(productId);

    const again = await customer.query(`SELECT ${reserveSql} AS r`, [orderId]);

    expect(again.rows[0].r).toMatchObject({ ok: true, reason: 'already_reserved' });
    expect((await readInventory(admin, productId))[0].reserved).toBe(1);
  });

  it('migration touches only _order_stock_needs and ships a rollback that restores the previous definition', () => {
    const up = readFileSync(MIGRATION, 'utf8');
    const down = readFileSync(ROLLBACK, 'utf8');
    expect(up).toMatch(/CREATE OR REPLACE FUNCTION public\._order_stock_needs\(/);
    expect(up.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    expect(up).toMatch(/is_active/);
    expect(down).toMatch(/CREATE OR REPLACE FUNCTION public\._order_stock_needs\(/);
    expect(down).not.toMatch(/is_active/);
  });
});
