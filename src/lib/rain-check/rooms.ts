/**
 * Names for places where parts have none or don't say enough. The rooms in a model tell where water gets in, and whether the
 * file has a roof at all.
 */
import type { Room } from './input.ts';
import type { Place } from './places.ts';
import type { Vec } from './types.ts';

/** Water that comes in stands on the floor or runs over things in the room: this far above and below still counts, metres. */
const NEAR = 0.5;
/** Rooms that are meant to be open. */
const OPEN =
  /roof|terrace|balcon|loggia|court|garden|patio|parking|dach|terrasse|balkon|hof|garten|stellpl|toit|jardin|azotea|terraza/i;

const inside = (f: Float32Array, x: number, y: number) => {
  for (let i = 0; i < f.length; i += 6) {
    const side = (a: number, b: number) =>
      (f[i + b] - f[i + a]) * (y - f[i + a + 1]) - (f[i + b + 1] - f[i + a + 1]) * (x - f[i + a]);
    const [p, q, r] = [side(0, 2), side(2, 4), side(4, 0)];
    if ((p >= 0 && q >= 0 && r >= 0) || (p <= 0 && q <= 0 && r <= 0)) return true;
  }
  return false;
};

/** Adds the name of the room to places where water gets in. */
export function nameRooms(places: Place[], rooms: readonly Room[]) {
  for (const p of places) {
    if (p.kind !== 'inside') continue;
    const [x, y, z] = p.at;
    const room = rooms.find((r) => z > r.zMin - NEAR && z < r.zMax + NEAR && inside(r.floor, x, y));
    if (room) p.room = room.name;
  }
}

/** A scan has no parts, so its places are known by where they are in the file. */
export function nameSpots(places: Place[], origin: Readonly<Vec>) {
  // Adding zero turns -0 into 0.
  const at = (p: Place, a: number) => (Math.round((p.at[a] + origin[a]) * 10) / 10 + 0).toFixed(1);
  for (const p of places) p.spot = `x ${at(p, 0)}, y ${at(p, 1)}`;
}

/** How many rooms have the open sky above them. Many of them mean that the file holds no roof. */
export function withoutRoof(
  rooms: readonly Room[],
  covered: (x: number, y: number, z: number) => boolean,
): { all: number; open: number } {
  let all = 0;
  let open = 0;
  for (const r of rooms) {
    if (OPEN.test(r.name) || !r.floor.length) continue;
    // The middle of its largest triangle.
    let big = 0;
    let best = -1;
    for (let i = 0; i < r.floor.length; i += 6) {
      const f = r.floor;
      const a = Math.abs(
        (f[i + 2] - f[i]) * (f[i + 5] - f[i + 1]) - (f[i + 4] - f[i]) * (f[i + 3] - f[i + 1]),
      );
      if (a > best) {
        best = a;
        big = i;
      }
    }
    const mid = (o: number) => (r.floor[big + o] + r.floor[big + o + 2] + r.floor[big + o + 4]) / 3;
    all++;
    if (!covered(mid(0), mid(1), r.zMin + Math.min(1, (r.zMax - r.zMin) / 2))) open++;
  }
  return { all, open };
}
