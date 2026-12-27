export type LanguageCode = 'hinglish' | 'hindi' | 'urdu' | 'english';
export type FramingMode = 'blur' | 'crop' | 'smart_track' | 'split_50_50';
export type HighlightColorKey = 'yellow' | 'copper' | 'teal' | 'tdr_editorial';
export type ExportProfile = 'draft' | 'final';
export type SafeZonePlatform = 'all' | 'reels' | 'shorts' | 'tiktok';
export type AppTab = 'studio' | 'clips';

export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SplitLayoutConfig {
  /** Top half (speaker/face) horizontal pan 0..1 */
  topX: number;
  /** Top half (speaker/face) vertical pan 0..1 */
  topY: number;
  /** Top half zoom multiplier 1.0..3.5 */
  topZoom: number;
  /** Bottom half (chart/candles) horizontal pan 0..1 */
  bottomX: number;
  /** Bottom half (chart/candles) vertical pan 0..1 */
  bottomY: number;
  /** Bottom half zoom multiplier 1.0..3.5 */
  bottomZoom: number;
  /** Strip phone status bar, Reels header, right-side UI icons & bottom comment bar on vertical recordings */
  stripSourceUi: boolean;
  /** Draw a clean horizontal divider line between top and bottom halves */
  showDivider: boolean;
  /** Tight normalized webcam/speaker bounding box (0..1) preventing surrounding chart leaks */
  topBounds?: NormalizedRect;
  /** Clean normalized chart bounding box (0..1) trimming outer margins, toolbars, and UI chrome */
  bottomBounds?: NormalizedRect;
}

export type FaceLockSource = 'auto' | 'manual';
export type FaceScanZone = 'reel_clean' | 'cam_bl' | 'cam_br' | 'cam_tr' | 'cam_tl' | 'center';

export interface FaceTrackPoint {
  /** Clip-relative time in seconds (0..clipDuration) */
  t: number;
  /** Top half horizontal pan 0..1 */
  topX: number;
  /** Top half vertical pan 0..1 */
  topY: number;
  /** Top half zoom multiplier 1.0..3.5 */
  topZoom: number;
}

export interface ChartTrackPoint {
  /** Clip-relative time in seconds (0..clipDuration) */
  t: number;
  /** Bottom chart horizontal pan 0..1 */
  bottomX: number;
  /** Bottom chart vertical pan 0..1 */
  bottomY: number;
  /** Bottom chart zoom multiplier 1.0..2.5 */
  bottomZoom: number;
}

export const DEFAULT_SPLIT_LAYOUT: SplitLayoutConfig = {
  topX: 0.5,
  topY: 0.35,
  topZoom: 1.0,
  bottomX: 0.5,
  bottomY: 0.5,
  bottomZoom: 1.0,
  stripSourceUi: true,
  showDivider: true,
};

export interface HighlightPreset {
  key: HighlightColorKey;
  label: string;
  hex: string;
  assColor: string; // &H00BBGGRR&
  description: string;
  secondaryHex: string;
  secondaryAssColor: string;
  surfaceHex: string;
  surfaceAssColor: string;
  borderHex: string;
  borderAssColor: string;
  dividerHex: string;
  dividerFfmpegColor: string;
  bannerTextHex: string;
  bannerTextAssColor: string;
}

export const HIGHLIGHT_PRESETS: Record<HighlightColorKey, HighlightPreset> = {
  yellow: {
    key: 'yellow',
    label: 'Electric Yellow',
    hex: '#FACC15',
    assColor: '&H0015CCFA&',
    description: 'High-contrast creator pop (default)',
    secondaryHex: '#22C55E',
    secondaryAssColor: '&H005EC522&',
    surfaceHex: '#100D0B',
    surfaceAssColor: '&H000B0D10&',
    borderHex: '#FFFFFF',
    borderAssColor: '&H00FFFFFF&',
    dividerHex: '#FFFFFF',
    dividerFfmpegColor: 'white@0.88',
    bannerTextHex: '#FACC15',
    bannerTextAssColor: '&H0015CCFA&',
  },
  copper: {
    key: 'copper',
    label: 'Copper',
    hex: '#F97316',
    assColor: '&H001673F9&',
    description: 'Warm amber energy punch',
    secondaryHex: '#FACC15',
    secondaryAssColor: '&H0015CCFA&',
    surfaceHex: '#14100D',
    surfaceAssColor: '&H000D1014&',
    borderHex: '#FDBA74',
    borderAssColor: '&H0074BAFD&',
    dividerHex: '#FDBA74',
    dividerFfmpegColor: '0xFDBA74@0.88',
    bannerTextHex: '#F97316',
    bannerTextAssColor: '&H001673F9&',
  },
  teal: {
    key: 'teal',
    label: 'Teal',
    hex: '#14B8A6',
    assColor: '&H00A6B814&',
    description: 'Crisp studio cyan-teal highlight',
    secondaryHex: '#FACC15',
    secondaryAssColor: '&H0015CCFA&',
    surfaceHex: '#0B1416',
    surfaceAssColor: '&H0016140B&',
    borderHex: '#5EEAD4',
    borderAssColor: '&H00D4EA5E&',
    dividerHex: '#5EEAD4',
    dividerFfmpegColor: '0x5EEAD4@0.88',
    bannerTextHex: '#14B8A6',
    bannerTextAssColor: '&H00A6B814&',
  },
  tdr_editorial: {
    key: 'tdr_editorial',
    label: 'TDR_FX Editorial',
    hex: '#B87333',
    assColor: '&H003373B8&',
    description: 'Sage (#C5CDB5), Petrol Teal (#164E46) & Burnt Copper (#B87333)',
    secondaryHex: '#C5CDB5',
    secondaryAssColor: '&H00B5CDC5&',
    surfaceHex: '#164E46',
    surfaceAssColor: '&H00464E16&',
    borderHex: '#C5CDB5',
    borderAssColor: '&H00B5CDC5&',
    dividerHex: '#C5CDB5',
    dividerFfmpegColor: '0xC5CDB5@0.92',
    bannerTextHex: '#C5CDB5',
    bannerTextAssColor: '&H00B5CDC5&',
  },
};

export type HookCardBadge = 'none' | 'alert_red' | 'dot_amber' | 'dot_teal';

export interface TopHookCard {
  /** 2-4 words uppercase eyebrow pill (e.g. "TRADING ESSENTIALS • RISK MANAGEMENT") */
  eyebrow: string;
  /** Max 5-7 words bold uppercase headline */
  headline: string;
  /** 1-2 short scannable takeaway bullet lines */
  bullets: string[];
  /** Short punchy bottom callout pill line */
  callout: string;
  /** Optional status indicator icon (rendered via vector shape in FFmpeg — zero emoji dependency) */
  badge?: HookCardBadge;
  /** Optional per-clip override; falls back to global StudioConfig.topHookCardEnabled */
  enabled?: boolean;
}

export type ReelCategory =
  | 'trade_execution'
  | 'psychology_mindset'
  | 'trade_breakdown'
  | 'best_moments';

export interface ClipSubSegment {
  id: string;
  /** Source video start timestamp in seconds */
  startSec: number;
  /** Source video end timestamp in seconds */
  endSec: number;
  /** Optional short label (e.g. "Entry", "Punchline", "TP Hit") */
  label?: string;
}

export type TradeDirection = 'LONG' | 'SHORT';
export type TradeHudPosition = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';

export interface TradeHudConfig {
  enabled: boolean;
  pair: string;
  direction: TradeDirection;
  outcome: string;
  position?: TradeHudPosition;
}

export type HookVariationStyle = 'curiosity' | 'number_shock' | 'direct_value';

export interface HookVariation {
  id: string;
  style: HookVariationStyle;
  label: string;
  banner: string;
  pill: string;
  headline: string;
}

export interface CaptionTitlePack {
  titles: string[];
  captionBody: string;
  hashtags: string[];
  timestamps: string[];
  generatedAt?: string;
}

export interface RenderQueueItem {
  id: string;
  clipId: string;
  clipTitle: string;
  clipIndex: number;
  profile: ExportProfile;
  status: 'queued' | 'rendering' | 'done' | 'failed' | 'cancelled';
  phase: string;
  progress: number;
  filename?: string;
  error?: string;
}

export interface StudioConfig {
  language: LanguageCode;
  framingMode: FramingMode;
  highlightColor: HighlightColorKey;
  targetClips: number;
  safeMarginPx: number;
  wordsPerGroup: number;
  captionsEnabled: boolean;
  highlightWords: boolean;
  topHookCardEnabled: boolean;
  pillCaptionsEnabled: boolean;
  categoryWiseReels?: boolean;
  jumpCutsDefault?: boolean;
  /** Feature 1: Dynamic auto-zoom keyframes for speaker & chart */
  autoZoomDefault?: boolean;
  /** Feature 2: Safe-zone hairline platform preset */
  safeZonePlatform?: SafeZonePlatform;
  /** Feature 3: Audio polish (silenceremove + loudnorm) during FFmpeg export */
  audioPolishEnabled?: boolean;
  /** Feature 7: Highlight high-signal trading terms & numbers with color pop */
  smartKeywordsEnabled?: boolean;
  /** Feature 7b: Subtle preview emoji badges on trading keywords (never tofu in FFmpeg) */
  smartEmojiEnabled?: boolean;
  /** Feature 11: Draft (720x1280 ultrafast) vs Final HD (1080x1920) export profile */
  exportProfile?: ExportProfile;
  splitLayout: SplitLayoutConfig;
}

export const DEFAULT_CONFIG: StudioConfig = {
  language: 'hinglish',
  framingMode: 'blur',
  highlightColor: 'yellow',
  targetClips: 8,
  safeMarginPx: 280,
  wordsPerGroup: 4,
  captionsEnabled: true,
  highlightWords: true,
  topHookCardEnabled: true,
  pillCaptionsEnabled: true,
  categoryWiseReels: true,
  jumpCutsDefault: true,
  autoZoomDefault: false,
  safeZonePlatform: 'all',
  audioPolishEnabled: false,
  smartKeywordsEnabled: true,
  smartEmojiEnabled: false,
  exportProfile: 'final',
  splitLayout: DEFAULT_SPLIT_LAYOUT,
};

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface WordTimestamp {
  word: string;
  startSec: number;
  endSec: number;
}

export interface ViralClip {
  id: string;
  startSec: number;
  endSec: number;
  title: string;
  hookLine: string;
  viralityScore: number;
  reason: string;
  editedTranscript: string;
  words: WordTimestamp[];
  speakerStyle: 'two_speaker' | 'solo';
  /** Trading livestream category for targeted multi-reel generation & filtering */
  category?: ReelCategory;
  /** Ordered source-video sub-segments for Smart Jump-Cut Stitching */
  segments?: ClipSubSegment[];
  /** Toggle multi-segment jump-cut stitching ON/OFF (falls back to single [startSec, endSec]) */
  jumpCutsEnabled?: boolean;
  /** Show subtle cut badge/flash on stitch boundaries in preview and FFmpeg export */
  showCutBadge?: boolean;
  /** Preserved initial clip-relative metadata for Reset Timing */
  originalStartSec?: number;
  originalEndSec?: number;
  originalTranscript?: string;
  originalWords?: WordTimestamp[];
  originalSegments?: ClipSubSegment[];
  /** Auto-generated & user-editable Top Hook Card overlay */
  hookCard?: TopHookCard;
  /** Initial generated hook card preserved for quick reset */
  originalHookCard?: TopHookCard;
  /** Optional per-clip display preferences restored when loading the clip */
  framingMode?: FramingMode;
  highlightColor?: HighlightColorKey;
  /** Optional per-clip Split 50/50 crop framing overrides */
  splitLayout?: SplitLayoutConfig;
  /** Optional per-clip pill caption toggle override */
  pillCaptionsEnabled?: boolean;
  /** Optional editable center/lower rounded pill hook line (if empty, syncs live clip transcript) */
  pillHookText?: string;
  /** Optional editable top hook banner text used in Split 50/50 mode */
  splitHookBannerText?: string;
  /** Source of current Split 50/50 top-half speaker lock ('auto' or 'manual' override) */
  faceLockSource?: FaceLockSource;
  /** Winning webcam/speaker zone from auto-scan or preset */
  faceDetectedZone?: FaceScanZone;
  /** Auto-scan confidence 0..1 */
  faceConfidence?: number;
  /** Optional smooth clip-relative keyframes for moving speaker framing */
  faceTrack?: FaceTrackPoint[];
  /** Object URL / source identifier last auto-scanned for this clip */
  faceScannedForUrl?: string;
  /** Feature 1: Per-clip dynamic auto-zoom toggle + keyframes for chart/face */
  autoZoomEnabled?: boolean;
  chartTrack?: ChartTrackPoint[];
  /** Feature 8: Bottom-chart corner Trade Outcome Mini-HUD */
  tradeHud?: TradeHudConfig;
  /** Feature 9: Multi-hook A/B variations (Curiosity, Number/Shock, Direct Value) */
  hookVariations?: HookVariation[];
  selectedHookVariationId?: string;
  /** Feature 5: Auto-generated caption, title, hashtags, and summary pack */
  captionPack?: CaptionTitlePack;
}

export interface VideoProject {
  videoId: string;
  url: string;
  title: string;
  durationSec: number;
  segments: TranscriptSegment[];
  clips: ViralClip[];
  analyzedAt: string;
  isSample?: boolean;
  chunksProcessed?: number;
}

export type UploadedSourceKind = 'full' | 'trimmed_clip' | 'trimmed_range';

export interface UploadedVideoState {
  file: File;
  objectUrl: string;
  name: string;
  sizeBytes: number;
  durationSec: number;
  hasAudio: boolean;
  width: number;
  height: number;
  serverToken?: string;
  /** Deterministic fingerprint ID for reusable server-side source cache */
  sourceId?: string;
  /** True when the full source is cached on the server for instant multi-clip exports */
  cachedOnServer?: boolean;
  /** Clip IDs downloaded from this cached source in the current session */
  exportedClipIds?: string[];
  /** Start timestamp (in original video seconds) represented by 0s of this file after client-side trimming */
  sourceOffsetSec?: number;
  /** Explicit end timestamp (in original video seconds) covered by this file */
  coveredEndSec?: number;
  isTrimmedSegment?: boolean;
  /** Distinguishes full source videos from per-clip trimmed segments or multi-clip range uploads */
  sourceKind?: UploadedSourceKind;
  /** Clip IDs explicitly bound to this trimmed upload (prevents reusing #3's segment for #1/#2/#4) */
  scopedClipIds?: string[];
}

export type ClipSourceMap = Record<string, UploadedVideoState>;

export type ClipSourceStatus =
  | 'ready_full'
  | 'ready_trimmed'
  | 'ready_range'
  | 'oversize_full'
  | 'needs_source';

export interface ResolvedClipSource {
  status: ClipSourceStatus;
  source: UploadedVideoState | null;
  relStartSec: number;
  relEndSec: number;
  coveredStartSec: number;
  coveredEndSec: number;
  reason: string;
}

export interface ServerUploadLimits {
  ffmpegAvailable: boolean;
  geminiConfigured?: boolean;
  sourceCacheCount?: number;
  sourceCacheBytes?: number;
  maxUploadBytes: number;
  proxySingleRequestLimitBytes: number;
  chunkSizeBytes: number;
  chunkedUploadSupported: boolean;
  sourceCacheTtlMs?: number;
}

