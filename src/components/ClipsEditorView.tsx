import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  Highlighter,
  LayoutTemplate,
  ListPlus,
  Loader2,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Scissors,
  Type,
  Upload,
  User,
  Users,
  Volume2,
  VolumeX,
  X,
  Youtube,
} from 'lucide-react';
import type {
  CaptionTitlePack,
  ClipSourceMap,
  ClipSubSegment,
  HookVariation,
  ReelCategory,
  RenderQueueItem,
  ResolvedClipSource,
  SafeZonePlatform,
  ServerUploadLimits,
  SplitLayoutConfig,
  StudioConfig,
  TopHookCard,
  TradeHudConfig,
  UploadedVideoState,
  VideoProject,
  ViralClip,
} from '../types.ts';
import { DEFAULT_SPLIT_LAYOUT, HIGHLIGHT_PRESETS } from '../types.ts';
import type { SelectVideoOptions } from '../App.tsx';
import {
  clampExportWindow,
  computeMultiClipRangeWindow,
  computeSplitCropRect,
  DEFAULT_TRIM_BUFFER_SEC,
  estimateTrimmedSegmentBytes,
  formatBytesCompact,
  formatHttpExportFailureMessage,
  formatSelectedClipIndicesLabel,
  formatUploadLimitError,
  generateAutoZoomKeyframes,
  getSplitPresetLayout,
  interpolateChartTrack,
  interpolateFaceTrack,
  isMissingCachedSourceError,
  type MultiClipRangeWindow,
  resolveClipSource,
  sanitizeChartTrack,
  sanitizeSplitLayout,
  splitClipsIntoSizedBatches,
  type SplitPresetKey,
} from '../utils/exportHelpers.ts';
import {
  checkServerSourceCache,
  computeFileFingerprintSourceId,
  extractFilenameFromContentDisposition,
  HttpExportError,
  triggerBlobDownload,
  uploadVideoWithProgress,
} from '../utils/exportClient.ts';
import { trimVideoSegmentInBrowser } from '../utils/clientTrim.ts';
import {
  alignWordsToDuration,
  buildWordsFromSegments,
  classifySmartTradingKeyword,
  formatTimecode,
  generateAssSubtitle,
  generateSrtSubtitle,
  groupWordsIntoLines,
  normalizeClipWords,
  resyncWordsOnTrim,
  slugifyFilename,
  triggerTextDownload,
} from '../utils/subtitles.ts';
import {
  CaptionEditorPanel,
  type CaptionEditorMode,
  type YouTubeBlockedFallback,
} from './CaptionEditorPanel.tsx';
import {
  PillCaptionOverlay,
  SplitHookBannerOverlay,
  TopHookCardOverlay,
} from './TopHookCardOverlay.tsx';
import { SafeZoneHairlines } from './SafeZoneHairlines.tsx';
import { TradeHudOverlay } from './TradeHudOverlay.tsx';
import { RenderQueueDrawer } from './RenderQueueDrawer.tsx';
import { YouTubeSyncedPlayer, type YouTubeSyncedPlayerHandle } from './YouTubeSyncedPlayer.tsx';
import {
  downloadCoverDataUrl,
  extractCoverCandidatesFromVideo,
  notifyQueueFinished,
  playCompletionChime,
  requestBrowserNotificationPermission,
  type CoverCandidate,
} from '../utils/coverPicker.ts';
import {
  getSplitHookBannerText,
  getSuggestedPillHookFromScript,
  inferTradeHudFromClip,
  isHookCardActiveForClip,
  isSplitHookBannerActive,
  sanitizeTopHookCard,
  sanitizeTradeHud,
} from '../utils/hookCard.ts';
import { scanVideoForSpeakerFace } from '../utils/faceScanner.ts';
import {
  buildStitchedFaceTrack,
  computeClipOuterBounds,
  getClipOutputDuration,
  getEffectiveClipSegments,
  getReelCategoryMeta,
  getSegmentCutPoints,
  getStitchedDuration,
  inferCategoryFromClip,
  isMultiSegmentClipActive,
  mapStitchedToSourceTime,
  MAX_JUMP_CUT_SEGMENTS,
  REEL_CATEGORY_ORDER,
  remapClipWordsToStitched,
  sanitizeClipSubSegments,
  suggestJumpCutSegmentsFromTranscript,
} from '../utils/jumpCuts.ts';

const TWO_SPEAKER_IMG = '/src/assets/images/podcast_two_speakers_1798255852068.jpg';
const SOLO_CREATOR_IMG = '/src/assets/images/solo_creator_studio_1798255853066.jpg';

type PreviewSource = 'local' | 'youtube' | 'simulator';

interface BatchExportProgress {
  running: boolean;
  total: number;
  completed: number;
  currentIndex: number;
  currentClipId: string;
  currentTitle: string;
  phase: string;
  stoppedEarly?: boolean;
  skippedCount?: number;
  failed: Array<{ clipId: string; index: number; title?: string; error: string }>;
}

interface ClipsEditorViewProps {
  project: VideoProject | null;
  config: StudioConfig;
  onConfigChange: (next: StudioConfig) => void;
  onUpdateClip: (clipId: string, updater: (clip: ViralClip) => ViralClip) => void;
  onGoToStudio: () => void;
  uploadedVideo: UploadedVideoState | null;
  clipSources: ClipSourceMap;
  serverLimits: ServerUploadLimits;
  onSelectVideoFile: (file: File, opts?: SelectVideoOptions) => Promise<void>;
  onTriggerUpload: () => void;
  onTriggerClipUpload: (clipId: string) => void;
  onClearVideo: () => void;
  onClearClipSource: (clipId: string) => void;
  onServerVideoUploaded: (
    info: {
      token: string;
      durationSec: number;
      width: number;
      height: number;
      hasAudio: boolean;
      sourceId?: string;
      cachedOnServer?: boolean;
      exportedClipIds?: string[];
    },
    targetClipId?: string
  ) => void;
  onInvalidateServerToken: (targetClipId?: string) => void;
  onSourceClipExported: (clipId: string, opts?: { autoDeleted?: boolean; sourceId?: string }) => void;
  onDeleteCachedSource: () => Promise<void> | void;
}

export function ClipsEditorView({
  project,
  config,
  onConfigChange,
  onUpdateClip,
  onGoToStudio,
  uploadedVideo,
  clipSources,
  serverLimits,
  onSelectVideoFile,
  onTriggerUpload,
  onTriggerClipUpload,
  onClearVideo,
  onClearClipSource,
  onServerVideoUploaded,
  onInvalidateServerToken,
  onSourceClipExported,
  onDeleteCachedSource,
}: ClipsEditorViewProps) {
  const hasRealYouTube = Boolean(
    project?.videoId &&
      /^[a-zA-Z0-9_-]{11}$/.test(project.videoId) &&
      !project.isSample
  );
  const hasAnyLocalSource = Boolean(uploadedVideo || Object.keys(clipSources).length > 0);
  const canTrimFromMaster = Boolean(uploadedVideo && uploadedVideo.sourceKind !== 'trimmed_clip');

  const clips = project?.clips ?? [];
  const [categoryFilter, setCategoryFilter] = useState<'all' | ReelCategory>('all');
  const [selectedId, setSelectedId] = useState<string>(() => clips[0]?.id ?? '');
  useEffect(() => {
    if (clips.length === 0) {
      setSelectedId('');
      return;
    }
    if (!clips.some((c) => c.id === selectedId)) {
      setSelectedId(clips[0].id);
    }
  }, [clips, selectedId]);
  const activeClip = useMemo(() => {
    if (clips.length === 0) return null;
    return clips.find((c) => c.id === selectedId) || clips[0];
  }, [clips, selectedId]);
  const activeClipIndex = useMemo(() => {
    if (!activeClip) return 0;
    const idx = clips.findIndex((c) => c.id === activeClip.id);
    return idx >= 0 ? idx : 0;
  }, [clips, activeClip]);

  const categoryCounts = useMemo(() => {
    const counts: Record<'all' | ReelCategory, number> = {
      all: clips.length,
      trade_execution: 0,
      psychology_mindset: 0,
      trade_breakdown: 0,
      best_moments: 0,
    };
    for (const c of clips) {
      counts[inferCategoryFromClip(c)] += 1;
    }
    return counts;
  }, [clips]);

  const filteredClips = useMemo(() => {
    if (categoryFilter === 'all') return clips;
    return clips.filter((c) => inferCategoryFromClip(c) === categoryFilter);
  }, [clips, categoryFilter]);

  const clipResolutions = useMemo(() => {
    const map: Record<string, ResolvedClipSource> = {};
    for (const c of clips) {
      const descriptor = isMultiSegmentClipActive(c)
        ? (() => {
            const outer = computeClipOuterBounds(getEffectiveClipSegments(c));
            return { id: c.id, startSec: outer.startSec, endSec: outer.endSec };
          })()
        : c;
      map[c.id] = resolveClipSource(descriptor, uploadedVideo, clipSources, serverLimits.maxUploadBytes);
    }
    return map;
  }, [clips, uploadedVideo, clipSources, serverLimits.maxUploadBytes]);

  const emptyResolution: ResolvedClipSource = {
    status: 'needs_source',
    source: null,
    relStartSec: 0,
    relEndSec: 30,
    coveredStartSec: 0,
    coveredEndSec: 0,
    reason: 'Needs full video or clip upload',
  };

  const activeClipResolution = activeClip ? clipResolutions[activeClip.id] || emptyResolution : emptyResolution;
  const activeLocalVideo = activeClipResolution.source;
  const hasLocalVideo = Boolean(activeLocalVideo?.objectUrl);

  const readyClips = useMemo(
    () =>
      clips.filter((c) => {
        const s = clipResolutions[c.id]?.status;
        return s === 'ready_full' || s === 'ready_trimmed' || s === 'ready_range';
      }),
    [clips, clipResolutions]
  );

  const missingClips = useMemo(
    () =>
      clips.filter((c) => {
        const s = clipResolutions[c.id]?.status;
        return s === 'needs_source' || s === 'oversize_full';
      }),
    [clips, clipResolutions]
  );

  const readyFilteredClips = useMemo(
    () =>
      filteredClips.filter((c) => {
        const s = clipResolutions[c.id]?.status;
        return s === 'ready_full' || s === 'ready_trimmed' || s === 'ready_range';
      }),
    [filteredClips, clipResolutions]
  );

  // Default trim selection to ONLY the active clip's exact window for fast uploads
  const [selectedRangeIds, setSelectedRangeIds] = useState<string[]>([]);
  useEffect(() => {
    if (clips.length === 0) {
      setSelectedRangeIds([]);
      return;
    }
    setSelectedRangeIds((prev) => {
      const validPrev = prev.filter((id) => clips.some((c) => c.id === id));
      if (validPrev.length > 0) return validPrev;
      return [clips[0].id];
    });
  }, [project?.videoId, clips]);

  const allClipIds = useMemo(() => clips.map((c) => c.id), [clips]);

  const selectedRangeClips = useMemo(() => {
    const picked = clips.filter((c) => selectedRangeIds.includes(c.id));
    if (picked.length > 0) return picked;
    // Fallback to first 4 missing clips if user cleared selection completely
    if (missingClips.length > 0) return missingClips.slice(0, Math.min(4, missingClips.length));
    return clips.slice(0, Math.min(4, clips.length));
  }, [clips, selectedRangeIds, missingClips]);

  const selectedRangeLabel = useMemo(
    () =>
      formatSelectedClipIndicesLabel(
        selectedRangeClips.map((c) => c.id),
        allClipIds
      ),
    [selectedRangeClips, allClipIds]
  );

  const multiClipRangePreview = useMemo(() => {
    if (!uploadedVideo || !canTrimFromMaster || selectedRangeClips.length < 2) return null;
    return computeMultiClipRangeWindow(
      selectedRangeClips,
      uploadedVideo.durationSec,
      DEFAULT_TRIM_BUFFER_SEC,
      serverLimits.maxUploadBytes
    );
  }, [uploadedVideo, canTrimFromMaster, selectedRangeClips, serverLimits.maxUploadBytes]);

  const autoSplitBatches = useMemo<MultiClipRangeWindow[]>(() => {
    if (!uploadedVideo || !canTrimFromMaster || selectedRangeClips.length < 2) return [];
    return splitClipsIntoSizedBatches(
      selectedRangeClips,
      uploadedVideo.durationSec,
      DEFAULT_TRIM_BUFFER_SEC,
      serverLimits.maxUploadBytes
    );
  }, [uploadedVideo, canTrimFromMaster, selectedRangeClips, serverLimits.maxUploadBytes]);

  const toggleRangeClipSelection = (clipId: string) => {
    setSelectedRangeIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId]
    );
  };

  const defaultSource: PreviewSource = hasLocalVideo ? 'local' : hasRealYouTube ? 'youtube' : 'simulator';
  const [previewMode, setPreviewMode] = useState<PreviewSource>(defaultSource);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [showSafeZone, setShowSafeZone] = useState(true);

  const [editorMode, setEditorMode] = useState<CaptionEditorMode>('script');
  const [draftCaption, setDraftCaption] = useState('');
  const [syncingCaptions, setSyncingCaptions] = useState(false);
  const [toastMessage, setToastMessage] = useState('');

  const [exportStatus, setExportStatus] = useState<'idle' | 'checking' | 'trimming' | 'uploading' | 'rendering' | 'saving'>('idle');
  const [exportingClipId, setExportingClipId] = useState<string>('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadPhaseLabel, setUploadPhaseLabel] = useState('');
  const [exportError, setExportError] = useState('');
  const [blockedFallback, setBlockedFallback] = useState<YouTubeBlockedFallback | null>(null);
  const [batchProgress, setBatchProgress] = useState<BatchExportProgress | null>(null);
  const [ytReady, setYtReady] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [generatingHookCard, setGeneratingHookCard] = useState(false);
  const [hookCardError, setHookCardError] = useState('');
  const [measuredVideoDims, setMeasuredVideoDims] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [faceScanning, setFaceScanning] = useState(false);
  const [faceScanProgress, setFaceScanProgress] = useState(0);
  const [faceScanLabel, setFaceScanLabel] = useState('');
  const [generatingHooks, setGeneratingHooks] = useState(false);
  const [generatingPack, setGeneratingPack] = useState(false);
  const [extractingCovers, setExtractingCovers] = useState(false);
  const [coverCandidatesByClip, setCoverCandidatesByClip] = useState<Record<string, CoverCandidate[]>>({});
  const [selectedCoverByClip, setSelectedCoverByClip] = useState<Record<string, string>>({});
  const [renderQueue, setRenderQueue] = useState<RenderQueueItem[]>([]);
  const [queueRunning, setQueueRunning] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );

  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);
  const ytRef = useRef<YouTubeSyncedPlayerHandle | null>(null);
  const localFgVideoRef = useRef<HTMLVideoElement | null>(null);
  const localBgVideoRef = useRef<HTMLVideoElement | null>(null);
  const editorSectionRef = useRef<HTMLDivElement | null>(null);
  const batchCancelRef = useRef(false);
  const exportLockRef = useRef(false);
  const queueRef = useRef<RenderQueueItem[]>([]);
  const queueCancelRef = useRef(false);
  const queueLoopActiveRef = useRef(false);
  const queueTokenCacheRef = useRef<Map<string, { token: string; durationSec: number }>>(new Map());
  const queueAbortRef = useRef<AbortController | null>(null);
  const clipResolutionsRef = useRef(clipResolutions);
  const clipSourcesRef = useRef(clipSources);
  const clipsRef = useRef(clips);
  queueRef.current = renderQueue;
  clipResolutionsRef.current = clipResolutions;
  clipSourcesRef.current = clipSources;
  clipsRef.current = clips;
  const faceScanAbortRef = useRef<AbortController | null>(null);
  const activePlaybackSegIdxRef = useRef(0);
  const [activeYtSegIdx, setActiveYtSegIdx] = useState(0);

  useEffect(() => {
    setThumbFailed(false);
  }, [project?.videoId]);

  useEffect(() => {
    if (hasLocalVideo) {
      setPreviewMode('local');
      setBlockedFallback(null);
    } else if (hasRealYouTube) {
      setPreviewMode('youtube');
    } else {
      setPreviewMode('simulator');
    }
  }, [hasLocalVideo, hasRealYouTube, activeLocalVideo?.objectUrl, project?.videoId]);

  const activeSegments = useMemo(
    () => (activeClip ? getEffectiveClipSegments(activeClip) : []),
    [activeClip?.id, activeClip?.startSec, activeClip?.endSec, activeClip?.segments, activeClip?.jumpCutsEnabled]
  );
  const isJumpCutActive = useMemo(
    () => (activeClip ? isMultiSegmentClipActive(activeClip) : false),
    [activeClip?.id, activeClip?.startSec, activeClip?.endSec, activeClip?.segments, activeClip?.jumpCutsEnabled]
  );
  const activeCutPoints = useMemo(
    () => (isJumpCutActive ? getSegmentCutPoints(activeSegments) : []),
    [isJumpCutActive, activeSegments]
  );
  const clipDuration = activeClip ? getStitchedDuration(activeSegments) : 30;
  const activeOuterBounds = useMemo(
    () =>
      activeSegments.length > 0
        ? computeClipOuterBounds(activeSegments)
        : { startSec: activeClip?.startSec ?? 0, endSec: activeClip?.endSec ?? 30, spanSec: clipDuration },
    [activeSegments, activeClip?.startSec, activeClip?.endSec, clipDuration]
  );

  // Always normalize active clip words into stitched clip-relative [0, clipDuration]
  const normalizedClipWords = useMemo(() => {
    if (!activeClip) return [];
    if (isJumpCutActive) {
      if (Array.isArray(activeClip.words) && activeClip.words.length > 0) {
        const lastEnd = activeClip.words[activeClip.words.length - 1].endSec;
        if (lastEnd <= clipDuration + 0.75) {
          return normalizeClipWords(activeClip.words, 0, clipDuration, activeClip.editedTranscript);
        }
      }
      return remapClipWordsToStitched(activeClip, project?.segments).words;
    }
    return normalizeClipWords(activeClip.words, activeClip.startSec, activeClip.endSec, activeClip.editedTranscript);
  }, [
    activeClip?.id,
    activeClip?.words,
    activeClip?.startSec,
    activeClip?.endSec,
    activeClip?.editedTranscript,
    activeClip?.segments,
    activeClip?.jumpCutsEnabled,
    isJumpCutActive,
    clipDuration,
    project?.segments,
  ]);

  // Load clip cleanly (restores exact start/end, captions, and optional per-clip framing/highlight settings)
  const handleLoadClip = (clipId: string) => {
    const target = clips.find((c) => c.id === clipId);
    if (!target) return;
    activePlaybackSegIdxRef.current = 0;
    setActiveYtSegIdx(0);
    setSelectedId(target.id);
    setDraftCaption(target.editedTranscript);
    setCurrentTime(0);
    setIsPlaying(false);
    setToastMessage('');
    setExportError('');
    if (target.framingMode || target.highlightColor || target.splitLayout) {
      onConfigChange({
        ...config,
        framingMode: target.framingMode || config.framingMode,
        highlightColor: target.highlightColor || config.highlightColor,
        splitLayout: target.splitLayout
          ? sanitizeSplitLayout(target.splitLayout)
          : config.splitLayout,
      });
    }
  };

  useEffect(() => {
    if (activeClip) {
      activePlaybackSegIdxRef.current = 0;
      setActiveYtSegIdx(0);
      setSelectedId(activeClip.id);
      setDraftCaption(activeClip.editedTranscript);
      setCurrentTime(0);
      setIsPlaying(false);
      setToastMessage('');
      setExportError('');
      setHookCardError('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClip?.id]);

  const exportWindow = useMemo(() => {
    if (!activeClip || !activeLocalVideo) {
      return {
        startSec: activeOuterBounds.startSec,
        endSec: activeOuterBounds.endSec,
        durationSec: clipDuration,
        adjusted: false,
        note: '',
      };
    }
    const offset = activeLocalVideo.sourceOffsetSec ?? 0;
    const relStart = Math.max(0, activeOuterBounds.startSec - offset);
    const relEnd = Math.max(relStart + 0.5, activeOuterBounds.endSec - offset);
    const clamped = clampExportWindow(relStart, relEnd, activeLocalVideo.durationSec);
    if (isJumpCutActive) {
      return {
        ...clamped,
        durationSec: clipDuration,
      };
    }
    return clamped;
  }, [
    activeClip?.id,
    activeOuterBounds.startSec,
    activeOuterBounds.endSec,
    activeLocalVideo?.durationSec,
    activeLocalVideo?.sourceOffsetSec,
    clipDuration,
    isJumpCutActive,
  ]);

  const isSourceShorterThanClip = useMemo(() => {
    if (previewMode !== 'local' || !hasLocalVideo || !activeLocalVideo || !activeClip || activeLocalVideo.durationSec <= 0) {
      return false;
    }
    const offset = activeLocalVideo.sourceOffsetSec ?? 0;
    const rawRelStart = Math.max(0, activeOuterBounds.startSec - offset);
    return rawRelStart >= activeLocalVideo.durationSec - 0.5;
  }, [previewMode, hasLocalVideo, activeLocalVideo, activeClip, activeOuterBounds.startSec]);

  const activePlaybackDuration =
    previewMode === 'local' && hasLocalVideo
      ? isJumpCutActive
        ? clipDuration
        : exportWindow.durationSec
      : clipDuration;

  const firstSegStartRel = useMemo(() => {
    if (!activeLocalVideo) return 0;
    const offset = activeLocalVideo.sourceOffsetSec ?? 0;
    const first = activeSegments[0];
    if (!first) return exportWindow.startSec;
    return Math.max(0, Math.min(Math.max(0, activeLocalVideo.durationSec - 0.2), first.startSec - offset));
  }, [activeLocalVideo, activeSegments, exportWindow.startSec]);

  // Seek local video pair cleanly to first segment start on clip/video change
  useEffect(() => {
    if (previewMode !== 'local' || !hasLocalVideo) return;
    activePlaybackSegIdxRef.current = 0;
    setCurrentTime(0);
    setIsPlaying(false);
    const fg = localFgVideoRef.current;
    const bg = localBgVideoRef.current;
    if (fg) {
      fg.pause();
      try {
        fg.currentTime = firstSegStartRel;
      } catch {
        // ignore before metadata
      }
    }
    if (bg) {
      bg.pause();
      try {
        bg.currentTime = firstSegStartRel;
      } catch {
        // ignore before metadata
      }
    }
  }, [previewMode, hasLocalVideo, activeClip?.id, firstSegStartRel, activeLocalVideo?.objectUrl]);

  // Preserve playback offset when toggling Blur Fill <-> Crop
  useEffect(() => {
    if (previewMode !== 'local' || !hasLocalVideo) return;
    const target = exportWindow.startSec + currentTime;
    const fg = localFgVideoRef.current;
    const bg = localBgVideoRef.current;
    if (fg) {
      try {
        fg.currentTime = target;
      } catch {
        // ignore
      }
      if (isPlaying) fg.play().catch(() => {});
    }
    if (bg) {
      try {
        bg.currentTime = target;
      } catch {
        // ignore
      }
      if (isPlaying) bg.play().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.framingMode]);

  const runFaceScanForClip = async (targetClip: ViralClip, force = false) => {
    const res = clipResolutions[targetClip.id];
    const source = res?.source;
    if (!source?.objectUrl) return;
    if (!force) {
      if (targetClip.faceLockSource === 'manual') return;
      if (targetClip.faceScannedForUrl === source.objectUrl && targetClip.faceLockSource === 'auto') {
        return;
      }
    }

    faceScanAbortRef.current?.abort();
    const controller = new AbortController();
    faceScanAbortRef.current = controller;

    setFaceScanning(true);
    setFaceScanProgress(4);
    setFaceScanLabel('Scanning clip frames...');

    const offset = source.sourceOffsetSec ?? 0;
    const segs = getEffectiveClipSegments(targetClip);
    const outer = computeClipOuterBounds(segs);
    const relStart = Math.max(0, outer.startSec - offset);
    const relEnd = Math.max(relStart + 0.5, outer.endSec - offset);
    const scanWin = clampExportWindow(relStart, relEnd, source.durationSec);

    try {
      const result = await scanVideoForSpeakerFace({
        objectUrl: source.objectUrl,
        relStartSec: scanWin.startSec,
        relEndSec: scanWin.endSec,
        currentLayout: targetClip.splitLayout || config.splitLayout,
        signal: controller.signal,
        onProgress: (pct, label) => {
          if (controller.signal.aborted) return;
          setFaceScanProgress(pct);
          setFaceScanLabel(label);
        },
      });
      if (controller.signal.aborted) return;

      const cleanLayout = sanitizeSplitLayout(result.layout);
      onUpdateClip(targetClip.id, (prev) => ({
        ...prev,
        splitLayout: cleanLayout,
        faceLockSource: result.status === 'locked' ? 'auto' : prev.faceLockSource,
        faceDetectedZone: result.zone,
        faceConfidence: result.confidence,
        faceTrack: result.faceTrack,
        faceScannedForUrl: source.objectUrl,
      }));
      onConfigChange({
        ...config,
        splitLayout: cleanLayout,
      });
      if (result.note) {
        setToastMessage(result.note);
        window.setTimeout(() => {
          setToastMessage((prev) => (prev === result.note ? '' : prev));
        }, 3500);
      }
    } catch {
      // Non-fatal: leave current layout intact
    } finally {
      if (faceScanAbortRef.current === controller) {
        faceScanAbortRef.current = null;
        setFaceScanning(false);
        setFaceScanProgress(0);
        setFaceScanLabel('');
      }
    }
  };

  // Automatically scan and lock onto speaker/webcam when entering Split 50/50 without a manual lock
  useEffect(() => {
    if (config.framingMode !== 'split_50_50' || !activeClip || !hasLocalVideo || !activeLocalVideo?.objectUrl) {
      return;
    }
    if (activeClip.faceLockSource === 'manual') return;
    if (activeClip.faceScannedForUrl === activeLocalVideo.objectUrl) return;
    void runFaceScanForClip(activeClip, false);
    return () => {
      faceScanAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.framingMode, activeClip?.id, activeLocalVideo?.objectUrl]);

  // Smooth manual timer ONLY when in simulator mode or when YT IFrame API isn't ready
  useEffect(() => {
    const usesManualTimer =
      previewMode === 'simulator' || (previewMode === 'youtube' && !ytReady);

    if (!usesManualTimer || !isPlaying || !activeClip) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return;
    }

    lastFrameRef.current = performance.now();
    const tick = (now: number) => {
      const dt = (now - lastFrameRef.current) / 1000;
      lastFrameRef.current = now;
      setCurrentTime((prev) => {
        const next = prev + dt;
        return next >= activePlaybackDuration ? 0 : next;
      });
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [previewMode, ytReady, isPlaying, activePlaybackDuration, activeClip?.id]);

  // Preview words strictly normalized to [0, activePlaybackDuration]
  const previewWords = useMemo(() => {
    if (normalizedClipWords.length === 0) return [];
    const lastEnd = normalizedClipWords[normalizedClipWords.length - 1]?.endSec || activePlaybackDuration;
    if (
      previewMode === 'local' &&
      !isSourceShorterThanClip &&
      Math.abs(lastEnd - activePlaybackDuration) > 0.75 &&
      Math.abs(clipDuration - activePlaybackDuration) > 0.75
    ) {
      // Source MP4 ended slightly before clip tail so playback window was clamped — scale smoothly to match audio
      return alignWordsToDuration(
        normalizedClipWords.map((w) => w.word).join(' '),
        activePlaybackDuration
      );
    }
    return normalizedClipWords;
  }, [normalizedClipWords, previewMode, isSourceShorterThanClip, activePlaybackDuration, clipDuration]);

  // Active word group using shared groupWordsIntoLines helper (matches .ASS / .SRT / editor exactly)
  const activeCaptionGroup = useMemo(() => {
    if (!activeClip || previewWords.length === 0) return { words: [], activeIdx: -1 };
    let globalIdx = previewWords.findIndex((w) => currentTime >= w.startSec && currentTime < w.endSec);
    if (globalIdx === -1) {
      globalIdx = currentTime >= previewWords[previewWords.length - 1].endSec ? previewWords.length - 1 : 0;
    }
    const groups = groupWordsIntoLines(previewWords, config.wordsPerGroup);
    const activeGroup = groups.find((g) => globalIdx >= g.startWordIdx && globalIdx <= g.endWordIdx) || groups[0];
    if (!activeGroup) return { words: [], activeIdx: -1 };
    return {
      words: activeGroup.words,
      activeIdx: Math.max(0, globalIdx - activeGroup.startWordIdx),
    };
  }, [activeClip, previewWords, currentTime, config.wordsPerGroup]);

  // Simulated smooth EMA speaker pan for smart_track simulator mode
  const objectPositionX = useMemo(() => {
    if (!activeClip || config.framingMode !== 'smart_track') return 50;
    if (activeClip.speakerStyle === 'solo') {
      return 50 + Math.sin(currentTime * 0.45) * 1.8;
    }
    const phase = (currentTime % 11) / 11;
    if (phase < 0.42) return 24;
    if (phase < 0.5) {
      const t = (phase - 0.42) / 0.08;
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      return 24 + (76 - 24) * eased;
    }
    if (phase < 0.92) return 76;
    const t = (phase - 0.92) / 0.08;
    const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    return 76 - (76 - 24) * eased;
  }, [activeClip, config.framingMode, currentTime]);

  if (!project || clips.length === 0 || !activeClip) {
    return (
      <div className="mx-auto flex max-w-[760px] flex-col items-center justify-center px-6 py-24 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-[#222730] bg-[#13161C]">
          <Scissors className="h-5 w-5 text-[#FACC15]" />
        </div>
        <h2 className="text-xl font-semibold text-[#F1F3F5]">No viral clips loaded yet</h2>
        <p className="mt-2 max-w-md text-sm text-[#8B94A5]">
          Open Studio to load a transcript and analyze viral clips, or attach your MP4 first.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onGoToStudio}
            className="rounded-lg bg-[#FACC15] px-5 py-2.5 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-[#EAB308] cursor-pointer"
          >
            Paste YouTube URL in Studio
          </button>
        </div>
      </div>
    );
  }

  const preset = HIGHLIGHT_PRESETS[config.highlightColor];
  const imgSrc = activeClip.speakerStyle === 'solo' ? SOLO_CREATOR_IMG : TWO_SPEAKER_IMG;
  const bottomMarginPct = (config.safeMarginPx / 1920) * 100;
  const ytThumbUrl = hasRealYouTube ? `https://i.ytimg.com/vi/${project.videoId}/hqdefault.jpg` : '';

  const showToast = (msg: string, ms = 3000) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? '' : prev));
    }, ms);
  };

  const handleTogglePlay = () => {
    if (previewMode === 'local' && hasLocalVideo && localFgVideoRef.current) {
      const fg = localFgVideoRef.current;
      const bg = localBgVideoRef.current;
      if (fg.paused) {
        const offset = activeLocalVideo?.sourceOffsetSec ?? 0;
        if (isJumpCutActive && activeSegments.length >= 2) {
          const curIdx = Math.min(activePlaybackSegIdxRef.current, activeSegments.length - 1);
          const seg = activeSegments[curIdx];
          const segStart = Math.max(0, seg.startSec - offset);
          const segEnd = Math.max(segStart + 0.5, seg.endSec - offset);
          if (fg.currentTime < segStart - 0.1 || fg.currentTime >= segEnd - 0.15) {
            activePlaybackSegIdxRef.current = 0;
            fg.currentTime = firstSegStartRel;
            if (bg) bg.currentTime = firstSegStartRel;
          }
        } else if (fg.currentTime < exportWindow.startSec || fg.currentTime >= exportWindow.endSec - 0.15) {
          fg.currentTime = exportWindow.startSec;
          if (bg) bg.currentTime = exportWindow.startSec;
        }
        fg.play().catch(() => {});
        bg?.play().catch(() => {});
        setIsPlaying(true);
      } else {
        fg.pause();
        bg?.pause();
        setIsPlaying(false);
      }
      return;
    }

    if (previewMode === 'youtube' && ytReady && ytRef.current) {
      if (isPlaying) {
        ytRef.current.pause();
      } else {
        ytRef.current.play();
      }
      return;
    }

    setIsPlaying((p) => !p);
  };

  const handleRestart = () => {
    activePlaybackSegIdxRef.current = 0;
    setActiveYtSegIdx(0);
    setCurrentTime(0);
    setIsPlaying(false);
    if (previewMode === 'local' && hasLocalVideo && localFgVideoRef.current) {
      localFgVideoRef.current.pause();
      localFgVideoRef.current.currentTime = firstSegStartRel;
      if (localBgVideoRef.current) {
        localBgVideoRef.current.pause();
        localBgVideoRef.current.currentTime = firstSegStartRel;
      }
    } else if (previewMode === 'youtube' && ytReady && ytRef.current) {
      ytRef.current.pause();
      ytRef.current.seekToOffset(0);
    }
  };

  const handleScrub = (nextOffset: number) => {
    const safeOffset = Math.max(0, Math.min(activePlaybackDuration, nextOffset));
    setCurrentTime(safeOffset);
    if (isJumpCutActive && activeSegments.length >= 2) {
      const mapped = mapStitchedToSourceTime(activeSegments, safeOffset);
      activePlaybackSegIdxRef.current = mapped.segmentIndex;
      if (previewMode === 'local' && hasLocalVideo && localFgVideoRef.current) {
        const srcOffset = activeLocalVideo?.sourceOffsetSec ?? 0;
        const target = Math.max(0, mapped.sourceSec - srcOffset);
        localFgVideoRef.current.currentTime = target;
        if (localBgVideoRef.current) localBgVideoRef.current.currentTime = target;
      } else if (previewMode === 'youtube' && ytReady && ytRef.current) {
        setActiveYtSegIdx(mapped.segmentIndex);
        ytRef.current.seekToOffset(mapped.segLocalOffsetSec);
      }
      return;
    }
    if (previewMode === 'local' && hasLocalVideo && localFgVideoRef.current) {
      const target = exportWindow.startSec + safeOffset;
      localFgVideoRef.current.currentTime = target;
      if (localBgVideoRef.current) localBgVideoRef.current.currentTime = target;
    } else if (previewMode === 'youtube' && ytReady && ytRef.current) {
      ytRef.current.seekToOffset(safeOffset);
    }
  };

  const handleLocalTimeUpdate = () => {
    const fg = localFgVideoRef.current;
    if (!fg) return;

    if (isJumpCutActive && activeSegments.length >= 2) {
      const srcOffset = activeLocalVideo?.sourceOffsetSec ?? 0;
      let segIdx = Math.min(activePlaybackSegIdxRef.current, activeSegments.length - 1);
      const seg = activeSegments[segIdx];
      const segRelStart = Math.max(0, seg.startSec - srcOffset);
      const segRelEnd = Math.max(segRelStart + 0.5, seg.endSec - srcOffset);

      if (fg.currentTime >= segRelEnd - 0.04) {
        if (segIdx < activeSegments.length - 1) {
          segIdx += 1;
          activePlaybackSegIdxRef.current = segIdx;
          const nextSeg = activeSegments[segIdx];
          const nextStart = Math.max(0, nextSeg.startSec - srcOffset);
          try {
            fg.currentTime = nextStart;
            if (localBgVideoRef.current) localBgVideoRef.current.currentTime = nextStart;
          } catch {
            // ignore seek race
          }
          let acc = 0;
          for (let i = 0; i < segIdx; i++) acc += Math.max(0, activeSegments[i].endSec - activeSegments[i].startSec);
          setCurrentTime(Math.min(clipDuration, acc));
          return;
        }
        fg.pause();
        activePlaybackSegIdxRef.current = 0;
        fg.currentTime = firstSegStartRel;
        if (localBgVideoRef.current) {
          localBgVideoRef.current.pause();
          localBgVideoRef.current.currentTime = firstSegStartRel;
        }
        setCurrentTime(0);
        setIsPlaying(false);
        return;
      }

      let accBefore = 0;
      for (let i = 0; i < segIdx; i++) accBefore += Math.max(0, activeSegments[i].endSec - activeSegments[i].startSec);
      const localOffset = Math.max(0, Math.min(segRelEnd - segRelStart, fg.currentTime - segRelStart));
      setCurrentTime(Math.min(clipDuration, accBefore + localOffset));
    } else {
      if (fg.currentTime >= exportWindow.endSec) {
        fg.pause();
        fg.currentTime = exportWindow.startSec;
        if (localBgVideoRef.current) {
          localBgVideoRef.current.pause();
          localBgVideoRef.current.currentTime = exportWindow.startSec;
        }
        setCurrentTime(0);
        setIsPlaying(false);
        return;
      }
      const offset = Math.max(0, Math.min(exportWindow.durationSec, fg.currentTime - exportWindow.startSec));
      setCurrentTime(offset);
    }

    const bg = localBgVideoRef.current;
    if (bg && Math.abs(bg.currentTime - fg.currentTime) > 0.1) {
      try {
        bg.currentTime = fg.currentTime;
      } catch {
        // ignore seek race
      }
    }
  };

  const handleLocalSeeked = () => {
    const fg = localFgVideoRef.current;
    const bg = localBgVideoRef.current;
    if (!fg || !bg) return;
    if (Math.abs(bg.currentTime - fg.currentTime) > 0.05) {
      try {
        bg.currentTime = fg.currentTime;
      } catch {
        // ignore seek race
      }
    }
  };

  const handleAdjustBounds = (field: 'startSec' | 'endSec', nextVal: number) => {
    if (!Number.isFinite(nextVal)) return;
    const safeVal = Math.max(0, Number(nextVal.toFixed(1)));
    const nextStart =
      field === 'startSec'
        ? Math.min(safeVal, Math.max(0, activeClip.endSec - 0.5))
        : activeClip.startSec;
    const nextEnd =
      field === 'endSec' ? Math.max(nextStart + 0.5, safeVal) : activeClip.endSec;
    const resynced = resyncWordsOnTrim(
      activeClip.startSec,
      activeClip.endSec,
      nextStart,
      nextEnd,
      activeClip.words,
      activeClip.editedTranscript,
      project.segments
    );
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      startSec: nextStart,
      endSec: nextEnd,
      words: resynced.words,
      editedTranscript: resynced.editedTranscript,
    }));
    setDraftCaption(resynced.editedTranscript);
    setCurrentTime(0);
  };

  const handleLineTextEdit = (lineIndex: number, nextLineText: string) => {
    const groups = groupWordsIntoLines(normalizedClipWords, config.wordsPerGroup);
    const targetGroup = groups[lineIndex];
    if (!targetGroup) return;

    const replacementTokens = nextLineText
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0);
    const lineDur = Math.max(0.2, targetGroup.endSec - targetGroup.startSec);
    const replacementWords =
      replacementTokens.length > 0
        ? alignWordsToDuration(replacementTokens.join(' '), lineDur, targetGroup.startSec)
        : [];

    const nextWords = [
      ...normalizedClipWords.slice(0, targetGroup.startWordIdx),
      ...replacementWords,
      ...normalizedClipWords.slice(targetGroup.endWordIdx + 1),
    ];
    const nextTranscript = nextWords.map((w) => w.word).join(' ');
    setDraftCaption(nextTranscript);
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      editedTranscript: nextTranscript,
      words: nextWords,
    }));
  };

  const handleApplyAndSync = () => {
    const cleaned = draftCaption.trim();
    if (!cleaned) {
      setExportError('Enter caption text before syncing, or switch Captions to OFF.');
      return;
    }
    setExportError('');
    setSyncingCaptions(true);
    const syncedWords = normalizeClipWords(
      alignWordsToDuration(cleaned, clipDuration),
      0,
      clipDuration,
      cleaned
    );
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      editedTranscript: cleaned,
      words: syncedWords,
      framingMode: config.framingMode,
      highlightColor: config.highlightColor,
    }));
    window.setTimeout(() => {
      setSyncingCaptions(false);
      showToast('Captions synced to clip timeline (00:00 → end)');
    }, 180);
  };

  const applySegmentListUpdate = (nextRaw: ClipSubSegment[], enabled: boolean, toast?: string) => {
    const clean = sanitizeClipSubSegments(nextRaw, {
      minBoundSec: 0,
      maxSegments: MAX_JUMP_CUT_SEGMENTS,
    });
    const fallbackSegs =
      clean.length > 0
        ? clean
        : [
            {
              id: `seg_1_${Math.round(activeClip.startSec)}`,
              startSec: activeClip.startSec,
              endSec: activeClip.endSec,
              label: 'Main',
            },
          ];
    const draftForRemap = {
      ...activeClip,
      segments: fallbackSegs,
      jumpCutsEnabled: enabled,
    };
    const remapped = remapClipWordsToStitched(draftForRemap, project.segments);
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      segments: fallbackSegs,
      jumpCutsEnabled: enabled,
      words: remapped.words,
      editedTranscript: remapped.editedTranscript,
    }));
    setDraftCaption(remapped.editedTranscript);
    activePlaybackSegIdxRef.current = 0;
    setActiveYtSegIdx(0);
    setCurrentTime(0);
    if (toast) showToast(toast);
  };

  const handleToggleJumpCuts = (enabled: boolean) => {
    if (enabled) {
      const existing =
        activeClip.segments && activeClip.segments.length >= 2
          ? activeClip.segments
          : suggestJumpCutSegmentsFromTranscript(activeClip, project.segments, 2.0);
      applySegmentListUpdate(
        existing,
        true,
        existing.length >= 2
          ? `Smart Jump-Cuts ON (${existing.length} segments)`
          : 'Smart Jump-Cuts ON — add or split segments below'
      );
      return;
    }
    const singleDraft = { ...activeClip, jumpCutsEnabled: false };
    const remapped = remapClipWordsToStitched(singleDraft, project.segments);
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      jumpCutsEnabled: false,
      words: remapped.words,
      editedTranscript: remapped.editedTranscript,
    }));
    setDraftCaption(remapped.editedTranscript);
    activePlaybackSegIdxRef.current = 0;
    setActiveYtSegIdx(0);
    setCurrentTime(0);
    showToast('Switched to single-range clip');
  };

  const handleToggleCutBadge = (enabled: boolean) => {
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      showCutBadge: enabled,
    }));
  };

  const handleAutoSplitJumpCuts = () => {
    const suggested = suggestJumpCutSegmentsFromTranscript(activeClip, project.segments, 2.0);
    if (suggested.length < 2) {
      // Fallback: split midpoint in two so user can quickly trim out the middle
      const mid = (activeClip.startSec + activeClip.endSec) / 2;
      const gap = Math.min(2, Math.max(0.5, (activeClip.endSec - activeClip.startSec) * 0.08));
      const fallbackSplit: ClipSubSegment[] = [
        {
          id: `seg_1_${Math.round(activeClip.startSec)}`,
          startSec: Number(activeClip.startSec.toFixed(1)),
          endSec: Number(Math.max(activeClip.startSec + 0.5, mid - gap).toFixed(1)),
          label: 'Part 1',
        },
        {
          id: `seg_2_${Math.round(mid + gap)}`,
          startSec: Number(Math.min(activeClip.endSec - 0.5, mid + gap).toFixed(1)),
          endSec: Number(activeClip.endSec.toFixed(1)),
          label: 'Part 2',
        },
      ];
      applySegmentListUpdate(fallbackSplit, true, 'Split into 2 parts (no long silence detected)');
      return;
    }
    applySegmentListUpdate(suggested, true, `Auto-split into ${suggested.length} jump-cut segments`);
  };

  const handleAddSubSegment = () => {
    if (activeSegments.length >= MAX_JUMP_CUT_SEGMENTS) return;
    const last = activeSegments[activeSegments.length - 1];
    const nextStart = Number((last ? last.endSec + 2 : activeClip.startSec).toFixed(1));
    const maxCap = project.durationSec > nextStart + 1 ? project.durationSec : nextStart + 15;
    const nextEnd = Number(Math.min(maxCap, nextStart + 10).toFixed(1));
    const added: ClipSubSegment = {
      id: `seg_${Date.now().toString(36)}_${activeSegments.length + 1}`,
      startSec: nextStart,
      endSec: Math.max(nextStart + 0.5, nextEnd),
      label: `Part ${activeSegments.length + 1}`,
    };
    applySegmentListUpdate([...activeSegments, added], true, `Added segment #${activeSegments.length + 1}`);
  };

  const handleRemoveSubSegment = (segId: string) => {
    if (activeSegments.length <= 1) return;
    const next = activeSegments.filter((s) => s.id !== segId);
    applySegmentListUpdate(next, next.length >= 2, 'Removed segment');
  };

  const handleUpdateSubSegment = (
    segId: string,
    patch: Partial<Pick<ClipSubSegment, 'startSec' | 'endSec' | 'label'>>
  ) => {
    const next = activeSegments.map((s) => {
      if (s.id !== segId) return s;
      const startSec =
        typeof patch.startSec === 'number' && Number.isFinite(patch.startSec)
          ? Math.max(0, Number(patch.startSec.toFixed(1)))
          : s.startSec;
      const endSec =
        typeof patch.endSec === 'number' && Number.isFinite(patch.endSec)
          ? Math.max(startSec + 0.5, Number(patch.endSec.toFixed(1)))
          : Math.max(startSec + 0.5, s.endSec);
      const label = typeof patch.label === 'string' ? patch.label.slice(0, 32) : s.label;
      return { ...s, startSec, endSec, label };
    });
    if (typeof patch.label === 'string' && patch.startSec === undefined && patch.endSec === undefined) {
      onUpdateClip(activeClip.id, (prev) => ({ ...prev, segments: next }));
      return;
    }
    applySegmentListUpdate(next, true);
  };

  const handleMoveSubSegment = (segId: string, direction: 'up' | 'down') => {
    const idx = activeSegments.findIndex((s) => s.id === segId);
    if (idx === -1) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= activeSegments.length) return;
    const next = [...activeSegments];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    applySegmentListUpdate(next, true, 'Reordered segments');
  };

  const handleResetTiming = () => {
    setExportError('');
    setSyncingCaptions(true);
    const origStart = activeClip.originalStartSec ?? activeClip.startSec;
    const origEnd = activeClip.originalEndSec ?? activeClip.endSec;
    const origSegs = activeClip.originalSegments ? [...activeClip.originalSegments] : undefined;
    const restoreJumpCuts = Boolean(origSegs && origSegs.length >= 2);
    const origText = activeClip.originalTranscript ?? (draftCaption.trim() || activeClip.editedTranscript);
    const targetDur = restoreJumpCuts ? getStitchedDuration(origSegs!) : Math.max(0.5, origEnd - origStart);
    const resetWords =
      activeClip.originalWords && activeClip.originalWords.length > 0
        ? normalizeClipWords(activeClip.originalWords, 0, targetDur, origText)
        : restoreJumpCuts
          ? remapClipWordsToStitched(
              { ...activeClip, segments: origSegs, jumpCutsEnabled: true, words: [], editedTranscript: origText },
              project.segments
            ).words
          : project.segments.length > 0
            ? buildWordsFromSegments(project.segments, origStart, origEnd, origText)
            : alignWordsToDuration(origText, targetDur);

    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      startSec: origStart,
      endSec: origEnd,
      segments: origSegs,
      jumpCutsEnabled: restoreJumpCuts,
      editedTranscript: origText,
      words: normalizeClipWords(resetWords, 0, targetDur, origText),
    }));
    setDraftCaption(origText);
    activePlaybackSegIdxRef.current = 0;
    setActiveYtSegIdx(0);
    setCurrentTime(0);
    window.setTimeout(() => {
      setSyncingCaptions(false);
      showToast('Timing reset to original clip-relative sync');
    }, 180);
  };

  const getClipForSubtitleExport = (targetClip: ViralClip = activeClip): ViralClip => {
    const isActive = targetClip.id === activeClip.id;
    const multiOn = isMultiSegmentClipActive(targetClip);
    const dur = getClipOutputDuration(targetClip);
    const latestText = isActive ? draftCaption.trim() || targetClip.editedTranscript : targetClip.editedTranscript;
    const sameText = latestText === targetClip.editedTranscript.trim();
    const baseWords = isActive
      ? normalizedClipWords
      : multiOn
        ? remapClipWordsToStitched(targetClip, project.segments).words
        : normalizeClipWords(targetClip.words, targetClip.startSec, targetClip.endSec, targetClip.editedTranscript);
    const words = sameText ? normalizeClipWords(baseWords, 0, dur, latestText) : alignWordsToDuration(latestText, dur);
    return {
      ...targetClip,
      startSec: 0,
      endSec: dur,
      editedTranscript: latestText,
      words,
    };
  };

  const handleDownloadAss = (targetClip: ViralClip = activeClip) => {
    const clipForExport = getClipForSubtitleExport(targetClip);
    const ass = generateAssSubtitle(
      clipForExport,
      config.highlightColor,
      config.safeMarginPx,
      config.wordsPerGroup,
      undefined,
      config.highlightWords,
      config.smartKeywordsEnabled !== false
    );
    triggerTextDownload(`${slugifyFilename(targetClip.title)}.ass`, ass, 'text/plain;charset=utf-8');
    showToast('Downloaded .ASS subtitle');
  };

  const handleDownloadSrt = (targetClip: ViralClip = activeClip) => {
    const clipForExport = getClipForSubtitleExport(targetClip);
    const srt = generateSrtSubtitle(clipForExport, config.wordsPerGroup);
    triggerTextDownload(`${slugifyFilename(targetClip.title)}.srt`, srt, 'text/plain;charset=utf-8');
    showToast('Downloaded .SRT subtitle');
  };

  const saveVideoResponseAsDownload = async (
    resp: Response,
    fallbackTitle: string,
    clipIdForRecord: string = activeClip.id
  ) => {
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('video/')) {
      const text = await resp.text().catch(() => '');
      throw new HttpExportError(
        resp.status,
        formatHttpExportFailureMessage(
          resp.status,
          text,
          `Unexpected export response type (${contentType || 'unknown'})`
        )
      );
    }
    setExportStatus('saving');
    let arrayBuf: ArrayBuffer;
    try {
      arrayBuf = await resp.arrayBuffer();
    } catch (readErr) {
      throw new HttpExportError(
        resp.status,
        `Download stream interrupted (HTTP ${resp.status}): ${readErr instanceof Error ? readErr.message : 'Read error'}`
      );
    }
    if (arrayBuf.byteLength === 0) {
      throw new HttpExportError(500, 'Downloaded video buffer was empty. Please retry export.');
    }
    const blob = new Blob([arrayBuf], { type: 'video/mp4' });
    const profileTag = config.exportProfile === 'draft' ? '_720p_draft.mp4' : '_9x16.mp4';
    const fallbackName = `${slugifyFilename(fallbackTitle)}${profileTag}`;
    const filename = extractFilenameFromContentDisposition(
      resp.headers.get('content-disposition'),
      fallbackName
    );
    triggerBlobDownload(blob, filename);
    showToast(`Saved ${filename} (${formatBytesCompact(blob.size)})`, 5500);
  };

  const exportSingleClipWithSource = async (
    targetClip: ViralClip,
    source: UploadedVideoState,
    tokenCache?: Map<string, { token: string; durationSec: number }>,
    opts?: { onPhase?: (phase: string, pct?: number) => void; targetClipIdForToken?: string; signal?: AbortSignal }
  ): Promise<{ filename: string; bytes: number; autoDeleted?: boolean }> => {
    if (source.sizeBytes > serverLimits.maxUploadBytes) {
      throw new HttpExportError(
        413,
        formatUploadLimitError({
          status: 413,
          fileSizeBytes: source.sizeBytes,
          maxUploadBytes: serverLimits.maxUploadBytes,
          proxyLimitBytes: serverLimits.proxySingleRequestLimitBytes,
        })
      );
    }

    const sourceKind = source.sourceKind || (source.isTrimmedSegment ? 'trimmed_clip' : 'full');
    const targetClipIdForToken = opts?.targetClipIdForToken;
    const clipIdForScope = targetClipIdForToken || targetClip.id;
    const scopedClipIds =
      sourceKind === 'trimmed_clip'
        ? source.scopedClipIds && source.scopedClipIds.length > 0
          ? source.scopedClipIds
          : [clipIdForScope]
        : source.scopedClipIds || [];
    const resolvedSourceId =
      sourceKind === 'full'
        ? source.sourceId || (source.file ? await computeFileFingerprintSourceId(source.file) : undefined)
        : undefined;
    const scopeMeta = {
      sourceKind,
      scopedClipIds,
      sourceOffsetSec: source.sourceOffsetSec ?? 0,
      sourceId: resolvedSourceId,
      expectedClipIds: sourceKind === 'full' ? clips.map((c) => c.id) : [],
    };

    const cacheKey = source.objectUrl;
    const cached = tokenCache?.get(cacheKey);
    let token = cached?.token || source.serverToken;
    let serverDuration = cached?.durationSec || source.durationSec;

    // Always verify disk existence for a cached full sourceId before invoking FFmpeg,
    // even if a stale client serverToken or cachedOnServer flag was set earlier.
    if (scopeMeta.sourceKind === 'full' && scopeMeta.sourceId && (!token || !cached)) {
      setExportStatus('checking');
      setUploadPhaseLabel('Verifying cached source on disk...');
      opts?.onPhase?.('Verifying cached source on disk...', 5);
      const hit = await checkServerSourceCache({
        sourceId: scopeMeta.sourceId,
        fileSize: source.sizeBytes,
        expectedClipIds: scopeMeta.expectedClipIds,
      });
      if (hit.cached && hit.info?.token) {
        token = hit.info.token;
        serverDuration = hit.info.durationSec || source.durationSec;
        tokenCache?.set(cacheKey, { token, durationSec: serverDuration });
        onServerVideoUploaded(hit.info, targetClipIdForToken);
      } else if (token) {
        token = undefined;
        tokenCache?.delete(cacheKey);
        onInvalidateServerToken(targetClipIdForToken);
        opts?.onPhase?.(`Cached sourceId ${scopeMeta.sourceId} missing on disk · Re-uploading...`, 7);
      }
    }

    if (!token) {
      if (!source.file || source.file.size === 0) {
        throw new HttpExportError(
          404,
          scopeMeta.sourceId
            ? `Cached sourceId "${scopeMeta.sourceId}" is missing on disk and no local MP4 file is available to re-upload.`
            : 'Source MP4 file is missing or empty; please attach the video file again.'
        );
      }
      setExportStatus('uploading');
      setUploadPhaseLabel('Uploading source...');
      opts?.onPhase?.('Uploading source...', 8);
      const info = await uploadVideoWithProgress(
        source.file,
        (pct, label) => {
          setUploadProgress(pct);
          if (label) setUploadPhaseLabel(label);
          opts?.onPhase?.(label || `Uploading (${pct}%)`, Math.max(8, Math.round(pct * 0.55)));
        },
        serverLimits,
        scopeMeta,
        opts?.signal
      );
      token = info.token;
      serverDuration = info.durationSec || source.durationSec;
      tokenCache?.set(cacheKey, { token, durationSec: serverDuration });
      onServerVideoUploaded(info, targetClipIdForToken);
    }

    const isActive = targetClip.id === activeClip.id;
    const targetMultiSeg = isMultiSegmentClipActive(targetClip);
    const targetSegs = getEffectiveClipSegments(targetClip);
    const targetClipDur = getStitchedDuration(targetSegs);
    const latestText = isActive
      ? draftCaption.trim() || targetClip.editedTranscript
      : targetClip.editedTranscript;
    const baseWords = targetMultiSeg
      ? remapClipWordsToStitched(targetClip, project.segments).words
      : isActive
        ? normalizedClipWords
        : normalizeClipWords(targetClip.words, targetClip.startSec, targetClip.endSec, targetClip.editedTranscript);
    const wordsSource =
      latestText === targetClip.editedTranscript.trim()
        ? baseWords
        : alignWordsToDuration(latestText, targetClipDur);

    const executeExport = async (activeToken: string, durSec: number): Promise<Response> => {
      const offset = source.sourceOffsetSec ?? 0;
      const relMultiSegs = targetMultiSeg
        ? targetSegs
            .map((s) => ({
              ...s,
              startSec: Math.max(0, s.startSec - offset),
              endSec: Math.max(0.5, s.endSec - offset),
            }))
            .filter((s) => (durSec > 0 ? s.startSec < durSec && s.endSec > s.startSec : s.endSec > s.startSec))
        : [];
      const useMulti = targetMultiSeg && relMultiSegs.length >= 2;
      const outer = computeClipOuterBounds(
        useMulti
          ? relMultiSegs
          : [
              {
                startSec: Math.max(0, targetClip.startSec - offset),
                endSec: Math.max(0.5, targetClip.endSec - offset),
              },
            ]
      );
      const win = useMulti
        ? { startSec: outer.startSec, endSec: outer.endSec, durationSec: getStitchedDuration(relMultiSegs) }
        : clampExportWindow(outer.startSec, outer.endSec, durSec);
      const clipWords =
        Math.abs(win.durationSec - targetClipDur) > 0.75
          ? alignWordsToDuration(latestText, win.durationSec)
          : normalizeClipWords(wordsSource, 0, win.durationSec, latestText);
      const rawFaceTrack =
        !targetClip.autoZoomEnabled && targetClip.faceLockSource === 'manual'
          ? []
          : targetClip.faceTrack || [];
      const exportFaceTrack =
        useMulti && rawFaceTrack.length > 0
          ? buildStitchedFaceTrack(rawFaceTrack, outer.startSec + offset, targetSegs)
          : rawFaceTrack;
      const exportChartTrack = targetClip.autoZoomEnabled
        ? sanitizeChartTrack(targetClip.chartTrack, win.durationSec, 12)
        : [];
      const activeProfile = config.exportProfile === 'draft' ? 'draft' : 'final';

      setExportStatus('rendering');
      setUploadProgress(100);
      setUploadPhaseLabel(activeProfile === 'draft' ? 'Rendering 720p draft...' : 'Rendering 9:16 clip...');
      opts?.onPhase?.(activeProfile === 'draft' ? 'Rendering 720p draft...' : 'Rendering 9:16 clip...', 72);

      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      opts?.signal?.addEventListener('abort', onOuterAbort, { once: true });
      const timer = window.setTimeout(() => controller.abort(), 200000);
      try {
        try {
          return await fetch('/api/export-mp4', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token: activeToken,
              sourceId: scopeMeta.sourceKind === 'full' ? scopeMeta.sourceId : undefined,
              expectedClipIds: scopeMeta.expectedClipIds,
              clipId: targetClip.id,
              strictBounds: scopeMeta.sourceKind !== 'full',
              startSec: win.startSec,
              endSec: win.endSec,
              segments: useMulti ? relMultiSegs : undefined,
              jumpCutsEnabled: useMulti,
              showCutBadge: targetClip.showCutBadge !== false,
              framingMode: targetClip.framingMode || config.framingMode,
              highlightColor: targetClip.highlightColor || config.highlightColor,
              exportProfile: activeProfile,
              audioPolish: Boolean(config.audioPolishEnabled),
              smartKeywordsEnabled: config.smartKeywordsEnabled !== false,
              safeMarginPx: config.safeMarginPx,
              wordsPerGroup: config.wordsPerGroup,
              captionsEnabled: config.captionsEnabled,
              highlightWords: config.highlightWords,
              topHookCardEnabled: targetClip.hookCard?.enabled ?? config.topHookCardEnabled,
              hookCard: targetClip.hookCard,
              splitLayout: sanitizeSplitLayout(targetClip.splitLayout || config.splitLayout),
              faceTrack: exportFaceTrack,
              faceTrackIsStitched: useMulti,
              chartTrack: exportChartTrack,
              autoZoomEnabled: Boolean(targetClip.autoZoomEnabled),
              tradeHud: targetClip.tradeHud,
              pillCaptionsEnabled: targetClip.pillCaptionsEnabled ?? config.pillCaptionsEnabled,
              pillHookText: targetClip.pillHookText || '',
              splitHookBannerText: targetClip.splitHookBannerText || '',
              hookLine: targetClip.hookLine || '',
              title: targetClip.title,
              editedTranscript: latestText,
              words: clipWords,
            }),
            signal: controller.signal,
          });
        } catch (fetchErr) {
          if (controller.signal.aborted || (fetchErr instanceof DOMException && fetchErr.name === 'AbortError')) {
            throw fetchErr;
          }
          throw new HttpExportError(
            0,
            `Download fetch failed: ${fetchErr instanceof Error ? fetchErr.message : 'Network connection error'}`
          );
        }
      } finally {
        opts?.signal?.removeEventListener('abort', onOuterAbort);
        window.clearTimeout(timer);
      }
    };

    let resp = await executeExport(token, serverDuration);

    if (resp.status === 404 || resp.status === 410) {
      const missingBodyText = await resp.text().catch(() => '');
      tokenCache?.delete(cacheKey);
      onInvalidateServerToken(targetClipIdForToken);
      if (!source.file || source.file.size === 0 || !isMissingCachedSourceError(resp.status, missingBodyText)) {
        throw new HttpExportError(
          resp.status,
          formatHttpExportFailureMessage(resp.status, missingBodyText, resp.statusText)
        );
      }
      setExportStatus('uploading');
      setUploadPhaseLabel('Cached file missing on disk · Re-uploading...');
      opts?.onPhase?.('Cached file missing on disk · Re-uploading...', 20);
      const info = await uploadVideoWithProgress(
        source.file,
        (pct, label) => {
          setUploadProgress(pct);
          if (label) setUploadPhaseLabel(label);
          opts?.onPhase?.(label || `Re-uploading (${pct}%)`, Math.max(20, Math.round(pct * 0.55)));
        },
        serverLimits,
        scopeMeta,
        opts?.signal
      );
      token = info.token;
      serverDuration = info.durationSec || source.durationSec;
      tokenCache?.set(cacheKey, { token, durationSec: serverDuration });
      onServerVideoUploaded(info, targetClipIdForToken);
      resp = await executeExport(token, serverDuration);
    }

    if (!resp.ok) {
      const errBodyText = await resp.text().catch(() => '');
      throw new HttpExportError(
        resp.status,
        formatHttpExportFailureMessage(resp.status, errBodyText, resp.statusText)
      );
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('video/')) {
      const text = await resp.text().catch(() => '');
      throw new HttpExportError(
        resp.status,
        formatHttpExportFailureMessage(
          resp.status,
          text,
          `Unexpected export response type (${contentType || 'unknown'})`
        )
      );
    }

    setExportStatus('saving');
    opts?.onPhase?.('Saving MP4...', 92);
    let arrayBuf: ArrayBuffer;
    try {
      arrayBuf = await resp.arrayBuffer();
    } catch (readErr) {
      throw new HttpExportError(
        resp.status,
        `Download stream interrupted (HTTP ${resp.status}): ${readErr instanceof Error ? readErr.message : 'Read error'}`
      );
    }
    if (arrayBuf.byteLength === 0) {
      throw new HttpExportError(500, 'Downloaded video buffer was empty. Please retry export.');
    }
    const blob = new Blob([arrayBuf], { type: 'video/mp4' });
    const profileTag = config.exportProfile === 'draft' ? '_720p_draft.mp4' : '_9x16.mp4';
    const fallbackName = `${slugifyFilename(targetClip.title)}${profileTag}`;
    const filename = extractFilenameFromContentDisposition(
      resp.headers.get('content-disposition'),
      fallbackName
    );
    triggerBlobDownload(blob, filename);

    const autoDeleted = resp.headers.get('x-source-auto-deleted') === 'true';
    const respSourceId = resp.headers.get('x-source-id') || scopeMeta.sourceId;
    if (scopeMeta.sourceKind === 'full') {
      if (autoDeleted) {
        tokenCache?.delete(cacheKey);
      }
      onSourceClipExported(targetClip.id, {
        autoDeleted,
        sourceId: respSourceId,
      });
    }

    return { filename, bytes: blob.size, autoDeleted };
  };

  const handleDownloadMp4 = async (targetClip: ViralClip = activeClip) => {
    if (exportLockRef.current || batchProgress?.running) return;
    exportLockRef.current = true;
    if (targetClip.id !== activeClip.id) {
      handleLoadClip(targetClip.id);
    }

    setExportError('');
    setBlockedFallback(null);
    setToastMessage('');
    setUploadProgress(0);
    setExportingClipId(targetClip.id);

    const clipIdx = clips.findIndex((c) => c.id === targetClip.id);
    const resolution = clipResolutions[targetClip.id] || emptyResolution;
    const targetClipDur = Math.max(0.5, targetClip.endSec - targetClip.startSec);
    const isActive = targetClip.id === activeClip.id;
    const latestText = isActive ? draftCaption.trim() || targetClip.editedTranscript : targetClip.editedTranscript;
    const baseWords = isActive
      ? normalizedClipWords
      : normalizeClipWords(targetClip.words, targetClip.startSec, targetClip.endSec, targetClip.editedTranscript);
    const wordsSource =
      latestText === targetClip.editedTranscript.trim()
        ? baseWords
        : alignWordsToDuration(latestText, targetClipDur);

    try {
      // If user has NOT attached ANY local video, try server-side YouTube clip export first.
      // Never auto-open the OS file picker.
      if (!hasAnyLocalSource) {
        if (!hasRealYouTube) {
          setBlockedFallback({
            clipId: targetClip.id,
            message:
              'This preview uses a sample transcript without a downloadable YouTube stream. Download the synced .ASS or .SRT captions instantly, or attach an MP4 to burn the 9:16 clip.',
          });
          return;
        }

        setExportStatus('checking');
        const targetMultiSeg = isMultiSegmentClipActive(targetClip);
        const targetSegs = getEffectiveClipSegments(targetClip);
        const ytDur = getStitchedDuration(targetSegs);
        const ytWordsSrc = targetMultiSeg
          ? remapClipWordsToStitched(targetClip, project.segments).words
          : wordsSource;
        const clipWords = normalizeClipWords(ytWordsSrc, 0, ytDur, latestText);
        const outer = computeClipOuterBounds(targetSegs);
        const rawFaceTrack =
          !targetClip.autoZoomEnabled && targetClip.faceLockSource === 'manual'
            ? []
            : targetClip.faceTrack || [];
        const ytFaceTrack =
          targetMultiSeg && rawFaceTrack.length > 0
            ? buildStitchedFaceTrack(rawFaceTrack, outer.startSec, targetSegs)
            : rawFaceTrack;
        const ytChartTrack = targetClip.autoZoomEnabled
          ? sanitizeChartTrack(targetClip.chartTrack, ytDur, 12)
          : [];
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 120000);
        let resp: Response;
        try {
          resp = await fetch('/api/export-youtube-clip', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              videoId: project.videoId,
              url: project.url,
              startSec: targetClip.startSec,
              endSec: targetClip.endSec,
              segments: targetMultiSeg ? targetSegs : undefined,
              jumpCutsEnabled: targetMultiSeg,
              showCutBadge: targetClip.showCutBadge !== false,
              framingMode: config.framingMode,
              highlightColor: config.highlightColor,
              exportProfile: config.exportProfile === 'draft' ? 'draft' : 'final',
              audioPolish: Boolean(config.audioPolishEnabled),
              smartKeywordsEnabled: config.smartKeywordsEnabled !== false,
              safeMarginPx: config.safeMarginPx,
              wordsPerGroup: config.wordsPerGroup,
              captionsEnabled: config.captionsEnabled,
              highlightWords: config.highlightWords,
              topHookCardEnabled: targetClip.hookCard?.enabled ?? config.topHookCardEnabled,
              hookCard: targetClip.hookCard,
              splitLayout: sanitizeSplitLayout(targetClip.splitLayout || config.splitLayout),
              faceTrack: ytFaceTrack,
              faceTrackIsStitched: targetMultiSeg,
              chartTrack: ytChartTrack,
              autoZoomEnabled: Boolean(targetClip.autoZoomEnabled),
              tradeHud: targetClip.tradeHud,
              pillCaptionsEnabled: targetClip.pillCaptionsEnabled ?? config.pillCaptionsEnabled,
              pillHookText: targetClip.pillHookText || '',
              splitHookBannerText: targetClip.splitHookBannerText || '',
              hookLine: targetClip.hookLine || '',
              title: targetClip.title,
              editedTranscript: latestText,
              words: clipWords,
            }),
            signal: controller.signal,
          });
        } catch (fetchErr) {
          if (controller.signal.aborted || (fetchErr instanceof DOMException && fetchErr.name === 'AbortError')) {
            throw fetchErr;
          }
          throw new HttpExportError(
            0,
            `Download fetch failed: ${fetchErr instanceof Error ? fetchErr.message : 'Network error'}`
          );
        } finally {
          window.clearTimeout(timer);
        }

        if (!resp.ok) {
          const rawErr = await resp.text().catch(() => '');
          let errData: { code?: string; error?: string } = {};
          try {
            errData = JSON.parse(rawErr) as { code?: string; error?: string };
          } catch {
            // plain text / HTML proxy error
          }
          if (errData.code === 'YOUTUBE_BLOCKED' || resp.status === 422) {
            setBlockedFallback({
              clipId: targetClip.id,
              message:
                errData.error ||
                'YouTube blocked direct cloud download for this clip. Download the synced .ASS or .SRT captions instantly, or attach an MP4 to burn the 9:16 clip.',
            });
            return;
          }
          throw new HttpExportError(
            resp.status,
            formatHttpExportFailureMessage(resp.status, rawErr, resp.statusText)
          );
        }

        await saveVideoResponseAsDownload(resp, targetClip.title, targetClip.id);
        return;
      }

      // Per-clip coverage guard: refuse to reuse another clip's trimmed upload!
      if (!resolution.source || resolution.status === 'needs_source') {
        setExportError(
          `Clip #0${clipIdx >= 0 ? clipIdx + 1 : 1} needs the full video or its own clip upload. Existing trimmed segment(s) cover different clip(s) and will not be reused.`
        );
        return;
      }

      if (resolution.status === 'oversize_full') {
        setExportError(
          `Full source (${formatBytesCompact(resolution.source.sizeBytes)}) exceeds the ${formatBytesCompact(serverLimits.maxUploadBytes)} ceiling. Use "Trim & Export" on Clip #0${clipIdx >= 0 ? clipIdx + 1 : 1} to cut its window first.`
        );
        return;
      }

      const isDedicatedClipSource = Boolean(clipSources[targetClip.id]);
      const saved = await exportSingleClipWithSource(
        targetClip,
        resolution.source,
        undefined,
        {
          targetClipIdForToken: isDedicatedClipSource ? targetClip.id : undefined,
        }
      );
      showToast(
        saved.autoDeleted
          ? `Saved ${saved.filename} · Server source cache auto-deleted`
          : `Saved ${saved.filename} (${formatBytesCompact(saved.bytes)})`,
        5500
      );
    } catch (err) {
      if (err instanceof HttpExportError) {
        setExportError(err.status > 0 ? `[HTTP ${err.status}] ${err.message}` : err.message);
      } else if (err instanceof DOMException && err.name === 'AbortError') {
        setExportError('Export timed out. Try trimming to a shorter clip and retry.');
      } else {
        setExportError(err instanceof Error ? err.message : 'Export failed unexpectedly.');
      }
    } finally {
      exportLockRef.current = false;
      setExportStatus('idle');
      setExportingClipId('');
      setUploadProgress(0);
      setUploadPhaseLabel('');
    }
  };

  const handleExportBatch = async (targetList: ViralClip[]) => {
    if (exportLockRef.current || batchProgress?.running || exportStatus !== 'idle' || targetList.length === 0) return;
    exportLockRef.current = true;

    setExportError('');
    setBlockedFallback(null);
    setToastMessage('');
    batchCancelRef.current = false;

    const tokenCache = new Map<string, { token: string; durationSec: number }>();
    const failed: Array<{ clipId: string; index: number; title?: string; error: string }> = [];
    let completed = 0;
    let stoppedOnError = false;

    setBatchProgress({
      running: true,
      total: targetList.length,
      completed: 0,
      currentIndex: 0,
      currentClipId: targetList[0].id,
      currentTitle: targetList[0].title,
      phase: 'Starting queue...',
      failed: [],
    });

    try {
      for (let i = 0; i < targetList.length; i++) {
        if (batchCancelRef.current) break;
        const clip = targetList[i];
        const globalIdx = clips.findIndex((c) => c.id === clip.id);
        const clipNum = globalIdx >= 0 ? globalIdx + 1 : i + 1;
        const resolution = clipResolutions[clip.id];
        if (!resolution || !resolution.source || resolution.status === 'needs_source' || resolution.status === 'oversize_full') {
          const reason =
            resolution?.reason ||
            (!resolution?.source
              ? 'Missing source MP4 or cached sourceId on clip'
              : 'Needs full video or clip upload');
          failed.push({
            clipId: clip.id,
            index: clipNum,
            title: clip.title,
            error: reason,
          });
          setBatchProgress((prev) =>
            prev ? { ...prev, failed: [...failed] } : null
          );
          stoppedOnError = true;
          break;
        }

        setExportingClipId(clip.id);
        setUploadProgress(0);
        setBatchProgress({
          running: true,
          total: targetList.length,
          completed,
          currentIndex: i + 1,
          currentClipId: clip.id,
          currentTitle: clip.title,
          phase: 'Preparing...',
          failed: [...failed],
        });

        try {
          const isDedicatedClipSource = Boolean(clipSources[clip.id]);
          await exportSingleClipWithSource(clip, resolution.source, tokenCache, {
            targetClipIdForToken: isDedicatedClipSource ? clip.id : undefined,
            onPhase: (phase) => {
              setBatchProgress((prev) =>
                prev && prev.currentClipId === clip.id ? { ...prev, phase } : prev
              );
            },
          });
          completed += 1;
          setBatchProgress((prev) =>
            prev ? { ...prev, completed } : null
          );
        } catch (err) {
          const message =
            err instanceof HttpExportError
              ? err.status > 0
                ? `[HTTP ${err.status}] ${err.message}`
                : err.message
              : err instanceof DOMException && err.name === 'AbortError'
                ? 'Export timed out or aborted'
                : err instanceof Error
                  ? err.message
                  : 'Export failed';
          failed.push({ clipId: clip.id, index: clipNum, title: clip.title, error: message });
          setBatchProgress((prev) =>
            prev ? { ...prev, failed: [...failed] } : null
          );
          stoppedOnError = true;
          break;
        }

        // Brief spacing between downloads so browsers reliably save every queued MP4
        if (i < targetList.length - 1 && !batchCancelRef.current) {
          await new Promise((r) => window.setTimeout(r, 450));
        }
      }
    } finally {
      exportLockRef.current = false;
      const wasCancelled = batchCancelRef.current;
      batchCancelRef.current = false;
      const skippedCount = stoppedOnError
        ? Math.max(0, targetList.length - completed - failed.length)
        : 0;
      setExportStatus('idle');
      setExportingClipId('');
      setUploadProgress(0);
      setUploadPhaseLabel('');
      setBatchProgress({
        running: false,
        total: targetList.length,
        completed,
        currentIndex: targetList.length,
        currentClipId: '',
        currentTitle: '',
        phase: wasCancelled
          ? 'Cancelled'
          : stoppedOnError
            ? `Stopped on #0${failed[0]?.index ?? 1}`
            : 'Complete',
        stoppedEarly: stoppedOnError,
        skippedCount,
        failed,
      });

      if (failed.length === 0 && !wasCancelled) {
        showToast(`Exported ${completed}/${targetList.length} clips sequentially`, 6000);
      } else if (failed.length > 0) {
        setExportError(
          `${stoppedOnError ? 'Stopped after first error' : 'Batch finished'}: ${completed}/${targetList.length} exported · ${failed.map((f) => `#0${f.index}: ${f.error}`).join(' · ')}`
        );
      }
    }
  };

  const handleTrimClipToUpload = async (targetClip: ViralClip = activeClip, autoExport = false) => {
    if (!uploadedVideo || !canTrimFromMaster) return;
    setExportError('');
    setToastMessage('');
    setUploadProgress(0);
    setUploadPhaseLabel('Preparing clip window...');
    setExportingClipId(targetClip.id);
    setExportStatus('trimming');

    try {
      const currentOffset = uploadedVideo.sourceOffsetSec ?? 0;
      const outer = computeClipOuterBounds(getEffectiveClipSegments(targetClip));
      const relStart = Math.max(0, outer.startSec - currentOffset);
      const relEnd = Math.max(relStart + 0.5, outer.endSec - currentOffset);
      const trimmed = await trimVideoSegmentInBrowser(
        uploadedVideo.file,
        relStart,
        relEnd,
        uploadedVideo.durationSec,
        DEFAULT_TRIM_BUFFER_SEC,
        (pct, label) => {
          setUploadProgress(pct);
          setUploadPhaseLabel(label);
        }
      );
      const absStart = currentOffset + trimmed.sourceOffsetSec;
      const absEnd = absStart + trimmed.durationSec;

      // Save specifically to clipSources[targetClip.id] so we NEVER overwrite the full source or other clips!
      await onSelectVideoFile(trimmed.file, {
        targetClipId: targetClip.id,
        sourceOffsetSec: absStart,
        coveredEndSec: absEnd,
        isTrimmedSegment: true,
        sourceKind: 'trimmed_clip',
        scopedClipIds: [targetClip.id],
      });

      const clipIdx = clips.findIndex((c) => c.id === targetClip.id);
      if (autoExport) {
        const tempTrimmedState: UploadedVideoState = {
          file: trimmed.file,
          objectUrl: URL.createObjectURL(trimmed.file),
          name: trimmed.file.name,
          sizeBytes: trimmed.file.size,
          durationSec: trimmed.durationSec,
          hasAudio: true,
          width: trimmed.width,
          height: trimmed.height,
          sourceOffsetSec: absStart,
          coveredEndSec: absEnd,
          isTrimmedSegment: true,
          sourceKind: 'trimmed_clip',
          scopedClipIds: [targetClip.id],
        };
        try {
          const saved = await exportSingleClipWithSource(targetClip, tempTrimmedState, undefined, {
            targetClipIdForToken: targetClip.id,
          });
          showToast(
            `Clip #0${clipIdx + 1} trimmed & saved ${saved.filename} (${formatBytesCompact(saved.bytes)})`,
            5000
          );
        } finally {
          URL.revokeObjectURL(tempTrimmedState.objectUrl);
        }
      } else {
        showToast(
          `Clip #0${clipIdx + 1} ready (${formatBytesCompact(trimmed.file.size)} · ${formatTimecode(absStart)}–${formatTimecode(absEnd)})`,
          5000
        );
      }
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : 'Could not trim clip window in this browser. Try chunked upload or another file.'
      );
    } finally {
      setExportStatus('idle');
      setExportingClipId('');
      setUploadProgress(0);
      setUploadPhaseLabel('');
    }
  };

  const handleTrimMultiClipRange = async () => {
    if (!uploadedVideo || !canTrimFromMaster || !multiClipRangePreview) return;
    if (multiClipRangePreview.exceedsMaxUpload) {
      setExportError(
        `Estimated multi-clip range (${formatBytesCompact(multiClipRangePreview.estimatedBytes)}) exceeds the ${formatBytesCompact(serverLimits.maxUploadBytes)} cap. Use per-clip "Trim & Export" instead.`
      );
      return;
    }

    setExportError('');
    setToastMessage('');
    setUploadProgress(0);
    setUploadPhaseLabel('Trimming multi-clip range...');
    setExportStatus('trimming');

    try {
      const currentOffset = uploadedVideo.sourceOffsetSec ?? 0;
      const relStart = Math.max(0, multiClipRangePreview.startSec - currentOffset);
      const relEnd = Math.max(relStart + 0.5, multiClipRangePreview.endSec - currentOffset);
      const trimmed = await trimVideoSegmentInBrowser(
        uploadedVideo.file,
        relStart,
        relEnd,
        uploadedVideo.durationSec,
        0,
        (pct, label) => {
          setUploadProgress(pct);
          setUploadPhaseLabel(label);
        }
      );
      const absStart = currentOffset + trimmed.sourceOffsetSec;
      const absEnd = absStart + trimmed.durationSec;

      await onSelectVideoFile(trimmed.file, {
        sourceOffsetSec: absStart,
        coveredEndSec: absEnd,
        isTrimmedSegment: true,
        sourceKind: 'trimmed_range',
        scopedClipIds: multiClipRangePreview.clipIds,
      });
      showToast(
        `Range upload ready (${formatBytesCompact(trimmed.file.size)} · ${formatTimecode(absStart)}–${formatTimecode(absEnd)})`,
        5000
      );
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : 'Could not trim the multi-clip range in this browser. Try trimming each clip individually.'
      );
    } finally {
      setExportStatus('idle');
      setUploadProgress(0);
      setUploadPhaseLabel('');
    }
  };

  const handleTrimSelectedIndividually = async (targetList: ViralClip[] = selectedRangeClips) => {
    if (!uploadedVideo || !canTrimFromMaster || batchProgress?.running || exportStatus !== 'idle') return;
    const toTrim = targetList.filter((c) => {
      const status = clipResolutions[c.id]?.status;
      return status !== 'ready_trimmed' && status !== 'ready_range';
    });
    const list = toTrim.length > 0 ? toTrim : targetList;
    if (list.length === 0) return;

    setExportError('');
    setToastMessage('');
    batchCancelRef.current = false;
    const failed: Array<{ clipId: string; index: number; error: string }> = [];
    let completed = 0;

    setBatchProgress({
      running: true,
      total: list.length,
      completed: 0,
      currentIndex: 1,
      currentClipId: list[0].id,
      currentTitle: list[0].title,
      phase: 'Trimming clips individually...',
      failed: [],
    });

    try {
      const currentOffset = uploadedVideo.sourceOffsetSec ?? 0;
      for (let i = 0; i < list.length; i++) {
        if (batchCancelRef.current) break;
        const clip = list[i];
        const globalIdx = clips.findIndex((c) => c.id === clip.id);
        setExportStatus('trimming');
        setExportingClipId(clip.id);
        setUploadProgress(0);
        setBatchProgress({
          running: true,
          total: list.length,
          completed,
          currentIndex: i + 1,
          currentClipId: clip.id,
          currentTitle: clip.title,
          phase: 'Trimming window...',
          failed: [...failed],
        });

        try {
          const relStart = Math.max(0, clip.startSec - currentOffset);
          const relEnd = Math.max(relStart + 0.5, clip.endSec - currentOffset);
          const trimmed = await trimVideoSegmentInBrowser(
            uploadedVideo.file,
            relStart,
            relEnd,
            uploadedVideo.durationSec,
            DEFAULT_TRIM_BUFFER_SEC,
            (pct, label) => {
              setUploadProgress(pct);
              setUploadPhaseLabel(label);
              setBatchProgress((prev) =>
                prev && prev.currentClipId === clip.id ? { ...prev, phase: `${label} (${pct}%)` } : prev
              );
            }
          );
          const absStart = currentOffset + trimmed.sourceOffsetSec;
          const absEnd = absStart + trimmed.durationSec;

          await onSelectVideoFile(trimmed.file, {
            targetClipId: clip.id,
            sourceOffsetSec: absStart,
            coveredEndSec: absEnd,
            isTrimmedSegment: true,
            sourceKind: 'trimmed_clip',
            scopedClipIds: [clip.id],
          });
          completed += 1;
          setBatchProgress((prev) => (prev ? { ...prev, completed } : null));
        } catch (err) {
          failed.push({
            clipId: clip.id,
            index: globalIdx + 1,
            error: err instanceof Error ? err.message : 'Trim failed',
          });
          setBatchProgress((prev) => (prev ? { ...prev, failed: [...failed] } : null));
        }
      }
    } finally {
      const wasCancelled = batchCancelRef.current;
      batchCancelRef.current = false;
      setExportStatus('idle');
      setExportingClipId('');
      setUploadProgress(0);
      setUploadPhaseLabel('');
      setBatchProgress({
        running: false,
        total: list.length,
        completed,
        currentIndex: list.length,
        currentClipId: '',
        currentTitle: '',
        phase: wasCancelled ? 'Cancelled' : 'Complete',
        failed,
      });
      if (failed.length === 0 && !wasCancelled) {
        showToast(`Trimmed ${completed}/${list.length} selected clip(s) — ready to export`, 5000);
      } else if (failed.length > 0) {
        setExportError(
          `Trim finished: ${completed}/${list.length} ready. ${failed.map((f) => `#0${f.index}: ${f.error}`).join(' · ')}`
        );
      }
    }
  };

  const handleAutoSplitAndExportBatches = async () => {
    if (!uploadedVideo || !canTrimFromMaster || batchProgress?.running || exportStatus !== 'idle') return;
    if (autoSplitBatches.length === 0) return;

    const oversizedBatch = autoSplitBatches.find((b) => b.exceedsMaxUpload);
    if (oversizedBatch) {
      setExportError(
        `One clip span alone exceeds ${formatBytesCompact(serverLimits.maxUploadBytes)}. Use "Trim Selected Clips Individually" instead.`
      );
      return;
    }

    setExportError('');
    setToastMessage('');
    batchCancelRef.current = false;

    const totalClips = autoSplitBatches.reduce((sum, b) => sum + b.clipIds.length, 0);
    const failed: Array<{ clipId: string; index: number; error: string }> = [];
    let completed = 0;

    setBatchProgress({
      running: true,
      total: totalClips,
      completed: 0,
      currentIndex: 1,
      currentClipId: autoSplitBatches[0].clipIds[0],
      currentTitle: `Batch 1/${autoSplitBatches.length}`,
      phase: 'Preparing split batches...',
      failed: [],
    });

    try {
      const currentOffset = uploadedVideo.sourceOffsetSec ?? 0;

      for (let bIdx = 0; bIdx < autoSplitBatches.length; bIdx++) {
        if (batchCancelRef.current) break;
        const batch = autoSplitBatches[bIdx];
        const batchLabel = `Batch ${bIdx + 1}/${autoSplitBatches.length}`;
        const batchClips = clips.filter((c) => batch.clipIds.includes(c.id));

        setExportStatus('trimming');
        setExportingClipId(batchClips[0]?.id || '');
        setUploadProgress(0);
        setBatchProgress({
          running: true,
          total: totalClips,
          completed,
          currentIndex: completed + 1,
          currentClipId: batchClips[0]?.id || '',
          currentTitle: `${batchLabel} (~${formatBytesCompact(batch.estimatedBytes)})`,
          phase: `${batchLabel}: trimming range...`,
          failed: [...failed],
        });

        let batchObjectUrl = '';
        let batchToken = '';
        try {
          const relStart = Math.max(0, batch.startSec - currentOffset);
          const relEnd = Math.max(relStart + 0.5, batch.endSec - currentOffset);
          const trimmed = await trimVideoSegmentInBrowser(
            uploadedVideo.file,
            relStart,
            relEnd,
            uploadedVideo.durationSec,
            0,
            (pct, label) => {
              setUploadProgress(pct);
              setUploadPhaseLabel(`${batchLabel} · ${label}`);
              setBatchProgress((prev) =>
                prev ? { ...prev, phase: `${batchLabel}: ${label} (${pct}%)` } : null
              );
            }
          );

          const absStart = currentOffset + trimmed.sourceOffsetSec;
          const absEnd = absStart + trimmed.durationSec;
          batchObjectUrl = URL.createObjectURL(trimmed.file);

          const tempRangeSource: UploadedVideoState = {
            file: trimmed.file,
            objectUrl: batchObjectUrl,
            name: trimmed.file.name,
            sizeBytes: trimmed.file.size,
            durationSec: trimmed.durationSec,
            hasAudio: true,
            width: trimmed.width,
            height: trimmed.height,
            sourceOffsetSec: absStart,
            coveredEndSec: absEnd,
            isTrimmedSegment: true,
            sourceKind: 'trimmed_range',
            scopedClipIds: batch.clipIds,
          };

          const tokenCache = new Map<string, { token: string; durationSec: number }>();

          for (const clip of batchClips) {
            if (batchCancelRef.current) break;
            const globalIdx = clips.findIndex((c) => c.id === clip.id);
            setExportingClipId(clip.id);
            setBatchProgress({
              running: true,
              total: totalClips,
              completed,
              currentIndex: completed + 1,
              currentClipId: clip.id,
              currentTitle: clip.title,
              phase: `${batchLabel}: preparing...`,
              failed: [...failed],
            });
            try {
              await exportSingleClipWithSource(clip, tempRangeSource, tokenCache, {
                onPhase: (phase) => {
                  setBatchProgress((prev) =>
                    prev && prev.currentClipId === clip.id ? { ...prev, phase: `${batchLabel} · ${phase}` } : prev
                  );
                },
              });
              batchToken = tokenCache.get(batchObjectUrl)?.token || batchToken;
              completed += 1;
              setBatchProgress((prev) => (prev ? { ...prev, completed } : null));
            } catch (err) {
              failed.push({
                clipId: clip.id,
                index: globalIdx + 1,
                error: err instanceof Error ? err.message : 'Export failed',
              });
              setBatchProgress((prev) => (prev ? { ...prev, failed: [...failed] } : null));
            }
            await new Promise((r) => window.setTimeout(r, 400));
          }
        } catch (err) {
          for (const clip of batchClips) {
            const globalIdx = clips.findIndex((c) => c.id === clip.id);
            failed.push({
              clipId: clip.id,
              index: globalIdx + 1,
              error: err instanceof Error ? err.message : `${batchLabel} trim failed`,
            });
          }
          setBatchProgress((prev) => (prev ? { ...prev, failed: [...failed] } : null));
        } finally {
          if (batchObjectUrl) URL.revokeObjectURL(batchObjectUrl);
          if (batchToken) {
            fetch(`/api/upload-video/${batchToken}`, { method: 'DELETE' }).catch(() => {});
          }
        }
      }
    } finally {
      const wasCancelled = batchCancelRef.current;
      batchCancelRef.current = false;
      setExportStatus('idle');
      setExportingClipId('');
      setUploadProgress(0);
      setUploadPhaseLabel('');
      setBatchProgress({
        running: false,
        total: totalClips,
        completed,
        currentIndex: totalClips,
        currentClipId: '',
        currentTitle: '',
        phase: wasCancelled ? 'Cancelled' : 'Complete',
        failed,
      });
      if (failed.length === 0 && !wasCancelled) {
        showToast(`Auto-split complete: exported ${completed}/${totalClips} clips across ${autoSplitBatches.length} batch(es)`, 6000);
      } else if (failed.length > 0) {
        setExportError(
          `Auto-split finished: ${completed}/${totalClips} exported. ${failed.map((f) => `#0${f.index}: ${f.error}`).join(' · ')}`
        );
      }
    }
  };

  const handleOpenEditCaptions = () => {
    setEditorMode('lines');
    const target = document.getElementById('caption-text-editor-section') || editorSectionRef.current;
    target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const toggleSpeakerFrame = () => {
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      speakerStyle: prev.speakerStyle === 'solo' ? 'two_speaker' : 'solo',
    }));
  };

  const handleUpdateHookCard = (nextCard: TopHookCard) => {
    setHookCardError('');
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      hookCard: nextCard,
    }));
  };

  const handleToggleClipHookCard = (enabled: boolean) => {
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      hookCard: {
        eyebrow: prev.hookCard?.eyebrow || '',
        headline: prev.hookCard?.headline || '',
        bullets: prev.hookCard?.bullets || [],
        callout: prev.hookCard?.callout || '',
        badge: prev.hookCard?.badge || 'alert_red',
        enabled,
      },
    }));
  };

  const handleResetHookCard = () => {
    if (!activeClip.originalHookCard) return;
    setHookCardError('');
    const orig = activeClip.originalHookCard;
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      hookCard: {
        ...orig,
        bullets: [...(orig.bullets || [])],
        enabled: prev.hookCard?.enabled ?? config.topHookCardEnabled,
      },
    }));
    showToast('Top Hook Card reset');
  };

  const handleRegenerateHookCard = async () => {
    if (generatingHookCard) return;
    setHookCardError('');
    setGeneratingHookCard(true);
    try {
      const resp = await fetch('/api/generate-hook-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: activeClip.title,
          hookLine: activeClip.hookLine,
          editedTranscript: draftCaption.trim() || activeClip.editedTranscript,
          language: config.language,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        hookCard?: TopHookCard;
      };
      if (!resp.ok || !data.hookCard) {
        setHookCardError(data.error || `Hook card generation failed (HTTP ${resp.status}).`);
        return;
      }
      const nextCard = sanitizeTopHookCard({
        ...data.hookCard,
        enabled: activeClip.hookCard?.enabled ?? config.topHookCardEnabled,
      });
      onUpdateClip(activeClip.id, (prev) => ({
        ...prev,
        hookCard: nextCard,
        originalHookCard: prev.originalHookCard || {
          ...nextCard,
          bullets: [...nextCard.bullets],
        },
      }));
      showToast('Updated Top Hook Card from script');
    } catch {
      setHookCardError('Could not reach the server to generate the Top Hook Card.');
    } finally {
      setGeneratingHookCard(false);
    }
  };

  const handleUpdateSplitLayout = (nextLayout: SplitLayoutConfig, markManualTop = false) => {
    const clean = sanitizeSplitLayout(nextLayout);
    if (markManualTop) {
      faceScanAbortRef.current?.abort();
    }
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      splitLayout: clean,
      ...(markManualTop
        ? {
            faceLockSource: 'manual' as const,
            faceTrack: [],
          }
        : {}),
    }));
    onConfigChange({
      ...config,
      splitLayout: clean,
    });
  };

  const handleApplySplitPreset = (preset: SplitPresetKey) => {
    faceScanAbortRef.current?.abort();
    const currentLayout = sanitizeSplitLayout(activeClip.splitLayout || config.splitLayout);
    const nextLayout = getSplitPresetLayout(preset, currentLayout);
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      splitLayout: nextLayout,
      faceLockSource: 'manual',
      faceDetectedZone: preset,
      faceConfidence: undefined,
      faceTrack: [],
    }));
    onConfigChange({
      ...config,
      splitLayout: nextLayout,
    });
  };

  const handleResetSplitLayout = () => {
    faceScanAbortRef.current?.abort();
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      splitLayout: DEFAULT_SPLIT_LAYOUT,
      faceLockSource: undefined,
      faceDetectedZone: undefined,
      faceConfidence: undefined,
      faceTrack: [],
      faceScannedForUrl: undefined,
    }));
    onConfigChange({
      ...config,
      splitLayout: DEFAULT_SPLIT_LAYOUT,
    });
    showToast('Split 50/50 framing reset');
  };

  const handleToggleClipPillCaptions = (enabled: boolean) => {
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      pillCaptionsEnabled: enabled,
    }));
    onConfigChange({
      ...config,
      pillCaptionsEnabled: enabled,
    });
  };

  const handleUpdatePillHookText = (text: string) => {
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      pillHookText: text,
    }));
  };

  const handleUpdateSplitHookBannerText = (text: string) => {
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      splitHookBannerText: text,
    }));
  };

  const handleAutoGeneratePillAndBanner = () => {
    const scriptText = draftCaption.trim() || activeClip.editedTranscript;
    const banner = getSplitHookBannerText({
      ...activeClip,
      splitHookBannerText: '',
    });
    const pill = getSuggestedPillHookFromScript({
      pillHookText: '',
      hookCard: activeClip.hookCard,
      hookLine: activeClip.hookLine,
      editedTranscript: scriptText,
    });
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      splitHookBannerText: banner,
      pillHookText: pill,
      pillCaptionsEnabled: true,
    }));
    showToast('Auto-filled hook banner and pill from clip script');
  };

  const handleGenerateAutoZoom = () => {
    const baseLayout = sanitizeSplitLayout(activeClip.splitLayout || config.splitLayout);
    const tracks = generateAutoZoomKeyframes({
      durationSec: clipDuration,
      words: normalizedClipWords,
      category: inferCategoryFromClip(activeClip),
      baseLayout,
      baseFaceTrack: activeClip.faceTrack,
    });
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      autoZoomEnabled: true,
      chartTrack: tracks.chartTrack,
      faceTrack: tracks.faceTrack,
    }));
    showToast(`Generated ${tracks.chartTrack.length} chart & ${tracks.faceTrack.length} speaker zoom keyframes`);
  };

  const handleToggleAutoZoom = (enabled: boolean) => {
    if (enabled && (!activeClip.chartTrack || activeClip.chartTrack.length < 2)) {
      handleGenerateAutoZoom();
      return;
    }
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      autoZoomEnabled: enabled,
    }));
    showToast(enabled ? 'Dynamic Auto-Zoom ON' : 'Dynamic Auto-Zoom OFF');
  };

  const handleUpdateTradeHud = (nextHud: TradeHudConfig) => {
    const clean = sanitizeTradeHud(nextHud);
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      tradeHud: clean,
    }));
  };

  const handleAutoDetectTradeHud = () => {
    const inferred = inferTradeHudFromClip({
      ...activeClip,
      tradeHud: undefined,
      editedTranscript: draftCaption.trim() || activeClip.editedTranscript,
    });
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      tradeHud: { ...inferred, enabled: true },
    }));
    showToast(`Trade HUD detected: ${inferred.pair} ${inferred.direction} (${inferred.outcome})`);
  };

  const handleGenerateHookAb = async () => {
    if (generatingHooks) return;
    setExportError('');
    setGeneratingHooks(true);
    try {
      const resp = await fetch('/api/generate-hook-ab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: activeClip.title,
          hookLine: activeClip.hookLine,
          editedTranscript: draftCaption.trim() || activeClip.editedTranscript,
          language: config.language,
          category: inferCategoryFromClip(activeClip),
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        variations?: HookVariation[];
      };
      if (!resp.ok || !Array.isArray(data.variations) || data.variations.length === 0) {
        setExportError(data.error || `Hook A/B generation failed (HTTP ${resp.status}).`);
        return;
      }
      onUpdateClip(activeClip.id, (prev) => ({
        ...prev,
        hookVariations: data.variations,
      }));
      showToast(`Generated ${data.variations.length} A/B hook styles`);
    } catch {
      setExportError('Could not reach the server to generate hook variations.');
    } finally {
      setGeneratingHooks(false);
    }
  };

  const handleApplyHookVariation = (variation: HookVariation) => {
    onUpdateClip(activeClip.id, (prev) => ({
      ...prev,
      selectedHookVariationId: variation.id,
      splitHookBannerText: variation.banner,
      pillHookText: variation.pill,
      pillCaptionsEnabled: true,
      hookCard: {
        eyebrow: prev.hookCard?.eyebrow || 'KEY SETUP',
        headline: variation.headline,
        bullets: prev.hookCard?.bullets || [],
        callout: prev.hookCard?.callout || variation.pill,
        badge: prev.hookCard?.badge || 'dot_amber',
        enabled: true,
      },
    }));
    showToast(`Applied "${variation.label}" hook to banner, pill & card`);
  };

  const handleGenerateCaptionPack = async () => {
    if (generatingPack) return;
    setExportError('');
    setGeneratingPack(true);
    try {
      const resp = await fetch('/api/generate-caption-pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: activeClip.title,
          hookLine: activeClip.hookLine,
          editedTranscript: draftCaption.trim() || activeClip.editedTranscript,
          language: config.language,
          category: inferCategoryFromClip(activeClip),
          segments: activeSegments,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        pack?: CaptionTitlePack;
      };
      if (!resp.ok || !data.pack) {
        setExportError(data.error || `Caption pack failed (HTTP ${resp.status}).`);
        return;
      }
      onUpdateClip(activeClip.id, (prev) => ({
        ...prev,
        captionPack: data.pack,
      }));
      showToast('Generated titles, caption, hashtags & timestamps');
    } catch {
      setExportError('Could not reach the server to generate caption pack.');
    } finally {
      setGeneratingPack(false);
    }
  };

  const handleExtractCovers = async () => {
    if (extractingCovers) return;
    setExportError('');
    setExtractingCovers(true);
    try {
      const candidates = await extractCoverCandidatesFromVideo({
        clip: activeClip,
        videoUrl: previewMode === 'local' ? activeLocalVideo?.objectUrl : null,
        sourceOffsetSec: activeLocalVideo?.sourceOffsetSec ?? 0,
        framingMode: config.framingMode,
        highlightColor: config.highlightColor,
        splitLayout: sanitizeSplitLayout(activeClip.splitLayout || config.splitLayout),
        topHookCardEnabled: activeClip.hookCard?.enabled ?? config.topHookCardEnabled,
        pillCaptionsEnabled: activeClip.pillCaptionsEnabled ?? config.pillCaptionsEnabled,
        tradeHud: activeClip.tradeHud,
      });
      setCoverCandidatesByClip((prev) => ({ ...prev, [activeClip.id]: candidates }));
      if (candidates.length > 0) {
        setSelectedCoverByClip((prev) => ({
          ...prev,
          [activeClip.id]: candidates[0].id,
        }));
        showToast(`Extracted ${candidates.length} 1080×1920 cover frames`);
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not extract cover frames.');
    } finally {
      setExtractingCovers(false);
    }
  };

  const handleDownloadCover = async (format: 'png' | 'jpg') => {
    const list = coverCandidatesByClip[activeClip.id] || [];
    const chosenId = selectedCoverByClip[activeClip.id];
    const chosen = list.find((c) => c.id === chosenId) || list[0];
    if (!chosen) return;
    await downloadCoverDataUrl(chosen.dataUrl, `${activeClip.title}_${chosen.id}`, format);
    showToast(`Saved ${format.toUpperCase()} cover (${chosen.label})`);
  };

  const processRenderQueue = async () => {
    if (queueLoopActiveRef.current) return;
    queueLoopActiveRef.current = true;
    queueCancelRef.current = false;
    setQueueRunning(true);

    let completedInRun = 0;
    let failedInRun = 0;

    try {
      while (!queueCancelRef.current) {
        const nextItem = queueRef.current.find((it) => it.status === 'queued');
        if (!nextItem) break;

        if (exportLockRef.current) {
          await new Promise((r) => window.setTimeout(r, 250));
          continue;
        }

        const targetClip = clipsRef.current.find((c) => c.id === nextItem.clipId);
        const res = targetClip ? clipResolutionsRef.current[targetClip.id] : undefined;

        if (!targetClip || !res || !res.source || res.status === 'needs_source' || res.status === 'oversize_full') {
          failedInRun += 1;
          const errMsg = res?.reason || (!res?.source ? 'Missing source MP4 / cached sourceId' : 'Needs source MP4');
          const stopPhase = `Stopped after #0${nextItem.clipIndex + 1} error`;
          setRenderQueue((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? { ...it, status: 'failed', phase: 'Missing MP4', error: errMsg }
                : it.status === 'queued'
                  ? { ...it, status: 'cancelled', phase: stopPhase }
                  : it
            )
          );
          break;
        }

        exportLockRef.current = true;
        const controller = new AbortController();
        queueAbortRef.current = controller;

        setRenderQueue((prev) =>
          prev.map((it) =>
            it.id === nextItem.id ? { ...it, status: 'rendering', phase: 'Preparing...', progress: 10 } : it
          )
        );

        let stopQueueAfterItem = false;
        try {
          const isDedicatedClipSource = Boolean(clipSourcesRef.current[targetClip.id]);
          const saved = await exportSingleClipWithSource(
            targetClip,
            res.source,
            queueTokenCacheRef.current,
            {
              targetClipIdForToken: isDedicatedClipSource ? targetClip.id : undefined,
              signal: controller.signal,
              onPhase: (phase, pct) => {
                setRenderQueue((prev) =>
                  prev.map((it) =>
                    it.id === nextItem.id
                      ? { ...it, phase, progress: pct ?? it.progress }
                      : it
                  )
                );
              },
            }
          );
          completedInRun += 1;
          setRenderQueue((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? { ...it, status: 'done', phase: 'Saved', progress: 100, filename: saved.filename }
                : it
            )
          );
        } catch (err) {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            setRenderQueue((prev) =>
              prev.map((it) =>
                it.id === nextItem.id ? { ...it, status: 'cancelled', phase: 'Cancelled' } : it
              )
            );
          } else {
            failedInRun += 1;
            stopQueueAfterItem = true;
            const msg =
              err instanceof HttpExportError
                ? err.status > 0
                  ? `[HTTP ${err.status}] ${err.message}`
                  : err.message
                : err instanceof Error
                  ? err.message
                  : 'Export failed';
            const stopPhase = `Stopped after #0${nextItem.clipIndex + 1} error`;
            setRenderQueue((prev) =>
              prev.map((it) =>
                it.id === nextItem.id
                  ? { ...it, status: 'failed', phase: 'Failed', error: msg }
                  : it.status === 'queued'
                    ? { ...it, status: 'cancelled', phase: stopPhase }
                    : it
              )
            );
          }
        } finally {
          queueAbortRef.current = null;
          exportLockRef.current = false;
          setExportStatus('idle');
          setUploadProgress(0);
          setUploadPhaseLabel('');
        }

        if (stopQueueAfterItem) {
          break;
        }

        if (!queueCancelRef.current) {
          await new Promise((r) => window.setTimeout(r, 350));
        }
      }

      if (queueCancelRef.current) {
        setRenderQueue((prev) =>
          prev.map((it) =>
            it.status === 'queued' ? { ...it, status: 'cancelled', phase: 'Cancelled' } : it
          )
        );
      }
    } finally {
      queueLoopActiveRef.current = false;
      queueCancelRef.current = false;
      setQueueRunning(false);
      if (completedInRun > 0 || failedInRun > 0) {
        notifyQueueFinished({ completedCount: completedInRun, failedCount: failedInRun });
      }
    }
  };

  const handleEnqueueClips = (targets: ViralClip[]) => {
    const profile = config.exportProfile === 'draft' ? 'draft' : 'final';
    const added: RenderQueueItem[] = [];
    const now = Date.now();
    for (const target of targets) {
      const idx = clips.findIndex((c) => c.id === target.id);
      if (idx === -1) continue;
      const alreadyPending = queueRef.current.some(
        (it) => it.clipId === target.id && (it.status === 'queued' || it.status === 'rendering')
      );
      if (alreadyPending) continue;
      added.push({
        id: `q_${target.id}_${now.toString(36)}_${idx}`,
        clipId: target.id,
        clipTitle: target.title,
        clipIndex: idx,
        profile,
        status: 'queued',
        phase: 'Queued',
        progress: 0,
      });
    }
    if (added.length === 0) return;
    const nextQueue = [...queueRef.current, ...added];
    queueRef.current = nextQueue;
    setRenderQueue(nextQueue);
    showToast(`Queued ${added.length} clip${added.length === 1 ? '' : 's'} for sequential render`);
    void processRenderQueue();
  };

  const handleCancelRenderQueue = () => {
    queueCancelRef.current = true;
    try {
      queueAbortRef.current?.abort();
    } catch {
      // ignore
    }
  };

  const handleClearDoneQueue = () => {
    setRenderQueue((prev) => prev.filter((it) => it.status === 'queued' || it.status === 'rendering'));
  };

  const handleRemoveQueueItem = (id: string) => {
    setRenderQueue((prev) => prev.filter((it) => it.id !== id || it.status === 'rendering'));
  };

  const handleRequestQueueNotifications = async () => {
    const res = await requestBrowserNotificationPermission();
    setNotificationPermission(res);
    if (res === 'granted') {
      showToast('Browser notifications enabled for finished renders');
    }
  };

  const isSplitMode = config.framingMode === 'split_50_50';
  const activeSplitLayout = sanitizeSplitLayout(activeClip.splitLayout || config.splitLayout);
  const previewFaceTrack = useMemo(() => {
    if ((!activeClip.autoZoomEnabled && activeClip.faceLockSource === 'manual') || !activeClip.faceTrack?.length) {
      return [];
    }
    if (!isJumpCutActive) return activeClip.faceTrack;
    return buildStitchedFaceTrack(activeClip.faceTrack, activeOuterBounds.startSec, activeSegments);
  }, [
    activeClip.autoZoomEnabled,
    activeClip.faceLockSource,
    activeClip.faceTrack,
    isJumpCutActive,
    activeOuterBounds.startSec,
    activeSegments,
  ]);
  const interpolatedTop =
    previewFaceTrack.length > 0
      ? interpolateFaceTrack(previewFaceTrack, currentTime, activeSplitLayout)
      : null;
  const previewSplitLayout: SplitLayoutConfig = interpolatedTop
    ? { ...activeSplitLayout, ...interpolatedTop }
    : activeSplitLayout;
  const previewChartTrack = useMemo(() => {
    if (!activeClip.autoZoomEnabled || !activeClip.chartTrack?.length) return [];
    return sanitizeChartTrack(activeClip.chartTrack, clipDuration, 12);
  }, [activeClip.autoZoomEnabled, activeClip.chartTrack, clipDuration]);
  const interpolatedBottom =
    activeClip.autoZoomEnabled && previewChartTrack.length > 0
      ? interpolateChartTrack(previewChartTrack, currentTime, activeSplitLayout)
      : null;
  const previewBottomLayout: SplitLayoutConfig = interpolatedBottom
    ? { ...activeSplitLayout, ...interpolatedBottom }
    : activeSplitLayout;

  const showActiveCutFlash =
    isJumpCutActive &&
    activeClip.showCutBadge !== false &&
    activeCutPoints.some((cut) => currentTime >= cut && currentTime < cut + 0.45);
  const isClipPillEnabled = activeClip.pillCaptionsEnabled ?? config.pillCaptionsEnabled;
  const splitBannerText = getSplitHookBannerText(activeClip);
  const isSplitBannerVisible =
    isSplitMode && isSplitHookBannerActive(activeClip, config.topHookCardEnabled);
  const isActiveHookCardVisible = isSplitMode
    ? isSplitBannerVisible
    : isHookCardActiveForClip(activeClip, config.topHookCardEnabled);
  const staticPillText = (activeClip.pillHookText || '').trim();
  const showPillOverlay =
    isClipPillEnabled &&
    (isSplitMode
      ? Boolean(staticPillText || (config.captionsEnabled && activeCaptionGroup.words.length > 0))
      : Boolean(staticPillText));
  const showStandardCaptions =
    config.captionsEnabled && (!isSplitMode || !showPillOverlay || Boolean(staticPillText));

  const sourceDims = {
    width:
      (previewMode === 'local' && activeLocalVideo?.width) ||
      (previewMode === 'local' && measuredVideoDims.width) ||
      0,
    height:
      (previewMode === 'local' && activeLocalVideo?.height) ||
      (previewMode === 'local' && measuredVideoDims.height) ||
      0,
  };

  const buildSplitCropStyle = (
    srcW: number,
    srcH: number,
    half: 'top' | 'bottom'
  ): CSSProperties | undefined => {
    if (!(srcW > 0 && srcH > 0)) return undefined;
    const rect = computeSplitCropRect(
      srcW,
      srcH,
      half,
      half === 'top' ? previewSplitLayout : previewBottomLayout
    );
    if (!rect || rect.w <= 0 || rect.h <= 0) return undefined;
    return {
      position: 'absolute',
      maxWidth: 'none',
      maxHeight: 'none',
      width: `${(srcW / rect.w) * 100}%`,
      height: `${(srcH / rect.h) * 100}%`,
      left: `${-(rect.x / rect.w) * 100}%`,
      top: `${-(rect.y / rect.h) * 100}%`,
      objectFit: 'cover',
    };
  };

  const topLocalSplitStyle = buildSplitCropStyle(sourceDims.width, sourceDims.height, 'top');
  const bottomLocalSplitStyle = buildSplitCropStyle(sourceDims.width, sourceDims.height, 'bottom');
  const simTopSplitStyle = buildSplitCropStyle(1280, 720, 'top');

  const sourceTabs: Array<{ id: PreviewSource; label: string; icon: typeof Film }> = [];
  if (hasLocalVideo) sourceTabs.push({ id: 'local', label: 'Loaded MP4', icon: Film });
  if (hasRealYouTube) sourceTabs.push({ id: 'youtube', label: 'YouTube Synced', icon: Youtube });
  if (!hasLocalVideo || !hasRealYouTube) sourceTabs.push({ id: 'simulator', label: 'Frame Sim', icon: Scissors });

  return (
    <div className="mx-auto flex w-full max-w-[1360px] flex-col px-4 py-4 sm:px-6 lg:flex-1 lg:min-h-0 lg:overflow-hidden lg:px-8 lg:py-5">
      {/* Header row with Load & Batch Export Controls */}
      <div
        data-testid="clips-top-action-bar"
        className="mb-4 shrink-0 flex flex-wrap items-end justify-between gap-3 border-b border-[#222730] pb-3.5"
      >
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold text-[#F1F3F5]">{project.title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#8B94A5] tabular-nums">
            <span>{clips.length} clips analyzed</span>
            <span aria-hidden="true">·</span>
            <span>{formatTimecode(project.durationSec)} total</span>
            {project.chunksProcessed && (
              <>
                <span aria-hidden="true">·</span>
                <span>{project.chunksProcessed} chunk{project.chunksProcessed > 1 ? 's' : ''}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="capitalize">{config.language}</span>
            {hasAnyLocalSource && (
              <>
                <span aria-hidden="true">·</span>
                <span className={readyClips.length === clips.length ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
                  {readyClips.length}/{clips.length} MP4 ready
                </span>
              </>
            )}
            {uploadedVideo?.cachedOnServer && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  data-testid="header-cached-badge"
                  className="inline-flex items-center gap-1 rounded border border-[#22C55E]/40 bg-[#22C55E]/10 px-1.5 py-0.5 text-[10.5px] font-medium text-[#86EFAC]"
                >
                  Cached on Server · Instant Export
                </span>
              </>
            )}
          </div>
        </div>

        {/* Prominent Load & Batch Workflow Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {readyClips.length > 0 && (
            <>
              <button
                type="button"
                disabled={exportStatus !== 'idle' || Boolean(batchProgress?.running)}
                onClick={() => handleExportBatch(readyClips.length === clips.length ? clips : readyClips)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#FACC15] px-3 py-2 text-xs font-semibold text-[#0B0D10] transition-colors hover:bg-[#EAB308] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {batchProgress?.running ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {batchProgress?.running
                  ? `Exporting ${batchProgress.currentIndex}/${batchProgress.total}...`
                  : readyClips.length === clips.length
                    ? `Export All (${clips.length})`
                    : `Export Ready (${readyClips.length})`}
              </button>
              <button
                type="button"
                data-testid="queue-ready-btn"
                onClick={() => handleEnqueueClips(readyClips.length === clips.length ? clips : readyClips)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#FACC15]/45 bg-[#13161C] px-3 py-2 text-xs font-medium text-[#FACC15] transition-colors hover:bg-[#1A1E26] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ListPlus className="h-3.5 w-3.5" />
                Queue Ready ({readyClips.length})
              </button>
            </>
          )}

          {canTrimFromMaster && multiClipRangePreview && !multiClipRangePreview.exceedsMaxUpload && (
            <button
              type="button"
              disabled={exportStatus !== 'idle' || Boolean(batchProgress?.running)}
              onClick={handleTrimMultiClipRange}
              data-testid="header-trim-range-btn"
              title={`Trim one segment covering ${selectedRangeLabel} (~${formatBytesCompact(multiClipRangePreview.estimatedBytes)})`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#FACC15]/40 bg-[#13161C] px-3 py-2 text-xs font-medium text-[#FACC15] transition-colors hover:bg-[#1A1E26] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Scissors className="h-3.5 w-3.5" />
              Trim Range {selectedRangeLabel} (~{formatBytesCompact(multiClipRangePreview.estimatedBytes)})
            </button>
          )}

          {canTrimFromMaster && multiClipRangePreview && multiClipRangePreview.exceedsMaxUpload && (
            <button
              type="button"
              disabled={exportStatus !== 'idle' || Boolean(batchProgress?.running)}
              onClick={() => handleTrimSelectedIndividually(selectedRangeClips)}
              data-testid="header-trim-individual-btn"
              title={`Selected range (~${formatBytesCompact(multiClipRangePreview.estimatedBytes)}) exceeds ${formatBytesCompact(serverLimits.maxUploadBytes)} — trim each clip individually`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-3 py-2 text-xs font-medium text-[#FDE68A] transition-colors hover:bg-[#F59E0B]/20 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Scissors className="h-3.5 w-3.5 text-[#FACC15]" />
              Trim {selectedRangeLabel} Individually
            </button>
          )}

          <label htmlFor="load-clip-select" className="sr-only">
            Load Clip
          </label>
          <select
            id="load-clip-select"
            value={activeClip.id}
            onChange={(e) => handleLoadClip(e.target.value)}
            className="max-w-[210px] rounded-lg border border-[#222730] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#F1F3F5] outline-none focus:border-[#FACC15] cursor-pointer"
          >
            {clips.map((c, idx) => (
              <option key={c.id} value={c.id}>
                Load Clip 0{idx + 1}: {c.title.slice(0, 26)}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleOpenEditCaptions}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#222730] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#F1F3F5] transition-colors hover:bg-[#1A1E26] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5 text-[#FACC15]" />
            Edit Captions
          </button>

          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#222730] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-[#1A1E26] hover:text-[#F1F3F5] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5 text-[#FACC15]" />
            {uploadedVideo ? 'Replace Full MP4' : 'Attach Full MP4'}
          </button>

          <button
            type="button"
            onClick={onGoToStudio}
            className="rounded-lg border border-[#222730] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#8B94A5] transition-colors hover:bg-[#1A1E26] hover:text-[#F1F3F5] whitespace-nowrap shrink-0 cursor-pointer"
          >
            New URL
          </button>
        </div>
      </div>

      <RenderQueueDrawer
        items={renderQueue}
        isRunning={queueRunning}
        notificationPermission={notificationPermission}
        onRequestNotifications={() => void handleRequestQueueNotifications()}
        onTestChime={playCompletionChime}
        onCancelQueue={handleCancelRenderQueue}
        onClearDone={handleClearDoneQueue}
        onRemoveItem={handleRemoveQueueItem}
      />

      {/* Sequential batch queue progress bar */}
      {batchProgress && (
        <div
          data-testid="batch-export-status"
          className={`mb-4 shrink-0 rounded-xl border p-3.5 text-xs ${
            batchProgress.running
              ? 'border-[#FACC15]/40 bg-[#13161C] text-[#F1F3F5]'
              : batchProgress.failed.length > 0
                ? 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FDE68A]'
                : 'border-[#22C55E]/35 bg-[#22C55E]/10 text-[#86EFAC]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {batchProgress.running ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#FACC15]" />
              ) : batchProgress.failed.length > 0 ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#FCA5A5]" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate font-medium">
                {batchProgress.running
                  ? `Batch exporting ${batchProgress.currentIndex} of ${batchProgress.total}: ${batchProgress.currentTitle} · ${batchProgress.phase}`
                  : batchProgress.failed.length > 0
                    ? `${batchProgress.completed}/${batchProgress.total} clips exported sequentially · ${batchProgress.stoppedEarly ? 'Stopped on' : 'Error on'} #0${batchProgress.failed[0].index}: ${batchProgress.failed[0].error}`
                    : `${batchProgress.completed}/${batchProgress.total} clips exported sequentially`}
              </span>
            </div>
            {batchProgress.running ? (
              <button
                type="button"
                onClick={() => {
                  batchCancelRef.current = true;
                }}
                className="inline-flex items-center gap-1 rounded border border-[#222730] bg-[#0B0D10] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                <X className="h-3 w-3" />
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setBatchProgress(null)}
                className="text-[11px] font-medium opacity-80 hover:opacity-100 cursor-pointer"
              >
                Dismiss
              </button>
            )}
          </div>
          {!batchProgress.running && batchProgress.failed.length > 0 && (
            <div className="mt-2 space-y-1 border-t border-[#F59E0B]/25 pt-2 text-[11px]">
              {batchProgress.failed.map((item) => (
                <div key={`${item.clipId}_${item.index}`} className="flex flex-wrap items-baseline gap-x-2 text-[#FECACA]">
                  <span className="font-mono font-semibold text-[#FACC15] shrink-0">
                    #0{item.index}
                  </span>
                  {item.title && (
                    <span className="font-medium text-[#F1F3F5] truncate max-w-[240px]">
                      {item.title}:
                    </span>
                  )}
                  <span className="break-all text-[#FECACA]">{item.error}</span>
                </div>
              ))}
              {batchProgress.stoppedEarly && (batchProgress.skippedCount ?? 0) > 0 && (
                <div className="text-[10.5px] text-[#FDE68A]/80">
                  Stopped batch loop after first error · {batchProgress.skippedCount} remaining clip
                  {batchProgress.skippedCount === 1 ? '' : 's'} not started.
                </div>
              )}
            </div>
          )}
          {batchProgress.running && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#0B0D10]">
              <div
                className="h-full bg-[#FACC15] transition-all duration-200"
                style={{
                  width: `${Math.max(4, Math.round((batchProgress.completed / Math.max(1, batchProgress.total)) * 100))}%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* 3-column editor layout: independent scroll on Columns 1 & 3, pinned center preview */}
      <div
        data-testid="clips-three-col-grid"
        className="grid grid-cols-1 gap-6 lg:flex-1 lg:min-h-0 lg:grid-cols-12 lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden"
      >
        {/* Left Rail: Ranked Viral Clips with selective range bar and per-clip source badges */}
        <aside
          data-testid="clips-col-left"
          className="space-y-2.5 lg:col-span-4 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:pr-2 clipforge-thin-scroll"
        >
          {clips.length > 1 && canTrimFromMaster && (
            <div
              data-testid="range-selection-toolbar"
              className="rounded-xl border border-[#222730] bg-[#13161C] p-3 text-[11px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[#F1F3F5]">
                  Range: <span className="font-mono text-[#FACC15]">{selectedRangeLabel}</span>{' '}
                  {multiClipRangePreview && (
                    <span
                      className={`font-mono tabular-nums ${
                        multiClipRangePreview.exceedsMaxUpload ? 'text-[#FCA5A5]' : 'text-[#86EFAC]'
                      }`}
                    >
                      (~{formatBytesCompact(multiClipRangePreview.estimatedBytes)})
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-1.5 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => setSelectedRangeIds([activeClip.id])}
                    className="rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRangeIds(clips.slice(0, Math.min(4, clips.length)).map((c) => c.id))}
                    className="rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
                  >
                    #1–#{Math.min(4, clips.length)}
                  </button>
                  {missingClips.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedRangeIds(missingClips.map((c) => c.id))}
                      className="rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
                    >
                      Missing ({missingClips.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedRangeIds(clips.map((c) => c.id))}
                    className="rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 text-[#8B94A5] hover:text-[#F1F3F5] cursor-pointer"
                  >
                    All ({clips.length})
                  </button>
                </div>
              </div>

              {multiClipRangePreview && multiClipRangePreview.exceedsMaxUpload && (
                <div className="mt-2.5 space-y-1.5 border-t border-[#222730] pt-2">
                  <div className="text-[10.5px] text-[#FCA5A5]">
                    Estimated ~{formatBytesCompact(multiClipRangePreview.estimatedBytes)} exceeds{' '}
                    {formatBytesCompact(serverLimits.maxUploadBytes)} cap. Pick fewer clips or:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={exportStatus !== 'idle' || Boolean(batchProgress?.running)}
                      onClick={() => handleTrimSelectedIndividually(selectedRangeClips)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#F59E0B]/45 bg-[#0B0D10] px-2 py-1 text-[10.5px] font-medium text-[#FACC15] hover:bg-[#1A1E26] disabled:opacity-50 cursor-pointer"
                    >
                      <Scissors className="h-3 w-3" />
                      Trim Individually ({selectedRangeClips.length})
                    </button>
                    {autoSplitBatches.length > 1 && autoSplitBatches.every((b) => !b.exceedsMaxUpload) && (
                      <button
                        type="button"
                        disabled={exportStatus !== 'idle' || Boolean(batchProgress?.running)}
                        onClick={handleAutoSplitAndExportBatches}
                        className="inline-flex items-center gap-1 rounded-md border border-[#222730] bg-[#0B0D10] px-2 py-1 text-[10.5px] font-medium text-[#F1F3F5] hover:border-[#FACC15]/50 hover:text-[#FACC15] disabled:opacity-50 cursor-pointer"
                      >
                        <Download className="h-3 w-3 text-[#FACC15]" />
                        Auto-Split ({autoSplitBatches.length} Batches ≤{formatBytesCompact(serverLimits.maxUploadBytes)})
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Category Filter Pills & Export Category */}
          <div
            data-testid="category-filter-bar"
            className="rounded-xl border border-[#222730] bg-[#13161C] p-2.5 space-y-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="cat-filter-all"
                onClick={() => setCategoryFilter('all')}
                className={`rounded-md border px-2 py-1 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  categoryFilter === 'all'
                    ? 'border-[#FACC15]/70 bg-[#FACC15]/15 text-[#FACC15]'
                    : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                }`}
              >
                All ({categoryCounts.all})
              </button>
              {REEL_CATEGORY_ORDER.map((catKey) => {
                const meta = getReelCategoryMeta(catKey);
                const count = categoryCounts[catKey];
                const active = categoryFilter === catKey;
                return (
                  <button
                    key={catKey}
                    type="button"
                    data-testid={`cat-filter-${catKey}`}
                    disabled={count === 0 && !active}
                    onClick={() => setCategoryFilter(catKey)}
                    className={`rounded-md border px-2 py-1 text-[10.5px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                      active
                        ? meta.activeFilterClass
                        : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                    }`}
                  >
                    {meta.shortLabel} ({count})
                  </button>
                );
              })}
            </div>
            {categoryFilter !== 'all' && readyFilteredClips.length > 0 && (
              <button
                type="button"
                disabled={exportStatus !== 'idle' || Boolean(batchProgress?.running)}
                onClick={() => handleExportBatch(readyFilteredClips)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#FACC15]/50 bg-[#0B0D10] px-2.5 py-1 text-[10.5px] font-semibold text-[#FACC15] transition-colors hover:bg-[#FACC15] hover:text-[#0B0D10] disabled:opacity-50 cursor-pointer"
              >
                <Download className="h-3 w-3" />
                Export Category ({readyFilteredClips.length})
              </button>
            )}
          </div>

          {filteredClips.length === 0 && (
            <div className="rounded-xl border border-[#222730] bg-[#13161C] p-5 text-center text-xs text-[#8B94A5]">
              No Reels in this category yet. Select &ldquo;All&rdquo; to view all clips.
            </div>
          )}

          {filteredClips.map((clip) => {
            const index = clips.findIndex((c) => c.id === clip.id);
            const active = clip.id === activeClip.id;
            const clipSegs = getEffectiveClipSegments(clip);
            const isClipJumpCut = isMultiSegmentClipActive(clip);
            const dur = Math.round(getStitchedDuration(clipSegs));
            const catMeta = getReelCategoryMeta(inferCategoryFromClip(clip));
            const outer = computeClipOuterBounds(clipSegs);
            const isExportingThis =
              exportingClipId === clip.id &&
              exportStatus !== 'trimming' &&
              (exportStatus !== 'idle' || Boolean(batchProgress?.running));
            const isTrimmingThis =
              exportingClipId === clip.id && exportStatus === 'trimming';
            const res = clipResolutions[clip.id] || emptyResolution;
            const isReady = res.status === 'ready_full' || res.status === 'ready_trimmed' || res.status === 'ready_range';
            const isMissing = res.status === 'needs_source';
            const isOversize = res.status === 'oversize_full';
            const clipEstBytes = estimateTrimmedSegmentBytes(dur + DEFAULT_TRIM_BUFFER_SEC * 2);
            const clipItselfTooLarge = clipEstBytes > serverLimits.maxUploadBytes;
            const isSelectedForRange = selectedRangeIds.includes(clip.id);
            const cardBlocked = blockedFallback?.clipId === clip.id && !hasAnyLocalSource;
            const busy = exportStatus !== 'idle' || Boolean(batchProgress?.running);

            return (
              <div
                key={clip.id}
                data-testid={`clip-card-${index + 1}`}
                data-source-status={res.status}
                className={`w-full rounded-xl border p-4 text-left transition-colors ${
                  active
                    ? 'border-[#FACC15]/80 bg-[#1A1E26]'
                    : 'border-[#222730] bg-[#13161C] hover:border-[#343B48] hover:bg-[#171B22]'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {canTrimFromMaster && clips.length > 1 && (
                    <input
                      type="checkbox"
                      checked={isSelectedForRange}
                      onChange={() => toggleRangeClipSelection(clip.id)}
                      aria-label={`Select Clip 0${index + 1} for Trim Range`}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#FACC15] cursor-pointer"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => handleLoadClip(clip.id)}
                    className="block min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#8B94A5] tabular-nums">
                      <span className="truncate">
                        0{index + 1} · {formatTimecode(outer.startSec)}–{formatTimecode(outer.endSec)} ({dur}s{isClipJumpCut ? ' cut' : ''})
                      </span>
                      <span className={`shrink-0 font-semibold ${clip.viralityScore >= 8 ? 'text-[#FACC15]' : 'text-[#CBD5E1]'}`}>
                        {clip.viralityScore}/10
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span
                        data-testid={`clip-category-badge-${index + 1}`}
                        className={`rounded border px-1.5 py-0.5 text-[9.5px] font-semibold leading-none whitespace-nowrap ${catMeta.badgeClass}`}
                      >
                        {catMeta.shortLabel}
                      </span>
                      {isClipJumpCut && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#FACC15]/40 bg-[#FACC15]/10 px-1.5 py-0.5 text-[9.5px] font-mono font-medium leading-none text-[#FDE047] whitespace-nowrap">
                          <Scissors className="h-2.5 w-2.5" />
                          Jump-Cut · {clipSegs.length} segs
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 text-sm font-semibold text-[#F1F3F5] leading-snug">
                      {clip.title}
                    </div>
                    <p className="mt-1 text-xs text-[#8B94A5] line-clamp-2">
                      “{clip.hookLine || clip.editedTranscript}”
                    </p>
                  </button>
                </div>

                {/* Explicit per-clip status badge: Ready / Exporting / Trimming / Needs Trim / Too Large */}
                {(hasAnyLocalSource || isExportingThis || isTrimmingThis) && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <span
                      data-testid={`clip-badge-${index + 1}`}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium ${
                        isExportingThis
                          ? 'bg-[#FACC15]/20 text-[#FACC15]'
                          : isTrimmingThis
                            ? 'bg-[#F59E0B]/20 text-[#FDE68A]'
                            : isReady
                              ? 'bg-[#22C55E]/15 text-[#86EFAC]'
                              : clipItselfTooLarge
                                ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                                : 'bg-[#F59E0B]/15 text-[#FDE68A]'
                      }`}
                    >
                      {isExportingThis || isTrimmingThis ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                      ) : isReady ? (
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                      ) : (
                        <AlertCircle className="h-3 w-3 shrink-0" />
                      )}
                      {isExportingThis
                        ? uploadPhaseLabel || 'Exporting...'
                        : isTrimmingThis
                          ? `Trimming... ${uploadProgress}%`
                          : res.status === 'ready_trimmed'
                            ? `Ready · Trimmed ${formatTimecode(res.coveredStartSec)}–${formatTimecode(res.coveredEndSec)}`
                            : res.status === 'ready_range'
                              ? `Ready · Range ${formatTimecode(res.coveredStartSec)}–${formatTimecode(res.coveredEndSec)}`
                              : res.status === 'ready_full'
                                ? 'Ready · Full MP4'
                                : clipItselfTooLarge
                                  ? `Too Large (~${formatBytesCompact(clipEstBytes)} > ${formatBytesCompact(serverLimits.maxUploadBytes)})`
                                  : isOversize
                                    ? `Needs Trim (~${formatBytesCompact(clipEstBytes)})`
                                    : 'Needs full video or clip upload'}
                    </span>

                    {res.status === 'ready_trimmed' && clipSources[clip.id] && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onClearClipSource(clip.id)}
                        className="text-[10px] text-[#8B94A5] hover:text-[#FCA5A5] cursor-pointer"
                      >
                        Remove clip
                      </button>
                    )}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 flex-1 truncate text-[11px] text-[#6B7280]">{clip.reason}</p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {hasAnyLocalSource && (isMissing || isOversize) && (
                      <>
                        {canTrimFromMaster && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleTrimClipToUpload(clip, true)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#F59E0B]/45 bg-[#0B0D10] px-2 py-1 text-[10.5px] font-medium text-[#FDE68A] hover:bg-[#1A1E26] disabled:opacity-60 whitespace-nowrap cursor-pointer"
                          >
                            <Scissors className="h-3 w-3" />
                            Trim &amp; Export
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onTriggerClipUpload(clip.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#222730] bg-[#0B0D10] px-2 py-1 text-[10.5px] font-medium text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#F1F3F5] disabled:opacity-60 whitespace-nowrap cursor-pointer"
                        >
                          <Upload className="h-3 w-3" />
                          Upload Clip
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={busy || (hasAnyLocalSource && (isMissing || isOversize))}
                      onClick={() => handleDownloadMp4(clip)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#FACC15]/50 bg-[#0B0D10] px-2.5 py-1 text-[11px] font-semibold text-[#FACC15] transition-colors hover:bg-[#FACC15] hover:text-[#0B0D10] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap cursor-pointer"
                    >
                      {isExportingThis ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      {isExportingThis ? 'Exporting...' : 'Download MP4'}
                    </button>
                  </div>
                </div>

                {cardBlocked && blockedFallback && (
                  <div className="mt-2.5 rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-2.5 text-[11px] text-[#FDE68A]">
                    <div className="flex items-start gap-1.5">
                      <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-[#F59E0B]" />
                      <span className="leading-snug">
                        YouTube blocked cloud download. Export captions now or attach an MP4 to burn.
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDownloadAss(clip)}
                        className="rounded border border-[#F59E0B]/35 bg-[#0B0D10] px-2 py-0.5 text-[10px] font-medium text-[#F1F3F5] hover:bg-[#1A1E26] cursor-pointer"
                      >
                        .ASS
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadSrt(clip)}
                        className="rounded border border-[#F59E0B]/35 bg-[#0B0D10] px-2 py-0.5 text-[10px] font-medium text-[#F1F3F5] hover:bg-[#1A1E26] cursor-pointer"
                      >
                        .SRT
                      </button>
                      <button
                        type="button"
                        onClick={onTriggerUpload}
                        className="rounded border border-[#222730] bg-[#13161C] px-2 py-0.5 text-[10px] font-medium text-[#CBD5E1] hover:text-[#F1F3F5] cursor-pointer"
                      >
                        Attach Full MP4
                      </button>
                      <button
                        type="button"
                        onClick={() => onTriggerClipUpload(clip.id)}
                        className="rounded border border-[#222730] bg-[#13161C] px-2 py-0.5 text-[10px] font-medium text-[#CBD5E1] hover:text-[#F1F3F5] cursor-pointer"
                      >
                        Upload Clip
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </aside>

        {/* Center: Pinned Sticky 9:16 Vertical Preview */}
        <section
          data-testid="clips-col-center"
          className="flex flex-col items-center lg:col-span-4 lg:sticky lg:top-0 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:px-1 clipforge-thin-scroll"
        >
          <div className="w-full max-w-[344px] lg:my-auto">
            {/* Preview source switch */}
            {sourceTabs.length > 1 && (
              <div
                className={`mb-2.5 grid gap-1 rounded-lg border border-[#222730] bg-[#13161C] p-1 ${
                  sourceTabs.length === 3 ? 'grid-cols-3' : 'grid-cols-2'
                }`}
              >
                {sourceTabs.map((tab) => {
                  const Icon = tab.icon;
                  const active = previewMode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setPreviewMode(tab.id)}
                      className={`inline-flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active ? 'bg-[#1A1E26] text-[#FACC15]' : 'text-[#8B94A5] hover:text-[#F1F3F5]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 9:16 Frame */}
            <div
              data-testid="vertical-preview-frame"
              data-framing={config.framingMode}
              data-source={previewMode}
              data-captions={config.captionsEnabled ? 'on' : 'off'}
              data-highlight={config.highlightWords ? 'on' : 'off'}
              data-hook-card={isActiveHookCardVisible ? 'on' : 'off'}
              className="relative mx-auto aspect-[9/16] w-full overflow-hidden rounded-2xl border border-[#222730] bg-[#07080A] shadow-2xl lg:max-w-[min(344px,max(220px,calc((100vh-345px)*9/16)))]"
            >
              {previewMode === 'local' && hasLocalVideo && activeLocalVideo ? (
                config.framingMode === 'blur' ? (
                  <>
                    <div className="absolute inset-0 bg-gradient-to-b from-[#161A22] via-[#0B0D10] to-[#07080A]" />
                    <video
                      ref={localBgVideoRef}
                      src={activeLocalVideo.objectUrl}
                      muted
                      playsInline
                      preload="auto"
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover blur-2xl brightness-[0.45]"
                    />
                    <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 overflow-hidden bg-black shadow-2xl">
                      <video
                        ref={localFgVideoRef}
                        src={activeLocalVideo.objectUrl}
                        muted={isMuted}
                        playsInline
                        preload="auto"
                        onLoadedMetadata={(e) => {
                          const el = e.currentTarget;
                          if (el.videoWidth > 0 && el.videoHeight > 0) {
                            setMeasuredVideoDims({ width: el.videoWidth, height: el.videoHeight });
                          }
                        }}
                        onTimeUpdate={handleLocalTimeUpdate}
                        onSeeked={handleLocalSeeked}
                        onPlay={() => setIsPlaying(true)}
                        onPause={() => setIsPlaying(false)}
                        className="aspect-video w-full object-contain bg-black"
                      />
                    </div>
                  </>
                ) : config.framingMode === 'split_50_50' ? (
                  <div className="flex h-full w-full flex-col bg-black">
                    <div className="relative h-1/2 w-full overflow-hidden bg-black">
                      <video
                        ref={localFgVideoRef}
                        src={activeLocalVideo.objectUrl}
                        muted={isMuted}
                        playsInline
                        preload="auto"
                        onLoadedMetadata={(e) => {
                          const el = e.currentTarget;
                          if (el.videoWidth > 0 && el.videoHeight > 0) {
                            setMeasuredVideoDims({ width: el.videoWidth, height: el.videoHeight });
                          }
                        }}
                        onTimeUpdate={handleLocalTimeUpdate}
                        onSeeked={handleLocalSeeked}
                        onPlay={() => setIsPlaying(true)}
                        onPause={() => setIsPlaying(false)}
                        style={topLocalSplitStyle}
                        className={topLocalSplitStyle ? 'bg-black' : 'h-full w-full object-cover'}
                      />
                    </div>
                    <div className="relative h-1/2 w-full overflow-hidden bg-[#0B0D10]">
                      <video
                        ref={localBgVideoRef}
                        src={activeLocalVideo.objectUrl}
                        muted
                        playsInline
                        preload="auto"
                        aria-hidden="true"
                        style={bottomLocalSplitStyle}
                        className={
                          bottomLocalSplitStyle
                            ? 'pointer-events-none bg-black'
                            : 'pointer-events-none h-full w-full object-cover'
                        }
                      />
                    </div>
                  </div>
                ) : (
                  <video
                    ref={localFgVideoRef}
                    src={activeLocalVideo.objectUrl}
                    muted={isMuted}
                    playsInline
                    preload="auto"
                    onLoadedMetadata={(e) => {
                      const el = e.currentTarget;
                      if (el.videoWidth > 0 && el.videoHeight > 0) {
                        setMeasuredVideoDims({ width: el.videoWidth, height: el.videoHeight });
                      }
                    }}
                    onTimeUpdate={handleLocalTimeUpdate}
                    onSeeked={handleLocalSeeked}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    className="h-full w-full object-cover"
                  />
                )
              ) : previewMode === 'youtube' && hasRealYouTube ? (
                <>
                  <div className="absolute inset-0 bg-gradient-to-b from-[#171B24] via-[#0B0D10] to-[#07080A]" />
                  {ytThumbUrl && !thumbFailed && (
                    <img
                      src={ytThumbUrl}
                      alt=""
                      aria-hidden="true"
                      referrerPolicy="no-referrer"
                      onError={() => setThumbFailed(true)}
                      className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover blur-2xl brightness-[0.42]"
                    />
                  )}
                  <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 overflow-hidden bg-black shadow-2xl aspect-video">
                    <YouTubeSyncedPlayer
                      ref={ytRef}
                      videoId={project.videoId}
                      title={activeClip.title}
                      startSec={
                        isJumpCutActive
                          ? activeSegments[Math.min(activeYtSegIdx, activeSegments.length - 1)]?.startSec ?? activeClip.startSec
                          : activeClip.startSec
                      }
                      endSec={
                        isJumpCutActive
                          ? activeSegments[Math.min(activeYtSegIdx, activeSegments.length - 1)]?.endSec ?? activeClip.endSec
                          : activeClip.endSec
                      }
                      onTimeUpdate={(offset) => {
                        if (!isJumpCutActive || activeSegments.length < 2) {
                          setCurrentTime(offset);
                          return;
                        }
                        const safeIdx = Math.min(activeYtSegIdx, activeSegments.length - 1);
                        const seg = activeSegments[safeIdx];
                        const segDur = Math.max(0.5, seg.endSec - seg.startSec);
                        let accBefore = 0;
                        for (let i = 0; i < safeIdx; i++) {
                          accBefore += Math.max(0, activeSegments[i].endSec - activeSegments[i].startSec);
                        }
                        if (offset >= segDur - 0.2 && safeIdx < activeSegments.length - 1) {
                          const nextIdx = safeIdx + 1;
                          setActiveYtSegIdx(nextIdx);
                          setCurrentTime(Math.min(clipDuration, accBefore + segDur));
                          return;
                        }
                        setCurrentTime(Math.min(clipDuration, accBefore + offset));
                      }}
                      onPlayingChange={(playing) => setIsPlaying(playing)}
                      onReadyStateChange={(ready) => setYtReady(ready)}
                      autoPlay={isJumpCutActive && isPlaying}
                    />
                  </div>
                </>
              ) : config.framingMode === 'blur' ? (
                <>
                  <img
                    src={imgSrc}
                    alt="Blurred studio background preview"
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 h-full w-full scale-125 object-cover blur-2xl brightness-[0.45]"
                  />
                  <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 overflow-hidden shadow-xl">
                    <img
                      src={imgSrc}
                      alt={activeClip.title}
                      referrerPolicy="no-referrer"
                      className="aspect-video w-full object-cover"
                    />
                  </div>
                </>
              ) : config.framingMode === 'split_50_50' ? (
                <div className="flex h-full w-full flex-col bg-[#07090D]">
                  <div className="relative h-1/2 w-full overflow-hidden bg-[#10141C]">
                    <img
                      src={imgSrc}
                      alt={`${activeClip.title} speaker crop`}
                      referrerPolicy="no-referrer"
                      style={simTopSplitStyle}
                      className={simTopSplitStyle ? '' : 'h-full w-full object-cover object-top'}
                    />
                  </div>
                  <div className="relative h-1/2 w-full overflow-hidden bg-[#0D131B]">
                    <svg
                      viewBox="0 0 360 320"
                      preserveAspectRatio="xMidYMid slice"
                      aria-hidden="true"
                      className="h-full w-full transition-transform duration-150"
                      style={{
                        transform: `scale(${previewBottomLayout.bottomZoom}) translate(${(0.5 - previewBottomLayout.bottomX) * 18}%, ${(0.5 - previewBottomLayout.bottomY) * 18}%)`,
                      }}
                    >
                      <defs>
                        <linearGradient id="chartBg" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#0F1722" />
                          <stop offset="100%" stopColor="#090D14" />
                        </linearGradient>
                      </defs>
                      <rect width="360" height="320" fill="url(#chartBg)" />
                      {[60, 120, 180, 240].map((y) => (
                        <line key={y} x1="0" y1={y} x2="360" y2={y} stroke="#1F2937" strokeWidth="1" />
                      ))}
                      {[60, 120, 180, 240, 300].map((x) => (
                        <line key={x} x1={x} y1="0" x2={x} y2="320" stroke="#1A2230" strokeWidth="1" />
                      ))}
                      <rect x="190" y="96" width="96" height="106" fill="#064E3B" fillOpacity="0.35" stroke="#10B981" strokeOpacity="0.3" />
                      {[
                        [40, 230, 195, 250, 185, '#3B82F6'],
                        [58, 210, 168, 224, 156, '#3B82F6'],
                        [76, 178, 134, 196, 120, '#3B82F6'],
                        [94, 140, 172, 188, 130, '#EF4444'],
                        [112, 164, 112, 176, 94, '#3B82F6'],
                        [130, 114, 72, 124, 52, '#3B82F6'],
                        [148, 76, 98, 118, 60, '#EF4444'],
                        [166, 98, 86, 112, 70, '#3B82F6'],
                        [184, 88, 132, 146, 80, '#EF4444'],
                        [202, 132, 166, 178, 124, '#EF4444'],
                        [220, 166, 148, 174, 138, '#3B82F6'],
                        [238, 148, 188, 200, 142, '#EF4444'],
                        [256, 188, 174, 198, 164, '#3B82F6'],
                        [274, 174, 210, 226, 168, '#EF4444'],
                      ].map(([x, o, c, lo, hi, color], idx) => {
                        const top = Math.min(Number(o), Number(c));
                        const h = Math.max(4, Math.abs(Number(o) - Number(c)));
                        return (
                          <g key={idx}>
                            <line
                              x1={Number(x)}
                              y1={Number(hi)}
                              x2={Number(x)}
                              y2={Number(lo)}
                              stroke={String(color)}
                              strokeWidth="2"
                            />
                            <rect
                              x={Number(x) - 5}
                              y={top}
                              width="10"
                              height={h}
                              rx="1"
                              fill={String(color)}
                            />
                          </g>
                        );
                      })}
                      <path
                        d="M30 222 Q95 162 145 96 T285 186"
                        fill="none"
                        stroke="#FACC15"
                        strokeWidth="2"
                        strokeOpacity="0.65"
                      />
                    </svg>
                    <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/55 px-1.5 py-0.5 font-mono text-[8.5px] text-white/65">
                      Chart Half · Sample Sim
                    </div>
                  </div>
                </div>
              ) : (
                <img
                  src={imgSrc}
                  alt={activeClip.title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover transition-[object-position] duration-150 ease-linear"
                  style={{ objectPosition: `${objectPositionX}% 50%` }}
                />
              )}

              {/* Split 50/50 Center Divider Line */}
              {isSplitMode && activeSplitLayout.showDivider && (
                <div
                  data-testid="split-divider-line"
                  className="pointer-events-none absolute inset-x-0 top-1/2 z-20 h-[2px] -translate-y-1/2"
                  style={{ backgroundColor: preset.dividerHex }}
                />
              )}

              {/* Contrast scrim */}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/30" />

              {/* Top quiet indicator */}
              <div className="pointer-events-none absolute inset-x-4 top-3 z-10 flex items-center justify-between font-mono text-[10px] text-white/80 tabular-nums">
                <span>
                  {config.exportProfile === 'draft' ? '720×1280 Draft' : '1080×1920 · 30fps'}
                </span>
                <span>
                  {config.framingMode === 'blur'
                    ? 'Blur Fill'
                    : config.framingMode === 'split_50_50'
                      ? 'Split 50/50'
                      : config.framingMode === 'crop'
                        ? 'Center Crop'
                        : 'Smart Track'}
                </span>
              </div>

              {/* Subtle Jump-Cut flash & badge on stitched seam */}
              {showActiveCutFlash && (
                <div
                  data-testid="jump-cut-flash-badge"
                  className="pointer-events-none absolute right-3 top-9 z-30 flex items-center gap-1 rounded bg-[#0B0D10]/90 px-2 py-0.5 font-mono text-[9.5px] font-bold tracking-wider text-white border"
                  style={{ borderColor: preset.hex }}
                >
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: preset.hex }} />
                  CUT
                </div>
              )}

              {/* Split Hook Banner OR Standard Top Hook Card */}
              {isSplitMode && isSplitBannerVisible ? (
                <SplitHookBannerOverlay
                  text={splitBannerText}
                  highlightColor={config.highlightColor}
                  badge={activeClip.hookCard?.badge || 'dot_amber'}
                />
              ) : (
                !isSplitMode &&
                isActiveHookCardVisible &&
                activeClip.hookCard && (
                  <TopHookCardOverlay
                    card={activeClip.hookCard}
                    framingMode={config.framingMode}
                    highlightColor={config.highlightColor}
                  />
                )
              )}

              {/* Center / Lower Pill Caption Box */}
              {showPillOverlay && (
                <PillCaptionOverlay
                  position={isSplitMode ? 'center' : 'lower'}
                  safeMarginPct={bottomMarginPct}
                  staticText={staticPillText}
                  words={activeCaptionGroup.words}
                  activeWordIdx={activeCaptionGroup.activeIdx}
                  highlightWords={config.highlightWords}
                  highlightColor={config.highlightColor}
                  badge={activeClip.hookCard?.badge || 'dot_amber'}
                  smartKeywordsEnabled={config.smartKeywordsEnabled !== false}
                  smartEmojiEnabled={Boolean(config.smartEmojiEnabled)}
                />
              )}

              {/* Trade Outcome Mini-HUD */}
              {activeClip.tradeHud?.enabled && (
                <TradeHudOverlay
                  hud={activeClip.tradeHud}
                  framingMode={config.framingMode}
                  highlightColor={config.highlightColor}
                  safeMarginPct={bottomMarginPct}
                />
              )}

              {/* Reels/Shorts/TikTok thin safe-zone hairline overlays */}
              <SafeZoneHairlines
                visible={showSafeZone}
                platform={config.safeZonePlatform || 'all'}
                bottomMarginPct={bottomMarginPct}
                safeMarginPx={config.safeMarginPx}
              />

              {/* Live clip-relative captions (avoid duplicating words when center pill is live-synced) */}
              {showStandardCaptions && (
                <div
                  data-testid="live-captions-overlay"
                  className="pointer-events-none absolute inset-x-5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-center"
                  style={{ bottom: `calc(${bottomMarginPct}% + 10px)` }}
                >
                  {activeCaptionGroup.words.map((w, idx) => {
                    const isActive = config.highlightWords && idx === activeCaptionGroup.activeIdx;
                    const kw =
                      config.smartKeywordsEnabled !== false
                        ? classifySmartTradingKeyword(w.word)
                        : null;
                    const wordColor = isActive
                      ? preset.hex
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
                        className={`inline-block text-[20px] font-extrabold uppercase leading-[1.12] tracking-tight transition-transform duration-100 ${
                          isActive ? 'animate-word-pop' : ''
                        }`}
                        style={{
                          color: wordColor,
                          textShadow:
                            '0 2px 0 #000, 0 -1px 0 #000, 2px 0 0 #000, -2px 0 0 #000, 0 5px 14px rgba(0,0,0,0.85)',
                        }}
                      >
                        {w.word}
                        {config.smartEmojiEnabled && kw?.previewEmoji ? ` ${kw.previewEmoji}` : ''}
                      </span>
                    );
                  })}
                </div>
              )}

              {previewMode === 'simulator' && (
                <button
                  type="button"
                  aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
                  onClick={handleTogglePlay}
                  className="absolute inset-0 cursor-pointer bg-transparent"
                />
              )}
            </div>

            {hasRealYouTube && previewMode === 'youtube' && (
              <a
                href={`https://www.youtube.com/watch?v=${project.videoId}&t=${Math.floor(activeClip.startSec)}s`}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#222730] bg-[#13161C] px-3 py-1.5 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:border-[#FACC15]/50 hover:text-[#FACC15]"
              >
                <ExternalLink className="h-3 w-3" />
                Open moment on YouTube ({formatTimecode(activeClip.startSec)})
              </a>
            )}

            {/* Playback & Quick Caption Controls */}
            <div className="mt-3 rounded-xl border border-[#222730] bg-[#13161C] p-3">
              <div className="flex items-center gap-2.5">
                <input
                  type="range"
                  min={0}
                  max={activePlaybackDuration}
                  step={0.05}
                  value={Math.min(currentTime, activePlaybackDuration)}
                  onChange={(e) => handleScrub(Number(e.target.value))}
                  aria-label="Clip playback timeline"
                  className="flex-1 min-w-0 accent-[#FACC15] cursor-pointer"
                />
                <span className="font-mono text-[11px] text-[#8B94A5] tabular-nums shrink-0">
                  {formatTimecode(currentTime)} / {formatTimecode(activePlaybackDuration)}
                </span>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FACC15] text-[#0B0D10] transition-colors hover:bg-[#EAB308] cursor-pointer"
                    aria-label={isPlaying ? 'Pause clip' : 'Play clip'}
                  >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[1px]" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleRestart}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#222730] bg-[#0B0D10] text-[#CBD5E1] transition-colors hover:bg-[#1A1E26] cursor-pointer"
                    aria-label="Restart preview"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                  {previewMode === 'local' && hasLocalVideo && (
                    <button
                      type="button"
                      onClick={() => setIsMuted((m) => !m)}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#222730] bg-[#0B0D10] text-[#CBD5E1] transition-colors hover:bg-[#1A1E26] cursor-pointer"
                      aria-label={isMuted ? 'Unmute video' : 'Mute video'}
                    >
                      {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="Safe-zone platform guide"
                    data-testid="safe-zone-platform-select"
                    value={config.safeZonePlatform || 'all'}
                    onChange={(e) =>
                      onConfigChange({ ...config, safeZonePlatform: e.target.value as SafeZonePlatform })
                    }
                    className="rounded border border-[#222730] bg-[#0B0D10] px-1.5 py-0.5 text-[10px] font-medium text-[#CBD5E1] outline-none focus:border-[#FACC15] cursor-pointer"
                  >
                    <option value="all">All UI</option>
                    <option value="reels">IG Reels</option>
                    <option value="shorts">YT Shorts</option>
                    <option value="tiktok">TikTok</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setShowSafeZone((s) => !s)}
                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#CBD5E1] hover:text-[#FACC15] whitespace-nowrap cursor-pointer"
                  >
                    {showSafeZone ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                    {showSafeZone ? 'Hide Safe Zone' : 'Show Safe Zone'}
                  </button>
                </div>
              </div>

              {/* Player-level quick toggles for Captions, Highlights, Hook & Pill */}
              <div className="mt-2.5 grid grid-cols-4 gap-1 border-t border-[#222730] pt-2.5">
                <button
                  type="button"
                  onClick={() => onConfigChange({ ...config, captionsEnabled: !config.captionsEnabled })}
                  aria-label="Toggle captions in player"
                  className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    config.captionsEnabled
                      ? 'bg-[#FACC15]/15 text-[#FACC15]'
                      : 'bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  <Type className="h-3 w-3 shrink-0" />
                  Captions
                </button>
                <button
                  type="button"
                  onClick={() => onConfigChange({ ...config, highlightWords: !config.highlightWords })}
                  disabled={!config.captionsEnabled && !isClipPillEnabled}
                  aria-label="Toggle word highlights in player"
                  className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                    config.highlightWords && (config.captionsEnabled || isClipPillEnabled)
                      ? 'bg-[#FACC15]/15 text-[#FACC15]'
                      : 'bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  <Highlighter className="h-3 w-3 shrink-0" />
                  Pop
                </button>
                <button
                  type="button"
                  onClick={() => onConfigChange({ ...config, topHookCardEnabled: !config.topHookCardEnabled })}
                  aria-label="Toggle global Top Hook Card default"
                  className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    config.topHookCardEnabled
                      ? 'bg-[#FACC15]/15 text-[#FACC15]'
                      : 'bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  <LayoutTemplate className="h-3 w-3 shrink-0" />
                  Hook
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleClipPillCaptions(!isClipPillEnabled)}
                  aria-label="Toggle pill captions in player"
                  className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    isClipPillEnabled
                      ? 'bg-[#FACC15]/15 text-[#FACC15]'
                      : 'bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  <LayoutTemplate className="h-3 w-3 shrink-0" />
                  Pill
                </button>
              </div>

              <div className="mt-2 flex items-center justify-between text-[11px] text-[#8B94A5]">
                <span>
                  {previewMode === 'local'
                    ? `Local MP4 · ${formatTimecode(exportWindow.startSec)}–${formatTimecode(exportWindow.endSec)}`
                    : previewMode === 'youtube'
                      ? ytReady
                        ? 'Synced to YouTube player'
                        : 'YouTube preview'
                      : 'Frame simulator'}
                </span>
                {previewMode === 'simulator' && (
                  <button
                    type="button"
                    onClick={toggleSpeakerFrame}
                    className="inline-flex items-center gap-1.5 font-medium text-[#CBD5E1] hover:text-[#FACC15] cursor-pointer"
                  >
                    {activeClip.speakerStyle === 'solo' ? (
                      <User className="h-3.5 w-3.5" />
                    ) : (
                      <Users className="h-3.5 w-3.5" />
                    )}
                    {activeClip.speakerStyle === 'solo' ? 'Solo Shot' : '2-Speaker'}
                  </button>
                )}
              </div>

              {isSourceShorterThanClip && activeLocalVideo && (
                <div
                  role="alert"
                  className="mt-2.5 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-amber-200"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    Attached video ({formatTimecode(activeLocalVideo.durationSec)}) is shorter than this clip’s timestamp ({formatTimecode(activeClip.startSec)}–{formatTimecode(activeClip.endSec)}). You may have attached the wrong MP4 for these captions.
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Right Panel: Independent Scrolling Edit Captions & 9:16 Export */}
        <div
          ref={editorSectionRef}
          data-testid="clips-col-right"
          className="lg:col-span-4 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:pr-2 clipforge-thin-scroll"
        >
          <CaptionEditorPanel
            clip={activeClip}
            clipIndex={activeClipIndex}
            config={config}
            onConfigChange={onConfigChange}
            editorMode={editorMode}
            onEditorModeChange={setEditorMode}
            draftCaption={draftCaption}
            onDraftCaptionChange={setDraftCaption}
            normalizedWords={normalizedClipWords}
            onLineTextEdit={handleLineTextEdit}
            onAdjustBounds={handleAdjustBounds}
            onApplyAndSync={handleApplyAndSync}
            onResetTiming={handleResetTiming}
            syncingCaptions={syncingCaptions}
            uploadedVideo={uploadedVideo}
            clipResolution={activeClipResolution}
            hasAnyLocalSource={hasAnyLocalSource}
            multiClipRangePreview={multiClipRangePreview}
            serverLimits={serverLimits}
            exportWindow={exportWindow}
            exportStatus={exportStatus}
            isBatchExporting={Boolean(batchProgress?.running)}
            uploadProgress={uploadProgress}
            uploadPhaseLabel={uploadPhaseLabel}
            exportError={exportError}
            onClearExportError={() => setExportError('')}
            blockedFallback={blockedFallback}
            onDismissBlockedFallback={() => setBlockedFallback(null)}
            toastMessage={toastMessage}
            onTriggerUpload={onTriggerUpload}
            onTriggerClipUpload={() => onTriggerClipUpload(activeClip.id)}
            onTrimClipToUpload={() => handleTrimClipToUpload(activeClip, false)}
            onTrimMultiClipRange={handleTrimMultiClipRange}
            selectedRangeLabel={selectedRangeLabel}
            selectedRangeCount={selectedRangeClips.length}
            autoSplitBatches={autoSplitBatches}
            onTrimSelectedIndividually={() => handleTrimSelectedIndividually(selectedRangeClips)}
            onAutoSplitExportBatches={handleAutoSplitAndExportBatches}
            onClearVideo={onClearVideo}
            onClearActiveClipSource={() => onClearClipSource(activeClip.id)}
            onDeleteCachedSource={async () => {
              await onDeleteCachedSource();
              showToast('Deleted cached source MP4 from server');
            }}
            onDownloadMp4={() => handleDownloadMp4(activeClip)}
            onDownloadAss={() => handleDownloadAss(activeClip)}
            onDownloadSrt={() => handleDownloadSrt(activeClip)}
            onSeekToSec={handleScrub}
            onUpdateHookCard={handleUpdateHookCard}
            onToggleClipHookCard={handleToggleClipHookCard}
            onRegenerateHookCard={handleRegenerateHookCard}
            onResetHookCard={handleResetHookCard}
            generatingHookCard={generatingHookCard}
            hookCardError={hookCardError}
            onUpdateSplitLayout={handleUpdateSplitLayout}
            onApplySplitPreset={handleApplySplitPreset}
            onResetSplitLayout={handleResetSplitLayout}
            onAutoScanFace={() => void runFaceScanForClip(activeClip, true)}
            faceScanning={faceScanning}
            faceScanProgress={faceScanProgress}
            faceScanLabel={faceScanLabel}
            canAutoScanFace={Boolean(hasLocalVideo && activeLocalVideo?.objectUrl)}
            onToggleClipPillCaptions={handleToggleClipPillCaptions}
            onUpdatePillHookText={handleUpdatePillHookText}
            onUpdateSplitHookBannerText={handleUpdateSplitHookBannerText}
            onAutoGeneratePillAndBanner={handleAutoGeneratePillAndBanner}
            sourceDimensions={sourceDims}
            activeSegments={activeSegments}
            stitchedDurationSec={clipDuration}
            onToggleJumpCuts={handleToggleJumpCuts}
            onToggleCutBadge={handleToggleCutBadge}
            onAutoSplitJumpCuts={handleAutoSplitJumpCuts}
            onAddSubSegment={handleAddSubSegment}
            onRemoveSubSegment={handleRemoveSubSegment}
            onUpdateSubSegment={handleUpdateSubSegment}
            onMoveSubSegment={handleMoveSubSegment}
            onSeekToStitchedSec={handleScrub}
            onToggleAutoZoom={handleToggleAutoZoom}
            onGenerateAutoZoom={handleGenerateAutoZoom}
            onUpdateTradeHud={handleUpdateTradeHud}
            onAutoDetectTradeHud={handleAutoDetectTradeHud}
            onGenerateHookAb={handleGenerateHookAb}
            onApplyHookVariation={handleApplyHookVariation}
            generatingHooks={generatingHooks}
            onGenerateCaptionPack={handleGenerateCaptionPack}
            generatingPack={generatingPack}
            coverCandidates={coverCandidatesByClip[activeClip.id] || []}
            selectedCoverId={selectedCoverByClip[activeClip.id] || ''}
            onSelectCoverId={(id) =>
              setSelectedCoverByClip((prev) => ({ ...prev, [activeClip.id]: id }))
            }
            onExtractCovers={handleExtractCovers}
            extractingCovers={extractingCovers}
            onDownloadCover={handleDownloadCover}
            onAddToRenderQueue={() => handleEnqueueClips([activeClip])}
          />
        </div>
      </div>
    </div>
  );
}
