package com.jmsocean.qc.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * Emits each time the phone gets a working network back (e.g. factory Wi-Fi
 * reconnects after roaming or sleep), so screens showing a connection error
 * can reload on their own. Android also reports every change of Wi-Fi signal
 * strength; those count at most once in 30 seconds, or a walk past an access point
 * keeps reloading the screens.
 */
object NetworkWatcher {
    private val _back = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val networkBack: SharedFlow<Unit> = _back.asSharedFlow()

    /** Run [action] (debounced) in [scope] every time the network comes back. */
    @OptIn(kotlinx.coroutines.FlowPreview::class)
    fun onNetworkBack(scope: CoroutineScope, action: () -> Unit) {
        scope.launch { networkBack.debounce(1500).collect { action() } }
    }

    fun start(context: Context) {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            private var current: Network? = null
            private var lastEmit = 0L

            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return
                val now = android.os.SystemClock.elapsedRealtime()
                if (network == current && now - lastEmit < 30_000) return
                // Connections opened on the old network are dead; using one means a long wait.
                if (network != current) com.jmsocean.qc.data.remote.Network.dropIdleConnections()
                current = network
                lastEmit = now
                _back.tryEmit(Unit)
            }

            override fun onLost(network: Network) {
                if (network == current) current = null
            }
        })
    }
}
