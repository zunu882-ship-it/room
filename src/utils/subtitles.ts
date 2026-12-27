import type { HighlightColorKey, StudioConfig, TranscriptSegment, ViralClip, WordTimestamp } from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import { selectAssFontForText } from './exportHelpers.ts';

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatAssTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const centis = Math.floor((safe - Math.floor(safe)) * 100);
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function formatSrtTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const millis = Math.floor((safe - Math.floor(safe)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function extractYouTubeVideoId(url: string): string | null {
  const trimmed = url.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  const patterns = [
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/|embed\/|v\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /[?&]v=([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const match = trimmed.match(re);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

export function alignWordsToDuration(text: string, durationSec: number, startOffsetSec = 0): WordTimestamp[] {
  const tokens = text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (tokens.length === 0) return [];

  const totalDur = Math.max(0.5, durationSec);
  const weights = tokens.map((w) => {
    const cleanLen = Math.max(2, w.replace(/[^a-zA-Z0-9\u0900-\u097F\u0600-\u06FF]/g, '').length);
    const punctPause = /[.!?।]/.test(w) ? 2.4 : /[,;:]/.test(w) ? 1.2 : 0;
    return cleanLen + punctPause;
  });
  const sumWeights = weights.reduce((acc, v) => acc + v, 0);

  let cursor = 0;
  return tokens.map((word, idx) => {
    const slice = (weights[idx] / sumWeights) * totalDur;
    const startSec = Number((startOffsetSec + cursor).toFixed(3));
    const endSec = Number((startOffsetSec + (idx === tokens.length - 1 ? totalDur : cursor + slice)).toFixed(3));
    cursor += slice;
    return { word, startSec, endSec };
  });
}

/**
 * Builds clip-relative word timestamps (0..clipDuration) directly from overlapping
 * transcript segments so captions align accurately to when each line is actually spoken.
 */
export function buildWordsFromSegments(
  segments: TranscriptSegment[],
  clipStartSec: number,
  clipEndSec: number,
  fallbackText = ''
): WordTimestamp[] {
  const clipDuration = Math.max(0.5, clipEndSec - clipStartSec);
  const overlapping = segments
    .filter((s) => Number.isFinite(s.startSec) && Number.isFinite(s.endSec) && s.endSec > clipStartSec && s.startSec < clipEndSec && s.text.trim().length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  if (overlapping.length === 0) {
    return fallbackText.trim() ? alignWordsToDuration(fallbackText, clipDuration) : [];
  }

  const out: WordTimestamp[] = [];
  for (const seg of overlapping) {
    const relStart = Math.max(0, seg.startSec - clipStartSec);
    const relEnd = Math.min(clipDuration, Math.max(relStart + 0.25, seg.endSec - clipStartSec));
    const segDur = Math.max(0.25, relEnd - relStart);
    const aligned = alignWordsToDuration(seg.text, segDur, relStart);
    for (const w of aligned) {
      out.push({
        word: w.word,
        startSec: Number(Math.max(0, Math.min(clipDuration, w.startSec)).toFixed(3)),
        endSec: Number(Math.max(0, Math.min(clipDuration, Math.max(w.startSec, w.endSec))).toFixed(3)),
      });
    }
  }
  return out.length > 0 ? enforceMonotonicWords(out, clipDuration) : alignWordsToDuration(fallbackText, clipDuration);
}

function enforceMonotonicWords(words: WordTimestamp[], clipDuration: number): WordTimestamp[] {
  const safeDur = Math.max(0.5, clipDuration);
  const result: WordTimestamp[] = [];
  let prevEnd = 0;
  for (const w of words) {
    const word = String(w.word || '').trim();
    if (!word) continue;
    const rawStart = Number.isFinite(w.startSec) ? w.startSec : prevEnd;
    const rawEnd = Number.isFinite(w.endSec) ? w.endSec : rawStart + 0.15;
    const startSec = Math.max(prevEnd, Math.max(0, Math.min(safeDur, rawStart)));
    const endSec = Math.max(startSec, Math.min(safeDur, rawEnd));
    result.push({
      word,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
    });
    prevEnd = endSec;
  }
  return result;
}

/**
 * Guarantees word timestamps are always clip-relative in [0, clipDuration].
 * Automatically detects and shifts absolute source-video timestamps if encountered.
 */
export function normalizeClipWords(
  words: WordTimestamp[],
  clipStartSec: number,
  clipEndSec: number,
  fallbackText = ''
): WordTimestamp[] {
  const clipDuration = Math.max(0.5, clipEndSec - clipStartSec);
  const valid = (Array.isArray(words) ? words : []).filter(
    (w) => w && String(w.word || '').trim().length > 0 && Number.isFinite(w.startSec) && Number.isFinite(w.endSec)
  );

  if (valid.length === 0) {
    return fallbackText.trim() ? alignWordsToDuration(fallbackText, clipDuration) : [];
  }

  const firstStart = valid[0].startSec;
  const lastEnd = valid[valid.length - 1].endSec;

  // Detect absolute timestamps (e.g. from external data or older saved projects)
  const looksAbsolute =
    clipStartSec > 0.5 &&
    firstStart >= clipStartSec - 0.5 &&
    lastEnd > clipDuration + 0.5 &&
    lastEnd <= clipEndSec + 5;

  const shifted = looksAbsolute
    ? valid.map((w) => ({
        word: w.word,
        startSec: w.startSec - clipStartSec,
        endSec: w.endSec - clipStartSec,
      }))
    : valid;

  const clamped = shifted
    .filter((w) => w.endSec > 0 && w.startSec < clipDuration)
    .map((w) => ({
      word: w.word,
      startSec: Math.max(0, Math.min(clipDuration, w.startSec)),
      endSec: Math.max(0, Math.min(clipDuration, Math.max(w.startSec, w.endSec))),
    }));

  if (clamped.length === 0) {
    return fallbackText.trim() ? alignWordsToDuration(fallbackText, clipDuration) : [];
  }

  // If timestamps are severely stretched/shrunk relative to clipDuration, rescale proportionally
  const spanEnd = clamped[clamped.length - 1].endSec;
  if (spanEnd <= 0.1) {
    return alignWordsToDuration(clamped.map((w) => w.word).join(' '), clipDuration);
  }
  const normalized = enforceMonotonicWords(clamped, clipDuration);
  return normalized.length > 0 ? normalized : alignWordsToDuration(fallbackText, clipDuration);
}

/**
 * Re-syncs clip-relative word timestamps when the user trims clip start/end seconds.
 * Shifts kept words by (prevStart - nextStart) and clamps cleanly to [0, nextDuration].
 */
export function resyncWordsOnTrim(
  prevStartSec: number,
  prevEndSec: number,
  nextStartSec: number,
  nextEndSec: number,
  words: WordTimestamp[],
  editedTranscript: string,
  sourceSegments?: TranscriptSegment[]
): { words: WordTimestamp[]; editedTranscript: string } {
  const nextDuration = Math.max(0.5, nextEndSec - nextStartSec);
  const deltaStart = prevStartSec - nextStartSec;

  const baseWords = normalizeClipWords(words, prevStartSec, prevEndSec, editedTranscript);
  const shifted = baseWords
    .map((w) => ({
      word: w.word,
      startSec: w.startSec + deltaStart,
      endSec: w.endSec + deltaStart,
    }))
    .filter((w) => w.endSec > 0.05 && w.startSec < nextDuration - 0.05);

  const clamped = enforceMonotonicWords(shifted, nextDuration);

  // If expanding significantly past existing words and we have source transcript segments, pull exact new lines
  const expandedSignificantly = nextStartSec < prevStartSec - 1 || nextEndSec > prevEndSec + 1;
  if ((clamped.length === 0 || expandedSignificantly) && Array.isArray(sourceSegments) && sourceSegments.length > 0) {
    const rebuilt = buildWordsFromSegments(sourceSegments, nextStartSec, nextEndSec, editedTranscript);
    if (rebuilt.length > 0) {
      return {
        words: rebuilt,
        editedTranscript: rebuilt.map((w) => w.word).join(' '),
      };
    }
  }

  if (clamped.length > 0) {
    return {
      words: clamped,
      editedTranscript: clamped.map((w) => w.word).join(' '),
    };
  }

  const fallback = alignWordsToDuration(editedTranscript, nextDuration);
  return {
    words: fallback,
    editedTranscript: editedTranscript.trim(),
  };
}

export interface CaptionLineGroup {
  index: number;
  startWordIdx: number;
  endWordIdx: number;
  startSec: number;
  endSec: number;
  words: WordTimestamp[];
  text: string;
}

export function groupWordsIntoLines(words: WordTimestamp[], wordsPerGroup: number): CaptionLineGroup[] {
  const size = Math.min(5, Math.max(3, Math.round(wordsPerGroup) || 4));
  const groups: CaptionLineGroup[] = [];
  for (let i = 0; i < words.length; i += size) {
    const slice = words.slice(i, i + size);
    if (slice.length === 0) continue;
    groups.push({
      index: groups.length,
      startWordIdx: i,
      endWordIdx: i + slice.length - 1,
      startSec: slice[0].startSec,
      endSec: slice[slice.length - 1].endSec,
      words: slice,
      text: slice.map((w) => w.word).join(' '),
    });
  }
  return groups;
}

function stripNoiseTags(text: string): string {
  return text
    .replace(/\[(?:[^\]]{1,40})\]/g, ' ')
    .replace(/\bSync to video time\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingDurationLabel(rest: string): string {
  // YouTube "Show transcript" copy-paste fuses screen-reader duration right after timestamp:
  // e.g. "0:022 secondsराधे...", "1:031 minute, 3 secondsअगर...", "1:00:031 hour, 3 secondsथोड़ा..."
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

export function parseRawTranscriptText(raw: string): TranscriptSegment[] {
  const cleanedRaw = raw.replace(/\r/g, '').trim();
  if (!cleanedRaw) return [];

  // 1) SRT / VTT cue blocks ("00:01:02,000 --> 00:01:05,000")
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

  const timestamped: TranscriptSegment[] = [];
  // Matches H:MM:SS or M:SS followed by optional glued duration label (e.g., "0:022 seconds..." or "1:031 minute, 3 seconds...")
  const fusedLineRegex = /^\[?((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\.\d+)?\]?(.*)$/;
  const standaloneDurationOnly = /^\d+\s*(?:hours?|minutes?|seconds?)(?:,\s*\d+\s*(?:minutes?|seconds?))*\s*$/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(fusedLineRegex);
    if (m) {
      const tsToken = m[1];
      let rest = m[2] || '';
      const startSec = parseTimestampToken(tsToken);
      if (startSec !== null) {
        // Fix fused YouTube copy-paste where the first digit(s) of "2 seconds" / "11 seconds" / "1 minute" glue onto SS
        // e.g., "0:02" + "2 secondstext", "0:11" + "11 secondstext", "1:00" + "1 minute..."
        if (/^\d+\s*(?:hours?|minutes?|seconds?)/i.test(rest)) {
          rest = stripLeadingDurationLabel(rest);
        } else if (/^\s*\d+\s*(?:hours?|minutes?|seconds?)/i.test(rest)) {
          rest = stripLeadingDurationLabel(rest.trim());
        } else {
          rest = rest.replace(/^[-–—:]\s*/, '').trim();
        }

        // Handle multi-line YouTube format where timestamp is on its own line
        if (!rest && i + 1 < lines.length) {
          let nextIdx = i + 1;
          if (standaloneDurationOnly.test(lines[nextIdx])) {
            nextIdx++;
          }
          if (nextIdx < lines.length && !fusedLineRegex.test(lines[nextIdx])) {
            rest = lines[nextIdx];
            i = nextIdx;
          }
        }

        const cleanedText = stripNoiseTags(rest);
        if (cleanedText.length >= 2) {
          timestamped.push({ startSec, endSec: startSec + 5, text: cleanedText });
        }
      }
    }
  }

  if (timestamped.length >= 2) {
    timestamped.sort((a, b) => a.startSec - b.startSec);
    for (let i = 0; i < timestamped.length - 1; i++) {
      timestamped[i].endSec = Math.max(timestamped[i].startSec + 1, timestamped[i + 1].startSec);
    }
    const last = timestamped[timestamped.length - 1];
    last.endSec = last.startSec + Math.max(3, Math.ceil(last.text.split(/\s+/).length * 0.42));
    return timestamped;
  }

  // Plain prose fallback: estimate timing at ~2.5 words/sec
  const fullText = stripNoiseTags(lines.join(' '));
  if (!fullText) return [];
  const sentences = fullText.split(/(?<=[.!?।])\s+/).filter((s) => s.trim().length > 0);
  const chunks = sentences.length > 0 ? sentences : [fullText];
  let cursor = 0;
  return chunks.map((sentence) => {
    const wc = sentence.trim().split(/\s+/).length;
    const dur = Math.max(2.5, wc / 2.5);
    const seg: TranscriptSegment = {
      startSec: Number(cursor.toFixed(2)),
      endSec: Number((cursor + dur).toFixed(2)),
      text: sentence.trim(),
    };
    cursor += dur;
    return seg;
  });
}

export const USER_LIVESTREAM_URL = 'https://www.youtube.com/watch?v=wJK524gqZNE';
export const USER_LIVESTREAM_TITLE = 'Live Gold & BTC Trading Stream — Mayank Raj (Hindi/Hinglish)';
export const USER_LIVESTREAM_TRANSCRIPT_PATH = '/assets/aistudio/ss_f6d7e104.txt';

function escapeAssText(input: string): string {
  return input
    .replace(/[\p{Extended_Pictographic}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}]/gu, '')
    .replace(/\\/g, '')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type SmartKeywordTone = 'profit' | 'risk' | 'level' | 'numeric';

export interface SmartKeywordInfo {
  isKeyword: boolean;
  tone: SmartKeywordTone;
  previewEmoji: string;
  assColor: string;
}

const PROFIT_KEYWORDS = new Set([
  'TP', 'PROFIT', 'PROFITS', 'WIN', 'TARGET', 'BOOK', 'BOOKED', 'GREEN', 'GAIN', 'GAINS', 'PAYOUT', 'LONG', 'BULLISH',
]);
const RISK_KEYWORDS = new Set([
  'SL', 'STOPLOSS', 'LOSS', 'LOSSES', 'DRAWDOWN', 'FOMO', 'REVENGE', 'RED', 'SHORT', 'BEARISH', 'INVALIDATION', 'RISK',
]);
const LEVEL_KEYWORDS = new Set([
  'ENTRY', 'LIQUIDITY', 'BREAKOUT', 'REVERSAL', 'STRUCTURE', 'SWEEP', 'BOS', 'CHOCH', 'FVG', 'RR', 'R:R', 'GOLD', 'XAUUSD', 'BTC', 'BTCUSD', 'NAS100', 'BANKNIFTY', 'NIFTY',
]);

export function classifySmartTradingKeyword(rawWord: string): SmartKeywordInfo | null {
  const token = String(rawWord || '').trim();
  if (!token) return null;
  const upperClean = token.toUpperCase().replace(/^[^A-Z0-9$₹+%:.-]+|[^A-Z0-9$₹+%:.-]+$/g, '');
  if (!upperClean) return null;
  const alphaOnly = upperClean.replace(/[^A-Z:]/g, '');

  if (PROFIT_KEYWORDS.has(alphaOnly)) {
    return { isKeyword: true, tone: 'profit', previewEmoji: '🟢', assColor: '&H005EC522&' };
  }
  if (RISK_KEYWORDS.has(alphaOnly)) {
    return { isKeyword: true, tone: 'risk', previewEmoji: '🛑', assColor: '&H004444EF&' };
  }
  if (LEVEL_KEYWORDS.has(alphaOnly)) {
    return { isKeyword: true, tone: 'level', previewEmoji: '⚡', assColor: '&H00A6B814&' };
  }
  if (
    /^[$₹]?\d[\d,.]*(?:%|K|M|X|RR)?$/i.test(upperClean) ||
    /^\+?\d+:\d+$/.test(upperClean) ||
    /^\d+(?:M|H)$/i.test(upperClean)
  ) {
    return { isKeyword: true, tone: 'numeric', previewEmoji: '📊', assColor: '&H0015CCFA&' };
  }
  return null;
}

export function generateAssSubtitle(
  clip: ViralClip,
  highlightKey: HighlightColorKey,
  safeMarginPx: number,
  wordsPerGroup: number,
  fontNameOverride?: string,
  highlightWords = true,
  smartKeywords = true
): string {
  const preset = HIGHLIGHT_PRESETS[highlightKey] || HIGHLIGHT_PRESETS.yellow;
  const groupSize = Math.min(5, Math.max(3, wordsPerGroup));
  const clipDuration = Math.max(0.5, clip.endSec - clip.startSec);
  const words = normalizeClipWords(clip.words, clip.startSec, clip.endSec, clip.editedTranscript);

  const combinedText = words.map((w) => w.word).join(' ') || clip.editedTranscript;
  const fontName = fontNameOverride || selectAssFontForText(combinedText);
  const clampedMarginV = Math.min(600, Math.max(120, Math.round(Number(safeMarginPx) || 280)));

  const header = `[Script Info]
Title: ${clip.title.replace(/\r?\n/g, ' ')}
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},74,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,7,4,2,80,80,${clampedMarginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const isLatin = fontName === 'Liberation Sans' || fontName === 'Noto Sans';
  const events: string[] = [];
  const groups = groupWordsIntoLines(words, groupSize);

  for (const group of groups) {
    if (!highlightWords) {
      const start = formatAssTime(Math.max(0, group.startSec));
      const end = formatAssTime(Math.min(clipDuration, Math.max(group.startSec + 0.1, group.endSec)));
      const lineText = group.words
        .map((w) => {
          const txt = escapeAssText(isLatin ? w.word.toUpperCase() : w.word);
          if (!txt) return '';
          const kw = smartKeywords ? classifySmartTradingKeyword(w.word) : null;
          return kw ? `{\\c${kw.assColor}}${txt}{\\c&H00FFFFFF&}` : txt;
        })
        .filter(Boolean)
        .join(' ');
      if (lineText) {
        events.push(`Dialogue: 0,${start},${end},Default,,0,0,0,,${lineText}`);
      }
      continue;
    }

    for (let activeIdx = 0; activeIdx < group.words.length; activeIdx++) {
      const current = group.words[activeIdx];
      const next = group.words[activeIdx + 1];
      const start = formatAssTime(Math.max(0, current.startSec));
      const end = formatAssTime(Math.min(clipDuration, Math.max(current.startSec + 0.05, next ? next.startSec : current.endSec)));

      const renderedWords = group.words.map((w, idx) => {
        const raw = isLatin ? w.word.toUpperCase() : w.word;
        const txt = escapeAssText(raw);
        if (!txt) return '';
        const kw = smartKeywords ? classifySmartTradingKeyword(w.word) : null;
        if (idx === activeIdx) {
          const popScale = kw ? 116 : 112;
          return `{\\c${preset.assColor}\\fscx${popScale}\\fscy${popScale}\\t(0,110,\\fscx104\\fscy104)}${txt}{\\c&H00FFFFFF&\\fscx100\\fscy100}`;
        }
        if (kw) {
          return `{\\c${kw.assColor}}${txt}{\\c&H00FFFFFF&}`;
        }
        return txt;
      }).filter(Boolean);
      if (renderedWords.length > 0) {
        events.push(`Dialogue: 0,${start},${end},Default,,0,0,0,,${renderedWords.join(' ')}`);
      }
    }
  }

  return header + events.join('\n') + '\n';
}

export function generateSrtSubtitle(clip: ViralClip, wordsPerGroup: number): string {
  const words = normalizeClipWords(clip.words, clip.startSec, clip.endSec, clip.editedTranscript);
  const groups = groupWordsIntoLines(words, wordsPerGroup);
  const blocks = groups.map((group, idx) => {
    const start = formatSrtTime(group.startSec);
    const end = formatSrtTime(Math.max(group.startSec + 0.05, group.endSec));
    return `${idx + 1}\n${start} --> ${end}\n${group.text}`;
  });
  return blocks.join('\n\n') + '\n';
}

export function triggerTextDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    if (link.parentNode) link.parentNode.removeChild(link);
    URL.revokeObjectURL(url);
  }, 10000);
}

export function slugifyFilename(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'clipforge_clip'
  );
}

export function buildConfigSummary(config: StudioConfig): string {
  const preset = HIGHLIGHT_PRESETS[config.highlightColor];
  return `${config.language} · ${config.framingMode} · ${preset.label}`;
}

export const SAMPLE_PODCAST_TITLE = 'How Solo Creators Build 7-Figure Media Channels in India (Hinglish Podcast)';
export const SAMPLE_PODCAST_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

export const SAMPLE_HINGLISH_SEGMENTS: TranscriptSegment[] = [
  { startSec: 0, endSec: 12, text: 'Aaj ki conversation mein hum baat kar rahe hain ki bina badi team ke ek creator kaise consistent growth build karta hai.' },
  { startSec: 12, endSec: 25, text: 'Log sochte hain expensive camera lene se views aa jayenge, par sach ye hai ki pehle 3 seconds ka hook sab kuch decide karta hai.' },
  { startSec: 25, endSec: 39, text: 'Maine apne pehle 40 videos mein zero growth dekhi kyunki main sirf intro lamba kheench raha tha aur audience swipe kar rahi thi.' },
  { startSec: 39, endSec: 54, text: 'Jis din maine rule banaya — seedha conflict ya bold truth se start karo — ussi hafte meri reel ne 1.8 million organic views cross kiye.' },
  { startSec: 54, endSec: 68, text: 'Agar aapki audio clear nahi hai toh audience 2 second mein chali jayegi. Video thoda average chalega, par bad audio koi tolerate nahi karta.' },
  { startSec: 68, endSec: 84, text: 'Aur editing mein ek secret hai: har 4 se 5 seconds mein frame change ya caption pop hona chahiye taaki retention graph flat rahe.' },
  { startSec: 84, endSec: 102, text: 'Wait, par kya face-tracking aur heavy captions over-editing nahi lagte? Mera manna hai substance pehle hona chahiye.' },
  { startSec: 102, endSec: 118, text: 'Bilkul sahi sawaal hai. Captions energy amplify karte hain, weak script ko save nahi kar sakte. Lekin mobile pe 65 percent log mute pe dekhte hain.' },
  { startSec: 118, endSec: 134, text: 'Toh agar word-by-word captions screen ke bottom safe zone ke upar nahi hain, toh Reels ke buttons aapki punchline chhupa dete hain.' },
  { startSec: 134, endSec: 150, text: 'Bahut creators yehi mistake karte hain — captions neeche chipka dete hain aur phir sochte hain engagement kyun gir gaya.' },
  { startSec: 150, endSec: 168, text: 'Ab baat karte hain monetization ki. Sirf AdSense pe depend rehna sabse bada trap hai agar aapke paas niche audience hai.' },
  { startSec: 168, endSec: 184, text: 'Mere ek client ke sirf 18 hazaar subscribers the, par unke B2B consulting leads mahine mein 6 lakh se upar generate kar rahe the.' },
  { startSec: 184, endSec: 201, text: 'Kyunki wo generic viral dance nahi bana rahe the — wo har long podcast se 5 sharp problem-solving clips nikal kar post kar rahe the.' },
  { startSec: 201, endSec: 218, text: 'Yehi repurposing flywheel hai: ek 45-minute video record karo, AI se best emotional hooks nikalo, aur poore hafte Reels aur Shorts schedule kar do.' },
  { startSec: 218, endSec: 235, text: 'Lekin ek warning — watermarked tools mat use karo. Platform algorithm third-party logo ko turant detect karke reach down kar deta hai.' },
  { startSec: 235, endSec: 252, text: 'Isliye apna clean zero-watermark local workflow rakho. FFmpeg aur Whisper ek baar setup kar lo toh lifetime free export milta hai.' },
  { startSec: 252, endSec: 270, text: 'Aur sabse important mindset: perfection ka wait mat karo. Pehle 100 clips publish karo, data padho, aur har week ek percent improve karo.' },
];
