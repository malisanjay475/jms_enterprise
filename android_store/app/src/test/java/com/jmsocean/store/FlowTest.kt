package com.jmsocean.store

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import kotlinx.coroutines.launch
import org.junit.Assert.*
import org.junit.Test

class FlowTest : AppHarness() {
    @Test fun `scan opens the item at once, with stock and the order of the label`() {
        loginReady()
        shot("1-home")
        scan("PM-02613 SL-000130")
        see("Label SL-000130")
        see("JR/JGUI/2627/9001"); see("General Trade"); see("480"); see("A-12")
        shot("2-item-from-scan")
        scrollTo("OUT-000001")
        shot("3-item-record")
    }

    @Test fun `an old label with the code only, an earlier code and an unknown code`() {
        loginReady()
        scan("PM-02614"); see("INNER BOX"); see("Low")
        rule.onNodeWithContentDescription("Back").performClick(); settle()
        scan("BOX-16L"); see("PM-05910"); see("Out of stock".takeIf { has(it) } ?: "No entry yet")
        rule.onNodeWithContentDescription("Back").performClick(); settle()
        scan("HELLO-1"); see("HELLO-1 is not in the item master")
        shot("4-scan-unknown")
    }

    @Test fun `inward without an OR number is saved without a question`() {
        loginReady()
        tap("Inward"); see("Choose the first item")
        see("Search"); scan("PM-02613")
        see("In stock"); field("Quantity in").performTextInput("25")
        see("505")
        shot("5-inward")
        tap("Save inward, 1 item")
        see("IN-000003")
        val l = fake.posts.last().getJSONArray("lines").getJSONObject(0)
        assertEquals("", l.getString("or_no")); assertEquals("25", l.getString("qty")); assertTrue(l.getBoolean("scanned"))
        assertEquals("SAMPLE PACKAGING", fake.posts.last().getString("party"))
        noPrinting()
    }

    /** Labels are printed on the PC only: nothing on this screen offers it. */
    private fun noPrinting() {
        rule.onAllNodes(hasText("Print", substring = true, ignoreCase = true) and hasClickAction()).assertCountEquals(0)
        rule.onAllNodes(hasText("Label") and hasClickAction()).assertCountEquals(0)
        assertTrue(fake.asked.none { it == "labels" || it == "printer" || it == "print" || it.startsWith("print/") })
    }

    @Test fun `the phone cannot print a label anywhere, also on a server with a printer`() {
        fake.direct = true
        loginReady()
        scan("PM-02613 SL-000130"); see("Label SL-000130"); see("Count"); see("Outward"); shot("17-item-no-print"); noPrinting()
        rule.onNodeWithContentDescription("Back").performClick(); settle()
        tab("Entries"); tap("IN-000001"); see("Open the item"); see("Cancel this entry"); shot("6-entry-no-print"); noPrinting()
    }

    @Test fun `a transfer has no party`() {
        loginReady()
        tap("Inward"); tap("Search"); tap("PM-02613")
        field("Quantity in").performTextInput("25")
        scrollTo("Vendor / received from"); tap("SAMPLE PACKAGING"); shot("18-inward-party"); tap("Select (blank")
        tap("Save inward, 1 item"); see("IN-000003")
        assertEquals("", fake.posts.last().getString("party"))
    }

    @Test fun `the stock of all factories is gone when the login ends, also when it comes late`() {
        loginReady()
        val repo = StoreApp.instance.repo
        tap("All stock"); see("Total stock"); assertTrue(repo.all.value.rows.isNotEmpty())
        fake.expired = true; until("login") { settle(3000); has("Your login has expired") }
        assertTrue(repo.all.value.rows.isEmpty())
        field("Password").performTextReplacement("test")
        rule.onAllNodes(hasText("Log in") and hasClickAction()).onLast().performScrollTo().performClick()
        until("the login") { repo.me.value != null && repo.stock.value.loaded && !repo.stock.value.loading }
        fake.slowAll = 800; val n = fake.stockAsked
        val late = StoreApp.instance.scope.launch { repo.refreshAll() }
        until("asked") { fake.stockAsked > n }
        repo.expire(); until("answered") { late.isCompleted }
        assertTrue(repo.all.value.rows.isEmpty()); assertFalse(repo.all.value.loading)
    }

    @Test fun `inward with an OR shows the product, and the job card must be chosen`() {
        loginReady()
        tap("Inward"); tap("Search"); see("Choose an item"); tap("PM-02613")
        field("Quantity in").performTextInput("100")
        field("OR number").performTextInput("9002"); see("Sample Mug 1000 Plain"); see("Choose the job card")
        tap("Save inward"); see("PM-02613: choose the job card.")
        scrollTo("JC/JGUI/2627/8003"); tap("JC/JGUI/2627/8003")
        shot("9-inward-or")
        tap("Save inward"); see("IN-000003")
        val l = fake.posts.last().getJSONArray("lines").getJSONObject(0)
        assertEquals("JR/JGUI/2627/9002", l.getString("or_no")); assertEquals("JC/JGUI/2627/8003", l.getString("job_card_no"))
    }

    @Test fun `a wrong OR number is refused, and may be left out`() {
        loginReady()
        tap("Inward"); tap("Search"); tap("PM-02614")
        field("Quantity in").performTextInput("10"); field("OR number").performTextInput("1234"); see("is not in OR-JR Status")
        tap("Save inward"); see("PM-02614: JR/JGUI/2627/1234")
        scrollTo("OR number"); field("OR number").performTextClearance()
        tap("Save inward"); see("IN-000003")
    }

    @Test fun `outward from a scanned label takes its order and never goes below zero`() {
        loginReady()
        scan("PM-02613 SL-000130"); see("Label SL-000130"); tap("Outward")
        see("Sample Mug 1000 Plain")
        field("Quantity out").performTextInput("500"); see("Not enough")
        scrollTo("Issued to"); tap("Packing"); tap("Save outward"); see("only 480 pcs in stock")
        shot("10-outward-refused")
        scrollTo("Quantity out"); field("Quantity out").performTextReplacement("30"); tap("Save outward"); see("OUT-000003")
        val l = fake.posts.last().getJSONArray("lines").getJSONObject(0)
        assertEquals("SL-000130", l.getString("label_no")); assertEquals("JR/JGUI/2627/9001", l.getString("or_no"))
        assertEquals(450.0, fake.boxes[0].stock, 0.0)
    }

    @Test fun `no answer from the server never saves twice`() {
        loginReady()
        tap("Count"); tap("Search"); tap("PM-02614")
        field("Counted").performTextInput("120"); see("+30")
        fake.loseReplies = 2
        tap("Save stock count"); see("No answer from the server")
        shot("11-no-answer")
        tap("Save again"); see("COUNT-000003")
        assertEquals(1, fake.entries.count { it.type == "COUNT" }); assertEquals(120.0, fake.boxes[1].stock, 0.0)
    }

    @Test fun `entries can be searched, opened and cancelled`() {
        loginReady()
        tab("Entries"); see("IN-000001"); see("In 500, out 20")
        shot("12-entries")
        tap("OUT-000001"); see("Cancel this entry")
        shot("13-entry")
        tap("Cancel this entry", scroll = true); field("Why?").performTextInput("wrong item"); shot("18-cancel"); tap("Cancel it")
        until("cancelled") { fake.entries[1].why == "wrong item" }
        see("Cancelled")
    }

    @Test fun `location and minimum are changed on the item`() {
        loginReady()
        scan("PM-05910"); see("Change location and minimum"); tap("Change location and minimum", scroll = true)
        field("Location").performTextInput("C-07"); field("Minimum stock").performTextInput("150"); shot("17-bin"); tap("Save")
        until("saved") { fake.posts.any { it.optString("bin") == "C-07" && it.optString("min_qty") == "150" } }
        gone("JMS shows the item as low")
    }

    @Test fun `an expired login keeps the list being entered`() {
        loginReady()
        tap("Inward"); tap("Search"); tap("PM-02613"); field("Quantity in").performTextInput("7")
        fake.expired = true
        tap("Save inward"); see("Your login has expired")
        field("Password").performTextReplacement("test")
        rule.onAllNodes(hasText("Log in") and hasClickAction()).onLast().performScrollTo().performClick()
        see("Inward (1)"); tap("Inward (1)"); see("Save inward, 1 item")
    }

    @Test fun `a person who may only look gets no entry buttons`() {
        fake.rights = listOf("view")
        loginReady()
        assertFalse(has("Outward (") || rule.onAllNodes(hasText("Count") and hasClickAction()).fetchSemanticsNodes().isNotEmpty())
        scan("PM-02613"); see("Details")
        assertTrue(rule.onAllNodes(hasText("Label") and hasClickAction()).fetchSemanticsNodes().isEmpty())
    }

    @Test fun `a save without a sure answer keeps the factory and the login until it is settled`() {
        fake.factories = 2
        login(); see("Which factory?"); tap("Sample Unit 1"); see("Last 30 days")
        tap("Count"); tap("Search"); tap("PM-02614"); field("Counted").performTextInput("120"); see("+30")
        fake.badGateway = 2
        tap("Save stock count"); see("No answer from the server")
        rule.onNodeWithContentDescription("Back").performClick(); settle()
        rule.onNodeWithContentDescription("Me and settings").performClick(); settle(); see("First finish the"); shot("19-me-waiting")
        rule.onNode(hasText("Log out") and hasClickAction()).assertIsNotEnabled()
        StoreApp.instance.repo.run { choose(me.value!!.factories.last()); assertEquals("Sample Unit 1", factory.value!!.name) }
        rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss)).onFirst().performSemanticsAction(SemanticsActions.Dismiss); settle()
        tap("Count"); tap("Save again"); see("COUNT-000003")
        assertEquals(1, fake.entries.count { it.type == "COUNT" })
        assertNull(StoreApp.instance.repo.waiting)
    }

    @Test fun `items, settings and more than one factory`() {
        fake.factories = 2
        login(); see("Which factory?"); tap("Sample Unit 2"); see("Last 30 days")
        tab("Items"); see("3 items"); shot("14-items")
        rule.onNodeWithContentDescription("Me and settings").performClick(); settle(); see("Test the scanner"); shot("15-me"); noPrinting()
    }

    @Test fun `wrong password`() {
        open(); see("Log in with your JMS username"); shot("0-login")
        field("Username").performTextReplacement("ramesh"); field("Password").performTextReplacement("nope")
        rule.onAllNodes(hasText("Log in") and hasClickAction()).onLast().performScrollTo().performClick()
        see("Invalid username or password")
    }
}
