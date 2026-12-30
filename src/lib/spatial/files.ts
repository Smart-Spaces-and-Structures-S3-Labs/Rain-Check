/** Files that a tool hands to the visitor: CSV tables, and BCF issues that BIM tools such as Solibri can open. */
import type { Vec3 } from './types.ts';

const utf8 = new TextEncoder();

/** Saves a file from the page. Nothing goes over the network. */
export function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A table for spreadsheets. A cell that would start a formula is quoted, because names come from the visitor's file. */
export function csv(rows: readonly (readonly (string | number)[])[]): string {
  const cell = (v: string | number) => {
    if (typeof v === 'number') return String(v);
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\n\r;]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  // The mark at the start tells Excel that the text is UTF-8.
  return `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A ZIP file without compression. */
export function zip(files: readonly { name: string; data: string | Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const index: Uint8Array[] = [];
  let at = 0;
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = utf8.encode(f.name);
    const data = typeof f.data === 'string' ? utf8.encode(f.data) : f.data;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    const entry = new DataView(new ArrayBuffer(46));
    local.setUint32(0, 0x04034b50, true);
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    for (const [v, o] of [
      [local, 4],
      [entry, 6],
    ] as const) {
      v.setUint16(o, 20, true);
      v.setUint16(o + 2, 0x0800, true); // names are UTF-8
      v.setUint16(o + 6, time, true);
      v.setUint16(o + 8, date, true);
      v.setUint32(o + 10, crc, true);
      v.setUint32(o + 14, data.length, true);
      v.setUint32(o + 18, data.length, true);
      v.setUint16(o + 22, name.length, true);
    }
    entry.setUint32(42, at, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    index.push(new Uint8Array(entry.buffer), name);
    at += 30 + name.length + data.length;
  }
  const size = index.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, at, true);
  const out = new Uint8Array(at + size + 22);
  let o = 0;
  for (const p of [...parts, ...index, new Uint8Array(end.buffer)]) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export interface BcfCamera {
  /** In the file's own coordinates: add the model's `origin`. Metres, Z up. */
  position: Vec3;
  direction: Vec3;
  up: Vec3;
  /** Vertical field of view, in degrees. */
  fov: number;
}

export interface BcfTopic {
  title: string;
  description: string;
  type?: string;
  /** IFC GUIDs of the elements it is about. They come up selected. */
  guids: readonly string[];
  camera: BcfCamera;
  /** PNG data URL. */
  snapshot?: string;
}

const xml = (s: string) =>
  s
    // XML 1.0 forbids most control characters.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A BCF 2.1 file, the version that the most BIM tools read. */
export function bcf(topics: readonly BcfTopic[], author: string): Uint8Array {
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const date = new Date().toISOString();
  const files: { name: string; data: string | Uint8Array }[] = [
    {
      name: 'bcf.version',
      data: `${head}<Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>`,
    },
  ];
  const vec = (tag: string, v: Vec3) =>
    `<${tag}><X>${v[0]}</X><Y>${v[1]}</Y><Z>${v[2]}</Z></${tag}>`;
  topics.forEach((t, i) => {
    const id = crypto.randomUUID();
    const view = crypto.randomUUID();
    const png = t.snapshot?.startsWith('data:image/png;base64,')
      ? Uint8Array.from(atob(t.snapshot.slice(22)), (c) => c.charCodeAt(0))
      : null;
    files.push({
      name: `${id}/markup.bcf`,
      data: `${head}<Markup><Topic Guid="${id}" TopicType="${xml(t.type ?? 'Issue')}" TopicStatus="Open"><Title>${xml(t.title)}</Title><Index>${i + 1}</Index><CreationDate>${date}</CreationDate><CreationAuthor>${xml(author)}</CreationAuthor><Description>${xml(t.description)}</Description></Topic><Viewpoints Guid="${view}"><Viewpoint>viewpoint.bcfv</Viewpoint>${png ? '<Snapshot>snapshot.png</Snapshot>' : ''}</Viewpoints></Markup>`,
    });
    const guids = t.guids.filter((g) => /^[0-9A-Za-z_$]{22}$/.test(g));
    const selected = guids.map((g) => `<Component IfcGuid="${g}"/>`).join('');
    files.push({
      name: `${id}/viewpoint.bcfv`,
      data: `${head}<VisualizationInfo Guid="${view}"><Components>${selected ? `<Selection>${selected}</Selection>` : ''}<Visibility DefaultVisibility="true"/></Components><PerspectiveCamera>${vec('CameraViewPoint', t.camera.position)}${vec('CameraDirection', t.camera.direction)}${vec('CameraUpVector', t.camera.up)}<FieldOfView>${t.camera.fov}</FieldOfView></PerspectiveCamera></VisualizationInfo>`,
    });
    if (png) files.push({ name: `${id}/snapshot.png`, data: png });
  });
  return zip(files);
}
