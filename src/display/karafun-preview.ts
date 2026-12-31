// Standalone preview harness for the full-fidelity KaraFun scene renderer.
// Bundled by scripts/karafun-preview.mjs into release/karafun-preview/ and
// opened directly in a browser — no Electron, no host process. Synthetic
// scenes exercise the evaluator and painter end to end; a kit file picker
// loads a real recording's scene, images and fonts locally in this tab.
// Nothing is uploaded or stored, and no kit bytes are ever committed.

import {
  KaraFunSceneImages,
  loadKaraFunSceneFonts,
  paintKaraFunFull,
  primeKaraFunSceneImages,
} from './karafun-full-render';
import { KaraFunKitError, parseKaraFunKit, type KaraFunKit } from '../domain/karafun-kit';
import type { KaraFunTiming } from '../domain/karafun-kit-timing';
import { paintKaraFunFullLyrics } from './karafun-full-lyrics';
import { ensureKaraFunLyricFont } from './karafun-lyric-font';
import { karaFunLayerEntries } from '../domain/karafun-evaluator';
import { parseKaraFunScene } from '../domain/karafun-scene';
import type {
  KaraFunScene,
  KaraFunSceneEvent,
  KaraFunSceneFile,
  KaraFunSceneFrame,
  KaraFunSceneImageLayer,
  KaraFunSceneLayer,
  KaraFunSceneMotion,
  KaraFunSceneSyllable,
  KaraFunSceneTextLayer,
  KaraFunSceneTrack,
} from '../domain/karafun-scene';

// ── Scene construction helpers ───────────────────────────────────────────────

const STILL: KaraFunSceneMotion = { name: 'Still', params: [1, 1, 1, 1] };

type LayerBase = Pick<KaraFunSceneTextLayer, 'id' | 'enabled' | 'inPractice' | 'locked' | 'offsetX' | 'offsetY' | 'offsetZ' | 'tracks'>;

function baseLayer(id: number): LayerBase {
  return { id, enabled: true, inPractice: false, locked: false, offsetX: 0, offsetY: 0, offsetZ: 0, tracks: [] };
}

function textLayer(id: number, overrides: Partial<KaraFunSceneTextLayer> = {}): KaraFunSceneTextLayer {
  return {
    kind: 'text',
    ...baseLayer(id),
    font: { face: null, pointSize: 32 },
    activeColor: '#FFFFFFFF',
    inactiveColor: '#FFFFFF00',
    frameColor: '#00000000',
    inactiveFrameColor: '#00000000',
    frameType: 'Frame1',
    alignment: 'Center',
    trajectory: STILL,
    selTextEffect: STILL,
    isFade: false,
    aspectRatio: 1,
    isFill: false,
    rightToLeft: false,
    sync: [],
    lines: [],
    ...overrides,
  };
}

function imageLayer(id: number, overrides: Partial<KaraFunSceneImageLayer> = {}): KaraFunSceneImageLayer {
  return {
    kind: 'image',
    ...baseLayer(id),
    color: null,
    imageColor: '#FFFFFFFF',
    alphaBlending: 'Opacity',
    depth: 0,
    mode: 'AudioOutput',
    zoomScale: 100,
    aspectRatio: 1,
    filter: '#00000000',
    greyscale: false,
    image: null,
    ...overrides,
  };
}

function frame(atSeconds: number, durationSeconds: number, easing: string, target: KaraFunSceneFrame['target']): KaraFunSceneFrame {
  return { atSeconds, durationSeconds, easing, target };
}

function track(property: KaraFunSceneTrack['property'], frames: KaraFunSceneFrame[]): KaraFunSceneTrack {
  return { property, frames };
}

function buildScene(partial: Partial<KaraFunScene> = {}): KaraFunScene {
  return { version: 'preview', producer: 'preview-harness', events: [], pageBorders: [], files: [], layers: [], diagnostics: [], ...partial };
}

function syllable(text: string, startSeconds: number): KaraFunSceneSyllable {
  return { text, timingOnly: false, wordStart: true, startSeconds };
}

// ── Synthetic scenes ─────────────────────────────────────────────────────────

// Background color changes plus bump flashes, no layers.
function backgroundPreset(): KaraFunScene {
  const events: KaraFunSceneEvent[] = [
    { id: 1, startSeconds: 0, bgcolor: '#101830FF', bump: false },
    { id: 2, startSeconds: 2, bgcolor: null, bump: true },
    { id: 3, startSeconds: 4, bgcolor: '#301040FF', bump: false },
    { id: 4, startSeconds: 6, bgcolor: null, bump: true },
    { id: 5, startSeconds: 8, bgcolor: '#083028FF', bump: false },
    { id: 6, startSeconds: 10, bgcolor: null, bump: true },
    { id: 7, startSeconds: 12, bgcolor: '#302008FF', bump: false },
    { id: 8, startSeconds: 14, bgcolor: null, bump: true },
  ];
  return buildScene({ events });
}

// Depth-sorted image layers: a static backdrop, a drifting shape, an additive
// glow, and a mid-song image swap that slides the new image in.
function imagePreset(): KaraFunScene {
  const files: KaraFunSceneFile[] = [
    { id: 1, label: 'backdrop.png' },
    { id: 2, label: 'shape-a.png' },
    { id: 3, label: 'shape-b.png' },
    { id: 4, label: 'glow.png' },
  ];
  const layers: KaraFunSceneLayer[] = [
    imageLayer(1, { image: 'backdrop.png', depth: -8, zoomScale: 115 }),
    imageLayer(2, {
      image: 'shape-a.png',
      depth: -3,
      zoomScale: 70,
      tracks: [track('offsetX', [
        frame(0, 0, 'Linear', { kind: 'float', value: -160 }),
        frame(2, 10, 'Smooth', { kind: 'float', value: 160 }),
      ])],
    }),
    imageLayer(3, { image: 'shape-b.png', depth: 2, zoomScale: 85 }),
    imageLayer(4, {
      image: 'glow.png',
      depth: 5,
      zoomScale: 150,
      alphaBlending: 'Additive',
      imageColor: '#FF88AA66',
      tracks: [track('bgImage', [frame(5, 1.2, 'Smooth', { kind: 'image', image: 'shape-b.png', effect: 'MoveLeft' })])],
    }),
  ];
  return buildScene({ files, layers });
}

// Backing-vocal text: two syllable lines with active-color grades over time.
// Inactive colors are never rendered — syllables appear at their sync time.
function textPreset(): KaraFunScene {
  const layers: KaraFunSceneLayer[] = [
    textLayer(1, {
      offsetY: 90,
      font: { face: null, pointSize: 36 },
      frameColor: '#00000080',
      tracks: [
        track('activeColor', [
          frame(0, 0, 'Linear', { kind: 'color', color: '#FFFFFFFF' }),
          frame(4, 2, 'Smooth', { kind: 'color', color: '#FFFFEE66FF' }),
          frame(8, 2, 'Smooth', { kind: 'color', color: '#66EEFFFF' }),
        ]),
      ],
      lines: [
        { index: 0, syllables: [syllable('Sun', 1), syllable('shine', 2), syllable('way', 3.2)] },
        { index: 1, syllables: [syllable('Here', 6), syllable('comes', 7), syllable('the', 8), syllable('sun', 9), syllable('again', 10.2)] },
      ],
    }),
  ];
  return buildScene({ layers });
}

// Everything combined: background events, image layers, text, and a filter grade.
function fullPreset(): KaraFunScene {
  const events: KaraFunSceneEvent[] = [
    { id: 1, startSeconds: 0, bgcolor: '#141024FF', bump: false },
    { id: 2, startSeconds: 3, bgcolor: '#102418FF', bump: false },
    { id: 3, startSeconds: 7, bgcolor: null, bump: true },
    { id: 4, startSeconds: 11, bgcolor: '#241810FF', bump: false },
  ];
  const files: KaraFunSceneFile[] = [
    { id: 1, label: 'backdrop.png' },
    { id: 2, label: 'glow.png' },
  ];
  const layers: KaraFunSceneLayer[] = [
    imageLayer(1, { image: 'backdrop.png', depth: -8, zoomScale: 110 }),
    imageLayer(2, {
      image: 'glow.png',
      depth: 4,
      zoomScale: 140,
      alphaBlending: 'Additive',
      imageColor: '#FFAA8866',
      tracks: [track('offsetY', [
        frame(0, 0, 'Linear', { kind: 'float', value: 40 }),
        frame(2, 12, 'Smooth', { kind: 'float', value: -40 }),
      ])],
    }),
    textLayer(2, {
      offsetY: 100,
      font: { face: null, pointSize: 34 },
      frameColor: '#00000099',
      lines: [
        { index: 0, syllables: [syllable('One', 2), syllable('two', 3), syllable('three', 4), syllable('four', 5)] },
        { index: 1, syllables: [syllable('five', 8), syllable('six', 9), syllable('seven', 10)] },
      ],
    }),
  ];
  return buildScene({ events, files, layers });
}

// A rough timeline length for a scene: latest event, track end, or syllable
// plus the minimum display lifetime, whichever is furthest.
function sceneDuration(scene: KaraFunScene): number {
  let duration = 5;
  for (const event of scene.events) duration = Math.max(duration, event.startSeconds + 2);
  for (const layer of scene.layers) {
    for (const entry of layer.tracks)
      for (const frame of entry.frames) duration = Math.max(duration, frame.atSeconds + frame.durationSeconds + 2);
    if (layer.kind === 'text')
      for (const line of layer.lines)
        for (const item of line.syllables)
          if (item.startSeconds !== null) duration = Math.max(duration, item.startSeconds + 3);
  }
  return Math.min(duration, 600);
}

// ── Synthetic image generation ───────────────────────────────────────────────

// Deterministic per label: a gradient, a circle and the label text, so depth,
// position and blend differences are visible without any real artwork.
function labelHue(label: string): number {
  let hash = 0;
  for (let index = 0; index < label.length; index++) hash = (hash * 31 + label.charCodeAt(index)) >>> 0;
  return hash % 360;
}

const syntheticBytes = new Map<string, Promise<ArrayBuffer | null>>();

function syntheticImage(label: string): Promise<ArrayBuffer | null> {
  const cached = syntheticBytes.get(label);
  if (cached) return cached;
  const pending = generateSyntheticImage(label).catch(() => null);
  syntheticBytes.set(label, pending);
  return pending;
}

async function generateSyntheticImage(label: string): Promise<ArrayBuffer | null> {
  const canvas = new OffscreenCanvas(320, 240);
  const context = canvas.getContext('2d');
  if (!context) return null;
  const hue = labelHue(label);
  const gradient = context.createLinearGradient(0, 0, 320, 240);
  gradient.addColorStop(0, `hsl(${hue} 70% 45%)`);
  gradient.addColorStop(1, `hsl(${(hue + 60) % 360} 70% 25%)`);
  context.fillStyle = gradient;
  context.fillRect(0, 0, 320, 240);
  context.fillStyle = `hsla(${hue} 90% 70% / 0.85)`;
  context.beginPath();
  context.arc(160, 120, 70, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#FFFFFF';
  context.font = 'bold 26px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label, 160, 120);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return blob.arrayBuffer();
}

// ── Presets and kit loading ──────────────────────────────────────────────────

type Preset = { name: string; scene: KaraFunScene; duration: number; images: KaraFunSceneImages; detail: string; timing: KaraFunTiming | null };

const presets: Preset[] = [
  { name: 'Background & flashes', scene: backgroundPreset(), duration: 16, images: new KaraFunSceneImages({ fetchBytes: syntheticImage }), detail: '8 events, no layers', timing: null },
  { name: 'Image stage', scene: imagePreset(), duration: 14, images: new KaraFunSceneImages({ fetchBytes: syntheticImage }), detail: '4 image layers, 4 synthetic images', timing: null },
  { name: 'Backing vocals', scene: textPreset(), duration: 14, images: new KaraFunSceneImages({ fetchBytes: syntheticImage }), detail: '1 text layer, 8 syllables', timing: null },
  { name: 'Full combination', scene: fullPreset(), duration: 16, images: new KaraFunSceneImages({ fetchBytes: syntheticImage }), detail: 'events + images + text', timing: null },
];

const sceneSelect = document.getElementById('scene') as HTMLSelectElement;
const kitInput = document.getElementById('kit') as HTMLInputElement;
const playButton = document.getElementById('play') as HTMLButtonElement;
const positionInput = document.getElementById('position') as HTMLInputElement;
const speedSelect = document.getElementById('speed') as HTMLSelectElement;
const aspectSelect = document.getElementById('aspect') as HTMLSelectElement;
const reducedInput = document.getElementById('reduced') as HTMLInputElement;
const compositeSelect = document.getElementById('composite') as HTMLSelectElement;
const canvas = document.getElementById('preview') as HTMLCanvasElement;
const lyricsCanvas = document.getElementById('lyrics') as HTMLCanvasElement;
const lyricsOnInput = document.getElementById('lyricson') as HTMLInputElement;
const lyricFontInput = document.getElementById('lyricfont') as HTMLInputElement;
let lyricFontFamily: string | null = null;
const timeReadout = document.getElementById('time') as HTMLSpanElement;
const frameReadout = document.getElementById('frame') as HTMLSpanElement;
const infoReadout = document.getElementById('info') as HTMLSpanElement;
const errorBox = document.getElementById('error') as HTMLDivElement;
const diagnosticsBox = document.getElementById('diagnostics') as HTMLDetailsElement;
const diagnosticsList = document.getElementById('diagnostics-list') as HTMLUListElement;
const layersBox = document.getElementById('layers') as HTMLDetailsElement;
const layersList = document.getElementById('layers-list') as HTMLDivElement;

// Layer indices hidden via the checklist; the evaluator suppresses them so a
// scene can be inspected one layer at a time.
let hiddenLayers = new Set<number>();

function rebuildLayerList(scene: KaraFunScene): void {
  hiddenLayers = new Set();
  layersList.replaceChildren();
  const entries = karaFunLayerEntries(scene);
  if (!entries.length) { layersBox.hidden = true; return; }
  for (const entry of entries) {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) hiddenLayers.delete(entry.index);
      else hiddenLayers.add(entry.index);
    });
    const text = document.createElement('span');
    text.textContent = `${entry.index}: ${entry.kind} · ${entry.label}`;
    label.append(checkbox, text);
    layersList.append(label);
  }
  layersBox.hidden = false;
}

function rebuildSceneSelect(): void {
  sceneSelect.replaceChildren();
  presets.forEach((preset, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = preset.name;
    sceneSelect.append(option);
  });
}

function setError(message: string): void { errorBox.textContent = message; }

function showDiagnostics(scene: KaraFunScene): void {
  diagnosticsList.replaceChildren();
  if (!scene.diagnostics.length) { diagnosticsBox.hidden = true; return; }
  for (const diagnostic of scene.diagnostics.slice(0, 50)) {
    const item = document.createElement('li');
    item.textContent = `${diagnostic.code} · ${diagnostic.element}: ${diagnostic.detail}`;
    diagnosticsList.append(item);
  }
  if (scene.diagnostics.length > 50) {
    const item = document.createElement('li');
    item.textContent = `… and ${scene.diagnostics.length - 50} more`;
    diagnosticsList.append(item);
  }
  diagnosticsBox.hidden = false;
}

// Parse a locally selected kit and add it as a preset. Images and fonts come
// from the kit's own members, keyed by the same manifest ids the app's asset
// route serves. Parsing failures surface in the status area instead of the
// page breaking.
async function openKit(file: File): Promise<void> {
  setError('');
  let kit: KaraFunKit;
  try {
    kit = parseKaraFunKit(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    const reason = error instanceof KaraFunKitError ? error.message : String(error);
    setError(`Kit could not be parsed: ${reason}`);
    return;
  }
  let scene: KaraFunScene;
  try {
    scene = parseKaraFunScene(kit.xml);
  } catch (error) {
    setError(`Kit parsed, but the scene XML could not be parsed: ${String(error)}`);
    return;
  }
  const idsByLabel = new Map(scene.files.map(entry => [entry.label, entry.id]));
  const images = new KaraFunSceneImages({
    fetchBytes: async label => {
      const id = idsByLabel.get(label);
      if (id === undefined) return null;
      const artwork = kit.artwork.find(member => member.id === id);
      return artwork ? artwork.data.slice().buffer : null;
    },
  });
  const faces: { face: string; bytes: ArrayBuffer }[] = [];
  for (const font of kit.fonts) {
    if (!font.label) continue;
    faces.push({ face: font.label, bytes: font.data.slice().buffer });
  }
  await loadKaraFunSceneFonts(faces);
  const preset: Preset = {
    name: `Kit: ${file.name}`,
    scene,
    duration: sceneDuration(scene),
    images,
    detail: `${kit.artwork.length} image(s), ${kit.fonts.length} font(s), ${scene.layers.length} layer(s)`,
    timing: kit.timing,
  };
  presets.push(preset);
  images.use(file.name);
  primeKaraFunSceneImages(images, scene);
  rebuildSceneSelect();
  sceneSelect.value = String(presets.length - 1);
  applyPreset();
}

// ── Render loop ──────────────────────────────────────────────────────────────

const ASPECTS: Record<string, [number, number]> = {
  '16:9': [960, 540],
  '16:10': [960, 600],
  '4:3': [960, 720],
};

let position = 0;
let playing = false;
let lastTick = 0;

function currentPreset(): Preset {
  return presets[Number(sceneSelect.value)] ?? presets[0];
}

function applyPreset(): void {
  const preset = currentPreset();
  position = 0;
  playing = false;
  playButton.textContent = 'Play';
  positionInput.max = String(preset.duration);
  positionInput.value = '0';
  preset.images.use(preset.name);
  primeKaraFunSceneImages(preset.images, preset.scene);
  showDiagnostics(preset.scene);
  rebuildLayerList(preset.scene);
  infoReadout.textContent = `${preset.detail} · ${preset.scene.events.length} event(s)`;
}

function tick(now: number): void {
  const preset = currentPreset();
  const delta = lastTick ? (now - lastTick) / 1000 : 0;
  lastTick = now;
  if (playing) {
    position += delta * Number(speedSelect.value);
    if (position >= preset.duration) position = 0;
    positionInput.value = position.toFixed(2);
  }
  const [width, height] = ASPECTS[aspectSelect.value] ?? ASPECTS['16:9'];
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const started = performance.now();
  paintKaraFunFull(canvas, preset.scene, position, {
    width,
    height,
    pixelRatio: Math.min(globalThis.devicePixelRatio || 1, 2),
    reducedMotion: reducedInput.checked,
    hiddenLayers,
    images: preset.images,
    opacityComposite: compositeSelect.value as 'source-over' | 'overlay' | 'lighter' | 'multiply' | 'screen',
  });
  if (lyricsOnInput.checked && preset.timing && lyricFontReady) {
    lyricsCanvas.style.width = `${width}px`;
    lyricsCanvas.style.height = `${height}px`;
    paintKaraFunFullLyrics(lyricsCanvas, preset.timing, position, {
      width,
      height,
      pixelRatio: Math.min(globalThis.devicePixelRatio || 1, 2),
      ...(lyricFontFamily ? { fontFamily: lyricFontFamily } : {}),
    });
  } else lyricsCanvas.getContext('2d')?.clearRect(0, 0, lyricsCanvas.width, lyricsCanvas.height);
  frameReadout.textContent = `frame: ${(performance.now() - started).toFixed(1)} ms`;
  timeReadout.textContent = `${position.toFixed(2)} s / ${preset.duration.toFixed(2)} s`;
  globalThis.requestAnimationFrame(tick);
}

sceneSelect.addEventListener('change', applyPreset);
kitInput.addEventListener('change', () => {
  const file = kitInput.files?.[0];
  if (file) void openKit(file);
});
playButton.addEventListener('click', () => {
  playing = !playing;
  playButton.textContent = playing ? 'Pause' : 'Play';
});
positionInput.addEventListener('input', () => { position = Number(positionInput.value); });
speedSelect.addEventListener('change', () => { /* read every frame */ });
aspectSelect.addEventListener('change', () => { /* read every frame */ });
reducedInput.addEventListener('change', () => { /* read every frame */ });
// The bundled player face (OldSans Black) is the default; the picker swaps in
// a locally chosen candidate file under a private family for comparison.
lyricFontInput.addEventListener('change', () => {
  const file = lyricFontInput.files?.[0];
  if (!file) return;
  void file.arrayBuffer().then(async bytes => {
    const face = new FontFace('KaraFunLyricPreview', bytes);
    await face.load();
    document.fonts.add(face);
    lyricFontFamily = 'KaraFunLyricPreview, sans-serif';
    setError('');
  }).catch(error => setError(`Lyric font could not be loaded: ${String(error)}`));
});

// Synchronous frame-time probe for perf runs: warms each loaded preset with
// one unmeasured frame, then paints the requested frames at an explicit canvas
// size and returns the per-frame durations in milliseconds. A one-pixel
// readback flushes the deferred rasterization pipeline, so the durations
// include real paint work instead of only command recording. Callable from
// the console (or a driver script) as karafunPreviewPerf(width, height, pixelRatio, frames).
function perfProbe(width: number, height: number, pixelRatio: number, frames: number): number[] {
  const context = canvas.getContext('2d');
  const durations: number[] = [];
  for (const preset of presets) {
    preset.images.use(preset.name);
    primeKaraFunSceneImages(preset.images, preset.scene);
    paintKaraFunFull(canvas, preset.scene, preset.duration / 2, { width, height, pixelRatio, images: preset.images });
    for (let i = 0; i < frames; i++) {
      const started = performance.now();
      paintKaraFunFull(canvas, preset.scene, (i / frames) * preset.duration, { width, height, pixelRatio, images: preset.images });
      context?.getImageData(0, 0, 1, 1);
      durations.push(performance.now() - started);
    }
  }
  return durations;
}
(globalThis as unknown as { karafunPreviewPerf?: typeof perfProbe }).karafunPreviewPerf = perfProbe;

let lyricFontReady = false;
void ensureKaraFunLyricFont().then(() => { lyricFontReady = true; });
rebuildSceneSelect();
applyPreset();
globalThis.requestAnimationFrame(tick);