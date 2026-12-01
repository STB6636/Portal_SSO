import { useEffect, useMemo, useRef, useState } from 'react';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import { ThaiDatePicker, focusInvalidThaiDateInput } from '@/components/common/ThaiDatePicker';
import { appAccessService, type AppAccessMatrixRow } from '@/services/appAccessService';
import { useScopedPermissions } from '@/hooks/useScopedPermissions';
import { extractBangkokIsoDate, isoDateToBangkokEndOfDayIso } from '@/lib/thaiDate';
import { flattenOrgUnitsInTreeOrder } from '@/lib/masterDataSort';
import { formatOrgDisplay } from '@/lib/positionFormatter';
import { useUiStore } from '@/stores/useUiStore';
import type { ScopedUserViewRow } from '@/services/userService';
import type { AdminScopeLevelNo, OrgUnitRow } from '@/types/database.types';
import type { WebappWithRoles } from '@/types/domain.types';

interface UserAppDrawerProps {
  open: boolean;
  user: ScopedUserViewRow | null;
  webapps: WebappWithRoles[];
  existingPermissions: AppAccessMatrixRow[];
  orgUnits?: OrgUnitRow[];
  onClose: () => void;
  onSaved: () => void;
}

interface AppPermDraft {
  is_allowed: boolean;
  webapp_role_id: string;
  expires_at: string;
  note: string;
  scope_level_no: AdminScopeLevelNo;
  org_unit_id: string;
  dirty: boolean;
}

function getDefaultAdminScope(
  user: ScopedUserViewRow,
  existing?: AppAccessMatrixRow
): { scope_level_no: AdminScopeLevelNo; org_unit_id: string } {
  if (existing?.scope_level_no && existing?.scope_org_unit_id) {
    return {
      scope_level_no: existing.scope_level_no,
      org_unit_id: existing.scope_org_unit_id,
    };
  }
  if (user.scope_level_no && user.scope_org_unit_id) {
    return {
      scope_level_no: user.scope_level_no,
      org_unit_id: user.scope_org_unit_id,
    };
  }
  if (user.department_id) {
    return { scope_level_no: 3, org_unit_id: user.department_id };
  }
  if (user.office_id) {
    return { scope_level_no: 2, org_unit_id: user.office_id };
  }
  return { scope_level_no: 2, org_unit_id: '' };
}

export function UserAppDrawer({
  open,
  user,
  webapps,
  existingPermissions,
  orgUnits = [],
  onClose,
  onSaved,
}: UserAppDrawerProps) {
  const { isSuperAdmin } = useScopedPermissions();
  const showToast = useUiStore((s) => s.showToast);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [drafts, setDrafts] = useState<Record<string, AppPermDraft>>({});
  const [invalidApps, setInvalidApps] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  const flattenedOrgUnits = useMemo(
    () => flattenOrgUnitsInTreeOrder(orgUnits, { activeOnly: true }),
    [orgUnits]
  );
  const lv2Nodes = useMemo(
    () => flattenedOrgUnits.filter((n) => n.unit.level_no === 2),
    [flattenedOrgUnits]
  );
  const lv3Nodes = useMemo(
    () => flattenedOrgUnits.filter((n) => n.unit.level_no === 3),
    [flattenedOrgUnits]
  );

  useEffect(() => {
    if (!open || !user) return;
    const permByApp = new Map<string, AppAccessMatrixRow>();
    for (const p of existingPermissions) {
      if (p.user_id === user.id) permByApp.set(p.webapp_id, p);
    }

    const next: Record<string, AppPermDraft> = {};
    for (const app of webapps) {
      const existing = permByApp.get(app.id);
      const grantableRoles = (app.roles || []).filter(
        (r) => r.is_active && (isSuperAdmin || r.allow_scoped_admin_grant)
      );
      const defaultRole =
        grantableRoles.find((r) => r.is_default_on_grant) || grantableRoles[0] || app.roles?.[0];
      const defaultScope = getDefaultAdminScope(user, existing);
      next[app.id] = {
        is_allowed: existing ? existing.is_allowed : false,
        webapp_role_id: existing?.webapp_role_id || defaultRole?.id || '',
        expires_at: extractBangkokIsoDate(existing?.expires_at),
        note: existing?.note || '',
        scope_level_no: defaultScope.scope_level_no,
        org_unit_id: defaultScope.org_unit_id,
        dirty: false,
      };
    }
    setDrafts(next);
    setInvalidApps({});
  }, [open, user, webapps, existingPermissions, isSuperAdmin]);

  if (!user) return null;

  const findRoleCode = (webappId: string, roleId: string): string => {
    const app = webapps.find((w) => w.id === webappId);
    const role = (app?.roles || []).find((r) => r.id === roleId);
    return (role?.role_code || '').trim().toUpperCase();
  };

  const handleSaveAll = async () => {
    const invalidInput = focusInvalidThaiDateInput(contentRef.current);
    const hasInvalidDate = Boolean(invalidInput) || Object.values(invalidApps).some(Boolean);
    if (hasInvalidDate) {
      showToast('พบวันหมดอายุสิทธิ์ (พ.ศ.) ที่ไม่ถูกต้อง กรุณาแก้ไขให้ถูกต้องหรือล้างค่าก่อนบันทึก', 'error');
      return;
    }

    const dirtyApps = Object.entries(drafts).filter(([, d]) => d.dirty && d.webapp_role_id);
    if (dirtyApps.length === 0) {
      onClose();
      return;
    }

    // Validate per-webapp Admin visibility scope
    for (const [webappId, d] of dirtyApps) {
      const roleCode = findRoleCode(webappId, d.webapp_role_id);
      if (d.is_allowed && roleCode === 'ADMIN' && !d.org_unit_id) {
        const appName = webapps.find((w) => w.id === webappId)?.name || 'เว็บแอปย่อย';
        showToast(
          `สิทธิ์ Admin ของ "${appName}" บังคับต้องระบุขอบเขตการมองเห็น (สำนักงาน/กอง หรือ ส่วน/ฝ่าย)`,
          'warning'
        );
        return;
      }
    }

    setSaving(true);
    try {
      for (const [webappId, d] of dirtyApps) {
        const roleCode = findRoleCode(webappId, d.webapp_role_id);
        const isScopedAppAdmin = d.is_allowed && roleCode === 'ADMIN';
        await appAccessService.bulkGrant({
          webappId,
          webappRoleId: d.webapp_role_id,
          userIds: [user.id],
          isAllowed: d.is_allowed,
          expiresAt: isoDateToBangkokEndOfDayIso(d.expires_at),
          note: d.note.trim() || null,
          scopeLevelNo: isScopedAppAdmin ? d.scope_level_no : null,
          orgUnitId: isScopedAppAdmin ? d.org_unit_id : null,
        });
      }
      showToast(`บันทึกสิทธิ์เว็บแอปของ ${user.full_name || user.username} เรียบร้อย`, 'success');
      onSaved();
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ไม่สามารถบันทึกสิทธิ์เว็บแอปได้', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ResponsiveModal
      open={open}
      onClose={onClose}
      title={`กำหนดสิทธิ์เว็บแอป: ${user.full_name || user.username}`}
      subtitle={formatOrgDisplay({ officeName: user.office_name, departmentName: user.department_name }).full || '-'}
      icon="fa-shield-halved"
      maxWidthClass="max-w-2xl"
      footer={
        <>
          <button type="button" onClick={onClose} className="bma-btn-outline">
            ยกเลิก
          </button>
          <button type="button" disabled={saving} onClick={() => void handleSaveAll()} className="bma-btn-primary">
            <i className={`fa-solid ${saving ? 'fa-spinner fa-spin' : 'fa-check'} mr-1.5`} />
            บันทึกสิทธิ์ทั้งหมด
          </button>
        </>
      }
    >
      <div ref={contentRef} className="space-y-3">
        {webapps.map((app) => {
          const d = drafts[app.id];
          if (!d) return null;
          const grantableRoles = (app.roles || []).filter(
            (r) => r.is_active && (isSuperAdmin || r.allow_scoped_admin_grant)
          );
          const lockedBySuperAdmin =
            !isSuperAdmin &&
            d.webapp_role_id &&
            !grantableRoles.some((r) => r.id === d.webapp_role_id);
          const selectedRoleCode = findRoleCode(app.id, d.webapp_role_id);
          const needsAdminScope = d.is_allowed && selectedRoleCode === 'ADMIN';
          const scopeNodes = d.scope_level_no === 2 ? lv2Nodes : lv3Nodes;

          return (
            <div
              key={app.id}
              className={`rounded-xl border p-3.5 space-y-3 transition ${
                d.is_allowed
                  ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/30'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-9 h-9 rounded-xl text-white flex items-center justify-center shrink-0"
                    style={{ backgroundColor: app.color || '#00744B' }}
                  >
                    <i className={`fa-solid ${app.icon || 'fa-window-maximize'} text-sm`} />
                  </span>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-800 dark:text-slate-100 truncate">
                      {app.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">{app.app_code}</div>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    disabled={Boolean(lockedBySuperAdmin)}
                    checked={d.is_allowed}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [app.id]: { ...(prev[app.id] ?? d), is_allowed: e.target.checked, dirty: true },
                      }))
                    }
                  />
                  {d.is_allowed ? (
                    <span className="text-emerald-700 dark:text-emerald-400">อนุญาตใช้งาน</span>
                  ) : (
                    <span className="text-slate-400">ปิดสิทธิ์</span>
                  )}
                </label>
              </div>

              {lockedBySuperAdmin ? (
                <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 rounded-lg">
                  <i className="fa-solid fa-lock mr-1.5" />
                  ผู้ใช้นี้ถือสิทธิ์ระดับสูงของแอปซึ่งแก้ไขได้เฉพาะ SUPERADMIN เท่านั้น
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500 block mb-1">
                      ระดับสิทธิ์ภายในแอป
                    </label>
                    <select
                      className="bma-input text-xs py-1.5"
                      value={d.webapp_role_id}
                      onChange={(e) => {
                        const nextRoleId = e.target.value;
                        const nextCode = findRoleCode(app.id, nextRoleId);
                        setDrafts((prev) => {
                          const current = prev[app.id] ?? d;
                          const fallbackScope =
                            nextCode === 'ADMIN' && !current.org_unit_id
                              ? getDefaultAdminScope(user)
                              : null;
                          return {
                            ...prev,
                            [app.id]: {
                              ...current,
                              webapp_role_id: nextRoleId,
                              scope_level_no: fallbackScope?.scope_level_no ?? current.scope_level_no,
                              org_unit_id: fallbackScope?.org_unit_id ?? current.org_unit_id,
                              dirty: true,
                            },
                          };
                        });
                      }}
                    >
                      {grantableRoles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.role_name_th} ({r.role_code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500 block mb-1">
                      วันหมดอายุสิทธิ์ (พ.ศ. — ถ้ามี)
                    </label>
                    <ThaiDatePicker
                      compact
                      value={d.expires_at}
                      onChange={(iso) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [app.id]: { ...(prev[app.id] ?? d), expires_at: iso, dirty: true },
                        }))
                      }
                      onInvalidChange={(invalid) =>
                        setInvalidApps((prev) => ({ ...prev, [app.id]: invalid }))
                      }
                      placeholder="วว/ดด/พ.ศ."
                    />
                  </div>

                  {needsAdminScope && (
                    <div className="sm:col-span-2 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-bold text-amber-900 dark:text-amber-200">
                          <i className="fa-solid fa-sitemap mr-1.5" />
                          ขอบเขตการมองเห็นของ Admin ในแอปนี้ *
                        </label>
                        <span className="text-[10px] text-amber-700 dark:text-amber-300">
                          กำหนดแยกอิสระรายเว็บแอป
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setDrafts((prev) => ({
                              ...prev,
                              [app.id]: {
                                ...(prev[app.id] ?? d),
                                scope_level_no: 2,
                                org_unit_id: '',
                                dirty: true,
                              },
                            }))
                          }
                          className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold border transition ${
                            d.scope_level_no === 2
                              ? 'bg-[#00744B] text-white border-[#00744B]'
                              : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          สำนักงาน/กอง (Lv2)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDrafts((prev) => ({
                              ...prev,
                              [app.id]: {
                                ...(prev[app.id] ?? d),
                                scope_level_no: 3,
                                org_unit_id: '',
                                dirty: true,
                              },
                            }))
                          }
                          className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold border transition ${
                            d.scope_level_no === 3
                              ? 'bg-[#00744B] text-white border-[#00744B]'
                              : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          ส่วน/ฝ่าย (Lv3)
                        </button>
                      </div>
                      <div>
                        <select
                          aria-label={`ขอบเขตสังกัดของ Admin สำหรับ ${app.name}`}
                          className="bma-input text-xs py-1.5"
                          value={d.org_unit_id}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [app.id]: {
                                ...(prev[app.id] ?? d),
                                org_unit_id: e.target.value,
                                dirty: true,
                              },
                            }))
                          }
                        >
                          <option value="">
                            -- เลือก{d.scope_level_no === 2 ? 'สำนักงาน/กอง' : 'ส่วน/ฝ่าย'}ที่ดูแล --
                          </option>
                          {scopeNodes.map(({ unit: u, parentName }) => {
                            const label =
                              d.scope_level_no === 3 && parentName
                                ? `${u.name_th} (${parentName})`
                                : u.name_th;
                            return (
                              <option key={u.id} value={u.id}>
                                {label}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>
                  )}

                  <div className="sm:col-span-2">
                    <label className="text-[11px] font-semibold text-slate-500 block mb-1">
                      หมายเหตุ (Note)
                    </label>
                    <input
                      type="text"
                      className="bma-input text-xs py-1.5"
                      value={d.note}
                      placeholder="ระบุเหตุผลหรือคำสั่งแต่งตั้ง..."
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [app.id]: { ...(prev[app.id] ?? d), note: e.target.value, dirty: true },
                        }))
                      }
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </ResponsiveModal>
  );
}
