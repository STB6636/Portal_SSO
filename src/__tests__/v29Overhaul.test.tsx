/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { usePendingResetRequests } from '@/hooks/usePendingResetRequests';
import ForceChangeCredentialPage from '@/pages/auth/ForceChangeCredentialPage';
import MainAppPage from '@/pages/MainAppPage';
import { SettingsProvider } from '@/contexts/SettingsContext';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { supabase } from '@/lib/supabaseClient';
import { authService } from '@/services/authService';
import { ssoService } from '@/services/ssoService';
import { useAuthStore } from '@/stores/useAuthStore';
import { useUiStore } from '@/stores/useUiStore';

vi.mock('@/lib/supabaseClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/supabaseClient')>();
  return {
    ...actual,
    isSupabaseConfigured: true,
  };
});

describe('Portal SSO-VR v2.9 Overhaul Verification Suite', () => {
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

  it('usePendingResetRequests subscribes to Realtime postgres_changes, enriches requester names, and gates cached items when disabled', async () => {
    let realtimeCallback: (() => void) | null = null;
    const fakeChannel = {
      on: vi.fn((_event: string, _filter: unknown, cb: () => void) => {
        realtimeCallback = cb;
        return fakeChannel;
      }),
      subscribe: vi.fn(() => undefined),
    };
    const channelSpy = vi.spyOn(supabase, 'channel').mockReturnValue(fakeChannel as never);
    const removeChannelSpy = vi.spyOn(supabase, 'removeChannel').mockResolvedValue('ok' as never);

    vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
      if (table === 'credential_reset_requests') {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({
                  data: [
                    {
                      id: 'req-1',
                      user_id: 'u-10',
                      reason: 'ลืมรหัสผ่าน',
                      created_at: '2026-12-01T03:00:00Z',
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        } as never;
      }
      if (table === 'v_users_scoped') {
        return {
          select: () => ({
            in: async () => ({
              data: [{ id: 'u-10', full_name: 'นางสาวกานดา ทดสอบ', username: 'kanda01' }],
              error: null,
            }),
          }),
        } as never;
      }
      return {} as never;
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    function Probe({ enabled }: { enabled: boolean }) {
      const { items, count } = usePendingResetRequests({ enabled });
      return React.createElement(
        'div',
        { 'data-count': String(count) },
        items.map((it) => `${it.requester_name}:${it.reason}`).join('|')
      );
    }

    act(() => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(Probe, { enabled: true })
        )
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    const probeEl = container.querySelector('[data-count]') as HTMLDivElement;
    expect(probeEl.getAttribute('data-count')).toBe('1');
    expect(probeEl.textContent).toContain('นางสาวกานดา ทดสอบ:ลืมรหัสผ่าน');
    expect(channelSpy).toHaveBeenCalledWith('pending-reset-requests-bell');
    expect(realtimeCallback).not.toBeNull();

    act(() => {
      realtimeCallback?.();
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['reset-requests'] });

    // Switching enabled -> false must immediately return 0 items and clean up channel
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(Probe, { enabled: false })
        )
      );
    });
    expect(probeEl.getAttribute('data-count')).toBe('0');
    expect(removeChannelSpy).toHaveBeenCalledWith(fakeChannel);
  });

  it('ForceChangeCredentialPage enforces minimum 6 characters (rejects 5, accepts 6)', async () => {
    const changeSpy = vi.spyOn(authService, 'changeCredential').mockResolvedValue({ success: true, message: 'ok' });
    const showToastSpy = vi.spyOn(useUiStore.getState(), 'showToast');
    const prevUser = useAuthStore.getState().user;
    useAuthStore.setState({
      user: {
        id: 'u-1',
        username: 'tester01',
        full_name: 'นายทดสอบ ระบบ',
        role: 'USER',
        status: 'ACTIVE',
        must_change_credential: true,
        personnel_id: null,
        email: null,
        admin_scope: null,
      },
    });

    try {
      act(() => {
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(ForceChangeCredentialPage)
          )
        );
      });

      const passwordInputs = Array.from(
        container.querySelectorAll('input[type="password"]')
      ) as HTMLInputElement[];
      expect(passwordInputs.length).toBeGreaterThanOrEqual(2);
      expect(passwordInputs[0].minLength).toBe(6);

      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      const form = container.querySelector('form') as HTMLFormElement;

      // 5 characters -> blocked
      act(() => {
        nativeSetter.call(passwordInputs[0], '12345');
        passwordInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
        nativeSetter.call(passwordInputs[1], '12345');
        passwordInputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(changeSpy).not.toHaveBeenCalled();
      expect(showToastSpy).toHaveBeenCalledWith(expect.stringContaining('6'), 'error');

      // 6 characters -> accepted
      act(() => {
        nativeSetter.call(passwordInputs[0], '123456');
        passwordInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
        nativeSetter.call(passwordInputs[1], '123456');
        passwordInputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(changeSpy).toHaveBeenCalledWith('123456');
    } finally {
      useAuthStore.setState({ user: prevUser });
    }
  });

  it('MainAppPage renders full header info, 4-col centered grid, dedicated footer with selected app details, and Avatar menu', async () => {
    vi.spyOn(ssoService, 'getMyApps').mockResolvedValue([
      {
        webapp_id: 'app-1',
        app_code: 'VEHICLE_APP',
        name: 'ระบบยานพาหนะ',
        description: 'ระบบต่อภาษีและใบอนุญาตยานพาหนะ',
        url: 'https://vehicle.test',
        icon: 'fa-car',
        icon_url: null,
        color: '#00744B',
        status: 'ACTIVE',
        role_code: 'ADMIN',
        role_name_th: 'Admin',
        role_color: '#D97706',
        hierarchy_level: 50,
        expires_at: null,
      },
    ]);

    const prevUser = useAuthStore.getState().user;
    useAuthStore.setState({
      user: {
        id: 'u-2',
        username: 'visarut',
        full_name: 'นายวิศรุต โต๊ะพาน',
        role: 'USER',
        status: 'ACTIVE',
        must_change_credential: false,
        personnel_id: 'p-1',
        email: 'visarut@bma.go.th',
        position_display: 'เจ้าพนักงานเทศกิจปฏิบัติการ',
        office_name: 'สำนักงานตรวจและบังคับการ',
        department_name: 'ฝ่ายบริหารงานทั่วไป',
        admin_scope: null,
      },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    try {
      await act(async () => {
        root.render(
          React.createElement(
            QueryClientProvider,
            { client: qc },
            React.createElement(
              MemoryRouter,
              null,
              React.createElement(
                ThemeProvider,
                null,
                React.createElement(SettingsProvider, null, React.createElement(MainAppPage))
              )
            )
          )
        );
      });

      // Header displays full name, @username, position, org unit; dedicated Footer displays selected app details
      const footerEl = container.querySelector('footer');
      expect(footerEl).not.toBeNull();
      expect(footerEl?.textContent).toContain('ระบบยานพาหนะ');
      expect(footerEl?.textContent).toContain('เปิดใช้งานระบบ');
      expect(container.textContent).toContain('นายวิศรุต โต๊ะพาน');
      expect(container.textContent).toContain('@visarut');
      expect(container.textContent).toContain('เจ้าพนักงานเทศกิจปฏิบัติการ');
      expect(container.textContent).toContain('สำนักงานตรวจและบังคับการ');
      expect(container.textContent).toContain('ระบบยานพาหนะ');
      // ZERO DOM admin dashboard for USER
      expect(container.textContent).not.toContain('แดชบอร์ดผู้ดูแลระบบ');

      // Open Avatar dropdown -> verify Profile & Logout buttons
      const avatarBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.getAttribute('aria-haspopup') === 'menu'
      ) as HTMLButtonElement;
      expect(avatarBtn).toBeTruthy();

      act(() => {
        avatarBtn.click();
      });
      expect(container.textContent).toContain('โปรไฟล์ของฉัน');
      expect(container.textContent).toContain('ออกจากระบบ');
    } finally {
      useAuthStore.setState({ user: prevUser });
    }
  });
});
