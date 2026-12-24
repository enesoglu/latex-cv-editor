import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const harnessDir = dirname(fileURLToPath(import.meta.url));

/**
 * Build config for the StrictMode harness: a development-mode bundle (React's
 * dev build double-invokes effects under StrictMode) served by the e2e
 * preview server under /strict/ next to the production bundle. The harness
 * directory is the build root, so its index.html lands at dist/strict/.
 */
export default defineConfig({
  plugins: [react()],
  base: '/strict/',
  root: harnessDir,
  // Force React's development build (StrictMode double-invokes effects only
  // there); --mode development alone does not always rewrite NODE_ENV.
  define: {
    'process.env.NODE_ENV': JSON.stringify('development'),
  },
  build: {
    outDir: resolve(harnessDir, '../../../dist/strict'),
    emptyOutDir: true,
  },
});
