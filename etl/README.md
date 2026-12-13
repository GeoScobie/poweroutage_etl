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

Adapters may implement \`fetchCoverageArea(cacheDir)\`. After each cycle the CLI calls it for the selected adapters and writes the polygons to \`<out>/service-territories.geojson\` (a FeatureCollection of MultiPolygons). The adapter caches the download under \`<out>/.cache/\` and refreshes it at most once per day; the polygons are deliberately not embedded in \`outages-latest.*\` or the last-good snapshots. Currently implemented by \`ch-bkw\` (BKW Energie AG, Switzerland, ~2.2 MB). Not published to Bunny by default.
