import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';
import { QUERY_KEYS } from '@/lib/queryClient';

export interface PendingResetNotificationItem {
  id: string;
  user_id: string;
  reason: string | null;
  created_at: string;
  requester_name?: string | null;
  requester_username?: string | null;
}

interface RawPendingResetRow {
  id: string;
  user_id: string;
  reason: string | null;
  created_at: string;
}

interface ScopedUserNameRow {
  id: string;
  full_name: string | null;
  username: string | null;
}

export function usePendingResetRequests(options?: { enabled?: boolean }): {
  items: PendingResetNotificationItem[];
  count: number;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
} {
  const enabled = options?.enabled ?? true;
  const queryEnabled = Boolean(enabled && isSupabaseConfigured);
  const qc = useQueryClient();

  const query = useQuery<PendingResetNotificationItem[]>({
    queryKey: QUERY_KEYS.resetRequests('PENDING'),
    enabled: queryEnabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: 15_000,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('credential_reset_requests')
        .select('id, user_id, reason, created_at')
        .eq('status', 'PENDING')
        .order('created_at', { ascending: false })
        .limit(20);

      if (error) {
        throw new Error(error.message);
      }

      const rows = (data ?? []) as RawPendingResetRow[];
      if (rows.length === 0) {
        return [];
      }

      const userIds = Array.from(new Set(rows.map((r) => r.user_id).filter(Boolean)));
      const userMap = new Map<string, { full_name: string | null; username: string | null }>();

      if (userIds.length > 0) {
        try {
          const { data: usersData, error: usersErr } = await supabase
            .from('v_users_scoped')
            .select('id, full_name, username')
            .in('id', userIds);

          if (!usersErr && Array.isArray(usersData)) {
            for (const u of usersData as ScopedUserNameRow[]) {
              if (u.id) {
                userMap.set(u.id, {
                  full_name: u.full_name ?? null,
                  username: u.username ?? null,
                });
              }
            }
          }
        } catch {
          // Fail gracefully if lookup fails so notifications still display
        }
      }

      return rows.map((r) => {
        const requester = userMap.get(r.user_id);
        return {
          id: r.id,
          user_id: r.user_id,
          reason: r.reason,
          created_at: r.created_at,
          requester_name: requester?.full_name ?? null,
          requester_username: requester?.username ?? null,
        };
      });
    },
  });

  useEffect(() => {
    if (!queryEnabled || typeof supabase.channel !== 'function') {
      return;
    }

    const channel = supabase
      .channel('pending-reset-requests-bell')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'credential_reset_requests' },
        () => {
          void qc.invalidateQueries({ queryKey: ['reset-requests'] });
        }
      );
    channel.subscribe();

    return () => {
      if (typeof supabase.removeChannel === 'function') {
        void supabase.removeChannel(channel);
      }
    };
  }, [queryEnabled, qc]);

  const items = queryEnabled ? (query.data ?? []) : [];

  return {
    items,
    count: items.length,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}
