/** Starts the analysis in a worker and hands its answers to the page. */
import { startWorker } from '../spatial/worker-url.ts';
import workerUrl from './water.worker.ts?worker&url';
import type { Prepared } from './input.ts';
import type { Ask, Reply, View, Ways } from './water.worker.ts';

export interface Handlers {
  onStep(text: string, ratio: number | null): void;
  /** The top of a scan, to be used in its place from now on. */
  onReady?(ready: Prepared): void;
  /** The model is ready to draw, with the rain on it. The ways of the water follow. */
  onView(view: View): void;
  onWays(ways: Ways): void;
  onError(text: string): void;
}

export function start(ask: Ask, on: Handlers): () => void {
  const worker = startWorker(workerUrl);
  let stopped = false;
  const stop = () => {
    stopped = true;
    worker.terminate();
  };
  worker.addEventListener('error', () => {
    if (stopped) return;
    stop();
    on.onError('The check could not run in this browser. Reload the page and try again.');
  });
  worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
    if (stopped) return;
    if ('step' in data) on.onStep(data.step, data.ratio);
    else if ('ready' in data) on.onReady?.(data.ready);
    else if ('view' in data) on.onView(data.view);
    else if ('error' in data) {
      stop();
      on.onError(data.error);
    } else {
      stop();
      on.onWays(data.ways);
    }
  });
  worker.postMessage(ask);
  return stop;
}
