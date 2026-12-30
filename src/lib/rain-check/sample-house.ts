/**
 * A made-up house with mistakes that are common in real ones: a roof without an eave, an outlet that sits too high, sills
 * that are too short, a canopy that leads water back to the wall, and a balcony without a fall.
 */
import type { MeshInput, PartInfo, Role, Vec } from './types.ts';

type Tri = [Vec, Vec, Vec];
type Pair = [number, number];

/** Flat faces from their corners, which run anticlockwise seen from outside. */
const faces = (points: Vec[], list: number[][]): Tri[] =>
  list.flatMap((f) =>
    f.slice(2).map((_, i): Tri => [points[f[0]], points[f[i + 1]], points[f[i + 2]]]),
  );

const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Tri[] =>
  faces(
    [z0, z1].flatMap((z): Vec[] => [
      [x0, y0, z],
      [x1, y0, z],
      [x1, y1, z],
      [x0, y1, z],
    ]),
    [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ],
  );

/** A convex section in y and z, drawn anticlockwise, from x0 to x1. */
const bar = (section: Pair[], x0: number, x1: number): Tri[] => {
  const n = section.length;
  const ring = section.map((_, i) => i);
  return faces(
    [x0, x1].flatMap((x) => section.map(([y, z]): Vec => [x, y, z])),
    [
      ...ring.map((i) => [i, n + i, n + ((i + 1) % n), (i + 1) % n]),
      [...ring].reverse(),
      ring.map((i) => n + i),
    ],
  );
};

/** x0, x1, z0, z1 of an opening. */
type Hole = [number, number, number, number];

/** A wall along x with openings, in one piece. */
const wall = ([x0, x1]: Pair, [y0, y1]: Pair, [z0, z1]: Pair, holes: Hole[]): Tri[] => {
  const lines = (a: number, b: number, of: number[]) =>
    [...new Set([a, b, ...of])].sort((p, q) => p - q);
  const xs = lines(
    x0,
    x1,
    holes.flatMap((h) => [h[0], h[1]]),
  );
  const zs = lines(
    z0,
    z1,
    holes.flatMap((h) => [h[2], h[3]]),
  );
  const solid = (i: number, k: number) =>
    i >= 0 &&
    k >= 0 &&
    i < xs.length - 1 &&
    k < zs.length - 1 &&
    !holes.some((h) => xs[i] >= h[0] && xs[i] < h[1] && zs[k] >= h[2] && zs[k] < h[3]);
  const out: Tri[] = [];
  const quad = (...p: Vec[]) => out.push(...faces(p, [[0, 1, 2, 3]]));
  for (let i = 0; i < xs.length - 1; i++)
    for (let k = 0; k < zs.length - 1; k++) {
      if (!solid(i, k)) continue;
      const [a, b, c, d] = [xs[i], xs[i + 1], zs[k], zs[k + 1]];
      quad([a, y0, c], [b, y0, c], [b, y0, d], [a, y0, d]);
      quad([b, y1, c], [a, y1, c], [a, y1, d], [b, y1, d]);
      if (!solid(i - 1, k)) quad([a, y1, c], [a, y0, c], [a, y0, d], [a, y1, d]);
      if (!solid(i + 1, k)) quad([b, y0, c], [b, y1, c], [b, y1, d], [b, y0, d]);
      if (!solid(i, k - 1)) quad([a, y1, c], [b, y1, c], [b, y0, c], [a, y0, c]);
      if (!solid(i, k + 1)) quad([a, y0, d], [b, y0, d], [b, y1, d], [a, y1, d]);
    }
  return out;
};

/** Walls end at this height; the roof rises by 0.7 per metre from there. */
const EAVE = 5.6;
const RIDGE = EAVE + 4 * 0.7;
const FLAT = 3.25;

export function sampleHouse(): MeshInput {
  const parts: PartInfo[] = [];
  const tris: Tri[] = [];
  const triPart: number[] = [];
  const add = (cls: string, name: string, list: Tri[], role?: Role) => {
    parts.push({ guid: '', cls, name, type: name, ...(role && { role }) });
    for (const t of list) {
      tris.push(t);
      triPart.push(parts.length - 1);
    }
  };
  /** A window or door in an opening. `depth` is how far it sits back from the outer face of the wall, `out` where outside is. */
  const pane = (
    name: string,
    cls: string,
    [x0, x1, z0, z1]: Hole,
    y: number,
    out: 1 | -1,
    depth: number,
  ) => {
    const a = y - out * depth;
    const b = a - out * 0.08;
    add(cls, name, box(x0, x1, Math.min(a, b), Math.max(a, b), z0, z1));
  };
  /** A sill that falls outwards and stands out from the wall by `out`. */
  const sill = (name: string, [x0, x1, z0]: Hole, y: number, out: number) =>
    add(
      'IfcCovering',
      name,
      bar(
        [
          [y - out, z0 - 0.02],
          [y + 0.1, z0 - 0.02],
          [y + 0.1, z0 + 0.02],
          [y - out, z0 + 0.005],
        ],
        x0,
        x1,
      ),
    );

  // ---- The main house: 10 × 8 m, with a ridge from west to east.
  const south: Hole[] = [
    [1, 2.4, 0.9, 2.2],
    [3.8, 6.2, 0.02, 2.2],
    [7.6, 9, 0.9, 2.2],
    [1, 2.4, 3.7, 5],
    [4, 6, 2.96, 5],
    [7.6, 9, 3.7, 5],
  ];
  const north: Hole[] = [
    [4.4, 5.6, 0.02, 2.2],
    [1.6, 3, 3.7, 5],
    [7, 8.4, 3.7, 5],
  ];
  add('IfcWall', 'South wall', wall([0.3, 9.7], [0, 0.3], [0, EAVE], south));
  add('IfcWall', 'North wall', wall([0.3, 9.7], [7.7, 8], [0, EAVE], north));
  const gable: Pair[] = [
    [0, 0],
    [8, 0],
    [8, EAVE],
    [4, RIDGE],
    [0, EAVE],
  ];
  add('IfcWall', 'West wall', bar(gable, 0, 0.3));
  add('IfcWall', 'East wall', bar(gable, 9.7, 10));
  add(
    'IfcRoof',
    'South roof',
    bar(
      [
        [-0.5, EAVE - 0.35],
        [4, RIDGE],
        [4, RIDGE + 0.3],
        [-0.5, EAVE - 0.05],
      ],
      -0.4,
      10.4,
    ),
  );
  // Ends flush with the wall: its water runs down the facade.
  add(
    'IfcRoof',
    'North roof',
    bar(
      [
        [4, RIDGE],
        [8, EAVE],
        [8, EAVE + 0.3],
        [4, RIDGE + 0.3],
      ],
      -0.4,
      10.4,
    ),
  );
  add('IfcChimney', 'Chimney', box(6.5, 7.1, 2.6, 3.2, 6.8, 9.4));
  add('IfcPipeSegment', 'Gutter', box(-0.4, 10.4, -0.64, -0.5, 5.32, 5.46), 'gutter');
  add(
    'IfcPipeSegment',
    'Downpipe',
    [...box(0.1, 0.18, -0.56, -0.02, 5.24, 5.32), ...box(0.1, 0.18, -0.1, -0.02, 0, 5.24)],
    'gutter',
  );

  // ---- Windows and doors. Two sills are too short, and one window sits flush with the wall.
  const names = ['left', '', 'right', 'left', '', 'right'];
  south.forEach((h, i) => {
    const up = i > 2 ? 'First floor' : 'Ground floor';
    if (names[i]) {
      pane(`${up} window, ${names[i]}`, 'IfcWindow', h, 0, -1, 0.1);
      const short = names[i] === 'left';
      sill(short ? 'Short sill' : 'Deep sill', h, 0, short ? 0.02 : 0.05);
    } else pane(i > 2 ? 'Balcony door' : 'Terrace door', 'IfcDoor', h, 0, -1, 0.1);
  });
  pane('Front door', 'IfcDoor', north[0], 8, 1, 0.1);
  pane('Flush window', 'IfcWindow', north[1], 8, 1, 0);
  pane('Set-back window', 'IfcWindow', north[2], 8, 1, 0.1);
  // Its underside climbs outwards, so water from the front edge finds its way back to the wall.
  add(
    'IfcSlab',
    'Canopy',
    bar(
      [
        [8, 2.35],
        [9, 2.62],
        [9, 2.7],
        [8, 2.78],
      ],
      3.9,
      6.1,
    ),
  );

  // ---- A balcony without a fall.
  add('IfcSlab', 'Balcony', box(3.4, 6.6, -1.5, 0, 2.7, 2.88));
  const rail: Tri[] = [];
  for (const x of [3.42, 4.46, 5.5, 6.54]) rail.push(...box(x, x + 0.04, -1.48, -1.44, 2.88, 3.88));
  for (const y of [-0.8, -0.12])
    for (const x of [3.42, 6.54]) rail.push(...box(x, x + 0.04, y, y + 0.04, 2.88, 3.88));
  for (const z of [3.2, 3.52, 3.84]) {
    rail.push(...box(3.42, 6.58, -1.475, -1.445, z, z + 0.03));
    for (const x of [3.425, 6.545]) rail.push(...box(x, x + 0.03, -1.44, -0.08, z, z + 0.03));
  }
  add('IfcRailing', 'Railing', rail);

  // ---- An extension with a flat roof, whose only way out sits 40 mm too high.
  const side: Hole = [12, 14, 0.9, 2.2];
  add('IfcWall', 'Extension, south wall', wall([10, 16], [1, 1.3], [0, 3], [side]));
  pane('Extension window', 'IfcWindow', side, 1, -1, 0.1);
  sill('Deep sill', side, 1, 0.05);
  add('IfcWall', 'Extension, north wall', box(10, 16, 6.7, 7, 0, 3));
  add('IfcWall', 'Extension, east wall', box(15.7, 16, 1.3, 6.7, 0, 3));
  add('IfcSlab', 'Flat roof', box(10, 16, 1, 7, 3, FLAT));
  const spout: Hole = [15.2, 15.32, FLAT + 0.04, FLAT + 0.12];
  add('IfcWall', 'Parapet', [
    ...wall([10, 16], [1, 1.2], [FLAT, FLAT + 0.3], [spout]),
    ...box(10, 16, 6.8, 7, FLAT, FLAT + 0.3),
    ...box(15.8, 16, 1.2, 6.8, FLAT, FLAT + 0.3),
  ]);
  add('IfcFlowTerminal', 'Spout', [
    ...box(15.2, 15.32, 0.85, 1, FLAT + 0.02, FLAT + 0.04),
    ...box(15.18, 15.2, 0.85, 1, FLAT + 0.02, FLAT + 0.1),
    ...box(15.32, 15.34, 0.85, 1, FLAT + 0.02, FLAT + 0.1),
  ]);

  add(
    'IfcGeographicElement',
    'Ground',
    faces(
      [
        [-9, -9, 0],
        [24, -9, 0],
        [24, 16, 0],
        [-9, 16, 0],
      ],
      [[0, 1, 2, 3]],
    ),
    'ground',
  );

  return {
    positions: Float32Array.from(tris.flat(2)),
    indices: Uint32Array.from({ length: tris.length * 3 }, (_, i) => i),
    triPart: Uint32Array.from(triPart),
    parts,
    origin: [0, 0, 0],
  };
}
