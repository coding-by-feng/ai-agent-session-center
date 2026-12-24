// composerAction.test.ts — the message box's two buttons (AASC-42; fixed since Dec 24 2026): Send goes to the agent now,
// whatever it is doing; Q only adds to the queue; while a card waits, Send is its answer.
import { describe, it, expect } from 'vitest';
import type { DevicePresence } from '@/types';
import { composerAction, macWindowOpen, pickerSheetFor, pickerSheetForText, runningTool, type ComposerInput } from './composerAction';

function input(extra: Partial<ComposerInput> = {}): ComposerInput {
  return { status: 'waiting', cli: 'claude', hasContent: true, spectator: false, card: null, macWindowOpen: true, ...extra };
}

describe('composerAction', () => {
  it.each(['idle', 'working', 'approval'])('blocks both buttons until an unconfirmed start is recovered (%s)', (status) => {
    const d = composerAction(input({ status, startHeard: false, queueWaiting: 2 }));
    expect(d).toMatchObject({ canSend: false, canQueue: false });
    expect(d.blockedReason).toMatch(/startup/i);
    expect(d.fieldDisabledReason).toBeUndefined();
  });

  it.each(['waiting', 'idle'])('starts a turn when the agent is %s; Q may be pressed too', (status) => {
    const d = composerAction(input({ status }));
    expect(d).toMatchObject({ action: 'send', label: null, name: 'Send to Claude now', canSend: true, canQueue: true, commandsWait: false });
    expect(d.placeholder).toBe('Reply to Claude…');
  });

  it.each(['working', 'prompting'])('still sends while the agent is %s: Send never turns into another button', (status) => {
    const d = composerAction(input({ status, queueWaiting: 3 }));
    expect(d).toMatchObject({ action: 'send', label: null, canSend: true, canQueue: true });
    expect(d.placeholder).toBe('Message Claude…');
  });

  it('a waiting queue changes neither button', () => {
    expect(composerAction(input({ queueWaiting: 2 }))).toEqual(composerAction(input()));
  });

  it('says that the queue waits for the Mac when prompts are in it and no AASC window is open there', () => {
    expect(composerAction(input({ queueWaiting: 1, macWindowOpen: false })).queueNote).toBe('Sent when AASC is open on your Mac');
    expect(composerAction(input({ queueWaiting: 1 })).queueNote).toBeUndefined();
    expect(composerAction(input({ status: 'working', macWindowOpen: false })).queueNote).toBeUndefined();
  });

  it('while a permission card waits, Send denies it and tells the agent; Q still only queues', () => {
    const d = composerAction(input({ status: 'approval', card: { kind: 'permission' } }));
    expect(d).toMatchObject({ action: 'deny-and-tell', label: 'Deny and tell', name: 'Deny and tell Claude', canSend: true, canQueue: true, commandsWait: true });
    expect(d.placeholder).toBe('Tell Claude what to do instead…');
  });

  it('while a question waits, Send answers it in your own words', () => {
    const d = composerAction(input({ status: 'input', card: { kind: 'question' } }));
    expect(d).toMatchObject({ action: 'deny-and-tell', label: 'Answer', name: 'Answer Claude' });
    expect(d.placeholder).toBe('Answer in your own words…');
  });

  it('uses Codex’s name for a Codex session, and "the agent" for an unknown one', () => {
    expect(composerAction(input({ cli: 'codex', status: 'approval', card: { kind: 'permission' } })).name).toBe('Deny and tell Codex');
    expect(composerAction(input({ cli: 'codex' })).placeholder).toBe('Reply to Codex…');
    expect(composerAction(input({ cli: null }))).toMatchObject({ placeholder: 'Message the agent…', name: 'Send to the agent now' });
  });

  it('keeps the box open but empty sends and queues nothing', () => {
    expect(composerAction(input({ hasContent: false }))).toMatchObject({ canSend: false, canQueue: false });
    expect(composerAction(input({ hasContent: false })).fieldDisabledReason).toBeUndefined();
  });

  it('disables the box while another device drives, saying who', () => {
    expect(composerAction(input({ spectator: true, driverLabel: 'MacBook' }))).toMatchObject({
      canSend: false, canQueue: false, fieldDisabledReason: 'MacBook is driving',
    });
  });

  // Nov 12 2026: the Mac holds a prompt for a starting agent and types it once the agent is up (promptRouter), so
  // Send works; only model and effort wait, since a picker can't be opened in a CLI not yet up.
  it('sends to a session that is still starting; model and effort wait and say why', () => {
    const d = composerAction(input({ status: 'connecting' }));
    expect(d).toMatchObject({ action: 'send', canSend: true, chipsBlockedReason: 'The agent is still starting' });
    expect(d.blockedReason).toBeUndefined();
  });

  it('cannot type into an ended session', () => {
    expect(composerAction(input({ status: 'ended', queueWaiting: 2 }))).toMatchObject({
      canSend: false, canQueue: false, fieldDisabledReason: 'This session has ended',
    });
  });

  it('turns a /model into a queued one only while a turn or a card would take its keys', () => {
    expect(composerAction(input({ status: 'working' })).commandsWait).toBe(true);
    expect(composerAction(input({ status: 'idle', queueWaiting: 2 })).commandsWait).toBe(false);
  });
});

describe('macWindowOpen', () => {
  const device = (clientId: string, isLocal: boolean): DevicePresence => ({
    clientId, label: clientId, address: '', isLocal, connections: 1, connectedAt: 1, lastSeenAt: 1,
  });

  it('is open while another device writes the workspace (the Mac’s window fires the queue)', () => {
    expect(macWindowOpen({ received: true, workspaceWriter: 'desk', devices: [device('desk', true)] }, 'phone')).toBe(true);
  });

  it('is closed when this phone is the only writer left, or nobody is', () => {
    expect(macWindowOpen({ received: true, workspaceWriter: 'phone', devices: [device('phone', false)] }, 'phone')).toBe(false);
    expect(macWindowOpen({ received: true, workspaceWriter: null, devices: [] }, 'phone')).toBe(false);
  });

  it('assumes open until presence has arrived (no false alarm on load)', () => {
    expect(macWindowOpen({ received: false, workspaceWriter: null, devices: [] }, 'phone')).toBe(true);
  });
});

describe('runningTool', () => {
  it('names the tool a working session is in the middle of', () => {
    expect(runningTool({ status: 'working', events: [{ type: 'PreToolUse', timestamp: 1, detail: 'Bash: npm test' }] })).toBe('Bash');
  });

  it('is null between tools, or when not working', () => {
    expect(runningTool({ status: 'working', events: [{ type: 'PostToolUse', timestamp: 1, detail: 'Bash' }] })).toBeNull();
    expect(runningTool({ status: 'waiting', events: [{ type: 'PreToolUse', timestamp: 1, detail: 'Bash' }] })).toBeNull();
    expect(runningTool({ status: 'working', events: [] })).toBeNull();
  });
});

describe('picker commands', () => {
  it('answers /model and Claude’s /effort with a sheet', () => {
    expect(pickerSheetFor({ name: 'model', kind: 'command', source: 'builtin', cli: 'claude' })).toBe('model');
    expect(pickerSheetFor({ name: 'effort', kind: 'command', source: 'builtin', cli: 'claude' })).toBe('effort');
    expect(pickerSheetFor({ name: 'model', kind: 'command', source: 'builtin', cli: 'codex' })).toBe('model');
  });

  it('leaves everything else to the box, Codex’s missing /effort and a user’s own /model skill included', () => {
    expect(pickerSheetFor({ name: 'effort', kind: 'command', source: 'builtin', cli: 'codex' })).toBeNull();
    expect(pickerSheetFor({ name: 'model', kind: 'skill', source: 'global', cli: 'claude' })).toBeNull();
    expect(pickerSheetFor({ name: 'clear', kind: 'command', source: 'builtin', cli: 'claude' })).toBeNull();
  });

  it('catches a bare /model or /effort typed into the box', () => {
    expect(pickerSheetForText('/model', 'claude')).toBe('model');
    expect(pickerSheetForText(' /effort ', 'claude')).toBe('effort');
    expect(pickerSheetForText('/effort', 'codex')).toBeNull();
    expect(pickerSheetForText('/model sonnet', 'claude')).toBeNull();
    expect(pickerSheetForText('use /model', 'claude')).toBeNull();
  });
});
