import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { webappService } from '@/services/webappService';
import { userService, type ScopedUserViewRow } from '@/services/userService';
import { appAccessService, type AppAccessMatrixRow } from '@/services/appAccessService';
import { useMasterData } from '@/hooks/useMasterData';
import { OrgHierarchyFilter } from '@/components/common/OrgHierarchyFilter';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import { ThaiDatePicker, focusInvalidThaiDateInput } from '@/components/common/ThaiDatePicker';
import { UserAppDrawer } from '@/components/admin/UserAppDrawer';
import { useScopedPermissions } from '@/hooks/useScopedPermissions';
import { formatThaiDate, isoDateToBangkokEndOfDayIso } from '@/lib/thaiDate';
import { createPersonnelHierarchyComparator, flattenOrgUnitsInTreeOrder } from '@/lib/masterDataSort';
import { formatOrgDisplay } from '@/lib/positionFormatter';
import { useUiStore } from '@/stores/useUiStore';
import { QUERY_KEYS } from '@/lib/queryClient';
import type { AdminScopeLevelNo } from '@/types/database.types';
import type { OrgFilterState } from '@/types/domain.types';

function isPermissionActive(p: { is_allowed: boolean; expires_at?: string | null } | null | undefined): boolean {
  if (!p || p.is_allowed !== true) return false;
  if (!p.expires_at) return true;
  return new Date(p.expires_at).getTime() > Date.now();
}

function getPortalRoleBadge(role: string) {
  const code = (role || '').trim().toUpperCase();
  if (code === 'SUPERADMIN') {
    return {
      label: 'SUPERADMIN',
      className: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
    };
  }
  if (code === 'ADMIN') {
    return {
      label: 'ADMIN',
      className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
    };
  }
  return {
    label: 'USER',
    className: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  };
}

export default function AppAccessPage() {
  const qc = useQueryClient();
  const { isSuperAdmin, scopeLabel } = useScopedPermissions();
  const showToast = useUiStore((s) => s.showToast);

  const [search, setSearch] = useState('');
  const [selectedWebappId, setSelectedWebappId] = useState('');
  const [accessStatusFilter, setAccessStatusFilter] = useState<'all' | 'allowed'>('all');
  const [roleLevelFilter, setRoleLevelFilter] = useState<'' | 'SUPERADMIN' | 'ADMIN' | 'USER'>('');
  const [orgFilter, setOrgFilter] = useState<OrgFilterState>({
    bureauId: '',
    officeId: '',
    departmentId: '',
    divisionId: '',
  });
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [drawerUser, setDrawerUser] = useState<ScopedUserViewRow | null>(null);

  // Bulk Grant Modal state
  const bulkModalRef = useRef<HTMLDivElement | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkAppId, setBulkAppId] = useState('');
  const [bulkRoleId, setBulkRoleId] = useState('');
  const [bulkAllowed, setBulkAllowed] = useState(true);
  const [bulkScopeLevel, setBulkScopeLevel] = useState<AdminScopeLevelNo>(2);
  const [bulkOrgUnitId, setBulkOrgUnitId] = useState('');
  const [bulkExpires, setBulkExpires] = useState('');
  const [bulkExpiresInvalid, setBulkExpiresInvalid] = useState(false);
  const [bulkNote, setBulkNote] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);

  const { data: master } = useMasterData();
  const { data: webapps = [] } = useQuery({
    queryKey: QUERY_KEYS.webapps,
    queryFn: () => webappService.listAll(),
  });

  const { data: users = [], isLoading: loadingUsers } = useQuery({
    queryKey: QUERY_KEYS.users(),
    queryFn: () => userService.listScopedUsers(),
  });

  // Always fetch FULL scoped matrix once so UserAppDrawer never shows false-disabled apps when filtering!
  const { data: matrix = [] } = useQuery({
    queryKey: QUERY_KEYS.appAccess('ALL'),
    queryFn: () => appAccessService.listMatrix(),
  });

  const activeWebapps = useMemo(() => webapps.filter((w) => w.status !== 'DISABLED'), [webapps]);
  const activeWebappIdSet = useMemo(() => new Set(activeWebapps.map((w) => w.id)), [activeWebapps]);

  const permLookup = useMemo(() => {
    const map = new Map<string, AppAccessMatrixRow>();
    for (const row of matrix) {
      map.set(`${row.user_id}::${row.webapp_id}`, row);
    }
    return map;
  }, [matrix]);

  // Active permissions grouped by user_id (only counting active webapps, Default-Deny for all roles including SUPERADMIN)
  const activePermsByUser = useMemo(() => {
    const map = new Map<string, AppAccessMatrixRow[]>();
    for (const row of matrix) {
      if (!activeWebappIdSet.has(row.webapp_id)) continue;
      if (!isPermissionActive(row)) continue;
      const list = map.get(row.user_id);
      if (list) list.push(row);
      else map.set(row.user_id, [row]);
    }
    return map;
  }, [matrix, activeWebappIdSet]);

  const hierarchyComparator = useMemo(() => createPersonnelHierarchyComparator(master), [master]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users
      .filter((u) => {
        if (orgFilter.officeId && u.office_id !== orgFilter.officeId) return false;
        if (orgFilter.departmentId && u.department_id !== orgFilter.departmentId) return false;
        if (orgFilter.divisionId && u.division_id !== orgFilter.divisionId) return false;

        if (q) {
          const matchesText =
            (u.full_name || '').toLowerCase().includes(q) ||
            u.username.toLowerCase().includes(q) ||
            (u.office_name || '').toLowerCase().includes(q) ||
            (u.department_name || '').toLowerCase().includes(q);
          if (!matchesText) return false;
        }

        const userActivePerms = activePermsByUser.get(u.id) ?? [];
        const selectedAppPerm = selectedWebappId
          ? permLookup.get(`${u.id}::${selectedWebappId}`)
          : undefined;
        const hasSelectedAppActive = Boolean(
          selectedWebappId && activeWebappIdSet.has(selectedWebappId) && isPermissionActive(selectedAppPerm)
        );

        // Cascading Access Status Filter
        if (accessStatusFilter === 'allowed') {
          if (selectedWebappId) {
            if (!hasSelectedAppActive) return false;
          } else {
            if (userActivePerms.length === 0) return false;
          }
        }

        // Cascading Role Level Filter
        if (roleLevelFilter) {
          if (selectedWebappId) {
            if (
              !hasSelectedAppActive ||
              (selectedAppPerm?.role_code || '').trim().toUpperCase() !== roleLevelFilter
            ) {
              return false;
            }
          } else {
            const hasMatchingRole = userActivePerms.some(
              (p) => (p.role_code || '').trim().toUpperCase() === roleLevelFilter
            );
            if (!hasMatchingRole) return false;
          }
        }

        return true;
      })
      .sort(hierarchyComparator);
  }, [
    users,
    orgFilter,
    search,
    activePermsByUser,
    selectedWebappId,
    permLookup,
    activeWebappIdSet,
    accessStatusFilter,
    roleLevelFilter,
    hierarchyComparator,
  ]);

  const bulkTargetApp = useMemo(
    () => activeWebapps.find((w) => w.id === bulkAppId) ?? null,
    [activeWebapps, bulkAppId]
  );
  const bulkGrantableRoles = useMemo(
    () =>
      (bulkTargetApp?.roles || []).filter(
        (r) => r.is_active && (isSuperAdmin || r.allow_scoped_admin_grant)
      ),
    [bulkTargetApp, isSuperAdmin]
  );

  const bulkSelectedRole = useMemo(
    () => bulkGrantableRoles.find((r) => r.id === bulkRoleId) ?? null,
    [bulkGrantableRoles, bulkRoleId]
  );
  const bulkNeedsAdminScope =
    bulkAllowed && (bulkSelectedRole?.role_code || '').trim().toUpperCase() === 'ADMIN';

  const bulkScopeNodes = useMemo(
    () =>
      flattenOrgUnitsInTreeOrder(master.orgUnits, { activeOnly: true }).filter(
        (n) => n.unit.level_no === bulkScopeLevel
      ),
    [master.orgUnits, bulkScopeLevel]
  );

  const invalidateAppAccessCaches = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['app-access'] }),
      qc.invalidateQueries({ queryKey: QUERY_KEYS.myApps }),
      qc.invalidateQueries({ queryKey: QUERY_KEYS.webapps }),
    ]);
  };

  const handleOpenBulk = () => {
    const firstApp = activeWebapps.find((w) => w.id === selectedWebappId) || activeWebapps[0];
    if (firstApp) {
      setBulkAppId(firstApp.id);
      const roles = (firstApp.roles || []).filter(
        (r) => r.is_active && (isSuperAdmin || r.allow_scoped_admin_grant)
      );
      setBulkRoleId((roles.find((r) => r.is_default_on_grant) || roles[0])?.id || '');
    }
    setBulkAllowed(true);
    setBulkScopeLevel(2);
    setBulkOrgUnitId('');
    setBulkExpires('');
    setBulkExpiresInvalid(false);
    setBulkNote('');
    setBulkOpen(true);
  };

  const handleConfirmBulk = async () => {
    if (!bulkAppId || !bulkRoleId || selectedUserIds.length === 0) return;
    if (bulkNeedsAdminScope && !bulkOrgUnitId) {
      showToast(
        'สิทธิ์ Admin ประจำเว็บแอปบังคับต้องระบุขอบเขตการมองเห็น (สำนักงาน/กอง หรือ ส่วน/ฝ่าย)',
        'warning'
      );
      return;
    }
    const invalidDateInput = focusInvalidThaiDateInput(bulkModalRef.current);
    if (bulkExpiresInvalid || invalidDateInput) {
      showToast('วันหมดอายุสิทธิ์ (พ.ศ.) ไม่ถูกต้อง กรุณาแก้ไขให้ถูกต้องหรือล้างค่าก่อนบันทึก', 'error');
      return;
    }
    setBulkSaving(true);
    try {
      const count = await appAccessService.bulkGrant({
        webappId: bulkAppId,
        webappRoleId: bulkRoleId,
        userIds: selectedUserIds,
        isAllowed: bulkAllowed,
        expiresAt: isoDateToBangkokEndOfDayIso(bulkExpires),
        note: bulkNote.trim() || null,
        scopeLevelNo: bulkNeedsAdminScope ? bulkScopeLevel : null,
        orgUnitId: bulkNeedsAdminScope ? bulkOrgUnitId : null,
      });
      showToast(`อัปเดตสิทธิ์เข้าถึงเว็บแอปสำเร็จ ${count} บัญชี`, 'success');
      setSelectedUserIds([]);
      setBulkOpen(false);
      await invalidateAppAccessCaches();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ไม่สามารถอัปเดตสิทธิ์แบบกลุ่มได้', 'error');
    } finally {
      setBulkSaving(false);
    }
  };

  const selectableUsers = useMemo(
    () => filteredUsers.filter((u) => isSuperAdmin || u.role === 'USER'),
    [filteredUsers, isSuperAdmin]
  );

  const selectedUserIdSet = useMemo(() => new Set(selectedUserIds), [selectedUserIds]);
  const allVisibleSelected =
    selectableUsers.length > 0 && selectableUsers.every((u) => selectedUserIdSet.has(u.id));

  const toggleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedUserIds((prev) => Array.from(new Set([...prev, ...selectableUsers.map((u) => u.id)])));
    } else {
      const visibleSet = new Set(selectableUsers.map((u) => u.id));
      setSelectedUserIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    }
  };

  return (
    <AdminLayout
      title="กำหนดสิทธิ์เข้าถึงเว็บแอปย่อย"
      subtitle="คลิกที่แถวรายชื่อเพื่อเปิดหน้าต่างตั้งค่าสิทธิ์รายบุคคล หรือเลือกหลายคนเพื่อกำหนดแบบกลุ่ม"
      activePage="app-access"
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-600 to-emerald-600 text-white flex items-center justify-center shadow">
                <i className="fa-solid fa-shield-halved text-base" />
              </span>
              กำหนดสิทธิ์เข้าถึงเว็บแอปย่อย (App Access)
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
              เปิด-ปิดสิทธิ์และกำหนดระดับสิทธิ์รายเว็บแอป · ขอบเขตสิทธิ์:{' '}
              <strong className="text-[#00744B] dark:text-emerald-400">{scopeLabel}</strong>
            </p>
          </div>

          <button
            type="button"
            disabled={selectedUserIds.length === 0 || activeWebapps.length === 0}
            onClick={handleOpenBulk}
            className="bma-btn-primary disabled:opacity-45"
          >
            <i className="fa-solid fa-users-gear mr-1.5" />
            กำหนดสิทธิ์แบบกลุ่ม ({selectedUserIds.length} คน)
          </button>
        </div>

        {/* Cascading Filter Bar */}
        <div className="bma-card p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {/* Search */}
            <div className="relative">
              <i className="fa-solid fa-magnifying-glass text-xs text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                className="bma-input pl-8 text-sm"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ค้นหาชื่อ-สกุล ชื่อผู้ใช้ หรือสังกัด..."
              />
            </div>

            {/* Webapp Filter */}
            <select
              aria-label="กรองตามเว็บแอปย่อย"
              className="bma-input text-sm"
              value={selectedWebappId}
              onChange={(e) => setSelectedWebappId(e.target.value)}
            >
              <option value="">ทุกเว็บแอปย่อย ({activeWebapps.length})</option>
              {activeWebapps.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.app_code})
                </option>
              ))}
            </select>

            {/* Access Status Filter */}
            <select
              aria-label="กรองตามสถานะสิทธิ์ใช้งาน"
              className="bma-input text-sm"
              value={accessStatusFilter}
              onChange={(e) => setAccessStatusFilter(e.target.value as 'all' | 'allowed')}
            >
              <option value="all">แสดงบัญชีทั้งหมด</option>
              <option value="allowed">เฉพาะผู้ที่มีสิทธิ์ใช้งาน</option>
            </select>

            {/* Role Level Filter */}
            <select
              aria-label="กรองตามระดับสิทธิ์"
              className="bma-input text-sm"
              value={roleLevelFilter}
              onChange={(e) =>
                setRoleLevelFilter(e.target.value as '' | 'SUPERADMIN' | 'ADMIN' | 'USER')
              }
            >
              <option value="">ทุกระดับสิทธิ์</option>
              <option value="SUPERADMIN">SuperAdmin (SUPERADMIN)</option>
              <option value="ADMIN">Admin (ADMIN)</option>
              <option value="USER">User (USER)</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex-1 min-w-[260px]">
              <OrgHierarchyFilter orgUnits={master.orgUnits} value={orgFilter} onChange={setOrgFilter} />
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 shrink-0">
              แสดง <strong className="text-slate-800 dark:text-slate-100">{filteredUsers.length.toLocaleString()}</strong> บัญชีผู้ใช้
            </div>
          </div>
        </div>

        {/* Compact 3-Column Table (+ Selection Checkbox) */}
        <div className="bma-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-3 py-3 w-10">
                    <input
                      type="checkbox"
                      aria-label="เลือกทั้งหมด"
                      checked={allVisibleSelected}
                      onChange={(e) => toggleSelectAll(e.target.checked)}
                    />
                  </th>
                  <th className="px-3 py-3 min-w-[220px]">ชื่อผู้ใช้งาน</th>
                  <th className="px-3 py-3 min-w-[200px]">สังกัด</th>
                  <th className="px-3 py-3 min-w-[220px] text-right">
                    จำนวนเว็บแอปที่มีสิทธิ์เข้าใช้งาน
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {loadingUsers ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-slate-400">
                      กำลังโหลดข้อมูลสิทธิ์...
                    </td>
                  </tr>
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-slate-400">
                      ไม่พบบัญชีผู้ใช้ตามเงื่อนไขที่เลือก
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const canGrantTarget = isSuperAdmin || u.role === 'USER';
                    const checked = selectedUserIds.includes(u.id);
                    const portalRole = getPortalRoleBadge(u.role);
                    const orgDisplay =
                      formatOrgDisplay({
                        officeName: u.office_name,
                        departmentName: u.department_name,
                      }).full || '-';

                    const userActivePerms = activePermsByUser.get(u.id) ?? [];
                    const activeAppCount = userActivePerms.length;
                    const selectedAppPerm = selectedWebappId
                      ? permLookup.get(`${u.id}::${selectedWebappId}`)
                      : undefined;
                    const selectedAppActive = Boolean(
                      selectedWebappId &&
                        activeWebappIdSet.has(selectedWebappId) &&
                        isPermissionActive(selectedAppPerm)
                    );
                    const isScopedAppAdmin =
                      selectedAppActive &&
                      (selectedAppPerm?.role_code || '').trim().toUpperCase() === 'ADMIN';

                    return (
                      <tr
                        key={u.id}
                        onClick={() => setDrawerUser(u)}
                        className="cursor-pointer hover:bg-emerald-50/50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td
                          className="px-3 py-3 align-middle"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            disabled={!canGrantTarget}
                            checked={checked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) =>
                              setSelectedUserIds((prev) =>
                                e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)
                              )
                            }
                          />
                        </td>

                        {/* Col 1: ชื่อผู้ใช้งาน */}
                        <td className="px-3 py-3 align-middle">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-800 dark:text-slate-100">
                              {u.full_name || u.username}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${portalRole.className}`}
                            >
                              {portalRole.label}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                            @{u.username}
                          </div>
                        </td>

                        {/* Col 2: สังกัด */}
                        <td className="px-3 py-3 align-middle text-xs text-slate-600 dark:text-slate-300">
                          {orgDisplay}
                        </td>

                        {/* Col 3: จำนวนเว็บแอปที่มีสิทธิ์เข้าใช้งาน (+ selected webapp role badge if filtered) */}
                        <td className="px-3 py-3 align-middle text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-2">
                            {selectedWebappId && (
                              selectedAppActive && selectedAppPerm ? (
                                <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                  <span
                                    className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold text-white"
                                    style={{ backgroundColor: selectedAppPerm.role_color || '#00744B' }}
                                  >
                                    {selectedAppPerm.role_name_th}
                                  </span>
                                  {isScopedAppAdmin && (
                                    selectedAppPerm.scope_org_unit_name ? (
                                      <span
                                        className="inline-block max-w-[160px] truncate px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-800"
                                        title={`${selectedAppPerm.scope_level_no === 2 ? 'สำนักงาน/กอง' : 'ส่วน/ฝ่าย'}: ${selectedAppPerm.scope_org_unit_name}`}
                                      >
                                        {selectedAppPerm.scope_level_no === 2 ? 'กอง:' : 'ฝ่าย:'}{' '}
                                        {selectedAppPerm.scope_org_unit_name}
                                      </span>
                                    ) : (
                                      <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800">
                                        ยังไม่ระบุขอบเขต
                                      </span>
                                    )
                                  )}
                                  {selectedAppPerm.expires_at && (
                                    <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                                      หมดอายุ {formatThaiDate(selectedAppPerm.expires_at, 'short')}
                                    </span>
                                  )}
                                </span>
                              ) : selectedAppPerm?.is_allowed ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                                  หมดอายุสิทธิ์
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
                                  ไม่มีสิทธิ์ในแอปนี้
                                </span>
                              )
                            )}

                            {activeAppCount > 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                                <i className="fa-solid fa-check-circle text-[10px]" />
                                {activeAppCount} / {activeWebapps.length} แอป
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                ยังไม่มีสิทธิ์ (0)
                              </span>
                            )}

                            <i
                              className="fa-solid fa-chevron-right text-[11px] text-slate-300 dark:text-slate-600 ml-1"
                              aria-hidden="true"
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Single-User Icon-Grid Popup */}
        <UserAppDrawer
          open={Boolean(drawerUser)}
          user={drawerUser}
          webapps={activeWebapps}
          existingPermissions={matrix}
          orgUnits={master.orgUnits}
          onClose={() => setDrawerUser(null)}
          onSaved={() => void invalidateAppAccessCaches()}
        />

        {/* Bulk Grant Modal */}
        <ResponsiveModal
          open={bulkOpen}
          onClose={() => setBulkOpen(false)}
          title={`กำหนดสิทธิ์แบบกลุ่ม (${selectedUserIds.length} บัญชี)`}
          subtitle="มอบหรือยกเลิกสิทธิ์เว็บแอปย่อยพร้อมกันหลายคนในครั้งเดียว"
          icon="fa-users-gear"
          maxWidthClass="max-w-lg"
          footer={
            <>
              <button type="button" onClick={() => setBulkOpen(false)} className="bma-btn-outline">
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={bulkSaving || !bulkAppId || !bulkRoleId}
                onClick={() => void handleConfirmBulk()}
                className="bma-btn-primary"
              >
                <i className={`fa-solid ${bulkSaving ? 'fa-spinner fa-spin' : 'fa-check'} mr-1.5`} />
                ยืนยันบันทึกสิทธิ์
              </button>
            </>
          }
        >
          <div ref={bulkModalRef} className="space-y-4 text-sm">
            <div>
              <label className="bma-label">เลือกเว็บแอปย่อย</label>
              <select
                className="bma-input"
                value={bulkAppId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setBulkAppId(nextId);
                  const app = activeWebapps.find((w) => w.id === nextId);
                  const roles = (app?.roles || []).filter(
                    (r) => r.is_active && (isSuperAdmin || r.allow_scoped_admin_grant)
                  );
                  setBulkRoleId((roles.find((r) => r.is_default_on_grant) || roles[0])?.id || '');
                }}
              >
                {activeWebapps.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.app_code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="bma-label">ระดับสิทธิ์ในเว็บแอป</label>
              <select
                className="bma-input"
                value={bulkRoleId}
                onChange={(e) => setBulkRoleId(e.target.value)}
              >
                {bulkGrantableRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.role_name_th} ({r.role_code})
                  </option>
                ))}
              </select>
            </div>

            {/* Toggle Switch for Allow / Deny */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5">
              <div>
                <div className="font-bold text-sm text-slate-800 dark:text-slate-100">
                  {bulkAllowed ? 'อนุญาตใช้งาน' : 'ปิดสิทธิ์ใช้งาน'}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {bulkAllowed
                    ? 'เปิดสิทธิ์เข้าใช้งานเว็บแอปนี้ให้บัญชีที่เลือกทั้งหมด'
                    : 'ปิดสิทธิ์การเข้าใช้งานเว็บแอปนี้สำหรับบัญชีที่เลือก'}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={bulkAllowed}
                aria-label="เปิดหรือปิดสิทธิ์ใช้งานแบบกลุ่ม"
                onClick={() => setBulkAllowed((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-[#00744B] focus:ring-offset-2 ${
                  bulkAllowed ? 'bg-[#00744B]' : 'bg-slate-300 dark:bg-slate-600'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                    bulkAllowed ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {bulkNeedsAdminScope && (
              <div className="rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3.5 space-y-2.5">
                <label className="block text-xs font-bold text-amber-900 dark:text-amber-200">
                  <i className="fa-solid fa-sitemap mr-1.5" />
                  ขอบเขตการมองเห็นของ Admin ในเว็บแอปนี้ *
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setBulkScopeLevel(2);
                      setBulkOrgUnitId('');
                    }}
                    className={`py-2 px-3 rounded-xl text-xs font-bold border transition ${
                      bulkScopeLevel === 2
                        ? 'bg-[#00744B] text-white border-[#00744B]'
                        : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    สำนักงาน/กอง (Lv2)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkScopeLevel(3);
                      setBulkOrgUnitId('');
                    }}
                    className={`py-2 px-3 rounded-xl text-xs font-bold border transition ${
                      bulkScopeLevel === 3
                        ? 'bg-[#00744B] text-white border-[#00744B]'
                        : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    ส่วน/ฝ่าย (Lv3)
                  </button>
                </div>
                <select
                  className="bma-input text-sm"
                  value={bulkOrgUnitId}
                  onChange={(e) => setBulkOrgUnitId(e.target.value)}
                >
                  <option value="">
                    -- เลือก{bulkScopeLevel === 2 ? 'สำนักงาน/กอง' : 'ส่วน/ฝ่าย'}ที่ดูแล --
                  </option>
                  {bulkScopeNodes.map(({ unit: u, parentName }) => {
                    const label =
                      bulkScopeLevel === 3 && parentName ? `${u.name_th} (${parentName})` : u.name_th;
                    return (
                      <option key={u.id} value={u.id}>
                        {label}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
            <div>
              <label className="bma-label">วันหมดอายุสิทธิ์ (พ.ศ. — เว้นว่าง = ถาวร)</label>
              <ThaiDatePicker
                value={bulkExpires}
                onChange={setBulkExpires}
                onInvalidChange={(invalid) => setBulkExpiresInvalid(invalid)}
                placeholder="วว/ดด/พ.ศ. (เว้นว่าง = ถาวร)"
              />
            </div>
            <div>
              <label className="bma-label">หมายเหตุการมอบสิทธิ์ (ไม่บังคับ)</label>
              <input
                type="text"
                className="bma-input"
                value={bulkNote}
                onChange={(e) => setBulkNote(e.target.value)}
                placeholder="เช่น แต่งตั้งเป็นเจ้าหน้าที่ประจำกอง..."
              />
            </div>
          </div>
        </ResponsiveModal>
      </div>
    </AdminLayout>
  );
}
