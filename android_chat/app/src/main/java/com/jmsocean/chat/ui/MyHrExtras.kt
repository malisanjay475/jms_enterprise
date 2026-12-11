package com.jmsocean.chat.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.HrDoc
import com.jmsocean.chat.data.HrDocsReply
import com.jmsocean.chat.data.HrFeedback
import com.jmsocean.chat.data.HrFeedbackReply
import com.jmsocean.chat.data.HrOrgRow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// My HR extras: feedback (praise from anyone, coaching notes from the manager / HR) and
// my documents (Aadhaar, PAN, bank proof... seen only by me and HR). Same rules as the
// website; the server checks every action.

private val HR_IST: ZoneId = ZoneId.of("Asia/Kolkata")
private val HR_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy, h:mm a", Locale.ENGLISH)
private fun hrWhen(iso: String?): String = runCatching { HR_FMT.format(Instant.parse(iso).atZone(HR_IST)) }.getOrDefault("")
private val FB_LOOK = mapOf(
    "praise" to Triple("👏", "Praise", Color(0xFF0E9F6E)),
    "suggestion" to Triple("💡", "Suggestion", Color(0xFF0369A1)),
    "concern" to Triple("⚠️", "Concern", Color(0xFFD92D20)),
    "one_on_one" to Triple("💬", "One-on-one note", Color(0xFF475569))
)
private const val MAX_DOC = 4 * 1024 * 1024

@Composable
private fun XCard(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
        .padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@Composable
private fun XMuted(text: String) = Text(text, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun FeedbackItem(f: HrFeedback) {
    val (icon, label, color) = FB_LOOK[f.kind] ?: Triple("💬", f.kind_label, Color(0xFF475569))
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        Box(Modifier.size(36.dp).background(color.copy(alpha = 0.12f), RoundedCornerShape(11.dp)), contentAlignment = Alignment.Center) { Text(icon, fontSize = 17.sp) }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(f.kind_label.ifBlank { label }, fontWeight = FontWeight.Bold, fontSize = 13.sp, color = color)
                Text("  · ${f.from_name ?: f.from_user}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (f.is_private) Text("  🔒 private", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Text(f.body, fontSize = 14.sp)
            XMuted(hrWhen(f.created_at))
        }
    }
}

/**
 * Feedback list. [user] null = mine (with a "Praise a colleague" button);
 * a team member's id = their feed plus the give-feedback form for the manager / HR.
 */
@Composable
fun HrFeedbackTab(user: Int?) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<HrFeedbackReply?>(null) }
    var reload by remember { mutableStateOf(0) }
    var praise by remember { mutableStateOf(false) }
    LaunchedEffect(user, reload) {
        runCatching { Api.hrFeedback(user) }.onSuccess { data = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    if (user == null) XCard {
        Text("👏 Praise a colleague", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        XMuted("Thank someone for good work. They get it on JMS Chat and it stays on their HR record.")
        Button(onClick = { praise = true }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF024C81))) { Text("Give praise") }
    }
    val d = data
    if (user != null && d != null && d.can.give) XCard {
        var kind by remember { mutableStateOf("praise") }
        var text by remember { mutableStateOf("") }
        var priv by remember { mutableStateOf(false) }
        var busy by remember { mutableStateOf(false) }
        Text("Give feedback", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FB_LOOK.filterKeys { it == "praise" || d.can.coach }.forEach { (k, v) ->
                FilterChip(selected = kind == k, onClick = { kind = k }, label = { Text("${v.first} ${v.second}") })
            }
        }
        OutlinedTextField(value = text, onValueChange = { text = it.take(1500) }, modifier = Modifier.fillMaxWidth().heightIn(min = 100.dp),
            placeholder = { Text("Be specific: what happened, and why it mattered") })
        if (kind != "praise" && d.can.coach) Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = priv, onCheckedChange = { priv = it })
            XMuted("Private: only the manager and HR see it")
        }
        Button(enabled = !busy && text.trim().length >= 3, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF024C81)), onClick = {
            busy = true
            scope.launch {
                runCatching { Api.hrGiveFeedback(user, kind, text.trim(), priv && kind != "praise") }
                    .onSuccess { text = ""; priv = false; reload++; Toast.makeText(ctx, "Feedback saved", Toast.LENGTH_SHORT).show() }
                    .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                busy = false
            }
        }) { Text(if (busy) "Sending…" else "Send") }
    }
    XCard {
        Text(if (user == null) "💬 Feedback for me" else "💬 Feedback", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        val rows = d?.rows
        when {
            d == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            rows.isNullOrEmpty() -> XMuted(if (user == null) "No feedback yet. Praise and notes from your manager and colleagues show here." else "No feedback yet.")
            else -> rows.forEachIndexed { i, f -> if (i > 0) HorizontalDivider(); FeedbackItem(f) }
        }
    }
    if (praise) PraiseDialog(onDismiss = { praise = false })
}

/** Pick a colleague (from the org list) and write the praise. */
@Composable
private fun PraiseDialog(onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var people by remember { mutableStateOf<List<HrOrgRow>?>(null) }
    var q by remember { mutableStateOf("") }
    var who by remember { mutableStateOf<HrOrgRow?>(null) }
    var text by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        runCatching { Api.hrOrg() }.onSuccess { r -> people = r.rows.filter { !it.username.equals(com.jmsocean.chat.data.Session.username ?: "", ignoreCase = true) } }
            .onFailure { people = emptyList(); Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
    }
    AlertDialog(onDismissRequest = onDismiss,
        title = { Text(who?.let { "Praise ${it.name}" } ?: "Who do you want to praise?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val w = who
                if (w == null) {
                    OutlinedTextField(value = q, onValueChange = { q = it }, singleLine = true, placeholder = { Text("Search name or department") }, modifier = Modifier.fillMaxWidth())
                    val list = people
                    if (list == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                    else Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
                        list.filter { p -> q.isBlank() || listOfNotNull(p.name, p.designation, p.department).joinToString(" ").contains(q.trim(), ignoreCase = true) }
                            .take(60).forEach { p ->
                                Column(Modifier.fillMaxWidth().clickable { who = p }.padding(vertical = 8.dp)) {
                                    Text(p.name, fontWeight = FontWeight.SemiBold)
                                    XMuted(listOfNotNull(p.designation, p.department).joinToString(" · "))
                                }
                            }
                    }
                } else {
                    XMuted(listOfNotNull(w.designation, w.department).joinToString(" · "))
                    OutlinedTextField(value = text, onValueChange = { text = it.take(1500) }, modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp),
                        placeholder = { Text("e.g. Thanks for staying back to fix the heater on Line 3") })
                }
            }
        },
        confirmButton = {
            val w = who
            if (w != null) TextButton(enabled = !busy && text.trim().length >= 3, onClick = {
                busy = true
                scope.launch {
                    runCatching { Api.hrGiveFeedback(w.user_id, "praise", text.trim(), false) }
                        .onSuccess { Toast.makeText(ctx, "Praise sent to ${w.name}", Toast.LENGTH_SHORT).show(); onDismiss() }
                        .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                    busy = false
                }
            }) { Text(if (busy) "Sending…" else "Send praise") }
        },
        dismissButton = { TextButton(onClick = { if (who != null) who = null else onDismiss() }) { Text(if (who != null) "Back" else "Cancel") } })
}

private fun displayName(ctx: Context, uri: Uri): String = runCatching {
    ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
}.getOrNull() ?: "document"

/** Reads a picked file as a data URL. Only PDF / JPEG / PNG up to 4 MB (the server checks the bytes too). */
private suspend fun readDoc(ctx: Context, uri: Uri): Pair<String, String> = withContext(Dispatchers.IO) {
    val mime = ctx.contentResolver.getType(uri) ?: "application/octet-stream"
    if (mime !in setOf("application/pdf", "image/jpeg", "image/png")) throw IllegalStateException("Only PDF, JPG or PNG files can be uploaded")
    val bytes = ctx.contentResolver.openInputStream(uri)?.use { input ->
        val buf = java.io.ByteArrayOutputStream()
        val chunk = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(chunk); if (n < 0) break
            buf.write(chunk, 0, n)
            if (buf.size() > MAX_DOC) throw IllegalStateException("File is too large (keep it under 4 MB)")
        }
        buf.toByteArray()
    } ?: throw IllegalStateException("Could not read the file")
    displayName(ctx, uri) to "data:$mime;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
}

private fun kb(n: Long) = if (n >= 1048576) String.format(Locale.ENGLISH, "%.1f MB", n / 1048576.0) else "${maxOf(1, n / 1024)} KB"

/** My documents: list, open, upload, remove (until HR verifies it). */
@Composable
fun HrDocumentsTab() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<HrDocsReply?>(null) }
    var picked by remember { mutableStateOf<Uri?>(null) }
    var confirmDel by remember { mutableStateOf<HrDoc?>(null) }
    LaunchedEffect(Unit) { runCatching { Api.hrDocuments() }.onSuccess { data = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() } }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> if (uri != null) picked = uri }
    fun open(d: HrDoc) = scope.launch {
        runCatching {
            val f = Api.hrDocumentFile(ctx, d)
            val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", f)
            ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, d.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }.onFailure { Toast.makeText(ctx, if (it is ActivityNotFoundException) "No app on this phone can open this file" else it.message, Toast.LENGTH_LONG).show() }
    }
    XCard {
        Text("📁 My documents", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        XMuted("Aadhaar, PAN, bank proof, certificates and letters. Only you and HR can see them. PDF, JPG or PNG up to 4 MB.")
        if (data?.can?.upload == true) OutlinedButton(onClick = { pick.launch(arrayOf("application/pdf", "image/jpeg", "image/png")) }, modifier = Modifier.fillMaxWidth()) { Text("⬆ Upload a document") }
    }
    XCard {
        val d = data
        when {
            d == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            d.rows.isEmpty() -> XMuted("No documents yet.")
            else -> d.rows.forEachIndexed { i, doc ->
                if (i > 0) HorizontalDivider()
                Row(Modifier.fillMaxWidth().clickable { open(doc) }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(if (doc.mime == "application/pdf") "📄" else "🖼", fontSize = 22.sp)
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(doc.doc_label + (doc.title?.let { " · $it" } ?: ""), fontWeight = FontWeight.SemiBold)
                        XMuted("${doc.file_name} · ${kb(doc.size_bytes)} · ${hrWhen(doc.created_at)}")
                        Text(if (doc.verified_at != null) "✓ Verified by HR" else "Waiting for HR to verify", fontSize = 12.sp,
                            color = if (doc.verified_at != null) Color(0xFF0E9F6E) else Color(0xFFC27803), fontWeight = FontWeight.SemiBold)
                    }
                    if (doc.verified_at == null) TextButton(onClick = { confirmDel = doc }) { Text("Remove", color = Color(0xFFD92D20)) }
                }
            }
        }
    }
    picked?.let { uri ->
        UploadDialog(uri, data?.types?.map { it.code to it.label } ?: emptyList(), onDismiss = { picked = null }) { r -> data = r; picked = null }
    }
    confirmDel?.let { doc ->
        AlertDialog(onDismissRequest = { confirmDel = null }, title = { Text("Remove ${doc.doc_label}?") },
            text = { Text("The file is deleted from your HR record.") },
            confirmButton = { TextButton(onClick = {
                confirmDel = null
                scope.launch { runCatching { Api.hrDeleteDocument(doc.id) }.onSuccess { data = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() } }
            }) { Text("Remove", color = Color(0xFFD92D20)) } },
            dismissButton = { TextButton(onClick = { confirmDel = null }) { Text("Cancel") } })
    }
}

@Composable
private fun UploadDialog(uri: Uri, types: List<Pair<String, String>>, onDismiss: () -> Unit, onDone: (HrDocsReply) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var type by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val name = remember(uri) { displayName(ctx, uri) }
    AlertDialog(onDismissRequest = { if (!busy) onDismiss() },
        title = { Text("Upload document") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                XMuted("📎 $name")
                Text("What is it?", fontWeight = FontWeight.SemiBold)
                Column(Modifier.heightIn(max = 260.dp).verticalScroll(rememberScrollState())) {
                    types.forEach { (code, label) ->
                        Row(Modifier.fillMaxWidth().clickable { type = code }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(if (type == code) "◉" else "○", color = if (type == code) Color(0xFF024C81) else MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.width(8.dp)); Text(label)
                        }
                    }
                }
                OutlinedTextField(value = note, onValueChange = { note = it.take(150) }, singleLine = true, label = { Text("Note (optional)") }, modifier = Modifier.fillMaxWidth())
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
        },
        confirmButton = {
            TextButton(enabled = !busy && type.isNotBlank(), onClick = {
                busy = true
                scope.launch {
                    runCatching { val (fileName, data) = readDoc(ctx, uri); Api.hrUploadDocument(type, note.trim(), fileName, data) }
                        .onSuccess { Toast.makeText(ctx, "Uploaded. HR will verify it.", Toast.LENGTH_SHORT).show(); onDone(it) }
                        .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
                    busy = false
                }
            }) { Text("Upload") }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onDismiss) { Text("Cancel") } })
}
