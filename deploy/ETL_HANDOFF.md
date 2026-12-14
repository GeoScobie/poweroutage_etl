# Global Power Outage ETL — Deployment & Operations Handoff

**Project:** DisasterDB / `poweroutagemap.live`  
**Target Server:** `ns566073`  
**Target Directory:** `/opt/disasterdb_ETL/poweroutage`  
**Systemd Service:** `poweroutage-etl` (5-minute polling cycle)  
**GitHub Repo:** `https://github.com/GeoScobie/poweroutage_etl` (main)

---

## Phase 1 Status (Dec 2026) — COMPLETE

**Phase 1 (minified outputs + lightweight summary) is live on main.**

- JSON and GeoJSON outputs are minified by default (`pretty=false`) — ~65–70% payload reduction.
- New `outages-summary.json` (~485 KB target): totals, by_region, by_county (no heavy polygons), by_utility, utilities. Ideal for fast dashboard loads.
- `run.ts` calls `writeSummaryOutput` after `writeFeedOutputs` and logs the path.
- `bunnyPublish.ts` uploads `outages-summary.json` to Bunny Storage alongside the other feeds.
- Fully backwards-compatible with existing `outages-latest.{json,geojson,ndjson,csv}` consumers.

Recent commits: `35601cd` (writers), `cc984c3` / `1eba62cf` (wiring).

---

## 1. Current Coverage & Capabilities

Live global utilities across Canada, US, Europe, Oceania, South America, and Japan (with optional Japan egress proxy for TEPCO/Chubu/Okinawa). See registry for exact count (`npm run etl:list` or `--list`).

**Resilience:**
- Atomic output writes (`.tmp` then `rename`).
- 30-minute per-utility carry-forward under `output/.last-good/`.
- Overlap protection and structured `[etl] cycle=...` logs.

---

## 2. Routine Deployments on `ns566073`

```bash
cd /opt/disasterdb_ETL/poweroutage
git fetch origin
git reset --hard origin/main   # or git pull --ff-only
npm install
sudo systemctl restart poweroutage-etl
journalctl -u poweroutage-etl -f --since "1 min ago"
```

After Phase 1 pull you should see the summary file written and (if Bunny configured) uploaded.

---

## 3. Output Artifacts

| File | Purpose |
| --- | --- |
| `output/outages-latest.json` | Full ConsolidatedFeed (minified) |
| `output/outages-latest.geojson` | FeatureCollection (minified) |
| `output/outages-latest.ndjson` | Line-delimited incidents |
| `output/outages-latest.csv` | Flat tabular export |
| `output/outages-summary.json` | Lightweight totals + rollups (no heavy polygons/incidents) |
| `output/.last-good/*.json` | Carry-forward cache |

Bunny Storage prefix: `poweroutage/` (includes summary when configured).

```bash
# Watch cycles
journalctl -u poweroutage-etl -f | grep -E '\[etl\]|\[ETL\]|\[bunny\]'

# Check sizes after a cycle
ls -lh /opt/disasterdb_ETL/poweroutage/output/outages-*.json
```

---

## 4. Next Phases (Proposal)

- **Phase 2:** Historical rollups (`history/hourly-latest.json` 30-day window), change diffs (`outages-changes.json`), live UI toaster.
- **Phase 3:** Incremental PMTiles v3 vector tiles (`outages-latest.pmtiles` ~1.24 MB, z0–8) with tile cache.
- **Phase 4:** Immutable versioned tiles + Bunny CDN edge purge.

All additive and backwards-compatible. Phase 1 is the safe starting point (done).

---

## 5. Japan Egress Proxy (optional)

See previous notes. Set `JAPAN_EGRESS_PROXY_URL` in `.env` to enable TEPCO, Chubu, Okinawa.

---

**Deploy now:** Pull the latest main on the host and restart the service to activate Phase 1 minified outputs + summary feed.
