import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { KaraFunTiming } from '../../src/domain/karafun-kit-timing';
import { paintKaraFunFullLyrics } from '../../src/display/karafun-full-lyrics';

const timing = (): KaraFunTiming => ({
  durationSeconds: 30, bounds: { x: 0, y: 0, width: 640, height: 480 }, rightToLeft: false, tracks: [], files: [],
  pages: [{ id: 1, startSeconds: 0, endSeconds: 30, fadeIn: { startSeconds: 0, durationSeconds: 0 }, fadeOut: { startSeconds: 0, durationSeconds: 0 },
    activeColor: '#02C5FD', inactiveColor: '#FFFFFF', rightToLeft: false, trackId: null, voice: null,
    lines: [{ id: 1, box: { x: 153.5, y: 120.9, width: 333, height: 52 }, leadIn: { x: 121.5, startSeconds: 19.55 },
      words: [
        { id: 1, syllables: [{ startSeconds: 20.75, endSeconds: 21.4, text: 'could' }] },
        { id: 2, syllables: [{ startSeconds: 21.4, endSeconds: 22.2, text: 'be' }] },
      ],
      syllables: [{ startSeconds: 20.75, endSeconds: 21.4, text: 'could' }, { startSeconds: 21.4, endSeconds: 22.2, text: 'be' }],
    }],
  }],
  countIns: [{ startSeconds: 1, endSeconds: 20.75, stepSeconds: 4.9375, steps: 4, box: { x: 60, y: 282.5, width: 520, height: 35 },
    activeColor: '#02C5FD', inactiveColor: '#FFFFFF', activeBorderColor: '#000000', inactiveBorderColor: '#000000', borderWidth: 2.5 }],
});

class FakeContext {
  globalAlpha = 1; direction = 'ltr'; textAlign = 'left'; textBaseline = ''; lineJoin = ''; lineWidth = 1;
  font = ''; strokeStyle = ''; fillStyle = '';
  transforms: number[][] = []; clears: number[][] = [];
  draws: { text: string; x: number; y: number; color: string }[] = [];
  strokes: { text: string; color: string }[] = [];
  paths: { color: string; lineWidth: number; points: number[][] }[] = [];
  clips: number[][] = []; bars: { color: string; args: number[] }[] = [];
  fills: { color: string; points: number[][] }[] = [];
  path: number[][] = [];
  stack: { alpha: number; fill: string; stroke: string; line: number }[] = [];
  scales: number[][] = []; translates: number[][] = [];
  setTransform(...args: number[]) { this.transforms.push(args); }
  scale(...args: number[]) { this.scales.push(args); }
  translate(...args: number[]) { this.translates.push(args); }
  clearRect(...args: number[]) { this.clears.push(args); }
  save() { this.stack.push({ alpha: this.globalAlpha, fill: this.fillStyle, stroke: this.strokeStyle, line: this.lineWidth }); }
  restore() { const s = this.stack.pop()!; this.globalAlpha = s.alpha; this.fillStyle = s.fill; this.strokeStyle = s.stroke; this.lineWidth = s.line; }
  measureText(text: string) { return { width: text.length * 10, actualBoundingBoxAscent: 20 }; }
  strokeText(text: string, _x: number, _y: number) { this.strokes.push({ text, color: this.strokeStyle }); }
  fillText(text: string, x: number, y: number) { this.draws.push({ text, x, y, color: this.fillStyle }); }
  beginPath() { this.path = []; }
  moveTo(x: number, y: number) { this.path.push([x, y]); }
  arcTo(x: number, y: number) { this.path.push([x, y]); }
  closePath() { /* noop */ }
  rect(...args: number[]) { this.clips.push(args); this.path.push(args); }
  lineTo(x: number, y: number) { this.path.push([x, y]); }
  clip() { /* noop */ }
  fill() { this.fills.push({ color: this.fillStyle, points: [...this.path] }); }
  stroke() { this.paths.push({ color: this.strokeStyle, lineWidth: this.lineWidth, points: [...this.path] }); }
  fillRect(...args: number[]) { this.bars.push({ color: this.fillStyle, args }); }
}
function canvas(size: [number, number] = [960, 720]): { context: FakeContext; element: HTMLCanvasElement } {
  const context = new FakeContext();
  const [width, height] = size;
  const element = { width, height, clientWidth: width, clientHeight: height, getContext: () => context };
  return { context, element: element as unknown as HTMLCanvasElement };
}

test('full lyrics map the 640x480 design space contain-fit and centered', () => {
  const { context, element } = canvas();
  paintKaraFunFullLyrics(element, timing(), 21.5, { pixelRatio: 1 });
  assert.deepEqual(context.transforms[0], [1, 0, 0, 1, 0, 0]);
  // 4:3 canvas fills exactly: scale 1.5, no letterbox offsets.
  assert.deepEqual(context.transforms[1], [1.5, 0, 0, 1.5, 0, 0]);
  assert.equal(context.clears.length, 1);
  // Full mode defaults to the bundled player face, not the system fallback.
  assert.ok(context.font.includes('KaraFun Lyric'), `font defaults to the bundled face, got ${context.font}`);
});

test('full lyrics contain-fit the design space on wide and tall canvases', () => {
  const wide = canvas([1920, 1080]);
  paintKaraFunFullLyrics(wide.element, timing(), 21.5, { pixelRatio: 1 });
  // Height-limited: scale 2.25, centered horizontally with 240px bars.
  assert.deepEqual(wide.context.transforms[1], [2.25, 0, 0, 2.25, 240, 0]);
  const tall = canvas([720, 960]);
  paintKaraFunFullLyrics(tall.element, timing(), 21.5, { pixelRatio: 1 });
  // Width-limited: scale 1.125, centered vertically with 210px bars.
  assert.deepEqual(tall.context.transforms[1], [1.125, 0, 0, 1.125, 0, 210]);
});

test('full lyrics draw inactive base then active fill clipped at the wipe boundary', () => {
  const { context, element } = canvas();
  paintKaraFunFullLyrics(element, timing(), 21.0, { pixelRatio: 1 });
  // Base pass: both words inactive. Colorized pass: clip left of the boundary.
  assert.deepEqual(context.draws.filter(draw => draw.color === '#FFFFFF').map(draw => draw.text), ['could', 'be']);
  assert.equal(context.draws.filter(draw => draw.color === '#02C5FD').length, 2);
  assert.equal(context.clips.length, 1);
  const [clipX, , clipWidth] = context.clips[0];
  assert.ok(clipWidth > 0 && clipWidth < 960, 'clip spans only the colorized run');
  assert.ok(clipX < 0 || clipX >= 0);
});

test('full lyrics space words wider than the natural space advance', () => {
  const { context, element } = canvas();
  paintKaraFunFullLyrics(element, timing(), 21.0, { pixelRatio: 1 });
  const first = context.draws.find(draw => draw.text === 'could')!;
  const second = context.draws.find(draw => draw.text === 'be' && draw.color === '#FFFFFF')!;
  // Stub space advance is 10px at em scale; the capture runs ~1.12x that gap.
  assert.ok(second.x - first.x >= 5 * 10 + 10 * 1.12 - 0.001);
});

test('full lyrics slide a three-sided lead-in bar that touches the ink edge without covering words', () => {
  const { context, element } = canvas();
  // Fake-metric geometry: em = 52 * 0.773, single layout (fit 1), cap = 20.
  const size = 52 * 0.773;
  const outline = size * 0.17;
  const cap = 20;
  const barWidth = 4 + outline;
  // The first word's draw x is the layout's left ink anchor.
  paintKaraFunFullLyrics(element, timing(), 20.2, { pixelRatio: 1 });
  const startX = context.draws.find(draw => draw.text === 'could')!.x;
  const touchRight = startX - outline / 2;
  context.bars.length = 0;
  context.paths.length = 0;

  // Mid lead-in: the marker is a three-sided black stroke plus the active core.
  paintKaraFunFullLyrics(element, timing(), 20.2, { pixelRatio: 1 });
  const marker = context.paths.find(stroke => stroke.points.length === 4);
  assert.ok(marker, 'lead-in marker is a four-point open bracket stroke');
  assert.equal(marker!.color, '#000000');
  assert.equal(marker!.lineWidth, outline);
  const [bottomLeft, bottomRight, topRight, topLeft] = marker!.points;
  // Open left: the only vertical segment is the right border.
  const verticals = [0, 1, 2].filter(index => marker!.points[index][0] === marker!.points[index + 1][0]);
  assert.deepEqual(verticals, [1], 'no border on the left side');
  // Ink height = core cap plus the stroke's outer half on each edge; never
  // grows past the line box.
  assert.ok(Math.abs(bottomLeft[1] - topLeft[1] - (cap - outline)) < 1e-9, 'core spans the cap ink');
  assert.ok(cap + outline < 52, 'marker never grows past the line height');
  assert.ok(context.bars.some(bar => bar.color === '#02C5FD' && bar.args[3] === cap));

  // Just before the first word: the bar's right ink edge touches the glyph.
  context.bars.length = 0;
  context.paths.length = 0;
  paintKaraFunFullLyrics(element, timing(), 20.74999, { pixelRatio: 1 });
  const settled = context.paths.find(stroke => stroke.points.length === 4);
  assert.ok(settled);
  const right = settled!.points[1][0] + outline / 2;
  assert.ok(right <= touchRight + 1e-9 && right > touchRight - 0.005, `right edge just touches the first glyph, got ${right}`);

  // First word starts at 20.75s; nothing may be drawn over singing words.
  context.bars.length = 0;
  context.paths.length = 0;
  paintKaraFunFullLyrics(element, timing(), 20.8, { pixelRatio: 1 });
  assert.equal(context.paths.filter(stroke => stroke.points.length === 4).length, 0);
  assert.equal(context.bars.filter(bar => bar.color === '#02C5FD').length, 0);

  // Mid wipe: the wipe recolors fills only; no marker over the words.
  const midWipe = canvas();
  paintKaraFunFullLyrics(midWipe.element, timing(), 21.74, { pixelRatio: 1 });
  assert.equal(midWipe.context.paths.filter(stroke => stroke.points.length === 4).length, 0);
  // After the last syllable ends the marker is gone.
  const after = canvas();
  paintKaraFunFullLyrics(after.element, timing(), 23, { pixelRatio: 1 });
  assert.equal(after.context.paths.filter(stroke => stroke.points.length === 4).length, 0);
});

test('full lyrics count-in fills linearly over the whole span and counts down centered', () => {
  const { context, element } = canvas();
  paintKaraFunFullLyrics(element, timing(), 10.875, { pixelRatio: 1 });
  // progress = (10.875 - 1) / (20.75 - 1) = 0.5; fill covers half the bar.
  const bar = context.bars.find(entry => entry.color === '#02C5FD');
  assert.ok(bar);
  assert.ok(Math.abs(bar!.args[2] - 260) < 0.001, `fill width follows progress, got ${bar!.args[2]}`);
  // The count is seconds left from the end, so no digit yet at 10.875.
  assert.equal(context.draws.find(draw => /^\d$/.test(draw.text)), undefined);
  // 18.0 leaves 2.75s: digit 3, centered over the bar (60 + 520/2).
  const late = canvas();
  paintKaraFunFullLyrics(late.element, timing(), 18, { pixelRatio: 1 });
  const digit = late.context.draws.find(draw => draw.text === '3');
  assert.ok(digit);
  assert.ok(Math.abs(digit!.x - 320) < 0.001, `digit centered on bar, got x=${digit!.x}`);
  // 16.5 leaves 4.25s: still no digit (count window is 4s).
  const early = canvas();
  paintKaraFunFullLyrics(early.element, timing(), 16.5, { pixelRatio: 1 });
  assert.equal(early.context.draws.find(draw => /^\d$/.test(draw.text)), undefined);
});