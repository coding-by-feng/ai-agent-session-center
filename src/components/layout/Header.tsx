import HostedConnectionMenu from '@/components/hosted/HostedConnectionMenu';
import { useState, useCallback, useEffect, useRef } from 'react';
import { SettingsButton } from '@/components/settings/SettingsPanel';
import DevicePresenceChip from './DevicePresenceChip';
import MemoryChip from './MemoryChip';
import AttentionBell from './AttentionBell';
import CallAascButton from './CallAascButton';
import ImportReplaceModal, { IMPORT_REPLACE_MODAL_ID } from './ImportReplaceModal';
import { APP_DISPLAY_NAME, IS_LITE } from '@/lib/edition';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import { useT } from '@/stores/languageStore';
import { showToast } from '@/components/ui/ToastContainer';
import {
  buildSnapshot,
  downloadSnapshot,
  saveToConfig,
  loadFromConfig,
  loadFromFile,
  importSnapshot,
  type WorkspaceSnapshot,
} from '@/lib/workspaceSnapshot';
import styles from '@/styles/modules/Header.module.css';

// ---------------------------------------------------------------------------
// Workspace Export/Import buttons
// ---------------------------------------------------------------------------

function WorkspaceButtons() {
  const t = useT();
  const replacing = useRef(false);
  const [pendingImport, setPendingImport] = useState<{ snapshot: WorkspaceSnapshot; open: number } | null>(null);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showImportMenu, setShowImportMenu] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLDivElement>(null);

  const handleExport = useCallback((target: 'file' | 'config') => {
    setShowExportMenu(false);
    const sessions = useSessionStore.getState().sessions;
    const rooms = useRoomStore.getState().rooms;
    const snapshot = buildSnapshot(sessions, rooms);

    if (snapshot.sessions.length === 0) {
      showToast('No sessions with SSH config to export', 'warning');
      return;
    }

    if (target === 'file') {
      downloadSnapshot(snapshot);
      showToast(`Exported ${snapshot.sessions.length} sessions to file`, 'success');
    } else {
      saveToConfig(snapshot)
        .then(() => showToast(`Saved ${snapshot.sessions.length} sessions to AASC config`, 'success'))
        .catch((err) => showToast(err.message, 'error'));
    }
  }, []);

  const replaceWith = useCallback(async (snapshot: WorkspaceSnapshot, replaceConfirmed = false) => {
    if (replacing.current) return; // a double click on the answer
    replacing.current = true;
    setImporting(true);
    try {
      const { refused } = await importSnapshot(snapshot, {
        replaceConfirmed,
        onSessionCreated: (terminalId: string) => {
          useSessionStore.getState().selectSession(terminalId);
        },
        onComplete: (created: number, failed: number) => {
          const msg = `Imported ${created} session${created !== 1 ? 's' : ''}${failed > 0 ? `, ${failed} failed` : ''}`;
          showToast(msg, failed > 0 ? 'warning' : 'success');
        },
      });
      if (refused) showToast(t('header.importRefused', { open: refused }), 'warning');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      replacing.current = false;
      setImporting(false);
    }
  }, [t]);

  /** An import replaces the whole workspace: nothing to open means nothing is closed, and running agents are asked about. */
  const startImport = useCallback((snapshot: WorkspaceSnapshot) => {
    if (snapshot.sessions.length === 0) {
      showToast(t('header.importEmpty'), 'warning');
      return;
    }
    const open = [...useSessionStore.getState().sessions.values()].filter((s) => s.status !== 'ended').length;
    if (open === 0) {
      void replaceWith(snapshot);
      return;
    }
    setPendingImport({ snapshot, open });
    useUiStore.getState().openModal(IMPORT_REPLACE_MODAL_ID);
  }, [replaceWith, t]);

  const handleImportSnapshot = useCallback(async (source: 'file' | 'config') => {
    setShowImportMenu(false);
    if (source === 'file') {
      fileInputRef.current?.click();
      return;
    }
    try {
      const snapshot = await loadFromConfig();
      if (snapshot) startImport(snapshot);
      else showToast('No saved workspace found in AASC config', 'warning');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import failed', 'error');
    }
  }, [startImport]);

  const handleFileSelected = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      startImport(await loadFromFile(file));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Import failed', 'error');
    }
  }, [startImport]);

  // Close dropdowns on outside click or Escape
  const closeMenus = useCallback(() => {
    setShowExportMenu(false);
    setShowImportMenu(false);
  }, []);
  const menuOpen = showExportMenu || showImportMenu;
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenus(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen, closeMenus]);

  return (
    <>
      {/* Backdrop to close menus */}
      {menuOpen && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 99 }}
          onClick={closeMenus}
        />
      )}

      {/* Export button */}
      <div ref={exportRef} style={{ position: 'relative' }}>
        <button
          onClick={() => { setShowExportMenu((v) => !v); setShowImportMenu(false); }}
          title={t('header.exportWorkspace')}
          className={styles.headerIconBtn}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
        </button>
        {showExportMenu && (
          <div className={styles.workspaceMenu}>
            <div className={styles.workspaceMenuTitle}>{t('header.exportWorkspaceMenu')}</div>
            <button
              className={styles.workspaceMenuItem}
              onClick={() => handleExport('file')}
            >
              <span className={styles.workspaceMenuIcon}>&#128190;</span>
              {t('header.saveJson')}
            </button>
            <button
              className={styles.workspaceMenuItem}
              onClick={() => handleExport('config')}
            >
              <span className={styles.workspaceMenuIcon}>&#9881;</span>
              {t('header.saveConfig')}
            </button>
          </div>
        )}
      </div>

      {/* Import button */}
      <div ref={importRef} style={{ position: 'relative' }}>
        <button
          onClick={() => { setShowImportMenu((v) => !v); setShowExportMenu(false); }}
          title={t('header.importWorkspace')}
          className={styles.headerIconBtn}
          disabled={importing}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
        </button>
        {showImportMenu && (
          <div className={styles.workspaceMenu}>
            <div className={styles.workspaceMenuTitle}>{t('header.importWorkspaceMenu')}</div>
            <button
              className={styles.workspaceMenuItem}
              onClick={() => handleImportSnapshot('file')}
            >
              <span className={styles.workspaceMenuIcon}>&#128193;</span>
              {t('header.loadJson')}
            </button>
            <button
              className={styles.workspaceMenuItem}
              onClick={() => handleImportSnapshot('config')}
            >
              <span className={styles.workspaceMenuIcon}>&#9881;</span>
              {t('header.loadConfig')}
            </button>
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={handleFileSelected}
      />
      {pendingImport && (
        <ImportReplaceModal
          open={pendingImport.open}
          saved={pendingImport.snapshot.sessions.length}
          onConfirm={() => { void replaceWith(pendingImport.snapshot, true); }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

/**
 * Keyboard-shortcuts help. Moved here from NavBar, restyled from NavBar's
 * `.shortcutsBtn` to the shared `.headerIconBtn` so it matches the rest of this
 * cluster. The `?` glyph is text rather than an SVG (unlike its neighbours), so
 * it needs `.headerIconGlyph` to set a font — `.headerIconBtn` only sizes `svg`.
 * The title keeps the `(?)` hint: the key binding still works and shouldn't
 * lose its affordance just because the button moved.
 */
function ShortcutsButton() {
  const openModal = useUiStore((s) => s.openModal);
  const t = useT();
  return (
    <button
      className={`${styles.headerIconBtn} ${styles.headerIconGlyph}`}
      onClick={() => openModal('shortcuts')}
      title={t('header.shortcutsHint')}
      aria-label={t('header.shortcuts')}
    >
      ?
    </button>
  );
}

function ExitButton() {
  const t = useT();
  if (!window.electronAPI) return null;
  return (
    <button
      className={`${styles.headerIconBtn} ${styles.exitBtn}`}
      onClick={() => window.electronAPI?.quitApp()}
      title={t('header.quit')}
      aria-label={t('header.quitApp')}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M8 2v5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
        <path d="M5 3.8A6 6 0 1 0 11 3.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none"/>
      </svg>
    </button>
  );
}

export default function Header() {
  return (
    <header className={styles.header}>
      <div className={styles.title}>{APP_DISPLAY_NAME.toUpperCase()}</div>

      {/* All icon-only controls live in this one cluster. The `?` shortcuts
          button and the device-presence chip moved here out of NavBar, which
          keeps the route tabs from being pushed off-screen at narrow widths.
          Order is deliberate: the newcomers go FIRST so settings and quit keep
          their far-right corner positions (muscle memory), and the
          destructive-ish Quit stays furthest from the buttons that just moved. */}
      <div className={styles.stats}>
        <HostedConnectionMenu />
        <ShortcutsButton />
        {/* The device list, pairing and security are available even when working alone. */}
        <DevicePresenceChip />
        {/* What waits on you (Nov 26 2026): questions, approvals, proceed asks and centrals' alerts. Full only; it
            sits before the memory chip so Settings and Quit keep their corner. */}
        {/* Call AASC (Dec 9 2026): a voice call with the Voice central, as on the phone. Full only. */}
        <CallAascButton />
        {!IS_LITE && <AttentionBell />}
        {/* What macOS charges AASC for: mostly the CLIs in its terminals (Oct 28 2026). */}
        {!IS_LITE && <MemoryChip />}
        {/* Workspace export/import: a desktop file-system workflow (OS file
            dialogs, snapshot files). A phone never gets this header: it has the
            phone app (AASC-48). */}
        {!IS_LITE && <WorkspaceButtons />}
        <SettingsButton />
        <ExitButton />
      </div>
    </header>
  );
}
