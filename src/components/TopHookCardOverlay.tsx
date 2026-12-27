import type { FramingMode, HighlightColorKey, TopHookCard } from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import {
  formatHookCardDisplayText,
  hasRtlScript,
  isHookCardContentNonEmpty,
} from '../utils/hookCard.ts';
import { classifySmartTradingKeyword } from '../utils/subtitles.ts';

interface TopHookCardOverlayProps {
  card: TopHookCard;
  framingMode: FramingMode;
  highlightColor?: HighlightColorKey;
}

export function TopHookCardOverlay({
  card,
  framingMode,
  highlightColor = 'yellow',
}: TopHookCardOverlayProps) {
  if (!isHookCardContentNonEmpty(card)) return null;

  const isBlur = framingMode === 'blur';
  const preset = HIGHLIGHT_PRESETS[highlightColor] || HIGHLIGHT_PRESETS.yellow;
  const accentHex = preset.hex;
  const eyebrow = formatHookCardDisplayText(card.eyebrow);
  const headline = formatHookCardDisplayText(card.headline);
  const callout = formatHookCardDisplayText(card.callout);
  const bullets = (card.bullets || [])
    .map((b) => formatHookCardDisplayText(b))
    .filter(Boolean)
    .slice(0, 2);

  const headlineRtl = hasRtlScript(headline);
  const eyebrowRtl = hasRtlScript(eyebrow);
  const calloutRtl = hasRtlScript(callout);

  const showAlertRed = card.badge === 'alert_red';
  const showDotAmber = card.badge === 'dot_amber';
  const showDotTeal = card.badge === 'dot_teal';

  // Mirror exact FFmpeg vertical coordinates (1080×1920):
  // blur: cardY=268 (13.95%) above centered 16:9 video (656..1264 = 34.2%..65.8%)
  // crop/smart_track: cardY=148 (7.7%) near top safe zone leaving face clear
  const topClass = isBlur ? 'top-[13.8%] inset-x-[4.8%]' : 'top-[7.7%] inset-x-[6.5%]';
  const paddingClass = isBlur
    ? 'px-3.5 pt-4 pb-4'
    : 'px-3 pt-3.5 pb-3.5';

  const headlineLen = headline.length;
  const headlineSizeClass =
    headlineLen > 42
      ? 'text-[10.5px]'
      : headlineLen > 30
        ? 'text-[11.5px]'
        : 'text-[13px]';

  return (
    <div
      data-testid="top-hook-card-overlay"
      className={`pointer-events-none absolute z-20 ${topClass}`}
    >
      {/* Subtle ambient glow behind top eyebrow pill */}
      {eyebrow && (
        <div
          aria-hidden="true"
          className="absolute -top-2 left-1/2 h-5 w-3/4 -translate-x-1/2 rounded-full bg-slate-400/20 blur-md"
        />
      )}

      {/* Main translucent dark slate glass card with faint grid texture */}
      <div
        className={`relative rounded-[10px] border shadow-[0_10px_28px_rgba(0,0,0,0.55)] backdrop-blur-[6px] ${paddingClass}`}
        style={{
          backgroundColor: `${preset.surfaceHex}D6`,
          borderColor: `${preset.borderHex}48`,
          backgroundImage:
            'linear-gradient(to right, rgba(203,213,225,0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(203,213,225,0.055) 1px, transparent 1px)',
          backgroundSize: '18px 18px',
        }}
      >
        {/* Top centered overlapping eyebrow pill */}
        {eyebrow && (
          <div
            dir={eyebrowRtl ? 'rtl' : 'ltr'}
            className="absolute -top-[9px] left-1/2 max-w-[90%] -translate-x-1/2 truncate rounded-full border px-2.5 py-[2px] text-[7.5px] font-bold uppercase tracking-[0.09em] text-slate-100/95 shadow-sm"
            style={{
              backgroundColor: `${preset.surfaceHex}F2`,
              borderColor: `${preset.borderHex}55`,
            }}
          >
            {eyebrow}
          </div>
        )}

        {/* Bold headline + optional crisp vector badge (no emoji font dependency) */}
        {headline && (
          <div
            dir={headlineRtl ? 'rtl' : 'ltr'}
            className="flex items-center justify-center gap-1.5 text-center"
          >
            <span
              className={`${headlineSizeClass} font-extrabold uppercase leading-[1.18] tracking-[0.01em] text-white`}
              style={{ textShadow: '0 1px 2px rgba(0,0,0,0.75)' }}
            >
              {headline}
            </span>
            {showAlertRed && (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5 shrink-0 drop-shadow-[0_0_5px_rgba(239,68,68,0.55)]"
              >
                <polygon
                  points="7,1 17,1 23,7 23,17 17,23 7,23 1,17 1,7"
                  fill="#E62828"
                  stroke="#FF6B6B"
                  strokeWidth="1.4"
                />
              </svg>
            )}
            {showDotAmber && (
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white/25"
                style={{ backgroundColor: accentHex }}
              />
            )}
            {showDotTeal && (
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#14B8A6] ring-2 ring-teal-300/35"
              />
            )}
          </div>
        )}

        {/* 1-2 short scannable takeaway bullets */}
        {bullets.length > 0 && (
          <ul className="mt-2 space-y-1">
            {bullets.map((line, idx) => {
              const rtl = hasRtlScript(line);
              return (
                <li
                  key={`${idx}_${line.slice(0, 12)}`}
                  dir={rtl ? 'rtl' : 'ltr'}
                  className={`flex items-start gap-1 text-[8px] font-semibold uppercase leading-[1.28] tracking-[0.02em] text-slate-100/90 ${
                    rtl ? 'text-right' : 'text-left'
                  }`}
                >
                  <span aria-hidden="true" className="shrink-0 text-slate-300">
                    •
                  </span>
                  <span className="min-w-0 break-words">{line}</span>
                </li>
              );
            })}
          </ul>
        )}

        {/* Bottom centered overlapping callout pill */}
        {callout && (
          <div
            dir={calloutRtl ? 'rtl' : 'ltr'}
            className="absolute -bottom-[9px] left-1/2 max-w-[92%] -translate-x-1/2 truncate rounded-full border px-2.5 py-[2px] text-[7.5px] font-bold uppercase tracking-[0.04em] text-slate-100 shadow-sm"
            style={{
              backgroundColor: `${preset.surfaceHex}F2`,
              borderColor: `${preset.borderHex}55`,
            }}
          >
            {callout}
          </div>
        )}
      </div>
    </div>
  );
}

function VectorBadgeIcon({
  badge,
  accentHex,
  sizeClass = 'h-3 w-3',
}: {
  badge?: TopHookCard['badge'];
  accentHex: string;
  sizeClass?: string;
}) {
  if (!badge || badge === 'none') return null;
  if (badge === 'alert_red') {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={`${sizeClass} shrink-0 drop-shadow-[0_0_4px_rgba(239,68,68,0.55)]`}
      >
        <polygon
          points="7,1 17,1 23,7 23,17 17,23 7,23 1,17 1,7"
          fill="#E62828"
          stroke="#FF6B6B"
          strokeWidth="1.5"
        />
      </svg>
    );
  }
  if (badge === 'dot_teal') {
    return (
      <span
        aria-hidden="true"
        className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#14B8A6] ring-2 ring-white/40"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white/40"
      style={{ backgroundColor: accentHex }}
    />
  );
}

interface SplitHookBannerOverlayProps {
  text: string;
  highlightColor?: HighlightColorKey;
  badge?: TopHookCard['badge'];
}

export function SplitHookBannerOverlay({
  text,
  highlightColor = 'yellow',
  badge = 'dot_amber',
}: SplitHookBannerOverlayProps) {
  const display = formatHookCardDisplayText(text);
  if (!display) return null;
  const preset = HIGHLIGHT_PRESETS[highlightColor] || HIGHLIGHT_PRESETS.yellow;
  const isRtl = hasRtlScript(display);

  return (
    <div
      data-testid="split-hook-banner-overlay"
      className="pointer-events-none absolute inset-x-0 top-0 z-20"
    >
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="flex min-h-[42px] items-center justify-center gap-1.5 px-3 py-2 text-center shadow-lg backdrop-blur-[4px]"
        style={{
          backgroundColor: `${preset.surfaceHex}E6`,
          borderBottom: `2px solid ${preset.hex}`,
        }}
      >
        <span
          className="line-clamp-2 text-[12.5px] font-extrabold uppercase leading-[1.15] tracking-[0.02em]"
          style={{
            color: preset.bannerTextHex,
            textShadow: '0 1px 2px rgba(0,0,0,0.9)',
          }}
        >
          {display}
        </span>
        <VectorBadgeIcon badge={badge} accentHex={preset.hex} sizeClass="h-3.5 w-3.5" />
      </div>
    </div>
  );
}

interface PillCaptionOverlayProps {
  position: 'center' | 'lower';
  safeMarginPct?: number;
  staticText?: string;
  words?: Array<{ word: string; startSec: number; endSec: number }>;
  activeWordIdx?: number;
  highlightWords?: boolean;
  highlightColor?: HighlightColorKey;
  badge?: TopHookCard['badge'];
  smartKeywordsEnabled?: boolean;
  smartEmojiEnabled?: boolean;
}

export function PillCaptionOverlay({
  position,
  safeMarginPct = 14.5,
  staticText = '',
  words = [],
  activeWordIdx = -1,
  highlightWords = true,
  highlightColor = 'yellow',
  badge = 'dot_amber',
  smartKeywordsEnabled = true,
  smartEmojiEnabled = false,
}: PillCaptionOverlayProps) {
  const preset = HIGHLIGHT_PRESETS[highlightColor] || HIGHLIGHT_PRESETS.yellow;
  const accentHex = preset.hex;
  const trimmedStatic = staticText.trim();
  const hasWords = words.length > 0;
  if (!trimmedStatic && !hasWords) return null;

  const posStyle =
    position === 'center'
      ? { top: '50%', transform: 'translate(-50%, -50%)' }
      : { bottom: `calc(${safeMarginPct}% + 10px)`, transform: 'translateX(-50%)' };

  const dirText = trimmedStatic || words.map((w) => w.word).join(' ');
  const isRtl = hasRtlScript(dirText);

  return (
    <div
      data-testid="pill-caption-overlay"
      className="pointer-events-none absolute left-1/2 z-30 max-w-[92%]"
      style={posStyle}
    >
      <div
        dir={isRtl ? 'rtl' : 'ltr'}
        className="flex items-center justify-center gap-1.5 rounded-full border-[2px] px-3.5 py-1.5 text-center shadow-[0_4px_14px_rgba(0,0,0,0.85),0_0_0_2px_rgba(0,0,0,0.55)]"
        style={{
          backgroundColor: `${preset.surfaceHex}F2`,
          borderColor: preset.borderHex,
        }}
      >
        {trimmedStatic ? (
          <>
            <span className="truncate text-[11.5px] font-extrabold uppercase leading-none tracking-[0.03em] text-white">
              {formatHookCardDisplayText(trimmedStatic)}
            </span>
            <VectorBadgeIcon badge={badge} accentHex={accentHex} sizeClass="h-3 w-3" />
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5">
            {words.map((w, idx) => {
              const isActive = highlightWords && idx === activeWordIdx;
              const kw = smartKeywordsEnabled ? classifySmartTradingKeyword(w.word) : null;
              const wordColor = isActive
                ? accentHex
                : kw
                  ? kw.tone === 'profit'
                    ? '#4ADE80'
                    : kw.tone === 'risk'
                      ? '#F87171'
                      : kw.tone === 'level'
                        ? preset.secondaryHex
                        : '#FDE047'
                  : '#FFFFFF';
              return (
                <span
                  key={`${w.word}_${idx}_${isActive ? 'on' : 'off'}`}
                  className={`text-[11.5px] font-extrabold uppercase leading-[1.15] tracking-[0.02em] ${
                    isActive ? 'animate-word-pop' : ''
                  }`}
                  style={{ color: wordColor }}
                >
                  {w.word}
                  {smartEmojiEnabled && kw?.previewEmoji ? ` ${kw.previewEmoji}` : ''}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
