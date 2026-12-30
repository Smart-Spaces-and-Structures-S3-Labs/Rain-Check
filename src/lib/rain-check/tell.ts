/** Findings and ways of the water in words. */
import { NAMES, type Extent, type FixKind } from './fixes.ts';
import { DOORSTEP, type Ground } from './ground.ts';
import type { Left, ScanFacts } from './input.ts';
import { END, MOVE } from './paths.ts';
import type { Place } from './places.ts';
import { nameOf, type Finding } from './results.ts';
import { litres, say, size, squareMetres, type Per } from './scale.ts';
import type { PartInfo } from './types.ts';
import type { Ways } from './water.worker.ts';

export interface Told {
  title: string;
  /** Where: the part, and the one that the water gets to. */
  where: string;
  text: string;
  /** The number that matters most, when it isn't the amount of water. */
  figure?: string;
}

/** Waterproofing is no roof. */
const ROOF = /(^|[^p])roof|dach|toit|cubierta|techo/i;
const WALL = /wall|wand|fa[cç]ade|fassade|mur\b|\bmuro/i;
/** Whether the class or the name of a part has one of these words. */
const is = (words: RegExp, part?: PartInfo) =>
  part !== undefined && words.test(`${part.cls} ${part.name} ${part.type}`);

/** How deep water stands. In a scan, that is known to a few millimetres at best. */
const deep = ({ depth, spot }: Place) =>
  spot
    ? `about ${size(Math.max(1, Math.round(depth / 0.005)) * 0.005)} deep`
    : `${size(depth)} deep`;

/** One place in words. */
export function tell(p: Place, parts: readonly PartInfo[]): Told {
  const part = p.part < 0 ? 'Model' : nameOf(parts[p.part]);
  const onto = p.onto < 0 ? 'Ground' : nameOf(parts[p.onto]);
  const both = `${part} → ${onto}`;
  /** What the water runs down: bridges have piers and girders, not walls. */
  const wall = is(WALL, parts[p.onto]) ? 'wall' : 'side';
  switch (p.kind) {
    case 'inside':
      return {
        title: 'Water gets inside',
        where: p.room || part,
        text: 'It comes through an opening that nothing in the model closes.',
      };
    case 'stands':
      return {
        title: 'Water stands',
        where: p.spot ?? part,
        figure: deep(p),
        text: `${say(p.litres)} litres over ${squareMetres(p.area)} when full. ${
          p.spot
            ? 'It stays there, unless there is an outlet that the scan doesn’t show.'
            : p.sealed
              ? 'Nothing leads it away.'
              : `Only then does it run over, to ${onto}.`
        }`,
      };
    case 'down':
      return {
        title: `${is(ROOF, parts[p.part]) ? 'Roof water' : 'Water from above'} runs down the ${wall}`,
        where: both,
        text: `${squareMetres(p.area)} drain over ${p.length > 0.5 ? `${size(p.length)} of edge` : 'this edge'}, and nothing keeps the water off what is below.`,
      };
    case 'back':
      return {
        title: 'Water runs back under the edge',
        where: both,
        text: `The underside climbs outwards, so water follows it ${size(p.gap)} back instead of dripping off.`,
      };
    case 'close':
      return {
        title: `Edge stands out only ${size(p.gap)}`,
        where: both,
        text: `Its drops land on the ${wall} again. An edge needs 40\u00a0mm to keep them clear.`,
      };
    case 'opening':
      return {
        title: /door/i.test(p.onto < 0 ? '' : parts[p.onto].cls)
          ? 'Water runs onto a door'
          : 'Water runs onto a window',
        where: both,
        text: 'It comes from above and gets to the joint at the top.',
      };
    case 'bearing':
      return {
        title: 'Water runs onto a bearing',
        where: both,
        text: 'Bearings last longer when they stay dry.',
      };
    case 'pours':
      return {
        title: 'Water pours onto one spot',
        where: both,
        text: `${squareMetres(p.area)} drain over this point, and the water falls ${size(p.height)}.`,
      };
    case 'level':
      return {
        title: p.fall ? `Falls only 1 in ${Math.round(1 / p.fall)}` : 'No fall',
        where: part,
        figure: squareMetres(p.area),
        text: 'Finished flat roofs need at least 1 in 80 (BS 6229). With less, water leaves slowly and stands in every dent.',
      };
  }
}

/** What matters about a finding, all its places together. */
export const measure = ({ kind, places, litres: amount }: Finding, per: Per) =>
  kind === 'stands'
    ? // Of the place that gets the most water: the deepest one may be a pocket the size of a hand.
      deep(places[0].place)
    : kind === 'level'
      ? squareMetres(places.reduce((sum, p) => sum + p.place.area, 0))
      : litres(amount, per);

/** What became of the finding that a fix was tried on. `was` is without any fixes, `now` with all of them. */
export function tellChange(was: Finding | undefined, now: Finding | undefined, per: Per): string {
  const m = now && measure(now, per);
  if (!was)
    return `It came up with another fix, ${m ? `and is still there: ${m}` : 'and is gone now'}.`;
  const before = measure(was, per);
  const many = Math.max(was.places.length, now?.places.length ?? 0) > 1;
  const at = (f: Finding) => (many ? ` at ${f.places.length}` : '');
  const places = many ? (was.places.length > 1 ? ' places' : ' place') : '';
  const old = `${before[0].toUpperCase()}${before.slice(1)}${at(was)}${places} before`;
  if (!now) return `${old}, gone now.`;
  return m === before && at(was) === at(now)
    ? `Still ${m}${at(now)}${places}.`
    : `${old}, ${m}${at(now)} now.`;
}

/** Where the ground was taken to be in a file without terrain. */
export function tellGround({ by, storey, windows }: Ground): string[] {
  switch (by) {
    case 'terrain':
      return [];
    case 'visitor':
      return ['The ground is where you put it. What lies lower isn’t checked.'];
    case 'lowest':
      return [
        'This file has no terrain, so its lowest point counts as the ground. If a part of it is buried, set the height of the ground.',
      ];
    case 'storey':
      return [
        `This file has no terrain. The ground is taken to be ${size(DOORSTEP)} below ${storey ? `the storey “${storey}”` : 'the ground floor'}, and what lies lower isn’t checked.${
          windows
            ? ` ${windows === 1 ? 'One window lies' : `${windows} windows lie`} lower: set the height of the ground if that is wrong.`
            : ''
        }`,
      ];
  }
}

/** What the rain passes as if it weren't there. */
export function tellLeft({ sorts, named }: Left): string[] {
  const some = [...new Set(named)].slice(0, 3).map((n) => `“${n}”`);
  const count = (n: number) => n.toLocaleString('en-GB');
  return [
    ...(sorts.size
      ? [`Left out here: ${[...sorts].map(([what, n]) => `${what} (${count(n)})`).join(', ')}.`]
      : []),
    ...(named.length
      ? [
          `Left out as plants, people or vehicles, going by their names: ${named.length > some.length ? `${count(named.length)} parts, such as ` : ''}${some.join(', ')}.`,
        ]
      : []),
  ];
}

/** How the surface was made that stands for a scan, and what is missing from it. */
export function tellScan(facts: ScanFacts): string[] {
  const { cell, least, rough, narrow, area, bridged, strays } = facts;
  return [
    `Only the top of a scan counts here. Its heights are averages over ${size(cell)}, and what is narrower than ${size(narrow)} is left out, such as railings and posts.`,
    `Water counts as standing from a depth of ${size(least)}${
      rough.area > 0.02 * area
        ? `, or ${size(rough.least)} on ${squareMetres(rough.area)} where the scan is rougher: grass, stones, or two scans that don’t quite fit.`
        : '.'
    }`,
    ...(bridged > 0.02 * area
      ? [
          `${squareMetres(bridged)} without points were filled in from what is around them. A puddle only counts if the points show most of its edge.`,
        ]
      : []),
    ...(strays ? [`Stray points far away from all others were left out: ${strays}.`] : []),
  ];
}

/** A fix with its size: "Deeper eave, 500 mm". */
export const sizeOf = (kind: FixKind, by: number) =>
  kind === 'fall' ? `1 in ${Math.round(1 / by)}` : size(by);
export const tellFix = (kind: FixKind, by?: number) =>
  by ? `${NAMES[kind]}, ${sizeOf(kind, by)}` : NAMES[kind];

/** What a fix comes to, and how much water it takes away itself. */
export function tellExtent(
  kind: FixKind,
  { length, high, outlets, drains, others }: Extent,
  taken: number,
  per: Per,
): string {
  const n = outlets + drains;
  const second =
    per === 'hour' ? ` (${Number((taken / 3600).toPrecision(2))} litres a second)` : '';
  const amount = `${litres(taken, per)}${second}`;
  const takes = taken > 0 ? `It takes ${amount}.` : 'No water gets to it with this weather.';
  switch (kind) {
    case 'gutter':
      return `${size(length)} long. ${takes}`;
    case 'drip':
    case 'eave':
      return `${size(length)} long.`;
    case 'canopy':
      return '';
    case 'pipe':
      return takes;
    case 'outlet':
      return n > 1 ? `${n} outlets. Together they take ${amount}.` : takes;
    case 'fall': {
      const to = outlets
        ? `needs ${outlets > 1 ? `${outlets} new outlets` : 'a new outlet'}`
        : `leads the water to ${
            drains
              ? `the ${drains > 1 ? 'outlets that are' : 'outlet that is'} there`
              : others
                ? `your ${others > 1 ? 'outlets' : 'outlet'}`
                : 'the open edge'
          }`;
      const give =
        n && taken > 0 ? ` The ${n > 1 ? 'outlets take' : 'outlet takes'} ${amount}.` : '';
      return `It adds up to ${size(high)} on top of the floor and ${to}.${give}`;
    }
  }
}

const MOST = 7;
const ends: Record<number, string> = {
  [END.ground]: 'reaches the ground',
  [END.drain]: 'goes into an outlet',
  [END.gutter]: 'goes into a gutter',
  [END.added]: 'goes into your outlet',
  [END.stays]: 'stays there',
  [END.lost]: 'could not be followed any further',
  [END.indoors]: 'ends in a closed space',
};

/** Follows one drop: its points, and its way in words, to go on from "A drop" or "the water". */
export function followDrop(
  { paths, on, places }: Pick<Ways, 'paths' | 'on' | 'places'>,
  from: number,
  parts: readonly PartInfo[],
): { points: number[]; way: string } {
  const { x, y, z, next, kind } = paths;
  /** The top of a scan is all one part. */
  const scan = parts.some((p) => p.top);
  const points: number[] = [];
  const said: { what: 'over' | 'falls' | 'under'; part: number; long: number }[] = [];
  let end = -1;
  for (let i = from, k = 0; i >= 0 && k < 5000; i = next[i], k++) {
    points.push(i);
    end = i;
    const n = next[i];
    if (n < 0) break;
    const what = kind[i] === MOVE.fall ? 'falls' : kind[i] === MOVE.under ? 'under' : 'over';
    const long = Math.hypot(x[n] - x[i], y[n] - y[i], z[n] - z[i]);
    const part = what === 'falls' ? on[n] : on[i];
    const last = said.at(-1);
    if (last && last.what === what && last.part === part) last.long += long;
    else said.push({ what, part, long });
  }
  const last = said.at(-1);
  // Gutters and outlets that are parts have a name of their own.
  const into = on[end] >= 0 && parts[on[end]].role && kind[end] !== END.ground ? on[end] : -1;
  const dropped = into >= 0 && last?.what === 'falls' && last.part === into ? last : null;
  const called = (part: number) => {
    const name = nameOf(parts[part]);
    return parts[part].mine ? name.replace('Your', 'your') : name;
  };
  const all = said.filter((s) => s.long > 0.02 && s !== dropped);
  const steps = all.slice(0, MOST).map((s) => {
    const name = s.part < 0 ? 'the ground' : called(s.part);
    if (s.what === 'falls') return `falls ${size(s.long)} to ${name}`;
    if (scan) return `runs ${size(s.long)}`;
    return `runs ${size(s.long)} ${s.what === 'under' ? 'back under' : 'over'} ${name}`;
  });
  if (all.length > MOST) steps.push('goes on from part to part');
  const passed = new Set(points);
  const pool = places.find((p) => p.kind === 'stands' && p.nodes.some((i) => passed.has(i)));
  if (pool) steps.push(`has to wait until the water there is ${deep(pool)}`);
  const landed = last && (last.part < 0 || parts[last.part].role === 'ground');
  if (into >= 0)
    steps.push(
      dropped && dropped.long > 0.02
        ? `falls ${size(dropped.long)} into ${called(into)}`
        : `goes into ${called(into)}`,
    );
  else if (scan && kind[end] === END.ground) steps.push('leaves the scan');
  else if (ends[kind[end]] && !(kind[end] === END.ground && landed)) steps.push(ends[kind[end]]);
  const final = steps.pop() ?? '';
  return { points, way: steps.length ? `${steps.join(', ')} and ${final}` : final };
}
