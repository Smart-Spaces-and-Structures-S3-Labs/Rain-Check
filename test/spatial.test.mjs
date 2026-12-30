import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGlb, readObj, readStl } from '../src/lib/spatial/read/mesh.ts';
import { readPly } from '../src/lib/spatial/read/ply.ts';
import { readLas } from '../src/lib/spatial/read/las.ts';
import { bcf, csv, zip } from '../src/lib/spatial/files.ts';

const bytes = (s) => new TextEncoder().encode(s);
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);

/** A LAS 1.2 file, point format 2, from [x, y, z, class, red] rows. */
const las = (points, { vlr } = {}) => {
  const extra = vlr ? 54 + vlr.length : 0;
  const v = new DataView(new ArrayBuffer(227 + extra + points.length * 26));
  const u8 = new Uint8Array(v.buffer);
  u8.set(bytes('LASF'));
  v.setUint8(24, 1);
  v.setUint8(25, 2);
  v.setUint16(94, 227, true);
  v.setUint32(96, 227 + extra, true);
  v.setUint32(100, vlr ? 1 : 0, true);
  v.setUint8(104, 2);
  v.setUint16(105, 26, true);
  v.setUint32(107, points.length, true);
  for (const o of [131, 139, 147]) v.setFloat64(o, 0.001, true);
  [500000, 5800000, 0].forEach((x, i) => v.setFloat64(155 + i * 8, x, true));
  if (vlr) {
    v.setUint16(227 + 18, 34735, true);
    v.setUint16(227 + 20, vlr.length, true);
    u8.set(vlr, 227 + 54);
  }
  points.forEach(([x, y, z, cls, red], i) => {
    const at = 227 + extra + i * 26;
    [x - 500000, y - 5800000, z].forEach((c, k) =>
      v.setInt32(at + k * 4, Math.round(c * 1000), true),
    );
    v.setUint8(at + 15, cls);
    v.setUint16(at + 20, red, true);
  });
  return u8;
};

test('a scan in map coordinates keeps its millimetres', async () => {
  const points = [
    [500012.345, 5800001.234, 3.21, 6, 65535],
    [500013.345, 5800002.234, 4.21, 2, 256],
  ];
  const s = await readLas(las(points), 'a.las', 0.02);
  assert.equal(s.sourceCount, 2);
  points.forEach((p, i) => {
    for (let k = 0; k < 3; k++) near(s.positions[i * 3 + k] + s.origin[k], p[k], 1e-5);
  });
  assert.deepEqual([...s.classes], [6, 2]);
  assert.deepEqual([s.colors[0], s.colors[3]], [255, 1]);
});

test('a scan is thinned by grid cell, and says how many points it had', async () => {
  const points = Array.from({ length: 1000 }, (_, i) => [
    500000 + (i % 10) * 0.001,
    5800000,
    i < 500 ? 0.005 : 1,
    1,
    0,
  ]);
  const s = await readLas(las(points), 'a.las', 0.02);
  assert.equal(s.sourceCount, 1000);
  assert.equal(s.positions.length / 3, 2);
  assert.equal(s.classes, null);
});

test('a scan in feet becomes metres', async () => {
  const keys = new DataView(new ArrayBuffer(16));
  [1, 1, 0, 1, 3076, 0, 1, 9002].forEach((v, i) => keys.setUint16(i * 2, v, true));
  const s = await readLas(
    las([[500000, 5800000, 10, 0, 0]], { vlr: new Uint8Array(keys.buffer) }),
    'a.las',
    0.02,
  );
  near(s.positions[2] + s.origin[2], 3.048, 1e-5);
  assert.equal(s.warnings.length, 1);
});

test('PLY with faces is a mesh, and without them a scan', () => {
  const head = (n, faces) =>
    `ply\nformat ascii 1.0\nelement vertex ${n}\nproperty float x\nproperty float y\nproperty float z\n${faces ? `element face ${faces}\nproperty list uchar int vertex_indices\n` : ''}end_header\n`;
  const v = '0 0 0\n1 0 0\n1 1 0\n0 1 0\n';
  const mesh = readPly(bytes(`${head(4, 1)}${v}4 0 1 2 3\n`), 'a.ply', 0.02);
  assert.equal(mesh.kind, 'model');
  assert.equal(mesh.triElement.length, 2);
  const scan = readPly(bytes(head(4, 0) + v), 'a.ply', 0.02);
  assert.equal(scan.kind, 'scan');
  assert.equal(scan.positions.length, 12);
  assert.throws(() => readPly(bytes(head(9, 0) + v), 'a.ply', 0.02), /PLY/);
});

test('PLY counts that make no sense neither hang the reader nor get through', () => {
  const file = (count, extra = '') =>
    bytes(
      `ply\nformat ascii 1.0\n${extra}element vertex ${count}\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n1 0 0\n`,
    );
  // An element without properties takes no room in the file, however many there are.
  const scan = readPly(file(2, 'element empty 1000000000000000\n'), 'a.ply', 0.02);
  assert.equal(scan.positions.length, 6);
  for (const count of ['-1', '1.5', 'many', '1e400', ''])
    assert.throws(() => readPly(file(count), 'a.ply', 0.02), /PLY/, count);
});

test('OBJ groups become elements, and a model kilometres wide is in millimetres', () => {
  const m = readObj(
    bytes('o A\nv 0 0 0\nv 9000 0 0\nv 0 9000 0\nf 1 2 3\ng B\nf -3 -2 -1\n'),
    'a.obj',
  );
  assert.deepEqual(
    m.elements.map((e) => e.name),
    ['A', 'B'],
  );
  assert.deepEqual([...m.triElement], [0, 1]);
  near(m.bounds.max[0], 9);
});

test('a file without a unit is read as its size suggests, or as the visitor says', () => {
  const box = (x, y, z) => bytes(`v 0 0 0\nv ${x} ${y} 0\nv 0 0 ${z}\nf 1 2 3`);
  const size = (m) => m.bounds.max.map((v, k) => Math.round((v - m.bounds.min[k]) * 1000) / 1000);
  for (const [file, unit, want] of [
    [box(1000, 800, 330), 'cm', [10, 8, 3.3]],
    [box(10000, 8000, 3300), 'mm', [10, 8, 3.3]],
    [box(10, 8, 3.3), 'm', [10, 8, 3.3]],
    // A long bridge is not a small room.
    [box(1200, 30, 60), 'm', [1200, 30, 60]],
  ]) {
    const m = readObj(file, 'a.obj');
    assert.deepEqual(m.read, { unit, up: 'z' });
    assert.deepEqual(size(m), want);
    assert.match(m.warnings[0], /doesn’t say its unit/);
  }
  const inches = readObj(box(400, 100, 300), 'a.obj', { unit: 'in', up: 'y' });
  assert.deepEqual(size(inches), [10.16, 7.62, 2.54]);
  const ply = (faces) =>
    bytes(
      `ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n${faces ? 'element face 1\nproperty list uchar int vertex_indices\n' : ''}end_header\n0 0 0\n100 0 0\n0 250 300\n${faces ? '3 0 1 2\n' : ''}`,
    );
  for (const faces of [true, false]) {
    const s = readPly(ply(faces), 'a.ply', 0.02, undefined, { unit: 'cm', up: 'y' });
    assert.deepEqual(size(s), [1, 3, 2.5]);
    assert.deepEqual(s.read, { unit: 'cm', up: 'y' });
  }
});

test('STL text is read', () => {
  const m = readStl(
    bytes('solid\nfacet\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 0 2\nendloop\n'),
    'a.stl',
  );
  assert.equal(m.triElement.length, 1);
  assert.equal(m.bounds.max[2], 2);
});

test('GLB turns Y up into Z up and applies the node’s place', () => {
  const xyz = new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0]);
  const json = JSON.stringify({
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Panel', translation: [0, 0, 5] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    bufferViews: [{ byteLength: 36 }],
  });
  const text = bytes(json.padEnd(Math.ceil(json.length / 4) * 4));
  const v = new DataView(new ArrayBuffer(28 + text.length + 36));
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(12, text.length, true);
  const out = new Uint8Array(v.buffer);
  out.set(text, 20);
  out.set(new Uint8Array(xyz.buffer), 28 + text.length);
  const m = readGlb(out, 'a.glb');
  assert.equal(m.elements[0].name, 'Panel');
  assert.deepEqual(m.bounds, { min: [0, -5, 0], max: [1, -5, 2] });
});

test('a CSV cell from the file can’t become a formula', () => {
  assert.equal(
    csv([
      ['a', 1.5],
      ['=1+1', 'x,"y"'],
    ]),
    '\ufeffa,1.5\r\n\'=1+1,"x,""y"""\r\n',
  );
});

test('a ZIP lists its files, and a BCF escapes names and leaves out what is no GUID', () => {
  const z = zip([{ name: 'a.txt', data: 'hello' }]);
  assert.deepEqual([...z.subarray(0, 4)], [0x50, 0x4b, 3, 4]);
  const text = new TextDecoder('latin1').decode(
    bcf(
      [
        {
          title: 'Door <1> & wall',
          description: '',
          guids: ['1hOSvn6df7F8_7GcBWlRGQ', 'nope'],
          camera: { position: [1, 2, 3], direction: [0, 1, 0], up: [0, 0, 1], fov: 45 },
        },
      ],
      'Passage',
    ),
  );
  assert.match(text, /Door &lt;1&gt; &amp; wall/);
  assert.match(text, /IfcGuid="1hOSvn6df7F8_7GcBWlRGQ"/);
  assert.doesNotMatch(text, /nope/);
});
