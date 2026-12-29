package com.jmsocean.store

import androidx.compose.ui.test.*
import org.junit.Assert.*
import org.junit.Test

/** Racks and places: chosen on every entry, seen everywhere. */
class LocationTest : AppHarness() {
    private val a1 = "id-Rack A-1"
    private val b2 = "id-Rack B-2"
    private fun racks() {
        fake.rights = fake.rights + "location"
        fake.places[a1] = "Rack A-1"; fake.places[b2] = "Rack B-2"
        fake.lies[1 to a1] = 300.0; fake.lies[1 to b2] = 180.0
    }
    private fun line() = fake.posts.last().getJSONArray("lines").getJSONObject(0)
    private fun pick(name: String) = rule.onAllNodes(hasText(name, substring = true) and hasClickAction()).onLast().performClick().also { settle() }

    @Test fun `a scan shows where the item lies, and stock is moved to another rack`() {
        racks(); loginReady()
        tap("Scan label"); scan("PM-02613")
        see("300 pcs"); see("180 pcs"); see("Rack B-2"); see("Move stock")
        shot("20-item-where")
        tap("Move stock", scroll = true)
        tap("Choose the location"); see("300 pcs"); pick("Rack A-1")
        tap("Choose the location"); shot("21-pick-location"); pick("Rack B-2")
        field("Quantity").performTextReplacement("301"); see("Only 300 pcs there")
        field("Quantity").performTextReplacement("50"); shot("22-move")
        rule.onAllNodes(hasText("Move") and hasClickAction()).onLast().performClick(); settle()
        see("250 pcs"); see("230 pcs")
        fake.posts.last().let { assertEquals(a1, it.getString("from")); assertEquals(b2, it.getString("to")); assertEquals("50", it.getString("qty")); assertEquals(36, it.getString("sync_id").length) }
    }

    @Test fun `outward from a label starts at the rack of the label and never takes more than is there`() {
        racks(); fake.labelPlace = b2; loginReady()
        tap("Outward"); tap("Scan"); scan("PM-02613 SL-000130")
        see("Sample Mug 1000 Plain"); see("Rack B-2"); see("There now")
        field("Quantity out").performTextInput("181"); see("Not enough"); shot("23-outward-location")
        field("Quantity out").performTextReplacement("30"); see("150")
        scrollTo("Issued to"); tap("Packing"); tap("Save outward"); see("OUT-000003")
        assertEquals(b2, line().getString("location_id")); assertEquals(150.0, fake.lies[1 to b2]!!, 0.0)
    }

    @Test fun `outward from a label of an inward without a location takes the stock without a location`() {
        racks(); fake.lies.remove(1 to b2); fake.labelPlace = null; loginReady()
        tap("Outward"); tap("Scan"); scan("PM-02613 SL-000130")
        see("Sample Mug 1000 Plain"); see("There now"); see("180")
        field("Quantity out").performTextInput("30"); scrollTo("Issued to"); tap("Packing"); tap("Save outward"); see("OUT-000003")
        assertEquals("", line().getString("location_id")); assertEquals(300.0, fake.lies[1 to a1]!!, 0.0)
    }

    @Test fun `inward asks for the location when none can be guessed`() {
        racks(); loginReady()
        tap("Inward"); tap("Search"); tap("PM-05910"); see("Choose the location")
        field("Quantity in").performTextInput("40"); tap("Save inward"); see("Choose the location of PM-05910.")
        scrollTo("Put in"); tap("Put in"); pick("Rack A-1"); shot("24-inward-location")
        tap("Save inward"); see("IN-000003")
        assertEquals(a1, line().getString("location_id")); assertEquals(40.0, fake.lies[3 to a1]!!, 0.0)
    }

    @Test fun `a count is of one rack, and a second rack goes on the same slip`() {
        racks(); loginReady()
        tap("Count"); tap("Search"); tap("PM-02613"); see("Choose the location")
        tap("Counted in"); pick("Rack A-1"); field("Counted (").performTextInput("290"); see("-10")
        tap("Same item in another location", scroll = true)
        see("Save stock count, 2 items")
    }

    @Test fun `stock without a location can be issued, not added to`() {
        racks(); fake.lies.remove(1 to b2); loginReady()
        tap("Outward"); tap("Search"); tap("PM-02613"); tap("Taken from"); see("No location"); pick("No location")
        field("Quantity out").performTextInput("80"); see("100"); scrollTo("Issued to"); tap("Packing"); tap("Save outward"); see("OUT-000003")
        assertEquals("", line().getString("location_id"))
        tap("Scan"); scan("PM-02613")
        rule.onNodeWithContentDescription("Back").performClick(); settle()
        tap("Inward"); tap("Search"); tap("PM-02613"); tap("Put in"); assertFalse(has("No location"))
    }

    @Test fun `without locations nothing is asked and nothing is sent`() {
        loginReady()
        tap("Inward"); tap("Search"); tap("PM-02613"); assertFalse(has("Put in"))
        field("Quantity in").performTextInput("5"); tap("Save inward"); see("IN-000003"); assertFalse(line().has("location_id"))
        rule.onNodeWithContentDescription("Back").performClick(); settle(); assertFalse(has("Locations"))
    }

    @Test fun `all stock shows every factory and location and follows new entries`() {
        racks(); fake.factories = 2; fake.unit2[1] = 75.0
        login(); see("Which factory?"); tap("Sample Unit 1"); see("Last 30 days")
        tap("All stock"); see("Total stock"); see("645"); see("Sample Unit 1 480: Rack A-1 300, Rack B-2 180"); see("Sample Unit 2 75")
        shot("25-all-stock")
        fake.lies[1 to b2] = 200.0; fake.boxes[0].stock = 500.0
        until("new numbers") { settle(3000); has("665") }
        assertTrue(has("Rack B-2 200"))
        tap("All locations"); pick("Rack B-2"); see("Rack B-2 200"); gone("INNER BOX"); assertFalse(has("Rack A-1 300"))
        tap("PM-02613"); see("Record")
    }

    @Test fun `an item that lies only in another factory opens from all stock`() {
        racks(); fake.factories = 2; fake.unit2[3] = 75.0; fake.boxOff += 3
        login(); see("Which factory?"); tap("Sample Unit 1"); see("Last 30 days")
        tap("All stock"); see("Sample Unit 2 75"); scrollTo("PM-05910"); tap("PM-05910")
        see("Switched off, no stock in this factory."); see("75 pcs"); see("7 PLY, 150 GSM KRAFT"); shot("29-other-factory")
        assertFalse(has("Item not found")); assertFalse(has("Inward")); assertFalse(has("Change location and minimum"))
    }

    @Test fun `the item on screen follows new entries by itself`() {
        racks(); loginReady()
        tap("Scan label"); scan("PM-02613"); see("480")
        fake.boxes[0].stock = 444.0; fake.lies[1 to a1] = 264.0
        until("444") { settle(3000); has("444") && has("264 pcs") }
        app.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
        repeat(20) { settle(); Thread.sleep(50) } // a question already on its way still arrives
        val n = fake.stockAsked
        repeat(6) { settle(3000); Thread.sleep(50) }
        assertEquals(n, fake.stockAsked) // not in front: it does not ask
    }

    @Test fun `locations are created, renamed and switched off in the settings`() {
        racks(); loginReady()
        tap("Settings"); see("Locations"); shot("26-settings"); tap("2 in Sample Unit 1")
        see("Racks, shelves or floor places"); see("300 pieces, 1 item"); see("90 pieces")
        field("New location").performTextInput("Rack C-1, Rack C-2"); tap("Add location"); see("Rack C-2"); shot("27-locations")
        field("New location").performTextInput("Rack C-1"); tap("Add location"); see("Rack C-1 is already there.")
        rule.onNodeWithContentDescription("Change Rack A-1").performClick(); settle(); tap("Switched off"); tap("Save"); see("still has stock"); tap("Close")
        scrollTo("Rack C-2"); rule.onNodeWithContentDescription("Change Rack C-2").performClick(); settle(); field("Name").performTextReplacement("Shelf 9"); shot("28-location"); tap("Save"); see("Shelf 9")
        assertEquals("Shelf 9", fake.places["id-Rack C-2"])
        scrollTo("Rack A-1"); tap("300 pieces"); see("Total stock"); see("PM-02613"); assertFalse(has("PM-02614"))
    }

    @Test fun `without the right there are no location settings`() {
        racks(); fake.rights = listOf("view"); loginReady()
        assertFalse(has("Locations")); tap("Settings"); see("Label printer"); assertFalse(has("Locations"))
    }

    @Test fun `an outward waits for the order of the label`() {
        fake.slowLabel = 1500; loginReady()
        tap("Outward"); tap("Scan"); scan("PM-02613 SL-000130"); see("Reading the label")
        field("Quantity out").performTextInput("30"); scrollTo("Issued to"); tap("Packing"); tap("Save outward"); see("OUT-000003")
        assertEquals("JR/JGUI/2627/9001", line().getString("or_no")); assertEquals("JC/JGUI/2627/8001", line().getString("job_card_no"))
    }
}
