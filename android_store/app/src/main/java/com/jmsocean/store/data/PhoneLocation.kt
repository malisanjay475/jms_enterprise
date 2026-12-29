package com.jmsocean.store.data

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/** One position for the login on the main server, which lets most users in only inside the factory. */
object PhoneLocation {
    fun allowed(ctx: Context) = listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        .any { ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED }

    @SuppressLint("MissingPermission")
    suspend fun now(ctx: Context): Location? {
        if (!allowed(ctx)) return null
        val lm = ctx.getSystemService(LocationManager::class.java) ?: return null
        val on = lm.getProviders(true)
        // "fused" is there from Android 12; the network position works inside a building, GPS often does not
        for (p in listOf("fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).filter { it in on }) {
            val hit = withTimeoutOrNull(9000) {
                suspendCancellableCoroutine { c ->
                    runCatching { LocationManagerCompat.getCurrentLocation(lm, p, null as androidx.core.os.CancellationSignal?, ContextCompat.getMainExecutor(ctx)) { if (c.isActive) c.resume(it) } }
                        .onFailure { if (c.isActive) c.resume(null) }
                }
            }
            if (hit != null) return hit
        }
        return null
    }
}
