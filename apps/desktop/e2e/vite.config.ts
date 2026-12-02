import { mergeConfig, type UserConfig } from 'vite';

import base from '../vite.config';

/**
 * The dev server for the Playwright suite: the app's config, plus
 * - the e2e boot module as a dependency-scan entry, so `@tauri-apps/api/mocks`
 *   is pre-bundled at start instead of found mid-test (Vite would reload the
 *   page then);
 * - its own dependency cache, so it never re-optimises under another dev server;
 * - no HMR and no file watching: a run sees one consistent module graph even
 *   while files change on disk.
 */
const config: UserConfig = mergeConfig(base, {
  cacheDir: 'node_modules/.vite-e2e',
  optimizeDeps: { entries: ['index.html', 'src/test/e2eBoot.ts'] },
  server: { hmr: false },
});
// After the merge: mergeConfig skips null values.
config.server = { ...config.server, watch: null };

export default config;
