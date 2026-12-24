// alertSpeech.ts — whether a live call says a session's change aloud, from that session's alert level (Dec 24 2026).
//
// The level's outputs come from the table the person edits in Settings (server/alertConfig.ts, src/lib/attention.ts);
// nothing here keeps a parallel table. A call is sound, so a level that makes no sound (`sound: 'none'`: Silent and
// Quiet by default) never speaks; its `hint` still lists it in the bell, on screen. A level with a sound is said at the
// next pause in the person's speech (turnGate.ts). Urgent is said first among what is held: no output marks it
// apart cleanly (by default it differs from Loud only by `repeatMin`, a reminder interval), so the level decides that.
// Pure.

import type { AlertLevel, AlertLevelOutputs } from '../../src/lib/attention.js';
import type { SpokenRule } from './digest.js';

export function spokenRule(level: AlertLevel, outputs: Pick<AlertLevelOutputs, 'sound'>): SpokenRule {
  if (outputs.sound === 'none') return 'never';
  return level === 'urgent' ? 'first' : 'pause';
}
