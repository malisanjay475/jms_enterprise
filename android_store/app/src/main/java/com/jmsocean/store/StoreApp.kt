package com.jmsocean.store

import android.app.Application
import com.jmsocean.store.data.Network
import com.jmsocean.store.data.NetworkWatcher
import com.jmsocean.store.data.Servers
import com.jmsocean.store.data.Session
import com.jmsocean.store.data.StoreRepo
import com.jmsocean.store.print.PrintDesk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** App entry and the few objects every screen shares. */
class StoreApp : Application() {
    lateinit var session: Session
        private set
    lateinit var repo: StoreRepo
        private set

    lateinit var desk: PrintDesk
        private set
    /** Saving and printing go on when the person opens another screen. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate() {
        super.onCreate()
        session = Session(this)
        Servers.init(this)
        Network.cookieJar.init(this)
        repo = StoreRepo(session)
        desk = PrintDesk(this, repo, session, scope)
        instance = this
        NetworkWatcher.start(this)
    }

    companion object {
        lateinit var instance: StoreApp
            private set
    }
}
