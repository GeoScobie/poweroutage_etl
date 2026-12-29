# Global Power Outage ETL: Deployment & Operations Handoff

**Project:** DisasterDB / `poweroutagemap.live`
**Target server:** `ns566073`
**Target directory:** `/opt/disasterdb_ETL/poweroutage` (the directory name stays `poweroutage` even though the repo is `poweroutage_etl`)
**Systemd service:** `poweroutage-etl` (5-minute polling daemon, `--watch=300`)
**GitHub repo:** https://github.com/GeoScobie/poweroutage_etl (`main`)

There is no GitHub Actions workflow in this repo. Deploys are done by hand on `ns566073` (see section 4).

---

## 1. Phase 1 status: complete

Phase 1 (minified outputs plus a lightweight summary feed) is fully landed on `main`:

- `outages-latest.json` and `outages-latest.geojson` are **minified by default**.
- `run.ts` calls `writeSummaryOutput(feed, outDir)` right after `writeFeedOutputs` and logs the written path. This writes `outages-summary.json`: `generated_at`, `duration_ms`, `totals`, `by_region`, `by_county` (geometry removed), `by_utility`, and a per-utility status list. It contains no incidents or polygons.
- `bunnyPublish.ts` uploads `outages-summary.json` to `poweroutage/outages-summary.json` with `Content-Type: application/json; charset=utf-8`, after the `outages-latest.*` files.
- The existing `outages-latest.{json,geojson,ndjson,csv}` files keep the same names and schema.

Relevant commits: `35601cd` (writers), `cc984c3` (Bunny summary upload), `1eba62cf` (run.ts calls `writeSummaryOutput`).

---

## 2. Coverage (from `etl/registry/` on `main`)

`npm run etl:list` prints the live registry. It currently has **87 registered feeds**, or **90** when `JAPAN_EGRESS_PROXY_URL` is set.

**Canada: 16** (all 10 provinces; the territories YT, NT and NU are not covered)
- BC: BC Hydro, FortisBC Electric
- AB: ENMAX Power, FortisAlberta, EPCOR
- SK: SaskPower
- MB: Manitoba Hydro
- ON: Hydro One, Toronto Hydro, Hydro Ottawa, Alectra Utilities
- QC: Hydro-Québec
- NB: NB Power
- NS: Nova Scotia Power
- PE: Maritime Electric
- NL: Newfoundland Power

**United States: 40**
- CA: PG&E, San Diego Gas & Electric (direct feeds; SCE, SMUD and LADWP are not covered)
- TX: Oncor, AEP Texas, CPS Energy, Austin Energy, Entergy Texas, TNMP, CenterPoint Energy
- NY: Con Edison, PSEG Long Island, Central Hudson
- MA (plus CT/NH): Eversource
- NJ: PSE&G, JCP&L
- PA: FirstEnergy Pennsylvania
- RI: Rhode Island Energy
- GA: Georgia Power
- VA: Dominion Energy
- AL: Alabama Power
- MS: Mississippi Power
- FL: OUC Orlando
- WV: Appalachian Power
- MD/WV: FirstEnergy MD/WV (Mon Power & Potomac Edison)
- MI: Consumers Energy
- OH: FirstEnergy Ohio, AEP Ohio
- IN: Indiana Michigan Power
- MO: Ameren
- KS: Evergy
- KY: LG&E and KU, Kentucky Power
- LA: SWEPCO
- OK: OG&E, PSO Oklahoma
- WA: Puget Sound Energy
- HI: Hawaiian Electric
- PR: LUMA Energy
- VI: VIWAPA
- Multi-state: ODIN / ORNL (US co-ops, munis and regional IOUs)

**International: 31** (34 with the Japan proxy)
- UK (GB): UK Power Networks, National Grid Electricity Distribution, Northern Powergrid
- Ireland: ESB Networks
- Netherlands: Liander
- Poland: Monitor OSD Polska (PGE / TAURON / ENERGA / ENEA / Stoen)
- Romania: Rețele Electrice
- France: Enedis (160 largest communes)
- Spain: e-distribución (Endesa), E-Redes (EDP Spain)
- Italy: e-distribuzione (Enel), Edyna (Alto Adige)
- Switzerland: BKW Energie AG
- Norway: Elvia
- Australia: Energex (QLD), CitiPower & Powercor (VIC), AusNet Services (VIC), Western Power (WA), Ausgrid (NSW), Endeavour Energy (NSW)
- Brazil: CEMIG (Minas Gerais), Copel (Paraná)
- Argentina: Edesur, Edenor (Buenos Aires)
- Japan, always on: Hokkaido (HEPCO), Tohoku, Hokuriku (Rikuden), Kansai (KEPCO), Chugoku (Energia), Shikoku (Yonden), Kyushu (Kyuden)
- Japan, **only when `JAPAN_EGRESS_PROXY_URL` is set**: TEPCO Power Grid (Kanto), Chubu, Okinawa. Without the proxy these three are not registered, and the coverage report shows JP-KT, JP-CB and JP-OK as uncovered.

**Not registered / disabled:**
- The statewide California **Cal OES** adapter (`etl/adapters/cal-oes.ts`) is still in the repo but is **not registered**. It was replaced by the direct PG&E and SDG&E adapters (`bf935a2`).
- New Zealand is listed as uncovered in the coverage report, and no NZ adapter exists.

Run `npx tsx etl/run.ts --coverage` for per-region status and known gaps.

**Resilience:**
- Atomic output writes: each file is written to a `.tmp` file and then `rename()`d.
- 30-minute per-utility carry-forward: last-good snapshots are kept in `output/.last-good/<utility_id>.json` and reused (`status: "partial"`) on transient errors.
- Overlap protection in watch mode, plus a single-line `[etl] cycle=... publish=ok ...` log per cycle.

---

## 3. Environment variables (names only)

The service reads `/opt/disasterdb_ETL/poweroutage/.env` (`EnvironmentFile=-` in the unit). None of these are required for a basic run.

| Variable | Purpose |
| --- | --- |
| `BUNNY_STORAGE_ZONE` | Bunny Storage zone. Both this and the API key must be set, or the Bunny upload is skipped (`[bunny] not configured, skipping`). |
| `BUNNY_STORAGE_API_KEY` | Bunny Storage access key. |
| `BUNNY_STORAGE_REGION` | Bunny storage region code (defaults to `ny`). |
| `JAPAN_EGRESS_PROXY_URL` | Optional Japan egress proxy. Setting it registers TEPCO, Chubu and Okinawa. |
| `JAPAN_EGRESS_PROXY_ALL_JP` | Optional. Set to `true` to route all Japanese utilities through the proxy. |
| `WARP_PROXY_URL` | Optional fallback proxy for utilities whose WAF blocks datacenter IPs (for example CEMIG). |
| `POWEROUTAGE_REGION_BASE_URL` | Optional. Base URL for RSS item links in `feed.xml` (defaults to `https://poweroutagemap.live/region/`). |
| `BUNNY_API_KEY` | **Phase 4, optional.** Bunny account API key, used only for CDN purge. Without it no purge is attempted. |
| `BUNNY_CDN_HOSTNAME` | **Phase 4, optional.** CDN hostname (no scheme). May be a comma-separated list, for example `geocolour.b-cdn.net,weatherlive.b-cdn.net`, to purge every listed host. When set together with an account key, uploaded JSON files are purged by URL, and every mutable non-JSON file present locally (`.pmtiles`, `.geojson`, `.ndjson`, `.csv`, `feed.xml`) is purged by URL on every run, even when skip-unchanged did not re-upload it. Static files (`areas-boundaries.pmtiles`) are purged only after they are uploaded. |
| `BUNNY_ACCOUNT_API_KEY` | **Optional alias** for `BUNNY_API_KEY`. Used only when `BUNNY_API_KEY` is empty. |
| `BUNNY_PULL_ZONE_ID` | **Phase 4, optional.** Used only when `BUNNY_API_KEY` is set and `BUNNY_CDN_HOSTNAME` is not: the whole pull zone is purged once per run, and only if at least one file was uploaded. |

`.env.example` also lists `GEMINI_API_KEY`, `APP_URL` and `BUNNY_CDN_PULL_ZONE_URL`. The ETL code does not read them. Never commit `.env` or print its values.

When storage is configured but CDN purge is not (no account key, or a key without `BUNNY_CDN_HOSTNAME` and without `BUNNY_PULL_ZONE_ID`), each run logs one warning: `[bunny] WARNING: CDN purge not configured: ...`.

---

## 4. Deploy on `ns566073`

```bash
cd /opt/disasterdb_ETL/poweroutage

# 1. Check the remote points at poweroutage_etl
git remote -v
# If it shows a different repo (for example .../GeoScobie/poweroutage.git), fix it:
#   git remote set-url origin https://github.com/GeoScobie/poweroutage_etl.git

# 2. Record the current commit for rollback
git rev-parse HEAD

# 3. Update, install, restart
git pull --ff-only
npm install
sudo systemctl restart poweroutage-etl
```

**esbuild / Vite peer dependency:** `9f423a9` bumps `esbuild` from `^0.25.0` to `^0.28.0`, and `61a0fdb` refreshes `bun.lock` to match. Before that bump, `npm install` failed with `ERESOLVE` because Vite 8.4.x needs esbuild `^0.27 || ^0.28`. A plain `npm install` (no `--legacy-peer-deps`) should now succeed. The repo tracks `bun.lock` only; there is no `package-lock.json`.

If `git pull --ff-only` refuses because the local history has diverged, stop and investigate. Do not force or hard-reset the checkout.

### Verify

```bash
journalctl -u poweroutage-etl --since "5 min ago" --no-pager | grep -E '\[ETL\]|\[bunny\]|\[etl\]|\[pmtiles\]|\[history\]'
ls -lh output/outages-latest.json output/outages-latest.geojson output/outages-summary.json output/outages-latest.pmtiles output/outages-changes.json
```

Expect:
- `[ETL] Wrote 4 file(s):` followed by the four `outages-latest.*` paths and a line ending in `output/outages-summary.json`.
- `[history] changes=N hourlyUpdated=true/false`
- `[pmtiles] wrote N tiles (M points, B bytes) -> .../outages-latest.pmtiles`
- `[bunny] uploaded ...` or `[bunny] skip unchanged ...` for each file (only if Bunny is configured).
- The `[etl] cycle=... publish=ok utilities=N/N ...` line, about every 5 minutes.

### Rollback

```bash
cd /opt/disasterdb_ETL/poweroutage
git checkout <previous-sha>     # the SHA recorded before the pull
npm install
sudo systemctl restart poweroutage-etl
journalctl -u poweroutage-etl -n 50 --no-pager
```

The checkout is then on a detached HEAD. To go back to normal tracking, run `git checkout main` before the next deploy. The pre-Phase 1 commit is `638560b`.

---

## 5. Output artifacts (what each file contains)

All public files are published under the Bunny Storage prefix `poweroutage/` and are available at:

```
https://<your-cdn-hostname>/poweroutage/<filename>
```

| Local file | Bunny path | Size (typical) | Purpose & contents |
| --- | --- | --- | --- |
| `output/outages-latest.json` | `poweroutage/outages-latest.json` | ~13 MB | **Full ConsolidatedFeed** (minified JSON). Complete live snapshot: `generated_at`, `totals`, `by_region`, `by_county` (with geometry), `by_utility`, full `outages` array of individual incidents, and `utilities` status list. Backwards-compatible with existing consumers. |
| `output/outages-latest.geojson` | `poweroutage/outages-latest.geojson` | ~5 MB | RFC 7946 FeatureCollection of all outage points (and any polygons). Minified. Each feature has properties matching the incident schema. |
| `output/outages-latest.ndjson` | `poweroutage/outages-latest.ndjson` | ~4.6 MB | Line-delimited JSON of individual outage incidents (one incident per line). |
| `output/outages-latest.csv` | `poweroutage/outages-latest.csv` | ~1.4 MB | Flat tabular export of incidents (CSV). |
| `output/outages-summary.json` | `poweroutage/outages-summary.json` | ~8 MB | **Phase 1 lightweight summary.** Totals, `by_region`, `by_county` (geometry stripped), `by_utility`, and utility status. No individual incidents or polygons. Ideal for charts and dashboards. |
| `output/outages-changes.json` | `poweroutage/outages-changes.json` | ~50 KB | **Phase 2 change log for ChangeToaster.** Rolling ring buffer of the last 250 significant change events. Each event has `ts`, `type` (`new`/`restored`), `level` (`county`/`region`), `id`, `name`, `delta`, and a human-readable `message`. Only written when a county changes by ≥25 customers or a region by ≥50. The frontend toaster should poll this file. |
| `output/outages-latest.pmtiles` | `poweroutage/outages-latest.pmtiles` | ~3.5 MB | **Phase 3 PMTiles v3 vector tiles.** Static archive of MVT tiles (layer `outages`) containing outage points, zoom 0–12. Fields: `id`, `utility_id`, `utility_name`, `country`, `region`, `customers_affected`, `outage_type`, `cause_category`, `start_time`. Full rebuild every cycle. Consumed by MapLibre via `pmtiles://` protocol. |
| `output/history/hourly-latest.json` | `poweroutage/history/hourly-latest.json` | varies | **Phase 2 hourly rollups.** Array of the last 720 hours (30 days) of global/country/region totals. Each entry has `hour`, `totals`, `by_country`, and `by_region`. |
| `output/history/` (local only) | not uploaded | — | Append-only NDJSON archives: `history/hourly/YYYY-MM-DD.ndjson` and `history/changes/YYYY-MM-DD.ndjson`. Permanent local history; never uploaded to Bunny. |
| `output/service-territories.geojson` | not uploaded | — | Optional service-territory polygons (when an adapter implements `fetchCoverageArea`, e.g. BKW). |
| `output/.last-good/*.json` | not uploaded | — | 30-minute per-utility carry-forward cache (internal). |
| `output/areas-boundaries.pmtiles` | `poweroutage/areas-boundaries.pmtiles` | ~246 MB | **Static OSM county and sub-county boundaries.** Built manually with `npm run areas:build`; uploaded and purged only when changed. The app links to this fixed path. |
| `output/outages-areas.json` | `poweroutage/outages-areas.json` | ~275 KB | Live outage stats per area, written every cycle and joined by the app to the static boundaries. |
| `output/.areas/` and `output/areas-boundaries.pmtiles.manifest.json` | not uploaded | — | Local boundary build artifacts and the SHA-256 manifest written by `npm run areas:build`. |
| `output/.state/` | not uploaded | — | Internal state: `prev-snapshot.json` (for change detection) and `bunny-checksums.json` (for skip-unchanged), `bunny-static.json` and `areas-boundaries-sync.json` (static boundary fingerprints). |

### ChangeToaster notes

The toaster (or any frontend toast/notification UI) should poll:

```
https://<your-cdn-hostname>/poweroutage/outages-changes.json
```

Example event shape:

```json
{
  "ts": "2026-12-14T17:29:05.000Z",
  "type": "new",
  "level": "county",
  "id": "US-TX-Harris",
  "name": "Harris County",
  "region": "TX",
  "country": "US",
  "delta": 1250,
  "message": "1,250 new customers out in Harris County, TX"
}
```

The file is a JSON array of the most recent events (newest first), capped at 250. It is only created/updated when significant deltas occur; otherwise the previous version remains.

With `--country=<one country>`, the `outages-latest.*` files are named `outages-<cc>-latest.*`. The summary, changes, pmtiles, and history files keep fixed names. The systemd service runs with no country filter (global).


## Public CDN artifacts (Bunny)

All files are under the `poweroutage/` prefix. Public URL pattern: `https://<cdn-hostname>/poweroutage/<file>`

| File | Size (typical) | Purpose | Contents / Notes |
|------|----------------|---------|------------------|
| outages-latest.json | ~13 MB | Full feed | Complete ConsolidatedFeed (minified). All outages, utilities, totals, by_region, by_county, etc. |
| outages-latest.geojson | ~5 MB | Map GeoJSON | RFC 7946 FeatureCollection of outage points (and polygons if present). Minified. |
| outages-latest.ndjson | ~4.6 MB | Streaming | One outage per line. |
| outages-latest.csv | ~1.4 MB | Tabular export | Flat CSV of outages. |
| outages-summary.json | ~8 MB | Lightweight summary | Totals, by_region, by_county (no geometry), by_utility, utility status. No individual incidents. |
| outages-changes.json | ~50 KB | **Change toaster** | Rolling array (max 250) of significant change events. Only written when county delta ≥25 or region delta ≥50. Schema: `{ts, type: 'new'\|'restored'\|'delta', level: 'county'\|'region', id, name, region, country, delta, message}` (`region` and `country` are optional). Poll this for the toaster. 404 until first significant change. |
| outages-latest.pmtiles | ~3.5 MB | Vector tiles | PMTiles v3, layer `outages`, zoom 0–12, points only. MVT gzip. |
| history/hourly-latest.json | small | Hourly rollups | Array of last 720 hours (30 days) of global (`totals`), country (`by_country`) and region (`by_region`) totals for charts. Newest hour first. |
| history/ | folder | Local archives only | Not uploaded. Contains daily NDJSON archives of hourly and changes. |

### Change toaster endpoint
- URL: `https://<cdn-hostname>/poweroutage/outages-changes.json`
- Poll every 30–60s.
- Returns a JSON array of recent significant events (newest first).
- Empty or 404 until the first cycle that detects a meaningful delta.


## Change feeds: 24h, 7d and RSS

Written every cycle by `etl/sinks/changeFeeds.ts`, called from `history.ts` right after `outages-changes.json` is updated. Best-effort: a failure is logged as `[changes] feeds failed: ...` and never breaks earlier outputs. All four public files are uploaded to Bunny under `poweroutage/` every cycle.

| File | Bunny path | Purpose |
| --- | --- | --- |
| `changes-24h.json` | `poweroutage/changes-24h.json` | Every change with `ts` in the last 24 h, newest first, same schema as `outages-changes.json`. |
| `changes-1h-rollup.json` | `poweroutage/changes-1h-rollup.json` | Same shape as `changes-24h-rollup.json`, with `window_hours: 1`: `by_region`, `by_county`, `by_utility`, `by_utility_method`, `by_utility_since`. |
| `changes-24h-rollup.json` | `poweroutage/changes-24h-rollup.json` | `{ generated_at, window_hours, by_region, by_county }`. Each row has `newly_out`, `restored` and `net` for the last 24 h. |
| `changes-7d-rollup.json` | `poweroutage/changes-7d-rollup.json` | `{ generated_at, window_days, by_day_region, by_county }`. `by_day_region` rows are `{ date, region, newly_out, restored, net }` per UTC day and region, newest day first. `by_county` holds county totals over the 7 days. |
| `feed.xml` | `poweroutage/feed.xml` | RSS 2.0 of the latest 100 changes. Item title = event `message`; description = message plus `(delta: N)`; link = region page; `pubDate` and `guid` included. |
| `changes-archive/YYYY-MM-DD.json` | not uploaded | One file per UTC day of changes, kept 14 days (local only). |
| `.state/change-log.json` | not uploaded | Persisted change log that feeds the files above. |

Endpoints:
- 24h: `https://<cdn-hostname>/poweroutage/changes-24h.json` and `https://<cdn-hostname>/poweroutage/changes-24h-rollup.json`
- 1h: `https://<cdn-hostname>/poweroutage/changes-1h-rollup.json`
- 7d: `https://<cdn-hostname>/poweroutage/changes-7d-rollup.json`
- RSS: `https://<cdn-hostname>/poweroutage/feed.xml`

Notes:
- **Source:** `outages-changes.json` is a 250-entry ring buffer, which can be too small to cover 24 h or 7 days. The feeds therefore use the persisted log `output/.state/change-log.json`, which keeps 14 days of events. On first use it is seeded from the existing `outages-changes.json`.
- **Math:** from each event's `delta` (customers out): `newly_out` = `delta` when positive, `restored` = `-delta` when negative, `net` = `newly_out - restored`. Only region-level events feed region rows and only county-level events feed county rows, so regions are not double counted by their counties.
- **RSS link:** `${POWEROUTAGE_REGION_BASE_URL || 'https://poweroutagemap.live/region/'}` + `encodeURIComponent(event.id || event.region || '')`.
- **Env var (optional):** `POWEROUTAGE_REGION_BASE_URL`, the base URL for RSS item links.
- **Filter caveat:** like `outages-changes.json`, the change log is shared by the output directory. Running different `--country` / `--utility` filters into the same `outDir` records the filter switch as changes.

## PMTiles status

`etl/sinks/pmtiles.ts` on `main` is the Phase 3 writer from `62f2f76`: single layer `outages` (points), zoom 0–12, full rebuild each cycle. The planned multi-layer upgrade (outage_areas polygons, counties, regions, max zoom 8, incremental tile cache) is **pending the upgrade file** and is not live.

---

## 6. Useful checks

```bash
# Watch cycle summaries
journalctl -u poweroutage-etl -f | grep -E '\[etl\]|\[ETL\]|\[bunny\]|\[pmtiles\]|\[history\]'

# Errors or carry-forwards in the last 30 minutes
journalctl -u poweroutage-etl --since "30 minutes ago" | grep -iE '\[ERR\]|\[CF \]|failed|timeout'

# List registered utilities / coverage
npm run etl:list
npx tsx etl/run.ts --coverage
```

---

## 7. First-time install and scheduler options

These are only needed on a fresh host. Routine deploys use section 4.

```bash
sudo mkdir -p /opt/disasterdb_ETL
sudo chown "$USER:$USER" /opt/disasterdb_ETL
cd /opt/disasterdb_ETL
git clone https://github.com/GeoScobie/poweroutage_etl.git poweroutage
cd poweroutage
npm install                      # Node 20+
cp .env.example .env             # optional: Bunny and proxy settings
npx tsx etl/run.ts --out=./output --format=json,geojson,ndjson,csv
ls -lh output/
```

- **Recommended:** the systemd daemon `deploy/poweroutage-etl.service` (`sudo systemctl enable --now poweroutage-etl`).
- **Alternative:** the systemd timer `deploy/poweroutage-etl-oneshot.service` plus `deploy/poweroutage-etl.timer`.
- **Alternative:** cron with `flock`:
  `*/5 * * * * flock -n /tmp/poweroutage-etl.lock bash -lc 'cd /opt/disasterdb_ETL/poweroutage && npx tsx etl/run.ts --out=/opt/disasterdb_ETL/poweroutage/output --format=json,geojson,ndjson,csv >> /var/log/poweroutage-etl.log 2>&1'`
- `deploy/install.sh [dir]` installs dependencies, runs one smoke cycle and installs the daemon unit.

---

## 8. Japan egress proxy (optional)

TEPCO, Chubu and Okinawa geo-block non-Japanese IPs (HTTP 403). They are registered only when `JAPAN_EGRESS_PROXY_URL` points at a proxy with a **Japanese exit**. See `deploy/PROXY_EGRESS.md` for setup options.

Caveat: free Cloudflare WARP exits at the nearest Cloudflare location, so on a non-Japanese server it usually does not give a Japanese exit, and those three feeds can still return 403.

Test with: `npx tsx etl/run.ts --country=JP --coverage`

---

## 9. Phases 2 to 4

- **Phase 2 (on `main`):** `etl/sinks/history.ts` writes `outages-changes.json` and `history/hourly-latest.json` plus local NDJSON archives under `output/history/`. `bunnyPublish.ts` uploads the first two to `poweroutage/outages-changes.json` and `poweroutage/history/hourly-latest.json`. The archives are never uploaded. `outages-changes.json` is the change toaster endpoint: see [Change toaster endpoint](#change-toaster-endpoint).
- **Phase 3 (on `main`): PMTiles.** See below.
- **Phase 4 (on `main`): hardened Bunny publish.** See below.

### Phase 3: PMTiles output

- **File:** `output/outages-latest.pmtiles` (always this name, whatever `--country` is set to), rebuilt in full every cycle and written atomically (temp file, then rename).
- **Bunny path and type:** `poweroutage/outages-latest.pmtiles`, uploaded as raw bytes with `Content-Type: application/vnd.pmtiles`. It is skipped with a log line if the file is missing.
- **Contents:** PMTiles v3, MVT tiles (gzip), one point layer named `outages`, zoom 0 to 12. Fields: `id`, `utility_id`, `utility_name`, `country`, `region`, `customers_affected`, `outage_type`, `cause_category`, `start_time`. Bounds and centre come from the data.
- **Code:** `etl/sinks/pmtiles.ts`. It is pure TypeScript (`geojson-vt` + `vt-pbf` + `node:zlib`). The npm `pmtiles` package is a reader, so the archive writer is our own. It is best-effort: a failure is logged and never fails the cycle.
- **Log line to expect:** `[pmtiles] wrote N tiles (M points, B bytes) -> .../outages-latest.pmtiles`.
- **Self-test:** `npm run test:pmtiles` (writes to a temp dir, reads back with the `pmtiles` reader, decodes a tile).
- **Deploy reminder:** this phase adds dependencies (`pmtiles`, `geojson-vt`, `vt-pbf`). **Run `npm install` on ns566073 after pulling**, as in section 4, before restarting the service.
- **Limitations:** points only, so no polygons or service territories. Tiles are rebuilt every cycle, and a full national run produces a few MB.

### Phase 4: hardened Bunny publish

- **Skip unchanged files:** SHA-256 values of uploaded files are kept in `output/.state/bunny-checksums.json`, keyed by remote path (for example `poweroutage/outages-summary.json`). If a file's checksum matches, it is not uploaded and the log shows exactly `[bunny] skip unchanged poweroutage/<name>`. A missing or corrupt cache means every file is uploaded. The cache is updated only after a successful upload and written atomically (temp file, then rename).
- **Retries:** up to 3 attempts per file, with 500 ms then 1500 ms backoff, on network errors, timeouts, HTTP 5xx and HTTP 429. Other 4xx responses (for example 401 or 403) are not retried. A failed file is logged and tried again on the next cycle.
- **Optional CDN purge:** best-effort; failures are logged and never fail the run. See `BUNNY_API_KEY`, `BUNNY_ACCOUNT_API_KEY`, `BUNNY_CDN_HOSTNAME` and `BUNNY_PULL_ZONE_ID` in section 3. Keys are never logged. Mutable non-JSON files (`outages-latest.pmtiles`, `changes-24h.pmtiles`, GeoJSON, NDJSON, CSV, `feed.xml`) are purged every run because Bunny caches them for 30 days by default.
- **Static files:** `STATIC_FILES` in `etl/sinks/bunnyPublish.ts` contains `areas-boundaries.pmtiles`. Each normal cycle only checks file metadata (size, mtime, inode); unchanged static files are not read, hashed, copied, uploaded or purged. `npm run areas:build` writes a local manifest containing the SHA-256. When the boundaries change, the next cycle streams the file to Bunny and purges it immediately afterwards; only a failed purge is retried later. Build once after deploying, with about 9 GB of free RAM: `cd /opt/disasterdb_ETL/poweroutage && NODE_OPTIONS=--max-old-space-size=9000 npm run areas:build`. See `docs/areas-layer.md`.
- **Overlapping publishes:** if a previous publish is still running for the same output directory (for example a large static upload), the next publish is skipped; the following cycle publishes the current files.
- **Changes layer:** `changes-24h.pmtiles` (layer `changes`) is rebuilt every cycle by `etl/sinks/changesPmtiles.ts` without touching `outages-latest.pmtiles`. Before this fix it rebuilt through `writePmtiles()`, which overwrote `outages-latest.pmtiles` with change points. See `docs/changes-layer.md`.
- **CSV:** every cycle writes all four `outages-latest.{json,geojson,ndjson,csv}` files regardless of `--format` (which still selects the `--stdout` format), so the published CSV cannot freeze.
- **Unchanged:** the file list, content types, binary `.pmtiles` upload and skip-if-missing behaviour are the same as before.
- **Self-test:** `npm run test:bunny` runs against a local mock server and never contacts the real Bunny.
