-- =============================================================================
-- Migration 019: Standard 3-Role Webapp Permissions & Per-Webapp Admin Scope
-- - Every webapp uses 3 canonical roles: SUPERADMIN (90), ADMIN (50), USER (10)
-- - Per-webapp visibility scope stored directly on `public.user_app_permissions`:
--     scope_level_no (2 = สำนักงาน/กอง, 3 = ส่วน/ฝ่าย), org_unit_id
-- - Action/feature permissions remain decoupled inside each sub-app.
-- =============================================================================

-- 1. Add per-webapp visibility scope columns to public.user_app_permissions
ALTER TABLE public.user_app_permissions
  ADD COLUMN IF NOT EXISTS scope_level_no smallint,
  ADD COLUMN IF NOT EXISTS org_unit_id uuid REFERENCES public.org_units(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_app_permissions_scope_level'
  ) THEN
    ALTER TABLE public.user_app_permissions
      ADD CONSTRAINT chk_user_app_permissions_scope_level
      CHECK (scope_level_no IS NULL OR scope_level_no IN (2, 3));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_user_app_perm_scope
  ON public.user_app_permissions(webapp_id, scope_level_no, org_unit_id);

-- 2. Ensure every existing webapp has the 3 canonical roles (SUPERADMIN, ADMIN, USER)
DO $$
DECLARE
  v_w record;
  v_sa_id uuid;
  v_adm_id uuid;
  v_usr_id uuid;
BEGIN
  FOR v_w IN SELECT id FROM public.webapps LOOP
    INSERT INTO public.webapp_roles (
      webapp_id, role_code, role_name_th, description, hierarchy_level, color_hex,
      is_default_on_grant, is_app_admin, allow_scoped_admin_grant, sort_order, is_active
    ) VALUES (
      v_w.id, 'SUPERADMIN', 'SuperAdmin',
      'ผู้ดูแลสูงสุดของแอปย่อย (มองเห็นข้อมูลทั้งหมด — กำหนดอำนาจการกระทำเพิ่มเติมในแอปย่อย)',
      90, '#BE123C', false, true, false, 1, true
    )
    ON CONFLICT (webapp_id, role_code) DO UPDATE SET
      role_name_th = COALESCE(NULLIF(trim(public.webapp_roles.role_name_th), ''), EXCLUDED.role_name_th),
      hierarchy_level = 90,
      is_app_admin = true,
      allow_scoped_admin_grant = false,
      sort_order = 1,
      is_active = true
    RETURNING id INTO v_sa_id;

    INSERT INTO public.webapp_roles (
      webapp_id, role_code, role_name_th, description, hierarchy_level, color_hex,
      is_default_on_grant, is_app_admin, allow_scoped_admin_grant, sort_order, is_active
    ) VALUES (
      v_w.id, 'ADMIN', 'Admin',
      'ผู้ดูแลระดับหน่วยงานของแอปย่อย (กำหนดขอบเขตการมองเห็น: สำนักงาน/กอง หรือ ส่วน/ฝ่าย)',
      50, '#D97706', false, false, false, 2, true
    )
    ON CONFLICT (webapp_id, role_code) DO UPDATE SET
      role_name_th = COALESCE(NULLIF(trim(public.webapp_roles.role_name_th), ''), EXCLUDED.role_name_th),
      hierarchy_level = 50,
      is_app_admin = false,
      allow_scoped_admin_grant = false,
      sort_order = 2,
      is_active = true
    RETURNING id INTO v_adm_id;

    INSERT INTO public.webapp_roles (
      webapp_id, role_code, role_name_th, description, hierarchy_level, color_hex,
      is_default_on_grant, is_app_admin, allow_scoped_admin_grant, sort_order, is_active
    ) VALUES (
      v_w.id, 'USER', 'User',
      'ผู้ใช้งานทั่วไปของแอปย่อย (อำนาจการเข้าถึงหรือกระทำกำหนดเพิ่มเติมภายในแอปย่อย)',
      10, '#00744B', true, false, true, 3, true
    )
    ON CONFLICT (webapp_id, role_code) DO UPDATE SET
      role_name_th = COALESCE(NULLIF(trim(public.webapp_roles.role_name_th), ''), EXCLUDED.role_name_th),
      hierarchy_level = 10,
      is_default_on_grant = true,
      is_app_admin = false,
      allow_scoped_admin_grant = true,
      sort_order = 3,
      is_active = true
    RETURNING id INTO v_usr_id;

    -- Safely remap legacy non-standard roles (if any) to the 3 canonical roles
    UPDATE public.user_app_permissions uap
    SET webapp_role_id = CASE
      WHEN wr.is_app_admin = true OR wr.hierarchy_level >= 90 OR upper(wr.role_code) = 'APP_ADMIN' THEN v_sa_id
      WHEN wr.hierarchy_level >= 50 OR upper(wr.role_code) LIKE '%ADMIN%' THEN v_adm_id
      ELSE v_usr_id
    END
    FROM public.webapp_roles wr
    WHERE uap.webapp_role_id = wr.id
      AND uap.webapp_id = v_w.id
      AND upper(wr.role_code) NOT IN ('SUPERADMIN', 'ADMIN', 'USER');

    -- Remove unused legacy non-standard roles; deactivate any remaining
    DELETE FROM public.webapp_roles wr
    WHERE wr.webapp_id = v_w.id
      AND upper(wr.role_code) NOT IN ('SUPERADMIN', 'ADMIN', 'USER')
      AND NOT EXISTS (SELECT 1 FROM public.user_app_permissions up WHERE up.webapp_role_id = wr.id);

    UPDATE public.webapp_roles
    SET is_active = false
    WHERE webapp_id = v_w.id
      AND upper(role_code) NOT IN ('SUPERADMIN', 'ADMIN', 'USER');
  END LOOP;
END $$;

-- 3. Backfill per-webapp admin scope for existing ADMIN permissions (from Portal user_admin_scopes -> personnel assignment)
UPDATE public.user_app_permissions uap
SET
  scope_level_no = COALESCE(
    uas.scope_level_no,
    CASE
      WHEN pa.department_id IS NOT NULL THEN 3::smallint
      WHEN pa.office_id IS NOT NULL THEN 2::smallint
      ELSE NULL
    END
  ),
  org_unit_id = COALESCE(
    uas.org_unit_id,
    pa.department_id,
    pa.office_id
  )
FROM public.webapp_roles wr
JOIN public.users u ON true
LEFT JOIN public.user_admin_scopes uas ON uas.user_id = u.id
LEFT JOIN public.personnel_assignments pa ON pa.personnel_id = u.personnel_id
WHERE uap.webapp_role_id = wr.id
  AND uap.user_id = u.id
  AND upper(wr.role_code) = 'ADMIN'
  AND uap.is_allowed = true
  AND (uap.scope_level_no IS NULL OR uap.org_unit_id IS NULL);

-- Clear scope for non-ADMIN roles
UPDATE public.user_app_permissions uap
SET scope_level_no = NULL, org_unit_id = NULL
FROM public.webapp_roles wr
WHERE uap.webapp_role_id = wr.id
  AND upper(wr.role_code) <> 'ADMIN'
  AND (uap.scope_level_no IS NOT NULL OR uap.org_unit_id IS NOT NULL);

-- 4. Update v_user_app_access_matrix to expose per-webapp visibility scope
DROP VIEW IF EXISTS public.v_user_app_access_matrix;
CREATE VIEW public.v_user_app_access_matrix
WITH (security_invoker = true) AS
SELECT
  p.id AS permission_id,
  p.user_id,
  u.username,
  u.role AS core_role,
  d.full_name,
  d.office_id,
  d.office_name,
  d.department_id,
  d.department_name,
  p.webapp_id,
  w.app_code,
  w.name AS webapp_name,
  p.webapp_role_id,
  wr.role_code,
  wr.role_name_th,
  wr.hierarchy_level,
  wr.color_hex AS role_color,
  wr.allow_scoped_admin_grant,
  p.is_allowed,
  p.scope_level_no,
  p.org_unit_id AS scope_org_unit_id,
  so.name_th AS scope_org_unit_name,
  p.expires_at,
  p.note,
  p.updated_at
FROM public.user_app_permissions p
JOIN public.users u ON u.id = p.user_id
JOIN public.webapps w ON w.id = p.webapp_id
JOIN public.webapp_roles wr ON wr.id = p.webapp_role_id
LEFT JOIN public.v_personnel_directory d ON d.id = u.personnel_id
LEFT JOIN public.org_units so ON so.id = p.org_unit_id;

GRANT SELECT ON public.v_user_app_access_matrix TO authenticated;

-- 5. Update fn_get_my_apps to expose per-webapp scope & default SUPERADMIN fallback role_code
DROP FUNCTION IF EXISTS public.fn_get_my_apps();
CREATE FUNCTION public.fn_get_my_apps()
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
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text := public.fn_current_user_role();
BEGIN
  IF v_role = 'SUPERADMIN' THEN
    RETURN QUERY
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
      COALESCE(ar.role_code, 'SUPERADMIN'),
      COALESCE(ar.role_name_th, 'SuperAdmin'),
      COALESCE(ar.color_hex, '#BE123C'),
      COALESCE(ar.hierarchy_level, 90),
      NULL::timestamptz,
      NULL::smallint,
      NULL::uuid,
      NULL::text
    FROM public.webapps w
    LEFT JOIN LATERAL (
      SELECT r.*
      FROM public.webapp_roles r
      WHERE r.webapp_id = w.id AND r.is_active = true
      ORDER BY r.is_app_admin DESC, r.hierarchy_level DESC
      LIMIT 1
    ) ar ON true
    WHERE w.status <> 'DISABLED'
    ORDER BY w.sort_order, w.name;
  ELSE
    RETURN QUERY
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
  END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION public.fn_get_my_apps() TO authenticated;

-- 6. Update fn_save_webapp_with_roles to enforce the 3 canonical roles (SUPERADMIN, ADMIN, USER)
CREATE OR REPLACE FUNCTION public.fn_save_webapp_with_roles(p_payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wid uuid := NULLIF(p_payload->>'id', '')::uuid;
  v_r jsonb;
  v_code text;
  v_scope text;
  v_origin text;
  v_sa_name text := 'SuperAdmin';
  v_sa_desc text := 'ผู้ดูแลสูงสุดของแอปย่อย (มองเห็นข้อมูลทั้งหมด — กำหนดอำนาจการกระทำเพิ่มเติมในแอปย่อย)';
  v_sa_color text := '#BE123C';
  v_adm_name text := 'Admin';
  v_adm_desc text := 'ผู้ดูแลระดับหน่วยงานของแอปย่อย (กำหนดขอบเขตการมองเห็น: สำนักงาน/กอง หรือ ส่วน/ฝ่าย)';
  v_adm_color text := '#D97706';
  v_usr_name text := 'User';
  v_usr_desc text := 'ผู้ใช้งานทั่วไปของแอปย่อย (อำนาจการเข้าถึงหรือกระทำกำหนดเพิ่มเติมภายในแอปย่อย)';
  v_usr_color text := '#00744B';
  v_usr_allow_scoped boolean := true;
BEGIN
  IF public.fn_current_user_role() <> 'SUPERADMIN' THEN
    RAISE EXCEPTION 'Only SUPERADMIN can configure webapps';
  END IF;

  IF v_wid IS NULL THEN
    INSERT INTO public.webapps (
      app_code, name, description, url, icon, icon_url, color, status, auto_grant_on_provision, sort_order
    ) VALUES (
      upper(trim(p_payload->>'app_code')),
      trim(p_payload->>'name'),
      NULLIF(trim(p_payload->>'description'), ''),
      trim(p_payload->>'url'),
      COALESCE(NULLIF(trim(p_payload->>'icon'), ''), 'fa-window-maximize'),
      NULLIF(trim(p_payload->>'icon_url'), ''),
      COALESCE(NULLIF(trim(p_payload->>'color'), ''), '#00744B'),
      COALESCE(NULLIF(trim(p_payload->>'status'), ''), 'ACTIVE'),
      COALESCE((p_payload->>'auto_grant_on_provision')::boolean, false),
      COALESCE((p_payload->>'sort_order')::integer, 0)
    ) RETURNING id INTO v_wid;
  ELSE
    UPDATE public.webapps SET
      app_code = upper(trim(p_payload->>'app_code')),
      name = trim(p_payload->>'name'),
      description = NULLIF(trim(p_payload->>'description'), ''),
      url = trim(p_payload->>'url'),
      icon = COALESCE(NULLIF(trim(p_payload->>'icon'), ''), 'fa-window-maximize'),
      icon_url = NULLIF(trim(p_payload->>'icon_url'), ''),
      color = COALESCE(NULLIF(trim(p_payload->>'color'), ''), '#00744B'),
      status = COALESCE(NULLIF(trim(p_payload->>'status'), ''), 'ACTIVE'),
      auto_grant_on_provision = COALESCE((p_payload->>'auto_grant_on_provision')::boolean, false),
      sort_order = COALESCE((p_payload->>'sort_order')::integer, 0)
    WHERE id = v_wid;
  END IF;

  -- Extract custom labels/colors for the 3 canonical roles if provided
  IF p_payload ? 'roles' AND jsonb_typeof(p_payload->'roles') = 'array' THEN
    FOR v_r IN SELECT * FROM jsonb_array_elements(p_payload->'roles') LOOP
      v_code := upper(trim(COALESCE(v_r->>'role_code', '')));
      IF v_code = 'SUPERADMIN' THEN
        v_sa_name := COALESCE(NULLIF(trim(v_r->>'role_name_th'), ''), v_sa_name);
        v_sa_desc := COALESCE(NULLIF(trim(v_r->>'description'), ''), v_sa_desc);
        v_sa_color := COALESCE(NULLIF(trim(v_r->>'color_hex'), ''), v_sa_color);
      ELSIF v_code = 'ADMIN' THEN
        v_adm_name := COALESCE(NULLIF(trim(v_r->>'role_name_th'), ''), v_adm_name);
        v_adm_desc := COALESCE(NULLIF(trim(v_r->>'description'), ''), v_adm_desc);
        v_adm_color := COALESCE(NULLIF(trim(v_r->>'color_hex'), ''), v_adm_color);
      ELSIF v_code = 'USER' THEN
        v_usr_name := COALESCE(NULLIF(trim(v_r->>'role_name_th'), ''), v_usr_name);
        v_usr_desc := COALESCE(NULLIF(trim(v_r->>'description'), ''), v_usr_desc);
        v_usr_color := COALESCE(NULLIF(trim(v_r->>'color_hex'), ''), v_usr_color);
        v_usr_allow_scoped := COALESCE((v_r->>'allow_scoped_admin_grant')::boolean, true);
      END IF;
    END LOOP;
  END IF;

  -- Upsert canonical 3 roles strictly
  INSERT INTO public.webapp_roles (
    webapp_id, role_code, role_name_th, description, hierarchy_level, color_hex,
    is_default_on_grant, is_app_admin, allow_scoped_admin_grant, sort_order, is_active
  ) VALUES
    (v_wid, 'SUPERADMIN', v_sa_name, v_sa_desc, 90, v_sa_color, false, true, false, 1, true),
    (v_wid, 'ADMIN', v_adm_name, v_adm_desc, 50, v_adm_color, false, false, false, 2, true),
    (v_wid, 'USER', v_usr_name, v_usr_desc, 10, v_usr_color, true, false, v_usr_allow_scoped, 3, true)
  ON CONFLICT (webapp_id, role_code) DO UPDATE SET
    role_name_th = EXCLUDED.role_name_th,
    description = EXCLUDED.description,
    hierarchy_level = EXCLUDED.hierarchy_level,
    color_hex = EXCLUDED.color_hex,
    is_default_on_grant = EXCLUDED.is_default_on_grant,
    is_app_admin = EXCLUDED.is_app_admin,
    allow_scoped_admin_grant = EXCLUDED.allow_scoped_admin_grant,
    sort_order = EXCLUDED.sort_order,
    is_active = true;

  DELETE FROM public.webapp_roles wr
  WHERE wr.webapp_id = v_wid
    AND upper(wr.role_code) NOT IN ('SUPERADMIN', 'ADMIN', 'USER')
    AND NOT EXISTS (SELECT 1 FROM public.user_app_permissions up WHERE up.webapp_role_id = wr.id);

  UPDATE public.webapp_roles
  SET is_active = false
  WHERE webapp_id = v_wid
    AND upper(role_code) NOT IN ('SUPERADMIN', 'ADMIN', 'USER');

  -- Sync scopes
  IF p_payload ? 'scopes' AND jsonb_typeof(p_payload->'scopes') = 'array' THEN
    DELETE FROM public.webapp_scopes WHERE webapp_id = v_wid;
    FOR v_scope IN SELECT jsonb_array_elements_text(p_payload->'scopes') LOOP
      INSERT INTO public.webapp_scopes (webapp_id, scope_code) VALUES (v_wid, v_scope) ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;

  -- Sync allowed origins
  IF p_payload ? 'allowed_origins' AND jsonb_typeof(p_payload->'allowed_origins') = 'array' THEN
    DELETE FROM public.webapp_allowed_origins WHERE webapp_id = v_wid;
    FOR v_origin IN SELECT jsonb_array_elements_text(p_payload->'allowed_origins') LOOP
      IF trim(v_origin) <> '' THEN
        INSERT INTO public.webapp_allowed_origins (webapp_id, origin_url) VALUES (v_wid, trim(v_origin)) ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  RETURN v_wid;
END;
$$;
GRANT EXECUTE ON FUNCTION public.fn_save_webapp_with_roles(jsonb) TO authenticated;

-- 7. Update fn_bulk_grant_webapp_access to store & validate per-webapp ADMIN scope (Lv2/Lv3)
DROP FUNCTION IF EXISTS public.fn_bulk_grant_webapp_access(uuid, uuid, uuid[], boolean, timestamptz, text);

CREATE OR REPLACE FUNCTION public.fn_bulk_grant_webapp_access(
  p_webapp_id uuid,
  p_webapp_role_id uuid,
  p_user_ids uuid[],
  p_is_allowed boolean DEFAULT true,
  p_expires_at timestamptz DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_scope_level_no smallint DEFAULT NULL,
  p_org_unit_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text := public.fn_current_user_role();
  v_allow_admin boolean;
  v_role_code text;
  v_org_level_no integer;
  v_eff_scope_level smallint := NULL;
  v_eff_org_unit_id uuid := NULL;
  v_uid uuid;
  v_target_role text;
  v_target_pid uuid;
  v_count integer := 0;
BEGIN
  IF v_actor_role NOT IN ('SUPERADMIN', 'ADMIN') THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT allow_scoped_admin_grant, upper(role_code)
  INTO v_allow_admin, v_role_code
  FROM public.webapp_roles
  WHERE id = p_webapp_role_id AND webapp_id = p_webapp_id AND is_active = true;

  IF v_allow_admin IS NULL THEN
    RAISE EXCEPTION 'Invalid webapp_role_id for webapp';
  END IF;

  IF v_actor_role = 'ADMIN' AND NOT v_allow_admin THEN
    RAISE EXCEPTION 'This webapp role can only be granted by SUPERADMIN';
  END IF;

  IF p_is_allowed AND v_role_code = 'ADMIN' THEN
    IF p_scope_level_no IS NULL OR p_scope_level_no NOT IN (2, 3) OR p_org_unit_id IS NULL THEN
      RAISE EXCEPTION 'ADMIN role on sub-app requires scope_level_no (2=สำนักงาน/กอง or 3=ส่วน/ฝ่าย) and org_unit_id';
    END IF;

    SELECT lvl.level_no INTO v_org_level_no
    FROM public.org_units ou
    JOIN public.org_unit_levels lvl ON lvl.id = ou.level_id
    WHERE ou.id = p_org_unit_id
    LIMIT 1;

    IF v_org_level_no IS NULL OR v_org_level_no <> p_scope_level_no THEN
      RAISE EXCEPTION 'Selected org_unit_id does not match scope_level_no (%)', p_scope_level_no;
    END IF;

    v_eff_scope_level := p_scope_level_no;
    v_eff_org_unit_id := p_org_unit_id;
  ELSE
    v_eff_scope_level := NULL;
    v_eff_org_unit_id := NULL;
  END IF;

  FOREACH v_uid IN ARRAY p_user_ids LOOP
    SELECT role, personnel_id INTO v_target_role, v_target_pid FROM public.users WHERE id = v_uid;
    IF v_target_role IS NULL THEN CONTINUE; END IF;

    IF v_actor_role = 'ADMIN' THEN
      IF v_target_role <> 'USER' OR NOT public.fn_is_personnel_in_my_scope(v_target_pid) THEN
        CONTINUE;
      END IF;
    END IF;

    INSERT INTO public.user_app_permissions (
      user_id, webapp_id, webapp_role_id, is_allowed, expires_at, note,
      scope_level_no, org_unit_id, granted_by
    )
    VALUES (
      v_uid, p_webapp_id, p_webapp_role_id, p_is_allowed, p_expires_at, p_note,
      v_eff_scope_level, v_eff_org_unit_id, auth.uid()
    )
    ON CONFLICT (user_id, webapp_id) DO UPDATE SET
      webapp_role_id = EXCLUDED.webapp_role_id,
      is_allowed = EXCLUDED.is_allowed,
      expires_at = EXCLUDED.expires_at,
      note = EXCLUDED.note,
      scope_level_no = EXCLUDED.scope_level_no,
      org_unit_id = EXCLUDED.org_unit_id,
      granted_by = auth.uid();

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;
GRANT EXECUTE ON FUNCTION public.fn_bulk_grant_webapp_access(uuid, uuid, uuid[], boolean, timestamptz, text, smallint, uuid) TO authenticated;
