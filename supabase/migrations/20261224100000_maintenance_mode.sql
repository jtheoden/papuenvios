-- Maintenance mode: a super_admin can put the whole storefront "under maintenance" with a custom ES/EN message and an
-- optional scheduled reopening. Stored in system_config under the key 'maintenance_mode' (value_json).
--
-- Read path: get_maintenance_mode() is a SECURITY DEFINER function callable by anon, so a logged-out visitor sees the
-- notice WITHOUT any read access to system_config (which holds margins and other business settings). It returns only
-- what the page needs; who enabled it is never exposed.
-- Scheduled reopening needs no job: when auto_disable is set and expected_end_at has passed, `active` is already false.
-- Write path: set_maintenance_mode() re-checks super_admin inside the function.
--
-- Also drops system_config_read_all (created by a previous attempt on production only, never in this repo): it let every
-- logged-in customer read all of system_config, including the profit margins. IF EXISTS, so it is a no-op elsewhere.
--
-- Additive. Rollback: supabase/rollbacks/20261224100000_maintenance_mode_down.sql

-- value_json already exists in production (base schema); this keeps the migration runnable on databases built without it.
ALTER TABLE public.system_config ADD COLUMN IF NOT EXISTS value_json jsonb;

DROP POLICY IF EXISTS system_config_read_all ON public.system_config;

CREATE OR REPLACE FUNCTION public.get_maintenance_mode()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'is_enabled', COALESCE((v ->> 'is_enabled')::boolean, false),
    'active', COALESCE((v ->> 'is_enabled')::boolean, false)
              AND NOT (COALESCE((v ->> 'auto_disable')::boolean, false)
                       AND (v ->> 'expected_end_at') IS NOT NULL
                       AND (v ->> 'expected_end_at')::timestamptz <= now()),
    'message_es', v ->> 'message_es',
    'message_en', v ->> 'message_en',
    'expected_end_at', v ->> 'expected_end_at',
    'auto_disable', COALESCE((v ->> 'auto_disable')::boolean, false)
  )
  FROM (SELECT COALESCE((SELECT value_json FROM public.system_config WHERE key = 'maintenance_mode'), '{}'::jsonb) AS v) s;
$function$;

REVOKE ALL ON FUNCTION public.get_maintenance_mode() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_maintenance_mode() TO anon, authenticated;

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
  IF p_is_enabled AND COALESCE(p_auto_disable, false) AND (p_expected_end_at IS NULL OR p_expected_end_at <= now()) THEN
    RAISE EXCEPTION 'auto reopen needs a future date and time' USING ERRCODE = '22023';
  END IF;
  IF length(COALESCE(p_message_es, '')) > 500 OR length(COALESCE(p_message_en, '')) > 500 THEN
    RAISE EXCEPTION 'message too long (max 500 characters)' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.system_config (key, value_json)
  VALUES (
    'maintenance_mode',
    jsonb_build_object(
      'is_enabled', p_is_enabled,
      'message_es', COALESCE(NULLIF(btrim(p_message_es), ''), 'Estamos realizando mejoras. Volveremos pronto.'),
      'message_en', COALESCE(NULLIF(btrim(p_message_en), ''), 'We are making improvements. We will be back soon.'),
      'enabled_by', CASE WHEN p_is_enabled THEN auth.uid() ELSE NULL END,
      'enabled_at', CASE WHEN p_is_enabled THEN now() ELSE NULL END,
      'expected_end_at', CASE WHEN p_is_enabled THEN p_expected_end_at ELSE NULL END,
      'auto_disable', CASE WHEN p_is_enabled THEN COALESCE(p_auto_disable, false) ELSE false END
    )
  )
  ON CONFLICT (key) DO UPDATE SET
    value_json = jsonb_build_object(
      'is_enabled', p_is_enabled,
      'message_es', COALESCE(NULLIF(btrim(p_message_es), ''), system_config.value_json ->> 'message_es', 'Estamos realizando mejoras. Volveremos pronto.'),
      'message_en', COALESCE(NULLIF(btrim(p_message_en), ''), system_config.value_json ->> 'message_en', 'We are making improvements. We will be back soon.'),
      'enabled_by', CASE WHEN p_is_enabled THEN auth.uid() ELSE NULL END,
      'enabled_at', CASE WHEN p_is_enabled THEN now() ELSE NULL END,
      'expected_end_at', CASE WHEN p_is_enabled THEN p_expected_end_at ELSE NULL END,
      'auto_disable', CASE WHEN p_is_enabled THEN COALESCE(p_auto_disable, false) ELSE false END
    ),
    updated_at = now();

  RETURN public.get_maintenance_mode();
END;
$function$;

REVOKE ALL ON FUNCTION public.set_maintenance_mode(boolean, text, text, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_maintenance_mode(boolean, text, text, timestamptz, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
