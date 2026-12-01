import { useEffect, useMemo, useRef, useState } from 'react';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import { DriveImage } from '@/components/common/DriveImage';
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
  raw_expires_at: string | null;
  expires_edited: boolean;
  note: string;
  scope_level_no: AdminScopeLevelNo;
  org_unit_id: string;
  dirty: boolean;
}

function isPermissionActive(p: { is_allowed: boolean; expires_at?: string | null } | null | undefined): boolean {
  if (!p || p.is_allowed !== true) return false;
  if (!p.expires_at) return true;
  return new Date(p.expires_at).getTime() > Date.now();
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
  const [selectedAppId, setSelectedAppId] = useState<string>('');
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
        raw_expires_at: existing?.expires_at ?? null,
        expires_edited: false,
        note: existing?.note || '',
        scope_level_no: defaultScope.scope_level_no,
        org_unit_id: defaultScope.org_unit_id,
        dirty: false,
      };
    }
    setDrafts(next);
    setSelectedAppId(webapps[0]?.id || '');
    setInvalidApps({});
  }, [open, user, webapps, existingPermissions, isSuperAdmin]);

  if (!user) return null;

  const findRole = (webappId: string, roleId: string) => {
    const app = webapps.find((w) => w.id === webappId);
    return (app?.roles || []).find((r) => r.id === roleId) ?? null;
  };

  const findRoleCode = (webappId: string, roleId: string): string => {
    const role = findRole(webappId, roleId);
    return (role?.role_code || '').trim().toUpperCase();
  };

  const isDraftActive = (d: AppPermDraft | undefined): boolean => {
    if (!d) return false;
    const effectiveExpiresAt = d.expires_edited
      ? isoDateToBangkokEndOfDayIso(d.expires_at)
      : d.raw_expires_at;
    return isPermissionActive({
      is_allowed: d.is_allowed,
      expires_at: effectiveExpiresAt,
    });
  };

  const activeCount = webapps.reduce((acc, app) => acc + (isDraftActive(drafts[app.id]) ? 1 : 0), 0);
  const dirtyCount = Object.values(drafts).filter((d) => d.dirty).length;
  const selectedApp = webapps.find((w) => w.id === selectedAppId) ?? webapps[0] ?? null;
  const selectedDraft = selectedApp ? drafts[selectedApp.id] : undefined;

  const handleSelectApp = (nextAppId: string) => {
    if (nextAppId === selectedAppId) return;
    const invalidInput = focusInvalidThaiDateInput(contentRef.current);
    if (invalidInput || (selectedAppId && invalidApps[selectedAppId])) {
      showToast(
        'พบวันหมดอายุสิทธิ์ (พ.ศ.) ที่ไม่ถูกต้อง กรุณาแก้ไขให้ถูกต้องหรือล้างค่าก่อนเปลี่ยนเว็บแอป',
        'error'
      );
      return;
    }
    setSelectedAppId(nextAppId);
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
        setSelectedAppId(webappId);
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

  // Selected app computed state
  const selectedGrantableRoles = selectedApp
    ? (selectedApp.roles || []).filter(
        (r) => r.is_active && (isSuperAdmin || r.allow_scoped_admin_grant)
      )
    : [];
  const selectedLockedBySuperAdmin = Boolean(
    selectedApp &&
      selectedDraft &&
      !isSuperAdmin &&
      selectedDraft.webapp_role_id &&
      !selectedGrantableRoles.some((r) => r.id === selectedDraft.webapp_role_id)
  );
  const selectedRoleCode =
    selectedApp && selectedDraft ? findRoleCode(selectedApp.id, selectedDraft.webapp_role_id) : '';
  const selectedNeedsAdminScope = Boolean(
    selectedDraft?.is_allowed && selectedRoleCode === 'ADMIN'
  );
  const selectedScopeNodes = selectedDraft?.scope_level_no === 2 ? lv2Nodes : lv3Nodes;
  const selectedIsActive = isDraftActive(selectedDraft);

  return (
    <ResponsiveModal
      open={open}
      onClose={onClose}
      title={`กำหนดสิทธิ์เว็บแอป: ${user.full_name || user.username}`}
      subtitle={`${formatOrgDisplay({ officeName: user.office_name, departmentName: user.department_name }).full || '-'} · @${user.username}`}
      icon="fa-shield-halved"
      maxWidthClass="max-w-3xl"
      footer={
        <>
          <button type="button" onClick={onClose} className="bma-btn-outline">
            ยกเลิก
          </button>
          <button type="button" disabled={saving} onClick={() => void handleSaveAll()} className="bma-btn-primary">
            <i className={`fa-solid ${saving ? 'fa-spinner fa-spin' : 'fa-check'} mr-1.5`} />
            บันทึกสิทธิ์ทั้งหมด{dirtyCount > 0 ? ` (${dirtyCount})` : ''}
          </button>
        </>
      }
    >
      <div ref={contentRef} className="space-y-4">
        {webapps.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-400">
            ยังไม่มีเว็บแอปย่อยที่เปิดใช้งานในระบบ
          </div>
        ) : (
          <>
            {/* Top Section: Webapp Icon Grid */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-bold text-slate-700 dark:text-slate-200">
                  <i className="fa-solid fa-table-cells-large mr-1.5 text-[#00744B]" />
                  เลือกเว็บแอปย่อยเพื่อกำหนดสิทธิ์
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  เปิดสิทธิ์แล้ว{' '}
                  <strong className="text-[#00744B] dark:text-emerald-400">
                    {activeCount} / {webapps.length}
                  </strong>{' '}
                  แอป
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {webapps.map((app) => {
                  const d = drafts[app.id];
                  if (!d) return null;
                  const active = isDraftActive(d);
                  const expired = d.is_allowed && !active;
                  const isSelected = selectedApp?.id === app.id;
                  const roleObj = findRole(app.id, d.webapp_role_id);
                  const roleLabel =
                    roleObj?.role_code === 'SUPERADMIN'
                      ? 'SuperAdmin'
                      : roleObj?.role_code === 'ADMIN'
                        ? 'Admin'
                        : roleObj?.role_code === 'USER'
                          ? 'User'
                          : roleObj?.role_name_th || 'User';

                  return (
                    <button
                      key={app.id}
                      type="button"
                      onClick={() => handleSelectApp(app.id)}
                      className={`relative flex flex-col items-center text-center rounded-2xl border p-3 transition-all cursor-pointer ${
                        isSelected
                          ? 'ring-2 ring-[#00744B] border-[#00744B] bg-emerald-50/50 dark:bg-emerald-950/30 shadow-sm'
                          : active
                            ? 'border-emerald-200 dark:border-emerald-800/80 bg-white dark:bg-slate-900 hover:border-emerald-400'
                            : 'border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      {/* Top-right status badge */}
                      {active && (
                        <span
                          className="absolute top-2 right-2 text-emerald-600 dark:text-emerald-400 text-xs"
                          title="เปิดสิทธิ์ใช้งาน"
                        >
                          <i className="fa-solid fa-circle-check" />
                        </span>
                      )}
                      {d.dirty && (
                        <span
                          className="absolute top-2 left-2 w-2 h-2 rounded-full bg-amber-500"
                          title="มีการแก้ไขยังไม่บันทึก"
                        />
                      )}

                      {/* App Icon */}
                      <div
                        className={`w-12 h-12 rounded-2xl text-white flex items-center justify-center text-lg shadow-sm overflow-hidden mb-2 transition-all ${
                          active ? '' : 'grayscale opacity-55'
                        }`}
                        style={{ backgroundColor: app.color || '#00744B' }}
                      >
                        {app.icon_url ? (
                          <DriveImage
                            src={app.icon_url}
                            alt={app.name}
                            category="image"
                            className="w-full h-full object-cover"
                            fallback={<i className={`fa-solid ${app.icon || 'fa-window-maximize'}`} />}
                          />
                        ) : (
                          <i className={`fa-solid ${app.icon || 'fa-window-maximize'}`} />
                        )}
                      </div>

                      {/* App Name */}
                      <div
                        className={`text-xs font-bold line-clamp-2 leading-snug mb-1.5 ${
                          active
                            ? 'text-slate-800 dark:text-slate-100'
                            : 'text-slate-500 dark:text-slate-400 opacity-75'
                        }`}
                      >
                        {app.name}
                      </div>

                      {/* Role / Status Chip */}
                      {active ? (
                        <span
                          className="px-2 py-0.5 rounded-full text-[10px] font-bold text-white"
                          style={{ backgroundColor: roleObj?.color_hex || '#00744B' }}
                        >
                          {roleLabel}
                        </span>
                      ) : expired ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                          หมดอายุสิทธิ์
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-200/80 text-slate-500 dark:bg-slate-700 dark:text-slate-400">
                          ปิดสิทธิ์
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Bottom Section: Detail Config Panel for Selected Webapp */}
            {selectedApp && selectedDraft && (
              <div
                key={selectedApp.id}
                className={`rounded-2xl border p-4 space-y-4 transition-colors ${
                  selectedIsActive
                    ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/35 dark:bg-emerald-950/15'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/35'
                }`}
              >
                {/* Selected App Header + Prominent Toggle Switch */}
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200/80 dark:border-slate-700/80">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-11 h-11 rounded-2xl text-white flex items-center justify-center text-base shadow-sm shrink-0 overflow-hidden transition ${
                        selectedIsActive ? '' : 'grayscale opacity-60'
                      }`}
                      style={{ backgroundColor: selectedApp.color || '#00744B' }}
                    >
                      {selectedApp.icon_url ? (
                        <DriveImage
                          src={selectedApp.icon_url}
                          alt={selectedApp.name}
                          category="image"
                          className="w-full h-full object-cover"
                          fallback={<i className={`fa-solid ${selectedApp.icon || 'fa-window-maximize'}`} />}
                        />
                      ) : (
                        <i className={`fa-solid ${selectedApp.icon || 'fa-window-maximize'}`} />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                        {selectedApp.name}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400">{selectedApp.app_code}</div>
                    </div>
                  </div>

                  {/* Toggle Switch */}
                  <div className="flex items-center gap-2.5 shrink-0">
                    {selectedDraft.is_allowed && !selectedIsActive && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                        หมดอายุสิทธิ์แล้ว
                      </span>
                    )}
                    <span
                      className={`text-xs font-bold ${
                        selectedDraft.is_allowed
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {selectedDraft.is_allowed ? 'อนุญาตใช้งาน' : 'ปิดสิทธิ์'}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selectedDraft.is_allowed}
                      aria-label={`เปิดหรือปิดสิทธิ์เข้าใช้งาน ${selectedApp.name}`}
                      disabled={selectedLockedBySuperAdmin}
                      onClick={() =>
                        setDrafts((prev) => ({
                          ...prev,
                          [selectedApp.id]: {
                            ...(prev[selectedApp.id] ?? selectedDraft),
                            is_allowed: !selectedDraft.is_allowed,
                            dirty: true,
                          },
                        }))
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-[#00744B] focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed ${
                        selectedDraft.is_allowed ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-600'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          selectedDraft.is_allowed ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Config Controls or SuperAdmin Lock Notice */}
                {selectedLockedBySuperAdmin ? (
                  <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-3 py-2.5 rounded-xl flex items-center gap-2">
                    <i className="fa-solid fa-lock shrink-0" />
                    <span>ผู้ใช้นี้ถือสิทธิ์ระดับสูงของแอปซึ่งแก้ไขได้เฉพาะ SUPERADMIN เท่านั้น</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                        ระดับสิทธิ์ภายในแอป
                      </label>
                      <select
                        className="bma-input text-xs py-1.5"
                        value={selectedDraft.webapp_role_id}
                        onChange={(e) => {
                          const nextRoleId = e.target.value;
                          const nextCode = findRoleCode(selectedApp.id, nextRoleId);
                          setDrafts((prev) => {
                            const current = prev[selectedApp.id] ?? selectedDraft;
                            const fallbackScope =
                              nextCode === 'ADMIN' && !current.org_unit_id
                                ? getDefaultAdminScope(user)
                                : null;
                            return {
                              ...prev,
                              [selectedApp.id]: {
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
                        {selectedGrantableRoles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.role_name_th} ({r.role_code})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                        วันหมดอายุสิทธิ์ (พ.ศ. — ถ้ามี)
                      </label>
                      <ThaiDatePicker
                        compact
                        value={selectedDraft.expires_at}
                        onChange={(iso) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [selectedApp.id]: {
                              ...(prev[selectedApp.id] ?? selectedDraft),
                              expires_at: iso,
                              expires_edited: true,
                              dirty: true,
                            },
                          }))
                        }
                        onInvalidChange={(invalid) =>
                          setInvalidApps((prev) => ({ ...prev, [selectedApp.id]: invalid }))
                        }
                        placeholder="วว/ดด/พ.ศ."
                      />
                    </div>

                    {selectedNeedsAdminScope && (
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
                                [selectedApp.id]: {
                                  ...(prev[selectedApp.id] ?? selectedDraft),
                                  scope_level_no: 2,
                                  org_unit_id: '',
                                  dirty: true,
                                },
                              }))
                            }
                            className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold border transition ${
                              selectedDraft.scope_level_no === 2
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
                                [selectedApp.id]: {
                                  ...(prev[selectedApp.id] ?? selectedDraft),
                                  scope_level_no: 3,
                                  org_unit_id: '',
                                  dirty: true,
                                },
                              }))
                            }
                            className={`py-1.5 px-2.5 rounded-lg text-[11px] font-bold border transition ${
                              selectedDraft.scope_level_no === 3
                                ? 'bg-[#00744B] text-white border-[#00744B]'
                                : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            ส่วน/ฝ่าย (Lv3)
                          </button>
                        </div>
                        <div>
                          <select
                            aria-label={`ขอบเขตสังกัดของ Admin สำหรับ ${selectedApp.name}`}
                            className="bma-input text-xs py-1.5"
                            value={selectedDraft.org_unit_id}
                            onChange={(e) =>
                              setDrafts((prev) => ({
                                ...prev,
                                [selectedApp.id]: {
                                  ...(prev[selectedApp.id] ?? selectedDraft),
                                  org_unit_id: e.target.value,
                                  dirty: true,
                                },
                              }))
                            }
                          >
                            <option value="">
                              -- เลือก{selectedDraft.scope_level_no === 2 ? 'สำนักงาน/กอง' : 'ส่วน/ฝ่าย'}ที่ดูแล --
                            </option>
                            {selectedScopeNodes.map(({ unit: u, parentName }) => {
                              const label =
                                selectedDraft.scope_level_no === 3 && parentName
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
                      <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                        หมายเหตุ (Note)
                      </label>
                      <input
                        type="text"
                        className="bma-input text-xs py-1.5"
                        value={selectedDraft.note}
                        placeholder="ระบุเหตุผลหรือคำสั่งแต่งตั้ง..."
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [selectedApp.id]: {
                              ...(prev[selectedApp.id] ?? selectedDraft),
                              note: e.target.value,
                              dirty: true,
                            },
                          }))
                        }
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </ResponsiveModal>
  );
}
