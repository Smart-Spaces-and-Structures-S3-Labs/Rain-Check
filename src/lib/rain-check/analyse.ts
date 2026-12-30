/** The whole analysis, step by step, without any browser API: the page runs it in workers, the tests in one go. */
import { buildBvh, type Bvh } from './bvh.ts';
import { facesOf } from './faces.ts';
import { above } from './ground.ts';
import { MOVE, Paths } from './paths.ts';
import { poolsOn, type Pool, type Sink } from './pools.ts';
import { blows, RAYS, TILTS, type Storm } from './rain.ts';
import { runOver } from './sheet.ts';
import { fromAbove, outside, shareOf } from './sky.ts';
import { ordered, passOn, spreadsOn, type Course, type Spread } from './spread.ts';
import { cut, type Cut, type Tiles } from './tiles.ts';
import type { MeshInput, Rules } from './types.ts';
import { waterOn, type Spot } from './water.ts';
import { buildWorld, type World } from './world.ts';

export interface Scene {
  world: World;
  bvh: Bvh;
  tiles: Tiles;
  /** 1 for parts that rain gets to anywhere. */
  wet: Uint8Array;
}

export interface Runs {
  paths: Paths;
  pools: Pool[];
  /** Path points, upstream ones first, and the level areas whose water is shared: see `Course`. */
  order: Int32Array;
  spreads: Spread[];
}

/** Everything about the model that stays the same whatever the weather. What lies lower than `ground` is cut away. */
export function prepare(
  input: MeshInput,
  how: Cut,
  ground: number | null = null,
  step: (name: string) => void = () => {},
): Scene {
  step('Finding the outside of the model');
  // Before the cut, solids are closed, and that tells which way their faces look.
  const world = ground === null ? buildWorld(input) : above(buildWorld(input), ground);
  if (!world.count) throw new RangeError('empty');
  const bvh = buildBvh(world.corners);
  const out = outside(world, bvh);
  step('Cutting the surfaces into tiles');
  const tiles = cut(world, out.lit, out.parts, how);
  return { world, bvh, tiles, wet: out.parts };
}

/** Follows a drop from every tile that rain reaches, going by `sky`. Path point `i` is the start of tile `i`. */
export function run(
  { world, bvh, tiles }: Scene,
  sky: Uint32Array,
  rules: Rules,
  sinks: readonly Sink[] = [],
  step: (done: number) => void = () => {},
): Runs {
  if (world.parts.some((p) => p.top)) return runOver({ world, tiles }, sinks);
  const paths = new Paths();
  const faces = facesOf(world, bvh);
  const pools = poolsOn(world, faces, rules, paths, sinks);
  const water = waterOn(world, faces, rules, paths, pools);
  pools.use(water);
  const { count, point, tri, back, below, vector } = tiles;
  for (let i = 0; i < count; i++)
    paths.add(point[i * 3], point[i * 3 + 1], point[i * 3 + 2], tri[i], back[i] ? -1 : 1, MOVE.run);
  const started = new Uint8Array(count);
  for (let k = 0; k < count; k++) {
    if (k % 1000 === 0) step(k / count);
    // Down the column of tiles until the water leaves the face, or until it gets to a tile that has been followed.
    let i = k;
    while (i >= 0 && !started[i] && (i !== k || sky[i * 2] || sky[i * 2 + 1])) {
      started[i] = 1;
      const f = faces.face(tri[i], back[i] ? -1 : 1);
      const s: Spot = { x: point[i * 3], y: point[i * 3 + 1], z: point[i * 3 + 2], on: [f] };
      const o = below[i];
      const w = o < 0 ? 'level' : water.choose(s.on);
      if (typeof w !== 'string') {
        const [dx, dy, dz] = [point[o * 3] - s.x, point[o * 3 + 1] - s.y, point[o * 3 + 2] - s.z];
        const far = Math.hypot(dx, dy, dz);
        // The next one isn't straight below if one of the two starts beside its middle.
        const straight = dx * w.x + dy * w.y + dz * w.z > far * 0.9999;
        if (straight && !water.slide(s, w, far).to) {
          paths.next[i] = o;
          paths.kind[i] = w.kind;
          i = o;
          continue;
        }
      }
      water.follow(s, i);
      break;
    }
  }
  const order = pools.order();
  const area = new Float64Array(paths.size);
  for (let i = 0; i < count; i++) area[i] = fromAbove(sky, i) * Math.max(0, vector[i * 3 + 2]);
  const found = spreadsOn(paths, pools.list, order, area);
  if (!found.length) return { paths, pools: pools.list, order, spreads: [] };
  const all = ordered(paths, found);
  return { paths, pools: pools.list, order: all.order, spreads: [...all.spreads] };
}

export interface Pour {
  /** Rain on each tile, in the storm's litres per square metre. */
  rain: Float32Array;
  /** Water through each path point, in litres. */
  flow: Float64Array;
  /** Rain on the whole model, in litres. */
  total: number;
}

/** Lets a storm loose on the model. `sky` holds two numbers per tile, as made by `sky()`. */
export function pour(
  { vector, area, count }: Pick<Tiles, 'vector' | 'area' | 'count'>,
  sky: Uint32Array,
  { paths, order, spreads }: { paths: Pick<Paths, 'next' | 'size'> } & Omit<Course, 'next'>,
  { shares }: Storm,
): Pour {
  const rain = new Float32Array(count);
  const flow = new Float64Array(paths.size);
  const rays = Array.from({ length: RAYS }, (_, k) => {
    const [x, y] = k === RAYS - 1 ? [0, 0] : blows(Math.floor(k / TILTS.length));
    return { k, x, y, falls: shares[k * 2], drives: shares[k * 2 + 1] };
  }).filter((r) => r.falls || r.drives);
  let total = 0;
  for (let i = 0; i < count; i++) {
    const ax = vector[i * 3];
    const ay = vector[i * 3 + 1];
    const az = vector[i * 3 + 2];
    let sum = 0;
    for (const { k, x, y, falls, drives } of rays) {
      const w = az * falls - (ax * x + ay * y) * drives;
      if (w > 0) sum += w * shareOf(sky, i, k);
    }
    rain[i] = sum / area[i];
    flow[i] = sum;
    total += sum;
  }
  passOn({ next: paths.next, order, spreads }, flow);
  return { rain, flow, total };
}
