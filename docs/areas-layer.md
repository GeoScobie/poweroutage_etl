# County / sub-county areas layer

Choropleth of live outages by administrative area, built from OpenStreetMap admin boundaries.

Attribution: **© OpenStreetMap contributors** (data under the ODbL, https://www.openstreetmap.org/copyright).

## Design

Geometry almost never changes, so it is split from the live numbers:

| File (Bunny \`poweroutage/\`) | Built | Content |
| --- | --- | --- |
| \`areas-boundaries.pmtiles\` | Once, offline (\`npm run areas:build\`), re-published only when rebuilt | Static OSM polygons, layers \`counties\` and \`subcounties\` |
| \`outages-areas.json\` | Every cycle | Small stats object keyed by \`area_key\` |

Each cycle the ETL loads \`output/.areas/areas-join.json.gz\` (a slim copy of the boundaries with geometry simplified to ~200 m, used only for point-in-polygon), joins the summary's \`by_county\` rows to polygons by name + region, and writes \`outages-areas.json\`. It does **not** rebuild tiles. If neither \`areas-join.json.gz\` nor \`areas-boundaries.json.gz\` exists, the cycle logs a skip and carries on; nothing fails.

Local-only file: \`output/outages-areas-match.json\` (match report, not published).

Set \`AREAS_LAYER=0\` to disable the per-cycle step.

## Building the static boundaries

\`\`\`bash
cd /opt/disasterdb_ETL/poweroutage
NODE_OPTIONS=--max-old-space-size=9000 npm run areas:build
\`\`\`

Downloads \`boundary=administrative\` relations from the Overpass API (cached in \`/tmp/poweroutage-areas-build\`, so a rerun does not download again), and writes to \`output/.areas/\`:

- \`areas-boundaries.json.gz\` full-resolution artifact
- \`areas-join.json.gz\` slim join index used every cycle
- \`areas-boundaries.pmtiles\` static tiles
- \`areas-boundaries.pmtiles.manifest.json\` local manifest with the tiles' SHA-256, size, modification time and build time (not uploaded)

The build peaked at about 8.6 GB RSS on the build machine (use a heap of about 9 GB) and takes roughly 20-40 minutes on the first run (Overpass rate limits add retries). Tiles are spooled to a temp directory under the OS temp dir while the archive is assembled. On later cycles the ETL copies \`output/.areas/areas-boundaries.pmtiles\` into \`output/\` when it is new or changed, and the Bunny publisher uploads it.

Options: \`--cache=DIR\`, \`--out=DIR\`, \`--only=US,CA\`, \`--no-tiles\`.

## Publishing the static boundaries

The boundaries are stored once on Bunny at \`poweroutage/areas-boundaries.pmtiles\`. \`STATIC_FILES\` in \`etl/sinks/bunnyPublish.ts\` lists these files.

- Each cycle stages the local copy only if the built file changed. Otherwise staging compares file metadata and reads only the small \`output/.state/areas-boundaries-sync.json\`.
- The publisher checks the file size, modification time and inode against \`output/.state/bunny-static.json\`. If unchanged, it does not read, hash, copy, upload or purge the tiles, and logs \`[bunny] static areas-boundaries.pmtiles unchanged (no upload/purge)\`. The CDN and its cached tile data stay warm.
- After \`npm run areas:build\`, the next cycle streams the new file to Bunny with the SHA-256 from the build manifest as the \`Checksum\` header, then purges the CDN URL immediately. The upload timeout is 30 minutes per attempt. Files from older builds without a valid manifest are hashed as a stream only when needed.
- If the rebuilt content is identical, or the host is upgrading from the previous checksum-only cache and the content was already uploaded, nothing is uploaded or purged.
- A failed upload is retried on the next cycle. If the purge itself fails, later cycles retry only that purge, without re-uploading.
- Mutable non-JSON files (outage and changes PMTiles, GeoJSON, NDJSON, CSV and RSS) are still purged every cycle.

The app loads \`https://geocolour.b-cdn.net/poweroutage/areas-boundaries.pmtiles\` (or the same path on the other CDN host) and keeps using that URL. It changes only after a manual rebuild, followed by one upload and one purge. The app only needs to refresh \`outages-areas.json\` every cycle.

Deploy, then build once (about 9 GB of free RAM is needed for the build):

\`\`\`bash
cd /opt/disasterdb_ETL/poweroutage && git pull --ff-only && sudo systemctl restart poweroutage-etl
free -g
cd /opt/disasterdb_ETL/poweroutage && NODE_OPTIONS=--max-old-space-size=9000 npm run areas:build
\`\`\`

## Tile layers and zooms

| Layer | Zooms in archive | Suggested display | Content |
| --- | --- | --- | --- |
| \`counties\` | z4-10 | z4/5 to ~8, then hand over to sub-counties | County-level units |
| \`subcounties\` | z8-12 | z8 and above (overzooms past 12) | Sub-county units |

Admin levels per country:

| Country | counties | subcounties |
| --- | --- | --- |
| US (incl. PR municipios, VI districts, GU villages) | L6 (+ DC, L4) | L7 county subdivisions, L8 cities/towns |
| CA | L5/L6 census divisions | L8 census subdivisions |
| AU | L6 LGAs | L9 suburbs/localities |
| NZ | L6 territorial authorities | L8 Auckland local boards |
| BR | L8 municipios | - |
| GB | L6 | L8 |
| IE | L6 | L7 |
| ES, IT, FR, DE | L6 | L8 |
| PL | L6 | L7 |
| NL, FI | L8 | - |
| RO | L4 | L8 |
| JP | L7 cities/towns/villages | - |
| AR | L5 partidos/departamentos | L8 |

### Feature properties (both layers)

| Property | Type | Meaning |
| --- | --- | --- |
| \`area_key\` | string | Join key, see below. Use as \`promoteId\`. |
| \`id\` | string | Human id \`<country>:<region>:<normalized name>\`, e.g. \`US:US-NY:erie\` |
| \`name\` | string | OSM name |
| \`country\` | string | ISO 3166-1 alpha-2 used by the ETL |
| \`region\` | string | ETL region code (ISO 3166-2 where OSM has it, else \`<CC>-ALL\`) |
| \`admin_level\` | number | OSM admin_level |
| \`tier\` | string | \`county\` or \`subcounty\` |
| \`osm_id\` | number | OSM relation id |

## Feature-id scheme

\`area_key = "<c|s>:<country>:<osm relation id>"\`, e.g. \`c:US:1800060\` (DuPage County) or \`s:US:...\`. \`c\` = counties layer, \`s\` = subcounties layer. Stable across rebuilds as long as the OSM relation id is stable.

## outages-areas.json

\`\`\`json
{
  "generated_at": "2026-12-29T21:40:00.000Z",
  "boundaries_built_at": "2026-12-29T21:11:12.141Z",
  "attribution": "© OpenStreetMap contributors; utility outage maps aggregated by DisasterDB (poweroutagemap.live)",
  "key": "area_key",
  "geometry": "poweroutage/areas-boundaries.pmtiles",
  "fields": ["id", "customers_out", "customers_tracked", "pct_out", "outage_count", "utilities", "rollup_customers_out"],
  "default": [null, 0, null, null, 0, "", 0],
  "stats": {
    "c:US:1800060": ["US:US-IL:dupage", 4, 369825, 0.0011, 1, "ComEd", 4],
    "s:US:123": ["US:US-CA:altadena", 20, null, null, 2, "SCE"]
  },
  "match": { "total_areas": 4359, "matched_areas": 3264, "total_customers_out": 703552, "matched_customers_out": 529846 }
}
\`\`\`

- Only polygons with something to show are listed. A polygon missing from \`stats\` has 0 customers out (use \`default\`).
- \`customers_out\` is the sum of matched \`by_county\` rows for that polygon.
- \`rollup_customers_out\` (counties only) = the county's own customers plus sub-county rows located inside it, without double counting a utility that already reports the county directly. Use it for the county choropleth; use \`customers_out\` for sub-counties.
- \`pct_out\` is null when customers served is unknown.

## MapLibre example

\`\`\`js
const BASE = 'https://geocolour.b-cdn.net/poweroutage';

map.addSource('areas', {
  type: 'vector',
  url: 'pmtiles://' + BASE + '/areas-boundaries.pmtiles',
  attribution: '© OpenStreetMap contributors',
  promoteId: { counties: 'area_key', subcounties: 'area_key' },
});

map.addLayer({
  id: 'areas-counties-fill',
  type: 'fill',
  source: 'areas',
  'source-layer': 'counties',
  minzoom: 4,
  maxzoom: 8,
  paint: {
    'fill-color': ['interpolate', ['linear'], ['coalesce', ['feature-state', 'rollup'], 0],
      0, 'rgba(0,0,0,0)', 1, '#fee8c8', 100, '#fdbb84', 1000, '#e34a33', 10000, '#b30000'],
    'fill-opacity': 0.7,
  },
});
map.addLayer({
  id: 'areas-counties-line', type: 'line', source: 'areas', 'source-layer': 'counties',
  minzoom: 4, maxzoom: 8, paint: { 'line-color': '#555', 'line-width': 0.5 },
});
map.addLayer({
  id: 'areas-subcounties-fill',
  type: 'fill',
  source: 'areas',
  'source-layer': 'subcounties',
  minzoom: 8,
  paint: {
    'fill-color': ['interpolate', ['linear'], ['coalesce', ['feature-state', 'out'], 0],
      0, 'rgba(0,0,0,0)', 1, '#fee8c8', 50, '#fdbb84', 500, '#e34a33', 5000, '#b30000'],
    'fill-opacity': 0.7,
  },
});

async function refreshAreaStats() {
  const res = await fetch(BASE + '/outages-areas.json', { cache: 'no-cache' });
  const doc = await res.json();
  for (const layer of ['counties', 'subcounties']) map.removeFeatureState({ source: 'areas', sourceLayer: layer });
  for (const [key, row] of Object.entries(doc.stats)) {
    const sourceLayer = key.startsWith('c:') ? 'counties' : 'subcounties';
    map.setFeatureState({ source: 'areas', sourceLayer, id: key }, {
      out: row[1],
      pct: row[3],
      rollup: row.length > 6 && row[6] != null ? row[6] : row[1],
    });
  }
}
map.on('load', refreshAreaStats);
setInterval(refreshAreaStats, 5 * 60 * 1000);
\`\`\`

Register the PMTiles protocol once: \`maplibregl.addProtocol('pmtiles', protocol.tile)\` (from the \`pmtiles\` package).

## Outlines from the DisasterDB OSM PMTiles (R2)

The R2 Protomaps basemap (\`disasterdb-planet-z12\` / \`z15\`, schema 4.15.2) has a \`boundaries\` layer, but its features are **lines only** (verified by decoding tiles: every \`boundaries\` feature is a LineString). It carries \`kind\` (\`country\`, \`region\`, \`county\`, \`locality\`, ...) and \`kind_detail\` (OSM admin_level), but no names or ids, so it cannot be shaded by outage numbers and cannot be joined to \`outages-areas.json\`.

Use it for outlines only, with the fills from \`areas-boundaries.pmtiles\` underneath:

\`\`\`js
// county outlines
{ id: 'osm-county-lines', type: 'line', source: 'basemap', 'source-layer': 'boundaries', minzoom: 5,
  filter: ['==', ['get', 'kind'], 'county'], paint: { 'line-color': '#444', 'line-width': 0.6 } }
// sub-county outlines
{ id: 'osm-subcounty-lines', type: 'line', source: 'basemap', 'source-layer': 'boundaries', minzoom: 8,
  filter: ['==', ['get', 'kind'], 'locality'], paint: { 'line-color': '#666', 'line-width': 0.4 } }
\`\`\`

If the outlines come from the basemap, set the \`areas-*-line\` layers above to hidden, or keep them as a fallback where the basemap is not loaded. The fills must come from \`areas-boundaries.pmtiles\`.

## Matching

Rows from \`by_county\` are matched to polygons in the same country by, in order: exact normalized name within the region, loose key (drops "County", "Parish", "City of", "Municipality of", expands St./Saint), spacing-insensitive key that keeps particles ("DU Page" = "DuPage", "LA Salle" = "LaSalle"), leading-article stripping ("Hospitalet de Llobregat" = "l'Hospitalet de Llobregat"), and a small alias table ("St. Thomas" = "Saint Thomas - Saint John District"). When several polygons share a name, the row's location picks the one containing it, else the nearest. A row whose region disagrees is accepted only if its location falls inside exactly one same-named polygon (Idaho counties reported under US-WA). Region code aliases: \`AR-BA\` = \`AR-B\`.

Utility rows do not carry FIPS codes, so FIPS is not used for the join.

Norway is not in the boundary build yet.

Rows that are not administrative areas (utility operating regions such as "VA County" or "Shenandoah Valley / Western Piedmont County", state-wide rows such as "New Jersey", street or neighbourhood names) stay unmatched by design; sub-county rows that do not match still roll up into the county containing their location.
