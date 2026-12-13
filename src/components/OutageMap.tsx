import L from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import {
  formatCompactNumber,
  type CountrySummary,
  type CountyAreaSummary,
  type DashboardMode,
  type MapLayerVisibility,
  type MapTheme,
  type NormalizedOutage,
  type RegionSummary,
  type UtilityBreakdownRow,
  type UtilityMapPoint,
} from '../types/outages.ts';
import { getFlagSvgHtml } from '../utils/flags.tsx';

export type ActiveAdminLevel = 'country' | 'region' | 'county';

interface OutageMapProps {
  dashboardMode: DashboardMode;
  outages: NormalizedOutage[];
  countries: CountrySummary[];
  regions: RegionSummary[];
  counties: CountyAreaSummary[];
  utilityPoints: UtilityMapPoint[];
  layers: MapLayerVisibility;
  selectedOutage: NormalizedOutage | null;
  selectedCountry: string | null;
  selectedRegion: string | null;
  selectedCounty: CountyAreaSummary | null;
  selectedUtilityId: string | null;
  onSelectOutage: (outage: NormalizedOutage | null) => void;
  onSelectCountry: (country: string) => void;
  onSelectRegion: (regionCode: string) => void;
  onSelectCounty: (county: CountyAreaSummary) => void;
  onSelectUtility: (utility: UtilityBreakdownRow) => void;
  onZoomLevelChange?: (level: ActiveAdminLevel, zoom: number) => void;
  viewportBounds: [[number, number], [number, number]];
  viewportTrigger: number;
  focusOutage: NormalizedOutage | null;
  focusTrigger: number;
  theme: MapTheme;
}

const TILE_LAYERS: Record<MapTheme, { url: string; attribution: string }> = {
  dark: {
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
  },
  light: {
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
  },
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function markerRadius(customers: number | null): number {
  if (customers === null || customers <= 0) return 4.5;
  if (customers < 10) return 5;
  return Math.min(14, 4.5 + Math.log10(customers + 1) * 2.6);
}

function outageColors(outage: NormalizedOutage, isSelected: boolean) {
  if (isSelected) {
    return {
      stroke: '#38BDF8',
      fill: '#38BDF8',
      fillOpacity: 0.42,
      weight: 2.5,
    };
  }
  if (outage.outage_type === 'planned') {
    return {
      stroke: '#FBBF24',
      fill: '#F59E0B',
      fillOpacity: 0.32,
      weight: 1.4,
    };
  }
  return {
    stroke: '#FCA5A5',
    fill: '#EF4444',
    fillOpacity: 0.34,
    weight: 1.4,
  };
}

function shortRegionLabel(regionCode: string): string {
  const parts = regionCode.split('-');
  if (parts.length === 2 && parts[1] !== 'ALL') return parts[1];
  return parts[0];
}

function shortCountyLabel(name: string): string {
  return name.replace(/\s+County$/i, '').slice(0, 18);
}

function resolveAdminLevel(
  zoom: number,
  selectedCountry: string | null,
  selectedRegion: string | null,
  selectedCounty: CountyAreaSummary | null
): ActiveAdminLevel {
  if (selectedCounty || selectedRegion || zoom >= 7) return 'county';
  if (selectedCountry || zoom >= 4) return 'region';
  return 'country';
}

export function OutageMap({
  dashboardMode,
  outages,
  countries,
  regions,
  counties,
  utilityPoints,
  layers,
  selectedOutage,
  selectedCountry,
  selectedRegion,
  selectedCounty,
  selectedUtilityId,
  onSelectOutage,
  onSelectCountry,
  onSelectRegion,
  onSelectCounty,
  onSelectUtility,
  onZoomLevelChange,
  viewportBounds,
  viewportTrigger,
  focusOutage,
  focusTrigger,
  theme,
}: OutageMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const countyPolyGroupRef = useRef<L.LayerGroup | null>(null);
  const polygonGroupRef = useRef<L.LayerGroup | null>(null);
  const markerGroupRef = useRef<L.LayerGroup | null>(null);
  const overlayLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const canvasRendererRef = useRef<L.Canvas | null>(null);
  const layerByIdRef = useRef<Map<string, L.Path[]>>(new Map());
  const selectedIdRef = useRef<string | null>(null);
  const outagesByIdRef = useRef<Map<string, NormalizedOutage>>(new Map());

  const [currentZoom, setCurrentZoom] = useState(2);

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const canvasRenderer = L.canvas({ padding: 0.5 });
    canvasRendererRef.current = canvasRenderer;

    const map = L.map(el, {
      center: [22, -20],
      zoom: 2,
      minZoom: 2,
      maxZoom: 18,
      zoomControl: false,
      worldCopyJump: true,
      preferCanvas: true,
    });

    L.control.zoom({ position: 'topleft' }).addTo(map);

    const tile = L.tileLayer(TILE_LAYERS[theme].url, {
      attribution: TILE_LAYERS[theme].attribution,
      subdomains: 'abcd',
      maxZoom: 19,
    }).addTo(map);
    tileLayerRef.current = tile;

    countyPolyGroupRef.current = L.layerGroup().addTo(map);
    polygonGroupRef.current = L.layerGroup().addTo(map);
    markerGroupRef.current = L.layerGroup().addTo(map);
    overlayLabelGroupRef.current = L.layerGroup().addTo(map);

    map.on('click', () => {
      onSelectOutage(null);
    });

    map.on('zoomend', () => {
      setCurrentZoom(map.getZoom());
    });

    mapRef.current = map;

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      countyPolyGroupRef.current = null;
      polygonGroupRef.current = null;
      markerGroupRef.current = null;
      overlayLabelGroupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const adminLevel = resolveAdminLevel(
    currentZoom,
    selectedCountry,
    selectedRegion,
    selectedCounty
  );

  useEffect(() => {
    onZoomLevelChange?.(adminLevel, currentZoom);
  }, [adminLevel, currentZoom, onZoomLevelChange]);

  // Swap basemap tiles on theme toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    const cfg = TILE_LAYERS[theme];
    tileLayerRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      subdomains: 'abcd',
      maxZoom: 19,
    }).addTo(map);
    tileLayerRef.current.bringToBack();
  }, [theme]);

  // Smooth camera transitions
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(viewportBounds, {
      padding: [40, 40],
      maxZoom: 11,
      animate: viewportTrigger > 0,
      duration: 0.65,
    });
  }, [viewportBounds, viewportTrigger]);

  // Focus specific incident when requested from sidebar or inspector
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusOutage || focusTrigger === 0) return;

    if (focusOutage.polygon?.coordinates?.[0]?.length) {
      const latLngs = focusOutage.polygon.coordinates[0]
        .filter((pt) => Array.isArray(pt) && pt.length >= 2)
        .map(([lng, lat]) => [lat, lng] as [number, number]);
      if (latLngs.length >= 3) {
        map.fitBounds(L.latLngBounds(latLngs), {
          padding: [72, 72],
          maxZoom: 14,
          animate: true,
          duration: 0.6,
        });
        return;
      }
    }

    if (focusOutage.location) {
      map.flyTo([focusOutage.location.lat, focusOutage.location.lng], 12, {
        animate: true,
        duration: 0.6,
      });
    }
  }, [focusOutage, focusTrigger]);

  // Render individual outage polygons and severity-scaled point markers
  useEffect(() => {
    const polyGroup = polygonGroupRef.current;
    const markerGroup = markerGroupRef.current;
    const renderer = canvasRendererRef.current;
    if (!polyGroup || !markerGroup || !renderer) return;

    polyGroup.clearLayers();
    markerGroup.clearLayers();

    if (!layers.incidents) {
      layerByIdRef.current = new Map();
      outagesByIdRef.current = new Map();
      return;
    }

    const layerById = new Map<string, L.Path[]>();
    const byId = new Map<string, NormalizedOutage>();

    const ordered = [...outages].sort(
      (a, b) => (a.customers_affected ?? 0) - (b.customers_affected ?? 0)
    );

    for (const outage of ordered) {
      byId.set(outage.id, outage);
      const isSelected = outage.id === selectedIdRef.current;
      const colors = outageColors(outage, isSelected);
      const paths: L.Path[] = [];

      if (outage.polygon?.coordinates?.length) {
        const rings = outage.polygon.coordinates
          .map((ring) =>
            ring
              .filter(
                (pt) =>
                  Array.isArray(pt) &&
                  pt.length >= 2 &&
                  Number.isFinite(pt[0]) &&
                  Number.isFinite(pt[1])
              )
              .map(([lng, lat]) => [lat, lng] as [number, number])
          )
          .filter((ring) => ring.length >= 3);

        if (rings.length > 0) {
          const poly = L.polygon(rings, {
            renderer,
            color: colors.stroke,
            fillColor: colors.fill,
            fillOpacity: isSelected ? 0.38 : 0.22,
            weight: isSelected ? 2.5 : 1.3,
          });
          poly.on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            onSelectOutage(outage);
          });
          poly.addTo(polyGroup);
          paths.push(poly);
        }
      }

      if (outage.location) {
        const marker = L.circleMarker([outage.location.lat, outage.location.lng], {
          renderer,
          radius: isSelected
            ? markerRadius(outage.customers_affected) + 2
            : markerRadius(outage.customers_affected),
          color: colors.stroke,
          fillColor: colors.fill,
          fillOpacity: isSelected ? 0.92 : outage.polygon ? 0.72 : 0.78,
          weight: isSelected ? 2.4 : 1.1,
        });
        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectOutage(outage);
        });
        marker.addTo(markerGroup);
        paths.push(marker);
      }

      if (paths.length > 0) {
        layerById.set(outage.id, paths);
      }
    }

    layerByIdRef.current = layerById;
    outagesByIdRef.current = byId;
  }, [outages, layers.incidents, onSelectOutage]);

  // Render zoom-adaptive Admin Area overlays (Country -> State/Sub-region -> County/Municipality) OR Utility overlays
  useEffect(() => {
    const labelGroup = overlayLabelGroupRef.current;
    const countyPolyGroup = countyPolyGroupRef.current;
    const renderer = canvasRendererRef.current;
    if (!labelGroup || !countyPolyGroup || !renderer) return;

    labelGroup.clearLayers();
    countyPolyGroup.clearLayers();

    if (!layers.adminNumbers) return;

    // MODE B: BY UTILITY — show utility company badges with flags at active service centroids
    if (dashboardMode === 'utility') {
      const displayUtils = utilityPoints
        .filter(
          (pt) =>
            pt.utility.customers_out > 0 ||
            pt.utility.outages_count > 0 ||
            pt.utility.utility_id === selectedUtilityId
        )
        .slice(0, currentZoom >= 5 ? 80 : 36);

      for (const { utility, location } of displayUtils) {
        const isActive = selectedUtilityId === utility.utility_id;
        const severityClass = isActive
          ? 'is-active'
          : utility.customers_out >= 3000
            ? 'is-high'
            : '';

        const flagHtml = getFlagSvgHtml(utility.country, utility.region, 15, 10);
        const nameHtml = escapeHtml(utility.utility_name);
        const valHtml = escapeHtml(formatCompactNumber(utility.customers_out));
        const title = escapeHtml(
          `${utility.utility_name} (${utility.region_name}): ${utility.customers_out.toLocaleString()} out${
            utility.customers_tracked
              ? ` / ${utility.customers_tracked.toLocaleString()} tracked`
              : ''
          }`
        );

        const icon = L.divIcon({
          className: 'map-num-icon',
          html: `<div class="map-utility-chip ${severityClass}" title="${title}">${flagHtml}<span class="map-utility-name">${nameHtml}</span><span class="map-utility-val">${valHtml}</span></div>`,
          iconSize: [0, 0],
        });

        const marker = L.marker([location.lat, location.lng], {
          icon,
          zIndexOffset: isActive ? 950 : utility.customers_out >= 3000 ? 600 : 300,
        });
        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectUtility(utility);
        });
        marker.addTo(labelGroup);
      }
      return;
    }

    // MODE A: BY ADMIN AREA — zoom-adaptive Country -> State/Sub-region -> County/Municipality
    if (adminLevel === 'country') {
      for (const c of countries) {
        const isActive = selectedCountry === c.country;
        const severityClass = isActive
          ? 'is-active'
          : c.customers_affected >= 10_000
            ? 'is-high'
            : c.customers_affected >= 1_000
              ? 'is-med'
              : '';

        const flagHtml = getFlagSvgHtml(c.country, null, 18, 12);
        const label = escapeHtml(c.country_name);
        const val = escapeHtml(formatCompactNumber(c.customers_affected));
        const title = escapeHtml(
          `${c.country_name}: ${c.customers_affected.toLocaleString()} out / ${
            c.customers_served ? c.customers_served.toLocaleString() : '—'
          } tracked`
        );

        const icon = L.divIcon({
          className: 'map-num-icon',
          html: `<div class="map-country-chip ${severityClass}" title="${title}">${flagHtml}<span class="map-country-name">${label}</span><span class="map-country-val">${val}</span></div>`,
          iconSize: [0, 0],
        });

        const marker = L.marker([c.location.lat, c.location.lng], {
          icon,
          zIndexOffset: isActive ? 950 : c.customers_affected >= 10_000 ? 700 : 400,
        });
        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectCountry(c.country);
        });
        marker.addTo(labelGroup);
      }
      return;
    }

    if (adminLevel === 'region') {
      for (const r of regions) {
        if (!r.location) continue;
        if (r.customers_affected === 0 && r.outages_count === 0) continue;

        const isActive = selectedRegion === r.region;
        const severityClass = isActive
          ? 'is-active'
          : r.customers_affected >= 5000 || (r.percent_out !== null && r.percent_out >= 1)
            ? 'is-high'
            : r.customers_affected >= 500
              ? 'is-med'
              : '';

        const flagHtml = getFlagSvgHtml(r.country, r.region, 15, 10);
        const code = escapeHtml(shortRegionLabel(r.region));
        const val = escapeHtml(formatCompactNumber(r.customers_affected));
        const title = escapeHtml(
          `${r.region_name}: ${r.customers_affected.toLocaleString()} out / ${
            r.customers_served ? r.customers_served.toLocaleString() : '—'
          } tracked`
        );

        const icon = L.divIcon({
          className: 'map-num-icon',
          html: `<div class="map-state-chip ${severityClass}" title="${title}">${flagHtml}<span class="map-state-code">${code}</span><span class="map-state-val">${val}</span></div>`,
          iconSize: [0, 0],
        });

        const marker = L.marker([r.location.lat, r.location.lng], {
          icon,
          zIndexOffset: isActive ? 900 : r.customers_affected >= 5000 ? 600 : 300,
        });
        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectRegion(r.region);
        });
        marker.addTo(labelGroup);
      }
      return;
    }

    // adminLevel === 'county': show county/municipality boundaries & numeric labels
    const activeCounties = counties.filter(
      (c) => c.customers_affected > 0 || c.outages_count > 0 || c.id === selectedCounty?.id
    );
    const displayCounties = selectedRegion
      ? activeCounties.slice(0, 180)
      : activeCounties.slice(0, 120);

    for (const c of displayCounties) {
      const isSelected = selectedCounty?.id === c.id;

      if (c.polygon?.coordinates?.length) {
        const rings = c.polygon.coordinates
          .map((ring) =>
            ring
              .filter(
                (pt) =>
                  Array.isArray(pt) &&
                  pt.length >= 2 &&
                  Number.isFinite(pt[0]) &&
                  Number.isFinite(pt[1])
              )
              .map(([lng, lat]) => [lat, lng] as [number, number])
          )
          .filter((ring) => ring.length >= 3);

        if (rings.length > 0) {
          const poly = L.polygon(rings, {
            renderer,
            color: isSelected ? '#38BDF8' : '#F59E0B',
            fillColor: isSelected ? '#38BDF8' : '#F59E0B',
            fillOpacity: isSelected ? 0.24 : 0.11,
            weight: isSelected ? 2.2 : 1.1,
            dashArray: isSelected ? undefined : '4 3',
          });
          poly.on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            onSelectCounty(c);
          });
          poly.addTo(countyPolyGroup);
        }
      }

      if (c.location) {
        const flagHtml = getFlagSvgHtml(c.country, c.region, 13, 9);
        const label = escapeHtml(shortCountyLabel(c.name));
        const val = escapeHtml(formatCompactNumber(c.customers_affected));
        const title = escapeHtml(
          `${c.name} (${c.region}): ${c.customers_affected.toLocaleString()} out${
            c.customers_served ? ` / ${c.customers_served.toLocaleString()} tracked` : ''
          }`
        );

        const icon = L.divIcon({
          className: 'map-num-icon',
          html: `<div class="map-county-chip ${isSelected ? 'is-active' : ''}" title="${title}">${flagHtml}<span>${label}</span><span class="map-county-val">${val}</span></div>`,
          iconSize: [0, 0],
        });

        const marker = L.marker([c.location.lat, c.location.lng], {
          icon,
          zIndexOffset: isSelected ? 950 : 220,
        });
        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectCounty(c);
        });
        marker.addTo(labelGroup);
      }
    }
  }, [
    dashboardMode,
    adminLevel,
    currentZoom,
    countries,
    regions,
    counties,
    utilityPoints,
    layers.adminNumbers,
    selectedCountry,
    selectedRegion,
    selectedCounty,
    selectedUtilityId,
    onSelectCountry,
    onSelectRegion,
    onSelectCounty,
    onSelectUtility,
  ]);

  // Update selection highlight without redrawing all features
  useEffect(() => {
    const prevId = selectedIdRef.current;
    const nextId = selectedOutage?.id ?? null;
    selectedIdRef.current = nextId;

    const restyle = (id: string | null, selected: boolean) => {
      if (!id) return;
      const outage = outagesByIdRef.current.get(id);
      const paths = layerByIdRef.current.get(id);
      if (!outage || !paths) return;

      const colors = outageColors(outage, selected);
      for (const path of paths) {
        if (path instanceof L.CircleMarker) {
          path.setStyle({
            color: colors.stroke,
            fillColor: colors.fill,
            fillOpacity: selected ? 0.94 : outage.polygon ? 0.72 : 0.78,
            weight: selected ? 2.5 : 1.1,
          });
          path.setRadius(
            selected
              ? markerRadius(outage.customers_affected) + 2.5
              : markerRadius(outage.customers_affected)
          );
        } else {
          path.setStyle({
            color: colors.stroke,
            fillColor: colors.fill,
            fillOpacity: selected ? 0.38 : 0.22,
            weight: selected ? 2.5 : 1.3,
          });
        }
        if (selected) {
          path.bringToFront();
        }
      }
    };

    if (prevId && prevId !== nextId) {
      restyle(prevId, false);
    }
    if (nextId) {
      restyle(nextId, true);
    }
  }, [selectedOutage]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full"
      aria-label="poweroutagemap.live Interactive Power Outage Map"
    />
  );
}
