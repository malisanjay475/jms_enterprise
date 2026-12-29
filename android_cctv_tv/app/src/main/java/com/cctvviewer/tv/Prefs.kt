package com.cctvviewer.tv

import android.content.Context
import android.net.Uri

/** Brand presets for building RTSP URLs. */
enum class Brand(val label: String) {
    HIKVISION("Hikvision / Prama / Hi-Focus"),
    DAHUA("Dahua / CP Plus / Imou"),
    CUSTOM("Custom RTSP URL");
}

/** All user settings, stored in SharedPreferences. */
class Prefs(private val context: Context, val id: String = "cctv") {
    // Keep the original profile in place. Only display and updater preferences are shared.
    private val global = context.getSharedPreferences("cctv", Context.MODE_PRIVATE)
    private val sp = context.getSharedPreferences(id, Context.MODE_PRIVATE)
    var name: String
        get() = sp.getString("name", null) ?: "NVR 1"
        set(value) = sp.edit().putString("name", value).apply()
    var selected: String
        get() = global.getString("selected", "") ?: ""
        set(value) = global.edit().putString("selected", value).apply()

    fun profiles(): List<Prefs> = global.getString("profiles", "cctv").orEmpty()
        .split(',').filter { it.isNotBlank() }.map { Prefs(context, it) }.filter { it.isConfigured }

    fun register() {
        val ids = (profiles().map { it.id } + id).distinct()
        global.edit().putString("profiles", ids.joinToString(",")).putString("selected", "").apply()
    }

    fun remove() {
        val ids = profiles().map { it.id }.filterNot { it == id }
        global.edit().putString("profiles", ids.joinToString(",")).putString("selected", "").apply()
        if (id != "cctv") sp.edit().clear().apply()
        else {
            val editor = sp.edit()
            listOf("name","brand","ip","port","user","pass","channels","startCh","tcp","customMain","customSub")
                .forEach { editor.remove(it) }
            editor.apply()
        }
    }

    class Camera(val recorder: Prefs, val channel: Int) {
        val label get() = recorder.name + " / Camera " + channel
    }

    fun cameras(): List<Camera> {
        val all = profiles()
        val visible = all.filter { it.id == selected }.ifEmpty { all }
        return visible.flatMap { p -> p.channelList().map { Camera(p, it) } }
    }

    var brand: Brand
        get() = Brand.values().getOrElse(sp.getInt("brand", 0)) { Brand.HIKVISION }
        set(v) = sp.edit().putInt("brand", v.ordinal).apply()
    var ip: String
        get() = sp.getString("ip", "") ?: ""
        set(v) = sp.edit().putString("ip", v).apply()
    var port: Int
        get() = sp.getInt("port", 554)
        set(v) = sp.edit().putInt("port", v).apply()
    var user: String
        get() = sp.getString("user", "admin") ?: ""
        set(v) = sp.edit().putString("user", v).apply()
    var pass: String
        get() = sp.getString("pass", "") ?: ""
        set(v) = sp.edit().putString("pass", v).apply()
    var channels: Int
        get() = sp.getInt("channels", 4)
        set(v) = sp.edit().putInt("channels", v).apply()
    var startChannel: Int
        get() = sp.getInt("startCh", 1)
        set(v) = sp.edit().putInt("startCh", v).apply()
    /** Tiles per page: 1, 4, 9 or 16. */
    var layout: Int
        get() = global.getInt("layout", 4)
        set(v) = global.edit().putInt("layout", v).apply()
    /** Auto-rotate seconds, 0 = off. */
    var rotateSec: Int
        get() = global.getInt("rotate", 0)
        set(v) = global.edit().putInt("rotate", v).apply()
    var forceTcp: Boolean
        get() = sp.getBoolean("tcp", true)
        set(v) = sp.edit().putBoolean("tcp", v).apply()
    var customMain: String
        get() = sp.getString("customMain", "rtsp://{user}:{pass}@{ip}:{port}/stream1?ch={ch}") ?: ""
        set(v) = sp.edit().putString("customMain", v).apply()
    var customSub: String
        get() = sp.getString("customSub", "rtsp://{user}:{pass}@{ip}:{port}/stream2?ch={ch}") ?: ""
        set(v) = sp.edit().putString("customSub", v).apply()

    /** URL of version.json used for auto-update. Blank = the JMS server's CCTV feed. */
    var updateUrl: String
        get() = global.getString("updateUrl", "")?.takeIf { it.isNotBlank() } ?: DEFAULT_UPDATE_URL
        set(v) = global.edit().putString("updateUrl", v.takeIf { it.trim() != DEFAULT_UPDATE_URL } ?: "").apply()
    var lastUpdateCheck: Long
        get() = global.getLong("lastUpdateCheck", 0L)
        set(v) = global.edit().putLong("lastUpdateCheck", v).apply()

    val isConfigured: Boolean get() = ip.isNotBlank()

    companion object {
        /** Published by CI from the JMS repo (android_cctv_tv/) via /api/qc-app/publish app=cctv. */
        const val DEFAULT_UPDATE_URL = "https://jmsocean.cloud/qc-app/cctv/version.json"
    }

    /** Real channel numbers in display order. */
    fun channelList(): List<Int> = (0 until channels.coerceIn(1, 128)).map { startChannel + it }

    /** Build the RTSP URL for a channel. hd = main stream, otherwise sub-stream. */
    fun url(channel: Int, hd: Boolean): String {
        val u = Uri.encode(user)
        val p = Uri.encode(pass)
        val auth = if (user.isEmpty()) "" else "$u:$p@"
        val host = "${ip.trim()}:$port"
        return when (brand) {
            Brand.HIKVISION ->
                "rtsp://$auth$host/Streaming/Channels/${channel}0${if (hd) 1 else 2}"
            Brand.DAHUA ->
                "rtsp://$auth$host/cam/realmonitor?channel=$channel&subtype=${if (hd) 0 else 1}"
            Brand.CUSTOM -> (if (hd) customMain else customSub)
                .replace("{user}", u)
                .replace("{pass}", p)
                .replace("{ip}", ip.trim())
                .replace("{port}", port.toString())
                .replace("{ch}", channel.toString())
        }
    }
}
