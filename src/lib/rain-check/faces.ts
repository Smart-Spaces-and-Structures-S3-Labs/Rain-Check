/** The model's faces as water meets them: what lies ahead in a direction, and how far a flat face goes on. */
import { caster, type Bvh } from './bvh.ts';
import type { World } from './world.ts';

export interface Xyz {
  x: number;
  y: number;
  z: number;
}

/** A face that touches the water, with its normal on the wet side. */
export interface Face extends Xyz {
  /** Triangle, and 1 or -1 for its front or back. */
  t: number;
  s: number;
  /** A point known to be on this triangle. */
  at?: [number, number, number];
}

/** Faces with less slope than this (1 in 2,000) count as level. */
export const LEVEL = 5e-4;
/** A face that leans over by less than this (about 1 degree) counts as upright. */
export const UNDER = 0.02;
/** Two unit normals with a larger product than this lie in one plane. */
export const FLUSH = 1 - 5e-6;

/** Lines that check whether the way along a face is free run this far above it, metres. */
export const LIFT = 2e-3;
/** Water this close to an edge, or to a corner of the model, is on it, metres. */
export const NEAR = 3e-3;

export const dot = (a: Xyz, b: Xyz) => a.x * b.x + a.y * b.y + a.z * b.z;

/** The point `far` away from `p` in the direction of `d`, which can have any length. */
export const shift = (p: Xyz, d: Xyz, far: number): Xyz => {
  const k = far / (Math.hypot(d.x, d.y, d.z) || 1);
  return { x: p.x + d.x * k, y: p.y + d.y * k, z: p.z + d.z * k };
};

/** `a` without its part along the unit vector `n`, made one long; null when nothing is left. */
export const along = (a: Xyz, n: Xyz): Xyz | null => {
  const k = dot(a, n);
  const x = a.x - n.x * k;
  const y = a.y - n.y * k;
  const z = a.z - n.z * k;
  const l = Math.hypot(x, y, z);
  return l < 1e-6 ? null : { x: x / l, y: y / l, z: z / l };
};

export type Faces = ReturnType<typeof facesOf>;

export function facesOf(world: World, bvh: Bvh) {
  const { corners, normal, link, closed } = world;
  const cast = caster(bvh);

  const face = (t: number, s: number): Face => ({
    t,
    s,
    x: normal[t * 3] * s,
    y: normal[t * 3 + 1] * s,
    z: normal[t * 3 + 2] * s,
  });

  /** Two triangles in one plane, facing the same way. */
  const flush = (a: number, b: number) =>
    normal[a * 3] * normal[b * 3] +
      normal[a * 3 + 1] * normal[b * 3 + 1] +
      normal[a * 3 + 2] * normal[b * 3 + 2] >
    FLUSH;

  /** The first face that a line meets from its outer side. Solids that the line starts in don't count. */
  const meet = (
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    limit: number,
  ): { far: number; face: Face } | null => {
    let from = 0;
    for (let i = 0; i < 12 && from < limit; i++) {
      const h = cast(x + dx * from, y + dy * from, z + dz * from, dx, dy, dz, limit - from);
      if (h.tri < 0) return null;
      const far = from + h.t;
      if (!closed[h.tri] || !h.back) {
        const f = face(h.tri, h.back ? -1 : 1);
        f.at = [x + dx * far, y + dy * far, z + dz * far];
        return { far, face: f };
      }
      from = far + 1e-4;
    }
    return null;
  };

  /** Result of the last walk: how far, where, on which triangle, over which of its edges, and what is linked there. */
  const walked = { far: 0, x: 0, y: 0, z: 0, t: 0, edge: -1, next: -1 };

  /** Goes straight over the flat run of triangles around `t` until it ends, or until `limit`. */
  const walk = (t: number, x: number, y: number, z: number, d: Xyz, limit: number) => {
    const nx0 = normal[t * 3];
    const ny0 = normal[t * 3 + 1];
    const nz0 = normal[t * 3 + 2];
    let { x: dx, y: dy, z: dz } = d;
    let far = 0;
    let from = -1;
    walked.edge = -1;
    walked.next = -1;
    for (let i = 0; i < 50_000; i++) {
      const o = t * 9;
      const nx = normal[t * 3];
      const ny = normal[t * 3 + 1];
      const nz = normal[t * 3 + 2];
      let best = Infinity;
      let edge = -1;
      /** How far the corner lies ahead that is the furthest. */
      let end = 0;
      /** The edge that faces the way most, other than the one that it came in by, for want of a better one. */
      let [other, most] = [0, -Infinity];
      for (let k = 0; k < 3; k++) {
        const a = o + k * 3;
        const b = o + ((k + 1) % 3) * 3;
        end = Math.max(
          end,
          (corners[a] - x) * dx + (corners[a + 1] - y) * dy + (corners[a + 2] - z) * dz,
        );
        const ex = corners[b] - corners[a];
        const ey = corners[b + 1] - corners[a + 1];
        const ez = corners[b + 2] - corners[a + 2];
        // Out of the triangle, in its plane.
        const qx = ey * nz - ez * ny;
        const qy = ez * nx - ex * nz;
        const qz = ex * ny - ey * nx;
        const f = dx * qx + dy * qy + dz * qz;
        if (from >= 0 && link[t * 3 + k] === from) continue;
        if (f > most) [other, most] = [k, f];
        if (f <= 1e-9 * (Math.abs(qx) + Math.abs(qy) + Math.abs(qz))) continue;
        const s =
          ((corners[a] - x) * qx + (corners[a + 1] - y) * qy + (corners[a + 2] - z) * qz) / f;
        if (s < best) {
          best = s;
          edge = k;
        }
      }
      // On a triangle as thin as a hair, rounding can put the way out kilometres beyond its end, or hide it.
      if (best > end) best = end;
      if (best < 0) best = 0;
      if (edge < 0) edge = other;
      if (far + best >= limit) {
        const rest = Math.max(0, limit - far);
        x += dx * rest;
        y += dy * rest;
        z += dz * rest;
        far = limit;
        break;
      }
      x += dx * best;
      y += dy * best;
      z += dz * best;
      far += best;
      const next = link[t * 3 + edge];
      if (next >= 0) {
        const mx = normal[next * 3];
        const my = normal[next * 3 + 1];
        const mz = normal[next * 3 + 2];
        if (mx * nx0 + my * ny0 + mz * nz0 > FLUSH) {
          // On to the next triangle, and exactly onto its plane.
          const c = next * 9;
          const h = (x - corners[c]) * mx + (y - corners[c + 1]) * my + (z - corners[c + 2]) * mz;
          x -= mx * h;
          y -= my * h;
          z -= mz * h;
          const g = dx * mx + dy * my + dz * mz;
          dx -= mx * g;
          dy -= my * g;
          dz -= mz * g;
          const l = Math.hypot(dx, dy, dz);
          dx /= l;
          dy /= l;
          dz /= l;
          from = t;
          t = next;
          continue;
        }
      }
      walked.edge = edge;
      walked.next = next;
      break;
    }
    walked.far = far;
    walked.x = x;
    walked.y = y;
    walked.z = z;
    walked.t = t;
    return walked;
  };

  /**
   * A wall that stands right on the edge where triangle `t` of face `f` ends. Water that is there already is past the
   * lines that look ahead. `e` points out over the edge.
   */
  const wallOn = (t: number, f: Xyz, { x, y, z }: Xyz, e: Xyz): Face | null => {
    const [cx, cy, cz] = [0, 1, 2].map(
      (a) => (corners[t * 9 + a] + corners[t * 9 + 3 + a] + corners[t * 9 + 6 + a]) / 3,
    );
    // From a little inside the face, away from other walls that end there.
    const to = { x: cx - x, y: cy - y, z: cz - z };
    const far = Math.min(2 * NEAR, Math.hypot(to.x, to.y, to.z));
    const p = shift(shift({ x, y, z }, to, far), f, LIFT);
    const back = (x - p.x) * e.x + (y - p.y) * e.y + (z - p.z) * e.z;
    const m = meet(p.x, p.y, p.z, e.x, e.y, e.z, back + 1e-3);
    return m && dot(m.face, e) < -0.1 ? m.face : null;
  };

  /** Level direction of the longest real edge of a triangle: one that isn't only a cut through a larger face. */
  const rows = (f: Face): { x: number; y: number } => {
    let long = 0;
    const u = { x: 1, y: 0 };
    for (let k = 0; k < 3; k++) {
      const o = link[f.t * 3 + k];
      if (o >= 0 && flush(o, f.t)) continue;
      const a = f.t * 9 + k * 3;
      const b = f.t * 9 + ((k + 1) % 3) * 3;
      const l = Math.hypot(corners[b] - corners[a], corners[b + 1] - corners[a + 1]);
      if (l <= long) continue;
      long = l;
      u.x = (corners[b] - corners[a]) / l;
      u.y = (corners[b + 1] - corners[a + 1]) / l;
    }
    return u;
  };

  /** The triangles around corner `k` of `t`, as far as they hang together, each with the number of that corner on it. */
  const fan = (t: number, k: number): [number, number][] => {
    const all: [number, number][] = [[t, k]];
    // Across the edge that leaves the corner, until the start or an open edge; then the other way round.
    for (const turn of [0, 2]) {
      let [a, c] = [t, k];
      for (let i = 0; i < 100; i++) {
        const o = link[a * 3 + ((c + turn) % 3)];
        if (o === t) return all;
        if (o < 0) break;
        const j = [0, 1, 2].find((e) => link[o * 3 + e] === a);
        if (j === undefined) break;
        // Neighbours run along their edge in opposite directions.
        c = turn ? j : (j + 1) % 3;
        a = o;
        all.push([a, c]);
      }
    }
    return all;
  };

  /** The walls that stand on the edges of the ground close to a point on face `f`. */
  const wallsBy = (f: Face, p: Xyz): Face[] => {
    const near = new Set([f.t]);
    for (let k = 0; k < 3; k++) {
      const o = f.t * 9 + k * 3;
      if (Math.hypot(corners[o] - p.x, corners[o + 1] - p.y, corners[o + 2] - p.z) < 2 * NEAR)
        for (const [t] of fan(f.t, k)) near.add(t);
    }
    const walls: Face[] = [];
    for (const t of near) {
      const n = face(t, 1);
      const on = face(t, f.s);
      for (let k = 0; k < 3; k++) {
        const o = link[t * 3 + k];
        const a = t * 9 + k * 3;
        const b = t * 9 + ((k + 1) % 3) * 3;
        const [ex, ey, ez] = [0, 1, 2].map((v) => corners[b + v] - corners[a + v]);
        const e = { x: ey * n.z - ez * n.y, y: ez * n.x - ex * n.z, z: ex * n.y - ey * n.x };
        const out = shift({ x: 0, y: 0, z: 0 }, e, 1);
        const off =
          (corners[a] - p.x) * out.x +
          (corners[a + 1] - p.y) * out.y +
          (corners[a + 2] - p.z) * out.z;
        // The next triangle goes on from here, or this edge is somewhere else.
        if (off > 2 * NEAR || (o >= 0 && dot(out, face(o, f.s)) < 1e-3)) continue;
        const wall = wallOn(t, on, shift(p, out, off), out);
        if (wall && !walls.some((w) => dot(w, wall) > 0.9)) walls.push(wall);
      }
    }
    return walls;
  };

  return { cast, face, flush, meet, walk, walked, wallOn, wallsBy, rows, fan };
}
