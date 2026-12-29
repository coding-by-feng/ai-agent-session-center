/**
 * shellWords.ts — a stored launch line is the live CLI's `ps` args: argv with its quotes gone (Dec 29 2026). A prompt
 * that was typed safely quoted (an AI popup translating "run `x`") comes back as loose words, and a relaunch types the
 * line into a shell, which would run `x`. So a line the shell would read as more than words is typed with each such
 * word quoted: the agent gets the same argv, and nothing in it runs.
 *
 *   claude Translate `x` now   →   claude Translate '`x`' now
 *
 * Only an agent's own line is touched. A line whose quotes already hold (typed as AASC built it) and AASC's
 * `<resume> || <fresh>` come back as they are.
 */
import { agentKindOfCommand } from '../src/lib/agentKinds.js';

const PLAIN_WORD = /^[A-Za-z0-9._:/=@%+,-]+$/;

/** Would a shell do more with this line than split it into words? An open quote counts: it swallows what follows. */
export function shellReadsMore(line: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (ch === '\\') {
      i += 1;
    } else if (ch === '`' || ch === '$' || ch === '!') {
      return true;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/[;&|<>()\r\n]/.test(ch)) {
      return true;
    }
  }
  return quote !== null;
}

/** The fresh halves older versions wrote; today's is the resume half without its id. */
const OLD_FALLBACKS: ReadonlySet<string> = new Set(['claude --continue', 'codex resume --last']);

/** AASC's own `<line with its resume> || <line>`: two agent lines that are each only words. */
function isResumeOrFresh(line: string): boolean {
  const at = line.lastIndexOf(' || ');
  if (at < 0) return false;
  const [resume, fresh] = [line.slice(0, at), line.slice(at + 4)];
  return (resume.startsWith(fresh) || OLD_FALLBACKS.has(fresh)) && !shellReadsMore(resume);
}

/** `line` as it may be typed into a shell: each word the shell would act on is quoted. */
export function typedAsWords(line: string): string {
  if (!agentKindOfCommand(line) || !shellReadsMore(line) || isResumeOrFresh(line)) return line;
  return line.trim().split(/\s+/)
    .map((word) => (PLAIN_WORD.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`))
    .join(' ');
}
