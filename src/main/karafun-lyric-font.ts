// Host-side supply of the third-party lyric face. The display renderer cannot
// fetch the publisher CDN directly (its page origin is sandboxed), so main
// downloads the pinned woff cut, verifies its hash, caches it under the user
// profile and hands the bytes to the display over a narrow IPC channel. A
// mismatched or failed download rejects; the display then falls back to its
// bundled openly licensed face.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OLD_SANS_BLACK_CACHE_NAME, OLD_SANS_BLACK_SHA256, OLD_SANS_BLACK_URL } from '../domain/karafun-font-source';

export function karaFunLyricFontSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function loadKaraFunLyricFontBytes(cacheDir: string): Promise<Uint8Array> {
  const cacheFile = join(cacheDir, OLD_SANS_BLACK_CACHE_NAME);
  const cached = await readFile(cacheFile).catch(() => null);
  if (cached && karaFunLyricFontSha256(cached) === OLD_SANS_BLACK_SHA256) return cached;
  const response = await fetch(OLD_SANS_BLACK_URL, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`lyric font download failed: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Verify before caching so a swapped or truncated download is never trusted.
  if (karaFunLyricFontSha256(bytes) !== OLD_SANS_BLACK_SHA256) throw new Error('lyric font hash mismatch');
  await mkdir(cacheDir, { recursive: true });
  const tempFile = `${cacheFile}.${process.pid}.tmp`;
  await writeFile(tempFile, bytes);
  await rename(tempFile, cacheFile);
  return bytes;
}
