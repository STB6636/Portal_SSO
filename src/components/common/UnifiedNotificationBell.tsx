import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useUnifiedNotifications,
  type UnifiedNotificationItem,
  type UnifiedNotificationSeverity,
} from '@/hooks/useUnifiedNotifications';
import { ssoService } from '@/services/ssoService';
import { formatThaiDateTime } from '@/lib/thaiDate';
import { useUiStore } from '@/stores/useUiStore';

export interface UnifiedNotificationBellProps {
  enabled?: boolean;
  variant?: 'pill' | 'topbar';
  className?: string;
}

function sanitizeInternalPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const trimmed = path.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  return trimmed;
}

function getSeverityStyle(severity: UnifiedNotificationSeverity): {
  icon: string;
  badgeClass: string;
  borderClass: string;
} {
  if (severity === 'CRITICAL') {
    return {
      icon: 'fa-circle-exclamation text-rose-500',
      badgeClass: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
      borderClass: 'border-rose-200/80 dark:border-rose-900/60 bg-rose-50/45 dark:bg-rose-950/20',
    };
  }
  if (severity === 'WARNING') {
    return {
      icon: 'fa-triangle-exclamation text-amber-500',
      badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
      borderClass: 'border-amber-200/80 dark:border-amber-900/50 bg-amber-50/45 dark:bg-amber-950/20',
    };
  }
  return {
    icon: 'fa-circle-info text-sky-500',
    badgeClass: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
    borderClass: 'border-slate-200/80 dark:border-slate-700/80 bg-slate-50/60 dark:bg-slate-800/40',
  };
}

export function UnifiedNotificationBell({
  enabled = true,
  variant = 'topbar',
  className = '',
}: UnifiedNotificationBellProps) {
  const navigate = useNavigate();
  const showToast = useUiStore((s) => s.showToast);

  const {
    items,
    unreadCount,
    groupedApps,
    isLoading,
    isFetching,
    refetch,
    markAsRead,
    markAllRead,
  } = useUnifiedNotifications({ enabled });

  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<string>('ALL');
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // Reset tab to ALL if the selected app tab no longer exists
  const effectiveTab = useMemo(() => {
    if (activeTab === 'ALL') return 'ALL';
    return groupedApps.some((g) => g.appCode === activeTab) ? activeTab : 'ALL';
  }, [activeTab, groupedApps]);

  const visibleItems = useMemo(() => {
    if (effectiveTab === 'ALL') return items;
    return items.filter((it) => it.source_app_code === effectiveTab);
  }, [items, effectiveTab]);

  const markableUnreadCount = useMemo(
    () =>
      visibleItems.filter((it) => !it.is_read && it.source_app_code !== 'PORTAL_SSO').length,
    [visibleItems]
  );

  const handleToggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      void refetch();
    }
  };

  const handleMarkAllRead = async () => {
    if (markingAll || markableUnreadCount === 0) return;
    setMarkingAll(true);
    try {
      await markAllRead(effectiveTab === 'ALL' ? undefined : effectiveTab);
    } finally {
      setMarkingAll(false);
    }
  };

  const handleItemClick = async (item: UnifiedNotificationItem) => {
    if (launchingId) return;

    if (item.source_app_code !== 'PORTAL_SSO' && !item.is_read) {
      void markAsRead([item]);
    }

    if (item.source_app_code === 'PORTAL_SSO') {
      setOpen(false);
      navigate(sanitizeInternalPath(item.action_path) || '/admin/reset-requests');
      return;
    }

    if (item.source_webapp_id) {
      setLaunchingId(item.id);
      try {
        const { redirect_url } = await ssoService.generateSsoLaunchUrl(item.source_webapp_id);
        window.open(redirect_url, '_blank', 'noopener,noreferrer');
        showToast(`เปิดระบบ "${item.source_app_name}" ผ่าน SSO สำเร็จ`, 'success');
        setOpen(false);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'ไม่สามารถสร้างลิงก์ SSO ได้',
          'error'
        );
      } finally {
        setLaunchingId(null);
      }
      return;
    }

    const safePath = sanitizeInternalPath(item.action_path);
    if (safePath) {
      setOpen(false);
      navigate(safePath);
    }
  };

  const triggerClass =
    variant === 'pill'
      ? 'relative w-11 h-11 rounded-full bg-white/80 dark:bg-slate-900/75 hover:bg-white dark:hover:bg-slate-800/90 backdrop-blur-md border border-white/90 dark:border-emerald-800/60 shadow-sm text-slate-700 dark:text-emerald-200 flex items-center justify-center transition'
      : 'relative w-9 h-9 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-200 transition';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={handleToggleOpen}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="ศูนย์แจ้งเตือนรวม"
        title="ศูนย์แจ้งเตือนรวม"
        className={triggerClass}
      >
        <i className={`fa-solid fa-bell ${variant === 'pill' ? 'text-sm' : ''}`} />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-black flex items-center justify-center shadow-xs">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="รายการแจ้งเตือนรวม"
          className="fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-96 rounded-2xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200/90 dark:border-emerald-800/60 shadow-2xl overflow-hidden z-50"
        >
          {/* Header */}
          <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <i className="fa-solid fa-bell text-[#00744B] dark:text-emerald-400 text-sm" />
              <span className="font-extrabold text-sm text-slate-800 dark:text-white truncate">
                การแจ้งเตือน
              </span>
              {unreadCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                  {unreadCount} ใหม่
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {markableUnreadCount > 0 && (
                <button
                  type="button"
                  disabled={markingAll}
                  onClick={() => void handleMarkAllRead()}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-[#00744B] dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition disabled:opacity-50"
                >
                  {markingAll ? (
                    <i className="fa-solid fa-spinner fa-spin mr-1" />
                  ) : (
                    <i className="fa-solid fa-check-double mr-1" />
                  )}
                  อ่านทั้งหมด
                </button>
              )}
              <button
                type="button"
                onClick={() => void refetch()}
                disabled={isFetching}
                aria-label="รีเฟรชการแจ้งเตือน"
                className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center transition"
              >
                <i className={`fa-solid fa-rotate text-xs ${isFetching ? 'fa-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Filter Tabs by Source App */}
          {groupedApps.length > 0 && (
            <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800/80 flex items-center gap-1.5 overflow-x-auto bg-slate-50/70 dark:bg-slate-900/60">
              <button
                type="button"
                onClick={() => setActiveTab('ALL')}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap transition flex items-center gap-1.5 ${
                  effectiveTab === 'ALL'
                    ? 'bg-[#00744B] text-white shadow-xs'
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                <span>ทั้งหมด</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold ${
                    effectiveTab === 'ALL'
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-200'
                  }`}
                >
                  {items.length}
                </span>
              </button>

              {groupedApps.map((grp) => {
                const isActive = effectiveTab === grp.appCode;
                return (
                  <button
                    key={grp.appCode}
                    type="button"
                    onClick={() => setActiveTab(grp.appCode)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap transition flex items-center gap-1.5 ${
                      isActive
                        ? 'bg-[#00744B] text-white shadow-xs'
                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    <span>{grp.appName}</span>
                    {grp.unreadCount > 0 && (
                      <span
                        className={`px-1.5 rounded-full text-[10px] font-extrabold ${
                          isActive
                            ? 'bg-white/25 text-white'
                            : 'bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300'
                        }`}
                      >
                        {grp.unreadCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Notification Items */}
          <div className="p-2.5 space-y-2 max-h-[60dvh] overflow-y-auto">
            {isLoading ? (
              <div className="py-8 text-center text-xs text-slate-400">
                <i className="fa-solid fa-circle-notch fa-spin text-base text-[#00744B] mb-2" />
                <p>กำลังโหลดการแจ้งเตือน...</p>
              </div>
            ) : visibleItems.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400 space-y-1.5">
                <i className="fa-regular fa-bell-slash text-xl text-slate-300 dark:text-slate-600" />
                <p>ไม่มีการแจ้งเตือนในขณะนี้</p>
              </div>
            ) : (
              visibleItems.map((item) => {
                const style = getSeverityStyle(item.severity);
                const isLaunching = launchingId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={Boolean(launchingId)}
                    onClick={() => void handleItemClick(item)}
                    className={`w-full text-left p-3 rounded-xl border transition text-xs hover:brightness-97 dark:hover:brightness-110 ${
                      item.is_read
                        ? 'border-slate-200/70 dark:border-slate-800 bg-white/60 dark:bg-slate-900/40 opacity-75'
                        : style.borderClass
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <div className="mt-0.5 shrink-0">
                        {isLaunching ? (
                          <i className="fa-solid fa-spinner fa-spin text-[#00744B]" />
                        ) : (
                          <i className={`fa-solid ${style.icon}`} />
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${style.badgeClass}`}
                          >
                            {item.source_app_name}
                          </span>
                          {!item.is_read && (
                            <span
                              className="w-2 h-2 rounded-full bg-rose-500 shrink-0"
                              title="ยังไม่ได้อ่าน"
                            />
                          )}
                        </div>

                        <p className="font-bold text-slate-800 dark:text-slate-100 leading-snug break-words">
                          {item.title}
                        </p>

                        {item.message && (
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                            {item.message}
                          </p>
                        )}

                        <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px] text-slate-400">
                          <span className="font-mono">
                            <i className="fa-regular fa-clock mr-1" />
                            {formatThaiDateTime(item.created_at)}
                          </span>
                          <span className="font-bold text-[#00744B] dark:text-emerald-400 shrink-0">
                            {item.source_webapp_id ? (
                              <>
                                เปิดผ่าน SSO <i className="fa-solid fa-arrow-up-right-from-square ml-0.5 text-[9px]" />
                              </>
                            ) : (
                              <>
                                ดูรายละเอียด <i className="fa-solid fa-chevron-right ml-0.5 text-[9px]" />
                              </>
                            )}
                          </span>
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
