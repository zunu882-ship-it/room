import type { SafeZonePlatform } from '../types.ts';

interface SafeZoneHairlinesProps {
  visible: boolean;
  platform: SafeZonePlatform;
  bottomMarginPct: number;
  safeMarginPx: number;
}

const PLATFORM_LABELS: Record<SafeZonePlatform, string> = {
  all: 'All (Reels/Shorts/TikTok)',
  reels: 'IG Reels',
  shorts: 'YT Shorts',
  tiktok: 'TikTok',
};

export function SafeZoneHairlines({
  visible,
  platform,
  bottomMarginPct,
  safeMarginPx,
}: SafeZoneHairlinesProps) {
  if (!visible) return null;

  const topHookPct = platform === 'tiktok' ? 9.8 : platform === 'shorts' ? 8.2 : 9.0;
  const label = PLATFORM_LABELS[platform] || PLATFORM_LABELS.all;

  return (
    <div
      data-testid="safe-zone-hairlines"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-20"
    >
      {/* Top header / hook clearance hairline */}
      <div
        className="absolute inset-x-0 border-t border-dashed border-sky-300/55"
        style={{ top: `${topHookPct}%` }}
      >
        <span className="absolute left-3 top-1 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[8px] text-sky-200/85 tabular-nums">
          Top safe · {label}
        </span>
      </div>

      {/* Right vertical social-action icon rail (~12% margin) */}
      <div className="absolute bottom-[17%] right-[2%] top-[44%] flex w-[10.5%] flex-col items-center justify-end gap-2.5 rounded-md border border-dashed border-white/25 bg-white/[0.02] py-2">
        <span className="h-3.5 w-3.5 rounded-full border border-white/35" />
        <span className="h-3.5 w-3.5 rounded-full border border-white/35" />
        <span className="h-3.5 w-3.5 rounded-full border border-white/35" />
        <span className="font-mono text-[7px] uppercase tracking-wider text-white/55">UI</span>
      </div>

      {/* Bottom caption / HUD clearance hairline */}
      <div
        data-testid="safe-zone-guide-line"
        className="absolute inset-x-0 border-t border-dashed border-[#FACC15]/80"
        style={{ bottom: `${bottomMarginPct}%` }}
      >
        <span className="absolute -top-4 left-3 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[8.5px] text-[#FACC15]/90 tabular-nums">
          Safe line · {safeMarginPx}px ({platform.toUpperCase()})
        </span>
      </div>
    </div>
  );
}
