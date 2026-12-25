-- =============================================================================
-- Migration 023: Legal Consent (PDPA / Electronic Transactions Act) & MFA Security
-- Tables: user_legal_consents, user_security_preferences, user_webauthn_credentials
-- Extends: security_tokens (EMAIL_OTP, WEBAUTHN_CHALLENGE) & system_settings
-- =============================================================================

-- 1. user_legal_consents
CREATE TABLE IF NOT EXISTS public.user_legal_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  personnel_id uuid REFERENCES public.personnel(id) ON DELETE SET NULL,
  consent_version text NOT NULL DEFAULT '2026.1',
  accepted_via_app text NOT NULL DEFAULT 'PORTAL_SSO',
  ip_address text,
  user_agent text,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, consent_version)
);

CREATE INDEX IF NOT EXISTS idx_user_legal_consents_user
  ON public.user_legal_consents(user_id, consent_version);
CREATE INDEX IF NOT EXISTS idx_user_legal_consents_accepted
  ON public.user_legal_consents(accepted_at DESC);

ALTER TABLE public.user_legal_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_legal_consents_select_own" ON public.user_legal_consents;
CREATE POLICY "user_legal_consents_select_own" ON public.user_legal_consents
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.fn_current_user_role() = 'SUPERADMIN'
  );

DROP POLICY IF EXISTS "user_legal_consents_insert_own" ON public.user_legal_consents;
CREATE POLICY "user_legal_consents_insert_own" ON public.user_legal_consents
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

-- 2. user_security_preferences
CREATE TABLE IF NOT EXISTS public.user_security_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  two_fa_email_enabled boolean NOT NULL DEFAULT false,
  two_fa_totp_enabled boolean NOT NULL DEFAULT false,
  biometric_enabled boolean NOT NULL DEFAULT false,
  email_otp_verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_security_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_security_preferences_select_own" ON public.user_security_preferences;
CREATE POLICY "user_security_preferences_select_own" ON public.user_security_preferences
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "user_security_preferences_insert_own" ON public.user_security_preferences;
CREATE POLICY "user_security_preferences_insert_own" ON public.user_security_preferences
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "user_security_preferences_update_own" ON public.user_security_preferences;
CREATE POLICY "user_security_preferences_update_own" ON public.user_security_preferences
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- 3. user_webauthn_credentials
CREATE TABLE IF NOT EXISTS public.user_webauthn_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,
  public_key_spki text NOT NULL,
  device_name text NOT NULL DEFAULT 'อุปกรณ์มือถือ',
  transports text[] NOT NULL DEFAULT ARRAY['internal'],
  sign_count bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_user_webauthn_credentials_user
  ON public.user_webauthn_credentials(user_id, created_at DESC);

ALTER TABLE public.user_webauthn_credentials ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_webauthn_credentials_select_own" ON public.user_webauthn_credentials;
CREATE POLICY "user_webauthn_credentials_select_own" ON public.user_webauthn_credentials
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "user_webauthn_credentials_delete_own" ON public.user_webauthn_credentials;
CREATE POLICY "user_webauthn_credentials_delete_own" ON public.user_webauthn_credentials
  FOR DELETE TO authenticated
  USING (user_id = auth.uid());

-- 4. Extend public.security_tokens token_type CHECK constraint safely
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'security_tokens'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%token_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.security_tokens DROP CONSTRAINT IF EXISTS %I;', v_conname);
  END LOOP;

  ALTER TABLE public.security_tokens
    ADD CONSTRAINT security_tokens_token_type_check
    CHECK (token_type IN ('SSO_HANDSHAKE', 'REGISTER_TICKET', 'EMAIL_OTP', 'WEBAUTHN_CHALLENGE'));
END $$;

CREATE INDEX IF NOT EXISTS idx_security_tokens_user_type
  ON public.security_tokens(user_id, token_type, created_at DESC);

-- 5. Seed legal_consent_version in public.system_settings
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
  '2026.1',
  'string',
  'security',
  'เวอร์ชันข้อตกลงการใช้งานและ PDPA',
  'เวอร์ชันข้อตกลงการใช้งาน การลงนามอิเล็กทรอนิกส์ (พ.ร.บ. ธุรกรรมทางอิเล็กทรอนิกส์ พ.ศ. 2544) และนโยบายคุ้มครองข้อมูลส่วนบุคคล (PDPA) ล่าสุด',
  true
)
ON CONFLICT (key) DO NOTHING;

-- 6. Grants
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.user_legal_consents,
     public.user_security_preferences,
     public.user_webauthn_credentials
  TO authenticated, service_role;
