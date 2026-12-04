import { ensureSarabunFontLoaded } from '@/features/kp7-canvas/kp7CanvasRenderer';
import { toThaiDigits } from '@/features/kp7-canvas/kp7ThaiFormatter';
import { formatCidDisplay, maskCid } from '@/lib/cidValidator';
import { cleanDisplaySegment } from '@/lib/positionFormatter';
import type { PersonnelRosterPrintRow } from './personnelPrintNavigation';

// Official A4 Landscape @ 300 DPI canvas dimensions
export const A4_LANDSCAPE_WIDTH = 3508;
export const A4_LANDSCAPE_HEIGHT = 2480;

export const MARGIN_X = 120;
export const CONTENT_W = A4_LANDSCAPE_WIDTH - MARGIN_X * 2; // 3268px
export const MARGIN_TOP = 100;
export const MARGIN_BOTTOM = 110;
export const TABLE_BOTTOM_Y = A4_LANDSCAPE_HEIGHT - MARGIN_BOTTOM; // 2370px

const PRINT_FONT_FAMILY = '"Sarabun", sans-serif';
const BORDER_COLOR = '#0F172A';
const HEADER_FILL = '#F1F5F9';
const GROUP_BANNER_FILL = '#EEF6F2';
const GROUP_BANNER_TEXT = '#064E3B';
const MUTED_TEXT = '#334155';

const BODY_FONT_PX = 32;
const BODY_LINE_H = 42;
const CELL_PAD_X = 14;
const CELL_PAD_Y = 14;
const MIN_ROW_H = 68;
const GROUP_BANNER_FONT_PX = 33;
const GROUP_BANNER_H = 68;
const HEADER_ROW_H = 96;

// 6 Official Columns summing strictly to 3268px
export const PERSONNEL_ROSTER_COLS = [
  { key: 'seq', label: 'ลำดับที่', width: 180, align: 'center' as const },
  { key: 'cid', label: 'เลขบัตรประชาชน', width: 480, align: 'center' as const },
  { key: 'posNo', label: 'เลขที่ตำแหน่ง', width: 320, align: 'center' as const },
  { key: 'fullName', label: 'ชื่อ-นามสกุล', width: 680, align: 'left' as const },
  { key: 'position', label: 'ตำแหน่งและระดับ', width: 1208, align: 'left' as const },
  { key: 'salary', label: 'เงินเดือนปัจจุบัน', width: 400, align: 'right' as const },
] as const;

export interface PersonnelPrintGroup {
  key: string;
  label: string;
  rows: PersonnelRosterPrintRow[];
}

export interface PersonnelRosterRenderOptions {
  useThaiNumerals?: boolean;
  maskCidEnabled?: boolean;
  resetSeqPerGroup?: boolean;
  headerOrgText?: string;
  filterSummary?: string;
}

interface PageState {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tableTopY: number;
  bodyStartY: number;
  y: number;
}

let cachedThaiSegmenter:
  | { segment: (input: string) => Iterable<{ segment: string }> }
  | null
  | undefined;

function getThaiWordSegmenter() {
  if (cachedThaiSegmenter !== undefined) return cachedThaiSegmenter;
  try {
    const IntlWithSegmenter = Intl as unknown as {
      Segmenter?: new (
        locales?: string | string[],
        options?: { granularity?: 'grapheme' | 'word' | 'sentence' }
      ) => { segment(input: string): Iterable<{ segment: string }> };
    };
    cachedThaiSegmenter =
      typeof IntlWithSegmenter.Segmenter === 'function'
        ? new IntlWithSegmenter.Segmenter('th', { granularity: 'word' })
        : null;
  } catch {
    cachedThaiSegmenter = null;
  }
  return cachedThaiSegmenter;
}

function tokenizeForWrap(paragraph: string): string[] {
  const seg = getThaiWordSegmenter();
  if (seg) {
    try {
      const tokens: string[] = [];
      for (const item of seg.segment(paragraph)) {
        tokens.push(item.segment);
      }
      if (tokens.length > 0) return tokens;
    } catch {
      // Fallback below
    }
  }
  return paragraph.split(/(\s+)/).filter((t) => t.length > 0);
}

/**
 * Word-wraps text cleanly onto multiple lines within `maxWidth` on a 2D canvas context
 * using Intl.Segmenter('th', { granularity: 'word' }). Never squishes text with maxWidth.
 */
export function wrapRosterCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const raw = String(text ?? '');
  if (!raw.trim()) return [];
  if (maxWidth <= 0) return [raw.trim()];

  const paragraphs = raw.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmedPara = para.trim();
    if (!trimmedPara) {
      lines.push('');
      continue;
    }

    if (ctx.measureText(trimmedPara).width <= maxWidth) {
      lines.push(trimmedPara);
      continue;
    }

    const tokens = tokenizeForWrap(trimmedPara);
    let current = '';

    for (const token of tokens) {
      const candidate = current ? `${current}${token}` : token.trimStart();
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }

      if (current.trim()) {
        lines.push(current.trimEnd());
        current = '';
      }

      const cleanToken = token.trimStart();
      if (!cleanToken) continue;

      if (ctx.measureText(cleanToken).width <= maxWidth) {
        current = cleanToken;
        continue;
      }

      // Single token wider than maxWidth: split cleanly by grapheme/character
      let chunk = '';
      for (const ch of Array.from(cleanToken)) {
        const nextChunk = `${chunk}${ch}`;
        if (chunk && ctx.measureText(nextChunk).width > maxWidth) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk = nextChunk;
        }
      }
      if (chunk) {
        current = chunk;
      }
    }

    if (current.trim()) {
      lines.push(current.trimEnd());
    }
  }

  return lines;
}

/**
 * Groups personnel rows by `${office_id}::${department_id}::${division_id}`
 * so identically named departments across different offices are never merged.
 */
export function groupPersonnelForPrint(
  rows: readonly PersonnelRosterPrintRow[]
): PersonnelPrintGroup[] {
  const map = new Map<string, PersonnelPrintGroup>();

  for (const r of rows) {
    const key = `${r.office_id || '__NO_OFFICE__'}::${r.department_id || '__NO_DEPT__'}::${
      r.division_id || '__NO_DIV__'
    }`;

    let group = map.get(key);
    if (!group) {
      const dept = cleanDisplaySegment(r.department_name);
      const div = cleanDisplaySegment(r.division_name);
      const office = cleanDisplaySegment(r.office_name);
      const bureau = cleanDisplaySegment(r.bureau_name);

      let label: string;
      if (dept && div && dept !== div) {
        label = `${dept} > ${div}`;
      } else {
        label = dept || div || office || bureau || 'ไม่ระบุสังกัด';
      }

      group = { key, label, rows: [] };
      map.set(key, group);
    }

    group.rows.push(r);
  }

  return Array.from(map.values());
}

/**
 * Formats salary as `#,##0.00` or `'-'` when null/empty/non-finite.
 */
export function formatRosterSalary(
  salary: number | string | null | undefined,
  useThaiNumerals: boolean
): string {
  if (salary === null || salary === undefined) return '-';
  const rawStr = typeof salary === 'string' ? salary.trim() : String(salary);
  if (!rawStr) return '-';
  const num = Number(rawStr);
  if (!Number.isFinite(num)) return '-';
  const formatted = num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return toThaiDigits(formatted, useThaiNumerals);
}

/**
 * Formats CID according to PDPA toggle (default unmasked `1-2345-67890-12-3`,
 * or masked `1-xxxx-xxxxx-12-3` when `maskCidEnabled === true`).
 */
export function formatRosterCid(
  cid: string | null | undefined,
  maskCidEnabled: boolean,
  useThaiNumerals: boolean
): string {
  const base = maskCidEnabled ? maskCid(cid) : formatCidDisplay(cid).trim() || '-';
  return toThaiDigits(base, useThaiNumerals);
}

function truncateCanvasTextWithEllipsis(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  if (ctx.measureText(ellipsis).width >= maxWidth) return ellipsis;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${chars.slice(0, mid).join('').trimEnd()}${ellipsis}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${chars.slice(0, lo).join('').trimEnd()}${ellipsis}`;
}

function drawFittedCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  maxWidth: number,
  weight: number,
  startPx: number,
  minPx: number,
  color: string
): number {
  let chosenPx = startPx;
  for (let fs = startPx; fs >= minPx; fs -= 2) {
    ctx.font = `${weight} ${fs}px ${PRINT_FONT_FAMILY}`;
    chosenPx = fs;
    if (ctx.measureText(text).width <= maxWidth) {
      break;
    }
  }
  const safeText = truncateCanvasTextWithEllipsis(ctx, text, maxWidth);
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(safeText, centerX, y);
  return chosenPx;
}

function drawCellLines(
  ctx: CanvasRenderingContext2D,
  lines: readonly string[],
  x: number,
  y: number,
  width: number,
  height: number,
  align: CanvasTextAlign,
  lineHeight: number,
  color: string,
  valign: 'top' | 'middle' = 'middle'
): void {
  if (lines.length === 0) return;

  const totalTextH = lines.length * lineHeight;
  const startY =
    valign === 'middle'
      ? y + Math.max(CELL_PAD_Y, (height - totalTextH) / 2)
      : y + CELL_PAD_Y;

  let drawX = x + CELL_PAD_X;
  if (align === 'center') {
    drawX = x + width / 2;
  } else if (align === 'right') {
    drawX = x + width - CELL_PAD_X;
  }

  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';

  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillText(lines[i], drawX, startY + i * lineHeight);
  }
}

function createLandscapePage(
  options: Required<
    Pick<PersonnelRosterRenderOptions, 'useThaiNumerals' | 'headerOrgText' | 'filterSummary'>
  >
): PageState {
  const canvas = document.createElement('canvas');
  canvas.width = A4_LANDSCAPE_WIDTH;
  canvas.height = A4_LANDSCAPE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('ไม่สามารถสร้าง 2D Canvas Context ได้');
  }

  // Crisp white sheet background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, A4_LANDSCAPE_WIDTH, A4_LANDSCAPE_HEIGHT);

  let y = MARGIN_TOP;
  const centerX = A4_LANDSCAPE_WIDTH / 2;

  // Main official title
  const mainTitle = 'บัญชีรายชื่อบุคลากร';
  const titlePx = drawFittedCenteredText(
    ctx,
    mainTitle,
    centerX,
    y,
    CONTENT_W,
    700,
    48,
    36,
    BORDER_COLOR
  );
  y += titlePx + 14;

  // Organization subtitle (if provided)
  const orgText = options.headerOrgText.trim();
  if (orgText) {
    const orgFormatted = toThaiDigits(orgText, options.useThaiNumerals);
    const orgPx = drawFittedCenteredText(
      ctx,
      orgFormatted,
      centerX,
      y,
      CONTENT_W,
      600,
      38,
      26,
      BORDER_COLOR
    );
    y += orgPx + 12;
  }

  // Optional filter summary line
  const filterText = options.filterSummary.trim();
  if (filterText) {
    const filterFormatted = toThaiDigits(filterText, options.useThaiNumerals);
    const filterPx = drawFittedCenteredText(
      ctx,
      filterFormatted,
      centerX,
      y,
      CONTENT_W,
      400,
      28,
      22,
      MUTED_TEXT
    );
    y += filterPx + 14;
  } else {
    y += 10;
  }

  const tableTopY = y;

  // Table header background
  ctx.fillStyle = HEADER_FILL;
  ctx.fillRect(MARGIN_X, tableTopY, CONTENT_W, HEADER_ROW_H);

  // Table header outer box
  ctx.strokeStyle = BORDER_COLOR;
  ctx.lineWidth = 3;
  ctx.strokeRect(MARGIN_X, tableTopY, CONTENT_W, HEADER_ROW_H);

  // Header vertical dividers + labels
  ctx.font = `700 32px ${PRINT_FONT_FAMILY}`;
  let colX = MARGIN_X;
  for (let i = 0; i < PERSONNEL_ROSTER_COLS.length; i += 1) {
    const col = PERSONNEL_ROSTER_COLS[i];
    if (i > 0) {
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(colX, tableTopY);
      ctx.lineTo(colX, tableTopY + HEADER_ROW_H);
      ctx.stroke();
    }
    const labelLines = wrapRosterCanvasText(ctx, col.label, col.width - CELL_PAD_X * 2);
    drawCellLines(
      ctx,
      labelLines,
      colX,
      tableTopY,
      col.width,
      HEADER_ROW_H,
      'center',
      40,
      BORDER_COLOR,
      'middle'
    );
    colX += col.width;
  }

  const bodyStartY = tableTopY + HEADER_ROW_H;
  return {
    canvas,
    ctx,
    tableTopY,
    bodyStartY,
    y: bodyStartY,
  };
}

function measureDataRow(
  ctx: CanvasRenderingContext2D,
  cells: readonly string[]
): { wrappedCols: string[][]; rowHeight: number } {
  ctx.font = `400 ${BODY_FONT_PX}px ${PRINT_FONT_FAMILY}`;
  const wrappedCols: string[][] = [];
  let maxLines = 1;

  for (let i = 0; i < PERSONNEL_ROSTER_COLS.length; i += 1) {
    const col = PERSONNEL_ROSTER_COLS[i];
    const lines = wrapRosterCanvasText(ctx, cells[i] ?? '-', col.width - CELL_PAD_X * 2);
    const safeLines = lines.length > 0 ? lines : ['-'];
    wrappedCols.push(safeLines);
    if (safeLines.length > maxLines) {
      maxLines = safeLines.length;
    }
  }

  const rowHeight = Math.max(MIN_ROW_H, maxLines * BODY_LINE_H + CELL_PAD_Y * 2);
  return { wrappedCols, rowHeight };
}

function drawGroupBanner(
  page: PageState,
  groupLabel: string,
  count: number,
  useThaiNumerals: boolean
): void {
  const { ctx, y } = page;
  const text = toThaiDigits(`${groupLabel} (${count.toLocaleString('en-US')} คน)`, useThaiNumerals);

  // Full-width shaded banner spanning CONTENT_W (NO vertical column dividers through it)
  ctx.fillStyle = GROUP_BANNER_FILL;
  ctx.fillRect(MARGIN_X, y, CONTENT_W, GROUP_BANNER_H);

  // Horizontal top/bottom lines for banner
  ctx.strokeStyle = BORDER_COLOR;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(MARGIN_X, y);
  ctx.lineTo(MARGIN_X + CONTENT_W, y);
  ctx.moveTo(MARGIN_X, y + GROUP_BANNER_H);
  ctx.lineTo(MARGIN_X + CONTENT_W, y + GROUP_BANNER_H);
  ctx.stroke();

  // Step down font size cleanly if banner label is extraordinarily long (never squish)
  let chosenPx = GROUP_BANNER_FONT_PX;
  const maxTextW = CONTENT_W - 40;
  for (let fs = GROUP_BANNER_FONT_PX; fs >= 24; fs -= 2) {
    ctx.font = `700 ${fs}px ${PRINT_FONT_FAMILY}`;
    chosenPx = fs;
    if (ctx.measureText(text).width <= maxTextW) {
      break;
    }
  }

  const safeText = truncateCanvasTextWithEllipsis(ctx, text, maxTextW);
  ctx.fillStyle = GROUP_BANNER_TEXT;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(safeText, MARGIN_X + 20, y + GROUP_BANNER_H / 2 + (chosenPx <= 26 ? 1 : 0));

  page.y += GROUP_BANNER_H;
}

function drawDataRow(
  page: PageState,
  wrappedCols: readonly (readonly string[])[],
  rowHeight: number
): void {
  const { ctx, y } = page;

  ctx.font = `400 ${BODY_FONT_PX}px ${PRINT_FONT_FAMILY}`;
  let colX = MARGIN_X;

  for (let i = 0; i < PERSONNEL_ROSTER_COLS.length; i += 1) {
    const col = PERSONNEL_ROSTER_COLS[i];

    // Draw vertical column divider ONLY for this data row (never through group banner)
    if (i > 0) {
      ctx.strokeStyle = BORDER_COLOR;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(colX, y);
      ctx.lineTo(colX, y + rowHeight);
      ctx.stroke();
    }

    drawCellLines(
      ctx,
      wrappedCols[i],
      colX,
      y,
      col.width,
      rowHeight,
      col.align,
      BODY_LINE_H,
      BORDER_COLOR,
      'middle'
    );

    colX += col.width;
  }

  // Row bottom horizontal line
  ctx.strokeStyle = BORDER_COLOR;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(MARGIN_X, y + rowHeight);
  ctx.lineTo(MARGIN_X + CONTENT_W, y + rowHeight);
  ctx.stroke();

  page.y += rowHeight;
}

function finalizePage(
  page: PageState,
  pageIndex: number,
  totalPages: number,
  totalPersonnelCount: number,
  useThaiNumerals: boolean
): void {
  const { ctx, tableTopY, y } = page;
  const drawnTableH = Math.max(HEADER_ROW_H, y - tableTopY);

  // Outer frame around the drawn table
  ctx.save();
  ctx.strokeStyle = BORDER_COLOR;
  ctx.lineWidth = 3;
  ctx.strokeRect(MARGIN_X, tableTopY, CONTENT_W, drawnTableH);

  // Footer on every page
  const footerY = TABLE_BOTTOM_Y + 24;
  ctx.fillStyle = MUTED_TEXT;
  ctx.font = `400 28px ${PRINT_FONT_FAMILY}`;
  ctx.textBaseline = 'top';

  // Left: total personnel count
  ctx.textAlign = 'left';
  ctx.fillText(
    toThaiDigits(
      `รวมบุคลากรทั้งหมด ${totalPersonnelCount.toLocaleString('en-US')} คน`,
      useThaiNumerals
    ),
    MARGIN_X,
    footerY
  );

  // Right: page X / Y
  ctx.textAlign = 'right';
  ctx.fillText(
    toThaiDigits(`หน้า ${pageIndex + 1} / ${totalPages}`, useThaiNumerals),
    MARGIN_X + CONTENT_W,
    footerY
  );
  ctx.restore();
}

function buildRowCells(
  row: PersonnelRosterPrintRow,
  seq: number,
  useThaiNumerals: boolean,
  maskCidEnabled: boolean
): string[] {
  return [
    toThaiDigits(seq, useThaiNumerals),
    formatRosterCid(row.cid, maskCidEnabled, useThaiNumerals),
    toThaiDigits(cleanDisplaySegment(row.position_number) || '-', useThaiNumerals),
    toThaiDigits(row.full_name?.trim() || '-', useThaiNumerals),
    toThaiDigits(row.position_text?.trim() || '-', useThaiNumerals),
    formatRosterSalary(row.current_salary, useThaiNumerals),
  ];
}

/**
 * Renders an array of 300 DPI A4 Landscape (3508 × 2480 px) PNG data URLs
 * for the official Personnel Roster PDF / Print document.
 */
export async function renderPersonnelRosterPages(
  rows: readonly PersonnelRosterPrintRow[],
  options: PersonnelRosterRenderOptions = {}
): Promise<string[]> {
  if (rows.length === 0) return [];

  await ensureSarabunFontLoaded();

  const useThaiNumerals = options.useThaiNumerals ?? true;
  const maskCidEnabled = options.maskCidEnabled ?? false;
  const resetSeqPerGroup = options.resetSeqPerGroup ?? true;
  const headerOrgText = options.headerOrgText?.trim() || '';
  const filterSummary = options.filterSummary?.trim() || '';

  const pageHeaderOpts = {
    useThaiNumerals,
    headerOrgText,
    filterSummary,
  };

  const groups = groupPersonnelForPrint(rows);
  const pages: PageState[] = [];

  const startNewPage = (): PageState => {
    const next = createLandscapePage(pageHeaderOpts);
    pages.push(next);
    return next;
  };

  let currentPage = startNewPage();
  let globalSeq = 0;

  for (const group of groups) {
    if (group.rows.length === 0) continue;

    // Keep-with-next rule: measure the first row in this group so the group banner
    // is never orphaned at the bottom of a page.
    const firstSeq = resetSeqPerGroup ? 1 : globalSeq + 1;
    const firstCells = buildRowCells(group.rows[0], firstSeq, useThaiNumerals, maskCidEnabled);
    const firstMeasurement = measureDataRow(currentPage.ctx, firstCells);

    if (
      currentPage.y > currentPage.bodyStartY &&
      currentPage.y + GROUP_BANNER_H + firstMeasurement.rowHeight > TABLE_BOTTOM_Y
    ) {
      currentPage = startNewPage();
    }

    drawGroupBanner(currentPage, group.label, group.rows.length, useThaiNumerals);

    for (let i = 0; i < group.rows.length; i += 1) {
      globalSeq += 1;
      const seq = resetSeqPerGroup ? i + 1 : globalSeq;
      const row = group.rows[i];

      const measurement =
        i === 0
          ? firstMeasurement
          : measureDataRow(
              currentPage.ctx,
              buildRowCells(row, seq, useThaiNumerals, maskCidEnabled)
            );

      if (
        i > 0 &&
        currentPage.y > currentPage.bodyStartY &&
        currentPage.y + measurement.rowHeight > TABLE_BOTTOM_Y
      ) {
        currentPage = startNewPage();
      }

      drawDataRow(currentPage, measurement.wrappedCols, measurement.rowHeight);
    }
  }

  const totalPages = pages.length;
  for (let i = 0; i < totalPages; i += 1) {
    finalizePage(pages[i], i, totalPages, rows.length, useThaiNumerals);
  }

  return pages.map((p) => p.canvas.toDataURL('image/png'));
}
