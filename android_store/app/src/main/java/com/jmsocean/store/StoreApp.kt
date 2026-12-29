package com.jmsocean.store

import android.app.Application
import com.jmsocean.store.data.Item
import com.jmsocean.store.data.Kind
import com.jmsocean.store.data.Network
import com.jmsocean.store.data.NetworkWatcher
import com.jmsocean.store.data.Servers
import com.jmsocean.store.data.Session
import com.jmsocean.store.data.StoreRepo
import com.jmsocean.store.print.PrintDesk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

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

    /** Puts an item on the list of [kind], or finds its line. An outward or reinward by label then asks what the label stands for. */
    fun put(kind: Kind, x: Item, scanned: Boolean, label: String) {
        val d = repo.drafts.getValue(kind)
        if (d.locked) return
        val l = d.add(x, scanned, label, repo.factory.value?.or_prefix.orEmpty(), repo.stock.value)
        if (!l.labelRead && l.lookup?.isActive != true) l.lookup = scope.launch { repo.orderOfLabel(d, l) }
    }

    companion object {
        lateinit var instance: StoreApp
            private set
    }
}
