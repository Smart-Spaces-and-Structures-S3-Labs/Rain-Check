/** The ways water takes, as one long list of points. Every point knows the next one, so ways that meet share the rest. */

/** How water leaves a point. */
export const MOVE = {
  /** Down a face. */
  run: 0,
  /** Along the corner between two faces, as in a valley or along a kerb. */
  corner: 1,
  /** Along a sloping lower edge. */
  rim: 2,
  /** Hanging from the underside of a face. */
  under: 3,
  /** Through the air. */
  fall: 4,
  /** Off an edge that is too close to the wall to keep it dry. */
  touch: 5,
  /** Over a level face, or through standing water. */
  spread: 6,
} as const;

/** How a way ends. */
export const END = {
  ground: 10,
  /** A roof outlet or gully in the model. */
  drain: 11,
  /** A gutter or downpipe in the model. */
  gutter: 12,
  /** An outlet or gutter that the visitor added. */
  added: 13,
  /** Water that stands with no way out. */
  stays: 14,
  /** The path could not be followed. Counted, so that the page can say how much. */
  lost: 15,
  /** Inside a room, through an opening that nothing closes in the model. */
  indoors: 16,
} as const;

export const isEnd = (kind: number) => kind >= END.ground;

const grown = <T extends Float32Array | Int32Array | Uint8Array>(a: T, size: number): T => {
  const next = new (a.constructor as new (n: number) => T)(size);
  next.set(a as never);
  return next;
};

export class Paths {
  size = 0;
  x: Float32Array = new Float32Array(1 << 14);
  y: Float32Array = new Float32Array(1 << 14);
  z: Float32Array = new Float32Array(1 << 14);
  /** The next point, or -1 at the end. */
  next: Int32Array = new Int32Array(1 << 14);
  /** The triangle that the water goes on over from here, or lets go of; -1 in the air. */
  tri: Int32Array = new Int32Array(1 << 14);
  /** MOVE or END. */
  kind: Uint8Array = new Uint8Array(1 << 14);
  /** 1 when the water is on the back of its triangle. */
  back: Uint8Array = new Uint8Array(1 << 14);
  /** Where water touches a wall: how far the edge stands out from it, metres. */
  gap: Float32Array = new Float32Array(1 << 14);
  /** The part that takes the water away, for ends at a gutter or an outlet. */
  into = new Map<number, number>();

  /**
   * Adds a point and returns its number. The lists above may move to larger ones, so never write into one of them in the
   * statement that adds a point: `next[i] = add(…)` would write into the old list.
   */
  add(x: number, y: number, z: number, tri: number, side: number, kind: number): number {
    if (this.size === this.x.length) {
      const size = this.size * 2;
      this.x = grown(this.x, size);
      this.y = grown(this.y, size);
      this.z = grown(this.z, size);
      this.next = grown(this.next, size);
      this.tri = grown(this.tri, size);
      this.kind = grown(this.kind, size);
      this.back = grown(this.back, size);
      this.gap = grown(this.gap, size);
    }
    const i = this.size++;
    this.x[i] = x;
    this.y[i] = y;
    this.z[i] = z;
    this.next[i] = -1;
    this.tri[i] = tri;
    this.back[i] = side < 0 ? 1 : 0;
    this.kind[i] = kind;
    this.gap[i] = 0;
    return i;
  }
}

/**
 * The points in order, so that water always comes before the place it runs to. Points that go round in circles, or come
 * after a circle, are left out: those that still have something in `feeds`.
 */
export function lineUp({ next, size }: Pick<Paths, 'next' | 'size'>): {
  line: Int32Array;
  feeds: Int32Array;
} {
  const feeds = new Int32Array(size);
  for (let i = 0; i < size; i++) if (next[i] >= 0) feeds[next[i]]++;
  const line = new Int32Array(size);
  let n = 0;
  for (let i = 0; i < size; i++) if (!feeds[i]) line[n++] = i;
  for (let q = 0; q < n; q++) {
    const o = next[line[q]];
    if (o >= 0 && !--feeds[o]) line[n++] = o;
  }
  return { line: line.subarray(0, n), feeds };
}
