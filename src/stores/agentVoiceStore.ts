/**
 * agentVoiceStore — which terminals have Codex's own voice conversation (`/voice`) on (Dec 3 2026).
 *
 * The toolbar 🎙 used to keep this in component state, which reset on every session switch: back on a Codex that was
 * still listening, 🎙 showed off and its next click typed `/voice` again instead of `/voice stop`. Kept here for the
 * whole page, a terminal stays on until 🎙 turns it off or its session ends.
 *
 * It also answers "is this Mac's microphone taken by Codex?": Codex voice and an AASC call (voiceCallStore) both use
 * the one microphone and both speak, so neither starts while the other runs (useSessionCall, TerminalContainer).
 *
 * In memory only: a reload forgets it, as Codex's own `/voice` would need typing again after the CLI restarts anyway.
 * Known gap: a `/voice stop` typed by hand isn't seen; one 🎙 click then sends a harmless `/voice stop`.
 */
import { create } from 'zustand';
import { useSessionStore } from '@/stores/sessionStore';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import type { Session } from '@/types';

interface AgentVoiceState {
  /** Terminal ids with Codex `/voice` on. */
  codexOn: Record<string, true>;
  setCodexOn: (terminalId: string, on: boolean) => void;
}

export const useAgentVoiceStore = create<AgentVoiceState>((set) => ({
  codexOn: {},
  setCodexOn: (terminalId, on) =>
    set((s) => {
      if ((s.codexOn[terminalId] === true) === on) return s;
      if (on) return { codexOn: { ...s.codexOn, [terminalId]: true } };
      return { codexOn: Object.fromEntries(Object.entries(s.codexOn).filter(([id]) => id !== terminalId)) as Record<string, true> };
    }),
}));

/** The title of a session with Codex voice on, or null when none: what a blocked 📞 names. */
export function codexVoiceSessionTitle(codexOn: Record<string, true>, sessions: Map<string, Session>): string | null {
  const ids = Object.keys(codexOn);
  if (ids.length === 0) return null;
  for (const s of sessions.values()) {
    if (s.status !== 'ended' && s.terminalId && codexOn[s.terminalId]) return sessionDisplayTitle(s);
  }
  return 'a Codex session';
}

/** Terminals whose session has ended (and none live took them): their Codex is gone, and its voice with it. */
export function endedVoiceTerminals(codexOn: Record<string, true>, sessions: Map<string, Session>): string[] {
  const ids = Object.keys(codexOn);
  if (ids.length === 0) return [];
  const live = new Set<string>();
  const ended = new Set<string>();
  for (const s of sessions.values()) {
    if (!s.terminalId || !codexOn[s.terminalId]) continue;
    (s.status === 'ended' ? ended : live).add(s.terminalId);
  }
  // A session missing from the map (a reconnect between snapshots) proves nothing: only an ended one counts.
  return [...ended].filter((id) => !live.has(id));
}

useSessionStore.subscribe((st) => {
  const voice = useAgentVoiceStore.getState();
  for (const id of endedVoiceTerminals(voice.codexOn, st.sessions)) voice.setCodexOn(id, false);
});
