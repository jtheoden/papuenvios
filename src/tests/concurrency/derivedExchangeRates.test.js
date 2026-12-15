/**
 * Derived exchange rates: every pair of active currencies keeps an active rate.
 *
 * Migration under test: 20261114120000_derived_exchange_rates.sql
 *
 * With EUR->CUP and USD->CUP configured by the owner there is no EUR<->USD row and the app showed "price unavailable".
 * The migration stores the missing pair as a real active row (is_derived = true) computed through a pivot, and refreshes
 * it on every write to exchange_rates and on every currency (de)activation. A pair the owner configured is never
 * overwritten, and USD->EUR (the Bizum central operative rate) is never derived.
 *
 * Runs against the LOCAL scratch database built by `npm run test:db:bootstrap`. The new objects are deliberately NOT
 * listed in `needs`, so a missing migration fails loudly (red phase) instead of skipping.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { dbSuiteSkipReason, connectAdmin, endAll } from './db';

const skipReason = await dbSuiteSkipReason({
  functions: ['is_admin_user'],
  tables: ['exchange_rates', 'currencies']
});
const describeDb = skipReason ? describe.skip : describe;

describeDb('derived exchange rates', () => {
  let admin;
  let ids;
  const extraCurrencies = [];

  const q = (sql, params = []) => admin.query(sql, params);

  const insertRate = (from, to, rate, { active = true } = {}) =>
    q(
      `INSERT INTO public.exchange_rates (from_currency_id, to_currency_id, rate, is_active)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [ids[from] ?? from, ids[to] ?? to, rate, active]
    );

  /** Active row of a directed pair (codes), or undefined. */
  const activeRow = async (from, to) =>
    (
      await q(
        `SELECT id, rate::float8 AS rate, is_derived FROM public.exchange_rates
          WHERE from_currency_id = $1 AND to_currency_id = $2 AND is_active`,
        [ids[from] ?? from, ids[to] ?? to]
      )
    ).rows[0];

  const activeCount = async () =>
    Number((await q(`SELECT count(*) AS n FROM public.exchange_rates WHERE is_active`)).rows[0].n);

  beforeAll(async () => {
    admin = await connectAdmin();
    const { rows } = await q(`SELECT id, code FROM public.currencies WHERE code IN ('USD', 'EUR', 'CUP')`);
    ids = Object.fromEntries(rows.map((r) => [r.code, r.id]));
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.exchange_rates`);
  });

  afterEach(async () => {
    await q(`DELETE FROM public.exchange_rates`);
    for (const id of extraCurrencies.splice(0)) await q(`DELETE FROM public.currencies WHERE id = $1`, [id]);
    delete ids.TST;
    // a failing test must not leave a currency inactive for the next one
    await q(`UPDATE public.currencies SET is_active = true WHERE code IN ('USD', 'EUR', 'CUP')`);
  });

  afterAll(async () => {
    await endAll([admin]);
  });

  it('derives EUR->USD through CUP when the owner configured only EUR->CUP and USD->CUP', async () => {
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);

    const derived = await activeRow('EUR', 'USD');
    expect(derived?.is_derived).toBe(true);
    expect(derived.rate).toBeCloseTo(130 / 120, 5);
  });

  it('uses ONE canonical row per pair when both directions are configured and differ slightly (production shape)', async () => {
    // direct and inverse are stored separately and are not exact reciprocals (940 vs 1/0.001064 = 939.85)
    await insertRate('EUR', 'CUP', 970);
    await insertRate('CUP', 'EUR', 0.001031);
    await insertRate('USD', 'CUP', 940);
    await insertRate('CUP', 'USD', 0.001064);

    const derived = await activeRow('EUR', 'USD');

    // the >= 1 direction wins (970 and 940 keep 9 significant digits; 0.001064 keeps 4)
    expect(derived.rate).toBeCloseTo(970 / 940, 5);
  });

  it('never derives USD->EUR (the Bizum central rate is owner-managed)', async () => {
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);

    expect(await activeRow('USD', 'EUR')).toBeUndefined();
  });

  it('recomputes the derived row when a source rate changes', async () => {
    await insertRate('EUR', 'CUP', 130);
    const usdCup = (await insertRate('USD', 'CUP', 120)).rows[0].id;

    await q(`UPDATE public.exchange_rates SET rate = 125 WHERE id = $1`, [usdCup]);

    expect((await activeRow('EUR', 'USD')).rate).toBeCloseTo(130 / 125, 5);
  });

  it('deactivates the derived row when a source is deactivated', async () => {
    await insertRate('EUR', 'CUP', 130);
    const usdCup = (await insertRate('USD', 'CUP', 120)).rows[0].id;
    expect(await activeRow('EUR', 'USD')).toBeDefined();

    await q(`UPDATE public.exchange_rates SET is_active = false WHERE id = $1`, [usdCup]);

    expect(await activeRow('EUR', 'USD')).toBeUndefined();
  });

  it('never overwrites a pair the owner configured, in either direction', async () => {
    const manual = (await insertRate('EUR', 'USD', 1.1)).rows[0].id; // owner-configured
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);

    const row = await activeRow('EUR', 'USD');
    expect(row.id).toBe(manual);
    expect(row.is_derived).toBe(false);
    expect(row.rate).toBeCloseTo(1.1, 5);
  });

  it('lets the owner configure a pair that was derived: the manual rate supersedes the derived row', async () => {
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);
    expect((await activeRow('EUR', 'USD')).is_derived).toBe(true);

    await insertRate('EUR', 'USD', 1.1);

    const row = await activeRow('EUR', 'USD');
    expect(row.is_derived).toBe(false);
    expect(row.rate).toBeCloseTo(1.1, 5);
  });

  it('stops managing a derived row once someone edits it by hand', async () => {
    await insertRate('EUR', 'CUP', 130);
    const usdCup = (await insertRate('USD', 'CUP', 120)).rows[0].id;
    const derived = await activeRow('EUR', 'USD');

    await q(`UPDATE public.exchange_rates SET rate = 1.2 WHERE id = $1`, [derived.id]);
    await q(`UPDATE public.exchange_rates SET rate = 125 WHERE id = $1`, [usdCup]);

    const row = await activeRow('EUR', 'USD');
    expect(row.is_derived).toBe(false);
    expect(row.rate).toBeCloseTo(1.2, 5);
  });

  it('is idempotent: refreshing again creates no rows and changes nothing', async () => {
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);
    const before = await activeCount();
    const rateBefore = (await activeRow('EUR', 'USD')).rate;

    await q(`SELECT public.refresh_derived_exchange_rates()`);

    expect(await activeCount()).toBe(before);
    expect((await activeRow('EUR', 'USD')).rate).toBe(rateBefore);
  });

  it('one single rate gives a brand-new currency a rate against every other active currency (multi-hop, both directions)', async () => {
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);
    const { rows } = await q(
      `INSERT INTO public.currencies (code, name_es, name_en, symbol, is_active)
       VALUES ('TST', 'Test', 'Test', 'T', true) RETURNING id`
    );
    extraCurrencies.push(rows[0].id);
    ids.TST = rows[0].id;

    await insertRate('TST', 'USD', 2); // the ONLY rate the owner configures for TST

    expect(await activeRow('USD', 'TST')).toBeUndefined(); // mirror of the owner's pair: read as 1/rate, never derived
    expect((await activeRow('TST', 'CUP'))?.rate).toBeCloseTo(240, 5); // TST->USD->CUP
    expect((await activeRow('CUP', 'TST'))?.rate).toBeCloseTo(1 / 240, 5);
    expect((await activeRow('TST', 'EUR'))?.rate).toBeCloseTo(240 / 130, 5); // TST->USD->CUP->EUR
    expect((await activeRow('EUR', 'TST'))?.rate).toBeCloseTo(130 / 240, 5);
  });

  it('keeps the derived rows of every pair when the single rate of a currency changes', async () => {
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);
    const { rows } = await q(
      `INSERT INTO public.currencies (code, name_es, name_en, symbol, is_active)
       VALUES ('TST', 'Test', 'Test', 'T', true) RETURNING id`
    );
    extraCurrencies.push(rows[0].id);
    ids.TST = rows[0].id;
    const tst = (await insertRate('TST', 'USD', 2)).rows[0].id;

    await q(`UPDATE public.exchange_rates SET rate = 4 WHERE id = $1`, [tst]);

    expect((await activeRow('TST', 'CUP')).rate).toBeCloseTo(480, 5);
    expect((await activeRow('EUR', 'TST')).rate).toBeCloseTo(130 / 480, 5);
  });

  it('derives nothing for a currency that is not active', async () => {
    await insertRate('EUR', 'CUP', 130);
    await insertRate('USD', 'CUP', 120);
    await q(`UPDATE public.currencies SET is_active = false WHERE id = $1`, [ids.EUR]);

    try {
      expect(await activeRow('EUR', 'USD')).toBeUndefined();
    } finally {
      await q(`UPDATE public.currencies SET is_active = true WHERE id = $1`, [ids.EUR]);
    }
    expect(await activeRow('EUR', 'USD')).toBeDefined(); // re-activating the currency restores it
  });

  // ---------------------------------------------------------------------------------------------------------------
  // PROD shape (read-only catalog check 2026-12-15): market_rate numeric(20,6) NOT NULL, CHECK rate_higher_than_market
  // (rate >= market_rate) IMMEDIATE and validated, rate numeric(15,6), partial unique index one active row per pair.
  describe('with the production shape of exchange_rates', () => {
    let marketExisted = false;

    beforeAll(async () => {
      marketExisted =
        (await q(
          `SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'exchange_rates' AND column_name = 'market_rate'`
        )).rowCount > 0;
      await q(`
        ALTER TABLE public.exchange_rates ADD COLUMN IF NOT EXISTS market_rate numeric(20,6);
        UPDATE public.exchange_rates SET market_rate = rate WHERE market_rate IS NULL;
        ALTER TABLE public.exchange_rates ALTER COLUMN market_rate SET NOT NULL;
        ALTER TABLE public.exchange_rates DROP CONSTRAINT IF EXISTS rate_higher_than_market;
        ALTER TABLE public.exchange_rates ADD CONSTRAINT rate_higher_than_market CHECK (rate >= market_rate);
        CREATE UNIQUE INDEX IF NOT EXISTS exchange_rates_one_active_per_pair
          ON public.exchange_rates (from_currency_id, to_currency_id) WHERE is_active;`);
    });

    afterAll(async () => {
      await q(`ALTER TABLE public.exchange_rates DROP CONSTRAINT IF EXISTS rate_higher_than_market`);
      if (!marketExisted) await q(`ALTER TABLE public.exchange_rates DROP COLUMN IF EXISTS market_rate`);
    });

    const insertProd = (from, to, rate, { market = rate, type = 'general' } = {}) =>
      q(
        `INSERT INTO public.exchange_rates (from_currency_id, to_currency_id, rate, market_rate, rate_type, is_active)
         VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
        [ids[from], ids[to], rate, market, type]
      );

    it('lets the owner LOWER a source rate: the derived rows follow without tripping rate >= market_rate', async () => {
      await insertProd('EUR', 'CUP', 970);
      const usd = (await insertProd('USD', 'CUP', 940)).rows[0].id;
      expect((await activeRow('EUR', 'USD')).rate).toBeCloseTo(970 / 940, 5);

      // the derived EUR->USD goes DOWN: a naive "rate first, market_rate later" update violates the CHECK
      await q(`UPDATE public.exchange_rates SET rate = 1000, market_rate = 1000 WHERE id = $1`, [usd]);

      expect((await activeRow('EUR', 'USD')).rate).toBeCloseTo(970 / 1000, 5);
    });

    it('revives a deactivated derived pair at a LOWER rate without tripping the CHECK', async () => {
      await insertProd('EUR', 'CUP', 970);
      const usd = (await insertProd('USD', 'CUP', 940)).rows[0].id;
      await q(`UPDATE public.currencies SET is_active = false WHERE id = $1`, [ids.EUR]);
      expect(await activeRow('EUR', 'USD')).toBeUndefined();
      await q(`UPDATE public.exchange_rates SET rate = 1000, market_rate = 1000 WHERE id = $1`, [usd]);

      await q(`UPDATE public.currencies SET is_active = true WHERE id = $1`, [ids.EUR]);

      expect((await activeRow('EUR', 'USD')).rate).toBeCloseTo(970 / 1000, 5);
    });

    it('uses ONE canonical row per pair when both directions exist and are not exact reciprocals (>= 1 side wins)', async () => {
      // production shape 2026-12-15: 6-decimal inverses carry ~4 significant digits
      await insertProd('CUP', 'USD', 0.001064, { market: 0.001053 });
      await insertProd('USD', 'CUP', 940, { market: 930 });
      await insertProd('CUP', 'EUR', 0.001031);
      await insertProd('EUR', 'CUP', 970);

      expect((await activeRow('EUR', 'USD')).rate).toBeCloseTo(970 / 940, 5); // 1.031915, never 1.032080

      // same answer when the rows were written in the opposite order
      await q(`DELETE FROM public.exchange_rates`);
      await insertProd('EUR', 'CUP', 970);
      await insertProd('CUP', 'EUR', 0.001031);
      await insertProd('USD', 'CUP', 940, { market: 930 });
      await insertProd('CUP', 'USD', 0.001064, { market: 0.001053 });

      expect((await activeRow('EUR', 'USD')).rate).toBeCloseTo(970 / 940, 5);
    });

    it('ignores rates that are not rate_type general', async () => {
      await insertProd('EUR', 'CUP', 970);
      await insertProd('USD', 'CUP', 940, { type: 'orders' });

      expect(await activeRow('EUR', 'USD')).toBeUndefined();
    });

    it('stores derived rows with market_rate = rate and rate_type general', async () => {
      await insertProd('EUR', 'CUP', 970);
      await insertProd('USD', 'CUP', 940);

      const { rows } = await q(
        `SELECT rate::float8 AS rate, market_rate::float8 AS market, rate_type FROM public.exchange_rates
          WHERE is_derived AND is_active AND from_currency_id = $1 AND to_currency_id = $2`,
        [ids.EUR, ids.USD]
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].market).toBeCloseTo(rows[0].rate, 6);
      expect(rows[0].rate_type).toBe('general');
    });
  });
});
