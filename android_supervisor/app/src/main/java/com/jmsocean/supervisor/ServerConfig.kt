package com.jmsocean.supervisor

import android.content.Context
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL

/** A server the app can open. [ports] empty = https on the default port (Main). */
data class ServerChoice(val id: String, val label: String, val host: String, val ports: List<Int>) {
    val isMain: Boolean get() = ports.isEmpty()
}

/**
 * Which JMS server this phone opens, kept across restarts and app updates.
 * Same factory list as the QC app (Settings > Local Servers on the live site).
 */
object ServerConfig {
    const val PAGE = "supervisor.html"

    val MAIN = ServerChoice("main", "Main server (internet)", "jmsocean.cloud", emptyList())
    val FACTORIES = listOf(
        ServerChoice("dungra", "Dungra Unit 1 (Local)", "192.168.1.173", listOf(3001, 3000)),
        ServerChoice("shivani", "Shivani - Kachigam (Local)", "192.168.1.175", listOf(3000, 3001)),
        ServerChoice("premier", "Premier - Kachigam (Local)", "192.168.3.51", listOf(3001, 3000))
    )
    val PRESETS = listOf(MAIN) + FACTORIES

    private const val PREFS = "supervisor_server"

    /** Saved base URL ending in "/", or null before the first setup. */
    fun savedBaseUrl(ctx: Context): String? =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("base_url", null)

    fun savedId(ctx: Context): String? =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("id", null)

    fun savedCustom(ctx: Context): String =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("custom", "") ?: ""

    fun save(ctx: Context, id: String, baseUrl: String, custom: String?) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("id", id)
            .putString("base_url", baseUrl)
            .apply { if (custom != null) putString("custom", custom) }
            .apply()
    }

    fun pageUrl(baseUrl: String): String = baseUrl + PAGE

    /**
     * Parses what the user typed for a custom LOCAL server: "192.168.1.50", "192.168.1.50:3001"
     * or a full "http://host:port". Returns host to the ports to try, or null when invalid.
     */
    fun parseCustom(text: String): Pair<String, List<Int>>? {
        var t = text.trim().removePrefix("http://").removePrefix("https://").trimEnd('/')
        t = t.substringBefore('/')
        if (t.isEmpty() || t.contains(' ')) return null
        val host = t.substringBefore(':')
        val portTxt = t.substringAfter(':', "")
        if (!Regex("^[A-Za-z0-9.-]+$").matches(host)) return null
        if (portTxt.isEmpty()) return host to listOf(3001, 3000)
        val port = portTxt.toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
        return host to listOf(port)
    }

    /**
     * Finds the base URL of a live JMS server for [host] (blocking; call off the main thread).
     * Null when none answers (wrong Wi-Fi or server down).
     */
    fun findBaseUrl(host: String, ports: List<Int>): String? {
        if (ports.isEmpty()) {
            val base = "https://$host/"
            return if (answers(base)) base else null
        }
        for (p in ports.distinct()) {
            val base = "http://$host:$p/"
            if (answers(base)) return base
        }
        return null
    }

    /** True only for a JMS backend (health text contains "jms-backend"); 503 still counts. */
    private fun answers(base: String): Boolean = runCatching {
        val c = URL(base + "api/health").openConnection(Proxy.NO_PROXY) as HttpURLConnection
        c.connectTimeout = 4000
        c.readTimeout = 6000
        try {
            val stream = if (c.responseCode < 400) c.inputStream else c.errorStream
            stream?.bufferedReader()?.use { it.readText() }.orEmpty().contains("jms-backend")
        } finally {
            c.disconnect()
        }
    }.getOrDefault(false)
}
