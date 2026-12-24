-- Maintenance Mode
-- Allows super_admin to put the entire site in maintenance mode
-- When enabled, all users except super_admin see a maintenance page

BEGIN;

-- Ensure system_config table exists (should already exist from business_status migration)
CREATE TABLE IF NOT EXISTS public.system_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text UNIQUE NOT NULL,
  value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- RLS on system_config (idempotent)
ALTER TABLE public.system_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS system_config_read_all ON public.system_config;
CREATE POLICY system_config_read_all ON public.system_config
  FOR SELECT USING (true);

DROP POLICY IF EXISTS system_config_write_super_admin ON public.system_config;
CREATE POLICY system_config_write_super_admin ON public.system_config
  FOR ALL USING ((SELECT public.is_super_admin()));

-- Set maintenance mode RPC (super_admin only)
CREATE OR REPLACE FUNCTION public.set_maintenance_mode(
  p_is_enabled boolean,
  p_message_es text DEFAULT NULL,
  p_message_en text DEFAULT NULL,
  p_expected_end_at timestamptz DEFAULT NULL,
  p_auto_disable boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT (SELECT public.is_super_admin()) THEN
    RAISE EXCEPTION 'forbidden: super_admin only' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.system_config (key, value_json)
  VALUES (
    'maintenance_mode',
    jsonb_build_object(
      'is_enabled', p_is_enabled,
      'message_es', COALESCE(p_message_es, 'Estamos realizando mejoras. Volveremos pronto.'),
      'message_en', COALESCE(p_message_en, 'We are making improvements. We will be back soon.'),
      'enabled_by', CASE WHEN p_is_enabled THEN auth.uid() ELSE NULL END,
      'enabled_at', CASE WHEN p_is_enabled THEN now() ELSE NULL END,
      'disabled_at', CASE WHEN NOT p_is_enabled THEN now() ELSE NULL END,
      'expected_end_at', CASE WHEN p_is_enabled THEN p_expected_end_at ELSE NULL END,
      'auto_disable', CASE WHEN p_is_enabled THEN COALESCE(p_auto_disable, false) ELSE false END
    )
  )
  ON CONFLICT (key)
  DO UPDATE SET
    value_json = jsonb_build_object(
      'is_enabled', p_is_enabled,
      'message_es', COALESCE(p_message_es, system_config.value_json->>'message_es', 'Estamos realizando mejoras. Volveremos pronto.'),
      'message_en', COALESCE(p_message_en, system_config.value_json->>'message_en', 'We are making improvements. We will be back soon.'),
      'enabled_by', CASE WHEN p_is_enabled THEN auth.uid() ELSE NULL END,
      'enabled_at', CASE WHEN p_is_enabled THEN now() ELSE system_config.value_json->'enabled_at' END,
      'disabled_at', CASE WHEN NOT p_is_enabled THEN now() ELSE NULL END,
      'expected_end_at', CASE WHEN p_is_enabled THEN p_expected_end_at ELSE NULL END,
      'auto_disable', CASE WHEN p_is_enabled THEN COALESCE(p_auto_disable, false) ELSE false END
    ),
    updated_at = now()
  RETURNING value_json INTO v_result;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_maintenance_mode(boolean, text, text, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_maintenance_mode(boolean, text, text, timestamptz, boolean) TO authenticated;

COMMENT ON FUNCTION public.set_maintenance_mode IS 'Enable/disable site maintenance mode. Super_admin only.';

NOTIFY pgrst, 'reload schema';

COMMIT;
