import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paintKaraFunFull, KaraFunSceneImages } from '../../src/display/karafun-full-render';
import { parseKaraFunScene } from '../../src/domain/karafun-scene';

// ── Test harness ──────────────────────────────────────────────────────────────

type Op =
  | { op: 'setTransform'; values: number[] }
  | { op: 'clear' }
  | { op: 'translate'; x: number; y: number }
  | { op: 'scale'; x: number; y: number }
  | { op: 'fill'; color: string; alpha: number; composite: string; width: number; height: number }
  | { op: 'fillText'; text: string; x: number; y: number; color: string; alpha: number; font: string }
  | { op: 'strokeText'; text: string; color: string; lineWidth: number }
  | { op: 'image'; label: string; alpha: number; composite: string; dx: number; dy: number; dw?: number; dh?: number };

class FakeContext {
  readonly ops: Op[] = [];
  font = '';
  fillStyle = '';
  strokeStyle = '';
  lineJoin = '';
  textAlign = '';
  textBaseline = '';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  lineWidth = 1;
  private stack: Array<{ alpha: number; composite: string; fill: string; stroke: string; lineWidth: number }> = [];

  setTransform(a: number, _b: number, _c: number, _d: number, e: number, f: number): void {
    this.ops.push({ op: 'setTransform', values: [a, 0, 0, a, e, f] });
  }
  clearRect(): void { this.ops.push({ op: 'clear' }); }
  save(): void {
    this.stack.push({ alpha: this.globalAlpha, composite: this.globalCompositeOperation, fill: this.fillStyle, stroke: this.strokeStyle, lineWidth: this.lineWidth });
  }
  restore(): void {
    const s = this.stack.pop();
    if (!s) return;
    this.globalAlpha = s.alpha;
    this.globalCompositeOperation = s.composite;
    this.fillStyle = s.fill;
    this.strokeStyle = s.stroke;
    this.lineWidth = s.lineWidth;
  }
  fillRect(_x: number, _y: number, width: number, height: number): void {
    this.ops.push({ op: 'fill', color: String(this.fillStyle), alpha: this.globalAlpha, composite: this.globalCompositeOperation, width, height });
  }
  translate(x: number, y: number): void { this.ops.push({ op: 'translate', x, y }); }
  scale(x: number, y: number): void { this.ops.push({ op: 'scale', x, y }); }
  fillText(text: string, x: number, y: number): void {
    this.ops.push({ op: 'fillText', text, x, y, color: String(this.fillStyle), alpha: this.globalAlpha, font: this.font });
  }
  strokeText(text: string, _x: number, _y: number): void {
    this.ops.push({ op: 'strokeText', text, color: String(this.strokeStyle), lineWidth: this.lineWidth });
  }
  drawImage(bitmap: { label?: string }, dx: number, dy: number, dw?: number, dh?: number): void {
    this.ops.push({ op: 'image', label: bitmap.label ?? '', alpha: this.globalAlpha, composite: this.globalCompositeOperation, dx, dy, dw, dh });
  }
}

function fakeCanvas(width: number, height: number, context: FakeContext | null): HTMLCanvasElement {
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: (kind: string) => (kind === '2d' ? context : null),
  } as unknown as HTMLCanvasElement;
}

const sceneXml = (karaokeInside: string, effects: string) => parseKaraFunScene(
  `<root><karaoke version="1.0" producer="Recisio" duration="100">${karaokeInside}</karaoke>` +
  `<files><file index="0" label="bg.jpg"/><file index="1" label="near.jpg"/></files>${effects}</root>`,
);

const bitmap = (label: string) => ({ width: 100, height: 50, label }) as unknown as ImageBitmap;
const bitmaps: Record<string, ImageBitmap> = {
  'bg.jpg': bitmap('bg.jpg'),
  'near.jpg': bitmap('near.jpg'),
};
const resolveImages = { resolve: (label: string) => bitmaps[label] ?? null };

// ── Canvas mapping ────────────────────────────────────────────────────────────

test('painter covers the canvas with image layers and contain-letterboxes backing text', () => {
  // One image layer and one backing-vocal text layer, so both mappings appear.
  const scene = sceneXml(
    '<event id="1"><start>00:00:00,000</start><bgcolor>#204060</bgcolor></event>',
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>' +
    '<effect><id>1</id><enabled>-1</enabled><sync0>0</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>hi</text0></effect>',
  );

  // 16:9 canvas: image layers COVER (scale by width, overflow cropped top and
  // bottom so they reach the screen edges), while backing text stays CONTAIN
  // (letterboxed on the sides, anchored to the primary lyrics).
  const wide = new FakeContext();
  paintKaraFunFull(fakeCanvas(960, 540, wide), scene, 0.5);
  const transforms = wide.ops.filter(op => op.op === 'setTransform').map(op => (op as Extract<Op, { op: 'setTransform' }>).values);
  assert.deepEqual(transforms[0], [1, 0, 0, 1, 0, 0]);
  assert.deepEqual(transforms[1], [1.5, 0, 0, 1.5, 0, -90], 'image layers cover the canvas');
  assert.deepEqual(transforms[2], [1.125, 0, 0, 1.125, 120, 0], 'backing text is contain-letterboxed');
  // Canvas-wide effects return to device space afterwards.
  assert.deepEqual(transforms[transforms.length - 1], [1, 0, 0, 1, 0, 0]);

  // 4:3 canvas: cover and contain coincide — exact fit, no bars.
  const exact = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, exact), scene, 0.5);
  const exactTransforms = exact.ops.filter(op => op.op === 'setTransform').map(op => (op as Extract<Op, { op: 'setTransform' }>).values);
  assert.deepEqual(exactTransforms[1], [1, 0, 0, 1, 0, 0]);
  assert.deepEqual(exactTransforms[2], [1, 0, 0, 1, 0, 0]);

  // Taller-than-4:3 canvas: image layers cover by height (overflow cropped
  // sideways), text fits by width (bars top and bottom).
  const tall = new FakeContext();
  paintKaraFunFull(fakeCanvas(480, 640, tall), scene, 0.5);
  const coverScale = 640 / 480;
  const containScale = 480 / 640;
  const tallTransforms = tall.ops.filter(op => op.op === 'setTransform').map(op => (op as Extract<Op, { op: 'setTransform' }>).values);
  assert.deepEqual(tallTransforms[1], [coverScale, 0, 0, coverScale, (480 - 640 * coverScale) / 2, 0]);
  assert.deepEqual(tallTransforms[2], [containScale, 0, 0, containScale, 0, (640 - 480 * containScale) / 2]);
});

test('painter caps the device pixel ratio at 2', () => {
  const canvas = fakeCanvas(640, 480, new FakeContext());
  paintKaraFunFull(canvas, sceneXml('', ''), 0, { pixelRatio: 3 });
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 960);
});

test('painter is a no-op when the canvas has no 2d context', () => {
  assert.doesNotThrow(() => paintKaraFunFull(fakeCanvas(640, 480, null), sceneXml('', ''), 0));
});

// ── Background ────────────────────────────────────────────────────────────────

test('painter lays a neutral base and replaces it with a canvas-wide kit background color', () => {
  const scene = sceneXml('<event id="1"><start>00:00:00,000</start><bgcolor>#204060</bgcolor></event>', '');
  const context = new FakeContext();
  // 16:9 canvas: backgrounds are ambient, so the base and the kit color must
  // cover the full canvas instead of stopping at the 640×480 scene rectangle.
  paintKaraFunFull(fakeCanvas(960, 540, context), scene, 1, { images: resolveImages });
  const fills = context.ops.filter(op => op.op === 'fill') as Array<Extract<Op, { op: 'fill' }>>;
  assert.equal(fills[0].color, '#000000');
  assert.equal(fills[0].width, 960);
  assert.equal(fills[0].height, 540);
  assert.equal(fills[1].color, '#204060FF');
  assert.equal(fills[1].width, 960);
  assert.equal(fills[1].height, 540);
});

test('painter keeps the neutral base when the kit declares no background event', () => {
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), sceneXml('', ''), 1, { images: resolveImages });
  const fills = context.ops.filter(op => op.op === 'fill') as Array<Extract<Op, { op: 'fill' }>>;
  assert.deepEqual(fills.map(fill => fill.color), ['#000000']);
});

test('painter fills the whole canvas with the bump flash', () => {
  const scene = sceneXml('<event id="1"><start>00:00:00,000</start><bgcolor>#204060</bgcolor><bump/></event>', '');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(960, 540, context), scene, 0, { images: resolveImages });
  const fills = context.ops.filter(op => op.op === 'fill') as Array<Extract<Op, { op: 'fill' }>>;
  const flash = fills.find(fill => fill.composite === 'lighter');
  assert.ok(flash, 'the bump flash is drawn');
  assert.equal(flash.width, 960);
  assert.equal(flash.height, 540);
  // The pulse lifts the frame in its own background color at a tenth peak
  // opacity instead of whiting it out.
  assert.equal(flash.color, '#204060FF');
  assert.equal(flash.alpha, 0.1);
});

// ── Images ────────────────────────────────────────────────────────────────────

test('painter draws image layers farthest first and honors additive blending', () => {
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled><depth>500</depth>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>' +
    '<effect><id>52</id><enabled>-1</enabled><depth>-300</depth><alphablending>Additive</alphablending>' +
    '<anim0>0|ChgBgImg:LibImage=near.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 0.5, { images: resolveImages });
  const images = context.ops.filter(op => op.op === 'image') as Array<Extract<Op, { op: 'image' }>>;
  assert.deepEqual(images.map(image => image.label), ['bg.jpg', 'near.jpg']);
  assert.equal(images[1].composite, 'lighter');
  assert.equal(images[0].composite, 'source-over');
});

test('painter routes non-additive image layers through the configured composite operation', () => {
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>' +
    '<effect><id>52</id><enabled>-1</enabled><alphablending>Additive</alphablending>' +
    '<anim0>0|ChgBgImg:LibImage=near.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 0.5, { images: resolveImages, opacityComposite: 'overlay' });
  const images = context.ops.filter(op => op.op === 'image') as Array<Extract<Op, { op: 'image' }>>;
  assert.equal(images[0].composite, 'overlay');
  assert.equal(images[1].composite, 'lighter', 'additive layers keep additive blending');
});

test('painter magnifies a layer by its depth perspective and projects its offset from the scene center', () => {
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled><offsetx>100</offsetx>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear|ChgFloatDepth:TargetFloat=-9,TransTime=0,TransType=Linear</anim0></effect>');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 0.5, { images: resolveImages });
  // Depth −9 projects to 10/(10−9) = 10x, and the layer's 100-unit offset from
  // the scene center scales with it: the anchor lands at 320 + 100·10 = 1320.
  const scales = context.ops.filter(op => op.op === 'scale') as Array<Extract<Op, { op: 'scale' }>>;
  assert.ok(scales.some(s => Math.abs(s.x - 10) < 0.001), 'depth -9 magnifies 10x');
  const moves = context.ops.filter(op => op.op === 'translate') as Array<Extract<Op, { op: 'translate' }>>;
  assert.ok(moves.some(m => Math.abs(m.x - 1320) < 0.001 && Math.abs(m.y - 240) < 0.001), 'offset projected from the scene center');
});

test('painter accepts the image cache instance directly without losing its receiver', async () => {
  // The painter must invoke resolve as a method on the options object, not
  // extract it: extracting drops `this` and crashes on a class instance.
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled><depth>0</depth>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>');
  const previous = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => bitmap('bg.jpg');
  try {
    const images = new KaraFunSceneImages({ fetchBytes: async () => new Uint8Array([1, 2, 3, 4]).buffer });
    images.use('gen-1');
    await images.load('bg.jpg');
    const context = new FakeContext();
    assert.doesNotThrow(() => paintKaraFunFull(fakeCanvas(640, 480, context), scene, 0.5, { images }));
    const drawn = context.ops.filter(op => op.op === 'image') as Array<Extract<Op, { op: 'image' }>>;
    assert.deepEqual(drawn.map(image => image.label), ['bg.jpg']);
  } finally {
    if (previous) globalThis.createImageBitmap = previous;
    else delete (globalThis as Record<string, unknown>).createImageBitmap;
  }
});

test('painter slides an entering image one panel width and eases it into place', () => {
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>100|ChgBgImg:LibImage=bg.jpg,Effect=MoveLeft,TransitionTime=1,TransType=Linear</anim0></effect>');
  const context = new FakeContext();
  // Mid-transition: the image center is half a panel right of its home — the
  // slide distance is the scene plane's width, since every texture is stretched
  // across the plane regardless of its bitmap's pixel size.
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 1.5, { images: resolveImages });
  const moves = context.ops.filter(op => op.op === 'translate') as Array<Extract<Op, { op: 'translate' }>>;
  assert.ok(moves.some(move => Math.abs(move.x - 640) < 0.001 && Math.abs(move.y - 240) < 0.001));
});

test('painter slides a vertical push by the visible plane height at 16:9', () => {
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>100|ChgBgImg:LibImage=bg.jpg,Effect=MoveTop,TransitionTime=1,TransType=Linear</anim0></effect>');
  const context = new FakeContext();
  // 16:9 canvas: the 640×480 plane covers by width, so only 360 units of its
  // height stay visible. A vertical push slides by the VISIBLE height (360),
  // not the full 480, so the image lands exactly on the screen edges. Mid-
  // transition the center sits half a visible-height below home (240 + 180).
  paintKaraFunFull(fakeCanvas(960, 540, context), scene, 1.5, { images: resolveImages });
  const moves = context.ops.filter(op => op.op === 'translate') as Array<Extract<Op, { op: 'translate' }>>;
  assert.ok(moves.some(move => Math.abs(move.x - 320) < 0.001 && Math.abs(move.y - 420) < 0.001));
});

test('painter draws a backdrop push as two edge-adjacent panels sliding together', () => {
  // The outgoing panel travels one panel width behind the incoming one, so the
  // pair stays seamless across the screen instead of sliding over bare backdrop.
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>100|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear' +
    '|ChgBgImg:LibImage=near.jpg,Effect=MoveLeft,TransitionTime=100,TransType=Linear</anim0></effect>');
  // At the start of the push the outgoing panel still fills its home position
  // and the incoming one waits one plane width off to the right.
  const startContext = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, startContext), scene, 1, { images: resolveImages });
  const startMoves = startContext.ops.filter(op => op.op === 'translate') as Array<Extract<Op, { op: 'translate' }>>;
  assert.ok(startMoves.some(move => Math.abs(move.x - 320) < 0.001 && Math.abs(move.y - 240) < 0.001));
  assert.ok(startMoves.some(move => Math.abs(move.x - 960) < 0.001 && Math.abs(move.y - 240) < 0.001));

  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 51, { images: resolveImages });
  const images = context.ops.filter(op => op.op === 'image') as Array<Extract<Op, { op: 'image' }>>;
  assert.deepEqual(images.map(image => image.label), ['bg.jpg', 'near.jpg']);
  const moves = context.ops.filter(op => op.op === 'translate') as Array<Extract<Op, { op: 'translate' }>>;
  // Halfway through: the pair has travelled half a plane, edges still glued.
  assert.ok(moves.some(move => Math.abs(move.x) < 0.001 && Math.abs(move.y - 240) < 0.001));
  assert.ok(moves.some(move => Math.abs(move.x - 640) < 0.001 && Math.abs(move.y - 240) < 0.001));
  // Both panels are stretched across the whole plane, and the outgoing one
  // overlaps one device pixel under the incoming one so the shared edge cannot
  // antialias against the backdrop into a hairline seam.
  const outgoing = images.find(image => image.label === 'bg.jpg');
  const incoming = images.find(image => image.label === 'near.jpg');
  assert.ok(outgoing && incoming);
  assert.equal(outgoing.dx, -320);
  assert.equal(outgoing.dw, 641);
  assert.equal(outgoing.dh, 480);
  assert.equal(incoming.dw, 640);
  assert.equal(incoming.dh, 480);
});

test('painter skips image references that do not resolve', () => {
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>0|ChgBgImg:LibImage=missing.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 0.5, { images: resolveImages });
  assert.equal(context.ops.some(op => op.op === 'image'), false);
});

// ── Text ──────────────────────────────────────────────────────────────────────

test('painter draws syllables with their face, fill and outline', () => {
  const scene = sceneXml('',
    '<effect><id>1</id><enabled>-1</enabled>' +
    '<sync0>5</sync0><font>F.ttf*28</font><textcount>1</textcount><text0>hi</text0>' +
    '<activecolor>FF0000</activecolor><framecolor>FFFFFF</framecolor></effect>');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 1, { images: resolveImages });
  const strokes = context.ops.filter(op => op.op === 'strokeText') as Array<Extract<Op, { op: 'strokeText' }>>;
  const fills = context.ops.filter(op => op.op === 'fillText') as Array<Extract<Op, { op: 'fillText' }>>;
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].color, '#FFFFFFFF');
  assert.equal(strokes[0].lineWidth, 28 * 0.04);
  assert.equal(fills.length, 1);
  assert.equal(fills[0].text, 'hi');
  assert.equal(fills[0].color, '#FF0000FF');
  assert.equal(fills[0].font, '28px "F.ttf", Arial, sans-serif');
});

test('painter scales backing-text glyphs by the backing-text camera law', () => {
  const scene = sceneXml('',
    '<effect><id>1</id><enabled>-1</enabled>' +
    '<sync0>5</sync0><font>F.ttf*28</font><offsetz>30</offsetz><textcount>1</textcount><text0>hi</text0></effect>');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 1, { images: resolveImages });
  // offsetz 30 pulls the 2.4x text magnification back through the depth
  // projection: 2.4 · 28/(28+30) = 1.1586.
  const scales = context.ops.filter(op => op.op === 'scale') as Array<Extract<Op, { op: 'scale' }>>;
  assert.ok(scales.some(s => Math.abs(s.x - (2.4 * 28) / 58) < 0.001), 'offsetz 30 scales 1.1586x');
});

test('painter divides backing-text effect depth through the farther text camera distance', () => {
  const scene = sceneXml('',
    '<effect><id>1</id><enabled>-1</enabled>' +
    '<sync0>0</sync0><font>F.ttf*28</font>' +
    '<seltexteffect>ZoomOutAndIn*0.594604*1*1*1</seltexteffect>' +
    '<textcount>1</textcount><text0>hi</text0></effect>');
  const context = new FakeContext();
  // At the quadratic's vertex (age ≈ 0.673s) the effect depth is +10: the text
  // camera distance 64 shrinks the glyph to 64/74 ≈ 0.865x — not the 0.5x the
  // image layers' distance 10 would give.
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 0.673, { images: resolveImages });
  const scales = context.ops.filter(op => op.op === 'scale') as Array<Extract<Op, { op: 'scale' }>>;
  assert.ok(scales.some(s => Math.abs(s.x - 2.4 * 64 / 74) < 0.001), 'vertex depth shrinks through distance 64');
});

// ── Reduced motion ────────────────────────────────────────────────────────────

test('painter under reduced motion drops images, flashes and grades', () => {
  const scene = sceneXml(
    '<event id="1"><start>00:00:00,000</start><bump/></event>',
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=MoveLeft,TransitionTime=2,TransType=Linear</anim0></effect>');
  const context = new FakeContext();
  paintKaraFunFull(fakeCanvas(640, 480, context), scene, 0.1, { reducedMotion: true, images: resolveImages });
  assert.equal(context.ops.some(op => op.op === 'image'), false);
  // Only the neutral base fill remains — no flash, no grade.
  const fills = context.ops.filter(op => op.op === 'fill') as Array<Extract<Op, { op: 'fill' }>>;
  assert.deepEqual(fills.map(fill => fill.color), ['#000000']);
});

// ── Image cache ───────────────────────────────────────────────────────────────

test('scene image cache serves decoded bitmaps and drops them on generation change', async () => {
  const closed: string[] = [];
  const fetches: string[] = [];
  const source = {
    fetchBytes: async (label: string) => {
      fetches.push(label);
      return new Uint8Array([1, 2, 3]).buffer;
    },
  };
  const images = new KaraFunSceneImages(source);
  const createImageBitmap = async (blob: Blob) => ({ width: 2, height: 2, close: () => closed.push('bitmap') }) as unknown as ImageBitmap;
  const originalCreate = globalThis.createImageBitmap;
  globalThis.createImageBitmap = createImageBitmap as typeof globalThis.createImageBitmap;
  try {
    images.use('gen-1');
    const first = await images.load('bg.jpg');
    assert.ok(first);
    // Second load is a cache hit; the source is fetched once.
    assert.equal(await images.load('bg.jpg'), first);
    assert.deepEqual(fetches, ['bg.jpg']);
    assert.equal(images.resolve('bg.jpg'), first);

    // A generation change drops (and closes) every cached bitmap.
    images.use('gen-2');
    assert.deepEqual(closed, ['bitmap']);
    assert.equal(images.resolve('bg.jpg'), null);
    const second = await images.load('bg.jpg');
    assert.ok(second && second !== first);
  } finally {
    globalThis.createImageBitmap = originalCreate;
  }
});

test('scene image cache discards loads that settle after a generation change', async () => {
  let resolveFetch: ((value: ArrayBuffer) => void) | null = null;
  const images = new KaraFunSceneImages({
    fetchBytes: () => new Promise<ArrayBuffer>(resolve => { resolveFetch = resolve; }),
  });
  const originalCreate = globalThis.createImageBitmap;
  globalThis.createImageBitmap = (async () => ({ width: 1, height: 1, close: () => {} })) as typeof globalThis.createImageBitmap;
  try {
    images.use('gen-1');
    const load = images.load('bg.jpg');
    images.use('gen-2'); // generation changes while the fetch is in flight
    resolveFetch!(new Uint8Array([1]).buffer);
    assert.equal(await load, null);
    assert.equal(images.resolve('bg.jpg'), null);
  } finally {
    globalThis.createImageBitmap = originalCreate;
  }
});

test('painter bakes the image tint into a scratch surface and scales draw alpha by it', () => {
  const scene = sceneXml('',
    '<effect><id>51</id><enabled>-1</enabled><imagecolor>#EEAEBE00</imagecolor>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear' +
    '|ChgColImageColor:TargetColor=#EEAEBEFF,FadeTime=2</anim0></effect>');
  const scratchOps: Op[][] = [];
  class FakeOffscreenCanvas {
    readonly width: number;
    readonly height: number;
    readonly ctx = new FakeContext();
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
      scratchOps.push(this.ctx.ops);
    }
    getContext(kind: string): unknown { return kind === '2d' ? this.ctx : null; }
  }
  (globalThis as Record<string, unknown>).OffscreenCanvas = FakeOffscreenCanvas;
  try {
    const context = new FakeContext();
    paintKaraFunFull(fakeCanvas(640, 480, context), scene, 1, { images: resolveImages });
    // Scratch surface: bitmap, opaque RGB multiply pass, then destination-in
    // against the source bitmap to restore its alpha channel.
    assert.equal(scratchOps.length, 1);
    const [tintDraw, tintFill, tintMask] = scratchOps[0] as Array<Extract<Op, { op: 'fill' | 'image' }>>;
    assert.equal(tintDraw.op, 'image');
    assert.equal(tintDraw.label, 'bg.jpg');
    assert.equal(tintDraw.composite, 'source-over');
    assert.equal(tintFill.op, 'fill');
    assert.equal(tintFill.color, '#eeaebe');
    assert.equal(tintFill.composite, 'multiply');
    assert.equal(tintFill.width, 100);
    assert.equal(tintFill.height, 50);
    assert.equal(tintMask.op, 'image');
    assert.equal(tintMask.label, 'bg.jpg');
    assert.equal(tintMask.composite, 'destination-in');
    // The main canvas draws the tinted surface (unlabelled), with the tint's
    // alpha as the draw alpha and the layer's composite mode.
    const drawn = context.ops.filter(op => op.op === 'image') as Array<Extract<Op, { op: 'image' }>>;
    assert.equal(drawn.length, 1);
    assert.equal(drawn[0].label, '');
    assert.equal(drawn[0].composite, 'source-over');
    assert.ok(Math.abs(drawn[0].alpha - 128 / 255) < 1e-9);
    // The same tint again reuses the scratch surface instead of rebuilding it.
    paintKaraFunFull(fakeCanvas(640, 480, new FakeContext()), scene, 1, { images: resolveImages });
    assert.equal(scratchOps.length, 1);
  } finally {
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
  }
});