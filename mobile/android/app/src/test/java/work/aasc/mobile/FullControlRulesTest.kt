package work.aasc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** = the Full control checks in ios/RulesTests/main.swift. */
class FullControlRulesTest {
    private val nonce = "Az09_-xy".repeat(4)
    private fun ask(action: String = "unlock", nonce: String = this.nonce, device: String = "dev-1234", id: String = "u1") =
        """{"id":"$id","action":"$action","nonce":"$nonce","device":"$device"}"""

    @Test
    fun takesOnlyAnUnlockWithTheMacsOwnNumber() {
        assertEquals(FullControlRules.Request("u1", nonce, "dev-1234"), FullControlRules.request(ask()))
        assertNull(FullControlRules.request(ask(action = "sign")))
        assertNull(FullControlRules.request(ask(nonce = "short")))
        assertNull(FullControlRules.request(ask(nonce = "$nonce\\n")))
        assertNull(FullControlRules.request(ask(nonce = "aasc-mac:$nonce")))
        assertNull(FullControlRules.request(ask(device = "a b")))
        assertNull(FullControlRules.request(ask(id = "x'")))
        assertNull(FullControlRules.request("unlock"))
        assertNull(FullControlRules.request(null))
    }

    @Test
    fun answersAsTheMacComputesIt() {
        assertEquals("62dc6df68e270adab825d005291e1329c318462961d3f4edf4453fb0e4e5de4f", FullControlRules.proof("token-1", nonce))
    }

    @Test
    fun findsTheRowsOfTheMacThatAsked() {
        val row = { id: String, status: String -> """{"id":"$id","name":"Mac","port":3333,"tailnet":"100.101.102.103","lanAllowed":false,"status":"$status"}""" }
        val saved = "[${row("mac-aaaa", "active")},${row("mac-bbbb", "active")},${row("mac-cccc", "pending")}]"
        assertEquals(listOf("mac-aaaa", "mac-bbbb"), FullControlRules.macs("http://100.101.102.103:3333", saved).map { it.id })
        assertEquals(emptyList<Any>(), FullControlRules.macs("http://100.101.102.104:3333", saved))
        assertEquals(emptyList<Any>(), FullControlRules.macs("https://aasc.work", saved))
        assertEquals(emptyList<Any>(), FullControlRules.macs("http://100.101.102.103:3333", "nope"))
        val pinned = """[{"id":"mac-dddd","name":"Mac","port":3333,"lan":"192.168.4.20","lanAllowed":true,"tlsFingerprint":"${"a1".repeat(32)}","status":"active"}]"""
        assertEquals(1, FullControlRules.macs("https://192.168.4.20:3333", pinned).size)
        assertEquals(0, FullControlRules.macs("http://192.168.4.20:3333", pinned).size)
    }

    /** Whoever sits between on the home network could pass the question on (= FullControlRules.swift isEncrypted). */
    @Test
    fun neverAnswersPlainHttpOnTheHomeNetwork() {
        val row = """[{"id":"mac-eeee","name":"Mac","port":3333,"lan":"192.168.4.20","lanAllowed":true,"tailnet":"100.101.102.103","status":"active"}]"""
        assertEquals(emptyList<Any>(), FullControlRules.macs("http://192.168.4.20:3333", row))
        assertEquals(listOf("mac-eeee"), FullControlRules.macs("http://100.101.102.103:3333", row).map { it.id })
        for (ok in listOf("https://192.168.1.5:3443", "http://100.101.102.103:3333", "http://mac.tail1.ts.net:3333")) {
            assertTrue(ok, FullControlRules.isEncrypted(ok))
        }
        for (no in listOf("http://192.168.1.5:3333", "http://100.10.1.1:3333", "http://100.64.evil.example", "ftp://100.101.102.103", "x y", null)) {
            assertFalse("$no", FullControlRules.isEncrypted(no))
        }
    }

    @Test
    fun usesOnlyThisPhonesOwnKey() {
        val entry = """{"deviceId":"dev-1234","deviceToken":"token-1"}"""
        assertEquals("token-1", FullControlRules.token(entry, "dev-1234"))
        assertNull(FullControlRules.token(entry, "dev-9999"))
        assertNull(FullControlRules.token(null, "dev-1234"))
        assertNull(FullControlRules.token("x", "dev-1234"))
    }
}
