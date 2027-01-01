# ETL integration checklist

Checked items are already registered in `etl/registry/`. Unchecked items are not. The name includes the subregion. Tag is the upstream geometry, not the powercut.io point: **spatial** has a point or polygon, **not** has no coordinates, **now** means the only coordinates found were in `now.json`.

Snapshot date: 13 Dec 2026.

## Canada

- [x] BC Hydro (British Columbia) — spatial — `ca-bc-bchydro`
- [x] FortisBC Electric (southern Interior, British Columbia) — spatial — `ca-bc-fortisbc`
- [x] ENMAX Power (Calgary, Alberta) — spatial — `ca-ab-enmax`
- [x] EPCOR (Edmonton, Alberta) — spatial — `ca-ab-epcor`
- [x] FortisAlberta (rural Alberta) — spatial — `ca-ab-fortisalberta`
- [x] SaskPower (Saskatchewan) — spatial — `ca-sk-saskpower`
- [x] Manitoba Hydro (Manitoba) — spatial — `ca-mb-manitobahydro`
- [x] Hydro One (rural and small-town Ontario) — spatial — `ca-on-hydroone`
- [x] Toronto Hydro (Toronto, Ontario) — spatial — `ca-on-torontohydro`
- [x] Hydro Ottawa (Ottawa, Ontario) — spatial — `ca-on-hydroottawa`
- [x] Alectra Utilities (Greater Toronto and Hamilton, Ontario) — spatial — `ca-on-alectra`
- [x] Hydro-Québec (Quebec) — spatial — `ca-qc-hydroquebec` — CC BY-NC 4.0
- [x] NB Power (New Brunswick) — spatial — `ca-nb-nbpower`
- [x] Nova Scotia Power (Nova Scotia) — spatial — `ca-ns-nspower`
- [x] Maritime Electric (Prince Edward Island) — spatial — `ca-pe-maritimeelectric`
- [x] Newfoundland Power (island of Newfoundland) — spatial — `ca-nl-newfoundlandpower`

## United States

- [ ] Cal OES (California statewide aggregate) — spatial — no longer registered; California is fed directly per utility
- [x] PG&E direct map (northern and central California) — spatial — `us-ca-pge` (ArcGIS MapServer `ags.pge.esriemcs.com` `43/outages` layers 5 points + 8 polygons)
- [x] SDG&E direct map (San Diego) — spatial — `us-ca-sdge` (Kubra `baefd37d-17f9-4bb7-befb-f2f2b38b8cb8` / `031b05f7-e0fe-4bd0-98fa-a70f017e8a5e`)
- [x] Puget Sound Energy (Puget Sound, Washington, outside Seattle and Tacoma) — spatial
- [x] Hawaiian Electric (Oahu, Hawaii Island, Maui County) — spatial
- [x] LUMA Energy (Puerto Rico) — spatial
- [x] VIWAPA (US Virgin Islands) — spatial
- [x] Oncor (Dallas–Fort Worth, Waco, Midland, Tyler) — spatial — `us-tx-oncor`
- [x] AEP Texas (Corpus Christi, Rio Grande Valley, Abilene) — spatial — `us-tx-aeptexas`
- [x] CPS Energy (San Antonio, Texas) — spatial — `us-tx-cpsenergy`
- [x] Austin Energy (Austin, Texas) — spatial — `us-tx-austinenergy`
- [x] Con Edison (New York City and Westchester) — spatial — `us-ny-coned`
- [x] PSEG Long Island (Long Island, New York) — spatial — `us-ny-psegliny`
- [x] Central Hudson (Mid-Hudson, New York) — spatial — `us-ny-centralhudson`
- [x] Eversource (Connecticut, Massachusetts, New Hampshire) — spatial — `us-ma-eversource`
- [x] PSE&G (northern and central New Jersey) — spatial — `us-nj-pseg`
- [x] JCP&L / FirstEnergy (northern and central New Jersey outside PSE&G) — spatial — `us-nj-jcpl`
- [x] FirstEnergy (Pennsylvania: Met-Ed, Penelec, Penn Power, West Penn) — spatial — `us-pa-firstenergy`
- [x] Rhode Island Energy (Rhode Island) — spatial — `us-ri-rienergy`
- [x] Georgia Power (Georgia) — spatial — `us-ga-georgiapower`
- [x] Dominion Energy (Virginia and north-east North Carolina) — spatial — `us-va-dominion`
- [x] Alabama Power (Alabama) — spatial — `us-al-alabamapower`
- [x] Mississippi Power (south-east Mississippi) — spatial — `us-ms-mississippipower`
- [x] OUC (Orlando, Florida) — spatial — `us-fl-ouc`
- [x] Appalachian Power (south-west Virginia, southern West Virginia, north-east Tennessee) — spatial — `us-wv-appalachianpower`
- [x] Consumers Energy (Lower Peninsula, Michigan) — spatial — `us-mi-consumers`
- [x] FirstEnergy Ohio (northern Ohio: Ohio Edison, Illuminating Company, Toledo Edison) — spatial — `us-oh-firstenergy`
- [x] AEP Ohio (central and southern Ohio) — spatial — `us-oh-aepohio`
- [x] Indiana Michigan Power (Fort Wayne, Muncie, South Bend, south-west Michigan) — spatial — `us-in-indianamichigan`
- [x] Ameren (eastern Missouri, central and southern Illinois) — spatial — `us-mo-ameren`
- [x] Evergy (Kansas and Kansas City, Missouri) — spatial — `us-ks-evergy`
- [x] LG&E and KU (Louisville and Kentucky) — spatial — `us-ky-lgeku`
- [x] Kentucky Power (eastern Kentucky) — spatial — `us-ky-kentuckypower`
- [x] SWEPCO (Shreveport, east Texas, western Arkansas) — spatial — `us-la-swepco`
- [x] OG&E (Oklahoma) — spatial — `us-ok-oge`
- [x] PSO (Tulsa and Lawton, Oklahoma) — spatial — `us-ok-pso`
- [x] FirstEnergy (western Maryland and northern West Virginia: Mon Power, Potomac Edison) — spatial — `us-md-firstenergy` (Kubra view `5ed3ddf1-3a6f-4cfd-8957-eba54b5baaad`)
- [ ] SCE direct map (southern California outside Los Angeles and San Diego) — spatial — `sce-outage-ags.esriemcs.com` MapServer `43/outage/0`. Cal OES does not replace this Clean public FeatureServers were not found for SCE and SMUD; both need further map reverse-engineering
- [x] PG&E direct map (northern and central California) — spatial — done, see `us-ca-pge` above
- [ ] Entergy (Arkansas, Louisiana, Mississippi, south-east Texas) — now
- [ ] Xcel Energy (Colorado, Minnesota, Wisconsin, the Dakotas, Upper Peninsula, Texas Panhandle, New Mexico) — now
- [ ] FPL (35 Florida counties, county totals) — now
- [ ] NV Energy (Las Vegas, Henderson, Reno, Carson City) — now
- [x] ODIN / ORNL (US counties for co-ops and munis not already listed) — spatial — `us-odin` (OpenDataSoft `odin-real-time-outages-county`, deduplicated by EIA ID)
- [ ] National Grid (upstate New York: Buffalo, Syracuse, Albany) — now — map host 403
- [ ] National Grid (central, northern and south-eastern Massachusetts) — now — map host 403
- [ ] ComEd (Chicago and northern Illinois) — now
- [ ] PECO (Philadelphia and south-eastern Pennsylvania) — now
- [ ] BGE (Baltimore and central Maryland) — now
- [ ] Pepco (Washington DC, Montgomery and Prince George's counties) — now
- [ ] Delmarva Power (Delaware and Maryland's Eastern Shore) — now
- [ ] Atlantic City Electric (southern New Jersey) — now

## United Kingdom and Ireland

- [x] UK Power Networks (London, South East and East of England) — spatial — `uk-ukpn`
- [x] National Grid Electricity Distribution (Midlands, South West England, South Wales) — spatial — `uk-nged`
- [x] ESB Networks (Republic of Ireland) — spatial — `ie-esb`
- [x] Northern Powergrid (North East England, Yorkshire, northern Lincolnshire) — spatial — `uk-npg` (OpenDataSoft `live-power-cuts-data`)
- [x] SSEN Distribution (north of Scotland and central southern England) — spatial — `uk-ssen` (CC BY 4.0 `getallfaults` JSON)
- [x] NIE Networks (Northern Ireland) — spatial — `uk-nie` (Powercheck JSON, EPSG:29902 -> WGS84)
- [x] SP Electricity North West (North West England) — spatial — `uk-enwl` (public fault-list JSON)
- [x] SP Energy Networks (central and southern Scotland, Merseyside, Cheshire, North Wales) — spatial — `uk-spen` (Power Cuts Map LWR JSON)

## Europe

- [x] Liander (Noord-Holland, Flevoland, Gelderland, Friesland) — spatial — `nl-liander`
- [x] Monitor OSD (Poland: PGE east and centre, Tauron south, Energa north, ENEA west, Stoen Warsaw) — spatial
- [ ] Energieonderbrekingen.nl (Liander, Enexis, Stedin) — now — `GET /api/v1/disruptions` is 401. Adds Enexis and Stedin
- [x] e-distribución (Catalonia, Andalusia, Aragón, Extremadura, Balearics, Canaries) — now — `es-edistribucion`
- [x] Viesgo (Cantabria, parts of Asturias, Galicia, Castile and León) — now — `es-viesgo` (EDP GCS `outages/viesgo/latests/outages.json`, same schema as `es-eredes`)
- [x] E-Redes (most of Asturias) — now — `es-eredes`
- [x] Begasa (Lugo, Galicia) — now — `es-begasa` (EDP GCS `outages/begasa/latests/outages.json`, same schema as `es-eredes`)
- [x] e-distribuzione (Italy except Rome and Milan) — now — `it-edistribuzione`
- [x] Areti (Rome and Formello) — now — `it-areti` (mappaGuastiNew.json; faults and planned; point is the substation, X = longitude, Y = latitude; times Europe/Rome; customers_affected is numeroPod)
- [x] Edyna (South Tyrol) — now — `it-edyna`
- [x] BKW (Bern region) — spatial — `ch-bkw`
- [ ] Romande Energie (Vaud and Valais) — now
- [ ] Kärnten Netz (Carinthia) — now
- [ ] Netz Burgenland (Burgenland) — now — skipped: Nutzungsbedingungen allow reuse only for personal, private, non-commercial use without written consent, and the map layer request returned a login page
- [ ] Wiener Netze (Vienna and neighbouring Lower Austria) — now
- [ ] Green Power Denmark (all Danish DSOs) — now — excluded: industry trade association aggregator; use direct DSO feeds only
- [x] vypadokelektriny.sk (western and eastern Slovakia, ZSD and VSD) — now — `sk-vypadokelektriny` (ZSD + VSD joint portal, linked from zsdis.sk; POST `/api/data/current-outages` faults + POST `/api/data/outages30days/date` planned, grouped by recordNumber; no customer counts; SSD not covered)
- [x] MVM Émász (Borsod-Abaúj-Zemplén, Heves, Nógrád) — now — `hu-mvmemasz` (GetZavartatasok?vallalat=EMASZ; one record per transformer and time window; ErintettCimek is an address count, so customers_affected is null)
- [x] E.ON Hungary (Budapest, Pest, Transdanubia) — now — `hu-eon` (poweroutage.json planned outages, one record per interval; unexpectedoutage.json live faults, dropping records that started more than 48 h ago; location from coordinates)
- [ ] Elektro Ljubljana (central Slovenia, Dolenjska, Zasavje) — now
- [ ] Elektro Maribor (north-east Slovenia) — now
- [x] Rețele Electrice (Bucharest, Muntenia, Banat, Dobrogea) — spatial — `ro-retele-electrice` (ArcGIS `OutagesMapViewLayer`)
- [x] DEER (Muntenia Nord, Transilvania Sud, Transilvania Nord — 18 counties) — now — `ro-deer` (public JSON `/api/incidents/{MN,TS,TN}/0` + `/api/scheduled/{MN,TS,TN}/0/{azi,15}` deduped; GeoNames RO locality lookup; Europe/Bucharest; customers_affected is null)
- [ ] ESO (Lithuania) — now — 403
- [ ] Sadales tīkls (Latvia) — now
- [x] Elektrilevi (Estonia) — now — `ee-elektrilevi` (Trimble DMS `rikkekaart.elektrilevi.ee/geoserver-api/GetApplicationData`; active faults + active planned with zoom-10 tile coordinates)
- [x] Caruna (southern and western Finland) — now — `fi-caruna`
- [x] Elenia (central Finland) — now — `fi-elenia`
- [x] Kymenlaakson Sähköverkko (Kymenlaakso) — now — `fi-ksoy` (Trimble DMS)
- [x] Vantaan Energia Sähköverkot (Vantaa) — now — `fi-vantaa`
- [ ] LE-Sähköverkko (Lahti, Hollola, Asikkala, Iitti) — now
- [x] Järvi-Suomen Energia (South Savo) — now — `fi-jse`
- [x] PKS Sähkönsiirto (North Karelia) — now — `fi-pks`
- [ ] Kuopion Sähköverkko (Kuopio) — now
- [x] Seinäjoen Energia (Seinäjoki) — now — `fi-seiverkot`
- [x] Forssan Verkkopalvelut (Tavastia and Satakunta) — now — `fi-keskeytyskartta` (shared Trimble DMS portal of nine DSOs, `keskeytyskartta.fi`)
- [x] Oulun Seudun Sähkö (Oulu region) — now — `fi-ossv` (Trimble DMS)
- [x] Nivos Verkot (Mäntsälä) — now — `fi-nivos`
- [x] Parikkalan Valo (Parikkala and Rautjärvi) — now — `fi-pavo` (Trimble DMS)
- [x] Tornion Energia (Tornio) — now — `fi-tornio` (Trimble DMS)
- [x] Keminmaan Energia (Keminmaa) — now — `fi-keminmaa` (Trimble DMS)
- [ ] Naantalin Energia (Naantali) — now
- [x] Kronoby Elverk (Kronoby) — now — `fi-kronoby` (Trimble DMS)
- [x] Imatran Seudun Sähkö (Imatra, Rautjärvi, Ruokolahti) — now — `fi-issoy` (Trimble DMS)
- [x] Karhu Sähköverkko, Kokemäen Sähkö, Köyliön-Säkylän Sähkö, Lammaisten Energia, Lankosken Sähkö, Paneliankosken Voima, Sallila Sähkönsiirto and Valkeakosken Energia — now — `fi-keskeytyskartta` (shared Trimble DMS portal)
- [x] Vattenfall Eldistribution (Vattenfall areas, Sweden) — now — `se-vattenfall` (`arkmap.vattenfalleldistribution.se/incidents.json`; active + planned with customer counts and WGS84 polygons; Europe/Stockholm)
- [x] Ellevio (Stockholm and Ellevio areas) — now — `se-ellevio` (`avbrottskarta.ellevio.se` load.php t=today / t=forecast / t=base / t=ticket; rows with ie=true are restored; one outage per ticket; municipality bbox centre)
- [x] Umeå Energi (Umeå, Västerbotten) — now — `se-umea-energi` (official disturbance JSON; electricity only; resolved and ended records dropped)
- [x] Jönköping Energi (Jönköping) — now — `se-jonkoping-energi` (official operational info JSON; electricity only; no coordinates or customer counts)
- [x] Borlänge Energi (Borlänge, Dalarna) — now — `se-borlange-kurbit` (Kurbit status JSON; Borlänge Energi events only)
- [x] Mälarenergi Elnät (Västerås) — now — `se-malarenergi` (Trimble DMS `driftinfo.malarenergi.se/NisOutageMap/geoserver-api/GetApplicationData`, `scopes.c`)
- [x] Öresundskraft (Helsingborg and Ängelholm) — now — `se-oresundskraft` (Trimble DMS `driftinformation.oresundskraft.se/OutageMap/geoserver-api/GetApplicationData`)
- [x] Skellefteå Kraft (Skellefteå, Västerbotten) — now — `se-skekraft` (driftinfo3-api /api/disturbances, same single call the site makes; active = Fixed false; point or polygon centroid)
- [x] Göteborg Energi (Gothenburg and Partille) — now — `se-goteborg` (electricity-only active KML `FilteredOutagesKml.ashx?type=36857905&active=1`; customer counts + WGS84 polygons/points; Europe/Stockholm)
- [x] Elvia (Oslo, Viken, Innlandet) — now — `no-elvia`
- [x] Glitre Nett (Agder and Glitre, including Norgesnett) — now — `no-glitre-nett` (`stromstans.glitrenett.no/api/utfall/pagaende` + `/kommende` GeoJSON; NUM_AB = affected customers)
- [x] Lede (Vestfold and Telemark) — now — `no-lede` (Trimble DMS)
- [x] SWM (Munich) — now — `de-swm-munich`
- [x] e-netz Südhessen (Darmstadt and southern Hesse) — now — `de-e-netz-sudhessen` (`enetzinfomap.e-netz-suedhessen.de/api/v1/gridFailures/?type=strom&stakeholder=907`; `/breakupMapData/907` is construction sites (Baustellen), not supply interruptions, so not published)
- [ ] Stromnetz Berlin (Berlin) — now
- [ ] störungsauskunft.de (about 80% of Germany) — now — excluded: industry aggregator (HTTP 401); use direct DSO feeds only
- [x] Enedis (mainland France, 160 largest communes) — spatial — `fr-enedis` (`etl/adapters/enedis.ts`). Undocumented commune AJAX `https://www.enedis.fr/panne-interruption-ajax`. Tier-1 communes every cycle, the next 120 every 30 minutes, HTTP 400 régies skipped after the first miss. Point is the commune centroid, or the Paris/Lyon/Marseille arrondissement centroid when `codeInsee` is one.
- [ ] Strasbourg Électricité Réseaux (Bas-Rhin) — now — map taken down
- [ ] RESA (Liège province) — now — operator refused republication
- [x] E-REDES (mainland Portugal, planned work) — not — `pt-eredes-planned` (OpenDataSoft `network-scheduling-work`, CC BY 4.0; planned supply interruptions only, no live faults). No coordinates in the source: placed at the parish centroid, using the postal code to find the municipality because some municipality/parish labels are wrong. No customer counts published
- [x] Veitur (Reykjavík capital area, planned work) — now — `is-veitur` (__NEXT_DATA__ hits filtered to classification `Rafmagn`, excluding `finished`; ISN93/EPSG:3057 polygons converted to WGS84; customers_affected is null)
- [ ] HEP ODS (Croatia, planned work by settlement) — now

## Australia and New Zealand

- [x] Energex (south-east Queensland) — spatial — `au-energex`
- [x] CitiPower and Powercor (central Melbourne, western and central Victoria) — spatial — `au-powercor`
- [x] AusNet (eastern Victoria, Melbourne north and east) — spatial — `au-ausnet`
- [x] Western Power (Perth and south-west Western Australia) — spatial — `au-western-power`
- [x] Endeavour Energy (western Sydney, Blue Mountains, Illawarra, South Coast) — spatial — `au-endeavour` (OpenDataSoft `outagecustomerlive`)
- [x] Ausgrid (Sydney, Central Coast, Hunter) — spatial — `au-ausgrid` (FeatureServer `NSW_AusGrid_Outages` layers 1 and 2)
- [ ] Essential Energy (regional New South Wales) — now — official page 404 from powercut
- [x] United Energy (south-east Melbourne and the Mornington Peninsula) — now — `au-united-energy` (United Energy CloudFront `outages-v2.json`)
- [ ] Evoenergy (Canberra, ACT) — now
- [x] TasNetworks (Tasmania, King Island, Flinders Island) — now — `au-tasnetworks` (Tasmanian Government theLIST `Public/Infrastructure/MapServer/72`)
- [x] Jemena (north-west Melbourne) — not — `au-jemena` planned only (official planned-outages table `www.jemena.com.au/api/ElectricityOutage/electricity-outage`, suburb centroids; no customer counts). Live map feed `poweroutages.jemena.com.au/data/all-outages.json` is a CloudFront country geo-restriction outside Australia
- [x] Orion (Christchurch and central Canterbury) — now — `nz-orion`
- [x] Wellington Electricity (Wellington, Porirua, Hutt Valley) — now — `nz-welectricity`
- [x] WEL Networks (Hamilton and the Waikato) — now — `nz-wel`
- [x] Northpower (Whangārei and Kaipara) — now — `nz-northpower`
- [x] Aurora Energy (Dunedin, Central Otago and Queenstown) — spatial — `nz-aurora-energy` (Umbraco GeoJSON)
- [x] Firstlight Network (Gisborne, Wairoa and East Coast) — now — `nz-firstlight-network` (official HTML outage table)
- [ ] Powerco (Taranaki, Whanganui, Manawatū, Wairarapa, Tauranga, Coromandel) — now

## Japan

- [x] Hokkaido Electric Power Network (Hokkaido) — spatial
- [x] Tohoku Electric Power Network (Aomori, Iwate, Akita, Miyagi, Yamagata, Fukushima, Niigata) — spatial
- [x] Hokuriku Electric Power T&D (Toyama, Ishikawa, Fukui) — spatial
- [x] Kansai Transmission and Distribution (Osaka, Kyoto, Hyogo, Nara, Shiga, Wakayama) — spatial
- [x] Chugoku Electric Power Network (Tottori, Shimane, Okayama, Hiroshima, Yamaguchi) — spatial
- [x] Shikoku Electric Power T&D (Kagawa, Tokushima, Ehime, Kochi) — spatial
- [x] Kyushu Electric Power T&D (Fukuoka, Saga, Nagasaki, Kumamoto, Oita, Miyazaki, Kagoshima) — spatial
- [x] TEPCO Power Grid (Tokyo and Kanto) — spatial — registered only when `JAPAN_EGRESS_PROXY_URL` is set
- [x] Chubu Electric Power Grid (Aichi, Shizuoka, Mie, Gifu, Nagano) — spatial — same proxy gate
- [x] Okinawa Electric Power (Okinawa) — spatial — same proxy gate

## Latin America, Africa, Taiwan

- [x] CEMIG (Minas Gerais) — spatial — `br-cemig`
- [x] Edesur (southern Buenos Aires) — spatial — `ar-edesur`
- [ ] Enel São Paulo (São Paulo and 23 surrounding municipalities) — not — municipality table. Join `IdMunicipio` to the boundary GeoJSON
- [ ] Enel Rio (Niterói, São Gonçalo and 64 other municipalities in Rio de Janeiro state) — not — same table pattern
- [ ] Enel Ceará (Ceará) — not — same table pattern
- [x] Edenor (northern Buenos Aires and the northern and western suburbs) — spatial — `ar-ba-edenor` (ENRE `data_EDN.js` + `Datos_PaginaWeb.js`)
- [ ] Taipower (Taiwan, planned work by district) — now — `d077004/001.zip` returned 200. Confirm it is data.gov.tw 26144
- [ ] City of Cape Town (municipal network, not Eskom areas) — now
- [x] HEDNO (Greece, planned work by municipality) — now — `gr-hedno` (planned-outages per prefecture, refreshed every 2 h in batches of 4 prefectures per cycle (8 during initial fill), oldest first; live faults from power-failures/prefecture-outages using faultsPrefectureId, up to 30 prefectures per cycle, oldest first; each fetch bounded to about 17 s, 3 concurrent requests, disk cache; no coordinates, placed by municipality lookup; planned windows over 31 days dropped; no customer counts). Earlier HTTP 500s came from querying faults with the planned-outage id

## Ukraine schedules

Not in `sources.json`. Region point only. The Yasno URL returned HTML.

- [ ] DTEK Kyiv Electric Networks (Kyiv) — now
- [ ] DTEK Dnipro Electric Networks (Dnipro) — now
- [ ] Central Energy Company (Dnipro) — now
- [ ] Lvivoblenergo (Lviv oblast) — now
- [ ] Cherkasyoblenergo (Cherkasy oblast) — now

## Switzerland

- [x] BKW Energie AG (canton Bern and parts of neighbouring cantons) — spatial — `ch-bkw` (`etl/adapters/bkw.ts`). Transformer-station points from `https://api-outage.bkw.ch/api/services/trafo/state?supplier=bkw` (only `supplyState == FAILURE`), service-territory MultiPolygon from `/api/services/supplier?supplier=bkw` (cached daily, written to `service-territories.geojson`). `/supplyZone/state` is probed best-effort (frequent HTTP 500) and skipped on failure
- [ ] outage.ch aggregate and the other Swiss operators (Romande Energie, ewl, IWB, CKW, SES, AIL, ewz) — see disasterdb/power-outage-data-sources `catalogs/switzerland_power_outage_sources.md`

## US Wave 22

- [x] NorthWestern Energy — already registered as us-mt-northwestern and us-sd-northwestern, split by longitude. Not duplicated.
- [x] Federated REA — us-mn-federatedrea (STAR GeoServer FederatedPublic:PublicMap), covers MN and the IA sliver. EIA 6258.
- [x] McKenzie Electric Cooperative — us-nd-mckenzie (Milsoft). Headquarters is Watford City, North Dakota. EIA 12087.
- [x] Avista Montana — skipped. Existing us-wa-avista uses the same Kubra instance and view, and its county report includes Montana counties Sanders and Mineral.
- [x] Vermont municipal utilities — already registered from VTOutages except Ludlow, whose asOfDate is 2024-08-05 and stays on ODIN.
- [ ] Missouri and Iowa co-ops listed only on outages.amec.org or iowarec.org — not wired. Those association maps are excluded. Crawford and United legacy GWT maps are not supported by the existing NISC adapter.
