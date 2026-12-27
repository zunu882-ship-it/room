import { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Film,
  Highlighter,
  LayoutTemplate,
  Loader2,
  Play,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import type {
  FramingMode,
  HighlightColorKey,
  LanguageCode,
  ServerUploadLimits,
  StudioConfig,
  TranscriptSegment,
  UploadedVideoState,
  VideoProject,
} from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import { formatUploadSizeMb, getVideoSpeedTip } from '../utils/exportHelpers.ts';
import {
  extractYouTubeVideoId,
  formatTimecode,
  parseRawTranscriptText,
} from '../utils/subtitles.ts';

interface StudioViewProps {
  config: StudioConfig;
  onConfigChange: (next: StudioConfig) => void;
  onProjectCreated: (project: VideoProject) => void;
  hasExistingProject: boolean;
  onJumpToClips: () => void;
  uploadedVideo: UploadedVideoState | null;
  serverLimits: ServerUploadLimits;
  onSelectVideoFile: (file: File) => void;
  onClearVideo: () => void;
}

const LANGUAGES: Array<{ value: LanguageCode; label: string }> = [
  { value: 'hinglish', label: 'Hinglish' },
  { value: 'hindi', label: 'Hindi' },
  { value: 'urdu', label: 'Urdu' },
  { value: 'english', label: 'English' },
];

const FRAMING_MODES: Array<{ value: FramingMode; label: string; hint: string }> = [
  { value: 'split_50_50', label: 'Split 50/50', hint: 'Speaker top + chart bottom' },
  { value: 'blur', label: 'Blur Fill', hint: 'Keeps charts & speaker visible' },
  { value: 'crop', label: 'Center Crop', hint: 'Full-bleed 9:16 vertical crop' },
  { value: 'smart_track', label: 'Smart Track', hint: 'Simulated speaker pan preview' },
];

function segmentsToEditableText(segments: TranscriptSegment[]): string {
  return segments.map((s) => `[${formatTimecode(s.startSec)}] ${s.text}`).join('\n');
}

export function StudioView({
  config,
  onConfigChange,
  onProjectCreated,
  hasExistingProject,
  onJumpToClips,
  uploadedVideo,
  serverLimits,
  onSelectVideoFile,
  onClearVideo,
}: StudioViewProps) {
  const [urlInput, setUrlInput] = useState('');
  const [videoTitle, setVideoTitle] = useState('');
  const [transcriptText, setTranscriptText] = useState('');
  const [transcriptSourceVid, setTranscriptSourceVid] = useState('');
  const [fetchedSegments, setFetchedSegments] = useState<TranscriptSegment[] | null>(null);
  const [fetchingTranscript, setFetchingTranscript] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const [showTranscriptDrawer, setShowTranscriptDrawer] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mp4InputRef = useRef<HTMLInputElement | null>(null);

  const parsedPreview = useMemo(() => {
    const raw = transcriptText.trim();
    if (!raw) return { count: 0, durationSec: 0 };
    const segs = parseRawTranscriptText(raw);
    if (segs.length === 0) return { count: 0, durationSec: 0 };
    return { count: segs.length, durationSec: segs[segs.length - 1].endSec };
  }, [transcriptText]);

  const handleUrlChange = (nextUrl: string) => {
    setUrlInput(nextUrl);
    setErrorMessage('');
    const nextVid = extractYouTubeVideoId(nextUrl.trim());
    // Clear stale transcript whenever URL is cleared or switched to a different video
    if (
      transcriptSourceVid &&
      transcriptSourceVid !== 'custom' &&
      (!nextVid || nextVid !== transcriptSourceVid)
    ) {
      setFetchedSegments(null);
      setTranscriptText('');
      setVideoTitle('');
      setTranscriptSourceVid('');
      setStatusMessage('');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMessage('');
    try {
      const raw = await file.text();
      const parsed = parseRawTranscriptText(raw);
      if (parsed.length === 0) {
        setErrorMessage('Uploaded file did not contain readable transcript text.');
        return;
      }
      setFetchedSegments(parsed);
      setTranscriptText(segmentsToEditableText(parsed));
      setTranscriptSourceVid(extractYouTubeVideoId(urlInput.trim()) || 'custom');
      setShowTranscriptDrawer(true);
      if (!videoTitle) setVideoTitle(file.name.replace(/\.(txt|srt|vtt)$/i, ''));
      const dur = parsed[parsed.length - 1].endSec;
      setStatusMessage(`Imported ${file.name} (${parsed.length} lines · ${formatTimecode(dur)}). Click Generate Clips.`);
    } catch {
      setErrorMessage('Failed to read the selected transcript file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleMp4Selected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onSelectVideoFile(file);
  };

  const handleGenerateClips = async () => {
    if (analyzing || fetchingTranscript) return;
    const trimmedUrl = urlInput.trim();
    const vid = extractYouTubeVideoId(trimmedUrl);
    const raw = transcriptText.trim();

    const transcriptMatchesCurrentUrl =
      Boolean(raw) &&
      (transcriptSourceVid === 'custom' ||
        (Boolean(vid) && transcriptSourceVid === vid) ||
        (!vid && !transcriptSourceVid));

    let segmentsToSend: TranscriptSegment[] = [];
    let resolvedTitle = videoTitle.trim();

    if (transcriptMatchesCurrentUrl) {
      const parsed = parseRawTranscriptText(raw);
      segmentsToSend = parsed.length >= 2 ? parsed : fetchedSegments || parsed;
    } else if (!trimmedUrl) {
      setErrorMessage('Paste a YouTube URL first, or paste/upload a transcript below.');
      return;
    } else if (!vid) {
      setErrorMessage('Paste a valid YouTube URL (watch, live, shorts, or youtu.be link) to generate clips.');
      return;
    }

    setErrorMessage('');
    setAnalyzing(true);

    try {
      if (!transcriptMatchesCurrentUrl && trimmedUrl && vid) {
        setFetchingTranscript(true);
        setStatusMessage(`Fetching YouTube captions for ${vid}...`);

        try {
          const capResp = await fetch('/api/fetch-transcript', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: trimmedUrl, language: config.language }),
          });
          const capData = (await capResp.json().catch(() => ({}))) as {
            error?: string;
            title?: string;
            segments?: TranscriptSegment[];
            source?: string;
          };
          if (!capResp.ok || !capData.segments || capData.segments.length === 0) {
            if (capData.title) {
              resolvedTitle = capData.title;
              setVideoTitle(capData.title);
            }
            setErrorMessage(
              capData.error ||
                'YouTube blocked auto-captions and the server fallback could not retrieve a transcript. Copy the transcript from YouTube or upload a .txt/.srt/.vtt file below.'
            );
            setShowTranscriptDrawer(true);
            setStatusMessage('');
            return;
          }
          resolvedTitle = capData.title || `YouTube Video (${vid})`;
          setVideoTitle(resolvedTitle);
          setFetchedSegments(capData.segments);
          setTranscriptSourceVid(vid);
          setTranscriptText(segmentsToEditableText(capData.segments));
          segmentsToSend = capData.segments;
          if (capData.source === 'audio_transcribe') {
            setStatusMessage('Captions blocked — recovered transcript via audio fallback...');
          } else if (capData.source === 'youtube_player_fallback' || capData.source === 'ytdlp_captions') {
            setStatusMessage('Recovered captions via server fallback...');
          }
        } catch {
          setErrorMessage(
            'Could not reach YouTube captions or server fallback right now. Paste the transcript or upload a .txt/.srt/.vtt file below.'
          );
          setShowTranscriptDrawer(true);
          setStatusMessage('');
          return;
        } finally {
          setFetchingTranscript(false);
        }
      }

      if (segmentsToSend.length === 0) {
        setErrorMessage('No readable captions found. Paste a timestamped transcript below.');
        setShowTranscriptDrawer(true);
        return;
      }

      const estChunks = Math.max(
        1,
        Math.ceil((segmentsToSend[segmentsToSend.length - 1].endSec - segmentsToSend[0].startSec) / 1200)
      );
      setStatusMessage(
        `Generating viral clips from ${segmentsToSend.length} lines (${estChunks} chunk${estChunks > 1 ? 's' : ''})...`
      );

      const resp = await fetch('/api/analyze-transcript', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segments: segmentsToSend,
          targetClips: config.targetClips,
          language: config.language,
          categoryWise: config.categoryWiseReels !== false,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        segments?: TranscriptSegment[];
        clips?: VideoProject['clips'];
        durationSec?: number;
        chunksProcessed?: number;
      };

      if (!resp.ok || !data.clips) {
        setErrorMessage(data.error || 'Clip analysis returned an error. Please retry shortly.');
        setStatusMessage('');
        return;
      }

      if (data.clips.length === 0) {
        setErrorMessage('No strong 30–75s clips found. Try another video or adjust target clip count.');
        setStatusMessage('');
        return;
      }

      const projectVid = vid || 'local_transcript';
      const nextProject: VideoProject = {
        videoId: projectVid,
        url: trimmedUrl,
        title: resolvedTitle || `YouTube Video (${projectVid})`,
        durationSec: data.durationSec || segmentsToSend[segmentsToSend.length - 1].endSec,
        segments: data.segments || segmentsToSend,
        clips: data.clips,
        analyzedAt: new Date().toISOString(),
        isSample: false,
        chunksProcessed: data.chunksProcessed || 1,
      };
      setStatusMessage('');
      onProjectCreated(nextProject);
    } catch {
      setErrorMessage('Could not reach the analysis server. Please retry.');
      setStatusMessage('');
    } finally {
      setAnalyzing(false);
      setFetchingTranscript(false);
    }
  };

  const accentHex = HIGHLIGHT_PRESETS[config.highlightColor].hex;
  const currentUrlVid = extractYouTubeVideoId(urlInput.trim());

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-10 lg:px-8">
      {/* Studio intro */}
      <div className="mb-10 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-end">
        <div className="lg:col-span-8">
          <h1 className="max-w-2xl text-[clamp(2rem,3.4vw,2.75rem)] font-bold leading-[1.12] tracking-[-0.02em] text-[#F1F3F5] [text-wrap:balance]">
            Paste a YouTube link. Get ready 9:16 Shorts.
          </h1>
          <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-[#8B94A5]">
            Generate ranked viral clips with a synced preview, live animated captions, word-pop highlights, and one-click
            editing directly in the browser.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 lg:col-span-4 lg:justify-end">
          {hasExistingProject && (
            <button
              type="button"
              onClick={onJumpToClips}
              className="inline-flex items-center gap-2 rounded-lg border border-[#222730] bg-[#13161C] px-4 py-2.5 text-sm font-medium text-[#F1F3F5] transition-colors hover:bg-[#1A1E26] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-4 w-4 text-[#FACC15]" />
              Open Active Clips
            </button>
          )}
        </div>
      </div>

      {/* Main workspace grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left: URL-First Generator */}
        <section className="rounded-xl border border-[#222730] bg-[#13161C] p-6 lg:col-span-8">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-[#F1F3F5]">01. YouTube URL</h2>
            <p className="mt-0.5 text-xs text-[#8B94A5]">
              Paste any YouTube watch, Shorts, or live replay link and click Generate Clips.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleGenerateClips();
            }}
            className="flex flex-col gap-3 sm:flex-row"
          >
            <input
              type="url"
              value={urlInput}
              onChange={(e) => handleUrlChange(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=..."
              aria-label="YouTube video URL"
              className="flex-1 rounded-lg border border-[#222730] bg-[#0B0D10] px-4 py-3 text-sm text-[#F1F3F5] placeholder-[#5A6373] outline-none transition-colors focus:border-[#FACC15]"
            />
            <button
              type="submit"
              disabled={analyzing || fetchingTranscript}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#FACC15] px-5 py-3 text-sm font-semibold text-[#0B0D10] transition-colors hover:bg-[#EAB308] disabled:cursor-not-allowed disabled:opacity-65 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {analyzing || fetchingTranscript ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {analyzing ? 'Generating...' : fetchingTranscript ? 'Loading...' : 'Generate Clips'}
            </button>
          </form>

          {/* Optional transcript toggle */}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 text-xs">
            <button
              type="button"
              onClick={() => setShowTranscriptDrawer((prev) => !prev)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#8B94A5] transition-colors hover:text-[#F1F3F5] cursor-pointer"
            >
              <span>{showTranscriptDrawer ? 'Hide transcript' : 'Paste or upload transcript'}</span>
              {showTranscriptDrawer ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>

          {videoTitle && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0B0D10] px-3.5 py-2.5 text-xs">
              <div className="min-w-0 truncate text-[#CBD5E1]">
                Source: <span className="font-medium text-[#F1F3F5]">{videoTitle}</span>
              </div>
              {parsedPreview.count > 0 && (
                <span className="font-mono text-[11px] text-[#8B94A5] tabular-nums shrink-0">
                  {parsedPreview.count} lines · {formatTimecode(parsedPreview.durationSec)}
                </span>
              )}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3.5 py-2.5 text-xs text-[#FCA5A5]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#EF4444]" />
              <span>{errorMessage}</span>
            </div>
          )}

          {statusMessage && !errorMessage && (
            <div
              role="status"
              className="mt-4 flex items-center gap-2.5 rounded-lg border border-[#222730] bg-[#0B0D10] px-3.5 py-2.5 text-xs text-[#CBD5E1]"
            >
              {analyzing || fetchingTranscript ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#FACC15]" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#22C55E]" />
              )}
              <span>{statusMessage}</span>
            </div>
          )}

          {/* Collapsible Transcript Fallback Drawer */}
          {showTranscriptDrawer && (
            <div className="mt-5 border-t border-[#222730] pt-5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <label htmlFor="transcript-editor" className="font-medium text-[#CBD5E1]">
                  Transcript override (optional — YouTube copy-paste, SRT, VTT, or TXT)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,.srt,.vtt"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#222730] bg-[#0B0D10] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] transition-colors hover:bg-[#1A1E26] cursor-pointer"
                  >
                    <Upload className="h-3 w-3 text-[#FACC15]" />
                    Upload .txt/.srt/.vtt
                  </button>
                </div>
              </div>
              <textarea
                id="transcript-editor"
                value={transcriptText}
                onChange={(e) => {
                  setTranscriptText(e.target.value);
                  setTranscriptSourceVid(currentUrlVid || 'custom');
                  setFetchedSegments(null);
                }}
                rows={8}
                placeholder={`Paste a YouTube transcript with timestamps or plain text:\n\n[00:00] Aaj ki video mein hum seekhenge ki viral hooks kaise likhte hain.\n[00:14] Pehle 3 seconds mein viewer ka decision ho jaata hai...`}
                className="w-full resize-y rounded-lg border border-[#222730] bg-[#0B0D10] p-3.5 font-mono text-[12.5px] leading-relaxed text-[#E2E8F0] placeholder-[#4B5563] outline-none transition-colors focus:border-[#FACC15]"
              />
            </div>
          )}

          {/* Compact summary row */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#222730] pt-4 text-xs text-[#8B94A5]">
            <span>
              Outputs <span className="font-mono text-[#F1F3F5] tabular-nums">{config.targetClips}</span> clips · 30–75s
              window · <span className="capitalize text-[#F1F3F5]">{config.language}</span>
            </span>
            <span className="text-[11px]">
              Captions: <span className="text-[#F1F3F5]">{config.captionsEnabled ? 'ON' : 'OFF'}</span> · Highlights:{' '}
              <span className="text-[#F1F3F5]">{config.highlightWords && config.captionsEnabled ? 'ON' : 'OFF'}</span> · Hook Card:{' '}
              <span className="text-[#F1F3F5]">{config.topHookCardEnabled ? 'ON' : 'OFF'}</span>
            </span>
          </div>
        </section>

        {/* Right: Clip & Caption Settings */}
        <aside className="rounded-xl border border-[#222730] bg-[#13161C] p-6 lg:col-span-4">
          <h2 className="text-base font-semibold text-[#F1F3F5]">02. Clip &amp; Caption Settings</h2>
          <p className="mt-0.5 text-xs text-[#8B94A5]">
            Applied to the synced preview, caption downloads, and exported 9:16 MP4 clips.
          </p>

          <div className="mt-5 space-y-5">
            {/* Target clip count */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <label htmlFor="target-clips" className="font-medium text-[#CBD5E1]">
                  Target Clip Count
                </label>
                <span className="font-mono font-medium text-[#FACC15] tabular-nums">{config.targetClips} clips</span>
              </div>
              <input
                id="target-clips"
                type="range"
                min={1}
                max={12}
                step={1}
                value={config.targetClips}
                onChange={(e) => onConfigChange({ ...config, targetClips: Number(e.target.value) })}
                className="w-full accent-[#FACC15] cursor-pointer"
              />
              <button
                type="button"
                data-testid="category-wise-toggle"
                aria-pressed={config.categoryWiseReels !== false}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    categoryWiseReels: config.categoryWiseReels === false ? true : false,
                  })
                }
                className={`mt-2.5 flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
                  config.categoryWiseReels !== false
                    ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                    : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                }`}
              >
                <span className="whitespace-nowrap">
                  Category Reels: {config.categoryWiseReels !== false ? 'ON' : 'OFF'}
                </span>
                <span className="truncate text-[10.5px] font-normal opacity-85">
                  Execution · Psychology · Breakdown · Highlights
                </span>
              </button>
            </div>

            {/* Language */}
            <div>
              <div className="mb-2 text-xs font-medium text-[#CBD5E1]">Caption Language</div>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#0B0D10] p-1">
                {LANGUAGES.map((lang) => {
                  const active = config.language === lang.value;
                  return (
                    <button
                      key={lang.value}
                      type="button"
                      onClick={() => onConfigChange({ ...config, language: lang.value })}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active ? 'bg-[#1A1E26] text-[#FACC15]' : 'text-[#8B94A5] hover:text-[#F1F3F5]'
                      }`}
                    >
                      {lang.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Framing mode */}
            <div>
              <div className="mb-2 text-xs font-medium text-[#CBD5E1]">9:16 Framing Mode</div>
              <div className="space-y-1.5">
                {FRAMING_MODES.map((m) => {
                  const active = config.framingMode === m.value;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => onConfigChange({ ...config, framingMode: m.value })}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[#FACC15]/70 bg-[#1A1E26]'
                          : 'border-[#222730] bg-[#0B0D10] hover:border-[#343B48]'
                      }`}
                    >
                      <span className={`text-xs font-medium whitespace-nowrap ${active ? 'text-[#FACC15]' : 'text-[#F1F3F5]'}`}>
                        {m.label}
                      </span>
                      <span className="text-[11px] text-[#8B94A5] text-right">{m.hint}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Captions & Highlight Words ON/OFF */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onConfigChange({ ...config, captionsEnabled: !config.captionsEnabled })}
                aria-pressed={config.captionsEnabled}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  config.captionsEnabled
                    ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                    : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                }`}
              >
                <Type className="h-3.5 w-3.5 shrink-0" />
                Captions: {config.captionsEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => onConfigChange({ ...config, highlightWords: !config.highlightWords })}
                aria-pressed={config.highlightWords}
                disabled={!config.captionsEnabled}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                  config.highlightWords && config.captionsEnabled
                    ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                    : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                }`}
              >
                <Highlighter className="h-3.5 w-3.5 shrink-0" />
                Highlight: {config.highlightWords ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => onConfigChange({ ...config, topHookCardEnabled: !config.topHookCardEnabled })}
                aria-pressed={config.topHookCardEnabled}
                data-testid="global-hook-card-toggle"
                className={`col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  config.topHookCardEnabled
                    ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                    : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                }`}
              >
                <LayoutTemplate className="h-3.5 w-3.5 shrink-0" />
                Top Hook Card: {config.topHookCardEnabled ? 'ON' : 'OFF'}
              </button>
            </div>

            {/* Active word highlight & Brand Theme */}
            <div>
              <div className="mb-2 text-xs font-medium text-[#CBD5E1]">Brand Preset &amp; Word Highlight</div>
              <div className="grid grid-cols-2 gap-1.5">
                {(Object.keys(HIGHLIGHT_PRESETS) as HighlightColorKey[]).map((key) => {
                  const preset = HIGHLIGHT_PRESETS[key];
                  const active = config.highlightColor === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => onConfigChange({ ...config, highlightColor: key })}
                      className={`flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'border-[#F1F3F5]/60 bg-[#1A1E26] text-[#F1F3F5]'
                          : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                      }`}
                    >
                      <span className="truncate">{key === 'yellow' ? 'Yellow' : preset.label}</span>
                      <span className="flex items-center gap-0.5 shrink-0">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: preset.hex }}
                        />
                        {key === 'tdr_editorial' && (
                          <>
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: preset.surfaceHex }}
                            />
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: preset.secondaryHex }}
                            />
                          </>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Export Profile, Audio Polish & Auto-Zoom defaults */}
            <div className="space-y-2 border-t border-[#222730] pt-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#CBD5E1]">Export Quality &amp; Audio</span>
                <span className="font-mono text-[10px] text-[#8B94A5]">
                  {config.exportProfile === 'draft' ? '720p Draft' : '1080p Final'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onConfigChange({ ...config, exportProfile: 'final' })}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    config.exportProfile !== 'draft'
                      ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                      : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  Final 1080p
                </button>
                <button
                  type="button"
                  onClick={() => onConfigChange({ ...config, exportProfile: 'draft' })}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    config.exportProfile === 'draft'
                      ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                      : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  Draft 720p
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  aria-pressed={Boolean(config.audioPolishEnabled)}
                  onClick={() =>
                    onConfigChange({ ...config, audioPolishEnabled: !config.audioPolishEnabled })
                  }
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    config.audioPolishEnabled
                      ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                      : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  Audio Polish: {config.audioPolishEnabled ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  aria-pressed={Boolean(config.autoZoomDefault)}
                  onClick={() =>
                    onConfigChange({ ...config, autoZoomDefault: !config.autoZoomDefault })
                  }
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    config.autoZoomDefault
                      ? 'border-[#FACC15]/70 bg-[#FACC15]/10 text-[#FACC15]'
                      : 'border-[#222730] bg-[#0B0D10] text-[#8B94A5] hover:text-[#F1F3F5]'
                  }`}
                >
                  Auto-Zoom: {config.autoZoomDefault ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            {/* Safe margin & words per group */}
            <div className="grid grid-cols-2 gap-4 pt-1">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <label htmlFor="safe-margin" className="text-[#CBD5E1]">
                    Safe Margin
                  </label>
                  <span className="font-mono text-[#F1F3F5] tabular-nums">{config.safeMarginPx}px</span>
                </div>
                <input
                  id="safe-margin"
                  type="range"
                  min={220}
                  max={360}
                  step={10}
                  value={config.safeMarginPx}
                  onChange={(e) => onConfigChange({ ...config, safeMarginPx: Number(e.target.value) })}
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <label htmlFor="words-group" className="text-[#CBD5E1]">
                    Words / Group
                  </label>
                  <span className="font-mono text-[#F1F3F5] tabular-nums">{config.wordsPerGroup}</span>
                </div>
                <input
                  id="words-group"
                  type="range"
                  min={3}
                  max={5}
                  step={1}
                  value={config.wordsPerGroup}
                  onChange={(e) => onConfigChange({ ...config, wordsPerGroup: Number(e.target.value) })}
                  className="w-full accent-[#FACC15] cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* Caption preview swatch */}
          <div className="mt-6 rounded-lg bg-[#0B0D10] px-4 py-3 text-center">
            <div className="text-[11px] text-[#8B94A5] mb-1.5">
              {!config.captionsEnabled
                ? 'Captions disabled'
                : config.highlightWords
                  ? 'Active pop style'
                  : 'Plain caption style'}
            </div>
            {config.captionsEnabled ? (
              <div className="text-sm font-bold tracking-wide text-white uppercase">
                PEHLE 3{' '}
                <span
                  className={config.highlightWords ? 'inline-block scale-105 px-0.5' : 'inline-block px-0.5'}
                  style={{
                    color: config.highlightWords ? accentHex : '#FFFFFF',
                    textShadow: '0 2px 0 #000',
                  }}
                >
                  SECONDS
                </span>{' '}
                HOOK
              </div>
            ) : (
              <div className="text-xs font-mono text-[#6B7280]">No captions burned in</div>
            )}
          </div>

          {/* Optional secondary MP4 attachment */}
          <div className="mt-4 border-t border-[#222730] pt-4">
            <input
              ref={mp4InputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v"
              onChange={handleMp4Selected}
              className="hidden"
            />
            {uploadedVideo ? (
              <div className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2 text-[#CBD5E1]">
                    <Film
                      className={`h-3.5 w-3.5 shrink-0 ${
                        uploadedVideo.sizeBytes > serverLimits.maxUploadBytes ? 'text-[#EF4444]' : 'text-[#22C55E]'
                      }`}
                    />
                    <span className="truncate">{uploadedVideo.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={onClearVideo}
                    aria-label="Remove attached MP4"
                    className="text-[#8B94A5] hover:text-[#EF4444] shrink-0 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="font-mono text-[10px] text-[#8B94A5] tabular-nums">
                  {formatUploadSizeMb(uploadedVideo.sizeBytes)} / max {formatUploadSizeMb(serverLimits.maxUploadBytes)}
                  {uploadedVideo.sizeBytes > serverLimits.proxySingleRequestLimitBytes &&
                    uploadedVideo.sizeBytes <= serverLimits.maxUploadBytes && (
                      <span className="text-[#FACC15]"> · Chunked</span>
                    )}
                  {uploadedVideo.sizeBytes > serverLimits.maxUploadBytes && (
                    <span className="text-[#FCA5A5]"> · Trim in Clips</span>
                  )}
                </div>
                {(() => {
                  const tip = getVideoSpeedTip(uploadedVideo.width, uploadedVideo.height, uploadedVideo.sizeBytes);
                  if (!tip.shouldWarn) return null;
                  return (
                    <div
                      data-testid="studio-video-speed-tip"
                      className="flex items-start gap-1.5 rounded-md border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2 py-1.5 text-[10.5px] leading-snug text-[#FDE68A]"
                    >
                      <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-[#F59E0B]" />
                      <span>{tip.message}</span>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 text-[11px] text-[#8B94A5]">
                <span>Max {formatUploadSizeMb(serverLimits.maxUploadBytes)} · optional</span>
                <button
                  type="button"
                  onClick={() => mp4InputRef.current?.click()}
                  className="font-medium text-[#CBD5E1] hover:text-[#FACC15] whitespace-nowrap cursor-pointer"
                >
                  Attach MP4 to Burn
                </button>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
