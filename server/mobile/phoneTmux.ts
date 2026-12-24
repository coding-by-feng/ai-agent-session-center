// phoneTmux.ts — which of this Mac's tmux sessions a phone with Full control may see and attach to (Dec 24 2026).
//
// Attaching shows and types into whatever runs there, so a tmux session that holds an unshared card stays hidden.
// AASC names its own `claude-<time>` (sshManager.ts); after a restart it no longer knows whose one is, so such a name
// is offered only while a shared card holds it. Any other name is the person's own tmux.

export interface TmuxHolder {
  name: string;
  sessionId: string | null;
}

const OWN_NAME = /^claude-[0-9a-z]+$/;

export function phoneMayAttachTmux(name: string, holders: readonly TmuxHolder[], isShared: (sessionId: string) => boolean): boolean {
  // tmux reads `.` and `:` in a target as window and pane, and no session name holds one.
  if (/[.:]/.test(name)) return false;
  const held = holders.filter((h) => h.name === name);
  if (held.length === 0) return !OWN_NAME.test(name);
  return held.every((h) => h.sessionId !== null && isShared(h.sessionId));
}
