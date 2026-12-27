import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_POLISH_FILTER_CHAIN,
  buildFfmpegExportArgs,
  buildSplitHalfFilterChain,
  buildSplitTopCropFilter,
  clampExportWindow,
  computeChunkPlan,
  computeMultiClipRangeWindow,
  computeSplitCropRect,
  computeTrimUploadWindow,
  DEFAULT_CHUNK_SIZE_BYTES,
  DEFAULT_TRIM_BUFFER_SEC,
  doesSourceCoverClip,
  estimateTrimmedSegmentBytes,
  extractFfmpegStderrSummary,
  formatBytesCompact,
  formatHttpExportFailureMessage,
  formatSelectedClipIndicesLabel,
  formatUploadLimitError,
  formatUploadProgressBytes,
  formatUploadSizeMb,
  generateAutoZoomKeyframes,
  getSafeVideoExtension,
  getSplitPresetLayout,
  getVideoSpeedTip,
  interpolateChartTrack,
  interpolateFaceTrack,
  isAllowedYouTubeUrl,
  isMissingCachedSourceError,
  isValidChunkIndex,
  isValidClipId,
  isValidSourceId,
  isValidVideoToken,
  isValidYouTubeVideoId,
  isWindowWithinDuration,
  MAX_UPLOAD_BYTES,
  parseTrimOffsetFromFilename,
  resolveClipSource,
  sanitizeChartTrack,
  sanitizeDownloadFilename,
  sanitizeFaceTrack,
  sanitizeScopedClipIds,
  sanitizeSplitLayout,
  selectAssFontForText,
  splitClipsIntoSizedBatches,
} from './exportHelpers.ts';
import { extractFilenameFromContentDisposition } from './exportClient.ts';
import {
  buildJumpCutBadgeAssOverlay,
  buildTradeHudAssOverlay,
  inferTradeHudFromClip,
  sanitizeTradeHud,
} from './hookCard.ts';
import {
  buildStitchedFaceTrack,
  buildStitchedWordsFromTranscript,
  getDeadAirSkippedSec,
  getSegmentCutPoints,
  inferCategoryFromClip,
  mapSourceToStitchedTime,
  mapStitchedToSourceTime,
  sanitizeClipSubSegments,
  sanitizeReelCategory,
  suggestJumpCutSegmentsFromTranscript,
} from './jumpCuts.ts';
import {
  buildWordsFromSegments,
  classifySmartTradingKeyword,
  extractYouTubeVideoId,
  generateAssSubtitle,
  groupWordsIntoLines,
  normalizeClipWords,
  parseRawTranscriptText,
  resyncWordsOnTrim,
} from './subtitles.ts';
import {
  buildHookCardAssOverlay,
  buildPillCaptionAssOverlay,
  buildSplitHookBannerAssOverlay,
  getSplitHookBannerText,
  getSuggestedPillHookFromScript,
  isHookCardActiveForClip,
  sanitizeTopHookCard,
  selectHookCardFont,
  stripEmojiChars,
} from './hookCard.ts';
import {
  analyzeFramesForFaceLock,
  isSkinPixelYCbCr,
  type FrameScanSample,
} from './faceScanner.ts';
import {
  HIGHLIGHT_PRESETS,
  type ViralClip,
} from '../types.ts';

test('selectAssFontForText selects installed fonts per script', () => {
  assert.equal(selectAssFontForText('Pehle 3 seconds ka hook'), 'Noto Sans');
  assert.equal(selectAssFontForText('आज का गोल्ड सेटअप देखो'), 'Noto Sans Devanagari');
  assert.equal(selectAssFontForText('آج کی مارکیٹ اپڈیٹ'), 'Noto Naskh Arabic');
});

test('isValidVideoToken accepts UUIDv4 and rejects traversal', () => {
  assert.equal(isValidVideoToken('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isValidVideoToken('../../etc/passwd'), false);
  assert.equal(isValidVideoToken('not-a-uuid'), false);
  assert.equal(isValidVideoToken(''), false);
});

test('isValidYouTubeVideoId and isAllowedYouTubeUrl block unsafe hosts and schemes', () => {
  assert.equal(isValidYouTubeVideoId('wJK524gqZNE'), true);
  assert.equal(isValidYouTubeVideoId('short'), false);
  assert.equal(isValidYouTubeVideoId('bad;rm -rf '), false);

  assert.equal(isAllowedYouTubeUrl('https://www.youtube.com/api/timedtext?v=wJK524gqZNE'), true);
  assert.equal(isAllowedYouTubeUrl('https://timedtext.youtube.com/track'), true);
  assert.equal(isAllowedYouTubeUrl('http://www.youtube.com/api/timedtext'), false);
  assert.equal(isAllowedYouTubeUrl('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isAllowedYouTubeUrl('https://youtube.com.evil.example/timedtext'), false);
  assert.equal(isAllowedYouTubeUrl('javascript:alert(1)'), false);
});

test('getSafeVideoExtension allows safe video containers only', () => {
  assert.equal(getSafeVideoExtension('stream.MP4'), '.mp4');
  assert.equal(getSafeVideoExtension('recording.mov'), '.mov');
  assert.equal(getSafeVideoExtension('clip.webm'), '.webm');
  assert.equal(getSafeVideoExtension('shell.sh'), null);
  assert.equal(getSafeVideoExtension('video.mp4.exe'), null);
});

test('clampExportWindow keeps valid range or resets when video is shorter than clip timestamp', () => {
  const normal = clampExportWindow(120, 165, 600);
  assert.equal(normal.startSec, 120);
  assert.equal(normal.endSec, 165);
  assert.equal(normal.durationSec, 45);
  assert.equal(normal.adjusted, false);

  const shorterUpload = clampExportWindow(700, 745, 30);
  assert.equal(shorterUpload.startSec, 0);
  assert.equal(shorterUpload.endSec, 30);
  assert.equal(shorterUpload.durationSec, 30);
  assert.equal(shorterUpload.adjusted, true);

  const partialTrim = clampExportWindow(20, 75, 45);
  assert.equal(partialTrim.startSec, 20);
  assert.equal(partialTrim.endSec, 45);
  assert.equal(partialTrim.durationSec, 25);
  assert.equal(partialTrim.adjusted, true);
});

test('buildFfmpegExportArgs creates 9:16 blur-fill graph with PTS reset, audio, and ASS subtitles', () => {
  const args = buildFfmpegExportArgs({
    inputPath: '/tmp/source.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'abc.ass',
    startSec: 12.5,
    durationSec: 30,
    framingMode: 'blur',
    hasAudio: true,
    hasCaption: true,
  });
  const graph = args[args.indexOf('-filter_complex') + 1];
  assert.doesNotMatch(graph, /setpts=PTS-STARTPTS/);
  assert.match(graph, /split=2/);
  assert.match(graph, /boxblur=/);
  assert.match(graph, /force_original_aspect_ratio=decrease/);
  assert.match(graph, /overlay=\(W-w\)\/2:\(H-h\)\/2/);
  assert.match(graph, /ass=abc\.ass/);
  assert.ok(args.includes('aac'));
  assert.ok(args.includes('aresample=async=1:min_hard_comp=0.100000:first_pts=0'));
  assert.ok(!args.includes('-af') || args[args.indexOf('-af') + 1] !== 'asetpts=PTS-STARTPTS');
  assert.ok(args.includes('-vsync'));
  assert.equal(args[args.indexOf('-vsync') + 1], 'cfr');
  assert.ok(!args.includes('-avoid_negative_ts'));
});

test('buildFfmpegExportArgs skips captions when hasCaption is false', () => {
  const args = buildFfmpegExportArgs({
    inputPath: '/tmp/source.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'abc.ass',
    startSec: 0,
    durationSec: 10,
    framingMode: 'blur',
    hasAudio: true,
    hasCaption: false,
  });
  const graph = args[args.indexOf('-filter_complex') + 1];
  assert.doesNotMatch(graph, /ass=/);
  assert.ok(args.includes('aac'));
});

test('normalizeClipWords converts absolute timestamps to clip-relative bounds', () => {
  const words = [
    { word: 'One', startSec: 100, endSec: 101 },
    { word: 'Two', startSec: 101, endSec: 102.5 },
    { word: 'Three', startSec: 102.5, endSec: 105 },
  ];
  const normalized = normalizeClipWords(words, 100, 105, 'One Two Three');
  assert.equal(normalized[0].startSec, 0);
  assert.equal(normalized[2].endSec, 5);
});

test('resyncWordsOnTrim shifts and clamps words cleanly inside trimmed window', () => {
  const words = [
    { word: 'Start', startSec: 0, endSec: 2 },
    { word: 'Middle', startSec: 2, endSec: 4 },
    { word: 'Peak', startSec: 4, endSec: 6 },
    { word: 'End', startSec: 6, endSec: 8 },
  ];
  const trimmed = resyncWordsOnTrim(10, 18, 12, 16, words, 'Start Middle Peak End');
  assert.equal(trimmed.words[0].word, 'Middle');
  assert.equal(trimmed.words[0].startSec, 0);
  assert.equal(trimmed.words[trimmed.words.length - 1].endSec, 4);
  assert.equal(trimmed.editedTranscript, 'Middle Peak');
});

test('buildWordsFromSegments produces strictly clip-relative monotonic timestamps', () => {
  const segments = [
    { startSec: 50, endSec: 54, text: 'First spoken line' },
    { startSec: 54, endSec: 58, text: 'Second line here' },
  ];
  const words = buildWordsFromSegments(segments, 50, 58, '');
  assert.equal(words.length, 6);
  assert.equal(words[0].startSec, 0);
  assert.equal(words[words.length - 1].endSec, 8);
  for (let i = 1; i < words.length; i++) {
    assert.ok(words[i].startSec >= words[i - 1].endSec);
  }
});

test('generateAssSubtitle respects highlightWords=false and Devanagari font', () => {
  const clip: ViralClip = {
    id: 'c1',
    startSec: 0,
    endSec: 10,
    title: 'Gold Breakout',
    hookLine: 'आज का सेटअप',
    viralityScore: 9,
    reason: 'Clear entry rule',
    editedTranscript: 'आज का गोल्ड सेटअप देखो {override}',
    words: [],
    speakerStyle: 'two_speaker',
  };
  const popAss = generateAssSubtitle(clip, 'yellow', 280, 4, undefined, true);
  assert.match(popAss, /\\fscx112/);
  assert.match(popAss, /Noto Sans Devanagari/);
  assert.match(popAss, /\(override\)/);

  const plainAss = generateAssSubtitle(clip, 'yellow', 280, 4, undefined, false);
  assert.doesNotMatch(plainAss, /\\fscx112/);
  assert.equal(groupWordsIntoLines(clip.words, 4).length, 0);
});

test('extractFilenameFromContentDisposition decodes filename headers safely', () => {
  assert.equal(
    extractFilenameFromContentDisposition('attachment; filename="gold_9x16.mp4"', 'fallback.mp4'),
    'gold_9x16.mp4'
  );
  assert.equal(
    extractFilenameFromContentDisposition(
      "attachment; filename=\"fallback.mp4\"; filename*=UTF-8''gold%20clip_9x16.mp4",
      'default.mp4'
    ),
    'gold clip_9x16.mp4'
  );
  assert.equal(extractFilenameFromContentDisposition(null, 'fallback.mp4'), 'fallback.mp4');
});

test('sanitizeDownloadFilename and parseRawTranscriptText work cleanly', () => {
  assert.equal(sanitizeDownloadFilename('../Gold Setup!! 100%'), 'gold_setup_100');
  assert.equal(formatBytesCompact(5 * 1024 * 1024), '5.0 MB');
  const raw = '0:022 secondsPehle 3 seconds mein hook\n0:1212 secondsChart breakout confirm';
  const segs = parseRawTranscriptText(raw);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].startSec, 2);
});

test('computeChunkPlan and isValidChunkIndex enforce safe bounds', () => {
  const plan = computeChunkPlan(45 * 1024 * 1024, DEFAULT_CHUNK_SIZE_BYTES);
  assert.equal(plan.chunkSize, 20 * 1024 * 1024);
  assert.equal(plan.totalChunks, 3);
  assert.equal(isValidChunkIndex(0, plan.totalChunks), true);
  assert.equal(isValidChunkIndex(2, plan.totalChunks), true);
  assert.equal(isValidChunkIndex(3, plan.totalChunks), false);
  assert.equal(isValidChunkIndex(-1, plan.totalChunks), false);
  assert.equal(isValidChunkIndex(1.5, plan.totalChunks), false);
  assert.equal(DEFAULT_TRIM_BUFFER_SEC, 2);
});

test('computeTrimUploadWindow adds buffer and keeps clip offsets aligned', () => {
  const win = computeTrimUploadWindow(120, 165, 600, 8);
  assert.equal(win.startSec, 112);
  assert.equal(win.endSec, 173);
  assert.equal(win.durationSec, 61);
  assert.equal(win.clipStartOffsetSec, 8);
  assert.equal(win.clipEndOffsetSec, 53);

  const clamped = computeTrimUploadWindow(2, 12, 15, 8);
  assert.equal(clamped.startSec, 0);
  assert.equal(clamped.endSec, 15);
  assert.equal(clamped.clipStartOffsetSec, 2);
});

test('formatUploadLimitError produces clear plain-language 413 messages', () => {
  assert.equal(formatUploadSizeMb(42 * 1024 * 1024), '42.0 MB');
  const proxyMsg = formatUploadLimitError({
    status: 413,
    fileSizeBytes: 50 * 1024 * 1024,
    maxUploadBytes: MAX_UPLOAD_BYTES,
    proxyLimitBytes: 28 * 1024 * 1024,
  });
  assert.match(proxyMsg, /HTTP 413/);
  assert.match(proxyMsg, /50\.0 MB/);
  assert.match(proxyMsg, /Trim Clip Window to Upload/);

  const maxMsg = formatUploadLimitError({
    status: 413,
    fileSizeBytes: 2560 * 1024 * 1024,
    maxUploadBytes: MAX_UPLOAD_BYTES,
  });
  assert.match(maxMsg, /2560\.0 MB/);
  assert.match(maxMsg, /2048\.0 MB/);
});

test('doesSourceCoverClip isolates trimmed single-clip upload to its target clip', () => {
  const clip1 = { id: 'clip_1_120', startSec: 120, endSec: 165 };
  const clip2 = { id: 'clip_2_600', startSec: 600, endSec: 645 };
  const clip3 = { id: 'clip_3_1791', startSec: 1791, endSec: 1866 }; // 29:51 - 31:06
  const clip4 = { id: 'clip_4_2700', startSec: 2700, endSec: 2750 };

  const trimmedClip3 = {
    durationSec: 91,
    sizeBytes: 28 * 1024 * 1024,
    sourceOffsetSec: 1783, // 29:43 (-8s buffer)
    coveredEndSec: 1874, // 31:14 (+8s buffer)
    isTrimmedSegment: true,
    sourceKind: 'trimmed_clip' as const,
    scopedClipIds: [clip3.id],
  };

  assert.equal(doesSourceCoverClip(trimmedClip3, clip3), true);
  assert.equal(doesSourceCoverClip(trimmedClip3, clip1), false);
  assert.equal(doesSourceCoverClip(trimmedClip3, clip2), false);
  assert.equal(doesSourceCoverClip(trimmedClip3, clip4), false);

  // Even without scopedClipIds (e.g. re-attached trimmed filename), timestamp bounds isolate clip 3
  const reattachedTrim = { ...trimmedClip3, scopedClipIds: undefined };
  assert.equal(doesSourceCoverClip(reattachedTrim, clip3), true);
  assert.equal(doesSourceCoverClip(reattachedTrim, clip1), false);
  assert.equal(doesSourceCoverClip(reattachedTrim, clip4), false);
});

test('resolveClipSource prioritizes dedicated clip upload and flags missing clips cleanly', () => {
  const clip1 = { id: 'clip_1_120', startSec: 120, endSec: 165 };
  const clip3 = { id: 'clip_3_1791', startSec: 1791, endSec: 1866 };
  const clip4 = { id: 'clip_4_2700', startSec: 2700, endSec: 2750 };

  const trimmedClip3: import('./exportHelpers.ts').SourceCoverageDescriptor = {
    durationSec: 91,
    sizeBytes: 24 * 1024 * 1024,
    sourceOffsetSec: 1783,
    coveredEndSec: 1874,
    isTrimmedSegment: true,
    sourceKind: 'trimmed_clip',
    scopedClipIds: [clip3.id],
  };

  // Only clip #3 trimmed is attached
  const r3 = resolveClipSource(clip3, null, { [clip3.id]: trimmedClip3 });
  assert.equal(r3.status, 'ready_trimmed');
  assert.equal(r3.relStartSec, 8);
  assert.equal(r3.relEndSec, 83);

  const r1 = resolveClipSource(clip1, null, { [clip3.id]: trimmedClip3 });
  assert.equal(r1.status, 'needs_source');
  assert.equal(r1.source, null);
  assert.match(r1.reason, /Needs full video or clip upload/);

  // Oversize full source (>2 GB) keeps clip #3 ready via its trimmed upload, flags others as oversize_full
  const oversizeFull: import('./exportHelpers.ts').SourceCoverageDescriptor = {
    durationSec: 4920,
    sizeBytes: 2.5 * 1024 * 1024 * 1024,
    sourceOffsetSec: 0,
    sourceKind: 'full',
  };
  assert.equal(resolveClipSource(clip3, oversizeFull, { [clip3.id]: trimmedClip3 }).status, 'ready_trimmed');
  assert.equal(resolveClipSource(clip1, oversizeFull, { [clip3.id]: trimmedClip3 }).status, 'oversize_full');
  assert.equal(resolveClipSource(clip4, oversizeFull, { [clip3.id]: trimmedClip3 }).status, 'oversize_full');

  // Full source within 2 GB marks all ready without trimming
  const validFull: import('./exportHelpers.ts').SourceCoverageDescriptor = {
    ...oversizeFull,
    sizeBytes: 1.4 * 1024 * 1024 * 1024,
  };
  assert.equal(resolveClipSource(clip1, validFull, {}).status, 'ready_full');
  assert.equal(resolveClipSource(clip3, validFull, {}).status, 'ready_full');
  assert.equal(resolveClipSource(clip4, validFull, {}).status, 'ready_full');
});

test('computeMultiClipRangeWindow spans missing clips with buffer and estimates size', () => {
  const clips = [
    { id: 'c2', startSec: 600, endSec: 650 },
    { id: 'c1', startSec: 120, endSec: 165 },
  ];
  const range = computeMultiClipRangeWindow(clips, 3600, 8, MAX_UPLOAD_BYTES);
  assert.ok(range);
  assert.equal(range.startSec, 112);
  assert.equal(range.endSec, 658);
  assert.equal(range.durationSec, 546);
  assert.equal(range.exceedsMaxUpload, false);
  assert.ok(estimateTrimmedSegmentBytes(546) < MAX_UPLOAD_BYTES);

  // Very long span (2 hours at ~2.6 Mbps) flags exceedsMaxUpload
  const hugeRange = computeMultiClipRangeWindow(
    [
      { id: 'c1', startSec: 10, endSec: 50 },
      { id: 'c4', startSec: 16000, endSec: 16060 },
    ],
    18000,
    8,
    MAX_UPLOAD_BYTES
  );
  assert.ok(hugeRange);
  assert.equal(hugeRange.exceedsMaxUpload, true);
});

test('parseTrimOffsetFromFilename, isWindowWithinDuration, and clip ID sanitizers work safely', () => {
  assert.deepEqual(parseTrimOffsetFromFilename('live_stream_trim_1783s_1874s.webm'), {
    startSec: 1783,
    endSec: 1874,
  });
  assert.equal(parseTrimOffsetFromFilename('regular_video.mp4'), null);

  assert.equal(isWindowWithinDuration(8, 83, 91), true);
  assert.equal(isWindowWithinDuration(100, 150, 91), false);
  assert.equal(isWindowWithinDuration(0, 92.5, 91, 2.0), true);

  assert.equal(isValidClipId('clip_3_1791'), true);
  assert.equal(isValidClipId('../bad'), false);
  assert.deepEqual(sanitizeScopedClipIds(['clip_1', 'clip_1', '../evil', 'clip_3_1791']), [
    'clip_1',
    'clip_3_1791',
  ]);
});

test('sanitizeTopHookCard enforces caps, badge enum, bullet limit, and preserves Hindi/Urdu', () => {
  const sanitized = sanitizeTopHookCard({
    eyebrow: '  Trading   Essentials • Risk  ',
    headline: 'Stop trading small time frames!',
    bullets: ['• 1M, 3M, 5M se bacho', '- Minimum lot & strict RR', 'Extra third bullet dropped'],
    callout: 'Chhote time frame pe trades yaad nahi rahenge!',
    badge: 'invalid_badge',
    enabled: false,
  });
  assert.equal(sanitized.eyebrow, 'Trading Essentials • Risk');
  assert.equal(sanitized.bullets.length, 2);
  assert.equal(sanitized.bullets[0], '1M, 3M, 5M se bacho');
  assert.equal(sanitized.bullets[1], 'Minimum lot & strict RR');
  assert.equal(sanitized.badge, 'alert_red');
  assert.equal(sanitized.enabled, false);

  const hindi = sanitizeTopHookCard({
    eyebrow: 'ट्रेडिंग टिप्स',
    headline: 'आज का गोल्ड सेटअप',
    bullets: ['स्टॉप लॉस हमेशा लगाओ'],
    callout: 'डिसिप्लिन सबसे जरूरी है',
    badge: 'dot_amber',
  });
  assert.equal(selectHookCardFont(hindi.headline), 'Noto Sans Devanagari');
  assert.equal(hindi.badge, 'dot_amber');

  const urdu = sanitizeTopHookCard({
    eyebrow: 'مارکیٹ اپڈیٹ',
    headline: 'آج کا گولڈ سیٹ اپ',
    bullets: ['صبر کے ساتھ ٹریڈ کریں'],
    callout: 'رسک مینجمنٹ ضروری ہے',
    badge: 'dot_teal',
  });
  assert.equal(selectHookCardFont(urdu.headline), 'Noto Naskh Arabic');
  assert.equal(urdu.badge, 'dot_teal');
});

test('isHookCardActiveForClip honors per-clip override and empty content guards', () => {
  const card = {
    eyebrow: 'RISK',
    headline: 'Protect Capital',
    bullets: ['Use 1% risk'],
    callout: 'Stay consistent',
    badge: 'alert_red' as const,
  };
  assert.equal(isHookCardActiveForClip({ hookCard: undefined }, true), false);
  assert.equal(
    isHookCardActiveForClip(
      { hookCard: { eyebrow: '', headline: '', bullets: [], callout: '' } },
      true
    ),
    false
  );
  assert.equal(isHookCardActiveForClip({ hookCard: card }, true), true);
  assert.equal(isHookCardActiveForClip({ hookCard: card }, false), false);
  assert.equal(isHookCardActiveForClip({ hookCard: { ...card, enabled: false } }, true), false);
  assert.equal(isHookCardActiveForClip({ hookCard: { ...card, enabled: true } }, false), true);
});

test('buildHookCardAssOverlay generates 1080x1920 ASS vector card safely for English, Hindi, and Urdu', () => {
  const enAss = buildHookCardAssOverlay(
    {
      eyebrow: 'TRADING ESSENTIALS • RISK MANAGEMENT',
      headline: 'STOP TRADING SMALL TIME FRAMES! {inj}',
      bullets: ['1M, 3M, 5M SE BACHO', 'MINIMUM LOT • STRICT RR'],
      callout: 'CHHOTE TIME FRAME PE TRADES YAAD NAHI RAHENGE!',
      badge: 'alert_red',
    },
    35,
    'blur',
    'yellow'
  );
  assert.match(enAss, /PlayResX: 1080/);
  assert.match(enAss, /PlayResY: 1920/);
  assert.match(enAss, /TRADING ESSENTIALS • RISK MANAGEMENT/);
  assert.match(enAss, /STOP TRADING SMALL TIME FRAMES! \(INJ\)/);
  assert.match(enAss, /\\p1/);
  assert.doesNotMatch(enAss, /🛑/);

  const hiAss = buildHookCardAssOverlay(
    {
      eyebrow: 'ट्रेडिंग टिप्स',
      headline: 'आज का गोल्ड सेटअप',
      bullets: ['स्टॉप लॉस लगाओ'],
      callout: 'डिसिप्लिन रखो',
      badge: 'dot_amber',
    },
    20,
    'blur',
    'yellow'
  );
  assert.match(hiAss, /Noto Sans Devanagari/);

  const urAss = buildHookCardAssOverlay(
    {
      eyebrow: 'مارکیٹ اپڈیٹ',
      headline: 'آج کی مارکیٹ اپڈیٹ',
      bullets: ['صبر کریں'],
      callout: 'رسک کنٹرول رکھیں',
      badge: 'dot_teal',
    },
    20,
    'crop',
    'teal'
  );
  assert.match(urAss, /Noto Naskh Arabic/);
  assert.match(urAss, /\\an6/);
});

test('buildFfmpegExportArgs chains sanitized Top Hook Card ASS overlay before captions', () => {
  const withBoth = buildFfmpegExportArgs({
    inputPath: '/tmp/source.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap_1.ass',
    hookCardAssFilename: 'hook_1.ass;rm',
    hasHookCard: true,
    startSec: 0,
    durationSec: 30,
    framingMode: 'blur',
    hasAudio: true,
    hasCaption: true,
  });
  const graphBoth = withBoth[withBoth.indexOf('-filter_complex') + 1];
  assert.match(graphBoth, /,ass=hook_1\.assrm,ass=cap_1\.ass\[outv\]/);
  assert.doesNotMatch(graphBoth, /hook_1\.ass;rm/);

  const withoutHook = buildFfmpegExportArgs({
    inputPath: '/tmp/source.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap_1.ass',
    hookCardAssFilename: 'hook_1.ass',
    hasHookCard: false,
    startSec: 0,
    durationSec: 30,
    framingMode: 'blur',
    hasAudio: true,
    hasCaption: true,
  });
  const graphNoHook = withoutHook[withoutHook.indexOf('-filter_complex') + 1];
  assert.doesNotMatch(graphNoHook, /hook_1\.ass/);
  assert.match(graphNoHook, /,ass=cap_1\.ass\[outv\]/);
});

test('formatUploadProgressBytes formats MB/GB progress and clamps loaded <= total', () => {
  assert.equal(
    formatUploadProgressBytes(16 * 1024 * 1024, 128 * 1024 * 1024),
    '16.0 / 128.0 MB'
  );
  assert.equal(
    formatUploadProgressBytes(150 * 1024 * 1024, 100 * 1024 * 1024),
    '100.0 / 100.0 MB'
  );
  assert.equal(
    formatUploadProgressBytes(512 * 1024 * 1024, 2 * 1024 * 1024 * 1024),
    '0.50 / 2.00 GB'
  );
});

test('formatSelectedClipIndicesLabel builds compact index ranges', () => {
  const all = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
  assert.equal(formatSelectedClipIndicesLabel(['c1', 'c2', 'c3', 'c4'], all), '#1–#4');
  assert.equal(formatSelectedClipIndicesLabel(['c1', 'c3', 'c5'], all), '#1, #3, #5');
  assert.equal(formatSelectedClipIndicesLabel(['c2'], all), '#2');
  assert.equal(formatSelectedClipIndicesLabel(['c1', 'c2', 'c4', 'c5'], all), '#1–#2, #4–#5');
  assert.equal(formatSelectedClipIndicesLabel([], all), 'none');
});

test('splitClipsIntoSizedBatches splits wide spans into <=maxUploadBytes batches and flags single oversize clips', () => {
  const clips = [
    { id: 'c3', startSec: 2600, endSec: 2660 },
    { id: 'c1', startSec: 60, endSec: 120 },
    { id: 'c2', startSec: 200, endSec: 260 },
    { id: 'c4', startSec: 2800, endSec: 2860 },
  ];
  // With a 600 MB cap, 2600s spans split cleanly into 2 batches
  const batches600 = splitClipsIntoSizedBatches(clips, 3600, 8, 600 * 1024 * 1024);
  assert.equal(batches600.length, 2);
  assert.deepEqual(batches600[0].clipIds, ['c1', 'c2']);
  assert.deepEqual(batches600[1].clipIds, ['c3', 'c4']);

  // With the 2 GB cap, ultra-wide 3-hour spans split into <= MAX_UPLOAD_BYTES batches
  const wideClips = [
    { id: 'w1', startSec: 60, endSec: 120 },
    { id: 'w2', startSec: 9600, endSec: 9660 },
  ];
  const batches2g = splitClipsIntoSizedBatches(wideClips, 12000, 8, MAX_UPLOAD_BYTES);
  assert.equal(batches2g.length, 2);
  assert.equal(batches2g[0].exceedsMaxUpload, false);
  assert.equal(batches2g[1].exceedsMaxUpload, false);
  assert.ok(batches2g[0].estimatedBytes <= MAX_UPLOAD_BYTES);
  assert.ok(batches2g[1].estimatedBytes <= MAX_UPLOAD_BYTES);

  // Single clip spanning longer than a tiny cap stays alone and marked exceedsMaxUpload
  const tinyBatches = splitClipsIntoSizedBatches(
    [{ id: 'big', startSec: 0, endSec: 200 }],
    300,
    8,
    5 * 1024 * 1024
  );
  assert.equal(tinyBatches.length, 1);
  assert.deepEqual(tinyBatches[0].clipIds, ['big']);
  assert.equal(tinyBatches[0].exceedsMaxUpload, true);
});

test('buildFfmpegExportArgs uses fast quarter-res blur pass, superfast preset, and optional HW encoders', () => {
  const cpuArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    startSec: 0,
    durationSec: 20,
    framingMode: 'blur',
    hasAudio: true,
    hasCaption: true,
  });
  const graph = cpuArgs[cpuArgs.indexOf('-filter_complex') + 1];
  assert.match(graph, /scale=270:480/);
  assert.match(graph, /boxblur=luma_radius=10/);
  assert.ok(cpuArgs.includes('-threads'));
  assert.equal(cpuArgs[cpuArgs.indexOf('-preset') + 1], 'superfast');

  const nvencArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    startSec: 0,
    durationSec: 20,
    framingMode: 'blur',
    hasAudio: false,
    hasCaption: false,
    videoEncoder: 'h264_nvenc',
  });
  assert.equal(nvencArgs[nvencArgs.indexOf('-c:v') + 1], 'h264_nvenc');
  assert.ok(nvencArgs.includes('-an'));

  const vaapiArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    startSec: 0,
    durationSec: 20,
    framingMode: 'crop',
    hasAudio: true,
    hasCaption: false,
    videoEncoder: 'h264_vaapi',
    vaapiDevice: '/dev/dri/renderD128',
  });
  assert.equal(vaapiArgs[vaapiArgs.indexOf('-vaapi_device') + 1], '/dev/dri/renderD128');
  assert.match(vaapiArgs[vaapiArgs.indexOf('-filter_complex') + 1], /format=nv12,hwupload/);
});

test('getVideoSpeedTip warns on 1080p or large files and stays quiet on compact 720p', () => {
  assert.equal(getVideoSpeedTip(1280, 720, 45 * 1024 * 1024).shouldWarn, false);

  const hdTip = getVideoSpeedTip(1920, 1080, 80 * 1024 * 1024);
  assert.equal(hdTip.shouldWarn, true);
  assert.equal(hdTip.isHighRes, true);
  assert.match(hdTip.message, /720p/);

  const bigTip = getVideoSpeedTip(1280, 720, 220 * 1024 * 1024);
  assert.equal(bigTip.shouldWarn, true);
  assert.equal(bigTip.isLargeFile, true);
  assert.match(bigTip.message, /720p/);
});

test('sanitizeSplitLayout clamps offsets/zoom and presets return valid configs', () => {
  const clamped = sanitizeSplitLayout({
    topX: -2,
    topY: 4,
    topZoom: 99,
    bottomX: 0.25,
    bottomY: 0.75,
    bottomZoom: 0.1,
    stripSourceUi: false,
    showDivider: false,
  });
  assert.equal(clamped.topX, 0);
  assert.equal(clamped.topY, 1);
  assert.equal(clamped.topZoom, 3.5);
  assert.equal(clamped.bottomX, 0.25);
  assert.equal(clamped.bottomY, 0.75);
  assert.equal(clamped.bottomZoom, 1);
  assert.equal(clamped.stripSourceUi, false);
  assert.equal(clamped.showDivider, false);

  const reel = getSplitPresetLayout('reel_clean');
  assert.equal(reel.stripSourceUi, true);
  assert.equal(reel.showDivider, true);
  const camBl = getSplitPresetLayout('cam_bl');
  assert.ok(camBl.topX < 0.3 && camBl.topY > 0.6);
});

test('computeSplitCropRect strips portrait phone/Reels UI cleanly and outputs even bounded ints', () => {
  const strippedTop = computeSplitCropRect(1080, 1920, 'top', getSplitPresetLayout('reel_clean'));
  const strippedBot = computeSplitCropRect(1080, 1920, 'bottom', getSplitPresetLayout('reel_clean'));
  assert.ok(strippedTop.w % 2 === 0 && strippedTop.h % 2 === 0);
  assert.ok(strippedTop.x % 2 === 0 && strippedTop.y % 2 === 0);
  assert.ok(strippedBot.w % 2 === 0 && strippedBot.h % 2 === 0);
  assert.ok(strippedBot.x % 2 === 0 && strippedBot.y % 2 === 0);
  // Top safe area skips phone status bar / Reels header
  assert.ok(strippedTop.y >= Math.floor(1920 * 0.09));
  // Bottom safe area excludes right-side Instagram icons & bottom comment bar
  assert.ok(strippedBot.x + strippedBot.w <= Math.ceil(1080 * 0.85));
  assert.ok(strippedBot.y + strippedBot.h <= Math.ceil(1920 * 0.78));

  const fullPortrait = computeSplitCropRect(1080, 1920, 'bottom', {
    ...getSplitPresetLayout('center'),
    stripSourceUi: false,
  });
  assert.ok(fullPortrait.w <= 1080 && fullPortrait.h <= 1920);

  const landscape = computeSplitCropRect(1920, 1080, 'top', getSplitPresetLayout('reel_clean'));
  assert.ok(landscape.x >= 0 && landscape.y >= 0);
  assert.ok(landscape.x + landscape.w <= 1920 && landscape.y + landscape.h <= 1080);
});

test('stripEmojiChars removes raw emojis so ASS overlays never produce tofu boxes', () => {
  assert.equal(stripEmojiChars('MAYANK BHAI IGNORE NHI KIYA 😂🔥'), 'MAYANK BHAI IGNORE NHI KIYA');
  const banner = buildSplitHookBannerAssOverlay(
    'MAYANK BHAI IGNORE NHI KIYA 😂',
    25,
    'yellow',
    'dot_amber'
  );
  assert.match(banner, /PlayResX: 1080/);
  assert.match(banner, /Noto Sans/);
  assert.doesNotMatch(banner, /😂/);
  assert.match(banner, /\\p1/);

  const hindiBanner = buildSplitHookBannerAssOverlay('आज का बड़ा सेटअप 🚀', 15, 'teal', 'alert_red');
  assert.match(hindiBanner, /Noto Sans Devanagari/);
  assert.doesNotMatch(hindiBanner, /🚀/);
});

test('buildPillCaptionAssOverlay handles static override and live synced word groups', () => {
  const staticAss = buildPillCaptionAssOverlay({
    durationSec: 20,
    highlightKey: 'yellow',
    position: 'center',
    staticPillText: 'MAINE AAPKO DM KIYA HAI 😂',
    badge: 'dot_amber',
  });
  assert.match(staticAss, /MAINE AAPKO DM KIYA HAI/);
  assert.doesNotMatch(staticAss, /😂/);
  assert.match(staticAss, /\\3c&HFFFFFF&/);

  const livePopAss = buildPillCaptionAssOverlay({
    durationSec: 12,
    highlightKey: 'teal',
    position: 'center',
    words: [
      { word: 'Gold', startSec: 0, endSec: 1 },
      { word: 'breakout', startSec: 1, endSec: 2 },
      { word: 'now', startSec: 2, endSec: 3 },
    ],
    highlightWords: true,
    wordsPerGroup: 4,
  });
  assert.match(livePopAss, /\\c&H/);

  const livePlainAss = buildPillCaptionAssOverlay({
    durationSec: 12,
    highlightKey: 'teal',
    position: 'lower',
    safeMarginPx: 280,
    words: [
      { word: 'Gold', startSec: 0, endSec: 1 },
      { word: 'breakout', startSec: 1, endSec: 2 },
    ],
    highlightWords: false,
  });
  assert.doesNotMatch(livePlainAss, /\\c&H/);

  assert.equal(
    getSplitHookBannerText({
      title: 'Fallback Title',
      hookLine: 'Hook Line Winner',
      splitHookBannerText: '',
    }),
    'Hook Line Winner'
  );
  assert.ok(
    getSuggestedPillHookFromScript({
      editedTranscript: 'Yeh trade sirf liquidity sweep ke baad lo.',
      hookLine: '',
    }).length > 0
  );
});

test('buildFfmpegExportArgs builds single-pass split_50_50 vstack graph with divider and pill ASS', () => {
  const args = buildFfmpegExportArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    hookCardAssFilename: 'hook.ass',
    pillAssFilename: 'pill.ass',
    hasHookCard: true,
    hasPillOverlay: true,
    hasCaption: true,
    startSec: 0,
    durationSec: 20,
    framingMode: 'split_50_50',
    splitLayout: getSplitPresetLayout('reel_clean'),
    sourceWidth: 1080,
    sourceHeight: 1920,
    hasAudio: true,
  });
  const graph = args[args.indexOf('-filter_complex') + 1];
  assert.match(graph, /split=2\[top_in\]\[bot_in\]/);
  assert.match(graph, /vstack=inputs=2/);
  assert.match(graph, /drawbox=x=0:y=958:w=1080:h=4/);
  assert.match(graph, /,ass=hook\.ass,ass=pill\.ass,ass=cap\.ass\[outv\]/);

  const noDividerArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    startSec: 0,
    durationSec: 20,
    framingMode: 'split_50_50',
    splitLayout: { ...getSplitPresetLayout('center'), showDivider: false },
    hasAudio: false,
    hasCaption: false,
  });
  const noDivGraph = noDividerArgs[noDividerArgs.indexOf('-filter_complex') + 1];
  assert.match(noDivGraph, /vstack=inputs=2/);
  assert.doesNotMatch(noDivGraph, /drawbox=/);
  assert.ok(noDividerArgs.includes('-an'));
});

test('extractYouTubeVideoId accepts live, shorts, watch, embed, v, and youtu.be URLs', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/live/7ZA2RdyOh28'), '7ZA2RdyOh28');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/live/7ZA2RdyOh28?si=abc123'), '7ZA2RdyOh28');
  assert.equal(extractYouTubeVideoId('https://m.youtube.com/live/7ZA2RdyOh28'), '7ZA2RdyOh28');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=7ZA2RdyOh28'), '7ZA2RdyOh28');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/7ZA2RdyOh28'), '7ZA2RdyOh28');
  assert.equal(extractYouTubeVideoId('https://youtu.be/7ZA2RdyOh28?t=30'), '7ZA2RdyOh28');
  assert.equal(extractYouTubeVideoId('https://www.youtube-nocookie.com/embed/7ZA2RdyOh28'), '7ZA2RdyOh28');
  assert.equal(extractYouTubeVideoId('https://example.com/not-youtube'), null);
});

test('cam_tl preset, sanitizeFaceTrack, interpolateFaceTrack, and dynamic FFmpeg crop expression work accurately', () => {
  const camTl = getSplitPresetLayout('cam_tl');
  assert.ok(camTl.topX < 0.2 && camTl.topY < 0.2 && camTl.topZoom >= 2.0);
  assert.ok(camTl.bottomX > 0.5);

  const track = sanitizeFaceTrack([
    { t: 10, topX: 0.9, topY: 0.8, topZoom: 2.2 },
    { t: 0, topX: 0.2, topY: 0.2, topZoom: 2.2 },
    { t: 5, topX: 0.55, topY: 0.5, topZoom: 2.2 },
  ], 20);
  assert.equal(track[0].t, 0);
  assert.equal(track[2].t, 10);

  const mid = interpolateFaceTrack(track, 2.5, camTl);
  assert.ok(mid.topX > 0.2 && mid.topX < 0.55);

  const dynamicCrop = buildSplitTopCropFilter(1280, 720, getSplitPresetLayout('center'), track, 20);
  assert.match(dynamicCrop, /crop=\d+:\d+:x='if\(lte\(t,/);

  const staticCrop = buildSplitTopCropFilter(
    1280,
    720,
    getSplitPresetLayout('cam_br'),
    [
      { t: 0, topX: 0.9, topY: 0.9, topZoom: 2.2 },
      { t: 5, topX: 0.901, topY: 0.9, topZoom: 2.2 },
    ],
    10
  );
  assert.match(staticCrop, /^crop=\d+:\d+:\d+:\d+$/);
});

test('analyzeFramesForFaceLock detects Cam BR webcam over dark candlestick chart and avoids duplicating it into bottom half', () => {
  assert.ok(isSkinPixelYCbCr(198, 146, 114) > 0.5); // warm medium skin tone
  assert.equal(isSkinPixelYCbCr(14, 18, 26), 0); // dark chart background
  assert.equal(isSkinPixelYCbCr(20, 210, 120), 0); // green bullish candle
  assert.equal(isSkinPixelYCbCr(230, 35, 35), 0); // neon red bearish candle

  const w = 160;
  const h = 90;
  const makeFrame = (t: number, shiftX: number): FrameScanSample => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        // Default dark trading chart background
        let r = 13;
        let g = 18;
        let b = 26;
        // Add bright green/red candlesticks across center & left
        if (x >= 24 && x <= 96 && (x % 8 === 0 || x % 8 === 1) && y >= 16 && y <= 74) {
          if (x % 16 === 0) {
            r = 22;
            g = 195;
            b = 115;
          } else {
            r = 225;
            g = 40;
            b = 45;
          }
        }
        // Synthetic bottom-right webcam box with speaker face skin tones & slight movement
        if (x >= 118 && x <= 156 && y >= 54 && y <= 88) {
          r = 55;
          g = 52;
          b = 62;
          const fx = x - (137 + shiftX);
          const fy = y - 69;
          if (fx * fx + fy * fy <= 8 * 8) {
            r = 200;
            g = 148;
            b = 116;
          }
        }
        rgba[p] = r;
        rgba[p + 1] = g;
        rgba[p + 2] = b;
        rgba[p + 3] = 255;
      }
    }
    return { t, width: w, height: h, rgba };
  };

  const samples = [makeFrame(0, 0), makeFrame(4, 1), makeFrame(8, -1), makeFrame(12, 0)];
  const result = analyzeFramesForFaceLock(samples, 1280, 720);
  assert.equal(result.status, 'locked');
  assert.equal(result.zone, 'cam_br');
  assert.ok(result.layout.topBounds, 'topBounds should isolate the detected webcam box');
  assert.ok(result.layout.topBounds.x >= 0.65 && result.layout.topBounds.y >= 0.52);
  // Rendered crop on 1280x720 must stay strictly inside the webcam region without leaking chart bars
  const topRect = computeSplitCropRect(1280, 720, 'top', result.layout);
  assert.ok(topRect.x >= 1280 * 0.68, `Expected topRect.x (${topRect.x}) inside Cam BR webcam box`);
  assert.ok(topRect.y >= 720 * 0.52, `Expected topRect.y (${topRect.y}) inside Cam BR webcam box`);
  assert.ok(topRect.w <= 420 && topRect.h <= 380);
  // Bottom half should shift/crop away from Cam BR so the chart dominates cleanly
  assert.ok(result.layout.bottomX < 0.5 || Boolean(result.layout.bottomBounds));
  assert.ok(result.confidence > 0.5);
});

test('sanitizeReelCategory and inferCategoryFromClip classify all 4 trading Reel categories', () => {
  assert.equal(sanitizeReelCategory('Trade Execution'), 'trade_execution');
  assert.equal(sanitizeReelCategory('psychology-mindset'), 'psychology_mindset');
  assert.equal(sanitizeReelCategory('breakdown'), 'trade_breakdown');
  assert.equal(sanitizeReelCategory('highlights'), 'best_moments');
  assert.equal(sanitizeReelCategory('unknown_value', 'trade_breakdown'), 'trade_breakdown');

  assert.equal(
    inferCategoryFromClip({
      title: 'Gold Entry to TP Hit',
      hookLine: 'Stop loss trailed after entry filled',
      reason: '',
      editedTranscript: 'Take profit booked cleanly.',
    }),
    'trade_execution'
  );
  assert.equal(
    inferCategoryFromClip({
      title: 'Stop Revenge Trading',
      hookLine: 'Drawdown control saves your account',
      reason: '',
      editedTranscript: 'Discipline and patience over FOMO.',
    }),
    'psychology_mindset'
  );
  assert.equal(
    inferCategoryFromClip({
      title: '1:4 R:R Setup Logic',
      hookLine: 'Liquidity sweep with BOS invalidation',
      reason: '',
      editedTranscript: 'Structure confirmation before entry.',
    }),
    'trade_breakdown'
  );
  assert.equal(
    inferCategoryFromClip({
      title: 'Wild Live Chat Reaction',
      hookLine: 'Nobody expected that comeback!',
      reason: '',
      editedTranscript: 'What a crazy stream moment.',
    }),
    'best_moments'
  );
});

test('sanitizeClipSubSegments preserves user reorder, dedupes IDs, and caps count/duration', () => {
  const segs = sanitizeClipSubSegments([
    { id: 'dup', startSec: 120, endSec: 135, label: 'TP Hit' },
    { id: 'dup', startSec: 30, endSec: 45, label: 'Entry' },
    { id: 'tiny', startSec: 50, endSec: 50.2, label: 'Skip' },
  ]);
  assert.equal(segs.length, 2);
  // Preserves user order (TP Hit first) rather than sorting chronologically
  assert.equal(segs[0].startSec, 120);
  assert.equal(segs[1].startSec, 30);
  assert.notEqual(segs[0].id, segs[1].id);

  // Enforces max 8 segments
  const many = Array.from({ length: 12 }, (_, i) => ({
    id: `s${i}`,
    startSec: i * 10,
    endSec: i * 10 + 5,
  }));
  assert.equal(sanitizeClipSubSegments(many).length, 8);
});

test('stitched timeline mapping, cut points, and dead-air calculation stay exact', () => {
  const segs = [
    { id: 'a', startSec: 100, endSec: 112 },
    { id: 'b', startSec: 200, endSec: 218 },
    { id: 'c', startSec: 300, endSec: 310 },
  ];
  assert.deepEqual(getSegmentCutPoints(segs), [12, 30]);
  assert.equal(getDeadAirSkippedSec(segs), 170);

  const m1 = mapStitchedToSourceTime(segs, 15);
  assert.equal(m1.segmentIndex, 1);
  assert.equal(m1.sourceSec, 203);
  assert.equal(m1.segLocalOffsetSec, 3);

  const rev = mapSourceToStitchedTime(segs, 304);
  assert.equal(rev.inSegment, true);
  assert.equal(rev.segmentIndex, 2);
  assert.equal(rev.stitchedSec, 34);
});

test('buildStitchedWordsFromTranscript and suggestJumpCutSegmentsFromTranscript skip dead air cleanly', () => {
  const transcript = [
    { startSec: 10, endSec: 14, text: 'Gold entry triggered right here' },
    { startSec: 14.5, endSec: 16, text: 'um okay wait' },
    { startSec: 25, endSec: 30, text: 'TP hit book karo cleanly' },
  ];
  const suggested = suggestJumpCutSegmentsFromTranscript(
    { startSec: 10, endSec: 32, category: 'trade_execution' },
    transcript,
    2.0
  );
  assert.equal(suggested.length, 2);
  assert.equal(suggested[0].label, 'Entry');
  assert.equal(suggested[1].label, 'TP / SL');

  const stitched = buildStitchedWordsFromTranscript(transcript, suggested);
  assert.ok(stitched.words.length >= 6);
  assert.match(stitched.editedTranscript, /Gold entry/i);
  assert.match(stitched.editedTranscript, /TP hit/i);
  assert.doesNotMatch(stitched.editedTranscript, /um okay wait/i);
  for (let i = 1; i < stitched.words.length; i++) {
    assert.ok(stitched.words[i].startSec >= stitched.words[i - 1].startSec);
  }
});

test('buildStitchedFaceTrack anchors segment seams without smearing across jump cuts', () => {
  const rawTrack = [
    { t: 0, topX: 0.1, topY: 0.9, topZoom: 2.2 },
    { t: 50, topX: 0.9, topY: 0.1, topZoom: 2.2 },
  ];
  const stitchedTrack = buildStitchedFaceTrack(rawTrack, 100, [
    { startSec: 100, endSec: 110 },
    { startSec: 140, endSec: 150 },
  ]);
  assert.equal(stitchedTrack.length, 4);
  assert.equal(stitchedTrack[0].t, 0);
  assert.ok(stitchedTrack[0].topX < 0.2);
  assert.ok(stitchedTrack[1].topX < 0.35);
  assert.ok(stitchedTrack[2].t === 10 && stitchedTrack[2].topX > 0.7);
});

test('buildJumpCutBadgeAssOverlay and multi-segment buildFfmpegExportArgs produce valid single-pass commands', () => {
  const cutAss = buildJumpCutBadgeAssOverlay([6, 14], 20, 'yellow');
  assert.match(cutAss, /PlayResX: 1080/);
  assert.match(cutAss, /CUT/);
  assert.match(cutAss, /\\p1/);

  const multiArgsWithAudio = buildFfmpegExportArgs({
    inputPath: '/tmp/live.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    cutBadgeAssFilename: 'cut.ass',
    hasCutBadge: true,
    segments: [
      { startSec: 300, endSec: 312 },
      { startSec: 900, endSec: 915 },
    ],
    framingMode: 'split_50_50',
    splitLayout: getSplitPresetLayout('cam_br'),
    sourceWidth: 1280,
    sourceHeight: 720,
    startSec: 300,
    durationSec: 27,
    hasAudio: true,
    hasCaption: true,
  });
  const graph = multiArgsWithAudio[multiArgsWithAudio.indexOf('-filter_complex') + 1];
  assert.match(graph, /concat=n=2:v=1:a=0\[vcat\]/);
  assert.match(graph, /concat=n=2:v=0:a=1\[acat\]/);
  assert.match(graph, /,ass=cut\.ass,ass=cap\.ass\[outv\]/);
  assert.ok(multiArgsWithAudio.includes('[acat]'));
  assert.ok(!multiArgsWithAudio.includes('-af'));

  const perSegArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/seg0.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    segments: [
      { startSec: 0, endSec: 4 },
      { startSec: 0, endSec: 5 },
    ],
    segmentInputPaths: ['/tmp/seg0.mp4', '/tmp/seg1.mp4'],
    framingMode: 'crop',
    startSec: 0,
    durationSec: 9,
    hasAudio: false,
    hasCaption: false,
  });
  const perSegGraph = perSegArgs[perSegArgs.indexOf('-filter_complex') + 1];
  assert.match(perSegGraph, /concat=n=2:v=1:a=0\[vcat\]/);
  assert.ok(perSegArgs.includes('/tmp/seg1.mp4'));
  assert.ok(perSegArgs.includes('-an'));
});

test('isValidSourceId enforces strict safe IDs and rejects traversal or invalid characters', () => {
  assert.equal(isValidSourceId('src_a1b2c3d4e5f67890'), true);
  assert.equal(isValidSourceId('src_deadbeef-1234_5678'), true);
  assert.equal(isValidSourceId('../etc/passwd'), false);
  assert.equal(isValidSourceId('short'), false);
  assert.equal(isValidSourceId('src with spaces'), false);
});

test('computeSplitCropRect confines topBounds strictly inside webcam ROI and trims bottomBounds chart cleanly', () => {
  const layout = sanitizeSplitLayout({
    topX: 0.5,
    topY: 0.5,
    topZoom: 1.0,
    topBounds: { x: 0.05, y: 0.12, w: 0.36, h: 0.44 },
    bottomX: 0.5,
    bottomY: 0.5,
    bottomZoom: 1.0,
    bottomBounds: { x: 0.44, y: 0.08, w: 0.48, h: 0.80 },
    stripSourceUi: true,
    showDivider: true,
  });

  const topRect = computeSplitCropRect(1920, 1080, 'top', layout);
  assert.ok(topRect.x >= Math.floor(1920 * 0.05));
  assert.ok(topRect.x + topRect.w <= Math.ceil(1920 * (0.05 + 0.36)) + 2);
  assert.ok(topRect.y >= Math.floor(1080 * 0.12));
  assert.ok(topRect.y + topRect.h <= Math.ceil(1080 * (0.12 + 0.44)) + 2);
  assert.equal(topRect.w % 2, 0);
  assert.equal(topRect.h % 2, 0);

  const bottomRect = computeSplitCropRect(1920, 1080, 'bottom', layout);
  assert.ok(bottomRect.x >= Math.floor(1920 * 0.44));
  assert.ok(bottomRect.x + bottomRect.w <= Math.ceil(1920 * (0.44 + 0.48)) + 2);
  assert.equal(bottomRect.w % 2, 0);
  assert.equal(bottomRect.h % 2, 0);

  const filterExpr = buildSplitTopCropFilter(1920, 1080, layout);
  assert.match(filterExpr, /^crop=\d+:\d+:\d+:\d+$/);
  const splitArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    assFilename: 'cap.ass',
    startSec: 0,
    durationSec: 12,
    framingMode: 'split_50_50',
    splitLayout: layout,
    sourceWidth: 1920,
    sourceHeight: 1080,
    hasAudio: false,
    hasCaption: false,
  });
  const splitGraph = splitArgs[splitArgs.indexOf('-filter_complex') + 1];
  assert.match(splitGraph, /\[top_in\]crop=\d+:\d+:\d+:\d+,scale=1080:960:flags=bilinear\[top_v\]/);
  assert.match(splitGraph, /\[bot_in\]crop=\d+:\d+:\d+:\d+,scale=1080:960:flags=bilinear\[bot_v\]/);
  assert.equal(computeChunkPlan(MAX_UPLOAD_BYTES, 2 * 1024 * 1024).totalChunks, 1024);
});

test('HIGHLIGHT_PRESETS.tdr_editorial defines Sage, Petrol Teal, and Burnt Copper palette', () => {
  const preset = HIGHLIGHT_PRESETS.tdr_editorial;
  assert.equal(preset.hex, '#B87333');
  assert.equal(preset.surfaceHex, '#164E46');
  assert.equal(preset.borderHex, '#C5CDB5');
  assert.equal(preset.dividerHex, '#C5CDB5');
  assert.equal(preset.dividerFfmpegColor, '0xC5CDB5@0.92');

  const bannerAss = buildSplitHookBannerAssOverlay('GOLD BREAKOUT SETUP', 20, 'tdr_editorial', 'dot_teal');
  assert.match(bannerAss, /&H00464E16&/); // Petrol Teal surface in BGR
  assert.match(bannerAss, /&H00B5CDC5&/); // Sage text in BGR
});

test('classifySmartTradingKeyword and generateAssSubtitle highlight trading terms without raw emojis', () => {
  assert.equal(classifySmartTradingKeyword('TP')?.tone, 'profit');
  assert.equal(classifySmartTradingKeyword('SL')?.tone, 'risk');
  assert.equal(classifySmartTradingKeyword('LIQUIDITY')?.tone, 'level');
  assert.equal(classifySmartTradingKeyword('1:4')?.tone, 'numeric');
  assert.equal(classifySmartTradingKeyword('market'), null);

  const clip: ViralClip = {
    id: 'kw1',
    startSec: 0,
    endSec: 8,
    title: 'Gold TP Hit',
    hookLine: 'Gold liquidity sweep TP hit 🔥',
    viralityScore: 92,
    reason: 'Setup breakdown',
    editedTranscript: 'Gold liquidity sweep SL safe TP hit 🚀',
    words: [
      { word: 'Gold', startSec: 0, endSec: 1 },
      { word: 'liquidity', startSec: 1, endSec: 2.2 },
      { word: 'sweep', startSec: 2.2, endSec: 3.4 },
      { word: 'SL', startSec: 3.4, endSec: 4.5 },
      { word: 'safe', startSec: 4.5, endSec: 5.5 },
      { word: 'TP', startSec: 5.5, endSec: 6.7 },
      { word: 'hit', startSec: 6.7, endSec: 7.5 },
      { word: '🚀', startSec: 7.5, endSec: 8 },
    ],
    speakerStyle: 'solo',
  };

  const ass = generateAssSubtitle(clip, 'tdr_editorial', 280, 4, 'Noto Sans', true, true);
  assert.match(ass, /\{\\c&H00A6B814&\}(?:GOLD|LIQUIDITY)/);
  assert.match(ass, /\{\\c&H004444EF&\}SL/);
  assert.match(ass, /\{\\c&H005EC522&\}TP/);
  assert.doesNotMatch(ass, /🚀/);
});

test('sanitizeTradeHud, inferTradeHudFromClip, and buildTradeHudAssOverlay produce safe chart-corner HUD', () => {
  const inferred = inferTradeHudFromClip({
    title: 'BTC Short Breakdown 1:4 RR',
    hookLine: 'Wait for liquidity sweep before SHORT',
    editedTranscript: 'BTC short entry with clean SL and 1:4 target',
  });
  assert.equal(inferred.pair, 'BTCUSDT');
  assert.equal(inferred.direction, 'SHORT');
  assert.equal(inferred.outcome, '+1:4 RR');
  assert.equal(inferred.enabled, false);

  const sanitized = sanitizeTradeHud({
    enabled: true,
    pair: 'xauusd',
    direction: 'SHORT',
    outcome: '+$2,450 tp',
    position: 'bottom_right',
  });
  assert.equal(sanitized.pair, 'XAUUSD');
  assert.equal(sanitized.direction, 'SHORT');
  assert.equal(sanitized.position, 'bottom_right');

  const ass = buildTradeHudAssOverlay(sanitized, 18, 'tdr_editorial', 'split_50_50', 280);
  assert.match(ass, /XAUUSD/);
  assert.match(ass, /SHORT/);
  assert.match(ass, /\+\$2,450 TP/);
  // bottom_right keeps boxX clear of the ~110px right social action rail (1080 - 472 - 118 = 490)
  assert.match(ass, /\\pos\(490,/);

  const disabledAss = buildTradeHudAssOverlay({ ...sanitized, enabled: false }, 18);
  assert.doesNotMatch(disabledAss, /Dialogue:/);
});

test('generateAutoZoomKeyframes and buildSplitHalfFilterChain emit eval=frame zoom when enabled and static crop when disabled', () => {
  const baseLayout = getSplitPresetLayout('cam_br');
  const { faceTrack, chartTrack } = generateAutoZoomKeyframes({
    durationSec: 20,
    category: 'trade_execution',
    baseLayout,
    words: [
      { word: 'Watch', startSec: 0.2, endSec: 0.6 },
      { word: 'ENTRY', startSec: 4.5, endSec: 5.2 },
      { word: 'TP', startSec: 12.8, endSec: 13.5 },
    ],
  });

  assert.ok(faceTrack.length >= 3);
  assert.ok(chartTrack.length >= 3);
  const sanitizedChart = sanitizeChartTrack(chartTrack, 20);
  const midChart = interpolateChartTrack(sanitizedChart, 12.8, baseLayout);
  assert.ok(midChart.bottomZoom > baseLayout.bottomZoom);

  const dynamicBot = buildSplitHalfFilterChain({
    srcW: 1920,
    srcH: 1080,
    half: 'bottom',
    layout: baseLayout,
    chartTrack: sanitizedChart,
    durationSec: 20,
    outW: 1080,
    halfH: 960,
    autoZoomEnabled: true,
  });
  assert.match(dynamicBot, /eval=frame:flags=bilinear/);
  assert.match(dynamicBot, /if\(lte\(t,/);

  const staticBot = buildSplitHalfFilterChain({
    srcW: 1920,
    srcH: 1080,
    half: 'bottom',
    layout: baseLayout,
    chartTrack: sanitizedChart,
    durationSec: 20,
    outW: 1080,
    halfH: 960,
    autoZoomEnabled: false,
  });
  assert.match(staticBot, /^crop=\d+:\d+:\d+:\d+,scale=1080:960:flags=bilinear$/);
});

test('buildFfmpegExportArgs supports Draft 720p, TDR_FX divider, HUD ASS overlay, and Audio Polish (single & multi-segment)', () => {
  const layout = getSplitPresetLayout('cam_br');
  const { faceTrack, chartTrack } = generateAutoZoomKeyframes({
    durationSec: 16,
    baseLayout: layout,
    words: [{ word: 'TP', startSec: 6.0, endSec: 6.6 }],
  });

  // 1) Draft 720x1280 multi-segment Split 50/50 + TDR_FX Editorial + Audio Polish + HUD + Auto-Zoom
  const multiDraftArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/live.mp4',
    outputPath: '/tmp/out_draft.mp4',
    assFilename: 'cap.ass',
    hudAssFilename: 'hud.ass',
    hasTradeHud: true,
    segments: [
      { startSec: 10, endSec: 18 },
      { startSec: 30, endSec: 38 },
    ],
    framingMode: 'split_50_50',
    splitLayout: layout,
    faceTrack,
    chartTrack,
    autoZoomEnabled: true,
    highlightColor: 'tdr_editorial',
    exportProfile: 'draft',
    audioPolish: true,
    sourceWidth: 1920,
    sourceHeight: 1080,
    startSec: 10,
    durationSec: 16,
    hasAudio: true,
    hasCaption: true,
  });

  const draftGraph = multiDraftArgs[multiDraftArgs.indexOf('-filter_complex') + 1];
  assert.match(draftGraph, /scale=w='trunc\(720\*/);
  assert.match(draftGraph, /drawbox=x=0:y=638:w=720:h=3:color=0xC5CDB5@0\.92:t=fill/);
  assert.match(draftGraph, /,ass=hud\.ass,ass=cap\.ass\[outv\]/);
  assert.ok(draftGraph.includes(`[acat]${AUDIO_POLISH_FILTER_CHAIN}[aout];`));
  assert.ok(multiDraftArgs.includes('[aout]'));
  assert.ok(!multiDraftArgs.includes('-af'));
  assert.equal(multiDraftArgs[multiDraftArgs.indexOf('-preset') + 1], 'ultrafast');
  assert.equal(multiDraftArgs[multiDraftArgs.indexOf('-crf') + 1], '28');

  // 2) Single-segment Final 1080p + Audio Polish uses -af directly
  const singleFinalArgs = buildFfmpegExportArgs({
    inputPath: '/tmp/live.mp4',
    outputPath: '/tmp/out_final.mp4',
    assFilename: 'cap.ass',
    framingMode: 'crop',
    exportProfile: 'final',
    audioPolish: true,
    startSec: 0,
    durationSec: 15,
    hasAudio: true,
    hasCaption: false,
  });
  const afVal = singleFinalArgs[singleFinalArgs.indexOf('-af') + 1];
  assert.ok(afVal.includes('silenceremove='));
  assert.ok(afVal.includes('loudnorm=I=-14'));
  assert.equal(singleFinalArgs[singleFinalArgs.indexOf('-preset') + 1], 'superfast');
  assert.equal(singleFinalArgs[singleFinalArgs.indexOf('-crf') + 1], '23');
});

test('extractFfmpegStderrSummary, formatHttpExportFailureMessage, and isMissingCachedSourceError surface exact export errors', () => {
  const stderr = [
    'ffmpeg version 6.1 Copyright (c) 2000-2023',
    '  configuration: --enable-libx264',
    '[AVFilterGraph @ 0x1] No such filter: brokenfilter',
    'Error opening output files: Invalid argument',
  ].join('\n');
  const summary = extractFfmpegStderrSummary(stderr);
  assert.match(summary, /No such filter: brokenfilter/);
  assert.match(summary, /Error opening output files: Invalid argument/);

  const jsonFfmpegErr = formatHttpExportFailureMessage(
    500,
    JSON.stringify({ code: 'FFMPEG_FAILED', exitCode: 1, stderr: 'No such filter: brokenfilter' })
  );
  assert.equal(jsonFfmpegErr, 'FFmpeg exited with code 1: No such filter: brokenfilter');

  const jsonMissingSource = formatHttpExportFailureMessage(
    404,
    JSON.stringify({ code: 'SOURCE_CACHE_MISSING', sourceId: 'src_demo_123' })
  );
  assert.equal(jsonMissingSource, 'Cached sourceId "src_demo_123" is missing on disk');

  const htmlProxyErr = formatHttpExportFailureMessage(
    502,
    '<html><body><h1>502 Bad Gateway</h1><p>Upstream FFmpeg worker timed out</p></body></html>',
    'Bad Gateway'
  );
  assert.match(htmlProxyErr, /502 Bad Gateway/);
  assert.match(htmlProxyErr, /Upstream FFmpeg worker timed out/);

  const fallbackErr = formatHttpExportFailureMessage(504, '', 'Gateway Timeout');
  assert.equal(fallbackErr, 'Download fetch failed (HTTP 504 Gateway Timeout).');

  assert.equal(isMissingCachedSourceError(404, ''), true);
  assert.equal(isMissingCachedSourceError(410, ''), true);
  assert.equal(isMissingCachedSourceError(500, '{"code":"SOURCE_CACHE_MISSING"}'), true);
  assert.equal(isMissingCachedSourceError(500, '{"code":"FFMPEG_FAILED"}'), false);
});

