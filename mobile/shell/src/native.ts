// native.ts — what the shell screens need from the phone (AASC-17).
//
// The screens and flows only ever call these interfaces. On the phone they are
// Capacitor plugins (platform/capacitor.ts, the app's own DeviceVault and
// ShellBridge plugins); in a development build in a browser, in-memory fakes
// (platform/dev.ts); in tests, fakes too. A production build opened in a plain
// browser gets none of them and says it needs the app.
import type { FormFactor } from './formFactor.js';
import type { Haptic } from './haptics.js';
import type { HttpRequester } from './http.js';
import type { BrowseResult } from './lanRescan.js';
import type { HttpClient } from './pairingClient.js';
import type { AndroidChannel } from './pushChannels.js';
import type { NotificationLike } from './pushPayload.js';
import type { KeyValueStore, PushPlatform } from './pushRegistration.js';
import type { IncomingImage } from './shareToQueue.js';

/**
 * Keychain / Keystore. The ONLY place a device token or a backend token is
 * kept. The native side refuses every caller but the bundled shell's own page,
 * so the Mac UI loaded later can't read it through the bridge.
 */
export interface DeviceVault {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** The WebView's cookie for a Mac: set natively, HttpOnly, never readable by page script. */
export interface SessionCookies {
  set(origin: string, token: string, maxAgeSeconds: number): Promise<void>;
  clear(origin: string): Promise<void>;
}

export interface QrScanner {
  /** False in a browser build: the screen says scanning needs the app. */
  readonly available: boolean;
  /** The scanned text, or null when the user backed out. */
  scan(): Promise<string | null>;
}

export interface ShellNavigator {
  /**
   * Tell the native layer which origins the WebView may load (the paired paths) and, for each https one, the only
   * certificate it may accept there (its SHA-256 pin, Nov 28 2026).
   */
  allowOrigins(origins: readonly string[], pins?: Readonly<Record<string, string>>): Promise<void>;
  /** Leave the shell for a Mac's page. */
  go(url: string): void;
  /** The shell page's own query (`?reauth=1&back=…` when the Mac UI sent the WebView back). */
  search(): string;
  /** The verified link (https://aasc.work/pair#…) that started the app, if any. */
  launchUrl(): Promise<string | null>;
  /** Verified links that arrive while the app runs. Returns the remover. */
  onLinkOpened(cb: (url: string) => void): () => void;
}

/** Push (AASC-19). Inert until the app is built with its Firebase config (`configured()`). */
export interface PushHost {
  /** Is the Firebase config built into this app? Without it nothing registers. */
  configured(): Promise<boolean>;
  /** PushNotifications.createChannel for each channel (Android; works without Firebase). */
  createChannels(channels: readonly AndroidChannel[]): Promise<void>;
  platform: PushPlatform;
  /** pushNotificationActionPerformed: a tap on a notification (a cold-start tap is held until this listens). */
  onTap(cb: (notification: NotificationLike) => void): () => void;
}

/** An item shared from another app (AASC-21 M5), as the native inbox hands it over once. */
export interface RawShare {
  text?: string;
  images?: IncomingImage[];
  /** Refused natively before reading it all: too-many, text-too-long, too-large, unsupported, unreadable. */
  problem?: string;
}

export interface ShareSource {
  take(): Promise<RawShare | null>;
}

/** BiometricPrompt / LAContext (AASC-21 M4); the policy is biometricLock.ts. */
export interface BiometricGate {
  available(): Promise<boolean>;
  /** True only when the user passed; cancelling or failing is false. */
  authenticate(reason: string): Promise<boolean>;
  /** Changes on every reboot; null when the phone can't tell (then the lock fails closed). */
  bootId(): Promise<string | null>;
}

/** @capacitor/app 'pause' / 'resume' (not appStateChange: the biometric prompt bounces it). */
export interface AppLifecycle {
  onPause(cb: () => void): () => void;
  onResume(cb: () => void): () => void;
}

/** The home-screen widget's model (widgetModel.ts serializeWidgetModel). */
export interface WidgetStore {
  write(json: string): Promise<void>;
}

/** Bonjour on the Wi-Fi the phone is on, for the LAN rescan (lanRescan.ts). */
export interface LanDiscovery {
  /**
   * The IPv4 address and port of each `_aasc._tcp` service found within
   * `timeoutMs` (none when not allowed), and the phone's own IPv4 addresses.
   */
  browse(timeoutMs: number): Promise<BrowseResult>;
}

/** @capacitor/haptics Haptics.notification (AASC-21 M8). */
export interface HapticsPlatform {
  notify(haptic: Haptic): Promise<void>;
}

/** What the system's web sign-in sheet came back with (plan 17). */
export type AuthSessionResult = { url: string } | { cancelled: true };

/**
 * The system's web sign-in sheet (plan 17): ASWebAuthenticationSession on iOS (callback scheme
 * `work.aasc.mobile`, not registered in Info.plist), a Custom Tab plus the verified App Link
 * `https://aasc.work/auth/google` on Android. Resolves with the URL it was sent back to, or cancelled.
 */
export interface AuthSession {
  start(url: string, callback: { scheme?: string; prefix?: string }): Promise<AuthSessionResult>;
}

export type ShellOs = 'ios' | 'android' | 'web';

/** What the floating call bubble shows (Nov 22 2026). */
export interface CallBubble {
  /** The call's clock ("3:12"), or "Paused". */
  label: string;
  state: 'live' | 'paused' | 'muted';
  /** The Voice central, or a session it handed work to, needs the person. */
  alert: boolean;
}

/**
 * The floating call (Nov 22 2026). The call runs in the shell's page, so leaving it for the Mac's page would end it:
 * instead the app lays a second view with the Mac's page over the shell, plus a draggable bubble that brings the call
 * back. That page can't reach any of the app's plugins. Absent in the browser build: Minimize then keeps the compact bar.
 */
export interface CallLayer {
  /** Shows the Mac's page (`url`, a paired Mac's http origin) over the call, with the bubble. A page still loaded
   * from an earlier Minimize on the same origin is shown as it was. False when it couldn't. */
  show(url: string, bubble: CallBubble): Promise<boolean>;
  /** Hides the page and the bubble, keeping the page loaded; the page's URL, or null. */
  hide(): Promise<string | null>;
  /** Drops the page and the bubble; the page's last URL, or null. */
  close(): Promise<string | null>;
  bubble(bubble: CallBubble): void;
  /** The bubble was tapped, Back was pressed on the first page, or the page tried to open the app's own page: the
   * layer has already hidden itself. `url` is where the page was; `asked` (Dec 24 2026) is the app's own page it tried
   * to open, such as a second call (`?call=1&session=…`), or null. */
  onExpand(listener: (url: string | null, asked: string | null) => void): void;
}

/**
 * Background calls (Dec 15 2026): what keeps a live call going while the app is in the background or the phone is
 * locked. iOS: the `audio` background mode plus an active play-and-record audio session; Android: a microphone
 * foreground service with its ongoing-call notification. Started once the mic is open (Android only lets a microphone
 * service start while the app is in front, after the mic was granted); stopped when the call ends.
 */
export interface CallAudio {
  /** Keep the call's audio going in the background. False when the system refused. */
  start(): Promise<boolean>;
  stop(): void;
  /** The system took the audio for something else (a phone call, an alarm): `true` when it began, `false` when it ended. */
  onInterruption(listener: (began: boolean) => void): void;
  /** The ongoing-call notification's End (Android). */
  onEnd(listener: () => void): void;
}

/**
 * A text WebSocket opened by the app itself (Dec 20 2026, Gemini voice calls): the call page is a secure origin
 * (capacitor://localhost, https://localhost), so the WebView refuses a plain ws:// socket to a Mac on the home network
 * as mixed content. Native sockets have no such rule (CallSocketPlugin.swift / .kt). Frames are text only: the call's
 * audio travels base64 in JSON (server/voice/callAudioRelay.ts). `pin` is the Mac's certificate pin for a wss://
 * home-network origin (connectionPlan.ts pinFor), the same rule as the app's native HTTP.
 */
export interface CallSocket {
  send(text: string): void;
  close(): void;
  onOpen(listener: () => void): void;
  onMessage(listener: (text: string) => void): void;
  /** Told once, when the socket closes or fails for any reason (a failed open too). */
  onClose(listener: (code: number) => void): void;
}

export type OpenCallSocket = (url: string, pin: string | null) => CallSocket;

/** A call socket whose sound the app handles itself: audio frames never reach the page. */
export interface NativeAudioSocket extends CallSocket {
  /** Which way sound may go: the microphone to the Mac, AASC's voice to the speaker. Off until told. */
  setAudio(on: { mic: boolean; voice: boolean }): void;
}

/**
 * The phone's own microphone and speaker for calls (iOS, Dec 27 2026: CallAudioEngine.swift). iOS mutes a web page's
 * microphone when the app leaves the screen; the app's own goes on, in another app and with the phone locked.
 */
export interface NativeCallAudio {
  /** Asks for the microphone if needed and turns it on. */
  open(): Promise<'on' | 'denied' | 'failed'>;
  /** Starts the microphone again after it went silent. False when it can't. */
  retry(): Promise<boolean>;
  /** Lets the microphone go and closes any call socket still open. */
  close(): void;
  openSocket(url: string, pin: string | null): NativeAudioSocket;
  /** `false` when the microphone gives no sound while it should, `true` once it does again. */
  onMicrophone(listener: (heard: boolean) => void): void;
}

export interface ShellDeps {
  os: ShellOs;
  /** Phone or tablet (formFactor.ts): what the screens call this device. Absent: a phone. */
  formFactor?: FormFactor;
  vault: DeviceVault;
  /** Preferences: the saved Macs (names, addresses), nothing secret. */
  store: KeyValueStore;
  /** Native HTTP for the pairing calls (JSON POST, no redirects). */
  http: HttpClient;
  /** Native HTTP for everything else (probe, push target removal). */
  requester: HttpRequester;
  cookies: SessionCookies;
  scanner: QrScanner;
  navigator: ShellNavigator;
  newId(): string;
  /** Optional native extras: absent in the browser build and where not built yet (iOS). */
  push?: PushHost;
  share?: ShareSource;
  biometric?: BiometricGate;
  lifecycle?: AppLifecycle;
  widget?: WidgetStore;
  haptics?: HapticsPlatform;
  /** Absent in the browser build: the LAN rescan then only sweeps the saved address's network. */
  discovery?: LanDiscovery;
  /** Absent in the browser build: no "Sign in with Google" there (plan 17). */
  authSession?: AuthSession;
  /** Absent in the browser build: Minimize keeps the call's compact bar (Nov 22 2026). */
  callLayer?: CallLayer;
  /** Absent in the browser build: a call there lasts as long as the tab is in front (Dec 15 2026). */
  callAudio?: CallAudio;
  /** Absent in the browser build: the call's audio socket is the page's own WebSocket there (Dec 20 2026). */
  callSocket?: OpenCallSocket;
  /** iOS only (Dec 27 2026): the app records and plays calls itself. Absent: the page does (voiceAudio.ts). */
  nativeCallAudio?: NativeCallAudio;
  /** Absent in the browser build: switching computers reloads the page there (Dec 16 2026). */
  views?: ComputerViews;
}

/**
 * Dec 16 2026: one native WebView per paired computer, kept loaded (ComputerViewsPlugin.swift / .kt), so a chip on
 * the page's devices switcher brings another computer to the front without a reload. Each view is its own origin and
 * its own sign-in: a page never sees another computer's. A chip for a loaded view is answered natively; anything else
 * a page sends to the app's own page (a reauth, Call AASC, a chip for a computer not loaded) hides every view and
 * comes here as `onShell`.
 */
export interface ComputerViews {
  /** Load `url` in computer `id`'s view (made when needed) and bring it to the front. */
  open(id: string, url: string): Promise<void>;
  /** Load `url` in `id`'s view without showing it; a view already loaded is left as it is. */
  preload(id: string, url: string): Promise<void>;
  /** Bring `id`'s loaded view to the front; false when it has none. */
  show(id: string): Promise<boolean>;
  /** Hide every view: the app's own page shows. */
  hideAll(): Promise<void>;
  /** Forget `id`'s view (the computer was unpaired). */
  drop(id: string): Promise<void>;
  /**
   * Dec 19 2026: hand `id`'s loaded page the phone's computers again (the URL fragment's JSON, needs-you counts
   * included) as an `aasc-computers` event. False when it has no page or the app build can't.
   */
  tell?(id: string, computers: string): Promise<boolean>;
  /**
   * A view's page asked for the app's own page; the views are already hidden. `from` is the computer whose page asked
   * (Dec 19 2026; null from an older app build).
   */
  onShell(listener: (url: string, from: string | null) => void): void;
  /** Dec 19 2026: a view came to the front, the shell's doing or not (a chip answered natively). */
  onFront(listener: (id: string) => void): void;
}
