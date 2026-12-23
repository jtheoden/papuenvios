-- Combo prices follow their products.
--
-- Until now combo_products.base_total_price (the stored cost the public price comes from:
-- final_price = round(base_total_price * (1 + profit_margin / 100), 2)) was only recalculated when an admin
-- created or edited the combo. Changing a product's price left every combo that contains it stale.
--
-- Rule: when products.base_price changes, every combo containing the product (active or not) moves by
--   (new_price - old_price) * quantity_of_that_product_in_the_combo
-- in base_total_price. The combo's own profit_margin is applied afterwards, as always.
--
-- Why a delta and not "recompute the sum": real data had combos whose base_total_price sits 5-25 % above the sum
-- of their products (see 20261110100000_catalog_cost_cup_reprice.sql). A delta keeps that premium/discount, changes
-- nothing at deploy time (no backfill), and is symmetric: setting the product back restores the combo exactly
-- (except when the floor at 0 clips a result).
--
-- Not applied (the combo is left alone):
--   * during a catalog reprice (app.catalog_reprice = 'on'): apply_catalog_reprice already rescales the combos itself;
--   * when base_currency_id changes: a delta across currencies is meaningless (the admin form already refuses
--     components outside the base currency).
--
-- Additive. Rollback: supabase/rollbacks/20261223100000_combo_price_follows_products_down.sql

CREATE OR REPLACE FUNCTION public.trg_sync_combo_price_on_product_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_delta numeric;
BEGIN
  IF current_setting('app.catalog_reprice', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.base_currency_id IS DISTINCT FROM OLD.base_currency_id THEN
    RETURN NEW;
  END IF;

  v_delta := COALESCE(NEW.base_price, 0) - COALESCE(OLD.base_price, 0);
  IF v_delta = 0 THEN
    RETURN NEW;
  END IF;

  -- Lock the affected combos in a fixed order so two product updates touching the same combos cannot deadlock.
  PERFORM 1
     FROM public.combo_products c
    WHERE c.id IN (SELECT ci.combo_id FROM public.combo_items ci WHERE ci.product_id = NEW.id)
    ORDER BY c.id
      FOR UPDATE;

  -- A product listed twice in one combo counts by its total quantity.
  UPDATE public.combo_products c
     SET base_total_price = GREATEST(0, round(c.base_total_price + v_delta * q.qty, 2)),
         updated_at = now()
    FROM (
      SELECT ci.combo_id, sum(ci.quantity) AS qty
        FROM public.combo_items ci
       WHERE ci.product_id = NEW.id
       GROUP BY ci.combo_id
    ) q
   WHERE c.id = q.combo_id;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_sync_combo_price_on_product_price() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS products_sync_combo_price ON public.products;
CREATE TRIGGER products_sync_combo_price
  AFTER UPDATE OF base_price ON public.products
  FOR EACH ROW
  WHEN (OLD.base_price IS DISTINCT FROM NEW.base_price)
  EXECUTE FUNCTION public.trg_sync_combo_price_on_product_price();
