/**
 * installedAgentsStore — which agent CLIs this computer has installed (GET /api/agents/installed, Dec 8 2026), and
 * the + NEW menu's launchers built from it: Claude and Codex always, plus every extra agent (OpenCode, Antigravity)
 * that is turned on in Settings → Hooks OR installed. An installed one that is still off is marked `needsEnable`:
 * the menu asks before turning it on (`enableAgentCli`, which installs its hooks), because an agent started
 * without its hooks never links to its card.
 *
 * Desktop only: the route is this computer's, so a remote browser or the phone gets nothing here and its menus
 * stay on `useLaunchers` (the enabled list) as before.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { EXTRA_LAUNCHERS, CLI_LAUNCHERS, type Launcher } from '@/components/layout/cliLaunchers';
import { useEnabledAgentsStore } from '@/stores/enabledAgentsStore';

export interface OfferedLauncher {
  launcher: Launcher;
  /** Installed here but off in Settings → Hooks: turn it on (with the person's OK) before starting it. */
  needsEnable: boolean;
}

interface InstalledAgentsState {
  /** Agent kinds this computer can start; null until read, or when this window can't ask. */
  installed: readonly string[] | null;
  load: () => Promise<void>;
}

let inFlight: Promise<void> | null = null;

async function readInstalled(): Promise<readonly string[] | null> {
  try {
    const res = await fetch('/api/agents/installed');
    if (!res.ok) return null;
    const value = ((await res.json()) as { installed?: unknown }).installed;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
}

export const useInstalledAgentsStore = create<InstalledAgentsState>((set, get) => ({
  installed: null,
  load: () => {
    if (get().installed !== null) return Promise.resolve();
    inFlight ??= readInstalled()
      .then((installed) => set({ installed }))
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },
}));

/** Pure: the launchers to offer, given the enabled and installed agent kinds. */
export function offeredLaunchers(
  enabledClis: readonly string[] | null | undefined,
  installed: readonly string[] | null | undefined,
): OfferedLauncher[] {
  const enabled = new Set(enabledClis ?? []);
  const here = new Set(installed ?? []);
  return [
    ...CLI_LAUNCHERS.map((launcher) => ({ launcher, needsEnable: false })),
    ...EXTRA_LAUNCHERS.flatMap((launcher) => {
      if (enabled.has(launcher.kind)) return [{ launcher, needsEnable: false }];
      return here.has(launcher.kind) ? [{ launcher, needsEnable: true }] : [];
    }),
  ];
}

/** The + NEW menu's launchers: enabled agents, and installed ones still off (marked). */
export function useOfferedLaunchers(): OfferedLauncher[] {
  const enabledClis = useEnabledAgentsStore((s) => s.enabledClis);
  const loadEnabled = useEnabledAgentsStore((s) => s.load);
  const installed = useInstalledAgentsStore((s) => s.installed);
  const loadInstalled = useInstalledAgentsStore((s) => s.load);
  useEffect(() => {
    void loadEnabled();
    void loadInstalled();
  }, [loadEnabled, loadInstalled]);
  return offeredLaunchers(enabledClis, installed);
}

/**
 * Turn an agent on, as Settings → Hooks does: install its hooks (keeping the hook density and every agent already
 * on), save it to the enabled list, and refresh the menus. Resolves to an error message, or null when it is on.
 */
export async function enableAgentCli(kind: string): Promise<string | null> {
  try {
    const statusRes = await fetch('/api/hooks/status');
    if (!statusRes.ok) return 'Could not read the hook settings.';
    const status = (await statusRes.json()) as { density?: unknown; enabledClis?: unknown };
    const density = status.density === 'high' || status.density === 'medium' || status.density === 'low' ? status.density : 'medium';
    const current = Array.isArray(status.enabledClis) ? status.enabledClis.filter((v): v is string => typeof v === 'string') : ['claude'];
    const res = await fetch('/api/hooks/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ density, enabledClis: [...new Set([...current, kind])] }),
    });
    if (!res.ok) return 'Could not install its hooks. Try Settings → Hooks.';
    await useEnabledAgentsStore.getState().refresh();
    return null;
  } catch {
    return 'Could not reach AASC.';
  }
}
