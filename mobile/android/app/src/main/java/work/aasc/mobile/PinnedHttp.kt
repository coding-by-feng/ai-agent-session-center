// PinnedHttp.kt — HTTPS to a paired Mac's self-signed TLS listener, trusted by its certificate pin only (PinRules.kt).
// ShellBridge.request and the pinned download use it. Each connection gets its own SSLSocketFactory and
// HostnameVerifier; nothing here touches HttpsURLConnection's process-wide defaults, so every other https connection
// (aasc.work, Firebase, …) keeps the system's checks. No Android types, so the JVM unit tests cover the trust manager.
// Never logs a header, a body or a token.
package work.aasc.mobile

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URL
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/** Accepts a server only when its leaf certificate (chain[0]) hashes to `pin`; no CA, no dates, no names. */
internal class PinnedTrust(private val pin: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("No certificate")
        if (!PinRules.certMatches(leaf.encoded, pin)) throw CertificateException("Certificate doesn't match the pin")
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("Not a server")
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

internal object PinnedHttp {
    class Response(val status: Int, val contentType: String?, val body: String)

    /** Thrown when a response is bigger than PinRules.RESPONSE_MAX_BYTES. */
    class TooLarge : IOException("Response too large")

    private class Pinned(val factory: SSLSocketFactory, val verifier: HostnameVerifier)

    /**
     * One factory and verifier per pin, reused, so the platform's connection pool (keyed on both) can keep a
     * connection that already passed this pin, and never hands one made for another pin.
     */
    private val cache = ConcurrentHashMap<String, Pinned>()

    private fun pinned(pin: String): Pinned {
        cache[pin]?.let { return it }
        if (cache.size > 16) cache.clear()
        val context = SSLContext.getInstance("TLS")
        context.init(null, arrayOf(PinnedTrust(pin)), SecureRandom())
        // The pin is the check: the name in the certificate is not compared with the address. The verifier still
        // re-checks the session's leaf against the pin, so it never just answers yes.
        val verifier = HostnameVerifier { _, session ->
            val leaf = try { session.peerCertificates.firstOrNull() } catch (_: Exception) { null }
            PinRules.certMatches(leaf?.encoded, pin)
        }
        return Pinned(context.socketFactory, verifier).also { cache[pin] = it }
    }

    /** An HttpsURLConnection to `url` that trusts only `pin`; redirects are never followed. */
    fun open(url: URL, pin: String, connectMs: Int, readMs: Int): HttpsURLConnection {
        val p = pinned(pin)
        val conn = url.openConnection() as HttpsURLConnection
        conn.sslSocketFactory = p.factory
        conn.hostnameVerifier = p.verifier
        conn.instanceFollowRedirects = false
        conn.useCaches = false
        conn.connectTimeout = connectMs
        conn.readTimeout = readMs
        return conn
    }

    /** One request. IOException (unreachable, TLS failure, a pin mismatch) is the caller's UNREACHABLE. */
    fun send(
        url: URL,
        method: String,
        headers: Map<String, String>,
        body: ByteArray?,
        pin: String,
        connectMs: Int,
        readMs: Int,
    ): Response {
        val conn = open(url, pin, connectMs, readMs)
        try {
            conn.requestMethod = method
            for ((name, value) in headers) conn.setRequestProperty(name, value)
            // A body on GET would turn it into a POST (HttpURLConnection's doOutput), so GET never sends one.
            if (body != null && method != "GET") {
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(body.size)
                conn.outputStream.use { it.write(body) }
            }
            val status = conn.responseCode
            val contentType = conn.contentType
            val stream = if (status >= 400) conn.errorStream else try { conn.inputStream } catch (_: IOException) { conn.errorStream }
            val bytes = stream?.use(::readCapped) ?: ByteArray(0)
            return Response(status, contentType, String(bytes, PinRules.charset(contentType)))
        } finally {
            conn.disconnect()
        }
    }

    private fun readCapped(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            if (out.size() + n > PinRules.RESPONSE_MAX_BYTES) throw TooLarge()
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }
}
