// @vitest-environment jsdom
// One kept-loaded page per computer (Dec 16 2026): opening a computer puts its page in its own view, the other
// computers' pages load hidden in the background, and a chip for a loaded one brings it to the front with no sign-in.
import { describe, expect, it } from 'vitest';
import { LAST_MAC_KEY } from './savedMacs.js';
import { createHarness, heading, KASON_MBP, LINK, seedMac, STUDIO, TAILNET, until } from './testing/shellHarness.js';

const STUDIO_URL = 'http://100.88.1.7:3333';
const THIRD_URL = 'http://100.77.2.9:3333';
const THIRD = { ...STUDIO, id: '6f1c2a10-0000-4000-8000-000000000003', name: 'Garage', tailnet: '100.77.2.9' };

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
    // Dec 19 2026: a page already kept for it would have come to the front first (`show`); none is, so it opens.
    expect(t.views.calls).toEqual([`show ${KASON_MBP.id}`, `open ${KASON_MBP.id} ${TAILNET}/`, `preload ${STUDIO.id} ${STUDIO_URL}/`]);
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

  // Dec 19 2026: a row of "Your computers" went through a fresh sign-in and load even with the page kept.
  it('a row of the computer list for a loaded computer brings its view to the front: no sign-in, no load', async () => {
    const t = await twoComputers('?tap=1&switch=1');
    t.views.loaded.set(STUDIO.id, `${STUDIO_URL}/`);
    await t.app.start();
    await until(t.root, () => t.root.querySelector(`#open-${STUDIO.id}`) !== null);
    t.root.querySelector<HTMLButtonElement>(`#open-${STUDIO.id}`)?.click();
    await until(t.root, () => t.views.state.front === STUDIO.id);
    expect(t.views.calls).toEqual([`show ${STUDIO.id}`]);
    expect(t.cookies).toEqual([]);
    expect(t.navigations).toEqual([]);
  });

  it('pages of several other computers load at the same time, not one after another', async () => {
    const t = createHarness({ views: true, store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: [TAILNET, STUDIO_URL, THIRD_URL] } });
    await seedMac(t, KASON_MBP);
    await seedMac(t, STUDIO);
    await seedMac(t, THIRD);
    // Studio's page never finishes loading: one at a time, Garage's would never start.
    const preload = t.views.views.preload;
    t.views.views.preload = (id: string, url: string) => (id === STUDIO.id ? preload(id, url).then(() => new Promise<void>(() => {})) : preload(id, url));
    await t.app.start();
    await until(t.root, () => t.views.calls.filter((c) => c.startsWith('preload')).length === 2);
    expect(t.views.calls.filter((c) => c.startsWith('preload')).sort()).toEqual([`preload ${STUDIO.id} ${STUDIO_URL}/`, `preload ${THIRD.id} ${THIRD_URL}/`].sort());
  });

  // Dec 19 2026: the pages' devices switcher chips show how many sessions wait on the user on each computer.
  it('reads each computer’s needs-you count and hands every kept page the list again', async () => {
    const sessions = [
      { sessionId: 'a', status: 'approval', title: 'A', lastActivityAt: 1 },
      { sessionId: 'b', status: 'input', title: 'B', lastActivityAt: 2 },
      { sessionId: 'c', status: 'working', title: 'C', lastActivityAt: 3 },
    ];
    const t = createHarness({ views: true, store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: [TAILNET, STUDIO_URL], sessions } });
    await seedMac(t, KASON_MBP);
    await seedMac(t, STUDIO);
    await t.app.start();
    await until(t.root, () => t.views.told.length >= 2);
    const forStudio = t.views.told.find((x) => x.id === STUDIO.id);
    const list = JSON.parse(forStudio?.computers ?? '[]') as Array<{ id: string; current?: boolean; needsYou?: number }>;
    expect(list).toEqual([
      { id: KASON_MBP.id, name: 'Kason-MBP', needsYou: 2 },
      { id: STUDIO.id, name: 'Studio', current: true, needsYou: 2 },
    ]);
  });

  it('a page asking for the app’s own page starts this page again with its question', async () => {
    const t = await twoComputers();
    await t.app.start();
    await until(t.root, () => t.views.state.front === KASON_MBP.id);
    t.views.pageAsks('capacitor://localhost/?reauth=1&back=%2F');
    expect(t.navigations).toEqual(['capacitor://localhost/?reauth=1&back=%2F']);
  });

  // Dec 19 2026: a chip answered natively never told this page, so a reauth or Call AASC from Studio's page opened
  // the Mac opened last instead.
  it('a view brought to the front natively becomes the Mac used last', async () => {
    const t = await twoComputers();
    await t.app.start();
    await until(t.root, () => t.views.state.front === KASON_MBP.id);
    t.views.nativeFront(STUDIO.id);
    await until(t.root, () => t.store.get(LAST_MAC_KEY) === STUDIO.id);
  });

  it('a reauth from a page is for that page’s computer, whatever was opened last', async () => {
    const t = await twoComputers();
    await t.app.start();
    await until(t.root, () => t.views.state.front === KASON_MBP.id);
    t.views.pageAsks('capacitor://localhost/?reauth=1&back=%2F', STUDIO.id);
    await until(t.root, () => t.navigations.length > 0);
    expect(t.store.get(LAST_MAC_KEY)).toBe(STUDIO.id);
    expect(t.navigations).toEqual(['capacitor://localhost/?reauth=1&back=%2F']);
  });

  it('an unknown computer id from a page changes nothing', async () => {
    const t = await twoComputers();
    await t.app.start();
    await until(t.root, () => t.views.state.front === KASON_MBP.id);
    t.views.nativeFront('not-paired');
    t.views.pageAsks('capacitor://localhost/?reauth=1&back=%2F', 'not-paired');
    await until(t.root, () => t.navigations.length > 0);
    expect(t.store.get(LAST_MAC_KEY)).toBe(KASON_MBP.id);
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
