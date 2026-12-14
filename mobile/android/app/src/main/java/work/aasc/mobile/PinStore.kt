// PinStore.kt — the pins of the paired Macs' https origins, as the shell's last allowOrigins listed them (PinRules.kt),
// and the one TLS-error decision both WebViews share: the shell's (PinnedBridgeWebViewClient) and the call layer's
// (CallLayerPlugin). A WebView passes over a certificate error only for a pinned origin whose leaf certificate hashes
// to its pin; every other error is cancelled, as Android does by default.
package work.aasc.mobile

import android.net.http.SslCertificate
import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import java.io.ByteArrayInputStream
import java.security.cert.CertificateFactory

/** Process-wide and thread-safe: replaced whole, read as an immutable snapshot. */
internal object PinStore {
    @Volatile
    private var table: Map<String, String> = emptyMap()

    fun snapshot(): Map<String, String> = table

    fun pinFor(origin: String?): String? = origin?.let { table[it] }

    /** Replaces the table; returns the one it replaced. */
    @Synchronized
    fun replace(pins: Map<String, String>): Map<String, String> {
        val old = table
        table = pins.toMap()
        return old
    }
}

internal object PinSsl {
    /** proceed() only for a pinned origin whose certificate matches its pin; cancel() for everything else. */
    fun decide(handler: SslErrorHandler, error: SslError?) {
        val der = try {
            derOf(error?.certificate)
        } catch (_: Exception) {
            null
        }
        if (error != null && PinRules.matches(error.url, der, PinStore.snapshot())) handler.proceed() else handler.cancel()
    }

    /** The leaf certificate's DER bytes: API 29+ hands the X509Certificate; else from its saved state. */
    private fun derOf(cert: SslCertificate?): ByteArray? {
        if (cert == null) return null
        cert.x509Certificate?.let { return it.encoded }
        val bytes = SslCertificate.saveState(cert)?.getByteArray("x509-certificate") ?: return null
        return CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(bytes)).encoded
    }
}

/** Capacitor's own WebViewClient, unchanged, plus the pinned-origin TLS decision. MainActivity installs it. */
class PinnedBridgeWebViewClient(bridge: Bridge) : BridgeWebViewClient(bridge) {
    override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError?) {
        PinSsl.decide(handler, error)
    }
}
