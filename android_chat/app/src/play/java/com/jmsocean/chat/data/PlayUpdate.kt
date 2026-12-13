package com.jmsocean.chat.data

import android.content.Context
import android.os.SystemClock
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.tasks.await

/**
 * Google Play build: tells the user when Play has a newer JMS Chat (Google's in-app update,
 * flexible flow). Play downloads it in the background while the app keeps working; once it
 * is downloaded the app offers Restart, and [complete] installs it.
 *
 * [refresh] runs every time the app comes to the front, so a check that failed offline, or a
 * release that came out while the app was in the background, is still picked up, and a
 * downloaded update is offered again after "Later".
 * The direct (APK) build has its own self-updater and a no-op copy of this object.
 */
object PlayUpdate {
    private var manager: AppUpdateManager? = null
    private var info: AppUpdateInfo? = null
    private var snoozedUntil = 0L

    /** Show "Update available". */
    val offerUpdate = MutableStateFlow(false)

    /** Show "Update ready - Restart" (Play has downloaded the update). */
    val offerRestart = MutableStateFlow(false)

    private val listener = InstallStateUpdatedListener { s ->
        if (s.installStatus() == InstallStatus.DOWNLOADED) {
            offerUpdate.value = false
            offerRestart.value = true
        }
    }

    private fun manager(ctx: Context): AppUpdateManager =
        manager ?: AppUpdateManagerFactory.create(ctx.applicationContext).also {
            it.registerListener(listener)
            manager = it
        }

    /** Asks Play for the current state. Never throws; offline just means no box. */
    suspend fun refresh(ctx: Context) {
        runCatching {
            val i = manager(ctx).appUpdateInfo.await()
            info = i
            if (i.installStatus() == InstallStatus.DOWNLOADED) {
                offerUpdate.value = false
                offerRestart.value = true
                return
            }
            val canUpdate = i.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE &&
                i.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)
            offerUpdate.value = canUpdate && SystemClock.elapsedRealtime() >= snoozedUntil
        }
    }

    /** "Later" on Update available: ask again after a few hours (or when the app is next started). */
    fun later() {
        offerUpdate.value = false
        snoozedUntil = SystemClock.elapsedRealtime() + SNOOZE_MS
    }

    /** "Later" on Update ready: offered again next time the app comes to the front. */
    fun laterRestart() {
        offerRestart.value = false
    }

    /** Opens Play's own update sheet; Play then downloads in the background. */
    fun start(launcher: ActivityResultLauncher<IntentSenderRequest>): Boolean {
        offerUpdate.value = false
        return runCatching {
            val m = manager ?: return@runCatching false
            val i = info ?: return@runCatching false
            m.startUpdateFlowForResult(i, launcher, AppUpdateOptions.defaultOptions(AppUpdateType.FLEXIBLE))
        }.getOrDefault(false)
    }

    /** Installs the downloaded update; Play restarts the app. [onFail] runs if Play cannot. */
    fun complete(onFail: () -> Unit) {
        val m = manager ?: return onFail()
        runCatching {
            m.completeUpdate().addOnFailureListener {
                offerRestart.value = true
                onFail()
            }
        }.onFailure { onFail() }
    }

    private const val SNOOZE_MS = 6 * 60 * 60 * 1000L
}
