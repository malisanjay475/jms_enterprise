package com.jmsocean.chat.call

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.jmsocean.chat.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/** Ringing (full-screen when locked), ongoing-call and missed-call notifications. */
object CallNotifications {
    const val CHANNEL_RING = "calls_ring"
    // "calls_ongoing" was IMPORTANCE_LOW: Android tucked it away as a silent notification, so a
    // connected call was easy to lose once you left the call screen. A channel's importance
    // cannot be raised after it exists, hence a new id; the old one is deleted.
    private const val OLD_CHANNEL_ONGOING = "calls_ongoing"
    const val CHANNEL_ONGOING = "calls_active"
    const val CHANNEL_MISSED = "calls_missed"
    const val ONGOING_ID = 7001
    const val EXTRA_CALL = "call_id"
    const val EXTRA_CALLER = "caller"
    const val EXTRA_ACCEPT = "accept"

    /** A call push older than this is not rung any more: the caller gave up (server rings 45 s). */
    const val STALE_CALL_MS = 40_000L

    fun ensureChannels(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_RING, "Incoming calls", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            )
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 800, 600, 800, 600, 800)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        })
        runCatching { nm.deleteNotificationChannel(OLD_CHANNEL_ONGOING) }
        nm.createNotificationChannel(NotificationChannel(CHANNEL_ONGOING, "Ongoing call", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Shows while you are on a call, with Hang up"
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_MISSED, "Missed calls", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "A call you did not answer"
            enableVibration(true)
        })
    }

    private fun id(callId: String) = 8000 + (callId.hashCode() and 0xfff)
    private fun missedId(callId: String) = 9000 + (callId.hashCode() and 0xfff)

    private fun canNotify(ctx: Context) = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    /**
     * Android 14+: the "full-screen incoming call" permission. Without it a call over the
     * lock screen only shows as a small banner. True when it is missing and worth asking for.
     */
    fun needsFullScreenPermission(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < 34) return false
        return runCatching { !ctx.getSystemService(NotificationManager::class.java).canUseFullScreenIntent() }.getOrDefault(false)
    }

    fun openFullScreenSettings(ctx: Context) {
        if (Build.VERSION.SDK_INT < 34) return
        val i = Intent(android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, android.net.Uri.parse("package:${ctx.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { ctx.startActivity(i) }.onFailure {
            runCatching {
                ctx.startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, ctx.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
        }
    }

    // Calls already rung on this phone: push and the live stream can both bring the same call.
    private val seen = java.util.Collections.synchronizedSet(LinkedHashSet<String>())

    /**
     * Someone is calling (from Firebase push or the app's live stream). [sentAt] is when the
     * server sent it (0 = unknown): a call that arrives late is shown as missed, not rung.
     */
    fun onIncoming(ctx: Context, callId: String, caller: String, sentAt: Long = 0, photo: android.graphics.Bitmap? = null) {
        if (sentAt > 0 && System.currentTimeMillis() - sentAt > STALE_CALL_MS) {
            showMissed(ctx, callId, caller)
            return
        }
        if (!seen.add(callId)) return
        synchronized(seen) { while (seen.size > 20) seen.remove(seen.first()) }
        if (CallEngine.busy || GroupCallEngine.active) return // already on a call; the server marks it missed
        CallEngine.ringing(callId, caller)
        showIncoming(ctx, callId, caller, photo)
        // App on screen: open the call screen straight away (a banner alone is easy to miss).
        if (com.jmsocean.chat.push.Notifier.appInFront) runCatching {
            ctx.startActivity(Intent(ctx, CallActivity::class.java)
                .putExtra(EXTRA_CALL, callId).putExtra(EXTRA_CALLER, caller)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        }
    }

    /** The call ended on the other side (push or live stream). Missed = we never answered. */
    fun onEnded(ctx: Context, callId: String, reason: String, caller: String?) {
        cancelIncoming(ctx, callId)
        val s = CallEngine.state.value
        val answered = s.callId == callId && s.phase in setOf(CallState.Phase.CONNECTING, CallState.Phase.ACTIVE)
        val ringingHere = s.callId == callId && s.phase == CallState.Phase.RINGING
        CallEngine.remoteEnded(callId, reason)
        if (reason == "missed" && !answered && (ringingHere || seen.contains(callId) || s.callId != callId)) {
            showMissed(ctx, callId, caller ?: s.peer.ifBlank { "Someone" })
        }
    }

    fun showMissed(ctx: Context, callId: String, caller: String) {
        if (!canNotify(ctx) || caller.isBlank()) return
        ensureChannels(ctx)
        val open = PendingIntent.getActivity(
            ctx, missedId(callId),
            Intent(ctx, com.jmsocean.chat.MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val callBack = PendingIntent.getActivity(
            ctx, missedId(callId) + 1,
            Intent(ctx, CallActivity::class.java).putExtra(CallActivity.EXTRA_PEER, caller).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val n = NotificationCompat.Builder(ctx, CHANNEL_MISSED)
            .setSmallIcon(R.drawable.ic_stat_chat)
            .setColor(0xFFE53935.toInt())
            .setContentTitle("Missed voice call")
            .setContentText(caller)
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setWhen(System.currentTimeMillis()).setShowWhen(true)
            .setContentIntent(open)
            .addAction(android.R.drawable.ic_menu_call, "Call back", callBack)
            .build()
        runCatching { NotificationManagerCompat.from(ctx).notify(missedId(callId), n) }
    }

    fun showIncoming(ctx: Context, callId: String, caller: String, photo: android.graphics.Bitmap? = null) {
        if (!canNotify(ctx)) return
        ensureChannels(ctx)
        fun activity(accept: Boolean, req: Int) = PendingIntent.getActivity(
            ctx, req,
            Intent(ctx, CallActivity::class.java)
                .putExtra(EXTRA_CALL, callId).putExtra(EXTRA_CALLER, caller).putExtra(EXTRA_ACCEPT, accept)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val decline = PendingIntent.getBroadcast(
            ctx, id(callId) + 1,
            Intent(ctx, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_DECLINE).putExtra(EXTRA_CALL, callId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val person = androidx.core.app.Person.Builder()
            .setName(caller.ifBlank { "JMS Chat" })
            .setImportant(true)
            .apply { photo?.let { setIcon(androidx.core.graphics.drawable.IconCompat.createWithBitmap(it)) } }
            .build()
        val n = NotificationCompat.Builder(ctx, CHANNEL_RING)
            .setSmallIcon(R.drawable.ic_stat_chat)
            .setContentTitle(caller)
            .setContentText("Incoming voice call · JMS Chat")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setTimeoutAfter(50_000)
            .setFullScreenIntent(activity(false, id(callId) + 2), true)
            .setContentIntent(activity(false, id(callId) + 3))
            // Phone-style card with big red Decline / green Answer buttons (Android 12+; older
            // Android shows the same two buttons as normal actions).
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, activity(true, id(callId) + 4)))
            .build()
        n.flags = n.flags or android.app.Notification.FLAG_INSISTENT // ring until answered
        runCatching { NotificationManagerCompat.from(ctx).notify(id(callId), n) }
    }

    fun cancelIncoming(ctx: Context, callId: String) {
        NotificationManagerCompat.from(ctx).cancel(id(callId))
    }

    /** Someone started a group call: a normal (not ringing) notification with Join. */
    fun showGroupInvite(ctx: Context, roomId: String, convId: String, title: String, caller: String) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        ensureChannels(ctx)
        val join = PendingIntent.getActivity(
            ctx, id(roomId) + 5,
            GroupCallActivity.intent(ctx, convId, title),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val n = NotificationCompat.Builder(ctx, CHANNEL_RING)
            .setSmallIcon(R.drawable.ic_stat_chat)
            .setContentTitle(title)
            .setContentText("📞 $caller started a group call")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setTimeoutAfter(60_000)
            .setContentIntent(join)
            .addAction(android.R.drawable.ic_menu_call, "Join", join)
            .build()
        NotificationManagerCompat.from(ctx).notify(id(roomId), n)
    }

    fun cancelGroupInvite(ctx: Context, roomId: String) {
        NotificationManagerCompat.from(ctx).cancel(id(roomId))
    }
}

/** Decline / Hang up buttons on call notifications. */
class CallActionReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
            ACTION_DECLINE -> {
                val id = intent.getStringExtra(CallNotifications.EXTRA_CALL) ?: return
                CallNotifications.cancelIncoming(ctx, id)
                if (CallEngine.state.value.callId == id) CallEngine.decline(ctx)
                else {
                    val pending = goAsync()
                    CoroutineScope(Dispatchers.IO).launch {
                        try { runCatching { com.jmsocean.chat.data.Api.callAction(id, "decline") } } finally { pending.finish() }
                    }
                }
            }
            ACTION_END -> if (GroupCallEngine.active) GroupCallEngine.leave() else CallEngine.hangUp()
        }
    }

    companion object {
        const val ACTION_DECLINE = "com.jmsocean.chat.CALL_DECLINE"
        const val ACTION_END = "com.jmsocean.chat.CALL_END"
    }
}
