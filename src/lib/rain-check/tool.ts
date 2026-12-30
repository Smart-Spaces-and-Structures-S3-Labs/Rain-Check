/** The controls around the 3D view: opens files, starts the check, and shows where the rain goes. */
import { ends, examples, type Example } from '@/data/rain-check';
import { openSpatial } from '../spatial/open.ts';
import { SpatialError, type OpenOptions, type Unit, type Up } from '../spatial/types.ts';
import { ViewError } from '../spatial/view.ts';
import { pour, type Pour } from './analyse.ts';
import { fallsOf } from './draw.ts';
import { exporter } from './exports.ts';
import { fixPanel, type Tried } from './fix-panel.ts';
import { build, samePlace, type Added } from './fixes.ts';
import { siteOf, type Site } from './place.ts';
import type { Place } from './places.ts';
import { falls } from './rain.ts';
import {
  filmOf,
  findingsOf,
  nameOf,
  rowsOf,
  totalsOf,
  type Finding,
  type PartRow,
  type Totals,
} from './results.ts';
import { start } from './run.ts';
import { sampleHouse } from './sample-house.ts';
import { classOf, filmSteps, litres, perWords, say, SHARE, squareMetres } from './scale.ts';
import { createScene, type Hit, type SceneView, type Side } from './scene.ts';
import { followDrop, measure, tell, tellGround, tellLeft, tellScan } from './tell.ts';
import type { Source, View, Ways } from './water.worker.ts';
import { weatherPanel, type Weather } from './weather-panel.ts';

/** Findings with a number in the picture, and rows shown before "Show all". */
const FIRST = 10;
const ROWS = 40;
/** Surface tiles to cut the model into. Phones and small processors get fewer. */
const TILES = { small: 20_000, large: 40_000 };
/** Scans are thinned to one point per cube of this size, metres. */
const SPACING = 0.03;
/** Falling water is drawn where at least this many square metres of rain come together. */
const POINT = 0.5;
/** Findings that get the rain of less than this many square metres are left out. */
const LEAST = 0.005;
/** Rare ends of the way, such as rooms, show from this share of the rain on. */
const RARE = 5e-4;

const percent = (part: number, whole: number) => {
  const p = whole ? (100 * part) / whole : 0;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What is checked: the model as it is, or with the visitor's fixes. */
type Check = 'model' | 'fixes' | null;

/** What was read from the visitor's files, or from an example. */
interface Model {
  title: string;
  source: Source;
  /** Null for the visitor's own files. */
  example: Example['id'] | null;
  /** What the reader had to guess or leave out, and what the check then took for granted. */
  remarks: string[];
  taken: string[];
  /** Height of the ground in the file, where the visitor has set it, and the one that was taken. Null if that is known. */
  ground?: number;
  level: number | null;
  site: Site;
  /** Where it stands, where that is known without the file. */
  place?: string;
  /** The visitor's files, to read again in another unit, and how they were read if they don't say it. */
  files: File[];
  readAs?: { unit: Unit; up: Up };
}

/** The model as it is, or with the visitor's fixes in it, and what the present weather does to it. */
interface State {
  view: View;
  ways: Ways | null;
  fixes: readonly Tried[];
  added: Added | null;
  poured: Pour;
  totals: Totals;
  findings: Finding[];
}

export function mount(root: HTMLElement) {
  const $ = <T extends HTMLElement = HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-rc="${name}"]`)!;
  const all = <T extends HTMLElement = HTMLElement>(name: string) => [
    ...root.querySelectorAll<T>(`[data-rc="${name}"]`),
  ];
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.textContent = text;
    return e;
  };

  const stage = $('stage');
  let scene: SceneView | null = null;
  let ready: Promise<void> | null = null;
  let stop = () => {};
  let opening: AbortController | null = null;
  /** The model that is checked or on show, and the last one that got as far as the picture. */
  let model: Model | null = null;
  let last: Model | null = null;
  /** The model without fixes and with them, and the one of the two that is on show. */
  let before: State | null = null;
  let after: State | null = null;
  let on: State | null = null;
  /** The weather, and what it does to the surfaces on show. */
  let now: Weather;
  let film: Float32Array;
  let rows: PartRow[] = [];
  let chosen: Place | null = null;
  let everything = false;
  let showing: 'water' | 'rain' = 'water';
  /** The check that is running. */
  let checking: Check = null;
  /** The check that opening another file has ended. It has to start again if that file fails. */
  let cut: Check = null;

  // ---- Running ----------------------------------------------------------------------------------------------------
  const status = (text: string, ratio: number | null = null, error = false) => {
    const s = $('status');
    s.textContent = text;
    s.toggleAttribute('data-error', error);
    const bar = $<HTMLProgressElement>('progress');
    bar.hidden = !text || error;
    if (ratio === null) bar.removeAttribute('value');
    else bar.value = ratio;
  };
  const note = (lines: string[]) => {
    $('remarks').replaceChildren(...lines.map((t) => el('span', '', t)));
    $('remarks').hidden = !lines.length;
  };
  /** What there is to say about the model, after a remark that isn't about it. */
  const remarks = (text = '') =>
    [text, ...(model?.remarks ?? []), ...(model?.taken ?? [])].filter(Boolean);
  /** The unit, the way up and the height of the ground, for a file that doesn't state them. */
  const showReading = () => {
    const { readAs, level = null } = model ?? {};
    $('read').hidden = !readAs;
    $('level').hidden = level === null;
    if (level !== null) $<HTMLInputElement>('ground').value = String(Math.round(level * 100) / 100);
    if (!readAs) return;
    $<HTMLSelectElement>('unit').value = readAs.unit;
    $<HTMLSelectElement>('up').value = readAs.up;
  };
  /** The button in the picture: stops what is running, or starts a stopped check again. */
  const offer = (what: 'Stop' | 'Check again' | null) => {
    const b = $<HTMLButtonElement>('stop');
    if (!what && document.activeElement === b) $('file').focus();
    b.hidden = !what;
    b.textContent = what ?? '';
  };
  const busy = (what: Check) => {
    checking = what;
    if (what) root.setAttribute('aria-busy', 'true');
    else root.removeAttribute('aria-busy');
    offer(what && 'Stop');
  };
  /** Checks the model as it is. `text` is a remark that isn't about the model. */
  const run = (text = '') => {
    if (!model) return;
    stop();
    const small =
      matchMedia('(max-width: 48em)').matches || (navigator.hardwareConcurrency || 4) <= 4;
    before = after = on = chosen = null;
    everything = false;
    cut = null;
    fixes.clear();
    writeFixes();
    blank();
    busy('model');
    model = { ...model, taken: [] };
    const { title, source, ground } = model;
    note(remarks(text));
    status('Reading the surfaces');
    stop = start(
      { source, cut: { tiles: small ? TILES.small : TILES.large }, ground },
      {
        onStep: status,
        onReady(ready) {
          model = {
            ...model!,
            source: { kind: 'ready', ready },
            remarks: [...model!.remarks, ...tellScan(ready.scan!)],
          };
          note(remarks(text));
        },
        onView(view) {
          const { level, left, rooms, origin } = view;
          model = last = {
            ...model!,
            level: level && level.by !== 'terrain' ? level.z + origin[2] : null,
            taken: [
              ...(level ? tellGround(level) : []),
              ...(left ? tellLeft(left) : []),
              ...(rooms.all > 3 && rooms.open > rooms.all / 5
                ? [
                    `${rooms.open} of ${rooms.all} rooms have no roof above them in this file, so rain falls straight into them. If the roof is in another file, open both together.`,
                  ]
                : []),
            ],
          };
          note(remarks(text));
          showReading();
          before = on = stateOf(view);
          $('title').textContent = title;
          scene?.show(view, `3D view of ${title}, coloured by water`);
          overview();
          update();
        },
        onWays(ways) {
          before!.ways = ways;
          busy(null);
          status('');
          for (const b of all<HTMLButtonElement>('export')) b.disabled = false;
          scene?.water(ways);
          update();
          announce();
        },
        onError(why) {
          // Without anything to show of this one, the model before it comes back. Not the same one once more.
          if (!on && last && (last.source !== model!.source || last.ground !== model!.ground))
            return take(last, why);
          busy(null);
          status(why, null, true);
        },
      },
    );
  };

  /** Checks the model again with the fixes that the visitor has chosen. The picture stays until the answer is there. */
  const retry = () => {
    stop();
    cut = null;
    const wanted = fixes.wanted();
    if (!model || !before?.ways) return;
    if (!wanted.length) {
      busy(null);
      status('');
      after = null;
      return turn(before);
    }
    const added = build(wanted);
    let view: View;
    busy('fixes');
    writeFixes();
    list();
    stop = start(
      // In tiles of the same size, so that nothing changes but for the fixes.
      {
        source: model.source,
        cut: { size: before.view.tiles.size },
        added,
        ground: model.ground,
      },
      {
        onStep: (text, ratio) => status(`Trying your fixes: ${text.toLowerCase()}`, ratio),
        onView: (next) => (view = next),
        onWays(ways) {
          busy(null);
          status('');
          after = { ...stateOf(view), ways, fixes: wanted, added };
          turn(after);
          $('live').textContent = fixes.arrive(before!.findings, now.per);
        },
        onError(text) {
          giveUp();
          status(text, null, true);
        },
      },
    );
  };
  /** Goes back to the fixes that the picture shows. */
  const giveUp = () => {
    busy(null);
    fixes.undo();
    writeFixes();
    list();
  };

  // ---- Showing ----------------------------------------------------------------------------------------------------
  /** The whole model in the picture. There is nothing to see of a scan but its top. */
  const overview = () => scene?.preset(on?.view.scan ? 'above' : 'wet', wind());
  /** Where the wind comes from, as a direction in the model. */
  const wind = (): [number, number] => {
    const a = (now.from / 180) * Math.PI;
    return [Math.sin(a), Math.cos(a)];
  };

  const stateOf = (view: View): State => ({
    view,
    ways: null,
    fixes: [],
    added: null,
    poured: { rain: new Float32Array(0), flow: new Float64Array(0), total: 0 },
    totals: { drips: 0, runs: 0, drained: 0, stays: 0, inside: 0, lost: 0, all: 0 },
    findings: [],
  });
  /** Lets the present weather loose on a model. The ways of the water stay the same, so this takes milliseconds. */
  const judge = (s: State) => {
    const { tiles, sky, parts } = s.view;
    const none = { paths: { size: tiles.count, next: new Int32Array(tiles.count).fill(-1) } };
    const { flow } = (s.poured = pour(
      tiles,
      sky,
      s.ways ?? { ...none, order: new Int32Array(0), spreads: [] },
      now.storm,
    ));
    if (!s.ways) return;
    s.totals = totalsOf(s.ways.paths, flow);
    s.findings = findingsOf(s.ways.places, parts, flow, falls(now.storm) * LEAST, s.totals.all);
  };

  const update = () => {
    now = weather.now();
    if (!on) return;
    for (const s of [before, after]) if (s) judge(s);
    const { view, ways, poured, findings } = on;
    film = ways
      ? filmOf(ways.trace, poured.flow, view.tiles.beside)
      : new Float32Array(view.tiles.all);
    paint();
    if (!ways) return;
    if (chosen && !findings.some((f) => f.places.some((p) => p.place === chosen))) choose(null);
    scene?.stand(new Set(findings.flatMap((f) => f.places.flatMap((p) => p.place.pools))));
    showEnds();
    writeFixes();
    list();
    rows = rowsOf(view, poured.rain, film, falls(now.storm));
    listParts();
    look(null);
  };

  /** Puts the model on show without fixes, or with them, seen from where it was seen before. */
  const turn = (to: State) => {
    // The same finding stays open where there is one.
    const open = on?.findings.find((f) => f.places.some((p) => p.place === chosen));
    const was = chosen;
    if (to !== on) {
      on = to;
      chosen = null;
      scene?.show(
        to.view,
        `3D view of ${model!.title}${to.added ? ' with fixes' : ''}, coloured by water`,
        to.ways,
      );
      scene?.spots(
        to.fixes.flatMap((f) =>
          f.kind === 'outlet' || f.kind === 'fall' ? [] : f.places.flatMap((p) => p.lines),
        ),
        to.added?.sinks ?? [],
      );
    }
    update();
    const same = open && to.findings.find((f) => f.key === open.key);
    const place = same?.places.find((p) => was && samePlace(p.place, was))?.place;
    if (place) show(place, false);
  };
  const writeFixes = () => {
    fixes.show(
      before?.findings ?? [],
      after?.ways && after.added
        ? {
            fixes: after.fixes,
            added: after.added,
            parts: after.view.parts,
            ways: after.ways,
            flow: after.poured.flow,
            findings: after.findings,
          }
        : null,
      on === after && after ? 'after' : 'before',
      now.per,
      before?.view.parts.length ?? 0,
    );
    $('key-mine').hidden = !on?.added;
  };

  const paint = () => {
    if (!on) return;
    const { view, ways, poured } = on;
    const { count, all: tiles } = view.tiles;
    const mm = falls(now.storm);
    // Until the water has been followed, there is only the rain to show.
    const water = showing === 'water' && ways !== null;
    const steps = water ? filmSteps(now.per, mm) : SHARE;
    const classes = new Uint8Array(tiles);
    for (let i = 0; i < (water ? tiles : count); i++)
      classes[i] = classOf(water ? film[i] : poured.rain[i] / mm, steps);
    scene?.paint(classes);
    scene?.falls(
      water && ways ? fallsOf(ways.paths, poured.flow, mm * POINT) : new Float32Array(0),
    );
    $('key-title').textContent = water
      ? `${perWords[now.per].litres} over each metre of width:`
      : 'Share of the rain on open ground:';
    $('key-0').textContent = water ? 'dry or damp' : `under ${percent(steps[0], 1)}`;
    const name = (v: number) => (water ? say(v) : percent(v, 1));
    steps.forEach((s, i) => {
      const next = steps[i + 1];
      $(`key-${i + 1}`).textContent = next ? `${name(s)} to ${name(next)}` : `over ${name(s)}`;
    });
  };

  const partOf = (row: HTMLElement, name: string) =>
    row.querySelector<HTMLElement>(`[data-rc="end-${name}"]`)!;
  const waiting = $('total').textContent;
  /** Takes the answers away that were about another model. */
  const blank = () => {
    $('total').textContent = waiting;
    $('ends').removeAttribute('data-compare');
    for (const row of all('end')) {
      partOf(row, 'share').textContent = '–';
      partOf(row, 'amount').textContent = partOf(row, 'was').textContent = '';
      partOf(row, 'bar').style.width = '0';
    }
    for (const name of ['look', 'parts']) $(name).replaceChildren();
    for (const name of ['count', 'parts-count', 'live']) $(name).textContent = '';
    for (const b of all<HTMLButtonElement>('export')) b.disabled = true;
    $('more').hidden = true;
    list();
  };
  const showEnds = () => {
    const { totals, view } = on!;
    const old = on === after ? before!.totals : null;
    $('total').textContent =
      `${say(totals.all)} litres of rain land on the ${view.scan ? 'scan' : 'model'} ${perWords[now.per].during}. This is where they end up.`;
    for (const b of all('preset')) b.hidden = view.scan && b.dataset.view === 'below';
    $('ends').toggleAttribute('data-compare', Boolean(old));
    for (const row of all('end')) {
      const id = row.dataset.end as keyof Totals;
      const v = totals[id];
      const end = ends.find((e) => e.id === id)!;
      const rare = end.rare || (view.scan && !end.scan);
      partOf(row, 'name').textContent = (view.scan && end.scan) || end.name;
      row.hidden = rare && v < totals.all * RARE && (!old || old[id] < old.all * RARE);
      partOf(row, 'bar').style.width = `${(100 * v) / (totals.all || 1)}%`;
      partOf(row, 'share').textContent = percent(v, totals.all);
      partOf(row, 'amount').textContent = litres(v, now.per);
      partOf(row, 'was').textContent = old ? `was ${percent(old[id], old.all)}` : '';
      partOf(row, 'mark').style.left = `${(100 * (old?.[id] ?? 0)) / (old?.all || 1)}%`;
    }
  };
  const announce = () => {
    if (!on?.ways) return;
    const { totals, findings, view } = on;
    const drained = `${percent(totals.drained, totals.all)} goes into gutters and outlets`;
    $('live').textContent = `${now.words} ${
      view.scan
        ? `${percent(totals.runs, totals.all)} runs off the scan${totals.drained ? `, ${drained}` : ''}`
        : `${percent(totals.drips, totals.all)} falls clear, ${percent(totals.runs, totals.all)} runs down, ${drained}`
    }. ${plural(findings.length, 'finding', 'findings')}.`;
  };

  // ---- The list -------------------------------------------------------------------------------------------------------
  const item = (f: Finding, i: number) => {
    const at = Math.max(
      0,
      f.places.findIndex((p) => p.place === chosen),
    );
    const { place, litres: amount } = f.places[at];
    const open = place === chosen;
    const { parts } = on!.view;
    const told = tell(place, parts);
    const old = on === after ? before!.findings.find((o) => o.key === f.key) : f;
    const li = el('li', 'rct__item');
    const b = el('button', 'rct__item-btn');
    b.type = 'button';
    b.dataset.finding = String(i);
    b.dataset.focus = `finding-${i}`;
    b.setAttribute('aria-expanded', String(open));
    const many = f.places.length;
    const name = el('span', 'rct__name', told.title);
    if (!old) name.append(' ', el('span', 'pill pill--signal', 'New'));
    b.append(
      el('span', 'rct__n', String(i + 1)),
      name,
      el(
        'span',
        'rct__figure',
        open ? (told.figure ?? litres(amount, now.per)) : measure(f, now.per),
      ),
      el('span', 'rct__where', many > 1 && !open ? `${told.where}, ${many} places` : told.where),
    );
    li.append(b);
    if (!open) return li;
    const more = el('div', 'rct__more');
    more.append(el('p', '', told.text));
    if (told.figure) more.append(el('p', '', `It gets ${litres(amount, now.per)}.`));
    if (many > 1) {
      const row = el('div', 'rct__step no-print');
      const go = (step: number, text: string) => {
        const s = el('button', '', text);
        s.type = 'button';
        s.dataset.finding = String(i);
        s.dataset.at = String((at + step + many) % many);
        s.dataset.focus = `step-${step}`;
        return s;
      };
      row.append(go(-1, 'Previous'), el('span', '', `${at + 1} of ${many}`), go(1, 'Next'));
      more.append(row);
    }
    const ways = fixes.offer(f, place, parts);
    if (ways) more.append(ways);
    li.append(more);
    return li;
  };
  const list = () => {
    if (!on?.ways) return $('list').replaceChildren();
    const { findings } = on;
    const box = $('list');
    const had =
      document.activeElement instanceof HTMLElement && box.contains(document.activeElement)
        ? document.activeElement.dataset.focus
        : undefined;
    const many = findings.length;
    box.replaceChildren(...findings.slice(0, everything ? many : FIRST).map(item));
    const places = findings.reduce((n, f) => n + f.places.length, 0);
    const old = on === after ? before!.findings.length : many;
    const order = many > 1 ? ', the most important first.' : '.';
    $('count').textContent =
      (many
        ? places > many
          ? `${plural(many, 'finding', 'findings')} at ${places} places${order}`
          : `${plural(many, 'place', 'places')}${order}`
        : 'Nothing found with this weather: the water runs off, drains or drips clear.') +
      (old === many ? '' : ` Before your fixes, there ${old === 1 ? 'was' : 'were'} ${old}.`);
    const more = $<HTMLButtonElement>('more');
    more.hidden = many <= FIRST;
    more.textContent = everything ? 'Show fewer' : `Show all ${many}`;
    if (had) box.querySelector<HTMLElement>(`[data-focus="${had}"]`)?.focus();
    mark();
  };
  const mark = () => {
    const shown = (on?.findings ?? []).slice(0, everything ? 99 : FIRST);
    scene?.mark(
      shown.map((f) => f.places.find((p) => p.place === chosen)?.place ?? f.places[0].place),
      chosen,
    );
  };
  const choose = (place: Place | null, move = true) => {
    chosen = place;
    scene?.choose(place, move);
    const way = place ? wayFrom(place) : -1;
    if (way < 0 || !on?.ways) scene?.trail(null);
    else scene?.trail(points(followDrop(on.ways, way, on.view.parts).points));
  };
  /** Where to follow the water from a place: the point that most of it goes through. -1 for water that stands. */
  const wayFrom = ({ nodes, pools, kind }: Place) => {
    const { flow } = on!.poured;
    return pools.length || kind === 'level'
      ? -1
      : nodes.reduce((a, b) => (flow[b] > flow[a] ? b : a), nodes[0]);
  };
  const points = (nodes: number[]) => {
    const { x, y, z } = on!.ways!.paths;
    return Float32Array.from(nodes.flatMap((i) => [x[i], y[i], z[i]]));
  };

  const listParts = () => {
    // The top of a scan is all one part.
    const one = on!.view.scan;
    $('part-list').hidden = one;
    for (const b of all('export')) b.hidden = one && b.dataset.what === 'parts';
    $('parts').replaceChildren(
      ...rows.slice(0, ROWS).map((r) => {
        const tr = el('tr');
        const th = el('th', '', nameOf(on!.view.parts[r.part]));
        th.scope = 'row';
        tr.append(
          th,
          ...[squareMetres(r.area), litres(r.rain, now.per), percent(r.dry, r.area)].map((t) =>
            el('td', '', t),
          ),
        );
        return tr;
      }),
    );
    $('parts-count').textContent =
      rows.length > ROWS
        ? `The ${ROWS} parts that get the most rain, of ${rows.length}. The CSV file has them all.`
        : '';
  };

  /** Explains one spot: how much rain and water it gets, and where a drop goes from there. */
  const look = (hit: Hit | null) => {
    const box = $('look');
    if (!on) return;
    const { view, ways, poured } = on;
    if (!hit || !ways) {
      const from = chosen ? wayFrom(chosen) : -1;
      if (from >= 0) {
        const { way } = followDrop(ways!, from, view.parts);
        box.replaceChildren(
          el('p', 'rct__look-name', tell(chosen!, view.parts).where),
          el('p', '', `From there, the water ${way}.`),
        );
        return;
      }
      box.replaceChildren(
        el('p', '', 'Select a surface in the 3D view to see where a drop goes from there.'),
      );
      if (!chosen) scene?.trail(null);
      return;
    }
    if ('pool' in hit) {
      const place = ways.places.find((p) => p.pools.includes(hit.pool));
      if (place) show(place);
      return;
    }
    const i = hit.tile;
    const mm = falls(now.storm);
    const lines: HTMLElement[] = [
      el('p', 'rct__look-name', nameOf(view.parts[view.tiles.part[i]])),
    ];
    const inRain = i < view.tiles.count;
    const rain = inRain ? poured.rain[i] / mm : 0;
    const wet = film[i] >= 0.1 ? `${litres(film[i], now.per)} run over each metre of width` : '';
    const got = rain < 0.005 ? '' : `gets ${percent(rain, 1)} of the rain on open ground`;
    const seen = inRain && (view.sky[i * 2] || view.sky[i * 2 + 1]);
    const text = [got, wet].filter(Boolean).join(', and ');
    lines.push(
      el(
        'p',
        '',
        text
          ? `This spot ${got ? text : `is out of the rain, but ${text}`}.`
          : seen
            ? 'This spot stays dry with this wind.'
            : 'Rain never gets to this spot, whatever the wind.',
      ),
    );
    const { points: nodes, way } = inRain
      ? followDrop(ways, i, view.parts)
      : { points: [], way: '' };
    if (way) lines.push(el('p', '', `A drop from here ${way}.`));
    box.replaceChildren(...lines);
    if (chosen) {
      choose(null);
      list();
    }
    scene?.trail(nodes.length > 1 ? points(nodes) : null);
  };
  /** Opens a place in the list, as if its row had been selected. */
  const show = (place: Place | null, move = true) => {
    choose(place, move);
    look(null);
    const i = on!.findings.findIndex((f) => f.places.some((p) => p.place === place));
    if (i >= FIRST) everything = true;
    list();
  };

  // ---- Files --------------------------------------------------------------------------------------------------------
  /** Marks the example that is open, with who made it, or none for a visitor's own file. */
  const credit = (id: Example['id'] | null) => {
    for (const b of all('example'))
      b.setAttribute('aria-pressed', String(b.dataset.example === id));
    for (const p of all('about')) p.hidden = p.dataset.example !== id;
  };
  /** Puts a model in the place of the one on show, and checks it. */
  const take = (next: Model, text = '') => {
    model = next;
    on = null;
    credit(next.example);
    showReading();
    weather.site(next.site, next.place);
    run(text);
  };
  /** Stops reading what is being opened, for something else. */
  const renew = () => {
    opening?.abort();
    return (opening = new AbortController());
  };
  /** Starts the 3D view when it is needed first. Where that fails, the rest works without it. */
  const begin = () =>
    (ready ??= createScene(stage, '3D view of the model').then(
      (s) => void (scene = s),
      (e: unknown) => {
        root.toggleAttribute('data-flat', true);
        stage.append(
          el('p', 'rct__hint', e instanceof ViewError ? e.message : 'The 3D view could not start.'),
        );
      },
    ));
  const example = async (id: string, text = '') => {
    const e = examples.find((x) => x.id === id)!;
    if (e.file) return open([], e);
    const mine = renew();
    if (!ready) status('Loading the 3D view');
    await begin();
    if (mine.signal.aborted) return;
    const input = sampleHouse();
    take(
      {
        title: e.title,
        source: { kind: 'ready', ready: { input, ground: { z: 0, by: 'terrain' }, rooms: [] } },
        example: e.id,
        remarks: [],
        taken: [],
        level: null,
        site: {},
        files: [],
      },
      text,
    );
  };
  /** After a file that didn't open: the model that was on show stays, and its check goes on if it wasn't done. */
  const back = (text: string) => {
    opening = null;
    // It was dropped on the page before the tool was on screen.
    if (!model) return void example('house', text);
    showReading();
    if (cut === 'model') return run(text);
    if (cut === 'fixes') {
      retry();
      return note(remarks(text));
    }
    root.removeAttribute('aria-busy');
    offer(before?.ways ? null : 'Check again');
    status(text, null, Boolean(text));
  };
  /** Opens the visitor's files, or an example that comes with the site. */
  const open = async (
    files: File[],
    from?: Example,
    said: Pick<OpenOptions, 'unit' | 'up'> = {},
  ) => {
    if (!files.length && !from) return;
    stop();
    cut ??= checking;
    checking = null;
    const mine = renew();
    void begin();
    root.setAttribute('aria-busy', 'true');
    offer('Stop');
    note(remarks());
    try {
      if (from) {
        status('Loading the example');
        const got = await fetch(from.file!, { signal: mine.signal });
        if (!got.ok) throw new SpatialError('The example could not be loaded. Try again later.');
        // Large models are stored packed, because the server doesn't pack this kind of file.
        const body = from.file!.endsWith('.bin')
          ? got.body!.pipeThrough(new DecompressionStream('gzip'))
          : got.body!;
        files = [
          new File([await new Response(body).blob()], from.as ?? from.file!.split('/').pop()!),
        ];
      }
      const got = [];
      for (const f of files)
        got.push(
          await openSpatial(f, {
            ...said,
            spacing: SPACING,
            signal: mine.signal,
            onProgress: (p) => status(`${p.stage}: ${f.name}`, p.ratio),
          }),
        );
      const models = got.filter((g) => g.kind === 'model');
      const scan = got.find((g) => g.kind === 'scan');
      if (scan && got.length > 1)
        throw new SpatialError('Open a scan on its own, without other files.');
      const site = /\.ifc$/i.test(files[0].name) ? await siteOf(files[0]).catch(() => ({})) : {};
      await begin();
      if (mine.signal.aborted) return;
      take({
        title:
          from?.title ?? files[0].name + (files.length > 1 ? ` and ${files.length - 1} more` : ''),
        source: scan ? { kind: 'scan', scan } : { kind: 'models', models },
        example: from?.id ?? null,
        remarks: [...new Set(got.flatMap((g) => g.warnings))],
        taken: [],
        level: null,
        site,
        place: from?.place,
        files,
        readAs: got.find((g) => g.read)?.read,
      });
    } catch (e) {
      if (mine.signal.aborted) return;
      back(e instanceof SpatialError ? e.message : 'This file could not be opened.');
    }
  };

  // ---- Events ---------------------------------------------------------------------------------------------------------
  const weather = weatherPanel(root, (settled) => {
    update();
    if (settled) announce();
  });
  now = weather.now();
  const fixes = fixPanel(root, {
    changed: retry,
    turn(which) {
      const to = which === 'after' ? after : before;
      if (to) turn(to);
    },
    go: (place) => scene?.go(place),
  });

  const file = $<HTMLInputElement>('file');
  file.addEventListener('change', () => {
    void open([...(file.files ?? [])]);
    file.value = '';
  });
  for (const n of ['unit', 'up'])
    $(n).addEventListener('change', () => {
      void open(model?.files ?? [], undefined, {
        unit: $<HTMLSelectElement>('unit').value as Unit,
        up: $<HTMLSelectElement>('up').value as Up,
      });
    });
  $<HTMLInputElement>('ground').addEventListener('change', ({ target }) => {
    if (!model) return;
    const height = (target as HTMLInputElement).valueAsNumber;
    // An empty field stands for what the file says.
    model = { ...model, ground: Number.isNaN(height) ? undefined : height };
    run();
  });
  $('stop').addEventListener('click', () => {
    if (checking === 'fixes') {
      stop();
      giveUp();
      status('');
    } else if (checking) {
      stop();
      busy(null);
      status(
        on
          ? 'Stopped. The picture shows the rain, but not where the water goes.'
          : 'Stopped before anything was checked.',
      );
      $('progress').hidden = true;
      offer('Check again');
    } else if (root.hasAttribute('aria-busy')) {
      opening?.abort();
      back('');
    } else run();
  });
  for (const b of all('example'))
    b.addEventListener('click', () => void example(b.dataset.example!));
  for (const b of all('show'))
    b.addEventListener('click', () => {
      showing = b.dataset.what as typeof showing;
      for (const o of all('show')) o.setAttribute('aria-pressed', String(o === b));
      paint();
    });
  for (const b of all('preset'))
    b.addEventListener('click', () => scene?.preset(b.dataset.view as Side, wind()));
  $('list').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-finding]');
    if (!b || !on) return;
    const { places } = on.findings[Number(b.dataset.finding)];
    const open = places.some((p) => p.place === chosen);
    if (b.dataset.at) show(places[Number(b.dataset.at)].place);
    else show(open ? null : places[0].place);
  });
  $('more').addEventListener('click', () => {
    everything = !everything;
    list();
  });
  const save = exporter({
    title: () => model!.title,
    view: () => on!.view,
    weather: () => now,
    findings: () => on!.findings,
    fixes: () => (on === after ? fixes.told(before!.findings, now.per) : []),
    rows: () => rows,
    scene: () => scene,
    after() {
      scene?.choose(chosen);
      if (!chosen) overview();
      mark();
    },
    printed: (image) => {
      const img = el('img');
      img.alt = 'The model, coloured by water';
      img.src = image;
      $('print-image').replaceChildren(...(image ? [img] : []));
      $('print-weather').textContent =
        `${on === after ? 'With your fixes. ' : ''}${now.words} ${new Date().toLocaleDateString('en-GB', { dateStyle: 'long' })}.`;
      return img;
    },
  });
  for (const b of all<HTMLButtonElement>('export'))
    b.addEventListener('click', () => save[b.dataset.what as keyof typeof save]());

  let down: [number, number] | null = null;
  stage.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
  stage.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    look(scene?.hit(e.clientX, e.clientY) ?? null);
  });
  // Anywhere on the page: a file dropped beside the picture would otherwise replace the page.
  for (const type of ['dragover', 'drop'] as const)
    addEventListener(type, (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (type !== 'drop') return;
      stage.scrollIntoView({ block: 'nearest' });
      void open([...(e.dataTransfer?.files ?? [])]);
    });

  // The example starts on its own, once the tool is on screen, unless the visitor was faster.
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    seen.disconnect();
    if (!opening) void example('house');
  });
  seen.observe(root);
}
