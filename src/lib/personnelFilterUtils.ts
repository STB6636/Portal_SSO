import type { TagChipOption } from '@/components/common/StatusTagChips';
import { compareLookupItems, comparePositionTypes } from '@/lib/masterDataSort';
import type { LookupItemRow, PositionTypeRow } from '@/types/database.types';

/**
 * High-contrast fallback palette for EMPLOYMENT_TYPE lookup items
 * whose `color_hex` column is NULL in the database seed.
 */
export const EMPLOYMENT_FALLBACK_COLORS = [
  '#00744B',
  '#0284C7',
  '#7C3AED',
  '#D97706',
  '#E11D48',
  '#0D9488',
] as const;

/**
 * Pure multi-select predicate:
 * - Empty selection (`[]`) means "ALL" (matches every record).
 * - Non-empty selection matches when `value` is truthy and included in `selectedIds`.
 */
export function matchesMultiSelect(
  selectedIds: readonly string[],
  value: string | null | undefined
): boolean {
  if (selectedIds.length === 0) return true;
  return Boolean(value) && selectedIds.includes(value!);
}

/**
 * Builds TagChipOption[] for Employment Type multi-select filter bar
 * with an 'ALL' chip first + active lookup items sorted by `compareLookupItems`,
 * distinct fallback colors, and exact per-item counts.
 */
export function buildEmploymentTypeChips<T>(
  items: readonly T[],
  activeLookupItems: readonly LookupItemRow[],
  getEmploymentTypeId: (item: T) => string | null | undefined
): TagChipOption[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const id = getEmploymentTypeId(item);
    if (id) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }

  const sortedActive = activeLookupItems
    .filter((l) => l.is_active)
    .sort(compareLookupItems);

  const allChip: TagChipOption = {
    id: 'ALL',
    label: 'ทั้งหมด',
    count: items.length,
    colorHex: '#00744B',
    icon: 'fa-layer-group',
  };

  return [
    allChip,
    ...sortedActive.map((lookup, idx) => ({
      id: lookup.id,
      label: lookup.name_th,
      count: counts.get(lookup.id) ?? 0,
      colorHex:
        lookup.color_hex?.trim() ||
        EMPLOYMENT_FALLBACK_COLORS[idx % EMPLOYMENT_FALLBACK_COLORS.length],
    })),
  ];
}

/**
 * Builds TagChipOption[] for Position Type multi-select filter bar
 * with an 'ALL' chip first + active position types sorted by `comparePositionTypes`,
 * using `color_hex || '#00744B'` and exact per-type counts.
 */
export function buildPositionTypeChips<T>(
  items: readonly T[],
  activePositionTypes: readonly PositionTypeRow[],
  getPositionTypeId: (item: T) => string | null | undefined
): TagChipOption[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const id = getPositionTypeId(item);
    if (id) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }

  const sortedActive = activePositionTypes
    .filter((pt) => pt.is_active)
    .sort(comparePositionTypes);

  const allChip: TagChipOption = {
    id: 'ALL',
    label: 'ทั้งหมด',
    count: items.length,
    colorHex: '#00744B',
    icon: 'fa-layer-group',
  };

  return [
    allChip,
    ...sortedActive.map((pt) => ({
      id: pt.id,
      label: pt.name_th,
      count: counts.get(pt.id) ?? 0,
      colorHex: pt.color_hex?.trim() || '#00744B',
    })),
  ];
}
