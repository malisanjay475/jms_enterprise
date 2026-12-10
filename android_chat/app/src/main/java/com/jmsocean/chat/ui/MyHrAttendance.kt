package com.jmsocean.chat.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.HrAttDay
import com.jmsocean.chat.data.HrAttMonth
import com.jmsocean.chat.data.HrHolidaysReply
import com.jmsocean.chat.data.HrLeaveBalancesReply
import com.jmsocean.chat.data.HrLeaveRequest
import com.jmsocean.chat.data.HrRegularization
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// My HR, phase 2: attendance calendar (+ ask a correction), leave (balances, apply, cancel,
// holidays) and approvals for managers / HR. Same rules as the website: the server checks
// every action.

private val IST: ZoneId = ZoneId.of("Asia/Kolkata")
private fun istToday(): LocalDate = LocalDate.now(IST)
private val D_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH)
private val M_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.ENGLISH)
private fun fmtDay(d: String): String = runCatching { D_FMT.format(LocalDate.parse(d.take(10))) }.getOrDefault(d)
private fun n(v: Double): String = if (v % 1.0 == 0.0) v.toLong().toString() else v.toString()
private fun hm(min: Int): String = "${min / 60}h ${String.format(Locale.ENGLISH, "%02d", min % 60)}m"
private val NAVY = Color(0xFF024C81)

/** Colour (text, background) for a day status, matching the website. */
private fun statusColor(status: String): Pair<Color, Color> = when (status) {
    "P" -> Color(0xFF0E9F6E) to Color(0xFFE3F8EF)
    "HD" -> Color(0xFFB45309) to Color(0xFFFFF1D6)
    "A" -> Color(0xFFC0261B) to Color(0xFFFDE8E6)
    "MP" -> Color(0xFFC2410C) to Color(0xFFFFEDD5)
    "H", "HW" -> Color(0xFF7C3AED) to Color(0xFFF1EAFE)
    "L", "HL" -> Color(0xFF00798A) to Color(0xFFDDF3F5)
    "OD" -> Color(0xFF0369A1) to Color(0xFFE0F2FE)
    else -> Color(0xFF5D778A) to Color(0xFFEEF3F7)
}

private fun statusText(status: String, label: String): String = when (status) {
    "pending" -> "Pending"; "approved" -> "Approved"; "rejected" -> "Rejected"; "cancelled" -> "Cancelled"; else -> label
}

@Composable
private fun ACard(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
        .padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@Composable
private fun AMuted(text: String) = Text(text, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun AChip(text: String, fg: Color, bg: Color) {
    Text(text, color = fg, fontSize = 11.sp, fontWeight = FontWeight.Bold,
        modifier = Modifier.background(bg, RoundedCornerShape(7.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
}

@Composable
private fun StatePill(status: String) {
    val (fg, bg) = when (status) {
        "approved" -> Color(0xFF0E9F6E) to Color(0xFFE3F8EF)
        "rejected" -> Color(0xFFD92D20) to Color(0xFFFDECEA)
        "pending" -> Color(0xFFC27803) to Color(0xFFFFF4DC)
        else -> Color(0xFF5D778A) to Color(0xFFEEF3F7)
    }
    AChip(statusText(status, status), fg, bg)
}

private fun pickDate(ctx: Context, start: String, onPick: (String) -> Unit) {
    val d = runCatching { LocalDate.parse(start) }.getOrDefault(istToday())
    DatePickerDialog(ctx, { _, y, m, day -> onPick(LocalDate.of(y, m + 1, day).toString()) }, d.year, d.monthValue - 1, d.dayOfMonth).show()
}

private fun pickTime(ctx: Context, start: String, onPick: (String) -> Unit) {
    val h = start.take(2).toIntOrNull() ?: 9
    val m = start.drop(3).take(2).toIntOrNull() ?: 0
    TimePickerDialog(ctx, { _, hh, mm -> onPick(String.format(Locale.ENGLISH, "%02d:%02d", hh, mm)) }, h, m, true).show()
}

/* ---------------- attendance ---------------- */

/** Month calendar. [user] null = me; a team member's id for their manager / HR. */
@Composable
fun HrAttendanceTab(user: Int?) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var month by remember { mutableStateOf(YearMonth.from(istToday())) }
    var data by remember { mutableStateOf<HrAttMonth?>(null) }
    var reload by remember { mutableStateOf(0) }
    var sheet by remember { mutableStateOf<HrAttDay?>(null) }
    var ask by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(user, month, reload) {
        data = null
        runCatching { Api.hrAttendance(user, month.toString()) }.onSuccess { data = it }
            .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = { month = month.minusMonths(1) }) { Text("‹ Prev") }
        Text(M_FMT.format(month.atDay(1)), Modifier.weight(1f), textAlign = TextAlign.Center, fontWeight = FontWeight.Bold)
        TextButton(onClick = { month = month.plusMonths(1) }, enabled = month < YearMonth.from(istToday()).plusMonths(1)) { Text("Next ›") }
    }
    val d = data
    if (d == null) { LinearProgressIndicator(Modifier.fillMaxWidth().padding(12.dp)); return }
    val s = d.summary
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf(
            Triple(n(s.present), "Present", statusColor("P")),
            Triple(n(s.absent), "Absent", statusColor("A")),
            Triple(n(s.paid_leave + s.unpaid_leave), "Leave", statusColor("L")),
            Triple("${s.late_marks}", "Late", Color(0xFFC27803) to Color(0xFFFFF4DC)),
            Triple(hm(s.ot_minutes), "Overtime", statusColor("OD")),
            Triple(n(s.payable_days), "Paid days", Color(0xFF024C81) to Color(0xFFEEF5FA))
        ).forEach { (v, l, c) ->
            Column(Modifier.background(c.second, RoundedCornerShape(14.dp)).padding(horizontal = 14.dp, vertical = 10.dp)) {
                Text(v, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = c.first)
                Text(l, fontSize = 11.sp, color = c.first)
            }
        }
    }
    if (s.missed_punch > 0 || s.late_cut > 0) ACard {
        if (s.missed_punch > 0) Text("⚠️ ${s.missed_punch} day(s) with a single punch count as absent until corrected.", fontSize = 13.sp)
        if (s.late_cut > 0) Text("⏰ ${s.late_marks} late marks: ${n(s.late_cut)} day cut this month.", fontSize = 13.sp)
    }
    ACard {
        Row(Modifier.fillMaxWidth()) {
            listOf("M", "T", "W", "T", "F", "S", "S").forEach { Text(it, Modifier.weight(1f), textAlign = TextAlign.Center, fontSize = 11.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        val lead = month.atDay(1).dayOfWeek.value - 1
        val cells: List<HrAttDay?> = List(lead) { null } + d.days
        cells.chunked(7).forEach { week ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (i in 0 until 7) {
                    val day = week.getOrNull(i)
                    Box(Modifier.weight(1f).aspectRatio(0.82f)) {
                        if (day != null) DayCell(day, day.day == d.today) { if (day.status != "FUTURE") sheet = day }
                    }
                }
            }
        }
        AMuted("Tap a day for punches and details.")
    }
    if (d.can.self || user == null) ACard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("✏️ Corrections", fontWeight = FontWeight.Bold, fontSize = 16.sp, modifier = Modifier.weight(1f))
            OutlinedButton(onClick = { ask = istToday().toString() }) { Text("Ask") }
        }
        AMuted("Forgot to punch, or out on company work? Ask; your manager approves it.")
        if (d.regularizations.isEmpty()) AMuted("No corrections this month.")
        d.regularizations.forEachIndexed { i, r ->
            if (i > 0) HorizontalDivider()
            RegRow(r, own = true) {
                scope.launch {
                    runCatching { Api.hrCancelRegularization(r.id) }.onSuccess { reload++ }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                }
            }
        }
    }
    ACard {
        Text("🕘 Shift", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        AMuted("Shift: ${if (d.shift == "AUTO") "auto (from your punch)" else d.shift} · weekly off: ${d.weekly_off.joinToString { listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")[it] }.ifBlank { "-" }}")
        if (s.comp_off_earned > 0) AMuted("Comp-off earned this month: ${n(s.comp_off_earned)} day(s)")
    }
    sheet?.let { day ->
        AlertDialog(onDismissRequest = { sheet = null },
            title = { Text(fmtDay(day.day)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    val (fg, bg) = statusColor(day.status)
                    Row(verticalAlignment = Alignment.CenterVertically) { AChip(day.code.ifBlank { day.status }, fg, bg); Spacer(Modifier.width(8.dp)); Text(day.label, fontWeight = FontWeight.SemiBold) }
                    day.holiday?.let { Text("🎉 $it") }
                    day.leave_code?.let { Text("Leave: $it") }
                    Text("In ${day.inTime ?: "-"} · Out ${day.outTime ?: "-"}")
                    if (day.worked_minutes > 0) Text("Worked ${hm(day.worked_minutes)}${day.shift?.let { " · shift $it" } ?: ""}")
                    if (day.late_minutes > 0) Text("Late by ${day.late_minutes} min", color = Color(0xFFC27803))
                    if (day.ot_minutes > 0) Text("Overtime ${hm(day.ot_minutes)}", color = Color(0xFF0369A1))
                    day.override?.let { o -> AMuted("Corrected${if (o.source == "regularization") " (approved request)" else " by HR"}: ${o.reason ?: ""}") }
                }
            },
            confirmButton = { TextButton(onClick = { sheet = null }) { Text("Close") } },
            dismissButton = {
                if ((d.can.self || user == null) && day.day <= d.today) TextButton(onClick = { ask = day.day; sheet = null }) { Text("Ask correction") }
            })
    }
    ask?.let { start -> RegDialog(start, onDismiss = { ask = null }) { ask = null; reload++ } }
}

@Composable
private fun DayCell(d: HrAttDay, today: Boolean, onClick: () -> Unit) {
    val (fg, bg) = statusColor(d.status)
    val future = d.status == "FUTURE"
    Column(Modifier.fillMaxWidth().background(if (future) MaterialTheme.colorScheme.surface else bg.copy(alpha = 0.55f), RoundedCornerShape(10.dp))
        .border(if (today) 2.dp else 1.dp, if (today) NAVY else MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(10.dp))
        .clickable(enabled = !future, onClick = onClick).padding(4.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.SpaceBetween) {
        Text(d.day.takeLast(2).trimStart('0'), fontWeight = FontWeight.Bold, fontSize = 13.sp)
        if (!future && d.status != "PENDING" && d.status != "NA") Text(d.code, color = fg, fontWeight = FontWeight.ExtraBold, fontSize = 11.sp, maxLines = 1)
        if (d.late_minutes > 0 && d.present > 0) Box(Modifier.width(14.dp).heightIn(min = 3.dp).background(Color(0xFFFAAC24), RoundedCornerShape(2.dp)))
    }
}

@Composable
private fun RegRow(r: HrRegularization, own: Boolean, onCancel: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(fmtDay(r.day), fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            StatePill(r.status)
        }
        AMuted(if (r.kind == "on_duty") "On duty${if (r.od_half) " (half day)" else ""}" else "In ${r.in_time} · out ${r.out_time}")
        Text(r.reason, fontSize = 13.sp)
        r.decision_note?.let { AMuted("${r.decided_by ?: ""}: $it") }
        if (own && r.status == "pending") TextButton(onClick = onCancel) { Text("Cancel", color = Color(0xFFD92D20)) }
    }
}

@Composable
private fun RegDialog(start: String, onDismiss: () -> Unit, onSent: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var day by remember { mutableStateOf(start) }
    var kind by remember { mutableStateOf("missed_punch") }
    var inT by remember { mutableStateOf("09:00") }
    var outT by remember { mutableStateOf("17:30") }
    var half by remember { mutableStateOf(false) }
    var reason by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(onDismissRequest = onDismiss, title = { Text("Ask for a correction") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { pickDate(ctx, day) { day = it } }, modifier = Modifier.fillMaxWidth()) { Text("📅 ${fmtDay(day)}") }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(selected = kind == "missed_punch", onClick = { kind = "missed_punch" }, label = { Text("Missed punch") })
                    FilterChip(selected = kind == "on_duty", onClick = { kind = "on_duty" }, label = { Text("On duty") })
                }
                if (kind == "missed_punch") Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(onClick = { pickTime(ctx, inT) { inT = it } }, modifier = Modifier.weight(1f)) { Text("In $inT") }
                    OutlinedButton(onClick = { pickTime(ctx, outT) { outT = it } }, modifier = Modifier.weight(1f)) { Text("Out $outT") }
                } else Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(selected = !half, onClick = { half = false }, label = { Text("Full day") })
                    FilterChip(selected = half, onClick = { half = true }, label = { Text("Half day") })
                }
                OutlinedTextField(value = reason, onValueChange = { reason = it.take(500) }, modifier = Modifier.fillMaxWidth(),
                    placeholder = { Text("Reason, e.g. card did not read at the gate") })
            }
        },
        confirmButton = {
            Button(enabled = !busy && reason.isNotBlank(), colors = ButtonDefaults.buttonColors(containerColor = NAVY), onClick = {
                busy = true
                scope.launch {
                    runCatching { Api.hrRegularize(day, kind, if (kind == "missed_punch") inT else null, if (kind == "missed_punch") outT else null, half, reason.trim()) }
                        .onSuccess { Toast.makeText(ctx, "Sent for approval", Toast.LENGTH_SHORT).show(); onSent() }
                        .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                    busy = false
                }
            }) { Text(if (busy) "Sending…" else "Send") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } })
}

/* ---------------- leave ---------------- */

@Composable
fun HrLeaveTab() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val year = istToday().year
    var bal by remember { mutableStateOf<HrLeaveBalancesReply?>(null) }
    var reqs by remember { mutableStateOf<List<HrLeaveRequest>?>(null) }
    var hols by remember { mutableStateOf<HrHolidaysReply?>(null) }
    var reload by remember { mutableStateOf(0) }
    var apply by remember { mutableStateOf(false) }
    LaunchedEffect(reload) {
        runCatching { Api.hrLeaveBalances(year) }.onSuccess { bal = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        runCatching { Api.hrLeaveRequests("mine", year) }.onSuccess { reqs = it.rows }
        runCatching { Api.hrHolidays(year) }.onSuccess { hols = it }
    }
    val b = bal
    ACard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("🌴 Leave balance $year", fontWeight = FontWeight.Bold, fontSize = 16.sp, modifier = Modifier.weight(1f))
            Button(onClick = { apply = true }, enabled = b != null, colors = ButtonDefaults.buttonColors(containerColor = NAVY)) { Text("Apply") }
        }
        if (b == null) LinearProgressIndicator(Modifier.fillMaxWidth())
        else Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            b.balances.forEach { t ->
                Column(Modifier.width(132.dp).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(14.dp)).padding(10.dp)) {
                    Text(t.code + if (!t.paid) " · unpaid" else "", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(t.name, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    Text(if (t.balance_check) n(t.available ?: 0.0) else "∞", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = NAVY)
                    AMuted("Taken ${n(t.taken)}${if (t.pending > 0) " · pending ${n(t.pending)}" else ""}")
                }
            }
        }
    }
    ACard {
        Text("📋 My leave", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        val r = reqs
        when {
            r == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            r.isEmpty() -> AMuted("No leave applied this year.")
            else -> r.forEachIndexed { i, x ->
                if (i > 0) HorizontalDivider()
                LeaveRow(x, cancellable = x.status == "pending" || (x.status == "approved" && x.from_day > istToday().toString())) {
                    scope.launch {
                        runCatching { Api.hrCancelLeave(x.id) }.onSuccess { Toast.makeText(ctx, "Leave cancelled", Toast.LENGTH_SHORT).show(); reload++ }
                            .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                    }
                }
            }
        }
    }
    hols?.let { h ->
        ACard {
            Text("🎉 Holidays $year", fontWeight = FontWeight.Bold, fontSize = 16.sp)
            if (h.rows.isEmpty()) AMuted("HR has not added holidays yet.")
            h.rows.forEach { x ->
                val past = x.day < istToday().toString()
                Row { Text(x.name, Modifier.weight(1f), color = if (past) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface); AMuted(fmtDay(x.day)) }
            }
        }
    }
    if (apply && b != null) ApplyDialog(b, onDismiss = { apply = false }) { apply = false; reload++ }
}

@Composable
private fun LeaveRow(x: HrLeaveRequest, cancellable: Boolean, onCancel: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${x.leave_code} · ${n(x.days)} day(s)", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            StatePill(x.status)
        }
        AMuted(if (x.from_day == x.to_day) fmtDay(x.from_day) + if (x.half != "none") " (${x.half} half)" else "" else "${fmtDay(x.from_day)} – ${fmtDay(x.to_day)}")
        Text(x.reason, fontSize = 13.sp)
        x.decision_note?.let { AMuted("${x.decided_by ?: ""}: $it") }
        if (cancellable) TextButton(onClick = onCancel) { Text("Cancel leave", color = Color(0xFFD92D20)) }
    }
}

@Composable
private fun ApplyDialog(b: HrLeaveBalancesReply, onDismiss: () -> Unit, onDone: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val first = b.balances.firstOrNull { !it.balance_check || (it.available ?: 0.0) > 0 } ?: b.balances.firstOrNull()
    var code by remember { mutableStateOf(first?.code ?: "") }
    var from by remember { mutableStateOf(istToday().toString()) }
    var to by remember { mutableStateOf(istToday().toString()) }
    var half by remember { mutableStateOf("none") }
    var reason by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val type = b.balances.firstOrNull { it.code == code }
    AlertDialog(onDismissRequest = onDismiss, title = { Text("Apply for leave") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    b.balances.forEach { t ->
                        FilterChip(selected = code == t.code, onClick = { code = t.code; if (!t.allow_half) half = "none" },
                            label = { Text(if (t.balance_check) "${t.code} (${n(t.available ?: 0.0)})" else t.code) })
                    }
                }
                type?.let { AMuted(it.name) }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(onClick = { pickDate(ctx, from) { from = it; if (to < it) to = it } }, modifier = Modifier.weight(1f)) { Text("From ${fmtDay(from)}", fontSize = 12.sp) }
                    OutlinedButton(onClick = { pickDate(ctx, to) { to = it; half = if (it != from) "none" else half } }, modifier = Modifier.weight(1f)) { Text("To ${fmtDay(to)}", fontSize = 12.sp) }
                }
                if (from == to && type?.allow_half != false) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("none" to "Full", "first" to "1st half", "second" to "2nd half").forEach { (k, l) ->
                        FilterChip(selected = half == k, onClick = { half = k }, label = { Text(l) })
                    }
                }
                OutlinedTextField(value = reason, onValueChange = { reason = it.take(500) }, modifier = Modifier.fillMaxWidth(), placeholder = { Text("Reason") })
                AMuted("Weekly offs and holidays inside the dates are not counted.")
            }
        },
        confirmButton = {
            Button(enabled = !busy && reason.isNotBlank() && code.isNotBlank(), colors = ButtonDefaults.buttonColors(containerColor = NAVY), onClick = {
                busy = true
                scope.launch {
                    runCatching { Api.hrApplyLeave(code, from, to, half, reason.trim()) }
                        .onSuccess { Toast.makeText(ctx, "Applied: ${n(it.days)} day(s). Your manager is told.", Toast.LENGTH_LONG).show(); onDone() }
                        .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                    busy = false
                }
            }) { Text(if (busy) "Sending…" else "Apply") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } })
}

/* ---------------- approvals (manager / HR) ---------------- */

@Composable
fun HrApprovalsTab() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var leave by remember { mutableStateOf<List<HrLeaveRequest>?>(null) }
    var regs by remember { mutableStateOf<List<HrRegularization>?>(null) }
    var reload by remember { mutableStateOf(0) }
    var reject by remember { mutableStateOf<Pair<String, Int>?>(null) }
    LaunchedEffect(reload) {
        runCatching { Api.hrLeaveRequests("approvals") }.onSuccess { leave = it.rows }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        runCatching { Api.hrRegularizations("approvals") }.onSuccess { regs = it.rows }
    }
    fun decide(kind: String, id: Int, approve: Boolean, note: String?) {
        scope.launch {
            runCatching { if (kind == "leave") Api.hrDecideLeave(id, approve, note) else Api.hrDecideRegularization(id, approve, note) }
                .onSuccess { Toast.makeText(ctx, if (approve) "Approved" else "Rejected", Toast.LENGTH_SHORT).show(); reload++ }
                .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        }
    }
    ACard {
        Text("🌴 Leave to approve", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        val l = leave
        when {
            l == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            l.isEmpty() -> AMuted("Nothing waiting.")
            else -> l.forEachIndexed { i, x ->
                if (i > 0) HorizontalDivider()
                Text("${x.full_name} · ${x.leave_code} ${n(x.days)} day(s)", fontWeight = FontWeight.SemiBold)
                AMuted(if (x.from_day == x.to_day) fmtDay(x.from_day) + if (x.half != "none") " (${x.half} half)" else "" else "${fmtDay(x.from_day)} – ${fmtDay(x.to_day)}")
                Text(x.reason, fontSize = 13.sp)
                DecideButtons(onApprove = { decide("leave", x.id, true, null) }, onReject = { reject = "leave" to x.id })
            }
        }
    }
    ACard {
        Text("✏️ Attendance corrections", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        val r = regs
        when {
            r == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            r.isEmpty() -> AMuted("Nothing waiting.")
            else -> r.forEachIndexed { i, x ->
                if (i > 0) HorizontalDivider()
                Text("${x.full_name} · ${fmtDay(x.day)}", fontWeight = FontWeight.SemiBold)
                AMuted(if (x.kind == "on_duty") "On duty${if (x.od_half) " (half day)" else ""}" else "Missed punch: in ${x.in_time} · out ${x.out_time}")
                Text(x.reason, fontSize = 13.sp)
                DecideButtons(onApprove = { decide("reg", x.id, true, null) }, onReject = { reject = "reg" to x.id })
            }
        }
    }
    reject?.let { (kind, id) ->
        var note by remember(kind, id) { mutableStateOf("") }
        AlertDialog(onDismissRequest = { reject = null }, title = { Text("Reject") },
            text = { OutlinedTextField(value = note, onValueChange = { note = it.take(300) }, modifier = Modifier.fillMaxWidth(), placeholder = { Text("Reason (the employee sees it)") }) },
            confirmButton = { Button(enabled = note.isNotBlank(), onClick = { decide(kind, id, false, note.trim()); reject = null }) { Text("Reject") } },
            dismissButton = { TextButton(onClick = { reject = null }) { Text("Back") } })
    }
}

@Composable
private fun DecideButtons(onApprove: () -> Unit, onReject: () -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = onApprove, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0E9F6E))) { Text("Approve") }
        OutlinedButton(onClick = onReject) { Text("Reject", color = Color(0xFFD92D20)) }
    }
}
