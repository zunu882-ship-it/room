import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Highlighter,
  LayoutTemplate,
  Loader2,
  Plus,
  RotateCcw,
  ScanFace,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import type {
  ClipSubSegment,
  FramingMode,
  HighlightColorKey,
  HookCardBadge,
  HookVariation,
  ResolvedClipSource,
  ServerUploadLimits,
  SplitLayoutConfig,
  StudioConfig,
  TopHookCard,
  TradeHudConfig,
  UploadedVideoState,
  ViralClip,
  WordTimestamp,
} from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import type { CoverCandidate } from '../utils/coverPicker.ts';
import { ReelEnhancementsPanel } from './ReelEnhancementsPanel.tsx';
import {
  computeTrimUploadWindow,
  DEFAULT_TRIM_BUFFER_SEC,
  formatBytesCompact,
  formatUploadSizeMb,
  getVideoSpeedTip,
  sanitizeSplitLayout,
  type MultiClipRangeWindow,
  type SplitPresetKey,
} from '../utils/exportHelpers.ts';
import { formatTimecode, groupWordsIntoLines } from '../utils/subtitles.ts';
import {
  getSplitHookBannerText,
  isHookCardActiveForClip,
  isSplitHookBannerActive,
} from '../utils/hookCard.ts';
import { formatZoneLabel } from '../utils/faceScanner.ts';
import {
  getDeadAirSkippedSec,
  getReelCategoryMeta,
  getStitchedDuration,
  inferCategoryFromClip,
  MAX_JUMP_CUT_SEGMENTS,
} from '../utils/jumpCuts.ts';

export type CaptionEditorMode = 'script' | 'lines';

export interface YouTubeBlockedFallback {
  clipId: string;
  message: string;
}

interface CaptionEditorPanelProps {
  clip: ViralClip;
  clipIndex: number;
  config: StudioConfig;
  onConfigChange: (next: StudioConfig) => void;
  editorMode: CaptionEditorMode;
  onEditorModeChange: (mode: CaptionEditorMode) => void;
  draftCaption: string;
  onDraftCaptionChange: (value: string) => void;
  normalizedWords: WordTimestamp[];
  onLineTextEdit: (lineIndex: number, nextLineText: string) => void;
  onAdjustBounds: (field: 'startSec' | 'endSec', nextVal: number) => void;
  onApplyAndSync: () => void;
  onResetTiming: () => void;
  syncingCaptions: boolean;
  /** Primary full/range source video if attached */
  uploadedVideo: UploadedVideoState | null;
  /** Resolved source covering this exact clip (dedicated trimmed upload or covering full/range video) */
  clipResolution: ResolvedClipSource;
  /** Whether any local source at all (full or another clip's trimmed upload) is attached */
  hasAnyLocalSource: boolean;
  /** Multi-clip range window across remaining missing/all clips when a master full source is attached */
  multiClipRangePreview: MultiClipRangeWindow | null;
  serverLimits: ServerUploadLimits;
  exportWindow: { startSec: number; endSec: number; durationSec: number; adjusted: boolean; note: string };
  exportStatus: 'idle' | 'checking' | 'trimming' | 'uploading' | 'rendering' | 'saving';
  isBatchExporting: boolean;
  uploadProgress: number;
  uploadPhaseLabel: string;
  exportError: string;
  onClearExportError: () => void;
  blockedFallback: YouTubeBlockedFallback | null;
  onDismissBlockedFallback: () => void;
  toastMessage: string;
  onTriggerUpload: () => void;
  onTriggerClipUpload: () => void;
  onTrimClipToUpload: () => void;
  onTrimMultiClipRange: () => void;
  selectedRangeLabel: string;
  selectedRangeCount: number;
  autoSplitBatches: MultiClipRangeWindow[];
  onTrimSelectedIndividually: () => void;
  onAutoSplitExportBatches: () => void;
  onClearVideo: () => void;
  onClearActiveClipSource: () => void;
  onDeleteCachedSource: () => Promise<void> | void;
  onDownloadMp4: () => void;
  onDownloadAss: () => void;
  onDownloadSrt: () => void;
  onSeekToSec: (offsetSec: number) => void;
  onUpdateHookCard: (next: TopHookCard) => void;
  onToggleClipHookCard: (enabled: boolean) => void;
  onRegenerateHookCard: () => void;
  onResetHookCard: () => void;
  generatingHookCard: boolean;
  hookCardError: string;
  onUpdateSplitLayout: (next: SplitLayoutConfig, markManualTop?: boolean) => void;
  onApplySplitPreset: (preset: SplitPresetKey) => void;
  onResetSplitLayout: () => void;
  onAutoScanFace: () => void;
  faceScanning: boolean;
  faceScanProgress: number;
  faceScanLabel: string;
  canAutoScanFace: boolean;
  onToggleClipPillCaptions: (enabled: boolean) => void;
  onUpdatePillHookText: (text: string) => void;
  onUpdateSplitHookBannerText: (text: string) => void;
  onAutoGeneratePillAndBanner: () => void;
  sourceDimensions: { width: number; height: number };
  activeSegments: ClipSubSegment[];
  stitchedDurationSec: number;
  onToggleJumpCuts: (enabled: boolean) => void;
  onToggleCutBadge: (enabled: boolean) => void;
  onAutoSplitJumpCuts: () => void;
  onAddSubSegment: () => void;
  onRemoveSubSegment: (segId: string) => void;
  onUpdateSubSegment: (segId: string, patch: Partial<Pick<ClipSubSegment, 'startSec' | 'endSec' | 'label'>>) => void;
  onMoveSubSegment: (segId: string, direction: 'up' | 'down') => void;
  onSeekToStitchedSec: (stitchedSec: number) => void;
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
  onAddToRenderQueue: () => void;
}

export function CaptionEditorPanel({
  clip,
  clipIndex,
  config,
  onConfigChange,
  editorMode,
  onEditorModeChange,
  draftCaption,
  onDraftCaptionChange,
  normalizedWords,
  onLineTextEdit,
  onAdjustBounds,
  onApplyAndSync,
  onResetTiming,
  syncingCaptions,
  uploadedVideo,
  clipResolution,
  hasAnyLocalSource,
  multiClipRangePreview,
  serverLimits,
  exportWindow,
  exportStatus,
  isBatchExporting,
  uploadProgress,
  uploadPhaseLabel,
  exportError,
  onClearExportError,
  blockedFallback,
  onDismissBlockedFallback,
  toastMessage,
  onTriggerUpload,
  onTriggerClipUpload,
  onTrimClipToUpload,
  onTrimMultiClipRange,
  selectedRangeLabel,
  selectedRangeCount,
  autoSplitBatches,
  onTrimSelectedIndividually,
  onAutoSplitExportBatches,
  onClearVideo,
  onClearActiveClipSource,
  onDeleteCachedSource,
  onDownloadMp4,
  onDownloadAss,
  onDownloadSrt,
  onSeekToSec,
  onUpdateHookCard,
  onToggleClipHookCard,
  onRegenerateHookCard,
  onResetHookCard,
  generatingHookCard,
  hookCardError,
  onUpdateSplitLayout,
  onApplySplitPreset,
  onResetSplitLayout,
  onAutoScanFace,
  faceScanning,
  faceScanProgress,
  faceScanLabel,
  canAutoScanFace,
  onToggleClipPillCaptions,
  onUpdatePillHookText,
  onUpdateSplitHookBannerText,
  onAutoGeneratePillAndBanner,
  sourceDimensions,
  activeSegments,
  stitchedDurationSec,
  onToggleJumpCuts,
  onToggleCutBadge,
  onAutoSplitJumpCuts,
  onAddSubSegment,
  onRemoveSubSegment,
  onUpdateSubSegment,
  onMoveSubSegment,
  onSeekToStitchedSec,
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
  onAddToRenderQueue,
}: CaptionEditorPanelProps) {
  const [showHookEditor, setShowHookEditor] = useState(false);

  const lines = useMemo(
    () => groupWordsIntoLines(normalizedWords, config.wordsPerGroup),
    [normalizedWords, config.wordsPerGroup]
  );

  const clipHookEnabled = clip.hookCard?.enabled ?? config.topHookCardEnabled;
  const isSplitMode = config.framingMode === 'split_50_50';
  const clipPillEnabled = clip.pillCaptionsEnabled ?? config.pillCaptionsEnabled;
  const splitLayout = sanitizeSplitLayout(clip.splitLayout || config.splitLayout);
  const clipHookActive = isSplitMode
    ? isSplitHookBannerActive(clip, config.topHookCardEnabled)
    : isHookCardActiveForClip(clip, config.topHookCardEnabled);
  const autoSplitBannerPlaceholder = getSplitHookBannerText({
    ...clip,
    splitHookBannerText: '',
  });
  const currentHookCard: TopHookCard = clip.hookCard || {
    eyebrow: '',
    headline: '',
    bullets: [],
    callout: '',
    badge: 'alert_red',
    enabled: config.topHookCardEnabled,
  };

  const updateSplitField = <K extends keyof SplitLayoutConfig>(key: K, value: SplitLayoutConfig[K]) => {
    const isTopOverride = key === 'topX' || key === 'topY' || key === 'topZoom';
    onUpdateSplitLayout(sanitizeSplitLayout({ ...splitLayout, [key]: value }), isTopOverride);
  };

  const updateHookField = (patch: Partial<TopHookCard>) => {
    onUpdateHookCard({
      ...currentHookCard,
      ...patch,
    });
  };

  const updateHookBullet = (idx: 0 | 1, value: string) => {
    const nextBullets = [...(currentHookCard.bullets || [])];
    while (nextBullets.length <= idx) nextBullets.push('');
    nextBullets[idx] = value;
    onUpdateHookCard({
      ...currentHookCard,
      bullets: nextBullets.filter((b, i) => i === idx || b.trim().length > 0).slice(0, 2),
    });
  };

  const exporting = exportStatus !== 'idle' || isBatchExporting;
  const framingLabel =
    config.framingMode === 'blur'
      ? 'Blur Fill'
      : config.framingMode === 'split_50_50'
        ? 'Split 50/50'
        : config.framingMode === 'crop'
          ? '9:16 Crop'
          : 'Track';
  const captionExportSummary = config.captionsEnabled
    ? config.highlightWords
      ? `${framingLabel} · Pop Captions`
      : `${framingLabel} · Plain Captions`
    : `${framingLabel} · No Captions`;
  const hookSuffix = `${clipHookActive ? (isSplitMode ? ' · Banner' : ' · Hook Card') : ''}${
    clipPillEnabled && (isSplitMode || Boolean(clip.pillHookText?.trim())) ? ' · Pill' : ''
  }`;

  const resolvedSource = clipResolution.source;
  const isDedicatedTrimmed = clipResolution.status === 'ready_trimmed';
  const isNeedsSource = clipResolution.status === 'needs_source';
  const isOversizeFull = clipResolution.status === 'oversize_full';
  const showBlockedPanel = Boolean(blockedFallback && blockedFallback.clipId === clip.id && !resolvedSource);

  const fileExceedsMax = Boolean(resolvedSource && resolvedSource.sizeBytes > serverLimits.maxUploadBytes);
  const fileUsesChunked = Boolean(
    resolvedSource &&
      !fileExceedsMax &&
      resolvedSource.sizeBytes > serverLimits.proxySingleRequestLimitBytes
  );
  const is413Error = exportError.includes('413') || /ceiling|too large/i.test(exportError);

  const canTrimFromMaster = Boolean(uploadedVideo && uploadedVideo.sourceKind !== 'trimmed_clip');

  const trimPreview = useMemo(() => {
    if (!uploadedVideo || !canTrimFromMaster) return null;
    const offset = uploadedVideo.sourceOffsetSec ?? 0;
    const relStart = Math.max(0, clip.startSec - offset);
    const relEnd = Math.max(relStart + 0.5, clip.endSec - offset);
    return computeTrimUploadWindow(relStart, relEnd, uploadedVideo.durationSec, DEFAULT_TRIM_BUFFER_SEC);
  }, [uploadedVideo, canTrimFromMaster, clip.startSec, clip.endSec]);

  const speedTip = useMemo(() => {
    if (!resolvedSource) return null;
    const tip = getVideoSpeedTip(resolvedSource.width, resolvedSource.height, resolvedSource.sizeBytes);
    return tip.shouldWarn ? tip : null;
  }, [resolvedSource]);

  const categoryMeta = getReelCategoryMeta(inferCategoryFromClip(clip));
  const jumpCutsOn = Boolean(clip.jumpCutsEnabled);
  const showCutBadge = clip.showCutBadge !== false;
  const deadAirSkippedSec = getDeadAirSkippedSec(activeSegments);
  const segStitchedOffsets = useMemo(() => {
    const offsets: number[] = [];
    let acc = 0;
    for (const s of activeSegments) {
      offsets.push(Number(acc.toFixed(2)));
      acc += Math.max(0, s.endSec - s.startSec);
    }
    return offsets;
  }, [activeSegments]);

  return (
    <aside className="rounded-xl border border-[#222730] bg-[#13161C] p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-[#F1F3F5]">Edit Captions &amp; Export</h2>
            <span
              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${categoryMeta.badgeClass}`}
            >
              {categoryMeta.shortLabel}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[#8B94A5] tabular-nums">
            Clip #0{clipIndex + 1} · {jumpCutsOn && activeSegments.length >= 2 ? `Stitched ${activeSegments.length} segs` : 'Clip-relative'} (00:00 → {formatTimecode(Math.max(0.5, stitchedDurationSec))}).
          </p>
        </div>
      </div>

      {/* Caption, Highlight & Pill ON/OFF Toggles */}
      <div className="mt-4 grid grid-cols-3 gap-1.5">
        <button
          type="button"
          onClick={() => onConfigChange({ ...config, captionsEnabled: !config.captionsEnabled })}
          aria-pressed={config.captionsEnabled}
          className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
            config.captionsEnabled
              ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
              : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
          }`}
        >
          <Type className="h-3.5 w-3.5 shrink-0" />
          Cap: {config.captionsEnabled ? 'ON' : 'OFF'}
        </button>

        <button
          type="button"
          onClick={() => onConfigChange({ ...config, highlightWords: !config.highlightWords })}
          aria-pressed={config.highlightWords}
          disabled={!config.captionsEnabled && !clipPillEnabled}
          className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
            config.highlightWords && (config.captionsEnabled || clipPillEnabled)
              ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
              : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
          }`}
        >
          <Highlighter className="h-3.5 w-3.5 shrink-0" />
          Pop: {config.highlightWords ? 'ON' : 'OFF'}
        </button>

        <button
          type="button"
          onClick={() => onToggleClipPillCaptions(!clipPillEnabled)}
          aria-pressed={clipPillEnabled}
          data-testid="clip-pill-toggle"
          className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
            clipPillEnabled
              ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
              : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
          }`}
        >
          <LayoutTemplate className="h-3.5 w-3.5 shrink-0" />
          Pill: {clipPillEnabled ? 'ON' : 'OFF'}
        </button>
      </div>

      {/* Smart Jump-Cut Stitching Panel + Single-Range Fallback */}
      <div className="mt-4 rounded-lg border border-[#222730] bg-[#0B0D10] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <button
            type="button"
            data-testid="jump-cuts-toggle"
            aria-pressed={jumpCutsOn}
            onClick={() => onToggleJumpCuts(!jumpCutsOn)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              jumpCutsOn
                ? 'border-[#FACC15]/70 bg-[#FACC15]/12 text-[#FACC15]'
                : 'border-[#222730] bg-[#13161C] text-[#CBD5E1] hover:text-[#F1F3F5]'
            }`}
          >
            <Scissors className="h-3 w-3 shrink-0" />
            Smart Jump-Cuts: {jumpCutsOn ? 'ON' : 'OFF'}
          </button>

          {jumpCutsOn && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="cut-badge-toggle"
                aria-pressed={showCutBadge}
                onClick={() => onToggleCutBadge(!showCutBadge)}
                className={`rounded-md border px-2 py-1 text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  showCutBadge
                    ? 'border-[#FACC15]/60 bg-[#FACC15]/10 text-[#FACC15]'
                    : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
                }`}
              >
                Cut Badge: {showCutBadge ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                data-testid="auto-split-gaps-btn"
                onClick={onAutoSplitJumpCuts}
                title="Automatically split dead-air gaps and filler lines inside this clip"
                className="inline-flex items-center gap-1 rounded-md border border-[#222730] bg-[#13161C] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/60 hover:text-[#FACC15] whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="h-2.5 w-2.5 text-[#FACC15]" />
                Auto-Split
              </button>
            </div>
          )}
        </div>

        {jumpCutsOn ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#8B94A5] tabular-nums">
              <span>
                {activeSegments.length} seg{activeSegments.length === 1 ? '' : 's'} ·{' '}
                {getStitchedDuration(activeSegments).toFixed(1)}s stitched
              </span>
              {deadAirSkippedSec > 0.2 && (
                <span className="text-[#86EFAC]">skips {deadAirSkippedSec.toFixed(1)}s dead air</span>
              )}
            </div>

            <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-1">
              {activeSegments.map((seg, idx) => (
                <div
                  key={seg.id}
                  data-testid={`jump-cut-seg-${idx + 1}`}
                  className="rounded-md border border-[#222730] bg-[#13161C] p-2 space-y-1.5"
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSeekToStitchedSec(segStitchedOffsets[idx] || 0)}
                      title="Jump preview to this segment"
                      className="shrink-0 rounded border border-[#FACC15]/35 bg-[#0B0D10] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#FACC15] tabular-nums hover:border-[#FACC15] cursor-pointer"
                    >
                      #{idx + 1} · {formatTimecode(segStitchedOffsets[idx] || 0)}
                    </button>
                    <input
                      type="text"
                      maxLength={32}
                      value={seg.label || ''}
                      onChange={(e) => onUpdateSubSegment(seg.id, { label: e.target.value })}
                      placeholder={`Part ${idx + 1}`}
                      aria-label={`Segment ${idx + 1} label`}
                      className="min-w-0 flex-1 rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 text-[10.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
                    />
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => onMoveSubSegment(seg.id, 'up')}
                        aria-label={`Move segment ${idx + 1} up`}
                        className="rounded p-0.5 text-[#8B94A5] hover:bg-[#1A1E26] hover:text-[#F1F3F5] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === activeSegments.length - 1}
                        onClick={() => onMoveSubSegment(seg.id, 'down')}
                        aria-label={`Move segment ${idx + 1} down`}
                        className="rounded p-0.5 text-[#8B94A5] hover:bg-[#1A1E26] hover:text-[#F1F3F5] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={activeSegments.length <= 1}
                        onClick={() => onRemoveSubSegment(seg.id)}
                        aria-label={`Remove segment ${idx + 1}`}
                        className="rounded p-0.5 text-[#8B94A5] hover:bg-[#EF4444]/15 hover:text-[#FCA5A5] disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex items-center gap-1.5 text-[10px] text-[#8B94A5]">
                      <span>In</span>
                      <input
                        type="number"
                        min={0}
                        step={0.5}
                        value={seg.startSec}
                        onChange={(e) => onUpdateSubSegment(seg.id, { startSec: Number(e.target.value) })}
                        aria-label={`Segment ${idx + 1} start seconds`}
                        className="w-full rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 font-mono text-[10.5px] text-[#F1F3F5] tabular-nums outline-none focus:border-[#FACC15]"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-[10px] text-[#8B94A5]">
                      <span>Out</span>
                      <input
                        type="number"
                        min={0.5}
                        step={0.5}
                        value={seg.endSec}
                        onChange={(e) => onUpdateSubSegment(seg.id, { endSec: Number(e.target.value) })}
                        aria-label={`Segment ${idx + 1} end seconds`}
                        className="w-full rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 font-mono text-[10.5px] text-[#F1F3F5] tabular-nums outline-none focus:border-[#FACC15]"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              data-testid="add-sub-segment-btn"
              disabled={activeSegments.length >= MAX_JUMP_CUT_SEGMENTS}
              onClick={onAddSubSegment}
              className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-[#343B48] bg-[#13161C] px-2.5 py-1.5 text-[10.5px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/60 hover:text-[#FACC15] disabled:opacity-45 cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              Add Segment ({activeSegments.length}/{MAX_JUMP_CUT_SEGMENTS})
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <label htmlFor="clip-start-sec" className="mb-1 block text-[11px] font-medium text-[#CBD5E1]">
                Start (sec)
              </label>
              <input
                id="clip-start-sec"
                type="number"
                min={0}
                step={0.5}
                value={clip.startSec}
                onChange={(e) => onAdjustBounds('startSec', Number(e.target.value))}
                className="w-full rounded-lg border border-[#222730] bg-[#13161C] px-2.5 py-1.5 font-mono text-xs text-[#F1F3F5] tabular-nums outline-none focus:border-[#FACC15]"
              />
            </div>
            <div>
              <label htmlFor="clip-end-sec" className="mb-1 block text-[11px] font-medium text-[#CBD5E1]">
                End (sec)
              </label>
              <input
                id="clip-end-sec"
                type="number"
                min={0.5}
                step={0.5}
                value={clip.endSec}
                onChange={(e) => onAdjustBounds('endSec', Number(e.target.value))}
                className="w-full rounded-lg border border-[#222730] bg-[#13161C] px-2.5 py-1.5 font-mono text-xs text-[#F1F3F5] tabular-nums outline-none focus:border-[#FACC15]"
              />
            </div>
          </div>
        )}
      </div>

      {/* Mode Switch: Full Script vs Per-Line Quick Fix */}
      <div id="caption-text-editor-section" className="mt-4 flex items-center justify-between gap-2 scroll-mt-3">
        <span className="text-xs font-medium text-[#CBD5E1]">Caption Text</span>
        <div className="grid grid-cols-2 gap-1 rounded-md bg-[#0B0D10] p-0.5">
          <button
            type="button"
            onClick={() => onEditorModeChange('script')}
            className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              editorMode === 'script' ? 'bg-[#1A1E26] text-[#FACC15]' : 'text-[#8B94A5] hover:text-[#F1F3F5]'
            }`}
          >
            Script
          </button>
          <button
            type="button"
            onClick={() => onEditorModeChange('lines')}
            className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              editorMode === 'lines' ? 'bg-[#1A1E26] text-[#FACC15]' : 'text-[#8B94A5] hover:text-[#F1F3F5]'
            }`}
          >
            Lines ({lines.length})
          </button>
        </div>
      </div>

      {editorMode === 'script' ? (
        <div className="mt-2">
          <label htmlFor="clip-caption-text" className="sr-only">
            Spoken Script
          </label>
          <textarea
            id="clip-caption-text"
            value={draftCaption}
            onChange={(e) => onDraftCaptionChange(e.target.value)}
            rows={5}
            placeholder="Edit spoken caption text..."
            className="w-full resize-y rounded-lg border border-[#222730] bg-[#0B0D10] p-3 text-[13px] leading-relaxed text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
          />
        </div>
      ) : (
        <div className="mt-2 max-h-[200px] space-y-2 overflow-y-auto pr-1">
          {lines.length === 0 ? (
            <div className="rounded-lg bg-[#0B0D10] px-3 py-4 text-center text-xs text-[#8B94A5]">
              No caption lines yet. Switch to Script and type text, then click Apply &amp; Sync.
            </div>
          ) : (
            lines.map((line) => (
              <div key={`${clip.id}_line_${line.index}`} className="rounded-lg bg-[#0B0D10] p-2">
                <button
                  type="button"
                  onClick={() => onSeekToSec(line.startSec)}
                  className="mb-1 block font-mono text-[10px] text-[#FACC15]/85 hover:underline tabular-nums cursor-pointer"
                >
                  {formatTimecode(line.startSec)} → {formatTimecode(line.endSec)}
                </button>
                <input
                  type="text"
                  value={line.text}
                  onChange={(e) => onLineTextEdit(line.index, e.target.value)}
                  aria-label={`Caption line ${line.index + 1}`}
                  className="w-full rounded border border-[#222730] bg-[#13161C] px-2 py-1 text-xs text-[#F1F3F5] outline-none focus:border-[#FACC15]"
                />
              </div>
            ))
          )}
        </div>
      )}

      {/* Apply & Sync / Reset Timing */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={onApplyAndSync}
          disabled={syncingCaptions}
          className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#FACC15]/60 bg-[#1A1E26] px-3 py-2 text-xs font-semibold text-[#FACC15] transition-colors hover:bg-[#232833] disabled:opacity-60 whitespace-nowrap cursor-pointer"
        >
          {syncingCaptions && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {syncingCaptions ? 'Syncing...' : 'Apply & Sync'}
        </button>
        <button
          type="button"
          onClick={onResetTiming}
          disabled={syncingCaptions}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#222730] bg-[#0B0D10] px-2.5 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-[#1A1E26] disabled:opacity-60 whitespace-nowrap cursor-pointer"
          title="Restore original clip-relative timing"
        >
          <RotateCcw className="h-3 w-3" />
          Reset
        </button>
      </div>

      {/* Framing & Highlight Color */}
      <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-lg bg-[#0B0D10] p-1">
        {(['blur', 'split_50_50', 'crop', 'smart_track'] as FramingMode[]).map((mode) => {
          const active = config.framingMode === mode;
          return (
            <button
              key={mode}
              type="button"
              data-testid={`framing-mode-${mode}`}
              onClick={() => onConfigChange({ ...config, framingMode: mode })}
              className={`rounded-md py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                active ? 'bg-[#1A1E26] text-[#FACC15]' : 'text-[#8B94A5] hover:text-[#F1F3F5]'
              }`}
            >
              {mode === 'blur'
                ? 'Blur Fill'
                : mode === 'split_50_50'
                  ? 'Split 50/50'
                  : mode === 'crop'
                    ? 'Crop'
                    : 'Track'}
            </button>
          );
        })}
      </div>

      {/* Split 50/50 Framing Controls */}
      {isSplitMode && (
        <div
          data-testid="split-layout-controls"
          className="mt-3 rounded-lg border border-[#222730] bg-[#0B0D10] p-3 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-xs font-semibold text-[#F1F3F5]">Split 50/50 Framing</h3>
              <p className="truncate text-[10px] text-[#8B94A5] tabular-nums">
                {sourceDimensions.width > 0 && sourceDimensions.height > 0
                  ? `${sourceDimensions.width}×${sourceDimensions.height} ${sourceDimensions.height > sourceDimensions.width ? 'portrait' : 'landscape'} source`
                  : 'Top speaker · Bottom chart'}
              </p>
            </div>
            <button
              type="button"
              onClick={onResetSplitLayout}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-[#222730] bg-[#13161C] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              Reset
            </button>
          </div>

          {/* Auto-Scan Face / Speaker Lock */}
          <div className="space-y-1.5 rounded-md border border-[#222730] bg-[#13161C] p-2">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="auto-scan-face-btn"
                disabled={faceScanning || !canAutoScanFace}
                onClick={onAutoScanFace}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#FACC15]/60 bg-[#FACC15]/10 px-2.5 py-1 text-[10.5px] font-semibold text-[#FACC15] transition-colors hover:bg-[#FACC15]/20 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap cursor-pointer"
                title={
                  canAutoScanFace
                    ? 'Sample frames across this clip window to lock onto the speaker/webcam'
                    : 'Attach a covering MP4 video to run automatic face scanning'
                }
              >
                {faceScanning ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <ScanFace className="h-3 w-3" />
                )}
                {faceScanning ? 'Scanning...' : 'Auto-Scan Face'}
              </button>

              <span
                data-testid="face-lock-badge"
                className={`truncate font-mono text-[9.5px] tabular-nums ${
                  clip.faceLockSource === 'auto'
                    ? 'text-[#86EFAC]'
                    : clip.faceLockSource === 'manual'
                      ? 'text-[#FDE047]'
                      : 'text-[#8B94A5]'
                }`}
              >
                {clip.faceLockSource === 'auto' && clip.faceDetectedZone
                  ? `Auto: ${formatZoneLabel(clip.faceDetectedZone)}${
                      clip.faceConfidence ? ` · ${Math.round(clip.faceConfidence * 100)}%` : ''
                    }`
                  : clip.faceLockSource === 'manual'
                    ? `Manual${clip.faceDetectedZone ? `: ${formatZoneLabel(clip.faceDetectedZone)}` : ''}`
                    : canAutoScanFace
                      ? 'Ready to scan'
                      : 'Attach MP4'}
              </span>
            </div>

            {faceScanning && (
              <div>
                <div className="mb-1 flex justify-between font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
                  <span className="truncate">{faceScanLabel || 'Scanning frames...'}</span>
                  <span>{faceScanProgress}%</span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-full bg-[#0B0D10]">
                  <div
                    className="h-full bg-[#FACC15] transition-all duration-150"
                    style={{ width: `${Math.max(5, faceScanProgress)}%` }}
                  />
                </div>
              </div>
            )}

            {!faceScanning && clip.faceTrack && clip.faceTrack.length >= 2 && clip.faceLockSource === 'auto' && (
              <div className="font-mono text-[9.5px] text-[#86EFAC]/85">
                Smooth motion tracking active ({clip.faceTrack.length} keyframes)
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1">
            {(
              [
                ['reel_clean', 'Reel'],
                ['cam_bl', 'Cam BL'],
                ['cam_br', 'Cam BR'],
                ['cam_tr', 'Cam TR'],
                ['cam_tl', 'Cam TL'],
                ['center', 'Center'],
              ] as Array<[SplitPresetKey, string]>
            ).map(([presetKey, label]) => {
              const activePreset = clip.faceDetectedZone === presetKey;
              return (
                <button
                  key={presetKey}
                  type="button"
                  data-testid={`split-preset-${presetKey}`}
                  onClick={() => onApplySplitPreset(presetKey)}
                  className={`rounded border px-1.5 py-1 text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    activePreset
                      ? 'border-[#FACC15]/70 bg-[#FACC15]/12 text-[#FACC15]'
                      : 'border-[#222730] bg-[#13161C] text-[#CBD5E1] hover:border-[#FACC15]/60 hover:text-[#FACC15]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              aria-pressed={splitLayout.showDivider}
              onClick={() => updateSplitField('showDivider', !splitLayout.showDivider)}
              className={`rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                splitLayout.showDivider
                  ? 'border-[#FACC15]/60 bg-[#FACC15]/10 text-[#FACC15]'
                  : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
              }`}
            >
              Divider: {splitLayout.showDivider ? 'ON' : 'OFF'}
            </button>
              <button
                type="button"
                aria-pressed={splitLayout.stripSourceUi}
                onClick={() => {
                  const nextStrip = !splitLayout.stripSourceUi;
                  onUpdateSplitLayout(
                    {
                      ...splitLayout,
                      stripSourceUi: nextStrip,
                      ...(nextStrip ? {} : { bottomBounds: undefined }),
                    },
                    false
                  );
                }}
                className={`rounded-md border px-2 py-1.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  splitLayout.stripSourceUi
                    ? 'border-[#FACC15]/60 bg-[#FACC15]/10 text-[#FACC15]'
                    : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
                }`}
                title="Ignore phone status bars, Reels headers, side icon bars, and bottom comment bars on portrait recordings"
              >
                Strip UI: {splitLayout.stripSourceUi ? 'ON' : 'OFF'}
              </button>
            </div>

            {(splitLayout.topBounds || splitLayout.bottomBounds) && (
              <div className="flex flex-wrap items-center gap-1.5 text-[9.5px] font-mono text-[#86EFAC]/90">
                {splitLayout.topBounds && (
                  <span className="rounded bg-[#22C55E]/10 px-1.5 py-0.5 border border-[#22C55E]/25">
                    Webcam box locked (no chart leak)
                  </span>
                )}
                {splitLayout.bottomBounds && (
                  <span className="rounded bg-[#22C55E]/10 px-1.5 py-0.5 border border-[#22C55E]/25">
                    Chart auto-trimmed
                  </span>
                )}
              </div>
            )}

          {/* Top Half: Speaker */}
          <div className="space-y-1.5 border-t border-[#222730] pt-2.5">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[#CBD5E1]">
              Top Half · Speaker (0–960px)
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
                  <span>X</span>
                  <span>{Math.round(splitLayout.topX * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={splitLayout.topX}
                  onChange={(e) => updateSplitField('topX', Number(e.target.value))}
                  aria-label="Top speaker horizontal offset"
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </label>
              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
                  <span>Y</span>
                  <span>{Math.round(splitLayout.topY * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={splitLayout.topY}
                  onChange={(e) => updateSplitField('topY', Number(e.target.value))}
                  aria-label="Top speaker vertical offset"
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </label>
              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
                  <span>Zoom</span>
                  <span>{splitLayout.topZoom.toFixed(1)}×</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={3.5}
                  step={0.05}
                  value={splitLayout.topZoom}
                  onChange={(e) => updateSplitField('topZoom', Number(e.target.value))}
                  aria-label="Top speaker zoom"
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </label>
            </div>
          </div>

          {/* Bottom Half: Chart */}
          <div className="space-y-1.5 border-t border-[#222730] pt-2.5">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[#CBD5E1]">
              Bottom Half · Chart (960–1920px)
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
                  <span>X</span>
                  <span>{Math.round(splitLayout.bottomX * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={splitLayout.bottomX}
                  onChange={(e) => updateSplitField('bottomX', Number(e.target.value))}
                  aria-label="Bottom chart horizontal offset"
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </label>
              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
                  <span>Y</span>
                  <span>{Math.round(splitLayout.bottomY * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={splitLayout.bottomY}
                  onChange={(e) => updateSplitField('bottomY', Number(e.target.value))}
                  aria-label="Bottom chart vertical offset"
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </label>
              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[9.5px] text-[#8B94A5] tabular-nums">
                  <span>Zoom</span>
                  <span>{splitLayout.bottomZoom.toFixed(1)}×</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={3.5}
                  step={0.05}
                  value={splitLayout.bottomZoom}
                  onChange={(e) => updateSplitField('bottomZoom', Number(e.target.value))}
                  aria-label="Bottom chart zoom"
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
        {(Object.keys(HIGHLIGHT_PRESETS) as HighlightColorKey[]).map((key) => {
          const hp = HIGHLIGHT_PRESETS[key];
          const active = config.highlightColor === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onConfigChange({ ...config, highlightColor: key })}
              className={`flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                active ? 'border-[#F1F3F5]/60 bg-[#1A1E26] text-[#F1F3F5]' : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5]'
              }`}
            >
              <span className="truncate">{key === 'yellow' ? 'Yellow' : hp.label}</span>
              <span className="flex items-center gap-0.5 shrink-0">
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: hp.hex }} />
                {key === 'tdr_editorial' && (
                  <>
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: hp.surfaceHex }} />
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: hp.secondaryHex }} />
                  </>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Hook Banner & Pill Caption Controls */}
      <div className="mt-4 rounded-lg border border-[#222730] bg-[#0B0D10] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F3F5]">
              <LayoutTemplate className="h-3.5 w-3.5 shrink-0 text-[#FACC15]" />
              <span className="truncate">{isSplitMode ? 'Hook Banner & Pill' : 'Hook Card & Pill'}</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onToggleClipHookCard(!clipHookEnabled)}
              aria-pressed={clipHookEnabled}
              data-testid="clip-hook-card-toggle"
              className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                clipHookEnabled
                  ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                  : 'border-[#222730] bg-[#13161C] text-[#8B94A5] hover:text-[#F1F3F5]'
              }`}
            >
              {isSplitMode ? 'Banner' : 'Hook'}: {clipHookEnabled ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={onAutoGeneratePillAndBanner}
              className="inline-flex items-center gap-1 rounded-md border border-[#222730] bg-[#13161C] px-2 py-0.5 text-[10.5px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/60 hover:text-[#FACC15] whitespace-nowrap cursor-pointer"
              title="Auto-fill hook banner and pill text from the clip script"
            >
              <Sparkles className="h-3 w-3 text-[#FACC15]" />
              Auto-Fill
            </button>
          </div>
        </div>

        {/* Always-accessible Split Banner & Pill Inputs when in Split 50/50 (or expandable otherwise) */}
        {isSplitMode && (
          <div className="space-y-2 border-t border-[#222730] pt-2.5">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="split-hook-banner" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
                  Top Hook Banner (uppercase)
                </label>
                <input
                  id="split-hook-banner"
                  type="text"
                  maxLength={92}
                  value={clip.splitHookBannerText ?? ''}
                  onChange={(e) => onUpdateSplitHookBannerText(e.target.value)}
                  placeholder={autoSplitBannerPlaceholder || 'Auto-derived from clip script'}
                  className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
                />
              </div>
              <div>
                <label htmlFor="split-hook-badge" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
                  Badge
                </label>
                <select
                  id="split-hook-badge"
                  value={currentHookCard.badge || 'dot_amber'}
                  onChange={(e) => updateHookField({ badge: e.target.value as HookCardBadge })}
                  className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2 py-1.5 text-[11.5px] text-[#F1F3F5] outline-none focus:border-[#FACC15] cursor-pointer"
                >
                  <option value="dot_amber">Amber Dot</option>
                  <option value="alert_red">Red Stop</option>
                  <option value="dot_teal">Teal Dot</option>
                  <option value="none">None</option>
                </select>
              </div>
            </div>
          </div>
        )}

        <div>
          <label htmlFor="pill-hook-text" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
            {isSplitMode ? 'Center Pill Caption (seam)' : 'Lower Pill Hook (optional)'}
          </label>
          <input
            id="pill-hook-text"
            type="text"
            maxLength={80}
            value={clip.pillHookText ?? ''}
            onChange={(e) => onUpdatePillHookText(e.target.value)}
            placeholder={
              isSplitMode
                ? 'Leave empty to sync live clip transcript'
                : 'Optional dark rounded pill hook above safe zone'
            }
            className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
          />
        </div>

        {/* Collapsible Full Top Hook Card Editor (used in Blur/Crop/Track) */}
        <div className="border-t border-[#222730] pt-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowHookEditor((prev) => !prev)}
              className="inline-flex min-w-0 items-center gap-1.5 text-left text-[11px] font-medium text-[#CBD5E1] hover:text-[#FACC15] cursor-pointer"
            >
              <span className="truncate">Full Top Hook Card</span>
              {showHookEditor ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#8B94A5]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8B94A5]" />
              )}
            </button>
            <button
              type="button"
              disabled={generatingHookCard}
              onClick={() => {
                setShowHookEditor(true);
                onRegenerateHookCard();
              }}
              data-testid="regenerate-hook-card-btn"
              className="inline-flex items-center gap-1 rounded-md border border-[#222730] bg-[#13161C] px-2 py-0.5 text-[10.5px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/60 hover:text-[#FACC15] disabled:opacity-55 whitespace-nowrap cursor-pointer"
              title="Generate or regenerate hook card from this clip's transcript"
            >
              {generatingHookCard ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3 text-[#FACC15]" />
              )}
              {clip.hookCard ? 'Regenerate' : 'Generate'}
            </button>
          </div>

          {!showHookEditor && clip.hookCard && !isSplitMode && (
            <button
              type="button"
              onClick={() => setShowHookEditor(true)}
              className="mt-1.5 block w-full truncate text-left text-[11px] text-[#8B94A5] hover:text-[#CBD5E1] cursor-pointer"
            >
              {clip.hookCard.headline || clip.hookCard.eyebrow || 'Click to edit card text'}
            </button>
          )}

          {!showHookEditor && !clip.hookCard && !isSplitMode && (
            <p className="mt-1 text-[10.5px] text-[#8B94A5]">
              No card yet for this clip. Click Generate to extract one from its script.
            </p>
          )}

          {hookCardError && (
            <div
              role="alert"
              className="mt-2 flex items-start gap-1.5 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-2 py-1.5 text-[10.5px] text-[#FCA5A5]"
            >
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-[#EF4444]" />
              <span>{hookCardError}</span>
            </div>
          )}

          {showHookEditor && (
            <div className="mt-2.5 space-y-2.5">
              <div>
                <label htmlFor="hook-eyebrow" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
                  Eyebrow Pill (2–4 words)
                </label>
                <input
                  id="hook-eyebrow"
                  type="text"
                  maxLength={52}
                  value={currentHookCard.eyebrow}
                  onChange={(e) => updateHookField({ eyebrow: e.target.value })}
                  placeholder="TRADING ESSENTIALS • RISK MANAGEMENT"
                  className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="hook-headline" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
                    Main Headline (5–7 words)
                  </label>
                  <input
                    id="hook-headline"
                    type="text"
                    maxLength={68}
                    value={currentHookCard.headline}
                    onChange={(e) => updateHookField({ headline: e.target.value })}
                    placeholder="STOP TRADING SMALL TIME FRAMES!"
                    className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
                  />
                </div>
                <div>
                  <label htmlFor="hook-badge" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
                    Badge
                  </label>
                  <select
                    id="hook-badge"
                    value={currentHookCard.badge || 'alert_red'}
                    onChange={(e) => updateHookField({ badge: e.target.value as HookCardBadge })}
                    className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2 py-1.5 text-[11.5px] text-[#F1F3F5] outline-none focus:border-[#FACC15] cursor-pointer"
                  >
                    <option value="alert_red">Red Stop</option>
                    <option value="dot_amber">Amber Dot</option>
                    <option value="dot_teal">Teal Dot</option>
                    <option value="none">None</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="hook-bullet-1" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
                  Takeaway Bullets (1–2 short lines)
                </label>
                <div className="space-y-1.5">
                  <input
                    id="hook-bullet-1"
                    type="text"
                    maxLength={76}
                    value={currentHookCard.bullets?.[0] || ''}
                    onChange={(e) => updateHookBullet(0, e.target.value)}
                    placeholder="Bullet 1: concise rule or number"
                    className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
                  />
                  <input
                    id="hook-bullet-2"
                    type="text"
                    maxLength={76}
                    value={currentHookCard.bullets?.[1] || ''}
                    onChange={(e) => updateHookBullet(1, e.target.value)}
                    aria-label="Takeaway bullet 2"
                    placeholder="Bullet 2 (optional)"
                    className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="hook-callout" className="mb-1 block text-[10.5px] font-medium text-[#CBD5E1]">
                  Bottom Callout Pill
                </label>
                <input
                  id="hook-callout"
                  type="text"
                  maxLength={72}
                  value={currentHookCard.callout}
                  onChange={(e) => updateHookField({ callout: e.target.value })}
                  placeholder="CHHOTE TIME FRAME PE TRADES YAAD NAHI RAHENGE!"
                  className="w-full rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11.5px] text-[#F1F3F5] placeholder-[#4B5563] outline-none focus:border-[#FACC15]"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5 text-[10.5px] text-[#8B94A5]">
                <span>Global default: {config.topHookCardEnabled ? 'ON' : 'OFF'}</span>
                {clip.originalHookCard && (
                  <button
                    type="button"
                    onClick={onResetHookCard}
                    className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-[#FACC15] cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset Card
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <ReelEnhancementsPanel
        clip={clip}
        config={config}
        onConfigChange={onConfigChange}
        onToggleAutoZoom={onToggleAutoZoom}
        onGenerateAutoZoom={onGenerateAutoZoom}
        onUpdateTradeHud={onUpdateTradeHud}
        onAutoDetectTradeHud={onAutoDetectTradeHud}
        onGenerateHookAb={onGenerateHookAb}
        onApplyHookVariation={onApplyHookVariation}
        generatingHooks={generatingHooks}
        onGenerateCaptionPack={onGenerateCaptionPack}
        generatingPack={generatingPack}
        coverCandidates={coverCandidates}
        selectedCoverId={selectedCoverId}
        onSelectCoverId={onSelectCoverId}
        onExtractCovers={onExtractCovers}
        extractingCovers={extractingCovers}
        onDownloadCover={onDownloadCover}
      />

      {/* 9:16 Video Export */}
      <div className="mt-5 border-t border-[#222730] pt-4">
        <div className="mb-2.5 flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-[#F1F3F5]">Export Clip #0{clipIndex + 1}</span>
          <span className="font-mono text-[10px] text-[#8B94A5] truncate">
            {captionExportSummary}
            {hookSuffix}
          </span>
        </div>

        {/* Source tracking status card for THIS clip */}
        {resolvedSource && (
          <div
            data-testid="attached-video-limits"
            className="mb-3 rounded-lg bg-[#0B0D10] p-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[#F1F3F5]">
                  {!isOversizeFull && (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                  )}
                  <span className="truncate">{resolvedSource.name}</span>
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-[#86EFAC] tabular-nums">
                  {isDedicatedTrimmed
                    ? `Clip #0${clipIndex + 1} upload · covers ${formatTimecode(clipResolution.coveredStartSec)}–${formatTimecode(clipResolution.coveredEndSec)}`
                    : clipResolution.status === 'ready_range'
                      ? `Range upload · covers ${formatTimecode(clipResolution.coveredStartSec)}–${formatTimecode(clipResolution.coveredEndSec)}`
                      : isOversizeFull
                        ? `Full source (${formatUploadSizeMb(resolvedSource.sizeBytes)}) over ${formatUploadSizeMb(serverLimits.maxUploadBytes)} limit`
                        : 'Full source covers all matching clips'}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-[#8B94A5] tabular-nums">
                  <span className={fileExceedsMax ? 'text-[#FCA5A5]' : 'text-[#CBD5E1]'}>
                    {formatUploadSizeMb(resolvedSource.sizeBytes)}
                  </span>
                  <span aria-hidden="true"> · </span>
                  Max {formatUploadSizeMb(serverLimits.maxUploadBytes)}
                  <span aria-hidden="true"> · </span>
                  Proxy {formatUploadSizeMb(serverLimits.proxySingleRequestLimitBytes)}/req
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-[#8B94A5] tabular-nums">
                  Export window {formatTimecode(exportWindow.startSec)} → {formatTimecode(exportWindow.endSec)} (
                  {Math.round(exportWindow.durationSec)}s)
                  {fileUsesChunked && <span className="text-[#FACC15]"> · Chunked</span>}
                </div>
                {!isDedicatedTrimmed && resolvedSource.sourceKind === 'full' && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {resolvedSource.cachedOnServer ? (
                      <>
                        <span
                          data-testid="panel-cached-badge"
                          className="inline-flex items-center gap-1 rounded border border-[#22C55E]/40 bg-[#22C55E]/10 px-2 py-0.5 text-[10px] font-semibold text-[#86EFAC]"
                        >
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          Cached on Server · Instant Export
                          {resolvedSource.exportedClipIds && resolvedSource.exportedClipIds.length > 0 && (
                            <span className="font-mono text-[9.5px] opacity-85">
                              · {resolvedSource.exportedClipIds.length} exported
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={() => void onDeleteCachedSource()}
                          data-testid="delete-source-cache-btn"
                          className="inline-flex items-center gap-1 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-2 py-0.5 text-[10px] font-medium text-[#FCA5A5] transition-colors hover:bg-[#EF4444]/20 disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3 shrink-0" />
                          Delete Source from Cache
                        </button>
                      </>
                    ) : (
                      <span className="font-mono text-[9.5px] text-[#8B94A5]">
                        Auto-caches on server after first upload (auto-cleans after all clips or 2h idle)
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={isDedicatedTrimmed ? onTriggerClipUpload : onTriggerUpload}
                  className="rounded border border-[#222730] bg-[#13161C] px-2 py-1 text-[10px] font-medium text-[#CBD5E1] hover:bg-[#1A1E26] cursor-pointer"
                >
                  Replace
                </button>
                <button
                  type="button"
                  onClick={isDedicatedTrimmed ? onClearActiveClipSource : onClearVideo}
                  aria-label={isDedicatedTrimmed ? `Remove Clip ${clipIndex + 1} upload` : 'Remove attached MP4'}
                  className="rounded p-1 text-[#8B94A5] hover:text-[#EF4444] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {fileExceedsMax && (
              <div
                role="alert"
                className="mt-2.5 flex items-start gap-2 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-2.5 py-2 text-[11px] text-[#FCA5A5]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
                <span>
                  {formatUploadSizeMb(resolvedSource.sizeBytes)} exceeds the {formatUploadSizeMb(serverLimits.maxUploadBytes)} ceiling. Trim Clip #0{clipIndex + 1} below (keeps your full source for other clips).
                </span>
              </div>
            )}

            {speedTip && (
              <div
                data-testid="video-speed-tip"
                className="mt-2.5 flex items-start gap-2 rounded-md border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-2.5 py-2 text-[10.5px] leading-snug text-[#FDE68A]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
                <span>{speedTip.message}</span>
              </div>
            )}

            {canTrimFromMaster && (
              <div className="mt-2.5 space-y-1.5">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={onTrimClipToUpload}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/50 hover:text-[#FACC15] disabled:opacity-60 cursor-pointer"
                >
                  <Scissors className="h-3 w-3 text-[#FACC15]" />
                  {isDedicatedTrimmed ? `Re-trim Clip #0${clipIndex + 1}` : `Trim Clip #0${clipIndex + 1} Window to Upload`}
                  {trimPreview && (
                    <span className="font-mono text-[10px] text-[#8B94A5] tabular-nums">
                      ({Math.round(trimPreview.durationSec)}s ±{DEFAULT_TRIM_BUFFER_SEC}s)
                    </span>
                  )}
                </button>

                {multiClipRangePreview && multiClipRangePreview.clipIds.length > 1 && (
                  multiClipRangePreview.exceedsMaxUpload ? (
                    <div
                      data-testid="range-exceeds-limit-panel"
                      className="rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-2.5 text-[11px] text-[#FDE68A]"
                    >
                      <div className="flex items-start gap-1.5 leading-snug">
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
                        <span>
                          Range {selectedRangeLabel} ({formatTimecode(multiClipRangePreview.startSec)}–
                          {formatTimecode(multiClipRangePreview.endSec)}) estimates{' '}
                          <span className="font-mono font-semibold text-[#FEF3C7]">
                            ~{formatBytesCompact(multiClipRangePreview.estimatedBytes)}
                          </span>{' '}
                          (over {formatBytesCompact(serverLimits.maxUploadBytes)} cap).
                        </span>
                      </div>
                      <div className="mt-2 space-y-1.5">
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={onTrimSelectedIndividually}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#F59E0B]/50 bg-[#0B0D10] px-2.5 py-1.5 text-[10.5px] font-semibold text-[#FACC15] transition-colors hover:bg-[#1A1E26] disabled:opacity-50 cursor-pointer"
                        >
                          <Scissors className="h-3 w-3" />
                          Trim Selected Clips Individually ({selectedRangeCount})
                        </button>
                        {autoSplitBatches.length > 1 && autoSplitBatches.every((b) => !b.exceedsMaxUpload) && (
                          <button
                            type="button"
                            disabled={exporting}
                            onClick={onAutoSplitExportBatches}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[10.5px] font-medium text-[#F1F3F5] transition-colors hover:border-[#FACC15]/50 hover:text-[#FACC15] disabled:opacity-50 cursor-pointer"
                          >
                            <Download className="h-3 w-3 text-[#FACC15]" />
                            Auto-Split Into {autoSplitBatches.length} Batches (≤{formatBytesCompact(serverLimits.maxUploadBytes)})
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={onTrimMultiClipRange}
                      data-testid="trim-range-button"
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[10.5px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/40 hover:text-[#F1F3F5] disabled:opacity-50 cursor-pointer"
                    >
                      <Scissors className="h-3 w-3 text-[#FACC15]" />
                      <span>
                        Trim Range {selectedRangeLabel} ({multiClipRangePreview.clipIds.length} clips ·{' '}
                        {formatTimecode(multiClipRangePreview.startSec)}–{formatTimecode(multiClipRangePreview.endSec)} · ~
                        {formatBytesCompact(multiClipRangePreview.estimatedBytes)})
                      </span>
                    </button>
                  )
                )}
              </div>
            )}
          </div>
        )}

        {/* Explicit warning when another clip's trimmed upload is present but THIS clip needs its own source */}
        {isNeedsSource && hasAnyLocalSource && (
          <div
            role="status"
            data-testid="clip-needs-source-panel"
            className="mb-3 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-3 text-xs text-[#FDE68A]"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
              <div className="leading-snug">
                <span className="font-semibold text-[#FEF3C7]">Clip #0{clipIndex + 1} needs full video or clip upload.</span>{' '}
                Your currently attached trimmed segment only covers a different clip and will not be reused here.
              </div>
            </div>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onTriggerClipUpload}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#F59E0B]/45 bg-[#0B0D10] px-2.5 py-1.5 text-[11px] font-medium text-[#F1F3F5] hover:bg-[#1A1E26] cursor-pointer"
              >
                <Upload className="h-3 w-3 text-[#FACC15]" />
                Upload Clip #0{clipIndex + 1}
              </button>
              <button
                type="button"
                onClick={onTriggerUpload}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] hover:text-[#F1F3F5] cursor-pointer"
              >
                <Upload className="h-3 w-3" />
                Attach Full MP4
              </button>
            </div>
          </div>
        )}

        {resolvedSource && exportWindow.adjusted && (
          <div className="mb-3 rounded-lg bg-[#FACC15]/10 px-3 py-2 text-[11px] text-[#FDE047]">
            {exportWindow.note}
          </div>
        )}

        {(exportStatus === 'uploading' || exportStatus === 'trimming') && (
          <div className="mb-2.5">
            <div className="mb-1 flex items-center justify-between text-[10px] font-mono text-[#8B94A5] tabular-nums">
              <span className="truncate">{uploadPhaseLabel || (exportStatus === 'trimming' ? 'Trimming segment...' : 'Uploading...')}</span>
              <span>{uploadProgress}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0B0D10]">
              <div
                className="h-full bg-[#FACC15] transition-all duration-150"
                style={{ width: `${Math.max(4, uploadProgress)}%` }}
              />
            </div>
          </div>
        )}

        <div className="space-y-2">
          <button
            type="button"
            onClick={onDownloadMp4}
            disabled={exporting || fileExceedsMax || (isNeedsSource && hasAnyLocalSource)}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#FACC15] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-[#EAB308] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {isBatchExporting
              ? 'Batch Export Running...'
              : exportStatus === 'checking'
                ? 'Preparing Clip Export...'
                : exportStatus === 'trimming'
                  ? `Trimming Clip... ${uploadProgress}%`
                  : exportStatus === 'uploading'
                    ? uploadPhaseLabel || `Uploading MP4... ${uploadProgress}%`
                    : exportStatus === 'rendering'
                      ? 'Rendering 9:16 Clip...'
                      : exportStatus === 'saving'
                        ? 'Saving MP4...'
                        : fileExceedsMax
                          ? `File Over ${formatBytesCompact(serverLimits.maxUploadBytes)} Limit`
                          : isNeedsSource && hasAnyLocalSource
                            ? 'Needs Full Video or Clip Upload'
                            : config.exportProfile === 'draft'
                              ? 'Download 720p Draft'
                              : 'Download MP4'}
          </button>
          <button
            type="button"
            data-testid="add-to-render-queue-btn"
            onClick={onAddToRenderQueue}
            disabled={fileExceedsMax || (isNeedsSource && hasAnyLocalSource)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#222730] bg-[#0B0D10] px-3 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/55 hover:text-[#FACC15] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-[#FACC15]" />
            Add Clip #0{clipIndex + 1} to Background Queue
          </button>
        </div>

        {/* Inline YouTube cloud-block fallback */}
        {showBlockedPanel && blockedFallback && (
          <div
            role="status"
            data-testid="youtube-blocked-notice"
            className="mt-3 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-3 text-xs text-[#FDE68A]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
                <p className="leading-relaxed">{blockedFallback.message}</p>
              </div>
              <button
                type="button"
                onClick={onDismissBlockedFallback}
                className="text-[10px] font-medium text-[#FDE68A]/80 hover:text-white shrink-0 cursor-pointer"
              >
                Hide
              </button>
            </div>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onDownloadAss}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#F59E0B]/35 bg-[#0B0D10] px-2.5 py-1.5 text-[11px] font-medium text-[#F1F3F5] hover:bg-[#1A1E26] cursor-pointer"
              >
                <Download className="h-3 w-3 text-[#FACC15]" />
                Download .ASS
              </button>
              <button
                type="button"
                onClick={onDownloadSrt}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#F59E0B]/35 bg-[#0B0D10] px-2.5 py-1.5 text-[11px] font-medium text-[#F1F3F5] hover:bg-[#1A1E26] cursor-pointer"
              >
                <Download className="h-3 w-3 text-[#CBD5E1]" />
                Download .SRT
              </button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onTriggerUpload}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#343B48] hover:text-[#F1F3F5] cursor-pointer"
              >
                <Upload className="h-3 w-3 text-[#FACC15]" />
                Attach Full MP4
              </button>
              <button
                type="button"
                onClick={onTriggerClipUpload}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#222730] bg-[#13161C] px-2.5 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#343B48] hover:text-[#F1F3F5] cursor-pointer"
              >
                <Upload className="h-3 w-3" />
                Upload Clip #0{clipIndex + 1}
              </button>
            </div>
            <div className="mt-1.5 text-center font-mono text-[10px] text-[#FDE68A]/75 tabular-nums">
              Max {formatUploadSizeMb(serverLimits.maxUploadBytes)} (auto-chunked over {formatUploadSizeMb(serverLimits.proxySingleRequestLimitBytes)})
            </div>
          </div>
        )}

        {!showBlockedPanel && (
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onDownloadAss}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#222730] bg-[#0B0D10] px-3 py-2 text-xs font-medium text-[#F1F3F5] transition-colors hover:bg-[#1A1E26] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#FACC15]" />
              Export .ASS
            </button>
            <button
              type="button"
              onClick={onDownloadSrt}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#222730] bg-[#0B0D10] px-3 py-2 text-xs font-medium text-[#F1F3F5] transition-colors hover:bg-[#1A1E26] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#8B94A5]" />
              Export .SRT
            </button>
          </div>
        )}

        {!hasAnyLocalSource && !showBlockedPanel && (
          <div className="mt-2.5 flex flex-col items-center gap-1">
            <button
              type="button"
              onClick={onTriggerUpload}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#8B94A5] transition-colors hover:text-[#F1F3F5] cursor-pointer"
            >
              <Upload className="h-3 w-3" />
              Attach Full MP4 (optional)
            </button>
            <span className="font-mono text-[10px] text-[#6B7280] tabular-nums">
              Max {formatUploadSizeMb(serverLimits.maxUploadBytes)} · Chunked over {formatUploadSizeMb(serverLimits.proxySingleRequestLimitBytes)}
            </span>
          </div>
        )}

        {exportError && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
                <span className="leading-relaxed">{exportError}</span>
              </div>
              <button
                type="button"
                onClick={onClearExportError}
                className="text-[11px] font-medium text-[#FCA5A5] hover:text-white shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            {is413Error && canTrimFromMaster && (
              <button
                type="button"
                disabled={exporting}
                onClick={onTrimClipToUpload}
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#EF4444]/40 bg-[#0B0D10] px-2.5 py-1.5 text-[11px] font-medium text-[#F1F3F5] hover:bg-[#1A1E26] cursor-pointer"
              >
                <Scissors className="h-3 w-3 text-[#FACC15]" />
                Trim Clip #0{clipIndex + 1} Window to Upload
              </button>
            )}
          </div>
        )}

        {toastMessage && !exportError && (
          <div role="status" className="mt-3 flex items-center gap-1.5 text-xs font-medium text-[#22C55E]">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{toastMessage}</span>
          </div>
        )}
      </div>
    </aside>
  );
}

