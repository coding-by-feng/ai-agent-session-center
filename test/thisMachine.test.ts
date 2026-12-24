// test/thisMachine.test.ts — every spelling of this machine counts as it (Dec 24 2026).
import { expect, it } from 'vitest';
import { isThisMachineHost } from '../server/thisMachine.js';
import { phoneMayAttachTmux } from '../server/mobile/phoneTmux.js';

it.each(['', 'LocalHost.', '127.0.0.2', '[::1]', '::1%lo0', '::ffff:127.0.0.1', '0', '2130706433', '0x7f.1', 'localhost.localdomain'])('%s is this machine', (host) => {
  expect(isThisMachineHost(host)).toBe(true);
});

it.each(['box.example', '8.8.8.8', 'beef', 'dead.beef', '2001:db8::1'])('%s is another', (host) => {
  expect(isThisMachineHost(host)).toBe(false);
});

it('a phone names a tmux session, never a window or pane of one', () => {
  expect(phoneMayAttachTmux('work', [], () => false)).toBe(true);
  expect(phoneMayAttachTmux('work.0', [{ name: 'work', sessionId: 'hidden' }], () => false)).toBe(false);
  expect(phoneMayAttachTmux('claude-abc.0', [], () => false)).toBe(false);
  expect(phoneMayAttachTmux('work:1', [], () => false)).toBe(false);
});
