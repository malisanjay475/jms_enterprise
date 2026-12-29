package com.jmsocean.shifting

import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class JobFlowTest : AppHarness() {
    @Test fun `floor, then a manual shift by packs with a colour`() {
        loginReady()
        assertTrue("other lines hidden", !has("AKAR-160-3"))
        shot("08-machines")
        tap("All machines", scroll = true)
        tap("All lines", scroll = true)
        rule.onAllNodes(hasScrollToNodeAction()).onLast().performScrollToNode(hasText("AKAR-160-4"))
        shot("09-machines-all")
        rule.onAllNodes(hasScrollToNodeAction()).onLast().performScrollToNode(hasText("HYD-350-1"))
        tap("Storage Basket Large")
        see("Pick the colour first")
        shot("10-job")
        tap("Black", scroll = true)
        tap("SFG Store", scroll = true)
        field("LD Bag").performScrollTo().performTextReplacement("10")
        see("Shift 500 pcs to SFG Store")
        shot("11-job-entry")
        tap("Shift 500 pcs")
        see("500 pcs Black to SFG Store")
        until("form cleared") { has("Enter packs, pieces or kg") }
        shot("12-job-done")
        val p = fake.manualPosts.single()
        assertEquals("Black", p.getString("colour"))
        assertEquals(500, p.getInt("quantity"))
        assertEquals(19.0, p.getDouble("weightKg"), 0.01)
    }

    @Test fun `a manual shift whose reply is lost is not booked twice`() {
        loginReady()
        openJob("Storage Basket Large")
        tap("Royal Blue", scroll = true)
        tap("Packing Floor 2", scroll = true)
        field("Pieces").performScrollTo().performTextReplacement("100")
        fake.loseNextReply = true
        tap("Shift 100 pcs")
        see("100 pcs Royal Blue to Packing Floor 2")
        assertEquals(1, fake.manualPosts.size)
    }

    @Test fun `when the server cannot confirm, the form stays locked until checked`() {
        loginReady()
        openJob("Storage Basket Large")
        tap("Royal Blue", scroll = true)
        tap("Packing Floor 2", scroll = true)
        field("Pieces").performScrollTo().performTextReplacement("100")
        fake.offline = true
        tap("Shift 100 pcs")
        see("NOT CONFIRMED")
        shot("13-job-unconfirmed")
        assertTrue(!has("Shift 100 pcs"))
        fake.offline = false
        tap("Check if it was saved")
        see("was not saved")
        see("Shift 100 pcs to Packing Floor 2")
        assertEquals(0, fake.manualPosts.size)
    }
}
