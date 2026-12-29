package com.jmsocean.store.data

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import com.jmsocean.store.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Self-update against the server's static feed at /qc-app/store/version.json
 * (published by CI to MAIN, carried to the factory server with each release).
 * When a higher versionCode is published the app downloads it and hands the APK
 * to the system installer.
 */
object AppUpdater {

    /** Returns the published version if it is newer than the installed one, else null. */
    suspend fun checkForUpdate(): AppVersion? = withContext(Dispatchers.IO) {
        runCatching {
            val v = Network.json.decodeFromString(AppVersion.serializer(), Network.readText(Servers.url + "qc-app/store/version.json") ?: return@runCatching null)
            if (v.versionCode > BuildConfig.VERSION_CODE && v.apk.isNotBlank()) v else null
        }.getOrNull()
    }

    /** Downloads the APK to cacheDir/apk and returns the file, or null on failure. */
    suspend fun download(ctx: Context, version: AppVersion): File? = withContext(Dispatchers.IO) {
        runCatching {
            val dir = File(ctx.cacheDir, "apk").apply { mkdirs() }
            dir.listFiles()?.forEach { it.delete() } // never install a stale file
            val name = version.apk.substringAfterLast('/').ifBlank { "update.apk" }
            val dest = File(dir, name)
            val url = Servers.url + "qc-app/store/" + name
            // a factory server can still be fetching the new file: only a complete one is installed
            if (Network.downloadTo(url, dest) && dest.length() > 0 && (version.sha256.isBlank() || sha256(dest) == version.sha256)) dest else null
        }.getOrNull()
    }

    private fun sha256(f: File): String {
        val d = java.security.MessageDigest.getInstance("SHA-256")
        f.inputStream().use { i -> val b = ByteArray(65536); while (true) { val n = i.read(b); if (n < 0) break; d.update(b, 0, n) } }
        return d.digest().joinToString("") { "%02x".format(it) }
    }

    /** Launches the system package installer for the downloaded APK. */
    fun install(ctx: Context, apk: File) {
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apk)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(intent)
    }
}
