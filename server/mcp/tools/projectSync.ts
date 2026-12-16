// tools/projectSync.ts — `project_sync_status` (Dec 16 2026), read only: the Projects cards' two-way sync with an SSH
// server, over GET /resources/sync (server/projectSync/router.ts, behind the Resources router's loopback + Host gate).
// Each link's local folder decides who sees it, by the history's folder rule (historyScope.ts `historyAllows`): a global
// central every link; a project central the links in its folders; a room central the links in the folders its sessions
// run in. Of a server only its name and platform are given (never its user, home or host-key digest), and only for the
// servers the shown links use. Running a sync stays with the person on the Projects card: it takes their decisions on
// conflicts and writes to another machine, so no tool starts one.
import { homedir } from 'node:os';
import type { ToolDef } from '../registry.js';
import { defineTool, fence, isRecord, oneLine, plain, plural, unwrap } from './define.js';
import { historyAllows } from './historyScope.js';
import { isoTime, num, records, str, strings, whole } from './shape.js';

/** A link's display path (`~/…`) as a folder. */
export function linkFolder(localPath: string): string {
  if (localPath === '~') return homedir();
  return localPath.startsWith('~/') ? `${homedir()}/${localPath.slice(2)}` : localPath;
}

const projectSyncStatus = defineTool({
  name: 'project_sync_status',
  toolset: 'cloud',
  title: 'Project sync with a server',
  description:
    'Lists the project folders synced with an SSH server (the Projects cards’ sync): each link’s name, local folder, ' +
    'server, direction, state (never, in-sync, pending, attention, running) and its last run’s state, counts and ' +
    'pending decisions. A global central sees every link; a project or room central only links in its folders. ' +
    'Starting a sync, and answering its conflicts, is the person’s, on the Projects card.',
  risk: 'read',
  phase: 2,
  input: {},
  async run(_args, ctx) {
    const body = unwrap<unknown>(await ctx.client.get('/resources/sync'));
    const overview = isRecord(body) ? body : {};
    const allows = historyAllows(ctx);
    const links = records(overview.links).filter((l) => {
      const path = str(l.localPath);
      return path !== null && path !== '' && allows(linkFolder(path));
    });
    const runs = new Map(records(overview.runs).map((r) => [str(r.id) ?? '', r]));
    const used = new Set(links.map((l) => str(l.deviceId) ?? ''));
    const devices = records(overview.devices)
      .filter((d) => used.has(str(d.id) ?? ''))
      .map((d) => ({ id: str(d.id) ?? '', name: str(d.name) ?? '', platform: str(d.platform) ?? '' }));
    const deviceName = new Map(devices.map((d) => [d.id, d.name]));
    const shown = links.map((l) => {
      const run = runs.get(str(l.lastRunId) ?? '');
      return {
        id: str(l.id) ?? '',
        name: str(l.name) ?? '',
        localPath: str(l.localPath) ?? '',
        server: deviceName.get(str(l.deviceId) ?? '') ?? '',
        remoteRoot: str(l.remoteRoot) ?? '',
        direction: str(l.direction) ?? '',
        state: str(l.state) ?? '',
        updatedAt: num(l.updatedAt),
        lastRun:
          run === undefined
            ? null
            : {
                id: str(run.id) ?? '',
                state: str(run.state) ?? '',
                done: whole(run.done),
                failed: whole(run.failed),
                total: whole(run.total),
                pendingDecisions: whole(run.pendingDecisions),
                updatedAt: num(run.updatedAt),
                warnings: strings(run.warnings).length,
              },
      };
    });
    const data = { supported: overview.supported !== false, links: shown, devices };
    if (overview.supported === false) {
      return { data, summary: 'Project sync is not offered where AASC runs on Windows.' };
    }
    if (shown.length === 0) return { data, summary: 'No synced project folders you can see.' };
    const rows = shown.map(
      (l) =>
        `${l.id} · ${JSON.stringify(oneLine(l.name, 60))} · ${l.localPath} ↔ ${JSON.stringify(oneLine(l.server, 40))}:${l.remoteRoot} · ` +
        `${l.direction} · ${l.state}` +
        (l.lastRun === null
          ? ''
          : ` · last run ${l.lastRun.state} ${l.lastRun.done}/${l.lastRun.total}` +
            (l.lastRun.failed > 0 ? `, ${l.lastRun.failed} failed` : '') +
            (l.lastRun.pendingDecisions > 0 ? `, ${plural(l.lastRun.pendingDecisions, 'decision')} waiting` : '') +
            ` (${isoTime(l.lastRun.updatedAt)})`),
    );
    const attention = shown.filter((l) => l.state === 'attention' || l.state === 'pending').length;
    return {
      data,
      summary:
        `${plural(shown.length, 'synced folder')}${attention > 0 ? `, ${plain(String(attention), 4)} waiting on the person` : ''}.\n` +
        fence('project-sync', 'links', rows.join('\n')),
    };
  },
});

export const projectSyncTools: readonly ToolDef[] = [projectSyncStatus];
