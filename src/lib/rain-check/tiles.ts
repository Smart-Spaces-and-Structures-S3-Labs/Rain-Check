/**
 * Cuts the outer faces into tiles of about the same size. Each tile gets its own amount of rain, and a drop starts from it.
 *
 * - Large faces: tiles are whole rectangles whose columns run straight down the slope, the way the water goes.
 * - Small or narrow faces (curves, railings): neighbours that face the same way are put together.
 * - The top of a scan: one tile for each of its squares, or for a block of them.
 */
import type { Lattice } from './types.ts';
import type { World } from './world.ts';

/** A flat face with its own grid. */
interface Plane {
  part: number;
  /** 1, or -1 for the back of a sheet without thickness. */
  side: number;
  tris: number[];
  n: [number, number, number];
  /** Level direction in the plane, and the way down. */
  u: [number, number, number];
  v: [number, number, number];
  u0: number;
  v0: number;
  /** Cells each way, and their size. */
  nu: number;
  nv: number;
  du: number;
  dv: number;
  /** Tile of each cell that has one. */
  made: Map<number, number>;
}

export interface Tiles {
  /** Tiles that rain can get to. */
  count: number;
  /** All tiles. The ones from `count` on are out of the rain, but water may run over them. */
  all: number;
  /** Side of a tile, metres. */
  size: number;
  /** A point on each tile, where its drop starts. */
  point: Float32Array;
  /** The triangle under that point, and 1 when the tile is on its back. */
  tri: Uint32Array;
  back: Uint8Array;
  /** Places spread over each tile, `LOOKS` of them, where its rain is judged: a layer or a wall may stand on a part of it. */
  look: Float32Array;
  /** The triangle under each of them, times 2, plus 1 on its back. */
  lookOn: Uint32Array;
  /** Area and part, for all tiles. */
  area: Float32Array;
  part: Uint32Array;
  /** Area times normal: water that falls on a tile is this vector against the direction of the rain. */
  vector: Float32Array;
  /** Next tile straight down the same face, or -1. */
  below: Int32Array;
  /** The tile next to it at the same height, on one side, or -1. For all tiles. */
  beside: Int32Array;
  /** Triangles to draw: nine numbers each, and the tile each one belongs to. */
  mesh: Float32Array;
  meshTile: Uint32Array;
  /** All tiles between two points on the same face, with the length of the way over each. Not for other threads. */
  between: (
    tri: number,
    side: number,
    a: readonly number[],
    b: readonly number[],
    each: (tile: number, length: number) => void,
  ) => void;
}

class Floats {
  data = new Float32Array(1 << 16);
  length = 0;
  reserve(extra: number) {
    if (this.length + extra <= this.data.length) return;
    const next = new Float32Array(Math.max(this.data.length * 2, this.length + extra));
    next.set(this.data);
    this.data = next;
  }
}

const unit = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};

const EDGES = [
  [0, 3],
  [3, 6],
  [6, 0],
] as const;

/** Slope below which a face counts as level: its tiles then follow its longest edge. */
const LEVEL = 5e-4;
/** The two sides of a sheet are drawn this far apart, so that each shows its own colour, metres. */
const THICK = 1.5e-3;

/** Places on each tile where its rain is judged. */
export const LOOKS = 4;
/**
 * Where they are in a cell, as shares of its two sides. No two are level with each other or in one column, so that a
 * strip that runs along the cells counts by its width. Four cells next to each other have four different sets.
 */
const SPREAD = [1, 5, 3, 7].map((set) =>
  [1, 3, 0, 2].map((across, k) => [(8 * k + set) / 32, (8 * across + set) / 32]),
);

/** The smallest and the largest side of a tile, metres. */
const FINEST = 0.1;
const COARSEST = 1.5;

/** Roughly how many tiles to make, or how large to make them: then the same faces are cut in the same way again. */
export type Cut = { tiles: number } | { size: number };

/** Cuts all faces that `lit` says yes to. */
export function cut(
  world: World,
  lit: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => boolean,
  litPart: Uint8Array,
  how: Cut,
): Tiles {
  const { corners, normal, part, parts, closed, link, count } = world;
  const areas = new Float32Array(count);
  let total = 0;
  for (let t = 0; t < count; t++) {
    if (!litPart[part[t]]) continue;
    const i = t * 9;
    const ux = corners[i + 3] - corners[i];
    const uy = corners[i + 4] - corners[i + 1];
    const uz = corners[i + 5] - corners[i + 2];
    const vx = corners[i + 6] - corners[i];
    const vy = corners[i + 7] - corners[i + 1];
    const vz = corners[i + 8] - corners[i + 2];
    const l = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    areas[t] = l;
    const x = (corners[i] + corners[i + 3] + corners[i + 6]) / 3;
    const y = (corners[i + 1] + corners[i + 4] + corners[i + 7]) / 3;
    const z = (corners[i + 2] + corners[i + 5] + corners[i + 8]) / 3;
    const [nx, ny, nz] = normal.subarray(t * 3, t * 3 + 3);
    if (lit(x, y, z, nx, ny, nz)) total += l;
    if (!closed[t] && lit(x, y, z, -nx, -ny, -nz)) total += l;
  }
  if ('size' in how) return cutAt(how.size);
  const wanted = how.tiles;
  let size = Math.min(COARSEST, Math.max(FINEST, Math.sqrt(total / wanted)));
  for (let round = 0; ; round++) {
    const tiles = cutAt(size);
    // The area of the lit faces is only a guess, so the size is checked against the number of tiles.
    if (round < 4 && size < COARSEST && tiles.count > wanted * 1.35)
      size = Math.min(COARSEST, size * Math.min(2, Math.sqrt(tiles.count / wanted) * 1.02));
    else if (round < 1 && size > FINEST && tiles.count < wanted * 0.5)
      size = Math.max(FINEST, size * Math.max(0.5, Math.sqrt(tiles.count / wanted)));
    else return tiles;
  }

  function cutAt(size: number): Tiles {
    const planes: Plane[] = [];
    const keys = new Map<string, Plane>();
    /** Plane of each triangle, for its front and its back. */
    const planeOf = new Int32Array(count * 2).fill(-1);
    const small: number[] = [];
    for (let t = 0; t < count; t++) {
      if (!areas[t]) continue;
      if (parts[part[t]].top) {
        small.push(t);
        continue;
      }
      const i = t * 9;
      let long = 0;
      for (const [a, b] of EDGES)
        long = Math.max(
          long,
          Math.hypot(
            corners[i + a] - corners[i + b],
            corners[i + a + 1] - corners[i + b + 1],
            corners[i + a + 2] - corners[i + b + 2],
          ),
        );
      if (long < size * 1.2) {
        small.push(t);
        continue;
      }
      const d =
        normal[t * 3] * corners[i] +
        normal[t * 3 + 1] * corners[i + 1] +
        normal[t * 3 + 2] * corners[i + 2];
      const key = `${part[t]}|${Math.round(normal[t * 3] * 500)}|${Math.round(normal[t * 3 + 1] * 500)}|${Math.round(normal[t * 3 + 2] * 500)}|${Math.round(d * 100)}`;
      for (const side of closed[t] ? [1] : [1, -1]) {
        const k = key + side;
        let p = keys.get(k);
        if (!p) {
          const n = [0, 1, 2].map((a) => normal[t * 3 + a] * side) as [number, number, number];
          p = {
            part: part[t],
            side,
            tris: [],
            n,
            u: [1, 0, 0],
            v: [0, 1, 0],
            u0: 0,
            v0: 0,
            nu: 1,
            nv: 1,
            du: 1,
            dv: 1,
            made: new Map(),
          };
          keys.set(k, p);
          planes.push(p);
        }
        p.tris.push(t);
      }
    }
    planes.forEach((p, k) => {
      for (const t of p.tris) planeOf[t * 2 + (p.side < 0 ? 1 : 0)] = k;
    });

    for (const p of planes) {
      const { n } = p;
      const slope = Math.hypot(n[0], n[1]);
      if (slope > LEVEL) p.u = unit(-n[1], n[0], 0);
      else {
        let long = 0;
        for (const t of p.tris) {
          const i = t * 9;
          EDGES.forEach(([a, b], k) => {
            const o = link[t * 3 + k];
            // A cut through the middle of a face isn't one of its edges.
            if (o >= 0 && Math.abs(normal[o * 3 + 2]) > 1 - 1e-6) return;
            const e = [0, 1, 2].map((c) => corners[i + b + c] - corners[i + a + c]);
            const l = Math.hypot(e[0], e[1], e[2]);
            if (l > long) {
              long = l;
              p.u = unit(e[0], e[1], 0);
            }
          });
        }
      }
      // n x u points up the slope, so turn it round.
      p.v = [
        -(n[1] * p.u[2] - n[2] * p.u[1]),
        -(n[2] * p.u[0] - n[0] * p.u[2]),
        -(n[0] * p.u[1] - n[1] * p.u[0]),
      ];
      if (p.v[2] > 0) p.v = p.v.map((v) => -v) as [number, number, number];
      let u1 = -Infinity;
      let v1 = -Infinity;
      p.u0 = p.v0 = Infinity;
      for (const t of p.tris)
        for (let k = 0; k < 9; k += 3) {
          const i = t * 9 + k;
          const u = corners[i] * p.u[0] + corners[i + 1] * p.u[1] + corners[i + 2] * p.u[2];
          const v = corners[i] * p.v[0] + corners[i + 1] * p.v[1] + corners[i + 2] * p.v[2];
          if (u < p.u0) p.u0 = u;
          if (u > u1) u1 = u;
          if (v < p.v0) p.v0 = v;
          if (v > v1) v1 = v;
        }
      p.nu = Math.max(1, Math.round((u1 - p.u0) / size));
      p.nv = Math.max(1, Math.round((v1 - p.v0) / size));
      p.du = (u1 - p.u0) / p.nu || 1;
      p.dv = (v1 - p.v0) / p.nv || 1;
    }

    const mesh = new Floats();
    let meshTile = new Int32Array(1 << 14);
    let drawn = 0;
    const point: number[] = [];
    const tri: number[] = [];
    const back: number[] = [];
    const area: number[] = [];
    const vector: number[] = [];
    const tilePart: number[] = [];
    /** Size of the piece that gave a tile its point. Infinity once it has the middle of its cell. */
    const lead: number[] = [];
    const look: number[] = [];
    /** -1 for places that aren't known yet. */
    const lookOn: number[] = [];
    /** Pieces of strips that have been put together: the tile, the area, a place on it, and what that is on. */
    const pieces: number[] = [];
    const newTile = (p: number) => {
      point.push(0, 0, 0);
      tri.push(0);
      back.push(0);
      area.push(0);
      vector.push(0, 0, 0);
      tilePart.push(p);
      lead.push(0);
      for (let s = 0; s < LOOKS; s++) {
        look.push(0, 0, 0);
        lookOn.push(-1);
      }
      return area.length - 1;
    };
    // Tiles out of the rain get numbers below -1 until all others are known.
    const darkArea: number[] = [];
    const darkPart: number[] = [];
    const newDark = (p: number, a: number) => {
      darkArea.push(a);
      darkPart.push(p);
      return -1 - darkArea.length;
    };
    const draw = (tile: number, p: ArrayLike<number>, a: number, b: number, c: number) => {
      mesh.reserve(9);
      for (const k of [a, b, c]) {
        mesh.data[mesh.length++] = p[k];
        mesh.data[mesh.length++] = p[k + 1];
        mesh.data[mesh.length++] = p[k + 2];
      }
      if (drawn === meshTile.length) {
        const next = new Int32Array(drawn * 2);
        next.set(meshTile);
        meshTile = next;
      }
      meshTile[drawn++] = tile;
    };
    const grow = (tile: number, a: number, n: ArrayLike<number>, o: number, side: number) => {
      area[tile] += a;
      for (let k = 0; k < 3; k++) vector[tile * 3 + k] += a * n[o + k] * side;
    };

    // Narrow and small faces share tiles: one per part, cell of space and rough direction.
    const groups = new Map<string, number>();
    const bin = (v: number) => (v > 0.38 ? 2 : v < -0.38 ? 0 : 1);
    const shared = (key: string, p: number) => {
      let tile = groups.get(key);
      if (tile === undefined) groups.set(key, (tile = newTile(p)));
      return tile;
    };
    const group = (
      p: number,
      x: number,
      y: number,
      z: number,
      nx: number,
      ny: number,
      nz: number,
    ) =>
      shared(
        `${p}|${Math.floor(x / size)}|${Math.floor(y / size)}|${Math.floor(z / size)}|${bin(nx) * 9 + bin(ny) * 3 + bin(nz)}`,
        p,
      );
    /** The block of squares that a point on the top of a scan is in: along the rows, and across them. */
    const blockAt = ({ cos, sin, u, v, side }: Lattice, x: number, y: number) => {
      const many = Math.max(1, Math.round(size / side));
      return [x * cos + y * sin - u, y * cos - x * sin - v].map((at) =>
        Math.floor(Math.floor(at / side) / many),
      );
    };
    /** Its steep sides, such as walls, have tiles of their own. */
    const blockKey = (p: number, i: number, j: number, [nx, ny, nz] = [0, 0, 1]) =>
      `${p}|${i}|${j}|${nz > 0.7 ? '' : `${bin(nx)}${bin(ny)}`}`;

    // Polygon clipping in the plane: uv pairs, at most 3 + 4 corners.
    let poly = new Float64Array(24);
    let next = new Float64Array(24);
    const clip = (n: number, axis: number, at: number, sign: number) => {
      let m = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = (poly[i * 2 + axis] - at) * sign;
        const b = (poly[j * 2 + axis] - at) * sign;
        if (a >= 0) {
          next[m * 2] = poly[i * 2];
          next[m * 2 + 1] = poly[i * 2 + 1];
          m++;
        }
        if (a >= 0 !== b >= 0) {
          const f = a / (a - b);
          next[m * 2] = poly[i * 2] + (poly[j * 2] - poly[i * 2]) * f;
          next[m * 2 + 1] = poly[i * 2 + 1] + (poly[j * 2 + 1] - poly[i * 2 + 1]) * f;
          m++;
        }
      }
      const s = poly;
      poly = next;
      next = s;
      return m;
    };
    const world3 = new Float32Array(27);

    for (const p of planes) {
      const { nu, nv, du, dv, n, made } = p;
      // Strips much narrower than a tile are put together with the strips next to them.
      const strip = Math.min(nu * du, nv * dv) < size * 0.45;
      for (const t of p.tris) {
        const lift = closed[t] ? 0 : THICK;
        // Faces that count as one plane can be some millimetres off, so every point is put on its own triangle.
        const own = [0, 1, 2].map((a) => normal[t * 3 + a]);
        const level = own.reduce((sum, v, a) => sum + v * corners[t * 9 + a], 0);
        const same = own.reduce((sum, v, a) => sum + v * n[a], 0);
        const uv: number[] = [];
        for (let k = 0; k < 9; k += 3) {
          const i = t * 9 + k;
          uv.push(
            corners[i] * p.u[0] + corners[i + 1] * p.u[1] + corners[i + 2] * p.u[2] - p.u0,
            corners[i] * p.v[0] + corners[i + 1] * p.v[1] + corners[i + 2] * p.v[2] - p.v0,
          );
        }
        const lo = (a: number) => Math.min(uv[a], uv[2 + a], uv[4 + a]);
        const hi = (a: number) => Math.max(uv[a], uv[2 + a], uv[4 + a]);
        const j0 = Math.max(0, Math.floor(lo(1) / dv - 1e-6));
        const j1 = Math.min(nv - 1, Math.floor(hi(1) / dv - 1e-6));
        const i0 = Math.max(0, Math.floor(lo(0) / du - 1e-6));
        const i1 = Math.min(nu - 1, Math.floor(hi(0) / du - 1e-6));
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            for (let k = 0; k < 6; k++) poly[k] = uv[k];
            let m = 3;
            if (j > j0) m = clip(m, 1, j * dv, 1);
            if (m && j < j1) m = clip(m, 1, (j + 1) * dv, -1);
            if (m && i > i0) m = clip(m, 0, i * du, 1);
            if (m && i < i1) m = clip(m, 0, (i + 1) * du, -1);
            if (m < 3) continue;
            let a2 = 0;
            let cu = 0;
            let cv = 0;
            for (let k = 0; k < m; k++) {
              const q = (k + 1) % m;
              const w = poly[k * 2] * poly[q * 2 + 1] - poly[q * 2] * poly[k * 2 + 1];
              a2 += w;
              cu += (poly[k * 2] + poly[q * 2]) * w;
              cv += (poly[k * 2 + 1] + poly[q * 2 + 1]) * w;
            }
            if (Math.abs(a2) < 1e-9) continue;
            cu /= 3 * a2;
            cv /= 3 * a2;
            // The middle of the cell, a touch off centre so that ways don't run exactly along edges of the model.
            const mu = (i + 0.5137) * du;
            const mv = (j + 0.5071) * dv;
            const turn = Math.sign(a2);
            const covers = (u: number, v: number) => {
              for (let k = 0; k < m; k++) {
                const q = (k + 1) % m;
                const w =
                  (poly[q * 2] - poly[k * 2]) * (v - poly[k * 2 + 1]) -
                  (poly[q * 2 + 1] - poly[k * 2 + 1]) * (u - poly[k * 2]);
                if (w * turn < 0) return false;
              }
              return true;
            };
            const inside = !strip && covers(mu, mv);
            const at = (u: number, v: number, o: number) => {
              let up = level;
              for (let a = 0; a < 3; a++) {
                world3[o + a] = (u + p.u0) * p.u[a] + (v + p.v0) * p.v[a];
                up -= own[a] * world3[o + a];
              }
              for (let a = 0; a < 3; a++) world3[o + a] += (up / same) * n[a];
            };
            const show = (tile: number) => {
              for (let k = 0; k < m; k++) {
                at(poly[k * 2], poly[k * 2 + 1], k * 3);
                for (let a = 0; a < 3; a++) world3[k * 3 + a] += n[a] * lift;
              }
              for (let k = 1; k + 1 < m; k++) draw(tile, world3, 0, k * 3, k * 3 + 3);
            };
            at(cu, cv, 24);
            const piece = Math.abs(a2) / 2;
            const cell = j * nu + i;
            let tile = made.get(cell);
            if (!lit(world3[24], world3[25], world3[26], n[0], n[1], n[2])) {
              // A cell can be cut into several pieces. If one of them gets rain, it all counts as one tile.
              if (tile === undefined) made.set(cell, (tile = newDark(p.part, 0)));
              if (tile < 0) darkArea[-2 - tile] += piece;
              show(tile);
              continue;
            }
            if (tile === undefined || tile < 0) {
              tile = strip
                ? group(p.part, world3[24], world3[25], world3[26], n[0], n[1], n[2])
                : newTile(p.part);
              made.set(cell, tile);
            }
            // Two pieces over the same middle are layers of one part. Only the outer one gets the rain.
            const layer = inside && lead[tile] === Infinity;
            if (!layer) grow(tile, piece, n, 0, 1);
            /** Whether the last place lies further out than one of a list. */
            const further = (list: number[], o: number) =>
              n.reduce((sum, v, a) => sum + v * (world3[24 + a] - list[o * 3 + a]), 0) > 0;
            const on = t * 2 + (p.side < 0 ? 1 : 0);
            const places = SPREAD[(i + j) % 4]
              .map(([u, v], s) => [(i + u) * du, (j + v) * dv, tile * LOOKS + s])
              .filter(([u, v]) => covers(u, v));
            if (strip) {
              if (!places.length) places.push([cu, cv, 0]);
              for (const [u, v] of places) {
                at(u, v, 24);
                pieces.push(tile, piece / places.length, ...world3.subarray(24), on);
              }
              at(cu, cv, 24);
            } else {
              for (const [u, v, o] of places) {
                at(u, v, 24);
                if (lookOn[o] >= 0 && !further(look, o)) continue;
                for (let a = 0; a < 3; a++) look[o * 3 + a] = world3[24 + a];
                lookOn[o] = on;
              }
              at(inside ? mu : cu, inside ? mv : cv, 24);
            }
            if (layer ? further(point, tile) : inside || piece > lead[tile]) {
              lead[tile] = inside ? Infinity : piece;
              for (let a = 0; a < 3; a++) point[tile * 3 + a] = world3[24 + a];
              tri[tile] = t;
              back[tile] = p.side < 0 ? 1 : 0;
            }
            show(tile);
          }
        }
      }
    }

    /** Tile of each small triangle, front and back. */
    const own = new Int32Array(count * 2).fill(-1);
    for (const t of small) {
      const i = t * 9;
      const x = (corners[i] + corners[i + 3] + corners[i + 6]) / 3;
      const y = (corners[i + 1] + corners[i + 4] + corners[i + 7]) / 3;
      const z = (corners[i + 2] + corners[i + 5] + corners[i + 8]) / 3;
      for (const side of closed[t] ? [1] : [1, -1]) {
        const nx = normal[t * 3] * side;
        const ny = normal[t * 3 + 1] * side;
        const nz = normal[t * 3 + 2] * side;
        for (let k = 0; k < 9; k++)
          world3[k] = corners[i + k] + normal[t * 3 + (k % 3)] * side * (closed[t] ? 0 : THICK);
        if (!lit(x, y, z, nx, ny, nz)) {
          const tile = newDark(part[t], areas[t]);
          own[t * 2 + (side < 0 ? 1 : 0)] = tile;
          draw(tile, world3, 0, 3, 6);
          continue;
        }
        const { top } = parts[part[t]];
        const [a, b] = top ? blockAt(top, x, y) : [0, 0];
        const tile = top
          ? shared(blockKey(part[t], a, b, [nx, ny, nz]), part[t])
          : group(part[t], x, y, z, nx, ny, nz);
        own[t * 2 + (side < 0 ? 1 : 0)] = tile;
        grow(tile, areas[t], normal, t * 3, side);
        if (areas[t] > lead[tile]) {
          lead[tile] = areas[t];
          point[tile * 3] = x;
          point[tile * 3 + 1] = y;
          point[tile * 3 + 2] = z;
          tri[tile] = t;
          back[tile] = side < 0 ? 1 : 0;
        }
        draw(tile, world3, 0, 3, 6);
      }
    }

    const n = area.length;
    // Tiles that were put together: their places are spread evenly over the area of all their pieces.
    const passed = new Float64Array(n);
    const spread = (tile: number, a: number, at: ArrayLike<number>, o: number, on: number) => {
      const share = area[tile] / LOOKS;
      for (let s = Math.ceil(passed[tile] / share - 0.5); s < LOOKS; s++) {
        if ((s + 0.5) * share >= passed[tile] + a) break;
        const k = tile * LOOKS + s;
        for (let c = 0; c < 3; c++) look[k * 3 + c] = at[o + c];
        lookOn[k] = on;
      }
      passed[tile] += a;
    };
    for (let i = 0; i < pieces.length; i += 6)
      spread(pieces[i], pieces[i + 1], pieces, i + 2, pieces[i + 5]);
    for (const t of small)
      for (const back of [0, 1]) {
        const tile = own[t * 2 + back];
        if (tile < 0) continue;
        const mid = [0, 1, 2].map(
          (a) => (corners[t * 9 + a] + corners[t * 9 + 3 + a] + corners[t * 9 + 6 + a]) / 3,
        );
        spread(tile, areas[t], mid, 0, t * 2 + back);
      }
    // Where the face doesn't fill its cell, the other places count more than once.
    for (let i = 0; i < n; i++) {
      const known = [0, 1, 2, 3].map((s) => i * LOOKS + s).filter((k) => lookOn[k] >= 0);
      for (let s = 0; s < LOOKS; s++) {
        const k = i * LOOKS + s;
        if (lookOn[k] >= 0) continue;
        const o = known[s % known.length];
        for (let a = 0; a < 3; a++)
          look[k * 3 + a] = o === undefined ? point[i * 3 + a] : look[o * 3 + a];
        lookOn[k] = o === undefined ? tri[i] * 2 + back[i] : lookOn[o];
      }
    }
    const below = new Int32Array(n).fill(-1);
    for (const p of planes) {
      if (Math.hypot(p.n[0], p.n[1]) <= LEVEL) continue;
      for (const [cell, tile] of p.made) {
        const o = p.made.get(cell + p.nu);
        if (o !== undefined && o !== tile && lead[tile] === Infinity && lead[o] === Infinity)
          below[tile] = o;
      }
    }
    const cellAt = (p: Plane, x: number, y: number, z: number): [number, number] => [
      (x * p.u[0] + y * p.u[1] + z * p.u[2] - p.u0) / p.du,
      (x * p.v[0] + y * p.v[1] + z * p.v[2] - p.v0) / p.dv,
    ];
    const tileIn = (p: Plane, u: number, v: number) => {
      const i = Math.min(p.nu - 1, Math.max(0, Math.floor(u)));
      const j = Math.min(p.nv - 1, Math.max(0, Math.floor(v)));
      return p.made.get(j * p.nu + i) ?? -1;
    };
    // Now that all tiles in the rain are known, the others get the numbers after them.
    const final = (tile: number) => (tile < -1 ? n - 2 - tile : tile);
    for (const p of planes) for (const [cell, tile] of p.made) p.made.set(cell, final(tile));
    const beside = new Int32Array(n + darkArea.length).fill(-1);
    for (const p of planes)
      for (const [cell, tile] of p.made) {
        const o = (cell + 1) % p.nu ? p.made.get(cell + 1) : undefined;
        if (o !== undefined && o !== tile) beside[tile] = o;
      }
    for (let i = 0; i < n; i++) {
      const { top } = parts[tilePart[i]];
      const [vx, vy, vz] = vector.slice(i * 3, i * 3 + 3);
      if (!top || vz < 0.7 * Math.hypot(vx, vy, vz)) continue;
      const [x, y, z] = point.slice(i * 3, i * 3 + 3);
      const [a, b] = blockAt(top, x, y);
      // Across the way down, but not up a kerb.
      const along = Math.abs(vx * top.cos + vy * top.sin);
      const across = Math.abs(vy * top.cos - vx * top.sin);
      const o = groups.get(
        along > across ? blockKey(tilePart[i], a, b + 1) : blockKey(tilePart[i], a + 1, b),
      );
      if (o !== undefined && Math.abs(point[o * 3 + 2] - z) < 0.3 * size) beside[i] = o;
    }
    return {
      count: n,
      all: n + darkArea.length,
      size,
      point: Float32Array.from(point),
      tri: Uint32Array.from(tri),
      back: Uint8Array.from(back),
      look: Float32Array.from(look),
      lookOn: Uint32Array.from(lookOn),
      area: Float32Array.from([...area, ...darkArea]),
      part: Uint32Array.from([...tilePart, ...darkPart]),
      vector: Float32Array.from(vector),
      below,
      beside,
      mesh: mesh.data.slice(0, mesh.length),
      meshTile: Uint32Array.from(meshTile.subarray(0, drawn), final),
      between: (t, side, a, b, each) => {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const k = planeOf[t * 2 + (side < 0 ? 1 : 0)];
        if (k < 0) {
          const o = final(own[t * 2 + (side < 0 ? 1 : 0)]);
          if (o >= 0 && l) each(o, l);
          return;
        }
        const p = planes[k];
        const [ua, va] = cellAt(p, a[0], a[1], a[2]);
        const [ub, vb] = cellAt(p, b[0], b[1], b[2]);
        // From one grid line to the next.
        const cuts = [0, 1];
        for (const [from, to] of [
          [ua, ub],
          [va, vb],
        ]) {
          if (Math.abs(to - from) < 1e-9) continue;
          const [lo, hi] = from < to ? [from, to] : [to, from];
          for (let g = Math.ceil(lo); g <= hi; g++) cuts.push((g - from) / (to - from));
        }
        cuts.sort((x, y) => x - y);
        for (let c = 1; c < cuts.length; c++) {
          const part = cuts[c] - cuts[c - 1];
          if (part < 1e-9) continue;
          const m = (cuts[c] + cuts[c - 1]) / 2;
          const tile = tileIn(p, ua + (ub - ua) * m, va + (vb - va) * m);
          if (tile >= 0) each(tile, part * l);
        }
      },
    };
  }
}
