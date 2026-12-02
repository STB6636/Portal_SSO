-- =============================================================================
-- Migration 022: Permanent Employee ("ลูกจ้างประจำ") Position Display Space
-- =============================================================================
-- Based strictly on Migration 016's public.fn_format_position_display(...).
-- Preserves public.fn_clean_display_segment(...) and all existing executive,
-- managerial, 4-tier unit-head, and civil servant formatting rules.
-- Adds a single space between position name and level for Permanent Employees
-- ("ลูกจ้างประจำ"), e.g.:
--   - พนักงานเทศกิจ + ส 2  -> พนักงานเทศกิจ ส 2
--   - พนักงานขับรถยนต์ + ส 2 -> พนักงานขับรถยนต์ ส 2
--   - นายท้ายเรือ + ส 2     -> นายท้ายเรือ ส 2
-- While preserving civil servant concatenation:
--   - เจ้าพนักงานเทศกิจ + ปฏิบัติการ -> เจ้าพนักงานเทศกิจปฏิบัติการ
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_format_position_display(
  p_position_name text,
  p_level_name text DEFAULT NULL,
  p_type_code text DEFAULT NULL,
  p_type_name text DEFAULT NULL,
  p_bureau_name text DEFAULT NULL,
  p_office_name text DEFAULT NULL,
  p_department_name text DEFAULT NULL,
  p_division_name text DEFAULT NULL,
  p_fallback_bureau_name text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_pos text := COALESCE(public.fn_clean_display_segment(p_position_name), '');
  v_lvl text := COALESCE(public.fn_clean_display_segment(regexp_replace(COALESCE(p_level_name, ''), '^ระดับ\s*', '', 'i')), '');
  v_tcode text := upper(trim(COALESCE(p_type_code, '')));
  v_tname text := trim(COALESCE(p_type_name, ''));
  v_bureau text := public.fn_clean_display_segment(p_bureau_name);
  v_fallback_bureau text := public.fn_clean_display_segment(p_fallback_bureau_name);
  v_office text := public.fn_clean_display_segment(p_office_name);
  v_dept text := public.fn_clean_display_segment(p_department_name);
  v_div text := public.fn_clean_display_segment(p_division_name);
  v_target_org text := NULL;
  v_prefix text := NULL;
  v_is_exec_tier boolean := false;
  v_suffix text;
  v_cand text;
BEGIN
  IF v_pos = '' THEN
    RETURN '-';
  END IF;

  -- Longest-Prefix-First tier detection (check สำนักงาน BEFORE สำนัก)
  IF v_pos LIKE '%สำนักงาน' THEN
    v_is_exec_tier := true;
    v_prefix := 'สำนักงาน';
    v_target_org := v_office;
  ELSIF v_pos LIKE '%กอง' THEN
    v_is_exec_tier := true;
    v_prefix := 'กอง';
    v_target_org := v_office;
  ELSIF v_pos LIKE '%สำนัก' THEN
    v_is_exec_tier := true;
    v_prefix := 'สำนัก';
    v_target_org := COALESCE(v_bureau, v_fallback_bureau);
  ELSIF v_pos LIKE '%ส่วน' THEN
    v_is_exec_tier := true;
    v_prefix := 'ส่วน';
    v_target_org := v_dept;
  ELSIF v_pos LIKE '%ฝ่าย' THEN
    v_is_exec_tier := true;
    v_prefix := 'ฝ่าย';
    v_target_org := v_dept;
  ELSIF v_pos LIKE '%กลุ่มงาน' THEN
    v_is_exec_tier := true;
    v_prefix := 'กลุ่มงาน';
    v_target_org := v_div;
  ELSIF v_tcode IN ('EXECUTIVE', 'MANAGERIAL') OR v_tname ~ '(อำนวยการ|บริหาร)' THEN
    v_is_exec_tier := true;
    v_target_org := COALESCE(v_div, v_dept, v_office, v_bureau, v_fallback_bureau);
    FOREACH v_cand IN ARRAY ARRAY['สำนักงาน', 'กลุ่มงาน', 'สำนัก', 'กอง', 'ส่วน', 'ฝ่าย'] LOOP
      IF right(v_pos, length(v_cand)) = v_cand AND v_target_org IS NOT NULL AND left(v_target_org, length(v_cand)) = v_cand THEN
        v_prefix := v_cand;
        EXIT;
      END IF;
    END LOOP;
  END IF;

  IF v_is_exec_tier THEN
    IF v_target_org IS NULL THEN
      RETURN v_pos;
    END IF;
    IF right(v_pos, length(v_target_org)) = v_target_org THEN
      RETURN v_pos;
    END IF;
    IF v_prefix IS NOT NULL AND left(v_target_org, length(v_prefix)) = v_prefix THEN
      v_suffix := trim(substr(v_target_org, length(v_prefix) + 1));
      IF v_suffix = '' OR right(v_pos, length(v_suffix)) = v_suffix THEN
        RETURN v_pos;
      END IF;
      RETURN v_pos || v_suffix;
    END IF;
    RETURN v_pos || v_target_org;
  END IF;

  -- Standard civil servant / employee formatting
  IF v_lvl = '' THEN
    RETURN v_pos;
  END IF;
  IF right(v_pos, length(v_lvl)) = v_lvl THEN
    RETURN v_pos;
  END IF;

  -- Permanent Employee ("ลูกจ้างประจำ"): single space between position and level (e.g. "พนักงานเทศกิจ ส 2")
  IF v_tcode IN ('PERMANENTEMPLOYEE', 'PERMANENT_EMPLOYEE', 'PERM_EMP', 'EMPLOYEE')
     OR v_tname LIKE '%ลูกจ้างประจำ%'
     OR v_tname = 'ลูกจ้าง' THEN
    RETURN v_pos || ' ' || v_lvl;
  END IF;

  RETURN v_pos || v_lvl;
END;
$$;
GRANT EXECUTE ON FUNCTION public.fn_format_position_display(text, text, text, text, text, text, text, text, text) TO anon, authenticated, service_role;
