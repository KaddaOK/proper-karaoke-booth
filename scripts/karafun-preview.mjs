// Builds the standalone KaraFun full-fidelity preview harness into
// release/karafun-preview/ (gitignored). Open release/karafun-preview/index.html
// in a browser to scrub the synthetic scenes or load a local kit file for
// by-eye comparison. No kit bytes leave the machine and nothing is committed.
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const outDir = 'release/karafun-preview';
await mkdir(outDir, { recursive: true });
await build({
  entryPoints: ['src/display/karafun-preview.ts'],
  outfile: `${outDir}/karafun-preview.js`,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
});
await copyFile('src/display/karafun-preview.html', `${outDir}/index.html`);
console.log(`Preview built. Open ${resolve(outDir, 'index.html')} in a browser.`);