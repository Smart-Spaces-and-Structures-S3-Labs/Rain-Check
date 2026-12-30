/** Reads a file off the page's own thread. It gets one file, sends one model or scan back, and is then closed. */
import wasmIfc from 'web-ifc/web-ifc.wasm?url';
import wasmLaz from 'laz-perf/lib/worker/laz-perf.wasm?url';
import {
  SpatialError,
  transferables,
  type OpenOptions,
  type Progress,
  type Spatial,
} from './types.ts';

export type ReadRequest = { file: File; spacing: number } & Pick<OpenOptions, 'unit' | 'up'>;
export type ReadReply = { progress: Progress } | { done: Spatial } | { error: string };

const post = (r: ReadReply, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(r, transfer);
const onProgress = (progress: Progress) => post({ progress });

async function read({ file, spacing, ...said }: ReadRequest): Promise<Spatial> {
  onProgress({ stage: 'Opening the file', ratio: null });
  const kind = /\.(\w+)$/.exec(file.name)?.[1]?.toLowerCase() ?? '';
  const bytes = new Uint8Array(await file.arrayBuffer());
  switch (kind) {
    case 'ifc': {
      const [{ IfcAPI, LogLevel }, { readIfc }] = await Promise.all([
        import('web-ifc'),
        import('./read/ifc.ts'),
      ]);
      const api = new IfcAPI();
      await api.Init(() => new URL(wasmIfc, location.href).href, true);
      api.SetLogLevel(LogLevel.LOG_LEVEL_OFF);
      return readIfc(api, bytes, file.name, onProgress);
    }
    case 'las':
    case 'laz': {
      const { readLas } = await import('./read/las.ts');
      const laz = async () => {
        const { default: create } = await import('laz-perf/lib/worker/laz-perf.js');
        return create({ locateFile: () => new URL(wasmLaz, location.href).href });
      };
      return readLas(bytes, file.name, spacing, laz, onProgress);
    }
    case 'ply':
      return (await import('./read/ply.ts')).readPly(bytes, file.name, spacing, onProgress, said);
    case 'obj':
      return (await import('./read/mesh.ts')).readObj(bytes, file.name, said);
    case 'stl':
      return (await import('./read/mesh.ts')).readStl(bytes, file.name, said);
    case 'glb':
      return (await import('./read/mesh.ts')).readGlb(bytes, file.name);
    default:
      throw new SpatialError(
        kind === 'ifczip' || kind === 'zip'
          ? 'Please unzip the file first and open the .ifc inside it.'
          : 'This kind of file isn’t supported. Open an IFC, LAS, LAZ, PLY, OBJ, STL or GLB file.',
      );
  }
}

self.addEventListener('message', (e: MessageEvent<ReadRequest>) => {
  read(e.data).then(
    (done) => post({ done }, transferables(done)),
    (e: unknown) =>
      post({
        error:
          e instanceof SpatialError
            ? e.message
            : e instanceof RangeError
              ? 'The file is too large for this browser’s memory. Export a part of it.'
              : 'Something went wrong while reading this file.',
      }),
  );
});
