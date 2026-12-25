import { invokeEdgeFunction, supabase } from '@/lib/supabaseClient';
import type {
  LegalConsentStatus,
  SecurityStatusResponse,
  UserSecurityPreferences,
  UserWebAuthnCredential,
} from '@/types/domain.types';

export interface TotpFactorInfo {
  id: string;
  friendly_name?: string;
  factor_type: string;
  status: string;
  created_at?: string;
  updated_at?: string;
}

export interface TotpEnrollResult {
  id: string;
  qr_code: string;
  secret: string;
  uri: string;
}

interface WebAuthnRegisterOptionsResponse {
  challenge: string;
  rp: { name: string; id: string };
  user: { id: string; name: string; displayName: string };
  excludeCredentials?: Array<{
    id: string;
    type: 'public-key';
    transports?: AuthenticatorTransport[];
  }>;
}

interface WebAuthnAuthOptionsResponse {
  challenge: string;
  rpId: string;
  allowCredentials: Array<{
    id: string;
    type: 'public-key';
    transports?: AuthenticatorTransport[];
  }>;
}

function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToArrayBuffer(input: string): ArrayBuffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export const securityService = {
  // ---------------------------------------------------------------------------
  // 1. Legal Consent (PDPA & Electronic Transactions Act)
  // ---------------------------------------------------------------------------
  async getConsentStatus(): Promise<LegalConsentStatus> {
    return invokeEdgeFunction<LegalConsentStatus>('portal-security', '/consent', {
      method: 'GET',
    });
  },

  async acceptConsent(payload?: {
    consent_version?: string;
    accepted_via_app?: string;
  }): Promise<{ ok: boolean; consent_version: string; accepted_at: string }> {
    return invokeEdgeFunction<{ ok: boolean; consent_version: string; accepted_at: string }>(
      'portal-security',
      '/consent',
      {
        method: 'POST',
        body: payload ?? {},
      }
    );
  },

  // ---------------------------------------------------------------------------
  // 2. Security Status, Personal Email & Preferences
  // ---------------------------------------------------------------------------
  async getSecurityStatus(): Promise<SecurityStatusResponse> {
    return invokeEdgeFunction<SecurityStatusResponse>('portal-security', '/status', {
      method: 'GET',
    });
  },

  async updatePersonalEmail(email: string): Promise<{ ok: boolean; email: string }> {
    return invokeEdgeFunction<{ ok: boolean; email: string }>('portal-security', '/email', {
      method: 'PUT',
      body: { email },
    });
  },

  async updateSecurityPreferences(
    prefs: Partial<
      Pick<
        UserSecurityPreferences,
        'two_fa_email_enabled' | 'two_fa_totp_enabled' | 'biometric_enabled'
      >
    >
  ): Promise<{ ok: boolean; preferences: UserSecurityPreferences }> {
    return invokeEdgeFunction<{ ok: boolean; preferences: UserSecurityPreferences }>(
      'portal-security',
      '/preferences',
      {
        method: 'PUT',
        body: prefs,
      }
    );
  },

  // ---------------------------------------------------------------------------
  // 3. Email OTP (via GAS MailApp)
  // ---------------------------------------------------------------------------
  async sendEmailOtp(): Promise<{
    ok: boolean;
    masked_email: string;
    expires_in_seconds: number;
  }> {
    return invokeEdgeFunction<{
      ok: boolean;
      masked_email: string;
      expires_in_seconds: number;
    }>('portal-security', '/otp/send', {
      method: 'POST',
      body: {},
    });
  },

  async verifyEmailOtp(otp: string): Promise<{ ok: boolean; verified: boolean }> {
    return invokeEdgeFunction<{ ok: boolean; verified: boolean }>(
      'portal-security',
      '/otp/verify',
      {
        method: 'POST',
        body: { otp },
      }
    );
  },

  // ---------------------------------------------------------------------------
  // 4. Native Supabase TOTP MFA (Google Authenticator)
  // ---------------------------------------------------------------------------
  async enrollTotp(friendlyName = 'Google Authenticator'): Promise<TotpEnrollResult> {
    // Clean up any stale unverified factor with the same friendlyName so retries don't 422
    const existing = await this.listTotpFactors().catch(() => []);
    for (const f of existing) {
      if (f.status === 'unverified' && (f.friendly_name || '') === friendlyName) {
        await supabase.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
      }
    }

    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName,
    });
    if (error || !data) {
      throw new Error(error?.message || 'ไม่สามารถสร้างรหัสผูก Google Authenticator ได้');
    }
    return {
      id: data.id,
      qr_code: data.totp.qr_code,
      secret: data.totp.secret,
      uri: data.totp.uri,
    };
  },

  async verifyTotp(factorId: string, code: string): Promise<{ verified: boolean }> {
    const cleanCode = String(code || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new Error('กรุณากรอกรหัส 6 หลักจากแอป Google Authenticator');
    }
    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId,
      code: cleanCode,
    });
    if (error) {
      throw new Error(error.message || 'รหัส Google Authenticator ไม่ถูกต้อง');
    }
    return { verified: true };
  },

  async unenrollTotp(factorId: string): Promise<{ ok: boolean }> {
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) {
      throw new Error(error.message || 'ไม่สามารถยกเลิก Google Authenticator ได้');
    }
    return { ok: true };
  },

  async listTotpFactors(): Promise<TotpFactorInfo[]> {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error || !data) {
      throw new Error(error?.message || 'ไม่สามารถตรวจสอบรายการ Google Authenticator ได้');
    }
    const allFactors = [...(data.totp ?? []), ...(data.all ?? [])];
    const uniqueById = new Map<string, TotpFactorInfo>();
    for (const f of allFactors) {
      if (f.factor_type === 'totp' && !uniqueById.has(f.id)) {
        uniqueById.set(f.id, {
          id: f.id,
          friendly_name: f.friendly_name,
          factor_type: f.factor_type,
          status: f.status,
          created_at: f.created_at,
          updated_at: f.updated_at,
        });
      }
    }
    return Array.from(uniqueById.values());
  },

  // ---------------------------------------------------------------------------
  // 5. Browser WebAuthn Biometric Helpers (FaceID / TouchID / Fingerprint)
  // ---------------------------------------------------------------------------
  async isBiometricSupported(): Promise<boolean> {
    if (
      typeof window === 'undefined' ||
      typeof PublicKeyCredential === 'undefined' ||
      !navigator.credentials?.create ||
      !navigator.credentials?.get
    ) {
      return false;
    }
    try {
      if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
        return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      }
      return true;
    } catch {
      return false;
    }
  },

  async registerBiometricDevice(
    deviceName = 'อุปกรณ์มือถือ'
  ): Promise<{ ok: boolean; credential: UserWebAuthnCredential }> {
    const supported = await this.isBiometricSupported();
    if (!supported) {
      throw new Error('อุปกรณ์หรือเบราว์เซอร์นี้ไม่รองรับการยืนยันตัวตนด้วยไบโอเมทริก (WebAuthn)');
    }

    const options = await invokeEdgeFunction<WebAuthnRegisterOptionsResponse>(
      'portal-security',
      '/webauthn/register-options',
      { method: 'POST', body: {} }
    );

    let credential: PublicKeyCredential | null;
    try {
      credential = (await navigator.credentials.create({
        publicKey: {
          challenge: base64UrlToArrayBuffer(options.challenge),
          rp: options.rp,
          user: {
            id: base64UrlToArrayBuffer(options.user.id),
            name: options.user.name,
            displayName: options.user.displayName,
          },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }], // ES256 (ECDSA P-256)
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred',
          },
          timeout: 60_000,
          attestation: 'none',
          excludeCredentials: (options.excludeCredentials ?? []).map((c) => ({
            id: base64UrlToArrayBuffer(c.id),
            type: 'public-key',
            transports: c.transports,
          })),
        },
      })) as PublicKeyCredential | null;
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'InvalidStateError') {
        throw new Error('อุปกรณ์นี้ถูกลงทะเบียนไบโอเมทริกไว้ในระบบแล้ว');
      }
      if (name === 'NotAllowedError' || name === 'AbortError') {
        throw new Error('ยกเลิกการลงทะเบียนอุปกรณ์ไบโอเมทริก หรือหมดเวลาการยืนยัน');
      }
      throw err;
    }

    if (!credential) {
      throw new Error('ยกเลิกการลงทะเบียนอุปกรณ์ไบโอเมทริก');
    }

    const response = credential.response as AuthenticatorAttestationResponse;
    const spkiBuffer =
      typeof response.getPublicKey === 'function' ? response.getPublicKey() : null;
    if (!spkiBuffer) {
      throw new Error('เบราว์เซอร์นี้ไม่รองรับการส่งออกกุญแจสาธารณะ WebAuthn (getPublicKey)');
    }

    const transports =
      typeof response.getTransports === 'function' ? response.getTransports() : ['internal'];

    return invokeEdgeFunction<{ ok: boolean; credential: UserWebAuthnCredential }>(
      'portal-security',
      '/webauthn/register-verify',
      {
        method: 'POST',
        body: {
          challenge: options.challenge,
          credential_id: credential.id || bufferToBase64Url(credential.rawId),
          public_key_spki: bufferToBase64Url(spkiBuffer),
          device_name: deviceName,
          transports,
          client_data_json: bufferToBase64Url(response.clientDataJSON),
        },
      }
    );
  },

  async verifyBiometricChallenge(): Promise<{
    ok: boolean;
    verified: boolean;
    credential_id: string;
  }> {
    const supported = await this.isBiometricSupported();
    if (!supported) {
      throw new Error('อุปกรณ์หรือเบราว์เซอร์นี้ไม่รองรับการยืนยันตัวตนด้วยไบโอเมทริก (WebAuthn)');
    }

    const options = await invokeEdgeFunction<WebAuthnAuthOptionsResponse>(
      'portal-security',
      '/webauthn/auth-options',
      { method: 'POST', body: {} }
    );

    let assertion: PublicKeyCredential | null;
    try {
      assertion = (await navigator.credentials.get({
        publicKey: {
          challenge: base64UrlToArrayBuffer(options.challenge),
          rpId: options.rpId,
          allowCredentials: options.allowCredentials.map((c) => ({
            id: base64UrlToArrayBuffer(c.id),
            type: 'public-key',
            transports: c.transports,
          })),
          userVerification: 'required',
          timeout: 60_000,
        },
      })) as PublicKeyCredential | null;
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        throw new Error('ยกเลิกการยืนยันตัวตนด้วยไบโอเมทริก หรือหมดเวลาการยืนยัน');
      }
      throw err;
    }

    if (!assertion) {
      throw new Error('ยกเลิกการยืนยันตัวตนด้วยไบโอเมทริก');
    }

    const response = assertion.response as AuthenticatorAssertionResponse;
    return invokeEdgeFunction<{ ok: boolean; verified: boolean; credential_id: string }>(
      'portal-security',
      '/webauthn/auth-verify',
      {
        method: 'POST',
        body: {
          challenge: options.challenge,
          credential_id: assertion.id || bufferToBase64Url(assertion.rawId),
          authenticator_data: bufferToBase64Url(response.authenticatorData),
          client_data_json: bufferToBase64Url(response.clientDataJSON),
          signature: bufferToBase64Url(response.signature),
        },
      }
    );
  },

  async removeBiometricDevice(
    credentialRowId: string
  ): Promise<{ ok: boolean; remaining_count: number }> {
    return invokeEdgeFunction<{ ok: boolean; remaining_count: number }>(
      'portal-security',
      `/webauthn/credentials/${encodeURIComponent(credentialRowId)}`,
      { method: 'DELETE' }
    );
  },
};
