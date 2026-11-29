import { mergeConfig } from 'vite';
import base from './vite.config';

/**
 * The Lite Plus UI (docs/plans/lite-plus.md): Lite's build with REVIEW added, through
 * `__AASC_EDITION__ = 'liteplus'` (src/lib/edition.ts). Its own output folder, beside dist/client
 * (Full, what `npm start` serves) and dist/client-lite. The Tauri shell will serve this folder.
 * `vite --config vite.config.liteplus.ts` runs it in dev.
 */
export default mergeConfig(base, {
  define: { __AASC_EDITION__: JSON.stringify('liteplus') },
  build: { outDir: 'dist/client-liteplus' },
});
