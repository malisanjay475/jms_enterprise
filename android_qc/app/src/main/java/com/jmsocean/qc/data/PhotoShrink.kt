package com.jmsocean.qc.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Camera photos are about 3 MB each and an FPA sends three or more, which takes a long
 * time (and often fails) on weak factory Wi-Fi. This makes a smaller copy, turned the
 * right way up, before the upload: about 0.2-0.4 MB, with handwriting still readable.
 */
object PhotoShrink {
    /** Long side in pixels for the paper FPA form, which must stay readable. */
    const val FORM_EDGE = 2000
    const val PHOTO_EDGE = 1600
    private const val QUALITY = 80
    private const val SMALL_ENOUGH = 500_000L
    private const val KEEP_MS = 3 * 24 * 60 * 60 * 1000L

    /** One photo at a time, so several big photos never fill the phone's memory together. */
    private val lock = Mutex()

    /** The smaller copy, or [src] itself when it is already small or cannot be read. */
    suspend fun shrink(src: File, maxEdge: Int = PHOTO_EDGE): File = withContext(Dispatchers.IO) {
        lock.withLock { runCatching { make(src, maxEdge) }.getOrDefault(src) }
    }

    private fun make(src: File, maxEdge: Int): File {
        if (src.length() <= SMALL_ENOUGH) return src
        val out = File(src.parentFile, "${src.nameWithoutExtension}_s$maxEdge.jpg")
        // Made on an earlier try of the same upload.
        if (out.length() > 0 && out.lastModified() >= src.lastModified()) return out

        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(src.path, opts)
        val longSide = maxOf(opts.outWidth, opts.outHeight)
        if (longSide <= 0) return src
        var sample = 1
        while (longSide / (sample * 2) >= maxEdge) sample *= 2
        val decoded = BitmapFactory.decodeFile(src.path, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: return src

        val scale = minOf(1f, maxEdge.toFloat() / maxOf(decoded.width, decoded.height))
        val turn = when (ExifInterface(src.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f
            ExifInterface.ORIENTATION_ROTATE_180 -> 180f
            ExifInterface.ORIENTATION_ROTATE_270 -> 270f
            else -> 0f
        }
        val matrix = Matrix().apply { postScale(scale, scale); postRotate(turn) }
        val final = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (final !== decoded) decoded.recycle()

        // Written under another name first: a half-written file is never uploaded.
        val tmp = File(src.parentFile, "${out.name}.tmp")
        val ok = tmp.outputStream().use { final.compress(Bitmap.CompressFormat.JPEG, QUALITY, it) }
        final.recycle()
        if (!ok || tmp.length() == 0L || tmp.length() >= src.length() || !tmp.renameTo(out)) {
            tmp.delete()
            return src
        }
        return out
    }

    /** Photos and videos were never removed after an upload and slowly filled the phone. */
    fun cleanOld(context: Context) {
        val before = System.currentTimeMillis() - KEEP_MS
        for (name in listOf("images", "videos")) {
            File(context.cacheDir, name).listFiles()?.forEach { if (it.lastModified() < before) it.delete() }
        }
    }
}
