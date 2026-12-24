package com.jmsocean.qc

import android.app.Application
import com.jmsocean.qc.data.FactoryServer
import coil.ImageLoader
import coil.ImageLoaderFactory
import com.jmsocean.qc.data.OfflineQueue
import com.jmsocean.qc.data.PhotoShrink
import com.jmsocean.qc.data.QcRepository
import com.jmsocean.qc.data.SessionStore
import com.jmsocean.qc.data.SyncManager
import com.jmsocean.qc.data.remote.Network
import kotlin.concurrent.thread

/**
 * App entry + tiny service locator. Hilt replaces this in a later phase;
 * for the first slice, manual singletons keep the build simple and green.
 */
class QcApp : Application(), ImageLoaderFactory {

    lateinit var session: SessionStore
        private set
    lateinit var repository: QcRepository
        private set

    override fun onCreate() {
        super.onCreate()
        // Factory first: it decides which server the saved login session belongs to.
        session = SessionStore(this)
        FactoryServer.init(this, alreadyLoggedIn = session.isLoggedIn)
        // Reload the saved login session before anything talks to the server.
        Network.cookieJar.init(this)
        com.jmsocean.qc.data.NetworkWatcher.start(this)
        repository = QcRepository(session)
        instance = this

        // Offline queue: load persisted writes and try to sync any backlog.
        OfflineQueue.init(this)
        SyncManager.refreshCount()
        SyncManager.drain()
        thread(isDaemon = true) { runCatching { PhotoShrink.cleanOld(this) } }
    }

    /** Server photos use the app's own connection, so they carry the login session. */
    override fun newImageLoader(): ImageLoader =
        ImageLoader.Builder(this).okHttpClient { Network.imageClient }.build()

    companion object {
        lateinit var instance: QcApp
            private set
    }
}
