package com.jmsocean.store.print

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import com.jmsocean.store.data.Label
import com.jmsocean.store.data.day
import com.jmsocean.store.data.stamp
import kotlin.math.floor

/**
 * The 150 x 100 mm label of Store Stock. The web page draws the same one
 * (BACKEND/PUBLIC/assets/store-label.js): when one changes, change the other.
 */
object LabelArt {
    const val W = 150f
    const val H = 100f
    private const val PT = 25.4f / 72f

    fun bitmap(x: Label, dotsPerMm: Int): Bitmap =
        Bitmap.createBitmap((W * dotsPerMm).toInt(), (H * dotsPerMm).toInt(), Bitmap.Config.ARGB_8888).also { draw(Canvas(it), x, dotsPerMm.toFloat()) }

    /** Draws the label; k = canvas units per mm. */
    fun draw(c: Canvas, x: Label, k: Float) {
        c.drawColor(Color.WHITE)
        val ink = Paint().apply { color = Color.BLACK }
        fun h(x1: Float, x2: Float, y: Float, t: Float = 0.3f) = c.drawRect(x1 * k, (y - t / 2) * k, x2 * k, (y + t / 2) * k, ink)
        fun v(xx: Float, y1: Float, y2: Float, t: Float = 0.3f) = c.drawRect((xx - t / 2) * k, y1 * k, (xx + t / 2) * k, y2 * k, ink)
        val l = 3f; val r = 147f; val t = 3f; val b = 96.5f
        val qr = 43f; val y1 = 15.6f; val y2 = 33.3f; val y3 = 51f; val y4 = 64.5f; val y5 = 82.5f

        fun cell(label: String, value: String, left: Float, top: Float, right: Float, bottom: Float, max: Float, min: Float) {
            val small = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; textSize = 7f * PT * k; typeface = Typeface.SANS_SERIF }
            c.drawText(label, (left + 2f) * k, (top + 3.1f) * k, small)
            if (value.isBlank() && label == "Vendor") return // a transfer: the box stays empty
            val w = ((right - left - 3.6f) * k).toInt()
            val room = (bottom - top - 4.1f) * k
            val lay = fit(value.ifBlank { "-" }, w, room, max * PT * k, min * PT * k)
            c.save(); c.translate((left + 2f) * k, (top + 3.6f) * k); lay.draw(c); c.restore()
        }

        qr(c, x.qr, 4.5f * k, 5f * k, 37f * k, ink)
        val no = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; textSize = 12.5f * PT * k; typeface = Typeface.DEFAULT_BOLD; textAlign = Paint.Align.CENTER }
        c.drawText(x.label_no.ifBlank { "New number" }, 23f * k, 47.4f * k, no)

        cell("Item code", x.item_code, qr, t, r, y1, 25f, 12f)
        cell("Item name", x.name, qr, y1, r, y2, 16f, 7f)
        cell("Specification", x.spec, qr, y2, r, y3, 13f, 6f)
        cell("OR number | JC number", listOf(x.or_jr_no, x.job_card_no).filter { it.isNotBlank() }.joinToString(" | "), l, y3, 115f, y4, 17f, 8f)
        cell("JC date", day(x.jc_date), 115f, y3, r, y4, 15f, 9f)
        cell("Product name", x.product_name, l, y4, 99f, y5, 15f, 7f)
        cell("Party type", x.party_type, 99f, y4, r, y5, 15f, 7f)
        cell("Vendor", x.vendor, l, y5, 64f, b, 14f, 7f)
        cell("Inward date", day(x.inward_date), 64f, y5, 96f, b, 14f, 8f)
        cell("Printed", stamp(x.printed_at), 96f, y5, r, b, 12.5f, 8f)

        listOf(t, y3, y4, y5, b).forEach { h(l - 0.2f, r + 0.2f, it, 0.4f) }
        v(l, t, b, 0.4f); v(r, t, b, 0.4f); v(qr, t, y3)
        h(qr, r, y1); h(qr, r, y2)
        v(115f, y3, y4); v(99f, y4, y5); v(64f, y5, b); v(96f, y5, b)
    }

    /** The largest bold text up to [max] that fits: names go from 4 to 200 letters. */
    private fun fit(text: String, w: Int, room: Float, max: Float, min: Float): StaticLayout {
        val p = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; typeface = Typeface.DEFAULT_BOLD }
        val words = text.split(Regex("\\s+"))
        var size = max
        while (true) {
            p.textSize = size
            val lay = StaticLayout.Builder.obtain(text, 0, text.length, p, w).setAlignment(Layout.Alignment.ALIGN_NORMAL).setIncludePad(false)
                .setLineSpacing(0f, 0.95f).setMaxLines(if (size <= min) (room / (size * 1.12f)).toInt().coerceAtLeast(1) else Int.MAX_VALUE).setEllipsize(android.text.TextUtils.TruncateAt.END).build()
            if (size <= min || (lay.height <= room && words.all { p.measureText(it) <= w })) return lay
            size = (size * 0.96f).coerceAtLeast(min)
        }
    }

    /** Whole dots per square, so the printed code is sharp. */
    private fun qr(c: Canvas, text: String, x: Float, y: Float, size: Float, ink: Paint) {
        val m = Encoder.encode(text, ErrorCorrectionLevel.M).matrix
        val raw = size / (m.width + 4)
        val s = if (raw >= 2f) floor(raw) else raw
        val x0 = floor(x + (size - s * m.width) / 2); val y0 = floor(y + (size - s * m.width) / 2)
        for (r in 0 until m.height) for (q in 0 until m.width) if (m.get(q, r).toInt() == 1) c.drawRect(x0 + q * s, y0 + r * s, x0 + (q + 1) * s, y0 + (r + 1) * s, ink)
    }
}
