import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { authService } from '@/services/authService';
import { securityService } from '@/services/securityService';
import { useAuthStore } from '@/stores/useAuthStore';
import { useSettings } from '@/contexts/SettingsContext';
import { useTheme } from '@/contexts/ThemeContext';
import { useUiStore } from '@/stores/useUiStore';
import { isSupabaseConfigured, supabase } from '@/lib/supabaseClient';
import { sanitizeImageUrl } from '@/components/layout/SystemUpdateModal';
import { DriveImage } from '@/components/common/DriveImage';
import type { AuthUserProfile } from '@/types/domain.types';

type TwoFaMethod = 'totp' | 'email' | 'biometric';

const FORCE_RELOGIN_REASON_STORAGE_KEY = 'portal_sso_force_relogin_reason';

function maskEmail(email: string | null | undefined): string {
  const raw = (email || '').trim();
  const atIdx = raw.indexOf('@');
  if (atIdx <= 1) return raw || 'อีเมลส่วนตัว';
  const local = raw.slice(0, atIdx);
  const domain = raw.slice(atIdx);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'*'.repeat(Math.max(2, local.length - visible.length))}${domain}`;
}

export default function LoginPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [recoveredSecurityUpdated, setRecoveredSecurityUpdated] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(FORCE_RELOGIN_REASON_STORAGE_KEY) === 'security_updated';
    } catch {
      return false;
    }
  });
  const isSecurityUpdated =
    searchParams.get('reason') === 'security_updated' || recoveredSecurityUpdated;

  useEffect(() => {
    let hadFlag = false;
    try {
      hadFlag =
        window.sessionStorage.getItem(FORCE_RELOGIN_REASON_STORAGE_KEY) === 'security_updated';
      if (hadFlag) {
        window.sessionStorage.removeItem(FORCE_RELOGIN_REASON_STORAGE_KEY);
      }
    } catch {
      // ignore restricted storage
    }
    if (hadFlag) {
      setRecoveredSecurityUpdated(true);
      if (searchParams.get('reason') !== 'security_updated') {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('reason', 'security_updated');
        setSearchParams(nextParams, { replace: true });
      }
    }
  }, [searchParams, setSearchParams]);
  const initialized = useAuthStore((s) => s.initialized);
  const systemHasUsers = useAuthStore((s) => s.systemHasUsers);
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const { settings } = useSettings();
  const { isDark, toggleTheme } = useTheme();
  const showToast = useUiStore((s) => s.showToast);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // 2FA Step state
  const [pendingProfile, setPendingProfile] = useState<AuthUserProfile | null>(null);
  const [availableMethods, setAvailableMethods] = useState<TwoFaMethod[]>([]);
  const [activeMethod, setActiveMethod] = useState<TwoFaMethod>('totp');
  const [totpFactorId, setTotpFactorId] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [emailMasked, setEmailMasked] = useState('');
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [sendingEmailOtp, setSendingEmailOtp] = useState(false);
  const [emailOtpCode, setEmailOtpCode] = useState('');
  const [verifyingTwoFa, setVerifyingTwoFa] = useState(false);
  const twoFaPendingRef = useRef(false);

  const twoFaRequired = Boolean(pendingProfile && availableMethods.length > 0);

  // Prevent useAppBootstrap's onAuthStateChange('SIGNED_IN') from hydrating useAuthStore.user
  // before the 2FA verification challenge completes (blocks SPA navigation bypass to /main-app).
  useEffect(() => {
    if (twoFaPendingRef.current && twoFaRequired && user) {
      clearAuth();
    }
  }, [twoFaRequired, user, clearAuth]);

  useEffect(() => {
    if (!initialized || submitting || twoFaRequired) return;
    if (systemHasUsers === false) {
      navigate('/setup', { replace: true });
    } else if (user?.must_change_credential) {
      navigate('/force-change-credential', { replace: true });
    } else if (user) {
      navigate('/main-app', { replace: true });
    }
  }, [initialized, systemHasUsers, user, submitting, twoFaRequired, navigate]);

  const completeLogin = (profile: AuthUserProfile) => {
    twoFaPendingRef.current = false;
    setPendingProfile(null);
    setAvailableMethods([]);
    setUser(profile);
    showToast(`ยินดีต้อนรับ ${profile.full_name}`, 'success');
    if (profile.must_change_credential) {
      navigate('/force-change-credential', { replace: true });
    } else {
      navigate('/main-app', { replace: true });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      showToast('กรุณากรอกเลขประจำตัวประชาชน/ชื่อผู้ใช้ และรหัสเข้าใช้', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      const profile = await authService.loginWithIdentifier(identifier.trim(), password);

      // Fail-safe 2FA check: if security endpoint is unavailable (404 / un-migrated dev env), continue normal flow
      try {
        const [secStatus, factors] = await Promise.all([
          securityService.getSecurityStatus(),
          securityService.listTotpFactors().catch(() => []),
        ]);
        const methods: TwoFaMethod[] = [];
        let verifiedFactorId: string | null = null;

        const verified = factors.find((f) => f.status === 'verified');
        if (verified) {
          verifiedFactorId = verified.id;
          methods.push('totp');
        }
        if (secStatus.preferences?.two_fa_email_enabled && secStatus.email) {
          methods.push('email');
        }
        if (secStatus.preferences?.biometric_enabled && (secStatus.credentials?.length ?? 0) > 0) {
          methods.push('biometric');
        }

        if (methods.length > 0) {
          twoFaPendingRef.current = true;
          clearAuth();
          setPendingProfile(profile);
          setAvailableMethods(methods);
          setActiveMethod(methods[0]);
          setTotpFactorId(verifiedFactorId);
          setEmailMasked(maskEmail(secStatus.email));
          setTotpCode('');
          setEmailOtpCode('');
          setEmailOtpSent(false);
          return;
        }
      } catch {
        // Fail-safe: allow normal login if portal-security endpoint is not yet deployed
      }

      completeLogin(profile);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'เข้าสู่ระบบไม่สำเร็จ', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingProfile || !totpFactorId || verifyingTwoFa) return;
    setVerifyingTwoFa(true);
    try {
      await securityService.verifyTotp(totpFactorId, totpCode.trim());
      completeLogin(pendingProfile);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'รหัส Google Authenticator ไม่ถูกต้อง', 'error');
    } finally {
      setVerifyingTwoFa(false);
    }
  };

  const handleSendEmailOtp = async () => {
    if (sendingEmailOtp) return;
    setSendingEmailOtp(true);
    try {
      const res = await securityService.sendEmailOtp();
      if (res.masked_email) setEmailMasked(res.masked_email);
      setEmailOtpSent(true);
      showToast(`ส่งรหัส OTP ไปยัง ${res.masked_email || emailMasked} แล้ว`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ไม่สามารถส่งรหัส OTP ทางอีเมลได้', 'error');
    } finally {
      setSendingEmailOtp(false);
    }
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingProfile || verifyingTwoFa) return;
    setVerifyingTwoFa(true);
    try {
      const res = await securityService.verifyEmailOtp(emailOtpCode.trim());
      if (!res.verified) {
        throw new Error('รหัส OTP ไม่ถูกต้องหรือหมดอายุ');
      }
      completeLogin(pendingProfile);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'รหัส OTP ไม่ถูกต้องหรือหมดอายุ', 'error');
    } finally {
      setVerifyingTwoFa(false);
    }
  };

  const handleVerifyBiometric = async () => {
    if (!pendingProfile || verifyingTwoFa) return;
    setVerifyingTwoFa(true);
    try {
      const res = await securityService.verifyBiometricChallenge();
      if (!res.verified) {
        throw new Error('การยืนยันตัวตนด้วยไบโอเมทริกไม่สำเร็จ');
      }
      completeLogin(pendingProfile);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ยืนยันตัวตนด้วยไบโอเมทริกไม่สำเร็จ', 'error');
    } finally {
      setVerifyingTwoFa(false);
    }
  };

  const handleCancelTwoFa = async () => {
    twoFaPendingRef.current = false;
    await supabase.auth.signOut().catch(() => {});
    setPendingProfile(null);
    setAvailableMethods([]);
    setTotpFactorId(null);
    setTotpCode('');
    setEmailOtpCode('');
    setEmailOtpSent(false);
    clearAuth();
    showToast('ยกเลิกการยืนยันตัวตนและออกจากระบบแล้ว', 'info');
  };

  const logoUrl = sanitizeImageUrl(settings.logo_url);

  return (
    <div className="login-vertical-gradient min-h-screen flex flex-col items-center justify-center p-4 relative">
      <button
        type="button"
        onClick={toggleTheme}
        className="absolute top-4 right-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/15 hover:bg-white/25 text-white border border-white/25 backdrop-blur-md text-xs font-bold transition"
      >
        <i className={`fa-solid ${isDark ? 'fa-sun text-amber-300' : 'fa-moon'}`} />
        <span>{isDark ? 'โหมดสว่าง' : 'โหมดถนอมสายตา'}</span>
      </button>

      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 shadow-2xl border border-white/25 overflow-hidden">
        <div className="login-card-header-gradient px-6 py-7 text-center text-white">
          {logoUrl ? (
            <DriveImage
              src={logoUrl}
              alt="Logo"
              category="logo"
              className="w-16 h-16 mx-auto rounded-2xl object-contain bg-white/15 p-2 mb-3 border border-white/25"
              fallback={
                <div className="w-16 h-16 mx-auto rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center mb-3 shadow-lg">
                  <i className="fa-solid fa-shield-halved text-3xl text-[#F6DE51]" />
                </div>
              }
            />
          ) : (
            <div className="w-16 h-16 mx-auto rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center mb-3 shadow-lg">
              <i className="fa-solid fa-shield-halved text-3xl text-[#F6DE51]" />
            </div>
          )}
          <p className="text-xs font-bold text-emerald-200 tracking-wide">{settings.organization_name}</p>
          <h1 className="text-xl font-black mt-0.5">{settings.bureau_name}</h1>
          <p className="text-xs text-emerald-100/90 mt-1">{settings.system_title}</p>
        </div>

        {twoFaRequired ? (
          <div className="p-6 space-y-4">
            <div className="text-center space-y-1">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-[#00744B] dark:text-emerald-300 text-xs font-extrabold">
                <i className="fa-solid fa-shield-halved" />
                <span>ยืนยันตัวตน 2 ขั้นตอน (2FA)</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 pt-1">
                บัญชี <strong>{pendingProfile?.full_name || pendingProfile?.username}</strong>
              </p>
            </div>

            {availableMethods.length > 1 && (
              <div className="flex flex-wrap gap-1.5 justify-center">
                {availableMethods.includes('totp') && (
                  <button
                    type="button"
                    onClick={() => setActiveMethod('totp')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                      activeMethod === 'totp'
                        ? 'bg-[#00744B] text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    <i className="fa-solid fa-mobile-screen-button mr-1.5" />
                    Authenticator
                  </button>
                )}
                {availableMethods.includes('email') && (
                  <button
                    type="button"
                    onClick={() => setActiveMethod('email')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                      activeMethod === 'email'
                        ? 'bg-[#00744B] text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    <i className="fa-solid fa-envelope mr-1.5" />
                    Email OTP
                  </button>
                )}
                {availableMethods.includes('biometric') && (
                  <button
                    type="button"
                    onClick={() => setActiveMethod('biometric')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                      activeMethod === 'biometric'
                        ? 'bg-[#00744B] text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    <i className="fa-solid fa-fingerprint mr-1.5" />
                    Biometric
                  </button>
                )}
              </div>
            )}

            {activeMethod === 'totp' && (
              <form onSubmit={handleVerifyTotp} className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                    รหัส 6 หลักจากแอป Google Authenticator
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-center font-mono text-lg tracking-[0.35em] focus:ring-2 focus:ring-[#00744B]/30 focus:border-[#00744B] outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={verifyingTwoFa || totpCode.length !== 6}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-[#00351B] via-[#00744B] to-[#00A368] text-white font-extrabold text-sm shadow-lg hover:brightness-110 transition disabled:opacity-60"
                >
                  <i className={`fa-solid ${verifyingTwoFa ? 'fa-spinner fa-spin' : 'fa-check'} mr-2`} />
                  ยืนยันรหัส Google Authenticator
                </button>
              </form>
            )}

            {activeMethod === 'email' && (
              <form onSubmit={handleVerifyEmailOtp} className="space-y-3">
                <button
                  type="button"
                  disabled={sendingEmailOtp}
                  onClick={() => void handleSendEmailOtp()}
                  className="w-full py-2.5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-[#005C3B] dark:text-emerald-300 text-xs font-bold hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50 transition disabled:opacity-60"
                >
                  <i className={`fa-solid ${sendingEmailOtp ? 'fa-spinner fa-spin' : 'fa-paper-plane'} mr-1.5`} />
                  {emailOtpSent
                    ? `ส่งรหัส OTP อีกครั้งไปยัง ${emailMasked}`
                    : `ส่งรหัส OTP ไปยังอีเมล (${emailMasked})`}
                </button>
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                    กรอกรหัส OTP 6 หลักที่ได้รับทางอีเมล
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={emailOtpCode}
                    onChange={(e) => setEmailOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-center font-mono text-lg tracking-[0.35em] focus:ring-2 focus:ring-[#00744B]/30 focus:border-[#00744B] outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={verifyingTwoFa || emailOtpCode.length !== 6}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-[#00351B] via-[#00744B] to-[#00A368] text-white font-extrabold text-sm shadow-lg hover:brightness-110 transition disabled:opacity-60"
                >
                  <i className={`fa-solid ${verifyingTwoFa ? 'fa-spinner fa-spin' : 'fa-check'} mr-2`} />
                  ยืนยันรหัส OTP ทางอีเมล
                </button>
              </form>
            )}

            {activeMethod === 'biometric' && (
              <div className="space-y-3 text-center">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  กดปุ่มด้านล่างเพื่อยืนยันตัวตนด้วยลายนิ้วมือหรือใบหน้าบนอุปกรณ์ที่ลงทะเบียนไว้
                </p>
                <button
                  type="button"
                  disabled={verifyingTwoFa}
                  onClick={() => void handleVerifyBiometric()}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-[#00351B] via-[#00744B] to-[#00A368] text-white font-extrabold text-sm shadow-lg hover:brightness-110 transition disabled:opacity-60"
                >
                  <i className={`fa-solid ${verifyingTwoFa ? 'fa-spinner fa-spin' : 'fa-fingerprint'} mr-2`} />
                  ยืนยันด้วย Biometric
                </button>
              </div>
            )}

            <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                disabled={verifyingTwoFa}
                onClick={() => void handleCancelTwoFa()}
                className="w-full py-2 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition disabled:opacity-50"
              >
                <i className="fa-solid fa-right-from-bracket mr-1.5" />
                ยกเลิก / ออกจากระบบ
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {isSecurityUpdated && (
            <div
              data-testid="login-security-updated-banner"
              role="status"
              className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-xs text-emerald-950 dark:text-emerald-100 flex items-start gap-2.5"
            >
              <i className="fa-solid fa-shield-halved text-[#00744B] dark:text-emerald-400 text-base mt-0.5 shrink-0" />
              <div className="space-y-0.5">
                <p className="font-extrabold text-[#005C3B] dark:text-emerald-300">
                  ปรับปรุงการตั้งค่าความปลอดภัยเรียบร้อยแล้ว
                </p>
                <p className="text-emerald-900/90 dark:text-emerald-200/90 leading-relaxed">
                  เพื่อความปลอดภัยของบัญชี ระบบได้ออกจากระบบทุกอุปกรณ์แล้ว กรุณาเข้าสู่ระบบใหม่อีกครั้งเพื่อยืนยันตัวตน
                </p>
              </div>
            </div>
          )}

          {!isSupabaseConfigured && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
              <i className="fa-solid fa-triangle-exclamation mr-1.5" />
              ยังไม่ได้ตั้งค่า <code>VITE_SUPABASE_URL</code> และ <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> ใน <code>.env.local</code>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
              เลขประจำตัวประชาชน (CID) / ชื่อผู้ใช้งาน / อีเมล
            </label>
            <div className="relative">
              <i className="fa-solid fa-id-card absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm" />
              <input
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="กรอก CID 13 หลัก หรือ Username"
                autoComplete="username"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:ring-2 focus:ring-[#00744B]/30 focus:border-[#00744B] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
              รหัสเข้าใช้ (เข้าครั้งแรกใช้เลข 6 หลักท้าย CID)
            </label>
            <div className="relative">
              <i className="fa-solid fa-lock absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="กรอกรหัสเข้าใช้"
                autoComplete="current-password"
                className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:ring-2 focus:ring-[#00744B]/30 focus:border-[#00744B] outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label="แสดง/ซ่อนรหัสผ่าน"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <i className={`fa-solid ${showPassword ? 'fa-eye-slash' : 'fa-eye'}`} />
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-xl bg-gradient-to-r from-[#00351B] via-[#00744B] to-[#00A368] text-white font-extrabold text-sm shadow-lg hover:brightness-110 transition disabled:opacity-60"
          >
            <i className={`fa-solid ${submitting ? 'fa-spinner fa-spin' : 'fa-right-to-bracket'} mr-2`} />
            เข้าสู่ระบบ Portal SSO
          </button>

          <div className="flex items-center justify-between pt-2 text-xs">
            <Link to="/forgot-credential" className="font-bold text-[#00744B] dark:text-emerald-400 hover:underline">
              <i className="fa-solid fa-key mr-1" />
              ลืมรหัสเข้าใช้?
            </Link>
            {settings.allow_self_register && (
              <Link to="/register" className="font-bold text-slate-500 hover:text-[#00744B] hover:underline">
                ลงทะเบียนบัญชีใหม่
              </Link>
            )}
          </div>
        </form>
        )}
      </div>

      <p className="text-[11px] text-white/80 mt-5 text-center">
        {settings.footer_description}
      </p>
    </div>
  );
}
