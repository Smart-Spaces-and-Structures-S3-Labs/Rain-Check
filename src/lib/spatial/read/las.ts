/**
 * Reads LAS 1.0–1.4 scans, and LAZ through laz-perf (WebAssembly). Points are thinned while they are read.
 * Format: https://www.asprs.org/divisions-committees/lidar-division/laser-las-file-format-exchange-activities
 */
import type { LazPerf } from 'laz-perf';
import { SpatialError, type Progress, type SpatialScan } from '../types.ts';
import { Thinner } from './thin.ts';

/** Where red starts in each point format that has colour. */
const RGB_AT: Record<number, number> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };
const FOOT = 0.3048;
const US_FOOT = 1200 / 3937;

interface Header {
  format: number;
  compressed: boolean;
  size: number;
  start: number;
  count: number;
  scale: number[];
  offset: number[];
  /** Metres per unit of the file. */
  unit: number;
}

function header(view: DataView, bytes: Uint8Array): Header {
  const ascii = (at: number, n: number) => String.fromCharCode(...bytes.subarray(at, at + n));
  if (bytes.length < 227 || ascii(0, 4) !== 'LASF')
    throw new SpatialError('This file could not be read as a LAS or LAZ scan.');
  const minor = view.getUint8(25);
  const headerSize = view.getUint16(94, true);
  const start = view.getUint32(96, true);
  const vlrs = view.getUint32(100, true);
  const raw = view.getUint8(104);
  let count = view.getUint32(107, true);
  if (minor >= 4 && headerSize >= 255) count = Number(view.getBigUint64(247, true)) || count;
  const f64 = (at: number) => view.getFloat64(at, true);

  // The variable-length records say whether the coordinates are in feet.
  let unit = 1;
  let at = headerSize;
  for (let i = 0; i < vlrs && at + 54 <= bytes.length; i++) {
    const record = view.getUint16(at + 18, true);
    const length = view.getUint16(at + 20, true);
    const body = at + 54;
    if (body + length > bytes.length) break;
    if (record === 34735)
      for (let k = body + 8; k + 8 <= body + length; k += 8)
        if (view.getUint16(k, true) === 3076) {
          const code = view.getUint16(k + 6, true);
          unit = code === 9003 ? US_FOOT : code === 9002 ? FOOT : unit;
        }
    if (record === 2112) {
      const wkt = ascii(body, Math.min(length, 20000));
      if (/U\.?S\.? survey foot/i.test(wkt)) unit = US_FOOT;
      else if (/(?:LENGTH)?UNIT\["(?:international )?(?:foot|feet)/i.test(wkt)) unit = FOOT;
    }
    at = body + length;
  }
  return {
    format: raw & 0x3f,
    compressed: (raw & 0x80) !== 0,
    size: view.getUint16(105, true),
    start,
    count,
    scale: [f64(131), f64(139), f64(147)],
    offset: [f64(155), f64(163), f64(171)],
    unit,
  };
}

export async function readLas(
  bytes: Uint8Array,
  name: string,
  spacing: number,
  lazPerf: () => Promise<LazPerf>,
  onProgress: (p: Progress) => void = () => {},
): Promise<SpatialScan> {
  const h = header(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes);
  if (h.format > 10) throw new SpatialError(`LAS point format ${h.format} isn’t supported.`);
  const thin = new Thinner(spacing);
  const rgbAt = RGB_AT[h.format];
  const newer = h.format >= 6;

  // Colours should be 16 bit, but many files hold 8 bit values: the first bright one tells.
  let shift = 0;
  const point = (v: DataView, at: number) => {
    const c = (k: number) => (v.getInt32(at + k * 4, true) * h.scale[k] + h.offset[k]) * h.unit;
    let [r, g, b] = [-1, -1, -1];
    if (rgbAt !== undefined) {
      [r, g, b] = [0, 2, 4].map((k) => v.getUint16(at + rgbAt + k, true));
      if (!shift && Math.max(r, g, b) > 255) shift = 8;
      r >>= shift;
      g >>= shift;
      b >>= shift;
    }
    const cls = newer ? v.getUint8(at + 16) : v.getUint8(at + 15) & 31;
    thin.add(c(0), c(1), c(2), r, g, b, cls);
  };
  const tell = (i: number) => {
    if (i % 500_000 === 0) onProgress({ stage: 'Reading the scan', ratio: i / h.count });
  };

  if (!h.compressed) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = Math.min(h.count, Math.floor((bytes.length - h.start) / h.size));
    for (let i = 0; i < n; i++) {
      tell(i);
      point(v, h.start + i * h.size);
    }
  } else {
    const laz = await lazPerf();
    const file = laz._malloc(bytes.length);
    const one = laz._malloc(h.size);
    if (!file || !one)
      throw new SpatialError(
        'This scan is too large to unpack in the browser. Export a part of it.',
      );
    const zip = new laz.LASZip();
    try {
      laz.HEAPU8.set(bytes, file);
      zip.open(file, bytes.length);
      let v = new DataView(laz.HEAPU8.buffer);
      for (let i = 0; i < h.count; i++) {
        tell(i);
        zip.getPoint(one);
        if (v.buffer !== laz.HEAPU8.buffer) v = new DataView(laz.HEAPU8.buffer); // its memory grew
        point(v, one);
      }
    } catch (e) {
      if (e instanceof SpatialError) throw e;
      throw new SpatialError('This LAZ scan could not be unpacked.');
    } finally {
      zip.delete();
      laz._free(file);
      laz._free(one);
    }
  }
  if (!thin.read) throw new SpatialError('This scan has no points in it.');
  return thin.finish(
    name,
    h.compressed ? 'laz' : 'las',
    h.unit === 1 ? [] : ['The scan is in feet. It was converted to metres.'],
  );
}
