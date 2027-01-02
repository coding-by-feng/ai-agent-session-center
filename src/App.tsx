import { IS_LITE_CLIENT } from '@/lib/liteClient';
import { lazy, Suspense, useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useWebSocket } from '@/hooks/useWebSocket';
import SetupWizard from '@/components/setup/SetupWizard';
import Header from '@/components/layout/Header';
import NavBar from '@/components/layout/NavBar';
import DevicePresenceChip from '@/components/layout/DevicePresenceChip';
import ReconnectingNotice from '@/components/layout/ReconnectingNotice';
import ToastContainer from '@/components/ui/ToastContainer';
import ConfirmStack from '@/components/mcp/ConfirmStack';
import SettingsPanel from '@/components/settings/SettingsPanel';
import NewSessionModal from '@/components/modals/NewSessionModal';
import ShortcutsPanel from '@/components/modals/ShortcutsPanel';
import ShortcutSettingsModal from '@/components/modals/ShortcutSettingsModal';
import GlobalSearchModal from '@/components/modals/GlobalSearchModal';
import SessionSwitchOverlay from '@/components/modals/SessionSwitchOverlay';
import SessionJumpOverlay from '@/components/modals/SessionJumpOverlay';
import DetailPanel from '@/components/session/DetailPanel';
import FloatingTerminalRoot from '@/components/session/FloatingTerminalRoot';
import FileOpenChooser from '@/components/session/FileOpenChooser';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useProceedNotifications } from '@/hooks/useProceedNotifications';
import { useAlertNotifications } from '@/hooks/useAlertNotifications';
import { useAgendaToggle } from '@/hooks/useAgendaToggle';
import { useSessionPanelOpen } from '@/hooks/useSessionPanelOpen';
import { useFirstRunGuideTracking } from '@/hooks/useFirstRunGuideTracking';
import { useUrgentRepeat } from '@/hooks/useUrgentRepeat';
import CardEffects from '@/components/session/CardEffects';
import { useAlertConfigSync } from '@/hooks/useAlertConfigSync';
import { useAuth } from '@/hooks/useAuth';
import { startNotesSync } from '@/stores/skillNotesStore';
import LoginScreen from '@/components/auth/LoginScreen';
import { recentPasswordSignIn, offerState } from '@/lib/passkeyClient';
import { useSettingsInit } from '@/hooks/useSettingsInit';
import { retryOnceUnlessRefused } from '@/lib/requestJson';
import LiveView from '@/routes/LiveView';
import TitleBar from '@/components/layout/TitleBar';
import SavingOverlay from '@/components/ui/SavingOverlay';
import WorkspaceLoadingOverlay from '@/components/ui/WorkspaceLoadingOverlay';
import RestorePickerModal from '@/components/modals/RestorePickerModal';
import DesktopCallHost from '@/components/voice/DesktopCallHost';
import { useSessionStore } from '@/stores/sessionStore';
import { isNativeMobileApp, useIsMobile } from '@/lib/platform';
import { PROJECT_BROWSER_PATH, showsPhoneApp } from '@/lib/phoneAppGate';
import DesktopAutomationGate from '@/components/layout/DesktopAutomation';
import NativeReauth from '@/components/auth/NativeReauth';
import { useSessionDeepLink } from '@/hooks/useSessionDeepLink';
import { useRoomSync } from '@/hooks/useRoomSync';
import { useUiStore } from '@/stores/uiStore';
import { getInterruptedOffer, subscribeInterrupted } from '@/lib/interruptedRestore';
import { IS_LITE } from '@/lib/edition';
import BootMark from '@/components/ui/BootMark';
import appLayout from '@/styles/modules/AppLayout.module.css';
import { hostedParent, hostedBase } from '@/lib/hosted';
import { useQuickCreateStore } from '@/stores/quickCreateStore';
import { useProjectTransferStore } from '@/stores/projectTransferStore';
import { ROOM_MANAGER_MODAL_ID } from '@/lib/quickCreate';
const HostedWorkspace = lazy(() => import('@/components/hosted/HostedWorkspace'));
const HostedPhonePair = lazy(() => import('@/components/hosted/HostedPhonePair'));
const WorkspaceContinuation = lazy(() => import('@/components/hosted/WorkspaceContinuation'));

// Lazy-load non-default routes for code splitting
const HistoryView = lazy(() => import('@/routes/HistoryView'));
// @__PURE__: the Lite build renders none of these, and only then can Rollup drop their chunks.
const PromptsView = /* @__PURE__ */ lazy(() => import('@/routes/PromptsView'));
const QueueView = /* @__PURE__ */ lazy(() => import('@/routes/QueueView'));
const AgendaView = /* @__PURE__ */ lazy(() => import('@/routes/AgendaView'));
const ProjectBrowserView = lazy(() => import('@/routes/ProjectBrowserView'));
const ResourcesView = /* @__PURE__ */ lazy(() => import('@/routes/ResourcesView'));
// Only after a restore that cut sessions off mid-turn (lib/interruptedRestore.ts).
// The ＋ New menu and the Rooms dialog load when first opened (quickCreateStore / the 'manage-rooms' modal).
const QuickCreateMenu = lazy(() => import('@/components/session/QuickCreateMenu'));
const RoomManagerModal = lazy(() => import('@/components/modals/RoomManagerModal'));
const InterruptedSessionsPrompt = lazy(() => import('@/components/modals/InterruptedSessionsPrompt'));
const UpdateReadyBanner = lazy(() => import('@/components/layout/UpdateReadyBanner'));
// The calls focus panel (Dec 24 2026, Full only): lazy, so its chunk loads with the first open.
const CallFocusPanel = /* @__PURE__ */ lazy(() => import('@/components/voice/focus/CallFocusPanel'));
// Another computer asks to send a project here (Nov 27 2026): loaded only while a request waits.
const IncomingTransferPrompt = lazy(() => import('@/components/resources/transfer/IncomingTransferPrompt'));
// The phone app (AASC-38, every phone since AASC-48): its own chunk, never part
// of the desktop's first download (phoneChunkBoundary.test.ts).
const PhoneAppFrame = lazy(() => import('@/components/mobile/app/PhoneAppFrame'));

/** Mounts the ＋ New menu and the Rooms dialog only while one is open, so neither is in the entry chunk. */
function QuickCreateHost() {
  const menuOpen = useQuickCreateStore((s) => s.open);
  const roomsOpen = useUiStore((s) => s.activeModal === ROOM_MANAGER_MODAL_ID);
  if (!menuOpen && !roomsOpen) return null;
  return (
    <Suspense fallback={null}>
      {menuOpen && <QuickCreateMenu />}
      {roomsOpen && <RoomManagerModal />}
    </Suspense>
  );
}

/** The Allow prompt for an incoming project, mounted only while one waits (desktop layout, Full only). */
function IncomingTransferHost() {
  const waiting = useProjectTransferStore((s) => s.requests.length > 0);
  if (IS_LITE || !waiting) return null;
  return (
    <Suspense fallback={null}>
      <IncomingTransferPrompt />
    </Suspense>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // AASC answers on this Mac, or on the home network: no internet is no reason to wait (Jan 2 2027). By default
      // every request here stands still from the moment the Wi-Fi drops, and says so nowhere.
      networkMode: 'always',
      refetchOnReconnect: true, // that mode turns it off
      // One retry, except for a refusal or a missing thing (a RequestError
      // 403/404 from readJson): asking again cannot change those, and the
      // retry only delayed the error by a second.
      retry: retryOnceUnlessRefused,
    },
  },
});

const LiteClientView = lazy(() => import('@/components/session/LiteClientView'));

function AppLayout() {
  useKeyboardShortcuts();
  // Desktop app only: a system notification when a session waits for "proceed" (no-op without the bridge).
  useProceedNotifications();
  // Desktop app only: a loud session's finish / approval / question as a system notification (Nov 23 2026).
  useAlertNotifications();
  // The alert level table (Nov 25 2026), and the reminders of a repeating level (Urgent) until a moment is handled.
  useAlertConfigSync();
  useUrgentRepeat();
  // AGENDA's key and its NavBar count, from the start rather than from the tab's first visit (Dec 2026).
  useAgendaToggle();
  // The LIVE board's Getting started guide ticks a step when the user does it, panel open or not (Dec 2026).
  useFirstRunGuideTracking();

  // A popped-out session's "back to main" button focuses this window and sends
  // this signal — deselect back to the session list, mirroring FloatingTerminalRoot's
  // onPopoutClosed listener just below it in spirit (an Electron main-process
  // event driving this window's own store). Undefined in browser mode, same as
  // every other window.electronAPI call in this file.
  useEffect(() => {
    return window.electronAPI?.onReturnToList?.(() => {
      useSessionStore.getState().deselectSession();
    });
  }, []);

  // While a session detail panel is open and in view, hide both the dashboard
  // Header and the NavBar so the panel + scene reclaim the full vertical space.
  // They return the instant the panel closes (its session closes or goes) or is
  // minimized to a corner badge (detailPanelMinimized → true). The panel renders
  // *inside* <main> and carries its own close/minimize controls, so hiding the
  // NavBar's route tabs doesn't trap the user.
  const sessionPanelOpen = useSessionPanelOpen();
  // The calls focus panel fills the main area (Full only): the routed page (and LIVE's 3D scene) unmounts, the detail
  // panel stays mounted underneath, inert, so closing the panel finds its terminals as they were.
  const callFocus = useUiStore((s) => s.callFocusOpen) && !IS_LITE;
  const hideTopBars = callFocus || sessionPanelOpen;

  return (
    <div className={appLayout.appRoot}>
      {/* Header + NavBar are hidden when a detail panel is in view. On macOS
          Electron the spacer takes over the Header's job of clearing the fixed
          28px TitleBar (it collapses to zero height elsewhere). */}
      {hideTopBars ? (
        <>
          <div className={appLayout.titleBarSpacer} />
          {/* The devices chip went with the Header. Its panel still opens from the keyboard (the switchDevice
              key, pressed from a terminal): a chip-less copy that draws and reads nothing until then. Already
              in this chunk through Header, so it adds no import. */}
          <DevicePresenceChip chipless />
        </>
      ) : (
          <>
            <Header />
            <NavBar />
          </>
      )}
      <main style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        <Suspense fallback={<div style={{ padding: '2rem', color: '#8888aa', textAlign: 'center' }}>Loading...</div>}>
          {callFocus ? null : <Outlet />}
        </Suspense>
        <div className={appLayout.mainLayer} inert={callFocus} aria-hidden={callFocus || undefined}>
          <DetailPanel />
        </div>
        {callFocus && (
          <Suspense fallback={null}>
            <CallFocusPanel />
          </Suspense>
        )}
      </main>
      <ToastContainer />
      <ReconnectingNotice />
      <ConfirmStack />
      <SettingsPanel />
      <NewSessionModal />
      <QuickCreateHost />
      <ShortcutsPanel />
      <ShortcutSettingsModal />
      {!IS_LITE && <GlobalSearchModal />}
      {!IS_LITE && <CardEffects />}
      <SessionSwitchOverlay />
      <SessionJumpOverlay />
      <FloatingTerminalRoot />
      <FileOpenChooser />
      <IncomingTransferHost />
      <DesktopCallHost />
      {window.electronAPI?.updates && (
        <Suspense fallback={null}>
          <UpdateReadyBanner />
        </Suspense>
      )}
    </div>
  );
}

function Dashboard({ token }: { token: string | null }) {
  // Skill-notes sync follows the Mac's cloud connection; the phone app can't reach it.
  useEffect(() => (isNativeMobileApp() ? undefined : startNotesSync()), []);
  // A phone-sized screen gets the phone app instead of the layout below;
  // everything above keeps running when a resize or a turn swaps them (no
  // reconnect, no lost pairing).
  const mobile = useIsMobile();
  const phoneApp = !IS_LITE_CLIENT && showsPhoneApp(mobile, window.location.pathname);
  useSettingsInit();
  useWebSocket(token);
  // The phone app opens a `?session=` link onto its own screens.
  useSessionDeepLink(!phoneApp);
  useRoomSync();

  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState(0);
  const interruptedOffer = useSyncExternalStore(subscribeInterrupted, getInterruptedOffer);
  const creepRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Listen for Electron's before-close signal to flush workspace save
  const handleBeforeClose = useCallback(async () => {
    setSaving(true);
    setSaveProgress(8);

    // Slow "creep" toward 90% so the bar always reads as in-progress while the
    // save runs. The real completion below snaps it to 100%.
    if (creepRef.current) clearInterval(creepRef.current);
    creepRef.current = setInterval(() => {
      setSaveProgress((p) => (p < 90 ? p + Math.max(1, (90 - p) * 0.12) : p));
    }, 120);

    try {
      const { flushSave } = await import('@/lib/workspaceSnapshot');
      const { useSessionStore } = await import('@/stores/sessionStore');
      const { useRoomStore } = await import('@/stores/roomStore');
      await flushSave(
        () => useSessionStore.getState().sessions,
        () => useRoomStore.getState().rooms,
      );
    } finally {
      if (creepRef.current) {
        clearInterval(creepRef.current);
        creepRef.current = null;
      }
      setSaveProgress(100);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (creepRef.current) clearInterval(creepRef.current);
    };
  }, []);

  useEffect(() => {
    if (!window.electronAPI?.onBeforeClose) return;
    return window.electronAPI.onBeforeClose(handleBeforeClose);
  }, [handleBeforeClose]);

  return (
    <>
      <DesktopAutomationGate />
      {(hostedParent() || document.querySelector('meta[name="aasc-remote-client"]')) && <Suspense fallback={null}><WorkspaceContinuation /></Suspense>}
      {saving && (
        <SavingOverlay
          progress={saveProgress}
          label="Quitting"
          detail={saveProgress >= 100 ? 'Saved — closing…' : 'Saving workspace & config…'}
        />
      )}
      <RestorePickerModal />
      {interruptedOffer && (
        <Suspense fallback={null}>
          <InterruptedSessionsPrompt />
        </Suspense>
      )}
      <WorkspaceLoadingOverlay />
      {IS_LITE_CLIENT ? (
        <BrowserRouter>
          <Suspense fallback={<BootMark label="Loading…" />}>
            <LiteClientView />
          </Suspense>
          <ToastContainer />
          <NewSessionModal />
          <SessionSwitchOverlay />
          <FileOpenChooser />
        </BrowserRouter>
      ) : phoneApp ? (
        <Suspense fallback={<BootMark label="Loading…" />}>
          <PhoneAppFrame />
        </Suspense>
      ) : (
        <BrowserRouter basename={hostedBase() || undefined}>
          <Routes>
            {/* Standalone route — no AppLayout chrome */}
            <Route path={PROJECT_BROWSER_PATH} element={
              <Suspense fallback={<div className={appLayout.bootFallback}>Loading...</div>}>
                <ProjectBrowserView />
              </Suspense>
            } />
            <Route element={<AppLayout />}>
              <Route path="/" element={<LiveView />} />
              <Route path="/history" element={<HistoryView />} />
              {/* Lite: LIVE and HISTORY only; any other address lands on LIVE below. */}
              {!IS_LITE && (
                <>
                  <Route path="/agenda" element={<AgendaView />} />
                  <Route path="/prompts" element={<PromptsView />} />
                  <Route path="/queue" element={<QueueView />} />
                  <Route path="/resources" element={<ResourcesView />} />
                </>
              )}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      )}
    </>
  );
}

// "Use Touch ID next time?" (Dec 18 2026): loaded only right after a password sign-in in this tab.
const PasskeyOffer = lazy(() => import('@/components/auth/PasskeyOffer'));

function PasskeyOfferMount() {
  // Read when the dashboard mounts; the mark stays until the offer is answered (a layout switch remounts this).
  const [show] = useState(() => !hostedParent() && recentPasswordSignIn() && offerState() === null);
  return show ? <Suspense fallback={null}><PasskeyOffer /></Suspense> : null;
}

function AuthGate() {
  // Wire the real auth flow. The previous stub always rendered the Dashboard
  // with token=null, so on a password-protected server the WS handshake was
  // closed with 4001, the client gave up reconnecting, and the app bricked with
  // no login UI and no workspace restore. useAuth probes /api/auth/status,
  // listens for the `ws-auth-failed` event wsClient fires on 4001, and flips
  // `needsLogin` so a fresh login can re-establish the session. When no password
  // is configured (the default), `needsLogin` stays false and this behaves
  // exactly like before (Dashboard with a null/absent token).
  const { token, loading, needsLogin, hosted, lockedFor, passkeys, login, passkeyLogin } = useAuth();

  if (loading) {
    return <BootMark label="Connecting…" />;
  }

  if (needsLogin) {
    if (hostedParent()) return <Suspense fallback={null}><HostedWorkspace needsLogin /></Suspense>;
    // The phone app never shows the password form: its shell re-exchanges the
    // device token for a session and comes back (AASC-17).
    if (isNativeMobileApp()) return <NativeReauth />;
    if (hosted) return <main style={{padding:32,textAlign:'center'}}>
      <h1>XClaude</h1>
      <p>Reopen this VPS from XClaude Desktop or your account.</p>
      <a href="https://xclaude.dev/account" target="_blank" rel="noopener noreferrer">Open my workspaces</a>
    </main>;
    return <LoginScreen onLogin={login} lockedFor={lockedFor} passkeys={passkeys} onPasskey={passkeyLogin} />;
  }

  return <><Dashboard token={token} />{!IS_LITE_CLIENT && <PasskeyOfferMount />}{hostedParent() && <Suspense fallback={null}><HostedWorkspace needsLogin={false} /></Suspense>}</>;
}

export default function App() {
  const [isSetup, setIsSetup] = useState<boolean | null>(null);

  useEffect(() => {
    if (!window.electronAPI) {
      // Web mode: skip setup gate entirely
      setIsSetup(true);
      return;
    }
    window.electronAPI.isSetup().then(setIsSetup);
  }, []);

  if (isSetup === null) {
    return (
      <>
        <TitleBar />
        <BootMark label="Loading…" />
      </>
    );
  }

  if (hostedParent() && window.location.pathname === '/hosted/pair') {
    return <Suspense fallback={<div>Connecting phone browser…</div>}><HostedPhonePair /></Suspense>;
  }

  if (isSetup === false) {
    return (
      <>
        <TitleBar />
        <SetupWizard />
      </>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <TitleBar />
      <AuthGate />
    </QueryClientProvider>
  );
}
