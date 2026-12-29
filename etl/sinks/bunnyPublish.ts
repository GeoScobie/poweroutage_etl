import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import {
  STATIC_FILES, fingerprint, sameFingerprint, matchingManifest, hashFileStream, writeJsonAtomic,
  type FileFingerprint,
} from './staticFiles.ts';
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

const PREFIX = 'poweroutage';

const CONTENT_TYPE: Record<string, string> = {
  'outages-latest.json': 'application/json; charset=utf-8',
  'outages-latest.geojson': 'application/geo+json; charset=utf-8',
  'outages-latest.ndjson': 'application/x-ndjson; charset=utf-8',
  'outages-latest.csv': 'text/csv; charset=utf-8',
  'outages-summary.json': 'application/json; charset=utf-8',
  'outages-changes.json': 'application/json; charset=utf-8',
  'history/hourly-latest.json': 'application/json; charset=utf-8',
  'outages-latest.pmtiles': 'application/vnd.pmtiles',
  'changes-24h.pmtiles': 'application/vnd.pmtiles',
  'areas-boundaries.pmtiles': 'application/vnd.pmtiles',
  'outages-areas.json': 'application/json; charset=utf-8',
  'changes-24h.json': 'application/json; charset=utf-8',
  'changes-1h-rollup.json': 'application/json; charset=utf-8',
  'changes-24h-rollup.json': 'application/json; charset=utf-8',
  'changes-7d-rollup.json': 'application/json; charset=utf-8',
  'feed.xml': 'application/rss+xml; charset=utf-8',
};

const BINARY_FILES = new Set(['outages-latest.pmtiles', 'changes-24h.pmtiles', 'areas-boundaries.pmtiles']);

const UPLOAD_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [500, 1500];
const REQUEST_TIMEOUT_MS = 60_000;
const STATIC_REQUEST_TIMEOUT_MS = 30 * 60_000;

/**
 * Test-only overrides (mock servers, faster retries). Production callers pass nothing,
 * so behaviour is unchanged.
 */
export interface BunnyPublishTestOverrides {
  /** Base URL that replaces https://<region>.storage.bunnycdn.com */
  storageBaseUrl?: string;
  /** Base URL that replaces https://api.bunny.net */
  apiBaseUrl?: string;
  /** Backoff delays between upload attempts */
  retryDelaysMs?: number[];
}

function getStorageConfig() {
  const zone = (process.env.BUNNY_STORAGE_ZONE || '').trim();
  const key = (process.env.BUNNY_STORAGE_API_KEY || '').trim();
  const region = (process.env.BUNNY_STORAGE_REGION || 'ny').trim().toLowerCase();
  return {
    configured: Boolean(zone && key),
    zone,
    key,
    host: HOSTS[region] || HOSTS.ny,
  };
}

// ---------------------------------------------------------------------------
// Checksum cache: <outDir>/.state/bunny-checksums.json, keyed by remote path
// ---------------------------------------------------------------------------

const CHECKSUM_FILE = path.join('.state', 'bunny-checksums.json');

/** A missing, unreadable or corrupt cache returns {} so everything is uploaded. */
async function loadChecksums(statePath: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(statePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Atomic write: temp file in the same directory, then rename. */
const STATIC_STATE_FILE = path.join('.state', 'bunny-static.json');

interface StaticPublishedState {
  fingerprint: FileFingerprint;
  sha256: string;
  /** CDN hostnames whose purge failed after the upload; retried without re-uploading. */
  pendingPurge?: string[];
}

async function loadStaticState(file: string): Promise<Record<string, StaticPublishedState>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, StaticPublishedState>;
  } catch {
    return {};
  }
}

async function saveChecksums(statePath: string, data: Record<string, string>): Promise<void> {
  await mkdir(path.dirname(statePath), { recursive: true });
  const tmp = statePath + '.tmp.' + process.pid + '.' + Date.now();
  await writeFile(tmp, JSON.stringify(data), 'utf8');
  await rename(tmp, statePath);
}

// ---------------------------------------------------------------------------
// Upload with retry
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type UploadOutcome = { ok: true } | { ok: false; detail: string };

function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

interface StreamBody {
  file: string;
}

/** Stream a static file with backpressure; Node fetch can buffer a large request body. */
function uploadStream(url: string, headers: Record<string, string>, file: string): Promise<{ ok: boolean; status: number }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'http:' ? http : https;
    // A fresh stream for every attempt.
    const stream = createReadStream(file);
    let settled = false;
    const req = transport.request(target, { method: 'PUT', headers }, (res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      finish(null, status);
    });
    const timer = setTimeout(() => finish(new Error('static upload timed out')), STATIC_REQUEST_TIMEOUT_MS);
    function finish(err: Error | null, status = 0): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.destroy();
      if (err) {
        req.destroy();
        reject(err);
      } else {
        if (!req.writableFinished) req.destroy();
        resolve({ ok: status >= 200 && status < 300, status });
      }
    }
    stream.on('error', (err) => finish(err));
    req.on('error', (err) => finish(err));
    stream.pipe(req);
  });
}

async function uploadWithRetry(
  url: string,
  headers: Record<string, string>,
  body: string | Uint8Array<ArrayBuffer> | StreamBody,
  remotePath: string,
  delays: number[]
): Promise<UploadOutcome> {
  let detail = '';
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
    let retryable = false;
    try {
      let res: { ok: boolean; status: number };
      if (typeof body === 'object' && !(body instanceof Uint8Array)) {
        res = await uploadStream(url, headers, body.file);
      } else {
        res = await fetch(url, {
          method: 'PUT',
          headers,
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      }
      if (res.ok) {
        console.log(`[bunny] uploaded ${remotePath}`);
        return { ok: true };
      }
      detail = `HTTP ${res.status}`;
      retryable = retryableStatus(res.status);
    } catch (err) {
      // Network error or timeout
      detail = err instanceof Error ? err.message : String(err);
      retryable = true;
    }
    if (!retryable || attempt === UPLOAD_ATTEMPTS) break;
    const delay = delays[attempt - 1] ?? delays[delays.length - 1] ?? 500;
    console.error(`[bunny] upload attempt ${attempt} failed for ${remotePath} (${detail}); retrying in ${delay} ms`);
    await sleep(delay);
  }
  return { ok: false, detail };
}

// ---------------------------------------------------------------------------
// Optional CDN purge (best-effort, never throws)
// ---------------------------------------------------------------------------

interface PurgeConfig {
  apiKey: string;
  /** Which env var supplied the account key (for logs only; never the value). */
  apiKeySource: 'BUNNY_API_KEY' | 'BUNNY_ACCOUNT_API_KEY' | '';
  /** One or more CDN hostnames (BUNNY_CDN_HOSTNAME may be comma-separated). */
  hostnames: string[];
  pullZoneId: string;
  apiBase: string;
}

function normalizeHostname(h: string): string {
  return h
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

function getPurgeConfig(apiBaseUrl?: string): PurgeConfig {
  const primary = (process.env.BUNNY_API_KEY || '').trim();
  const alias = (process.env.BUNNY_ACCOUNT_API_KEY || '').trim();
  const hostnames = Array.from(
    new Set(
      (process.env.BUNNY_CDN_HOSTNAME || '')
        .split(',')
        .map(normalizeHostname)
        .filter(Boolean)
    )
  );
  return {
    apiKey: primary || alias,
    apiKeySource: primary ? 'BUNNY_API_KEY' : alias ? 'BUNNY_ACCOUNT_API_KEY' : '',
    hostnames,
    pullZoneId: (process.env.BUNNY_PULL_ZONE_ID || '').trim(),
    apiBase: (apiBaseUrl || 'https://api.bunny.net').replace(/\/+$/, ''),
  };
}

/**
 * Non-JSON published files. Bunny caches these for 30 days by default (no edge rule),
 * so they are purged by URL after every run in which purge-by-URL is configured,
 * whether or not the file was re-uploaded (skip-unchanged must not leave a stale
 * CDN copy behind).
 */
function isNonJson(name: string): boolean {
  return !name.toLowerCase().endsWith('.json');
}

/** Purge one file URL from one CDN hostname. Only used when BUNNY_CDN_HOSTNAME is set. */
async function purgeFile(cfg: PurgeConfig, hostname: string, remotePath: string): Promise<boolean> {
  const fileUrl = `https://${hostname}/${remotePath}`;
  try {
    const res = await fetch(`${cfg.apiBase}/purge?url=${encodeURIComponent(fileUrl)}`, {
      method: 'POST',
      headers: { AccessKey: cfg.apiKey },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) {
      console.log(`[bunny] CDN purge requested for ${hostname}/${remotePath}`);
      return true;
    }
    console.error(`[bunny] CDN purge failed for ${hostname}/${remotePath}: HTTP ${res.status}`);
  } catch (err) {
    console.error(`[bunny] CDN purge error for ${hostname}/${remotePath}:`, err instanceof Error ? err.message : err);
  }
  return false;
}

async function purgeFileAllHosts(cfg: PurgeConfig, remotePath: string): Promise<void> {
  for (const h of cfg.hostnames) await purgeFile(cfg, h, remotePath);
}

/** Purge the whole pull zone. Used when only BUNNY_PULL_ZONE_ID is set; once per run. */
async function purgePullZone(cfg: PurgeConfig): Promise<void> {
  try {
    const res = await fetch(`${cfg.apiBase}/pullzone/${encodeURIComponent(cfg.pullZoneId)}/purgeCache`, {
      method: 'POST',
      headers: { AccessKey: cfg.apiKey },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) {
      console.log('[bunny] CDN pull zone purge requested');
    } else {
      console.error('[bunny] CDN pull zone purge failed: HTTP ' + res.status);
    }
  } catch (err) {
    console.error('[bunny] CDN pull zone purge error:', err instanceof Error ? err.message : err);
  }
}

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

const activePublishes = new Set<string>();

export async function publishOutagesToBunny(
  outDir: string,
  baseName = 'outages-latest',
  testOverrides: BunnyPublishTestOverrides = {}
): Promise<void> {
  const key = path.resolve(outDir);
  // A large static upload can take longer than one cycle. Do not start a duplicate upload
  // or let two publishers overwrite each other's checksum cache.
  if (activePublishes.has(key)) {
    console.log('[bunny] previous publish still running, skipping this cycle');
    return;
  }
  activePublishes.add(key);
  try {
    await publishOutages(outDir, baseName, testOverrides);
  } finally {
    activePublishes.delete(key);
  }
}

async function publishOutages(
  outDir: string,
  baseName: string,
  testOverrides: BunnyPublishTestOverrides
): Promise<void> {
  const storage = getStorageConfig();
  if (!storage.configured) {
    console.log('[bunny] not configured, skipping');
    return;
  }

  const storageBase = (testOverrides.storageBaseUrl || `https://${storage.host}`).replace(/\/+$/, '');
  const delays = testOverrides.retryDelaysMs ?? RETRY_DELAYS_MS;
  const purge = getPurgeConfig(testOverrides.apiBaseUrl);
  const purgeByUrl = Boolean(purge.apiKey && purge.hostnames.length);
  const purgeZone = Boolean(purge.apiKey && !purge.hostnames.length && purge.pullZoneId);
  if (!purgeByUrl && !purgeZone) {
    const why = !purge.apiKey
      ? 'no account API key (set BUNNY_API_KEY or BUNNY_ACCOUNT_API_KEY)'
      : 'no CDN target (set BUNNY_CDN_HOSTNAME, comma-separated for several hosts, or BUNNY_PULL_ZONE_ID)';
    console.warn(
      `[bunny] WARNING: CDN purge not configured: ${why}. Non-JSON files (.pmtiles, .geojson, .ndjson, .csv, .xml) ` +
        'can stay stale on the CDN for up to 30 days after upload.'
    );
  } else if (purgeByUrl) {
    console.log(`[bunny] CDN purge by URL enabled for ${purge.hostnames.join(', ')} (key from ${purge.apiKeySource})`);
  }
  // Non-JSON files present on disk this run (uploaded or unchanged): purged at the end of the run.
  const nonJsonPresent: string[] = [];

  const statePath = path.join(outDir, CHECKSUM_FILE);
  const cache = await loadChecksums(statePath);
  const staticStatePath = path.join(outDir, STATIC_STATE_FILE);
  const staticState = await loadStaticState(staticStatePath);
  let cacheDirty = false;
  let uploadedCount = 0;

  const files = ['json', 'geojson', 'ndjson', 'csv'].map((ext) => `${baseName}.${ext}`);
  files.push('outages-summary.json', 'outages-changes.json', 'history/hourly-latest.json', 'outages-latest.pmtiles');
  // Change feeds: mutable JSON/XML, uploaded every cycle (skip-unchanged cache still applies)
  files.push('changes-24h.json', 'changes-1h-rollup.json', 'changes-24h-rollup.json', 'changes-7d-rollup.json', 'feed.xml', 'changes-24h.pmtiles');
  // Areas layer: static OSM boundary tiles (uploaded only when rebuilt) + per-cycle stats
  files.push('areas-boundaries.pmtiles', 'outages-areas.json');

  for (const name of files) {
    const remotePath = `${PREFIX}/${name}`;
    try {
      if (STATIC_FILES.has(name)) {
        const local = path.join(outDir, name);
        let st;
        try {
          st = await stat(local);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            console.log(`[bunny] ${name} not found, skipping`);
            continue;
          }
          throw err;
        }
        const fp = fingerprint(st);
        const previous = staticState[remotePath];
        const published = Boolean(previous && cache[remotePath] && previous.sha256 === cache[remotePath]);

        const saveStatic = async () => {
          if (cacheDirty) {
            await saveChecksums(statePath, cache);
            cacheDirty = false;
          }
          await writeJsonAtomic(staticStatePath, staticState);
        };

        const purgeStatic = async (hosts: string[]): Promise<void> => {
          if (!purgeByUrl || !hosts.length) return;
          const failed: string[] = [];
          for (const h of hosts) {
            if (!(await purgeFile(purge, h, remotePath))) failed.push(h);
          }
          const current = staticState[remotePath];
          if (current) {
            if (failed.length) current.pendingPurge = failed;
            else delete current.pendingPurge;
            await writeJsonAtomic(staticStatePath, staticState);
          }
        };

        if (published && sameFingerprint(previous.fingerprint, fp)) {
          if (purgeByUrl && previous.pendingPurge?.length) {
            // Only retry hosts whose purge failed after an earlier upload.
            await purgeStatic(previous.pendingPurge.filter((h) => purge.hostnames.includes(h)));
          } else {
            console.log(`[bunny] static ${name} unchanged (no upload/purge)`);
          }
          continue;
        }

        const manifest = await matchingManifest(local, fp);
        const checksum = manifest ? manifest.sha256 : await hashFileStream(local);
        if (!manifest && !sameFingerprint(fp, fingerprint(await stat(local)))) {
          throw new Error('static file changed while hashing; retrying on the next cycle');
        }

        // Same content (rebuilt identically), or migration from the legacy checksum-only cache.
        if (cache[remotePath] === checksum) {
          staticState[remotePath] = {
            fingerprint: fp,
            sha256: checksum,
            ...(previous?.pendingPurge?.length ? { pendingPurge: previous.pendingPurge } : {}),
          };
          await saveStatic();
          const pending = staticState[remotePath].pendingPurge;
          if (purgeByUrl && pending?.length) {
            await purgeStatic(pending.filter((h) => purge.hostnames.includes(h)));
          } else {
            console.log(`[bunny] static ${name} unchanged (no upload/purge)`);
          }
          continue;
        }

        if (!sameFingerprint(fp, fingerprint(await stat(local)))) {
          throw new Error('static file changed before upload; retrying on the next cycle');
        }
        const outcome = await uploadWithRetry(
          `${storageBase}/${storage.zone}/${remotePath}`,
          {
            AccessKey: storage.key,
            'Content-Type': CONTENT_TYPE[name] || 'application/octet-stream',
            'Content-Length': String(fp.size),
            Checksum: checksum,
          },
          { file: local },
          remotePath,
          delays
        );
        if (!outcome.ok) {
          console.error(`[bunny] upload failed ${remotePath}: ${outcome.detail}`);
          continue;
        }

        cache[remotePath] = checksum;
        cacheDirty = true;
        uploadedCount++;
        staticState[remotePath] = {
          fingerprint: fp,
          sha256: checksum,
          ...(purgeByUrl ? { pendingPurge: [...purge.hostnames] } : {}),
        };
        // Persist before purging so a crash cannot silently lose the purge.
        try {
          await saveStatic();
        } catch (err) {
          console.error('[bunny] could not write static file state:', err instanceof Error ? err.message : err);
        }
        if (purgeByUrl) await purgeStatic(purge.hostnames);
        continue;
      }

      const isBinary = BINARY_FILES.has(name);
      let raw: string | Buffer;
      try {
        raw = isBinary
          ? await readFile(path.join(outDir, name))
          : await readFile(path.join(outDir, name), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          console.log(`[bunny] ${name} not found, skipping`);
          continue;
        }
        throw err;
      }

      const body = typeof raw === 'string' ? raw : new Uint8Array(raw.buffer as ArrayBuffer, raw.byteOffset, raw.byteLength);
      const checksum = createHash('sha256').update(raw).digest('hex').toUpperCase();

      if (isNonJson(name)) nonJsonPresent.push(remotePath);

      if (cache[remotePath] === checksum) {
        console.log(`[bunny] skip unchanged ${remotePath}`);
        continue;
      }

      const outcome = await uploadWithRetry(
        `${storageBase}/${storage.zone}/${remotePath}`,
        {
          AccessKey: storage.key,
          'Content-Type': CONTENT_TYPE[name] || 'application/octet-stream',
          Checksum: checksum,
        },
        body,
        remotePath,
        delays
      );

      if (!outcome.ok) {
        // Never record a failed upload in the cache
        console.error(`[bunny] upload failed ${remotePath}: ${outcome.detail}`);
        continue;
      }

      cache[remotePath] = checksum;
      cacheDirty = true;
      uploadedCount++;

      // JSON keeps the existing behaviour: purge right after upload.
      // The 1h rollup relies on the CDN bypass for JSON and needs no purge.
      if (purgeByUrl && !isNonJson(name) && name !== 'changes-1h-rollup.json') await purgeFileAllHosts(purge, remotePath);
    } catch (err) {
      console.error(`[bunny] error on ${name}:`, err instanceof Error ? err.message : err);
    }
  }

  if (cacheDirty) {
    try {
      await saveChecksums(statePath, cache);
    } catch (err) {
      console.error('[bunny] could not write checksum cache:', err instanceof Error ? err.message : err);
    }
  }

  // Non-JSON files are cached by the CDN for 30 days, so purge every one that exists locally
  // on every run (even if skip-unchanged meant it was not re-uploaded).
  if (purgeByUrl) {
    for (const remotePath of nonJsonPresent) await purgeFileAllHosts(purge, remotePath);
  }

  if (purgeZone && uploadedCount > 0) {
    await purgePullZone(purge);
  }
}
