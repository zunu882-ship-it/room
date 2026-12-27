import { useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Palette,
  Sparkles,
  Volume2,
  Wand2,
  Zap,
} from 'lucide-react';
import type {
  ExportProfile,
  HighlightColorKey,
  HookVariation,
  StudioConfig,
  TradeDirection,
  TradeHudConfig,
  TradeHudPosition,
  ViralClip,
} from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import type { CoverCandidate } from '../utils/coverPicker.ts';
import { sanitizeTradeHud } from '../utils/hookCard.ts';

export type EnhancementTab = 'quality' | 'theme' | 'ai' | 'cover';

interface ReelEnhancementsPanelProps {
  clip: ViralClip;
  config: StudioConfig;
  onConfigChange: (next: StudioConfig) => void;
  onToggleAutoZoom: (enabled: boolean) => void;
  onGenerateAutoZoom: () => void;
  onUpdateTradeHud: (next: TradeHudConfig) => void;
  onAutoDetectTradeHud: () => void;
  onGenerateHookAb: () => Promise<void> | void;
  onApplyHookVariation: (variation: HookVariation) => void;
  generatingHooks: boolean;
  onGenerateCaptionPack: () => Promise<void> | void;
  generatingPack: boolean;
  coverCandidates: CoverCandidate[];
  selectedCoverId: string;
  onSelectCoverId: (id: string) => void;
  onExtractCovers: () => Promise<void> | void;
  extractingCovers: boolean;
  onDownloadCover: (format: 'png' | 'jpg') => Promise<void> | void;
}

const HUD_POSITIONS: Array<{ value: TradeHudPosition; label: string }> = [
  { value: 'bottom_left', label: 'Bottom L' },
  { value: 'bottom_right', label: 'Bottom R' },
  { value: 'top_left', label: 'Top L' },
  { value: 'top_right', label: 'Top R' },
];

export function ReelEnhancementsPanel({
  clip,
  config,
  onConfigChange,
  onToggleAutoZoom,
  onGenerateAutoZoom,
  onUpdateTradeHud,
  onAutoDetectTradeHud,
  onGenerateHookAb,
  onApplyHookVariation,
  generatingHooks,
  onGenerateCaptionPack,
  generatingPack,
  coverCandidates,
  selectedCoverId,
  onSelectCoverId,
  onExtractCovers,
  extractingCovers,
  onDownloadCover,
}: ReelEnhancementsPanelProps) {
  const [activeTab, setActiveTab] = useState<EnhancementTab>('quality');
  const [copiedKey, setCopiedKey] = useState<string>('');

  const exportProfile: ExportProfile = config.exportProfile === 'draft' ? 'draft' : 'final';
  const audioPolishOn = Boolean(config.audioPolishEnabled);
  const smartKeywordsOn = config.smartKeywordsEnabled !== false;
  const smartEmojiOn = Boolean(config.smartEmojiEnabled);
  const autoZoomOn = Boolean(clip.autoZoomEnabled);
  const hud = sanitizeTradeHud(clip.tradeHud);
  const hookVars = clip.hookVariations || [];
  const pack = clip.captionPack;

  const copyText = async (key: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? '' : prev));
      }, 1800);
    } catch {
      // ignore clipboard permission blocks
    }
  };

  return (
    <div
      data-testid="reel-enhancements-panel"
      className="mt-4 rounded-lg border border-[#222730] bg-[#0B0D10] p-3 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[#F1F3F5]">Pro Reel Upgrades</span>
        <span className="font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
          {exportProfile === 'draft' ? '720p Draft' : '1080p Final'}
          {audioPolishOn ? ' · Polish' : ''}
          {autoZoomOn ? ' · Zoom' : ''}
        </span>
      </div>

      {/* 4 compact tabs */}
      <div className="grid grid-cols-4 gap-1 rounded-md bg-[#13161C] p-0.5">
        {(
          [
            ['quality', 'Quality'],
            ['theme', 'Theme'],
            ['ai', 'Hooks/Pack'],
            ['cover', 'Cover'],
          ] as Array<[EnhancementTab, string]>
        ).map(([tabKey, label]) => {
          const active = activeTab === tabKey;
          return (
            <button
              key={tabKey}
              type="button"
              data-testid={`enhance-tab-${tabKey}`}
              onClick={() => setActiveTab(tabKey)}
              className={`rounded px-1.5 py-1 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-[#1A1E26] text-[#FACC15]'
                  : 'text-[#8B94A5] hover:text-[#F1F3F5]'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Quality, Audio Polish, Auto-Zoom & Smart Keywords */}
      {activeTab === 'quality' && (
        <div className="space-y-2.5">
          {/* Export Profile: Draft 720p vs Final 1080p */}
          <div>
            <div className="mb-1 flex items-center justify-between text-[10.5px] text-[#CBD5E1]">
              <span className="font-medium">Export Profile</span>
              <span className="font-mono text-[9.5px] text-[#8B94A5]">
                {exportProfile === 'draft' ? 'Ultrafast CRF 28' : 'Superfast CRF 23'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  ['final', 'Final HD (1080×1920)'],
                  ['draft', 'Draft Fast (720×1280)'],
                ] as Array<[ExportProfile, string]>
              ).map(([prof, label]) => {
                const active = exportProfile === prof;
                return (
                  <button
                    key={prof}
                    type="button"
                    data-testid={`profile-${prof}-btn`}
                    onClick={() => onConfigChange({ ...config, exportProfile: prof })}
                    className={`rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-[#FACC15]/70 bg-[#FACC15]/12 text-[#FACC15]'
                        : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Audio Polish & Dynamic Auto-Zoom */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="audio-polish-toggle"
              aria-pressed={audioPolishOn}
              onClick={() => onConfigChange({ ...config, audioPolishEnabled: !audioPolishOn })}
              className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                audioPolishOn
                  ? 'border-[#FACC15]/70 bg-[#FACC15]/12 text-[#FACC15]'
                  : 'border-[#222730] bg-[#13161C] text-[#CBD5E1] hover:text-[#F1F3F5]'
              }`}
              title="Trim dead pauses via silenceremove and balance loudness with loudnorm (-14 LUFS)"
            >
              <Volume2 className="h-3 w-3 shrink-0" />
              Audio Polish: {audioPolishOn ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              data-testid="auto-zoom-toggle"
              aria-pressed={autoZoomOn}
              onClick={() => onToggleAutoZoom(!autoZoomOn)}
              className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                autoZoomOn
                  ? 'border-[#FACC15]/70 bg-[#FACC15]/12 text-[#FACC15]'
                  : 'border-[#222730] bg-[#13161C] text-[#CBD5E1] hover:text-[#F1F3F5]'
              }`}
              title="Dynamic zoom keyframes on chart candles and speaker emphasis moments"
            >
              <Zap className="h-3 w-3 shrink-0" />
              Auto-Zoom: {autoZoomOn ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5">
            <span className="font-mono text-[10px] text-[#8B94A5] tabular-nums">
              Keyframes: {clip.faceTrack?.length || 0} face · {clip.chartTrack?.length || 0} chart
            </span>
            <button
              type="button"
              data-testid="generate-auto-zoom-btn"
              onClick={onGenerateAutoZoom}
              className="inline-flex items-center gap-1 rounded border border-[#FACC15]/50 bg-[#0B0D10] px-2 py-0.5 text-[10px] font-semibold text-[#FACC15] hover:bg-[#1A1E26] cursor-pointer"
            >
              <Wand2 className="h-2.5 w-2.5" />
              {clip.chartTrack?.length ? 'Regen Zoom' : 'Gen Zoom Beats'}
            </button>
          </div>

          {/* Smart Keywords & Preview Emojis */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="smart-keywords-toggle"
              aria-pressed={smartKeywordsOn}
              onClick={() => onConfigChange({ ...config, smartKeywordsEnabled: !smartKeywordsOn })}
              className={`rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                smartKeywordsOn
                  ? 'border-[#22C55E]/60 bg-[#22C55E]/10 text-[#86EFAC]'
                  : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
              }`}
              title="Color-pop TP, SL, Profit, Loss, Entry, Liquidity & R:R numbers in captions and ASS"
            >
              Smart Keywords: {smartKeywordsOn ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              data-testid="smart-emoji-toggle"
              aria-pressed={smartEmojiOn}
              disabled={!smartKeywordsOn}
              onClick={() => onConfigChange({ ...config, smartEmojiEnabled: !smartEmojiOn })}
              className={`rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                smartEmojiOn && smartKeywordsOn
                  ? 'border-[#FACC15]/60 bg-[#FACC15]/10 text-[#FACC15]'
                  : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
              }`}
              title="Show emoji badges in live preview only (never raw emoji boxes in FFmpeg)"
            >
              Preview Badges: {smartEmojiOn ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: Brand Presets & Trade Outcome Mini-HUD */}
      {activeTab === 'theme' && (
        <div className="space-y-3">
          <div>
            <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-medium text-[#CBD5E1]">
              <Palette className="h-3 w-3 text-[#FACC15]" />
              One-Click Brand Theme
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(Object.keys(HIGHLIGHT_PRESETS) as HighlightColorKey[]).map((key) => {
                const hp = HIGHLIGHT_PRESETS[key];
                const active = config.highlightColor === key;
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`brand-theme-${key}`}
                    onClick={() => onConfigChange({ ...config, highlightColor: key })}
                    className={`flex items-center justify-between gap-1.5 rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[#FACC15]/70 bg-[#1A1E26] text-[#F1F3F5]'
                        : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
                    }`}
                  >
                    <span className="truncate">{key === 'yellow' ? 'Electric Yellow' : hp.label}</span>
                    <span className="flex items-center gap-0.5 shrink-0">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: hp.hex }} />
                      {key === 'tdr_editorial' && (
                        <>
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: hp.surfaceHex }} />
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: hp.secondaryHex }} />
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-[#222730] pt-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="trade-hud-toggle"
                aria-pressed={hud.enabled}
                onClick={() => onUpdateTradeHud({ ...hud, enabled: !hud.enabled })}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10.5px] font-semibold transition-colors cursor-pointer ${
                  hud.enabled
                    ? 'border-[#FACC15]/70 bg-[#FACC15]/12 text-[#FACC15]'
                    : 'border-[#222730] bg-[#13161C] text-[#CBD5E1]'
                }`}
              >
                <Activity className="h-3 w-3" />
                Trade Mini-HUD: {hud.enabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                data-testid="auto-detect-hud-btn"
                onClick={onAutoDetectTradeHud}
                className="inline-flex items-center gap-1 rounded border border-[#222730] bg-[#13161C] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
              >
                <Sparkles className="h-2.5 w-2.5 text-[#FACC15]" />
                Auto-Detect
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <label className="block">
                <span className="mb-0.5 block text-[9.5px] text-[#8B94A5]">Pair</span>
                <input
                  type="text"
                  maxLength={14}
                  value={hud.pair}
                  onChange={(e) => onUpdateTradeHud({ ...hud, pair: e.target.value.toUpperCase() })}
                  className="w-full rounded border border-[#222730] bg-[#13161C] px-2 py-1 font-mono text-[10.5px] text-[#F1F3F5] outline-none focus:border-[#FACC15]"
                />
              </label>

              <label className="block">
                <span className="mb-0.5 block text-[9.5px] text-[#8B94A5]">Bias</span>
                <select
                  value={hud.direction}
                  onChange={(e) =>
                    onUpdateTradeHud({ ...hud, direction: e.target.value as TradeDirection })
                  }
                  className="w-full rounded border border-[#222730] bg-[#13161C] px-1.5 py-1 font-mono text-[10.5px] text-[#F1F3F5] outline-none focus:border-[#FACC15] cursor-pointer"
                >
                  <option value="LONG">LONG</option>
                  <option value="SHORT">SHORT</option>
                </select>
              </label>

              <label className="block">
                <span className="mb-0.5 block text-[9.5px] text-[#8B94A5]">Outcome</span>
                <input
                  type="text"
                  maxLength={18}
                  value={hud.outcome}
                  onChange={(e) => onUpdateTradeHud({ ...hud, outcome: e.target.value.toUpperCase() })}
                  className="w-full rounded border border-[#222730] bg-[#13161C] px-2 py-1 font-mono text-[10.5px] text-[#F1F3F5] outline-none focus:border-[#FACC15]"
                />
              </label>
            </div>

            <div className="grid grid-cols-4 gap-1">
              {HUD_POSITIONS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => onUpdateTradeHud({ ...hud, position: p.value })}
                  className={`rounded border px-1.5 py-1 text-[9.5px] font-medium transition-colors cursor-pointer ${
                    (hud.position || 'bottom_left') === p.value
                      ? 'border-[#FACC15]/70 bg-[#FACC15]/12 text-[#FACC15]'
                      : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Multi-Hook A/B Generator + Caption & Title Pack */}
      {activeTab === 'ai' && (
        <div className="space-y-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-semibold text-[#CBD5E1]">
                Multi-Hook A/B Tester
              </span>
              <button
                type="button"
                data-testid="generate-hook-ab-btn"
                disabled={generatingHooks}
                onClick={() => void onGenerateHookAb()}
                className="inline-flex items-center gap-1 rounded border border-[#FACC15]/55 bg-[#13161C] px-2 py-1 text-[10px] font-semibold text-[#FACC15] hover:bg-[#1A1E26] disabled:opacity-50 cursor-pointer"
              >
                {generatingHooks ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3" />
                )}
                {hookVars.length > 0 ? 'Regen 3 Hooks' : 'Generate 3 Hooks (A/B)'}
              </button>
            </div>

            {hookVars.length > 0 && (
              <div className="space-y-1.5">
                {hookVars.map((v) => {
                  const selected = clip.selectedHookVariationId === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      data-testid={`hook-var-${v.style}`}
                      onClick={() => onApplyHookVariation(v)}
                      className={`w-full rounded-md border p-2 text-left transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#FACC15]/80 bg-[#1A1E26]'
                          : 'border-[#222730] bg-[#13161C] hover:border-[#343B48]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[9.5px] font-bold uppercase tracking-wider text-[#FACC15]">
                          {v.label}
                        </span>
                        <span className="text-[9.5px] text-[#8B94A5]">
                          {selected ? 'Applied' : 'Apply'}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-[11px] font-bold text-[#F1F3F5]">
                        {v.banner}
                      </div>
                      <div className="truncate text-[10px] text-[#8B94A5]">
                        Pill: {v.pill}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="border-t border-[#222730] pt-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-semibold text-[#CBD5E1]">
                Caption &amp; Title Pack
              </span>
              <button
                type="button"
                data-testid="generate-caption-pack-btn"
                disabled={generatingPack}
                onClick={() => void onGenerateCaptionPack()}
                className="inline-flex items-center gap-1 rounded border border-[#222730] bg-[#13161C] px-2 py-1 text-[10px] font-semibold text-[#CBD5E1] hover:border-[#FACC15]/55 hover:text-[#FACC15] disabled:opacity-50 cursor-pointer"
              >
                {generatingPack ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3 text-[#FACC15]" />
                )}
                {pack ? 'Regenerate Pack' : 'Generate Pack'}
              </button>
            </div>

            {pack && (
              <div className="space-y-2 rounded-md border border-[#222730] bg-[#13161C] p-2 text-[10.5px]">
                <div>
                  <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-wide text-[#8B94A5]">
                    3 Short Titles
                  </div>
                  <div className="space-y-1">
                    {pack.titles.map((t, idx) => {
                      const k = `title_${idx}`;
                      return (
                        <div
                          key={k}
                          className="flex items-center justify-between gap-1.5 rounded bg-[#0B0D10] px-2 py-1"
                        >
                          <span className="min-w-0 truncate text-[#F1F3F5]">{t}</span>
                          <button
                            type="button"
                            onClick={() => void copyText(k, t)}
                            aria-label={`Copy title ${idx + 1}`}
                            className="shrink-0 text-[#8B94A5] hover:text-[#FACC15] cursor-pointer"
                          >
                            {copiedKey === k ? (
                              <Check className="h-3 w-3 text-[#22C55E]" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-[9.5px] font-semibold uppercase tracking-wide text-[#8B94A5]">
                    <span>Caption &amp; Hashtags</span>
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          'body',
                          `${pack.captionBody}\n\n${pack.hashtags.join(' ')}`
                        )
                      }
                      className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-[#FACC15] cursor-pointer"
                    >
                      {copiedKey === 'body' ? (
                        <>
                          <Check className="h-2.5 w-2.5 text-[#22C55E]" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-2.5 w-2.5" />
                          Copy All
                        </>
                      )}
                    </button>
                  </div>
                  <p className="rounded bg-[#0B0D10] p-2 text-[10.5px] leading-relaxed text-[#CBD5E1]">
                    {pack.captionBody}
                  </p>
                  {pack.hashtags.length > 0 && (
                    <div className="mt-1 flex items-center justify-between gap-1.5 rounded bg-[#0B0D10] px-2 py-1 font-mono text-[9.5px] text-[#93C5FD]">
                      <span className="truncate">{pack.hashtags.join(' ')}</span>
                      <button
                        type="button"
                        onClick={() => void copyText('tags', pack.hashtags.join(' '))}
                        aria-label="Copy hashtags"
                        className="shrink-0 text-[#8B94A5] hover:text-[#FACC15] cursor-pointer"
                      >
                        {copiedKey === 'tags' ? (
                          <Check className="h-3 w-3 text-[#22C55E]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  )}
                </div>

                {pack.timestamps.length > 0 && (
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[9.5px] font-semibold uppercase tracking-wide text-[#8B94A5]">
                      <span>Timestamped Beats</span>
                      <button
                        type="button"
                        onClick={() => void copyText('beats', pack.timestamps.join('\n'))}
                        className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-[#FACC15] cursor-pointer"
                      >
                        {copiedKey === 'beats' ? (
                          <>
                            <Check className="h-2.5 w-2.5 text-[#22C55E]" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-2.5 w-2.5" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                    <div className="space-y-0.5 rounded bg-[#0B0D10] p-2 font-mono text-[9.5px] text-[#CBD5E1]">
                      {pack.timestamps.map((line, i) => (
                        <div key={i} className="truncate">
                          {line}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Auto Thumbnail / Cover Frame Picker */}
      {activeTab === 'cover' && (
        <div className="space-y-2.5">
          <button
            type="button"
            data-testid="extract-covers-btn"
            disabled={extractingCovers}
            onClick={() => void onExtractCovers()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#FACC15]/55 bg-[#13161C] px-2.5 py-1.5 text-[11px] font-semibold text-[#FACC15] hover:bg-[#1A1E26] disabled:opacity-50 cursor-pointer"
          >
            {extractingCovers ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ImageIcon className="h-3.5 w-3.5" />
            )}
            {extractingCovers
              ? 'Extracting 3 Cover Frames...'
              : coverCandidates.length > 0
                ? 'Refresh 3 Cover Frames'
                : 'Extract 3 Cover Frames (1080×1920)'}
          </button>

          {coverCandidates.length > 0 && (
            <>
              <div className="grid grid-cols-3 gap-1.5">
                {coverCandidates.map((cand) => {
                  const selected = cand.id === selectedCoverId;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      data-testid={`cover-candidate-${cand.id}`}
                      onClick={() => onSelectCoverId(cand.id)}
                      className={`group overflow-hidden rounded-md border text-left transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#FACC15] ring-1 ring-[#FACC15]/40'
                          : 'border-[#222730] hover:border-[#343B48]'
                      }`}
                    >
                      <div className="relative aspect-[9/16] w-full bg-black">
                        <img
                          src={cand.dataUrl}
                          alt={cand.label}
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 py-[1px] font-mono text-[8.5px] text-white tabular-nums">
                          {cand.timestampSec.toFixed(1)}s
                        </span>
                      </div>
                      <div className="truncate bg-[#13161C] px-1.5 py-1 text-[9.5px] font-medium text-[#CBD5E1]">
                        {cand.label}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="download-cover-png"
                  onClick={() => void onDownloadCover('png')}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[10.5px] font-medium text-[#F1F3F5] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
                >
                  <Download className="h-3 w-3 text-[#FACC15]" />
                  Save PNG
                </button>
                <button
                  type="button"
                  data-testid="download-cover-jpg"
                  onClick={() => void onDownloadCover('jpg')}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[10.5px] font-medium text-[#F1F3F5] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
                >
                  <Download className="h-3 w-3 text-[#CBD5E1]" />
                  Save JPG
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
