/**
 * BrowserTab — a web page inside the session panel (Dec 8 2026), usually the project's dev server, so the person
 * watches the agent change it without switching to Chrome.
 *
 *   ‹  ›  ⟳  [ http://localhost:5173/                    ]  ↗
 *   (its own window: the ⧉ beside the BROWSER tab's name, DetailTabs.tsx, Dec 14 2026)
 *   ┌──────────────────────────────────────────────────────────┐
 *   │ the live page                                             │
 *   └──────────────────────────────────────────────────────────┘
 *
 * The desktop app shows it in Electron's <webview> (electron/browserPane.ts: no preload, no Node, sandboxed, its
 * own cookie jar, http(s) only, no device permissions), so sites that refuse framing still load. A browser
 * dashboard has no <webview>: an <iframe> then, which many sites refuse (that can't be detected from here), and
 * ↗ is always there to open the page in a real browser; ‹ › hide there (a cross-origin frame's history is closed).
 *
 * Each session remembers its last page (browserUrl.ts). A localhost link clicked in the terminal arrives as a
 * `browserTab:navigate` event (DetailPanel's opener). Reached only through lazy() from DetailPanel; Full only.
 *
 * Dec 14 2026: in the desktop app each session has its own browser with tabs instead (BrowserTabNative.tsx,
 * electron/browserInstances.ts); this single-page view stays for browser dashboards.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { WebviewElement } from '@/types/webview';
import IconButton from '@/components/ui/IconButton';
import Button from '@/components/ui/Button';
import TextInput from '@/components/ui/TextInput';
import {
  BROWSER_NAVIGATE_EVENT, canUseWebview, isOwnAppUrl, loadBrowserUrl, normalizeBrowserUrl, recentBrowserUrls, rememberRecentUrl, saveBrowserUrl,
} from '@/lib/browserUrl';
import styles from '@/styles/modules/BrowserTab.module.css';

const BrowserTabNative = lazy(() => import('./BrowserTabNative'));

const hostOf = (url: string): string => {
  try { return new URL(url).host; } catch { return url; }
};

interface BrowserTabProps {
  sessionId: string;
}

/**
 * The desktop app with per-session browsers (Dec 14 2026) shows this session's OWN browser, with tabs, that its agent
 * drives too (BrowserTabNative). Elsewhere (a browser dashboard, an older desktop build) the single-page view below.
 */
export default function BrowserTab({ sessionId }: BrowserTabProps) {
  const api = typeof window !== 'undefined' ? window.electronAPI?.browserTabs : undefined;
  if (api) {
    return (
      <Suspense fallback={null}>
        <BrowserTabNative sessionId={sessionId} api={api} />
      </Suspense>
    );
  }
  return <SinglePageBrowser sessionId={sessionId} />;
}

function SinglePageBrowser({ sessionId }: BrowserTabProps) {
  const useWebview = useMemo(() => canUseWebview(), []);
  // The page the view was last pointed at by this tab (not every link clicked inside it).
  const [url, setUrl] = useState<string | null>(() => loadBrowserUrl(sessionId));
  const [address, setAddress] = useState<string>(() => url ?? '');
  const [refusal, setRefusal] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState({ back: false, forward: false });
  const [frameKey, setFrameKey] = useState(0);
  const viewRef = useRef<WebviewElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const recent = useMemo(() => (url ? [] : recentBrowserUrls()), [url]);

  const go = useCallback(
    (raw: string) => {
      const next = normalizeBrowserUrl(raw);
      if (!next) { setRefusal('Type a web address, like localhost:5173.'); return; }
      if (isOwnAppUrl(next)) { setRefusal('That is this AASC itself.'); return; }
      setRefusal(null);
      setFailure(null);
      setAddress(next);
      saveBrowserUrl(sessionId, next);
      rememberRecentUrl(next);
      const view = viewRef.current;
      if (useWebview && view) {
        view.loadURL(next).catch(() => { /* did-fail-load reports it */ });
      } else {
        setUrl(next);
        setFrameKey((k) => k + 1);
      }
    },
    [sessionId, useWebview],
  );

  const submit = useCallback((e: FormEvent) => {
    e.preventDefault();
    go(address);
  }, [address, go]);

  const reload = useCallback(() => {
    setFailure(null);
    if (useWebview) viewRef.current?.reload();
    else setFrameKey((k) => k + 1);
  }, [useWebview]);

  /** The page showing now: where the webview went, else the one this tab loaded. */
  const currentPage = useCallback(
    (): string | null => normalizeBrowserUrl((useWebview ? viewRef.current?.getURL() : undefined) || url || address),
    [useWebview, url, address],
  );

  const openOutside = useCallback(() => {
    const page = currentPage();
    // Electron's window-open policy sends an external page to the system browser; a browser opens a tab.
    if (page) window.open(page, '_blank', 'noopener,noreferrer');
  }, [currentPage]);

  // A localhost link from the terminal, for this session.
  useEffect(() => {
    const onNavigate = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId?: string; url?: string }>).detail;
      if (detail?.sessionId === sessionId && detail.url) go(detail.url);
    };
    document.addEventListener(BROWSER_NAVIGATE_EVENT, onNavigate);
    return () => document.removeEventListener(BROWSER_NAVIGATE_EVENT, onNavigate);
  }, [sessionId, go]);

  // The <webview>'s own events: where it went, loading, history, failures.
  const mounted = url !== null;
  useEffect(() => {
    const view = viewRef.current;
    if (!useWebview || !mounted || !view) return undefined;
    const syncHistory = () => {
      try { setHistory({ back: view.canGoBack(), forward: view.canGoForward() }); } catch { /* not attached yet */ }
    };
    const onNavigated = (e: Event) => {
      const ev = e as Event & { url?: string; isMainFrame?: boolean };
      if (ev.isMainFrame === false || !ev.url) return;
      // A hash-router page changes its URL on its own: never overwrite what the person is typing.
      if (document.activeElement !== addressRef.current) setAddress(ev.url);
      saveBrowserUrl(sessionId, ev.url);
      syncHistory();
    };
    const onStart = () => { setLoading(true); setFailure(null); };
    const onStop = () => { setLoading(false); syncHistory(); };
    const onFail = (e: Event) => {
      const ev = e as Event & { errorCode?: number; errorDescription?: string; validatedURL?: string; isMainFrame?: boolean };
      // -3 is an aborted load (a new navigation replaced it), not a failure.
      if (ev.isMainFrame === false || ev.errorCode === -3) return;
      const where = hostOf(ev.validatedURL ?? '');
      setFailure(`${where || 'The page'} didn’t load${ev.errorDescription ? ` (${ev.errorDescription})` : ''}.`);
    };
    view.addEventListener('did-navigate', onNavigated);
    view.addEventListener('did-navigate-in-page', onNavigated);
    view.addEventListener('did-start-loading', onStart);
    view.addEventListener('did-stop-loading', onStop);
    view.addEventListener('did-fail-load', onFail);
    return () => {
      view.removeEventListener('did-navigate', onNavigated);
      view.removeEventListener('did-navigate-in-page', onNavigated);
      view.removeEventListener('did-start-loading', onStart);
      view.removeEventListener('did-stop-loading', onStop);
      view.removeEventListener('did-fail-load', onFail);
    };
  }, [useWebview, mounted, sessionId]);

  return (
    <section className={styles.root} aria-label="Browser">
      <form className={styles.toolbar} onSubmit={submit}>
        {useWebview && (
          <>
            <IconButton size="sm" label="Back" disabled={!history.back} onClick={() => viewRef.current?.goBack()}>‹</IconButton>
            <IconButton size="sm" label="Forward" disabled={!history.forward} onClick={() => viewRef.current?.goForward()}>›</IconButton>
          </>
        )}
        <IconButton size="sm" label="Reload" disabled={!mounted} onClick={reload}>
          <span className={styles.reload} data-loading={loading || undefined}>⟳</span>
        </IconButton>
        <TextInput
          ref={addressRef}
          className={styles.address}
          value={address}
          onChange={(e) => { setAddress(e.target.value); setRefusal(null); }}
          placeholder="Type a URL, e.g. localhost:5173"
          aria-label="Address"
          aria-invalid={refusal ? true : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <IconButton size="sm" label="Open in your browser" disabled={!mounted} onClick={openOutside}>↗</IconButton>
      </form>
      {refusal && <p className={styles.refusal} role="alert">{refusal}</p>}
      <div className={styles.stage}>
        {!mounted && (
          <div className={styles.empty}>
            <p className={styles.emptyText}>Open a page to see it here.</p>
            {recent.length > 0 && (
              <ul className={styles.recent} aria-label="Recent pages">
                {recent.map((r) => (
                  <li key={r} className={styles.recentItem}>
                    <Button size="sm" className={styles.recentButton} title={r} onClick={() => go(r)}>
                      <span className={styles.recentLabel}>{r.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {mounted && useWebview && (
          <webview ref={(el: HTMLElement | null) => { viewRef.current = el as WebviewElement | null; }} className={styles.view} src={url}
            // Electron reads the attribute's presence; a page's popups then reach browserPane.ts, which sends them to the
            // system browser. React drops a boolean on an unknown attribute, so it goes as a string.
            {...({ allowpopups: 'true' } as object)} />
        )}
        {mounted && !useWebview && (
          <iframe
            key={frameKey}
            className={styles.view}
            src={url}
            title="Browser page"
            // No allow-top-navigation: the page can't navigate AASC's window. AASC's own origin is refused in go(),
            // so allow-same-origin never reaches this page's own storage or DOM.
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"
          />
        )}
        {failure && (
          <div className={styles.failure} role="alert">
            <p className={styles.failureText}>{failure}</p>
            <Button size="sm" onClick={openOutside}>Open in your browser ↗</Button>
          </div>
        )}
      </div>
    </section>
  );
}
