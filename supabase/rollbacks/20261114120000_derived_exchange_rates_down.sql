-- Rollback of 20261114120000_derived_exchange_rates.sql
-- Removes the mechanism and the rows it created (is_derived = true only: the owner's rows are never touched).
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS exchange_rates_refresh_derived_ins ON public.exchange_rates;
DROP TRIGGER IF EXISTS exchange_rates_refresh_derived_upd ON public.exchange_rates;
DROP TRIGGER IF EXISTS exchange_rates_refresh_derived_del ON public.exchange_rates;
DROP TRIGGER IF EXISTS exchange_rates_derived_guard ON public.exchange_rates;
DROP TRIGGER IF EXISTS currencies_refresh_derived_ins ON public.currencies;
DROP TRIGGER IF EXISTS currencies_refresh_derived_upd ON public.currencies;
DROP TRIGGER IF EXISTS currencies_refresh_derived_del ON public.currencies;

DROP FUNCTION IF EXISTS public.exchange_rates_refresh_derived_trg();
DROP FUNCTION IF EXISTS public.exchange_rates_derived_guard_trg();
DROP FUNCTION IF EXISTS public.refresh_derived_exchange_rates();
DROP FUNCTION IF EXISTS public._derived_rate_targets();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'exchange_rates' AND column_name = 'is_derived') THEN
    DELETE FROM public.exchange_rates WHERE is_derived;
  END IF;
END
$$;
ALTER TABLE public.exchange_rates DROP COLUMN IF EXISTS is_derived;

COMMIT;
