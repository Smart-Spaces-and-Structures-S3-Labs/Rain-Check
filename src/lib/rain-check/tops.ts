/**
 * What rain gets to in a laser scan: the top of a roof, a deck or a road. Railings, wires and posts are left out, and so
 * is what hangs over the ground, such as branches, and what shows through gaps between the points.
 */
import { levelsOf, type Levels, type Points, type Shift } from './levels.ts';

/** Gaps up to about this wide are bridged, metres. */
const GAP = 1.2;
/** Points this close above each other belong to one surface, metres. */
const FLAT = 0.08;
/** Where the points fill less than this share of the cells, there is no surface. */
const SPARSE = 0.1;
/** Nor on a narrow thing smaller than this that stands by itself, such as a post or a person, square metres. */
const POST = 0.5;
/** Height of a deck above the ground from which on water can get away below it, metres. */
const HEAD = 0.5;
/** The ground has to go on below it for this far, or come out on the other side, metres. */
const UNDER = 3;
/** The edge of a deck is no thicker than this, metres. */
const SLAB = 0.8;
/** Surfaces smaller than this don't count if they hang over a larger one or show through a hole in it, square metres. */
export const SMALL = 5;

/** A cell and its neighbours, as steps along the rows and across them. */
export const RINGS = [-1, 0, 1].flatMap((b) => [-1, 0, 1].map((a) => [a, b] as const));
export const AROUND = RINGS.filter(([a, b]) => a || b);

export const median = (list: number[]) => Float64Array.from(list).sort()[list.length >> 1];

export interface Tops extends Levels {
  /** The level on top of each cell, or -1. */
  top: Int32Array;
  /** 1 where water gets away below something that hides the ground. */
  away: Uint8Array;
  /** Cells that a bridged gap reaches from each side. */
  reach: number;
  /** Things narrower than this were left out, metres. */
  narrow: number;
}

/** The highest level of each cell that is wide enough. What is narrower is a railing, a wire or a lamp post. */
function wideOnes({ grid: { h, nx, ny }, of, height, spots }: Levels, narrow: number): Int32Array {
  const cells = nx * ny;
  const k = Math.max(1, Math.round(0.5 / h));
  const side = (2 * k + 1) * h;
  const [weight, mu, mv, muu, muv, mvv] = spots;
  /**
   * The width of the strip that is made up by the points on a plane through a level, in a square around its cell. The
   * points of a strip scatter across it by its width divided by the root of 12, however many there are.
   */
  const widthOf = (c: number, at: number, share: number, sx = 0, sy = 0) => {
    let [n, su, sv, uu, uv, vv] = [0, 0, 0, 0, 0, 0];
    for (let b = -k; b <= k; b++)
      for (let a = -k; a <= k; a++) {
        const o = c + b * nx + a;
        for (let m = of[o]; m < of[o + 1]; m++) {
          if (Math.abs(height[m] - at - sx * a - sy * b) > FLAT) continue;
          const w = weight[m];
          n += w;
          su += w * (a + mu[m]);
          sv += w * (b + mv[m]);
          uu += w * (a * a + 2 * a * mu[m] + muu[m]);
          uv += w * (a * b + a * mv[m] + b * mu[m] + muv[m]);
          vv += w * (b * b + 2 * b * mv[m] + mvv[m]);
          break;
        }
      }
    const [A, B, C] = [uu / n - (su / n) ** 2, uv / n - (su * sv) / n / n, vv / n - (sv / n) ** 2];
    const across = (A + C) / 2 - Math.hypot((A - C) / 2, B);
    // A few points here and there are no surface.
    return Math.min(Math.sqrt(12 * Math.max(0, across)) * h, (n * h * h) / side / share);
  };
  /** How much higher the level is that is closest, in a cell next to it. Nothing for more than 60 degrees. */
  const rise = (o: number, at: number) => {
    let best = Infinity;
    for (let m = of[o]; m < of[o + 1]; m++)
      if (Math.abs(height[m] - at) < Math.abs(best)) best = height[m] - at;
    return Math.abs(best) < 1.8 * h ? [best] : [];
  };
  /** On a steep roof, the cells next to a cell are much higher or lower, but there are many of them on one plane. */
  const steep = (c: number, at: number) =>
    [...rise(c + 1, at), ...rise(c - 1, at).map((v) => -v)].some((sx) =>
      [...rise(c + nx, at), ...rise(c - nx, at).map((v) => -v)].some(
        (sy) => widthOf(c, at, 1, sx, sy) > 0.4 * side,
      ),
    );
  const top = new Int32Array(cells).fill(-1);
  const wide = new Float32Array(cells);
  let open: number[] = [];
  for (let c = 0; c < cells; c++) if (of[c] < of[c + 1]) open.push(c);
  const next = of.slice(0, cells);
  while (open.length) {
    const thin = new Set<number>();
    for (const c of open) {
      const at = height[next[c]];
      wide[c] = widthOf(c, at, SPARSE);
      if (wide[c] > 3 * narrow || steep(c, at)) top[c] = next[c];
      else thin.add(c);
    }
    // A narrow thing, such as a parapet or a railing, stays or goes as a whole.
    const left: number[] = [];
    for (const seed of thin) {
      const all = [seed];
      thin.delete(seed);
      /** It goes on in a wide surface. */
      let more = false;
      for (const c of all)
        for (const [a, b] of AROUND) {
          const o = c + b * nx + a;
          more ||= top[o] >= 0 && Math.abs(height[top[o]] - height[next[c]]) < FLAT;
          if (!thin.has(o) || Math.abs(height[next[o]] - height[next[c]]) > FLAT) continue;
          thin.delete(o);
          all.push(o);
        }
      const stays = median(all.map((c) => wide[c])) > narrow && (more || all.length * h * h > POST);
      for (const c of all)
        if (stays) top[c] = next[c];
        else if (++next[c] < of[c + 1]) left.push(c);
    }
    open = left;
  }
  return top;
}

export function topsOf(points: Points, shift?: Shift): Tops {
  const { h } = points;
  const reach = Math.max(2, Math.round(GAP / 2 / h));
  const levels = levelsOf(points, 2 * reach + 4, shift);
  const {
    grid: { nx, ny },
    of,
    first,
    last,
    height,
  } = levels;
  const cells = nx * ny;
  const narrow = 0.12 + 0.6 * h;
  const top = wideOnes(levels, narrow);

  const higher = (o: number, at: number, steps: number) =>
    top[o] >= 0 && height[top[o]] > at + 0.1 + 0.5 * h * steps;
  /** The level of a cell that is closest to a height, or -1. */
  const nearest = (o: number, at: number) => {
    let best = -1;
    for (let m = of[o]; m < of[o + 1]; m++)
      if (best < 0 || Math.abs(height[m] - at) < Math.abs(height[best] - at)) best = m;
    return best;
  };
  /** The level at which a surface goes on in a cell some steps away, whatever is above it there. -1 where it ends. */
  const onwards = (o: number, at: number, steps: number) => {
    const m = nearest(o, at);
    return m >= 0 && Math.abs(height[m] - at) <= 0.15 + 0.7 * h * steps ? m : -1;
  };
  /** Whether a surface goes on out of sight, below a higher one, in a cell some steps away or one next to it. */
  const hidden = (o: number, at: number, steps: number) =>
    RINGS.some(([a, b]) => {
      const n = o + b * nx + a;
      const m = onwards(n, at, steps);
      return m >= 0 && top[n] >= 0 && height[top[n]] > height[m] + 0.1;
    });

  // ---- Through a gap between its points, a scan shows what is below the top: the underside of a deck, or the ground
  // under a bridge. That goes on below the higher points on at least one side of the gap. The bottom of a gutter doesn't.
  // Past the railing, a scan often holds only the underside of the deck's edge: a strip that ends on the other side.
  const far = 2 * reach;
  const steps = Array.from({ length: far }, (_, q) => q + 1);
  const gone: number[] = [];
  for (let c = 0; c < cells; c++) {
    if (top[c] < 0) continue;
    const at = height[top[c]];
    const below = AROUND.some(([a, b]) => {
      const s = b * nx + a;
      const up = steps.find((q) => higher(c + s * q, at, q));
      // The cell at the edge may hold points of both, also where there is a wall.
      if (!up || !hidden(c + s * (up + 2), at, up + 2)) return false;
      const thin = height[top[c + s * up]] - at < SLAB;
      const ends = (q: number) => [q, q + 1, q + 2].every((k) => onwards(c - s * k, at, k) < 0);
      const over = steps.find((q) => higher(c - s * q, at, q) || (thin && ends(q)));
      return !!over && up + over - 1 <= far;
    });
    if (below) gone.push(c);
  }
  for (const c of gone) top[c] = -1;
  // Slots of the width of one cell can't be told from faults.
  for (let round = 0; round < 3; round++) {
    const low: number[] = [];
    for (let c = 0; c < cells; c++)
      if (
        top[c] >= 0 &&
        AROUND.filter(([a, b]) => higher(c + b * nx + a, height[top[c]], 2)).length > 4
      )
        low.push(c);
    for (const c of low) top[c] = -1;
  }

  // ---- Surfaces: cells next to each other that are at much the same height.
  const sides = [1, -1, nx, -nx];
  const step = Math.max(0.2, 1.8 * h);
  const seen = new Uint8Array(cells);
  /** Calls `each` with every group of cells that hang together. */
  const groups = (joins: (c: number, o: number) => boolean, each: (group: number[]) => void) => {
    seen.fill(0);
    for (let seed = 0; seed < cells; seed++) {
      if (seen[seed] || !joins(seed, seed)) continue;
      const all = [seed];
      seen[seed] = 1;
      for (const c of all)
        for (const s of sides)
          if (!seen[c + s] && joins(c, c + s)) {
            seen[c + s] = 1;
            all.push(c + s);
          }
      each(all);
    }
  };
  const large = new Uint8Array(cells);
  /** Cells where a surface shows through a hole in a larger one, which hides the rest of it. */
  const holes: number[] = [];
  groups(
    (c, o) => top[o] >= 0 && Math.abs(height[top[o]] - height[top[c]]) < step,
    (all) => {
      if (all.length * h * h >= SMALL) return all.forEach((c) => (large[c] = 1));
      let [rim, over] = [0, 0];
      for (const c of all)
        for (const s of sides) {
          const at = height[top[c]];
          const q = steps.find((k) => top[c + s * k] >= 0);
          if (q && Math.abs(height[top[c + s * q]] - at) < step) continue;
          rim++;
          if (q && higher(c + s * q, at, q) && hidden(c + s * (q + 2), at, q + 2)) over++;
        }
      if (over > rim / 2) holes.push(...all);
    },
  );
  for (const c of holes) top[c] = -1;
  // The ground goes on below things that hang over it. Those are branches, signs and cars, and people and tripods.
  const under = new Int32Array(cells).fill(-1);
  const ground = [...large.keys()].filter((c) => large[c]);
  for (const c of ground)
    for (const s of sides) {
      const o = c + s;
      const at = height[large[c] ? top[c] : under[c]];
      if (top[o] < 0 || large[o] || under[o] >= 0 || height[top[o]] < at + step) continue;
      const m = onwards(o, at, 1);
      if (m < 0) continue;
      under[o] = m;
      ground.push(o);
    }
  /** About how much of a cell the points of a level cover. A cell at the foot of a wall holds some of the ground as well. */
  const [, mu, mv, muu, , mvv] = levels.spots;
  const covers = (m: number) => {
    const n = last[m] - first[m];
    if (m < 0 || n < 2) return 0;
    const full = (mean: number, square: number) =>
      Math.min(1, (12 * (square - mean * mean) * n) / (n - 1));
    return full(mu[m], muu[m]) * full(mv[m], mvv[m]);
  };
  const hangs: number[] = [];
  groups(
    (_, o) => top[o] >= 0 && !large[o],
    (all) => {
      if (all.reduce((sum, c) => sum + covers(under[c]), 0) < 0.4 * all.length) return;
      // The edge of a deck hangs over the ground as well, but it goes with the deck on its other side.
      let [rim, over] = [0, 0];
      for (const c of all)
        for (const s of sides) {
          const o = c + s * (steps.find((q) => top[c + s * q] >= 0) ?? 0);
          if (!large[o]) continue;
          rim++;
          if (under[c] >= 0 && Math.abs(height[under[c]] - height[top[o]]) < step) over++;
        }
      if (over > 0.75 * rim) hangs.push(...all);
    },
  );
  for (const c of hangs) top[c] = under[c];

  // ---- Where the ground goes on below a large deck and doesn't rise there, water gets away out of sight.
  /**
   * Whether the ground goes on from a cell for a good way below what hides it, or comes out on the other side. Below an
   * eave, it soon ends at a wall. A wall has points at any height, but only a few of them.
   */
  const goesOn = (c: number, at: number, a: number, b: number) => {
    let [z, since, found] = [at, 1, 0];
    for (let k = 1; k * h < UNDER; k++, since++) {
      const [i, j] = [(c % nx) + a * k, Math.floor(c / nx) + b * k];
      if (i < 0 || j < 0 || i >= nx || j >= ny || since > 3) return false;
      const o = j * nx + i;
      const m = nearest(o, z);
      if (m < 0 || last[m] - first[m] < 3 || Math.abs(height[m] - z) > 0.1 + 0.5 * h * since)
        continue;
      if (height[m] > at + 0.1) return false;
      if (m === top[o] && found) return true;
      if (m !== top[o]) found++;
      [z, since] = [height[m], 0];
    }
    return found > 0;
  };
  const away = new Uint8Array(cells);
  for (let c = 0; c < cells; c++) {
    if (top[c] < 0) continue;
    const at = height[top[c]];
    for (const [a, b] of AROUND) {
      const s = b * nx + a;
      let q = 1;
      while (q <= reach && top[c + s * q] < 0) q++;
      const o = c + s * q;
      if (q > reach || height[top[o]] < at + HEAD) continue;
      const deck = (k: number) => large[o + s * k] && height[top[o + s * k]] > at + HEAD;
      const m = onwards(o + s, at, q + 1);
      if (m < 0 || height[m] >= at + 0.005 || !(deck(0) || steps.some(deck))) continue;
      if (goesOn(c, at, a, b)) away[c] = 1;
    }
  }
  return { ...levels, top, away, reach, narrow };
}
