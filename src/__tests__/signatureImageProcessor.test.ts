import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
  KP7_PREVIEW_SCALE,
  KP7_SIGNATURE_BOX_HEIGHT,
  KP7_SIGNATURE_BOX_WIDTH,
  SIGNATURE_ASPECT_RATIO,
  SIGNATURE_BASELINE_RATIO,
  SIGNATURE_EXPORT_HEIGHT,
  SIGNATURE_EXPORT_WIDTH,
  applySignatureInkEnhancement,
  computeAutoFitFromInkBounds,
  detectHasTransparency,
  estimateSignatureDeskewAngle,
  getPresetEnhanceOptions,
  type SignatureEnhanceOptions,
} from '@/utils/signatureImageProcessor';

function makeImageData(
  width: number,
  height: number,
  pixels: [number, number, number, number][]
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < pixels.length; i++) {
    const [r, g, b, a] = pixels[i];
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { data, width, height, colorSpace: 'srgb' } as ImageData;
}

describe('signatureImageProcessor', () => {
  it('exports standard 2:1 dimensions and 72% baseline constants', () => {
    expect(SIGNATURE_EXPORT_WIDTH).toBe(900);
    expect(SIGNATURE_EXPORT_HEIGHT).toBe(450);
    expect(SIGNATURE_ASPECT_RATIO).toBe(2);
    expect(SIGNATURE_BASELINE_RATIO).toBe(0.72);
    expect(SIGNATURE_EXPORT_WIDTH / SIGNATURE_EXPORT_HEIGHT).toBe(SIGNATURE_ASPECT_RATIO);
    expect(KP7_SIGNATURE_BOX_WIDTH).toBe(460);
    expect(KP7_SIGNATURE_BOX_HEIGHT).toBe(230);
    expect(KP7_PREVIEW_SCALE).toBeCloseTo(1 / 3, 6);
    expect(Math.round(KP7_SIGNATURE_BOX_WIDTH * KP7_PREVIEW_SCALE)).toBe(153);
    expect(Math.round(KP7_SIGNATURE_BOX_HEIGHT * KP7_PREVIEW_SCALE)).toBe(77);
  });

  it('removes white background pixels to alpha = 0 and feathers anti-aliased edges', () => {
    // 3x1 image: pure white (255,255,255), feather gray (200,200,200), dark blue ink (20,50,160)
    const img = makeImageData(3, 1, [
      [255, 255, 255, 255],
      [200, 200, 200, 255],
      [20, 50, 160, 255],
    ]);

    const opts: SignatureEnhanceOptions = {
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: true,
      bgThreshold: 215,
      inkContrast: 0,
      boldness: 0,
      colorMode: 'original',
    };

    const result = applySignatureInkEnhancement(img, opts);

    // Pixel 0: pure white -> fully transparent
    expect(result.data[3]).toBe(0);

    // Pixel 1: luminance 200 is inside feather band [173..215] -> partial alpha
    expect(result.data[7]).toBeGreaterThan(0);
    expect(result.data[7]).toBeLessThan(255);

    // Pixel 2: blue ink -> remains opaque with original blue hue preserved
    expect(result.data[11]).toBe(255);
    expect(result.data[10]).toBeGreaterThan(result.data[9]); // B > G
    expect(result.data[9]).toBeGreaterThan(result.data[8]); // G > R
  });

  it('preserves white background when removeWhiteBg is false', () => {
    const img = makeImageData(1, 1, [[255, 255, 255, 255]]);
    const result = applySignatureInkEnhancement(img, {
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: false,
      inkContrast: 0,
      boldness: 0,
      colorMode: 'original',
    });
    expect(result.data[3]).toBe(255);
  });

  it('recolors ink properly in official_blue and deep_black modes', () => {
    // Neutral dark gray ink pixel (40, 40, 40)
    const img = makeImageData(1, 1, [[40, 40, 40, 255]]);

    const blueRes = applySignatureInkEnhancement(img, {
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: true,
      inkContrast: 20,
      boldness: 0,
      colorMode: 'official_blue',
    });
    expect(blueRes.data[3]).toBe(255);
    expect(blueRes.data[2]).toBeGreaterThan(130); // strong blue channel (#1A3E8C)
    expect(blueRes.data[2]).toBeGreaterThan(blueRes.data[1]);
    expect(blueRes.data[1]).toBeGreaterThan(blueRes.data[0]);

    // Bright blue ink pixel recolored to deep_black
    const blueInk = makeImageData(1, 1, [[20, 60, 180, 255]]);
    const blackRes = applySignatureInkEnhancement(blueInk, {
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: true,
      inkContrast: 20,
      boldness: 0,
      colorMode: 'deep_black',
    });
    expect(blackRes.data[3]).toBe(255);
    expect(blackRes.data[0]).toBeLessThan(50);
    expect(blackRes.data[1]).toBeLessThan(55);
    expect(blackRes.data[2]).toBeLessThan(70);
  });

  it('expands stroke alpha into neighboring transparent pixels when boldness = 1', () => {
    // 3x3 white image with a single blue ink pixel at center (1, 1)
    const white: [number, number, number, number] = [255, 255, 255, 255];
    const ink: [number, number, number, number] = [20, 55, 150, 255];
    const img = makeImageData(3, 3, [
      white, white, white,
      white, ink,   white,
      white, white, white,
    ]);

    const result = applySignatureInkEnhancement(img, {
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: true,
      bgThreshold: 215,
      inkContrast: 0,
      boldness: 1,
      colorMode: 'original',
    });

    // Center (1,1) is opaque
    const centerIdx = (1 * 3 + 1) * 4;
    expect(result.data[centerIdx + 3]).toBe(255);

    // Cardinal neighbor (1,0) should now be dilated with ink alpha & RGB (no white halo)
    const topIdx = (0 * 3 + 1) * 4;
    expect(result.data[topIdx + 3]).toBe(255);
    expect(result.data[topIdx + 2]).toBeGreaterThan(result.data[topIdx]); // blue ink copied
  });

  it('keeps white paper background white when removeWhiteBg is false and colorMode is official_blue or deep_black', () => {
    const img = makeImageData(2, 1, [
      [255, 255, 255, 255], // white paper
      [20, 20, 20, 255], // dark ink
    ]);

    const blueRes = applySignatureInkEnhancement(img, {
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: false,
      inkContrast: 0,
      boldness: 0,
      colorMode: 'official_blue',
    });
    // White pixel remains white (255,255,255,255)
    expect(blueRes.data[0]).toBe(255);
    expect(blueRes.data[1]).toBe(255);
    expect(blueRes.data[2]).toBe(255);
    expect(blueRes.data[3]).toBe(255);
    // Dark ink becomes official blue
    expect(blueRes.data[6]).toBeGreaterThan(130);
    expect(blueRes.data[6]).toBeGreaterThan(blueRes.data[4]);

    const blackRes = applySignatureInkEnhancement(img, {
      ...DEFAULT_SIGNATURE_ENHANCE_OPTIONS,
      removeWhiteBg: false,
      inkContrast: 0,
      boldness: 0,
      colorMode: 'deep_black',
    });
    expect(blackRes.data[0]).toBe(255);
    expect(blackRes.data[1]).toBe(255);
    expect(blackRes.data[2]).toBe(255);
    expect(blackRes.data[4]).toBeLessThan(50);
  });

  it('removes half-shadowed paper under warm yellow light while preserving continuous blue pen stroke', () => {
    const W = 80;
    const H = 40;
    const data = new Uint8ClampedArray(W * H * 4);
    const isStroke = (x: number, y: number) => x >= 12 && x <= 67 && y >= 18 && y <= 21;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (isStroke(x, y)) {
          data[idx] = 20;
          data[idx + 1] = 45;
          data[idx + 2] = 135;
          data[idx + 3] = 255;
        } else {
          // Left half: bright warm yellow-white paper RGB(242,236,210)
          // Right half: shadowed paper RGB(132,128,118) with realistic penumbra around x = 40
          const t = x <= 32 ? 0 : x >= 48 ? 1 : (x - 32) / 16;
          data[idx] = Math.round(242 + (132 - 242) * t);
          data[idx + 1] = Math.round(236 + (128 - 236) * t);
          data[idx + 2] = Math.round(210 + (118 - 210) * t);
          data[idx + 3] = 255;
        }
      }
    }

    const img = { data, width: W, height: H, colorSpace: 'srgb' } as ImageData;
    const result = applySignatureInkEnhancement(img, getPresetEnhanceOptions('camscanner_auto'));

    let paperTotal = 0;
    let paperTransparent = 0;
    let leftPaperTotal = 0;
    let leftPaperTransparent = 0;
    let rightPaperTotal = 0;
    let rightPaperTransparent = 0;
    let strokeTotal = 0;
    let strokeOpaque = 0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = result.data[(y * W + x) * 4 + 3];
        if (isStroke(x, y)) {
          strokeTotal++;
          if (a >= 180) strokeOpaque++;
        } else {
          paperTotal++;
          if (a === 0) paperTransparent++;
          if (x < 40) {
            leftPaperTotal++;
            if (a === 0) leftPaperTransparent++;
          } else {
            rightPaperTotal++;
            if (a === 0) rightPaperTransparent++;
          }
        }
      }
    }

    expect(paperTransparent / paperTotal).toBeGreaterThanOrEqual(0.98);
    expect(leftPaperTransparent / leftPaperTotal).toBeGreaterThanOrEqual(0.98);
    expect(rightPaperTransparent / rightPaperTotal).toBeGreaterThanOrEqual(0.98);
    expect(strokeOpaque / strokeTotal).toBeGreaterThanOrEqual(0.9);
  });

  it('cleans low-light dim room photo paper to transparent while preserving ink stroke', () => {
    const W = 80;
    const H = 40;
    const data = new Uint8ClampedArray(W * H * 4);
    const isStroke = (x: number, y: number) => x >= 14 && x <= 65 && y >= 18 && y <= 21;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (isStroke(x, y)) {
          data[idx] = 18;
          data[idx + 1] = 22;
          data[idx + 2] = 42;
          data[idx + 3] = 255;
        } else {
          // Dim room paper
          data[idx] = 78;
          data[idx + 1] = 75;
          data[idx + 2] = 70;
          data[idx + 3] = 255;
        }
      }
    }

    const img = { data, width: W, height: H, colorSpace: 'srgb' } as ImageData;
    const result = applySignatureInkEnhancement(img, getPresetEnhanceOptions('camscanner_auto'));

    let paperTotal = 0;
    let paperTransparent = 0;
    let strokeTotal = 0;
    let strokeOpaque = 0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = result.data[(y * W + x) * 4 + 3];
        if (isStroke(x, y)) {
          strokeTotal++;
          if (a >= 180) strokeOpaque++;
        } else {
          paperTotal++;
          if (a === 0) paperTransparent++;
        }
      }
    }

    expect(paperTransparent / paperTotal).toBeGreaterThanOrEqual(0.95);
    expect(strokeOpaque / strokeTotal).toBeGreaterThanOrEqual(0.9);
  });

  it('isolates central signature via CCA by removing border-touching table edge and distant stray blotch', () => {
    const W = 100;
    const H = 60;
    const data = new Uint8ClampedArray(W * H * 4);

    const isSignature = (x: number, y: number) => x >= 34 && x <= 62 && y >= 25 && y <= 31;
    const isTableEdge = (x: number, y: number) => x >= 0 && x <= 14 && y >= 0 && y <= 12;
    const isStrayBlotch = (x: number, y: number) => x >= 91 && x <= 95 && y >= 55 && y <= 58;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (isSignature(x, y)) {
          data[idx] = 20;
          data[idx + 1] = 45;
          data[idx + 2] = 140;
          data[idx + 3] = 255;
        } else if (isTableEdge(x, y)) {
          data[idx] = 28;
          data[idx + 1] = 28;
          data[idx + 2] = 28;
          data[idx + 3] = 255;
        } else if (isStrayBlotch(x, y)) {
          data[idx] = 35;
          data[idx + 1] = 35;
          data[idx + 2] = 35;
          data[idx + 3] = 255;
        } else {
          data[idx] = 248;
          data[idx + 1] = 248;
          data[idx + 2] = 248;
          data[idx + 3] = 255;
        }
      }
    }

    const img = { data, width: W, height: H, colorSpace: 'srgb' } as ImageData;
    const result = applySignatureInkEnhancement(img, {
      ...getPresetEnhanceOptions('camscanner_auto'),
      shadowRemoval: false,
      autoThreshold: false,
      bgThreshold: 215,
      isolateSignature: true,
      despeckle: false,
    });

    let sigTotal = 0;
    let sigOpaque = 0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = result.data[(y * W + x) * 4 + 3];
        if (isTableEdge(x, y)) {
          expect(a).toBe(0);
        } else if (isStrayBlotch(x, y)) {
          expect(a).toBe(0);
        } else if (isSignature(x, y)) {
          sigTotal++;
          if (a >= 200) sigOpaque++;
        }
      }
    }

    expect(sigOpaque / sigTotal).toBeGreaterThanOrEqual(0.95);
  });

  it('removes isolated 1x1 dust dots via despeckle while keeping continuous stroke intact', () => {
    const W = 40;
    const H = 30;
    const data = new Uint8ClampedArray(W * H * 4);

    const isStroke = (x: number, y: number) => x >= 10 && x <= 30 && y >= 14 && y <= 16;
    const dustDots: Array<[number, number]> = [
      [12, 8],
      [20, 22],
      [28, 10],
    ];
    const isDust = (x: number, y: number) => dustDots.some(([dx, dy]) => dx === x && dy === y);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (isStroke(x, y)) {
          data[idx] = 20;
          data[idx + 1] = 40;
          data[idx + 2] = 120;
          data[idx + 3] = 255;
        } else if (isDust(x, y)) {
          data[idx] = 30;
          data[idx + 1] = 30;
          data[idx + 2] = 30;
          data[idx + 3] = 255;
        } else {
          data[idx] = 250;
          data[idx + 1] = 250;
          data[idx + 2] = 250;
          data[idx + 3] = 255;
        }
      }
    }

    const img = { data, width: W, height: H, colorSpace: 'srgb' } as ImageData;
    const result = applySignatureInkEnhancement(img, {
      ...getPresetEnhanceOptions('camscanner_auto'),
      shadowRemoval: false,
      autoThreshold: false,
      bgThreshold: 215,
      isolateSignature: false,
      despeckle: true,
    });

    for (const [dx, dy] of dustDots) {
      expect(result.data[(dy * W + dx) * 4 + 3]).toBe(0);
    }

    let strokeTotal = 0;
    let strokeOpaque = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (isStroke(x, y)) {
          strokeTotal++;
          if (result.data[(y * W + x) * 4 + 3] >= 200) strokeOpaque++;
        }
      }
    }
    expect(strokeOpaque / strokeTotal).toBeGreaterThanOrEqual(0.95);
  });

  it('estimates negative deskew angle near -10 deg for a +10 deg tilted horizontal stroke and 0 deg for a vertical stroke', () => {
    const W = 160;
    const H = 80;

    // 1) +10 deg tilted horizontal stroke
    const tiltedData = new Uint8ClampedArray(W * H * 4);
    const theta = (10 * Math.PI) / 180;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    for (let t = -45; t <= 45; t += 0.5) {
      for (let n = -2; n <= 2; n += 0.5) {
        const x = Math.round(80 + t * cosT - n * sinT);
        const y = Math.round(40 + t * sinT + n * cosT);
        if (x >= 0 && x < W && y >= 0 && y < H) {
          const idx = (y * W + x) * 4;
          tiltedData[idx] = 20;
          tiltedData[idx + 1] = 40;
          tiltedData[idx + 2] = 120;
          tiltedData[idx + 3] = 255;
        }
      }
    }
    const tiltedImg = { data: tiltedData, width: W, height: H, colorSpace: 'srgb' } as ImageData;
    const angle = estimateSignatureDeskewAngle(tiltedImg);
    expect(angle).toBeLessThanOrEqual(-7.5);
    expect(angle).toBeGreaterThanOrEqual(-12.5);

    // 2) Vertical stroke (H > W) -> must return 0 deg (never rotated sideways)
    const vertData = new Uint8ClampedArray(W * H * 4);
    for (let y = 10; y <= 70; y++) {
      for (let x = 78; x <= 82; x++) {
        const idx = (y * W + x) * 4;
        vertData[idx] = 20;
        vertData[idx + 1] = 40;
        vertData[idx + 2] = 120;
        vertData[idx + 3] = 255;
      }
    }
    const vertImg = { data: vertData, width: W, height: H, colorSpace: 'srgb' } as ImageData;
    expect(estimateSignatureDeskewAngle(vertImg)).toBe(0);
  });

  it('auto-fits tall/vertical signatures without clipping and detects transparent PNGs', () => {
    // Tall signature: inkW = 60, inkH = 140 on 450x225 analysis canvas
    const bounds = { minX: 195, maxX: 254, minY: 42, maxY: 181 };
    const result = computeAutoFitFromInkBounds(bounds, 450, 225, 0);

    expect(result.hasInk).toBe(true);
    expect(result.isVerticalSignature).toBe(true);

    const scaleY = SIGNATURE_EXPORT_HEIGHT / 225;
    const expH = (bounds.maxY - bounds.minY + 1) * scaleY;
    const expCenterY = ((bounds.minY + bounds.maxY) / 2) * scaleY;
    const renderedCenterY =
      SIGNATURE_EXPORT_HEIGHT / 2 +
      result.transform.offsetY +
      (expCenterY - SIGNATURE_EXPORT_HEIGHT / 2) * result.transform.zoom;
    const renderedHalfH = (expH * result.transform.zoom) / 2;

    const topY = renderedCenterY - renderedHalfH;
    const bottomY = renderedCenterY + renderedHalfH;

    expect(topY).toBeGreaterThanOrEqual(15);
    expect(bottomY).toBeLessThanOrEqual(SIGNATURE_EXPORT_HEIGHT - 15);

    // detectHasTransparency: true for transparent PNG, false for opaque photo
    const transparentPng = makeImageData(10, 10, Array.from({ length: 100 }, (_, i) =>
      i < 10 ? [20, 40, 120, 255] : [0, 0, 0, 0]
    ));
    expect(detectHasTransparency(transparentPng)).toBe(true);

    const opaquePhoto = makeImageData(10, 10, Array.from({ length: 100 }, () => [240, 240, 240, 255]));
    expect(detectHasTransparency(opaquePhoto)).toBe(false);
  });

  it('removes dim gray paper & photo-edge dark border on a 4:3 photo letterboxed inside a 2:1 transparent canvas', () => {
    // Reproduces real bug: 2:1 canvas (120x60) with ~40% transparent left/right margins (alpha=0)
    // surrounding a 4:3 dim-gray paper photo (x=24..95, RGB 125,125,125) containing thin blue ink + a dark table edge at x=24..27.
    const W = 120;
    const H = 60;
    const data = new Uint8ClampedArray(W * H * 4);

    const isPhoto = (x: number) => x >= 24 && x <= 95;
    const isTableEdge = (x: number, y: number) => x >= 24 && x <= 27 && y >= 5 && y <= 54;
    const isInk = (x: number, y: number) =>
      x >= 46 && x <= 74 && y >= 28 && y <= 31;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (!isPhoto(x)) {
          data[idx + 3] = 0; // transparent 2:1 letterbox margin
        } else if (isTableEdge(x, y)) {
          data[idx] = 28;
          data[idx + 1] = 26;
          data[idx + 2] = 24;
          data[idx + 3] = 255;
        } else if (isInk(x, y)) {
          // Thin blue ballpoint ink on dim gray paper
          data[idx] = 65;
          data[idx + 1] = 72;
          data[idx + 2] = 112;
          data[idx + 3] = 255;
        } else {
          data[idx] = 126;
          data[idx + 1] = 126;
          data[idx + 2] = 125;
          data[idx + 3] = 255;
        }
      }
    }

    const img = { data, width: W, height: H, colorSpace: 'srgb' } as ImageData;
    const result = applySignatureInkEnhancement(img, {
      ...getPresetEnhanceOptions('camscanner_auto'),
      sourceHasTransparency: false,
    });

    let paperTotal = 0;
    let paperCleared = 0;
    let inkTotal = 0;
    let inkPreserved = 0;
    let tableTotal = 0;
    let tableCleared = 0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!isPhoto(x)) continue;
        const a = result.data[(y * W + x) * 4 + 3];
        if (isInk(x, y)) {
          inkTotal++;
          if (a >= 160) inkPreserved++;
        } else if (isTableEdge(x, y)) {
          tableTotal++;
          if (a === 0) tableCleared++;
        } else {
          paperTotal++;
          if (a === 0) paperCleared++;
        }
      }
    }

    expect(paperCleared / paperTotal).toBeGreaterThanOrEqual(0.98);
    expect(inkPreserved / inkTotal).toBeGreaterThanOrEqual(0.9);
    expect(tableCleared / tableTotal).toBe(1);
  });
});
