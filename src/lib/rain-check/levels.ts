/**
 * Puts the points of a laser scan into square cells, and finds what lies above what in each of them: a railing, the deck
 * that it stands on, the underside of that deck, and the ground.
 */
import type { SpatialScan } from '../spatial/types.ts';

export type Cloud = Pick<SpatialScan, 'positions' | 'classes' | 'origin'>;

/** Classes that rain doesn't run over: plants, water, wires and masts, and points marked as faults. */
const LEAVE = new Set([3, 4, 5, 7, 9, 13, 14, 15, 16, 18, 19, 22]);
/** The smallest side of a cell, metres. */
const FINEST = 0.1;
/** The cells are so large that this share of them has at least a few points on the highest surface, */
const MOSTLY = 0.75;
const FEW = 3;
/** in this share of the squares with this side, metres. Far from the scanner, there are fewer points than close to it. */
const DENSE = 0.25;
const SQUARE = 2;
/** With this many points, a cell counts in full. */
const FULL = 4;
/** Heights are put in order in steps of this size, metres. */
const STEP = 5e-4;
/** Larger grids take too long. */
const LARGEST = 4e6;
/**
 * A scan can hold a few stray points a kilometre away, such as birds, reflections and faults. All cells would have to be
 * larger because of them. So where a scan is that wide, its smallest pieces don't count, up to this share of its points.
 */
const STRAY = 0.01;
/** Squares of this size or larger ones make up a piece where they have points and lie next to each other, metres. */
const APART = 4;

export interface Grid {
  x0: number;
  y0: number;
  h: number;
  nx: number;
  ny: number;
}

/** How far cells are moved back along the rows and across them, as a share of their width. */
export type Shift = readonly [number, number];

/** The points of a scan, turned so that the rows of cells line up with most edges. */
export interface Points {
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Their numbers, the highest first. */
  down: Uint32Array;
  /** Direction of the rows: cosine and sine of the turn. */
  along: [number, number];
  /** The side that the cells have, metres. */
  h: number;
  /** Points far away from all others, which were left out. */
  strays: number;
}

/** Here, the points are in the order of their cells, and the highest ones of each cell come first. */
export interface Levels extends Omit<Points, 'down'> {
  grid: Grid;
  /** The levels of cell `c` are those with the numbers `of[c]` up to `of[c + 1]`, the highest first. */
  of: Uint32Array;
  /** The highest points of level `m` are those with the numbers `first[m]` up to `last[m]`. */
  first: Uint32Array;
  last: Uint32Array;
  /** Height of each level, metres. */
  height: Float64Array;
  /** Where the points of each level lie in their cell: a weight, their mean place, and the means of its products. */
  spots: Float32Array[];
}

const gridOver = (
  x: Float32Array,
  y: Float32Array,
  h: number,
  margin: number,
  [across, up]: Shift = [0, 0],
): Grid => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < x.length; i++) {
    if (x[i] < x0) x0 = x[i];
    if (x[i] > x1) x1 = x[i];
    if (y[i] < y0) y0 = y[i];
    if (y[i] > y1) y1 = y[i];
  }
  return {
    x0: x0 - (margin + across) * h,
    y0: y0 - (margin + up) * h,
    h,
    nx: Math.floor((x1 - x0) / h + across) + 1 + 2 * margin,
    ny: Math.floor((y1 - y0) / h + up) + 1 + 2 * margin,
  };
};

/** The cell of each point. */
function cellsOf(g: Grid, x: Float32Array, y: Float32Array): Uint32Array {
  const cell = new Uint32Array(x.length);
  for (let i = 0; i < x.length; i++)
    cell[i] = Math.floor((y[i] - g.y0) / g.h) * g.nx + Math.floor((x[i] - g.x0) / g.h);
  return cell;
}

/** The cell of each point, and the highest point of each cell. */
function highest(g: Grid, x: Float32Array, y: Float32Array, z: Float32Array) {
  const cell = cellsOf(g, x, y);
  const top = new Float32Array(g.nx * g.ny).fill(-Infinity);
  for (let i = 0; i < x.length; i++) if (z[i] > top[cell[i]]) top[cell[i]] = z[i];
  return { cell, top };
}

/** Squares so large that there are a few points in most of those that have any, and how many there are in each. */
function squaresOver(x: Float32Array, y: Float32Array) {
  for (let side = APART; ; side *= 2) {
    const g = gridOver(x, y, side, 1);
    if (g.nx * g.ny > LARGEST) continue;
    const cell = cellsOf(g, x, y);
    const points = new Uint32Array(g.nx * g.ny);
    let used = 0;
    for (const c of cell) if (!points[c]++) used++;
    if (x.length >= 8 * used) return { nx: g.nx, cell, points };
  }
}

/** The numbers of the points without stray ones, or null if all of them stay. */
function withoutStrays(x: Float32Array, y: Float32Array): Uint32Array | null {
  const fine = gridOver(x, y, FINEST, 1);
  if (fine.nx * fine.ny <= LARGEST) return null;
  const { nx, cell, points } = squaresOver(x, y);
  const around = [-nx - 1, -nx, -nx + 1, -1, 1, nx - 1, nx, nx + 1];
  const pieces: { squares: number[]; all: number }[] = [];
  const seen = new Uint8Array(points.length);
  for (const c of cell) {
    if (seen[c]) continue;
    seen[c] = 1;
    const squares = [c];
    let all = 0;
    for (const q of squares) {
      all += points[q];
      for (const s of around)
        if (points[q + s] && !seen[q + s]) {
          seen[q + s] = 1;
          squares.push(q + s);
        }
    }
    pieces.push({ squares, all });
  }
  let few = 0;
  for (const { squares, all } of pieces.sort((a, b) => a.all - b.all)) {
    few += all;
    if (few > STRAY * x.length) break;
    for (const q of squares) points[q] = 0;
  }
  const left = Uint32Array.from(cell, (_, i) => i).filter((i) => points[cell[i]]);
  return left.length < x.length ? left : null;
}

/**
 * The side of the cells: the smallest one at which most of them have a few points on their highest surface, where the scan
 * is dense. There may be many more points on what lies below. `most` is about how many cells there may be.
 */
function sizeOf(x: Float32Array, y: Float32Array, z: Float32Array, most: number): number {
  const look = (h: number) => {
    const g = gridOver(x, y, h, 1);
    if (g.nx * g.ny > LARGEST) return { h, share: 0, area: 0 };
    const { cell, top } = highest(g, x, y, z);
    const points = new Uint8Array(top.length);
    const band = 0.1 + 0.5 * h;
    for (let i = 0; i < x.length; i++) {
      const c = cell[i];
      if (points[c] < FEW && z[i] > top[c] - band) points[c]++;
    }
    /** How many cells of each square have points, and how many have enough. */
    const [all, good] = [new Uint32Array(top.length), new Uint32Array(top.length)];
    const per = Math.max(1, SQUARE / h);
    let area = 0;
    points.forEach((n, c) => {
      if (!n) return;
      area += h * h;
      const square = Math.floor(Math.floor(c / g.nx) / per) * g.nx + Math.floor((c % g.nx) / per);
      all[square]++;
      if (n === FEW) good[square]++;
    });
    // Squares at the rim have few cells. They count as much as they hold.
    let dense = 0;
    all.forEach((n, square) => {
      if (good[square] >= MOSTLY * n) dense += n * h * h;
    });
    return { h, share: dense / area, area };
  };
  let best = look(FINEST);
  while (best.share < DENSE && best.h < 1e3) best = look(best.h * 2);
  // Halfway between a side that is too small and one that will do, a few times over.
  for (let low = best.h / 2, round = 0; best.h > FINEST && round < 5; round++) {
    const mid = look((low + best.h) / 2);
    if (mid.share < DENSE) low = mid.h;
    else best = mid;
  }
  return Math.max(best.h, Math.sqrt(best.area / most));
}

/** The direction that most steps run in, such as kerbs and roof edges, so that the cells line up with them. */
function directionOf(x: Float32Array, y: Float32Array, z: Float32Array, h: number): number {
  const g = gridOver(x, y, h, 1);
  const { top } = highest(g, x, y, z);
  let [cos, sin, all] = [0, 0, 0];
  for (let c = g.nx; c < top.length - g.nx; c++) {
    const [dx, dy] = [top[c + 1] - top[c - 1], top[c + g.nx] - top[c - g.nx]];
    const d = Math.hypot(dx, dy);
    if (!(d > 0.04 && d < Infinity)) continue;
    // A quarter turn makes no difference to a square.
    const a = 4 * Math.atan2(dy, dx);
    const w = Math.min(d, 0.3);
    cos += w * Math.cos(a);
    sin += w * Math.sin(a);
    all += w;
  }
  return Math.hypot(cos, sin) > 0.1 * all ? Math.atan2(sin, cos) / 4 : 0;
}

/** Puts numbers in order of their keys, which are below `count`. Those with the same key stay in the order they had. */
function inOrder(keys: Uint32Array, count: number, list?: Uint32Array) {
  const start = new Uint32Array(count + 1);
  for (let i = 0; i < keys.length; i++) start[keys[i] + 1]++;
  for (let k = 0; k < count; k++) start[k + 1] += start[k];
  const put = start.slice();
  const out = new Uint32Array(keys.length);
  for (let q = 0; q < out.length; q++) {
    const i = list ? list[q] : q;
    out[put[keys[i]]++] = i;
  }
  return { out, start };
}

/** `most` is about how many cells there may be. */
export function pointsOf({ positions, classes }: Cloud, most: number): Points {
  let count = 0;
  const kept = new Uint32Array(positions.length / 3);
  for (let i = 0; i < kept.length; i++) if (!classes || !LEAVE.has(classes[i])) kept[count++] = i;
  if (count < 50) throw new RangeError('empty');
  let [px, py, z] = [0, 1, 2].map((a) => {
    const list = new Float32Array(count);
    for (let i = 0; i < count; i++) list[i] = positions[kept[i] * 3 + a];
    return list;
  });
  // Once the furthest ones are gone, smaller squares tell the others apart.
  for (let left = withoutStrays(px, py); left; left = withoutStrays(px, py))
    [px, py, z] = [px, py, z].map((l) => Float32Array.from(left!, (i) => l[i]));
  const h = sizeOf(px, py, z, most);
  const turn = directionOf(px, py, z, h);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  let [floor, roof] = [Infinity, -Infinity];
  for (let i = 0; i < z.length; i++) {
    if (z[i] < floor) floor = z[i];
    if (z[i] > roof) roof = z[i];
  }
  const step = Math.max(STEP, (roof - floor) / 4e6);
  const below = new Uint32Array(z.length);
  for (let i = 0; i < z.length; i++) below[i] = (roof - z[i]) / step;
  return {
    x: px.map((v, i) => v * cos + py[i] * sin),
    y: py.map((v, i) => v * cos - px[i] * sin),
    z,
    down: inOrder(below, Math.floor((roof - floor) / step) + 1).out,
    along: [cos, sin],
    h,
    strays: count - z.length,
  };
}

/** Leaves `margin` cells free around the points. */
export function levelsOf(points: Points, margin: number, shift?: Shift): Levels {
  const { h } = points;
  const grid = gridOver(points.x, points.y, h, margin, shift);
  const { x0, y0, nx, ny } = grid;
  const cells = nx * ny;
  const { out: order, start } = inOrder(cellsOf(grid, points.x, points.y), cells, points.down);
  // Those of one cell next to each other, which makes it much faster to go through them.
  const [x, y, z] = [points.x, points.y, points.z].map((l) => {
    const list = new Float32Array(l.length);
    for (let i = 0; i < list.length; i++) list[i] = l[order[i]];
    return list;
  });

  // ---- A level ends where there is nothing for a while. Its highest points make up its surface.
  const gap = Math.max(0.1, 0.6 * h);
  const band = Math.max(0.12, h);
  const [first, last, height]: number[][] = [[], [], []];
  const spots: number[][] = [[], [], [], [], [], []];
  const of = new Uint32Array(cells + 1);
  for (let c = 0; c < cells; c++) {
    for (let i = start[c]; i < start[c + 1];) {
      let j = i + 1;
      while (j < start[c + 1] && z[j - 1] - z[j] <= gap) j++;
      let k = i + 1;
      while (k < j && z[i] - z[k] <= band) k++;
      let [su, sv, uu, uv, vv] = [0, 0, 0, 0, 0];
      for (let q = i; q < k; q++) {
        const u = (x[q] - x0) / h - (c % nx) - 0.5;
        const v = (y[q] - y0) / h - Math.floor(c / nx) - 0.5;
        su += u;
        sv += v;
        uu += u * u;
        uv += u * v;
        vv += v * v;
      }
      const m = k - i;
      first.push(i);
      last.push(k);
      height.push(z[(i + k) >> 1]);
      [Math.min(m / FULL, 1), su / m, sv / m, uu / m, uv / m, vv / m].forEach((v, a) =>
        spots[a].push(v),
      );
      i = j;
    }
    of[c + 1] = first.length;
  }
  return {
    along: points.along,
    strays: points.strays,
    h,
    x,
    y,
    z,
    grid,
    of,
    first: Uint32Array.from(first),
    last: Uint32Array.from(last),
    height: Float64Array.from(height),
    spots: spots.map((l) => Float32Array.from(l)),
  };
}
