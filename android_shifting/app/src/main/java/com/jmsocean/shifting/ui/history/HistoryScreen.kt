package com.jmsocean.shifting.ui.history

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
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
import com.jmsocean.shifting.data.remote.ShiftEntry
import com.jmsocean.shifting.ui.common.Band
import com.jmsocean.shifting.ui.common.EmptyNote
import com.jmsocean.shifting.ui.common.LoadError
import com.jmsocean.shifting.ui.common.Panel
import com.jmsocean.shifting.ui.common.SearchField
import com.jmsocean.shifting.ui.common.Skeleton
import com.jmsocean.shifting.ui.common.Swatch
import com.jmsocean.shifting.ui.common.kg
import com.jmsocean.shifting.ui.common.plural
import com.jmsocean.shifting.ui.common.qty
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class HistoryUiState(
    val loading: Boolean = false, val error: String? = null, val loadedClock: String = "",
    val entries: List<ShiftEntry> = emptyList(), val user: String = "",
    val search: String = "", val thisShift: Boolean = true, val mine: Boolean = false, val byJob: Boolean = true
)

class HistoryViewModel : ViewModel() {
    private val app = ShiftingApp.instance
    private val _state = MutableStateFlow(HistoryUiState(user = app.session.username))
    val state: StateFlow<HistoryUiState> = _state.asStateFlow()

    init { NetworkWatcher.onNetworkBack(viewModelScope) { if (_state.value.error != null) load() } }

    fun load() {
        if (_state.value.loading) return
        _state.update { it.copy(loading = true) }
        viewModelScope.launch {
            app.repository.recent()
                .onSuccess { l -> _state.update { it.copy(loading = false, error = null, entries = l, loadedClock = ShiftClock.nowClock()) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.message ?: "Could not load the entries.") } }
        }
    }

    fun set(change: (HistoryUiState) -> HistoryUiState) = _state.update(change)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HistoryScreen(slot: ShiftClock.Slot, onProfile: () -> Unit, vm: HistoryViewModel = viewModel()) {
    val s by vm.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.load() }
    val list = remember(s.entries, s.thisShift, s.mine, s.search, slot) { filterEntries(s.entries, s.thisShift, s.mine, s.user, s.search, slot) }
    val groups = remember(list) { groupByJob(list) }
    val loaded = s.loadedClock.isNotEmpty()

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Band("History", if (loaded) "${qty(list.sumOf { it.quantity })} pcs in ${plural(list.size, "entry", "entries")}" else "What has been shifted",
                onRefresh = vm::load, refreshing = s.loading, onProfile = onProfile)
        }
    ) { pad ->
        PullToRefreshBox(isRefreshing = s.loading && loaded, onRefresh = vm::load, modifier = Modifier.padding(pad).fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item(key = "tools") {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        SearchField(s.search, { v -> vm.set { it.copy(search = v) } }, "Machine, item, colour, order, party")
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(s.thisShift, { vm.set { it.copy(thisShift = !it.thisShift) } }, { Text("This shift") })
                            FilterChip(s.mine, { vm.set { it.copy(mine = !it.mine) } }, { Text("Only mine") })
                            FilterChip(s.byJob, { vm.set { it.copy(byJob = !it.byJob) } }, { Text("Group by job") })
                        }
                    }
                }
                s.error?.let { e -> item(key = "error") { LoadError(e, vm::load, s.loadedClock.ifBlank { null }) } }
                when {
                    !loaded -> if (s.error == null) item(key = "bones") { Skeleton() }
                    list.isEmpty() -> item(key = "empty") {
                        if (s.entries.isEmpty()) EmptyNote("No entries yet", "Every shift entry is listed here.")
                        else EmptyNote("No entry fits these filters", if (s.thisShift) "Switch off This shift to see earlier entries." else "Clear the search or switch off Only mine.")
                    }
                    s.byJob -> items(groups, key = { "g-${it.key}" }) { GroupPanel(it) }
                    else -> items(list, key = { "e-${it.id.ifBlank { it.createdAt + it.machine }}" }) { EntryPanel(it) }
                }
            }
        }
    }
}

@Composable
private fun GroupPanel(g: JobGroup) {
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    Panel {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row {
                Column(Modifier.weight(1f)) {
                    Text(g.itemName.ifBlank { "Item not named" }, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (g.refs.isNotBlank()) Text(g.refs, style = MaterialTheme.typography.bodySmall, color = soft)
                }
                Spacer(Modifier.width(10.dp))
                Column(horizontalAlignment = Alignment.End) {
                    Text(qty(g.qty), style = MaterialTheme.typography.titleLarge)
                    Text(if (g.kg > 0) "${kg(g.kg)} kg" else "pcs", style = MaterialTheme.typography.labelSmall, color = soft)
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            g.colours.forEach { c ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Swatch(c.colour, 14.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(c.colour.ifBlank { "No colour" }, style = MaterialTheme.typography.titleSmall)
                    Text(if (c.places.isBlank()) "" else " to ${c.places}", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = soft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(qty(c.qty), style = MaterialTheme.typography.titleSmall)
                }
            }
            Text("${g.machines.ifBlank { "No machine" }} · ${plural(g.entries, "entry", "entries")}, last ${ShiftClock.prettyTime(g.lastAt)}", style = MaterialTheme.typography.bodySmall, color = soft)
        }
    }
}

@Composable
private fun EntryPanel(e: ShiftEntry) {
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    Panel {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
            Column(Modifier.padding(top = 3.dp)) { Swatch(e.colour) }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text("${e.colour.ifBlank { "No colour" }} to ${e.toLocation.ifBlank { "?" }}", style = MaterialTheme.typography.titleSmall)
                Text(e.itemName.ifBlank { "Item not named" }, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(
                    listOf(e.machine, e.shiftedBy).filter { it.isNotBlank() }.joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, color = soft
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(horizontalAlignment = Alignment.End) {
                Text(qty(e.quantity), style = MaterialTheme.typography.titleMedium)
                if (e.weightKg > 0) Text("${kg(e.weightKg)} kg", style = MaterialTheme.typography.labelSmall, color = soft)
                Text(ShiftClock.prettyTime(e.createdAt), style = MaterialTheme.typography.labelSmall, color = soft)
            }
        }
    }
}
