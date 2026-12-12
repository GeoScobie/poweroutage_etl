/**
 * Geospatial utilities for Web Mercator quadkeys, Google Encoded Polylines,
 * and GeoJSON polygon centroid calculations.
 */

import type { GeoPoint, GeoPolygon } from '../types.ts';

export function latLngToTile(
  lat: number,
  lng: number,
  zoom: number
): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

export function tileToQuadkey(x: number, y: number, zoom: number): string {
  let quadkey = '';
  for (let i = zoom; i > 0; i--) {
    let digit = 0;
    const mask = 1 << (i - 1);
    if ((x & mask) !== 0) digit += 1;
    if ((y & mask) !== 0) digit += 2;
    quadkey += digit.toString();
  }
  return quadkey;
}

/**
 * Generates all Web Mercator quadkeys covering a [minLat, minLng, maxLat, maxLng] bbox at a given zoom.
 */
export function bboxToQuadkeys(
  bbox: [number, number, number, number],
  zoom: number
): string[] {
  const minLat = Math.min(bbox[0], bbox[2]);
  const maxLat = Math.max(bbox[0], bbox[2]);
  const minLng = Math.min(bbox[1], bbox[3]);
  const maxLng = Math.max(bbox[1], bbox[3]);
  const nw = latLngToTile(maxLat, minLng, zoom);
  const se = latLngToTile(minLat, maxLng, zoom);
  const keys: string[] = [];
  for (let x = nw.x; x <= se.x; x++) {
    for (let y = nw.y; y <= se.y; y++) {
      keys.push(tileToQuadkey(x, y, zoom));
    }
  }
  return keys;
}

/**
 * Kubra V2 quadkey hash: last 3 characters of quadkey reversed (no slashes).
 * E.g. "030223" -> "322".
 */
export function kubraQuadkeyHash(quadkey: string): string {
  return quadkey.slice(-3).split('').reverse().join('');
}

/**
 * Decodes a Google Encoded Polyline string into [lat, lng] pairs.
 * Used by Kubra Storm Center and legacy iFactor Storm Center.
 */
export function decodePolyline(encoded: string): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let byte = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dLat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    result = 0;
    shift = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dLng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += dLng;

    points.push([lat / 1e5, lng / 1e5]);
  }

  return points;
}

/**
 * Converts a flat [lng1, lat1, lng2, lat2, ...] array into a closed GeoJSON Polygon.
 */
export function flatLngLatArrayToPolygon(flat: number[]): GeoPolygon | null {
  if (!Array.isArray(flat) || flat.length < 6 || flat.length % 2 !== 0) {
    return null;
  }
  const ring: number[][] = [];
  for (let i = 0; i < flat.length; i += 2) {
    ring.push([flat[i], flat[i + 1]]);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

/**
 * Converts decoded polyline [lat, lng] pairs into a closed GeoJSON Polygon ([[lng, lat], ...]).
 */
export function latLngPairsToPolygon(
  pairs: Array<[number, number]>
): GeoPolygon | null {
  if (pairs.length < 3) return null;
  const ring: number[][] = pairs.map(([lat, lng]) => [lng, lat]);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

/**
 * Computes a simple vertex-average centroid for a GeoJSON Polygon ring.
 */
export function polygonCentroid(polygon: GeoPolygon | null): GeoPoint | null {
  if (!polygon || !polygon.coordinates?.[0]?.length) return null;
  const ring = polygon.coordinates[0];
  const count =
    ring.length > 1 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
      ? ring.length - 1
      : ring.length;
  if (count <= 0) return null;

  let sumLng = 0;
  let sumLat = 0;
  for (let i = 0; i < count; i++) {
    sumLng += ring[i][0];
    sumLat += ring[i][1];
  }
  return {
    lat: Number((sumLat / count).toFixed(6)),
    lng: Number((sumLng / count).toFixed(6)),
  };
}
