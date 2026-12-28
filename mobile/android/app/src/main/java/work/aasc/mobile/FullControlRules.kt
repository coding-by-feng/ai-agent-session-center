// FullControlRules.kt — what Full control's message listener accepts and answers (Dec 24 2026): the Kotlin twin of
// ios/App/App/FullControlRules.swift. The Mac's page posts `{"id":…,"action":"unlock","nonce":…,"device":…}` to
// `window.aascFullControl` (src/lib/phoneFullControl.ts); FullControlBridge asks for a fingerprint, a face or the
// screen lock, then answers the Mac's nonce with this phone's key. The key never reaches the page. Pure, for JVM tests.
package work.aasc.mobile

import java.net.URI
import java.security.MessageDigest
import java.util.Locale
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

internal object FullControlRules {
    /** The JavaScript object's name on the page. */
    const val HANDLER = "aascFullControl"
    const val MESSAGE_MAX = 512
    /** Capacitor Preferences' key for the paired Macs (savedMacs.ts MACS_KEY), in LockRules.PREFS. */
    const val MACS_KEY = "aasc.macs.v1"
    /**
     * The message's own prefix (server/mobile/deviceProofs.ts), added here and never taken from the page: whatever a
     * page asks for, the answer can only ever be an unlock, never a sign-in or a proof of an address.
     */
    private const val PREFIX = "aasc-full:"

    private val ID = Regex("[A-Za-z0-9-]{1,64}")
    private val NONCE = Regex("[A-Za-z0-9_-]{32}")
    private val ROW = Regex("[A-Za-z0-9-]{8,64}")

    data class Request(val id: String, val nonce: String, val device: String)

    data class SavedMac(val id: String, val name: String)

    private fun parse(json: String?): JSONObject? {
        if (json == null || json.length > MESSAGE_MAX) return null
        return try { JSONObject(json) } catch (_: Exception) { null }
    }

    private fun JSONObject.text(key: String, shape: Regex): String? = (opt(key) as? String)?.takeIf { shape.matches(it) }

    fun postedId(json: String?): String? = parse(json)?.text("id", ID)

    fun request(json: String?): Request? {
        val o = parse(json) ?: return null
        if (o.opt("action") != "unlock") return null
        return Request(o.text("id", ID) ?: return null, o.text("nonce", NONCE) ?: return null, o.text("device", ROW) ?: return null)
    }

    /**
     * The paired Macs saved at `origin`, by the same paths savedMacs.ts allowedOrigins lists. Never for a page over
     * plain http on the home network: whoever sits between could pass the question on.
     */
    fun macs(origin: String?, savedMacs: String?): List<SavedMac> {
        if (!isEncrypted(origin)) return emptyList()
        val asked = ShellRules.macOrigin(origin) ?: return emptyList()
        val rows = try { JSONArray(savedMacs ?: return emptyList()) } catch (_: Exception) { return emptyList() }
        return (0 until rows.length()).mapNotNull { i ->
            val row = rows.opt(i) as? JSONObject ?: return@mapNotNull null
            val id = row.text("id", ROW) ?: return@mapNotNull null
            if (row.opt("status") != "active" || asked !in origins(row)) return@mapNotNull null
            SavedMac(id, (row.opt("name") as? String).orEmpty())
        }
    }

    /** HTTPS, or Tailscale, which encrypts by itself: 100.64.0.0/10 and *.ts.net (server/networkInfo.ts). */
    fun isEncrypted(origin: String?): Boolean {
        val uri = try { URI(origin ?: return false) } catch (_: Exception) { return false }
        val host = uri.host?.lowercase(Locale.ROOT) ?: return false
        if (uri.scheme == "https") return true
        if (uri.scheme != "http") return false
        if (host.endsWith(".ts.net")) return true
        val parts = host.split(".").map { part -> part.toIntOrNull()?.takeIf { it in 0..255 } ?: return false }
        return parts.size == 4 && parts[0] == 100 && parts[1] in 64..127
    }

    private fun origins(row: JSONObject): List<String> {
        val port = row.opt("port") as? Int ?: return emptyList()
        val lan = (row.opt("lan") as? String)?.takeIf { row.opt("lanAllowed") == true }
        val scheme = if (ShellRules.isFingerprint(row.opt("tlsFingerprint") as? String)) "https" else "http"
        return listOfNotNull(
            lan?.let { ShellRules.macOrigin("$scheme://$it:$port") },
            (row.opt("tailnet") as? String)?.let { ShellRules.macOrigin("http://$it:$port") },
        )
    }

    /** The device token out of a kept entry (savedMacs.ts writeMacCredentials), only when it is `device`'s. */
    fun token(entry: String?, device: String): String? {
        val o = try { JSONObject(entry ?: return null) } catch (_: Exception) { return null }
        if (o.opt("deviceId") != device) return null
        return (o.opt("deviceToken") as? String)?.takeIf { it.isNotEmpty() }
    }

    /** HMAC-SHA256 keyed with the SHA-256 of the token, over the prefix and the nonce, hex: deviceProofs.ts challengeProof. */
    fun proof(token: String, nonce: String): String {
        val key = MessageDigest.getInstance("SHA-256").digest(token.toByteArray(Charsets.UTF_8))
        val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }
        return mac.doFinal((PREFIX + nonce).toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(Locale.ROOT, it) }
    }
}
