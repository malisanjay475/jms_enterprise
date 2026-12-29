package com.jmsocean.store.scan

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow

/** What the built-in scanner of the phone reads. Only a screen that is open listens; nothing is kept for later. */
object Scanner {
    val codes = MutableSharedFlow<String>(extraBufferCapacity = 16)
    /** The scanner was started on the screen and has not answered yet. */
    val looking = MutableStateFlow(false)
    /** What the scanner said last, for Settings. */
    val said = MutableStateFlow("")
    private var last = ""
    private var at = 0L

    fun got(text: String) {
        val t = text.trim()
        val now = SystemClock.elapsedRealtime()
        if (t.isNotEmpty()) { looking.value = false; said.value = t }
        // a scanner can be set to type the code and to send it as well
        if (t.isEmpty() || (t == last && now - at < 1000)) return
        last = t; at = now
        codes.tryEmit(t)
    }
    fun nothing() { looking.value = false; said.value = "No label was read" }
    fun forget() { last = ""; looking.value = false; said.value = "" }
}

/**
 * Newland phones, from its Android PDA API Handbook. They come set to fill the code into the text field that is being edited, and most
 * screens have none. While the app is in front the scanner sends the code to the app instead. The setting counts for the whole phone and
 * can not be read, so afterwards it goes back to the way it comes from the maker: other apps get the code typed as before.
 */
object Newland {
    const val RESULT = "nlscan.action.SCANNER_RESULT"
    const val CONFIG = "ACTION_BAR_SCANCFG"
    const val TRIGGER = "nlscan.action.SCANNER_TRIG"
    const val MODE = "EXTRA_SCAN_MODE"
    const val SECONDS = 5
    private const val TYPE_IN_FIELD = 1
    private const val SEND = 3

    fun sendToApp(ctx: Context) = ctx.sendBroadcast(Intent(CONFIG).putExtra(MODE, SEND))
    fun typeAgain(ctx: Context) = ctx.sendBroadcast(Intent(CONFIG).putExtra(MODE, TYPE_IN_FIELD))
    /** The same as a press on the button at the side of the phone. */
    fun scan(ctx: Context) { Scanner.looking.value = true; ctx.sendBroadcast(Intent(TRIGGER).putExtra("SCAN_TIMEOUT", SECONDS)) }
}

/**
 * A scanner that types like a keyboard: many keys within a moment, mostly with Enter at the end. The keys wait here until it is
 * clear whether a person or the scanner types, so a code never lands in a quantity that is being entered. [pass] gets what a person typed.
 */
class ScanKeys(private val onCode: (String) -> Unit, private val pass: (KeyEvent) -> Unit) {
    private val timer = Handler(Looper.getMainLooper())
    private val text = StringBuilder()
    private val waiting = mutableListOf<KeyEvent>()
    private val down = mutableSetOf<Int>()
    private var first = 0L
    private var latest = 0L
    private var scannedAt = Long.MIN_VALUE / 2
    private val quiet = Runnable { if (text.length >= 6 && fast()) hit() else release() }

    private fun fast() = text.length > 1 && (latest - first) / (text.length - 1) <= 50

    /** True: the key is taken. */
    fun key(e: KeyEvent): Boolean {
        if (e.flags and KeyEvent.FLAG_SOFT_KEYBOARD != 0) return false
        @Suppress("DEPRECATION")
        if (e.action == KeyEvent.ACTION_MULTIPLE) {
            val all = e.characters.orEmpty()
            if (e.keyCode != KeyEvent.KEYCODE_UNKNOWN || all.trim().length < 3) return false
            release(); onCode(all); scannedAt = e.eventTime
            return true
        }
        if (e.action == KeyEvent.ACTION_UP) {
            if (e.keyCode !in down) return false
            if (text.isEmpty()) down.remove(e.keyCode) else waiting += e
            return true
        }
        val end = e.keyCode == KeyEvent.KEYCODE_ENTER || e.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER || e.keyCode == KeyEvent.KEYCODE_TAB
        if (end) {
            if (text.length >= 3 && fast()) { hit(); scannedAt = e.eventTime; down += e.keyCode; return true }
            // the end of a code that is already read must not press a button
            if (text.isEmpty() && e.eventTime - scannedAt < 300) { down += e.keyCode; return true }
            release()
            return false
        }
        val c = e.unicodeChar
        if (c < 32 || e.repeatCount > 0 || e.isCtrlPressed || e.isAltPressed) {
            // Backspace or an arrow comes after what was typed before it. Shift belongs to a code, and a scanner button that is held repeats.
            if (e.repeatCount == 0 && !KeyEvent.isModifierKey(e.keyCode) && e.keyCode != KeyEvent.KEYCODE_CAPS_LOCK) release()
            return false
        }
        if (text.isEmpty()) first = e.eventTime
        latest = e.eventTime
        text.append(c.toChar()); waiting += e; down += e.keyCode
        timer.removeCallbacks(quiet); timer.postDelayed(quiet, 100)
        return true
    }

    private fun hit() {
        val code = text.toString()
        waiting.filter { it.action == KeyEvent.ACTION_UP }.forEach { down.remove(it.keyCode) }
        scannedAt = latest
        reset(); onCode(code)
    }
    private fun release() {
        val all = waiting.toList()
        all.forEach { down.remove(it.keyCode) }
        reset(); all.forEach(pass)
    }
    private fun reset() { timer.removeCallbacks(quiet); text.clear(); waiting.clear() }
}

/** A scanner that sends the code to all apps: the usual messages of the common makes, and our own for one that can be set freely. */
class ScanMessages(private val onCode: (String) -> Unit) : BroadcastReceiver() {
    override fun onReceive(ctx: Context, i: Intent) {
        val key = KEYS[i.action] ?: return
        val x = runCatching { i.extras }.getOrNull() ?: return
        if (i.action == Newland.RESULT && x.getString("SCAN_STATE") == "fail") { Scanner.nothing(); return }
        @Suppress("DEPRECATION")
        when (val v = runCatching { x.get(key) ?: x.get(DATAWEDGE) }.getOrNull()) { is String -> onCode(v); is ByteArray -> onCode(String(v)) }
    }
    fun start(ctx: Context) {
        ContextCompat.registerReceiver(ctx, this, IntentFilter().apply { KEYS.keys.forEach(::addAction) }, ContextCompat.RECEIVER_EXPORTED)
    }

    companion object {
        const val OWN = "com.jmsocean.store.SCAN"
        private const val DATAWEDGE = "com.symbol.datawedge.data_string"
        private val KEYS = mapOf(
            OWN to "data",
            "android.intent.ACTION_DECODE_DATA" to "barcode_string",
            "android.intent.action.SCANRESULT" to "value",
            Newland.RESULT to "SCAN_BARCODE1",
            "com.scanner.broadcast" to "data",
            "com.sunmi.scanner.ACTION_DATA_CODE_RECEIVED" to "data",
            "com.android.server.scannerservice.broadcast" to "scannerdata"
        )
    }
}
