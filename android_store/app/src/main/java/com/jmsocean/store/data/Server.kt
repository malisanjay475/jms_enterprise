package com.jmsocean.store.data

import android.content.Context
import android.content.SharedPreferences
import androidx.annotation.VisibleForTesting
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

/**
 * The JMS servers the app can use. The stock is the same on all of them: a factory server and the
 * main server exchange their entries. A new http host must also be in res/xml/network_security_config.xml.
 */
enum class Server(val label: String, val hint: String, val urls: List<String>) {
    DUNGRA("Dungra Unit 1", "On the factory Wi-Fi", listOf("http://192.168.1.173:3001/", "http://192.168.1.173:3000/")),
    SHIVANI("Shivani - Kachigam", "On the factory Wi-Fi", listOf("http://192.168.1.175:3000/", "http://192.168.1.175:3001/")),
    PREMIER("Premier - Kachigam", "On the factory Wi-Fi", listOf("http://192.168.3.51:3001/", "http://192.168.3.51:3000/")),
    MAIN("Main server", "Over the internet, needs location", listOf("https://jmsocean.cloud/"))
}

/** The server chosen on this phone, kept after a logout and an app update. */
object Servers {
    private var prefs: SharedPreferences? = null

    /** Set only by the JVM tests, which run the app against a made-up server. */
    @VisibleForTesting
    internal var testUrl: String? = null

    @Volatile
    var selected: Server? = null
        private set

    val url: String
        get() = testUrl ?: (selected ?: Server.DUNGRA).let { s -> prefs?.getString("url_${s.name}", null)?.takeIf { it in s.urls } ?: s.urls.first() }

    fun init(context: Context) {
        val p = context.applicationContext.getSharedPreferences("store_server", Context.MODE_PRIVATE)
        prefs = p
        selected = Server.entries.firstOrNull { it.name == p.getString("server", null) }
    }

    fun select(s: Server) {
        selected = s
        prefs?.edit()?.putString("server", s.name)?.apply()
    }

    /** Finds and remembers the address the chosen server answers on. */
    suspend fun find(): Boolean = withContext(Dispatchers.IO) {
        if (testUrl != null) return@withContext true
        val s = selected ?: return@withContext false
        val hit = (listOf(url) + s.urls).distinct().firstOrNull(::answers) ?: return@withContext false
        prefs?.edit()?.putString("url_${s.name}", hit)?.apply()
        true
    }

    /** True only for a JMS server, so another program at that address is never sent a password. */
    private fun answers(base: String): Boolean = runCatching {
        val c = URL(base + "api/health").openConnection() as HttpURLConnection
        c.connectTimeout = 5000
        c.readTimeout = 8000
        try {
            // a JMS server with a database problem answers 503; it is still the right server
            val s = if (c.responseCode < 400) c.inputStream else c.errorStream
            s?.bufferedReader()?.use { it.readText() }.orEmpty().contains("jms-backend")
        } finally { c.disconnect() }
    }.getOrDefault(false)
}
