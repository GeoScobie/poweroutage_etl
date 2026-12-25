# Handoff: North American Spatial Co-op & PUD Expansion (+40 Verified Feeds)

**Project:** DisasterDB / `poweroutagemap.live`
**Repo:** `GeoScobie/poweroutage_etl`
**Target Host:** `ns566073` (`/opt/disasterdb_ETL/poweroutage`, systemd unit `poweroutage-etl`)
**New npm dependencies:** **None** (0 `package.json` changes; runs on existing Node 20+ / `tsx` stack)
**Registry size:** **143 live feeds** (or **146** when `JAPAN_EGRESS_PROXY_URL` is active on `ns566073`)

---

## 1. Executive Summary

This release expands direct incident-level spatial coverage across North American rural electric cooperatives (REAs/EMCs) and public utility districts (PUDs) without changing output schemas, Bunny CDN publishing, PMTiles generation, or the WireGuard/netns egress proxy setup:

1. **Adds `MilsoftOutageAdapter` (`etl/adapters/milsoft.ts`):** Reusable adapter for Milsoft DisSPatch *Web Outage Viewer* portals (`/data/outages.json`, best-effort `/data/plannedOutages.json`, and `/data/outageSummary.json` with `/data/outageSummary` fallback).
2. **Upgrades `NiscOutageMapAdapter` (`etl/adapters/nisc-outagemap.ts`):** Adds a 24h in-memory cache for `config.json` (`boundaryExtent`) so 48 NISC co-ops do not re-fetch `config.json` on every 5-minute polling cycle.
3. **Registers +40 Live-Verified Spatial Co-ops & PUDs:**
   - **Canada (+1):** `ca-ab-equs` — **EQUS REA** (Alberta, Milsoft).
   - **United States (+39):** 37 NISC + 2 Milsoft (`us-wa-bentonrea`, `us-fl-gcec`), including 7 Eastern/Central Washington co-ops & PUDs (bringing `US-WA` to 24 spatial utilities) plus 32 spatial co-ops across `AK`, `CA`, `CO`, `FL`, `ID`, `KS`, `MI`, `MN`, `NH`, `NM`, `OH`, `OR`, `PA`, `SC`, `SD`, `TN`, `TX`, `UT`, `VA`, `VT`, and `WY`.
   - **Corrections verified live before merge:**
     - `us-sc-bec` uses official NISC slug `becsc` (not `berkeleyelectric`).
     - `us-ks-bluestem` uses official NISC slug `bluestemelectric` (not `bluestem`).
     - `us-sd-rosebud` uses official NISC slug `rosebudcoop` (not `rosebud`).
     - `us-tn-svec` uses official NISC slug `svalleyec` (not `svec`, which belongs to Surprise Valley Electrification in CA/OR/NV).
     - `us-or-cec` (Central Electric Cooperative, OR) uses official NISC slug `cec` (not Milsoft `outagemap.cec.coop:7576`, which drops TLS handshakes).
     - `us-ms-southernpine` (Southern Pine Electric Cooperative, MS) was omitted because `outagemap.southernpine.coop` fails TLS handshakes on ports 443/7576/8443.
4. **Fixes 3 Data-Quality Bugs:**
   - **`tx-entergy.ts`:** Restores missing `where: "state='TX'"` so Entergy AR/LA/MS rows no longer bleed into `US-TX`.
   - **`odin.ts`:** Adds verified EIA-861 IDs to `DIRECTLY_COVERED_EIA_IDS` for CenterPoint Energy (`8901`), Entergy Texas (`55937`), TNMP (`18718`/`40051`), 12 previously unexcluded Western WA utilities, and all 39 newly added US co-ops/PUDs.
   - **`customers-tracked.ts`:** Adds baselines for all 40 new utilities plus missing `CUSTOMERS_TRACKED_BASELINE`, `REGION_NAMES`, and `REGION_CENTROIDS` entries for existing feeds (`tx-centerpoint`, `tx-entergy`, `us-tx-tnmp`, `FR-ALL`, `ES-ALL`, `ES-AS`, `IT-ALL`, `IT-BZ`, `NO-EAST`, `BR-PR`).

---

## 2. File Manifest & VPN / Proxy Preservation Guarantee

### Modified / Added Files (8 total)
| Status | File Path | Summary |
| --- | --- | --- |
| **NEW** | `etl/adapters/milsoft.ts` | Reusable Milsoft Web Outage Viewer adapter |
| **MODIFIED** | `etl/adapters/nisc-outagemap.ts` | 24h in-memory `config.json` `boundaryExtent` cache |
| **MODIFIED** | `etl/adapters/tx-entergy.ts` | Added `where: "state='TX'"` layer filter |
| **MODIFIED** | `etl/adapters/odin.ts` | Added verified EIA-861 IDs to `DIRECTLY_COVERED_EIA_IDS` |
| **MODIFIED** | `etl/registry/canada.ts` | Registered `ca-ab-equs` (EQUS REA) + updated `CA-AB` coverage |
| **MODIFIED** | `etl/registry/us.ts` | Registered 39 verified US co-ops/PUDs + updated `US_COVERAGE` |
| **MODIFIED** | `etl/registry/customers-tracked.ts` | Added customer baselines + missing international region names/centroids |
| **NEW** | `deploy/COOP_EXPANSION_HANDOFF.md` | Operations & deployment runbook |

### Untouched Critical Subsystems
- **VPN / Egress Proxies (`etl/utils/http.ts`, `etl/adapters/cemig.ts`, `etl/adapters/japan-utilities.ts`, `deploy/PROXY_EGRESS.md`):** 0 changes.
- **Pipeline, Geocoder & Sinks (`etl/pipeline.ts`, `etl/run.ts`, `etl/utils/geocode-canada.ts`, `etl/sinks/*`):** 0 changes.

---

## 3. Newly Registered Utilities (40 Verified Spatial Feeds)

| `utility_id` | Utility Name | Region | Platform | Upstream Key / Base URL | EIA ID | Baseline |
| --- | --- | --- | --- | --- | --- | --- |
| `ca-ab-equs` | EQUS REA | `CA-AB` | `milsoft` | `https://ems2.equs.ca:7576` | — | 13,500 |
| `us-wa-inlandpower` | Inland Power & Light | `US-WA` | `nisc` | `coop: inlandpower` | 8699 | 46,800 |
| `us-wa-bentonrea` | Benton REA | `US-WA` | `milsoft` | `https://outagemap.bentonrea.org:8443` | 1625 | 12,100 |
| `us-wa-columbiarea` | Columbia REA | `US-WA` | `nisc` | `coop: columbiarea` | 4041 | 11,400 |
| `us-wa-bentonpud` | Benton PUD | `US-WA` | `nisc` | `coop: bentonpud` | 1579 | 57,900 |
| `us-wa-franklinpud` | Franklin PUD | `US-WA` | `nisc` | `coop: franklinpud` | 6716 | 33,800 |
| `us-wa-douglaspud` | Douglas County PUD | `US-WA` | `nisc` | `coop: douglaspud` | 5326 | 24,200 |
| `us-wa-popud` | Pend Oreille County PUD | `US-WA` | `nisc` | `coop: popud` | 14653 | 10,100 |
| `us-or-cec` | Central Electric Cooperative | `US-OR` | `nisc` | `coop: cec` | 3240 | 40,500 |
| `us-or-douglaselectric` | Douglas Electric Cooperative | `US-OR` | `nisc` | `coop: douglaselectric` | 5327 | 10,900 |
| `us-id-clearwater` | Clearwater Power Company | `US-ID` | `nisc` | `coop: clearwaterpower` | 3739 | 11,600 |
| `us-ak-mea` | Matanuska Electric Association (MEA) | `US-AK` | `nisc` | `coop: mea` | 11824 | 68,500 |
| `us-ca-psrec` | Plumas-Sierra Rural Electric Cooperative | `US-CA` | `nisc` | `coop: psrec` | 15308 | 8,300 |
| `us-co-pvrea` | Poudre Valley REA | `US-CO` | `nisc` | `coop: pvrea` | 15257 | 56,500 |
| `us-wy-precorp` | Powder River Energy Corporation | `US-WY` | `nisc` | `coop: precorp` | 19156 | 26,800 |
| `us-ut-dixiepower` | Dixie Power | `US-UT` | `nisc` | `coop: dixiepower` | 40165 | 31,200 |
| `us-nm-cnmec` | Central New Mexico Electric Cooperative | `US-NM` | `nisc` | `coop: cnmec` | 3273 | 19,800 |
| `us-tx-urecc` | Upshur Rural Electric Cooperative | `US-TX` | `nisc` | `coop: urecc` | 19579 | 48,900 |
| `us-tx-ctec` | Central Texas Electric Cooperative | `US-TX` | `nisc` | `coop: ctec` | 3282 | 36,200 |
| `us-tx-hilco` | HILCO Electric Cooperative | `US-TX` | `nisc` | `coop: hilco` | 8620 | 32,400 |
| `us-tx-hotec` | Heart of Texas Electric Cooperative | `US-TX` | `nisc` | `coop: hotec` | 55982 | 24,600 |
| `us-tx-hamiltonelectric` | Hamilton County Electric Cooperative | `US-TX` | `nisc` | `coop: hamiltonelectric` | 7979 | 19,400 |
| `us-tx-wcec` | Wharton County Electric Cooperative | `US-TX` | `nisc` | `coop: wcec` | 20472 | 7,100 |
| `us-tn-mtemc` | Middle Tennessee Electric (MTE) | `US-TN` | `nisc` | `coop: mtemc` | 12470 | 342,000 |
| `us-tn-vec` | Volunteer Energy Cooperative | `US-TN` | `nisc` | `coop: volunteer` | 19898 | 128,500 |
| `us-tn-aec` | Appalachian Electric Cooperative | `US-TN` | `nisc` | `coop: aec` | 727 | 52,100 |
| `us-tn-svec` | Sequachee Valley Electric Cooperative | `US-TN` | `nisc` | `coop: svalleyec` | 16930 | 39,600 |
| `us-sc-bec` | Berkeley Electric Cooperative | `US-SC` | `nisc` | `coop: becsc` | 1613 | 139,500 |
| `us-fl-gcec` | Gulf Coast Electric Cooperative | `US-FL` | `milsoft` | `https://outagemap.gcec.com` | 7785 | 23,400 |
| `us-va-comelec` | Community Electric Cooperative | `US-VA` | `nisc` | `coop: comelec` | 4117 | 12,300 |
| `us-nh-nhec` | New Hampshire Electric Cooperative | `US-NH` | `nisc` | `coop: nhec` | 13441 | 86,500 |
| `us-vt-wec` | Washington Electric Cooperative | `US-VT` | `nisc` | `coop: washingtonelectric` | 20151 | 11,900 |
| `us-pa-adamsec` | Adams Electric Cooperative | `US-PA` | `nisc` | `coop: adamsec` | 40220 | 33,900 |
| `us-mi-cloverland` | Cloverland Electric Cooperative | `US-MI` | `nisc` | `coop: cloverland` | 3828 | 43,600 |
| `us-mi-homeworks` | HomeWorks Tri-County Electric Cooperative | `US-MI` | `nisc` | `coop: homeworks` | 19396 | 28,400 |
| `us-mn-lrec` | Lake Region Electric Cooperative | `US-MN` | `nisc` | `coop: lrec` | 10618 | 30,500 |
| `us-mn-peoples` | People's Energy Cooperative | `US-MN` | `nisc` | `coop: peoplesrec` | 14468 | 23,100 |
| `us-oh-butlerrural` | Butler Rural Electric Cooperative | `US-OH` | `nisc` | `coop: butlerrural` | 2651 | 12,800 |
| `us-ks-bluestem` | Bluestem Electric Cooperative | `US-KS` | `nisc` | `coop: bluestemelectric` | 23826 | 7,800 |
| `us-sd-rosebud` | Rosebud Electric Cooperative | `US-SD` | `nisc` | `coop: rosebudcoop` | 16286 | 6,400 |

---

## 4. Production Deploy on `ns566073`

```bash
cd /opt/disasterdb_ETL/poweroutage

# 1. Record current commit SHA for instant rollback
git rev-parse HEAD

# 2. Pull changes & verify TypeScript compilation
git pull --ff-only
npm run lint

# 3. Restart the 5-minute systemd daemon
sudo systemctl restart poweroutage-etl

# 4. Watch the first full extraction + Bunny publish cycle
journalctl -u poweroutage-etl -f | grep -E '\[OK \]|\[ERR\]|\[etl\]|\[pmtiles\]|\[bunny\]'
```

### Instant Rollback (if needed)
```bash
cd /opt/disasterdb_ETL/poweroutage
git checkout <previous-sha>
sudo systemctl restart poweroutage-etl
journalctl -u poweroutage-etl -n 50 --no-pager
```
