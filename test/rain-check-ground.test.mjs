import { test } from 'node:test';
import assert from 'node:assert/strict';
import { box, near, part, whole } from './lib/rain-check.mjs';

// Rough ground between walls: nothing may slip through where the ground meets a wall, or where its faces meet.

const SIDE = 0.5;
/** Ground in triangles of half a metre with random heights up to `rough`, as a sheet or as a closed body, in a tray. */
const tray = (seed, { n = 8, rough = 0.4, closed = false } = {}) => {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const heights = Array.from({ length: (n + 1) ** 2 }, () => random() * rough);
  const top = (i, j) => [i * SIDE, j * SIDE, heights[j * (n + 1) + i]];
  const low = (i, j) => [i * SIDE, j * SIDE, -0.4];
  const tris = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      tris.push([top(i, j), top(i + 1, j), top(i + 1, j + 1)]);
      tris.push([top(i, j), top(i + 1, j + 1), top(i, j + 1)]);
    }
  if (closed) {
    tris.push([low(0, 0), low(n, n), low(n, 0)], [low(0, 0), low(0, n), low(n, n)]);
    const side = (a, b) =>
      tris.push([low(...a), low(...b), top(...b)], [low(...a), top(...b), top(...a)]);
    for (let i = 0; i < n; i++) {
      side([i, 0], [i + 1, 0]);
      side([n, i], [n, i + 1]);
      side([i + 1, n], [i, n]);
      side([0, i + 1], [0, i]);
    }
  }
  const [l, rim] = [n * SIDE, rough * 1.05];
  const walls = [
    ...box(-0.2, 0, -0.2, l + 0.2, -0.5, rim),
    ...box(l, l + 0.2, -0.2, l + 0.2, -0.5, rim),
    ...box(0, l, -0.2, 0, -0.5, rim),
    ...box(0, l, l, l + 0.2, -0.5, rim),
  ];
  return { list: [part('ground', tris), part('walls', walls)], l };
};

/** How far a point is from a triangle, or from one next to it in the same plane. */
const offOf = ({ corners, normal, count }, t, point) => {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const less = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) =>
    [0, 1, 2].map((v) => a[(v + 1) % 3] * b[(v + 2) % 3] - a[(v + 2) % 3] * b[(v + 1) % 3]);
  const normalOf = (q) => Array.from(normal.subarray(q * 3, q * 3 + 3));
  let least = Infinity;
  for (let q = 0; q < count; q++) {
    const n = normalOf(q);
    if (dot(n, normalOf(t)) < 1 - 1e-5) continue;
    const at = [0, 3, 6].map((k) => Array.from(corners.subarray(q * 9 + k, q * 9 + k + 3)));
    // From its plane, and over each of its sides.
    const over = at.map((a, k) => {
      const out = cross(less(at[(k + 1) % 3], a), n);
      return dot(less(point, a), out) / Math.hypot(...out);
    });
    least = Math.min(least, Math.max(Math.abs(dot(less(point, at[0]), n)), ...over));
  }
  return least;
};

for (const [what, seeds, options] of [
  ['nearly flat', [1, 718], { rough: 0.02 }],
  ['gentle', [2, 3], { rough: 0.1 }],
  ['gentle, with a body', [4, 5], { rough: 0.1, closed: true }],
  ['steep', [222, 233, 543], {}],
  ['steep, with a body', [229, 230, 404], { closed: true }],
])
  test(`rough ground in a tray keeps its water until it runs over: ${what}`, () => {
    for (const seed of seeds) {
      const { list, l } = tray(seed, options);
      const m = whole(list, { wanted: 1500 });
      const { x, y, z, next, tri, size } = m.paths;
      let over = 0;
      for (let i = 0; i < size; i++) {
        if (!m.flow[i]) continue;
        const inside = Math.min(x[i], y[i], l - x[i], l - y[i]) > -1e-3;
        if (next[i] < 0) {
          assert.ok(!inside, `seed ${seed}: water ends at ${x[i]} ${y[i]} ${z[i]}`);
          over += m.flow[i];
        }
      }
      near(over, m.total, 0.001 * m.total, `seed ${seed}`);
      // Every point on the ground lies on the triangle that it names. Standing water covers its floor, and is left out.
      const pools = m.pools.flatMap((p) => [[p.first, p.first + p.z.length]]);
      for (let i = 0; i < size; i++) {
        if (tri[i] < 0 || !m.flow[i] || m.world.normal[tri[i] * 3 + 2] < 0.3) continue;
        if (m.name(tri[i]) !== 'ground' || pools.some(([a, b]) => i >= a && i < b)) continue;
        const off = offOf(m.world, tri[i], [x[i], y[i], z[i]]);
        assert.ok(off < 0.012, `seed ${seed}: ${off} m off at ${x[i]} ${y[i]} ${z[i]}`);
      }
    }
  });
