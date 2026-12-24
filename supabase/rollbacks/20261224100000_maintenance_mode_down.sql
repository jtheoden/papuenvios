-- Removes the maintenance-mode read function and switches maintenance off. set_maintenance_mode is left in place:
-- production already had a compatible version before this migration (rolling it back would not restore a known state).
DELETE FROM public.system_config WHERE key = 'maintenance_mode';
DROP FUNCTION IF EXISTS public.get_maintenance_mode();
-- system_config_read_all is intentionally NOT recreated: it exposed all business settings to every logged-in user.
