import { describe, it, expect, vi } from 'vitest';

vi.mock('../server/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../server/hookInstaller.js', () => ({ ensureHooksInstalled: vi.fn(() => { throw new Error('real installer must not run'); }) }));
vi.mock('../server/mobile/accountEnrollSetting.js', () => ({ saveServerConfigKeys: vi.fn(() => { throw new Error('real config must not be written'); }) }));

import { createCliHooksOnLaunch, ensureCliHooksOnLaunch } from '../server/cliHooksOnLaunch.js';

function setup(enabled: string[]) {
  let current = enabled;
  const save = vi.fn((next: string[]) => { current = next; });
  const install = vi.fn();
  const ensure = createCliHooksOnLaunch({ enabled: () => current, save, install });
  return { ensure, save, install, now: () => current };
}

describe('cliHooksOnLaunch', () => {
  it('turns Codex hooks on when only Claude is enabled, once', () => {
    const t = setup(['claude']);
    expect(t.ensure('codex')).toBe(true);
    expect(t.save).toHaveBeenCalledWith(['claude', 'codex']);
    expect(t.install).toHaveBeenCalledTimes(1);
    expect(t.ensure('codex')).toBe(false);
    expect(t.install).toHaveBeenCalledTimes(1);
    expect(t.now()).toEqual(['claude', 'codex']);
  });

  it('does nothing when Codex is already enabled', () => {
    const t = setup(['claude', 'codex']);
    expect(t.ensure('codex')).toBe(false);
    expect(t.save).not.toHaveBeenCalled();
    expect(t.install).not.toHaveBeenCalled();
  });

  it('keeps the launch going when saving or installing fails', () => {
    const install = vi.fn(() => { throw new Error('disk full'); });
    const ensure = createCliHooksOnLaunch({ enabled: () => ['claude'], save: vi.fn(), install });
    expect(() => ensure('codex')).not.toThrow();
    expect(ensure('codex')).toBe(false);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('never touches the real config under Vitest', () => {
    expect(ensureCliHooksOnLaunch('codex')).toBe(false);
  });
});
