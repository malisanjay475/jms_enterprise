package com.jmsocean.store.data

import android.content.Context
import com.jmsocean.store.print.PrinterSettings

/** What this phone remembers. The login session itself is the encrypted cookie. */
class Session(context: Context) {
    private val prefs = context.getSharedPreferences("store_session", Context.MODE_PRIVATE)

    var username: String
        get() = prefs.getString("username", "").orEmpty()
        set(v) = prefs.edit().putString("username", v).apply()
    var lastUsername: String
        get() = prefs.getString("last_username", "").orEmpty()
        set(v) = prefs.edit().putString("last_username", v).apply()
    var factoryId: Int
        get() = prefs.getInt("factory", 0)
        set(v) = prefs.edit().putInt("factory", v).apply()

    /** The label printer of this phone. */
    var printer: PrinterSettings
        get() = prefs.getString("printer", null)?.let { runCatching { Network.json.decodeFromString(PrinterSettings.serializer(), it) }.getOrNull() } ?: PrinterSettings()
        set(v) = prefs.edit().putString("printer", Network.json.encodeToString(PrinterSettings.serializer(), v)).apply()

    val loggedIn get() = username.isNotBlank()
    fun clearLogin() = prefs.edit().remove("username").apply()
}
