/**
 * Water over the top of a scan. That top is one sheet of triangles with nothing above it or behind it, so there is no need
 * to look for walls, edges and undersides, as there is in a model. Each drop goes straight down one triangle after the
 * other, along the valley where two of them lean against each other, into a dip, or off the edge of the scan.
 *
 * The dips come first. Water rises from the rim of the scan, over the lowest corner that it can get to, and each corner
 * keeps the one that it was reached from. That is where a dip runs over, and a way out that can't go round in circles.
 */
import type { Runs, Scene } from './analyse.ts';
import { END, lineUp, MOVE, Paths } from './paths.ts';
import type { Pool, Sink } from './pools.ts';
import { Queue } from './queue.ts';

/** Ways that cross an edge closer to each other than this go on as one, metres. The same goes for corners. */
const JOIN = 0.02;
/** An outlet takes the water of the corner that is nearest to it, up to this far away, metres. */
const REACH = 0.5;

const NEXT = [1, 2, 0] as const;

export function runOver(
  { world, tiles }: Pick<Scene, 'world' | 'tiles'>,
  sinks: readonly Sink[] = [],
): Runs {
  const { corners, corner, link, part, parts, count } = world;
  const top = (t: number) => !!parts[part[t]].top;

  // ---- Corners, and the triangles around each of them.
  let n = 0;
  for (let t = 0; t < count; t++)
    if (top(t)) for (let k = 0; k < 3; k++) n = Math.max(n, corner[t * 3 + k] + 1);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const from = new Uint32Array(n + 1);
  /** How the water ends at a corner, or 0. */
  const ends = new Uint8Array(n);
  for (let t = 0; t < count; t++) {
    if (!top(t)) continue;
    for (let k = 0; k < 3; k++) {
      const c = corner[t * 3 + k];
      [x[c], y[c], z[c]] = corners.subarray(t * 9 + k * 3, t * 9 + k * 3 + 3);
      from[c + 1]++;
      if (link[t * 3 + k] < 0) ends[c] = ends[corner[t * 3 + NEXT[k]]] = END.ground;
    }
  }
  for (let c = 0; c < n; c++) from[c + 1] += from[c];
  /** Three times the triangle, plus which of its corners it is. */
  const fan = new Uint32Array(from[n]);
  const fill = from.slice();
  for (let i = 0; i < count * 3; i++) if (top((i / 3) | 0)) fan[fill[corner[i]]++] = i;
  /** Calls `each` with every corner that is joined to this one by an edge. Most of them come up twice. */
  const around = (c: number, each: (o: number) => void) => {
    for (let q = from[c]; q < from[c + 1]; q++) {
      const t = fan[q] - (fan[q] % 3);
      const k = fan[q] % 3;
      each(corner[t + NEXT[k]]);
      each(corner[t + NEXT[NEXT[k]]]);
    }
  };
  // Each sink takes the water of the corner that is nearest to it.
  const square = (v: number) => Math.floor(v / REACH);
  const bySquare = new Map<string, number[]>();
  sinks.forEach((s, i) => {
    const key = `${square(s.x)}|${square(s.y)}`;
    bySquare.set(key, [...(bySquare.get(key) ?? []), i]);
  });
  const nearest = sinks.map(() => ({ far: REACH, at: -1 }));
  for (let c = 0; c < n && sinks.length; c++)
    for (const a of [-1, 0, 1])
      for (const b of [-1, 0, 1])
        for (const i of bySquare.get(`${square(x[c]) + a}|${square(y[c]) + b}`) ?? []) {
          const s = sinks[i];
          const far = Math.hypot(x[c] - s.x, y[c] - s.y);
          if (far < nearest[i].far && Math.abs(z[c] - (s.zMin + s.zMax) / 2) < REACH)
            nearest[i] = { far, at: c };
        }
  nearest.forEach(({ at }, i) => {
    if (at >= 0) ends[at] = sinks[i].end;
  });

  // ---- The level that water gets to at each corner, and the next corner on its way out.
  const level = new Float64Array(n).fill(Infinity);
  const out = new Int32Array(n).fill(-1);
  /** The place of each corner in the order that the water gets to them. */
  const rank = new Uint32Array(n);
  const queue = new Queue();
  for (let c = 0; c < n; c++) if (ends[c]) queue.push((level[c] = z[c]), c);
  for (let turn = 0; queue.length; turn++) {
    const c = queue.pop();
    rank[c] = turn;
    around(c, (o) => {
      if (level[o] < Infinity) return;
      level[o] = Math.max(z[o], level[c]);
      out[o] = c;
      queue.push(level[o], o);
    });
  }
  const wet = (c: number) => level[c] > z[c];
  /** Corners where a dip runs over. The water doesn't take the steepest way from there, which leads back into the dip. */
  const over = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (!wet(c)) continue;
    for (let o = out[c]; !wet(o) && !over[o]; o = out[o]) {
      over[o] = 1;
      if (out[o] < 0 || level[out[o]] < level[o]) break;
    }
  }

  // ---- The fall of each triangle, and which of its edges the water leaves by: above zero for those.
  const fallX = new Float64Array(count);
  const fallY = new Float64Array(count);
  const leaves = new Float64Array(count * 3);
  for (let t = 0; t < count; t++) {
    if (!top(t)) continue;
    const [a, b, c] = [corner[t * 3], corner[t * 3 + 1], corner[t * 3 + 2]];
    const [ux, uy, uz] = [x[b] - x[a], y[b] - y[a], z[b] - z[a]];
    const [vx, vy, vz] = [x[c] - x[a], y[c] - y[a], z[c] - z[a]];
    const twice = ux * vy - uy * vx;
    fallX[t] = (vz * uy - uz * vy) / twice;
    fallY[t] = (uz * vx - vz * ux) / twice;
    for (let k = 0; k < 3; k++) {
      const [p, q] = [corner[t * 3 + k], corner[t * 3 + NEXT[k]]];
      leaves[t * 3 + k] = fallX[t] * (y[q] - y[p]) - fallY[t] * (x[q] - x[p]);
    }
  }

  // ---- Path point `i` is the start of tile `i`. Then come the corners under water, dip by dip.
  const paths = new Paths();
  const { point, tri } = tiles;
  for (let i = 0; i < tiles.count; i++)
    paths.add(point[i * 3], point[i * 3 + 1], point[i * 3 + 2], tri[i], 1, MOVE.run);
  /** The path point of each corner, once it has one. */
  const node = new Int32Array(n).fill(-1);
  const pools: Pool[] = [];
  for (let seed = 0; seed < n; seed++) {
    if (!wet(seed) || node[seed] >= 0) continue;
    const own = [seed];
    const first = paths.size;
    const add = (c: number) => {
      node[c] = paths.add(x[c], y[c], level[c], (fan[from[c]] / 3) | 0, 1, MOVE.spread);
    };
    add(seed);
    for (const c of own)
      around(c, (o) => {
        if (!wet(o) || node[o] >= 0) return;
        own.push(o);
        add(o);
      });
    pools.push(poolOf(own, first));
  }
  /** Paths that wait for their way on: the point, and the corner that it is at. */
  const waiting: number[] = [];
  const at = (c: number): number => {
    if (node[c] < 0) {
      node[c] = paths.add(x[c], y[c], z[c], (fan[from[c]] / 3) | 0, 1, MOVE.corner);
      waiting.push(c);
    }
    return node[c];
  };
  for (let c = 0; c < n; c++) {
    if (!wet(c)) continue;
    const o = at(out[c]);
    paths.next[node[c]] = o;
  }

  /** Points where ways cross an edge: the last one, and for each point the one before it. */
  const crossed = new Int32Array(count * 3).fill(-1);
  const before: number[] = [];
  const join = (e: number, px: number, py: number, pz: number): number => {
    for (let i = crossed[e]; i >= 0; i = before[i])
      if (paths.z[i] <= pz && Math.hypot(paths.x[i] - px, paths.y[i] - py) < JOIN) return i;
    return -1;
  };

  /** Down from a point in triangle `t` until the water is on a way that is known. */
  const down = (i: number, t: number, px: number, py: number) => {
    for (;;) {
      const [a, b, c] = [corner[t * 3], corner[t * 3 + 1], corner[t * 3 + 2]];
      // Straight to the edge that comes first.
      let best = Infinity;
      let k = -1;
      for (let e = 0; e < 3; e++) {
        if (!(leaves[t * 3 + e] > 0)) continue;
        const [p, q] = [corner[t * 3 + e], corner[t * 3 + NEXT[e]]];
        const far = ((x[p] - px) * (y[q] - y[p]) - (y[p] - py) * (x[q] - x[p])) / leaves[t * 3 + e];
        if (far < best) [best, k] = [Math.max(0, far), e];
      }
      if (k < 0) {
        // Dead level: to the corner that the water rose to first.
        const o = [a, b, c].reduce((p, q) => (rank[q] < rank[p] ? q : p));
        paths.kind[i] = MOVE.spread;
        const to = at(o);
        paths.next[i] = to;
        return;
      }
      const e = t * 3 + k;
      const [p, q] = [corner[e], corner[t * 3 + NEXT[k]]];
      const [ex, ey] = [x[q] - x[p], y[q] - y[p]];
      const s = Math.min(
        1,
        Math.max(
          0,
          ((px + fallX[t] * best - x[p]) * ex + (py + fallY[t] * best - y[p]) * ey) /
            (ex * ex + ey * ey),
        ),
      );
      px = x[p] + ex * s;
      py = y[p] + ey * s;
      const pz = z[p] + (z[q] - z[p]) * s;
      // Into standing water. All corners under water of one triangle are in the same dip.
      const dip = [a, b, c].filter(wet);
      if (dip.length && pz < level[dip[0]]) {
        const far = (o: number) => Math.hypot(x[o] - px, y[o] - py);
        paths.next[i] = node[dip.reduce((o, r) => (far(r) < far(o) ? r : o))];
        return;
      }
      const near = s < 0.5 ? p : q;
      if (z[near] <= pz && Math.hypot(x[near] - px, y[near] - py) < JOIN) {
        const to = at(near);
        paths.next[i] = to;
        return;
      }
      const old = join(e, px, py, pz);
      if (old >= 0) {
        paths.next[i] = old;
        return;
      }
      const u = link[e];
      const crosses = u >= 0 && leaves[u * 3 + sideOf(u, q)] < 0;
      const o = paths.add(px, py, pz, crosses ? u : t, 1, crosses ? MOVE.run : MOVE.corner);
      paths.next[i] = o;
      before[o] = crossed[e];
      crossed[e] = o;
      i = o;
      if (crosses) {
        t = u;
        continue;
      }
      // Along the valley between the two triangles, or off the scan.
      if (u < 0) paths.kind[o] = END.ground;
      else {
        const to = at(z[p] < z[q] || (z[p] === z[q] && rank[p] < rank[q]) ? p : q);
        paths.next[o] = to;
      }
      return;
    }
  };
  /** The edge of a triangle that starts at this corner. */
  const sideOf = (t: number, c: number) =>
    corner[t * 3] === c ? 0 : corner[t * 3 + 1] === c ? 1 : 2;

  /** Where the water goes on from a corner: down the steepest triangle or edge there. */
  const leave = (c: number) => {
    const i = node[c];
    if (ends[c]) {
      paths.kind[i] = ends[c];
      return;
    }
    let steep = 0;
    let to = out[c];
    let face = -1;
    if (!over[c])
      for (let q = from[c]; q < from[c + 1]; q++) {
        const t = (fan[q] / 3) | 0;
        const k = fan[q] % 3;
        const last = NEXT[NEXT[k]];
        if (leaves[t * 3 + k] < 0 && leaves[t * 3 + last] < 0) {
          const s = Math.hypot(fallX[t], fallY[t]);
          if (s > steep) [steep, face] = [s, t];
          continue;
        }
        for (const o of [corner[t * 3 + NEXT[k]], corner[t * 3 + last]]) {
          const s = (z[c] - z[o]) / Math.hypot(x[o] - x[c], y[o] - y[c]);
          if (s > steep) [steep, face, to] = [s, -1, o];
        }
      }
    if (face >= 0) {
      paths.tri[i] = face;
      paths.kind[i] = MOVE.run;
      down(i, face, x[c], y[c]);
      return;
    }
    const o = at(to);
    paths.next[i] = o;
  };

  for (let i = 0; i < tiles.count; i++) {
    const t = tri[i];
    if (!top(t)) {
      // An outlet of the visitor's.
      const { role } = parts[part[t]];
      paths.kind[i] = role ? END[role] : END.lost;
      paths.into.set(i, part[t]);
      continue;
    }
    const dip = [0, 1, 2].map((k) => corner[t * 3 + k]).filter(wet);
    if (dip.length && point[i * 3 + 2] < level[dip[0]]) paths.next[i] = node[dip[0]];
    else down(i, t, point[i * 3], point[i * 3 + 1]);
    while (waiting.length) leave(waiting.pop()!);
  }
  while (waiting.length) leave(waiting.pop()!);
  return { paths, pools, order: lineUp(paths).line, spreads: [] };

  /** What stands in a dip: its corners as cells, with exact figures for depth, area and volume. */
  function poolOf(own: number[], first: number): Pool {
    const l = level[own[0]];
    let [area, volume, depth] = [0, 0, 0];
    const seen = new Set<number>();
    const mesh: number[] = [];
    for (const c of own) {
      depth = Math.max(depth, l - z[c]);
      for (let q = from[c]; q < from[c + 1]; q++) {
        const t = (fan[q] / 3) | 0;
        if (seen.has(t)) continue;
        seen.add(t);
        // The part of the triangle that is under water.
        const all = [0, 1, 2].map((k) => corner[t * 3 + k]);
        const shape: [number, number, number][] = [];
        all.forEach((a, k) => {
          const b = all[NEXT[k]];
          const [p, q] = [l - z[a], l - z[b]];
          if (p > 0) shape.push([x[a], y[a], p]);
          if (p > 0 !== q > 0) {
            const s = p / (p - q);
            shape.push([x[a] + (x[b] - x[a]) * s, y[a] + (y[b] - y[a]) * s, 0]);
          }
        });
        for (let k = 1; k + 1 < shape.length; k++) {
          const [a, b, d] = [shape[0], shape[k], shape[k + 1]];
          const size = ((b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0])) / 2;
          area += size;
          volume += (size * (a[2] + b[2] + d[2])) / 3;
          for (const v of [a, b, d]) mesh.push(v[0], v[1], l);
        }
      }
    }
    return {
      level: l,
      depth,
      area,
      volume,
      sealed: false,
      h: Math.sqrt(area / own.length),
      cos: 1,
      sin: 0,
      x: Float32Array.from(own, (c) => x[c]),
      y: Float32Array.from(own, (c) => y[c]),
      z: Float32Array.from(own, (c) => z[c]),
      tri: Int32Array.from(own, (c) => (fan[from[c]] / 3) | 0),
      reach: new Float32Array(own.length * 4),
      surface: Float32Array.from(mesh),
      first,
      into: -1,
    };
  }
}
