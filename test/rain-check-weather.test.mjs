// Weather records for Rain Check: reading NASA's archive, adding up years and hours, and finding places.
// Run with: node --test scripts/rain-check-weather.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import {
  argsOf,
  between,
  labelOf,
  match,
  near as nearTown,
  placeIn,
  siteOf,
  townsIn,
} from '../src/lib/rain-check/place.ts';
import { falls, onWall } from '../src/lib/rain-check/rain.ts';
import {
  checked,
  dayOf,
  extremes,
  hourOf,
  hoursOf,
  recordsAt,
  spell,
  yearOf,
} from '../src/lib/rain-check/records.ts';
import { weatherPanel } from '../src/lib/rain-check/weather-panel.ts';
import { column, pieceOf, unpack } from '../src/lib/rain-check/zarr.ts';

const near = (a, b, off, what = '') =>
  assert.ok(Math.abs(a - b) <= off, `${what} ${a} should be ${b} ± ${off}`);
const HOUR = 3_600_000;

test('a file that the original Blosc library made unpacks to the same numbers', () => {
  const file = Uint8Array.from(
    Buffer.from(
      'AgGRBOAuAADgLgAAPAAAABQAAAAkAAAAKLUv/WDgLdUAAGAAgMAAIEA/Pz9AQEADAK4Dfnmdiq9uR+/Y',
      'base64',
    ),
  );
  const values = new Float32Array(unpack(file).buffer);
  assert.equal(values.length, 3000);
  values.forEach((v, i) => assert.equal(v, (i % 7) * 0.5));
  // Too short to be made smaller, so it is kept as it is.
  const plain = unpack(
    Uint8Array.from(Buffer.from('AgGTBBQAAAAUAAAAJAAAAAAAAAAAAIA/AAAAQAAAQEAAAIBA', 'base64')),
  );
  assert.deepEqual([...new Float32Array(plain.buffer)], [0, 1, 2, 3, 4]);
  assert.throws(() => unpack(file.subarray(0, 40)), /short/);
});

/** Packs numbers as the archive does: shuffled bytes, Zstandard, one stream per block. */
const pack = (values, block = 1 << 17) => {
  const raw = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  const blocks = [];
  for (let at = 0; at < raw.length; at += block) {
    const part = raw.subarray(at, at + block);
    const many = part.length / 4;
    const mixed = new Uint8Array(part.length);
    for (let i = 0; i < part.length; i++) mixed[(i % 4) * many + (i >> 2)] = part[i];
    blocks.push(zstdCompressSync(mixed));
  }
  let at = 16 + blocks.length * 4;
  const out = Buffer.alloc(at + blocks.reduce((s, b) => s + b.length + 4, 0));
  out.set([2, 1, 0b10010001, 4]);
  out.writeUInt32LE(raw.length, 4);
  out.writeUInt32LE(block, 8);
  out.writeUInt32LE(out.length, 12);
  blocks.forEach((b, i) => {
    out.writeUInt32LE(at, 16 + i * 4);
    out.writeInt32LE(b.length, at);
    out.set(b, at + 4);
    at += 4 + b.length;
  });
  return out;
};

const CHUNK = 70128;
const array = (scale) => ({
  shape: [CHUNK * 2, 361, 576],
  chunks: [CHUNK, 5, 5],
  dtype: '<f4',
  order: 'C',
  dimension_separator: '.',
  filters: [{ id: 'fixedscaleoffset', scale, offset: 1000, dtype: '<f4' }],
  compressor: { id: 'blosc', cname: 'zstd', shuffle: 1 },
});

/** An archive of two files. `value(name, hour, cell)` says what is in it, counted from 1980-12-31. */
const archive = (value, filled) => {
  const asked = [];
  const made = new Map();
  const scale = { PRECTOTCORR: 1e4, PRECSNO: 1e4, WS10M: 100, WD10M: 10 };
  const metadata = {
    'time/.zattrs': { units: 'hours since 1980-12-31 00:00:00' },
    ...Object.fromEntries(Object.entries(scale).map(([n, s]) => [`${n}/.zarray`, array(s)])),
  };
  const load = (url) => {
    const [name, piece] = url.split('.zarr/')[1].split('/');
    asked.push(piece ? `${name}/${piece}` : name);
    if (!piece) return Promise.resolve(Response.json({ metadata }));
    const t = Number(piece.split('.')[0]);
    const key = `${name}/${t}`;
    if (!made.has(key)) {
      const values = new Float32Array(CHUNK * 25).fill(NaN);
      for (let i = 0; i < CHUNK && t * CHUNK + i < filled; i++)
        for (let c = 0; c < 25; c++)
          values[i * 25 + c] = Math.round((value(name, t * CHUNK + i, c) - 1000) * scale[name]);
      made.set(key, pack(values));
    }
    return Promise.resolve(new Response(made.get(key)));
  };
  return { load, asked };
};

test('one cell is read out of the right file, and later files are added when years are missing', async () => {
  const a = array(1e4);
  assert.deepEqual(pieceOf(a, 1, 282, 298), { name: '1.56.59', at: 13, of: 25 });
  const values = new Float32Array(CHUNK * 25).fill(-1e7);
  values[13] = (2.5 - 1000) * 1e4;
  const got = column(a, pack(values), { at: 13, of: 25 });
  near(got[0], 2.5, 1e-3);
  assert.equal(got[1], 0);

  // Aachen lies in cell 13. It rains 1 mm in every tenth hour there, a tenth of it as snow, and 9 mm elsewhere.
  const { load, asked } = archive(
    (name, hour, cell) =>
      ({
        PRECTOTCORR: hour % 10 ? 0 : cell === 13 ? 1 : 9,
        PRECSNO: hour % 10 ? 0 : 0.1,
        WS10M: 5,
        WD10M: 225,
      })[name],
    CHUNK + 24 * 100,
  );
  const steps = [];
  const r = await recordsAt(
    { lat: 50.78, lon: 6.05 },
    {
      load,
      today: Date.UTC(1980, 11, 31) + (CHUNK + 24 * 130) * HOUR,
      onStep: (d, of) => steps.push([d, of]),
    },
  );
  assert.deepEqual(asked.slice(0, 3), ['.zmetadata', 'PRECTOTCORR/1.56.59', 'PRECSNO/1.56.59']);
  assert.equal(asked.length, 9);
  assert.deepEqual(steps.at(-1), [9, 9]);
  assert.equal(r.rain.length, CHUNK + 24 * 100);
  assert.equal(dayOf(r, 0), '1980-12-31');
  assert.deepEqual(r.years, [1981, 1982, 1983, 1984, 1985, 1986, 1987, 1988]);
  const year = yearOf(r, { turn: 0, shelter: 1 });
  near(falls(year), 876.6 * 0.9, 1);
  // Every request names the block of cells, and nothing else about the place.
  assert.ok(asked.slice(1).every((p) => /^[A-Z0-9]+\/[01]\.56\.59$/.test(p)));
});

/** Records of whole years from 2021 on, made by hand. */
const records = (years, rain, wind = () => 5, from = () => 270) => {
  const start = Date.UTC(2021, 0, 1);
  const long = (Date.UTC(2021 + years, 0, 1) - start) / HOUR;
  const make = (f) => Float32Array.from({ length: long }, (_, i) => f(i));
  return checked({ start, rain: make(rain), wind: make(wind), from: make(from) });
};

test('impossible hours and years are left out, dry places and wet years are not', () => {
  const inYear = (i) => new Date(Date.UTC(2021, 0, 1) + i * HOUR).getUTCFullYear();
  // A tropical place whose fifth year has ten times the rain.
  const wet = records(5, (i) => (i % 5 ? 0 : inYear(i) === 2025 ? 25 : 2.5));
  assert.deepEqual([wet.years, wet.odd], [[2021, 2022, 2023, 2024], [2025]]);
  near(falls(yearOf(wet, { turn: 0, shelter: 1 })), 4383, 5);
  assert.ok(extremes(wet).day < hourOf(wet, '2025-01-01'));
  // A desert with one year that has six times the rain of the others: that happens.
  const dry = records(5, (i) => (i % 100 ? 0 : inYear(i) === 2024 ? 6 : 1));
  assert.deepEqual([dry.years.length, dry.odd], [5, []]);
  // One day with the archive's mark for nothing.
  const day = records(5, (i) => (i >= 1000 && i < 1024 ? 990 : i % 10 ? 0 : 1));
  assert.equal(day.years.length, 5);
  assert.equal(day.rain.filter((v) => Number.isNaN(v)).length, 24);
  near(falls(yearOf(day, { turn: 0, shelter: 1 })), 876, 2);
});

test('years, days and hours bring the rain that is in the records', () => {
  const r = records(
    2,
    (i) => (i === 5000 ? 12 : i === 9000 ? 8 : i >= 4800 && i < 4824 ? 4 : 0),
    (i) => (i === 9000 ? 15 : 3),
    (i) => (i === 9000 ? 225 : 0),
  );
  const { wall, roof, day } = extremes(r);
  assert.deepEqual([wall, roof, day], [9000, 5000, 4800]);
  const open = { turn: 0, shelter: 1 };
  near(falls(hoursOf(r, day, day + 24, open)), 96, 0.1);
  near(falls(yearOf(r, open)), (96 + 12 + 8) / 2, 0.1);
  assert.equal(hourOf(r, dayOf(r, day)), day);
  // 8 mm with 15 m/s from the south-west: ISO 15927-3 gives 2/9 · 15 · 8^(8/9).
  const one = hoursOf(r, wall, wall + 1, open);
  near(onWall(one, 225), (2 / 9) * 15 * 8 ** (8 / 9), 0.05);
  near(onWall(one, 45), 0, 1e-9);
  // Half the wind brings about half the rain, and a model that is turned gets it on another side.
  near(
    onWall(hoursOf(r, wall, wall + 1, { turn: 90, shelter: 0.5 }), 315),
    onWall(one, 225) / 2,
    1e-6,
  );
  const { water, speed, from, hours } = spell(r, day, day + 24);
  assert.equal(hours, 24);
  near(water, 96, 1e-3);
  near(speed, 3, 1e-6);
  near(Math.min(from, 360 - from), 0, 1e-6);
});

const towns = townsIn(readFileSync('public/data/rain-check/towns.txt', 'utf8'));

test('towns are found by their names, without accents, and by coordinates', () => {
  assert.ok(towns.length > 12_000 && towns.every((t) => t.name && /^[A-Z]{2}$/.test(t.country)));
  assert.ok(towns.every((t) => Math.abs(t.lat) <= 90 && Math.abs(t.lon) <= 180));
  assert.equal(labelOf(match('koln', towns)[0]), 'Köln (Cologne), Germany');
  assert.equal(match('München', towns)[0].name, 'Munich');
  assert.equal(match('a', towns).length, 0);
  assert.equal(placeIn('Aachen, Germany', towns).town.name, 'Aachen');
  assert.equal(placeIn('Portland, ME', towns).at.lat, 43.7);
  assert.equal(placeIn('Nowhereville', towns), null);
  for (const text of ['50.78, 6.08', '50,78 6,08', '50.78° N, 6.08° E', '50.78;6.08'])
    assert.deepEqual(placeIn(text, towns).at, { lat: 50.78, lon: 6.08 }, text);
  assert.deepEqual(placeIn('33.9 S, 18.4 E', towns).at, { lat: -33.9, lon: 18.4 });
  assert.equal(placeIn('95, 6', towns), null);
  assert.equal(nearTown({ lat: 50.75, lon: 6.05 }, towns).town.name, 'Aachen');
  near(between({ lat: 50.78, lon: 6.08 }, { lat: 50.94, lon: 6.96 }), 64.3, 1);
});

test('place and north come out of an IFC file', async () => {
  assert.deepEqual(argsOf("'a,b(c''d)',(1,2),$,#3"), ["'a,b(c''d)'", '(1,2)', '$', '#3']);
  const file = (lines) => new Blob([`ISO-10303-21;\nDATA;\n${lines.join('\n')}\nENDSEC;\n`]);
  const site = (lat, lon) =>
    `#9= IFCSITE('1x',$,'Site; with (brackets), commas',$,$,$,$,$,.ELEMENT.,${lat},${lon},0.,$,$);`;
  const got = await siteOf(
    file([
      "#1=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#3,$);",
      "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,#14);",
      '#14=IFCDIRECTION((0.5,0.8660254));',
      site('(50,46,48,0)', '(-6,-4,-48,-500000)'),
    ]),
  );
  near(got.at.lat, 50.78, 1e-6);
  near(got.at.lon, -6.080139, 1e-5);
  assert.equal(got.north, 30);
  // A map that the model's x axis points north on.
  const turned = await siteOf(
    file(['#5=IFCMAPCONVERSION(#1,#2,0.,0.,0.,0.,1.,$);', site('$', '$')]),
  );
  assert.deepEqual(turned, { north: 90 });
  assert.deepEqual(await siteOf(file([])), {});
  const real = await siteOf(
    new Blob([readFileSync('public/examples/blind-spots/north-channel-truss.ifc')]),
  );
  near(real.at.lat, 36.9, 0.1);
  near(real.at.lon, -76.1, 0.1);
});

/** Just enough of the page for the weather controls: elements by name, and the focus. */
const page = () => {
  const element = (more) => {
    const heard = {};
    const attributes = new Map();
    const title = { textContent: '' };
    return {
      value: '',
      textContent: '',
      hidden: false,
      checked: false,
      dataset: {},
      get valueAsNumber() {
        return this.value === '' ? NaN : Number(this.value);
      },
      addEventListener: (type, f) => (heard[type] ??= []).push(f),
      fire: (type) => heard[type]?.forEach((f) => f({})),
      getAttribute: (name) => attributes.get(name) ?? null,
      setAttribute: (name, v) => attributes.set(name, String(v)),
      removeAttribute: (name) => attributes.delete(name),
      toggleAttribute: (name, on) => (on ? attributes.set(name, '') : attributes.delete(name)),
      replaceChildren: () => {},
      querySelector: () => title,
      focus() {
        document.activeElement = this;
      },
      ...more,
    };
  };
  const eight = Array.from({ length: 8 }, (_, i) => i * 45);
  const all = {
    from: eight.map((v) => element({ value: String(v), checked: v === 225 })),
    petal: eight.map(() => element()),
    source: ['hand', 'records'].map((source) => element({ dataset: { source } })),
    rain: [element({ value: '6' })],
    wind: [element({ value: '5' })],
    north: [element({ value: '0' })],
    which: [element({ value: 'year' })],
  };
  const named = (selector) => (all[/"([\w-]+)"/.exec(selector)[1]] ??= [element()]);
  return {
    root: { querySelector: (s) => named(s)[0], querySelectorAll: named },
    $: (name) => named(`"${name}"`)[0],
    records: all.source[1],
  };
};

/** One millimetre in every tenth hour, in every cell. */
const drizzle = archive(
  (name, hour) => ({ PRECTOTCORR: hour % 10 ? 0 : 1, PRECSNO: 0, WS10M: 5, WD10M: 225 })[name],
  24 * 365 * 7.3,
);

/** The weather controls with that archive behind them, set to records. */
const controls = (t, towns = true) => {
  // A date at which one file of the archive holds enough years.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(1988, 5, 1) });
  const list = readFileSync('public/data/rain-check/towns.txt', 'utf8');
  const net = { towns, hold: Promise.resolve() };
  t.mock.method(globalThis, 'fetch', async (url, { signal } = {}) => {
    if (url.endsWith('towns.txt')) return net.towns ? new Response(list) : Response.error();
    await net.hold;
    signal?.throwIfAborted();
    return drizzle.load(url);
  });
  globalThis.document = { activeElement: null, createElement: () => ({}) };
  t.after(() => delete globalThis.document);
  const { root, $, records } = page();
  const c = {
    changes: 0,
    panel: weatherPanel(root, () => c.changes++),
    $,
    focused: (name) => document.activeElement === $(name),
    text: (name) => $(name).textContent,
    busy: () => $('get').getAttribute('aria-disabled') === 'true',
    words: () => c.panel.now().words,
    net,
    /** Keeps the archive waiting, until what this returns is called. */
    hold: () => {
      let go;
      net.hold = new Promise((done) => (go = done));
      return go;
    },
    rest: () => new Promise((done) => setTimeout(done, 20)),
    until: async (ready) => {
      for (let i = 0; !ready() && i < 500; i++) await c.rest();
      assert.ok(ready(), `${c.text('records-status')} | ${c.text('place-note')}`);
      await c.rest();
    },
    type: async (text) => {
      const place = $('place');
      place.value = text;
      place.fire('input');
      place.fire('change');
      await c.rest();
    },
    press: () => {
      $('get').focus();
      $('get').fire('click');
    },
  };
  records.fire('click');
  return c;
};

test('after a town that is not in the list, the button for records still works', async (t) => {
  const c = controls(t);
  const before = drizzle.asked.length;
  await c.type('Aachenn');
  c.press();
  await c.rest();
  assert.match(c.text('place-note'), /^No town of that name/);
  assert.ok(c.focused('place'));
  assert.deepEqual([drizzle.asked.length - before, c.busy(), c.$('ask').hidden], [0, false, false]);
  await c.type('Aachen, Germany');
  c.press();
  assert.ok(c.busy());
  await c.until(() => !c.busy());
  assert.equal(c.words(), 'An average year in Aachen, Germany (1981 to 1987): 876 mm of rain.');
  assert.deepEqual([c.$('ask').hidden, c.$('records-status').hidden], [true, true]);
  assert.ok(c.focused('which'));
  assert.equal(c.text('place-note'), 'Aachen, Germany: 50.8° N, 6.1° E.');
});

test('records keep the name of the place that asked for them, whatever the field says when they come', async (t) => {
  const c = controls(t);
  let go = c.hold();
  await c.type('Aachen, Germany');
  c.press();
  assert.ok(c.busy());
  await c.type('Singapore, Singapore');
  // The button is free for the new place.
  assert.ok(!c.busy());
  go();
  await c.until(() => c.$('records-status').hidden);
  assert.match(c.words(), /^An average year in Aachen, Germany/);
  assert.match(
    c.text('place-note'),
    /^Singapore, Singapore: .*The weather on show is still that of Aachen, Germany\.$/,
  );
  assert.equal(c.$('ask').hidden, false);
  assert.ok(c.focused('get'));

  // Pressed for one place and then for another: only the second one comes.
  go = c.hold();
  c.press();
  await c.type('Oslo, Norway');
  const before = c.changes;
  c.press();
  assert.ok(c.busy());
  go();
  await c.until(() => !c.busy());
  assert.match(c.words(), /^An average year in Oslo, Norway/);
  assert.doesNotMatch(c.text('place-note'), /still/);
  assert.deepEqual([c.$('ask').hidden, c.changes - before], [true, 1]);
});

test('another file drops the records that are on their way for the place of the last one', async (t) => {
  const c = controls(t);
  c.panel.site({}, 'Aachen, Germany');
  c.press();
  await c.until(() => !c.busy());
  // On show, and the next file stands somewhere else.
  c.panel.site({ at: { lat: 59.9, lon: 10.7 }, north: 0 });
  await c.rest();
  assert.match(c.words(), /^An average year in Aachen, Germany/);
  assert.match(c.text('place-note'), /near Oslo, Norway\. .* still that of Aachen, Germany\.$/);
  assert.equal(c.$('ask').hidden, false);
  // On their way, and the next file stands somewhere else again.
  const go = c.hold();
  c.press();
  await c.rest();
  assert.match(c.text('records-status'), /^Loading the records for Oslo, Norway/);
  c.panel.site({ at: { lat: 1.3, lon: 103.8 }, north: 0 });
  assert.deepEqual([c.$('records-status').hidden, c.busy()], [true, false]);
  go();
  await c.rest();
  assert.match(c.words(), /^An average year in Aachen, Germany/);
  assert.match(c.text('place-note'), /near Singapore.* still that of Aachen, Germany\.$/);
  // A file that says nothing about its place takes the last file's place out of the field.
  c.panel.site({});
  await c.rest();
  assert.equal(c.$('place').value, '');
  assert.match(c.text('place-note'), /^A town, or .* still that of Aachen, Germany\.$/);
});

test('without a connection for a moment, the list of towns is asked for again', async (t) => {
  const c = controls(t, false);
  await c.type('Aachen, Germany');
  assert.match(c.text('place-note'), /^The list of towns could not be loaded/);
  c.net.towns = true;
  await c.type('Aachen, Germany');
  assert.equal(c.text('place-note'), 'Aachen, Germany: 50.8° N, 6.1° E.');
});
