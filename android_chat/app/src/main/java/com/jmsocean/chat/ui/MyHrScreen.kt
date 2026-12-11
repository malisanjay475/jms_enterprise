package com.jmsocean.chat.ui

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
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.HrAppraisal
import com.jmsocean.chat.data.HrCan
import com.jmsocean.chat.data.HrChecklist
import com.jmsocean.chat.data.HrGoal
import com.jmsocean.chat.data.HrMeReply
import com.jmsocean.chat.data.HrPeriodReply
import com.jmsocean.chat.data.HrScore
import com.jmsocean.chat.data.HrTeamReply
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId

// My HR in JMS Chat: today's KRA checklist, my goals (enter progress), my appraisal
// (self review), my record (PAN / bank masked by the server) and, for managers, the team.
// Same rules as the website page hr_performance.html; the server checks every action.

private val OK = Color(0xFF0E9F6E)
private val WARN = Color(0xFFC27803)
private val BAD = Color(0xFFD92D20)
private val INK = Color(0xFF024C81)
private fun tone(v: Double?) = when { v == null -> Color(0xFF94A3B8); v >= 80 -> OK; v >= 50 -> WARN; else -> BAD }
private fun pct(v: Double?) = if (v == null) "–" else "${Math.round(v)}%"
private fun num(v: Double?) = if (v == null) "–" else if (v % 1.0 == 0.0) v.toLong().toString() else v.toString()
private fun gradeColor(g: String) = when (g) { "A+" -> Color(0xFF15803D); "A" -> Color(0xFF0369A1); "B" -> Color(0xFF00929E); "C" -> Color(0xFFB45309); "D" -> Color(0xFFB42318); else -> Color(0xFF64748B) }
private fun today(): String = LocalDate.now(ZoneId.of("Asia/Kolkata")).toString()
private val APPR = mapOf("open" to "Not started", "self_done" to "Self review done", "manager_done" to "Manager reviewed", "final" to "Final")
private val DIR = mapOf("higher" to "Higher is better", "lower" to "Lower is better", "yes_no" to "Done / not done")

@Composable
private fun Chip(text: String, color: Color) {
    Text(text, color = color, fontSize = 11.sp, fontWeight = FontWeight.Bold,
        modifier = Modifier.background(color.copy(alpha = 0.12f), RoundedCornerShape(20.dp)).padding(horizontal = 8.dp, vertical = 2.dp))
}

@Composable
private fun Card(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
        .padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@Composable
private fun Title(text: String) = Text(text, fontWeight = FontWeight.Bold, fontSize = 16.sp)

@Composable
private fun Muted(text: String) = Text(text, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Bar(v: Double?) {
    LinearProgressIndicator(progress = { ((v ?: 0.0) / 100.0).toFloat().coerceIn(0f, 1f) }, color = tone(v),
        trackColor = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth().height(7.dp))
}

/** Big score ring with grade and the three numbers behind it. */
@Composable
private fun ScoreCard(score: HrScore, label: String) {
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(104.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(progress = { 1f }, modifier = Modifier.fillMaxSize(), strokeWidth = 10.dp, color = MaterialTheme.colorScheme.surfaceVariant)
                CircularProgressIndicator(progress = { ((score.total ?: 0.0) / 100.0).toFloat().coerceIn(0f, 1f) }, modifier = Modifier.fillMaxSize(),
                    strokeWidth = 10.dp, color = tone(score.total), trackColor = Color.Transparent)
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(score.total?.let { Math.round(it).toString() } ?: "–", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold)
                    Muted("KRA score")
                }
            }
            Spacer(Modifier.width(16.dp))
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(label, fontWeight = FontWeight.Bold)
                    Chip(score.grade, gradeColor(score.grade))
                }
                Muted(score.grade_label + if (score.frozen) " · final" else "")
                Text("🎯 Goals ${pct(score.goals_pct)}", fontSize = 13.sp)
                Text("✅ Daily checklist ${pct(score.daily_pct)} · ${score.days_updated} days", fontSize = 13.sp)
            }
        }
        Muted("Score = 70% goals + 30% daily checklist (whichever exists if only one).")
    }
}

/** Daily checklist: tap Done / Partial / Not done for each line, then Save. */
@Composable
private fun ChecklistCard(user: Int?, start: HrChecklist?) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var day by remember { mutableStateOf(today()) }
    var ck by remember { mutableStateOf(start) }
    val status = remember { mutableStateMapOf<Int, String>() }
    val notes = remember { mutableStateMapOf<Int, String>() }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(day) {
        if (ck?.date != day) runCatching { Api.hrChecklist(user, day) }.onSuccess { ck = it.checklist }
            .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    LaunchedEffect(ck) {
        status.clear(); notes.clear()
        ck?.items?.forEach { i -> i.status?.let { status[i.assignment_item_id] = it }; notes[i.assignment_item_id] = i.remarks }
    }
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Title("✅ Daily checklist"); Spacer(Modifier.weight(1f))
            ck?.percent?.let { Chip("${num(ck?.score)}/${num(ck?.possible)} · ${pct(it)}", tone(it)) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val t = today(); val y = LocalDate.parse(t).minusDays(1).toString()
            FilterChip(selected = day == t, onClick = { day = t }, label = { Text("Today") })
            FilterChip(selected = day == y, onClick = { day = y }, label = { Text("Yesterday") })
        }
        val items = ck?.items
        when {
            items == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            items.isEmpty() -> Muted("No daily KRA items assigned yet. HR assigns a KRA template.")
            else -> {
                Bar(if (items.isEmpty()) 0.0 else status.size * 100.0 / items.size)
                Muted("${status.size} of ${items.size} marked")
                var lastCat: String? = null
                items.forEach { it ->
                    val cat = it.category ?: it.template_name ?: "KRA"
                    if (cat != lastCat) { Text(cat.uppercase(), fontSize = 11.sp, fontWeight = FontWeight.ExtraBold, color = MaterialTheme.colorScheme.onSurfaceVariant); lastCat = cat }
                    val s = status[it.assignment_item_id]
                    val edge = when (s) { "completed" -> OK; "partial" -> WARN; "not_done" -> BAD; else -> MaterialTheme.colorScheme.outlineVariant }
                    Column(Modifier.fillMaxWidth().border(1.dp, edge, RoundedCornerShape(12.dp)).padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(it.responsibility ?: it.key_area ?: "-", fontWeight = FontWeight.SemiBold)
                        Muted(listOfNotNull(it.target_value?.let { t -> "Target $t" }, it.measurement, "${num(it.marks)} marks").joinToString(" · "))
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf(Triple("completed", "✓ Done", OK), Triple("partial", "½ Partial", WARN), Triple("not_done", "✗ Not done", BAD)).forEach { (k, l, c) ->
                                FilterChip(selected = s == k, onClick = { status[it.assignment_item_id] = k }, label = { Text(l) },
                                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = c, selectedLabelColor = Color.White))
                            }
                        }
                        OutlinedTextField(value = notes[it.assignment_item_id] ?: "", onValueChange = { v -> notes[it.assignment_item_id] = v.take(300) },
                            placeholder = { Text("Remark (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    }
                }
                Button(enabled = !busy && status.isNotEmpty(), modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = INK), onClick = {
                    busy = true
                    scope.launch {
                        runCatching { Api.hrSaveChecklist(user, day, status.map { (id, st) -> Triple(id, st, notes[id] ?: "") }) }
                            .onSuccess { ck = it.checklist; Toast.makeText(ctx, "Checklist saved", Toast.LENGTH_SHORT).show() }
                            .onFailure { e -> Toast.makeText(ctx, e.message, Toast.LENGTH_LONG).show() }
                        busy = false
                    }
                }) { Text(if (busy) "Saving…" else "Save checklist") }
            }
        }
    }
}

/** One goal with its progress; the buttons open the progress / score dialogs. */
@Composable
private fun GoalItem(g: HrGoal, can: HrCan, onActual: () -> Unit, onReview: () -> Unit) {
    val unit = g.unit?.let { " $it" } ?: ""
    val target = if (g.direction == "yes_no") "Done" else "${num(g.target_value)}$unit"
    val actual = if (g.actual_value == null) "–" else if (g.direction == "yes_no") (if (g.actual_value >= 1) "Done" else "Not done") else "${num(g.actual_value)}$unit"
    Column(Modifier.fillMaxWidth().border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(12.dp)).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f)) {
                Text(g.title, fontWeight = FontWeight.SemiBold)
                Muted("Target $target · Actual $actual · Weight ${num(g.weightage)}")
                Muted(listOfNotNull(DIR[g.direction], g.period_label).joinToString(" · "))
            }
            Text(pct(g.achievement), fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, color = tone(g.achievement))
        }
        Bar(g.achievement)
        g.measure?.let { Muted("📏 $it") }
        g.self_comment?.let { Text("You: $it", fontSize = 12.sp) }
        g.manager_comment?.let { Text("Manager: $it", fontSize = 12.sp) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (can.enter_actual) TextButton(onClick = onActual) { Text("Update progress") }
            if (can.review) TextButton(onClick = onReview) { Text("Score") }
        }
    }
}

/** Progress (actual) or manager-score dialog for one goal. */
@Composable
private fun GoalDialog(g: HrGoal, review: Boolean, onDismiss: () -> Unit, onSave: (Double?, String) -> Unit) {
    var v by remember { mutableStateOf(if (review) g.manager_score?.let { num(it) } ?: "" else g.actual_value?.let { num(it) } ?: "") }
    var c by remember { mutableStateOf((if (review) g.manager_comment else g.self_comment) ?: "") }
    AlertDialog(onDismissRequest = onDismiss,
        title = { Text(if (review) "Score: ${g.title}" else g.title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!review && g.direction == "yes_no") Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(selected = v == "1", onClick = { v = "1" }, label = { Text("Done") })
                    FilterChip(selected = v == "0", onClick = { v = "0" }, label = { Text("Not done") })
                } else OutlinedTextField(value = v, onValueChange = { v = it.filter { ch -> ch.isDigit() || ch == '.' || ch == '-' }.take(12) },
                    label = { Text(if (review) "Score % (0-120, blank = auto)" else "Actual${g.unit?.let { " ($it)" } ?: ""}") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true)
                OutlinedTextField(value = c, onValueChange = { c = it.take(500) }, label = { Text(if (review) "Comment" else "Note (optional)") })
            }
        },
        confirmButton = { TextButton(onClick = { onSave(v.toDoubleOrNull(), c) }) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } })
}

@Composable
private fun Stars(value: Int, enabled: Boolean, onPick: (Int) -> Unit) {
    Row {
        (1..5).forEach { i ->
            Text("★", fontSize = 30.sp, color = if (i <= value) Color(0xFFFAAC24) else Color(0xFFCFDDE6),
                modifier = Modifier.padding(end = 4.dp).clickable(enabled = enabled) { onPick(i) })
        }
    }
}

/** Appraisal steps, reviews so far, and the self / manager review form. */
@Composable
private fun AppraisalCard(r: HrPeriodReply, potential: Int, onSelf: (Int, String) -> Unit, onManager: (Int, String, String, String, Int) -> Unit) {
    val a: HrAppraisal = r.appraisal
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Title("🏅 Appraisal · ${r.period.label}"); Spacer(Modifier.weight(1f))
            Chip(APPR[a.status] ?: a.status, if (a.status == "final") OK else INK)
        }
        val order = listOf("open", "self_done", "manager_done", "final")
        val at = order.indexOf(a.status)
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("Self", "Manager", "HR final").forEachIndexed { i, l ->
                val done = at >= i + 1
                Text((if (done) "✓ " else "○ ") + l, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = if (done) OK else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).background((if (done) OK else Color(0xFF94A3B8)).copy(alpha = 0.10f), RoundedCornerShape(10.dp)).padding(8.dp))
            }
        }
        a.self_comment?.let { Muted("Self review · ${a.self_rating ?: "-"}/5"); Text(it, fontSize = 13.sp) }
        a.manager_comment?.let {
            Muted("Manager review · ${a.manager_rating ?: "-"}/5 · ${a.manager_user ?: ""}"); Text(it, fontSize = 13.sp)
            a.strengths?.let { s -> Text("💪 $s", fontSize = 13.sp) }
            a.improvements?.let { s -> Text("📈 $s", fontSize = 13.sp) }
        }
        a.hr_comment?.let { Muted("HR"); Text(it, fontSize = 13.sp) }
        if (r.can.self) {
            var rating by remember(a) { mutableStateOf(a.self_rating ?: 0) }
            var text by remember(a) { mutableStateOf(a.self_comment ?: "") }
            Muted("My self review")
            Stars(rating, true) { rating = it }
            OutlinedTextField(value = text, onValueChange = { text = it.take(3000) }, label = { Text("What did you achieve, what got in the way?") },
                modifier = Modifier.fillMaxWidth().height(130.dp))
            Button(onClick = { onSelf(rating, text) }, enabled = rating > 0 && text.isNotBlank(), modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = INK)) { Text("Submit self review") }
        }
        if (r.can.manager) {
            var rating by remember(a) { mutableStateOf(a.manager_rating ?: 0) }
            var text by remember(a) { mutableStateOf(a.manager_comment ?: "") }
            var str by remember(a) { mutableStateOf(a.strengths ?: "") }
            var imp by remember(a) { mutableStateOf(a.improvements ?: "") }
            Muted("Manager review")
            Stars(rating, true) { rating = it }
            OutlinedTextField(value = text, onValueChange = { text = it.take(3000) }, label = { Text("Review") }, modifier = Modifier.fillMaxWidth().height(110.dp))
            OutlinedTextField(value = str, onValueChange = { str = it.take(1500) }, label = { Text("Strengths") }, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = imp, onValueChange = { imp = it.take(1500) }, label = { Text("Areas to improve") }, modifier = Modifier.fillMaxWidth())
            var pot by remember(potential) { mutableStateOf(potential) }
            Muted("Potential (places them in the 9-box on the website)")
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(3 to "High", 2 to "Medium", 1 to "Low").forEach { (v, l) -> FilterChip(selected = pot == v, onClick = { pot = v }, label = { Text(l) }) }
            }
            Button(onClick = { onManager(rating, text, str, imp, pot) }, enabled = rating > 0 && text.isNotBlank(), modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = INK)) { Text("Save manager review") }
        }
    }
}

/** Goals + appraisal of one person for one period (shared by My HR and a team member). */
@Composable
private fun GoalsAndAppraisal(user: Int?, period: String, tab: String) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var goals by remember { mutableStateOf<HrPeriodReply?>(null) }
    var appr by remember { mutableStateOf<HrPeriodReply?>(null) }
    var reload by remember { mutableStateOf(0) }
    var dialog by remember { mutableStateOf<Pair<HrGoal, Boolean>?>(null) }
    var potential by remember { mutableStateOf(0) }
    LaunchedEffect(user, period, reload) {
        runCatching { Api.hrGoals(user, period) to Api.hrAppraisal(user, period) }
            .onSuccess { goals = it.first; appr = it.second }
            .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        if (appr?.can?.manager == true && user != null) {
            potential = runCatching { Api.hrPotential(period).rows.firstOrNull { p -> p.user_id == user }?.potential ?: 0 }.getOrDefault(0)
        }
    }
    fun act(block: suspend () -> Unit) = scope.launch {
        runCatching { block() }.onSuccess { reload++; Toast.makeText(ctx, "Saved", Toast.LENGTH_SHORT).show() }
            .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    val g = goals
    if (g == null) { LinearProgressIndicator(Modifier.fillMaxWidth().padding(12.dp)); return }
    if (tab == "goals") {
        ScoreCard(g.score, g.period.label)
        Card {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Title("🎯 Goals · ${g.period.label}"); Spacer(Modifier.weight(1f))
                if (g.goals.isNotEmpty()) Muted("${g.score.goals.entered}/${g.score.goals.count} entered")
            }
            if (g.goals.isEmpty()) Muted("No goals set for ${g.period.label} yet. Your manager or HR sets them on the JMS website.")
            g.goals.forEach { x -> GoalItem(x, g.can, onActual = { dialog = x to false }, onReview = { dialog = x to true }) }
        }
    } else {
        appr?.let { a ->
            AppraisalCard(a, potential,
                onSelf = { rating, text -> act { Api.hrSelfReview(period, rating, text) } },
                onManager = { rating, text, s, i, p -> act { Api.hrManagerReview(user ?: 0, period, rating, text, s, i); if (p > 0) Api.hrSetPotential(user ?: 0, period, p) } })
        }
    }
    dialog?.let { (x, review) ->
        GoalDialog(x, review, onDismiss = { dialog = null }) { v, c ->
            dialog = null
            act { if (review) Api.hrGoalReview(x.id, v, c) else Api.hrGoalActual(x.id, v, c) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HrBar(title: String, onBack: () -> Unit, onRefresh: () -> Unit) {
    TopAppBar(
        navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
        title = { Text(title, fontWeight = FontWeight.SemiBold, maxLines = 1) },
        actions = { IconButton(onClick = onRefresh) { Icon(Icons.Default.Refresh, "Refresh") } },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = headerColor(), titleContentColor = Color.White,
            navigationIconContentColor = Color.White, actionIconContentColor = Color.White)
    )
}

/** My HR home. */
@Composable
fun MyHrScreen(onBack: () -> Unit, onMember: (Int, String) -> Unit) {
    val ctx = LocalContext.current
    var me by remember { mutableStateOf<HrMeReply?>(null) }
    var reload by remember { mutableStateOf(0) }
    var tab by remember { mutableStateOf(0) }
    var failed by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(reload) {
        failed = null
        runCatching { Api.hrMe() }.onSuccess { me = it }.onFailure { failed = it.message; Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    val m = me
    val tabs = buildList {
        add("today" to "Today"); add("punch" to "Punch"); add("attendance" to "Attendance"); add("leave" to "Leave"); add("pay" to "Payslips"); add("expenses" to "Expenses"); add("goals" to "Goals"); add("appraisal" to "Appraisal"); add("record" to "My record"); add("feedback" to "Feedback"); add("docs" to "Documents")
        if (m != null && (m.me.team_count > 0 || m.me.is_hr)) { add("approvals" to "Approvals"); add("team" to "Team") }
    }
    Scaffold(topBar = { HrBar("🎯 My HR", onBack) { reload++ } }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().background(MaterialTheme.colorScheme.background)) {
            when {
                m == null && failed != null -> Text(failed ?: "", Modifier.padding(24.dp))
                m == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
                !m.me.has_profile -> Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Title("No HR profile yet")
                    Muted("Ask HR to add you in JMS (HR › KRA Performance › Employees). After that your goals, daily checklist and appraisal show here.")
                }
                else -> {
                    Row(Modifier.fillMaxWidth().background(headerColor()).padding(start = 16.dp, end = 16.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(44.dp).background(Color.White.copy(alpha = 0.18f), CircleShape), contentAlignment = Alignment.Center) {
                            Text((m.me.name ?: m.me.username).split(" ").take(2).joinToString("") { it.take(1) }.uppercase(), color = Color.White, fontWeight = FontWeight.Bold)
                        }
                        Spacer(Modifier.width(12.dp))
                        Column {
                            Text(m.me.name ?: m.me.username, color = Color.White, fontWeight = FontWeight.Bold)
                            Text(listOfNotNull(m.me.designation, m.me.department, m.me.manager_name?.let { "reports to $it" }).joinToString(" · "),
                                color = Color.White.copy(alpha = 0.85f), fontSize = 12.sp, maxLines = 2)
                        }
                    }
                    ScrollableTabRow(selectedTabIndex = tab.coerceAtMost(tabs.size - 1), edgePadding = 8.dp) {
                        tabs.forEachIndexed { i, t -> Tab(selected = tab == i, onClick = { tab = i }, text = { Text(t.second) }) }
                    }
                    val period = m.month?.period?.key ?: today().take(7)
                    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(vertical = 6.dp)) {
                        when (tabs.getOrElse(tab) { tabs[0] }.first) {
                            "today" -> {
                                m.month?.let { ScoreCard(it.score, it.period.label) }
                                ChecklistCard(null, m.today)
                            }
                            "goals" -> GoalsAndAppraisal(null, period, "goals")
                            "appraisal" -> GoalsAndAppraisal(null, period, "appraisal")
                            "record" -> RecordTab(m)
                            "attendance" -> HrAttendanceTab(null)
                            "leave" -> HrLeaveTab()
                            "approvals" -> HrApprovalsTab()
                            "feedback" -> HrFeedbackTab(null)
                            "docs" -> HrDocumentsTab()
                            "pay" -> HrPayslipsTab()
                            "punch" -> HrPunchTab()
                            "expenses" -> HrExpensesTab()
                            "team" -> TeamList(period, onMember)
                        }
                        Spacer(Modifier.height(24.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun RecordTab(m: HrMeReply) {
    val d = m.details
    Card {
        Title("🪪 My record")
        Muted("PAN, bank account and Aadhaar are shown masked. Ask HR to correct anything wrong.")
        listOf(
            "Employee code" to m.me.code, "Department" to m.me.department, "Designation" to m.me.designation,
            "Manager" to m.me.manager_name, "Factory" to m.me.factory_name,
            "Joined" to d?.date_of_joining?.let { j -> j + (m.me.service?.let { " · $it" } ?: "") },
            "Shift" to d?.shift_name, "UAN (PF)" to d?.uan, "ESIC IP no." to d?.esic_ip_no, "PAN" to d?.pan, "Aadhaar" to d?.aadhaar_last4,
            "Bank" to listOfNotNull(d?.bank_name, d?.bank_account, d?.bank_ifsc).joinToString(" · ").ifBlank { null }
        ).forEach { (k, v) ->
            Row(Modifier.fillMaxWidth()) { Text(k, Modifier.width(120.dp), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant); Text(v ?: "-", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
        }
    }
    Card {
        Title("📈 Last ${m.history.size} months")
        Row(Modifier.fillMaxWidth().height(130.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
            m.history.forEach { h ->
                Column(Modifier.weight(1f).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Bottom) {
                    Text(h.total?.let { Math.round(it).toString() } ?: "", fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    Box(Modifier.fillMaxWidth().fillMaxHeight((((h.total ?: 0.0) / 100.0).toFloat()).coerceIn(0.03f, 0.8f))
                        .background(if (h.total == null) MaterialTheme.colorScheme.surfaceVariant else INK, RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp)))
                    Text(h.label.take(3), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        m.history.reversed().forEach { h ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(h.label, Modifier.weight(1f), fontSize = 13.sp)
                Text(pct(h.total), fontSize = 13.sp, fontWeight = FontWeight.Bold); Spacer(Modifier.width(8.dp)); Chip(h.grade, gradeColor(h.grade))
            }
        }
    }
}

@Composable
private fun TeamList(period: String, onMember: (Int, String) -> Unit) {
    val ctx = LocalContext.current
    var team by remember { mutableStateOf<HrTeamReply?>(null) }
    LaunchedEffect(period) { runCatching { Api.hrTeam(period) }.onSuccess { team = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() } }
    val t = team ?: run { LinearProgressIndicator(Modifier.fillMaxWidth().padding(12.dp)); return }
    Card {
        Title("👥 Team · ${t.period.label}")
        Muted("${t.summary.employees} people · average ${pct(t.summary.average)} · checklist today ${t.summary.updated_today}/${t.summary.employees} · without goals ${t.summary.no_goals}")
    }
    t.rows.forEach { r ->
        Row(Modifier.fillMaxWidth().clickable { onMember(r.user_id, r.full_name) }.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(r.full_name, fontWeight = FontWeight.SemiBold)
                Muted("${r.employee_code} · ${r.designation ?: ""}")
                Muted(if (r.goal_count == 0) "Goals not set" else "Goals ${r.goals_entered}/${r.goal_count} · ${APPR[r.appraisal] ?: r.appraisal}${if (r.today_updated) " · ✓ today" else ""}")
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(pct(r.total), fontWeight = FontWeight.ExtraBold, color = tone(r.total))
                Chip(r.grade, gradeColor(r.grade))
            }
        }
    }
}

/** A team member, for their manager (or HR): checklist, goals (score them), appraisal (manager review). */
@Composable
fun HrMemberScreen(userId: Int, name: String, onBack: () -> Unit) {
    var tab by remember { mutableStateOf(0) }
    var reload by remember { mutableStateOf(0) }
    val period = today().take(7)
    Scaffold(topBar = { HrBar(name, onBack) { reload++ } }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            val tabs = listOf("Goals", "Appraisal", "Checklist", "Attendance", "Feedback")
            ScrollableTabRow(selectedTabIndex = tab, edgePadding = 8.dp) { tabs.forEachIndexed { i, t -> Tab(selected = tab == i, onClick = { tab = i }, text = { Text(t) }) } }
            Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(vertical = 6.dp)) {
                androidx.compose.runtime.key(reload) {
                    when (tab) {
                        0 -> GoalsAndAppraisal(userId, period, "goals")
                        1 -> GoalsAndAppraisal(userId, period, "appraisal")
                        2 -> ChecklistCard(userId, null)
                        3 -> HrAttendanceTab(userId)
                        else -> HrFeedbackTab(userId)
                    }
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }
}
