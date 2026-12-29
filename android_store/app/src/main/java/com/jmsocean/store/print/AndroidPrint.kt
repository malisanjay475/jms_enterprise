package com.jmsocean.store.print

import android.content.Context
import android.graphics.pdf.PdfDocument
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import com.jmsocean.store.data.Label
import java.io.FileOutputStream

/** For any other printer that is set up in Android: one 150 x 100 mm page per label. */
object AndroidPrint {
    private const val K = 72f / 25.4f

    fun pdf(labels: List<Label>): PdfDocument = PdfDocument().also { d ->
        labels.forEachIndexed { i, l ->
            val page = d.startPage(PdfDocument.PageInfo.Builder(Math.round(LabelArt.W * K), Math.round(LabelArt.H * K), i + 1).create())
            LabelArt.draw(page.canvas, l, K)
            d.finishPage(page)
        }
    }

    fun print(ctx: Context, labels: List<Label>) {
        val pm = ctx.getSystemService(PrintManager::class.java) ?: return
        val size = PrintAttributes.MediaSize("JMS_150_100", "Label 150 x 100 mm", 5906, 3937)
        pm.print("Store labels ${labels.first().label_no}", object : PrintDocumentAdapter() {
            override fun onLayout(old: PrintAttributes?, new: PrintAttributes, cancel: CancellationSignal, cb: LayoutResultCallback, extras: Bundle?) =
                cb.onLayoutFinished(PrintDocumentInfo.Builder("store-labels.pdf").setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).setPageCount(labels.size).build(), old != new)

            override fun onWrite(pages: Array<out PageRange>, dest: ParcelFileDescriptor, cancel: CancellationSignal, cb: WriteResultCallback) {
                val d = pdf(labels)
                try { FileOutputStream(dest.fileDescriptor).use { d.writeTo(it) }; cb.onWriteFinished(arrayOf(PageRange.ALL_PAGES)) } catch (e: Exception) { cb.onWriteFailed(e.message) } finally { d.close() }
            }
        }, PrintAttributes.Builder().setMediaSize(size).setMinMargins(PrintAttributes.Margins.NO_MARGINS).build())
    }
}
