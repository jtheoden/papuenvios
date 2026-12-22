-- Rollback of 20261222120000_reserve_refuses_inactive_items.sql
-- Restores _order_stock_needs exactly as defined in 20261014190000_atomic_stock_reservation.sql
-- (existence checks only, nothing about the active flag). Orders already refused by the new rule stay cancelled.
-- Grants are unchanged by CREATE OR REPLACE.


-- Stock needed per product. Products are taken as-is; combos are expanded with
-- combo_items.quantity * item quantity. A 'product' item whose id is not a
-- product but IS a combo (items added from the detail page were mislabeled) is
-- treated as a combo. Anything else is reported as invalid_item_id.
CREATE OR REPLACE FUNCTION public._order_stock_needs(p_order_id uuid)
RETURNS TABLE (product_id uuid, qty bigint, invalid_item_id uuid)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  WITH classified AS (
    SELECT oi.item_id,
           oi.quantity,
           CASE
             WHEN oi.item_type = 'combo'
                  AND EXISTS (SELECT 1 FROM public.combo_products c WHERE c.id = oi.item_id) THEN 'combo'
             WHEN oi.item_type = 'product'
                  AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = oi.item_id) THEN 'product'
             WHEN oi.item_type = 'product'
                  AND EXISTS (SELECT 1 FROM public.combo_products c WHERE c.id = oi.item_id) THEN 'combo'
             ELSE 'invalid'
           END AS kind
      FROM public.order_items oi
     WHERE oi.order_id = p_order_id
       AND oi.item_type IN ('product', 'combo')
  ),
  lines AS (
    SELECT c.item_id AS product_id, c.quantity::bigint AS qty, NULL::uuid AS invalid_item_id
      FROM classified c WHERE c.kind = 'product'
    UNION ALL
    SELECT ci.product_id, (c.quantity::bigint * ci.quantity), NULL::uuid
      FROM classified c
      JOIN public.combo_items ci ON ci.combo_id = c.item_id
     WHERE c.kind = 'combo'
    UNION ALL
    SELECT NULL::uuid, c.quantity::bigint, c.item_id
      FROM classified c WHERE c.kind = 'invalid'
  )
  SELECT l.product_id, SUM(l.qty)::bigint, l.invalid_item_id
    FROM lines l
   GROUP BY l.product_id, l.invalid_item_id;
$function$;
