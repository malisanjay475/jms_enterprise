package com.jmsocean.chat.call

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.jmsocean.chat.R

/**
 * Keeps the microphone and the call alive while the app is in the background.
 *
 * Android closes the whole app if a service started with startForegroundService() is
 * stopped before it calls startForeground(). A call that fails in its first second used
 * to do exactly that, so start/stop go through [pending] / [stopAsked]: a stop that comes
 * too early is remembered and done right after startForeground().
 */
class CallService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        CallNotifications.ensureChannels(this)
        val type = if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        val ok = runCatching { ServiceCompat.startForeground(this, CallNotifications.ONGOING_ID, ongoing(this), type) }
            .onFailure { Log.e("JMSCall", "startForeground failed", it) }
            .isSuccess
        val keep = synchronized(lock) {
            pending = false
            val k = ok && !stopAsked
            stopAsked = false
            if (k) instance = this
            k
        }
        if (!keep) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        synchronized(lock) { if (instance === this) instance = null }
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    companion object {
        private val lock = Any()
        private var instance: CallService? = null // running and in the foreground
        private var pending = false               // start sent, startForeground() not done yet
        private var stopAsked = false             // stop() came while pending

        @SuppressLint("MissingPermission") // notify() without the permission is simply not shown
        fun start(ctx: Context) {
            // A microphone service without the microphone permission is refused by Android 14+,
            // and that refusal closes the app. The call screen asks for it first; never start without it.
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
            synchronized(lock) {
                stopAsked = false
                val running = instance
                if (running != null) {
                    // Already in the foreground: only refresh the notification (who the call is with).
                    runCatching { NotificationManagerCompat.from(ctx).notify(CallNotifications.ONGOING_ID, ongoing(running)) }
                    return
                }
                if (pending) return
                pending = runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, CallService::class.java)) }
                    .onFailure { Log.e("JMSCall", "could not start the call service", it) }
                    .isSuccess
            }
        }

        fun stop(@Suppress("UNUSED_PARAMETER") ctx: Context) {
            val s = synchronized(lock) {
                if (pending) stopAsked = true
                instance.also { instance = null }
            }
            s?.let { runCatching { it.stopSelf() } }
        }

        private fun ongoing(ctx: Context): Notification {
            val s = CallEngine.state.value
            val group = GroupCallEngine.state.value.takeIf { GroupCallEngine.active }
            val open = PendingIntent.getActivity(
                ctx, 1, Intent(ctx, if (group != null) GroupCallActivity::class.java else CallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            val end = PendingIntent.getBroadcast(
                ctx, 2, Intent(ctx, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_END),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            return NotificationCompat.Builder(ctx, CallNotifications.CHANNEL_ONGOING)
                .setSmallIcon(R.drawable.ic_stat_chat)
                .setContentTitle(group?.title ?: s.peer.ifBlank { "JMS Chat" })
                .setContentText(if (group != null) "Group call" else "Voice call")
                .setOngoing(true)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setContentIntent(open)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Hang up", end)
                .setUsesChronometer(true)
                .build()
        }
    }
}
