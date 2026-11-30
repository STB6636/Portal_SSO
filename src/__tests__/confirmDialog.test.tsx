/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { ResponsiveModal } from '@/components/common/ResponsiveModal';
import {
  alertDialog,
  confirmDialog,
  promptDialog,
  useConfirmStore,
} from '@/stores/useConfirmStore';
import { confirmLogout, showDriveNotConfiguredAlert } from '@/lib/confirmHelpers';

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Portal SSO-VR Native Tailwind ConfirmDialog (Headerless Unified Card)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useConfirmStore.setState({ current: null });
    document.body.classList.remove('bma-modal-open');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ConfirmDialog />);
    });
  });

  afterEach(() => {
    useConfirmStore.getState().respond(false);
    act(() => root.unmount());
    container.remove();
    document.body.classList.remove('bma-modal-open');
  });

  it('renders emerald Save Diff cards (normal + monospace URLs) and resolves true on confirm', async () => {
    let resolved: boolean | null = null;
    act(() => {
      void confirmDialog({
        variant: 'emerald',
        icon: 'fa-brands fa-google-drive',
        title: 'ยืนยันการบันทึกตั้งค่า Google Drive Bridge',
        subtitle: 'ตรวจสอบรายการที่เปลี่ยนแปลงทั้งหมด 2 รายการ',
        changes: [
          {
            label: 'ลิงก์ GAS Web App',
            keyName: 'google_drive_script_url',
            oldValue: '',
            newValue: 'https://script.google.com/macros/s/AKfycbxPortal/exec',
            monospace: true,
          },
          {
            label: 'ชื่อหน่วยงาน',
            keyName: 'bureau_name',
            oldValue: 'สำนักเทศกิจ กรุงเทพมหานคร',
            newValue: '',
          },
        ],
      }).then((v) => {
        resolved = v;
      });
    });

    const dialog = document.body.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('(ว่าง)');
    expect(dialog.textContent).toContain('(ล้างค่าเป็นว่าง)');
    expect(dialog.textContent).toContain('https://script.google.com/macros/s/AKfycbxPortal/exec');

    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ยืนยันบันทึก')
    )!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(resolved).toBe(true);
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('auto-focuses Cancel on danger Delete and keeps underlying ResponsiveModal open on Escape', async () => {
    const onModalClose = vi.fn();
    act(() => {
      root.render(
        <>
          <ResponsiveModal open onClose={onModalClose} title="Parent Modal">
            <div>PARENT_CONTENT</div>
          </ResponsiveModal>
          <ConfirmDialog />
        </>
      );
    });
    expect(document.body.classList.contains('bma-modal-open')).toBe(true);

    let resolved: boolean | null = null;
    act(() => {
      void confirmDialog({
        variant: 'danger',
        title: 'ยืนยันการลบข้อมูลบุคลากร',
        targetCard: {
          icon: 'fa-user',
          title: 'นายสมชาย ใจดี',
          badge: '1-10xx-xxxxx-xx-4',
          subtitle: 'เจ้าพนักงานเทศกิจ · ฝ่ายบริหารงานทั่วไป',
        },
        warningNote: {
          tone: 'danger',
          text: 'ข้อมูลประวัติและไฟล์รูปภาพ/ลายเซ็นที่เกี่ยวข้องจะถูกลบออกจากระบบ',
        },
        confirmText: 'ยืนยันลบข้อมูล',
        cancelText: 'ยกเลิก',
      }).then((v) => {
        resolved = v;
      });
    });

    const cancelBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'ยกเลิก'
    );
    expect(document.activeElement).toBe(cancelBtn);

    // Capture-phase Escape must close ONLY ConfirmDialog, NOT the underlying ResponsiveModal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(resolved).toBe(false);
    expect(onModalClose).not.toHaveBeenCalled();
    expect(document.body.classList.contains('bma-modal-open')).toBe(true);
  });

  it('supports promptDialog input with Thai IME composition guard and state reset across prompts', async () => {
    let res1: { confirmed: boolean; value: string } | null = null;
    act(() => {
      void promptDialog({
        variant: 'danger',
        title: 'ยืนยันไม่อนุมัติคำขอรีเซ็ตรหัส (2 รายการ)',
        input: {
          label: 'เหตุผลการไม่อนุมัติ',
          placeholder: 'ระบุเหตุผล',
        },
        confirmText: 'ยืนยันไม่อนุมัติ',
      }).then((r) => {
        res1 = r;
      });
    });

    const input = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(document.activeElement).toBe(input);

    await act(async () => {
      setInputValue(input, 'ไม่พบการยืนยันตัวตน');
    });

    // IME composing Enter must NOT submit early
    await act(async () => {
      const composingEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
      Object.defineProperty(composingEvent, 'isComposing', { value: true });
      input.dispatchEvent(composingEvent);
    });
    expect(res1).toBeNull();

    // Normal Enter submits cleanly
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(res1).toEqual({ confirmed: true, value: 'ไม่พบการยืนยันตัวตน' });

    // Next prompt must start with empty input (never leaking previous value)
    act(() => {
      void promptDialog({
        variant: 'danger',
        title: 'ไม่อนุมัติรอบที่ 2',
        input: { label: 'เหตุผลใหม่' },
      });
    });
    const nextInput = document.body.querySelector('input[type="text"]') as HTMLInputElement;
    expect(nextInput.value).toBe('');
  });

  it('renders single-button alertDialog (danger & warning) and focuses the Confirm button cleanly', async () => {
    let done = false;
    act(() => {
      void alertDialog({
        variant: 'danger',
        title: 'ไม่สามารถอ่านไฟล์ได้',
        message: 'ไฟล์เสียหาย',
      }).then(() => {
        done = true;
      });
    });

    const dialog = document.body.querySelector('[role="alertdialog"]') as HTMLElement;
    const buttons = Array.from(dialog.querySelectorAll('button'));
    // Close X + single Confirm button (no Cancel button)
    const okBtn = buttons.find((b) => b.textContent?.includes('รับทราบ'))!;
    expect(okBtn).toBeTruthy();
    expect(buttons.some((b) => b.textContent?.trim() === 'ยกเลิก')).toBe(false);
    // Focus MUST land on okBtn (not null!) even when variant === 'danger'
    expect(document.activeElement).toBe(okBtn);

    await act(async () => {
      okBtn.click();
    });
    expect(done).toBe(true);
  });

  it('handles showDriveNotConfiguredAlert for SuperAdmin (2 buttons + callback) vs non-SuperAdmin (1 button)', async () => {
    const goSettings = vi.fn();
    act(() => {
      void showDriveNotConfiguredAlert('โฟลเดอร์ไฟล์รูปภาพ', true, goSettings);
    });

    const dialog1 = document.body.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(dialog1.textContent).toContain('โฟลเดอร์ไฟล์รูปภาพ');
    const goBtn = Array.from(dialog1.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('ไปหน้าตั้งค่าระบบ')
    )!;
    expect(goBtn).toBeTruthy();
    await act(async () => {
      goBtn.click();
    });
    expect(goSettings).toHaveBeenCalledTimes(1);

    // Non-SuperAdmin sees single button
    act(() => {
      void showDriveNotConfiguredAlert('โฟลเดอร์ไฟล์ลายเซ็น', false);
    });
    const dialog2 = document.body.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(
      Array.from(dialog2.querySelectorAll('button')).some((b) =>
        b.textContent?.includes('ไปหน้าตั้งค่าระบบ')
      )
    ).toBe(false);
    const ackBtn = Array.from(dialog2.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('รับทราบ')
    )!;
    await act(async () => {
      ackBtn.click();
    });
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('auto-focuses stay button on confirmLogout and supports backdrop close', async () => {
    let ok: boolean | null = null;
    act(() => {
      void confirmLogout({
        fullName: 'นายวิศรุต โต๊ะพาน',
        username: 'suz636',
        role: 'SUPERADMIN',
        bureauName: 'สำนักเทศกิจ',
      }).then((v) => {
        ok = v;
      });
    });

    const dialog = document.body.querySelector('[role="alertdialog"]') as HTMLElement;
    const stayBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('อยู่ในระบบต่อ')
    );
    expect(document.activeElement).toBe(stayBtn);

    await act(async () => {
      dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(ok).toBe(false);
  });
});
