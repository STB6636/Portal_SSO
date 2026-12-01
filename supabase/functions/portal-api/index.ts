import { handleCorsPreflight, jsonResponse } from '../_shared/cors.ts';
import {
  createAdminClient,
  resolveAuthenticatedActor,
  resolvePerAppAdminScope,
  resolveUserAdminScope,
  type AuthenticatedActor,
  type AuthenticatedAdminScope,
} from '../_shared/auth.ts';
import { sha256Hex } from '../_shared/crypto.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ResolvedWebapp {
  id: string;
  app_code: string;
  scopes: Set<string>;
  origins: string[];
  mode: 'A' | 'B';
}

type AdminClient = ReturnType<typeof createAdminClient>;

interface ResolvedAppPermission {
  role_code: string;
  role_name_th: string;
  hierarchy_level: number;
  admin_scope: AuthenticatedAdminScope | null;
}

async function resolveActiveAppPermissionForUser(
  admin: AdminClient,
  userId: string,
  _portalRole: string,
  portalAdminScope: AuthenticatedAdminScope | null,
  webappId: string
): Promise<ResolvedAppPermission | null> {
  // Default-Deny for all accounts (including SUPERADMIN): require explicit active user_app_permissions row
  const { data: perm } = await admin
    .from('user_app_permissions')
    .select(
      'is_allowed, expires_at, scope_level_no, org_unit_id, webapp_roles(role_code, role_name_th, hierarchy_level, is_active)'
    )
    .eq('user_id', userId)
    .eq('webapp_id', webappId)
    .maybeSingle();

  if (!perm?.is_allowed) return null;
  if (perm.expires_at && new Date(perm.expires_at).getTime() <= Date.now()) return null;

  const roleObj = Array.isArray(perm.webapp_roles) ? perm.webapp_roles[0] : perm.webapp_roles;
  if (!roleObj || roleObj.is_active === false) return null;

  const appAdminScope = await resolvePerAppAdminScope(
    admin,
    roleObj.role_code,
    perm.scope_level_no as number | null,
    perm.org_unit_id as string | null,
    portalAdminScope
  );

  return {
    role_code: roleObj.role_code,
    role_name_th: roleObj.role_name_th,
    hierarchy_level: Number(roleObj.hierarchy_level ?? 0),
    admin_scope: appAdminScope,
  };
}

async function getActiveAppHierarchyLevel(
  admin: AdminClient,
  actor: AuthenticatedActor | null,
  webappId: string
): Promise<number> {
  if (!actor) return 0;
  const resolved = await resolveActiveAppPermissionForUser(
    admin,
    actor.id,
    actor.role,
    actor.admin_scope,
    webappId
  );
  return resolved?.hierarchy_level ?? 0;
}

async function hasActiveAppPermission(
  admin: AdminClient,
  actor: AuthenticatedActor,
  webappId: string
): Promise<boolean> {
  const level = await getActiveAppHierarchyLevel(admin, actor, webappId);
  return level > 0;
}

/**
 * Mode B (SPA with public `x-app-code`) MUST always present a valid user Bearer JWT.
 * Mode A (`x-app-key` SHA-256 verified secret) is trusted Service-to-Service.
 */
async function resolveModeBActor(
  req: Request,
  admin: AdminClient,
  app: ResolvedWebapp,
  requireAppAccess = false
): Promise<{ actor: AuthenticatedActor | null; errorResponse: Response | null }> {
  if (app.mode === 'A') {
    return { actor: null, errorResponse: null };
  }
  const authRes = await resolveAuthenticatedActor(req, admin);
  if (!authRes.ok) {
    return {
      actor: null,
      errorResponse: jsonResponse(
        { success: false, code: authRes.code, message: authRes.message },
        authRes.status
      ),
    };
  }
  const baseActor = authRes.actor;
  const appPerm = await resolveActiveAppPermissionForUser(
    admin,
    baseActor.id,
    baseActor.role,
    baseActor.admin_scope,
    app.id
  );
  if (requireAppAccess && !appPerm) {
    return {
      actor: null,
      errorResponse: jsonResponse(
        {
          success: false,
          code: 'NO_APP_ACCESS',
          message: 'Forbidden: User does not have active access to this webapp',
        },
        403
      ),
    };
  }

  // Project effective per-app role & admin_scope onto the Mode B actor for scoped directory queries
  const effectiveActor: AuthenticatedActor =
    appPerm && appPerm.hierarchy_level >= 90
      ? { ...baseActor, role: 'SUPERADMIN', admin_scope: null }
      : appPerm && appPerm.hierarchy_level >= 50
        ? { ...baseActor, role: 'ADMIN', admin_scope: appPerm.admin_scope }
        : { ...baseActor, role: 'USER', admin_scope: null };

  return { actor: effectiveActor, errorResponse: null };
}

function applyActorScopeToQuery<T extends { eq: (col: string, val: string) => T }>(
  query: T,
  actor: AuthenticatedActor | null,
  idColumn: 'id' | 'person_id' = 'id',
  allowAllForUser = false
): { query: T; empty: boolean } {
  if (!actor || actor.role === 'SUPERADMIN') {
    return { query, empty: false };
  }
  if (actor.role === 'ADMIN' && actor.admin_scope) {
    if (actor.admin_scope.scope_level_no === 2) {
      return { query: query.eq('office_id', actor.admin_scope.org_unit_id), empty: false };
    }
    if (actor.admin_scope.scope_level_no === 3) {
      return { query: query.eq('department_id', actor.admin_scope.org_unit_id), empty: false };
    }
  }
  if (allowAllForUser) {
    return { query, empty: false };
  }
  if (!actor.personnel_id) {
    return { query, empty: true };
  }
  return { query: query.eq(idColumn, actor.personnel_id), empty: false };
}

function maskCid(cid: unknown): string {
  const digits = String(cid ?? '').replace(/\D/g, '');
  if (digits.length !== 13) return 'x-xxxx-xxxxx-xx-x';
  return `${digits[0]}-xxxx-xxxxx-${digits.slice(10, 12)}-${digits[12]}`;
}

/**
 * Mandate 4 (PDPA & Scope Filtering):
 * - Always removes raw `cid` from general endpoints and exposes `cid_masked` instead
 * - Strips salary & disciplinary fields unless `personnel:sensitive` scope is granted
 * - Strips career/service-date fields unless `personnel:career` scope is granted
 * - Strips raw `signature_path` and sets `signature_url: null` unless `personnel:signature` scope is granted
 */
function sanitizePersonnelByScopes(
  row: Record<string, unknown> | null,
  scopes: Set<string>
): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = { ...row };

  if ('cid' in out) {
    out.cid_masked = maskCid(out.cid);
    delete out.cid;
  }

  if (scopes.has('personnel:signature')) {
    out.signature_url = out.signature_path || null;
  } else {
    delete out.signature_path;
    out.signature_url = null;
  }

  if (!scopes.has('personnel:sensitive')) {
    delete out.initial_salary;
    delete out.current_salary;
    delete out.position_allowance;
    delete out.is_max_step;
    delete out.disciplinary_flag;
    delete out.disciplinary_note;
  }

  if (!scopes.has('personnel:career')) {
    delete out.start_service_date;
    delete out.start_service_year_be;
    delete out.re_appointment_date;
    delete out.transfer_in_date;
    delete out.prior_continuous_service_days;
    delete out.double_service_days;
    delete out.initial_position;
  }

  return out;
}

async function authenticateWebapp(req: Request, admin: ReturnType<typeof createAdminClient>): Promise<ResolvedWebapp | null> {
  const apiKey = req.headers.get('x-app-key')?.trim();
  const appCode = req.headers.get('x-app-code')?.trim().toUpperCase();

  let app: { id: string; app_code: string; status: string } | null = null;
  let mode: 'A' | 'B' = 'A';

  if (apiKey) {
    const hash = await sha256Hex(apiKey);
    const { data } = await admin.from('webapps').select('id, app_code, status').eq('api_key_hash', hash).maybeSingle();
    app = data;
    mode = 'A';
  } else if (appCode) {
    const { data } = await admin.from('webapps').select('id, app_code, status').eq('app_code', appCode).maybeSingle();
    app = data;
    mode = 'B';
  }

  if (!app || app.status === 'DISABLED') return null;

  const [{ data: scopes }, { data: origins }] = await Promise.all([
    admin.from('webapp_scopes').select('scope_code').eq('webapp_id', app.id),
    admin.from('webapp_allowed_origins').select('origin_url').eq('webapp_id', app.id),
  ]);

  const originHeader = req.headers.get('origin') || '';
  const allowedOrigins = (origins ?? []).map((o: { origin_url: string }) => o.origin_url);
  if (mode === 'B' && allowedOrigins.length > 0 && originHeader && !allowedOrigins.includes(originHeader)) {
    return null;
  }

  return {
    id: app.id,
    app_code: app.app_code,
    scopes: new Set((scopes ?? []).map((s: { scope_code: string }) => s.scope_code)),
    origins: allowedOrigins,
    mode,
  };
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const apiIdx = parts.indexOf('portal-api');
  const route = '/' + (apiIdx >= 0 ? parts.slice(apiIdx + 1) : parts).join('/');
  const admin = createAdminClient();

  try {
    // 1. GET /health
    if (req.method === 'GET' && (route === '/health' || route === '/')) {
      return jsonResponse({ success: true, service: 'portal-api', version: '2.5.0', timestamp: new Date().toISOString() });
    }

    const app = await authenticateWebapp(req, admin);
    if (!app) {
      return jsonResponse({ success: false, message: 'Invalid app credentials (x-app-key or x-app-code) or disallowed origin' }, 401);
    }

    // 2. POST /sso/verify (Mode A) & 3. POST /sso/exchange (Mode B)
    if (req.method === 'POST' && (route === '/sso/verify' || route === '/sso/exchange')) {
      if (route === '/sso/verify' && app.mode !== 'A') {
        return jsonResponse({ success: false, message: '/sso/verify requires Mode A (x-app-key)' }, 403);
      }
      const body = await req.json().catch(() => ({}));
      const rawToken = String(body?.ssoToken || '').trim();
      if (!rawToken) {
        return jsonResponse({ success: false, message: 'Missing ssoToken' }, 400);
      }
      const tokenHash = await sha256Hex(rawToken);
      const nowIso = new Date().toISOString();
      // Atomic single-use token consumption (prevents TOCTOU replay)
      const { data: tok } = await admin
        .from('security_tokens')
        .update({ used_at: nowIso })
        .eq('token_type', 'SSO_HANDSHAKE')
        .eq('token_hash', tokenHash)
        .eq('webapp_id', app.id)
        .is('used_at', null)
        .gt('expires_at', nowIso)
        .select('*')
        .maybeSingle();

      if (!tok) {
        return jsonResponse(
          { success: false, code: 'INVALID_SSO_TOKEN', message: 'SSO Token ไม่ถูกต้อง ถูกใช้ไปแล้ว หรือหมดอายุ' },
          401
        );
      }

      const { data: u } = await admin
        .from('users')
        .select('id, username, email, auth_email, role, status, personnel_id, must_change_credential')
        .eq('id', tok.user_id)
        .single();
      if (!u || u.status !== 'ACTIVE') {
        return jsonResponse(
          { success: false, code: 'ACCOUNT_INACTIVE', message: 'บัญชีผู้ใช้งานถูกระงับหรือไม่พร้อมใช้งาน' },
          403
        );
      }

      const [personRes, portalAdminScope] = await Promise.all([
        u.personnel_id
          ? admin.from('v_personnel_directory').select('*').eq('id', u.personnel_id).maybeSingle()
          : Promise.resolve({ data: null }),
        resolveUserAdminScope(admin, u.id, u.role),
      ]);
      const person = personRes.data as Record<string, unknown> | null;
      if (person && person.allows_account_provision === false) {
        return jsonResponse(
          { success: false, code: 'STATUS_BLOCKED', message: 'สถานะบุคลากรไม่อนุญาตให้เข้าใช้งาน SSO' },
          403
        );
      }

      const liveAppPerm = await resolveActiveAppPermissionForUser(
        admin,
        u.id,
        u.role,
        portalAdminScope,
        app.id
      );
      if (!liveAppPerm) {
        return jsonResponse(
          { success: false, code: 'NO_APP_ACCESS', message: 'คุณไม่มีสิทธิ์เข้าใช้งานเว็บแอปย่อยนี้' },
          403
        );
      }

      let otpHash: string | null = null;
      if (route === '/sso/exchange') {
        if (!u.auth_email) {
          return jsonResponse(
            { success: false, code: 'MISSING_AUTH_EMAIL', message: 'ไม่พบอีเมลยืนยันตัวตนของบัญชีนี้ในระบบ' },
            500
          );
        }
        const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
          type: 'magiclink',
          email: u.auth_email,
        });
        otpHash = linkData?.properties?.hashed_token ?? null;
        if (linkErr || !otpHash) {
          return jsonResponse(
            {
              success: false,
              code: 'SSO_OTP_GENERATION_FAILED',
              message: `ไม่สามารถสร้างโทเคนเซสชัน SSO ได้: ${linkErr?.message || 'missing hashed_token'}`,
            },
            500
          );
        }
      }

      return jsonResponse({
        success: true,
        user: {
          id: u.id,
          username: u.username,
          email: u.email,
          role: u.role,
          status: u.status,
          personnel_id: u.personnel_id ?? null,
          must_change_credential: Boolean(u.must_change_credential),
          admin_scope: portalAdminScope,
        },
        personnel: sanitizePersonnelByScopes(person, app.scopes),
        app_permission: liveAppPerm,
        ...(route === '/sso/exchange' ? { otp_hash: otpHash } : {}),
      });
    }

    // 4. GET /me (Mode B Bearer JWT)
    if (req.method === 'GET' && route === '/me') {
      const authRes = await resolveAuthenticatedActor(req, admin);
      if (!authRes.ok) {
        return jsonResponse(
          { success: false, code: authRes.code, message: authRes.message },
          authRes.status
        );
      }
      const actor = authRes.actor;
      const [{ data: person }, resolvedAppPerm] = await Promise.all([
        actor.personnel_id
          ? admin.from('v_personnel_directory').select('*').eq('id', actor.personnel_id).maybeSingle()
          : Promise.resolve({ data: null }),
        resolveActiveAppPermissionForUser(admin, actor.id, actor.role, actor.admin_scope, app.id),
      ]);

      return jsonResponse({
        success: true,
        user: {
          id: actor.id,
          role: actor.role,
          status: actor.status,
          personnel_id: actor.personnel_id,
          must_change_credential: actor.must_change_credential,
          admin_scope: actor.admin_scope,
        },
        personnel: sanitizePersonnelByScopes(person as Record<string, unknown> | null, app.scopes),
        app_permission: resolvedAppPerm,
      });
    }

    // 5. GET /app-roles
    if (req.method === 'GET' && route === '/app-roles') {
      const { data } = await admin
        .from('webapp_roles')
        .select('id, role_code, role_name_th, description, hierarchy_level, color_hex, is_default_on_grant, is_app_admin')
        .eq('webapp_id', app.id)
        .eq('is_active', true)
        .order('hierarchy_level', { ascending: false });
      return jsonResponse({ success: true, data: data ?? [] });
    }

    // 6. GET /authorized-users (permission:read)
    if (req.method === 'GET' && route === '/authorized-users') {
      if (!app.scopes.has('permission:read')) return jsonResponse({ success: false, message: 'Missing scope permission:read' }, 403);
      const { actor, errorResponse } = await resolveModeBActor(req, admin, app, true);
      if (errorResponse) return errorResponse;
      const roleCode = url.searchParams.get('role_code');
      const minLevel = Number(url.searchParams.get('min_hierarchy_level') || 0);
      let q = admin
        .from('v_user_app_access_matrix')
        .select('*')
        .eq('webapp_id', app.id)
        .eq('is_allowed', true);
      if (roleCode) q = q.eq('role_code', roleCode);
      if (minLevel > 0) q = q.gte('hierarchy_level', minLevel);
      if (actor && actor.role === 'ADMIN' && actor.admin_scope) {
        if (actor.admin_scope.scope_level_no === 2) q = q.eq('office_id', actor.admin_scope.org_unit_id);
        else if (actor.admin_scope.scope_level_no === 3) q = q.eq('department_id', actor.admin_scope.org_unit_id);
      } else if (actor && actor.role !== 'SUPERADMIN') {
        q = q.eq('user_id', actor.id);
      }
      const { data } = await q;
      return jsonResponse({ success: true, data: data ?? [] });
    }

    // 7. GET /lookups (reference:read)
    if (req.method === 'GET' && route === '/lookups') {
      if (!app.scopes.has('reference:read')) return jsonResponse({ success: false, message: 'Missing scope reference:read' }, 403);
      const { errorResponse } = await resolveModeBActor(req, admin, app);
      if (errorResponse) return errorResponse;
      const categoryCode = url.searchParams.get('category');
      const [{ data: categories }, { data: items }] = await Promise.all([
        admin.from('lookup_categories').select('*').eq('is_active', true).order('sort_order').order('name_th'),
        admin.from('lookup_items').select('*').eq('is_active', true).order('sort_order').order('rank_order').order('name_th'),
      ]);
      const filteredCats = categoryCode ? (categories ?? []).filter((c: { code: string }) => c.code === categoryCode) : categories ?? [];
      const catIds = new Set(filteredCats.map((c: { id: string }) => c.id));
      return jsonResponse({
        success: true,
        categories: filteredCats,
        items: (items ?? []).filter((i: { category_id: string }) => catIds.has(i.category_id)),
      });
    }

    // 8. GET /org-units (reference:read)
    if (req.method === 'GET' && route === '/org-units') {
      if (!app.scopes.has('reference:read')) return jsonResponse({ success: false, message: 'Missing scope reference:read' }, 403);
      const { errorResponse } = await resolveModeBActor(req, admin, app);
      if (errorResponse) return errorResponse;
      const { data: levels } = await admin.from('org_unit_levels').select('*').order('level_no');
      const { data: units } = await admin.from('org_units').select('*').eq('is_active', true).order('sort_order').order('name_th');
      return jsonResponse({ success: true, levels: levels ?? [], data: units ?? [] });
    }

    // 9. GET /positions (position:read)
    if (req.method === 'GET' && route === '/positions') {
      if (!app.scopes.has('position:read')) return jsonResponse({ success: false, message: 'Missing scope position:read' }, 403);
      const { errorResponse } = await resolveModeBActor(req, admin, app);
      if (errorResponse) return errorResponse;
      const [{ data: types }, { data: positions }, { data: levels }, { data: allowed }] = await Promise.all([
        admin.from('position_types').select('*').eq('is_active', true).order('sort_order').order('name_th'),
        admin.from('positions').select('*').eq('is_active', true).order('sort_order').order('name_th'),
        admin.from('position_levels').select('*').eq('is_active', true).order('sort_order').order('rank_order').order('name_th'),
        admin.from('position_allowed_levels').select('*'),
      ]);
      return jsonResponse({ success: true, position_types: types ?? [], positions: positions ?? [], position_levels: levels ?? [], allowed_levels: allowed ?? [] });
    }

    // 13. GET /personnel/drivers (Deprecated — moved to Fleet sub-app schema in Migration 014)
    if (req.method === 'GET' && route === '/personnel/drivers') {
      return jsonResponse(
        {
          success: false,
          code: 'ENDPOINT_DEPRECATED',
          message: 'Endpoint /personnel/drivers ถูกย้ายไปยังระบบเว็บแอปย่อยรถราชการ (Fleet Sub-App) แล้ว',
        },
        410
      );
    }

    // 14. GET /personnel/approvers
    if (req.method === 'GET' && route === '/personnel/approvers') {
      if (!app.scopes.has('personnel:read')) return jsonResponse({ success: false, message: 'Missing scope personnel:read' }, 403);
      const { actor, errorResponse } = await resolveModeBActor(req, admin, app, true);
      if (errorResponse) return errorResponse;
      let q = admin.from('v_personnel_approvers').select('*');
      const officeId = url.searchParams.get('office_id');
      const deptId = url.searchParams.get('department_id');
      if (officeId) q = q.eq('office_id', officeId);
      if (deptId) q = q.eq('department_id', deptId);
      const scoped = applyActorScopeToQuery(q, actor, 'id', true);
      q = scoped.query;
      const { data } = await q;
      const mapped = (data ?? []).map((row: Record<string, unknown>) =>
        sanitizePersonnelByScopes(row, app.scopes)
      );
      return jsonResponse({ success: true, data: mapped });
    }

    // 15. GET /personnel/decoration-profiles (Deprecated — use /personnel/decoration-source + decoration_app schema)
    if (req.method === 'GET' && route === '/personnel/decoration-profiles') {
      return jsonResponse(
        {
          success: false,
          code: 'ENDPOINT_DEPRECATED',
          message:
            'Endpoint /personnel/decoration-profiles ถูกย้ายไปยังแอปย่อยเครื่องราชฯ แล้ว กรุณาใช้ GET /personnel/decoration-source สำหรับข้อมูล HR กลาง',
        },
        410
      );
    }

    // 16. GET /personnel/decoration-source (ROYAL_DEC — Section 4.2 Full HR & Timelines Contract)
    //     Registered BEFORE catch-all `/personnel/{id}`!
    if (req.method === 'GET' && route === '/personnel/decoration-source') {
      if (!app.scopes.has('personnel:career') || !app.scopes.has('personnel:sensitive')) {
        return jsonResponse({ success: false, message: 'Missing scopes personnel:career + personnel:sensitive' }, 403);
      }
      const { actor, errorResponse } = await resolveModeBActor(req, admin, app, true);
      if (errorResponse) return errorResponse;
      let q = admin.from('v_decoration_hr_source').select('*');
      const officeId = url.searchParams.get('office_id');
      const deptId = url.searchParams.get('department_id');
      const personId = url.searchParams.get('person_id');
      if (officeId) q = q.eq('office_id', officeId);
      if (deptId) q = q.eq('department_id', deptId);
      if (personId) q = q.eq('person_id', personId);
      const scoped = applyActorScopeToQuery(q, actor, 'person_id');
      if (scoped.empty) return jsonResponse({ success: true, data: [] });
      q = scoped.query;
      const { data, error } = await q;
      if (error) return jsonResponse({ success: false, message: error.message }, 500);
      return jsonResponse({ success: true, data: data ?? [] });
    }

    // 12. POST /personnel/batch
    if (req.method === 'POST' && route === '/personnel/batch') {
      if (!app.scopes.has('personnel:read')) return jsonResponse({ success: false, message: 'Missing scope personnel:read' }, 403);
      const { actor, errorResponse } = await resolveModeBActor(req, admin, app, true);
      if (errorResponse) return errorResponse;
      const body = await req.json().catch(() => ({}));
      const ids = Array.isArray(body?.ids) ? body.ids : [];
      if (ids.length === 0) return jsonResponse({ success: true, data: [] });
      let q = admin.from('v_personnel_directory').select('*').in('id', ids);
      const scoped = applyActorScopeToQuery(q, actor, 'id');
      if (scoped.empty) return jsonResponse({ success: true, data: [] });
      q = scoped.query;
      const { data } = await q;
      const mapped = (data ?? []).map((row: Record<string, unknown>) =>
        sanitizePersonnelByScopes(row, app.scopes)
      );
      return jsonResponse({ success: true, data: mapped });
    }

    // 10. GET /personnel
    if (req.method === 'GET' && route === '/personnel') {
      if (!app.scopes.has('personnel:read')) return jsonResponse({ success: false, message: 'Missing scope personnel:read' }, 403);
      const { actor, errorResponse } = await resolveModeBActor(req, admin, app, true);
      if (errorResponse) return errorResponse;
      let q = admin.from('v_personnel_directory').select('*');
      const officeId = url.searchParams.get('office_id')?.trim();
      const deptId = url.searchParams.get('department_id')?.trim();
      const divId = url.searchParams.get('division_id')?.trim();
      const activeOnly = url.searchParams.get('active_only') === 'true';
      if (officeId) q = q.eq('office_id', officeId);
      if (deptId) q = q.eq('department_id', deptId);
      if (divId) q = q.eq('division_id', divId);
      if (activeOnly) q = q.eq('allows_account_provision', true);

      const appLevel = await getActiveAppHierarchyLevel(admin, actor, app.id);
      if (appLevel < 90) {
        const scoped = applyActorScopeToQuery(q, actor, 'id');
        if (scoped.empty) return jsonResponse({ success: true, data: [] });
        q = scoped.query;
      }

      const rawLimit = Number(url.searchParams.get('limit') || 0);
      const hasOrgFilter = Boolean(officeId || deptId || divId);
      const effectiveLimit =
        Number.isFinite(rawLimit) && rawLimit > 0
          ? Math.min(2000, Math.max(1, Math.floor(rawLimit)))
          : hasOrgFilter
            ? 2000
            : 1000;

      const { data, error } = await q
        .order('first_name', { ascending: true })
        .order('last_name', { ascending: true })
        .limit(effectiveLimit);
      if (error) {
        return jsonResponse({ success: false, message: error.message }, 500);
      }
      const mapped = (data ?? []).map((row: Record<string, unknown>) =>
        sanitizePersonnelByScopes(row, app.scopes)
      );
      return jsonResponse({ success: true, data: mapped });
    }

    // 11. GET /personnel/{id}
    if (req.method === 'GET' && route.startsWith('/personnel/')) {
      if (!app.scopes.has('personnel:read')) return jsonResponse({ success: false, message: 'Missing scope personnel:read' }, 403);
      const { actor, errorResponse } = await resolveModeBActor(req, admin, app, true);
      if (errorResponse) return errorResponse;
      const id = route.replace('/personnel/', '');
      let q = admin.from('v_personnel_directory').select('*').eq('id', id);
      const scoped = applyActorScopeToQuery(q, actor, 'id');
      if (scoped.empty) return jsonResponse({ success: false, message: 'Personnel not found' }, 404);
      q = scoped.query;
      const { data } = await q.maybeSingle();
      if (!data) return jsonResponse({ success: false, message: 'Personnel not found' }, 404);
      return jsonResponse({
        success: true,
        data: sanitizePersonnelByScopes(data as Record<string, unknown>, app.scopes),
      });
    }

    // 17. POST /notifications/push (Mode A `x-app-key` authenticated sub-webapps)
    if (req.method === 'POST' && route === '/notifications/push') {
      if (app.mode !== 'A') {
        return jsonResponse(
          {
            success: false,
            code: 'MODE_A_REQUIRED',
            message: '/notifications/push requires Mode A (x-app-key)',
          },
          403
        );
      }

      const body = await req.json().catch(() => ({}));
      const refKey = String(body?.ref_key || '').trim();
      const title = String(body?.title || '').trim();
      if (!refKey || !title) {
        return jsonResponse(
          {
            success: false,
            code: 'INVALID_PAYLOAD',
            message: 'ref_key and title are required',
          },
          400
        );
      }

      const rawSeverity = body?.severity != null ? String(body.severity).trim().toUpperCase() : 'INFO';
      if (!['INFO', 'WARNING', 'CRITICAL'].includes(rawSeverity)) {
        return jsonResponse(
          {
            success: false,
            code: 'INVALID_SEVERITY',
            message: 'severity must be one of INFO, WARNING, CRITICAL',
          },
          400
        );
      }

      const rawMinLevel =
        body?.min_hierarchy_level !== undefined && body?.min_hierarchy_level !== null && body?.min_hierarchy_level !== ''
          ? Number(body.min_hierarchy_level)
          : 10;
      if (!Number.isInteger(rawMinLevel) || rawMinLevel < 0) {
        return jsonResponse(
          {
            success: false,
            code: 'INVALID_MIN_HIERARCHY_LEVEL',
            message: 'min_hierarchy_level must be a non-negative integer',
          },
          400
        );
      }

      const targetUserId = body?.target_user_id ? String(body.target_user_id).trim() || null : null;
      if (targetUserId && !UUID_RE.test(targetUserId)) {
        return jsonResponse(
          {
            success: false,
            code: 'INVALID_TARGET_USER_ID',
            message: 'target_user_id must be a valid UUID',
          },
          400
        );
      }
      const message = body?.message != null ? String(body.message).trim() || null : null;
      const actionPath = body?.action_path != null ? String(body.action_path).trim() || null : null;
      if (actionPath && (!actionPath.startsWith('/') || actionPath.startsWith('//'))) {
        return jsonResponse(
          {
            success: false,
            code: 'INVALID_ACTION_PATH',
            message: 'action_path must be a relative path starting with /',
          },
          400
        );
      }
      const rawExpiresAt = body?.expires_at ? String(body.expires_at).trim() : null;
      if (rawExpiresAt && Number.isNaN(Date.parse(rawExpiresAt))) {
        return jsonResponse(
          {
            success: false,
            code: 'INVALID_EXPIRES_AT',
            message: 'expires_at must be a valid ISO timestamp',
          },
          400
        );
      }

      const normalizedAppCode = app.app_code.toUpperCase();
      const nowIso = new Date().toISOString();

      let findQuery = admin
        .from('webapp_notifications')
        .select('id')
        .eq('app_code', normalizedAppCode)
        .eq('ref_key', refKey);
      findQuery = targetUserId
        ? findQuery.eq('target_user_id', targetUserId)
        : findQuery.is('target_user_id', null);

      const { data: existing, error: findErr } = await findQuery.maybeSingle();
      if (findErr) {
        return jsonResponse({ success: false, message: findErr.message }, 500);
      }

      if (existing?.id) {
        const { error: updErr } = await admin
          .from('webapp_notifications')
          .update({
            webapp_id: app.id,
            min_hierarchy_level: rawMinLevel,
            severity: rawSeverity,
            title,
            message,
            action_path: actionPath,
            expires_at: rawExpiresAt,
            created_at: nowIso,
          })
          .eq('id', existing.id);
        if (updErr) {
          return jsonResponse({ success: false, message: updErr.message }, 500);
        }
        return jsonResponse({ success: true, id: existing.id });
      }

      const { data: inserted, error: insErr } = await admin
        .from('webapp_notifications')
        .insert({
          webapp_id: app.id,
          app_code: normalizedAppCode,
          target_user_id: targetUserId,
          min_hierarchy_level: rawMinLevel,
          ref_key: refKey,
          severity: rawSeverity,
          title,
          message,
          action_path: actionPath,
          expires_at: rawExpiresAt,
        })
        .select('id')
        .single();

      if (insErr) {
        // Handle concurrent race on partial unique index by retrying update
        if (insErr.code === '23505') {
          let retryQuery = admin
            .from('webapp_notifications')
            .select('id')
            .eq('app_code', normalizedAppCode)
            .eq('ref_key', refKey);
          retryQuery = targetUserId
            ? retryQuery.eq('target_user_id', targetUserId)
            : retryQuery.is('target_user_id', null);
          const { data: raced } = await retryQuery.maybeSingle();
          if (raced?.id) {
            const { error: retryUpdErr } = await admin
              .from('webapp_notifications')
              .update({
                webapp_id: app.id,
                min_hierarchy_level: rawMinLevel,
                severity: rawSeverity,
                title,
                message,
                action_path: actionPath,
                expires_at: rawExpiresAt,
                created_at: nowIso,
              })
              .eq('id', raced.id);
            if (retryUpdErr) {
              return jsonResponse({ success: false, message: retryUpdErr.message }, 500);
            }
            return jsonResponse({ success: true, id: raced.id });
          }
        }
        if (insErr.code === '23503') {
          return jsonResponse(
            {
              success: false,
              code: 'TARGET_USER_NOT_FOUND',
              message: 'target_user_id does not reference an existing user',
            },
            400
          );
        }
        return jsonResponse({ success: false, message: insErr.message }, 500);
      }

      return jsonResponse({ success: true, id: inserted.id });
    }

    return jsonResponse({ success: false, message: `Endpoint ${req.method} ${route} not found` }, 404);
  } catch (err) {
    return jsonResponse({ success: false, message: String(err) }, 500);
  }
});
