import { alertDialog, confirmDialog } from '@/stores/useConfirmStore';

export interface ConfirmLogoutOptions {
  fullName?: string | null;
  username?: string | null;
  role?: string | null;
  bureauName?: string | null;
}

function buildInitials(name: string): string {
  const cleaned = name.replace(/^(นาย|นางสาว|นาง|ว่าที่\s*ร\.ต\.|ร\.ต\.อ\.|พ\.ต\.ท\.)\s*/u, '').trim();
  return (cleaned || name || 'ผ').slice(0, 2);
}

/**
 * Headerless Unified Card Logout Confirmation (aligned with Vehicle App).
 * Synchronously unmounts before resolving so the dialog can never freeze over `#/login`.
 */
export async function confirmLogout(options?: ConfirmLogoutOptions): Promise<boolean> {
  const displayName = (options?.fullName || options?.username || 'ผู้ใช้งานระบบ').trim();
  const username = options?.username?.trim();
  const role = options?.role?.trim() || undefined;
  const org = (options?.bureauName || 'Portal SSO').trim();

  return confirmDialog({
    variant: 'logout',
    title: 'ยืนยันการออกจากระบบ',
    subtitle: 'คุณต้องการออกจากระบบ Portal SSO ในขณะนี้ใช่หรือไม่?',
    confirmText: 'ออกจากระบบทันที',
    cancelText: 'อยู่ในระบบต่อ',
    userCard: {
      initials: buildInitials(displayName),
      name: displayName,
      username: username && username !== displayName ? username : undefined,
      role,
      org,
    },
    warningNote: {
      tone: 'info',
      text: 'การออกจากระบบจะล้างโทเคนเซสชันในเบราว์เซอร์นี้อย่างปลอดภัย',
    },
  });
}

/**
 * Unified Google Drive Not Configured warning modal.
 * SuperAdmin gets an action button to jump straight to `/settings/system`; others get a single-button alert.
 */
export async function showDriveNotConfiguredAlert(
  missingLabel: string,
  isSuperAdmin: boolean,
  onGoToSettings?: () => void
): Promise<void> {
  const canNavigate = isSuperAdmin && Boolean(onGoToSettings);
  if (!canNavigate) {
    await alertDialog({
      variant: 'warning',
      icon: 'fa-brands fa-google-drive',
      title: 'ยังไม่ได้ตั้งค่าลิงก์ Google Drive',
      subtitle: 'ต้องตั้งค่าก่อนอัปโหลดไฟล์เข้าระบบ',
      targetCard: {
        icon: 'fa-folder-open',
        title: missingLabel,
        badge: 'Google Drive',
      },
      message:
        'กรุณาแจ้งผู้ดูแลระบบ (SUPERADMIN) ไปบันทึกลิงก์ Google Drive ในหน้าตั้งค่าระบบ (/settings/system) ก่อนอัปโหลดไฟล์',
      confirmText: 'รับทราบ',
    });
    return;
  }

  const confirmed = await confirmDialog({
    variant: 'warning',
    confirmTone: 'emerald',
    icon: 'fa-brands fa-google-drive',
    title: 'ยังไม่ได้ตั้งค่าลิงก์ Google Drive',
    subtitle: 'ต้องตั้งค่าก่อนอัปโหลดไฟล์เข้าระบบ',
    targetCard: {
      icon: 'fa-folder-open',
      title: missingLabel,
      badge: 'Google Drive',
    },
    message:
      'ไม่พบการตั้งค่าโฟลเดอร์สำหรับจัดเก็บไฟล์บน Google Drive กรุณาไปบันทึกลิงก์ในหน้าตั้งค่าระบบ (/settings/system) ก่อนอัปโหลดไฟล์',
    confirmText: 'ไปหน้าตั้งค่าระบบ',
    confirmIcon: 'fa-solid fa-arrow-up-right-from-square',
    cancelText: 'ปิด',
  });

  if (confirmed && onGoToSettings) {
    onGoToSettings();
  }
}
