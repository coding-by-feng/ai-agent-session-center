package work.aasc.mobile

import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Encrypted home-network connections by certificate pinning (Nov 28 2026). */
class PinRulesTest {
    private val tls = "https://192.168.1.20:3333"
    private val plain = "http://100.101.102.103:3333"

    // A throwaway self-signed certificate (openssl, P-256, CN=AASC test a) and its SHA-256 over the DER bytes.
    private val certPem = """
        -----BEGIN CERTIFICATE-----
        MIIBGzCBwgIJAL/oempqHe4dMAoGCCqGSM49BAMCMBYxFDASBgNVBAMMC0FBU0Mg
        dGVzdCBhMB4XDTI2MTEyODEwMDAzNFoXDTM2MTEyNTEwMDAzNFowFjEUMBIGA1UE
        AwwLQUFTQyB0ZXN0IGEwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAS9IvEcDZXs
        JQuHX7VAogmH7SbAsJN3iQycPrciHsuQngVz8gAqg8aSzh3GgF4e9X11rowF7qXC
        dLy3nY7uyZRxMAoGCCqGSM49BAMCA0gAMEUCIDiA17XoeCIh7e4GdGs76m9Hf7Ew
        L1T0N3TMuVJtQjl9AiEApddVR9c9YzfVCQrn+rv8Ib/z+4MmX8mlj/4tUntuFnQ=
        -----END CERTIFICATE-----
    """.trimIndent()
    private val otherPem = """
        -----BEGIN CERTIFICATE-----
        MIIBGzCBwgIJAM9Z3fMeWYLPMAoGCCqGSM49BAMCMBYxFDASBgNVBAMMC0FBU0Mg
        dGVzdCBiMB4XDTI2MTEyODEwMDAzNFoXDTM2MTEyNTEwMDAzNFowFjEUMBIGA1UE
        AwwLQUFTQyB0ZXN0IGIwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARb+jEg4IRw
        Zu2u29IKlD5z54qCYqlC/GJvztW6Kt62HtNFL2zULqTrxPzHoY6U36NhdEJAMq7Y
        ZOElg5HC/41hMAoGCCqGSM49BAMCA0gAMEUCIEgubTrjSWdgymcrbDl3WdOQQOYW
        UurRHavxCXglhWqOAiEAiRk6KAuqehT+pfwPf7hAy2ZFxgBIqGwuFTyvcNthfSQ=
        -----END CERTIFICATE-----
    """.trimIndent()
    private val pin = "aea2bf2724be5c4aed1a611a1303920ce7fcb8ddab36cce76890bfe021119522"

    private fun cert(pem: String): X509Certificate =
        CertificateFactory.getInstance("X.509").generateCertificate(pem.byteInputStream()) as X509Certificate

    private val der get() = cert(certPem).encoded
    private val otherDer get() = cert(otherPem).encoded

    @Test
    fun theFingerprintIsSha256OverTheDerBytes() {
        assertEquals(pin, PinRules.sha256Hex(der))
        assertTrue(PinRules.certMatches(der, pin))
        assertFalse(PinRules.certMatches(otherDer, pin))
        assertFalse("an uppercase pin is not a pin", PinRules.certMatches(der, pin.uppercase()))
        assertFalse(PinRules.certMatches(null, pin))
        assertFalse(PinRules.certMatches(ByteArray(0), pin))
        assertFalse(PinRules.certMatches(der, null))
    }

    @Test
    fun aCertificateErrorPassesOnlyForItsPinnedOrigin() {
        val table = mapOf(tls to pin)
        assertTrue(PinRules.matches("$tls/", der, table))
        assertTrue(PinRules.matches("$tls/api/sessions?x=1", der, table))
        assertTrue(PinRules.matches(tls, der, table))
        assertFalse("another certificate", PinRules.matches("$tls/", otherDer, table))
        assertFalse("another port", PinRules.matches("https://192.168.1.20:3334/", der, table))
        assertFalse("another host", PinRules.matches("https://192.168.1.21:3333/", der, table))
        assertFalse("plain http is never pinned", PinRules.matches("http://192.168.1.20:3333/", der, mapOf("http://192.168.1.20:3333" to pin)))
        assertFalse("aasc.work keeps the system's checks", PinRules.matches("https://mac.aasc.work/", der, mapOf("https://mac.aasc.work:443" to pin)))
        assertFalse("no pins", PinRules.matches("$tls/", der, emptyMap()))
        assertFalse(PinRules.matches(null, der, table))
        assertFalse(PinRules.matches("$tls/", null, table))
        assertFalse(PinRules.matches("not a url", der, table))
    }

    @Test
    fun theTrustManagerAcceptsOnlyTheLeafThatMatchesThePin() {
        val trust = PinnedTrust(pin)
        trust.checkServerTrusted(arrayOf(cert(certPem)), "ECDHE_ECDSA")
        trust.checkServerTrusted(arrayOf(cert(certPem), cert(otherPem)), "ECDHE_ECDSA")
        for (chain in listOf(arrayOf(cert(otherPem)), arrayOf(cert(otherPem), cert(certPem)), arrayOf<X509Certificate>())) {
            try {
                trust.checkServerTrusted(chain, "ECDHE_ECDSA")
                fail("accepted a chain whose leaf doesn't match")
            } catch (_: CertificateException) {
            }
        }
        try {
            trust.checkServerTrusted(null, "ECDHE_ECDSA")
            fail("accepted no chain")
        } catch (_: CertificateException) {
        }
        try {
            trust.checkClientTrusted(arrayOf(cert(certPem)), "ECDHE_ECDSA")
            fail("trusted a client")
        } catch (_: CertificateException) {
        }
        assertEquals(0, trust.acceptedIssuers.size)
    }

    @Test
    fun allowOriginsTakesPinsForItsHttpsOriginsOnly() {
        val ok = PinRules.allowList(listOf(plain, "$tls/"), mapOf(tls to pin))
        assertNotNull(ok)
        assertEquals(setOf(plain, tls), ok!!.origins)
        assertEquals(mapOf(tls to pin), ok.pins)
        // As before: only http origins, no pins.
        assertEquals(PinRules.AllowList(setOf(plain), emptyMap()), PinRules.allowList(listOf(plain), null))
        assertEquals(PinRules.AllowList(emptySet(), emptyMap()), PinRules.allowList(emptyList(), null))
        // A pin key spelled with a trailing slash is the same origin.
        assertEquals(mapOf(tls to pin), PinRules.allowList(listOf(tls), mapOf("$tls/" to pin))?.pins)
    }

    @Test
    fun allowOriginsRefusesAnythingOff() {
        assertNull("bad origin", PinRules.allowList(listOf(plain, "http://8.8.8.8:3333"), null))
        assertNull("non-string origin", PinRules.allowList(listOf(plain, 7), null))
        assertNull("https origin without a pin", PinRules.allowList(listOf(tls), null))
        assertNull("https origin without a pin", PinRules.allowList(listOf(tls), emptyMap()))
        assertNull("pin for an origin not listed", PinRules.allowList(listOf(plain), mapOf(tls to pin)))
        assertNull("pin for an http origin", PinRules.allowList(listOf(plain), mapOf(plain to pin)))
        assertNull("pin key not a Mac origin", PinRules.allowList(listOf(tls), mapOf(tls to pin, "https://8.8.8.8:3333" to pin)))
        assertNull("pin not a fingerprint", PinRules.allowList(listOf(tls), mapOf(tls to pin.uppercase())))
        assertNull("pin not a string", PinRules.allowList(listOf(tls), mapOf(tls to 42)))
        assertNull("pin null", PinRules.allowList(listOf(tls), mapOf(tls to null)))
        assertNull("two spellings disagree", PinRules.allowList(listOf(tls), mapOf(tls to pin, "$tls/" to "b".repeat(64))))
    }

    @Test
    fun aDroppedOrChangedPinIsNoticed() {
        val a = mapOf(tls to pin)
        assertFalse(PinRules.pinsDropped(emptyMap(), a))
        assertFalse(PinRules.pinsDropped(a, a))
        assertFalse(PinRules.pinsDropped(a, a + ("https://10.0.0.2:3333" to pin)))
        assertTrue(PinRules.pinsDropped(a, emptyMap()))
        assertTrue(PinRules.pinsDropped(a, mapOf(tls to "b".repeat(64))))
    }

    @Test
    fun aRequestGoesOnlyToAMacsHttpsOrigin() {
        assertEquals("/api/auth/status", PinRules.requestUrl("$tls/api/auth/status")?.rawPath)
        assertEquals("a=1&b=2", PinRules.requestUrl("$tls/paths?a=1&b=2")?.rawQuery)
        assertNotNull(PinRules.requestUrl("https://100.101.102.103:3333/"))
        assertNotNull(PinRules.requestUrl(tls))
        assertNull("plain http", PinRules.requestUrl("http://192.168.1.20:3333/api"))
        assertNull("no explicit port", PinRules.requestUrl("https://192.168.1.20/api"))
        assertNull("public address", PinRules.requestUrl("https://8.8.8.8:3333/api"))
        assertNull("a name", PinRules.requestUrl("https://api.aasc.work:443/v1"))
        assertNull("user info", PinRules.requestUrl("https://user@192.168.1.20:3333/api"))
        assertNull("leading-zero octet", PinRules.requestUrl("https://192.168.1.020:3333/api"))
        assertNull(PinRules.requestUrl("https://192.168.1.20:3333/a b"))
        assertNull(PinRules.requestUrl(null))
    }

    @Test
    fun methodsTimeoutsHeadersAndBodies() {
        for (m in listOf("GET", "POST", "PUT", "DELETE")) assertTrue(m, PinRules.isMethod(m))
        for (m in listOf("get", "PATCH", "HEAD", "OPTIONS", "", null)) assertFalse("$m", PinRules.isMethod(m))

        assertEquals(15_000, PinRules.timeoutMs(null))
        assertEquals(1_000, PinRules.timeoutMs(5))
        assertEquals(1_000, PinRules.timeoutMs(-1))
        assertEquals(3_000, PinRules.timeoutMs(3_000))
        assertEquals(30_000, PinRules.timeoutMs(120_000))

        assertEquals(mapOf("Content-Type" to "application/json", "Authorization" to "Bearer x"),
            PinRules.headers(mapOf("Content-Type" to "application/json", "Authorization" to "Bearer x")))
        assertEquals(emptyMap<String, String>(), PinRules.headers(null))
        assertNull("header injection", PinRules.headers(mapOf("X-A" to "a\r\nX-B: b")))
        assertNull("bad name", PinRules.headers(mapOf("X A" to "a")))
        assertNull("non-string value", PinRules.headers(mapOf("X-A" to 1)))

        assertNull(PinRules.body(null))
        assertNull(PinRules.body(JSONObject.NULL))
        assertEquals("""{"a":1}""", PinRules.body(JSONObject().put("a", 1)))
        assertEquals("""[1,2]""", PinRules.body(JSONArray().put(1).put(2)))
        assertEquals("raw text", PinRules.body("raw text"))
        assertEquals("3", PinRules.body(3))
        assertEquals("true", PinRules.body(true))
    }

    @Test
    fun theBodyIsDataOrRawBytesNeverBoth() {
        assertNull("no body", PinRules.requestBody(null, null)?.bytes)
        assertNull("nulls are absent", PinRules.requestBody(JSONObject.NULL, JSONObject.NULL)?.bytes)
        assertArrayEquals("""{"a":1}""".toByteArray(), PinRules.requestBody(JSONObject().put("a", 1), null)!!.bytes)
        assertArrayEquals("héllo".toByteArray(Charsets.UTF_8), PinRules.requestBody("héllo", null)!!.bytes)
        // Raw bytes: decoded exactly, never wrapped as JSON (0xFF 0x00 'A' isn't text).
        assertArrayEquals(byteArrayOf(-1, 0, 65), PinRules.requestBody(null, "/wBB")!!.bytes)
        assertArrayEquals(byteArrayOf(-1, 0, 65), PinRules.requestBody(JSONObject.NULL, "/wBB")!!.bytes)
        assertArrayEquals(ByteArray(0), PinRules.requestBody(null, "")!!.bytes)

        assertNull("data and bytes together", PinRules.requestBody("x", "/wBB"))
        assertNull("data and bytes together", PinRules.requestBody(JSONObject(), "/wBB"))
        assertNull("bad base64", PinRules.requestBody(null, "not base64!"))
        assertNull("bad base64 (url-safe alphabet)", PinRules.requestBody(null, "_-BB"))
        assertNull("bad base64 (data URL prefix left on)", PinRules.requestBody(null, "data:image/png;base64,/wBB"))
        assertNull("padding inside", PinRules.requestBody(null, "/w=B"))
        assertNull("a lone character", PinRules.requestBody(null, "/wBBA"))
        assertNull("bytes not a string", PinRules.requestBody(null, 42))
        assertNull("data not a body", PinRules.requestBody(Any(), null))
        assertNull("too large", PinRules.requestBody(null, "A".repeat((PinRules.RESPONSE_MAX_BYTES + 2) / 3 * 4 + 4)))
    }

    @Test
    fun aJsonResponseIsParsedAndAnythingElseStaysText() {
        val obj = PinRules.responseData("application/json; charset=utf-8", """{"ok":true,"n":2}""")
        assertTrue(obj is JSONObject)
        assertEquals(2, (obj as JSONObject).getInt("n"))
        assertTrue(PinRules.responseData("application/problem+json", "[1]") is JSONArray)
        assertEquals("not json {", PinRules.responseData("application/json", "not json {"))
        assertEquals("", PinRules.responseData("application/json", ""))
        assertEquals("""{"ok":true}""", PinRules.responseData("text/plain", """{"ok":true}"""))
        assertEquals("<html>", PinRules.responseData(null, "<html>"))
        assertEquals(Charsets.ISO_8859_1, PinRules.charset("text/plain; charset=ISO-8859-1"))
        assertEquals(Charsets.UTF_8, PinRules.charset("text/plain; charset=nope"))
        assertEquals(Charsets.UTF_8, PinRules.charset(null))
    }
}
