// FullControlBridge.kt — Full control, app half (Dec 24 2026): the Android twin of FullControlBridge.swift. The Mac's
// page posts the Mac's one-time number to `window.aascFullControl`, a WebMessageListener (src/lib/phoneFullControl.ts).
// For the main frame of a paired Mac's page, and only just after a finger went down on the screen, this asks for a
// fingerprint, a face or the screen lock, then answers with a proof made with this phone's key for that Mac
// (FullControlRules). The key stays in the vault, and the page never sees it. Answers go back through the message's
// own reply proxy, so only the frame that asked hears them.
package work.aasc.mobile

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.webkit.WebView
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.Bridge

class FullControlBridge(private val activity: FragmentActivity) {
    companion object {
        /** The activity's bridge, for the computers' kept pages (ComputerViewsPlugin.kt). Main thread only. */
        @JvmField
        @Volatile
        var current: FullControlBridge? = null
    }

    init {
        current = this
    }

    private var lastTouchDownAt: Long? = null
    private var asking = false
    /** The app lock's check that came due while the prompt was up: a passed prompt answers it, any other runs it. */
    private var owedLockCheck: Runnable? = null

    fun onTouchDown() {
        lastTouchDownAt = SystemClock.elapsedRealtime()
    }

    /** The screen-lock prompt is its own screen, so the app pauses and resumes under it. True: `check` was put off. */
    fun putOffLockCheck(check: Runnable): Boolean {
        if (!asking) return false
        owedLockCheck = check
        return true
    }

    /** Offer `window.aascFullControl` to the pages loaded from now on; every message is checked as it arrives. */
    fun attach(bridge: Bridge, webView: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        detach(webView)
        WebViewCompat.addWebMessageListener(webView, FullControlRules.HANDLER, setOf("*")) { view, message, origin, isMainFrame, reply ->
            onMessage(bridge, view, message, origin, isMainFrame, reply)
        }
    }

    fun detach(webView: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.removeWebMessageListener(webView, FullControlRules.HANDLER)
    }

    private fun onMessage(
        bridge: Bridge,
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        reply: JavaScriptReplyProxy,
    ) {
        val text = message.data
        val id = FullControlRules.postedId(text) ?: return
        val paired: (String) -> Boolean = { origin ->
            (bridge.getPlugin("ShellBridge")?.instance as? ShellBridgePlugin)?.allows(origin) == true
        }
        if (!DictationRules.accepts(isMainFrame, sourceOrigin.toString(), view.url, paired)) return
        val request = FullControlRules.request(text)
        if (request == null || asking || !DictationRules.touched(lastTouchDownAt, SystemClock.elapsedRealtime())) {
            answer(reply, id, "failed", mapOf("message" to "Tap Unlock again."))
            return
        }
        // The key is looked up before asking, so nobody shows a face for an unlock that can't work.
        val kept = try {
            keyFor(sourceOrigin.toString(), request.device)
        } catch (_: Exception) {
            answer(reply, id, "failed", mapOf("message" to "The phone couldn't read its key. Try again."))
            return
        }
        if (kept == null) {
            answer(reply, id, "failed", mapOf("message" to "This phone's key for the Mac is missing. Pair the phone again."))
            return
        }
        if (BiometricManager.from(activity).canAuthenticate(authenticators()) != BiometricManager.BIOMETRIC_SUCCESS) {
            answer(reply, id, "failed", mapOf("message" to "Set a screen lock or a fingerprint on this phone first."))
            return
        }
        ask(kept.first, onDone = { passed ->
            if (passed) answer(reply, id, "proof", mapOf("proof" to FullControlRules.proof(kept.second, request.nonce)))
            else answer(reply, id, "cancelled")
        })
    }

    /** (the Mac's name, this phone's token for it). */
    private fun keyFor(origin: String, device: String): Pair<String, String>? {
        val saved = activity.getSharedPreferences(LockRules.PREFS, Context.MODE_PRIVATE).getString(FullControlRules.MACS_KEY, null)
        val vault = KeystoreVault(activity)
        return FullControlRules.macs(origin, saved).firstNotNullOfOrNull { mac ->
            FullControlRules.token(vault.read("mac.${mac.id}"), device)?.let { mac.name to it }
        }
    }

    private fun ask(name: String, onDone: (Boolean) -> Unit) {
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(PromptRules.title("Unlock Full control of $name"))
            .setAllowedAuthenticators(authenticators())
            .apply { if (Build.VERSION.SDK_INT < 30) setNegativeButtonText("Cancel") }
            .build()
        asking = true
        val finish: (Boolean) -> Unit = { passed ->
            asking = false
            val owed = owedLockCheck
            owedLockCheck = null
            onDone(passed)
            if (!passed) owed?.run()
        }
        BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = finish(true)
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = finish(false)
        }).authenticate(info)
    }

    /** API 30+: a strong biometric or the screen lock; older: any enrolled biometric (as ShellBridgePlugin's lock). */
    private fun authenticators(): Int =
        if (Build.VERSION.SDK_INT >= 30) BIOMETRIC_STRONG or DEVICE_CREDENTIAL else BIOMETRIC_WEAK

    private fun answer(reply: JavaScriptReplyProxy, id: String, state: String, fields: Map<String, Any?> = emptyMap()) {
        try {
            reply.postMessage(DictationRules.outcome(id, state, fields))
        } catch (_: Exception) {
            // The frame is gone.
        }
    }
}
