package com.jmsocean.shifting.ui.job

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.jmsocean.shifting.ShiftingApp
import com.jmsocean.shifting.data.NetworkWatcher
import com.jmsocean.shifting.data.UnconfirmedSaveException
import com.jmsocean.shifting.data.remote.Availability
import com.jmsocean.shifting.ui.common.Amount
import com.jmsocean.shifting.ui.common.Notice
import com.jmsocean.shifting.ui.common.blockText
import com.jmsocean.shifting.ui.common.blockTitle
import com.jmsocean.shifting.ui.common.packText
import com.jmsocean.shifting.ui.common.qty
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A manual shift sent to the server whose answer never came. */
data class Unconfirmed(val before: Availability, val quantity: Int, val location: String, val done: Notice)

data class JobUiState(
    /** Known from the Floor list, shown while the job loads. */
    val machine: String = "",
    val title: String = "",
    val loading: Boolean = true,
    val error: String? = null,
    val job: Availability? = null,
    val locations: List<String> = emptyList(),
    val locationsError: String? = null,
    val location: String = "",
    val colour: String = "",
    val amount: Amount = Amount(),
    val saving: Boolean = false,
    val notice: Notice? = null,
    val unconfirmed: Unconfirmed? = null,
    val closing: Boolean = false,
    val closeReason: String = ""
) {
    /** Most that can be shifted now: of the picked colour, else of the whole job. */
    val max: Int get() = job?.let { a -> a.colourNamed(colour)?.let { a.colourMax(it) } ?: a.maxShiftQty }?.toInt() ?: 0

    val needsColour: Boolean get() = job != null && job.shiftColours.size > 1 && job.colourNamed(colour) == null

    val canEnter: Boolean get() = job != null && job.hasSfgStd && job.produced > 0 && job.maxShiftQty >= 1 && job.closure == null

    /** What is still missing before Shift can be pressed; null = ready. */
    val missing: String?
        get() = when {
            job == null -> "Loading the job…"
            needsColour -> "Pick the colour first"
            location.isBlank() -> "Pick Send to first"
            amount.count <= 0 -> "Enter packs, pieces or kg"
            amount.count > max -> "Only ${qty(max)} pcs can be shifted"
            else -> null
        }
}

class JobViewModel(saved: SavedStateHandle) : ViewModel() {
    private val app = ShiftingApp.instance
    private val repo = app.repository
    private val planId: String = saved.get<String>("planId").orEmpty()

    private val _state = MutableStateFlow(
        repo.board.state.value.job(planId).let { hit ->
            JobUiState(machine = hit?.first?.machine.orEmpty(), title = hit?.second?.title.orEmpty(), location = app.session.lastLocation)
        }
    )
    val state: StateFlow<JobUiState> = _state.asStateFlow()

    private val _beep = MutableSharedFlow<Boolean>(extraBufferCapacity = 2)
    val beep = _beep.asSharedFlow()

    init {
        load()
        loadLocations()
        NetworkWatcher.onNetworkBack(viewModelScope) {
            if (_state.value.error != null) load()
            if (_state.value.locations.isEmpty()) loadLocations()
            if (_state.value.unconfirmed != null) checkSaved()
        }
    }

    fun load() {
        viewModelScope.launch { reload() }
    }

    private suspend fun reload() {
        _state.update { it.copy(loading = true, error = null) }
        repo.availability(planId)
            .onSuccess { a ->
                _state.update {
                    it.copy(loading = false, job = a, machine = a.machine, title = a.itemName.ifBlank { a.mouldName }, colour = a.defaultColour(it.colour))
                }
            }
            .onFailure { e -> _state.update { it.copy(loading = false, error = e.message ?: "Could not load the job.") } }
    }

    fun loadLocations() {
        viewModelScope.launch {
            _state.update { it.copy(locationsError = null) }
            repo.locations()
                .onSuccess { list -> _state.update { s -> s.copy(locations = list, location = list.firstOrNull { it.equals(s.location, true) }.orEmpty()) } }
                .onFailure { e -> _state.update { it.copy(locationsError = e.message ?: "Could not load the destinations.") } }
        }
    }

    fun setLocation(l: String) {
        app.session.lastLocation = l
        _state.update { it.copy(location = l, notice = null) }
    }

    fun setColour(c: String) = _state.update { it.copy(colour = c, notice = null) }
    fun setAmount(a: Amount) = _state.update { it.copy(amount = a, notice = null) }

    fun shift() {
        val s = _state.value
        val a = s.job ?: return
        if (s.missing != null || s.saving || s.unconfirmed != null || !s.canEnter) return
        val q = s.amount.count
        val colour = a.colourNamed(s.colour)?.colour
        val packs = packText(q.toDouble(), a.sfgStd, a.packName)
        val done = Notice(true, "${qty(q)} pcs${colour?.let { " $it" }.orEmpty()} to ${s.location}" + if (packs.isBlank()) "" else "\n$packs")
        _state.update { it.copy(saving = true, notice = null) }
        viewModelScope.launch {
            repo.manualShift(a, q, s.location, s.amount.weight, colour)
                .onSuccess { saved(done) }
                .onFailure { e ->
                    _beep.tryEmit(false)
                    val msg = e.message ?: "The shift was not saved."
                    _state.update {
                        if (e is UnconfirmedSaveException) it.copy(
                            saving = false, unconfirmed = Unconfirmed(a, q, s.location, done), notice = Notice(false, msg, "NOT CONFIRMED")
                        ) else it.copy(saving = false, notice = Notice(false, blockText(msg), blockTitle(msg)))
                    }
                }
        }
    }

    private suspend fun saved(done: Notice) {
        _beep.tryEmit(true)
        _state.update { it.copy(saving = false, unconfirmed = null, amount = Amount(), notice = done) }
        viewModelScope.launch { repo.board.refresh() }
        reload()
    }

    /** Asks the server whether the unanswered shift is there. Entry stays locked until it is known. */
    fun checkSaved() {
        val u = _state.value.unconfirmed ?: return
        if (_state.value.saving) return
        _state.update { it.copy(saving = true) }
        viewModelScope.launch {
            when (repo.wasSaved(u.before, u.quantity, u.location)) {
                true -> saved(u.done)
                false -> {
                    _state.update { it.copy(saving = false, unconfirmed = null, notice = Notice(false, "The shift was not saved. Press Shift again.")) }
                    reload()
                }
                null -> _state.update { it.copy(saving = false) }
            }
        }
    }

    fun openClose(open: Boolean) = _state.update { it.copy(closing = open, closeReason = "", notice = null) }
    fun setCloseReason(v: String) = _state.update { it.copy(closeReason = v.take(200)) }

    /** Close shifting of this PPC-completed job (or with [reopen], put it back on the list). */
    fun closeShifting(reopen: Boolean = false) {
        val s = _state.value
        if (s.saving || (!reopen && s.closeReason.isBlank())) return
        _state.update { it.copy(saving = true, notice = null) }
        viewModelScope.launch {
            repo.closeShifting(s.job?.planId?.ifBlank { null } ?: planId, s.closeReason, reopen)
                .onSuccess {
                    _state.update { it.copy(closing = false, closeReason = "") }
                    saved(Notice(true, if (reopen) "Shifting is open again for this job." else "Shifting is closed for this job."))
                }
                .onFailure { e ->
                    _beep.tryEmit(false)
                    _state.update { it.copy(saving = false, notice = Notice(false, e.message ?: "Could not save.")) }
                }
        }
    }
}
