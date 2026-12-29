package com.cctvviewer.tv

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.ceil
import kotlin.math.sqrt

/** Grid view of cameras (1 / 4 / 9 / 16 per page) using sub-streams. */
class MainActivity : Activity() {

    private lateinit var prefs: Prefs
    private lateinit var grid: LinearLayout
    private lateinit var pageInfo: TextView
    private lateinit var emptyText: TextView

    private val tiles = mutableListOf<CameraTile>()
    private var channels: List<Prefs.Camera> = emptyList()
    private var perPage = 4
    private var cols = 2
    private var page = 0
    private var askedForSettings = false

    private val handler = Handler(Looper.getMainLooper())
    private val rotateRunnable = object : Runnable {
        override fun run() {
            if (pageCount() > 1) showPage((page + 1) % pageCount(), focusIndex = 0)
            scheduleRotate()
        }
    }
    private val hidePageInfo = Runnable { pageInfo.visibility = View.GONE }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        prefs = Prefs(this)
        grid = findViewById(R.id.grid)
        pageInfo = findViewById(R.id.pageInfo)
        emptyText = findViewById(R.id.emptyText)
        page = savedInstanceState?.getInt("page") ?: 0
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("page", page)
    }

    override fun onStart() {
        super.onStart()
        channels = prefs.cameras()
        if (channels.isEmpty()) {
            handler.removeCallbacks(rotateRunnable)
            grid.removeAllViews()
            emptyText.visibility = View.VISIBLE
            if (!askedForSettings) {
                askedForSettings = true
                openSettings()
            }
            return
        }
        askedForSettings = false
        emptyText.visibility = View.GONE
        perPage = prefs.layout.takeIf { it in listOf(1, 4, 9, 16) } ?: 4
        cols = sqrt(perPage.toDouble()).toInt()
        if (page >= pageCount()) page = 0
        showPage(page, focusIndex = 0)
        scheduleRotate()
        Updater.autoCheck(this)
    }

    override fun onStop() {
        // Release all decoders so fullscreen / other apps get them.
        handler.removeCallbacks(rotateRunnable)
        tiles.forEach { it.stop() }
        tiles.clear()
        grid.removeAllViews()
        super.onStop()
    }

    private fun pageCount() = ceil(channels.size / perPage.toDouble()).toInt().coerceAtLeast(1)

    private fun showPage(newPage: Int, focusIndex: Int) {
        page = newPage
        tiles.forEach { it.stop() }
        tiles.clear()
        grid.removeAllViews()

        val start = page * perPage
        val pageChannels = channels.drop(start).take(perPage)

        for (r in 0 until cols) {
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            grid.addView(row, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
            for (c in 0 until cols) {
                val i = r * cols + c
                val lp = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f)
                val ch = pageChannels.getOrNull(i)
                if (ch == null) {
                    row.addView(View(this), lp)
                    continue
                }
                val tile = CameraTile(this)
                val index = start + i
                tile.setOnClickListener { openFullscreen(index) }
                tile.setOnLongClickListener { openSettings(); true }
                row.addView(tile, lp)
                tiles.add(tile)
                tile.play(index, ch.label, ch.recorder.url(ch.channel, hd = perPage == 1), ch.recorder.forceTcp)
            }
        }
        tiles.getOrNull(focusIndex.coerceIn(0, (tiles.size - 1).coerceAtLeast(0)))?.requestFocus()

        if (pageCount() > 1) {
            pageInfo.text = "Page ${page + 1} / ${pageCount()}"
            pageInfo.visibility = View.VISIBLE
            handler.removeCallbacks(hidePageInfo)
            handler.postDelayed(hidePageInfo, 3000)
        } else {
            pageInfo.visibility = View.GONE
        }
    }

    private fun scheduleRotate() {
        handler.removeCallbacks(rotateRunnable)
        val s = prefs.rotateSec
        if (s > 0 && pageCount() > 1) handler.postDelayed(rotateRunnable, s * 1000L)
    }

    private fun focusedIndex(): Int = tiles.indexOfFirst { it.hasFocus() || it.isFocused }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        // Any key press resets the auto-rotate timer.
        scheduleRotate()

        val pages = pageCount()
        val idx = focusedIndex()
        when (event.keyCode) {
            KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS, KeyEvent.KEYCODE_PROG_RED -> {
                openSettings(); return true
            }
            KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_DOWN,
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, KeyEvent.KEYCODE_MEDIA_NEXT -> {
                if (pages > 1) showPage((page + 1) % pages, 0); return true
            }
            KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_UP,
            KeyEvent.KEYCODE_MEDIA_REWIND, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                if (pages > 1) showPage((page - 1 + pages) % pages, 0); return true
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> {
                // At the right edge (or last tile) -> next page.
                if (pages > 1 && idx >= 0 && (idx % cols == cols - 1 || idx == tiles.size - 1)) {
                    val row = idx / cols
                    showPage((page + 1) % pages, row * cols); return true
                }
            }
            KeyEvent.KEYCODE_DPAD_LEFT -> {
                if (pages > 1 && idx >= 0 && idx % cols == 0) {
                    val row = idx / cols
                    showPage((page - 1 + pages) % pages, row * cols + cols - 1); return true
                }
            }
            in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 -> {
                val n = event.keyCode - KeyEvent.KEYCODE_0
                tiles.getOrNull(n - 1)?.let { openFullscreen(it.channel); return true }
            }
            KeyEvent.KEYCODE_BACK -> {
                showMenu(); return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun showMenu() {
        AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
            .setTitle("CCTV Viewer")
            .setItems(arrayOf("Manage NVRs", "Reload cameras", "Check for updates", "Exit app", "View NVR")) { _, which ->
                when (which) {
                    0 -> openSettings()
                    1 -> showPage(page, 0)
                    2 -> Updater.check(this, manual = true)
                    3 -> finish()
                    4 -> {
                        val list = prefs.profiles()
                        AlertDialog.Builder(this).setTitle("View NVR")
                            .setItems((listOf("All NVRs") + list.map { it.name }).toTypedArray()) { _, n ->
                                prefs.selected = list.getOrNull(n - 1)?.id.orEmpty()
                                channels = prefs.cameras()
                                showPage(0, 0)
                                scheduleRotate()
                            }.show()
                    }
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun openFullscreen(channel: Int) {
        handler.removeCallbacks(rotateRunnable)
        tiles.forEach { it.stop() }
        startActivity(Intent(this, FullscreenActivity::class.java).putExtra("channel", channel))
    }

    private fun openSettings() {
        val list = prefs.profiles()
        fun edit(p: Prefs?) {
            page = 0
            startActivity(Intent(this, SettingsActivity::class.java)
                .putExtra("profile", p?.id ?: java.util.UUID.randomUUID().toString()))
        }
        if (list.isEmpty()) edit(null)
        else AlertDialog.Builder(this).setTitle("Manage NVRs")
            .setItems((list.map { "Edit " + it.name } + "Add NVR").toTypedArray()) { _, i ->
                edit(list.getOrNull(i))
            }.show()
    }
}
