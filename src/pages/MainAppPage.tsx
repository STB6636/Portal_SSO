import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTheme } from '@/contexts/ThemeContext';
import { useSettings } from '@/contexts/SettingsContext';
import { useScopedPermissions } from '@/hooks/useScopedPermissions';
import { useSystemUpdateCheck } from '@/hooks/useSystemUpdateCheck';
import { usePendingResetRequests } from '@/hooks/usePendingResetRequests';
import { useAuthStore } from '@/stores/useAuthStore';
import { useUiStore } from '@/stores/useUiStore';
import { useConfirmStore } from '@/stores/useConfirmStore';
import { ssoService } from '@/services/ssoService';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';
import { confirmLogout } from '@/lib/confirmHelpers';
import { formatThaiDate } from '@/lib/thaiDate';
import { cleanDisplaySegment, formatOrgDisplay } from '@/lib/positionFormatter';
import { QUERY_KEYS } from '@/lib/queryClient';
import {
  DEFAULT_TILE_PALETTE,
  resolveTilePalettes,
  type TileMotifVariant,
} from '@/lib/mainAppPalette';
import { DriveImage } from '@/components/common/DriveImage';
import { UnifiedNotificationBell } from '@/components/common/UnifiedNotificationBell';
import { MyProfileModal } from '@/components/profile/MyProfileModal';
import { SecuritySettingsModal } from '@/components/profile/SecuritySettingsModal';
import { SystemUpdateModal, sanitizeImageUrl } from '@/components/layout/SystemUpdateModal';
import type { MyAppLaunchCard } from '@/types/domain.types';

type MainAppTile =
  | {
      kind: 'admin';
      id: '__ADMIN_DASHBOARD__';
      code: 'ADMIN_DASHBOARD';
      name: string;
      description: string;
      icon: string;
      iconUrl?: string;
      accent: string;
      roleLabel: string;
      roleColor: string;
      status: 'ACTIVE';
      pendingCount: number;
    }
  | {
      kind: 'webapp';
      id: string;
      code: string;
      name: string;
      description: string;
      icon: string;
      iconUrl?: string;
      accent: string;
      roleLabel: string;
      roleColor: string;
      status: MyAppLaunchCard['status'];
      expiresAt?: string | null;
      raw: MyAppLaunchCard;
    };

interface RippleState {
  tileId: string;
  x: number;
  y: number;
  key: number;
}

function formatBangkokTime(now: Date): string {
  try {
    return new Intl.DateTimeFormat('th-TH', {
      timeZone: 'Asia/Bangkok',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  } catch {
    return '';
  }
}

function TileMotifOverlay({
  variant,
  accent,
  isLightSurface,
  className = '',
}: {
  variant: TileMotifVariant;
  accent: string;
  isLightSurface: boolean;
  className?: string;
}) {
  const secondaryFill = isLightSurface ? '#111827' : '#FFFFFF';
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 200 120"
      preserveAspectRatio="xMaxYMax slice"
      className={`pointer-events-none select-none absolute inset-0 w-full h-full ${className}`}
    >
      {variant === 'kanok' && (
        <g>
          <path
            d="M138 120 C142 84, 166 56, 200 32 L200 120 Z"
            fill={accent}
            fillOpacity={isLightSurface ? '0.24' : '0.20'}
          />
          <path
            d="M160 120 C166 96, 180 76, 200 62 L200 120 Z"
            fill={secondaryFill}
            fillOpacity={isLightSurface ? '0.10' : '0.14'}
          />
          <circle
            cx="154"
            cy="30"
            r="14"
            fill={secondaryFill}
            fillOpacity={isLightSurface ? '0.07' : '0.09'}
          />
        </g>
      )}
      {variant === 'lotus' && (
        <g>
          <path
            d="M126 120 Q158 58 200 44 L200 120 Z"
            fill={accent}
            fillOpacity={isLightSurface ? '0.22' : '0.22'}
          />
          <path
            d="M152 120 Q174 78 200 72 L200 120 Z"
            fill={secondaryFill}
            fillOpacity={isLightSurface ? '0.10' : '0.14'}
          />
          <polygon
            points="178,18 188,24 188,36 178,42 168,36 168,24"
            fill={accent}
            fillOpacity={isLightSurface ? '0.20' : '0.18'}
          />
        </g>
      )}
      {variant === 'arch' && (
        <g>
          <path
            d="M128 120 C134 72, 168 42, 200 42 L200 120 Z"
            fill={accent}
            fillOpacity={isLightSurface ? '0.22' : '0.20'}
          />
          <path
            d="M150 120 C156 88, 178 68, 200 68 L200 120 Z"
            fill={secondaryFill}
            fillOpacity={isLightSurface ? '0.10' : '0.14'}
          />
          <circle
            cx="182"
            cy="24"
            r="10"
            fill={secondaryFill}
            fillOpacity={isLightSurface ? '0.08' : '0.10'}
          />
        </g>
      )}
      {variant === 'petal' && (
        <g>
          <path
            d="M132 120 C146 78, 174 52, 200 26 L200 120 Z"
            fill={accent}
            fillOpacity={isLightSurface ? '0.26' : '0.20'}
          />
          <path
            d="M158 120 C168 92, 184 74, 200 58 L200 120 Z"
            fill={secondaryFill}
            fillOpacity={isLightSurface ? '0.10' : '0.14'}
          />
          <circle
            cx="144"
            cy="26"
            r="9"
            fill={accent}
            fillOpacity={isLightSurface ? '0.22' : '0.18'}
          />
        </g>
      )}
    </svg>
  );
}

function GiantSwingBackdrop({ isDark }: { isDark: boolean }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none fixed inset-0 z-0 flex items-center justify-center overflow-hidden"
    >
      <svg
        viewBox="0 0 1440 820"
        preserveAspectRatio="xMidYMid slice"
        className="w-full h-full max-w-[1680px]"
        role="presentation"
      >
        <defs>
          <radialGradient id="bmaPastelSun" cx="50%" cy="46%" r="34%">
            <stop offset="0%" stopColor={isDark ? '#34D399' : '#FFFBEB'} stopOpacity={isDark ? '0.18' : '0.88'} />
            <stop offset="55%" stopColor={isDark ? '#10B981' : '#FDE68A'} stopOpacity={isDark ? '0.07' : '0.26'} />
            <stop offset="100%" stopColor={isDark ? '#0D1F1C' : '#E4F6EE'} stopOpacity="0" />
          </radialGradient>
          <linearGradient id="giantSwingRed" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={isDark ? '#E87979' : '#E06D6D'} />
            <stop offset="100%" stopColor={isDark ? '#C85656' : '#D95F5F'} />
          </linearGradient>
          <linearGradient id="giantSwingRedShade" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={isDark ? '#B94A4A' : '#C94F4F'} />
            <stop offset="100%" stopColor={isDark ? '#E06D6D' : '#E57A7A'} />
          </linearGradient>
          <linearGradient id="pastelHillBack" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={isDark ? '#173A32' : '#BCE8D5'} stopOpacity={isDark ? '0.75' : '0.85'} />
            <stop offset="100%" stopColor={isDark ? '#0F2722' : '#D9F3E7'} stopOpacity="0.95" />
          </linearGradient>
          <linearGradient id="pastelHillFront" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={isDark ? '#1D473D' : '#A6DFC6'} stopOpacity={isDark ? '0.7' : '0.78'} />
            <stop offset="100%" stopColor={isDark ? '#102924' : '#CEEFE0'} stopOpacity="0.96" />
          </linearGradient>
        </defs>

        {/* Soft Pastel Sun Halo */}
        <circle cx="720" cy="340" r="280" fill="url(#bmaPastelSun)" />

        {/* Soft Pastel Clouds */}
        <g fill={isDark ? '#A7F3D0' : '#FFFFFF'} fillOpacity={isDark ? '0.09' : '0.72'}>
          <path d="M180 215h148c19 0 34-14 34-31 0-16-13-29-29-31-5-22-25-38-49-38-18 0-34 9-43 23-5-2-11-4-17-4-21 0-38 16-40 36-15 2-26 14-26 28 0 10 9 17 22 17z" />
          <path d="M1070 198h168c20 0 36-15 36-33 0-17-14-31-31-33-6-24-28-41-54-41-20 0-38 10-48 25-6-3-12-4-19-4-23 0-42 17-44 39-16 2-29 15-29 30 0 10 9 17 21 17z" />
          <path d="M360 328h104c13 0 23-10 23-21 0-11-9-20-20-21-4-15-17-26-34-26-12 0-24 6-30 16-4-2-8-3-12-3-15 0-27 11-28 25-10 1-18 9-18 19 0 6 6 11 15 11z" />
          <path d="M980 315h112c14 0 25-10 25-22 0-12-9-21-21-22-4-16-19-28-37-28-14 0-26 7-33 17-4-2-8-3-13-3-16 0-29 12-30 27-11 1-19 10-19 20 0 6 6 11 16 11z" />
        </g>

        {/* Distant BMA Architectural Silhouette (Wat Suthat Gable & Temple Roofs) */}
        <g fill={isDark ? '#1A4037' : '#B5E4D0'} fillOpacity={isDark ? '0.68' : '0.78'}>
          {/* Left temple roof tiers */}
          <path d="M260 555 L345 485 L430 555 Z" />
          <path d="M285 520 L345 468 L405 520 Z" />
          <rect x="305" y="555" width="80" height="55" rx="4" />
          {/* Right temple spire & roof */}
          <path d="M1010 560 L1095 492 L1180 560 Z" />
          <path d="M1038 524 L1095 474 L1152 524 Z" />
          <rect x="1055" y="560" width="80" height="55" rx="4" />
          {/* Subtle central skyline behind Giant Swing */}
          <path d="M470 590 Q590 540 720 558 Q850 540 970 590 L970 640 L470 640 Z" />
        </g>

        {/* Soft Rolling Mint Park Hills */}
        <path
          d="M0 615 Q260 555 540 595 T1080 585 Q1280 565 1440 605 L1440 820 L0 820 Z"
          fill="url(#pastelHillBack)"
        />
        <path
          d="M0 665 Q360 610 720 645 T1440 640 L1440 820 L0 820 Z"
          fill="url(#pastelHillFront)"
        />

        {/* Bangkok Giant Swing (เสาชิงช้า กทม.) — Centered Pastel Coral-Red Landmark */}
        <g transform="translate(720, 412)">
          {/* Raised White Stone Plinth / Base Platform */}
          <rect
            x="-178"
            y="188"
            width="356"
            height="18"
            rx="9"
            fill={isDark ? '#234C42' : '#FFFFFF'}
            fillOpacity={isDark ? '0.85' : '0.9'}
          />
          <rect
            x="-150"
            y="174"
            width="300"
            height="16"
            rx="6"
            fill={isDark ? '#2D5E52' : '#F0FDF4'}
            fillOpacity="0.92"
          />

          {/* Side Buttress Pillars (เสาตะเกียบซ้าย-ขวา) */}
          <path
            d="M-128 176 L-106 -52 L-92 -52 L-108 176 Z"
            fill="url(#giantSwingRedShade)"
            opacity="0.9"
          />
          <path
            d="M128 176 L106 -52 L92 -52 L108 176 Z"
            fill="url(#giantSwingRedShade)"
            opacity="0.9"
          />
          {/* Small decorative caps on side buttresses */}
          <ellipse cx="-99" cy="-54" rx="10" ry="5" fill={isDark ? '#F39A9A' : '#E87E7E'} />
          <ellipse cx="99" cy="-54" rx="10" ry="5" fill={isDark ? '#F39A9A' : '#E87E7E'} />

          {/* Main Left & Right Teak Pillars (เสาหลักคู่ เสาชิงช้า) */}
          <path
            d="M-98 176 L-64 -202 L-40 -202 L-66 176 Z"
            fill="url(#giantSwingRed)"
          />
          <path
            d="M98 176 L64 -202 L40 -202 L66 176 Z"
            fill="url(#giantSwingRed)"
          />

          {/* Subtle Highlight Edges on Main Pillars */}
          <path
            d="M-90 172 L-59 -198 L-52 -198 L-80 172 Z"
            fill="#FFFFFF"
            fillOpacity={isDark ? '0.12' : '0.22'}
          />
          <path
            d="M60 -198 L53 -198 L81 172 L88 172 Z"
            fill="#FFFFFF"
            fillOpacity={isDark ? '0.09' : '0.18'}
          />

          {/* Lower Carved Crossbeam (คานล่าง) */}
          <rect x="-80" y="-154" width="160" height="16" rx="5" fill="url(#giantSwingRed)" />
          {/* Decorative lattice bars between upper & lower crossbeams */}
          <g fill={isDark ? '#F3A6A6' : '#F4B4B4'} fillOpacity="0.65">
            <rect x="-46" y="-194" width="6" height="40" rx="2" />
            <rect x="-24" y="-194" width="6" height="40" rx="2" />
            <rect x="-3" y="-194" width="6" height="40" rx="2" />
            <rect x="18" y="-194" width="6" height="40" rx="2" />
            <rect x="40" y="-194" width="6" height="40" rx="2" />
          </g>

          {/* Upper Carved Crossbeam & Ornate Pediment (กระจังและคานบน) */}
          <rect x="-88" y="-204" width="176" height="18" rx="6" fill="url(#giantSwingRed)" />
          {/* Ornate Thai Kra-chang Crest along top beam */}
          <path
            d="M-84 -204 L-72 -224 L-58 -204 L-44 -228 L-28 -204 L-12 -234 L0 -244 L12 -234 L28 -204 L44 -228 L58 -204 L72 -224 L84 -204 Z"
            fill="url(#giantSwingRed)"
          />
          {/* Subtle gold accent dot at apex */}
          <circle cx="0" cy="-222" r="5" fill={isDark ? '#FCD34D' : '#FDE68A'} fillOpacity="0.85" />

          {/* Cross-braces connecting side buttresses to main pillars */}
          <rect x="-112" y="18" width="38" height="10" rx="4" fill="url(#giantSwingRedShade)" />
          <rect x="74" y="18" width="38" height="10" rx="4" fill="url(#giantSwingRedShade)" />
          <rect x="-120" y="96" width="42" height="11" rx="4" fill="url(#giantSwingRedShade)" />
          <rect x="78" y="96" width="42" height="11" rx="4" fill="url(#giantSwingRedShade)" />

          {/* Stone base collars around pillar feet */}
          <rect x="-132" y="160" width="76" height="16" rx="4" fill={isDark ? '#356B5E' : '#F8FAFC'} />
          <rect x="56" y="160" width="76" height="16" rx="4" fill={isDark ? '#356B5E' : '#F8FAFC'} />
        </g>
      </svg>
    </div>
  );
}

export default function MainAppPage() {
  const navigate = useNavigate();
  const { user, isSuperAdmin, isAdminOrAbove, scopeLabel } = useScopedPermissions();
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const { settings } = useSettings();
  const { isDark, toggleTheme } = useTheme();
  const showToast = useUiStore((s) => s.showToast);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [myProfileOpen, setMyProfileOpen] = useState(false);
  const [securitySettingsOpen, setSecuritySettingsOpen] = useState(false);
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const [ripple, setRipple] = useState<RippleState | null>(null);
  const [now, setNow] = useState(() => new Date());

  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const avatarMenuRef = useRef<HTMLDivElement | null>(null);

  // Preserve System Announcements & Release Notes popup outside AdminShell
  const { versionInfo, showUpdateModal, dismissModal } = useSystemUpdateCheck(settings);

  useEffect(() => {
    document.title = `MainApp — ${settings.bureau_name || 'Portal SSO'}`;
  }, [settings.bureau_name]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  // Close avatar dropdown on outside click or Escape
  useEffect(() => {
    if (!avatarMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (avatarMenuRef.current && !avatarMenuRef.current.contains(e.target as Node)) {
        setAvatarMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAvatarMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [avatarMenuOpen]);

  const { data: apps = [], isLoading } = useQuery({
    queryKey: QUERY_KEYS.myApps,
    queryFn: () => ssoService.getMyApps(),
  });

  const { count: pendingResetCount } = usePendingResetRequests({
    enabled: Boolean(user && isAdminOrAbove && isSupabaseConfigured),
  });

  // Built-in "แดชบอร์ดผู้ดูแลระบบ" card strictly for ADMIN / SUPERADMIN (ZERO DOM for USER)
  const tiles = useMemo<MainAppTile[]>(() => {
    const list: MainAppTile[] = [];

    if (isAdminOrAbove) {
      list.push({
        kind: 'admin',
        id: '__ADMIN_DASHBOARD__',
        code: 'ADMIN_DASHBOARD',
        name: 'แดชบอร์ดผู้ดูแลระบบ',
        description: isSuperAdmin
          ? 'ศูนย์บริหารจัดการทะเบียนบุคลากร บัญชีผู้ใช้ เว็บแอปย่อย แค็ตตาล็อก API และการตั้งค่าระบบกลางทั้งหมด'
          : `ศูนย์บริหารจัดการทะเบียนบุคลากร บัญชีผู้ใช้ คำขอรีเซ็ตรหัส และสิทธิ์เข้าถึงเว็บแอปย่อย (${scopeLabel})`,
        icon: 'fa-chart-line',
        accent: '#00744B',
        roleLabel: isSuperAdmin ? 'SUPERADMIN' : 'ADMIN',
        roleColor: isSuperAdmin ? '#BE123C' : '#D97706',
        status: 'ACTIVE',
        pendingCount: pendingResetCount,
      });
    }

    for (const app of apps) {
      list.push({
        kind: 'webapp',
        id: app.webapp_id,
        code: app.app_code,
        name: app.name,
        description: app.description || 'เว็บแอปพลิเคชันในระบบ Portal SSO',
        icon: app.icon || 'fa-window-maximize',
        iconUrl: sanitizeImageUrl(app.icon_url),
        accent: app.color || '#0284C7',
        roleLabel:
          (app.role_code || '').toUpperCase() === 'ADMIN' && app.scope_org_unit_name
            ? `${app.role_name_th} · ${app.scope_org_unit_name}`
            : app.role_name_th,
        roleColor: app.role_color || app.color || '#00744B',
        status: app.status,
        expiresAt: app.expires_at,
        raw: app,
      });
    }

    return list;
  }, [apps, isAdminOrAbove, isSuperAdmin, pendingResetCount, scopeLabel]);

  useEffect(() => {
    if (focusedIndex >= tiles.length) {
      setFocusedIndex(0);
    }
  }, [focusedIndex, tiles.length]);

  const focusAndScrollTile = (idx: number) => {
    const node = tileRefs.current[idx];
    if (node) {
      if (typeof node.focus === 'function') {
        node.focus({ preventScroll: true });
      }
      if (typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      }
    }
  };

  const handleActivateTile = async (
    tile: MainAppTile,
    clickEvent?: React.MouseEvent<HTMLButtonElement>
  ) => {
    if (launchingId) return;

    if (clickEvent) {
      const rect = clickEvent.currentTarget.getBoundingClientRect();
      setRipple({
        tileId: tile.id,
        x: clickEvent.clientX - rect.left,
        y: clickEvent.clientY - rect.top,
        key: Date.now(),
      });
    }

    if (tile.kind === 'admin') {
      navigate('/dashboard');
      return;
    }

    if (tile.status === 'MAINTENANCE') {
      showToast(`ระบบ "${tile.name}" อยู่ระหว่างปิดปรับปรุงชั่วคราว`, 'warning');
      return;
    }

    setLaunchingId(tile.id);
    try {
      const { redirect_url } = await ssoService.generateSsoLaunchUrl(tile.id);
      window.open(redirect_url, '_blank', 'noopener,noreferrer');
      showToast(`เปิดระบบ "${tile.name}" ผ่าน SSO สำเร็จ`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ไม่สามารถสร้างลิงก์ SSO ได้', 'error');
    } finally {
      setLaunchingId(null);
    }
  };

  // 4-Way Keyboard Navigation (ArrowLeft / ArrowRight / ArrowUp -4 / ArrowDown +4 / Home / Enter)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        myProfileOpen ||
        securitySettingsOpen ||
        showUpdateModal ||
        avatarMenuOpen ||
        useConfirmStore.getState().current ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
        return;
      }
      if (tiles.length === 0) return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const nextIdx = (focusedIndex + 1) % tiles.length;
        setFocusedIndex(nextIdx);
        focusAndScrollTile(nextIdx);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const nextIdx = (focusedIndex - 1 + tiles.length) % tiles.length;
        setFocusedIndex(nextIdx);
        focusAndScrollTile(nextIdx);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = Math.min(tiles.length - 1, focusedIndex + 4);
        setFocusedIndex(nextIdx);
        focusAndScrollTile(nextIdx);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const nextIdx = Math.max(0, focusedIndex - 4);
        setFocusedIndex(nextIdx);
        focusAndScrollTile(nextIdx);
      } else if (e.key === 'Home') {
        e.preventDefault();
        setFocusedIndex(0);
        focusAndScrollTile(0);
      } else if (e.key === 'Enter' && activeTag !== 'button') {
        e.preventDefault();
        const currentTile = tiles[focusedIndex];
        if (currentTile) void handleActivateTile(currentTile);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tiles, focusedIndex, launchingId, myProfileOpen, securitySettingsOpen, showUpdateModal, avatarMenuOpen]);

  const handleLogout = async () => {
    setAvatarMenuOpen(false);
    const ok = await confirmLogout({
      fullName: user?.full_name,
      username: user?.username,
      role: user?.role,
      bureauName: settings.bureau_name,
    });
    if (!ok) return;
    await supabase.auth.signOut().catch(() => {});
    clearAuth();
    showToast('ออกจากระบบเรียบร้อยแล้ว', 'info');
    navigate('/login', { replace: true });
  };

  const timeStr = formatBangkokTime(now);
  const thaiDateStr = formatThaiDate(now, 'short');
  const avatarUrl = sanitizeImageUrl(user?.photo_path);
  const displayName = (user?.full_name || user?.username || 'ผู้ใช้งาน').trim();
  const usernameBadge =
    user?.username && user.username.trim() !== '' && user.username.trim() !== displayName
      ? user.username.trim()
      : '';
  const initials = displayName.slice(0, 2);
  const positionText = cleanDisplaySegment(user?.position_display);
  const orgText =
    formatOrgDisplay({
      officeName: user?.office_name,
      departmentName: user?.department_name,
      divisionName: user?.division_name,
    }).full || cleanDisplaySegment(user?.bureau_name);
  const activeTile = tiles[focusedIndex] ?? tiles[0] ?? null;
  const tilePalettes = useMemo(() => resolveTilePalettes(tiles), [tiles]);
  const activePalette = activeTile
    ? (tilePalettes[activeTile.id] ?? DEFAULT_TILE_PALETTE)
    : DEFAULT_TILE_PALETTE;

  return (
    <div className="mainapp-pastel-canvas min-h-dvh flex flex-col justify-between relative overflow-x-hidden select-none">
      {/* Centered Bangkok Giant Swing (เสาชิงช้า กทม.) Pastel Illustration Backdrop */}
      <GiantSwingBackdrop isDark={isDark} />

      {/* Top Floating Pills Header */}
      <header className="relative z-30 w-full px-3.5 sm:px-8 pt-4 sm:pt-7 flex flex-wrap sm:flex-nowrap items-center sm:items-start justify-between gap-2.5 sm:gap-3">
        {/* Mobile-only compact brand pill on Row 1 left so [Bell, Theme, Avatar] stays right-aligned without wrapping */}
        <div
          data-testid="mainapp-mobile-brand"
          className="sm:hidden order-1 min-w-0 max-w-[calc(100%-178px)] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-white/85 dark:bg-slate-900/80 backdrop-blur-md border border-white/90 dark:border-emerald-800/60 shadow-xs text-xs font-extrabold text-[#006B43] dark:text-emerald-300"
        >
          <span className="w-2 h-2 rounded-full bg-[#006B43] dark:bg-emerald-400 shrink-0" />
          <span className="truncate">{settings.bureau_name || 'Portal SSO'}</span>
        </div>

        {/* Top-Left Floating Pill: เวลา | ชื่อบัญชีผู้ใช้ | ตำแหน่ง | สังกัด (ALL 4 fields complete, NO truncation/hiding) */}
        <div className="order-3 sm:order-1 w-full sm:w-auto bg-white/85 dark:bg-slate-900/80 backdrop-blur-md rounded-2xl sm:rounded-3xl border border-white/90 dark:border-emerald-800/60 shadow-sm px-3.5 sm:px-5 py-2 sm:py-2.5 flex flex-wrap items-center gap-x-2.5 sm:gap-x-3 gap-y-1 sm:gap-y-1.5 min-w-0">
          {timeStr && (
            <div className="flex flex-wrap items-baseline gap-1.5 shrink-0">
              <span className="font-mono font-black text-base sm:text-xl text-slate-800 dark:text-white leading-none tracking-tight">
                {timeStr}
              </span>
              {thaiDateStr && (
                <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-emerald-200/80">
                  {thaiDateStr}
                </span>
              )}
            </div>
          )}

          <span className="h-4 w-px bg-slate-300/80 dark:bg-emerald-700/70 shrink-0" />

          <div className="flex flex-wrap items-center gap-x-2 sm:gap-x-2.5 gap-y-1 text-[11px] sm:text-[13px] leading-snug">
            <span className="inline-flex flex-wrap items-center gap-1.5 font-extrabold text-[#005C3B] dark:text-emerald-300">
              <span>{displayName}</span>
              {usernameBadge && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-100/90 dark:bg-emerald-950/70 text-[10px] sm:text-[11px] font-mono font-bold text-[#005C3B] dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/60">
                  @{usernameBadge}
                </span>
              )}
            </span>

            {positionText && (
              <>
                <span className="text-slate-300 dark:text-slate-600">|</span>
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {positionText}
                </span>
              </>
            )}

            {orgText && (
              <>
                <span className="text-slate-300 dark:text-slate-600">|</span>
                <span className="font-medium text-slate-600 dark:text-emerald-200/85">
                  {orgText}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Top-Right Pills: ALWAYS pinned to right edge (ml-auto shrink-0) on mobile, tablet & desktop */}
        <div
          data-testid="mainapp-header-utilities"
          className="order-2 sm:order-2 ml-auto flex items-center gap-1.5 sm:gap-2 shrink-0"
        >
          <UnifiedNotificationBell
            variant="pill"
            enabled={Boolean(user && isSupabaseConfigured)}
          />

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดถนอมสายตา'}
            title={isDark ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดถนอมสายตา'}
            className="w-11 h-11 rounded-full bg-white/80 dark:bg-slate-900/75 hover:bg-white dark:hover:bg-slate-800/90 backdrop-blur-md border border-white/90 dark:border-emerald-800/60 shadow-sm text-amber-500 dark:text-amber-300 flex items-center justify-center transition"
          >
            <i className={`fa-solid ${isDark ? 'fa-sun' : 'fa-moon'} text-sm`} />
          </button>

          <div ref={avatarMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setAvatarMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={avatarMenuOpen}
              aria-label="เมนูบัญชีผู้ใช้"
              className="h-11 pl-1.5 pr-3 rounded-full bg-white/80 dark:bg-slate-900/75 hover:bg-white dark:hover:bg-slate-800/90 backdrop-blur-md border border-white/90 dark:border-emerald-800/60 shadow-sm flex items-center gap-2 transition"
            >
              {avatarUrl ? (
                <DriveImage
                  src={avatarUrl}
                  alt={displayName}
                  category="image"
                  className="w-8 h-8 rounded-full object-cover border border-emerald-400/60 bg-white shrink-0"
                  fallback={
                    <span className="w-8 h-8 rounded-full bg-gradient-to-br from-[#00744B] to-[#00A368] text-white font-extrabold text-xs flex items-center justify-center shrink-0">
                      {initials}
                    </span>
                  }
                />
              ) : (
                <span className="w-8 h-8 rounded-full bg-gradient-to-br from-[#00744B] to-[#00A368] text-white font-extrabold text-xs flex items-center justify-center shrink-0">
                  {initials}
                </span>
              )}
              <i
                className={`fa-solid fa-chevron-down text-[10px] text-slate-500 dark:text-emerald-200 transition-transform ${
                  avatarMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {avatarMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-2 w-60 rounded-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200/80 dark:border-emerald-800/70 shadow-xl py-2 z-50"
              >
                <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800">
                  <p className="text-xs font-extrabold text-slate-800 dark:text-white break-words">
                    {displayName}
                  </p>
                  {positionText && (
                    <p className="text-[11px] font-semibold text-[#00744B] dark:text-emerald-400 break-words mt-0.5">
                      {positionText}
                    </p>
                  )}
                  {orgText && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                      {orgText}
                    </p>
                  )}
                </div>

                <div className="p-1.5 space-y-0.5">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAvatarMenuOpen(false);
                      setMyProfileOpen(true);
                    }}
                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 hover:text-[#00744B] dark:hover:text-emerald-300 flex items-center gap-2.5 transition"
                  >
                    <i className="fa-solid fa-id-card w-4 text-center text-[#00744B] dark:text-emerald-400" />
                    <span>โปรไฟล์ของฉัน</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAvatarMenuOpen(false);
                      setSecuritySettingsOpen(true);
                    }}
                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 hover:text-[#00744B] dark:hover:text-emerald-300 flex items-center gap-2.5 transition"
                  >
                    <i className="fa-solid fa-shield-halved w-4 text-center text-[#00744B] dark:text-emerald-400" />
                    <span>ตั้งค่าความปลอดภัย</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-2.5 transition"
                  >
                    <i className="fa-solid fa-right-from-bracket w-4 text-center" />
                    <span>ออกจากระบบ</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Vertically Centered Body (Zone 2/4) — Smartphone Launcher (<sm), Compact Cards (sm..md), Rich 4-Col Grid (lg+) */}
      <main className="relative z-20 flex-1 flex flex-col justify-center w-full max-w-[1280px] mx-auto px-3.5 sm:px-8 py-4 sm:py-6">
        {isLoading ? (
          <div className="grid grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-x-3 gap-y-4 sm:gap-3.5 lg:gap-5 w-full justify-items-stretch">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="flex flex-col items-center gap-2 sm:block">
                <div className="size-14 rounded-2xl sm:w-full sm:h-24 lg:h-32 sm:rounded-2xl lg:rounded-3xl bg-white/65 dark:bg-slate-800/60 border border-white/80 animate-pulse" />
                <div className="sm:hidden h-3 w-16 rounded-full bg-white/65 dark:bg-slate-800/60 animate-pulse" />
              </div>
            ))}
          </div>
        ) : tiles.length === 0 ? (
          <div className="max-w-md rounded-3xl bg-white/85 dark:bg-slate-900/80 backdrop-blur-md border border-white/90 dark:border-emerald-800/60 p-6 shadow-sm space-y-2">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-100 dark:bg-emerald-950/70 text-[#00744B] dark:text-emerald-300 flex items-center justify-center text-lg shrink-0">
                <i className="fa-solid fa-box-open" />
              </div>
              <div>
                <h2 className="font-extrabold text-sm text-slate-800 dark:text-white">
                  ยังไม่มีเว็บแอปย่อยที่ได้รับอนุญาต
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  กรุณาติดต่อผู้ดูแลระบบประจำสังกัดเพื่อขอเปิดสิทธิ์เข้าใช้งาน
                </p>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Top Centered Large Active App Name ABOVE the Card Grid (fixed-height, zero layout shift) */}
            {activeTile && (
              <div
                data-testid="mainapp-stage-title"
                aria-live="polite"
                className="min-h-[56px] sm:min-h-[64px] mb-5 sm:mb-6 flex flex-col items-center justify-center text-center px-2"
              >
                <h1
                  title={activeTile.name}
                  className="max-w-full line-clamp-1 text-xl sm:text-3xl font-black text-center tracking-tight text-slate-800 dark:text-white transition-all duration-200 leading-tight drop-shadow-xs"
                >
                  {activeTile.name}
                </h1>
                <span
                  aria-hidden="true"
                  className="mt-2 h-1 w-16 sm:w-24 rounded-full transition-colors duration-200"
                  style={{ backgroundColor: activePalette.accent }}
                />
              </div>
            )}

            <div
              data-testid="mainapp-tile-grid"
              className="grid grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-x-3 gap-y-4 sm:gap-3.5 lg:gap-5 w-full justify-items-stretch"
            >
              {tiles.map((tile, idx) => {
                const isFocused = idx === focusedIndex;
                const isLaunching = launchingId === tile.id;
                const isMaint = tile.status === 'MAINTENANCE';
                const palette = tilePalettes[tile.id] ?? DEFAULT_TILE_PALETTE;
                const surfaceTextClass = palette.isLightSurface
                  ? 'sm:text-slate-900'
                  : 'sm:text-white';
                const surfaceRolePillClass = palette.isLightSurface
                  ? 'sm:bg-slate-900/15 sm:text-slate-900'
                  : 'sm:bg-black/20 sm:text-white/95';
                const surfaceIconGlassClass = palette.isLightSurface
                  ? 'sm:bg-slate-900/12! sm:border-slate-900/15'
                  : 'sm:bg-white/20! sm:border-white/30';
                const iconGlyphColorClass = palette.isLightSurface
                  ? 'text-slate-900'
                  : 'text-white';

                return (
                  <button
                    key={tile.id}
                    ref={(el) => {
                      tileRefs.current[idx] = el;
                    }}
                    type="button"
                    data-tile-id={tile.id}
                    data-surface-light={palette.isLightSurface ? 'true' : 'false'}
                    onMouseEnter={() => setFocusedIndex(idx)}
                    onFocus={() => setFocusedIndex(idx)}
                    onClick={(e) => {
                      setFocusedIndex(idx);
                      void handleActivateTile(tile, e);
                    }}
                    disabled={isLaunching}
                    style={
                      {
                        background: palette.gradient,
                        '--tile-glow': palette.glow,
                      } as React.CSSProperties
                    }
                    className={`mainapp-tile-card group relative w-full max-sm:bg-none! max-sm:bg-transparent! max-sm:border-transparent! max-sm:shadow-none! max-sm:overflow-visible! max-sm:transform-none! max-sm:pt-2 max-sm:px-1 max-sm:pb-1 max-sm:min-h-0 flex flex-col items-center justify-start text-center gap-1.5 sm:flex-row sm:items-center sm:text-left sm:min-h-[88px] lg:min-h-[124px] sm:rounded-2xl lg:rounded-3xl sm:px-3 sm:py-3 lg:px-4 lg:py-4 sm:gap-2.5 lg:gap-3.5 focus:outline-none border-2 ${surfaceTextClass} ${
                      isFocused
                        ? 'is-focused sm:border-white sm:dark:border-white/95'
                        : 'sm:border-white/55 sm:dark:border-white/20 sm:opacity-95'
                    } ${isMaint ? 'opacity-65 grayscale-[25%]' : ''}`}
                  >
                    {/* Subtle BMA Thai-Motif Geometric Overlay on Tablet & Desktop cards */}
                    <TileMotifOverlay
                      variant={palette.motifVariant}
                      accent={palette.accent}
                      isLightSurface={palette.isLightSurface}
                      className="hidden sm:block"
                    />

                    {/* Click Ripple (Tablet & Desktop cards only; mobile uses overflow-visible for focus ring) */}
                    {ripple && ripple.tileId === tile.id && (
                      <span
                        key={ripple.key}
                        onAnimationEnd={() => setRipple(null)}
                        className="mainapp-click-ripple hidden sm:block"
                        style={{ left: ripple.x, top: ripple.y }}
                      />
                    )}

                    {/* Top-Right Status / Pending Pill */}
                    {tile.kind === 'admin' && tile.pendingCount > 0 ? (
                      <span className="absolute top-0.5 right-2 sm:top-2 sm:right-2.5 lg:top-2.5 lg:right-3 z-20 min-w-[20px] h-5 px-1.5 rounded-full bg-rose-500 text-white text-[10px] font-black flex items-center justify-center shadow">
                        {tile.pendingCount > 99 ? '99+' : tile.pendingCount}
                      </span>
                    ) : isMaint ? (
                      <span className="absolute top-0.5 right-1 sm:top-2 sm:right-2.5 lg:top-2.5 lg:right-3 z-20 px-1.5 sm:px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-black bg-amber-300 text-slate-950 shadow-xs">
                        ปิดปรับปรุง
                      </span>
                    ) : null}

                    {/* Icon / Uploaded App Logo — Smartphone 56px tile on <sm, compact 40px on sm..md, rich 56px on lg+ */}
                    <div
                      style={{ background: palette.gradient }}
                      className={`relative z-10 size-14 sm:size-10 lg:size-14 flex items-center justify-center shrink-0 overflow-hidden transition-transform duration-200 ${
                        tile.iconUrl
                          ? 'rounded-2xl sm:rounded-xl p-1.5 sm:p-0 sm:bg-none! sm:bg-transparent! shadow-md sm:shadow-none'
                          : `rounded-2xl sm:rounded-xl lg:rounded-2xl shadow-md sm:shadow-none sm:bg-none! sm:backdrop-blur-xs border border-white/40 ${surfaceIconGlassClass}`
                      } ${
                        isFocused
                          ? 'max-sm:ring-2 max-sm:ring-offset-2 max-sm:ring-[#006B43] max-sm:dark:ring-emerald-400 max-sm:ring-offset-[#E4F6EE] max-sm:dark:ring-offset-[#0F2320] max-sm:scale-105'
                          : ''
                      }`}
                    >
                      {/* Mobile-only Image-2 graphic sheen inside the 56px smartphone icon tile */}
                      <TileMotifOverlay
                        variant={palette.motifVariant}
                        accent={palette.accent}
                        isLightSurface={palette.isLightSurface}
                        className="sm:hidden"
                      />

                      {isLaunching ? (
                        <i
                          className={`fa-solid fa-spinner fa-spin relative z-10 text-xl sm:text-lg lg:text-2xl ${iconGlyphColorClass}`}
                        />
                      ) : tile.iconUrl ? (
                        <div className="relative z-10 w-full h-full rounded-xl bg-white/95 dark:bg-slate-900/90 p-1 sm:p-1.5 flex items-center justify-center overflow-hidden shadow-xs">
                          <DriveImage
                            src={tile.iconUrl}
                            alt={tile.name}
                            category="image"
                            className="w-full h-full object-contain rounded-lg"
                            fallback={
                              <i
                                className={`fa-solid ${tile.icon} text-xl sm:text-lg lg:text-2xl`}
                                style={{ color: palette.accent }}
                              />
                            }
                          />
                        </div>
                      ) : (
                        <i
                          className={`fa-solid ${tile.icon} relative z-10 text-2xl sm:text-lg lg:text-3xl ${iconGlyphColorClass} ${
                            palette.isLightSurface ? '' : 'drop-shadow-xs'
                          }`}
                        />
                      )}
                    </div>

                    {/* Tile Label + Role Pill */}
                    <div className="relative z-10 min-w-0 w-full sm:flex-1 space-y-0.5 sm:space-y-1 flex flex-col items-center sm:items-start">
                      <span
                        data-testid="mainapp-tile-label"
                        className={`block font-semibold sm:font-extrabold text-[11px] sm:text-xs lg:text-[15px] leading-tight sm:leading-snug line-clamp-2 max-sm:text-slate-800 max-sm:dark:text-slate-100 ${surfaceTextClass} ${
                          palette.isLightSurface ? '' : 'sm:drop-shadow-xs'
                        }`}
                      >
                        {tile.name}
                      </span>
                      <span
                        className={`inline-block max-w-full truncate px-1.5 sm:px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-bold max-sm:bg-white/85 max-sm:dark:bg-slate-800/85 max-sm:text-slate-600 max-sm:dark:text-emerald-200 max-sm:border max-sm:border-slate-200/70 max-sm:dark:border-emerald-800/50 ${surfaceRolePillClass}`}
                      >
                        {tile.roleLabel}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </main>

      {/* Dedicated Pastel Glassmorphic Footer Showing Selected App Details */}
      <footer className="relative z-20 w-full px-4 sm:px-8 pb-5 sm:pb-6 pt-2">
        <div className="mainapp-footer-panel max-w-[1280px] mx-auto rounded-3xl px-4 sm:px-6 py-4">
          {activeTile ? (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0 flex-1">
                {/* Selected App Icon / Logo — gradient synced with activePalette */}
                <div
                  data-testid="mainapp-footer-icon"
                  className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-2xl flex items-center justify-center shrink-0 overflow-hidden shadow-xs border border-white/60 dark:border-emerald-700/50 transition-all duration-200 ${
                    activeTile.iconUrl ? 'p-1' : ''
                  }`}
                  style={{
                    background: activePalette.gradient,
                  }}
                >
                  <TileMotifOverlay
                    variant={activePalette.motifVariant}
                    accent={activePalette.accent}
                    isLightSurface={activePalette.isLightSurface}
                  />
                  {activeTile.iconUrl ? (
                    <div className="relative z-10 w-full h-full rounded-xl bg-white/95 dark:bg-slate-900/90 p-1 flex items-center justify-center overflow-hidden">
                      <DriveImage
                        src={activeTile.iconUrl}
                        alt={activeTile.name}
                        category="image"
                        className="w-full h-full object-contain"
                        fallback={
                          <i
                            className={`fa-solid ${activeTile.icon} text-xl`}
                            style={{ color: activePalette.accent }}
                          />
                        }
                      />
                    </div>
                  ) : (
                    <i
                      className={`fa-solid ${activeTile.icon} relative z-10 text-xl sm:text-2xl ${
                        activePalette.isLightSurface ? 'text-slate-900' : 'text-white'
                      }`}
                    />
                  )}
                </div>

                {/* Selected App Metadata */}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base sm:text-lg font-black text-slate-800 dark:text-white leading-tight">
                      {activeTile.name}
                    </h2>
                    <span className="px-2 py-0.5 rounded-md font-mono text-[10px] font-bold bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-emerald-300">
                      {activeTile.code}
                    </span>
                    <span
                      data-testid="mainapp-footer-role-tag"
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-white/90 dark:bg-slate-800/90 text-slate-800 dark:text-white border shadow-xs"
                      style={{ borderColor: activeTile.roleColor }}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: activeTile.roleColor }}
                      />
                      <i
                        className="fa-solid fa-shield-halved text-[11px]"
                        style={{ color: activeTile.roleColor }}
                      />
                      <span>{activeTile.roleLabel}</span>
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                        activeTile.status === 'MAINTENANCE'
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                      }`}
                    >
                      <i
                        className={`fa-solid ${
                          activeTile.status === 'MAINTENANCE' ? 'fa-wrench' : 'fa-circle-check'
                        } mr-1 text-[9px]`}
                      />
                      {activeTile.status === 'MAINTENANCE' ? 'MAINTENANCE · ปิดปรับปรุง' : 'ACTIVE · พร้อมใช้งาน'}
                    </span>
                    {activeTile.kind === 'admin' && activeTile.pendingCount > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-500 text-white shadow-xs">
                        คำขอรีเซ็ต {activeTile.pendingCount} รายการ
                      </span>
                    )}
                    {activeTile.kind === 'webapp' && activeTile.expiresAt && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100/90 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                        <i className="fa-regular fa-clock mr-1" />
                        สิทธิ์ถึง {formatThaiDate(activeTile.expiresAt, 'short')}
                      </span>
                    )}
                  </div>

                  <p
                    data-testid="mainapp-footer-description"
                    className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed"
                  >
                    {activeTile.description}
                  </p>
                </div>
              </div>

              {/* Keyboard Hint + Prominent Launch Button */}
              <div className="flex flex-wrap sm:flex-nowrap items-center justify-between md:justify-end gap-3 shrink-0">
                <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white/70 dark:bg-slate-800/80 border border-slate-200/80 dark:border-emerald-800/50 text-[11px] font-mono font-bold text-slate-500 dark:text-emerald-200/80">
                  <i className="fa-regular fa-keyboard text-[#00744B] dark:text-emerald-400" />
                  ← ↑ ↓ → / Enter
                </span>

                <button
                  type="button"
                  disabled={Boolean(launchingId) || activeTile.status === 'MAINTENANCE'}
                  onClick={() => void handleActivateTile(activeTile)}
                  className="bma-btn-primary w-full sm:w-auto justify-center px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-extrabold shadow-md whitespace-nowrap"
                >
                  {launchingId === activeTile.id ? (
                    <>
                      <i className="fa-solid fa-spinner fa-spin" />
                      <span>กำลังเปิดระบบ...</span>
                    </>
                  ) : (
                    <>
                      <i className="fa-solid fa-arrow-up-right-from-square" />
                      <span>เปิดใช้งานระบบ</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span className="font-bold text-[#005C3B] dark:text-emerald-300">
                {settings.bureau_name || 'Portal SSO'}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {settings.organization_name}
              </span>
            </div>
          )}
        </div>
      </footer>

      {/* Modals preserved outside AdminShell */}
      <MyProfileModal open={myProfileOpen} onClose={() => setMyProfileOpen(false)} />
      <SecuritySettingsModal
        open={securitySettingsOpen}
        onClose={() => setSecuritySettingsOpen(false)}
      />
      <SystemUpdateModal
        open={showUpdateModal}
        onClose={dismissModal}
        settings={settings}
        versionInfo={versionInfo}
      />
    </div>
  );
}
