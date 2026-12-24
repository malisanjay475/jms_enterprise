package com.jmsocean.qc.ui.verify

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.jmsocean.qc.QcApp
import com.jmsocean.qc.data.Ist
import com.jmsocean.qc.data.remote.ColourBalance
import com.jmsocean.qc.data.remote.QueueJob
import com.jmsocean.qc.data.remote.VerifySlot
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class VerifyUiState(
    val machine: String = "",
    val machines: List<String> = emptyList(),
    val jobContext: QueueJob? = null,
    val jobs: List<QueueJob> = emptyList(),
    val selectedJob: QueueJob? = null,
    val runningBalances: List<ColourBalance> = emptyList(),
    val date: String = Ist.productionDate(),
    val shift: String = Ist.productionShift(),
    val slots: List<VerifySlot> = emptyList(),
    val loading: Boolean = false,
    val error: String? = null,
    val busySlot: String? = null,   // entry key (see entryKey) currently submitting
    val message: String? = null,
    /** "Print labels?" after a Verify / Hold / Reject (or the card's Labels button). */
    val labelOffer: LabelOffer? = null
) {
    val pendingCount: Int get() = slots.count { !it.qc_verified }
}

/**
 * Labels for one checked entry: status OK / HOLD / REJECT, qty = pieces checked.
 * info comes from the server (dry run): how many labels the qty makes and how many the
 * plan still allows.
 */
data class LabelOffer(
    val slot: VerifySlot,
    val status: String,
    val qty: Int,
    val info: com.jmsocean.qc.data.remote.LabelPrintInfo? = null,
    val loading: Boolean = true,
    val sending: Boolean = false,
    val error: String? = null
)

class VerifyViewModel : ViewModel() {
    private val repo = QcApp.instance.repository
    private val session = QcApp.instance.session

    private val _state = MutableStateFlow(VerifyUiState(machine = session.machine))
    val state: StateFlow<VerifyUiState> = _state.asStateFlow()

    init {
        loadMachines()
        loadContext()
        load()
        // Wi-Fi back after a drop: reload whatever failed.
        com.jmsocean.qc.data.NetworkWatcher.onNetworkBack(viewModelScope) {
            val s = _state.value
            if (s.machines.isEmpty()) loadMachines()
            if (s.error != null || s.jobs.isEmpty()) loadContext()
            if (s.error != null && !s.loading) load()
        }
    }

    private fun loadMachines() {
        viewModelScope.launch {
            repo.machines().onSuccess { list -> _state.update { it.copy(machines = list) } }
        }
    }

    private fun loadContext() {
        val m = _state.value.machine
        if (m.isBlank()) return
        viewModelScope.launch {
            repo.queue(m).onSuccess { jobs ->
                val running = jobs.firstOrNull { it.Status.equals("RUNNING", ignoreCase = true) }
                    ?: jobs.firstOrNull()
                _state.update { it.copy(jobs = jobs, jobContext = running, selectedJob = running, runningBalances = emptyList()) }
                running?.PlanID?.let { pid ->
                    repo.colourBalance(pid).onSuccess { b -> _state.update { it.copy(runningBalances = b) } }
                }
            }
        }
    }

    fun selectMachine(m: String) {
        session.machine = m
        _state.update { it.copy(machine = m) }
        loadContext()
        load()
    }

    fun selectJob(job: QueueJob) {
        _state.update { it.copy(selectedJob = job, runningBalances = emptyList()) }
        job.PlanID?.let { pid ->
            viewModelScope.launch {
                repo.colourBalance(pid).onSuccess { b -> _state.update { it.copy(runningBalances = b) } }
            }
        }
    }

    fun setShift(shift: String) {
        _state.update { it.copy(shift = shift) }
        load()
    }

    fun load() {
        val s = _state.value
        if (s.machine.isBlank()) {
            _state.update { it.copy(error = "Pick a machine on the Queue screen first.") }
            return
        }
        _state.update { it.copy(loading = true, error = null, message = null) }
        viewModelScope.launch {
            repo.verifyPending(s.machine, s.date, s.shift)
                .onSuccess { list -> _state.update { it.copy(loading = false, slots = list) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.message) } }
        }
    }

    fun submit(slot: VerifySlot, good: Int, reject: Int, remarks: String) {
        val s = _state.value
        _state.update { it.copy(busySlot = entryKey(slot), error = null, message = null) }
        viewModelScope.launch {
            repo.verifySubmit(s.machine, s.date, s.shift, slot.hour_slot, good, reject, remarks,
                dprEntryId = slot.dpr_entry_id)
                .onSuccess {
                    _state.update { it.copy(busySlot = null, message = "${entryLabel(slot)} ${slot.hour_slot} verified.") }
                    load()
                    labelsAfterCheck(slot, "OK", good)
                }
                .onFailure { e -> _state.update { it.copy(busySlot = null, error = e.message) } }
        }
    }

    /** Verify every not-yet-verified entry of an hour with the supervisor's figures. */
    fun submitAll(entries: List<VerifySlot>) {
        val s = _state.value
        val todo = entries.filter { !it.qc_verified }
        if (todo.isEmpty()) return
        val hour = todo.first().hour_slot
        _state.update { it.copy(busySlot = hourKey(hour), error = null, message = null) }
        val items = todo.map {
            com.jmsocean.qc.data.remote.VerifyBatchItem(
                machine = s.machine, dpr_date = s.date, shift = s.shift, hour_slot = it.hour_slot,
                dpr_entry_id = it.dpr_entry_id,
                qc_good_qty = it.sup_good_qty ?: 0, qc_reject_qty = it.sup_reject_qty ?: 0
            )
        }
        viewModelScope.launch {
            repo.verifySubmitBatch(items)
                .onSuccess {
                    _state.update { it.copy(busySlot = null, message = "All ${items.size} entries of $hour verified. Labels go to the print queue.") }
                    load()
                    if (todo.size == 1) labelsAfterCheck(todo[0], "OK", todo[0].sup_good_qty ?: 0)
                }
                .onFailure { e -> _state.update { it.copy(busySlot = null, error = e.message) } }
        }
    }

    fun submitDeviation(slot: VerifySlot, good: Int, reject: Int, desc: String, remarks: String) {
        val s = _state.value
        _state.update { it.copy(busySlot = entryKey(slot), error = null, message = null) }
        val note = "DEVIATION: $desc" + (if (remarks.isNotBlank()) " | $remarks" else "")
        viewModelScope.launch {
            repo.verifySubmit(
                s.machine, s.date, s.shift, slot.hour_slot, good, reject, note,
                statusOverride = "Deviation", dprEntryId = slot.dpr_entry_id
            ).onSuccess {
                _state.update { it.copy(busySlot = null, message = "Deviation recorded for ${slot.hour_slot}.") }
                load()
            }.onFailure { e -> _state.update { it.copy(busySlot = null, error = e.message) } }
        }
    }

    /** QC rejects this entry: kept with the supervisor's qty, marked Rejected with the reason. */
    fun submitReject(slot: VerifySlot, reason: String) {
        val s = _state.value
        _state.update { it.copy(busySlot = entryKey(slot), error = null, message = null) }
        viewModelScope.launch {
            repo.verifySubmit(
                s.machine, s.date, s.shift, slot.hour_slot,
                slot.sup_good_qty ?: 0, slot.sup_reject_qty ?: 0, "REJECTED: $reason",
                statusOverride = "Rejected", dprEntryId = slot.dpr_entry_id
            ).onSuccess {
                _state.update { it.copy(busySlot = null, message = "${entryLabel(slot)} ${slot.hour_slot} rejected.") }
                load()
                labelsAfterCheck(slot, "REJECT", slot.sup_good_qty ?: 0)
            }.onFailure { e -> _state.update { it.copy(busySlot = null, error = e.message) } }
        }
    }

    internal fun labelSession() = repo.labelSession()

    /**
     * After Verify / Hold / Rework / Reject: the server puts the labels in the print queue
     * by itself, so only say how many. When it did not (switched off for this factory, an
     * older server, SFG std missing), open the label sheet so QC can add them.
     */
    private fun labelsAfterCheck(slot: VerifySlot, status: String, qty: Int) {
        if (qty <= 0) return
        viewModelScope.launch {
            val info = repo.labelPrint(labelRequest(LabelOffer(slot = slot, status = status, qty = qty), null, dryRun = true))
                .getOrNull()?.let { data ->
                    runCatching {
                        com.jmsocean.qc.data.remote.Network.json.decodeFromJsonElement(
                            com.jmsocean.qc.data.remote.LabelPrintInfo.serializer(), data
                        )
                    }.getOrNull()
                }
            val n = info?.already_labels
            if (info == null || n == null) { offerLabels(slot, status, qty); return@launch }
            val left = if (info.carry_in > 0) " ${info.carry_in} pcs wait for the next box." else ""
            val what = if (n == 0) "No full box yet." else "$n label${if (n == 1) "" else "s"} (QC $status) in the print queue."
            _state.update { it.copy(message = "${slot.hour_slot}: $what$left") }
        }
    }

    /** Open the label sheet and ask the server how many labels this makes. */
    fun offerLabels(slot: VerifySlot, status: String, qty: Int) {
        if (qty <= 0) return
        val offer = LabelOffer(slot = slot, status = status, qty = qty)
        _state.update { it.copy(labelOffer = offer) }
        viewModelScope.launch {
            repo.labelPrint(labelRequest(offer, null, dryRun = true))
                .onSuccess { data ->
                    val info = runCatching {
                        com.jmsocean.qc.data.remote.Network.json.decodeFromJsonElement(
                            com.jmsocean.qc.data.remote.LabelPrintInfo.serializer(), data!!
                        )
                    }.getOrNull()
                    _state.update { st ->
                        if (st.labelOffer?.slot != slot) st
                        else st.copy(labelOffer = st.labelOffer.copy(loading = false, info = info,
                            error = if (info == null) "Could not read the label count." else null))
                    }
                }
                .onFailure { e ->
                    _state.update { st ->
                        if (st.labelOffer?.slot != slot) st
                        else st.copy(labelOffer = st.labelOffer.copy(loading = false, error = e.message))
                    }
                }
        }
    }

    /** short = also print the pieces short of a box as a part-box label (nothing carried). */
    fun printLabels(count: Int, short: Boolean = false) {
        val offer = _state.value.labelOffer ?: return
        _state.update { it.copy(labelOffer = offer.copy(sending = true, error = null)) }
        viewModelScope.launch {
            repo.labelPrint(labelRequest(offer, count, dryRun = false, short = short))
                .onSuccess { data ->
                    val obj = data as? kotlinx.serialization.json.JsonObject
                    fun num(k: String) = (obj?.get(k) as? kotlinx.serialization.json.JsonPrimitive)?.content?.toDoubleOrNull()?.toInt() ?: 0
                    val printed = num("printed")
                    val left = num("carry_left")
                    val qc = "QC " + offer.status
                    val what = when (printed) { 0 -> "No full box yet"; 1 -> "1 label ($qc) added to the print queue"; else -> "$printed labels ($qc) added to the print queue" }
                    val carry = if (left > 0) " · $left pcs carried to the next label" else ""
                    _state.update {
                        it.copy(labelOffer = null, message = "$what$carry.")
                    }
                }
                .onFailure { e -> _state.update { st -> st.copy(labelOffer = st.labelOffer?.copy(sending = false, error = e.message)) } }
        }
    }

    fun dismissLabels() = _state.update { it.copy(labelOffer = null) }

    fun placeHold(slot: VerifySlot, reason: String, qty: Int?, remarks: String, photos: List<java.io.File> = emptyList(), type: String = "HOLD") {
        val s = _state.value
        _state.update { it.copy(busySlot = entryKey(slot), error = null, message = null) }
        viewModelScope.launch {
            repo.placeHold(
                machine = s.machine, date = s.date, shift = s.shift,
                slot = slot.hour_slot, jobCardNo = slot.job_card_no ?: "",
                qtyOnHold = qty, reason = reason, remarks = remarks,
                dprEntryId = slot.dpr_entry_id, photos = photos, holdType = type
            ).onSuccess {
                _state.update { it.copy(busySlot = null, message = "$type placed on ${slot.hour_slot}. Scanning blocked.") }
                load()
                labelsAfterCheck(slot, type, qty ?: slot.sup_good_qty ?: 0)
            }.onFailure { e -> _state.update { it.copy(busySlot = null, error = e.message) } }
        }
    }
}

// ── Labels (printed on the QC label PC) ──────────────────────────────────────
private fun VerifyViewModel.labelRequest(o: LabelOffer, count: Int?, dryRun: Boolean, short: Boolean = false): com.jmsocean.qc.data.remote.LabelPrintRequest {
    val s = state.value
    return com.jmsocean.qc.data.remote.LabelPrintRequest(
        session = labelSession(), dpr_entry_id = o.slot.dpr_entry_id,
        machine = s.machine, dpr_date = s.date, shift = s.shift, hour_slot = o.slot.hour_slot,
        qc_status = o.status, qty = o.qty, count = count, dry_run = dryRun, short_label = short
    )
}

/** Busy-state key for one DPR entry (an hour can have two: main + colour change). */
fun entryKey(slot: VerifySlot) = "${slot.hour_slot}#${slot.dpr_entry_id ?: 0}"
fun hourKey(hour: String) = "$hour#all"

/** "Main · Red" / "Colour change · Blue" — shown when an hour has more than one entry. */
fun entryLabel(slot: VerifySlot): String {
    val kind = if (slot.entry_no <= 1) "Main" else "Colour change"
    return slot.colour?.takeIf { it.isNotBlank() }?.let { "$kind · $it" } ?: kind
}
