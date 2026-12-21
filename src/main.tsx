import { StrictMode, lazy, Suspense } from 'react';
import { isNativeMobileApp, nativeAppViewport } from '@/lib/platform';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import App from '@/App';
import { useQueueStore } from '@/stores/queueStore';
import { useQueueHistoryStore } from '@/stores/queueHistoryStore';
import { usePromptSnippetStore } from '@/stores/promptSnippetStore';
import { languageReady } from '@/stores/languageStore';
import { installClientIdentityHeaders } from '@/lib/presenceClient';
import { resolveWindowRole } from '@/lib/windowRole';
import { APP_DISPLAY_NAME, IS_LITE } from '@/lib/edition';
import { installBrowserChunkReloadGuard } from '@/lib/chunkReload';
import AppErrorBoundary from '@/components/AppErrorBoundary';
import '@/styles/global.css';
import '@/styles/themes/cyberpunk.css';
import '@/styles/themes/dracula.css';
import '@/styles/themes/solarized.css';
import '@/styles/themes/nord.css';
import '@/styles/themes/monokai.css';
import '@/styles/themes/light.css';
import '@/styles/themes/warm.css';
import '@/styles/themes/blonde.css';
import '@/styles/themes/windows-xp.css';
import '@/styles/themes/blueprint.css';
import '@/styles/themes/aurora-glass.css';
import '@/styles/themes/cassette.css';
import '@/styles/themes/classic-mono.css';
import '@/styles/themes/light-overrides.css';

// Identify this device on every same-origin request. Must run BEFORE any
// module issues a fetch: the server decides who may run the (destructive)
// workspace restore and who holds each session's write baton from these
// headers, and an unstamped request reads as an anonymous device.
installClientIdentityHeaders();

// A page open for hours still runs its old index.js; after the Mac's AASC is updated its lazy
// chunks are gone. Reload once to pick up the new names (lib/chunkReload.ts); AppErrorBoundary
// below catches what a reload can't fix, so the page is never left empty and white.
installBrowserChunkReloadGuard();

if (IS_LITE) document.title = APP_DISPLAY_NAME;

// Block Cmd+R / Ctrl+R / F5 to prevent accidental page reload
// (losing all terminal sessions and in-memory state)
window.addEventListener('keydown', (e) => {
  if (
    (e.key === 'r' && (e.metaKey || e.ctrlKey)) ||
    e.key === 'F5'
  ) {
    e.preventDefault();
  }
});

const root = document.getElementById('root');

// The phone app runs edge to edge and never zooms into a focused field
// (nativeAppViewport); base.css pads the UI back inside the safe area under
// body.native-app. Browsers keep their viewport untouched.
if (isNativeMobileApp()) {
  document.body.classList.add('native-app');
  const viewport = document.querySelector('meta[name="viewport"]');
  const content = viewport?.getAttribute('content') ?? '';
  const next = nativeAppViewport(content);
  if (viewport && next !== content) viewport.setAttribute('content', next);
}
if (!root) throw new Error('Root element not found');

// Hydrate persisted queue items from IndexedDB BEFORE rendering <App> — or any
// pop-out window that shows or acts on a queue (the whole-session and the
// queue-only ones), which is why this is a function.
// <App> mounts the WebSocket; a `session_update` carrying `replacesId`
// (a `claude --resume` re-key) calls queueStore.migrateSession() synchronously.
// If the queue map isn't hydrated yet, migrateSession sees an empty queue and
// no-ops, leaving the loop orphaned in IndexedDB under the OLD sessionId
// (invisible under the new session). Awaiting load first makes the ordering
// deterministic: load → render → WS connect → session_update. loadFromDb()
// swallows its own errors, so a failure still falls through to render.
function hydrateQueueStores(): Promise<unknown> {
  return Promise.all([
    useQueueStore.getState().loadFromDb(),
    useQueueHistoryStore.getState().loadFromDb(),
    // Snippets have no re-key ordering requirement (they're global, not keyed
    // by sessionId), but hydrating here keeps every Dexie read on one await so
    // the picker never opens against an empty library on a cold start.
    usePromptSnippetStore.getState().loadFromDb(),
  ]);
}

async function bootstrap(): Promise<void> {
  // The saved language's chunk loads alongside the queues, so the first paint is already in it
  // (languageReady never rejects: a chunk that fails leaves English).
  await Promise.all([hydrateQueueStores(), languageReady()]);
  // Reconcile with the SERVER's shared queue after the local IndexedDB load,
  // never before: syncFromServer seeds any session the server hasn't heard of
  // from local state, so it has to see the hydrated local queues to know what
  // to seed. Deliberately NOT awaited — a slow or unreachable server must not
  // hold up first paint, and the local copy renders correctly on its own until
  // the sync lands.
  void useQueueStore.getState().syncFromServer();
  createRoot(root!).render(
    <StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </StrictMode>,
  );
}

// The render targets below are mutually exclusive — a window is either the
// dashboard, a popped-out terminal, a popped-out project browser, a popped-out
// whole session, a popped-out queue, or a notice that it asked for a kind this
// build has no view for (never the dashboard: see UnknownPopoutNotice). The
// popout views are imported lazily, inside their own
// branch, so the DASHBOARD never loads them: PopoutProjectView (and, through
// DetailPanel, PopoutSessionView) reaches ProjectTab, which drags in xlsx,
// react-arborist, highlight.js, DOMPurify and the react-markdown stack. That
// static import was the single biggest reason the entry chunk sat at 2.5 MB.
const popoutParams = new URLSearchParams(window.location.search);
const windowRole = resolveWindowRole(window.location.search);
const popoutKind = windowRole.role === 'dashboard' ? null : windowRole.kind;
if (popoutKind === 'terminal') {
  // This window is a popped-out terminal (main / commands / fork) — render just
  // that terminal, not the whole dashboard.
  const PopoutTerminalView = lazy(() => import('@/components/session/PopoutTerminalView'));
  createRoot(root).render(
    <StrictMode>
      <AppErrorBoundary>
        <BrowserRouter>
          <Suspense fallback={null}>
            <PopoutTerminalView
              terminalId={popoutParams.get('terminalId') || ''}
              originSessionId={popoutParams.get('originSessionId') || undefined}
              label={popoutParams.get('label') || undefined}
            />
          </Suspense>
        </BrowserRouter>
      </AppErrorBoundary>
    </StrictMode>,
  );
} else if (popoutKind === 'project') {
  // Popped-out PROJECT tab — render just the file browser, not the whole app.
  const PopoutProjectView = lazy(() => import('@/components/session/PopoutProjectView'));
  createRoot(root).render(
    <StrictMode>
      <AppErrorBoundary>
        <BrowserRouter>
          <Suspense fallback={null}>
            <PopoutProjectView />
          </Suspense>
        </BrowserRouter>
      </AppErrorBoundary>
    </StrictMode>,
  );
} else if (popoutKind === 'session') {
  // Popped-out whole SESSION — render DetailPanel standalone (every tab), not
  // the whole dashboard. Queue automation for THIS session still needs the
  // hydrated queue stores (the same reason `bootstrap()` awaits them below), so
  // this branch awaits the same load before rendering rather than skipping it.
  void (async () => {
    await hydrateQueueStores();
    const PopoutSessionView = lazy(() => import('@/components/session/PopoutSessionView'));
    createRoot(root!).render(
      <StrictMode>
        <AppErrorBoundary>
          <BrowserRouter>
            <Suspense fallback={null}>
              <PopoutSessionView />
            </Suspense>
          </BrowserRouter>
        </AppErrorBoundary>
      </StrictMode>,
    );
  })();
} else if (popoutKind === 'queue') {
  // Popped-out QUEUE panel — render one session's queue, not the whole dashboard.
  // Hydrate first, exactly like the session branch. Unlike it, also reconcile with
  // the SERVER's shared queue the way `bootstrap()` does: this window opens
  // while the main one is live, so the IndexedDB copy can be a few edits behind.
  // Not awaited, for the same reason as in bootstrap() — the local copy renders
  // correctly until the sync lands. PULL ONLY: `seed: false`. Seeding pushes any
  // session the server has no record of from this window's copy, and a record the
  // server lacks while the app is running was deleted on purpose
  // (`DELETE /db/sessions/:id`) — this window's older IndexedDB copy would bring it
  // back as a zombie queue on every boot. The main window did the seeding at its own boot.
  void (async () => {
    await hydrateQueueStores();
    void useQueueStore.getState().syncFromServer({ seed: false });
    const PopoutQueueView = lazy(() => import('@/components/session/PopoutQueueView'));
    createRoot(root!).render(
      <StrictMode>
        <AppErrorBoundary>
          <BrowserRouter>
            <Suspense fallback={null}>
              <PopoutQueueView />
            </Suspense>
          </BrowserRouter>
        </AppErrorBoundary>
      </StrictMode>,
    );
  })();
} else if (windowRole.role === 'unknown-popout') {
  // A pop-out kind this build has no view for — a window opened by another version
  // of the app. Say so. Falling through to bootstrap() would start a SECOND
  // dashboard, with its own queue scheduler, sending every queued prompt twice.
  const UnknownPopoutNotice = lazy(() => import('@/components/session/UnknownPopoutNotice'));
  createRoot(root).render(
    <StrictMode>
      <AppErrorBoundary>
        <Suspense fallback={null}>
          <UnknownPopoutNotice kind={windowRole.kind} />
        </Suspense>
      </AppErrorBoundary>
    </StrictMode>,
  );
} else {
  void bootstrap();
}
