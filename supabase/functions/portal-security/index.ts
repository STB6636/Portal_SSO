import { handleCorsPreflight, jsonResponse } from '../_shared/cors.ts';
import { createAdminClient, resolveAuthenticatedActor } from '../_shared/auth.ts';
import { generateRandomToken, sha256Hex } from '../_shared/crypto.ts';

const DEFAULT_CONSENT_VERSION = '2026.2';
const DEFAULT_DOCUMENT_CODE = 'BMA-CLEO-SSO-LEGAL-2026.2';
const RP_NAME = 'Portal SSO - สำนักเทศกิจ';
const OTP_TTL_MS = 5 * 60_000;
const OTP_COOLDOWN_MS = 30_000;
const OTP_MAX_ATTEMPTS = 5;
const GAS_FETCH_TIMEOUT_MS = 15_000;
const WEBAUTHN_TTL_MS = 5 * 60_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function extractSubPath(pathname: string): string {
  const idx = pathname.indexOf('/portal-security');
  const raw = idx >= 0 ? pathname.slice(idx + '/portal-security'.length) : pathname;
  const trimmed = raw.replace(/\/+$/, '');
  return trimmed || '/';
}

function getClientIp(req: Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || null;
}

function resolveRpId(req: Request, fallbackUrl: URL): string {
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      return new URL(origin).hostname;
    } catch {
      // ignore invalid origin header
    }
  }
  return fallbackUrl.hostname;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function escapeIlikePattern(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

function isOriginMatchingRpId(origin: unknown, expectedRpId: string): boolean {
  if (!expectedRpId || typeof origin !== 'string' || !origin) return true;
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    const rp = expectedRpId.toLowerCase();
    return hostname === rp || hostname.endsWith(`.${rp}`);
  } catch {
    return false;
  }
}

function generateSixDigitOtp(): string {
  const maxUnbiased = 4_294_000_000; // largest multiple of 1,000,000 below 2^32
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < maxUnbiased) {
      return String(buf[0] % 1_000_000).padStart(6, '0');
    }
  }
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  if (local.length <= 2) return `${local[0] ?? '*'}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Converts an ASN.1 DER encoded ECDSA signature (as returned by WebAuthn authenticators)
 * to IEEE P1363 raw (r || s, 64 bytes for P-256) format expected by Web Crypto API.
 * Strictly validates DER framing (no trailing bytes) before falling back to raw 64-byte P1363.
 */
function derToP1363Signature(sig: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (sig.length >= 8 && sig[0] === 0x30) {
    let offset = 1;
    let seqLen = sig[offset++];
    let validHeader = true;
    if (seqLen & 0x80) {
      const lenBytes = seqLen & 0x7f;
      if (lenBytes === 0 || offset + lenBytes > sig.length) {
        validHeader = false;
      } else {
        seqLen = 0;
        for (let i = 0; i < lenBytes; i += 1) {
          seqLen = (seqLen << 8) | sig[offset++];
        }
      }
    }
    const seqEnd = offset + seqLen;
    if (validHeader && seqEnd === sig.length) {
      const readInt = (): Uint8Array | null => {
        if (offset >= seqEnd || sig[offset++] !== 0x02) return null;
        if (offset >= seqEnd) return null;
        let len = sig[offset++];
        if (len & 0x80) {
          const lenBytes = len & 0x7f;
          if (lenBytes === 0 || offset + lenBytes > seqEnd) return null;
          len = 0;
          for (let i = 0; i < lenBytes; i += 1) {
            len = (len << 8) | sig[offset++];
          }
        }
        if (len === 0 || offset + len > seqEnd) return null;
        let slice = sig.subarray(offset, offset + len);
        offset += len;
        while (slice.length > 32 && slice[0] === 0x00) {
          slice = slice.subarray(1);
        }
        if (slice.length > 32) return null;
        const padded = new Uint8Array(32);
        padded.set(slice, 32 - slice.length);
        return padded;
      };

      const r = readInt();
      const s = readInt();
      if (r && s && offset === seqEnd) {
        const out = new Uint8Array(new ArrayBuffer(64));
        out.set(r, 0);
        out.set(s, 32);
        return out;
      }
    }
  }

  if (sig.length === 64) {
    const rawOut = new Uint8Array(new ArrayBuffer(64));
    rawOut.set(sig);
    return rawOut;
  }

  return null;
}

async function getLatestConsentVersion(admin: ReturnType<typeof createAdminClient>): Promise<string> {
  const { data } = await admin
    .from('system_settings')
    .select('value')
    .eq('key', 'legal_consent_version')
    .maybeSingle();
  const val = String(data?.value || '').trim();
  return val || DEFAULT_CONSENT_VERSION;
}

async function getActorPersonnelEmail(
  admin: ReturnType<typeof createAdminClient>,
  personnelId: string | null
): Promise<string | null> {
  if (!personnelId) return null;
  const { data } = await admin
    .from('personnel')
    .select('email')
    .eq('id', personnelId)
    .maybeSingle();
  const val = String(data?.email || '').trim();
  return val || null;
}

async function resolveSignerSnapshot(
  admin: ReturnType<typeof createAdminClient>,
  actor: { id: string; personnel_id: string | null; auth_email: string | null }
): Promise<{ signer_full_name: string; signer_position: string | null }> {
  let signerFullName = '';
  let signerPosition: string | null = null;

  if (actor.personnel_id) {
    const { data: person } = await admin
      .from('v_personnel_directory')
      .select('full_name, prefix_name, first_name, last_name, position_display, position_name')
      .eq('id', actor.personnel_id)
      .maybeSingle();

    if (person) {
      const prefix = String(person.prefix_name || '').trim();
      const first = String(person.first_name || '').trim();
      const last = String(person.last_name || '').trim();
      signerFullName =
        String(person.full_name || '').trim() ||
        [`${prefix}${first}`.trim(), last].filter(Boolean).join(' ').trim();
      signerPosition =
        String(person.position_display || person.position_name || '').trim() || null;
    }

    if (!signerFullName) {
      const { data: rawPerson } = await admin
        .from('personnel')
        .select('first_name, last_name')
        .eq('id', actor.personnel_id)
        .maybeSingle();
      if (rawPerson) {
        signerFullName = [rawPerson.first_name, rawPerson.last_name]
          .map((part) => String(part || '').trim())
          .filter(Boolean)
          .join(' ')
          .trim();
      }
    }
  }

  if (!signerFullName) {
    const { data: userRow } = await admin
      .from('users')
      .select('username')
      .eq('id', actor.id)
      .maybeSingle();
    signerFullName =
      String(userRow?.username || '').trim() || actor.auth_email || actor.id;
  }

  return { signer_full_name: signerFullName, signer_position: signerPosition };
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  const url = new URL(req.url);
  const subPath = extractSubPath(url.pathname);
  const admin = createAdminClient();

  try {
    const authRes = await resolveAuthenticatedActor(req, admin);
    if (!authRes.ok) {
      return jsonResponse(
        { ok: false, success: false, code: authRes.code, message: authRes.message },
        authRes.status
      );
    }
    const { actor } = authRes;

    // 1. GET /consent
    if (subPath === '/consent' && req.method === 'GET') {
      const latestVersion = await getLatestConsentVersion(admin);
      const { data: consentRow } = await admin
        .from('user_legal_consents')
        .select(
          'consent_version, document_code, consent_document_hash, signer_full_name, signer_position, terms_acknowledged, personal_data_consented, accepted_at, accepted_via_app'
        )
        .eq('user_id', actor.id)
        .eq('consent_version', latestVersion)
        .maybeSingle();

      return jsonResponse({
        latest_version: latestVersion,
        has_accepted: Boolean(consentRow),
        accepted_at: consentRow?.accepted_at ?? null,
        accepted_via_app: consentRow?.accepted_via_app ?? null,
        consent_document_code: consentRow?.document_code ?? null,
        consent_document_hash: consentRow?.consent_document_hash ?? null,
        consent_signer_full_name: consentRow?.signer_full_name ?? null,
        consent_signer_position: consentRow?.signer_position ?? null,
        consent_terms_acknowledged: consentRow?.terms_acknowledged ?? null,
        consent_personal_data_consented: consentRow?.personal_data_consented ?? null,
      });
    }

    // 2. POST /consent (Append-Only / Immutable)
    if (subPath === '/consent' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const latestVersion = await getLatestConsentVersion(admin);
      const consentVersion = String(body.consent_version || '').trim().slice(0, 32) || latestVersion;
      const acceptedViaApp = String(body.accepted_via_app || '').trim().slice(0, 64) || 'PORTAL_SSO';
      const documentCode =
        String(body.document_code || '').trim().slice(0, 128) ||
        (consentVersion === DEFAULT_CONSENT_VERSION
          ? DEFAULT_DOCUMENT_CODE
          : `BMA-CLEO-SSO-LEGAL-${consentVersion}`);

      const rawHash =
        typeof body.consent_document_hash === 'string'
          ? body.consent_document_hash.trim().toLowerCase()
          : '';
      const consentDocumentHash = rawHash && SHA256_HEX_RE.test(rawHash) ? rawHash : null;

      // Backward compatibility: only treat omitted checkboxes as true if BOTH are omitted (legacy client).
      // If either field is present, BOTH must be strictly `true`.
      const isLegacyPayload =
        body.terms_acknowledged === undefined && body.personal_data_consented === undefined;
      const termsAcknowledged = isLegacyPayload ? true : body.terms_acknowledged === true;
      const personalDataConsented = isLegacyPayload ? true : body.personal_data_consented === true;

      if (!termsAcknowledged || !personalDataConsented) {
        return jsonResponse(
          {
            ok: false,
            message: 'กรุณายืนยันการรับทราบและให้ความยินยอมให้ครบทั้ง 2 รายการ',
          },
          400
        );
      }

      const consentSelectCols =
        'id, consent_version, document_code, consent_document_hash, signer_full_name, signer_position, terms_acknowledged, personal_data_consented, accepted_at, accepted_via_app';

      // Append-only: check if consent for (user_id, consent_version) already exists before inserting
      const { data: existingConsent } = await admin
        .from('user_legal_consents')
        .select(consentSelectCols)
        .eq('user_id', actor.id)
        .eq('consent_version', consentVersion)
        .maybeSingle();

      if (existingConsent) {
        return jsonResponse({
          ok: true,
          already_accepted: true,
          consent_version: existingConsent.consent_version,
          document_code: existingConsent.document_code,
          consent_document_hash: existingConsent.consent_document_hash,
          signer_full_name: existingConsent.signer_full_name,
          signer_position: existingConsent.signer_position,
          terms_acknowledged: existingConsent.terms_acknowledged,
          personal_data_consented: existingConsent.personal_data_consented,
          accepted_at: existingConsent.accepted_at,
          accepted_via_app: existingConsent.accepted_via_app,
        });
      }

      const ipAddress = getClientIp(req);
      const userAgent = (req.headers.get('user-agent') || '').slice(0, 500) || null;
      const nowIso = new Date().toISOString();
      const signerSnapshot = await resolveSignerSnapshot(admin, actor);

      const { data: inserted, error: insertErr } = await admin
        .from('user_legal_consents')
        .insert({
          user_id: actor.id,
          personnel_id: actor.personnel_id,
          consent_version: consentVersion,
          document_code: documentCode,
          consent_document_hash: consentDocumentHash,
          signer_full_name: signerSnapshot.signer_full_name,
          signer_position: signerSnapshot.signer_position,
          terms_acknowledged: termsAcknowledged,
          personal_data_consented: personalDataConsented,
          accepted_via_app: acceptedViaApp,
          ip_address: ipAddress,
          user_agent: userAgent,
          accepted_at: nowIso,
        })
        .select(consentSelectCols)
        .single();

      if (insertErr) {
        // Handle concurrent double-submission race cleanly without attempting UPDATE
        if (insertErr.code === '23505') {
          const { data: racedConsent } = await admin
            .from('user_legal_consents')
            .select(consentSelectCols)
            .eq('user_id', actor.id)
            .eq('consent_version', consentVersion)
            .maybeSingle();
          if (racedConsent) {
            return jsonResponse({
              ok: true,
              already_accepted: true,
              consent_version: racedConsent.consent_version,
              document_code: racedConsent.document_code,
              consent_document_hash: racedConsent.consent_document_hash,
              signer_full_name: racedConsent.signer_full_name,
              signer_position: racedConsent.signer_position,
              terms_acknowledged: racedConsent.terms_acknowledged,
              personal_data_consented: racedConsent.personal_data_consented,
              accepted_at: racedConsent.accepted_at,
              accepted_via_app: racedConsent.accepted_via_app,
            });
          }
        }
        return jsonResponse(
          { ok: false, message: `ไม่สามารถบันทึกการยินยอมข้อตกลงได้: ${insertErr.message}` },
          500
        );
      }

      await admin.from('audit_logs').insert({
        actor_user_id: actor.id,
        action: 'LEGAL_CONSENT_ACCEPTED',
        entity_type: 'user_legal_consents',
        entity_id: inserted?.id ?? actor.id,
        detail: {
          consent_version: consentVersion,
          document_code: documentCode,
          consent_document_hash: consentDocumentHash,
          signer_full_name: signerSnapshot.signer_full_name,
          signer_position: signerSnapshot.signer_position,
          terms_acknowledged: termsAcknowledged,
          personal_data_consented: personalDataConsented,
          accepted_via_app: acceptedViaApp,
          ip_address: ipAddress,
        },
      });

      return jsonResponse({
        ok: true,
        already_accepted: false,
        consent_version: inserted?.consent_version ?? consentVersion,
        document_code: inserted?.document_code ?? documentCode,
        consent_document_hash: inserted?.consent_document_hash ?? consentDocumentHash,
        signer_full_name: inserted?.signer_full_name ?? signerSnapshot.signer_full_name,
        signer_position: inserted?.signer_position ?? signerSnapshot.signer_position,
        terms_acknowledged: inserted?.terms_acknowledged ?? termsAcknowledged,
        personal_data_consented: inserted?.personal_data_consented ?? personalDataConsented,
        accepted_at: inserted?.accepted_at ?? nowIso,
        accepted_via_app: inserted?.accepted_via_app ?? acceptedViaApp,
      });
    }

    // 3. GET /status
    if (subPath === '/status' && req.method === 'GET') {
      const latestConsentVersion = await getLatestConsentVersion(admin);
      const [email, consentRes, prefRes, credRes] = await Promise.all([
        getActorPersonnelEmail(admin, actor.personnel_id),
        admin
          .from('user_legal_consents')
          .select(
            'consent_version, document_code, consent_document_hash, signer_full_name, signer_position, terms_acknowledged, personal_data_consented, accepted_at, accepted_via_app'
          )
          .eq('user_id', actor.id)
          .eq('consent_version', latestConsentVersion)
          .maybeSingle(),
        admin
          .from('user_security_preferences')
          .select(
            'user_id, two_fa_email_enabled, two_fa_totp_enabled, biometric_enabled, email_otp_verified_at, updated_at'
          )
          .eq('user_id', actor.id)
          .maybeSingle(),
        admin
          .from('user_webauthn_credentials')
          .select('id, credential_id, device_name, created_at, last_used_at')
          .eq('user_id', actor.id)
          .order('created_at', { ascending: false }),
      ]);

      const preferences = prefRes.data ?? {
        user_id: actor.id,
        two_fa_email_enabled: false,
        two_fa_totp_enabled: false,
        biometric_enabled: false,
        email_otp_verified_at: null,
        updated_at: null,
      };

      const consentRow = consentRes.data;

      return jsonResponse({
        email,
        has_accepted_consent: Boolean(consentRow),
        latest_consent_version: latestConsentVersion,
        consent_accepted_at: consentRow?.accepted_at ?? null,
        consent_accepted_via_app: consentRow?.accepted_via_app ?? null,
        consent_document_code: consentRow?.document_code ?? null,
        consent_document_hash: consentRow?.consent_document_hash ?? null,
        consent_signer_full_name: consentRow?.signer_full_name ?? null,
        consent_signer_position: consentRow?.signer_position ?? null,
        consent_terms_acknowledged: consentRow?.terms_acknowledged ?? null,
        consent_personal_data_consented: consentRow?.personal_data_consented ?? null,
        preferences,
        credentials: credRes.data ?? [],
      });
    }

    // 4. PUT /email (updates public.personnel.email ONLY — NEVER auth.users.email / users.auth_email)
    if (subPath === '/email' && req.method === 'PUT') {
      if (!actor.personnel_id) {
        return jsonResponse(
          { ok: false, message: 'ไม่พบข้อมูลทะเบียนบุคลากรที่เชื่อมโยงกับบัญชีผู้ใช้นี้' },
          400
        );
      }

      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
        return jsonResponse({ ok: false, message: 'รูปแบบอีเมลไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง' }, 400);
      }

      const { data: existing } = await admin
        .from('personnel')
        .select('id')
        .ilike('email', escapeIlikePattern(email))
        .neq('id', actor.personnel_id)
        .limit(1)
        .maybeSingle();

      if (existing) {
        return jsonResponse(
          { ok: false, message: 'อีเมลนี้ถูกใช้งานโดยบุคลากรท่านอื่นแล้ว กรุณาใช้อีเมลอื่น' },
          409
        );
      }

      const { error: updateErr } = await admin
        .from('personnel')
        .update({ email, updated_at: new Date().toISOString() })
        .eq('id', actor.personnel_id);

      if (updateErr) {
        return jsonResponse(
          { ok: false, message: `ไม่สามารถบันทึกอีเมลได้: ${updateErr.message}` },
          500
        );
      }

      return jsonResponse({ ok: true, email });
    }

    // 5. PUT /preferences
    if (subPath === '/preferences' && req.method === 'PUT') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const { data: existingPref } = await admin
        .from('user_security_preferences')
        .select(
          'two_fa_email_enabled, two_fa_totp_enabled, biometric_enabled, email_otp_verified_at'
        )
        .eq('user_id', actor.id)
        .maybeSingle();

      const nextTwoFaEmail =
        typeof body.two_fa_email_enabled === 'boolean'
          ? body.two_fa_email_enabled
          : Boolean(existingPref?.two_fa_email_enabled ?? false);
      const nextTwoFaTotp =
        typeof body.two_fa_totp_enabled === 'boolean'
          ? body.two_fa_totp_enabled
          : Boolean(existingPref?.two_fa_totp_enabled ?? false);
      const nextBiometric =
        typeof body.biometric_enabled === 'boolean'
          ? body.biometric_enabled
          : Boolean(existingPref?.biometric_enabled ?? false);

      if (nextTwoFaEmail) {
        const email = await getActorPersonnelEmail(admin, actor.personnel_id);
        if (!email) {
          return jsonResponse(
            {
              ok: false,
              message: 'กรุณาระบุอีเมลส่วนตัวก่อนเปิดใช้งานการยืนยันตัวตน 2 ชั้นผ่าน Email OTP',
            },
            400
          );
        }
      }

      if (body.biometric_enabled === true) {
        const { count: credCount } = await admin
          .from('user_webauthn_credentials')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', actor.id);
        if ((credCount ?? 0) === 0) {
          return jsonResponse(
            {
              ok: false,
              message: 'กรุณาลงทะเบียนอุปกรณ์ไบโอเมทริกอย่างน้อย 1 เครื่องก่อนเปิดใช้งาน',
            },
            400
          );
        }
      }

      const nowIso = new Date().toISOString();
      const { data: savedPref, error: prefErr } = await admin
        .from('user_security_preferences')
        .upsert(
          {
            user_id: actor.id,
            two_fa_email_enabled: nextTwoFaEmail,
            two_fa_totp_enabled: nextTwoFaTotp,
            biometric_enabled: nextBiometric,
            email_otp_verified_at: existingPref?.email_otp_verified_at ?? null,
            updated_at: nowIso,
          },
          { onConflict: 'user_id' }
        )
        .select(
          'user_id, two_fa_email_enabled, two_fa_totp_enabled, biometric_enabled, email_otp_verified_at, updated_at'
        )
        .single();

      if (prefErr) {
        return jsonResponse(
          { ok: false, message: `ไม่สามารถบันทึกการตั้งค่าความปลอดภัยได้: ${prefErr.message}` },
          500
        );
      }

      return jsonResponse({ ok: true, preferences: savedPref });
    }

    // 6. POST /otp/send
    if (subPath === '/otp/send' && req.method === 'POST') {
      const email = await getActorPersonnelEmail(admin, actor.personnel_id);
      if (!email || !EMAIL_RE.test(email)) {
        return jsonResponse(
          { ok: false, message: 'ไม่พบอีเมลส่วนตัวในข้อมูลบุคลากร กรุณาระบุอีเมลก่อนขอรหัส OTP' },
          400
        );
      }

      const { data: gasSetting } = await admin
        .from('system_settings')
        .select('value')
        .eq('key', 'google_drive_script_url')
        .maybeSingle();
      const gasUrl = String(gasSetting?.value || '').trim();
      if (!gasUrl) {
        return jsonResponse(
          {
            ok: false,
            message:
              'ยังไม่ได้ตั้งค่า Google Apps Script Web App URL (google_drive_script_url) สำหรับส่งอีเมล OTP กรุณาติดต่อผู้ดูแลระบบ',
          },
          503
        );
      }

      const cooldownSince = new Date(Date.now() - OTP_COOLDOWN_MS).toISOString();
      const { data: recentOtp } = await admin
        .from('security_tokens')
        .select('id, created_at')
        .eq('user_id', actor.id)
        .eq('token_type', 'EMAIL_OTP')
        .is('used_at', null)
        .gt('created_at', cooldownSince)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (recentOtp) {
        return jsonResponse(
          {
            ok: false,
            message: 'กรุณารอสักครู่ (30 วินาที) ก่อนขอรหัส OTP ใหม่อีกครั้ง',
          },
          429
        );
      }

      const otp = generateSixDigitOtp();
      const salt = generateRandomToken(16);
      const tokenHash = await sha256Hex(`${actor.id}:${salt}:${otp}`);
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

      // Invalidate previous unused EMAIL_OTP tokens for this user
      await admin
        .from('security_tokens')
        .update({ used_at: nowIso })
        .eq('user_id', actor.id)
        .eq('token_type', 'EMAIL_OTP')
        .is('used_at', null);

      const { data: insertedToken, error: insertErr } = await admin
        .from('security_tokens')
        .insert({
          token_type: 'EMAIL_OTP',
          token_hash: tokenHash,
          user_id: actor.id,
          payload: { email, attempts: 0, salt },
          expires_at: expiresAt,
        })
        .select('id')
        .single();

      if (insertErr) {
        return jsonResponse(
          { ok: false, message: `ไม่สามารถสร้างรหัส OTP ได้: ${insertErr.message}` },
          500
        );
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), GAS_FETCH_TIMEOUT_MS);
      try {
        const gasRes = await fetch(gasUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'sendOtpEmail',
            to: email,
            otp,
            appName: RP_NAME,
            expiresMinutes: 5,
          }),
          signal: controller.signal,
        });

        const gasText = await gasRes.text();
        let gasJson: Record<string, unknown> | null = null;
        try {
          const parsed: unknown = JSON.parse(gasText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            gasJson = parsed as Record<string, unknown>;
          }
        } catch {
          gasJson = null;
        }

        const gasReportedError =
          !gasRes.ok ||
          gasJson === null ||
          gasJson.ok === false ||
          gasJson.success === false ||
          Boolean(gasJson.error);

        if (gasReportedError) {
          if (insertedToken?.id) {
            await admin
              .from('security_tokens')
              .update({ used_at: new Date().toISOString() })
              .eq('id', insertedToken.id);
          }
          const detail = String(
            gasJson?.message ||
              gasJson?.error ||
              (gasJson === null ? 'GAS ไม่ได้ส่งผลลัพธ์ JSON กลับมา (ตรวจสอบสิทธิ์การ Deploy)' : `HTTP ${gasRes.status}`)
          );
          return jsonResponse(
            {
              ok: false,
              message: `ไม่สามารถส่งอีเมล OTP ผ่าน Google Apps Script ได้ (${detail})`,
            },
            502
          );
        }
      } catch (fetchErr) {
        if (insertedToken?.id) {
          await admin
            .from('security_tokens')
            .update({ used_at: new Date().toISOString() })
            .eq('id', insertedToken.id);
        }
        return jsonResponse(
          {
            ok: false,
            message: `เชื่อมต่อบริการส่งอีเมล OTP ไม่สำเร็จ: ${String(fetchErr)}`,
          },
          502
        );
      } finally {
        clearTimeout(timeoutId);
      }

      return jsonResponse({
        ok: true,
        masked_email: maskEmail(email),
        expires_in_seconds: 300,
      });
    }

    // 7. POST /otp/verify
    if (subPath === '/otp/verify' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const otp = String(body.otp || '').trim();
      if (!/^\d{6}$/.test(otp)) {
        return jsonResponse({ ok: false, message: 'กรุณากรอกรหัส OTP ตัวเลข 6 หลัก' }, 400);
      }

      const nowIso = new Date().toISOString();
      const { data: tokenRow } = await admin
        .from('security_tokens')
        .select('id, token_hash, payload, expires_at')
        .eq('user_id', actor.id)
        .eq('token_type', 'EMAIL_OTP')
        .is('used_at', null)
        .gt('expires_at', nowIso)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!tokenRow) {
        return jsonResponse(
          { ok: false, message: 'รหัส OTP หมดอายุหรือไม่พบคำขอ กรุณาขอรหัส OTP ใหม่' },
          400
        );
      }

      const payload = (tokenRow.payload ?? {}) as Record<string, unknown>;
      const attempts = Number(payload.attempts ?? 0);
      if (attempts >= OTP_MAX_ATTEMPTS) {
        await admin
          .from('security_tokens')
          .update({ used_at: nowIso })
          .eq('id', tokenRow.id)
          .is('used_at', null);
        return jsonResponse(
          { ok: false, message: 'กรอกรหัส OTP ผิดเกินกำหนด กรุณาขอรหัส OTP ใหม่' },
          429
        );
      }

      const salt = String(payload.salt || '');
      const candidateHash = await sha256Hex(`${actor.id}:${salt}:${otp}`);
      if (!constantTimeEqualHex(candidateHash, String(tokenRow.token_hash))) {
        const nextAttempts = attempts + 1;
        await admin
          .from('security_tokens')
          .update({
            payload: { ...payload, attempts: nextAttempts },
            ...(nextAttempts >= OTP_MAX_ATTEMPTS ? { used_at: nowIso } : {}),
          })
          .eq('id', tokenRow.id);

        return jsonResponse(
          {
            ok: false,
            message:
              nextAttempts >= OTP_MAX_ATTEMPTS
                ? 'กรอกรหัส OTP ผิดครบ 5 ครั้ง กรุณาขอรหัส OTP ใหม่'
                : `รหัส OTP ไม่ถูกต้อง (เหลือโอกาสอีก ${OTP_MAX_ATTEMPTS - nextAttempts} ครั้ง)`,
          },
          400
        );
      }

      const { data: consumedOtp } = await admin
        .from('security_tokens')
        .update({ used_at: nowIso })
        .eq('id', tokenRow.id)
        .is('used_at', null)
        .select('id')
        .maybeSingle();

      if (!consumedOtp) {
        return jsonResponse(
          { ok: false, message: 'รหัส OTP ถูกใช้งานไปแล้ว กรุณาขอรหัส OTP ใหม่' },
          400
        );
      }

      const { data: existingPref } = await admin
        .from('user_security_preferences')
        .select('two_fa_email_enabled, two_fa_totp_enabled, biometric_enabled')
        .eq('user_id', actor.id)
        .maybeSingle();

      await admin.from('user_security_preferences').upsert(
        {
          user_id: actor.id,
          two_fa_email_enabled: Boolean(existingPref?.two_fa_email_enabled ?? false),
          two_fa_totp_enabled: Boolean(existingPref?.two_fa_totp_enabled ?? false),
          biometric_enabled: Boolean(existingPref?.biometric_enabled ?? false),
          email_otp_verified_at: nowIso,
          updated_at: nowIso,
        },
        { onConflict: 'user_id' }
      );

      return jsonResponse({ ok: true, verified: true });
    }

    // 8. POST /webauthn/register-options
    if (subPath === '/webauthn/register-options' && req.method === 'POST') {
      const challengeBytes = new Uint8Array(32);
      crypto.getRandomValues(challengeBytes);
      const challenge = bytesToBase64Url(challengeBytes);
      const rpId = resolveRpId(req, url);
      const tokenHash = await sha256Hex(`${actor.id}:register:${challenge}`);
      const expiresAt = new Date(Date.now() + WEBAUTHN_TTL_MS).toISOString();

      const [{ data: userRow }, { data: personRow }, { data: existingCreds }] = await Promise.all([
        admin.from('users').select('username').eq('id', actor.id).maybeSingle(),
        actor.personnel_id
          ? admin
              .from('personnel')
              .select('first_name, last_name')
              .eq('id', actor.personnel_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        admin
          .from('user_webauthn_credentials')
          .select('credential_id, transports')
          .eq('user_id', actor.id),
      ]);

      const { error: tokenErr } = await admin.from('security_tokens').insert({
        token_type: 'WEBAUTHN_CHALLENGE',
        token_hash: tokenHash,
        user_id: actor.id,
        payload: { purpose: 'register', challenge, rpId },
        expires_at: expiresAt,
      });

      if (tokenErr) {
        return jsonResponse(
          { ok: false, message: `ไม่สามารถสร้างคำขอลงทะเบียนไบโอเมทริกได้: ${tokenErr.message}` },
          500
        );
      }

      const username = String(userRow?.username || actor.id);
      const displayName =
        personRow && (personRow.first_name || personRow.last_name)
          ? `${personRow.first_name ?? ''} ${personRow.last_name ?? ''}`.trim()
          : username;

      return jsonResponse({
        challenge,
        rp: { name: RP_NAME, id: rpId },
        user: {
          id: bytesToBase64Url(new TextEncoder().encode(actor.id)),
          name: username,
          displayName,
        },
        excludeCredentials: (existingCreds ?? []).map((c) => ({
          id: c.credential_id,
          type: 'public-key',
          transports: Array.isArray(c.transports) ? c.transports : ['internal'],
        })),
      });
    }

    // 9. POST /webauthn/register-verify
    if (subPath === '/webauthn/register-verify' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const challenge = String(body.challenge || '').trim();
      const credentialId = String(body.credential_id || '').trim();
      const publicKeySpki = String(body.public_key_spki || '').trim();
      const deviceName = String(body.device_name || '').trim().slice(0, 100) || 'อุปกรณ์มือถือ';
      const transports = Array.isArray(body.transports)
        ? body.transports.map((t) => String(t)).filter(Boolean)
        : ['internal'];
      const clientDataJsonB64 = typeof body.client_data_json === 'string' ? body.client_data_json : '';

      if (!challenge || !credentialId || !publicKeySpki) {
        return jsonResponse(
          { ok: false, message: 'ข้อมูลลงทะเบียนไบโอเมทริกไม่ครบถ้วน' },
          400
        );
      }

      const nowIso = new Date().toISOString();
      const tokenHash = await sha256Hex(`${actor.id}:register:${challenge}`);
      const { data: tokenRow } = await admin
        .from('security_tokens')
        .select('id, payload')
        .eq('user_id', actor.id)
        .eq('token_type', 'WEBAUTHN_CHALLENGE')
        .eq('token_hash', tokenHash)
        .is('used_at', null)
        .gt('expires_at', nowIso)
        .maybeSingle();

      if (!tokenRow) {
        return jsonResponse(
          { ok: false, message: 'คำขอลงทะเบียนไบโอเมทริกหมดอายุหรือไม่ถูกต้อง กรุณาลองใหม่' },
          400
        );
      }

      // Single-use challenge: atomically consume before verification
      const { data: consumedRegChallenge } = await admin
        .from('security_tokens')
        .update({ used_at: nowIso })
        .eq('id', tokenRow.id)
        .is('used_at', null)
        .select('id')
        .maybeSingle();

      if (!consumedRegChallenge) {
        return jsonResponse(
          { ok: false, message: 'คำขอลงทะเบียนไบโอเมทริกถูกใช้งานไปแล้ว กรุณาลองใหม่' },
          400
        );
      }

      const regTokenPayload = (tokenRow.payload ?? {}) as Record<string, unknown>;
      const regExpectedRpId = String(regTokenPayload.rpId || '').trim();

      if (clientDataJsonB64) {
        try {
          const clientDataBytes = base64UrlToBytes(clientDataJsonB64);
          const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes)) as Record<
            string,
            unknown
          >;
          if (
            clientData.type !== 'webauthn.create' ||
            clientData.challenge !== challenge ||
            !isOriginMatchingRpId(clientData.origin, regExpectedRpId)
          ) {
            return jsonResponse(
              { ok: false, message: 'ข้อมูล ClientDataJSON ไม่ตรงกับคำขอลงทะเบียน' },
              400
            );
          }
        } catch {
          return jsonResponse({ ok: false, message: 'รูปแบบ ClientDataJSON ไม่ถูกต้อง' }, 400);
        }
      }

      // Validate that public_key_spki is a valid ECDSA P-256 SPKI key
      try {
        const spkiBytes = base64UrlToBytes(publicKeySpki);
        await crypto.subtle.importKey(
          'spki',
          spkiBytes,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        );
      } catch {
        return jsonResponse(
          { ok: false, message: 'รูปแบบกุญแจสาธารณะ (SPKI P-256) ไม่รองรับหรือไม่ถูกต้อง' },
          400
        );
      }

      const { data: insertedCred, error: credErr } = await admin
        .from('user_webauthn_credentials')
        .insert({
          user_id: actor.id,
          credential_id: credentialId,
          public_key_spki: publicKeySpki,
          device_name: deviceName,
          transports: transports.length > 0 ? transports : ['internal'],
          sign_count: 0,
        })
        .select('id, credential_id, device_name, created_at, last_used_at')
        .single();

      if (credErr) {
        if (credErr.code === '23505') {
          return jsonResponse(
            { ok: false, message: 'อุปกรณ์ไบโอเมทริกนี้ถูกลงทะเบียนไว้แล้ว' },
            409
          );
        }
        return jsonResponse(
          { ok: false, message: `ไม่สามารถบันทึกอุปกรณ์ไบโอเมทริกได้: ${credErr.message}` },
          400
        );
      }

      const { data: existingPref } = await admin
        .from('user_security_preferences')
        .select('two_fa_email_enabled, two_fa_totp_enabled, email_otp_verified_at')
        .eq('user_id', actor.id)
        .maybeSingle();

      await admin.from('user_security_preferences').upsert(
        {
          user_id: actor.id,
          two_fa_email_enabled: Boolean(existingPref?.two_fa_email_enabled ?? false),
          two_fa_totp_enabled: Boolean(existingPref?.two_fa_totp_enabled ?? false),
          biometric_enabled: true,
          email_otp_verified_at: existingPref?.email_otp_verified_at ?? null,
          updated_at: nowIso,
        },
        { onConflict: 'user_id' }
      );

      return jsonResponse({ ok: true, credential: insertedCred });
    }

    // 10. DELETE /webauthn/credentials/:id
    const credDeleteMatch = subPath.match(/^\/webauthn\/credentials\/([^/]+)$/);
    if (credDeleteMatch && req.method === 'DELETE') {
      const credRowId = decodeURIComponent(credDeleteMatch[1]);
      if (!UUID_RE.test(credRowId)) {
        return jsonResponse({ ok: false, message: 'รหัสอุปกรณ์ไม่ถูกต้อง' }, 400);
      }

      const { data: deleted, error: delErr } = await admin
        .from('user_webauthn_credentials')
        .delete()
        .eq('id', credRowId)
        .eq('user_id', actor.id)
        .select('id');

      if (delErr) {
        return jsonResponse(
          { ok: false, message: `ไม่สามารถลบอุปกรณ์ไบโอเมทริกได้: ${delErr.message}` },
          500
        );
      }
      if (!deleted || deleted.length === 0) {
        return jsonResponse({ ok: false, message: 'ไม่พบอุปกรณ์ไบโอเมทริกที่ต้องการลบ' }, 404);
      }

      const { count: remainingCount } = await admin
        .from('user_webauthn_credentials')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', actor.id);

      const remaining = remainingCount ?? 0;
      if (remaining === 0) {
        await admin
          .from('user_security_preferences')
          .update({ biometric_enabled: false, updated_at: new Date().toISOString() })
          .eq('user_id', actor.id);
      }

      return jsonResponse({ ok: true, remaining_count: remaining });
    }

    // 11. POST /webauthn/auth-options
    if (subPath === '/webauthn/auth-options' && req.method === 'POST') {
      const { data: creds } = await admin
        .from('user_webauthn_credentials')
        .select('credential_id, transports')
        .eq('user_id', actor.id);

      if (!creds || creds.length === 0) {
        return jsonResponse(
          { ok: false, message: 'ยังไม่ได้ลงทะเบียนอุปกรณ์ไบโอเมทริกสำหรับบัญชีนี้' },
          400
        );
      }

      const challengeBytes = new Uint8Array(32);
      crypto.getRandomValues(challengeBytes);
      const challenge = bytesToBase64Url(challengeBytes);
      const rpId = resolveRpId(req, url);
      const tokenHash = await sha256Hex(`${actor.id}:auth:${challenge}`);
      const expiresAt = new Date(Date.now() + WEBAUTHN_TTL_MS).toISOString();

      const { error: tokenErr } = await admin.from('security_tokens').insert({
        token_type: 'WEBAUTHN_CHALLENGE',
        token_hash: tokenHash,
        user_id: actor.id,
        payload: { purpose: 'auth', challenge, rpId },
        expires_at: expiresAt,
      });

      if (tokenErr) {
        return jsonResponse(
          { ok: false, message: `ไม่สามารถสร้างคำขอยืนยันตัวตนไบโอเมทริกได้: ${tokenErr.message}` },
          500
        );
      }

      return jsonResponse({
        challenge,
        rpId,
        allowCredentials: creds.map((c) => ({
          id: c.credential_id,
          type: 'public-key',
          transports: Array.isArray(c.transports) ? c.transports : ['internal'],
        })),
      });
    }

    // 12. POST /webauthn/auth-verify
    if (subPath === '/webauthn/auth-verify' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const challenge = String(body.challenge || '').trim();
      const credentialId = String(body.credential_id || '').trim();
      const authDataB64 = String(body.authenticator_data || '').trim();
      const clientDataB64 = String(body.client_data_json || '').trim();
      const signatureB64 = String(body.signature || '').trim();

      if (!challenge || !credentialId || !authDataB64 || !clientDataB64 || !signatureB64) {
        return jsonResponse(
          { ok: false, message: 'ข้อมูลยืนยันตัวตนไบโอเมทริกไม่ครบถ้วน' },
          400
        );
      }

      const nowIso = new Date().toISOString();
      const tokenHash = await sha256Hex(`${actor.id}:auth:${challenge}`);
      const { data: tokenRow } = await admin
        .from('security_tokens')
        .select('id, payload')
        .eq('user_id', actor.id)
        .eq('token_type', 'WEBAUTHN_CHALLENGE')
        .eq('token_hash', tokenHash)
        .is('used_at', null)
        .gt('expires_at', nowIso)
        .maybeSingle();

      if (!tokenRow) {
        return jsonResponse(
          { ok: false, message: 'คำขอยืนยันตัวตนไบโอเมทริกหมดอายุหรือไม่ถูกต้อง กรุณาลองใหม่' },
          400
        );
      }

      // Single-use challenge: atomically consume before verification
      const { data: consumedAuthChallenge } = await admin
        .from('security_tokens')
        .update({ used_at: nowIso })
        .eq('id', tokenRow.id)
        .is('used_at', null)
        .select('id')
        .maybeSingle();

      if (!consumedAuthChallenge) {
        return jsonResponse(
          { ok: false, message: 'คำขอยืนยันตัวตนไบโอเมทริกถูกใช้งานไปแล้ว กรุณาลองใหม่' },
          400
        );
      }

      const { data: cred } = await admin
        .from('user_webauthn_credentials')
        .select('id, credential_id, public_key_spki, sign_count')
        .eq('user_id', actor.id)
        .eq('credential_id', credentialId)
        .maybeSingle();

      if (!cred) {
        return jsonResponse(
          { ok: false, message: 'ไม่พบอุปกรณ์ไบโอเมทริกที่ลงทะเบียนไว้สำหรับบัญชีนี้' },
          404
        );
      }

      let authDataBytes: Uint8Array<ArrayBuffer>;
      let clientDataBytes: Uint8Array<ArrayBuffer>;
      let rawSigBytes: Uint8Array<ArrayBuffer>;
      let spkiBytes: Uint8Array<ArrayBuffer>;
      try {
        authDataBytes = base64UrlToBytes(authDataB64);
        clientDataBytes = base64UrlToBytes(clientDataB64);
        rawSigBytes = base64UrlToBytes(signatureB64);
        spkiBytes = base64UrlToBytes(cred.public_key_spki);
      } catch {
        return jsonResponse({ ok: false, message: 'รูปแบบข้อมูล WebAuthn ไม่ถูกต้อง' }, 400);
      }

      if (authDataBytes.length < 37) {
        return jsonResponse({ ok: false, message: 'ข้อมูล AuthenticatorData ไม่ถูกต้อง' }, 400);
      }

      const tokenPayload = (tokenRow.payload ?? {}) as Record<string, unknown>;
      const expectedRpId = String(tokenPayload.rpId || '').trim();

      // Verify clientDataJSON (type, challenge, and origin)
      try {
        const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes)) as Record<
          string,
          unknown
        >;
        if (
          clientData.type !== 'webauthn.get' ||
          clientData.challenge !== challenge ||
          !isOriginMatchingRpId(clientData.origin, expectedRpId)
        ) {
          return jsonResponse(
            { ok: false, message: 'ข้อมูล ClientDataJSON ไม่ตรงกับคำขอยืนยันตัวตน' },
            401
          );
        }
      } catch {
        return jsonResponse({ ok: false, message: 'ไม่สามารถอ่าน ClientDataJSON ได้' }, 400);
      }

      // Verify User Present (UP, bit 0) and User Verified (UV, bit 2) flags
      const flags = authDataBytes[32];
      if ((flags & 0x01) === 0 || (flags & 0x04) === 0) {
        return jsonResponse(
          { ok: false, message: 'ไม่พบสัญญาณการยืนยันตัวตนด้วยไบโอเมทริกจากผู้ใช้ (UP/UV flag)' },
          401
        );
      }

      // Verify rpIdHash if recorded on challenge
      if (expectedRpId) {
        const expectedRpIdHash = new Uint8Array(
          await crypto.subtle.digest('SHA-256', new TextEncoder().encode(expectedRpId))
        );
        const actualRpIdHash = authDataBytes.subarray(0, 32);
        let rpMatch = true;
        for (let i = 0; i < 32; i += 1) {
          if (expectedRpIdHash[i] !== actualRpIdHash[i]) {
            rpMatch = false;
            break;
          }
        }
        if (!rpMatch) {
          return jsonResponse(
            { ok: false, message: 'โดเมน (RP ID) ของอุปกรณ์ไม่ตรงกับระบบ' },
            401
          );
        }
      }

      // Verify ECDSA P-256 (ES256) signature over authenticatorData || SHA-256(clientDataJSON)
      const p1363Sig = derToP1363Signature(rawSigBytes);
      if (!p1363Sig) {
        return jsonResponse({ ok: false, message: 'รูปแบบลายเซ็นดิจิทัลไม่ถูกต้อง' }, 401);
      }

      const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
      const signedPayload = new Uint8Array(
        new ArrayBuffer(authDataBytes.length + clientDataHash.length)
      );
      signedPayload.set(authDataBytes, 0);
      signedPayload.set(clientDataHash, authDataBytes.length);

      let verified = false;
      try {
        const cryptoKey = await crypto.subtle.importKey(
          'spki',
          spkiBytes,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        );
        verified = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          cryptoKey,
          p1363Sig,
          signedPayload
        );
      } catch {
        verified = false;
      }

      if (!verified) {
        return jsonResponse(
          { ok: false, message: 'การยืนยันลายเซ็นไบโอเมทริกไม่ถูกต้อง' },
          401
        );
      }

      const signCountView = new DataView(
        authDataBytes.buffer,
        authDataBytes.byteOffset + 33,
        4
      );
      const nextSignCount = signCountView.getUint32(0, false);
      const storedSignCount = Number(cred.sign_count ?? 0);

      // WebAuthn §7.2 step 21: reject rollback / cloned authenticator when counter is active (> 0)
      if (storedSignCount > 0 && nextSignCount <= storedSignCount) {
        return jsonResponse(
          {
            ok: false,
            message: 'ตรวจพบความผิดปกติของตัวนับอุปกรณ์ไบโอเมทริก (Sign Count) กรุณาลงทะเบียนอุปกรณ์ใหม่',
          },
          401
        );
      }

      await admin
        .from('user_webauthn_credentials')
        .update({
          sign_count: nextSignCount,
          last_used_at: nowIso,
        })
        .eq('id', cred.id);

      return jsonResponse({
        ok: true,
        verified: true,
        credential_id: cred.credential_id,
      });
    }

    return jsonResponse({ ok: false, message: `Unknown portal-security route: ${req.method} ${subPath}` }, 404);
  } catch (err) {
    return jsonResponse({ ok: false, message: String(err) }, 500);
  }
});
