package com.jmsocean.shifting.data

import android.content.Context
import com.jmsocean.shifting.data.remote.AppVersion
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

data class UpdateState(
    val available: AppVersion? = null,
    val hidden: Boolean = false,
    val checking: Boolean = false,
    val downloading: Boolean = false,
    /** Answer to a "Check for update" tap. */
    val note: String? = null,
    val error: String? = null
)

/**
 * App update shown on every screen. Checked at start and again when the app is opened
 * after [EVERY_MS] (it used to be checked once per app start, so a phone that kept the
 * app open never heard of a new version).
 */
object UpdateManager {
    private const val EVERY_MS = 30 * 60_000L
    private val _state = MutableStateFlow(UpdateState())
    val state: StateFlow<UpdateState> = _state.asStateFlow()
    private var checkedAt = 0L

    suspend fun check(byHand: Boolean = false) {
        val now = System.currentTimeMillis()
        if (_state.value.checking || (!byHand && now - checkedAt < EVERY_MS)) return
        checkedAt = now
        _state.update { it.copy(checking = true, note = null, error = null) }
        val v = AppUpdater.checkForUpdate()
        _state.update {
            it.copy(
                checking = false, available = v ?: it.available, hidden = false,
                note = if (byHand && v == null && it.available == null) "No newer version on this factory server." else null
            )
        }
    }

    suspend fun install(ctx: Context) {
        val v = _state.value.available ?: return
        if (_state.value.downloading) return
        _state.update { it.copy(downloading = true, error = null) }
        val apk = AppUpdater.download(ctx, v)
        _state.update { it.copy(downloading = false, error = if (apk == null) "Download failed. Check the factory Wi-Fi and try again." else null) }
        if (apk != null) runCatching { AppUpdater.install(ctx, apk) }
            .onFailure { _state.update { it.copy(error = "The phone did not open the installer.") } }
    }

    fun later() = _state.update { it.copy(hidden = true) }
}
