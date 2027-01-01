package com.webedge.vasu

import com.webedge.vasu.data.panelOrigin
import com.webedge.vasu.data.parsePairingLink
import com.webedge.vasu.device.ContactMatch
import com.webedge.vasu.device.PhoneEntry
import com.webedge.vasu.device.bestApp
import com.webedge.vasu.device.hideCodes
import com.webedge.vasu.device.isMoneyAction
import com.webedge.vasu.device.isMoneyApp
import com.webedge.vasu.device.isPlayableResult
import com.webedge.vasu.device.matchContact
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MatchingTest {
    private val apps = listOf("YouTube Music", "YouTube", "WhatsApp", "WhatsApp Business", "Google Chrome", "Settings", "Google Play Store", "Phone").map { it to it }

    @Test fun `finds the app that was meant`() {
        fun app(said: String) = bestApp(said, apps)
        assertEquals("YouTube", app("youtube"))
        assertEquals("YouTube Music", app("YouTube music"))
        assertEquals("WhatsApp", app("whats app"))
        assertEquals("Google Chrome", app("Chrome"))
        assertEquals("Google Play Store", app("play store"))
        assertEquals("WhatsApp", app("watsapp"))
        assertNull(app("Spotify"))
        assertNull(app(""))
    }

    private val book = listOf(
        PhoneEntry("Asha Sharma", "+91 98765 43210", "mobile"), PhoneEntry("Asha Sharma", "098765 43210", "home"),
        PhoneEntry("Ravi Kumar", "9811111111", "mobile"), PhoneEntry("Ravi Verma", "9822222222", "mobile"),
        PhoneEntry("Mum", "9833333333", "mobile"), PhoneEntry("Mum", "0204444444", "home"),
        PhoneEntry("Ashok", "9855555555", "mobile"),
        PhoneEntry("Office", "0201111111", "work"), PhoneEntry("Office", "0202222222", "work"),
    )

    private fun one(who: String) = (matchContact(who, book) as? ContactMatch.One)?.entry

    @Test fun `reaches only somebody it is certain of`() {
        assertEquals("Asha Sharma", one("asha")?.name)
        assertEquals("9833333333", one("Mum")?.number)
        assertEquals("+919800000000", one("+91 98000 00000")?.number)
        assertEquals(ContactMatch.Ask(listOf("Ravi Kumar", "Ravi Verma")), matchContact("Ravi", book))
        // Two work numbers: neither is obviously the one.
        assertTrue(matchContact("office", book) is ContactMatch.Ask)
        // A near miss is offered, never used.
        assertEquals(ContactMatch.Ask(listOf("Ashok")), matchContact("Ashoke", listOf(PhoneEntry("Ashok", "1"))))
        assertEquals(ContactMatch.None, matchContact("Zubin", book))
        assertEquals(ContactMatch.None, matchContact("Asha", emptyList()))
    }

    @Test fun `one-time codes are hidden and ordinary numbers are not`() {
        assertEquals("•••• is your OTP for login", hideCodes("482913 is your OTP for login"))
        assertEquals("Your verification code: ••••", hideCodes("Your verification code: 48-29-13"))
        assertEquals("Meeting at 1430 in room 2201", hideCodes("Meeting at 1430 in room 2201"))
    }

    @Test fun `nothing that pays is pressed`() {
        assertTrue(isMoneyAction("com.phonepe.app", "Next"))
        assertTrue(isMoneyAction("com.some.shop", "Place your order"))
        assertTrue(isMoneyAction("com.some.shop", "₹499"))
        assertTrue(isMoneyApp("com.sbi.lotusintouch.bank"))
        assertFalse(isMoneyAction("com.whatsapp", "Send"))
        assertFalse(isMoneyAction("com.google.android.youtube", "Play video"))
        assertFalse(isMoneyApp("com.cupid.dating"))
    }

    @Test fun `picks a video and not an advertisement`() {
        assertTrue(isPlayableResult("Tum Hi Ho - 4 minutes, 22 seconds - Go to channel - T-Series - 1.1B views - play video"))
        assertFalse(isPlayableResult("Sponsored - Great shoes - play video"))
        assertFalse(isPlayableResult("Arijit Singh official channel"))
    }

    @Test fun `only an https panel is accepted`() {
        assertEquals("https://panel.example.com", panelOrigin(" Panel.example.com/admin/assistant "))
        assertEquals("https://panel.example.com:8443", panelOrigin("https://panel.example.com:8443"))
        for (bad in listOf("http://panel.example.com", "", "https://", "ftp://x.com", "https://user@evil.com", "two words")) assertNull(bad, panelOrigin(bad))
        assertEquals("ABCD-2345", parsePairingLink("vasu://pair?server=https%3A%2F%2Fpanel.example.com&code=ABCD-2345")?.code)
        assertNull(parsePairingLink("vasu://pair?server=http%3A%2F%2Fpanel.example.com&code=ABCD2345"))
        assertNull(parsePairingLink("https://pair?server=x&code=y"))
    }
}
