/** From the shared file reader's model or scan to what the analysis takes in. */
import type { SpatialElement, SpatialModel } from '../spatial/types.ts';
import { groundIn, type Ground } from './ground.ts';
import type { Cloud } from './levels.ts';
import type { Sink } from './pools.ts';
import { reliefOf, type Relief } from './relief.ts';
import type { MeshInput, PartInfo, Role, Vec } from './types.ts';

/** A room, to say where water gets in. */
export interface Room {
  name: string;
  /** Its floor area: x0 y0 x1 y1 x2 y2 per triangle. */
  floor: Float32Array;
  zMin: number;
  zMax: number;
}

export interface Prepared {
  input: MeshInput;
  /** Null for a scan, which ends where it ends. */
  ground: Ground | null;
  rooms: Room[];
  left?: Left;
  /** For a scan: where water gets away out of sight, and what the surface is like that was made from the points. */
  sinks?: readonly Sink[];
  scan?: ScanFacts;
}
export type ScanFacts = Omit<Relief, 'input' | 'sinks'>;
/** Parts that the rain passes here as if they weren't there. */
export interface Left {
  /** By their class: what they are called together, and how many there are. */
  sorts: Map<string, number>;
  /** The names of plants, people and vehicles that have no class of their own. */
  named: string[];
}

/** Not built, only drawn or noted. */
const UNBUILT =
  /^Ifc(Space|Opening|Virtual|Annotation|Grid|Alignment|Referent|Positioning|Port|Distribution.*Port|Occupant|Actor)/;
/** Nothing that rain runs over: cast into concrete, or not a part of the structure. */
const LEAVE: readonly [RegExp, string][] = [
  [/^Ifc(Reinforc|Tendon)/, 'reinforcement'],
  [/^Ifc(Furni|SystemFurniture)/, 'furniture'],
  [/^IfcTransportElement/, 'lifts and escalators'],
  [/^IfcVehicle/, 'vehicles'],
  [/^Ifc(Lamp|LightFixture|Sensor|Outlet)/, 'lamps, sensors and sockets'],
];
/** Classes that say nothing about what a part is. Only there, its name decides, because a car park deck is not a car. */
const UNSAID = /^(Mesh|IfcBuildingElementProxy|IfcGeographicElement|)$/;
const PLANT =
  /\b(trees?|shrubs?|hedges?|\w*baum|strauch|hecke|arbre|[aá]rbol|persons?|people|cars?|vehicles?|auto|bikes?|bicycles?|fahrrad|vélo)\b/i;
/** Something built for them, such as a tree grate, a bike shed or the ramp of a car park. */
const BUILT =
  /\b(park\w*|port|deck|ramp|sheds?|shelter|house|hut|roof|canopy|slab|walls?|floor|doors?|gates?|barrier|rail\w*|racks?|stands?|stor(e|age)|garage|workshop|wash|lift|platform|grates?|grille|pit|guard|planter|box|columns?|support|bridge|path|lane|road|way|abri|dach|haus|st[aä]nder|stellpl\w*)\b/i;
const SOIL = /^Ifc(Site|GeographicElement|Geotechnic|Geomodel|Geoslice|\w*Stratum|Earthworks)/;
/** Terrain that was exported without its class, by the name that programs give it. */
const SOIL_NAME =
  /^(oberfläche|unterregion|gelände|topografie|topography|topo ?surface|toposolid|terrain|sub-?region|surface|ground)\s*(:|\d|$)/i;
/** The same for the objects of a mesh file, where "Surface 12" can be anything. */
const SOIL_OBJECT = /^(terrain|topo\w*|gelände|ground)\s*(:|\d|$)/i;
/** Roof outlets, gullies and scuppers, in the languages that such models are mostly named in. */
const DRAIN =
  /ROOFDRAIN|FLOORTRAP|FLOORWASTE|GULLY|\bdrains?\b(?! ?(mat|board|layer|sheet|cover|rock|gravel))|\b(roof|deck|floor|balcony|area|scupper|trench|channel) ?outlets?\b|\brain ?water outlet|\bscupper|\bgull(y|ies)\b|(dach|boden|balkon|attika|flachdach|hof)(ab|ein)lauf|\bgully|wasserspeier|\bavaloir|\bsumidero/i;
const PIPE = /\b(pipe|segment|fitting|insulation|rohr)\b/i;
const GUTTER =
  /\bGUTTER\b|\brain ?water(?! ?(tank|butt|barrel|cistern|stor|harvest))|\b(roof |rain ?water |box )?gutters?\b|\bdown ?(pipe|spout)s?\b|dachrinne|regenrinne|kastenrinne|fallrohr|regenfallrohr|goutti[eè]re|canal[oó]n/i;
const KERB = /^Ifc(Kerb|Pavement|Course|Road)|\b(kerb|curb)\b/i;
/** Roofs, floors and walls, which don't take water away because their name says "sloped to drain". */
const SHELL = /^Ifc(Roof|Slab|Wall|CurtainWall|Footing|Stair|Ramp|Door|Window)/;
const SHELL_NAME =
  /(^|[^p])roof|slab|floor|deck|wall|dach|decke|boden|wand|dak|vloer|toit|dalle|plancher|\bmur|cubierta|techo|losa|suelo|tetto|solaio/i;

/** What a part is called, with spaces for the underscores that some programs write, so that words end where they end. */
const labelOf = ({ name, typeName }: SpatialElement) => `${name} ${typeName}`.replaceAll('_', ' ');

const roleOf = (e: SpatialElement): Role | undefined => {
  if (e.terrain || SOIL.test(e.ifcClass)) return 'ground';
  if (UNSAID.test(e.ifcClass) && (e.ifcClass === 'Mesh' ? SOIL_OBJECT : SOIL_NAME).test(e.name))
    return 'ground';
  // What slopes "to drain" leads to one, but isn't one.
  const label = `${labelOf(e)} ${e.predefinedType}`.replace(/\bto drains?\b/gi, '');
  const says = (words: RegExp) =>
    words.test(label) && !(SHELL.test(e.ifcClass) && SHELL_NAME.test(label.replace(words, '')));
  if (says(DRAIN) && !PIPE.test(label)) return 'drain';
  if (says(GUTTER) && !KERB.test(`${e.ifcClass} ${label}`)) return 'gutter';
  return undefined;
};

/** Revit and others add their own number to every name: "Basic Wall:Brick 300:123456". Types may say that they are one. */
const plain = (name: string) =>
  name
    .replace(/[:\s_-]*\d{5,}$/, '')
    .replace(/\s+type$/i, '')
    .trim();

/** Why the rain passes a part: what it is called with others of its class, '' for its name, or null if it doesn't. */
const leftOut = (e: SpatialElement): string | null => {
  const sort = LEAVE.find(([cls]) => cls.test(e.ifcClass));
  if (sort) return sort[1];
  const label = labelOf(e);
  const plant =
    e.predefinedType === 'VEGETATION' ||
    (UNSAID.test(e.ifcClass) && PLANT.test(label) && !BUILT.test(label));
  return plant ? '' : null;
};

function fromModel(model: SpatialModel, left: Left): MeshInput {
  const { elements, triElement, indices, positions, origin } = model;
  const parts: PartInfo[] = elements.map((e) => {
    const role = roleOf(e);
    const name = plain(e.name) || plain(e.typeName);
    return {
      guid: e.guid,
      cls: e.ifcClass,
      name,
      type: plain(e.typeName) || name,
      ...(role && { role }),
    };
  });
  const keep = elements.map((e, i) => {
    if (UNBUILT.test(e.ifcClass)) return false;
    const why = leftOut(e);
    if (why === null) return true;
    if (e.triangleCount) {
      if (why) left.sorts.set(why, (left.sorts.get(why) ?? 0) + 1);
      else left.named.push(parts[i].name || 'without a name');
    }
    return false;
  });
  const kept: number[] = [];
  for (let t = 0; t < triElement.length; t++) if (keep[triElement[t]]) kept.push(t);
  const idx = new Uint32Array(kept.length * 3);
  const triPart = new Uint32Array(kept.length);
  kept.forEach((t, k) => {
    for (let c = 0; c < 3; c++) idx[k * 3 + c] = indices[t * 3 + c];
    triPart[k] = triElement[t];
  });
  return { positions, indices: idx, triPart, parts, origin };
}

const roomsOf = ({ spaces }: SpatialModel): Room[] =>
  spaces.map((s) => ({
    name: [...new Set([s.name, s.longName].map((n) => n.trim()).filter(Boolean))].join(' '),
    floor: s.footprint,
    zMin: s.zMin,
    zMax: s.zMax,
  }));

const joined = (a: Uint32Array, b: Uint32Array, shift: number) => {
  const out = new Uint32Array(a.length + b.length);
  out.set(a);
  for (let i = 0; i < b.length; i++) out[a.length + i] = b[i] + shift;
  return out;
};

/** The top of a scan. It is as fine on a phone as on a large computer, so that both find the same puddles. */
export function fromScan(scan: Cloud): Prepared {
  const { input, sinks, ...facts } = reliefOf(scan);
  return { input, sinks, ground: null, rooms: [], scan: facts };
}

/** One or more files of the same building, put together. The first one's origin counts. */
export function fromModels(models: SpatialModel[]): Prepared {
  const [first, ...others] = models;
  const left: Left = { sorts: new Map(), named: [] };
  const out: Prepared = {
    input: fromModel(first, left),
    ground: groundIn(
      models.map((model) => ({
        model,
        up: model.origin[2] - first.origin[2],
        soil: model.elements.map((e) => roleOf(e) === 'ground'),
      })),
    ),
    rooms: roomsOf(first),
    left,
  };
  for (const model of others) {
    const [dx, dy, dz] = model.origin.map((v, a) => v - first.origin[a]) as Vec;
    const more = fromModel(model, left);
    const vertices = out.input.positions.length / 3;
    const parts = out.input.parts.length;
    const positions = new Float32Array(out.input.positions.length + more.positions.length);
    positions.set(out.input.positions);
    for (let i = 0; i < more.positions.length; i++)
      positions[vertices * 3 + i] = more.positions[i] + [dx, dy, dz][i % 3];
    out.input = {
      positions,
      indices: joined(out.input.indices, more.indices, vertices),
      triPart: joined(out.input.triPart, more.triPart, parts),
      parts: [...out.input.parts, ...more.parts],
      origin: first.origin,
    };
    for (const r of roomsOf(model))
      out.rooms.push({
        ...r,
        floor: r.floor.map((v, i) => v + (i % 2 ? dy : dx)),
        zMin: r.zMin + dz,
        zMax: r.zMax + dz,
      });
  }
  return out;
}
