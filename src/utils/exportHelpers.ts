import type {
  ChartTrackPoint,
  ExportProfile,
  FaceTrackPoint,
  FramingMode,
  HighlightColorKey,
  NormalizedRect,
  SplitLayoutConfig,
} from '../types.ts';
import { DEFAULT_SPLIT_LAYOUT, HIGHLIGHT_PRESETS } from '../types.ts';

export const AUDIO_POLISH_FILTER_CHAIN =
  'silenceremove=start_periods=1:start_silence=0.18:start_threshold=-38dB:stop_periods=-1:stop_duration=0.35:stop_threshold=-38dB,loudnorm=I=-14:TP=-1.5:LRA=11';

export const MAX_EXPORT_DURATION_SEC = 180;
export const ALLOWED_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'] as const;

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_SOURCE_ID_RE = /^[a-zA-Z0-9_-]{8,96}$/;

export function isValidVideoToken(token: string): boolean {
  return UUID_V4_RE.test(String(token || '').trim());
}

export function isValidSourceId(sourceId: string): boolean {
  return SAFE_SOURCE_ID_RE.test(String(sourceId || '').trim());
}

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'timedtext.youtube.com',
]);

export function isValidYouTubeVideoId(id: string): boolean {
  return YOUTUBE_VIDEO_ID_RE.test(String(id || '').trim());
}

export function isAllowedYouTubeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_YOUTUBE_HOSTS.has(host) || host.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

export function getSafeVideoExtension(filename: string): string | null {
  const lower = String(filename || '').trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) return null;
  const ext = lower.slice(dotIdx);
  return (ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(ext) ? ext : null;
}

export function selectAssFontForText(text: string): string {
  const input = String(text || '');
  // Devanagari range (Hindi)
  if (/[\u0900-\u097F]/.test(input)) {
    return 'Noto Sans Devanagari';
  }
  // Arabic / Urdu range
  if (/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(input)) {
    return 'Noto Naskh Arabic';
  }
  return 'Noto Sans';
}

export type SplitPresetKey = 'reel_clean' | 'cam_bl' | 'cam_br' | 'cam_tr' | 'cam_tl' | 'center';

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(3));
}

export function sanitizeNormalizedRect(raw?: unknown): NormalizedRect | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const rawX = Number(obj.x);
  const rawY = Number(obj.y);
  const rawW = Number(obj.w);
  const rawH = Number(obj.h);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawW) || !Number.isFinite(rawH)) {
    return undefined;
  }
  const x = clampNum(rawX, 0, 0.92, 0);
  const y = clampNum(rawY, 0, 0.92, 0);
  const w = clampNum(rawW, 0.08, 1 - x, 1 - x);
  const h = clampNum(rawH, 0.08, 1 - y, 1 - y);
  if (w < 0.08 || h < 0.08) return undefined;
  return { x, y, w, h };
}

export function sanitizeSplitLayout(raw?: Partial<SplitLayoutConfig> | null): SplitLayoutConfig {
  const src = raw && typeof raw === 'object' ? raw : {};
  const topBounds = sanitizeNormalizedRect(src.topBounds);
  const bottomBounds = sanitizeNormalizedRect(src.bottomBounds);
  return {
    topX: clampNum(src.topX, 0, 1, DEFAULT_SPLIT_LAYOUT.topX),
    topY: clampNum(src.topY, 0, 1, DEFAULT_SPLIT_LAYOUT.topY),
    topZoom: clampNum(src.topZoom, 1, 3.5, DEFAULT_SPLIT_LAYOUT.topZoom),
    bottomX: clampNum(src.bottomX, 0, 1, DEFAULT_SPLIT_LAYOUT.bottomX),
    bottomY: clampNum(src.bottomY, 0, 1, DEFAULT_SPLIT_LAYOUT.bottomY),
    bottomZoom: clampNum(src.bottomZoom, 1, 3.5, DEFAULT_SPLIT_LAYOUT.bottomZoom),
    stripSourceUi: typeof src.stripSourceUi === 'boolean' ? src.stripSourceUi : DEFAULT_SPLIT_LAYOUT.stripSourceUi,
    showDivider: typeof src.showDivider === 'boolean' ? src.showDivider : DEFAULT_SPLIT_LAYOUT.showDivider,
    ...(topBounds ? { topBounds } : {}),
    ...(bottomBounds ? { bottomBounds } : {}),
  };
}

export function getSplitPresetLayout(preset: SplitPresetKey, current?: Partial<SplitLayoutConfig>): SplitLayoutConfig {
  const showDivider = typeof current?.showDivider === 'boolean' ? current.showDivider : true;
  if (preset === 'reel_clean') {
    return {
      topX: 0.5,
      topY: 0.35,
      topZoom: 1.0,
      bottomX: 0.5,
      bottomY: 0.5,
      bottomZoom: 1.0,
      stripSourceUi: true,
      showDivider,
    };
  }
  if (preset === 'cam_bl') {
    return {
      topX: 0.08,
      topY: 0.92,
      topZoom: 2.2,
      bottomX: 0.62,
      bottomY: 0.42,
      bottomZoom: 1.15,
      stripSourceUi: false,
      showDivider,
    };
  }
  if (preset === 'cam_br') {
    return {
      topX: 0.92,
      topY: 0.92,
      topZoom: 2.2,
      bottomX: 0.38,
      bottomY: 0.42,
      bottomZoom: 1.15,
      stripSourceUi: false,
      showDivider,
    };
  }
  if (preset === 'cam_tr') {
    return {
      topX: 0.92,
      topY: 0.1,
      topZoom: 2.2,
      bottomX: 0.38,
      bottomY: 0.55,
      bottomZoom: 1.15,
      stripSourceUi: false,
      showDivider,
    };
  }
  if (preset === 'cam_tl') {
    return {
      topX: 0.08,
      topY: 0.1,
      topZoom: 2.2,
      bottomX: 0.62,
      bottomY: 0.55,
      bottomZoom: 1.15,
      stripSourceUi: false,
      showDivider,
    };
  }
  return {
    topX: 0.5,
    topY: 0.25,
    topZoom: 1.0,
    bottomX: 0.5,
    bottomY: 0.72,
    bottomZoom: 1.0,
    stripSourceUi: false,
    showDivider,
  };
}

export interface CropRectPx {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SPLIT_HALF_AR = 1080 / 960; // 1.125 (9:8 aspect ratio for each 1080×960 half)

/**
 * Computes an exact pixel-aligned even crop rectangle shared between the live browser
 * preview and FFmpeg `crop=w:h:x:y,scale=1080:960`.
 * When `stripSourceUi` is enabled on vertical screen recordings (height > width), it
 * automatically excludes phone status bars, Reels headers, side buttons, and bottom comment bars.
 */
export function computeSplitCropRect(
  srcW: number,
  srcH: number,
  half: 'top' | 'bottom',
  rawLayout?: Partial<SplitLayoutConfig> | null
): CropRectPx {
  const safeSrcW = Math.max(2, Math.floor((Number(srcW) || 1280) / 2) * 2);
  const safeSrcH = Math.max(2, Math.floor((Number(srcH) || 720) / 2) * 2);
  const layout = sanitizeSplitLayout(rawLayout);
  const isPortrait = safeSrcH > safeSrcW;

  let minXFrac = 0;
  let maxXFrac = 1;
  let minYFrac = 0;
  let maxYFrac = 1;

  const bounds = half === 'top' ? layout.topBounds : layout.bottomBounds;
  if (bounds) {
    minXFrac = bounds.x;
    maxXFrac = Math.min(1, bounds.x + bounds.w);
    minYFrac = bounds.y;
    maxYFrac = Math.min(1, bounds.y + bounds.h);
    if (layout.stripSourceUi && isPortrait) {
      if (half === 'top') {
        minYFrac = Math.max(minYFrac, 0.085);
        maxYFrac = Math.min(maxYFrac, 0.48);
        if (maxYFrac - minYFrac < 0.12) {
          minYFrac = bounds.y;
          maxYFrac = Math.min(1, bounds.y + bounds.h);
        }
      } else {
        maxXFrac = Math.min(maxXFrac, 0.86);
        maxYFrac = Math.min(maxYFrac, 0.77);
        if (maxXFrac - minXFrac < 0.2 || maxYFrac - minYFrac < 0.14) {
          minXFrac = bounds.x;
          maxXFrac = Math.min(1, bounds.x + bounds.w);
          minYFrac = bounds.y;
          maxYFrac = Math.min(1, bounds.y + bounds.h);
        }
      }
    }
  } else if (layout.stripSourceUi && isPortrait) {
    if (half === 'top') {
      // Exclude iOS/Android status bar + Reels/TikTok header at top and cut cleanly above the center pill
      minXFrac = 0.0;
      maxXFrac = 1.0;
      minYFrac = 0.095;
      maxYFrac = 0.43;
    } else {
      // Exclude TradingView toolbar, right-side social action rail, and bottom handle/caption/comment bar
      minXFrac = 0.02;
      maxXFrac = 0.84;
      minYFrac = 0.465;
      maxYFrac = 0.76;
    }
  } else if (layout.stripSourceUi && !isPortrait && half === 'bottom') {
    // On landscape trading screen recordings, trim outer toolbars, price scale, and bottom status/date strip
    minXFrac = 0.045;
    maxXFrac = 0.905;
    minYFrac = 0.075;
    maxYFrac = 0.90;
  }

  const safeX = Math.min(safeSrcW - 4, Math.max(0, Math.ceil((safeSrcW * minXFrac) / 2) * 2));
  const safeY = Math.min(safeSrcH - 4, Math.max(0, Math.ceil((safeSrcH * minYFrac) / 2) * 2));
  const maxSafeX = Math.max(safeX + 4, Math.min(safeSrcW, Math.floor((safeSrcW * maxXFrac) / 2) * 2));
  const maxSafeY = Math.max(safeY + 4, Math.min(safeSrcH, Math.floor((safeSrcH * maxYFrac) / 2) * 2));
  const safeW = Math.max(4, maxSafeX - safeX);
  const safeH = Math.max(4, maxSafeY - safeY);

  let baseW: number;
  let baseH: number;
  if (safeW / safeH > SPLIT_HALF_AR) {
    baseH = safeH;
    baseW = safeH * SPLIT_HALF_AR;
  } else {
    baseW = safeW;
    baseH = safeW / SPLIT_HALF_AR;
  }

  const zoom = half === 'top' ? layout.topZoom : layout.bottomZoom;
  const targetX = half === 'top' ? layout.topX : layout.bottomX;
  const targetY = half === 'top' ? layout.topY : layout.bottomY;

  const rawW = Math.min(safeW, Math.max(16, baseW / zoom));
  const rawH = Math.min(safeH, Math.max(16, baseH / zoom));

  const w = Math.max(2, Math.min(safeW, Math.floor(rawW / 2) * 2));
  const h = Math.max(2, Math.min(safeH, Math.floor(rawH / 2) * 2));

  const slackX = Math.max(0, safeW - w);
  const slackY = Math.max(0, safeH - h);

  const maxEvenX = Math.max(safeX, Math.floor((safeX + slackX) / 2) * 2);
  const maxEvenY = Math.max(safeY, Math.floor((safeY + slackY) / 2) * 2);

  const x = Math.max(
    safeX,
    Math.min(maxEvenX, Math.floor((safeX + slackX * targetX) / 2) * 2)
  );
  const y = Math.max(
    safeY,
    Math.min(maxEvenY, Math.floor((safeY + slackY * targetY) / 2) * 2)
  );

  return { x, y, w, h };
}

/**
 * Sanitizes and bounds optional per-clip speaker tracking keyframes so both preview
 * interpolation and FFmpeg filtergraph expressions stay safe and monotonic.
 */
export function sanitizeFaceTrack(
  raw: unknown,
  maxDurationSec = MAX_EXPORT_DURATION_SEC,
  maxPoints = 20
): FaceTrackPoint[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const capDur = Math.max(0.5, Number.isFinite(maxDurationSec) ? maxDurationSec : MAX_EXPORT_DURATION_SEC);
  const parsed: FaceTrackPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const t = Number(obj.t);
    if (!Number.isFinite(t)) continue;
    parsed.push({
      t: Number(Math.max(0, Math.min(capDur, t)).toFixed(2)),
      topX: clampNum(obj.topX, 0, 1, DEFAULT_SPLIT_LAYOUT.topX),
      topY: clampNum(obj.topY, 0, 1, DEFAULT_SPLIT_LAYOUT.topY),
      topZoom: clampNum(obj.topZoom, 1, 3.5, DEFAULT_SPLIT_LAYOUT.topZoom),
    });
  }
  parsed.sort((a, b) => a.t - b.t);
  // Deduplicate identical timestamps (keep last)
  const deduped: FaceTrackPoint[] = [];
  for (const pt of parsed) {
    if (deduped.length > 0 && Math.abs(deduped[deduped.length - 1].t - pt.t) < 0.05) {
      deduped[deduped.length - 1] = pt;
    } else {
      deduped.push(pt);
    }
  }
  if (deduped.length <= maxPoints) return deduped;
  const sampled: FaceTrackPoint[] = [];
  const step = (deduped.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    sampled.push(deduped[Math.round(i * step)]);
  }
  return sampled;
}

/**
 * Linearly interpolates top-half speaker framing across clip-relative time `tSec`.
 */
export function interpolateFaceTrack(
  track: FaceTrackPoint[] | undefined,
  tSec: number,
  fallback: SplitLayoutConfig
): Pick<SplitLayoutConfig, 'topX' | 'topY' | 'topZoom'> {
  if (!Array.isArray(track) || track.length === 0) {
    return { topX: fallback.topX, topY: fallback.topY, topZoom: fallback.topZoom };
  }
  if (track.length === 1 || tSec <= track[0].t) {
    return { topX: track[0].topX, topY: track[0].topY, topZoom: track[0].topZoom };
  }
  const last = track[track.length - 1];
  if (tSec >= last.t) {
    return { topX: last.topX, topY: last.topY, topZoom: last.topZoom };
  }
  for (let i = 0; i < track.length - 1; i++) {
    const a = track[i];
    const b = track[i + 1];
    if (tSec >= a.t && tSec <= b.t) {
      const span = Math.max(0.001, b.t - a.t);
      const frac = Math.max(0, Math.min(1, (tSec - a.t) / span));
      return {
        topX: Number((a.topX + (b.topX - a.topX) * frac).toFixed(3)),
        topY: Number((a.topY + (b.topY - a.topY) * frac).toFixed(3)),
        topZoom: Number((a.topZoom + (b.topZoom - a.topZoom) * frac).toFixed(3)),
      };
    }
  }
  return { topX: fallback.topX, topY: fallback.topY, topZoom: fallback.topZoom };
}

function buildPiecewiseLinearExpr(points: Array<{ t: number; v: number }>): string {
  if (points.length === 0) return '0';
  if (points.length === 1) return String(Math.round(points[0].v));
  const last = points[points.length - 1];
  let expr = String(Math.round(last.v));
  for (let i = points.length - 2; i >= 0; i--) {
    const a = points[i];
    const b = points[i + 1];
    const dt = Math.max(0.05, b.t - a.t);
    const dv = Math.round(b.v) - Math.round(a.v);
    const seg =
      dv === 0
        ? String(Math.round(a.v))
        : `${Math.round(a.v)}+(${dv})*(t-${a.t.toFixed(2)})/${dt.toFixed(2)}`;
    const cond = `lte(t,${b.t.toFixed(2)})`;
    expr = `if(${cond},${seg},${expr})`;
  }
  const first = points[0];
  if (first.t > 0.05) {
    expr = `if(lte(t,${first.t.toFixed(2)}),${Math.round(first.v)},${expr})`;
  }
  return expr;
}

export function buildFloatPiecewiseExpr(
  points: Array<{ t: number; v: number }>,
  decimals = 3
): string {
  if (points.length === 0) return '0';
  if (points.length === 1) return points[0].v.toFixed(decimals);
  const last = points[points.length - 1];
  let expr = last.v.toFixed(decimals);
  for (let i = points.length - 2; i >= 0; i--) {
    const a = points[i];
    const b = points[i + 1];
    const dt = Math.max(0.05, b.t - a.t);
    const dv = b.v - a.v;
    const seg =
      Math.abs(dv) < 0.0005
        ? a.v.toFixed(decimals)
        : `${a.v.toFixed(decimals)}+(${dv.toFixed(decimals)})*(t-${a.t.toFixed(2)})/${dt.toFixed(2)}`;
    expr = `if(lte(t,${b.t.toFixed(2)}),${seg},${expr})`;
  }
  const first = points[0];
  if (first.t > 0.05) {
    expr = `if(lte(t,${first.t.toFixed(2)}),${first.v.toFixed(decimals)},${expr})`;
  }
  return expr;
}

/**
 * Sanitizes bottom-chart auto-zoom keyframes so both live preview and FFmpeg
 * filter expressions remain clamped and monotonic.
 */
export function sanitizeChartTrack(
  raw: unknown,
  maxDurationSec = MAX_EXPORT_DURATION_SEC,
  maxPoints = 16
): ChartTrackPoint[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const capDur = Math.max(0.5, Number.isFinite(maxDurationSec) ? maxDurationSec : MAX_EXPORT_DURATION_SEC);
  const parsed: ChartTrackPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const t = Number(obj.t);
    if (!Number.isFinite(t)) continue;
    parsed.push({
      t: Number(Math.max(0, Math.min(capDur, t)).toFixed(2)),
      bottomX: clampNum(obj.bottomX, 0, 1, DEFAULT_SPLIT_LAYOUT.bottomX),
      bottomY: clampNum(obj.bottomY, 0, 1, DEFAULT_SPLIT_LAYOUT.bottomY),
      bottomZoom: clampNum(obj.bottomZoom, 1, 2.5, DEFAULT_SPLIT_LAYOUT.bottomZoom),
    });
  }
  parsed.sort((a, b) => a.t - b.t);
  const deduped: ChartTrackPoint[] = [];
  for (const pt of parsed) {
    if (deduped.length > 0 && Math.abs(deduped[deduped.length - 1].t - pt.t) < 0.05) {
      deduped[deduped.length - 1] = pt;
    } else {
      deduped.push(pt);
    }
  }
  if (deduped.length <= maxPoints) return deduped;
  const sampled: ChartTrackPoint[] = [];
  const step = (deduped.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    sampled.push(deduped[Math.round(i * step)]);
  }
  return sampled;
}

export function interpolateChartTrack(
  track: ChartTrackPoint[] | undefined,
  tSec: number,
  fallback: SplitLayoutConfig
): Pick<SplitLayoutConfig, 'bottomX' | 'bottomY' | 'bottomZoom'> {
  if (!Array.isArray(track) || track.length === 0) {
    return { bottomX: fallback.bottomX, bottomY: fallback.bottomY, bottomZoom: fallback.bottomZoom };
  }
  if (track.length === 1 || tSec <= track[0].t) {
    return { bottomX: track[0].bottomX, bottomY: track[0].bottomY, bottomZoom: track[0].bottomZoom };
  }
  const last = track[track.length - 1];
  if (tSec >= last.t) {
    return { bottomX: last.bottomX, bottomY: last.bottomY, bottomZoom: last.bottomZoom };
  }
  for (let i = 0; i < track.length - 1; i++) {
    const a = track[i];
    const b = track[i + 1];
    if (tSec >= a.t && tSec <= b.t) {
      const span = Math.max(0.001, b.t - a.t);
      const frac = Math.max(0, Math.min(1, (tSec - a.t) / span));
      return {
        bottomX: Number((a.bottomX + (b.bottomX - a.bottomX) * frac).toFixed(3)),
        bottomY: Number((a.bottomY + (b.bottomY - a.bottomY) * frac).toFixed(3)),
        bottomZoom: Number((a.bottomZoom + (b.bottomZoom - a.bottomZoom) * frac).toFixed(3)),
      };
    }
  }
  return { bottomX: fallback.bottomX, bottomY: fallback.bottomY, bottomZoom: fallback.bottomZoom };
}

const EMPHASIS_WORD_RE =
  /^(?:TP|SL|STOPLOSS|PROFIT|LOSS|ENTRY|LIQUIDITY|BREAKOUT|REVERSAL|TARGET|RR|R:R|GOLD|BTC|LONG|SHORT|\+?\d+:\d+|[$₹]?\d[\d,.]*(?:%|K|M|X)?)$/i;

/**
 * Generates smooth dynamic auto-zoom keyframes for both top speaker and bottom chart
 * around spoken trading emphasis/TP/SL beats or natural narrative milestones.
 */
export function generateAutoZoomKeyframes(params: {
  durationSec: number;
  words?: Array<{ word: string; startSec: number; endSec: number }>;
  category?: string;
  baseLayout: SplitLayoutConfig;
  baseFaceTrack?: FaceTrackPoint[];
}): { faceTrack: FaceTrackPoint[]; chartTrack: ChartTrackPoint[] } {
  const dur = Math.max(1, Number.isFinite(params.durationSec) ? params.durationSec : 30);
  const layout = sanitizeSplitLayout(params.baseLayout);
  const baseFaceZoom = layout.topZoom;
  const baseChartZoom = Math.min(1.6, Math.max(1.0, layout.bottomZoom));

  const words = Array.isArray(params.words) ? params.words : [];
  const emphasisTimes: number[] = [];
  for (const w of words) {
    const clean = String(w.word || '')
      .trim()
      .replace(/^[^A-Za-z0-9$₹+]+|[^A-Za-z0-9$₹+%:.]+$/g, '');
    if (!clean || !EMPHASIS_WORD_RE.test(clean)) continue;
    const t = Math.max(0.6, Math.min(dur - 0.6, w.startSec));
    if (emphasisTimes.length === 0 || t - emphasisTimes[emphasisTimes.length - 1] >= Math.max(3.5, dur * 0.22)) {
      emphasisTimes.push(Number(t.toFixed(2)));
    }
    if (emphasisTimes.length >= 3) break;
  }

  if (emphasisTimes.length === 0) {
    emphasisTimes.push(
      Number((dur * 0.25).toFixed(2)),
      Number((dur * 0.62).toFixed(2))
    );
  }

  const peakChartZoom = clampNum(Math.max(baseChartZoom + 0.32, baseChartZoom * 1.32), 1.22, 2.15, 1.4);
  const midChartZoom = clampNum(Math.max(baseChartZoom + 0.16, baseChartZoom * 1.16), 1.12, 1.9, 1.22);

  const chartTrack: ChartTrackPoint[] = [
    {
      t: 0,
      bottomX: layout.bottomX,
      bottomY: layout.bottomY,
      bottomZoom: baseChartZoom,
    },
  ];

  emphasisTimes.forEach((beatT, idx) => {
    const driftX = clampNum(
      layout.bottomX + (idx % 2 === 0 ? 0.06 : -0.06),
      0.15,
      0.85,
      layout.bottomX
    );
    const driftY = clampNum(
      layout.bottomY + (params.category === 'trade_execution' ? -0.05 : 0.04),
      0.15,
      0.85,
      layout.bottomY
    );
    const settleT = Math.max(chartTrack[chartTrack.length - 1].t + 0.3, beatT - 0.6);
    if (settleT < beatT - 0.15) {
      chartTrack.push({
        t: Number(settleT.toFixed(2)),
        bottomX: layout.bottomX,
        bottomY: layout.bottomY,
        bottomZoom: idx === 0 ? baseChartZoom : midChartZoom,
      });
    }
    chartTrack.push({
      t: beatT,
      bottomX: driftX,
      bottomY: driftY,
      bottomZoom: idx === emphasisTimes.length - 1 ? peakChartZoom : midChartZoom,
    });
  });

  chartTrack.push({
    t: Number(dur.toFixed(2)),
    bottomX: layout.bottomX,
    bottomY: layout.bottomY,
    bottomZoom: baseChartZoom,
  });

  // Subtle speaker emphasis zoom track built from baseFaceTrack or base top framing
  const faceSeeds =
    Array.isArray(params.baseFaceTrack) && params.baseFaceTrack.length >= 2
      ? sanitizeFaceTrack(params.baseFaceTrack, dur, 10)
      : [
          { t: 0, topX: layout.topX, topY: layout.topY, topZoom: baseFaceZoom },
          ...emphasisTimes.map((t, idx) => ({
            t,
            topX: layout.topX,
            topY: clampNum(layout.topY - 0.03, 0.1, 0.9, layout.topY),
            topZoom: clampNum(baseFaceZoom + (idx % 2 === 0 ? 0.14 : 0.18), 1, 3.5, baseFaceZoom),
          })),
          { t: Number(dur.toFixed(2)), topX: layout.topX, topY: layout.topY, topZoom: baseFaceZoom },
        ];

  const faceTrack = faceSeeds.map((pt, idx) => {
    const isBump = idx > 0 && idx < faceSeeds.length - 1 && idx % 2 === 1;
    const zoomBump = isBump ? 0.14 : 0;
    return {
      t: pt.t,
      topX: pt.topX,
      topY: pt.topY,
      topZoom: clampNum(Math.max(baseFaceZoom, pt.topZoom) + zoomBump, 1, 3.5, baseFaceZoom),
    };
  });

  return {
    faceTrack: sanitizeFaceTrack(faceTrack, dur, 12),
    chartTrack: sanitizeChartTrack(chartTrack, dur, 12),
  };
}

/**
 * Generates the FFmpeg top-half crop stage for Split 50/50 mode.
 * Uses a fast static integer crop when stationary, or a smooth piecewise-linear
 * expression when a validated moving faceTrack is supplied.
 */
export function buildSplitTopCropFilter(
  srcW: number,
  srcH: number,
  layout: SplitLayoutConfig,
  rawTrack?: FaceTrackPoint[],
  durationSec?: number
): string {
  const baseRect = computeSplitCropRect(srcW, srcH, 'top', layout);
  const track = sanitizeFaceTrack(rawTrack, durationSec, 10);
  if (track.length < 2) {
    return `crop=${baseRect.w}:${baseRect.h}:${baseRect.x}:${baseRect.y}`;
  }

  const pts = track.map((pt) => {
    const r = computeSplitCropRect(srcW, srcH, 'top', {
      ...layout,
      topX: pt.topX,
      topY: pt.topY,
      topZoom: layout.topZoom,
    });
    return {
      t: pt.t,
      x: Math.max(0, Math.min(srcW - baseRect.w, r.x)),
      y: Math.max(0, Math.min(srcH - baseRect.h, r.y)),
    };
  });

  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const moveThresholdX = Math.max(8, Math.round(srcW * 0.015));
  const moveThresholdY = Math.max(8, Math.round(srcH * 0.015));

  if (maxX - minX < moveThresholdX && maxY - minY < moveThresholdY) {
    return `crop=${baseRect.w}:${baseRect.h}:${baseRect.x}:${baseRect.y}`;
  }

  const xExpr = buildPiecewiseLinearExpr(pts.map((p) => ({ t: p.t, v: p.x })));
  const yExpr = buildPiecewiseLinearExpr(pts.map((p) => ({ t: p.t, v: p.y })));
  return `crop=${baseRect.w}:${baseRect.h}:x='${xExpr}':y='${yExpr}'`;
}

/**
 * Generates the FFmpeg filter chain (crop + optional dynamic auto-zoom scale/crop)
 * for either the top speaker half or bottom chart half in Split 50/50 mode.
 */
export function buildSplitHalfFilterChain(params: {
  srcW: number;
  srcH: number;
  half: 'top' | 'bottom';
  layout: SplitLayoutConfig;
  faceTrack?: FaceTrackPoint[];
  chartTrack?: ChartTrackPoint[];
  durationSec?: number;
  outW?: number;
  halfH?: number;
  autoZoomEnabled?: boolean;
}): string {
  const outW = params.outW || 1080;
  const halfH = params.halfH || 960;
  const autoZoom = Boolean(params.autoZoomEnabled);

  if (params.half === 'top') {
    const track = sanitizeFaceTrack(params.faceTrack, params.durationSec, 10);
    const minZoom = track.length >= 2 ? Math.min(...track.map((p) => p.topZoom)) : params.layout.topZoom;
    const maxZoom = track.length >= 2 ? Math.max(...track.map((p) => p.topZoom)) : params.layout.topZoom;

    if (autoZoom && track.length >= 2 && maxZoom - minZoom >= 0.05) {
      const baseZoom = Math.max(1.0, minZoom);
      const baseRect = computeSplitCropRect(params.srcW, params.srcH, 'top', {
        ...params.layout,
        topZoom: baseZoom,
      });
      const rExpr = buildFloatPiecewiseExpr(
        track.map((p) => ({ t: p.t, v: Math.max(1.0, Math.min(2.4, p.topZoom / baseZoom)) }))
      );
      const pxExpr = buildFloatPiecewiseExpr(track.map((p) => ({ t: p.t, v: p.topX })));
      const pyExpr = buildFloatPiecewiseExpr(track.map((p) => ({ t: p.t, v: p.topY })));
      return (
        `crop=${baseRect.w}:${baseRect.h}:${baseRect.x}:${baseRect.y},` +
        `scale=w='trunc(${outW}*(${rExpr})/2)*2':h='trunc(${halfH}*(${rExpr})/2)*2':eval=frame:flags=bilinear,` +
        `crop=${outW}:${halfH}:'(iw-${outW})*(${pxExpr})':'(ih-${halfH})*(${pyExpr})'`
      );
    }

    const topCrop = buildSplitTopCropFilter(
      params.srcW,
      params.srcH,
      params.layout,
      params.faceTrack,
      params.durationSec
    );
    return `${topCrop},scale=${outW}:${halfH}:flags=bilinear`;
  }

  const chartTrack = sanitizeChartTrack(params.chartTrack, params.durationSec, 10);
  const minZoom = chartTrack.length >= 2 ? Math.min(...chartTrack.map((p) => p.bottomZoom)) : params.layout.bottomZoom;
  const maxZoom = chartTrack.length >= 2 ? Math.max(...chartTrack.map((p) => p.bottomZoom)) : params.layout.bottomZoom;
  const panSpanX =
    chartTrack.length >= 2
      ? Math.max(...chartTrack.map((p) => p.bottomX)) - Math.min(...chartTrack.map((p) => p.bottomX))
      : 0;
  const panSpanY =
    chartTrack.length >= 2
      ? Math.max(...chartTrack.map((p) => p.bottomY)) - Math.min(...chartTrack.map((p) => p.bottomY))
      : 0;

  if (autoZoom && chartTrack.length >= 2 && (maxZoom - minZoom >= 0.04 || panSpanX >= 0.04 || panSpanY >= 0.04)) {
    const baseZoom = Math.max(1.0, minZoom);
    const baseRect = computeSplitCropRect(params.srcW, params.srcH, 'bottom', {
      ...params.layout,
      bottomZoom: baseZoom,
    });
    const rExpr = buildFloatPiecewiseExpr(
      chartTrack.map((p) => ({ t: p.t, v: Math.max(1.0, Math.min(2.4, p.bottomZoom / baseZoom)) }))
    );
    const pxExpr = buildFloatPiecewiseExpr(chartTrack.map((p) => ({ t: p.t, v: p.bottomX })));
    const pyExpr = buildFloatPiecewiseExpr(chartTrack.map((p) => ({ t: p.t, v: p.bottomY })));
    return (
      `crop=${baseRect.w}:${baseRect.h}:${baseRect.x}:${baseRect.y},` +
      `scale=w='trunc(${outW}*(${rExpr})/2)*2':h='trunc(${halfH}*(${rExpr})/2)*2':eval=frame:flags=bilinear,` +
      `crop=${outW}:${halfH}:'(iw-${outW})*(${pxExpr})':'(ih-${halfH})*(${pyExpr})'`
    );
  }

  const botRect = computeSplitCropRect(params.srcW, params.srcH, 'bottom', params.layout);
  return `crop=${botRect.w}:${botRect.h}:${botRect.x}:${botRect.y},scale=${outW}:${halfH}:flags=bilinear`;
}

export interface ExportWindowResult {
  startSec: number;
  endSec: number;
  durationSec: number;
  adjusted: boolean;
  note: string;
}

export function clampExportWindow(
  clipStartSec: number,
  clipEndSec: number,
  videoDurationSec: number,
  maxClipSec = MAX_EXPORT_DURATION_SEC
): ExportWindowResult {
  const safeVideoDur = Number.isFinite(videoDurationSec) && videoDurationSec > 0 ? videoDurationSec : 0;
  const rawStart = Number.isFinite(clipStartSec) ? Math.max(0, clipStartSec) : 0;
  const rawEnd = Number.isFinite(clipEndSec) ? Math.max(rawStart + 0.5, clipEndSec) : rawStart + 30;
  const desiredDur = Math.min(maxClipSec, Math.max(0.5, rawEnd - rawStart));

  if (safeVideoDur <= 0) {
    return {
      startSec: Number(rawStart.toFixed(2)),
      endSec: Number((rawStart + desiredDur).toFixed(2)),
      durationSec: Number(desiredDur.toFixed(2)),
      adjusted: false,
      note: '',
    };
  }

  let adjusted = false;
  let note = '';

  let startSec = rawStart;
  let endSec = rawStart + desiredDur;

  if (rawStart >= safeVideoDur - 0.5) {
    startSec = 0;
    endSec = Math.min(safeVideoDur, desiredDur);
    adjusted = true;
    note = 'Uploaded video is shorter than the clip timestamp — exporting from 00:00.';
  } else if (endSec > safeVideoDur) {
    endSec = safeVideoDur;
    adjusted = true;
    note = 'Trimmed end to match uploaded video duration.';
  }

  if (endSec - startSec > maxClipSec) {
    endSec = startSec + maxClipSec;
    adjusted = true;
    note = `Capped export length to ${maxClipSec}s.`;
  }

  const durationSec = Math.max(0.5, endSec - startSec);
  return {
    startSec: Number(startSec.toFixed(2)),
    endSec: Number(endSec.toFixed(2)),
    durationSec: Number(durationSec.toFixed(2)),
    adjusted,
    note,
  };
}

export function sanitizeDownloadFilename(name: string): string {
  const cleaned = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'clipforge_short';
}

export type FastFfmpegPreset = 'ultrafast' | 'superfast' | 'veryfast';
export type VideoEncoderName = 'libx264' | 'h264_nvenc' | 'h264_vaapi' | 'h264_qsv' | 'h264_videotoolbox';

export interface FfmpegExportSegment {
  startSec: number;
  endSec: number;
}

export interface FfmpegExportOptions {
  inputPath: string;
  outputPath: string;
  assFilename: string;
  startSec: number;
  durationSec: number;
  /** Optional ordered sub-segments (relative to inputPath 0s) for single-pass jump-cut stitching */
  segments?: FfmpegExportSegment[];
  /** Optional per-segment source file paths (used when yt-dlp downloads individual sections) */
  segmentInputPaths?: string[];
  framingMode: FramingMode;
  hasAudio: boolean;
  hasCaption: boolean;
  hookCardAssFilename?: string;
  hasHookCard?: boolean;
  pillAssFilename?: string;
  hasPillOverlay?: boolean;
  hudAssFilename?: string;
  hasTradeHud?: boolean;
  cutBadgeAssFilename?: string;
  hasCutBadge?: boolean;
  splitLayout?: Partial<SplitLayoutConfig> | null;
  faceTrack?: FaceTrackPoint[];
  chartTrack?: ChartTrackPoint[];
  autoZoomEnabled?: boolean;
  highlightColor?: HighlightColorKey;
  exportProfile?: ExportProfile;
  audioPolish?: boolean;
  sourceWidth?: number;
  sourceHeight?: number;
  preset?: FastFfmpegPreset;
  videoEncoder?: VideoEncoderName;
  vaapiDevice?: string;
  threads?: number;
}

export function buildFfmpegExportArgs(opts: FfmpegExportOptions): string[] {
  const start = Math.max(0, opts.startSec).toFixed(2);
  const safeSegments =
    Array.isArray(opts.segments) && opts.segments.length >= 2
      ? opts.segments
          .map((s) => ({
            startSec: Math.max(0, Number(s.startSec) || 0),
            endSec: Math.max(0, Number(s.endSec) || 0),
          }))
          .filter((s) => s.endSec - s.startSec >= 0.5)
          .slice(0, 8)
      : [];
  const isMultiSeg = safeSegments.length >= 2;
  const stitchedDur = isMultiSeg
    ? Math.max(0.5, safeSegments.reduce((sum, s) => sum + (s.endSec - s.startSec), 0))
    : Math.max(0.5, opts.durationSec);
  const duration = stitchedDur.toFixed(2);

  const profile: ExportProfile = opts.exportProfile === 'draft' ? 'draft' : 'final';
  const outW = profile === 'draft' ? 720 : 1080;
  const outH = profile === 'draft' ? 1280 : 1920;
  const halfH = Math.round(outH / 2);
  const blurBgW = profile === 'draft' ? 180 : 270;
  const blurBgH = profile === 'draft' ? 320 : 480;
  const dividerY = halfH - 2;
  const dividerH = profile === 'draft' ? 3 : 4;
  const presetAccent = HIGHLIGHT_PRESETS[opts.highlightColor || 'yellow'] || HIGHLIGHT_PRESETS.yellow;

  const safeHookCard = (opts.hookCardAssFilename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  const safePill = (opts.pillAssFilename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  const safeHud = (opts.hudAssFilename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  const safeCut = (opts.cutBadgeAssFilename || '').replace(/[^a-zA-Z0-9._-]/g, '');
  const safeAss = opts.assFilename.replace(/[^a-zA-Z0-9._-]/g, '');
  const hookCardStage = opts.hasHookCard && safeHookCard ? `,ass=${safeHookCard}` : '';
  const pillStage = opts.hasPillOverlay && safePill ? `,ass=${safePill}` : '';
  const hudStage = opts.hasTradeHud && safeHud ? `,ass=${safeHud}` : '';
  const cutStage = isMultiSeg && opts.hasCutBadge && safeCut ? `,ass=${safeCut}` : '';
  const assStage = opts.hasCaption && safeAss ? `,ass=${safeAss}` : '';
  const overlayStages = `${hookCardStage}${pillStage}${hudStage}${cutStage}${assStage}`;
  const encoder: VideoEncoderName = opts.videoEncoder || 'libx264';
  const preset: FastFfmpegPreset = opts.preset || (profile === 'draft' ? 'ultrafast' : 'superfast');
  const crf = profile === 'draft' ? '28' : '23';
  const isVaapi = encoder === 'h264_vaapi';
  const hwTail = isVaapi ? ',format=nv12,hwupload' : '';
  const audioPolish = Boolean(opts.audioPolish);
  const activeAudioChain = audioPolish ? AUDIO_POLISH_FILTER_CHAIN : '';

  const videoInputLabel = isMultiSeg ? '[vcat]' : '[0:v]';
  let concatPrefix = '';
  let multiAudioMapLabel = '[acat]';
  if (isMultiSeg) {
    const vPrep = safeSegments
      .map(
        (_, i) =>
          `[${i}:v]fps=30,setsar=1,setpts=PTS-STARTPTS[sv${i}];`
      )
      .join('');
    const vConcatInputs = safeSegments.map((_, i) => `[sv${i}]`).join('');
    concatPrefix += `${vPrep}${vConcatInputs}concat=n=${safeSegments.length}:v=1:a=0[vcat];`;

    if (opts.hasAudio) {
      const aPrep = safeSegments
        .map(
          (_, i) =>
            `[${i}:a:0]aresample=44100:async=1:min_hard_comp=0.100000:first_pts=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[sa${i}];`
        )
        .join('');
      const aConcatInputs = safeSegments.map((_, i) => `[sa${i}]`).join('');
      concatPrefix += `${aPrep}${aConcatInputs}concat=n=${safeSegments.length}:v=0:a=1[acat];`;
      if (activeAudioChain) {
        concatPrefix += `[acat]${activeAudioChain}[aout];`;
        multiAudioMapLabel = '[aout]';
      }
    }
  }

  let framingGraph: string;
  if (opts.framingMode === 'split_50_50') {
    const layout = sanitizeSplitLayout(opts.splitLayout);
    const hasDims = Boolean(opts.sourceWidth && opts.sourceWidth > 0 && opts.sourceHeight && opts.sourceHeight > 0);
    const dividerStage = layout.showDivider
      ? `,drawbox=x=0:y=${dividerY}:w=${outW}:h=${dividerH}:color=${presetAccent.dividerFfmpegColor}:t=fill`
      : '';
    if (hasDims) {
      const topChain = buildSplitHalfFilterChain({
        srcW: opts.sourceWidth!,
        srcH: opts.sourceHeight!,
        half: 'top',
        layout,
        faceTrack: opts.faceTrack,
        durationSec: stitchedDur,
        outW,
        halfH,
        autoZoomEnabled: opts.autoZoomEnabled,
      });
      const botChain = buildSplitHalfFilterChain({
        srcW: opts.sourceWidth!,
        srcH: opts.sourceHeight!,
        half: 'bottom',
        layout,
        chartTrack: opts.chartTrack,
        durationSec: stitchedDur,
        outW,
        halfH,
        autoZoomEnabled: opts.autoZoomEnabled,
      });
      framingGraph =
        `${videoInputLabel}split=2[top_in][bot_in];` +
        `[top_in]${topChain}[top_v];` +
        `[bot_in]${botChain}[bot_v];` +
        `[top_v][bot_v]vstack=inputs=2${dividerStage},setsar=1,fps=30${overlayStages}${hwTail}[outv]`;
    } else {
      framingGraph =
        `${videoInputLabel}split=2[top_in][bot_in];` +
        `[top_in]scale=${outW}:${halfH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${outW}:${halfH}[top_v];` +
        `[bot_in]scale=${outW}:${halfH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${outW}:${halfH}[bot_v];` +
        `[top_v][bot_v]vstack=inputs=2${dividerStage},setsar=1,fps=30${overlayStages}${hwTail}[outv]`;
    }
  } else if (opts.framingMode === 'crop' || opts.framingMode === 'smart_track') {
    framingGraph = `${videoInputLabel}scale=${outW}:${outH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${outW}:${outH},setsar=1,fps=30${overlayStages}${hwTail}[outv]`;
  } else {
    framingGraph =
      `${videoInputLabel}split=2[bg][fg];` +
      `[bg]scale=${blurBgW}:${blurBgH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${blurBgW}:${blurBgH},boxblur=luma_radius=10:luma_power=2:chroma_radius=5:chroma_power=1,eq=brightness=-0.12:saturation=0.88,scale=${outW}:${outH}:flags=bilinear[bgb];` +
      `[fg]scale=${outW}:${outH}:force_original_aspect_ratio=decrease:flags=bilinear[fgb];` +
      `[bgb][fgb]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30${overlayStages}${hwTail}[outv]`;
  }

  const filterComplex = `${concatPrefix}${framingGraph}`;

  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-threads',
    String(opts.threads && opts.threads > 0 ? Math.floor(opts.threads) : 0),
  ];

  if (isVaapi && opts.vaapiDevice) {
    args.push('-vaapi_device', opts.vaapiDevice);
  }

  if (isMultiSeg) {
    const perSegPaths =
      Array.isArray(opts.segmentInputPaths) && opts.segmentInputPaths.length === safeSegments.length
        ? opts.segmentInputPaths
        : null;
    safeSegments.forEach((seg, idx) => {
      if (perSegPaths) {
        const segDur = Math.max(0.5, seg.endSec - seg.startSec).toFixed(2);
        args.push('-ss', '0.00', '-t', segDur, '-i', perSegPaths[idx]);
      } else {
        const segDur = Math.max(0.5, seg.endSec - seg.startSec).toFixed(2);
        args.push('-ss', seg.startSec.toFixed(2), '-t', segDur, '-i', opts.inputPath);
      }
    });
  } else {
    args.push('-ss', start, '-t', duration, '-i', opts.inputPath);
  }

  args.push('-filter_complex', filterComplex, '-map', '[outv]');

  if (opts.hasAudio) {
    if (isMultiSeg) {
      args.push('-map', multiAudioMapLabel, '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    } else {
      const baseResample = 'aresample=async=1:min_hard_comp=0.100000:first_pts=0';
      const afChain = activeAudioChain ? `${baseResample},${activeAudioChain}` : baseResample;
      args.push(
        '-map',
        '0:a:0?',
        '-af',
        afChain,
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '44100',
        '-ac',
        '2'
      );
    }
  } else {
    args.push('-an');
  }

  if (encoder === 'h264_nvenc') {
    args.push('-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', profile === 'draft' ? '28' : '24', '-pix_fmt', 'yuv420p');
  } else if (encoder === 'h264_qsv') {
    args.push('-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', profile === 'draft' ? '28' : '24');
  } else if (encoder === 'h264_vaapi') {
    args.push('-c:v', 'h264_vaapi', '-qp', profile === 'draft' ? '28' : '24');
  } else if (encoder === 'h264_videotoolbox') {
    args.push('-c:v', 'h264_videotoolbox', '-b:v', profile === 'draft' ? '2.5M' : '4M', '-pix_fmt', 'yuv420p');
  } else {
    args.push('-c:v', 'libx264', '-preset', preset, '-crf', crf, '-pix_fmt', 'yuv420p');
  }

  args.push(
    '-vsync',
    'cfr',
    '-r',
    '30',
    '-movflags',
    '+faststart',
    opts.outputPath
  );

  return args;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB total ceiling
export const PROXY_SINGLE_REQUEST_LIMIT_BYTES = 28 * 1024 * 1024; // Safe ceiling below 32 MiB Cloud Run HTTP/1.1 proxy cap
export const DEFAULT_CHUNK_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB chunks cut chunk count ~2.5x while staying under 28 MB proxy ceiling
export const MIN_CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB fallback chunk size
export const MAX_SINGLE_CHUNK_BYTES = 24 * 1024 * 1024; // 24 MB server-enforced per-chunk hard cap
export const DEFAULT_TRIM_BUFFER_SEC = 2; // Tight ±2s padding keeps trim time and upload payload minimal
export const LARGE_VIDEO_TIP_BYTES = 150 * 1024 * 1024; // Suggest 720p source above ~150 MB

export interface ChunkPlan {
  chunkSize: number;
  totalChunks: number;
}

export function computeChunkPlan(fileSizeBytes: number, chunkSizeBytes = DEFAULT_CHUNK_SIZE_BYTES): ChunkPlan {
  const safeSize = Math.max(0, Math.floor(Number(fileSizeBytes) || 0));
  const safeChunk = Math.min(
    MAX_SINGLE_CHUNK_BYTES,
    Math.max(1024, Math.floor(Number(chunkSizeBytes) || DEFAULT_CHUNK_SIZE_BYTES))
  );
  return {
    chunkSize: safeChunk,
    totalChunks: safeSize === 0 ? 0 : Math.ceil(safeSize / safeChunk),
  };
}

export function isValidChunkIndex(index: number, totalChunks: number): boolean {
  return Number.isInteger(index) && Number.isInteger(totalChunks) && totalChunks > 0 && index >= 0 && index < totalChunks;
}

export interface TrimUploadWindow {
  startSec: number;
  endSec: number;
  durationSec: number;
  clipStartOffsetSec: number;
  clipEndOffsetSec: number;
}

export function computeTrimUploadWindow(
  clipStartSec: number,
  clipEndSec: number,
  videoDurationSec: number,
  bufferSec = DEFAULT_TRIM_BUFFER_SEC
): TrimUploadWindow {
  const safeClipStart = Math.max(0, Number.isFinite(clipStartSec) ? clipStartSec : 0);
  const safeClipEnd = Math.max(safeClipStart + 0.5, Number.isFinite(clipEndSec) ? clipEndSec : safeClipStart + 30);
  const safeBuffer = Math.max(0, Number.isFinite(bufferSec) ? bufferSec : DEFAULT_TRIM_BUFFER_SEC);
  const hasVideoDur = Number.isFinite(videoDurationSec) && videoDurationSec > 0;

  let startSec = Math.max(0, safeClipStart - safeBuffer);
  let endSec = safeClipEnd + safeBuffer;

  if (hasVideoDur) {
    if (safeClipStart >= videoDurationSec - 0.5) {
      startSec = 0;
      endSec = Math.min(videoDurationSec, Math.max(0.5, safeClipEnd - safeClipStart + safeBuffer * 2));
    } else {
      endSec = Math.min(videoDurationSec, endSec);
    }
  }

  startSec = Number(startSec.toFixed(2));
  endSec = Number(Math.max(startSec + 0.5, endSec).toFixed(2));
  const durationSec = Number((endSec - startSec).toFixed(2));

  return {
    startSec,
    endSec,
    durationSec,
    clipStartOffsetSec: Number(Math.max(0, safeClipStart - startSec).toFixed(2)),
    clipEndOffsetSec: Number(Math.min(durationSec, Math.max(0.5, safeClipEnd - startSec)).toFixed(2)),
  };
}

export function formatUploadSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatUploadLimitError(params: {
  status: number;
  fileSizeBytes: number;
  maxUploadBytes?: number;
  proxyLimitBytes?: number;
  serverMessage?: string;
}): string {
  const maxBytes = params.maxUploadBytes || MAX_UPLOAD_BYTES;
  const proxyBytes = params.proxyLimitBytes || PROXY_SINGLE_REQUEST_LIMIT_BYTES;
  const fileLabel = formatUploadSizeMb(params.fileSizeBytes);
  const maxLabel = formatUploadSizeMb(maxBytes);
  const proxyLabel = formatUploadSizeMb(proxyBytes);

  if (params.fileSizeBytes > maxBytes) {
    return `Selected file (${fileLabel}) exceeds the ${maxLabel} upload ceiling. Use "Trim Clip Window to Upload" to cut a shorter segment first.`;
  }

  if (params.status === 413) {
    return `The hosting proxy rejected this request (HTTP 413) for your ${fileLabel} video (single-request ceiling ~${proxyLabel}, total server ceiling ${maxLabel}). Use "Trim Clip Window to Upload" for a smaller segment or retry with chunked upload.`;
  }

  return params.serverMessage || `Upload failed (HTTP ${params.status || 500}).`;
}

export const SOURCE_COVERAGE_TOLERANCE_SEC = 2.0;

const SAFE_CLIP_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidClipId(clipId: string): boolean {
  return SAFE_CLIP_ID_RE.test(String(clipId || '').trim());
}

export function sanitizeScopedClipIds(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    const id = String(item || '').trim();
    if (!isValidClipId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 24) break;
  }
  return out;
}

export function parseTrimOffsetFromFilename(filename: string): { startSec: number; endSec: number } | null {
  const m = String(filename || '').match(/_trim_(\d+(?:\.\d+)?)s_(\d+(?:\.\d+)?)s\./i);
  if (!m) return null;
  const startSec = Number(m[1]);
  const endSec = Number(m[2]);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null;
  return { startSec, endSec };
}

export interface SourceCoverageDescriptor {
  durationSec: number;
  sizeBytes?: number;
  sourceOffsetSec?: number;
  coveredEndSec?: number;
  isTrimmedSegment?: boolean;
  sourceKind?: 'full' | 'trimmed_clip' | 'trimmed_range';
  scopedClipIds?: string[];
}

export interface ClipWindowDescriptor {
  id: string;
  startSec: number;
  endSec: number;
}

export function getSourceCoverageBounds(source: SourceCoverageDescriptor): {
  startSec: number;
  endSec: number;
} {
  const startSec = Math.max(0, Number.isFinite(source.sourceOffsetSec) ? source.sourceOffsetSec! : 0);
  if (Number.isFinite(source.coveredEndSec) && (source.coveredEndSec as number) > startSec) {
    return { startSec, endSec: source.coveredEndSec as number };
  }
  const dur = Math.max(0, Number.isFinite(source.durationSec) ? source.durationSec : 0);
  return { startSec, endSec: startSec + dur };
}

export function isWindowWithinDuration(
  relStartSec: number,
  relEndSec: number,
  sourceDurationSec: number,
  toleranceSec = SOURCE_COVERAGE_TOLERANCE_SEC
): boolean {
  if (!Number.isFinite(relStartSec) || !Number.isFinite(relEndSec) || relEndSec <= relStartSec) {
    return false;
  }
  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0) {
    return false;
  }
  return relStartSec >= -toleranceSec && relEndSec <= sourceDurationSec + toleranceSec;
}

export function doesSourceCoverClip(
  source: SourceCoverageDescriptor | null | undefined,
  clip: ClipWindowDescriptor,
  toleranceSec = SOURCE_COVERAGE_TOLERANCE_SEC
): boolean {
  if (!source) return false;

  const kind = source.sourceKind || (source.isTrimmedSegment ? 'trimmed_clip' : 'full');
  const scopedIds = Array.isArray(source.scopedClipIds) ? source.scopedClipIds.filter(Boolean) : [];

  // Never allow a trimmed single-clip segment to silently satisfy another clip ID.
  if (kind === 'trimmed_clip') {
    if (scopedIds.length > 0 && !scopedIds.includes(clip.id)) {
      return false;
    }
    const bounds = getSourceCoverageBounds(source);
    if (source.durationSec <= 0 && bounds.endSec <= bounds.startSec) {
      return scopedIds.includes(clip.id);
    }
    return clip.startSec >= bounds.startSec - toleranceSec && clip.endSec <= bounds.endSec + toleranceSec;
  }

  // Multi-clip range upload: require strict containment in the uploaded range.
  if (kind === 'trimmed_range') {
    if (scopedIds.length > 0 && !scopedIds.includes(clip.id)) {
      const bounds = getSourceCoverageBounds(source);
      return clip.startSec >= bounds.startSec - toleranceSec && clip.endSec <= bounds.endSec + toleranceSec;
    }
    const bounds = getSourceCoverageBounds(source);
    if (source.durationSec <= 0 && bounds.endSec <= bounds.startSec) {
      return false;
    }
    return clip.startSec >= bounds.startSec - toleranceSec && clip.endSec <= bounds.endSec + toleranceSec;
  }

  // Full source video: require duration metadata to cover clip bounds (with rounding tolerance).
  if (!Number.isFinite(source.durationSec) || source.durationSec <= 0) {
    // Metadata not yet probed; allow tentative readiness only until probed.
    return true;
  }
  const bounds = getSourceCoverageBounds(source);
  return clip.startSec >= bounds.startSec - toleranceSec && clip.endSec <= bounds.endSec + toleranceSec;
}

export interface ClipSourceResolution<T extends SourceCoverageDescriptor> {
  status: 'ready_full' | 'ready_trimmed' | 'ready_range' | 'oversize_full' | 'needs_source';
  source: T | null;
  relStartSec: number;
  relEndSec: number;
  coveredStartSec: number;
  coveredEndSec: number;
  reason: string;
}

function buildRelativeWindow(source: SourceCoverageDescriptor, clip: ClipWindowDescriptor): {
  relStartSec: number;
  relEndSec: number;
  coveredStartSec: number;
  coveredEndSec: number;
} {
  const bounds = getSourceCoverageBounds(source);
  const relStartSec = Math.max(0, Number((clip.startSec - bounds.startSec).toFixed(2)));
  const maxRelEnd =
    source.durationSec > 0 ? Math.min(source.durationSec, Math.max(relStartSec + 0.5, clip.endSec - bounds.startSec)) : Math.max(relStartSec + 0.5, clip.endSec - bounds.startSec);
  const relEndSec = Number(Math.max(relStartSec + 0.5, maxRelEnd).toFixed(2));
  return {
    relStartSec,
    relEndSec,
    coveredStartSec: bounds.startSec,
    coveredEndSec: bounds.endSec,
  };
}

export function resolveClipSource<T extends SourceCoverageDescriptor>(
  clip: ClipWindowDescriptor,
  primarySource: T | null,
  clipSources: Record<string, T | undefined>,
  maxUploadBytes = MAX_UPLOAD_BYTES
): ClipSourceResolution<T> {
  // 1. Prefer an explicit per-clip trimmed/uploaded segment for this exact clip ID.
  const dedicated = clipSources[clip.id];
  if (dedicated && doesSourceCoverClip(dedicated, clip)) {
    const sizeOk = typeof dedicated.sizeBytes !== 'number' || dedicated.sizeBytes <= maxUploadBytes;
    const rel = buildRelativeWindow(dedicated, clip);
    if (sizeOk) {
      return {
        status: 'ready_trimmed',
        source: dedicated,
        ...rel,
        reason: 'Ready · Clip upload',
      };
    }
  }

  // 2. Check the primary full or multi-clip range upload.
  if (primarySource && doesSourceCoverClip(primarySource, clip)) {
    const rel = buildRelativeWindow(primarySource, clip);
    const kind = primarySource.sourceKind || (primarySource.isTrimmedSegment ? 'trimmed_clip' : 'full');
    const exceedsMax = typeof primarySource.sizeBytes === 'number' && primarySource.sizeBytes > maxUploadBytes;
    if (exceedsMax) {
      return {
        status: 'oversize_full',
        source: primarySource,
        ...rel,
        reason: `Source exceeds ${formatUploadSizeMb(maxUploadBytes)} — trim clip to export`,
      };
    }
    if (kind === 'trimmed_range') {
      return {
        status: 'ready_range',
        source: primarySource,
        ...rel,
        reason: 'Ready · Range upload',
      };
    }
    if (kind === 'trimmed_clip') {
      return {
        status: 'ready_trimmed',
        source: primarySource,
        ...rel,
        reason: 'Ready · Trimmed segment',
      };
    }
    return {
      status: 'ready_full',
      source: primarySource,
      ...rel,
      reason: 'Ready · Full MP4',
    };
  }

  // 3. No covering source available for this clip.
  return {
    status: 'needs_source',
    source: null,
    relStartSec: 0,
    relEndSec: Math.max(0.5, Number((clip.endSec - clip.startSec).toFixed(2))),
    coveredStartSec: 0,
    coveredEndSec: 0,
    reason: 'Needs full video or clip upload',
  };
}

export interface MultiClipRangeWindow {
  startSec: number;
  endSec: number;
  durationSec: number;
  clipIds: string[];
  estimatedBytes: number;
  exceedsMaxUpload: boolean;
}

export function estimateTrimmedSegmentBytes(
  durationSec: number,
  videoBitsPerSecond = 2_000_000,
  audioBitsPerSecond = 128_000
): number {
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  // Add ~8% container/VBR headroom
  return Math.round((safeDur * (videoBitsPerSecond + audioBitsPerSecond) * 1.08) / 8);
}

export interface VideoSpeedTip {
  shouldWarn: boolean;
  isHighRes: boolean;
  isLargeFile: boolean;
  message: string;
}

export function getVideoSpeedTip(
  width: number,
  height: number,
  sizeBytes: number
): VideoSpeedTip {
  const maxDim = Math.max(Number(width) || 0, Number(height) || 0);
  const minDim = Math.min(Number(width) || 0, Number(height) || 0);
  const isHighRes = maxDim >= 1900 || minDim >= 1000;
  const isLargeFile = (Number(sizeBytes) || 0) >= LARGE_VIDEO_TIP_BYTES;
  if (!isHighRes && !isLargeFile) {
    return { shouldWarn: false, isHighRes: false, isLargeFile: false, message: '' };
  }
  const detail = isHighRes
    ? `${width}×${height} source (${formatBytesCompact(sizeBytes)})`
    : `${formatBytesCompact(sizeBytes)} source`;
  return {
    shouldWarn: true,
    isHighRes,
    isLargeFile,
    message: `${detail} detected — a 720p source uploads and exports noticeably faster.`,
  };
}

export function computeMultiClipRangeWindow(
  clips: ClipWindowDescriptor[],
  videoDurationSec: number,
  bufferSec = DEFAULT_TRIM_BUFFER_SEC,
  maxUploadBytes = MAX_UPLOAD_BYTES
): MultiClipRangeWindow | null {
  if (!Array.isArray(clips) || clips.length === 0) return null;
  const minStart = Math.min(...clips.map((c) => Math.max(0, c.startSec)));
  const maxEnd = Math.max(...clips.map((c) => Math.max(c.startSec + 0.5, c.endSec)));
  const win = computeTrimUploadWindow(minStart, maxEnd, videoDurationSec, bufferSec);
  const estimatedBytes = estimateTrimmedSegmentBytes(win.durationSec);
  return {
    startSec: win.startSec,
    endSec: win.endSec,
    durationSec: win.durationSec,
    clipIds: clips.map((c) => c.id),
    estimatedBytes,
    exceedsMaxUpload: estimatedBytes > maxUploadBytes,
  };
}

export function formatUploadProgressBytes(loadedBytes: number, totalBytes: number): string {
  const safeTotal = Math.max(0, Number.isFinite(totalBytes) ? totalBytes : 0);
  const safeLoaded = Math.max(0, Math.min(safeTotal || Number.MAX_SAFE_INTEGER, Number.isFinite(loadedBytes) ? loadedBytes : 0));
  if (safeTotal >= 1024 * 1024 * 1024) {
    return `${(safeLoaded / (1024 * 1024 * 1024)).toFixed(2)} / ${(safeTotal / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${(safeLoaded / (1024 * 1024)).toFixed(1)} / ${(safeTotal / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Formats selected clip positions (1-indexed) into a compact label such as "#1–#4" or "#1, #3, #5".
 */
export function formatSelectedClipIndicesLabel(
  selectedClipIds: string[],
  allClipIds: string[]
): string {
  const nums = allClipIds
    .map((id, idx) => (selectedClipIds.includes(id) ? idx + 1 : -1))
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  if (nums.length === 0) return 'none';
  if (nums.length === 1) return `#${nums[0]}`;

  const runs: string[] = [];
  let start = nums[0];
  let prev = nums[0];
  for (let i = 1; i <= nums.length; i++) {
    const cur = nums[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    runs.push(start === prev ? `#${start}` : `#${start}–#${prev}`);
    start = cur;
    prev = cur;
  }
  return runs.join(', ');
}

/**
 * Greedily splits clips chronologically into contiguous <=maxUploadBytes range batches.
 * Keeps every batch safe under the server upload ceiling (e.g. 2 GB).
 */
export function splitClipsIntoSizedBatches(
  clips: ClipWindowDescriptor[],
  videoDurationSec: number,
  bufferSec = DEFAULT_TRIM_BUFFER_SEC,
  maxUploadBytes = MAX_UPLOAD_BYTES
): MultiClipRangeWindow[] {
  if (!Array.isArray(clips) || clips.length === 0) return [];
  const sorted = [...clips].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const batches: MultiClipRangeWindow[] = [];
  let current: ClipWindowDescriptor[] = [];

  for (const clip of sorted) {
    if (current.length === 0) {
      current.push(clip);
      continue;
    }
    const candidate = [...current, clip];
    const candidateWindow = computeMultiClipRangeWindow(
      candidate,
      videoDurationSec,
      bufferSec,
      maxUploadBytes
    );
    if (candidateWindow && !candidateWindow.exceedsMaxUpload) {
      current = candidate;
    } else {
      const finalized = computeMultiClipRangeWindow(
        current,
        videoDurationSec,
        bufferSec,
        maxUploadBytes
      );
      if (finalized) batches.push(finalized);
      current = [clip];
    }
  }

  if (current.length > 0) {
    const finalized = computeMultiClipRangeWindow(
      current,
      videoDurationSec,
      bufferSec,
      maxUploadBytes
    );
    if (finalized) batches.push(finalized);
  }

  return batches;
}

export function extractFfmpegStderrSummary(stderr: string, maxChars = 260): string {
  const lines = String(stderr || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  const priorityLines = lines.filter((line) =>
    /(error|invalid|no such|failed|unable|could not|option .* not found|conversion failed|permission denied)/i.test(
      line
    )
  );
  const chosen = (priorityLines.length > 0 ? priorityLines : lines).slice(-2).join(' | ');
  if (chosen.length <= maxChars) return chosen;
  return `${chosen.slice(0, Math.max(24, maxChars - 1))}…`;
}

export function formatHttpExportFailureMessage(
  status: number,
  rawBodyText: string,
  statusText = ''
): string {
  const trimmed = String(rawBodyText || '').trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: string;
        stderr?: string;
        exitCode?: number;
        code?: string;
        sourceId?: string;
      };
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          return parsed.error.trim();
        }
        if (typeof parsed.exitCode === 'number') {
          const tail = typeof parsed.stderr === 'string' ? parsed.stderr.trim() : '';
          return `FFmpeg exited with code ${parsed.exitCode}${tail ? `: ${tail}` : ''}`;
        }
        if (parsed.code === 'SOURCE_CACHE_MISSING' && parsed.sourceId) {
          return `Cached sourceId "${parsed.sourceId}" is missing on disk`;
        }
      }
    } catch {
      // Plain text or HTML proxy error body
    }

    const stripped = trimmed
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped) {
      return stripped.length > 260 ? `${stripped.slice(0, 259)}…` : stripped;
    }
  }

  return status > 0
    ? `Download fetch failed (HTTP ${status}${statusText ? ` ${statusText}` : ''}).`
    : 'Download fetch failed due to a network error.';
}

export function isMissingCachedSourceError(status: number, rawBodyOrCode?: string): boolean {
  if (status === 404 || status === 410) return true;
  const text = String(rawBodyOrCode || '');
  return /SOURCE_CACHE_MISSING|TOKEN_MISSING|missing on disk|expired/i.test(text);
}



