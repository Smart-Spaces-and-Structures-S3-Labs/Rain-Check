/** What the rain can reach: first roughly, to know which faces are outside, then for every tile and every ray. */
import { caster, gatherer, type Bvh } from './bvh.ts';
import { RAYS, rayOf, SIDES, TILTS } from './rain.ts';
import { LOOKS, type Tiles } from './tiles.ts';
import type { World } from './world.ts';

/** Which way a face mostly looks, as one of six. */
const facing = (x: number, y: number, z: number) => {
  const [a, b, c] = [Math.abs(x), Math.abs(y), Math.abs(z)];
  if (c >= a && c >= b) return z > 0 ? 0 : 1;
  return a >= b ? (x > 0 ? 2 : 3) : y > 0 ? 4 : 5;
};

export interface Outside {
  /** Says whether rain gets to about this place on a face that looks this way. */
  lit: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => boolean;
  /** 1 for parts that rain gets to anywhere. */
  parts: Uint8Array;
}

/** Sends a coarse grid of rays from several rain directions, and notes where they land. */
export function outside(world: World, bvh: Bvh, perSide = 9000): Outside {
  const { corners, normal, part, parts, closed, count } = world;
  const cast = caster(bvh);
  const all = gatherer(bvh);
  const found = new Uint8Array(parts.length);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t++) {
    if (parts[part[t]].role === 'ground') continue;
    for (let k = 0; k < 9; k++) {
      const v = corners[t * 9 + k];
      const a = k % 3;
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  const size = min.map((v, a) => max[a] - v);
  const far = Math.hypot(size[0], size[1], size[2]) + 10;
  const plan = Math.sqrt(Math.max(1, size[0] * size[1]) / perSide);
  const cell = Math.max(0.75, plan * 1.6);
  const marks = new Set<number>();
  const key = (x: number, y: number, z: number, f: number) =>
    (((Math.floor(x / cell) + 4096) * 8192 + Math.floor(y / cell) + 4096) * 8192 +
      Math.floor(z / cell) +
      4096) *
      8 +
    f;
  const rays = [RAYS - 1];
  for (let s = 0; s < SIDES; s++) for (const t of [1, 3, 5]) rays.push(s * TILTS.length + t);
  for (const k of rays) {
    const [rx, ry, rz] = rayOf(k);
    const l = Math.hypot(rx, ry, rz);
    const d = [rx / l, ry / l, rz / l];
    // Two directions across the rain, one of them level.
    const flat = Math.hypot(rx, ry);
    const e = flat ? [-ry / flat, rx / flat, 0] : [1, 0, 0];
    const g = [d[1] * e[2] - d[2] * e[1], d[2] * e[0] - d[0] * e[2], d[0] * e[1] - d[1] * e[0]];
    const half = (v: number[]) => size.reduce((sum, w, a) => sum + (Math.abs(v[a]) * w) / 2, 0);
    const [hu, hv] = [half(e), half(g)];
    const step = Math.max(0.05, Math.sqrt((4 * hu * hv) / perSide));
    const mid = min.map((v, a) => v + size[a] / 2);
    for (let u = -hu + step * 0.37; u < hu; u += step)
      for (let v = -hv + step * 0.41; v < hv; v += step) {
        const o = [0, 1, 2].map((a) => mid[a] + e[a] * u + g[a] * v - d[a] * far);
        const h = cast(o[0], o[1], o[2], d[0], d[1], d[2], far * 2);
        if (h.tri < 0 || (closed[h.tri] && h.back)) continue;
        const p = part[h.tri];
        if (parts[p].role === 'ground') continue;
        const s = h.back ? -1 : 1;
        const n = h.tri * 3;
        const at = o.map((v, a) => v + d[a] * h.t);
        const mark = key(
          at[0],
          at[1],
          at[2],
          facing(normal[n] * s, normal[n + 1] * s, normal[n + 2] * s),
        );
        if (found[p] && marks.has(mark)) continue;
        found[p] = 1;
        marks.add(mark);
        // Another part can have a face in the same place, such as when a file holds an element twice.
        const [x, y, z] = at.map((v, a) => v - d[a] * SAME);
        all(x, y, z, d[0], d[1], d[2], SAME * 2, (t) => {
          if (parts[part[t]].role !== 'ground') found[part[t]] = 1;
        });
      }
  }
  // One cell more all round, for what fell between the rays.
  const wide = new Set<number>();
  for (const m of marks)
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++) wide.add(m + ((a * 8192 + b) * 8192 + c) * 8);
  return {
    lit: (x, y, z, nx, ny, nz) => wide.has(key(x, y, z, facing(nx, ny, nz))),
    parts: found,
  };
}

/** The ray for rain without wind. Every place of a tile looks for it, so it has a bit for each of them. */
const DOWN = RAYS - 1;
/** The share of a tile that a ray of rain reaches, going by the numbers that `sky` returns. */
export const shareOf = (sky: Uint32Array, tile: number, ray: number): number => {
  const bits = sky[tile * 2 + (ray >> 5)] >>> (ray & 31);
  if (ray < DOWN) return bits & 1;
  return ((bits & 1) + ((bits >> 1) & 1) + ((bits >> 2) & 1) + ((bits >> 3) & 1)) / LOOKS;
};
/** The share of a tile that rain gets to when there is no wind. */
export const fromAbove = (sky: Uint32Array, tile: number) => shareOf(sky, tile, DOWN);

/** How far off a face its view of the sky starts, metres. */
const LIFT = 2e-3;
/** Faces of two parts that are no further apart than this lie at the same height, metres. */
const SAME = 2e-4;

/**
 * For tiles `from` up to `to`: which rays of rain reach them, as 64 bits in two numbers. The places of a tile take turns,
 * so a storm, which is made up of many rays, finds out how much of the tile lies in the open. Where two faces lie on top
 * of each other, only one gets the rain.
 *
 * Also moves the start of a tile whose middle is covered to a place that isn't, or its water would start under the cover.
 */
export function sky(
  world: Pick<World, 'normal' | 'part' | 'closed'>,
  bvh: Bvh,
  tiles: Pick<Tiles, 'point' | 'tri' | 'back' | 'look' | 'lookOn'>,
  from: number,
  to: number,
): Uint32Array {
  const { normal, part, closed } = world;
  const cast = caster(bvh);
  const all = gatherer(bvh);
  const out = new Uint32Array((to - from) * 2);
  const rays = Array.from({ length: RAYS }, (_, k) => {
    const r = rayOf(k);
    const l = Math.hypot(...r);
    return r.map((v) => -v / l);
  });
  /** Where a view of the sky starts, and the way the face looks there. */
  const eye = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0 };
  /** Goes to a place on a face. False if something lies on it there, or if a face at the same height gets the rain. */
  const goTo = (at: Float32Array, o: number, t: number, back: number): boolean => {
    const s = back ? -1 : 1;
    const [nx, ny, nz] = [normal[t * 3] * s, normal[t * 3 + 1] * s, normal[t * 3 + 2] * s];
    const off = (by: number) =>
      [at[o] + nx * by, at[o + 1] + ny * by, at[o + 2] + nz * by] as const;
    const [x, y, z] = off(LIFT);
    Object.assign(eye, { x, y, z, nx, ny, nz });
    let free = true;
    // From above the eye back to the face, or it would look over thin things such as paint on a road.
    all(...off(2 * LIFT), -nx, -ny, -nz, 2 * LIFT + SAME, (b, far, behind) => {
      if (closed[b] && behind) return;
      const same = normal[b * 3] * nx + normal[b * 3 + 1] * ny + normal[b * 3 + 2] * nz;
      const over = 2 * LIFT - far;
      if (Math.abs(same) > 0.999 && (over > SAME || part[b] < part[t])) free = false;
    });
    return free;
  };
  const sees = (k: number) => {
    const [dx, dy, dz] = rays[k];
    return (
      dx * eye.nx + dy * eye.ny + dz * eye.nz > 1e-3 &&
      cast(eye.x, eye.y, eye.z, dx, dy, dz, 1e4).tri < 0
    );
  };
  for (let i = from; i < to; i++) {
    const o = (i - from) * 2;
    /** One ray that gets here, and the place that saw it. */
    let [ray, seen] = [-1, -1];
    for (let s = 0; s < LOOKS; s++) {
      const p = i * LOOKS + s;
      if (!goTo(tiles.look, p * 3, tiles.lookOn[p] >> 1, tiles.lookOn[p] & 1)) continue;
      for (let k = s; k < DOWN; k += LOOKS)
        if (sees(k)) {
          out[o + (k >> 5)] |= 1 << (k & 31);
          [ray, seen] = [k, p];
        }
      if (sees(DOWN)) {
        out[o + (DOWN >> 5)] |= 1 << ((DOWN & 31) + s);
        [ray, seen] = [DOWN, p];
      }
    }
    if (ray < 0) continue;
    // The middle mostly sees that ray, too.
    let open = goTo(tiles.point, i * 3, tiles.tri[i], tiles.back[i]);
    if (open && !sees(ray)) {
      open = false;
      for (let k = 0; k < RAYS && !open; k++) open = sees(k);
    }
    if (open) continue;
    tiles.point.set(tiles.look.subarray(seen * 3, seen * 3 + 3), i * 3);
    tiles.tri[i] = tiles.lookOn[seen] >> 1;
    tiles.back[i] = tiles.lookOn[seen] & 1;
  }
  return out;
}
