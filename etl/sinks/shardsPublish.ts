/**
 * Upload v2 scope shards (<outDir>/v2/**) to Bunny Storage under poweroutage/v2/.
 *
 * Separate from bunnyPublish.ts so the existing upload list is untouched.
 * - skip-unchanged: sha256 per remote path in <outDir>/.state/bunny-shard-checksums.json.
 *   generated_at is ignored when comparing, so a shard whose data did not change is not
 *   re-uploaded just because the cycle timestamp moved.
 * - bounded concurrency (default 8).
 * - JSON is covered by the existing "json no cache" edge rule, so no CDN purge is done.
 * Best-effort: never throws.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const HOSTS: Record<string, string> = {
  de: 'storage.bunnycdn.com',
  uk: 'uk.storage.bunnycdn.com',
  ny: 'ny.storage.bunnycdn.com',
  la: 'la.storage.bunnycdn.com',
  sg: 'sg.storage.bunnycdn.com',
  se: 'se.storage.bunnycdn.com',
  br: 'br.storage.bunnycdn.com',
  jh: 'jh.storage.bunnycdn.com',
  syd: 'syd.storage.bunnycdn.com',
};

const REMOTE_PREFIX = 'poweroutage/v2';
const STATE_FILE = path.join('.state', 'bunny-shard-checksums.json');
const UPLOAD_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [500, 1500];
const REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_CONCURRENCY = 8;

export interface ShardPublishTestOverrides {
  storageBaseUrl?: string;
  retryDelaysMs?: number[];
  concurrency?: number;
}

export interface ShardPublishResult {
  files: number;
  uploaded: number;
  skipped: number;
  failed: number;
  uploadedBytes: number;
  totalBytes: number;
  durationMs: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function listJson(dir: string, base = dir): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listJson(abs, base)));
    else if (e.isFile() && e.name.endsWith('.json')) out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out.sort();
}

async function loadState(file: string): Promise<Record<string, string>> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

async function saveState(file: string, data: Record<string, string>): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmp, JSON.stringify(data), 'utf8');
  await rename(tmp, file);
}

/** Hash ignoring the generated_at value. */
export function contentHash(body: string): string {
  const normalized = body.replace(/"generated_at":"[^"]*"/, '"generated_at":""');
  return createHash('sha256').update(normalized).digest('hex').toUpperCase();
}

export async function publishShardsToBunny(
  outDir: string,
  overrides: ShardPublishTestOverrides = {}
): Promise<ShardPublishResult | null> {
  const zone = (process.env.BUNNY_STORAGE_ZONE || '').trim();
  const key = (process.env.BUNNY_STORAGE_API_KEY || '').trim();
  if (!zone || !key) {
    console.log('[shards-bunny] not configured, skipping');
    return null;
  }
  const region = (process.env.BUNNY_STORAGE_REGION || 'ny').trim().toLowerCase();
  const base = (overrides.storageBaseUrl || 'https://' + (HOSTS[region] || HOSTS.ny)).replace(/\/+$/, '');
  const delays = overrides.retryDelaysMs ?? RETRY_DELAYS_MS;
  const concurrency = Math.max(1, overrides.concurrency ?? DEFAULT_CONCURRENCY);
  const started = Date.now();

  const v2 = path.join(outDir, 'v2');
  const rels = await listJson(v2);
  const statePath = path.join(outDir, STATE_FILE);
  const state = await loadState(statePath);
  const result: ShardPublishResult = {
    files: rels.length,
    uploaded: 0,
    skipped: 0,
    failed: 0,
    uploadedBytes: 0,
    totalBytes: 0,
    durationMs: 0,
  };
  let dirty = false;

  let next = 0;
  async function worker() {
    while (next < rels.length) {
      const rel = rels[next++];
      const remotePath = REMOTE_PREFIX + '/' + rel;
      try {
        const body = await readFile(path.join(v2, rel), 'utf8');
        result.totalBytes += Buffer.byteLength(body, 'utf8');
        const hash = contentHash(body);
        if (state[remotePath] === hash) {
          result.skipped++;
          continue;
        }
        const checksum = createHash('sha256').update(body).digest('hex').toUpperCase();
        let ok = false;
        let detail = '';
        for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
          let retryable = false;
          try {
            const res = await fetch(base + '/' + zone + '/' + remotePath, {
              method: 'PUT',
              headers: { AccessKey: key, 'Content-Type': 'application/json; charset=utf-8', Checksum: checksum },
              body,
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
            if (res.ok) {
              ok = true;
              break;
            }
            detail = 'HTTP ' + res.status;
            retryable = res.status === 429 || res.status >= 500;
          } catch (err) {
            detail = err instanceof Error ? err.message : String(err);
            retryable = true;
          }
          if (!retryable || attempt === UPLOAD_ATTEMPTS) break;
          await sleep(delays[attempt - 1] ?? delays[delays.length - 1] ?? 500);
        }
        if (!ok) {
          result.failed++;
          console.error('[shards-bunny] upload failed ' + remotePath + ': ' + detail);
          continue;
        }
        state[remotePath] = hash;
        dirty = true;
        result.uploaded++;
        result.uploadedBytes += Buffer.byteLength(body, 'utf8');
      } catch (err) {
        result.failed++;
        console.error('[shards-bunny] error on ' + rel + ':', err instanceof Error ? err.message : err);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, rels.length)) }, worker));

  if (dirty) {
    try {
      await saveState(statePath, state);
    } catch (err) {
      console.error('[shards-bunny] could not write checksum cache:', err instanceof Error ? err.message : err);
    }
  }
  result.durationMs = Date.now() - started;
  console.log(
    '[shards-bunny] files=' + result.files + ' uploaded=' + result.uploaded + ' skipped=' + result.skipped +
      ' failed=' + result.failed + ' uploaded_bytes=' + result.uploadedBytes + ' total_bytes=' + result.totalBytes +
      ' duration_ms=' + result.durationMs
  );
  return result;
}
