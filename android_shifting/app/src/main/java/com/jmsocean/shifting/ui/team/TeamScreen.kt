package com.jmsocean.shifting.ui.team

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.jmsocean.shifting.ShiftingApp
import com.jmsocean.shifting.data.NetworkWatcher
import com.jmsocean.shifting.data.ShiftClock
import com.jmsocean.shifting.ui.common.Band
import com.jmsocean.shifting.ui.common.LoadError
import com.jmsocean.shifting.ui.common.MainButton
import com.jmsocean.shifting.ui.common.Notice
import com.jmsocean.shifting.ui.common.NoticePanel
import com.jmsocean.shifting.ui.common.Panel
import com.jmsocean.shifting.ui.common.Skeleton
import com.jmsocean.shifting.ui.common.Tag
import com.jmsocean.shifting.ui.theme.status
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class TeamDraft(val supervisor: String = "", val incharge: String = "") {
    val complete: Boolean get() = supervisor.isNotBlank() && incharge.isNotBlank()
}

data class TeamUiState(
    val slot: ShiftClock.Slot? = null,
    val loaded: Boolean = false,
    val loading: Boolean = false,
    val error: String? = null,
    val lines: List<String> = emptyList(),
    /** Lines still without a team; the app stays locked until this is empty. */
    val required: List<String> = emptyList(),
    val drafts: Map<String, TeamDraft> = emptyMap(),
    /** Last team saved on this phone, per line. */
    val last: Map<String, TeamDraft> = emptyMap(),
    val saving: String? = null,
    val saveError: String? = null
) {
    val unlocked: Boolean get() = loaded && required.isEmpty()
}

class TeamViewModel : ViewModel() {
    private val app = ShiftingApp.instance
    private val _state = MutableStateFlow(TeamUiState())
    val state: StateFlow<TeamUiState> = _state.asStateFlow()
    private var job: Job? = null

    init { NetworkWatcher.onNetworkBack(viewModelScope) { if (_state.value.error != null) load() } }

    /** Called with the running shift; a new one (08:00 / 20:00) locks the app until its team is saved. */
    fun onShift(slot: ShiftClock.Slot) {
        if (_state.value.slot == slot) return
        _state.value = TeamUiState(slot = slot)
        load()
    }

    fun reset() {
        job?.cancel()
        _state.value = TeamUiState()
    }

    fun load() {
        val slot = _state.value.slot ?: return
        job?.cancel()
        _state.update { it.copy(loading = true, error = null) }
        job = viewModelScope.launch {
            app.repository.lineTeam(slot.dateText, slot.shift)
                .onSuccess { st ->
                    _state.update { s ->
                        s.copy(
                            loading = false, loaded = true, lines = st.teams.map { it.line }, required = st.required,
                            // Names being typed are kept; saved names come from the server.
                            drafts = st.teams.associate { t -> t.line to (if (t.done) TeamDraft(t.supervisor, t.incharge) else s.drafts[t.line] ?: TeamDraft(t.supervisor, t.incharge)) },
                            last = st.teams.mapNotNull { t -> app.session.lastTeam(t.line)?.let { (a, b) -> t.line to TeamDraft(a, b) } }.toMap()
                        )
                    }
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.message ?: "Could not load the shift team.") } }
        }
    }

    fun edit(line: String, d: TeamDraft) = _state.update {
        it.copy(saveError = null, drafts = it.drafts + (line to TeamDraft(d.supervisor.take(80), d.incharge.take(80))))
    }

    fun save(line: String) {
        val s = _state.value
        val slot = s.slot ?: return
        val d = s.drafts[line]?.takeIf { it.complete } ?: return
        if (s.saving != null) return
        _state.update { it.copy(saving = line, saveError = null) }
        viewModelScope.launch {
            app.repository.saveLineTeam(line, slot.dateText, slot.shift, d.supervisor.trim(), d.incharge.trim())
                .onSuccess {
                    app.session.rememberTeam(line, d.supervisor.trim(), d.incharge.trim())
                    _state.update { it.copy(saving = null) }
                    load()
                }
                .onFailure { e -> _state.update { it.copy(saving = null, saveError = "$line: ${e.message ?: "could not save"}") } }
        }
    }
}

/**
 * Shifting Supervisor and Incharge of each line for the running shift. As a [gate] it covers
 * the app until every line of the user has its team; from the Me sheet it only edits them.
 */
@Composable
fun TeamScreen(vm: TeamViewModel, gate: Boolean, onBack: (() -> Unit)? = null, onLogout: (() -> Unit)? = null) {
    val s by vm.state.collectAsStateWithLifecycle()
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Band("Shift team", s.slot?.let { "${it.shift} shift · ${ShiftClock.shortDate(it.date)}" }.orEmpty(), onBack = onBack, onRefresh = vm::load, refreshing = s.loading)
        }
    ) { pad ->
        Column(
            Modifier.padding(pad).consumeWindowInsets(pad).fillMaxSize().imePadding().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            s.error?.let { LoadError(it, vm::load) }
            s.saveError?.let { NoticePanel(Notice(false, it)) }
            if (!s.loaded) {
                if (s.error == null) Skeleton(2)
            } else {
                if (gate) Text("Who is shifting this shift? Save the names for your lines to start.", Modifier.padding(horizontal = 4.dp), style = MaterialTheme.typography.titleMedium)
                if (s.lines.isEmpty()) Text("No production line is set on your login. Ask the admin to set it.", Modifier.padding(4.dp), style = MaterialTheme.typography.bodyLarge)
                s.lines.forEach { line -> LinePanel(line, s, vm) }
            }
            if (onLogout != null) TextButton(onClick = onLogout, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Log out") }
        }
    }
}

@Composable
private fun LinePanel(line: String, s: TeamUiState, vm: TeamViewModel) {
    val d = s.drafts[line] ?: TeamDraft()
    val missing = line in s.required
    val last = s.last[line]
    Panel {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(line, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                if (missing) Tag("Not saved", status.waitingSoft, status.onWaitingSoft) else if (d.complete) Tag("Saved", status.readySoft, status.onReadySoft)
            }
            if (missing && last != null && d != last) OutlinedButton(onClick = { vm.edit(line, last) }, shape = MaterialTheme.shapes.medium, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                Text("Same as last time: ${last.supervisor}, ${last.incharge}")
            }
            OutlinedTextField(
                d.supervisor, { vm.edit(line, d.copy(supervisor = it)) }, label = { Text("Shifting Supervisor") }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next), modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(
                d.incharge, { vm.edit(line, d.copy(incharge = it)) }, label = { Text("Shifting Incharge") }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done), modifier = Modifier.fillMaxWidth()
            )
            MainButton(if (missing) "Save $line" else "Update $line", { vm.save(line) }, enabled = d.complete && s.saving == null, busy = s.saving == line)
        }
    }
}
