/**
 * useInstalledSkills — which skills Claude and Codex have on this Mac (Dec 25 2026), for the Skill suites dialog.
 *
 * Read from the RESOURCES catalog. The server scans only when asked, so a skill installed since the last scan would
 * look missing: this shows the last scan at once, asks for one new scan, and polls until it lands. `null` while
 * nothing is known, or when any step fails; the dialog then offers what it always did.
 */
import { useEffect, useState } from 'react';
import { fetchCatalog, readExtraRoots, startScan } from '@/lib/resourcesApi';
import { installedSkillNames, type InstalledSkills } from '@/lib/skillSuites';

const POLL_MS = 750;

export function useInstalledSkills(): InstalledSkills | null {
  const [installed, setInstalled] = useState<InstalledSkills | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rescanned = false;

    async function check(): Promise<void> {
      try {
        const catalog = await fetchCatalog(signal);
        if (signal.aborted) return;
        if (catalog.state === 'error') return setInstalled(null);
        if (catalog.scannedAt) setInstalled(installedSkillNames(catalog.resources));
        const scanning = catalog.state === 'scanning';
        if (rescanned && !scanning) return;
        if (!rescanned && !scanning) await startScan(readExtraRoots(), signal);
        rescanned = true;
        if (!signal.aborted) timer = setTimeout(() => void check(), POLL_MS);
      } catch {
        if (!signal.aborted) setInstalled(null);
      }
    }

    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  return installed;
}
