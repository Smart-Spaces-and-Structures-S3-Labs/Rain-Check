import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, withFixes } from '../src/lib/rain-check/fixes.ts';
import { fromScan } from '../src/lib/rain-check/input.ts';
import { openDips } from '../src/lib/rain-check/dips.ts';
import { reliefOf } from '../src/lib/rain-check/relief.ts';
import { nameSpots } from '../src/lib/rain-check/rooms.ts';
import { skinOver } from '../src/lib/rain-check/skin.ts';
import { followDrop, tell, tellScan } from '../src/lib/rain-check/tell.ts';
import { found, near } from './lib/rain-check.mjs';

/** The same numbers between 0 and 1 every time. */
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** Points of a scan: on z = f(x, y) over a box, about `apart` from each other, and off by `noise` metres. */
const points = (f, [x0, x1, y0, y1], { apart = 0.06, noise = 0.003, seed = 1, gap } = {}) => {
  const r = random(seed);
  const out = [];
  for (let y = y0; y <= y1; y += apart)
    for (let x = x0; x <= x1; x += apart) {
      const [a, b] = [x + (r() - 0.5) * apart, y + (r() - 0.5) * apart];
      if (gap?.(a, b)) continue;
      out.push([
        a,
        b,
        f(a, b) + noise * Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()),
      ]);
    }
  return out;
};
const cloud = (...lists) => ({
  positions: Float32Array.from(lists.flat(2)),
  classes: null,
  origin: [0, 0, 0],
  spacing: 0.02,
});
/** A round hollow: how much lower the ground is at x and y. */
const hollow = (x, y, [cx, cy, r, deep]) => {
  const q = Math.hypot(x - cx, y - cy) / r;
  return q < 1 ? (deep * (1 + Math.cos(Math.PI * q))) / 2 : 0;
};

/** Water that stands on z = f(x, y), found in another way: a fine grid whose heights are raised until all of it drains. */
const pondsOn = (f, [x0, x1, y0, y1], s = 0.04) => {
  const nx = Math.round((x1 - x0) / s) + 1;
  const ny = Math.round((y1 - y0) / s) + 1;
  const z = Float64Array.from({ length: nx * ny }, (_, c) =>
    f(x0 + (c % nx) * s, y0 + Math.floor(c / nx) * s),
  );
  const around = [-nx - 1, -nx, -nx + 1, -1, 1, nx - 1, nx, nx + 1];
  const level = Float64Array.from(z, (v, c) => {
    const [i, j] = [c % nx, Math.floor(c / nx)];
    return !i || !j || i === nx - 1 || j === ny - 1 ? v : Infinity;
  });
  for (let changed = true, back = false; changed; back = !back) {
    changed = false;
    for (let q = 0; q < z.length; q++) {
      const c = back ? z.length - 1 - q : q;
      if (level[c] === z[c]) continue;
      const l = Math.max(z[c], Math.min(...around.map((o) => level[c + o])));
      if (l < level[c]) {
        level[c] = l;
        changed = true;
      }
    }
  }
  return {
    litres: level.reduce((sum, l, c) => sum + (l - z[c]) * s * s * 1000, 0),
    area: level.reduce((sum, l, c) => sum + (l - z[c] > 1e-4 ? s * s : 0), 0),
    depth: level.reduce((d, l, c) => Math.max(d, l - z[c]), 0),
  };
};

/** A scan from start to end: its surface, and what stands on it. */
const checked = (scan, added) => {
  const relief = reliefOf(scan);
  const { input, sinks } = relief;
  const m = found(added ? withFixes(input, added) : input, 'stands', {
    sinks: [...sinks, ...(added?.sinks ?? [])],
  });
  const at = ([x, y]) => [x + input.origin[0], y + input.origin[1]];
  const places = m.of.flatMap((f) =>
    f.places.map(({ place, litres }) => ({ ...place, gets: litres })),
  );
  return { relief, ...m, places, at };
};
/** Heights in cells for `skinOver`, where every dip counts that is large enough. */
const ground = (top, more) => ({
  along: [1, 0],
  top,
  away: new Uint8Array(top.length),
  least: new Float64Array(top.length),
  seen: new Uint8Array(top.length).fill(1),
  around: () => 0,
  ...more,
});
/** The surface of a scan above x and y: its highest corner within 0.15 m, or NaN. */
const heightAt = ({ input: { positions: p, origin: o } }, x, y) => {
  let best = NaN;
  for (let i = 0; i < p.length; i += 3)
    if (Math.hypot(p[i] + o[0] - x, p[i + 1] + o[1] - y) < 0.15 && !(p[i + 2] + o[2] <= best))
      best = p[i + 2] + o[2];
  return best;
};

test('all water gets off a rough surface that has its dips opened up', () => {
  for (const [noise, sx, sy] of [
    [0.008, 0.01, 0.004],
    [0.02, 0.002, 0],
    [0.005, 0, 0],
  ]) {
    const r = random(noise * 1e4);
    const n = 44;
    const top = Float64Array.from({ length: n * n }, (_, c) => {
      const [i, j] = [c % n, Math.floor(c / n)];
      return Math.min(i, j, n - 1 - i, n - 1 - j) < 2
        ? NaN
        : i * sx + j * sy + (r() - 0.5) * noise * 2;
    });
    const grid = { x0: 0, y0: 0, h: 0.2, nx: n, ny: n };
    const least = new Float64Array(n * n).fill(Infinity);
    const { input } = skinOver(
      ground(top, { grid, along: [Math.cos(0.1), Math.sin(0.1)], least }),
      [0, 0, 0],
    );
    const { ends, total, pools, order, paths } = found(input, 'stands');
    assert.equal(pools.length, 0);
    assert.deepEqual(Object.keys(ends), ['ground']);
    near(ends.ground, total, 1e-3 * total);
    assert.equal(order.length, paths.size, 'no way goes round in circles');
  }
});

test('whatever stays after dips were opened up was called a puddle', () => {
  const n = 14;
  const N = n * n;
  const rim = (c) => [c % n, Math.floor(c / n)].some((v) => v === 0 || v === n - 1);
  const kinds = ['pond', 'shallow', 'small', 'fault', 'well'];
  let [called, left] = [0, 0];
  for (let seed = 1; seed <= 300; seed++) {
    const r = random(seed);
    const to = Array.from({ length: N }, () => []);
    const join = (a, b) => (to[a].push(b), to[b].push(a));
    for (let c = 0; c < N; c++) {
      const [right, up] = [c % n < n - 1, c < N - n];
      if (right) join(c, c + 1);
      if (up) join(c, c + n);
      const aslant = r() < 0.5 ? [c, c + n + 1] : [c + 1, c + n];
      if (right && up) join(...aslant);
    }
    const from = new Uint32Array(N + 1);
    to.forEach((l, c) => (from[c + 1] = from[c] + l.length));
    const wide = Array.from({ length: 16 }, () => 2 * (seed % 2) * r());
    const z = Float64Array.from(
      { length: N },
      (_, c) => r() + wide[((c % n) >> 2) + 4 * (Math.floor(c / n) >> 2)],
    );
    const net = {
      x: Float64Array.from(z, (_, c) => c % n),
      y: Float64Array.from(z, (_, c) => Math.floor(c / n)),
      z,
      from,
      to: Uint32Array.from(to.flat()),
      open: Uint8Array.from(z, (_, c) => (rim(c) ? 1 : 0)),
      seen: new Uint8Array(N).fill(1),
    };
    // Any verdict will do here, as long as it is known.
    const some = kinds.slice(0, 2 + (seed % 4));
    const ponds = [];
    const wells = openDips(net, ({ at, deepest, has }) => {
      const kind = some[Math.floor(r() * some.length)];
      if (kind === 'pond')
        ponds.push({ up: z[at] + deepest, has: new Set([...z.keys()].filter(has)) });
      return kind;
    });
    called += ponds.length;
    const level = new Float64Array(N).fill(Infinity);
    const next = [...z.keys()].filter((c) => rim(c) || wells.includes(c));
    for (const c of next) level[c] = z[c];
    while (next.length) {
      const c = next.shift();
      for (const o of to[c]) {
        const up = Math.max(level[c], z[o]);
        if (up >= level[o]) continue;
        level[o] = up;
        next.push(o);
      }
    }
    const met = new Set();
    for (const c of z.keys()) {
      if (met.has(c) || level[c] - z[c] < 0.02) continue;
      const pool = [c];
      met.add(c);
      for (const i of pool)
        for (const o of to[i])
          if (!met.has(o) && level[o] === level[c] && z[o] < level[o]) {
            met.add(o);
            pool.push(o);
          }
      left++;
      // The ways out fall a little, so the level can be a hair off.
      assert.ok(
        ponds.some(({ up, has }) => up > level[c] - 0.02 && pool.some((i) => has.has(i))),
        `surface ${seed}, ${pool.length} corners around ${c}`,
      );
    }
  }
  assert.ok(left > 500, `${left} of ${called} left`);
});

test('a puddle has to show in both looks at a scan', () => {
  const [n, h] = [40, 0.1];
  /** A hollow in a slope that falls towards x = 0, looked at with the grid moved. */
  const look = (deep, moved, gap = false) => {
    const grid = { x0: -moved * h, y0: -moved * h, h, nx: n + 1, ny: n + 1 };
    const top = Float64Array.from({ length: (n + 1) ** 2 }, (_, c) => {
      const [x, y] = [c % (n + 1), Math.floor(c / (n + 1))].map((v) => (v + 0.5 - moved) * h);
      const hole = deep * Math.max(0, 1 - ((x - 2) ** 2 + (y - 2) ** 2) / 0.36);
      return 0.01 * x - (gap && x < 2 && Math.abs(y - 2) < h ? 2 * deep : hole);
    });
    return ground(top, { grid, least: new Float64Array(top.length).fill(0.02) });
  };
  const puddles = (other) => {
    const { input } = skinOver(look(0.04, 0), [0, 0, 0], other && (() => other));
    return found(input).places.filter(({ kind }) => kind === 'stands').length;
  };
  assert.equal(puddles(), 1, 'one look');
  assert.equal(puddles(look(0.04, 0.5)), 1, 'the same in both');
  assert.equal(puddles(look(0.025, 0.5)), 1, 'less deep in the other one');
  assert.equal(puddles(look(0.012, 0.5)), 0, 'next to nothing in the other one');
  assert.equal(puddles(look(0.04, 0.5, true)), 0, 'a way out in the other one');
});

test('standing water on a rough surface matches a second method', () => {
  // Bumps about 1 m apart, with smaller ones on top.
  const r = random(9);
  const n = 50;
  const h = 0.25;
  const wave = Array.from({ length: 200 }, () => (r() - 0.5) * 0.3);
  const bumpy = (i, j) => {
    const [p, q] = [Math.floor(i / 4), Math.floor(j / 4)];
    const [u, v] = [(i % 4) / 4, (j % 4) / 4];
    const at = (a, b) => wave[(q + b) * 13 + p + a];
    return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v;
  };
  const top = new Float64Array(n * n).fill(NaN);
  for (let j = 1; j < n - 1; j++)
    for (let i = 1; i < n - 1; i++) top[j * n + i] = i * 0.004 + bumpy(i, j) + (r() - 0.5) * 0.02;
  const grid = { x0: 0, y0: 0, h, nx: n, ny: n };
  const { input } = skinOver(ground(top, { grid }), [0, 0, 0]);
  const { pools, world, ends, total } = found(input, 'stands');
  // The height of the triangles at any point, by looking through the two of each square.
  const c = world.corners;
  const squares = new Map();
  for (let t = 0; t < world.count; t++) {
    const [x, y] = [0, 1].map((a) => (c[t * 9 + a] + c[t * 9 + 3 + a] + c[t * 9 + 6 + a]) / 3);
    const key = `${Math.floor((x - world.min[0]) / h)}|${Math.floor((y - world.min[1]) / h)}`;
    squares.set(key, [...(squares.get(key) ?? []), t]);
  }
  const height = (x, y) => {
    const at = (v, a) => Math.min(n - 4, Math.max(0, Math.floor((v - world.min[a]) / h)));
    for (const t of squares.get(`${at(x, 0)}|${at(y, 1)}`)) {
      const [a, b, d] = [0, 3, 6].map((k) => c.subarray(t * 9 + k, t * 9 + k + 3));
      const turn = (p, q) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
      const [u, v, w] = [turn(b, d), turn(d, a), turn(a, b)];
      if (Math.min(u, v, w) >= -1e-6) return (u * a[2] + v * b[2] + w * d[2]) / (u + v + w);
    }
    return NaN;
  };
  const { min, max } = world;
  const want = pondsOn(height, [min[0], max[0], min[1], max[1]], 0.025);
  assert.ok(pools.length > 10, `${pools.length} dips`);
  const sum = (of) => pools.reduce((s, p) => s + of(p), 0);
  near(
    sum((p) => p.volume * 1000),
    want.litres,
    want.litres * 0.02,
    'litres',
  );
  near(
    sum((p) => p.area),
    want.area,
    want.area * 0.03,
    'area',
  );
  near(Math.max(...pools.map((p) => p.depth)), want.depth, 0.002, 'depth');
  // It all gets out in the end, from one dip to the next.
  near(ends.ground, total, 1e-3 * total);
});

test('noise of a scan makes no puddles, and hollows keep their size', () => {
  const box = [0, 12, 0, 8];
  const slope = (x, y) => 0.002 * x + 0.001 * y;
  for (const noise of [0.004, 0.015])
    assert.equal(checked(cloud(points(slope, box, { noise }))).places.length, 0);

  const [one, two] = [
    [3, 3, 0.8, 0.05],
    [8, 5, 1.2, 0.045],
  ];
  const f = (x, y) => 0.01 * x + 0.015 * y - hollow(x, y, one) - hollow(x, y, two);
  const { places, at } = checked(cloud(points(f, box)));
  assert.equal(places.length, 2);
  for (const h of [one, two]) {
    const p = places.find((o) => Math.hypot(at(o.at)[0] - h[0], at(o.at)[1] - h[1]) < 0.5);
    const want = pondsOn(f, [h[0] - 1.5, h[0] + 1.5, h[1] - 1.5, h[1] + 1.5]);
    // Heights are averages over about 0.3 m, so small hollows come out a little shallower.
    near(p.depth, want.depth, 0.006, 'depth');
    near(p.area, want.area, want.area * 0.15, 'area');
    near(p.litres, want.litres, want.litres * 0.2, 'litres');
  }
});

test('two scans that lie 30 mm apart make no puddles', () => {
  const f = (x, y) => 0.012 * x + 0.004 * y;
  const box = [0, 14, 0, 6];
  // The second scan covers one half only, and the points of both alternate in patches.
  const r = random(4);
  const patch = Float64Array.from({ length: 4000 }, () => r());
  const low = (x, y) => patch[Math.floor(x / 0.3) * 40 + Math.floor(y / 0.2)] > 0.5;
  const scan = cloud(
    points(f, box, { gap: (x, y) => x > 6 && low(x, y) }),
    points((x, y) => f(x, y) - 0.03, box, { gap: (x, y) => x < 6 || !low(x, y), seed: 2 }),
  );
  const { places, relief } = checked(scan);
  assert.equal(places.length, 0);
  assert.ok(Math.max(relief.least, relief.rough.least) > 0.03, 'the tool knows that it is rough');
});

test('a road keeps its kerb and its puddle, and loses its railing, lamp post and wire', () => {
  // The road falls to the kerb. There is a hollow in front of it, and a gap where the scanner stood.
  const puddle = [8, 0.45, 0.8, 0.05];
  const road = (x, y) =>
    y < 0 ? 0.01 * x + 0.12 - 0.02 * y : 0.01 * x + 0.02 * y - hollow(x, y, puddle);
  const r = random(5);
  const more = [];
  for (let x = 0; x < 14; x += 0.05) {
    more.push([x, 3.5, 6]);
    for (const y of [-1.43, -1.4, -1.37]) more.push([x, y, 0.01 * x + 1.25]);
  }
  for (let x = 0; x < 14; x += 0.12)
    for (let z = 0.2; z < 1.2; z += 0.05) more.push([x, -1.4 + 0.02 * r(), 0.01 * x + z]);
  for (let z = 0; z < 5; z += 0.04)
    for (let k = 0; k < 6; k++) more.push([4 + 0.08 * Math.cos(k), -0.8 + 0.08 * Math.sin(k), z]);
  // The ground under the bridge shows through the gap.
  for (let i = 0; i < 4000; i++) more.push([r() * 14, -2 + r() * 8, -5]);
  const gap = (x, y) => Math.hypot(x - 11, y - 3) < 0.5;
  const { places, relief, at } = checked(cloud(points(road, [0, 14, -2, 6], { gap }), more));
  const high = relief.input.positions.filter((_, i) => i % 3 === 2);
  assert.ok(Math.max(...high) + relief.input.origin[2] < 0.35, 'nothing stands up');
  assert.ok(Math.min(...high) + relief.input.origin[2] > -0.1, 'the gap is bridged');
  for (const x of [2, 6, 12])
    near(heightAt(relief, x, -0.5) - heightAt(relief, x, 0.5), 0.12, 0.02);
  assert.equal(places.length, 1);
  near(at(places[0].at)[0], puddle[0], 0.3);
  near(places[0].depth, pondsOn(road, [6, 10, -1, 3]).depth, 0.012);
});

test('a roof keeps its parapet, and with an outlet only its hollow stays wet', () => {
  const f = (x, y) => {
    if (x < 0.3 || y < 0.3 || x > 8.7 || y > 6.7) return 3.4;
    return 3 + 0.012 * x - hollow(x, y, [6, 4, 0.9, 0.05]);
  };
  const r = random(6);
  const ground = Array.from({ length: 9000 }, () => [-3 + r() * 15, -3 + r() * 13, 0]);
  const scan = cloud(
    points(f, [0, 9, 0, 7]),
    ground.filter(([x, y]) => x < 0 || y < 0 || x > 9 || y > 7),
  );
  const { places, relief } = checked(scan);
  assert.equal(places.length, 1);
  near(places[0].depth, 0.396, 0.03, 'up to the top of the parapet');
  near(places[0].area, 8.4 * 6.4, 3);

  const added = build([{ kind: 'outlet', places }]);
  const after = checked(scan, added);
  assert.equal(after.places.length, 1);
  near(after.places[0].depth, pondsOn(f, [4.5, 7.5, 2.5, 5.5]).depth, 0.006);
  // Rain on the roof goes to the outlet now, from the hollow as well once that is full.
  // With it goes about half of what falls on the parapet.
  const [within, over] = [8.4 * 6.4, 9 * 7];
  near(after.ends.added / 10, (within + over) / 2, 3, 'square metres that drain');
  near(after.ends.added + after.ends.ground, after.total, 1e-3 * after.total);
  assert.ok(relief.area > 150);
});

test('ground that goes on below a deck drains there', () => {
  const deck = points((x, y) => 5 + 0.01 * x + 0.02 * Math.abs(y), [0, 10, -2.5, 2.5], {
    apart: 0.08,
  });
  const ground = (fall) => points((x, y) => fall * y, [0, 10, -8, 8], { apart: 0.08, seed: 3 });
  // Falls under the deck on one side and comes out on the other.
  const open = checked(cloud(deck, ground(0.012)));
  assert.equal(open.places.length, 0);
  assert.ok(open.relief.sinks.length > 20);
  near(open.ends.ground, open.total, 1e-3 * open.total);
  // Without points below it, the side of the deck is a wall, and water stands in front of it.
  const wall = checked(
    cloud(
      deck,
      ground(0.012).filter(([, y]) => Math.abs(y) > 2.5),
    ),
  );
  assert.equal(wall.places.length, 0, 'it runs along the wall and off the scan');
});

test('people, tripods and branches over a road are left out', () => {
  const road = (x, y) => 0.012 * x + 0.02 * y;
  const r = random(7);
  const things = [];
  // A person, seen from the front, with legs, body and head. The road shows around the feet.
  for (let i = 0; i < 2500; i++) things.push([4 + r() * 0.5, 3 + r() * 0.3, 0.1 + r() * 1.7]);
  // A tripod: three legs, and a head.
  for (let i = 0; i < 900; i++) {
    const [k, q] = [Math.floor(r() * 3), r()];
    const [a, d] = [2.1 * k, 0.6 * (1 - q)];
    things.push([8 + d * Math.cos(a), 2 + d * Math.sin(a), 0.15 + 1.4 * q]);
  }
  for (let i = 0; i < 400; i++) things.push([7.9 + r() * 0.2, 1.9 + r() * 0.2, 1.55 + r() * 0.25]);
  // The end of a branch, with leaves at all heights.
  for (let i = 0; i < 6000; i++) {
    const [a, d] = [r() * 7, 0.9 * Math.sqrt(r())];
    things.push([11 + d * Math.cos(a), 4.5 + d * Math.sin(a), 2.6 + r() * 1.2]);
  }
  const { relief, places } = checked(cloud(points(road, [0, 14, 0, 6]), things));
  for (const [x, y] of [
    [4.25, 3.15],
    [8, 2],
    [11, 4.5],
    [11.4, 4.2],
  ])
    near(heightAt(relief, x, y), road(x, y), 0.03, `the road at ${x}, ${y}`);
  assert.equal(places.length, 0);
  assert.equal(relief.sinks.length, 0, 'no water gets away in the middle of a road');
});

test('bushes next to a road make no puddles, and neither do points that are far apart', () => {
  const road = (x, y) => 0.012 * x + 0.02 * y - hollow(x, y, [5, 3, 1, 0.05]);
  const r = random(10);
  // Leaves around 80 stems, and more than half of the ground below them.
  const bushes = points(road, [0, 12, 6, 11], { gap: () => r() > 0.6, seed: 2, noise: 0.02 });
  for (let k = 0; k < 80; k++) {
    const [x, y, z, size] = [r() * 12, 6.4 + r() * 4.6, r() * 0.3, 0.15 + r() * 0.5];
    for (let i = 0; i < 300 * size; i++) {
      const [a, b, q] = [2 * Math.PI * r(), Math.acos(r()), size * (0.4 + 0.6 * r())];
      const out = q * Math.sin(b);
      bushes.push([
        x + out * Math.cos(a),
        y + out * Math.sin(a),
        road(x, y) + z + 2 * q * Math.cos(b),
      ]);
    }
  }
  // Far from both scanners, few points are left, and one scan lies 60 mm below the other.
  const far = points(
    (x, y) => road(x, y) - (Math.floor(Math.hypot(x - 2, y - 3) / 0.6) % 2 ? 0.06 : 0),
    [12, 26, 0, 6],
    { apart: 0.24, seed: 4, noise: 0.005 },
  );
  const { places, at } = checked(cloud(points(road, [0, 12, 0, 6]), bushes, far));
  assert.equal(places.length, 1);
  near(at(places[0].at)[0], 5, 0.3);
  near(at(places[0].at)[1], 3, 0.3);
  near(places[0].depth, pondsOn(road, [3, 7, 1, 5]).depth, 0.006);
});

test('a puddle counts if the scan shows most of its edge', () => {
  const n = 40;
  const grid = { x0: 0, y0: 0, h: 0.1, nx: n, ny: n };
  const stands = (deep, seen) => {
    const top = Float64Array.from({ length: n * n }, (_, c) => {
      const [i, j] = [c % n, Math.floor(c / n)];
      if (Math.min(i, j, n - 1 - i, n - 1 - j) < 2) return NaN;
      return 0.002 * i - hollow(i / 10, j / 10, [2, 2, 1, deep]);
    });
    const ask = (c) => (seen(c % n, Math.floor(c / n)) ? 1 : 0);
    const { input, sinks } = skinOver(
      ground(top, { grid, seen: Uint8Array.from(top, (_, c) => ask(c)) }),
      [0, 0, 0],
    );
    const m = found(input, 'stands', { sinks });
    near(m.ends.ground, m.total, 1e-3 * m.total);
    return { depth: Math.max(0, ...m.pools.map((p) => p.depth)), sinks: sinks.length };
  };
  const all = stands(0.1, () => true);
  assert.ok(all.depth > 0.07 && !all.sinks);
  // A fifth of it wasn't seen, then half of it, and then its bottom.
  assert.deepEqual(
    stands(0.1, (i, j) => j < 26 || i < 14),
    all,
  );
  assert.deepEqual(
    stands(0.1, (i) => i < 20),
    { depth: 0, sinks: 0 },
    'filled up',
  );
  assert.deepEqual(
    stands(0.1, (i, j) => Math.hypot(i - 20, j - 20) > 7),
    { depth: 0, sinks: 0 },
  );
  assert.equal(stands(0.4, (i) => i < 20).sinks, 1, 'water gets away in a deep one');
});

test('the top of a deck counts, even with far more points on its underside', () => {
  const top = (x, y) => 5 + 0.01 * x + 0.02 * Math.abs(y);
  const box = [0, 12, -3, 3];
  // The scanner stood on the deck, at 6, 0, and below it. Its blind spot shows the underside.
  const scan = cloud(
    points(top, box, { apart: 0.07, gap: (x, y) => Math.hypot(x - 6, y) < 0.7 }),
    points((x) => 4.7 + 0.01 * x, box, { apart: 0.03, seed: 2 }),
    points(() => 0, [-2, 14, -8, 8], { apart: 0.08, seed: 3 }),
  );
  const { relief } = checked(scan);
  for (let x = 0.5; x < 12; x += 0.5)
    for (let y = -2.5; y < 3; y += 0.5)
      near(heightAt(relief, x, y), top(x, y), 0.05, `the deck at ${x}, ${y}`);
});

test('a courtyard drains, and one low point is no puddle', () => {
  const r = random(8);
  const inside = (x, y) => x > 3 && x < 7 && y > 3 && y < 6;
  const roof = (x, y) => (inside(x, y) ? 0.1 : 3 + 0.015 * x + 0.002 * y);
  const { places, ends, total } = checked(cloud(points(roof, [0, 10, 0, 9])));
  assert.equal(places.length, 0);
  near(ends.ground, total, 1e-3 * total);

  // A road along a kerb, with single points far below it, as from a reflection in a wet spot.
  const road = (x, y) => (y < 0 ? 0.12 : 0) + 0.004 * x + 0.02 * Math.abs(y);
  const stray = Array.from({ length: 30 }, () => {
    const [x, y] = [1 + r() * 12, 0.05 + r() * 2];
    return [x, y, road(x, y) - 0.03 - r() * 0.05];
  });
  assert.equal(checked(cloud(points(road, [0, 14, -1.5, 4]), stray)).places.length, 0);
});

test('stray points far away change nothing, and a second roof far away stays', () => {
  const f = (x, y) => 0.012 * x + 0.01 * y - hollow(x, y, [4, 3, 1, 0.05]);
  const roof = points(f, [0, 10, 0, 8]);
  const alone = checked(cloud(roof));
  // A bird, a reflection behind a window, and the point 0, 0, 0 of a file in map coordinates.
  const birds = Array.from({ length: 12 }, (_, i) => [900 + 0.1 * i, 420, 60]);
  const strays = [...birds, [-1500, 300, 2], [-500_000, -4_000_000, -120]];
  const { relief, places } = checked(cloud(strays, roof));
  assert.equal(relief.strays, strays.length);
  assert.equal(relief.cell, alone.relief.cell);
  assert.deepEqual(relief.input.positions, alone.relief.input.positions);
  assert.equal(places.length, 1);
  assert.match(tellScan(relief).at(-1), /^Stray points far away .* left out: 14\.$/);
  assert.equal(alone.relief.strays, 0);
  assert.ok(!tellScan(alone.relief).some((t) => /stray/i.test(t)));

  // Nothing is stray that holds a good share of the points.
  const other = points(f, [600, 604, 700, 705]).map(([x, y]) => [x, y, 0.01 * x]);
  const both = checked(cloud(roof, other)).relief;
  assert.equal(both.strays, 0);
  near(both.area, 100, 12, 'square metres of both');
});

test('the page says what was made of a scan, and where water stands in it', () => {
  // Coordinates as in a survey file, with a verge of coarse gravel next to the road.
  const origin = [500_000, 4_180_000, 120];
  const r = random(3);
  const stones = Float64Array.from({ length: 4000 }, () => 0.08 * r());
  const verge = (x, y) =>
    y > 8 ? stones[Math.floor((x + 1) / 0.4) * 40 + Math.floor(y / 0.4)] : 0;
  const f = (x, y) => 0.01 * x + 0.015 * y - hollow(x, y, [8, 2, 1, 0.06]);
  const list = points((x, y) => f(x, y) + verge(x, y), [0, 16, 0, 12], {
    gap: (x, y) => Math.hypot(x - 3, y - 2) < 1.2,
  });
  const { input, sinks, scan, ground } = fromScan({ ...cloud(list), origin });
  assert.equal(ground, null);
  const plain = (text) => text.replaceAll('\u00a0', ' ');
  const [top, depth, filled] = tellScan(scan).map(plain);
  assert.match(
    top,
    /^Only the top of a scan counts here\. .* averages over \d+ mm, .* narrower than \d+ mm/,
  );
  assert.match(
    depth,
    /^Water counts as standing from a depth of 1\d mm, or [3-9]\d mm on \d+ m² where/,
  );
  assert.match(filled, /^\d(\.\d)? m² without points were filled in/);

  const { of, paths, tiles } = found(input, 'stands', { sinks });
  const [{ place }] = of[0].places;
  assert.equal(of.length, 1);
  nameSpots([place], input.origin);
  assert.match(place.spot, /^x 50000(7\.[5-9]|8\.[0-5]), y 418000(1\.[5-9]|2\.[0-5])$/);
  const told = tell(place, input.parts);
  assert.equal(told.where, place.spot);
  assert.match(plain(told.figure), /^about [3-6][05] mm deep$/);
  assert.match(told.text, /unless there is an outlet that the scan doesn’t show/);
  // Drops from all over it run down and off the scan, or into the hollow, and never "over a part".
  const on = Int32Array.from({ length: paths.size }, (_, i) => (paths.tri[i] < 0 ? -1 : 0));
  const ways = new Set();
  for (let i = 0; i < tiles.count; i += 50)
    ways.add(plain(followDrop({ paths, on, places: [place] }, i, input.parts).way));
  const some = (words) => [...ways].some((w) => words.test(w));
  assert.ok(some(/^runs [\d.]+ m and leaves the scan$/), [...ways].slice(0, 3).join('; '));
  assert.ok(some(/has to wait until the water there is about \d+ mm deep/));
  assert.ok(!some(/Scanned surface|ground/));
});

test('a scan without points in the rain is refused', () => {
  assert.throws(() => reliefOf(cloud([[0, 0, 0]])), RangeError);
});
