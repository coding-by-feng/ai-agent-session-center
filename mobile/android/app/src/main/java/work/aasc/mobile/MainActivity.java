package work.aasc.mobile;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** When the app last went to the background (biometric lock, AASC-21). */
    private long pausedAt = 0;

    /** A notification tap just sent the WebView back to the shell, which checks the lock itself. */
    private boolean returningForTap = false;

    /** The hold-to-talk mic in Chat and the terminal's compose box (DictationBridge.kt, Nov 16 2026). */
    private DictationBridge dictation;

    /** Full control's fingerprint, face or screen-lock question (FullControlBridge.kt, Dec 24 2026). */
    private FullControlBridge fullControl;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugins (AASC-17): all serve the bundled shell page only.
        registerPlugin(DeviceVaultPlugin.class);
        registerPlugin(ShellBridgePlugin.class);
        // Google sign-in for the phone (plan 17): a Custom Tab answered by the /auth/google App Link.
        registerPlugin(AuthSessionPlugin.class);
        // The floating call (Nov 22 2026): the Mac's page and a bubble over a live call.
        registerPlugin(CallLayerPlugin.class);
        // Background calls (Dec 15 2026): a microphone foreground service while a call is live.
        registerPlugin(CallAudioPlugin.class);
        // The call's audio socket to the Mac (Dec 20 2026): a secure page may not open ws:// itself.
        registerPlugin(CallSocketPlugin.class);
        // One kept-loaded page per computer (Dec 16 2026): a chip switches computers without a reload.
        registerPlugin(ComputerViewsPlugin.class);
        // A cold start from the share sheet: the shell takes the item when it starts (AASC-21).
        ShareInbox.INSTANCE.accept(getIntent(), getPackageName());
        super.onCreate(savedInstanceState);
        // The app switcher never shows a terminal (AASC-22, RELEASE row 7). Android 13+ has a switch
        // for exactly that (screenshots still work); older versions are covered in onPause.
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        // A paired Mac's https origin has a self-signed certificate (Nov 28 2026): Capacitor's own WebViewClient,
        // plus one rule, a certificate error passes only for a pinned origin whose certificate matches (PinStore.kt).
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().setWebViewClient(new PinnedBridgeWebViewClient(getBridge()));
        }
        // The file view's Download button (Nov 7 2026): the Mac's file route goes to Downloads (DownloadRules).
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setDownloadListener(this::onDownload);
        }
        // The hold-to-talk mic: a Mac's page asks the app to record for it (it has no microphone of its own).
        // Created here, before the activity starts, because it registers the permission request.
        dictation = new DictationBridge(this);
        if (getBridge() != null) dictation.install(getBridge());
        fullControl = new FullControlBridge(this);
        if (getBridge() != null && getBridge().getWebView() != null) fullControl.attach(getBridge(), getBridge().getWebView());
        // Added after the plugins (super), so it is asked first: on a Mac's page the page decides
        // (BackRules, AASC-48); the shell and an older Mac UI get Capacitor's own back.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // The Mac's page laid over a call answers Back first (its own screens, then back to the call).
                CallLayerPlugin layer = CallLayerPlugin.active;
                if (layer != null && layer.handleBack()) return;
                // A computer's kept page in front (ComputerViewsPlugin) answers Back next.
                ComputerViewsPlugin views = ComputerViewsPlugin.active;
                if (views != null && views.handleBack()) return;
                WebView web = getBridge() == null ? null : getBridge().getWebView();
                if (web == null || !BackRules.INSTANCE.asksPage(getBridge().getLocalUrl(), web.getUrl())) {
                    capacitorBack(this);
                    return;
                }
                web.evaluateJavascript(BackRules.ASK_PAGE, (result) -> {
                    BackRules.Answer answer = BackRules.INSTANCE.answer(result);
                    if (answer == BackRules.Answer.LEAVE) moveTaskToBack(true);
                    else if (answer == BackRules.Answer.NONE) capacitorBack(this);
                });
            }
        });
    }

    /** Every touch passes here first: the mic and Full control answer only just after a finger went down. */
    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        if (dictation != null && event.getActionMasked() == MotionEvent.ACTION_DOWN) dictation.onTouchDown();
        if (fullControl != null && event.getActionMasked() == MotionEvent.ACTION_DOWN) fullControl.onTouchDown();
        return super.dispatchTouchEvent(event);
    }

    /** A download from the WebView: only a Mac page's own file route, saved by DownloadManager with the page's cookie. */
    private void onDownload(String url, String userAgent, String contentDisposition, String mimeType, long length) {
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        if (web == null) return;
        downloadFrom(web.getUrl(), url, userAgent, contentDisposition, mimeType);
    }

    /** A download from a page at `pageUrl` (the shell WebView's, or a computer's kept view, Dec 16 2026). */
    public void downloadFrom(String pageUrl, String url, String userAgent, String contentDisposition, String mimeType) {
        if (getBridge() == null || !DownloadRules.INSTANCE.accepts(url, pageUrl, getBridge().getLocalUrl())) return;
        String name = DownloadRules.INSTANCE.fileName(contentDisposition, "download");
        String cookie = CookieManager.getInstance().getCookie(url);
        // A Mac's pinned https origin: DownloadManager would trust only the system's CAs, so the app fetches it
        // itself, trusting the pin (PinnedDownload.kt).
        String pin = PinStore.INSTANCE.pinFor(ShellRules.INSTANCE.originOf(url));
        if (pin != null && url.startsWith("https://")) {
            PinnedDownload.INSTANCE.start(this, url, pin, cookie, userAgent, mimeType, name);
            return;
        }
        try {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            if (cookie != null) request.addRequestHeader("Cookie", cookie);
            if (userAgent != null) request.addRequestHeader("User-Agent", userAgent);
            if (mimeType != null && !mimeType.isEmpty()) request.setMimeType(mimeType);
            request.setTitle(name);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            manager.enqueue(request);
        } catch (Exception e) {
            Toast.makeText(this, "Couldn't save " + name, Toast.LENGTH_LONG).show();
        }
    }

    /** The app's own page is about to show (a share, a notification tap): no computer's kept page over it. */
    private void hideComputerViews() {
        ComputerViewsPlugin views = ComputerViewsPlugin.active;
        if (views != null) views.hideEvery();
    }

    /** Hand a back to the handler under `own` (Capacitor's App plugin: the WebView's history). */
    private void capacitorBack(OnBackPressedCallback own) {
        own.setEnabled(false);
        getOnBackPressedDispatcher().onBackPressed();
        own.setEnabled(true);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // Shared while running: the Mac's page may be showing, so go back to the shell to pick a session.
        if (ShareInbox.INSTANCE.accept(intent, getPackageName()) && getBridge() != null) {
            hideComputerViews();
            getBridge().getWebView().loadUrl(getBridge().getLocalUrl() + "/?share=1");
            return;
        }
        // A notification tap (AASC-19): the push plugin (in super) held it for a listener, and only
        // the shell listens, so a Mac's page sends the WebView back to the shell to open it.
        Bundle extras = intent.getExtras();
        if (extras != null && PushRules.INSTANCE.isTap(extras.keySet()) && getBridge() != null && getBridge().getWebView() != null) {
            String target = PushRules.INSTANCE.tapUrl(getBridge().getLocalUrl(), getBridge().getWebView().getUrl());
            if (target != null) {
                returningForTap = true;
                hideComputerViews();
                getBridge().getWebView().loadUrl(target);
            }
        }
    }

    @Override
    public void onPause() {
        // Before Android 13: secure while in the background, so the switcher's snapshot is blank.
        if (Build.VERSION.SDK_INT < 33) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        // A clip still recording is dropped: the app never records in the background.
        if (dictation != null) dictation.onPause();
        super.onPause();
        pausedAt = System.currentTimeMillis();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (Build.VERSION.SDK_INT < 33) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        // With the lock on and a Mac's page showing, the shell decides whether to ask (LockRules).
        if (getBridge() == null || getBridge().getWebView() == null) return;
        if (returningForTap) {
            // The tap's shell start runs the lock check; a resume reload here would race the tap.
            returningForTap = false;
            return;
        }
        // Full control's screen-lock question paused the app itself: the lock is checked only if it isn't passed.
        final long away = pausedAt;
        if (fullControl != null && fullControl.putOffLockCheck(() -> checkLock(away))) return;
        checkLock(away);
    }

    /** With the lock due, the shell shows (and asks) before any Mac's page does. `pausedAt`: when the app was left. */
    private void checkLock(long pausedAt) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        // A Mac's page over a call: the shell (and its lock) shows again first when the lock is due.
        CallLayerPlugin layer = CallLayerPlugin.active;
        if (layer != null) layer.checkLock(pausedAt, System.currentTimeMillis());
        // A computer's kept page in front: the same (ComputerViewsPlugin, Dec 16 2026).
        ComputerViewsPlugin views = ComputerViewsPlugin.active;
        if (views != null) views.checkLock(pausedAt, System.currentTimeMillis());
        String settings = getSharedPreferences(LockRules.PREFS, Context.MODE_PRIVATE).getString(LockRules.SETTINGS_KEY, null);
        String target = LockRules.INSTANCE.resumeUrl(
            settings, getBridge().getLocalUrl(), getBridge().getWebView().getUrl(), pausedAt, System.currentTimeMillis());
        if (target != null) getBridge().getWebView().loadUrl(target);
    }
}
