package com.jmsocean.chat.ui

import android.app.TimePickerDialog
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.AttendanceRecord
import com.jmsocean.chat.data.AttendanceReply
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.LocalTime
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

private val PresentC = Color(0xFF22A06B)
private val HalfC = Color(0xFFE2A000)
private val AbsentC = Color(0xFFE5484D)
private val LeaveC = Color(0xFF6E56CF)
private val OffC = Color(0xFF8D99A6)

private fun statusColor(s: String?) = when (s) { "present" -> PresentC; "half" -> HalfC; "absent" -> AbsentC; "leave" -> LeaveC; else -> Color.Transparent }
private fun statusLabel(s: String?) = when (s) { "present" -> "Present"; "half" -> "Half day"; "absent" -> "Absent"; "leave" -> "Paid leave"; else -> "Not marked" }
private val DOW = listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
private fun hours(min: Int) = if (min <= 0) "0h" else "${min / 60}h" + if (min % 60 > 0) " ${min % 60}m" else ""
/** present + half/2, without a trailing ".0" */
private fun days(present: Int, half: Int): String = if (half % 2 == 0) "${present + half / 2}" else "${present + half / 2}.5"
/** java DayOfWeek (Mon=1..Sun=7) to 0 = Sunday … 6 = Saturday */
private fun LocalDate.dow0() = dayOfWeek.value % 7

/** Personal attendance: dashboard, month calendar, mark a day, weekly off. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AttendanceScreen(onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var month by remember { mutableStateOf(YearMonth.now()) }
    var data by remember { mutableStateOf<AttendanceReply?>(null) }
    var reload by remember { mutableStateOf(0) }
    var editDay by remember { mutableStateOf<LocalDate?>(null) }
    var quickStatus by remember { mutableStateOf<String?>(null) }
    var showOff by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(month, reload) {
        runCatching { Api.attendance(month.toString()) }
            .onSuccess { data = it; error = null }
            .onFailure { error = it.message }
    }

    Scaffold(topBar = {
        TopAppBar(
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            title = { Text("My attendance", fontWeight = FontWeight.SemiBold) },
            actions = { IconButton(onClick = { showOff = true }) { Icon(Icons.Default.Settings, "Weekly off") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = headerColor(), titleContentColor = Color.White,
                navigationIconContentColor = Color.White, actionIconContentColor = Color.White)
        )
    }) { pad ->
        val d = data
        if (d == null) {
            Column(Modifier.padding(pad).fillMaxSize()) {
                if (error != null) Text(error ?: "", Modifier.padding(24.dp), color = AbsentC)
                else LinearProgressIndicator(Modifier.fillMaxWidth(), color = Green)
            }
            return@Scaffold
        }
        val today = runCatching { LocalDate.parse(d.today) }.getOrDefault(LocalDate.now())
        val byDay = d.records.associateBy { it.day }
        val page = if (dark()) Color(0xFF0B141A) else Color(0xFFF2F2F7)

        Column(Modifier.padding(pad).fillMaxSize().background(page).verticalScroll(rememberScrollState()).padding(14.dp)) {
            // ---- today ----
            run {
                val rec = byDay[today.toString()]
                Card {
                    Text("Today · " + today.format(DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)), fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    val off = today.dow0() in d.weekly_off
                    Text(
                        if (rec != null) statusLabel(rec.status) + (rec.in_time?.let { " · in $it" } ?: "") + (rec.out_time?.let { " · out $it" } ?: "")
                        else if (off) "Weekly off — mark only if you worked" else "Not marked yet",
                        color = if (rec != null) statusColor(rec.status) else MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp
                    )
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        QuickBtn("Present", PresentC, Modifier.weight(1f)) { quickStatus = "present"; editDay = today }
                        QuickBtn("Half day", HalfC, Modifier.weight(1f)) { quickStatus = "half"; editDay = today }
                        QuickBtn("Absent", AbsentC, Modifier.weight(1f)) { quickStatus = "absent"; editDay = today }
                        QuickBtn("Leave", LeaveC, Modifier.weight(1f)) { quickStatus = "leave"; editDay = today }
                    }
                }
            }

            // ---- month switch ----
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { month = month.minusMonths(1) }) { Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, "Previous month") }
                Text(month.format(DateTimeFormatter.ofPattern("MMMM yyyy", Locale.ENGLISH)), Modifier.weight(1f),
                    textAlign = TextAlign.Center, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                IconButton(onClick = { month = month.plusMonths(1) }, enabled = month < YearMonth.from(today)) {
                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, "Next month")
                }
            }

            // ---- dashboard ----
            val s = d.summary
            Card {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(92.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(progress = { 1f }, Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), strokeWidth = 9.dp)
                        CircularProgressIndicator(progress = { ((s.percent ?: 0.0) / 100).toFloat() }, Modifier.fillMaxSize(), color = PresentC, strokeWidth = 9.dp)
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(s.percent?.let { "${if (it % 1.0 == 0.0) it.toInt() else it}%" } ?: "—", fontWeight = FontWeight.Bold, fontSize = 20.sp)
                            Text("attendance", fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    Spacer(Modifier.width(16.dp))
                    Column(Modifier.weight(1f)) {
                        Text("${days(s.present, s.half)} days worked", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        Text("${hours(s.minutes)} logged" + if (s.present + s.half > 0 && s.minutes > 0) " · avg ${hours(s.minutes / (s.present + s.half))}/day" else "",
                            fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("🔥 ${d.streak}-day streak", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("${days(d.year.present, d.year.half)} days worked · ${d.year.leave} paid leave in ${month.year}", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Spacer(Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Tile("Present", s.present, PresentC, Modifier.weight(1f))
                    Tile("Half", s.half, HalfC, Modifier.weight(1f))
                    Tile("Absent", s.absent, AbsentC, Modifier.weight(1f))
                    Tile("Leave", s.leave, LeaveC, Modifier.weight(1f))
                    Tile("Off", s.off, OffC, Modifier.weight(1f))
                    Tile("Unmarked", s.unmarked, MaterialTheme.colorScheme.onSurfaceVariant, Modifier.weight(1f))
                }
            }

            // ---- calendar ----
            Card {
                Row {
                    DOW.forEachIndexed { i, n ->
                        Text(n, Modifier.weight(1f), textAlign = TextAlign.Center, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                            color = if (i in d.weekly_off) OffC else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Spacer(Modifier.height(6.dp))
                val first = month.atDay(1)
                val lead = first.dow0()
                val cells = lead + month.lengthOfMonth()
                for (row in 0 until (cells + 6) / 7) {
                    Row {
                        for (col in 0..6) {
                            val n = row * 7 + col - lead + 1
                            Box(Modifier.weight(1f).aspectRatio(1f).padding(2.dp)) {
                                if (n in 1..month.lengthOfMonth()) {
                                    val date = month.atDay(n)
                                    DayCell(date, byDay[date.toString()], date.dow0() in d.weekly_off, date == today, date > today) {
                                        quickStatus = null; editDay = date
                                    }
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Legend("Present", PresentC); Legend("Half", HalfC); Legend("Absent", AbsentC)
                }
                Spacer(Modifier.height(4.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Legend("Paid leave", LeaveC); Legend("Weekly off", OffC)
                }
            }

            // ---- this month's log ----
            if (d.records.isNotEmpty()) Card {
                Text("Log", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                d.records.sortedByDescending { it.day }.forEach { r ->
                    val date = LocalDate.parse(r.day)
                    Row(Modifier.fillMaxWidth().clickable { quickStatus = null; editDay = date }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(10.dp).clip(CircleShape).background(statusColor(r.status)))
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(date.format(DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)) + " · " + statusLabel(r.status), fontSize = 14.sp)
                            val times = listOfNotNull(r.in_time?.let { "in $it" }, r.out_time?.let { "out $it" }).joinToString(" · ")
                            val extra = listOf(times, r.note ?: "").filter { it.isNotBlank() }.joinToString(" · ")
                            if (extra.isNotBlank()) Text(extra, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (r.minutes > 0) Text(hours(r.minutes), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }

        editDay?.let { day ->
            MarkDialog(day, byDay[day.toString()], quickStatus, onDismiss = { editDay = null }, onSave = { st, inT, outT, note ->
                scope.launch {
                    runCatching { Api.markAttendance(day.toString(), st, inT, outT, note) }
                        .onSuccess { editDay = null; reload++ }
                        .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                }
            }, onClear = {
                scope.launch {
                    runCatching { Api.clearAttendance(day.toString()) }
                        .onSuccess { editDay = null; reload++ }
                        .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                }
            })
        }

        if (showOff) WeeklyOffDialog(d.weekly_off, onDismiss = { showOff = false }) { days ->
            scope.launch {
                runCatching { Api.saveWeeklyOff(days) }
                    .onSuccess { showOff = false; reload++ }
                    .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
            }
        }
    }
}

@Composable
private fun Card(content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    Surface(shape = RoundedCornerShape(18.dp), color = if (dark()) Color(0xFF1F2C34) else Color.White,
        modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
        Column(Modifier.padding(14.dp), content = content)
    }
}

@Composable
private fun QuickBtn(label: String, color: Color, modifier: Modifier, onClick: () -> Unit) {
    Button(onClick = onClick, modifier = modifier, colors = ButtonDefaults.buttonColors(containerColor = color),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 4.dp, vertical = 8.dp)) {
        Text(label, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
private fun Tile(label: String, n: Int, color: Color, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(12.dp)).background(color.copy(alpha = 0.12f)).padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Text("$n", fontWeight = FontWeight.Bold, fontSize = 18.sp, color = color)
        Text(label, fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
    }
}

@Composable
private fun Legend(label: String, color: Color) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(color))
        Spacer(Modifier.width(4.dp))
        Text(label, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun DayCell(date: LocalDate, rec: AttendanceRecord?, off: Boolean, isToday: Boolean, future: Boolean, onClick: () -> Unit) {
    val bg = when {
        rec != null -> statusColor(rec.status)
        off -> OffC.copy(alpha = 0.18f)
        else -> Color.Transparent
    }
    val fg = when {
        rec != null -> Color.White
        future -> MaterialTheme.colorScheme.onSurface.copy(alpha = 0.3f)
        off -> OffC
        else -> MaterialTheme.colorScheme.onSurface
    }
    var m = Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)).background(bg)
    if (isToday) m = m.border(2.dp, Green, RoundedCornerShape(10.dp))
    if (!future) m = m.clickable(onClick = onClick)
    Column(m, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text("${date.dayOfMonth}", color = fg, fontWeight = if (isToday) FontWeight.Bold else FontWeight.Medium, fontSize = 14.sp)
        val tag = when {
            rec?.status == "half" -> "½"
            rec?.status == "leave" -> "PL"
            rec == null && off -> "off"
            else -> null
        }
        if (tag != null) Text(tag, color = fg, fontSize = 9.sp, lineHeight = 9.sp)
    }
}

@Composable
private fun MarkDialog(
    day: LocalDate, rec: AttendanceRecord?, preset: String?,
    onDismiss: () -> Unit, onSave: (String, String?, String?, String) -> Unit, onClear: () -> Unit
) {
    val ctx = LocalContext.current
    val nowHm = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm"))
    val isToday = day == LocalDate.now()
    var status by remember { mutableStateOf(preset ?: rec?.status ?: "present") }
    var inT by remember { mutableStateOf(rec?.in_time ?: if (isToday && rec == null) nowHm else null) }
    var outT by remember { mutableStateOf(rec?.out_time) }
    var note by remember { mutableStateOf(rec?.note ?: "") }

    fun pick(cur: String?, set: (String) -> Unit) {
        val t = cur?.let { runCatching { LocalTime.parse(it) }.getOrNull() } ?: LocalTime.now()
        TimePickerDialog(ctx, { _, h, m -> set("%02d:%02d".format(h, m)) }, t.hour, t.minute, false).show()
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(day.format(DateTimeFormatter.ofPattern("EEEE, d MMM yyyy", Locale.ENGLISH))) },
        text = {
            Column {
                listOf(listOf("present", "half"), listOf("absent", "leave")).forEach { pair -> Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    pair.forEach { st ->
                        FilterChip(selected = status == st, onClick = { status = st }, label = { Text(statusLabel(st), fontSize = 13.sp) },
                            colors = androidx.compose.material3.FilterChipDefaults.filterChipColors(
                                selectedContainerColor = statusColor(st), selectedLabelColor = Color.White))
                    }
                } }
                if (status != "absent" && status != "leave") {
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = { pick(inT) { inT = it } }, modifier = Modifier.weight(1f)) { Text("In: ${inT ?: "--:--"}") }
                        OutlinedButton(onClick = { pick(outT ?: if (isToday) nowHm else null) { outT = it } }, modifier = Modifier.weight(1f)) { Text("Out: ${outT ?: "--:--"}") }
                    }
                    if (inT != null || outT != null) TextButton(onClick = { inT = null; outT = null }) { Text("Clear times", fontSize = 12.sp) }
                }
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(note, { note = it.take(300) }, label = { Text("Note (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            }
        },
        confirmButton = { TextButton(onClick = { onSave(status, inT, outT, note) }) { Text("Save") } },
        dismissButton = {
            Row {
                if (rec != null) TextButton(onClick = onClear) { Text("Remove", color = AbsentC) }
                TextButton(onClick = onDismiss) { Text("Cancel") }
            }
        }
    )
}

@Composable
private fun WeeklyOffDialog(current: List<Int>, onDismiss: () -> Unit, onSave: (List<Int>) -> Unit) {
    var sel by remember { mutableStateOf(current.toSet()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Weekly off") },
        text = {
            Column {
                Text("Pick your weekly off days (up to 3). They show grey on the calendar and don't count as unmarked.",
                    fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(10.dp))
                DOW.chunked(4).forEachIndexed { r, chunk ->
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        chunk.forEachIndexed { c, n ->
                            val i = r * 4 + c
                            FilterChip(selected = i in sel, onClick = { sel = if (i in sel) sel - i else if (sel.size < 3) sel + i else sel },
                                label = { Text(n) })
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { onSave(sel.sorted()) }) { Text("Save") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}
