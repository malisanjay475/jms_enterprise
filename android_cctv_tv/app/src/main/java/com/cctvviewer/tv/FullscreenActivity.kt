package com.cctvviewer.tv

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView

/** One camera full screen in HD. LEFT/RIGHT switch camera, UP/DOWN toggle HD/SD, BACK returns. */
class FullscreenActivity : Activity() {

    private lateinit var prefs: Prefs
    private lateinit var tile: CameraTile
    private lateinit var hint: TextView
    private var channels: List<Prefs.Camera> = emptyList()
    private var index = 0
    private var hd = true

    private val handler = Handler(Looper.getMainLooper())
    private val hideHint = Runnable { hint.visibility = View.GONE }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_fullscreen)
        prefs = Prefs(this)
        hint = findViewById(R.id.hint)
        channels = prefs.cameras()
        val ch = savedInstanceState?.getInt("channel") ?: intent.getIntExtra("channel", 0)
        index = ch.coerceIn(0, channels.lastIndex.coerceAtLeast(0))

        tile = CameraTile(this, showBorder = false)
        findViewById<FrameLayout>(R.id.container).addView(
            tile, 0, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
        )
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("channel", index)
    }

    override fun onStart() {
        super.onStart()
        playCurrent()
    }

    override fun onStop() {
        tile.stop()
        super.onStop()
    }

    private fun playCurrent() {
        val ch = channels.getOrNull(index) ?: return finish()
        tile.play(index, ch.label + "  ${if (hd) "HD" else "SD"}", ch.recorder.url(ch.channel, hd), ch.recorder.forceTcp, muted = false)
        hint.visibility = View.VISIBLE
        handler.removeCallbacks(hideHint)
        handler.postDelayed(hideHint, 4000)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (channels.isEmpty()) return false
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_MEDIA_NEXT -> {
                index = (index + 1) % channels.size; playCurrent(); return true
            }
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                index = (index - 1 + channels.size) % channels.size; playCurrent(); return true
            }
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> {
                hd = !hd; playCurrent(); return true
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                playCurrent(); return true // show info / force reconnect
            }
        }
        return super.onKeyDown(keyCode, event)
    }
}
