import type { FaceScanZone, FaceTrackPoint, SplitLayoutConfig } from '../types.ts';
import { getSplitPresetLayout, sanitizeFaceTrack, sanitizeSplitLayout } from './exportHelpers.ts';

export interface NormalizedFaceBox {
  /** Center X in [0..1] */
  cx: number;
  /** Center Y in [0..1] */
  cy: number;
  /** Box width fraction in [0..1] */
  w: number;
  /** Box height fraction in [0..1] */
  h: number;
  /** Detection confidence in [0..1] */
  confidence: number;
  source: 'native_detector' | 'heuristic';
}

export interface FrameScanSample {
  /** Clip-relative time in seconds */
  t: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  nativeBoxes?: NormalizedFaceBox[];
}

export interface FaceScanResult {
  layout: SplitLayoutConfig;
  zone: FaceScanZone;
  confidence: number;
  status: 'locked' | 'fallback';
  samplesAnalyzed: number;
  faceTrack: FaceTrackPoint[];
  note: string;
}

interface ZoneBounds {
  zone: FaceScanZone;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** Prior bias favoring common trading-stream webcam overlays over bare chart center */
  prior: number;
}

const LANDSCAPE_ZONES: ZoneBounds[] = [
  { zone: 'cam_br', minX: 0.68, maxX: 1.0, minY: 0.56, maxY: 1.0, prior: 1.18 },
  { zone: 'cam_bl', minX: 0.0, maxX: 0.32, minY: 0.56, maxY: 1.0, prior: 1.16 },
  { zone: 'cam_tr', minX: 0.68, maxX: 1.0, minY: 0.0, maxY: 0.44, prior: 1.14 },
  { zone: 'cam_tl', minX: 0.0, maxX: 0.32, minY: 0.0, maxY: 0.44, prior: 1.12 },
  { zone: 'center', minX: 0.28, maxX: 0.72, minY: 0.08, maxY: 0.85, prior: 0.88 },
];

const PORTRAIT_ZONES: ZoneBounds[] = [
  { zone: 'reel_clean', minX: 0.08, maxX: 0.92, minY: 0.09, maxY: 0.44, prior: 1.25 },
  { zone: 'center', minX: 0.14, maxX: 0.86, minY: 0.06, maxY: 0.52, prior: 1.0 },
  { zone: 'cam_br', minX: 0.58, maxX: 0.98, minY: 0.54, maxY: 0.86, prior: 0.82 },
  { zone: 'cam_bl', minX: 0.02, maxX: 0.42, minY: 0.54, maxY: 0.86, prior: 0.82 },
];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Estimates skin-tone probability using YCbCr bounds covering light, medium, South Asian,
 * and darker skin tones while rejecting dark chart canvases and neon candlestick hues.
 */
export function isSkinPixelYCbCr(r: number, g: number, b: number): number {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  // Reject very dark chart backgrounds and blown-out white UI labels
  if (y < 38 || y > 246) return 0;
  // Reject very low saturation gray/black/white pixels
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const chroma = maxC - minC;
  if (chroma < 14) return 0;
  // Reject dominant green/blue candlesticks
  if (g > r + 8 || b > r + 12) return 0;
  // Reject harsh pure neon red candles (very high R with tiny G & B)
  if (r > 150 && g < 55 && b < 55) return 0;

  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

  // Classic YCbCr skin cluster centered around (Cb=105, Cr=150)
  if (cb < 76 || cb > 128 || cr < 131 || cr > 176) return 0;

  const dCb = (cb - 103) / 26;
  const dCr = (cr - 151) / 22;
  const distSq = dCb * dCb + dCr * dCr;
  if (distSq > 1.85) return 0;
  return clamp01(1 - distSq * 0.45);
}

/**
 * Detects bright red/green/cyan trading candlestick dominance so chart areas are strongly penalized.
 */
function isChartCandlePixel(r: number, g: number, b: number): boolean {
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  if (maxC - minC < 55) return false;
  // Neon green/teal bullish candle
  if (g > r + 35 && g > 110) return true;
  // Strong blue candle
  if (b > r + 35 && b > 120) return true;
  // Pure saturated red bearish candle
  if (r > 175 && g < 60 && b < 70) return true;
  return false;
}

/**
 * Converts a detected normalized face/speaker bounding box `(cx, cy, w, h)` into
 * exact Split 50/50 `(topX, topY, topZoom)` crop coordinates using the same aspect
 * and safe-zone rules as `computeSplitCropRect`.
 */
export function mapFaceBoxToSplitTop(
  srcW: number,
  srcH: number,
  box: Pick<NormalizedFaceBox, 'cx' | 'cy' | 'w' | 'h'>,
  stripSourceUi: boolean,
  zone?: FaceScanZone,
  topBounds?: SplitLayoutConfig['topBounds']
): Pick<SplitLayoutConfig, 'topX' | 'topY' | 'topZoom'> {
  const safeSrcW = Math.max(2, srcW);
  const safeSrcH = Math.max(2, srcH);
  const isPortrait = safeSrcH > safeSrcW;
  const splitHalfAr = 1080 / 960; // 1.125

  let minXFrac = 0;
  let maxXFrac = 1;
  let minYFrac = stripSourceUi && isPortrait ? 0.095 : 0;
  let maxYFrac = stripSourceUi && isPortrait ? 0.43 : 1;

  if (topBounds && topBounds.w >= 0.08 && topBounds.h >= 0.08) {
    minXFrac = topBounds.x;
    maxXFrac = Math.min(1, topBounds.x + topBounds.w);
    minYFrac = topBounds.y;
    maxYFrac = Math.min(1, topBounds.y + topBounds.h);
    if (stripSourceUi && isPortrait) {
      const clampedMinY = Math.max(minYFrac, 0.085);
      const clampedMaxY = Math.min(maxYFrac, 0.48);
      if (clampedMaxY - clampedMinY >= 0.12) {
        minYFrac = clampedMinY;
        maxYFrac = clampedMaxY;
      }
    }
  }

  const safeW = Math.max(4, safeSrcW * (maxXFrac - minXFrac));
  const safeH = Math.max(4, safeSrcH * (maxYFrac - minYFrac));
  const safeX = safeSrcW * minXFrac;
  const safeY = safeSrcH * minYFrac;

  let baseW: number;
  let baseH: number;
  if (safeW / safeH > splitHalfAr) {
    baseH = safeH;
    baseW = safeH * splitHalfAr;
  } else {
    baseW = safeW;
    baseH = safeW / splitHalfAr;
  }

  const hasTightBounds = Boolean(topBounds && (topBounds.w < 0.9 || topBounds.h < 0.9));
  // Desired crop covers ~2.4x the detected face height (keeps head + shoulders cleanly inside 960px half)
  const targetCropH = Math.max(safeH * (hasTightBounds ? 0.52 : 0.28), box.h * safeSrcH * 2.55);
  const isCornerZone =
    zone === 'cam_br' || zone === 'cam_bl' || zone === 'cam_tr' || zone === 'cam_tl';
  const rawZoom = baseH / Math.max(16, targetCropH);
  const minZoom = hasTightBounds ? 1.0 : isCornerZone ? 1.9 : 1.0;
  const maxZoom = hasTightBounds ? 2.1 : isCornerZone ? 3.2 : 2.8;
  const topZoom = Number(Math.max(minZoom, Math.min(maxZoom, rawZoom)).toFixed(2));

  const cropW = Math.min(safeW, baseW / topZoom);
  const cropH = Math.min(safeH, baseH / topZoom);
  const slackX = Math.max(1, safeW - cropW);
  const slackY = Math.max(1, safeH - cropH);

  // Bias face center slightly upward (42% from top of half) so headroom is never clipped
  const desiredTopLeftX = box.cx * safeSrcW - cropW * 0.5;
  const desiredTopLeftY = box.cy * safeSrcH - cropH * 0.42;

  const topX = Number(clamp01((desiredTopLeftX - safeX) / slackX).toFixed(3));
  const topY = Number(clamp01((desiredTopLeftY - safeY) / slackY).toFixed(3));
  return { topX, topY, topZoom };
}

/**
 * Classifies a normalized center point into the closest Split 50/50 zone preset.
 */
export function classifyFaceZone(
  cx: number,
  cy: number,
  isPortrait: boolean
): FaceScanZone {
  if (isPortrait) {
    if (cy <= 0.48) return 'reel_clean';
    if (cx < 0.42 && cy > 0.52) return 'cam_bl';
    if (cx > 0.58 && cy > 0.52) return 'cam_br';
    return 'center';
  }
  if (cx >= 0.64 && cy >= 0.52) return 'cam_br';
  if (cx <= 0.36 && cy >= 0.52) return 'cam_bl';
  if (cx >= 0.64 && cy <= 0.48) return 'cam_tr';
  if (cx <= 0.36 && cy <= 0.48) return 'cam_tl';
  return 'center';
}

/**
 * Detects a tight rectangular webcam/studio boundary around the speaker's face by
 * scanning outward from the face anchor until hitting sustained dark chart canvas,
 * candlestick grids, or flat uniform margin bars.
 */
export function detectTightWebcamBounds(
  samples: FrameScanSample[],
  faceBox: Pick<NormalizedFaceBox, 'cx' | 'cy' | 'w' | 'h'>,
  isPortrait: boolean
): SplitLayoutConfig['topBounds'] | undefined {
  const valid = samples.filter((s) => s.width >= 8 && s.height >= 8 && s.rgba.length >= s.width * s.height * 4);
  if (valid.length === 0) return undefined;

  const w = valid[0].width;
  const h = valid[0].height;
  const count = w * h;
  const darkChartFrac = new Float32Array(count);
  const candleFrac = new Float32Array(count);
  const avgLuma = new Float32Array(count);

  let usedFrames = 0;
  for (const s of valid) {
    if (s.width !== w || s.height !== h) continue;
    usedFrames += 1;
    const { rgba } = s;
    for (let i = 0; i < count; i++) {
      const p = i * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      avgLuma[i] += luma;
      // TradingView dark chart canvas, dark grid, or blown-out white chrome margin
      if ((luma < 43 && chroma < 24) || (luma > 240 && chroma < 14)) {
        darkChartFrac[i] += 1;
      }
      if (isChartCandlePixel(r, g, b)) {
        candleFrac[i] += 1;
      }
    }
  }
  if (usedFrames === 0) return undefined;

  for (let i = 0; i < count; i++) {
    avgLuma[i] /= usedFrames;
    darkChartFrac[i] /= usedFrames;
    candleFrac[i] /= usedFrames;
  }

  const isChartBgPixel = (idx: number): boolean =>
    darkChartFrac[idx] >= 0.65 || candleFrac[idx] >= 0.35;

  const cxPx = Math.max(0, Math.min(w - 1, Math.round(faceBox.cx * w)));
  const cyPx = Math.max(0, Math.min(h - 1, Math.round(faceBox.cy * h)));
  const minHalfW = Math.max(3, Math.round(Math.max(faceBox.w * 0.62, 0.08) * w));
  const minHalfH = Math.max(3, Math.round(Math.max(faceBox.h * 0.62, 0.09) * h));
  const bandHalfH = Math.max(minHalfH, Math.round(0.11 * h));
  const consecNeeded = w >= 120 ? 3 : 2;

  const searchMinY = isPortrait ? Math.floor(h * 0.07) : 0;
  const searchMaxY = h - 1;
  const yBand0 = Math.max(searchMinY, cyPx - bandHalfH);
  const yBand1 = Math.min(searchMaxY, cyPx + bandHalfH);

  // 1. Scan right and left from face center to isolate horizontal webcam edges
  let rightPx = w - 1;
  let consec = 0;
  for (let x = Math.min(w - 1, cxPx + minHalfW); x < w; x++) {
    let chartHits = 0;
    let total = 0;
    for (let y = yBand0; y <= yBand1; y++) {
      if (isChartBgPixel(y * w + x)) chartHits++;
      total++;
    }
    if (total > 0 && chartHits / total >= 0.72) {
      consec++;
      if (consec >= consecNeeded) {
        rightPx = Math.max(cxPx + minHalfW, x - consec);
        break;
      }
    } else {
      consec = 0;
    }
  }

  let leftPx = 0;
  consec = 0;
  for (let x = Math.max(0, cxPx - minHalfW); x >= 0; x--) {
    let chartHits = 0;
    let total = 0;
    for (let y = yBand0; y <= yBand1; y++) {
      if (isChartBgPixel(y * w + x)) chartHits++;
      total++;
    }
    if (total > 0 && chartHits / total >= 0.72) {
      consec++;
      if (consec >= consecNeeded) {
        leftPx = Math.min(cxPx - minHalfW, x + consec);
        break;
      }
    } else {
      consec = 0;
    }
  }

  // 2. Scan up and down ONLY inside the detected horizontal webcam span [leftPx .. rightPx]
  const xScan0 = Math.max(0, leftPx + 1);
  const xScan1 = Math.min(w - 1, rightPx - 1);

  let topPx = searchMinY;
  consec = 0;
  for (let y = Math.max(searchMinY, cyPx - minHalfH); y >= searchMinY; y--) {
    let chartHits = 0;
    let total = 0;
    for (let x = xScan0; x <= xScan1; x++) {
      if (isChartBgPixel(y * w + x)) chartHits++;
      total++;
    }
    if (total > 0 && chartHits / total >= 0.72) {
      consec++;
      if (consec >= consecNeeded) {
        topPx = Math.min(cyPx - minHalfH, y + consec);
        break;
      }
    } else {
      consec = 0;
    }
  }

  let bottomPx = searchMaxY;
  consec = 0;
  for (let y = Math.min(searchMaxY, cyPx + minHalfH); y <= searchMaxY; y++) {
    let chartHits = 0;
    let total = 0;
    for (let x = xScan0; x <= xScan1; x++) {
      if (isChartBgPixel(y * w + x)) chartHits++;
      total++;
    }
    if (total > 0 && chartHits / total >= 0.72) {
      consec++;
      if (consec >= consecNeeded) {
        bottomPx = Math.max(cyPx + minHalfH, y - consec);
        break;
      }
    } else {
      consec = 0;
    }
  }

  // Apply tiny 1px inward inset whenever a border was detected so edge chart lines never leak
  const insetX = leftPx > 0 || rightPx < w - 1 ? 0.008 : 0;
  const insetY = topPx > searchMinY || bottomPx < searchMaxY ? 0.008 : 0;

  let normX = clamp01(leftPx / w + (leftPx > 0 ? insetX : 0));
  let normY = clamp01(topPx / h + (topPx > searchMinY ? insetY : 0));
  let normRight = clamp01((rightPx + 1) / w - (rightPx < w - 1 ? insetX : 0));
  let normBottom = clamp01((bottomPx + 1) / h - (bottomPx < searchMaxY ? insetY : 0));

  // Ensure box stays large enough to keep head + shoulders comfortable
  const minW = Math.max(0.18, faceBox.w * 1.35);
  const minH = Math.max(0.18, faceBox.h * 1.45);
  if (normRight - normX < minW) {
    normX = clamp01(faceBox.cx - minW / 2);
    normRight = clamp01(normX + minW);
  }
  if (normBottom - normY < minH) {
    normY = clamp01(faceBox.cy - minH * 0.45);
    normBottom = clamp01(normY + minH);
  }

  const outW = Number(Math.max(0.16, normRight - normX).toFixed(3));
  const outH = Number(Math.max(0.16, normBottom - normY).toFixed(3));
  if (outW >= 0.94 && outH >= 0.94) {
    return undefined;
  }
  return {
    x: Number(normX.toFixed(3)),
    y: Number(normY.toFixed(3)),
    w: Number(Math.min(1 - normX, outW).toFixed(3)),
    h: Number(Math.min(1 - normY, outH).toFixed(3)),
  };
}

/**
 * Computes a clean bottom-half chart ROI (`bottomBounds`) that trims outer TradingView/browser
 * margins, top toolbars, right price rails, and excludes any detected webcam overlay box.
 */
function detectCleanChartBounds(
  zone: FaceScanZone,
  isPortrait: boolean,
  topBounds?: SplitLayoutConfig['topBounds']
): SplitLayoutConfig['bottomBounds'] {
  if (isPortrait) {
    let minX = 0.02;
    const maxX = 0.85;
    let minY = 0.47;
    const maxY = 0.76;
    if (topBounds && topBounds.y + topBounds.h < 0.56) {
      minY = Math.max(minY, Math.min(0.55, topBounds.y + topBounds.h + 0.015));
    }
    return {
      x: Number(minX.toFixed(3)),
      y: Number(minY.toFixed(3)),
      w: Number((maxX - minX).toFixed(3)),
      h: Number(Math.max(0.18, maxY - minY).toFixed(3)),
    };
  }

  // Landscape trading screen recording: trim TradingView outer chrome + avoid webcam quadrant
  let minX = 0.045;
  let maxX = 0.905;
  let minY = 0.075;
  let maxY = 0.90;

  if (topBounds) {
    const camRight = topBounds.x + topBounds.w;
    const camBottom = topBounds.y + topBounds.h;
    if (topBounds.x >= 0.55) {
      maxX = Math.min(maxX, Math.max(0.48, topBounds.x - 0.015));
    } else if (camRight <= 0.45) {
      minX = Math.max(minX, Math.min(0.52, camRight + 0.015));
    } else if (camBottom <= 0.52) {
      minY = Math.max(minY, camBottom + 0.02);
    } else if (topBounds.y >= 0.48) {
      maxY = Math.min(maxY, topBounds.y - 0.02);
    }
  } else if (zone === 'cam_br' || zone === 'cam_tr') {
    maxX = 0.72;
  } else if (zone === 'cam_bl' || zone === 'cam_tl') {
    minX = 0.28;
  }

  const w = Math.max(0.28, maxX - minX);
  const h = Math.max(0.28, maxY - minY);
  return {
    x: Number(minX.toFixed(3)),
    y: Number(minY.toFixed(3)),
    w: Number(Math.min(1 - minX, w).toFixed(3)),
    h: Number(Math.min(1 - minY, h).toFixed(3)),
  };
}

/**
 * Computes dedicated chart-only bottom-half framing that avoids duplicating a corner webcam.
 */
function pickBottomChartFraming(
  zone: FaceScanZone,
  isPortrait: boolean,
  current?: Partial<SplitLayoutConfig>,
  topBounds?: SplitLayoutConfig['topBounds']
): Pick<SplitLayoutConfig, 'bottomX' | 'bottomY' | 'bottomZoom' | 'stripSourceUi' | 'bottomBounds'> {
  const bottomBounds = detectCleanChartBounds(zone, isPortrait, topBounds);
  if (isPortrait) {
    return {
      bottomX: 0.5,
      bottomY: 0.45,
      bottomZoom: 1.05,
      stripSourceUi: true,
      bottomBounds,
    };
  }
  const preset = getSplitPresetLayout(zone, current);
  return {
    bottomX: topBounds ? 0.5 : preset.bottomX,
    bottomY: topBounds ? 0.48 : preset.bottomY,
    bottomZoom: 1.05,
    stripSourceUi: true,
    bottomBounds,
  };
}

/**
 * Pure-TS multi-signal analyzer across sampled video frames.
 * Combines native FaceDetector boxes (when present) with YCbCr skin density,
 * temporal motion, luminance texture, tight webcam boundary detection, and chart-candle rejection.
 */
export function analyzeFramesForFaceLock(
  samples: FrameScanSample[],
  srcW: number,
  srcH: number,
  currentLayout?: Partial<SplitLayoutConfig> | null
): FaceScanResult {
  const safeSrcW = Math.max(2, srcW || samples[0]?.width || 1280);
  const safeSrcH = Math.max(2, srcH || samples[0]?.height || 720);
  const isPortrait = safeSrcH > safeSrcW;
  const baseLayout = sanitizeSplitLayout(currentLayout);

  if (samples.length === 0) {
    const fallbackZone: FaceScanZone = isPortrait ? 'reel_clean' : 'center';
    return {
      layout: baseLayout,
      zone: fallbackZone,
      confidence: 0,
      status: 'fallback',
      samplesAnalyzed: 0,
      faceTrack: [],
      note: 'No video frames available to scan — select a corner preset manually.',
    };
  }

  // Layer 1: If native browser FaceDetector produced bounding boxes on >=1 frame, cluster them cleanly!
  const nativeDetections: Array<{ t: number; box: NormalizedFaceBox; zone: FaceScanZone }> = [];
  for (const s of samples) {
    if (!s.nativeBoxes || s.nativeBoxes.length === 0) continue;
    // Prefer largest high-confidence face inside this frame
    const best = [...s.nativeBoxes].sort((a, b) => b.w * b.h * b.confidence - a.w * a.h * a.confidence)[0];
    if (best && best.w > 0.02 && best.h > 0.02) {
      nativeDetections.push({
        t: s.t,
        box: best,
        zone: classifyFaceZone(best.cx, best.cy, isPortrait),
      });
    }
  }

  if (nativeDetections.length >= Math.max(1, Math.floor(samples.length * 0.25))) {
    const counts = new Map<FaceScanZone, number>();
    for (const d of nativeDetections) {
      counts.set(d.zone, (counts.get(d.zone) || 0) + 1);
    }
    const winningZone = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const cluster = nativeDetections.filter((d) => d.zone === winningZone);
    const medCx = median(cluster.map((d) => d.box.cx));
    const medCy = median(cluster.map((d) => d.box.cy));
    const medW = median(cluster.map((d) => d.box.w));
    const medH = median(cluster.map((d) => d.box.h));
    const stripSourceUi = true;
    const topBounds = detectTightWebcamBounds(
      samples,
      { cx: medCx, cy: medCy, w: medW, h: medH },
      isPortrait
    );

    const topMedian = mapFaceBoxToSplitTop(
      safeSrcW,
      safeSrcH,
      { cx: medCx, cy: medCy, w: medW, h: medH },
      stripSourceUi,
      winningZone,
      topBounds
    );
    const bottomChart = pickBottomChartFraming(winningZone, isPortrait, baseLayout, topBounds);
    const rawTrack = buildSmoothedTrack(
      cluster.map((d) => ({
        t: d.t,
        ...mapFaceBoxToSplitTop(safeSrcW, safeSrcH, d.box, stripSourceUi, winningZone, topBounds),
      })),
      topMedian.topZoom
    );
    const confidence = Number(
      clamp01((cluster.length / samples.length) * 0.65 + 0.32).toFixed(2)
    );
    return {
      layout: sanitizeSplitLayout({
        ...baseLayout,
        ...topMedian,
        ...bottomChart,
        ...(topBounds ? { topBounds } : {}),
      }),
      zone: winningZone,
      confidence,
      status: 'locked',
      samplesAnalyzed: samples.length,
      faceTrack: rawTrack,
      note: `Auto-locked onto ${formatZoneLabel(winningZone)} (${Math.round(confidence * 100)}%)`,
    };
  }

  // Layer 2: Pure-TS multi-signal skin + temporal motion + non-chart analyzer (works everywhere!)
  const zones = isPortrait ? PORTRAIT_ZONES : LANDSCAPE_ZONES;
  const zoneAccum = new Map<
    FaceScanZone,
    {
      scoreSum: number;
      skinSum: number;
      motionSum: number;
      framesSeen: number;
      cxList: number[];
      cyList: number[];
      trackCandidates: Array<{ t: number; cx: number; cy: number; w: number; h: number }>;
    }
  >();

  for (const z of zones) {
    zoneAccum.set(z.zone, {
      scoreSum: 0,
      skinSum: 0,
      motionSum: 0,
      framesSeen: 0,
      cxList: [],
      cyList: [],
      trackCandidates: [],
    });
  }

  let prevLuma: Float32Array | null = null;

  for (const sample of samples) {
    const { width, height, rgba, t } = sample;
    if (width < 4 || height < 4 || rgba.length < width * height * 4) continue;

    const luma = new Float32Array(width * height);
    const skin = new Float32Array(width * height);
    const candle = new Uint8Array(width * height);

    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      skin[i] = isSkinPixelYCbCr(r, g, b);
      candle[i] = isChartCandlePixel(r, g, b) ? 1 : 0;
    }

    for (const z of zones) {
      const x0 = Math.max(0, Math.floor(z.minX * width));
      const x1 = Math.min(width, Math.ceil(z.maxX * width));
      const y0 = Math.max(0, Math.floor(z.minY * height));
      const y1 = Math.min(height, Math.ceil(z.maxY * height));
      const area = Math.max(1, (x1 - x0) * (y1 - y0));

      let skinWeightSum = 0;
      let skinWeightedX = 0;
      let skinWeightedY = 0;
      let candleCount = 0;
      let motionDiffSum = 0;
      let lumaSum = 0;
      let lumaSqSum = 0;
      let skinPixelCount = 0;

      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          const idx = row + x;
          const sVal = skin[idx];
          const lv = luma[idx];
          lumaSum += lv;
          lumaSqSum += lv * lv;
          if (candle[idx]) candleCount++;
          if (sVal > 0.18) {
            skinPixelCount++;
            skinWeightSum += sVal;
            skinWeightedX += sVal * (x + 0.5);
            skinWeightedY += sVal * (y + 0.5);
          }
          if (prevLuma && prevLuma.length === luma.length) {
            motionDiffSum += Math.abs(lv - prevLuma[idx]);
          }
        }
      }

      const skinRatio = skinPixelCount / area;
      const candleRatio = candleCount / area;
      const meanLuma = lumaSum / area;
      const lumaStd = Math.sqrt(Math.max(0, lumaSqSum / area - meanLuma * meanLuma));
      const motionAvg = prevLuma ? motionDiffSum / area / 255 : 0;

      // Penalize flat dark backgrounds and strong candlestick regions
      const textureBonus = lumaStd >= 18 && lumaStd <= 82 ? 1.0 : lumaStd < 12 ? 0.25 : 0.72;
      const chartPenalty = Math.max(0.12, 1 - candleRatio * 3.8);

      const rawScore =
        (skinRatio * 4.6 + motionAvg * 1.45 + (meanLuma > 55 && meanLuma < 200 ? 0.08 : 0)) *
        textureBonus *
        chartPenalty *
        z.prior;

      const acc = zoneAccum.get(z.zone)!;
      acc.scoreSum += rawScore;
      acc.skinSum += skinRatio;
      acc.motionSum += motionAvg;
      acc.framesSeen += 1;

      if (skinWeightSum > 0.8) {
        const cx = skinWeightedX / skinWeightSum / width;
        const cy = skinWeightedY / skinWeightSum / height;
        acc.cxList.push(cx);
        acc.cyList.push(cy);
        const zoneW = z.maxX - z.minX;
        const zoneH = z.maxY - z.minY;
        const estFaceW = Math.max(0.08, Math.min(zoneW * 0.75, Math.sqrt(skinRatio * 2.2) * zoneW));
        const estFaceH = Math.max(0.12, Math.min(zoneH * 0.82, estFaceW * (safeSrcW / safeSrcH) * 1.25));
        acc.trackCandidates.push({ t, cx, cy, w: estFaceW, h: estFaceH });
      }
    }

    prevLuma = luma;
  }

  let bestZone: ZoneBounds = zones[0];
  let bestAvgScore = -1;
  let runnerUpScore = 0;

  for (const z of zones) {
    const acc = zoneAccum.get(z.zone)!;
    const avg = acc.framesSeen > 0 ? acc.scoreSum / acc.framesSeen : 0;
    if (avg > bestAvgScore) {
      runnerUpScore = Math.max(runnerUpScore, bestAvgScore);
      bestAvgScore = avg;
      bestZone = z;
    } else if (avg > runnerUpScore) {
      runnerUpScore = avg;
    }
  }

  const winner = zoneAccum.get(bestZone.zone)!;
  const avgSkin = winner.framesSeen > 0 ? winner.skinSum / winner.framesSeen : 0;
  const dominance = bestAvgScore > 0 ? (bestAvgScore - runnerUpScore) / bestAvgScore : 0;

  if (avgSkin < 0.015 && bestAvgScore < 0.14) {
    const fallbackPreset = getSplitPresetLayout(isPortrait ? 'reel_clean' : 'center', baseLayout);
    return {
      layout: sanitizeSplitLayout({
        ...baseLayout,
        ...fallbackPreset,
      }),
      zone: isPortrait ? 'reel_clean' : 'center',
      confidence: Number(clamp01(bestAvgScore * 2).toFixed(2)),
      status: 'fallback',
      samplesAnalyzed: samples.length,
      faceTrack: [],
      note: 'No clear face detected — pick a preset (Cam BR/BL/TR/TL) or adjust sliders.',
    };
  }

  const zoneCenterX = (bestZone.minX + bestZone.maxX) / 2;
  const zoneCenterY = (bestZone.minY + bestZone.maxY) / 2;
  const medCx = winner.cxList.length > 0 ? median(winner.cxList) : zoneCenterX;
  const medCy = winner.cyList.length > 0 ? median(winner.cyList) : zoneCenterY;
  const zoneW = bestZone.maxX - bestZone.minX;
  const zoneH = bestZone.maxY - bestZone.minY;
  const estBoxW =
    winner.trackCandidates.length > 0
      ? median(winner.trackCandidates.map((c) => c.w))
      : zoneW * 0.55;
  const estBoxH =
    winner.trackCandidates.length > 0
      ? median(winner.trackCandidates.map((c) => c.h))
      : zoneH * 0.55;

  const stripSourceUi = true;
  const topBounds = detectTightWebcamBounds(
    samples,
    { cx: medCx, cy: medCy, w: estBoxW, h: estBoxH },
    isPortrait
  );

  const topMapped = mapFaceBoxToSplitTop(
    safeSrcW,
    safeSrcH,
    { cx: medCx, cy: medCy, w: estBoxW, h: estBoxH },
    stripSourceUi,
    bestZone.zone,
    topBounds
  );
  const bottomChart = pickBottomChartFraming(bestZone.zone, isPortrait, baseLayout, topBounds);

  const trackRaw = winner.trackCandidates.map((c) => ({
    t: c.t,
    ...mapFaceBoxToSplitTop(safeSrcW, safeSrcH, c, stripSourceUi, bestZone.zone, topBounds),
  }));
  const faceTrack = buildSmoothedTrack(trackRaw, topMapped.topZoom);

  const confidence = Number(
    clamp01(0.45 + Math.min(0.32, avgSkin * 2.4) + Math.min(0.22, dominance * 0.45)).toFixed(2)
  );

  return {
    layout: sanitizeSplitLayout({
      ...baseLayout,
      ...topMapped,
      ...bottomChart,
      ...(topBounds ? { topBounds } : {}),
    }),
    zone: bestZone.zone,
    confidence,
    status: 'locked',
    samplesAnalyzed: samples.length,
    faceTrack,
    note: `Auto-locked onto ${formatZoneLabel(bestZone.zone)} (${Math.round(confidence * 100)}%)`,
  };
}

/**
 * EMA-smooths candidate keyframes and only emits a dynamic track when the speaker
 * actually shifts horizontally or vertically across the clip window.
 */
function buildSmoothedTrack(
  rawPoints: Array<{ t: number; topX: number; topY: number; topZoom: number }>,
  fixedZoom: number
): FaceTrackPoint[] {
  if (rawPoints.length < 3) return [];
  const sorted = [...rawPoints].sort((a, b) => a.t - b.t);
  const alpha = 0.4;
  let sx = sorted[0].topX;
  let sy = sorted[0].topY;
  const smoothed: FaceTrackPoint[] = sorted.map((p, idx) => {
    if (idx > 0) {
      sx = alpha * p.topX + (1 - alpha) * sx;
      sy = alpha * p.topY + (1 - alpha) * sy;
    }
    return {
      t: Number(p.t.toFixed(2)),
      topX: Number(clamp01(sx).toFixed(3)),
      topY: Number(clamp01(sy).toFixed(3)),
      topZoom: fixedZoom,
    };
  });

  const minX = Math.min(...smoothed.map((p) => p.topX));
  const maxX = Math.max(...smoothed.map((p) => p.topX));
  const minY = Math.min(...smoothed.map((p) => p.topY));
  const maxY = Math.max(...smoothed.map((p) => p.topY));

  // Keep stationary webcams static (faster FFmpeg crop and rock-solid framing)
  if (maxX - minX < 0.06 && maxY - minY < 0.06) {
    return [];
  }
  return sanitizeFaceTrack(smoothed, undefined, 10);
}

export function formatZoneLabel(zone?: FaceScanZone): string {
  switch (zone) {
    case 'cam_br':
      return 'Cam BR';
    case 'cam_bl':
      return 'Cam BL';
    case 'cam_tr':
      return 'Cam TR';
    case 'cam_tl':
      return 'Cam TL';
    case 'reel_clean':
      return 'Top Speaker';
    case 'center':
      return 'Center Speaker';
    default:
      return 'Auto';
  }
}

interface NativeFaceDetectorLike {
  detect: (
    image: HTMLCanvasElement
  ) => Promise<Array<{ boundingBox: { x: number; y: number; width: number; height: number } }>>;
}

function createNativeFaceDetector(): NativeFaceDetectorLike | null {
  if (typeof window === 'undefined') return null;
  const Ctor = (window as unknown as { FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => NativeFaceDetectorLike }).FaceDetector;
  if (typeof Ctor !== 'function') return null;
  try {
    return new Ctor({ fastMode: true, maxDetectedFaces: 3 });
  } catch {
    return null;
  }
}

function waitForVideoSeek(video: HTMLVideoElement, targetSec: number, timeoutMs = 2500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve(ok);
    };
    const onSeeked = () => finish(true);
    const onError = () => finish(false);
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    try {
      video.currentTime = Math.max(0, targetSec);
    } catch {
      finish(false);
    }
  });
}

function waitForVideoMetadata(video: HTMLVideoElement, timeoutMs = 4000): Promise<boolean> {
  if (video.readyState >= 1 && video.videoWidth > 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('error', onError);
      resolve(ok);
    };
    const onMeta = () => finish(video.videoWidth > 0 && video.videoHeight > 0);
    const onError = () => finish(false);
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    video.addEventListener('loadedmetadata', onMeta, { once: true });
    video.addEventListener('error', onError, { once: true });
  });
}

export interface ScanVideoOptions {
  objectUrl: string;
  /** Window start in the attached video file's seconds */
  relStartSec: number;
  /** Window end in the attached video file's seconds */
  relEndSec: number;
  currentLayout?: Partial<SplitLayoutConfig> | null;
  onProgress?: (pct: number, label: string) => void;
  signal?: AbortSignal;
}

/**
 * Samples frames every 3–5 seconds across a clip's exact window on a detached offscreen
 * `<video>` + downscaled `<canvas>` so active playback is never disrupted.
 */
export async function scanVideoForSpeakerFace(opts: ScanVideoOptions): Promise<FaceScanResult> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  video.src = opts.objectUrl;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const detector = createNativeFaceDetector();

  try {
    opts.onProgress?.(6, 'Loading frames...');
    const ready = await waitForVideoMetadata(video);
    if (!ready || !ctx || opts.signal?.aborted) {
      return analyzeFramesForFaceLock([], 0, 0, opts.currentLayout);
    }

    const srcW = video.videoWidth || 1280;
    const srcH = video.videoHeight || 720;
    const scale = Math.min(1, 240 / Math.max(srcW, srcH));
    const sampleW = Math.max(32, Math.round(srcW * scale));
    const sampleH = Math.max(32, Math.round(srcH * scale));
    canvas.width = sampleW;
    canvas.height = sampleH;

    const winStart = Math.max(0, opts.relStartSec);
    const winEnd = Math.max(winStart + 0.5, Math.min(video.duration || opts.relEndSec, opts.relEndSec));
    const winDur = Math.max(0.5, winEnd - winStart);

    // Sample every 3–5s, capped at 14 frames for snappy ~1–2s scan time
    const targetStep = Math.max(3, Math.min(5, winDur / 10));
    const sampleCount = Math.max(3, Math.min(14, Math.floor(winDur / targetStep) + 1));
    const samples: FrameScanSample[] = [];

    for (let i = 0; i < sampleCount; i++) {
      if (opts.signal?.aborted) break;
      const frac = sampleCount === 1 ? 0.5 : i / (sampleCount - 1);
      const absSec = Math.min(winEnd - 0.05, winStart + winDur * frac);
      const relSec = Math.max(0, absSec - winStart);

      const ok = await waitForVideoSeek(video, absSec);
      if (!ok || opts.signal?.aborted) continue;

      ctx.drawImage(video, 0, 0, sampleW, sampleH);
      let nativeBoxes: NormalizedFaceBox[] | undefined;
      if (detector) {
        try {
          const detected = await detector.detect(canvas);
          if (detected.length > 0) {
            nativeBoxes = detected.map((d) => ({
              cx: clamp01((d.boundingBox.x + d.boundingBox.width / 2) / sampleW),
              cy: clamp01((d.boundingBox.y + d.boundingBox.height / 2) / sampleH),
              w: clamp01(d.boundingBox.width / sampleW),
              h: clamp01(d.boundingBox.height / sampleH),
              confidence: 0.9,
              source: 'native_detector',
            }));
          }
        } catch {
          // Ignore browser FaceDetector runtime failures and rely on YCbCr/motion analyzer
        }
      }

      const imageData = ctx.getImageData(0, 0, sampleW, sampleH);
      samples.push({
        t: Number(relSec.toFixed(2)),
        width: sampleW,
        height: sampleH,
        rgba: imageData.data,
        nativeBoxes,
      });

      const pct = Math.min(95, Math.round(12 + ((i + 1) / sampleCount) * 80));
      opts.onProgress?.(pct, `Scanning frame ${i + 1}/${sampleCount}...`);
    }

    opts.onProgress?.(98, 'Locking speaker crop...');
    return analyzeFramesForFaceLock(samples, srcW, srcH, opts.currentLayout);
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    canvas.width = 0;
    canvas.height = 0;
  }
}
