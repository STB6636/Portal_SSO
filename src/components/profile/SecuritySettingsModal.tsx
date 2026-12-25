import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useInRouterContext, useNavigate, type NavigateFunction } from 'react-router-dom';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import { LegalConsentModal } from '@/components/auth/LegalConsentModal';
import { securityService, type TotpEnrollResult, type TotpFactorInfo } from '@/services/securityService';
import { supabase } from '@/lib/supabaseClient';
import { useAuthStore } from '@/stores/useAuthStore';
import { useUiStore } from '@/stores/useUiStore';
import { formatThaiDateTime } from '@/lib/thaiDate';
import { LEGAL_CONSENT_VERSION, LEGAL_DOCUMENT_CODE } from '@/constants/legalAgreementContent';
import type {
  LegalConsentStatus,
  SecurityStatusResponse,
  UserWebAuthnCredential,
} from '@/types/domain.types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FORCE_RELOGIN_REASON_STORAGE_KEY = 'portal_sso_force_relogin_reason';

function formatShortHash(hash: string): string {
  const clean = hash.trim();
  if (clean.length <= 24) return clean;
  return `${clean.slice(0, 14)}…${clean.slice(-10)}`;
}

export interface SecuritySettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function SecuritySettingsModal({ open, onClose }: SecuritySettingsModalProps) {
  const inRouter = useInRouterContext();
  if (!open) return null;
  if (inRouter) {
    return <SecuritySettingsModalBodyWithRouter onClose={onClose} />;
  }
  return <SecuritySettingsModalBody onClose={onClose} />;
}

function SecuritySettingsModalBodyWithRouter({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  return <SecuritySettingsModalBody onClose={onClose} navigate={navigate} />;
}

function SecuritySettingsModalBody({
  onClose,
  navigate,
}: {
  onClose: () => void;
  navigate?: NavigateFunction;
}) {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const showToast = useUiStore((s) => s.showToast);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<SecurityStatusResponse | null>(null);
  const [consentInfo, setConsentInfo] = useState<LegalConsentStatus | null>(null);
  const [totpFactors, setTotpFactors] = useState<TotpFactorInfo[]>([]);
  const [biometricSupported, setBiometricSupported] = useState<boolean>(false);
  const mountedRef = useRef(true);

  // Section 1: Personal Email
  const [emailInput, setEmailInput] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  // Section 2: Email OTP toggle
  const [togglingEmailOtp, setTogglingEmailOtp] = useState(false);

  // Section 3: TOTP
  const [enrollingTotp, setEnrollingTotp] = useState(false);
  const [totpEnrollData, setTotpEnrollData] = useState<TotpEnrollResult | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [verifyingTotp, setVerifyingTotp] = useState(false);
  const [disablingTotp, setDisablingTotp] = useState(false);

  // Section 4: Biometric / WebAuthn
  const [deviceName, setDeviceName] = useState('');
  const [registeringDevice, setRegisteringDevice] = useState(false);
  const [removingDeviceId, setRemovingDeviceId] = useState<string | null>(null);
  const [togglingBiometric, setTogglingBiometric] = useState(false);

  // Section 5: Read-only Legal Consent preview
  const [legalPreviewOpen, setLegalPreviewOpen] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [secStatus, factors, bioSupport, consentStatus] = await Promise.all([
        securityService.getSecurityStatus(),
        securityService.listTotpFactors().catch(() => [] as TotpFactorInfo[]),
        securityService.isBiometricSupported().catch(() => false),
        securityService.getConsentStatus().catch(() => null),
      ]);
      if (!mountedRef.current) return;
      setStatus(secStatus);
      setEmailInput(secStatus.email ?? useAuthStore.getState().user?.email ?? '');
      setTotpFactors(factors);
      setBiometricSupported(bioSupport);
      setConsentInfo(consentStatus);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg =
        err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลตั้งค่าความปลอดภัยได้';
      setLoadError(msg);
      showToast(msg, 'error');
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [showToast]);

  useEffect(() => {
    mountedRef.current = true;
    void loadAll();
    return () => {
      mountedRef.current = false;
    };
  }, [loadAll]);

  const savedEmail = (status?.email ?? '').trim();
  const emailOtpEnabled = Boolean(status?.preferences?.two_fa_email_enabled);
  const verifiedTotpFactors = totpFactors.filter((f) => f.status === 'verified');
  const totpEnabled =
    Boolean(status?.preferences?.two_fa_totp_enabled) || verifiedTotpFactors.length > 0;
  const credentials: UserWebAuthnCredential[] = status?.credentials ?? [];
  const biometricEnabled = Boolean(status?.preferences?.biometric_enabled);

  const consentAccepted = Boolean(status?.has_accepted_consent || consentInfo?.has_accepted);
  const consentVersion =
    consentInfo?.latest_version || status?.latest_consent_version || LEGAL_CONSENT_VERSION;
  const consentAcceptedAt = consentInfo?.accepted_at ?? status?.consent_accepted_at ?? null;
  const consentAcceptedViaApp =
    consentInfo?.accepted_via_app ||
    status?.consent_accepted_via_app ||
    (consentAccepted ? 'PORTAL_SSO' : undefined);
  const consentDocumentCode =
    consentInfo?.consent_document_code ||
    status?.consent_document_code ||
    (consentVersion === LEGAL_CONSENT_VERSION
      ? LEGAL_DOCUMENT_CODE
      : `BMA-CLEO-SSO-LEGAL-${consentVersion}`);
  const consentDocumentHash =
    consentInfo?.consent_document_hash ?? status?.consent_document_hash ?? null;
  const consentSignerFullName =
    consentInfo?.consent_signer_full_name ?? status?.consent_signer_full_name ?? null;
  const consentSignerPosition =
    consentInfo?.consent_signer_position ?? status?.consent_signer_position ?? null;

  const triggerForceRelogin = useCallback(
    async (reasonLabel: string) => {
      try {
        window.sessionStorage.setItem(FORCE_RELOGIN_REASON_STORAGE_KEY, 'security_updated');
      } catch {
        // ignore restricted storage
      }
      showToast(`${reasonLabel} — กำลังนำท่านไปหน้าเข้าสู่ระบบใหม่เพื่อความปลอดภัย`, 'info');
      try {
        const res = await supabase.auth.signOut({ scope: 'global' });
        if (res?.error) {
          await supabase.auth.signOut().catch(() => {});
        }
      } catch {
        try {
          await supabase.auth.signOut();
        } catch {
          // ignore
        }
      }
      useAuthStore.getState().clearAuth();
      onClose();
      if (navigate) {
        navigate('/login?reason=security_updated', { replace: true });
      }
    },
    [showToast, onClose, navigate]
  );

  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = emailInput.trim();
    if (!trimmed || !EMAIL_RE.test(trimmed)) {
      showToast('กรุณากรอกรูปแบบอีเมลส่วนตัวให้ถูกต้อง', 'warning');
      return;
    }
    setSavingEmail(true);
    try {
      const res = await securityService.updatePersonalEmail(trimmed);
      setStatus((prev) => (prev ? { ...prev, email: res.email } : prev));
      setEmailInput(res.email);
      if (user) {
        setUser({ ...user, email: res.email });
      }
      await triggerForceRelogin('บันทึกอีเมลส่วนตัวเรียบร้อยแล้ว');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'บันทึกอีเมลส่วนตัวไม่สำเร็จ', 'error');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleToggleEmailOtp = async () => {
    if (!savedEmail || togglingEmailOtp) return;
    const nextVal = !emailOtpEnabled;
    setTogglingEmailOtp(true);
    try {
      const res = await securityService.updateSecurityPreferences({
        two_fa_email_enabled: nextVal,
      });
      setStatus((prev) => (prev ? { ...prev, preferences: res.preferences } : prev));
      await triggerForceRelogin(
        nextVal
          ? 'เปิดใช้งานการยืนยันตัวตน 2 ขั้นตอนผ่านอีเมลแล้ว'
          : 'ปิดใช้งานการยืนยันตัวตน 2 ขั้นตอนผ่านอีเมลแล้ว'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'อัปเดตสถานะ Email OTP ไม่สำเร็จ', 'error');
    } finally {
      setTogglingEmailOtp(false);
    }
  };

  const handleStartEnrollTotp = async () => {
    setEnrollingTotp(true);
    try {
      const data = await securityService.enrollTotp('Google Authenticator');
      setTotpEnrollData(data);
      setTotpCode('');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'ไม่สามารถเริ่มตั้งค่า Google Authenticator ได้',
        'error'
      );
    } finally {
      setEnrollingTotp(false);
    }
  };

  const handleVerifyTotpEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpEnrollData || verifyingTotp) return;
    setVerifyingTotp(true);
    try {
      await securityService.verifyTotp(totpEnrollData.id, totpCode.trim());
      const prefRes = await securityService.updateSecurityPreferences({
        two_fa_totp_enabled: true,
      });
      setStatus((prev) => (prev ? { ...prev, preferences: prefRes.preferences } : prev));
      const updatedFactors = await securityService.listTotpFactors().catch(() => []);
      setTotpFactors(updatedFactors);
      setTotpEnrollData(null);
      setTotpCode('');
      await triggerForceRelogin('เปิดใช้งาน Google Authenticator เรียบร้อยแล้ว');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'รหัสยืนยัน 6 หลักไม่ถูกต้อง กรุณาลองใหม่',
        'error'
      );
    } finally {
      setVerifyingTotp(false);
    }
  };

  const handleDisableTotp = async () => {
    if (disablingTotp) return;
    setDisablingTotp(true);
    try {
      for (const factor of verifiedTotpFactors) {
        await securityService.unenrollTotp(factor.id);
      }
      const prefRes = await securityService.updateSecurityPreferences({
        two_fa_totp_enabled: false,
      });
      setStatus((prev) => (prev ? { ...prev, preferences: prefRes.preferences } : prev));
      setTotpFactors([]);
      setTotpEnrollData(null);
      await triggerForceRelogin('ปิดใช้งาน Google Authenticator เรียบร้อยแล้ว');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'ไม่สามารถปิดใช้งาน Google Authenticator ได้',
        'error'
      );
    } finally {
      setDisablingTotp(false);
    }
  };

  const handleRegisterBiometric = async (e: React.FormEvent) => {
    e.preventDefault();
    if (registeringDevice) return;
    setRegisteringDevice(true);
    try {
      const label = deviceName.trim() || 'อุปกรณ์ของฉัน';
      const res = await securityService.registerBiometricDevice(label);
      setStatus((prev) =>
        prev ? { ...prev, credentials: [...prev.credentials, res.credential] } : prev
      );
      setDeviceName('');
      await triggerForceRelogin(`ลงทะเบียนอุปกรณ์ "${res.credential.device_name}" เรียบร้อยแล้ว`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ลงทะเบียนอุปกรณ์ไบโอเมทริกไม่สำเร็จ', 'error');
    } finally {
      setRegisteringDevice(false);
    }
  };

  const handleRemoveBiometric = async (credId: string) => {
    if (removingDeviceId) return;
    setRemovingDeviceId(credId);
    try {
      const res = await securityService.removeBiometricDevice(credId);
      setStatus((prev) => {
        if (!prev) return prev;
        const nextCreds = prev.credentials.filter((c) => c.id !== credId);
        return {
          ...prev,
          credentials: nextCreds,
          preferences:
            res.remaining_count === 0
              ? { ...prev.preferences, biometric_enabled: false }
              : prev.preferences,
        };
      });
      await triggerForceRelogin('ลบอุปกรณ์ไบโอเมทริกเรียบร้อยแล้ว');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ลบอุปกรณ์ไม่สำเร็จ', 'error');
    } finally {
      setRemovingDeviceId(null);
    }
  };

  const handleToggleBiometric = async () => {
    if (credentials.length === 0 || togglingBiometric) return;
    const nextVal = !biometricEnabled;
    setTogglingBiometric(true);
    try {
      const res = await securityService.updateSecurityPreferences({
        biometric_enabled: nextVal,
      });
      setStatus((prev) => (prev ? { ...prev, preferences: res.preferences } : prev));
      await triggerForceRelogin(
        nextVal
          ? 'เปิดใช้งานการยืนยันตัวตนด้วยไบโอเมทริกแล้ว'
          : 'ปิดใช้งานการยืนยันตัวตนด้วยไบโอเมทริกแล้ว'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'อัปเดตสถานะไบโอเมทริกไม่สำเร็จ', 'error');
    } finally {
      setTogglingBiometric(false);
    }
  };

  const copySecret = async (secret: string) => {
    try {
      await navigator.clipboard.writeText(secret);
      showToast('คัดลอกรหัสลับ (Secret Key) แล้ว', 'success');
    } catch {
      showToast('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกด้วยตนเอง', 'warning');
    }
  };

  const copyConsentHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      showToast('คัดลอกค่าแฮช SHA-256 ของข้อตกลงแล้ว', 'success');
    } catch {
      showToast('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกด้วยตนเอง', 'warning');
    }
  };

  return (
    <>
      <ResponsiveModal
        open
        onClose={onClose}
        title="ตั้งค่าความปลอดภัย"
        subtitle="จัดการอีเมลรับ OTP, ยืนยันตัวตน 2 ขั้นตอน (2FA), ไบโอเมทริก และความยินยอม PDPA"
        icon="fa-shield-halved"
        maxWidthClass="max-w-3xl"
        zIndexClass="z-[9990]"
        footer={
          <div className="w-full flex justify-end">
            <button type="button" onClick={onClose} className="bma-btn-outline text-xs">
              ปิดหน้าต่าง
            </button>
          </div>
        }
      >
        {loading && !status ? (
          <div className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs">
            <i className="fa-solid fa-spinner fa-spin text-lg text-[#00744B] mb-2 block" />
            กำลังโหลดข้อมูลความปลอดภัย...
          </div>
        ) : loadError && !status ? (
          <div
            data-testid="security-load-error"
            className="py-10 px-4 text-center space-y-3"
          >
            <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center text-lg">
              <i className="fa-solid fa-triangle-exclamation" />
            </div>
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">{loadError}</p>
            <button
              type="button"
              data-testid="security-retry-btn"
              onClick={() => void loadAll()}
              className="bma-btn-primary text-xs"
            >
              <i className="fa-solid fa-rotate-right" />
              <span>ลองใหม่อีกครั้ง</span>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Security Policy Notice Banner */}
            <div
              data-testid="security-force-relogin-notice"
              className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 px-4 py-3 flex items-start gap-3 text-xs text-amber-950 dark:text-amber-200"
            >
              <i className="fa-solid fa-shield-halved text-amber-600 dark:text-amber-400 text-base mt-0.5 shrink-0" />
              <p className="leading-relaxed font-medium">
                เพื่อความปลอดภัยของบัญชี ทุกครั้งที่มีการเปลี่ยนแปลงการตั้งค่าความปลอดภัย ระบบจะออกจากระบบทุกอุปกรณ์และบังคับให้ท่านเข้าสู่ระบบใหม่อีกครั้งโดยอัตโนมัติ
              </p>
            </div>

            {/* Section 1: Personal Email */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-4 space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-[#00744B] dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <i className="fa-solid fa-envelope" />
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="font-extrabold text-sm text-slate-800 dark:text-white">
                    1. อีเมลส่วนตัวสำหรับรับรหัส OTP 2FA
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    แก้ไขเฉพาะอีเมลส่วนตัวสำหรับรับรหัส OTP ไม่กระทบชื่อผู้ใช้เข้าสู่ระบบ
                  </p>
                </div>
              </div>

              <form onSubmit={handleSaveEmail} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="email"
                  data-testid="security-email-input"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="name@example.com"
                  className="bma-input flex-1 text-xs"
                />
                <button
                  type="submit"
                  data-testid="security-save-email-btn"
                  disabled={savingEmail}
                  className="bma-btn-primary text-xs justify-center shrink-0 disabled:opacity-60"
                >
                  <i className={`fa-solid ${savingEmail ? 'fa-spinner fa-spin' : 'fa-floppy-disk'}`} />
                  <span>บันทึกอีเมล</span>
                </button>
              </form>
            </section>

            {/* Section 2: Email OTP 2FA */}
            <section className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-400 flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-envelope-circle-check" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-extrabold text-sm text-slate-800 dark:text-white">
                      2. ยืนยันตัวตน 2 ขั้นตอนผ่านอีเมล (Email OTP)
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {savedEmail
                        ? `ส่งรหัส OTP 6 หลักไปยัง ${savedEmail} ทุกครั้งที่เข้าสู่ระบบ`
                        : 'กรุณาบันทึกอีเมลส่วนตัวในหัวข้อที่ 1 ก่อนเปิดใช้งาน Email OTP'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  data-testid="security-email-otp-toggle"
                  aria-checked={emailOtpEnabled}
                  aria-label="เปิดหรือปิด Email OTP"
                  disabled={!savedEmail || togglingEmailOtp}
                  onClick={() => void handleToggleEmailOtp()}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-40 disabled:cursor-not-allowed ${
                    emailOtpEnabled ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                      emailOtpEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </section>

            {/* Section 3: Google Authenticator (TOTP) */}
            <section
              data-testid="security-totp-section"
              className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-mobile-screen-button" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-extrabold text-sm text-slate-800 dark:text-white">
                        3. Google Authenticator (TOTP 6 หลัก — ฟรี 100%)
                      </h4>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                          totpEnabled
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {totpEnabled ? 'เปิดใช้งานแล้ว' : 'ยังไม่เปิดใช้งาน'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      สร้างรหัส 6 หลักแบบออฟไลน์ผ่านแอป Google Authenticator หรือแอป TOTP มาตรฐาน
                    </p>
                  </div>
                </div>

                {totpEnabled ? (
                  <button
                    type="button"
                    disabled={disablingTotp}
                    onClick={() => void handleDisableTotp()}
                    className="bma-btn-outline text-xs text-rose-600 dark:text-rose-400 border-rose-300 dark:border-rose-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-60"
                  >
                    <i className={`fa-solid ${disablingTotp ? 'fa-spinner fa-spin' : 'fa-trash-can'}`} />
                    <span>ปิดใช้งาน Google Authenticator</span>
                  </button>
                ) : !totpEnrollData ? (
                  <button
                    type="button"
                    disabled={enrollingTotp}
                    onClick={() => void handleStartEnrollTotp()}
                    className="bma-btn-primary text-xs disabled:opacity-60"
                  >
                    <i className={`fa-solid ${enrollingTotp ? 'fa-spinner fa-spin' : 'fa-qrcode'}`} />
                    <span>ตั้งค่า Google Authenticator</span>
                  </button>
                ) : null}
              </div>

              {totpEnrollData && !totpEnabled && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row items-center gap-4">
                    <div className="p-2 rounded-xl bg-white border border-slate-200 shadow-xs shrink-0">
                      <img
                        src={totpEnrollData.qr_code}
                        alt="QR Code Google Authenticator"
                        className="w-36 h-36 object-contain"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2 text-xs">
                      <p className="font-bold text-slate-800 dark:text-slate-100">
                        สแกน QR Code ด้วยแอป Google Authenticator หรือกรอกรหัสลับด้านล่าง:
                      </p>
                      <div className="flex items-center gap-2">
                        <code className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[11px] break-all select-all">
                          {totpEnrollData.secret}
                        </code>
                        <button
                          type="button"
                          onClick={() => void copySecret(totpEnrollData.secret)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 text-[11px] font-bold shrink-0"
                        >
                          <i className="fa-regular fa-copy mr-1" />
                          คัดลอก
                        </button>
                      </div>
                      <form onSubmit={handleVerifyTotpEnrollment} className="flex flex-wrap gap-2 pt-1">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={totpCode}
                          onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="กรอกรหัส 6 หลัก"
                          className="bma-input w-40 font-mono tracking-widest text-center text-xs"
                        />
                        <button
                          type="submit"
                          disabled={verifyingTotp || totpCode.length !== 6}
                          className="bma-btn-primary text-xs disabled:opacity-50"
                        >
                          <i className={`fa-solid ${verifyingTotp ? 'fa-spinner fa-spin' : 'fa-check'}`} />
                          <span>ยืนยันเปิดใช้งาน TOTP</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setTotpEnrollData(null);
                            setTotpCode('');
                          }}
                          className="bma-btn-outline text-xs"
                        >
                          ยกเลิก
                        </button>
                      </form>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Section 4: Biometric / Passkey (WebAuthn) */}
            <section
              data-testid="security-biometric-section"
              className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-fingerprint" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-extrabold text-sm text-slate-800 dark:text-white">
                      4. ยืนยันตัวตนด้วยลายนิ้วมือ / ใบหน้า (Biometric / Passkey)
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {credentials.length > 0
                        ? `ลงทะเบียนแล้ว ${credentials.length} อุปกรณ์`
                        : 'ลงทะเบียนอุปกรณ์อย่างน้อย 1 เครื่องเพื่อเปิดใช้งานการยืนยันด้วยไบโอเมทริก'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  data-testid="security-biometric-toggle"
                  aria-checked={biometricEnabled}
                  aria-label="เปิดหรือปิดการยืนยันด้วยไบโอเมทริก"
                  disabled={credentials.length === 0 || togglingBiometric}
                  onClick={() => void handleToggleBiometric()}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-40 disabled:cursor-not-allowed ${
                    biometricEnabled ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                      biometricEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {!biometricSupported && (
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <i className="fa-solid fa-circle-info mr-1.5" />
                  เบราว์เซอร์หรืออุปกรณ์ปัจจุบันไม่รองรับ WebAuthn Platform Authenticator (FaceID / TouchID / Windows Hello)
                </div>
              )}

              {credentials.length > 0 && (
                <div className="space-y-2">
                  {credentials.map((cred) => (
                    <div
                      key={cred.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-slate-800 dark:text-white truncate">
                          <i className="fa-solid fa-laptop-mobile text-[#00744B] dark:text-emerald-400 mr-1.5" />
                          {cred.device_name}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          ลงทะเบียนเมื่อ {formatThaiDateTime(cred.created_at)}
                          {cred.last_used_at
                            ? ` · ใช้งานล่าสุด ${formatThaiDateTime(cred.last_used_at)}`
                            : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={removingDeviceId === cred.id}
                        onClick={() => void handleRemoveBiometric(cred.id)}
                        className="px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11px] font-bold transition disabled:opacity-50"
                      >
                        <i
                          className={`fa-solid ${
                            removingDeviceId === cred.id ? 'fa-spinner fa-spin' : 'fa-trash'
                          } mr-1`}
                        />
                        ลบอุปกรณ์
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleRegisterBiometric} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder='ชื่ออุปกรณ์ เช่น "iPhone ของฉัน" / "มือถือปฏิบัติงาน"'
                  disabled={!biometricSupported || registeringDevice}
                  className="bma-input flex-1 text-xs disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={!biometricSupported || registeringDevice}
                  className="bma-btn-primary text-xs justify-center shrink-0 disabled:opacity-50"
                >
                  <i
                    className={`fa-solid ${
                      registeringDevice ? 'fa-spinner fa-spin' : 'fa-fingerprint'
                    }`}
                  />
                  <span>ลงทะเบียนอุปกรณ์นี้</span>
                </button>
              </form>
            </section>

            {/* Section 5: Legal Consent Status */}
            <section
              data-testid="security-legal-section"
              className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-[#00744B] dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-scale-balanced" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <h4 className="font-extrabold text-sm text-slate-800 dark:text-white">
                      5. สถานะความยินยอม PDPA & พ.ร.บ. ธุรกรรมอิเล็กทรอนิกส์
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {consentAccepted ? (
                        <>
                          รหัสเอกสาร{' '}
                          <strong className="font-mono text-slate-700 dark:text-slate-200">
                            {consentDocumentCode}
                          </strong>{' '}
                          · เวอร์ชัน{' '}
                          <strong className="text-[#00744B] dark:text-emerald-400">
                            {consentVersion}
                          </strong>
                          {consentAcceptedAt
                            ? ` · เมื่อ ${formatThaiDateTime(consentAcceptedAt)}`
                            : ''}
                        </>
                      ) : (
                        `ยังไม่พบประวัติการยินยอมข้อตกลงเวอร์ชันปัจจุบัน (${consentDocumentCode} · เวอร์ชัน ${consentVersion})`
                      )}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  data-testid="security-read-legal-btn"
                  onClick={() => setLegalPreviewOpen(true)}
                  className="bma-btn-outline text-xs shrink-0"
                >
                  <i className="fa-solid fa-file-contract" />
                  <span>อ่านข้อตกลงฉบับเต็ม</span>
                </button>
              </div>

              {consentAccepted && (consentSignerFullName || consentSignerPosition || consentDocumentHash) && (
                <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/20 px-3 py-2.5 space-y-1.5 text-[11px] text-slate-700 dark:text-slate-200">
                  {(consentSignerFullName || consentSignerPosition) && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-slate-500 dark:text-slate-400">ผู้ลงนามขณะกดยินยอม:</span>
                      <strong className="text-slate-800 dark:text-white">
                        {consentSignerFullName || '-'}
                      </strong>
                      {consentSignerPosition ? (
                        <span className="text-slate-600 dark:text-slate-300">
                          ({consentSignerPosition})
                        </span>
                      ) : null}
                    </div>
                  )}

                  {consentDocumentHash && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="text-slate-500 dark:text-slate-400 shrink-0">SHA-256:</span>
                        <code
                          data-testid="security-legal-hash"
                          title={consentDocumentHash}
                          className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px] truncate"
                        >
                          {formatShortHash(consentDocumentHash)}
                        </code>
                      </div>
                      <button
                        type="button"
                        data-testid="security-copy-legal-hash-btn"
                        onClick={() => void copyConsentHash(consentDocumentHash)}
                        className="px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[10px] font-bold shrink-0"
                      >
                        <i className="fa-regular fa-copy mr-1" />
                        คัดลอกค่าแฮช
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </ResponsiveModal>

      <LegalConsentModal
        open={legalPreviewOpen}
        readOnly
        version={consentVersion}
        acceptedAt={consentAcceptedAt}
        acceptedViaApp={consentAcceptedViaApp}
        documentCode={consentDocumentCode}
        documentHash={consentDocumentHash}
        signerFullName={consentSignerFullName}
        signerPosition={consentSignerPosition}
        onClose={() => setLegalPreviewOpen(false)}
      />
    </>
  );
}
