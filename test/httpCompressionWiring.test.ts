// test/httpCompressionWiring.test.ts — where server/index.ts puts the compression middleware. A route
// registered ahead of it answers uncompressed, and nothing else would show that. The server is never
// started; its source is read, as test/mcp/indexWiring.test.ts does.
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { SERVER_DEPENDENCIES } from '../scripts/pack-server.mjs';

describe('HTTP compression wiring', () => {
  it('is mounted ahead of everything that answers: the body parsers, the static files, /api and /mcp', async () => {
    const source = await readFile(new URL('../server/index.ts', import.meta.url), 'utf8');
    const at = (needle: string): number => {
      const i = source.indexOf(needle);
      expect(i, needle).toBeGreaterThan(0);
      return i;
    };
    const mount = at('app.use(httpCompression())');
    expect(mount).toBeLessThan(at("app.use(express.json({ limit: '50mb' }))"));
    expect(mount).toBeLessThan(at("app.use('/mcp', mcpRouter, mcpErrorHandler)"));
    expect(mount).toBeLessThan(at("app.post('/api/auth/login'"));
    expect(mount).toBeLessThan(at('mountClientStatic(app, clientDir)'));
    expect(mount).toBeLessThan(at("app.use('/api', authMiddleware"));
  });

  it('is a declared dependency of the headless server package', () => {
    expect(SERVER_DEPENDENCIES.has('compression')).toBe(true);
  });
});
