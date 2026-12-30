/**
 * Shared types for Rain Check. Everything here is plain data, so it can be posted to a worker and read by the tests.
 * Lengths are metres, z is up, and positions are relative to the model's `origin`.
 */
export type Vec = [number, number, number];

/** What water does when it reaches a part. Parts without a role are building or bridge: water runs over them. */
export type Role =
  /** Terrain: the end of the journey. */
  | 'ground'
  /** Roof outlets and gullies: they take the water away. */
  | 'drain'
  /** Gutters and downpipes: the same. */
  | 'gutter'
  /** Gutters, downpipes and outlets that the visitor added. */
  | 'added';

export interface PartInfo {
  /** IFC GlobalId, or '' for models without one. */
  guid: string;
  /** IFC class, such as IfcSlab; empty when the file has none. */
  cls: string;
  name: string;
  /** Name of its type, to put equal parts together in the results. */
  type: string;
  role?: Role;
  /** Added by the visitor, to try a fix: a piece of its own, or a new layer on a floor. */
  mine?: 'piece' | 'layer';
  /** The top of a scan: a sheet of squares of which only the upper side is a surface. */
  top?: Lattice;
}

/**
 * The squares that the top of a scan is made of, each cut into two triangles. A point is `x * cos + y * sin - u` along their
 * rows and `y * cos - x * sin - v` across them, metres.
 */
export interface Lattice {
  cos: number;
  sin: number;
  u: number;
  v: number;
  /** Side of a square. */
  side: number;
  /** Corners in a row. */
  columns: number;
}

/** Triangles with one part per triangle. */
export interface MeshInput {
  positions: Float32Array;
  indices: Uint32Array;
  /** Index into `parts`, one per triangle. */
  triPart: Uint32Array;
  parts: PartInfo[];
  origin: Vec;
}

export interface Rules {
  /** Gaps up to this wide are taken as sealed, metres. */
  gap: number;
  /** Water clings to the underside of a face that is steeper than this, in degrees from level. Below it, it drips. */
  cling: number;
  /** Water that falls closer than this to a wall ends up on the wall (NHBC 2025: a drip needs 40 mm). */
  clear: number;
  /** Height of the ground when the model has none, or null for the model's lowest point. */
  ground: number | null;
}

export const defaultRules: Rules = { gap: 0.01, cling: 10, clear: 0.04, ground: null };
