/** A surface of triangles over a grid of heights, with dips that are only noise opened up. */
import { openDips, type Dip, type Net, type Worth } from './dips.ts';
import type { Grid } from './levels.ts';
import { END } from './paths.ts';
import type { Sink } from './pools.ts';
import { Queue } from './queue.ts';
import type { MeshInput, Vec } from './types.ts';

/** Dips with fewer cells than this count as noise, and so do those with less area, square metres. */
const FEW = 9;
const SMALL = 0.25;
/** Below this area, holes that are deep for their width are pits or faults of the scan, square metres. */
const PIT = 1;
const DEEP = 0.25;
/** From this depth on, there must be a way out at the bottom, metres. */
const WELL = 1.5;
/**
 * At least this much of a puddle and of its edge was seen in the scan. Between the leaves of a tree, or where the points
 * are far apart, what looks like a dip is most often none. Water gets away there if it is deeper than this, metres.
 */
const SEEN = 0.7;
const HIDDEN = 0.25;
/** A dip that counts has to show in the other look as well, but half as deep and half as large will do there. */
const HALF = 0.5;

/** Heights in cells, and what tells puddles from noise there. */
export interface Ground {
  grid: Grid;
  /** Direction of the rows: cosine and sine of the turn. */
  along: readonly [number, number];
  /** Height in the middle of each cell, or NaN. */
  top: Float64Array;
  /** Water leaves in the cells where this isn't 0. */
  away: Uint8Array;
  /** The depth from which on a dip counts that has its lowest point in a cell. */
  least: Float64Array;
  /** 1 for cells where there are enough points to tell where the edge of a puddle is. */
  seen: Uint8Array;
  /** The depth from which on a dip counts by the bumps next to it. `at` is its lowest cell. */
  around: (at: number, cells: number, has: (cell: number) => boolean) => number;
}

/** The cells that make up the surface, its triangles between their middles, and which of them are joined by an edge. */
interface Sheet {
  cells: number[];
  /** The number of each cell in that list, or -1. */
  id: Int32Array;
  tris: number[];
  net: Net;
}

/** Two triangles per square of four cells that have a height, and one where three do. Water leaves over the rim. */
function sheetOver({ grid: { x0, y0, h, nx, ny }, top, away, seen }: Ground): Sheet {
  const tris: number[] = [];
  const id = new Int32Array(nx * ny).fill(-1);
  const cells: number[] = [];
  const corner = (c: number) => {
    if (id[c] < 0) {
      id[c] = cells.length;
      cells.push(c);
    }
    return id[c];
  };
  for (let j = 0; j + 1 < ny; j++)
    for (let i = 0; i + 1 < nx; i++) {
      const c = j * nx + i;
      const four = [c, c + 1, c + 1 + nx, c + nx];
      const there = four.filter((q) => !Number.isNaN(top[q]));
      if (there.length === 3) tris.push(...there.map(corner));
      if (there.length < 4) continue;
      // Cut along the diagonal with the smaller step, which follows kerbs and edges.
      const [a, b, p, q] = four.map(corner);
      if (Math.abs(top[four[0]] - top[four[2]]) <= Math.abs(top[four[1]] - top[four[3]]))
        tris.push(a, b, p, a, p, q);
      else tris.push(a, b, q, b, p, q);
    }
  if (!tris.length) throw new RangeError('empty');
  const n = cells.length;

  // The other two corners of every triangle at a corner. Those that come twice have a triangle on both sides of the edge.
  const from = new Uint32Array(n + 1);
  for (const a of tris) from[a + 1] += 2;
  for (let i = 0; i < n; i++) from[i + 1] += from[i];
  const put = from.slice();
  const to = new Uint32Array(from[n]);
  for (let t = 0; t < tris.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = tris[t + k];
      to[put[a]++] = tris[t + ((k + 1) % 3)];
      to[put[a]++] = tris[t + ((k + 2) % 3)];
    }
  const open = Uint8Array.from(cells, (c) => away[c]);
  for (let [i, start, end] = [0, 0, 0]; i < n; i++) {
    const [first, all] = [end, to.slice(start, from[i + 1]).sort()];
    start = from[i + 1];
    all.forEach((o, k) => {
      if (o !== all[k - 1]) to[end++] = o;
      if (o !== all[k - 1] && o !== all[k + 1]) open[i] = 1;
    });
    from[i] = first;
    if (i === n - 1) from[n] = end;
  }
  const net = {
    x: Float64Array.from(cells, (c) => x0 + ((c % nx) + 0.5) * h),
    y: Float64Array.from(cells, (c) => y0 + (Math.floor(c / nx) + 0.5) * h),
    z: Float64Array.from(cells, (c) => top[c]),
    from,
    to,
    open,
    seen: Uint8Array.from(cells, (c) => seen[c]),
  };
  return { cells, id, tris, net };
}

/** What a dip is. With a `share` of 0.5, half as deep and half as large will do. */
function worthOf(
  { grid: { h }, least, around }: Ground,
  { cells, id }: Sheet,
  { at, corners, depth, deepest, seen, has }: Dip,
  share = 1,
): Worth {
  const area = corners * h * h;
  if (area < PIT && deepest * share > DEEP * Math.sqrt(area)) return 'fault';
  if (depth < least[cells[at]] * share) return 'shallow';
  if (depth > WELL) return 'well';
  if (corners < FEW * share || area < SMALL * share) return 'small';
  if (seen < SEEN * share) return depth > HIDDEN ? 'well' : 'fault';
  const next = around(cells[at], corners, (c) => id[c] >= 0 && has(id[c]));
  return depth < next * share ? 'shallow' : 'pond';
}

/** The other look, with 1 for cells under water. */
function wetOn(ground: Ground) {
  const sheet = sheetOver(ground);
  const { z, from, to, open } = sheet.net;
  const out = open.slice();
  for (const i of openDips(sheet.net, (dip) => worthOf(ground, sheet, dip, HALF))) out[i] = 1;
  const level = new Float64Array(z.length).fill(Infinity);
  const queue = new Queue();
  const rise = (i: number, l: number) => queue.push((level[i] = Math.max(z[i], l)), i);
  for (let i = 0; i < z.length; i++) if (out[i]) rise(i, -Infinity);
  while (queue.length) {
    const i = queue.pop();
    for (let k = from[i]; k < from[i + 1]; k++)
      if (level[to[k]] === Infinity) rise(to[k], level[i]);
  }
  const wet = new Uint8Array(ground.top.length);
  sheet.cells.forEach((c, i) => (wet[c] = level[i] > z[i] ? 1 : 0));
  return { grid: ground.grid, wet };
}

/**
 * The surface that water runs over. Water stands in dips that count. A bump at the rim or a gap in a kerb can show with one
 * grid and not with the next, so a dip has to show in the `other` look at the same points as well. That takes a while, and
 * without dips it isn't needed.
 */
export function skinOver(
  ground: Ground,
  origin: Vec,
  other?: () => Ground,
): { input: MeshInput; sinks: Sink[] } {
  const sheet = sheetOver(ground);
  const { cells, tris, net } = sheet;
  const {
    grid: { x0, y0, h, nx },
    along: [cos, sin],
    away,
  } = ground;
  const n = cells.length;
  let look: ReturnType<typeof wetOn> | undefined;
  /** Whether at least half of a dip is under water in the other look. */
  const again = ({ at, corners, has }: Dip) => {
    if (!other) return true;
    const { grid, wet } = (look ??= wetOn(other()));
    const all = [at];
    const met = new Set(all);
    let count = 0;
    for (const i of all) {
      let quarters = 0;
      for (const b of [-0.25, 0.25])
        for (const a of [-0.25, 0.25]) {
          const row = Math.floor((net.y[i] - grid.y0) / h + b);
          quarters += wet[row * grid.nx + Math.floor((net.x[i] - grid.x0) / h + a)];
        }
      if (quarters > 1) count++;
      for (let k = net.from[i]; k < net.from[i + 1]; k++) {
        const o = net.to[k];
        if (met.has(o) || !has(o)) continue;
        met.add(o);
        all.push(o);
      }
    }
    return count >= corners / 2;
  };
  const wells = openDips(net, (dip) => {
    const worth = worthOf(ground, sheet, dip);
    return worth === 'pond' && !again(dip) ? 'shallow' : worth;
  });
  const leaves = new Set(wells);

  // Close to zero, so that single precision is enough.
  const { x: us, y: vs, z: zs } = net;
  const at = [us.map((u, i) => u * cos - vs[i] * sin), us.map((u, i) => u * sin + vs[i] * cos), zs];
  const mid = at.map((l) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (const v of l) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
    return Math.round((lo + hi) / 2);
  });
  const positions = Float32Array.from(
    { length: n * 3 },
    (_, i) => at[i % 3][Math.floor(i / 3)] - mid[i % 3],
  );
  const sinks: Sink[] = [];
  cells.forEach((c, i) => {
    if (!away[c] && !leaves.has(i)) return;
    const [x, y, z] = positions.subarray(i * 3, i * 3 + 3);
    sinks.push({ x, y, r: h / 2, zMin: z - h, zMax: z + h, end: END.ground });
  });
  // Its corners are in the middle of the cells.
  const lattice = {
    cos,
    sin,
    u: x0 + h / 2 - mid[0] * cos - mid[1] * sin,
    v: y0 + h / 2 - mid[1] * cos + mid[0] * sin,
    side: h,
    columns: nx,
  };
  return {
    input: {
      positions,
      indices: Uint32Array.from(tris),
      triPart: new Uint32Array(tris.length / 3),
      parts: [{ guid: '', cls: '', name: 'Scanned surface', type: '', top: lattice }],
      origin: origin.map((v, a) => v + mid[a]) as Vec,
    },
    sinks,
  };
}
