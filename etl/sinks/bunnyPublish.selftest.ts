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
