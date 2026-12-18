/**
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import {
  CURATED_TILE_PALETTES,
  PINNED_APP_SLOT_MAP,
  resolveTilePalettes,
} from '@/lib/mainAppPalette';
import MainAppPage from '@/pages/MainAppPage';
import { UnifiedNotificationBell } from '@/components/common/UnifiedNotificationBell';
import { SettingsProvider } from '@/contexts/SettingsContext';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ssoService } from '@/services/ssoService';
import { useAuthStore } from '@/stores/useAuthStore';
import type { MyAppLaunchCard } from '@/types/domain.types';

describe('mainAppPalette — Deterministic Collision-Free Multi-Palette Engine', () => {
  it('returns an empty record for empty input', () => {
    expect(resolveTilePalettes([])).toEqual({});
  });

  it('always assigns Slot 0 (BMA Emerald) to admin tile and produces 9 unique curated BMA gradients for 9 tiles', () => {
    const tiles = [
      { id: '__ADMIN_DASHBOARD__', code: 'ADMIN_DASHBOARD', kind: 'admin' },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `app-${i + 1}`,
        code: `WEBAPP_${i + 1}`,
        kind: 'webapp',
      })),
    ];

    expect(CURATED_TILE_PALETTES.length).toBe(9);
    const palettes = resolveTilePalettes(tiles);
    expect(palettes['__ADMIN_DASHBOARD__']).toEqual(CURATED_TILE_PALETTES[0]);

    const gradients = tiles.map((t) => palettes[t.id].gradient);
    expect(new Set(gradients).size).toBe(9);
    expect(gradients.every((g) => !g.includes('hsl('))).toBe(true);

    // Deterministic across repeated invocations
    const palettesAgain = resolveTilePalettes(tiles);
    expect(palettesAgain).toEqual(palettes);
  });

  it('pins the 5 core registered apps to maximally distinct BMA hues even when unpinned apps precede them', () => {
    const tiles = [
      { id: 'custom-1', code: 'CUSTOM_FIRST', kind: 'webapp' },
      { id: '__ADMIN_DASHBOARD__', code: 'ADMIN_DASHBOARD', kind: 'admin' },
      { id: 'drive', code: 'GOOGLE_DRIVE', kind: 'webapp' },
      { id: 'vehicle', code: 'VEHICLE_APP', kind: 'webapp' },
      { id: 'commite', code: 'COMMITE-APP', kind: 'webapp' },
      { id: 'car-req', code: 'CAR_REQUEST_APP', kind: 'webapp' },
    ];

    const palettes = resolveTilePalettes(tiles);
    expect(palettes['__ADMIN_DASHBOARD__']).toEqual(CURATED_TILE_PALETTES[PINNED_APP_SLOT_MAP.ADMIN_DASHBOARD]);
    expect(palettes['drive']).toEqual(CURATED_TILE_PALETTES[PINNED_APP_SLOT_MAP.GOOGLE_DRIVE]);
    expect(palettes['vehicle']).toEqual(CURATED_TILE_PALETTES[PINNED_APP_SLOT_MAP.VEHICLE_APP]);
    expect(palettes['commite']).toEqual(CURATED_TILE_PALETTES[PINNED_APP_SLOT_MAP['COMMITE-APP']]);
    expect(palettes['car-req']).toEqual(CURATED_TILE_PALETTES[PINNED_APP_SLOT_MAP.CAR_REQUEST_APP]);

    // All 6 apps get completely unique gradients & distinct names
    const gradients = tiles.map((t) => palettes[t.id].gradient);
    expect(new Set(gradients).size).toBe(6);
    const names = tiles.map((t) => palettes[t.id].name);
    expect(new Set(names).size).toBe(6);
  });

  it('produces 12 unique gradients for 12 sub-webapps without an admin tile (no duplicates)', () => {
    const tiles = Array.from({ length: 12 }, (_, i) => ({
      id: `user-app-${i + 1}`,
      code: i === 0 ? null : `USER_APP_${i + 1}`,
      kind: 'webapp',
    }));

    const palettes = resolveTilePalettes(tiles);
    const gradients = tiles.map((t) => palettes[t.id].gradient);
    expect(new Set(gradients).size).toBe(12);
    // Slot 0 is reserved for admin, so none of these sub-webapps should get Slot 0
    for (const tile of tiles) {
      expect(palettes[tile.id].gradient).not.toBe(CURATED_TILE_PALETTES[0].gradient);
    }
  });

  it('handles 15 tiles with Golden-Angle HSL overflow and zero duplicate gradients', () => {
    const tiles = [
      { id: '__ADMIN_DASHBOARD__', code: 'ADMIN_DASHBOARD', kind: 'admin' },
      ...Array.from({ length: 14 }, (_, i) => ({
        id: `overflow-app-${i + 1}`,
        code: `OVERFLOW_${i + 1}`,
        kind: 'webapp',
      })),
    ];

    const palettes = resolveTilePalettes(tiles);
    expect(palettes['__ADMIN_DASHBOARD__']).toEqual(CURATED_TILE_PALETTES[0]);

    const gradients = tiles.map((t) => palettes[t.id].gradient);
    expect(new Set(gradients).size).toBe(15);

    // The 6 overflow tiles (indices 9..14) must use Golden-Angle HSL with S: 62-72%, L: 34-42%
    const overflowGradients = gradients.filter((g) => g.includes('hsl('));
    expect(overflowGradients.length).toBe(6);
    for (const grad of overflowGradients) {
      const matches = [...grad.matchAll(/hsl\(\s*[\d.]+,\s*(\d+)%,\s*(\d+)%\)/g)];
      expect(matches.length).toBe(2);
      for (const [, satStr, lightStr] of matches) {
        const sat = Number(satStr);
        const light = Number(lightStr);
        expect(sat).toBeGreaterThanOrEqual(62);
        expect(sat).toBeLessThanOrEqual(72);
        expect(light).toBeGreaterThanOrEqual(34);
        expect(light).toBeLessThanOrEqual(42);
      }
    }
  });

  it('meets WCAG AA (>= 4.5:1) contrast on every gradient stop of all 9 curated slots against each slot textColor', () => {
    const relativeLuminance = (hex: string): number => {
      const n = parseInt(hex.slice(1), 16);
      const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };

    const contrastRatio = (hexA: string, hexB: string): number => {
      const l1 = relativeLuminance(hexA);
      const l2 = relativeLuminance(hexB);
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return (lighter + 0.05) / (darker + 0.05);
    };

    for (let slot = 0; slot < CURATED_TILE_PALETTES.length; slot += 1) {
      const palette = CURATED_TILE_PALETTES[slot];
      expect(palette.textColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(palette.isLightSurface).toBe(palette.textColor !== '#FFFFFF');

      const hexMatches = palette.gradient.match(/#[0-9A-Fa-f]{6}/g) ?? [];
      expect(hexMatches.length).toBe(2);
      for (const hex of hexMatches) {
        expect(contrastRatio(hex, palette.textColor)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('normalizes ADMIN_DASHBOARD case/whitespace for Slot 0 and resolves forced hash collisions via linear probing', () => {
    const palettes = resolveTilePalettes([
      { id: 'admin-lower', code: '  admin_dashboard  ', kind: 'webapp' },
      { id: 'dup-1', code: 'SAME_CODE', kind: 'webapp' },
      { id: 'dup-2', code: 'SAME_CODE', kind: 'webapp' },
      { id: 'dup-3', code: 'SAME_CODE', kind: 'webapp' },
    ]);

    expect(palettes['admin-lower']).toEqual(CURATED_TILE_PALETTES[0]);
    const gradients = ['admin-lower', 'dup-1', 'dup-2', 'dup-3'].map((id) => palettes[id].gradient);
    expect(new Set(gradients).size).toBe(4);
  });
});

describe('MainAppPage — Multi-Color Cards, Icon-with-Name, Centered Stage Title & Footer TAG', () => {
  let container: HTMLDivElement;
  let root: Root;

  const MOCK_APPS: MyAppLaunchCard[] = [
    {
      webapp_id: 'app-vehicle',
      app_code: 'VEHICLE_SYS',
      name: 'ระบบยานพาหนะ',
      description: 'บริหารจัดการรถยนต์ราชการและการต่อภาษีประจำปี',
      url: 'https://vehicle.example.go.th',
      icon: 'fa-car',
      icon_url: null,
      color: '#00744B',
      status: 'ACTIVE',
      role_code: 'ADMIN',
      role_name_th: 'ผู้ดูแลระบบยานพาหนะ',
      role_color: '#D97706',
      hierarchy_level: 50,
      expires_at: null,
    },
    {
      webapp_id: 'app-case',
      app_code: 'CASE_PORTAL',
      name: 'ระบบรับเรื่องร้องเรียน',
      description: 'ติดตามและจัดการคำร้องเรียนประชาชนแบบเรียลไทม์',
      url: 'https://cases.example.go.th',
      icon: 'fa-clipboard-list',
      icon_url: 'https://cdn.example.go.th/logos/case-logo.png',
      color: '#00744B',
      status: 'ACTIVE',
      role_code: 'USER',
      role_name_th: 'เจ้าหน้าที่ปฏิบัติการ',
      role_color: '#0284C7',
      hierarchy_level: 10,
      expires_at: null,
    },
  ];

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    if (!window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: vi.fn().mockImplementation((query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      });
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders unique gradients (including icon_url cards), icons with app names, and updates top stage title + footer description & permission TAG on hover', async () => {
    vi.spyOn(ssoService, 'getMyApps').mockResolvedValue(MOCK_APPS);

    const prevUser = useAuthStore.getState().user;
    useAuthStore.setState({
      initialized: true,
      systemHasUsers: true,
      loading: false,
      user: {
        id: 'u-admin',
        personnel_id: 'p-admin',
        username: 'admin_bma',
        email: 'admin@bma.go.th',
        role: 'ADMIN',
        status: 'ACTIVE',
        must_change_credential: false,
        full_name: 'นายสมชาย แอดมิน',
        position_display: 'นักวิชาการคอมพิวเตอร์ชำนาญการ',
        photo_path: null,
        bureau_name: 'สำนักเทศกิจ',
        office_name: 'สำนักงานตรวจและบังคับการ',
        department_name: 'ฝ่ายเทคโนโลยีสารสนเทศ',
        division_name: null,
        admin_scope: {
          scope_level_no: 2,
          org_unit_id: 'org-1',
          org_unit_name: 'สำนักงานตรวจและบังคับการ',
        },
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
              { initialEntries: ['/main-app'] },
              React.createElement(
                ThemeProvider,
                null,
                React.createElement(SettingsProvider, null, React.createElement(MainAppPage))
              )
            )
          )
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const tileButtons = Array.from(
        container.querySelectorAll('button[data-tile-id]')
      ) as HTMLButtonElement[];
      expect(tileButtons.length).toBe(3); // Admin + 2 sub-webapps

      // 1) Every card has a unique non-empty gradient & --tile-glow (including icon_url card)
      const cardBackgrounds = tileButtons.map((btn) => btn.style.background);
      expect(cardBackgrounds.every((bg) => bg.includes('linear-gradient'))).toBe(true);
      expect(new Set(cardBackgrounds).size).toBe(3);
      for (const btn of tileButtons) {
        expect(btn.style.getPropertyValue('--tile-glow')).toBeTruthy();
      }

      // 2) Every card renders its icon alongside its app name
      expect(tileButtons[0].querySelector('i.fa-chart-line')).not.toBeNull();
      expect(tileButtons[0].textContent).toContain('แดชบอร์ดผู้ดูแลระบบ');

      expect(tileButtons[1].querySelector('i.fa-car')).not.toBeNull();
      expect(tileButtons[1].textContent).toContain('ระบบยานพาหนะ');

      // Card with uploaded icon_url renders framed logo (bg-white/95) AND its app name
      const logoImg = tileButtons[2].querySelector('img[alt="ระบบรับเรื่องร้องเรียน"]');
      expect(logoImg).not.toBeNull();
      expect(logoImg?.closest('div')?.className).toContain('bg-white/95');
      expect(tileButtons[2].textContent).toContain('ระบบรับเรื่องร้องเรียน');

      // 3) Top centered stage title starts with first tile (Admin Dashboard) and clamps to 1 line to prevent grid jump
      const stageTitle = container.querySelector('[data-testid="mainapp-stage-title"]') as HTMLElement;
      expect(stageTitle).not.toBeNull();
      expect(stageTitle.textContent).toContain('แดชบอร์ดผู้ดูแลระบบ');
      expect(stageTitle.querySelector('h1')?.className).toContain('line-clamp-1');

      const footerDesc = container.querySelector('[data-testid="mainapp-footer-description"]') as HTMLElement;
      const footerRoleTag = container.querySelector('[data-testid="mainapp-footer-role-tag"]') as HTMLElement;
      const footerIcon = container.querySelector('[data-testid="mainapp-footer-icon"]') as HTMLElement;
      expect(footerRoleTag.querySelector('i.fa-shield-halved')).not.toBeNull();
      expect(footerRoleTag.textContent).toContain('ADMIN');

      // 4) Hovering the 2nd card updates top stage title + footer description + permission TAG + synced footer icon gradient
      act(() => {
        tileButtons[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(stageTitle.textContent).toContain('ระบบยานพาหนะ');
      expect(footerDesc.textContent).toContain('บริหารจัดการรถยนต์ราชการและการต่อภาษีประจำปี');
      expect(footerRoleTag.textContent).toContain('ผู้ดูแลระบบยานพาหนะ');
      expect(footerIcon.style.background).toBe(tileButtons[1].style.background);

      // 5) Hovering the 3rd card (with icon_url) updates top stage title + footer description + permission TAG + synced footer icon gradient
      act(() => {
        tileButtons[2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(stageTitle.textContent).toContain('ระบบรับเรื่องร้องเรียน');
      expect(footerDesc.textContent).toContain('ติดตามและจัดการคำร้องเรียนประชาชนแบบเรียลไทม์');
      expect(footerRoleTag.textContent).toContain('เจ้าหน้าที่ปฏิบัติการ');
      expect(footerIcon.style.background).toBe(tileButtons[2].style.background);

      // 6) ArrowLeft navigates back to 2nd card and updates top stage title
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      });
      expect(stageTitle.textContent).toContain('ระบบยานพาหนะ');

      // 7) Focusing the 3rd card updates stage title and footer description + role TAG
      act(() => {
        tileButtons[2].focus();
      });
      expect(stageTitle.textContent).toContain('ระบบรับเรื่องร้องเรียน');
      expect(footerDesc.textContent).toContain('ติดตามและจัดการคำร้องเรียนประชาชนแบบเรียลไทม์');
      expect(footerRoleTag.textContent).toContain('เจ้าหน้าที่ปฏิบัติการ');

      // 8) Mobile right-aligned header utilities & smartphone/tablet responsive launcher grid classes
      const headerUtilities = container.querySelector(
        '[data-testid="mainapp-header-utilities"]'
      ) as HTMLElement;
      expect(headerUtilities).not.toBeNull();
      expect(headerUtilities.className).toContain('ml-auto');
      expect(headerUtilities.className).toContain('shrink-0');

      const tileGrid = container.querySelector('[data-testid="mainapp-tile-grid"]') as HTMLElement;
      expect(tileGrid).not.toBeNull();
      expect(tileGrid.className).toContain('grid-cols-3');
      expect(tileGrid.className).toContain('sm:grid-cols-3');
      expect(tileGrid.className).toContain('md:grid-cols-4');
      expect(tileGrid.className).toContain('lg:grid-cols-4');

      // 9) Mobile brand pill constrains width so Row 1 never wraps [Bell, Theme, Avatar] on 360px-375px phones
      const mobileBrand = container.querySelector('[data-testid="mainapp-mobile-brand"]') as HTMLElement;
      expect(mobileBrand).not.toBeNull();
      expect(mobileBrand.className).toContain('min-w-0');
      expect(mobileBrand.className).toContain('max-w-[calc(100%-178px)]');

      // 10) Mobile tile buttons prevent focus-ring clipping & double-transform, and labels scope dark-mode page ink to max-sm
      for (const btn of tileButtons) {
        expect(btn.className).toContain('max-sm:overflow-visible!');
        expect(btn.className).toContain('max-sm:transform-none!');
        const label = btn.querySelector('[data-testid="mainapp-tile-label"]') as HTMLElement;
        expect(label).not.toBeNull();
        const labelTokens = label.className.split(/\s+/);
        expect(labelTokens).toContain('max-sm:text-slate-800');
        expect(labelTokens).toContain('max-sm:dark:text-slate-100');
        // Unscoped dark:text-slate-100 would override sm:text-slate-900 on light-surface cards in Dark Mode
        expect(labelTokens).not.toContain('dark:text-slate-100');
      }
    } finally {
      useAuthStore.setState({ user: prevUser });
    }
  });

  it('applies sm:text-slate-900 without unscoped dark:text-slate-100 on light-surface COMMITE-APP tile', async () => {
    vi.spyOn(ssoService, 'getMyApps').mockResolvedValue([
      {
        ...MOCK_APPS[0],
        webapp_id: 'app-commite',
        app_code: 'COMMITE-APP',
        name: 'ระบบบริหารงานคณะกรรมการ',
      },
    ]);

    const prevUser = useAuthStore.getState().user;
    useAuthStore.setState({
      initialized: true,
      systemHasUsers: true,
      loading: false,
      user: {
        id: 'u-user',
        personnel_id: 'p-user',
        username: 'user_bma',
        email: 'user@bma.go.th',
        role: 'USER',
        status: 'ACTIVE',
        must_change_credential: false,
        full_name: 'นายทดสอบ สีส้ม',
        position_display: 'เจ้าหน้าที่',
        photo_path: null,
        bureau_name: 'สำนักเทศกิจ',
        office_name: null,
        department_name: null,
        division_name: null,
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
              { initialEntries: ['/main-app'] },
              React.createElement(
                ThemeProvider,
                null,
                React.createElement(SettingsProvider, null, React.createElement(MainAppPage))
              )
            )
          )
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const commiteBtn = container.querySelector('button[data-tile-id="app-commite"]') as HTMLButtonElement;
      expect(commiteBtn).not.toBeNull();
      expect(commiteBtn.getAttribute('data-surface-light')).toBe('true');

      const label = commiteBtn.querySelector('[data-testid="mainapp-tile-label"]') as HTMLElement;
      expect(label).not.toBeNull();
      const tokens = label.className.split(/\s+/);
      expect(tokens).toContain('sm:text-slate-900');
      expect(tokens).toContain('max-sm:dark:text-slate-100');
      expect(tokens).not.toContain('dark:text-slate-100');
    } finally {
      useAuthStore.setState({ user: prevUser });
    }
  });

  it('UnifiedNotificationBell uses fixed inset-x-3 top-16 on mobile and sm:absolute sm:right-0 sm:w-96 on desktop', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(UnifiedNotificationBell, { enabled: false, variant: 'pill' })
          )
        )
      );
    });

    const bellBtn = container.querySelector('button[aria-label="ศูนย์แจ้งเตือนรวม"]') as HTMLButtonElement;
    expect(bellBtn).not.toBeNull();

    act(() => {
      bellBtn.click();
    });

    const dialog = container.querySelector('[role="dialog"][aria-label="รายการแจ้งเตือนรวม"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.className).toContain('fixed');
    expect(dialog.className).toContain('inset-x-3');
    expect(dialog.className).toContain('top-16');
    expect(dialog.className).toContain('sm:absolute');
    expect(dialog.className).toContain('sm:right-0');
    expect(dialog.className).toContain('sm:w-96');
  });
});
