-- =============================================================================
-- Migration 024: Immutable Legal Consent Log & Version 2026.2 Upgrade
-- Extends: public.user_legal_consents (document code, SHA-256 hash, signer
--          snapshot, dual acknowledgment flags, append-only immutability)
-- Updates: public.system_settings (legal_consent_version -> '2026.2')
-- =============================================================================

-- 1. Extend public.user_legal_consents (idempotent & backward-compatible with 2026.1 rows)
ALTER TABLE public.user_legal_consents
  ADD COLUMN IF NOT EXISTS document_code text NOT NULL DEFAULT 'BMA-CLEO-SSO-LEGAL-2026.2',
  ADD COLUMN IF NOT EXISTS consent_document_hash text,
  ADD COLUMN IF NOT EXISTS signer_full_name text,
  ADD COLUMN IF NOT EXISTS signer_position text,
  ADD COLUMN IF NOT EXISTS terms_acknowledged boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS personal_data_consented boolean NOT NULL DEFAULT true;

-- 2. Enforce append-only immutability on public.user_legal_consents
-- Temporarily drop trigger (if re-running migration) so historical 2026.1 rows can be
-- backfilled idempotently without tripping LEGAL_CONSENT_LOG_IMMUTABLE
DROP TRIGGER IF EXISTS trg_user_legal_consents_no_update ON public.user_legal_consents;

-- Backfill pre-existing rows (e.g. 2026.1) so they do not falsely carry the 2026.2 document_code
UPDATE public.user_legal_consents
SET document_code = 'BMA-CLEO-SSO-LEGAL-' || consent_version
WHERE consent_version <> '2026.2'
  AND document_code = 'BMA-CLEO-SSO-LEGAL-2026.2';

-- Revoke UPDATE/DELETE from authenticated users (keep DELETE allowed via FK CASCADE for admin/service_role)
REVOKE UPDATE, DELETE ON public.user_legal_consents FROM authenticated;

CREATE OR REPLACE FUNCTION public.fn_prevent_legal_consent_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'LEGAL_CONSENT_LOG_IMMUTABLE'
    USING ERRCODE = 'check_violation',
          DETAIL = 'Records in public.user_legal_consents are append-only and cannot be modified.';
END;
$$;

CREATE TRIGGER trg_user_legal_consents_no_update
  BEFORE UPDATE ON public.user_legal_consents
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_legal_consent_update();

-- 3. Bump legal_consent_version to '2026.2' in public.system_settings
INSERT INTO public.system_settings (
  key,
  value,
  value_type,
  group_name,
  label_th,
  description,
  is_public
)
VALUES (
  'legal_consent_version',
  '2026.2',
  'string',
  'security',
  'เวอร์ชันข้อตกลงการใช้งานและ PDPA',
  'เวอร์ชันข้อตกลงการใช้งาน การลงนามอิเล็กทรอนิกส์ (พ.ร.บ. ธุรกรรมทางอิเล็กทรอนิกส์ พ.ศ. 2544) และนโยบายคุ้มครองข้อมูลส่วนบุคคล (PDPA) ล่าสุด',
  true
)
ON CONFLICT (key) DO UPDATE
  SET value = EXCLUDED.value,
      updated_at = now();
