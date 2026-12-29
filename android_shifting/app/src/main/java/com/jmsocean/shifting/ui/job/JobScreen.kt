package com.jmsocean.shifting.ui.job

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jmsocean.shifting.data.SaveFeedback
import com.jmsocean.shifting.data.ShiftClock
import com.jmsocean.shifting.data.remote.Availability
import com.jmsocean.shifting.ui.common.ActionBar
import com.jmsocean.shifting.ui.common.AmountFields
import com.jmsocean.shifting.ui.common.Band
import com.jmsocean.shifting.ui.common.BusyLine
import com.jmsocean.shifting.ui.common.Fact
import com.jmsocean.shifting.ui.common.FlowBar
import com.jmsocean.shifting.ui.common.FlowLegend
import com.jmsocean.shifting.ui.common.HoldTag
import com.jmsocean.shifting.ui.common.LoadError
import com.jmsocean.shifting.ui.common.MainButton
import com.jmsocean.shifting.ui.common.Notice
import com.jmsocean.shifting.ui.common.NoticePanel
import com.jmsocean.shifting.ui.common.Panel
import com.jmsocean.shifting.ui.common.PlanTag
import com.jmsocean.shifting.ui.common.SectionTitle
import com.jmsocean.shifting.ui.common.SendTo
import com.jmsocean.shifting.ui.common.Skeleton
import com.jmsocean.shifting.ui.common.StateTag
import com.jmsocean.shifting.ui.common.Swatch
import com.jmsocean.shifting.ui.common.kg
import com.jmsocean.shifting.ui.common.locationText
import com.jmsocean.shifting.ui.common.packText
import com.jmsocean.shifting.ui.common.qty
import com.jmsocean.shifting.ui.theme.status

/** One job: how much is ready, and its shift entry. */
@Composable
fun JobScreen(onBack: () -> Unit, vm: JobViewModel = viewModel()) {
    val s by vm.state.collectAsStateWithLifecycle()
    val ctx = LocalContext.current
    val focus = LocalFocusManager.current
    LaunchedEffect(Unit) { vm.beep.collect { ok -> if (ok) SaveFeedback.success(ctx) else SaveFeedback.error(ctx) } }
    val a = s.job
    // The answer to a save stands at the top; the Shift button is pressed further down.
    val scroll = rememberScrollState()
    LaunchedEffect(s.notice) { if (s.notice != null) scroll.animateScrollTo(0) }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = { Band(s.machine.ifBlank { "Job" }, s.title.ifBlank { "Loading…" }, onBack = onBack, onRefresh = vm::load, refreshing = s.loading) },
        bottomBar = {
            if (s.unconfirmed != null) ActionBar(Modifier.navigationBarsPadding()) {
                MainButton(if (s.saving) "Checking…" else "Check if it was saved", vm::checkSaved, busy = s.saving)
            } else if (s.canEnter) ActionBar(Modifier.navigationBarsPadding()) {
                MainButton(
                    if (s.saving) "Saving…" else s.missing ?: "Shift ${qty(s.amount.count)} pcs to ${s.location}",
                    onClick = { focus.clearFocus(); vm.shift() }, enabled = s.missing == null, busy = s.saving
                )
            }
        }
    ) { pad ->
        Column(Modifier.padding(pad).consumeWindowInsets(pad).fillMaxSize().imePadding()) {
            BusyLine(s.loading && a != null)
            Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                s.notice?.let { NoticePanel(it) }
                s.error?.let { LoadError(it, vm::load, if (a != null) "the last" else null) }
                if (a == null) {
                    if (s.error == null) Skeleton(3)
                    return@Column
                }
                ReadyPanel(a)
                if (s.unconfirmed == null) when {
                    a.closure != null -> Unit
                    !a.hasSfgStd -> NoticePanel(
                        Notice(
                            false, "Mould Master has no SFG Std Packing for ${a.mouldName.ifBlank { "this mould" }}. Ask the office to fill it in, then this job can be shifted.",
                            "SFG STD NOT SET"
                        )
                    )
                    s.canEnter -> EntryPanel(s, a, vm)
                    a.produced <= 0 -> Panel { Text("No production is entered in DPR for this job, so there is nothing to shift.", Modifier.padding(16.dp), style = MaterialTheme.typography.bodyLarge) }
                    a.produced - a.shifted > 0 -> Panel { Text("Everything still on the floor is waiting for QC. It can be shifted once QC verifies it.", Modifier.padding(16.dp), style = MaterialTheme.typography.bodyLarge) }
                    else -> Panel { Text("Everything produced so far has been shifted.", Modifier.padding(16.dp), style = MaterialTheme.typography.bodyLarge) }
                }
                if (!s.canEnter && a.colours.isNotEmpty()) Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { SectionTitle("Colours"); ColourBreakdown(a) }
                }
                DetailsPanel(a)
                Latest(a)
                if (a.ppcCompleted && s.unconfirmed == null) ClosePanel(a, s, vm)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReadyPanel(a: Availability) {
    Panel {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (a.holdCount > 0) HoldTag()
                StateTag(a.shiftState)
                PlanTag(a.status.equals("running", true), a.ppcCompleted, a.status)
            }
            Column {
                val ready = a.maxShiftQty
                Text(if (ready > 0) "${qty(ready)} pcs can be shifted" else "Nothing can be shifted now", style = MaterialTheme.typography.headlineSmall, color = if (ready > 0) status.ready else MaterialTheme.colorScheme.onSurface)
                packText(ready, a.sfgStd, a.packName).takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.titleSmall) }
            }
            FlowBar(a.produced, a.shifted, a.maxShiftQty, height = 12.dp)
            FlowLegend(a.produced, a.shifted, a.maxShiftQty, a.verificationEnforced)
            if (a.holdCount > 0) Text(
                "QC hold on ${a.machine}" + (if (a.holdQty > 0) " for ${qty(a.holdQty)} pcs" else "") + ": ${a.holdReasons.joinToString("; ").ifBlank { "no reason given" }}",
                style = MaterialTheme.typography.titleSmall, color = status.stop
            )
            a.closure?.let {
                Text("Shifting was closed by ${it.closedBy.ifBlank { "someone" }} with ${qty(it.leftoverQty)} pcs left: ${it.reason.ifBlank { "no reason given" }}", style = MaterialTheme.typography.titleSmall)
            }
            if (!a.verificationEnforced) Text("This server has no QC checks, so everything produced counts as ready.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun EntryPanel(s: JobUiState, a: Availability, vm: JobViewModel) {
    Panel {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            SectionTitle("Shift entry")
            if (a.shiftColours.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Colour", style = MaterialTheme.typography.titleSmall)
                a.shiftColours.forEach { c -> ColourPick(a, c, c.colour.equals(s.colour, true)) { vm.setColour(c.colour) } }
            }
            SendTo(s.locations, s.location, s.locationsError, vm::setLocation, vm::loadLocations)
            if (!s.needsColour) AmountFields(s.amount, a.sfgStd, a.packName, a.unitWeightKg, s.max, vm::setAmount)
        }
    }
}

@Composable
private fun DetailsPanel(a: Availability) {
    Panel {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            SectionTitle("Job details", Modifier.padding(bottom = 4.dp))
            Fact("Order", a.orderNo)
            Fact("Job card", a.jcNo)
            Fact("Plan", a.planCode)
            Fact("Party", a.clientName)
            Fact("Mould", a.mouldName)
            if (a.planQty > 0) Fact("Plan qty", qty(a.planQty))
            Fact("SFG std", if (a.hasSfgStd) listOf("${qty(a.sfgStd)} pcs per ${a.packName}", a.sfgBagSize).filter { it.isNotBlank() }.joinToString(" · ") else "Not set in Mould Master")
            if (a.unitWeightKg > 0) Fact("Piece", "${kg(a.unitWeightKg * 1000)} g")
            Fact("Gone to", locationText(a.byLocation))
        }
    }
}

@Composable
private fun Latest(a: Availability) {
    if (a.recent.isEmpty()) return
    Panel {
        Column(Modifier.padding(16.dp)) {
            SectionTitle("Latest shifting", Modifier.padding(bottom = 6.dp))
            a.recent.take(8).forEachIndexed { i, r ->
                if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Row(Modifier.padding(vertical = 8.dp)) {
                    Column(Modifier.padding(top = 3.dp)) { Swatch(r.colour, 14.dp) }
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text("${qty(r.qty)} pcs to ${r.location}", style = MaterialTheme.typography.titleSmall)
                        Text(
                            listOf(r.colour, r.by).filter { it.isNotBlank() }.joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Text(ShiftClock.prettyTime(r.at), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

/**
 * PPC completed the job but some pieces will never be shifted (scrap, count mismatch):
 * it is closed with a reason so it leaves the list, and can be opened again.
 */
@Composable
private fun ClosePanel(a: Availability, s: JobUiState, vm: JobViewModel) {
    val left = (a.produced - a.shifted).coerceAtLeast(0.0)
    if (a.closure == null && left <= 0) return
    Panel {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            when {
                a.closure != null -> OutlinedButton(onClick = { vm.closeShifting(reopen = true) }, enabled = !s.saving, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Open shifting again") }
                !s.closing -> {
                    SectionTitle("${qty(left)} pcs will never be shifted?")
                    Text("PPC has completed this job. Close it only when the rest is scrap or a count mistake.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedButton(onClick = { vm.openClose(true) }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Close shifting") }
                }
                else -> {
                    SectionTitle("Close shifting with ${qty(left)} pcs left")
                    OutlinedTextField(s.closeReason, vm::setCloseReason, label = { Text("Reason (scrap, count mismatch)") }, modifier = Modifier.fillMaxWidth())
                    MainButton("Close shifting", { vm.closeShifting() }, enabled = s.closeReason.isNotBlank(), busy = s.saving)
                    TextButton(onClick = { vm.openClose(false) }, modifier = Modifier.fillMaxWidth()) { Text("Keep it open") }
                }
            }
        }
    }
}
