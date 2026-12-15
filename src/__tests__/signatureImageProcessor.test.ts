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
});
