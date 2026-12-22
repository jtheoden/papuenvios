-- Combos waiting only for the admin's reactivation.
--
-- Why: when the product that made the system switch a combo off is back (active, with stock), the combo is still
-- off until an admin reactivates it. The cart then had nothing to name and showed the generic "no longer available".
-- This tells the cart which of ITS combos are in that state so it can say the products are back and the combo returns soon.
--
-- What it exposes: only ids taken from the list the caller passed in (the cart already has them), and only those the
-- system switched off whose components are ALL available (same rule as reactivate_combos). No names, prices or stock.
-- Combos switched off by hand (no marker), active combos and unknown ids return nothing.
-- Limit: at most 50 combo ids per call.
--
-- Additive. Rollback: supabase/rollbacks/20261222150000_get_combos_awaiting_reactivation_down.sql

CREATE OR REPLACE FUNCTION public.get_combos_awaiting_reactivation(p_combo_ids uuid[])
RETURNS TABLE (combo_id uuid)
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
  SELECT c.id
    FROM public.combo_products c
   WHERE c.id = ANY (p_combo_ids)
     AND NOT COALESCE(c.is_active, true)
     AND c.auto_deactivated_by_product_id IS NOT NULL
     AND public._combo_is_fully_available(c.id)
   ORDER BY c.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_combos_awaiting_reactivation(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_combos_awaiting_reactivation(uuid[]) TO anon, authenticated;
