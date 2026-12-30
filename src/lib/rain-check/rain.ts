/**
 * Rain with wind. Drops of different sizes fall at different speeds, so wind drives small ones further from the vertical
 * than large ones. A storm is therefore a set of slanted rays, each with its share of the water.
 *
 * - Sizes: Best (1950), as given in Wind Energy Science 5, 1399 (2020), equations 1 to 3.
 * - Falling speed: Atlas, Srivastava and Sekhon (1973), fitted to the measurements of Gunn and Kinzer (1949).
 * - Rain on an upright wall in the open: ISO 15927-3:2009, 2/9 × wind × rate^(8/9).
 */

/** Directions that rain is followed from, evenly spaced, and how far it is driven sideways per metre of fall. */
export const SIDES = 8;
export const TILTS = [0.25, 0.5, 0.8, 1.25, 2, 3.2, 5] as const;
/** Slanted rays, plus one straight down. */
export const RAYS = SIDES * TILTS.length + 1;

/**
 * Water that a storm brings, in litres per square metre of level ground, split over the rays. Two numbers per ray: the
 * water itself, and the water times how far it is driven sideways.
 */
export interface Storm {
  shares: Float64Array;
}

/** Direction in which the rain of a side moves, in the model's axes. Side 0 comes from +y, then clockwise. */
export const blows = (side: number): [number, number] => {
  const a = (side / SIDES) * 2 * Math.PI;
  return [-Math.sin(a), -Math.cos(a)];
};

/** Way of ray `k`: the direction it falls in, one metre down. */
export const rayOf = (k: number): [number, number, number] => {
  if (k === RAYS - 1) return [0, 0, -1];
  const [x, y] = blows(Math.floor(k / TILTS.length));
  const t = TILTS[k % TILTS.length];
  return [x * t, y * t, -1];
};

const STEPS = 48;
/** Drop diameters in mm, on a scale that has more small ones. */
const SIZES = Array.from({ length: STEPS }, (_, i) => 0.15 * (6.5 / 0.15) ** ((i + 0.5) / STEPS));

/** Speed at which a drop falls, m/s. */
export const speedOf = (d: number) => Math.max(0.3, 9.65 - 10.3 * Math.exp(-0.6 * d));

interface Drops {
  /** Share of the water that reaches level ground as drops of each size. */
  shares: Float64Array;
  /** How far each size is driven sideways per metre of fall, for a wind of 1 m/s. */
  drift: Float64Array;
}
const known = new Map<number, Drops>();
/**
 * The drops in a rain of `rate` mm per hour. Sizes and speeds alone put 4 % less to 17 % more on an open wall than the
 * standard does. So all sizes are driven a little more or less, by the same factor, until the wall gets exactly that.
 */
export function dropsIn(rate: number): Drops {
  const old = known.get(rate);
  if (old) return old;
  const a = 1.3 * Math.max(rate, 0.05) ** 0.232;
  const inAir = (d: number) => 1 - Math.exp(-((d / a) ** 2.25));
  const ratio = (6.5 / 0.15) ** (0.5 / STEPS);
  const raw = SIZES.map((d) => (inAir(d * ratio) - inAir(d / ratio)) * speedOf(d));
  const sum = raw.reduce((s, v) => s + v, 0);
  const shares = Float64Array.from(raw, (v) => v / sum);
  const onWall = SIZES.reduce((s, d, i) => s + shares[i] / speedOf(d), 0);
  const factor = ((2 / 9) * rate ** (-1 / 9)) / onWall;
  const drops = { shares, drift: Float64Array.from(SIZES, (d) => factor / speedOf(d)) };
  if (known.size < 2000) known.set(rate, drops);
  return drops;
}

export const noStorm = (): Storm => ({ shares: new Float64Array(RAYS * 2) });

/**
 * Adds a spell of rain. `water` is how much falls in it (mm), `rate` how hard (mm per hour), `wind` its speed (m/s) and
 * `from` the direction it comes from: degrees clockwise from the model's +y axis.
 */
export function addRain(
  storm: Storm,
  { water, rate, wind, from }: { water: number; rate: number; wind: number; from: number },
) {
  const { shares } = storm;
  const calm = (RAYS - 1) * 2;
  const at = ((((from / 360) * SIDES) % SIDES) + SIDES) % SIDES;
  const side = Math.floor(at);
  // Split over the two sides next to it, so that together they drive the rain exactly that way.
  const step = (2 * Math.PI) / SIDES;
  const a = Math.sin((1 - (at - side)) * step) / Math.sin(step);
  const b = Math.sin((at - side) * step) / Math.sin(step);
  const { shares: sizes, drift } = dropsIn(rate);
  for (let i = 0; i < STEPS; i++) {
    const w = water * sizes[i];
    const tilt = wind * drift[i];
    // Between two rays, both get a share. With little wind, the rest falls straight down.
    let k = 0;
    while (k < TILTS.length && TILTS[k] < tilt) k++;
    const lo = k ? TILTS[k - 1] : 0;
    const f = k === TILTS.length ? 1 : (tilt - lo) / (TILTS[k] - lo);
    const put = (tiltIndex: number, share: number) => {
      if (share <= 0) return;
      if (tiltIndex < 0) {
        shares[calm] += w * share;
        return;
      }
      for (const [s, q] of [
        [side, a],
        [(side + 1) % SIDES, b],
      ]) {
        const o = (s * TILTS.length + tiltIndex) * 2;
        shares[o] += (w * share * q) / (a + b);
        // Beyond the flattest ray the direction stays, but the amount driven sideways is the real one.
        shares[o + 1] += w * share * q * (k === TILTS.length ? tilt : TILTS[tiltIndex]);
      }
    };
    if (k === TILTS.length) put(k - 1, 1);
    else {
      put(k, f);
      put(k - 1, 1 - f);
    }
  }
}

/** Steady rain and wind. Amounts are per hour. */
export function steady(rate: number, wind: number, from: number): Storm {
  const storm = noStorm();
  addRain(storm, { water: rate, rate, wind, from });
  return storm;
}

/** Rain on level ground, and on an upright wall in the open that faces direction `from`, in the storm's own unit. */
export const falls = (s: Storm) => {
  let sum = 0;
  for (let k = 0; k < RAYS; k++) sum += s.shares[k * 2];
  return sum;
};
export const onWall = (s: Storm, from: number) => {
  const a = (from / 180) * Math.PI;
  const [nx, ny] = [Math.sin(a), Math.cos(a)];
  let sum = 0;
  for (let k = 0; k < RAYS - 1; k++) {
    const [x, y] = blows(Math.floor(k / TILTS.length));
    sum += Math.max(0, -(x * nx + y * ny)) * s.shares[k * 2 + 1];
  }
  return sum;
};
