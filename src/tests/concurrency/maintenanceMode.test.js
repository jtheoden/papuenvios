/**
 * Maintenance mode (system_config key 'maintenance_mode'): readable by anyone through get_maintenance_mode(),
 * written only by set_maintenance_mode() (super_admin). Local Postgres only.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { dbSuiteSkipReason, connectAdmin, connectAs, connectAnon, endAll } from './db';
import { loadActors } from './fixtures';

const skipReason = await dbSuiteSkipReason({ functions: ['get_maintenance_mode', 'set_maintenance_mode'] });
const describeDb = skipReason ? describe.skip : describe;

const setSql = 'SELECT public.set_maintenance_mode($1::boolean, $2::text, $3::text, $4::timestamptz, $5::boolean) AS r';
const inHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

describeDb('maintenance mode', () => {
  let admin;
  let actors;
  const clients = [];

  const as = async (userId) => {
    const c = await connectAs(userId);
    clients.push(c);
    return c;
  };
  const asSuper = async () => {
    await admin.query(`UPDATE public.user_profiles SET role = 'super_admin' WHERE id = $1`, [actors.adminId]);
    return as(actors.adminId);
  };
  const read = async (client) => (await client.query('SELECT public.get_maintenance_mode() AS r')).rows[0].r;
  const rawRow = async () =>
    (await admin.query(`SELECT value_json FROM public.system_config WHERE key = 'maintenance_mode'`)).rows[0]?.value_json;

  beforeAll(async () => {
    admin = await connectAdmin();
    actors = await loadActors(admin);
  });

  afterEach(async () => {
    await endAll(clients.splice(0));
    await admin.query(`DELETE FROM public.system_config WHERE key = 'maintenance_mode'`);
    await admin.query(`UPDATE public.user_profiles SET role = 'admin' WHERE id = $1`, [actors.adminId]);
  });

  afterAll(async () => {
    await admin.end();
  });

  it('is off by default and a logged-out visitor can read that', async () => {
    const anon = await connectAnon();
    clients.push(anon);
    expect(await read(anon)).toMatchObject({ active: false, is_enabled: false });
  });

  it('only a super_admin can switch it on: customers and plain admins are refused', async () => {
    const customer = await as(actors.customerId);
    await expect(customer.query(setSql, [true, null, null, null, false])).rejects.toMatchObject({ code: '42501' });
    const plainAdmin = await as(actors.adminId); // role is still admin here
    await expect(plainAdmin.query(setSql, [true, null, null, null, false])).rejects.toMatchObject({ code: '42501' });
    expect(await rawRow()).toBeUndefined();
  });

  it('a logged-out visitor cannot call set_maintenance_mode', async () => {
    const anon = await connectAnon();
    clients.push(anon);
    await expect(anon.query(setSql, [true, null, null, null, false])).rejects.toMatchObject({ code: '42501' });
  });

  it('a super_admin enables it with custom messages and everyone, anonymous included, sees them', async () => {
    const sa = await asSuper();
    await sa.query(setSql, [true, 'Volvemos pronto', 'Back soon', null, false]);
    const anon = await connectAnon();
    clients.push(anon);
    expect(await read(anon)).toMatchObject({ active: true, is_enabled: true, message_es: 'Volvemos pronto', message_en: 'Back soon' });
  });

  it('never exposes who enabled it or when', async () => {
    const sa = await asSuper();
    await sa.query(setSql, [true, null, null, null, false]);
    const anon = await connectAnon();
    clients.push(anon);
    const seen = await read(anon);
    expect(Object.keys(seen).sort()).toEqual(['active', 'auto_disable', 'expected_end_at', 'is_enabled', 'message_en', 'message_es']);
    expect(JSON.stringify(seen)).not.toContain(actors.adminId);
  });

  it('blank messages fall back to the defaults and a previous custom message is kept when switching on again', async () => {
    const sa = await asSuper();
    await sa.query(setSql, [true, '  ', null, null, false]);
    expect((await read(sa)).message_es).toBe('Estamos realizando mejoras. Volveremos pronto.');
    await sa.query(setSql, [true, 'Mensaje propio', 'Own message', null, false]);
    await sa.query(setSql, [false, null, null, null, false]);
    await sa.query(setSql, [true, null, null, null, false]);
    expect(await read(sa)).toMatchObject({ message_es: 'Mensaje propio', message_en: 'Own message' });
  });

  it('switching off clears the schedule and the visitor sees the site open', async () => {
    const sa = await asSuper();
    await sa.query(setSql, [true, null, null, inHours(2), true]);
    await sa.query(setSql, [false, null, null, null, false]);
    expect(await read(sa)).toMatchObject({ active: false, is_enabled: false, expected_end_at: null, auto_disable: false });
  });

  it('with auto reopen the site reopens by itself once the time has passed, with no job running', async () => {
    const sa = await asSuper();
    await sa.query(setSql, [true, null, null, inHours(2), true]);
    expect(await read(sa)).toMatchObject({ active: true, auto_disable: true });
    await admin.query(
      `UPDATE public.system_config SET value_json = jsonb_set(value_json, '{expected_end_at}', to_jsonb(($1)::text)) WHERE key = 'maintenance_mode'`,
      [inHours(-1)]
    );
    expect(await read(sa)).toMatchObject({ active: false, is_enabled: true }); // raw flag kept, effective flag off
  });

  it('without auto reopen a past "expected" time does not reopen the site (it is only informative)', async () => {
    const sa = await asSuper();
    await sa.query(setSql, [true, null, null, inHours(2), false]);
    await admin.query(
      `UPDATE public.system_config SET value_json = jsonb_set(value_json, '{expected_end_at}', to_jsonb(($1)::text)) WHERE key = 'maintenance_mode'`,
      [inHours(-1)]
    );
    expect(await read(sa)).toMatchObject({ active: true });
  });

  it('rejects auto reopen without a future date, and over-long messages', async () => {
    const sa = await asSuper();
    await expect(sa.query(setSql, [true, null, null, null, true])).rejects.toMatchObject({ code: '22023' });
    await expect(sa.query(setSql, [true, null, null, inHours(-1), true])).rejects.toMatchObject({ code: '22023' });
    await expect(sa.query(setSql, [true, 'x'.repeat(501), null, null, false])).rejects.toMatchObject({ code: '22023' });
    expect(await rawRow()).toBeUndefined();
  });

  it('customers and visitors cannot read the system_config table to find the maintenance row', async () => {
    const sa = await asSuper();
    await sa.query(setSql, [true, null, null, null, false]);
    const customer = await as(actors.customerId);
    const { rows } = await customer.query(`SELECT key FROM public.system_config WHERE key = 'maintenance_mode'`).catch(() => ({ rows: [] }));
    expect(rows).toHaveLength(0);
    const { rows: pol } = await admin.query(`SELECT 1 FROM pg_policies WHERE tablename = 'system_config' AND policyname = 'system_config_read_all'`);
    expect(pol).toHaveLength(0); // the broad "everyone reads all config" policy is gone
  });
});
