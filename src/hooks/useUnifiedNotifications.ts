import { useCallback, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';

export type UnifiedNotificationSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export interface UnifiedNotificationItem {
  id: string;
  source_app_code: string;
  source_app_name: string;
  source_webapp_id: string | null;
  severity: UnifiedNotificationSeverity;
  title: string;
  message: string | null;
  ref_key: string;
  action_path: string | null;
  is_read: boolean;
  created_at: string;
}

export interface UnifiedNotificationAppGroup {
  appCode: string;
  appName: string;
  totalCount: number;
  unreadCount: number;
}

export interface MarkReadNotificationPayload {
  source_app_code: string;
  ref_key: string;
}

export const UNIFIED_NOTIFICATIONS_QUERY_KEY = ['unified-notifications'] as const;

function normalizeSeverity(val: unknown): UnifiedNotificationSeverity {
  const upper = String(val ?? '').trim().toUpperCase();
  if (upper === 'CRITICAL') return 'CRITICAL';
  if (upper === 'WARNING') return 'WARNING';
  return 'INFO';
}

function normalizeRow(raw: Record<string, unknown>): UnifiedNotificationItem | null {
  const id = String(raw.id ?? '').trim();
  const sourceAppCode = String(raw.source_app_code ?? '').trim().toUpperCase();
  const refKey = String(raw.ref_key ?? '').trim();
  if (!id || !sourceAppCode || !refKey) return null;

  return {
    id,
    source_app_code: sourceAppCode,
    source_app_name: String(raw.source_app_name ?? sourceAppCode).trim() || sourceAppCode,
    source_webapp_id: raw.source_webapp_id ? String(raw.source_webapp_id) : null,
    severity: normalizeSeverity(raw.severity),
    title: String(raw.title ?? '').trim() || 'การแจ้งเตือน',
    message: raw.message != null && String(raw.message).trim() !== '' ? String(raw.message) : null,
    ref_key: refKey,
    action_path: raw.action_path ? String(raw.action_path) : null,
    is_read: Boolean(raw.is_read),
    created_at: String(raw.created_at ?? new Date().toISOString()),
  };
}

export function useUnifiedNotifications(options?: { enabled?: boolean }): {
  items: UnifiedNotificationItem[];
  unreadCount: number;
  groupedApps: UnifiedNotificationAppGroup[];
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
  markAsRead: (items: MarkReadNotificationPayload[]) => Promise<number>;
  markAllRead: (appCode?: string) => Promise<number>;
} {
  const enabled = options?.enabled ?? true;
  const queryEnabled = Boolean(enabled && isSupabaseConfigured);
  const qc = useQueryClient();

  const query = useQuery<UnifiedNotificationItem[]>({
    queryKey: UNIFIED_NOTIFICATIONS_QUERY_KEY,
    enabled: queryEnabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: 20_000,
    retry: 1,
    queryFn: async () => {
      try {
        const { data, error } = await supabase.rpc('fn_get_unified_notifications');
        if (error) {
          // Graceful fallback when migration 021 RPC is unavailable or not yet deployed
          return [];
        }
        if (!Array.isArray(data)) return [];
        const normalized: UnifiedNotificationItem[] = [];
        for (const row of data) {
          if (row && typeof row === 'object') {
            const parsed = normalizeRow(row as Record<string, unknown>);
            if (parsed) normalized.push(parsed);
          }
        }
        return normalized;
      } catch {
        return [];
      }
    },
  });

  // Realtime subscriptions across Portal SSO + Webapp Notifications + Vehicle App
  useEffect(() => {
    if (!queryEnabled || typeof supabase.channel !== 'function') {
      return;
    }

    const invalidateAll = () => {
      void qc.invalidateQueries({ queryKey: UNIFIED_NOTIFICATIONS_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ['reset-requests'] });
    };

    const channels: Array<ReturnType<typeof supabase.channel>> = [];
    const suffix = Math.random().toString(36).slice(2, 8);

    try {
      const publicChannel = supabase
        .channel(`unified-notifications-public-${suffix}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'credential_reset_requests' },
          invalidateAll
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'webapp_notifications' },
          invalidateAll
        );
      publicChannel.subscribe();
      channels.push(publicChannel);
    } catch {
      // Ignore if public realtime subscription fails
    }

    try {
      const vehicleChannel = supabase
        .channel(`unified-notifications-vehicle-${suffix}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'vehicleapp', table: 'vehicles' },
          invalidateAll
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'vehicleapp', table: 'notification_reads' },
          invalidateAll
        );
      vehicleChannel.subscribe();
      channels.push(vehicleChannel);
    } catch {
      // Ignore if vehicleapp schema is unavailable or not exposed to Realtime
    }

    return () => {
      if (typeof supabase.removeChannel === 'function') {
        for (const ch of channels) {
          void supabase.removeChannel(ch);
        }
      }
    };
  }, [queryEnabled, qc]);

  const items = queryEnabled ? (query.data ?? []) : [];

  const unreadCount = useMemo(
    () => items.reduce((acc, it) => acc + (it.is_read ? 0 : 1), 0),
    [items]
  );

  const groupedApps = useMemo<UnifiedNotificationAppGroup[]>(() => {
    const map = new Map<string, UnifiedNotificationAppGroup>();
    for (const item of items) {
      let grp = map.get(item.source_app_code);
      if (!grp) {
        grp = {
          appCode: item.source_app_code,
          appName: item.source_app_name,
          totalCount: 0,
          unreadCount: 0,
        };
        map.set(item.source_app_code, grp);
      }
      grp.totalCount += 1;
      if (!item.is_read) grp.unreadCount += 1;
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.appCode === 'PORTAL_SSO' && b.appCode !== 'PORTAL_SSO') return -1;
      if (b.appCode === 'PORTAL_SSO' && a.appCode !== 'PORTAL_SSO') return 1;
      if (b.unreadCount !== a.unreadCount) return b.unreadCount - a.unreadCount;
      return a.appName.localeCompare(b.appName, 'th');
    });
  }, [items]);

  const markAsRead = useCallback(
    async (targetItems: MarkReadNotificationPayload[]): Promise<number> => {
      if (!queryEnabled) return 0;

      const payload = targetItems
        .map((it) => ({
          source_app_code: String(it.source_app_code ?? '').trim().toUpperCase(),
          ref_key: String(it.ref_key ?? '').trim(),
        }))
        .filter((it) => it.source_app_code !== '' && it.source_app_code !== 'PORTAL_SSO' && it.ref_key !== '');

      if (payload.length === 0) return 0;

      const keySet = new Set(payload.map((it) => `${it.source_app_code}::${it.ref_key}`));
      qc.setQueryData<UnifiedNotificationItem[]>(UNIFIED_NOTIFICATIONS_QUERY_KEY, (prev) => {
        if (!Array.isArray(prev)) return prev;
        return prev.map((row) =>
          keySet.has(`${row.source_app_code}::${row.ref_key}`) ? { ...row, is_read: true } : row
        );
      });

      try {
        const { data, error } = await supabase.rpc('fn_mark_unified_notifications_read', {
          p_items: payload,
        });
        void qc.invalidateQueries({ queryKey: UNIFIED_NOTIFICATIONS_QUERY_KEY });
        if (error) return 0;
        return typeof data === 'number' ? data : Number(data ?? 0);
      } catch {
        void qc.invalidateQueries({ queryKey: UNIFIED_NOTIFICATIONS_QUERY_KEY });
        return 0;
      }
    },
    [queryEnabled, qc]
  );

  const markAllRead = useCallback(
    async (appCode?: string): Promise<number> => {
      const normalizedFilter = appCode && appCode !== 'ALL' ? appCode.toUpperCase() : null;
      const targets = items.filter((it) => {
        if (it.is_read) return false;
        if (it.source_app_code === 'PORTAL_SSO') return false;
        if (normalizedFilter && it.source_app_code !== normalizedFilter) return false;
        return true;
      });
      if (targets.length === 0) return 0;
      return markAsRead(targets);
    },
    [items, markAsRead]
  );

  return {
    items,
    unreadCount,
    groupedApps,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    refetch: query.refetch,
    markAsRead,
    markAllRead,
  };
}
