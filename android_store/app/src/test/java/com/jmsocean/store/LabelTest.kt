package com.jmsocean.store

import android.graphics.Bitmap
import androidx.test.core.app.ApplicationProvider
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.jmsocean.store.data.Label
import com.jmsocean.store.data.Scan
import com.jmsocean.store.data.day
import com.jmsocean.store.data.num
import com.jmsocean.store.data.readQty
import com.jmsocean.store.print.*
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

/** The label from the picture to the dots the printer gets, and back again through a QR reader. */
@RunWith(RobolectricTestRunner::class)
class LabelTest {
    private val label = Label("PM-02613", "CORRUGATED 7 PLY OUTER BOX - SAMPLE MUG 1000", "7 PLY, B+C+B flute, 150 GSM KRAFT, 18 BF", "JR/JGUI/2627/9001", "JC/JGUI/2627/8001", "2026-12-26",
        "Sample Mug 1000 Plain", "General Trade", "SAMPLE PACKAGING", "2026-12-28", "SL-F1-000131", "2026-12-28T08:00:58.447Z")
    private val words = "CORRUGATED 7 PLY OUTER BOX - SUPER DELUXE SAMPLE SET OF THREE PRINTED WITH LID "

    private fun read(px: IntArray, w: Int, h: Int) = QRCodeReader().decode(BinaryBitmap(HybridBinarizer(RGBLuminanceSource(w, h, px)))).text
    private fun save(b: Bitmap, name: String) = File(File(System.getProperty("user.dir"), "build/screens").apply { mkdirs() }, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }

    @Test fun `label is drawn and its QR code reads back`() {
        val long = label.copy(name = (words + words).take(168), spec = (words + words + words).take(203), product_name = (words + words + words).take(177), party_type = "Sample Hyper+Super Retail Private Limited of India", job_card_no = "JC/JGUI/2627/12345")
        listOf("label" to label, "label-long" to long, "label-empty" to Label("PM-1", "TRAY", label_no = "SL-000200", printed_at = label.printed_at)).forEach { (name, l) ->
            val b = LabelArt.bitmap(l, 12)
            save(b, name)
            val px = IntArray(b.width * b.height).also { b.getPixels(it, 0, b.width, 0, 0, b.width, b.height) }
            assertEquals(l.qr, read(px, b.width, b.height))
        }
    }

    @Test fun `every printer dpi gets the whole label, turned and unturned`() {
        for (dpi in listOf(203, 300, 600)) for (turned in listOf(true, false)) {
            val s = PrinterSettings("192.168.1.9", dpi = dpi, turned = turned)
            val data = Tspl.label(LabelArt.bitmap(label, s.dots), s)
            val head = String(data, 0, 60, Charsets.ISO_8859_1).substringAfter("CLS\r\n")
            val (wb, h) = Regex("^BITMAP 0,0,(\\d+),(\\d+),0,").find(head)!!.destructured
            assertEquals((if (turned) 100 else 150) * s.dots, wb.toInt() * 8)
            assertEquals((if (turned) 150 else 100) * s.dots, h.toInt())
            assertTrue(String(data, data.size - 13, 13, Charsets.ISO_8859_1).contains("PRINT 1,1"))
        }
        assertTrue(String(Tspl.setup(PrinterSettings())).startsWith("SIZE 100 mm,150 mm\r\nGAP 3.0 mm,0 mm\r\nDIRECTION 1,0\r\n"))
    }

    @Test fun `the printer gets dots that read as the label, upright after turning back`() = runBlocking {
        val f = FakePrinter()
        val p = PrinterSettings("127.0.0.1", f.port)
        val steps = mutableListOf<Int>()
        LabelPrinter.print(ApplicationProvider.getApplicationContext(), p, listOf(label, label.copy(label_no = "SL-F1-000132"))) { n, _ -> steps += n }
        assertEquals(2, f.prints.size)
        val out = f.prints[1]
        val w = out.h; val h = out.wb * 8
        // looking at the roll with its left side up
        val px = IntArray(w * h) { i -> val x = i % w; val y = i / w; if (out.black(h - 1 - y, x)) 0xff000000.toInt() else -1 }
        assertEquals("PM-02613 SL-F1-000132", read(px, w, h))
        save(Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888), "label-from-printer")
        assertEquals(2, steps.last())
        f.stop()
    }

    @Test fun `no labels in the printer is said before anything is sent`() = runBlocking {
        val f = FakePrinter().apply { state = 0x04 }
        val e = runCatching { LabelPrinter.print(ApplicationProvider.getApplicationContext(), PrinterSettings("127.0.0.1", f.port), listOf(label)) { _, _ -> } }.exceptionOrNull() as PrintStopped
        assertEquals("Out of labels.", e.message); assertEquals(0, e.sent); assertEquals(0, f.prints.size)
        f.stop()
    }

    @Test fun `an office printer never gets a label`() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<android.content.Context>()
        suspend fun tryAll(f: FakePrinter): List<String> {
            val p = PrinterSettings("127.0.0.1", f.port)
            val said = listOf<suspend () -> Unit>({ LabelPrinter.state(ctx, p) }, { LabelPrinter.print(ctx, p, listOf(label)) { _, _ -> } }, { LabelPrinter.measure(ctx, p) }).map { runCatching { it() }.exceptionOrNull()!!.message!! }
            f.stop(); return said
        }
        // it says what it is: not one byte is sent
        val a = FakePrinter("EPSON L6460 Series", office = true)
        tryAll(a).forEach { assertTrue(it, it.contains("is not a TSC label printer")) }
        assertEquals(0, a.got.get())
        // it says nothing: only the 3 bytes of the state question, each time
        val b = FakePrinter(null, office = true)
        tryAll(b).forEach { assertTrue(it, it.contains("does not answer like a TSC")) }
        assertTrue("${b.got.get()}", b.got.get() <= 9)
    }

    @Test fun `a label printer that does not say its name still prints`() = runBlocking {
        val f = FakePrinter(null)
        LabelPrinter.print(ApplicationProvider.getApplicationContext(), PrinterSettings("127.0.0.1", f.port), listOf(label)) { _, _ -> }
        assertEquals(1, f.prints.size); f.stop()
    }

    @Test fun `texts and codes`() {
        assertEquals(Scan("PM-02613", "SL-F1-000012"), Scan.read(" pm-02613 sl-f1-000012\n"))
        assertEquals(Scan("PM-02613", ""), Scan.read("PM-02613"))
        assertEquals("12,34,567.5", num(1234567.5)); assertEquals("-20", num(-20.0)); assertEquals("0", num(0.0)); assertEquals("999", num(999.0)); assertEquals("1,000", num(1000.0))
        assertEquals(1250.5, readQty("1,250.5")!!, 0.0); assertNull(readQty("1.2345")); assertNull(readQty("")); assertNull(readQty("-1"))
        assertEquals("28-12-2026", day("2026-12-28"))
        assertEquals("192.168.1.50", LabelPrinter.cleanHost(" 192.168.1.50 ")); assertNull(LabelPrinter.cleanHost("8.8.8.8")); assertNull(LabelPrinter.cleanHost("192.168.1")); assertNull(LabelPrinter.cleanHost("printer"))
    }
}
