package com.jmsocean.chat.data

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.os.Build
import com.jmsocean.chat.BuildConfig
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * If the app ever closes because of an error, the error is written to a small file and
 * shown once on the next start, with a Share button, so staff can send it to the JMS team.
 * Nothing is sent anywhere by itself.
 */
object CrashNote {
    private const val FILE = "last_crash.txt"

    fun install(ctx: Context) {
        val app = ctx.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, e ->
            runCatching {
                val sw = StringWriter()
                e.printStackTrace(PrintWriter(sw))
                val head = "JMS Chat ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}${if (BuildConfig.PLAY_STORE) ", Play" else ""})\n" +
                    "Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT}), ${Build.MANUFACTURER} ${Build.MODEL}\n" +
                    SimpleDateFormat("dd-MMM-yyyy HH:mm:ss", Locale.ENGLISH).format(Date()) + ", thread ${thread.name}\n\n"
                File(app.filesDir, FILE).writeText(head + sw.toString().take(12_000))
            }
            previous?.uncaughtException(thread, e)
        }
    }

    /** Shows the last crash once (then forgets it). */
    fun showIfAny(a: Activity) {
        val f = File(a.filesDir, FILE)
        if (!f.exists()) return
        val text = runCatching { f.readText() }.getOrDefault("")
        f.delete()
        if (text.isBlank()) return
        AlertDialog.Builder(a)
            .setTitle("JMS Chat closed unexpectedly")
            .setMessage("The app stopped last time. Please share this report with the JMS team so it can be fixed.\n\n" + text.take(600))
            .setPositiveButton("Share") { _, _ ->
                runCatching {
                    a.startActivity(Intent.createChooser(
                        Intent(Intent.ACTION_SEND).setType("text/plain")
                            .putExtra(Intent.EXTRA_SUBJECT, "JMS Chat crash report")
                            .putExtra(Intent.EXTRA_TEXT, text),
                        "Share crash report"
                    ))
                }
            }
            .setNegativeButton("Close", null)
            .show()
    }
}
