package com.jmsocean.shifting.data

import android.content.Context

/**
 * Small per-phone memory: who is logged in, their line, and the shifter's
 * working preferences (last destination, filters). The login session itself
 * is the encrypted cookie in Network.cookieJar.
 */
class SessionStore(context: Context) {
    private val prefs = context.getSharedPreferences("shifting_session", Context.MODE_PRIVATE)

    var username: String
        get() = prefs.getString("username", "") ?: ""
        set(v) = prefs.edit().putString("username", v).apply()

    var line: String
        get() = prefs.getString("line", "") ?: ""
        set(v) = prefs.edit().putString("line", v).apply()

    /** Last "Send To" picked, offered again on the next entry. */
    var lastLocation: String
        get() = prefs.getString("last_location", "") ?: ""
        set(v) = prefs.edit().putString("last_location", v).apply()

    /** Machines screen: last filter used (a FloorFilter name). */
    var floorFilter: String
        get() = prefs.getString("floor_filter", "") ?: ""
        set(v) = prefs.edit().putString("floor_filter", v).apply()

    /** Machines screen: only the user's own lines (on until switched off). */
    var myLinesOnly: Boolean
        get() = prefs.getBoolean("my_lines_only", true)
        set(v) = prefs.edit().putBoolean("my_lines_only", v).apply()

    /** Last person to log in on this phone, filled in on the login screen. */
    var lastUsername: String
        get() = prefs.getString("last_username", "") ?: ""
        set(v) = prefs.edit().putString("last_username", v).apply()

    /** Shift team last saved for a line on this phone, offered as a one-tap fill next shift. */
    fun lastTeam(line: String): Pair<String, String>? {
        val s = prefs.getString("team_sup_$line", null).orEmpty()
        val i = prefs.getString("team_inc_$line", null).orEmpty()
        return if (s.isBlank() || i.isBlank()) null else s to i
    }

    fun rememberTeam(line: String, supervisor: String, incharge: String) =
        prefs.edit().putString("team_sup_$line", supervisor).putString("team_inc_$line", incharge).apply()

    val isLoggedIn: Boolean get() = username.isNotBlank()

    /** Clears the login but keeps the shifter's working preferences. */
    fun clearLogin() = prefs.edit().remove("username").remove("line").apply()
}
