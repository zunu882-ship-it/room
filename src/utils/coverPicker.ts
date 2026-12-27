import type {
  FramingMode,
  HighlightColorKey,
  SplitLayoutConfig,
  TradeHudConfig,
  ViralClip,
} from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import { computeSplitCropRect, sanitizeDownloadFilename, sanitizeSplitLayout } from './exportHelpers.ts';
import { triggerBlobDownload } from './exportClient.ts';
import {
  formatHookCardDisplayText,
  getSplitHookBannerText,
  getSuggestedPillHookFromScript,
  sanitizeTradeHud,
} from './hookCard.ts';

export interface CoverCandidate {
  id: string;
  label: string;
  timestampSec: number;
  dataUrl: string;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const cr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
  ctx.lineTo(x + cr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
  ctx.lineTo(x, y + cr);
  ctx.quadraticCurveTo(x, y, x + cr, y);
  ctx.closePath();
}

function drawSimulatedFrame(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  presetHex: string,
  surfaceHex: string,
  framingMode: FramingMode,
  variantIdx: number
): void {
  ctx.fillStyle = '#090C11';
  ctx.fillRect(0, 0, W, H);

  if (framingMode === 'split_50_50') {
    const speakerGrad = ctx.createLinearGradient(0, 0, W, 960);
    speakerGrad.addColorStop(0, '#1B222C');
    speakerGrad.addColorStop(1, '#0D1117');
    ctx.fillStyle = speakerGrad;
    ctx.fillRect(0, 0, W, 960);

    // Subtle studio silhouette
    ctx.fillStyle = surfaceHex;
    ctx.beginPath();
    ctx.arc(W / 2, 430, 145, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.arc(W / 2, 400, 108, 0, Math.PI * 2);
    ctx.fill();

    // Bottom dark chart grid
    ctx.fillStyle = '#0B1016';
    ctx.fillRect(0, 960, W, 960);
  }

  // Stylized chart candles across lower area
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 2;
  for (let gx = 80; gx < W; gx += 120) {
    ctx.beginPath();
    ctx.moveTo(gx, 980);
    ctx.lineTo(gx, 1860);
    ctx.stroke();
  }
  for (let gy = 1040; gy < 1840; gy += 120) {
    ctx.beginPath();
    ctx.moveTo(40, gy);
    ctx.lineTo(W - 40, gy);
    ctx.stroke();
  }

  const bars = 18;
  const stepX = (W - 140) / bars;
  let yCursor = 1520 - variantIdx * 45;
  for (let i = 0; i < bars; i++) {
    const bull = (i + variantIdx) % 3 !== 1;
    const h = 42 + ((i * 37) % 110);
    yCursor += bull ? -24 : 26;
    yCursor = Math.max(1080, Math.min(1680, yCursor));
    const bx = 70 + i * stepX;
    ctx.strokeStyle = bull ? '#22C55E' : '#EF4444';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(bx + 14, yCursor - 24);
    ctx.lineTo(bx + 14, yCursor + h + 24);
    ctx.stroke();
    ctx.fillStyle = bull ? '#22C55E' : '#EF4444';
    ctx.fillRect(bx, yCursor, 28, h);
  }

  // Subtle accent glow
  const glow = ctx.createRadialGradient(W * 0.5, 320, 40, W * 0.5, 320, 480);
  glow.addColorStop(0, `${presetHex}22`);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
}

function seekVideoOnce(video: HTMLVideoElement, timeSec: number, timeoutMs = 1800): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', onSeeked);
      clearTimeout(timer);
      resolve();
    };
    const onSeeked = () => finish();
    const timer = window.setTimeout(finish, timeoutMs);
    video.addEventListener('seeked', onSeeked);
    try {
      const clamped = Math.max(0, Math.min(Math.max(0.1, (video.duration || 60) - 0.1), timeSec));
      video.currentTime = clamped;
    } catch {
      finish();
    }
  });
}

/**
 * Extracts 3 high-resolution 1080x1920 candidate cover frames matching active framing,
 * Split 50/50 crop rectangles, top banner/hook card, pill hook, Trade HUD, and brand theme.
 */
export async function extractCoverCandidatesFromVideo(params: {
  clip: ViralClip;
  videoUrl?: string | null;
  sourceOffsetSec?: number;
  framingMode: FramingMode;
  highlightColor: HighlightColorKey;
  splitLayout: SplitLayoutConfig;
  topHookCardEnabled: boolean;
  pillCaptionsEnabled: boolean;
  tradeHud?: TradeHudConfig;
}): Promise<CoverCandidate[]> {
  const W = 1080;
  const H = 1920;
  const clip = params.clip;
  const preset = HIGHLIGHT_PRESETS[params.highlightColor] || HIGHLIGHT_PRESETS.yellow;
  const layout = sanitizeSplitLayout(params.splitLayout);
  const hud = sanitizeTradeHud(params.tradeHud || clip.tradeHud);
  const clipDur = Math.max(1, clip.endSec - clip.startSec);
  const offsetSec = Number.isFinite(params.sourceOffsetSec) ? (params.sourceOffsetSec as number) : 0;

  const beatSpecs = [
    { id: 'hook', label: 'Hook Moment', relSec: Math.min(clipDur * 0.2, 1.2) },
    { id: 'speaker', label: 'Speaker Focus', relSec: clipDur * 0.48 },
    { id: 'outcome', label: 'Chart & Outcome', relSec: clipDur * 0.82 },
  ];

  let videoEl: HTMLVideoElement | null = null;
  if (params.videoUrl && typeof document !== 'undefined') {
    videoEl = document.createElement('video');
    videoEl.crossOrigin = 'anonymous';
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    videoEl.src = params.videoUrl;
    await new Promise<void>((resolve) => {
      const done = () => {
        videoEl?.removeEventListener('loadeddata', done);
        videoEl?.removeEventListener('error', done);
        resolve();
      };
      const t = window.setTimeout(done, 2500);
      videoEl!.addEventListener('loadeddata', () => {
        window.clearTimeout(t);
        done();
      });
      videoEl!.addEventListener('error', () => {
        window.clearTimeout(t);
        videoEl = null;
        done();
      });
    });
  }

  const results: CoverCandidate[] = [];
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return results;

  try {
    for (let idx = 0; idx < beatSpecs.length; idx++) {
      const beat = beatSpecs[idx];
      const absTargetSec = Math.max(0, clip.startSec - offsetSec + beat.relSec);

      let drewRealFrame = false;
      if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        await seekVideoOnce(videoEl, absTargetSec);
        const vw = videoEl.videoWidth;
        const vh = videoEl.videoHeight;

        if (params.framingMode === 'split_50_50') {
          const topRect = computeSplitCropRect(vw, vh, 'top', layout);
          const botRect = computeSplitCropRect(vw, vh, 'bottom', layout);
          ctx.fillStyle = '#090C11';
          ctx.fillRect(0, 0, W, H);
          ctx.drawImage(videoEl, topRect.x, topRect.y, topRect.w, topRect.h, 0, 0, W, 960);
          ctx.drawImage(videoEl, botRect.x, botRect.y, botRect.w, botRect.h, 0, 960, W, 960);
          drewRealFrame = true;
        } else if (params.framingMode === 'crop' || params.framingMode === 'smart_track') {
          const targetAr = W / H;
          const srcAr = vw / vh;
          let sw = vw;
          let sh = vh;
          let sx = 0;
          let sy = 0;
          if (srcAr > targetAr) {
            sw = vh * targetAr;
            sx = (vw - sw) / 2;
          } else {
            sh = vw / targetAr;
            sy = (vh - sh) / 2;
          }
          ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, W, H);
          drewRealFrame = true;
        } else {
          // Blur-fill style cover
          ctx.save();
          ctx.filter = 'blur(26px) brightness(0.65)';
          const bgAr = vw / vh;
          const bgW = bgAr > W / H ? H * bgAr : W;
          const bgH = bgAr > W / H ? H : W / bgAr;
          ctx.drawImage(videoEl, (W - bgW) / 2, (H - bgH) / 2, bgW, bgH);
          ctx.restore();

          const fgScale = Math.min(W / vw, H / vh);
          const fw = vw * fgScale;
          const fh = vh * fgScale;
          ctx.drawImage(videoEl, (W - fw) / 2, (H - fh) / 2, fw, fh);
          drewRealFrame = true;
        }
      }

      if (!drewRealFrame) {
        drawSimulatedFrame(ctx, W, H, preset.hex, preset.surfaceHex, params.framingMode, idx);
      }

      // Split divider line
      if (params.framingMode === 'split_50_50' && layout.showDivider) {
        ctx.fillStyle = preset.dividerHex;
        ctx.fillRect(0, 957, W, 6);
      }

      // Top Hook Banner (split_50_50) or Hook Headline Pill
      const bannerActive = (clip.hookCard?.enabled ?? params.topHookCardEnabled);
      if (bannerActive) {
        const bannerText = formatHookCardDisplayText(
          params.framingMode === 'split_50_50'
            ? getSplitHookBannerText(clip)
            : clip.hookCard?.headline || clip.hookLine || clip.title
        );
        if (bannerText) {
          ctx.fillStyle = `${preset.surfaceHex}EC`;
          ctx.fillRect(0, 0, W, 148);
          ctx.fillStyle = preset.hex;
          ctx.fillRect(0, 142, W, 6);

          ctx.fillStyle = preset.bannerTextHex;
          ctx.font = '800 40px "Inter", "Noto Sans", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(bannerText.slice(0, 44), W / 2, 74, W - 96);
        }
      }

      // Pill Hook Overlay
      const pillActive = clip.pillCaptionsEnabled ?? params.pillCaptionsEnabled;
      const pillText = formatHookCardDisplayText(getSuggestedPillHookFromScript(clip));
      if (pillActive && pillText) {
        const pillY = params.framingMode === 'split_50_50' ? 960 : 1480;
        const pillW = Math.min(920, Math.max(440, pillText.length * 24 + 90));
        const pillH = 74;
        const pillX = (W - pillW) / 2;

        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = 18;
        ctx.fillStyle = preset.surfaceHex;
        drawRoundedRectPath(ctx, pillX, pillY - pillH / 2, pillW, pillH, pillH / 2);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = preset.borderHex;
        ctx.lineWidth = 4;
        drawRoundedRectPath(ctx, pillX, pillY - pillH / 2, pillW, pillH, pillH / 2);
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 34px "Inter", "Noto Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText.slice(0, 40), W / 2, pillY, pillW - 56);
      }

      // Trade Outcome Mini-HUD
      if (hud.enabled) {
        const hudW = 470;
        const hudH = 80;
        const pos = hud.position || 'bottom_left';
        const isRight = pos === 'top_right' || pos === 'bottom_right';
        const isTop = pos === 'top_left' || pos === 'top_right';
        const hx = isRight ? W - hudW - 120 : 38;
        const hy = isTop
          ? params.framingMode === 'split_50_50'
            ? 1020
            : 1260
          : 1510;

        ctx.fillStyle = `${preset.surfaceHex}F0`;
        drawRoundedRectPath(ctx, hx, hy, hudW, hudH, 16);
        ctx.fill();
        ctx.strokeStyle = preset.borderHex;
        ctx.lineWidth = 2.5;
        drawRoundedRectPath(ctx, hx, hy, hudW, hudH, 16);
        ctx.stroke();

        ctx.fillStyle = preset.hex;
        drawRoundedRectPath(ctx, hx + 12, hy + 16, 7, hudH - 32, 3.5);
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 28px "Inter", "Noto Sans", sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(hud.pair, hx + 32, hy + hudH / 2);

        const isShort = hud.direction === 'SHORT';
        ctx.fillStyle = isShort ? '#EF4444' : '#22C55E';
        drawRoundedRectPath(ctx, hx + 188, hy + 20, 96, 40, 10);
        ctx.fill();
        ctx.fillStyle = '#0B0D10';
        ctx.font = '900 21px "Inter", "Noto Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(hud.direction, hx + 236, hy + hudH / 2 + 1);

        ctx.fillStyle = preset.hex;
        ctx.font = '800 26px "Inter", "Noto Sans", sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(hud.outcome, hx + hudW - 22, hy + hudH / 2 + 1);
      }

      results.push({
        id: beat.id,
        label: beat.label,
        timestampSec: Number(beat.relSec.toFixed(1)),
        dataUrl: canvas.toDataURL('image/png'),
      });
    }
  } finally {
    if (videoEl) {
      videoEl.src = '';
    }
  }

  return results;
}

export async function downloadCoverDataUrl(
  dataUrl: string,
  title: string,
  format: 'png' | 'jpg'
): Promise<void> {
  const safeBase = sanitizeDownloadFilename(title || 'clipforge_cover');
  const filename = `${safeBase}_cover.${format}`;
  const img = new Image();
  img.src = dataUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Could not decode cover image'));
  });
  const c = document.createElement('canvas');
  c.width = img.naturalWidth || 1080;
  c.height = img.naturalHeight || 1920;
  const ctx = c.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(img, 0, 0);
  const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
  const blob = await new Promise<Blob | null>((resolve) =>
    c.toBlob((b) => resolve(b), mime, format === 'jpg' ? 0.92 : undefined)
  );
  if (blob) {
    triggerBlobDownload(blob, filename);
  }
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function playCompletionChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [587.33, 880]; // D5 -> A5 crisp chime
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.11;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.09, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.25);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 650);
  } catch {
    // Ignore autoplay / audio policy restrictions cleanly
  }
}

export function notifyQueueFinished(params: { completedCount: number; failedCount: number }): void {
  playCompletionChime();
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const title =
      params.failedCount > 0
        ? `ClipForge Queue: ${params.completedCount} exported, ${params.failedCount} failed`
        : `ClipForge Queue Complete (${params.completedCount} Reel${params.completedCount === 1 ? '' : 's'})`;
    const body =
      params.failedCount > 0
        ? 'Check the Render Queue drawer for details.'
        : 'All queued 9:16 exports have finished rendering.';
    new Notification(title, { body });
  } catch {
    // Ignore Notification constructor errors in restricted iframes
  }
}
