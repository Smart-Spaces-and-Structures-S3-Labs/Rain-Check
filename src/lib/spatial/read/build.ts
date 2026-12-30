/** Collects triangles, element by element, and turns them into a SpatialModel. */
import type { Bounds, SpatialElement, SpatialModel, Vec3 } from '../types.ts';

/** Coordinates beyond this distance from zero lose precision in float32, so the model gets its own origin. */
const FAR = 2000;

/** A typed array that grows. */
class Grow<T extends Float64Array | Uint32Array | Uint8Array> {
  data: T;
  length = 0;
  private readonly make: (n: number) => T;
  constructor(make: (n: number) => T, start = 4096) {
    this.make = make;
    this.data = make(start);
  }
  /** Makes room for `n` more and returns where they start. */
  add(n: number): number {
    const at = this.length;
    const need = at + n;
    if (need > this.data.length) {
      const next = this.make(Math.max(need, Math.ceil(this.data.length * 1.7)));
      next.set(this.data as never);
      this.data = next;
    }
    this.length = need;
    return at;
  }
}

export const emptyBounds = (): Bounds => ({
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
});

export const originFor = (b: Bounds): Vec3 =>
  [0, 1, 2].map((i) => {
    const mid = (b.min[i] + b.max[i]) / 2;
    return Number.isFinite(mid) && Math.max(Math.abs(b.min[i]), Math.abs(b.max[i])) > FAR
      ? Math.round(mid / 10) * 10
      : 0;
  }) as Vec3;

export class ModelBuilder {
  private readonly pos = new Grow((n) => new Float64Array(n));
  private readonly idx = new Grow((n) => new Uint32Array(n));
  private readonly owner = new Grow((n) => new Uint32Array(n));
  private readonly color = new Grow((n) => new Uint8Array(n));
  readonly bounds = emptyBounds();

  get triangles() {
    return this.owner.length;
  }

  /**
   * Adds a mesh in the file's own coordinates (metres, Z up).
   * `points` is xyz per vertex and `tris` three vertex numbers per triangle.
   */
  add(
    element: number,
    points: ArrayLike<number>,
    tris: ArrayLike<number>,
    rgba: ArrayLike<number>,
  ) {
    const base = this.pos.add(points.length);
    const { min, max } = this.bounds;
    for (let i = 0; i < points.length; i++) {
      const v = points[i];
      this.pos.data[base + i] = v;
      const axis = i % 3;
      if (v < min[axis]) min[axis] = v;
      if (v > max[axis]) max[axis] = v;
    }
    const at = this.idx.add(tris.length);
    for (let i = 0; i < tris.length; i++) this.idx.data[at + i] = tris[i] + base / 3;
    const n = tris.length / 3;
    const t = this.owner.add(n);
    const c = this.color.add(n * 4);
    for (let i = 0; i < n; i++) {
      this.owner.data[t + i] = element;
      for (let k = 0; k < 4; k++) this.color.data[c + i * 4 + k] = rgba[k];
    }
  }

  finish(
    rest: Pick<SpatialModel, 'name' | 'format' | 'schema' | 'elements'> &
      Partial<Pick<SpatialModel, 'storeys' | 'spaces' | 'warnings'>>,
  ): SpatialModel {
    const origin = originFor(this.bounds);
    const positions = new Float32Array(this.pos.length);
    for (let i = 0; i < positions.length; i++) positions[i] = this.pos.data[i] - origin[i % 3];
    const shift = (v: Vec3): Vec3 => [v[0] - origin[0], v[1] - origin[1], v[2] - origin[2]];
    return {
      kind: 'model',
      storeys: [],
      spaces: [],
      warnings: [],
      ...rest,
      origin,
      bounds: { min: shift(this.bounds.min), max: shift(this.bounds.max) },
      positions,
      indices: this.idx.data.slice(0, this.idx.length),
      triElement: this.owner.data.slice(0, this.owner.length),
      triColor: this.color.data.slice(0, this.color.length),
    };
  }
}

/** An element of a file that has no building data: a mesh, a group. */
export const plainElement = (index: number, name: string): SpatialElement => ({
  expressId: index,
  guid: '',
  ifcClass: 'Mesh',
  name,
  typeName: '',
  predefinedType: '',
  tag: '',
  path: [],
  storey: -1,
  terrain: false,
  firstTriangle: 0,
  triangleCount: 0,
  facts: {},
});
