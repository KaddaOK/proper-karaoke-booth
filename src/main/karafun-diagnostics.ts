import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { KaraFunSceneDiagnostic } from '../domain/karafun-scene';

/** Inspection record: raw kit XML plus show metadata and parser diagnostics.
 * Titles/artists come from the show model — the kit container carries none.
 * No provider URLs, account scopes or local paths are ever included. */
export type KaraFunDiagnosticRecord = {
  title: string;
  artist: string;
  catalogNumber: string | null;
  songId: string;
  catalog: string;
  generation: string | null;
  fingerprint: string;
  xml: string;
  diagnostics: KaraFunSceneDiagnostic[];
};

const MAX_BUNDLES = 20;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_DIAGNOSTICS = 500;
const NAME_PATTERN = /^[a-z0-9-]{1,160}\.json$/;

/** Writes scene-diagnostic inspection bundles into userData when the lenient
 * parser reports anomalies. Once per unique recording, bounded in size and
 * count, and every failure is swallowed so diagnostics never interrupt a show. */
export class KaraFunDiagnosticBundles {
  private readonly seen = new Set<string>();

  constructor(private readonly directory: string | (() => string), private readonly limits: { maxBundles?: number; maxXmlBytes?: number; maxDiagnostics?: number } = {}) {}

  /** Fire-and-forget: never throws, never blocks the caller. A clean parse (no diagnostics) writes nothing. */
  record(value: KaraFunDiagnosticRecord): void {
    if (value.diagnostics.length === 0) return;
    try { void this.write(value).catch(() => { /* Diagnostics must never interrupt a show. */ }); } catch { /* Never interrupt a show. */ }
  }

  private async write(value: KaraFunDiagnosticRecord): Promise<void> {
    const name = `${value.catalog}-${value.songId}-${value.fingerprint.slice(0, 16)}.json`;
    if (!NAME_PATTERN.test(name)) return;
    if (this.seen.has(name)) return;
    const directory = typeof this.directory === 'function' ? this.directory() : this.directory;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = join(directory, name);
    // Once per recording: an existing bundle for identical content is never rewritten.
    const existing = await stat(target).catch(() => null);
    if (existing) return;
    this.seen.add(name);
    const maxXml = Math.min(this.limits.maxXmlBytes ?? MAX_XML_BYTES, MAX_XML_BYTES);
    const xml = value.xml.length > maxXml ? `${value.xml.slice(0, maxXml)}\n<!-- truncated by KaraBooth -->` : value.xml;
    const maxDiagnostics = Math.min(this.limits.maxDiagnostics ?? MAX_DIAGNOSTICS, MAX_DIAGNOSTICS);
    const bundle = {
      writtenAt: new Date().toISOString(),
      title: value.title,
      artist: value.artist,
      catalogNumber: value.catalogNumber,
      songId: value.songId,
      catalog: value.catalog,
      generation: value.generation,
      fingerprint: value.fingerprint,
      diagnostics: value.diagnostics.slice(0, maxDiagnostics),
      xml,
    };
    await writeFile(target, JSON.stringify(bundle, null, 2), { mode: 0o600 });
    await this.prune(directory);
  }

  private async prune(directory: string): Promise<void> {
    const max = Math.min(this.limits.maxBundles ?? MAX_BUNDLES, MAX_BUNDLES);
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    const bundles: { name: string; mtimeMs: number }[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const info = await stat(join(directory, entry.name)).catch(() => null);
      if (info) bundles.push({ name: entry.name, mtimeMs: info.mtimeMs });
    }
    if (bundles.length <= max) return;
    bundles.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const bundle of bundles.slice(0, bundles.length - max)) await unlink(join(directory, bundle.name)).catch(() => { /* Best effort. */ });
  }
}