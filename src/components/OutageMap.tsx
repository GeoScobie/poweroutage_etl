import L from 'leaflet';
import { useEffect, useRef } from 'react';
import {
  formatCompactNumber,
  type CountyAreaSummary,
  type MapLayerVisibility,
  type MapTheme,
  type NormalizedOutage,
  type RegionSummary,
} from '../types/outages.ts';

interface OutageMapProps {
  outages: NormalizedOutage[];
  regions: RegionSummary[];
  counties: CountyAreaSummary[];
  layers: MapLayerVisibility;
  selectedOutage: NormalizedOutage | null;
  selectedRegion: string | null;
  selectedCounty: CountyAreaSummary | null;
  onSelectOutage: (outage: NormalizedOutage | null) => void;
  onSelectRegion: (regionCode: string) => void;
  onSelectCounty: (county: CountyAreaSummary) => void;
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

export function OutageMap({
  outages,
  regions,
  counties,
  layers,
  selectedOutage,
  selectedRegion,
  selectedCounty,
  onSelectOutage,
  onSelectRegion,
  onSelectCounty,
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
  const stateLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const countyLabelGroupRef = useRef<L.LayerGroup | null>(null);
  const canvasRendererRef = useRef<L.Canvas | null>(null);
  const layerByIdRef = useRef<Map<string, L.Path[]>>(new Map());
  const selectedIdRef = useRef<string | null>(null);
  const outagesByIdRef = useRef<Map<string, NormalizedOutage>>(new Map());

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const canvasRenderer = L.canvas({ padding: 0.5 });
    canvasRendererRef.current = canvasRenderer;

    const map = L.map(el, {
      center: [28, -25],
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
    countyLabelGroupRef.current = L.layerGroup().addTo(map);
    stateLabelGroupRef.current = L.layerGroup().addTo(map);

    map.on('click', () => {
      onSelectOutage(null);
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
      stateLabelGroupRef.current = null;
      countyLabelGroupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  // Smooth region/county/utility camera transitions
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(viewportBounds, {
      padding: [36, 36],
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

  // Render individual GeoJSON polygons and severity-scaled point markers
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

  // Render State / Province numeric overlay badges on the map
  useEffect(() => {
    const group = stateLabelGroupRef.current;
    if (!group) return;
    group.clearLayers();

    if (!layers.stateNumbers) return;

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

      const code = escapeHtml(shortRegionLabel(r.region));
      const val = escapeHtml(formatCompactNumber(r.customers_affected));
      const title = escapeHtml(
        `${r.region_name}: ${r.customers_affected.toLocaleString()} out / ${
          r.customers_served ? r.customers_served.toLocaleString() : '—'
        } tracked`
      );

      const icon = L.divIcon({
        className: 'map-num-icon',
        html: `<div class="map-state-chip ${severityClass}" title="${title}"><span class="map-state-code">${code}</span><span class="map-state-val">${val}</span></div>`,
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

      marker.addTo(group);
    }
  }, [regions, layers.stateNumbers, selectedRegion, onSelectRegion]);

  // Render County / Municipality numeric overlays AND county polygons (Kubra thematic boundaries)
  useEffect(() => {
    const polyGroup = countyPolyGroupRef.current;
    const labelGroup = countyLabelGroupRef.current;
    const renderer = canvasRendererRef.current;
    if (!polyGroup || !labelGroup || !renderer) return;

    polyGroup.clearLayers();
    labelGroup.clearLayers();

    if (!layers.countyNumbers) return;

    // Limit county markers to active counties with outages (top 140 when global, all active when state-scoped)
    const activeCounties = counties.filter(
      (c) => c.customers_affected > 0 || c.outages_count > 0 || c.id === selectedCounty?.id
    );
    const displayCounties = selectedRegion
      ? activeCounties.slice(0, 180)
      : activeCounties.slice(0, 90);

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
            fillOpacity: isSelected ? 0.24 : 0.12,
            weight: isSelected ? 2.2 : 1.1,
            dashArray: isSelected ? undefined : '4 3',
          });
          poly.on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            onSelectCounty(c);
          });
          poly.addTo(polyGroup);
        }
      }

      if (c.location) {
        const label = escapeHtml(shortCountyLabel(c.name));
        const val = escapeHtml(formatCompactNumber(c.customers_affected));
        const title = escapeHtml(
          `${c.name} (${c.region}): ${c.customers_affected.toLocaleString()} out${
            c.customers_served ? ` / ${c.customers_served.toLocaleString()} tracked` : ''
          }`
        );

        const icon = L.divIcon({
          className: 'map-num-icon',
          html: `<div class="map-county-chip ${isSelected ? 'is-active' : ''}" title="${title}"><span>${label}</span><span class="map-county-val">${val}</span></div>`,
          iconSize: [0, 0],
        });

        const marker = L.marker([c.location.lat, c.location.lng], {
          icon,
          zIndexOffset: isSelected ? 950 : 200,
        });
        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectCounty(c);
        });
        marker.addTo(labelGroup);
      }
    }
  }, [counties, layers.countyNumbers, selectedRegion, selectedCounty, onSelectCounty]);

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
      aria-label="Global Power Outage GeoJSON Map"
    />
  );
}
