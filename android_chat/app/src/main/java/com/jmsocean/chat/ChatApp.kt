package com.jmsocean.chat

import android.app.Application
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.jmsocean.chat.data.Live
import com.jmsocean.chat.data.Session
import com.jmsocean.chat.push.Notifier
import com.jmsocean.chat.push.Push
import kotlinx.coroutines.launch

class ChatApp : Application() {
    override fun onCreate() {
        super.onCreate()
        com.jmsocean.chat.data.CrashNote.install(this)
        Session.init(this)
        com.jmsocean.chat.data.AppLock.init(this)
        Notifier.ensureChannel(this)
        com.jmsocean.chat.call.CallNotifications.ensureChannels(this)
        Push.init(this)
        // Calls also come over the live stream while the app is open: ring at once even when
        // the Firebase push is slow. CallNotifications drops the copy that arrives second.
        kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Main).launch {
            Live.events.collect { ev ->
                val id = ev.call_id ?: return@collect
                runCatching {
                    when (ev.type) {
                        "call" -> com.jmsocean.chat.call.CallNotifications.onIncoming(this@ChatApp, id, ev.caller ?: "Someone")
                        "call_end" -> com.jmsocean.chat.call.CallNotifications.onEnded(this@ChatApp, id, ev.reason ?: "ended", ev.caller)
                    }
                }
            }
        }
        // Live stream only while the app is on screen; push covers the rest.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                com.jmsocean.chat.data.AppLock.onForeground()
                Notifier.appInFront = true
                Live.start()
            }

            override fun onStop(owner: LifecycleOwner) {
                com.jmsocean.chat.data.AppLock.onBackground()
                Notifier.appInFront = false
                Live.stop()
            }
        })
    }
}
