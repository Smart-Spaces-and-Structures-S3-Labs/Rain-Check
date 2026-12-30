// @ts-check
import { defineConfig } from 'astro/config';

export default defineConfig({
  vite: {
    // The workers load their file readers on demand, which needs module workers.
    worker: {
      format: 'es',
      rollupOptions: { output: { entryFileNames: '_astro/worker/[name].[hash].js' } },
    },
  },
});
