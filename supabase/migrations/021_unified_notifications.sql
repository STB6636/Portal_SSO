-- =============================================================================
-- Migration 021: Unified Notification Hub (Portal SSO + Vehicle App + Future Webapps)
--
-- Features:
--   1. `public.webapp_notifications` — generic notification inbox pushed by
--      Mode A sub-webapps (`POST /portal-api/notifications/push`), with partial
--      unique indexes so both user-targeted and broadcast (`target_user_id IS NULL`)
--      notifications deduplicate cleanly.
--   2. `public.portal_notification_reads` — per-user read receipts for generic
--      sub-webapp notifications.
--   3. Strict RLS policies honoring Migration 020 Default-Deny + Supabase Realtime
--      publication on `public.webapp_notifications`.
--   4. `public.fn_get_unified_notifications()` — aggregates notifications from:
--        (a) Portal SSO (`PORTAL_SSO`): pending `credential_reset_requests`
--        (b) Vehicle App (`VEHICLE_APP`): `vehicleapp.v_vehicles_enriched` with
--            explicit `user_app_permissions` Default-Deny check, `fn_can_access_vehicle`
--            scope check, `notify_maintenance_status` setting, and 2-way read sync
--        (c) Future Webapps (`public.webapp_notifications`): scoped by active
--            `user_app_permissions` and `min_hierarchy_level`
--   5. `public.fn_mark_unified_notifications_read(p_items jsonb)` — marks items
--      read with true 2-way sync into `vehicleapp.notification_reads` for
--      `VEHICLE_APP` and `public.portal_notification_reads` for other webapps.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tables & Indexes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.webapp_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webapp_id uuid NOT NULL REFERENCES public.webapps(id) ON DELETE CASCADE,
  app_code text NOT NULL,
  target_user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  min_hierarchy_level integer NOT NULL DEFAULT 10,
  ref_key text NOT NULL,
  severity text NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  title text NOT NULL,
  message text,
  action_path text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Partial unique indexes ensure case-insensitive deduplication for both user-targeted and broadcast rows
CREATE UNIQUE INDEX IF NOT EXISTS uq_webapp_notifications_user
  ON public.webapp_notifications (upper(app_code), ref_key, target_user_id)
  WHERE target_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_webapp_notifications_broadcast
  ON public.webapp_notifications (upper(app_code), ref_key)
  WHERE target_user_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_webapp_notifications_lookup
  ON public.webapp_notifications (webapp_id, target_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.portal_notification_reads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  source_app_code text NOT NULL,
  ref_key text NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_app_code, ref_key)
);

CREATE INDEX IF NOT EXISTS idx_portal_notification_reads_user
  ON public.portal_notification_reads (user_id, source_app_code);

-- -----------------------------------------------------------------------------
-- 2. Row-Level Security (RLS)
-- -----------------------------------------------------------------------------
ALTER TABLE public.webapp_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.portal_notification_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own_portal_notification_reads" ON public.portal_notification_reads;
CREATE POLICY "own_portal_notification_reads" ON public.portal_notification_reads
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Scoped SELECT policy for webapp_notifications (enforces active account, Default-Deny & powers Realtime filtering)
DROP POLICY IF EXISTS "auth_select_scoped_webapp_notifications" ON public.webapp_notifications;
CREATE POLICY "auth_select_scoped_webapp_notifications" ON public.webapp_notifications
  FOR SELECT TO authenticated
  USING (
    public.fn_current_user_role() IS NOT NULL
    AND (target_user_id IS NULL OR target_user_id = auth.uid())
    AND (expires_at IS NULL OR expires_at > now())
    AND EXISTS (
      SELECT 1
      FROM public.user_app_permissions uap
      JOIN public.webapps w ON w.id = uap.webapp_id
      JOIN public.webapp_roles wr ON wr.id = uap.webapp_role_id
      WHERE uap.user_id = auth.uid()
        AND uap.webapp_id = webapp_notifications.webapp_id
        AND uap.is_allowed = true
        AND (uap.expires_at IS NULL OR uap.expires_at > now())
        AND w.status <> 'DISABLED'
        AND wr.is_active = true
        AND wr.hierarchy_level >= webapp_notifications.min_hierarchy_level
    )
  );

-- -----------------------------------------------------------------------------
-- 3. Enable Supabase Realtime on public.webapp_notifications
-- -----------------------------------------------------------------------------
ALTER TABLE public.webapp_notifications REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'webapp_notifications'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.webapp_notifications;
    END IF;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 4. RPC 1: public.fn_get_unified_notifications()
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_get_unified_notifications()
RETURNS TABLE (
  id text,
  source_app_code text,
  source_app_name text,
  source_webapp_id uuid,
  severity text,
  title text,
  message text,
  ref_key text,
  action_path text,
  is_read boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_vehicle_webapp_id uuid;
  v_vehicle_webapp_name text;
  v_notify_maint boolean := true;
  v_has_vapp_reads boolean := false;
  v_vehicle_rows jsonb := '[]'::jsonb;
  v_maint_setting text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  v_role := public.fn_current_user_role();
  IF v_role IS NULL THEN
    RETURN;
  END IF;

  -- Source 2 pre-check: Vehicle App (`VEHICLE_APP`)
  -- Strictly enforces Migration 020 Default-Deny via explicit active `user_app_permissions` row
  IF to_regclass('vehicleapp.v_vehicles_enriched') IS NOT NULL THEN
    SELECT w.id, w.name
    INTO v_vehicle_webapp_id, v_vehicle_webapp_name
    FROM public.user_app_permissions uap
    JOIN public.webapps w ON w.id = uap.webapp_id
    JOIN public.webapp_roles wr ON wr.id = uap.webapp_role_id
    WHERE uap.user_id = v_uid
      AND upper(w.app_code) = 'VEHICLE_APP'
      AND uap.is_allowed = true
      AND (uap.expires_at IS NULL OR uap.expires_at > now())
      AND w.status <> 'DISABLED'
      AND wr.is_active = true
    LIMIT 1;

    IF v_vehicle_webapp_id IS NOT NULL THEN
      IF to_regclass('vehicleapp.app_settings') IS NOT NULL THEN
        EXECUTE 'SELECT value FROM vehicleapp.app_settings WHERE key = ''notify_maintenance_status'' LIMIT 1'
        INTO v_maint_setting;
        v_notify_maint := (COALESCE(lower(trim(v_maint_setting)), 'true') <> 'false');
      END IF;

      v_has_vapp_reads := (to_regclass('vehicleapp.notification_reads') IS NOT NULL);

      EXECUTE format($vsql$
        SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
        FROM (
          SELECT
            ('vehicle:' || ref_key)::text AS id,
            'VEHICLE_APP'::text AS source_app_code,
            $2::text AS source_app_name,
            $3::uuid AS source_webapp_id,
            CASE st
              WHEN 'EXPIRED' THEN 'CRITICAL'
              WHEN 'MAINTENANCE_EXPIRED' THEN 'CRITICAL'
              WHEN 'WARNING' THEN 'WARNING'
              WHEN 'MAINTENANCE_WARNING' THEN 'WARNING'
              WHEN 'EXPIRING_SOON' THEN 'WARNING'
              ELSE 'INFO'
            END::text AS severity,
            (
              COALESCE(NULLIF(trim(vehicle_label), ''), vehicle_code, 'ยานพาหนะ') || ' — ' ||
              CASE st
                WHEN 'EXPIRED' THEN 'ขาดต่ออายุ'
                WHEN 'MAINTENANCE_EXPIRED' THEN 'ซ่อมบำรุง (ขาดต่ออายุ)'
                WHEN 'WARNING' THEN 'กำลังจะขาดต่ออายุ'
                WHEN 'MAINTENANCE_WARNING' THEN 'ซ่อมบำรุง (กำลังจะขาดต่ออายุ)'
                WHEN 'EXPIRING_SOON' THEN 'กำลังจะขาดต่ออายุ'
                WHEN 'MAINTENANCE' THEN 'อยู่ระหว่างซ่อมบำรุง'
                ELSE st
              END
            )::text AS title,
            NULLIF(
              concat_ws(
                ' • ',
                NULLIF(trim(vehicle_type_name), ''),
                COALESCE(NULLIF(trim(department_name), ''), NULLIF(trim(office_name), '')),
                CASE
                  WHEN current_expiry_date IS NOT NULL THEN 'สิ้นอายุ ' || to_char(current_expiry_date, 'YYYY-MM-DD')
                  ELSE NULL
                END
              ),
              ''
            )::text AS message,
            ref_key::text AS ref_key,
            '/activities'::text AS action_path,
            %s AS is_read,
            COALESCE(updated_at, created_at, now()) AS created_at
          FROM (
            SELECT
              v.id,
              v.vehicle_code,
              v.vehicle_label,
              v.vehicle_type_name,
              v.office_name,
              v.department_name,
              v.current_expiry_date,
              v.created_at,
              v.updated_at,
              COALESCE(v.computed_status_code, v.status_code) AS st,
              (v.id::text || ':' || COALESCE(v.computed_status_code, v.status_code) || ':' || COALESCE(v.current_expiry_date::text, '')) AS ref_key
            FROM vehicleapp.v_vehicles_enriched v
            WHERE vehicleapp.fn_can_access_vehicle(v.office_id, v.department_id, v.caretaker_personnel_id)
              AND (
                COALESCE(v.computed_status_code, v.status_code) IN (
                  'EXPIRED',
                  'MAINTENANCE_EXPIRED',
                  'WARNING',
                  'MAINTENANCE_WARNING',
                  'EXPIRING_SOON'
                )
                OR ($4 AND COALESCE(v.computed_status_code, v.status_code) = 'MAINTENANCE')
              )
          ) s
        ) t
      $vsql$,
        CASE
          WHEN v_has_vapp_reads THEN
            'EXISTS (SELECT 1 FROM vehicleapp.notification_reads nr WHERE nr.user_id = $1 AND nr.ref_key = s.ref_key)'
          ELSE 'false'
        END
      )
      INTO v_vehicle_rows
      USING
        v_uid,
        COALESCE(NULLIF(trim(v_vehicle_webapp_name), ''), 'ระบบบริหารจัดการรถราชการ'),
        v_vehicle_webapp_id,
        v_notify_maint;
    END IF;
  END IF;

  RETURN QUERY
  WITH unified AS (
    -- Source 1: Portal SSO (`PORTAL_SSO`) — pending credential reset requests
    SELECT
      ('portal:reset:' || r.id::text)::text AS id,
      'PORTAL_SSO'::text AS source_app_code,
      'Portal SSO'::text AS source_app_name,
      NULL::uuid AS source_webapp_id,
      'WARNING'::text AS severity,
      ('คำขอรีเซ็ตรหัสผ่าน: ' || COALESCE(NULLIF(trim(pd.full_name), ''), u.username, 'ผู้ใช้งาน'))::text AS title,
      COALESCE(NULLIF(trim(r.reason), ''), 'ผู้ใช้งานยื่นคำขอรีเซ็ตรหัสผ่านใหม่')::text AS message,
      ('reset:' || r.id::text)::text AS ref_key,
      '/admin/reset-requests'::text AS action_path,
      false AS is_read,
      r.created_at AS created_at
    FROM public.credential_reset_requests r
    JOIN public.users u ON u.id = r.user_id
    LEFT JOIN public.v_personnel_directory pd ON pd.id = COALESCE(r.personnel_id, u.personnel_id)
    WHERE v_role IN ('SUPERADMIN', 'ADMIN')
      AND r.status = 'PENDING'
      AND (
        v_role = 'SUPERADMIN'
        OR public.fn_is_personnel_in_my_scope(COALESCE(r.personnel_id, u.personnel_id))
      )

    UNION ALL

    -- Source 2: Vehicle App (`VEHICLE_APP`)
    SELECT
      vr.id,
      vr.source_app_code,
      vr.source_app_name,
      vr.source_webapp_id,
      vr.severity,
      vr.title,
      vr.message,
      vr.ref_key,
      vr.action_path,
      vr.is_read,
      vr.created_at
    FROM jsonb_to_recordset(COALESCE(v_vehicle_rows, '[]'::jsonb)) AS vr(
      id text,
      source_app_code text,
      source_app_name text,
      source_webapp_id uuid,
      severity text,
      title text,
      message text,
      ref_key text,
      action_path text,
      is_read boolean,
      created_at timestamptz
    )

    UNION ALL

    -- Source 3: Future Webapps (`public.webapp_notifications`)
    SELECT
      ('webapp:' || n.id::text)::text AS id,
      upper(n.app_code)::text AS source_app_code,
      w.name::text AS source_app_name,
      n.webapp_id AS source_webapp_id,
      n.severity::text AS severity,
      n.title::text AS title,
      n.message::text AS message,
      n.ref_key::text AS ref_key,
      n.action_path::text AS action_path,
      EXISTS (
        SELECT 1
        FROM public.portal_notification_reads pr
        WHERE pr.user_id = v_uid
          AND upper(pr.source_app_code) = upper(n.app_code)
          AND pr.ref_key = n.ref_key
      ) AS is_read,
      n.created_at AS created_at
    FROM public.webapp_notifications n
    JOIN public.webapps w ON w.id = n.webapp_id
    JOIN public.user_app_permissions uap
      ON uap.webapp_id = n.webapp_id
     AND uap.user_id = v_uid
    JOIN public.webapp_roles wr ON wr.id = uap.webapp_role_id
    WHERE (n.expires_at IS NULL OR n.expires_at > now())
      AND (n.target_user_id IS NULL OR n.target_user_id = v_uid)
      AND uap.is_allowed = true
      AND (uap.expires_at IS NULL OR uap.expires_at > now())
      AND w.status <> 'DISABLED'
      AND wr.is_active = true
      AND wr.hierarchy_level >= n.min_hierarchy_level
  )
  SELECT
    unified.id,
    unified.source_app_code,
    unified.source_app_name,
    unified.source_webapp_id,
    unified.severity,
    unified.title,
    unified.message,
    unified.ref_key,
    unified.action_path,
    unified.is_read,
    unified.created_at
  FROM unified
  ORDER BY
    unified.is_read ASC,
    CASE unified.severity
      WHEN 'CRITICAL' THEN 1
      WHEN 'WARNING' THEN 2
      ELSE 3
    END ASC,
    unified.created_at DESC
  LIMIT 50;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_get_unified_notifications() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_get_unified_notifications() TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. RPC 2: public.fn_mark_unified_notifications_read(p_items jsonb)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_mark_unified_notifications_read(p_items jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_has_vapp_reads boolean := (to_regclass('vehicleapp.notification_reads') IS NOT NULL);
  v_has_vapp_access boolean := false;
  v_item record;
  v_inserted integer := 0;
  v_rc integer := 0;
  v_item_marked boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 0;
  END IF;

  v_role := public.fn_current_user_role();
  IF v_role IS NULL THEN
    RETURN 0;
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RETURN 0;
  END IF;

  -- Strictly verify Migration 020 Default-Deny for VEHICLE_APP read writes
  SELECT EXISTS (
    SELECT 1
    FROM public.user_app_permissions uap
    JOIN public.webapps w ON w.id = uap.webapp_id
    JOIN public.webapp_roles wr ON wr.id = uap.webapp_role_id
    WHERE uap.user_id = v_uid
      AND upper(w.app_code) = 'VEHICLE_APP'
      AND uap.is_allowed = true
      AND (uap.expires_at IS NULL OR uap.expires_at > now())
      AND w.status <> 'DISABLED'
      AND wr.is_active = true
  ) INTO v_has_vapp_access;

  FOR v_item IN
    SELECT DISTINCT
      upper(trim(COALESCE(el->>'source_app_code', ''))) AS source_app_code,
      trim(COALESCE(el->>'ref_key', '')) AS ref_key
    FROM jsonb_array_elements(p_items) AS el
    WHERE trim(COALESCE(el->>'source_app_code', '')) <> ''
      AND trim(COALESCE(el->>'ref_key', '')) <> ''
    LIMIT 200
  LOOP
    v_item_marked := false;

    IF v_item.source_app_code = 'PORTAL_SSO' THEN
      CONTINUE;
    ELSIF v_item.source_app_code = 'VEHICLE_APP' THEN
      IF v_has_vapp_reads AND v_has_vapp_access THEN
        EXECUTE 'INSERT INTO vehicleapp.notification_reads (user_id, ref_key) VALUES ($1, $2) ON CONFLICT (user_id, ref_key) DO NOTHING'
        USING v_uid, v_item.ref_key;
        GET DIAGNOSTICS v_rc = ROW_COUNT;
        IF v_rc > 0 THEN
          v_item_marked := true;
        END IF;
      END IF;

      -- Also sync portal_notification_reads if this ref_key exists as a pushed VEHICLE_APP webapp_notification
      IF v_has_vapp_access AND EXISTS (
        SELECT 1
        FROM public.webapp_notifications wn
        WHERE upper(wn.app_code) = 'VEHICLE_APP'
          AND wn.ref_key = v_item.ref_key
      ) THEN
        INSERT INTO public.portal_notification_reads (user_id, source_app_code, ref_key)
        VALUES (v_uid, v_item.source_app_code, v_item.ref_key)
        ON CONFLICT (user_id, source_app_code, ref_key) DO NOTHING;
        GET DIAGNOSTICS v_rc = ROW_COUNT;
        IF v_rc > 0 THEN
          v_item_marked := true;
        END IF;
      END IF;

      IF v_item_marked THEN
        v_inserted := v_inserted + 1;
      END IF;
    ELSE
      INSERT INTO public.portal_notification_reads (user_id, source_app_code, ref_key)
      VALUES (v_uid, v_item.source_app_code, v_item.ref_key)
      ON CONFLICT (user_id, source_app_code, ref_key) DO NOTHING;
      GET DIAGNOSTICS v_rc = ROW_COUNT;
      v_inserted := v_inserted + v_rc;
    END IF;
  END LOOP;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_mark_unified_notifications_read(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_mark_unified_notifications_read(jsonb) TO authenticated;
