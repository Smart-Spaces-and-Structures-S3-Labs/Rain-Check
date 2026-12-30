import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, dishes, screed, suits, withFixes } from '../src/lib/rain-check/fixes.ts';
import { Paths } from '../src/lib/rain-check/paths.ts';
import { steady } from '../src/lib/rain-check/rain.ts';
import { nameOf, takenBy } from '../src/lib/rain-check/results.ts';
import { sampleHouse } from '../src/lib/rain-check/sample-house.ts';
import { ordered, passOn, share } from '../src/lib/rain-check/spread.ts';
import { followDrop, tellChange, tellExtent, tellFix } from '../src/lib/rain-check/tell.ts';
import { bar, box, found, model, near, part } from './lib/rain-check.mjs';

const key = (f, parts) => `${f.kind} ${nameOf(parts[f.places[0].place.part])}`;
/** The findings of a model as it is, and a function that adds one fix to it and checks it again. */
const tried = (list, options) => {
  const input = Array.isArray(list) ? model(list) : list;
  const before = found(input, '', options);
  return {
    input,
    before,
    fix(kind, name, size) {
      const f = before.all.find((o) => key(o, before.world.parts) === name);
      assert.ok(f, `${name} is not among ${before.all.map((o) => key(o, before.world.parts))}`);
      const added = build([{ kind, places: f.places.map((p) => p.place), size }]);
      // In tiles of the same size, as the page does it.
      const after = found(withFixes(input, added), '', {
        ...options,
        size: before.tiles.size,
        sinks: added.sinks,
      });
      const now = after.all.filter((o) => key(o, after.world.parts) === name);
      return { f, added, after, left: now.reduce((s, o) => s + o.litres, 0) };
    },
  };
};

// ---- Level areas.

test('water of a level area leaves all along its edge', () => {
  // A level strip, 12 m long and 3 m wide, closed on three sides. The other end is open, and a wall in the middle leaves
  // 0.6 m free on one side, so the shortest ways all go past that corner.
  const strip = part('strip', box(0, 12, 0, 3, 2, 3));
  const rim = [
    part('north', box(0, 12, 3, 3.2, 2, 3.5)),
    part('south', box(0, 12, -0.2, 0, 2, 3.5)),
    part('west', box(-0.2, 0, -0.2, 3.2, 2, 3.5)),
    part('middle', box(6, 6.2, 0.6, 3, 2, 3.5)),
  ];
  const { spreads, flow, paths, total, order } = found([strip, ...rim], 'level', {
    storm: steady(10, 0, 0),
    rules: { ground: 0 },
  });
  const wide = spreads.find((s) => s.exits.length > 10);
  const out = [...wide.exits].filter((i) => Math.abs(paths.x[i] - 12) < 0.2).map((i) => flow[i]);
  const mean = out.reduce((a, b) => a + b, 0) / out.length;
  assert.ok(mean * out.length > 0.9 * 12 * 3 * 10, 'most of the water leaves at the open end');
  assert.ok(Math.max(...out) < mean * 1.6, `${Math.max(...out)} at one spot, ${mean} on average`);
  // Nothing gets lost on the way, and every point comes once.
  let ends = 0;
  for (let i = 0; i < paths.size; i++) if (paths.next[i] < 0) ends += flow[i];
  near(ends, total, 1e-3 * total);
  assert.equal(new Set(order).size, order.length);
  assert.equal(order.filter((i) => i >= 0).length, paths.size);
});

test('shared water keeps its amount, and areas that feed each other keep their shortest ways', () => {
  const s = {
    exits: Int32Array.from([0, 1, 2]),
    from: Int32Array.from([0, 2, 5, 6]),
    to: Int32Array.from([0, 1, 0, 1, 2, 2]),
    share: Float32Array.from([0.5, 0.5, 0.25, 0.5, 0.25, 1]),
  };
  const flow = Float64Array.from([4, 8, 1]);
  share(s, flow);
  assert.deepEqual([...flow], [4, 6, 3]);
  // Points 0 and 1 are the ways out of one area. The water of 0 comes back into it by 2, which leads to 1.
  const paths = new Paths();
  for (let i = 0; i < 4; i++) paths.add(i, 0, 0, 0, 1, 0);
  paths.next.set([2, 3, 1, -1]);
  const two = {
    exits: Int32Array.from([0, 1]),
    from: Int32Array.from([0, 2, 4]),
    to: Int32Array.from([0, 1, 0, 1]),
    share: Float32Array.from([0.5, 0.5, 0.5, 0.5]),
  };
  const all = ordered(paths, [two]);
  assert.equal(all.spreads.length, 0);
  const amounts = Float64Array.from([1, 0, 0, 0]);
  passOn(all, amounts);
  assert.deepEqual([...amounts], [1, 1, 1, 1]);
});

// ---- Fixes.

test('every fix takes away what it is for, on the sample house', () => {
  const house = tried(sampleHouse(), {
    wanted: 12000,
    storm: steady(10, 5, 225),
    rules: { ground: 0 },
  });
  const { parts } = house.before.world;
  let count = 0;
  for (const f of house.before.all)
    for (const kind of suits(f.places[0].place)) {
      const name = key(f, parts);
      const { left, after, added } = house.fix(kind, name);
      assert.ok(left < f.litres * 0.01, `${kind} for ${name}: ${left} of ${f.litres} l/h are left`);
      // Nothing worse comes instead. An outlet alone leaves the roof level, though.
      const old = new Set(house.before.all.map((o) => key(o, parts)));
      const fresh = after.all.filter((o) => !old.has(key(o, after.world.parts)));
      for (const o of fresh)
        assert.ok(
          (kind === 'outlet' && o.kind === 'level') || o.litres < f.litres * 0.1,
          `${kind} for ${name} causes ${key(o, after.world.parts)}, ${o.litres} l/h`,
        );
      near(after.total, house.before.total, 0.05 * house.before.total, 'rain');
      assert.ok(added.parts.every((p) => p.info.mine));
      count++;
    }
  assert.ok(count >= 11, `${count} fixes`);
});

test('an outlet takes all the water that stood on a roof', () => {
  const roof = [
    part('roof', box(0, 6, 0, 4, 2.8, 3)),
    part('rim', [
      ...box(-0.2, 6.2, -0.2, 0, 2.8, 3.3),
      ...box(-0.2, 6.2, 4, 4.2, 2.8, 3.3),
      ...box(-0.2, 0, 0, 4, 2.8, 3.3),
      ...box(6, 6.2, 0, 4, 2.8, 3.3),
    ]),
  ];
  const m = tried(roof, { storm: steady(10, 0, 0), rules: { ground: 0 } });
  const { f, after, left, added } = m.fix('outlet', 'stands roof');
  near(f.places[0].place.depth, 0.3, 2e-3);
  assert.equal(left, 0);
  // The inner half of the rim drains here too.
  near(after.ends.added, 240, 25);
  assert.equal(added.sinks.length, 1);
  // On a floor that is as low everywhere, the outlet goes to the middle.
  near(added.sinks[0].x, 3, 0.3);
  near(added.sinks[0].y, 2, 0.3);
});

/** The corners of a list of flat triangles, anticlockwise. */
const flat = (rects, z) =>
  Float32Array.from(
    rects.flatMap(([x0, x1, y0, y1]) => [
      ...[x0, y0, z, x1, y0, z, x1, y1, z],
      ...[x0, y0, z, x1, y1, z, x0, y1, z],
    ]),
  );
const areaOf = (tris) => {
  let sum = 0;
  for (let t = 0; t < tris.length; t += 9) {
    const [x, y] = [0, 1].map((a) => tris[t + a]);
    const at = (k, a) => tris[t + k * 3 + a] - [x, y][a];
    sum += (at(1, 0) * at(2, 1) - at(1, 1) * at(2, 0)) / 2;
  }
  return sum;
};
/** Points every half metre, where an outlet could be. */
const grid = (rects) =>
  Float32Array.from(
    rects.flatMap(([x0, x1, y0, y1]) => {
      const out = [];
      for (let x = x0 + 0.25; x < x1; x += 0.5)
        for (let y = y0 + 0.25; y < y1; y += 0.5) out.push(x, y);
      return out;
    }),
  );

test('a large floor falls to several outlets, whatever its shape', () => {
  // 40 × 20 m, an L, and a ring around a courtyard whose pieces meet along whole edges.
  const shapes = [
    [[0, 40, 0, 20]],
    [
      [0, 10, 0, 10],
      [10, 24, 0, 10],
      [0, 10, 10, 30],
    ],
    [
      [0, 6, 0, 5],
      [6, 12, 0, 5],
      [12, 18, 0, 5],
      [0, 6, 5, 11],
      [12, 18, 5, 11],
      [0, 6, 11, 16],
      [6, 12, 11, 16],
      [12, 18, 11, 16],
    ],
  ];
  for (const rects of shapes)
    for (const fall of [1 / 80, 1 / 60, 1 / 40]) {
      const tris = flat(rects, 5);
      const floor = {
        tris,
        falls: [0, 0],
        drains: new Float32Array(),
        free: grid(rects),
        along: [1, 0],
      };
      const all = dishes(floor, fall);
      assert.ok(all, 'it works out');
      near(
        all.reduce((s, d) => s + areaOf(d.tris), 0),
        areaOf(tris),
        0.05,
        'square metres',
      );
      const { tris: laid, outlets } = screed(floor, fall);
      assert.equal(outlets.length, all.length);
      let high = 0;
      for (let i = 2; i < laid.length; i += 3) high = Math.max(high, laid[i] - 5);
      assert.ok(high < 0.156, `${high} m on top of the old floor`);
      // Every face that looks up falls at least as much as asked for.
      let up = 0;
      for (let t = 0; t < laid.length; t += 9) {
        const [a, b, c] = [0, 3, 6].map((k) => laid.slice(t + k, t + k + 3));
        const [u, v] = [b, c].map((p) => p.map((q, i) => q - a[i]));
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (n[2] <= 1e-9) continue;
        up += n[2] / 2;
        const has = Math.hypot(n[0], n[1]) / n[2];
        assert.ok(has > fall * 0.99, `falls ${has}, not ${fall}`);
      }
      near(up, areaOf(tris), 0.05, 'square metres on top');
    }
});

test('outlets that are there are used for a new fall', () => {
  const rects = [[0, 16, 0, 6]];
  const floor = {
    tris: flat(rects, 0),
    falls: [0, 0],
    // Three cells around the first one.
    drains: Float32Array.from([3, 2, 3.1, 2, 3, 2.1, 13, 4]),
    free: grid(rects),
    along: [1, 0],
  };
  const outlets = screed(floor, 1 / 60).outlets.sort((a, b) => a.at[0] - b.at[0]);
  assert.equal(outlets.length, 2);
  near(outlets[0].at[0], 3, 0.11);
  near(outlets[1].at[0], 13, 0.01);
});

test('a drip edge and a gutter reach past the cladding in front of the edge', () => {
  // A roof that ends flush with the wall, 40 mm of air and a board in front of it, up to the same height.
  const wall = part('wall', box(0, 6, 0, 0.3, 0, 4));
  const roof = part('roof', box(0, 6, 0, 5, 4, 4.2));
  const board = part('board', box(0, 6, -0.052, -0.04, 0, 4.2));
  const m = tried([wall, roof, board], { storm: steady(10, 0, 0), rules: { ground: 0 } });
  const f = m.before.all.find((o) => o.kind === 'down');
  const name = key(f, m.before.world.parts);
  const [line] = f.places[0].place.lines;
  near(line.front, 0.052, 2e-3, 'front');
  near(line.fall, 0, 1e-6);
  for (const kind of ['drip', 'gutter', 'eave']) {
    const { left, after } = m.fix(kind, name);
    assert.ok(left < f.litres * 0.02, `${kind}: ${left} of ${f.litres} l/h are left`);
    if (kind === 'gutter') assert.ok(after.ends.added > f.litres * 0.95);
  }
});

test('the edges of a place are measured from the wall below', () => {
  const wall = part('wall', box(0, 6, 0, 0.3, 0, 4));
  const sill = part(
    'sill',
    bar(
      [
        [-0.02, 2],
        [0.1, 2],
        [0.1, 2.05],
        [-0.02, 2.03],
      ],
      1,
      3,
    ),
  );
  const { of } = found([wall, sill], 'close', { rules: { ground: 0 } });
  const [line] = of[0].places[0].place.lines;
  near(line.front, -0.02, 1e-3, 'front');
  near(Math.abs(line.b[0] - line.a[0]), 2, 1e-3, 'length');
  near(line.out[0], 0, 1e-6);
  near(line.out[1], -1, 1e-6);
});

test('a model with fixes keeps the numbers of its parts', () => {
  const input = model([part('a', box(0, 1, 0, 1, 0, 1)), part('b', box(2, 3, 0, 1, 0, 1))]);
  const info = { guid: '', cls: '', name: 'your gutter', type: 'your gutter', mine: 'piece' };
  const added = {
    parts: [{ info, tris: Float32Array.from([0, 0, 2, 1, 0, 2, 0, 1, 2]) }],
    sinks: [],
  };
  const all = withFixes(input, added);
  assert.deepEqual(
    all.parts.map((p) => p.name),
    ['a', 'b', 'your gutter'],
  );
  assert.equal(all.triPart.length, 25);
  assert.equal(all.triPart[24], 2);
  assert.deepEqual([...all.triPart.slice(0, 24)], [...input.triPart]);
  const last = [...all.indices.slice(-3)].flatMap((i) => [
    ...all.positions.slice(i * 3, i * 3 + 3),
  ]);
  assert.deepEqual(last, [0, 0, 2, 1, 0, 2, 0, 1, 2]);
  assert.equal(input.parts.length, 2);
});

// ---- What the page says about them.

/** The part at each point of the ways, as the worker sends it to the page. */
const partsOn = ({ paths, world }) =>
  Int32Array.from(
    { length: paths.size },
    (_, i) => paths.into.get(i) ?? (paths.tri[i] < 0 ? -1 : world.part[paths.tri[i]]),
  );

test('water is counted for the fix that takes it, and a drop names it', () => {
  const house = tried(sampleHouse(), {
    wanted: 6000,
    storm: steady(10, 5, 225),
    rules: { ground: 0 },
  });
  const { parts } = house.before.world;
  const places = (kind, name) =>
    house.before.all.find((f) => key(f, parts) === `${kind} ${name}`).places.map((p) => p.place);
  const added = build([
    { kind: 'outlet', places: places('stands', 'Flat roof') },
    { kind: 'drip', places: places('close', 'Short sill') },
    { kind: 'gutter', places: places('down', 'North roof') },
  ]);
  assert.deepEqual(
    added.sizes.map((s) => [s.outlets, s.length > 1]),
    [
      [1, false],
      [0, true],
      [0, true],
    ],
  );
  const after = found(withFixes(house.input, added), '', {
    size: house.before.tiles.size,
    storm: steady(10, 5, 225),
    rules: { ground: 0 },
    sinks: added.sinks,
  });
  const on = partsOn(after);
  const taken = takenBy({ paths: after.paths, on }, after.flow, added, parts.length);
  // The flat roof is 8 × 4 m, and half of the north roof is 6 × 10 m, seen from above.
  assert.ok(taken[0] > 180 && taken[0] < 220, `${taken[0]} l/h into the outlet`);
  assert.equal(taken[1], 0);
  assert.ok(taken[2] > 220 && taken[2] < 280, `${taken[2]} l/h into the gutter`);
  near(taken[0] + taken[1] + taken[2], after.ends.added, 1e-6);

  const drops = new Set();
  for (let i = 0; i < after.tiles.count; i++)
    if (nameOf(after.world.parts[after.tiles.part[i]]) === 'North roof' && after.flow[i])
      drops.add(followDrop({ paths: after.paths, on, places: [] }, i, after.world.parts).way);
  assert.ok(
    [...drops].some((w) => /into your gutter$/.test(w)),
    [...drops].slice(0, 5).join('; '),
  );
  assert.ok(![...drops].some((w) => /outlet/.test(w)));
});

test('what a fix changed, in words', () => {
  const plain = (text) => text.replaceAll('\u00a0', ' ');
  const finding = (kind, places) => ({
    kind,
    places: places.map(([litres, more]) => ({ litres, place: { depth: 0, area: 0, ...more } })),
    litres: places.reduce((s, [l]) => s + l, 0),
  });
  const told = (was, now) => plain(tellChange(was, now, 'hour'));
  const one = finding('down', [[236.3, {}]]);
  assert.equal(told(one, undefined), '236 l/h before, gone now.');
  assert.equal(told(one, finding('down', [[12, {}]])), '236 l/h before, 12 l/h now.');
  assert.equal(told(one, finding('down', [[236.4, {}]])), 'Still 236 l/h.');
  const many = finding('back', [
    [100, {}],
    [50, {}],
  ]);
  assert.equal(told(many, undefined), '150 l/h at 2 places before, gone now.');
  assert.equal(
    told(many, finding('back', [[50, {}]])),
    '150 l/h at 2 places before, 50 l/h at 1 now.',
  );
  assert.equal(told(many, many), 'Still 150 l/h at 2 places.');
  const pool = finding('stands', [[193, { depth: 0.18 }]]);
  assert.equal(told(pool, undefined), '180 mm deep before, gone now.');
  assert.equal(told(finding('level', [[9, { area: 35.2 }]]), undefined), '35 m² before, gone now.');
  assert.equal(told(undefined, undefined), 'It came up with another fix, and is gone now.');
  assert.equal(told(undefined, one), 'It came up with another fix, and is still there: 236 l/h.');

  const extent = {
    parts: [0, 1],
    sinks: [0, 0],
    outlets: 0,
    drains: 0,
    others: 0,
    length: 0,
    high: 0,
  };
  const sizes = (kind, more, taken = 0, per = 'hour') =>
    plain(tellExtent(kind, { ...extent, ...more }, taken, per));
  assert.equal(
    sizes('gutter', { length: 10.8 }, 260),
    '10.8 m long. It takes 260 l/h (0.072 litres a second).',
  );
  assert.equal(sizes('outlet', { outlets: 1 }, 260, 'year'), 'It takes 260 l/year.');
  assert.equal(sizes('outlet', { outlets: 1 }), 'No water gets to it with this weather.');
  assert.equal(
    sizes('outlet', { outlets: 2 }, 7200),
    '2 outlets. Together they take 7,200 l/h (2 litres a second).',
  );
  const high = { high: 0.112 };
  assert.equal(
    sizes('fall', high),
    'It adds up to 110 mm on top of the floor and leads the water to the open edge.',
  );
  assert.equal(
    sizes('fall', { ...high, outlets: 1 }, 100),
    'It adds up to 110 mm on top of the floor and needs a new outlet. The outlet takes 100 l/h (0.028 litres a second).',
  );
  assert.equal(
    sizes('fall', { ...high, drains: 2 }),
    'It adds up to 110 mm on top of the floor and leads the water to the outlets that are there.',
  );
  assert.equal(
    sizes('fall', { ...high, others: 1 }),
    'It adds up to 110 mm on top of the floor and leads the water to your outlet.',
  );
  assert.equal(plain(tellFix('fall', 1 / 60)), 'New fall, 1 in 60');
  assert.equal(plain(tellFix('canopy', 1.2)), 'Canopy, 1.2 m');
  assert.equal(tellFix('drip'), 'Drip edge');
});
