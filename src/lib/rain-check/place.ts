/** Where a building stands and which way it faces: from the IFC file, from a town's name, or typed as coordinates. */

export interface LatLon {
  lat: number;
  lon: number;
}

export interface Town extends LatLon {
  name: string;
  /** Country, as two letters. */
  country: string;
  /** Another common name, such as München for Munich. */
  other: string;
}

/** What an IFC file says about its site. A missing key means that it doesn't. */
export interface Site {
  at?: LatLon;
  /** Where true north lies in the model: degrees clockwise from its y axis. */
  north?: number;
}

/** Splits the text between the brackets of an IFC line at its commas. */
export function argsOf(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") quoted = !quoted;
    else if (quoted) continue;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && !depth) {
      out.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(text.slice(from).trim());
  return out;
}

const numbers = (text = '') => (text.match(/-?\d+(\.\d*)?(E[-+]?\d+)?/gi) ?? []).map(Number);

/** Degrees, minutes, seconds and millionths of a second. All of them carry the sign. */
const angle = (text?: string): number | null => {
  const [d, m = 0, s = 0, u = 0] = numbers(text);
  if (d === undefined) return null;
  const size = Math.abs(d) + Math.abs(m) / 60 + (Math.abs(s) + Math.abs(u) / 1e6) / 3600;
  return [d, m, s, u].some((v) => v < 0) ? -size : size;
};

/** Reads this much of a file at once, and looks again at the end of it, because a line may go on in the next piece. */
const PIECE = 8 << 20;
const AGAIN = 1 << 14;

/** The first match of each pattern in a file, without reading all of it at once. A match has to end with its line. */
async function search(file: Blob, patterns: RegExp[]): Promise<(RegExpExecArray | null)[]> {
  const found = patterns.map((): RegExpExecArray | null => null);
  const decoder = new TextDecoder('latin1');
  for (let at = 0; at < file.size && found.includes(null); at += PIECE) {
    const end = Math.min(file.size, at + PIECE + AGAIN);
    const text = decoder.decode(await file.slice(at, end).arrayBuffer());
    patterns.forEach((p, i) => (found[i] ??= p.exec(text)));
  }
  return found;
}

const line = (name: string) => new RegExp(`=\\s*${name}\\s*\\(((?:'[^']*'|[^';])*)\\)\\s*;`, 'i');

/** Finds the place and true north in the text of an IFC file. */
export async function siteOf(file: Blob): Promise<Site> {
  const out: Site = {};
  const [site, context, map] = await search(file, [
    line('IFCSITE'),
    // The first one with a direction for north.
    /=\s*IFCGEOMETRICREPRESENTATIONCONTEXT\s*\(((?:'[^']*'|[^';])*,\s*#\d+)\s*\)\s*;/i,
    line('IFCMAPCONVERSION'),
  ]);
  if (site) {
    const args = argsOf(site[1]);
    const [lat, lon] = [angle(args[9]), angle(args[10])];
    if (lat !== null && lon !== null && (lat || lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)
      out.at = { lat, lon };
  }
  const id = context && /^#(\d+)$/.exec(argsOf(context[1])[5] ?? '')?.[1];
  if (id) {
    const [way] = await search(file, [
      new RegExp(`#${id}\\s*=\\s*IFCDIRECTION\\s*\\(([^;]*);`, 'i'),
    ]);
    const [x, y] = numbers(way?.[1]);
    if (x || y) out.north = (Math.atan2(x, y) / Math.PI) * 180;
  }
  if (out.north === undefined && map) {
    // How far the model's x axis is turned against the map: its parts to the east and to the north.
    const args = argsOf(map[1]);
    const [east] = numbers(args[5]);
    const [north] = numbers(args[6]);
    if (east || north) out.north = (Math.atan2(north ?? 0, east ?? 0) / Math.PI) * 180;
  }
  if (out.north !== undefined) out.north = Math.round(out.north) || 0;
  return out;
}

/** Reads the list of towns, largest first: name, country, latitude, longitude, and maybe another name. */
export const townsIn = (text: string): Town[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, country, lat, lon, other = ''] = l.split('|');
      return { name, country, lat: Number(lat), lon: Number(lon), other };
    });

/** Letters only, without accents, so that "koln" finds Köln. */
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[øØ]/g, 'o')
    .replace(/[łŁ]/g, 'l')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const countries = new Intl.DisplayNames(['en-GB'], { type: 'region' });
/** A town as it is shown and typed: "Aachen, Germany". */
export const labelOf = ({ name, country, other }: Town) =>
  `${name}${other ? ` (${other})` : ''}, ${countries.of(country) ?? country}`;

/** Towns whose name starts with these letters, then those that have them anywhere in it. */
export function match(text: string, towns: readonly Town[], most = 12): Town[] {
  const q = plain(text);
  if (q.length < 2) return [];
  const first: Town[] = [];
  const later: Town[] = [];
  for (const t of towns) {
    const names = [t.name, t.other, labelOf(t)].filter(Boolean).map(plain);
    if (names.some((n) => n.startsWith(q))) first.push(t);
    else if (later.length < most && names.some((n) => n.includes(q))) later.push(t);
    if (first.length >= most) break;
  }
  return [...first, ...later].slice(0, most);
}

/** The place that a visitor typed: coordinates such as "50.78, 6.08" or "50.78 N 6.08 E", or a town. */
export function placeIn(text: string, towns: readonly Town[]): { at: LatLon; town?: Town } | null {
  const m =
    /^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*°?\s*([NS])?\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*°?\s*([EWO])?\s*$/i.exec(
      text,
    );
  if (m) {
    const value = (s: string, side: string | undefined, minus: string) =>
      Number(s.replace(',', '.')) * (side?.toUpperCase() === minus ? -1 : 1);
    const at = { lat: value(m[1], m[2], 'S'), lon: value(m[3], m[4], 'W') };
    return Math.abs(at.lat) <= 90 && Math.abs(at.lon) <= 180 ? { at } : null;
  }
  const q = plain(text);
  const town = towns.find((t) => plain(labelOf(t)) === q) ?? match(text, towns, 1)[0];
  return town ? { at: town, town } : null;
}

/** Kilometres between two places. */
export function between(a: LatLon, b: LatLon): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
}

/** The largest town within 30 km of a place, or else the nearest one. */
export function near(at: LatLon, towns: readonly Town[]): { town: Town; far: number } | null {
  let best: { town: Town; far: number } | null = null;
  for (const town of towns) {
    if (Math.abs(town.lat - at.lat) > (best?.far ?? Infinity) / 100) continue;
    const far = between(at, town);
    if (far < 30) return { town, far };
    if (!best || far < best.far) best = { town, far };
  }
  return best;
}

/** Coordinates in words: "50.8° N, 6.1° E". */
export const coordinates = ({ lat, lon }: LatLon) => {
  const one = (v: number, plus: string, minus: string) =>
    `${Math.abs(v).toFixed(1)}° ${v < 0 ? minus : plus}`;
  return `${one(lat, 'N', 'S')}, ${one(lon, 'E', 'W')}`;
};
