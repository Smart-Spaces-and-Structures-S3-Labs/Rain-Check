/**
 * Measures the ground around a spot where water stands, in small square cells: how high the floor is, and how high water
 * has to rise to get from one cell to the next. A cell is only looked at when the water gets there.
 */
import { along, LEVEL, type Face, type Faces } from './faces.ts';
import { MOVE } from './paths.ts';
import type { Rules } from './types.ts';
import type { Spot } from './water.ts';
import type { World } from './world.ts';

/** Height differences up to this don't matter, metres. */
export const SAME = 1e-3;
/** Lines between cells run this far above the water. */
const ABOVE = 3e-3;
/** Lines between cells start and end this far beyond them, so that a face exactly in between isn't missed. */
const EDGE = 1e-3;
/** Openings in an upstand are looked for at this spacing, metres. */
const FINE = 0.025;
/** Water never stands deeper than this, metres. Walls that hold back more count as closed: a yard needs an outlet. */
const DEEPEST = 1.2;
/** Holes with rims longer than this can't hide between the cells. */
const RIM = 3;

/** The four neighbours of a cell, by row and column. */
export const SIDES = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;

/** Cells in rows. Cell 0 is where the water got stuck. */
export class Patch {
  i: number[] = [];
  j: number[] = [];
  /** The point that stands for a cell: its middle, or a place beside it when the middle lies in a wall. */
  x: number[] = [];
  y: number[] = [];
  /** Height of the floor, and the face that it is on. */
  z: number[] = [];
  face: Face[] = [];
  /** How high water has to rise to get to each neighbour, four per cell. NaN until that has been looked at. */
  over: number[] = [];
  index = new Map<number, number>();
  /** Side of a cell, middle of the first one, and direction of the rows. */
  h: number;
  x0: number;
  y0: number;
  ux: number;
  uy: number;

  constructor(h: number, x0: number, y0: number, ux: number, uy: number) {
    this.h = h;
    this.x0 = x0;
    this.y0 = y0;
    this.ux = ux;
    this.uy = uy;
  }

  add(i: number, j: number, x: number, y: number, z: number, face: Face): number {
    const c = this.i.length;
    this.index.set(i * 65536 + j, c);
    this.i.push(i);
    this.j.push(j);
    this.x.push(x);
    this.y.push(y);
    this.z.push(z);
    this.face.push(face);
    this.over.push(NaN, NaN, NaN, NaN);
    return c;
  }

  /** The neighbour on one side, when it is known. */
  beside(c: number, d: number): number | undefined {
    return this.index.get((this.i[c] + SIDES[d][0]) * 65536 + this.j[c] + SIDES[d][1]);
  }

  /** The cell around a place, when it is known. */
  around(x: number, y: number): number | undefined {
    const [u, v] = [x - this.x0, y - this.y0];
    const i = Math.round((u * this.ux + v * this.uy) / this.h);
    const j = Math.round((v * this.ux - u * this.uy) / this.h);
    return this.index.get(i * 65536 + j);
  }

  /** Direction of one side. */
  way(d: number): [number, number] {
    const [a, b] = SIDES[d];
    return [a * this.ux - b * this.uy, a * this.uy + b * this.ux];
  }
}

/** How water gets from a cell to a neighbour. */
export interface Crossing {
  /** How high it has to rise for that. */
  over: number;
  /** Where it gets to. Without a face there is nothing below. */
  x: number;
  y: number;
  z: number;
  face: Face | null;
  /** How far beside the point of the cell it leaves, when the opening is narrow. */
  by: number;
  /** It goes down a slot in the floor before the next cell. */
  slot?: true;
  /** The drain or gutter that stands there, by its part. */
  into?: number;
}

/** A short edge of a floor where it drops away, as around a hole for an outlet. */
export interface Rim {
  x: number;
  y: number;
  length: number;
  spot: Spot;
}

export type Ground = ReturnType<typeof groundOf>;

export function groundOf(world: World, faces: Faces, rules: Rules) {
  const { closed, corners, link, part, parts, count } = world;
  const { cast, face, flush, meet, walk, wallsBy, rows } = faces;

  /** Triangles of each part: from and up to. */
  const ranges = new Uint32Array(parts.length * 2);
  for (let t = count - 1; t >= 0; t--) {
    ranges[part[t] * 2] = t;
    if (!ranges[part[t] * 2 + 1]) ranges[part[t] * 2 + 1] = t + 1;
  }

  /** From a point that may lie inside a solid: how high up the open air begins. */
  const topOf = (x: number, y: number, z: number): number => {
    let at = z;
    for (let k = 0; k < 40; k++) {
      const past = k ? 2e-4 : 0;
      const h = cast(x, y, at + past, 0, 0, 1, DEEPEST * 2);
      if (h.tri < 0) return at;
      if (!(closed[h.tri] && h.back) && h.t > 0.02) return at;
      at += h.t + past;
      if (at > z + DEEPEST) return Infinity;
    }
    return Infinity;
  };

  /** What is in the way of a stream as wide as the widest gap that counts as sealed. Null when it is free. */
  const half = rules.gap / 2 + 1e-4;
  const blocked = (
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    far: number,
  ): { x: number; y: number; t: number; tri: number; back: boolean } | null => {
    // The middle counts too: close to a wall, one of the sides can start inside of it.
    for (const k of [half, -half, 0]) {
      const [x2, y2] = [x - dy * k, y + dx * k];
      const h = cast(x2 - dx * EDGE, y2 - dy * EDGE, z, dx, dy, 0, far + 2 * EDGE);
      if (h.tri >= 0) return { x: x2, y: y2, t: h.t - EDGE, tri: h.tri, back: h.back };
    }
    return null;
  };

  /** The lowest height, `z` or more, at which water gets straight on for `far`. Infinity when it can't. */
  const passage = (
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    far: number,
  ): number => {
    let p = z;
    for (let k = 0; k < 12; k++) {
      const h = blocked(x, y, p + ABOVE, dx, dy, far);
      // It also has to rise that far where it stands.
      if (!h) return p - z > 0.03 && meet(x, y, z + ABOVE, 0, 0, 1, p - z) ? Infinity : p;
      let top: number;
      if (!closed[h.tri]) {
        // A sheet without thickness: up to its edge.
        const f = face(h.tri, h.back ? -1 : 1);
        const l = Math.hypot(f.x, f.y);
        if (l < 0.05) return Infinity;
        const up = { x: (-f.x * f.z) / l, y: (-f.y * f.z) / l, z: l };
        top = Math.max(
          p + 1e-3,
          walk(h.tri, h.x + dx * h.t, h.y + dy * h.t, p + ABOVE, up, DEEPEST).z,
        );
      } else if (h.back) {
        if (k) return Infinity;
        top = topOf(h.x, h.y, p + ABOVE);
      } else {
        const f = face(h.tri, 1);
        const [hx, hy] = [h.x + dx * h.t, h.y + dy * h.t];
        const up = f.z > 0.05 && along({ x: dx, y: dy, z: 0 }, f);
        // Up a slope to its end, or straight up to the top of what stands there.
        top = up
          ? walk(h.tri, hx, hy, p + ABOVE, up, (far - h.t) / Math.hypot(up.x, up.y)).z
          : topOf(hx + dx * 2e-3, hy + dy * 2e-3, p + ABOVE);
      }
      if (top > z + DEEPEST) return Infinity;
      p = Math.max(p + 1e-3, top);
    }
    return Infinity;
  };

  /** The floor under a place. A narrow joint between two parts doesn't count as a hole. */
  const floorAt = (x: number, y: number, z: number): Face | null => {
    const b = meet(x, y, z + ABOVE, 0, 0, -1, 1e4);
    const near = 0.02 + ABOVE;
    const side = rules.gap * 1.5;
    // At the bottom of a valley, the floor is lower by its slope.
    if (b && b.far < near + (side * Math.hypot(b.face.x, b.face.y)) / Math.max(0.1, b.face.z))
      return b.face;
    for (const [ax, ay] of [
      [side, 0],
      [0, side],
    ]) {
      const one = meet(x + ax, y + ay, z + ABOVE, 0, 0, -1, near);
      if (!one || !meet(x - ax, y - ay, z + ABOVE, 0, 0, -1, near)) continue;
      const f = one.face;
      f.at = [x, y, f.at![2] + (f.x * ax + f.y * ay) / Math.max(0.1, f.z)];
      return f;
    }
    return b && b.face;
  };

  /** How far it is to a slot in the floor that is wide enough to take the water, or -1 without one before `far`. */
  const slotAt = (
    f: Face,
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    far: number,
  ): number => {
    let on = f;
    let at = 0;
    let low = z;
    for (let k = 0; k < 40; k++) {
      const d = on.z > 0.2 && along({ x: dx, y: dy, z: 0 }, on);
      if (!d) return -1;
      const flat = Math.hypot(d.x, d.y);
      const w = walk(on.t, x + dx * at, y + dy * at, low, d, (far - at) / flat);
      at += w.far * flat;
      low = w.z;
      if (at + rules.gap >= far) return -1;
      const next = w.next < 0 ? null : face(w.next, f.s);
      if (next && next.z > 0.5) {
        on = next;
        at += 1e-5;
        continue;
      }
      // Its floor ends here. Something else may carry on behind a joint.
      const past = at + rules.gap;
      const top = Math.max(z, low) + ABOVE;
      const b = meet(x + dx * past, y + dy * past, top, 0, 0, -1, top - low + 0.02);
      if (!b) return at;
      on = b.face;
      at = past;
      low = b.face.at![2];
    }
    return -1;
  };

  /** How water gets from a cell to its neighbour on one side, or null when it can't. */
  const cross = (p: Patch, c: number, d: number): Crossing | null => {
    const { h } = p;
    const [x, y, z] = [p.x[c], p.y[c], p.z[c]];
    const [dx, dy] = p.way(d);
    const o = p.beside(c, d);
    const land = (x2: number, y2: number, over: number, by: number): Crossing => {
      const f = floorAt(x2, y2, over);
      return { over, x: x2, y: y2, z: f ? f.at![2] : -Infinity, face: f, by };
    };
    // Straight to the point of the next cell.
    const [i, j] = [p.i[c] + SIDES[d][0], p.j[c] + SIDES[d][1]];
    const x2 = o === undefined ? p.x0 + (i * p.ux - j * p.uy) * h : p.x[o];
    const y2 = o === undefined ? p.y0 + (i * p.uy + j * p.ux) * h : p.y[o];
    const far = Math.hypot(x2 - x, y2 - y);
    if (far > 0.1 * h) {
      const [ex, ey] = [(x2 - x) / far, (y2 - y) / far];
      const f = p.face[c];
      const up = f.z > 0.2 && ex * f.x + ey * f.y < -LEVEL && along({ x: ex, y: ey, z: 0 }, f);
      if (up) {
        // The floor rises: along it, and level from its end.
        const flat = Math.hypot(up.x, up.y);
        const { far: l, x: rx, y: ry, z: rz } = walk(f.t, x, y, z, up, far / flat);
        if (cast(x, y, z + ABOVE, up.x, up.y, up.z, l + EDGE).tri < 0) {
          const rest = far - l * flat;
          // From a little before its end, because a wall may stand right there.
          const run = Math.min(l * flat, rules.gap);
          const over =
            rest > 1e-6 ? passage(rx - ex * run, ry - ey * run, rz, ex, ey, rest + run) : rz;
          if (over < Infinity) return land(x2, y2, over, 0);
        }
      }
      const wall = blocked(x, y, z + ABOVE, ex, ey, far);
      if (!wall) {
        const at = slotAt(f, x, y, z, ex, ey, far);
        if (at < 0) return land(x2, y2, z, 0);
        const past = at + rules.gap / 2;
        return { ...land(x + ex * past, y + ey * past, z, 0), slot: true };
      }
      const into = part[wall.tri];
      const { role } = parts[into];
      if (role && role !== 'ground') return { over: z, x: x2, y: y2, z, face: null, by: 0, into };
      // Rising ground: the straight line to its surface is free.
      const top = topOf(x2, y2, z + ABOVE);
      if (top > z + ABOVE && top < z + 2 * far + 0.02) {
        const up = (top - z) / far;
        const l = Math.hypot(1, up);
        if (cast(x, y, z + ABOVE, ex / l, ey / l, up / l, far * l).tri < 0)
          return land(x2, y2, top, 0);
      }
    }
    // An upstand. Its lowest place may be narrow, so it is looked at from side to side.
    const step = Math.max(FINE, h / 24);
    let lowest = Infinity;
    let from = 0;
    const look = (by: number) => {
      const over = passage(x - dy * by, y + dx * by, z, dx, dy, h);
      if (over < lowest - SAME) {
        lowest = over;
        from = by;
      }
    };
    look(0);
    for (const k of [1, -1]) {
      const side = cast(x, y, z + ABOVE, -dy * k, dx * k, 0, h);
      const reach = side.tri < 0 ? h / 2 : side.t - half - 1e-3;
      for (let by = step; lowest > z + SAME && by < reach + step; by += step)
        if (reach > 0) look(Math.min(by, reach) * k);
    }
    if (lowest === Infinity) return null;
    return land(x - dy * from + dx * h, y + dx * from + dy * h, lowest, from);
  };

  // Directions in which the open air was found last, to try first.
  const looks = Array.from({ length: 16 }, (_, k) => [
    Math.cos((k * Math.PI) / 8 + 0.1),
    Math.sin((k * Math.PI) / 8 + 0.1),
  ]);
  /** Bridges have pockets under the deck, but no rooms. Models without classes could be anything. */
  const building =
    !world.parts.some((p) => p.cls) ||
    world.parts.some((p) => /^Ifc(Wall|CurtainWall|Door|Window)/.test(p.cls));
  /**
   * Whether a place is inside a building: covered, and closed on all sides but for a window's width. It takes some
   * width and height, so that the gap under a kerb or behind a post doesn't count. Where parts of a model overlap, water
   * can also get into a solid. That isn't a room.
   */
  const indoors = (x: number, y: number, z: number): 'room' | 'solid' | null => {
    const up = meet(x, y, z + ABOVE, 0, 0, 1, 40);
    if (!up || up.far < 0.3) return null;
    const h = z + Math.min(1.6, up.far * 0.6);
    const wide = up.far > 1.9 ? 0.4 : 1;
    let free = 0;
    let room = 0;
    let solid = 0;
    for (let k = 0; k < looks.length; k++) {
      const [dx, dy] = looks[k];
      const { tri, t, back } = cast(x, y, h, dx, dy, 0, 200);
      if (tri >= 0) {
        if (t > wide) room++;
        if (back && closed[tri]) solid++;
        continue;
      }
      looks.splice(k, 1);
      looks.unshift([dx, dy]);
      if (++free > 1) return null;
    }
    if (solid >= looks.length / 2) return 'solid';
    return building && room >= 8 ? 'room' : null;
  };

  const rims = new Map<number, Rim[]>();
  /** Short edges where the flat run around a triangle drops away: holes that may be smaller than a cell. */
  const rimsOf = ({ t, s: side }: Face): Rim[] => {
    const known = rims.get(t * 2 + (side < 0 ? 1 : 0));
    if (known) return known;
    const list: Rim[] = [];
    const n = face(t, 1);
    const level = (q: number) =>
      (corners[q * 9] - corners[t * 9]) * n.x +
      (corners[q * 9 + 1] - corners[t * 9 + 1]) * n.y +
      (corners[q * 9 + 2] - corners[t * 9 + 2]) * n.z;
    // Every triangle of the part in the same plane, joined or not. In huge parts, only those that are joined.
    const [from, to] = [ranges[part[t] * 2], ranges[part[t] * 2 + 1]];
    let flat: number[] = [];
    if (to - from < 4000) {
      for (let q = from; q < to; q++)
        if (part[q] === part[t] && flush(q, t) && Math.abs(level(q)) < 2e-3) flat.push(q);
    } else {
      const seen = new Set([t]);
      flat = [t];
      for (const q of flat)
        for (let k = 0; k < 3; k++) {
          const o = link[q * 3 + k];
          if (o < 0 || seen.has(o) || !flush(o, t)) continue;
          seen.add(o);
          flat.push(o);
        }
    }
    for (const q of flat) {
      rims.set(q * 2 + (side < 0 ? 1 : 0), list);
      const f = face(q, side);
      for (let k = 0; k < 3; k++) {
        const o = link[q * 3 + k];
        if (o >= 0 && flush(o, q)) continue;
        const a = q * 9 + k * 3;
        const b = q * 9 + ((k + 1) % 3) * 3;
        const [ex, ey] = [corners[b] - corners[a], corners[b + 1] - corners[a + 1]];
        const length = Math.hypot(ex, ey);
        if (length < 1e-3 || length > RIM) continue;
        const out = { x: (ey / length) * side, y: (-ex / length) * side, z: 0 };
        const [x, y, z] = [0, 1, 2].map((v) => (corners[a + v] + corners[b + v]) / 2);
        const floor = floorAt(x + out.x * 6e-3, y + out.y * 6e-3, z);
        if (floor && floor.at![2] > z - 0.02) continue;
        if (cast(x - out.x * 5e-3, y - out.y * 5e-3, z + ABOVE, out.x, out.y, 0, 0.012).tri >= 0)
          continue;
        const w = along(out, f) ?? out;
        list.push({
          x: x - (out.x * length) / 2,
          y: y - (out.y * length) / 2,
          length,
          spot: {
            x: x - w.x * 5e-3,
            y: y - w.y * 5e-3,
            z: z - w.z * 5e-3,
            on: [f],
            push: { ...w, on: [f], kind: MOVE.spread },
          },
        });
      }
    }
    return list;
  };

  /** How far a cell goes on one side: halfway to the next one, or up to the wall or the edge. */
  const reach = (p: Patch, c: number, d: number, level: number): number => {
    const [dx, dy] = p.way(d);
    const { h } = p;
    const f = p.face[c];
    // Halfway up the water, because the wall may end at its surface.
    const wall = cast(p.x[c], p.y[c], Math.max(p.z[c], (level + p.z[c]) / 2) + ABOVE, dx, dy, 0, h);
    if (wall.tri >= 0) return wall.t;
    if (Math.hypot(f.x, f.y) > 0.02) return h / 2;
    const { far } = walk(f.t, p.x[c], p.y[c], p.z[c], { x: dx, y: dy, z: 0 }, h);
    return far < h ? far : h / 2;
  };

  /** The first cell for a spot where water got stuck. */
  const patchAt = (s: Spot, h: number): Patch => {
    const floor = s.on.reduce((a, b) => (b.z > a.z ? b : a));
    const steep = (f: Face) => f !== floor && Math.hypot(f.x, f.y) > 0.3;
    const touched = s.on.filter(steep);
    const walls = touched.length ? touched : wallsBy(floor, s).filter(steep);
    // Rows run along the wall behind the water, or along the longest edge of the face.
    let { x: ux, y: uy } = rows(floor);
    if (walls.length) {
      const l = Math.hypot(walls[0].x, walls[0].y);
      ux = -walls[0].y / l;
      uy = walls[0].x / l;
    }
    // Half a cell away from the walls, or less on a narrow ledge.
    for (const share of [0.5, 0.25, 0.1, 0.03, 0]) {
      let [x, y] = [s.x, s.y];
      for (const f of walls) {
        const l = Math.hypot(f.x, f.y);
        const off = Math.max(share * h, half + 2e-3);
        x += (f.x / l) * off;
        y += (f.y / l) * off;
      }
      const ideal = s.z - (floor.x * (x - s.x) + floor.y * (y - s.y)) / Math.max(0.1, floor.z);
      const f = floorAt(x, y, Math.max(ideal, s.z) + 0.02);
      if (!f || f.at![2] < ideal - 5e-3 || f.at![2] > ideal + h + 0.02) continue;
      const p = new Patch(h, x, y, ux, uy);
      p.add(0, 0, x, y, f.at![2], f);
      return p;
    }
    const p = new Patch(h, s.x, s.y, ux, uy);
    p.add(0, 0, s.x, s.y, s.z, floor);
    return p;
  };

  /** The area around a spot that water would cover, roughly, in square metres: up to walls, rims and rising ground. */
  const roomAt = (s: Spot): number => {
    const f = s.on.reduce((a, b) => (b.z > a.z ? b : a));
    const level = Math.hypot(f.x, f.y) < LEVEL;
    let [x, y] = [s.x, s.y];
    for (const w of s.on)
      if (w !== f) {
        x += w.x * 0.01;
        y += w.y * 0.01;
      }
    let area = 1;
    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
    ]) {
      let l = 0;
      for (const k of [1, -1]) {
        const far = level ? walk(f.t, x, y, s.z, { x: dx * k, y: dy * k, z: 0 }, 500).far : 50;
        const h = cast(x, y, s.z + (level ? 0.02 : 0.05), dx * k, dy * k, 0, far);
        l += h.tri < 0 ? far : h.t;
      }
      area *= Math.max(l, 0.05);
    }
    return area;
  };

  /** Where water starts when it leaves a cell by a crossing. */
  const spotOf = (p: Patch, c: number, d: number, way: Crossing): Spot => {
    const { h } = p;
    const [dx, dy] = p.way(d);
    const [x, y] = [p.x[c] - dy * way.by, p.y[c] + dx * way.by];
    // Beside the point of the cell, the floor can be another one.
    const beside = way.by ? floorAt(x, y, p.z[c] + h) : null;
    const f0 = beside && Math.abs(beside.at![2] - p.z[c]) < h ? beside : p.face[c];
    const z = f0 === beside ? beside.at![2] : p.z[c];
    const push = (f: Face) => ({
      ...(along({ x: dx, y: dy, z: 0 }, f) ?? { x: dx, y: dy, z: 0 }),
      on: [f],
      kind: MOVE.spread,
    });
    // The floor goes on at about the same height.
    if (way.face && way.z > way.over - 0.02 - 0.3 * h)
      return { x: way.x, y: way.y, z: way.z, on: [way.face] };
    if (way.over > z + SAME) {
      // A copy, because the next line that is cast writes over it.
      const wall = {
        ...cast(x - dx * EDGE, y - dy * EDGE, Math.min(z + 2e-3, way.over), dx, dy, 0, h),
      };
      if (wall.tri >= 0) {
        // Over an upstand: it starts on top of it.
        const [wx, wy] = [x + dx * (wall.t + 2e-3), y + dy * (wall.t + 2e-3)];
        const top = meet(wx, wy, way.over + 0.02, 0, 0, -1, 0.04);
        if (top && top.face.z > 0.02) {
          const [tx, ty, tz] = top.face.at!;
          return { x: tx, y: ty, z: tz, on: [top.face], push: push(top.face) };
        }
        // Or on the other side of a thin sheet.
        const up = cast(wx, wy, way.over, 0, 0, 1, DEEPEST);
        const f = face(wall.tri, wall.back ? 1 : -1);
        if (!(up.back && closed[up.tri]))
          return { x: wx, y: wy, z: way.over, on: [f], drop: [dx, dy] };
      }
    }
    return { x, y, z, on: [f0], push: push(f0) };
  };

  return { cross, indoors, rimsOf, reach, patchAt, roomAt, spotOf, blocked, cast };
}
