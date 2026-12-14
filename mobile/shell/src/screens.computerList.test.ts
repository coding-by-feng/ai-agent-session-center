// @vitest-environment jsdom
// Dec 9 2026: the devices switcher on a computer's Sessions page. The app hands the page this phone's approved
// computers (ids and names only) in the URL fragment, and a chip comes back as `?tap=1&open=<id>`, which opens that
// computer at once; an id that isn't a saved, approved computer shows the list instead.
import { afterEach, describe, expect, it } from 'vitest';
import { computerEntries, MAX_COMPUTER_NAME, requestedComputer, withComputerList } from './computerList';
import { LAST_MAC_KEY, type SavedMac } from './savedMacs';
import { createHarness, heading, KASON_MBP, seedMac, STUDIO, TAILNET, until } from './testing/shellHarness';

afterEach(() => {
  document.body.replaceChildren();
});

const PENDING: SavedMac = { ...STUDIO, id: '6f1c2a10-0000-4000-8000-000000000003', name: 'Waiting', status: 'pending', confirmCode: '123456' };

describe('computerList (pure)', () => {
  it('lists approved computers only, marks the open one, and carries nothing but id and name', () => {
    const list = computerEntries([KASON_MBP, STUDIO, PENDING], KASON_MBP.id);
    expect(list).toEqual([{ id: KASON_MBP.id, name: 'Kason-MBP', current: true }, { id: STUDIO.id, name: 'Studio' }]);
  });

  it('cuts a long name', () => {
    const long = { ...STUDIO, name: 'x'.repeat(200) };
    expect(computerEntries([KASON_MBP, long], KASON_MBP.id)[1].name).toHaveLength(MAX_COMPUTER_NAME);
  });

  it('adds the list to the fragment only when there is something to switch to', () => {
    expect(withComputerList(`${TAILNET}/`, [KASON_MBP], KASON_MBP.id)).toBe(`${TAILNET}/`);
    expect(withComputerList(`${TAILNET}/`, [KASON_MBP, PENDING], KASON_MBP.id)).toBe(`${TAILNET}/`);
    expect(withComputerList(`${TAILNET}/#other`, [KASON_MBP, STUDIO], KASON_MBP.id)).toBe(`${TAILNET}/#other`);
    const url = withComputerList(`${TAILNET}/?session=s1`, [KASON_MBP, STUDIO], KASON_MBP.id);
    expect(url.startsWith(`${TAILNET}/?session=s1#aasc-computers=`)).toBe(true);
    expect(JSON.parse(decodeURIComponent(url.split('#aasc-computers=')[1]))).toHaveLength(2);
  });

  it('opens only a saved, approved computer', () => {
    const macs = [KASON_MBP, STUDIO, PENDING];
    expect(requestedComputer(new URLSearchParams(`open=${STUDIO.id}`), macs)?.name).toBe('Studio');
    expect(requestedComputer(new URLSearchParams(`open=${PENDING.id}`), macs)).toBeNull();
    expect(requestedComputer(new URLSearchParams('open=not-a-saved-id'), macs)).toBeNull();
    expect(requestedComputer(new URLSearchParams(''), macs)).toBeNull();
  });
});

describe('the devices switcher, through the app', () => {
  it('opening a computer hands its page the list of computers', async () => {
    const t = createHarness({ store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: [TAILNET] } });
    await seedMac(t, KASON_MBP);
    await seedMac(t, STUDIO);
    await t.app.start();
    await until(t.root, () => t.navigations.length > 0);
    expect(t.navigations).toEqual([`${TAILNET}/`]);
    expect(JSON.parse(t.computerLists[0] ?? 'null')).toEqual([
      { id: KASON_MBP.id, name: 'Kason-MBP', current: true },
      { id: STUDIO.id, name: 'Studio' },
    ]);
  });

  it('a chip opens its computer straight away', async () => {
    const t = createHarness({ search: `?tap=1&open=${STUDIO.id}`, store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: ['http://100.88.1.7:3333'] } });
    await seedMac(t, KASON_MBP);
    await seedMac(t, STUDIO);
    await t.app.start();
    await until(t.root, () => t.navigations.length > 0);
    expect(t.navigations).toEqual(['http://100.88.1.7:3333/']);
    expect(JSON.parse(t.computerLists[0] ?? 'null')[1]).toEqual({ id: STUDIO.id, name: 'Studio', current: true });
  });

  it('an unknown id shows the list, opening nothing', async () => {
    const t = createHarness({ search: '?tap=1&open=6f1c2a10-0000-4000-8000-00000000dead', store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: [TAILNET] } });
    await seedMac(t, KASON_MBP);
    await seedMac(t, STUDIO);
    await t.app.start();
    expect(heading(t.root)).toBe('Your computers');
    expect(t.navigations).toEqual([]);
  });
});
