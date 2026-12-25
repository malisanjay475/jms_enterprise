package com.jmsocean.shifting.data

import com.jmsocean.shifting.data.remote.BoardJob
import com.jmsocean.shifting.data.remote.BoardMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex

data class BoardState(
    val machines: List<BoardMachine> = emptyList(),
    val loading: Boolean = false,
    /** Last refresh failed; [machines] still holds the previous numbers. */
    val error: String? = null,
    /** elapsedRealtime-style stamp of the last good load; 0 = never. */
    val loadedAt: Long = 0,
    /** "10:42" of the last good load. */
    val loadedClock: String = ""
) {
    fun job(planId: String): Pair<BoardMachine, BoardJob>? =
        machines.firstNotNullOfOrNull { m -> m.jobList.firstOrNull { it.planId == planId }?.let { m to it } }
}

/**
 * One copy of the machine board for the whole app. The old app loaded the job list and the
 * board separately on every screen and blanked them on reload; here the last numbers stay
 * on screen while a refresh runs, and two refreshes never run at once.
 */
class BoardStore(private val load: suspend (Int) -> Result<List<BoardMachine>>) {
    private val _state = MutableStateFlow(BoardState())
    val state: StateFlow<BoardState> = _state.asStateFlow()
    private val lock = Mutex()
    @Volatile private var again = false
    @Volatile private var generation = 0

    /** [force] = false skips the call when the numbers are under [FRESH_MS] old. */
    suspend fun refresh(force: Boolean = true) {
        if (!force && _state.value.error == null && _state.value.loadedAt > 0 &&
            System.currentTimeMillis() - _state.value.loadedAt < FRESH_MS
        ) return
        if (!lock.tryLock()) {
            // A save finished while an older refresh was running: run once more after it.
            if (force || _state.value.loadedAt == 0L) again = true
            return
        }
        try {
            do {
                again = false
                val gen = generation
                _state.update { it.copy(loading = true) }
                val result = load(3)
                if (gen != generation) continue // logged out / other factory meanwhile
                result
                    .onSuccess { list ->
                        _state.update {
                            BoardState(machines = list, loadedAt = System.currentTimeMillis(), loadedClock = ShiftClock.nowClock())
                        }
                    }
                    .onFailure { e -> _state.update { it.copy(loading = false, error = e.message ?: "Could not load the machines") } }
            } while (again)
        } finally {
            _state.update { it.copy(loading = false) }
            lock.unlock()
        }
    }

    fun clear() {
        generation++
        _state.value = BoardState()
    }

    companion object {
        const val FRESH_MS = 45_000L
    }
}
