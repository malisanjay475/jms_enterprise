package com.jmsocean.shifting.ui.floor

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jmsocean.shifting.ShiftingApp
import com.jmsocean.shifting.data.BoardState
import com.jmsocean.shifting.data.NetworkWatcher
import com.jmsocean.shifting.data.remote.BoardColour
import com.jmsocean.shifting.data.remote.BoardJob
import com.jmsocean.shifting.data.remote.ShiftState
import com.jmsocean.shifting.ui.common.Band
import com.jmsocean.shifting.ui.common.EmptyNote
import com.jmsocean.shifting.ui.common.FlowBar
import com.jmsocean.shifting.ui.common.HoldTag
import com.jmsocean.shifting.ui.common.LoadError
import com.jmsocean.shifting.ui.common.NoStdTag
import com.jmsocean.shifting.ui.common.Panel
import com.jmsocean.shifting.ui.common.PlanTag
import com.jmsocean.shifting.ui.common.SearchField
import com.jmsocean.shifting.ui.common.Skeleton
import com.jmsocean.shifting.ui.common.Swatch
import com.jmsocean.shifting.ui.common.packText
import com.jmsocean.shifting.ui.common.plural
import com.jmsocean.shifting.ui.common.qty
import com.jmsocean.shifting.ui.theme.status
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class FloorPrefs(val filter: FloorFilter, val search: String = "", val line: String = "", val myLines: Boolean = true)

class FloorViewModel : ViewModel() {
    private val app = ShiftingApp.instance
    private val store = app.repository.board
    val board: StateFlow<BoardState> = store.state

    private val _prefs = MutableStateFlow(
        FloorPrefs(FloorFilter.entries.firstOrNull { it.name == app.session.floorFilter } ?: FloorFilter.READY, myLines = app.session.myLinesOnly)
    )
    val prefs: StateFlow<FloorPrefs> = _prefs.asStateFlow()

    /** Built off the main thread; null until the first load. */
    val view: StateFlow<FloorView?> = combine(store.state, _prefs) { b, p ->
        if (b.loadedAt == 0L) null else buildFloor(b.machines, p.filter, p.search, p.line, p.myLines, app.session.line)
    }.flowOn(Dispatchers.Default).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    init {
        NetworkWatcher.onNetworkBack(viewModelScope) { if (store.state.value.error != null) refresh() }
    }

    fun refresh(force: Boolean = true) { viewModelScope.launch { store.refresh(force) } }

    fun setFilter(f: FloorFilter) {
        app.session.floorFilter = f.name
        _prefs.update { it.copy(filter = f) }
    }

    fun setSearch(q: String) = _prefs.update { it.copy(search = q) }

    /** Blank line with [mine] = the user's own lines; blank without it = every line. */
    fun setLine(line: String, mine: Boolean = false) {
        if (line.isBlank()) app.session.myLinesOnly = mine
        _prefs.update { it.copy(line = line, myLines = if (line.isBlank()) mine else it.myLines) }
    }
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class)
@Composable
fun FloorScreen(onProfile: () -> Unit, onOpenJob: (String) -> Unit, vm: FloorViewModel = viewModel()) {
    val b by vm.board.collectAsStateWithLifecycle()
    val p by vm.prefs.collectAsStateWithLifecycle()
    val v by vm.view.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.refresh(force = false) }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Band(
                "Machines",
                v?.let { if (it.readyPcs > 0) "${qty(it.readyPcs)} pcs ready on ${plural(it.readyMachines, "machine")}" else "Nothing is ready to shift now" } ?: "What can be shifted",
                onRefresh = { vm.refresh() }, refreshing = b.loading, onProfile = onProfile
            )
        }
    ) { pad ->
        PullToRefreshBox(isRefreshing = b.loading && b.loadedAt > 0, onRefresh = { vm.refresh() }, modifier = Modifier.padding(pad).fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item(key = "tools") { Tools(p, v, vm) }
                b.error?.let { e -> item(key = "error") { LoadError(e, { vm.refresh() }, b.loadedClock.ifBlank { null }) } }
                val view = v
                if (view == null) {
                    if (b.error == null) item(key = "bones") { Skeleton() }
                    return@LazyColumn
                }
                if (view.sections.isEmpty()) item(key = "empty") { Empty(p) }
                view.sections.forEach { sec ->
                    stickyHeader(key = "line-${sec.line}") { LineHeader(sec) }
                    items(sec.rows, key = { "m-${it.machine.machine}" }) { MachinePanel(it, onOpenJob) }
                }
            }
        }
    }
}

@Composable
private fun Tools(p: FloorPrefs, v: FloorView?, vm: FloorViewModel) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        SearchField(p.search, vm::setSearch, "Machine, item, order, party, mould")
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FloorFilter.entries.forEach { f ->
                val n = v?.counts?.get(f)
                FilterChip(selected = p.filter == f, onClick = { vm.setFilter(f) }, label = { Text(if (n == null) f.label else "${f.label} ${qty(n)}") })
            }
        }
        if (v != null && v.lines.size > 1) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val mine = v.hasMyLines && p.myLines
            if (v.hasMyLines) FilterChip(selected = p.line.isBlank() && mine, onClick = { vm.setLine("", mine = true) }, label = { Text("My lines") })
            FilterChip(selected = p.line.isBlank() && !mine, onClick = { vm.setLine("") }, label = { Text("All lines") })
            v.lines.forEach { l -> FilterChip(selected = p.line == l, onClick = { vm.setLine(if (p.line == l) "" else l, mine = p.myLines) }, label = { Text(l) }) }
        }
    }
}

@Composable
private fun Empty(p: FloorPrefs) = when {
    p.search.isNotBlank() -> EmptyNote("No match for “${p.search.trim()}”", "Check the spelling, or pick All machines and All lines.")
    p.filter == FloorFilter.READY -> EmptyNote("Nothing is ready to shift", "Jobs appear here as soon as QC verifies them. On floor shows what is still waiting.")
    p.filter == FloorFilter.NO_STD -> EmptyNote("Every job has an SFG std", "Nothing is blocked for want of a pack size.")
    p.filter == FloorFilter.FLOOR -> EmptyNote("The floor is clear", "Everything produced on these lines has been shifted.")
    else -> EmptyNote("No machines", "No machine is set up on these lines.")
}

@Composable
private fun LineHeader(sec: FloorSection) {
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).padding(horizontal = 4.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(sec.line.ifBlank { "No line" }, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        if (sec.ready > 0) Text("${qty(sec.ready)} pcs ready", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun MachinePanel(r: FloorRow, onOpenJob: (String) -> Unit) {
    val m = r.machine
    Panel {
        Column {
            Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = if (r.jobs.isEmpty()) 12.dp else 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(m.machine, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (m.onHold) HoldTag()
                else if (r.jobs.isEmpty()) Text(if (m.jobs > 0) "Nothing on the floor" else "No recent job", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            r.jobs.forEachIndexed { i, j ->
                if (i > 0) HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
                JobRow(j) { onOpenJob(j.planId) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun JobRow(j: BoardJob, onClick: () -> Unit) {
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().clickable(onClickLabel = "Open job", onClick = onClick).padding(start = 16.dp, end = 10.dp, top = 8.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(j.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(listOf(j.orderNo, j.jcNo, j.clientName).filter { it.isNotBlank() }.joinToString(" · ").ifBlank { j.planCode }, style = MaterialTheme.typography.bodySmall, color = soft, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(10.dp))
            Column(horizontalAlignment = Alignment.End) {
                Text(qty(if (j.approved > 0) j.approved else j.onFloor), style = MaterialTheme.typography.titleLarge, color = if (j.approved > 0) status.ready else MaterialTheme.colorScheme.onSurface)
                Text(if (j.approved > 0) "ready" else "waiting QC", style = MaterialTheme.typography.labelSmall, color = soft)
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = soft)
        }
        Column(Modifier.padding(end = 6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FlowBar(j.produced, j.shifted, j.approved)
            packText(j.approved, j.sfgStd, j.packName).takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.titleSmall) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                j.colours.filter { it.colour.isNotBlank() && it.produced > 0 }.forEach { ColourLine(it) }
            }
            if (!j.hasSfgStd || !j.isRunning) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (!j.hasSfgStd) NoStdTag()
                if (!j.isRunning) PlanTag(false, j.ppcCompleted, j.status)
            }
        }
    }
}

/** "● Black 1,178" / "● Blue, QC" / "● Red, done". */
@Composable
private fun ColourLine(c: BoardColour) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Swatch(c.colour, 14.dp)
        Spacer(Modifier.width(5.dp))
        Text(c.colour, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.width(5.dp))
        Text(
            when { c.ready > 0 -> qty(c.ready); c.state == ShiftState.SHIFTED -> "done"; else -> "in QC" },
            style = MaterialTheme.typography.labelMedium, color = if (c.ready > 0) status.ready else MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
