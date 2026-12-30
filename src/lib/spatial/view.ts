/**
 * The 3D view that the browser tools share. three.js is loaded when a view is created, so a page that shows none
 * doesn't pay for it. Everything is in model coordinates: metres, Z up, relative to the model's `origin`.
 *
 * The view draws only when something changed. Colours of the background and the edges follow the site's theme.
 */
import type * as Three from './three.ts';
import type { Bounds, SpatialModel, SpatialScan, Vec3 } from './types.ts';

export interface ViewMesh {
  positions: Float32Array;
  /** Three vertex numbers per triangle, or null when the vertices already come in threes. */
  indices: Uint32Array | null;
  /** rgba per triangle, 0–255. */
  triColor: Uint8Array;
  /** What `pick()` should report for each triangle, and what `setHidden()` hides. */
  triElement: Uint32Array;
}

export interface ViewHit {
  element: number;
  triangle: number;
  point: Vec3;
}

export interface ViewCamera {
  position: Vec3;
  direction: Vec3;
  up: Vec3;
  /** Vertical field of view, in degrees. */
  fov: number;
}

export interface SpatialView {
  /** The classes of three.js that the tools share (three.ts), so that none bundles a second copy. */
  readonly THREE: typeof Three;
  /** Add your own objects here, then call `redraw()`. */
  readonly scene: Three.Group;
  readonly canvas: HTMLCanvasElement;
  setModel(model: SpatialModel): void;
  /** Your own mesh instead of the reader's. It is drawn without edge lines. */
  setMesh(mesh: ViewMesh): void;
  setScan(scan: SpatialScan): void;
  /** rgba per triangle of the mesh on show, 0–255. */
  setTriangleColors(rgba: Uint8Array): void;
  /** Hides the triangles of these elements. */
  setHidden(elements: ReadonlySet<number>): void;
  /** Keeps what lies on the side that `normal` points to. null shows everything. */
  setClip(plane: { normal: Vec3; point: Vec3 } | null): void;
  /** What is under a point of the window, the hidden and the clipped left out. */
  pick(clientX: number, clientY: number): ViewHit | null;
  /** Frames a box. `from` points from the box to the camera; without it, the present direction stays. */
  fit(bounds: Bounds, options?: { from?: Vec3; margin?: number }): void;
  look(position: Vec3, target: Vec3): void;
  camera(): ViewCamera;
  redraw(): void;
  /** A PNG data URL of the present view, at any size. */
  snapshot(size: { width: number; height: number }): string;
  dispose(): void;
}

export interface ViewOptions {
  /** What the picture shows, for screen readers. */
  label: string;
  /** Called after the visitor moved the camera. */
  onMove?: () => void;
}

/** Why there is no view, in words for the visitor. */
export class ViewError extends Error {}

export async function createView(host: HTMLElement, options: ViewOptions): Promise<SpatialView> {
  const THREE = await import('./three.ts');

  let renderer: Three.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch {
    throw new ViewError('This browser can’t show 3D here. Everything else works without it.');
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', options.label);
  host.append(canvas);

  const root = new THREE.Scene();
  const scene = new THREE.Group();
  root.add(scene);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.up.set(0, 0, 1);
  camera.position.set(20, -20, 15);
  const sky = new THREE.HemisphereLight(0xffffff, 0x9a968c, 2.2);
  sky.position.set(0, 0, 1);
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-0.5, -0.8, 1.4);
  root.add(sky, sun);

  const controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.zoomToCursor = true;
  controls.maxPolarAngle = Math.PI; // under a bridge deck, too

  let frame = 0;
  let alive = true;
  let size: Bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
  const redraw = () => {
    if (!frame && alive) frame = requestAnimationFrame(draw);
  };
  const draw = () => {
    frame = 0;
    clipDistances();
    renderer.render(root, camera);
  };
  /** Near and far planes follow the camera, so that depth stays precise close up. */
  const clipDistances = () => {
    const d = new THREE.Box3(
      new THREE.Vector3(...size.min),
      new THREE.Vector3(...size.max),
    ).distanceToPoint(camera.position);
    const across = Math.hypot(...size.max.map((v, i) => v - size.min[i]));
    camera.near = Math.max(0.02, Math.min(d * 0.5, across * 0.01));
    camera.far = Math.max(d + across * 3, camera.near * 10);
    camera.updateProjectionMatrix();
  };
  controls.addEventListener('change', () => {
    redraw();
    options.onMove?.();
  });

  const resize = () => {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    redraw();
  };
  const watcher = new ResizeObserver(resize);
  watcher.observe(host);

  // Colours from the page's own tokens, read through an element because custom properties hold light-dark() pairs.
  const probe = document.createElement('i');
  probe.hidden = true;
  host.append(probe);
  const token = (name: string) => {
    probe.style.color = `var(${name})`;
    return new THREE.Color().setStyle(getComputedStyle(probe).color);
  };
  const edgeMaterial = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.35 });
  const paint = () => {
    root.background = token('--c-surface');
    edgeMaterial.color = token('--c-fg');
    redraw();
  };
  const dark = matchMedia('(prefers-color-scheme: dark)');
  dark.addEventListener('change', paint);
  addEventListener('s3:themechange', paint);

  const plane = new THREE.Plane();
  let clip: Three.Plane[] = [];
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    flatShading: true,
    transparent: false,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const glass = material.clone();
  Object.assign(glass, { transparent: true, opacity: 0.35, depthWrite: false });
  const dots = new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true });

  /** The mesh on show, with its triangles unshared so that each has a colour of its own. */
  let shown: {
    mesh: ViewMesh;
    solid: Three.Mesh;
    clear: Three.Mesh;
    edges: Three.LineSegments | null;
    /** Which triangle of `mesh` each drawn triangle is. */
    order: { solid: Uint32Array; clear: Uint32Array };
    hidden: ReadonlySet<number>;
  } | null = null;
  let cloud: Three.Points | null = null;

  const drop = () => {
    for (const o of [shown?.solid, shown?.clear, shown?.edges, cloud]) {
      if (!o) continue;
      o.geometry.dispose();
      o.removeFromParent();
    }
    shown = null;
    cloud = null;
  };

  /** Fills the buffers from the mesh, without the hidden elements. See-through triangles are drawn after the solid ones. */
  const fill = () => {
    if (!shown) return;
    const { mesh, hidden } = shown;
    const n = mesh.triElement.length;
    const solid: number[] = [];
    const clear: number[] = [];
    for (let t = 0; t < n; t++) {
      if (hidden.size && hidden.has(mesh.triElement[t])) continue;
      (mesh.triColor[t * 4 + 3] < 250 ? clear : solid).push(t);
    }
    shown.order = { solid: Uint32Array.from(solid), clear: Uint32Array.from(clear) };
    for (const k of ['solid', 'clear'] as const) {
      const order = shown.order[k];
      const xyz = new Float32Array(order.length * 9);
      for (let i = 0; i < order.length; i++)
        for (let c = 0; c < 3; c++) {
          const v = mesh.indices ? mesh.indices[order[i] * 3 + c] : order[i] * 3 + c;
          xyz[i * 9 + c * 3] = mesh.positions[v * 3];
          xyz[i * 9 + c * 3 + 1] = mesh.positions[v * 3 + 1];
          xyz[i * 9 + c * 3 + 2] = mesh.positions[v * 3 + 2];
        }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(order.length * 9), 3, true));
      shown[k].geometry.dispose();
      shown[k].geometry = g;
      shown[k].visible = order.length > 0;
    }
    recolor();
  };
  const linear = Uint8Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    return Math.round((c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * 255);
  });
  const recolor = () => {
    if (!shown) return;
    for (const k of ['solid', 'clear'] as const) {
      const order = shown.order[k];
      const a = shown[k].geometry.getAttribute('color') as Three.BufferAttribute;
      const c = a.array as Uint8Array;
      for (let i = 0; i < order.length; i++)
        for (let j = 0; j < 9; j++)
          c[i * 9 + j] = linear[shown.mesh.triColor[order[i] * 4 + (j % 3)]];
      a.needsUpdate = true;
    }
    redraw();
  };

  const show = (mesh: ViewMesh, withEdges: boolean) => {
    drop();
    const solid = new THREE.Mesh(new THREE.BufferGeometry(), material);
    const clear = new THREE.Mesh(new THREE.BufferGeometry(), glass);
    clear.renderOrder = 1;
    const empty = new Uint32Array(0);
    shown = {
      mesh,
      solid,
      clear,
      edges: withEdges ? edgesOf(THREE, mesh, edgeMaterial) : null,
      order: { solid: empty, clear: empty },
      hidden: new Set(),
    };
    root.add(solid, clear);
    if (shown.edges) root.add(shown.edges);
    fill();
    size = boundsOf(mesh.positions);
  };

  const ray = new THREE.Raycaster();
  const view: SpatialView = {
    THREE,
    scene,
    canvas,
    setModel: (m) => show(m, true),
    setMesh: (m) => show(m, false),
    setScan(scan) {
      drop();
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(scan.positions, 3));
      const n = scan.positions.length;
      const colors = new Uint8Array(n);
      const { min, max } = scan.bounds;
      for (let i = 0; i < n; i++) {
        // Without colour of its own, a scan is shaded by height.
        const h = (scan.positions[i - (i % 3) + 2] - min[2]) / Math.max(0.01, max[2] - min[2]);
        colors[i] = linear[scan.colors ? scan.colors[i] : 70 + Math.round(h * 130)];
      }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
      cloud = new THREE.Points(g, dots);
      root.add(cloud);
      size = scan.bounds;
      redraw();
    },
    setTriangleColors(rgba) {
      if (!shown || rgba.length !== shown.mesh.triColor.length)
        throw new RangeError('setTriangleColors: four bytes for every triangle on show');
      const before = shown.mesh.triColor;
      let moved = false;
      for (let i = 3; i < rgba.length && !moved; i += 4) moved = rgba[i] < 250 !== before[i] < 250;
      shown.mesh = { ...shown.mesh, triColor: rgba };
      if (moved) fill();
      else recolor();
    },
    setHidden(elements) {
      if (!shown) return;
      shown.hidden = elements;
      if (shown.edges) shown.edges.visible = elements.size === 0;
      fill();
    },
    setClip(p) {
      if (p) {
        plane.setFromNormalAndCoplanarPoint(
          new THREE.Vector3(...p.normal).normalize(),
          new THREE.Vector3(...p.point),
        );
      }
      clip = p ? [plane] : [];
      renderer.clippingPlanes = [];
      renderer.localClippingEnabled = true;
      for (const m of [material, glass, dots, edgeMaterial]) {
        m.clippingPlanes = clip;
        m.needsUpdate = true;
      }
      redraw();
    },
    pick(x, y) {
      if (!shown) return null;
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(
        new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2),
        camera,
      );
      let best: (ViewHit & { distance: number }) | null = null;
      for (const k of ['solid', 'clear'] as const) {
        for (const h of ray.intersectObject(shown[k], false)) {
          if (best && h.distance >= best.distance) break;
          if (clip.some((c) => c.distanceToPoint(h.point) < 0)) continue;
          const triangle = shown.order[k][h.faceIndex ?? 0];
          best = {
            element: shown.mesh.triElement[triangle],
            triangle,
            point: h.point.toArray() as Vec3,
            distance: h.distance,
          };
          break;
        }
      }
      return best && { element: best.element, triangle: best.triangle, point: best.point };
    },
    fit(b, { from, margin = 1.12 } = {}) {
      const center = new THREE.Vector3(...(b.min.map((v, i) => (v + b.max[i]) / 2) as Vec3));
      const dir = from
        ? new THREE.Vector3(...from).normalize()
        : camera.position.clone().sub(controls.target).normalize();
      // Far enough for every corner of the box to be in the picture.
      const back = dir.clone().negate();
      const right = new THREE.Vector3().crossVectors(back, camera.up);
      if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
      right.normalize();
      const up = new THREE.Vector3().crossVectors(right, back).normalize();
      const tanV = Math.tan((camera.fov * Math.PI) / 360) / margin;
      const tanH = tanV * camera.aspect;
      let distance = 0.5;
      for (let i = 0; i < 8; i++) {
        const p = new THREE.Vector3(
          i & 1 ? b.max[0] : b.min[0],
          i & 2 ? b.max[1] : b.min[1],
          i & 4 ? b.max[2] : b.min[2],
        ).sub(center);
        const depth = p.dot(dir);
        distance = Math.max(
          distance,
          Math.abs(p.dot(right)) / tanH + depth,
          Math.abs(p.dot(up)) / tanV + depth,
        );
      }
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(dir, distance);
      controls.update();
      redraw();
    },
    look(position, target) {
      camera.position.set(...position);
      controls.target.set(...target);
      controls.update();
      redraw();
    },
    camera() {
      camera.updateMatrixWorld();
      const direction = camera.getWorldDirection(new THREE.Vector3());
      const up = new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorld);
      return {
        position: camera.position.toArray() as Vec3,
        direction: direction.toArray() as Vec3,
        up: up.toArray() as Vec3,
        fov: camera.fov,
      };
    },
    redraw,
    snapshot({ width, height }) {
      const ratio = renderer.getPixelRatio();
      const aspect = camera.aspect;
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      clipDistances();
      renderer.render(root, camera);
      const url = canvas.toDataURL('image/png'); // read in the same task, before the buffer is cleared
      renderer.setPixelRatio(ratio);
      camera.aspect = aspect;
      resize();
      draw();
      return url;
    },
    dispose() {
      alive = false;
      cancelAnimationFrame(frame);
      watcher.disconnect();
      dark.removeEventListener('change', paint);
      removeEventListener('s3:themechange', paint);
      drop();
      controls.dispose();
      for (const m of [material, glass, dots, edgeMaterial]) m.dispose();
      renderer.dispose();
      canvas.remove();
      probe.remove();
    },
  };
  paint();
  resize();
  return view;
}

export function boundsOf(xyz: ArrayLike<number>): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < xyz.length; i++) {
    const a = i % 3;
    if (xyz[i] < min[a]) min[a] = xyz[i];
    if (xyz[i] > max[a]) max[a] = xyz[i];
  }
  return { min, max };
}

/** Lines where two surfaces of one element meet at an angle, and along open edges. Skipped for very large models. */
function edgesOf(
  THREE: typeof Three,
  mesh: ViewMesh,
  material: Three.LineBasicMaterial,
): Three.LineSegments | null {
  const n = mesh.triElement.length;
  if (n > 1_500_000 || !mesh.indices) return null;
  const { positions: p, indices } = mesh;
  const lines: number[] = [];
  const seen = new Map<string, { normal: Vec3; a: number; b: number } | null>();
  const key = (v: number) =>
    `${Math.round(p[v * 3] * 1000)},${Math.round(p[v * 3 + 1] * 1000)},${Math.round(p[v * 3 + 2] * 1000)}`;
  const line = (a: number, b: number) =>
    lines.push(p[a * 3], p[a * 3 + 1], p[a * 3 + 2], p[b * 3], p[b * 3 + 1], p[b * 3 + 2]);
  const flush = () => {
    for (const e of seen.values()) if (e) line(e.a, e.b);
    seen.clear();
  };
  for (let t = 0; t < n; t++) {
    if (t && mesh.triElement[t] !== mesh.triElement[t - 1]) flush();
    const [a, b, c] = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]];
    const u = [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]);
    const w = [0, 1, 2].map((k) => p[c * 3 + k] - p[a * 3 + k]);
    const normal: Vec3 = [
      u[1] * w[2] - u[2] * w[1],
      u[2] * w[0] - u[0] * w[2],
      u[0] * w[1] - u[1] * w[0],
    ];
    const l = Math.hypot(...normal);
    if (l < 1e-9) continue;
    for (let k = 0; k < 3; k++) normal[k] /= l;
    const names = [key(a), key(b), key(c)];
    for (const [i, j, x, y] of [
      [0, 1, a, b],
      [1, 2, b, c],
      [2, 0, c, a],
    ] as const) {
      const id = names[i] < names[j] ? `${names[i]}|${names[j]}` : `${names[j]}|${names[i]}`;
      const other = seen.get(id);
      if (other === undefined) seen.set(id, { normal, a: x, b: y });
      else if (other) {
        const dot = Math.abs(
          other.normal[0] * normal[0] + other.normal[1] * normal[1] + other.normal[2] * normal[2],
        );
        if (dot < 0.94) line(x, y); // more than 20°
        seen.set(id, null);
      }
    }
  }
  flush();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lines), 3));
  return new THREE.LineSegments(g, material);
}
