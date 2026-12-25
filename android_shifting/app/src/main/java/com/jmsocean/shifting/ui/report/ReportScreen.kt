package com.jmsocean.shifting.ui.report

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jmsocean.shifting.ShiftingApp
import com.jmsocean.shifting.data.NetworkWatcher
import com.jmsocean.shifting.data.ShiftClock
import com.jmsocean.shifting.data.remote.ShiftSummary
import com.jmsocean.shifting.data.remote.SummaryRow
import com.jmsocean.shifting.ui.common.Band
import com.jmsocean.shifting.ui.common.EmptyNote
import com.jmsocean.shifting.ui.common.LoadError
import com.jmsocean.shifting.ui.common.Panel
import com.jmsocean.shifting.ui.common.SectionTitle
import com.jmsocean.shifting.ui.common.Skeleton
import com.jmsocean.shifting.ui.common.kg
import com.jmsocean.shifting.ui.common.plural
import com.jmsocean.shifting.ui.common.qty
import com.jmsocean.shifting.ui.theme.status
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ReportUiState(
    val slot: ShiftClock.Slot, val loading: Boolean = false, val error: String? = null,
    /** Always the report of [slot]; dropped when another shift is picked. */
    val summary: ShiftSummary? = null
)

class ReportViewModel : ViewModel() {
    private val repo = ShiftingApp.instance.repository
    private val _state = MutableStateFlow(ReportUiState(ShiftClock.current()))
    val state: StateFlow<ReportUiState> = _state.asStateFlow()
    private var job: Job? = null

    init { NetworkWatcher.onNetworkBack(viewModelScope) { if (_state.value.error != null) load() } }

    fun load() {
        job?.cancel() // a slow answer for another shift must not land on this one
        val slot = _state.value.slot
        _state.update { it.copy(loading = true, error = null) }
        job = viewModelScope.launch {
            repo.summary(slot.dateText, slot.shift)
                .onSuccess { r -> _state.update { it.copy(loading = false, summary = r) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.message ?: "Could not load the report.") } }
        }
    }

    fun show(slot: ShiftClock.Slot) {
        if (slot == _state.value.slot) return
        _state.update { it.copy(slot = slot, summary = null) }
        load()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReportScreen(now: ShiftClock.Slot, onProfile: () -> Unit, vm: ReportViewModel = viewModel()) {
    val s by vm.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.load() }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = { Band("Report", "${s.slot.shift} shift · ${ShiftClock.shortDate(s.slot.date)}", onRefresh = vm::load, refreshing = s.loading, onProfile = onProfile) }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Panel {
                Column(Modifier.padding(horizontal = 8.dp, vertical = 8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = { vm.show(s.slot.copy(date = s.slot.date.minusDays(1))) }) { Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, contentDescription = "Previous day") }
                        Text(ShiftClock.prettyDate(s.slot.date), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
                        IconButton(onClick = { vm.show(s.slot.copy(date = s.slot.date.plusDays(1))) }, enabled = s.slot.date.isBefore(now.date)) { Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = "Next day") }
                    }
                    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
                        listOf("Day", "Night").forEachIndexed { i, sh ->
                            SegmentedButton(selected = s.slot.shift == sh, onClick = { vm.show(s.slot.copy(shift = sh)) }, shape = SegmentedButtonDefaults.itemShape(i, 2)) { Text(sh) }
                        }
                    }
                }
            }
            s.error?.let { LoadError(it, vm::load, if (s.summary != null) "the last" else null) }
            val r = s.summary
            when {
                r == null -> if (s.error == null) Skeleton(2)
                r.entries == 0 -> EmptyNote("Nothing shifted in this shift", if (s.slot == now) "Entries show here as soon as the first one is saved." else "No entry was saved for it.")
                else -> {
                    Panel {
                        Column(Modifier.padding(16.dp)) {
                            Text("${qty(r.qty)} pcs", style = MaterialTheme.typography.displaySmall)
                            Text(
                                listOfNotNull(if (r.kg > 0) "${kg(r.kg)} kg" else null, plural(r.entries, "entry", "entries")).joinToString(" · "),
                                style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    Bars("Gone to", r.byLocation)
                    Bars("Shifted by", r.bySupervisor)
                    Machines(r.byMachine)
                }
            }
        }
    }
}

/** Rows with a bar against the biggest one. */
@Composable
private fun Bars(title: String, rows: List<SummaryRow>) {
    if (rows.isEmpty()) return
    val top = rows.maxOf { it.qty }.coerceAtLeast(1.0)
    Panel {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            SectionTitle(title)
            rows.forEach { r ->
                Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(r.title.ifBlank { "Not named" }, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        Text(qty(r.qty), style = MaterialTheme.typography.titleSmall)
                    }
                    Box(Modifier.fillMaxWidth().height(6.dp).background(MaterialTheme.colorScheme.surfaceVariant, CircleShape)) {
                        Box(Modifier.fillMaxWidth((r.qty / top).toFloat().coerceIn(0.01f, 1f)).height(6.dp).background(status.shifted, CircleShape))
                    }
                }
            }
        }
    }
}

/** One heading per machine (the server sends a row per item, colour and place). */
@Composable
private fun Machines(rows: List<SummaryRow>) {
    if (rows.isEmpty()) return
    Panel {
        Column(Modifier.padding(16.dp)) {
            SectionTitle("By machine", Modifier.padding(bottom = 4.dp))
            rows.groupBy { it.title }.entries.forEachIndexed { i, (machine, list) ->
                if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Column(Modifier.padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Row {
                        Text(machine.ifBlank { "No machine" }, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        Text(qty(list.sumOf { it.qty }), style = MaterialTheme.typography.titleSmall)
                    }
                    list.forEach { r ->
                        Row {
                            Text(r.subtitle, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            if (list.size > 1) {
                                Spacer(Modifier.width(10.dp))
                                Text(qty(r.qty), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}
