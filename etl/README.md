# Global Power Outage ETL

Consolidated power outage ETL pipeline covering **Canada** (16 live utilities across all 10 provinces) and **United States** (27 live utility feeds across 19 states, ~60M+ customers), architected for global expansion via reusable platform adapters.

## Quick Start

```bash
# List all registered utilities (43 North American feeds)
npm run etl:list

# Show regional coverage matrix and known gaps
npm run etl -- --coverage

# Run consolidated Canada, US, or full North America ETL
npm run etl:canada
npm run etl:us
npm run etl:na

# Filter by state/province or specific utility
npm run etl -- --region=US-CA,US-TX,CA-ON --format=json,geojson

# Exclude planned maintenance outages and stream NDJSON to stdout
npm run etl -- --country=CA,US --unplanned-only --format=ndjson --stdout

# Continuous polling every 5 minutes
npm run etl:watch
```

## Registered Canadian Utilities (16 Utilities, 10/10 Provinces)

| Utility ID | Utility | Province | Platform Adapter |
| --- | --- | --- | --- |
| `ca-bc-bchydro` | BC Hydro | `CA-BC` | `bchydro-json` |
| `ca-bc-fortisbc` | FortisBC Electric | `CA-BC` | `fortisbc-xml` |
| `ca-ab-enmax` | ENMAX Power (Calgary) | `CA-AB` | `enmax-json` |
| `ca-ab-epcor` | EPCOR (Edmonton) | `CA-AB` | `arcgis-featureserver` |
| `ca-ab-fortisalberta` | FortisAlberta | `CA-AB` | `fortisalberta-geojson` |
| `ca-sk-saskpower` | SaskPower | `CA-SK` | `saskpower-json` |
| `ca-mb-manitobahydro` | Manitoba Hydro | `CA-MB` | `arcgis-featureserver` |
| `ca-on-hydroone` | Hydro One | `CA-ON` | `kubra-v2` |
| `ca-on-torontohydro` | Toronto Hydro | `CA-ON` | `kubra-v2` |
| `ca-on-hydroottawa` | Hydro Ottawa | `CA-ON` | `kubra-v2` |
| `ca-on-alectra` | Alectra Utilities | `CA-ON` | `arcgis-featureserver` |
| `ca-qc-hydroquebec` | Hydro-Québec | `CA-QC` | `hydroquebec-bis-v3` |
| `ca-nb-nbpower` | NB Power | `CA-NB` | `nbpower-arcgis` |
| `ca-ns-nspower` | Nova Scotia Power | `CA-NS` | `ifactor-stormcenter` |
| `ca-pe-maritimeelectric` | Maritime Electric | `CA-PE` | `arcgis-featureserver` |
| `ca-nl-newfoundlandpower` | Newfoundland Power | `CA-NL` | `arcgis-featureserver` |

## Expanding Globally

1. **KUBRA Storm Center V2 utilities** (100+ North American utilities): instantiate `new KubraAdapter({ utility_id, utility_name, country, region, instanceId, viewId })`.
2. **Esri ArcGIS FeatureServer utilities** (global): instantiate `new ArcGisAdapter({ ..., featureLayerUrl, fields })` or multi-layer `layers: [...]`.
3. **Legacy iFactor Storm Center utilities**: instantiate `new IFactorStormCenterAdapter({ ..., intervalDataBaseUrl, bbox })`.
4. **Custom REST/XML/GeoJSON feeds**: implement `OutageAdapter` in `etl/adapters/`.
5. Create a country file (e.g. `etl/registry/us.ts`, `etl/registry/uk.ts`) and register it in `etl/registry/index.ts`.

## Service territories (optional coverage polygons)

Adapters may implement `fetchCoverageArea(cacheDir)`. After each cycle the CLI calls it for the selected adapters and writes the polygons to `<out>/service-territories.geojson` (a FeatureCollection of MultiPolygons). The adapter caches the download under `<out>/.cache/` and refreshes it at most once per day; the polygons are deliberately not embedded in `outages-latest.*` or the last-good snapshots. Currently implemented by `ch-bkw` (BKW Energie AG, Switzerland, ~2.2 MB). Not published to Bunny by default.

## Upcoming planned outages in `by_utility`

Each `by_utility` row in `outages-summary.json`, `outages-latest.json`, and `/api/summary` may include `upcoming_planned_outages` and `upcoming_planned_customers`. These describe planned outages whose reliable start time is still in the future. They are separate from active counts: they are not added to `outages_count`, `customers_out`, or the active regional and global totals.

Both fields are omitted when the row has no upcoming planned outages. When there are upcoming outages, both fields are present; `upcoming_planned_customers` is `0` if the provider did not report any affected customers, matching the source snapshot.

- **Single-utility rows** copy the counts from their utility snapshot, including carried-forward data. A carried-forward direct snapshot that was replaced by an ODIN fallback does not publish its stale upcoming counts in `by_utility`.
- **CalOES and ODIN** split into sub-utility rows. Each sub-utility receives only the upcoming outages whose `utility_id` matches it. ODIN fallback records are included only when the corresponding direct feed did not succeed, following the same fallback rule as active outages.
- **Pepco** splits into Maryland and the District of Columbia. Each jurisdiction row receives only the upcoming outages in that jurisdiction.
- No additional rows are created solely for upcoming outages. If CalOES or ODIN has upcoming outages for a sub-utility that has no row (for example, an ODIN utility with no active outages), those counts remain in the full feed's `utilities` entry for the parent source feed in `outages-latest.json`.

`outages-latest.json` already carried these counts in its `utilities` list. The compact `utilities` status list in `outages-summary.json` does not duplicate them. Regional and county aggregates, history, and incident-level outputs (GeoJSON, CSV, NDJSON, PMTiles) are unchanged. The summary continues to exclude incidents and county polygons.

Test: `npx tsx etl/utils/upcoming-planned-breakdown.selftest.ts`
