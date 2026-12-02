import { defineConfig, devices, type Project } from '@playwright/test';

/**
 * UI e2e (docs/testing/TEST_STRATEGY.md): the real frontend on the Vite dev
 * server, the Rust core replaced in the page by the unit tests' fake core
 * (`src/test/e2eBoot.ts`, injected by `e2e/support/app.ts`). Hermetic: no
 * Tauri window, no network, no SSH.
 *
 *   pnpm --filter @jafari-terminal/desktop e2e                 # smoke
 *   E2E_VISUAL=1 pnpm --filter @jafari-terminal/desktop e2e --project=visual
 *
 * The visual project (screenshots, `@visual`) is opt-in: its baselines are
 * per machine (fonts, rendering) and live outside git, in
 * node_modules/.cache/jafari-visual; the first run records them
 * (`--update-snapshots`), later runs compare.
 */
const PORT = Number(process.env.E2E_PORT ?? 5199);
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Desktop Chrome says «Windows»: the page takes Windows defaults (`app/platform.ts`),
// so Windows-only paths such as menus drawn in the page (ADR-0020 §6) run here too.
const desktop = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1280, height: 800 },
  locale: 'ru-RU',
  timezoneId: 'UTC',
};

const smoke: Project = {
  name: 'smoke',
  testIgnore: /visual\.spec\.ts$/,
  use: desktop,
};

const visual: Project = {
  name: 'visual',
  testMatch: /visual\.spec\.ts$/,
  use: { ...desktop, deviceScaleFactor: 1 },
};

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: {
    timeout: 5_000,
    toHaveScreenshot: {
      // Antialiasing and font hinting differ between runs; layout breaks do not hide in 1 %.
      maxDiffPixelRatio: 0.01,
      threshold: 0.2,
      animations: 'disabled',
      caret: 'hide',
    },
  },
  snapshotPathTemplate: 'node_modules/.cache/jafari-visual/{arg}-{platform}{ext}',
  fullyParallel: true,
  // A shared dev machine: two browsers are plenty for a few dozen seconds of tests.
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
  },
  projects: process.env.E2E_VISUAL ? [smoke, visual] : [smoke],
  webServer: {
    // Its own port (not Tauri's 5174), so a running `tauri dev` is never reused or blocked.
    command: `node ./node_modules/vite/bin/vite.js --config e2e/vite.config.ts --port ${PORT} --strictPort --host 127.0.0.1`,
    url: BASE_URL,
    reuseExistingServer: false,
    // e2e/vite.config.ts imports the app's config the TypeScript way (no extension).
    env: { VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' },
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
