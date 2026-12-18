/**
 * Deterministic, collision-free BMA 9-Color Palette engine for MainApp tiles.
 *
 * Inspired by the official Bangkok Metropolitan Administration (BMA) 9-color identity
 * and modern Thai-motif geometric graphics:
 * - Slot 0 (Reserved): BMA Emerald (`ADMIN_DASHBOARD` / `kind === 'admin'`)
 * - Slots 1-8: 8 distinct BMA hues (Ocean Blue, Royal Violet, Warm Amber-Orange,
 *   Vibrant Magenta, Mint Teal, Leaf Green, Sun Gold, Deep Pine).
 * - Registered apps are pinned to maximally distinct hues around the color wheel so no
 *   two cards blend together.
 * - Unpinned sub-webapps hash `code || id` (FNV-1a) into Slots 1-8 with linear probing
 *   on collision, guaranteeing 0 duplicate colors for up to 9 tiles.
 * - 10th+ tiles (or 9th+ sub-webapp without an admin tile) overflow into a deterministic
 *   Golden-Angle HSL generator (`(baseHue + overflowIdx * 137.508) % 360`, S: 62-72%, L: 34-42%)
 *   so future sub-webapps always receive distinct, WCAG AA high-contrast gradients.
 * - Each entry exports `textColor` and `isLightSurface` so bright surfaces (e.g., Sun Gold,
 *   Warm Amber-Orange, Mint Teal) automatically use dark ink (`#111827`) for >= 4.5:1 contrast.
 */

export type TileMotifVariant = 'kanok' | 'lotus' | 'arch' | 'petal';

export interface TilePalette {
  name: string;
  gradient: string;
  glow: string;
  accent: string;
  border: string;
  textColor: string;
  isLightSurface: boolean;
  motifVariant: TileMotifVariant;
}

export interface PaletteTileInput {
  id: string;
  code?: string | null;
  kind?: string;
}

export const CURATED_TILE_PALETTES: readonly TilePalette[] = [
  // Slot 0 (Reserved): BMA Emerald — ADMIN_DASHBOARD
  {
    name: 'BMA Emerald',
    gradient: 'linear-gradient(135deg, #006B43 0%, #005234 100%)',
    glow: 'rgba(0, 107, 67, 0.38)',
    accent: '#00B87C',
    border: 'rgba(167, 243, 208, 0.75)',
    textColor: '#FFFFFF',
    isLightSurface: false,
    motifVariant: 'kanok',
  },
  // Slot 1: Ocean Blue — GOOGLE_DRIVE
  {
    name: 'Ocean Blue',
    gradient: 'linear-gradient(135deg, #0B74DE 0%, #0757A8 100%)',
    glow: 'rgba(11, 116, 222, 0.38)',
    accent: '#60A5FA',
    border: 'rgba(191, 219, 254, 0.75)',
    textColor: '#FFFFFF',
    isLightSurface: false,
    motifVariant: 'arch',
  },
  // Slot 2: Royal Violet — VEHICLE_APP
  {
    name: 'Royal Violet',
    gradient: 'linear-gradient(135deg, #520089 0%, #3B0064 100%)',
    glow: 'rgba(82, 0, 137, 0.40)',
    accent: '#EC349E',
    border: 'rgba(233, 213, 255, 0.75)',
    textColor: '#FFFFFF',
    isLightSurface: false,
    motifVariant: 'lotus',
  },
  // Slot 3: Warm Amber-Orange — COMMITE-APP (dark ink for >= 4.5:1 WCAG AA on both stops)
  {
    name: 'Warm Amber-Orange',
    gradient: 'linear-gradient(135deg, #F59E0B 0%, #EA580C 100%)',
    glow: 'rgba(234, 88, 12, 0.38)',
    accent: '#FDE047',
    border: 'rgba(254, 240, 138, 0.85)',
    textColor: '#111827',
    isLightSurface: true,
    motifVariant: 'petal',
  },
  // Slot 4: Vibrant Magenta — CAR_REQUEST_APP
  {
    name: 'Vibrant Magenta',
    gradient: 'linear-gradient(135deg, #D81B8A 0%, #9D1766 100%)',
    glow: 'rgba(216, 27, 138, 0.38)',
    accent: '#F9DD4A',
    border: 'rgba(251, 207, 232, 0.78)',
    textColor: '#FFFFFF',
    isLightSurface: false,
    motifVariant: 'lotus',
  },
  // Slot 5: Mint Teal (dark ink for >= 4.5:1 WCAG AA on both stops)
  {
    name: 'Mint Teal',
    gradient: 'linear-gradient(135deg, #00B880 0%, #009968 100%)',
    glow: 'rgba(0, 184, 128, 0.36)',
    accent: '#A7F3D0',
    border: 'rgba(167, 243, 208, 0.85)',
    textColor: '#111827',
    isLightSurface: true,
    motifVariant: 'kanok',
  },
  // Slot 6: Leaf Green
  {
    name: 'Leaf Green',
    gradient: 'linear-gradient(135deg, #467E1E 0%, #366315 100%)',
    glow: 'rgba(70, 126, 30, 0.36)',
    accent: '#A3E635',
    border: 'rgba(217, 249, 157, 0.75)',
    textColor: '#FFFFFF',
    isLightSurface: false,
    motifVariant: 'petal',
  },
  // Slot 7: Sun Gold (dark ink for >= 4.5:1 WCAG AA on both stops)
  {
    name: 'Sun Gold',
    gradient: 'linear-gradient(135deg, #F7D633 0%, #EAB308 100%)',
    glow: 'rgba(234, 179, 8, 0.38)',
    accent: '#FEF08A',
    border: 'rgba(254, 249, 195, 0.88)',
    textColor: '#111827',
    isLightSurface: true,
    motifVariant: 'arch',
  },
  // Slot 8: Deep Pine
  {
    name: 'Deep Pine',
    gradient: 'linear-gradient(135deg, #1E4D36 0%, #143626 100%)',
    glow: 'rgba(30, 77, 54, 0.40)',
    accent: '#34D399',
    border: 'rgba(167, 243, 208, 0.70)',
    textColor: '#FFFFFF',
    isLightSurface: false,
    motifVariant: 'kanok',
  },
] as const;

export const DEFAULT_TILE_PALETTE: TilePalette = CURATED_TILE_PALETTES[0];

/** Pinned slot assignments for core registered BMA Portal apps (maximally distinct hues) */
export const PINNED_APP_SLOT_MAP: Readonly<Record<string, number>> = {
  ADMIN_DASHBOARD: 0,
  GOOGLE_DRIVE: 1,
  VEHICLE_APP: 2,
  'COMMITE-APP': 3,
  CAR_REQUEST_APP: 4,
};

const SUB_WEBAPP_SLOT_COUNT = CURATED_TILE_PALETTES.length - 1; // Slots 1..8 (8 non-admin slots)
const GOLDEN_ANGLE = 137.508;
const OVERFLOW_BASE_HUE = 24;
const MOTIF_VARIANTS: readonly TileMotifVariant[] = ['kanok', 'lotus', 'arch', 'petal'];

/** 32-bit FNV-1a hash for deterministic slot selection */
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Golden-Angle HSL generator for 10th+ overflow sub-webapps */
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
    name: `BMA Spectrum ${overflowIdx + 1}`,
    gradient: `linear-gradient(135deg, hsl(${hueStart}, ${satStart}%, ${lightStart}%) 0%, hsl(${hueEnd}, ${satEnd}%, ${lightEnd}%) 100%)`,
    glow: `hsla(${hueStart}, ${satStart}%, ${lightStart}%, 0.36)`,
    accent: `hsl(${hueStart}, ${Math.min(82, satStart + 10)}%, 62%)`,
    border: `hsla(${hueStart}, ${satStart}%, 82%, 0.72)`,
    textColor: '#FFFFFF',
    isLightSurface: false,
    motifVariant: MOTIF_VARIANTS[overflowIdx % MOTIF_VARIANTS.length],
  };
}

export function resolveTilePalettes(tiles: PaletteTileInput[]): Record<string, TilePalette> {
  const result: Record<string, TilePalette> = {};
  const usedSlots = new Set<number>();
  const remainingTiles: PaletteTileInput[] = [];
  let overflowIdx = 0;

  // Pass 1: Assign Admin Dashboard (Slot 0) and explicitly pinned registered apps first
  // so unpinned apps appearing earlier in the array cannot steal pinned slots.
  for (const tile of tiles) {
    const normalizedCode = tile.code?.trim().toUpperCase();
    if (tile.kind === 'admin' || normalizedCode === 'ADMIN_DASHBOARD') {
      result[tile.id] = CURATED_TILE_PALETTES[0];
      usedSlots.add(0);
      continue;
    }

    const pinnedSlot =
      normalizedCode !== undefined &&
      Object.prototype.hasOwnProperty.call(PINNED_APP_SLOT_MAP, normalizedCode)
        ? PINNED_APP_SLOT_MAP[normalizedCode]
        : undefined;
    if (pinnedSlot !== undefined && !usedSlots.has(pinnedSlot)) {
      usedSlots.add(pinnedSlot);
      result[tile.id] = CURATED_TILE_PALETTES[pinnedSlot];
      continue;
    }

    remainingTiles.push(tile);
  }

  // Pass 2: Deterministically hash remaining sub-webapps into unused Slots 1..8,
  // overflowing into Golden-Angle HSL when all curated slots are occupied.
  for (const tile of remainingTiles) {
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
