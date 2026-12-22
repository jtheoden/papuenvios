-- Names of the components of a combo that are no longer on sale.
--
-- Why: the cart tells the customer when a combo cannot be bought. To say exactly WHICH product of the combo
-- is missing it needs the product name, but the public catalog hides inactive products (RLS
-- products_select_public: is_active = true OR is_admin_user()), so the client cannot read it.
--
-- What it exposes: only (combo_id, product_id, name_es, name_en) of the INACTIVE components of ACTIVE combos.
-- Nothing else about the product (prices, stock, SKU, cost). Combos that are off sale return nothing.
-- It does not widen RLS: the products table stays unreadable for anon.
-- Limit: at most 50 combo ids per call (a cart never holds that many), so it cannot be used to sweep the catalog.
--
-- Rollback: supabase/rollbacks/20261222130000_get_combo_unavailable_components_down.sql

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
     AND COALESCE(c.is_active, true)
     AND NOT COALESCE(p.is_active, true)
   ORDER BY ci.combo_id, p.name_es;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_combo_unavailable_components(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_combo_unavailable_components(uuid[]) TO anon, authenticated;
