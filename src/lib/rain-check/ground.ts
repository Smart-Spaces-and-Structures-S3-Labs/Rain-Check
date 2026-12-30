/**
 * Where the ground is. No rain falls on what lies lower, or the walls of a basement would count as facades. Many files hold
 * no terrain, so the height is then taken from the storeys, and the page says so and lets the visitor correct it.
 */
import type { SpatialModel } from '../spatial/types.ts';
import type { Vec } from './types.ts';
import { linksOf, type World } from './world.ts';

/** Where the ground is taken to be. */
export interface Ground {
  /** Its height, relative to the model's origin like every position. */
  z: number;
  /** What it goes by: terrain, a storey, the model's lowest point for want of anything better, or the visitor. */
  by: 'terrain' | 'storey' | 'lowest' | 'visitor';
  /** The storey's name. */
  storey?: string;
  /** Windows that lie lower. With many of them, the ground may be lower too. */
  windows?: number;
}

/** The ground lies this much below the floor of its storey: a step at the door, metres. */
export const DOORSTEP = 0.15;
/** One can only stand on a storey with at least this much of the model above it, metres. */
const HEADROOM = 2;
/** A file's own zero is mostly the floor of the ground storey, if there is a storey this close to it, metres. */
const ZERO = 1;

/** Letters, digits and minus signs, without accents: "01_EG (±0,00)" becomes "01 eg 0 00". */
const plain = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, ' ')
    .trim();
/** What the storey at ground level is called in the languages that such models are mostly named in, once made plain. */
const GROUND_STOREY =
  /\bground\b(?! ?(beam|anchor|water))|\bgrade\b|\bstreet level|\bmain (floor|level)|erdgescho|\beg\b|parterre|begane ?grond|\brez\b|\brdc\b|planta baja|\bpb\b|piano terr|\bpt\b|\bterreo\b|\bres do chao|\bparter\b|prizemi|\bstue(plan|etage|n)|bottenplan|bottenvaning|entreplan|markplan|\b(level|ebene|niveau|nivel|livello|etage|floor|stor(e)?y|piso|planta|plan|[elnr]) ?0+\b|^0+( |$)/;
/** And storeys that lie below the ground. */
const BELOW =
  /basement|cellar|\bunder|\bbelow|lower ground|foundation|footing|\bt ?fdn|subfloor|\bpit\b|(elevator|lift) base|\bk?ug ?\d*\b|untergescho|keller|tiefg|\btg\b|fundament|grundung|bodenplatte|sohle|kelder|fundering|souterrain|sous-? ?sol|\bs ?s? ?\d+\b|fondation|sotano|ciment|interrat|fondazion|subsolo|fundac|cave\b|piwnic|suteren|sklep|kallare|kjeller|k(ae| )lder|kellari|(^| )-\d|\bn-\d|\bb\d/;

/** One of the visitor's files: how much higher its origin lies than that of the first one, and which of its parts are terrain. */
export interface GroundFile {
  model: SpatialModel;
  up: number;
  soil: readonly boolean[];
}

/** The lowest point of the terrain, from its upper side or whatever comes close to level: not from the sides of a solid. */
const lowestOf = ({ model, soil }: GroundFile): number => {
  const { positions, indices, triElement } = model;
  let low = Infinity;
  for (let t = 0; t < triElement.length; t++) {
    if (!soil[triElement[t]]) continue;
    const [a, b, c] = [0, 1, 2].map((k) => indices[t * 3 + k] * 3);
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    if (ux * vy - uy * vx <= 0) continue;
    low = Math.min(low, positions[a + 2], positions[b + 2], positions[c + 2]);
  }
  return low;
};

/** The first of some things, by a number: the least one counts. */
const least = <T>(list: readonly T[], by: (v: T) => number): T | undefined =>
  list.reduce<T | undefined>((a, b) => (a === undefined || by(b) < by(a) ? b : a), undefined);

/**
 * Finds the ground of one or more files of the same building: the lowest point of the terrain. Without any, it lies a step
 * below the storey that is called the ground floor, or the one at the file's own zero, or the lowest one that has
 * windows. Without any of these, it is the lowest point of the model.
 */
export function groundIn(files: readonly GroundFile[]): Ground {
  const terrain = Math.min(...files.map((f) => lowestOf(f) + f.up));
  if (terrain < Infinity) return { z: terrain, by: 'terrain' };
  const lowest = Math.min(...files.map(({ model, up }) => model.bounds.min[2] + up));
  const highest = Math.max(...files.map(({ model, up }) => model.bounds.max[2] + up));
  /** The top of every window. */
  const tops: number[] = [];
  const storeys = files.flatMap(({ model, up }) => {
    const { positions, indices, elements, origin } = model;
    const lit = new Map<number, number>();
    for (const e of elements) {
      if (!e.ifcClass.startsWith('IfcWindow') || !e.triangleCount) continue;
      lit.set(e.storey, (lit.get(e.storey) ?? 0) + 1);
      let top = -Infinity;
      for (let i = e.firstTriangle * 3; i < (e.firstTriangle + e.triangleCount) * 3; i++)
        top = Math.max(top, positions[indices[i] * 3 + 2]);
      tops.push(top + up);
    }
    return model.storeys.map((s, i) => ({
      name: s.name.trim(),
      plain: plain(s.name),
      z: s.z + up,
      zero: Math.abs(s.z + origin[2]),
      windows: lit.get(i) ?? 0,
    }));
  });
  const floors = storeys.filter((s) => highest - s.z > HEADROOM);
  const known = floors.filter((s) => !BELOW.test(s.plain));
  const most = Math.max(1, ...floors.map((s) => s.windows));
  const on =
    least(
      known.filter((s) => GROUND_STOREY.test(s.plain)),
      (s) => s.z,
    ) ??
    least(
      known.filter((s) => s.zero < ZERO && s.z > lowest - ZERO),
      (s) => s.zero,
    ) ??
    // A few windows below the others can belong to a basement.
    least(
      floors.filter((s) => s.windows >= most / 3),
      (s) => s.z,
    );
  if (!on) return { z: lowest, by: 'lowest' };
  const z = on.z - DOORSTEP;
  return {
    z,
    by: 'storey',
    storey: on.name,
    windows: tops.filter((t) => t < z + ZERO / 3).length,
  };
}

/** Corners closer to the ground than this lie on it, metres. */
const ON = 1e-5;
/** What is left of a triangle that hardly crosses the ground, square metres. */
const SPECK = 1e-9;

/** Takes away what lies below the ground, and cuts faces that cross it. Terrain stays as it is. */
export function above(world: World, ground: number): World {
  const { count, corners, corner, normal, part, closed, source, parts } = world;
  if (world.min[2] > ground - ON) return world;
  const high = (i: number) => corners[i * 3 + 2] - ground;
  /** How many triangles are left of each one. */
  const left = new Uint8Array(count);
  let size = 0;
  for (let t = 0; t < count; t++) {
    let [over, under] = [0, 0];
    for (let i = t * 3; i < t * 3 + 3; i++) {
      if (high(i) > ON) over++;
      else if (high(i) < -ON) under++;
    }
    const whole = parts[part[t]].role === 'ground' || !under;
    left[t] = parts[part[t]].role !== 'ground' && !over ? 0 : whole || over + under < 3 ? 1 : over;
    size += left[t];
  }
  const out = {
    corners: new Float32Array(size * 9),
    corner: new Uint32Array(size * 3),
    normal: new Float32Array(size * 3),
    part: new Uint32Array(size),
    closed: new Uint8Array(size),
    source: new Uint32Array(size),
  };
  let n = 0;
  const min: Vec = [Infinity, Infinity, Infinity];
  const max: Vec = [-Infinity, -Infinity, -Infinity];
  const put = (t: number, three: readonly [Vec, number][]) => {
    three.forEach(([p, id], k) => {
      out.corners.set(p, n * 9 + k * 3);
      out.corner[n * 3 + k] = id;
      for (let a = 0; a < 3; a++) {
        const v = out.corners[n * 9 + k * 3 + a];
        min[a] = Math.min(min[a], v);
        max[a] = Math.max(max[a], v);
      }
    });
    out.normal.set(normal.subarray(t * 3, t * 3 + 3), n * 3);
    out.part[n] = part[t];
    out.closed[n] = closed[t];
    out.source[n++] = source[t];
  };
  let ids = corner.reduce((a, b) => Math.max(a, b), 0) + 1;
  const many = ids;
  /** Where edges cross the ground: once for both faces that share the edge. */
  const crossings = new Map<number, [Vec, number]>();
  const crossing = (i: number, j: number): [Vec, number] => {
    const [a, b] = corner[i] < corner[j] ? [i, j] : [j, i];
    const key = corner[a] * many + corner[b];
    let c = crossings.get(key);
    if (!c) {
      const f = high(a) / (high(a) - high(b));
      const at = (v: number) => corners[a * 3 + v] + (corners[b * 3 + v] - corners[a * 3 + v]) * f;
      crossings.set(key, (c = [[at(0), at(1), ground], ids++]));
    }
    return c;
  };
  for (let t = 0; t < count; t++) {
    if (!left[t]) continue;
    const own = [0, 1, 2].map((k): [Vec, number] => {
      const i = t * 3 + k;
      return [[corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]], corner[i]];
    });
    const cut = own.some((_, k) => high(t * 3 + k) < -ON);
    if (parts[part[t]].role === 'ground' || !cut) {
      put(t, own);
      continue;
    }
    // Its corners above the ground and on it, and the points in between, in their order around it.
    const rim = own.flatMap((p, k) => {
      const [i, j] = [t * 3 + k, t * 3 + ((k + 1) % 3)];
      const here = high(i) > -ON ? [p] : [];
      return Math.min(high(i), high(j)) < -ON && Math.max(high(i), high(j)) > ON
        ? [...here, crossing(i, j)]
        : here;
    });
    for (let k = 2; k < rim.length; k++) {
      const three = [rim[0], rim[k - 1], rim[k]] as const;
      const [p, q, r] = three.map(([v]) => v);
      const [u, v] = [q, r].map((e) => e.map((w, a) => w - p[a]));
      const area = Math.hypot(
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      );
      if (area > 2 * SPECK) put(t, three);
    }
  }
  const id = out.corner.slice(0, n * 3);
  return {
    count: n,
    corners: out.corners.slice(0, n * 9),
    corner: id,
    normal: out.normal.slice(0, n * 3),
    link: linksOf(id, n),
    part: out.part.slice(0, n),
    closed: out.closed.slice(0, n),
    parts,
    source: out.source.slice(0, n),
    min,
    max,
  };
}
