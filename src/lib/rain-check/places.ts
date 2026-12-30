/**
 * The places worth a look: where water stands, runs back under an edge, gets to a window, and so on. They are found once
 * per model. How much water gets there depends on the weather, so every place keeps the points of the paths whose water
 * counts for it.
 */
import { edgesOf, type Floor, type Line } from './edges.ts';
import { LEVEL } from './faces.ts';
import { dishes, rimOf, SIZES } from './fixes.ts';
import type { Runs, Scene } from './analyse.ts';
import { caster } from './bvh.ts';
import { END, isEnd, MOVE, type Paths } from './paths.ts';
import type { Pool } from './pools.ts';
import { fromAbove } from './sky.ts';
import { share } from './spread.ts';
import type { Vec } from './types.ts';

export const KINDS = [
  /** Water gets into a room, through an opening that nothing closes in the model. */
  'inside',
  /** It stands, deeper than a film. */
  'stands',
  /** Water from a roof or a deck runs down a wall. */
  'down',
  /** It runs along an underside, back to the wall. */
  'back',
  /** It lets go of an edge, but too close to the wall. */
  'close',
  /** It runs onto a door or a window. */
  'opening',
  /** It runs onto a bearing of a bridge. */
  'bearing',
  /** A lot of it falls in one place. */
  'pours',
  /** The face has no fall, or hardly any. */
  'level',
] as const;
export type Kind = (typeof KINDS)[number];

export interface Place {
  kind: Kind;
  /** A point in the middle of it, and the box around it. */
  at: Vec;
  min: Vec;
  max: Vec;
  /** The part where it happens, and the part that the water gets to, or -1. */
  part: number;
  onto: number;
  /** Which way the face looks that the water gets to: where to look at it from. Level and long 1, or straight up. */
  out: Vec;
  /** Points of the paths whose water counts. */
  nodes: Uint32Array;
  /** The place is where the water gets to from these points, not the points themselves. */
  after: boolean;
  /** Square metres under water, or without a fall. */
  area: number;
  /** For standing water: greatest depth in metres, and litres. */
  depth: number;
  litres: number;
  /** For standing water: there is no way out at all. */
  sealed: boolean;
  /** How far the edge stands out from the wall, or how far the water runs back, metres. */
  gap: number;
  /** How far the water falls, metres. */
  height: number;
  /** Length of the edge, metres. */
  length: number;
  /** Fall of a face: 0.01 is 1 in 100. */
  fall: number;
  /** Pools that belong to it. */
  pools: number[];
  /** Tiles to mark, for a level face. */
  tiles?: Uint32Array;
  /** Edges that the water leaves over, for a fix to be fitted to. */
  lines: Line[];
  /** For standing water: the lowest point of the floor. */
  bottom?: Vec;
  /** A level floor that could be given a fall. */
  floor?: Floor;
  /** Where water gets in: the room, if the model has it. */
  room?: string;
  /** In a scan, which has no parts with names: where it is in the file. */
  spot?: string;
}

/** Water deeper than this stands; less is a film on a level face, metres. */
export const DEEP = 5e-3;
/** The least fall of a finished flat roof in BS 6229:2018: 1 in 80. */
export const LEAST_FALL = 1 / 80;
/** Level faces smaller than this don't matter, square metres. */
const SMALL = 0.25;
/** Deep holes smaller than this are gaps between parts, or the inside of a post, square metres. */
const PIT = 2e-3;
/** Falling water is one stream within this distance, metres. */
const SPOT = 0.25;
/** Roof area that has to drain to one spot of an edge before it counts as pouring, square metres. */
const POURS = 2;
/** And how many times as much this has to be as a sheet of water would bring, from the same distance. */
const MUCH = 2.5;
/** A cell of a grid and its neighbours. */
const AROUND = [-1, 0, 1].flatMap((a) =>
  [-1, 0, 1].flatMap((b) => [-1, 0, 1].map((c) => [a, b, c])),
);

/** An edge that stands out less than this only bridges a joint; it isn't meant to keep water off, metres. */
const FLUSH = 5e-3;
/** Roof that has to drain down a wall before that matters: square metres in all, and per metre of wall. */
const ROOF = 1;
const ROOF_PER_METRE = 0.3;
/** Less height than this is an edge, not a wall, metres. */
const WALL = 1;

const OPENING = /^Ifc(Door|Window)/;
const OPENING_NAME = /\b(door|window|tür|fenster|porte|fenêtre|puerta|ventana)/i;
const BEARING = /^IfcBearing/;
const BEARING_NAME = /\b(bearings?|elastomer\w*|lager|brückenlager|appareil d'appui|apoyo)\b/i;

/** Puts numbers together that belong to the same thing. */
class Groups {
  root: Int32Array;
  constructor(n: number) {
    this.root = Int32Array.from({ length: n }, (_, i) => i);
  }
  of(i: number): number {
    let r = i;
    while (this.root[r] !== r) r = this.root[r];
    while (this.root[i] !== r) [this.root[i], i] = [r, this.root[i]];
    return r;
  }
  join(a: number, b: number) {
    this.root[this.of(a)] = this.of(b);
  }
}

/** Each path point's pool: pools that became one, or share one surface, have one number. -1 outside. */
export function ownersOf(pools: Pool[], paths: Paths): { owner: Int32Array; group: Int32Array } {
  const groups = new Groups(pools.length);
  pools.forEach((p, i) => {
    if (p.into >= 0) groups.join(i, p.into);
  });
  const owner = new Int32Array(paths.size).fill(-1);
  pools.forEach((p, i) => owner.fill(i, p.first, p.first + p.z.length));
  // One surface: the same level, and the water of one goes into the other without a fall. The points in between, such as
  // those on top of a kerb that is just covered, belong to it as well: their water has been counted already.
  pools.forEach((p) => {
    if (p.into >= 0) return;
    const as = (v: number) => Math.abs(v - p.level) < 3e-3;
    for (let i = p.first; i < p.first + p.z.length; i++) {
      const way: number[] = [];
      let n = paths.next[i];
      for (; n >= 0 && owner[n] < 0 && as(paths.z[n]); n = paths.next[n]) way.push(n);
      const o = n < 0 ? -1 : owner[n];
      if (o < 0 || !as(pools[o].level)) continue;
      groups.join(owner[i], o);
      for (const w of way) owner[w] = o;
    }
  });
  const group = Int32Array.from(pools, (_, i) => groups.of(i));
  for (let i = 0; i < owner.length; i++) if (owner[i] >= 0) owner[i] = group[owner[i]];
  return { owner, group };
}

/** The level direction to the edge of a floor that is nearest, among those that at least a part of the water leaves over. */
const openSide = (tris: Float32Array, ways: Vec[], h: number): [number, number] | undefined => {
  let best: [number, number] | undefined;
  let least = Infinity;
  for (const [a, b] of rimOf(tris)) {
    const d = [b[0] - a[0], b[1] - a[1]];
    const long = Math.hypot(...d);
    if (long < 0.3) continue;
    const out: [number, number] = [d[1] / long, -d[0] / long];
    const off = (p: Vec) => (a[0] - p[0]) * out[0] + (a[1] - p[1]) * out[1];
    const over = ways.filter((p) => {
      const s = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / long;
      return Math.abs(off(p)) < h * 1.5 && s > -h && s < long + h;
    });
    if (over.length * h < long * 0.3) continue;
    let far = 0;
    for (let i = 0; i < tris.length; i += 3) far = Math.max(far, off([tris[i], tris[i + 1], 0]));
    if (far < least - 0.05) [least, best] = [far, out];
  }
  return best;
};

export function placesIn(
  { world, bvh, tiles }: Pick<Scene, 'world' | 'bvh' | 'tiles'>,
  { paths, pools, order, spreads }: Runs,
  sky: Uint32Array,
): Place[] {
  const { part, parts, normal } = world;
  /** A scan shows no edges to run round, and no level floors: only dips count there. */
  const scan = parts.some((p) => p.top);
  const { next, kind, tri, x, y, z, gap, size } = paths;
  const { owner, group } = ownersOf(pools, paths);
  const out: Place[] = [];
  const partAt = (i: number) => (i < 0 || tri[i] < 0 ? -1 : part[tri[i]]);
  const { linesAt, floorAt, runOf } = edgesOf(world, caster(bvh));
  const pointAt = (i: number): Vec => [x[i], y[i], z[i]];
  /** The edges where the water of these points leaves the face that it was on. */
  const linesOf = (nodes: readonly number[], only?: number) =>
    linesAt(
      nodes
        .filter((i) => tri[i] >= 0)
        .map((i) => ({
          t: tri[i],
          p: pointAt(kind[i] === MOVE.fall || kind[i] === MOVE.touch ? i : next[i]),
        })),
      only,
    );

  const place = (kind: Kind, nodes: number[], more: Partial<Place> = {}): Place => {
    const min: Vec = [Infinity, Infinity, Infinity];
    const max: Vec = [-Infinity, -Infinity, -Infinity];
    const spots = more.after ? nodes.map((i) => next[i]) : nodes;
    for (const i of spots)
      [x[i], y[i], z[i]].forEach((v, a) => {
        if (v < min[a]) min[a] = v;
        if (v > max[a]) max[a] = v;
      });
    // Upright faces only: the others are looked at from above.
    let [ox, oy] = [0, 0];
    for (const i of nodes)
      for (const q of [i, next[i]]) {
        if (q < 0 || tri[q] < 0) continue;
        const [nx, ny, nz] = normal.subarray(tri[q] * 3, tri[q] * 3 + 3);
        if (Math.abs(nz) > 0.3) continue;
        ox += nx;
        oy += ny;
      }
    const l = Math.hypot(ox, oy);
    const p: Place = {
      kind,
      out: l > 0.5 && !more.pools ? [ox / l, oy / l, 0] : [0, 0, 1],
      at: [0, 1, 2].map((a) => (min[a] + max[a]) / 2) as Vec,
      min,
      max,
      part: partAt(nodes[0]),
      onto: partAt(next[nodes[0]]),
      nodes: Uint32Array.from(nodes),
      after: false,
      area: 0,
      depth: 0,
      litres: 0,
      sealed: false,
      gap: 0,
      height: 0,
      length: Math.hypot(max[0] - min[0], max[1] - min[1]),
      fall: 0,
      pools: [],
      lines: [],
      ...more,
    };
    // The point that is nearest to the middle, so that it lies on the model.
    let best = Infinity;
    const mid = [0, 1, 2].map((a) => (p.min[a] + p.max[a]) / 2);
    for (const i of p.pools.length ? [] : spots) {
      const d = (x[i] - mid[0]) ** 2 + (y[i] - mid[1]) ** 2 + (z[i] - mid[2]) ** 2;
      if (d < best) {
        best = d;
        p.at = [x[i], y[i], z[i]];
      }
    }
    out.push(p);
    return p;
  };
  /** Collects points under a name. */
  const into = (map: Map<string, number[]>, key: string, i: number) => {
    const l = map.get(key);
    if (l) l.push(i);
    else map.set(key, [i]);
  };

  /**
   * Where an outlet would drain all of it. On a floor that is as low in many places, that is by the spot where the water
   * runs over now, or else in the middle.
   */
  const lowest = (own: Pool[], low: number): Vec => {
    const all: Vec[] = [];
    const over: Vec[] = [];
    let h = 0;
    for (const p of own)
      for (let c = 0; c < p.z.length; c++) {
        const n = next[p.first + c];
        if (n >= 0 && owner[n] !== owner[p.first + c]) over.push([p.x[c], p.y[c], p.z[c]]);
        if (p.z[c] > low + 2e-3) continue;
        all.push([p.x[c], p.y[c], p.z[c]]);
        h = p.h;
      }
    const from = over.length && over.length * h < 0.6 ? over : all;
    const [mx, my] = [0, 1].map((a) => from.reduce((s, v) => s + v[a], 0) / from.length);
    const far = (v: Vec) => Math.hypot(v[0] - mx, v[1] - my);
    return all.reduce((a, b) => (far(b) < far(a) ? b : a));
  };

  /** Square metres of a shallow pool that lie on faces with too little fall. A dent in a slope isn't a level face. */
  const levelIn = ({ tri: t, reach }: Pool): number => {
    let sum = 0;
    t.forEach((q, c) => {
      const [nx, ny, nz] = normal.subarray(q * 3, q * 3 + 3);
      if (Math.hypot(nx, ny) > LEAST_FALL * 0.98 * Math.abs(nz)) return;
      const [ahead, left, back, right] = reach.subarray(c * 4, c * 4 + 4);
      sum += (ahead + back) * (left + right);
    });
    return sum;
  };

  /** The level floor under some pools, if most of them lie on one, and where its water should go. */
  const floorOf = (own: Pool[], deep: boolean): Floor | undefined => {
    const runs = new Map<number, { t: number; area: number; x: number[]; y: number[] }>();
    let all = 0;
    for (const p of own)
      p.tri.forEach((t, c) => {
        let r = runs.get(runOf(t));
        if (!r) runs.set(runOf(t), (r = { t, area: 0, x: [], y: [] }));
        r.area += p.h * p.h;
        all += p.h * p.h;
        r.x.push(p.x[c]);
        r.y.push(p.y[c]);
      });
    const r = [...runs.values()].reduce((a, b) => (b.area > a.area ? b : a));
    const [nx, ny, nz] = normal.subarray(r.t * 3, r.t * 3 + 3);
    if (r.area < all * 0.7 || r.area < SMALL || nz < 0.9 || Math.hypot(nx, ny) > LEAST_FALL) return;
    const [{ h, cos, sin }] = own;
    const tris = floorAt(r.t, r.x, r.y, [cos, sin], h);
    const falls: [number, number] = [nx / nz, ny / nz];
    // Where the water gets away now: over an edge, or into an outlet.
    const ways: Vec[] = [];
    const drains: number[] = [];
    const added: number[] = [];
    const free: number[] = [];
    for (const p of own)
      for (let c = 0; c < p.z.length; c++) {
        const i = p.first + c;
        const n = next[i];
        free.push(p.x[c], p.y[c]);
        if (kind[i] === END.drain || kind[i] === END.gutter) drains.push(p.x[c], p.y[c]);
        else if (kind[i] === END.added) added.push(p.x[c], p.y[c]);
        else if (n >= 0 && owner[n] !== owner[i]) ways.push([p.x[c], p.y[c], p.z[c]]);
      }
    // An edge that only gets water once it stands deep enough has something on it.
    const out = deep || drains.length || added.length ? undefined : openSide(tris, ways, h);
    if (out) return { tris, falls, out };
    const [d, a, f] = [drains, added, free].map((l) => Float32Array.from(l));
    const floor: Floor = { tris, falls, drains: d, added: a, free: f, along: [cos, sin] };
    return dishes(floor, SIZES.fall![0]) ? floor : undefined;
  };

  // ---- Standing water and level faces.
  const members = new Map<number, number[]>();
  pools.forEach((p, i) => {
    if (p.into >= 0) return;
    const l = members.get(group[i]);
    if (l) l.push(i);
    else members.set(group[i], [i]);
  });
  const inflow = new Map<number, number[]>();
  for (let i = 0; i < size; i++) {
    const n = next[i];
    if (n < 0 || owner[n] < 0 || owner[i] === owner[n]) continue;
    const l = inflow.get(owner[n]);
    if (l) l.push(i);
    else inflow.set(owner[n], [i]);
  }
  /** The tiles on each triangle. */
  const onTri = new Map<number, number[]>();
  if (!scan)
    tiles.tri.forEach((t, i) => {
      if (tiles.back[i]) return;
      const l = onTri.get(t);
      if (l) l.push(i);
      else onTri.set(t, [i]);
    });
  /** The tiles that the cells of some pools lie on. */
  const tilesIn = (own: Pool[]): Uint32Array => {
    const list = new Set<number>();
    for (const { h, cos, sin, level, x: px, y: py, tri: under } of own) {
      const at = (u: number, v: number, a = 0, b = 0) =>
        (Math.round((u * cos + v * sin) / h) + a) * 2 ** 21 +
        Math.round((v * cos - u * sin) / h) +
        b;
      const cells = new Set(Array.from(px, (u, c) => at(u, py[c])));
      for (const t of new Set(under))
        for (const i of onTri.get(t) ?? [])
          if (
            Math.abs(z[i] - level) < DEEP &&
            AROUND.some(([a, b]) => cells.has(at(x[i], y[i], a, b)))
          )
            list.add(i);
    }
    return Uint32Array.from(list);
  };
  for (const [g, list] of members) {
    const nodes = inflow.get(g);
    if (!nodes) continue;
    const own = list.map((i) => pools[i]);
    const big = own.reduce((a, b) => (b.volume > a.volume || b.area > a.area ? b : a));
    const depth = Math.max(...own.map((p) => p.depth));
    const deep = depth > DEEP;
    const area = own.reduce((s, p) => s + (deep ? (p.depth > DEEP ? p.area : 0) : levelIn(p)), 0);
    const litres = own.reduce((s, p) => s + p.volume * 1000, 0);
    if (scan ? !deep || area < SMALL : deep ? litres < 0.05 || area < PIT : area < SMALL) continue;
    const min: Vec = [Infinity, Infinity, Infinity];
    const max: Vec = [-Infinity, -Infinity, -Infinity];
    let low = Infinity;
    const count = new Map<number, number>();
    for (const p of own)
      for (let c = 0; c < p.z.length; c++) {
        if (deep && p.level - p.z[c] < 1e-3) continue;
        const v = [p.x[c], p.y[c], p.z[c]];
        for (let a = 0; a < 3; a++) {
          if (v[a] < min[a]) min[a] = v[a];
          if (v[a] > max[a]) max[a] = v[a];
        }
        const q = part[p.tri[c]];
        count.set(q, (count.get(q) ?? 0) + p.h * p.h);
        if (p.z[c] < low - 1e-3) low = p.z[c];
      }
    const bottom = lowest(own, low);
    const [most] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [part[big.tri[0]]];
    // The middle of a level face, or of where the water is deepest.
    const cells: Vec[] = [];
    for (const p of own)
      for (let c = 0; c < p.z.length; c++)
        if (!deep || p.z[c] <= low + 2e-3) cells.push([p.x[c], p.y[c], p.level]);
    const [mx, my] = [0, 1].map((a) =>
      deep ? cells.reduce((sum, v) => sum + v[a], 0) / cells.length : (min[a] + max[a]) / 2,
    );
    const off = (v: Vec) => Math.hypot(v[0] - mx, v[1] - my);
    const at = cells.reduce((a, b) => (off(b) < off(a) ? b : a));
    // Where it goes when it is full.
    let to = -1;
    for (const p of own)
      for (let i = p.first; i < p.first + p.z.length && to < 0; i++) {
        let n = next[i];
        if (n < 0 || owner[n] === g) continue;
        while (n >= 0 && partAt(n) === most) n = next[n];
        to = partAt(n);
      }
    place(deep ? 'stands' : 'level', nodes, {
      at,
      min,
      max,
      part: most,
      onto: to,
      area,
      depth: deep ? depth : 0,
      litres: deep ? litres : 0,
      sealed: own.every((p) => p.sealed),
      length: Math.max(max[0] - min[0], max[1] - min[1]),
      pools: list,
      tiles: deep ? undefined : tilesIn(own),
      bottom,
      floor: scan ? undefined : floorOf(own, deep),
    });
  }
  if (scan) return out;

  // ---- Faces with too little fall. Their water still runs, so there is no pool.
  const flat = new Map<string, number[]>();
  for (let i = 0; i < tiles.count; i++) {
    const [ax, ay, az] = [0, 1, 2].map((a) => tiles.vector[i * 3 + a]);
    const fall = Math.hypot(ax, ay) / az;
    // Only what the sky sees from above: a floor under a canopy matters less.
    if (az <= 0 || fall < LEVEL || fall > LEAST_FALL * 0.98) continue;
    if (!fromAbove(sky, i)) continue;
    const n = tiles.tri[i] * 3;
    const d = normal[n] * x[i] + normal[n + 1] * y[i] + normal[n + 2] * z[i];
    into(
      flat,
      `${tiles.part[i]}|${Math.round(normal[n] * 2000)}|${Math.round(normal[n + 1] * 2000)}|${Math.round(d * 20)}`,
      i,
    );
  }
  for (const list of flat.values()) {
    const area = list.reduce((s, i) => s + tiles.area[i] * fromAbove(sky, i), 0);
    if (area < SMALL * 4) continue;
    const [ax, ay, az] = [0, 1, 2].map((a) => tiles.vector[list[0] * 3 + a]);
    const fall = Math.hypot(ax, ay) / az;
    const out: [number, number] = [ax / az / fall, ay / az / fall];
    const [px, py] = [x, y].map((v) => list.map((i) => v[i]));
    place('level', list, {
      part: tiles.part[list[0]],
      onto: -1,
      area,
      fall,
      tiles: Uint32Array.from(list),
      floor: {
        tris: floorAt(tiles.tri[list[0]], px, py, out, tiles.size),
        falls: [ax / az, ay / az],
        out,
      },
    });
  }

  // ---- Along the paths.
  /** Roof area that drains through each point, in plan. */
  const gathers = new Float64Array(size);
  for (let i = 0; i < tiles.count; i++)
    gathers[i] = fromAbove(sky, i) * Math.max(0, tiles.vector[i * 3 + 2]);
  /** The same, without what has already been counted as roof water on a wall. */
  const roof = gathers.slice();
  /** The box around the tiles that the water of each point comes from: least x and y, greatest x and y. */
  const from = [x, y, x, y].map((v, a) => {
    const f = new Float32Array(size).fill(a < 2 ? Infinity : -Infinity);
    for (let i = 0; i < tiles.count; i++) if (gathers[i]) f[i] = v[i];
    return f;
  });
  const join = (into: number, i: number) =>
    from.forEach((f, a) => {
      f[into] = a < 2 ? Math.min(f[into], f[i]) : Math.max(f[into], f[i]);
    });
  /** How far the water has run along undersides since it went over the edge. */
  const back = new Float32Array(size);
  const runsBack = new Map<string, number[]>();
  const close = new Map<string, number[]>();
  const down = new Map<string, number[]>();
  /** The wall that the water runs down from each of these points. */
  const walls = new Map<number, number>();
  const falls = new Map<string, number[]>();
  const openings = new Map<string, number[]>();
  const bearings = new Map<string, number[]>();
  const inside = new Map<string, number[]>();
  const named = (list: typeof parts, cls: RegExp, name: RegExp) =>
    list.map(
      (p) => cls.test(p.cls) || (!/^Ifc(?!BuildingElementProxy)/.test(p.cls) && name.test(p.name)),
    );
  const isOpening = named(parts, OPENING, OPENING_NAME);
  const isBearing = named(parts, BEARING, BEARING_NAME);
  /** Which way an upright face looks, in eighths of a turn. */
  const side = (t: number) =>
    (Math.round(Math.atan2(normal[t * 3 + 1], normal[t * 3]) / (Math.PI / 4)) + 8) % 8;
  const upright = (i: number) => tri[i] >= 0 && Math.abs(normal[tri[i] * 3 + 2]) < 0.3;
  /** The part that water runs down furthest from here on, or -1 when that is no wall's height. */
  const wallBelow = (from: number): number => {
    const heights = new Map<number, number>();
    let all = 0;
    // Past the openings in the wall, as long as it stays by the wall.
    for (let i = from, k = 0; k < 200 && next[i] >= 0; i = next[i], k++) {
      if (Math.hypot(x[i] - x[from], y[i] - y[from]) > WALL / 2) break;
      // It lets go before it gets to a wall: what is below is another matter.
      if (kind[i] === MOVE.fall && all < WALL / 2) break;
      if (!upright(i) || kind[i] === MOVE.fall) continue;
      const h = z[i] - z[next[i]];
      heights.set(partAt(i), (heights.get(partAt(i)) ?? 0) + h);
      all += h;
    }
    if (all < WALL) return -1;
    return [...heights].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  };
  for (const i of order) {
    if (i < 0) {
      const s = spreads[~i];
      share(s, gathers);
      share(s, roof);
      for (const e of s.exits) join(s.exits[0], e);
      for (const e of s.exits) join(e, s.exits[0]);
      continue;
    }
    const n = next[i];
    const k = kind[i];
    if (n < 0) {
      if (k === END.indoors)
        into(inside, `${Math.round(x[i] / 2)}|${Math.round(y[i] / 2)}|${Math.round(z[i] / 2)}`, i);
      continue;
    }
    gathers[n] += gathers[i];
    join(n, i);
    const [a, b] = [partAt(i), partAt(n)];
    // A gutter may be close to the edge.
    const short = k === MOVE.touch && gap[i] >= FLUSH && !(b >= 0 && parts[b].role);
    if (short) into(close, `${a}|${b}|${b < 0 ? 0 : side(tri[n])}`, i);
    if (b >= 0 && a !== b) {
      if (isOpening[b]) into(openings, `${b}`, i);
      else if (isBearing[b]) into(bearings, `${b}`, i);
    }
    if (b >= 0 && !short && upright(n) && tri[i] >= 0 && !upright(i) && k !== MOVE.under) {
      const wall = wallBelow(n);
      if (wall >= 0) {
        // Walls in one line are one place, however many parts the facade is made of.
        const t = tri[n] * 3;
        const d = normal[t] * x[n] + normal[t + 1] * y[n];
        into(down, `${a}|${side(tri[n])}|${Math.round(d * 5)}`, i);
        walls.set(i, wall);
        roof[n] -= roof[i];
      }
    }
    roof[n] += roof[i];
    if (k === MOVE.fall) into(falls, `${a}`, i);
    if (k === MOVE.under) {
      const far = back[i] + Math.hypot(x[n] - x[i], y[n] - y[i]);
      if (kind[n] === MOVE.under) back[n] = Math.max(back[n], far);
      else if (tri[n] >= 0 && kind[n] !== MOVE.fall && !isEnd(kind[n])) {
        back[i] = far;
        if (Math.abs(normal[tri[n] * 3 + 2]) < 0.5) into(runsBack, `${a}|${b}|${side(tri[n])}`, i);
      }
    }
  }
  // Where the water came round the edge that it runs back from.
  const turns = [...runsBack.values()].map((): number[] => []);
  if (turns.length) {
    const label = new Int32Array(size).fill(-1);
    [...runsBack.values()].forEach((list, k) => list.forEach((i) => (label[i] = k)));
    for (let q = order.length - 1; q >= 0; q--) {
      const i = order[q];
      const n = i < 0 ? -1 : next[i];
      if (n < 0 || label[n] < 0 || kind[n] !== MOVE.under || label[i] >= 0) continue;
      if (kind[i] === MOVE.under) label[i] = label[n];
      else turns[label[n]].push(i);
    }
  }
  [...runsBack.values()].forEach((list, k) => {
    const far = Math.max(...list.map((i) => back[i]));
    if (far > 0.01) place('back', list, { gap: far, lines: linesOf(turns[k]) });
  });
  for (const list of close.values())
    place('close', list, { gap: Math.min(...list.map((i) => gap[i])), lines: linesOf(list) });
  for (const list of down.values()) {
    const area = list.reduce((s, i) => s + roof[i], 0);
    if (area < ROOF) continue;
    const gets = new Map<number, number>();
    for (const i of list) gets.set(walls.get(i)!, (gets.get(walls.get(i)!) ?? 0) + roof[i]);
    const [onto] = [...gets].reduce((a, b) => (b[1] > a[1] ? b : a));
    const p = place('down', list, { area, onto, after: true, lines: linesOf(list) });
    // The top of a wall or a sill gets some rain too, but that isn't a roof.
    if (area < ROOF_PER_METRE * p.length) out.pop();
  }
  for (const list of openings.values())
    place('opening', list, { after: true, lines: linesOf(list) });
  for (const list of bearings.values()) place('bearing', list, { after: true });
  for (const list of inside.values()) place('inside', list, { onto: -1 });

  // Falling water: spots where much more comes together than a sheet of water of the same width would bring.
  for (const list of falls.values()) {
    const squares = new Map<string, number[]>();
    const square = (at: Vec, d: number[]) =>
      at.map((v, a) => Math.floor(v / (SPOT * 2)) + d[a]).join('|');
    for (const i of list) into(squares, square(pointAt(i), [0, 0, 0]), i);
    const sum = (l: number[]) => l.reduce((s, i) => s + gathers[i], 0);
    const taken = new Set<number>();
    const heavy = [...squares.values()].map((l) => ({ l, all: sum(l) }));
    for (const { l } of heavy.sort((p, q) => q.all - p.all)) {
      const at = pointAt(l.reduce((p, q) => (gathers[q] > gathers[p] ? q : p)));
      const nodes = AROUND.flatMap((d) => squares.get(square(at, d)) ?? []).filter(
        (i) => !taken.has(i) && Math.hypot(x[i] - at[0], y[i] - at[1], z[i] - at[2]) <= SPOT,
      );
      const area = sum(nodes);
      if (area < POURS) continue;
      const [x0, y0, x1, y1] = from.map((f, a) =>
        nodes.reduce((v, i) => (a < 2 ? Math.min(v, f[i]) : Math.max(v, f[i])), f[nodes[0]]),
      );
      if (area < (SPOT * 2 + tiles.size) * Math.hypot(x1 - x0, y1 - y0) * MUCH) continue;
      for (const i of nodes) taken.add(i);
      const height = Math.max(...nodes.map((i) => z[i] - z[next[i]]));
      if (height > 0.3) place('pours', nodes, { height, area, lines: linesOf(nodes, 0.1) });
    }
  }
  return out;
}
