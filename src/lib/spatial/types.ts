/**
 * What the lab's browser tools (Passage, Blind Spots) share: a building model or a scan as plain typed arrays.
 *
 * - Metres, Z up, right-handed, whatever the file used.
 * - Positions are relative to `origin`, a float64 point in the file's own coordinates (metres, Z up). Bridges and sites
 *   are often in map coordinates, where float32 alone would lose millimetres.
 * - Nothing here is a three.js object, so everything can be transferred to a worker.
 */

/** The files that `openSpatial` reads, for `<input type="file" accept>`. */
export const ACCEPT = '.ifc,.las,.laz,.ply,.obj,.stl,.glb';

export type Vec3 = [number, number, number];

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

/** One step of the path from the project down to an element, such as IfcBuilding or IfcBridgePart. */
export interface Container {
  ifcClass: string;
  name: string;
}

export interface SpatialElement {
  /** STEP id in an IFC file; the element's own index in a mesh file or the sample. */
  expressId: number;
  /** The 22-character IFC GUID, or '' when the file has none. BCF needs it. */
  guid: string;
  /** As the file writes it, in the usual capitals: IfcWallStandardCase, IfcBeam. 'Mesh' for a mesh file. */
  ifcClass: string;
  name: string;
  typeName: string;
  predefinedType: string;
  /** The authoring tool's own number for it, if any. */
  tag: string;
  /** From the project down, for example IfcSite, IfcBridge, IfcBridgePart. The element itself isn't in it. */
  path: Container[];
  /** Index into `storeys`, or -1. */
  storey: number;
  /** Terrain and site surfaces: kept, but flagged, so that each tool decides. */
  terrain: boolean;
  /** The element's triangles are contiguous: `firstTriangle` … `firstTriangle + triangleCount`. */
  firstTriangle: number;
  triangleCount: number;
  /** Facts from the file that a tool may need. A missing key means that the file doesn't say. */
  facts: ElementFacts;
}

export interface ElementFacts {
  loadBearing?: boolean;
  isExternal?: boolean;
  /** Doors and windows: overall size in metres. */
  width?: number;
  height?: number;
}

export interface Storey {
  expressId: number;
  guid: string;
  name: string;
  /** Height of the storey, relative to `origin` like every position. */
  z: number;
}

/** A room: its floor area as triangles in plan, xy pairs, relative to `origin`. */
export interface Space {
  expressId: number;
  guid: string;
  name: string;
  longName: string;
  storey: number;
  /** x0 y0 x1 y1 x2 y2 per triangle. */
  footprint: Float32Array;
  zMin: number;
  zMax: number;
}

export type ModelFormat = 'ifc' | 'obj' | 'ply' | 'stl' | 'glb' | 'sample';

export interface SpatialModel {
  kind: 'model';
  /** The file's name, or the sample's. */
  name: string;
  format: ModelFormat;
  /** IFC schema as written in the file, for example IFC4X3_ADD2. '' for a mesh file. */
  schema: string;
  origin: Vec3;
  bounds: Bounds;
  /** xyz per vertex, relative to `origin`. Openings are already cut. */
  positions: Float32Array;
  indices: Uint32Array;
  /** Index into `elements`, one per triangle. */
  triElement: Uint32Array;
  /** The file's own colour, rgba per triangle. Alpha 255 is opaque. */
  triColor: Uint8Array;
  elements: SpatialElement[];
  storeys: Storey[];
  spaces: Space[];
  /** How the file was read when it doesn't say its unit and which way is up. The visitor may have to correct it. */
  read?: { unit: Unit; up: Up };
  /** Plain sentences for the visitor, for example that some elements had no geometry. */
  warnings: string[];
}

export interface SpatialScan {
  kind: 'scan';
  name: string;
  format: 'las' | 'laz' | 'ply';
  origin: Vec3;
  bounds: Bounds;
  /** xyz per point, relative to `origin`, thinned to one point per grid cell of `spacing`. */
  positions: Float32Array;
  /** rgb per point, when the file has colour. */
  colors: Uint8Array | null;
  /** LAS class code per point, when the file has any that isn't 0 or 1. */
  classes: Uint8Array | null;
  /** Points in the file, before thinning. */
  sourceCount: number;
  /** Grid size used for thinning, in metres. */
  spacing: number;
  /** As for a model. */
  read?: { unit: Unit; up: Up };
  warnings: string[];
}

export type Spatial = SpatialModel | SpatialScan;

export interface Progress {
  /** What is happening, as a short phrase for the visitor: "Reading the model". */
  stage: string;
  /** 0–1, or null when it can't be known. */
  ratio: number | null;
}

/** An error whose message is written for the visitor. */
export class SpatialError extends Error {}

export interface OpenOptions {
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
  /** Grid size for thinning a scan, in metres. Default 0.02. */
  spacing?: number;
  /** For OBJ, STL and PLY, which don't say either: the unit, guessed when it is left out, and the axis that points up. */
  unit?: Unit;
  up?: Up;
}

/** The units a file without one can be in, and their length in metres. */
export const UNITS = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 } as const;
export type Unit = keyof typeof UNITS;
/** Which way is up in the file. */
export type Up = 'z' | 'y';

/** Every buffer of a model or a scan, for a postMessage transfer list. */
export const transferables = (s: Spatial): ArrayBuffer[] => {
  const views: (ArrayBufferView | null)[] =
    s.kind === 'model'
      ? [s.positions, s.indices, s.triElement, s.triColor, ...s.spaces.map((x) => x.footprint)]
      : [s.positions, s.colors, s.classes];
  return [...new Set(views.flatMap((v) => (v ? [v.buffer as ArrayBuffer] : [])))];
};
