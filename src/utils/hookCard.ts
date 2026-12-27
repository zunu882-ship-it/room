import type {
  FramingMode,
  HighlightColorKey,
  HookCardBadge,
  TopHookCard,
  TradeDirection,
  TradeHudConfig,
  TradeHudPosition,
  ViralClip,
} from '../types.ts';
import { HIGHLIGHT_PRESETS } from '../types.ts';
import { classifySmartTradingKeyword } from './subtitles.ts';

const VALID_BADGES = new Set<HookCardBadge>(['none', 'alert_red', 'dot_amber', 'dot_teal']);

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const ARABIC_URDU_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function hasDevanagariScript(text: string): boolean {
  return DEVANAGARI_RE.test(String(text || ''));
}

export function hasRtlScript(text: string): boolean {
  return ARABIC_URDU_RE.test(String(text || ''));
}

/**
 * Selects an installed TrueType font guaranteed to render English, Hinglish,
 * Hindi (Devanagari), and Urdu (Arabic script) inside FFmpeg libass without tofu boxes.
 */
// Strips raw Unicode emoji glyphs so FFmpeg libass never renders missing-glyph tofu boxes.
const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}]/gu;

export function stripEmojiChars(text: string): string {
  return String(text || '')
    .replace(EMOJI_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function selectHookCardFont(text: string): string {
  const input = String(text || '');
  if (hasDevanagariScript(input)) return 'Noto Sans Devanagari';
  if (hasRtlScript(input)) return 'Noto Naskh Arabic';
  return 'Noto Sans';
}

function cleanSingleLine(value: unknown, maxLen: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Sanitizes and bounds a Top Hook Card object (both from Gemini and manual user edits).
 */
export function sanitizeTopHookCard(raw: unknown): TopHookCard {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const eyebrow = cleanSingleLine(obj.eyebrow, 52);
  const headline = cleanSingleLine(obj.headline, 68);
  const callout = cleanSingleLine(obj.callout, 72);

  const rawBullets = Array.isArray(obj.bullets) ? obj.bullets : [];
  const bullets = rawBullets
    .map((b) => cleanSingleLine(b, 76).replace(/^[•\-*–—]+\s*/, '').trim())
    .filter((b) => b.length > 0)
    .slice(0, 2);

  const rawBadge = String(obj.badge ?? 'alert_red').trim() as HookCardBadge;
  const badge: HookCardBadge = VALID_BADGES.has(rawBadge) ? rawBadge : 'alert_red';

  const card: TopHookCard = {
    eyebrow,
    headline,
    bullets,
    callout,
    badge,
  };

  if (typeof obj.enabled === 'boolean') {
    card.enabled = obj.enabled;
  }

  return card;
}

export function isHookCardContentNonEmpty(card: TopHookCard | null | undefined): boolean {
  if (!card) return false;
  return Boolean(
    card.eyebrow?.trim() ||
      card.headline?.trim() ||
      card.callout?.trim() ||
      (Array.isArray(card.bullets) && card.bullets.some((b) => b.trim().length > 0))
  );
}

export function isHookCardActiveForClip(
  clip: Pick<ViralClip, 'hookCard'> | null | undefined,
  globalEnabled: boolean
): boolean {
  if (!clip?.hookCard || !isHookCardContentNonEmpty(clip.hookCard)) return false;
  return clip.hookCard.enabled ?? globalEnabled;
}

export function isSplitHookBannerActive(
  clip: Pick<ViralClip, 'hookCard' | 'splitHookBannerText' | 'hookLine' | 'title'> | null | undefined,
  globalEnabled: boolean
): boolean {
  if (!clip) return false;
  const text = getSplitHookBannerText(clip);
  if (!text) return false;
  return clip.hookCard?.enabled ?? globalEnabled;
}

export function getSplitHookBannerText(
  clip: Pick<ViralClip, 'hookCard' | 'splitHookBannerText' | 'hookLine' | 'title'> | null | undefined
): string {
  if (!clip) return '';
  const explicit = cleanSingleLine(clip.splitHookBannerText, 92);
  if (explicit) return explicit;
  const fromCard = cleanSingleLine(clip.hookCard?.headline, 92);
  if (fromCard) return fromCard;
  const fromHook = cleanSingleLine(clip.hookLine, 92);
  if (fromHook) return fromHook;
  return cleanSingleLine(clip.title, 92);
}

export function getSuggestedPillHookFromScript(
  clip: Pick<ViralClip, 'pillHookText' | 'hookCard' | 'hookLine' | 'editedTranscript'> | null | undefined
): string {
  if (!clip) return '';
  const explicit = cleanSingleLine(clip.pillHookText, 64);
  if (explicit) return explicit;
  const fromCallout = cleanSingleLine(clip.hookCard?.callout, 64);
  if (fromCallout) return fromCallout;
  const source = cleanSingleLine(clip.hookLine || clip.editedTranscript, 160);
  if (!source) return '';
  const firstWords = source.split(/\s+/).slice(0, 6).join(' ');
  return cleanSingleLine(firstWords, 64);
}

/** Uppercases Latin characters cleanly while leaving Devanagari & Urdu glyphs untouched. */
export function formatHookCardDisplayText(text: string): string {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  return trimmed.toUpperCase();
}

function escapeAssText(input: string): string {
  return stripEmojiChars(String(input || ''))
    .replace(/\\/g, '')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function formatAssTimeSafe(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const centis = Math.floor((safe - Math.floor(safe)) * 100);
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function roundedRectPath(w: number, h: number, r: number): string {
  const cr = Math.min(r, Math.floor(w / 2), Math.floor(h / 2));
  return (
    `m ${cr} 0 ` +
    `l ${w - cr} 0 b ${w} 0 ${w} 0 ${w} ${cr} ` +
    `l ${w} ${h - cr} b ${w} ${h} ${w} ${h} ${w - cr} ${h} ` +
    `l ${cr} ${h} b 0 ${h} 0 ${h} 0 ${h - cr} ` +
    `l 0 ${cr} b 0 0 0 0 ${cr} 0`
  );
}

function octagonPath(size: number): string {
  const c = Math.round(size * 0.29);
  const s = Math.round(size);
  return `m ${c} 0 l ${s - c} 0 l ${s} ${c} l ${s} ${s - c} l ${s - c} ${s} l ${c} ${s} l 0 ${s - c} l 0 ${c}`;
}

function circlePath(d: number): string {
  const r = d / 2;
  const k = Math.round(r * 0.5523 * 10) / 10;
  return (
    `m ${r} 0 ` +
    `b ${r + k} 0 ${d} ${r - k} ${d} ${r} ` +
    `b ${d} ${r + k} ${r + k} ${d} ${r} ${d} ` +
    `b ${r - k} ${d} 0 ${r + k} 0 ${r} ` +
    `b 0 ${r - k} ${r - k} 0 ${r} 0`
  );
}

function estimateTextWidthPx(text: string, fontSize: number, extraSpacing = 0): number {
  let width = 0;
  for (const ch of text) {
    if (ch === ' ') width += fontSize * 0.28;
    else if (ch === '•' || ch === '·' || ch === '|' || ch === '!' || ch === 'I') width += fontSize * 0.34;
    else if (ch === '—' || ch === '–' || ch === 'M' || ch === 'W') width += fontSize * 0.78;
    else if (ARABIC_URDU_RE.test(ch)) width += fontSize * 0.44;
    else if (DEVANAGARI_RE.test(ch)) width += fontSize * 0.56;
    else width += fontSize * 0.56;
    width += extraSpacing;
  }
  return width;
}

function buildGridLinesPath(w: number, h: number, step: number): string {
  const parts: string[] = [];
  for (let x = step; x < w; x += step) {
    parts.push(`m ${x} 16 l ${x + 1} 16 l ${x + 1} ${h - 16} l ${x} ${h - 16}`);
  }
  for (let y = step; y < h; y += step) {
    parts.push(`m 16 ${y} l ${w - 16} ${y} l ${w - 16} ${y + 1} l 16 ${y + 1}`);
  }
  return parts.join(' ');
}

/**
 * Generates a dedicated 1080×1920 ASS vector + HarfBuzz-shaped text overlay for the Top Hook Card.
 * Kept strictly separate from exported caption .ASS/.SRT files so subtitle downloads remain clean.
 */
export function buildHookCardAssOverlay(
  rawCard: TopHookCard,
  durationSec: number,
  framingMode: FramingMode,
  highlightKey: HighlightColorKey = 'yellow'
): string {
  const card = sanitizeTopHookCard(rawCard);
  const start = '0:00:00.00';
  const end = formatAssTimeSafe(Math.max(0.5, durationSec));
  const accent = HIGHLIGHT_PRESETS[highlightKey] || HIGHLIGHT_PRESETS.yellow;

  const isBlur = framingMode === 'blur';
  const cardW = isBlur ? 976 : 940;
  const cardX = Math.round((1080 - cardW) / 2);
  const cardY = isBlur ? 268 : 148;
  const hasBullets = card.bullets.length > 0;
  const cardH = isBlur
    ? card.bullets.length >= 2
      ? 292
      : hasBullets
        ? 248
        : 186
    : card.bullets.length >= 2
      ? 262
      : hasBullets
        ? 224
        : 168;
  const cardBottomY = cardY + cardH;

  const eyebrowText = formatHookCardDisplayText(card.eyebrow);
  const headlineText = formatHookCardDisplayText(card.headline);
  const calloutText = formatHookCardDisplayText(card.callout);
  const bulletTexts = card.bullets.map((b) => formatHookCardDisplayText(b)).filter(Boolean);

  const eyebrowFont = selectHookCardFont(eyebrowText);
  const headlineFont = selectHookCardFont(headlineText);
  const calloutFont = selectHookCardFont(calloutText);
  const bulletFonts = bulletTexts.map((b) => selectHookCardFont(b));

  const eyebrowFontSize = hasRtlScript(eyebrowText) ? 24 : 20;
  const eyebrowSpacing = hasDevanagariScript(eyebrowText) || hasRtlScript(eyebrowText) ? 0 : 1.4;
  const eyebrowPillW = eyebrowText
    ? Math.min(cardW - 88, Math.max(260, Math.round(estimateTextWidthPx(eyebrowText, eyebrowFontSize, eyebrowSpacing) + 64)))
    : 0;
  const pillH = isBlur ? 44 : 40;

  const showBadge = Boolean(card.badge && card.badge !== 'none' && headlineText);
  const badgeSize = isBlur ? 34 : 30;
  const maxHeadlineTextW = cardW - (showBadge ? 132 : 76);

  let headlineFontSize = isBlur ? 42 : 38;
  if (hasRtlScript(headlineText)) headlineFontSize += 4;
  while (headlineFontSize > 26 && estimateTextWidthPx(headlineText, headlineFontSize, 0.3) > maxHeadlineTextW) {
    headlineFontSize -= 2;
  }

  const headlineCenterY = hasBullets
    ? cardY + (isBlur ? 90 : 80)
    : Math.round(cardY + cardH / 2);

  const headlineTextW = Math.min(maxHeadlineTextW, Math.round(estimateTextWidthPx(headlineText, headlineFontSize, 0.3)));
  const badgeGap = 18;
  const totalHeadlineW = showBadge ? headlineTextW + badgeGap + badgeSize : headlineTextW;
  const headlineStartX = Math.round(540 - totalHeadlineW / 2);
  const headlineCenterX = Math.round(headlineStartX + headlineTextW / 2);
  const badgeX = Math.min(cardX + cardW - badgeSize - 28, headlineStartX + headlineTextW + badgeGap);
  const badgeY = Math.round(headlineCenterY - badgeSize / 2);

  const calloutFontSize = hasRtlScript(calloutText) ? 25 : isBlur ? 22 : 20;
  const calloutSpacing = hasDevanagariScript(calloutText) || hasRtlScript(calloutText) ? 0 : 0.7;
  const calloutPillW = calloutText
    ? Math.min(cardW - 72, Math.max(260, Math.round(estimateTextWidthPx(calloutText, calloutFontSize, calloutSpacing) + 60)))
    : 0;

  const styles = [
    `Style: HCDraw,Noto Sans,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    `Style: HCEyebrow,${eyebrowFont},${eyebrowFontSize},&H00E4ECF4,&H00E4ECF4,&H00000000,&H00000000,-1,0,0,0,100,100,${eyebrowSpacing},0,1,0,0,5,0,0,0,1`,
    `Style: HCHeadline,${headlineFont},${headlineFontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0.3,0,1,0,1,5,0,0,0,1`,
    `Style: HCCallout,${calloutFont},${calloutFontSize},&H00F2F6FA,&H00F2F6FA,&H00000000,&H00000000,-1,0,0,0,100,100,${calloutSpacing},0,1,0,0,5,0,0,0,1`,
  ];

  const events: string[] = [];

  // Layer 0: Subtle ambient slate glow directly behind top pill (matches reference Short look)
  if (eyebrowText) {
    const glowW = Math.min(cardW - 140, eyebrowPillW + 160);
    const glowX = Math.round(540 - glowW / 2);
    events.push(
      `Dialogue: 0,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${glowX},${cardY - 12})\\1c&H8E7B64&\\1a&HD4&\\bord0\\shad0\\blur28\\p1}${roundedRectPath(glowW, 38, 19)}{\\p0}`
    );
  }

  // Layer 1: Dark/themed translucent glass main rounded card
  events.push(
    `Dialogue: 1,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${cardX},${cardY})\\1c${accent.surfaceAssColor}\\1a&H20&\\3c${accent.borderAssColor}\\3a&H58&\\bord2\\shad5\\4c&H000000&\\4a&H7A&\\p1}${roundedRectPath(cardW, cardH, 22)}{\\p0}`
  );

  // Layer 1: Faint inner grid texture matching reference card
  events.push(
    `Dialogue: 2,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${cardX},${cardY})\\1c${accent.borderAssColor}\\1a&HEE&\\bord0\\shad0\\p1}${buildGridLinesPath(cardW, cardH, 52)}{\\p0}`
  );

  // Layer 3: Top centered eyebrow pill overlapping top border
  if (eyebrowText && eyebrowPillW > 0) {
    const pillX = Math.round(540 - eyebrowPillW / 2);
    const pillY = Math.round(cardY - pillH / 2);
    events.push(
      `Dialogue: 3,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${pillX},${pillY})\\1c${accent.surfaceAssColor}\\1a&H12&\\3c${accent.borderAssColor}\\3a&H42&\\bord2\\shad2\\4c&H000000&\\4a&H90&\\p1}${roundedRectPath(eyebrowPillW, pillH, pillH / 2)}{\\p0}`
    );
    events.push(
      `Dialogue: 4,${start},${end},HCEyebrow,,0,0,0,,{\\an5\\pos(540,${cardY})}${escapeAssText(eyebrowText)}`
    );
  }

  // Layer 4: Bold uppercase main headline
  if (headlineText) {
    events.push(
      `Dialogue: 4,${start},${end},HCHeadline,,0,0,0,,{\\an5\\pos(${headlineCenterX},${headlineCenterY})}${escapeAssText(headlineText)}`
    );
  }

  // Layer 4: Optional vector status badge (octagon stop or dot — zero emoji font risk)
  if (showBadge) {
    if (card.badge === 'alert_red') {
      events.push(
        `Dialogue: 4,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY})\\1c&H2828E6&\\1a&H00&\\3c&H5252FF&\\3a&H60&\\bord2\\shad0\\p1}${octagonPath(badgeSize)}{\\p0}`
      );
    } else if (card.badge === 'dot_amber') {
      const d = Math.round(badgeSize * 0.68);
      const ox = badgeX + Math.round((badgeSize - d) / 2);
      const oy = badgeY + Math.round((badgeSize - d) / 2);
      events.push(
        `Dialogue: 4,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${ox},${oy})\\1c${accent.assColor}\\1a&H00&\\3c&H15CCFA&\\3a&H78&\\bord4\\shad0\\p1}${circlePath(d)}{\\p0}`
      );
    } else if (card.badge === 'dot_teal') {
      const d = Math.round(badgeSize * 0.68);
      const ox = badgeX + Math.round((badgeSize - d) / 2);
      const oy = badgeY + Math.round((badgeSize - d) / 2);
      events.push(
        `Dialogue: 4,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${ox},${oy})\\1c&HA6B814&\\1a&H00&\\3c&HA6B814&\\3a&H78&\\bord4\\shad0\\p1}${circlePath(d)}{\\p0}`
      );
    }
  }

  // Layer 4: 1–2 concise takeaway bullets
  bulletTexts.forEach((bText, idx) => {
    const isRtl = hasRtlScript(bText);
    const bFont = bulletFonts[idx];
    let bFontSize = isRtl ? 26 : isBlur ? 24 : 21;
    const maxBulletW = cardW - 92;
    while (bFontSize > 17 && estimateTextWidthPx(`• ${bText}`, bFontSize, 0.25) > maxBulletW) {
      bFontSize -= 1;
    }
    const baseY = bulletTexts.length === 1 ? cardY + (isBlur ? 182 : 162) : cardY + (isBlur ? 162 : 146) + idx * (isBlur ? 48 : 42);
    const bStyleName = `HCBullet${idx}`;
    const align = isRtl ? 6 : 4;
    const xPos = isRtl ? cardX + cardW - 44 : cardX + 44;
    styles.push(
      `Style: ${bStyleName},${bFont},${bFontSize},&H00E5EAF0,&H00E5EAF0,&H00000000,&H00000000,-1,0,0,0,100,100,${isRtl || hasDevanagariScript(bText) ? 0 : 0.25},0,1,0,0,${align},0,0,0,1`
    );
    const bulletLine = isRtl ? `${escapeAssText(bText)} •` : `• ${escapeAssText(bText)}`;
    events.push(
      `Dialogue: 4,${start},${end},${bStyleName},,0,0,0,,{\\an${align}\\pos(${xPos},${baseY})}${bulletLine}`
    );
  });

  // Layer 3: Bottom centered callout pill overlapping bottom border
  if (calloutText && calloutPillW > 0) {
    const pillX = Math.round(540 - calloutPillW / 2);
    const pillY = Math.round(cardBottomY - pillH / 2);
    events.push(
      `Dialogue: 3,${start},${end},HCDraw,,0,0,0,,{\\an7\\pos(${pillX},${pillY})\\1c&H201912&\\1a&H14&\\3c&H85735F&\\3a&H42&\\bord2\\shad2\\4c&H000000&\\4a&H90&\\p1}${roundedRectPath(calloutPillW, pillH, pillH / 2)}{\\p0}`
    );
    events.push(
      `Dialogue: 4,${start},${end},HCCallout,,0,0,0,,{\\an5\\pos(540,${cardBottomY})}${escapeAssText(calloutText)}`
    );
  }

  return `[Script Info]
Title: ClipForge Top Hook Card
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}

function wrapTextToLines(text: string, maxCharsPerLine: number, maxLines = 2): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (candidate.length <= maxCharsPerLine || cur.length === 0) {
      cur = candidate;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  const consumed = lines.join(' ').split(/\s+/).filter(Boolean).length;
  const remaining = words.slice(consumed).join(' ').trim();
  if (remaining) {
    lines.push(remaining);
  } else if (cur && !lines.includes(cur)) {
    lines.push(cur);
  }
  return lines.slice(0, maxLines);
}

/**
 * Generates a bold uppercase top hook banner ASS overlay tailored for Split 50/50
 * Reels (matches the punchy top yellow hook line above the speaker frame without
 * obstructing the speaker's head or rendering raw emoji tofu boxes).
 */
export function buildSplitHookBannerAssOverlay(
  rawText: string,
  durationSec: number,
  highlightKey: HighlightColorKey = 'yellow',
  badge: HookCardBadge = 'dot_amber'
): string {
  const cleaned = escapeAssText(formatHookCardDisplayText(cleanSingleLine(rawText, 92)));
  const start = '0:00:00.00';
  const end = formatAssTimeSafe(Math.max(0.5, durationSec));
  const accent = HIGHLIGHT_PRESETS[highlightKey] || HIGHLIGHT_PRESETS.yellow;

  if (!cleaned) {
    return `[Script Info]\nTitle: ClipForge Split Hook Banner\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  }

  const fontName = selectHookCardFont(cleaned);
  const isRtl = hasRtlScript(cleaned);
  const isDeva = hasDevanagariScript(cleaned);
  const lines = cleaned.length > 38 ? wrapTextToLines(cleaned, 34, 2) : [cleaned];
  const longestLineLen = Math.max(...lines.map((l) => l.length));

  let fontSize = lines.length > 1 ? 38 : longestLineLen > 32 ? 40 : 46;
  if (isRtl) fontSize += 4;
  const maxTextW = badge && badge !== 'none' ? 910 : 980;
  const spacing = isRtl || isDeva ? 0 : 0.6;
  while (
    fontSize > 26 &&
    Math.max(...lines.map((l) => estimateTextWidthPx(l, fontSize, spacing))) > maxTextW
  ) {
    fontSize -= 2;
  }

  const bandH = lines.length > 1 ? 156 : 120;
  const centerY = Math.round(bandH / 2) + 6;
  const lineSpacing = Math.round(fontSize * 1.18);
  const textPayload = lines.length > 1 ? lines.join('\\N') : lines[0];
  const maxEstimatedLineW = Math.min(
    maxTextW,
    Math.round(Math.max(...lines.map((l) => estimateTextWidthPx(l, fontSize, spacing))))
  );
  const showBadge = Boolean(badge && badge !== 'none');
  const badgeSize = 28;
  const badgeGap = 16;
  const totalW = showBadge ? maxEstimatedLineW + badgeGap + badgeSize : maxEstimatedLineW;
  const textCenterX = showBadge ? Math.round(540 - (badgeGap + badgeSize) / 2) : 540;
  const badgeX = Math.min(1080 - badgeSize - 24, Math.round(540 - totalW / 2 + maxEstimatedLineW + badgeGap));
  const badgeY = Math.round(centerY - badgeSize / 2);

  const styles = [
    `Style: SHBDraw,Noto Sans,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    `Style: SHBText,${fontName},${fontSize},${accent.bannerTextAssColor},${accent.bannerTextAssColor},&H00000000,&H00000000,-1,0,0,0,100,100,${spacing},0,1,3,2,5,0,0,0,1`,
  ];

  const events: string[] = [
    // Crisp dark/themed top band behind the hook banner for high contrast over any video frame
    `Dialogue: 0,${start},${end},SHBDraw,,0,0,0,,{\\an7\\pos(0,0)\\1c${accent.surfaceAssColor}\\1a&H1C&\\bord0\\shad0\\p1}${roundedRectPath(1080, bandH, 0)}{\\p0}`,
    // Subtle accent bottom hairline beneath the banner
    `Dialogue: 1,${start},${end},SHBDraw,,0,0,0,,{\\an7\\pos(0,${bandH - 4})\\1c${accent.assColor}\\1a&H28&\\bord0\\shad0\\p1}${roundedRectPath(1080, 4, 0)}{\\p0}`,
    // Punchy bold uppercase hook text
    `Dialogue: 2,${start},${end},SHBText,,0,0,0,,{\\an5\\pos(${textCenterX},${centerY})\\fs${fontSize}}${lines.length > 1 ? `{\\fsp0}${lines[0]}\\N${lines[1]}` : textPayload}`,
  ];

  if (showBadge) {
    if (badge === 'alert_red') {
      events.push(
        `Dialogue: 3,${start},${end},SHBDraw,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY})\\1c&H2828E6&\\1a&H00&\\3c&H5252FF&\\3a&H50&\\bord2\\shad0\\p1}${octagonPath(badgeSize)}{\\p0}`
      );
    } else if (badge === 'dot_teal') {
      const d = Math.round(badgeSize * 0.72);
      events.push(
        `Dialogue: 3,${start},${end},SHBDraw,,0,0,0,,{\\an7\\pos(${badgeX + 4},${badgeY + Math.round((badgeSize - d) / 2)})\\1c&HA6B814&\\1a&H00&\\3c&HFFFFFF&\\3a&H78&\\bord3\\shad0\\p1}${circlePath(d)}{\\p0}`
      );
    } else {
      const d = Math.round(badgeSize * 0.72);
      events.push(
        `Dialogue: 3,${start},${end},SHBDraw,,0,0,0,,{\\an7\\pos(${badgeX + 4},${badgeY + Math.round((badgeSize - d) / 2)})\\1c${accent.assColor}\\1a&H00&\\3c&HFFFFFF&\\3a&H78&\\bord3\\shad0\\p1}${circlePath(d)}{\\p0}`
      );
    }
  }

  void lineSpacing;

  return `[Script Info]
Title: ClipForge Split Hook Banner
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}

export interface PillCaptionAssOptions {
  durationSec: number;
  highlightKey?: HighlightColorKey;
  /** 'center' places the pill directly on the 50/50 split seam (y=960). 'lower' places above safeMarginPx. */
  position?: 'center' | 'lower';
  safeMarginPx?: number;
  /** Custom static pill hook text override (e.g. "MAINE AAPKO DM KIYA HAI"). */
  staticPillText?: string;
  /** Word-level timestamps used when staticPillText is empty to sync live transcript inside the pill. */
  words?: Array<{ word: string; startSec: number; endSec: number }>;
  wordsPerGroup?: number;
  highlightWords?: boolean;
  smartKeywords?: boolean;
  badge?: HookCardBadge;
}

/**
 * Generates a crisp dark rounded pill caption overlay with white border (matching the
 * reference Reel's center pill hook) rendered purely via ASS vector paths and Noto fonts.
 */
export function buildPillCaptionAssOverlay(opts: PillCaptionAssOptions): string {
  const durationSec = Math.max(0.5, Number(opts.durationSec) || 10);
  const highlightKey: HighlightColorKey = opts.highlightKey || 'yellow';
  const accent = HIGHLIGHT_PRESETS[highlightKey] || HIGHLIGHT_PRESETS.yellow;
  const centerY =
    opts.position === 'lower'
      ? Math.max(1200, Math.min(1780, 1920 - Math.round(Number(opts.safeMarginPx) || 280) - 44))
      : 960;
  const showBadge = Boolean(opts.badge && opts.badge !== 'none');

  const events: string[] = [];
  const styles: string[] = [
    `Style: PillDraw,Noto Sans,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
  ];

  const pushPillBoxEvent = (
    startSec: number,
    endSec: number,
    textForWidth: string,
    fontSize: number,
    spacing: number,
    extraBadge: boolean
  ): { pillW: number; pillH: number; pillX: number; pillY: number; textCenterX: number; badgeX: number; badgeY: number; badgeSize: number } => {
    const badgeSize = 26;
    const badgeGap = 14;
    const textW = Math.min(820, Math.round(estimateTextWidthPx(textForWidth, fontSize, spacing)));
    const contentW = extraBadge ? textW + badgeGap + badgeSize : textW;
    const pillW = Math.min(960, Math.max(260, contentW + 76));
    const pillH = Math.max(66, Math.round(fontSize * 1.75));
    const pillX = Math.round(540 - pillW / 2);
    const pillY = Math.round(centerY - pillH / 2);
    const textStartX = Math.round(540 - contentW / 2);
    const textCenterX = extraBadge ? Math.round(textStartX + textW / 2) : 540;
    const badgeX = Math.min(pillX + pillW - badgeSize - 22, textStartX + textW + badgeGap);
    const badgeY = Math.round(centerY - badgeSize / 2);

    const start = formatAssTimeSafe(startSec);
    const end = formatAssTimeSafe(Math.min(durationSec, Math.max(startSec + 0.08, endSec)));

    // Dark/themed outer soft border/shadow + crisp themed rounded pill border
    events.push(
      `Dialogue: 5,${start},${end},PillDraw,,0,0,0,,{\\an7\\pos(${pillX - 4},${pillY - 4})\\1c${accent.surfaceAssColor}\\1a&H0A&\\3c&H000000&\\3a&H60&\\bord4\\shad4\\4c&H000000&\\4a&H85&\\p1}${roundedRectPath(pillW + 8, pillH + 8, (pillH + 8) / 2)}{\\p0}`
    );
    events.push(
      `Dialogue: 6,${start},${end},PillDraw,,0,0,0,,{\\an7\\pos(${pillX},${pillY})\\1c${accent.surfaceAssColor}\\1a&H06&\\3c${accent.borderAssColor}\\3a&H00&\\bord3\\shad0\\p1}${roundedRectPath(pillW, pillH, pillH / 2)}{\\p0}`
    );

    if (extraBadge) {
      if (opts.badge === 'alert_red') {
        events.push(
          `Dialogue: 8,${start},${end},PillDraw,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY})\\1c&H2828E6&\\1a&H00&\\3c&H5252FF&\\3a&H50&\\bord2\\shad0\\p1}${octagonPath(badgeSize)}{\\p0}`
        );
      } else if (opts.badge === 'dot_teal') {
        const d = Math.round(badgeSize * 0.72);
        events.push(
          `Dialogue: 8,${start},${end},PillDraw,,0,0,0,,{\\an7\\pos(${badgeX + 3},${badgeY + Math.round((badgeSize - d) / 2)})\\1c&HA6B814&\\1a&H00&\\3c&HFFFFFF&\\3a&H78&\\bord2\\shad0\\p1}${circlePath(d)}{\\p0}`
        );
      } else {
        const d = Math.round(badgeSize * 0.72);
        events.push(
          `Dialogue: 8,${start},${end},PillDraw,,0,0,0,,{\\an7\\pos(${badgeX + 3},${badgeY + Math.round((badgeSize - d) / 2)})\\1c${accent.assColor}\\1a&H00&\\3c&HFFFFFF&\\3a&H78&\\bord2\\shad0\\p1}${circlePath(d)}{\\p0}`
        );
      }
    }

    return { pillW, pillH, pillX, pillY, textCenterX, badgeX, badgeY, badgeSize };
  };

  const staticText = escapeAssText(formatHookCardDisplayText(cleanSingleLine(opts.staticPillText || '', 64)));
  if (staticText) {
    const fontName = selectHookCardFont(staticText);
    const isRtl = hasRtlScript(staticText);
    const isDeva = hasDevanagariScript(staticText);
    const spacing = isRtl || isDeva ? 0 : 0.6;
    let fontSize = isRtl ? 42 : 36;
    while (fontSize > 22 && estimateTextWidthPx(staticText, fontSize, spacing) > (showBadge ? 780 : 840)) {
      fontSize -= 2;
    }
    styles.push(
      `Style: PillText,${fontName},${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,${spacing},0,1,0,0,5,0,0,0,1`
    );
    const box = pushPillBoxEvent(0, durationSec, staticText, fontSize, spacing, showBadge);
    events.push(
      `Dialogue: 7,${formatAssTimeSafe(0)},${formatAssTimeSafe(durationSec)},PillText,,0,0,0,,{\\an5\\pos(${box.textCenterX},${centerY})}${staticText}`
    );
  } else {
    const rawWords = Array.isArray(opts.words) ? opts.words : [];
    const groupSize = Math.min(5, Math.max(3, Math.round(Number(opts.wordsPerGroup) || 4)));
    const groups: Array<Array<{ word: string; startSec: number; endSec: number }>> = [];
    for (let i = 0; i < rawWords.length; i += groupSize) {
      const slice = rawWords.slice(i, i + groupSize).filter((w) => escapeAssText(w.word).length > 0);
      if (slice.length > 0) groups.push(slice);
    }

    const sampleCombined = rawWords.map((w) => w.word).join(' ');
    const fontName = selectHookCardFont(sampleCombined);
    const isRtl = hasRtlScript(sampleCombined);
    const isDeva = hasDevanagariScript(sampleCombined);
    const isLatin = !isRtl && !isDeva;
    const spacing = isRtl || isDeva ? 0 : 0.5;
    const baseFontSize = isRtl ? 42 : 36;
    styles.push(
      `Style: PillText,${fontName},${baseFontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,${spacing},0,1,0,0,5,0,0,0,1`
    );

    const highlightWords = opts.highlightWords !== false;
    const smartKeywords = opts.smartKeywords !== false;
    for (const grp of groups) {
      const gStart = Math.max(0, grp[0].startSec);
      const gEnd = Math.min(durationSec, Math.max(gStart + 0.1, grp[grp.length - 1].endSec));
      const plainLine = grp.map((w) => escapeAssText(isLatin ? w.word.toUpperCase() : w.word)).join(' ');
      if (!plainLine) continue;

      let grpFontSize = baseFontSize;
      while (grpFontSize > 22 && estimateTextWidthPx(plainLine, grpFontSize, spacing) > 840) {
        grpFontSize -= 2;
      }

      const box = pushPillBoxEvent(gStart, gEnd, plainLine, grpFontSize, spacing, false);

      if (!highlightWords) {
        events.push(
          `Dialogue: 7,${formatAssTimeSafe(gStart)},${formatAssTimeSafe(gEnd)},PillText,,0,0,0,,{\\an5\\pos(${box.textCenterX},${centerY})\\fs${grpFontSize}}${plainLine}`
        );
      } else {
        for (let activeIdx = 0; activeIdx < grp.length; activeIdx++) {
          const cur = grp[activeIdx];
          const next = grp[activeIdx + 1];
          const wStart = Math.max(0, cur.startSec);
          const wEnd = Math.min(durationSec, Math.max(wStart + 0.05, next ? next.startSec : cur.endSec));
          const rendered = grp
            .map((w, idx) => {
              const txt = escapeAssText(isLatin ? w.word.toUpperCase() : w.word);
              if (!txt) return '';
              const kw = smartKeywords ? classifySmartTradingKeyword(w.word) : null;
              if (idx === activeIdx) {
                return `{\\c${accent.assColor}}${txt}{\\c&H00FFFFFF&}`;
              }
              if (kw) {
                return `{\\c${kw.assColor}}${txt}{\\c&H00FFFFFF&}`;
              }
              return txt;
            })
            .filter(Boolean)
            .join(' ');
          events.push(
            `Dialogue: 7,${formatAssTimeSafe(wStart)},${formatAssTimeSafe(wEnd)},PillText,,0,0,0,,{\\an5\\pos(${box.textCenterX},${centerY})\\fs${grpFontSize}}${rendered}`
          );
        }
      }
    }
  }

  return `[Script Info]
Title: ClipForge Pill Caption
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}

/**
 * Generates a subtle 0.45s vector transition flash + compact "CUT" micro-badge
 * at each multi-segment stitch seam. Positioned cleanly in top-right below the
 * Split 50/50 banner so it never collides with the speaker's face or captions.
 */
export function buildJumpCutBadgeAssOverlay(
  cutTimesSec: ReadonlyArray<number>,
  durationSec: number,
  highlightKey: HighlightColorKey = 'yellow'
): string {
  const safeDur = Math.max(0.5, Number(durationSec) || 10);
  const accent = HIGHLIGHT_PRESETS[highlightKey] || HIGHLIGHT_PRESETS.yellow;
  const validCuts = (Array.isArray(cutTimesSec) ? cutTimesSec : [])
    .filter((t) => Number.isFinite(t) && t > 0.15 && t < safeDur - 0.15)
    .slice(0, 8);

  const styles = [
    `Style: CutDraw,Noto Sans,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    `Style: CutText,Noto Sans,20,&H000B0D10,&H000B0D10,&H00000000,&H00000000,-1,0,0,0,100,100,1.2,0,1,0,0,5,0,0,0,1`,
  ];

  const events: string[] = [];
  for (const cutT of validCuts) {
    const start = formatAssTimeSafe(Math.max(0, cutT));
    const end = formatAssTimeSafe(Math.min(safeDur, cutT + 0.45));
    const badgeW = 92;
    const badgeH = 38;
    const badgeX = 1080 - badgeW - 32;
    const badgeY = 176;
    const textX = Math.round(badgeX + badgeW / 2);
    const textY = Math.round(badgeY + badgeH / 2);

    // Quick subtle top-to-bottom accent seam flash (0.2s fade)
    events.push(
      `Dialogue: 9,${start},${formatAssTimeSafe(Math.min(safeDur, cutT + 0.22))},CutDraw,,0,0,0,,{\\an7\\pos(0,0)\\1c${accent.assColor}\\1a&HCE&\\bord0\\shad0\\fad(0,220)\\p1}${roundedRectPath(1080, 1920, 0)}{\\p0}`
    );
    // Crisp accent pill badge "CUT" fading out cleanly
    events.push(
      `Dialogue: 10,${start},${end},CutDraw,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY})\\1c${accent.assColor}\\1a&H14&\\3c&H000000&\\3a&H60&\\bord2\\shad2\\fad(0,180)\\p1}${roundedRectPath(badgeW, badgeH, 10)}{\\p0}`
    );
    events.push(
      `Dialogue: 11,${start},${end},CutText,,0,0,0,,{\\an5\\pos(${textX},${textY})\\fad(0,180)}CUT`
    );
  }

  return `[Script Info]
Title: ClipForge Jump-Cut Badges
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}

export function sanitizeTradeHud(raw: unknown): TradeHudConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const pair = cleanSingleLine(obj.pair || 'XAUUSD', 18).toUpperCase() || 'XAUUSD';
  const dirRaw = String(obj.direction || 'LONG').trim().toUpperCase();
  const direction: TradeDirection = dirRaw === 'SHORT' ? 'SHORT' : 'LONG';
  const outcome = cleanSingleLine(obj.outcome || '+1:3 RR', 24).toUpperCase() || '+1:3 RR';
  const posRaw = String(obj.position || 'bottom_left').trim() as TradeHudPosition;
  const position: TradeHudPosition =
    posRaw === 'top_left' || posRaw === 'top_right' || posRaw === 'bottom_left' || posRaw === 'bottom_right'
      ? posRaw
      : 'bottom_left';
  return {
    enabled: obj.enabled === true,
    pair,
    direction,
    outcome,
    position,
  };
}

export function inferTradeHudFromClip(
  clip: Pick<ViralClip, 'title' | 'hookLine' | 'editedTranscript' | 'tradeHud'> | null | undefined
): TradeHudConfig {
  if (clip?.tradeHud) {
    return sanitizeTradeHud(clip.tradeHud);
  }
  const text = `${clip?.title || ''} ${clip?.hookLine || ''} ${clip?.editedTranscript || ''}`.toUpperCase();
  let pair = 'XAUUSD';
  if (/\bBTC(?:USD|USDT)?\b|BITCOIN/.test(text)) pair = 'BTCUSDT';
  else if (/\bETH(?:USD|USDT)?\b/.test(text)) pair = 'ETHUSDT';
  else if (/\bNAS100\b|NASDAQ/.test(text)) pair = 'NAS100';
  else if (/\bBANKNIFTY\b/.test(text)) pair = 'BANKNIFTY';
  else if (/\bNIFTY\b/.test(text)) pair = 'NIFTY50';
  else if (/\bEURUSD\b/.test(text)) pair = 'EURUSD';

  const direction: TradeDirection = /\b(SHORT|SELL|PUT|BEARISH|DROP)\b/.test(text) ? 'SHORT' : 'LONG';

  let outcome = '+1:3 RR';
  const rrMatch = text.match(/1\s*:\s*(\d(?:\.\d)?)/);
  if (rrMatch) outcome = `+1:${rrMatch[1]} RR`;
  else if (/\bSL\s*HIT\b|STOP\s*LOSS|LOSS\b/.test(text)) outcome = 'SL HIT';
  else if (/\bTP\s*HIT\b|TAKE\s*PROFIT|TARGET\s*HIT|PROFIT\b/.test(text)) outcome = 'TP HIT';
  else if (/\bBREAKOUT\b|\bENTRY\b/.test(text)) outcome = 'ENTRY LIVE';

  return {
    enabled: false,
    pair,
    direction,
    outcome,
    position: 'bottom_left',
  };
}

/**
 * Generates a compact crisp vector ASS Trade Outcome Mini-HUD positioned cleanly
 * inside the bottom trading chart zone (avoiding social action icons on the right edge).
 */
export function buildTradeHudAssOverlay(
  rawHud: TradeHudConfig,
  durationSec: number,
  highlightKey: HighlightColorKey = 'yellow',
  framingMode: FramingMode = 'split_50_50',
  safeMarginPx = 280
): string {
  const hud = sanitizeTradeHud(rawHud);
  if (!hud.enabled) {
    return `[Script Info]\nTitle: ClipForge Trade HUD\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  }

  const accent = HIGHLIGHT_PRESETS[highlightKey] || HIGHLIGHT_PRESETS.yellow;
  const start = '0:00:00.00';
  const end = formatAssTimeSafe(Math.max(0.5, durationSec));
  const pairTxt = escapeAssText(hud.pair);
  const dirTxt = escapeAssText(hud.direction);
  const outTxt = escapeAssText(hud.outcome);

  const dirAssColor = hud.direction === 'SHORT' ? '&H004444EF&' : '&H005EC522&';
  const isLoss = /\b(SL|LOSS|RED|-)\b/i.test(outTxt);
  const outAssColor = isLoss ? '&H006666FF&' : accent.assColor;

  const badgeW = 472;
  const badgeH = 74;
  const pos = hud.position || 'bottom_left';
  const isTop = pos === 'top_left' || pos === 'top_right';
  const isRight = pos === 'top_right' || pos === 'bottom_right';

  const boxX = isRight ? 1080 - badgeW - 118 : 36; // keep clear of ~110px right social action rail
  const baseTopY = framingMode === 'split_50_50' ? 1012 : 1280;
  const baseBottomY = Math.max(1200, Math.min(1680, 1920 - Math.round(Number(safeMarginPx) || 280) - badgeH - 18));
  const boxY = isTop ? baseTopY : baseBottomY;

  const styles = [
    `Style: HudDraw,Noto Sans,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    `Style: HudPair,Noto Sans,26,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0.8,0,1,0,0,4,0,0,0,1`,
    `Style: HudDir,Noto Sans,21,&H000B0D10,&H000B0D10,&H00000000,&H00000000,-1,0,0,0,100,100,0.6,0,1,0,0,5,0,0,0,1`,
    `Style: HudOut,Noto Sans,24,${outAssColor},${outAssColor},&H00000000,&H00000000,-1,0,0,0,100,100,0.5,0,1,0,0,6,0,0,0,1`,
  ];

  const dirPillW = 98;
  const dirPillH = 38;
  const dirPillX = boxX + 178;
  const dirPillY = Math.round(boxY + (badgeH - dirPillH) / 2);
  const midY = Math.round(boxY + badgeH / 2);

  const events = [
    // Backdrop card
    `Dialogue: 12,${start},${end},HudDraw,,0,0,0,,{\\an7\\pos(${boxX},${boxY})\\1c${accent.surfaceAssColor}\\1a&H12&\\3c${accent.borderAssColor}\\3a&H34&\\bord2\\shad4\\4c&H000000&\\4a&H85&\\p1}${roundedRectPath(badgeW, badgeH, 16)}{\\p0}`,
    // Accent left indicator strip
    `Dialogue: 13,${start},${end},HudDraw,,0,0,0,,{\\an7\\pos(${boxX + 10},${boxY + 14})\\1c${accent.assColor}\\1a&H00&\\bord0\\shad0\\p1}${roundedRectPath(6, badgeH - 28, 3)}{\\p0}`,
    // Pair name
    `Dialogue: 14,${start},${end},HudPair,,0,0,0,,{\\an4\\pos(${boxX + 26},${midY})}${pairTxt}`,
    // Direction pill
    `Dialogue: 13,${start},${end},HudDraw,,0,0,0,,{\\an7\\pos(${dirPillX},${dirPillY})\\1c${dirAssColor}\\1a&H00&\\bord0\\shad0\\p1}${roundedRectPath(dirPillW, dirPillH, 10)}{\\p0}`,
    `Dialogue: 14,${start},${end},HudDir,,0,0,0,,{\\an5\\pos(${Math.round(dirPillX + dirPillW / 2)},${midY})}${dirTxt}`,
    // Outcome label
    `Dialogue: 14,${start},${end},HudOut,,0,0,0,,{\\an6\\pos(${boxX + badgeW - 20},${midY})}${outTxt}`,
  ];

  return `[Script Info]
Title: ClipForge Trade HUD
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}


