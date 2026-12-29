import { defineConfig, createLogger } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';

// Suppress EPIPE/ECONNRESET noise from Vite's WS proxy.
// These happen every time the browser closes a WebSocket mid-proxy (page refresh,
// tab close, HMR reload). They are benign race conditions, not real errors.
const logger = createLogger();
const _origError = logger.error.bind(logger);
logger.error = (msg, opts) => {
  if (msg.includes('EPIPE') || msg.includes('ECONNRESET')) return;
  _origError(msg, opts);
};

/** The version the phone's This phone screen names (the bundle a phone loads is the Mac's). */
const { version: appVersion } = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string };

/**
 * Which commit this bundle is, for Settings → ADVANCED → About: two builds can share a version.
 * AASC_BUILD_COMMIT wins (a build made outside a checkout); null when neither is there.
 */
function buildCommit(): string | null {
  const given = process.env.AASC_BUILD_COMMIT?.trim();
  if (given) return given;
  try {
    return execFileSync('git', ['describe', '--always', '--dirty'], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export default defineConfig({
  customLogger: logger,
  define: {
    __AASC_VERSION__: JSON.stringify(appVersion),
    __AASC_BUILD__: JSON.stringify({ date: new Date().toISOString(), commit: buildCommit() }),
    __AASC_EDITION__: JSON.stringify('full'),
  },
  plugins: [react()],
  publicDir: 'static',
  resolve: {
    // Array form so the ORT binary can be matched by regex — a string `find` is
    // compared against the bare specifier and would never match the `?url` query.
    alias: [
      { find: '@', replacement: path.resolve(__dirname, 'src') },
    ],
  },
  server: {
    port: 3332,
    // No CORS. Vite 7's default answers preflights from EVERY localhost origin,
    // before the /api proxy runs — so while the dev server is up, a page on any
    // local port could drive the API through it (read /api/resources, uninstall,
    // POST /api/terminals). The dashboard's own calls are same-origin.
    // Pinned by test/viteDevCors.test.ts.
    cors: false,
    proxy: {
      '/api': {
        target: 'http://localhost:3333',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:3333',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist/client',
    // NOTE: deliberately no `manualChunks`.
    //
    // Grouping vendors by name (`{ three: ['three', '@react-three/fiber'] }`)
    // looks like it splits the bundle, but it only renames bytes — and it
    // actively backfires. Rollup assigns a package's *shared* dependencies to
    // the same manual chunk, so `@react-three/fiber`'s copy of zustand landed in
    // the "three" chunk; every eagerly-loaded store then statically imported
    // that chunk and pulled all ~1.2 MB of Three.js into the boot path.
    //
    // What actually splits the bundle is the lazy() boundaries — see main.tsx
    // (popout views), DetailPanel (PROJECT tab, AI POPUPS) and App.tsx (routes)
    // — plus keeping Three-free metadata out of Three-importing modules
    // (robotPalette.ts, robotModelMeta.ts, lib/office/*). Rollup then derives the
    // chunks from real reachability. Verify with:
    //   node -e "…" on dist/client/assets/index-*.js to list its static imports.
  },
  optimizeDeps: {
    // latex.js dynamically requires `./packages/<name>` and `./documentclasses/<name>`
    // at runtime; esbuild's pre-bundler glob-includes the directories and trips on
    // their empty `.keep` sentinel files. Skip pre-bundling — we already lazy-import
    // it, so it loads on demand without the optimizer.
    exclude: ['latex.js'],
  },
});
