-- Rollback of 20261223100000_combo_price_follows_products.sql
-- Stops the propagation; prices already propagated stay as they are (set the products back to undo them).
DROP TRIGGER IF EXISTS products_sync_combo_price ON public.products;
DROP FUNCTION IF EXISTS public.trg_sync_combo_price_on_product_price();
