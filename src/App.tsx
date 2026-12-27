import { useCallback, useEffect, useRef, useState } from 'react';
import { Clapperboard, Film, Scissors, Upload, X } from 'lucide-react';
import type {
  AppTab,
  ClipSourceMap,
  ServerUploadLimits,
  StudioConfig,
  UploadedSourceKind,
  UploadedVideoState,
  VideoProject,
  ViralClip,
} from './types.ts';
import { DEFAULT_CONFIG } from './types.ts';
import { StudioView } from './components/StudioView.tsx';
import { ClipsEditorView } from './components/ClipsEditorView.tsx';
import {
  checkServerSourceCache,
  computeFileFingerprintSourceId,
  DEFAULT_SERVER_LIMITS,
  deleteServerSourceCache,
  fetchServerUploadLimits,
} from './utils/exportClient.ts';
import {
  formatUploadLimitError,
  getSafeVideoExtension,
  parseTrimOffsetFromFilename,
} from './utils/exportHelpers.ts';

const STORAGE_CONFIG_KEY = 'clipforge_config_v2';
const STORAGE_PROJECT_KEY = 'clipforge_project_v1';

export interface SelectVideoOptions {
  targetClipId?: string;
  sourceOffsetSec?: number;
  coveredEndSec?: number;
  isTrimmedSegment?: boolean;
  sourceKind?: UploadedSourceKind;
  scopedClipIds?: string[];
}

function revokeUploadedState(entry: UploadedVideoState | null | undefined) {
  if (!entry) return;
  if (entry.objectUrl) {
    URL.revokeObjectURL(entry.objectUrl);
  }
  if (entry.serverToken) {
    fetch(`/api/upload-video/${entry.serverToken}`, { method: 'DELETE' }).catch(() => {});
  }
}

function probeLocalVideoMetadata(
  objectUrl: string
): Promise<{ durationSec: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const cleanup = () => {
      video.removeAttribute('src');
      video.load();
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve({ durationSec: 0, width: 0, height: 0 });
    }, 5000);
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      const result = {
        durationSec:
          Number.isFinite(video.duration) && video.duration > 0
            ? Number(video.duration.toFixed(2))
            : 0,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
      };
      cleanup();
      resolve(result);
    };
    video.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve({ durationSec: 0, width: 0, height: 0 });
    };
    video.src = objectUrl;
  });
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('studio');
  const [config, setConfig] = useState<StudioConfig>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_CONFIG_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<StudioConfig>;
        return {
          ...DEFAULT_CONFIG,
          ...parsed,
          splitLayout: {
            ...DEFAULT_CONFIG.splitLayout,
            ...(parsed.splitLayout || {}),
          },
        };
      }
    } catch {
      // ignore corrupted storage
    }
    return DEFAULT_CONFIG;
  });

  const [project, setProject] = useState<VideoProject | null>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_PROJECT_KEY);
      if (saved) {
        return JSON.parse(saved) as VideoProject;
      }
    } catch {
      // ignore corrupted storage
    }
    return null;
  });

  const [uploadedVideo, setUploadedVideo] = useState<UploadedVideoState | null>(null);
  const [clipSources, setClipSources] = useState<ClipSourceMap>({});
  const [serverLimits, setServerLimits] = useState<ServerUploadLimits>(DEFAULT_SERVER_LIMITS);
  const [uploadError, setUploadError] = useState('');

  const globalVideoInputRef = useRef<HTMLInputElement | null>(null);
  const clipVideoInputRef = useRef<HTMLInputElement | null>(null);
  const pendingClipUploadIdRef = useRef<string | null>(null);
  const uploadedVideoRef = useRef<UploadedVideoState | null>(null);
  const clipSourcesRef = useRef<ClipSourceMap>({});
  const projectRef = useRef<VideoProject | null>(null);

  uploadedVideoRef.current = uploadedVideo;
  clipSourcesRef.current = clipSources;
  projectRef.current = project;

  useEffect(() => {
    fetchServerUploadLimits().then(setServerLimits);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // ignore storage quota
    }
  }, [config]);

  useEffect(() => {
    if (!project) return;
    try {
      localStorage.setItem(STORAGE_PROJECT_KEY, JSON.stringify(project));
    } catch {
      // ignore storage quota
    }
  }, [project]);

  useEffect(() => {
    return () => {
      if (uploadedVideoRef.current?.objectUrl) {
        URL.revokeObjectURL(uploadedVideoRef.current.objectUrl);
      }
      for (const entry of Object.values(clipSourcesRef.current)) {
        if (entry?.objectUrl) {
          URL.revokeObjectURL(entry.objectUrl);
        }
      }
    };
  }, []);

  const handleUpdateClip = useCallback((clipId: string, updater: (clip: ViralClip) => ViralClip) => {
    setProject((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        clips: prev.clips.map((c) => (c.id === clipId ? updater(c) : c)),
      };
    });
  }, []);

  const handleClearVideo = useCallback(() => {
    setUploadError('');
    setUploadedVideo((prev) => {
      revokeUploadedState(prev);
      return null;
    });
  }, []);

  const handleClearClipSource = useCallback((clipId: string) => {
    setUploadError('');
    setClipSources((prev) => {
      const existing = prev[clipId];
      if (!existing) return prev;
      revokeUploadedState(existing);
      const next = { ...prev };
      delete next[clipId];
      return next;
    });
  }, []);

  const handleClearAllClipSources = useCallback(() => {
    setClipSources((prev) => {
      for (const entry of Object.values(prev)) {
        revokeUploadedState(entry);
      }
      return {};
    });
  }, []);

  const handleServerVideoUploaded = useCallback(
    (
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
    ) => {
      if (targetClipId) {
        setClipSources((prev) => {
          const current = prev[targetClipId];
          if (!current) return prev;
          const durationSec = info.durationSec || current.durationSec;
          const offset = current.sourceOffsetSec ?? 0;
          return {
            ...prev,
            [targetClipId]: {
              ...current,
              serverToken: info.token,
              durationSec,
              coveredEndSec: current.coveredEndSec ?? (durationSec > 0 ? offset + durationSec : undefined),
              width: info.width || current.width,
              height: info.height || current.height,
              hasAudio: info.hasAudio,
            },
          };
        });
        return;
      }

      setUploadedVideo((prev) => {
        if (!prev) return prev;
        const durationSec = info.durationSec || prev.durationSec;
        const offset = prev.sourceOffsetSec ?? 0;
        const nextSourceId = info.sourceId || prev.sourceId;
        return {
          ...prev,
          serverToken: info.token,
          durationSec,
          coveredEndSec: prev.coveredEndSec ?? (durationSec > 0 ? offset + durationSec : undefined),
          width: info.width || prev.width,
          height: info.height || prev.height,
          hasAudio: info.hasAudio,
          sourceId: nextSourceId,
          cachedOnServer: Boolean(info.cachedOnServer ?? (prev.sourceKind === 'full' && nextSourceId)),
          exportedClipIds: info.exportedClipIds ?? prev.exportedClipIds ?? [],
        };
      });
    },
    []
  );

  const handleSourceClipExported = useCallback(
    (clipId: string, opts?: { autoDeleted?: boolean; sourceId?: string }) => {
      setUploadedVideo((prev) => {
        if (!prev) return prev;
        if (opts?.sourceId && prev.sourceId && opts.sourceId !== prev.sourceId) {
          return prev;
        }
        const nextExported = Array.from(new Set([...(prev.exportedClipIds || []), clipId]));
        if (opts?.autoDeleted) {
          return {
            ...prev,
            serverToken: undefined,
            cachedOnServer: false,
            exportedClipIds: nextExported,
          };
        }
        return {
          ...prev,
          exportedClipIds: nextExported,
        };
      });
    },
    []
  );

  const handleDeleteCachedSource = useCallback(async () => {
    const current = uploadedVideoRef.current;
    if (!current) return;
    if (current.sourceId) {
      await deleteServerSourceCache(current.sourceId);
    }
    if (current.serverToken) {
      fetch(`/api/upload-video/${current.serverToken}`, { method: 'DELETE' }).catch(() => {});
    }
    setUploadedVideo((prev) =>
      prev
        ? {
            ...prev,
            serverToken: undefined,
            cachedOnServer: false,
            exportedClipIds: [],
          }
        : prev
    );
  }, []);

  const handleInvalidateServerToken = useCallback((targetClipId?: string) => {
    if (targetClipId) {
      setClipSources((prev) => {
        const current = prev[targetClipId];
        if (!current) return prev;
        return {
          ...prev,
          [targetClipId]: { ...current, serverToken: undefined },
        };
      });
      return;
    }
    setUploadedVideo((prev) =>
      prev ? { ...prev, serverToken: undefined, cachedOnServer: false } : prev
    );
  }, []);

  const handleSelectVideoFile = useCallback(
    async (file: File, opts?: SelectVideoOptions) => {
      setUploadError('');
      if (!getSafeVideoExtension(file.name)) {
        setUploadError('Please choose an MP4, MOV, WebM, MKV, or M4V video file.');
        return;
      }
      if (file.size === 0) {
        setUploadError('The selected video file is empty.');
        return;
      }
      if (file.size > serverLimits.maxUploadBytes && !opts?.targetClipId) {
        setUploadError(
          formatUploadLimitError({
            status: 413,
            fileSizeBytes: file.size,
            maxUploadBytes: serverLimits.maxUploadBytes,
            proxyLimitBytes: serverLimits.proxySingleRequestLimitBytes,
          })
        );
      } else if (file.size > serverLimits.maxUploadBytes && opts?.targetClipId) {
        setUploadError(
          formatUploadLimitError({
            status: 413,
            fileSizeBytes: file.size,
            maxUploadBytes: serverLimits.maxUploadBytes,
            proxyLimitBytes: serverLimits.proxySingleRequestLimitBytes,
          })
        );
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      const meta = await probeLocalVideoMetadata(objectUrl);

      const parsedRange = parseTrimOffsetFromFilename(file.name);
      const inferredOffset =
        typeof opts?.sourceOffsetSec === 'number'
          ? opts.sourceOffsetSec
          : parsedRange
            ? parsedRange.startSec
            : 0;
      const inferredCoveredEnd =
        typeof opts?.coveredEndSec === 'number'
          ? opts.coveredEndSec
          : parsedRange
            ? parsedRange.endSec
            : meta.durationSec > 0
              ? inferredOffset + meta.durationSec
              : undefined;

      const targetClipId = opts?.targetClipId;
      const sourceKind: UploadedSourceKind =
        opts?.sourceKind ||
        (targetClipId || opts?.isTrimmedSegment
          ? 'trimmed_clip'
          : parsedRange
            ? 'trimmed_clip'
            : 'full');

      const scopedClipIds =
        opts?.scopedClipIds && opts.scopedClipIds.length > 0
          ? opts.scopedClipIds
          : targetClipId
            ? [targetClipId]
            : undefined;

      const sourceId = sourceKind === 'full' ? await computeFileFingerprintSourceId(file) : undefined;
      let cacheMatch: Awaited<ReturnType<typeof checkServerSourceCache>> = { cached: false };
      if (sourceKind === 'full' && sourceId && file.size <= serverLimits.maxUploadBytes) {
        cacheMatch = await checkServerSourceCache({
          sourceId,
          fileSize: file.size,
          expectedClipIds: projectRef.current?.clips.map((c) => c.id) || [],
        });
      }

      const nextState: UploadedVideoState = {
        file,
        objectUrl,
        name: file.name,
        sizeBytes: file.size,
        durationSec:
          cacheMatch.info?.durationSec ||
          meta.durationSec ||
          (parsedRange ? Math.max(0.5, parsedRange.endSec - parsedRange.startSec) : 0),
        width: cacheMatch.info?.width || meta.width,
        height: cacheMatch.info?.height || meta.height,
        hasAudio: cacheMatch.info ? cacheMatch.info.hasAudio : true,
        serverToken: cacheMatch.info?.token,
        sourceOffsetSec: inferredOffset,
        coveredEndSec: inferredCoveredEnd,
        isTrimmedSegment: sourceKind !== 'full',
        sourceKind,
        scopedClipIds,
        sourceId,
        cachedOnServer: Boolean(cacheMatch.cached && cacheMatch.info?.token),
        exportedClipIds: cacheMatch.info?.exportedClipIds || [],
      };

      if (targetClipId) {
        setClipSources((prev) => {
          revokeUploadedState(prev[targetClipId]);
          return {
            ...prev,
            [targetClipId]: {
              ...nextState,
              sourceKind: 'trimmed_clip',
              scopedClipIds: [targetClipId],
              isTrimmedSegment: true,
            },
          };
        });
        return;
      }

      setUploadedVideo((prev) => {
        revokeUploadedState(prev);
        return nextState;
      });
    },
    [serverLimits.maxUploadBytes, serverLimits.proxySingleRequestLimitBytes]
  );

  const handleGlobalFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await handleSelectVideoFile(file);
  };

  const triggerGlobalUpload = () => {
    globalVideoInputRef.current?.click();
  };

  const triggerClipUpload = (clipId: string) => {
    pendingClipUploadIdRef.current = clipId;
    clipVideoInputRef.current?.click();
  };

  const handleClipFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetClipId = pendingClipUploadIdRef.current;
    pendingClipUploadIdRef.current = null;
    e.target.value = '';
    if (!file || !targetClipId) return;

    const matchingClip = projectRef.current?.clips.find((c) => c.id === targetClipId);
    const parsedRange = parseTrimOffsetFromFilename(file.name);
    const objectUrl = URL.createObjectURL(file);
    const meta = await probeLocalVideoMetadata(objectUrl);
    URL.revokeObjectURL(objectUrl);

    let sourceOffsetSec = parsedRange ? parsedRange.startSec : 0;
    let coveredEndSec = parsedRange ? parsedRange.endSec : undefined;
    if (!parsedRange && matchingClip && meta.durationSec > 0) {
      const clipDur = Math.max(0.5, matchingClip.endSec - matchingClip.startSec);
      const isShortSegment =
        meta.durationSec < matchingClip.startSec - 2 || meta.durationSec <= clipDur + 45;
      if (isShortSegment) {
        const extra = Math.max(0, meta.durationSec - clipDur);
        const leadIn = Math.min(2, extra / 2);
        sourceOffsetSec = Math.max(0, Number((matchingClip.startSec - leadIn).toFixed(2)));
        coveredEndSec = Number((sourceOffsetSec + meta.durationSec).toFixed(2));
      } else {
        sourceOffsetSec = 0;
        coveredEndSec = meta.durationSec;
      }
    }

    await handleSelectVideoFile(file, {
      targetClipId,
      sourceKind: 'trimmed_clip',
      scopedClipIds: [targetClipId],
      isTrimmedSegment: true,
      sourceOffsetSec,
      coveredEndSec,
    });
  };

  const handleProjectCreated = (next: VideoProject) => {
    handleClearAllClipSources();
    if (project?.videoId !== next.videoId) {
      handleClearVideo();
    }
    setProject(next);
    setActiveTab('clips');
  };

  const attachedCount = (uploadedVideo ? 1 : 0) + Object.keys(clipSources).length;
  const isClipsTab = activeTab === 'clips';

  return (
    <div
      className={`flex min-h-screen flex-col bg-[#0B0D10] text-[#F1F3F5] ${
        isClipsTab ? 'lg:h-screen lg:overflow-hidden' : ''
      }`}
    >
      <input
        ref={globalVideoInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v"
        onChange={handleGlobalFileChange}
        className="hidden"
        aria-label="Upload source MP4 video"
      />
      <input
        ref={clipVideoInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v"
        onChange={handleClipFileChange}
        className="hidden"
        aria-label="Upload single clip MP4 segment"
      />

      {/* Minimal Top Navigation Bar */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-[#222730] bg-[#0B0D10]/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#FACC15] text-[#0B0D10]">
              <Scissors className="h-4 w-4 stroke-[2.2]" />
            </div>
            <span className="text-[15px] font-semibold tracking-tight text-[#F1F3F5]">ClipForge</span>
          </div>

          <nav className="flex items-center gap-1" aria-label="Primary Workspace">
            <button
              type="button"
              onClick={() => setActiveTab('studio')}
              className={`relative inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'studio' ? 'text-[#F1F3F5]' : 'text-[#8B94A5] hover:text-[#CBD5E1]'
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5" />
              Studio
              {activeTab === 'studio' && (
                <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-[#FACC15]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('clips')}
              className={`relative inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'clips' ? 'text-[#F1F3F5]' : 'text-[#8B94A5] hover:text-[#CBD5E1]'
              }`}
            >
              <Film className="h-3.5 w-3.5" />
              Clips
              {project && (
                <span className="font-mono text-[11px] text-[#8B94A5] tabular-nums">
                  {project.clips.length}
                </span>
              )}
              {activeTab === 'clips' && (
                <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-[#FACC15]" />
              )}
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={triggerGlobalUpload}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                attachedCount > 0
                  ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#86EFAC] hover:bg-[#22C55E]/15'
                  : 'border-[#222730] bg-[#13161C] text-[#CBD5E1] hover:border-[#343B48] hover:text-[#F1F3F5]'
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              {uploadedVideo?.cachedOnServer
                ? 'Cached MP4'
                : uploadedVideo
                  ? 'MP4 Attached'
                  : Object.keys(clipSources).length > 0
                    ? `${Object.keys(clipSources).length} Clip${Object.keys(clipSources).length > 1 ? 's' : ''}`
                    : 'Attach MP4'}
            </button>
          </div>
        </div>
      </header>

      {uploadError && (
        <div className="shrink-0 border-b border-[#EF4444]/30 bg-[#EF4444]/10 px-6 py-2 text-xs text-[#FCA5A5]">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4">
            <span>{uploadError}</span>
            <button
              type="button"
              onClick={() => setUploadError('')}
              aria-label="Dismiss upload error"
              className="text-[#FCA5A5] hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      <main className={isClipsTab ? 'flex flex-1 flex-col lg:min-h-0 lg:overflow-hidden' : 'flex-1'}>
        {activeTab === 'studio' ? (
          <StudioView
            config={config}
            onConfigChange={setConfig}
            onProjectCreated={handleProjectCreated}
            hasExistingProject={Boolean(project)}
            onJumpToClips={() => setActiveTab('clips')}
            uploadedVideo={uploadedVideo}
            serverLimits={serverLimits}
            onSelectVideoFile={(file) => {
              void handleSelectVideoFile(file);
            }}
            onClearVideo={handleClearVideo}
          />
        ) : (
          <ClipsEditorView
            project={project}
            config={config}
            onConfigChange={setConfig}
            onUpdateClip={handleUpdateClip}
            onGoToStudio={() => setActiveTab('studio')}
            uploadedVideo={uploadedVideo}
            clipSources={clipSources}
            serverLimits={serverLimits}
            onSelectVideoFile={handleSelectVideoFile}
            onTriggerUpload={triggerGlobalUpload}
            onTriggerClipUpload={triggerClipUpload}
            onClearVideo={handleClearVideo}
            onClearClipSource={handleClearClipSource}
            onServerVideoUploaded={handleServerVideoUploaded}
            onInvalidateServerToken={handleInvalidateServerToken}
            onSourceClipExported={handleSourceClipExported}
            onDeleteCachedSource={handleDeleteCachedSource}
          />
        )}
      </main>
    </div>
  );
}
