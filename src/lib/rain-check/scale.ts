/** Colour classes for the 3D view, and amounts in words. */

/** Running water: litres per hour over each metre of width, where a new class starts. */
export const FILM = [2, 10, 50, 250] as const;
/** Rain that hits a surface: share of the rain on open, level ground. */
export const SHARE = [0.02, 0.25, 0.5, 0.9] as const;

/** 0 for dry, or the number of the class. */
export const classOf = (v: number, steps: readonly number[]) => {
  let c = 0;
  while (c < steps.length && v >= steps[c]) c++;
  return c;
};

/** The nearest of 1, 2, 5, 10, 20 … */
export const round125 = (v: number) => {
  const e = 10 ** Math.floor(Math.log10(v));
  const f = v / e;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * e;
};

/** What an amount of litres is about: an hour of steady rain, a whole year, or one spell from the records. */
export type Per = 'hour' | 'year' | 'spell';
/** The same in words, for sentences and for the heads of tables. */
export const perWords: Record<Per, { during: string; litres: string }> = {
  hour: { during: 'in an hour', litres: 'Litres an hour' },
  year: { during: 'in a year', litres: 'Litres a year' },
  spell: { during: 'on that day', litres: 'Litres on that day' },
};

/** Class limits for running water, for `mm` of rain in all. A year brings more than an hour, so its limits are higher. */
export const filmSteps = (per: Per, mm: number): number[] => {
  if (per === 'hour' || !(mm > 0)) return [...FILM];
  const k = mm / 10;
  return FILM.map((v) => round125(v * k));
};

const whole = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const tenth = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
/** A number with as many digits as mean something. */
export const say = (v: number) =>
  v >= 1000 ? whole.format(Number(v.toPrecision(3))) : v >= 10 ? whole.format(v) : tenth.format(v);

/** Litres, with what they are about. Amounts keep their unit on the same line. */
export const litres = (v: number, per: Per) =>
  `${v > 0 && v < 0.1 ? 'under 0.1' : say(v)}\u00a0l${per === 'hour' ? '/h' : per === 'year' ? '/year' : ''}`;
/** Millimetres or metres, whichever reads better. */
export const size = (m: number) => {
  if (m >= 0.995) return `${tenth.format(m)}\u00a0m`;
  const mm = m * 1000;
  return `${mm < 100 ? Math.max(1, Math.round(mm)) : Math.round(mm / 10) * 10}\u00a0mm`;
};
export const squareMetres = (a: number) =>
  a > 0 && a < 0.05 ? `${Math.max(1, Math.round(a * 1e4))}\u00a0cm²` : `${say(a)}\u00a0m²`;
