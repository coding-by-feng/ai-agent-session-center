// Run from repository root with npx tsx scripts/test-remote-acp.ts. No provider or account needed.
import express from 'express';
import { remoteAcp } from '../server/remoteAcp';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
const root = mkdtempSync(resolve(tmpdir(), 'acp-ui-'));
const fixture = remoteAcp(
  { binary: resolve('test/fixtures/acp-agent.cjs'), project: root },
  () => 'test',
);
const app = express();
app.use(express.json());
app.use('/api/workspace/acp', fixture.router);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert(address && typeof address !== 'string');
const url = 'http://127.0.0.1:' + address.port;
try {
  await build({
    stdin: {
      contents:
        "import {createRoot} from 'react-dom/client';import RemoteAcp from './src/components/hosted/RemoteAcp'; const root=createRoot(document.querySelector('main'));root.render(<RemoteAcp dismiss={()=>root.unmount()}/>);",
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    jsx: 'automatic',
    outfile: root + '/ui.js',
    alias: { '@': resolve('src') },
  });
  app.get('/', (_, res) =>
    res.send(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui.css"><main></main><div></div><script src="/ui.js"></script>',
    ),
  );
  app.get('/ui.js', (_, res) => res.sendFile(root + '/ui.js'));
  app.get('/ui.css', (_, res) => res.sendFile(root + '/ui.css'));
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 850 }, locale: 'en-US' });
      page.setDefaultTimeout(4500);
      page.on('pageerror', (e) => console.log(e.message));
      await page.goto(url);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('Start remote session').click();
      await page
        .locator('input[type=file]')
        .setInputFiles({
          name: 'hello.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('local text'),
        });
      await page.getByText('local text', { exact: true }).waitFor();
      await page.getByPlaceholder('Message remote Claude Code').fill('Read');
      assert(await button('Send').isDisabled());
      await page.getByRole('checkbox').check();
      await button('Send').click();
      await button('Allow once').waitFor();
      assert.equal(await page.getByText('Always', { exact: true }).count(), 0);
      assert(await page.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth));
      await page.screenshot({ path: root + '/ui-' + width + '.png' });
      await button('Allow once').click();
      await page.getByText('Allowed', { exact: true }).waitFor();
      await button('Preview local copy').last().click();
      const download = page.waitForEvent('download');
      await button('Download text copy').click();
      const d = await download;
      assert.equal((await import('node:fs')).readFileSync(await d.path(), 'utf8'), 'Allowed');
      await button('End session').click();
      await page.locator('dialog').waitFor({ state: 'detached' });
      console.log('browser OK', width);
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  fixture.close();
  server.close();
  rmSync(root, { recursive: true, force: true });
}
