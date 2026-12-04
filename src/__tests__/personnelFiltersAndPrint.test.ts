/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildEmploymentTypeChips,
  buildPositionTypeChips,
  EMPLOYMENT_FALLBACK_COLORS,
  matchesMultiSelect,
} from '@/lib/personnelFilterUtils';
import {
  CONTENT_W,
  formatRosterCid,
  formatRosterSalary,
  groupPersonnelForPrint,
  PERSONNEL_ROSTER_COLS,
} from '@/features/personnel-print/personnelRosterCanvasRenderer';
import {
  consumePersonnelPrintJob,
  openPersonnelPrintTab,
  type PersonnelRosterPrintRow,
} from '@/features/personnel-print/personnelPrintNavigation';

describe('Portal SSO — Multi-Select Employment/Position Filters & 300 DPI Roster PDF', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage?.clear?.();
    window.localStorage?.clear?.();
  });

  it('matchesMultiSelect treats empty selection as ALL and filters strictly when IDs are selected', () => {
    expect(matchesMultiSelect([], 'emp-1')).toBe(true);
    expect(matchesMultiSelect([], null)).toBe(true);
    expect(matchesMultiSelect(['emp-1', 'emp-2'], 'emp-2')).toBe(true);
    expect(matchesMultiSelect(['emp-1', 'emp-2'], 'emp-3')).toBe(false);
    expect(matchesMultiSelect(['emp-1'], null)).toBe(false);
  });

  it('buildEmploymentTypeChips assigns distinct fallback colors when color_hex is null and counts accurately', () => {
    const lookups = [
      { id: 'et-1', code: 'GOV', name_th: 'ข้าราชการ กทม.', sort_order: 1, is_active: true, color_hex: null },
      { id: 'et-2', code: 'PERM', name_th: 'ลูกจ้างประจำ', sort_order: 2, is_active: true, color_hex: null },
      { id: 'et-3', code: 'INACTIVE', name_th: 'ปิดใช้งาน', sort_order: 3, is_active: false, color_hex: null },
    ] as unknown as Parameters<typeof buildEmploymentTypeChips>[1];

    const items = [
      { employment_type_id: 'et-1' },
      { employment_type_id: 'et-1' },
      { employment_type_id: 'et-2' },
      { employment_type_id: null },
    ];

    const chips = buildEmploymentTypeChips(items, lookups, (x) => x.employment_type_id);
    expect(chips.map((c) => c.id)).toEqual(['ALL', 'et-1', 'et-2']);
    expect(chips[0].count).toBe(4);
    expect(chips[1].count).toBe(2);
    expect(chips[2].count).toBe(1);
    expect(chips[1].colorHex).toBe(EMPLOYMENT_FALLBACK_COLORS[0]);
    expect(chips[2].colorHex).toBe(EMPLOYMENT_FALLBACK_COLORS[1]);
    expect(chips[1].colorHex).not.toBe(chips[2].colorHex);
  });

  it('buildPositionTypeChips filters active position types, preserves DB color_hex, and counts accurately', () => {
    const posTypes = [
      { id: 'pt-1', code: 'EXEC', name_th: 'อำนวยการ', sort_order: 1, is_active: true, color_hex: '#00838F' },
      { id: 'pt-2', code: 'PROF', name_th: 'วิชาการ', sort_order: 2, is_active: true, color_hex: '#00744B' },
    ] as unknown as Parameters<typeof buildPositionTypeChips>[1];

    const items = [{ position_type_id: 'pt-2' }, { position_type_id: 'pt-2' }, { position_type_id: 'pt-1' }];
    const chips = buildPositionTypeChips(items, posTypes, (x) => x.position_type_id);

    expect(chips.map((c) => ({ id: c.id, count: c.count, color: c.colorHex }))).toEqual([
      { id: 'ALL', count: 3, color: '#00744B' },
      { id: 'pt-1', count: 1, color: '#00838F' },
      { id: 'pt-2', count: 2, color: '#00744B' },
    ]);
  });

  it('PERSONNEL_ROSTER_COLS sums exactly to CONTENT_W (3268px) and groupPersonnelForPrint avoids cross-office collisions', () => {
    const totalColW = PERSONNEL_ROSTER_COLS.reduce((sum, c) => sum + c.width, 0);
    expect(totalColW).toBe(CONTENT_W);

    const rows: PersonnelRosterPrintRow[] = [
      {
        id: 'p-1',
        cid: '1100200456789',
        position_number: '01-1',
        full_name: 'นาย ก',
        position_text: 'นักจัดการงานทั่วไป ปฏิบัติการ',
        current_salary: 24560,
        bureau_name: 'สำนักเทศกิจ',
        office_id: 'off-1',
        office_name: 'สำนักงานตรวจและบังคับการ',
        department_id: 'dept-1',
        department_name: 'ฝ่ายบริหารงานทั่วไป',
        division_id: null,
        division_name: null,
      },
      {
        id: 'p-2',
        cid: '3100900123456',
        position_number: '02-1',
        full_name: 'นาง ข',
        position_text: 'เจ้าพนักงานเทศกิจ ชำนาญงาน',
        current_salary: 38420,
        bureau_name: 'สำนักเทศกิจ',
        office_id: 'off-2',
        office_name: 'สำนักงานกฎหมายและคดี',
        department_id: 'dept-2',
        department_name: 'ฝ่ายบริหารงานทั่วไป',
        division_id: 'div-2',
        division_name: 'กลุ่มงานกิจการพิเศษ',
      },
    ];

    const groups = groupPersonnelForPrint(rows);
    expect(groups).toHaveLength(2);
    expect(groups[0].label).toBe('ฝ่ายบริหารงานทั่วไป');
    expect(groups[1].label).toBe('ฝ่ายบริหารงานทั่วไป > กลุ่มงานกิจการพิเศษ');
  });

  it('formatRosterCid and formatRosterSalary handle full/PDPA/blank/Thai-digit modes cleanly', () => {
    expect(formatRosterCid('1100200456789', false, false)).toBe('1-1002-00456-78-9');
    expect(formatRosterCid('1100200456789', true, false)).toBe('1-xxxx-xxxxx-78-9');
    expect(formatRosterCid('   ', false, false)).toBe('-');
    expect(formatRosterSalary(24560, false)).toBe('24,560.00');
    expect(formatRosterSalary(null, false)).toBe('-');
  });

  it('openPersonnelPrintTab omits noopener and consumePersonnelPrintJob supports StrictMode double-consume', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    openPersonnelPrintTab({
      rows: [],
      filterSummary: 'ทั้งหมด',
      organizationName: 'กรุงเทพมหานคร',
      bureauName: 'สำนักเทศกิจ',
    });

    expect(openSpy).toHaveBeenCalledTimes(1);
    const [url, target, features] = openSpy.mock.calls[0];
    expect(String(url)).toContain('/admin/personnel/print?job=');
    expect(target).toBe('_blank');
    expect(String(features ?? '')).not.toContain('noopener');

    const jobId = new URL(String(url).replace('#/', '')).searchParams.get('job')!;
    const first = consumePersonnelPrintJob(jobId);
    const second = consumePersonnelPrintJob(jobId);
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
  });
});
