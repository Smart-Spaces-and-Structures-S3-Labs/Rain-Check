/** The edges and floors of the model that a place is about, so that a fix can be fitted to them. */
import type { caster } from './bvh.ts';
import { FLUSH } from './faces.ts';
import type { Vec } from './types.ts';
import type { World } from './world.ts';

/** A straight edge that water leaves over. */
export interface Line {
  a: Vec;
  b: Vec;
  /** Level direction across the edge, away from the face above. */
  out: [number, number];
  /** How far the face above falls per metre on its way out, or null when it is upright. */
  fall: number | null;
  /** How far the wall below stands out in front of the edge, metres. Negative where the edge stands out. */
  front: number;
}

/** A piece of a level floor, and where its water could go. */
export interface Floor {
  /** Nine numbers per triangle, with the corners anticlockwise seen from above. */
  tris: Float32Array;
  /** How far it falls already, per metre along x and y. */
  falls: [number, number];
  /** Level direction to the nearest edge where water gets away. */
  out?: [number, number];
  /** Or else outlets of the model, outlets of the visitor's, and places where a new one could be: x and y of each. */
  drains?: Float32Array;
  added?: Float32Array;
  free?: Float32Array;
  /** Direction of its sides. */
  along?: [number, number];
}

/** What is left of some triangles where `inside` is not negative. */
export const clipped = (tris: ArrayLike<number>, inside: (p: Vec) => number): number[] => {
  const out: number[] = [];
  for (let t = 0; t < tris.length; t += 9) {
    const all = [0, 3, 6].map((k): Vec => [tris[t + k], tris[t + k + 1], tris[t + k + 2]]);
    const shape = all.flatMap((p, i) => {
      const o = all[(i + 1) % 3];
      const [f, g] = [inside(p), inside(o)];
      const keep = f >= 0 ? [p] : [];
      return f >= 0 === g >= 0
        ? keep
        : [...keep, p.map((v, a) => v + ((o[a] - v) * f) / (f - g)) as Vec];
    });
    for (let i = 1; i < shape.length - 1; i++) {
      const [a, b, c] = [shape[0], shape[i], shape[i + 1]];
      // Without slivers, which have no direction.
      if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 1e-7)
        out.push(...a, ...b, ...c);
    }
  }
  return out;
};

/** Cladding and the like in front of an edge belongs to the wall up to this distance, metres. */
const REACH = 0.15;
/** Looks at the wall this far below an edge, metres, and at these places along it. */
const BELOW = [0.01, 0.03, 0.08, 0.2, 0.5];
const ALONG = [0.1, 0.3, 0.5, 0.7, 0.9];

/** Measures how far the wall below an edge stands out in front of it, from outside. */
const frontOf = ({ a, b, out }: Omit<Line, 'front'>, cast: ReturnType<typeof caster>): number => {
  const all = ALONG.map((s) => {
    const [x, y, z] = a.map((v, i) => v + (b[i] - v) * s);
    let most = -1;
    for (const down of BELOW) {
      const [px, py] = [x + out[0] * REACH, y + out[1] * REACH];
      const { tri, t, back } = cast(px, py, z - down, -out[0], -out[1], 0, REACH + 1);
      if (tri >= 0 && !back) most = Math.max(most, REACH - t);
    }
    return most;
  });
  return all.sort((p, q) => p - q)[ALONG.length >> 1];
};

/** Points this close to an edge are on it, metres. */
const NEAR = 8e-3;
/** Edges in one line with less than this between them are one, metres. */
const JOINT = 0.05;
const UPRIGHT = 0.3;

export type Edges = ReturnType<typeof edgesOf>;

export function edgesOf({ corners, link, normal, count }: World, cast: ReturnType<typeof caster>) {
  const at = (t: number, k: number): Vec => {
    const o = t * 9 + (k % 3) * 3;
    return [corners[o], corners[o + 1], corners[o + 2]];
  };
  const run = new Int32Array(count).fill(-1);
  const runs: { tris: number[]; lines?: Line[] }[] = [];
  /** The flat run of triangles that `t` belongs to. */
  const runOf = (t: number): number => {
    if (run[t] >= 0) return run[t];
    const id = runs.length;
    const tris = [t];
    run[t] = id;
    for (const q of tris)
      for (let k = 0; k < 3; k++) {
        const o = link[q * 3 + k];
        if (o < 0 || run[o] >= 0) continue;
        const same = [0, 1, 2].reduce((s, a) => s + normal[o * 3 + a] * normal[t * 3 + a], 0);
        if (same < FLUSH) continue;
        run[o] = id;
        tris.push(o);
      }
    runs.push({ tris });
    return id;
  };

  /** The edges around a flat run, with those in one line put together. */
  const around = (id: number): Line[] => {
    const r = runs[id];
    if (r.lines) return r.lines;
    const rows = new Map<string, { a: Vec; u: Vec; line: Line; spans: [number, number][] }>();
    for (const t of r.tris) {
      const n = [0, 1, 2].map((a) => normal[t * 3 + a]);
      for (let k = 0; k < 3; k++) {
        const o = link[t * 3 + k];
        if (o >= 0 && run[o] === id) continue;
        const [a, b] = [at(t, k), at(t, k + 1)];
        const d = b.map((v, i) => v - a[i]);
        const long = Math.hypot(...d);
        if (long < 1e-4) continue;
        const u = d.map((v) => v / long) as Vec;
        // Out of the face: for upright faces the way they look, for others straight across the edge.
        const upright = Math.abs(n[2]) < UPRIGHT;
        let [ox, oy] = upright ? n : [u[1] * n[2] - u[2] * n[1], u[2] * n[0] - u[0] * n[2]];
        if (!upright) {
          // Level, and square to the edge as it lies on a map.
          const flat = Math.hypot(u[0], u[1]);
          if (flat < 0.1) continue;
          const side = ox * u[1] - oy * u[0] > 0 ? 1 : -1;
          [ox, oy] = [(u[1] / flat) * side, (-u[0] / flat) * side];
        }
        const l = Math.hypot(ox, oy);
        if (l < 1e-6) continue;
        const out: [number, number] = [ox / l, oy / l];
        const from = a.reduce((s, v, i) => s + v * u[i], 0);
        const foot = a.map((v, i) => v - u[i] * from);
        const key = [...u.map((v) => v * 500), ...foot.map((v) => v * 200)]
          .map((v) => Math.round(v) || 0)
          .join();
        const fall = upright ? null : (n[0] * out[0] + n[1] * out[1]) / n[2];
        const row = rows.get(key);
        if (row) {
          const s = a.reduce((q, v, i) => q + (v - row.a[i]) * row.u[i], 0);
          row.spans.push([s, s + long]);
        } else rows.set(key, { a, u, line: { a, b, out, fall, front: 0 }, spans: [[0, long]] });
      }
    }
    r.lines = [...rows.values()].flatMap(({ a, u, line, spans }) => {
      spans.sort((p, q) => p[0] - q[0]);
      const all: [number, number][] = [];
      for (const [from, to] of spans) {
        const last = all.at(-1);
        if (last && from < last[1] + JOINT) last[1] = Math.max(last[1], to);
        else all.push([from, to]);
      }
      const point = (s: number) => a.map((v, i) => v + u[i] * s) as Vec;
      return all.map(([from, to]) => ({ ...line, a: point(from), b: point(to) }));
    });
    return r.lines;
  };

  /** How far a point is from an edge, and how far along it. */
  const from = ({ a, b }: Line, p: Vec) => {
    const d = b.map((v, i) => v - a[i]);
    const l = Math.hypot(...d);
    const s = p.reduce((q, v, i) => q + ((v - a[i]) * d[i]) / l, 0);
    const k = Math.min(l, Math.max(0, s));
    return { off: Math.hypot(...p.map((v, i) => v - a[i] - (d[i] * k) / l)), s: k, l };
  };
  /** The edge of a flat run that a point is on. */
  const edgeAt = (t: number, p: Vec): Line | null => {
    let best: Line | null = null;
    let near = NEAR;
    for (const line of around(runOf(t))) {
      const { off } = from(line, p);
      if (off < near) [near, best] = [off, line];
    }
    return best;
  };

  /**
   * The edges that some points of the water's ways are on: a point and a triangle of the face above. `only` keeps the
   * piece where the points are, and that much more on both sides.
   */
  const linesAt = (points: { p: Vec; t: number }[], only?: number): Line[] => {
    const found = new Map<Line, [number, number]>();
    for (const { p, t } of points) {
      const line = edgeAt(t, p);
      if (!line) continue;
      const { s } = from(line, p);
      const span = found.get(line);
      found.set(line, span ? [Math.min(span[0], s), Math.max(span[1], s)] : [s, s]);
    }
    return [...found].map(([line, [lo, hi]]) => {
      const l = Math.hypot(...line.b.map((v, i) => v - line.a[i]));
      const point = (s: number) =>
        line.a.map((v, i) => v + ((line.b[i] - v) * Math.min(l, Math.max(0, s))) / l) as Vec;
      const own = only === undefined ? line : { ...line, a: point(lo - only), b: point(hi + only) };
      return { ...own, front: frontOf(own, cast) };
    });
  };

  /**
   * The flat floor around some points of one triangle's run, cut to the box around them. The box lies along `cos` and
   * `sin` and is `more` wider on every side.
   */
  const floorAt = (
    t: number,
    x: ArrayLike<number>,
    y: ArrayLike<number>,
    [cos, sin]: [number, number],
    more: number,
  ): Float32Array => {
    const box = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < x.length; i++) {
      const [u, v] = [x[i] * cos + y[i] * sin, y[i] * cos - x[i] * sin];
      box[0] = Math.min(box[0], u - more);
      box[1] = Math.max(box[1], u + more);
      box[2] = Math.min(box[2], v - more);
      box[3] = Math.max(box[3], v + more);
    }
    let out = runs[runOf(t)].tris.flatMap((q) => [...at(q, 0), ...at(q, 1), ...at(q, 2)]);
    for (const inside of [
      ([px, py]: Vec) => px * cos + py * sin - box[0],
      ([px, py]: Vec) => box[1] - px * cos - py * sin,
      ([px, py]: Vec) => py * cos - px * sin - box[2],
      ([px, py]: Vec) => box[3] - py * cos + px * sin,
    ])
      out = clipped(out, inside);
    return Float32Array.from(out);
  };

  return { linesAt, floorAt, runOf };
}
