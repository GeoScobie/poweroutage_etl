// Read-only live check. Does not write feeds or publish to the CDN.
import { selectAdapters } from '../registry/index.ts';

const ids = process.argv.slice(2);
const selected = ids.length ? ids : ['us-fl-fpl', 'us-pa-ugi', 'us-pa-ppl'];
const adapters = selectAdapters({ utilities: selected });

await Promise.all(
  selected.map(async (id) => {
    const adapter = adapters.find((a) => a.meta.utility_id === id);
    const started = Date.now();
    try {
      if (!adapter) throw new Error('adapter not registered');
      const result = await adapter.fetch();
      console.log(
        id + ': ok | ' + result.outages.length + ' outages | ' +
        result.customers_affected_reported + ' customers out | ' +
        (Date.now() - started) + 'ms'
      );
    } catch (err) {
      process.exitCode = 1;
      console.log(
        id + ': error | ' + (err instanceof Error ? err.message : String(err)) +
        ' | ' + (Date.now() - started) + 'ms'
      );
    }
  })
);
