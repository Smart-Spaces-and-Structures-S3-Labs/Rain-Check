/** Reads PLY, text or binary. With faces it is a mesh, without them a scan. */
import {
  SpatialError,
  UNITS,
  type Progress,
  type SpatialModel,
  type SpatialScan,
} from '../types.ts';
import { ModelBuilder } from './build.ts';
import { meshElement, noted, readAs, toMetres, type Said } from './mesh.ts';
import { Thinner } from './thin.ts';

const SIZE: Record<string, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8,
}; // prettier-ignore

interface Property {
  name: string;
  type: string;
  /** Type of the length, for a list. */
  list?: string;
}
interface Group {
  name: string;
  count: number;
  properties: Property[];
}

export function readPly(
  bytes: Uint8Array,
  name: string,
  spacing: number,
  onProgress: (p: Progress) => void = () => {},
  said: Said = {},
): SpatialModel | SpatialScan {
  const bad = () => new SpatialError('This file could not be read as PLY.');
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 65536));
  const end = /end_header\r?\n/.exec(head);
  if (!head.startsWith('ply') || !end) throw bad();
  const groups: Group[] = [];
  let format = 'ascii';
  for (const l of head.slice(0, end.index).split(/\r?\n/)) {
    const w = l.trim().split(/\s+/);
    if (w[0] === 'format') format = w[1];
    if (w[0] === 'element') groups.push({ name: w[1], count: Number(w[2]), properties: [] });
    if (w[0] === 'property')
      groups
        .at(-1)
        ?.properties.push(
          w[1] === 'list' ? { list: w[2], type: w[3], name: w[4] } : { type: w[1], name: w[2] },
        );
  }
  if (!groups.every((g) => Number.isSafeInteger(g.count) && g.count >= 0)) throw bad();
  const vertices = groups.find((g) => g.name === 'vertex');
  if (!vertices || !['x', 'y', 'z'].every((k) => vertices.properties.some((p) => p.name === k)))
    throw bad();
  const faces = groups.find((g) => g.name === 'face');
  const isMesh = Boolean(faces?.count);

  const next = reader(bytes, end.index + end[0].length, format, bad);
  const thin = new Thinner(spacing);
  const points: number[] = [];
  // A scan is thinned while it is read, so its unit can't be guessed from its size first.
  const read = { unit: said.unit ?? 'm', up: said.up ?? 'z' } as const;
  const scale = UNITS[read.unit];
  const tris: number[] = [];
  const at = (g: Group, ...names: string[]) =>
    g.properties.findIndex((p) => names.includes(p.name));
  for (const g of groups) {
    // Nothing is stored for these, so a huge count would never run into the end of the file.
    if (!g.properties.length) continue;
    const isVertex = g === vertices;
    const isFace = g === faces;
    const [x, y, z] = [at(g, 'x'), at(g, 'y'), at(g, 'z')];
    const [r, gr, b] = [
      at(g, 'red', 'r', 'diffuse_red'),
      at(g, 'green', 'g', 'diffuse_green'),
      at(g, 'blue', 'b', 'diffuse_blue'),
    ];
    const cls = at(g, 'classification', 'scalar_Classification', 'label', 'class');
    const corners = at(g, 'vertex_indices', 'vertex_index');
    const unit = r >= 0 && /float|double/.test(g.properties[r].type) ? 255 : 1;
    const row = new Float64Array(g.properties.length);
    for (let i = 0; i < g.count; i++) {
      if (isVertex && i % 500_000 === 0)
        onProgress({ stage: 'Reading the file', ratio: i / g.count });
      let list: number[] | null = null;
      for (let k = 0; k < g.properties.length; k++) {
        const p = g.properties[k];
        if (!p.list) {
          row[k] = next(p.type);
          continue;
        }
        const n = next(p.list);
        const items = Array.from({ length: n }, () => next(p.type));
        if (isFace && k === corners) list = items;
      }
      if (isVertex) {
        if (isMesh) points.push(row[x], row[y], row[z]);
        else
          thin.add(
            row[x] * scale,
            (read.up === 'y' ? -row[z] : row[y]) * scale,
            (read.up === 'y' ? row[y] : row[z]) * scale,
            r < 0 ? -1 : row[r] * unit,
            row[gr] * unit,
            row[b] * unit,
            cls < 0 ? 0 : row[cls],
          );
      }
      if (list) for (let k = 2; k < list.length; k++) tris.push(list[0], list[k - 1], list[k]);
    }
  }
  if (!isMesh) {
    if (!thin.read) throw new SpatialError('This scan has no points in it.');
    const scan = thin.finish(name, 'ply');
    return { ...scan, read, warnings: [...scan.warnings, readAs(read, scan.bounds)] };
  }
  const as = toMetres(points, said);
  const builder = new ModelBuilder();
  builder.add(0, points, tris, [200, 200, 196, 255]);
  const elements = [meshElement(0, name, 0, tris.length / 3)];
  return noted(builder.finish({ name, format: 'ply', schema: '', elements }), as);
}

/** Reads one value after another. */
function reader(bytes: Uint8Array, start: number, format: string, bad: () => Error) {
  let at = start;
  if (format === 'ascii') {
    return () => {
      while (at < bytes.length && bytes[at] <= 32) at++;
      const from = at;
      while (at < bytes.length && bytes[at] > 32) at++;
      if (from === at) throw bad();
      return Number(String.fromCharCode(...bytes.subarray(from, at)));
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = format === 'binary_little_endian';
  return (type: string) => {
    const p = at;
    at += SIZE[type] ?? NaN;
    if (!(at <= bytes.length)) throw bad();
    switch (type) {
      case 'char':
      case 'int8':
        return view.getInt8(p);
      case 'uchar':
      case 'uint8':
        return view.getUint8(p);
      case 'short':
      case 'int16':
        return view.getInt16(p, little);
      case 'ushort':
      case 'uint16':
        return view.getUint16(p, little);
      case 'int':
      case 'int32':
        return view.getInt32(p, little);
      case 'uint':
      case 'uint32':
        return view.getUint32(p, little);
      case 'double':
      case 'float64':
        return view.getFloat64(p, little);
      default:
        return view.getFloat32(p, little);
    }
  };
}
