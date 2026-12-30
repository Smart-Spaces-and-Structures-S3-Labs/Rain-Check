/**
 * Gets a model ready for water: which triangles share an edge, and which side of every face is outside.
 *
 * Files often have faces that point the wrong way. That gives believable but wrong amounts of water, so the winding in the
 * file is not trusted: neighbours are made to agree first, and then each closed surface is turned outwards.
 */
import { buildBvh, gatherer } from './bvh.ts';
import type { MeshInput, PartInfo, Vec } from './types.ts';

export interface World {
  count: number;
  /** Nine numbers per triangle, wound so that solids face outwards. */
  corners: Float32Array;
  /** Three per triangle: a number for each corner, the same where corners of one part lie on one spot. */
  corner: Uint32Array;
  /** Unit normals, three numbers per triangle. */
  normal: Float32Array;
  /** Three per triangle: the triangle across the edge from corner k to k + 1, or -1 when there isn't exactly one. */
  link: Int32Array;
  part: Uint32Array;
  /** 1 for triangles whose outer side is known. The others are sheets without thickness: both sides can get wet. */
  closed: Uint8Array;
  parts: PartInfo[];
  /** Which triangle of the input each one is. */
  source: Uint32Array;
  min: Vec;
  max: Vec;
}

/** Triangles smaller than this are dropped, square metres. */
const SPECK = 1e-9;
/** Corners closer than this are the same corner, metres. */
const SAME = 2e-4;
const CELL = 1e-3;

const tableOf = (entries: number) => {
  let size = 16;
  while (size < entries * 1.7) size *= 2;
  return new Int32Array(size).fill(-1);
};

const mix = (a: number, b: number, c: number, d: number) => {
  let h =
    Math.imul(a, 73856093) ^
    Math.imul(b, 19349663) ^
    Math.imul(c, 83492791) ^
    Math.imul(d, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return h ^ (h >>> 13);
};

/** One number per corner, the same for corners of one part that lie on one spot. */
function weld(c: Float32Array, part: Uint32Array, n: number): Uint32Array {
  const id = new Uint32Array(n * 3);
  const slot = tableOf(n * 3);
  const mask = slot.length - 1;
  const first = new Uint32Array(n * 3);
  let size = 0;
  const step = [0, 0, 0];
  const base = [0, 0, 0];
  for (let i = 0; i < n * 3; i++) {
    const p = part[(i / 3) | 0];
    const o = i * 3;
    for (let a = 0; a < 3; a++) {
      const f = c[o + a] / CELL;
      base[a] = Math.floor(f);
      // Close to the side of its cell, the same corner may have been rounded into the next one.
      const rest = f - base[a];
      step[a] = rest < SAME / CELL ? -1 : rest > 1 - SAME / CELL ? 1 : 0;
    }
    let found = -1;
    let free = -1;
    for (let k = 0; k < 8 && found < 0; k++) {
      if ((k & 1 && !step[0]) || (k & 2 && !step[1]) || (k & 4 && !step[2])) continue;
      let s =
        mix(
          base[0] + (k & 1 ? step[0] : 0),
          base[1] + (k & 2 ? step[1] : 0),
          base[2] + (k & 4 ? step[2] : 0),
          p,
        ) & mask;
      for (; slot[s] >= 0; s = (s + 1) & mask) {
        const v = first[slot[s]];
        if (
          part[(v / 3) | 0] === p &&
          Math.abs(c[v * 3] - c[o]) < SAME &&
          Math.abs(c[v * 3 + 1] - c[o + 1]) < SAME &&
          Math.abs(c[v * 3 + 2] - c[o + 2]) < SAME
        ) {
          found = slot[s];
          break;
        }
      }
      if (!k) free = s;
    }
    if (found < 0) {
      found = size++;
      first[found] = i;
      slot[free] = found;
    }
    id[i] = found;
  }
  return id;
}

/**
 * Triangles with the same three corners as an earlier one of their part, whichever way they face. Some files hold every
 * face twice, or once per side.
 */
function doubles(id: Uint32Array, n: number): Uint8Array {
  const twice = new Uint8Array(n);
  const slot = tableOf(n);
  const mask = slot.length - 1;
  const three = (t: number) => {
    const [a, b, c] = [id[t * 3], id[t * 3 + 1], id[t * 3 + 2]];
    const [low, high] = [Math.min(a, b, c), Math.max(a, b, c)];
    return [low, a + b + c - low - high, high];
  };
  for (let t = 0; t < n; t++) {
    const [a, b, c] = three(t);
    let s = mix(a, b, c, 0) & mask;
    for (; slot[s] >= 0; s = (s + 1) & mask) {
      const o = three(slot[s]);
      if (o[0] === a && o[1] === b && o[2] === c) break;
    }
    if (slot[s] < 0) slot[s] = t;
    else twice[t] = 1;
  }
  return twice;
}

/** The triangle across each edge, where exactly two triangles share it. */
export function linksOf(id: Uint32Array, n: number): Int32Array {
  const link = new Int32Array(n * 3).fill(-1);
  const slot = tableOf(n * 3);
  const mask = slot.length - 1;
  // Per edge: its first side (three per triangle) and its second, or -2 once there are more.
  const one = new Int32Array(n * 3);
  const two = new Int32Array(n * 3);
  let size = 0;
  for (let t = 0; t < n; t++) {
    const v = [id[t * 3], id[t * 3 + 1], id[t * 3 + 2]];
    if (v[0] === v[1] || v[1] === v[2] || v[2] === v[0]) continue;
    for (let k = 0; k < 3; k++) {
      const a = Math.min(v[k], v[(k + 1) % 3]);
      const b = Math.max(v[k], v[(k + 1) % 3]);
      let s = mix(a, b, 0, 0) & mask;
      for (; slot[s] >= 0; s = (s + 1) & mask) {
        const e = one[slot[s]];
        const x = id[e];
        const y = id[e - (e % 3) + ((e + 1) % 3)];
        if ((x === a && y === b) || (x === b && y === a)) break;
      }
      if (slot[s] < 0) {
        slot[s] = size;
        one[size] = t * 3 + k;
        two[size++] = -1;
      } else {
        const e = slot[s];
        two[e] = two[e] === -1 ? t * 3 + k : -2;
      }
    }
  }
  for (let e = 0; e < size; e++) {
    if (two[e] < 0) continue;
    link[one[e]] = (two[e] / 3) | 0;
    link[two[e]] = (one[e] / 3) | 0;
  }
  return link;
}

export function buildWorld(input: MeshInput): World {
  const { positions: p, indices, triPart, parts } = input;
  const total = triPart.length;
  let n = 0;
  const all = new Float32Array(total * 9);
  const part = new Uint32Array(total);
  const source = new Uint32Array(total);
  /** Cross product of two sides: twice the area, along the normal. */
  const cross = new Float64Array(total * 3);
  for (let t = 0; t < total; t++) {
    const o = n * 9;
    for (let k = 0; k < 3; k++) {
      const i = indices[t * 3 + k] * 3;
      all[o + k * 3] = p[i];
      all[o + k * 3 + 1] = p[i + 1];
      all[o + k * 3 + 2] = p[i + 2];
    }
    const ux = all[o + 3] - all[o];
    const uy = all[o + 4] - all[o + 1];
    const uz = all[o + 5] - all[o + 2];
    const vx = all[o + 6] - all[o];
    const vy = all[o + 7] - all[o + 1];
    const vz = all[o + 8] - all[o + 2];
    const x = uy * vz - uz * vy;
    const y = uz * vx - ux * vz;
    const z = ux * vy - uy * vx;
    if (!(x * x + y * y + z * z > 4 * SPECK * SPECK)) continue;
    cross[n * 3] = x;
    cross[n * 3 + 1] = y;
    cross[n * 3 + 2] = z;
    part[n] = triPart[t];
    source[n++] = t;
  }
  let id = weld(all, part, n);
  const twice = doubles(id, n);
  if (twice.includes(1)) {
    let k = 0;
    for (let t = 0; t < n; t++) {
      if (twice[t]) continue;
      all.copyWithin(k * 9, t * 9, t * 9 + 9);
      cross.copyWithin(k * 3, t * 3, t * 3 + 3);
      id.copyWithin(k * 3, t * 3, t * 3 + 3);
      part[k] = part[t];
      source[k++] = source[t];
    }
    n = k;
    id = id.slice(0, n * 3);
  }
  const corners = all.slice(0, n * 9);
  const link = linksOf(id, n);

  // Sheets of triangles that hang together, with one winding all over.
  const sheet = new Int32Array(n).fill(-1);
  const turn = new Uint8Array(n);
  const stack: number[] = [];
  let sheets = 0;
  for (let seed = 0; seed < n; seed++) {
    if (sheet[seed] >= 0) continue;
    sheet[seed] = sheets;
    stack.push(seed);
    while (stack.length) {
      const t = stack.pop()!;
      for (let k = 0; k < 3; k++) {
        const o = link[t * 3 + k];
        if (o < 0 || sheet[o] >= 0) continue;
        // Two triangles that agree run along their shared edge in opposite directions.
        const from = id[t * 3 + k];
        const to = id[t * 3 + ((k + 1) % 3)];
        let same = false;
        for (let j = 0; j < 3; j++)
          if (id[o * 3 + j] === from && id[o * 3 + ((j + 1) % 3)] === to) same = true;
        sheet[o] = sheets;
        turn[o] = turn[t] ^ (same ? 1 : 0);
        stack.push(o);
      }
    }
    sheets++;
  }

  // The area vectors of a closed surface cancel. Its volume then says which way its faces point.
  const sum = new Float64Array(sheets * 5);
  const big = new Int32Array(sheets).fill(-1);
  const bigArea = new Float64Array(sheets);
  for (let t = 0; t < n; t++) {
    const s = sheet[t] * 5;
    const sign = turn[t] ? -1 : 1;
    const x = cross[t * 3] * sign;
    const y = cross[t * 3 + 1] * sign;
    const z = cross[t * 3 + 2] * sign;
    const l = Math.hypot(x, y, z);
    if (l > bigArea[sheet[t]]) {
      bigArea[sheet[t]] = l;
      big[sheet[t]] = t;
    }
    sum[s] += x;
    sum[s + 1] += y;
    sum[s + 2] += z;
    sum[s + 3] += l;
  }
  for (let t = 0; t < n; t++) {
    // Volume from a point of the sheet itself, which keeps the numbers small.
    const b = big[sheet[t]] * 9;
    const sign = turn[t] ? -1 : 1;
    let v = 0;
    for (let a = 0; a < 3; a++) v += (corners[t * 9 + a] - corners[b + a]) * cross[t * 3 + a];
    sum[sheet[t] * 5 + 4] += v * sign;
  }
  const isClosed = new Uint8Array(sheets);
  const flip = new Uint8Array(sheets);
  const open = new Map<number, number[]>();
  for (let s = 0; s < sheets; s++) {
    const o = s * 5;
    const volume = Math.abs(sum[o + 4]) / 6;
    if (
      Math.hypot(sum[o], sum[o + 1], sum[o + 2]) < 0.002 * sum[o + 3] &&
      volume > 1e-6 * sum[o + 3]
    ) {
      isClosed[s] = 1;
      flip[s] = sum[o + 4] < 0 ? 1 : 0;
    } else {
      const q = part[big[s]];
      if (parts[q].top) {
        isClosed[s] = 1;
        flip[s] = sum[o + 2] < 0 ? 1 : 0;
        continue;
      }
      const list = open.get(q);
      if (list) list.push(s);
      else open.set(q, [s]);
    }
  }
  if (open.size) settle(open, { corners, cross, part, turn, big, isClosed, flip }, n);

  const normal = new Float32Array(n * 3);
  const closed = new Uint8Array(n);
  const min: Vec = [Infinity, Infinity, Infinity];
  const max: Vec = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < n; t++) {
    const s = sheet[t];
    closed[t] = isClosed[s];
    const back = turn[t] ^ flip[s];
    const l = Math.hypot(cross[t * 3], cross[t * 3 + 1], cross[t * 3 + 2]) * (back ? -1 : 1);
    for (let a = 0; a < 3; a++) {
      normal[t * 3 + a] = cross[t * 3 + a] / l;
      if (back) {
        const i = t * 9 + 3 + a;
        const keep = corners[i];
        corners[i] = corners[i + 3];
        corners[i + 3] = keep;
      }
      for (let k = 0; k < 9; k += 3) {
        const v = corners[t * 9 + k + a];
        if (v < min[a]) min[a] = v;
        if (v > max[a]) max[a] = v;
      }
    }
    if (back) {
      const keep = link[t * 3];
      link[t * 3] = link[t * 3 + 2];
      link[t * 3 + 2] = keep;
      const c = id[t * 3 + 1];
      id[t * 3 + 1] = id[t * 3 + 2];
      id[t * 3 + 2] = c;
    }
  }
  return {
    count: n,
    corners,
    corner: id,
    normal,
    link,
    part: part.slice(0, n),
    closed,
    parts,
    source: source.slice(0, n),
    min,
    max,
  };
}

interface Loose {
  corners: Float32Array;
  cross: Float64Array;
  part: Uint32Array;
  turn: Uint8Array;
  big: Int32Array;
  isClosed: Uint8Array;
  flip: Uint8Array;
}

/** More loose sheets than this in one part, and it is a heap of triangles without an inside. */
const HEAP = 5000;

/**
 * Solids whose faces don't share their corners fall apart into sheets. A line from outside crosses a solid an even number
 * of times, so counting crossings on both sides of a sheet still tells inside from outside, or that there is none.
 */
function settle(open: Map<number, number[]>, m: Loose, n: number) {
  const { corners, cross, part, turn, big, isClosed, flip } = m;
  const tris = new Map<number, number[]>();
  for (let t = 0; t < n; t++) {
    if (!open.has(part[t])) continue;
    const list = tris.get(part[t]);
    if (list) list.push(t);
    else tris.set(part[t], [t]);
  }
  for (const [p, sheets] of open) {
    if (sheets.length > HEAP) continue;
    const own = tris.get(p)!;
    if (own.length < 4) continue;
    const c = new Float32Array(own.length * 9);
    own.forEach((t, k) => c.set(corners.subarray(t * 9, t * 9 + 9), k * 9));
    const all = gatherer(buildBvh(c));
    for (const s of sheets) {
      const t = big[s];
      const l = Math.hypot(cross[t * 3], cross[t * 3 + 1], cross[t * 3 + 2]) * (turn[t] ? -1 : 1);
      const q = [0, 1, 2].map(
        (a) => (corners[t * 9 + a] + corners[t * 9 + 3 + a] + corners[t * 9 + 6 + a]) / 3,
      );
      let out = 0;
      let into = 0;
      // Slightly different directions, because a line can slip through an edge.
      for (const [a, b] of [
        [0.031, 0.047],
        [-0.053, 0.029],
        [0.041, -0.037],
      ]) {
        const d = [0, 1, 2].map((k) => cross[t * 3 + k] / l + (k === 0 ? a : k === 1 ? b : a - b));
        const odd = [1, -1].map((side) => {
          let hits = 0;
          all(q[0], q[1], q[2], d[0] * side, d[1] * side, d[2] * side, 1e5, (k) => {
            if (own[k] !== t) hits++;
          });
          return hits & 1;
        });
        if (!odd[0] && odd[1]) out++;
        if (odd[0] && !odd[1]) into++;
      }
      if (out > 1 || into > 1) {
        isClosed[s] = 1;
        flip[s] = into > 1 ? 1 : 0;
      }
    }
  }
}
