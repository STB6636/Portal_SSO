import { useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';
import { queryClient, QUERY_KEYS } from '@/lib/queryClient';
import { authService, setupService } from '@/services/authService';
import { useAuthStore } from '@/stores/useAuthStore';

export function useAppBootstrap() {
  const setBootstrapState = useAuthStore((s) => s.setBootstrapState);
  const setUser = useAuthStore((s) => s.setUser);
  const clearAuth = useAuthStore((s) => s.clearAuth);

  useEffect(() => {
    let active = true;

    async function boot() {
      try {
        if (!isSupabaseConfigured) {
          if (active) setBootstrapState({ initialized: true, systemHasUsers: true, user: null });
          return;
        }
        const hasUsers = await setupService.isSystemInitialized();
        const { data: sessionData } = await supabase.auth.getSession();
        let profile = null;
        if (sessionData.session) {
          // Verify that the cached localStorage JWT still maps to an active row in auth.sessions
          // (prevents Zombie Sessions from persisting across page reloads).
          const { data: userCheck, error: userErr } = await supabase.auth.getUser();
          let sessionValid = Boolean(!userErr && userCheck?.user);

          if (!sessionValid && userErr) {
            const errStatus = (userErr as { status?: number }).status;
            const errCode = String((userErr as { code?: string }).code || '').toLowerCase();
            const errMsg = String(userErr.message || '');
            const isAuthInvalid =
              errStatus === 401 ||
              errStatus === 403 ||
              errCode === 'session_not_found' ||
              /session from session_id|session_not_found|invalid.*jwt|jwt expired/i.test(errMsg);

            if (isAuthInvalid) {
              const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession();
              if (!refreshErr && refreshed.session) {
                const recheck = await supabase.auth.getUser();
                sessionValid = Boolean(!recheck.error && recheck.data?.user);
              }
              if (!sessionValid) {
                await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
              }
            } else {
              // Transient network offline error — keep existing session attempt
              sessionValid = true;
            }
          }

          if (sessionValid) {
            profile = await authService.getMyProfile();
          }
        }
        if (active) {
          setBootstrapState({ initialized: true, systemHasUsers: hasUsers, user: profile });
        }
      } catch {
        if (active) {
          setBootstrapState({ initialized: true, systemHasUsers: true, user: null });
        }
      }
    }

    boot();

    const { data: sub } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT' || !session) {
        clearAuth();
        queryClient.removeQueries({ queryKey: QUERY_KEYS.masterData });
        queryClient.removeQueries({ queryKey: ['personnel'] });
        queryClient.removeQueries({ queryKey: ['users'] });
        queryClient.removeQueries({ queryKey: ['app-access'] });
        queryClient.removeQueries({ queryKey: QUERY_KEYS.myApps });
        queryClient.removeQueries({ queryKey: QUERY_KEYS.dashboardStats });
        queryClient.removeQueries({ queryKey: ['reset-requests'] });
        return;
      }
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        const currentState = useAuthStore.getState();
        // Skip duplicate hydration when LoginPage already hydrated the exact same user session
        if (event === 'SIGNED_IN' && currentState.initialized && currentState.user?.id === session.user.id) {
          void queryClient.resetQueries({ queryKey: ['reset-requests'] });
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.masterData });
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.publicSettings });
          return;
        }
        const profile = await authService.getMyProfile().catch(() => null);
        if (active) {
          // Never clobber an authenticated user with null on transient TOKEN_REFRESHED failures
          if (profile) {
            setUser(profile);
          } else if (!currentState.user) {
            setUser(null);
          }
          if (event === 'SIGNED_IN') {
            void queryClient.resetQueries({ queryKey: ['reset-requests'] });
          }
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.masterData });
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.publicSettings });
        }
      }
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [setBootstrapState, setUser, clearAuth]);
}
