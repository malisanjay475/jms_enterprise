package com.jmsocean.chat.data

import android.content.Context
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Direct (APK) build: Google Play's in-app update does not apply here; this build updates
 * itself from the server through [Updater]. Same shape as the Play copy, does nothing.
 */
object PlayUpdate {
    val offerUpdate = MutableStateFlow(false)
    val offerRestart = MutableStateFlow(false)

    @Suppress("UNUSED_PARAMETER")
    suspend fun refresh(ctx: Context) {}

    fun later() {}

    fun laterRestart() {}

    @Suppress("UNUSED_PARAMETER")
    fun start(launcher: ActivityResultLauncher<IntentSenderRequest>): Boolean = false

    @Suppress("UNUSED_PARAMETER")
    fun complete(onFail: () -> Unit) {}
}
