/** What Rain Check draws in the shared 3D view: tiles by class, standing water, falling water, markers and trails. */
import type * as Three from '../spatial/three.ts';
import { createView, type SpatialView } from '../spatial/view.ts';
import type { Line } from './edges.ts';
import type { Place } from './places.ts';
import type { Sink } from './pools.ts';
import type { View, Ways } from './water.worker.ts';

type Vec3 = [number, number, number];
/** Numbers for triangles that are not tiles. Standing water starts at `POOL`. */
const GROUND = 0xfffffffe;
const POOL = 0xf0000000;

export type Side = 'wet' | 'dry' | 'above' | 'below';
/** What is under the pointer: a tile, or water that stands. */
export type Hit = { tile: number; at: Vec3 } | { pool: number; at: Vec3 };

export interface SceneView {
  /** Draws a model, with the water that stands on it where that is known. The camera stays where it is. */
  show(view: View, title: string, ways?: Ways | null): void;
  /** Adds the water that stands. */
  water(ways: Ways): void;
  /** Shows only these pools: the others get no water worth mentioning in the present weather. */
  stand(pools: ReadonlySet<number>): void;
  /** Marks where fixes are, so that they show from afar: the edges that they are on, and outlets. */
  spots(
    lines: readonly Pick<Line, 'a' | 'b'>[],
    outlets: readonly Pick<Sink, 'x' | 'y' | 'zMax'>[],
  ): void;
  /** Colours every tile by its class: 0 for dry, then 1 to 4. */
  paint(classes: Uint8Array): void;
  /** Draws falling water: six numbers per line. */
  falls(lines: Float32Array): void;
  mark(places: readonly Place[], chosen: Place | null): void;
  /** Shows where a place is, and moves the camera there. */
  choose(place: Place | null, move?: boolean): void;
  /** Moves the camera to a place, and does nothing else. */
  go(place: Place): void;
  /** Draws the way of a drop: three numbers per point. */
  trail(points: Float32Array | null): void;
  /** `wind` points to where the wind comes from, in the model's axes. */
  preset(side: Side, wind: [number, number]): void;
  hit(x: number, y: number): Hit | null;
  /** A picture for paper, as a PNG data URL: in light colours, whatever the theme. */
  paper(size: { width: number; height: number }): string;
  readonly view: SpatialView;
}

/** Dots along a trail, in number, and how long it takes to draw one, ms. */
const DOTS = 700;
const DRAW = 1400;
/** A part of less than this height is a plate, m. */
const THIN = 0.01;
/** Seconds between two dots of falling water on one line. */
const BEAT = 0.12;
/** How fast a large drop gets, m/s, and how far it has fallen after some seconds with the drag of the air. */
const SPEED = 8;
const fallen = (t: number) => (SPEED ** 2 / 9.81) * Math.log(Math.cosh((9.81 * t) / SPEED));

export async function createScene(host: HTMLElement, label: string): Promise<SceneView> {
  const view = await createView(host, { label });
  const { THREE } = view;
  const probe = document.createElement('i');
  probe.hidden = true;
  host.append(probe);
  const color = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const rgb = (name: string): Vec3 => {
    const m = color(name).match(/[\d.]+/g) ?? ['128', '128', '128'];
    return [Number(m[0]), Number(m[1]), Number(m[2])];
  };

  let shown: View | null = null;
  let ways: Ways | null = null;
  let full: ReadonlySet<number> = new Set();
  let classes: Uint8Array = new Uint8Array(0);
  let colors = new Uint8Array(0);
  let elements = new Uint32Array(0);
  let chosen: Place | null = null;
  let marked: readonly Place[] = [];
  let frame = 0;

  const fixed = new THREE.Group();
  const drops = new THREE.Group();
  const marks = new THREE.Group();
  const edge = new THREE.Group();
  const spots = new THREE.Group();
  const way = new THREE.Group();
  // Some light from behind the view's own sun: colours on the far side have to match the key, too.
  const fill = new THREE.DirectionalLight(0xffffff, 0.9);
  fill.position.set(0.6, 0.9, 0.3);
  view.scene.add(fixed, drops, marks, edge, spots, way, fill);
  const ink = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.3 });
  const rain = new THREE.PointsMaterial({ size: 2.4, sizeAttenuation: false });
  const signal = new THREE.PointsMaterial({ size: 7, sizeAttenuation: false });
  /** Outlets often lie behind a parapet, so they show through. */
  const outlet = new THREE.PointsMaterial({ size: 10, sizeAttenuation: false, depthTest: false });
  const fine = new THREE.PointsMaterial({ size: 3.5, sizeAttenuation: false });
  const trail = new THREE.PointsMaterial({ size: 5, sizeAttenuation: false });

  const empty = (g: Three.Group) => {
    for (const o of [...g.children]) {
      const s = o as Three.Sprite & Three.LineSegments;
      if (s.isSprite) {
        s.material.map?.dispose();
        s.material.dispose();
      } else s.geometry?.dispose();
      g.remove(o);
    }
  };
  const geometry = (xyz: Float32Array) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
    return g;
  };

  /** A number that keeps its size on screen. It is faint while its face looks the other way, so behind the model. */
  const tag = (text: string, { at, out }: Place, on: boolean) => {
    const c = document.createElement('canvas');
    c.width = c.height = 72;
    const g = c.getContext('2d')!;
    g.font = `600 ${text.length > 2 ? 34 : 42}px ${getComputedStyle(document.body).fontFamily}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.beginPath();
    g.arc(36, 36, 33, 0, Math.PI * 2);
    g.fillStyle = color(on ? '--c-signal' : '--c-bg');
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = color(on ? '--c-signal' : '--c-fg');
    g.stroke();
    g.fillStyle = color(on ? '--c-on-signal' : '--c-fg');
    g.fillText(text, 36, 38);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = 'srgb';
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map,
        depthTest: false,
        sizeAttenuation: false,
        transparent: true,
      }),
    );
    s.scale.set(0.045, 0.045, 1);
    s.position.set(...at);
    s.renderOrder = on ? 6 : 5;
    s.onBeforeRender = (_renderer, _scene, camera) => {
      const eye = camera.position.toArray();
      const front = out.reduce((sum, v, a) => sum + v * (eye[a] - at[a]), 0) > 0;
      s.material.opacity = on || front ? 1 : 0.3;
    };
    return s;
  };

  const recolour = () => {
    if (!shown) return;
    const names = ['--rc-dry', '--rc-1', '--rc-2', '--rc-3', '--rc-4'].map(rgb);
    const [ground, pool, hot] = ['--rc-ground', '--rc-pool', '--c-signal-fill'].map(rgb);
    const pools = new Set(chosen?.pools);
    const tiles = new Set(chosen?.tiles);
    // A new layer on a floor is large, and what matters on it is the water.
    const mine = new Set(shown.parts.flatMap((p, i) => (p.mine === 'piece' ? [i] : [])));
    const { part } = shown.tiles;
    for (let t = 0; t < elements.length; t++) {
      const e = elements[t];
      const c =
        e === GROUND
          ? ground
          : e >= POOL
            ? pools.has(e - POOL)
              ? hot
              : pool
            : tiles.has(e) || (mine.size && mine.has(part[e]))
              ? hot
              : names[classes[e]];
      colors.set(c, t * 4);
      colors[t * 4 + 3] = 255;
    }
    view.setTriangleColors(colors);
  };

  const hide = () => {
    const hidden = new Set<number>();
    for (const p of ways?.pools.of ?? []) if (!full.has(p)) hidden.add(POOL + p);
    view.setHidden(hidden);
  };

  const build = () => {
    if (!shown) return;
    const { tiles, ground, min, max } = shown;
    const pools = ways?.pools;
    const lengths = [tiles.mesh.length, ground.length, pools?.mesh.length ?? 0];
    const positions = new Float32Array(lengths[0] + lengths[1] + lengths[2]);
    positions.set(tiles.mesh);
    positions.set(ground, lengths[0]);
    // Some roads are modelled 1 mm thick and level with the ground. From afar, the ground and their own underside would
    // show through in patches, so both are drawn a little too low.
    const lower = 2e-4 * Math.hypot(...max.map((v, a) => v - min[a]));
    const top = new Float32Array(shown.parts.length).fill(-Infinity);
    const foot = new Float32Array(shown.parts.length).fill(Infinity);
    const partOf = (i: number) => tiles.part[tiles.meshTile[Math.floor(i / 9)]];
    for (let i = 2; i < lengths[0]; i += 3) {
      const p = partOf(i);
      top[p] = Math.max(top[p], positions[i]);
      foot[p] = Math.min(foot[p], positions[i]);
    }
    for (let i = 2; i < lengths[0]; i += 3) {
      const p = partOf(i);
      if (top[p] - foot[p] < THIN && positions[i] - foot[p] < top[p] - positions[i])
        positions[i] -= lower;
    }
    for (let i = lengths[0] + 2; i < lengths[0] + lengths[1]; i += 3) positions[i] -= lower;
    if (pools) positions.set(pools.mesh, lengths[0] + lengths[1]);
    elements = new Uint32Array(positions.length / 9).fill(GROUND);
    elements.set(tiles.meshTile);
    pools?.of.forEach((p, i) => (elements[(lengths[0] + lengths[1]) / 9 + i] = POOL + p));
    colors = new Uint8Array(elements.length * 4).fill(255);
    view.setMesh({ positions, indices: null, triColor: colors.slice(), triElement: elements });
    hide();
    recolour();
  };

  const repaint = () => {
    ink.color.setStyle(color('--c-fg'));
    rain.color.setStyle(color('--rc-4'));
    signal.color.setStyle(color('--c-signal-fill'));
    fine.color.copy(signal.color);
    outlet.color.copy(signal.color);
    trail.color.setStyle(color('--c-fg'));
    recolour();
    api.mark(marked, chosen);
  };
  addEventListener('s3:themechange', () => setTimeout(repaint));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint);

  /** Drops of falling water: dots along each line, close together at the edge and further apart as they get faster. */
  const drip = (lines: Float32Array): Float32Array => {
    if (!shown) return new Float32Array(0);
    const { min, max } = shown;
    // A line for every tile would hide a large bridge behind a curtain: one in each of these cells will do.
    const cell = Math.max(0.2, Math.hypot(...max.map((v, a) => v - min[a])) / 100);
    const taken = new Set<string>();
    const out: number[] = [];
    for (let i = 0; i < lines.length; i += 6) {
      const top = [lines[i], lines[i + 1], lines[i + 2]];
      const key = top.map((v) => Math.floor(v / cell)).join();
      if (taken.has(key)) continue;
      taken.add(key);
      const way = top.map((v, a) => lines[i + 3 + a] - v);
      const long = Math.hypot(...way);
      // Each line starts at another moment, so that a row of them looks like drops and not like a grid.
      for (let t = (taken.size * 0.618) % 1; fallen(t * BEAT) < long; t++)
        out.push(...top.map((v, a) => v + (way[a] * fallen(t * BEAT)) / long));
    }
    return Float32Array.from(out);
  };

  /** Points close together along a line, so that they read as one stroke at any distance. */
  const stroke = (xyz: ArrayLike<number>, dots: number): Float32Array => {
    const n = xyz.length / 3;
    let all = 0;
    const far: number[] = [0];
    for (let i = 1; i < n; i++) {
      all += Math.hypot(...[0, 1, 2].map((a) => xyz[i * 3 + a] - xyz[i * 3 - 3 + a]));
      far.push(all);
    }
    const out = new Float32Array(dots * 3);
    for (let d = 0, i = 1; d < dots; d++) {
      const at = (all * d) / Math.max(1, dots - 1);
      while (i < n - 1 && far[i] < at) i++;
      const f = far[i] > far[i - 1] ? (at - far[i - 1]) / (far[i] - far[i - 1]) : 0;
      for (let a = 0; a < 3; a++)
        out[d * 3 + a] = xyz[i * 3 - 3 + a] + (xyz[i * 3 + a] - xyz[i * 3 - 3 + a]) * f;
    }
    return out;
  };

  /** Marks the edge that a place is about, from the points where water passes it. */
  const drawEdge = (p: Place) => {
    if (!ways || p.pools.length || p.kind === 'level') return;
    const { x, y, z, next } = ways.paths;
    const [dx, dy] = [p.max[0] - p.min[0], p.max[1] - p.min[1]];
    // Along the longer side, in either diagonal.
    const pts = Array.from(p.nodes, (n): Vec3 => {
      const i = p.after ? next[n] : n;
      return [x[i], y[i], z[i]];
    });
    const sum = pts.reduce((s, q) => s + (q[0] - p.at[0]) * (q[1] - p.at[1]), 0);
    const key = (q: Vec3) => q[0] * dx + q[1] * dy * (sum < 0 ? -1 : 1);
    pts.sort((a, b) => key(a) - key(b) || a[2] - b[2]);
    const reach = Math.max(0.6, (shown?.tiles.size ?? 0.3) * 3);
    let run: number[] = [];
    const flush = () => {
      if (!run.length) return;
      const long = Math.max(0.01, (run.length / 3) * reach);
      const dots =
        run.length > 3 ? stroke(run, Math.min(4000, Math.ceil(long * 60))) : Float32Array.from(run);
      const o = new THREE.Points(geometry(dots), signal);
      o.renderOrder = 3;
      edge.add(o);
      run = [];
    };
    pts.forEach((q, i) => {
      if (i && Math.hypot(...q.map((v, a) => v - pts[i - 1][a])) > reach) flush();
      run.push(...q);
    });
    flush();
  };

  /** Puts the whole model in the picture. Its own edges count, not the box around it, which can be much larger. */
  const frameModel = (from: Vec3) => {
    if (!shown) return;
    const { edges, tiles, min, max } = shown;
    const long = Math.hypot(...from);
    const dir = from.map((v) => v / long) as Vec3;
    const flat = Math.hypot(dir[0], dir[1]);
    const right: Vec3 = [-dir[1] / flat, dir[0] / flat, 0];
    const up: Vec3 = [-dir[2] * right[1], dir[2] * right[0], flat];
    const dot = (a: Vec3, x: number, y: number, z: number) => a[0] * x + a[1] * y + a[2] * z;
    const tanV = Math.tan((view.camera().fov * Math.PI) / 360) / 1.08;
    const tanH = (tanV * view.canvas.clientWidth) / Math.max(1, view.canvas.clientHeight);
    // How far each side of the picture has to be from the point that sticks out most.
    let [r, l, u, d] = [-Infinity, -Infinity, -Infinity, -Infinity];
    const see = (x: number, y: number, z: number) => {
      const [h, v, near] = [dot(right, x, y, z), dot(up, x, y, z), dot(dir, x, y, z)];
      r = Math.max(r, h + near * tanH);
      l = Math.max(l, -h + near * tanH);
      u = Math.max(u, v + near * tanV);
      d = Math.max(d, -v + near * tanV);
    };
    // Roads, fences and bicycle stands may run far past a building. They are in the picture where they are next to
    // something higher.
    const points = [edges, tiles.point];
    const low = min[2] + Math.max(0.6, Math.min(2, 0.25 * (max[2] - min[2])));
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const xyz of points)
      for (let i = 0; i < xyz.length; i += 3) {
        if (xyz[i + 2] < low) continue;
        for (const a of [0, 1]) {
          box[a] = Math.min(box[a], xyz[i + a]);
          box[a + 2] = Math.max(box[a + 2], xyz[i + a]);
        }
      }
    const room = box[2] < box[0] ? Infinity : 0.1 * Math.max(box[2] - box[0], box[3] - box[1]);
    const outside = (x: number, y: number) =>
      x < box[0] - room || y < box[1] - room || x > box[2] + room || y > box[3] + room;
    for (const xyz of points)
      for (let i = 0; i < xyz.length; i += 3)
        if (!outside(xyz[i], xyz[i + 1])) see(xyz[i], xyz[i + 1], xyz[i + 2]);
    const near = Math.max((r + l) / (2 * tanH), (u + d) / (2 * tanV));
    const middle = dot(dir, ...(min.map((v, a) => (v + max[a]) / 2) as Vec3));
    const at = (depth: number) =>
      [0, 1, 2].map(
        (a) => (right[a] * (r - l)) / 2 + (up[a] * (u - d)) / 2 + dir[a] * depth,
      ) as Vec3;
    view.look(at(near), at(Math.min(middle, near - 0.5)));
  };

  const api: SceneView = {
    view,
    paper(size) {
      const root = view.scene.parent as Three.Scene;
      const { background } = root;
      host.style.colorScheme = 'light';
      root.background = new THREE.Color(color('--c-surface'));
      repaint();
      const url = view.snapshot(size);
      host.style.colorScheme = '';
      root.background = background;
      repaint();
      return url;
    },
    show(next, title, water = null) {
      shown = next;
      ways = water;
      chosen = null;
      marked = [];
      classes = new Uint8Array(next.tiles.all);
      for (const g of [fixed, drops, marks, edge, spots, way]) empty(g);
      view.canvas.setAttribute('aria-label', title);
      build();
      fixed.add(new THREE.LineSegments(geometry(next.edges), ink));
      repaint();
    },
    water(next) {
      ways = next;
      build();
    },
    stand(pools) {
      full = pools;
      hide();
    },
    spots(lines, outlets) {
      empty(spots);
      const xyz = lines.flatMap(({ a, b }) => {
        const long = Math.hypot(...b.map((v, i) => v - a[i]));
        return [...stroke([...a, ...b], Math.min(1500, Math.ceil(long * 40) + 2))];
      });
      if (xyz.length) spots.add(new THREE.Points(geometry(Float32Array.from(xyz)), fine));
      const at = outlets.flatMap((s) => [s.x, s.y, s.zMax]);
      if (at.length) {
        const o = new THREE.Points(geometry(Float32Array.from(at)), outlet);
        o.renderOrder = 4;
        spots.add(o);
      }
      view.redraw();
    },
    paint(next) {
      classes = next;
      recolour();
    },
    falls(lines) {
      empty(drops);
      if (lines.length) drops.add(new THREE.Points(geometry(drip(lines)), rain));
      view.redraw();
    },
    mark(places, on) {
      marked = places;
      empty(marks);
      places.forEach((p, i) => {
        if (!on || p === on) marks.add(tag(String(i + 1), p, p === on));
      });
      view.redraw();
    },
    choose(p, move = true) {
      chosen = p;
      empty(edge);
      if (p) drawEdge(p);
      recolour();
      if (p && move) api.go(p);
      else view.redraw();
    },
    go({ out, kind, min, max }) {
      const grow = Math.max(1.2, (shown?.tiles.size ?? 0.3) * 4);
      const from: Vec3 = out[2]
        ? [-0.45, -0.7, 0.8]
        : [out[0] - out[1] * 0.45, out[1] + out[0] * 0.45, kind === 'back' ? -0.3 : 0.35];
      view.fit(
        { min: min.map((v) => v - grow) as Vec3, max: max.map((v) => v + grow) as Vec3 },
        { from, margin: 1.1 },
      );
    },
    trail(points) {
      cancelAnimationFrame(frame);
      empty(way);
      if (!points || points.length < 6) return view.redraw();
      const g = geometry(stroke(points, DOTS));
      const o = new THREE.Points(g, trail);
      o.renderOrder = 4;
      way.add(o);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return view.redraw();
      const start = performance.now();
      const step = (now: number) => {
        const done = Math.min(1, (now - start) / DRAW);
        g.setDrawRange(0, Math.max(2, Math.round(DOTS * done)));
        view.redraw();
        if (done < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    },
    preset(side, [wx, wy]) {
      // A little to one side of the wind, so that two faces of the building show.
      const turn = side === 'dry' ? -1 : 1;
      const [x, y] = [(wx - wy * 0.5) * turn, (wy + wx * 0.5) * turn];
      frameModel([x, y, { wet: 0.42, dry: 0.42, above: 2.2, below: -0.7 }[side]]);
    },
    hit(x, y) {
      const h = view.pick(x, y);
      if (!h || h.element === GROUND) return null;
      return h.element >= POOL
        ? { pool: h.element - POOL, at: h.point }
        : { tile: h.element, at: h.point };
    },
  };
  return api;
}
