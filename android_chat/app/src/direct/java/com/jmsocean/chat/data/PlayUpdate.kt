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
    val downloaded = MutableStateFlow(false)

    @Suppress("UNUSED_PARAMETER")
    suspend fun check(ctx: Context): Boolean = false

    @Suppress("UNUSED_PARAMETER")
    fun start(launcher: ActivityResultLauncher<IntentSenderRequest>): Boolean = false

    fun complete() {}
}
