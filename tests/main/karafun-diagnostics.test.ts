import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KaraFunDiagnosticBundles, type KaraFunDiagnosticRecord } from '../../src/main/karafun-diagnostics';

function record(overrides: Partial<KaraFunDiagnosticRecord> = {}): KaraFunDiagnosticRecord {
  return {
    title: 'Synthetic title', artist: 'Synthetic artist', catalogNumber: 'KV-6229',
    songId: '6229', catalog: 'catalog', generation: null,
    fingerprint: 'd'.repeat(64), xml: '<kit><text/></kit>',
    diagnostics: [{ code: 'scene-unknown-command', element: 'text', detail: 'unknown command' }],
    ...overrides,
  };
}
function temporary(t: { after(callback: () => void): void }): string {
  const directory = mkdtempSync(join(tmpdir(), 'karafun-bundles-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
/** Polls a filesystem condition; a missing directory or partially written file simply keeps waiting. */
async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    try { if (check()) return; } catch { /* The directory may not exist yet. */ }
    await turn();
  }
  assert.ok(check(), 'the expected bundle state did not occur');
}
/** Resolves once the named bundle exists with complete, parseable JSON content. */
async function readBundle(directory: string, name: string): Promise<Record<string, unknown>> {
  let bundle: Record<string, unknown> | undefined;
  await until(() => {
    try { bundle = JSON.parse(readFileSync(join(directory, name), 'utf8')) as Record<string, unknown>; return true; }
    catch { return false; }
  });
  return bundle!;
}
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 100));
const NAME = `catalog-6229-${'d'.repeat(16)}.json`;

test('a bundle preserves the raw XML and show metadata under a recording-named JSON file', async t => {
  const directory = temporary(t);
  new KaraFunDiagnosticBundles(() => directory).record(record());
  const bundle = await readBundle(directory, NAME);
  assert.equal(bundle.title, 'Synthetic title'); assert.equal(bundle.artist, 'Synthetic artist');
  assert.equal(bundle.catalogNumber, 'KV-6229');
  assert.equal(bundle.songId, '6229'); assert.equal(bundle.catalog, 'catalog');
  assert.equal(bundle.generation, null); assert.equal(bundle.fingerprint, 'd'.repeat(64));
  assert.equal(bundle.xml, '<kit><text/></kit>');
  assert.deepEqual(bundle.diagnostics, [{ code: 'scene-unknown-command', element: 'text', detail: 'unknown command' }]);
  assert.equal(typeof bundle.writtenAt, 'string');
});
test('the same recording is preserved once even when preparation repeats', async t => {
  const directory = temporary(t);
  const bundles = new KaraFunDiagnosticBundles(() => directory);
  bundles.record(record());
  await until(() => readdirSync(directory).includes(NAME));
  bundles.record(record({ title: 'Retitled copy' }));
  await settle();
  assert.deepEqual(readdirSync(directory), [NAME], 'identical content must not pile up duplicate bundles');
});
test('a clean parse writes nothing at all', async t => {
  const directory = temporary(t);
  new KaraFunDiagnosticBundles(() => directory).record(record({ diagnostics: [] }));
  await settle();
  assert.deepEqual(readdirSync(directory), []);
});
test('bundle storage failures never escape to the caller', () => {
  let attempts = 0;
  const bundles = new KaraFunDiagnosticBundles(() => { attempts++; throw new Error('disk unavailable'); });
  assert.doesNotThrow(() => bundles.record(record()));
  assert.equal(attempts, 1);
});
test('a missing directory is created before the bundle is written', async t => {
  const directory = temporary(t);
  const nested = join(directory, 'nested', 'karafun-diagnostics');
  new KaraFunDiagnosticBundles(() => nested).record(record());
  await until(() => readdirSync(nested).includes(NAME));
});
test('oversized XML and runaway diagnostic lists are truncated inside the bundle', async t => {
  const directory = temporary(t);
  const bundles = new KaraFunDiagnosticBundles(() => directory, { maxXmlBytes: 64, maxDiagnostics: 2 });
  bundles.record(record({ xml: 'x'.repeat(200), diagnostics: Array.from({ length: 10 }, (_, index) => ({ code: 'scene-unknown-command' as const, element: `el${index}`, detail: `detail ${index}` })) }));
  const bundle = await readBundle(directory, NAME);
  assert.ok((bundle.xml as string).length < 200); assert.match(bundle.xml as string, /truncated by KaraBooth/);
  assert.equal((bundle.diagnostics as unknown[]).length, 2);
});
