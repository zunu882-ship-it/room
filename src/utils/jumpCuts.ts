import type {
  ClipSubSegment,
  FaceTrackPoint,
  ReelCategory,
  TranscriptSegment,
  ViralClip,
  WordTimestamp,
} from '../types.ts';
import { alignWordsToDuration } from './subtitles.ts';

export const MAX_JUMP_CUT_SEGMENTS = 8;
export const MIN_SUB_SEGMENT_SEC = 0.5;
export const MAX_STITCHED_DURATION_SEC = 180;

export interface ReelCategoryMeta {
  key: ReelCategory;
  label: string;
  shortLabel: string;
  description: string;
  hex: string;
  badgeClass: string;
  activeFilterClass: string;
}

export const REEL_CATEGORY_ORDER: ReelCategory[] = [
  'trade_execution',
  'psychology_mindset',
  'trade_breakdown',
  'best_moments',
];

export const REEL_CATEGORIES: Record<ReelCategory, ReelCategoryMeta> = {
  trade_execution: {
    key: 'trade_execution',
    label: 'Trade Execution',
    shortLabel: 'Execution',
    description: 'Entry, mid punchline, and TP/SL outcome',
    hex: '#10B981',
    badgeClass: 'border-[#10B981]/40 bg-[#10B981]/12 text-[#6EE7B7]',
    activeFilterClass: 'border-[#10B981]/70 bg-[#10B981]/15 text-[#6EE7B7]',
  },
  psychology_mindset: {
    key: 'psychology_mindset',
    label: 'Psychology & Mindset',
    shortLabel: 'Psychology',
    description: 'Risk, discipline, drawdown, emotional control',
    hex: '#A78BFA',
    badgeClass: 'border-[#A78BFA]/40 bg-[#A78BFA]/12 text-[#C4B5FD]',
    activeFilterClass: 'border-[#A78BFA]/70 bg-[#A78BFA]/15 text-[#C4B5FD]',
  },
  trade_breakdown: {
    key: 'trade_breakdown',
    label: 'Trade Breakdown',
    shortLabel: 'Breakdown',
    description: 'Setup, structure, invalidation, and R:R logic',
    hex: '#38BDF8',
    badgeClass: 'border-[#38BDF8]/40 bg-[#38BDF8]/12 text-[#7DD3FC]',
    activeFilterClass: 'border-[#38BDF8]/70 bg-[#38BDF8]/15 text-[#7DD3FC]',
  },
  best_moments: {
    key: 'best_moments',
    label: 'Best Moments',
    shortLabel: 'Highlights',
    description: 'Reactions, comebacks, and viral hooks',
    hex: '#FACC15',
    badgeClass: 'border-[#FACC15]/40 bg-[#FACC15]/12 text-[#FDE047]',
    activeFilterClass: 'border-[#FACC15]/70 bg-[#FACC15]/15 text-[#FDE047]',
  },
};

export function sanitizeReelCategory(
  raw: unknown,
  fallback: ReelCategory = 'best_moments'
): ReelCategory {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s/-]+/g, '_');
  if (s === 'trade_execution' || s === 'execution' || s.includes('execut') || s.includes('entry')) {
    return 'trade_execution';
  }
  if (
    s === 'psychology_mindset' ||
    s === 'psychology' ||
    s === 'mindset' ||
    s.includes('psych') ||
    s.includes('disciplin') ||
    s.includes('drawdown')
  ) {
    return 'psychology_mindset';
  }
  if (
    s === 'trade_breakdown' ||
    s === 'breakdown' ||
    s === 'explanation' ||
    s.includes('breakdown') ||
    s.includes('explain') ||
    s.includes('setup')
  ) {
    return 'trade_breakdown';
  }
  if (
    s === 'best_moments' ||
    s === 'highlights' ||
    s === 'highlight' ||
    s.includes('moment') ||
    s.includes('viral') ||
    s.includes('hook')
  ) {
    return 'best_moments';
  }
  return fallback;
}

export function inferCategoryFromClip(
  clip: Pick<ViralClip, 'category' | 'title' | 'hookLine' | 'reason' | 'editedTranscript'>
): ReelCategory {
  if (clip.category && REEL_CATEGORIES[clip.category]) {
    return clip.category;
  }
  const titleText = `${clip.title}`.toLowerCase();
  const bodyText = `${clip.hookLine} ${clip.reason} ${clip.editedTranscript}`.toLowerCase();

  const score = (re: RegExp): number =>
    (titleText.match(re)?.length ?? 0) * 3 + (bodyText.match(re)?.length ?? 0);

  const scores: Array<[ReelCategory, number]> = [
    [
      'trade_execution',
      score(/\b(tp|sl|stop\s*loss|take\s*profit|target\s*hit|executed|filled|buy\s+now|sell\s+now|profit\s+booked|book\s+karo|tp\s*hit|sl\s*hit|entry\s+triggered|entry\s+to\s+tp)\b/g),
    ],
    [
      'psychology_mindset',
      score(/\b(mindset|discipline|psycholog\w*|emotion\w*|revenge|fomo|greed|fear|drawdown|patience|overtrad\w*|tilt|risk\s+manag\w*)\b/g),
    ],
    [
      'trade_breakdown',
      score(/\b(breakdown|structure|liquidity|invalidation|r:r|risk[\s-]*reward|fvg|bos|choch|order\s*block|support|resistance|timeframe|setup|logic|confirmation)\b/g),
    ],
  ];

  // Fallback bonus for standalone "entry" only if no stronger category matched
  const standaloneEntry = score(/\bentry\b/g);
  scores[0][1] += standaloneEntry * 0.5;

  scores.sort((a, b) => b[1] - a[1]);
  if (scores[0][1] >= 1) {
    return scores[0][0];
  }
  return 'best_moments';
}

export function getReelCategoryMeta(
  category: ReelCategory | undefined
): ReelCategoryMeta {
  return REEL_CATEGORIES[category && REEL_CATEGORIES[category] ? category : 'best_moments'];
}

function cleanLabel(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
}

/**
 * Validates and bounds ordered sub-segments (preserving user order so reordering works cleanly).
 * Clamps each segment to at least MIN_SUB_SEGMENT_SEC and caps total stitched output at maxTotalSec.
 */
export function sanitizeClipSubSegments(
  raw: unknown,
  opts?: {
    minBoundSec?: number;
    maxBoundSec?: number;
    maxSegments?: number;
    maxTotalSec?: number;
    sortChronologically?: boolean;
  }
): ClipSubSegment[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const minBound =
    typeof opts?.minBoundSec === 'number' && Number.isFinite(opts.minBoundSec)
      ? Math.max(0, opts.minBoundSec)
      : 0;
  const maxBound =
    typeof opts?.maxBoundSec === 'number' && Number.isFinite(opts.maxBoundSec) && opts.maxBoundSec > minBound
      ? opts.maxBoundSec
      : Number.POSITIVE_INFINITY;
  const maxSegments = opts?.maxSegments ?? MAX_JUMP_CUT_SEGMENTS;
  const maxTotalSec = opts?.maxTotalSec ?? MAX_STITCHED_DURATION_SEC;

  const parsed: ClipSubSegment[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawStart = Number(obj.startSec ?? obj.start_sec);
    const rawEnd = Number(obj.endSec ?? obj.end_sec);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

    let startSec = Math.max(minBound, rawStart);
    let endSec = Math.min(maxBound, rawEnd);
    if (endSec - startSec < MIN_SUB_SEGMENT_SEC) continue;

    startSec = Number(startSec.toFixed(2));
    endSec = Number(endSec.toFixed(2));
    if (endSec - startSec < MIN_SUB_SEGMENT_SEC) continue;

    const rawId = String(obj.id || `seg_${i + 1}_${Math.round(startSec)}`)
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48);
    let id = rawId || `seg_${i + 1}`;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${rawId || 'seg'}_${suffix++}`;
    }
    seenIds.add(id);

    const label = cleanLabel(obj.label);
    parsed.push({
      id,
      startSec,
      endSec,
      ...(label ? { label } : {}),
    });
  }

  if (opts?.sortChronologically) {
    parsed.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  }

  // Enforce max segment count and total stitched duration ceiling
  const out: ClipSubSegment[] = [];
  let accDur = 0;
  for (const seg of parsed) {
    if (out.length >= maxSegments) break;
    const remaining = maxTotalSec - accDur;
    if (remaining < MIN_SUB_SEGMENT_SEC) break;
    const dur = seg.endSec - seg.startSec;
    if (dur <= remaining) {
      out.push(seg);
      accDur += dur;
    } else {
      const clampedEnd = Number((seg.startSec + remaining).toFixed(2));
      if (clampedEnd - seg.startSec >= MIN_SUB_SEGMENT_SEC) {
        out.push({ ...seg, endSec: clampedEnd });
        accDur += clampedEnd - seg.startSec;
      }
      break;
    }
  }

  return out;
}

export function getEffectiveClipSegments(
  clip: Pick<ViralClip, 'startSec' | 'endSec' | 'segments' | 'jumpCutsEnabled'>
): ClipSubSegment[] {
  const safeStart = Math.max(0, Number.isFinite(clip.startSec) ? clip.startSec : 0);
  const safeEnd = Math.max(safeStart + MIN_SUB_SEGMENT_SEC, Number.isFinite(clip.endSec) ? clip.endSec : safeStart + 30);
  if (clip.jumpCutsEnabled && Array.isArray(clip.segments) && clip.segments.length > 0) {
    const clean = sanitizeClipSubSegments(clip.segments);
    if (clean.length > 0) return clean;
  }
  return [
    {
      id: 'seg_full',
      startSec: Number(safeStart.toFixed(2)),
      endSec: Number(safeEnd.toFixed(2)),
      label: 'Full Clip',
    },
  ];
}

export function isMultiSegmentClipActive(
  clip: Pick<ViralClip, 'startSec' | 'endSec' | 'segments' | 'jumpCutsEnabled'>
): boolean {
  return Boolean(clip.jumpCutsEnabled && getEffectiveClipSegments(clip).length >= 2);
}

export function getStitchedDuration(segments: ReadonlyArray<{ startSec: number; endSec: number }>): number {
  if (!Array.isArray(segments) || segments.length === 0) return 0.5;
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.endSec - s.startSec), 0);
  return Number(Math.max(MIN_SUB_SEGMENT_SEC, total).toFixed(2));
}

export function getClipOutputDuration(
  clip: Pick<ViralClip, 'startSec' | 'endSec' | 'segments' | 'jumpCutsEnabled'>
): number {
  return getStitchedDuration(getEffectiveClipSegments(clip));
}

/**
 * Returns stitched-timeline timestamps where each subsequent sub-segment begins (excluding 0).
 */
export function getSegmentCutPoints(segments: ReadonlyArray<{ startSec: number; endSec: number }>): number[] {
  if (!Array.isArray(segments) || segments.length < 2) return [];
  const cuts: number[] = [];
  let acc = 0;
  for (let i = 0; i < segments.length - 1; i++) {
    acc += Math.max(0, segments[i].endSec - segments[i].startSec);
    cuts.push(Number(acc.toFixed(2)));
  }
  return cuts;
}

export function computeClipOuterBounds(
  segments: ReadonlyArray<{ startSec: number; endSec: number }>
): { startSec: number; endSec: number; spanSec: number } {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { startSec: 0, endSec: 30, spanSec: 30 };
  }
  const startSec = Math.min(...segments.map((s) => Math.max(0, s.startSec)));
  const endSec = Math.max(...segments.map((s) => Math.max(s.startSec + MIN_SUB_SEGMENT_SEC, s.endSec)));
  return {
    startSec: Number(startSec.toFixed(2)),
    endSec: Number(endSec.toFixed(2)),
    spanSec: Number(Math.max(MIN_SUB_SEGMENT_SEC, endSec - startSec).toFixed(2)),
  };
}

export function getDeadAirSkippedSec(
  segments: ReadonlyArray<{ startSec: number; endSec: number }>
): number {
  if (!Array.isArray(segments) || segments.length < 2) return 0;
  const outer = computeClipOuterBounds(segments);
  const stitched = getStitchedDuration(segments);
  return Number(Math.max(0, outer.spanSec - stitched).toFixed(1));
}

export function mapStitchedToSourceTime(
  segments: ReadonlyArray<{ startSec: number; endSec: number }>,
  stitchedSec: number
): { segmentIndex: number; sourceSec: number; segLocalOffsetSec: number } {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { segmentIndex: 0, sourceSec: Math.max(0, stitchedSec), segLocalOffsetSec: Math.max(0, stitchedSec) };
  }
  const safeT = Math.max(0, Number.isFinite(stitchedSec) ? stitchedSec : 0);
  let cursor = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const dur = Math.max(0.05, seg.endSec - seg.startSec);
    if (safeT < cursor + dur || i === segments.length - 1) {
      const local = Math.max(0, Math.min(dur, safeT - cursor));
      return {
        segmentIndex: i,
        sourceSec: Number((seg.startSec + local).toFixed(3)),
        segLocalOffsetSec: Number(local.toFixed(3)),
      };
    }
    cursor += dur;
  }
  const last = segments[segments.length - 1];
  return {
    segmentIndex: segments.length - 1,
    sourceSec: last.endSec,
    segLocalOffsetSec: Math.max(0, last.endSec - last.startSec),
  };
}

export function mapSourceToStitchedTime(
  segments: ReadonlyArray<{ startSec: number; endSec: number }>,
  sourceSec: number,
  preferredSegmentIndex?: number
): { segmentIndex: number; stitchedSec: number; inSegment: boolean } {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { segmentIndex: 0, stitchedSec: Math.max(0, sourceSec), inSegment: true };
  }

  let accBefore = 0;
  if (
    typeof preferredSegmentIndex === 'number' &&
    preferredSegmentIndex >= 0 &&
    preferredSegmentIndex < segments.length
  ) {
    for (let i = 0; i < preferredSegmentIndex; i++) {
      accBefore += Math.max(0, segments[i].endSec - segments[i].startSec);
    }
    const seg = segments[preferredSegmentIndex];
    if (sourceSec >= seg.startSec - 0.15 && sourceSec <= seg.endSec + 0.15) {
      const local = Math.max(0, Math.min(seg.endSec - seg.startSec, sourceSec - seg.startSec));
      return {
        segmentIndex: preferredSegmentIndex,
        stitchedSec: Number((accBefore + local).toFixed(3)),
        inSegment: true,
      };
    }
  }

  let cursor = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const dur = Math.max(0, seg.endSec - seg.startSec);
    if (sourceSec >= seg.startSec - 0.1 && sourceSec <= seg.endSec + 0.1) {
      const local = Math.max(0, Math.min(dur, sourceSec - seg.startSec));
      return {
        segmentIndex: i,
        stitchedSec: Number((cursor + local).toFixed(3)),
        inSegment: true,
      };
    }
    cursor += dur;
  }

  return {
    segmentIndex: 0,
    stitchedSec: 0,
    inSegment: false,
  };
}

/**
 * Extracts spoken words overlapping each ordered sub-segment and remaps their
 * timestamps directly onto the continuous stitched timeline [0, totalStitchedDuration].
 */
export function buildStitchedWordsFromTranscript(
  transcriptSegments: TranscriptSegment[],
  subSegments: ReadonlyArray<{ startSec: number; endSec: number }>,
  fallbackText = ''
): { words: WordTimestamp[]; editedTranscript: string; durationSec: number } {
  const safeSubs = sanitizeClipSubSegments(subSegments);
  const totalDuration = getStitchedDuration(safeSubs);
  if (safeSubs.length === 0) {
    const fallback = fallbackText.trim();
    return {
      words: fallback ? alignWordsToDuration(fallback, totalDuration) : [],
      editedTranscript: fallback,
      durationSec: totalDuration,
    };
  }

  const out: WordTimestamp[] = [];
  let cursorOffset = 0;

  for (const sub of safeSubs) {
    const subDur = Math.max(MIN_SUB_SEGMENT_SEC, sub.endSec - sub.startSec);
    const overlapping = (Array.isArray(transcriptSegments) ? transcriptSegments : [])
      .filter(
        (ts) =>
          Number.isFinite(ts.startSec) &&
          Number.isFinite(ts.endSec) &&
          ts.endSec > sub.startSec &&
          ts.startSec < sub.endSec &&
          ts.text.trim().length > 0
      )
      .sort((a, b) => a.startSec - b.startSec);

    if (overlapping.length > 0) {
      for (const ts of overlapping) {
        const clippedStart = Math.max(sub.startSec, ts.startSec);
        const clippedEnd = Math.min(sub.endSec, Math.max(clippedStart + 0.18, ts.endSec));
        const tsDur = Math.max(0.18, ts.endSec - ts.startSec);

        // If a transcript line extends partially past sub-segment boundary, keep proportional words
        const allTokens = ts.text.trim().split(/\s+/).filter(Boolean);
        let keptTokens = allTokens;
        if (allTokens.length >= 4 && (ts.startSec < sub.startSec - 0.8 || ts.endSec > sub.endSec + 0.8)) {
          const startFrac = Math.max(0, Math.min(0.95, (clippedStart - ts.startSec) / tsDur));
          const endFrac = Math.max(startFrac + 0.05, Math.min(1, (clippedEnd - ts.startSec) / tsDur));
          const sIdx = Math.floor(startFrac * allTokens.length);
          const eIdx = Math.max(sIdx + 1, Math.ceil(endFrac * allTokens.length));
          keptTokens = allTokens.slice(sIdx, eIdx);
        }

        if (keptTokens.length === 0) continue;
        const localStart = Math.max(0, clippedStart - sub.startSec);
        const localDur = Math.max(0.18, Math.min(subDur - localStart, clippedEnd - clippedStart));
        const aligned = alignWordsToDuration(keptTokens.join(' '), localDur, cursorOffset + localStart);
        for (const w of aligned) {
          out.push({
            word: w.word,
            startSec: Number(Math.max(0, Math.min(totalDuration, w.startSec)).toFixed(3)),
            endSec: Number(Math.max(0, Math.min(totalDuration, Math.max(w.startSec, w.endSec))).toFixed(3)),
          });
        }
      }
    }

    cursorOffset += subDur;
  }

  // Enforce strict monotonic ordering across stitch boundaries
  const monotonic: WordTimestamp[] = [];
  let prevEnd = 0;
  for (const w of out) {
    const word = w.word.trim();
    if (!word) continue;
    const s = Math.max(prevEnd, Math.max(0, Math.min(totalDuration, w.startSec)));
    const e = Math.max(s, Math.min(totalDuration, w.endSec));
    monotonic.push({
      word,
      startSec: Number(s.toFixed(3)),
      endSec: Number(e.toFixed(3)),
    });
    prevEnd = e;
  }

  if (monotonic.length > 0) {
    return {
      words: monotonic,
      editedTranscript: monotonic.map((w) => w.word).join(' '),
      durationSec: totalDuration,
    };
  }

  const trimmedFallback = fallbackText.trim();
  return {
    words: trimmedFallback ? alignWordsToDuration(trimmedFallback, totalDuration) : [],
    editedTranscript: trimmedFallback,
    durationSec: totalDuration,
  };
}

/**
 * Remaps existing single-range clip words OR source transcript lines onto the active
 * stitched sub-segments timeline [0, totalStitchedDuration].
 */
export function remapClipWordsToStitched(
  clip: Pick<ViralClip, 'startSec' | 'endSec' | 'segments' | 'jumpCutsEnabled' | 'words' | 'editedTranscript'>,
  sourceTranscript?: TranscriptSegment[]
): { words: WordTimestamp[]; editedTranscript: string; durationSec: number } {
  const activeSegs = getEffectiveClipSegments(clip);
  if (Array.isArray(sourceTranscript) && sourceTranscript.length > 0) {
    const rebuilt = buildStitchedWordsFromTranscript(sourceTranscript, activeSegs, clip.editedTranscript);
    if (rebuilt.words.length > 0) {
      return rebuilt;
    }
  }

  const totalDur = getStitchedDuration(activeSegs);
  const baseWords = Array.isArray(clip.words) ? clip.words : [];
  if (baseWords.length === 0) {
    const txt = clip.editedTranscript.trim();
    return {
      words: txt ? alignWordsToDuration(txt, totalDur) : [],
      editedTranscript: txt,
      durationSec: totalDur,
    };
  }

  // If no multi-segment jump-cut is active, just clamp safely to [0, totalDur]
  if (activeSegs.length === 1 && !clip.jumpCutsEnabled) {
    const fallbackText = clip.editedTranscript.trim() || baseWords.map((w) => w.word).join(' ');
    const aligned =
      baseWords[baseWords.length - 1].endSec > totalDur + 1
        ? alignWordsToDuration(fallbackText, totalDur)
        : baseWords.map((w) => ({
            word: w.word,
            startSec: Number(Math.max(0, Math.min(totalDur, w.startSec)).toFixed(3)),
            endSec: Number(Math.max(0, Math.min(totalDur, Math.max(w.startSec, w.endSec))).toFixed(3)),
          }));
    return {
      words: aligned,
      editedTranscript: fallbackText,
      durationSec: totalDur,
    };
  }

  // Map clip-relative words (anchored at clip.startSec) into kept stitched sub-segments
  const kept: WordTimestamp[] = [];
  let cursorOffset = 0;
  for (const sub of activeSegs) {
    const subDur = Math.max(MIN_SUB_SEGMENT_SEC, sub.endSec - sub.startSec);
    for (const w of baseWords) {
      const absStart = clip.startSec + w.startSec;
      const absEnd = clip.startSec + w.endSec;
      if (absEnd > sub.startSec + 0.05 && absStart < sub.endSec - 0.05) {
        const localStart = Math.max(0, absStart - sub.startSec);
        const localEnd = Math.min(subDur, Math.max(localStart + 0.05, absEnd - sub.startSec));
        kept.push({
          word: w.word,
          startSec: Number((cursorOffset + localStart).toFixed(3)),
          endSec: Number((cursorOffset + localEnd).toFixed(3)),
        });
      }
    }
    cursorOffset += subDur;
  }

  if (kept.length > 0) {
    return {
      words: kept,
      editedTranscript: kept.map((w) => w.word).join(' '),
      durationSec: totalDur,
    };
  }

  const fallback = clip.editedTranscript.trim();
  return {
    words: fallback ? alignWordsToDuration(fallback, totalDur) : [],
    editedTranscript: fallback,
    durationSec: totalDur,
  };
}

/**
 * Remaps faceTrack keyframes (originally relative to clipBaseStartSec) onto the stitched
 * sub-segment timeline so Split 50/50 speaker tracking stays locked across jump cuts.
 */
export function buildStitchedFaceTrack(
  rawTrack: FaceTrackPoint[] | undefined,
  clipBaseStartSec: number,
  segments: ReadonlyArray<{ startSec: number; endSec: number }>
): FaceTrackPoint[] {
  if (!Array.isArray(rawTrack) || rawTrack.length === 0 || !Array.isArray(segments) || segments.length === 0) {
    return [];
  }
  if (segments.length === 1 && Math.abs(segments[0].startSec - clipBaseStartSec) < 0.25) {
    return rawTrack;
  }

  const mapped: FaceTrackPoint[] = [];
  let cursor = 0;

  const sampleAt = (absSec: number): Omit<FaceTrackPoint, 't'> => {
    const rel = absSec - clipBaseStartSec;
    if (rel <= rawTrack[0].t) {
      return { topX: rawTrack[0].topX, topY: rawTrack[0].topY, topZoom: rawTrack[0].topZoom };
    }
    const last = rawTrack[rawTrack.length - 1];
    if (rel >= last.t) {
      return { topX: last.topX, topY: last.topY, topZoom: last.topZoom };
    }
    for (let i = 0; i < rawTrack.length - 1; i++) {
      const a = rawTrack[i];
      const b = rawTrack[i + 1];
      if (rel >= a.t && rel <= b.t) {
        const span = Math.max(0.01, b.t - a.t);
        const f = Math.max(0, Math.min(1, (rel - a.t) / span));
        return {
          topX: Number((a.topX + (b.topX - a.topX) * f).toFixed(3)),
          topY: Number((a.topY + (b.topY - a.topY) * f).toFixed(3)),
          topZoom: Number((a.topZoom + (b.topZoom - a.topZoom) * f).toFixed(3)),
        };
      }
    }
    return { topX: last.topX, topY: last.topY, topZoom: last.topZoom };
  };

  for (const seg of segments) {
    const segDur = Math.max(MIN_SUB_SEGMENT_SEC, seg.endSec - seg.startSec);
    // Anchor segment start
    mapped.push({ t: Number(cursor.toFixed(2)), ...sampleAt(seg.startSec) });
    // Keep interior keyframes belonging to this segment
    for (const pt of rawTrack) {
      const absT = clipBaseStartSec + pt.t;
      if (absT > seg.startSec + 0.15 && absT < seg.endSec - 0.15) {
        mapped.push({
          t: Number((cursor + (absT - seg.startSec)).toFixed(2)),
          topX: pt.topX,
          topY: pt.topY,
          topZoom: pt.topZoom,
        });
      }
    }
    // Anchor segment end slightly before seam so interpolation doesn't smear across jump cuts
    mapped.push({
      t: Number(Math.max(cursor + 0.05, cursor + segDur - 0.05).toFixed(2)),
      ...sampleAt(seg.endSec),
    });
    cursor += segDur;
  }

  return mapped.slice(0, 10);
}

const FILLER_TOKEN =
  '(?:um+|uh+|ah+|erm+|hmm+|ok(?:ay)?|alright|haan+|ji|accha|ek\\s+second|ek\\s+minute|wait|let\'?s\\s+see|ruk\\s*jao|dekhte\\s+hain|just\\s+a\\s+sec|hold\\s+on|so\\s+yeah)';
const FILLER_LINE_RE = new RegExp(`^${FILLER_TOKEN}(?:[.,!?…\\s]+${FILLER_TOKEN})*[.!?,…\\s]*$`, 'i');

/**
 * Inspects transcript gaps (>= 2.0s dead air) and filler-only lines inside [clip.startSec, clip.endSec]
 * to propose tight ordered jump-cut sub-segments skipping dead air automatically.
 */
export function suggestJumpCutSegmentsFromTranscript(
  clip: Pick<ViralClip, 'startSec' | 'endSec' | 'category'>,
  transcriptSegments: TranscriptSegment[],
  minGapSec = 2.0
): ClipSubSegment[] {
  const start = Math.max(0, clip.startSec);
  const end = Math.max(start + 1, clip.endSec);
  const overlapping = (Array.isArray(transcriptSegments) ? transcriptSegments : [])
    .filter((s) => Number.isFinite(s.startSec) && Number.isFinite(s.endSec) && s.endSec > start && s.startSec < end)
    .filter((s) => s.text.trim().length > 0 && !FILLER_LINE_RE.test(s.text.trim()))
    .sort((a, b) => a.startSec - b.startSec);

  if (overlapping.length < 2) {
    return [
      {
        id: `seg_1_${Math.round(start)}`,
        startSec: Number(start.toFixed(1)),
        endSec: Number(end.toFixed(1)),
        label: clip.category === 'trade_execution' ? 'Setup' : 'Part 1',
      },
    ];
  }

  // Merge speech lines separated by < minGapSec into contiguous keep-ranges
  const ranges: Array<{ startSec: number; endSec: number }> = [];
  for (const s of overlapping) {
    const cs = Math.max(start, s.startSec);
    const ce = Math.min(end, s.endSec);
    if (ce - cs < 0.4) continue;
    const prev = ranges[ranges.length - 1];
    if (prev && cs - prev.endSec < minGapSec) {
      prev.endSec = Math.max(prev.endSec, ce);
    } else {
      ranges.push({ startSec: cs, endSec: ce });
    }
  }

  // Merge tiny sub-segments (< 2.0s) into neighbor when practical, keeping max 6 clean cuts
  const cleaned = ranges
    .filter((r) => r.endSec - r.startSec >= 1.2)
    .slice(0, MAX_JUMP_CUT_SEGMENTS);

  if (cleaned.length <= 1) {
    return [
      {
        id: `seg_1_${Math.round(start)}`,
        startSec: Number(start.toFixed(1)),
        endSec: Number(end.toFixed(1)),
        label: 'Main',
      },
    ];
  }

  const labelFor = (idx: number, total: number): string => {
    if (clip.category === 'trade_execution') {
      if (idx === 0) return 'Entry';
      if (idx === total - 1) return 'TP / SL';
      return idx === 1 ? 'Punchline' : `Step ${idx + 1}`;
    }
    if (clip.category === 'trade_breakdown') {
      if (idx === 0) return 'Setup';
      if (idx === total - 1) return 'R:R / Rule';
      return `Point ${idx + 1}`;
    }
    return `Part ${idx + 1}`;
  };

  return cleaned.map((r, idx) => ({
    id: `seg_${idx + 1}_${Math.round(r.startSec)}`,
    startSec: Number(r.startSec.toFixed(1)),
    endSec: Number(r.endSec.toFixed(1)),
    label: labelFor(idx, cleaned.length),
  }));
}

export function doesSourceCoverAllSegments(
  sourceBoundsStartSec: number,
  sourceBoundsEndSec: number,
  segments: ReadonlyArray<{ startSec: number; endSec: number }>,
  toleranceSec = 2.0
): boolean {
  if (!Array.isArray(segments) || segments.length === 0) return false;
  return segments.every(
    (s) => s.startSec >= sourceBoundsStartSec - toleranceSec && s.endSec <= sourceBoundsEndSec + toleranceSec
  );
}
