package com.jmsocean.chat.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import com.jmsocean.chat.data.VmCounts
import kotlinx.coroutines.CancellationException
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.Session
import com.jmsocean.chat.data.VmDetailReply
import com.jmsocean.chat.data.VmEvent
import com.jmsocean.chat.data.VmMeReply
import com.jmsocean.chat.data.VmPassesReply
import com.jmsocean.chat.data.VmStatsReply
import com.jmsocean.chat.data.VmUser
import com.jmsocean.chat.data.VmVisit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// Visitors in JMS Chat: book a visit, approve visitors waiting at the gate, see today's visitors.
// Same rules as the website's visitors.html; the server checks every action (MAIN server only).

private val IST: ZoneId = ZoneId.of("Asia/Kolkata")
private val TIME: DateTimeFormatter = DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH)
private val STAMP: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM, h:mm a", Locale.ENGLISH)
private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE, d MMM", Locale.ENGLISH)
private fun t12(iso: String?): String = runCatching { TIME.format(Instant.parse(iso).atZone(IST)) }.getOrDefault("")
private fun stamp(iso: String?): String = runCatching { STAMP.format(Instant.parse(iso).atZone(IST)) }.getOrDefault("")
private fun istToday(): LocalDate = LocalDate.now(IST)
private fun dayLabel(d: String): String = runCatching {
    val day = LocalDate.parse(d)
    when (day) { istToday() -> "Today"; istToday().plusDays(1) -> "Tomorrow"; istToday().minusDays(1) -> "Yesterday"; else -> DAY.format(day) }
}.getOrDefault(d)
private fun whenText(v: VmVisit): String =
    dayLabel(v.visit_date) + (v.time_from?.takeIf { it.isNotBlank() }?.let { " $it" + (v.time_to?.takeIf { t -> t.isNotBlank() }?.let { t -> "–$t" } ?: "") } ?: "")

private fun statusColor(s: String) = when (s) {
    "booked", "pending" -> Color(0xFFB45309)
    "approved" -> Color(0xFF15803D)
    "inside" -> Color(0xFF1D4ED8)
    "left" -> Color(0xFF475569)
    "rejected", "cancelled" -> Color(0xFFB91C1C)
    else -> Color(0xFF64748B)
}

private val EV_LABEL = mapOf(
    "booked" to "Booked", "auto_approved" to "Booked and approved", "submitted" to "Sent from the gate",
    "details" to "Visitor filled the form", "escalated" to "Sent to department approvers", "approved" to "Approved",
    "rejected" to "Rejected", "cancelled" to "Cancelled", "checked_in" to "Checked in", "checked_out" to "Checked out", "status" to "Status"
)

/** Opens one visit from anywhere (a "Visitor Desk" chat message); MainActivity provides it. */
val LocalOpenVisit = staticCompositionLocalOf<(String) -> Unit> { {} }

private val VISIT_REF = Regex("""Visitor Desk · (VIS-(?:F\d+-)?\d+)""")
/** The visit number at the end of a "Visitor Desk" chat message, if any. */
fun visitRefIn(body: String): String? = VISIT_REF.find(body)?.groupValues?.get(1)

/** "Open visit" under a Visitor Desk message. */
@Composable
fun VisitLink(ref: String) {
    val open = LocalOpenVisit.current
    Text("🪪 Open visit $ref", color = Color(0xFF027EB5), fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
        modifier = Modifier.padding(top = 6.dp).clickable { open(ref) }.padding(vertical = 4.dp))
}

/** Visits shown under chat messages, by number, and when they were loaded (shared by every message). */
private val chatVisits = mutableStateMapOf<String, VmVisit>()
private val chatVisitsAt = HashMap<String, Long>()

/**
 * Under a Visitor Desk message: the visit's current status and, only for people the server
 * allows to decide (can.approve / can.reject), Approve and Reject buttons. The server checks
 * again on every action, so nobody else can approve even with an old screen.
 */
@Composable
fun VisitChatCard(ref: String) {
    var v by remember(ref) { mutableStateOf(chatVisits[ref]) }
    var acting by remember(ref) { mutableStateOf<String?>(null) }
    var reload by remember(ref) { mutableStateOf(0) }
    LaunchedEffect(ref, reload) {
        val fresh = (System.currentTimeMillis() - (chatVisitsAt[ref] ?: 0L)) < 30_000
        if (reload == 0 && fresh && chatVisits[ref] != null) { v = chatVisits[ref]; return@LaunchedEffect }
        runCatching { Api.vmVisit(ref).visit }.onSuccess {
            chatVisits[ref] = it; chatVisitsAt[ref] = System.currentTimeMillis(); v = it
        }
    }
    v?.let { x ->
        Column(Modifier.padding(top = 6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Pill(x.status_label.ifBlank { x.status }, statusColor(x.status))
                if (x.decided_by != null && x.status in listOf("approved", "rejected", "inside", "left")) {
                    Text("by ${x.decided_by}", fontSize = 12.sp, color = Color(0xFF64748B))
                }
            }
            if (x.can.approve || x.can.reject) {
                Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (x.can.approve) Button(onClick = { acting = "approve" },
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF15803D)),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp)) { Text("Approve", fontSize = 14.sp) }
                    if (x.can.reject) OutlinedButton(onClick = { acting = "reject" },
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp)) { Text("Reject", fontSize = 14.sp, color = Color(0xFFB91C1C)) }
                }
            }
        }
        acting?.let { a -> ActionDialog(x, a, onDone = { acting = null; reload++ }, onClose = { acting = null }) }
    }
    VisitLink(ref)
}

private val PassBlue = Color(0xFF4F46E5)
private val InGreen = Color(0xFF15803D)
private val OutOrange = Color(0xFFC2410C)

/** Pass numbers as small blue squares. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PassChips(list: List<Int>, modifier: Modifier = Modifier, big: Boolean = false) {
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        list.forEach { n ->
            Box(Modifier.size(if (big) 48.dp else 28.dp).background(PassBlue, RoundedCornerShape(if (big) 12.dp else 7.dp)), contentAlignment = Alignment.Center) {
                Text("$n", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = if (big) 20.sp else 13.sp)
            }
        }
    }
}

/** The buttons this person may press, said plainly. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ActButtons(v: VmVisit, modifier: Modifier = Modifier, onAct: (String) -> Unit) {
    val c = v.can
    if (!(c.approve || c.reject || c.checkin || c.checkout)) return
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (c.approve) Button(onClick = { onAct("approve") }, colors = ButtonDefaults.buttonColors(containerColor = InGreen)) { Text("✓ Approve") }
        if (c.reject) OutlinedButton(onClick = { onAct("reject") }) { Text("✕ Reject", color = Color(0xFFB91C1C)) }
        if (c.checkin) Button(onClick = { onAct("checkin") }, colors = ButtonDefaults.buttonColors(containerColor = InGreen)) { Text("→ Check in · give pass") }
        if (c.checkout) Button(onClick = { onAct("checkout") }, colors = ButtonDefaults.buttonColors(containerColor = OutOrange)) {
            Text("← Check out" + if (v.passes.isNotEmpty()) " · take pass ${v.passes.joinToString(", ")}" else "")
        }
    }
}

/** Check in: how many people came, then tap the number of each pass handed over. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CheckinDialog(v: VmVisit, onDone: () -> Unit, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var p by remember { mutableStateOf<VmPassesReply?>(null) }
    var head by remember { mutableStateOf(1) }
    var sel by remember { mutableStateOf(listOf<Int>()) }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf("") }
    LaunchedEffect(v.visit_no) {
        runCatching { Api.vmPasses(v.visit_no) }
            .onSuccess { p = it; head = it.people.coerceIn(1, 50) }
            .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show(); onClose() }
    }
    val r = p
    val total = r?.total ?: 0
    val used = r?.used?.associateBy { it.no } ?: emptyMap()
    val free = total - used.size
    val ok = r != null && (total == 0 || sel.size == head)
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("→ Check in ${v.visitor_name}") },
        text = {
            if (r == null) LinearProgressIndicator(Modifier.fillMaxWidth(), color = Green)
            else Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (v.blocked) Text("⚠ This mobile is on the visitor blocklist. Check with the host first.", fontSize = 13.sp, color = Color(0xFFB91C1C), fontWeight = FontWeight.SemiBold)
                Text("1  How many people came in?", fontWeight = FontWeight.Bold)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedButton(onClick = { if (head > 1) { head--; if (sel.size > head) sel = sel.take(head) } }) { Text("−", fontSize = 22.sp) }
                    Text("$head", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold)
                    OutlinedButton(onClick = {
                        if (head < 50 && (total == 0 || head < free)) head++ else msg = "Only $free passes are free"
                    }) { Text("+", fontSize = 22.sp) }
                    if (r.people > 1) Text("Booked for ${r.people}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (total > 0) {
                    Text("2  Tap the pass number you give each person · ${sel.size} of $head", fontWeight = FontWeight.Bold,
                        color = if (sel.size == head) InGreen else MaterialTheme.colorScheme.onSurface)
                    Text("$free of $total passes free · faded = with someone inside", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        (1..total).forEach { no ->
                            val taken = used[no] != null
                            val on = no in sel
                            Box(
                                Modifier.size(46.dp)
                                    .background(if (on) PassBlue else if (taken) MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f) else MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(11.dp))
                                    .clickable(enabled = !taken) {
                                        msg = ""
                                        sel = when {
                                            on -> sel - no
                                            sel.size < head -> (sel + no).sorted()
                                            head == 1 -> listOf(no)
                                            else -> { msg = "$head passes picked. Tap one to free it, or + for one more person."; sel }
                                        }
                                    },
                                contentAlignment = Alignment.Center
                            ) {
                                Text("$no", fontWeight = FontWeight.ExtraBold, fontSize = 17.sp,
                                    color = if (on) Color.White else if (taken) MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.35f) else MaterialTheme.colorScheme.onSurface)
                            }
                        }
                    }
                }
                if (msg.isNotBlank()) Text(msg, fontSize = 12.sp, color = Color(0xFFB91C1C))
            }
        },
        confirmButton = {
            Button(enabled = ok && !busy, colors = ButtonDefaults.buttonColors(containerColor = InGreen), onClick = {
                busy = true
                scope.launch {
                    runCatching { Api.vmCheckin(v.visit_no, head, sel) }
                        .onSuccess { Toast.makeText(ctx, if (sel.isEmpty()) "Checked in" else "Checked in · pass ${sel.joinToString(", ")}", Toast.LENGTH_SHORT).show(); onDone() }
                        .onFailure { busy = false; msg = it.message ?: "Could not check in" }
                }
            }) {
                Text(when {
                    total == 0 -> "Check in"
                    ok -> "Check in · pass ${sel.joinToString(", ")}"
                    else -> "Pick ${head - sel.size} more"
                })
            }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onClose) { Text("Back") } }
    )
}

/** Check out: take back the numbered passes. */
@Composable
private fun CheckoutDialog(v: VmVisit, onDone: () -> Unit, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("← Check out ${v.visitor_name}") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(v.visit_no + (v.checkin_at?.let { " · in since ${t12(it)}" } ?: "") + if (v.people_count > 1) " · ${v.people_count} people" else "",
                    fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (v.passes.isNotEmpty()) {
                    Text(if (v.passes.size > 1) "Take back these ${v.passes.size} visitor passes" else "Take back this visitor pass", fontWeight = FontWeight.Bold)
                    PassChips(v.passes, big = true)
                } else Text("No visitor pass was given at check-in.", fontSize = 13.sp)
            }
        },
        confirmButton = {
            Button(enabled = !busy, colors = ButtonDefaults.buttonColors(containerColor = OutOrange), onClick = {
                busy = true
                scope.launch {
                    runCatching { Api.vmAction(v.visit_no, "checkout") }
                        .onSuccess { Toast.makeText(ctx, if (v.passes.isEmpty()) "Checked out" else "Checked out · pass ${v.passes.joinToString(", ")} back", Toast.LENGTH_SHORT).show(); onDone() }
                        .onFailure { busy = false; Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                }
            }) { Text(if (v.passes.isEmpty()) "Check out" else "Passes collected · check out") }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onClose) { Text("Back") } }
    )
}

@Composable
private fun Pill(text: String, color: Color) {
    Text(text, color = color, fontSize = 11.sp, fontWeight = FontWeight.Bold,
        modifier = Modifier.background(color.copy(alpha = 0.12f), RoundedCornerShape(20.dp)).padding(horizontal = 8.dp, vertical = 2.dp))
}

private fun photoBitmap(data: String?): ImageBitmap? = runCatching {
    val bytes = Base64.decode(data!!.substringAfter("base64,"), Base64.DEFAULT)
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
}.getOrNull()

private fun shareUrl(v: VmVisit): String? = v.pass_path?.let { Api.base + it }
private fun shareText(v: VmVisit, url: String) =
    "Your visit to ${v.factory_name} on ${runCatching { DAY.format(LocalDate.parse(v.visit_date)) }.getOrDefault(v.visit_date)}" +
        (v.time_from?.takeIf { it.isNotBlank() }?.let { " at $it" } ?: "") +
        " is booked. Open this link to fill your details and get your gate pass: $url"

/** Approve / reject / cancel / check-in / check-out with an optional (or required) note. */
@Composable
private fun ActionDialog(v: VmVisit, action: String, onDone: () -> Unit, onClose: () -> Unit) {
    if (action == "checkin") return CheckinDialog(v, onDone, onClose)
    if (action == "checkout") return CheckoutDialog(v, onDone, onClose)
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val needNote = action == "approve" && v.can.note_required
    val title = when (action) {
        "approve" -> "Approve ${v.visitor_name}?"; "reject" -> "Reject ${v.visitor_name}?"; "cancel" -> "Cancel this visit?"
        "checkin" -> "Check in ${v.visitor_name}?"; else -> "Check out ${v.visitor_name}?"
    }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (v.blocked) Text("⚠ This mobile is on the visitor blocklist" + (v.block_reason?.takeIf { it.isNotBlank() }?.let { ": $it" } ?: "") + ".",
                    fontSize = 13.sp, color = Color(0xFFB91C1C), fontWeight = FontWeight.SemiBold)
                if (needNote && !v.blocked) Text("You are not the host or an approver of ${v.department}. Write how the host confirmed.", fontSize = 13.sp)
                OutlinedTextField(value = note, onValueChange = { note = it.take(500) }, modifier = Modifier.fillMaxWidth(),
                    label = { Text(when { needNote && v.blocked -> "Why you allow this visitor *"; needNote -> "How it was confirmed *"; action == "reject" -> "Reason (the host is told)"; else -> "Note (optional)" }) })
            }
        },
        confirmButton = {
            TextButton(enabled = !busy, onClick = go@{
                if (needNote && note.isBlank()) { Toast.makeText(ctx, if (v.blocked) "Write why you allow this visitor" else "Write how the host confirmed", Toast.LENGTH_SHORT).show(); return@go }
                busy = true
                scope.launch {
                    runCatching { Api.vmAction(v.visit_no, action, note.trim()) }
                        .onSuccess {
                            Toast.makeText(ctx, when (action) { "approve" -> "Approved"; "reject" -> "Rejected"; "cancel" -> "Cancelled"; "checkin" -> "Checked in"; else -> "Checked out" }, Toast.LENGTH_SHORT).show()
                            onDone()
                        }
                        .onFailure { busy = false; Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                }
            }) { Text(when (action) { "approve" -> "Approve"; "reject" -> "Reject"; "cancel" -> "Cancel visit"; "checkin" -> "Check in"; else -> "Check out" },
                color = if (action == "reject" || action == "cancel") Color(0xFFB91C1C) else Color(0xFF15803D)) }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onClose) { Text("Back") } }
    )
}

/** List: my visitors, approvals waiting for me, and (security / approvers) today's register. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VisitorsScreen(onBack: () -> Unit, onOpen: (String) -> Unit, onBook: () -> Unit) {
    var meta by remember { mutableStateOf<VmMeReply?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    var sel by remember { mutableStateOf("mine") }
    var rows by remember { mutableStateOf<List<VmVisit>?>(null) }
    // All visitors: a range chip, or a day / month picked on a dashboard graph
    var page by remember { mutableStateOf(1) }
    var status by remember { mutableStateOf("") }
    var site by remember { mutableStateOf<Int?>(null) }
    var counts by remember { mutableStateOf<VmCounts?>(null) }
    var listError by remember { mutableStateOf<String?>(null) }
    var allRange by remember { mutableStateOf("30") }
    var allPick by remember { mutableStateOf<Pair<String, String>?>(null) }
    var names by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var waiting by remember { mutableStateOf(0) }
    var reload by remember { mutableStateOf(0) }
    var query by remember { mutableStateOf("") }
    var acting by remember { mutableStateOf<Pair<VmVisit, String>?>(null) }
    LaunchedEffect(Unit) { runCatching { Api.vmMe() }.onSuccess { meta = it }.onFailure { failed = it.message } }
    val me = meta?.me
    val tabs = buildList {
        add("mine" to "My visitors")
        // Approvals: only people who decide visits, or when something waits for them (a walk-in for the host)
        if (me != null && (me.is_approver || me.is_admin || waiting > 0)) add("approvals" to "Approvals" + if (waiting > 0) " ($waiting)" else "")
        if (me != null && (me.is_security || me.is_approver || me.is_admin)) add("register" to "Today")
        // Super Admin, Admin, CFO, visitor admins, "All visitors (view only)"
        if (me?.sees_all == true) { add("dash" to "Dashboard"); add("all" to "All visitors") }
    }
    val view = if (tabs.any { it.first == sel }) sel else tabs[0].first
    val allDates: Pair<String, String> = allPick ?: run {
        val t = istToday()
        when (allRange) {
            "today" -> t.toString() to t.toString()
            "7" -> t.minusDays(6).toString() to t.toString()
            "month" -> YearMonth.from(t).let { it.atDay(1).toString() to it.atEndOfMonth().toString() }
            "last" -> YearMonth.from(t).minusMonths(1).let { it.atDay(1).toString() to it.atEndOfMonth().toString() }
            else -> t.minusDays(29).toString() to t.toString()
        }
    }
    LaunchedEffect(view, reload, meta, query, allDates, page, status, site, allRange) {
        if (meta == null || view == "dash") return@LaunchedEffect
        val searchable = view == "register" || view == "all"
        listError = null
        rows = null
        if (searchable && query.isNotEmpty()) delay(350)
        val today = istToday().toString()
        val (f, t) = when (view) { "register" -> today to today; "all" -> allDates; else -> "" to "" }
        runCatching { Api.vmVisits(view, from = f, to = t, q = if (searchable) query.trim() else "",
            status = if (view == "all") status else "", page = page, history = allPick == null && allRange == "history", factory = site) }
            .onSuccess {
                if (view == "all" && page > 1 && it.rows.isEmpty()) { page = 1; return@onSuccess }
                rows = it.rows
                counts = it.counts
                names = names + it.names
                if (view == "approvals") waiting = it.rows.size
            }
            .onFailure {
                if (it is CancellationException) throw it
                listError = it.message ?: "Unable to load visits"
                rows = emptyList()
            }
    }
    LaunchedEffect(meta, reload) {
        if (meta != null) runCatching { Api.vmVisits("approvals") }.onSuccess { waiting = it.rows.size }
    }
    fun nm(u: String?) = u?.let { names[it] ?: it } ?: ""
    val canBook = me?.book_factories?.isNotEmpty() == true
    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                title = { Text("Visitor management", fontWeight = FontWeight.Bold, fontSize = 19.sp) },
                actions = { IconButton(onClick = { reload++ }) { Icon(Icons.Default.Refresh, "Refresh") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Color(0xFF0A355D), titleContentColor = Color.White,
                    navigationIconContentColor = Color.White, actionIconContentColor = Color.White)
            )
        },
        floatingActionButton = {
            if (canBook) FloatingActionButton(onClick = onBook, containerColor = Color(0xFF00A884), contentColor = Color.White) { Icon(Icons.Default.Add, "Book a visit") }
        }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            if (failed != null) { Text(failed ?: "", Modifier.padding(24.dp), color = MaterialTheme.colorScheme.error); return@Column }
            ScrollableTabRow(selectedTabIndex = tabs.indexOfFirst { it.first == view }.coerceAtLeast(0), edgePadding = 8.dp) {
                tabs.forEach { t -> Tab(selected = view == t.first, onClick = { if (view != t.first) { sel = t.first; rows = null; query = ""; page = 1 } }, text = { Text(t.second) }) }
            }
            if (view == "dash") {
                VisitorDashboard(reload) { from, to -> allPick = from to to; sel = "all"; rows = null; query = ""; page = 1; status = ""; site = null }
                return@Column
            }
            if (view == "all") {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, top = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("today" to "Today", "7" to "7 days", "30" to "30 days", "month" to "This month", "last" to "Last month", "history" to "All history").forEach { (k, l) ->
                        FilterChip(selected = allPick == null && allRange == k, onClick = { allRange = k; allPick = null; page = 1 }, label = { Text(l) })
                    }
                }
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("" to "All statuses", "inside" to "Inside", "waiting" to "Waiting", "approved" to "Approved",
                        "overdue" to "Overstay", "passes" to "Holding passes", "left" to "Left", "rejected" to "Rejected").forEach { (key, label) ->
                        FilterChip(selected = status == key, onClick = { status = key; page = 1 }, label = { Text(label) })
                    }
                    val factories = meta?.factories.orEmpty().filter { me?.all_factories?.contains(it.id) == true }
                    if (factories.size > 1) {
                        FilterChip(selected = site == null, onClick = { site = null; page = 1 }, label = { Text("All factories") })
                        factories.forEach { f ->
                            FilterChip(selected = site == f.id, onClick = { site = f.id; page = 1 }, label = { Text(f.name) })
                        }
                    }
                }
                Text(if (allRange == "history" && allPick == null) "All visit dates" else rangeText(allDates), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 14.dp))
            }
            if (view == "register" || view == "all") OutlinedTextField(value = query, onValueChange = { query = it.take(60); page = 1 }, singleLine = true,
                placeholder = { Text("Search name, mobile, company, VIS…") }, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp))
            val list = rows
            val totals = counts
            if (view == "all" && list != null && totals != null && listError == null) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp).background(Color(0xFF103F63), RoundedCornerShape(14.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    listOf("Matches" to totals.total, "Inside" to totals.inside, "Waiting" to totals.waiting, "Overstay" to totals.overdue_count).forEach { (label, n) ->
                        Column { Text("$n", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 20.sp)
                            Text(label, color = Color(0xFFBEE8FD), fontSize = 11.sp) }
                    }
                }
                if (totals.total > 25) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { page-- }, enabled = page > 1) { Text("Previous") }
                    Text("Page $page of ${(totals.total + 24) / 25}", fontSize = 12.sp)
                    TextButton(onClick = { page++ }, enabled = page * 25 < totals.total) { Text("Next") }
                }
            }
            when {
                listError != null -> Text(listError.orEmpty(), Modifier.padding(20.dp), color = MaterialTheme.colorScheme.error)
                meta == null || list == null -> LinearProgressIndicator(Modifier.fillMaxWidth(), color = Green)
                list.isEmpty() -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .45f), RoundedCornerShape(20.dp)).padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(if (view == "approvals") "You're all caught up" else "No matching visits", fontWeight = FontWeight.Bold, fontSize = 20.sp)
                    Text(
                    when (view) {
                        "mine" -> if (canBook) "No visitors in the last 30 days. Tap + to book a visit." else "No visitors for you in the last 30 days. When someone comes to meet you, you can approve them here."
                        "approvals" -> "No requests need your decision."
                        "all" -> "No visitors in this period."
                        else -> "No visitors today yet."
                    }, Modifier.padding(24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedButton(onClick = { reload++ }) { Text("Check again") }
                }
                else -> LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp),
                    contentPadding = PaddingValues(start = 12.dp, top = 12.dp, end = 12.dp, bottom = 90.dp)) {
                    items(list, key = { it.id }) { v ->
                        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(MaterialTheme.colorScheme.surface)
                            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(18.dp))
                            .clickable { onOpen(v.visit_no) }.padding(14.dp)) {
                            Row(verticalAlignment = Alignment.Top) {
                                Avatar(v.visitor_name.ifBlank { "?" }, 36.dp)
                                Spacer(Modifier.width(10.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(v.visitor_name, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                                    Text(listOf(v.visit_no, v.company.ifBlank { null }, if (v.kind == "walkin") "Walk-in" else null).filterNotNull().joinToString(" · "),
                                        fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text(listOf(v.purpose, v.department, "Meeting ${v.host_name.ifBlank { nm(v.host_username) }}").filter { it.isNotBlank() }.joinToString(" · "),
                                        fontSize = 13.sp, maxLines = 3)
                                    Text(whenText(v) + (v.checkin_at?.let { " · in ${t12(it)}" } ?: "") + (v.checkout_at?.let { " · out ${t12(it)}" } ?: "") +
                                        (if (v.people_count > 1) " · ${v.people_count} people" else ""),
                                        fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Pill(v.status_label.ifBlank { v.status }, statusColor(v.status))
                                    if (v.overstay) Pill("Overstay", Color(0xFFDC2626))
                                    if (v.blocked) Pill("Blocklist", Color(0xFFDC2626))
                                }
                            }
                            val location = listOf(v.factory_name, v.gate_name).filter { it.isNotBlank() }.joinToString(" · ")
                            if (location.isNotBlank()) Text(location, Modifier.padding(top = 6.dp), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            if (v.duplicate_inside) Pill("Duplicate inside", Color(0xFFDC2626))
                            if (v.repeat_visit) Pill("Repeat visit", MaterialTheme.colorScheme.primary)
                            if (v.status == "inside" && v.passes.isNotEmpty()) PassChips(v.passes, Modifier.padding(top = 6.dp))
                            ActButtons(v, Modifier.padding(top = 8.dp)) { acting = v to it }
                        }
                    }
                }
            }
        }
    }
    acting?.let { (v, a) -> ActionDialog(v, a, onDone = { acting = null; reload++ }, onClose = { acting = null }) }
}

/** One visit: who, when, photo, what you may do, the visitor's link, and the history. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun VisitScreen(ref: String, onBack: () -> Unit) {
    val ctx = LocalContext.current
    var d by remember { mutableStateOf<VmDetailReply?>(null) }
    var photo by remember { mutableStateOf<ImageBitmap?>(null) }
    var reload by remember { mutableStateOf(0) }
    var acting by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(reload) {
        runCatching { Api.vmVisit(ref) }.onSuccess { r ->
            d = r
            if (r.visit.has_photo && photo == null) runCatching { Api.vmPhoto(ref) }.onSuccess { p ->
                photo = withContext(Dispatchers.Default) { photoBitmap(p) }
            }
        }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    Scaffold(topBar = {
        TopAppBar(
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            title = { Text(d?.visit?.visit_no ?: ref, fontWeight = FontWeight.SemiBold) },
            actions = { IconButton(onClick = { reload++ }) { Icon(Icons.Default.Refresh, "Refresh") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Color(0xFF0A355D), titleContentColor = Color.White,
                navigationIconContentColor = Color.White, actionIconContentColor = Color.White)
        )
    }) body@{ pad ->
        val r = d
        if (r == null) { LinearProgressIndicator(Modifier.padding(pad).fillMaxWidth(), color = Green); return@body }
        val v = r.visit
        val c = v.can
        fun nm(u: String?) = u?.let { if (it == "visitor") "visitor" else if (it == "system") "System" else r.names[it] ?: it } ?: ""
        LazyColumn(Modifier.padding(pad).fillMaxSize(), contentPadding = PaddingValues(16.dp)) {
            item {
                Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .45f), RoundedCornerShape(18.dp)).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    val p = photo
                    if (p != null) Image(p, "Visitor photo", Modifier.size(72.dp).clip(CircleShape), contentScale = ContentScale.Crop)
                    else Avatar(v.visitor_name.ifBlank { "?" }, 72.dp)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(v.visitor_name, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                        Text(if (v.kind == "booked") "Booked by ${nm(v.created_by)}" else "Walk-in (${if (v.at_gate) "at the gate" else "poster link"})",
                            fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(top = 4.dp)) {
                            Pill(v.status_label.ifBlank { v.status }, statusColor(v.status))
                            if (v.overstay) Pill("Overstay", Color(0xFFDC2626))
                            if (v.blocked) Pill("Mobile on blocklist", Color(0xFFDC2626))
                        }
                        if (v.blocked && !v.block_reason.isNullOrBlank()) Text("Blocklist: ${v.block_reason}", fontSize = 12.sp, color = Color(0xFFB91C1C),
                            fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 4.dp))
                    }
                }
                if (r.past_visits > 0) Text("${r.past_visits} earlier visit${if (r.past_visits > 1) "s" else ""}", fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
                val info = listOf(
                    "Mobile" to v.mobile, "Company" to v.company, "Coming from" to v.coming_from, "Purpose" to v.purpose,
                    "Department" to v.department, "Host" to v.host_name.ifBlank { nm(v.host_username) }, "When" to whenText(v),
                    "Factory" to (v.factory_name + if (v.gate_name.isNotBlank()) " · ${v.gate_name}" else ""),
                    "People" to (if (v.people_count > 1) v.people_count.toString() else ""), "Vehicle" to v.vehicle_no, "Items" to v.items,
                    "ID" to (v.id_type?.let { "$it ••${v.id_last4 ?: ""}" } ?: ""),
                    "Decided" to (v.decided_at?.let { "${stamp(it)} by ${nm(v.decided_by)}" + (v.decided_note?.takeIf { n -> n.isNotBlank() }?.let { n -> " · $n" } ?: "") } ?: ""),
                    "Checked in" to (v.checkin_at?.let { "${t12(it)} by ${nm(v.checkin_by)}" } ?: ""),
                    "Checked out" to (v.checkout_at?.let { t12(it) } ?: ""),
                    "Visitor pass" to (if (v.passes.isEmpty()) "" else v.passes.joinToString(", ") + if (v.status == "inside") "" else " (returned)"),
                    "Note" to (v.note ?: "")
                ).filter { it.second.isNotBlank() }
                Column(Modifier.padding(top = 10.dp).fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(10.dp)).padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    info.forEach { (k, x) ->
                        Row { Text("$k: ", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant); Text(x, fontSize = 13.sp, fontWeight = FontWeight.Medium) }
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 10.dp)) {
                    ActButtons(v) { acting = it }
                    if (v.mobile.isNotBlank()) OutlinedButton(onClick = {
                        runCatching { ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:${v.mobile}"))) }
                    }) { Text("📞 Call") }
                    if (c.cancel) TextButton(onClick = { acting = "cancel" }) { Text("Cancel visit", color = Color(0xFFB91C1C)) }
                }
                val url = if (c.share) shareUrl(v) else null
                if (url != null) {
                    Column(Modifier.padding(top = 12.dp).fillMaxWidth().background(Color(0x1A0EA5E9), RoundedCornerShape(10.dp)).padding(10.dp)) {
                        Text("Visitor's link", fontWeight = FontWeight.SemiBold)
                        Text("Send it to the visitor: they add their photo before coming, and the pass opens on the day.", fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = {
                                val text = shareText(v, url)
                                val wa = Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/91${v.mobile.takeLast(10)}?text=${Uri.encode(text)}"))
                                runCatching { ctx.startActivity(wa) }.onFailure { Toast.makeText(ctx, "WhatsApp is not installed", Toast.LENGTH_SHORT).show() }
                            }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00A884))) { Text("WhatsApp") }
                            OutlinedButton(onClick = {
                                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, shareText(v, url))
                                ctx.startActivity(Intent.createChooser(send, "Send the visitor's link"))
                            }) { Text("Share…") }
                        }
                    }
                }
                Text("History", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 14.dp, bottom = 4.dp))
            }
            items(r.events) { e: VmEvent ->
                Column(Modifier.fillMaxWidth().padding(vertical = 5.dp)) {
                    Text((EV_LABEL[e.kind] ?: e.kind) + (if (e.kind == "status" && !e.to_value.isNullOrBlank()) " → ${e.to_value}" else ""),
                        fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    Text("${nm(e.by_user)} · ${stamp(e.created_at)}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    e.note?.takeIf { it.isNotBlank() }?.let { Text(it, fontSize = 13.sp, modifier = Modifier.padding(top = 2.dp)) }
                }
            }
        }
        acting?.let { a -> ActionDialog(v, a, onDone = { acting = null; reload++ }, onClose = { acting = null }) }
    }
}

/** Book a visit (bookers, approvers of a department, visitor admins). */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun VisitBookScreen(onBack: () -> Unit, onDone: (String) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var meta by remember { mutableStateOf<VmMeReply?>(null) }
    var factory by remember { mutableStateOf<Int?>(null) }
    var dept by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var mobile by remember { mutableStateOf("") }
    var company by remember { mutableStateOf("") }
    var from by remember { mutableStateOf("") }
    var purpose by remember { mutableStateOf("Meeting") }
    var host by remember { mutableStateOf<String?>(null) }      // null = me
    var hostQuery by remember { mutableStateOf("") }
    var hostHits by remember { mutableStateOf<List<VmUser>>(emptyList()) }
    var hostNames by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var day by remember { mutableStateOf(istToday()) }
    var tFrom by remember { mutableStateOf("") }
    var tTo by remember { mutableStateOf("") }
    var people by remember { mutableStateOf("1") }
    var vehicle by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        runCatching { Api.vmMe() }.onSuccess { m ->
            meta = m
            factory = m.default_factory?.takeIf { it in m.me.book_factories } ?: m.me.book_factories.firstOrNull()
        }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    LaunchedEffect(hostQuery) {
        val q = hostQuery.trim()
        if (q.length < 2) { hostHits = emptyList(); return@LaunchedEffect }
        delay(300)
        runCatching { Api.vmUsers(q) }.onSuccess { hostHits = it.users.take(8); hostNames = hostNames + it.names }
    }
    fun pickTime(cur: String, set: (String) -> Unit) {
        val h = cur.substringBefore(':').toIntOrNull() ?: 10
        val m = cur.substringAfter(':', "").toIntOrNull() ?: 0
        TimePickerDialog(ctx, { _, hh, mm -> set("%02d:%02d".format(hh, mm)) }, h, m, false).show()
    }
    Scaffold(topBar = {
        TopAppBar(
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            title = { Text("Book a visit", fontWeight = FontWeight.SemiBold) },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Color(0xFF0A355D), titleContentColor = Color.White, navigationIconContentColor = Color.White)
        )
    }) { pad ->
        val m = meta
        if (m == null) { LinearProgressIndicator(Modifier.padding(pad).fillMaxWidth(), color = Green); return@Scaffold }
        val facs = m.factories.filter { it.id in m.me.book_factories }
        if (facs.isEmpty()) {
            Text("You cannot book visits yet. Ask a visitor admin to add you as a booker (JMS → Visitors → Settings).", Modifier.padding(pad).padding(24.dp))
            return@Scaffold
        }
        val depts = factory?.let { m.departments[it.toString()] } ?: emptyList()
        Column(Modifier.padding(pad).fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (facs.size > 1) {
                Text("Factory *", fontWeight = FontWeight.SemiBold)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    facs.forEach { f -> FilterChip(selected = factory == f.id, onClick = { factory = f.id; dept = "" }, label = { Text(f.name) }) }
                }
            }
            Text("Department *", fontWeight = FontWeight.SemiBold)
            if (depts.isEmpty()) Text("No departments are set up for this factory yet. A visitor admin adds them on the website under Visitors → Settings.",
                fontSize = 13.sp, color = MaterialTheme.colorScheme.error)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                depts.forEach { x -> FilterChip(selected = dept == x, onClick = { dept = x }, label = { Text(x) }) }
            }
            OutlinedTextField(value = name, onValueChange = { name = it.take(80) }, label = { Text("Visitor name *") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = mobile, onValueChange = { mobile = it.filter { ch -> ch.isDigit() || ch == '+' || ch == ' ' }.take(16) }, label = { Text("Visitor mobile *") },
                singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone), modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = company, onValueChange = { company = it.take(100) }, label = { Text("Company") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = from, onValueChange = { from = it.take(100) }, label = { Text("Coming from (city)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Text("Purpose", fontWeight = FontWeight.SemiBold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                m.purposes.forEach { p -> FilterChip(selected = purpose == p, onClick = { purpose = p }, label = { Text(p) }) }
            }
            Text("Who they meet", fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(host?.let { hostNames[it] ?: it } ?: "Me (${Session.username ?: ""})", Modifier.weight(1f), fontWeight = FontWeight.Medium)
                if (host != null) TextButton(onClick = { host = null }) { Text("Me") }
            }
            OutlinedTextField(value = hostQuery, onValueChange = { hostQuery = it.take(60) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                label = { Text("Someone else? Search staff") })
            if (hostHits.isNotEmpty()) Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(10.dp))) {
                hostHits.forEach { u ->
                    Text(hostNames[u.username]?.takeIf { it != u.username }?.let { "$it (${u.username})" } ?: u.username,
                        Modifier.fillMaxWidth().clickable { host = u.username; hostQuery = ""; hostHits = emptyList() }.padding(12.dp))
                }
            }
            Text("Date and time", fontWeight = FontWeight.SemiBold)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                val today = istToday()
                FilterChip(selected = day == today, onClick = { day = today }, label = { Text("Today") })
                FilterChip(selected = day == today.plusDays(1), onClick = { day = today.plusDays(1) }, label = { Text("Tomorrow") })
                FilterChip(selected = day > today.plusDays(1), onClick = {
                    DatePickerDialog(ctx, { _, y, mo, dd -> day = LocalDate.of(y, mo + 1, dd) }, day.year, day.monthValue - 1, day.dayOfMonth).apply {
                        datePicker.minDate = System.currentTimeMillis() - 1000
                        datePicker.maxDate = System.currentTimeMillis() + 90L * 86400000
                    }.show()
                }, label = { Text(if (day > today.plusDays(1)) DAY.format(day) else "Pick date…") })
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedButton(onClick = { pickTime(tFrom) { tFrom = it } }) { Text(if (tFrom.isBlank()) "From time" else "From $tFrom") }
                OutlinedButton(onClick = { pickTime(tTo.ifBlank { tFrom }) { tTo = it } }) { Text(if (tTo.isBlank()) "To time" else "To $tTo") }
                if (tFrom.isNotBlank() || tTo.isNotBlank()) TextButton(onClick = { tFrom = ""; tTo = "" }) { Text("Clear") }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = people, onValueChange = { people = it.filter(Char::isDigit).take(2) }, label = { Text("People") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f))
                OutlinedTextField(value = vehicle, onValueChange = { vehicle = it.take(20).uppercase() }, label = { Text("Vehicle no.") }, singleLine = true, modifier = Modifier.weight(2f))
            }
            OutlinedTextField(value = note, onValueChange = { note = it.take(500) }, label = { Text("Note for approver / security") }, modifier = Modifier.fillMaxWidth().height(100.dp))
            Button(
                enabled = !busy, modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00A884)),
                onClick = go@{
                    val digits = mobile.filter(Char::isDigit)
                    val err = when {
                        dept.isBlank() -> "Choose the department"
                        name.trim().length < 2 -> "Enter the visitor's name"
                        digits.length < 10 -> "Enter the visitor's 10-digit mobile"
                        tFrom.isNotBlank() && tTo.isNotBlank() && tTo <= tFrom -> "The end time must be after the start time"
                        else -> null
                    }
                    if (err != null) { Toast.makeText(ctx, err, Toast.LENGTH_SHORT).show(); return@go }
                    busy = true
                    scope.launch {
                        runCatching {
                            Api.vmBook("factory_id" to factory, "department" to dept, "visitor_name" to name.trim(), "mobile" to mobile.trim(),
                                "company" to company.trim(), "coming_from" to from.trim(), "purpose" to purpose, "host_username" to host,
                                "visit_date" to day.toString(), "time_from" to tFrom.ifBlank { null }, "time_to" to tTo.ifBlank { null },
                                "people_count" to (people.toIntOrNull() ?: 1), "vehicle_no" to vehicle.trim(), "note" to note.trim())
                        }.onSuccess {
                            Toast.makeText(ctx, if (it.status == "approved") "✅ ${it.visit_no} booked and approved" else "📅 ${it.visit_no} booked, waiting approval", Toast.LENGTH_LONG).show()
                            onDone(it.visit_no)
                        }.onFailure { busy = false; Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                    }
                }
            ) { Text(if (busy) "Booking…" else "Book visit") }
            Text("If you approve visitors for this department, the visit is approved at once. Otherwise the department approver is asked in JMS Chat.",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Box(Modifier.height(24.dp))
        }
    }
}

// ---------------- dashboard (Super Admin, Admin, CFO, visitor admins) ----------------

private val MON3 = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
private val BAR_VISITS = Color(0xFF397BD7)
private val BAR_CAME = Color(0xFF009D90)

private fun rangeText(r: Pair<String, String>): String {
    val f = DateTimeFormatter.ofPattern("EEE, d MMM", Locale.ENGLISH)
    val a = runCatching { LocalDate.parse(r.first).format(f) }.getOrDefault(r.first)
    val b = runCatching { LocalDate.parse(r.second).format(f) }.getOrDefault(r.second)
    return if (r.first == r.second) a else "$a – $b"
}

/** One bar pair per slot (light = visits, dark = came in); tap a slot for that day / month. */
private data class BarItem(val key: String, val label: String, val visits: Int, val came: Int)

@Composable
private fun BarChart(items: List<BarItem>, onTap: (String) -> Unit) {
    val max = (items.maxOfOrNull { maxOf(it.visits, it.came) } ?: 0).coerceAtLeast(1)
    val scroll = rememberScrollState()
    val peak = items.maxByOrNull { it.came }
    LaunchedEffect(items, scroll.maxValue) {
        if (scroll.maxValue != Int.MAX_VALUE) scroll.scrollTo(scroll.maxValue)
    }
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .35f), RoundedCornerShape(18.dp)).padding(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(10.dp).background(BAR_VISITS, CircleShape))
            Text("  Visits ${items.sumOf { it.visits }}     ", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
            Box(Modifier.size(10.dp).background(BAR_CAME, CircleShape))
            Text("  Arrivals ${items.sumOf { it.came }}", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(scroll).padding(vertical = 10.dp)) {
            items.forEach { b ->
                Column(Modifier.width(54.dp).semantics { contentDescription = "${b.key}, ${b.visits} visits, ${b.came} arrivals" }
                    .clickable { onTap(b.key) }, horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("${b.visits} / ${b.came}", fontSize = 10.sp, maxLines = 1)
                    Row(Modifier.height(110.dp), horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.Bottom) {
                        listOf(b.visits to BAR_VISITS, b.came to BAR_CAME).forEach { (n, tone) ->
                            Box(Modifier.width(15.dp).fillMaxHeight(n.toFloat() / max)
                                .background(Brush.verticalGradient(listOf(tone.copy(alpha=.72f), tone)), RoundedCornerShape(topStart=5.dp,topEnd=5.dp)))
                        }
                    }
                    HorizontalDivider()
                    Text(b.label, fontSize = 11.sp, maxLines = 1)
                }
            }
        }
        Text(if (peak != null && peak.came > 0) "Peak arrivals · ${peak.key} · ${peak.came}" else "No arrivals recorded",
            fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
    }
}

@Composable
private fun StatTile(value: Int, label: String, sub: String = "", modifier: Modifier = Modifier) {
    Column(modifier.background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(14.dp)).padding(12.dp)) {
        Text("$value", fontSize = 26.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
        Text(label, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        if (sub.isNotBlank()) Text(sub, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun DashHead(text: String) {
    Text(text.uppercase(), fontSize = 12.sp, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(top = 14.dp, bottom = 6.dp))
}

@Composable
private fun TilePair(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), content = content)
}

/** Today, this month, day-wise (30 days) and month-wise (12 months); a bar opens All visitors for it. */
@Composable
private fun VisitorDashboard(reload: Int, onPick: (String, String) -> Unit) {
    val ctx = LocalContext.current
    var s by remember { mutableStateOf<VmStatsReply?>(null) }
    LaunchedEffect(reload) {
        runCatching { Api.vmStats() }.onSuccess { s = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    val r = s
    if (r == null) { LinearProgressIndicator(Modifier.fillMaxWidth(), color = Green); return }
    val t = r.today
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp).padding(bottom = 24.dp)) {
        val td = runCatching { LocalDate.parse(t.day).format(DateTimeFormatter.ofPattern("EEE, d MMM", Locale.ENGLISH)) }.getOrDefault(t.day)
        DashHead("Today · $td")
        TilePair { StatTile(t.came, "Came in today", "${t.people} people", Modifier.weight(1f)); StatTile(t.inside, "Inside now", modifier = Modifier.weight(1f)) }
        TilePair { StatTile(t.left, "Left today", modifier = Modifier.weight(1f)); StatTile(t.expected, "Expected", "approved, not come yet", Modifier.weight(1f)) }
        TilePair { StatTile(t.waiting, "Waiting approval", modifier = Modifier.weight(1f)); StatTile(t.visits, "Visits for today", if (t.rejected > 0) "${t.rejected} rejected" else "", Modifier.weight(1f)) }
        val mp = r.month.month.split("-")
        DashHead("This month · ${MON3.getOrElse((mp.getOrNull(1)?.toIntOrNull() ?: 1) - 1) { "" }} ${mp.getOrElse(0) { "" }}")
        TilePair { StatTile(r.month.came, "Came in", "${r.month.people} people", Modifier.weight(1f)); StatTile(r.month.visits, "Visits", modifier = Modifier.weight(1f)) }
        DashHead("Daily traffic · last 30 days")
        BarChart(r.days.map { d ->
            val x = runCatching { LocalDate.parse(d.day) }.getOrNull()
            BarItem(d.day, x?.let { if (it.dayOfMonth == 1 || d == r.days.first()) "${it.dayOfMonth} ${MON3[it.monthValue - 1]}" else "${it.dayOfMonth}" } ?: d.day, d.visits, d.came)
        }) { k -> onPick(k, k) }
        Text("Tap a day to see its visitors.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        DashHead("Monthly traffic · last 12 months")
        BarChart(r.months.map { m ->
            val p = m.month.split("-")
            val mi = (p.getOrNull(1)?.toIntOrNull() ?: 1) - 1
            BarItem(m.month, MON3.getOrElse(mi) { "" } + if (mi == 0 || m == r.months.first()) " ${p[0].takeLast(2)}" else "", m.visits, m.came)
        }) { k ->
            val ym = runCatching { YearMonth.parse(k) }.getOrNull() ?: return@BarChart
            onPick(ym.atDay(1).toString(), ym.atEndOfMonth().toString())
        }
        Text("Tap a month to see its visitors. Came in = by the day they checked in.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
