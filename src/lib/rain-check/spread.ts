/**
 * Where water leaves a level area. The paths take the shortest way out, so all the water from behind a skylight would run
 * over the edge at one spot. On a level face it spreads instead: water from a spring at some distance to a straight edge
 * gets over that edge with half of it within the same distance to both sides (potential flow). So the water of every way
 * out is shared with the ways out next to it, over a width that goes with the way that it has come.
 */
import type { Paths } from './paths.ts';
import type { Pool } from './pools.ts';

export interface Spread {
  /** Path points where water leaves the area. */
  exits: Int32Array;
  /** For the water of each: where its row begins in `to` and `share`. */
  from: Int32Array;
  /** The ways out that it takes, by their place in `exits`, and how much of it. */
  to: Int32Array;
  share: Float32Array;
}

/** What is needed to send amounts down the paths. */
export interface Course {
  next: Int32Array;
  /** Path points, upstream ones first. `~k` stands for `spreads[k]`, right before its ways out. */
  order: Int32Array;
  spreads: readonly Spread[];
}

/** Areas where the water comes less far than this keep their shortest ways, metres. */
const NEAR = 0.5;
/** The tails end at this many times the distance. */
const TAIL = 3;

/** Shares the water that has come to the ways out. */
export function share({ exits, from, to, share: part }: Spread, flow: Float64Array) {
  const got = Float64Array.from(exits, (i) => flow[i]);
  for (const i of exits) flow[i] = 0;
  got.forEach((v, e) => {
    if (v) for (let k = from[e]; k < from[e + 1]; k++) flow[exits[to[k]]] += v * part[k];
  });
}

/** Adds up what comes down the paths: `flow` holds the amount that starts at each point. */
export function passOn({ next, order, spreads }: Course, flow: Float64Array) {
  for (const i of order)
    if (i < 0) share(spreads[~i], flow);
    else if (next[i] >= 0) flow[next[i]] += flow[i];
}

/** `area` is the level area that rain falls on at the start of each path, to know how far most of the water comes. */
export function spreadsOn(
  { next, x, y, size }: Pick<Paths, 'next' | 'x' | 'y' | 'size'>,
  pools: readonly Pool[],
  order: Int32Array,
  area: Float64Array,
): Spread[] {
  const pool = new Int32Array(size).fill(-1);
  pools.forEach((p, k) => {
    if (p.into < 0) pool.fill(k, p.first, p.first + p.z.length);
  });
  /** How far it still is to the way out, and which one. */
  const far = new Float32Array(size);
  const exit = new Int32Array(size);
  for (let q = order.length - 1; q >= 0; q--) {
    const i = order[q];
    const n = next[i];
    if (pool[i] < 0) continue;
    const inside = n >= 0 && pool[n] === pool[i];
    exit[i] = inside ? exit[n] : i;
    far[i] = inside ? far[n] + Math.hypot(x[n] - x[i], y[n] - y[i]) : 0;
  }
  const all = area.slice();
  passOn({ next, order, spreads: [] }, all);
  /** Per way out: metres times amount, and the amount. */
  const long = new Float64Array(size);
  const sum = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const n = next[i];
    if (n < 0 || pool[n] < 0 || pool[n] === pool[i]) continue;
    const v = all[i] + 1e-6;
    long[exit[n]] += v * far[n];
    sum[exit[n]] += v;
  }
  const out: Spread[] = [];
  for (const p of pools) {
    if (p.into >= 0 || p.sealed) continue;
    const exits: number[] = [];
    for (let i = p.first; i < p.first + p.z.length; i++) if (exit[i] === i) exits.push(i);
    const come = exits.map((i) => (sum[i] ? long[i] / sum[i] : 0));
    if (exits.length < 2 || !come.some((d) => d > NEAR)) continue;
    const from = [0];
    const to: number[] = [];
    const part: number[] = [];
    exits.forEach((i, e) => {
      const d = Math.max(come[e], 1e-3);
      const first = to.length;
      let total = 0;
      exits.forEach((o, k) => {
        const s = Math.hypot(x[o] - x[i], y[o] - y[i]) / d;
        if (s > TAIL) return;
        to.push(k);
        part.push(1 / (1 + s * s));
        total += part.at(-1)!;
      });
      for (let k = first; k < to.length; k++) part[k] /= total;
      from.push(to.length);
    });
    out.push({
      exits: Int32Array.from(exits),
      from: Int32Array.from(from),
      to: Int32Array.from(to),
      share: Float32Array.from(part),
    });
  }
  return out;
}

/**
 * Puts the points in order again, so that all the water of an area has come together before it is shared. Where shared
 * water would come back into the same area, that area keeps its shortest ways.
 */
export function ordered(
  { next, size }: Pick<Paths, 'next' | 'size'>,
  found: readonly Spread[],
): Course {
  const feeds = new Int32Array(size);
  for (let i = 0; i < size; i++) if (next[i] >= 0) feeds[next[i]]++;
  const of = new Int32Array(size).fill(-1);
  found.forEach((s, k) => {
    for (const e of s.exits) of[e] = k;
  });
  /** Ways out that still wait for water, or 0 once the area is done. */
  const open = found.map((s) => s.exits.length);
  const spreads: Spread[] = [];
  const line: number[] = [];
  const ready = (i: number) => {
    const k = of[i];
    if (k < 0) line.push(i);
    else if (!--open[k]) {
      line.push(~spreads.length, ...found[k].exits);
      spreads.push(found[k]);
    }
  };
  for (let i = 0; i < size; i++) if (!feeds[i]) ready(i);
  for (let q = 0; ;) {
    for (; q < line.length; q++) {
      const o = line[q] < 0 ? -1 : next[line[q]];
      if (o >= 0 && !--feeds[o]) ready(o);
    }
    // The rest goes round in circles.
    let least = -1;
    open.forEach((n, k) => {
      if (n && (least < 0 || n < open[least])) least = k;
    });
    if (least < 0) break;
    open[least] = 0;
    for (const e of found[least].exits) {
      of[e] = -1;
      if (!feeds[e]) line.push(e);
    }
  }
  return { next, order: Int32Array.from(line), spreads };
}
