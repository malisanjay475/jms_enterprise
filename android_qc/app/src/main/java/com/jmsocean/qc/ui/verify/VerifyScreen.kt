package com.jmsocean.qc.ui.verify

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import java.io.File
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jmsocean.qc.data.parseColourLines
import com.jmsocean.qc.data.remote.ColourBalance
import com.jmsocean.qc.data.remote.ColourLine
import com.jmsocean.qc.data.remote.QueueJob
import com.jmsocean.qc.data.remote.VerifySlot
import com.jmsocean.qc.ui.theme.Crit
import com.jmsocean.qc.ui.theme.Good
import com.jmsocean.qc.ui.theme.Warn

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VerifyScreen(
    onMenu: () -> Unit,
    vm: VerifyViewModel = viewModel()
) {
    val s by vm.state.collectAsStateWithLifecycle()
    var holdFor by remember { mutableStateOf<VerifySlot?>(null) }
    var holdType by remember { mutableStateOf("HOLD") }
    var deviationFor by remember { mutableStateOf<VerifySlot?>(null) }
    var rejectFor by remember { mutableStateOf<VerifySlot?>(null) }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                    titleContentColor = MaterialTheme.colorScheme.onSurface
                ),
                title = {
                    Column {
                        Text("Verify Entries", fontWeight = FontWeight.Bold, fontSize = 18.sp)
                        Text(
                            "${s.machine.ifBlank { "—" }} · ${s.date}",
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onMenu) {
                        Icon(Icons.Default.Menu, contentDescription = "Menu")
                    }
                }
            )
        }
    ) { pad ->
        var menuOpen by remember { mutableStateOf(false) }
        var changing by remember { mutableStateOf(false) }
        val selJc = s.selectedJob?.JobCardNo
        val slots = remember(s.slots, selJc) {
            if (!selJc.isNullOrBlank()) s.slots.filter { it.job_card_no.isNullOrBlank() || it.job_card_no == selJc }
            else s.slots
        }
        LazyColumn(
            Modifier.fillMaxSize().padding(pad),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            // Machine picker
            item {
                Box {
                    OutlinedButton(onClick = { menuOpen = true }, modifier = Modifier.fillMaxWidth()) {
                        Text(s.machine.ifBlank { "Select machine ▾" }, modifier = Modifier.weight(1f))
                        Text("▾")
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        if (s.machines.isEmpty()) DropdownMenuItem(text = { Text("No machines") }, onClick = {})
                        s.machines.forEach { m ->
                            DropdownMenuItem(text = { Text(m) }, onClick = { menuOpen = false; changing = false; vm.selectMachine(m) })
                        }
                    }
                }
            }

            val sel = s.selectedJob
            if (sel == null || changing) {
                // ── Pick a plan ──
                if (s.jobs.isNotEmpty()) item { SectionHeader("Select a plan to verify") }
                items(s.jobs) { j ->
                    val running = j.Status.equals("RUNNING", ignoreCase = true)
                    JobPickCard(j, running, false, emptyList()) { vm.selectJob(j); changing = false }
                }
                if (s.jobs.isEmpty() && s.loadingJobs) item {
                    Box(Modifier.fillMaxWidth().padding(30.dp), Alignment.Center) {
                        CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                    }
                }
                if (s.jobs.isEmpty() && !s.loading && !s.loadingJobs) item {
                    Text("No plans on this machine.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else {
                // ── Selected plan: info on top + only its entries ──
                item {
                    SelectedJobHeader(
                        job = sel,
                        balances = s.runningBalances,
                        planColours = parseColourLines(sel.colourDetails),
                        canChange = s.jobs.size > 1,
                        onChange = { changing = true }
                    )
                }
                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 2.dp)) {
                        listOf("Day", "Night").forEach { sh ->
                            FilterChip(selected = s.shift == sh, onClick = { if (s.shift != sh) vm.setShift(sh) }, label = { Text(sh) })
                        }
                    }
                }
                s.message?.let { item { Text(it, color = Good, fontSize = 13.sp) } }
                s.error?.let { item { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 13.sp) } }
                item { SectionHeader("Entries") }
                when {
                    s.loading -> item {
                        Box(Modifier.fillMaxWidth().padding(30.dp), Alignment.Center) {
                            CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                        }
                    }
                    slots.isEmpty() -> item {
                        Text("No entries for this plan / shift yet.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    else -> slots.groupBy { it.hour_slot }.forEach { (hour, entries) ->
                        // An hour with a main + colour-change entry: each is verified on its own,
                        // or both at once with the supervisor's figures.
                        if (entries.size > 1) item(key = "hdr-$hour") {
                            HourGroupHeader(
                                hour = hour,
                                count = entries.size,
                                pending = entries.count { !it.qc_verified },
                                busy = s.busySlot == hourKey(hour),
                                onVerifyAll = { vm.submitAll(entries) }
                            )
                        }
                        items(entries, key = { entryKey(it) }) { slot ->
                            SlotCard(
                                slot = slot,
                                label = if (entries.size > 1) entryLabel(slot) else null,
                                busy = s.busySlot == entryKey(slot) || s.busySlot == hourKey(hour),
                                onVerify = { g, r, rmk -> vm.submit(slot, g, r, rmk) },
                                onHold = { holdType = "HOLD"; holdFor = slot },
                                onRework = { holdType = "REWORK"; holdFor = slot },
                                onDeviation = { deviationFor = slot },
                                onReject = { rejectFor = slot },
                                onLabels = labelsFor(slot)?.let { (st, q) -> { vm.offerLabels(slot, st, q) } }
                            )
                        }
                    }
                }
                item { Spacer(Modifier.size(8.dp)) }
            }
        }
    }

    holdFor?.let { slot ->
        HoldDialog(
            slot = slot,
            type = holdType,
            onDismiss = { holdFor = null },
            onConfirm = { reason, qty, rmk, photos ->
                vm.placeHold(slot, reason, qty, rmk, photos, holdType)
                holdFor = null
            }
        )
    }

    rejectFor?.let { slot ->
        RejectDialog(
            slot = slot,
            onDismiss = { rejectFor = null },
            onConfirm = { reason ->
                vm.submitReject(slot, reason)
                rejectFor = null
            }
        )
    }

    s.labelOffer?.let { offer ->
        LabelPrintDialog(
            offer = offer,
            onDismiss = { vm.dismissLabels() },
            onPrint = { n, short -> vm.printLabels(n, short) }
        )
    }

    deviationFor?.let { slot ->
        DeviationDialog(
            slot = slot,
            onDismiss = { deviationFor = null },
            onConfirm = { good, reject, desc, rmk ->
                vm.submitDeviation(slot, good, reject, desc, rmk)
                deviationFor = null
            }
        )
    }
}

@Composable
private fun HourGroupHeader(
    hour: String,
    count: Int,
    pending: Int,
    busy: Boolean,
    onVerifyAll: () -> Unit
) {
    Row(
        Modifier.fillMaxWidth().padding(top = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(hour, fontWeight = FontWeight.Bold, fontSize = 15.sp)
            StatusPill("$count entries", Warn)
        }
        if (pending > 0) Button(
            onClick = onVerifyAll, enabled = !busy,
            shape = RoundedCornerShape(10.dp),
            contentPadding = PaddingValues(horizontal = 12.dp),
            modifier = Modifier.height(36.dp)
        ) {
            if (busy) CircularProgressIndicator(
                Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary
            ) else Text(if (pending == count) "✓ Verify both" else "✓ Verify rest", fontSize = 13.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun SlotCard(
    slot: VerifySlot,
    label: String?,
    busy: Boolean,
    onVerify: (Int, Int, String) -> Unit,
    onHold: () -> Unit,
    onRework: () -> Unit,
    onDeviation: () -> Unit,
    onReject: () -> Unit,
    onLabels: (() -> Unit)? = null
) {
    val st = slot.verify_status ?: ""
    val (badgeText, badgeColor) = when {
        slot.qc_hold && slot.qc_hold_type.equals("REWORK", ignoreCase = true) -> "↻ Rework" to Warn
        slot.qc_hold -> "⏸ On Hold" to Warn
        slot.qc_verified && st.equals("Rejected", ignoreCase = true) -> "✕ Rejected" to Crit
        slot.qc_verified && st.equals("Deviation", ignoreCase = true) -> "◆ Deviation" to Warn
        slot.qc_verified && st.equals("Discrepancy", ignoreCase = true) -> "⚠ Discrepancy" to Warn
        slot.qc_verified -> "✓ Verified" to Good
        else -> "Overdue" to Crit
    }

    var good by remember(slot.hour_slot, slot.dpr_entry_id, slot.qc_verified) {
        mutableStateOf((slot.qc_good_qty ?: slot.sup_good_qty)?.toString() ?: "")
    }
    var reject by remember(slot.hour_slot, slot.dpr_entry_id, slot.qc_verified) {
        mutableStateOf((slot.qc_reject_qty ?: slot.sup_reject_qty)?.toString() ?: "")
    }
    var remarks by remember(slot.hour_slot, slot.dpr_entry_id) { mutableStateOf("") }
    var expanded by remember(slot.hour_slot, slot.dpr_entry_id, slot.qc_verified) { mutableStateOf(!slot.qc_verified) }

    // Compact card that echoes the web Verify slot (red outline when pending).
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.5.dp, if (slot.qc_verified) MaterialTheme.colorScheme.outline else Crit),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(Modifier.padding(12.dp)) {
            // Header: slot + status
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    if (label != null) "${slot.hour_slot} · $label" else slot.hour_slot,
                    fontWeight = FontWeight.Bold, fontSize = 15.sp
                )
                StatusPill(badgeText, badgeColor)
            }
            Spacer(Modifier.size(8.dp))

            // Supervisor figures — compact two-up
            Row(Modifier.fillMaxWidth()) {
                SupStat("Sup Good", slot.sup_good_qty, Modifier.weight(1f))
                SupStat("Sup Reject", slot.sup_reject_qty, Modifier.weight(1f))
            }
            if (slot.qc_verified && slot.verified_by != null) {
                Spacer(Modifier.size(4.dp))
                Text(
                    "By ${slot.verified_by}${slot.verified_at?.let { " · $it" } ?: ""}",
                    fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            if ((slot.qc_verified && !expanded) || onLabels != null) {
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    if (slot.qc_verified && !expanded) {
                        TextButton(onClick = { expanded = true }, contentPadding = PaddingValues(0.dp)) { Text("Re-verify") }
                    }
                    if (onLabels != null) {
                        TextButton(onClick = onLabels, enabled = !busy, contentPadding = PaddingValues(0.dp)) { Text("🏷 Labels", fontWeight = FontWeight.Bold) }
                    }
                }
            }

            if (expanded) {
                Spacer(Modifier.size(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = good, onValueChange = { good = it.filter(Char::isDigit) },
                        label = { Text("QC Good") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = reject, onValueChange = { reject = it.filter(Char::isDigit) },
                        label = { Text("QC Reject") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f)
                    )
                }
                Spacer(Modifier.size(8.dp))
                OutlinedTextField(
                    value = remarks, onValueChange = { remarks = it },
                    label = { Text("Remarks (optional)") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.size(10.dp))

                // Verify — full width primary
                Button(
                    onClick = {
                        val g = good.toIntOrNull(); val r = reject.toIntOrNull()
                        if (g != null && r != null) onVerify(g, r, remarks)
                    },
                    enabled = !busy && good.toIntOrNull() != null && reject.toIntOrNull() != null,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth().height(44.dp)
                ) {
                    if (busy) CircularProgressIndicator(
                        Modifier.size(18.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary
                    ) else Text(if (label != null) "✓ Verify This Entry" else "✓ Verify This Slot", fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.size(8.dp))

                // HOLD | REWORK, then Deviation | Reject
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onHold, enabled = !busy,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, Crit),
                        modifier = Modifier.weight(1f).height(40.dp)
                    ) { Text("● HOLD", color = Crit, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                    OutlinedButton(
                        onClick = onRework, enabled = !busy,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, Warn),
                        modifier = Modifier.weight(1f).height(40.dp)
                    ) { Text("↻ REWORK", color = Warn, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                }
                Spacer(Modifier.size(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = onDeviation, enabled = !busy,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, Warn),
                        modifier = Modifier.weight(1f).height(40.dp)
                    ) { Text("⚠ Deviation", color = Warn, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                    OutlinedButton(
                        onClick = onReject, enabled = !busy,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, Crit),
                        modifier = Modifier.weight(1f).height(40.dp)
                    ) { Text("✕ Reject", color = Crit, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                }
            }
        }
    }
}

/** Which labels a checked entry prints: Hold -> QC HOLD, Rework -> QC REWORK, Rejected -> QC REJECT, else QC OK. */
private fun labelsFor(slot: VerifySlot): Pair<String, Int>? = when {
    slot.qc_hold && slot.qc_hold_type.equals("REWORK", ignoreCase = true) -> "REWORK" to (slot.qc_hold_qty ?: slot.sup_good_qty ?: 0)
    slot.qc_hold -> "HOLD" to (slot.qc_hold_qty ?: slot.sup_good_qty ?: 0)
    slot.qc_verified && (slot.verify_status ?: "").equals("Rejected", ignoreCase = true) -> "REJECT" to (slot.sup_good_qty ?: 0)
    slot.qc_verified -> "OK" to (slot.qc_good_qty ?: slot.sup_good_qty ?: 0)
    else -> null
}?.takeIf { it.second > 0 }

@Composable
private fun LabelPrintDialog(
    offer: LabelOffer,
    onDismiss: () -> Unit,
    onPrint: (count: Int, short: Boolean) -> Unit
) {
    val info = offer.info
    val max = info?.max_count ?: 0
    var count by remember(offer.slot.dpr_entry_id, offer.status, info) { mutableStateOf(if (max > 0) max.toString() else "") }
    val n = count.toIntOrNull() ?: 0
    val statusColor = when (offer.status) { "REJECT", "HOLD" -> Crit; "REWORK" -> Warn; else -> Good }
    var short by remember(offer.slot.dpr_entry_id, offer.status, info) { mutableStateOf(false) }
    val left = info?.carry_left ?: 0
    val done = info?.already_labels != null
    AlertDialog(
        onDismissRequest = { if (!offer.sending) onDismiss() },
        title = { Text("Labels · ${offer.slot.hour_slot}") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(
                    Modifier.fillMaxWidth().border(2.dp, statusColor, RoundedCornerShape(10.dp)).padding(vertical = 10.dp),
                    contentAlignment = Alignment.Center
                ) { Text("QC ${offer.status}", color = statusColor, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold) }
                when {
                    offer.loading -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text("Checking the plan qty…", fontSize = 13.sp)
                    }
                    info != null && done -> Text(
                        "Labels for this check are already in the print queue or printed (${info.already_labels}). If a label is lost, the JMS Supervisor can print it again from DPR > Print STD Label.",
                        color = MaterialTheme.colorScheme.onSurface, fontSize = 13.sp, fontWeight = FontWeight.Bold
                    )
                    info != null -> {
                        val std = info.sfg_std.toInt()
                        val carried = if (info.carry_in > 0) " + ${info.carry_in} carried = ${info.total_qty} pcs" else ""
                        Text("${offer.qty} pcs$carried ÷ SFG std $std = ${info.suggested_count} full label${if (info.suggested_count == 1) "" else "s"}", fontSize = 14.sp)
                        if (left > 0) {
                            Text(
                                if (short) "$left pcs get a part-box label now." else "$left pcs carry to the next label of this job.",
                                fontSize = 13.sp, fontWeight = FontWeight.Bold, color = Warn
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(checked = short, onCheckedChange = { short = it })
                                Text("Label the $left pcs now (job end / part box)", fontSize = 13.sp)
                            }
                        }
                        Text(
                            "Plan ${info.plan_qty.toInt()} pcs · ${info.remaining_labels} label${if (info.remaining_labels == 1) "" else "s"} left for this job",
                            fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        if (max > 0 && !short) OutlinedTextField(
                            value = count, onValueChange = { count = it.filter(Char::isDigit).take(4) },
                            label = { Text("Labels to add (max $max)") }, singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            isError = n < 1 || n > max,
                            modifier = Modifier.fillMaxWidth()
                        ) else if (max == 0 && info.suggested_count > 0) Text(
                            "All labels for this job are printed. Ask PPC to print more.",
                            color = Crit, fontSize = 13.sp, fontWeight = FontWeight.Bold
                        )
                    }
                }
                offer.error?.let { Text(it, color = Crit, fontSize = 13.sp) }
                Text("The JMS Supervisor prints the queue line by line.", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = {
            // Short: all full labels + the part box. Nothing full and nothing short: the
            // pieces are only carried (no paper).
            val full = if (short) max else n
            val labels = full + if (short && left > 0) 1 else 0
            val ok = info != null && !done && if (short) labels > 0 else (n in 1..max || (max == 0 && info.suggested_count == 0 && left > 0))
            Button(
                onClick = { onPrint(full, short) },
                enabled = !offer.loading && !offer.sending && ok
            ) {
                if (offer.sending) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                else Text(if (labels > 0) "Add $labels to queue" else "Carry $left pcs")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !offer.sending) { Text("Not now") } }
    )
}

@Composable
private fun StatusPill(text: String, color: androidx.compose.ui.graphics.Color) {
    Box(
        Modifier
            .border(1.dp, color, RoundedCornerShape(999.dp))
            .padding(horizontal = 9.dp, vertical = 2.dp)
    ) {
        Text(text, color = color, fontWeight = FontWeight.Bold, fontSize = 11.sp)
    }
}

@Composable
private fun SupStat(label: String, value: Int?, modifier: Modifier = Modifier) {
    Column(modifier) {
        Text(label, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, fontWeight = FontWeight.SemiBold)
        Text("${value ?: 0}", fontSize = 15.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun SelectedJobHeader(
    job: QueueJob,
    balances: List<ColourBalance>,
    planColours: List<ColourLine>,
    canChange: Boolean,
    onChange: () -> Unit
) {
    val running = job.Status.equals("RUNNING", ignoreCase = true)
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.5.dp, if (running) Good else MaterialTheme.colorScheme.primary),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(Modifier.padding(14.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(job.productName, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                if (running) Text("● RUNNING", color = Good, fontWeight = FontWeight.Bold, fontSize = 11.sp)
            }
            job.clientName?.takeIf { it.isNotBlank() }?.let {
                Text(it, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurface)
            }
            Text(
                buildString {
                    append("OR ${job.orderNumber.ifBlank { "—" }}")
                    job.JobCardNo?.takeIf { it.isNotBlank() }?.let { append("  |  JC $it") }
                },
                fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                "Mould: ${job.Mould?.takeIf { it.isNotBlank() } ?: "—"}" +
                    (job.mouldNo?.takeIf { it.isNotBlank() }?.let { "   ·   No: $it" } ?: ""),
                fontSize = 12.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            // Colour: full balance if available, else planned colours from the plan
            Spacer(Modifier.size(10.dp))
            if (balances.isNotEmpty()) {
                Row(Modifier.fillMaxWidth()) {
                    BalHead("Colour", 1.4f); BalHead("Plan", 1f); BalHead("Made", 1f, Good); BalHead("Bal", 1f, Warn)
                }
                balances.forEach { b ->
                    Row(Modifier.fillMaxWidth().padding(top = 2.dp)) {
                        BalCell(b.colour, 1.4f, bold = true); BalCell("${b.planQty}", 1f)
                        BalCell("${b.produced}", 1f, Good); BalCell("${b.balance}", 1f, Warn)
                    }
                }
            } else if (planColours.isNotEmpty()) {
                Row(Modifier.fillMaxWidth()) { BalHead("Colour", 1.6f); BalHead("Plan Qty", 1f) }
                planColours.forEach { c ->
                    Row(Modifier.fillMaxWidth().padding(top = 2.dp)) {
                        BalCell(c.colour, 1.6f, bold = true); BalCell("${c.planQty}", 1f)
                    }
                }
            } else {
                Text("Colour balance unavailable.", fontSize = 11.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }

            if (canChange) {
                Spacer(Modifier.size(6.dp))
                TextButton(onClick = onChange, contentPadding = PaddingValues(0.dp)) { Text("Change plan") }
            }
        }
    }
}

@Composable
private fun SectionHeader(t: String) = Text(
    t, fontSize = 12.sp, fontWeight = FontWeight.Bold,
    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp)
)

@Composable
private fun JobPickCard(
    j: QueueJob, running: Boolean, selected: Boolean, balances: List<ColourBalance>, onClick: () -> Unit
) {
    Card(
        colors = CardDefaults.cardColors(
            containerColor = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface
        ),
        border = when {
            running -> BorderStroke(1.5.dp, Good)
            selected -> BorderStroke(1.5.dp, MaterialTheme.colorScheme.primary)
            else -> BorderStroke(1.dp, MaterialTheme.colorScheme.outline)
        },
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick)
    ) {
        Column(Modifier.padding(12.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(j.productName, fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                if (running) Text("● RUNNING", color = Good, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                else if (selected) Text("Selected", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold, fontSize = 11.sp)
            }
            j.clientName?.takeIf { it.isNotBlank() }?.let {
                Text(it, fontSize = 12.5.sp, color = MaterialTheme.colorScheme.onSurface)
            }
            Text(
                buildString {
                    append("OR ${j.orderNumber.ifBlank { "—" }}")
                    j.JobCardNo?.takeIf { it.isNotBlank() }?.let { append("  |  JC $it") }
                },
                fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                "Mould: ${j.Mould?.takeIf { it.isNotBlank() } ?: "—"}" +
                    (j.mouldNo?.takeIf { it.isNotBlank() }?.let { "   ·   No: $it" } ?: ""),
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            if (selected && balances.isNotEmpty()) {
                Spacer(Modifier.size(8.dp))
                Row(Modifier.fillMaxWidth()) {
                    BalHead("Colour", 1.4f); BalHead("Plan", 1f); BalHead("Made", 1f, Good); BalHead("Bal", 1f, Warn)
                }
                balances.forEach { b ->
                    Row(Modifier.fillMaxWidth().padding(top = 2.dp)) {
                        BalCell(b.colour, 1.4f, bold = true); BalCell("${b.planQty}", 1f)
                        BalCell("${b.produced}", 1f, Good); BalCell("${b.balance}", 1f, Warn)
                    }
                }
            }
        }
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.BalHead(
    t: String, w: Float, color: androidx.compose.ui.graphics.Color? = null
) = Text(t, Modifier.weight(w), fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold,
    color = color ?: MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun androidx.compose.foundation.layout.RowScope.BalCell(
    t: String, w: Float, color: androidx.compose.ui.graphics.Color? = null, bold: Boolean = false
) = Text(t, Modifier.weight(w), fontSize = 12.sp, fontWeight = if (bold) FontWeight.Bold else FontWeight.Medium,
    color = color ?: MaterialTheme.colorScheme.onSurface)

@Composable
private fun DeviationDialog(
    slot: VerifySlot,
    onDismiss: () -> Unit,
    onConfirm: (good: Int, reject: Int, desc: String, remarks: String) -> Unit
) {
    var good by remember { mutableStateOf((slot.sup_good_qty ?: 0).toString()) }
    var reject by remember { mutableStateOf((slot.sup_reject_qty ?: 0).toString()) }
    var desc by remember { mutableStateOf("") }
    var remarks by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Deviation · ${slot.hour_slot}") },
        text = {
            Column {
                Text(
                    "Record a deviation for this slot (logged against the QC verification).",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.size(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = good, onValueChange = { good = it.filter(Char::isDigit) },
                        label = { Text("Good") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = reject, onValueChange = { reject = it.filter(Char::isDigit) },
                        label = { Text("Reject") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f)
                    )
                }
                Spacer(Modifier.size(8.dp))
                OutlinedTextField(
                    value = desc, onValueChange = { desc = it },
                    label = { Text("Deviation description") },
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.size(8.dp))
                OutlinedTextField(
                    value = remarks, onValueChange = { remarks = it },
                    label = { Text("Remarks (optional)") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onConfirm(good.toIntOrNull() ?: 0, reject.toIntOrNull() ?: 0, desc.trim(), remarks) },
                enabled = desc.isNotBlank()
            ) { Text("Submit Deviation") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}

@Composable
private fun HoldDialog(
    slot: VerifySlot,
    type: String = "HOLD",
    onDismiss: () -> Unit,
    onConfirm: (reason: String, qty: Int?, remarks: String, photos: List<File>) -> Unit
) {
    var reason by remember { mutableStateOf("") }
    // Qty on hold starts at this entry's produced (good) qty; QC can change it.
    var qty by remember { mutableStateOf((slot.qc_good_qty ?: slot.sup_good_qty)?.takeIf { it > 0 }?.toString() ?: "") }
    var remarks by remember { mutableStateOf("") }
    var photos by remember { mutableStateOf<List<File>>(emptyList()) }
    val ctx = LocalContext.current
    var pending by remember { mutableStateOf<File?>(null) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val f = pending
        if (ok && f != null && f.length() > 0) photos = (photos + f).take(MAX_HOLD_PHOTOS)
        pending = null
    }
    fun takePhoto() {
        val dir = File(ctx.cacheDir, "images").apply { mkdirs() }
        val f = File(dir, "hold_${System.currentTimeMillis()}.jpg")
        pending = f
        val uri: Uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", f)
        camera.launch(uri)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Place QC $type · ${slot.hour_slot}") },
        text = {
            Column {
                Text(
                    if (type == "REWORK") "Pieces go for rework. Blocks scanner shifting for this slot until released."
                    else "Blocks scanner shifting for this slot until released.",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.size(10.dp))
                OutlinedTextField(
                    value = reason, onValueChange = { reason = it },
                    label = { Text("Reason") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.size(8.dp))
                OutlinedTextField(
                    value = qty, onValueChange = { qty = it.filter(Char::isDigit) },
                    label = { Text(if (type == "REWORK") "Qty for rework" else "Qty on hold") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.size(8.dp))
                OutlinedTextField(
                    value = remarks, onValueChange = { remarks = it },
                    label = { Text("Remarks (optional)") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.size(10.dp))
                Text(
                    "Photos (${photos.size}/$MAX_HOLD_PHOTOS) · tap a photo to remove it",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.size(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    photos.forEach { f ->
                        AsyncImage(
                            model = f, contentDescription = "Hold photo",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.size(54.dp)
                                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(6.dp))
                                .clickable { photos = photos - f }
                        )
                    }
                    if (photos.size < MAX_HOLD_PHOTOS) OutlinedButton(
                        onClick = { takePhoto() },
                        shape = RoundedCornerShape(6.dp),
                        contentPadding = PaddingValues(0.dp),
                        modifier = Modifier.size(54.dp)
                    ) { Text("+", fontSize = 22.sp) }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = { onConfirm(reason.trim(), qty.toIntOrNull(), remarks, photos) },
                enabled = reason.isNotBlank()
            ) { Text("Place $type") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}

private const val MAX_HOLD_PHOTOS = 4

@Composable
private fun RejectDialog(
    slot: VerifySlot,
    onDismiss: () -> Unit,
    onConfirm: (reason: String) -> Unit
) {
    var reason by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Reject · ${slot.hour_slot}${if (slot.entries_in_hour > 1) " · " + entryLabel(slot) else ""}") },
        text = {
            Column {
                Text(
                    "Marks this entry Rejected (✕) in the Compliance Summary.",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(Modifier.size(10.dp))
                OutlinedTextField(
                    value = reason, onValueChange = { reason = it },
                    label = { Text("Reason") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            Button(onClick = { onConfirm(reason.trim()) }, enabled = reason.isNotBlank()) { Text("Reject entry") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}
