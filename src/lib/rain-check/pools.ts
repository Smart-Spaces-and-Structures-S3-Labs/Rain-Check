/**
 * Where water stands. When a drop has no way down, the ground around it is filled up, cell by cell, until the water finds
 * its lowest way out. The result is an area with a depth, or a level face without a fall.
 *
 * The cells only decide where the water stands and where it leaves. From there on it follows the model's faces again.
 */
import { groundOf, Patch, SAME, SIDES, type Crossing } from './cells.ts';
import type { Faces } from './faces.ts';
import { END, lineUp, MOVE, type Paths } from './paths.ts';
import { Queue } from './queue.ts';
import type { Rules } from './types.ts';
import type { Spot, Water } from './water.ts';
import type { World } from './world.ts';

/** Something that takes water away at one place, in the model or added by the visitor. */
export interface Sink {
  x: number;
  y: number;
  /** Radius, metres. */
  r: number;
  zMin: number;
  zMax: number;
  end: number;
}

export interface Pool {
  /** Height at which it runs over, or of its highest cell when it can't. */
  level: number;
  /** Greatest depth, metres. */
  depth: number;
  /** Area under water, or without a fall, in square metres. */
  area: number;
  /** Cubic metres it holds before it runs over. */
  volume: number;
  /** No way out at all: walls all around. */
  sealed: boolean;
  /** Side of a cell, and the direction of the rows. */
  h: number;
  cos: number;
  sin: number;
  /** Each cell: its point, the height of the floor, and its triangle. */
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  tri: Int32Array;
  /** How far each cell goes from its point, in the directions of the rows: ahead, left, back, right. */
  reach: Float32Array;
  /** The surface of the water, nine numbers per triangle, where it is known exactly. */
  surface?: Float32Array;
  /** Path point of the first cell; the others follow in order. */
  first: number;
  /** The pool that this one is a part of, or -1. */
  into: number;
}

/** Smallest side of a cell, metres. */
const FINEST = 0.02;
/** About how many cells an area should get. With more than twice as many, it is measured again with larger ones. */
const CELLS = 3000;

/** One way out of the water. */
interface Exit {
  cell: number;
  /** Over one side of the cell. */
  side: number;
  way?: Crossing;
  /** Down a hole in the floor. */
  hole?: Spot;
  /** Into something that takes it away: how it ends, and the part, if it is one. */
  end?: number;
  into?: number;
  /** Into water that is known: a point of the paths. */
  to?: number;
}

/** Tells whether a way out of a pool only leads back into the same water. */
interface Within {
  /** By a place that is already known to belong to it. */
  has: (x: number, y: number, z: number) => boolean;
  /** By following the water. */
  leads: (spot: Spot) => boolean;
}

interface Fill {
  patch: Patch;
  /** Cells under water, or at its level. */
  wet: number[];
  /** The next cell on the way out, or -1. */
  next: Int32Array;
  leaves: Map<number, Exit>;
  level: number;
  sealed: boolean;
}

export type Pools = ReturnType<typeof poolsOn>;

export function poolsOn(
  world: World,
  faces: Faces,
  rules: Rules,
  paths: Paths,
  sinks: readonly Sink[] = [],
) {
  const { normal } = world;
  const ground = groundOf(world, faces, rules);
  const { cross, indoors, rimsOf, reach, patchAt, roomAt, spotOf, blocked } = ground;
  const list: Pool[] = [];
  /** Where the water of each pool got stuck. */
  const seeds: Spot[] = [];
  /** Which pools reach into each 2 m square. */
  const near = new Map<number, number[]>();
  const square = (x: number, y: number) =>
    (Math.floor(x / 2) + 32768) * 65536 + Math.floor(y / 2) + 32768;
  /** Cells of each pool, to find the one around a place. */
  const patches: Patch[] = [];
  /** Place of each cell of a patch among the wet ones, or -1. */
  const places: Int32Array[] = [];
  /** Points of the paths that wait for their way on. */
  const waiting: { node: number; spot: Spot }[] = [];
  let water: Water;

  const sinkAt = (x: number, y: number, z: number, more: number): Sink | undefined =>
    sinks.find(
      (s) => z > s.zMin && z < s.zMax && (x - s.x) ** 2 + (y - s.y) ** 2 < (s.r + more) ** 2,
    );

  /** Where the water starts that leaves by this way out. */
  const start = (p: Patch, e: Exit): Spot => e.hole ?? spotOf(p, e.cell, e.side, e.way!);

  /** Fills up from the first cell until the water gets out. Null when that takes more than `most` cells. */
  const flood = (p: Patch, most: number, within?: Within): Fill | null => {
    const { h } = p;
    const key = [p.z[0]];
    const done = [false];
    const queue = new Queue();
    queue.push(p.z[0], 0);
    /** Ways out wait in the same queue, as negative numbers. */
    const exits: Exit[] = [];
    const used: Exit[] = [];
    let level = -Infinity;
    let out = Infinity;
    const leave = (e: Exit, at: number) => {
      exits.push(e);
      queue.push(at, -exits.length);
    };
    const add = (i: number, j: number, way: Crossing, at: number) => {
      const c = p.add(i, j, way.x, way.y, way.z, way.face!);
      key.push(at);
      done.push(false);
      queue.push(at, c);
      return c;
    };
    /** Holes in the floor, by the cell beside them. */
    const holes = new Map<number, Spot[]>();
    const seenRims = new Set<unknown>();
    /** Rooms are large, so one cell in every 0.3 m is enough to find out. */
    const every = Math.max(1, Math.floor(0.3 / h));

    while (queue.length && queue.keys[0] <= out + SAME) {
      const k = queue.keys[0];
      const c = queue.pop();
      if (c < 0) {
        const e = exits[-c - 1];
        if (within && e.end === undefined && within.leads(start(p, e))) {
          // Only leads to water that this one flows together with. So this is one pool, and the fill goes on there.
          const { way } = e;
          if (way?.face && way.z > way.over - 1.2 && p.beside(e.cell, e.side) === undefined) {
            const [i, j] = [p.i[e.cell] + SIDES[e.side][0], p.j[e.cell] + SIDES[e.side][1]];
            const o = add(i, j, way, Math.max(level, k));
            p.over[o * 4 + ((e.side + 2) % 4)] = way.over;
          }
          continue;
        }
        if (out === Infinity) out = k;
        used.push(e);
        continue;
      }
      if (done[c] || k > key[c]) continue;
      done[c] = true;
      if (k > level) level = k;
      if (p.i.length > most) return null;
      const [x, y, z] = [p.x[c], p.y[c], p.z[c]];

      // Water that has been looked at before, a drain, or a room: that is where it goes.
      const to = within ? -1 : known(x, y, z);
      const asks = p.i[c] % every === 0 && p.j[c] % every === 0;
      const closed = asks ? indoors(x, y, z) : null;
      const end =
        sinkAt(x, y, z, h * 0.5)?.end ??
        (closed ? (closed === 'room' ? END.indoors : END.lost) : undefined);
      if (to >= 0 || end !== undefined) {
        if (out === Infinity) out = k;
        used.push({ cell: c, side: 0, ...(to >= 0 ? { to } : { end }) });
        continue;
      }
      const rims = rimsOf(p.face[c]);
      if (!seenRims.has(rims)) {
        seenRims.add(rims);
        for (const r of rims) {
          if (r.length > 2.5 * h) continue;
          const [u, v] = [r.x - p.x0, r.y - p.y0];
          const i = Math.round((u * p.ux + v * p.uy) / h);
          const j = Math.round((v * p.ux - u * p.uy) / h);
          const at = i * 65536 + j;
          const l = holes.get(at);
          if (l) l.push(r.spot);
          else holes.set(at, [r.spot]);
        }
      }
      for (const hole of holes.get(p.i[c] * 65536 + p.j[c]) ?? [])
        leave({ cell: c, side: 0, hole }, Math.max(level, hole.z));

      for (let d = 0; d < 4; d++) {
        if (!Number.isNaN(p.over[c * 4 + d])) continue;
        const o = p.beside(c, d);
        const way = cross(p, c, d);
        // Pools that are filled up together stand in the slot, too.
        p.over[c * 4 + d] = way && (within || !way.slot) ? way.over : Infinity;
        if (way?.slot && !within) {
          // The other side of it has its own way in.
          leave({ cell: c, side: d, way }, Math.max(level, way.over));
          continue;
        }
        if (o !== undefined) p.over[o * 4 + ((d + 2) % 4)] = p.over[c * 4 + d];
        if (!way) continue;
        const rise = Math.max(level, way.over);
        const into = way.into ?? (way.face ? world.part[way.face.t] : -1);
        const role = into < 0 ? undefined : world.parts[into].role;
        if (role && role !== 'ground') {
          p.over[c * 4 + d] = Infinity;
          leave({ cell: c, side: d, end: END[role], into }, rise);
          continue;
        }
        if (o !== undefined) {
          const up = Math.max(rise, p.z[o]);
          if (!done[o] && up < key[o]) {
            key[o] = up;
            queue.push(up, o);
          }
          continue;
        }
        const lower = way.z < rise - SAME && !within?.has(way.x, way.y, way.z);
        if (!way.face || lower || role) {
          leave({ cell: c, side: d, way }, rise);
          continue;
        }
        const n = add(p.i[c] + SIDES[d][0], p.j[c] + SIDES[d][1], way, Math.max(rise, way.z));
        p.over[n * 4 + ((d + 2) % 4)] = way.over;
      }
    }

    // Everything under water, and its shortest way to a way out.
    const sealed = !used.length;
    const top = sealed ? level : out;
    const wet: number[] = [];
    for (let c = 0; c < p.i.length; c++) if (done[c] && p.z[c] <= top + SAME) wet.push(c);
    const next = new Int32Array(p.i.length).fill(-1);
    const seen = new Uint8Array(p.i.length);
    const line: number[] = [];
    const leaves = new Map<number, Exit>();
    for (const e of used) {
      if (seen[e.cell]) continue;
      seen[e.cell] = 1;
      leaves.set(e.cell, e);
      line.push(e.cell);
    }
    for (const c of line)
      for (let d = 0; d < 4; d++) {
        const o = p.beside(c, d);
        if (o === undefined || seen[o] || !done[o] || !(p.over[c * 4 + d] <= top + 2 * SAME))
          continue;
        seen[o] = 1;
        next[o] = c;
        line.push(o);
      }
    return { patch: p, wet, next, leaves, level: top, sealed };
  };

  /** Keeps a pool, and gives each of its cells a point in the paths. Returns its number. */
  const store = ({ patch: p, wet, next, leaves, level, sealed }: Fill, seed: Spot): number => {
    const id = list.length;
    const first = paths.size;
    const place = new Int32Array(p.i.length).fill(-1);
    wet.forEach((c, k) => {
      place[c] = k;
    });
    const wide = new Float32Array(wet.length * 4);
    const squares = new Set<number>();
    let depth = 0;
    let volume = 0;
    let area = 0;
    let under = 0;
    wet.forEach((c, k) => {
      for (let d = 0; d < 4; d++) {
        const o = p.beside(c, d);
        // On the same floor. A cell on top of a wall may be under water too, but the wall is still there.
        const goesOn =
          o !== undefined &&
          place[o] >= 0 &&
          p.over[c * 4 + d] <= level + 2 * SAME &&
          Math.abs(p.z[o] - p.z[c]) < p.h * 0.5 + 0.02;
        const [dx, dy] = p.way(d);
        wide[k * 4 + d] = goesOn
          ? Math.max(0, (p.x[o] - p.x[c]) * dx + (p.y[o] - p.y[c]) * dy) / 2
          : reach(p, c, d, level);
      }
      const a = (wide[k * 4] + wide[k * 4 + 2]) * (wide[k * 4 + 1] + wide[k * 4 + 3]);
      const deep = Math.max(0, level - p.z[c]);
      area += a;
      if (deep > depth) depth = deep;
      if (deep > SAME) {
        under += a;
        volume += deep * a;
      }
      const f = p.face[c];
      paths.add(p.x[c], p.y[c], Math.max(p.z[c], level), f.t, f.s, MOVE.spread);
      // As far around as `known` looks for a cell.
      for (const u of [-1.2, 1.2])
        for (const v of [-1.2, 1.2]) squares.add(square(p.x[c] + u * p.h, p.y[c] + v * p.h));
    });
    wet.forEach((c, k) => {
      const e = leaves.get(c);
      if (e?.end !== undefined) {
        paths.kind[first + k] = e.end;
        if (e.into !== undefined) paths.into.set(first + k, e.into);
      } else if (e?.to !== undefined) paths.next[first + k] = e.to;
      else if (e) waiting.push({ node: first + k, spot: start(p, e) });
      else if (next[c] >= 0) paths.next[first + k] = first + place[next[c]];
      else paths.kind[first + k] = END.stays;
    });
    for (const q of squares) {
      const l = near.get(q);
      if (l) l.push(id);
      else near.set(q, [id]);
    }
    list.push({
      level,
      depth,
      area: depth > 5e-3 ? under : area,
      volume,
      sealed,
      h: p.h,
      cos: p.ux,
      sin: p.uy,
      x: Float32Array.from(wet, (c) => p.x[c]),
      y: Float32Array.from(wet, (c) => p.y[c]),
      z: Float32Array.from(wet, (c) => p.z[c]),
      tri: Int32Array.from(wet, (c) => p.face[c].t),
      reach: wide,
      first,
      into: -1,
    });
    seeds.push(seed);
    patches.push(p);
    places.push(place);
    return id;
  };

  /** The cell of a known pool at this place, as a path point, or -1. `among` limits it to some pools. */
  const known = (x: number, y: number, z: number, among?: Set<number>): number => {
    for (const id of near.get(square(x, y)) ?? []) {
      if (among ? !among.has(id) : list[id].into >= 0) continue;
      const p = patches[id];
      const u = ((x - p.x0) * p.ux + (y - p.y0) * p.uy) / p.h;
      const v = ((y - p.y0) * p.ux - (x - p.x0) * p.uy) / p.h;
      let best = -1;
      let nearest = Infinity;
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++) {
          const c = p.index.get((Math.round(u) + a) * 65536 + Math.round(v) + b);
          if (c === undefined || places[id][c] < 0) continue;
          const [dx, dy] = [x - p.x[c], y - p.y[c]];
          const d = Math.hypot(dx, dy);
          if (d >= nearest || d > 1.2 * p.h) continue;
          // On the same face, and with nothing in between.
          const n = p.face[c].t * 3;
          const at = p.z[c] - (normal[n] * dx + normal[n + 1] * dy) / normal[n + 2];
          if (Math.abs(at - z) > 2 * SAME) continue;
          const far = d - 0.012;
          if (far > 0 && blocked(p.x[c], p.y[c], Math.max(z, p.z[c]) + 3e-3, dx / d, dy / d, far))
            continue;
          nearest = d;
          best = places[id][c];
        }
      if (best >= 0) return list[id].first + best;
    }
    return -1;
  };

  /** Asked by the water when it has nowhere to go. */
  const settle = (s: Spot): number => {
    const old = known(s.x, s.y, s.z);
    if (old >= 0) return old;
    let h = Math.max(FINEST, Math.sqrt(roomAt(s) / CELLS));
    let r = flood(patchAt(s, h), CELLS * 2);
    while (!r) {
      h *= 2;
      r = flood(patchAt(s, h), CELLS * 2);
    }
    // A small pool, measured in cells that turn out too large for it.
    const better = Math.max(FINEST, Math.sqrt((r.wet.length * h * h) / CELLS));
    if (r.wet.length < CELLS / 8 && better < h * 0.7) r = flood(patchAt(s, better), CELLS * 2) ?? r;
    if (!r.wet.length) return -1;
    const { first } = list[store(r, s)];
    return Math.max(known(s.x, s.y, s.z), first);
  };

  /** Follows the water that leaves pools, and whatever that leads to. */
  const drain = () => {
    while (waiting.length) {
      const { node, spot } = waiting.pop()!;
      const on = water.follow(spot);
      paths.next[node] = on;
    }
  };

  /** Other pools with cells in the same squares of the map as this one. */
  const beside = (id: number): number[] => {
    const { x, y } = list[id];
    const squares = new Set(Array.from(x, (v, c) => square(v, y[c])));
    return [...squares]
      .flatMap((q) => near.get(q) ?? [])
      .filter((p) => p !== id && list[p].into < 0);
  };

  /** The pool that a path point belongs to, or -1. */
  const poolOf = (node: number): number => {
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (node < list[m].first) hi = m - 1;
      else if (node >= list[m].first + list[m].z.length) lo = m + 1;
      else return m;
    }
    return -1;
  };

  /** The pool that a pool has become a part of, or its own number. */
  const wholeOf = (p: number): number => {
    while (list[p].into >= 0) p = list[p].into;
    return p;
  };

  /** Pools that run over into each other are one pool: fills them up together until the water really gets away. */
  const merge = (ids: Iterable<number>) => {
    const all = new Set(ids);
    const top = [...all].reduce((a, b) => (list[b].level > list[a].level ? b : a));
    const seed = seeds[top];
    /** Points of the paths that have been looked at, and whether they lead back. */
    const back = new Map<number, boolean>();
    const within: Within = {
      has: (x, y, z) => known(x, y, z, all) >= 0,
      leads: (spot) => {
        let i = water.follow(spot);
        drain();
        const way: number[] = [];
        let answer = false;
        while (i >= 0) {
          const old = back.get(i);
          const p = poolOf(i);
          if (old !== undefined || (p >= 0 && all.has(wholeOf(p)))) {
            answer = old ?? true;
            break;
          }
          // Noted right away, so that a circle somewhere else ends here.
          back.set(i, false);
          way.push(i);
          i = paths.next[i];
        }
        if (answer) for (const n of way) back.set(n, true);
        return answer;
      },
    };
    let { h } = list[top];
    let r = flood(patchAt(seed, h), CELLS * 2, within);
    while (!r) {
      h *= 2;
      r = flood(patchAt(seed, h), CELLS * 2, within);
    }
    const id = store(r, seed);
    const one = new Set([id]);
    // On its way up, the water may have covered other pools. They are a part of it, too.
    for (const p of new Set([...all, ...beside(id)])) {
      const old = list[p];
      if (!all.has(p) && old.level > list[id].level + SAME) continue;
      const to = Array.from(old.z, (z, c) => known(old.x[c], old.y[c], z, one));
      if (!all.has(p) && to.filter((n) => n >= 0).length < to.length / 2) continue;
      old.into = id;
      to.forEach((n, c) => {
        const at = old.first + c;
        // Cells that it doesn't have, such as a last one in a corner, go on by way of the next one.
        if (n < 0 && poolOf(paths.next[at]) === p) return;
        paths.next[at] = n < 0 ? list[id].first : n;
        paths.kind[at] = MOVE.spread;
      });
    }
  };

  /**
   * Puts the path points in order, so that water always comes before the place it runs to. Pools that run over into each
   * other would go round in circles, so they are made into one first.
   */
  const order = (): Int32Array => {
    for (let round = 0; ; round++) {
      drain();
      const n = paths.size;
      const { line, feeds } = lineUp(paths);
      if (line.length === n) return line;
      // The rest goes round in circles, or comes after a circle.
      const seen = new Int32Array(n);
      const rings: { pools: Set<number>; last: number }[] = [];
      for (let i = 0; i < n; i++) {
        if (!feeds[i] || seen[i]) continue;
        let at = i;
        while (at >= 0 && !seen[at]) {
          seen[at] = i + 1;
          at = paths.next[at];
        }
        if (at < 0 || seen[at] !== i + 1) continue;
        const ring = { pools: new Set<number>(), last: at };
        let c = at;
        do {
          const p = poolOf(c);
          if (p >= 0) ring.pools.add(wholeOf(p));
          ring.last = c;
          c = paths.next[c];
        } while (c !== at);
        rings.push(ring);
      }
      for (const { pools, last } of rings) {
        if ([...pools].some((p) => list[p].into >= 0)) continue;
        if (pools.size && round < 60) merge(pools);
        else {
          paths.next[last] = -1;
          paths.kind[last] = END.lost;
        }
      }
    }
  };

  return {
    list,
    settle,
    /** Whether a place is a room. */
    room: (x: number, y: number, z: number) => indoors(x, y, z) === 'room',
    order,
    poolOf,
    /** The two parts need each other, so the water is handed in afterwards. */
    use: (w: Water) => {
      water = w;
    },
  };
}
