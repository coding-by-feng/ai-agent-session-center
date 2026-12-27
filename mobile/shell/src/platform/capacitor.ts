// capacitor.ts — the shell's native side inside the app (AASC-17, AASC-19, AASC-21).
//
// Two plugins are the app's own (android/app/src/main/java/work/aasc/mobile):
//   DeviceVault  Keystore-encrypted values; refuses any page but the bundled shell
//   ShellBridge  the HttpOnly session cookie, the WebView's allowed Mac origins,
//                the QR scanner, the share inbox, the biometric prompt, the widget,
//                whether push is configured, the Bonjour browse for the LAN rescan;
//                refuses any page but the bundled shell too
// Push, haptics and pause/resume are Capacitor's own plugins.
// iOS has neither yet (needs Xcode): every call rejects there, and pairing says
// the phone couldn't store the key.
import { Capacitor, CapacitorHttp, registerPlugin, type HttpOptions } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Haptics, NotificationType } from '@capacitor/haptics';
import { Preferences } from '@capacitor/preferences';
import { PushNotifications } from '@capacitor/push-notifications';
import { makeOpenAudioSocket, makeOpenCallSocket, type CallSocketPlugin } from '../callSocketAdapter.js';
import { pinFor } from '../connectionPlan.js';
import { detectFormFactor, readFormFactorProbe } from '../formFactor.js';
import type { Haptic } from '../haptics.js';
import type { BrowseResult } from '../lanRescan.js';
import type { HttpRequester } from '../http.js';
import type { AuthSession, CallAudio, CallBubble, CallLayer, ComputerViews, NativeCallAudio, PushHost, RawShare, ShellDeps, ShellOs } from '../native.js';
import type { PushPermission } from '../pushRegistration.js';
import type { HttpClient, HttpResponse } from '../pairingClient.js';

interface DeviceVaultPlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

interface ShellBridgePlugin {
  setSessionCookie(options: { origin: string; token: string; maxAgeSeconds: number }): Promise<void>;
  clearSessionCookie(options: { origin: string }): Promise<void>;
  allowOrigins(options: { origins: string[]; pins?: Record<string, string> }): Promise<void>;
  /** A request to a pinned https Mac origin (Nov 28 2026): native HTTP that accepts only that certificate. ms timeouts. */
  request(options: {
    method: string; url: string; headers: Record<string, string>; data?: unknown; bytes?: string; pin: string;
    connectTimeout?: number; readTimeout?: number;
  }): Promise<{ status: number; data: unknown }>;
  scanQr(): Promise<{ value: string | null }>;
  pushConfigured(): Promise<{ configured: boolean }>;
  takeShare(): Promise<{ share?: RawShare }>;
  biometricStatus(): Promise<{ available: boolean }>;
  authenticate(options: { reason: string }): Promise<{ ok: boolean }>;
  bootId(): Promise<{ bootId?: string | null }>;
  writeWidget(options: { json: string }): Promise<void>;
  discoverMacs(options: { timeoutMs: number }): Promise<BrowseResult>;
}

/** The app's own AuthSession plugin (plan 17): AuthSessionPlugin.swift / AuthSessionPlugin.kt. */
interface AuthSessionPlugin {
  start(options: { url: string; callbackScheme?: string; callbackPrefix?: string }): Promise<{ url?: string; cancelled?: boolean }>;
}

/** The floating call (Nov 22 2026): CallLayerPlugin.swift / CallLayerPlugin.kt. */
interface CallLayerPlugin {
  show(options: { url: string } & CallBubble): Promise<{ shown?: boolean }>;
  hide(): Promise<{ url?: string | null }>;
  close(): Promise<{ url?: string | null }>;
  bubble(options: CallBubble): Promise<void>;
  addListener(event: 'expand', listener: (data: { url?: string | null; asked?: string | null }) => void): Promise<{ remove(): Promise<void> }>;
}

/** Background calls (Dec 15 2026): CallAudioPlugin.swift / CallAudioPlugin.kt. */
interface CallAudioPlugin {
  start(): Promise<{ started?: boolean; denied?: boolean }>;
  stop(): Promise<void>;
  /** iOS (Dec 27 2026): start the silent microphone again. */
  retry(): Promise<{ started?: boolean }>;
  addListener(event: 'microphone', listener: (data: { heard?: boolean }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'interruption', listener: (data: { began?: boolean }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'end', listener: () => void): Promise<{ remove(): Promise<void> }>;
}

const DeviceVault = registerPlugin<DeviceVaultPlugin>('DeviceVault');
const ShellBridge = registerPlugin<ShellBridgePlugin>('ShellBridge');
const AuthSessionNative = registerPlugin<AuthSessionPlugin>('AuthSession');
const CallLayerNative = registerPlugin<CallLayerPlugin>('CallLayer');
const CallAudioNative = registerPlugin<CallAudioPlugin>('CallAudio');
/** Dec 20 2026: the call's text WebSocket to the Mac, opened natively (CallSocketPlugin.swift / CallSocketPlugin.kt). */
const CallSocketNative = registerPlugin<CallSocketPlugin>('CallSocket');

/** Dec 16 2026: ComputerViewsPlugin.swift / ComputerViewsPlugin.kt. */
interface ComputerViewsPlugin {
  open(options: { id: string; url: string }): Promise<void>;
  preload(options: { id: string; url: string }): Promise<void>;
  tell?(options: { id: string; computers: string }): Promise<{ told?: boolean }>;
  show(options: { id: string }): Promise<{ shown?: boolean }>;
  hideAll(): Promise<void>;
  drop(options: { id: string }): Promise<void>;
  addListener(event: 'shell', listener: (data: { url?: string | null; from?: string | null }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'front', listener: (data: { id?: string | null }) => void): Promise<{ remove(): Promise<void> }>;
}
const ComputerViewsNative = registerPlugin<ComputerViewsPlugin>('ComputerViews');

/** One kept-loaded WebView per computer (native). */
const views: ComputerViews = {
  open: (id, url) => ComputerViewsNative.open({ id, url }),
  preload: (id, url) => ComputerViewsNative.preload({ id, url }),
  show: async (id) => (await ComputerViewsNative.show({ id })).shown === true,
  hideAll: () => ComputerViewsNative.hideAll(),
  drop: (id) => ComputerViewsNative.drop({ id }),
  // Dec 19 2026: an app build without `tell` rejects the call; the pages then keep the list they loaded with.
  tell: async (id, computers) => (await ComputerViewsNative.tell?.({ id, computers }).catch(() => null))?.told === true,
  onShell: (listener) => void ComputerViewsNative.addListener('shell', (data) => {
    if (typeof data?.url === 'string') listener(data.url, typeof data.from === 'string' && data.from ? data.from : null);
  }),
  onFront: (listener) => void ComputerViewsNative.addListener('front', (data) => { if (typeof data?.id === 'string' && data.id) listener(data.id); }),
};

const urlOf = (res: { url?: string | null } | undefined): string | null => (typeof res?.url === 'string' ? res.url : null);

/** The Mac's page and the bubble over a call (native view + second WebView). */
const callLayer: CallLayer = {
  show: async (url, bubble) => (await CallLayerNative.show({ url, ...bubble })).shown === true,
  hide: async () => urlOf(await CallLayerNative.hide()),
  close: async () => urlOf(await CallLayerNative.close()),
  bubble: (bubble) => void CallLayerNative.bubble(bubble).catch(() => undefined),
  onExpand: (listener) => void CallLayerNative.addListener('expand', (data) => listener(urlOf(data), urlOf({ url: data.asked }))),
};

/** A live call's audio in the background (audio session / microphone foreground service). */
const callAudio: CallAudio = {
  start: async () => (await CallAudioNative.start()).started === true,
  stop: () => void CallAudioNative.stop().catch(() => undefined),
  onInterruption: (listener) => void CallAudioNative.addListener('interruption', (data) => listener(data.began === true)),
  onEnd: (listener) => void CallAudioNative.addListener('end', () => listener()),
};

/** iOS (Dec 27 2026): the app records and plays calls itself (CallAudioEngine.swift). */
const nativeCallAudio: NativeCallAudio = {
  open: async () => {
    const res = await CallAudioNative.start();
    return res.started === true ? 'on' : res.denied === true ? 'denied' : 'failed';
  },
  retry: async () => (await CallAudioNative.retry()).started === true,
  close: () => void CallAudioNative.stop().catch(() => undefined),
  openSocket: makeOpenAudioSocket(CallSocketNative),
  onMicrophone: (listener) => void CallAudioNative.addListener('microphone', (data) => listener(data.heard === true)),
};

/** A page that just loaded has no call: one left from a page iOS threw away must not keep the microphone. */
function freshCallAudio(): NativeCallAudio {
  nativeCallAudio.close();
  return nativeCallAudio;
}

/** Google sign-in's sheet; anything but a URL string is a cancel. */
const authSession: AuthSession = {
  start: async (url, callback) => {
    const res = await AuthSessionNative.start({
      url,
      ...(callback.scheme ? { callbackScheme: callback.scheme } : {}),
      ...(callback.prefix ? { callbackPrefix: callback.prefix } : {}),
    });
    return typeof res?.url === 'string' ? { url: res.url } : { cancelled: true };
  },
};

/** Plan 08 §6: native HTTP, no redirects followed, 15 s timeouts. */
const TIMEOUTS = { connectTimeout: 15_000, readTimeout: 15_000 } as const;

async function send(options: HttpOptions): Promise<HttpResponse> {
  // A Mac's pinned home network (https://<lan>, connectionPlan.ts): CapacitorHttp can't pin a certificate (its
  // session takes the system's trust, which a self-signed one fails), so the app's own native request goes there.
  const pin = pinFor(options.url);
  if (pin) {
    const file = options.dataType === 'file';
    const res = await ShellBridge.request({
      method: options.method ?? 'GET',
      url: options.url,
      headers: options.headers ?? {},
      ...(options.data === undefined ? {} : file ? { bytes: options.data as string } : { data: options.data }),
      pin,
      connectTimeout: options.connectTimeout ?? TIMEOUTS.connectTimeout,
      readTimeout: options.readTimeout ?? TIMEOUTS.readTimeout,
    });
    return { status: res.status, data: res.data };
  }
  const res = await CapacitorHttp.request({ ...TIMEOUTS, ...options, disableRedirects: true });
  return { status: res.status, data: res.data };
}

/** Removes a Capacitor listener handle once it resolves. */
function remover(handle: Promise<{ remove(): Promise<void> }>): () => void {
  return () => {
    void handle.then((h) => h.remove());
  };
}

const HAPTIC: Readonly<Record<Haptic, NotificationType>> = {
  warning: NotificationType.Warning,
  success: NotificationType.Success,
  error: NotificationType.Error,
};

/** Push through @capacitor/push-notifications; ShellBridge says whether Firebase is built in. */
function pushHost(os: ShellOs): PushHost {
  const permission = (p: { receive: string }) => p.receive as PushPermission;
  return {
    configured: async () => (await ShellBridge.pushConfigured()).configured,
    createChannels: async (channels) => {
      for (const c of channels) await PushNotifications.createChannel({ ...c });
    },
    platform: {
      os: os === 'ios' ? 'ios' : 'android',
      checkPermission: async () => permission(await PushNotifications.checkPermissions()),
      requestPermission: async () => permission(await PushNotifications.requestPermissions()),
      register: () => PushNotifications.register(),
      unregister: () => PushNotifications.unregister(),
      onToken: (cb) => remover(PushNotifications.addListener('registration', (t) => cb(t.value))),
      onRegistrationError: (cb) => remover(PushNotifications.addListener('registrationError', () => cb())),
      // iOS reads the aps-environment entitlement natively (not built yet); Android is always production.
      environment: () => 'production',
    },
    onTap: (cb) => remover(PushNotifications.addListener('pushNotificationActionPerformed', (a) => cb(a.notification))),
  };
}

export function capacitorDeps(): ShellDeps {
  const os = Capacitor.getPlatform() as ShellOs;
  const http: HttpClient = {
    // The Mac's public routes take JSON only (415 otherwise), and Android sends no body without the type.
    post: (url, body) => send({ method: 'POST', url, headers: { 'Content-Type': 'application/json' }, data: body }),
  };
  const requester: HttpRequester = {
    request: (req) => send({
      method: req.method,
      url: req.url,
      headers: req.headers ?? {},
      // A raw body goes as `dataType: 'file'`: both native sides decode the base64 and send the bytes (Nov 24 2026).
      ...(req.bytes !== undefined ? { data: req.bytes, dataType: 'file' as const } : req.body === undefined ? {} : { data: req.body }),
      ...(req.timeoutMs === undefined ? {} : { connectTimeout: req.timeoutMs, readTimeout: req.timeoutMs }),
    }),
  };

  return {
    os,
    formFactor: detectFormFactor(os, readFormFactorProbe()),
    vault: {
      get: async (key) => (await DeviceVault.get({ key })).value ?? null,
      set: (key, value) => DeviceVault.set({ key, value }),
      delete: (key) => DeviceVault.remove({ key }),
    },
    store: {
      get: async (key) => (await Preferences.get({ key })).value,
      set: (key, value) => Preferences.set({ key, value }),
    },
    http,
    requester,
    cookies: {
      set: (origin, token, maxAgeSeconds) => ShellBridge.setSessionCookie({ origin, token, maxAgeSeconds }),
      clear: (origin) => ShellBridge.clearSessionCookie({ origin }),
    },
    scanner: {
      // Google's code scanner on Android (no camera permission); VisionKit's live scanner on iOS 16+
      // (asks for the camera once). A phone without it answers SCANNER_UNAVAILABLE and the user pastes.
      available: os === 'android' || os === 'ios',
      scan: async () => (await ShellBridge.scanQr()).value ?? null,
    },
    navigator: {
      allowOrigins: (origins, pins) => ShellBridge.allowOrigins({ origins: [...origins], ...(pins ? { pins: { ...pins } } : {}) }),
      go: (url) => window.location.assign(url),
      search: () => window.location.search,
      launchUrl: async () => (await App.getLaunchUrl())?.url ?? null,
      onLinkOpened: (cb) => {
        const handle = App.addListener('appUrlOpen', (e) => cb(e.url));
        return () => {
          void handle.then((h) => h.remove());
        };
      },
    },
    newId: () => crypto.randomUUID(),
    // Android only so far: the native halves for iOS need Xcode.
    // Push (inert until configured), the biometric lock, lifecycle and haptics have both native halves;
    // the share target and the widget are Android-only until the iOS extensions exist (AASC-21).
    ...(os === 'android' || os === 'ios'
      ? {
          push: pushHost(os),
          biometric: {
            available: async () => (await ShellBridge.biometricStatus()).available,
            authenticate: async (reason: string) => (await ShellBridge.authenticate({ reason })).ok,
            bootId: async () => (await ShellBridge.bootId()).bootId ?? null,
          },
          lifecycle: {
            onPause: (cb: () => void) => remover(App.addListener('pause', cb)),
            onResume: (cb: () => void) => remover(App.addListener('resume', cb)),
          },
          haptics: { notify: (h: Haptic) => Haptics.notification({ type: HAPTIC[h] }) },
          // Bonjour `_aasc._tcp` (NsdManager / NWBrowser); lanRescan.ts checks every address it returns.
          discovery: { browse: (timeoutMs: number) => ShellBridge.discoverMacs({ timeoutMs }) },
          // Plan 17: Sign in with Google (ASWebAuthenticationSession / Custom Tab + App Link).
          authSession,
          // Nov 22 2026: Minimize floats the call over the Mac's page.
          callLayer,
          // Dec 15 2026: a live call keeps going with the app in the background or the phone locked.
          callAudio,
          // Dec 20 2026: the call's audio socket to the Mac (a secure page may not open ws:// itself).
          callSocket: makeOpenCallSocket(CallSocketNative),
          // Dec 16 2026: one loaded page per computer; a chip switches without a reload.
          views,
        }
      : {}),
    ...(os === 'ios' ? { nativeCallAudio: freshCallAudio() } : {}),
    ...(os === 'android'
      ? {
          share: { take: async () => (await ShellBridge.takeShare()).share ?? null },
          widget: { write: (json: string) => ShellBridge.writeWidget({ json }) },
        }
      : {}),
  };
}
