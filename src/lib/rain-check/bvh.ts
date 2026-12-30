/**
 * A bounding-volume tree over triangles, in typed arrays, so that it can be copied to a worker as it is.
 * Built with binned surface-area splits; rays are tested from both sides of a triangle.
 */
export interface Bvh {
  /** Six numbers per node: min x, y, z, max x, y, z. */
  bounds: Float32Array;
  /** Two per node. Leaf: first triangle, count. Inner node: right child, 0 (the left child is the next node). */
  nodes: Uint32Array;
  /** Nine per triangle, in leaf order: corner, edge 1, edge 2. */
  tris: Float32Array;
  /** Which input triangle each one is. */
  order: Uint32Array;
}

const LEAF = 4;
const BINS = 12;
const DEEP = 60;

export function buildBvh(corners: Float32Array): Bvh {
  const n = corners.length / 9;
  const order = new Uint32Array(n);
  const mid = new Float32Array(n * 3);
  const box = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    order[i] = i;
    for (let a = 0; a < 3; a++) {
      const p = corners[i * 9 + a];
      const q = corners[i * 9 + 3 + a];
      const r = corners[i * 9 + 6 + a];
      const lo = Math.min(p, q, r);
      const hi = Math.max(p, q, r);
      box[i * 6 + a] = lo;
      box[i * 6 + 3 + a] = hi;
      mid[i * 3 + a] = (lo + hi) / 2;
    }
  }
  const cap = Math.max(1, 2 * n);
  const bounds = new Float32Array(cap * 6);
  const nodes = new Uint32Array(cap * 2);
  let used = 0;

  const binBox = new Float32Array(BINS * 6);
  const binCount = new Uint32Array(BINS);
  const rightArea = new Float32Array(BINS);
  const area = (b: Float32Array, o: number) => {
    const x = b[o + 3] - b[o];
    const y = b[o + 4] - b[o + 1];
    const z = b[o + 5] - b[o + 2];
    return x < 0 ? 0 : x * y + y * z + z * x;
  };
  const clear = (b: Float32Array, o: number) => {
    b[o] = b[o + 1] = b[o + 2] = Infinity;
    b[o + 3] = b[o + 4] = b[o + 5] = -Infinity;
  };
  const grow = (b: Float32Array, o: number, c: Float32Array, p: number) => {
    for (let a = 0; a < 3; a++) {
      if (c[p + a] < b[o + a]) b[o + a] = c[p + a];
      if (c[p + 3 + a] > b[o + 3 + a]) b[o + 3 + a] = c[p + 3 + a];
    }
  };
  const acc = new Float32Array(6);

  /** Splits [from, to) and returns the node's index. Past DEEP levels it halves, so the ray's stack can't overflow. */
  const build = (from: number, to: number, depth: number): number => {
    const me = used++;
    clear(bounds, me * 6);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = from; i < to; i++) {
      const t = order[i];
      grow(bounds, me * 6, box, t * 6);
      for (let a = 0; a < 3; a++) {
        const m = mid[t * 3 + a];
        if (m < lo[a]) lo[a] = m;
        if (m > hi[a]) hi[a] = m;
      }
    }
    const count = to - from;
    if (count <= LEAF) {
      nodes[me * 2] = from;
      nodes[me * 2 + 1] = count;
      return me;
    }
    let bestAxis = -1;
    let bestBin = 0;
    let best = Infinity;
    for (let a = 0; a < 3 && depth < DEEP; a++) {
      const w = hi[a] - lo[a];
      if (w < 1e-7) continue;
      binCount.fill(0);
      for (let b = 0; b < BINS; b++) clear(binBox, b * 6);
      const s = BINS / w;
      for (let i = from; i < to; i++) {
        const t = order[i];
        const b = Math.min(BINS - 1, ((mid[t * 3 + a] - lo[a]) * s) | 0);
        binCount[b]++;
        grow(binBox, b * 6, box, t * 6);
      }
      clear(acc, 0);
      for (let b = BINS - 1; b > 0; b--) {
        grow(acc, 0, binBox, b * 6);
        rightArea[b] = area(acc, 0);
      }
      clear(acc, 0);
      let left = 0;
      for (let b = 0; b < BINS - 1; b++) {
        grow(acc, 0, binBox, b * 6);
        left += binCount[b];
        if (!left || left === count) continue;
        const cost = area(acc, 0) * left + rightArea[b + 1] * (count - left);
        if (cost < best) {
          best = cost;
          bestAxis = a;
          bestBin = b;
        }
      }
    }
    let at = from;
    if (bestAxis >= 0) {
      const s = BINS / (hi[bestAxis] - lo[bestAxis]);
      let end = to - 1;
      while (at <= end) {
        const t = order[at];
        const b = Math.min(BINS - 1, ((mid[t * 3 + bestAxis] - lo[bestAxis]) * s) | 0);
        if (b <= bestBin) at++;
        else {
          order[at] = order[end];
          order[end--] = t;
        }
      }
    }
    // Many triangles on one spot: halve the list, which keeps the tree shallow.
    if (at === from || at === to) at = (from + to) >> 1;
    build(from, at, depth + 1);
    const right = build(at, to, depth + 1);
    nodes[me * 2] = right;
    nodes[me * 2 + 1] = 0;
    return me;
  };
  if (n) build(0, n, 0);
  else clear(bounds, 0);

  const tris = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const s = order[i] * 9;
    for (let a = 0; a < 3; a++) {
      tris[i * 9 + a] = corners[s + a];
      tris[i * 9 + 3 + a] = corners[s + 3 + a] - corners[s + a];
      tris[i * 9 + 6 + a] = corners[s + 6 + a] - corners[s + a];
    }
  }
  return { bounds: bounds.slice(0, used * 6), nodes: nodes.slice(0, used * 2), tris, order };
}

export interface Hit {
  /** Distance, or the limit given when nothing was hit. */
  t: number;
  /** Input triangle, or -1. */
  tri: number;
  /** True when the ray came through the triangle's back, so it was leaving a solid. */
  back: boolean;
}

/** Faces closer together than this along a ray lie on top of each other. The one that faces the ray counts. */
const TIE = 1e-6;

/** Returns a function that finds the first triangle along a ray. It reuses `hit`, so read it before the next call. */
export function caster({ bounds, nodes, tris, order }: Bvh) {
  const stack = new Uint32Array(96);
  const near = new Float64Array(96);
  const hit: Hit = { t: 0, tri: -1, back: false };
  const empty = order.length === 0;

  const enter = (
    node: number,
    ox: number,
    oy: number,
    oz: number,
    ix: number,
    iy: number,
    iz: number,
    limit: number,
  ) => {
    const o = node * 6;
    let a = (bounds[o] - ox) * ix;
    let b = (bounds[o + 3] - ox) * ix;
    let lo = a < b ? a : b;
    let hi = a < b ? b : a;
    a = (bounds[o + 1] - oy) * iy;
    b = (bounds[o + 4] - oy) * iy;
    if (a > b) {
      const s = a;
      a = b;
      b = s;
    }
    if (a > lo) lo = a;
    if (b < hi) hi = b;
    a = (bounds[o + 2] - oz) * iz;
    b = (bounds[o + 5] - oz) * iz;
    if (a > b) {
      const s = a;
      a = b;
      b = s;
    }
    if (a > lo) lo = a;
    if (b < hi) hi = b;
    if (lo < 0) lo = 0;
    return lo <= hi * 1.0000004 && lo < limit ? lo : Infinity;
  };

  return (
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    limit: number,
  ): Hit => {
    hit.t = limit;
    hit.tri = -1;
    hit.back = false;
    if (empty) return hit;
    // A zero component would make 0 * Infinity; a tiny one is as good.
    const ix = 1 / (Math.abs(dx) < 1e-12 ? 1e-12 : dx);
    const iy = 1 / (Math.abs(dy) < 1e-12 ? 1e-12 : dy);
    const iz = 1 / (Math.abs(dz) < 1e-12 ? 1e-12 : dz);
    let top = 0;
    let node = 0;
    if (enter(0, ox, oy, oz, ix, iy, iz, limit) === Infinity) return hit;
    for (;;) {
      const count = nodes[node * 2 + 1];
      if (count) {
        const first = nodes[node * 2];
        for (let i = first; i < first + count; i++) {
          const o = i * 9;
          const e1x = tris[o + 3];
          const e1y = tris[o + 4];
          const e1z = tris[o + 5];
          const e2x = tris[o + 6];
          const e2y = tris[o + 7];
          const e2z = tris[o + 8];
          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -1e-14 && det < 1e-14) continue;
          const inv = 1 / det;
          const sx = ox - tris[o];
          const sy = oy - tris[o + 1];
          const sz = oz - tris[o + 2];
          const u = (sx * px + sy * py + sz * pz) * inv;
          if (u < -1e-6 || u > 1.000001) continue;
          const qx = sy * e1z - sz * e1y;
          const qy = sz * e1x - sx * e1z;
          const qz = sx * e1y - sy * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * inv;
          if (v < -1e-6 || u + v > 1.000001) continue;
          const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (t > 0 && (hit.back && det > 0 ? t < hit.t + TIE : t < hit.t - (det < 0 ? TIE : 0))) {
            hit.t = t;
            hit.tri = order[i];
            hit.back = det < 0;
          }
        }
      } else {
        const l = node + 1;
        const r = nodes[node * 2];
        const far = hit.back ? hit.t + TIE : hit.t;
        const tl = enter(l, ox, oy, oz, ix, iy, iz, far);
        const tr = enter(r, ox, oy, oz, ix, iy, iz, far);
        if (tl < tr) {
          if (tr !== Infinity) {
            near[top] = tr;
            stack[top++] = r;
          }
          node = l;
          continue;
        }
        if (tr !== Infinity) {
          if (tl !== Infinity) {
            near[top] = tl;
            stack[top++] = l;
          }
          node = r;
          continue;
        }
      }
      while (top && near[top - 1] >= hit.t + (hit.back ? TIE : 0)) top--;
      if (!top) return hit;
      node = stack[--top];
    }
  };
}

/**
 * Returns a function that calls `found` for every triangle along a ray, in no particular order. Slower than `caster`, so
 * it is only for questions the first hit can't answer, such as how often a line crosses one element.
 */
export function gatherer({ bounds, nodes, tris, order }: Bvh) {
  const stack = new Uint32Array(96);
  const empty = order.length === 0;
  return (
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    limit: number,
    found: (tri: number, t: number, back: boolean) => void,
  ) => {
    if (empty) return;
    const o = [ox, oy, oz];
    const inv = [dx, dy, dz].map((d) => 1 / (Math.abs(d) < 1e-12 ? 1e-12 : d));
    let top = 0;
    stack[top++] = 0;
    while (top) {
      const node = stack[--top];
      let lo = 0;
      let hi = limit;
      for (let a = 0; a < 3; a++) {
        const p = (bounds[node * 6 + a] - o[a]) * inv[a];
        const q = (bounds[node * 6 + 3 + a] - o[a]) * inv[a];
        lo = Math.max(lo, Math.min(p, q));
        hi = Math.min(hi, Math.max(p, q));
      }
      if (lo > hi * 1.0000004 + 1e-9) continue;
      const count = nodes[node * 2 + 1];
      if (!count) {
        stack[top++] = nodes[node * 2];
        stack[top++] = node + 1;
        continue;
      }
      const first = nodes[node * 2];
      for (let i = first; i < first + count; i++) {
        const k = i * 9;
        const [e1x, e1y, e1z, e2x, e2y, e2z] = tris.subarray(k + 3, k + 9);
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-14) continue;
        const sx = ox - tris[k];
        const sy = oy - tris[k + 1];
        const sz = oz - tris[k + 2];
        const u = (sx * px + sy * py + sz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) / det;
        if (t > 0 && t < limit) found(order[i], t, det < 0);
      }
    }
  };
}
