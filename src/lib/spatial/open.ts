/** Opens a file that the visitor chose. It is read in a worker of this page and is never uploaded. */
import workerUrl from './read.worker.ts?worker&url';
import type { ReadReply, ReadRequest } from './read.worker.ts';
import { SpatialError, type OpenOptions, type Spatial } from './types.ts';
import { startWorker } from './worker-url.ts';

export { ACCEPT } from './types.ts';

export function openSpatial(file: File, options: OpenOptions = {}): Promise<Spatial> {
  const { onProgress, signal, spacing = 0.02, unit, up } = options;
  return new Promise((resolve, reject) => {
    const worker = startWorker(workerUrl);
    const end = () => {
      worker.terminate();
      signal?.removeEventListener('abort', stop);
    };
    const stop = () => {
      end();
      reject(new DOMException('Stopped', 'AbortError'));
    };
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop);
    worker.addEventListener('message', ({ data }: MessageEvent<ReadReply>) => {
      if ('progress' in data) onProgress?.(data.progress);
      else {
        end();
        if ('done' in data) resolve(data.done);
        else reject(new SpatialError(data.error));
      }
    });
    worker.addEventListener('error', () => {
      end();
      reject(new SpatialError('The reader could not start. Reload the page and try again.'));
    });
    worker.postMessage({ file, spacing, unit, up } satisfies ReadRequest);
  });
}
