import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ensureKaraFunLyricFont, karaFunLyricFace, karaFunLyricMetrics, verifyKaraFunLyricFontBytes } from '../../src/display/karafun-lyric-font';

test('lyric font verification rejects any byte set that is not the pinned cut', async () => {
  assert.equal(await verifyKaraFunLyricFontBytes(new Uint8Array([1, 2, 3])), false);
  assert.equal(await verifyKaraFunLyricFontBytes(new TextEncoder().encode('not a font')), false);
});

test('lyric font loader resolves without a face registry and keeps calibrated defaults', async () => {
  // Node has no FontFace or document: nothing can register, and the loader
  // must resolve (not hang or throw) leaving the calibrated defaults in place.
  await ensureKaraFunLyricFont();
  assert.equal(karaFunLyricFace(), 'old-sans-black');
  assert.equal(karaFunLyricMetrics().wordGapFactor, 1.12);
});
