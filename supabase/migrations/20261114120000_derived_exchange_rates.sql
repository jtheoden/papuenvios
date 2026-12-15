-- ============================================================================
-- Derived exchange rates: one configured rate makes a currency convertible with every other active currency.
--                                                                                  PREPARED, NOT APPLIED
-- ============================================================================
-- WHY
--   With EUR->CUP and USD->CUP configured there is no EUR<->USD row, and the app reads DIRECT/INVERSE pairs only
--   (it fails closed on purpose: no invented rates), so the catalog showed "price unavailable" in EUR. Server RPCs
--   (remittance quote, order sealing) also read the direct pair, so the missing pair must exist IN the table.
--
-- WHAT
--   1. exchange_rates.is_derived boolean NOT NULL DEFAULT false: marks rows maintained by this mechanism.
--   2. public._derived_rate_targets(): the rates every ACTIVE currency pair should have, computed from the owner's
--      configured rows only (is_derived = false, active, either direction) through the SHORTEST chain of configured
--      pairs (any number of hops, ties broken by currency codes: deterministic). Derived rows never feed other
--      derived rows, so there is no feedback loop.
--        EUR->USD = EUR->CUP / USD->CUP ;  TST->EUR = TST->USD x USD->CUP / EUR->CUP (3 hops) ...
--   3. public.refresh_derived_exchange_rates(): makes the derived rows match the targets: updates changed ones,
--      deactivates the ones no longer derivable, inserts the missing ones (both directions). Serialized with an
--      advisory lock, idempotent, SECURITY DEFINER (RLS: only a super_admin writes rates, the mechanism must not
--      depend on who triggered it). Returns the number of rows it changed.
--   4. Triggers that run it after EVERY write: exchange_rates INSERT/UPDATE/DELETE and currencies
--      INSERT/UPDATE OF is_active/DELETE (statement level, so a pair save refreshes once per statement).
--   5. Guard trigger: a row edited by hand (rate changed) stops being derived and becomes the owner's; the
--      client can never create a derived row.
--
-- RULES
--   * A pair the owner configured (active, either direction) is never derived or overwritten.
--   * USD->EUR is never derived: it is the Bizum central operative rate, owner-managed (only the DIRECT pair
--     counts, see bizumFxAndAccounts tests). EUR->USD is derived, and the client reads USD->EUR as 1/rate.
--   * Rates are rounded to 6 decimals (column scale) and skipped when they round to 0.
--   * market_rate (production drift: NOT NULL numeric(20,6), CHECK rate >= market_rate) is set equal to rate on
--     derived rows, in the SAME statement that writes rate, when the column exists.
--   * Only the owner's rate_type = 'general' rows feed the derivation; derived rows are 'general' (column default).
--   * Parallel rows of one pair (the owner stores both directions) collapse to ONE canonical row: the direction >= 1
--     (most significant digits), then newest effective_date, then id.
--   * Known limit: an INACTIVE manual row of the same pair and same day blocks that day's derived insert (the
--     upsert only ever touches derived rows); the pair is derived again from the next day or once that row is removed.
--     The refresh does not rely on any unique constraint (no ON CONFLICT).
--     Two concurrent transactions writing the same pair can hit exchange_rates_one_active_per_pair (23505): retry.
--
-- DATA
--   Adds one column (metadata-only default) and, at the end, ONE refresh that INSERTS the missing derived rows.
--   No existing row is modified or deleted by the migration.
--
-- ROLLBACK: supabase/rollbacks/20261114120000_derived_exchange_rates_down.sql
-- APPLY: owner approval required (production financial table + DDL).
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. Marker column (guarded by a catalog check: no lock when it already exists).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'exchange_rates' AND column_name = 'is_derived'
  ) THEN
    ALTER TABLE public.exchange_rates ADD COLUMN is_derived boolean NOT NULL DEFAULT false;
  END IF;
END
$$;

-- 2. Targets: what every ordered pair of active currencies should have.
CREATE OR REPLACE FUNCTION public._derived_rate_targets()
RETURNS TABLE (from_currency_id uuid, to_currency_id uuid, rate numeric)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  WITH RECURSIVE
  cur AS (
    SELECT c.id, c.code FROM public.currencies c WHERE c.is_active
  ),
  -- Only the owner's GENERAL rates feed the derivation (orders/remittances rates are operative variants).
  raw AS (
    SELECT er.from_currency_id AS a, er.to_currency_id AS b, er.rate::numeric AS r,
           er.effective_date AS d, er.id
      FROM public.exchange_rates er
     WHERE er.is_active AND NOT er.is_derived AND er.rate > 0
       AND COALESCE(er.rate_type, 'general') = 'general'
       AND er.from_currency_id IN (SELECT id FROM cur)
       AND er.to_currency_id IN (SELECT id FROM cur)
  ),
  -- ONE canonical row per unordered pair: the owner stores both directions (rounded to 6 decimals, so they are not
  -- exact reciprocals). The direction >= 1 keeps the most significant digits (1/940 = 0.001064 keeps 4); the other one
  -- is recomputed from it. Ties: newest effective_date, then id (deterministic).
  manual AS (
    SELECT DISTINCT ON (LEAST(a, b), GREATEST(a, b)) a, b, r
      FROM raw
     ORDER BY LEAST(a, b), GREATEST(a, b), (r >= 1) DESC, d DESC, id
  ),
  edges AS (
    SELECT a, b, r FROM manual
    UNION ALL
    SELECT b, a, 1 / r FROM manual
  ),
  walk AS (
    SELECT a AS src, b AS dst, r AS rate, 1 AS hops, ARRAY[a, b] AS path FROM edges
    UNION ALL
    SELECT w.src, e.b, w.rate * e.r, w.hops + 1, w.path || e.b
      FROM walk w
      JOIN edges e ON e.a = w.dst
     WHERE NOT e.b = ANY (w.path) AND w.hops < 5
  ),
  best AS (
    SELECT DISTINCT ON (w.src, w.dst) w.src, w.dst, w.rate
      FROM walk w
     ORDER BY w.src, w.dst, w.hops,
              (SELECT string_agg(c.code, '>' ORDER BY u.ord)
                 FROM unnest(w.path) WITH ORDINALITY AS u(id, ord)
                 JOIN cur c ON c.id = u.id)
  )
  SELECT b.src, b.dst, round(b.rate, 6)
    FROM best b
    JOIN cur cs ON cs.id = b.src
    JOIN cur cd ON cd.id = b.dst
   WHERE b.src <> b.dst
     AND round(b.rate, 6) > 0
     AND b.rate < 1000000000
     -- the owner's pair (either direction) is never derived
     AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.a = b.src AND e.b = b.dst)
     -- USD->EUR is the Bizum central operative rate: owner-managed only
     AND NOT (cs.code = 'USD' AND cd.code = 'EUR')
$fn$;

-- 3. Refresh: make the derived rows match the targets.
CREATE OR REPLACE FUNCTION public.refresh_derived_exchange_rates()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_has_market boolean;
  v_set text := 'rate = t.rate';
  v_changed integer := 0;
  v_n integer;
  v_cols text := '';
  v_vals text := '';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('exchange_rates_derived_refresh'));
  PERFORM set_config('app.derived_refresh', 'on', true);

  v_has_market := EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'exchange_rates' AND column_name = 'market_rate'
  );

  -- market_rate (production: NOT NULL, CHECK rate >= market_rate, immediate) always moves WITH rate in one statement:
  -- writing rate first would violate the CHECK whenever a derived rate goes down.
  IF v_has_market THEN
    v_set := 'rate = t.rate, market_rate = t.rate';
  END IF;

  -- a) still derivable, value changed
  EXECUTE format($q$
    UPDATE public.exchange_rates er
       SET %s
      FROM public._derived_rate_targets() t
     WHERE er.is_active AND er.is_derived
       AND er.from_currency_id = t.from_currency_id AND er.to_currency_id = t.to_currency_id
       AND er.rate IS DISTINCT FROM t.rate
  $q$, v_set);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_changed := v_changed + v_n;

  -- b) no longer derivable (source gone, currency inactive, the owner configured the pair): deactivate
  UPDATE public.exchange_rates er
     SET is_active = false
   WHERE er.is_active AND er.is_derived
     AND NOT EXISTS (
       SELECT 1 FROM public._derived_rate_targets() t
        WHERE t.from_currency_id = er.from_currency_id AND t.to_currency_id = er.to_currency_id
     );
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_changed := v_changed + v_n;

  -- c) missing. No ON CONFLICT: the mechanism must not depend on a unique constraint being there.
  --    c1) revive today's inactive derived row of the pair; c2) otherwise insert. A same-day row of the owner
  --    (even inactive) is never touched: the pair is derived again from the next day.
  EXECUTE format($q$
    UPDATE public.exchange_rates er
       SET %s, is_active = true
      FROM public._derived_rate_targets() t
     WHERE er.is_derived AND NOT er.is_active AND er.effective_date = CURRENT_DATE
       AND er.from_currency_id = t.from_currency_id AND er.to_currency_id = t.to_currency_id
       AND NOT EXISTS (
         SELECT 1 FROM public.exchange_rates a
          WHERE a.is_active AND a.from_currency_id = t.from_currency_id AND a.to_currency_id = t.to_currency_id
       )
  $q$, v_set);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_changed := v_changed + v_n;

  IF v_has_market THEN
    v_cols := ', market_rate';
    v_vals := ', t.rate';
  END IF;
  EXECUTE format($q$
    INSERT INTO public.exchange_rates
      (from_currency_id, to_currency_id, rate, effective_date, is_active, is_derived%s)
    SELECT t.from_currency_id, t.to_currency_id, t.rate, CURRENT_DATE, true, true%s
      FROM public._derived_rate_targets() t
     WHERE NOT EXISTS (
       SELECT 1 FROM public.exchange_rates er
        WHERE er.from_currency_id = t.from_currency_id AND er.to_currency_id = t.to_currency_id
          AND (er.is_active OR er.effective_date = CURRENT_DATE)
     )
  $q$, v_cols, v_vals);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_changed := v_changed + v_n;

  PERFORM set_config('app.derived_refresh', 'off', true);
  RETURN v_changed;
END
$fn$;

REVOKE ALL ON FUNCTION public._derived_rate_targets() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.refresh_derived_exchange_rates() FROM PUBLIC, anon, authenticated, service_role;

-- 4. Triggers: run it after every write (statement level; the refresh's own writes are ignored).
CREATE OR REPLACE FUNCTION public.exchange_rates_refresh_derived_trg()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF current_setting('app.derived_refresh', true) IS DISTINCT FROM 'on' THEN
    PERFORM public.refresh_derived_exchange_rates();
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION public.exchange_rates_refresh_derived_trg() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS exchange_rates_refresh_derived_ins ON public.exchange_rates;
CREATE TRIGGER exchange_rates_refresh_derived_ins AFTER INSERT ON public.exchange_rates
  FOR EACH STATEMENT EXECUTE FUNCTION public.exchange_rates_refresh_derived_trg();
DROP TRIGGER IF EXISTS exchange_rates_refresh_derived_upd ON public.exchange_rates;
CREATE TRIGGER exchange_rates_refresh_derived_upd AFTER UPDATE ON public.exchange_rates
  FOR EACH STATEMENT EXECUTE FUNCTION public.exchange_rates_refresh_derived_trg();
DROP TRIGGER IF EXISTS exchange_rates_refresh_derived_del ON public.exchange_rates;
CREATE TRIGGER exchange_rates_refresh_derived_del AFTER DELETE ON public.exchange_rates
  FOR EACH STATEMENT EXECUTE FUNCTION public.exchange_rates_refresh_derived_trg();

DROP TRIGGER IF EXISTS currencies_refresh_derived_ins ON public.currencies;
CREATE TRIGGER currencies_refresh_derived_ins AFTER INSERT ON public.currencies
  FOR EACH STATEMENT EXECUTE FUNCTION public.exchange_rates_refresh_derived_trg();
DROP TRIGGER IF EXISTS currencies_refresh_derived_upd ON public.currencies;
CREATE TRIGGER currencies_refresh_derived_upd AFTER UPDATE OF is_active ON public.currencies
  FOR EACH STATEMENT EXECUTE FUNCTION public.exchange_rates_refresh_derived_trg();
DROP TRIGGER IF EXISTS currencies_refresh_derived_del ON public.currencies;
CREATE TRIGGER currencies_refresh_derived_del AFTER DELETE ON public.currencies
  FOR EACH STATEMENT EXECUTE FUNCTION public.exchange_rates_refresh_derived_trg();

-- 5. Guard: only the mechanism creates derived rows; a hand edit of the rate makes the row the owner's.
CREATE OR REPLACE FUNCTION public.exchange_rates_derived_guard_trg()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF current_setting('app.derived_refresh', true) IS DISTINCT FROM 'on' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.is_derived := false;
      -- the owner's rate supersedes the mechanism's: clear its rows of this directed pair (an active one would hit
      -- exchange_rates_one_active_per_pair, a same-day one unique_currency_pair_date)
      -- (statement triggers are muted meanwhile: a refresh here would re-create the row before the owner's lands;
      -- the AFTER INSERT statement trigger refreshes right after)
      PERFORM set_config('app.derived_refresh', 'on', true);
      DELETE FROM public.exchange_rates er
       WHERE er.is_derived
         AND er.from_currency_id = NEW.from_currency_id AND er.to_currency_id = NEW.to_currency_id
         AND (er.is_active OR er.effective_date = NEW.effective_date);
      PERFORM set_config('app.derived_refresh', 'off', true);
    ELSIF OLD.is_derived AND NEW.rate IS DISTINCT FROM OLD.rate THEN
      NEW.is_derived := false;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.exchange_rates_derived_guard_trg() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS exchange_rates_derived_guard ON public.exchange_rates;
CREATE TRIGGER exchange_rates_derived_guard BEFORE INSERT OR UPDATE ON public.exchange_rates
  FOR EACH ROW EXECUTE FUNCTION public.exchange_rates_derived_guard_trg();

-- 6. First fill: inserts the derived rows the current configuration already implies.
SELECT public.refresh_derived_exchange_rates();

COMMIT;
