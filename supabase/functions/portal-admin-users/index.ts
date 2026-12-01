import { handleCorsPreflight, jsonResponse } from '../_shared/cors.ts';
import { createAdminClient, resolveAuthenticatedActor } from '../_shared/auth.ts';
import { isPersonnelInActorScope } from '../_shared/scopeGuard.ts';
import { generateRandomToken, sha256Hex } from '../_shared/crypto.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  const admin = createAdminClient();
  const authRes = await resolveAuthenticatedActor(req, admin);
  if (!authRes.ok) {
    return jsonResponse(
      { success: false, code: authRes.code, message: authRes.message },
      authRes.status
    );
  }
  const actor = authRes.actor;
  if (!['SUPERADMIN', 'ADMIN'].includes(actor.role)) {
    return jsonResponse(
      {
        success: false,
        code: 'FORBIDDEN_ROLE',
        message: 'เฉพาะผู้ดูแลระบบเท่านั้นที่สามารถจัดการบัญชีผู้ใช้งานได้',
      },
      403
    );
  }

  const url = new URL(req.url);
  const action = url.pathname.split('/').filter(Boolean).pop() || '';

  try {
    if ((action === 'provision' || action === 'provision-bulk') && req.method === 'POST') {
      const body = await req.json();
      const personnelIds: string[] = Array.isArray(body.personnel_ids)
        ? body.personnel_ids
        : body.personnel_id
          ? [body.personnel_id]
          : [];

      let created = 0;
      const skipped: Array<{ personnel_id: string; reason: string }> = [];

      for (const pid of personnelIds.slice(0, 25)) {
        const inScope = await isPersonnelInActorScope(admin, actor, pid);
        if (!inScope) {
          skipped.push({ personnel_id: pid, reason: 'OUT_OF_ADMIN_SCOPE' });
          continue;
        }

        const { data: person } = await admin
          .from('v_personnel_directory')
          .select('id, cid, email, allows_account_provision, has_user_account')
          .eq('id', pid)
          .maybeSingle();

        if (!person || person.has_user_account) {
          skipped.push({ personnel_id: pid, reason: 'ALREADY_EXISTS_OR_NOT_FOUND' });
          continue;
        }
        if (!person.allows_account_provision) {
          skipped.push({ personnel_id: pid, reason: 'STATUS_BLOCKS_PROVISION' });
          continue;
        }

        const cid = String(person.cid).replace(/\D/g, '');
        const initialPassword = cid.slice(-6);
        const authEmail = person.email ? String(person.email).toLowerCase() : `${cid}@portal-sso.local`;

        const { data: authCreated, error: authErr } = await admin.auth.admin.createUser({
          email: authEmail,
          password: initialPassword,
          email_confirm: true,
          user_metadata: { username: cid, role: 'USER' },
        });
        if (authErr || !authCreated?.user) {
          skipped.push({ personnel_id: pid, reason: authErr?.message || 'AUTH_CREATE_FAILED' });
          continue;
        }

        const { error: userInsertErr } = await admin.from('users').insert({
          id: authCreated.user.id,
          personnel_id: pid,
          username: cid,
          email: person.email || null,
          auth_email: authEmail,
          role: 'USER',
          status: 'ACTIVE',
          must_change_credential: true,
          account_source: 'AUTO_PROVISION',
          approved_by: actor.id,
          approved_at: new Date().toISOString(),
        });

        if (userInsertErr) {
          // Rollback orphan auth.users account if public.users insert fails
          await admin.auth.admin.deleteUser(authCreated.user.id).catch(() => {});
          skipped.push({ personnel_id: pid, reason: `USER_INSERT_FAILED: ${userInsertErr.message}` });
          continue;
        }

        // Default-Deny policy: newly provisioned accounts start with 0 sub-webapp permissions
        // until explicitly granted by SUPERADMIN or scoped ADMIN via /admin/app-access.
        created += 1;
      }

      return jsonResponse({ success: true, created, skipped });
    }

    if (action === 'toggle-status' && req.method === 'POST') {
      const { user_id, status } = await req.json();
      const { data: target } = await admin.from('users').select('id, role, personnel_id').eq('id', user_id).single();
      if (!target) return jsonResponse({ success: false, message: 'User not found' }, 404);

      if (actor.role === 'ADMIN') {
        if (target.role !== 'USER' || !target.personnel_id || !(await isPersonnelInActorScope(admin, actor, target.personnel_id))) {
          return jsonResponse({ success: false, message: 'OUT_OF_ADMIN_SCOPE' }, 403);
        }
      }

      await admin.from('users').update({ status }).eq('id', user_id);
      return jsonResponse({ success: true });
    }

    if (action === 'rotate-webapp-key' && req.method === 'POST') {
      if (actor.role !== 'SUPERADMIN') {
        return jsonResponse({ success: false, message: 'Only SUPERADMIN can rotate API keys' }, 403);
      }
      const { webapp_id } = await req.json();
      if (!webapp_id) return jsonResponse({ success: false, message: 'webapp_id is required' }, 400);

      const rawKey = `psso_${generateRandomToken(28)}`;
      const keyHash = await sha256Hex(rawKey);
      const keyPrefix = rawKey.slice(0, 12);

      const { error: updErr } = await admin
        .from('webapps')
        .update({ api_key_hash: keyHash, api_key_prefix: keyPrefix })
        .eq('id', webapp_id);
      if (updErr) return jsonResponse({ success: false, message: updErr.message }, 500);

      return jsonResponse({ success: true, api_key: rawKey, api_key_prefix: keyPrefix });
    }

    if (action === 'delete-user' && req.method === 'POST') {
      if (actor.role !== 'SUPERADMIN') {
        return jsonResponse(
          {
            success: false,
            code: 'FORBIDDEN_ROLE',
            message: 'เฉพาะผู้ดูแลระบบสูงสุด (SUPERADMIN) เท่านั้นที่สามารถลบบัญชีผู้ใช้งานได้',
          },
          403
        );
      }

      const body = await req.json().catch(() => ({}));
      const userId = String(body?.user_id || '').trim();
      if (!userId) {
        return jsonResponse(
          { success: false, code: 'MISSING_USER_ID', message: 'กรุณาระบุ user_id' },
          400
        );
      }
      if (!UUID_RE.test(userId)) {
        return jsonResponse(
          { success: false, code: 'INVALID_USER_ID', message: 'รูปแบบ user_id ไม่ถูกต้อง' },
          400
        );
      }
      if (userId === actor.id) {
        return jsonResponse(
          {
            success: false,
            code: 'CANNOT_DELETE_SELF',
            message: 'ไม่สามารถลบบัญชีผู้ใช้งานของตนเองได้',
          },
          400
        );
      }

      const { data: target, error: targetErr } = await admin
        .from('users')
        .select('id, role, status, username, personnel_id')
        .eq('id', userId)
        .maybeSingle();
      if (targetErr) {
        return jsonResponse({ success: false, message: targetErr.message }, 500);
      }
      if (!target) {
        return jsonResponse(
          { success: false, code: 'USER_NOT_FOUND', message: 'ไม่พบบัญชีผู้ใช้งานที่ต้องการลบ' },
          404
        );
      }

      if (target.role === 'SUPERADMIN' && target.status === 'ACTIVE') {
        const { count, error: countErr } = await admin
          .from('users')
          .select('id', { count: 'exact', head: true })
          .eq('role', 'SUPERADMIN')
          .eq('status', 'ACTIVE');
        if (countErr) {
          return jsonResponse({ success: false, message: countErr.message }, 500);
        }
        if ((count ?? 0) <= 1) {
          return jsonResponse(
            {
              success: false,
              code: 'LAST_SUPERADMIN',
              message: 'ไม่สามารถลบบัญชีผู้ดูแลระบบสูงสุดคนสุดท้ายได้',
            },
            400
          );
        }
      }

      const { error: delAuthErr } = await admin.auth.admin.deleteUser(userId);
      if (delAuthErr) {
        return jsonResponse(
          { success: false, code: 'DELETE_USER_FAILED', message: delAuthErr.message },
          500
        );
      }

      await admin.from('audit_logs').insert({
        actor_user_id: actor.id,
        action: 'DELETE_USER',
        entity_type: 'users',
        entity_id: userId,
        detail: {
          username: target.username,
          role: target.role,
          personnel_id: target.personnel_id ?? null,
        },
      });

      return jsonResponse({ success: true, deleted_user_id: userId });
    }

    if (action === 'delete-personnel' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const personnelId = String(body?.personnel_id || '').trim();
      if (!personnelId) {
        return jsonResponse(
          { success: false, code: 'MISSING_PERSONNEL_ID', message: 'กรุณาระบุ personnel_id' },
          400
        );
      }
      if (!UUID_RE.test(personnelId)) {
        return jsonResponse(
          { success: false, code: 'INVALID_PERSONNEL_ID', message: 'รูปแบบ personnel_id ไม่ถูกต้อง' },
          400
        );
      }

      if (actor.personnel_id && actor.personnel_id === personnelId) {
        return jsonResponse(
          {
            success: false,
            code: 'CANNOT_DELETE_SELF',
            message: 'ไม่สามารถลบข้อมูลบุคลากรและบัญชีของตนเองได้',
          },
          400
        );
      }

      if (actor.role === 'ADMIN') {
        const inScope = await isPersonnelInActorScope(admin, actor, personnelId);
        if (!inScope) {
          return jsonResponse(
            {
              success: false,
              code: 'OUT_OF_ADMIN_SCOPE',
              message: 'บุคลากรนี้อยู่นอกขอบเขตความรับผิดชอบของคุณ',
            },
            403
          );
        }
      }

      const { data: person, error: personErr } = await admin
        .from('personnel')
        .select('id')
        .eq('id', personnelId)
        .maybeSingle();
      if (personErr) {
        return jsonResponse({ success: false, message: personErr.message }, 500);
      }
      if (!person) {
        return jsonResponse(
          { success: false, code: 'PERSONNEL_NOT_FOUND', message: 'ไม่พบข้อมูลบุคลากรที่ต้องการลบ' },
          404
        );
      }

      const { data: linkedUser, error: linkedErr } = await admin
        .from('users')
        .select('id, role, status, username')
        .eq('personnel_id', personnelId)
        .maybeSingle();
      if (linkedErr) {
        return jsonResponse({ success: false, message: linkedErr.message }, 500);
      }

      if (linkedUser) {
        if (linkedUser.id === actor.id) {
          return jsonResponse(
            {
              success: false,
              code: 'CANNOT_DELETE_SELF',
              message: 'ไม่สามารถลบข้อมูลบุคลากรและบัญชีของตนเองได้',
            },
            400
          );
        }
        if (actor.role === 'ADMIN' && linkedUser.role !== 'USER') {
          return jsonResponse(
            {
              success: false,
              code: 'FORBIDDEN_TARGET_ROLE',
              message: 'ผู้ดูแลระบบไม่สามารถลบบุคลากรที่เชื่อมโยงกับบัญชีระดับ ADMIN หรือ SUPERADMIN ได้',
            },
            403
          );
        }
        if (linkedUser.role === 'SUPERADMIN' && linkedUser.status === 'ACTIVE') {
          const { count, error: countErr } = await admin
            .from('users')
            .select('id', { count: 'exact', head: true })
            .eq('role', 'SUPERADMIN')
            .eq('status', 'ACTIVE');
          if (countErr) {
            return jsonResponse({ success: false, message: countErr.message }, 500);
          }
          if ((count ?? 0) <= 1) {
            return jsonResponse(
              {
                success: false,
                code: 'LAST_SUPERADMIN',
                message: 'ไม่สามารถลบบัญชีผู้ดูแลระบบสูงสุดคนสุดท้ายได้',
              },
              400
            );
          }
        }
      }

      const { error: delPersErr } = await admin
        .from('personnel')
        .delete()
        .eq('id', personnelId);
      if (delPersErr) {
        const status = delPersErr.code === '23503' ? 409 : 500;
        const code = delPersErr.code === '23503' ? 'PERSONNEL_IN_USE' : 'DELETE_PERSONNEL_FAILED';
        return jsonResponse(
          { success: false, code, message: delPersErr.message },
          status
        );
      }

      if (linkedUser) {
        const { error: delAuthErr } = await admin.auth.admin.deleteUser(linkedUser.id);
        if (delAuthErr) {
          return jsonResponse(
            {
              success: false,
              code: 'DELETE_LINKED_USER_FAILED',
              message: `ลบข้อมูลบุคลากรแล้ว แต่ไม่สามารถลบบัญชีผู้ใช้ที่เชื่อมโยงได้: ${delAuthErr.message}`,
            },
            500
          );
        }
      }

      await admin.from('audit_logs').insert({
        actor_user_id: actor.id,
        action: linkedUser ? 'DELETE_PERSONNEL_WITH_USER' : 'DELETE_PERSONNEL',
        entity_type: 'personnel',
        entity_id: personnelId,
        detail: {
          deleted_user_id: linkedUser?.id ?? null,
          deleted_username: linkedUser?.username ?? null,
        },
      });

      return jsonResponse({
        success: true,
        deleted_personnel_id: personnelId,
        deleted_user_id: linkedUser?.id ?? null,
      });
    }

    return jsonResponse({ success: false, message: 'Unknown action' }, 404);
  } catch (err) {
    return jsonResponse({ success: false, message: String(err) }, 500);
  }
});
