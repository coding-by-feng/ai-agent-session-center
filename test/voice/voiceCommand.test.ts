import { describe, it, expect } from 'vitest';
import { voiceCommand } from '../../server/voice/voiceCommand.js';

describe('voiceCommand (Dec 15 2026)', () => {
  it.each([
    ['End the call.', 'end'], ['hang up', 'end'], ["That's all, bye.", 'end'], ['Okay, thanks, end the call please', 'end'], ['goodbye', 'end'],
    ['Pause the call.', 'pause'], ['hold on, pause', 'pause'], ['pause for a moment', 'pause'], ['wait, pause the call please', 'pause'],
  ])('%s → %s', (said, command) => {
    expect(voiceCommand(said)).toBe(command);
  });

  it.each([
    'tell build-fix to pause the deploy', 'end the call to the API early today', 'pause the release pipeline', 'what is running', 'the call ended badly', '',
  ])('not a command: %s', (said) => {
    expect(voiceCommand(said)).toBeNull();
  });
});
