-- Rollback of 20261222140000_combo_auto_deactivation.sql
-- Combos switched off by the system go back on first (they were on before the migration); combos switched off by
-- hand have no marker and stay as they are.
UPDATE public.combo_products SET is_active = true, updated_at = now()
 WHERE auto_deactivated_by_product_id IS NOT NULL AND NOT COALESCE(is_active, true);

DROP TRIGGER IF EXISTS products_deactivate_combos ON public.products;
DROP TRIGGER IF EXISTS combo_products_clear_auto_marker ON public.combo_products;
DROP FUNCTION IF EXISTS public.trg_deactivate_combos_on_product_inactive();
DROP FUNCTION IF EXISTS public.trg_combo_clear_auto_marker();
DROP FUNCTION IF EXISTS public.reactivate_combos(uuid[]);
DROP FUNCTION IF EXISTS public.list_combo_reactivation_candidates();
DROP FUNCTION IF EXISTS public._combo_is_fully_available(uuid);
-- Back to the definition of 20261222130000 (only inactive components of ACTIVE combos).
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

ALTER TABLE public.combo_products
  DROP COLUMN IF EXISTS auto_deactivated_by_product_id,
  DROP COLUMN IF EXISTS auto_deactivated_at;
