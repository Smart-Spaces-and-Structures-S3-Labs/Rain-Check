/** Thins points to one per grid cell as they are read, so a scan never has to fit in memory whole. */
import type { SpatialScan, Vec3 } from '../types.ts';

/** More cells than this and the grid doubles its size: a browser can still draw and search this many. */
const MAX_POINTS = 6_000_000;

export class Thinner {
  spacing: number;
  read = 0;
  private origin: Vec3 | null = null;
  private count = 0;
  private xyz = new Float32Array(3 * 65536);
  private rgb = new Uint8Array(3 * 65536);
  private cls = new Uint8Array(65536);
  private slots = new Int32Array(1 << 18).fill(-1);
  private hasColor = false;
  private hasClass = false;

  constructor(spacing: number) {
    this.spacing = spacing;
  }

  /** One point in the file's own coordinates (metres, Z up). Colour is 0–255; -1 when the file has none. */
  add(x: number, y: number, z: number, r: number, g: number, b: number, cls: number) {
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) return;
    this.read++;
    // The first point sets the origin when the scan is in map coordinates.
    this.origin ??= [x, y, z].map((v) =>
      Math.abs(v) > 1000 ? Math.round(v / 10) * 10 : 0,
    ) as Vec3;
    const o = this.origin;
    if (this.put(x - o[0], y - o[1], z - o[2], r, g, b, cls) && this.count > MAX_POINTS)
      this.coarsen();
  }

  private hash(ix: number, iy: number, iz: number) {
    let h = Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791);
    h ^= h >>> 15;
    return h & (this.slots.length - 1);
  }

  /** Stores the point if its cell is empty. */
  private put(x: number, y: number, z: number, r: number, g: number, b: number, cls: number) {
    const s = this.spacing;
    const [ix, iy, iz] = [Math.floor(x / s), Math.floor(y / s), Math.floor(z / s)];
    let h = this.hash(ix, iy, iz);
    for (let k = this.slots[h]; k >= 0; k = this.slots[(h = (h + 1) & (this.slots.length - 1))]) {
      const q = this.xyz;
      if (
        Math.floor(q[k * 3] / s) === ix &&
        Math.floor(q[k * 3 + 1] / s) === iy &&
        Math.floor(q[k * 3 + 2] / s) === iz
      )
        return false;
    }
    const n = this.count++;
    if (n * 3 + 3 > this.xyz.length) this.grow();
    this.xyz.set([x, y, z], n * 3);
    if (r >= 0) {
      this.hasColor = true;
      this.rgb.set([r, g, b], n * 3);
    }
    if (cls > 1) this.hasClass = true;
    this.cls[n] = cls;
    this.slots[h] = n;
    if (this.count * 2 > this.slots.length) this.rehash(this.slots.length * 2);
    return true;
  }

  private grow() {
    const wider = <T extends Float32Array | Uint8Array>(a: T, b: T) => (b.set(a as never), b);
    this.xyz = wider(this.xyz, new Float32Array(this.xyz.length * 2));
    this.rgb = wider(this.rgb, new Uint8Array(this.rgb.length * 2));
    this.cls = wider(this.cls, new Uint8Array(this.cls.length * 2));
  }

  private rehash(size: number) {
    this.slots = new Int32Array(size).fill(-1);
    const s = this.spacing;
    for (let k = 0; k < this.count; k++) {
      let h = this.hash(
        Math.floor(this.xyz[k * 3] / s),
        Math.floor(this.xyz[k * 3 + 1] / s),
        Math.floor(this.xyz[k * 3 + 2] / s),
      );
      while (this.slots[h] >= 0) h = (h + 1) & (size - 1);
      this.slots[h] = k;
    }
  }

  private coarsen() {
    const { xyz, rgb, cls, count } = this;
    this.spacing *= 2;
    this.count = 0;
    this.xyz = new Float32Array(xyz.length);
    this.rgb = new Uint8Array(rgb.length);
    this.cls = new Uint8Array(cls.length);
    this.slots.fill(-1);
    for (let k = 0; k < count; k++) {
      const c = this.hasColor;
      this.put(
        xyz[k * 3],
        xyz[k * 3 + 1],
        xyz[k * 3 + 2],
        c ? rgb[k * 3] : -1,
        rgb[k * 3 + 1],
        rgb[k * 3 + 2],
        cls[k],
      );
    }
  }

  finish(name: string, format: SpatialScan['format'], warnings: string[] = []): SpatialScan {
    const positions = this.xyz.slice(0, this.count * 3);
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      const a = i % 3;
      if (positions[i] < min[a]) min[a] = positions[i];
      if (positions[i] > max[a]) max[a] = positions[i];
    }
    return {
      kind: 'scan',
      name,
      format,
      origin: this.origin ?? [0, 0, 0],
      bounds: { min, max },
      positions,
      colors: this.hasColor ? this.rgb.slice(0, this.count * 3) : null,
      classes: this.hasClass ? this.cls.slice(0, this.count) : null,
      sourceCount: this.read,
      spacing: this.spacing,
      warnings,
    };
  }
}
