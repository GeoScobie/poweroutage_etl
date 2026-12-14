# Global Power Outage ETL — Deployment & Operations Handoff

**Project:** DisasterDB / `poweroutagemap.live`  
**Target Server:** `ns566073`  
**Target Directory:** `/opt/disasterdb_ETL/poweroutage`  
**Systemd Service:** `poweroutage-etl` (5-minute polling cycle, matching `alerts-etl`)  
**GitHub Repo:** `https://github.com/GeoScobie/poweroutage_etl` (main)

---

## Phase 1 Status (Completed)

Phase 1 of the upgrade proposal is fully landed on `main`:

- **Minified outputs**: `outages-latest.json` and `outages-latest.geojson` are now compact by default (~65–70% smaller payload).
- **Lightweight summary feed**: `outages-summary.json` (~485 KB target) containing totals, by_region, by_county (geometry stripped), by_utility, and utilities — ideal for instant dashboard loading.
- **Bunny Storage**: summary file is uploaded alongside the other feeds under the `poweroutage/` prefix.
- **100% backwards-compatible** with existing consumers of `outages-latest.{json,geojson,ndjson,csv}`.

Relevant commits:
- `35601cd` — writers.ts (minified + serializeSummary / writeSummaryOutput)
- `cc984c3` — bunnyPublish.ts (summary upload)
- `1eba62cf` — run.ts (call writeSummaryOutput + log)

---

## 1. Current Coverage & Capabilities

- Live global utilities across Canada (all provinces), US (multiple states + PR/USVI), Europe, Oceania, South America, and Japan (with optional egress proxy for TEPCO/Chubu/Okinawa).
- **Resilience:**
  - Atomic output writes (`.tmp` then `rename()`).
  - 30-minute per-utility carry-forward under `output/.last-good/`.
  - Overlap protection and structured `[etl] cycle=...` logs.

---

## 2. Routine Deploy on `ns566073`

```bash
cd /opt/disasterdb_ETL/poweroutage
git fetch origin && git reset --hard origin/main
npm install
sudo systemctl restart poweroutage-etl
journalctl -u poweroutage-etl -f --since "1 min ago" | grep -E '\[(etl|bunny)\]'
```

Verify new artifacts:
```bash
ls -lh output/outages-latest.json output/outages-latest.geojson output/outages-summary.json
# Expect significantly smaller JSON/GeoJSON and a new summary file
```

---

## 3. Output Artifacts

| File | Purpose |
| --- | --- |
| `output/outages-latest.json` | Full ConsolidatedFeed (minified) |
| `output/outages-latest.geojson` | RFC 7946 FeatureCollection (minified) |
| `output/outages-latest.ndjson` | Line-delimited incidents |
| `output/outages-latest.csv` | Flat tabular export |
| `output/outages-summary.json` | **New** — lightweight totals + rollups (no polygons/incidents) |
| `output/.last-good/*.json` | 30-minute per-utility carry-forward cache |

Bunny Storage layout (under `poweroutage/`):
- `outages-latest.{json,geojson,ndjson,csv}`
- `outages-summary.json`

---

## 4. Next Phases (from Upgrade Proposal)

- **Phase 2**: Historical hourly rollups + change diffs (`outages-changes.json`) for live toaster UI.
- **Phase 3**: Incremental PMTiles v3 vector tiles (~1.24 MB).
- **Phase 4**: Enhanced Bunny binary sync + CDN purge.

Phase 1 is safe to deploy immediately. Proceed to Phase 2 when ready.

---

## 5. Useful Checks

```bash
# Watch cycle summaries
journalctl -u poweroutage-etl -f | grep '\[etl\]'

# Check for errors or carry-forwards
journalctl -u poweroutage-etl --since "30 minutes ago" | grep -iE '\[ERR\]|\[CF \]|failed|timeout'
```

Japan proxy (optional): set `JAPAN_EGRESS_PROXY_URL` in `.env` for full Japan coverage. See previous notes or `.env.example` for details.
