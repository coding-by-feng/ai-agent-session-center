/**
 * Slash-command / harness-plumbing transform for the CONVERSATION tab.
 *
 * Claude Code emits internal user messages wrapped in harness tags:
 *   <command-name>/clear</command-name>
 *   <command-message>…</command-message>
 *   <command-args>…</command-args>
 *   <local-command-stdout>…</local-command-stdout>
 *   <local-command-caveat>Caveat: … DO NOT respond …</local-command-caveat>
 *
 * It ALSO injects content into `user`-role turns that the user never typed —
 * skill bodies ("Base directory for this skill: …"), `<system-reminder>` blocks,
 * SessionStart/hook additional-context, background `<task-notification>`s,
 * "(Re-invocation of /x …)" notes and the expanded body of shortcut commands
 * ("Use the `x` skill on the request below…"). Rendering all of this verbatim as
 * "USER" buries the real prompts. `transformEntries` rewrites slash commands
 * into compact `command` chips and demotes every flavour of injected content
 * into labelled, collapsible `system` rows so genuine user prompts stand alone.
 */
import type { ConversationEntry, SystemKind } from './transcript';

const RE_COMMAND_NAME = /<command-name>([\s\S]*?)<\/command-name>/;
const RE_COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
const RE_STDOUT = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/;
const RE_CAVEAT = /<local-command-caveat>([\s\S]*?)<\/local-command-caveat>/;
const RE_ANY_TAG = /<command-name>|<local-command-caveat>|<local-command-stdout>/;

// ---- Non-tagged injected content (arrives with a plain `user` role) ----
// Anchored at the start of the message (leading whitespace tolerated via `^\s*`,
// so no full-body trim/clone is needed) to avoid misclassifying a genuine user
// prompt that merely mentions one of these strings.
const RE_SKILL_BODY = /^\s*Base directory for this skill:\s*(\S+)/;
const RE_SKILL_INTRO = /full content of (?:your|the) ['"]([^'"]+)['"] skill/i;
const RE_SYSTEM_REMINDER = /^\s*<system-reminder>/;
const RE_HOOK_CONTEXT = /^\s*(?:<(?:EXTREMELY_IMPORTANT|IMPORTANT|SYSTEM)[^>]*>|SessionStart hook|[A-Za-z]+ hook additional context)/;
// A background task finishing ("<task-notification>…<status>completed</status>…").
const RE_TASK_NOTIFICATION = /^\s*<task-notification>/;
const RE_TASK_STATUS = /<status>([^<]*)<\/status>/;
// "(Re-invocation of /raab — the skill instructions were previously loaded…)".
const RE_REINVOCATION = /^\s*\(Re-invocation of (\/\S+)/;
// The expanded body of a shortcut command such as /raab or /rar.
const RE_SKILL_REQUEST = /^\s*Use the `([^`]+)` skill on the request below/;

// A task or notice one AASC session types into another (server/mcp envelopes). Claude records it as typed.
const RE_AASC_ENVELOPE = /^\s*(?:<pasted_content[^>]*>\s*)?\[AASC · (?:task|notice)\b/;
/** Plain-text lines Claude Code adds as the user, for a transcript that doesn't record the author. */
const ADDED_LINES: ReadonlyArray<{ re: RegExp; kind: SystemKind; label: string }> = [
  { re: /^\s*This session is being continued from a previous conversation/, kind: 'plumbing', label: 'compaction summary' },
  { re: /^\s*\[Image: (?:source:|original )/, kind: 'plumbing', label: 'image note' },
  { re: /^\s*Tool loaded\.\s*$/, kind: 'plumbing', label: 'tool loaded' },
  { re: /^\s*\[Request interrupted by user/, kind: 'plumbing', label: 'interrupted' },
  { re: /^\s*(?:Another Claude session sent a message:|\[Cross-session |\[MESSAGE FROM NON-USER SOURCE)/, kind: 'notification', label: 'another session' },
  { re: /^\s*[A-Za-z]+ hook feedback:/, kind: 'hook', label: 'hook feedback' },
  { re: /^\s*<bash-(?:stdout|stderr)>/, kind: 'plumbing', label: 'shell output' },
];

/** The system row for a user line the person did NOT write, or null for a prompt (or a command to be read). */
function notThePersons(text: string, by: 'person' | 'harness' | undefined): { kind: SystemKind; label: string } | null {
  if (RE_AASC_ENVELOPE.test(text)) return { kind: 'notification', label: 'AASC task' };
  if (by === 'person') return null;
  const known = classifyInjection(text) ?? ADDED_LINES.find((l) => l.re.test(text));
  if (known) return { kind: known.kind, label: known.label };
  return by === 'harness' && !hasHarnessTag(text) ? { kind: 'plumbing', label: 'added by Claude Code' } : null;
}

/** Cheap pre-check so non-command messages skip all regex work. */
function hasHarnessTag(text: string): boolean {
  return RE_ANY_TAG.test(text);
}

/** Last meaningful path segment, e.g. ".../skills/systematic-debugging" → that. */
function skillNameFromPath(p: string): string {
  const parts = p.replace(/[/\\]+$/, '').split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

/**
 * Classify a `user`-role message that the user did NOT type. Returns the system
 * `kind` + a short human label, or null for a genuine user prompt.
 */
export function classifyInjection(text: string): { kind: SystemKind; label: string } | null {
  const skillBody = text.match(RE_SKILL_BODY);
  if (skillBody) return { kind: 'skill', label: skillNameFromPath(skillBody[1]) };

  const skillIntro = text.match(RE_SKILL_INTRO);
  if (skillIntro) return { kind: 'skill', label: skillIntro[1] };

  if (RE_SYSTEM_REMINDER.test(text)) return { kind: 'reminder', label: 'system reminder' };

  if (RE_HOOK_CONTEXT.test(text)) return { kind: 'hook', label: 'hook context' };

  const skillRequest = text.match(RE_SKILL_REQUEST);
  if (skillRequest) return { kind: 'skill', label: skillRequest[1] };

  if (RE_TASK_NOTIFICATION.test(text)) {
    return { kind: 'notification', label: text.match(RE_TASK_STATUS)?.[1].trim() || 'background task' };
  }

  const reinvocation = text.match(RE_REINVOCATION);
  if (reinvocation) return { kind: 'plumbing', label: `re-invocation of ${reinvocation[1]}` };

  return null;
}

/**
 * Rewrite raw harness/plumbing user entries into `command` and `system`
 * entries. All other entries pass through unchanged and order is preserved.
 */
export function transformEntries(entries: ConversationEntry[]): ConversationEntry[] {
  const out: ConversationEntry[] = [];

  for (const entry of entries) {
    if (entry.role !== 'user') {
      out.push(entry);
      continue;
    }

    const { text, timestamp, by } = entry;

    // Non-tagged injected content (skill body, system-reminder, hook context):
    // not typed by the user → demote to a labelled, collapsible system row.
    const injection = notThePersons(text, by);
    if (injection) {
      out.push({ role: 'system', text: text.trim(), timestamp, kind: injection.kind, label: injection.label });
      continue;
    }

    // No harness tags and not injected → a genuine user prompt, untouched.
    if (!hasHarnessTag(text)) {
      out.push(entry);
      continue;
    }

    const name = text.match(RE_COMMAND_NAME)?.[1].trim();

    // A slash command (e.g. /clear, /effort) → compact chip, stdout folded in.
    if (name) {
      const args = text.match(RE_COMMAND_ARGS)?.[1].trim() || undefined;
      const stdout = text.match(RE_STDOUT)?.[1].trim() || undefined;
      out.push({ role: 'command', name, args, stdout, timestamp });
      continue;
    }

    // A standalone stdout block usually belongs to the command just above it
    // (same logical action, emitted as a separate message). Fold it in.
    const stdout = text.match(RE_STDOUT)?.[1].trim();
    const caveat = text.match(RE_CAVEAT)?.[1].trim();
    if (stdout && !caveat) {
      const last = out[out.length - 1];
      if (last && last.role === 'command' && !last.stdout) {
        out[out.length - 1] = { ...last, stdout };
        continue;
      }
      out.push({ role: 'system', text: stdout, timestamp, kind: 'plumbing' });
      continue;
    }

    // Caveat boilerplate (or any leftover plumbing) → collapsible system row.
    out.push({ role: 'system', text: caveat ?? text.trim(), timestamp, kind: 'plumbing' });
  }

  return out;
}
