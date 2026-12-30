/**
 * Reads an IFC model with web-ifc (WebAssembly). It keeps every class that has a shape. Rooms come back as spaces, and
 * openings are already cut out of their walls.
 */
import {
  IFCDOOR,
  IFCGEOGRAPHICELEMENT,
  IFCPROJECT,
  IFCPROPERTYSET,
  IFCRELAGGREGATES,
  IFCRELCONTAINEDINSPATIALSTRUCTURE,
  IFCRELDEFINESBYPROPERTIES,
  IFCRELDEFINESBYTYPE,
  IFCRELNESTS,
  IFCSITE,
  IFCSPACE,
  IFCWINDOW,
  type FlatMesh,
  type IfcAPI,
} from 'web-ifc';
import {
  SpatialError,
  type Container,
  type ElementFacts,
  type Progress,
  type SpatialElement,
  type SpatialModel,
  type Space,
  type Storey,
} from '../types.ts';
import { ModelBuilder } from './build.ts';

/** A line of the file as web-ifc gives it: values are wrapped, references carry the id of their target. */
type Line = Record<string, unknown> & { expressID: number; type: number };

const unwrap = (v: unknown): unknown =>
  v && typeof v === 'object' && 'value' in v ? (v as { value: unknown }).value : v;
const text = (v: unknown): string => {
  const s = unwrap(v);
  return typeof s === 'string' ? s : '';
};
const num = (v: unknown): number | undefined => {
  const n = unwrap(v);
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const ref = (v: unknown): number | undefined => num(v);
const refs = (v: unknown): number[] =>
  Array.isArray(v) ? v.flatMap((x) => ref(x) ?? []) : [ref(v)].flatMap((x) => x ?? []);
/** IFCBOOLEAN comes through as true, 'T' or '.T.', depending on the schema. */
const bool = (v: unknown): boolean | undefined => {
  const b = unwrap(v);
  if (typeof b === 'boolean') return b;
  if (typeof b === 'string' && /^\.?[TF]\.?$/i.test(b)) return /T/i.test(b);
  return undefined;
};

const defined = (s: string) => (s === 'NOTDEFINED' ? '' : s);

const PREFIX: Record<string, number> = {
  KILO: 1e3,
  DECI: 1e-1,
  CENTI: 1e-2,
  MILLI: 1e-3,
};

/** IFCWALLSTANDARDCASE, or IfcWallStandardCase, as the usual IfcWallStandardCase. */
const className = (api: IfcAPI, code: number) => api.GetNameFromTypeCode(code) || 'IfcElement';

export function readIfc(
  api: IfcAPI,
  bytes: Uint8Array,
  name: string,
  onProgress: (p: Progress) => void = () => {},
): SpatialModel {
  onProgress({ stage: 'Reading the model', ratio: null });
  let id: number;
  try {
    id = api.OpenModel(bytes);
  } catch {
    id = -1;
  }
  if (id < 0) throw new SpatialError('This file could not be read as an IFC model.');
  try {
    return read(api, id, name, onProgress);
  } finally {
    api.CloseModel(id);
  }
}

function read(
  api: IfcAPI,
  id: number,
  name: string,
  onProgress: (p: Progress) => void,
): SpatialModel {
  const line = (n: number): Line | undefined => {
    try {
      return (api.GetLine(id, n) as Line) ?? undefined;
    } catch {
      return undefined;
    }
  };
  const idsOf = (type: number): number[] => {
    const v = api.GetLineIDsWithType(id, type);
    return Array.from({ length: v.size() }, (_, i) => v.get(i));
  };

  const unit = lengthUnit(line, idsOf);

  // Who contains whom, and which type an element has.
  const parent = new Map<number, number>();
  for (const [type, whole, parts] of [
    [IFCRELAGGREGATES, 'RelatingObject', 'RelatedObjects'],
    [IFCRELNESTS, 'RelatingObject', 'RelatedObjects'],
    [IFCRELCONTAINEDINSPATIALSTRUCTURE, 'RelatingStructure', 'RelatedElements'],
  ] as const) {
    for (const n of idsOf(type)) {
      const l = line(n);
      const w = ref(l?.[whole]);
      if (w === undefined) continue;
      for (const p of refs(l?.[parts])) if (!parent.has(p)) parent.set(p, w);
    }
  }
  const typeOf = new Map<number, number>();
  for (const n of idsOf(IFCRELDEFINESBYTYPE)) {
    const l = line(n);
    const t = ref(l?.RelatingType);
    if (t !== undefined) for (const p of refs(l?.RelatedObjects)) typeOf.set(p, t);
  }
  const facts = commonFacts(line, idsOf);

  const storeyIds = new Map<number, number>();
  const storeys: Storey[] = [];
  const containers = new Map<number, Container & { type: string }>();
  const container = (n: number) => {
    let c = containers.get(n);
    if (!c) {
      const l = line(n);
      const type = l ? className(api, l.type) : 'IfcElement';
      c = { ifcClass: type, name: text(l?.LongName) || text(l?.Name), type };
      if (type === 'IfcBuildingStorey') {
        c.name = text(l?.Name) || text(l?.LongName);
        storeyIds.set(n, storeys.length);
        storeys.push({
          expressId: n,
          guid: text(l?.GlobalId),
          name: c.name,
          z: (num(l?.Elevation) ?? 0) * unit,
        });
      }
      containers.set(n, c);
    }
    return c;
  };
  /** The path from the project down, and the storey on it. */
  const place = (n: number): { path: Container[]; storey: number } => {
    const path: Container[] = [];
    let storey = -1;
    const seen = new Set<number>();
    for (let p = parent.get(n); p !== undefined && !seen.has(p); p = parent.get(p)) {
      seen.add(p);
      const c = container(p);
      path.unshift({ ifcClass: c.ifcClass, name: c.name });
      if (storey < 0) storey = storeyIds.get(p) ?? -1;
    }
    return { path, storey };
  };

  const builder = new ModelBuilder();
  const elements: SpatialElement[] = [];
  const types = new Map<number, { name: string; predefined: string }>();
  let broken = 0;

  api.StreamAllMeshes(id, (mesh, index, total) => {
    if (index % 200 === 0)
      onProgress({ stage: 'Building the shapes', ratio: total ? index / total : null });
    const first = builder.triangles;
    const element = elements.length;
    try {
      addShapes(api, id, mesh, (points, tris, rgba) => builder.add(element, points, tris, rgba));
    } catch {
      broken++;
    }
    const count = builder.triangles - first;
    if (!count) return;
    const l = line(mesh.expressID);
    const type = typeOf.get(mesh.expressID);
    if (type !== undefined && !types.has(type)) {
      const t = line(type);
      types.set(type, { name: text(t?.Name), predefined: text(t?.PredefinedType) });
    }
    const t = type === undefined ? undefined : types.get(type);
    const f: ElementFacts = { ...facts.get(type ?? -1), ...facts.get(mesh.expressID) };
    if (l && (l.type === IFCDOOR || l.type === IFCWINDOW)) {
      const w = num(l.OverallWidth);
      const h = num(l.OverallHeight);
      if (w) f.width = w * unit;
      if (h) f.height = h * unit;
    }
    elements.push({
      expressId: mesh.expressID,
      guid: text(l?.GlobalId),
      ifcClass: l ? className(api, l.type) : 'IfcElement',
      name: text(l?.Name),
      typeName: t?.name || text(l?.ObjectType),
      predefinedType: defined(text(l?.PredefinedType)) || defined(t?.predefined ?? ''),
      tag: text(l?.Tag),
      ...place(mesh.expressID),
      terrain: l?.type === IFCSITE || l?.type === IFCGEOGRAPHICELEMENT,
      firstTriangle: first,
      triangleCount: count,
      facts: f,
    });
  });
  if (!elements.length)
    throw new SpatialError(
      'This IFC file has no shapes in it. Export it again with geometry, for example as a Reference View.',
    );

  onProgress({ stage: 'Finding the rooms', ratio: null });
  const rooms: { points: number[]; zMin: number; zMax: number; n: number }[] = [];
  api.StreamAllMeshesWithTypes(id, [IFCSPACE], (mesh) => {
    const points: number[] = [];
    let zMin = Infinity;
    let zMax = -Infinity;
    const all: [ArrayLike<number>, ArrayLike<number>][] = [];
    try {
      addShapes(api, id, mesh, (p, t) => {
        all.push([p, t]);
        for (let i = 2; i < p.length; i += 3) {
          zMin = Math.min(zMin, p[i]);
          zMax = Math.max(zMax, p[i]);
        }
      });
    } catch {
      return;
    }
    // The floor of the room is every flat triangle at its bottom.
    for (const [p, t] of all)
      for (let i = 0; i < t.length; i += 3) {
        const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3];
        if (Math.max(p[a + 2], p[b + 2], p[c + 2]) > zMin + 0.05) continue;
        points.push(p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1]);
      }
    if (points.length) rooms.push({ points, zMin, zMax, n: mesh.expressID });
  });

  const warnings: string[] = [];
  if (broken)
    warnings.push(
      broken === 1
        ? 'One element has a shape that could not be read, so it is missing here.'
        : `${broken} elements have shapes that could not be read, so they are missing here.`,
    );
  const model = builder.finish({
    name,
    format: 'ifc',
    schema: api.GetModelSchema(id) ?? '',
    elements,
    storeys,
    warnings,
  });
  const [ox, oy, oz] = model.origin;
  // A storey's elevation is measured from the building's own zero, which can be raised or lowered as a whole.
  const lift = storeyLift(storeys, elements, model, oz);
  for (const s of storeys) s.z += lift - oz;
  model.spaces = rooms.map((r): Space => {
    const l = line(r.n);
    return {
      expressId: r.n,
      guid: text(l?.GlobalId),
      name: text(l?.Name),
      longName: text(l?.LongName),
      storey: place(r.n).storey,
      footprint: Float32Array.from(r.points, (v, i) => v - (i % 2 ? oy : ox)),
      zMin: r.zMin - oz,
      zMax: r.zMax - oz,
    };
  });
  return model;
}

/** Hands over each shape of a mesh in metres, Z up. web-ifc gives metres with Y up. */
function addShapes(
  api: IfcAPI,
  id: number,
  mesh: FlatMesh,
  give: (points: Float64Array, tris: Uint32Array, rgba: number[]) => void,
) {
  for (let i = 0; i < mesh.geometries.size(); i++) {
    const placed = mesh.geometries.get(i);
    if (placed.geomType) continue; // lines and points
    const g = api.GetGeometry(id, placed.geometryExpressID);
    const v = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
    const t = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
    const m = placed.flatTransformation;
    const points = new Float64Array(v.length / 2);
    for (let k = 0, o = 0; k < v.length; k += 6, o += 3) {
      const [x, y, z] = [v[k], v[k + 1], v[k + 2]];
      points[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
      points[o + 1] = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
      points[o + 2] = m[1] * x + m[5] * y + m[9] * z + m[13];
    }
    const { x, y, z, w } = placed.color;
    give(
      points,
      t.slice(),
      [x, y, z, w].map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255)),
    );
    (g as unknown as { delete?: () => void }).delete?.();
  }
}

/** Metres per unit of length in the file's attributes (shapes already come in metres). */
function lengthUnit(line: (n: number) => Line | undefined, idsOf: (t: number) => number[]): number {
  const project = idsOf(IFCPROJECT).map(line)[0];
  const assignment = line(ref(project?.UnitsInContext) ?? -1);
  for (const n of refs(assignment?.Units)) {
    const u = line(n);
    if (text(u?.UnitType) !== 'LENGTHUNIT') continue;
    if (u && 'ConversionFactor' in u) {
      // Feet and inches: a factor times an SI unit.
      const factor = line(ref(u.ConversionFactor) ?? -1);
      const base = line(ref(factor?.UnitComponent) ?? -1);
      return (num(factor?.ValueComponent) ?? 1) * (PREFIX[text(base?.Prefix)] ?? 1);
    }
    return PREFIX[text(u?.Prefix)] ?? 1;
  }
  return 1;
}

/** LoadBearing and IsExternal, from the common property sets of elements and types. */
function commonFacts(line: (n: number) => Line | undefined, idsOf: (t: number) => number[]) {
  const sets = new Map<number, ElementFacts>();
  for (const n of idsOf(IFCPROPERTYSET)) {
    const l = line(n);
    if (!/^Pset_\w+Common$/.test(text(l?.Name))) continue;
    const f: ElementFacts = {};
    for (const p of refs(l?.HasProperties)) {
      const q = line(p);
      const key = text(q?.Name);
      const value = bool(q?.NominalValue);
      if (value === undefined) continue;
      if (key === 'LoadBearing') f.loadBearing = value;
      if (key === 'IsExternal') f.isExternal = value;
    }
    if (Object.keys(f).length) sets.set(n, f);
  }
  const facts = new Map<number, ElementFacts>();
  const give = (to: number, set: number) => {
    const f = sets.get(set);
    if (f) facts.set(to, { ...facts.get(to), ...f });
  };
  for (const n of idsOf(IFCRELDEFINESBYPROPERTIES)) {
    const l = line(n);
    for (const set of refs(l?.RelatingPropertyDefinition))
      if (sets.has(set)) for (const o of refs(l?.RelatedObjects)) give(o, set);
  }
  // A type lists its own property sets.
  const seen = new Set<number>();
  for (const n of idsOf(IFCRELDEFINESBYTYPE)) {
    const type = ref(line(n)?.RelatingType);
    if (type === undefined || seen.has(type)) continue;
    seen.add(type);
    for (const set of refs(line(type)?.HasPropertySets)) give(type, set);
  }
  return facts;
}

/**
 * Storey elevations are relative to the building, which may itself stand at a height. The slabs show by how much:
 * the most common distance between a storey and the lowest slab or wall that it contains.
 */
function storeyLift(
  storeys: Storey[],
  elements: SpatialElement[],
  model: SpatialModel,
  oz: number,
) {
  const votes = new Map<number, number>();
  for (const e of elements) {
    if (e.storey < 0 || !/^IfcWall/.test(e.ifcClass)) continue;
    let low = Infinity;
    for (let t = e.firstTriangle * 3; t < (e.firstTriangle + e.triangleCount) * 3; t++)
      low = Math.min(low, model.positions[model.indices[t] * 3 + 2]);
    const d = Math.round((low + oz - storeys[e.storey].z) * 10) / 10;
    votes.set(d, (votes.get(d) ?? 0) + 1);
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  return best && Math.abs(best[0]) > 1 ? best[0] : 0;
}
