/**
 * What water does next. From any point of the model it finds the way that rain takes: down the face it is on, along the
 * corner in front of an upstand, over an edge, back under a sloping underside, or through the air to whatever is below.
 *
 * Everything is worked out on the model's own faces, not on a grid, so a low kerb or a narrow scupper counts.
 */
import {
  along,
  dot,
  LEVEL,
  LIFT,
  NEAR,
  shift,
  UNDER,
  type Face,
  type Faces,
  type Xyz,
} from './faces.ts';
import { END, MOVE, Paths } from './paths.ts';
import type { Rules } from './types.ts';
import type { World } from './world.ts';

/** A direction to move in, and the faces that stay in touch. */
export interface Way {
  x: number;
  y: number;
  z: number;
  on: Face[];
  kind: number;
}

/** Where water is, and what it touches there. */
export interface Spot {
  x: number;
  y: number;
  z: number;
  on: Face[];
  /** Set when the way on is already known. */
  push?: Way;
  /** Set when it lets go here: the level direction away from the edge, or [0, 0]. */
  drop?: [number, number];
  /** Set at the bottom of a dip in the ground: every face around it rises. */
  rest?: true;
}

/** Water gets over steps up to this high, metres. A film on a level surface is about as deep. */
const STEP = 5e-3;
/** Distance kept from a corner that the water leaves, metres. */
const OFF = 1.5e-3;
/** Points closer than this on the same faces share their way, metres. */
const JOIN = 0.01;
/** Whether a wall stands in a room is seen from this far in front of it, metres. */
const BESIDE = 0.5;
/** A level ledge up to this deep drains straight over its edge. Larger ones are looked at as a whole. */
const LEDGE = 0.6;
/** Moves after which a path is given up. */
const MOST = 20_000;

export type Water = ReturnType<typeof waterOn>;

const add = (a: Xyz, b: Xyz) => {
  a.x += b.x;
  a.y += b.y;
  a.z += b.z;
};
/** Whether `b` lies anticlockwise of `a`, seen against `n`: more than 0 if it does. */
const turns = (a: Xyz, b: Xyz, n: Xyz) =>
  (a.y * b.z - a.z * b.y) * n.x + (a.z * b.x - a.x * b.z) * n.y + (a.x * b.y - a.y * b.x) * n.z;

/** What the water has to ask about its surroundings. */
export interface Around {
  /** When it has nowhere to go: the point of the paths where its way goes on, or -1. */
  settle(s: Spot, node: number): number;
  /** Whether a place lies in a room. */
  room(x: number, y: number, z: number): boolean;
}

export function waterOn(
  world: World,
  { cast, face, meet, walk, walked, wallOn, rows, fan }: Faces,
  rules: Rules,
  paths: Paths,
  { settle, room }: Around = { settle: () => -1, room: () => false },
) {
  const { closed, corners, link, part, parts } = world;
  const cling = Math.sin((rules.cling * Math.PI) / 180);
  const base = rules.ground ?? world.min[2];

  /** Straight down one face, or null when it is level, or when water lets go of it. */
  const down = (f: Face): Way | null => {
    const l = Math.hypot(f.x, f.y);
    const under = f.z < -UNDER;
    if (l < (under ? cling : LEVEL)) return null;
    return {
      x: (f.x * f.z) / l,
      y: (f.y * f.z) / l,
      z: -l,
      on: [f],
      kind: under ? MOVE.under : MOVE.run,
    };
  };

  /** The steepest way that doesn't lead into any of the faces that the water touches. */
  const choose = (on: Face[]): Way | 'level' | 'drip' => {
    if (on.length === 1)
      return down(on[0]) ?? (on[0].z < -UNDER ? ('drip' as const) : ('level' as const));
    let best: Way | null = null;
    const free = (w: { x: number; y: number; z: number }, skip: Face[]) =>
      on.every((f) => skip.includes(f) || dot(w, f) >= -1e-4);
    for (const f of on) {
      const w = down(f);
      if (w && (!best || w.z < best.z - 1e-9) && free(w, [f])) best = w;
    }
    for (let i = 0; i < on.length; i++)
      for (let j = i + 1; j < on.length; j++) {
        const [a, b] = [on[i], on[j]];
        let x = a.y * b.z - a.z * b.y;
        let y = a.z * b.x - a.x * b.z;
        let z = a.x * b.y - a.y * b.x;
        const l = Math.hypot(x, y, z) * (z > 0 ? -1 : 1);
        if (Math.abs(l) < 1e-4) continue;
        x /= l;
        y /= l;
        z /= l;
        const hangs = a.z < -UNDER && b.z < -UNDER;
        if (-z < (hangs ? cling : LEVEL) || (best && z >= best.z - 1e-6)) continue;
        const w = { x, y, z, on: [a, b], kind: hangs ? MOVE.under : MOVE.corner };
        if (free(w, [a, b])) best = w;
      }
    if (best) return best;
    return on.some((f) => f.z > UNDER) ? 'level' : 'drip';
  };

  /** Looks for a face that carries on `far` beyond the end of face `f`, a few millimetres higher or lower at most. */
  const beyond = (x: number, y: number, z: number, f: Face, w: Xyz, far: number) => {
    const h = 6e-3;
    const ox = x + w.x * far + f.x * h;
    const oy = y + w.y * far + f.y * h;
    const oz = z + w.z * far + f.z * h;
    const m = meet(ox, oy, oz, -f.x, -f.y, -f.z, 2 * h);
    return m && dot(m.face, f) > 0.2 ? m.face : null;
  };

  /** The face that adjoins the end of face `f`, seen from just outside. */
  const behind = (x: number, y: number, z: number, f: Face, w: Way) => {
    for (const deep of [1e-3, 4e-3]) {
      const m = meet(
        x + w.x * 2e-3 - f.x * deep,
        y + w.y * 2e-3 - f.y * deep,
        z + w.z * 2e-3 - f.z * deep,
        -w.x,
        -w.y,
        -w.z,
        2.5e-3 + deep * 8,
      );
      if (m && dot(m.face, w) > 0.01) return m.face;
    }
    return null;
  };

  /** Over a step in front of the water, when it is low and the water can go on from its top. */
  const overStep = (x: number, y: number, z: number, f: Face, w: Way, riser: Face): Spot | null => {
    if (f.z < UNDER) return null;
    const h = STEP + 3e-3;
    // The air above it has to be free: straight up in front of the step, and from there on over it.
    const [bx, by, bz] = [x - w.x * 1e-3, y - w.y * 1e-3, z - w.z * 1e-3];
    if (cast(bx + f.x * 2e-4, by + f.y * 2e-4, bz + f.z * 2e-4, f.x, f.y, f.z, h).tri >= 0)
      return null;
    if (cast(bx + f.x * h, by + f.y * h, bz + f.z * h, w.x, w.y, w.z, 6e-3).tri >= 0) return null;
    const m = meet(
      x + w.x * 3e-3 + f.x * h,
      y + w.y * 3e-3 + f.y * h,
      z + w.z * 3e-3 + f.z * h,
      -f.x,
      -f.y,
      -f.z,
      h,
    );
    if (!m || m.far < h - STEP - 1e-4 || dot(m.face, f) < 0.3 || dot(m.face, riser) > 0.95)
      return null;
    // The top of a step in the ground looks up. A wall that stands right behind it doesn't.
    if (f.z > 0.3 && m.face.z < UNDER) return null;
    const on = down(m.face);
    if (on && dot(on, w) < 1e-3) return null;
    const [px, py, pz] = m.face.at!;
    return { x: px, y: py, z: pz, on: [m.face] };
  };

  /** Water comes to the end of face `f`, at the point where the last walk stopped. `by` are the faces beside it. */
  const atEdge = (f: Face, w: Way, by: readonly Face[] = []): Spot => {
    const { x, y, z, t, edge, next: o } = walked;
    // Out over the edge, in the plane of the face.
    const a = t * 9 + edge * 3;
    const b = t * 9 + ((edge + 1) % 3) * 3;
    const n = face(t, 1);
    const ex = corners[b] - corners[a];
    const ey = corners[b + 1] - corners[a + 1];
    const ez = corners[b + 2] - corners[a + 2];
    const e = { x: ey * n.z - ez * n.y, y: ez * n.x - ex * n.z, z: ex * n.y - ey * n.x };
    const l = Math.hypot(e.x, e.y, e.z) || 1;
    e.x /= l;
    e.y /= l;
    e.z /= l;

    let next = o >= 0 ? face(o, f.s) : null;
    if (!next || dot(e, next) > 1e-3) {
      const wall = wallOn(t, f, walked, e);
      if (wall) return { x, y, z, on: [face(t, f.s), wall] };
      // The face ends, or bends down. Another part may carry on from here, right away or behind a narrow joint.
      const more =
        beyond(x, y, z, f, w, 2e-3) ??
        beyond(x, y, z, f, e, 2e-3) ??
        (rules.gap > 2e-3 ? beyond(x, y, z, f, w, rules.gap) : null);
      // Two solids of one part can touch as well. Then the next face goes down between them, away from the one beyond.
      if (more && (!next || part[more.t] !== part[f.t] || dot(more, f) > dot(next, f) + 0.01)) {
        const [px, py, pz] = more.at!;
        if (dot(more, f) > 1 - 5e-6) return { x: px, y: py, z: pz, on: [more] };
        next = more;
      } else next ??= behind(x, y, z, f, w);
    }
    // Level direction away from the edge, for water that falls.
    const flat = Math.abs(f.z) < 0.7 ? f : e;
    const h = Math.hypot(flat.x, flat.y);
    const drop: Spot = { x, y, z, on: [f], drop: h < 1e-6 ? [0, 0] : [flat.x / h, flat.y / h] };
    /** In a corner, the other face may go on further down, such as a post behind the end of a beam. */
    const other = (): Spot | null => {
      for (const g of by) {
        if (g === f || Math.abs(g.z) > 0.7) continue;
        const p = shift(shift({ x, y, z: z - 6e-3 }, f, LIFT), g, NEAR);
        const m = meet(p.x, p.y, p.z, -g.x, -g.y, -g.z, 3 * NEAR);
        if (!m || dot(m.face, g) < 0.99) continue;
        const [px, py, pz] = m.face.at!;
        return { x: px, y: py, z: pz, on: [m.face] };
      }
      return null;
    };
    if (!next) return other() ?? drop;

    const turn = dot(e, next);
    if (Math.abs(turn) < 1e-3 && dot(f, next) > 0) return { x, y, z, on: [next] };
    // `t` is the triangle at the edge, which can be another one of the same flat run.
    if (turn < 0) return overStep(x, y, z, f, w, next) ?? { x, y, z, on: [face(t, f.s), next] };

    // The next face falls away. Water follows it if that leads down, and clings to it if it hangs steeply enough.
    const d = down(next);
    const away = along({ x: -f.x, y: -f.y, z: -f.z }, next);
    if (next.z >= -UNDER && !d) return { x, y, z, on: [next] };
    if (d && away && dot(d, away) > 1e-6) return { x, y, z, on: [next] };
    // Nothing falls off the top of the ground: next to the end of a valley, its other side leads back into it.
    if (f.z > UNDER && next.z > UNDER) return { x, y, z, on: [next] };
    const beside = other();
    if (beside) return beside;
    if (w.kind !== MOVE.rim) {
      const c = along({ x: 0, y: 0, z: -1 }, e);
      // Along the edge itself, a little inside it.
      const r = c && along(c, f);
      if (r && -r.z > cling)
        return {
          x: x - e.x * OFF,
          y: y - e.y * OFF,
          z: z - e.z * OFF,
          on: [f],
          push: { ...r, on: [f], kind: MOVE.rim },
        };
    }
    return drop;
  };

  /**
   * The steepest way on from corner `k` of a triangle, where several faces meet: down one of them, or along the valley
   * between two. Null at the bottom of a dip. `flat` leaves out faces that are steeper: their normals rise less than that.
   */
  const fromCorner = (t: number, k: number, s: Spot, flat = -UNDER): Spot | null => {
    const o = t * 9 + k * 3;
    const [x, y, z] = [corners[o], corners[o + 1], corners[o + 2]];
    const side = s.on[0].s;
    const ways: Way[] = [];
    const above = { x: 0, y: 0, z: 0 };
    /** The same for the faces that look up, and the way from the corner into them. */
    const top = { x: 0, y: 0, z: 0 };
    const into = { x: 0, y: 0, z: 0 };
    let open = false;
    for (const [a, c] of fan(t, k)) {
      const f = face(a, side);
      add(above, f);
      const [p, q] = [1, 2].map((e) => {
        const v = a * 9 + ((c + e) % 3) * 3;
        const to = { x: corners[v] - x, y: corners[v + 1] - y, z: corners[v + 2] - z };
        const l = Math.hypot(to.x, to.y, to.z);
        return { x: to.x / l, y: to.y / l, z: to.z / l };
      });
      const b = link[a * 3 + c];
      if (b < 0) open = true;
      if (f.z > UNDER) [top, into, into].forEach((v, i) => add(v, [f, p, q][i]));
      if (f.z < flat) continue;
      const w = down(f);
      const n = face(a, 1);
      // Between the two edges of this triangle that meet here.
      if (w && turns(p, w, n) > -1e-6 && turns(w, q, n) > -1e-6) ways.push(w);
      // Along the first of them. The second is the first one of the next triangle.
      if (b < 0 || -p.z <= LEVEL) continue;
      const g = face(b, side);
      // Faces come first when they are as steep as the edge between them.
      if (g.z >= flat) ways.push({ ...p, z: p.z + 1e-9, on: [f, g], kind: MOVE.corner });
    }
    if (!ways.length) return null;
    let from = shift({ x, y, z }, above, LIFT);
    // Where a wall stands right at the corner, that can be inside the wall. A little inwards it isn't.
    const up = cast(from.x, from.y, from.z, 0, 0, 1, 1e4);
    if (top.z && (open || (up.back && closed[up.tri])))
      from = shift(shift({ x, y, z }, top, LIFT), into, OFF);
    ways.sort((a, b) => a.z - b.z);
    for (const w of ways) {
      const to = { x: x + w.x * OFF, y: y + w.y * OFF, z: z + w.z * OFF };
      // Another part may cover the face, or stand in the way.
      const n = w.on.reduce((v, f) => ({ x: v.x + f.x, y: v.y + f.y, z: v.z + f.z }), {
        x: 0,
        y: 0,
        z: 0,
      });
      const p = shift(to, n, LIFT);
      const d = { x: p.x - from.x, y: p.y - from.y, z: p.z - from.z };
      const far = Math.hypot(d.x, d.y, d.z);
      if (far > 1e-6 && cast(from.x, from.y, from.z, d.x / far, d.y / far, d.z / far, far).tri >= 0)
        continue;
      return { ...to, on: w.on };
    }
    return null;
  };

  /** Out of the surface from corner `k` of a triangle, over the open edge there that lies ahead most. */
  const overRim = (t: number, k: number, side: number, w: Way): Spot | null => {
    let best = 1e-3;
    let way: Way | null = null;
    for (const [a, c] of fan(t, k))
      for (const edge of [c, (c + 2) % 3]) {
        if (link[a * 3 + edge] >= 0) continue;
        const [p, q] = [edge, (edge + 1) % 3].map((e) => a * 9 + e * 3);
        const n = face(a, 1);
        const d = [0, 1, 2].map((v) => corners[q + v] - corners[p + v]);
        const l = Math.hypot(d[0], d[1], d[2]);
        const e = {
          x: (d[1] * n.z - d[2] * n.y) / l,
          y: (d[2] * n.x - d[0] * n.z) / l,
          z: (d[0] * n.y - d[1] * n.x) / l,
        };
        if (dot(w, e) <= best) continue;
        best = dot(w, e);
        way = { ...e, on: [face(a, side)], kind: MOVE.run };
        // A little along the edge, clear of the corner.
        const by = Math.min(NEAR / l, 0.5);
        const from = edge === c ? by : 1 - by;
        Object.assign(walked, {
          x: corners[p] + d[0] * from,
          y: corners[p + 1] + d[1] * from,
          z: corners[p + 2] + d[2] * from,
          t: a,
          edge,
          next: -1,
        });
      }
    return way && atEdge(way.on[0], way);
  };

  /** The way on from a corner of the model that the water is at, once for each corner. */
  const byCorner = (s: Spot, tried: Set<string>): Spot | null => {
    for (const f of s.on)
      for (let k = 0; k < 3; k++) {
        const o = f.t * 9 + k * 3;
        const [x, y, z] = [corners[o], corners[o + 1], corners[o + 2]];
        if (Math.hypot(x - s.x, y - s.y, z - s.z) > 2 * NEAR) continue;
        const key = `${x},${y},${z}`;
        if (tried.has(key)) continue;
        tried.add(key);
        // Down a side there may be a joint, and the way over the edge knows about those.
        const on = fromCorner(f.t, k, s, 0.5);
        if (on) return on;
      }
    return null;
  };

  /** The end of the edge between two neighbours that lies ahead: a triangle and the number of that corner. */
  const endOfEdge = (
    f: Face,
    g: Face,
    s: Spot,
    w: Way,
  ): { t: number; k: number; far: number } | null => {
    if (f.s !== g.s) return null;
    for (let k = 0; k < 3; k++) {
      if (link[f.t * 3 + k] !== g.t) continue;
      const [a, b] = [k, (k + 1) % 3].map((c) => {
        const o = f.t * 9 + c * 3;
        const v = { x: corners[o] - s.x, y: corners[o + 1] - s.y, z: corners[o + 2] - s.z };
        const far = dot(v, w);
        return {
          t: f.t,
          k: c,
          far,
          off: Math.hypot(v.x - w.x * far, v.y - w.y * far, v.z - w.z * far),
        };
      });
      if (a.off > NEAR || b.off > NEAR) continue;
      return a.far > b.far ? a : b;
    }
    return null;
  };

  /**
   * Lines that run above a face also meet the faces that rise behind the next corner. Those hang together with this one,
   * so the way over the edges gets there anyway.
   */
  const around = (t: number, k: number, h: Face) => fan(t, k).some(([a]) => a === h.t);

  /** Moves over one face until something changes. `far` says how far that was. */
  const slide = (s: Spot, w: Way, limit = Infinity): { far: number; to: Spot | null } => {
    const f = w.on[0];
    let { x, y, z } = s;
    for (const g of s.on) {
      if (g === f) continue;
      const off = along(g, f);
      if (!off) continue;
      x += off.x * OFF;
      y += off.y * OFF;
      z += off.z * OFF;
    }
    walk(f.t, x, y, z, w, limit);
    const ends = walked.edge >= 0;
    // Straight up from sloping ground, because its own direction may lead into a wall next to the water.
    const up = f.z > 0.3 ? { x: 0, y: 0, z: LIFT / f.z } : shift({ x: 0, y: 0, z: 0 }, f, LIFT);
    let hit = meet(
      x + up.x,
      y + up.y,
      z + up.z,
      w.x,
      w.y,
      w.z,
      walked.far + (ends ? rules.gap : 0),
    );
    if (hit && walked.next >= 0 && [0, 1, 2].some((k) => around(walked.t, k, hit!.face)))
      hit = null;
    // The line runs a little above the face, so step back to where the two planes meet.
    const back = hit && dot(hit.face, up) / Math.min(-1e-6, dot(hit.face, w));
    // Where the ground goes on at the end of the face, there is no joint to get over.
    const on = ends && walked.next >= 0 && face(walked.next, f.s).z > UNDER;
    if (hit && !(on && hit.far + back! > walked.far + 1e-3)) {
      const far = Math.max(0, Math.min(hit.far + back!, walked.far + rules.gap));
      const [px, py, pz] = [x + w.x * far, y + w.y * far, z + w.z * far];
      const over = overStep(px, py, pz, f, w, hit.face);
      if (over) return { far, to: over };
      // The triangle that it has got to counts: others in the same flat run differ a hair in their fall.
      const at = walked.t === f.t ? f : face(walk(f.t, x, y, z, w, far).t, f.s);
      return { far, to: { x: px, y: py, z: pz, on: [at, hit.face] } };
    }
    if (!ends) return { far: limit, to: null };
    return { far: walked.far, to: atEdge(f, w, s.on) };
  };

  /** Moves along the corner between two faces until one of them ends or something is in the way. */
  const follow2 = (s: Spot, w: Way): { far: number; to: Spot } => {
    const [f, g] = w.on;
    const onF = along(g, f)!;
    const onG = along(f, g)!;
    let { x, y, z } = s;
    // Leaves a third face behind.
    for (const h of s.on) {
      if (h === f || h === g) continue;
      x += w.x * OFF;
      y += w.y * OFF;
      z += w.z * OFF;
    }
    // Between two neighbours, the corner is an edge of the model, and its end is known exactly.
    const end = f.z > -UNDER && g.z > -UNDER ? endOfEdge(f, g, { x, y, z, on: [] }, w) : null;
    if (end && end.far > 0) {
      const hit = meet(
        x + (f.x + g.x) * LIFT,
        y + (f.y + g.y) * LIFT,
        z + (f.z + g.z) * LIFT,
        w.x,
        w.y,
        w.z,
        end.far + rules.gap,
      );
      const free = !hit || around(end.t, end.k, hit.face);
      const on = free ? (fromCorner(end.t, end.k, s) ?? overRim(end.t, end.k, f.s, w)) : null;
      if (on) return { far: end.far, to: on };
      if (
        free &&
        fan(end.t, end.k).every(([t, k]) => link[t * 3 + k] >= 0 && face(t, f.s).z > UNDER)
      )
        return {
          far: end.far,
          to: {
            x: x + w.x * end.far,
            y: y + w.y * end.far,
            z: z + w.z * end.far,
            on: [f, g],
            rest: true,
          },
        };
    }
    /** How far this face goes on, seen a few millimetres away from the corner. */
    const reach = (h: Face, off: { x: number; y: number; z: number }, by: number) => {
      let [ax, ay, az] = h.at ?? [x, y, z];
      const to = { x: x + off.x * by - ax, y: y + off.y * by - ay, z: z + off.z * by - az };
      const k = dot(to, h);
      to.x -= h.x * k;
      to.y -= h.y * k;
      to.z -= h.z * k;
      const l = Math.hypot(to.x, to.y, to.z);
      let t = h.t;
      if (l > 1e-7) {
        walk(t, ax, ay, az, { x: to.x / l, y: to.y / l, z: to.z / l }, l);
        ({ x: ax, y: ay, z: az, t } = walked);
      }
      walk(t, ax, ay, az, w, Infinity);
      return { ...walked };
    };
    const a = reach(f, onF, LIFT);
    const b = reach(g, onG, LIFT * 2);
    const far = Math.min(a.far, b.far);
    const hit = meet(
      x + (f.x + g.x) * LIFT,
      y + (f.y + g.y) * LIFT,
      z + (f.z + g.z) * LIFT,
      w.x,
      w.y,
      w.z,
      far + rules.gap,
    );
    if (hit) {
      // Back to where the corner itself meets that face, because the line runs a little above it.
      const above = LIFT * (dot(f, hit.face) + dot(g, hit.face));
      const back = above / Math.min(-1e-6, dot(hit.face, w));
      const at = Math.max(0, Math.min(hit.far + back, far + rules.gap));
      return {
        far: at,
        to: { x: x + w.x * at, y: y + w.y * at, z: z + w.z * at, on: [f, g, hit.face] },
      };
    }
    if (b.far <= a.far) {
      // The second face ends. The next one may carry on at once, bent a little, or behind a joint.
      for (const past of b.next < 0 ? [far + 1e-3, far + rules.gap] : [far + 1e-3]) {
        const [px, py, pz] = [x + w.x * past, y + w.y * past, z + w.z * past];
        const more = meet(
          px + f.x * LIFT + g.x * 0.01,
          py + f.y * LIFT + g.y * 0.01,
          pz + f.z * LIFT + g.z * 0.01,
          -g.x,
          -g.y,
          -g.z,
          0.015,
        );
        if (!more || dot(more.face, g) < 0.9) continue;
        // To where the two planes meet, or just onto the new one when they are nearly the same.
        const m = more.face;
        const [qx, qy, qz] = m.at!;
        const c = dot(f, m);
        const wedge = 1 - c * c;
        const k =
          ((qx - px) * m.x + (qy - py) * m.y + (qz - pz) * m.z) / (wedge < 0.05 ? 1 : wedge);
        const b2 = wedge < 0.05 ? 0 : -k * c;
        return {
          far: past,
          to: {
            x: px + m.x * k + f.x * b2,
            y: py + m.y * k + f.y * b2,
            z: pz + m.z * k + f.z * b2,
            on: [f, m],
          },
        };
      }
      // Along a wall on rough ground, the floor can go on at a sharp angle.
      const floor = b.next < 0 || f.z > 0.5 ? null : face(b.next, g.s);
      const on = floor && floor.z > UNDER ? [f, floor] : [f];
      const at = far + (on.length > 1 ? 0 : 5e-4);
      if (on.length > 1 || a.far > at)
        return { far, to: { x: x + w.x * at, y: y + w.y * at, z: z + w.z * at, on } };
    }
    Object.assign(walked, a);
    const to = atEdge(f, w, [g]);
    // The second face goes on beside the water.
    if (b.far > far + NEAR && !to.push && !to.drop && to.on.every((h) => dot(h, g) < 0.99))
      to.on = [...to.on, g];
    return { far, to };
  };

  /**
   * Where water ends up after it lets go. Null means the ground below the model. `wall` is how far the edge stands out
   * from a wall that is too close to stay dry, or -1.
   */
  const fall = (s: Spot): { to: Spot | null; wall: number } => {
    const [ox, oy] = s.drop!;
    const { x, y, z } = s;
    let to: Spot | null = null;
    // How far back under the edge the air is free.
    let room = rules.clear;
    if (ox || oy) {
      const near = meet(x + ox * 3e-3, y + oy * 3e-3, z - 0.01, -ox, -oy, 0, rules.clear + 3e-3);
      if (near && near.face.z > -0.5) {
        const [px, py, pz] = near.face.at!;
        return {
          to: { x: px, y: py, z: pz, on: [near.face] },
          wall: Math.max(0, near.far - 3e-3),
        };
      }
      if (near) room = near.far - 5e-3;
    }
    const n = s.on[0];
    const hang = ox || oy ? 0 : 2e-3;
    const first = meet(
      x + ox * 3e-3 + n.x * hang,
      y + oy * 3e-3 + n.y * hang,
      z + n.z * hang - 1e-3,
      0,
      0,
      -1,
      1e4,
    );
    if (first) to = { x: 0, y: 0, z: 0, on: [first.face] };
    if ((ox || oy) && room > 1e-3) {
      // A sill or a kerb just behind the edge catches the water too.
      const second = meet(x - ox * room, y - oy * room, z - 0.01, 0, 0, -1, 1e4);
      if (second && (!first || second.face.at![2] > first.face.at![2] + 5e-3))
        to = { x: 0, y: 0, z: 0, on: [second.face] };
    }
    if (to) [to.x, to.y, to.z] = to.on[0].at!;
    return { to, wall: -1 };
  };

  // Points where ways can join: an open-addressing table of path points, by 10 mm cell.
  let slots = new Int32Array(1 << 16).fill(-1);
  let used = 0;
  const cellOf = (x: number, y: number, z: number) => {
    let h =
      Math.imul(Math.floor(x / JOIN), 73856093) ^
      Math.imul(Math.floor(y / JOIN), 19349663) ^
      Math.imul(Math.floor(z / JOIN), 83492791);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    return h ^ (h >>> 13);
  };
  const sameCell = (i: number, s: Spot) =>
    Math.floor(paths.x[i] / JOIN) === Math.floor(Math.fround(s.x) / JOIN) &&
    Math.floor(paths.y[i] / JOIN) === Math.floor(Math.fround(s.y) / JOIN) &&
    Math.floor(paths.z[i] / JOIN) === Math.floor(Math.fround(s.z) / JOIN);
  const extra = new Map<number, Face[]>();
  /** An earlier point on the same faces, close by, or -1. Points from `mine` on have to be on the very same triangles. */
  const known = (s: Spot, mine: number): number => {
    const mask = slots.length - 1;
    const [x, y, z] = [s.x, s.y, s.z].map(Math.fround);
    for (let k = cellOf(x, y, z) & mask; slots[k] >= 0; k = (k + 1) & mask) {
      const i = slots[k];
      if (!sameCell(i, s)) continue;
      const on = extra.get(i)!;
      const same = (f: Face, j: number) =>
        i < mine ? dot(f, s.on[j]) > 0.9999 : f.t === s.on[j].t && f.s === s.on[j].s;
      if (on.length === s.on.length && on.every(same)) return i;
    }
    return -1;
  };
  const remember = (i: number, on: Face[]) => {
    if (++used * 2 > slots.length) {
      const old = slots;
      slots = new Int32Array(old.length * 2).fill(-1);
      for (const o of old) if (o >= 0) insert(o);
    }
    extra.set(i, on);
    insert(i);
  };
  const insert = (i: number) => {
    const mask = slots.length - 1;
    let k = cellOf(paths.x[i], paths.y[i], paths.z[i]) & mask;
    while (slots[k] >= 0) k = (k + 1) & mask;
    slots[k] = i;
  };

  /** How the water ends here, if it does. Puts down which part takes it. */
  const endOf = (s: Spot, node: number): number => {
    for (const { t } of s.on) {
      const { role } = parts[part[t]];
      if (!role) continue;
      paths.into.set(node, part[t]);
      return END[role];
    }
    // At the edge of a wall that is cut there, or below it.
    if (s.z > base + (s.drop ? 1e-3 : -1e-3)) return 0;
    const [ox, oy] = s.drop ?? [s.on[0].x, s.on[0].y];
    return landing(s.x + ox * BESIDE, s.y + oy * BESIDE);
  };
  /** Water that comes down to the ground within a building is inside: there, the floor lies lower, or the file has none. */
  const landing = (x: number, y: number) => (room(x, y, base) ? END.indoors : END.ground);

  /** Ways out of a dead end that are close and need no closer look: along a level corner, or over the edge of a ledge. */
  const aside = (s: Spot): Way | null => {
    const flat = s.on.find((f) => f.z > UNDER && Math.hypot(f.x, f.y) < LEVEL);
    let best: Way | null = null;
    let nearest = Infinity;
    // Not up a slope: the floor of a dip rises to all sides.
    const goesOn = (to: Spot) =>
      to.z < s.z + 1e-3 && (to.drop || to.push || typeof choose(to.on) !== 'string');
    if (!flat) {
      const f = s.on.find((a) => a.z > UNDER);
      if (!f) return null;
      for (const g of s.on) {
        if (g === f) continue;
        const c = along({ x: f.y * g.z - f.z * g.y, y: f.z * g.x - f.x * g.z, z: 0 }, f);
        if (!c) continue;
        for (const k of [1, -1]) {
          const w: Way = { x: c.x * k, y: c.y * k, z: c.z * k, on: [f, g], kind: MOVE.spread };
          if (w.z > LEVEL || s.on.some((h) => h !== f && h !== g && dot(w, h) < -1e-4)) continue;
          const { far, to } = follow2(s, w);
          if (far < nearest && goesOn(to)) {
            nearest = far;
            best = w;
          }
        }
      }
      return best;
    }
    // Along and across the wall behind the water, or else the longest edge of the face.
    const wall = s.on.find((f) => f !== flat);
    const u = (wall && along({ x: wall.x, y: wall.y, z: 0 }, flat)) ?? { ...rows(flat), z: 0 };
    const v = { x: -u.y, y: u.x, z: 0 };
    for (const d of [u, { x: -u.x, y: -u.y, z: 0 }, v, { x: -v.x, y: -v.y, z: 0 }]) {
      const p = along(d, flat);
      if (!p || s.on.some((h) => h !== flat && dot(p, h) < -1e-4)) continue;
      const w: Way = { ...p, on: [flat], kind: MOVE.spread };
      const { far, to } = slide(s, w, LEDGE);
      if (to && far < nearest && goesOn(to)) {
        nearest = far;
        best = w;
      }
    }
    return best;
  };

  /** Follows water from here to where it ends, or to where other water has passed before. Returns its first point. */
  const follow = (start: Spot, into = -1): number => {
    let s = start;
    let node = into;
    let head = into;
    /** Points from here on belong to this path. */
    const mine = paths.size;
    // Where it last got somewhere, and the moves since.
    let [rx, ry, rz] = [s.x, s.y, s.z];
    let still = 0;
    let stuck = false;
    /** Corners of the model that have been tried as a way out. */
    const tried = new Set<string>();
    for (let i = 0; i < MOST; i++) {
      const f = s.on[0];
      if (i || into < 0) {
        const old = s.push || s.drop ? -1 : known(s, mine);
        // Back at a point of its own, and no lower: the bottom of a dip, where several faces meet.
        if (old >= mine) stuck ||= s.z > paths.z[old] - 1e-5;
        else if (old >= 0) {
          if (node >= 0) paths.next[node] = old;
          return head < 0 ? old : head;
        }
        const here = paths.add(s.x, s.y, s.z, f.t, f.s, MOVE.run);
        if (node >= 0) paths.next[node] = here;
        if (!s.push && !s.drop && !stuck) remember(here, s.on);
        node = here;
        if (head < 0) head = here;
      }
      const end = endOf(s, node);
      if (end) {
        paths.kind[node] = end;
        return head;
      }
      if (Math.hypot(s.x - rx, s.y - ry) > JOIN || s.z < rz - 1e-3) {
        [rx, ry, rz] = [s.x, s.y, s.z];
        still = 0;
      } else if (++still > 16) stuck = true;
      const rest = stuck || s.rest;
      let w: Way | 'level' | 'drip' = rest ? 'level' : (s.push ?? (s.drop ? 'drip' : choose(s.on)));
      if (w === 'level') {
        // Next to a corner of the model, the way on may lead over one of the other faces there.
        const on = byCorner(s, tried);
        if (on) {
          paths.tri[node] = on.on[0].t;
          paths.back[node] = on.on[0].s < 0 ? 1 : 0;
          s = on;
          stuck = false;
          continue;
        }
      }
      if (w === 'drip') {
        s.drop ??= [0, 0];
        const { to, wall } = fall(s);
        paths.kind[node] = wall < 0 ? MOVE.fall : MOVE.touch;
        paths.gap[node] = Math.max(0, wall);
        if (!to || to.z < base) {
          const [ox, oy] = s.drop;
          const end = paths.add(s.x, s.y, base, -1, 1, landing(s.x + ox * OFF, s.y + oy * OFF));
          paths.next[node] = end;
          return head;
        }
        s = to;
        continue;
      }
      if (w === 'level') {
        const way = rest ? null : aside(s);
        if (!way) {
          paths.kind[node] = MOVE.spread;
          const on = settle(s, node);
          if (on < 0) paths.kind[node] = END.lost;
          else paths.next[node] = on;
          return head;
        }
        w = way;
      }
      paths.kind[node] = w.kind;
      // In a corner, the water goes on over one of the faces that it touches.
      paths.tri[node] = w.on[0].t;
      paths.back[node] = w.on[0].s < 0 ? 1 : 0;
      const { to }: { to: Spot | null } = w.on.length === 2 ? follow2(s, w) : slide(s, w);
      if (!to) break;
      s = to;
    }
    paths.kind[node] = END.lost;
    return head;
  };

  return { follow, slide, choose };
}
