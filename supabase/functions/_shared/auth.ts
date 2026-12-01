import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export interface AuthenticatedAdminScope {
  scope_level_no: 2 | 3;
  org_unit_id: string;
  org_unit_name?: string | null;
  parent_office_id?: string | null;
}

export interface AuthenticatedActor {
  id: string;
  role: 'SUPERADMIN' | 'ADMIN' | 'USER';
  status: string;
  personnel_id: string | null;
  must_change_credential: boolean;
  auth_email: string | null;
  admin_scope: AuthenticatedAdminScope | null;
}

export type AuthFailureCode =
  | 'MISSING_AUTH_HEADER'
  | 'SESSION_REVOKED'
  | 'INVALID_OR_EXPIRED_TOKEN'
  | 'ACCOUNT_INACTIVE';

export type ResolvedActorResult =
  | { ok: true; actor: AuthenticatedActor; token: string }
  | { ok: false; status: 401 | 403; code: AuthFailureCode; message: string };

export async function resolveOrgScopeDetails(
  adminClient: SupabaseClient,
  scopeLevelNo: number | null | undefined,
  orgUnitId: string | null | undefined
): Promise<AuthenticatedAdminScope | null> {
  if ((scopeLevelNo !== 2 && scopeLevelNo !== 3) || !orgUnitId) return null;

  const { data: ou } = await adminClient
    .from('org_units')
    .select('name_th, parent_id')
    .eq('id', orgUnitId)
    .maybeSingle();

  const levelNo = scopeLevelNo as 2 | 3;
  return {
    scope_level_no: levelNo,
    org_unit_id: orgUnitId,
    org_unit_name: (ou?.name_th as string | null) ?? null,
    parent_office_id: levelNo === 2 ? orgUnitId : ((ou?.parent_id as string | null) ?? null),
  };
}

export async function resolveUserAdminScope(
  adminClient: SupabaseClient,
  userId: string,
  role: string
): Promise<AuthenticatedAdminScope | null> {
  if (role !== 'ADMIN') return null;
  const { data: sc } = await adminClient
    .from('user_admin_scopes')
    .select('scope_level_no, org_unit_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (!sc) return null;
  return resolveOrgScopeDetails(
    adminClient,
    sc.scope_level_no as number | null,
    sc.org_unit_id as string | null
  );
}

/**
 * Resolves the effective Admin visibility scope for a specific sub-app permission:
 * 1. Explicit per-webapp `scope_level_no` + `org_unit_id` from `user_app_permissions`
 * 2. Legacy fallback to Portal `user_admin_scopes` when per-app scope is unset
 */
export async function resolvePerAppAdminScope(
  adminClient: SupabaseClient,
  roleCode: string,
  scopeLevelNo: number | null | undefined,
  orgUnitId: string | null | undefined,
  fallbackPortalScope: AuthenticatedAdminScope | null = null
): Promise<AuthenticatedAdminScope | null> {
  if (String(roleCode || '').toUpperCase() !== 'ADMIN') return null;
  const explicit = await resolveOrgScopeDetails(adminClient, scopeLevelNo, orgUnitId);
  if (explicit) return explicit;
  return fallbackPortalScope;
}

export function createAdminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const schema = Deno.env.get('PORTAL_SSO_SCHEMA') ?? 'public';
  return createClient(url, serviceKey, {
    db: { schema },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function resolveAuthenticatedActor(
  req: Request,
  adminClient: SupabaseClient
): Promise<ResolvedActorResult> {
  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'MISSING_AUTH_HEADER',
      message: 'ไม่พบโทเคนยืนยันตัวตน กรุณาเข้าสู่ระบบใหม่อีกครั้ง',
    };
  }

  const { data: userData, error } = await adminClient.auth.getUser(token);
  if (error || !userData?.user) {
    const errCode = String((error as { code?: string } | null)?.code || '').toLowerCase();
    const errMsg = String(error?.message || '');
    const isSessionRevoked =
      errCode === 'session_not_found' ||
      /session from session_id|session_not_found|session.*not.*exist/i.test(errMsg);

    return {
      ok: false,
      status: 401,
      code: isSessionRevoked ? 'SESSION_REVOKED' : 'INVALID_OR_EXPIRED_TOKEN',
      message: isSessionRevoked
        ? 'เซสชันการเข้าสู่ระบบหมดอายุหรือถูกยกเลิก กรุณาเข้าสู่ระบบใหม่อีกครั้ง'
        : 'โทเคนยืนยันตัวตนไม่ถูกต้องหรือหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง',
    };
  }

  const { data: u } = await adminClient
    .from('users')
    .select('id, role, status, personnel_id, must_change_credential, auth_email')
    .eq('id', userData.user.id)
    .single();

  if (!u || u.status !== 'ACTIVE') {
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_INACTIVE',
      message: 'บัญชีผู้ใช้งานถูกระงับหรือไม่พร้อมใช้งาน',
    };
  }

  const adminScope = await resolveUserAdminScope(adminClient, u.id, u.role);

  return {
    ok: true,
    token,
    actor: {
      id: u.id,
      role: u.role,
      status: u.status,
      personnel_id: u.personnel_id,
      must_change_credential: Boolean(u.must_change_credential),
      auth_email: (u.auth_email as string | null) ?? userData.user.email ?? null,
      admin_scope: adminScope,
    },
  };
}

export async function requireAuthenticatedActor(
  req: Request,
  adminClient: SupabaseClient
): Promise<AuthenticatedActor | null> {
  const res = await resolveAuthenticatedActor(req, adminClient);
  return res.ok ? res.actor : null;
}
