import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import type {
  CaptionTitlePack,
  ClipSubSegment,
  ExportProfile,
  FramingMode,
  HighlightColorKey,
  HookVariation,
  HookVariationStyle,
  ReelCategory,
  TopHookCard,
  UploadedSourceKind,
  ViralClip,
  WordTimestamp,
} from './src/types.ts';
import {
  buildFfmpegExportArgs,
  clampExportWindow,
  DEFAULT_CHUNK_SIZE_BYTES,
  extractFfmpegStderrSummary,
  formatBytesCompact,
  getSafeVideoExtension,
  isAllowedYouTubeUrl,
  isValidChunkIndex,
  isValidClipId,
  isValidSourceId,
  isValidVideoToken,
  isValidYouTubeVideoId,
  isWindowWithinDuration,
  MAX_SINGLE_CHUNK_BYTES,
  MAX_UPLOAD_BYTES,
  PROXY_SINGLE_REQUEST_LIMIT_BYTES,
  sanitizeChartTrack,
  sanitizeDownloadFilename,
  sanitizeFaceTrack,
  sanitizeScopedClipIds,
  sanitizeSplitLayout,
  type VideoEncoderName,
} from './src/utils/exportHelpers.ts';
import {
  buildHookCardAssOverlay,
  buildJumpCutBadgeAssOverlay,
  buildPillCaptionAssOverlay,
  buildSplitHookBannerAssOverlay,
  buildTradeHudAssOverlay,
  getSplitHookBannerText,
  isHookCardContentNonEmpty,
  sanitizeTopHookCard,
  sanitizeTradeHud,
} from './src/utils/hookCard.ts';
import {
  buildStitchedFaceTrack,
  buildStitchedWordsFromTranscript,
  computeClipOuterBounds,
  getSegmentCutPoints,
  getStitchedDuration,
  MAX_JUMP_CUT_SEGMENTS,
  MAX_STITCHED_DURATION_SEC,
  REEL_CATEGORY_ORDER,
  sanitizeClipSubSegments,
  sanitizeReelCategory,
} from './src/utils/jumpCuts.ts';
import {
  buildWordsFromSegments,
  generateAssSubtitle,
  normalizeClipWords,
} from './src/utils/subtitles.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '10mb' }));

const EXPORT_TMP_DIR = path.resolve(os.tmpdir(), 'clipforge_exports');
const SOURCE_CACHE_DIR = path.resolve(EXPORT_TMP_DIR, 'source_cache');
const UPLOAD_TTL_MS = 45 * 60 * 1000; // 45 minutes for per-clip temp uploads
const SOURCE_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours idle TTL for cached full source MP4s

interface StoredVideo {
  token: string;
  filePath: string;
  ext: string;
  originalName: string;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  sourceKind: UploadedSourceKind;
  scopedClipIds: string[];
  sourceOffsetSec: number;
  sourceId?: string;
  createdAt: number;
}

interface ChunkUploadSession {
  uploadId: string;
  partPath: string;
  ext: string;
  originalName: string;
  expectedSize: number;
  chunkSize: number;
  totalChunks: number;
  nextIndex: number;
  bytesWritten: number;
  writing: boolean;
  sourceKind: UploadedSourceKind;
  scopedClipIds: string[];
  sourceOffsetSec: number;
  sourceId?: string;
  expectedClipIds?: string[];
  createdAt: number;
}

interface CachedSourceEntry {
  sourceId: string;
  token: string;
  filePath: string;
  ext: string;
  originalName: string;
  fileSize: number;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  expectedClipIds: Set<string>;
  exportedClipIds: Set<string>;
  createdAt: number;
  lastUsedAt: number;
}

const uploadedVideos = new Map<string, StoredVideo>();
const chunkSessions = new Map<string, ChunkUploadSession>();
const sourceCache = new Map<string, CachedSourceEntry>();

function normalizeSourceKind(raw: unknown): UploadedSourceKind {
  if (raw === 'trimmed_clip' || raw === 'trimmed_range') return raw;
  return 'full';
}

function normalizeSourceOffset(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
}

// Strict sequential FFmpeg queue so temp storage and memory stay bounded
let ffmpegQueueTail: Promise<void> = Promise.resolve();
let ffmpegQueuedCount = 0;
const MAX_FFMPEG_QUEUE_DEPTH = 12;

function enqueueFfmpegRender<T>(task: () => Promise<T>): Promise<T> {
  if (ffmpegQueuedCount >= MAX_FFMPEG_QUEUE_DEPTH) {
    return Promise.reject(new Error('Export queue is busy. Please wait for the current clip to finish.'));
  }
  ffmpegQueuedCount += 1;
  const run = ffmpegQueueTail.then(task, task);
  ffmpegQueueTail = run.then(
    () => {
      ffmpegQueuedCount = Math.max(0, ffmpegQueuedCount - 1);
    },
    () => {
      ffmpegQueuedCount = Math.max(0, ffmpegQueuedCount - 1);
    }
  );
  return run;
}

interface DetectedVideoEncoder {
  encoder: VideoEncoderName;
  vaapiDevice?: string;
}

let cachedEncoderPromise: Promise<DetectedVideoEncoder> | null = null;

async function probeEncoderWorks(encoder: VideoEncoderName, vaapiDevice?: string): Promise<boolean> {
  const args: string[] = ['-hide_banner', '-loglevel', 'error'];
  if (encoder === 'h264_vaapi' && vaapiDevice) {
    args.push('-vaapi_device', vaapiDevice);
  }
  args.push(
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=128x128:r=30:d=0.1',
    ...(encoder === 'h264_vaapi' ? ['-vf', 'format=nv12,hwupload'] : []),
    '-frames:v',
    '1',
    '-c:v',
    encoder,
    '-f',
    'null',
    '-'
  );
  try {
    const res = await runProcess('ffmpeg', args, { timeoutMs: 3000 });
    return res.code === 0;
  } catch {
    return false;
  }
}

function detectFastVideoEncoder(): Promise<DetectedVideoEncoder> {
  if (cachedEncoderPromise) return cachedEncoderPromise;
  cachedEncoderPromise = (async (): Promise<DetectedVideoEncoder> => {
    // Only probe GPU encoders when corresponding OS/device nodes actually exist
    if (process.platform === 'darwin') {
      if (await probeEncoderWorks('h264_videotoolbox')) {
        return { encoder: 'h264_videotoolbox' };
      }
    }
    if (fs.existsSync('/dev/nvidia0') && (await probeEncoderWorks('h264_nvenc'))) {
      return { encoder: 'h264_nvenc' };
    }
    const vaapiDevice = '/dev/dri/renderD128';
    if (fs.existsSync(vaapiDevice)) {
      if (await probeEncoderWorks('h264_qsv')) {
        return { encoder: 'h264_qsv' };
      }
      if (await probeEncoderWorks('h264_vaapi', vaapiDevice)) {
        return { encoder: 'h264_vaapi', vaapiDevice };
      }
    }
    return { encoder: 'libx264' };
  })();
  return cachedEncoderPromise;
}

function ensureExportDir() {
  fs.mkdirSync(EXPORT_TMP_DIR, { recursive: true });
  fs.mkdirSync(SOURCE_CACHE_DIR, { recursive: true });
}

function safeUnlink(targetPath: string) {
  try {
    const resolved = path.resolve(targetPath);
    if (resolved.startsWith(EXPORT_TMP_DIR + path.sep) && fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        fs.unlinkSync(resolved);
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

function getCachedMetaPath(sourceId: string): string {
  return path.resolve(SOURCE_CACHE_DIR, `${sourceId}.meta.json`);
}

function persistCachedSourceMeta(entry: CachedSourceEntry) {
  try {
    ensureExportDir();
    const metaPath = getCachedMetaPath(entry.sourceId);
    if (!metaPath.startsWith(SOURCE_CACHE_DIR + path.sep)) return;
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        sourceId: entry.sourceId,
        token: entry.token,
        filePath: entry.filePath,
        ext: entry.ext,
        originalName: entry.originalName,
        fileSize: entry.fileSize,
        durationSec: entry.durationSec,
        width: entry.width,
        height: entry.height,
        hasAudio: entry.hasAudio,
        expectedClipIds: Array.from(entry.expectedClipIds),
        exportedClipIds: Array.from(entry.exportedClipIds),
        createdAt: entry.createdAt,
        lastUsedAt: entry.lastUsedAt,
      }),
      'utf8'
    );
  } catch {
    // ignore metadata persistence error
  }
}

function deleteCachedSourceById(sourceId: string): boolean {
  if (!isValidSourceId(sourceId)) return false;
  let deleted = false;
  const entry = sourceCache.get(sourceId);
  if (entry) {
    safeUnlink(entry.filePath);
    uploadedVideos.delete(entry.token);
    sourceCache.delete(sourceId);
    deleted = true;
  }
  const metaPath = getCachedMetaPath(sourceId);
  if (metaPath.startsWith(SOURCE_CACHE_DIR + path.sep) && fs.existsSync(metaPath)) {
    safeUnlink(metaPath);
    deleted = true;
  }
  try {
    if (fs.existsSync(SOURCE_CACHE_DIR)) {
      for (const name of fs.readdirSync(SOURCE_CACHE_DIR)) {
        if (name.startsWith(`${sourceId}.`)) {
          safeUnlink(path.resolve(SOURCE_CACHE_DIR, name));
          deleted = true;
        }
      }
    }
  } catch {
    // ignore
  }
  return deleted;
}

function hydrateCachedSourceFromDisk(sourceId: string, expectedFileSize?: number): CachedSourceEntry | null {
  if (!isValidSourceId(sourceId)) return null;
  const existing = sourceCache.get(sourceId);
  if (existing) {
    let existingSize = 0;
    try {
      if (fs.existsSync(existing.filePath)) {
        const st = fs.statSync(existing.filePath);
        if (st.isFile()) existingSize = st.size;
      }
    } catch {
      existingSize = 0;
    }
    if (existingSize <= 0) {
      deleteCachedSourceById(sourceId);
      return null;
    }
    if (Date.now() - existing.lastUsedAt > SOURCE_CACHE_TTL_MS) {
      deleteCachedSourceById(sourceId);
      return null;
    }
    if (expectedFileSize && expectedFileSize > 0 && existingSize !== expectedFileSize) {
      return null;
    }
    return existing;
  }

  const metaPath = getCachedMetaPath(sourceId);
  if (!metaPath.startsWith(SOURCE_CACHE_DIR + path.sep) || !fs.existsSync(metaPath)) {
    return null;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      sourceId?: string;
      token?: string;
      filePath?: string;
      ext?: string;
      originalName?: string;
      fileSize?: number;
      durationSec?: number;
      width?: number;
      height?: number;
      hasAudio?: boolean;
      expectedClipIds?: string[];
      exportedClipIds?: string[];
      createdAt?: number;
      lastUsedAt?: number;
    };
    const resolvedFile = raw.filePath ? path.resolve(raw.filePath) : '';
    if (!resolvedFile.startsWith(SOURCE_CACHE_DIR + path.sep) || !fs.existsSync(resolvedFile)) {
      deleteCachedSourceById(sourceId);
      return null;
    }
    const stat = fs.statSync(resolvedFile);
    const lastUsedAt = Number(raw.lastUsedAt || raw.createdAt || stat.mtimeMs);
    if (Date.now() - lastUsedAt > SOURCE_CACHE_TTL_MS) {
      deleteCachedSourceById(sourceId);
      return null;
    }
    if (expectedFileSize && expectedFileSize > 0 && stat.size !== expectedFileSize) {
      return null;
    }
    const token = raw.token && isValidVideoToken(raw.token) ? raw.token : crypto.randomUUID();
    const hydrated: CachedSourceEntry = {
      sourceId,
      token,
      filePath: resolvedFile,
      ext: String(raw.ext || path.extname(resolvedFile) || '.mp4'),
      originalName: String(raw.originalName || 'source.mp4').slice(0, 120),
      fileSize: stat.size,
      durationSec: Number(raw.durationSec) || 0,
      width: Number(raw.width) || 0,
      height: Number(raw.height) || 0,
      hasAudio: Boolean(raw.hasAudio),
      expectedClipIds: new Set(sanitizeScopedClipIds(raw.expectedClipIds)),
      exportedClipIds: new Set(sanitizeScopedClipIds(raw.exportedClipIds)),
      createdAt: Number(raw.createdAt || stat.birthtimeMs || Date.now()),
      lastUsedAt,
    };
    sourceCache.set(sourceId, hydrated);
    uploadedVideos.set(token, {
      token,
      filePath: resolvedFile,
      ext: hydrated.ext,
      originalName: hydrated.originalName,
      durationSec: hydrated.durationSec,
      width: hydrated.width,
      height: hydrated.height,
      hasAudio: hydrated.hasAudio,
      sourceKind: 'full',
      scopedClipIds: [],
      sourceOffsetSec: 0,
      sourceId,
      createdAt: hydrated.lastUsedAt,
    });
    return hydrated;
  } catch {
    deleteCachedSourceById(sourceId);
    return null;
  }
}

function registerCachedFullSource(opts: {
  sourceId: string;
  token: string;
  currentPath: string;
  ext: string;
  originalName: string;
  fileSize: number;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  expectedClipIds?: string[];
}): CachedSourceEntry {
  ensureExportDir();
  deleteCachedSourceById(opts.sourceId);
  const cachedPath = path.resolve(SOURCE_CACHE_DIR, `${opts.sourceId}${opts.ext}`);
  if (!cachedPath.startsWith(SOURCE_CACHE_DIR + path.sep)) {
    throw new Error('Invalid cached source path.');
  }
  fs.renameSync(opts.currentPath, cachedPath);
  const now = Date.now();
  const entry: CachedSourceEntry = {
    sourceId: opts.sourceId,
    token: opts.token,
    filePath: cachedPath,
    ext: opts.ext,
    originalName: opts.originalName,
    fileSize: opts.fileSize,
    durationSec: opts.durationSec,
    width: opts.width,
    height: opts.height,
    hasAudio: opts.hasAudio,
    expectedClipIds: new Set(sanitizeScopedClipIds(opts.expectedClipIds)),
    exportedClipIds: new Set<string>(),
    createdAt: now,
    lastUsedAt: now,
  };
  sourceCache.set(opts.sourceId, entry);
  persistCachedSourceMeta(entry);
  return entry;
}

function sweepStaleTempFiles() {
  try {
    ensureExportDir();
    const now = Date.now();
    for (const [token, entry] of uploadedVideos.entries()) {
      const ttl = entry.sourceId ? SOURCE_CACHE_TTL_MS : UPLOAD_TTL_MS;
      if (now - entry.createdAt > ttl) {
        if (!entry.filePath.startsWith(SOURCE_CACHE_DIR + path.sep)) {
          safeUnlink(entry.filePath);
        }
        uploadedVideos.delete(token);
      }
    }
    for (const [uploadId, session] of chunkSessions.entries()) {
      if (now - session.createdAt > UPLOAD_TTL_MS) {
        safeUnlink(session.partPath);
        chunkSessions.delete(uploadId);
      }
    }
    for (const name of fs.readdirSync(EXPORT_TMP_DIR)) {
      const full = path.resolve(EXPORT_TMP_DIR, name);
      if (!full.startsWith(EXPORT_TMP_DIR + path.sep)) continue;
      const stat = fs.statSync(full);
      if (stat.isDirectory()) continue;
      if (now - stat.mtimeMs > UPLOAD_TTL_MS) {
        safeUnlink(full);
      }
    }

    for (const [sourceId, cached] of sourceCache.entries()) {
      if (now - cached.lastUsedAt > SOURCE_CACHE_TTL_MS || !fs.existsSync(cached.filePath)) {
        deleteCachedSourceById(sourceId);
      }
    }
    if (fs.existsSync(SOURCE_CACHE_DIR)) {
      for (const name of fs.readdirSync(SOURCE_CACHE_DIR)) {
        const full = path.resolve(SOURCE_CACHE_DIR, name);
        if (!full.startsWith(SOURCE_CACHE_DIR + path.sep)) continue;
        const stat = fs.statSync(full);
        if (stat.isDirectory()) continue;
        if (now - stat.mtimeMs > SOURCE_CACHE_TTL_MS) {
          safeUnlink(full);
        }
      }
    }
  } catch {
    // ignore sweep errors
  }
}

ensureExportDir();
sweepStaleTempFiles();
setInterval(sweepStaleTempFiles, 10 * 60 * 1000).unref();

function runProcess(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`${cmd} timed out after ${Math.round(opts.timeoutMs! / 1000)}s`));
      }, opts.timeoutMs);
    }

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 256 * 1024) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 256 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function probeVideoFile(filePath: string): Promise<{
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
}> {
  const res = await runProcess(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeoutMs: 15000 }
  );

  if (res.code !== 0) {
    throw new Error('Uploaded file is not a valid readable video.');
  }

  const parsed = JSON.parse(res.stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }>;
  };

  const videoStream = (parsed.streams ?? []).find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error('No video track detected in the uploaded file.');
  }
  const hasAudio = (parsed.streams ?? []).some((s) => s.codec_type === 'audio');
  const rawDur = parseFloat(parsed.format?.duration || videoStream.duration || '0');
  const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Number(rawDur.toFixed(2)) : 0;

  return {
    durationSec,
    width: Number(videoStream.width) || 0,
    height: Number(videoStream.height) || 0,
    hasAudio,
  };
}

interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

interface RawGeminiHookCard {
  eyebrow?: string;
  headline?: string;
  bullets?: string[];
  callout?: string;
  badge?: string;
}

interface RawGeminiSubSegment {
  start_sec?: number;
  end_sec?: number;
  label?: string;
}

interface RawGeminiClip {
  start_sec: number;
  end_sec: number;
  title: string;
  hook_line: string;
  virality_score: number;
  reason: string;
  category?: string;
  sub_segments?: RawGeminiSubSegment[];
  hook_card?: RawGeminiHookCard;
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Audio transcription (gemini-3.5-transcribe) requires v1beta (SDK 3.0+ defaults to v1).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

function extractVideoId(url: string): string | null {
  const trimmed = String(url || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  const patterns = [
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/|embed\/|v\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /[?&]v=([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/\n+/g, ' ')
    .trim();
}

function alignWords(text: string, durationSec: number): WordTimestamp[] {
  const tokens = text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (tokens.length === 0) return [];
  const totalDur = Math.max(1, durationSec);
  const weights = tokens.map((w) => {
    const cleanLen = Math.max(2, w.replace(/[^a-zA-Z0-9\u0900-\u097F\u0600-\u06FF]/g, '').length);
    const punctPause = /[.!?।]/.test(w) ? 2.4 : /[,;:]/.test(w) ? 1.2 : 0;
    return cleanLen + punctPause;
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  return tokens.map((word, idx) => {
    const slice = (weights[idx] / sum) * totalDur;
    const startSec = Number(cursor.toFixed(3));
    const endSec = Number((idx === tokens.length - 1 ? totalDur : cursor + slice).toFixed(3));
    cursor = endSec;
    return { word, startSec, endSec };
  });
}

function stripNoiseTags(text: string): string {
  return text
    .replace(/\[(?:[^\]]{1,40})\]/g, ' ')
    .replace(/\bSync to video time\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingDurationLabel(rest: string): string {
  return rest
    .replace(/^\d+\s*hours?(?:,\s*\d+\s*minutes?)?(?:,\s*\d+\s*seconds?)?\s*/i, '')
    .replace(/^\d+\s*minutes?(?:,\s*\d+\s*seconds?)?\s*/i, '')
    .replace(/^\d+\s*seconds?\s*/i, '')
    .replace(/^[-–—:]\s*/, '')
    .trim();
}

function parseTimestampToken(raw: string): number | null {
  const m = raw.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,]\d+)?$/);
  if (!m) return null;
  const h = m[1] ? parseInt(m[1], 10) : 0;
  const min = parseInt(m[2], 10);
  const sec = parseInt(m[3], 10);
  if (min > 59 || sec > 59) return null;
  return h * 3600 + min * 60 + sec;
}

function parseRawTextToSegments(raw: string): TranscriptSegment[] {
  const cleanedRaw = String(raw || '').replace(/\r/g, '').trim();
  if (!cleanedRaw) return [];

  if (cleanedRaw.includes('-->')) {
    const blocks = cleanedRaw.split(/\n{2,}/);
    const cues: TranscriptSegment[] = [];
    for (const block of blocks) {
      const bLines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      const timeIdx = bLines.findIndex((l) => l.includes('-->'));
      if (timeIdx === -1) continue;
      const parts = bLines[timeIdx].split('-->');
      const startSec = parseTimestampToken(parts[0].trim().split(/\s+/)[0]);
      const endSec = parseTimestampToken(parts[1].trim().split(/\s+/)[0]);
      if (startSec === null || endSec === null || endSec <= startSec) continue;
      const text = stripNoiseTags(bLines.slice(timeIdx + 1).join(' ').replace(/<[^>]+>/g, ''));
      if (!text) continue;
      cues.push({ startSec, endSec, text });
    }
    if (cues.length >= 1) return cues;
  }

  const lines = cleanedRaw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^Sync to video time$/i.test(l));
  if (lines.length === 0) return [];

  const parsed: TranscriptSegment[] = [];
  const fusedLineRegex = /^\[?((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\.\d+)?\]?(.*)$/;
  const standaloneDurationOnly = /^\d+\s*(?:hours?|minutes?|seconds?)(?:,\s*\d+\s*(?:minutes?|seconds?))*\s*$/i;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(fusedLineRegex);
    if (!m) continue;
    const startSec = parseTimestampToken(m[1]);
    if (startSec === null) continue;
    let rest = m[2] || '';
    if (/^\s*\d+\s*(?:hours?|minutes?|seconds?)/i.test(rest)) {
      rest = stripLeadingDurationLabel(rest.trim());
    } else {
      rest = rest.replace(/^[-–—:]\s*/, '').trim();
    }
    if (!rest && i + 1 < lines.length) {
      let nextIdx = i + 1;
      if (standaloneDurationOnly.test(lines[nextIdx])) nextIdx++;
      if (nextIdx < lines.length && !fusedLineRegex.test(lines[nextIdx])) {
        rest = lines[nextIdx];
        i = nextIdx;
      }
    }
    const text = stripNoiseTags(rest);
    if (text.length >= 2) {
      parsed.push({ startSec, endSec: startSec + 5, text });
    }
  }

  if (parsed.length >= 2) {
    parsed.sort((a, b) => a.startSec - b.startSec);
    for (let i = 0; i < parsed.length - 1; i++) {
      parsed[i].endSec = Math.max(parsed[i].startSec + 1, parsed[i + 1].startSec);
    }
    const last = parsed[parsed.length - 1];
    last.endSec = last.startSec + Math.max(3, Math.ceil(last.text.split(/\s+/).length * 0.42));
    return parsed;
  }

  const fullText = stripNoiseTags(lines.join(' '));
  if (!fullText) return [];
  const sentences = fullText.split(/(?<=[.!?।])\s+/).filter((s) => s.trim().length > 0);
  const blocks = sentences.length > 0 ? sentences : [fullText];
  let cursor = 0;
  return blocks.map((s) => {
    const wc = s.trim().split(/\s+/).length;
    const dur = Math.max(2.5, wc / 2.5);
    const seg = { startSec: Number(cursor.toFixed(2)), endSec: Number((cursor + dur).toFixed(2)), text: s.trim() };
    cursor += dur;
    return seg;
  });
}

function chunkTranscript(segments: TranscriptSegment[], windowSec = 1200, overlapSec = 45): TranscriptSegment[][] {
  if (segments.length === 0) return [];
  const totalStart = segments[0].startSec;
  const totalEnd = segments[segments.length - 1].endSec;
  if (totalEnd - totalStart <= windowSec) {
    return [segments];
  }
  const chunks: TranscriptSegment[][] = [];
  let cursor = totalStart;
  while (cursor < totalEnd) {
    const winEnd = cursor + windowSec;
    const slice = segments.filter((s) => s.endSec > cursor && s.startSec < winEnd);
    if (slice.length > 0) {
      chunks.push(slice);
    }
    if (winEnd >= totalEnd) break;
    cursor = winEnd - overlapSec;
  }
  return chunks;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isQuotaOrRateLimitError(err: unknown): boolean {
  const msg = String(err || '').toLowerCase();
  const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
  return status === 429 || msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota');
}

function overlapRatio(a: { startSec: number; endSec: number }, b: { startSec: number; endSec: number }): number {
  const interStart = Math.max(a.startSec, b.startSec);
  const interEnd = Math.min(a.endSec, b.endSec);
  const inter = Math.max(0, interEnd - interStart);
  if (inter === 0) return 0;
  const minDur = Math.max(1, Math.min(a.endSec - a.startSec, b.endSec - b.startSec));
  return inter / minDur;
}

function getPreferredCaptionLangs(language: unknown): string[] {
  if (language === 'hindi') return ['hi', 'en', 'ur'];
  if (language === 'urdu') return ['ur', 'hi', 'en'];
  if (language === 'english') return ['en', 'en-US', 'en-GB', 'hi'];
  return ['hi', 'en', 'en-IN', 'ur'];
}

function parseCaptionTrackPayload(capText: string): TranscriptSegment[] {
  const trimmed = String(capText || '').trim();
  if (!trimmed) return [];
  const segments: TranscriptSegment[] = [];

  if (trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed) as {
        events?: Array<{ tStartMs?: number; dDurationMs?: number; segs?: Array<{ utf8?: string }> }>;
      };
      for (const ev of data.events ?? []) {
        const text = (ev.segs ?? [])
          .map((s) => s.utf8 || '')
          .join('')
          .replace(/\n+/g, ' ')
          .trim();
        if (!text) continue;
        const startSec = Number(((ev.tStartMs ?? 0) / 1000).toFixed(2));
        const durSec = Number(((ev.dDurationMs ?? 3000) / 1000).toFixed(2));
        segments.push({ startSec, endSec: Number((startSec + Math.max(0.5, durSec)).toFixed(2)), text });
      }
      if (segments.length > 0) return segments;
    } catch {
      return [];
    }
  }

  if (trimmed.includes('<text ')) {
    const xmlMatches = trimmed.matchAll(/<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g);
    for (const m of xmlMatches) {
      const startSec = parseFloat(m[1]);
      const durSec = m[2] ? parseFloat(m[2]) : 3.0;
      const text = decodeHtmlEntities(m[3].replace(/<[^>]+>/g, ''));
      if (!text) continue;
      segments.push({
        startSec: Number(startSec.toFixed(2)),
        endSec: Number((startSec + Math.max(0.5, durSec)).toFixed(2)),
        text,
      });
    }
    if (segments.length > 0) return segments;
  }

  // Fallback parser for WebVTT / SRT / timestamped text
  return parseRawTextToSegments(trimmed);
}

async function fetchSegmentsFromCaptionTracks(
  tracks: Array<{ baseUrl?: string; languageCode?: string; kind?: string }>,
  language: unknown
): Promise<{ segments: TranscriptSegment[]; language: string } | null> {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const preferredOrder = getPreferredCaptionLangs(language);
  let chosenTrack = tracks[0];
  for (const code of preferredOrder) {
    const found = tracks.find((t) => (t.languageCode || '').toLowerCase().startsWith(code.toLowerCase()));
    if (found?.baseUrl) {
      chosenTrack = found;
      break;
    }
  }
  if (!chosenTrack?.baseUrl) return null;

  const captionUrl = chosenTrack.baseUrl.includes('fmt=')
    ? chosenTrack.baseUrl
    : `${chosenTrack.baseUrl}&fmt=json3`;
  if (!isAllowedYouTubeUrl(captionUrl)) return null;

  const capResp = await fetch(captionUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(12000),
  });
  if (!capResp.ok) return null;

  const capText = await capResp.text();
  const segments = parseCaptionTrackPayload(capText);
  if (segments.length === 0) return null;
  return { segments, language: chosenTrack.languageCode || 'auto' };
}

async function tryInnertubeCaptionFallback(
  videoId: string,
  language: unknown
): Promise<{ title?: string; segments: TranscriptSegment[]; language: string } | null> {
  if (!isValidYouTubeVideoId(videoId)) return null;
  const playerUrl = 'https://www.youtube.com/youtubei/v1/player';
  try {
    const resp = await fetch(playerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20241201.00.00',
            hl: 'en',
            gl: 'US',
          },
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      videoDetails?: { title?: string };
      captions?: {
        playerCaptionsTracklistRenderer?: {
          captionTracks?: Array<{ baseUrl?: string; languageCode?: string; kind?: string }>;
        };
      };
    };
    const tracks = data.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    const fetched = await fetchSegmentsFromCaptionTracks(tracks, language);
    if (!fetched) return null;
    return {
      title: data.videoDetails?.title ? decodeHtmlEntities(String(data.videoDetails.title)) : undefined,
      segments: fetched.segments,
      language: fetched.language,
    };
  } catch {
    return null;
  }
}

async function isYtDlpAvailable(): Promise<boolean> {
  try {
    const probe = await runProcess('yt-dlp', ['--version'], { timeoutMs: 3000 });
    return probe.code === 0;
  } catch {
    return false;
  }
}

function cleanupFilesWithPrefix(prefix: string) {
  try {
    if (!fs.existsSync(EXPORT_TMP_DIR)) return;
    for (const name of fs.readdirSync(EXPORT_TMP_DIR)) {
      if (name.startsWith(prefix)) {
        safeUnlink(path.resolve(EXPORT_TMP_DIR, name));
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

async function tryYtDlpTranscriptOrAudioFallback(
  videoId: string,
  language: unknown
): Promise<
  | { segments: TranscriptSegment[]; language: string; source: 'ytdlp_captions' | 'audio_transcribe' }
  | { segments: null; reason: string }
> {
  if (!isValidYouTubeVideoId(videoId)) {
    return { segments: null, reason: 'invalid_video_id' };
  }
  const hasYtDlp = await isYtDlpAvailable();
  if (!hasYtDlp) {
    return { segments: null, reason: 'yt_dlp_unavailable' };
  }

  ensureExportDir();
  const jobPrefix = `yt_fb_${crypto.randomUUID()}`;
  const outTemplate = path.resolve(EXPORT_TMP_DIR, `${jobPrefix}.%(ext)s`);
  if (!outTemplate.startsWith(EXPORT_TMP_DIR + path.sep)) {
    return { segments: null, reason: 'invalid_temp_path' };
  }
  const canonicalWatchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const preferredLangs = getPreferredCaptionLangs(language).join(',');

  try {
    // 1. Try yt-dlp subtitles (fast, zero audio download)
    await runProcess(
      'yt-dlp',
      [
        '--no-playlist',
        '--no-warnings',
        '--skip-download',
        '--write-subs',
        '--write-auto-subs',
        '--sub-langs',
        preferredLangs,
        '--sub-format',
        'json3/vtt/srt',
        '-o',
        outTemplate,
        canonicalWatchUrl,
      ],
      { cwd: EXPORT_TMP_DIR, timeoutMs: 25000 }
    );

    const subFile = fs
      .readdirSync(EXPORT_TMP_DIR)
      .find(
        (name) =>
          name.startsWith(`${jobPrefix}.`) &&
          (name.endsWith('.json3') || name.endsWith('.vtt') || name.endsWith('.srt'))
      );

    if (subFile) {
      const fullSubPath = path.resolve(EXPORT_TMP_DIR, subFile);
      const rawSub = fs.readFileSync(fullSubPath, 'utf8');
      const segments = parseCaptionTrackPayload(rawSub);
      if (segments.length > 0) {
        return { segments, language: String(language || 'auto'), source: 'ytdlp_captions' };
      }
    }

    // 2. Optional audio extraction + Gemini transcription fallback (only if GEMINI_API_KEY is present)
    if (!process.env.GEMINI_API_KEY) {
      return { segments: null, reason: 'no_audio_transcription_key' };
    }

    const maxAudioBytes = 14 * 1024 * 1024; // keeps inline base64 payload comfortably under API limits
    const dlRes = await runProcess(
      'yt-dlp',
      [
        '--no-playlist',
        '--no-warnings',
        '--max-filesize',
        '40M',
        '-f',
        'bestaudio[ext=m4a]/bestaudio/best',
        '-o',
        outTemplate,
        canonicalWatchUrl,
      ],
      { cwd: EXPORT_TMP_DIR, timeoutMs: 45000 }
    );

    const audioCandidate = fs
      .readdirSync(EXPORT_TMP_DIR)
      .find(
        (name) =>
          name.startsWith(`${jobPrefix}.`) &&
          !name.endsWith('.json3') &&
          !name.endsWith('.vtt') &&
          !name.endsWith('.srt')
      );

    if (dlRes.code !== 0 || !audioCandidate) {
      return { segments: null, reason: 'audio_download_blocked' };
    }

    const rawAudioPath = path.resolve(EXPORT_TMP_DIR, audioCandidate);
    const compactAudioPath = path.resolve(EXPORT_TMP_DIR, `${jobPrefix}_compact.mp3`);
    const ffRes = await runProcess(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        rawAudioPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '32k',
        '-t',
        '1800', // Cap fallback transcription to first 30 min to keep payload & latency safe
        compactAudioPath,
      ],
      { cwd: EXPORT_TMP_DIR, timeoutMs: 45000 }
    );

    if (ffRes.code !== 0 || !fs.existsSync(compactAudioPath)) {
      return { segments: null, reason: 'audio_transcode_failed' };
    }

    const stat = fs.statSync(compactAudioPath);
    if (stat.size === 0 || stat.size > maxAudioBytes) {
      return { segments: null, reason: 'audio_too_large' };
    }

    const base64Audio = fs.readFileSync(compactAudioPath).toString('base64');
    const langHint = String(language || 'hinglish');
    const interaction = await Promise.race([
      audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            data: base64Audio,
            mime_type: 'audio/mp3',
          },
          {
            type: 'text',
            text: `Transcribe this audio faithfully in ${langHint} style. Format each spoken sentence or phrase on its own line starting with an exact timestamp in [MM:SS] format.`,
          },
        ],
        store: false,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Audio transcription timed out')), 45000)
      ),
    ]);

    const transcribedText = interaction.output_text?.trim() || '';
    const segments = parseRawTextToSegments(transcribedText);
    if (segments.length === 0) {
      return { segments: null, reason: 'empty_transcription' };
    }

    return { segments, language: langHint, source: 'audio_transcribe' };
  } catch {
    return { segments: null, reason: 'audio_fallback_failed' };
  } finally {
    cleanupFilesWithPrefix(jobPrefix);
  }
}

app.post('/api/fetch-transcript', async (req, res) => {
  try {
    const { url, language = 'hinglish' } = req.body ?? {};
    const videoId = extractVideoId(url);
    if (!videoId || !isValidYouTubeVideoId(videoId)) {
      res.status(400).json({ error: 'Please enter a valid YouTube URL or 11-character video ID.' });
      return;
    }

    let rawTitle = `YouTube Video (${videoId})`;
    let primaryBlockedReason = 'YouTube blocked automatic caption access from this server.';

    // Attempt 1: Watch page captionTracks HTML lookup
    try {
      const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const htmlResp = await fetch(watchUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept-Language': 'hi-IN,hi;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        signal: AbortSignal.timeout(12000),
      });

      if (htmlResp.ok) {
        const html = await htmlResp.text();
        const titleMatch = html.match(/<title>(.*?)<\/title>/i);
        if (titleMatch?.[1]) {
          rawTitle = decodeHtmlEntities(titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, ''));
        }

        const captionsMatch = html.match(/"captionTracks":\s*(\[.*?\])/);
        if (captionsMatch?.[1]) {
          try {
            const tracks = JSON.parse(captionsMatch[1]) as Array<{
              baseUrl?: string;
              languageCode?: string;
              kind?: string;
            }>;
            const fetched = await fetchSegmentsFromCaptionTracks(tracks, language);
            if (fetched) {
              const durationSec = fetched.segments[fetched.segments.length - 1].endSec;
              res.json({
                videoId,
                title: rawTitle,
                language: fetched.language,
                durationSec,
                segments: fetched.segments,
                source: 'youtube_captions',
              });
              return;
            }
            primaryBlockedReason = 'YouTube caption track could not be downloaded or was empty.';
          } catch {
            primaryBlockedReason = 'Could not parse YouTube caption track metadata.';
          }
        }
      } else {
        primaryBlockedReason = `YouTube returned HTTP ${htmlResp.status} for caption lookup.`;
      }
    } catch {
      primaryBlockedReason = 'Could not reach YouTube caption page from this server.';
    }

    // Attempt 2: Official YouTube player API caption track fallback
    const innertubeResult = await tryInnertubeCaptionFallback(videoId, language);
    if (innertubeResult && innertubeResult.segments.length > 0) {
      const durationSec = innertubeResult.segments[innertubeResult.segments.length - 1].endSec;
      res.json({
        videoId,
        title: innertubeResult.title || rawTitle,
        language: innertubeResult.language,
        durationSec,
        segments: innertubeResult.segments,
        source: 'youtube_player_fallback',
      });
      return;
    }

    // Attempt 3: Server-side yt-dlp captions or audio + Gemini transcription fallback (only when supported)
    const serverFallback = await tryYtDlpTranscriptOrAudioFallback(videoId, language);
    if (serverFallback.segments && serverFallback.segments.length > 0) {
      const durationSec = serverFallback.segments[serverFallback.segments.length - 1].endSec;
      res.json({
        videoId,
        title: rawTitle,
        language: serverFallback.language,
        durationSec,
        segments: serverFallback.segments,
        source: serverFallback.source,
      });
      return;
    }

    // Still blocked — keep manual paste / .txt/.srt/.vtt upload fallback active with a clear message
    const audioUnavailable =
      serverFallback.segments === null && serverFallback.reason === 'yt_dlp_unavailable';
    const fallbackNote = audioUnavailable
      ? ' Server-side audio extraction is unavailable in this hosting environment.'
      : ' Server-side audio/caption fallback was also blocked.';

    res.status(422).json({
      error: `${primaryBlockedReason}${fallbackNote} Copy the transcript from "Show transcript" on YouTube and paste or upload (.txt/.srt/.vtt) below.`,
      videoId,
      title: rawTitle,
      fallbackAttempted: true,
      manualFallbackRequired: true,
    });
  } catch (err) {
    console.error('fetch-transcript error:', err);
    res.status(422).json({
      error: 'Could not reach YouTube captions or fallback right now. Paste or upload a .txt/.srt/.vtt transcript below to run live Gemini analysis.',
      fallbackAttempted: true,
      manualFallbackRequired: true,
    });
  }
});

app.post('/api/analyze-transcript', async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is not configured in Settings > Secrets. Add it to analyze transcripts with Gemini.',
      });
      return;
    }

    const {
      segments: rawSegments,
      transcriptText,
      targetClips = 8,
      language = 'hinglish',
      categoryWise = true,
    } = req.body ?? {};
    let segments: TranscriptSegment[] = [];

    if (Array.isArray(rawSegments) && rawSegments.length > 0) {
      segments = rawSegments
        .map((s) => ({
          startSec: Number(s.startSec),
          endSec: Number(s.endSec),
          text: String(s.text || '').trim(),
        }))
        .filter((s) => Number.isFinite(s.startSec) && Number.isFinite(s.endSec) && s.text.length > 0);
    } else if (typeof transcriptText === 'string' && transcriptText.trim().length > 0) {
      segments = parseRawTextToSegments(transcriptText);
    }

    if (segments.length === 0) {
      res.status(400).json({ error: 'Provide a YouTube transcript or paste text before running viral clip detection.' });
      return;
    }

    const useCategoryWise = categoryWise !== false;
    const clampedTarget = Math.min(12, Math.max(useCategoryWise ? 4 : 1, Math.round(Number(targetClips) || (useCategoryWise ? 8 : 4))));
    const totalStart = segments[0].startSec;
    const totalEnd = segments[segments.length - 1].endSec;
    const totalDuration = Math.max(10, totalEnd - totalStart);

    // 20-minute chunks (1200s) with 45s overlap — keeps 82-min streams to 5 fast chunks
    const chunks = chunkTranscript(segments, 1200, 45);
    const allCandidates: RawGeminiClip[] = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const formattedLines = chunk
        .map((s) => `[${s.startSec.toFixed(0)}s] ${s.text}`)
        .join('\n');

      const minClipLen = totalDuration < 40 ? Math.max(12, Math.floor(totalDuration * 0.4)) : 25;
      const maxClipLen = Math.min(80, Math.max(minClipLen + 10, Math.floor(totalDuration)));
      const perChunkAsk = useCategoryWise
        ? Math.max(4, Math.min(8, Math.ceil(clampedTarget / chunks.length) + 2))
        : Math.max(2, Math.min(6, Math.ceil(clampedTarget / chunks.length) + 1));

      const categoryInstructions = useCategoryWise
        ? `
Category-Wise Multi-Reel Requirement:
- Assign EVERY clip to the single best matching category:
  * "trade_execution": entry trigger -> optional mid punchline -> TP/SL/profit/loss outcome
  * "psychology_mindset": risk management, discipline, drawdown, FOMO, revenge trading, emotional control
  * "trade_breakdown": setup, market structure, liquidity, invalidation, R:R logic, timeframe explanation
  * "best_moments": high-energy reactions, comebacks, bold claims, funny banter, viral hooks
- Try to cover ALL 4 categories across this chunk whenever matching timestamps exist (1 or more per category).

Smart Jump-Cut Stitching (sub_segments):
- When a clip (especially "trade_execution" or "trade_breakdown") contains filler, waiting, or off-topic pauses between key beats, return 2 to 4 ordered sub_segments in source-video seconds (each >= 3s) that skip the dead air (e.g. Entry -> Punchline -> TP Hit).
- If a clip flows cleanly as one continuous moment, return a single sub_segment matching [start_sec, end_sec] (or omit sub_segments).
- Total stitched duration of sub_segments should be ${minClipLen}–${maxClipLen}s.`
        : '';

      const prompt = `Analyze this timestamped video transcript chunk (${i + 1} of ${chunks.length}) and select up to ${perChunkAsk} high-retention viral moments suitable for 9:16 Instagram Reels and YouTube Shorts.
${categoryInstructions}

Rules:
- Preferred output language style for titles, hooks, and hook_card: ${language} (for hinglish, use crisp Roman Hindi/English words; for hindi, use clean Devanagari; for urdu, use clean Urdu script; for english, use crisp English).
- Each clip stitched duration MUST be between ${minClipLen} and ${maxClipLen} seconds (ideal 30-75s when transcript length allows).
- Use exact timestamps present inside this chunk's transcript lines.
- Prioritize emotional contrast, bold claims, practical secrets, strong opening hooks, and clear payoffs.
- Score virality_score honestly from 1 to 10.
- Do not pick incomplete thoughts that cut off mid-sentence.
- For EVERY clip, generate a concise scannable top overlay card (hook_card) derived ONLY from that clip's spoken lines:
  * eyebrow: 2-4 words topic label (e.g. "TRADING ESSENTIALS • RISK MANAGEMENT")
  * headline: max 5-7 punchy words summarizing the hook or warning
  * bullets: 1 or 2 very short takeaway bullets with concrete rules or numbers from the clip (max 60 chars each)
  * callout: 1 short punchy takeaway line for the bottom pill (max 56 chars)
  * badge: "alert_red" for warnings/mistakes, "dot_amber" for tips/secrets, "dot_teal" for steps/facts, or "none"

Transcript chunk:
${formattedLines}`;

      const backoffDelays = [2000, 4000, 8000];
      let lastErr: unknown = null;
      let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;

      for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
        try {
          const modelToUse = attempt === 0 ? 'gemini-3.5-flash-lite' : 'gemini-helium';
          const createPromise = ai.interactions.create({
            model: modelToUse,
            input: prompt,
            system_instruction:
              'You are a senior short-form viral video editor specializing in trading livestreams, YouTube Shorts, Instagram Reels, jump-cut storytelling, and Hinglish/Hindi/Urdu/English retention editing. Always return valid JSON strictly matching the schema.',
            store: false,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  clips: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        start_sec: { type: 'number', description: 'Outer start timestamp in seconds' },
                        end_sec: { type: 'number', description: 'Outer end timestamp in seconds' },
                        category: {
                          type: 'string',
                          enum: [
                            'trade_execution',
                            'psychology_mindset',
                            'trade_breakdown',
                            'best_moments',
                          ],
                        },
                        sub_segments: {
                          type: 'array',
                          description: 'Ordered source sub-segments skipping filler/dead air',
                          items: {
                            type: 'object',
                            properties: {
                              start_sec: { type: 'number' },
                              end_sec: { type: 'number' },
                              label: { type: 'string' },
                            },
                            required: ['start_sec', 'end_sec'],
                          },
                        },
                        title: { type: 'string', description: 'Punchy short clip title under 65 chars' },
                        hook_line: { type: 'string', description: 'Strong opening hook spoken in the clip' },
                        virality_score: { type: 'number', description: 'Integer score from 1 to 10' },
                        reason: { type: 'string', description: 'Concise reason why this moment retains viewers' },
                        hook_card: {
                          type: 'object',
                          description: 'Concise top overlay hook card summarizing this clip',
                          properties: {
                            eyebrow: { type: 'string', description: '2-4 words topic label' },
                            headline: { type: 'string', description: 'Max 5-7 punchy words' },
                            bullets: {
                              type: 'array',
                              items: { type: 'string' },
                              description: '1 to 2 concise takeaway bullets',
                            },
                            callout: { type: 'string', description: 'Short punchy bottom takeaway line' },
                            badge: {
                              type: 'string',
                              enum: ['alert_red', 'dot_amber', 'dot_teal', 'none'],
                            },
                          },
                          required: ['eyebrow', 'headline', 'bullets', 'callout', 'badge'],
                        },
                      },
                      required: ['start_sec', 'end_sec', 'category', 'title', 'hook_line', 'virality_score', 'reason', 'hook_card'],
                    },
                  },
                },
                required: ['clips'],
              },
            },
          });

          interaction = await Promise.race([
            createPromise,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`Gemini chunk ${i + 1} timed out after 35s`)), 35000)
            ),
          ]);
          break;
        } catch (err) {
          lastErr = err;
          if (attempt < backoffDelays.length && (isQuotaOrRateLimitError(err) || String(err).includes('timed out'))) {
            await sleep(backoffDelays[attempt]);
            continue;
          }
          throw err;
        }
      }

      if (!interaction) {
        throw lastErr || new Error('Gemini did not return a response.');
      }

      const rawJson = interaction.output_text?.trim();
      if (rawJson) {
        const parsed = JSON.parse(rawJson) as { clips?: RawGeminiClip[] };
        if (Array.isArray(parsed.clips)) {
          allCandidates.push(...parsed.clips);
        }
      }

      if (i < chunks.length - 1) {
        await sleep(350);
      }
    }

    // Validate, clamp to bounds & sub-segment stitched duration, keep category metadata
    const validated = allCandidates
      .map((c) => {
        const rawSub = sanitizeClipSubSegments(c.sub_segments, {
          minBoundSec: totalStart,
          maxBoundSec: totalEnd,
          maxSegments: MAX_JUMP_CUT_SEGMENTS,
          maxTotalSec: MAX_STITCHED_DURATION_SEC,
        });
        const hasValidMulti = rawSub.length >= 2;
        const category: ReelCategory = sanitizeReelCategory(c.category, 'best_moments');

        let startSec = Number(c.start_sec);
        let endSec = Number(c.end_sec);
        let subSegments: ClipSubSegment[] = [];

        if (hasValidMulti) {
          const outer = computeClipOuterBounds(rawSub);
          startSec = outer.startSec;
          endSec = outer.endSec;
          subSegments = rawSub;
        } else {
          if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
            if (rawSub.length === 1) {
              startSec = rawSub[0].startSec;
              endSec = rawSub[0].endSec;
            } else {
              return null;
            }
          }
          startSec = Math.max(totalStart, startSec);
          endSec = Math.min(totalEnd, endSec);
          let dur = endSec - startSec;
          if (totalDuration >= 30) {
            if (dur < 25) {
              endSec = Math.min(totalEnd, startSec + 35);
              if (endSec - startSec < 25) startSec = Math.max(totalStart, endSec - 35);
            } else if (dur > 80) {
              endSec = startSec + 75;
            }
          }
          dur = endSec - startSec;
          if (dur < 8) return null;
        }

        const rawCard = c.hook_card ? sanitizeTopHookCard(c.hook_card) : undefined;
        const hookCard = rawCard && isHookCardContentNonEmpty(rawCard) ? rawCard : undefined;

        return {
          startSec: Number(startSec.toFixed(1)),
          endSec: Number(endSec.toFixed(1)),
          category,
          subSegments,
          title: String(c.title || 'Viral Moment').trim(),
          hookLine: String(c.hook_line || '').trim(),
          viralityScore: Math.min(10, Math.max(1, Math.round(Number(c.virality_score) || 7))),
          reason: String(c.reason || '').trim(),
          ...(hookCard ? { hookCard } : {}),
        };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .sort((a, b) => b.viralityScore - a.viralityScore || a.startSec - b.startSec);

    // Round-robin category selection ensures 1+ Reel per populated category before filling remaining slots
    const deduplicated: typeof validated = [];
    const canAdd = (candidate: (typeof validated)[number]) =>
      !deduplicated.some((existing) => overlapRatio(existing, candidate) > 0.35);

    if (useCategoryWise) {
      const buckets = new Map<ReelCategory, typeof validated>();
      for (const cat of REEL_CATEGORY_ORDER) {
        buckets.set(cat, validated.filter((c) => c.category === cat));
      }
      // Pass 1..K round-robin across categories
      let added = true;
      let round = 0;
      while (deduplicated.length < clampedTarget && added && round < 12) {
        added = false;
        for (const cat of REEL_CATEGORY_ORDER) {
          if (deduplicated.length >= clampedTarget) break;
          const bucket = buckets.get(cat) || [];
          const pick = bucket.find((cand) => !deduplicated.includes(cand) && canAdd(cand));
          if (pick) {
            deduplicated.push(pick);
            added = true;
          }
        }
        round += 1;
      }
    }

    // Fill any remaining slots with highest-scoring non-overlapping moments
    for (const candidate of validated) {
      if (deduplicated.length >= clampedTarget) break;
      if (!deduplicated.includes(candidate) && canAdd(candidate)) {
        deduplicated.push(candidate);
      }
    }

    const clips = deduplicated.map((clip, idx) => {
      const hasMulti = clip.subSegments.length >= 2;
      let editedTranscript = '';
      let words: WordTimestamp[] = [];

      if (hasMulti) {
        const stitched = buildStitchedWordsFromTranscript(
          segments,
          clip.subSegments,
          clip.hookLine || clip.title
        );
        words = stitched.words;
        editedTranscript = stitched.editedTranscript || clip.hookLine || clip.title;
      } else {
        const overlappingSegs = segments.filter((s) => s.endSec > clip.startSec && s.startSec < clip.endSec);
        const matchedText = overlappingSegs.map((s) => s.text).join(' ').trim();
        editedTranscript = matchedText || clip.hookLine || clip.title;
        words = buildWordsFromSegments(overlappingSegs, clip.startSec, clip.endSec, editedTranscript);
      }

      const origHookCard = clip.hookCard
        ? { ...clip.hookCard, bullets: [...clip.hookCard.bullets] }
        : undefined;
      const origSegs = hasMulti ? clip.subSegments.map((s) => ({ ...s })) : undefined;

      return {
        id: `clip_${idx + 1}_${Math.round(clip.startSec)}`,
        startSec: clip.startSec,
        endSec: clip.endSec,
        title: clip.title,
        hookLine: clip.hookLine,
        viralityScore: clip.viralityScore,
        reason: clip.reason,
        category: clip.category,
        ...(clip.hookCard ? { hookCard: clip.hookCard } : {}),
        ...(origHookCard ? { originalHookCard: origHookCard } : {}),
        ...(hasMulti
          ? {
              segments: clip.subSegments,
              originalSegments: origSegs,
              jumpCutsEnabled: true,
              showCutBadge: true,
            }
          : {
              jumpCutsEnabled: false,
              showCutBadge: false,
            }),
        editedTranscript,
        words,
        originalStartSec: clip.startSec,
        originalEndSec: clip.endSec,
        originalTranscript: editedTranscript,
        originalWords: words,
        speakerStyle: (idx % 3 === 1 ? 'solo' : 'two_speaker') as 'two_speaker' | 'solo',
      };
    });

    res.json({
      segments,
      clips,
      durationSec: totalEnd,
      chunksProcessed: chunks.length,
    });
  } catch (err) {
    console.error('analyze-transcript error:', err);
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaOrRateLimitError(err)) {
      res.status(429).json({
        error: 'Gemini quota limit reached (429). Wait a moment and retry, or check your API tier in Settings > Secrets.',
      });
      return;
    }
    res.status(500).json({ error: `Gemini analysis failed: ${msg}` });
  }
});

app.post('/api/generate-hook-card', async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is not configured in Settings > Secrets. Add it to generate Top Hook Cards with Gemini.',
      });
      return;
    }

    const body = req.body ?? {};
    const title = String(body.title || '').trim().slice(0, 140);
    const hookLine = String(body.hookLine || '').trim().slice(0, 300);
    const editedTranscript = String(body.editedTranscript || '').trim().slice(0, 6000);
    const languageRaw = String(body.language || 'hinglish').trim().toLowerCase();
    const language =
      languageRaw === 'hindi' || languageRaw === 'urdu' || languageRaw === 'english' ? languageRaw : 'hinglish';

    if (!editedTranscript && !hookLine && !title) {
      res.status(400).json({ error: 'Provide clip script text before generating a Top Hook Card.' });
      return;
    }

    const prompt = `Create a crisp, high-retention 9:16 Short top overlay hook card derived strictly from this clip's transcript and context.

Language style: ${language} (for hinglish, use crisp Roman Hindi/English words; for hindi, use clean Devanagari; for urdu, use clean Urdu script; for english, use crisp English).
No emojis in text fields (use the badge field instead).

Strict rules:
- eyebrow: 2-4 words topic label (e.g. "TRADING ESSENTIALS • RISK MANAGEMENT")
- headline: max 5-7 punchy words summarizing the main hook or warning
- bullets: exactly 1 or 2 short scannable takeaway lines containing real rules, numbers, or actions from the script (max 60 chars each)
- callout: 1 short punchy takeaway line for the bottom pill (max 56 chars)
- badge: "alert_red" for warnings/mistakes/stops, "dot_amber" for tips/rules, "dot_teal" for steps/facts, or "none"

Clip title: ${title || 'N/A'}
Opening hook: ${hookLine || 'N/A'}
Clip transcript:
${editedTranscript || hookLine || title}`;

    const backoffDelays = [1500, 3500];
    let lastErr: unknown = null;
    let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;

    for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
      try {
        const modelToUse = attempt === 0 ? 'gemini-3.5-flash-lite' : 'gemini-helium';
        const createPromise = ai.interactions.create({
          model: modelToUse,
          input: prompt,
          system_instruction:
            'You are a short-form viral video editor designing clean, scannable top overlay hook cards for 9:16 YouTube Shorts and Instagram Reels. Stay strictly faithful to the transcript and return valid JSON.',
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                eyebrow: { type: 'string' },
                headline: { type: 'string' },
                bullets: {
                  type: 'array',
                  items: { type: 'string' },
                },
                callout: { type: 'string' },
                badge: {
                  type: 'string',
                  enum: ['alert_red', 'dot_amber', 'dot_teal', 'none'],
                },
              },
              required: ['eyebrow', 'headline', 'bullets', 'callout', 'badge'],
            },
          },
        });

        interaction = await Promise.race([
          createPromise,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Gemini hook card request timed out after 25s')), 25000)
          ),
        ]);
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < backoffDelays.length && (isQuotaOrRateLimitError(err) || String(err).includes('timed out'))) {
          await sleep(backoffDelays[attempt]);
          continue;
        }
        throw err;
      }
    }

    if (!interaction?.output_text?.trim()) {
      throw lastErr || new Error('Gemini returned an empty hook card response.');
    }

    const parsed = JSON.parse(interaction.output_text.trim()) as RawGeminiHookCard;
    const hookCard: TopHookCard = sanitizeTopHookCard(parsed);
    if (!isHookCardContentNonEmpty(hookCard)) {
      res.status(502).json({ error: 'Gemini returned empty hook card fields. Please retry.' });
      return;
    }

    res.json({ hookCard });
  } catch (err) {
    console.error('generate-hook-card error:', err);
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaOrRateLimitError(err)) {
      res.status(429).json({
        error: 'Gemini quota limit reached (429). Wait a moment and retry.',
      });
      return;
    }
    res.status(500).json({ error: `Hook card generation failed: ${msg}` });
  }
});

app.post('/api/generate-caption-pack', async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is not configured in Settings > Secrets. Add it to generate Caption & Title Packs with Gemini.',
      });
      return;
    }

    const body = req.body ?? {};
    const title = String(body.title || '').trim().slice(0, 140);
    const hookLine = String(body.hookLine || '').trim().slice(0, 300);
    const editedTranscript = String(body.editedTranscript || '').trim().slice(0, 6000);
    const category = sanitizeReelCategory(body.category, 'best_moments');
    const durationSec = Math.max(1, Math.min(600, Math.round(Number(body.durationSec) || 30)));
    const languageRaw = String(body.language || 'hinglish').trim().toLowerCase();
    const language =
      languageRaw === 'hindi' || languageRaw === 'urdu' || languageRaw === 'english' ? languageRaw : 'hinglish';

    if (!editedTranscript && !hookLine && !title) {
      res.status(400).json({ error: 'Provide clip script text before generating a Caption & Title Pack.' });
      return;
    }

    const prompt = `Create a copy-paste ready social publishing pack for a vertical trading Reel / YouTube Short (${durationSec}s, category: ${category}).

Language style: ${language}.
Return:
- titles: exactly 3 distinct, punchy YouTube Shorts / Instagram Reels titles (max 65 chars each)
- captionBody: concise 2-3 sentence engaging caption grounded strictly in the clip script (no fake claims)
- hashtags: 6 to 8 relevant lowercase hashtags without spaces (e.g. "#trading", "#goldtrading", "#priceaction")
- timestamps: 2 to 4 brief timestamped beat markers within 00:00–00:${String(Math.min(59, durationSec)).padStart(2, '0')} summarizing the clip flow

Clip title: ${title || 'N/A'}
Hook line: ${hookLine || 'N/A'}
Script:
${editedTranscript || hookLine || title}`;

    const backoffDelays = [1500, 3500];
    let lastErr: unknown = null;
    let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;

    for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
      try {
        const modelToUse = attempt === 0 ? 'gemini-3.5-flash-lite' : 'gemini-helium';
        const createPromise = ai.interactions.create({
          model: modelToUse,
          input: prompt,
          system_instruction:
            'You are a trading creator social strategist writing clean, authentic Shorts/Reels titles, captions, hashtags, and beat timestamps. Always return valid JSON strictly matching the schema.',
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                titles: { type: 'array', items: { type: 'string' } },
                captionBody: { type: 'string' },
                hashtags: { type: 'array', items: { type: 'string' } },
                timestamps: { type: 'array', items: { type: 'string' } },
              },
              required: ['titles', 'captionBody', 'hashtags', 'timestamps'],
            },
          },
        });

        interaction = await Promise.race([
          createPromise,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Gemini caption pack request timed out after 25s')), 25000)
          ),
        ]);
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < backoffDelays.length && (isQuotaOrRateLimitError(err) || String(err).includes('timed out'))) {
          await sleep(backoffDelays[attempt]);
          continue;
        }
        throw err;
      }
    }

    if (!interaction?.output_text?.trim()) {
      throw lastErr || new Error('Gemini returned an empty caption pack response.');
    }

    const raw = JSON.parse(interaction.output_text.trim()) as {
      titles?: unknown[];
      captionBody?: unknown;
      hashtags?: unknown[];
      timestamps?: unknown[];
    };

    const titles = (Array.isArray(raw.titles) ? raw.titles : [])
      .map((t) => String(t || '').trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 3);
    const captionBody = String(raw.captionBody || '').trim().slice(0, 900);
    const hashtags = (Array.isArray(raw.hashtags) ? raw.hashtags : [])
      .map((h) => {
        const cleaned = String(h || '').trim().replace(/\s+/g, '').replace(/^#+/, '');
        return cleaned ? `#${cleaned.slice(0, 32)}` : '';
      })
      .filter(Boolean)
      .slice(0, 10);
    const timestamps = (Array.isArray(raw.timestamps) ? raw.timestamps : [])
      .map((ts) => String(ts || '').trim().slice(0, 90))
      .filter(Boolean)
      .slice(0, 5);

    if (titles.length === 0 || !captionBody) {
      res.status(502).json({ error: 'Gemini returned incomplete caption pack fields. Please retry.' });
      return;
    }

    const captionPack: CaptionTitlePack = {
      titles,
      captionBody,
      hashtags,
      timestamps,
      generatedAt: new Date().toISOString(),
    };

    res.json({ captionPack });
  } catch (err) {
    console.error('generate-caption-pack error:', err);
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaOrRateLimitError(err)) {
      res.status(429).json({ error: 'Gemini quota limit reached (429). Wait a moment and retry.' });
      return;
    }
    res.status(500).json({ error: `Caption pack generation failed: ${msg}` });
  }
});

app.post('/api/generate-hook-ab', async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is not configured in Settings > Secrets. Add it to generate A/B Hooks with Gemini.',
      });
      return;
    }

    const body = req.body ?? {};
    const title = String(body.title || '').trim().slice(0, 140);
    const hookLine = String(body.hookLine || '').trim().slice(0, 300);
    const editedTranscript = String(body.editedTranscript || '').trim().slice(0, 6000);
    const category = sanitizeReelCategory(body.category, 'best_moments');
    const languageRaw = String(body.language || 'hinglish').trim().toLowerCase();
    const language =
      languageRaw === 'hindi' || languageRaw === 'urdu' || languageRaw === 'english' ? languageRaw : 'hinglish';

    if (!editedTranscript && !hookLine && !title) {
      res.status(400).json({ error: 'Provide clip script text before generating A/B Hooks.' });
      return;
    }

    const prompt = `Generate exactly 3 distinct A/B hook variations for this trading Reel (${category}, language: ${language}).
No emojis (vector badges render separately). Stay strictly accurate to the transcript facts/numbers.

Return 3 variations in styles:
1. "curiosity" — tension, open loop, or mistake reveal
2. "number_shock" — exact R:R, dollar/rupee, or percentage proof from the script (or sharp timeframe Contrast)
3. "direct_value" — crisp actionable trading rule or setup takeaway

For each variation return:
- style: "curiosity" | "number_shock" | "direct_value"
- label: short UI tab label ("Curiosity", "Number / Shock", "Direct Value")
- banner: punchy uppercase Top Hook Banner (max 68 chars)
- pill: short rounded Pill Hook line (max 48 chars)
- headline: crisp Top Hook Card headline (max 58 chars)

Clip title: ${title || 'N/A'}
Current hook: ${hookLine || 'N/A'}
Script:
${editedTranscript || hookLine || title}`;

    const backoffDelays = [1500, 3500];
    let lastErr: unknown = null;
    let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;

    for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
      try {
        const modelToUse = attempt === 0 ? 'gemini-3.5-flash-lite' : 'gemini-helium';
        const createPromise = ai.interactions.create({
          model: modelToUse,
          input: prompt,
          system_instruction:
            'You are a viral short-form hook copywriter for trading Reels & Shorts. Return strictly valid JSON matching the schema.',
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                variations: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      style: { type: 'string', enum: ['curiosity', 'number_shock', 'direct_value'] },
                      label: { type: 'string' },
                      banner: { type: 'string' },
                      pill: { type: 'string' },
                      headline: { type: 'string' },
                    },
                    required: ['style', 'label', 'banner', 'pill', 'headline'],
                  },
                },
              },
              required: ['variations'],
            },
          },
        });

        interaction = await Promise.race([
          createPromise,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Gemini A/B hook request timed out after 25s')), 25000)
          ),
        ]);
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < backoffDelays.length && (isQuotaOrRateLimitError(err) || String(err).includes('timed out'))) {
          await sleep(backoffDelays[attempt]);
          continue;
        }
        throw err;
      }
    }

    if (!interaction?.output_text?.trim()) {
      throw lastErr || new Error('Gemini returned an empty A/B hook response.');
    }

    const raw = JSON.parse(interaction.output_text.trim()) as {
      variations?: Array<{
        style?: unknown;
        label?: unknown;
        banner?: unknown;
        pill?: unknown;
        headline?: unknown;
      }>;
    };

    const styleOrder: HookVariationStyle[] = ['curiosity', 'number_shock', 'direct_value'];
    const rawList = Array.isArray(raw.variations) ? raw.variations : [];
    const variations: HookVariation[] = rawList
      .map((item, idx) => {
        const sRaw = String(item.style || styleOrder[idx] || 'curiosity').trim() as HookVariationStyle;
        const style: HookVariationStyle =
          sRaw === 'number_shock' || sRaw === 'direct_value' ? sRaw : 'curiosity';
        const defaultLabel =
          style === 'curiosity' ? 'Curiosity' : style === 'number_shock' ? 'Number / Shock' : 'Direct Value';
        return {
          id: `hook_${style}_${idx + 1}`,
          style,
          label: String(item.label || defaultLabel).trim().slice(0, 28) || defaultLabel,
          banner: String(item.banner || '').trim().slice(0, 92),
          pill: String(item.pill || '').trim().slice(0, 64),
          headline: String(item.headline || '').trim().slice(0, 68),
        };
      })
      .filter((v) => v.banner.length > 0 && v.headline.length > 0)
      .slice(0, 3);

    if (variations.length === 0) {
      res.status(502).json({ error: 'Gemini returned empty A/B hook variations. Please retry.' });
      return;
    }

    res.json({ variations });
  } catch (err) {
    console.error('generate-hook-ab error:', err);
    const msg = err instanceof Error ? err.message : String(err);
    if (isQuotaOrRateLimitError(err)) {
      res.status(429).json({ error: 'Gemini quota limit reached (429). Wait a moment and retry.' });
      return;
    }
    res.status(500).json({ error: `A/B hook generation failed: ${msg}` });
  }
});

app.get('/api/export-status', async (_req, res) => {
  let sourceCacheBytes = 0;
  for (const cached of sourceCache.values()) {
    sourceCacheBytes += Number(cached.fileSize) || 0;
  }
  const basePayload = {
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    sourceCacheCount: sourceCache.size,
    sourceCacheBytes,
    maxUploadBytes: MAX_UPLOAD_BYTES,
    proxySingleRequestLimitBytes: PROXY_SINGLE_REQUEST_LIMIT_BYTES,
    chunkSizeBytes: DEFAULT_CHUNK_SIZE_BYTES,
    chunkedUploadSupported: true,
    sourceCacheTtlMs: SOURCE_CACHE_TTL_MS,
  };
  try {
    const check = await runProcess('ffmpeg', ['-version'], { timeoutMs: 4000 });
    res.json({
      ffmpegAvailable: check.code === 0,
      ...basePayload,
    });
  } catch {
    res.json({
      ffmpegAvailable: false,
      ...basePayload,
    });
  }
});

app.post('/api/source-cache/check', (req, res) => {
  const body = req.body ?? {};
  const sourceId = String(body.sourceId || '').trim();
  if (!isValidSourceId(sourceId)) {
    res.status(400).json({ error: 'Invalid source cache ID.' });
    return;
  }
  const fileSize = Number(body.fileSize) || 0;
  const entry = hydrateCachedSourceFromDisk(sourceId, fileSize > 0 ? fileSize : undefined);
  if (!entry) {
    res.json({ cached: false });
    return;
  }

  entry.lastUsedAt = Date.now();
  const extraClipIds = sanitizeScopedClipIds(body.expectedClipIds);
  if (extraClipIds.length > 0) {
    for (const id of extraClipIds) {
      entry.expectedClipIds.add(id);
    }
  }
  persistCachedSourceMeta(entry);

  const existingStored = uploadedVideos.get(entry.token);
  if (!existingStored) {
    uploadedVideos.set(entry.token, {
      token: entry.token,
      filePath: entry.filePath,
      ext: entry.ext,
      originalName: entry.originalName,
      durationSec: entry.durationSec,
      width: entry.width,
      height: entry.height,
      hasAudio: entry.hasAudio,
      sourceKind: 'full',
      scopedClipIds: [],
      sourceOffsetSec: 0,
      sourceId: entry.sourceId,
      createdAt: entry.lastUsedAt,
    });
  } else {
    existingStored.createdAt = entry.lastUsedAt;
  }

  res.json({
    cached: true,
    sourceId: entry.sourceId,
    token: entry.token,
    durationSec: entry.durationSec,
    width: entry.width,
    height: entry.height,
    hasAudio: entry.hasAudio,
    expectedClipIds: Array.from(entry.expectedClipIds),
    exportedClipIds: Array.from(entry.exportedClipIds),
  });
});

app.delete('/api/source-cache/:sourceId', (req, res) => {
  const sourceId = String(req.params.sourceId || '').trim();
  if (!isValidSourceId(sourceId)) {
    res.status(400).json({ error: 'Invalid source cache ID.' });
    return;
  }
  const deleted = deleteCachedSourceById(sourceId);
  res.json({ ok: true, deleted, sourceId });
});

// Chunked upload session init (bypasses proxy single-request 413 limits cleanly)
app.post('/api/upload-video/init', (req, res) => {
  ensureExportDir();
  const body = req.body ?? {};
  const fileName = String(body.fileName || 'source.mp4').trim();
  const ext = getSafeVideoExtension(fileName);
  if (!ext) {
    res.status(400).json({
      error: 'Unsupported video format. Please upload an MP4, MOV, WebM, MKV, or M4V file.',
    });
    return;
  }

  const fileSize = Math.floor(Number(body.fileSize) || 0);
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    res.status(400).json({ error: 'Selected video file is empty.' });
    return;
  }
  if (fileSize > MAX_UPLOAD_BYTES) {
    res.status(413).json({
      code: 'PAYLOAD_TOO_LARGE',
      error: `Video exceeds the ${formatBytesCompact(MAX_UPLOAD_BYTES)} upload limit. Trim the clip window first.`,
      maxUploadBytes: MAX_UPLOAD_BYTES,
      proxySingleRequestLimitBytes: PROXY_SINGLE_REQUEST_LIMIT_BYTES,
      chunkedSupported: true,
    });
    return;
  }

  const requestedChunk = Math.floor(Number(body.chunkSize) || DEFAULT_CHUNK_SIZE_BYTES);
  const chunkSize = Math.min(MAX_SINGLE_CHUNK_BYTES, Math.max(512 * 1024, requestedChunk));
  const expectedTotalChunks = Math.ceil(fileSize / chunkSize);
  const totalChunks = Math.floor(Number(body.totalChunks) || expectedTotalChunks);

  if (totalChunks !== expectedTotalChunks || totalChunks <= 0 || totalChunks > 2500) {
    res.status(400).json({ error: 'Invalid chunk plan parameters.' });
    return;
  }

  const rawSourceId = typeof body.sourceId === 'string' ? body.sourceId.trim() : '';
  const sourceId = rawSourceId && isValidSourceId(rawSourceId) ? rawSourceId : undefined;
  const expectedClipIds = sanitizeScopedClipIds(body.expectedClipIds);

  const uploadId = crypto.randomUUID();
  const partPath = path.resolve(EXPORT_TMP_DIR, `${uploadId}.part`);
  if (!partPath.startsWith(EXPORT_TMP_DIR + path.sep)) {
    res.status(400).json({ error: 'Invalid upload destination.' });
    return;
  }

  try {
    fs.writeFileSync(partPath, Buffer.alloc(0));
  } catch {
    res.status(500).json({ error: 'Could not initialize temporary upload storage.' });
    return;
  }

  chunkSessions.set(uploadId, {
    uploadId,
    partPath,
    ext,
    originalName: path.basename(fileName).slice(0, 120),
    expectedSize: fileSize,
    chunkSize,
    totalChunks,
    nextIndex: 0,
    bytesWritten: 0,
    writing: false,
    sourceKind: normalizeSourceKind(body.sourceKind),
    scopedClipIds: sanitizeScopedClipIds(body.scopedClipIds),
    sourceOffsetSec: normalizeSourceOffset(body.sourceOffsetSec),
    sourceId,
    expectedClipIds,
    createdAt: Date.now(),
  });

  res.json({
    uploadId,
    chunkSize,
    totalChunks,
    maxUploadBytes: MAX_UPLOAD_BYTES,
    proxySingleRequestLimitBytes: PROXY_SINGLE_REQUEST_LIMIT_BYTES,
  });
});

// Stream a single sequential binary chunk directly onto the isolated .part file
app.post('/api/upload-video/chunk', (req, res) => {
  const uploadId = String(req.headers['x-upload-id'] || '').trim();
  if (!isValidVideoToken(uploadId)) {
    res.status(400).json({ error: 'Invalid upload session ID.' });
    return;
  }

  const session = chunkSessions.get(uploadId);
  if (!session || !fs.existsSync(session.partPath)) {
    res.status(404).json({ error: 'Upload session expired or not found. Please retry.' });
    return;
  }

  const chunkIndex = Number(req.headers['x-chunk-index']);
  if (!isValidChunkIndex(chunkIndex, session.totalChunks) || chunkIndex !== session.nextIndex) {
    res.status(409).json({ error: `Unexpected chunk index. Expected chunk ${session.nextIndex}.` });
    return;
  }

  if (session.writing) {
    res.status(409).json({ error: 'Another chunk is currently being written for this upload.' });
    return;
  }

  const contentLengthHeader = Number(req.headers['content-length'] || 0);
  if (contentLengthHeader > MAX_SINGLE_CHUNK_BYTES) {
    res.status(413).json({
      code: 'CHUNK_TOO_LARGE',
      error: `Single upload chunk exceeded the ${Math.round(MAX_SINGLE_CHUNK_BYTES / (1024 * 1024))} MB limit.`,
      maxUploadBytes: MAX_UPLOAD_BYTES,
      proxySingleRequestLimitBytes: PROXY_SINGLE_REQUEST_LIMIT_BYTES,
    });
    return;
  }

  session.writing = true;
  session.createdAt = Date.now();
  const writeStream = fs.createWriteStream(session.partPath, { flags: 'a' });
  let chunkBytes = 0;
  let failed = false;

  const fail = (status: number, message: string, code?: string) => {
    if (failed) return;
    failed = true;
    session.writing = false;
    writeStream.destroy();
    safeUnlink(session.partPath);
    chunkSessions.delete(uploadId);
    if (!res.headersSent) {
      res.status(status).json({
        ...(code ? { code } : {}),
        error: message,
        maxUploadBytes: MAX_UPLOAD_BYTES,
        proxySingleRequestLimitBytes: PROXY_SINGLE_REQUEST_LIMIT_BYTES,
      });
    }
  };

  req.on('data', (chunk: Buffer) => {
    if (failed) return;
    chunkBytes += chunk.length;
    if (chunkBytes > MAX_SINGLE_CHUNK_BYTES) {
      fail(413, 'Upload chunk exceeded the per-chunk safety ceiling.', 'CHUNK_TOO_LARGE');
      req.destroy();
      return;
    }
    if (session.bytesWritten + chunkBytes > session.expectedSize || session.bytesWritten + chunkBytes > MAX_UPLOAD_BYTES) {
      fail(413, `Cumulative uploaded bytes exceeded the declared file size or ${formatBytesCompact(MAX_UPLOAD_BYTES)} limit.`, 'PAYLOAD_TOO_LARGE');
      req.destroy();
    }
  });

  req.on('error', () => fail(400, 'Chunk upload interrupted.'));
  req.on('aborted', () => fail(400, 'Chunk upload aborted by client.'));
  writeStream.on('error', () => fail(500, 'Could not write video chunk to temporary storage.'));

  writeStream.on('finish', () => {
    if (failed) return;
    session.writing = false;
    if (chunkBytes === 0) {
      fail(400, 'Received an empty video chunk.');
      return;
    }
    session.bytesWritten += chunkBytes;
    session.nextIndex += 1;
    session.createdAt = Date.now();
    res.json({
      ok: true,
      receivedBytes: session.bytesWritten,
      nextIndex: session.nextIndex,
    });
  });

  req.pipe(writeStream);
});

app.post('/api/upload-video/complete', async (req, res) => {
  const uploadId = String(req.body?.uploadId || '').trim();
  if (!isValidVideoToken(uploadId)) {
    res.status(400).json({ error: 'Invalid upload session ID.' });
    return;
  }

  const session = chunkSessions.get(uploadId);
  if (!session || !fs.existsSync(session.partPath)) {
    res.status(404).json({ error: 'Upload session expired or not found.' });
    return;
  }

  if (session.writing) {
    res.status(409).json({ error: 'Upload is still writing the final chunk. Please retry.' });
    return;
  }

  if (session.nextIndex !== session.totalChunks || session.bytesWritten !== session.expectedSize) {
    safeUnlink(session.partPath);
    chunkSessions.delete(uploadId);
    res.status(400).json({ error: 'Upload was incomplete before finalization.' });
    return;
  }

  const token = crypto.randomUUID();
  const finalPath = path.resolve(EXPORT_TMP_DIR, `${token}${session.ext}`);
  if (!finalPath.startsWith(EXPORT_TMP_DIR + path.sep)) {
    safeUnlink(session.partPath);
    chunkSessions.delete(uploadId);
    res.status(400).json({ error: 'Invalid finalized upload path.' });
    return;
  }

  try {
    fs.renameSync(session.partPath, finalPath);
    chunkSessions.delete(uploadId);
    const info = await probeVideoFile(finalPath);
    let activePath = finalPath;
    let cachedOnServer = false;
    if (session.sourceKind === 'full' && session.sourceId && isValidSourceId(session.sourceId)) {
      const cachedEntry = registerCachedFullSource({
        sourceId: session.sourceId,
        token,
        currentPath: finalPath,
        ext: session.ext,
        originalName: session.originalName,
        fileSize: session.expectedSize,
        durationSec: info.durationSec,
        width: info.width,
        height: info.height,
        hasAudio: info.hasAudio,
        expectedClipIds: session.expectedClipIds,
      });
      activePath = cachedEntry.filePath;
      cachedOnServer = true;
    }

    uploadedVideos.set(token, {
      token,
      filePath: activePath,
      ext: session.ext,
      originalName: session.originalName,
      durationSec: info.durationSec,
      width: info.width,
      height: info.height,
      hasAudio: info.hasAudio,
      sourceKind: session.sourceKind,
      scopedClipIds: session.scopedClipIds,
      sourceOffsetSec: session.sourceOffsetSec,
      sourceId: cachedOnServer ? session.sourceId : undefined,
      createdAt: Date.now(),
    });
    res.json({
      token,
      durationSec: info.durationSec,
      width: info.width,
      height: info.height,
      hasAudio: info.hasAudio,
      sourceKind: session.sourceKind,
      scopedClipIds: session.scopedClipIds,
      sourceOffsetSec: session.sourceOffsetSec,
      sourceId: cachedOnServer ? session.sourceId : undefined,
      cachedOnServer,
      exportedClipIds: [],
    });
  } catch (err) {
    safeUnlink(session.partPath);
    safeUnlink(finalPath);
    chunkSessions.delete(uploadId);
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Uploaded file failed video track verification.',
    });
  }
});

app.delete('/api/upload-video/session/:uploadId', (req, res) => {
  const uploadId = String(req.params.uploadId || '').trim();
  if (!isValidVideoToken(uploadId)) {
    res.status(400).json({ error: 'Invalid upload session ID.' });
    return;
  }
  const session = chunkSessions.get(uploadId);
  if (session) {
    safeUnlink(session.partPath);
    chunkSessions.delete(uploadId);
  }
  res.json({ ok: true });
});

// Stream raw video binary directly to disk (avoids buffering huge MP4s in memory).
app.post('/api/upload-video', (req, res) => {
  ensureExportDir();

  const headerName = String(req.headers['x-file-name'] || 'source.mp4');
  let decodedName = 'source.mp4';
  try {
    decodedName = decodeURIComponent(headerName);
  } catch {
    decodedName = headerName;
  }

  const ext = getSafeVideoExtension(decodedName);
  if (!ext) {
    res.status(400).json({
      error: 'Unsupported video format. Please upload an MP4, MOV, WebM, MKV, or M4V file.',
    });
    return;
  }

  const contentLengthHeader = Number(req.headers['content-length'] || 0);
  if (contentLengthHeader > MAX_UPLOAD_BYTES) {
    res.status(413).json({
      code: 'PAYLOAD_TOO_LARGE',
      error: `Video exceeds the ${formatBytesCompact(MAX_UPLOAD_BYTES)} upload limit. Trim the clip window first.`,
      maxUploadBytes: MAX_UPLOAD_BYTES,
      proxySingleRequestLimitBytes: PROXY_SINGLE_REQUEST_LIMIT_BYTES,
      chunkedSupported: true,
    });
    return;
  }

  const token = crypto.randomUUID();
  const filePath = path.resolve(EXPORT_TMP_DIR, `${token}${ext}`);
  if (!filePath.startsWith(EXPORT_TMP_DIR + path.sep)) {
    res.status(400).json({ error: 'Invalid upload destination.' });
    return;
  }

  const writeStream = fs.createWriteStream(filePath);
  let bytesWritten = 0;
  let aborted = false;

  const fail = (status: number, message: string) => {
    if (aborted) return;
    aborted = true;
    writeStream.destroy();
    safeUnlink(filePath);
    if (!res.headersSent) {
      res.status(status).json({ error: message });
    }
  };

  req.on('data', (chunk: Buffer) => {
    if (aborted) return;
    bytesWritten += chunk.length;
    if (bytesWritten > MAX_UPLOAD_BYTES) {
      fail(413, `Video exceeds the ${formatBytesCompact(MAX_UPLOAD_BYTES)} upload limit. Trim the clip slightly and try again.`);
      req.destroy();
    }
  });

  req.on('error', () => fail(400, 'Upload interrupted before completion.'));
  req.on('aborted', () => fail(400, 'Upload aborted by client.'));
  writeStream.on('error', () => fail(500, 'Could not write uploaded video to temporary storage.'));

  writeStream.on('finish', async () => {
    if (aborted) return;
    if (bytesWritten === 0) {
      safeUnlink(filePath);
      res.status(400).json({ error: 'Uploaded video file was empty.' });
      return;
    }
    try {
      const info = await probeVideoFile(filePath);
      const sourceKind = normalizeSourceKind(req.headers['x-source-kind']);
      let scopedClipIds: string[] = [];
      const rawScoped = String(req.headers['x-scoped-clip-ids'] || '').trim();
      if (rawScoped) {
        scopedClipIds = sanitizeScopedClipIds(rawScoped.split(',').map((s) => s.trim()));
      }
      const sourceOffsetSec = normalizeSourceOffset(req.headers['x-source-offset-sec']);
      const rawSourceId = String(req.headers['x-source-id'] || '').trim();
      const sourceId = rawSourceId && isValidSourceId(rawSourceId) ? rawSourceId : undefined;
      const rawExpected = String(req.headers['x-expected-clip-ids'] || '').trim();
      const expectedClipIds = rawExpected
        ? sanitizeScopedClipIds(rawExpected.split(',').map((s) => s.trim()))
        : [];

      let activePath = filePath;
      let cachedOnServer = false;
      if (sourceKind === 'full' && sourceId) {
        const cachedEntry = registerCachedFullSource({
          sourceId,
          token,
          currentPath: filePath,
          ext,
          originalName: path.basename(decodedName).slice(0, 120),
          fileSize: bytesWritten,
          durationSec: info.durationSec,
          width: info.width,
          height: info.height,
          hasAudio: info.hasAudio,
          expectedClipIds,
        });
        activePath = cachedEntry.filePath;
        cachedOnServer = true;
      }

      uploadedVideos.set(token, {
        token,
        filePath: activePath,
        ext,
        originalName: path.basename(decodedName).slice(0, 120),
        durationSec: info.durationSec,
        width: info.width,
        height: info.height,
        hasAudio: info.hasAudio,
        sourceKind,
        scopedClipIds,
        sourceOffsetSec,
        sourceId: cachedOnServer ? sourceId : undefined,
        createdAt: Date.now(),
      });
      res.json({
        token,
        durationSec: info.durationSec,
        width: info.width,
        height: info.height,
        hasAudio: info.hasAudio,
        sourceKind,
        scopedClipIds,
        sourceOffsetSec,
        sourceId: cachedOnServer ? sourceId : undefined,
        cachedOnServer,
        exportedClipIds: [],
      });
    } catch (err) {
      safeUnlink(filePath);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not inspect the uploaded video file.',
      });
    }
  });

  req.pipe(writeStream);
});

app.delete('/api/upload-video/:token', (req, res) => {
  const token = String(req.params.token || '').trim();
  if (!isValidVideoToken(token)) {
    res.status(400).json({ error: 'Invalid video token.' });
    return;
  }
  const existing = uploadedVideos.get(token);
  if (existing) {
    if (!existing.filePath.startsWith(SOURCE_CACHE_DIR + path.sep)) {
      safeUnlink(existing.filePath);
    }
    uploadedVideos.delete(token);
  }
  res.json({ ok: true });
});

app.post('/api/export-mp4', async (req, res) => {
  let assPath = '';
  let hookCardAssPath = '';
  let pillAssPath = '';
  let hudAssPath = '';
  let cutBadgeAssPath = '';
  let outputPath = '';
  try {
    const body = req.body ?? {};
    const token = String(body.token || '').trim();
    const rawSourceId = typeof body.sourceId === 'string' ? body.sourceId.trim() : '';
    const validSourceId = rawSourceId && isValidSourceId(rawSourceId) ? rawSourceId : '';

    let stored: StoredVideo | undefined;
    let cacheEntry: CachedSourceEntry | null = null;

    if (token) {
      if (!isValidVideoToken(token)) {
        res.status(400).json({ error: 'Invalid uploaded video token.' });
        return;
      }
      stored = uploadedVideos.get(token);
    }

    if ((!stored || !fs.existsSync(stored.filePath)) && validSourceId) {
      cacheEntry = hydrateCachedSourceFromDisk(validSourceId);
      if (cacheEntry) {
        stored = uploadedVideos.get(cacheEntry.token);
      }
    } else if (stored?.sourceId) {
      cacheEntry = hydrateCachedSourceFromDisk(stored.sourceId);
    } else if (validSourceId) {
      cacheEntry = hydrateCachedSourceFromDisk(validSourceId);
    }

    const hasDiskSource = (() => {
      if (!stored || !stored.filePath || !fs.existsSync(stored.filePath)) return false;
      try {
        const st = fs.statSync(stored.filePath);
        return st.isFile() && st.size > 0;
      } catch {
        return false;
      }
    })();

    if (!stored || !hasDiskSource) {
      const missingSourceId = validSourceId || stored?.sourceId || '';
      if (missingSourceId) {
        deleteCachedSourceById(missingSourceId);
      }
      if (token) {
        uploadedVideos.delete(token);
      }
      if (!token && !validSourceId) {
        res.status(400).json({
          code: 'TOKEN_MISSING',
          error: 'Missing or invalid uploaded video token.',
        });
      } else if (missingSourceId) {
        res.status(404).json({
          code: 'SOURCE_CACHE_MISSING',
          sourceId: missingSourceId,
          error: `Cached sourceId "${missingSourceId}" is missing on server disk; re-upload required.`,
        });
      } else {
        res.status(404).json({
          code: 'TOKEN_MISSING',
          error: 'Uploaded video token expired or missing on server disk; re-upload required.',
        });
      }
      return;
    }

    if (cacheEntry) {
      cacheEntry.lastUsedAt = Date.now();
      const extraExpected = sanitizeScopedClipIds(body.expectedClipIds);
      for (const id of extraExpected) {
        cacheEntry.expectedClipIds.add(id);
      }
      persistCachedSourceMeta(cacheEntry);
    }

    const requestedClipId = typeof body.clipId === 'string' ? body.clipId.trim() : '';
    if (requestedClipId && !isValidClipId(requestedClipId)) {
      res.status(400).json({ error: 'Invalid clip ID format.' });
      return;
    }

    // Never allow a single-clip trimmed segment upload to be reused for a different clip ID
    if (
      requestedClipId &&
      stored.sourceKind === 'trimmed_clip' &&
      stored.scopedClipIds.length > 0 &&
      !stored.scopedClipIds.includes(requestedClipId)
    ) {
      res.status(422).json({
        code: 'CLIP_TOKEN_MISMATCH',
        error: 'This trimmed upload belongs to a different clip. Attach the full video or upload this clip’s own trimmed segment.',
      });
      return;
    }

    const strictBounds = Boolean(body.strictBounds) || stored.sourceKind !== 'full';
    const rawStartSec = Number(body.startSec);
    const rawEndSec = Number(body.endSec);

    const requestedMultiSegs =
      body.jumpCutsEnabled !== false && Array.isArray(body.segments) && body.segments.length >= 2
        ? sanitizeClipSubSegments(body.segments, {
            minBoundSec: 0,
            maxBoundSec: stored.durationSec > 0 ? stored.durationSec + 2 : undefined,
            maxSegments: MAX_JUMP_CUT_SEGMENTS,
            maxTotalSec: MAX_STITCHED_DURATION_SEC,
          })
        : [];
    const clampedMultiSegs = requestedMultiSegs
      .map((s) => ({
        startSec: Math.max(0, s.startSec),
        endSec: stored.durationSec > 0 ? Math.min(stored.durationSec, s.endSec) : s.endSec,
      }))
      .filter((s) => s.endSec - s.startSec >= 0.5);
    const isMultiSeg = clampedMultiSegs.length >= 2;

    if (isMultiSeg) {
      if (
        strictBounds &&
        stored.durationSec > 0 &&
        clampedMultiSegs.some((s) => !isWindowWithinDuration(s.startSec, s.endSec, stored.durationSec))
      ) {
        res.status(422).json({
          code: 'CLIP_OUT_OF_RANGE',
          error: 'One or more jump-cut segments fall outside the attached video segment. Attach the full video or upload a covering range.',
        });
        return;
      }
    } else if (
      strictBounds &&
      stored.durationSec > 0 &&
      !isWindowWithinDuration(rawStartSec, rawEndSec, stored.durationSec)
    ) {
      res.status(422).json({
        code: 'CLIP_OUT_OF_RANGE',
        error: 'The requested clip timestamps fall outside the attached video segment. Attach the full video or upload this clip’s segment.',
      });
      return;
    }

    const framingMode: FramingMode =
      body.framingMode === 'crop' ||
      body.framingMode === 'smart_track' ||
      body.framingMode === 'split_50_50' ||
      body.framingMode === 'blur'
        ? body.framingMode
        : 'blur';
    const splitLayout = sanitizeSplitLayout(body.splitLayout);
    const highlightColor: HighlightColorKey =
      body.highlightColor === 'copper' ||
      body.highlightColor === 'teal' ||
      body.highlightColor === 'tdr_editorial' ||
      body.highlightColor === 'yellow'
        ? body.highlightColor
        : 'yellow';
    const exportProfile: ExportProfile = body.exportProfile === 'draft' ? 'draft' : 'final';
    const audioPolish = Boolean(body.audioPolish);
    const smartKeywordsEnabled = body.smartKeywordsEnabled !== false;
    const autoZoomEnabled = Boolean(body.autoZoomEnabled);
    const safeMarginPx = Math.min(480, Math.max(120, Math.round(Number(body.safeMarginPx) || 280)));
    const wordsPerGroup = Math.min(5, Math.max(3, Math.round(Number(body.wordsPerGroup) || 4)));
    const title = String(body.title || 'clipforge_short').trim().slice(0, 120);
    const hookLine = String(body.hookLine || '').trim().slice(0, 220);
    const editedTranscript = String(body.editedTranscript || '').trim().slice(0, 10000);
    const pillHookText = String(body.pillHookText || '').trim().slice(0, 64);
    const splitHookBannerText = String(body.splitHookBannerText || '').trim().slice(0, 92);

    const win = isMultiSeg
      ? (() => {
          const outer = computeClipOuterBounds(clampedMultiSegs);
          return {
            startSec: outer.startSec,
            endSec: outer.endSec,
            durationSec: getStitchedDuration(clampedMultiSegs),
            adjusted: false,
            note: '',
          };
        })()
      : clampExportWindow(rawStartSec, rawEndSec, stored.durationSec);

    const rawFaceTrack = sanitizeFaceTrack(body.faceTrack, isMultiSeg ? MAX_STITCHED_DURATION_SEC : win.durationSec, 12);
    const faceTrack = isMultiSeg && rawFaceTrack.length > 0 && body.faceTrackIsStitched !== true
      ? buildStitchedFaceTrack(rawFaceTrack, Number(body.faceTrackBaseStartSec ?? win.startSec), clampedMultiSegs)
      : rawFaceTrack;
    const chartTrack = sanitizeChartTrack(body.chartTrack, isMultiSeg ? MAX_STITCHED_DURATION_SEC : win.durationSec, 12);
    const tradeHud = body.tradeHud ? sanitizeTradeHud(body.tradeHud) : null;
    const hasTradeHud = Boolean(tradeHud && tradeHud.enabled);

    const validWords: WordTimestamp[] = Array.isArray(body.words)
      ? body.words
          .map((w: Partial<WordTimestamp>) => ({
            word: String(w?.word || '').trim().slice(0, 64),
            startSec: Number(w?.startSec),
            endSec: Number(w?.endSec),
          }))
          .filter(
            (w: WordTimestamp) =>
              w.word.length > 0 && Number.isFinite(w.startSec) && Number.isFinite(w.endSec) && w.endSec >= w.startSec
          )
      : [];

    const normalizedWords = normalizeClipWords(validWords, 0, win.durationSec, editedTranscript);
    const captionsEnabled = body.captionsEnabled !== false;
    const highlightWords = body.highlightWords !== false;
    const pillCaptionsEnabled = body.pillCaptionsEnabled !== false;
    const hasCutBadge = Boolean(isMultiSeg && body.showCutBadge !== false);
    const isSplit = framingMode === 'split_50_50';

    const rawHookCard = body.hookCard ? sanitizeTopHookCard(body.hookCard) : null;
    const topHookCardEnabled = body.topHookCardEnabled !== false;
    const effectiveSplitBanner = getSplitHookBannerText({
      hookCard: rawHookCard || undefined,
      splitHookBannerText,
      hookLine,
      title,
    });

    const hasHookCard = isSplit
      ? Boolean(topHookCardEnabled && rawHookCard?.enabled !== false && effectiveSplitBanner)
      : Boolean(
          topHookCardEnabled &&
            rawHookCard &&
            rawHookCard.enabled !== false &&
            isHookCardContentNonEmpty(rawHookCard)
        );

    const hasPillOverlay = isSplit
      ? Boolean(pillCaptionsEnabled && (pillHookText.length > 0 || (captionsEnabled && normalizedWords.length > 0)))
      : Boolean(pillCaptionsEnabled && pillHookText.length > 0);

    // Avoid duplicate transcript captions when Split 50/50 already shows live synced transcript in the center pill.
    const hasCaption = isSplit
      ? Boolean(captionsEnabled && (!hasPillOverlay || pillHookText.length > 0) && (editedTranscript.length > 0 || normalizedWords.length > 0))
      : Boolean(captionsEnabled && (editedTranscript.length > 0 || normalizedWords.length > 0));

    const jobId = crypto.randomUUID();
    const assFilename = `${jobId}.ass`;
    const hookCardAssFilename = `${jobId}_hook.ass`;
    const pillAssFilename = `${jobId}_pill.ass`;
    const hudAssFilename = `${jobId}_hud.ass`;
    const cutBadgeAssFilename = `${jobId}_cut.ass`;
    assPath = path.resolve(EXPORT_TMP_DIR, assFilename);
    hookCardAssPath = path.resolve(EXPORT_TMP_DIR, hookCardAssFilename);
    pillAssPath = path.resolve(EXPORT_TMP_DIR, pillAssFilename);
    hudAssPath = path.resolve(EXPORT_TMP_DIR, hudAssFilename);
    cutBadgeAssPath = path.resolve(EXPORT_TMP_DIR, cutBadgeAssFilename);
    outputPath = path.resolve(EXPORT_TMP_DIR, `${jobId}.mp4`);

    if (
      !assPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !hookCardAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !pillAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !hudAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !cutBadgeAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !outputPath.startsWith(EXPORT_TMP_DIR + path.sep)
    ) {
      res.status(400).json({ error: 'Invalid export path.' });
      return;
    }

    if (hasHookCard) {
      const hookAssContent = isSplit
        ? buildSplitHookBannerAssOverlay(
            effectiveSplitBanner,
            win.durationSec,
            highlightColor,
            rawHookCard?.badge || 'dot_amber'
          )
        : buildHookCardAssOverlay(rawHookCard!, win.durationSec, framingMode, highlightColor);
      fs.writeFileSync(hookCardAssPath, hookAssContent, 'utf8');
    }

    if (hasPillOverlay) {
      const pillAssContent = buildPillCaptionAssOverlay({
        durationSec: win.durationSec,
        highlightKey: highlightColor,
        position: isSplit ? 'center' : 'lower',
        safeMarginPx,
        staticPillText: pillHookText,
        words: normalizedWords,
        wordsPerGroup,
        highlightWords,
        smartKeywords: smartKeywordsEnabled,
        badge: rawHookCard?.badge || 'dot_amber',
      });
      fs.writeFileSync(pillAssPath, pillAssContent, 'utf8');
    }

    if (hasTradeHud && tradeHud) {
      const hudAssContent = buildTradeHudAssOverlay(
        tradeHud,
        win.durationSec,
        highlightColor,
        framingMode,
        safeMarginPx
      );
      fs.writeFileSync(hudAssPath, hudAssContent, 'utf8');
    }

    if (hasCutBadge) {
      const cutAssContent = buildJumpCutBadgeAssOverlay(
        getSegmentCutPoints(clampedMultiSegs),
        win.durationSec,
        highlightColor
      );
      fs.writeFileSync(cutBadgeAssPath, cutAssContent, 'utf8');
    }

    if (hasCaption) {
      const clipForAss: ViralClip = {
        id: jobId,
        startSec: 0,
        endSec: win.durationSec,
        title,
        hookLine,
        viralityScore: 8,
        reason: '',
        editedTranscript,
        words: normalizedWords,
        speakerStyle: 'two_speaker',
      };

      const assContent = generateAssSubtitle(
        clipForAss,
        highlightColor,
        safeMarginPx,
        wordsPerGroup,
        undefined,
        highlightWords,
        smartKeywordsEnabled
      );
      fs.writeFileSync(assPath, assContent, 'utf8');
    }

    const hw = await detectFastVideoEncoder();
    const chosenPreset = exportProfile === 'draft' ? 'ultrafast' : 'superfast';

    const ff = await enqueueFfmpegRender(async (): Promise<{
      code: number;
      stdout: string;
      stderr: string;
      missingSource?: boolean;
    }> => {
      // Re-verify cached/uploaded source file on disk immediately before invoking FFmpeg.
      let diskReady = false;
      try {
        if (stored && stored.filePath && fs.existsSync(stored.filePath)) {
          const st = fs.statSync(stored.filePath);
          diskReady = st.isFile() && st.size > 0;
        }
      } catch {
        diskReady = false;
      }
      if (!diskReady) {
        const missingId = validSourceId || stored?.sourceId || '';
        return {
          code: -404,
          stdout: '',
          stderr: missingId
            ? `Cached sourceId "${missingId}" is missing on server disk before FFmpeg render; re-upload required.`
            : 'Uploaded video file is missing on server disk before FFmpeg render; re-upload required.',
          missingSource: true,
        };
      }

      // Single-pass render: fast multi-input -ss seeking for jump-cuts or direct -ss seek for single-range.
      const primaryArgs = buildFfmpegExportArgs({
        inputPath: stored.filePath,
        outputPath,
        assFilename,
        hookCardAssFilename,
        hasHookCard,
        pillAssFilename,
        hasPillOverlay,
        hudAssFilename,
        hasTradeHud,
        cutBadgeAssFilename,
        hasCutBadge,
        segments: isMultiSeg ? clampedMultiSegs : undefined,
        splitLayout,
        faceTrack,
        chartTrack,
        autoZoomEnabled,
        highlightColor,
        exportProfile,
        audioPolish,
        sourceWidth: stored.width,
        sourceHeight: stored.height,
        startSec: win.startSec,
        durationSec: win.durationSec,
        framingMode,
        hasAudio: stored.hasAudio,
        hasCaption,
        preset: chosenPreset,
        videoEncoder: hw.encoder,
        vaapiDevice: hw.vaapiDevice,
      });

      let result = await runProcess('ffmpeg', primaryArgs, { cwd: EXPORT_TMP_DIR, timeoutMs: 180000 });
      // Transparently fall back to CPU libx264 if a probed hardware encoder fails on this stream
      if (result.code !== 0 && hw.encoder !== 'libx264') {
        const fallbackArgs = buildFfmpegExportArgs({
          inputPath: stored.filePath,
          outputPath,
          assFilename,
          hookCardAssFilename,
          hasHookCard,
          pillAssFilename,
          hasPillOverlay,
          hudAssFilename,
          hasTradeHud,
          cutBadgeAssFilename,
          hasCutBadge,
          segments: isMultiSeg ? clampedMultiSegs : undefined,
          splitLayout,
          faceTrack,
          chartTrack,
          autoZoomEnabled,
          highlightColor,
          exportProfile,
          audioPolish,
          sourceWidth: stored.width,
          sourceHeight: stored.height,
          startSec: win.startSec,
          durationSec: win.durationSec,
          framingMode,
          hasAudio: stored.hasAudio,
          hasCaption,
          preset: chosenPreset,
          videoEncoder: 'libx264',
        });
        result = await runProcess('ffmpeg', fallbackArgs, { cwd: EXPORT_TMP_DIR, timeoutMs: 180000 });
      }
      return result;
    });

    // Immediately release intermediate temp files as soon as FFmpeg exits (or disk check fails)
    safeUnlink(assPath);
    safeUnlink(hookCardAssPath);
    safeUnlink(pillAssPath);
    safeUnlink(hudAssPath);
    safeUnlink(cutBadgeAssPath);

    if (ff.missingSource) {
      safeUnlink(outputPath);
      const missingId = validSourceId || stored?.sourceId || '';
      if (missingId) {
        deleteCachedSourceById(missingId);
      }
      if (token) {
        uploadedVideos.delete(token);
      }
      res.status(404).json({
        code: 'SOURCE_CACHE_MISSING',
        ...(missingId ? { sourceId: missingId } : {}),
        error: ff.stderr,
      });
      return;
    }

    if (ff.code !== 0 || !fs.existsSync(outputPath)) {
      const stderrTail = extractFfmpegStderrSummary(ff.stderr);
      console.error('ffmpeg export failed (code=' + ff.code + '):', ff.stderr);
      safeUnlink(outputPath);
      res.status(500).json({
        code: 'FFMPEG_FAILED',
        exitCode: ff.code,
        stderr: stderrTail,
        error: `FFmpeg exited with code ${ff.code}${stderrTail ? `: ${stderrTail}` : ' (no output MP4 produced)'}`,
      });
      return;
    }

    const stat = fs.statSync(outputPath);
    if (stat.size === 0) {
      safeUnlink(outputPath);
      res.status(500).json({ error: 'Rendered video file was empty. Check the source MP4 and retry.' });
      return;
    }

    // Touch TTL so repeated exports on the same uploaded source remain available
    const nowMs = Date.now();
    stored.createdAt = nowMs;
    if (cacheEntry) {
      cacheEntry.lastUsedAt = nowMs;
    }

    const projectedExported = new Set(cacheEntry ? cacheEntry.exportedClipIds : []);
    if (cacheEntry && requestedClipId) {
      projectedExported.add(requestedClipId);
    }
    const willAutoDelete = Boolean(
      cacheEntry &&
        cacheEntry.expectedClipIds.size > 0 &&
        Array.from(cacheEntry.expectedClipIds).every((id) => projectedExported.has(id))
    );

    const downloadName = `${sanitizeDownloadFilename(title)}${exportProfile === 'draft' ? '_720p_draft.mp4' : '_9x16.mp4'}`;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${downloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Disposition, X-Export-Start, X-Export-End, X-Source-Id, X-Source-Cached, X-Source-Auto-Deleted, X-Source-Exported-Count'
    );
    res.setHeader('X-Export-Start', String(win.startSec));
    res.setHeader('X-Export-End', String(win.endSec));
    res.setHeader('X-Source-Cached', cacheEntry ? 'true' : 'false');
    res.setHeader('X-Source-Auto-Deleted', willAutoDelete ? 'true' : 'false');
    if (cacheEntry) {
      res.setHeader('X-Source-Id', cacheEntry.sourceId);
      res.setHeader('X-Source-Exported-Count', String(projectedExported.size));
    }

    const readStream = fs.createReadStream(outputPath);
    let cleanedUp = false;
    const cleanup = (completedCleanly: boolean) => {
      if (cleanedUp) return;
      cleanedUp = true;
      safeUnlink(assPath);
      safeUnlink(hookCardAssPath);
      safeUnlink(pillAssPath);
      safeUnlink(hudAssPath);
      safeUnlink(cutBadgeAssPath);
      safeUnlink(outputPath);

      if (completedCleanly && cacheEntry && requestedClipId) {
        cacheEntry.exportedClipIds.add(requestedClipId);
        cacheEntry.lastUsedAt = Date.now();
        const allDone =
          cacheEntry.expectedClipIds.size > 0 &&
          Array.from(cacheEntry.expectedClipIds).every((id) => cacheEntry!.exportedClipIds.has(id));
        if (allDone) {
          deleteCachedSourceById(cacheEntry.sourceId);
        } else {
          persistCachedSourceMeta(cacheEntry);
        }
      }
    };

    // Wait on the RESPONSE lifecycle (never req.on('close'), which fires early on POST body completion in Node 18+)
    res.on('finish', () => cleanup(true));
    res.on('close', () => {
      readStream.destroy();
      cleanup(false);
    });
    readStream.on('error', () => {
      cleanup(false);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed while streaming exported video.' });
      } else {
        res.end();
      }
    });
    readStream.pipe(res);
  } catch (err) {
    safeUnlink(assPath);
    safeUnlink(hookCardAssPath);
    safeUnlink(pillAssPath);
    safeUnlink(hudAssPath);
    safeUnlink(cutBadgeAssPath);
    safeUnlink(outputPath);
    console.error('export-mp4 error:', err);
    if (!res.headersSent) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to render 9:16 MP4 clip.',
      });
    }
  }
});

async function checkYouTubeWatchBlocked(videoId: string): Promise<string> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  try {
    const resp = await fetch(watchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      return `YouTube blocked direct cloud download for this clip (HTTP ${resp.status}).`;
    }
    const html = await resp.text();
    if (/"status":"LOGIN_REQUIRED"/.test(html) || /not a bot|captcha/i.test(html)) {
      return 'YouTube blocked direct cloud download with a bot verification check.';
    }
    return 'Direct cloud download is blocked for this YouTube video on this server.';
  } catch {
    return 'Direct cloud download could not reach YouTube from this server.';
  }
}

app.post('/api/export-youtube-clip', async (req, res) => {
  const jobId = crypto.randomUUID();
  let downloadedPath = '';
  const segmentTempPaths: string[] = [];
  let assPath = '';
  let hookCardAssPath = '';
  let pillAssPath = '';
  let hudAssPath = '';
  let cutBadgeAssPath = '';
  let outputPath = '';

  const cleanupJobFiles = () => {
    if (downloadedPath) safeUnlink(downloadedPath);
    for (const segPath of segmentTempPaths) {
      if (segPath) safeUnlink(segPath);
    }
    if (assPath) safeUnlink(assPath);
    if (hookCardAssPath) safeUnlink(hookCardAssPath);
    if (pillAssPath) safeUnlink(pillAssPath);
    if (hudAssPath) safeUnlink(hudAssPath);
    if (cutBadgeAssPath) safeUnlink(cutBadgeAssPath);
    if (outputPath) safeUnlink(outputPath);
  };

  try {
    ensureExportDir();
    const body = req.body ?? {};
    const rawCandidate = String(body.videoId || body.url || '').trim();
    const videoId = extractVideoId(rawCandidate);

    if (!videoId || !isValidYouTubeVideoId(videoId)) {
      res.status(400).json({
        code: 'INVALID_YOUTUBE_URL',
        error: 'A valid YouTube video URL or 11-character ID is required for direct clip export.',
      });
      return;
    }

    const framingMode: FramingMode =
      body.framingMode === 'crop' ||
      body.framingMode === 'smart_track' ||
      body.framingMode === 'split_50_50' ||
      body.framingMode === 'blur'
        ? body.framingMode
        : 'blur';
    const splitLayout = sanitizeSplitLayout(body.splitLayout);
    const highlightColor: HighlightColorKey =
      body.highlightColor === 'copper' ||
      body.highlightColor === 'teal' ||
      body.highlightColor === 'tdr_editorial' ||
      body.highlightColor === 'yellow'
        ? body.highlightColor
        : 'yellow';
    const exportProfile: ExportProfile = body.exportProfile === 'draft' ? 'draft' : 'final';
    const audioPolish = Boolean(body.audioPolish);
    const smartKeywordsEnabled = body.smartKeywordsEnabled !== false;
    const autoZoomEnabled = Boolean(body.autoZoomEnabled);
    const tradeHud = body.tradeHud ? sanitizeTradeHud(body.tradeHud) : null;
    const hasTradeHud = Boolean(tradeHud && tradeHud.enabled);
    const safeMarginPx = Math.min(480, Math.max(120, Math.round(Number(body.safeMarginPx) || 280)));
    const wordsPerGroup = Math.min(5, Math.max(3, Math.round(Number(body.wordsPerGroup) || 4)));
    const title = String(body.title || 'clipforge_short').trim().slice(0, 120);
    const hookLine = String(body.hookLine || '').trim().slice(0, 220);
    const editedTranscript = String(body.editedTranscript || '').trim().slice(0, 10000);
    const pillHookText = String(body.pillHookText || '').trim().slice(0, 64);
    const splitHookBannerText = String(body.splitHookBannerText || '').trim().slice(0, 92);
    const captionsEnabled = body.captionsEnabled !== false;
    const highlightWords = body.highlightWords !== false;
    const pillCaptionsEnabled = body.pillCaptionsEnabled !== false;
    const isSplit = framingMode === 'split_50_50';

    const rawMultiSegs =
      body.jumpCutsEnabled !== false && Array.isArray(body.segments)
        ? sanitizeClipSubSegments(body.segments, {
            minBoundSec: 0,
            maxSegments: MAX_JUMP_CUT_SEGMENTS,
            maxTotalSec: MAX_STITCHED_DURATION_SEC,
          })
        : [];
    const isMultiSeg = rawMultiSegs.length >= 2;
    const hasCutBadge = Boolean(isMultiSeg && body.showCutBadge !== false);

    const win = isMultiSeg
      ? (() => {
          const outer = computeClipOuterBounds(rawMultiSegs);
          return {
            startSec: outer.startSec,
            endSec: outer.endSec,
            durationSec: getStitchedDuration(rawMultiSegs),
            adjusted: false,
            note: '',
          };
        })()
      : clampExportWindow(Number(body.startSec), Number(body.endSec), 0);
    const canonicalWatchUrl = `https://www.youtube.com/watch?v=${videoId}`;

    // Attempt server-side section fetch if extractor binary is installed in runtime.
    let extractorAvailable = false;
    try {
      const probe = await runProcess('yt-dlp', ['--version'], { timeoutMs: 3000 });
      extractorAvailable = probe.code === 0;
    } catch {
      extractorAvailable = false;
    }

    if (!extractorAvailable) {
      const reason = await checkYouTubeWatchBlocked(videoId);
      res.status(422).json({
        code: 'YOUTUBE_BLOCKED',
        error: `${reason} Download the synced .ASS or .SRT captions instantly, or attach an MP4 to burn the 9:16 clip with audio and captions.`,
        videoId,
        hasCaptionFallback: true,
      });
      return;
    }

    let primaryInfo = { width: 1280, height: 720, durationSec: win.durationSec, hasAudio: true };
    let effectiveDur = win.durationSec;
    let exportSegs: Array<{ startSec: number; endSec: number }> | undefined;
    let segInputPaths: string[] | undefined;

    if (isMultiSeg) {
      const localSegSpecs: Array<{ startSec: number; endSec: number }> = [];
      let totalProbedDur = 0;
      let sharedHasAudio = true;

      for (let i = 0; i < rawMultiSegs.length; i++) {
        const seg = rawMultiSegs[i];
        const segTemplate = path.resolve(EXPORT_TMP_DIR, `${jobId}_seg_${i}.%(ext)s`);
        if (!segTemplate.startsWith(EXPORT_TMP_DIR + path.sep)) {
          cleanupJobFiles();
          res.status(400).json({ error: 'Invalid export destination.' });
          return;
        }
        const dl = await runProcess(
          'yt-dlp',
          [
            '--no-playlist',
            '--no-warnings',
            '--max-filesize',
            '2048M',
            '--format',
            'bestvideo[ext=mp4][height<=1080]+bestaudio[ext=m4a]/best[ext=mp4]/best',
            '--merge-output-format',
            'mp4',
            '--download-sections',
            `*${seg.startSec.toFixed(2)}-${seg.endSec.toFixed(2)}`,
            '-o',
            segTemplate,
            canonicalWatchUrl,
          ],
          { cwd: EXPORT_TMP_DIR, timeoutMs: 90000 }
        );

        const match = fs
          .readdirSync(EXPORT_TMP_DIR)
          .find((name) => name.startsWith(`${jobId}_seg_${i}.`));
        const segPath = match ? path.resolve(EXPORT_TMP_DIR, match) : '';
        if (segPath) segmentTempPaths.push(segPath);

        if (dl.code !== 0 || !segPath || !fs.existsSync(segPath)) {
          cleanupJobFiles();
          const reason = await checkYouTubeWatchBlocked(videoId);
          res.status(422).json({
            code: 'YOUTUBE_BLOCKED',
            error: `${reason} Download the synced .ASS or .SRT captions instantly, or attach an MP4 to burn the 9:16 clip with audio and captions.`,
            videoId,
            hasCaptionFallback: true,
          });
          return;
        }

        const segInfo = await probeVideoFile(segPath);
        if (i === 0) {
          primaryInfo = segInfo;
        }
        sharedHasAudio = sharedHasAudio && segInfo.hasAudio;
        const plannedDur = Math.max(0.5, seg.endSec - seg.startSec);
        const segDur = Math.max(0.5, segInfo.durationSec > 0 ? Math.min(segInfo.durationSec, plannedDur) : plannedDur);
        localSegSpecs.push({ startSec: 0, endSec: Number(segDur.toFixed(2)) });
        totalProbedDur += segDur;
      }

      primaryInfo.hasAudio = sharedHasAudio;
      effectiveDur = Math.max(0.5, Number(totalProbedDur.toFixed(2)));
      exportSegs = localSegSpecs;
      segInputPaths = [...segmentTempPaths];
    } else {
      const sectionEnd = win.endSec.toFixed(2);
      const sectionStart = win.startSec.toFixed(2);
      const outTemplate = path.resolve(EXPORT_TMP_DIR, `${jobId}_src.%(ext)s`);
      if (!outTemplate.startsWith(EXPORT_TMP_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid export destination.' });
        return;
      }

      const dl = await runProcess(
        'yt-dlp',
        [
          '--no-playlist',
          '--no-warnings',
          '--max-filesize',
          '2048M',
          '--format',
          'bestvideo[ext=mp4][height<=1080]+bestaudio[ext=m4a]/best[ext=mp4]/best',
          '--merge-output-format',
          'mp4',
          '--download-sections',
          `*${sectionStart}-${sectionEnd}`,
          '-o',
          outTemplate,
          canonicalWatchUrl,
        ],
        { cwd: EXPORT_TMP_DIR, timeoutMs: 90000 }
      );

      const candidateMatch = fs
        .readdirSync(EXPORT_TMP_DIR)
        .find((name) => name.startsWith(`${jobId}_src.`));
      if (candidateMatch) {
        downloadedPath = path.resolve(EXPORT_TMP_DIR, candidateMatch);
      }

      if (dl.code !== 0 || !downloadedPath || !fs.existsSync(downloadedPath)) {
        cleanupJobFiles();
        const reason = await checkYouTubeWatchBlocked(videoId);
        res.status(422).json({
          code: 'YOUTUBE_BLOCKED',
          error: `${reason} Download the synced .ASS or .SRT captions instantly, or attach an MP4 to burn the 9:16 clip with audio and captions.`,
          videoId,
          hasCaptionFallback: true,
        });
        return;
      }

      primaryInfo = await probeVideoFile(downloadedPath);
      effectiveDur = Math.max(
        0.5,
        primaryInfo.durationSec > 0 ? Math.min(primaryInfo.durationSec, win.durationSec) : win.durationSec
      );
    }

    const validWords: WordTimestamp[] = Array.isArray(body.words)
      ? body.words
          .map((w: Partial<WordTimestamp>) => ({
            word: String(w?.word || '').trim().slice(0, 64),
            startSec: Number(w?.startSec),
            endSec: Number(w?.endSec),
          }))
          .filter(
            (w: WordTimestamp) =>
              w.word.length > 0 && Number.isFinite(w.startSec) && Number.isFinite(w.endSec) && w.endSec >= w.startSec
          )
      : [];

    const normalizedWords = normalizeClipWords(validWords, 0, effectiveDur, editedTranscript);
    const rawHookCard = body.hookCard ? sanitizeTopHookCard(body.hookCard) : null;
    const topHookCardEnabled = body.topHookCardEnabled !== false;
    const effectiveSplitBanner = getSplitHookBannerText({
      hookCard: rawHookCard || undefined,
      splitHookBannerText,
      hookLine,
      title,
    });
    const hasHookCard = isSplit
      ? Boolean(topHookCardEnabled && rawHookCard?.enabled !== false && effectiveSplitBanner)
      : Boolean(
          topHookCardEnabled &&
            rawHookCard &&
            rawHookCard.enabled !== false &&
            isHookCardContentNonEmpty(rawHookCard)
        );
    const hasPillOverlay = isSplit
      ? Boolean(pillCaptionsEnabled && (pillHookText.length > 0 || (captionsEnabled && normalizedWords.length > 0)))
      : Boolean(pillCaptionsEnabled && pillHookText.length > 0);
    const hasCaption = isSplit
      ? Boolean(captionsEnabled && (!hasPillOverlay || pillHookText.length > 0) && (editedTranscript.length > 0 || normalizedWords.length > 0))
      : Boolean(captionsEnabled && (editedTranscript.length > 0 || normalizedWords.length > 0));

    const assFilename = `${jobId}.ass`;
    const hookCardAssFilename = `${jobId}_hook.ass`;
    const pillAssFilename = `${jobId}_pill.ass`;
    const hudAssFilename = `${jobId}_hud.ass`;
    const cutBadgeAssFilename = `${jobId}_cut.ass`;
    assPath = path.resolve(EXPORT_TMP_DIR, assFilename);
    hookCardAssPath = path.resolve(EXPORT_TMP_DIR, hookCardAssFilename);
    pillAssPath = path.resolve(EXPORT_TMP_DIR, pillAssFilename);
    hudAssPath = path.resolve(EXPORT_TMP_DIR, hudAssFilename);
    cutBadgeAssPath = path.resolve(EXPORT_TMP_DIR, cutBadgeAssFilename);
    outputPath = path.resolve(EXPORT_TMP_DIR, `${jobId}.mp4`);

    if (
      !assPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !hookCardAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !pillAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !hudAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !cutBadgeAssPath.startsWith(EXPORT_TMP_DIR + path.sep) ||
      !outputPath.startsWith(EXPORT_TMP_DIR + path.sep)
    ) {
      cleanupJobFiles();
      res.status(400).json({ error: 'Invalid export path.' });
      return;
    }

    if (hasHookCard) {
      const hookAssContent = isSplit
        ? buildSplitHookBannerAssOverlay(
            effectiveSplitBanner,
            effectiveDur,
            highlightColor,
            rawHookCard?.badge || 'dot_amber'
          )
        : buildHookCardAssOverlay(rawHookCard!, effectiveDur, framingMode, highlightColor);
      fs.writeFileSync(hookCardAssPath, hookAssContent, 'utf8');
    }

    if (hasPillOverlay) {
      const pillAssContent = buildPillCaptionAssOverlay({
        durationSec: effectiveDur,
        highlightKey: highlightColor,
        position: isSplit ? 'center' : 'lower',
        safeMarginPx,
        staticPillText: pillHookText,
        words: normalizedWords,
        wordsPerGroup,
        highlightWords,
        smartKeywords: smartKeywordsEnabled,
        badge: rawHookCard?.badge || 'dot_amber',
      });
      fs.writeFileSync(pillAssPath, pillAssContent, 'utf8');
    }

    if (hasTradeHud && tradeHud) {
      const hudAssContent = buildTradeHudAssOverlay(
        tradeHud,
        effectiveDur,
        highlightColor,
        framingMode,
        safeMarginPx
      );
      fs.writeFileSync(hudAssPath, hudAssContent, 'utf8');
    }

    if (hasCutBadge && exportSegs && exportSegs.length >= 2) {
      const cutAssContent = buildJumpCutBadgeAssOverlay(
        getSegmentCutPoints(exportSegs),
        effectiveDur,
        highlightColor
      );
      fs.writeFileSync(cutBadgeAssPath, cutAssContent, 'utf8');
    }

    if (hasCaption) {
      const clipForAss: ViralClip = {
        id: jobId,
        startSec: 0,
        endSec: effectiveDur,
        title,
        hookLine,
        viralityScore: 8,
        reason: '',
        editedTranscript,
        words: normalizedWords,
        speakerStyle: 'two_speaker',
      };
      const assContent = generateAssSubtitle(
        clipForAss,
        highlightColor,
        safeMarginPx,
        wordsPerGroup,
        undefined,
        highlightWords,
        smartKeywordsEnabled
      );
      fs.writeFileSync(assPath, assContent, 'utf8');
    }

    const hw = await detectFastVideoEncoder();
    const rawFaceTrack = sanitizeFaceTrack(body.faceTrack, isMultiSeg ? MAX_STITCHED_DURATION_SEC : effectiveDur, 12);
    const faceTrack = isMultiSeg && rawFaceTrack.length > 0 && body.faceTrackIsStitched !== true
      ? buildStitchedFaceTrack(rawFaceTrack, Number(body.faceTrackBaseStartSec ?? win.startSec), rawMultiSegs)
      : rawFaceTrack;
    const chartTrack = sanitizeChartTrack(body.chartTrack, isMultiSeg ? MAX_STITCHED_DURATION_SEC : effectiveDur, 12);

    const primaryInputPath = isMultiSeg && segInputPaths ? segInputPaths[0] : downloadedPath;
    const chosenPreset = exportProfile === 'draft' ? 'ultrafast' : 'superfast';

    const args = buildFfmpegExportArgs({
      inputPath: primaryInputPath,
      outputPath,
      assFilename,
      hookCardAssFilename,
      hasHookCard,
      pillAssFilename,
      hasPillOverlay,
      hudAssFilename,
      hasTradeHud,
      cutBadgeAssFilename,
      hasCutBadge,
      segments: exportSegs,
      segmentInputPaths: segInputPaths,
      splitLayout,
      faceTrack,
      chartTrack,
      autoZoomEnabled,
      highlightColor,
      exportProfile,
      audioPolish,
      sourceWidth: primaryInfo.width,
      sourceHeight: primaryInfo.height,
      startSec: 0,
      durationSec: effectiveDur,
      framingMode,
      hasAudio: primaryInfo.hasAudio,
      hasCaption,
      preset: chosenPreset,
      videoEncoder: hw.encoder,
      vaapiDevice: hw.vaapiDevice,
    });

    const ff = await enqueueFfmpegRender(async () => {
      let result = await runProcess('ffmpeg', args, { cwd: EXPORT_TMP_DIR, timeoutMs: 180000 });
      if (result.code !== 0 && hw.encoder !== 'libx264') {
        const fallbackArgs = buildFfmpegExportArgs({
          inputPath: primaryInputPath,
          outputPath,
          assFilename,
          hookCardAssFilename,
          hasHookCard,
          pillAssFilename,
          hasPillOverlay,
          hudAssFilename,
          hasTradeHud,
          cutBadgeAssFilename,
          hasCutBadge,
          segments: exportSegs,
          segmentInputPaths: segInputPaths,
          splitLayout,
          faceTrack,
          chartTrack,
          autoZoomEnabled,
          highlightColor,
          exportProfile,
          audioPolish,
          sourceWidth: primaryInfo.width,
          sourceHeight: primaryInfo.height,
          startSec: 0,
          durationSec: effectiveDur,
          framingMode,
          hasAudio: primaryInfo.hasAudio,
          hasCaption,
          preset: chosenPreset,
          videoEncoder: 'libx264',
        });
        result = await runProcess('ffmpeg', fallbackArgs, { cwd: EXPORT_TMP_DIR, timeoutMs: 180000 });
      }
      return result;
    });

    // Immediately release downloaded source(s) and ASS intermediates once FFmpeg exits
    if (downloadedPath) safeUnlink(downloadedPath);
    for (const segPath of segmentTempPaths) {
      if (segPath) safeUnlink(segPath);
    }
    safeUnlink(assPath);
    safeUnlink(hookCardAssPath);
    safeUnlink(pillAssPath);
    safeUnlink(hudAssPath);
    safeUnlink(cutBadgeAssPath);

    if (ff.code !== 0 || !fs.existsSync(outputPath)) {
      const stderrTail = extractFfmpegStderrSummary(ff.stderr);
      console.error('ffmpeg youtube export failed (code=' + ff.code + '):', ff.stderr);
      cleanupJobFiles();
      res.status(500).json({
        code: 'FFMPEG_FAILED',
        exitCode: ff.code,
        stderr: stderrTail,
        error: `FFmpeg exited with code ${ff.code}${stderrTail ? `: ${stderrTail}` : ' on the fetched clip'}`,
      });
      return;
    }

    const stat = fs.statSync(outputPath);
    if (stat.size === 0) {
      cleanupJobFiles();
      res.status(500).json({ error: 'Rendered video file was empty.' });
      return;
    }

    const downloadName = `${sanitizeDownloadFilename(title)}${exportProfile === 'draft' ? '_720p_draft.mp4' : '_9x16.mp4'}`;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${downloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Start, X-Export-End');
    res.setHeader('X-Export-Start', String(win.startSec));
    res.setHeader('X-Export-End', String(win.endSec));

    const readStream = fs.createReadStream(outputPath);
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      cleanupJobFiles();
    };
    res.on('finish', cleanup);
    res.on('close', () => {
      readStream.destroy();
      cleanup();
    });
    readStream.on('error', () => {
      cleanup();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed while streaming exported video.' });
      } else {
        res.end();
      }
    });
    readStream.pipe(res);
  } catch (err) {
    cleanupJobFiles();
    console.error('export-youtube-clip error:', err);
    if (!res.headersSent) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to export YouTube clip.',
      });
    }
  }
});

const port = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`ClipForge server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
