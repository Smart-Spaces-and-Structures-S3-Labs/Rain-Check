/** Shapes and helpers for the tests of Rain Check. */
import assert from 'node:assert/strict';
import { prepare, pour, run } from '../../src/lib/rain-check/analyse.ts';
import { END, isEnd } from '../../src/lib/rain-check/paths.ts';
import { placesIn } from '../../src/lib/rain-check/places.ts';
import { steady } from '../../src/lib/rain-check/rain.ts';
import { findingsOf } from '../../src/lib/rain-check/results.ts';
import { sky } from '../../src/lib/rain-check/sky.ts';
import { defaultRules } from '../../src/lib/rain-check/types.ts';

export const near = (v, want, off, what = '') =>
  assert.ok(Math.abs(v - want) <= off, `${what} ${v} is not ${want} ± ${off}`);

// ---- Shapes: lists of triangles, in metres.

/** A closed body from its corners and faces. Faces turn anticlockwise seen from outside. */
export const body = (points, faces) =>
  faces.flatMap((f) =>
    f.slice(2).map((_, i) => [points[f[0]], points[f[i + 1]], points[f[i + 2]]]),
  );
export const box = (x0, x1, y0, y1, z0, z1) =>
  body(
    [z0, z1].flatMap((z) => [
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
/** Triangles that fill a section, by cutting off its ears. */
const fill = (p) => {
  const left = p.map((_, i) => i);
  const turn = (a, b, c) =>
    (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
  const out = [];
  while (left.length > 2) {
    const n = left.length;
    const k = left.findIndex((b, i) => {
      const [a, c] = [left[(i + n - 1) % n], left[(i + 1) % n]];
      if (turn(a, b, c) <= 1e-12) return false;
      return left.every(
        (q) => [a, b, c].includes(q) || turn(a, b, q) < 0 || turn(b, c, q) < 0 || turn(c, a, q) < 0,
      );
    });
    // What is left lies on one line.
    if (k < 0) break;
    out.push([left[(k + n - 1) % n], left[k], left[(k + 1) % n]]);
    left.splice(k, 1);
  }
  return out;
};
/** A section in y and z, drawn anticlockwise, pulled along x. */
export const bar = (section, x0, x1) => {
  const n = section.length;
  const at = (x) => section.map(([y, z]) => [x, y, z]);
  const ends = fill(section);
  return body(
    [...at(x0), ...at(x1)],
    [
      ...section.map((_, i) => [i, n + i, n + ((i + 1) % n), (i + 1) % n]),
      ...ends.map(([a, b, c]) => [c, b, a]),
      ...ends.map((t) => t.map((i) => n + i)),
    ],
  );
};
export const part = (name, tris, more = {}) => ({ name, tris, ...more });
export const model = (list) => {
  const tris = list.flatMap((p) => p.tris);
  return {
    positions: Float32Array.from(tris.flat(2)),
    indices: Uint32Array.from({ length: tris.length * 3 }, (_, i) => i),
    triPart: Uint32Array.from(list.flatMap((p, i) => p.tris.map(() => i))),
    parts: list.map(({ name, role, cls = '' }) => ({ guid: '', cls, name, type: '', role })),
    origin: [0, 0, 0],
  };
};

// ---- The whole model.

export const whole = (
  list,
  { wanted = 4000, size, ground = null, rules, sinks, storm = steady(10, 0, 0) } = {},
) => {
  const input = Array.isArray(list) ? model(list) : list;
  const scene = prepare(input, size ? { size } : { tiles: wanted }, ground);
  const bits = sky(scene.world, scene.bvh, scene.tiles, 0, scene.tiles.count);
  const runs = run(scene, bits, { ...defaultRules, ground, ...rules }, sinks);
  const flows = pour(scene.tiles, bits, runs, storm);
  const ends = {};
  for (let i = 0; i < runs.paths.size; i++) {
    const kind = runs.paths.kind[i];
    if (runs.paths.next[i] >= 0 || !flows.flow[i]) continue;
    assert.ok(isEnd(kind), `a way stops with ${kind}`);
    const key = Object.keys(END).find((k) => END[k] === kind);
    ends[key] = (ends[key] ?? 0) + flows.flow[i];
  }
  const name = (t) => (t < 0 ? 'air' : scene.world.parts[scene.world.part[t]].name);
  return { ...scene, ...runs, ...flows, bits, ends, name };
};

/** The findings of one kind, each with its places. */
export const found = (list, kind, options) => {
  const m = whole(list, { storm: steady(10, 5, 180), ...options });
  const places = placesIn(m, m, m.bits);
  const all = findingsOf(places, m.world.parts, m.flow);
  return { ...m, places, all, of: all.filter((f) => f.kind === kind) };
};
