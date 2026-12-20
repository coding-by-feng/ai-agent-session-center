// CallSocketRules.kt — which URLs the call socket (CallSocketPlugin.kt) may open. No Android types, so the JVM unit
// tests cover it (CallSocketRulesTest). The Swift twin is CallSocketRules in CallSocketPlugin.swift.
package work.aasc.mobile

import java.net.URI

internal object CallSocketRules {
    /**
     * The socket's URL, or null: ws:// or wss://, a host, no user info. With a pin: wss://, a well-formed pin
     * (ShellRules.isFingerprint), an explicit port and a paired-Mac origin, the same shape as PinRules.requestUrl.
     */
    fun url(raw: String?, pin: String?): String? {
        val u = try {
            URI(raw ?: return null)
        } catch (_: Exception) {
            return null
        }
        val scheme = u.scheme?.lowercase() ?: return null
        if (scheme != "ws" && scheme != "wss") return null
        if (u.rawUserInfo != null || u.host.isNullOrEmpty()) return null
        if (pin != null) {
            if (scheme != "wss" || !ShellRules.isFingerprint(pin) || u.port == -1) return null
            ShellRules.macOrigin("https://${u.host}:${u.port}") ?: return null
        }
        return u.toString()
    }
}
