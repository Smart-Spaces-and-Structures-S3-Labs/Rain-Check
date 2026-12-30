// What Rain Check takes from a building model: its parts, their outlets, and where the ground is.
// Run with: node --test scripts/rain-check-input.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { above, groundIn } from '../src/lib/rain-check/ground.ts';
import { fromModels } from '../src/lib/rain-check/input.ts';
import { falls, onWall, steady } from '../src/lib/rain-check/rain.ts';
import { tellGround, tellLeft } from '../src/lib/rain-check/tell.ts';
import { buildWorld } from '../src/lib/rain-check/world.ts';
import { bar, box, model, near, part, whole } from './lib/rain-check.mjs';

/** A model as the shared file reader hands it over. Each element has at least a class, a name and its triangles. */
const file = (list, { storeys = [], origin = [0, 0, 0] } = {}) => {
  const tris = list.flatMap((e) => e.tris);
  const positions = Float32Array.from(tris.flat(2));
  const side = (a, pick) => tris.reduce((v, t) => pick(v, ...t.map((p) => p[a])), pick());
  let at = 0;
  return {
    kind: 'model',
    name: 'test.ifc',
    format: 'ifc',
    schema: 'IFC4',
    origin,
    bounds: {
      min: [0, 1, 2].map((a) => side(a, Math.min)),
      max: [0, 1, 2].map((a) => side(a, Math.max)),
    },
    positions,
    indices: Uint32Array.from({ length: tris.length * 3 }, (_, i) => i),
    triElement: Uint32Array.from(list.flatMap((e, i) => e.tris.map(() => i))),
    triColor: new Uint8Array(tris.length * 4),
    elements: list.map((e, i) => {
      const firstTriangle = at;
      at += e.tris.length;
      return {
        expressId: i,
        guid: '',
        ifcClass: e.cls,
        name: e.name,
        typeName: e.type ?? '',
        predefinedType: e.predefined ?? '',
        tag: '',
        path: [],
        storey: e.storey ?? -1,
        terrain: e.terrain ?? false,
        firstTriangle,
        triangleCount: e.tris.length,
        facts: {},
      };
    }),
    storeys: storeys.map(([name, z]) => ({ expressId: 0, guid: '', name, z })),
    spaces: [],
    warnings: [],
  };
};
const cube = (cls, name, more = {}) => ({ cls, name, tris: box(0, 1, 0, 1, 0, 1), ...more });
/** The names of the parts that are left in the check. */
const kept = (list) => {
  const { input } = fromModels([file(list)]);
  return [...new Set(input.triPart)].map((i) => input.parts[i].name);
};

test('a part whose class says what it is stays, whatever its name reminds of', () => {
  const names = [
    ['IfcSlab', 'Car park deck'],
    ['IfcSlab', 'Vehicle ramp slab'],
    ['IfcRoof', 'Bike shed roof'],
    ['IfcRoof', 'Auto workshop roof'],
    ['IfcSlab', 'Tree house deck'],
    ['IfcWall', 'Person'],
    ['IfcColumn', 'Tree 4'],
    ['IfcPlate', 'Vegetation layer'],
  ];
  assert.deepEqual(
    kept(names.map(([cls, name]) => cube(cls, name))),
    names.map(([, name]) => name),
  );
  // The same building, so the same rain.
  const [a, b] = ['Car park deck', 'Parking deck'].map((name) => {
    const deck = { cls: 'IfcSlab', name, tris: box(0, 10, 0, 10, 3, 3.3) };
    const wall = { cls: 'IfcWall', name: 'Wall', tris: box(0, 10, 0, 0.3, 0, 3) };
    return whole(fromModels([file([wall, deck])]).input, { storm: steady(10, 5, 180) }).total;
  });
  assert.equal(a, b);
  assert.ok(a > 1000);
});

test('plants, people and vehicles are left out by name only where the class says nothing, and that is told', () => {
  const plants = ['RPC Tree - Deciduous:Hawthorn', 'Tree_04', 'Laubbaum 3D', 'Person', 'Car 2'];
  const built = ['Car park deck', 'tree grate', 'Bike_shed', 'Tree column', 'Carport', 'Autoclave'];
  for (const cls of ['IfcBuildingElementProxy', 'Mesh', '']) {
    const list = [...plants, ...built].map((name) => cube(cls, name));
    assert.deepEqual(kept(list), built, cls);
    assert.deepEqual(fromModels([file(list)]).left.named, plants, cls);
  }
  const list = [
    ...plants.map((name) => cube('IfcBuildingElementProxy', name)),
    cube('IfcGeographicElement', 'Lime', { predefined: 'VEGETATION' }),
    ...['Desk', 'Chair'].map((name) => cube('IfcFurniture', name)),
    cube('IfcReinforcingBar', 'Bar'),
    // Nothing to see, so nothing to tell.
    cube('IfcReinforcingBar', 'Bar without a shape', { tris: [] }),
    cube('IfcSpace', 'Kitchen'),
    cube('IfcSlab', 'Floor'),
  ];
  const { input, left } = fromModels([file(list)]);
  assert.deepEqual([...new Set(input.triPart)], [list.length - 1]);
  assert.deepEqual(tellLeft(left), [
    'Left out here: furniture (2), reinforcement (1).',
    'Left out as plants, people or vehicles, going by their names: 6 parts, such as “RPC Tree - Deciduous:Hawthorn”, “Tree_04”, “Laubbaum 3D”.',
  ]);
  assert.deepEqual(tellLeft(fromModels([file([cube('IfcSlab', 'Floor')])]).left), []);
});

test('outlets are known by their names, and a roof that slopes to one is still a roof', () => {
  const role = (cls, name, more) => fromModels([file([cube(cls, name, more)])]).input.parts[0].role;
  for (const name of [
    'Drain',
    'Drain:Standard:123456',
    'Roof_Drain',
    'Scupper',
    'Dachablauf DN 100',
  ])
    assert.equal(role('IfcFlowTerminal', name), 'drain', name);
  assert.equal(role('IfcSlab', 'Drain'), 'drain');
  for (const name of ['Dachrinne', 'Box gutter', 'Rainwater pipe'])
    assert.equal(role('IfcBuildingElementProxy', name), 'gutter', name);
  assert.equal(role('IfcWall', 'Dachrinne'), 'gutter');
  for (const [cls, name] of [
    ['IfcRoof', 'Flat roof - slope to drain'],
    ['IfcRoof', 'Roof with gutter'],
    ['IfcSlab', 'Floor above the roof drain'],
    ['IfcCovering', 'Drain mat'],
    ['IfcCovering', 'Tapered insulation, slope to drain'],
    ['IfcCovering', 'Drainage layer'],
  ])
    assert.equal(role(cls, name), undefined, name);
  assert.equal(role('Mesh', 'Terrain'), 'ground');
  assert.equal(role('Mesh', 'Surface 12'), undefined);
  assert.equal(role('IfcBuildingElementProxy', 'Surface:123'), 'ground');
});

// ---- The ground.

/** A house of 10 by 8 m with a flat roof on a basement. `low` is the height of its ground floor in the file. */
const onBasement = (low, names, windows = []) => {
  const storeys = [low - 3, low, low + 3].map((z, i) => [names[i], z]);
  const at = (z) => low + z;
  return file(
    [
      { cls: 'IfcWall', name: 'Basement', tris: box(0, 10, 0, 8, at(-3), at(-0.3)) },
      { cls: 'IfcSlab', name: 'Floor', tris: box(0, 10, 0, 8, at(-0.3), at(0)) },
      { cls: 'IfcWall', name: 'Walls', tris: box(0, 10, 0, 8, at(0), at(6)) },
      ...windows.map(([storey, z]) => ({
        cls: 'IfcWindow',
        name: 'Window',
        storey,
        tris: box(2, 3, -0.01, 0, at(z), at(z + 1)),
      })),
    ],
    { storeys },
  );
};

test('no rain falls on what lies below the ground, at any height above the sea', () => {
  const storm = steady(10, 5, 225);
  // By hand: the roof, and the two walls that the wind blows on, down to 0.15 m below the ground floor.
  const roof = falls(storm) * 80;
  const want = roof + onWall(storm, 180) * 10 * 6.15 + onWall(storm, 270) * 8 * 6.15;
  for (const low of [0, 52, 1234.5]) {
    const { input, ground } = fromModels([
      onBasement(low, ['Basement', 'Ground floor', 'Upper floor']),
    ]);
    near(ground.z, low - 0.15, 1e-6);
    const m = whole(input, { ground: ground.z, storm });
    near(m.total, want, want * 0.001, `at ${low} m`);
    near(m.world.min[2], low - 0.15, 1e-3);
    // All of it gets to the ground, and nothing goes on below.
    near(m.ends.ground, m.total, 1e-6 * m.total);
    assert.ok(Math.min(...m.paths.z.subarray(0, m.paths.size)) > low - 0.152);
    // With the basement in the rain, it would be a lot more.
    const wet = whole(input, { rules: { ground: ground.z }, storm });
    assert.ok(wet.total > want * 1.2);
  }
});

test('the ground is found by the names of the storeys, their heights, or the windows', () => {
  const by = (names, low = 0, windows) => groundOf(onBasement(low, names, windows));
  const groundOf = (...models) =>
    groundIn(
      models.map((m) => ({
        model: m,
        up: m.origin[2] - models[0].origin[2],
        soil: m.elements.map((e) => e.terrain),
      })),
    );
  for (const [below, name, over] of [
    ['Basement', 'Ground Floor', 'First Floor'],
    ['Lower Ground Floor', 'Ground', 'First'],
    ['Untergeschoss', 'Erdgeschoß', '1. Obergeschoss'],
    ['01_UG_RDOK', '02_EG_RDOK', '03_OG1_RDOK'],
    ['-1 kelder', '00 begane grond', '01 verdieping'],
    ['Sous-sol', 'Rez-de-chaussée', 'Étage 1'],
    ['S01', 'N00-ref', 'N01'],
    ['Sótano', 'Planta Baja', 'Planta 1'],
    ['Interrato', 'Piano Terra', 'Piano Primo'],
    ['Cave', 'Térreo', 'Piso 1'],
    ['Level -1', 'Level 0', 'Level 1'],
    ['Piwnica', 'Parter', 'Piętro 1'],
  ])
    for (const low of [0, 52]) {
      const g = by([below, name, over], low);
      assert.deepEqual([g.by, g.storey], ['storey', name]);
      near(g.z, low - 0.15, 1e-6, name);
    }
  // Names that don't tell: the storey at the file's zero, unless it is called a basement.
  assert.equal(by(['Level 1', 'Level 2', 'Level 3']).storey, 'Level 2');
  assert.equal(by(['T/FDN', 'A', 'B']).storey, 'A');
  // Nothing at zero either: the lowest storey with about as many windows as the others have.
  const none = ['L1', 'L2', 'L3'];
  const row = (storey, z, n) => Array.from({ length: n }, () => [storey, z]);
  assert.equal(by(none, 52, [...row(1, 1, 6), ...row(2, 4, 6)]).storey, 'L2');
  assert.equal(by(none, 52, [...row(0, -2, 1), ...row(1, 1, 6), ...row(2, 4, 6)]).storey, 'L2');
  assert.equal(by(none, 52, [...row(0, -2, 5), ...row(1, 1, 6), ...row(2, 4, 6)]).storey, 'L1');
  // Nothing to go by.
  const lost = by(none, 52);
  assert.deepEqual([lost.by, lost.z], ['lowest', 49]);
  // Windows of a basement hint at a ground that lies lower.
  const half = by(['Keller', 'EG', 'OG'], 0, [...row(0, -2, 3), ...row(1, 1, 4)]);
  near(half.z, -0.15, 1e-6);
  assert.equal(half.windows, 3);
  assert.match(tellGround(half)[0], /150\smm below the storey “EG”.* 3 windows lie lower/);

  // Terrain in one of two files beats the storeys of the other. Its sides don't count, and its file may lie elsewhere.
  const land = file(
    [{ cls: 'IfcSite', name: 'Land', terrain: true, tris: box(-20, 30, -20, 28, -9, -1) }],
    { origin: [0, 0, 1] },
  );
  const both = groundOf(onBasement(0, ['Basement', 'Ground floor', 'Upper floor']), land);
  assert.deepEqual([both.by, both.z], ['terrain', 0]);
  assert.deepEqual(tellGround(both), []);
  // One storey over a basement that is as high.
  const low = file([{ cls: 'IfcWall', name: 'All', tris: box(0, 9, 0, 9, -3, 2.7) }], {
    storeys: [
      ['Basement', -3],
      ['Living', 0],
    ],
  });
  near(groundOf(low).z, -0.15, 1e-6);
});

test('the cut at the ground is exact, and what hung together still does', () => {
  let seed = 7;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const turned = () => {
    const [a, b, s, x, y] = [r() * 6, r() * 6, 0.5 + r() * 2, r() * 8, r() * 8];
    const turn = ([u, v, w]) => {
      const [p, q] = [u * Math.cos(a) - v * Math.sin(a), u * Math.sin(a) + v * Math.cos(a)];
      return [x + p, y + q * Math.cos(b) - w * Math.sin(b), q * Math.sin(b) + w * Math.cos(b)];
    };
    return box(-s, s, -1, 1, -0.7, 0.7).map((t) => t.map(turn));
  };
  /** Square metres of a triangle above a height, by the way a polygon is cut. */
  const over = (tri, z) => {
    const rim = tri.flatMap((p, k) => {
      const q = tri[(k + 1) % 3];
      const f = (z - p[2]) / (q[2] - p[2]);
      const here = p[2] >= z ? [p] : [];
      return p[2] >= z === q[2] >= z ? here : [...here, p.map((v, a) => v + (q[a] - v) * f)];
    });
    const sum = [0, 0, 0];
    for (let k = 2; k < rim.length; k++) {
      const [u, v] = [rim[k - 1], rim[k]].map((e) => e.map((w, a) => w - rim[0][a]));
      [1, 2, 0].forEach((b, a) => (sum[a] += u[b] * v[(b + 1) % 3] - u[(b + 1) % 3] * v[b]));
    }
    return Math.hypot(...sum) / 2;
  };
  const list = Array.from({ length: 30 }, (_, i) => part(`body ${i}`, turned()));
  list.push(part('land', box(-20, 30, -20, 30, -1, 0.05), { role: 'ground' }));
  const uncut = buildWorld(model(list));
  for (const z of [-0.4, 0, 0.123]) {
    const w = above(uncut, z);
    const areaOf = (t) =>
      over(
        [0, 3, 6].map((k) => [...w.corners.subarray(t * 9 + k, t * 9 + k + 3)]),
        -100,
      );
    list.forEach((p, i) => {
      let area = 0;
      for (let t = 0; t < w.count; t++) if (w.part[t] === i) area += areaOf(t);
      const want = p.tris.reduce((s, t) => s + over(t, p.role ? -100 : z), 0);
      near(area, want, 1e-4 * (1 + want), p.name);
    });
    for (let t = 0; t < w.count; t++) {
      // Part after part, each with its own normals.
      assert.ok(!t || w.part[t] >= w.part[t - 1]);
      const at = (k) => [...w.corners.subarray(t * 9 + k * 3, t * 9 + k * 3 + 3)];
      const [u, v] = [at(1), at(2)].map((e) => e.map((x, a) => x - at(0)[a]));
      const n = [1, 2, 0].map((b) => u[b] * v[(b + 1) % 3] - u[(b + 1) % 3] * v[b]);
      near(n.reduce((s, x, a) => s + x * w.normal[t * 3 + a], 0) / Math.hypot(...n), 1, 1e-3);
      for (let k = 0; k < 3; k++) {
        const [a, b] = [at(k), at((k + 1) % 3)];
        assert.ok(list[w.part[t]].role || a[2] > z - 1e-5);
        // Only along the ground does a closed body end.
        const o = w.link[t * 3 + k];
        const onGround = Math.abs(a[2] - z) < 1e-5 && Math.abs(b[2] - z) < 1e-5;
        if (!onGround)
          assert.ok(o >= 0 && w.part[o] === w.part[t], `an edge of ${w.part[t]} is open`);
      }
    }
  }
  assert.equal(above(uncut, -30), uncut);
  assert.equal(above(buildWorld(model([list[0]])), 30).count, 0);
});

test('water that comes down inside a house is inside, even where the file has no floor', () => {
  const walls = part(
    'walls',
    [
      box(0, 8, 0, 0.3, -0.5, 3),
      box(0, 8, 5.7, 6, -0.5, 3),
      box(0, 0.3, 0.3, 5.7, -0.5, 3),
      box(7.7, 8, 0.3, 5.7, -0.5, 3),
    ].flat(),
    { cls: 'IfcWall' },
  );
  // Two halves of a roof that leave a slot of 0.4 m between them, and fall away from it.
  const halves = [
    [-0.5, 2.8, 3.2, 3.4],
    [3.2, 6.5, 3.4, 3.2],
  ].map(([from, to, a, b]) =>
    bar(
      [
        [from, 3],
        [to, 3],
        [to, b],
        [from, a],
      ],
      -0.5,
      8.5,
    ),
  );
  const roof = part('roof', halves.flat(), { cls: 'IfcRoof' });
  // Below the slot, a board leads the water into the middle of the room, or to the wall.
  for (const end of [4.5, 5.7]) {
    const section = [
      [2.5, 2.3],
      [end, 2],
      [end, 2.05],
      [2.5, 2.35],
    ];
    const board = part('board', bar(section, 1, 7), { cls: 'IfcPlate' });
    const { ends } = whole([walls, roof, board], { ground: 0, size: 0.05 });
    near(ends.indoors, 0.4 * 6 * 10, 1.5, `with a board up to ${end}`);
    near(ends.ground, 6.6 * 9 * 10, 3);
  }
});
