import { CustomThemePalette } from '../shared/types';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [
    Math.round(clamp((r1 + m) * 255, 0, 255)),
    Math.round(clamp((g1 + m) * 255, 0, 255)),
    Math.round(clamp((b1 + m) * 255, 0, 255)),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

/**
 * Extract an adaptive, high-contrast button & accent palette from raw RGBA pixel data.
 */
export function extractPaletteFromRgba(data: Uint8ClampedArray): CustomThemePalette {
  const BUCKETS = 24;
  const scores = new Float64Array(BUCKETS);
  const sumR = new Float64Array(BUCKETS);
  const sumG = new Float64Array(BUCKETS);
  const sumB = new Float64Array(BUCKETS);
  const weightSum = new Float64Array(BUCKETS);

  let lumTotal = 0;
  let rTotal = 0;
  let gTotal = 0;
  let bTotal = 0;
  let count = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    lumTotal += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    rTotal += r;
    gTotal += g;
    bTotal += b;
    count++;

    const [h, s, l] = rgbToHsl(r, g, b);
    if (s < 0.14 || l < 0.08 || l > 0.92) continue;

    const bucket = Math.floor(((h % 360) / 360) * BUCKETS) % BUCKETS;
    // Prefer vibrant mid-tone colors over muddy shadows or washed highlights
    const lWeight = Math.max(0.15, 1 - Math.abs(l - 0.52) * 1.45);
    const w = Math.pow(s, 1.55) * lWeight;
    scores[bucket] += w;
    sumR[bucket] += r * w;
    sumG[bucket] += g * w;
    sumB[bucket] += b * w;
    weightSum[bucket] += w;
  }

  const avgLum = count > 0 ? lumTotal / count : 40;
  const isDark = avgLum < 138;

  let bestBucket = -1;
  let bestScore = 0;
  for (let i = 0; i < BUCKETS; i++) {
    if (scores[i] > bestScore) {
      bestScore = scores[i];
      bestBucket = i;
    }
  }

  let h1: number;
  let s1: number;
  let l1: number;

  if (bestBucket >= 0 && weightSum[bestBucket] > 0 && bestScore > count * 0.004) {
    const r = sumR[bestBucket] / weightSum[bestBucket];
    const g = sumG[bestBucket] / weightSum[bestBucket];
    const b = sumB[bestBucket] / weightSum[bestBucket];
    [h1, s1, l1] = rgbToHsl(r, g, b);
    s1 = clamp(s1, 0.50, 0.88);
    l1 = isDark ? clamp(l1, 0.48, 0.62) : clamp(l1, 0.38, 0.50);
  } else {
    // Low-saturation / monochrome image: derive a tasteful cool or warm tint from average color
    const avgR = count > 0 ? rTotal / count : 96;
    const avgG = count > 0 ? gTotal / count : 112;
    const avgB = count > 0 ? bTotal / count : 140;
    const [ah, as] = rgbToHsl(avgR, avgG, avgB);
    h1 = as > 0.04 ? ah : 215;
    s1 = as > 0.04 ? clamp(as * 2.2, 0.24, 0.45) : 0.32;
    l1 = isDark ? 0.56 : 0.42;
  }

  // Find a harmonious secondary color at least ~30deg away in hue, or shift primary hue gracefully
  let secondBucket = -1;
  let secondScore = 0;
  for (let i = 0; i < BUCKETS; i++) {
    if (i === bestBucket || scores[i] <= 0) continue;
    const dist = Math.min(Math.abs(i - bestBucket), BUCKETS - Math.abs(i - bestBucket));
    if (dist < 2) continue;
    if (scores[i] > secondScore) {
      secondScore = scores[i];
      secondBucket = i;
    }
  }

  let h2: number;
  let s2: number;
  let l2: number;
  if (secondBucket >= 0 && secondScore >= bestScore * 0.22 && weightSum[secondBucket] > 0) {
    const r = sumR[secondBucket] / weightSum[secondBucket];
    const g = sumG[secondBucket] / weightSum[secondBucket];
    const b = sumB[secondBucket] / weightSum[secondBucket];
    [h2, s2, l2] = rgbToHsl(r, g, b);
    // Keep gradient smooth by nudging hue if nearly complementary
    const diff = ((h2 - h1 + 540) % 360) - 180;
    if (Math.abs(diff) > 95) {
      h2 = (h1 + (diff >= 0 ? 42 : -42) + 360) % 360;
    }
    s2 = clamp(s2, 0.45, 0.86);
    l2 = isDark ? clamp(l2, 0.44, 0.58) : clamp(l2, 0.36, 0.48);
  } else {
    h2 = (h1 + 26) % 360;
    s2 = clamp(s1 * 0.94, 0.30, 0.86);
    l2 = clamp(l1 - 0.07, 0.32, 0.56);
  }

  const [r1, g1, b1] = hslToRgb(h1, s1, l1);
  const [r2, g2, b2] = hslToRgb(h2, s2, l2);
  const hoverL = isDark ? clamp(l1 + 0.08, 0.54, 0.72) : clamp(l1 - 0.07, 0.28, 0.44);
  const [rh, gh, bh] = hslToRgb(h1, clamp(s1 + 0.04, 0.35, 0.92), hoverL);

  // Pick crisp accessible text color on top of the primary button
  const lum1 = relativeLuminance(r1, g1, b1);
  const lum2 = relativeLuminance(r2, g2, b2);
  const avgBtnLum = (lum1 + lum2) / 2;
  const onAccent = avgBtnLum > 0.44 ? '#0f172a' : '#ffffff';

  return {
    accent: rgbToHex(r1, g1, b1),
    accent2: rgbToHex(r2, g2, b2),
    accentHover: rgbToHex(rh, gh, bh),
    accentSoft: `rgba(${r1}, ${g1}, ${b1}, ${isDark ? 0.24 : 0.16})`,
    accentRgb: `${r1}, ${g1}, ${b1}`,
    isDark,
    onAccent,
  };
}

/**
 * Loads a user-picked image File, extracts its adaptive color palette,
 * and optimizes oversized images (> 1920px or > 1.8 MB) to keep disk & load fast.
 */
export async function processCustomBackgroundFile(
  file: File,
): Promise<{ dataUrl: string; palette: CustomThemePalette }> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('图片格式不受支持或已损坏'));
    el.src = rawDataUrl;
  });

  // Extract adaptive color palette on a compact 96x96 canvas
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 96;
  sampleCanvas.height = 96;
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!sampleCtx) throw new Error('无法初始化图像色彩分析');
  sampleCtx.drawImage(img, 0, 0, 96, 96);
  const pixels = sampleCtx.getImageData(0, 0, 96, 96).data;
  const palette = extractPaletteFromRgba(pixels);

  // Preserve animated GIFs as-is (within 8 MB); compress/resize oversized static wallpapers cleanly
  const isGif = file.type === 'image/gif';
  const maxDim = 1920;
  const needsResize = !isGif && (img.naturalWidth > maxDim || img.naturalHeight > maxDim || file.size > 1.8 * 1024 * 1024);

  if (!needsResize) {
    if (file.size > 8 * 1024 * 1024) {
      throw new Error('GIF 动图体积超过 8 MB 上限，请选择更小的图片');
    }
    return { dataUrl: rawDataUrl, palette };
  }

  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const outCanvas = document.createElement('canvas');
  outCanvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  outCanvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return { dataUrl: rawDataUrl, palette };
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(img, 0, 0, outCanvas.width, outCanvas.height);

  // Prefer webp (smaller & high quality), fallback to jpeg
  let optimized = outCanvas.toDataURL('image/webp', 0.88);
  if (!optimized.startsWith('data:image/webp')) {
    optimized = outCanvas.toDataURL('image/jpeg', 0.88);
  }
  return { dataUrl: optimized, palette };
}
