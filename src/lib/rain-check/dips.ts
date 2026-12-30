/**
 * Dips that are only noise. A measured surface is never quite smooth, so it has a small dip at every other point, and water
 * would stand in all of them. Shallow ones are opened up: their way out is lowered by less than their depth. Faults of the
 * scan are filled. All others stay as they are.
 */

/** Fall of a way out: 1 in 1,000. The water needs at least 1 in 2,000 to run. */
const FALL = 1e-3;
/** A dip is as deep as its lowest corners are, so many of them. A single one may be a stray point. */
const LOWEST = 4;

/**
 * What a dip is: water stands in it, or it is no deeper than the noise, or too small to tell unless it grows, or a fault of
 * the scan, or so deep that there must be a way out at its bottom, as in a courtyard.
 */
export type Worth = 'pond' | 'shallow' | 'small' | 'fault' | 'well';

export interface Dip {
  /** Its lowest corner, and how many it has. */
  at: number;
  corners: number;
  /** Depth, metres, without the few lowest corners and with them. */
  depth: number;
  deepest: number;
  /** How much of it and of its edge was seen in the scan, from 0 to 1. The smaller one counts. */
  seen: number;
  /** Whether a corner belongs to it. */
  has: (corner: number) => boolean;
}

/** Corners of a surface and which ones are joined by an edge: those of corner `i` are `to[from[i]]` up to `to[from[i + 1]]`. */
export interface Net {
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  from: Uint32Array;
  to: Uint32Array;
  /** 1 for corners where water leaves the surface. */
  open: Uint8Array;
  /** 1 for corners where the scan has enough points to tell what is there. */
  seen: Uint8Array;
}

/**
 * Changes `z` so that only the dips are left that `judge` calls ponds. The corners are gone through from the lowest up, as
 * if the surface came out of falling water: each new one starts a dip, joins one, or is the saddle between two. Returns the
 * lowest corners of wells.
 */
export function openDips(
  { x, y, z, from, to, open, seen }: Net,
  judge: (dip: Dip) => Worth,
): number[] {
  const n = z.length;
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => z[a] - z[b] || a - b);
  /** The dip that each corner belongs to, by its lowest corner. `n` stands for everything that drains. */
  const root = Int32Array.from({ length: n + 1 }, (_, i) => i);
  const dipOf = (i: number) => {
    let r = i;
    while (root[r] !== r) r = root[r];
    while (root[i] !== r) [root[i], i] = [r, root[i]];
    return r;
  };
  /** The next corner on the way down to the lowest one of the dip. -1 there, and -2 where water leaves. */
  const down = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  /** The corner up to which a corner was filled last. */
  const filled = new Int32Array(n).fill(-1);
  /** Corners of each dip, and how many of them were seen. */
  const size = new Uint32Array(n + 1).fill(1);
  const known = Uint32Array.from({ length: n + 1 }, (_, i) => seen[i] ?? 0);
  /** How many ways lead out of it, to the higher corners around it, and how many of those corners were seen. */
  const ways = new Int32Array(n + 1);
  const clear = new Int32Array(n + 1);
  /** Heights of the lowest corners of each dip, in order. */
  const lowest = new Map<number, number[]>();
  /** The height of the bottom of a dip, without stray points. */
  const floor = (dip: number) => lowest.get(dip)?.[LOWEST - 1] ?? Infinity;
  const wells: number[] = [];
  const height = (dip: number) => (dip === n ? -Infinity : z[dip]);
  /** Puts one dip into another. */
  const join = (dip: number, into: number) => {
    root[dip] = into;
    size[into] += size[dip];
    known[into] += known[dip];
    ways[into] += ways[dip];
    clear[into] += clear[dip];
    const both = [...(lowest.get(into) ?? []), ...(lowest.get(dip) ?? [])];
    lowest.set(into, both.sort((a, b) => a - b).slice(0, LOWEST));
    lowest.delete(dip);
  };
  const long = (a: number, b: number) => Math.hypot(x[a] - x[b], y[a] - y[b]);

  for (const v of order) {
    done[v] = 1;
    /** The lowest neighbour in each dip that this corner touches. */
    const via = new Map<number, number>();
    if (open[v]) via.set(n, -2);
    for (let k = from[v]; k < from[v + 1]; k++) {
      const o = to[k];
      if (!done[o]) continue;
      const dip = dipOf(o);
      const old = via.get(dip);
      if (old === undefined || (old >= 0 && z[o] < z[old])) via.set(dip, o);
    }
    // Where dips meet, those that aren't worth keeping are filled up to here. A small one may still grow, unless the other
    // one is big enough already, or drains.
    const fill: number[] = [];
    const drop = (dips: number[]) => {
      for (const dip of dips) if (via.delete(dip)) fill.push(dip);
    };
    let deepest = v;
    const worth = new Map<number, Worth>();
    if (via.size > 1) {
      for (const dip of [...via.keys()]) {
        const kind =
          dip === n
            ? 'pond'
            : judge({
                at: dip,
                corners: size[dip],
                depth: z[v] - floor(dip),
                deepest: z[v] - z[dip],
                seen: Math.min(known[dip] / size[dip], clear[dip] / Math.max(1, ways[dip])),
                has: (i) => done[i] === 1 && dipOf(i) === dip,
              });
        worth.set(dip, kind);
        if (kind !== 'well') continue;
        // From now on it is one of those that drain.
        wells.push(dip);
        via.set(n, via.get(dip)!);
        via.delete(dip);
        worth.set(n, 'pond');
        down[dip] = -2;
        join(dip, n);
      }
      const all = (kind: Worth) => [...via.keys()].filter((dip) => worth.get(dip) === kind);
      drop(all('fault'));
      const small = all('small');
      if (!all('pond').length) small.sort((a, b) => z[a] - z[b]).shift();
      drop(small);
    }
    for (const dip of via.keys()) if (deepest === v || height(dip) < height(deepest)) deepest = dip;
    const on = (down[v] = via.get(deepest) ?? -1);
    // A hair higher where the way down would be next to level.
    if (on >= 0) z[v] = Math.max(z[v], z[on] + long(v, on) * FALL);
    for (const dip of fill) {
      // A hair more the further from here.
      const all = [v];
      for (const i of all)
        for (let k = from[i]; k < from[i + 1]; k++) {
          const o = to[k];
          if (!done[o] || filled[o] === v || dipOf(o) !== dip) continue;
          filled[o] = v;
          down[o] = i;
          z[o] = z[i] + long(i, o) * FALL;
          all.push(o);
        }
      lowest.set(dip, lowest.get(dip)?.map(() => z[v]) ?? []);
      join(dip, deepest);
    }
    for (const [dip, next] of via) {
      if (dip === deepest) continue;
      // From its bottom, the way out leads up to here and on down the other side.
      const way = [];
      for (let i = next; i >= 0; i = down[i]) way.push(i);
      way.reverse();
      way.push(v);
      for (let k = 1; k < way.length; k++) down[way[k - 1]] = way[k];
      if (worth.get(dip) !== 'pond') {
        // It is lowered up to here in any case, and then until it is lower anyway.
        let at = z[way[0]];
        for (let k = 1, i = way[0], o = down[i]; o >= 0; k++, i = o, o = down[o]) {
          at -= long(i, o) * FALL;
          if (k >= way.length && z[o] <= at) break;
          at = z[o] = Math.min(z[o], at);
        }
      }
      join(dip, deepest);
    }
    // All dips around this corner are one now. The ways to it are inside, and those from it to higher ones lead out.
    for (let k = from[v]; k < from[v + 1]; k++) {
      const out = done[to[k]] ? -1 : 1;
      ways[deepest] += out;
      clear[deepest] += out * seen[out > 0 ? to[k] : v];
    }
    if (deepest === v) {
      // Its bottom may be a fault that was filled up to here.
      lowest.set(v, [z[v], ...(lowest.get(v) ?? [])].slice(0, LOWEST));
      continue;
    }
    root[v] = deepest;
    size[deepest]++;
    known[deepest] += seen[v];
    const list = lowest.get(deepest);
    if (list && list.length < LOWEST) list.push(z[v]);
  }
  return wells;
}
