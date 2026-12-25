/**
 * Pure HTML5 Canvas Signature Image Processor — 6-Stage CamScanner-Grade Pipeline
 * Zero External Dependencies • 100% Client-Side (PDPA-Safe)
 * Standard: 2:1 aspect ratio, 900 × 450 px PNG export, 72% Y baseline alignment
 * (with Smart Vertical Centering for tall/vertical signatures).
 *
 * IMPORTANT: Keep this file byte-for-byte synchronized between:
 *   - Portal SSO-VR/src/utils/signatureImageProcessor.ts
 *   - CarRequest App/src/lib/signatureImageProcessor.ts
 */

export const SIGNATURE_ASPECT_RATIO = 2;
export const SIGNATURE_EXPORT_WIDTH = 900;
export const SIGNATURE_EXPORT_HEIGHT = 450;
export const SIGNATURE_BASELINE_RATIO = 0.72;

/** Single Source of Truth for KP7 300 DPI (42px font) & 1:3 WYSIWYG Preview */
export const KP7_SIGNATURE_BOX_WIDTH = 460;
export const KP7_SIGNATURE_BOX_HEIGHT = 230;
export const KP7_PREVIEW_SCALE = 1 / 3;

export type SignatureInkColorMode = 'original' | 'official_blue' | 'deep_black';
export type SignatureBoldness = 0 | 1 | 2;
export type SignatureScanPreset = 'camscanner_auto' | 'document_bw' | 'original_clean';

export interface SignatureTransform {
  /** Horizontal pan offset in export-canvas pixels (900px reference width) */
  offsetX: number;
  /** Vertical pan offset in export-canvas pixels (450px reference height) */
  offsetY: number;
  /** Zoom multiplier (e.g. 0.2 to 5.0, default 1) */
  zoom: number;
  /** Rotation in degrees (e.g. -180 to 180) */
  rotationDeg: number;
}

export interface SignatureEraserStroke {
  /** Stroke radius in 900x450 export-canvas pixels */
  radius: number;
  /** Polyline points in 900x450 export-canvas coordinates */
  points: Array<{ x: number; y: number }>;
}

export interface SignatureEnhanceOptions {
  /** Automatically remove white/paper background to transparent alpha */
  removeWhiteBg: boolean;
  /** Luminance threshold (0–255) above which pixels become fully transparent (manual or fallback) */
  bgThreshold: number;
  /** Ink contrast/deepening strength (0–100) */
  inkContrast: number;
  /** Morphological stroke thickening radius (0 = ปกติ, 1 = หนาขึ้น, 2 = หนามาก) */
  boldness: SignatureBoldness;
  /** Output ink color mode */
  colorMode: SignatureInkColorMode;
  /** Stage 1: Local illumination normalization (shadow & yellow-light removal + low-light support) */
  shadowRemoval?: boolean;
  /** Shadow removal strength (0–100, default 88) */
  shadowStrength?: number;
  /** Stage 2: Automatically compute optimal background cutoff threshold after illumination normalization */
  autoThreshold?: boolean;
  /** Stage 3: Connected-component isolation to remove table edges, dark borders & distant stray marks */
  isolateSignature?: boolean;
  /** Stage 3b: Remove isolated 1-2px dust/grain pixels */
  despeckle?: boolean;
  /**
   * Explicit transparency flag from the original source image (before 2:1 canvas letterboxing).
   * Prevents 2:1 canvas margins (alpha = 0) from falsely disabling shadow removal & CCA isolation.
   */
  sourceHasTransparency?: boolean;
}

export interface AutoFitSignatureResult {
  transform: SignatureTransform;
  isVerticalSignature: boolean;
  detectedAngleDeg: number;
  hasInk: boolean;
}

export const DEFAULT_SIGNATURE_TRANSFORM: SignatureTransform = {
  offsetX: 0,
  offsetY: 0,
  zoom: 1,
  rotationDeg: 0,
};

export const DEFAULT_SIGNATURE_ENHANCE_OPTIONS: SignatureEnhanceOptions = {
  removeWhiteBg: true,
  bgThreshold: 215,
  inkContrast: 35,
  boldness: 0,
  colorMode: 'original',
  shadowRemoval: true,
  shadowStrength: 88,
  autoThreshold: true,
  isolateSignature: true,
  despeckle: true,
};

export function getPresetEnhanceOptions(preset: SignatureScanPreset): SignatureEnhanceOptions {
  if (preset === 'document_bw') {
    return {
      removeWhiteBg: true,
      bgThreshold: 215,
      inkContrast: 55,
      boldness: 0,
      colorMode: 'deep_black',
      shadowRemoval: true,
      shadowStrength: 92,
      autoThreshold: true,
      isolateSignature: true,
      despeckle: true,
    };
  }
  if (preset === 'original_clean') {
    return {
      removeWhiteBg: true,
      bgThreshold: 225,
      inkContrast: 15,
      boldness: 0,
      colorMode: 'original',
      shadowRemoval: false,
      shadowStrength: 0,
      autoThreshold: false,
      isolateSignature: false,
      despeckle: false,
    };
  }
  // Default: camscanner_auto
  return { ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS };
}

const FEATHER_BAND = 42;
const MIN_SPATIAL_DIM = 16;

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function createImageDataSafe(data: Uint8ClampedArray, width: number, height: number): ImageData {
  if (typeof ImageData !== 'undefined') {
    return new ImageData(new Uint8ClampedArray(data), width, height);
  }
  return {
    data: new Uint8ClampedArray(data),
    width,
    height,
    colorSpace: 'srgb',
  } as ImageData;
}

/**
 * Detects whether an image already has meaningful transparency (e.g., an existing digital PNG signature).
 * Returns true when >= 3% of pixels have alpha < 245.
 */
export function detectHasTransparency(imageData: ImageData): boolean {
  const src = imageData.data;
  const totalPixels = imageData.width * imageData.height;
  if (totalPixels === 0) return false;

  let transparentCount = 0;
  const threshold = Math.max(1, Math.floor(totalPixels * 0.03));
  for (let i = 3; i < src.length; i += 4) {
    if (src[i] < 245) {
      transparentCount++;
      if (transparentCount >= threshold) return true;
    }
  }
  return false;
}

const imageTransparencyCache = new WeakMap<HTMLImageElement, boolean>();

/**
 * Inspects the original HTMLImageElement (drawn edge-to-edge without 2:1 letterboxing)
 * to determine whether the source file itself contains transparency (e.g. digital PNG signature).
 * Camera photos (JPEG / opaque PNG) always return false so the full CamScanner pipeline runs.
 */
export function detectImageElementTransparency(img: HTMLImageElement): boolean {
  const cached = imageTransparencyCache.get(img);
  if (cached !== undefined) return cached;

  try {
    const natW = img.naturalWidth || img.width || 0;
    const natH = img.naturalHeight || img.height || 0;
    if (natW === 0 || natH === 0 || typeof document === 'undefined') {
      return false;
    }

    const probeW = Math.min(128, natW);
    const probeH = Math.min(128, natH);
    const canvas = document.createElement('canvas');
    canvas.width = probeW;
    canvas.height = probeH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;

    ctx.clearRect(0, 0, probeW, probeH);
    ctx.drawImage(img, 0, 0, probeW, probeH);
    const probeData = ctx.getImageData(0, 0, probeW, probeH);
    const hasAlpha = detectHasTransparency(probeData);
    imageTransparencyCache.set(img, hasAlpha);
    return hasAlpha;
  } catch {
    return false;
  }
}

/**
 * Stage 1a: Edge-preserving 3x3 smoothing for low-light photos (meanLum < 130)
 * to suppress camera ISO grain in dark paper without blurring pen stroke edges.
 */
function lowLightEdgePreservingSmooth(
  src: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src);
  const EDGE_DELTA = 26;

  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = (rowOff + x) * 4;
      const a = src[idx + 3];
      if (a < 200) continue;

      const cR = src[idx];
      const cG = src[idx + 1];
      const cB = src[idx + 2];
      const cLum = 0.299 * cR + 0.587 * cG + 0.114 * cB;

      let sumR = cR * 2;
      let sumG = cG * 2;
      let sumB = cB * 2;
      let weight = 2;

      for (let dy = -1; dy <= 1; dy++) {
        const nRow = (y + dy) * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nIdx = (nRow + (x + dx)) * 4;
          if (src[nIdx + 3] < 200) continue;
          const nR = src[nIdx];
          const nG = src[nIdx + 1];
          const nB = src[nIdx + 2];
          const nLum = 0.299 * nR + 0.587 * nG + 0.114 * nB;
          if (Math.abs(nLum - cLum) <= EDGE_DELTA) {
            sumR += nR;
            sumG += nG;
            sumB += nB;
            weight++;
          }
        }
      }

      out[idx] = Math.round(sumR / weight);
      out[idx + 1] = Math.round(sumG / weight);
      out[idx + 2] = Math.round(sumB / weight);
    }
  }
  return out;
}

/**
 * Stage 1b: Local Illumination Normalization (CamScanner Shadow & Yellow-Light Removal)
 * Estimates local paper background RGB on a coarse grid (88th percentile bright pixels per block),
 * smooths the background field, bilinearly upscales, and divides each pixel by local paper RGB.
 */
export function normalizePaperIllumination(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  strength = 88
): { data: Uint8ClampedArray; isLowLight: boolean } {
  const normStrength = clamp(strength, 0, 100) / 100;
  if (normStrength <= 0 || width < MIN_SPATIAL_DIM || height < MIN_SPATIAL_DIM) {
    return { data: new Uint8ClampedArray(src), isLowLight: false };
  }

  // Compute global opaque mean luminance to detect low-light photos
  let lumSum = 0;
  let opaqueCount = 0;
  for (let i = 0; i < src.length; i += 4) {
    if (src[i + 3] >= 200) {
      lumSum += 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
      opaqueCount++;
    }
  }
  if (opaqueCount === 0) {
    return { data: new Uint8ClampedArray(src), isLowLight: false };
  }
  const meanLum = lumSum / opaqueCount;
  const isLowLight = meanLum < 130;

  const working = isLowLight ? lowLightEdgePreservingSmooth(src, width, height) : src;

  // Coarse block grid: block size large enough to span pen strokes cleanly
  const blockSize = clamp(Math.round(Math.min(width, height) / 12), 10, 40);
  const gw = Math.max(2, Math.ceil(width / blockSize));
  const gh = Math.max(2, Math.ceil(height / blockSize));

  const bgR = new Float32Array(gw * gh);
  const bgG = new Float32Array(gw * gh);
  const bgB = new Float32Array(gw * gh);
  const bgValid = new Uint8Array(gw * gh);

  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);

  const percentileFromHist = (hist: Uint32Array, count: number, pct: number): number => {
    const target = Math.max(1, Math.floor(count * pct));
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };

  let globalR = 0;
  let globalG = 0;
  let globalB = 0;
  let validBlocks = 0;

  for (let gy = 0; gy < gh; gy++) {
    const y0 = gy * blockSize;
    const y1 = Math.min(height, y0 + blockSize);
    for (let gx = 0; gx < gw; gx++) {
      const x0 = gx * blockSize;
      const x1 = Math.min(width, x0 + blockSize);

      histR.fill(0);
      histG.fill(0);
      histB.fill(0);
      let cnt = 0;

      // Sample every 2nd pixel on large blocks for speed
      const step = blockSize >= 24 ? 2 : 1;
      for (let y = y0; y < y1; y += step) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x += step) {
          const idx = (rowOff + x) * 4;
          if (working[idx + 3] < 200) continue;
          histR[working[idx]]++;
          histG[working[idx + 1]]++;
          histB[working[idx + 2]]++;
          cnt++;
        }
      }

      const gIdx = gy * gw + gx;
      if (cnt > 0) {
        // 88th percentile captures bright paper even if thick ink fills part of the block
        const rVal = percentileFromHist(histR, cnt, 0.88);
        const gVal = percentileFromHist(histG, cnt, 0.88);
        const bVal = percentileFromHist(histB, cnt, 0.88);
        bgR[gIdx] = rVal;
        bgG[gIdx] = gVal;
        bgB[gIdx] = bVal;
        bgValid[gIdx] = 1;
        globalR += rVal;
        globalG += gVal;
        globalB += bVal;
        validBlocks++;
      }
    }
  }

  const fallbackR = validBlocks > 0 ? globalR / validBlocks : 240;
  const fallbackG = validBlocks > 0 ? globalG / validBlocks : 240;
  const fallbackB = validBlocks > 0 ? globalB / validBlocks : 240;

  for (let i = 0; i < gw * gh; i++) {
    if (!bgValid[i]) {
      bgR[i] = fallbackR;
      bgG[i] = fallbackG;
      bgB[i] = fallbackB;
    }
  }

  // Smooth the coarse background grid (2 passes of 3x3 box blur) for silky illumination field
  const smoothGrid = (grid: Float32Array) => {
    const tmp = new Float32Array(grid.length);
    for (let pass = 0; pass < 2; pass++) {
      for (let gy = 0; gy < gh; gy++) {
        for (let gx = 0; gx < gw; gx++) {
          let sum = 0;
          let count = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = gy + dy;
            if (ny < 0 || ny >= gh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = gx + dx;
              if (nx < 0 || nx >= gw) continue;
              sum += grid[ny * gw + nx];
              count++;
            }
          }
          tmp[gy * gw + gx] = sum / count;
        }
      }
      grid.set(tmp);
    }
  };

  smoothGrid(bgR);
  smoothGrid(bgG);
  smoothGrid(bgB);

  const out = new Uint8ClampedArray(working.length);
  const invBlock = 1 / blockSize;

  for (let y = 0; y < height; y++) {
    const fy = clamp(y * invBlock - 0.5, 0, gh - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const wy = fy - y0;
    const rowOff = y * width;

    for (let x = 0; x < width; x++) {
      const idx = (rowOff + x) * 4;
      const a = working[idx + 3];
      if (a === 0) {
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = 0;
        continue;
      }

      const fx = clamp(x * invBlock - 0.5, 0, gw - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const wx = fx - x0;

      const i00 = y0 * gw + x0;
      const i10 = y0 * gw + x1;
      const i01 = y1 * gw + x0;
      const i11 = y1 * gw + x1;

      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const localR = Math.max(24, bgR[i00] * w00 + bgR[i10] * w10 + bgR[i01] * w01 + bgR[i11] * w11);
      const localG = Math.max(24, bgG[i00] * w00 + bgG[i10] * w10 + bgG[i01] * w01 + bgG[i11] * w11);
      const localB = Math.max(24, bgB[i00] * w00 + bgB[i10] * w10 + bgB[i01] * w01 + bgB[i11] * w11);

      const r = working[idx];
      const g = working[idx + 1];
      const b = working[idx + 2];

      let nr = clamp((255 * r) / localR, 0, 255);
      let ng = clamp((255 * g) / localG, 0, 255);
      let nb = clamp((255 * b) / localB, 0, 255);

      // Extra contrast stretch on low-light photos so faint ink stays crisp against whitened paper
      if (isLowLight) {
        const stretch = (v: number) => clamp(((v - 18) / (242 - 18)) * 255, 0, 255);
        nr = stretch(nr);
        ng = stretch(ng);
        nb = stretch(nb);
      }

      out[idx] = Math.round(r + (nr - r) * normStrength);
      out[idx + 1] = Math.round(g + (ng - g) * normStrength);
      out[idx + 2] = Math.round(b + (nb - b) * normStrength);
      out[idx + 3] = a;
    }
  }

  return { data: out, isLowLight };
}

/**
 * Stage 2: Adaptive Auto-Threshold (Otsu Between-Class Variance + Paper-Peak Guard)
 */
export function estimateAutoBgThreshold(
  data: Uint8ClampedArray,
  fallbackThreshold = 215
): number {
  const hist = new Uint32Array(256);
  let total = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 200) continue;
    const lum = clamp(Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]), 0, 255);
    hist[lum]++;
    total++;
  }

  if (total < 64) return fallbackThreshold;

  // Find paper peak (brightest mode >= 180)
  let paperPeak = 250;
  let maxPeakCount = 0;
  for (let v = 180; v < 256; v++) {
    if (hist[v] >= maxPeakCount) {
      maxPeakCount = hist[v];
      paperPeak = v;
    }
  }

  // Otsu threshold
  let sumAll = 0;
  for (let v = 0; v < 256; v++) sumAll += v * hist[v];

  let wB = 0;
  let sumB = 0;
  let maxVar = -1;
  let bestT = fallbackThreshold;

  for (let t = 0; t < 255; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const diff = mB - mF;
    const betweenVar = wB * wF * diff * diff;
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      bestT = t;
    }
  }

  // If image is nearly uniform paper (very low between-class variance), use safe paper-margin cutoff
  const normVar = maxVar / (total * total);
  if (normVar < 35) {
    return clamp(paperPeak - 22, 185, 236);
  }

  // Bias slightly toward paperPeak - 16 so anti-aliased ink edges remain intact while paper vanishes
  const candidate = Math.round(bestT * 0.65 + (paperPeak - 16) * 0.35);
  return clamp(Math.min(candidate, paperPeak - 14), 182, 238);
}

/**
 * Stage 3a: Connected-Component Analysis (CCA) Signature Isolation
 * Removes dark table edges, paper borders, fingers touching frame edges, and distant stray marks,
 * while preserving the main signature cluster + nearby dots/accents/Thai vowels/underlines.
 */
export function isolateSignatureComponents(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  photoMask?: Uint8Array
): void {
  if (width < MIN_SPATIAL_DIM || height < MIN_SPATIAL_DIM) return;

  const totalPixels = width * height;
  const labels = new Int32Array(totalPixels);
  const stack = new Int32Array(totalPixels);

  interface CompInfo {
    id: number;
    area: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    sumX: number;
    sumY: number;
    touchesBorder: boolean;
    borderPixels: number;
  }

  const comps: CompInfo[] = [];
  let nextLabel = 1;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const pIdx = rowOff + x;
      if (labels[pIdx] !== 0 || data[pIdx * 4 + 3] <= 20) continue;

      const id = nextLabel++;
      let sp = 0;
      stack[sp++] = pIdx;
      labels[pIdx] = id;

      let area = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumX = 0;
      let sumY = 0;
      let touchesBorder = false;
      let borderPixels = 0;

      while (sp > 0) {
        const cur = stack[--sp];
        const cy = Math.floor(cur / width);
        const cx = cur - cy * width;

        area++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const atCanvasEdge = cx <= 1 || cx >= width - 2 || cy <= 1 || cy >= height - 2;
        const atPhotoEdge =
          Boolean(photoMask) &&
          !atCanvasEdge &&
          (photoMask![cur - 1] === 0 ||
            photoMask![cur + 1] === 0 ||
            photoMask![cur - width] === 0 ||
            photoMask![cur + width] === 0);

        if (atCanvasEdge || atPhotoEdge) {
          touchesBorder = true;
          borderPixels++;
        }

        const nyMin = cy > 0 ? cy - 1 : 0;
        const nyMax = cy < height - 1 ? cy + 1 : height - 1;
        const nxMin = cx > 0 ? cx - 1 : 0;
        const nxMax = cx < width - 1 ? cx + 1 : width - 1;

        for (let ny = nyMin; ny <= nyMax; ny++) {
          const nRow = ny * width;
          for (let nx = nxMin; nx <= nxMax; nx++) {
            const nIdx = nRow + nx;
            if (labels[nIdx] === 0 && data[nIdx * 4 + 3] > 20) {
              labels[nIdx] = id;
              stack[sp++] = nIdx;
            }
          }
        }
      }

      comps.push({
        id,
        area,
        minX,
        maxX,
        minY,
        maxY,
        sumX,
        sumY,
        touchesBorder,
        borderPixels,
      });
    }
  }

  if (comps.length === 0) return;

  const hasInteriorCandidate = comps.some((c) => !c.touchesBorder && c.area >= 12);
  const borderSpanLimit = Math.max(12, Math.min(width, height) * 0.12);

  // Filter out obvious border-touching table edges / dark shadows / fingers
  const candidates = comps.filter((c) => {
    if (!c.touchesBorder) return true;
    const compW = c.maxX - c.minX + 1;
    const compH = c.maxY - c.minY + 1;
    const cx = c.sumX / c.area;
    const cy = c.sumY / c.area;
    const inOuterMargin =
      cx < width * 0.1 || cx > width * 0.9 || cy < height * 0.1 || cy > height * 0.9;
    const fillsEdge = compW > width * 0.78 || compH > height * 0.78;
    const heavyBorderContact = c.borderPixels >= borderSpanLimit;

    if (hasInteriorCandidate && (heavyBorderContact || fillsEdge || inOuterMargin)) {
      return false;
    }
    return true;
  });

  if (candidates.length === 0) return;

  // Score candidates to find the dominant signature core (favoring area + proximity to center)
  let bestScore = -1;
  let largestArea = 0;
  for (const c of candidates) {
    if (c.area > largestArea) largestArea = c.area;
    const cx = c.sumX / c.area;
    const cy = c.sumY / c.area;
    const dx = (cx - width / 2) / (width / 2);
    const dy = (cy - height / 2) / (height / 2);
    const centerWeight = 1 / (1 + 0.55 * (dx * dx + dy * dy));
    const score = c.area * centerWeight;
    if (score > bestScore) bestScore = score;
  }

  // Build core bounding box from significant components
  const minCoreArea = Math.max(16, largestArea * 0.08);
  let coreMinX = width;
  let coreMaxX = 0;
  let coreMinY = height;
  let coreMaxY = 0;
  const keepSet = new Set<number>();

  for (const c of candidates) {
    const cx = c.sumX / c.area;
    const cy = c.sumY / c.area;
    const dx = (cx - width / 2) / (width / 2);
    const dy = (cy - height / 2) / (height / 2);
    const centerWeight = 1 / (1 + 0.55 * (dx * dx + dy * dy));
    const score = c.area * centerWeight;

    if (c.area >= minCoreArea && score >= bestScore * 0.1) {
      keepSet.add(c.id);
      if (c.minX < coreMinX) coreMinX = c.minX;
      if (c.maxX > coreMaxX) coreMaxX = c.maxX;
      if (c.minY < coreMinY) coreMinY = c.minY;
      if (c.maxY > coreMaxY) coreMaxY = c.maxY;
    }
  }

  if (keepSet.size === 0) return;

  // Expand core bounding box by generous halo to retain detached strokes, Thai tone marks, dots & underlines
  const coreW = Math.max(1, coreMaxX - coreMinX + 1);
  const coreH = Math.max(1, coreMaxY - coreMinY + 1);
  const padX = Math.max(24, Math.round(coreW * 0.25));
  const padY = Math.max(24, Math.round(coreH * 0.3));

  const haloMinX = Math.max(0, coreMinX - padX);
  const haloMaxX = Math.min(width - 1, coreMaxX + padX);
  const haloMinY = Math.max(0, coreMinY - padY);
  const haloMaxY = Math.min(height - 1, coreMaxY + padY);

  const minAccentArea = Math.max(3, Math.floor(totalPixels * 0.00001));
  for (const c of candidates) {
    if (keepSet.has(c.id)) continue;
    const overlapsHalo =
      c.maxX >= haloMinX &&
      c.minX <= haloMaxX &&
      c.maxY >= haloMinY &&
      c.minY <= haloMaxY;
    if (overlapsHalo && c.area >= minAccentArea) {
      keepSet.add(c.id);
    }
  }

  // Clear all non-kept components
  for (let p = 0; p < totalPixels; p++) {
    const lbl = labels[p];
    if (lbl !== 0 && !keepSet.has(lbl)) {
      const idx = p * 4;
      data[idx] = 0;
      data[idx + 1] = 0;
      data[idx + 2] = 0;
      data[idx + 3] = 0;
    }
  }
}

/**
 * Stage 3b: Remove isolated 1px dust / paper grain dots without eroding continuous pen strokes.
 */
export function despeckleAlpha(data: Uint8ClampedArray, width: number, height: number): void {
  if (width < MIN_SPATIAL_DIM || height < MIN_SPATIAL_DIM) return;

  const toClear: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = (rowOff + x) * 4;
      if (data[idx + 3] === 0) continue;

      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const nRow = (y + dy) * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (data[(nRow + (x + dx)) * 4 + 3] > 20) {
            neighbors++;
            if (neighbors >= 2) break;
          }
        }
        if (neighbors >= 2) break;
      }

      if (neighbors <= 1) {
        toClear.push(idx);
      }
    }
  }

  for (let i = 0; i < toClear.length; i++) {
    const idx = toClear[i];
    data[idx] = 0;
    data[idx + 1] = 0;
    data[idx + 2] = 0;
    data[idx + 3] = 0;
  }
}

/**
 * Stage 4: Estimate signature tilt angle using second-order central moments.
 * Returns deskew rotation in degrees (clamped to [-18, +18]) only for elongated horizontal signatures;
 * returns 0 for tall/vertical or square signatures so they are never rotated sideways.
 */
export function estimateSignatureDeskewAngle(imageData: ImageData): number {
  const { width, height, data } = imageData;
  if (width < MIN_SPATIAL_DIM || height < MIN_SPATIAL_DIM) return 0;

  let m00 = 0;
  let m10 = 0;
  let m01 = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const a = data[(rowOff + x) * 4 + 3];
      if (a <= 32) continue;
      const w = a / 255;
      m00 += w;
      m10 += x * w;
      m01 += y * w;
    }
  }

  if (m00 < 20) return 0;
  const cx = m10 / m00;
  const cy = m01 / m00;

  let mu20 = 0;
  let mu02 = 0;
  let mu11 = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const a = data[(rowOff + x) * 4 + 3];
      if (a <= 32) continue;
      const w = a / 255;
      const dx = x - cx;
      mu20 += dx * dx * w;
      mu02 += dy * dy * w;
      mu11 += dx * dy * w;
    }
  }

  // Only deskew clearly horizontal signatures (never rotate vertical/square signatures)
  if (mu20 <= mu02 * 1.25) return 0;

  const trace = mu20 + mu02;
  const diff = mu20 - mu02;
  const disc = Math.sqrt(diff * diff + 4 * mu11 * mu11);
  const lambda1 = (trace + disc) / 2;
  const lambda2 = Math.max(0, (trace - disc) / 2);
  const eccentricity = lambda1 > 0 ? (lambda1 - lambda2) / (lambda1 + lambda2) : 0;

  if (eccentricity < 0.35) return 0;

  const angleRad = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
  const angleDeg = (angleRad * 180) / Math.PI;
  if (Math.abs(angleDeg) < 1.2 || Math.abs(angleDeg) > 25) return 0;

  // Negate to counter-rotate the tilt back to horizontal, rounded to 0.5°
  const correction = clamp(-angleDeg, -18, 18);
  return Math.round(correction * 2) / 2;
}

/**
 * Full pixel-level signature pipeline:
 * 1. Low-light denoise + Local Illumination Normalization (shadow & yellow-light removal)
 * 2. Adaptive Auto-Threshold + Soft Alpha Matte white-background removal
 * 3. Connected-component signature isolation (removes table edges/borders/stray marks) + Despeckle
 * 4. Ink contrast / deepening + Color mode remapping ('original' | 'official_blue' | 'deep_black')
 * 5. Morphological stroke dilation (boldness 0 / 1 / 2)
 */
export function applySignatureInkEnhancement(
  imageData: ImageData,
  options: SignatureEnhanceOptions
): ImageData {
  const { width, height } = imageData;
  const isSpatialEligible = width >= MIN_SPATIAL_DIM && height >= MIN_SPATIAL_DIM;
  const alreadyTransparent =
    options.sourceHasTransparency !== undefined
      ? options.sourceHasTransparency
      : isSpatialEligible
        ? detectHasTransparency(imageData)
        : false;

  // Capture drawn photo footprint before white-background removal so CCA detects photo edges inside 2:1 canvases
  let photoMask: Uint8Array | undefined;
  if (isSpatialEligible && options.removeWhiteBg && options.isolateSignature !== false && !alreadyTransparent) {
    const totalPx = width * height;
    photoMask = new Uint8Array(totalPx);
    const origData = imageData.data;
    for (let p = 0; p < totalPx; p++) {
      photoMask[p] = origData[p * 4 + 3] >= 200 ? 1 : 0;
    }
  }

  const useShadowRemoval =
    isSpatialEligible &&
    options.removeWhiteBg &&
    options.shadowRemoval !== false &&
    !alreadyTransparent;

  let workingSrc: Uint8ClampedArray = imageData.data;
  if (useShadowRemoval) {
    const normalized = normalizePaperIllumination(
      workingSrc,
      width,
      height,
      options.shadowStrength ?? 88
    );
    workingSrc = normalized.data;
  }

  const len = workingSrc.length;
  const out = new Uint8ClampedArray(len);

  const removeWhiteBg = options.removeWhiteBg;
  const useAutoThreshold =
    isSpatialEligible && removeWhiteBg && options.autoThreshold === true && useShadowRemoval;

  const effectiveBgThreshold = useAutoThreshold
    ? estimateAutoBgThreshold(workingSrc, clamp(Math.round(options.bgThreshold), 1, 255))
    : clamp(Math.round(options.bgThreshold), 1, 255);

  const featherLow = Math.max(0, effectiveBgThreshold - FEATHER_BAND);
  const featherSpan = Math.max(1, effectiveBgThreshold - featherLow);
  const contrastNorm = clamp(options.inkContrast, 0, 100) / 100;
  const gamma = 1 + contrastNorm * 0.9;
  const colorMode = options.colorMode;

  // Pass 1: Soft alpha matte + ink contrast + color mode
  for (let i = 0; i < len; i += 4) {
    let r = workingSrc[i];
    let g = workingSrc[i + 1];
    let b = workingSrc[i + 2];
    let a = workingSrc[i + 3];

    if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Chroma-aware effective luminance protects thin blue/colored ballpoint ink on dim/gray paper
    // while neutral gray/white paper (chroma ~ 0) is cleanly removed.
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const chroma = maxC - minC;
    const effectiveLum = useShadowRemoval ? lum - chroma * 0.45 : lum;

    // Soft Alpha Matte
    if (removeWhiteBg) {
      if (effectiveLum >= effectiveBgThreshold) {
        out[i] = 0;
        out[i + 1] = 0;
        out[i + 2] = 0;
        out[i + 3] = 0;
        continue;
      } else if (effectiveLum > featherLow) {
        const factor = (effectiveBgThreshold - effectiveLum) / featherSpan;
        a = Math.round(a * factor);
        if (a <= 0) {
          out[i] = 0;
          out[i + 1] = 0;
          out[i + 2] = 0;
          out[i + 3] = 0;
          continue;
        }
      }
    }

    // Ink Contrast / Deepening
    if (contrastNorm > 0) {
      r = Math.round(255 * Math.pow(r / 255, gamma));
      g = Math.round(255 * Math.pow(g / 255, gamma));
      b = Math.round(255 * Math.pow(b / 255, gamma));
      if (a > 24) {
        a = Math.min(255, Math.round(a * (1 + contrastNorm * 0.35)));
      }
    }

    // Color Mode
    if (colorMode === 'official_blue') {
      const adjLum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (removeWhiteBg) {
        r = clamp(Math.round(26 + adjLum * 26), 0, 255);
        g = clamp(Math.round(62 + adjLum * 34), 0, 255);
        b = clamp(Math.round(140 + adjLum * 32), 0, 255);
      } else {
        r = clamp(Math.round(26 + adjLum * (255 - 26)), 0, 255);
        g = clamp(Math.round(62 + adjLum * (255 - 62)), 0, 255);
        b = clamp(Math.round(140 + adjLum * (255 - 140)), 0, 255);
      }
    } else if (colorMode === 'deep_black') {
      const adjLum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (removeWhiteBg) {
        r = clamp(Math.round(17 + adjLum * 22), 0, 255);
        g = clamp(Math.round(24 + adjLum * 24), 0, 255);
        b = clamp(Math.round(39 + adjLum * 28), 0, 255);
      } else {
        r = clamp(Math.round(17 + adjLum * (255 - 17)), 0, 255);
        g = clamp(Math.round(24 + adjLum * (255 - 24)), 0, 255);
        b = clamp(Math.round(39 + adjLum * (255 - 39)), 0, 255);
      }
    }

    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  }

  // Pass 1.5: CCA Signature Isolation + Despeckle (only on spatial images with white-bg removal)
  if (isSpatialEligible && removeWhiteBg) {
    if (options.isolateSignature !== false && !alreadyTransparent) {
      isolateSignatureComponents(out, width, height, photoMask);
    }
    if (options.despeckle !== false) {
      despeckleAlpha(out, width, height);
    }
  }

  // Pass 2: Morphological stroke dilation (boldness 1 or 2)
  const radius = options.boldness;
  if (radius === 1 || radius === 2) {
    const dilated = new Uint8ClampedArray(out);
    const maxDistSq = radius === 1 ? 2 : 5;

    for (let y = 0; y < height; y++) {
      const yMin = Math.max(0, y - radius);
      const yMax = Math.min(height - 1, y + radius);
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        let bestA = out[idx + 3];
        let bestR = out[idx];
        let bestG = out[idx + 1];
        let bestB = out[idx + 2];
        let bestLum = bestA > 0 ? 0.299 * bestR + 0.587 * bestG + 0.114 * bestB : 256;

        const xMin = Math.max(0, x - radius);
        const xMax = Math.min(width - 1, x + radius);

        for (let ny = yMin; ny <= yMax; ny++) {
          const dy = ny - y;
          const rowOffset = ny * width;
          for (let nx = xMin; nx <= xMax; nx++) {
            const dx = nx - x;
            if (dx * dx + dy * dy > maxDistSq) continue;
            const nIdx = (rowOffset + nx) * 4;
            const nA = out[nIdx + 3];
            if (nA === 0) continue;

            const nR = out[nIdx];
            const nG = out[nIdx + 1];
            const nB = out[nIdx + 2];
            const nLum = 0.299 * nR + 0.587 * nG + 0.114 * nB;

            if (nA > bestA || (nA === bestA && nLum < bestLum)) {
              bestA = nA;
              bestR = nR;
              bestG = nG;
              bestB = nB;
              bestLum = nLum;
            }
          }
        }

        dilated[idx] = bestR;
        dilated[idx + 1] = bestG;
        dilated[idx + 2] = bestB;
        dilated[idx + 3] = bestA;
      }
    }

    return createImageDataSafe(dilated, width, height);
  }

  return createImageDataSafe(out, width, height);
}

/**
 * Pure bounding-box + vertical-aspect Auto-Fit calculator (testable without DOM).
 */
export function computeAutoFitFromInkBounds(
  inkBounds: { minX: number; maxX: number; minY: number; maxY: number },
  canvasW: number,
  canvasH: number,
  detectedAngleDeg = 0
): AutoFitSignatureResult {
  const inkW = Math.max(1, inkBounds.maxX - inkBounds.minX + 1);
  const inkH = Math.max(1, inkBounds.maxY - inkBounds.minY + 1);
  const isVerticalSignature = inkH > inkW * 0.87;

  // Map analysis coordinates to 900x450 export coordinates
  const scaleToExportX = SIGNATURE_EXPORT_WIDTH / canvasW;
  const scaleToExportY = SIGNATURE_EXPORT_HEIGHT / canvasH;

  const expW = inkW * scaleToExportX;
  const expH = inkH * scaleToExportY;
  const expCenterX = ((inkBounds.minX + inkBounds.maxX) / 2) * scaleToExportX;
  const expCenterY = ((inkBounds.minY + inkBounds.maxY) / 2) * scaleToExportY;

  // Generous vertical headroom for tall/vertical signatures so top/bottom flourishes never clip
  const targetMaxW = SIGNATURE_EXPORT_WIDTH * 0.8;
  const targetMaxH = SIGNATURE_EXPORT_HEIGHT * (isVerticalSignature ? 0.82 : 0.66);

  const zoom = clamp(Math.min(targetMaxW / expW, targetMaxH / expH), 0.35, 3.8);

  // Desired center in export canvas:
  // - Horizontal signature: align ink bottom cleanly to 72% baseline (clamped so top stays >= 8%)
  // - Vertical/tall signature: center vertically around 52% so neither top nor bottom clips
  const desiredCenterX = SIGNATURE_EXPORT_WIDTH / 2;
  let desiredCenterY = SIGNATURE_EXPORT_HEIGHT * 0.52;
  if (!isVerticalSignature) {
    const scaledHalfH = (expH * zoom) / 2;
    const baselineY = SIGNATURE_EXPORT_HEIGHT * SIGNATURE_BASELINE_RATIO;
    const minCenterY = SIGNATURE_EXPORT_HEIGHT * 0.08 + scaledHalfH;
    desiredCenterY = Math.max(minCenterY, baselineY - scaledHalfH);
  }

  // Because renderProcessedSignatureCanvas translates by (W/2 + offsetX, H/2 + offsetY) then scales around image center:
  // A point at (expCenterX - W/2, expCenterY - H/2) at zoom=1 moves to (W/2 + offsetX + (expCenterX - W/2) * zoom).
  const dxFromCanvasCenter = expCenterX - SIGNATURE_EXPORT_WIDTH / 2;
  const dyFromCanvasCenter = expCenterY - SIGNATURE_EXPORT_HEIGHT / 2;

  const offsetX = Math.round(desiredCenterX - SIGNATURE_EXPORT_WIDTH / 2 - dxFromCanvasCenter * zoom);
  const offsetY = Math.round(desiredCenterY - SIGNATURE_EXPORT_HEIGHT / 2 - dyFromCanvasCenter * zoom);

  return {
    transform: {
      offsetX: clamp(offsetX, -600, 600),
      offsetY: clamp(offsetY, -350, 350),
      zoom: Math.round(zoom * 100) / 100,
      rotationDeg: detectedAngleDeg,
    },
    isVerticalSignature,
    detectedAngleDeg,
    hasInk: true,
  };
}

/**
 * Analyzes a loaded HTMLImageElement using the 6-stage pipeline and returns optimal
 * Auto-Deskew + Auto-Fit transform (supporting both horizontal & tall/vertical signatures).
 */
export function computeAutoFitSignatureTransform(
  img: HTMLImageElement,
  options: SignatureEnhanceOptions,
  autoDeskew = true
): AutoFitSignatureResult {
  const analysisW = 450;
  const analysisH = 225;

  const firstPass = renderProcessedSignatureCanvas(
    img,
    analysisW,
    analysisH,
    DEFAULT_SIGNATURE_TRANSFORM,
    options
  );
  const ctx1 = firstPass.getContext('2d', { willReadFrequently: true });
  if (!ctx1) {
    return {
      transform: { ...DEFAULT_SIGNATURE_TRANSFORM },
      isVerticalSignature: false,
      detectedAngleDeg: 0,
      hasInk: false,
    };
  }

  const data1 = ctx1.getImageData(0, 0, analysisW, analysisH);
  const detectedAngleDeg = autoDeskew ? estimateSignatureDeskewAngle(data1) : 0;

  let targetData = data1;
  if (detectedAngleDeg !== 0) {
    const deskewedCanvas = renderProcessedSignatureCanvas(
      img,
      analysisW,
      analysisH,
      { ...DEFAULT_SIGNATURE_TRANSFORM, rotationDeg: detectedAngleDeg },
      options
    );
    const ctx2 = deskewedCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx2) {
      targetData = ctx2.getImageData(0, 0, analysisW, analysisH);
    }
  }

  let minX = analysisW;
  let maxX = -1;
  let minY = analysisH;
  let maxY = -1;
  const px = targetData.data;

  for (let y = 0; y < analysisH; y++) {
    const rowOff = y * analysisW;
    for (let x = 0; x < analysisW; x++) {
      if (px[(rowOff + x) * 4 + 3] > 28) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      transform: { ...DEFAULT_SIGNATURE_TRANSFORM, rotationDeg: detectedAngleDeg },
      isVerticalSignature: false,
      detectedAngleDeg,
      hasInk: false,
    };
  }

  return computeAutoFitFromInkBounds(
    { minX, maxX, minY, maxY },
    analysisW,
    analysisH,
    detectedAngleDeg
  );
}

/**
 * Applies optional manual touch-up eraser strokes (in 900x450 export coordinates) onto a canvas.
 */
function applyEraserStrokes(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes?: SignatureEraserStroke[]
): void {
  if (!strokes || strokes.length === 0) return;

  const scaleX = width / SIGNATURE_EXPORT_WIDTH;
  const scaleY = height / SIGNATURE_EXPORT_HEIGHT;
  const radiusScale = (scaleX + scaleY) / 2;

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,1)';
  ctx.fillStyle = 'rgba(0,0,0,1)';

  for (const stroke of strokes) {
    if (!stroke.points || stroke.points.length === 0) continue;
    const r = Math.max(2, stroke.radius * radiusScale);
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      ctx.beginPath();
      ctx.arc(p.x * scaleX, p.y * scaleY, r, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.lineWidth = r * 2;
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x * scaleX, stroke.points[0].y * scaleY);
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i].x * scaleX, stroke.points[i].y * scaleY);
      }
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Renders the transformed & ink-enhanced signature onto a new HTMLCanvasElement.
 */
export function renderProcessedSignatureCanvas(
  img: HTMLImageElement,
  width: number,
  height: number,
  transform: SignatureTransform,
  options: SignatureEnhanceOptions,
  eraserStrokes?: SignatureEraserStroke[]
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, width, height);

  const natW = img.naturalWidth || img.width || 1;
  const natH = img.naturalHeight || img.height || 1;

  // Base fit scale so the image fills ~88% of the canvas cleanly at zoom = 1
  const baseScale = Math.min(width / natW, height / natH) * 0.88;
  const scale = baseScale * clamp(transform.zoom, 0.2, 5);

  const scaleX = width / SIGNATURE_EXPORT_WIDTH;
  const scaleY = height / SIGNATURE_EXPORT_HEIGHT;
  const cx = width / 2 + transform.offsetX * scaleX;
  const cy = height / 2 + transform.offsetY * scaleY;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((transform.rotationDeg * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, -natW / 2, -natH / 2, natW, natH);
  ctx.restore();

  const sourceHasTransparency =
    options.sourceHasTransparency !== undefined
      ? options.sourceHasTransparency
      : detectImageElementTransparency(img);

  const rawData = ctx.getImageData(0, 0, width, height);
  const processed = applySignatureInkEnhancement(rawData, {
    ...options,
    sourceHasTransparency,
  });
  ctx.putImageData(processed, 0, 0);

  applyEraserStrokes(ctx, width, height, eraserStrokes);

  return canvas;
}

/**
 * Renders the raw untransformed-enhancement (original photo) with current pan/zoom/rotation
 * for instant Before/After visual comparison.
 */
export function renderOriginalSignatureCanvas(
  img: HTMLImageElement,
  width: number,
  height: number,
  transform: SignatureTransform
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.clearRect(0, 0, width, height);

  const natW = img.naturalWidth || img.width || 1;
  const natH = img.naturalHeight || img.height || 1;
  const baseScale = Math.min(width / natW, height / natH) * 0.88;
  const scale = baseScale * clamp(transform.zoom, 0.2, 5);

  const scaleX = width / SIGNATURE_EXPORT_WIDTH;
  const scaleY = height / SIGNATURE_EXPORT_HEIGHT;
  const cx = width / 2 + transform.offsetX * scaleX;
  const cy = height / 2 + transform.offsetY * scaleY;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((transform.rotationDeg * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, -natW / 2, -natH / 2, natW, natH);
  ctx.restore();

  return canvas;
}

/**
 * Exports the processed signature at standard 900 × 450 px PNG File.
 */
export async function exportSignaturePngFile(
  img: HTMLImageElement,
  transform: SignatureTransform,
  options: SignatureEnhanceOptions,
  fileName = 'signature.png',
  eraserStrokes?: SignatureEraserStroke[]
): Promise<File> {
  const canvas = renderProcessedSignatureCanvas(
    img,
    SIGNATURE_EXPORT_WIDTH,
    SIGNATURE_EXPORT_HEIGHT,
    transform,
    options,
    eraserStrokes
  );

  const finalName = fileName.toLowerCase().endsWith('.png')
    ? fileName
    : `${fileName.replace(/\.[^.]+$/, '')}.png`;

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('ไม่สามารถสร้างไฟล์ PNG ลายเซ็นได้'));
      },
      'image/png',
      1.0
    );
  });

  return new File([blob], finalName, { type: 'image/png' });
}
