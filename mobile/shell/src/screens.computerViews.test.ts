// @vitest-environment jsdom
// One kept-loaded page per computer (Dec 16 2026): opening a computer puts its page in its own view, the other
// computers' pages load hidden in the background, and a chip for a loaded one brings it to the front with no sign-in.
import { describe, expect, it } from 'vitest';
import { LAST_MAC_KEY } from './savedMacs.js';
import { createHarness, heading, KASON_MBP, LINK, seedMac, STUDIO, TAILNET, until } from './testing/shellHarness.js';

const STUDIO_URL = 'http://100.88.1.7:3333';

async function twoComputers(search = '') {
  const t = createHarness({ views: true, search, store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: [TAILNET, STUDIO_URL] } });
  await seedMac(t, KASON_MBP);
  await seedMac(t, STUDIO);
  return t;
}

describe('a page per computer', () => {
  it('opens the computer in its own view, then loads the other one hidden, without making it the last used', async () => {
    const t = await twoComputers();
    await t.app.start();
    await until(t.root, () => t.views.calls.some((c) => c.startsWith('preload')));
    expect(t.navigations).toEqual([]);
    expect(t.views.calls).toEqual([`open ${KASON_MBP.id} ${TAILNET}/`, `preload ${STUDIO.id} ${STUDIO_URL}/`]);
    expect(t.views.state.front).toBe(KASON_MBP.id);
    // Each view signs in on its own: a cookie for each origin.
    expect(t.cookies.map((c) => c.origin)).toEqual([TAILNET, STUDIO_URL]);
    // The preloaded page knows it is Studio on the devices switcher.
    expect(JSON.parse(decodeURIComponent((t.views.loaded.get(STUDIO.id) ?? '').split('#aasc-computers=')[1]))[1])
      .toEqual({ id: STUDIO.id, name: 'Studio', current: true });
    expect(t.store.get(LAST_MAC_KEY)).toBe(KASON_MBP.id);
  });

  it('a chip for a loaded computer brings its view to the front: no sign-in, no load', async () => {
    const t = await twoComputers(`?tap=1&open=${STUDIO.id}`);
    t.views.loaded.set(STUDIO.id, `${STUDIO_URL}/`);
    await t.app.start();
    await until(t.root, () => t.views.state.front === STUDIO.id);
    expect(t.views.calls).toEqual([`show ${STUDIO.id}`]);
    expect(t.cookies).toEqual([]);
    expect(t.navigations).toEqual([]);
  });

  it('a chip for a computer not loaded yet opens it as before, in its view', async () => {
    const t = await twoComputers(`?tap=1&open=${STUDIO.id}`);
    await t.app.start();
    await until(t.root, () => t.views.state.front === STUDIO.id);
    expect(t.views.calls.slice(0, 2)).toEqual([`show ${STUDIO.id}`, `open ${STUDIO.id} ${STUDIO_URL}/`]);
  });

  it('a page asking for the app’s own page starts this page again with its question', async () => {
    const t = await twoComputers();
    await t.app.start();
    await until(t.root, () => t.views.state.front === KASON_MBP.id);
    t.views.pageAsks('capacitor://localhost/?reauth=1&back=%2F');
    expect(t.navigations).toEqual(['capacitor://localhost/?reauth=1&back=%2F']);
  });

  it('a screen of the app’s own hides the views', async () => {
    const t = await twoComputers();
    await t.app.start();
    await until(t.root, () => t.views.state.front === KASON_MBP.id);
    t.openLink(LINK);
    await until(t.root, () => t.views.calls.includes('hideAll'));
    expect(t.views.state.front).toBeNull();
    expect(heading(t.root)).not.toBe('');
  });

  it('without views the page loads in the one WebView, as before', async () => {
    const t = createHarness({ store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: [TAILNET, STUDIO_URL] } });
    await seedMac(t, KASON_MBP);
    await seedMac(t, STUDIO);
    await t.app.start();
    await until(t.root, () => t.navigations.length > 0);
    expect(t.navigations).toEqual([`${TAILNET}/`]);
  });
});
