/**
 * Deterministic, collision-free multi-color palette engine for MainApp tiles.
 *
 * - Slot 0 is reserved for the built-in Admin Dashboard (`kind === 'admin'` or `code === 'ADMIN_DASHBOARD'`).
 * - Slots 1-11 provide 11 distinct, WCAG AA (>= 4.5:1 for white text) curated palettes for sub-webapps.
 * - Sub-webapps hash `code || id` (FNV-1a) into Slots 1-11 with linear probing on collision,
 *   guaranteeing 0 duplicate colors for up to 12 tiles.
 * - 13th+ tiles (or 12th+ sub-webapp when no admin tile is present) overflow into a deterministic
 *   Golden-Angle HSL generator (`(baseHue + overflowIdx * 137.508) % 360`, S: 62-72%, L: 34-42%)
 *   so future sub-webapps always receive distinct, high-contrast gradients.
 */

export interface TilePalette {
  gradient: string;
  glow: string;
  accent: string;
  border: string;
}

export interface PaletteTileInput {
  id: string;
  code?: string | null;
  kind?: string;
}

export const CURATED_TILE_PALETTES: readonly TilePalette[] = [
  // Slot 0 (Reserved): BMA Emerald
  {
    gradient: 'linear-gradient(135deg, #00744B 0%, #059669 100%)',
    glow: 'rgba(0, 116, 75, 0.36)',
    accent: '#00744B',
    border: 'rgba(167, 243, 208, 0.72)',
  },
  // Slot 1: Royal Violet
  {
    gradient: 'linear-gradient(135deg, #5B21B6 0%, #7C3AED 100%)',
    glow: 'rgba(124, 58, 237, 0.36)',
    accent: '#6D28D9',
    border: 'rgba(221, 214, 254, 0.72)',
  },
  // Slot 2: Ocean Blue (darkened for >= 4.5:1 white-text contrast on both stops)
  {
    gradient: 'linear-gradient(135deg, #075985 0%, #0369A1 100%)',
    glow: 'rgba(3, 105, 161, 0.36)',
    accent: '#0369A1',
    border: 'rgba(186, 230, 253, 0.72)',
  },
  // Slot 3: Coral Rose
  {
    gradient: 'linear-gradient(135deg, #BE123C 0%, #E11D48 100%)',
    glow: 'rgba(225, 29, 72, 0.36)',
    accent: '#BE123C',
    border: 'rgba(254, 205, 211, 0.72)',
  },
  // Slot 4: Amber Gold (darkened for >= 4.5:1 white-text contrast)
  {
    gradient: 'linear-gradient(135deg, #92400E 0%, #B45309 100%)',
    glow: 'rgba(180, 83, 9, 0.36)',
    accent: '#B45309',
    border: 'rgba(253, 230, 138, 0.72)',
  },
  // Slot 5: Indigo Cobalt
  {
    gradient: 'linear-gradient(135deg, #3730A3 0%, #4F46E5 100%)',
    glow: 'rgba(79, 70, 229, 0.36)',
    accent: '#4338CA',
    border: 'rgba(199, 210, 254, 0.72)',
  },
  // Slot 6: Lagoon Cyan (darkened for >= 4.5:1 white-text contrast)
  {
    gradient: 'linear-gradient(135deg, #155E75 0%, #0E7490 100%)',
    glow: 'rgba(14, 116, 144, 0.36)',
    accent: '#0E7490',
    border: 'rgba(165, 243, 252, 0.72)',
  },
  // Slot 7: Berry Magenta
  {
    gradient: 'linear-gradient(135deg, #86198F 0%, #A21CAF 100%)',
    glow: 'rgba(162, 28, 175, 0.36)',
    accent: '#A21CAF',
    border: 'rgba(245, 208, 254, 0.72)',
  },
  // Slot 8: Forest Sage
  {
    gradient: 'linear-gradient(135deg, #166534 0%, #15803D 100%)',
    glow: 'rgba(21, 128, 61, 0.36)',
    accent: '#15803D',
    border: 'rgba(187, 247, 208, 0.72)',
  },
  // Slot 9: Crimson Ruby
  {
    gradient: 'linear-gradient(135deg, #991B1B 0%, #B91C1C 100%)',
    glow: 'rgba(185, 28, 28, 0.36)',
    accent: '#B91C1C',
    border: 'rgba(254, 202, 202, 0.72)',
  },
  // Slot 10: Warm Terracotta
  {
    gradient: 'linear-gradient(135deg, #9A3412 0%, #C2410C 100%)',
    glow: 'rgba(194, 65, 12, 0.36)',
    accent: '#C2410C',
    border: 'rgba(254, 215, 170, 0.72)',
  },
  // Slot 11: Deep Sapphire
  {
    gradient: 'linear-gradient(135deg, #1E3A8A 0%, #1D4ED8 100%)',
    glow: 'rgba(29, 78, 216, 0.36)',
    accent: '#1D4ED8',
    border: 'rgba(191, 219, 254, 0.72)',
  },
] as const;

export const DEFAULT_TILE_PALETTE: TilePalette = CURATED_TILE_PALETTES[0];

const SUB_WEBAPP_SLOT_COUNT = CURATED_TILE_PALETTES.length - 1; // Slots 1..11 (11 slots)
const GOLDEN_ANGLE = 137.508;
const OVERFLOW_BASE_HUE = 24;

/** 32-bit FNV-1a hash for deterministic slot selection */
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Golden-Angle HSL generator for 13th+ overflow sub-webapps */
function generateOverflowPalette(overflowIdx: number): TilePalette {
  const hueStart = Number(((OVERFLOW_BASE_HUE + overflowIdx * GOLDEN_ANGLE) % 360).toFixed(1));
  const hueEnd = Number(((hueStart + 14) % 360).toFixed(1));
  const isHighLuminanceHue =
    (hueStart >= 40 && hueStart <= 195) || (hueEnd >= 40 && hueEnd <= 195);
  const satStart = isHighLuminanceHue
    ? 62 + (overflowIdx % 3) * 2 // 62%, 64%, 66% (within 62-72%)
    : 64 + (overflowIdx % 3) * 3; // 64%, 67%, 70% (within 62-72%)
  const satEnd = Math.min(72, satStart + 2);
  const lightStart = isHighLuminanceHue ? 34 : 36 + (overflowIdx % 3) * 2; // within 34-42%
  const lightEnd = isHighLuminanceHue ? 36 : Math.min(42, lightStart + 4);

  return {
    gradient: `linear-gradient(135deg, hsl(${hueStart}, ${satStart}%, ${lightStart}%) 0%, hsl(${hueEnd}, ${satEnd}%, ${lightEnd}%) 100%)`,
    glow: `hsla(${hueStart}, ${satStart}%, ${lightStart}%, 0.36)`,
    accent: `hsl(${hueStart}, ${satStart}%, ${lightStart}%)`,
    border: `hsla(${hueStart}, ${satStart}%, 82%, 0.72)`,
  };
}

export function resolveTilePalettes(tiles: PaletteTileInput[]): Record<string, TilePalette> {
  const result: Record<string, TilePalette> = {};
  const usedSlots = new Set<number>();
  let overflowIdx = 0;

  for (const tile of tiles) {
    const normalizedCode = tile.code?.trim().toUpperCase();
    if (tile.kind === 'admin' || normalizedCode === 'ADMIN_DASHBOARD') {
      result[tile.id] = CURATED_TILE_PALETTES[0];
      usedSlots.add(0);
      continue;
    }

    const key = (tile.code && tile.code.trim()) || tile.id;
    const preferredOffset = fnv1aHash(key) % SUB_WEBAPP_SLOT_COUNT;

    let assignedSlot: number | null = null;
    for (let step = 0; step < SUB_WEBAPP_SLOT_COUNT; step += 1) {
      const candidateSlot = 1 + ((preferredOffset + step) % SUB_WEBAPP_SLOT_COUNT);
      if (!usedSlots.has(candidateSlot)) {
        assignedSlot = candidateSlot;
        break;
      }
    }

    if (assignedSlot !== null) {
      usedSlots.add(assignedSlot);
      result[tile.id] = CURATED_TILE_PALETTES[assignedSlot];
    } else {
      result[tile.id] = generateOverflowPalette(overflowIdx);
      overflowIdx += 1;
    }
  }

  return result;
}
