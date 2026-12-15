/**
 * Pure HTML5 Canvas Signature Image Processor (Zero External Dependencies)
 * Standard: 2:1 aspect ratio, 900 × 450 px PNG export, 72% Y baseline alignment.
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

export interface SignatureTransform {
  /** Horizontal pan offset in export-canvas pixels (900px reference width) */
  offsetX: number;
  /** Vertical pan offset in export-canvas pixels (450px reference height) */
  offsetY: number;
  /** Zoom multiplier (e.g. 0.5 to 3.5, default 1) */
  zoom: number;
  /** Rotation in degrees (e.g. -180 to 180) */
  rotationDeg: number;
}

export interface SignatureEnhanceOptions {
  /** Automatically remove white/paper background to transparent alpha */
  removeWhiteBg: boolean;
  /** Luminance threshold (0–255) above which pixels become fully transparent */
  bgThreshold: number;
  /** Ink contrast/deepening strength (0–100) */
  inkContrast: number;
  /** Morphological stroke thickening radius (0 = ปกติ, 1 = หนาขึ้น, 2 = หนามาก) */
  boldness: SignatureBoldness;
  /** Output ink color mode */
  colorMode: SignatureInkColorMode;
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
};

const FEATHER_BAND = 42;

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
 * Pure pixel-level ink enhancement:
 * 1. Soft Alpha Matte white-background removal (anti-aliased feather band)
 * 2. Ink contrast / deepening (preserving hue in 'original' mode)
 * 3. Color mode remapping ('original' | 'official_blue' | 'deep_black')
 * 4. Morphological stroke dilation (boldness 0 / 1 / 2) copying richest neighbor RGB
 */
export function applySignatureInkEnhancement(
  imageData: ImageData,
  options: SignatureEnhanceOptions
): ImageData {
  const { width, height } = imageData;
  const src = imageData.data;
  const len = src.length;
  const out = new Uint8ClampedArray(len);

  const removeWhiteBg = options.removeWhiteBg;
  const bgThreshold = clamp(Math.round(options.bgThreshold), 1, 255);
  const featherLow = Math.max(0, bgThreshold - FEATHER_BAND);
  const featherSpan = Math.max(1, bgThreshold - featherLow);
  const contrastNorm = clamp(options.inkContrast, 0, 100) / 100;
  const gamma = 1 + contrastNorm * 0.9;
  const colorMode = options.colorMode;

  // Pass 1: Soft alpha matte + ink contrast + color mode
  for (let i = 0; i < len; i += 4) {
    let r = src[i];
    let g = src[i + 1];
    let b = src[i + 2];
    let a = src[i + 3];

    if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    // 1. Soft Alpha Matte
    if (removeWhiteBg) {
      if (lum >= bgThreshold) {
        out[i] = 0;
        out[i + 1] = 0;
        out[i + 2] = 0;
        out[i + 3] = 0;
        continue;
      } else if (lum > featherLow) {
        const factor = (bgThreshold - lum) / featherSpan;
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

    // 2. Ink Contrast / Deepening
    if (contrastNorm > 0) {
      r = Math.round(255 * Math.pow(r / 255, gamma));
      g = Math.round(255 * Math.pow(g / 255, gamma));
      b = Math.round(255 * Math.pow(b / 255, gamma));
      if (a > 24) {
        a = Math.min(255, Math.round(a * (1 + contrastNorm * 0.35)));
      }
    }

    // 3. Color Mode
    if (colorMode === 'official_blue') {
      const adjLum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (removeWhiteBg) {
        // Map toward #1A3E8C (26, 62, 140) while preserving subtle shading
        r = clamp(Math.round(26 + adjLum * 26), 0, 255);
        g = clamp(Math.round(62 + adjLum * 34), 0, 255);
        b = clamp(Math.round(140 + adjLum * 32), 0, 255);
      } else {
        // Preserve white paper background while tinting dark ink to #1A3E8C
        r = clamp(Math.round(26 + adjLum * (255 - 26)), 0, 255);
        g = clamp(Math.round(62 + adjLum * (255 - 62)), 0, 255);
        b = clamp(Math.round(140 + adjLum * (255 - 140)), 0, 255);
      }
    } else if (colorMode === 'deep_black') {
      const adjLum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (removeWhiteBg) {
        // Map toward #111827 (17, 24, 39) while preserving subtle shading
        r = clamp(Math.round(17 + adjLum * 22), 0, 255);
        g = clamp(Math.round(24 + adjLum * 24), 0, 255);
        b = clamp(Math.round(39 + adjLum * 28), 0, 255);
      } else {
        // Preserve white paper background while tinting dark ink to #111827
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
 * Renders the transformed & ink-enhanced signature onto a new HTMLCanvasElement.
 */
export function renderProcessedSignatureCanvas(
  img: HTMLImageElement,
  width: number,
  height: number,
  transform: SignatureTransform,
  options: SignatureEnhanceOptions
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

  const rawData = ctx.getImageData(0, 0, width, height);
  const processed = applySignatureInkEnhancement(rawData, options);
  ctx.putImageData(processed, 0, 0);

  return canvas;
}

/**
 * Exports the processed signature at standard 900 × 450 px PNG File.
 */
export async function exportSignaturePngFile(
  img: HTMLImageElement,
  transform: SignatureTransform,
  options: SignatureEnhanceOptions,
  fileName = 'signature.png'
): Promise<File> {
  const canvas = renderProcessedSignatureCanvas(
    img,
    SIGNATURE_EXPORT_WIDTH,
    SIGNATURE_EXPORT_HEIGHT,
    transform,
    options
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
