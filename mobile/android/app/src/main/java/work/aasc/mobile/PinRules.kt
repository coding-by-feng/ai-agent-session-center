// PinRules.kt — encrypted home-network connections by certificate pinning (Nov 28 2026). A paired Mac also answers TLS
// on its port with a self-signed certificate; the phone learns that certificate's SHA-256 (the pin) from the pairing
// QR or a proven `/paths` answer, and then opens https://<lan>:<port>. Such an origin is trusted ONLY when the leaf
// certificate's SHA-256 over its DER bytes equals the pin saved for that exact origin: hostname checks and CA trust are
// skipped for it, because the pin replaces them. Anything that isn't a pinned origin keeps the platform's own checks
// (https://*.aasc.work stays system-trusted). Pure (java.net, java.security, org.json), so the JVM unit tests cover it.
package work.aasc.mobile

import java.net.URI
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

internal object PinRules {
    /** The methods ShellBridge.request sends. */
    val METHODS = setOf("GET", "POST", "PUT", "DELETE")

    /** ShellBridge.request's timeouts, in milliseconds (= the shell's CapacitorHttp timeouts, 15_000). */
    const val TIMEOUT_DEFAULT_MS = 15_000
    const val TIMEOUT_MIN_MS = 1_000
    const val TIMEOUT_MAX_MS = 30_000

    /** A response bigger than this is refused rather than held in memory and sent across the bridge. */
    const val RESPONSE_MAX_BYTES = 32 * 1024 * 1024

    /** 64 lowercase hex characters: SHA-256 over `der`. */
    fun sha256Hex(der: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(der).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    /** Does the certificate `der` hash to `pin`? Compared in constant time; a malformed pin never matches. */
    fun certMatches(der: ByteArray?, pin: String?): Boolean {
        if (der == null || der.isEmpty() || !ShellRules.isFingerprint(pin)) return false
        return MessageDigest.isEqual(sha256Hex(der).toByteArray(Charsets.US_ASCII), pin!!.toByteArray(Charsets.US_ASCII))
    }

    /**
     * May a TLS error for `url` (any URL on the origin, or the origin itself) be passed over? Only when it is https,
     * its origin is a paired-Mac origin with a pin in `table` (the shell's last allowOrigins), and the leaf certificate `der` hashes to it.
     */
    fun matches(url: String?, der: ByteArray?, table: Map<String, String>): Boolean {
        val origin = ShellRules.originOf(url) ?: return false
        // Only a paired-Mac-shaped https origin, whatever the table holds: a name (aasc.work) is never pinned.
        if (!origin.startsWith("https://") || ShellRules.macOrigin(origin) == null) return false
        return certMatches(der, table[origin])
    }

    /** What allowOrigins stores: the paired Macs' origins and the pin of each https one. */
    data class AllowList(val origins: Set<String>, val pins: Map<String, String>)

    /**
     * allowOrigins' arguments checked as a whole, or null (BAD_ORIGIN) when anything is off: every origin must be a
     * paired-Mac origin (ShellRules.macOrigin); every pin key must be one too, https, and listed in `origins`, and every
     * value a fingerprint; and every https origin must have a pin. `rawPins` null = no pins given.
     */
    fun allowList(rawOrigins: List<Any?>, rawPins: Map<String, Any?>?): AllowList? {
        val origins = rawOrigins.map { ShellRules.macOrigin(it as? String) ?: return null }.toSet()
        val pins = HashMap<String, String>()
        for ((key, value) in rawPins ?: emptyMap()) {
            val origin = ShellRules.macOrigin(key) ?: return null
            if (!origin.startsWith("https://") || origin !in origins) return null
            val pin = value as? String
            if (!ShellRules.isFingerprint(pin)) return null
            // Two spellings of one origin ("…:3333" and "…:3333/") must not disagree.
            val earlier = pins.put(origin, pin!!)
            if (earlier != null && earlier != pin) return null
        }
        if (origins.any { it.startsWith("https://") && it !in pins }) return null
        return AllowList(origins, pins.toMap())
    }

    /** Did any pin the WebView may have passed over go away or change? Then its remembered decisions must go too. */
    fun pinsDropped(old: Map<String, String>, new: Map<String, String>): Boolean = old.any { (origin, pin) -> new[origin] != pin }

    /**
     * ShellBridge.request's URL, or null: https, an explicit port, no user info, and its origin a paired-Mac origin.
     * The path and query are the caller's.
     */
    fun requestUrl(raw: String?): URI? {
        val u = try {
            URI(raw ?: return null)
        } catch (_: Exception) {
            return null
        }
        if (u.scheme != "https" || u.rawUserInfo != null || u.port == -1 || u.host == null) return null
        ShellRules.macOrigin("https://${u.host}:${u.port}") ?: return null
        return u
    }

    fun isMethod(raw: String?): Boolean = raw in METHODS

    /** A timeout the caller gave (ms), clamped to 1–30 s; absent → 15 s. */
    fun timeoutMs(raw: Int?): Int = raw?.coerceIn(TIMEOUT_MIN_MS, TIMEOUT_MAX_MS) ?: TIMEOUT_DEFAULT_MS

    private val HEADER_NAME = Regex("^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$")

    /** Headers as given, or null when a name isn't an HTTP token or a value isn't a string / holds a line break or NUL. */
    fun headers(raw: Map<String, Any?>?): Map<String, String>? {
        val out = LinkedHashMap<String, String>()
        for ((name, value) in raw ?: emptyMap()) {
            val text = value as? String ?: return null
            if (!HEADER_NAME.matches(name)) return null
            if (text.any { it == '\r' || it == '\n' || it == '\u0000' } || text.length > 16_384) return null
            out[name] = text
        }
        return out
    }

    /** The request body from the call's `data`: a string as-is, an object or array as JSON; absent or null → none. */
    fun body(raw: Any?): String? = when (raw) {
        null, JSONObject.NULL -> null
        is String -> raw
        is JSONObject, is JSONArray -> raw.toString()
        is Number, is Boolean -> raw.toString()
        else -> null
    }

    /** The bytes a request sends: null = no body. */
    class RequestBody(val bytes: ByteArray?)

    /** Longest base64 `bytes` that can still decode to at most RESPONSE_MAX_BYTES (checked before decoding). */
    private const val BASE64_MAX_CHARS = (RESPONSE_MAX_BYTES + 2) / 3 * 4

    private fun absent(raw: Any?): Boolean = raw == null || raw == JSONObject.NULL

    /**
     * ShellBridge.request's body, or null (BAD_REQUEST): `data` (a string as-is, an object or array as JSON, UTF-8) or
     * `bytes` (standard base64, decoded and sent exactly as given, never as JSON, at most RESPONSE_MAX_BYTES), never
     * both. Neither → no body. The caller sets Content-Type itself.
     */
    fun requestBody(rawData: Any?, rawBytes: Any?): RequestBody? {
        if (!absent(rawBytes)) {
            if (!absent(rawData)) return null
            val text = rawBytes as? String ?: return null
            if (text.length > BASE64_MAX_CHARS) return null
            val bytes = try {
                java.util.Base64.getDecoder().decode(text)
            } catch (_: IllegalArgumentException) {
                return null
            }
            return if (bytes.size > RESPONSE_MAX_BYTES) null else RequestBody(bytes)
        }
        if (absent(rawData)) return RequestBody(null)
        val text = body(rawData) ?: return null
        return RequestBody(text.toByteArray(Charsets.UTF_8))
    }

    /** Is this a JSON Content-Type (application/json, or any `+json`)? */
    fun isJson(contentType: String?): Boolean {
        val type = contentType?.substringBefore(';')?.trim()?.lowercase() ?: return false
        return type == "application/json" || type.endsWith("+json")
    }

    /** The response's `data`: the parsed JSON for a JSON Content-Type (the raw text when it won't parse), else the text. */
    fun responseData(contentType: String?, body: String): Any {
        if (!isJson(contentType)) return body
        return try {
            // Strict: org.json reads bare words as strings and stops at the first value, so a word that isn't quoted,
            // or anything after the value, means it wasn't JSON after all.
            val tokener = JSONTokener(body)
            val value = tokener.nextValue() ?: return body
            if (tokener.nextClean() != 0.toChar()) return body
            if (value is String && !body.trimStart().startsWith('"')) return body
            value
        } catch (_: Exception) {
            body
        }
    }

    /** The charset named in a Content-Type, else UTF-8. */
    fun charset(contentType: String?): java.nio.charset.Charset {
        val name = contentType?.split(';')?.map { it.trim() }
            ?.firstOrNull { it.lowercase().startsWith("charset=") }?.substringAfter('=')?.trim('"', ' ')
        return try {
            if (name.isNullOrEmpty()) Charsets.UTF_8 else java.nio.charset.Charset.forName(name)
        } catch (_: Exception) {
            Charsets.UTF_8
        }
    }
}
