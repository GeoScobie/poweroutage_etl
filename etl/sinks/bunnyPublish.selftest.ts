import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { writeStaticManifest, manifestPath } from './staticFiles.ts';
/**
 * Self-contained check for bunnyPublish.ts against a local mock Bunny (node http on 127.0.0.1).
 * Run: npm run test:bunny
 * Never contacts the real Bunny: storage and API base URLs are pointed at the mock through
 * the test-only overrides parameter.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publishOutagesToBunny } from './bunnyPublish.ts';

interface Req {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const requests: Req[] = [];
// status codes to return for PUT, per path suffix; consumed in order, last one repeats
const putPlan = new Map<string, number[]>();
let purgeStatus = 200;

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
    if (req.method === 'PUT') {
      let status = 201;
      for (const [suffix, plan] of putPlan) {
        if ((req.url ?? '').endsWith(suffix)) {
          status = plan.length > 1 ? (plan.shift() as number) : plan[0];
        }
      }
      res.writeHead(status).end();
      return;
    }
    if (req.method === 'POST') {
      res.writeHead(purgeStatus).end();
      return;
    }
    res.writeHead(405).end();
  });
});

const logs: string[] = [];
const origLog = console.log;
const origErr = console.error;
const origWarn = console.warn;
function capture(): void {
  console.log = (...a: unknown[]) => logs.push(a.map(String).join(' '));
  console.error = (...a: unknown[]) => logs.push(a.map(String).join(' '));
  console.warn = (...a: unknown[]) => logs.push(a.map(String).join(' '));
}
function restore(): void {
  console.log = origLog;
  console.error = origErr;
  console.warn = origWarn;
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const puts = () => requests.filter((r) => r.method === 'PUT');
const purges = () => requests.filter((r) => r.method === 'POST');

function clearPurgeEnv(): void {
  delete process.env.BUNNY_API_KEY;
  delete process.env.BUNNY_CDN_HOSTNAME;
  delete process.env.BUNNY_PULL_ZONE_ID;
  delete process.env.BUNNY_ACCOUNT_API_KEY;
}

async function main(): Promise<void> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const base = 'http://127.0.0.1:' + port;
  const dir = await mkdtemp(path.join(tmpdir(), 'bunny-selftest-'));
  const overrides = { storageBaseUrl: base, apiBaseUrl: base, retryDelaysMs: [10, 20] };
  const cachePath = path.join(dir, '.state', 'bunny-checksums.json');
  const results: string[] = [];
  const pass = (s: string) => {
    results.push('PASS ' + s);
    origLog('PASS ' + s);
  };

  try {
    process.env.BUNNY_STORAGE_ZONE = 'testzone';
    process.env.BUNNY_STORAGE_API_KEY = 'test-storage-key';
    clearPurgeEnv();

    const pmtiles = Buffer.from([0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73, 0x03, 0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28, 0x0a, 0x00]);
    await mkdir(path.join(dir, 'history'), { recursive: true });
    await writeFile(path.join(dir, 'outages-latest.json'), '{"a":1}');
    await writeFile(path.join(dir, 'outages-latest.geojson'), '{"type":"FeatureCollection"}');
    await writeFile(path.join(dir, 'outages-latest.ndjson'), '{"a":1}\n');
    await writeFile(path.join(dir, 'outages-latest.csv'), 'a,b\n');
    await writeFile(path.join(dir, 'outages-summary.json'), '{"s":1}');
    await writeFile(path.join(dir, 'outages-changes.json'), '[]');
    await writeFile(path.join(dir, 'history/hourly-latest.json'), '[]');
    await writeFile(path.join(dir, 'outages-latest.pmtiles'), pmtiles);
    const ALL = 8;

    capture();
    // 1. first run uploads everything
    requests.length = 0;
    logs.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, ALL, 'first run uploads all');
    assert.equal(purges().length, 0, 'no purge without purge env');
    assert.equal(logs.filter((l) => l.includes('[bunny] WARNING: CDN purge not configured')).length, 1, 'one warning per run');
    // non-JSON files present in this fixture: geojson, ndjson, csv, pmtiles
    const NON_JSON = ['outages-latest.geojson', 'outages-latest.ndjson', 'outages-latest.csv', 'outages-latest.pmtiles'];
    const pm = puts().find((r) => r.url.endsWith('.pmtiles'))!;
    assert.equal(pm.url, '/testzone/poweroutage/outages-latest.pmtiles');
    assert.equal(sha(pm.body), sha(pmtiles), 'pmtiles bytes intact');
    assert.equal(pm.body.length, pmtiles.length);
    assert.equal(pm.headers['content-type'], 'application/vnd.pmtiles');
    assert.equal(pm.headers['checksum'], sha(pmtiles).toUpperCase());
    assert.equal(puts().find((r) => r.url.endsWith('outages-summary.json'))!.headers['content-type'], 'application/json; charset=utf-8');
    const cache1 = JSON.parse(await readFile(cachePath, 'utf8'));
    assert.equal(Object.keys(cache1).length, ALL);
    assert.ok('poweroutage/outages-summary.json' in cache1, 'cache keyed by remote path');
    pass('first run uploads all ' + ALL + ' files; pmtiles bytes intact (sha256 match); cache keyed by remote path');

    // 2. second run skips everything with the exact log line
    capture();
    requests.length = 0;
    logs.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 0, 'second run uploads nothing');
    assert.equal(logs.filter((l) => l.startsWith('[bunny] skip unchanged poweroutage/')).length, ALL);
    assert.ok(logs.includes('[bunny] skip unchanged poweroutage/outages-summary.json'));
    assert.ok(logs.includes('[bunny] skip unchanged poweroutage/history/hourly-latest.json'));
    pass('second run skips all with exact "[bunny] skip unchanged PREFIX/name"');

    // 3. change one file -> only that one uploaded
    await writeFile(path.join(dir, 'outages-summary.json'), '{"s":2}');
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 1);
    assert.equal(puts()[0].url, '/testzone/poweroutage/outages-summary.json');
    pass('changing one file uploads only that file');

    // 4. 500 then 200 -> retry and succeed
    await writeFile(path.join(dir, 'outages-latest.csv'), 'a,b\n1,2\n');
    putPlan.set('outages-latest.csv', [500, 200]);
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 2, 'one retry');
    assert.ok(logs.some((l) => l.includes('[bunny] uploaded poweroutage/outages-latest.csv')));
    assert.equal(JSON.parse(await readFile(cachePath, 'utf8'))['poweroutage/outages-latest.csv'], sha(await readFile(path.join(dir, 'outages-latest.csv'))).toUpperCase());
    putPlan.clear();
    pass('500 then 200: retried once and succeeded, cached');

    // 5. persistent 500 -> fails after 3 attempts, not cached
    await writeFile(path.join(dir, 'outages-latest.ndjson'), '{"a":2}\n');
    putPlan.set('outages-latest.ndjson', [500]);
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 3, 'three attempts');
    assert.ok(logs.some((l) => l.includes('[bunny] upload failed poweroutage/outages-latest.ndjson: HTTP 500')));
    assert.notEqual(JSON.parse(await readFile(cachePath, 'utf8'))['poweroutage/outages-latest.ndjson'], sha(await readFile(path.join(dir, 'outages-latest.ndjson'))).toUpperCase());
    putPlan.clear();
    // next run retries the failed file
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 1);
    assert.ok(puts()[0].url.endsWith('outages-latest.ndjson'));
    pass('persistent 500: 3 attempts, not cached, retried on next run');

    // 6. 403 -> no retry
    await writeFile(path.join(dir, 'outages-latest.geojson'), '{"type":"FeatureCollection","x":1}');
    putPlan.set('outages-latest.geojson', [403]);
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 1, 'no retry on 403');
    putPlan.clear();
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 1, '403 file retried next run');
    pass('403: not retried, not cached');

    // 7. corrupt cache -> upload everything
    await writeFile(cachePath, '{not json');
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, ALL);
    pass('corrupt cache: everything uploaded');

    // 8. missing files are skipped cleanly
    await rm(path.join(dir, 'outages-changes.json'));
    capture();
    requests.length = 0;
    logs.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.ok(logs.includes('[bunny] outages-changes.json not found, skipping'));
    assert.equal(puts().length, 0);
    await writeFile(path.join(dir, 'outages-changes.json'), '[]');
    capture();
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    pass('missing file skipped with log line');

    // 9. purge per file with hostname; non-JSON files purged even when unchanged
    process.env.BUNNY_API_KEY = 'test-account-key';
    process.env.BUNNY_CDN_HOSTNAME = 'cdn.example.test';
    await writeFile(path.join(dir, 'outages-summary.json'), '{"s":3}');
    await writeFile(path.join(dir, 'outages-latest.csv'), 'a,b\n3,4\n');
    capture();
    requests.length = 0;
    logs.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 2);
    {
      const purgedUrls = purges().map((p) => new URL(base + p.url).searchParams.get('url')).sort();
      const expected = ['https://cdn.example.test/poweroutage/outages-summary.json', ...NON_JSON.map((n) => 'https://cdn.example.test/poweroutage/' + n)].sort();
      assert.deepEqual(purgedUrls, expected, 'uploaded json purged + every non-JSON file purged');
    }
    assert.ok(purges().every((p) => p.url.startsWith('/purge?url=') && p.headers.accesskey === 'test-account-key'));
    assert.ok(!logs.some((l) => l.includes('test-account-key') || l.includes('test-storage-key')), 'keys never logged');
    assert.ok(!logs.some((l) => l.includes('WARNING: CDN purge not configured')));
    pass('hostname set: uploaded JSON purged, every non-JSON file purged (incl. unchanged pmtiles/csv), correct URL and AccessKey');

    // 9b. unchanged run -> JSON not purged, non-JSON still purged (CDN caches them 30 days)
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 0);
    assert.deepEqual(
      purges().map((p) => new URL(base + p.url).searchParams.get('url')).sort(),
      NON_JSON.map((n) => 'https://cdn.example.test/poweroutage/' + n).sort()
    );
    pass('hostname set, nothing uploaded: unchanged non-JSON files still purged, JSON not');

    // 9c. BUNNY_ACCOUNT_API_KEY alias + comma-separated hostnames, pmtiles + changes pmtiles purged
    delete process.env.BUNNY_API_KEY;
    process.env.BUNNY_ACCOUNT_API_KEY = 'alias-account-key';
    process.env.BUNNY_CDN_HOSTNAME = 'https://geocolour.example.test/, weatherlive.example.test';
    await writeFile(path.join(dir, 'changes-24h.pmtiles'), pmtiles);
    await writeFile(path.join(dir, 'feed.xml'), '<rss/>');
    capture();
    requests.length = 0;
    logs.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    {
      const purged = purges().map((p) => new URL(base + p.url).searchParams.get('url')).sort();
      const files = [...NON_JSON, 'changes-24h.pmtiles', 'feed.xml'];
      const expected = files.flatMap((n) => ['geocolour.example.test', 'weatherlive.example.test'].map((h) => 'https://' + h + '/poweroutage/' + n)).sort();
      assert.deepEqual(purged, expected);
    }
    assert.ok(purges().every((p) => p.headers.accesskey === 'alias-account-key'));
    assert.ok(logs.some((l) => l.includes('key from BUNNY_ACCOUNT_API_KEY')));
    assert.ok(!logs.some((l) => l.includes('alias-account-key')), 'alias key never logged');
    pass('BUNNY_ACCOUNT_API_KEY alias works; comma-separated hostnames purge each host; pmtiles, changes pmtiles, feed.xml purged');

    // 9d. BUNNY_API_KEY wins over the alias
    process.env.BUNNY_API_KEY = 'test-account-key';
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.ok(purges().length > 0 && purges().every((p) => p.headers.accesskey === 'test-account-key'));
    delete process.env.BUNNY_ACCOUNT_API_KEY;
    process.env.BUNNY_CDN_HOSTNAME = 'cdn.example.test';
    pass('BUNNY_API_KEY takes precedence over BUNNY_ACCOUNT_API_KEY');

    // 9e. key present but no hostname/zone -> single warning
    delete process.env.BUNNY_CDN_HOSTNAME;
    capture();
    logs.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(logs.filter((l) => l.includes('[bunny] WARNING: CDN purge not configured')).length, 1);
    assert.ok(logs.some((l) => l.includes('no CDN target')));
    process.env.BUNNY_CDN_HOSTNAME = 'cdn.example.test';
    pass('key without hostname or zone: one clear warning');

    // 10. purge failure does not fail the run
    purgeStatus = 500;
    await writeFile(path.join(dir, 'outages-summary.json'), '{"s":4}');
    capture();
    requests.length = 0;
    logs.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 1);
    assert.equal(purges().length, 1 + NON_JSON.length + 2); // + changes-24h.pmtiles + feed.xml added in 9c
    assert.ok(logs.some((l) => l.includes('CDN purge failed')));
    assert.equal(JSON.parse(await readFile(cachePath, 'utf8'))['poweroutage/outages-summary.json'], sha('{"s":4}').toUpperCase());
    purgeStatus = 200;
    pass('purge failure logged, run completes, upload still cached');

    // 11. ID only -> whole-zone purge once per run
    delete process.env.BUNNY_CDN_HOSTNAME;
    process.env.BUNNY_PULL_ZONE_ID = '12345';
    await writeFile(path.join(dir, 'outages-summary.json'), '{"s":5}');
    await writeFile(path.join(dir, 'outages-latest.csv'), 'a,b\n5,6\n');
    await writeFile(path.join(dir, 'outages-latest.json'), '{"a":5}');
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(puts().length, 3);
    assert.equal(purges().length, 1, 'zone purge once per run');
    assert.equal(purges()[0].url, '/pullzone/12345/purgeCache');
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.equal(purges().length, 0, 'no zone purge when nothing uploaded');
    pass('ID only: pull zone purged once per run, only if something was uploaded');

    // 12. hostname takes precedence over ID
    process.env.BUNNY_CDN_HOSTNAME = 'https://cdn.example.test/';
    await writeFile(path.join(dir, 'outages-summary.json'), '{"s":6}');
    capture();
    requests.length = 0;
    await publishOutagesToBunny(dir, 'outages-latest', overrides);
    restore();
    assert.ok(purges().length >= 1);
    assert.ok(purges().every((p) => p.url.startsWith('/purge?url=')));
    assert.ok(purges().some((p) => new URL(base + p.url).searchParams.get('url') === 'https://cdn.example.test/poweroutage/outages-summary.json'));
    pass('hostname and ID both set: per-file URL purge used');

    // 13. static boundaries: metadata-only checks, stream upload, purge only after upload
    {
      const sdir = await mkdtemp(path.join(tmpdir(), 'bunny-static-selftest-'));
      const sname = 'areas-boundaries.pmtiles';
      const sfile = path.join(sdir, sname);
      const sremote = 'poweroutage/' + sname;
      const scache = path.join(sdir, '.state', 'bunny-checksums.json');
      const sstate = path.join(sdir, '.state', 'bunny-static.json');
      const mutable = [...NON_JSON, 'changes-24h.pmtiles', 'feed.xml'];
      const staticPuts = () => puts().filter((r) => r.url.endsWith('/' + sname));
      const purged = () => purges().map((p) => new URL(base + p.url).searchParams.get('url'));
      const staticPurges = () => purged().filter((u) => u === 'https://cdn.example.test/' + sremote).length;
      const run = async () => {
        requests.length = 0;
        logs.length = 0;
        capture();
        try {
          await publishOutagesToBunny(sdir, 'outages-latest', overrides);
        } finally {
          restore();
        }
      };
      let clock = Date.now() / 1000;
      const writeStatic = async (data: Buffer, manifest = true) => {
        const tmp = sfile + '.tmp';
        await writeFile(tmp, data);
        clock += 10;
        await fsp.utimes(tmp, clock, clock);
        await fsp.rename(tmp, sfile);
        if (manifest) await writeStaticManifest(sfile, data, new Date(clock * 1000).toISOString());
        else await rm(manifestPath(sfile), { force: true });
      };

      // Monitor actual reads, streams and hashes of the static file.
      type AnyFn = (...args: any[]) => any;
      const monitored = async (fn: () => Promise<void>) => {
        const access: string[] = [];
        let hashes = 0;
        const undo: (() => void)[] = [];
        const wrap = (obj: any, key: string) => {
          const original: AnyFn = obj[key];
          obj[key] = function (this: unknown, ...args: any[]) {
            if (String(args[0]) === sfile) access.push(key);
            return original.apply(this, args);
          };
          undo.push(() => { obj[key] = original; });
        };
        for (const key of ['readFile', 'readFileSync', 'createReadStream', 'open', 'openSync', 'copyFile']) wrap(fs, key);
        for (const key of ['readFile', 'open', 'copyFile']) wrap(fsp, key);
        const originalHash = crypto.createHash;
        (crypto as any).createHash = function (...args: any[]) {
          hashes++;
          return (originalHash as AnyFn).apply(crypto, args);
        };
        syncBuiltinESMExports();
        try {
          await fn();
        } finally {
          for (const u of undo.reverse()) u();
          (crypto as any).createHash = originalHash;
          syncBuiltinESMExports();
        }
        return { access, hashes };
      };

      try {
        process.env.BUNNY_API_KEY = 'test-account-key';
        process.env.BUNNY_CDN_HOSTNAME = 'cdn.example.test';
        delete process.env.BUNNY_PULL_ZONE_ID;
        for (const n of mutable) await writeFile(path.join(sdir, n), 'mutable ' + n);

        const first = Buffer.alloc(256 * 1024, 1);
        await writeStatic(first);
        const initial = await monitored(run);
        assert.equal(staticPuts().length, 1);
        assert.deepEqual(staticPuts()[0].body, first);
        assert.equal(staticPuts()[0].headers.checksum, sha(first).toUpperCase());
        assert.equal(staticPuts()[0].headers['content-length'], String(first.length));
        assert.equal(staticPuts()[0].headers['content-type'], 'application/vnd.pmtiles');
        assert.equal(staticPuts()[0].headers['transfer-encoding'], undefined);
        // Read streams internally call fs.open; the unchanged-cycle assertion above keeps all accesses.
        assert.deepEqual(initial.access.filter((a) => a !== 'open'), ['createReadStream'], 'manifest avoids hashing; upload streams the file');
        assert.equal(staticPurges(), 1);
        {
          const up = requests.findIndex((r) => r.method === 'PUT' && r.url.endsWith('/' + sname));
          assert.equal(requests[up + 1]?.method, 'POST', 'static file purged immediately after upload');
          assert.equal(new URL(base + requests[up + 1].url).searchParams.get('url'), 'https://cdn.example.test/' + sremote);
        }
        pass('static first upload uses manifest checksum and a stream, then purges immediately');

        // The static file is unreadable here: any read or hash attempt would fail.
        await fsp.chmod(sfile, 0);
        let unchanged;
        try {
          unchanged = await monitored(run);
        } finally {
          await fsp.chmod(sfile, 0o644);
        }
        assert.deepEqual(unchanged.access, [], 'unchanged static file is neither read nor streamed');
        assert.equal(unchanged.hashes, mutable.length, 'only mutable files are hashed');
        assert.equal(puts().length, 0);
        assert.equal(staticPurges(), 0);
        assert.equal(logs.filter((l) => l === '[bunny] static areas-boundaries.pmtiles unchanged (no upload/purge)').length, 1);
        pass('static unchanged: no read-hash, no upload, no purge, one log line');

        assert.deepEqual(
          purged().sort(),
          mutable.map((n) => 'https://cdn.example.test/poweroutage/' + n).sort(),
          'every mutable non-JSON file is purged even when upload is skipped'
        );
        pass('mutable non-JSON files still purged every run when skipped');

        // Same-size rebuild with a new mtime is detected.
        const second = Buffer.alloc(first.length, 2);
        await writeStatic(second);
        putPlan.set(sname, [500, 201]);
        const changed = await monitored(run);
        putPlan.delete(sname);
        assert.equal(staticPuts().length, 2, 'retry after 500');
        for (const req of staticPuts()) {
          assert.deepEqual(req.body, second, 'each attempt streams the complete file');
          assert.equal(req.headers.checksum, sha(second).toUpperCase());
        }
        assert.deepEqual(changed.access.filter((a) => a !== 'open'), ['createReadStream', 'createReadStream']);
        assert.equal(staticPurges(), 1);
        assert.equal(JSON.parse(await readFile(scache, 'utf8'))[sremote], sha(second).toUpperCase());
        pass('static changed: streamed upload with retry, then one purge');

        await run();
        assert.equal(puts().length, 0);
        assert.equal(staticPurges(), 0);

        // Rebuilding identical content updates the fingerprint without uploading.
        await writeStatic(second);
        await run();
        assert.equal(puts().length, 0);
        assert.equal(staticPurges(), 0);
        pass('static rebuild with identical content is not uploaded or purged');

        const third = Buffer.from('third static version');
        await writeStatic(third);
        putPlan.set(sname, [500]);
        await run();
        putPlan.delete(sname);
        assert.equal(staticPuts().length, 3);
        assert.equal(staticPurges(), 0, 'failed upload is not purged');
        assert.equal(JSON.parse(await readFile(scache, 'utf8'))[sremote], sha(second).toUpperCase());
        await run();
        assert.equal(staticPuts().length, 1, 'failed static upload retried next cycle');
        assert.deepEqual(staticPuts()[0].body, third);
        assert.equal(staticPurges(), 1);
        pass('static upload failure is retried on the next cycle');

        // Legacy / missing or stale manifest: stream-hash, never buffer the whole file.
        const fourth = Buffer.from('fourth static version without a valid manifest');
        const stale = await readFile(manifestPath(sfile), 'utf8');
        await writeStatic(fourth, false);
        await writeFile(manifestPath(sfile), stale);
        const fallback = await monitored(run);
        assert.deepEqual(fallback.access.filter((a) => a !== 'open'), ['createReadStream', 'createReadStream']);
        assert.equal(staticPuts().length, 1);
        assert.deepEqual(staticPuts()[0].body, fourth);
        assert.equal(staticPuts()[0].headers.checksum, sha(fourth).toUpperCase());
        assert.equal(staticPurges(), 1);
        pass('static missing or stale manifest falls back to stream hashing');

        // Upgrade from a checksum-only cache does not re-upload already published tiles.
        await rm(sstate, { force: true });
        await run();
        assert.equal(puts().length, 0);
        assert.equal(staticPurges(), 0);
        const migrated = await monitored(run);
        assert.deepEqual(migrated.access, []);
        assert.equal(puts().length, 0);
        assert.equal(staticPurges(), 0);
        pass('legacy checksum cache migrates without re-uploading or purging static tiles');

        // A failed purge is retried once successfully; successful purges are not repeated.
        const fifth = Buffer.from('fifth');
        await writeStatic(fifth);
        purgeStatus = 500;
        await run();
        assert.equal(staticPuts().length, 1);
        assert.equal(staticPurges(), 1);
        purgeStatus = 200;
        const retryPurge = await monitored(run);
        assert.equal(staticPuts().length, 0);
        assert.equal(staticPurges(), 1);
        assert.deepEqual(retryPurge.access, []);
        await run();
        assert.equal(staticPurges(), 0);
        pass('static purge failure retried without re-upload, then no further purges');

        // Clearing the checksum cache still forces publication.
        await writeFile(scache, '{bad');
        await run();
        assert.equal(staticPuts().length, 1);
        assert.equal(staticPurges(), 1);
        pass('corrupt checksum cache republishes static file');
      } finally {
        purgeStatus = 200;
        putPlan.delete(sname);
        await rm(sdir, { recursive: true, force: true });
      }
    }

    // 1h rollup: published as JSON, no purge needed.
    {
      const hdir = await mkdtemp(path.join(tmpdir(), 'bunny-hourly-'));
      try {
        process.env.BUNNY_API_KEY = 'test-account-key';
        process.env.BUNNY_CDN_HOSTNAME = 'cdn.example.test';
        await writeFile(path.join(hdir, 'changes-1h-rollup.json'), '{"window_hours":1}');
        capture();
        requests.length = 0;
        await publishOutagesToBunny(hdir, 'outages-latest', overrides);
        restore();
        assert.equal(puts().length, 1);
        assert.equal(puts()[0].url, '/testzone/poweroutage/changes-1h-rollup.json');
        assert.equal(puts()[0].headers['content-type'], 'application/json; charset=utf-8');
        assert.equal(purges().length, 0);
        pass('1h rollup published as JSON without a CDN purge');
      } finally {
        await rm(hdir, { recursive: true, force: true });
      }
    }

    origLog('\n' + results.length + ' checks passed');
  } finally {
    restore();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  restore();
  origErr('bunny self-test FAILED:', err);
  server.close();
  process.exit(1);
});
