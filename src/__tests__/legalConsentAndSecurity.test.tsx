/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LegalConsentModal } from '@/components/auth/LegalConsentModal';
import { SecuritySettingsModal } from '@/components/profile/SecuritySettingsModal';
import { MyProfileContent } from '@/components/profile/MyProfileModal';
import LoginPage from '@/pages/auth/LoginPage';
import { LegalConsentGate } from '@/App';
import { SettingsProvider } from '@/contexts/SettingsContext';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { authService } from '@/services/authService';
import { personnelService } from '@/services/personnelService';
import { securityService } from '@/services/securityService';
import { supabase } from '@/lib/supabaseClient';
import { useAuthStore } from '@/stores/useAuthStore';
import type { AuthUserProfile, SecurityStatusResponse } from '@/types/domain.types';

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const MOCK_USER: AuthUserProfile = {
  id: 'user-1',
  personnel_id: 'pers-1',
  username: 'staff01',
  email: null,
  role: 'USER',
  status: 'ACTIVE',
  must_change_credential: false,
  full_name: 'นายทดสอบ ระบบ',
  admin_scope: null,
};

const BASE_SECURITY_STATUS: SecurityStatusResponse = {
  email: null,
  has_accepted_consent: true,
  latest_consent_version: '2026.2',
  preferences: {
    user_id: 'user-1',
    two_fa_email_enabled: false,
    two_fa_totp_enabled: false,
    biometric_enabled: false,
    email_otp_verified_at: null,
    updated_at: null,
  },
  credentials: [],
};

describe('LegalConsentModal — Scroll-to-Bottom Mandatory Gate', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('keeps both checkboxes and accept button disabled until scrolled to bottom and BOTH checkboxes are checked, then calls acceptConsent with SHA-256 hash & evidence', async () => {
    const acceptSpy = vi.spyOn(securityService, 'acceptConsent').mockResolvedValue({
      ok: true,
      consent_version: '2026.2',
      accepted_at: '2026-05-01T10:00:00.000Z',
    });
    const onAccepted = vi.fn();
    const onDeclineLogout = vi.fn();

    await act(async () => {
      root.render(
        <LegalConsentModal
          open
          version="2026.2"
          acceptedViaApp="PORTAL_SSO"
          onAccepted={onAccepted}
          onDeclineLogout={onDeclineLogout}
        />
      );
    });

    const scrollBox = container.querySelector(
      '[data-testid="legal-consent-scroll-box"]'
    ) as HTMLDivElement;
    const termsCheckbox = container.querySelector(
      '[data-testid="legal-consent-checkbox-terms"]'
    ) as HTMLInputElement;
    const personalCheckbox = container.querySelector(
      '[data-testid="legal-consent-checkbox-personal"]'
    ) as HTMLInputElement;
    const acceptBtn = container.querySelector(
      '[data-testid="legal-consent-accept-btn"]'
    ) as HTMLButtonElement;
    const hint = container.querySelector('[data-testid="legal-consent-scroll-hint"]');
    const progressLabel = container.querySelector('[data-testid="legal-consent-progress-label"]');

    expect(scrollBox).toBeTruthy();
    expect(hint).toBeTruthy();
    expect(progressLabel?.textContent).toBe('0%');
    expect(termsCheckbox.disabled).toBe(true);
    expect(personalCheckbox.disabled).toBe(true);
    expect(acceptBtn.disabled).toBe(true);

    // Zero-dimension scroll event must NOT falsely unlock
    await act(async () => {
      scrollBox.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(termsCheckbox.disabled).toBe(true);
    expect(personalCheckbox.disabled).toBe(true);
    expect(acceptBtn.disabled).toBe(true);

    // Simulate partial scroll (not at bottom yet)
    Object.defineProperty(scrollBox, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(scrollBox, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(scrollBox, 'scrollTop', { configurable: true, value: 350, writable: true });

    await act(async () => {
      scrollBox.dispatchEvent(new Event('scroll', { bubbles: true }));
    });

    expect(progressLabel?.textContent).toBe('50%');
    expect(termsCheckbox.disabled).toBe(true);
    expect(personalCheckbox.disabled).toBe(true);
    expect(acceptBtn.disabled).toBe(true);

    // Scroll to bottom (scrollTop + clientHeight >= scrollHeight - 16)
    scrollBox.scrollTop = 700;
    await act(async () => {
      scrollBox.dispatchEvent(new Event('scroll', { bubbles: true }));
    });

    expect(progressLabel?.textContent).toBe('100%');
    expect(container.querySelector('[data-testid="legal-consent-scroll-hint"]')).toBeNull();
    expect(termsCheckbox.disabled).toBe(false);
    expect(personalCheckbox.disabled).toBe(false);

    // Scrolling back up after reaching bottom must keep progress at 100% and checkboxes unlocked
    scrollBox.scrollTop = 200;
    await act(async () => {
      scrollBox.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(progressLabel?.textContent).toBe('100%');
    expect(termsCheckbox.disabled).toBe(false);
    expect(personalCheckbox.disabled).toBe(false);

    // Canonical sections & external reference links must be rendered
    expect(scrollBox.textContent).toContain('คำปรารภและบทนิยาม');
    expect(scrollBox.textContent).toContain('ส่วนที่ 1:');
    expect(scrollBox.textContent).toContain('ส่วนที่ 4:');
    const refLinks = Array.from(scrollBox.querySelectorAll('a[href]'));
    expect(refLinks.length).toBeGreaterThanOrEqual(6);
    for (const a of refLinks) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
      expect(a.getAttribute('rel')).toContain('noreferrer');
    }

    // Still disabled because neither checkbox is checked yet
    expect(acceptBtn.disabled).toBe(true);

    // Check ONLY Checkbox 1 (terms) -> accept button MUST remain disabled
    await act(async () => {
      termsCheckbox.click();
    });
    expect(termsCheckbox.checked).toBe(true);
    expect(personalCheckbox.checked).toBe(false);
    expect(acceptBtn.disabled).toBe(true);

    // Uncheck Checkbox 1 and check ONLY Checkbox 2 (personal data) -> accept button MUST remain disabled
    await act(async () => {
      termsCheckbox.click();
      personalCheckbox.click();
    });
    expect(termsCheckbox.checked).toBe(false);
    expect(personalCheckbox.checked).toBe(true);
    expect(acceptBtn.disabled).toBe(true);

    // Check Checkbox 1 as well -> now BOTH checked, accept button unlocks
    await act(async () => {
      termsCheckbox.click();
    });
    expect(termsCheckbox.checked).toBe(true);
    expect(personalCheckbox.checked).toBe(true);
    expect(acceptBtn.disabled).toBe(false);

    // Click accept button
    await act(async () => {
      acceptBtn.click();
    });

    expect(acceptSpy).toHaveBeenCalledTimes(1);
    const payload = acceptSpy.mock.calls[0][0];
    expect(payload).toMatchObject({
      consent_version: '2026.2',
      accepted_via_app: 'PORTAL_SSO',
      document_code: 'BMA-CLEO-SSO-LEGAL-2026.2',
      terms_acknowledged: true,
      personal_data_consented: true,
    });
    expect(payload?.consent_document_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(onAccepted).toHaveBeenCalledWith({
      consent_version: '2026.2',
      accepted_at: '2026-05-01T10:00:00.000Z',
    });
  });

  it('renders Immutable Evidence summary in readOnly mode with document code, SHA-256 hash, and signer snapshot', async () => {
    const sampleHash = 'a'.repeat(64);
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    await act(async () => {
      root.render(
        <LegalConsentModal
          open
          readOnly
          version="2026.2"
          acceptedViaApp="PORTAL_SSO"
          acceptedAt="2026-05-01T10:00:00.000Z"
          documentCode="BMA-CLEO-SSO-LEGAL-2026.2"
          documentHash={sampleHash}
          signerFullName="นายสมชาย ใจดี"
          signerPosition="นักวิชาการคอมพิวเตอร์ชำนาญการ"
          onClose={vi.fn()}
        />
      );
    });

    const banner = container.querySelector('[data-testid="legal-consent-evidence-banner"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('BMA-CLEO-SSO-LEGAL-2026.2');
    expect(banner?.textContent).toContain('2026.2');
    expect(banner?.textContent).toContain('นายสมชาย ใจดี');
    expect(banner?.textContent).toContain('นักวิชาการคอมพิวเตอร์ชำนาญการ');
    expect(banner?.textContent).toContain('PORTAL_SSO');

    const hashEl = container.querySelector('[data-testid="legal-consent-evidence-hash"]');
    expect(hashEl).toBeTruthy();
    expect(hashEl?.getAttribute('title')).toBe(sampleHash);

    const copyBtn = container.querySelector(
      '[data-testid="legal-consent-copy-hash-btn"]'
    ) as HTMLButtonElement;
    expect(copyBtn).toBeTruthy();
    await act(async () => {
      copyBtn.click();
    });
    expect(writeTextMock).toHaveBeenCalledWith(sampleHash);

    // Checkboxes & progress bar must NOT be rendered in readOnly mode
    expect(container.querySelector('[data-testid="legal-consent-checkbox-terms"]')).toBeNull();
    expect(container.querySelector('[data-testid="legal-consent-checkbox-personal"]')).toBeNull();
    expect(container.querySelector('[data-testid="legal-consent-progress-bar"]')).toBeNull();
  });

  it('derives version-matched document_code when legal_consent_version is bumped and recovers from acceptConsent failure', async () => {
    const acceptSpy = vi
      .spyOn(securityService, 'acceptConsent')
      .mockRejectedValueOnce(new Error('Temporary network failure'))
      .mockResolvedValueOnce({
        ok: true,
        consent_version: '2026.3',
        accepted_at: '2026-06-01T10:00:00.000Z',
      });
    const onAccepted = vi.fn();

    await act(async () => {
      root.render(
        <LegalConsentModal
          open
          version="2026.3"
          acceptedViaApp="PORTAL_SSO"
          onAccepted={onAccepted}
        />
      );
    });

    expect(container.textContent).toContain('BMA-CLEO-SSO-LEGAL-2026.3');
    expect(container.textContent).toContain('เวอร์ชัน 2026.3');

    const scrollBox = container.querySelector(
      '[data-testid="legal-consent-scroll-box"]'
    ) as HTMLDivElement;
    Object.defineProperty(scrollBox, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(scrollBox, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(scrollBox, 'scrollTop', { configurable: true, value: 700, writable: true });

    await act(async () => {
      scrollBox.dispatchEvent(new Event('scroll', { bubbles: true }));
    });

    const termsCheckbox = container.querySelector(
      '[data-testid="legal-consent-checkbox-terms"]'
    ) as HTMLInputElement;
    const personalCheckbox = container.querySelector(
      '[data-testid="legal-consent-checkbox-personal"]'
    ) as HTMLInputElement;
    const acceptBtn = container.querySelector(
      '[data-testid="legal-consent-accept-btn"]'
    ) as HTMLButtonElement;

    await act(async () => {
      termsCheckbox.click();
      personalCheckbox.click();
    });

    // First attempt fails -> shows error and unlocks button for retry
    await act(async () => {
      acceptBtn.click();
    });
    expect(container.textContent).toContain('Temporary network failure');
    expect(acceptBtn.disabled).toBe(false);
    expect(onAccepted).not.toHaveBeenCalled();

    // Retry succeeds with version-matched document_code
    await act(async () => {
      acceptBtn.click();
    });
    expect(acceptSpy).toHaveBeenCalledTimes(2);
    expect(acceptSpy.mock.calls[1][0]).toMatchObject({
      consent_version: '2026.3',
      document_code: 'BMA-CLEO-SSO-LEGAL-2026.3',
      terms_acknowledged: true,
      personal_data_consented: true,
    });
    expect(onAccepted).toHaveBeenCalledWith({
      consent_version: '2026.3',
      accepted_at: '2026-06-01T10:00:00.000Z',
    });
  });

  it('does not fabricate acceptedViaApp in readOnly mode when no acceptance evidence exists', async () => {
    await act(async () => {
      root.render(
        <LegalConsentModal
          open
          readOnly
          version="2026.3"
          acceptedAt={null}
          documentHash={null}
          signerFullName={null}
          onClose={vi.fn()}
        />
      );
    });

    const banner = container.querySelector('[data-testid="legal-consent-evidence-banner"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain('BMA-CLEO-SSO-LEGAL-2026.3');
    expect(banner?.textContent).not.toContain('PORTAL_SSO');
  });

  it('invokes onDeclineLogout when clicking ออกจากระบบ', async () => {
    const onDeclineLogout = vi.fn();

    await act(async () => {
      root.render(
        <LegalConsentModal open version="2026.2" onDeclineLogout={onDeclineLogout} />
      );
    });

    const buttons = Array.from(container.querySelectorAll('button'));
    const logoutBtn = buttons.find((b) => b.textContent?.includes('ออกจากระบบ'));
    expect(logoutBtn).toBeTruthy();

    await act(async () => {
      logoutBtn!.click();
    });

    expect(onDeclineLogout).toHaveBeenCalledTimes(1);
  });
});

describe('SecuritySettingsModal — Personal Email, Email OTP, TOTP, Biometric & Error Recovery', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useAuthStore.setState({
      initialized: true,
      systemHasUsers: true,
      loading: false,
      user: { ...MOCK_USER },
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders all security sections, disables Email OTP toggle when email is empty, and saves personal email via updatePersonalEmail', async () => {
    vi.spyOn(securityService, 'getSecurityStatus').mockResolvedValue(BASE_SECURITY_STATUS);
    vi.spyOn(securityService, 'listTotpFactors').mockResolvedValue([]);
    vi.spyOn(securityService, 'isBiometricSupported').mockResolvedValue(true);
    vi.spyOn(securityService, 'getConsentStatus').mockResolvedValue({
      latest_version: '2026.2',
      has_accepted: true,
      accepted_at: '2026-05-01T08:00:00.000Z',
      accepted_via_app: 'PORTAL_SSO',
      consent_document_code: 'BMA-CLEO-SSO-LEGAL-2026.2',
      consent_document_hash: 'b'.repeat(64),
      consent_signer_full_name: 'นายทดสอบ ระบบ',
      consent_signer_position: 'เจ้าพนักงานเทศกิจปฏิบัติงาน',
    });
    const updateEmailSpy = vi
      .spyOn(securityService, 'updatePersonalEmail')
      .mockResolvedValue({ ok: true, email: 'staff@bma.go.th' });
    const updatePrefsSpy = vi
      .spyOn(securityService, 'updateSecurityPreferences')
      .mockResolvedValue({
        ok: true,
        preferences: {
          ...BASE_SECURITY_STATUS.preferences,
          two_fa_email_enabled: true,
        },
      });

    await act(async () => {
      root.render(<SecuritySettingsModal open onClose={vi.fn()} />);
    });

    const emailInput = container.querySelector(
      '[data-testid="security-email-input"]'
    ) as HTMLInputElement;
    const saveEmailBtn = container.querySelector(
      '[data-testid="security-save-email-btn"]'
    ) as HTMLButtonElement;
    const emailOtpToggle = container.querySelector(
      '[data-testid="security-email-otp-toggle"]'
    ) as HTMLButtonElement;
    const totpSection = container.querySelector('[data-testid="security-totp-section"]');
    const biometricSection = container.querySelector('[data-testid="security-biometric-section"]');
    const biometricToggle = container.querySelector(
      '[data-testid="security-biometric-toggle"]'
    ) as HTMLButtonElement;

    expect(emailInput).toBeTruthy();
    expect(saveEmailBtn).toBeTruthy();
    expect(totpSection).toBeTruthy();
    expect(biometricSection).toBeTruthy();

    // Email OTP & Biometric toggles are disabled when no email / no registered device
    expect(emailOtpToggle.disabled).toBe(true);
    expect(biometricToggle.disabled).toBe(true);

    // Fill personal email and submit
    await act(async () => {
      setInputValue(emailInput, 'staff@bma.go.th');
    });
    await act(async () => {
      saveEmailBtn.click();
    });

    expect(updateEmailSpy).toHaveBeenCalledTimes(1);
    expect(updateEmailSpy).toHaveBeenCalledWith('staff@bma.go.th');

    // After saving email, Email OTP toggle is now enabled and can be toggled
    expect(emailOtpToggle.disabled).toBe(false);
    await act(async () => {
      emailOtpToggle.click();
    });

    expect(updatePrefsSpy).toHaveBeenCalledWith({ two_fa_email_enabled: true });

    // Verify Section 5 displays consent evidence and opens Read-Only modal with evidence
    const legalSection = container.querySelector('[data-testid="security-legal-section"]');
    expect(legalSection?.textContent).toContain('BMA-CLEO-SSO-LEGAL-2026.2');
    expect(legalSection?.textContent).toContain('นายทดสอบ ระบบ');
    expect(legalSection?.textContent).toContain('เจ้าพนักงานเทศกิจปฏิบัติงาน');
    expect(container.querySelector('[data-testid="security-legal-hash"]')?.getAttribute('title')).toBe(
      'b'.repeat(64)
    );

    const readLegalBtn = container.querySelector(
      '[data-testid="security-read-legal-btn"]'
    ) as HTMLButtonElement;
    expect(readLegalBtn).toBeTruthy();
    await act(async () => {
      readLegalBtn.click();
    });

    const readOnlyBanner = container.querySelector('[data-testid="legal-consent-evidence-banner"]');
    expect(readOnlyBanner).toBeTruthy();
    expect(readOnlyBanner?.textContent).toContain('BMA-CLEO-SSO-LEGAL-2026.2');
    expect(readOnlyBanner?.textContent).toContain('นายทดสอบ ระบบ');

    // Verify copy SHA-256 hash button in Section 5 copies full hash
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    const copySectionHashBtn = container.querySelector(
      '[data-testid="security-copy-legal-hash-btn"]'
    ) as HTMLButtonElement;
    expect(copySectionHashBtn).toBeTruthy();
    await act(async () => {
      copySectionHashBtn.click();
    });
    expect(writeTextMock).toHaveBeenCalledWith('b'.repeat(64));
  });

  it('supports TOTP enrollment, verification, and disabling, plus WebAuthn registration and removal', async () => {
    vi.spyOn(securityService, 'getSecurityStatus').mockResolvedValue(BASE_SECURITY_STATUS);
    const listFactorsSpy = vi
      .spyOn(securityService, 'listTotpFactors')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'factor-1', factor_type: 'totp', status: 'verified', friendly_name: 'Google Authenticator' },
      ]);
    vi.spyOn(securityService, 'isBiometricSupported').mockResolvedValue(true);
    vi.spyOn(securityService, 'getConsentStatus').mockResolvedValue({
      latest_version: '2026.1',
      has_accepted: true,
      accepted_at: null,
      accepted_via_app: null,
    });
    const enrollSpy = vi.spyOn(securityService, 'enrollTotp').mockResolvedValue({
      id: 'factor-1',
      qr_code: 'data:image/svg+xml;utf8,<svg></svg>',
      secret: 'JBSWY3DPEHPK3PXP',
      uri: 'otpauth://totp/Portal',
    });
    const verifyTotpSpy = vi
      .spyOn(securityService, 'verifyTotp')
      .mockResolvedValue({ verified: true });
    const unenrollSpy = vi
      .spyOn(securityService, 'unenrollTotp')
      .mockResolvedValue({ ok: true });
    const updatePrefsSpy = vi
      .spyOn(securityService, 'updateSecurityPreferences')
      .mockImplementation(async (prefs) => ({
        ok: true,
        preferences: {
          ...BASE_SECURITY_STATUS.preferences,
          ...prefs,
        },
      }));
    const regBioSpy = vi
      .spyOn(securityService, 'registerBiometricDevice')
      .mockResolvedValue({
        ok: true,
        credential: {
          id: 'cred-row-1',
          credential_id: 'cred-abc',
          device_name: 'iPhone ของฉัน',
          created_at: '2026-05-01T10:00:00.000Z',
          last_used_at: null,
        },
      });
    const removeBioSpy = vi
      .spyOn(securityService, 'removeBiometricDevice')
      .mockResolvedValue({ ok: true, remaining_count: 0 });

    await act(async () => {
      root.render(<SecuritySettingsModal open onClose={vi.fn()} />);
    });

    // 1) Start TOTP enrollment
    const startTotpBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ตั้งค่า Google Authenticator')
    );
    expect(startTotpBtn).toBeTruthy();
    await act(async () => {
      startTotpBtn!.click();
    });
    expect(enrollSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('JBSWY3DPEHPK3PXP');

    // Verify 6-digit TOTP code
    const totpInput = container.querySelector('input[placeholder="กรอกรหัส 6 หลัก"]') as HTMLInputElement;
    expect(totpInput).toBeTruthy();
    await act(async () => {
      setInputValue(totpInput, '123456');
    });
    const verifyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ยืนยันเปิดใช้งาน TOTP')
    );
    await act(async () => {
      verifyBtn!.click();
    });
    expect(verifyTotpSpy).toHaveBeenCalledWith('factor-1', '123456');
    expect(updatePrefsSpy).toHaveBeenCalledWith({ two_fa_totp_enabled: true });
    expect(listFactorsSpy).toHaveBeenCalledTimes(2);

    // Disable TOTP
    const disableTotpBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ปิดใช้งาน Google Authenticator')
    );
    expect(disableTotpBtn).toBeTruthy();
    await act(async () => {
      disableTotpBtn!.click();
    });
    expect(unenrollSpy).toHaveBeenCalledWith('factor-1');
    expect(updatePrefsSpy).toHaveBeenCalledWith({ two_fa_totp_enabled: false });

    // 2) Register biometric device, enable toggle, then remove device
    const deviceInput = container.querySelector(
      'input[placeholder*="iPhone ของฉัน"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(deviceInput, 'iPhone ของฉัน');
    });
    const registerBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ลงทะเบียนอุปกรณ์นี้')
    );
    await act(async () => {
      registerBtn!.click();
    });
    expect(regBioSpy).toHaveBeenCalledWith('iPhone ของฉัน');
    expect(container.textContent).toContain('iPhone ของฉัน');

    const biometricToggle = container.querySelector(
      '[data-testid="security-biometric-toggle"]'
    ) as HTMLButtonElement;
    expect(biometricToggle.disabled).toBe(false);
    await act(async () => {
      biometricToggle.click();
    });
    expect(updatePrefsSpy).toHaveBeenCalledWith({ biometric_enabled: true });

    const removeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ลบอุปกรณ์')
    );
    await act(async () => {
      removeBtn!.click();
    });
    expect(removeBioSpy).toHaveBeenCalledWith('cred-row-1');
    expect(biometricToggle.disabled).toBe(true);
    expect(biometricToggle.getAttribute('aria-checked')).toBe('false');
  });

  it('shows recoverable error state with retry button when initial security status load fails', async () => {
    const getStatusSpy = vi
      .spyOn(securityService, 'getSecurityStatus')
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce(BASE_SECURITY_STATUS);
    vi.spyOn(securityService, 'listTotpFactors').mockResolvedValue([]);
    vi.spyOn(securityService, 'isBiometricSupported').mockResolvedValue(false);
    vi.spyOn(securityService, 'getConsentStatus').mockResolvedValue({
      latest_version: '2026.1',
      has_accepted: true,
      accepted_at: null,
      accepted_via_app: null,
    });

    await act(async () => {
      root.render(<SecuritySettingsModal open onClose={vi.fn()} />);
    });

    expect(container.querySelector('[data-testid="security-load-error"]')).toBeTruthy();
    expect(container.textContent).toContain('Network offline');

    const retryBtn = container.querySelector(
      '[data-testid="security-retry-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
    });

    expect(getStatusSpy).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="security-load-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="security-email-input"]')).toBeTruthy();
  });
});

describe('LoginPage — 2FA Verification Step & Fail-Safe', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useAuthStore.setState({
      initialized: true,
      systemHasUsers: true,
      loading: false,
      user: null,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  function renderLogin() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return (
      <QueryClientProvider client={qc}>
        <ThemeProvider>
          <SettingsProvider>
            <MemoryRouter initialEntries={['/login']}>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route path="/main-app" element={<div data-testid="main-app-landed">MainApp</div>} />
              </Routes>
            </MemoryRouter>
          </SettingsProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );
  }

  it('prompts 2FA with method switching (TOTP / Email OTP / Biometric), keeps authStore user null during 2FA, and navigates on verify', async () => {
    vi.spyOn(authService, 'loginWithIdentifier').mockResolvedValue({
      ...MOCK_USER,
      email: 'staff@bma.go.th',
    });
    vi.spyOn(securityService, 'getSecurityStatus').mockResolvedValue({
      ...BASE_SECURITY_STATUS,
      email: 'staff@bma.go.th',
      preferences: {
        ...BASE_SECURITY_STATUS.preferences,
        two_fa_totp_enabled: true,
        two_fa_email_enabled: true,
        biometric_enabled: true,
      },
      credentials: [
        {
          id: 'c1',
          credential_id: 'cred-1',
          device_name: 'iPhone',
          created_at: '2026-05-01T00:00:00Z',
          last_used_at: null,
        },
      ],
    });
    vi.spyOn(securityService, 'listTotpFactors').mockResolvedValue([
      { id: 'factor-totp-1', factor_type: 'totp', status: 'verified' },
    ]);
    const sendOtpSpy = vi.spyOn(securityService, 'sendEmailOtp').mockResolvedValue({
      ok: true,
      masked_email: 'st***f@bma.go.th',
      expires_in_seconds: 300,
    });
    const verifyOtpSpy = vi
      .spyOn(securityService, 'verifyEmailOtp')
      .mockResolvedValue({ ok: true, verified: true });

    await act(async () => {
      root.render(renderLogin());
    });

    const idInput = container.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    const pwInput = container.querySelector('input[autocomplete="current-password"]') as HTMLInputElement;
    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;

    await act(async () => {
      setInputValue(idInput, 'staff01');
      setInputValue(pwInput, 'secret123');
    });
    await act(async () => {
      submitBtn.click();
    });

    // 2FA screen is shown and authStore.user remains null
    expect(container.textContent).toContain('ยืนยันตัวตน 2 ขั้นตอน (2FA)');
    expect(useAuthStore.getState().user).toBeNull();

    // Even if useAppBootstrap asynchronously tries to setUser, LoginPage guards against SPA bypass
    await act(async () => {
      useAuthStore.getState().setUser({ ...MOCK_USER });
    });
    expect(useAuthStore.getState().user).toBeNull();

    // Switch to Email OTP tab, send OTP, verify OTP
    const emailTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Email OTP')
    );
    expect(emailTabBtn).toBeTruthy();
    await act(async () => {
      emailTabBtn!.click();
    });

    const sendBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ส่งรหัส OTP ไปยังอีเมล')
    );
    await act(async () => {
      sendBtn!.click();
    });
    expect(sendOtpSpy).toHaveBeenCalledTimes(1);

    const otpInput = container.querySelector('input[placeholder="000000"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(otpInput, '654321');
    });
    const verifyBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      verifyBtn.click();
    });

    expect(verifyOtpSpy).toHaveBeenCalledWith('654321');
    expect(container.querySelector('[data-testid="main-app-landed"]')).toBeTruthy();
    expect(useAuthStore.getState().user?.id).toBe('user-1');
  });

  it('signs out cleanly when clicking ยกเลิก / ออกจากระบบ on 2FA screen', async () => {
    vi.spyOn(authService, 'loginWithIdentifier').mockResolvedValue({ ...MOCK_USER });
    vi.spyOn(securityService, 'getSecurityStatus').mockResolvedValue({
      ...BASE_SECURITY_STATUS,
      preferences: {
        ...BASE_SECURITY_STATUS.preferences,
        biometric_enabled: true,
      },
      credentials: [
        {
          id: 'c1',
          credential_id: 'cred-1',
          device_name: 'iPhone',
          created_at: '2026-05-01T00:00:00Z',
          last_used_at: null,
        },
      ],
    });
    vi.spyOn(securityService, 'listTotpFactors').mockResolvedValue([]);
    const signOutSpy = vi.spyOn(supabase.auth, 'signOut').mockResolvedValue({ error: null });

    await act(async () => {
      root.render(renderLogin());
    });

    const idInput = container.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    const pwInput = container.querySelector('input[autocomplete="current-password"]') as HTMLInputElement;
    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;

    await act(async () => {
      setInputValue(idInput, 'staff01');
      setInputValue(pwInput, 'secret123');
    });
    await act(async () => {
      submitBtn.click();
    });

    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ยกเลิก / ออกจากระบบ')
    );
    expect(cancelBtn).toBeTruthy();
    await act(async () => {
      cancelBtn!.click();
    });

    expect(signOutSpy).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().user).toBeNull();
    expect(container.querySelector('input[autocomplete="username"]')).toBeTruthy();
  });

  it('fails safe and completes login when getSecurityStatus rejects (un-migrated dev env)', async () => {
    vi.spyOn(authService, 'loginWithIdentifier').mockResolvedValue({ ...MOCK_USER });
    vi.spyOn(securityService, 'getSecurityStatus').mockRejectedValue(new Error('404 Not Found'));
    vi.spyOn(securityService, 'listTotpFactors').mockResolvedValue([]);

    await act(async () => {
      root.render(renderLogin());
    });

    const idInput = container.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    const pwInput = container.querySelector('input[autocomplete="current-password"]') as HTMLInputElement;
    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;

    await act(async () => {
      setInputValue(idInput, 'staff01');
      setInputValue(pwInput, 'secret123');
    });
    await act(async () => {
      submitBtn.click();
    });

    expect(container.querySelector('[data-testid="main-app-landed"]')).toBeTruthy();
    expect(useAuthStore.getState().user?.id).toBe('user-1');
  });
});

describe('App LegalConsentGate & MyProfileContent Inline Email', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useAuthStore.setState({
      initialized: true,
      systemHasUsers: true,
      loading: false,
      user: { ...MOCK_USER },
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('gates unconsented authenticated user on /main-app with dynamic version from system_settings but does NOT gate on /login', async () => {
    vi.spyOn(securityService, 'getSecurityStatus').mockResolvedValue({
      ...BASE_SECURITY_STATUS,
      has_accepted_consent: false,
      latest_consent_version: '2026.3',
    });

    // 1) On /login -> exempt, no modal
    await act(async () => {
      root.render(
        <MemoryRouter key="login" initialEntries={['/login']}>
          <LegalConsentGate supabaseConfigured />
        </MemoryRouter>
      );
    });
    expect(container.querySelector('[data-testid="legal-consent-scroll-box"]')).toBeNull();

    // 2) On /main-app -> gated with LegalConsentModal displaying dynamic version & document code
    await act(async () => {
      root.render(
        <MemoryRouter key="main-app" initialEntries={['/main-app']}>
          <LegalConsentGate supabaseConfigured />
        </MemoryRouter>
      );
    });
    expect(container.querySelector('[data-testid="legal-consent-scroll-box"]')).toBeTruthy();
    expect(container.textContent).toContain('BMA-CLEO-SSO-LEGAL-2026.3');
    expect(container.textContent).toContain('เวอร์ชัน 2026.3');
  });

  it('allows inline personal email update in MyProfileContent via securityService.updatePersonalEmail', async () => {
    vi.spyOn(personnelService, 'getPersonnelById').mockResolvedValue(null);
    vi.spyOn(personnelService, 'getPersonnelTimelines').mockResolvedValue({
      nameHistory: [],
      positionHistory: [],
      executiveDuties: [],
      salaryHistory: [],
      evaluations: [],
      disciplinaryRecords: [],
      serviceInterruptions: [],
      educations: [],
      licenses: [],
      trainings: [],
    });
    const updateEmailSpy = vi
      .spyOn(securityService, 'updatePersonalEmail')
      .mockResolvedValue({ ok: true, email: 'personal@bma.go.th' });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <SettingsProvider>
            <MemoryRouter>
              <MyProfileContent inModal />
            </MemoryRouter>
          </SettingsProvider>
        </QueryClientProvider>
      );
    });

    const emailInput = container.querySelector('input[type="email"]') as HTMLInputElement;
    expect(emailInput).toBeTruthy();

    await act(async () => {
      setInputValue(emailInput, 'personal@bma.go.th');
    });
    const saveBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')
    ).find((b) => b.textContent?.includes('บันทึกอีเมล'));
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      saveBtn!.click();
    });

    expect(updateEmailSpy).toHaveBeenCalledWith('personal@bma.go.th');
    expect(useAuthStore.getState().user?.email).toBe('personal@bma.go.th');
  });
});
