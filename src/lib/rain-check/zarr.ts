/**
 * Reads from a public Zarr archive: a large table of numbers that is cut into pieces, one file each. A browser can fetch
 * the piece it needs without a server in between. This reads what NASA POWER's archive uses, and refuses anything else.
 */
import { decompress } from 'fzstd';

/** How the archive describes one variable. */
export interface ZarrArray {
  shape: number[];
  chunks: number[];
  dtype: string;
  order: string;
  dimension_separator?: string;
  filters: { id: string; scale: number; offset: number; dtype: string }[] | null;
  compressor: { id: string; cname: string; shuffle: number } | null;
}

/** Unpacks one file: a Blosc container with Zstandard inside. */
export function unpack(file: Uint8Array): Uint8Array {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 16 || v.getUint32(12, true) !== file.length) throw new Error('Cut short');
  const [, , flags, width] = file;
  const size = v.getUint32(4, true);
  const block = v.getUint32(8, true);
  // Kept as it is, because packing didn't make it smaller.
  if (flags & 2) return file.slice(16, 16 + size);
  // Only Zstandard, and no shuffling of single bits.
  if (flags >> 5 !== 4 || flags & 4) throw new Error('Packed in an unknown way');
  const out = new Uint8Array(size);
  for (let k = 0; k * block < size; k++) {
    const start = k * block;
    const long = Math.min(block, size - start);
    let at = v.getUint32(16 + k * 4, true);
    // A whole block may be split into one stream per byte of a number.
    const streams =
      !(flags & 16) && long === block && width <= 16 && block / width >= 128 ? width : 1;
    const part = long / streams;
    const raw = new Uint8Array(long);
    for (let s = 0; s < streams; s++) {
      const packed = v.getInt32(at, true);
      const data = file.subarray(at + 4, at + 4 + packed);
      const to = raw.subarray(s * part, (s + 1) * part);
      if (packed === part) to.set(data);
      else decompress(data, to);
      at += 4 + packed;
    }
    if (!(flags & 1) || width < 2) {
      out.set(raw, start);
      continue;
    }
    // The first bytes of all numbers come first, then all the second ones, and so on.
    const many = Math.floor(long / width);
    for (let b = 0; b < width; b++)
      for (let i = 0; i < many; i++) out[start + i * width + b] = raw[b * many + i];
    out.set(raw.subarray(many * width), start + many * width);
  }
  return out;
}

/** The file that holds the values of one place, for all hours of piece `t`, and where in it they are. */
export function pieceOf(a: ZarrArray, t: number, lat: number, lon: number) {
  const [, rows, columns] = a.chunks;
  return {
    name: [t, Math.floor(lat / rows), Math.floor(lon / columns)].join(a.dimension_separator ?? '.'),
    at: (lat % rows) * columns + (lon % columns),
    of: rows * columns,
  };
}

/** The values of one place out of a file. */
export function column(a: ZarrArray, file: Uint8Array, { at, of }: { at: number; of: number }) {
  const [filter, ...more] = a.filters ?? [];
  if (
    a.dtype !== '<f4' ||
    a.order !== 'C' ||
    more.length ||
    (filter && filter.id !== 'fixedscaleoffset')
  )
    throw new Error('Stored in an unknown way');
  const bytes = a.compressor ? unpack(file) : file;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length !== a.chunks[0] * of * 4) throw new Error('Not as long as it should be');
  const out = new Float32Array(a.chunks[0]);
  const { scale, offset } = filter ?? { scale: 1, offset: 0 };
  for (let i = 0; i < out.length; i++)
    out[i] = v.getFloat32((i * of + at) * 4, true) / scale + offset;
  return out;
}
