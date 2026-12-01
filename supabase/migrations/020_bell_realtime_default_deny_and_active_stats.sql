-- =============================================================================
-- Migration 020:
--   1. Enable Supabase Realtime on `public.credential_reset_requests`
--   2. Enforce Default-Deny on sub-webapps for ALL accounts (incl. SUPERADMIN)
--      while preserving existing `user_app_permissions` rows (Option ก)
--   3. Restrict `fn_dashboard_stats()` headcount & charts strictly to working
--      personnel (`ACTIVE` = ปฏิบัติราชการ, `SECONDED` = ช่วยราชการ)
-- =============================================================================

-- 1. Enable Realtime publication for instant Notification Bell updates
ALTER TABLE public.credential_reset_requests REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'credential_reset_requests'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.credential_reset_requests;
    END IF;
  END IF;
END $$;

-- 2. Default-Deny for all sub-webapps: disable auto_grant_on_provision
UPDATE public.webapps
SET auto_grant_on_provision = false
WHERE auto_grant_on_provision = true;

-- 3. Update fn_get_my_apps(): remove SUPERADMIN auto-bypass (every account must have explicit user_app_permissions)
CREATE OR REPLACE FUNCTION public.fn_get_my_apps()
RETURNS TABLE (
  webapp_id uuid,
  app_code text,
  name text,
  description text,
  url text,
  icon text,
  icon_url text,
  color text,
  status text,
  role_code text,
  role_name_th text,
  role_color text,
  hierarchy_level integer,
  expires_at timestamptz,
  scope_level_no smallint,
  scope_org_unit_id uuid,
  scope_org_unit_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    w.id,
    w.app_code,
    w.name,
    w.description,
    w.url,
    w.icon,
    w.icon_url,
    w.color,
    w.status,
    wr.role_code,
    wr.role_name_th,
    wr.color_hex,
    wr.hierarchy_level,
    uap.expires_at,
    uap.scope_level_no,
    uap.org_unit_id,
    so.name_th
  FROM public.user_app_permissions uap
  JOIN public.webapps w ON w.id = uap.webapp_id
  JOIN public.webapp_roles wr ON wr.id = uap.webapp_role_id
  LEFT JOIN public.org_units so ON so.id = uap.org_unit_id
  WHERE uap.user_id = auth.uid()
    AND uap.is_allowed = true
    AND (uap.expires_at IS NULL OR uap.expires_at > now())
    AND w.status <> 'DISABLED'
    AND wr.is_active = true
  ORDER BY w.sort_order, w.name;
$$;
GRANT EXECUTE ON FUNCTION public.fn_get_my_apps() TO authenticated;

-- 4. Update fn_dashboard_stats(): strictly count working personnel [ปฏิบัติราชการ (ACTIVE), ช่วยราชการ (SECONDED)]
CREATE OR REPLACE FUNCTION public.fn_dashboard_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_res jsonb;
BEGIN
  WITH working_personnel AS (
    SELECT
      d.*,
      upper(COALESCE(li.code, '')) AS status_code
    FROM public.v_personnel_directory d
    LEFT JOIN public.lookup_items li ON li.id = d.status_id
    WHERE upper(COALESCE(li.code, '')) IN ('ACTIVE', 'SECONDED')
       OR trim(COALESCE(d.status_name, '')) IN ('ปฏิบัติราชการ', 'ช่วยราชการ')
  )
  SELECT jsonb_build_object(
    'total_personnel', (SELECT count(*) FROM working_personnel),
    'active_personnel', (
      SELECT count(*)
      FROM working_personnel
      WHERE status_code = 'ACTIVE' OR trim(COALESCE(status_name, '')) = 'ปฏิบัติราชการ'
    ),
    'seconded_personnel', (
      SELECT count(*)
      FROM working_personnel
      WHERE status_code = 'SECONDED' OR trim(COALESCE(status_name, '')) = 'ช่วยราชการ'
    ),
    'total_users', (SELECT count(*) FROM public.v_users_scoped),
    'pending_reset_requests', (SELECT count(*) FROM public.credential_reset_requests WHERE status = 'PENDING'),
    'total_webapps', (SELECT count(*) FROM public.webapps WHERE status = 'ACTIVE'),
    'drivers_count', 0,
    'approvers_count', (
      SELECT count(*)
      FROM public.v_personnel_approvers a
      JOIN working_personnel wp ON wp.id = a.id
    ),
    'executive_duties_count', (
      SELECT count(DISTINCT ed.personnel_id)
      FROM public.personnel_executive_duties ed
      JOIN working_personnel wp ON wp.id = ed.personnel_id
      WHERE ed.end_date IS NULL
    ),
    'personnel_by_office', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('name', COALESCE(office_name, 'ไม่ระบุสังกัด'), 'count', cnt) ORDER BY cnt DESC)
       FROM (SELECT office_name, count(*)::integer AS cnt FROM working_personnel GROUP BY office_name LIMIT 10) t1),
      '[]'::jsonb
    ),
    'personnel_by_position_type', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('name', COALESCE(pt_name, 'ไม่ระบุ'), 'color', COALESCE(pt_color, '#00744B'), 'count', cnt) ORDER BY cnt DESC)
       FROM (
         SELECT wp.position_type_name AS pt_name, pt.color_hex AS pt_color, count(*)::integer AS cnt
         FROM working_personnel wp
         LEFT JOIN public.position_types pt ON pt.id = wp.position_type_id
         GROUP BY wp.position_type_name, pt.color_hex
       ) t2),
      '[]'::jsonb
    ),
    'recent_audits', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('id', id, 'action', action, 'entity_type', entity_type, 'cid_masked', cid_masked, 'created_at', created_at))
       FROM (SELECT id, action, entity_type, cid_masked, created_at FROM public.audit_logs ORDER BY created_at DESC LIMIT 8) t3),
      '[]'::jsonb
    )
  ) INTO v_res;

  RETURN v_res;
END;
$$;
GRANT EXECUTE ON FUNCTION public.fn_dashboard_stats() TO authenticated;
