// CallSocketPlugin.kt — the voice call's text WebSocket to the Mac (Dec 20 2026, Gemini Live relayed by the Mac), the
// Android twin of CallSocketPlugin.swift. The shell's page is https://localhost with mixed content refused, so the
// WebView won't open a plain ws:// socket to a Mac on the home network; an OkHttp socket has no such rule.
//   open({ url, pin? })    → { id }   ws:// or wss:// only (CallSocketRules.kt); with `pin`, wss:// to a paired-Mac
//                                     origin trusting ONLY the certificate that hashes to it (PinnedTrust + the same
//                                     pin-rechecking hostname verifier as PinnedHttp.kt); without, the system's trust
//   send({ id, text })               one text frame; an unknown id is ignored
//   close({ id })                    close it (code 1000); an unknown id is ignored
//   events  open { id } · message { id, text } · close { id, code }   exactly one `close` per socket (1006: failed)
// Text frames only (the call's audio is base64 in JSON); a binary frame is dropped. Only the shell page may call this
// (ShellOnly.kt). Never logs a URL, a frame or a token.
package work.aasc.mobile

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

@CapacitorPlugin(name = "CallSocket")
class CallSocketPlugin : Plugin() {
    private class Entry(val done: AtomicBoolean = AtomicBoolean(false)) {
        @Volatile
        var socket: WebSocket? = null
    }

    private val sockets = ConcurrentHashMap<String, Entry>()

    private companion object {
        const val NORMAL = 1000
        const val ABNORMAL = 1006

        /** No cookies, no redirects, no read timeout (a call may be quiet); a ping finds a dead link. */
        val base: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .build()
        }

        /** A client that trusts only `pin`: PinnedTrust (PinnedHttp.kt), and the name isn't compared, the pin is. */
        fun pinned(pin: String): OkHttpClient {
            val trust = PinnedTrust(pin)
            val context = SSLContext.getInstance("TLS")
            context.init(null, arrayOf(trust), SecureRandom())
            val verifier = HostnameVerifier { _, session ->
                val leaf = try { session.peerCertificates.firstOrNull() } catch (_: Exception) { null }
                PinRules.certMatches(leaf?.encoded, pin)
            }
            return base.newBuilder().sslSocketFactory(context.socketFactory, trust).hostnameVerifier(verifier).build()
        }
    }

    @PluginMethod
    fun open(call: PluginCall) = fromShellOnly(call) {
        val pin = call.getString("pin")
        val url = CallSocketRules.url(call.getString("url"), pin)
        if (url == null) {
            call.reject("Bad request", "BAD_REQUEST")
            return@fromShellOnly
        }
        val client = if (pin != null) pinned(pin) else base
        val id = UUID.randomUUID().toString()
        val entry = Entry()
        sockets[id] = entry
        call.resolve(JSObject().put("id", id))
        // Events are posted to the main thread after this, so the page has its id first (callSocketAdapter.ts copes either way).
        try {
            entry.socket = client.newWebSocket(Request.Builder().url(url).build(), Listener(id, entry))
        } catch (e: Exception) {
            finish(id, entry, ABNORMAL)
        }
    }

    @PluginMethod
    fun send(call: PluginCall) = fromShellOnly(call) {
        val id = call.getString("id")
        val text = call.getString("text")
        if (id != null && text != null) {
            val entry = sockets[id]
            if (entry != null && !entry.done.get()) entry.socket?.send(text)
        }
        call.resolve()
    }

    @PluginMethod
    fun close(call: PluginCall) = fromShellOnly(call) {
        val id = call.getString("id")
        val entry = id?.let { sockets[it] }
        if (id != null && entry != null) {
            entry.socket?.let { if (!it.close(NORMAL, null)) it.cancel() }
            finish(id, entry, NORMAL)
        }
        call.resolve()
    }

    /** Tells the page once that `id` closed. Any thread. */
    private fun finish(id: String, entry: Entry, code: Int) {
        if (!entry.done.compareAndSet(false, true)) return
        sockets.remove(id, entry)
        bridge.executeOnMainThread { notifyListeners("close", JSObject().put("id", id).put("code", code)) }
    }

    private inner class Listener(private val id: String, private val entry: Entry) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (entry.done.get()) return
            bridge.executeOnMainThread { notifyListeners("open", JSObject().put("id", id)) }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (entry.done.get()) return
            // Posted in order with `close`, so the last frames before a close still arrive (the page drops any after it).
            bridge.executeOnMainThread { notifyListeners("message", JSObject().put("id", id).put("text", text)) }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            // Binary: not part of the call's protocol.
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(NORMAL, null) // answer the Mac's close; onClosed follows
            finish(id, entry, code)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            finish(id, entry, code)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            finish(id, entry, ABNORMAL)
        }
    }

    override fun handleOnDestroy() {
        // The page is going away: every socket goes with it, untold.
        for ((_, entry) in sockets) {
            entry.done.set(true)
            entry.socket?.cancel()
        }
        sockets.clear()
        super.handleOnDestroy()
    }
}
