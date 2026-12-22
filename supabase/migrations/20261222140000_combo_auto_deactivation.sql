-- Combo auto-deactivation.
--
-- 1. Deactivating a product switches off every ACTIVE combo that contains it and marks each one with the product
--    that did it (auto_deactivated_by_product_id / auto_deactivated_at). Running out of stock does NOT switch
--    combos off: a combo is already unsellable by stock without touching its is_active flag.
-- 2. The admin can list the marked combos whose components are ALL available again
--    (list_combo_reactivation_candidates) and reactivate them (reactivate_combos). Nothing reactivates by itself.
-- 3. A combo the admin switched off by hand has no marker: it is never touched and never offered.
--
-- "Fully available" = every component product is active and has, over its active and non-expired batches,
-- at least the quantity the combo needs (quantity - reserved_quantity), the same rule reserve_order_inventory uses.
--
-- Additive. Rollback: supabase/rollbacks/20261222140000_combo_auto_deactivation_down.sql

ALTER TABLE public.combo_products
  ADD COLUMN IF NOT EXISTS auto_deactivated_by_product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auto_deactivated_at timestamptz;

COMMENT ON COLUMN public.combo_products.auto_deactivated_by_product_id IS
  'Product whose deactivation switched this combo off. NULL when the combo is on, was switched off by hand, or the product was deleted.';

-- Internal helper: not callable by the API roles.
CREATE OR REPLACE FUNCTION public._combo_is_fully_available(p_combo_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.combo_items WHERE combo_id = p_combo_id)
     AND NOT EXISTS (
       SELECT 1
         FROM public.combo_items ci
         LEFT JOIN public.products p ON p.id = ci.product_id
        WHERE ci.combo_id = p_combo_id
          AND (
            p.id IS NULL
            OR NOT COALESCE(p.is_active, true)
            OR COALESCE((
                 SELECT sum(i.quantity - COALESCE(i.reserved_quantity, 0))
                   FROM public.inventory i
                  WHERE i.product_id = ci.product_id
                    AND COALESCE(i.is_active, true)
                    AND (i.expiry_date IS NULL OR i.expiry_date >= current_date)
               ), 0) < ci.quantity
          )
     );
$function$;

REVOKE ALL ON FUNCTION public._combo_is_fully_available(uuid) FROM PUBLIC, anon, authenticated;

-- Trigger: product off -> its active combos off, marked.
CREATE OR REPLACE FUNCTION public.trg_deactivate_combos_on_product_inactive()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  UPDATE public.combo_products c
     SET is_active = false,
         auto_deactivated_by_product_id = NEW.id,
         auto_deactivated_at = now(),
         updated_at = now()
   WHERE COALESCE(c.is_active, true)
     AND c.id IN (SELECT ci.combo_id FROM public.combo_items ci WHERE ci.product_id = NEW.id);
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_deactivate_combos_on_product_inactive() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS products_deactivate_combos ON public.products;
CREATE TRIGGER products_deactivate_combos
  AFTER UPDATE OF is_active ON public.products
  FOR EACH ROW
  WHEN (COALESCE(OLD.is_active, true) AND NOT COALESCE(NEW.is_active, true))
  EXECUTE FUNCTION public.trg_deactivate_combos_on_product_inactive();

-- Trigger: any reactivation (by hand or through reactivate_combos) clears the marker.
CREATE OR REPLACE FUNCTION public.trg_combo_clear_auto_marker()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  NEW.auto_deactivated_by_product_id := NULL;
  NEW.auto_deactivated_at := NULL;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_combo_clear_auto_marker() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS combo_products_clear_auto_marker ON public.combo_products;
CREATE TRIGGER combo_products_clear_auto_marker
  BEFORE UPDATE OF is_active ON public.combo_products
  FOR EACH ROW
  WHEN (NOT COALESCE(OLD.is_active, true) AND COALESCE(NEW.is_active, true))
  EXECUTE FUNCTION public.trg_combo_clear_auto_marker();

-- Admin: switched-off-by-the-system combos that could go back on sale.
CREATE OR REPLACE FUNCTION public.list_combo_reactivation_candidates()
RETURNS TABLE (
  combo_id uuid,
  name_es text,
  name_en text,
  auto_deactivated_at timestamptz,
  by_product_id uuid,
  by_product_name_es text,
  by_product_name_en text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: admin only' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT c.id, c.name_es, c.name_en, c.auto_deactivated_at,
         bp.id, bp.name_es, bp.name_en
    FROM public.combo_products c
    JOIN public.products bp ON bp.id = c.auto_deactivated_by_product_id
   WHERE NOT COALESCE(c.is_active, true)
     AND public._combo_is_fully_available(c.id)
   ORDER BY c.auto_deactivated_at, c.name_es;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_combo_reactivation_candidates() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_combo_reactivation_candidates() TO authenticated;

-- Admin: reactivate marked combos, re-checking availability on the server. One result row per requested combo.
CREATE OR REPLACE FUNCTION public.reactivate_combos(p_combo_ids uuid[])
RETURNS TABLE (combo_id uuid, reactivated boolean, reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
DECLARE
  v_id uuid;
  v_combo public.combo_products%ROWTYPE;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'forbidden: admin only' USING ERRCODE = '42501';
  END IF;
  IF p_combo_ids IS NULL OR cardinality(p_combo_ids) = 0 THEN
    RETURN;
  END IF;
  IF cardinality(p_combo_ids) > 50 THEN
    RAISE EXCEPTION 'too_many_combos' USING ERRCODE = '22023';
  END IF;

  FOR v_id IN
    SELECT s.id FROM (
      SELECT u.id, min(u.ord) AS ord FROM unnest(p_combo_ids) WITH ORDINALITY AS u(id, ord) GROUP BY u.id
    ) s ORDER BY s.ord
  LOOP
    SELECT * INTO v_combo FROM public.combo_products WHERE id = v_id FOR UPDATE;

    IF NOT FOUND OR COALESCE(v_combo.is_active, true) OR v_combo.auto_deactivated_by_product_id IS NULL THEN
      combo_id := v_id; reactivated := false; reason := 'not_eligible';
    ELSIF NOT public._combo_is_fully_available(v_id) THEN
      combo_id := v_id; reactivated := false; reason := 'not_available';
    ELSE
      UPDATE public.combo_products SET is_active = true, updated_at = now() WHERE id = v_id;
      combo_id := v_id; reactivated := true; reason := NULL;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public.reactivate_combos(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reactivate_combos(uuid[]) TO authenticated;

-- The cart names the components that took a combo off sale. A combo the SYSTEM switched off because of a component
-- (marker set) keeps naming them, otherwise the customer would only see "no longer available" and lose the detail
-- that this very feature makes common. A combo switched off by hand has no marker and still returns nothing.
CREATE OR REPLACE FUNCTION public.get_combo_unavailable_components(p_combo_ids uuid[])
RETURNS TABLE (combo_id uuid, product_id uuid, name_es text, name_en text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
BEGIN
  IF p_combo_ids IS NULL OR cardinality(p_combo_ids) = 0 THEN
    RETURN;
  END IF;
  IF cardinality(p_combo_ids) > 50 THEN
    RAISE EXCEPTION 'too_many_combos' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT ci.combo_id, p.id, p.name_es, p.name_en
    FROM public.combo_products c
    JOIN public.combo_items ci ON ci.combo_id = c.id
    JOIN public.products p ON p.id = ci.product_id
   WHERE c.id = ANY (p_combo_ids)
     AND (COALESCE(c.is_active, true) OR c.auto_deactivated_by_product_id IS NOT NULL)
     AND NOT COALESCE(p.is_active, true)
   ORDER BY ci.combo_id, p.name_es;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_combo_unavailable_components(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_combo_unavailable_components(uuid[]) TO anon, authenticated;

-- One-off: combos that are on today with an inactive component are switched off and marked, so they show up
-- for reactivation once their product comes back. The first inactive component (by name) is the marker.
UPDATE public.combo_products c
   SET is_active = false,
       auto_deactivated_by_product_id = s.product_id,
       auto_deactivated_at = now(),
       updated_at = now()
  FROM (
    SELECT DISTINCT ON (ci.combo_id) ci.combo_id, p.id AS product_id
      FROM public.combo_items ci
      JOIN public.products p ON p.id = ci.product_id
     WHERE NOT COALESCE(p.is_active, true)
     ORDER BY ci.combo_id, p.name_es, p.id
  ) s
 WHERE c.id = s.combo_id
   AND COALESCE(c.is_active, true);
