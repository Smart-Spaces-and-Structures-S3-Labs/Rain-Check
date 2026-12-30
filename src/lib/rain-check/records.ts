/**
 * Rain and wind on record, for any place on Earth and every hour since 1981. They come from NASA's POWER project, which
 * takes them from the weather model MERRA-2: averages over cells of half a degree, with the rain corrected by gauges.
 *
 * The archive is public and free to use (CC BY 4.0). A request names a block of 5 by 5 cells, never the place itself.
 */
import type { LatLon } from './place.ts';
import { addRain, noStorm, type Storm } from './rain.ts';
import { column, pieceOf, type ZarrArray } from './zarr.ts';

/** scripts/csp.mjs lets the page talk to this address. */
const ARCHIVE = 'https://nasa-power.s3.amazonaws.com';
/** By local solar time, so that a day is a day everywhere. */
const TABLE = `${ARCHIVE}/merra2/temporal/power_merra2_hourly_temporal_lst.zarr`;
/** Rain and snow together, snow alone (mm in the hour), and wind 10 m above the ground (m/s, and degrees that it comes from). */
const NAMES = ['PRECTOTCORR', 'PRECSNO', 'WS10M', 'WD10M'] as const;

const HOUR = 3_600_000;
/** Complete years that an average should rest on at least. One file holds eight. */
const ENOUGH = 5;
/** Hours that a year needs to count as complete. */
const COMPLETE = 8700;
/** More rain in an hour than this is a fault, millimetres. The archive has a day in July 2026 with 990 in many places. */
const MOST = 200;
/** So is a year with this many times the rain of a middling year, unless it is still a dry one. Singapore has one. */
const ODD = { times: 3, least: 3000 };

export interface Records {
  /** Start of the first hour, in milliseconds, as if solar time were UTC. */
  start: number;
  /** Each hour: rain without snow in mm, NaN where the archive has nothing usable. */
  rain: Float32Array;
  /** Wind in m/s, and where it comes from in degrees clockwise from north. */
  wind: Float32Array;
  from: Float32Array;
  /** Complete years, first to last. */
  years: number[];
  /** Years that were left out because their rain can't be true. */
  odd: number[];
}

type Series = Pick<Records, 'start' | 'rain' | 'wind' | 'from'>;

const startOf = (year: number) => Date.UTC(year, 0, 1);
/** The hours of a calendar year, within the records. */
const hoursIn = ({ start, rain }: Series, year: number): [number, number] => [
  Math.max(0, Math.round((startOf(year) - start) / HOUR)),
  Math.min(rain.length, Math.round((startOf(year + 1) - start) / HOUR)),
];

/** Leaves out what can't be true, and finds the complete years. */
export function checked(r: Series): Records {
  const rain = r.rain.map((v) => (v > MOST ? NaN : v));
  const s = { ...r, rain };
  const first = new Date(r.start).getUTCFullYear();
  const last = new Date(r.start + (rain.length - 1) * HOUR).getUTCFullYear();
  const list: { year: number; hours: number; mm: number }[] = [];
  for (let year = first; year <= last; year++) {
    const [from, to] = hoursIn(s, year);
    let [sum, hours] = [0, 0];
    for (let i = from; i < to; i++)
      if (!Number.isNaN(rain[i])) {
        sum += rain[i];
        hours++;
      }
    if (hours > 24 * 30) list.push({ year, hours, mm: (sum / hours) * 8766 });
  }
  const middling = list.map((y) => y.mm).sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];
  const odd = list
    .filter((y) => y.mm > ODD.least && y.mm > middling * ODD.times)
    .map((y) => y.year);
  for (const year of odd) rain.fill(NaN, ...hoursIn(s, year));
  return {
    ...s,
    years: list.filter((y) => y.hours > COMPLETE && !odd.includes(y.year)).map((y) => y.year),
    odd,
  };
}

/** Fetches the records of the last years. `onStep` counts files. */
export async function recordsAt(
  { lat, lon }: LatLon,
  {
    signal,
    onStep = () => {},
    load = (url) =>
      fetch(url, { signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' }),
    today = Date.now(),
  }: {
    signal?: AbortSignal;
    onStep?: (done: number, of: number) => void;
    load?: (url: string) => Promise<Response>;
    today?: number;
  } = {},
): Promise<Records> {
  const get = async (path: string) => {
    const r = await load(`${TABLE}/${path}`);
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r;
  };
  const { metadata } = (await (await get('.zmetadata')).json()) as {
    metadata: Record<string, unknown>;
  };
  const arrays = NAMES.map((n) => metadata[`${n}/.zarray`] as ZarrArray);
  const { units = '' } = metadata['time/.zattrs'] as { units?: string };
  const [, day] = /^hours since (\d{4}-\d\d-\d\d) 00:00/.exec(units) ?? [];
  if (!day || arrays.some((a) => a?.shape.length !== 3)) throw new Error('Another layout');
  const first = Date.parse(`${day}T00:00Z`);
  const [{ shape, chunks }] = arrays;
  const row = Math.round(((lat + 90) / 180) * (shape[1] - 1));
  const place = Math.round(((lon + 180) / 360) * shape[2]) % shape[2];

  let done = 1;
  let all = 1 + NAMES.length;
  onStep(done, all);
  const read = async (t: number): Promise<Series> => {
    const [total, snow, wind, from] = await Promise.all(
      arrays.map(async (a, i) => {
        const piece = pieceOf(a, t, row, place);
        const file = new Uint8Array(await (await get(`${NAMES[i]}/${piece.name}`)).arrayBuffer());
        onStep(++done, all);
        return column(a, file, piece);
      }),
    );
    // The last file is only filled up to the latest month.
    let end = total.length;
    while (end && [total, wind, from].some((v) => Number.isNaN(v[end - 1]))) end--;
    return {
      start: first + t * chunks[0] * HOUR,
      rain: total.slice(0, end).map((v, i) => Math.max(0, v - (snow[i] || 0))),
      wind: wind.slice(0, end).map((v) => v || 0),
      from: from.slice(0, end).map((v) => v || 0),
    };
  };

  const last = Math.min(
    Math.floor((today - first) / HOUR / chunks[0]),
    Math.ceil(shape[0] / chunks[0]) - 1,
  );
  const now = await read(last);
  const latest = checked(now);
  if (latest.years.length >= ENOUGH || !last) return latest;
  all += NAMES.length;
  onStep(done, all);
  const before = await read(last - 1);
  const join = (a: Float32Array, b: Float32Array) => {
    const out = new Float32Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  };
  return checked({
    start: before.start,
    rain: join(before.rain, now.rain),
    wind: join(before.wind, now.wind),
    from: join(before.from, now.from),
  });
}

/** How the building stands: where north lies in the model (degrees), and how much of the wind is left between houses. */
export interface Setting {
  turn: number;
  shelter: number;
}

const add = (storm: Storm, r: Records, i: number, { turn, shelter }: Setting, share = 1) => {
  const water = r.rain[i];
  if (!(water >= 0.01)) return;
  addRain(storm, {
    water: water * share,
    // In steps of 2 %, because hours with the same rain have the same drops.
    rate: Math.exp(Math.round(Math.log(water) * 50) / 50),
    wind: r.wind[i] * shelter,
    from: r.from[i] + turn,
  });
};

/** The rain of an average year, with the wind that came with it. */
export function yearOf(r: Records, setting: Setting): Storm {
  const storm = noStorm();
  for (const year of r.years) {
    const [from, to] = hoursIn(r, year);
    for (let i = from; i < to; i++) add(storm, r, i, setting, 1 / r.years.length);
  }
  return storm;
}

/** The rain of some hours, one after the other. */
export function hoursOf(r: Records, from: number, to: number, setting: Setting): Storm {
  const storm = noStorm();
  for (let i = Math.max(0, from); i < Math.min(to, r.rain.length); i++) add(storm, r, i, setting);
  return storm;
}

/** The first hour of a day such as 2021-07-14, counted from the start of the records. */
export const hourOf = ({ start }: Pick<Records, 'start'>, day: string) =>
  Math.round((Date.parse(`${day}T00:00Z`) - start) / HOUR);
/** The day of an hour, in the same form. */
export const dayOf = ({ start }: Pick<Records, 'start'>, hour: number) =>
  new Date(start + hour * HOUR).toISOString().slice(0, 10);

/** The hours to look at: most rain on walls (ISO 15927-3), most rain on roofs, and the start of the day with most rain. */
export function extremes(r: Records): { wall: number; roof: number; day: number } {
  const { rain, wind } = r;
  const best = { wall: 0, roof: 0, day: 0 };
  const most = { wall: 0, roof: 0, day: 0 };
  // The records start at midnight, so every 24 hours make a day.
  let sum = 0;
  for (let i = 0; i < rain.length; i++) {
    if (i % 24 === 0) sum = 0;
    if (!rain[i]) continue;
    const wall = wind[i] * rain[i] ** (8 / 9);
    if (wall > most.wall) [most.wall, best.wall] = [wall, i];
    if (rain[i] > most.roof) [most.roof, best.roof] = [rain[i], i];
    sum += rain[i];
    if (sum > most.day) [most.day, best.day] = [sum, i - (i % 24)];
  }
  return best;
}

/** Rain in some hours, and the wind while it fell: its mean speed, and the direction that most of it came from. */
export function spell({ rain, wind, from }: Records, start: number, end: number) {
  let [x, y, speed, water, hours] = [0, 0, 0, 0, 0];
  for (let i = Math.max(0, start); i < Math.min(end, rain.length); i++) {
    if (Number.isNaN(rain[i])) continue;
    const a = (from[i] / 180) * Math.PI;
    hours++;
    x += Math.sin(a) * wind[i] * rain[i];
    y += Math.cos(a) * wind[i] * rain[i];
    speed += wind[i] * rain[i];
    water += rain[i];
  }
  return {
    /** Hours with records. */
    hours,
    water,
    speed: water ? speed / water : 0,
    from: ((Math.atan2(x, y) / Math.PI) * 180 + 360) % 360,
  };
}
