/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { UserAppDrawer } from '@/components/admin/UserAppDrawer';
import { WebappConfigModal } from '@/components/admin/WebappConfigModal';
import { appAccessService, type AppAccessMatrixRow } from '@/services/appAccessService';
import { authService } from '@/services/authService';
import { supabase, invokeEdgeFunction } from '@/lib/supabaseClient';
import { useAuthStore } from '@/stores/useAuthStore';
import { useUiStore } from '@/stores/useUiStore';
import { SettingsProvider } from '@/contexts/SettingsContext';
import type { ScopedUserViewRow } from '@/services/userService';
import type { OrgUnitRow } from '@/types/database.types';
import type { WebappWithRoles } from '@/types/domain.types';

describe('Auth Session Resilience & 3-Role Per-Webapp Admin Scope', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('invokeEdgeFunction coalesces concurrent 401s with a single refreshSession() call and retries cleanly', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { access_token: 'expired-jwt' } },
      error: null,
    } as never);

    const refreshSpy = vi.spyOn(supabase.auth, 'refreshSession').mockResolvedValue({
      data: { session: { access_token: 'fresh-jwt' } },
      error: null,
    } as never);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers.Authorization === 'Bearer expired-jwt') {
        return new Response(
          JSON.stringify({ success: false, code: 'INVALID_OR_EXPIRED_TOKEN', message: 'Expired' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const [r1, r2] = await Promise.all([
      invokeEdgeFunction<{ success: boolean }>('portal-sso', '/launch', { method: 'POST', body: { webapp_id: 'a' } }),
      invokeEdgeFunction<{ success: boolean }>('portal-sso', '/launch', { method: 'POST', body: { webapp_id: 'b' } }),
    ]);

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it('invokeEdgeFunction signs out locally when 401 cannot be refreshed (SESSION_REVOKED)', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { access_token: 'zombie-jwt' } },
      error: null,
    } as never);

    vi.spyOn(supabase.auth, 'refreshSession').mockResolvedValue({
      data: { session: null },
      error: { message: 'Session not found' },
    } as never);

    const signOutSpy = vi.spyOn(supabase.auth, 'signOut').mockResolvedValue({ error: null } as never);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          code: 'SESSION_REVOKED',
          message: 'เซสชันหมดอายุหรือถูกยกเลิกแล้ว',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(
      invokeEdgeFunction('portal-sso', '/launch', { method: 'POST', body: { webapp_id: 'a' } })
    ).rejects.toThrow('เซสชันหมดอายุหรือถูกยกเลิกแล้ว');
    expect(signOutSpy).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('authService.changeCredential recovers session via session_recovery_otp_hash when returned by backend', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { access_token: 'live-jwt' } },
      error: null,
    } as never);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          username: 'admin1',
          session_recovery_otp_hash: 'recovery-otp-hash-123',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const verifyOtpSpy = vi.spyOn(supabase.auth, 'verifyOtp').mockResolvedValue({
      data: { session: { access_token: 'recovered-jwt' } },
      error: null,
    } as never);

    const getUserSpy = vi.spyOn(supabase.auth, 'getUser').mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    } as never);

    const result = await authService.changeCredential('NewStrongPassword!1');
    expect(result.success).toBe(true);
    expect(verifyOtpSpy).toHaveBeenCalledWith({
      token_hash: 'recovery-otp-hash-123',
      type: 'magiclink',
    });
    expect(getUserSpy).toHaveBeenCalledTimes(1);
  });

  it('UserAppDrawer requires per-webapp Admin visibility scope (Lv2/Lv3) and passes scopeLevelNo & orgUnitId to bulkGrant', async () => {
    const bulkGrantSpy = vi.spyOn(appAccessService, 'bulkGrant').mockResolvedValue(1);
    const showToastSpy = vi.spyOn(useUiStore.getState(), 'showToast');
    const onClose = vi.fn();
    const onSaved = vi.fn();

    const prevUser = useAuthStore.getState().user;
    useAuthStore.setState({
      user: { id: 'sa-1', username: 'superadmin', role: 'SUPERADMIN' } as never,
    });

    const targetUser: ScopedUserViewRow = {
      id: 'u-2',
      personnel_id: 'p-2',
      username: 'somying',
      email: 'somying@bma.go.th',
      role: 'USER',
      status: 'ACTIVE',
      must_change_credential: false,
      account_source: 'PORTAL',
      last_login_at: null,
      created_at: '2026-01-01T00:00:00Z',
      full_name: 'นางสมหญิง ทดสอบ',
      cid_masked: '1-1001-XXXXX-02-2',
      office_id: null,
      office_name: null,
      department_id: null,
      department_name: null,
      division_id: null,
      division_name: null,
      position_name: 'นักจัดการงานทั่วไป',
      position_level_name: null,
      scope_level_no: null,
      scope_org_unit_id: null,
      scope_org_unit_name: null,
    };

    const orgUnits: OrgUnitRow[] = [
      {
        id: 'off-1',
        level_id: 'lvl-2',
        level_no: 2,
        parent_id: null,
        code: 'OFF1',
        name_th: 'สำนักงานตรวจและบังคับการ',
        short_name: 'สตบ.',
        sort_order: 1,
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'dept-1',
        level_id: 'lvl-3',
        level_no: 3,
        parent_id: 'off-1',
        code: 'DEPT1',
        name_th: 'ฝ่ายบริหารงานทั่วไป',
        short_name: 'ฝบท.',
        sort_order: 1,
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ];

    const webapps: WebappWithRoles[] = [
      {
        id: 'app-veh',
        app_code: 'VEHICLE_APP',
        name: 'ระบบต่อภาษีและใบอนุญาตยานพาหนะ',
        description: null,
        url: 'https://vehicle.test',
        icon: 'fa-car',
        icon_url: null,
        color: '#00744B',
        status: 'ACTIVE',
        auto_grant_on_provision: false,
        sort_order: 1,
        api_key_prefix: null,
        created_by: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        scopes: [],
        allowed_origins: [],
        authorized_count: 1,
        roles: [
          {
            id: 'r-sa',
            webapp_id: 'app-veh',
            role_code: 'SUPERADMIN',
            role_name_th: 'SuperAdmin',
            description: null,
            hierarchy_level: 90,
            color_hex: '#BE123C',
            is_default_on_grant: false,
            is_app_admin: true,
            allow_scoped_admin_grant: false,
            is_active: true,
            sort_order: 1,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            id: 'r-adm',
            webapp_id: 'app-veh',
            role_code: 'ADMIN',
            role_name_th: 'Admin',
            description: null,
            hierarchy_level: 50,
            color_hex: '#D97706',
            is_default_on_grant: false,
            is_app_admin: false,
            allow_scoped_admin_grant: false,
            is_active: true,
            sort_order: 2,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
          {
            id: 'r-usr',
            webapp_id: 'app-veh',
            role_code: 'USER',
            role_name_th: 'User',
            description: null,
            hierarchy_level: 10,
            color_hex: '#00744B',
            is_default_on_grant: true,
            is_app_admin: false,
            allow_scoped_admin_grant: true,
            is_active: true,
            sort_order: 3,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ];

    const existingPermissions: AppAccessMatrixRow[] = [];

    try {
      act(() => {
        root.render(
          React.createElement(UserAppDrawer, {
            open: true,
            user: targetUser,
            webapps,
            existingPermissions,
            orgUnits,
            onClose,
            onSaved,
          })
        );
      });

      // Enable access and pick ADMIN role
      const allowCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
      const roleSelect = container.querySelector('select') as HTMLSelectElement;
      const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;

      act(() => {
        allowCheckbox.click();
      });
      act(() => {
        selectSetter.call(roleSelect, 'r-adm');
        roleSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });

      // Scope picker must now be visible; saving without choosing org_unit must be blocked
      const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('บันทึกสิทธิ์ทั้งหมด')
      ) as HTMLButtonElement;

      await act(async () => {
        saveBtn.click();
      });
      expect(bulkGrantSpy).not.toHaveBeenCalled();
      expect(showToastSpy).toHaveBeenCalledWith(
        expect.stringContaining('ขอบเขตการมองเห็น'),
        'warning'
      );

      // Switch to Lv3 (ส่วน/ฝ่าย) and select dept-1
      const lv3Btn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('ส่วน/ฝ่าย (Lv3)')
      ) as HTMLButtonElement;
      act(() => {
        lv3Btn.click();
      });

      const scopeSelect = container.querySelector(
        'select[aria-label*="ขอบเขตสังกัดของ Admin"]'
      ) as HTMLSelectElement;
      expect(scopeSelect).not.toBeNull();

      act(() => {
        selectSetter.call(scopeSelect, 'dept-1');
        scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });

      await act(async () => {
        saveBtn.click();
      });

      expect(bulkGrantSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          webappId: 'app-veh',
          webappRoleId: 'r-adm',
          userIds: ['u-2'],
          isAllowed: true,
          scopeLevelNo: 3,
          orgUnitId: 'dept-1',
        })
      );
      expect(onSaved).toHaveBeenCalledTimes(1);
    } finally {
      useAuthStore.setState({ user: prevUser });
    }
  });

  it('WebappConfigModal locks Tab 2 strictly to the 3 canonical roles (SUPERADMIN, ADMIN, USER) with no add/delete role controls', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              SettingsProvider,
              null,
              React.createElement(WebappConfigModal, {
                open: true,
                webapp: null,
                onClose: vi.fn(),
                onSaved: vi.fn(),
              })
            )
          )
        )
      );
    });

    const tab2Btn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('2. ระดับสิทธิ์รายแอป (3)')
    ) as HTMLButtonElement;
    expect(tab2Btn).toBeTruthy();

    act(() => {
      tab2Btn.click();
    });

    expect(container.textContent).not.toContain('เพิ่มระดับสิทธิ์ใหม่');
    const roleCodeInputs = Array.from(container.querySelectorAll('input[readonly]')).map(
      (el) => (el as HTMLInputElement).value
    );
    expect(roleCodeInputs).toContain('SUPERADMIN');
    expect(roleCodeInputs).toContain('ADMIN');
    expect(roleCodeInputs).toContain('USER');
  });
});
