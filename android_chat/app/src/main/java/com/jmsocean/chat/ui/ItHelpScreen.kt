package com.jmsocean.chat.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.ItDetailReply
import com.jmsocean.chat.data.ItEvent
import com.jmsocean.chat.data.ItMeReply
import com.jmsocean.chat.data.ItTicket
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// IT Helpdesk in JMS Chat: raise an IT ticket, follow it, and (for the IT team) work on it.
// Same rules as the website's it_helpdesk.html; the server checks every action.

private val IST: ZoneId = ZoneId.of("Asia/Kolkata")
private val FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM, h:mm a", Locale.ENGLISH)
private fun fmt(iso: String?): String = runCatching { FMT.format(Instant.parse(iso).atZone(IST)) }.getOrDefault("-")
private fun ago(iso: String?): String = runCatching {
    val m = (System.currentTimeMillis() - Instant.parse(iso).toEpochMilli()) / 60000
    when { m < 1 -> "just now"; m < 60 -> "$m min ago"; m < 2880 -> "${m / 60} h ago"; else -> "${m / 1440} days ago" }
}.getOrDefault("")
private fun left(iso: String?): String = runCatching {
    val m = (Instant.parse(iso).toEpochMilli() - System.currentTimeMillis()) / 60000
    val a = kotlin.math.abs(m)
    val t = if (a < 60) "$a min" else if (a < 2880) "${a / 60} h" else "${a / 1440} days"
    if (m < 0) "overdue $t" else "$t left"
}.getOrDefault("")

private val OPEN = setOf("open", "assigned", "in_progress", "waiting_user")
private fun priColor(p: String) = when (p) { "critical" -> Color(0xFFDC2626); "high" -> Color(0xFFEA580C); "medium" -> Color(0xFF2563EB); else -> Color(0xFF64748B) }
private fun statusColor(s: String) = when (s) {
    "open" -> Color(0xFF1D4ED8); "assigned" -> Color(0xFF4338CA); "in_progress" -> Color(0xFFB45309); "waiting_user" -> Color(0xFF9D174D)
    "resolved" -> Color(0xFF15803D); else -> Color(0xFF475569)
}
private val PRI_LABEL = mapOf("critical" to "Critical", "high" to "High", "medium" to "Medium", "low" to "Low")
private val STATUS_LABEL = mapOf("open" to "Open", "assigned" to "Assigned", "in_progress" to "In Progress", "waiting_user" to "Waiting on you",
    "resolved" to "Resolved", "closed" to "Closed", "cancelled" to "Cancelled")

@Composable
private fun Pill(text: String, color: Color) {
    Text(text, color = color, fontSize = 11.sp, fontWeight = FontWeight.Bold,
        modifier = Modifier.background(color.copy(alpha = 0.12f), RoundedCornerShape(20.dp)).padding(horizontal = 8.dp, vertical = 2.dp))
}

/** Turns a picked photo into a small JPEG data URL (max 1280 px, under the server limit). */
private suspend fun photoData(ctx: Context, uri: Uri): String = withContext(Dispatchers.IO) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    ctx.contentResolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 1280) sample *= 2
    val src = ctx.contentResolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
        ?: throw IllegalStateException("Could not read this image")
    var max = 1280
    var q = 72
    repeat(6) {
        val k = minOf(1f, max.toFloat() / maxOf(src.width, src.height))
        val bmp = if (k < 1f) Bitmap.createScaledBitmap(src, (src.width * k).toInt(), (src.height * k).toInt(), true) else src
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, q, out)
        val s = "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        if (s.length < 330000) return@withContext s
        max = (max * 0.8).toInt(); q = maxOf(50, q - 6)
    }
    throw IllegalStateException("Photo is too large")
}

private fun dataBitmap(data: String?) = runCatching {
    val b64 = data!!.substringAfter("base64,")
    val bytes = Base64.decode(b64, Base64.DEFAULT)
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
}.getOrNull()

/** List: my tickets, and for the IT team the queue, my work and tasks. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ItHelpScreen(onBack: () -> Unit, onOpen: (String) -> Unit, onRaise: () -> Unit) {
    val ctx = LocalContext.current
    var meta by remember { mutableStateOf<ItMeReply?>(null) }
    var tab by remember { mutableStateOf(0) }
    var status by remember { mutableStateOf("active") }
    var rows by remember { mutableStateOf<List<ItTicket>?>(null) }
    var names by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var reload by remember { mutableStateOf(0) }
    LaunchedEffect(Unit) { runCatching { Api.itMe() }.onSuccess { meta = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() } }
    val tabs = if (meta?.me?.is_it == true) listOf("mine" to "My tickets", "queue" to "IT queue", "assigned" to "My work", "tasks" to "Tasks")
               else listOf("mine" to "My tickets")
    val view = tabs.getOrElse(tab) { tabs[0] }.first
    LaunchedEffect(view, status, reload, meta) {
        if (meta == null) return@LaunchedEffect
        rows = null
        runCatching { Api.itTickets(view, status) }
            .onSuccess { rows = it.rows; names = names + it.names }
            .onFailure { rows = emptyList(); Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    fun nm(u: String?) = u?.let { names[it] ?: it } ?: ""
    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                title = { Text("🛠 IT Help", fontWeight = FontWeight.SemiBold) },
                actions = { IconButton(onClick = { reload++ }) { Icon(Icons.Default.Refresh, "Refresh") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = headerColor(), titleContentColor = Color.White,
                    navigationIconContentColor = Color.White, actionIconContentColor = Color.White)
            )
        },
        floatingActionButton = {
            FloatingActionButton(onClick = onRaise, containerColor = Color(0xFF00A884), contentColor = Color.White) { Icon(Icons.Default.Add, "Raise a ticket") }
        }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            if (tabs.size > 1) ScrollableTabRow(selectedTabIndex = tab, edgePadding = 8.dp) {
                tabs.forEachIndexed { i, t -> Tab(selected = tab == i, onClick = { tab = i }, text = { Text(t.second) }) }
            }
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("active" to "Active", "overdue" to "Overdue", "resolved" to "Resolved", "done" to "Done", "" to "All").forEach { (k, l) ->
                    FilterChip(selected = status == k, onClick = { status = k }, label = { Text(l) })
                }
            }
            val list = rows
            when {
                list == null -> LinearProgressIndicator(Modifier.fillMaxWidth(), color = Green)
                list.isEmpty() -> Text(if (view == "mine") "No tickets here. Tap + when something IT is not working (PC, printer, internet, email, JMS…)." else "Nothing here. ✅",
                    Modifier.padding(24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    items(list, key = { it.sync_id }) { t ->
                        Row(Modifier.fillMaxWidth().clickable { onOpen(t.ticket_no) }.padding(horizontal = 14.dp, vertical = 10.dp)) {
                            Box(Modifier.width(4.dp).height(54.dp).background(priColor(t.priority), RoundedCornerShape(2.dp)))
                            Spacer(Modifier.width(10.dp))
                            Column(Modifier.weight(1f)) {
                                Text("${t.ticket_no}${if (t.kind == "task") " · Task" else ""}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(t.title, fontWeight = FontWeight.SemiBold, maxLines = 2)
                                Text(listOfNotNull(t.category, if (view != "mine") nm(t.raised_by) else null,
                                    t.assigned_to?.let { "👤 ${nm(it)}" } ?: "Not assigned", ago(t.created_at)).joinToString(" · "),
                                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                            }
                            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Pill(PRI_LABEL[t.priority] ?: t.priority, priColor(t.priority))
                                Pill(STATUS_LABEL[t.status] ?: t.status, statusColor(t.status))
                                if (t.overdue) Pill("Overdue", Color(0xFFDC2626))
                            }
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
}

/** Raise a new IT ticket. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ItRaiseScreen(onBack: () -> Unit, onDone: (String) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var meta by remember { mutableStateOf<ItMeReply?>(null) }
    var title by remember { mutableStateOf("") }
    var desc by remember { mutableStateOf("") }
    var cat by remember { mutableStateOf("") }
    var pri by remember { mutableStateOf("medium") }
    var loc by remember { mutableStateOf("") }
    var contact by remember { mutableStateOf("") }
    var photo by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { runCatching { Api.itMe() }.onSuccess { meta = it } }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            runCatching { photoData(ctx, uri) }.onSuccess { photo = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        }
    }
    Scaffold(topBar = {
        TopAppBar(
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            title = { Text("Raise IT ticket", fontWeight = FontWeight.SemiBold) },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = headerColor(), titleContentColor = Color.White, navigationIconContentColor = Color.White)
        )
    }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(value = title, onValueChange = { title = it.take(160) }, label = { Text("Problem in short *") },
                placeholder = { Text("e.g. Printer not printing") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
            Text("Category *", fontWeight = FontWeight.SemiBold)
            FlowChips((meta?.categories ?: emptyList()), cat) { cat = it }
            Text("Priority *", fontWeight = FontWeight.SemiBold)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                (meta?.priorities ?: emptyList()).forEach { p ->
                    val on = pri == p.code
                    Column(
                        Modifier.weight(1f).background(if (on) priColor(p.code).copy(alpha = 0.14f) else Color.Transparent, RoundedCornerShape(10.dp))
                            .clickable { pri = p.code }.padding(vertical = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(p.label, fontWeight = FontWeight.Bold, color = if (on) priColor(p.code) else MaterialTheme.colorScheme.onSurface, fontSize = 13.sp)
                        Text(if (p.sla_hours < 24) "${p.sla_hours} h" else "${p.sla_hours / 24} day${if (p.sla_hours > 24) "s" else ""}", fontSize = 11.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            OutlinedTextField(value = desc, onValueChange = { desc = it.take(4000) }, label = { Text("Details") },
                placeholder = { Text("What happens, since when, any error message…") }, modifier = Modifier.fillMaxWidth().heightIn(min = 100.dp))
            OutlinedTextField(value = loc, onValueChange = { loc = it.take(120) }, label = { Text("Where (desk / department)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
            OutlinedTextField(value = contact, onValueChange = { contact = it.take(60) }, label = { Text("Phone / extension") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) { Text(if (photo == null) "📷 Add photo" else "📷 Change photo") }
                if (photo != null) TextButton(onClick = { photo = null }) { Text("Remove") }
            }
            dataBitmap(photo)?.let { Image(it, "Photo", Modifier.size(140.dp), contentScale = ContentScale.Crop) }
            Button(
                enabled = !busy, modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00A884)),
                onClick = submit@{
                    if (title.trim().length < 3) { Toast.makeText(ctx, "Write the problem in short", Toast.LENGTH_SHORT).show(); return@submit }
                    if (cat.isBlank()) { Toast.makeText(ctx, "Pick a category", Toast.LENGTH_SHORT).show(); return@submit }
                    busy = true
                    scope.launch {
                        runCatching { Api.itRaise(title.trim(), desc.trim(), cat, pri, loc.trim(), contact.trim(), photo) }
                            .onSuccess { Toast.makeText(ctx, "✅ Ticket ${it.ticket_no} raised", Toast.LENGTH_LONG).show(); onDone(it.ticket_no) }
                            .onFailure { busy = false; Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                    }
                }
            ) { Text(if (busy) "Sending…" else "Submit ticket") }
            Text("You get every update here in JMS Chat from \"IT Helpdesk\".", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun FlowChips(items: List<String>, selected: String, onPick: (String) -> Unit) {
    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        items.forEach { c -> FilterChip(selected = selected == c, onClick = { onPick(c) }, label = { Text(c) }) }
    }
}

private fun eventText(e: ItEvent, nm: (String?) -> String): String = when (e.kind) {
    "created" -> if (e.to_value == "task") "gave this task" else "raised the ticket"
    "assigned" -> "assigned it to ${nm(e.to_value)}"
    "status" -> "changed status to ${STATUS_LABEL[e.to_value] ?: e.to_value}"
    "reopened" -> "reopened it"
    "priority" -> "changed priority to ${PRI_LABEL[e.to_value] ?: e.to_value}"
    "category" -> "changed category to ${e.to_value}"
    "due" -> "changed due time to ${fmt(e.to_value)}"
    "rating" -> "rated ${"★".repeat(e.to_value?.toIntOrNull() ?: 0)}"
    "comment" -> if (e.internal) "added an internal note" else "commented"
    "photo" -> "added a photo"
    else -> e.kind
}

/** One ticket: details, what you may do, full history and comments. */
@OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun ItTicketScreen(ref: String, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var d by remember { mutableStateOf<ItDetailReply?>(null) }
    var meta by remember { mutableStateOf<ItMeReply?>(null) }
    var reload by remember { mutableStateOf(0) }
    var ask by remember { mutableStateOf<String?>(null) }   // action that needs a note / choice
    var comment by remember { mutableStateOf("") }
    var cPhoto by remember { mutableStateOf<String?>(null) }
    var internal by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { runCatching { Api.itMe() }.onSuccess { meta = it } }
    LaunchedEffect(reload) {
        runCatching { Api.itTicket(ref) }.onSuccess { d = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch { runCatching { photoData(ctx, uri) }.onSuccess { cPhoto = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() } }
    }
    fun run(ok: String, vararg kv: Pair<String, Any?>) {
        scope.launch {
            runCatching { Api.itAction(ref, *kv) }
                .onSuccess { Toast.makeText(ctx, ok, Toast.LENGTH_SHORT).show(); ask = null; reload++ }
                .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        }
    }
    Scaffold(topBar = {
        TopAppBar(
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
            title = { Text(d?.ticket?.ticket_no ?: ref, fontWeight = FontWeight.SemiBold) },
            actions = { IconButton(onClick = { reload++ }) { Icon(Icons.Default.Refresh, "Refresh") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = headerColor(), titleContentColor = Color.White,
                navigationIconContentColor = Color.White, actionIconContentColor = Color.White)
        )
    }) body@{ pad ->
        val r = d
        if (r == null) { LinearProgressIndicator(Modifier.padding(pad).fillMaxWidth(), color = Green); return@body }
        val t = r.ticket
        val c = r.can
        fun nm(u: String?) = u?.let { r.names[it] ?: it } ?: ""
        LazyColumn(Modifier.padding(pad).fillMaxSize().imePadding(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)) {
            item {
                Text(t.title, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(vertical = 6.dp)) {
                    Pill(PRI_LABEL[t.priority] ?: t.priority, priColor(t.priority))
                    Pill(STATUS_LABEL[t.status] ?: t.status, statusColor(t.status))
                    if (t.overdue) Pill("Overdue", Color(0xFFDC2626))
                    if (t.kind == "task") Pill("Task", Color(0xFF6D28D9))
                }
                val info = listOfNotNull(
                    (if (t.kind == "task") "Given by" else "Raised by") to nm(if (t.kind == "task") (t.assigned_by ?: t.raised_by) else t.raised_by),
                    "With" to (t.assigned_to?.let { nm(it) } ?: "Not assigned yet"),
                    "Category" to t.category,
                    t.factory_name.takeIf { it.isNotBlank() }?.let { "Factory" to it },
                    t.location.takeIf { it.isNotBlank() }?.let { "Where" to it },
                    t.contact.takeIf { it.isNotBlank() }?.let { "Phone" to it },
                    "Raised" to fmt(t.created_at),
                    (if (t.status in OPEN) "Fix by" else "Was due") to (fmt(t.due_at) + if (t.status in OPEN) " · ${left(t.due_at)}" else ""),
                    t.resolved_at?.let { "Fixed" to "${fmt(it)}${t.resolved_by?.let { b -> " by ${nm(b)}" } ?: ""}" },
                    t.rating?.let { "Rating" to "★".repeat(it) }
                )
                Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), RoundedCornerShape(10.dp)).padding(10.dp)) {
                    info.forEach { (k, v) -> Row { Text("$k: ", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant); Text(v, fontSize = 13.sp, fontWeight = FontWeight.Medium) } }
                }
                if (t.description.isNotBlank()) Text(t.description, Modifier.padding(top = 10.dp))
                t.resolution?.takeIf { it.isNotBlank() }?.let {
                    Text("Fix: $it", Modifier.padding(top = 8.dp).fillMaxWidth().background(Color(0x2215803D), RoundedCornerShape(8.dp)).padding(8.dp))
                }
                // actions
                androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(top = 10.dp)) {
                    val mine = t.raised_by.equals(com.jmsocean.chat.data.Session.username ?: "", ignoreCase = true)
                    if (c.take) Button(onClick = { run("It is yours now", "action" to "take") }) { Text("Take it") }
                    if (c.start) OutlinedButton(onClick = { run("Work started", "action" to "start") }) { Text("Start work") }
                    if (c.resolve) Button(onClick = { ask = "resolve" }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF15803D))) { Text(if (t.kind == "task") "Mark done" else "Resolve") }
                    if (c.wait) OutlinedButton(onClick = { ask = "wait" }) { Text("Ask user") }
                    if (c.assign) OutlinedButton(onClick = { ask = "assign" }) { Text("Assign") }
                    if (c.priority) OutlinedButton(onClick = { ask = "priority" }) { Text("Priority") }
                    if (c.close && mine && t.status == "resolved") Button(onClick = { ask = "confirm" }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF15803D))) { Text("👍 Yes, it is fixed") }
                    else if (c.close) OutlinedButton(onClick = { run("Closed", "action" to "close") }) { Text("Close") }
                    if (c.rate) OutlinedButton(onClick = { ask = "rate" }) { Text("⭐ Rate") }
                    if (c.reopen) OutlinedButton(onClick = { ask = "reopen" }) { Text("Reopen") }
                    if (c.cancel) TextButton(onClick = { ask = "cancel" }) { Text("Cancel ticket", color = Color(0xFFB91C1C)) }
                }
                Text("History", fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 14.dp, bottom = 4.dp))
            }
            items(r.events, key = { it.sync_id }) { e ->
                Column(Modifier.fillMaxWidth().padding(vertical = 5.dp)) {
                    Text("${if (e.by_user == "system") "System" else nm(e.by_user)} ${eventText(e) { nm(it) }} · ${fmt(e.created_at)}",
                        fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    e.note?.takeIf { it.isNotBlank() }?.let {
                        Text((if (e.internal) "🔒 " else "") + it, Modifier.padding(top = 2.dp)
                            .background(if (e.internal) Color(0x33EAB308) else MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(10.dp)).padding(8.dp))
                    }
                    dataBitmap(e.attachment)?.let { Image(it, "Photo", Modifier.padding(top = 4.dp).size(200.dp), contentScale = ContentScale.Fit) }
                }
            }
            if (c.comment) item {
                Column(Modifier.padding(top = 12.dp)) {
                    OutlinedTextField(value = comment, onValueChange = { comment = it.take(3000) }, modifier = Modifier.fillMaxWidth(),
                        label = { Text(if (t.status == "waiting_user" && !(meta?.me?.is_it ?: false)) "IT is waiting for your reply" else "Write a comment") })
                    dataBitmap(cPhoto)?.let { Image(it, "Photo", Modifier.padding(top = 4.dp).size(100.dp), contentScale = ContentScale.Crop) }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 6.dp)) {
                        TextButton(onClick = { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }) { Text("📷 Photo") }
                        if (c.internal) Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(checked = internal, onCheckedChange = { internal = it }); Text("Internal", fontSize = 13.sp) }
                        Spacer(Modifier.weight(1f))
                        Button(enabled = !sending, onClick = send@{
                            if (comment.isBlank() && cPhoto == null) return@send
                            sending = true
                            scope.launch {
                                runCatching { Api.itComment(ref, comment.trim(), cPhoto, internal) }
                                    .onSuccess { comment = ""; cPhoto = null; internal = false; reload++ }
                                    .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                                sending = false
                            }
                        }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF00A884))) { Text("Send") }
                    }
                }
            }
        }
    }
    // dialogs for actions that need a note or a choice
    val a = ask ?: return
    val t = d?.ticket ?: return
    var note by remember(a) { mutableStateOf("") }
    var choice by remember(a) { mutableStateOf("") }
    var stars by remember(a) { mutableStateOf(0) }
    var menu by remember(a) { mutableStateOf(false) }
    val title = when (a) {
        "resolve" -> if (t.kind == "task") "Mark task done" else "Resolve"; "wait" -> "Ask the user"; "assign" -> "Assign to"
        "priority" -> "Change priority"; "confirm" -> "Confirm the fix"; "rate" -> "Rate the IT support"; "reopen" -> "Reopen"; else -> "Cancel ticket"
    }
    AlertDialog(
        onDismissRequest = { ask = null },
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when (a) {
                    "assign" -> {
                        Box {
                            OutlinedButton(onClick = { menu = true }) { Text(if (choice.isBlank()) "Pick IT person" else choice) }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                (meta?.team ?: emptyList()).forEach { m ->
                                    DropdownMenuItem(text = { Text(m.username + if (m.role == "head") " (Head)" else "") }, onClick = { choice = m.username; menu = false })
                                }
                            }
                        }
                    }
                    "priority" -> Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        listOf("critical", "high", "medium", "low").forEach { p -> FilterChip(selected = choice == p, onClick = { choice = p }, label = { Text(PRI_LABEL[p] ?: p, fontSize = 12.sp) }) }
                    }
                    "confirm", "rate" -> Row {
                        (1..5).forEach { n -> Text("★", fontSize = 32.sp, color = if (n <= stars) Color(0xFFEAB308) else Color(0xFFCBD5E1), modifier = Modifier.clickable { stars = n }.padding(2.dp)) }
                    }
                    else -> Unit
                }
                OutlinedTextField(value = note, onValueChange = { note = it.take(2000) }, modifier = Modifier.fillMaxWidth(),
                    label = { Text(when (a) { "resolve" -> "What was done *"; "wait" -> "What do you need from them *"; "reopen" -> "What is still wrong *"; "confirm", "rate" -> "Feedback (optional)"; else -> "Note (optional)" }) })
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val n = note.trim()
                when (a) {
                    "resolve" -> if (n.isNotBlank()) run("Resolved", "action" to "resolve", "note" to n)
                    "wait" -> if (n.isNotBlank()) run("Sent to the user", "action" to "wait", "note" to n)
                    "reopen" -> if (n.isNotBlank()) run("Reopened", "action" to "reopen", "note" to n)
                    "assign" -> if (choice.isNotBlank()) run("Assigned", "action" to "assign", "to" to choice, "note" to n)
                    "priority" -> if (choice.isNotBlank()) run("Priority changed", "action" to "priority", "priority" to choice, "note" to n)
                    "confirm" -> run("Thank you!", "action" to "close", "rating" to (if (stars > 0) stars else null), "feedback" to n)
                    "rate" -> if (stars > 0) run("Thank you!", "action" to "rate", "rating" to stars, "feedback" to n)
                    "cancel" -> run("Cancelled", "action" to "cancel", "note" to n)
                }
            }) { Text("OK") }
        },
        dismissButton = { TextButton(onClick = { ask = null }) { Text("Back") } }
    )
}
