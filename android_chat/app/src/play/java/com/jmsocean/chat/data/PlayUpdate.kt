package com.jmsocean.chat.data

import android.content.Context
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
 * is downloaded, [downloaded] turns true and [complete] restarts the app on the new version.
 * The direct (APK) build has its own self-updater and a no-op copy of this object.
 */
object PlayUpdate {
    private var manager: AppUpdateManager? = null
    private var info: AppUpdateInfo? = null

    /** True once Play has downloaded the update and only the restart is left. */
    val downloaded = MutableStateFlow(false)

    private val listener = InstallStateUpdatedListener { s ->
        if (s.installStatus() == InstallStatus.DOWNLOADED) downloaded.value = true
    }

    private fun manager(ctx: Context): AppUpdateManager =
        manager ?: AppUpdateManagerFactory.create(ctx.applicationContext).also {
            it.registerListener(listener)
            manager = it
        }

    /** True when Play has a newer version this phone can install. Never throws. */
    suspend fun check(ctx: Context): Boolean = runCatching {
        val i = manager(ctx).appUpdateInfo.await()
        if (i.installStatus() == InstallStatus.DOWNLOADED) {
            downloaded.value = true
            return@runCatching false
        }
        info = i
        i.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE &&
            i.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)
    }.getOrDefault(false)

    /** Opens Play's own update sheet; Play then downloads in the background. */
    fun start(launcher: ActivityResultLauncher<IntentSenderRequest>): Boolean = runCatching {
        val m = manager ?: return@runCatching false
        val i = info ?: return@runCatching false
        m.startUpdateFlowForResult(i, launcher, AppUpdateOptions.defaultOptions(AppUpdateType.FLEXIBLE))
    }.getOrDefault(false)

    /** Installs the downloaded update; Play restarts the app. */
    fun complete() {
        runCatching { manager?.completeUpdate() }
    }
}
