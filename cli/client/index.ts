/**
 * `aasc`: the AASC terminal client (terminal editions plan §9). List, attach to, send to,
 * queue for and watch the agent sessions on AASC servers, from any terminal.
 *
 * Two ways to reach a server: pairing (a computer token, shared sessions only, revocable)
 * or `--ssh` owner mode (the server's owner token read over SSH, through an SSH tunnel).
 */
import { parseArgs, type ParsedArgs } from './args.js';
import { processCtx, type Ctx } from './context.js';
import { CliError, EXIT } from './exitCodes.js';
import { createStore } from './store.js';
import { cmdAdd, cmdRemove, cmdServers } from './serverCommands.js';
import { cmdAttach, cmdLs, cmdQueue, cmdSend } from './sessionCommands.js';
import { cmdCp } from './cp.js';
import { cmdWatch } from './watchCommand.js';
import { cmdOpen } from './openCommand.js';
import { cmdRemote } from './remoteSetup.js';
import { backgroundDone } from './connect.js';
import { cleanText } from './sanitize.js';

declare const __AASC_VERSION__: string | undefined;
export const VERSION = typeof __AASC_VERSION__ === 'string' ? __AASC_VERSION__ : 'dev';

export const HELP = `aasc ${VERSION}: the AASC terminal client

Usage:
  aasc add '<pairing link>' [--name vps]
                                  pair as a computer; waits for Allow on the server
  aasc add --ssh you@host[:port] [--name vps] [--port 3333] [--remote-data-dir DIR]
                                  owner mode over SSH: no pairing, every session
  aasc remote setup you@host[:port] [--name vps] [--release X.Y.Z] [--tarball F.tgz]
                                  install aasc-server on a Linux machine over SSH (Node 22,
                                  jq; asks for its dashboard password there), run it as a
                                  service, then add it here as with add --ssh. Again: upgrade
  aasc servers [--json]           the servers added here
  aasc remove <server>            unpair and forget a server
  aasc ls [<server>] [--json]     sessions and their status
  aasc attach <session>           this terminal on the session's; Ctrl-] detaches,
                                  Ctrl-] twice types one Ctrl-]
  aasc send <session> "text"      type the prompt and press Enter [--force]
  aasc queue <session> "text"     add a paused item to the session's queue
  aasc cp [-r] [--force] <from> <to>
                                  copy files to or from a session's project, one side
                                  as <session>:<path> (3:docs/, vps:2:out/a.pdf, 3: for
                                  its top folder). -r: a folder (downloaded as .zip).
                                  An existing file is kept unless --force
  aasc watch [<server>] [--notify]
                                  status changes as they happen; bell on approval/input
  aasc open [<server>]            the server's web UI in your browser; with an --ssh
                                  server, or one reached over HTTPS, it opens a TCP port
                                  on 127.0.0.1 (for HTTPS, checked against the server's
                                  certificate key), reachable by this computer's other
                                  users while open. Every other --ssh command tunnels
                                  over a private Unix socket.

A session is its number in the last aasc ls, an id prefix, or words from its title.
With several servers, prefix the server: vps:2, vps:migrate db.

A paired server's home LAN and public addresses are used only over HTTPS, checked against
the certificate key in its pairing link; Tailscale stays plain HTTP inside WireGuard. A
server added before that is reached over Tailscale until you add it again with a new link.

Exit codes: 0 done · 1 usage · 2 unreachable · 3 not signed in · 4 session not found
            or not shared · 5 SSH failed · 6 only reachable unencrypted: pair again
Files: $XDG_CONFIG_HOME/aasc (default ~/.config/aasc), 0700; keys and the last sign-in
       are 0600 files.`;

type Command = (ctx: Ctx, args: ParsedArgs) => Promise<number>;

const COMMANDS: Record<string, Command> = {
  add: cmdAdd,
  servers: cmdServers,
  remove: cmdRemove,
  ls: cmdLs,
  attach: cmdAttach,
  send: cmdSend,
  queue: cmdQueue,
  cp: cmdCp,
  watch: cmdWatch,
  open: cmdOpen,
  remote: cmdRemote,
};

/** Run one `aasc` command; resolves with its exit code. Never throws. */
export async function main(argv: string[], makeCtx: () => Ctx = () => processCtx(createStore())): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT.USAGE;
  }
  if (args.flags.version) {
    process.stdout.write(`${VERSION}\n`);
    return EXIT.OK;
  }
  if (args.flags.help || args.command === null || args.command === 'help') {
    process.stdout.write(`${HELP}\n`);
    return EXIT.OK;
  }
  const command = COMMANDS[args.command];
  if (!command) {
    process.stderr.write(`Unknown command "${args.command.slice(0, 40)}". Run aasc --help.\n`);
    return EXIT.USAGE;
  }
  let ctx: Ctx | null = null;
  try {
    ctx = makeCtx();
    return await command(ctx, args);
  } catch (err) {
    // Messages can quote what a server or a link said: printed line by line, cleaned.
    const message = (err instanceof Error ? err.message : String(err)).split('\n').map(cleanText).join('\n');
    (ctx?.err ?? ((l: string) => process.stderr.write(`${l}\n`)))(message);
    return err instanceof CliError ? err.code : EXIT.USAGE;
  } finally {
    // The command has done its work and said so. An address check started beside it may still
    // be out: it gets the rest of its own deadline, and no more, before the process exits.
    await backgroundDone();
  }
}
