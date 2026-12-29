package com.jmsocean.shifting

import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.hasSetTextAction
import org.junit.Assert.assertEquals
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config

class OtherFlowTest : AppHarness() {
    @Test fun `login, then the shift team opens the app`() {
        login()
        see("Who is shifting this shift?")
        shot("02-team-gate")
        listOf("Line 1", "Line 2").forEach { line ->
            until("$line form") { has("Save $line") }
            val i = if (line == "Line 1") 0 else 1
            rule.onAllNodes(hasSetTextAction() and hasText("Shifting Supervisor", substring = true))[i].performScrollTo().performTextReplacement("Ramesh P")
            rule.onAllNodes(hasSetTextAction() and hasText("Shifting Incharge", substring = true))[i].performScrollTo().performTextReplacement("Dinesh K")
            tap("Save $line", scroll = true)
            gone("Save $line") // the other line's button is off while this one saves
        }
        gone("Who is shifting")
        see("pcs ready on")
        assertEquals("Ramesh P" to "Dinesh K", fake.teams["Line 2"])
    }

    @Test fun `login says what is wrong`() {
        open()
        see("Log in with your JMS username")
        shot("01-login")
        rule.onAllNodes(hasText("Log in") and hasClickAction()).onLast().performScrollTo().performClick()
        see("Enter your username and password")
        field("Username").performTextReplacement("ramesh")
        field("Password").performTextReplacement("nope")
        rule.onAllNodes(hasText("Log in") and hasClickAction()).onLast().performScrollTo().performClick()
        see("Wrong username or password")
    }

    @Test fun `jobs that cannot be shifted say why`() {
        loginReady()
        openJob("Dust Pan")
        see("SFG STD NOT SET")
        assertTrue(!has("Shift entry"))
        shot("14-job-no-std")
        rule.onAllNodes(hasContentDescription("Back")).onFirst().performClick()
        tap("On floor", scroll = true)
        openJob("Bathroom Stool")
        see("Flow mark on seat")
        shot("15-job-hold")
        rule.onAllNodes(hasContentDescription("Back")).onFirst().performClick()
        openJob("Soap Case")
        see("240 pcs will never be shifted?")
    }

    @Test fun `history, report, profile and a lost login`() {
        loginReady()
        tab("History")
        see("Storage Basket Large")
        shot("16-history")
        tap("Group by job", scroll = true)
        shot("17-history-entries")
        tab("Report")
        see("Gone to")
        shot("18-report")
        rule.onAllNodes(hasContentDescription("Me and settings")).onFirst().performClick()
        see("Check for update")
        shot("19-profile")
        app.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        fake.expired = true
        tab("Machines")
        rule.onAllNodes(hasContentDescription("Reload")).onFirst().performClick()
        see("Log in with your JMS username")
    }

    @Test @Config(qualifiers = "w360dp-h720dp-night-320dpi", fontScale = 1.3f)
    fun `small phone, dark, large text`() {
        loginReady()
        shot("20-dark-machines")
        openJob("Storage Basket Large")
        shot("21-dark-job")
        rule.onAllNodes(hasText("Black", substring = true) and hasClickAction()).onFirst().performScrollTo().performClick()
        field("LD Bag").performScrollTo().performTextReplacement("3")
        shot("22-dark-job-entry")
        rule.onAllNodes(hasContentDescription("Back")).onFirst().performClick()
        see("pcs ready on")
        shot("23-dark-floor")
    }
}
