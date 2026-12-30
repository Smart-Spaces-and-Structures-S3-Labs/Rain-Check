/** From litres on the paths to answers: where the rain ends up, what to look at first, and what to paint. */
import { END, isEnd, MOVE, type Paths } from './paths.ts';
import type { Added } from './fixes.ts';
import { KINDS, type Kind, type Place } from './places.ts';
import type { Tiles } from './tiles.ts';
import type { PartInfo } from './types.ts';
import type { Ways } from './water.worker.ts';

/** Where the water ends up, in litres. */
export interface Totals {
  /** It drips to the ground without touching a wall on its last metres. */
  drips: number;
  /** It runs down to the ground along the building. */
  runs: number;
  /** Outlets, gutters and what the visitor added. */
  drained: number;
  stays: number;
  inside: number;
  lost: number;
  all: number;
}

export function totalsOf(
  { next, kind, z, size }: Pick<Paths, 'next' | 'kind' | 'z' | 'size'>,
  flow: Float64Array,
): Totals {
  const t: Totals = { drips: 0, runs: 0, drained: 0, stays: 0, inside: 0, lost: 0, all: 0 };
  for (let i = 0; i < size; i++) {
    const n = next[i];
    if (n < 0) {
      const v = flow[i];
      t.all += v;
      if (kind[i] === END.stays) t.stays += v;
      else if (kind[i] === END.indoors) t.inside += v;
      else if (kind[i] === END.lost || !isEnd(kind[i])) t.lost += v;
      else if (kind[i] !== END.ground) t.drained += v;
      else t.runs += v;
    } else if (kind[n] === END.ground && kind[i] === MOVE.fall && z[i] - z[n] > 0.3) {
      t.drips += flow[i];
      t.runs -= flow[i];
    }
  }
  return t;
}

/** Litres that a place gets. */
export const amountAt = ({ nodes }: Pick<Place, 'nodes'>, flow: Float64Array): number => {
  let sum = 0;
  for (const i of nodes) sum += flow[i];
  return sum;
};

/** The name of a part without the number that programs put behind it, so that equal parts read the same. */
export const nameOf = ({ name, type, cls }: PartInfo): string =>
  type ||
  name.replace(/[:_ ]+\d{4,}$/, '').trim() ||
  cls.replace(/^Ifc/, '') ||
  'Part without a name';

/** Places of one kind on equal parts, put together. */
export interface Finding {
  /** Its kind and the part, to find the same one again after a fix. */
  key: string;
  kind: Kind;
  /** The ones with the most water first. */
  places: { place: Place; litres: number }[];
  litres: number;
  /** It gets next to nothing of all the rain, so it comes after the others. */
  minor: boolean;
}

/** A finding that gets less than this share of all the rain comes after the others, whatever its kind. */
const MINOR = 5e-4;
/** With `least` at half a percent of the rain on a square metre, faces that get less than 2 % of it are sheltered. */
const SHELTERED = 4;

/**
 * Puts equal places together, and the most important ones first. `least` leaves out what hardly gets any water, and
 * `all` is the rain on the whole model.
 */
export function findingsOf(
  places: readonly Place[],
  parts: readonly PartInfo[],
  flow: Float64Array,
  least = 0.05,
  all = 0,
): Finding[] {
  const groups = new Map<string, Finding>();
  for (const place of places) {
    const litres = amountAt(place, flow);
    // A level face that hardly gets any rain doesn't need a fall.
    if (litres < least * Math.max(1, place.kind === 'level' ? place.area * SHELTERED : 1)) continue;
    // Every puddle of a scan is a finding of its own.
    const key =
      place.kind === 'inside'
        ? 'inside'
        : (place.spot ?? `${place.kind}|${parts[place.part]?.cls}|${nameOf(parts[place.part])}`);
    let f = groups.get(key);
    if (!f) groups.set(key, (f = { key, kind: place.kind, places: [], litres: 0, minor: false }));
    f.places.push({ place, litres });
    f.litres += litres;
  }
  const list = [...groups.values()];
  for (const f of list) {
    f.places.sort((a, b) => b.litres - a.litres);
    f.minor = !f.places[0].place.spot && f.litres < all * MINOR;
  }
  const rank = (f: Finding) => (f.minor ? KINDS.length : 0) + KINDS.indexOf(f.kind);
  // In a scan, what counts is how much water stays.
  const much = (f: Finding) => (f.places[0].place.spot ? f.places[0].place.litres : f.litres);
  return list.sort((a, b) => rank(a) - rank(b) || much(b) - much(a));
}

/**
 * How the paths cover the tiles: water through point `node` runs over `tile`, and `share` is the length of the way
 * divided by the area of the tile. With the flow it gives litres per metre of width.
 */
export interface Trace {
  tile: Uint32Array;
  node: Uint32Array;
  share: Float32Array;
}

export function traceOf(tiles: Tiles, paths: Paths): Trace {
  const { next, kind, tri, back, x, y, z, size } = paths;
  let tile = new Uint32Array(size * 2);
  let node = new Uint32Array(size * 2);
  let share = new Float32Array(size * 2);
  let n = 0;
  for (let i = 0; i < size; i++) {
    const o = next[i];
    if (o < 0 || tri[i] < 0 || kind[i] === MOVE.fall || kind[i] === MOVE.touch) continue;
    tiles.between(tri[i], back[i] ? -1 : 1, [x[i], y[i], z[i]], [x[o], y[o], z[o]], (t, length) => {
      if (n === tile.length) {
        const grow = <T extends Uint32Array | Float32Array>(a: T, b: T): T => {
          b.set(a as never);
          return b;
        };
        tile = grow(tile, new Uint32Array(n * 2));
        node = grow(node, new Uint32Array(n * 2));
        share = grow(share, new Float32Array(n * 2));
      }
      tile[n] = t;
      node[n] = i;
      share[n++] = length / tiles.area[t];
    });
  }
  return { tile: tile.slice(0, n), node: node.slice(0, n), share: share.slice(0, n) };
}

/**
 * Water that runs over each tile, in litres per metre of width. It spreads sideways by about a tile. That also closes the
 * gaps where the ways of the water are further apart than the tiles they cross.
 */
export function filmOf({ tile, node, share }: Trace, flow: Float64Array, beside: Int32Array) {
  let film = new Float32Array(beside.length);
  for (let k = 0; k < tile.length; k++) film[tile[k]] += share[k] * flow[node[k]];
  for (let round = 0; round < 2; round++) {
    const next = film.slice();
    for (let i = 0; i < beside.length; i++) {
      const o = beside[i];
      if (o < 0) continue;
      const give = (film[i] - film[o]) / 4;
      next[i] -= give;
      next[o] += give;
    }
    film = next;
  }
  return film;
}

/** What one part gets: square metres of its outer surface, litres of rain on it, and square metres that stay dry. */
export interface PartRow {
  part: number;
  area: number;
  rain: number;
  dry: number;
}

/** Less than this counts as dry: a share of the rain on open ground, and as many litres per metre as that rain has per m². */
const DRY = 0.02;
const TRICKLE = 0.2;

/** Adds up the tiles of each part, the one with the most rain first. `mm` is the rain on open ground. */
export function rowsOf(
  { tiles, parts }: { tiles: Pick<Tiles, 'count' | 'area' | 'part'>; parts: readonly PartInfo[] },
  rain: Float32Array,
  film: Float32Array,
  mm: number,
): PartRow[] {
  const rows = parts.map((_, part): PartRow => ({ part, area: 0, rain: 0, dry: 0 }));
  for (let i = 0; i < tiles.count; i++) {
    const r = rows[tiles.part[i]];
    r.area += tiles.area[i];
    r.rain += rain[i] * tiles.area[i];
    if (rain[i] < mm * DRY && film[i] < mm * TRICKLE) r.dry += tiles.area[i];
  }
  return rows.filter((r) => r.area > 0).sort((a, b) => b.rain - a.rain);
}

/** An outlet takes the water of the cells around it, too, metres. */
const AROUND = 0.5;

/** Litres that each fix takes out of the way itself, in the order of the fixes. `own` is the number of the model's own parts. */
export function takenBy(
  { paths, on }: Pick<Ways, 'paths' | 'on'>,
  flow: Float64Array,
  { parts, sinks, sizes }: Added,
  own: number,
): number[] {
  const out = sizes.map(() => 0);
  for (let i = 0; i < paths.size; i++) {
    if (paths.kind[i] !== END.added) continue;
    const k = on[i] - own;
    // A gutter or an outlet of its own, or else the floor around an outlet.
    let fix = parts[k]?.info.role ? sizes.findIndex(({ parts: [a, b] }) => k >= a && k < b) : -1;
    if (fix < 0) {
      let near = AROUND;
      sinks.forEach((s, k) => {
        const d = Math.hypot(paths.x[i] - s.x, paths.y[i] - s.y);
        if (d < near && Math.abs(paths.z[i] - (s.zMin + s.zMax) / 2) < AROUND) {
          near = d;
          fix = sizes.findIndex(({ sinks: [a, b] }) => k >= a && k < b);
        }
      });
    }
    if (fix >= 0) out[fix] += flow[i];
  }
  return out;
}
