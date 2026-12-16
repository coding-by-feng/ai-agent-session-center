// launch.ts — how a central's launch line points its CLI at AASC's own /mcp endpoint.
//
// A central is an ordinary agent terminal (types.ts) launched with two extra things:
//   - flags that add one MCP server, `aasc`, to that launch: Claude's `--mcp-config '<json>'`, or
//     Codex's `-c 'mcp_servers.aasc.…'` overrides;
//   - the central's bearer token, in the PTY's environment as AASC_MCP_TOKEN.
// The token is never in a flag. Claude is given the text `${AASC_MCP_TOKEN}` in its Authorization header
// and expands it itself, which the shell must not do first, so the JSON is single-quoted; Codex is
// given the variable's NAME (`bearer_token_env_var`) and reads it. A command line, `ps` and a stored
// startup command therefore never hold a token.
//
// Like the status-line tap (config.ts), the flags exist only in the line typed into the PTY and are
// never stored. A stored command can still carry them, though: the hook records the live CLI's `ps`
// args, where the quotes are gone. So `stripCentralLaunch` also runs where a stored command comes in
// (sessionStore's capture, apiRouter's startupCommand) and on the line the resume route builds, and
// it finds the flags as text, not as shell words, because a session title ahead of the flag can hold
// shell syntax that hides it from the word reading. `applyCentralLaunch` swaps whatever of its own flags
// a line already has for fresh ones, so a relaunch is neither doubled nor left naming an old port.
// sshManager's two launch paths strip every launch that is not a wired central, so a clone of a
// central, or a central restored with MCP switched off, never types a flag that names a token it does
// not have. Only a bare `claude` or `codex` command word counts, the same rule as `applyStatusLineTap`
// and `applyCodexNoDaemon`.
//
// OpenCode (Dec 17 2026) takes no flag of ours: its line is typed as it is. It reads a whole config from the
// OPENCODE_CONFIG_CONTENT variable and expands `{env:NAME}` in it itself, so an OpenCode central's PTY gets that
// variable, naming the `aasc` server with the text `{env:AASC_MCP_TOKEN}`, beside the token (`centralPtyEnv`). Like
// the token, it is in the environment only, so no stored command can carry it.

import { STATUS_LINE_TAP_FLAG, simpleCommands, type ShellWord } from '../config.js';
import log from '../logger.js';
import { centrals } from './centrals.js';
import { getMcpPort, isAgendaFolder, isEverySessionEnabled, isMcpEnabled, isTcpPort } from './runtime.js';
import type { CentralCli, SessionCentralMarker } from './types.js';

/** The environment variable that carries a central's token into its PTY. */
export const MCP_TOKEN_ENV = 'AASC_MCP_TOKEN';

/** What the server is called in the CLI: Claude shows its tools as `mcp__aasc__…`. */
const MCP_SERVER_NAME = 'aasc';

/** What every Codex override of ours starts with: the server's keys in Codex's config. */
const CODEX_KEY_PREFIX = `mcp_servers.${MCP_SERVER_NAME}.`;

// ---------------------------------------------------------------------------
// The flags
// ---------------------------------------------------------------------------

/** The URL of /mcp on the loopback port. `port` is unchecked here: `mcpUrl` checks, the pattern builder passes a mark. */
const urlFor = (port: number | string): string => `http://127.0.0.1:${port}/mcp`;

function mcpUrl(port: number): string {
  if (!isTcpPort(port)) throw new RangeError(`Not a TCP port: ${String(port)}`);
  return urlFor(port);
}

/** `text` as one shell word that expands nothing: single quotes, closing and reopening around any inside. */
function singleQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function claudeConfigJson(url: string): string {
  return JSON.stringify({
    mcpServers: {
      [MCP_SERVER_NAME]: {
        type: 'http',
        url,
        headers: { Authorization: `Bearer \${${MCP_TOKEN_ENV}}` },
      },
    },
  });
}

/**
 * The JSON Claude's `--mcp-config` takes: the `aasc` server over HTTP on the loopback port, with the
 * token left as the literal `${AASC_MCP_TOKEN}`, which Claude expands from its own environment. It
 * has no single quote in it, so it can be single-quoted whole (`applyCentralLaunch` does).
 */
export function claudeMcpConfigJson(port: number): string {
  return claudeConfigJson(mcpUrl(port));
}

/** Codex's settings for the server, as `[key, TOML value]` pairs, for the URL given. */
function codexSettings(url: string): ReadonlyArray<readonly [key: string, tomlValue: string]> {
  return [
    ['url', JSON.stringify(url)],
    ['bearer_token_env_var', JSON.stringify(MCP_TOKEN_ENV)],
    ['tool_timeout_sec', '120'],
    ['startup_timeout_sec', '20'],
    // P5-41: AASC's own card is where the person approves. Codex's default ("auto") asks again for any tool marked
    // destructive or open-world, and under `approval_policy = "never"` refuses it before AASC sees the call.
    // P6-38: it covers every AASC tool, so with the cloud toolset turned on its writes with no card (a project pull or
    // copy, an alias reconcile, an install restore) run with no Codex prompt either, as they do for a Claude central.
    ['default_tools_approval_mode', JSON.stringify('approve')],
  ];
}

/**
 * Codex's `-c` overrides for the same server: its URL, the NAME of the variable that holds the token,
 * two timeouts (a tool may wait on another session, and the server may still be waking up), and Codex's approval mode
 * for its tools (AASC asks the person itself, P5-41).
 * Each element is a whole `-c '<key>=<TOML value>'` fragment, ready to join with spaces.
 */
export function codexMcpFlags(port: number): string[] {
  return codexSettings(mcpUrl(port)).map(
    ([key, value]) => `-c ${singleQuote(`mcp_servers.${MCP_SERVER_NAME}.${key}=${value}`)}`,
  );
}

// ---------------------------------------------------------------------------
// OpenCode: a config in the environment (Dec 17 2026)
// ---------------------------------------------------------------------------

/** The variable OpenCode reads a whole JSON config from, merged over its own files. */
export const OPENCODE_CONFIG_ENV = 'OPENCODE_CONFIG_CONTENT';

/** OpenCode's own substitution: it reads the variable from its environment. Never expanded by a shell (it is no shell syntax). */
const OPENCODE_TOKEN_PLACEHOLDER = `{env:${MCP_TOKEN_ENV}}`;

function opencodeServer(port: number): Record<string, unknown> {
  return { type: 'remote', url: mcpUrl(port), headers: { Authorization: `Bearer ${OPENCODE_TOKEN_PLACEHOLDER}` } };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The OPENCODE_CONFIG_CONTENT an OpenCode central's PTY gets: the `aasc` server over HTTP on the loopback port, its
 * Authorization header holding `{env:AASC_MCP_TOKEN}`, which OpenCode fills from its own environment. `existing` is a
 * config of the person's own in that variable: ours is added to its `mcp` servers and the rest kept; one that is not a
 * JSON object is replaced. Throws `RangeError` for a `port` that is not a TCP port.
 */
export function opencodeConfigContent(port: number, existing?: string): string {
  let base: Record<string, unknown> = {};
  if (existing !== undefined) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (isPlainObject(parsed)) base = parsed;
    } catch {
      // not JSON: replaced
    }
  }
  const servers = isPlainObject(base.mcp) ? base.mcp : {};
  return JSON.stringify({ ...base, mcp: { ...servers, [MCP_SERVER_NAME]: opencodeServer(port) } });
}

/**
 * The environment a PTY is spawned with, as far as AASC's tools are concerned. Never the token, or an `aasc` OpenCode
 * config, that the server itself inherited (it was started from inside a central's shell): those are that central's.
 * With `wiring`, the token; and for an OpenCode central (`cli`) the OpenCode config too. A Claude or Codex central's
 * environment gains the token and nothing else, as before. A new object: `env` is not changed.
 */
export function centralPtyEnv(
  env: Readonly<Record<string, string>>,
  wiring: CentralWiring | null,
  cli: CentralCli | null,
): Record<string, string> {
  const { [MCP_TOKEN_ENV]: _inherited, ...rest } = env;
  void _inherited;
  const own = rest[OPENCODE_CONFIG_ENV];
  const out: Record<string, string> = { ...rest };
  if (own !== undefined && own.includes(OPENCODE_TOKEN_PLACEHOLDER)) delete out[OPENCODE_CONFIG_ENV];
  if (wiring === null) return out;
  out[MCP_TOKEN_ENV] = wiring.token;
  if (cli === 'opencode') out[OPENCODE_CONFIG_ENV] = opencodeConfigContent(wiring.port, out[OPENCODE_CONFIG_ENV]);
  return out;
}

/** The CLI the wiring of a terminal about to be spawned is for: its central's, else the terminal's own seat's. */
export function wiredCliOf(marker: SessionCentralMarker | null | undefined, terminalId: string): CentralCli | null {
  const record = marker != null ? centrals.byId(marker.centralId) : centrals.byTerminal(terminalId);
  return record?.cli ?? null;
}

// ---------------------------------------------------------------------------
// Our exact flags, found as text
// ---------------------------------------------------------------------------
//
// Reading a line as shell words (below) is how flags are put on it and how a person's own are told
// from ours. It is the wrong way to find ours in a stored command. `ps` prints a session's title
// ahead of the flag with its quotes gone, and the title is untrusted text: `Central (main)`, `R&D` and
// `a;b` hold separators, `Kason's boss` and `5" pipe` a quote that never closes, and any of them stops
// the flag being a word of the `claude` command (or swallows it into another word). A flag the
// words cannot see is a flag that stays in the stored command, and replayed into a live shell that
// holds the token it expands the token into argv. So the flags this module generates are first found
// as text, whatever the rest of the line makes of them.

/** Stands in for the port while a pattern is built from the generators; no flag text can hold it. */
const PORT_MARK = '@port@';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text`, written with PORT_MARK where the port goes, as a regex source: the port is any run of digits. */
const patternOf = (text: string): string => text.split(PORT_MARK).map(escapeRegExp).join('\\d+');

/**
 * What a flag's value looks like on a line, as a regex source: as typed (single-quoted), as `ps`
 * prints it (the shell has eaten the single quotes, the value's own double quotes stay), and as `ps`
 * prints it with those gone too.
 */
const valueForms = (text: string): string =>
  [`'${patternOf(text)}'`, patternOf(text), patternOf(text.replaceAll('"', ''))].join('|');

/**
 * One generated flag anywhere in a line: after the start or blanks, then the flag, `=` or blanks,
 * then exactly the generated value for any port, and then the end of the line or something that
 * ends a word. Everything else, a person's own `--mcp-config ./mine.json` or `-c model=…` or a
 * config for another server, is not it. Global, so one pass removes every occurrence.
 */
const flagPattern = (flag: string, values: readonly string[]): RegExp =>
  new RegExp(
    `(?:^|[ \\t]+)${flag}(?:[ \\t]+|=)(?:${values.map(valueForms).join('|')})(?=$|[\\s;&|)])`,
    'g',
  );

const CLAUDE_FLAG_RE = flagPattern('--mcp-config', [claudeConfigJson(urlFor(PORT_MARK))]);

/**
 * Dec 4 2026: a Claude central also gets an allow rule for the `aasc` server's tools, so Claude Code's own permission
 * layer (a prompt, or auto mode's safety check, which refused a central's `session_close` as destructive) never stands
 * between a central and AASC. AASC's own gate decides instead: scope, the ending rails, and the confirmation card
 * (runTool.ts, with Always allow, grants.ts). One word with `=`, so it takes no value from what follows; it goes in
 * front of `--mcp-config`, which stays last. Removed with the config wherever that is (`removeExactFlags`).
 */
export const CLAUDE_ALLOW_FLAG = `--allowedTools=mcp__${MCP_SERVER_NAME}`;
const CLAUDE_ALLOW_RE = new RegExp(`(?:^|[ \\t]+)${escapeRegExp(CLAUDE_ALLOW_FLAG)}(?=$|[\\s;&|)])`, 'g');
const CODEX_FLAG_RE = flagPattern(
  '(?:-c|--config)',
  codexSettings(urlFor(PORT_MARK)).map(
    ([key, value]) => `mcp_servers.${MCP_SERVER_NAME}.${key}=${value}`,
  ),
);

/**
 * Remove every flag of ours that can be found as text, with the blanks in front of it: Claude's
 * config in each form it can take, and the five Codex overrides, on any command word, a bare
 * `codex` or the path `ps` prints for Codex's native binary.
 */
function removeExactFlags(line: string): string {
  return line.replace(CLAUDE_FLAG_RE, '').replace(CODEX_FLAG_RE, '').replace(CLAUDE_ALLOW_RE, '');
}

// ---------------------------------------------------------------------------
// Putting them on a line, and taking them off
// ---------------------------------------------------------------------------

type Cli = 'claude' | 'codex';

interface Edit {
  start: number;
  end: number;
  text: string;
}

const wordText = (line: string, word: ShellWord): string => line.slice(word.start, word.end);

/** The range that removes a word together with the blanks in front of it. */
function removal(line: string, word: ShellWord): Edit {
  let start = word.start;
  while (start > 0 && (line[start - 1] === ' ' || line[start - 1] === '\t')) start--;
  return { start, end: word.end, text: '' };
}

/** Apply edits that do not overlap, in one pass left to right; at one offset an insertion goes first. */
function applyEdits(line: string, edits: readonly Edit[]): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let copied = 0;
  for (const edit of ordered) {
    out += line.slice(copied, edit.start) + edit.text;
    copied = edit.end;
  }
  return out + line.slice(copied);
}

/** A Codex `-c` value that sets one of this server's keys: as typed (quoted) or as `ps` shows it (bare). */
const CODEX_OWN_SETTING = new RegExp(`^['"]?mcp_servers\\.${MCP_SERVER_NAME}\\.`);

/**
 * The words of one command, after the command word, that are flags this module adds. A flag and its
 * value are two words, and both are returned. What marks a flag as ours is what only ours says: the
 * token variable in a Claude config, a `mcp_servers.aasc.` key in a Codex override. A person's own
 * `--mcp-config ./mine.json` or `-c model=…` is not ours.
 */
function ownFlagWords(line: string, cli: Cli, args: readonly ShellWord[]): ShellWord[] {
  const own: ShellWord[] = [];
  for (let i = 0; i < args.length; i++) {
    const text = wordText(line, args[i]);
    const next = i + 1 < args.length ? args[i + 1] : null;
    const value = next === null ? '' : wordText(line, next);
    if (cli === 'claude') {
      if (text === '--mcp-config' && next !== null && value.includes(MCP_TOKEN_ENV)) {
        own.push(args[i], next);
        i++;
      } else if (text.startsWith('--mcp-config=') && text.includes(MCP_TOKEN_ENV)) {
        own.push(args[i]);
      }
    } else if (
      (text === '-c' || text === '--config') &&
      next !== null &&
      CODEX_OWN_SETTING.test(value)
    ) {
      own.push(args[i], next);
      i++;
    }
  }
  return own;
}

/**
 * Where Claude's flag goes: after the last word of the command, before the `||` / `&&` / `;` / carriage
 * return that ends it, and before a bare `--`, after which every word is a positional. `--mcp-config`
 * takes any number of values (`claude --help`: `<configs...>`), so anything after it that is not itself
 * a flag, an initial prompt, would be read as one more config; with nothing after it, nothing can be.
 */
function endOfOptions(line: string, first: ShellWord, args: readonly ShellWord[]): number {
  const dashDash = args.findIndex((word) => wordText(line, word) === '--');
  const last = dashDash === -1 ? args.length - 1 : dashDash - 1;
  return last >= 0 ? args[last].end : first.end;
}

/**
 * Walk the line's simple commands and, for each bare `claude` / `codex`, remove the flags of ours it
 * carries, then (with `flags`) insert fresh ones: Claude's at the end of its options (`endOfOptions`),
 * Codex's right after the command word (each `-c` takes exactly one value, so nothing can be taken).
 * Everything else, including the typed carriage return, is kept as it was.
 */
function rewrite(line: string, flags: Readonly<Record<Cli, string>> | null): string {
  const edits: Edit[] = [];
  for (const [first, ...args] of simpleCommands(line)) {
    if (!first) continue;
    const word = wordText(line, first);
    if (word !== 'claude' && word !== 'codex') continue;
    for (const own of ownFlagWords(line, word, args)) edits.push(removal(line, own));
    if (flags !== null) {
      const at = word === 'claude' ? endOfOptions(line, first, args) : first.end;
      edits.push({ start: at, end: at, text: flags[word] });
    }
  }
  return edits.length > 0 ? applyEdits(line, edits) : line;
}

/**
 * Point every `claude` / `codex` command on a launch line at /mcp: `claude --model opus` →
 * `claude --model opus --mcp-config '<json>'`, `codex --yolo` → `codex -c '…' … --yolo`.
 *
 * Works on a whole line, not just a command (a resume is typed as `claude … --resume 'id' || claude …`,
 * after a `cd … &&` on remote hosts, and ends in the carriage return that submits it) and decides per
 * command, so both halves of a fallback get the flags. A command word that is not a bare `claude` or
 * `codex` (a path, `echo claude`, a quoted one) is left alone, and so is a line with none. Idempotent:
 * flags of ours already on the line are replaced, not added to. Claude's flag goes at the END of the
 * command, so a prompt word after `claude` is never taken for a config (`endOfOptions`).
 *
 * Call it only for the string about to be typed into the LOCAL terminal of a central that has a token
 * in its environment (`centralWiringFor`), and never store the result. Throws `RangeError` for a
 * `port` that is not a TCP port.
 */
export function applyCentralLaunch(line: string, opts: { port: number }): string {
  return rewrite(removeExactFlags(line), {
    claude: ` ${CLAUDE_ALLOW_FLAG} --mcp-config ${singleQuote(claudeMcpConfigJson(opts.port))}`,
    codex: ` ${codexMcpFlags(opts.port).join(' ')}`,
  });
}

/**
 * Remove the flags `applyCentralLaunch` adds, in the form it types them and the form `ps` shows (the
 * shell has eaten the quotes, the title ahead of the flag has lost its own), whatever port they name.
 * A command must not carry them into a shell that was not given a token for them: the bare JSON is
 * mangled there, and `${AASC_MCP_TOKEN}` in it would be expanded onto the command line if the terminal
 * did have a token.
 *
 * Two passes. First the exact flags we generate are found as text (`removeExactFlags`), which does not
 * depend on how the words before them read, so a session title with shell syntax in it cannot hide
 * one. Then the word reading, which also takes a flag in some other quoting, as long as it names the
 * token variable or a `mcp_servers.aasc.` key. A command that has none of ours comes back exactly as it
 * was, a person's own `--mcp-config` included. Idempotent.
 */
export function stripCentralLaunch(given: string): string {
  const line = given.replace(AGENDA_FLAGS_RE, '');
  // Every flag either pass removes names the token variable or an `aasc` key, so a line that names
  // neither has none of ours: it goes back as it came. Checked first because the text pass's pattern
  // costs time quadratic in a run of blanks, and a stored command (the hook's capture) can be long.
  if (!line.includes(MCP_TOKEN_ENV) && !line.includes(CODEX_KEY_PREFIX)) return line;
  return rewrite(removeExactFlags(line), null);
}

// ---------------------------------------------------------------------------
// The Agenda session's limits
// ---------------------------------------------------------------------------

/**
 * What leaves the Agenda session with AASC's tools and nothing else. `--tools` is an allow-list: `TodoWrite` is named
 * because an empty value would be lost when `ps` prints the line. `--strict-mcp-config` drops the person's own MCP
 * servers, and `--allowedTools` lets AASC's run unasked (AASC asks the person itself). No quote in it: `ps` shows it as typed.
 */
const AGENDA_FLAGS = ' --tools=TodoWrite --strict-mcp-config --allowedTools=mcp__aasc';
const AGENDA_FLAGS_RE = new RegExp(escapeRegExp(AGENDA_FLAGS), 'g');

/** The only other flags an Agenda line keeps, each with the one value after it. */
const AGENDA_KEEPS: ReadonlySet<string> = new Set(['--model', '--effort', '-n', '--name', '--resume', '-r', '--session-id']);
/** Kept without a value: a fork that lost its flag would write into the conversation it was forked from. */
const AGENDA_KEEPS_ALONE: ReadonlySet<string> = new Set(['--continue', '-c', '--fork-session']);

/** May this flag stay? The two that can load anything stay only as AASC's own: its MCP config, its status-line tap. */
function agendaKeeps(flag: string, value: string): boolean {
  if (flag === '--mcp-config') return EXACT_CLAUDE_CONFIG.test(value);
  if (flag === '--settings') return ` ${flag} ${value}` === STATUS_LINE_TAP_FLAG;
  return AGENDA_KEEPS.has(flag);
}
const EXACT_CLAUDE_CONFIG = new RegExp(`^'${patternOf(claudeConfigJson(urlFor(PORT_MARK)))}'$`);

/**
 * The line an Agenda launch types: `claude`, its limits, and the few flags it needs. Built from an allow-list, so a
 * stored command cannot widen it, and a line that is not plainly `claude` (a wrapper, another CLI, shell syntax) is
 * replaced by a fresh one. Applied to the typed line only, and even when the MCP flags are missing (central sessions
 * off): the Agenda session must never come back as an unlimited agent.
 */
export function restrictAgendaLaunch(line: string): string {
  const end = /[\r\n]+$/.exec(line)?.[0] ?? '';
  const body = line.slice(0, line.length - end.length).replace(/(^|\|\|)(\s*)[^\s'"|;&$`\\]*\/claude(?=\s|$)/g, '$1$2claude');
  if (body.trim() === '') return line;
  const commands = simpleCommands(body);
  const fresh = `claude${AGENDA_FLAGS}`;
  if (commands.length === 0 || commands.some(([first]) => !first || wordText(body, first) !== 'claude')) return fresh + end;
  const built: string[] = [];
  for (const [, ...args] of commands) {
    let out = fresh;
    for (let i = 0; i < args.length; i++) {
      const flag = wordText(body, args[i]);
      const value = i + 1 < args.length ? wordText(body, args[i + 1]) : '';
      // The question a popup asks: the shell acts on nothing in single quotes.
      if (QUOTED_PROMPT.test(flag)) out += ` ${flag}`;
      if (AGENDA_KEEPS_ALONE.has(flag)) out += ` ${flag}`;
      if (!flag.startsWith('-') || AGENDA_KEEPS_ALONE.has(flag) || value === '' || value.startsWith('-')) continue;
      // A value is one plain or fully quoted word: what a shell would expand is not passed on.
      if (agendaKeeps(flag, value) && (flag === '--mcp-config' || flag === '--settings' || PLAIN_VALUE.test(value))) out += ` ${flag} ${value}`;
      i++;
    }
    built.push(out);
  }
  return built.join(' || ') + end;
}
/** Nothing a shell acts on: bare safe characters, single quotes, or double quotes without `$`, backtick or backslash. */
const PLAIN_VALUE = /^(?:[\w.:@%+,/][\w.:@%+,/-]*|'(?!-)[^']*'|"(?!-)[^"$`\\]*")$/;
/** Text in single quotes, an apostrophe in it written `'\\''`. Never one that reads as a flag. */
const QUOTED_PROMPT = /^'(?!-)(?!'\\''-)[^']+(?:'\\''[^']*)*'$/;

// ---------------------------------------------------------------------------
// Which launches carry them
// ---------------------------------------------------------------------------

/** What a launch needs to carry its central: the port to name in the flags, the token for the environment. */
export interface CentralWiring {
  port: number;
  token: string;
}

/**
 * Where the agent will run, as far as a central's token is concerned. Only `local` gets one: a remote
 * host is not this Mac, and inside tmux the token would outlive the central: a tmux server keeps the
 * environment it was started with for every session it creates later.
 */
export type LaunchPlace = 'local' | 'remote' | 'tmux';

/**
 * What the launch is for. A line typed into an existing terminal (`writeWhenReady`) is wired only if the
 * central is attached to that very terminal, because that PTY's environment is where the token is. A
 * terminal about to be spawned is wired only if the central is not attached to a terminal that is still
 * alive (`isTerminalLive`), because the token goes into its environment and one PTY is enough: a second
 * live copy is a second place for it to leak from.
 */
export type WiringTarget =
  | { terminalId: string }
  | { isTerminalLive: (terminalId: string) => boolean };

let warnedNoPort = false;

/**
 * Does this launch carry a central's wiring, and with what? Null when it does not: the terminal is not
 * a central's (`marker` is null or undefined: a config that went through JSON says `null`), MCP is
 * switched off (silently), the agent runs on a remote host or in tmux, the registry no longer holds the
 * central, the target rule above fails, or the server has not said which port it listens on. All of
 * those launch anyway, as an ordinary agent without the `aasc` server, and say why in the log (the port
 * once only).
 */
export function centralWiringFor(
  marker: SessionCentralMarker | null | undefined,
  place: LaunchPlace,
  target: WiringTarget,
): CentralWiring | null {
  if (marker == null || !isMcpEnabled()) return null;
  const id = marker.centralId;
  if (place === 'remote') {
    log.warn(
      'mcp',
      `Central ${id} is launching on a remote host: no MCP flags and no token (centrals run on this Mac only)`,
    );
    return null;
  }
  if (place === 'tmux') {
    log.warn(
      'mcp',
      `Central ${id} is launching in tmux: no MCP flags and no token (a tmux server keeps its environment for every later session)`,
    );
    return null;
  }
  const record = centrals.byId(id);
  if (record === null) {
    log.warn('mcp', `Central ${id} is not in the registry: launching without MCP flags or a token`);
    return null;
  }
  if ('terminalId' in target) {
    if (record.terminalId !== target.terminalId) {
      log.warn(
        'mcp',
        `Central ${id} is not attached to terminal ${target.terminalId}: its line is typed without MCP flags`,
      );
      return null;
    }
  } else if (record.terminalId !== null && target.isTerminalLive(record.terminalId)) {
    log.warn(
      'mcp',
      `Central ${id} already runs in terminal ${record.terminalId}: a second terminal launches without MCP flags or a token`,
    );
    return null;
  }
  const port = getMcpPort();
  if (port === null) {
    if (!warnedNoPort) {
      warnedNoPort = true;
      log.warn(
        'mcp',
        'The /mcp port is not known yet: centrals launch without MCP flags or a token',
      );
    }
    return null;
  }
  return { port, token: record.token };
}

// ---------------------------------------------------------------------------
// A plain session's own tools (`self` seats, Dec 10 2026)
// ---------------------------------------------------------------------------

/** The agent a launch line starts, by its first bare `claude` / `codex` / `opencode` command; null for none (a plain shell). */
export function agentOfLine(line: string): CentralCli | null {
  for (const [first] of simpleCommands(line)) {
    if (!first) continue;
    const word = wordText(line, first);
    if (word === 'claude' || word === 'codex' || word === 'opencode') return word;
  }
  return null;
}

/** What `selfWiringFor` reads of a terminal's config. */
export interface SelfSeatConfig {
  central?: SessionCentralMarker | null;
  isOps?: boolean;
  isFloating?: boolean;
  workingDir?: string;
}

/**
 * A `self` seat for a terminal about to be spawned: every local terminal that is not a central's, an ops shell, a
 * floating popup or the Agenda folder's gets the `aasc` tools scoped to its own card, while "Give every session AASC
 * tools" is on. Minted even for a shell whose agent line is typed later (resume, fork, restart spawn a shell first and
 * type into it): the token has to be in the PTY's environment from the start. A plain shell that never runs an agent
 * holds a token whose scope is a card that does not exist. One seat per terminal; the terminal's exit revokes it
 * (lifecycle.ts). Not for tmux or a remote host, for the same reasons as a central.
 */
export function selfWiringFor(config: SelfSeatConfig, place: LaunchPlace, terminalId: string, line: string): CentralWiring | null {
  if (config.central != null || config.isOps === true || config.isFloating === true) return null;
  if (place !== 'local' || isAgendaFolder(config.workingDir) || !isEverySessionEnabled()) return null;
  const port = getMcpPort();
  if (port === null) return null;
  const held = centrals.byTerminal(terminalId);
  if (held !== null) return held.kind === 'self' ? { port, token: held.token } : null;
  try {
    const seat = centrals.mint({ kind: 'self', scopeRef: terminalId, cli: agentOfLine(line) ?? 'claude', permissionMode: null });
    centrals.attachTerminal(seat.centralId, terminalId);
    return { port, token: seat.token };
  } catch (err) {
    log.warn('mcp', `No AASC tools for terminal ${terminalId}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** The seat a line typed into this terminal later uses (`writeWhenReady`): its own, minted at spawn; null for none. */
export function selfWiringOn(terminalId: string): CentralWiring | null {
  const seat = centrals.byTerminal(terminalId);
  const port = getMcpPort();
  return seat !== null && seat.kind === 'self' && port !== null ? { port, token: seat.token } : null;
}

/** Revoke the terminal's own seat (a spawn that failed after the mint). A central's record is never touched. */
export function releaseSelfSeat(terminalId: string): void {
  const seat = centrals.byTerminal(terminalId);
  if (seat !== null && seat.kind === 'self') centrals.revoke(seat.centralId);
}

/** @internal — test only: let the once-only warnings be heard again. */
export function __resetLaunchWarningsForTest(): void {
  warnedNoPort = false;
}
