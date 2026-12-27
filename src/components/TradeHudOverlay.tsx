import type { FramingMode, HighlightColorKey, TradeHudConfig } from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import { sanitizeTradeHud } from '../utils/hookCard.ts';

interface TradeHudOverlayProps {
  hud?: TradeHudConfig;
  framingMode: FramingMode;
  highlightColor?: HighlightColorKey;
  safeMarginPct?: number;
}

export function TradeHudOverlay({
  hud: rawHud,
  framingMode,
  highlightColor = 'yellow',
  safeMarginPct = 14.5,
}: TradeHudOverlayProps) {
  const hud = sanitizeTradeHud(rawHud);
  if (!hud.enabled) return null;

  const preset = HIGHLIGHT_PRESETS[highlightColor] || HIGHLIGHT_PRESETS.yellow;
  const pos = hud.position || 'bottom_left';
  const isTop = pos === 'top_left' || pos === 'top_right';
  const isRight = pos === 'top_right' || pos === 'bottom_right';
  const isShort = hud.direction === 'SHORT';
  const isLoss = /\b(SL|LOSS|RED|-)\b/i.test(hud.outcome);

  const horizStyle = isRight ? { right: '13%' } : { left: '3.4%' };
  const vertStyle = isTop
    ? { top: framingMode === 'split_50_50' ? '52.8%' : '66.5%' }
    : { bottom: `calc(${safeMarginPct}% + 56px)` };

  return (
    <div
      data-testid="trade-hud-overlay"
      className="pointer-events-none absolute z-30 flex items-center gap-1.5 rounded-lg border px-2 py-1 shadow-[0_6px_18px_rgba(0,0,0,0.65)] backdrop-blur-sm"
      style={{
        ...horizStyle,
        ...vertStyle,
        backgroundColor: `${preset.surfaceHex}EE`,
        borderColor: `${preset.borderHex}B0`,
      }}
    >
      <span
        aria-hidden="true"
        className="h-3.5 w-1 rounded-full shrink-0"
        style={{ backgroundColor: preset.hex }}
      />
      <span className="font-mono text-[10px] font-extrabold tracking-wide text-white">
        {hud.pair}
      </span>
      <span
        className={`rounded px-1 py-[1px] font-mono text-[8.5px] font-black leading-none text-[#0B0D10] ${
          isShort ? 'bg-[#EF4444]' : 'bg-[#22C55E]'
        }`}
      >
        {hud.direction}
      </span>
      <span
        className="font-mono text-[10px] font-extrabold tabular-nums"
        style={{ color: isLoss ? '#FCA5A5' : preset.hex }}
      >
        {hud.outcome}
      </span>
    </div>
  );
}
