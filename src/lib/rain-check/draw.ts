/** Shapes for the 3D view that aren't tiles: edges, the ground, and water that stands. */
import type { Scene } from './analyse.ts';
import { MOVE, type Paths } from './paths.ts';
import { DEEP } from './places.ts';
import type { Pool } from './pools.ts';

/** Where two faces meet at more than about 20 degrees, there is an edge. In a scan, it takes 50 degrees. */
const BEND = 0.94;
const SCAN_BEND = 0.64;
/** Water is drawn this far above its level, so that it covers the floor of a shallow pool, metres. */
const RAISE = 2e-3;

/** The edges of the parts that rain gets to, and the ground. */
export function outlines({ world, wet }: Pick<Scene, 'world' | 'wet'>) {
  const { corners, normal, link, part, parts, count } = world;
  const edges: number[] = [];
  const ground: number[] = [];
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    if (parts[part[t]].role === 'ground') {
      for (let k = 0; k < 9; k++) ground.push(corners[o + k]);
      continue;
    }
    if (!wet[part[t]]) continue;
    for (let k = 0; k < 3; k++) {
      const n = link[t * 3 + k];
      if (n >= 0) {
        if (n < t) continue;
        const same =
          normal[t * 3] * normal[n * 3] +
          normal[t * 3 + 1] * normal[n * 3 + 1] +
          normal[t * 3 + 2] * normal[n * 3 + 2];
        if (same > (parts[part[t]].top ? SCAN_BEND : BEND)) continue;
      }
      const [a, b] = [o + k * 3, o + ((k + 1) % 3) * 3];
      for (const q of [a, a + 1, a + 2, b, b + 1, b + 2]) edges.push(corners[q]);
    }
  }
  return { edges: Float32Array.from(edges), ground: Float32Array.from(ground) };
}

/** The surface of standing water: nine numbers per triangle, and the pool that each belongs to. */
export function standing(pools: readonly Pool[]): { mesh: Float32Array; of: Uint32Array } {
  const mesh: number[] = [];
  const of: number[] = [];
  pools.forEach((p, k) => {
    if (p.into >= 0 || p.depth <= DEEP) return;
    const z = p.level + RAISE;
    if (p.surface) {
      p.surface.forEach((v, i) => mesh.push(i % 3 === 2 ? z : v));
      for (let i = 0; i < p.surface.length; i += 9) of.push(k);
      return;
    }
    for (let c = 0; c < p.z.length; c++) {
      if (p.level - p.z[c] < 1e-3) continue;
      const at = (ahead: number, left: number) => [
        p.x[c] + p.cos * ahead - p.sin * left,
        p.y[c] + p.sin * ahead + p.cos * left,
        z,
      ];
      const [r, l, b, d] = p.reach.subarray(c * 4, c * 4 + 4);
      const q = [at(r, l), at(-b, l), at(-b, -d), at(r, -d)];
      mesh.push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]);
      of.push(k, k);
    }
  });
  return { mesh: Float32Array.from(mesh), of: Uint32Array.from(of) };
}

/** Water that falls through the air, where at least `least` litres do: six numbers per line. */
export function fallsOf(
  { next, kind, x, y, z, size }: Pick<Paths, 'next' | 'kind' | 'x' | 'y' | 'z' | 'size'>,
  flow: Float64Array,
  least: number,
): Float32Array {
  const lines: number[] = [];
  for (let i = 0; i < size; i++) {
    const n = next[i];
    if (n < 0 || kind[i] !== MOVE.fall || flow[i] < least) continue;
    lines.push(x[i], y[i], z[i], x[n], y[n], z[n]);
  }
  return Float32Array.from(lines);
}
