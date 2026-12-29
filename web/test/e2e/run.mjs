/**
 * `npm run e2e`: build the app, start `vite preview` on port 5230 (or E2E_PORT), run the
 * Playwright suite against it, then stop the server. Building here (instead of
 * trusting an existing dist/) guarantees the tests always run against the
 * current sources; a stale dist would pass silently otherwise.
 *
 * Extra arguments are forwarded to the Playwright CLI, e.g.
 *   npm run e2e -- --grep compile
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const PORT = Number(process.env.E2E_PORT) || 5230;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const webDir = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const playwrightCli = join(webDir, 'node_modules', '@playwright', 'test', 'cli.js');

if (!existsSync(playwrightCli)) {
  console.error('e2e: @playwright/test is not installed; run `npm install` in web/.');
  process.exit(1);
}

console.log('e2e: building web/ ...');
await build({ logLevel: 'warn' });

console.log('e2e: building StrictMode harness (development mode) into dist/strict ...');
await build({
  mode: 'development',
  configFile: 'test/e2e/strict/vite.config.ts',
  logLevel: 'warn',
});

console.log(`e2e: starting preview server on ${BASE_URL} ...`);
const server = await preview({
  preview: { port: PORT, strictPort: true, host: '127.0.0.1' },
  logLevel: 'warn',
});

let done = false;
async function shutdown(code) {
  if (done) return;
  done = true;
  try {
    await server.close();
  } catch {
    // ignore close errors during forced shutdown
  }
  process.exit(code);
}

const child = spawn(process.execPath, [playwrightCli, 'test', ...process.argv.slice(2)], {
  cwd: webDir,
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_BASE_URL: BASE_URL },
});

child.on('close', (code) => void shutdown(code ?? 1));
child.on('error', (err) => {
  console.error('e2e: failed to run Playwright:', err);
  void shutdown(1);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
    void shutdown(130);
  });
}
