package com.cctvviewer.tv

import android.app.Activity
import android.app.AlertDialog
import android.app.ProgressDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Auto-update: reads a small version.json from the update URL (default: the JMS server's
 * /qc-app/cctv/version.json, written by /api/qc-app/publish):
 *   {"versionCode": 1042, "versionName": "1.2.0", "apk": "jms-cctv-tv.apk", "size": 123, "sha256": "...", "notes": "..."}
 * "apk" is relative to version.json. A full "apkUrl" also works (older self-hosted feeds).
 * If versionCode is higher than the installed one, it offers to download and install the new APK;
 * when the feed gives sha256/size, a download that does not match is thrown away.
 */
object Updater {
    private const val CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000L // every 6 hours
    private val main = Handler(Looper.getMainLooper())

    data class Info(
        val code: Int, val name: String, val apkUrl: String, val notes: String,
        val sha256: String, val size: Long
    )

    fun installedVersion(ctx: Context): Pair<Int, String> {
        val pi = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        @Suppress("DEPRECATION")
        val code = if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode.toInt() else pi.versionCode
        return code to (pi.versionName ?: "")
    }

    /** Called on app start. Silent unless an update exists. */
    fun autoCheck(activity: Activity) {
        val prefs = Prefs(activity)
        if (prefs.updateUrl.isBlank()) return
        val now = System.currentTimeMillis()
        if (now - prefs.lastUpdateCheck < CHECK_INTERVAL_MS) return
        prefs.lastUpdateCheck = now
        check(activity, manual = false)
    }

    /** manual = true shows "up to date" / error messages too. */
    fun check(activity: Activity, manual: Boolean) {
        val url = Prefs(activity).updateUrl.trim()
        if (url.isBlank()) {
            if (manual) toast(activity, "Set the Update URL in Settings first")
            return
        }
        if (manual) toast(activity, "Checking for updates…")
        Thread {
            try {
                val json = JSONObject(httpGet(url))
                val apkUrl = json.optString("apkUrl", "").ifBlank {
                    URL(URL(url), json.getString("apk")).toString()
                }
                val info = Info(
                    json.getInt("versionCode"),
                    json.optString("versionName", ""),
                    apkUrl,
                    json.optString("notes", ""),
                    json.optString("sha256", "").lowercase(),
                    json.optLong("size", 0L)
                )
                val (current, currentName) = installedVersion(activity)
                main.post {
                    if (activity.isFinishing) return@post
                    if (info.code > current) askToUpdate(activity, info, currentName)
                    else if (manual) toast(activity, "App is up to date (v$currentName)")
                }
            } catch (e: Exception) {
                if (manual) main.post { toast(activity, "Update check failed: ${e.message}") }
            }
        }.start()
    }

    private fun askToUpdate(activity: Activity, info: Info, currentName: String) {
        AlertDialog.Builder(activity, android.R.style.Theme_Material_Dialog_Alert)
            .setTitle("Update available: v${info.name}")
            .setMessage("Installed: v$currentName\n\n${info.notes}".trim())
            .setPositiveButton("Update now") { _, _ -> download(activity, info) }
            .setNegativeButton("Later", null)
            .show()
    }

    @Suppress("DEPRECATION")
    private fun download(activity: Activity, info: Info) {
        val dialog = ProgressDialog(activity).apply {
            setTitle("Downloading update")
            setProgressStyle(ProgressDialog.STYLE_HORIZONTAL)
            max = 100
            setCancelable(false)
            show()
        }
        Thread {
            try {
                val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
                val file = File(dir, "update.apk")
                val digest = MessageDigest.getInstance("SHA-256")
                var conn = URL(info.apkUrl).openConnection() as HttpURLConnection
                conn = followRedirects(conn)
                val total = conn.contentLength
                conn.inputStream.use { input ->
                    file.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        var done = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            digest.update(buf, 0, n)
                            done += n
                            if (total > 0) {
                                val pct = (done * 100 / total).toInt()
                                main.post { dialog.progress = pct }
                            }
                        }
                    }
                }
                if (info.size > 0 && file.length() != info.size) {
                    file.delete()
                    throw RuntimeException("incomplete download (${file.length()} of ${info.size} bytes)")
                }
                if (info.sha256.isNotEmpty()) {
                    val got = digest.digest().joinToString("") { "%02x".format(it) }
                    if (got != info.sha256) {
                        file.delete()
                        throw RuntimeException("file check failed, try again")
                    }
                }
                main.post {
                    dialog.dismiss()
                    install(activity, file)
                }
            } catch (e: Exception) {
                main.post {
                    dialog.dismiss()
                    toast(activity, "Download failed: ${e.message}")
                }
            }
        }.start()
    }

    private fun install(activity: Activity, file: File) {
        // Android 8+ needs "Install unknown apps" allowed for this app once.
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
            toast(activity, "Allow 'Install unknown apps' for CCTV Viewer, then choose Update again")
            try {
                activity.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
                )
            } catch (_: Exception) {
                activity.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
            }
            return
        }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
    }

    private fun httpGet(url: String): String {
        val conn = followRedirects(URL(url).openConnection() as HttpURLConnection)
        return conn.inputStream.bufferedReader().use { it.readText() }
    }

    /** Follows redirects, including http <-> https (GitHub / Drive links redirect). */
    private fun followRedirects(start: HttpURLConnection): HttpURLConnection {
        var conn = start
        repeat(6) {
            conn.connectTimeout = 15000
            conn.readTimeout = 30000
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Cache-Control", "no-cache")
            val code = conn.responseCode
            if (code in 300..399) {
                val loc = conn.getHeaderField("Location") ?: return conn
                val next = URL(conn.url, loc)
                conn.disconnect()
                conn = next.openConnection() as HttpURLConnection
            } else {
                if (code >= 400) throw RuntimeException("HTTP $code")
                return conn
            }
        }
        return conn
    }

    private fun toast(ctx: Context, msg: String) = Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show()
}
