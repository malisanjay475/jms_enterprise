package com.jmsocean.store

import android.content.Intent
import android.view.KeyEvent
import androidx.compose.ui.test.*
import com.jmsocean.store.scan.Newland
import com.jmsocean.store.scan.ScanMessages
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class ScannerTest : AppHarness() {
    private fun body() = fake.posts.last()
    private fun line() = body().getJSONArray("lines").getJSONObject(0)

    @Test fun `one press of the scanner shows the item with its four entries`() {
        loginReady()
        assertFalse(has("Camera")); shot("30-home-scanner")
        scan("PM-02613 SL-000130")
        see("Label SL-000130"); listOf("Inward", "Outward", "Reinward", "Scrap").forEach { button(it).assertIsDisplayed() }
        shot("31-scanned-item")
        scan("PM-02614"); see("INNER BOX"); gone("Label SL-000130") // the next label, without going back
    }

    @Test fun `goods that come back are saved as a reinward with the order of the label`() {
        loginReady(); scan("PM-02613 SL-000130"); see("Label SL-000130"); tap("Reinward"); see("Sample Mug 1000 Plain")
        field("Quantity back").performTextInput("20"); tap("Save reinward"); see("Enter where it comes back from")
        scrollTo("Comes back from"); shot("32-reinward"); tap("Packing"); tap("Save reinward, 1 item"); see("IN-000003")
        assertEquals("IN", body().getString("type")); assertEquals("Reinward from Packing", body().getString("party"))
        assertEquals("JR/JGUI/2627/9001", line().getString("or_no")); assertEquals(500.0, fake.boxes[0].stock, 0.0)
        rule.onNodeWithContentDescription("Back").performClick(); settle(); see("Details"); scrollTo("IN-000003"); see("Reinward from Packing")
    }

    @Test fun `scrap goes out of the stock and never below zero`() {
        loginReady(); scan("PM-02613"); see("Details"); tap("Scrap")
        field("Quantity scrapped").performTextInput("481"); see("Not enough")
        field("Quantity scrapped").performTextReplacement("5"); scrollTo("Reason"); field("Reason").performTextInput("wet"); shot("33-scrap")
        tap("Save scrap, 1 item"); see("OUT-000003")
        assertEquals("OUT", body().getString("type")); assertEquals("Damaged / scrap", body().getString("party")); assertEquals("wet", body().getString("note"))
        assertEquals(475.0, fake.boxes[0].stock, 0.0)
    }

    @Test fun `a scan while a quantity is entered adds the item and leaves the quantity alone`() {
        loginReady(); tap("Inward"); see("Choose the first item"); scan("PM-02613"); see("Save inward, 1 item")
        field("Quantity in").performTextInput("25"); see("505")
        scan("PM-02614", enter = false); see("Save inward, 2 items") // a scanner without Enter at the end
        scrollTo("505"); see("505")
        scan("HELLO-1"); see("HELLO-1 is not in the item master"); see("2 items")
    }

    @Test fun `keys typed by a person are typed, not scanned`() {
        loginReady(); tab("Items"); see("PM-02614")
        field("").performClick(); settle()
        for (k in "02614") { scan(k.toString(), gap = 0, enter = false); settle(150) }
        see("02614"); gone("PM-05910"); assertFalse(has("Record"))
    }

    @Test fun `a quick backspace takes away the key typed before it`() {
        loginReady(); tap("Inward"); see("Choose the first item"); scan("PM-02613"); see("Save inward, 1 item")
        field("Quantity in").performTextInput("2"); see("482")
        app.onActivity { a ->
            for (k in listOf(KeyEvent.KEYCODE_5, KeyEvent.KEYCODE_DEL)) for (act in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) a.dispatchKeyEvent(KeyEvent(act, k))
        }
        settle(300); see("482")
    }

    // the Newland phone of the store
    private fun sent(action: String) = shadowOf(StoreApp.instance).broadcastIntents.filter { it.action == action }
    private fun answers(code: String, state: String = "ok") = app.onActivity { it.sendBroadcast(Intent(Newland.RESULT).putExtra("SCAN_BARCODE1", code).putExtra("SCAN_STATE", state)) }.also { settle() }

    @Test fun `the buttons on the screen start the scanner of the phone`() {
        loginReady()
        assertEquals(3, sent(Newland.CONFIG).last().getIntExtra(Newland.MODE, 0)) // the code comes to the app, not into a text field
        tap("Scan label"); see("Point at the label"); assertEquals(1, sent(Newland.TRIGGER).size)
        answers("PM-02613 SL-000130\n"); see("Label SL-000130"); tap("Reinward"); see("Save reinward, 1 item")
        rule.onNode(hasText("Scan") and hasClickAction()).performClick(); settle(); see("Scanning"); assertEquals(2, sent(Newland.TRIGGER).size)
        shot("34-entry-scan"); answers("PM-02614"); see("Save reinward, 2 items"); gone("Scanning")
    }

    @Test fun `when no label is read the button can be pressed again`() {
        loginReady(); tap("Scan label"); see("Point at the label"); answers("", "fail"); see("Scan label")
        tap("Scan label"); see("Point at the label"); until("no answer") { settle(500); has("The scanner did not answer") }; see("Scan label")
        tap("Settings"); tap("Test the scanner"); answers("PM-02614"); see("PM-02614"); shot("35-scanner-test")
    }

    @Test fun `other apps get the code typed again`() {
        loginReady()
        app.moveToState(androidx.lifecycle.Lifecycle.State.STARTED); assertEquals(1, sent(Newland.CONFIG).last().getIntExtra(Newland.MODE, 0))
        app.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED); assertEquals(3, sent(Newland.CONFIG).last().getIntExtra(Newland.MODE, 0))
    }

    @Test fun `a scanner that sends messages works too, and one label is read once`() {
        loginReady()
        app.onActivity { it.sendBroadcast(Intent("android.intent.ACTION_DECODE_DATA").putExtra("barcode_string", "PM-02613 SL-000130\n")) }
        see("Label SL-000130"); tap("Outward"); see("Save outward, 1 item")
        settle(1500)
        scan("PM-02614"); app.onActivity { it.sendBroadcast(Intent(ScanMessages.OWN).putExtra("data", "PM-02614")) }
        see("Save outward, 2 items"); settle(500); assertTrue(has("Save outward, 2 items"))
    }
}
