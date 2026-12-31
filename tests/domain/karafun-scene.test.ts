import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KARAFUN_SCENE_MAX_DIAGNOSTICS, parseKaraFunScene } from '../../src/domain/karafun-scene';

const scene = (karaokeInside: string, effects = '', files = '<file index="0" label="bg.jpg"/>') =>
  `<root><karaoke version="1.0" producer="Recisio" duration="100">${karaokeInside}</karaoke><files>${files}</files>${effects}</root>`;
const textLayer = (fields: string) => `<effect><id>1</id><inpractice>0</inpractice><enabled>-1</enabled><locked>0</locked>${fields}</effect>`;
const hasCode = (diagnostics: { code: string }[], code: string) => diagnostics.some(item => item.code === code);

test('scene normalizes events, page borders, files and karaoke metadata', () => {
  const result = parseKaraFunScene(scene(
    '<event id="3"><start>00:00:05,000</start><bgcolor>FF00AA</bgcolor></event>' +
    '<event id="4"><start>00:00:06,000</start><bump/></event>' +
    '<page id="0" activebordercolor="#000000" inactivebordercolor="FFFFFF"/>' +
    '<page id="1" activebordercolor="#12345678"/>',
  ));
  assert.equal(result.version, '1.0');
  assert.equal(result.producer, 'Recisio');
  assert.deepEqual(result.events, [
    { id: 3, startSeconds: 5, bgcolor: '#FF00AAFF', bump: false },
    { id: 4, startSeconds: 6, bgcolor: null, bump: true },
  ]);
  assert.deepEqual(result.pageBorders, [
    { id: 0, activeBorderColor: '#000000FF', inactiveBorderColor: '#FFFFFFFF' },
    { id: 1, activeBorderColor: '#12345678', inactiveBorderColor: null },
  ]);
  assert.deepEqual(result.files, [{ id: 0, label: 'bg.jpg' }]);
  assert.deepEqual(result.diagnostics, []);
});

test('scene keeps authored alpha, defaults 6-digit hex to opaque and rejects invalid colors', () => {
  const result = parseKaraFunScene(scene('', textLayer(
    '<sync0>100</sync0><font>F.ttf*20</font>' +
    '<activecolor>#0000005F</activecolor><inactivecolor>EEAEBE</inactivecolor>' +
    '<framecolor>#AABBCCDD</framecolor><inactiveframecolor>zzz</inactiveframecolor>',
  )));
  const layer = result.layers[0];
  assert.equal(layer.kind, 'text');
  if (layer.kind !== 'text') return;
  assert.equal(layer.activeColor, '#0000005F');
  assert.equal(layer.inactiveColor, '#EEAEBEFF');
  assert.equal(layer.frameColor, '#AABBCCDD');
  assert.equal(layer.inactiveFrameColor, '#FFFFFFFF');
  assert.ok(hasCode(result.diagnostics, 'scene-invalid-value'));
});

test('scene flags visibly different inactive colors as anomalies', () => {
  // A differing, non-transparent inactive color has no rendering effect
  // (syllables only draw in their active colors) — the parser surfaces it.
  const result = parseKaraFunScene(scene('', textLayer(
    '<sync0>100</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>hi</text0>' +
    '<activecolor>FF0000</activecolor><inactivecolor>00FF00</inactivecolor>' +
    '<framecolor>FFFFFF</framecolor><inactiveframecolor>000000</inactiveframecolor>',
  )));
  const anomalies = result.diagnostics.filter(item => item.code === 'scene-inactive-color-anomaly');
  assert.equal(anomalies.length, 2);
  assert.ok(anomalies.some(item => item.detail.includes('inactivecolor')));
  assert.ok(anomalies.some(item => item.detail.includes('inactiveframecolor')));

  // Transparent or identical inactive colors are normal — no anomaly.
  const quiet = parseKaraFunScene(scene('', textLayer(
    '<sync0>100</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>hi</text0>' +
    '<activecolor>FF0000</activecolor><inactivecolor>FF000000</inactivecolor>' +
    '<framecolor>FFFFFF</framecolor><inactiveframecolor>FFFFFF</inactiveframecolor>',
  )));
  assert.equal(quiet.diagnostics.some(item => item.code === 'scene-inactive-color-anomaly'), false);
});

test('scene merges and sorts sync lists, assigns syllables in line order and marks timing-only tokens', () => {
  const result = parseKaraFunScene(scene('', textLayer(
    '<sync0>300,100</sync0><sync1>200</sync1><font>F.ttf*20</font>' +
    '<textcount>2</textcount><text0>Black/_</text0><text1>hole su/n/_</text1>',
  )));
  if (result.layers[0].kind !== 'text') throw new Error('expected text layer');
  const layer = result.layers[0];
  assert.deepEqual(layer.sync, [1, 2, 3]);
  // Spaces start a new word; "/" splits syllables inside one word ("su/n"),
  // so later fragments of a word — including its trailing "_" timing slot —
  // carry wordStart=false and lay out flush.
  assert.deepEqual(layer.lines, [
    { index: 0, syllables: [
      { text: 'Black', timingOnly: false, wordStart: true, startSeconds: 1 },
      { text: '', timingOnly: true, wordStart: false, startSeconds: 2 },
    ] },
    { index: 1, syllables: [
      { text: 'hole', timingOnly: false, wordStart: true, startSeconds: 3 },
      { text: 'su', timingOnly: false, wordStart: true, startSeconds: null },
      { text: 'n', timingOnly: false, wordStart: false, startSeconds: null },
      { text: '', timingOnly: true, wordStart: false, startSeconds: null },
    ] },
  ]);
  assert.ok(hasCode(result.diagnostics, 'scene-sync-short'));
});

test('scene logs unconsumed sync timestamps', () => {
  const result = parseKaraFunScene(scene('', textLayer(
    '<sync0>100,200,300</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>one</text0>',
  )));
  assert.ok(hasCode(result.diagnostics, 'scene-sync-unconsumed'));
});

test('scene parses anim bursts into per-property tracks with durations and easing', () => {
  const result = parseKaraFunScene(scene('', `<effect><id>51</id><enabled>-1</enabled>` +
    `<color>FFFFFF</color><imagecolor>#EEAEBE00</imagecolor><alphablending>Opacity</alphablending>` +
    `<depth>-3</depth><mode>AudioOutput</mode><zoomscale>100</zoomscale><aspectratio>1</aspectratio>` +
    `<filter>#FFFFFFFF</filter><greyscale>0</greyscale><nbanim>3</nbanim>` +
    `<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0>` +
    `<anim1>23600|ChgColImageColor:TargetColor=#EEAEBEFF,FadeTime=2.5</anim1>` +
    `<anim2>100|ChgFloatDepth:TargetFloat=-3,TransTime=2.36,TransType=Bend5</anim2></effect>`));
  const layer = result.layers[0];
  assert.equal(layer.kind, 'image');
  if (layer.kind !== 'image') return;
  assert.equal(layer.imageColor, '#EEAEBE00');
  assert.equal(layer.depth, -3);
  const byProperty = new Map(layer.tracks.map(track => [track.property, track.frames]));
  assert.deepEqual(byProperty.get('bgImage'), [{ atSeconds: 0, durationSeconds: 0, easing: 'Linear', target: { kind: 'image', image: 'bg.jpg', effect: 'NoTransition' } }]);
  assert.deepEqual(byProperty.get('imageColor'), [{ atSeconds: 236, durationSeconds: 2.5, easing: 'Linear', target: { kind: 'color', color: '#EEAEBEFF' } }]);
  assert.deepEqual(byProperty.get('depth'), [{ atSeconds: 1, durationSeconds: 2.36, easing: 'Bend5', target: { kind: 'float', value: -3 } }]);
});

test('scene detects MilkDrop layers from ChgMD commands in their anims', () => {
  const result = parseKaraFunScene(scene('', `<effect><id>53</id><enabled>-1</enabled><mode>AudioOutput</mode>` +
    `<nbanim>1</nbanim><anim0>0|ChgMDPreset:LibPreset=0 smoke.milk,TransitionTime=0,Reset=1</anim0></effect>`));
  const layer = result.layers[0];
  assert.equal(layer.kind, 'milkdrop');
  if (layer.kind !== 'milkdrop') return;
  assert.deepEqual(layer.tracks[0].frames[0].target, { kind: 'preset', preset: '0 smoke.milk', reset: true });
});

test('scene fills defaults for missing essential fields and logs each encounter', () => {
  const result = parseKaraFunScene(scene('', `<effect><id>1</id><font>F.ttf*20</font></effect>`));
  if (result.layers[0].kind !== 'text') throw new Error('expected text layer');
  const layer = result.layers[0];
  assert.equal(layer.enabled, true);
  assert.equal(layer.offsetX, 0); assert.equal(layer.offsetY, 0); assert.equal(layer.offsetZ, 0);
  assert.equal(layer.activeColor, '#FFFFFFFF');
  assert.equal(layer.frameType, 'FrameThin');
  assert.equal(layer.alignment, 'Center');
  assert.deepEqual(layer.trajectory, { name: 'Still', params: [1, 1, 1, 1] });
  assert.deepEqual(layer.selTextEffect, { name: 'Still', params: [1, 1, 1, 1] });
  assert.equal(layer.isFade, true);
  assert.equal(layer.aspectRatio, 1);
  assert.equal(layer.rightToLeft, false);
  assert.ok(result.diagnostics.filter(item => item.code === 'scene-defaulted').length >= 8);
});

test('scene ignores and logs unrecognized elements, commands and enum values', () => {
  const result = parseKaraFunScene(scene('<mystery/>', textLayer(
    '<sync0>100</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>hi</text0>' +
    '<mysterychild>?</mysterychild>' +
    '<trajectory>Bogus*1*1*1*1</trajectory>' +
    '<alignment>Diagonal</alignment>',
  ) + `<effect><id>51</id><enabled>-1</enabled><alphablending>Translucent</alphablending><nbanim>1</nbanim>` +
    `<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=Slide,TransitionTime=0,TransType=Warp|ChgFoo:Bar=1</anim0></effect>`));
  assert.ok(hasCode(result.diagnostics, 'scene-unknown-element'));
  assert.ok(hasCode(result.diagnostics, 'scene-unknown-command'));
  const enums = result.diagnostics.filter(item => item.code === 'scene-unknown-enum');
  assert.ok(enums.length >= 4);
  if (result.layers[0].kind !== 'text') throw new Error('expected text layer');
  assert.equal(result.layers[0].trajectory.name, 'Bogus');
  assert.equal(result.layers[0].alignment, 'Center');
  const image = result.layers[1];
  if (image.kind !== 'image') throw new Error('expected image layer');
  assert.equal(image.alphaBlending, 'Opacity');
  assert.equal(image.tracks[0].frames[0].easing, 'Linear');
  assert.equal(image.tracks[0].frames[0].target.kind === 'image' ? image.tracks[0].frames[0].target.effect : '', 'NoTransition');
});

test('scene skips malformed anim bursts without dropping the rest', () => {
  const result = parseKaraFunScene(scene('', `<effect><id>51</id><enabled>-1</enabled><alphablending>Opacity</alphablending>` +
    `<nbanim>3</nbanim><anim0>no-separator</anim0><anim1>abc|ChgBgImg:LibImage=x</anim1>` +
    `<anim2>50|ChgFloatDepth:TargetFloat=2,TransTime=1</anim2></effect>`));
  assert.equal(result.diagnostics.filter(item => item.code === 'scene-malformed-burst').length, 2);
  const image = result.layers[0];
  if (image.kind !== 'image') throw new Error('expected image layer');
  assert.equal(image.tracks.length, 1);
  assert.equal(image.tracks[0].property, 'depth');
});

test('scene reports count mismatches between declared and actual children', () => {
  const text = parseKaraFunScene(scene('', textLayer('<sync0>100</sync0><font>F.ttf*20</font><textcount>3</textcount><text0>hi</text0>')));
  assert.ok(hasCode(text.diagnostics, 'scene-count-mismatch'));
  const image = parseKaraFunScene(scene('', `<effect><id>51</id><enabled>-1</enabled><alphablending>Opacity</alphablending><nbanim>5</nbanim><anim0>0|ChgFloatDepth:TargetFloat=1,TransTime=0</anim0></effect>`));
  assert.ok(hasCode(image.diagnostics, 'scene-count-mismatch'));
});

test('scene keeps events with unparsable times at zero and logs the cue', () => {
  const result = parseKaraFunScene(scene('<event id="9"><start>nope</start><bgcolor>FF0000</bgcolor></event>'));
  assert.ok(hasCode(result.diagnostics, 'scene-invalid-cue'));
  assert.deepEqual(result.events, [{ id: 9, startSeconds: 0, bgcolor: '#FF0000FF', bump: false }]);
});

test('scene still throws on malformed XML and limit breaches so the caller can fall back', () => {
  assert.throws(() => parseKaraFunScene('<root><karaoke>'), { code: 'invalid-timing' });
  const xml = scene('', textLayer('<sync0>100</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>hi</text0>'));
  assert.throws(() => parseKaraFunScene(xml, { xmlBytes: 10 }), { code: 'timing-limit' });
  assert.throws(() => parseKaraFunScene(xml, { nodes: 3 }), { code: 'timing-limit' });
});

test('scene bounds diagnostics and marks truncation', () => {
  const burst = Array.from({ length: KARAFUN_SCENE_MAX_DIAGNOSTICS + 100 }, (_, index) => `ChgUnknown${index}:X=1`).join('|');
  const result = parseKaraFunScene(scene('', `<effect><id>51</id><enabled>-1</enabled><alphablending>Opacity</alphablending><nbanim>1</nbanim><anim0>0|${burst}</anim0></effect>`));
  assert.equal(result.diagnostics.length, KARAFUN_SCENE_MAX_DIAGNOSTICS + 1);
  assert.equal(result.diagnostics.at(-1)?.code, 'scene-diagnostics-truncated');
});