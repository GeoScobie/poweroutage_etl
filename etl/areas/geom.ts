/**
 * Minimal geometry helpers for the areas layer (no native deps).
 * Coordinates are [lng, lat] pairs in degrees.
 */

export type Pos = [number, number];
export type Ring = Pos[];
/** Polygon = [outer, ...holes]; MultiPolygon = Polygon[] */
export type Poly = Ring[];
export type MultiPoly = Poly[];

const KEY_SCALE = 1e7;
function key(p: Pos): string {
  return `${Math.round(p[0] * KEY_SCALE)},${Math.round(p[1] * KEY_SCALE)}`;
}

/**
 * Stitch OSM member ways into closed rings. Ways may be unordered and reversed.
 * Returns closed rings and the number of chains that could not be closed.
 */
export function stitchRings(ways: Pos[][]): { rings: Ring[]; unclosed: number } {
  const segs = ways.filter((w) => w.length >= 2).map((w) => w.slice());
  const used = new Array(segs.length).fill(false);
  const byEnd = new Map<string, number[]>();
  const add = (k: string, i: number) => {
    const a = byEnd.get(k);
    if (a) a.push(i);
    else byEnd.set(k, [i]);
  };
  segs.forEach((s, i) => {
    add(key(s[0]), i);
    add(key(s[s.length - 1]), i);
  });
  const rings: Ring[] = [];
  let unclosed = 0;
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain: Pos[] = segs[i].slice();
    let guard = 0;
    while (key(chain[0]) !== key(chain[chain.length - 1]) && guard++ < 100000) {
      const endK = key(chain[chain.length - 1]);
      const cands = (byEnd.get(endK) ?? []).filter((j) => !used[j]);
      if (!cands.length) break;
      const j = cands[0];
      used[j] = true;
      const s = segs[j];
      const piece = key(s[0]) === endK ? s : s.slice().reverse();
      for (let k = 1; k < piece.length; k++) chain.push(piece[k]);
    }
    if (chain.length >= 4 && key(chain[0]) === key(chain[chain.length - 1])) {
      chain[chain.length - 1] = chain[0];
      rings.push(chain);
    } else {
      unclosed++;
    }
  }
  return { rings, unclosed };
}

export function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] * r[i][1] - r[i][0] * r[j][1]);
  return a / 2;
}

export function pointInRing(p: Pos, r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPoly(p: Pos, poly: Poly): boolean {
  if (!poly.length || !pointInRing(p, poly[0])) return false;
  for (let h = 1; h < poly.length; h++) if (pointInRing(p, poly[h])) return false;
  return true;
}

export function pointInMulti(p: Pos, mp: MultiPoly): boolean {
  for (const poly of mp) if (pointInPoly(p, poly)) return true;
  return false;
}

export function bboxOfMulti(mp: MultiPoly): [number, number, number, number] {
  let a = 180, b = 90, c = -180, d = -90;
  for (const poly of mp) for (const p of poly[0]) {
    if (p[0] < a) a = p[0];
    if (p[1] < b) b = p[1];
    if (p[0] > c) c = p[0];
    if (p[1] > d) d = p[1];
  }
  return [a, b, c, d];
}

/** Assemble outer/inner rings into a MultiPolygon (holes assigned to the smallest containing outer). */
export function assembleMultiPolygon(outers: Ring[], inners: Ring[]): MultiPoly {
  const polys: Poly[] = outers.map((o) => [o]);
  const boxes = outers.map((o) => bboxOfMulti([[o]]));
  for (const h of inners) {
    const p = h[0];
    let best = -1;
    let bestArea = Infinity;
    for (let i = 0; i < outers.length; i++) {
      const bb = boxes[i];
      if (p[0] < bb[0] || p[0] > bb[2] || p[1] < bb[1] || p[1] > bb[3]) continue;
      if (pointInRing(p, outers[i])) {
        const a = Math.abs(ringArea(outers[i]));
        if (a < bestArea) {
          bestArea = a;
          best = i;
        }
      }
    }
    if (best >= 0) polys[best].push(h);
  }
  return polys;
}

// Douglas-Peucker on a closed ring, tolerance in degrees (scaled by cos(lat) for longitude).
function dp(points: Pos[], tol: number, kx: number): Pos[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = -1;
    let idx = -1;
    const [x1, y1] = points[s];
    const [x2, y2] = points[e];
    const dx = (x2 - x1) * kx;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    for (let i = s + 1; i < e; i++) {
      const px = (points[i][0] - x1) * kx;
      const py = points[i][1] - y1;
      let d: number;
      if (len2 === 0) d = px * px + py * py;
      else {
        let t = (px * dx + py * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const ex = px - t * dx;
        const ey = py - t * dy;
        d = ex * ex + ey * ey;
      }
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > t2 && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const out: Pos[] = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

export function simplifyRing(r: Ring, tol: number): Ring | null {
  if (tol <= 0) return r;
  if (r.length <= 4) return r;
  let latSum = 0;
  for (const p of r) latSum += p[1];
  const kx = Math.max(0.05, Math.cos(((latSum / r.length) * Math.PI) / 180));
  // Split the closed ring at the vertex farthest from the first, so DP has two fixed anchors.
  let far = 1;
  let farD = -1;
  for (let i = 1; i < r.length - 1; i++) {
    const dx = (r[i][0] - r[0][0]) * kx;
    const dy = r[i][1] - r[0][1];
    const d = dx * dx + dy * dy;
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const a = dp(r.slice(0, far + 1), tol, kx);
  const b = dp(r.slice(far), tol, kx);
  const out = a.concat(b.slice(1));
  if (out.length < 4) return null;
  return out;
}

export function simplifyMulti(mp: MultiPoly, tol: number): MultiPoly {
  const out: MultiPoly = [];
  for (const poly of mp) {
    const outer = simplifyRing(poly[0], tol);
    if (!outer) continue;
    const rings: Ring[] = [outer];
    for (let h = 1; h < poly.length; h++) {
      const hr = simplifyRing(poly[h], tol);
      if (hr) rings.push(hr);
    }
    out.push(rings);
  }
  return out;
}

export function roundMulti(mp: MultiPoly, decimals = 5): MultiPoly {
  const f = 10 ** decimals;
  const out: MultiPoly = [];
  for (const poly of mp) {
    const rings: Ring[] = [];
    for (const r of poly) {
      const nr: Ring = [];
      for (const p of r) {
        const q: Pos = [Math.round(p[0] * f) / f, Math.round(p[1] * f) / f];
        const last = nr[nr.length - 1];
        if (!last || last[0] !== q[0] || last[1] !== q[1]) nr.push(q);
      }
      if (nr.length >= 4) {
        nr[nr.length - 1] = nr[0];
        rings.push(nr);
      }
    }
    if (rings.length && rings[0].length >= 4) out.push(rings);
  }
  return out;
}

export function countVertices(mp: MultiPoly): number {
  let n = 0;
  for (const poly of mp) for (const r of poly) n += r.length;
  return n;
}

/** Representative point: centroid of the largest outer ring if inside, else a point on a scanline inside. */
export function representativePoint(mp: MultiPoly): Pos {
  let best: Ring | null = null;
  let bestA = -1;
  for (const poly of mp) {
    const a = Math.abs(ringArea(poly[0]));
    if (a > bestA) {
      bestA = a;
      best = poly[0];
    }
  }
  if (!best) return [0, 0];
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, j = best.length - 1; i < best.length; j = i++) {
    const f = best[j][0] * best[i][1] - best[i][0] * best[j][1];
    a += f;
    cx += (best[j][0] + best[i][0]) * f;
    cy += (best[j][1] + best[i][1]) * f;
  }
  if (a !== 0) {
    const c: Pos = [cx / (3 * a), cy / (3 * a)];
    if (pointInMulti(c, mp)) return c;
  }
  const bb = bboxOfMulti(mp);
  for (let k = 1; k < 10; k++) {
    const y = bb[1] + ((bb[3] - bb[1]) * k) / 10;
    const xs: number[] = [];
    for (const poly of mp) for (const r of poly) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i];
        const [xj, yj] = r[j];
        if (yi > y !== yj > y) xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const mid: Pos = [(xs[i] + xs[i + 1]) / 2, y];
      if (pointInMulti(mid, mp)) return mid;
    }
  }
  return best[0];
}
