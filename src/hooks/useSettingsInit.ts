/**
 * useSettingsInit — Load persisted settings from IndexedDB on app startup.
 * Call once at the top level (e.g., App.tsx).
 */
import { useEffect, useRef } from 'react';
import { db } from '@/lib/db';
import { useSettingsStore } from '@/stores/settingsStore';
import { useShortcutStore } from '@/stores/shortcutStore';
import { soundEngine } from '@/lib/soundEngine';
import type { KeyCombo, ShortcutActionId } from '@/types/shortcut';
import { isNativeMobileApp, useIsDesktopApp } from '@/lib/platform';

/** The newest AI popup's languages, or null. An agent step's explanation names none, so it says nothing. */
async function lastPopupLanguages(): Promise<{ nativeLanguage: string; learningLanguage: string } | null> {
  try {
    const row = await db.translationLogs.orderBy('createdAt').reverse().filter((r) => !!r.nativeLanguage).first();
    return row ? { nativeLanguage: row.nativeLanguage, learningLanguage: row.learningLanguage } : null;
  } catch {
    return null;
  }
}

export function useSettingsInit(): void {
  const loaded = useRef(false);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;

    (async () => {
      try {
        const rows = await db.settings.toArray();
        // Someone who used the AI popup before it asked for a language keeps the ones it used.
        const lastPopup = rows.some((r) => r.key === 'answerLanguages') ? null : await lastPopupLanguages();
        if (rows.length === 0 && !lastPopup) {
          // A first run. Say so, or the next start would take this run's popups for an older version's.
          await db.settings.put({ key: 'answerLanguages', value: '[]', updatedAt: Date.now() });
          return;
        }

        const restored: Record<string, unknown> = {};
        for (const row of rows) {
          const { key, value } = row;
          if (typeof value === 'string') {
            // Try to parse JSON objects/arrays that were stringified
            try {
              const parsed = JSON.parse(value);
              if (typeof parsed === 'object' && parsed !== null) {
                restored[key] = parsed;
                continue;
              }
            } catch {
              // Not JSON — use as-is
            }
          }
          restored[key] = value;
        }

        useSettingsStore.getState().loadFromDb(restored, lastPopup);

        // Load shortcut binding overrides
        if (restored.shortcutBindings && typeof restored.shortcutBindings === 'object') {
          useShortcutStore.getState().loadFromDb(
            restored.shortcutBindings as Partial<Record<ShortcutActionId, KeyCombo>>,
          );
        }
      } catch {
        // IndexedDB not available — use defaults
      }
    })();
  }, []);

  // Sync master volume from settings to the sound engine
  const volume = useSettingsStore((s) => s.soundSettings.volume);
  useEffect(() => {
    soundEngine.setVolume(volume);
  }, [volume]);

  // Push the terminal replay-buffer size to the server whenever it changes (and
  // once on mount / after settings load). Best-effort: the server clamps and
  // defaults, so a failed push is harmless.
  // It is the Mac's setting: the route answers this machine only (another device
  // gets a 404), and the phone app, whose routes are an allow-list, doesn't send
  // it at all (e2e run 5, F4).
  const replayBufferBytes = useSettingsStore((s) => s.terminalReplayBufferBytes);
  useEffect(() => {
    if (isNativeMobileApp()) return;
    fetch('/api/config/terminal-buffer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bytes: replayBufferBytes }),
    }).catch(() => {
      // Server unreachable — it keeps its default; will re-push on next change.
    });
  }, [replayBufferBytes]);

  // Keep-awake (AASC-16) is the server's own setting since Nov 27 2026 (server-config.json `keepAwake`,
  // Settings' KeepAwakeControl). Once, carry an older desktop window's "on" across: when this computer
  // never chose a mode, the old switch's on becomes `busy`. An off, or a mode already saved, is left alone.
  const keepAwakeLegacy = useSettingsStore((s) => s.keepAwakeWhileWorking);
  const isDesktopApp = useIsDesktopApp();
  useEffect(() => {
    if (!isDesktopApp || keepAwakeLegacy !== true) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch('/api/config/keep-awake', { signal: controller.signal });
        if (!res.ok) return;
        const body = (await res.json()) as { data?: { saved?: boolean } };
        if (body.data?.saved !== false || controller.signal.aborted) return;
        await fetch('/api/config/keep-awake', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'busy' }),
          signal: controller.signal,
        });
      } catch {
        // Unreachable or an older server: try again on the next start.
      }
    })();
    return () => controller.abort();
  }, [keepAwakeLegacy, isDesktopApp]);

  // Unlock Web Audio on first user interaction so alarm sounds can play
  useEffect(() => {
    if (soundEngine.isUnlocked()) return;

    function unlock() {
      soundEngine.unlock();
      document.removeEventListener('click', unlock);
      document.removeEventListener('keydown', unlock);
      document.removeEventListener('touchstart', unlock);
    }

    document.addEventListener('click', unlock);
    document.addEventListener('keydown', unlock);
    document.addEventListener('touchstart', unlock);

    return () => {
      document.removeEventListener('click', unlock);
      document.removeEventListener('keydown', unlock);
      document.removeEventListener('touchstart', unlock);
    };
  }, []);
}
