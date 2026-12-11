/**
 * cliHooksOnLaunch — a Codex launched here gets its hooks first (Dec 11 2026).
 *
 * A Mac that never had Codex turned on under Settings → Hooks (`enabledClis` unset means Claude only) still let its
 * phone start a Codex session. Without hooks the card never heard from it: it stayed keyed by its
 * terminal, the Chat found no conversation, and the Mac's prompt typer (promptSubmit.ts) never saw the first
 * prompt confirmed, so every later send was refused as "busy" although Codex had answered.
 *
 * Every local agent launch line passes sshManager's withCodexLaunchFlags, so that is where this is called. For a
 * CLI that is not in `enabledClis` it adds it, saves server-config.json and runs the startup hook installer
 * (hookInstaller.js), the same as ticking it in Settings → Hooks. Once per CLI per run; a failure is logged and
 * the launch goes ahead.
 */
import log from './logger.js';
import { config as serverConfig, CONFIG_PATH } from './serverConfig.js';
import { saveServerConfigKeys } from './mobile/accountEnrollSetting.js';
import { ensureHooksInstalled } from './hookInstaller.js';

export type LaunchHookCli = 'codex';

export interface CliHooksOnLaunchDeps {
  /** The agents whose hooks are on (`enabledClis`, Claude only when unset). */
  enabled: () => readonly string[];
  save: (next: string[]) => void;
  install: () => void;
}

/** Returns a function that turns a CLI's hooks on when needed; true when it did so now. */
export function createCliHooksOnLaunch(deps: CliHooksOnLaunchDeps): (cli: LaunchHookCli) => boolean {
  const done = new Set<LaunchHookCli>();
  return (cli) => {
    if (done.has(cli)) return false;
    done.add(cli);
    const current = deps.enabled();
    if (current.includes(cli)) return false;
    try {
      deps.save([...current, cli]);
      deps.install();
      log.info('hooks', `Turned on ${cli} hooks: a ${cli} session was started and its hooks were off`);
      return true;
    } catch (err: unknown) {
      log.warn('hooks', `Could not turn on ${cli} hooks for a launch: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };
}

function enabledNow(): readonly string[] {
  return Array.isArray(serverConfig.enabledClis) && serverConfig.enabledClis.length > 0 ? serverConfig.enabledClis : ['claude'];
}

// Under Vitest a launch must never write the developer's real ~/.codex/config.toml or server-config.json: the tests
// drive createCliHooksOnLaunch with fakes instead.
export const ensureCliHooksOnLaunch: (cli: LaunchHookCli) => boolean = process.env.VITEST ? () => false : createCliHooksOnLaunch({
  enabled: enabledNow,
  save: (next) => {
    saveServerConfigKeys(CONFIG_PATH, { enabledClis: next });
    serverConfig.enabledClis = next;
  },
  install: () => ensureHooksInstalled(serverConfig),
});
