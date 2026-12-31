import { parseKaraFunCue, readKaraFunXml, resolveKaraFunTimingLimits, type KaraFunTimingLimits, type KaraFunXmlElement } from './karafun-kit-timing';

/**
 * Full-fidelity KaraFun scene model. This is the lenient, additive counterpart to 
 * the strict booth timing parse in karafun-kit-timing.ts:
 * every element of the kit graphics document the booth renderer does not consume
 * (events, page border colors, backing-vocal text layers, image layers, anim
 * timelines, render settings) is normalized here with explicit-alpha colors.
 *
 * Lenient semantics: unrecognized elements, attributes, anim commands and enum 
 * values are accepted, ignored and logged; missing or blank expected values get 
 * essential defaults and are logged. Every encounter becomes a structured diagnostic. 
 * Safety limits (bytes/nodes/depth) and malformed XML still throw, so the caller can 
 * fall back to the booth renderer.
 */

export type KaraFunSceneDiagnosticCode =
  | 'scene-defaulted' | 'scene-invalid-value' | 'scene-unknown-enum' | 'scene-unknown-element'
  | 'scene-unknown-command' | 'scene-malformed-burst' | 'scene-count-mismatch'
  | 'scene-sync-short' | 'scene-sync-unconsumed' | 'scene-invalid-cue' | 'scene-diagnostics-truncated'
  | 'scene-inactive-color-anomaly';
export type KaraFunSceneDiagnostic = { code: KaraFunSceneDiagnosticCode; element: string; detail: string };
export const KARAFUN_SCENE_MAX_DIAGNOSTICS = 500;

export type KaraFunSceneEvent = { id: number; startSeconds: number; bgcolor: string | null; bump: boolean };
export type KaraFunScenePageBorder = { id: number; activeBorderColor: string | null; inactiveBorderColor: string | null };
export type KaraFunSceneFile = { id: number; label: string };
export type KaraFunSceneSyllable = { text: string; timingOnly: boolean; wordStart: boolean; startSeconds: number | null };
export type KaraFunSceneLine = { index: number; syllables: KaraFunSceneSyllable[] };
export type KaraFunSceneMotion = { name: string; params: [number, number, number, number] };
export type KaraFunSceneFont = { face: string | null; pointSize: number };
export type KaraFunSceneAnimTarget =
  | { kind: 'color'; color: string }
  | { kind: 'float'; value: number }
  | { kind: 'image'; image: string; effect: string }
  | { kind: 'trajectory'; motion: KaraFunSceneMotion }
  | { kind: 'preset'; preset: string; reset: boolean }
  | { kind: 'wave'; mode: string };
export type KaraFunSceneFrame = { atSeconds: number; durationSeconds: number; easing: string; target: KaraFunSceneAnimTarget };
export type KaraFunSceneTrackProperty =
  | 'activeColor' | 'inactiveColor' | 'frameColor' | 'inactiveFrameColor' | 'imageColor' | 'filter'
  | 'offsetX' | 'offsetY' | 'offsetZ' | 'aspectRatio' | 'depth' | 'greyScale'
  | 'trajectory' | 'bgImage' | 'mdPreset' | 'mdWave';
export type KaraFunSceneTrack = { property: KaraFunSceneTrackProperty; frames: KaraFunSceneFrame[] };

type KaraFunSceneLayerCommon = {
  id: number; enabled: boolean; inPractice: boolean; locked: boolean;
  offsetX: number; offsetY: number; offsetZ: number;
  tracks: KaraFunSceneTrack[];
};
export type KaraFunSceneTextLayer = KaraFunSceneLayerCommon & {
  kind: 'text';
  font: KaraFunSceneFont;
  activeColor: string; inactiveColor: string; frameColor: string; inactiveFrameColor: string;
  frameType: string; alignment: string;
  trajectory: KaraFunSceneMotion; selTextEffect: KaraFunSceneMotion;
  isFade: boolean; aspectRatio: number; isFill: boolean; rightToLeft: boolean;
  sync: number[];
  lines: KaraFunSceneLine[];
};
export type KaraFunSceneImageLayer = KaraFunSceneLayerCommon & {
  kind: 'image' | 'milkdrop';
  color: string | null; imageColor: string; alphaBlending: string;
  depth: number; mode: string; zoomScale: number; aspectRatio: number;
  filter: string; greyscale: boolean;
  image: string | null;
};
export type KaraFunSceneLayer = KaraFunSceneTextLayer | KaraFunSceneImageLayer;
export type KaraFunScene = {
  version: string | null; producer: string | null;
  events: KaraFunSceneEvent[];
  pageBorders: KaraFunScenePageBorder[];
  files: KaraFunSceneFile[];
  layers: KaraFunSceneLayer[];
  diagnostics: KaraFunSceneDiagnostic[];
};

// Engine vocabularies; the engine matches names case-insensitively.
const TRAJECTORY_NAMES = new Set(['plainbottomtotop', 'plaintoptobottom', 'bottomlefttotopright', 'bottomrighttotopleft', 'toplefttobottomright', 'toprighttobottomleft', 'movezoom1', 'starwars', 'crazycircles', 'backtofront1', 'backtofront2', 'still']);
const EFFECT_NAMES = new Set(['still', 'zoomout', 'zoomoutandin', 'zoomin', 'zoominandout', 'movetop', 'movebottom', 'moveright', 'moveleft', 'movetopright', 'movetopleft', 'movebottomright', 'movebottomleft', 'shoot', 'littleshake', 'jumponetime', 'pushonetime']);
const FRAME_TYPES = new Set(['frame1', 'frame2', 'frame3', 'frame4', 'frame5', 'framethin', 'shadow', 'neon']);
const ALIGNMENTS = new Set(['center', 'right', 'left']);
const BLEND_MODES = new Set(['opacity', 'additive']);
const RENDER_MODES = new Set(['audiooutput', 'none']);
const TRANS_TYPES = new Set(['linear', 'smooth', 'bend1', 'bend3', 'bend5', 'bounce1', 'bounce3', 'bounce5', 'bouncing', 'fall', 'fallingbounce']);
const BG_EFFECTS = new Set(['notransition', 'moveleft', 'moveright', 'movetop', 'movebottom']);
const MD_WAVE_MODES = new Set(['none', 'random', 'audiooutput']);

// The 16 recovered anim commands, each with the property track it
// drives and the duration key its handler reads. ChgAlphaBlending is emitted by
// some kits but is not a command — the engine ignores it, so it is logged and dropped.
const COMMANDS: Record<string, { property: KaraFunSceneTrackProperty; duration: string | null }> = {
  ChgColActiveColor: { property: 'activeColor', duration: 'FadeTime' },
  ChgColFrameColor: { property: 'frameColor', duration: 'FadeTime' },
  ChgColInactiveColor: { property: 'inactiveColor', duration: 'FadeTime' },
  ChgColInactiveFrameColor: { property: 'inactiveFrameColor', duration: 'FadeTime' },
  ChgColImageColor: { property: 'imageColor', duration: 'FadeTime' },
  ChgColFilter: { property: 'filter', duration: 'FadeTime' },
  ChgFloatOffsetX: { property: 'offsetX', duration: 'TransTime' },
  ChgFloatOffsetY: { property: 'offsetY', duration: 'TransTime' },
  ChgFloatOffsetZ: { property: 'offsetZ', duration: 'TransTime' },
  ChgFloatAspectRatio: { property: 'aspectRatio', duration: 'TransTime' },
  ChgFloatDepth: { property: 'depth', duration: 'TransTime' },
  ChgFloatGreyScale: { property: 'greyScale', duration: 'TransTime' },
  ChgTrajectory: { property: 'trajectory', duration: 'TransTime' },
  ChgBgImg: { property: 'bgImage', duration: 'TransitionTime' },
  ChgMDPreset: { property: 'mdPreset', duration: 'TransitionTime' },
  ChgMDWave: { property: 'mdWave', duration: 'FadeTime' },
};
// Commands whose handler reads no TransType.
const NO_TRANS_TYPE = new Set(['ChgTrajectory', 'ChgMDPreset', 'ChgMDWave']);

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_SECONDS = 24 * 60 * 60;

class ParseContext {
  readonly diagnostics: KaraFunSceneDiagnostic[] = [];
  private truncated = false;
  private push(code: KaraFunSceneDiagnosticCode, element: string, detail: string): void {
    if (this.diagnostics.length >= KARAFUN_SCENE_MAX_DIAGNOSTICS) {
      if (!this.truncated) { this.truncated = true; this.diagnostics.push({ code: 'scene-diagnostics-truncated', element, detail: `more than ${KARAFUN_SCENE_MAX_DIAGNOSTICS} diagnostics; the rest were dropped` }); }
      return;
    }
    this.diagnostics.push({ code, element, detail });
  }
  defaulted(element: string, field: string, fallback: string): void { this.push('scene-defaulted', element, `${field} missing or blank; default ${fallback}`); }
  invalid(element: string, field: string, value: string, fallback: string): void { this.push('scene-invalid-value', element, `${field} "${truncate(value)}" is not valid; default ${fallback}`); }
  unknownEnum(element: string, field: string, value: string, fallback: string): void { this.push('scene-unknown-enum', element, `${field} "${truncate(value)}" is not a known value; default ${fallback}`); }
  unknownElement(element: string, name: string): void { this.push('scene-unknown-element', element, `unrecognized element "${truncate(name)}" ignored`); }
  unknownCommand(element: string, command: string): void { this.push('scene-unknown-command', element, `anim command "${truncate(command)}" is not recognized; ignored`); }
  malformedBurst(element: string, detail: string): void { this.push('scene-malformed-burst', element, `anim burst could not be parsed: ${detail}`); }
  countMismatch(element: string, field: string, declared: number, actual: number): void { this.push('scene-count-mismatch', element, `${field} declares ${declared} but ${actual} found`); }
  syncShort(element: string, tokens: number, stamps: number): void { this.push('scene-sync-short', element, `${tokens} syllables but only ${stamps} sync timestamps; the rest have no start time`); }
  syncUnconsumed(element: string, tokens: number, stamps: number): void { this.push('scene-sync-unconsumed', element, `${stamps} sync timestamps but only ${tokens} syllables; ${stamps - tokens} unused`); }
  invalidCue(element: string, value: string): void { this.push('scene-invalid-cue', element, `time "${truncate(value)}" is not valid HH:MM:SS,mmm`); }
  // A syllable is only ever drawn once it is active, so a visibly different
  // (non-transparent) inactive color has no rendering effect — worth a human
  // look in case it means the kit expects different display behavior.
  inactiveColorAnomaly(element: string, field: string, active: string, inactive: string): void {
    this.push('scene-inactive-color-anomaly', element, `${field} "${truncate(inactive)}" differs from its active color "${truncate(active)}" and is not fully transparent; inactive colors are never drawn`);
  }
}
function truncate(value: string): string { return value.length > 120 ? value.slice(0, 120) + '…' : value; }

function child(node: KaraFunXmlElement, name: string): KaraFunXmlElement | undefined { return node.children.find(item => item.name === name); }
function childrenWhere(node: KaraFunXmlElement, match: (name: string) => boolean): KaraFunXmlElement[] { return node.children.filter(item => match(item.name)); }
function text(node: KaraFunXmlElement | undefined): string {
  if (!node) return '';
  let value = '';
  for (const part of node.content) if (typeof part === 'string') value += part;
  return value.trim();
}
/** Alpha-preserving color: 8-digit hex keeps its authored alpha, 6-digit gets FF. */
function sceneColor(value: string | undefined, ctx: ParseContext, element: string, field: string, required: boolean, fallback: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) { if (required) ctx.defaulted(element, field, fallback ?? 'null'); return fallback; }
  const normalized = trimmed.replace(/^#/, '');
  if (!/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(normalized)) { ctx.invalid(element, field, trimmed, fallback ?? 'null'); return fallback; }
  return '#' + normalized.slice(0, 6).toUpperCase() + (normalized.length === 8 ? normalized.slice(6, 8).toUpperCase() : 'FF');
}
function sceneNumber(value: string | undefined, ctx: ParseContext, element: string, field: string, required: boolean, fallback: number): number {
  const trimmed = value?.trim();
  if (!trimmed) { if (required) ctx.defaulted(element, field, String(fallback)); return fallback; }
  if (!NUMBER.test(trimmed) || !Number.isFinite(Number(trimmed))) { ctx.invalid(element, field, trimmed, String(fallback)); return fallback; }
  return Number(trimmed);
}
/** Kit flags are -1/1/0 (any nonzero int is true); unparseable values fall back and log. */
function sceneFlag(value: string | undefined, ctx: ParseContext, element: string, field: string, fallback: boolean): boolean {
  const trimmed = value?.trim();
  if (!trimmed) { ctx.defaulted(element, field, String(fallback)); return fallback; }
  if (!/^[+-]?\d+$/.test(trimmed)) { ctx.invalid(element, field, trimmed, String(fallback)); return fallback; }
  return Number(trimmed) !== 0;
}
function sceneEnum(value: string | undefined, known: Set<string>, ctx: ParseContext, element: string, field: string, required: boolean, fallback: string): string {
  const trimmed = value?.trim();
  if (!trimmed) { if (required) ctx.defaulted(element, field, fallback); return fallback; }
  if (!known.has(trimmed.toLowerCase())) { ctx.unknownEnum(element, field, trimmed, fallback); return fallback; }
  return trimmed;
}
function parseMotion(value: string | undefined, known: Set<string>, ctx: ParseContext, element: string, field: string): KaraFunSceneMotion {
  const trimmed = value?.trim();
  if (!trimmed) { ctx.defaulted(element, field, 'Still*1*1*1*1'); return { name: 'Still', params: [1, 1, 1, 1] }; }
  const parts = trimmed.split('*');
  const name = parts[0].trim() || 'Still';
  if (!known.has(name.toLowerCase())) ctx.unknownEnum(element, field, name, 'Still');
  const params: number[] = [];
  for (let index = 1; index <= 4; index++) {
    const raw = parts[index]?.trim();
    if (!raw) { params.push(1); ctx.defaulted(element, `${field} param${index}`, '1'); continue; }
    if (!NUMBER.test(raw) || !Number.isFinite(Number(raw))) { params.push(1); ctx.invalid(element, `${field} param${index}`, raw, '1'); continue; }
    params.push(Number(raw));
  }
  return { name, params: params as [number, number, number, number] };
}

/** Compile one `<anim{n}>` burst into (property, frame) records. */
function parseBurst(raw: string | undefined, ctx: ParseContext, element: string): { property: KaraFunSceneTrackProperty; frame: KaraFunSceneFrame }[] {
  const trimmed = raw?.trim();
  if (!trimmed) { ctx.defaulted(element, 'anim', 'an empty burst'); return []; }
  const bar = trimmed.indexOf('|');
  if (bar < 0) { ctx.malformedBurst(element, 'no "|" separator after the start time'); return []; }
  const head = trimmed.slice(0, bar).trim();
  if (!/^\d+$/.test(head)) { ctx.malformedBurst(element, `start time "${truncate(head)}" is not a centisecond integer`); return []; }
  const atSeconds = Number(head) / 100;
  if (!Number.isFinite(atSeconds) || atSeconds > MAX_SECONDS) { ctx.malformedBurst(element, `start time ${head} is out of range`); return []; }
  const records: { property: KaraFunSceneTrackProperty; frame: KaraFunSceneFrame }[] = [];
  for (const command of trimmed.slice(bar + 1).split('|')) {
    if (!command.trim()) continue;
    const colon = command.indexOf(':');
    const commandName = (colon < 0 ? command : command.slice(0, colon)).trim();
    const paramText = colon < 0 ? '' : command.slice(colon + 1);
    const commandInfo = COMMANDS[commandName];
    if (!commandInfo) { ctx.unknownCommand(element, commandName || '(unnamed)'); continue; }
    const params = new Map<string, string>();
    for (const pair of paramText.split(',')) {
      const equals = pair.indexOf('=');
      if (equals < 0) { if (pair.trim()) ctx.invalid(element, `${commandName} params`, pair, 'pair skipped'); continue; }
      params.set(pair.slice(0, equals).trim(), pair.slice(equals + 1).trim());
    }
    const durationSeconds = commandInfo.duration === null ? 0 : sceneNumber(params.get(commandInfo.duration), ctx, element, `${commandName}.${commandInfo.duration}`, false, 0);
    const easing = NO_TRANS_TYPE.has(commandName) ? 'Linear' : sceneEnum(params.get('TransType'), TRANS_TYPES, ctx, element, `${commandName}.TransType`, false, 'Linear');
    let target: KaraFunSceneAnimTarget | null = null;
    switch (commandName) {
      case 'ChgColActiveColor': case 'ChgColFrameColor': case 'ChgColInactiveColor':
      case 'ChgColInactiveFrameColor': case 'ChgColImageColor': case 'ChgColFilter': {
        target = { kind: 'color', color: sceneColor(params.get('TargetColor'), ctx, element, `${commandName}.TargetColor`, true, '#000000FF')! };
        break;
      }
      case 'ChgFloatOffsetX': case 'ChgFloatOffsetY': case 'ChgFloatOffsetZ':
      case 'ChgFloatAspectRatio': case 'ChgFloatDepth': case 'ChgFloatGreyScale': {
        target = { kind: 'float', value: sceneNumber(params.get('TargetFloat'), ctx, element, `${commandName}.TargetFloat`, true, 0) };
        break;
      }
      case 'ChgBgImg': {
        const image = params.get('LibImage')?.trim();
        if (!image) { ctx.invalid(element, 'ChgBgImg.LibImage', image ?? '', 'command skipped'); break; }
        target = { kind: 'image', image, effect: sceneEnum(params.get('Effect'), BG_EFFECTS, ctx, element, 'ChgBgImg.Effect', false, 'NoTransition') };
        break;
      }
      case 'ChgTrajectory': {
        target = { kind: 'trajectory', motion: parseMotion(params.get('Trajectory'), TRAJECTORY_NAMES, ctx, element, 'ChgTrajectory.Trajectory') };
        break;
      }
      case 'ChgMDPreset': {
        const preset = params.get('LibPreset')?.trim();
        if (!preset) { ctx.invalid(element, 'ChgMDPreset.LibPreset', preset ?? '', 'command skipped'); break; }
        target = { kind: 'preset', preset, reset: sceneFlag(params.get('Reset'), ctx, element, 'ChgMDPreset.Reset', false) };
        break;
      }
      case 'ChgMDWave': {
        target = { kind: 'wave', mode: sceneEnum(params.get('Mode'), MD_WAVE_MODES, ctx, element, 'ChgMDWave.Mode', false, 'None') };
        break;
      }
    }
    if (target) records.push({ property: commandInfo.property, frame: { atSeconds, durationSeconds, easing, target } });
  }
  return records;
}

function collectTracks(animNodes: KaraFunXmlElement[], ctx: ParseContext): KaraFunSceneTrack[] {
  const byProperty = new Map<KaraFunSceneTrackProperty, KaraFunSceneFrame[]>();
  animNodes.forEach((node, index) => {
    for (const record of parseBurst(text(node), ctx, `anim${index}`)) {
      const frames = byProperty.get(record.property) ?? [];
      frames.push(record.frame);
      byProperty.set(record.property, frames);
    }
  });
  return [...byProperty.entries()].map(([property, frames]) => ({ property, frames }));
}

const TEXT_MARKERS = /^(?:font|textcount|trajectory|seltexteffect|activecolor|inactivecolor|framecolor|inactiveframecolor|frametype|alignment|isfade|isfill|isrighttoleft|insync|text\d+|sync\d+)$/;
/** Text-layer fields only; the shared fields come from the caller's common block. */
function parseTextFields(element: KaraFunXmlElement, ctx: ParseContext): Omit<KaraFunSceneTextLayer, 'kind' | 'id' | 'enabled' | 'inPractice' | 'locked' | 'offsetX' | 'offsetY' | 'offsetZ' | 'tracks'> {
  // sync{n}: centisecond lists merged and sorted into one contiguous timeline.
  const syncs: number[] = [];
  for (const node of childrenWhere(element, name => /^sync\d+$/.test(name))) {
    for (const part of text(node).split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (!/^\d+$/.test(trimmed)) { ctx.invalid('effect', 'sync', trimmed, 'value skipped'); continue; }
      const seconds = Number(trimmed) / 100;
      if (!Number.isFinite(seconds) || seconds > MAX_SECONDS) { ctx.invalid('effect', 'sync', trimmed, 'value skipped'); continue; }
      syncs.push(seconds);
    }
  }
  syncs.sort((a, b) => a - b);
  // textN lines in numeric index order (not document order).
  const lineNodes = childrenWhere(element, name => /^text\d+$/.test(name))
    .map(node => ({ index: Number(node.name.slice(4)), node }))
    .sort((a, b) => a.index - b.index);
  const declaredCount = text(child(element, 'textcount'));
  if (declaredCount && /^\d+$/.test(declaredCount) && Number(declaredCount) !== lineNodes.length) ctx.countMismatch('effect', 'textcount', Number(declaredCount), lineNodes.length);
  // Assign merged sync timestamps to syllables in line order; "_" tokens are
  // timing-only. Spaces separate words; "/" splits syllables inside one word,
  // so split syllables like "se/ven" carry wordStart=false and lay out as a
  // single word while still activating at their own timestamps.
  const lines: KaraFunSceneLine[] = [];
  let cursor = 0, tokens = 0;
  for (const { index, node } of lineNodes) {
    const syllables: KaraFunSceneSyllable[] = [];
    let wordStart = true;
    for (const word of text(node).split(' ')) {
      for (const token of word.split('/')) {
        if (!token) continue;
        tokens++;
        const timingOnly = token === '_';
        syllables.push({ text: timingOnly ? '' : token, timingOnly, wordStart, startSeconds: cursor < syncs.length ? syncs[cursor++] : null });
        wordStart = false;
      }
      wordStart = true;
    }
    lines.push({ index, syllables });
  }
  if (tokens > syncs.length) ctx.syncShort('effect', tokens, syncs.length);
  else if (syncs.length > tokens) ctx.syncUnconsumed('effect', tokens, syncs.length);
  const fontValue = text(child(element, 'font'));
  let face: string | null = null, pointSize = 28;
  if (!fontValue) ctx.defaulted('effect', 'font', 'no font');
  else {
    const star = fontValue.lastIndexOf('*');
    if (star < 0) { face = fontValue; ctx.defaulted('effect', 'font point size', '28'); }
    else {
      face = fontValue.slice(0, star).trim() || null;
      const size = fontValue.slice(star + 1).trim();
      if (face && NUMBER.test(size) && Number.isFinite(Number(size))) pointSize = Number(size);
      else { pointSize = 28; ctx.invalid('effect', 'font point size', size || '(blank)', '28'); }
    }
  }
  const activeColor = sceneColor(text(child(element, 'activecolor')), ctx, 'effect', 'activecolor', true, '#FFFFFFFF')!;
  const inactiveColor = sceneColor(text(child(element, 'inactivecolor')), ctx, 'effect', 'inactivecolor', true, '#FFFFFFFF')!;
  const frameColor = sceneColor(text(child(element, 'framecolor')), ctx, 'effect', 'framecolor', true, '#FFFFFFFF')!;
  const inactiveFrameColor = sceneColor(text(child(element, 'inactiveframecolor')), ctx, 'effect', 'inactiveframecolor', true, '#FFFFFFFF')!;
  // Syllables only render in their active colors; a visibly different inactive
  // color would never be seen, so surface it for manual inspection.
  const alphaOf = (color: string): number => parseInt(color.slice(7, 9), 16);
  if (inactiveColor !== activeColor && alphaOf(inactiveColor) > 0) ctx.inactiveColorAnomaly('effect', 'inactivecolor', activeColor, inactiveColor);
  if (inactiveFrameColor !== frameColor && alphaOf(inactiveFrameColor) > 0) ctx.inactiveColorAnomaly('effect', 'inactiveframecolor', frameColor, inactiveFrameColor);
  return {
    font: { face, pointSize },
    activeColor,
    inactiveColor,
    frameColor,
    inactiveFrameColor,
    frameType: sceneEnum(text(child(element, 'frametype')), FRAME_TYPES, ctx, 'effect', 'frametype', true, 'FrameThin'),
    alignment: sceneEnum(text(child(element, 'alignment')), ALIGNMENTS, ctx, 'effect', 'alignment', true, 'Center'),
    trajectory: parseMotion(text(child(element, 'trajectory')), TRAJECTORY_NAMES, ctx, 'effect', 'trajectory'),
    selTextEffect: parseMotion(text(child(element, 'seltexteffect')), EFFECT_NAMES, ctx, 'effect', 'seltexteffect'),
    isFade: sceneFlag(text(child(element, 'isfade')), ctx, 'effect', 'isfade', true),
    aspectRatio: sceneNumber(text(child(element, 'aspectratio')), ctx, 'effect', 'aspectratio', true, 1),
    isFill: sceneFlag(text(child(element, 'isfill')), ctx, 'effect', 'isfill', true),
    rightToLeft: sceneFlag(text(child(element, 'isrighttoleft')), ctx, 'effect', 'isrighttoleft', false),
    sync: syncs,
    lines,
  };
}

const KNOWN_ROOT = new Set(['karaoke', 'files', 'effect', 'beats', 'mods']);
const KNOWN_KARAOKE = new Set(['kfntracks', 'silence', 'page', 'event']);
const KNOWN_EFFECT = new Set([
  'id', 'inpractice', 'enabled', 'locked', 'font', 'activecolor', 'inactivecolor', 'framecolor', 'inactiveframecolor',
  'frametype', 'alignment', 'trajectory', 'seltexteffect', 'offsetx', 'offsety', 'offsetz', 'isfade', 'aspectratio',
  'isfill', 'isrighttoleft', 'nbanim', 'textcount', 'insync', 'color', 'imagecolor', 'alphablending', 'depth',
  'mode', 'zoomscale', 'filter', 'greyscale',
]);

export function parseKaraFunScene(xml: string, overrides: Partial<KaraFunTimingLimits> = {}): KaraFunScene {
  const document = readKaraFunXml(xml, resolveKaraFunTimingLimits(overrides));
  const ctx = new ParseContext();
  const events: KaraFunSceneEvent[] = [];
  const pageBorders: KaraFunScenePageBorder[] = [];
  const files: KaraFunSceneFile[] = [];
  const layerNodes: KaraFunXmlElement[] = [];
  const scan = (node: KaraFunXmlElement, known: Set<string>): void => {
    for (const element of node.children) {
      if (!known.has(element.name) && !/^anim\d+$/.test(element.name) && !/^sync\d+$/.test(element.name) && !/^text\d+$/.test(element.name)) ctx.unknownElement(node.name, element.name);
      if (element.name === 'event') {
        const rawId = element.attributes.id;
        const id = /^\d+$/.test(rawId ?? '') ? Number(rawId) : events.length;
        const start = text(child(element, 'start'));
        let startSeconds = 0;
        try { startSeconds = parseKaraFunCue(start); }
        catch { ctx.invalidCue('event', start); }
        const bgcolor = sceneColor(text(child(element, 'bgcolor')), ctx, 'event', 'bgcolor', false, null);
        const bump = Boolean(child(element, 'bump'));
        events.push({ id, startSeconds, bgcolor, bump });
      } else if (element.name === 'page') {
        const rawId = element.attributes.id;
        pageBorders.push({
          id: /^\d+$/.test(rawId ?? '') ? Number(rawId) : pageBorders.length,
          activeBorderColor: sceneColor(element.attributes.activebordercolor, ctx, 'page', 'activebordercolor', false, null),
          inactiveBorderColor: sceneColor(element.attributes.inactivebordercolor, ctx, 'page', 'inactivebordercolor', false, null),
        });
      } else if (element.name === 'files') {
        for (const file of element.children.filter(part => part.name === 'file')) {
          const index = Number(file.attributes.index), label = file.attributes.label?.trim();
          if (!Number.isSafeInteger(index) || index < 0 || !label) { ctx.invalid('files', 'file', file.attributes.index ?? '(missing)', 'entry skipped'); continue; }
          files.push({ id: index, label });
        }
      } else if (element.name === 'effect') layerNodes.push(element);
      else if (element.name === 'karaoke') scan(element, KNOWN_KARAOKE);
    }
  };
  scan(document, KNOWN_ROOT);
  const layers = layerNodes.map(node => {
    for (const element of node.children) {
      if (!KNOWN_EFFECT.has(element.name) && !/^sync\d+$/.test(element.name) && !/^text\d+$/.test(element.name) && !/^anim\d+$/.test(element.name)) ctx.unknownElement('effect', element.name);
    }
    const isText = node.children.some(element => TEXT_MARKERS.test(element.name));
    const animNodes = childrenWhere(node, name => /^anim\d+$/.test(name));
    const hasMilkdrop = animNodes.some(anim => /ChgMDPreset|ChgMDWave/.test(text(anim)));
    const common = {
      id: sceneNumber(text(child(node, 'id')), ctx, 'effect', 'id', true, 0),
      enabled: sceneFlag(text(child(node, 'enabled')), ctx, 'effect', 'enabled', true),
      inPractice: sceneFlag(text(child(node, 'inpractice')), ctx, 'effect', 'inpractice', false),
      locked: sceneFlag(text(child(node, 'locked')), ctx, 'effect', 'locked', false),
      offsetX: sceneNumber(text(child(node, 'offsetx')), ctx, 'effect', 'offsetx', true, 0),
      offsetY: sceneNumber(text(child(node, 'offsety')), ctx, 'effect', 'offsety', true, 0),
      offsetZ: sceneNumber(text(child(node, 'offsetz')), ctx, 'effect', 'offsetz', true, 0),
      tracks: collectTracks(animNodes, ctx),
    };
    if (isText) return { ...common, kind: 'text' as const, ...parseTextFields(node, ctx) };
    const declaredCount = text(child(node, 'nbanim'));
    if (declaredCount && /^\d+$/.test(declaredCount) && Number(declaredCount) !== animNodes.length) ctx.countMismatch('effect', 'nbanim', Number(declaredCount), animNodes.length);
    return {
      ...common,
      kind: hasMilkdrop ? 'milkdrop' as const : 'image' as const,
      color: sceneColor(text(child(node, 'color')), ctx, 'effect', 'color', false, null),
      imageColor: sceneColor(text(child(node, 'imagecolor')), ctx, 'effect', 'imagecolor', true, '#FFFFFFFF')!,
      alphaBlending: sceneEnum(text(child(node, 'alphablending')), BLEND_MODES, ctx, 'effect', 'alphablending', true, 'Opacity'),
      depth: sceneNumber(text(child(node, 'depth')), ctx, 'effect', 'depth', true, 0),
      mode: sceneEnum(text(child(node, 'mode')), RENDER_MODES, ctx, 'effect', 'mode', false, 'AudioOutput'),
      zoomScale: sceneNumber(text(child(node, 'zoomscale')), ctx, 'effect', 'zoomscale', true, 100),
      aspectRatio: sceneNumber(text(child(node, 'aspectratio')), ctx, 'effect', 'aspectratio', true, 1),
      filter: sceneColor(text(child(node, 'filter')), ctx, 'effect', 'filter', true, '#00000000')!,
      greyscale: sceneFlag(text(child(node, 'greyscale')), ctx, 'effect', 'greyscale', false),
      image: null,
    } satisfies KaraFunSceneImageLayer;
  });
  const karaoke = document.name === 'karaoke' ? document : child(document, 'karaoke');
  return {
    version: karaoke?.attributes.version?.trim() || null,
    producer: karaoke?.attributes.producer?.trim() || null,
    events, pageBorders, files, layers,
    diagnostics: ctx.diagnostics,
  };
}