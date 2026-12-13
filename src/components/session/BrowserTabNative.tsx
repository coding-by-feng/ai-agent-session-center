/**
 * BrowserTabNative — the BROWSER tab in the desktop app (Dec 14 2026): this session's OWN browser, with tabs.
 *
 *   [ Admin users ✦ × ][ Checkout test × ][ localhost:5173 × ]  +
 *   ‹  ›  ⟳  [ http://localhost:5173/admin                ]  ⎘  ✦  ↗
 *   ┌──────────────────────────────────────────────────────────┐
 *   │ the active tab's page (a native view laid over the stage) │
 *   └──────────────────────────────────────────────────────────┘
 *
 * The pages live in the main process (electron/browserInstances.ts): one tab set per session, its own cookie jar,
 * kept across restarts, and the same browser the session's agent drives with its browser_* tools. This component only
 * reports where the stage is (attach / bounds) and takes the page away (detach) whenever it can't be seen: the tab is
 * hidden, the window is hidden, or a dialog, menu or list is open (a native view paints over every DOM overlay).
 *
 * Tabs: + or ⌘T types an address into a new tab; × or ⌘W closes; ⌘⇧C copies the address. Double-click a tab to name
 * it (blank clears your name). ✦ marks a name AASC's small model gave; the ✦ button turns that off for the tab.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { BrowserTabInfo, BrowserTabsApi, BrowserTabsState } from '@/types/electron';
import IconButton from '@/components/ui/IconButton';
import Button from '@/components/ui/Button';
import TextInput from '@/components/ui/TextInput';
import {
  BROWSER_NAVIGATE_EVENT, isOwnAppUrl, normalizeBrowserUrl, recentBrowserUrls, rememberRecentUrl, saveBrowserUrl,
} from '@/lib/browserUrl';
import { overlayOpen, sameRect, stageRect, type StageRect } from '@/lib/browserOverlay';
import styles from '@/styles/modules/BrowserTab.module.css';

const hostOf = (url: string): string => {
  try { return new URL(url).host; } catch { return url; }
};

const tabLabel = (t: Pick<BrowserTabInfo, 'name' | 'title' | 'url'>): string => t.name || t.title.trim() || hostOf(t.url);

interface Props {
  sessionId: string;
  api: BrowserTabsApi;
}

const EMPTY: BrowserTabsState = { key: '', tabs: [], activeId: null, max: 12 };

export default function BrowserTabNative({ sessionId, api }: Props) {
  const [state, setState] = useState<BrowserTabsState>(EMPTY);
  const [address, setAddress] = useState('');
  const [newTab, setNewTab] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const shownRef = useRef<StageRect | null>(null);

  const active = state.tabs.find((t) => t.id === state.activeId) ?? null;
  const activeUrl = active?.url ?? null;

  /** Takes a result; shows its error, applies a new state. */
  const take = useCallback((r: { ok: true; data: unknown } | { ok: false; error: string }) => {
    if (!r.ok) { setRefusal(r.error); return; }
    const data = r.data as Partial<BrowserTabsState> | null;
    if (data && Array.isArray(data.tabs) && data.key === sessionId) setState(data as BrowserTabsState);
  }, [sessionId]);

  // This session's tabs, now and as they change (the agent opens and closes them too).
  useEffect(() => {
    let live = true;
    void api.state(sessionId).then((r) => { if (live) take(r); });
    const off = api.onChanged((s) => { if (live && s.key === sessionId) setState(s); });
    const offCmd = api.onCommand((c) => {
      if (live && c.key === sessionId && c.command === 'new-tab') {
        setNewTab(true);
        setAddress('');
        addressRef.current?.focus();
      }
    });
    return () => { live = false; off(); offCmd(); };
  }, [api, sessionId, take]);

  // The address bar follows the active tab, unless the person is typing in it.
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  if (activeUrl !== shownUrl) {
    setShownUrl(activeUrl);
    if (!newTab && !editing) setAddress(activeUrl ?? '');
  }
  // The detach ⧉ (DetailTabs) and an older build read the last page from here.
  useEffect(() => { if (activeUrl) saveBrowserUrl(sessionId, activeUrl); }, [sessionId, activeUrl]);

  // Show the native page over the stage only while it can be seen.
  useEffect(() => {
    const sync = () => {
      const rect = document.hidden || overlayOpen(document, rootRef.current) || !state.activeId ? null : stageRect(stageRef.current);
      if (sameRect(rect, shownRef.current)) return;
      const was = shownRef.current;
      shownRef.current = rect;
      if (!rect) void api.detach(sessionId);
      else if (!was) void api.attach(sessionId, rect);
      else void api.bounds(sessionId, rect);
    };
    let frame = 0;
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(sync); };
    sync();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
    if (resize && stageRef.current) resize.observe(stageRef.current);
    const mutations = new MutationObserver(soon);
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal', 'role', 'open', 'hidden'] });
    window.addEventListener('resize', soon);
    document.addEventListener('visibilitychange', soon);
    // A panel that moves without resizing (a split dragged, a column opened) fires nothing: check now and then.
    const poll = window.setInterval(sync, 500);
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', soon);
      document.removeEventListener('visibilitychange', soon);
      window.clearInterval(poll);
      shownRef.current = null;
      void api.detach(sessionId);
    };
  }, [api, sessionId, state.activeId]);

  const open = useCallback((raw: string, inNewTab: boolean) => {
    const next = normalizeBrowserUrl(raw);
    if (!next) { setRefusal('Type a web address, like localhost:5173.'); return; }
    if (isOwnAppUrl(next)) { setRefusal('That is this AASC itself.'); return; }
    setRefusal(null);
    setNewTab(false);
    rememberRecentUrl(next);
    if (inNewTab || !state.activeId) void api.open(sessionId, next).then(take);
    else void api.navigate(sessionId, state.activeId, next).then(take);
  }, [api, sessionId, state.activeId, take]);

  // A localhost link from the terminal opens in a new tab here.
  useEffect(() => {
    const onNavigate = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId?: string; url?: string }>).detail;
      if (detail?.sessionId === sessionId && detail.url) open(detail.url, true);
    };
    document.addEventListener(BROWSER_NAVIGATE_EVENT, onNavigate);
    return () => document.removeEventListener(BROWSER_NAVIGATE_EVENT, onNavigate);
  }, [sessionId, open]);

  const submit = useCallback((e: FormEvent) => {
    e.preventDefault();
    open(address, newTab);
  }, [address, newTab, open]);

  const startNewTab = useCallback(() => {
    if (state.tabs.length >= state.max) { setRefusal(`At most ${state.max} tabs: close one first.`); return; }
    setNewTab(true);
    setAddress('');
    addressRef.current?.focus();
  }, [state.tabs.length, state.max]);

  const closeTab = useCallback((id: string) => { void api.close(sessionId, id).then(take); }, [api, sessionId, take]);
  const copyUrl = useCallback(() => {
    if (state.activeId) void api.copyUrl(sessionId, state.activeId).then((r) => { if (!r.ok) setRefusal(r.error); });
  }, [api, sessionId, state.activeId]);
  const go = useCallback((where: 'back' | 'forward' | 'reload') => {
    if (state.activeId) void api.go(sessionId, state.activeId, where).then((r) => { if (!r.ok) setRefusal(r.error); });
  }, [api, sessionId, state.activeId]);
  const openOutside = useCallback(() => {
    if (activeUrl) window.open(activeUrl, '_blank', 'noopener,noreferrer');
  }, [activeUrl]);

  const commitRename = useCallback(() => {
    if (!renaming) return;
    const text = renaming.text.trim();
    setRenaming(null);
    void api.rename(sessionId, renaming.id, text === '' ? null : text).then(take);
  }, [api, sessionId, renaming, take]);

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLElement>) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    if (k === 't' && !e.shiftKey) { e.preventDefault(); startNewTab(); }
    else if (k === 'w' && !e.shiftKey && state.activeId) { e.preventDefault(); closeTab(state.activeId); }
    else if (k === 'c' && e.shiftKey) { e.preventDefault(); copyUrl(); }
  }, [startNewTab, closeTab, copyUrl, state.activeId]);

  const recent = state.tabs.length === 0 ? recentBrowserUrls() : [];

  return (
    <section ref={rootRef} className={styles.root} aria-label="Browser" onKeyDown={onKeyDown}>
      <div className={styles.tabStrip} role="tablist" aria-label="Browser tabs">
        {state.tabs.map((t) => (
          <div key={t.id} className={styles.tabChip} data-active={t.active || undefined}>
            {renaming?.id === t.id ? (
              <TextInput
                className={styles.tabRename}
                value={renaming.text}
                maxLength={24}
                autoFocus
                aria-label="Tab name"
                onChange={(e) => setRenaming({ id: t.id, text: e.target.value })}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
                  if (e.key === 'Escape') { e.preventDefault(); setRenaming(null); }
                }}
              />
            ) : (
              <button
                type="button"
                role="tab"
                aria-selected={t.active}
                className={styles.tabButton}
                title={`${t.url}\nDouble-click to name this tab`}
                onClick={() => { void api.switchTo(sessionId, t.id).then(take); }}
                onDoubleClick={() => setRenaming({ id: t.id, text: t.name ?? '' })}
              >
                {t.naming && <span className={styles.tabSpinner} aria-label="Naming" />}
                <span className={styles.tabLabel}>{tabLabel(t)}</span>
                {t.nameBy === 'ai' && <span className={styles.tabAi} aria-label="named by AASC">✦</span>}
              </button>
            )}
            <IconButton size="sm" label="Close tab" ariaLabel={`Close tab ${tabLabel(t)}`} tooltip={false} onClick={() => closeTab(t.id)}>×</IconButton>
          </div>
        ))}
        <IconButton size="sm" label="New tab" shortcut="⌘T" disabled={state.tabs.length >= state.max} onClick={startNewTab}>+</IconButton>
      </div>
      <form className={styles.toolbar} onSubmit={submit}>
        <IconButton size="sm" label="Back" disabled={!active?.back} onClick={() => go('back')}>‹</IconButton>
        <IconButton size="sm" label="Forward" disabled={!active?.forward} onClick={() => go('forward')}>›</IconButton>
        <IconButton size="sm" label="Reload" disabled={!active} onClick={() => go('reload')}>
          <span className={styles.reload} data-loading={active?.loading || undefined}>⟳</span>
        </IconButton>
        <TextInput
          ref={addressRef}
          className={styles.address}
          value={address}
          onChange={(e) => { setAddress(e.target.value); setRefusal(null); }}
          onFocus={() => setEditing(true)}
          onBlur={() => { setEditing(false); if (newTab && address === '') setNewTab(false); }}
          placeholder={newTab || !active ? 'Type a URL for a new tab, e.g. localhost:5173' : 'Type a URL'}
          aria-label="Address"
          aria-invalid={refusal ? true : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <IconButton size="sm" label="Copy address" shortcut="⌘⇧C" disabled={!active} onClick={copyUrl}>⎘</IconButton>
        <IconButton
          size="sm"
          label="AI tab names"
          description="Let AASC name this tab from its title and address (never its query or page text)."
          pressed={active ? active.aiNaming : false}
          disabled={!active}
          onClick={() => { if (active) void api.setAiNaming(sessionId, active.id, !active.aiNaming).then(take); }}
        >✦</IconButton>
        <IconButton size="sm" label="Open in your browser" disabled={!active} onClick={openOutside}>↗</IconButton>
      </form>
      {refusal && <p className={styles.refusal} role="alert">{refusal}</p>}
      <div ref={stageRef} className={styles.stage}>
        {state.tabs.length === 0 && (
          <div className={styles.empty}>
            <p className={styles.emptyText}>Open a page to see it here. This session’s agent can use this browser too.</p>
            {recent.length > 0 && (
              <ul className={styles.recent} aria-label="Recent pages">
                {recent.map((r) => (
                  <li key={r} className={styles.recentItem}>
                    <Button size="sm" className={styles.recentButton} title={r} onClick={() => open(r, true)}>
                      <span className={styles.recentLabel}>{r.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
