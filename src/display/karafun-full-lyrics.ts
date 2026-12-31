// KaraFun-faithful lyric painter for the full-fidelity renderer. The original
// player draws provider timing with its own layout rules, distinct from the
// booth lyric canvas: a 640x480 design space anchored at the top edge of the
// canvas (scale = canvasWidth / 640), the bundled heavy sans face sized from
// the line box, a per-syllable colorization wipe that only recolors glyph
// fills, a lead-in pill that stops at the ink edge, and a count-in bar whose
// centered digit counts down the remaining seconds.
import type { KaraFunLine, KaraFunPage, KaraFunTiming } from '../domain/karafun-kit-timing';
import { KARA_FUN_LYRIC_FONT_FAMILY, KARA_FUN_LYRIC_WEIGHT } from './karafun-lyric-font';
import { karaFunLyricFrame } from './karafun-lyrics';

const clamp = (value: number) => Math.max(0, Math.min(1, value));

// Measured against the reference capture (960x720, HotToGo): word runs match
// the bundled face at ~0.77x the authored line-box height.
const EM_FROM_BOX = 0.773;
// No vertical stretch: glyph proportions come from the face alone.
const V_SCALE = 1;
// Cap tops sit ~0.24 box heights below the authored box top.
const CAP_TOP_FROM_BOX = 0.238;
// Black outline around glyphs and the pill, as a fraction of the em; the
// stroke straddles the fill edge, so half of it is the visible outline.
const OUTLINE_EM = 0.17;
// The capture's inter-word gaps run ~1.1x the face's natural space advance.
const WORD_GAP_FACTOR = 1.12;
// Lead-in pill: rounded marker riding the wipe boundary.
const PILL_CORE_WIDTH = 4;
const PILL_RADIUS = 2;
// Count-in bar corner radius and digit size, in design units of the bar box.
const BAR_RADIUS = 4;
const DIGIT_FROM_BOX = 1.7;

export type KaraFunFullLyricsOptions = {
  width?: number; height?: number; pixelRatio?: number;
  fontFamily?: string; fontWeight?: number;
  activeColor?: string; inactiveColor?: string; outlineColor?: string;
};

type SyllableSpan = { start: number; width: number };
type WordLayout = { text: string; x: number; width: number; syllables: SyllableSpan[] };

/** Word-aware layout: words centered as a run, extra space between words. */
function layoutLine(context: CanvasRenderingContext2D, line: KaraFunLine): { words: WordLayout[]; total: number } {
  const words: WordLayout[] = [];
  const gap = context.measureText(' ').width * WORD_GAP_FACTOR;
  let total = 0;
  for (const word of line.words) {
    const text = word.syllables.map(item => item.text).join('');
    if (!text.trim()) continue;
    const width = context.measureText(text).width;
    let prefix = 0;
    const syllables = word.syllables.map(syllable => {
      const start = prefix;
      const span = context.measureText(syllable.text).width;
      prefix += span;
      return { start, width: span };
    });
    words.push({ text, x: total, width, syllables });
    total += width + gap;
  }
  if (words.length) total -= gap;
  return { words, total };
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function paintPageLine(context: CanvasRenderingContext2D, page: KaraFunPage, line: KaraFunLine, position: number, options: KaraFunFullLyricsOptions, activeColor: string, inactiveColor: string, outline: string): void {
  const box = line.box;
  if (!box || box.width <= 0 || box.height <= 0) return;
  const text = line.syllables.map(syllable => syllable.text).join('');
  if (!text.trim()) return;
  const em = box.height * EM_FROM_BOX;
  const family = options.fontFamily || `${KARA_FUN_LYRIC_FONT_FAMILY}, sans-serif`;
  const weight = options.fontWeight ?? KARA_FUN_LYRIC_WEIGHT;
  context.font = `${weight} ${em}px ${family}`;
  const layout = layoutLine(context, line);
  if (layout.total <= 0) return;
  // Fit long lines inside the authored box instead of overflowing it.
  const fit = layout.total > box.width ? box.width / layout.total : 1;
  const size = em * fit;
  context.font = `${weight} ${size}px ${family}`;
  const startX = box.x + box.width / 2 - layout.total * fit / 2;
  const cap = (context.measureText('H').actualBoundingBoxAscent || size * 0.72) * V_SCALE;
  const baseline = box.y + box.height * CAP_TOP_FROM_BOX + cap;
  const outlineWidth = size * OUTLINE_EM;
  context.textAlign = 'left'; context.textBaseline = 'alphabetic';
  context.lineJoin = 'round'; context.lineWidth = outlineWidth;
  context.direction = page.rightToLeft ? 'rtl' : 'ltr';
  // Stretch glyph heights about the baseline so baselines stay authored.
  context.save();
  context.translate(0, baseline);
  context.scale(1, V_SCALE);
  context.translate(0, -baseline);

  // Word-aware wipe boundary: linear across each syllable's own span.
  const spans: { start: number; end: number; syllableIndex: number }[] = [];
  let syllableIndex = 0;
  for (const word of layout.words) {
    for (const item of word.syllables) {
      const start = startX + (word.x + item.start) * fit;
      spans.push({ start, end: start + item.width * fit, syllableIndex: syllableIndex++ });
    }
  }
  const flat = line.syllables;
  let boundary = spans.length ? spans[0].start : startX;
  for (const span of spans) {
    const syllable = flat[span.syllableIndex];
    const progress = !syllable || position < syllable.startSeconds ? 0 : syllable.endSeconds <= syllable.startSeconds ? 1 : clamp((position - syllable.startSeconds) / (syllable.endSeconds - syllable.startSeconds));
    boundary = span.start + (span.end - span.start) * progress;
    if (progress < 1) break;
  }
  const singing = flat.length > 0 && position >= (flat[0].startSeconds ?? 0);
  if (!singing) boundary = startX - outlineWidth;

  const drawWords = (): void => {
    for (const word of layout.words) context.fillText(word.text, startX + word.x * fit, baseline);
  };
  // Base pass: black outline plus inactive fill.
  context.save();
  context.strokeStyle = outline;
  for (const word of layout.words) context.strokeText(word.text, startX + word.x * fit, baseline);
  context.fillStyle = inactiveColor;
  drawWords();
  context.restore();

  // Colorized pass: clip to everything left of the wipe boundary.
  if (boundary > startX - outlineWidth) {
    context.save();
    context.beginPath();
    context.rect(startX - outlineWidth * 2, box.y - size, Math.max(0, boundary - startX + outlineWidth * 2), box.height + size * 2);
    context.clip();
    context.strokeStyle = outline;
    for (const word of layout.words) context.strokeText(word.text, startX + word.x * fit, baseline);
    context.fillStyle = activeColor;
    drawWords();
    context.restore();
  }

  // Lead-in pill: slides from the authored bar start until it touches the ink
  // edge, then is gone. The wipe only recolors glyph fills; nothing is drawn
  // on top of words once singing starts.
  const firstStart = flat[0]?.startSeconds ?? 0;
  if (line.leadIn && position >= line.leadIn.startSeconds && position < firstStart) {
    const pillTop = baseline - cap - outlineWidth;
    const pillHeight = cap + outlineWidth * 2;
    const duration = firstStart - line.leadIn.startSeconds;
    const progress = duration > 0 ? clamp((position - line.leadIn.startSeconds) / duration) : 1;
    const coreWidth = PILL_CORE_WIDTH * fit;
    const center = line.leadIn.x + (startX - coreWidth / 2 - line.leadIn.x) * progress;
    const radius = Math.min(PILL_RADIUS * fit, coreWidth / 2);
    context.save();
    context.beginPath();
    roundedRect(context, center - coreWidth / 2 - outlineWidth, pillTop, coreWidth + outlineWidth * 2, pillHeight, radius + outlineWidth);
    context.fillStyle = outline;
    context.fill();
    context.beginPath();
    roundedRect(context, center - coreWidth / 2, pillTop + outlineWidth, coreWidth, pillHeight - outlineWidth * 2, radius);
    context.fillStyle = activeColor;
    context.fill();
    context.restore();
  }
  context.restore();
}

function paintCountIn(context: CanvasRenderingContext2D, cue: KaraFunTiming['countIns'][number], position: number, options: KaraFunFullLyricsOptions, family: string, weight: number, outline: string): void {
  const box = cue.box;
  if (!box || box.width <= 0 || box.height <= 0) return;
  const fill = cue.activeColor || options.activeColor || '#02C5FD';
  const rest = cue.inactiveColor || options.inactiveColor || '#FFFFFF';
  const border = Math.max(1, cue.borderWidth || 2.5);
  const span = cue.endSeconds - cue.startSeconds;
  const progress = span > 0 ? Math.max(0, Math.min(1, (position - cue.startSeconds) / span)) : 1;
  context.save();
  context.beginPath();
  roundedRect(context, box.x, box.y, box.width, box.height, BAR_RADIUS);
  context.fillStyle = rest;
  context.fill();
  context.save();
  context.clip();
  context.fillStyle = fill;
  context.fillRect(box.x, box.y, box.width * progress, box.height);
  context.restore();
  context.strokeStyle = outline;
  context.lineWidth = border;
  context.stroke();
  // The count attribute is seconds remaining from the end: the digit appears
  // with that many seconds left and counts down, centered over the bar.
  const remaining = cue.endSeconds - position;
  const count = Math.max(0, Math.floor(cue.steps || 0));
  if (count > 0 && remaining > 0 && remaining <= count) {
    const digit = String(Math.max(1, Math.min(count, Math.ceil(remaining))));
    const size = box.height * DIGIT_FROM_BOX;
    context.font = `${weight} ${size}px ${family}`;
    context.textAlign = 'center'; context.textBaseline = 'middle';
    context.lineJoin = 'round'; context.lineWidth = size * OUTLINE_EM;
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    context.strokeStyle = outline;
    context.strokeText(digit, centerX, centerY);
    context.fillStyle = rest;
    context.fillText(digit, centerX, centerY);
  }
  context.restore();
}

/** Draw provider lyric timing in the original player's visual style. */
export function paintKaraFunFullLyrics(canvas: HTMLCanvasElement, timing: KaraFunTiming, position: number, options: KaraFunFullLyricsOptions = {}): void {
  const width = Math.max(1, Math.min(8192, options.width ?? (canvas.clientWidth || canvas.width || 640)));
  const height = Math.max(1, Math.min(8192, options.height ?? (canvas.clientHeight || canvas.height || 480)));
  const ratio = Math.max(1, Math.min(2, options.pixelRatio ?? (globalThis.devicePixelRatio || 1)));
  const bitmapWidth = Math.round(width * ratio), bitmapHeight = Math.round(height * ratio);
  if (canvas.width !== bitmapWidth) canvas.width = bitmapWidth;
  if (canvas.height !== bitmapHeight) canvas.height = bitmapHeight;
  const context = canvas.getContext('2d'); if (!context) return;
  context.setTransform(1, 0, 0, 1, 0, 0); context.clearRect(0, 0, canvas.width, canvas.height);
  // The design space is 640x480 anchored at the top edge; horizontal scale
  // only, so vertical placement follows the authored boxes exactly.
  const scale = width / 640;
  context.setTransform(scale * ratio, 0, 0, scale * ratio, 0, 0);
  const family = options.fontFamily || `${KARA_FUN_LYRIC_FONT_FAMILY}, sans-serif`;
  const weight = options.fontWeight ?? KARA_FUN_LYRIC_WEIGHT;
  const outline = options.outlineColor || '#000000';
  const frame = karaFunLyricFrame(timing, position);
  context.save();
  for (const { page, opacity } of frame.pages) {
    context.globalAlpha = opacity;
    const activeColor = page.activeColor || options.activeColor || '#02C5FD';
    const inactiveColor = page.inactiveColor || options.inactiveColor || '#FFFFFF';
    for (const line of page.lines) paintPageLine(context, page, line, position, options, activeColor, inactiveColor, outline);
  }
  context.globalAlpha = 1;
  for (const { cue } of frame.countIns)
    paintCountIn(context, cue, position, options, family, weight, outline);
  context.restore();
}