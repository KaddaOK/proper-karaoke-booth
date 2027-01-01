// Time-based evaluator for the full-fidelity KaraFun scene model.
//
// `evaluateKaraFunScene(scene, positionSeconds)` is a pure function: it maps a
// parsed scene plus a playback position to an ordered list of draw items the
// renderer paints. It owns no state, performs no I/O, and never throws on
// unexpected input — anything it cannot interpret degrades to a documented
// default (still motion, linear easing, neutral colors) so a malformed or
// future kit can still render something sensible.
//
// Coordinate space: everything is expressed in the engine's virtual 640x480
// space. Screen Y grows downward. Depth 0 is the nominal layer plane; negative
// depth is closer to the camera (appears larger). The renderer applies
// perspective from the reported depth; the evaluator only reports geometry.
//
// Motion model (recovered from the engine):
// - `trajectory` sets a syllable's path over its lifetime; `seltexteffect`
//   adds a per-syllable selection animation on top. Both are `Name*p1*p2*p3*p4`
//   strings. p1 is a speed factor clamped to [0.25, 16]; p2/p3/p4 scale the
//   three translation components, with p3 negated. The shape functions below
//   return raw per-frame components; parameter application happens in
//   `karaFunMotionOffset`.
// - The shape input `x` is driven in engine-frame units: x = elapsed frames
//   since the syllable started, times p1. The engine's frame cadence is not
//   recovered, so the driver assumes 25 frames/second; Phase 5 calibration
//   against reference video may retune this.
// - TransType easing: `linear` and `smooth` (smoothstep) are recovered
//   exactly. The bend/bounce/fall families are documented approximations of
//   the engine's overshoot/rebound curves — their exact constants were not
//   recovered, so they are calibrated for feel, not bit-exactness.
//
// Text model: a syllable appears at its sync timestamp in its ACTIVE colors —
// it is never drawn before it is active, so the layer's inactive color pair is
// parsed but not rendered (the parser flags visibly different inactive colors
// as anomalies). A syllable does not vanish when the next syllable appears: it
// stays live at least through the end of its line and for a minimum hold
// (MIN_SYLLABLE_LIFETIME_SECONDS) after it appears, so single-syllable lines
// have an obvious resolution. The exact engine lifetime rule was not recovered;
// the constants are provisional and calibrated in Phase 5.

import type {
  KaraFunScene, KaraFunSceneFile, KaraFunSceneTextLayer, KaraFunSceneImageLayer,
  KaraFunSceneFrame, KaraFunSceneMotion, KaraFunSceneEvent,
} from './karafun-scene';

export const KARAFUN_SCENE_WIDTH = 640;
export const KARAFUN_SCENE_HEIGHT = 480;

// Minimum on-screen lifetime for a single syllable. A syllable appears at its
// sync timestamp in its active colors and stays visible until at least this
// long after it appears, so single-syllable lines have an obvious resolution.
// Syllables also stay live through the end of their line (the last syllable's
// timestamp, including timing-only tokens that extend the line). PROVISIONAL —
// the engine's real lifetime rule was not recovered; calibrate in Phase 5.
const MIN_SYLLABLE_LIFETIME_SECONDS = 3;

// Bump-flash decay: intensity starts at 1 when the bumping event fires and
// decays linearly to 0 over this window. The original player's bump cue is a
// momentary brightness lift (captures show sub-0.3s luminance pulses), not a
// sustained flash, so the window stays short.
const BUMP_FLASH_SECONDS = 0.25;

// Line fade envelope used when a text layer enables `isfade`: alpha ramps in
// over this long from the line's start and out over it before the line ends.
const LINE_FADE_SECONDS = 0.25;

export type KaraFunEvaluationOptions = {
  // Reduced Motion strips motion, flashes and transitions; only the canvas
  // background color, lyric text and progress-bar data survive.
  reducedMotion?: boolean;
  // Layer indices (into the scene's layer list) to suppress, for inspecting a
  // scene one layer at a time. The app never sets this; only the preview
  // harness uses it to isolate layers during calibration.
  hiddenLayers?: ReadonlySet<number>;
};

// One row of the preview harness's layer checklist. `index` feeds
// hiddenLayers; `label` names the layer (its image reference or first line).
export type KaraFunLayerEntry = { index: number; kind: 'text' | 'image'; label: string };

// Lists the scene's layers in scene order for per-layer inspection UIs.
export function karaFunLayerEntries(scene: KaraFunScene): KaraFunLayerEntry[] {
  return scene.layers.map((layer, index) => ({
    index,
    kind: layer.kind === 'text' ? 'text' : 'image',
    label: layer.kind === 'text'
      ? layer.lines[0]?.syllables.map(s => s.text).join('') ?? '(empty)'
      : layer.image ?? `(layer ${layer.id})`,
  }));
}

export type KaraFunDrawTransform = { x: number; y: number; scale: number };

export type KaraFunDrawItem =
  | { kind: 'background'; color: string }
  | { kind: 'filter'; color: string }
  | { kind: 'flash'; intensity: number; color: string }
  | {
    kind: 'image';
    image: string | null;
    depth: number;
    alpha: number;
    // Per-layer RGBA tint as `#RRGGBBAA` (ChgColImageColor): the painter
    // multiplies the texture's RGB by the tint's RGB and scales the draw alpha
    // by the tint's alpha, so an alpha fade reveals the image while tinting it.
    tint: string;
    blend: 'opacity' | 'additive';
    transform: KaraFunDrawTransform;
    // Entry animation for the current image swap: the engine's enter effect
    // name plus eased progress in [0, 1] (1 = settled).
    enter: { effect: string; progress: number } | null;
    // Image being replaced while the entry animation runs. Backdrop pushes
    // slide the outgoing and incoming image together as one panorama, so the
    // painter draws both; null once the swap settles or with no transition.
    from: string | null;
  }
  | {
    kind: 'syllable';
    text: string;
    timingOnly: boolean;
    depth: number;
    // The layer's <offsetz>, kept apart from `depth`: trajectory and effect
    // depth move and zoom the glyph, while offsetz scales it through the
    // backing-text camera law (see the painter).
    layerDepth: number;
    alpha: number;
    fill: string;
    outline: string;
    frametype: string;
    font: { face: string | null; pointSize: number };
    transform: KaraFunDrawTransform;
  };

// ── Easing (TransType) ──────────────────────────────────────────────────────

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

// Overshoot magnitude per bend variant. Bend5 matches the canonical back-ease
// constant; the ladder assumes suffix-proportional overshoot (hypothesis —
// the engine's exact constants were not recovered).
const BEND_OVERSHOOT: Record<string, number> = { bend1: 0.34, bend3: 1.02, bend5: 1.7 };

function overshootEase(t: number, overshoot: number): number {
  const c1 = overshoot, c3 = c1 + 1, u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

// Standard ease-out bounce (four parabolic sub-intervals). All bounce-family
// variants share this shape; the engine's per-variant differences were not
// recovered.
function bounceEase(t: number): number {
  const n = 7.5625, d = 2.75;
  if (t < 1 / d) return n * t * t;
  if (t < 2 / d) { const u = t - 1.5 / d; return n * u * u + 0.75; }
  if (t < 2.5 / d) { const u = t - 2.25 / d; return n * u * u + 0.9375; }
  const u = t - 2.625 / d;
  return n * u * u + 0.984375;
}

// Gravity-accelerated fall with a single damped rebound in the last fifth.
function fallingBounceEase(t: number): number {
  if (t < 0.8) return t * t;
  const u = (t - 0.8) / 0.2;
  return 0.64 + 0.36 * u + 0.12 * Math.sin(u * Math.PI * 2) * (1 - u);
}

// Maps a TransType name to its easing function of normalized time t in [0,1].
// Unknown names degrade to linear (the engine's default easing).
export function karaFunEase(easing: string | undefined, t: number): number {
  const name = (easing || 'linear').toLowerCase();
  const u = clamp01(t);
  switch (name) {
    case 'linear': return u;
    case 'smooth': return u * u * (3 - 2 * u);
    case 'bend1': case 'bend3': case 'bend5': return overshootEase(u, BEND_OVERSHOOT[name]);
    case 'bounce1': case 'bounce3': case 'bounce5': case 'bouncing': return bounceEase(u);
    case 'fall': return u * u;
    case 'fallingbounce': return fallingBounceEase(u);
    default: return u;
  }
}

// ── Motion shapes ───────────────────────────────────────────────────────────

// A shape function maps the frame-driven input x to three raw translation
// components [c0, c1, c2]. After parameter application: c0 -> screen X
// (right +), c1 -> screen Y (down +), c2 -> depth (negative = closer).
type KaraFunShape = (x: number) => [number, number, number];

const zeroShape: KaraFunShape = () => [0, 0, 0];

// Linear ramps shared by the trajectory family: `rise` starts RAMP_UNITS/30
// below the anchor and settles at it, `fall` starts above. Diagonals compose
// these per axis (the engine inlines the diagonal lambdas; the per-axis
// assignment below is a reconstruction consistent with the recovered ramps).
const RAMP_UNITS = 500;

// Frame-index driver for trajectories, recovered from the engine runtime: the
// record index is the word's age against a hardcoded 100 Hz clock plus a frame
// base (constructor default 500), truncated with an f32 round-trip of the
// seconds value. The engine's frame cap and any content-driven base override
// are not extracted from kits yet, so the index runs past the cap.
const TRAJECTORY_FRAME_RATE = 100;
const TRAJECTORY_FRAME_BASE = 500;
const rise = (x: number): number => (RAMP_UNITS - x) / 30;
const fall = (x: number): number => (x - RAMP_UNITS) / 30;

const TRAJECTORY_SHAPES: Record<string, KaraFunShape> = {
  plainbottomtotop: (x) => [0, rise(x), 0],
  plaintoptobottom: (x) => [0, fall(x), 0],
  bottomlefttotopright: (x) => [-rise(x), rise(x), 0],
  bottomrighttotopleft: (x) => [rise(x), rise(x), 0],
  toplefttobottomright: (x) => [-fall(x), fall(x), 0],
  toprighttobottomleft: (x) => [fall(x), fall(x), 0],
  // MoveZoom1: the recovered sinusoidal pair sin(x/50) and cos(x/50)*4.
  movezoom1: (x) => [Math.sin(x / 50), Math.cos(x / 50) * 4, 0],
  // StarWars: receding crawl — both components share the slow ramp.
  starwars: (x) => [(500 - x) / 100, (500 - x) / 100, 0],
  // CrazyCircles: the recovered lambda is the ramp (500-x)/50; its orbital
  // partner was inlined and is not recoverable, so this degrades to a slow
  // drift (documented approximation).
  crazycircles: (x) => [(500 - x) / 50, 0, 0],
  // BackToFront1: the recovered linear back-to-front ramp; its second
  // component was inlined. BackToFront2's components were both inlined, so it
  // degrades to the same ramp.
  backtofront1: (x) => [0, ((1 - 2 * (x - 2000)) / 40) * 500, 0],
  backtofront2: (x) => [0, ((1 - 2 * (x - 2000)) / 40) * 500, 0],
};

// Selection-effect shapes (recovered per-code assignment). The vertical moves
// are accelerating quadratics, not constant-velocity ramps. Single-component
// effects feed their component per the family the name implies: zoom effects
// drive depth (negative = closer = larger), moves drive the matching axis.
const EFFECT_SHAPES: Record<string, KaraFunShape> = {
  zoomout: (x) => [0, 0, x * 0.5],
  zoomoutandin: (x) => [0, 0, 0.5 * x - 0.025 * (0.5 * x) ** 2],
  zoomin: (x) => [0, 0, -x * 0.5],
  zoominandout: (x) => [0, 0, 0.5 * x + 0.025 * (0.5 * x) ** 2],
  movetop: (x) => [0, -((x / 80) ** 2), 0],
  movebottom: (x) => [0, (x / 80) ** 2, 0],
  // The horizontal moves were inlined in the engine; reconstructed as mirrors
  // of the vertical quadratics (documented approximation).
  moveright: (x) => [(x / 80) ** 2, 0, 0],
  moveleft: (x) => [-((x / 80) ** 2), 0, 0],
  movetopright: (x) => [(x / 80) ** 2, -((x / 80) ** 2), 0],
  movetopleft: (x) => [-((x / 80) ** 2), -((x / 80) ** 2), 0],
  movebottomright: (x) => [(x / 80) ** 2, (x / 80) ** 2, 0],
  movebottomleft: (x) => [-((x / 80) ** 2), (x / 80) ** 2, 0],
  shoot: (x) => [0, 0, x / 128],
  littleshake: (x) => [Math.sin(x / 20) / 10 + Math.sin(x / 22) / 10, 0, 0],
  jumponetime: (x) => [0, -Math.sin(x / 31.831) * 10, 0],
  pushonetime: (x) => [0, Math.sin(x / 31.831) * 10, 0],
};

// Camera-basis magnification on the position components of motion offsets. The
// recovered record components enter the transform unscaled, and the engine's
// camera basis — per-axis multipliers supplied with the scene, not engine
// constants — magnifies world offsets on their way to the screen. Measured
// against the reference captures: HotToGo's PlainBottomToTop rise reads
// ~151 scene-units/s on screen versus the record's 15.86 u/s, and
// BlackHoleSun's MoveBottom fall reads ~30 u/s² versus the record's ~3.1 — one
// factor (~9.5) covers both. Depth components are exempt: the effect's zoom
// depth divides through its own, much farther camera distance in the painter
// instead of being magnified here.
const MOTION_CAMERA_MAGNIFICATION = 9.5;

// Applies the *p1*p2*p3*p4 parameters to a shape's raw components: p1 scales
// the frame input (clamped to [0.25, 16]), p2/p3/p4 scale the components. The
// engine negates component 1 because its world Y axis points up while screen Y
// points down; these offsets are already screen-space (down positive), so p3
// applies as-is — ground truth: PlainBottomToTop rises from below its anchor.
// Unknown or missing names produce the no-op shape (the engine's fallback for
// unrecognized trajectory/effect names).
export function karaFunMotionOffset(motion: KaraFunSceneMotion | null | undefined, ageSeconds: number): [number, number, number] {
  if (!motion) return [0, 0, 0];
  const name = motion.name.toLowerCase();
  const isTrajectory = name in TRAJECTORY_SHAPES;
  const shape = TRAJECTORY_SHAPES[name] || EFFECT_SHAPES[name] || zeroShape;
  const [p1, p2, p3, p4] = motion.params;
  const speed = Math.min(16, Math.max(0.25, p1));
  // Both families read their shape input straight off the playback clock at the
  // recovered 100 Hz: the engine precomputes one record per frame index and
  // picks record[frame], so a shape keeps advancing past its zero crossing or
  // quadratic vertex instead of freezing at the end of the syllable's window.
  // Trajectories carry the frame base (ctor default 500); effects start at 0.
  const frame = Math.trunc(Math.fround(ageSeconds) * TRAJECTORY_FRAME_RATE);
  const x = (isTrajectory ? TRAJECTORY_FRAME_BASE + frame : frame) * speed;
  const [c0, c1, c2] = shape(x);
  return [c0 * p2 * MOTION_CAMERA_MAGNIFICATION, c1 * p3 * MOTION_CAMERA_MAGNIFICATION, c2 * p4];
}

// ── Color helpers ───────────────────────────────────────────────────────────

type KaraFunRgba = [number, number, number, number];

function parseColor(hex: string | null | undefined): KaraFunRgba {
  if (typeof hex === 'string' && /^#[0-9a-fA-F]{8}$/.test(hex)) {
    return [
      parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16), parseInt(hex.slice(7, 9), 16),
    ];
  }
  return [0, 0, 0, 255];
}

function formatColor(rgba: KaraFunRgba): string {
  const channel = (value: number): string => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0');
  return `#${channel(rgba[0])}${channel(rgba[1])}${channel(rgba[2])}${channel(rgba[3])}`;
}

function lerpColor(a: string, b: string, t: number): string {
  const ca = parseColor(a), cb = parseColor(b);
  return formatColor([
    ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t,
    ca[2] + (cb[2] - ca[2]) * t, ca[3] + (cb[3] - ca[3]) * t,
  ]);
}

// ── Track sampling ──────────────────────────────────────────────────────────

const COLOR_PROPERTIES = new Set(['activeColor', 'inactiveColor', 'frameColor', 'inactiveFrameColor', 'imageColor', 'filter']);

function layerTrack(layer: KaraFunSceneTextLayer | KaraFunSceneImageLayer, property: string): KaraFunSceneFrame[] | undefined {
  return layer.tracks.find(track => track.property === property)?.frames;
}

// Latest frame at or before `position`, plus linear progress toward it.
function activeFrame(frames: KaraFunSceneFrame[] | undefined, position: number): { frame: KaraFunSceneFrame | null; progress: number } {
  if (!frames) return { frame: null, progress: 1 };
  let frame: KaraFunSceneFrame | null = null;
  for (const candidate of frames) {
    if (candidate.atSeconds <= position && (!frame || candidate.atSeconds >= frame.atSeconds)) frame = candidate;
  }
  if (!frame) return { frame: null, progress: 1 };
  const progress = frame.durationSeconds > 0 ? clamp01((position - frame.atSeconds) / frame.durationSeconds) : 1;
  return { frame, progress };
}

// The frame immediately before `frame` in time (the value a transition starts
// from), or null when `frame` is first.
function previousFrame(frames: KaraFunSceneFrame[], frame: KaraFunSceneFrame): KaraFunSceneFrame | null {
  let previous: KaraFunSceneFrame | null = null;
  for (const candidate of frames) {
    if (candidate === frame) return previous;
    if (candidate.atSeconds <= frame.atSeconds) previous = candidate;
  }
  return previous;
}

// Samples a float or color track at `position`: interpolates from the previous
// frame's target to the active frame's target using the frame's easing.
// Discrete targets (image/trajectory/preset/wave) are not interpolated here;
// callers read the active frame directly.
function sampleTrack(frames: KaraFunSceneFrame[] | undefined, position: number, initial: number | string): { value: number | string; progress: number } {
  const { frame, progress } = activeFrame(frames, position);
  if (!frame) return { value: initial, progress: 1 };
  const eased = karaFunEase(frame.easing, progress);
  const previousTarget = previousFrame(frames ?? [], frame)?.target;
  if (frame.target.kind === 'float') {
    const from = previousTarget && previousTarget.kind === 'float' ? previousTarget.value : (typeof initial === 'number' ? initial : 0);
    return { value: from + (frame.target.value - from) * eased, progress };
  }
  if (frame.target.kind === 'color') {
    const from = previousTarget && previousTarget.kind === 'color' ? previousTarget.color : (typeof initial === 'string' ? initial : '#000000FF');
    return { value: lerpColor(from, frame.target.color, eased), progress };
  }
  return { value: initial, progress: 1 };
}

// ── Events (background color, bump flashes) ─────────────────────────────────

function activeEvent(scene: KaraFunScene, position: number): KaraFunSceneEvent | null {
  let event: KaraFunSceneEvent | null = null;
  for (const candidate of scene.events) {
    if (candidate.startSeconds <= position && (!event || candidate.startSeconds >= event.startSeconds)) event = candidate;
  }
  return event;
}

// ── Text layers ─────────────────────────────────────────────────────────────

type KaraFunTimedSyllable = {
  lineIndex: number;
  text: string;
  timingOnly: boolean;
  wordStart: boolean;
  startSeconds: number | null;
};

// Flattens a text layer's lines into syllables in document order. The parser
// assigns timestamps from the merged sync list; a null timestamp means the
// sync list ran out and the syllable never appears.
function timedSyllables(layer: KaraFunSceneTextLayer): KaraFunTimedSyllable[] {
  const out: KaraFunTimedSyllable[] = [];
  for (const line of layer.lines) {
    for (const syllable of line.syllables) {
      out.push({ lineIndex: line.index, text: syllable.text, timingOnly: syllable.timingOnly, wordStart: syllable.wordStart, startSeconds: syllable.startSeconds });
    }
  }
  return out;
}

// Line end times: the last timed timestamp of each line, including the
// timing-only (`/_`) tokens that extend how long a line stays on screen.
function lineEnds(syllables: KaraFunTimedSyllable[]): Map<number, number> {
  const ends = new Map<number, number>();
  for (const syllable of syllables) {
    if (syllable.startSeconds === null) continue;
    ends.set(syllable.lineIndex, Math.max(ends.get(syllable.lineIndex) ?? 0, syllable.startSeconds));
  }
  return ends;
}

// Backing-text camera law: the glyph raster is magnified by a fixed factor and
// pulled back by the layer's offsetZ through a depth projection with its own
// distance. Calibrated against the two reference kits: BlackHoleSun (offsetz 0,
// Capture_it.ttf*28) renders about 2.4x the authored cap height at the
// capture's scene scale, while HotToGo (offsetz 30, Station_232.ttf*40)
// renders about 1.16x — one magnification plus one depth distance reproduces
// both. The same factor scales the horizontal layout so slots match the drawn
// ink; word positions on screen otherwise stay on the trajectory/effect
// projection.
const TEXT_MAGNIFICATION = 2.4;
const TEXT_DEPTH_DISTANCE = 28;

export function karaFunTextScale(layerDepth: number): number {
  const factor = Math.max(TEXT_DEPTH_DISTANCE / 10, TEXT_DEPTH_DISTANCE + layerDepth);
  return TEXT_MAGNIFICATION * TEXT_DEPTH_DISTANCE / factor;
}

// Horizontal layout for one line: syllables are positioned as if the whole
// line were on screen (fixed slots, stable as syllables appear). Widths are
// approximated from character counts against the font point size, scaled by
// the backing-text camera law so slots match the drawn ink; the renderer may
// refine with real font metrics. A gap is inserted between words only:
// syllables that split one word ("se/ven") sit flush against each other so
// the word reads as a single word even though its halves activate at different
// times. Returns each syllable's x offset from the line's left edge and the
// line's total width.
function lineLayout(layer: KaraFunSceneTextLayer, syllables: KaraFunTimedSyllable[], lineIndex: number): { offsets: Map<number, number>; width: number } {
  const offsets = new Map<number, number>();
  const pointSize = layer.font.pointSize > 0 ? layer.font.pointSize : 16;
  const textScale = karaFunTextScale(layer.offsetZ);
  const averageCharWidth = pointSize * 0.55 * textScale;
  const wordGap = pointSize * 0.3 * textScale;
  let cursor = 0;
  let slot = 0;
  let drawn = 0;
  for (const syllable of syllables) {
    if (syllable.lineIndex !== lineIndex) continue;
    if (!syllable.timingOnly) {
      if (drawn > 0 && syllable.wordStart) cursor += wordGap;
      offsets.set(slot, cursor);
      cursor += Math.max(1, syllable.text.length) * averageCharWidth;
      drawn += 1;
    }
    slot += 1;
  }
  return { offsets, width: cursor };
}

function evaluateTextLayer(layer: KaraFunSceneTextLayer, position: number, reducedMotion: boolean): KaraFunDrawItem[] {
  if (!layer.enabled || layer.inPractice) return [];
  const syllables = timedSyllables(layer);
  if (syllables.length === 0) return [];
  const ends = lineEnds(syllables);

  // Color tracks can override the layer's static colors mid-song. Inactive
  // colors are parsed but never drawn: a syllable only appears once it is
  // active, so it always renders in the active color pair.
  const activeColor = sampleTrack(layerTrack(layer, 'activeColor'), position, layer.activeColor).value as string;
  const frameColor = sampleTrack(layerTrack(layer, 'frameColor'), position, layer.frameColor).value as string;
  // A ChgTrajectory frame swaps the trajectory motion mid-song (discrete).
  const trajectoryFrame = activeFrame(layerTrack(layer, 'trajectory'), position).frame;
  const trajectory = trajectoryFrame && trajectoryFrame.target.kind === 'trajectory' ? trajectoryFrame.target.motion : layer.trajectory;

  const offsetX = sampleTrack(layerTrack(layer, 'offsetX'), position, layer.offsetX).value as number;
  const offsetY = sampleTrack(layerTrack(layer, 'offsetY'), position, layer.offsetY).value as number;

  const items: KaraFunDrawItem[] = [];
  const anchorX = KARAFUN_SCENE_WIDTH / 2 + offsetX;
  // offsety is stored in world coordinates (positive = up); screen Y grows
  // downward, so the conversion subtracts. Its sign also tells which way the
  // text travels: negative → upward motion, positive → downward.
  const anchorY = KARAFUN_SCENE_HEIGHT / 2 - offsetY;
  let cursor = 0;

  for (const line of layer.lines) {
    const layout = lineLayout(layer, syllables, line.index);
    // Syllable-count spawn nudge: longer lines start nearer the travel edge so
    // they have room to cross the screen. Small nudge on top of the offsety
    // base; offsety = 0 has no known direction and stays centered (flagged in
    // PORT-NOTES as an open question).
    const spokenSyllables = line.syllables.filter(s => !s.timingOnly && s.text !== '_').length;
    let spawnNudge = 0;
    if (offsetY < 0) {
      // Upward motion: spawn below center, further down for more syllables.
      spawnNudge = spokenSyllables >= 4 ? 240 : spokenSyllables === 3 ? 160 : spokenSyllables === 2 ? 144 : 120;
    } else if (offsetY > 0) {
      // Downward motion: spawn above center, further up for more syllables.
      spawnNudge = spokenSyllables >= 4 ? -240 : spokenSyllables === 3 ? -160 : spokenSyllables === 2 ? -144 : -120;
    }
    // Alignment: position the laid-out line as a whole — center, right, or
    // left relative to the anchor.
    let lineX = anchorX;
    if (layer.alignment.toLowerCase() === 'right') lineX = anchorX - layout.width;
    else if (layer.alignment.toLowerCase() !== 'left') lineX = anchorX - layout.width / 2;

    let slotInLine = 0;
    for (const syllable of line.syllables) {
      const timed = syllables[cursor];
      cursor += 1;
      slotInLine += 1;
      if (!timed || timed.startSeconds === null || syllable.timingOnly) continue; // timing-only tokens draw nothing
      const start = timed.startSeconds;
      if (position < start) continue;
      // Lifetime: at least the minimum hold, and at least through the end of
      // the line (the last timed timestamp, including timing-only tokens).
      const end = Math.max(start + MIN_SYLLABLE_LIFETIME_SECONDS, ends.get(line.index) ?? start);
      if (position >= end) continue;

      let alpha = 1;
      if (layer.isFade && !reducedMotion) {
        alpha = Math.min(clamp01((position - start) / LINE_FADE_SECONDS), clamp01((end - position) / LINE_FADE_SECONDS));
      }
      const age = reducedMotion ? 0 : Math.max(0, position - start);
      const [tx, ty, tz] = karaFunMotionOffset(trajectory, age);
      // Effects run on the same clock without a frame base, so their quadratics
      // keep advancing past the zero crossing or vertex: a ZoomOutAndIn glyph
      // magnifies past its start size until it leaves the screen instead of
      // freezing at the completed state.
      const [ex, ey, ez] = karaFunMotionOffset(layer.selTextEffect, age);
      items.push({
        kind: 'syllable',
        text: syllable.text,
        timingOnly: false,
        // Trajectory/effect depth reaches the position projection; the
        // layer's offsetZ rides separately and scales the glyphs through the
        // backing-text camera law instead.
        depth: tz + ez,
        layerDepth: layer.offsetZ,
        alpha,
        fill: activeColor,
        outline: frameColor,
        frametype: layer.frameType,
        font: layer.font,
        transform: { x: lineX + (layout.offsets.get(slotInLine - 1) ?? 0) + tx + ex, y: anchorY + spawnNudge + ty + ey, scale: 1 },
      });
    }
  }
  return items;
}

// ── Image layers ────────────────────────────────────────────────────────────

// Resolves a LibImage reference against the kit's <files> manifest: numeric
// ids map to the file at that index, otherwise the value is treated as a
// label. Unresolvable references pass through so the renderer can skip them.
function resolveImage(files: KaraFunSceneFile[] | undefined, reference: string | null): string | null {
  if (!reference) return null;
  const numeric = Number(reference);
  if (Number.isInteger(numeric) && numeric >= 0 && files && numeric < files.length) return files[numeric].label;
  return reference;
}

// Image layers are only evaluated when Reduced Motion is off: the preference
// removes backdrop, drift and flash imagery (and their grades) entirely.
function evaluateImageLayer(layer: KaraFunSceneImageLayer, files: KaraFunSceneFile[] | undefined, position: number): KaraFunDrawItem[] {
  if (!layer.enabled || layer.inPractice) return [];

  const imageFrame = activeFrame(layerTrack(layer, 'bgImage'), position);
  const image = imageFrame.frame && imageFrame.frame.target.kind === 'image'
    ? resolveImage(files, imageFrame.frame.target.image)
    : resolveImage(files, layer.image);

  const items: KaraFunDrawItem[] = [];

  // The layer <filter> element grades the whole layer; a ChgColFilter track
  // overrides it mid-song. Only emit when it actually tints (0 < alpha < 255).
  const filter = sampleTrack(layerTrack(layer, 'filter'), position, layer.filter).value as string;
  const filterAlpha = parseColor(filter)[3];
  if (filterAlpha > 0 && filterAlpha < 255) items.push({ kind: 'filter', color: filter });

  if (!image) return items;

  const enter = imageFrame.frame && imageFrame.frame.target.kind === 'image'
    ? { effect: imageFrame.frame.target.effect, progress: karaFunEase(imageFrame.frame.easing, imageFrame.progress) }
    : null;

  // Mid-transition, the image being replaced travels with the incoming one.
  // Two ChgBgImg commands can share one burst timestamp (the first shows the
  // outgoing image with no transition, the second starts the push), so the
  // outgoing reference is the previous frame on the track, or the layer's
  // initial image when the push starts the track.
  let from: string | null = null;
  if (imageFrame.frame && imageFrame.frame.target.kind === 'image'
    && imageFrame.frame.durationSeconds > 0 && imageFrame.progress < 1) {
    const previous = previousFrame(layerTrack(layer, 'bgImage') ?? [], imageFrame.frame);
    const previousImage = previous && previous.target.kind === 'image' ? previous.target.image : null;
    from = resolveImage(files, previousImage ?? layer.image);
  }

  const imageColor = sampleTrack(layerTrack(layer, 'imageColor'), position, layer.imageColor).value as string;
  const offsetX = sampleTrack(layerTrack(layer, 'offsetX'), position, layer.offsetX).value as number;
  const offsetY = sampleTrack(layerTrack(layer, 'offsetY'), position, layer.offsetY).value as number;
  const depthFrame = activeFrame(layerTrack(layer, 'depth'), position);
  const depth = depthFrame.frame && depthFrame.frame.target.kind === 'float' ? depthFrame.frame.target.value : layer.depth;

  items.push({
    kind: 'image',
    image,
    depth,
    alpha: parseColor(imageColor)[3] / 255,
    tint: imageColor,
    blend: layer.alphaBlending.toLowerCase() === 'additive' ? 'additive' : 'opacity',
    transform: { x: offsetX, y: offsetY, scale: layer.zoomScale / 100 },
    enter,
    from,
  });
  return items;
}

// ── Scene evaluation ────────────────────────────────────────────────────────

// Evaluates the scene at `positionSeconds` and returns draw items in paint
// order: background first, then image layers (backdrop through effects), then
// text layers, then transient overlays (filter grade, bump flash). Image
// layers keep their scene order; the renderer depth-sorts within that if it
// needs to. Under Reduced Motion the output collapses to background color and
// lyric text — no flashes, no image transitions, no motion offsets.
export function evaluateKaraFunScene(scene: KaraFunScene, positionSeconds: number, options: KaraFunEvaluationOptions = {}): KaraFunDrawItem[] {
  const reducedMotion = options.reducedMotion === true;
  const position = Number.isFinite(positionSeconds) ? Math.max(0, positionSeconds) : 0;
  const items: KaraFunDrawItem[] = [];

  // Background color persists from the most recent event that sets one: a
  // bump-only cue is a transient flash and must not reset the base color.
  let background: KaraFunSceneEvent | null = null;
  for (const candidate of scene.events) {
    if (candidate.startSeconds <= position && candidate.bgcolor &&
        (!background || candidate.startSeconds >= background.startSeconds)) background = candidate;
  }
  if (background) items.push({ kind: 'background', color: background.bgcolor! });

  // Image layers only. MilkDrop layers are skipped entirely: their ChgColFilter
  // commands grade the preset visualizer, which is out of scope, so applying
  // them as a scene-wide tint is wrong. Reduced Motion removes image layers
  // too, together with their grades.
  if (!reducedMotion) {
    scene.layers.forEach((layer, index) => {
      if (layer.kind !== 'image' || options.hiddenLayers?.has(index)) return;
      items.push(...evaluateImageLayer(layer, scene.files, position));
    });
  }

  // Text layers.
  scene.layers.forEach((layer, index) => {
    if (layer.kind !== 'text' || options.hiddenLayers?.has(index)) return;
    items.push(...evaluateTextLayer(layer, position, reducedMotion));
  });

  // Bump flash from the active event. The tint carries the scene's current
  // background color so the pulse lifts within the frame's own palette instead
  // of whiting it out; before any bgcolor event the tint is black, which the
  // additive pass contributes nothing to.
  const event = activeEvent(scene, position);
  if (event?.bump && !reducedMotion) {
    const intensity = 1 - (position - event.startSeconds) / BUMP_FLASH_SECONDS;
    if (intensity > 0) items.push({ kind: 'flash', intensity: Math.min(1, intensity), color: background?.bgcolor ?? '#000000' });
  }

  return items;
}