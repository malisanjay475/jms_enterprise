package com.jmsocean.qc.ui.queue

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.jmsocean.qc.QcApp
import com.jmsocean.qc.data.AppUpdater
import com.jmsocean.qc.data.SyncManager
import com.jmsocean.qc.data.remote.AppVersion
import com.jmsocean.qc.data.remote.QueueJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.debounce

data class QueueUiState(
    val line: String = "",
    val machines: List<String> = emptyList(),
    val selectedMachine: String? = null,
    val jobs: List<QueueJob> = emptyList(),
    val loadingMachines: Boolean = false,
    val loadingJobs: Boolean = false,
    val error: String? = null,
    val fpaDonePlanIds: Set<String> = emptySet(),
    // self-updater
    val update: AppVersion? = null,
    val downloadingUpdate: Boolean = false,
    val updateError: String? = null
)

@OptIn(kotlinx.coroutines.FlowPreview::class)
class QueueViewModel : ViewModel() {
    private val repo = QcApp.instance.repository
    private val session = QcApp.instance.session

    private val _state = MutableStateFlow(QueueUiState(line = session.line))
    val state: StateFlow<QueueUiState> = _state.asStateFlow()

    /** Count of writes waiting to sync (offline backlog). */
    val pendingSync: StateFlow<Int> = SyncManager.pending

    private var jobsCall: kotlinx.coroutines.Job? = null

    init {
        loadMachines()
        checkForUpdate()
        SyncManager.drain()
        // Wi-Fi back after a drop: reload by itself if the screen shows an error,
        // and push any entries saved offline.
        viewModelScope.launch {
            com.jmsocean.qc.data.NetworkWatcher.networkBack
                .debounce(1500)
                .collect {
                    val s = _state.value
                    if (s.error != null && !s.loadingMachines && !s.loadingJobs) {
                        if (s.machines.isEmpty()) loadMachines() else loadJobs()
                    }
                    SyncManager.drain()
                }
        }
    }

    fun syncNow() = SyncManager.drain()

    private fun checkForUpdate() {
        viewModelScope.launch {
            val v = AppUpdater.checkForUpdate()
            if (v != null) _state.update { it.copy(update = v) }
        }
    }

    /** Download the newer APK and hand it to the system installer. */
    fun installUpdate(ctx: Context) {
        val v = _state.value.update ?: return
        _state.update { it.copy(downloadingUpdate = true, updateError = null) }
        viewModelScope.launch {
            val apk = AppUpdater.download(ctx, v)
            if (apk != null) {
                _state.update { it.copy(downloadingUpdate = false) }
                AppUpdater.install(ctx, apk)
            } else {
                _state.update {
                    it.copy(downloadingUpdate = false, updateError = "Download failed. Check the factory network.")
                }
            }
        }
    }

    fun dismissUpdate() = _state.update { it.copy(update = null) }

    fun loadMachines() {
        // Open on the list from last time; the fresh one is fetched behind it.
        val last = repo.lastMachines()
        _state.update { it.copy(loadingMachines = last.isEmpty(), machines = last, error = null) }
        last.firstOrNull()?.let { selectMachine(it) }
        viewModelScope.launch {
            repo.machines(fresh = true)
                .onSuccess { list ->
                    _state.update {
                        it.copy(loadingMachines = false, machines = list)
                    }
                    if (_state.value.selectedMachine !in list) list.firstOrNull()?.let { selectMachine(it) }
                }
                .onFailure { e ->
                    // With last time's list on screen, the job list shows its own error.
                    _state.update { it.copy(loadingMachines = false, error = if (it.machines.isEmpty()) e.message else it.error) }
                }
        }
    }

    fun selectMachine(machine: String) {
        session.machine = machine
        _state.update { it.copy(selectedMachine = machine) }
        loadJobs(machine)
    }

    /** Called when the supervisor taps FPA on a job — stashes it for the FPA screen. */
    fun openFpa(job: com.jmsocean.qc.data.remote.QueueJob) {
        QcApp.instance.repository.activeJob = job
    }

    fun loadJobs(machine: String? = null) {
        val target = machine ?: _state.value.selectedMachine ?: return
        // A slow answer for the machine picked before must not land on this one.
        jobsCall?.cancel()
        val last = repo.lastQueue(target).orEmpty()
        _state.update { it.copy(loadingJobs = true, error = null, jobs = last, fpaDonePlanIds = doneIn(last)) }
        jobsCall = viewModelScope.launch {
            val result = repo.queue(target)
            ensureActive()
            result
                .onSuccess { jobs ->
                    _state.update { it.copy(loadingJobs = false, jobs = jobs, fpaDonePlanIds = doneIn(jobs)) }
                    if (jobs.any { it.qc_fpa_done == null }) refreshFpaDone(jobs)
                }
                .onFailure { e -> _state.update { it.copy(loadingJobs = false, error = e.message) } }
        }
    }

    /** Plans whose FPA is approved, as sent with the queue. */
    private fun doneIn(jobs: List<QueueJob>): Set<String> =
        jobs.filter { it.qc_fpa_done == true }.mapNotNull { it.PlanID }.toSet()

    /** Factory server not updated yet: ask the FPA status of each job, as before. */
    private suspend fun refreshFpaDone(jobs: List<QueueJob>) = coroutineScope {
        val done = jobs.filter { !it.PlanID.isNullOrBlank() }.distinctBy { it.PlanID }.map { j ->
            async { j.PlanID!! to (repo.fpaStatus(j.PlanID, "", j.Machine ?: "").getOrDefault(false)) }
        }.awaitAll().filter { it.second }.map { it.first }.toSet()
        ensureActive()
        _state.update { it.copy(fpaDonePlanIds = done) }
    }

    fun logout() = repo.logout()
}
