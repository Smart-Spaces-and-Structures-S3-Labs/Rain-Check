import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBvh } from '../src/lib/rain-check/bvh.ts';
import { facesOf } from '../src/lib/rain-check/faces.ts';
import { END, MOVE, Paths } from '../src/lib/rain-check/paths.ts';
import { poolsOn } from '../src/lib/rain-check/pools.ts';
import { falls, onWall, rayOf, RAYS, steady } from '../src/lib/rain-check/rain.ts';
import {
  amountAt,
  filmOf,
  findingsOf,
  nameOf,
  totalsOf,
  traceOf,
} from '../src/lib/rain-check/results.ts';
import { sampleHouse } from '../src/lib/rain-check/sample-house.ts';
import { measure, tell } from '../src/lib/rain-check/tell.ts';
import { defaultRules } from '../src/lib/rain-check/types.ts';
import { waterOn } from '../src/lib/rain-check/water.ts';
import { buildWorld } from '../src/lib/rain-check/world.ts';
import { bar, body, box, found, model, near, part, whole } from './lib/rain-check.mjs';

// ---- One drop.

const setUp = (list, rules = {}, sinks = []) => {
  const world = buildWorld(model(list));
  const faces = facesOf(world, buildBvh(world.corners));
  const paths = new Paths();
  const all = { ...defaultRules, ...rules };
  const pools = poolsOn(world, faces, all, paths, sinks);
  const water = waterOn(world, faces, all, paths, pools);
  pools.use(water);
  const name = (t) => (t < 0 ? 'air' : world.parts[world.part[t]].name);
  return { world, faces, paths, pools, water, name };
};
/** Lets one drop fall at x, y. Returns the points it passes, and the pools it fills on its way. */
const drop = (list, x, y, { rules, sinks, from = 100 } = {}) => {
  const m = setUp(list, rules, sinks);
  const { face } = m.faces.meet(x, y, from, 0, 0, -1, 200);
  const [px, py, pz] = face.at;
  let i = m.water.follow({ x: px, y: py, z: pz, on: [face] });
  m.pools.order();
  const way = [];
  for (; i >= 0; i = m.paths.next[i])
    way.push({
      x: m.paths.x[i],
      y: m.paths.y[i],
      z: m.paths.z[i],
      kind: m.paths.kind[i],
      gap: m.paths.gap[i],
      on: m.name(m.paths.tri[i]),
    });
  const pools = m.pools.list.filter((p) => p.into < 0);
  return { way, end: way.at(-1), pools, on: [...new Set(way.map((p) => p.on))] };
};

// ---- The whole model.

const roof = part(
  'roof',
  bar(
    [
      [0, 3],
      [12, 3],
      [12, 3.2],
      [4, 5.2],
      [0, 3.2],
    ],
    0,
    20,
  ),
);
const house = part('house', box(0.5, 19.5, 0.5, 11.5, 0, 3));
const balcony = part('balcony', box(5, 11, 11.5, 13, 1.4, 1.5));

// ---- The rain.

test('a wall in the open gets what ISO 15927-3 says', () => {
  for (const rate of [0.1, 1, 8, 100])
    for (const wind of [1, 6, 15, 30])
      for (const from of [0, 45, 100, 225]) {
        const s = steady(rate, wind, from);
        near(falls(s), rate, rate * 1e-9, 'on the ground');
        const all = (2 / 9) * wind * rate ** (8 / 9);
        near(onWall(s, from), all, all * 1e-9, `${rate} mm, ${wind} m/s from ${from}`);
        near(onWall(s, from + 40), all * Math.cos((40 / 180) * Math.PI), all * 1e-9);
        near(onWall(s, from + 180), 0, all * 1e-9);
      }
});

test('an eave keeps the wall dry as far down as the rain is slanted', () => {
  const [out, top] = [0.6, 6];
  const wall = part('wall', box(0, 12, 0, 0.3, 0, top));
  const eave = part('eave', box(-30, 42, -out, 0.3, top, top + 0.2));
  const storm = steady(10, 5, 180);
  const m = whole([wall, eave], { wanted: 6000, storm });
  const { tiles, world, rain } = m;
  // Rain that is driven sideways by `t` per metre of fall gets under the eave `out / t` below it.
  const rays = Array.from({ length: RAYS - 1 }, (_, k) => [rayOf(k)[1], storm.shares[k * 2 + 1]]);
  const sumOf = (share) => rays.reduce((sum, [y, w]) => sum + (y > 0 ? share(out / y) * w : 0), 0);
  const at = (down) => sumOf((dry) => (down > dry ? 1 : 0));
  const half = top / Math.round(top / tiles.size) / 2;
  let [seen, all] = [0, 0];
  for (let i = 0; i < tiles.count; i++) {
    const t = tiles.tri[i];
    if (m.name(t) !== 'wall' || world.normal[t * 3 + 1] > -0.9) continue;
    const down = top - tiles.point[i * 3 + 2];
    const [least, most] = [at(down - half - 1e-3), at(down + half + 1e-3)];
    const what = `${rain[i]} is not from ${least} to ${most}, ${down} m below the eave`;
    assert.ok(rain[i] > least - 1e-4 && rain[i] < most + 1e-4, what);
    seen++;
    all += rain[i] * tiles.area[i];
  }
  assert.ok(seen > 100, `${seen} tiles`);
  const want = 12 * sumOf((dry) => Math.max(0, top - dry));
  near(all, want, 0.01 * want, 'on the whole wall');
});

test('triangles as thin as a hair don’t throw the water off', () => {
  // A level floor of 10 by 6 m. Across it runs a seam of triangles nearly a metre long and less than a thousandth of a mm wide.
  const r = (
    (seed) => () =>
      (seed = (seed * 16807) % 2147483647) / 2147483647
  )(11);
  const n = 12;
  const seam = (from, side) =>
    Array.from({ length: n }, (_, i) => {
      const at = (i + from) / n;
      return [10 * at, 2 + 2 * at + side * (0.1 + r()) * 5e-7, 1];
    });
  const [upper, lower] = [seam(0.25, 1), seam(0.75, -1)];
  const [a, b, c, d] = [
    [0, 0, 1],
    [10, 0, 1],
    [10, 6, 1],
    [0, 6, 1],
  ];
  const [left, right] = [
    [0, 2, 1],
    [10, 4, 1],
  ];
  const [over, under] = [upper, lower].map((l) => [left, ...l, right]);
  const tris = [
    ...over.slice(1).map((p, i) => [d, over[i], p]),
    [d, right, c],
    ...under.slice(1).map((p, i) => [a, p, under[i]]),
    [a, b, right],
    [left, lower[0], upper[0]],
    ...upper.slice(1).map((p, i) => [upper[i], lower[i], p]),
    ...lower.slice(1).map((p, i) => [lower[i], p, upper[i + 1]]),
    [upper.at(-1), lower.at(-1), right],
  ];
  const { faces } = setUp([part('floor', tris)]);
  const along = Math.atan2(2, 10);
  for (let i = 0; i < 4000; i++) {
    // Half of them start on the seam or right beside it, and go along it.
    const by = i % 2 ? (r() - 0.5) * 1e-4 : (r() - 0.5) * 3;
    const x = 0.5 + r() * 9;
    const y = 2 + 0.2 * x + by;
    const turn = i % 2 ? along + (r() - 0.5) * 10 ** -(3 + r() * 7) : r() * 7;
    const w = { x: Math.cos(turn), y: Math.sin(turn), z: 0 };
    const { face } = faces.meet(x, y, 2, 0, 0, -1, 2);
    const want = Math.min((w.x > 0 ? 10 - x : -x) / w.x, (w.y > 0 ? 6 - y : -y) / w.y);
    const { far } = faces.walk(face.t, x, y, 1, w, Infinity);
    near(far, want, 1e-3, `from ${x}, ${y} along ${turn}:`);
  }
});

test('narrow strips and thin layers get the rain of their own area', () => {
  // On a deck of 40 by 8 m lies a layer that leaves 0.3 m free on both sides, with a painted line 2 mm thick.
  const list = [
    part('deck', box(0, 40, 0, 8, 5, 5.3)),
    part('layer', box(0, 40, 0.3, 7.7, 5.3, 5.35)),
    part('line', box(0, 40, 1, 1.12, 5.35, 5.352)),
  ];
  const wide = { deck: 0.6, layer: 7.28, line: 0.12 };
  for (const size of [0.9, 0.6, 0.41, 0.2])
    for (const order of [list, list.toReversed()]) {
      const { tiles, rain, world, total } = whole(order, { size });
      const got = { deck: 0, layer: 0, line: 0 };
      for (let i = 0; i < tiles.count; i++) {
        const { name } = world.parts[tiles.part[i]];
        got[name] += rain[i] * tiles.area[i];
        const y = tiles.point[i * 3 + 1];
        // No drop starts under the layer.
        if (rain[i] && name === 'deck') assert.ok(y < 0.3 || y > 7.7, `${y}`);
      }
      near(total, 3200, 20, `${size} m`);
      for (const [name, w] of Object.entries(wide))
        near(got[name], w * 400, 20, `${name} with tiles of ${size} m`);
    }
});

// ---- Ways, against a second method: a drop that only knows the slope under it, and takes steps of a millimetre.

test('ways lead where a drop with tiny steps gets to', () => {
  const size = 12;
  const z = (x, y) =>
    20 +
    0.75 * y +
    0.35 * Math.sin(1.3 * x + 0.4) * Math.cos(0.9 * y) +
    0.2 * Math.sin(0.7 * x - 1.7 * y);
  // Squares of 1 m, each cut in two, on a block with upright sides.
  const [top, tris] = [[], []];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const [a, b, c, d] = [
        [x, y],
        [x + 1, y],
        [x + 1, y + 1],
        [x, y + 1],
      ].map(([i, j]) => [i, j, z(i, j)]);
      top.push([a, b, c], [a, c, d]);
      const down = (p) => [p[0], p[1], 0];
      for (const [p, q, side] of [
        [a, b, y === 0],
        [b, c, x === size - 1],
        [c, d, y === size - 1],
        [d, a, x === 0],
      ])
        if (side) tris.push([down(p), down(q), q], [down(p), q, p]);
      tris.push([down(a), down(c), down(b)], [down(a), down(d), down(c)]);
    }
  const m = setUp([part('hills', [...top, ...tris])]);
  /** The triangle at a point: one of its corners, and how much it falls per metre along x and y. */
  const under = (x, y) => {
    const [i, j] = [x, y].map((v) => Math.min(size - 1, Math.max(0, Math.floor(v))));
    const [a, b, c] = top[(j * size + i) * 2 + (x - i < y - j ? 1 : 0)];
    const [u, v] = [b, c].map((p) => p.map((q, k) => q - a[k]));
    const up = u[0] * v[1] - u[1] * v[0];
    return { a, gx: (u[1] * v[2] - u[2] * v[1]) / up, gy: (u[2] * v[0] - u[0] * v[2]) / up };
  };
  const step = 1e-3;
  const slow = (x, y) => {
    while (x > 0 && y > 0 && x < size && y < size) {
      const [i, j] = [Math.round(x), Math.round(y)];
      if (i % size && j % size && Math.hypot(x - i, y - j) < step * 2) {
        // Where the triangles meet, it looks around and takes the lowest point a centimetre away.
        let low = Infinity;
        for (let k = 0; k < 3600; k++) {
          const p = [
            i + Math.cos((k * Math.PI) / 1800) / 100,
            j + Math.sin((k * Math.PI) / 1800) / 100,
          ];
          const { a, gx, gy } = under(...p);
          const h = a[2] - gx * (p[0] - a[0]) - gy * (p[1] - a[1]);
          if (h < low) [low, x, y] = [h, ...p];
        }
      }
      const { gx, gy } = under(x, y);
      const l = Math.hypot(gx, gy);
      x += (gx / l) * step;
      y += (gy / l) * step;
    }
    return [x, y];
  };
  let same = 0;
  const all = 300;
  for (let n = 0; n < all; n++) {
    // Spread evenly, never on an edge.
    const [x, y] = [((n * 0.7548776662) % 1) * size, ((n * 0.569840291) % 1) * size];
    const { face } = m.faces.meet(x, y, 100, 0, 0, -1, 200);
    let i = m.water.follow({ x, y, z: face.at[2], on: [face] });
    while (m.paths.next[i] >= 0) i = m.paths.next[i];
    const [ex, ey] = slow(x, y);
    if (Math.hypot(m.paths.x[i] - ex, m.paths.y[i] - ey) < 0.05) same++;
  }
  // Where the ground parts, a millimetre can decide which way a drop takes.
  assert.ok(same >= all - 3, `${same} of ${all}`);
});

// ---- Water on one roof.

test('a gable roof shares the rain between its eaves by their area', () => {
  // The ridge lies at a third of the depth, and a balcony catches six of twenty metres of one eave.
  const flips = {
    'as drawn': () => false,
    'every face turned round': () => true,
    'a third of the faces turned round': (t, i) => (t * 7 + i) % 3 === 0,
  };
  for (const [what, flip] of Object.entries(flips)) {
    const list = [roof, house, balcony].map((p, i) => ({
      ...p,
      tris: p.tris.map((t, k) => (flip(k, i) ? [t[0], t[2], t[1]] : t)),
    }));
    const m = whole(list, { wanted: 12_000 });
    // 20 × 12 m of roof, and a strip of 6 × 1 m of balcony beyond it.
    near(m.total, 2460, 10, what);
    near(m.ends.ground, m.total, 0.01, what);
    let north = 0;
    let onto = 0;
    m.paths.kind.subarray(0, m.paths.size).forEach((kind, i) => {
      if (kind !== MOVE.fall || m.name(m.paths.tri[i]) !== 'roof') return;
      if (m.paths.y[i] < 4) north += m.flow[i];
      const next = m.paths.next[i];
      if (m.paths.tri[next] >= 0 && m.name(m.paths.tri[next]) === 'balcony') onto += m.flow[i];
    });
    near(north / 2400, 1 / 3, 1e-3, what);
    near(onto / 2400, 0.2, 3e-3, what);
  }
});

test('a dip in a flat roof holds as much as its shape', () => {
  // A pyramid of 4 × 4 m, 40 mm deep, in a roof of 10 × 10 m.
  const z = 5;
  const dip = body(
    [
      [0, 0, z],
      [10, 0, z],
      [10, 10, z],
      [0, 10, z],
      [3, 3, z],
      [7, 3, z],
      [7, 7, z],
      [3, 7, z],
      [5, 5, z - 0.04],
      [0, 0, 4],
      [10, 0, 4],
      [10, 10, 4],
      [0, 10, 4],
    ],
    [
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
      [4, 5, 8],
      [5, 6, 8],
      [6, 7, 8],
      [7, 4, 8],
      [9, 12, 11, 10],
      [0, 9, 10, 1],
      [1, 10, 11, 2],
      [2, 11, 12, 3],
      [3, 12, 9, 0],
    ],
  );
  const { pools, end } = drop([part('roof', dip)], 4.2, 4.9);
  assert.equal(pools.length, 1);
  near(pools[0].volume * 1000, 213.33, 3, 'litres');
  near(pools[0].depth, 0.04, 1e-3, 'depth');
  near(pools[0].level, 5, 1e-3, 'level');
  assert.equal(end.kind, END.ground);
});

const slab = part('slab', box(0, 10, 0, 8, 2.8, 3));
/** Walls of 200 mm around the slab, `z` high, with an opening from `y` in the east one. */
const parapet = (z, y, width = 0.1, high = 0.1) => [
  part('south', box(0, 10, 0, 0.2, 3, z)),
  part('north', box(0, 10, 7.8, 8, 3, z)),
  part('west', box(0, 0.2, 0.2, 7.8, 3, z)),
  ...(y === undefined
    ? [part('east', box(9.8, 10, 0.2, 7.8, 3, z))]
    : [
        part('east 1', box(9.8, 10, 0.2, y, 3, z)),
        part('east 2', box(9.8, 10, y + width, 7.8, 3, z)),
        part('lintel', box(9.8, 10, y, y + width, 3 + high, z)),
      ]),
];
const inside = 9.6 * 7.6;

test('a parapet without an outlet fills up and runs over', () => {
  const { pools, end } = drop([slab, ...parapet(3.3)], 3, 3);
  near(pools[0].area, inside, 0.4, 'area');
  near(pools[0].depth, 0.3, 1e-3, 'depth');
  near(pools[0].volume * 1000, inside * 300, 150, 'litres');
  assert.equal(end.kind, END.ground);
});

test('a parapet that is too high to fill up keeps the water', () => {
  const { pools, end } = drop([slab, ...parapet(5)], 3, 3);
  assert.equal(pools[0].sealed, true);
  assert.equal(end.kind, END.stays);
});

test('an outlet of 100 mm in the parapet is found wherever it is', () => {
  for (let y = 5; y < 5.17; y += 0.0131) {
    const { way, pools } = drop([slab, ...parapet(3.3, y)], 3, 3);
    near(pools[0].depth, 0, 1e-3, `depth with the outlet at ${y}`);
    const out = way.find((p) => p.x > 9.99);
    assert.ok(out.y > y && out.y < y + 0.1, `leaves at ${out.y} with the outlet at ${y}`);
  }
});

test('an outlet above the roof leaves water behind', () => {
  const sill = part('sill', box(9.8, 10, 5.05, 5.15, 3, 3.06));
  const { way, pools } = drop([slab, ...parapet(3.3, 5.05), sill], 3, 3);
  near(pools[0].depth, 0.06, 1e-3, 'depth');
  near(pools[0].volume * 1000, inside * 60, 40, 'litres');
  const out = way.find((p) => p.x > 9.99);
  assert.ok(out.y > 5.05 && out.y < 5.15);
});

test('joints up to 10 mm count as closed, wider ones let water through', () => {
  near(drop([slab, ...parapet(3.3, 5.05, 0.008)], 3, 3).pools[0].depth, 0.3, 2e-3, '8 mm');
  near(drop([slab, ...parapet(3.3, 5.05, 0.05)], 3, 3).pools[0].depth, 0, 1e-3, '50 mm');
  // Two slabs beside each other, 6 mm apart: water runs on over the joint.
  const halves = [part('one', box(0, 5, 0, 8, 2.8, 3)), part('two', box(5.006, 10, 0, 8, 2.8, 3))];
  near(drop([...halves, ...parapet(3.3)], 3, 3).pools[0].area, inside, 0.6, 'area');
});

test('water runs on over the joint between two solids of one element that touch', () => {
  /** Part of a deck from `y0` to `y1`, with the heights of its top at both ends. */
  const piece = (y0, y1, z0, z1, ...x) =>
    bar(
      [
        [y0, 2.8],
        [y1, 2.8],
        [y1, z1],
        [y0, z0],
      ],
      ...x,
    );
  // A fall of 1:50 all the way. The second piece is wider, and a little lower or higher.
  for (const up of [0, -3e-3, 3e-3]) {
    const deck = [
      part('deck', [...piece(0, 3, 3.2, 3.14, 0, 5), ...piece(3, 6, 3.14 + up, 3.08 + up, -1, 6)]),
    ];
    const { way, end } = drop(deck, 2.5, 1);
    const over = way.findIndex((p) => p.y > 5.99);
    assert.ok(over > 0, `${up} m: it ends at ${end.y}`);
    // On top all the way.
    for (const { y, z } of way.slice(0, over)) near(z, 3.2 - y / 50, 4e-3, `height at ${y}`);
    // Both tops get their rain, although they count as one plane.
    near(whole(deck, { wanted: 300 }).total, 360, 0.5, `litres, ${up} m`);
  }
  // Two level pieces: nothing goes down between them.
  const level = [part('deck', [...box(0, 5, 0, 3, 2.8, 3.2), ...box(-1, 6, 3, 6, 2.8, 3.2)])];
  const { paths, flow } = whole(level, { wanted: 300 });
  for (let i = 0; i < paths.size; i++) {
    const [x, y] = [paths.x[i], paths.y[i]];
    if (paths.next[i] >= 0 || !flow[i]) continue;
    assert.ok(Math.abs(y - 3) > 0.02 || x < 0.02 || x > 4.98, `down the joint at ${x} ${y}`);
  }
});

test('water on a level deck goes down an open joint, not across it', () => {
  // Two level slabs side by side, 6 × 2 m each, and a rim around both.
  const deck = (joint) => [
    part('left', box(0, 3 - joint / 2, 0, 4, 2, 2.3)),
    part('right', box(3 + joint / 2, 6, 0, 4, 2, 2.3)),
    part('rim', [
      ...box(-0.2, 6.2, -0.2, 0, 1.9, 2.6),
      ...box(-0.2, 6.2, 4, 4.2, 1.9, 2.6),
      ...box(-0.2, 0, 0, 4, 1.9, 2.6),
      ...box(6, 6.2, 0, 4, 1.9, 2.6),
    ]),
  ];
  const rules = { ground: 0 };
  // Closed: the water has to rise 300 mm, up to the top of the rim.
  const shut = whole(deck(0.008), { rules });
  near(Math.max(...shut.pools.map((p) => p.depth)), 0.3, 2e-3);
  // Open: it falls through, right below the joint.
  const open = whole(deck(0.04), { rules });
  assert.ok(open.pools.every((p) => p.depth < 5e-3));
  let through = 0;
  const { next, x, y } = open.paths;
  for (let i = 0; i < open.paths.size; i++)
    if (next[i] < 0 && Math.abs(x[i] - 3) < 0.05 && y[i] > 0 && y[i] < 4) through += open.flow[i];
  // And with it what falls on the inner half of the rim.
  near(through, 240, 25);
});

test('drains and holes take the water', () => {
  const drain = part('drain', box(6, 6.2, 4, 4.2, 2.9, 3.02), { role: 'drain' });
  assert.equal(drop([slab, drain, ...parapet(3.3)], 3, 3).end.kind, END.drain);
  const added = { x: 6, y: 4, r: 0.1, zMin: 2.9, zMax: 3.2, end: END.added };
  assert.equal(drop([slab, ...parapet(3.3)], 3, 3, { sinks: [added] }).end.kind, END.added);
  // A hole of 100 mm, in a slab made of one body and of four.
  const [x0, x1, y0, y1] = [6.03, 6.13, 4.07, 4.17];
  const outer = [
    [0, 0],
    [10, 0],
    [10, 8],
    [0, 8],
  ];
  const inner = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const at = (z) => [...outer, ...inner].map((p) => [...p, z]);
  const frame = body(
    [...at(2.8), ...at(3)],
    [0, 1, 2, 3].flatMap((i) => {
      const j = (i + 1) % 4;
      return [
        [8 + i, 8 + j, 12 + j, 12 + i],
        [j, i, 4 + i, 4 + j],
        [i, j, 8 + j, 8 + i],
        [4 + j, 4 + i, 12 + i, 12 + j],
      ];
    }),
  );
  const boxes = [
    ...box(0, x0, 0, 8, 2.8, 3),
    ...box(x1, 10, 0, 8, 2.8, 3),
    ...box(x0, x1, 0, y0, 2.8, 3),
    ...box(x0, x1, y1, 8, 2.8, 3),
  ];
  for (const tris of [frame, boxes]) {
    const { way, pools } = drop([part('slab', tris), ...parapet(3.3)], 3, 3);
    near(pools[0].depth, 0, 1e-3, 'depth');
    const out = way.find((p) => p.z < 2.95);
    assert.ok(out.x > x0 - 0.02 && out.x < x1 + 0.02 && out.y > y0 - 0.02 && out.y < y1 + 0.02);
  }
});

/** A deck of 20 × 6 m that falls 2 % to a kerb of 120 mm, and `long` along it. */
const deck = (long) => {
  const z = (x, y) => 5 - 0.02 * y - long * x;
  const foot = [
    [0, 0],
    [20, 0],
    [20, 6],
    [0, 6],
  ];
  return part(
    'deck',
    body(
      [...foot.map((p) => [...p, 4.5]), ...foot.map((p) => [...p, z(...p)])],
      [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ],
    ),
  );
};
const kerb = part('kerb', box(0, 20, 6, 6.3, 4.4, 5));

test('water on a deck runs along the kerb to the low end', () => {
  const { way, pools } = drop([deck(0.01), kerb], 5, 3);
  assert.equal(pools.length, 0);
  assert.ok(way.some((p) => p.kind === MOVE.corner));
  const off = way.find((p) => p.kind === MOVE.fall);
  near(off.x, 20, 0.02, 'leaves at x');
  near(off.y, 6, 0.02, 'leaves at y');
});

test('a deck with closed ends holds a wedge of water', () => {
  const ends = [
    part('end 1', box(-0.2, 0, 0, 6.3, 4.4, 5.02)),
    part('end 2', box(20, 20.2, 0, 6.3, 4.4, 5.02)),
  ];
  const { pools } = drop([deck(0), kerb, ...ends], 5, 3);
  near(pools[0].level, 5, 1e-3, 'level');
  near(pools[0].area, 120, 1.5, 'area');
  near(pools[0].volume * 1000, 7200, 80, 'litres');
});

test('two pits in one basin become one pool once both are full', () => {
  const section = [
    [0, 0.8],
    [8, 0.8],
    [8, 1.1],
    [6, 1],
    [4, 1.05],
    [2, 1],
    [0, 1.1],
  ];
  const floor = part('floor', bar(section, 0, 5));
  const walls = (last) => [
    part('w1', box(-0.2, 0, -0.2, 8.2, 0.8, 1.3)),
    part('w2', box(5, 5.2, -0.2, 8.2, 0.8, 1.3)),
    part('w3', box(0, 5, -0.2, 0, 0.8, 1.3)),
    part('w4', box(0, 5, 8, 8.2, 0.8, last)),
  ];
  const shut = drop([floor, ...walls(1.3)], 2, 1).pools;
  assert.equal(shut.length, 1);
  near(shut[0].level, 1.3, 2e-3, 'level');
  near(shut[0].volume * 1000, 10_500, 100, 'litres');
  const open = drop([floor, ...walls(1.1)], 2, 1).pools;
  near(open[0].level, 1.1, 2e-3, 'level');
  near(open[0].volume * 1000, 2500, 40, 'litres');
});

test('basins within a basin become one pool, whichever fills up first', () => {
  const pits = [0, 1, 2, 3, 4].map((i) =>
    part(`pit ${i}`, box(i * 1.1, i * 1.1 + 1, 0, 2, -0.5, 0)),
  );
  const walls = [0.02, 0.06, 0.03, 0.05].map((h, i) =>
    part(`wall ${i}`, box(i * 1.1 + 1, i * 1.1 + 1.1, 0, 2, -0.5, h)),
  );
  const rim = part('rim', [
    ...box(-0.1, 0, -0.1, 2.1, -0.5, 0.1),
    ...box(5.4, 5.5, -0.1, 2.1, -0.5, 0.1),
    ...box(0, 5.4, -0.1, 0, -0.5, 0.1),
    ...box(0, 5.4, 2, 2.1, -0.5, 0.1),
  ]);
  // 100 mm of water on 5.4 m x 2 m, less the walls that stand in it.
  const litres = 1080 - 200 * (0.02 + 0.06 + 0.03 + 0.05);
  for (const order of [
    [0, 1, 2, 3, 4],
    [2, 0, 3, 1, 4],
    [3, 4, 0, 1, 2],
    [4, 2, 1, 0, 3],
  ]) {
    const { pools, of } = found([...order.map((i) => pits[i]), ...walls, rim], 'stands', {
      wanted: 300,
    });
    assert.equal(of.length, 1, `findings, ${order}`);
    assert.equal(of[0].places.length, 1, `places, ${order}`);
    near(of[0].places[0].place.depth, 0.1, 1e-3, 'depth');
    near(of[0].places[0].place.litres, litres, 10, 'litres');
    assert.equal(pools.filter((p) => p.into < 0 && p.depth > 5e-3).length, 1);
  }
});

test('trays run over one into the next', () => {
  const section = [
    [0, 0],
    [6.2, 0],
    [6.2, 1.04],
    [6, 1.04],
    [6, 1],
    [4.2, 1],
    [4.2, 1.52],
    [4, 1.52],
    [4, 1.5],
    [2.2, 1.5],
    [2.2, 2.03],
    [2, 2.03],
    [2, 2],
    [0.2, 2],
    [0.2, 2.05],
    [0, 2.05],
  ];
  const sides = [
    part('side 1', box(-0.2, 0, 0, 6.2, 0, 2.4)),
    part('side 2', box(5, 5.2, 0, 6.2, 0, 2.4)),
  ];
  const { pools, end } = drop([part('steps', bar(section, 0, 5)), ...sides], 2, 1);
  assert.deepEqual(
    pools.map((p) => Math.round(p.level * 1000)).sort((a, b) => b - a),
    [2030, 1520, 1040],
  );
  for (const [level, litres] of [
    [2.03, 270],
    [1.52, 180],
    [1.04, 360],
  ])
    near(pools.find((p) => Math.abs(p.level - level) < 5e-3).volume * 1000, litres, 6, 'litres');
  assert.equal(end.kind, END.ground);
});

// ---- What the page lists.

/** A wall that looks south, 6 m wide and 6 m high, with rain on it. */
const south = part('wall', box(0, 6, 0, 0.3, 0, 6));
/** Something that stands out of it, from its section in y and z. */
const ledge = (section, name = 'ledge') => part(name, bar(section, 0, 6));

test('a sill keeps water off the wall when it stands out far enough', () => {
  const sill = (out) =>
    ledge([
      [-out, 2.95],
      [0.1, 2.95],
      [0.1, 3.02],
      [-out, 3],
    ]);
  const short = found([south, sill(0.025)], 'close');
  assert.equal(short.of.length, 1);
  const [{ place, litres }] = short.of[0].places;
  near(place.gap, 0.025, 1e-3);
  near(place.length, 6, 0.3);
  // All the rain on the three metres of wall above it, and on the top of the wall.
  near(litres, short.total * 0.55, short.total * 0.15);
  assert.equal(found([south, sill(0.045)], 'close').of.length, 0);
});

test('water runs back under an edge whose underside climbs, not under a level one', () => {
  const canopy = (rise) =>
    ledge([
      [-0.8, 3],
      [0.1, 3 - rise],
      [0.1, 3.4],
      [-0.8, 3.2],
    ]);
  // Climbs outwards by 14 degrees: what gets to the front edge finds its way back to the wall.
  const back = found([south, canopy(0.225)], 'back');
  assert.equal(back.of.length, 1);
  near(back.of[0].places[0].place.gap, 0.8, 0.02);
  assert.equal(found([south, canopy(0)], 'back').of.length, 0);
});

test('water along the lower edge of a beam goes on down the post that it meets', () => {
  // The beam falls 1:4 towards the post. Its underside does too, so water runs along its edges.
  const at = (x, y, up) => [x, y, 4 - x / 4 + up];
  const corners = [0, 0.4].flatMap((up) => [
    at(0, 0, up),
    at(4, 0, up),
    at(4, 0.2, up),
    at(0, 0.2, up),
  ]);
  const beam = part(
    'beam',
    body(corners, [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ]),
  );
  const post = part('post', box(4, 4.2, -0.1, 0.3, 0, 5));
  const m = whole([beam, post], { storm: steady(10, 5, 180), wanted: 400 });
  near((m.ends.stays ?? 0) + (m.ends.lost ?? 0), 0, 1e-6, 'litres that get stuck');
  let checked = 0;
  for (let i = 0; i < m.tiles.count; i++) {
    const t = m.tiles.tri[i];
    if (m.name(t) !== 'beam' || m.world.normal[t * 3 + 1] > -0.9) continue;
    let k = i;
    while (m.paths.next[m.paths.next[k]] >= 0) k = m.paths.next[k];
    assert.equal(m.name(m.paths.tri[k]), 'post');
    checked++;
  }
  assert.ok(checked > 10);
});

test('a window under a wall gets the water of the wall above it', () => {
  // The window is flush with the wall, in an opening of 2 × 1.5 m.
  const wall = part('wall', [
    ...box(0, 2, 0, 0.3, 0, 6),
    ...box(4, 6, 0, 0.3, 0, 6),
    ...box(2, 4, 0, 0.3, 0, 1),
    ...box(2, 4, 0, 0.3, 2.5, 6),
  ]);
  const window = part('window', box(2, 4, 0, 0.08, 1, 2.5), { cls: 'IfcWindow' });
  const m = found([wall, window], 'opening');
  assert.equal(m.of.length, 1);
  const [{ place, litres }] = m.of[0].places;
  assert.equal(m.world.parts[place.onto].name, 'window');
  near(place.at[2], 2.5, 0.05);
  // Two of six metres, three and a half metres high (ISO 15927-3), and some of the 6 litres on top of the wall.
  const wet = (2 / 9) * 5 * 10 ** (8 / 9) * 2 * 3.5;
  assert.ok(litres > wet * 0.97 && litres < wet * 1.03 + 6, `${litres}, not ${wet}`);
});

test('level and nearly level decks are listed with their fall', () => {
  const deck = (fall) =>
    ledge([
      [-2, 2.8],
      [0.1, 2.8],
      [0.1, 3 + 2.1 * fall],
      [-2, 3],
    ]);
  const flat = found([south, deck(0)], 'level');
  assert.equal(flat.of.length, 1);
  near(flat.of[0].places[0].place.area, 12, 0.3);
  const gentle = found([south, deck(0.01)], 'level');
  near(gentle.of[0].places[0].place.fall, 0.01, 1e-4);
  near(gentle.of[0].places[0].place.area, 12, 0.3);
  assert.equal(found([south, deck(0.02)], 'level').of.length, 0);
  // All of it is marked in the picture, to within a row of tiles along the wall.
  for (const { of, tiles } of [flat, gentle])
    near(
      of[0].places[0].place.tiles.reduce((sum, i) => sum + tiles.area[i], 0),
      12,
      6 * tiles.size,
    );
});

test('a roof without an eave sends its water down the wall', () => {
  const lid = (out) =>
    part(
      'lid',
      bar(
        [
          [-out, 6],
          [5, 6],
          [5, 6.5],
          [-out, 6.05],
        ],
        0,
        6,
      ),
    );
  const block = part('block', box(0, 6, 0, 5, 0, 6));
  const bare = found([block, lid(0)], 'down');
  assert.equal(bare.of.length, 1);
  const { place } = bare.of[0].places[0];
  near(place.area, 30, 0.1);
  assert.equal(bare.world.parts[place.onto].name, 'block');
  assert.equal(found([block, lid(0.3)], 'down').of.length, 0);
});

test('a spout pours the water of the whole roof onto one spot', () => {
  // A tray with a gap of 200 mm in its rim, and its floor falling towards it.
  const floor = part(
    'floor',
    body(
      [
        [0, 0, 5],
        [6, 0, 5],
        [6, 4, 5.2],
        [0, 4, 5.2],
        [0, 0, 4.8],
        [6, 0, 4.8],
        [6, 4, 4.8],
        [0, 4, 4.8],
      ],
      [
        [0, 1, 2, 3],
        [4, 7, 6, 5],
        [4, 5, 1, 0],
        [5, 6, 2, 1],
        [6, 7, 3, 2],
        [7, 4, 0, 3],
      ],
    ),
  );
  const rim = part('rim', [
    ...box(0, 2.9, -0.2, 0, 4.8, 5.4),
    ...box(3.1, 6, -0.2, 0, 4.8, 5.4),
    ...box(-0.2, 0, -0.2, 4.2, 4.8, 5.4),
    ...box(6, 6.2, -0.2, 4.2, 4.8, 5.4),
    ...box(0, 6, 4, 4.2, 4.8, 5.4),
  ]);
  const m = found([floor, rim], 'pours', { storm: steady(10, 0, 0), rules: { ground: 0 } });
  assert.equal(m.of.length, 1);
  const { place, litres } = m.of[0].places[0];
  near(place.at[0], 3, 0.15);
  near(place.height, 4.8, 0.01);
  // Six by four metres, and part of the rim.
  assert.ok(litres > 230 && litres < 285, `${litres}`);
});

test('the amounts add up', () => {
  const m = found([roof, house, balcony], 'pours');
  const t = totalsOf(m.paths, m.flow);
  near(t.all, m.total, 0.01);
  near(t.drips + t.runs + t.drained + t.stays + t.inside + t.lost, t.all, 0.01);
  // The water on a wall without anything above it grows by the rain on every metre: check it near the ground.
  const wall = found([south], 'down');
  const film = filmOf(traceOf(wall.tiles, wall.paths), wall.flow, wall.tiles.beside);
  const { tiles, world } = wall;
  let seen = 0;
  for (let i = 0; i < tiles.count; i++) {
    const [x, , z] = [0, 1, 2].map((a) => tiles.point[i * 3 + a]);
    const n = tiles.tri[i] * 3;
    if (world.normal[n + 1] > -0.9 || Math.abs(z - 1) > 0.2 || Math.abs(x - 3) > 2) continue;
    // Rain on the wall, and what the top of the wall sheds to this side.
    const above = (6 - z) * wall.rain[i];
    near(film[i], above, above * 0.15, `film at ${x} ${z}`);
    seen++;
  }
  assert.ok(seen > 10);
  assert.ok(amountAt({ nodes: [] }, m.flow) === 0);
});

test('what gets the most water comes first, and next to nothing comes last', () => {
  const parts = ['Waterproofing', 'Flat roof'].map((name) => ({
    guid: '',
    cls: '',
    name,
    type: '',
  }));
  const places = [
    { kind: 'inside' },
    // A pocket the size of a hand, and a larger dent.
    { kind: 'stands', depth: 0.27, area: 0.0065, litres: 0.9 },
    { kind: 'stands', depth: 0.025, area: 0.03, litres: 0.3 },
    { kind: 'down', area: 20, length: 4 },
    { kind: 'down', area: 20, length: 4, part: 1 },
  ].map((p, i) => ({ part: 0, onto: -1, nodes: Uint32Array.of(i), ...p }));
  const listed = (inside) =>
    findingsOf(places, parts, Float64Array.of(inside, 17, 330, 900, 800), 0.05, 1000);
  const list = listed(0.4);
  assert.deepEqual(
    list.map((f) => [f.kind, f.minor]),
    [
      ['stands', false],
      ['down', false],
      ['down', false],
      ['inside', true],
    ],
  );
  assert.equal(measure(list[0], 'hour'), '25\u00a0mm deep');
  assert.deepEqual(
    list.slice(1, 3).map((f) => tell(f.places[0].place, parts).title),
    ['Water from above runs down the side', 'Roof water runs down the side'],
  );
  assert.equal(listed(5)[0].kind, 'inside');
});

test('faces that are there twice or point the wrong way change nothing', () => {
  const house = sampleHouse();
  const { indices, triPart, parts, positions } = house;
  const corners = positions.length / 3;
  const every = [...triPart.keys()];
  /** The house with these triangles after its own: `other` turns them round, `copy` makes them parts of their own. */
  const more = (tris, { other = false, copy = false } = {}) => ({
    ...house,
    positions: Float32Array.from([...positions, ...(copy ? positions : [])]),
    indices: Uint32Array.from([
      ...indices,
      ...tris.flatMap((t) =>
        (other ? [0, 2, 1] : [0, 1, 2]).map((k) => indices[t * 3 + k] + (copy ? corners : 0)),
      ),
    ]),
    triPart: Uint32Array.from([
      ...triPart,
      ...tris.map((t) => triPart[t] + (copy ? parts.length : 0)),
    ]),
    parts: copy ? [...parts, ...parts] : parts,
  });
  const turned = { ...house, indices: indices.slice() };
  for (let t = 0; t < triPart.length; t += 2) {
    const [b, c] = [indices[t * 3 + 1], indices[t * 3 + 2]];
    turned.indices.set([c, b], t * 3 + 1);
  }
  // Tiles of the same size, or a model with more faces would be looked at less closely.
  const told = (input, size) => {
    const m = found(input, 'stands', size ? { size } : {});
    const list = m.all.map((f) => `${f.kind} ${nameOf(m.world.parts[f.places[0].place.part])}`);
    return { total: m.total, ends: m.ends, list: list.sort(), size: m.tiles.size };
  };
  const want = told(house);
  assert.ok(want.list.length > 5);
  for (const [name, input] of Object.entries({
    twice: more(every),
    'both sides': more(every, { other: true }),
    'some twice': more(every.filter((t) => t % 3 === 0)),
    'every part twice': more(every, { copy: true }),
    'half of them turned round': turned,
  })) {
    const got = told(input, want.size);
    assert.deepEqual(got.list, want.list, name);
    near(got.total, want.total, 0.01 * want.total, name);
    for (const end of Object.keys(want.ends))
      near(got.ends[end], want.ends[end], 0.02 * want.total, `${name}, ${end}`);
  }
});
