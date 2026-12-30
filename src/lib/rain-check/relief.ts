/**
 * From a laser scan to a surface that water can run over. `tops.ts` finds the points that rain gets to. Here each cell
 * gets the height of the plane that fits the points around it best, and small gaps are bridged.
 *
 * No scan is perfectly smooth, and water would seem to stand in every dent. So the noise is measured as well: dips that are
 * no deeper than it are opened up.
 */
import { pointsOf, type Cloud, type Points, type Shift } from './levels.ts';
import type { Sink } from './pools.ts';
import { Queue } from './queue.ts';
import { skinOver, type Ground } from './skin.ts';
import { AROUND, median, RINGS, SMALL, topsOf } from './tops.ts';
import type { MeshInput } from './types.ts';

export interface Relief {
  input: MeshInput;
  /** Places where water gets away below something that hides the ground from above. */
  sinks: Sink[];
  /** Side of a cell, metres. */
  cell: number;
  /** Dips shallower than this were opened up, metres. */
  least: number;
  /** Where the scan is rougher than elsewhere, dips have to be deeper than that: square metres of it, and how deep. */
  rough: { area: number; least: number };
  /** Things narrower than this were left out, metres. */
  narrow: number;
  /** Square metres of surface, and how many of them have no points of their own. */
  area: number;
  bridged: number;
  /** Points far away from all others, which were left out. */
  strays: number;
}

/** About how many cells there may be. */
const MOST = 130_000;
/** Dips shallower than this count as noise in any scan, metres. */
const SHALLOW = 0.01;
/** A dip counts from this many times the usual bump of the ground around it, */
const STANDS_OUT = 8;
/** and from this many times the highest of the small bumps next to it, without the highest tenth of them. */
const CLEARS = 4.3;
/** Bits of surface smaller than this are left out, square metres. */
const CRUMB = 1;
/** Points used in one cell. */
const ENOUGH = 40;
/** The points of a height are up to 1.25 cells from its middle: the square of that. */
const REACH = 1.25 ** 2;
/** A plane has been found once it moves by less than this, metres. */
const STILL = 1e-4;
/** The same points are looked at twice, the second time with the cells moved by this share of their width. */
const AGAIN: Shift = [0.5, 0.5];
/** The scan shows what a cell is like if half of the cells up to this far from it have points of their own, cells. */
const NEAR = 3;

/** Puts the lowest `k` of the first `n` numbers in front, in any order. That is much faster than sorting them. */
function lowestFirst(list: Float64Array, n: number, k: number) {
  for (let [from, to] = [0, n - 1]; from < to;) {
    const middle = list[(from + to) >> 1];
    let [i, j] = [from, to];
    while (i <= j) {
      while (list[i] < middle) i++;
      while (list[j] > middle) j--;
      if (i > j) break;
      [list[i], list[j]] = [list[j], list[i]];
      i++;
      j--;
    }
    if (k <= j) to = j;
    else if (k > i) from = i;
    else return;
  }
}

/** The surface in cells. */
function groundOf(points: Points, shift?: Shift) {
  const tops = topsOf(points, shift);
  const { grid, x, y, z, first, last, reach } = tops;
  const { x0, y0, h, nx, ny } = grid;
  const cells = nx * ny;
  const height = Float64Array.from(tops.top, (m) => (m < 0 ? NaN : tops.height[m]));
  const own: number[] = [];
  for (let c = 0; c < cells; c++) if (tops.top[c] >= 0) own.push(c);
  if (own.length < 4) throw new RangeError('empty');

  // ---- The height in the middle of each cell.
  /** The smaller one of the slopes to both sides, so that a kerb next to the cell doesn't tilt it, nor a wall. */
  const slope = (c: number, step: number) => {
    const [up, down] = [height[c + step] - height[c], height[c] - height[c - step]];
    const best = Math.abs(up) < Math.abs(down) || Number.isNaN(down) ? up : down;
    return Math.abs(best) < 1.8 * h ? best : 0;
  };
  /** Points around a cell: distances from its middle in cells, height over a rough first plane, height, and weight. */
  const near = new Float64Array(5 * RINGS.length * 2 * ENOUGH);
  const off = new Float64Array(near.length / 5);
  let end = 0;
  const gather = (c: number) => {
    end = 0;
    const [sx, sy] = [slope(c, 1), slope(c, nx)];
    const mx = x0 + ((c % nx) + 0.5) * h;
    const my = y0 + (Math.floor(c / nx) + 0.5) * h;
    for (const [a, b] of RINGS) {
      const m = tops.top[c + b * nx + a];
      if (m < 0) continue;
      const every = Math.max(1, Math.floor((last[m] - first[m]) / ENOUGH));
      for (let i = first[m]; i < last[m]; i += every) {
        const u = (x[i] - mx) / h;
        const v = (y[i] - my) / h;
        const w = z[i] - height[c];
        const close = 1 - (u * u + v * v) / REACH;
        if (close <= 0) continue;
        near[end] = u;
        near[end + 1] = v;
        near[end + 2] = w - sx * u - sy * v;
        near[end + 3] = w;
        near[end + 4] = close * close;
        end += 5;
      }
    }
  };
  /**
   * Fits a plane to them. Points further off than `cut` don't count. Returns its height in the middle, and how much lower
   * the lowest third of the points lies.
   */
  const fit = (cut: number): [number, number] => {
    let [a, b, d] = [0, 0, 0];
    let [low, high] = [0, 0];
    for (let [round, moved] = [0, Infinity]; round < 4 && moved > STILL; round++) {
      [low, high] = [Infinity, -Infinity];
      let [n, su, sv, uu, uv, vv, r, t, e] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      const per = 1 / (round ? cut : cut * 1.5);
      for (let q = 0; q < end; q += 5) {
        const u = near[q];
        const v = near[q + 1];
        const w = near[q + 2];
        const far = (w - a - b * u - d * v) * per;
        const good = 1 - far * far;
        if (good <= 0) continue;
        const p = good * good * near[q + 4];
        if (near[q + 3] < low) low = near[q + 3];
        if (near[q + 3] > high) high = near[q + 3];
        n += p;
        su += p * u;
        sv += p * v;
        uu += p * u * u;
        uv += p * u * v;
        vv += p * v * v;
        r += p * w;
        t += p * u * w;
        e += p * v * w;
      }
      if (n < 1e-6) return [NaN, 0];
      // A little stiffness, for cells with their points in one line.
      const soft = 0.02 * n;
      const [A, B, C] = [uu + soft - (su * su) / n, uv - (su * sv) / n, vv + soft - (sv * sv) / n];
      const [P, Q] = [t - (su * r) / n, e - (sv * r) / n];
      const det = A * C - B * B;
      const old = a;
      b = (P * C - Q * B) / det;
      d = (Q * A - P * B) / det;
      a = (r - b * su - d * sv) / n;
      moved = Math.abs(a - old);
    }
    let n = 0;
    for (let q = 0; q < end; q += 5) {
      const w = near[q + 2] - a - b * near[q] - d * near[q + 1];
      if (w > -cut) off[n++] = w;
    }
    const third = Math.ceil(n / 3);
    lowestFirst(off, n, third);
    let sum = 0;
    for (let i = 0; i < third; i++) sum += off[i];
    // Points on one side only can tilt the plane, but the middle is no higher or lower than all of them.
    return [Math.min(high, Math.max(low, a)), Math.max(0, -sum / (third || 1))];
  };
  // Scans from two places may be 30 mm off each other, and a kerb is at least twice as high.
  const some = own.filter((_, i) => i % Math.ceil(own.length / 2000) === 0);
  const usual = median(
    some.map((c) => {
      gather(c);
      const list = [...near.subarray(0, end)].filter((_, q) => q % 5 === 2);
      const mid = median(list);
      return median(list.map((v) => Math.abs(v - mid)));
    }),
  );
  const cut = Math.min(0.3, Math.max(0.05, 7 * usual));
  const top = new Float64Array(cells).fill(NaN);
  const drop = new Float64Array(cells);
  for (const c of own) {
    gather(c);
    const [middle, lower] = fit(cut);
    top[c] = height[c] + middle;
    drop[c] = lower;
  }

  // ---- How deep a dip has to be to count: several times as deep as the bumps around it. Those are noise, grass, stones,
  // or scans from several places that don't quite fit together.
  const apart = Math.max(2, Math.round(0.5 / h));
  /**
   * How far a cell is off the middle between two others that are some steps away, along the rows and across them. The
   * smaller one counts, so that a kerb is no bump.
   */
  const bump = (c: number, steps: number) =>
    Math.min(
      Math.abs(top[c] - (top[c - steps] + top[c + steps]) / 2),
      Math.abs(top[c] - (top[c - steps * nx] + top[c + steps * nx]) / 2),
    );
  const bumps = top.map((_, c) => bump(c, apart));
  // Where two scans don't fit together, cells next to each other are up to 30 mm apart, and hollows are smooth.
  const small = top.map((_, c) => bump(c, 2));
  const around: Ground['around'] = (at, count, has) => {
    const far = Math.ceil(Math.sqrt(count / Math.PI) + 1.5 / h);
    const every = Math.max(1, Math.floor(far / 10));
    const [i, j] = [at % nx, Math.floor(at / nx)];
    const list: number[] = [];
    for (let v = Math.max(0, j - far); v <= Math.min(ny - 1, j + far); v += every)
      for (let u = Math.max(0, i - far); u <= Math.min(nx - 1, i + far); u += every) {
        const c = v * nx + u;
        if (!Number.isNaN(small[c]) && !has(c)) list.push(small[c]);
      }
    const last = list.sort((p, q) => p - q)[Math.floor(0.9 * list.length)];
    return list.length < 12 ? 0 : CLEARS * last;
  };
  const deep = new Float64Array(cells).fill(NaN);
  const block = Math.max(2, Math.round(1 / h));
  const wide = Math.max(4, block);
  for (let j = 0; j < ny; j += block)
    for (let i = 0; i < nx; i += block) {
      const list: number[] = [];
      for (let v = Math.max(0, j - wide); v < Math.min(ny, j + block + wide); v++)
        for (let u = Math.max(0, i - wide); u < Math.min(nx, i + block + wide); u++)
          if (!Number.isNaN(bumps[v * nx + u])) list.push(bumps[v * nx + u]);
      if (list.length < 12) continue;
      const need = Math.max(SHALLOW, STANDS_OUT * median(list));
      for (let v = j; v < Math.min(ny, j + block); v++)
        deep.fill(need, v * nx + i, v * nx + Math.min(nx, i + block));
    }
  const needs = own.map((c) => deep[c]).filter((v) => !Number.isNaN(v));
  const least = needs.length ? median(needs) : SHALLOW;
  for (const c of own) if (Number.isNaN(deep[c])) deep[c] = least;

  // ---- Gaps: whatever is no wider than two reaches gets bridged, and so do holes in the middle of a surface that aren't
  // too large, such as the one below the scanner.
  const known = (c: number) => !Number.isNaN(top[c]);
  const spread = (seeds: number[]) => {
    const far = new Uint16Array(cells).fill(65535);
    for (const c of seeds) far[c] = 0;
    for (const c of seeds) {
      if (far[c] === reach) continue;
      for (const [a, b] of AROUND) {
        const o = c + b * nx + a;
        if (o < 0 || o >= cells || far[o] !== 65535) continue;
        far[o] = far[c] + 1;
        seeds.push(o);
      }
    }
    return far;
  };
  /** Calls `each` with every group of cells that hang together, among those that pass. */
  const groups = (passes: (c: number) => boolean, each: (group: number[]) => void) => {
    const seen = new Uint8Array(cells);
    for (let seed = 0; seed < cells; seed++) {
      if (seen[seed] || !passes(seed)) continue;
      const all = [seed];
      seen[seed] = 1;
      for (const c of all)
        for (const o of [c - 1, c + 1, c - nx, c + nx])
          if (o >= 0 && o < cells && !seen[o] && passes(o)) {
            seen[o] = 1;
            all.push(o);
          }
      each(all);
    }
  };
  const close = spread(own.filter(known));
  const outside: number[] = [];
  for (let c = 0; c < cells; c++) if (close[c] === 65535) outside.push(c);
  const inside = spread(outside);
  const isHole = Uint8Array.from(inside, (v, c) => (v === 65535 && !known(c) ? 1 : 0));
  groups(
    (c) => !known(c),
    (all) => {
      if (all.length * h * h <= SMALL) for (const c of all) isHole[c] = 1;
    },
  );
  const holes: number[] = [];
  for (let c = 0; c < cells; c++) if (isHole[c]) holes.push(c);
  // From the rim inwards, and evened out after that. In a gap between a high surface and a low one, such as at the foot of
  // a wall, the low one goes on up to the wall. The high one would hold the water back that runs along it.
  const same = 0.1 + 1.2 * h;
  /** The mean height of the cells next to this one that are on the same surface as `z`. */
  const mean = (c: number, z: number, from = known) => {
    const list = [c - 1, c + 1, c - nx, c + nx].filter(
      (o) => from(o) && Math.abs(top[o] - z) < same,
    );
    return list.length ? list.reduce((sum, o) => sum + top[o], 0) / list.length : z;
  };
  const high = new Uint8Array(cells);
  for (const c of own)
    for (const [a, b] of known(c) ? AROUND : []) {
      const step = b * nx + a;
      let q = 1;
      while (q <= 2 * reach && isHole[c + step * q]) q++;
      if (q > 1 && known(c + step * q) && top[c] - top[c + step * q] > 0.2 + 0.7 * h * q)
        high[c] = 1;
    }
  let left = holes;
  for (const from of [(c: number) => known(c) && !high[c], known])
    for (;;) {
      const next = left.flatMap((c): [number, number][] => {
        const low = Math.min(
          ...[c - 1, c + 1, c - nx, c + nx].map((o) => (from(o) ? top[o] : Infinity)),
        );
        return low < Infinity ? [[c, mean(c, low, from)]] : [];
      });
      if (!next.length) break;
      for (const [c, v] of next) {
        top[c] = v;
        deep[c] = least;
      }
      left = left.filter((c) => !known(c));
    }
  for (let round = 0; round < 60; round++)
    for (const c of holes) if (known(c)) top[c] = mean(c, top[c]);

  // ---- Crumbs.
  let area = 0;
  groups(known, (all) => {
    if (all.length * h * h < CRUMB || all.length < 12) for (const c of all) top[c] = NaN;
    else area += all.length * h * h;
  });

  // ---- Water has to stand in a dip as well if its way out is as low as the lower points there. Half as deep will do.
  const level = new Float64Array(cells).fill(Infinity);
  const queue = new Queue();
  const rise = (c: number, from: number) =>
    queue.push((level[c] = Math.max(top[c] - drop[c], from)), c);
  for (let c = 0; c < cells; c++)
    if (known(c) && (tops.away[c] || AROUND.some(([a, b]) => !known(c + b * nx + a))))
      rise(c, -Infinity);
  while (queue.length) {
    const c = queue.pop();
    for (const [a, b] of AROUND) {
      const o = c + b * nx + a;
      if (known(o) && level[o] === Infinity) rise(o, level[c]);
    }
  }
  /** How many of the cells around a cell have points of their own. */
  const filled = new Uint8Array(cells);
  for (const c of own)
    for (let b = -NEAR; b <= NEAR; b++)
      for (let a = -NEAR; a <= NEAR; a++) filled[c + b * nx + a]++;

  const worse = own.filter((c) => known(c) && deep[c] > 1.5 * least);
  const ground: Ground = {
    grid,
    along: tops.along,
    top,
    away: tops.away,
    least: deep.map((v, c) => (level[c] - top[c] < v / 2 ? Infinity : v)),
    seen: filled.map((n) => (n >= (2 * NEAR + 1) ** 2 / 2 ? 1 : 0)),
    around,
  };
  return {
    ground,
    facts: {
      cell: h,
      least,
      rough: {
        area: worse.length * h * h,
        least: worse.length ? median(worse.map((c) => deep[c])) : least,
      },
      narrow: tops.narrow,
      area,
      bridged: holes.filter(known).length * h * h,
      strays: tops.strays,
    },
  };
}

/** `most` is about how many cells there may be. */
export function reliefOf(cloud: Cloud, most = MOST): Relief {
  const points = pointsOf(cloud, most);
  const { ground, facts } = groundOf(points);
  const other = () => groundOf(points, AGAIN).ground;
  return { ...skinOver(ground, cloud.origin, other), ...facts };
}
