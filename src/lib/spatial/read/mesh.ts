/** Reads meshes without building data: OBJ, STL and GLB. Each object or group becomes one element. */
import {
  SpatialError,
  UNITS,
  type Bounds,
  type OpenOptions,
  type SpatialElement,
  type SpatialModel,
  type Unit,
  type Up,
} from '../types.ts';
import { ModelBuilder, plainElement } from './build.ts';

const GREY = [200, 200, 196, 255];

export const meshElement = (
  index: number,
  name: string,
  firstTriangle: number,
  triangleCount: number,
): SpatialElement => ({ ...plainElement(index, name), firstTriangle, triangleCount });

/** What the visitor said about a file that doesn't state its unit or which way is up. */
export type Said = Pick<OpenOptions, 'unit' | 'up'>;

/**
 * Turns the points of an OBJ, STL or PLY file into metres with Z up, in place. Without a unit from the visitor it is
 * guessed from the size: nothing is built several kilometres long, and hardly anything 150 metres high.
 */
export function toMetres(points: number[], said: Said): { unit: Unit; up: Up } {
  const up = said.up ?? 'z';
  if (up === 'y')
    for (let i = 0; i < points.length; i += 3) {
      const y = points[i + 1];
      points[i + 1] = -points[i + 2];
      points[i + 2] = y;
    }
  const unit = said.unit ?? guess(points);
  const scale = UNITS[unit];
  if (scale !== 1) for (let i = 0; i < points.length; i++) points[i] *= scale;
  return { unit, up };
}

function guess(points: readonly number[]): Unit {
  const size = [0, 1, 2].map((k) => {
    let low = Infinity;
    let high = -Infinity;
    for (let i = k; i < points.length; i += 3) {
      low = Math.min(low, points[i]);
      high = Math.max(high, points[i]);
    }
    return high - low;
  });
  if (Math.max(...size) > 5000) return 'mm';
  return Math.max(size[0], size[1]) > 300 && size[2] > 150 ? 'cm' : 'm';
}

const NAMES: Record<Unit, string> = {
  m: 'metres',
  cm: 'centimetres',
  mm: 'millimetres',
  in: 'inches',
  ft: 'feet',
};

/** Says how a file without a unit was read, and how large that makes it. */
export function readAs(read: { unit: Unit; up: Up }, { min, max }: Bounds): string {
  const size = max.map((v, k) => (v - min[k]).toFixed(1)).join(' × ');
  return `The file doesn’t say its unit or which way is up. Read in ${NAMES[read.unit]} with ${read.up.toUpperCase()} up, it measures ${size} m, height last.`;
}

export const noted = (m: SpatialModel, read: { unit: Unit; up: Up }): SpatialModel => ({
  ...m,
  read,
  warnings: [readAs(read, m.bounds)],
});

export function readObj(bytes: Uint8Array, name: string, said: Said = {}): SpatialModel {
  const points: number[] = [];
  const parts: { name: string; tris: number[] }[] = [];
  let part: (typeof parts)[number] | undefined;
  for (const line of new TextDecoder().decode(bytes).split('\n')) {
    const w = line.trim().split(/\s+/);
    if (w[0] === 'v') points.push(Number(w[1]), Number(w[2]), Number(w[3]));
    else if (w[0] === 'o' || w[0] === 'g') {
      part = { name: w.slice(1).join(' ') || name, tris: [] };
      parts.push(part);
    } else if (w[0] === 'f') {
      if (!part) parts.push((part = { name, tris: [] }));
      const v = w.slice(1).map((x) => {
        const n = parseInt(x, 10);
        return n < 0 ? points.length / 3 + n : n - 1;
      });
      for (let k = 2; k < v.length; k++) part.tris.push(v[0], v[k - 1], v[k]);
    }
  }
  const full = parts.filter((p) => p.tris.length);
  if (!full.length) throw new SpatialError('This OBJ file has no surfaces in it.');
  const read = toMetres(points, said);
  const builder = new ModelBuilder();
  const elements = full.map((p, i) => {
    // Only the vertices that this part uses.
    const map = new Map<number, number>();
    const own: number[] = [];
    const tris = p.tris.map((v) => {
      let k = map.get(v);
      if (k === undefined) {
        map.set(v, (k = map.size));
        own.push(points[v * 3], points[v * 3 + 1], points[v * 3 + 2]);
      }
      return k;
    });
    const first = builder.triangles;
    builder.add(i, own, tris, GREY);
    return meshElement(i, p.name, first, tris.length / 3);
  });
  return noted(builder.finish({ name, format: 'obj', schema: '', elements }), read);
}

export function readStl(bytes: Uint8Array, name: string, said: Said = {}): SpatialModel {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.length >= 84 ? view.getUint32(80, true) : 0;
  const points: number[] = [];
  if (n && bytes.length === 84 + n * 50) {
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 9; k++) points.push(view.getFloat32(84 + i * 50 + 12 + k * 4, true));
  } else {
    const text = new TextDecoder().decode(bytes);
    for (const m of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g))
      points.push(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  if (points.length < 9 || points.some((v) => !Number.isFinite(v)))
    throw new SpatialError('This file could not be read as STL.');
  const read = toMetres(points, said);
  const builder = new ModelBuilder();
  const corners = Uint32Array.from({ length: points.length / 3 }, (_, i) => i);
  builder.add(0, points, corners, GREY);
  const elements = [meshElement(0, name, 0, corners.length / 3)];
  return noted(builder.finish({ name, format: 'stl', schema: '', elements }), read);
}

interface Gltf {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: {
    name?: string;
    mesh?: number;
    children?: number[];
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }[];
  meshes?: {
    name?: string;
    primitives: {
      attributes: Record<string, number>;
      indices?: number;
      material?: number;
      mode?: number;
    }[];
  }[];
  materials?: { pbrMetallicRoughness?: { baseColorFactor?: number[] } }[];
  accessors?: {
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    normalized?: boolean;
    count: number;
    type: string;
  }[];
  bufferViews?: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  extensionsRequired?: string[];
}

/** glTF is in metres with Y up, by its specification. */
export function readGlb(bytes: Uint8Array, name: string): SpatialModel {
  const bad = () => new SpatialError('This file could not be read as GLB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67) throw bad();
  const jsonLength = view.getUint32(12, true);
  let g: Gltf;
  try {
    g = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as Gltf;
  } catch {
    throw bad();
  }
  if (g.extensionsRequired?.some((x) => /draco|meshopt/i.test(x)))
    throw new SpatialError('This GLB file is compressed. Export it without Draco or Meshopt.');
  const bin = 20 + jsonLength + 8;

  const read = (index: number): Float64Array => {
    const a = g.accessors?.[index];
    const bv = a?.bufferView === undefined ? undefined : g.bufferViews?.[a.bufferView];
    if (!a || !bv) throw bad();
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type] ?? 1;
    const size = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[a.componentType];
    if (!size) throw bad();
    const stride = bv.byteStride ?? width * size;
    const start = bin + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const out = new Float64Array(a.count * width);
    for (let i = 0; i < a.count; i++)
      for (let k = 0; k < width; k++) {
        const at = start + i * stride + k * size;
        out[i * width + k] =
          a.componentType === 5126
            ? view.getFloat32(at, true)
            : a.componentType === 5125
              ? view.getUint32(at, true)
              : a.componentType === 5123
                ? view.getUint16(at, true) / (a.normalized ? 65535 : 1)
                : a.componentType === 5122
                  ? view.getInt16(at, true) / (a.normalized ? 32767 : 1)
                  : a.componentType === 5121
                    ? view.getUint8(at) / (a.normalized ? 255 : 1)
                    : view.getInt8(at) / (a.normalized ? 127 : 1);
      }
    return out;
  };

  const builder = new ModelBuilder();
  const elements: SpatialElement[] = [];
  const visit = (index: number, parent: number[]) => {
    const n = g.nodes?.[index];
    if (!n) return;
    const m = multiply(parent, n.matrix ?? compose(n.translation, n.rotation, n.scale));
    const mesh = n.mesh === undefined ? undefined : g.meshes?.[n.mesh];
    if (mesh) {
      const first = builder.triangles;
      const element = elements.length;
      for (const p of mesh.primitives) {
        if ((p.mode ?? 4) !== 4 || p.attributes.POSITION === undefined) continue;
        const v = read(p.attributes.POSITION);
        const points = new Float64Array(v.length);
        for (let i = 0; i < v.length; i += 3) {
          const [x, y, z] = [v[i], v[i + 1], v[i + 2]];
          points[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
          points[i + 1] = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
          points[i + 2] = m[1] * x + m[5] * y + m[9] * z + m[13];
        }
        const tris =
          p.indices === undefined
            ? Uint32Array.from({ length: v.length / 3 }, (_, i) => i)
            : read(p.indices);
        const c = g.materials?.[p.material ?? -1]?.pbrMetallicRoughness?.baseColorFactor;
        builder.add(element, points, tris, c ? c.map((x) => Math.round(x * 255)) : GREY);
      }
      if (builder.triangles > first)
        elements.push(
          meshElement(element, n.name || mesh.name || name, first, builder.triangles - first),
        );
    }
    for (const c of n.children ?? []) visit(c, m);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const n of g.scenes?.[g.scene ?? 0]?.nodes ?? []) visit(n, identity);
  if (!elements.length) throw new SpatialError('This GLB file has no surfaces in it.');
  return builder.finish({ name, format: 'glb', schema: '', elements });
}

/** Column-major 4 × 4, as glTF writes them. */
function multiply(a: number[], b: number[]) {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

function compose(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0],
    2 * (x * y + z * w) * s[0],
    2 * (x * z - y * w) * s[0],
    0,
    2 * (x * y - z * w) * s[1],
    (1 - 2 * (x * x + z * z)) * s[1],
    2 * (y * z + x * w) * s[1],
    0,
    2 * (x * z + y * w) * s[2],
    2 * (y * z - x * w) * s[2],
    (1 - 2 * (x * x + y * y)) * s[2],
    0,
    t[0],
    t[1],
    t[2],
    1,
  ];
}
