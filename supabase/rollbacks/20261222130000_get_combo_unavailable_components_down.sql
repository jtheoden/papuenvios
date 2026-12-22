-- Rollback of 20261222130000_get_combo_unavailable_components.sql
-- The cart keeps working without it: the component detail just shows no product names.
DROP FUNCTION IF EXISTS public.get_combo_unavailable_components(uuid[]);
