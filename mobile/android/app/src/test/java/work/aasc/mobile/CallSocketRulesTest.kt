package work.aasc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The call socket's URL rule (Dec 20 2026). */
class CallSocketRulesTest {
    private val pin = "a".repeat(64)

    @Test
    fun acceptsWsAndWss() {
        assertEquals("ws://192.168.1.20:3333/api/voice/x", CallSocketRules.url("ws://192.168.1.20:3333/api/voice/x", null))
        assertEquals("wss://example.aasc.work/x", CallSocketRules.url("wss://example.aasc.work/x", null))
    }

    @Test
    fun refusesOtherSchemesAndShapes() {
        for (raw in listOf(null, "", "http://192.168.1.20:3333/", "https://192.168.1.20:3333/", "ftp://h/", "ws:///x", "ws://u:p@192.168.1.20:3333/", "not a url")) {
            assertNull(raw, CallSocketRules.url(raw, null))
        }
    }

    @Test
    fun pinnedNeedsWssAPairedMacOriginAndAWellFormedPin() {
        assertEquals("wss://192.168.1.20:3334/x", CallSocketRules.url("wss://192.168.1.20:3334/x", pin))
        assertNull(CallSocketRules.url("ws://192.168.1.20:3334/x", pin))
        assertNull(CallSocketRules.url("wss://192.168.1.20/x", pin))
        assertNull(CallSocketRules.url("wss://8.8.8.8:3334/x", pin))
        assertNull(CallSocketRules.url("wss://example.aasc.work:443/x", pin))
        assertNull(CallSocketRules.url("wss://192.168.1.20:3334/x", "A".repeat(64)))
        assertNull(CallSocketRules.url("wss://192.168.1.20:3334/x", ""))
    }
}
