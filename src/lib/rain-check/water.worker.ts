/** Does the work off the page's own thread: prepares the model, sees where rain gets to, and follows the water. */
import type { SpatialModel, SpatialScan } from '../spatial/types.ts';
import { prepare, run, type Scene } from './analyse.ts';
import { caster } from './bvh.ts';
import { outlines, standing } from './draw.ts';
import { withFixes, type Added } from './fixes.ts';
import type { Ground } from './ground.ts';
import { fromModels, fromScan, type Left, type Prepared } from './input.ts';
import { placesIn, type Place } from './places.ts';
import type { Sink } from './pools.ts';
import { traceOf, type Trace } from './results.ts';
import { nameRooms, nameSpots, withoutRoof } from './rooms.ts';
import { sky } from './sky.ts';
import type { Spread } from './spread.ts';
import { tellLeft } from './tell.ts';
import type { Cut, Tiles } from './tiles.ts';
import { defaultRules, type PartInfo, type Vec } from './types.ts';

export type Source =
  | { kind: 'ready'; ready: Prepared }
  | { kind: 'models'; models: SpatialModel[] }
  | { kind: 'scan'; scan: SpatialScan };

/** `added` is what the visitor's fixes add, and `ground` its height in the file, where the visitor has set it. */
export type Ask = { source: Source; cut: Cut; added?: Added; ground?: number };

/** The model as the page draws it, and where rain gets to. */
export interface View {
  tiles: Pick<
    Tiles,
    'count' | 'all' | 'size' | 'point' | 'area' | 'vector' | 'part' | 'beside' | 'mesh' | 'meshTile'
  >;
  sky: Uint32Array;
  parts: PartInfo[];
  edges: Float32Array;
  ground: Float32Array;
  /** The box around everything but the ground. */
  min: Vec;
  max: Vec;
  /** It is the top of a scan. */
  scan: boolean;
  /** Where the ground was taken to be. Null for a scan. */
  level: Ground | null;
  /** What the rain passes here. */
  left?: Left;
  /** Rooms in the file, and how many of them have no roof above. */
  rooms: { all: number; open: number };
  origin: Vec;
}

/** The ways that the water takes. Path point `i` is the start of tile `i`. */
export interface Ways {
  paths: {
    size: number;
    x: Float32Array;
    y: Float32Array;
    z: Float32Array;
    next: Int32Array;
    kind: Uint8Array;
    gap: Float32Array;
  };
  /** The part that the water is on at each point, or that takes it away there, or -1. */
  on: Int32Array;
  order: Int32Array;
  spreads: Spread[];
  places: Place[];
  trace: Trace;
  pools: { mesh: Float32Array; of: Uint32Array };
}

/** The surface of a scan goes back to the page, so that it isn't made again for every fix. */
export type Reply =
  | { step: string; ratio: number | null }
  | { ready: Prepared }
  | { view: View }
  | { ways: Ways }
  | { error: string };

const post = (r: Reply, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(r, transfer);
const say = (step: string, ratio: number | null = null) => post({ step, ratio });

/** Tiles looked at between two messages about the progress. */
const BATCH = 2000;

const viewOf = (
  scene: Scene,
  bits: Uint32Array,
  { input, rooms, scan, ground, left }: Prepared,
): View => {
  const { world, bvh, tiles } = scene;
  const min: Vec = [Infinity, Infinity, Infinity];
  const max: Vec = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tiles.mesh.length; i++) {
    const a = i % 3;
    if (tiles.mesh[i] < min[a]) min[a] = tiles.mesh[i];
    if (tiles.mesh[i] > max[a]) max[a] = tiles.mesh[i];
  }
  const cast = caster(bvh);
  const { count, all, size, point, area, vector, part, beside, mesh, meshTile } = tiles;
  return {
    tiles: { count, all, size, point, area, vector, part, beside, mesh, meshTile },
    sky: bits,
    parts: world.parts,
    ...outlines(scene),
    min,
    max,
    scan: scan !== undefined,
    level: ground,
    left,
    rooms: withoutRoof(rooms, (x, y, z) => cast(x, y, z, 0, 0, 1, 1e4).tri >= 0),
    origin: input.origin,
  };
};

const waysOf = (
  scene: Scene,
  bits: Uint32Array,
  { input, ground, rooms, scan }: Prepared,
  sinks: readonly Sink[],
): Ways => {
  const { world, tiles } = scene;
  const rules = { ...defaultRules, ground: ground && ground.by !== 'lowest' ? ground.z : null };
  const runs = run(scene, bits, rules, sinks, (done) => say('Following the water', done));
  const { paths, pools, order, spreads } = runs;
  say('Looking for places that stay wet');
  const places = placesIn(scene, runs, bits);
  nameRooms(places, rooms);
  if (scan) nameSpots(places, input.origin);
  const n = paths.size;
  return {
    paths: {
      size: n,
      x: paths.x.slice(0, n),
      y: paths.y.slice(0, n),
      z: paths.z.slice(0, n),
      next: paths.next.slice(0, n),
      kind: paths.kind.slice(0, n),
      gap: paths.gap.slice(0, n),
    },
    on: Int32Array.from(
      { length: n },
      (_, i) => paths.into.get(i) ?? (paths.tri[i] < 0 ? -1 : world.part[paths.tri[i]]),
    ),
    order,
    spreads,
    places,
    trace: traceOf(tiles, paths),
    pools: standing(pools),
  };
};

self.addEventListener('message', ({ data }: MessageEvent<Ask>) => {
  const { source, cut, added, ground } = data;
  let left: Left | undefined;
  try {
    say(source.kind === 'scan' ? 'Finding the top of the scan' : 'Reading the surfaces');
    const ready =
      source.kind === 'models'
        ? fromModels(source.models)
        : source.kind === 'scan'
          ? fromScan(source.scan)
          : source.ready;
    if (source.kind === 'scan') post({ ready });
    left = ready.left;
    if (ground !== undefined) ready.ground = { z: ground - ready.input.origin[2], by: 'visitor' };
    // Terrain hides what is buried. Without it, that is cut away, and the rooms there with it.
    const { by, z = 0 } = ready.ground ?? {};
    const buried = by === 'storey' || by === 'visitor' ? z : null;
    if (buried !== null) ready.rooms = ready.rooms.filter((r) => r.zMax > buried);
    const scene = prepare(added ? withFixes(ready.input, added) : ready.input, cut, buried, say);
    const { count } = scene.tiles;
    if (!count) throw new RangeError('empty');
    const bits = new Uint32Array(count * 2);
    for (let from = 0; from < count; from += BATCH) {
      say('Looking where rain gets to', from / count);
      const to = Math.min(count, from + BATCH);
      bits.set(sky(scene.world, scene.bvh, scene.tiles, from, to), from * 2);
    }
    post({ view: viewOf(scene, bits, ready) });
    const ways = waysOf(scene, bits, ready, [...(ready.sinks ?? []), ...(added?.sinks ?? [])]);
    post({ ways }, [
      ...Object.values(ways.paths).flatMap((a) => (typeof a === 'number' ? [] : [a.buffer])),
      ways.on.buffer,
      ways.order.buffer,
      ways.trace.tile.buffer,
      ways.trace.node.buffer,
      ways.trace.share.buffer,
      ways.pools.mesh.buffer,
    ] as ArrayBuffer[]);
  } catch (e) {
    post({
      error:
        e instanceof RangeError && e.message === 'empty'
          ? source.kind === 'scan'
            ? 'This scan shows no surface from above that is large enough to check, such as a roof, a deck or a road.'
            : ground !== undefined
              ? 'Nothing of this model stands above that height.'
              : [
                  'This file has no surfaces that rain could get to.',
                  ...(left ? tellLeft(left) : []),
                ].join(' ')
          : 'This model could not be checked. It may be too large for this device’s memory.',
    });
  }
});
