import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, onlineManager } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { onlineManager.setOnline(true); });

it('still asks the Mac when the browser says there is no internet', async () => {
  onlineManager.setOnline(false);
  const ask = vi.fn(async () => 'rows');
  const client = new QueryClient({ defaultOptions: { queries: { networkMode: 'always' } } });
  await expect(client.fetchQuery({ queryKey: ['x'], queryFn: ask })).resolves.toBe('rows');
});

it('every query client of the app has that setting', () => {
  const app = readFileSync(resolve(__dirname, 'App.tsx'), 'utf8');
  const clients = app.split('new QueryClient(').length - 1;
  expect(app.split("networkMode: 'always'").length - 1).toBe(clients);
  // That mode alone also stops a failed page from loading by itself once the network is back.
  expect(app.split('refetchOnReconnect: true').length - 1).toBe(clients);
});
