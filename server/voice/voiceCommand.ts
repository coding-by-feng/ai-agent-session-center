// voiceCommand.ts — "end the call" and "pause the call", said on the call itself (Dec 15 2026). Pure.
//
// Only a short line that is nothing but the command counts (at most COMMAND_MAX_WORDS words): "tell build-fix to pause
// the deploy" and "end the call to the API early" stay requests. Resume is never spoken: a paused call hears nothing.

export type VoiceCommand = 'end' | 'pause';

export const COMMAND_MAX_WORDS = 6;

const END = /^(?:(?:ok(?:ay)?|right|thanks|thank you|that'?s (?:all|it))[ ,]+)*(?:please[ ,]+)?(?:end (?:the|this) call|hang up|end call|bye(?: bye)?|goodbye|that'?s all(?: for now)?|we'?re done|stop the call)(?:[ ,]+(?:please|thanks|thank you|bye))*$/;
const PAUSE = /^(?:(?:ok(?:ay)?|hold on|wait)[ ,]+)*(?:please[ ,]+)?(?:pause (?:the|this) call|pause the conversation|hold the call|pause(?: for a (?:moment|second|minute))?)(?:[ ,]+please)*$/;

export function voiceCommand(line: string): VoiceCommand | null {
  const t = line
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ ,/g, ',')
    .trim()
    .replace(/,$/, '');
  if (t === '' || t.split(' ').length > COMMAND_MAX_WORDS) return null;
  if (END.test(t)) return 'end';
  if (PAUSE.test(t)) return 'pause';
  return null;
}

/** What the voice says before AASC acts. */
export const COMMAND_SPOKEN: Readonly<Record<VoiceCommand, string>> = {
  end: 'Ending the call.',
  pause: "Paused. Tap Resume when you're back.",
};
