-- Reserve stock only for items that are still on sale.
--
-- Incident 2026-12-22: ORD-20261222-100121 and -100122 bought a product with is_active = false (and a combo
-- holding it). _order_stock_needs only checked that the product / combo EXISTS; the reserve then looked at
-- the batch stock (inventory.is_active), which stays true when an admin deactivates the product.
--
-- Change: an item is 'invalid' (=> reserve answers reason 'invalid_item', cancels the order inside the same
-- transaction, reserves nothing) when
--   * the product has is_active = false, or
--   * the combo has is_active = false, or
--   * the combo has any component product with is_active = false.
-- A missing is_active (NULL) counts as active, like the inventory checks.
--
-- Scope: only _order_stock_needs, which only _reserve_order_locked uses. consume / release / restock work from
-- order_stock_allocations, so orders reserved before the deactivation keep working. Already-reserved orders
-- return 'already_reserved' before this function runs.
-- Side effect to know: re-reserving an order (admin readjust / reopen) with a now-inactive item is refused.
--
-- Rollback: supabase/rollbacks/20261222120000_reserve_refuses_inactive_items_down.sql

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
                  AND EXISTS (SELECT 1 FROM public.combo_products c
                               WHERE c.id = oi.item_id
                                 AND COALESCE(c.is_active, true)
                                 AND NOT EXISTS (SELECT 1 FROM public.combo_items ci
                                                   JOIN public.products cp ON cp.id = ci.product_id
                                                  WHERE ci.combo_id = c.id
                                                    AND NOT COALESCE(cp.is_active, true))) THEN 'combo'
             WHEN oi.item_type = 'product'
                  AND EXISTS (SELECT 1 FROM public.products p
                               WHERE p.id = oi.item_id AND COALESCE(p.is_active, true)) THEN 'product'
             WHEN oi.item_type = 'product'
                  AND EXISTS (SELECT 1 FROM public.combo_products c
                               WHERE c.id = oi.item_id
                                 AND COALESCE(c.is_active, true)
                                 AND NOT EXISTS (SELECT 1 FROM public.combo_items ci
                                                   JOIN public.products cp ON cp.id = ci.product_id
                                                  WHERE ci.combo_id = c.id
                                                    AND NOT COALESCE(cp.is_active, true))) THEN 'combo'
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
