/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('@/features/kp7-canvas/kp7CanvasRenderer', () => ({
  KP7_A4_WIDTH: 100,
  KP7_A4_HEIGHT: 140,
  KP7_PAGE2_LINES_PER_PAGE: 32,
  ensureSarabunFontLoaded: vi.fn().mockResolvedValue(undefined),
  computeKp7CareerVisualPages: vi.fn().mockReturnValue({ pages: [] }),
  renderKp7Page1: vi.fn().mockResolvedValue(undefined),
  renderKp7Page2Plus: vi.fn().mockResolvedValue(undefined),
}));

import Kp7PrintPage from '@/pages/Kp7PrintPage';
import { SettingsProvider } from '@/contexts/SettingsContext';
import { personnelService } from '@/services/personnelService';
import { EMPTY_MASTER_DATA, masterDataService } from '@/services/masterDataService';
import { useUiStore } from '@/stores/useUiStore';
import { QUERY_KEYS } from '@/lib/queryClient';
import type { PersonnelDirectoryItem } from '@/types/domain.types';

describe('Kp7PrintPage invalid ThaiDatePicker print/PNG guards', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('blocks handlePrint, handleDownloadAllPng, and handleDownloadPng when ownerSignDateIso or certifyDateIso is invalid, focuses the invalid input, and allows printing after fixing', async () => {
    const mockPerson = {
      id: 'p-kp7-1',
      cid: '1100700000019',
      full_name: 'นายสมชาย ทดสอบ',
      bureau_name: 'สำนักทดสอบ',
    } as unknown as PersonnelDirectoryItem;

    const mockTimelines = {
      nameHistory: [],
      positionHistory: [],
      executiveDuties: [],
      salaryHistory: [],
      evaluations: [],
      disciplinaryRecords: [],
      serviceInterruptions: [],
      educations: [],
      licenses: [],
      trainings: [],
    };

    vi.spyOn(personnelService, 'getPersonnelById').mockResolvedValue(mockPerson);
    vi.spyOn(personnelService, 'getPersonnelTimelines').mockResolvedValue(mockTimelines);
    vi.spyOn(masterDataService, 'fetchAll').mockResolvedValue(EMPTY_MASTER_DATA);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,MOCK');
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    const showToastSpy = vi.spyOn(useUiStore.getState(), 'showToast');

    const anchorClickSpy = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') {
        el.click = anchorClickSpy;
      }
      return el;
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(QUERY_KEYS.masterData, EMPTY_MASTER_DATA);
    qc.setQueryData(QUERY_KEYS.personnelById('p-kp7-1'), mockPerson);
    qc.setQueryData(QUERY_KEYS.personnelTimelines('p-kp7-1'), mockTimelines);

    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={qc}>
            <SettingsProvider>
              <MemoryRouter initialEntries={['/kp7/p-kp7-1']}>
                <Routes>
                  <Route path="/kp7/:personnelId" element={<Kp7PrintPage />} />
                </Routes>
              </MemoryRouter>
            </SettingsProvider>
          </QueryClientProvider>
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      // Open options drawer
      const optionsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('ตัวเลือกเอกสาร')
      ) as HTMLButtonElement;
      expect(optionsBtn).toBeTruthy();
      act(() => {
        optionsBtn.click();
      });

      const dateInputs = container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]');
      expect(dateInputs.length).toBe(2);
      const ownerDateInput = dateInputs[0];

      // Type an incomplete invalid date (29/02/256)
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      act(() => {
        nativeSetter.call(ownerDateInput, '29/02/256');
        ownerDateInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(ownerDateInput.getAttribute('data-thai-date-invalid')).toBe('true');

      // 1) Print button is blocked, focuses invalid input, reveals error, shows toast
      const printBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('พิมพ์เอกสาร A4')
      ) as HTMLButtonElement;
      expect(printBtn.disabled).toBe(false);
      act(() => {
        printBtn.click();
      });
      expect(printSpy).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(ownerDateInput);
      expect(container.textContent).toContain('กรุณาระบุวันที่ พ.ศ. ให้ถูกต้อง');
      expect(showToastSpy).toHaveBeenCalledWith(expect.stringContaining('ไม่ถูกต้อง'), 'error');

      // 2) Download All PNG is blocked
      showToastSpy.mockClear();
      const downloadAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('บันทึก PNG')
      ) as HTMLButtonElement;
      act(() => {
        downloadAllBtn.click();
      });
      expect(anchorClickSpy).not.toHaveBeenCalled();
      expect(showToastSpy).toHaveBeenCalledWith(expect.stringContaining('ไม่ถูกต้อง'), 'error');

      // 3) Single-page Download PNG is also blocked
      showToastSpy.mockClear();
      const singleDownloadBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('บันทึกเฉพาะหน้านี้')
      ) as HTMLButtonElement;
      expect(singleDownloadBtn).toBeTruthy();
      act(() => {
        singleDownloadBtn.click();
      });
      expect(anchorClickSpy).not.toHaveBeenCalled();
      expect(showToastSpy).toHaveBeenCalledWith(expect.stringContaining('ไม่ถูกต้อง'), 'error');

      // 4) Fix date to valid BE date -> Print now succeeds
      await act(async () => {
        nativeSetter.call(ownerDateInput, '15/06/2570');
        ownerDateInput.dispatchEvent(new Event('input', { bubbles: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(ownerDateInput.getAttribute('data-thai-date-invalid')).toBeNull();
      act(() => {
        printBtn.click();
      });
      expect(printSpy).toHaveBeenCalledTimes(1);
    } finally {
      qc.clear();
    }
  });
});
