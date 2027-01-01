import assert from 'node:assert/strict';
import {
  requestedEgressCountry,
  resetEgressWarnings,
  resolveCountryProxy,
  runWithAdapterEgress,
  currentEgressProxy,
  defaultPrivadoProxyUrl,
  PRIVADO_EXIT_INDEX,
} from './egress.ts';
import { fetchText } from './http.ts';

const saved = { ...process.env };

function restore(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in saved)) delete process.env[key];
  }
  Object.assign(process.env, saved);
  resetEgressWarnings();
}

const milsoft = { utility_id: 'us-wi-polkburnett', source_platform: 'milsoft' };
const other = { utility_id: 'us-ga-marietta', source_platform: 'arcgis' };

try {
  delete process.env.MILSOFT_EGRESS;
  delete process.env.EGRESS_FEEDS;
  delete process.env.EGRESS_FEEDS_CC;
  delete process.env.EGRESS_PROXY_US;
  delete process.env.EGRESS_PROXY_JP;
  delete process.env.EGRESS_PROXY_BR;
  delete process.env.EGRESS_PROXY_AU;

  assert.equal(requestedEgressCountry(milsoft), null);
  assert.equal(requestedEgressCountry({ ...milsoft, egress: 'us' }), 'US');

  process.env.MILSOFT_EGRESS = 'US';
  assert.equal(requestedEgressCountry(milsoft), 'US');
  assert.equal(requestedEgressCountry(other), null);
  delete process.env.MILSOFT_EGRESS;

  process.env.EGRESS_FEEDS = 'US:us-wi-polkburnett,us-in-ninestar';
  assert.equal(requestedEgressCountry(milsoft), 'US');
  assert.equal(requestedEgressCountry({ utility_id: 'us-in-ninestar', source_platform: 'milsoft' }), 'US');
  assert.equal(requestedEgressCountry(other), null);
  delete process.env.EGRESS_FEEDS;

  process.env.EGRESS_FEEDS = 'us-ga-marietta=US';
  assert.equal(requestedEgressCountry(other), 'US');
  delete process.env.EGRESS_FEEDS;

  process.env.EGRESS_FEEDS = 'us-ga-marietta';
  process.env.EGRESS_FEEDS_CC = 'ca';
  assert.equal(requestedEgressCountry(other), 'CA');
  delete process.env.EGRESS_FEEDS;
  delete process.env.EGRESS_FEEDS_CC;

  process.env.EGRESS_PROXY_US = 'socks5h://10.200.4.2:1080';
  assert.equal(resolveCountryProxy('US'), 'socks5h://10.200.4.2:1080');
  delete process.env.EGRESS_PROXY_US;

  process.env.JAPAN_EGRESS_PROXY_URL = 'socks5h://10.200.0.2:1080';
  assert.equal(resolveCountryProxy('JP'), 'socks5h://10.200.0.2:1080');
  process.env.EGRESS_PROXY_JP = 'socks5h://10.200.9.2:1080';
  assert.equal(resolveCountryProxy('JP'), 'socks5h://10.200.9.2:1080');

  process.env.WARP_PROXY_URL = 'socks5h://10.200.1.2:1080';
  assert.equal(resolveCountryProxy('BR'), 'socks5h://10.200.1.2:1080');
  process.env.BRAZIL_EGRESS_PROXY_URL = 'socks5h://10.200.3.2:1080';
  assert.equal(resolveCountryProxy('BR'), 'socks5h://10.200.3.2:1080');

  process.env.AUSTRALIA_EGRESS_PROXY_URL = 'socks5h://10.200.2.2:1080';
  assert.equal(resolveCountryProxy('AU'), 'socks5h://10.200.2.2:1080');

  const warnings: string[] = [];
  const orig = console.warn;
  console.warn = (msg?: unknown) => { warnings.push(String(msg)); };
  delete process.env.EGRESS_PROXY_US;
  const direct = await runWithAdapterEgress({ ...milsoft, egress: 'US' }, async () => currentEgressProxy());
  assert.equal(direct, null);
  assert.match(warnings.join('\n'), /EGRESS_PROXY_US is not set; fetching directly/);
  console.warn = orig;

  process.env.EGRESS_PROXY_US = 'socks5h://user:secret@10.200.4.2:1080';
  const proxied = await runWithAdapterEgress({ ...milsoft, egress: 'US' }, async () => currentEgressProxy());
  assert.equal(proxied, 'socks5h://user:secret@10.200.4.2:1080');
  assert.equal(currentEgressProxy(), null);

  // Explicit proxyUrl still wins over the country context, and credentials stay redacted on failure.
  process.env.EGRESS_PROXY_US = 'socks5h://127.0.0.1:1';
  await assert.rejects(
    () => runWithAdapterEgress({ ...milsoft, egress: 'US' }, () =>
      fetchText('https://example.invalid/', {
        proxyUrl: 'socks5h://user:secret@127.0.0.1:1',
        timeoutMs: 3000,
        retries: 0,
      })
    ),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.equal(msg.includes('secret'), false);
      return true;
    }
  );

  delete process.env.PRIVADO_EXITS_AUTO;
  delete process.env.EGRESS_PROXY_US;
  delete process.env.EGRESS_PROXY_AR;
  assert.equal(resolveCountryProxy('US'), null);
  process.env.PRIVADO_EXITS_AUTO = '1';
  assert.equal(resolveCountryProxy('US'), 'socks5h://10.200.4.2:1080');
  assert.equal(resolveCountryProxy('AR'), 'socks5h://10.200.12.2:1080');
  assert.equal(resolveCountryProxy('SK'), 'socks5h://10.200.26.2:1080');
  assert.equal(defaultPrivadoProxyUrl('JP'), 'socks5h://10.200.0.2:1080');
  process.env.EGRESS_PROXY_US = 'socks5h://127.0.0.1:9050';
  assert.equal(resolveCountryProxy('US'), 'socks5h://127.0.0.1:9050');
  delete process.env.EGRESS_PROXY_US;
  delete process.env.JAPAN_EGRESS_PROXY_URL;
  delete process.env.EGRESS_PROXY_JP;
  assert.equal(resolveCountryProxy('JP'), 'socks5h://10.200.0.2:1080');
  process.env.JAPAN_EGRESS_PROXY_URL = 'socks5h://10.200.0.2:1080';
  assert.equal(resolveCountryProxy('JP'), 'socks5h://10.200.0.2:1080');
  const indexes = Object.values(PRIVADO_EXIT_INDEX);
  assert.equal(new Set(indexes).size, indexes.length);
  assert.ok(indexes.every((n) => n >= 0 && n <= 255));
  assert.equal(requestedEgressCountry(milsoft), null);
  delete process.env.PRIVADO_EXITS_AUTO;
} finally {
  restore();
}

console.log('egress selftest ok');
