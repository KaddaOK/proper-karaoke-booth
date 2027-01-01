import {
  evaluateKaraFunScene,
  karaFunTextScale,
  KARAFUN_SCENE_WIDTH,
  KARAFUN_SCENE_HEIGHT,
  type KaraFunDrawItem,
} from '../domain/karafun-evaluator';
import type { KaraFunScene } from '../domain/karafun-scene';

// Canvas 2D painter for the full-fidelity KaraFun scene renderer. It consumes
// the evaluator's draw list (every visual derives from song position). Image
// layers map into the canvas with a centered COVER transform: the 640×480 scene
// plane is scaled up until it covers the whole canvas (overflow cropped), so
// backgrounds and effects reach all four edges at any aspect ratio. Backing-
// vocal text keeps the centered CONTAIN mapping so it stays anchored to the
// primary lyrics. Background colors, color grades and bump flashes are
// canvas-wide effects: they fill the whole canvas so no letterbox bars are
// visible. Primary lyrics, count-ins and progress bars are NOT drawn here — the
// booth lyric painter keeps its own transparent canvas on top.

// Neutral canvas color when the kit provides no background event (also the
// reduced-motion fallback).
const NEUTRAL_BACKGROUND = '#000000';

// Bump-flash peak opacity. The cue reads as a momentary on-beat lift of the
// frame, not a whiteout, so the tint never covers the canvas at full strength.
const BUMP_FLASH_ALPHA = 0.1;

// Perspective projection for depth: a layer at depth d sits D units nearer
// (d < 0) or farther (d > 0) than the nominal plane, and the lookAt camera
// magnifies it by D/(D+d). Calibrated to observed kit behavior: depth −1 makes
// a layer ~10% larger, −3 larger still, and −9 fills the screen with a single
// detail of a patterned backdrop (one ring of a ring-grid mask, say).
const DEPTH_DISTANCE = 10;

// Magnification cap, so an extreme depth value can never flip or blow up the
// scale (the denominator would reach zero or go negative).
const MAX_DEPTH_SCALE = 10;

function perspectiveScale(depth: number): number {
  const factor = Math.max(DEPTH_DISTANCE / MAX_DEPTH_SCALE, DEPTH_DISTANCE + depth);
  return DEPTH_DISTANCE / factor;
}

// Backing-text depth projection: the selection effect's zoom depth divides
// through its own, much farther camera distance than the image layers'.
// Measured against HotToGo's ZoomOutAndIn: the vertex shrinks glyphs to ~0.87x
// rather than 0.5x, and a fly-past glyph reaches ~2x around 2s instead of
// slamming the magnification cap at 1.6s; the divide also spreads syllables
// apart and pulls them together as their depths change, matching the captures.
const TEXT_EFFECT_DEPTH_DISTANCE = 64;

function textPerspectiveScale(depth: number): number {
  const factor = Math.max(TEXT_EFFECT_DEPTH_DISTANCE / MAX_DEPTH_SCALE, TEXT_EFFECT_DEPTH_DISTANCE + depth);
  return TEXT_EFFECT_DEPTH_DISTANCE / factor;
}



// lookAt projection of a scene-space point: magnification is centered on the
// camera axis (the scene center), so a layer's offset from center scales with
// its perspective factor, not just its own size.
function projectPoint(x: number, y: number, perspective: number): { x: number; y: number } {
  return {
    x: KARAFUN_SCENE_WIDTH / 2 + (x - KARAFUN_SCENE_WIDTH / 2) * perspective,
    y: KARAFUN_SCENE_HEIGHT / 2 + (y - KARAFUN_SCENE_HEIGHT / 2) * perspective,
  };
}

export type KaraFunFullRenderOptions = {
  width?: number;
  height?: number;
  // Device pixel ratio; capped at 2 so a 3x+ display cannot quadruple fill cost.
  pixelRatio?: number;
  reducedMotion?: boolean;
  // Layer indices to suppress (preview-harness isolation); see the evaluator.
  hiddenLayers?: ReadonlySet<number>;
  // Resolves a scene image reference (kit manifest label) to a decoded bitmap.
  // References that resolve to null are skipped silently.
  images?: { resolve(reference: string): ImageBitmap | null };
  // Composite operation for image layers that do not declare additive
  // blending. The kit markup names only {Opacity, Additive} and never says
  // what "Opacity" composites against the layers below it, so this is an
  // experimental knob for comparing candidate composites against reference
  // captures; plain source-over stays the default.
  opacityComposite?: 'source-over' | 'overlay' | 'lighter' | 'multiply' | 'screen';
  // Font family used when a text layer names no face (or the face is unavailable).
  fontFamily?: string;
};

const DEFAULT_FONT_FAMILY = 'Arial, sans-serif';

// Enter-transition slide for a ChgBgImg effect. The name is the travel
// direction of the incoming image: MoveLeft enters from the right edge and
// travels left. The outgoing image travels the same way one panel ahead, so the
// pair reads as a single panorama sliding across the screen. Every image layer's
// texture is stretched across the scene plane, and the slide/adjacency extent is
// the plane's VISIBLE (cover-cropped) dimensions: the incoming image lands
// exactly on the visible region and the outgoing one clears it exactly, at any
// aspect ratio. Backdrop bitmaps narrower than the plane (flash masks) fill the
// screen without showing their edges, and wider ones (panorama halves) do not
// appear zoomed in.
const ENTER_SLIDES: Record<string, [number, number]> = {
  moveleft: [1, 0],
  moveright: [-1, 0],
  movetop: [0, 1],
  movebottom: [0, -1],
};

function enterOffset(effect: string, progress: number, extentWidth: number, extentHeight: number): [number, number] {
  const slide = ENTER_SLIDES[effect.toLowerCase()];
  if (!slide) return [0, 0];
  const remaining = 1 - Math.max(0, Math.min(1, progress));
  return [slide[0] * extentWidth * remaining, slide[1] * extentHeight * remaining];
}

function alphaOf(color: string): number {
  return color.length >= 9 ? parseInt(color.slice(7, 9), 16) / 255 : 1;
}

function fontString(face: string | null, pointSize: number, fallback: string): string {
  const size = pointSize > 0 ? pointSize : 28;
  return `${size}px ${face ? `"${face}", ` : ''}${fallback}`;
}

// Outline weight per frametype. Frame1..5 step thicker; Neon and Shadow get
// their own treatment below. Unknown frametypes fall back to the thin frame.
function outlineWidth(frametype: string, pointSize: number): number {
  const size = pointSize > 0 ? pointSize : 28;
  const match = /^frame([1-5])$/i.exec(frametype);
  if (match) return size * (0.05 + 0.03 * Number(match[1]));
  if (/^neon$/i.test(frametype)) return size * 0.06;
  return Math.max(1, size * 0.04); // FrameThin and anything unrecognized
}

function drawSyllable(context: CanvasRenderingContext2D, item: Extract<KaraFunDrawItem, { kind: 'syllable' }>, fallbackFamily: string): void {
  const { x, y, scale } = item.transform;
  const pointSize = item.font.pointSize > 0 ? item.font.pointSize : 28;
  context.save();
  context.globalAlpha = Math.max(0, Math.min(1, item.alpha));
  const perspective = textPerspectiveScale(item.depth);
  const total = scale * perspective * karaFunTextScale(item.layerDepth);
  // Magnification is centered on the camera axis, so the glyph anchor moves to
  // its projected position and the glyph scales around that anchor.
  const anchor = projectPoint(x, y, perspective);
  context.translate(anchor.x, anchor.y);
  if (total !== 1) context.scale(total, total);
  context.translate(-x, -y);
  context.font = fontString(item.font.face, pointSize, fallbackFamily);
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  if (/^shadow$/i.test(item.frametype)) {
    // Shadow: a dark offset copy beneath the glyph, no stroke.
    context.fillStyle = '#00000088';
    context.fillText(item.text, x + pointSize * 0.06, y + pointSize * 0.06);
  } else if (alphaOf(item.outline) > 0) {
    context.strokeStyle = item.outline;
    context.lineWidth = outlineWidth(item.frametype, pointSize);
    context.strokeText(item.text, x, y);
  }
  context.fillStyle = item.fill;
  context.fillText(item.text, x, y);
  context.restore();
}

// The kit tints image layers with a per-layer RGBA color (ChgColImageColor):
// the texture's RGB is multiplied component-wise by the tint's RGB while the
// tint's alpha scales the draw alpha, so a tint fading 00 → FF reveals the
// image in its tinted form. Canvas 2D has no per-draw texture multiply, so the
// tint is baked into a scratch surface in three passes: draw the bitmap,
// multiply-fill the tint's RGB over it (exact for opaque textures; semi-
// transparent texels pick up a faint tint wash proportional to Ta·(1−Ta),
// invisible in practice), then destination-in against the bitmap again to
// restore the texture's own alpha channel. One scratch surface per bitmap,
// rebuilt only when the tint's RGB changes.
const tintScratch = new WeakMap<ImageBitmap, { key: string; surface: CanvasImageSource }>();

function tintedSurface(bitmap: ImageBitmap, rgb: string): CanvasImageSource {
  const cached = tintScratch.get(bitmap);
  if (cached && cached.key === rgb) return cached.surface;
  const surface = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(bitmap.width, bitmap.height)
    : typeof document !== 'undefined'
      ? Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height })
      : null;
  const context = surface ? surface.getContext('2d') : null;
  if (!surface || !context) return bitmap;
  context.drawImage(bitmap, 0, 0);
  context.globalCompositeOperation = 'multiply';
  context.fillStyle = `#${rgb}`;
  context.fillRect(0, 0, bitmap.width, bitmap.height);
  context.globalCompositeOperation = 'destination-in';
  context.drawImage(bitmap, 0, 0);
  tintScratch.set(bitmap, { key: rgb, surface });
  return surface;
}

function drawImage(context: CanvasRenderingContext2D, item: Extract<KaraFunDrawItem, { kind: 'image' }>, images: { resolve(reference: string): ImageBitmap | null } | undefined, deviceScale: number, extentWidth: number, extentHeight: number, composite: NonNullable<KaraFunFullRenderOptions['opacityComposite']>): void {
  if (!item.image || !images) return;
  const bitmap = images.resolve(item.image);
  if (!bitmap) return;
  const tintRgb = item.tint.slice(1, 7).toLowerCase();
  const sourceOf = (source: ImageBitmap): CanvasImageSource =>
    tintRgb === 'ffffff' ? source : tintedSurface(source, tintRgb);
  // Textures are stretched across the whole scene plane; slide and adjacency
  // geometry use the plane's visible (cover-cropped) dimensions so a push lands
  // the incoming image exactly on the visible region at any aspect ratio.
  const drawWidth = KARAFUN_SCENE_WIDTH;
  const drawHeight = KARAFUN_SCENE_HEIGHT;
  const [slideX, slideY] = item.enter
    ? enterOffset(item.enter.effect, item.enter.progress, extentWidth, extentHeight)
    : [0, 0];
  const perspective = perspectiveScale(item.depth);
  const center = projectPoint(
    KARAFUN_SCENE_WIDTH / 2 + item.transform.x,
    KARAFUN_SCENE_HEIGHT / 2 + item.transform.y,
    perspective,
  );
  const centerX = center.x;
  const centerY = center.y;
  const scale = item.transform.scale * perspective;
  // Mid-push the outgoing image trails the incoming one so their facing edges
  // stay glued: the pair reads as one panorama sliding across the screen. The
  // center offset is half the sum of the two sizes, applied along the slide
  // axis only, so a horizontal push keeps both panels on the same centerline;
  // for equal panels this puts the outgoing image exactly one panel behind at
  // start and one panel ahead of home at settle.
  const outgoing = item.from && item.enter ? images.resolve(item.from) : null;
  if (outgoing) {
    context.save();
    context.globalAlpha = Math.max(0, Math.min(1, item.alpha));
    context.globalCompositeOperation = item.blend === 'additive' ? 'lighter' : composite;
    context.translate(
      centerX + slideX - Math.sign(slideX) * drawWidth,
      centerY + slideY - Math.sign(slideY) * drawHeight,
    );
    if (scale !== 1) context.scale(scale, scale);
    // The pair's shared edge lands on fractional device pixels, so each facing
    // edge would otherwise antialias against the backdrop and show a hairline
    // seam travelling across the screen mid-push. Overlap the outgoing panel
    // one device pixel under the incoming one; the incoming image is drawn
    // afterwards and covers the sliver.
    const pad = 1 / Math.max(scale * deviceScale, 1e-6);
    const sx = Math.sign(slideX);
    const sy = Math.sign(slideY);
    context.drawImage(
      sourceOf(outgoing),
      -drawWidth / 2 - (sx > 0 ? 0 : pad),
      -drawHeight / 2 - (sy > 0 ? 0 : pad),
      drawWidth + (sx !== 0 ? pad : 0),
      drawHeight + (sy !== 0 ? pad : 0),
    );
    context.restore();
  }
  context.save();
  context.globalAlpha = Math.max(0, Math.min(1, item.alpha));
  context.globalCompositeOperation = item.blend === 'additive' ? 'lighter' : composite;
  context.translate(centerX + slideX, centerY + slideY);
  if (scale !== 1) context.scale(scale, scale);
  context.drawImage(sourceOf(bitmap), -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
  context.restore();
}

/**
 * Paint one full-fidelity frame. Pure with respect to the canvas: the frame is
 * fully derived from (scene, position, options), so backward seeks and paused
 * scrubbing render correctly. Image references that do not resolve are skipped;
 * a missing 2d context is a no-op (the caller falls back to the booth renderer).
 */
export function paintKaraFunFull(canvas: HTMLCanvasElement, scene: KaraFunScene, position: number, options: KaraFunFullRenderOptions = {}): void {
  const width = Math.max(1, Math.min(8192, options.width ?? (canvas.clientWidth || canvas.width || KARAFUN_SCENE_WIDTH)));
  const height = Math.max(1, Math.min(8192, options.height ?? (canvas.clientHeight || canvas.height || KARAFUN_SCENE_HEIGHT)));
  const ratio = Math.max(1, Math.min(2, options.pixelRatio ?? (globalThis.devicePixelRatio || 1)));
  const bitmapWidth = Math.round(width * ratio);
  const bitmapHeight = Math.round(height * ratio);
  if (canvas.width !== bitmapWidth) canvas.width = bitmapWidth;
  if (canvas.height !== bitmapHeight) canvas.height = bitmapHeight;
  const context = canvas.getContext('2d');
  if (!context) return;

  // Centered CONTAIN mapping from 640×480 scene space into device pixels: the
  // backing-vocal text stays anchored to the primary lyrics. Image layers use a
  // centered COVER mapping instead (scaled up to cover the whole canvas, overflow
  // cropped) so backgrounds and effects reach all four edges at any aspect ratio.
  const containScale = Math.min(bitmapWidth / KARAFUN_SCENE_WIDTH, bitmapHeight / KARAFUN_SCENE_HEIGHT);
  const containOffsetX = (bitmapWidth - KARAFUN_SCENE_WIDTH * containScale) / 2;
  const containOffsetY = (bitmapHeight - KARAFUN_SCENE_HEIGHT * containScale) / 2;
  const coverScale = Math.max(bitmapWidth / KARAFUN_SCENE_WIDTH, bitmapHeight / KARAFUN_SCENE_HEIGHT);
  const coverOffsetX = (bitmapWidth - KARAFUN_SCENE_WIDTH * coverScale) / 2;
  const coverOffsetY = (bitmapHeight - KARAFUN_SCENE_HEIGHT * coverScale) / 2;
  // The plane's VISIBLE (cover-cropped) dimensions in scene units: the part of
  // the 640×480 plane that actually maps into the canvas. A backdrop push slides
  // by this extent so the incoming image lands exactly on the visible region.
  const extentWidth = Math.min(KARAFUN_SCENE_WIDTH, bitmapWidth / coverScale);
  const extentHeight = Math.min(KARAFUN_SCENE_HEIGHT, bitmapHeight / coverScale);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  // Neutral base over the whole canvas so nothing behind the canvas shows
  // through; a kit background event replaces it next.
  context.fillStyle = NEUTRAL_BACKGROUND;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const items = evaluateKaraFunScene(scene, position, { reducedMotion: options.reducedMotion === true, hiddenLayers: options.hiddenLayers });

  // Background color (if the kit declares one) replaces the neutral base. It
  // fills the whole canvas, not just the scene rectangle: backgrounds are
  // ambient, so no letterbox bars may show.
  for (const item of items) {
    if (item.kind === 'background') {
      context.fillStyle = item.color;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
  }

  // Image layers, farthest first (negative depth is closer). Stable sort keeps
  // same-depth layers in scene order. Drawn under the cover mapping so every
  // texture (stretched across the plane) covers the whole canvas.
  const images = items
    .filter((item): item is Extract<KaraFunDrawItem, { kind: 'image' }> => item.kind === 'image')
    .sort((a, b) => b.depth - a.depth);
  if (images.length > 0) {
    context.setTransform(coverScale, 0, 0, coverScale, coverOffsetX, coverOffsetY);
    for (const item of images) drawImage(context, item, options.images, coverScale, extentWidth, extentHeight, options.opacityComposite ?? 'source-over');
  }

  // Backing-vocal text, farthest first as well. Kept in the contain-mapped scene
  // space so it stays anchored to the primary lyrics.
  const syllables = items
    .filter((item): item is Extract<KaraFunDrawItem, { kind: 'syllable' }> => item.kind === 'syllable')
    .sort((a, b) => b.depth - a.depth);
  if (syllables.length > 0) {
    context.setTransform(containScale, 0, 0, containScale, containOffsetX, containOffsetY);
    const fallbackFamily = options.fontFamily || DEFAULT_FONT_FAMILY;
    for (const item of syllables) drawSyllable(context, item, fallbackFamily);
  }

  // Canvas-wide effects return to device space and fill the whole canvas.
  context.setTransform(1, 0, 0, 1, 0, 0);

  // Color grade over everything (the kit's filter is assumed to be a global
  // grade, not per-layer), then the bump flash on top.
  for (const item of items) {
    if (item.kind === 'filter' && alphaOf(item.color) > 0) {
      context.save();
      context.fillStyle = item.color;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.restore();
    }
  }
  for (const item of items) {
    if (item.kind === 'flash' && item.intensity > 0) {
      context.save();
      context.globalCompositeOperation = 'lighter';
      context.globalAlpha = Math.max(0, Math.min(1, item.intensity)) * BUMP_FLASH_ALPHA;
      context.fillStyle = item.color;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.restore();
    }
  }
}

// ── Scene asset loading ──────────────────────────────────────────────────────

// Fetches kit member bytes by manifest label. The caller decides where bytes
// come from (an authorized media route); the cache below only decodes and
// lifetime-manages what it receives.
export type KaraFunSceneImageSource = {
  fetchBytes(label: string): Promise<ArrayBuffer | null>;
};

// Decoded-bitmap cache for scene image layers. Bitmaps are fetched once per
// label, decoded before first use, and closed when the playback generation
// changes — a new song never keeps the previous song's images alive. Loads
// that settle after a generation change are discarded (and closed) instead of
// being cached for the wrong song.
export class KaraFunSceneImages {
  private readonly cache = new Map<string, ImageBitmap>();
  private generation: string | null = null;

  constructor(private readonly source: KaraFunSceneImageSource) {}

  /** Switch to a playback generation; a new generation drops all cached bitmaps. */
  use(generation: string): void {
    if (this.generation === generation) return;
    this.generation = generation;
    this.clear();
  }

  /** Start (or reuse) a load. Resolves null when bytes are missing, decoding
   * fails, or the generation changed mid-flight. */
  async load(label: string): Promise<ImageBitmap | null> {
    const cached = this.cache.get(label);
    if (cached) return cached;
    const generation = this.generation;
    let bytes: ArrayBuffer | null;
    try { bytes = await this.source.fetchBytes(label); } catch { return null; }
    if (!bytes || generation !== this.generation) return null;
    const createBitmap = globalThis.createImageBitmap;
    if (typeof createBitmap !== 'function') return null;
    let bitmap: ImageBitmap;
    try { bitmap = await createBitmap(new Blob([bytes])); } catch { return null; }
    if (generation !== this.generation) { bitmap.close(); return null; }
    this.cache.set(label, bitmap);
    return bitmap;
  }

  /** Synchronous cache lookup for the painter; null when not loaded yet. */
  resolve(label: string): ImageBitmap | null {
    return this.cache.get(label) ?? null;
  }

  /** Close every cached bitmap (song stop, renderer fallback, generation change). */
  clear(): void {
    for (const bitmap of this.cache.values()) bitmap.close();
    this.cache.clear();
  }
}

// Preload every image the scene can reference so the first frame of a song
// does not pop. Failures are ignored per image; the painter skips unresolved
// references.
export function primeKaraFunSceneImages(images: KaraFunSceneImages, scene: KaraFunScene): void {
  for (const file of scene.files) void images.load(file.label);
}

// Register kit font members with the document's font set so scene text can use
// the authored face. Each font loads independently — one unusable face must
// not stop the others — and a missing FontFace API is a no-op (the painter
// falls back to the default family).
export async function loadKaraFunSceneFonts(fonts: readonly { face: string; bytes: ArrayBuffer }[]): Promise<void> {
  const fontSet = globalThis.document?.fonts;
  if (!fontSet || typeof globalThis.FontFace !== 'function') return;
  await Promise.all(fonts.map(async ({ face, bytes }) => {
    try {
      const loaded = new globalThis.FontFace(face, bytes);
      await loaded.load();
      fontSet.add(loaded);
    } catch { /* Skip this face; the painter falls back. */ }
  }));
}