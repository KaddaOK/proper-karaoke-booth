import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseKaraFunScene } from '../../src/domain/karafun-scene';
import { evaluateKaraFunScene, karaFunTextScale, type KaraFunDrawItem } from '../../src/domain/karafun-evaluator';

const kit = (karaokeInside: string, effectFields: string) =>
  `<root><karaoke version="1.0" producer="Recisio" duration="100">${karaokeInside}</karaoke>` +
  `<files><file index="0" label="bg.jpg"/></files>` +
  `<effect><id>1</id><inpractice>0</inpractice><enabled>-1</enabled><locked>0</locked>${effectFields}</effect></root>`;

const textKit = (karaokeInside: string, fields: string) => parseKaraFunScene(kit(karaokeInside, fields));

const syllables = (items: KaraFunDrawItem[]) => items.filter(item => item.kind === 'syllable');

test('evaluator shows a syllable only from its sync timestamp, in its active colors', () => {
  // sync 0s, 1s, 5s for "do re mi"; line end = 5s.
  const scene = textKit('',
    '<sync0>0,100,500</sync0><font>F.ttf*20</font>' +
    '<activecolor>FF0000</activecolor><inactivecolor>00FF0000</inactivecolor>' +
    '<framecolor>FFFFFF</framecolor><inactiveframecolor>00000000</inactiveframecolor>' +
    '<textcount>3</textcount><text0>do re mi</text0>');

  const before = syllables(evaluateKaraFunScene(scene, 0.5));
  assert.deepEqual(before.map(item => item.text), ['do']);
  assert.equal(before[0].fill, '#FF0000FF');
  assert.equal(before[0].outline, '#FFFFFFFF');

  // After the second syllable appears, the first is still live (line end 5s).
  const middle = syllables(evaluateKaraFunScene(scene, 1.5));
  assert.deepEqual(middle.map(item => item.text), ['do', 're']);

  // Each syllable expires at the line end (5s); the last one holds 3s past
  // its own start (8s), then the line resolves.
  assert.deepEqual(syllables(evaluateKaraFunScene(scene, 5.5)).map(item => item.text), ['mi']);
  assert.equal(syllables(evaluateKaraFunScene(scene, 7.9)).length, 1);
  assert.equal(syllables(evaluateKaraFunScene(scene, 8.1)).length, 0);
});

test('evaluator gives a single-syllable line the minimum lifetime before resolving', () => {
  const scene = textKit('',
    '<sync0>200</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>solo</text0>');
  assert.equal(syllables(evaluateKaraFunScene(scene, 1.9)).length, 0);
  assert.equal(syllables(evaluateKaraFunScene(scene, 2.5)).length, 1);
  assert.equal(syllables(evaluateKaraFunScene(scene, 4.9)).length, 1);
  assert.equal(syllables(evaluateKaraFunScene(scene, 5.1)).length, 0); // 2s + 3s minimum
});

test('evaluator reports the image tint track as an RGBA tint whose alpha reveals the layer', () => {
  const scene = parseKaraFunScene(kit('',
    '<color>FFFFFF</color><imagecolor>#EEAEBE00</imagecolor><alphablending>Opacity</alphablending>' +
    '<depth>0</depth><mode>AudioOutput</mode><zoomscale>100</zoomscale><aspectratio>1</aspectratio>' +
    '<filter>#00000000</filter><greyscale>0</greyscale><nbanim>1</nbanim>' +
    '<anim0>0|ChgBgImg:LibImage=bg.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear' +
    '|ChgColImageColor:TargetColor=#EEAEBEFF,FadeTime=2</anim0>'));
  const images = (items: KaraFunDrawItem[]) => items.filter(item => item.kind === 'image');
  const start = images(evaluateKaraFunScene(scene, 0));
  assert.equal(start[0].tint, '#eeaebe00');
  assert.equal(start[0].alpha, 0);
  const mid = images(evaluateKaraFunScene(scene, 1));
  assert.equal(mid[0].tint, '#eeaebe80');
  assert.ok(Math.abs(mid[0].alpha - 128 / 255) < 1e-9);
  const end = images(evaluateKaraFunScene(scene, 2));
  assert.equal(end[0].tint, '#eeaebeff');
  assert.equal(end[0].alpha, 1);
});

test('evaluator ignores milkdrop layers entirely, including their ChgColFilter grade', () => {
  // The filter commands on a MilkDrop layer grade the preset visualizer, which
  // is out of scope; applying them as a scene-wide tint is wrong, so the whole
  // layer contributes nothing. The event background still draws.
  const scene = parseKaraFunScene(kit(
    '<event id="1"><start>00:00:00,000</start><bgcolor>101010</bgcolor></event>',
    '<color>FFFFFF</color><imagecolor>#FFFFFFFF</imagecolor><alphablending>Opacity</alphablending>' +
    '<depth>0</depth><mode>AudioOutput</mode><zoomscale>100</zoomscale><aspectratio>1</aspectratio>' +
    '<filter>#00000000</filter><greyscale>0</greyscale><nbanim>1</nbanim>' +
    '<anim0>0|ChgMDPreset:Preset=p.milk|ChgColFilter:TargetColor=#00FF0080,FadeTime=2</anim0>'));
  const items = evaluateKaraFunScene(scene, 1);
  assert.equal(items.some(item => item.kind === 'filter'), false);
  assert.equal(items.some(item => item.kind === 'image'), false);
  assert.ok(items.some(item => item.kind === 'background'));
});

test('evaluator keeps the ChgColFilter grade on image layers', () => {
  const scene = parseKaraFunScene(kit('',
    '<color>FFFFFF</color><imagecolor>#FFFFFFFF</imagecolor><alphablending>Opacity</alphablending>' +
    '<depth>0</depth><mode>AudioOutput</mode><zoomscale>100</zoomscale><aspectratio>1</aspectratio>' +
    '<filter>#00000000</filter><greyscale>0</greyscale><nbanim>1</nbanim>' +
    '<anim0>0|ChgColFilter:TargetColor=#00FF0080,FadeTime=2</anim0>'));
  const filter = evaluateKaraFunScene(scene, 1).find(item => item.kind === 'filter');
  assert.ok(filter && filter.kind === 'filter');
});

test('evaluator keeps syllables live through timing-only tokens that extend the line', () => {
  // "hold" at 0s, timing-only "_" at 4s: the line stays live through 4s even
  // though the 3s minimum alone would end "hold" at 3s.
  const scene = textKit('',
    '<sync0>0,400</sync0><font>F.ttf*20</font><textcount>2</textcount><text0>hold/_</text0>');
  assert.equal(syllables(evaluateKaraFunScene(scene, 3.5)).length, 1);
  assert.equal(syllables(evaluateKaraFunScene(scene, 4.1)).length, 0);
});

test('evaluator never draws inactive colors', () => {
  // A visibly different inactive color pair is an anomaly the parser flags,
  // but the evaluator must still render only the active pair.
  const scene = textKit('',
    '<sync0>100</sync0><font>F.ttf*20</font>' +
    '<activecolor>FF0000</activecolor><inactivecolor>00FF00</inactivecolor>' +
    '<framecolor>FFFFFF</framecolor><inactiveframecolor>000000</inactiveframecolor>' +
    '<textcount>1</textcount><text0>hi</text0>');
  assert.ok(scene.diagnostics.some(item => item.code === 'scene-inactive-color-anomaly'));
  const items = syllables(evaluateKaraFunScene(scene, 1.5));
  assert.equal(items.length, 1);
  assert.equal(items[0].fill, '#FF0000FF');
  assert.equal(items[0].outline, '#FFFFFFFF');
});

test('evaluator draws the event background and a decaying bump flash', () => {
  const scene = textKit('<event id="1"><start>00:00:00,000</start><bgcolor>101010</bgcolor><bump/></event>',
    '<sync0>1000</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>late</text0>');
  const items = evaluateKaraFunScene(scene, 0.1);
  const background = items.find(item => item.kind === 'background');
  assert.ok(background && background.kind === 'background');
  assert.equal(background.color, '#101010FF');
  const flash = items.find(item => item.kind === 'flash');
  assert.ok(flash && flash.kind === 'flash');
  assert.ok(flash.intensity > 0 && flash.intensity < 1);
  // The pulse is tinted with the scene's current background color, not white.
  assert.equal(flash.color, '#101010FF');
  // Flash decays out within BUMP_FLASH_SECONDS (0.25s).
  assert.equal(evaluateKaraFunScene(scene, 0.5).some(item => item.kind === 'flash'), false);
});

test('evaluator keeps the background through bump-only events', () => {
  // A bgcolor event sets the persistent base; a later bump-only cue is a
  // transient flash and must not reset the base color to neutral.
  const scene = textKit(
    '<event id="1"><start>00:00:00,000</start><bgcolor>101010</bgcolor></event>' +
    '<event id="2"><start>00:00:02,000</start><bump/></event>' +
    '<event id="3"><start>00:00:04,000</start><bump/></event>',
    '<sync0>5000</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>late</text0>');
  const at = (position: number) => evaluateKaraFunScene(scene, position);
  const backgroundColor = (position: number) => {
    const item = at(position).find(entry => entry.kind === 'background');
    return item && item.kind === 'background' ? item.color : null;
  };
  assert.equal(backgroundColor(0.1), '#101010FF');
  // Inside the bump window: flash present, base color still drawn.
  const flash = at(2.1).find(item => item.kind === 'flash');
  assert.ok(flash && flash.kind === 'flash' && flash.intensity > 0);
  assert.equal(backgroundColor(2.1), '#101010FF');
  // After the flash decays the base color remains.
  assert.equal(at(2.5).some(item => item.kind === 'flash'), false);
  assert.equal(backgroundColor(4.2), '#101010FF');
});

test('evaluator under reduced motion keeps background and lyric text only', () => {
  const scene = parseKaraFunScene(
    '<root><karaoke version="1.0" producer="Recisio" duration="100">' +
    '<event id="1"><start>00:00:00,000</start><bump/></event>' +
    '<event id="2"><start>00:00:02,000</start><bgcolor>#204060</bgcolor></event>' +
    '</karaoke><files><file index="0" label="bg.jpg"/></files>' +
    '<effect><id>1</id><enabled>-1</enabled>' +
    '<sync0>5</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>hi</text0></effect>' +
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>0|ChgBgImg:LibImage=0,Effect=MoveLeft,TransitionTime=2</anim0></effect></root>');
  // Sampled inside the flash window (0.4s) with the syllable already on screen.
  const items = evaluateKaraFunScene(scene, 0.1, { reducedMotion: true });
  assert.equal(items.some(item => item.kind === 'flash'), false);
  assert.equal(items.some(item => item.kind === 'image'), false);
  assert.deepEqual(syllables(items).map(item => item.text), ['hi']);
  // The same samples without the preference keep the flash and the image.
  const normal = evaluateKaraFunScene(scene, 0.1);
  assert.equal(normal.some(item => item.kind === 'flash'), true);
  assert.equal(normal.some(item => item.kind === 'image'), true);
});

test('evaluator pairs a backdrop push with the outgoing image until it settles', () => {
  // One burst shows the outgoing image with no transition and immediately
  // starts a long push with the incoming image; mid-push both travel together.
  const scene = parseKaraFunScene(
    '<root><karaoke version="1.0" producer="Recisio" duration="100"/>' +
    '<files><file index="0" label="bg.jpg"/></files>' +
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>1|ChgBgImg:LibImage=0,Effect=NoTransition,TransitionTime=0,TransType=Linear' +
    '|ChgBgImg:LibImage=h2.jpg,Effect=MoveLeft,TransitionTime=34.68,TransType=Linear</anim0>' +
    '</effect></root>');
  const image = (position: number) => {
    const item = evaluateKaraFunScene(scene, position).find(entry => entry.kind === 'image');
    return item && item.kind === 'image' ? item : null;
  };
  const mid = image(10);
  assert.ok(mid);
  assert.equal(mid.image, 'h2.jpg');
  assert.equal(mid.from, 'bg.jpg');
  assert.ok(mid.enter && mid.enter.effect === 'MoveLeft');
  assert.ok(mid.enter.progress > 0 && mid.enter.progress < 1);
  // Once the push settles there is no outgoing image left to draw.
  const settled = image(40);
  assert.ok(settled);
  assert.equal(settled.image, 'h2.jpg');
  assert.equal(settled.from, null);
});

test('evaluator suppresses layers listed in hiddenLayers', () => {
  const withImage = parseKaraFunScene(
    '<root><karaoke version="1.0" producer="Recisio" duration="100">' +
    '<event id="1"><start>00:00:00,000</start><bgcolor>101010</bgcolor></event>' +
    '</karaoke><files><file index="0" label="bg.jpg"/></files>' +
    '<effect><id>51</id><enabled>-1</enabled>' +
    '<anim0>0|ChgBgImg:LibImage=0,Effect=NoTransition,TransitionTime=0,TransType=Linear</anim0></effect>' +
    '<effect><id>1</id><enabled>-1</enabled>' +
    '<sync0>50</sync0><font>F.ttf*20</font><textcount>1</textcount><text0>hi</text0></effect></root>');
  assert.equal(evaluateKaraFunScene(withImage, 1).some(item => item.kind === 'image'), true);
  const items = evaluateKaraFunScene(withImage, 1, { hiddenLayers: new Set([0]) });
  assert.equal(items.some(item => item.kind === 'image'), false);
  assert.equal(syllables(items).length, 1);
});

test('evaluator lays out split syllables flush inside a word and gaps between words', () => {
  const scene = textKit('',
    '<sync0>0,100,200</sync0><font>F.ttf*20</font><textcount>3</textcount><text0>se/ven six</text0>');
  const at = syllables(evaluateKaraFunScene(scene, 2.5));
  assert.deepEqual(at.map(item => item.text), ['se', 'ven', 'six']);
  const [se, ven, six] = at.map(item => item.transform.x);
  // Font 20 → average char width 11 and a 6-unit word gap, scaled by the
  // backing-text camera law (offsetz 0 → the magnification itself): "ven"
  // sits flush after "se" (two chars), while "six" earns the between-word gap.
  const scale = karaFunTextScale(0);
  assert.ok(Math.abs(ven - se - 2 * 11 * scale) < 1e-9);
  assert.ok(Math.abs(six - ven - (3 * 11 + 6) * scale) < 1e-9);
});

test('evaluator drives PlainBottomToTop from the recovered 100 Hz frame index', () => {
  const scene = textKit('',
    '<sync0>0</sync0><font>F.ttf*20</font>' +
    '<trajectory>PlainBottomToTop*1*1*4.756828*1</trajectory>' +
    '<textcount>1</textcount><text0>five</text0>');
  const y = (position: number) => syllables(evaluateKaraFunScene(scene, position))[0].transform.y;
  // Frame base 500 lands on the ramp's zero crossing, so the syllable starts at
  // its anchor; each further frame index moves the (500−x)/30 ramp down, and
  // the index advances at the recovered 100 Hz.
  const y0 = y(0);
  const y1 = y(1);
  const y2 = y(2);
  assert.ok(Math.abs(y0 - 240) < 1e-6, 'starts at the anchor');
  assert.ok(y1 < y0 && y2 < y1, 'and rises as the frame index advances');
  // Each frame index moves the (500−x)/30 ramp down at the recovered 100 Hz,
  // and the camera basis magnifies the record's offset onto the screen: the
  // captures measure ~151 scene-units/s for this exact parameter set.
  assert.ok(Math.abs((y0 - y1) - 9.5 * (100 / 30) * 4.756828) < 0.01, 'at 100 frames per second, camera-magnified');
});

test('evaluator carries the text layer offsetz separately from trajectory depth', () => {
  const scene = textKit('',
    '<sync0>0</sync0><font>F.ttf*20</font><offsetz>30</offsetz><textcount>1</textcount><text0>five</text0>');
  // With a Still trajectory and no seltexteffect there is no trajectory/effect
  // depth; the layer's offsetz rides on its own field so the painter can scale
  // glyphs through the backing-text camera law without moving the anchor.
  const item = syllables(evaluateKaraFunScene(scene, 1))[0];
  assert.equal(item.depth, 0);
  assert.equal(item.layerDepth, 30);
});

test('evaluator is pure and never throws on an empty scene or odd positions', () => {
  const scene = parseKaraFunScene('<root><karaoke version="1.0" producer="Recisio" duration="100"/></root>');
  assert.deepEqual(evaluateKaraFunScene(scene, 0), []);
  assert.deepEqual(evaluateKaraFunScene(scene, -5), []);
  assert.deepEqual(evaluateKaraFunScene(scene, Number.NaN), []);
});