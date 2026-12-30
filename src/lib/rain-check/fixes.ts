/**
 * Fixes to try on the places that stay wet. A fix is a real part, fitted to the edge or the floor in question and added
 * to the model. Then the whole check runs again, so a fix can also cause something new.
 */
import { clipped, type Floor, type Line } from './edges.ts';
import { END } from './paths.ts';
import type { Place } from './places.ts';
import type { Sink } from './pools.ts';
import type { MeshInput, PartInfo, Vec } from './types.ts';

export type FixKind = 'gutter' | 'drip' | 'eave' | 'canopy' | 'pipe' | 'outlet' | 'fall';

export interface Fix {
  kind: FixKind;
  places: readonly Place[];
  /** One of `SIZES`: how far an eave or a canopy stands out in metres, or the fall of a floor. */
  size?: number;
}

/** Sizes to choose from. The first one is tried first. */
export const SIZES: Partial<Record<FixKind, readonly number[]>> = {
  eave: [0.5, 0.3, 1],
  canopy: [0.8, 0.5, 1.2],
  fall: [1 / 60, 1 / 80, 1 / 40],
};

/** The names on the buttons. */
export const NAMES: Record<FixKind, string> = {
  gutter: 'Gutter',
  drip: 'Drip edge',
  eave: 'Deeper eave',
  canopy: 'Canopy',
  pipe: 'Downpipe',
  outlet: 'Outlet',
  fall: 'New fall',
};

/** What can be tried at a place, the most usual first. */
export function suits({ kind, lines, floor, bottom }: Place): FixKind[] {
  const slope: FixKind[] = floor ? ['fall'] : [];
  if (kind === 'stands') return bottom ? ['outlet', ...slope] : slope;
  if (kind === 'level') return slope;
  if (!lines.length) return [];
  if (kind === 'down') return ['gutter', 'drip', 'eave'];
  if (kind === 'close') return ['drip'];
  if (kind === 'back') return ['drip', 'gutter'];
  if (kind === 'opening') return ['drip', 'canopy'];
  return kind === 'pours' ? ['pipe'] : [];
}

/** Drops fall clear of a wall from this far out, metres: the 40 mm that they need, and a little more. */
const CLEAR = 0.045;
/** Thickness of a sheet, metres. */
const SHEET = 3e-3;
/** A new fall starts with this much on top of the old floor, metres. */
const SCREED = 2e-3;
const OUTLET = 0.05;
/** Outlets closer than this to each other are one, metres. */
const BESIDE = 0.5;

type Pair = [number, number];
/** How far two points are apart on a map. */
const far = (p: readonly number[], q: readonly number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
/** A closed section: metres outwards and up from the edge, anticlockwise, and its convex pieces. */
interface Section {
  points: Pair[];
  pieces: number[][];
}

/** Cladding in front of an edge, from which a sheet has to go over it, metres. */
const CLAD = 5e-3;

/**
 * A sheet that leads water off the edge and lets it drip. It carries on like the face above, as far as there is cladding
 * in front of the edge, and falls from there on.
 */
const drip = ({ fall, front }: Line): Section => {
  const own = fall ?? 0;
  const flat = front > CLAD ? front : 0;
  const u = Math.max(0.02, front + CLEAR);
  const from = -own * flat;
  const z = from - (u - flat) * (fall === null ? 0.25 : Math.max(0.15, own + 0.05));
  const lip = z - 0.015;
  return {
    points: [
      [0, 0],
      [0, -SHEET],
      [flat, from - SHEET],
      [u - SHEET, z - SHEET],
      [u - SHEET, lip],
      [u, lip],
      [u, z],
      [flat, from],
    ],
    pieces: [...(flat ? [[0, 1, 2, 7]] : []), [2, 3, 6, 7], [3, 4, 5, 6]],
  };
};
/** A box gutter below the edge, or below the end of a sheet that leads to it. */
const gutter = (line: Line, led: boolean): Section => {
  const { fall, front } = line;
  // Right below the end of an upright face, or a little lower where water comes over an edge.
  const top = led ? drip(line).points[5][1] : fall === null ? -0.005 : -0.02;
  const u0 = front > CLAD ? front + 2e-3 : Math.max(front, -0.015);
  const [u1, w] = [Math.max(0, u0) + 0.12, 0.01];
  return {
    points: [
      [u0, top],
      [u0, top - 0.1],
      [u1, top - 0.1],
      [u1, top],
      [u1 - w, top],
      [u1 - w, top - 0.1 + w],
      [u0 + w, top - 0.1 + w],
      [u0 + w, top],
    ],
    pieces: [
      [0, 1, 6, 7],
      [1, 2, 5, 6],
      [2, 3, 4, 5],
    ],
  };
};
/** A plate that carries on from the edge, or that stands out from the wall just above it. */
const plate = ({ fall }: Line, out: number, thick: number): Section => {
  const k = fall === null ? 0.05 : Math.max(0.03, fall);
  const top = fall === null ? thick + 0.01 : 0;
  return {
    points: [
      [0, top],
      [0, top - thick],
      [out, top - out * k - thick],
      [out, top - out * k],
    ],
    pieces: [[0, 1, 2, 3]],
  };
};
const block = (u0: number, u1: number, z0: number, z1: number): Section => ({
  points: [
    [u0, z1],
    [u0, z0],
    [u1, z0],
    [u1, z1],
  ],
  pieces: [[0, 1, 2, 3]],
});

/** Pulls a section along an edge, and past its ends by as much as `more` says. */
const pulled = (
  { a, b, out }: Line,
  { points, pieces }: Section,
  more: Pair = [0, 0],
): number[] => {
  const long = Math.hypot(...b.map((v, i) => v - a[i]));
  const along = b.map((v, i) => (v - a[i]) / long);
  const at = (end: 0 | 1, i: number): Vec => {
    const p = end ? b : a;
    const [u, z] = points[i];
    const s = end ? more[1] : -more[0];
    return [
      p[0] + along[0] * s + out[0] * u,
      p[1] + along[1] * s + out[1] * u,
      p[2] + along[2] * s + z,
    ];
  };
  const tris: number[] = [];
  points.forEach((_, i) => {
    const j = (i + 1) % points.length;
    tris.push(...at(0, i), ...at(1, i), ...at(1, j), ...at(0, i), ...at(1, j), ...at(0, j));
  });
  for (const p of pieces)
    for (let i = 1; i < p.length - 1; i++) {
      tris.push(...at(0, p[0]), ...at(0, p[i]), ...at(0, p[i + 1]));
      tris.push(...at(1, p[0]), ...at(1, p[i + 1]), ...at(1, p[i]));
    }
  return tris;
};

/** A box below the edges that water pours from, and a pipe that goes down from there. */
const funnel = (lines: readonly Line[], height: number): number[] => {
  const [first] = lines;
  const [ox, oy] = first.out;
  const ends = lines.flatMap((l) => [l.a, l.b]);
  const span = (of: (p: Vec) => number): Pair => [
    Math.min(...ends.map(of)),
    Math.max(...ends.map(of)),
  ];
  const [u0, u1] = span(([x, y]) => x * ox + y * oy);
  const [v0, v1] = span(([x, y]) => y * ox - x * oy);
  const z = Math.min(...ends.map((p) => p[2]));
  const solid = (from: Pair, to: Pair, low: number, high: number) => {
    const at = (v: number): Vec => [from[0] * ox - v * oy, from[0] * oy + v * ox, z];
    const line = { ...first, a: at(to[0]), b: at(to[1]) };
    return pulled(line, block(0, from[1] - from[0], low, high));
  };
  const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
  return [
    ...solid([u0 + SHEET, u1 + 0.12], [v0 - 0.12, v1 + 0.12], -0.25, -0.1),
    ...solid([u - 0.04, u + 0.04], [v - 0.04, v + 0.04], -Math.max(0.3, height), -0.25),
  ];
};

/** A flat round plate on the floor, which shows where an outlet is. */
const disc = ([x, y, z]: Vec, r: number): number[] => {
  const n = 16;
  const at = (i: number, up: number): Vec => {
    const a = (i / n) * 2 * Math.PI;
    return [x + Math.cos(a) * r, y + Math.sin(a) * r, z + up * SCREED];
  };
  const [top, under]: Vec[] = [
    [x, y, z + SCREED],
    [x, y, z - SCREED],
  ];
  return Array.from({ length: n }, (_, i) => [
    ...[...top, ...at(i, 1), ...at(i + 1, 1)],
    ...[...under, ...at(i + 1, -1), ...at(i, -1)],
    ...[...at(i, -1), ...at(i + 1, -1), ...at(i + 1, 1)],
    ...[...at(i, -1), ...at(i + 1, 1), ...at(i, 1)],
  ]).flat();
};

/** The edges around some triangles, which run anticlockwise: those that no second triangle shares. */
export const rimOf = (tris: Float32Array): [Vec, Vec][] => {
  /** Points within half a millimetre are one, so that the edges stay joined. */
  const points = new Map<string, Vec>();
  const open = new Map<string, [Vec, Vec]>();
  for (let t = 0; t < tris.length; t += 9)
    for (let k = 0; k < 3; k++) {
      const [p, q] = [k, (k + 1) % 3].map((c) => {
        const at = [...tris.subarray(t + c * 3, t + c * 3 + 3)] as Vec;
        // A little off, so that whole and half millimetres don't lie between two names.
        const name = at.map((v) => Math.round(v * 2000 + 0.137)).join();
        if (!points.has(name)) points.set(name, at);
        return name;
      });
      if (p === q) continue;
      if (!open.delete(`${q}|${p}`)) open.set(`${p}|${q}`, [points.get(p)!, points.get(q)!]);
    }
  return [...open.values()];
};

/** Whether a floor can fall to one point from everywhere: that point has to see all of its rim. */
const sees = (rim: readonly [Vec, Vec][], [x, y]: Pair): boolean =>
  rim.length > 2 && rim.every(([a, b]) => (a[0] - x) * (b[1] - y) - (a[1] - y) * (b[0] - x) > 1e-4);

/** More than this on top of a floor is too much, metres: then it gets another outlet. */
const HIGH = 0.15;
/** Pieces of a floor smaller than this don't get an outlet of their own, metres. */
const NARROW = 0.5;

/** A piece of a floor that falls to one outlet. */
interface Dish {
  rim: [Vec, Vec][];
  tris: Float32Array;
  low: Pair;
  /** The model has an outlet there. */
  there: boolean;
}

/**
 * Cuts a floor into pieces that can each fall to an outlet. Outlets that are there are used, and the others go to the
 * middle of their piece. Null when that doesn't work out.
 */
export function dishes(floor: Floor, fall: number): Dish[] | null {
  const [cos, sin] = floor.along ?? [1, 0];
  const pairs = (l: Float32Array = new Float32Array()): Pair[] =>
    Array.from({ length: l.length / 2 }, (_, i) => [l[i * 2], l[i * 2 + 1]]);
  const own = pairs(floor.drains);
  // The cells around one outlet are one.
  const drains = [...own, ...pairs(floor.added)].filter(
    (p, i, all) => !all.slice(0, i).some((o) => far(o, p) < BESIDE),
  );
  const free = pairs(floor.free);
  const out: Dish[] = [];
  const cut = (tris: Float32Array): boolean => {
    if (!tris.length) return true;
    const rim = rimOf(tris);
    // The box around it, along its sides.
    const [u, v] = [cos, sin].map((_, a) =>
      rim.map(([p]) => (a ? p[1] * cos - p[0] * sin : p[0] * cos + p[1] * sin)),
    );
    const [u0, u1, v0, v1] = [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)];
    const within = ([x, y]: Pair) => {
      const [p, q] = [x * cos + y * sin, y * cos - x * sin];
      return p > u0 && p < u1 && q > v0 && q < v1;
    };
    const [mu, mv] = [(u0 + u1) / 2, (v0 + v1) / 2];
    const off = ([x, y]: Pair) => Math.hypot(x * cos + y * sin - mu, y * cos - x * sin - mv);
    const near = (l: Pair[]) => l.filter(within).sort((a, b) => off(a) - off(b));
    const here = near(drains);
    const low =
      here.length > 1 ? undefined : (here.length ? here : near(free)).find((p) => sees(rim, p));
    const small = Math.max(u1 - u0, v1 - v0) < NARROW * 2;
    if (low && (small || Math.max(...rim.map(([p]) => far(p, low))) * fall < HIGH)) {
      out.push({ rim, tris, low, there: own.includes(low) });
      return true;
    }
    if (small) return false;
    const along = u1 - u0 > v1 - v0;
    const side = ([x, y]: Vec) => (along ? x * cos + y * sin - mu : y * cos - x * sin - mv);
    return (
      cut(Float32Array.from(clipped(tris, side))) &&
      cut(Float32Array.from(clipped(tris, (p) => -side(p))))
    );
  };
  return cut(floor.tris) ? out : null;
}

/** A solid between a floor and what is laid on it: `top` gives the new surface, `lift` its height above the old one. */
const layer = (
  tris: Float32Array,
  rim: readonly [Vec, Vec][],
  lift: (p: Vec) => number,
  low?: Vec,
): number[] => {
  const up = (p: Vec): Vec => [p[0], p[1], p[2] + lift(p)];
  const list: number[] = [];
  for (let t = 0; t < tris.length; t += 9) {
    const [a, b, c] = [0, 3, 6].map((k) => [...tris.subarray(t + k, t + k + 3)] as Vec);
    list.push(...a, ...c, ...b);
    if (!low) list.push(...up(a), ...up(b), ...up(c));
  }
  for (const [a, b] of rim) {
    if (low) list.push(...up(low), ...up(a), ...up(b));
    list.push(...a, ...b, ...up(b), ...a, ...up(b), ...up(a));
  }
  return list;
};

/** The point of a flat floor at x and y. Its first triangle can be a sliver, so its fall comes from the whole floor. */
const pointOn = ({ falls }: Floor, [ax, ay, az]: Float32Array, [x, y]: Pair): Vec => [
  x,
  y,
  az - falls[0] * (x - ax) - falls[1] * (y - ay),
];

/**
 * New screed on a floor, which falls to an edge or to outlets. Gives the solids, their height, the outlets, and which of
 * them the model has already.
 */
export function screed(
  floor: Floor,
  fall: number,
): { tris: number[]; outlets: { at: Vec; there: boolean }[]; high: number } {
  const { tris, falls, out } = floor;
  let high = 0;
  const seen = (lift: number) => {
    high = Math.max(high, lift);
    return lift;
  };
  if (out) {
    let far = -Infinity;
    for (let i = 0; i < tris.length; i += 3)
      far = Math.max(far, tris[i] * out[0] + tris[i + 1] * out[1]);
    // The old floor falls this much of it already.
    const more = Math.max(0, fall - Math.max(0, falls[0] * out[0] + falls[1] * out[1]));
    const lift = ([x, y]: Vec) => seen(SCREED + more * (far - x * out[0] - y * out[1]));
    return { tris: layer(tris, rimOf(tris), lift), outlets: [], high };
  }
  const list: number[] = [];
  const outlets: { at: Vec; there: boolean }[] = [];
  for (const { rim, tris: piece, low, there } of dishes(floor, fall) ?? []) {
    const bottom = pointOn(floor, piece, low);
    const [lx, ly, lz] = bottom;
    const lift = ([x, y]: Vec) => {
      const rise = -(falls[0] * (x - lx) + falls[1] * (y - ly));
      return seen(SCREED + Math.max(0, fall * far([x, y], low) - rise));
    };
    for (const v of layer(piece, rim, lift, bottom)) list.push(v);
    outlets.push({ at: [lx, ly, lz + SCREED], there });
  }
  return { tris: list, outlets, high };
}

/** The same for the same edge, found from different places. */
const edgeName = ({ a, b }: Line) => [...a, ...b].map((v) => Math.round(v * 50)).join();

/** Whether two places are the same one, found before and after a fix. */
export const samePlace = (p: Place, q: Place): boolean => {
  if (p === q || Math.hypot(...p.at.map((v, i) => v - q.at[i])) < 0.3) return true;
  const own = new Set(p.lines.map(edgeName));
  return q.lines.some((l) => own.has(edgeName(l)));
};

/** What the fixes add to the model: parts, as nine numbers per triangle, and points that take water away. */
export interface Added {
  parts: { info: PartInfo; tris: Float32Array }[];
  sinks: Sink[];
  /** What each fix comes to, in the order of the fixes. */
  sizes: Extent[];
}

export interface Extent {
  /** Which of the added parts and which of the sinks belong to it: from, and up to but without. */
  parts: [number, number];
  sinks: [number, number];
  /** New outlets, and those that a new fall leads to: outlets of the model, and of the visitor's other fixes. */
  outlets: number;
  drains: number;
  others: number;
  /** Length of its pieces along the edges, metres. */
  length: number;
  /** The most that it puts on top of a floor, metres. */
  high: number;
}

export function build(fixes: readonly Fix[]): Added {
  const out: Added = { parts: [], sinks: [], sizes: [] };
  for (const { kind, places, size = SIZES[kind]?.[0] ?? 0 } of fixes) {
    const from = [out.parts.length, out.sinks.length];
    const extent = { outlets: 0, drains: 0, others: 0, length: 0, high: 0 };
    const tris: number[] = [];
    /** Sheets that lead water to a gutter: it runs over them. */
    const leads: number[] = [];
    const drains: number[] = [];
    const outlet = ([x, y, z]: Vec, there = false) => {
      // One of an earlier fix can be at the same place.
      if (out.sinks.some((s) => far([s.x, s.y], [x, y]) < BESIDE && z > s.zMin && z < s.zMax)) {
        extent.others++;
        return;
      }
      drains.push(...disc([x, y, z], OUTLET));
      out.sinks.push({ x, y, r: OUTLET, zMin: z - 0.03, zMax: z + 0.03, end: END.added });
      extent[there ? 'drains' : 'outlets']++;
    };
    const seen = new Set<string>();
    const ends = places.flatMap((p) => p.lines).map((l) => ({ l, ends: [l.a, l.b] }));
    /** Goes this much past the ends where the next edge goes round a corner, so that both meet. */
    const round = (line: Line, more: number): Pair => {
      const meets = (p: Vec) =>
        ends.some(
          (o) =>
            Math.abs(o.l.out[0] * line.out[0] + o.l.out[1] * line.out[1]) < 0.7 &&
            o.ends.some((q) => Math.hypot(...q.map((v, i) => v - p[i])) < 0.3),
        );
      return [meets(line.a) ? more : 0, meets(line.b) ? more : 0];
    };
    for (const { kind: found, lines, floor, bottom, height } of places) {
      if (kind === 'outlet' && bottom) outlet(bottom);
      if (kind === 'fall' && floor) {
        const laid = screed(floor, size);
        for (const v of laid.tris) tris.push(v);
        for (const { at, there } of laid.outlets) outlet(at, there);
        extent.high = Math.max(extent.high, laid.high);
      }
      if (kind === 'outlet' || kind === 'fall') continue;
      if (kind === 'pipe') {
        tris.push(...funnel(lines, height));
        continue;
      }
      for (const line of lines) {
        // Several places can share an edge.
        const name = edgeName(line);
        if (seen.has(name)) continue;
        seen.add(name);
        extent.length += Math.hypot(...line.b.map((v, i) => v - line.a[i]));
        if (kind === 'canopy') tris.push(...pulled(line, plate(line, size, 0.04), [0.2, 0.2]));
        else if (kind === 'eave')
          tris.push(...pulled(line, plate(line, size, 0.05), round(line, size)));
        else {
          const u = Math.max(0.02, line.front + CLEAR);
          const own = () => pulled(line, drip(line), round(line, u));
          // Water has to let go of the edge before a gutter can catch it.
          const led = found === 'back' || line.front > CLAD;
          if (kind === 'drip') tris.push(...own());
          else tris.push(...pulled(line, gutter(line, led), round(line, u + 0.075)));
          if (kind === 'gutter' && led) leads.push(...own());
        }
      }
    }
    const add = (what: FixKind, list: number[], role: boolean) => {
      if (!list.length) return;
      const name = `Your ${NAMES[what].toLowerCase()}`;
      out.parts.push({
        info: {
          guid: '',
          cls: '',
          name,
          type: name,
          mine: what === 'fall' ? 'layer' : 'piece',
          ...(role && { role: 'added' as const }),
        },
        tris: Float32Array.from(list),
      });
    };
    add(kind, tris, kind === 'gutter' || kind === 'pipe');
    add('drip', leads, false);
    add('outlet', drains, true);
    out.sizes.push({
      ...extent,
      parts: [from[0], out.parts.length],
      sinks: [from[1], out.sinks.length],
    });
  }
  return out;
}

/** The model with the fixes in it. Parts keep their numbers, and new ones come after them. */
export function withFixes(input: MeshInput, { parts }: Added): MeshInput {
  const { positions, indices, triPart } = input;
  const more = parts.reduce((n, p) => n + p.tris.length, 0);
  const all = new Float32Array(positions.length + more);
  const idx = new Uint32Array(indices.length + more / 3);
  const of = new Uint32Array(triPart.length + more / 9);
  all.set(positions);
  idx.set(indices);
  of.set(triPart);
  let at = 0;
  parts.forEach(({ tris }, i) => {
    all.set(tris, positions.length + at);
    of.fill(
      input.parts.length + i,
      triPart.length + at / 9,
      triPart.length + (at + tris.length) / 9,
    );
    at += tris.length;
  });
  for (let i = 0; i < more / 3; i++) idx[indices.length + i] = positions.length / 3 + i;
  return {
    ...input,
    positions: all,
    indices: idx,
    triPart: of,
    parts: [...input.parts, ...parts.map((p) => p.info)],
  };
}
