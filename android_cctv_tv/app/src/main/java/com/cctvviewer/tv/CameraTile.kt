@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.cctvviewer.tv

import android.content.Context
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.rtsp.RtspMediaSource
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView

/**
 * One camera view: a video surface, a name label and a status line.
 * Handles its own player lifecycle and automatic reconnect.
 */
class CameraTile(context: Context, private val showBorder: Boolean = true) : FrameLayout(context) {

    private val playerView = PlayerView(context).apply {
        useController = false
        resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
        setShutterBackgroundColor(Color.BLACK)
        isFocusable = false
        setKeepContentOnPlayerReset(true)
    }
    private val label = TextView(context).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        setBackgroundResource(R.drawable.label_bg)
        setPadding(dp(8), dp(2), dp(8), dp(2))
    }
    private val status = TextView(context).apply {
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setBackgroundResource(R.drawable.label_bg)
        setPadding(dp(10), dp(4), dp(10), dp(4))
        gravity = Gravity.CENTER
    }

    private val handler = Handler(Looper.getMainLooper())
    private var player: ExoPlayer? = null
    private var url: String? = null
    private var tcp = true
    private var retries = 0
    private val retryRunnable = Runnable { startPlayer() }

    var channel: Int = 0
        private set

    init {
        if (showBorder) {
            setBackgroundResource(R.drawable.tile_bg)
            val b = dp(3)
            setPadding(b, b, b, b)
            isFocusable = true
            isFocusableInTouchMode = true
        } else {
            setBackgroundColor(Color.BLACK)
        }
        descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        addView(playerView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(label, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.START).apply { setMargins(dp(8), dp(8), 0, 0) })
        addView(status, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    }

    fun play(channel: Int, name: String, url: String, forceTcp: Boolean, muted: Boolean = true) {
        stop()
        this.channel = channel
        this.url = url
        this.tcp = forceTcp
        this.muted = muted
        label.text = name
        retries = 0
        if (muted) handler.postDelayed(retryRunnable, (channel % 16) * 55L) else startPlayer()
    }

    private var muted = true

    private fun startPlayer() {
        val u = url ?: return
        releasePlayer()
        showStatus(if (retries == 0) "Connecting…" else "Reconnecting… ($retries)")

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(500, 2000, 250, 500) // low latency for live CCTV
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()
        val renderers = DefaultRenderersFactory(context)
            .setEnableDecoderFallback(true)
        val p = ExoPlayer.Builder(context, renderers)
            .setLoadControl(loadControl)
            .build()
        if (muted) p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(androidx.media3.common.C.TRACK_TYPE_AUDIO, true)
            .build()
        p.volume = if (muted) 0f else 1f
        p.playWhenReady = true

        val source = RtspMediaSource.Factory()
            .setForceUseRtpTcp(tcp)
            .setTimeoutMs(8000)
            .createMediaSource(MediaItem.fromUri(u))
        p.setMediaSource(source)
        p.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                when (state) {
                    Player.STATE_READY -> { retries = 0; hideStatus() }
                    Player.STATE_BUFFERING -> if (status.visibility != View.VISIBLE) showStatus("Buffering…")
                    Player.STATE_ENDED -> scheduleRetry()
                    else -> {}
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                scheduleRetry()
            }
        })
        playerView.player = p
        player = p
        p.prepare()
    }

    private fun scheduleRetry() {
        retries++
        showStatus("Reconnecting… ($retries)")
        releasePlayer()
        handler.removeCallbacks(retryRunnable)
        // back-off: 2s, 4s, ... up to 15s
        handler.postDelayed(retryRunnable, (2000L * retries).coerceAtMost(15000L))
    }

    private fun releasePlayer() {
        playerView.player = null
        player?.release()
        player = null
    }

    fun stop() {
        handler.removeCallbacks(retryRunnable)
        releasePlayer()
    }

    fun showMessage(text: String) = showStatus(text)

    private fun showStatus(text: String) {
        status.text = text
        status.visibility = View.VISIBLE
    }

    private fun hideStatus() {
        status.visibility = View.GONE
    }

    override fun onDetachedFromWindow() {
        stop()
        super.onDetachedFromWindow()
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
