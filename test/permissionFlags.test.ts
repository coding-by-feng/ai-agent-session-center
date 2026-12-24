// test/permissionFlags.test.ts — a relaunch comes back in the run mode the session was last in (Dec 24 2026).
import { describe, expect, it } from 'vitest';
import { reconstructPermissionFlags } from '../server/config.js';

describe('reconstructPermissionFlags', () => {
  it.each(['default', 'acceptEdits', 'auto', 'plan'])('a session lowered from Bypass to %s does not come back in Bypass', (mode) => {
    expect(reconstructPermissionFlags('claude --dangerously-skip-permissions --model opus', mode))
      .toBe(`claude --allow-dangerously-skip-permissions --model opus --permission-mode ${mode}`);
  });

  it('the mode it runs in now wins over the one in its stored line', () => {
    expect(reconstructPermissionFlags('claude --permission-mode plan', 'acceptEdits')).toBe('claude --permission-mode acceptEdits');
    expect(reconstructPermissionFlags('claude --permission-mode=plan --model opus', 'default')).toBe('claude --model opus --permission-mode default');
  });

  it('leaves a line without such flags, and one without a recorded mode, alone', () => {
    expect(reconstructPermissionFlags('claude', 'default')).toBe('claude');
    expect(reconstructPermissionFlags('claude --dangerously-skip-permissions', null)).toBe('claude --dangerously-skip-permissions');
    expect(reconstructPermissionFlags('claude --dangerously-skip-permissions', 'bypassPermissions')).toBe('claude --dangerously-skip-permissions');
  });

  it('changing it twice changes nothing more', () => {
    const once = reconstructPermissionFlags('claude --dangerously-skip-permissions', 'auto');
    expect(reconstructPermissionFlags(once, 'auto')).toBe(once);
  });
});
