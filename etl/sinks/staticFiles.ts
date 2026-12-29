import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

/** Rarely rebuilt files: uploaded and purged only when their content changes. */
export const STATIC_FILES: ReadonlySet<string> = new Set(['areas-boundaries.pmtiles']);

export interface FileFingerprint {
  size: number;
  mtimeMs: number;
  ino: number;
}

export interface StaticManifest extends FileFingerprint {
  version: 1;
  sha256: string;
  built_at: string;
}

export function manifestPath(file: string): string {
  return file + '.manifest.json';
}

export async function statOrNull(file: string) {
  try {
    return await stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export function fingerprint(s: { size: number; mtimeMs: number; ino: number }): FileFingerprint {
  return { size: s.size, mtimeMs: s.mtimeMs, ino: s.ino };
}

export function sameFingerprint(a: FileFingerprint | null | undefined, b: FileFingerprint | null | undefined): boolean {
  return Boolean(a && b && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino);
}

export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp.' + process.pid + '.' + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export async function readManifest(file: string): Promise<StaticManifest | null> {
  try {
    const m = JSON.parse(await readFile(manifestPath(file), 'utf8')) as StaticManifest;
    if (
      m && m.version === 1 && typeof m.sha256 === 'string' && /^[A-F0-9]{64}$/.test(m.sha256) &&
      typeof m.size === 'number' && typeof m.mtimeMs === 'number' && typeof m.ino === 'number'
    ) return m;
  } catch {
    // Missing or invalid manifest: the publisher falls back to streaming the file when needed.
  }
  return null;
}

export async function matchingManifest(file: string, fp: FileFingerprint): Promise<StaticManifest | null> {
  const m = await readManifest(file);
  return m && sameFingerprint(m, fp) ? m : null;
}

/** Called at build time, while the archive is already in memory. */
export async function writeStaticManifest(file: string, data: Buffer, builtAt: string): Promise<void> {
  const s = await stat(file);
  const manifest: StaticManifest = {
    version: 1,
    ...fingerprint(s),
    sha256: createHash('sha256').update(data).digest('hex').toUpperCase(),
    built_at: builtAt,
  };
  await writeJsonAtomic(manifestPath(file), manifest);
}

export async function copyStaticManifest(manifest: StaticManifest | null, file: string): Promise<void> {
  if (!manifest) {
    await rm(manifestPath(file), { force: true });
    return;
  }
  const s = await stat(file);
  if (s.size !== manifest.size) {
    await rm(manifestPath(file), { force: true });
    return;
  }
  await writeJsonAtomic(manifestPath(file), { ...manifest, ...fingerprint(s) });
}

export async function hashFileStream(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex').toUpperCase();
}
