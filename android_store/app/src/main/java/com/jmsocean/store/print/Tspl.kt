package com.jmsocean.store.print

import android.graphics.Bitmap
import kotlinx.serialization.Serializable
import java.util.Locale

/** The label printer of this phone. Defaults: the TSC printers of JMS with a 100 mm wide roll of 100 x 150 labels. */
@Serializable data class PrinterSettings(
    val host: String = "", val port: Int = 9100, val dpi: Int = 300,
    /** The roll is 100 mm wide, so the label is printed turned by 90 degrees. */
    val turned: Boolean = true,
    /** Print the other way up. */
    val flip: Boolean = false,
    /** Space between two labels in mm; 0 = what the printer measured itself. */
    val gap: Double = 3.0, val density: Int = 10, val speed: Int = 3, val right: Double = 0.0, val down: Double = 0.0
) {
    val ready get() = host.isNotBlank()
    val dots get() = when (dpi) { 203 -> 8; 600 -> 24; else -> 12 }
}

/** TSPL, the language of TSC label printers. Same commands as BACKEND/src/modules/jobLabels/tspl.js. */
object Tspl {
    val ASK_STATE = byteArrayOf(0x1b, 0x21, 0x3f)

    private fun mm(v: Double) = String.format(Locale.US, "%.1f", v)

    fun setup(s: PrinterSettings): ByteArray = buildList {
        add(if (s.turned) "SIZE 100 mm,150 mm" else "SIZE 150 mm,100 mm")
        if (s.gap > 0) add("GAP ${mm(s.gap)} mm,0 mm")
        add("DIRECTION ${if (s.flip) 0 else 1},0"); add("REFERENCE 0,0"); add("OFFSET 0 mm"); add("SHIFT 0")
        add("DENSITY ${s.density.coerceIn(0, 15)}"); add("SPEED ${s.speed.coerceIn(2, 6)}"); add("SET TEAR ON"); add("SET CUTTER OFF")
    }.joinToString("\r\n", postfix = "\r\n").toByteArray(Charsets.US_ASCII)

    fun measure(s: PrinterSettings): ByteArray = setup(s) + "GAPDETECT\r\n".toByteArray(Charsets.US_ASCII)

    /** One label: the picture as dots (bit 0 = black), moved by the right / down setting. */
    fun label(b: Bitmap, s: PrinterSettings): ByteArray {
        val w = if (s.turned) b.height else b.width
        val h = if (s.turned) b.width else b.height
        val px = IntArray(b.width * b.height).also { b.getPixels(it, 0, b.width, 0, 0, b.width, b.height) }
        val dx = Math.round(s.right * s.dots).toInt(); val dy = Math.round(s.down * s.dots).toInt()
        val wb = (w + 7) / 8
        val bits = ByteArray(wb * h) { 0xff.toByte() }
        for (y in 0 until h) for (x in 0 until w) {
            val sx = x - dx; val sy = y - dy
            if (sx !in 0 until w || sy !in 0 until h) continue
            // turned by 90 degrees: the top of the label is on the right side of the roll
            val p = if (s.turned) px[(b.height - 1 - sx) * b.width + sy] else px[sy * b.width + sx]
            if ((p and 0xff) < 128) { val i = y * wb + (x shr 3); bits[i] = (bits[i].toInt() and (0x80 shr (x and 7)).inv()).toByte() }
        }
        return "CLS\r\nBITMAP 0,0,$wb,$h,0,".toByteArray(Charsets.US_ASCII) + bits + "\r\nPRINT 1,1\r\n".toByteArray(Charsets.US_ASCII)
    }

    data class State(val text: String, val trouble: Boolean, val idle: Boolean)

    /** The one-byte answer to [ASK_STATE]. */
    fun state(byte: Int): State {
        val t = buildList {
            if (byte and 0x04 != 0) add("Out of labels")
            if (byte and 0x08 != 0) add("Out of ribbon")
            if (byte and 0x01 != 0) add("Printer head is open")
            if (byte and 0x02 != 0) add("Labels are jammed")
            if (byte and 0x10 != 0) add("Printer is paused")
            if (byte and 0x80 != 0) add("Printer error")
        }
        return when { byte == 0 -> State("Ready", false, true); t.isNotEmpty() -> State(t.joinToString(", "), true, false); else -> State("Printing", false, false) }
    }
}
