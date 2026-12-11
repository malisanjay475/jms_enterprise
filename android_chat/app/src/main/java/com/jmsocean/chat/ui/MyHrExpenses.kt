package com.jmsocean.chat.ui

import android.app.DatePickerDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.runtime.mutableStateListOf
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
import androidx.core.content.FileProvider
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.ExpDraftLine
import com.jmsocean.chat.data.HrAssetIssue
import com.jmsocean.chat.data.HrExpClaim
import com.jmsocean.chat.data.HrExpDetail
import com.jmsocean.chat.data.HrExpMy
import com.jmsocean.chat.data.HrExpPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

// My HR, phase 7: expense claims (bill photo per expense; manager, then HR approves; paid with salary or
// separately) and the company items issued to me (phone, tools, uniform...), which I confirm I got.

private val E_GREEN = Color(0xFF0E9F6E)
private val E_RED = Color(0xFFD92D20)
private val E_AMBER = Color(0xFFC27803)
private val E_BLUE = Color(0xFF0369A1)

private fun eToday(): String = LocalDate.now(ZoneId.of("Asia/Kolkata")).toString()
private fun eRs(v: Double?): String = if (v == null) "-" else "₹" + String.format(Locale.ENGLISH, "%,d", Math.round(v))
private val E_MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
private fun eDay(d: String?): String = runCatching { val x = LocalDate.parse(d!!.take(10)); "${x.dayOfMonth} ${E_MONTHS[x.monthValue - 1]}" }.getOrDefault(d ?: "-")
private fun eMonth(m: String?): String = runCatching { "${E_MONTHS[m!!.substring(5, 7).toInt() - 1]} ${m.take(4)}" }.getOrDefault(m ?: "")
private fun statusColor(s: String) = when (s) { "paid" -> E_GREEN; "rejected" -> E_RED; "approved", "manager_ok" -> E_BLUE; "submitted" -> E_AMBER; else -> Color.Gray }

@Composable
private fun ECard(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
        .padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@Composable
private fun EMuted(text: String) = Text(text, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun EPill(text: String, color: Color) {
    Text(text, color = color, fontSize = 11.sp, fontWeight = FontWeight.Bold,
        modifier = Modifier.background(color.copy(alpha = 0.12f), RoundedCornerShape(20.dp)).padding(horizontal = 8.dp, vertical = 2.dp))
}

private fun pickDay(ctx: Context, start: String, onPick: (String) -> Unit) {
    val d = runCatching { LocalDate.parse(start) }.getOrDefault(LocalDate.now())
    DatePickerDialog(ctx, { _, y, m, day -> onPick(LocalDate.of(y, m + 1, day).toString()) }, d.year, d.monthValue - 1, d.dayOfMonth).apply {
        datePicker.maxDate = System.currentTimeMillis()
    }.show()
}

/** Shrinks a bill photo to a JPEG data URL under ~1.4 MB (readable, but small enough to send). */
private suspend fun billPhoto(ctx: Context, uri: Uri): String = withContext(Dispatchers.IO) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    ctx.contentResolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 1800) sample *= 2
    val src = ctx.contentResolver.openInputStream(uri).use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
        ?: throw IllegalStateException("Could not read this photo")
    var max = 1800
    var q = 80
    repeat(6) {
        val k = minOf(1f, max.toFloat() / maxOf(src.width, src.height))
        val bmp = if (k < 1f) Bitmap.createScaledBitmap(src, (src.width * k).toInt(), (src.height * k).toInt(), true) else src
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, q, out)
        if (out.size() < 1_400_000) return@withContext "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        max = (max * 0.75).toInt(); q = maxOf(55, q - 8)
    }
    throw IllegalStateException("This photo is too large")
}

/** A picked PDF (or image) as a data URL; PDFs up to 2 MB. */
private suspend fun billFile(ctx: Context, uri: Uri): String {
    val mime = ctx.contentResolver.getType(uri) ?: ""
    if (mime.startsWith("image/")) return billPhoto(ctx, uri)
    if (mime != "application/pdf") throw IllegalStateException("Pick a photo or a PDF")
    return withContext(Dispatchers.IO) {
        val bytes = ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: throw IllegalStateException("Could not read the file")
        if (bytes.size > 2 * 1024 * 1024) throw IllegalStateException("PDF is too large (keep it under 2 MB)")
        "data:application/pdf;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
    }
}

private fun openBill(ctx: Context, scope: kotlinx.coroutines.CoroutineScope, fileId: Int, mime: String?) = scope.launch {
    runCatching {
        val f = Api.hrExpBillFile(ctx, fileId, mime)
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", f)
        ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime ?: "image/jpeg").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }.onFailure { Toast.makeText(ctx, if (it is ActivityNotFoundException) "No app on this phone can open this file" else it.message, Toast.LENGTH_LONG).show() }
}

@Composable
fun HrExpensesTab() {
    val ctx = LocalContext.current
    var data by remember { mutableStateOf<HrExpMy?>(null) }
    var assets by remember { mutableStateOf<List<HrAssetIssue>?>(null) }
    var reload by remember { mutableStateOf(0) }
    var view by remember { mutableStateOf("mine") }          // mine | approve
    var editing by remember { mutableStateOf<Pair<Int?, HrExpDetail?>?>(null) }  // (claim id or null, loaded claim)
    var opened by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(reload) {
        runCatching { Api.hrExpMy() }.onSuccess { data = it }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
        runCatching { Api.hrAssetsMy() }.onSuccess { assets = it.issues }
    }
    val d = data
    val ed = editing
    val op = opened
    when {
        d == null -> LinearProgressIndicator(Modifier.fillMaxWidth().padding(12.dp))
        ed != null -> ClaimEditor(d, ed.second, onClose = { changed -> editing = null; if (changed) reload++ })
        op != null -> ClaimView(op, onBack = { changed -> opened = null; if (changed) reload++ }, onEdit = { det -> opened = null; editing = det.claim.id to det })
        else -> {
            ECard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("🧾 Expense claims", fontWeight = FontWeight.Bold, fontSize = 16.sp, modifier = Modifier.weight(1f))
                    Button(onClick = { editing = null to null }) { Text("+ New claim") }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("Waiting" to d.totals.pending, "To be paid" to d.totals.to_be_paid, "Paid" to d.totals.paid).forEach { (l, v) ->
                        Column(Modifier.weight(1f).border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(12.dp)).padding(8.dp)) {
                            EMuted(l); Text(eRs(v), fontWeight = FontWeight.Bold)
                        }
                    }
                }
                EMuted("Take a photo of each bill. Your manager approves, then HR. Approved money comes with your salary unless HR pays it separately. Claim within ${d.max_age_days} days.")
                if (d.to_approve > 0 || d.is_hr) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = view == "mine", onClick = { view = "mine" }, label = { Text("My claims") })
                    FilterChip(selected = view == "approve", onClick = { view = "approve" }, label = { Text("To approve" + if (d.to_approve > 0) " (${d.to_approve})" else "") })
                }
            }
            if (view == "approve") ApprovalList { opened = it }
            else ECard {
                if (d.claims.isEmpty()) EMuted("No claims yet. Tap New claim to add your first one.")
                d.claims.forEachIndexed { i, c ->
                    if (i > 0) HorizontalDivider()
                    ClaimRow(c) { opened = c.id }
                }
            }
            MyAssets(assets) { reload++ }
        }
    }
}

@Composable
private fun ClaimRow(c: HrExpClaim, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onClick() }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(listOfNotNull(c.employee?.name, c.title?.takeIf { it.isNotBlank() } ?: c.claim_no).joinToString(" · "), fontWeight = FontWeight.SemiBold, maxLines = 1)
            EMuted(listOfNotNull(c.claim_no, c.lines_count?.let { "$it item(s)" }, c.submitted_at?.let { "sent ${eDay(it)}" },
                if (c.status == "approved") (if (c.pay_via == "payroll") "with salary ${eMonth(c.pay_month)}" else "HR will pay") else null,
                if (c.status == "paid") "paid ${eDay(c.paid_on)}" else null).joinToString(" · "))
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(eRs(c.approved_total ?: c.total), fontWeight = FontWeight.Bold)
            EPill(c.status_label, statusColor(c.status))
        }
    }
}

@Composable
private fun ApprovalList(onOpen: (Int) -> Unit) {
    val ctx = LocalContext.current
    var list by remember { mutableStateOf<List<HrExpClaim>?>(null) }
    LaunchedEffect(Unit) { runCatching { Api.hrExpApprovals() }.onSuccess { list = it.claims }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() } }
    ECard {
        Text("Waiting for you", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        val l = list
        when {
            l == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            l.isEmpty() -> EMuted("Nothing to approve.")
            else -> l.forEachIndexed { i, c -> if (i > 0) HorizontalDivider(); ClaimRow(c) { onOpen(c.id) } }
        }
    }
}

/* ---------------- one claim: view, approve ---------------- */

@Composable
private fun ClaimView(id: Int, onBack: (Boolean) -> Unit, onEdit: (HrExpDetail) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var det by remember { mutableStateOf<HrExpDetail?>(null) }
    var busy by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf("") }
    var payVia by remember { mutableStateOf("payroll") }
    val cuts = remember { mutableStateMapOf<Int, String>() }
    var confirmDelete by remember { mutableStateOf(false) }
    LaunchedEffect(id) {
        runCatching { Api.hrExpClaim(id) }.onSuccess { det = it; it.lines.forEach { l -> cuts[l.id] = Math.round(l.approved ?: l.amount).toString() } }
            .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show(); onBack(false) }
    }
    fun act(msg: String, block: suspend () -> Unit) {
        busy = true
        scope.launch {
            runCatching { block() }.onSuccess { Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show(); onBack(true) }
                .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
            busy = false
        }
    }
    val d = det
    ECard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { onBack(false) }) { Text("‹ Back") }
            Spacer(Modifier.weight(1f))
            d?.let { EPill(it.claim.status_label, statusColor(it.claim.status)) }
        }
        if (d == null) { LinearProgressIndicator(Modifier.fillMaxWidth()); return@ECard }
        val c = d.claim
        val acting = d.can_act != null
        Text("${c.claim_no}${if (!d.mine) " · ${d.employee.name}" else ""}", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        c.title?.takeIf { it.isNotBlank() }?.let { Text(it) }
        if (!d.mine) EMuted(listOfNotNull(d.employee.employee_code, d.employee.department, d.employee.designation).joinToString(" · "))
        c.warnings.forEach { Text("⚠ $it", color = E_AMBER, fontSize = 12.sp) }
        d.lines.forEachIndexed { i, l ->
            if (i > 0) HorizontalDivider()
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("${eDay(l.date)} · ${l.category_label}", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                    EMuted(listOfNotNull(l.description, listOfNotNull(l.from_place, l.to_place).takeIf { it.isNotEmpty() }?.joinToString(" → "),
                        l.km?.let { "${it.toInt()} km" }).joinToString(" · "))
                    if (l.file_id != null) TextButton(onClick = { openBill(ctx, scope, l.file_id, l.file_type) }, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                        Text(if (l.file_type == "application/pdf") "📄 View bill" else "🖼 View bill", fontSize = 12.sp)
                    }
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text(eRs(l.amount), fontWeight = FontWeight.Bold)
                    if (acting) OutlinedTextField(value = cuts[l.id] ?: "", onValueChange = { v -> cuts[l.id] = v.filter { it.isDigit() }.take(7) },
                        label = { Text("Approve") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.width(110.dp))
                    else if (l.approved != null && l.approved != l.amount) Text("approved ${eRs(l.approved)}", fontSize = 11.sp, color = E_AMBER)
                }
            }
        }
        HorizontalDivider()
        Row {
            Text("Total", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            val shown = if (acting) d.lines.sumOf { (cuts[it.id] ?: "").toDoubleOrNull() ?: 0.0 } else c.approved_total ?: c.total
            Text(eRs(shown), fontWeight = FontWeight.ExtraBold)
        }
        when (c.status) {
            "approved" -> EMuted(if (c.pay_via == "payroll") "Approved. Comes with your salary for ${eMonth(c.pay_month)}." else "Approved. HR will pay it separately.")
            "paid" -> Text("Paid on ${eDay(c.paid_on)}${c.paid_ref?.let { " · $it" } ?: ""}", color = E_GREEN, fontSize = 13.sp)
            "rejected" -> Text("Not approved by ${c.rejected_by ?: ""}: ${c.reject_reason ?: ""}", color = E_RED, fontSize = 13.sp)
        }
        if (acting) {
            if (d.can_act == "hr") Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = payVia == "payroll", onClick = { payVia = "payroll" }, label = { Text("Pay with salary") })
                FilterChip(selected = payVia == "separate", onClick = { payVia = "separate" }, label = { Text("Pay separately") })
            }
            OutlinedTextField(value = note, onValueChange = { note = it.take(300) }, modifier = Modifier.fillMaxWidth(), label = { Text("Note (needed to reject)") })
            EMuted("You can lower an amount, not raise it.")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = {
                    if (note.isBlank()) Toast.makeText(ctx, "Write why it is rejected", Toast.LENGTH_SHORT).show()
                    else act("Rejected") { Api.hrExpDecide(c.id, false, emptyMap(), note, null) }
                }, enabled = !busy, modifier = Modifier.weight(1f)) { Text("Reject", color = E_RED) }
                Button(onClick = {
                    val m = d.lines.associate { it.id to ((cuts[it.id] ?: "").toDoubleOrNull() ?: 0.0) }
                    act("Approved") { Api.hrExpDecide(c.id, true, m, note, if (d.can_act == "hr") payVia else null) }
                }, enabled = !busy, modifier = Modifier.weight(1f), colors = ButtonDefaults.buttonColors(containerColor = E_GREEN)) { Text("Approve") }
            }
        }
        if (d.mine) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            when (c.status) {
                "draft" -> {
                    OutlinedButton(onClick = { confirmDelete = true }, enabled = !busy) { Text("Delete", color = E_RED) }
                    OutlinedButton(onClick = { onEdit(d) }, enabled = !busy, modifier = Modifier.weight(1f)) { Text("Edit") }
                    Button(onClick = { act("Sent for approval") { Api.hrExpSubmit(c.id) } }, enabled = !busy, modifier = Modifier.weight(1f)) { Text("Send") }
                }
                "submitted", "manager_ok", "rejected" -> OutlinedButton(onClick = { act("Back to draft. Edit and send again.") { Api.hrExpWithdraw(c.id) } }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                    Text(if (c.status == "rejected") "Edit and send again" else "Take back to change it")
                }
            }
        }
        if (d.history.isNotEmpty()) {
            HorizontalDivider()
            Text("History", fontWeight = FontWeight.Bold, fontSize = 13.sp)
            d.history.forEach { h -> EMuted("${h.action}${h.note?.let { " · $it" } ?: ""} · ${h.actor ?: ""} · ${eDay(h.at)}") }
        }
    }
    if (confirmDelete) AlertDialog(onDismissRequest = { confirmDelete = false }, title = { Text("Delete this draft?") },
        confirmButton = { TextButton(onClick = { confirmDelete = false; act("Deleted") { Api.hrExpDelete(id) } }) { Text("Delete", color = E_RED) } },
        dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancel") } })
}

/* ---------------- write a claim ---------------- */

@Composable
private fun ClaimEditor(my: HrExpMy, existing: HrExpDetail?, onClose: (Boolean) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val cats = my.categories
    var title by remember { mutableStateOf(existing?.claim?.title ?: "") }
    val lines = remember {
        mutableStateListOf<ExpDraftLine>().apply {
            existing?.lines?.forEach { l ->
                add(ExpDraftLine(l.date, l.category, l.description ?: "", if (l.km == null) Math.round(l.amount).toString() else "", l.km?.let { Math.round(it).toString() } ?: "",
                    l.vehicle ?: "two_wheeler", l.from_place ?: "", l.to_place ?: "", l.file_id, l.file_type))
            }
            if (isEmpty()) add(ExpDraftLine(eToday(), "travel"))
        }
    }
    var busy by remember { mutableStateOf<String?>(null) }
    var problems by remember { mutableStateOf<List<String>>(emptyList()) }
    var billFor by remember { mutableStateOf(-1) }
    var cameraUri by remember { mutableStateOf<Uri?>(null) }

    fun upload(index: Int, read: suspend () -> String) {
        busy = "Attaching bill…"
        scope.launch {
            runCatching { Api.hrExpReceipt(read()) }
                .onSuccess { r -> if (index in lines.indices) lines[index] = lines[index].copy(fileId = r.file_id, fileType = r.type) }
                .onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
            busy = null
        }
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val u = cameraUri
        if (ok && u != null && billFor >= 0) upload(billFor) { billPhoto(ctx, u) }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null && billFor >= 0) upload(billFor) { billFile(ctx, uri) }
    }
    fun takePhoto(i: Int) {
        billFor = i
        val dir = File(ctx.cacheDir, "camera").apply { mkdirs() }
        val f = File(dir, "bill-${System.currentTimeMillis()}.jpg")
        val u = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", f)
        cameraUri = u
        runCatching { camera.launch(u) }.onFailure { Toast.makeText(ctx, "No camera app found", Toast.LENGTH_SHORT).show() }
    }
    fun policy(cat: String): HrExpPolicy? = cats.firstOrNull { it.category == cat }
    fun lineAmount(l: ExpDraftLine): Double = if (policy(l.category)?.km == true)
        (l.km.toDoubleOrNull() ?: 0.0) * (if (l.vehicle == "four_wheeler") my.km_rate.four_wheeler else my.km_rate.two_wheeler) else l.amount.toDoubleOrNull() ?: 0.0

    fun save(send: Boolean) {
        busy = if (send) "Sending…" else "Saving…"
        scope.launch {
            runCatching {
                val r = Api.hrExpSave(existing?.claim?.id, title.trim(), lines.toList())
                if (send) {
                    if (r.errors.isNotEmpty()) { problems = r.errors; throw IllegalStateException("Fix the items marked below, then send") }
                    Api.hrExpSubmit(r.id)
                }
                r
            }.onSuccess { r ->
                Toast.makeText(ctx, if (send) "Sent for approval" else if (r.errors.isEmpty()) "Saved as draft" else "Saved. Fix ${r.errors.size} problem(s) before sending.", Toast.LENGTH_LONG).show()
                onClose(true)
            }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() }
            busy = null
        }
    }

    ECard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { onClose(false) }) { Text("‹ Cancel") }
            Text(if (existing == null) "New claim" else "Edit ${existing.claim.claim_no}", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        }
        OutlinedTextField(value = title, onValueChange = { title = it.take(120) }, modifier = Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("What was it for? (e.g. Vendor visit Silvassa)") })
        problems.forEach { Text("• $it", color = E_RED, fontSize = 12.sp) }
    }
    lines.forEachIndexed { i, l ->
        val p = policy(l.category)
        ECard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Expense ${i + 1}", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                OutlinedButton(onClick = { pickDay(ctx, l.date) { d -> lines[i] = l.copy(date = d) } }) { Text("📅 ${eDay(l.date)}") }
                if (lines.size > 1) TextButton(onClick = { lines.removeAt(i) }) { Text("Remove", color = E_RED) }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                cats.forEach { c -> FilterChip(selected = l.category == c.category, onClick = { lines[i] = l.copy(category = c.category) }, label = { Text(c.label.substringBefore(" (")) }) }
            }
            OutlinedTextField(value = l.description, onValueChange = { lines[i] = l.copy(description = it.take(300)) }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("Details") })
            if (p?.km == true) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = l.from, onValueChange = { lines[i] = l.copy(from = it.take(100)) }, singleLine = true, label = { Text("From") }, modifier = Modifier.weight(1f))
                    OutlinedTextField(value = l.to, onValueChange = { lines[i] = l.copy(to = it.take(100)) }, singleLine = true, label = { Text("To") }, modifier = Modifier.weight(1f))
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = l.km, onValueChange = { v -> lines[i] = l.copy(km = v.filter { it.isDigit() }.take(4)) }, singleLine = true, label = { Text("Km") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.width(90.dp))
                    FilterChip(selected = l.vehicle == "two_wheeler", onClick = { lines[i] = l.copy(vehicle = "two_wheeler") }, label = { Text("Bike ₹${my.km_rate.two_wheeler.toInt()}/km") })
                    FilterChip(selected = l.vehicle == "four_wheeler", onClick = { lines[i] = l.copy(vehicle = "four_wheeler") }, label = { Text("Car ₹${my.km_rate.four_wheeler.toInt()}/km") })
                }
                Text("= ${eRs(lineAmount(l))}", fontWeight = FontWeight.Bold)
            } else {
                OutlinedTextField(value = l.amount, onValueChange = { v -> lines[i] = l.copy(amount = v.filter { it.isDigit() }.take(7)) }, singleLine = true, label = { Text("Amount ₹") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth())
            }
            val amt = lineAmount(l)
            if (p != null && amt > p.limit) Text("Above the ₹${p.limit.toInt()} limit. Your approver will see this.", color = E_AMBER, fontSize = 12.sp)
            val needBill = p != null && !p.km && p.bill_above != null && amt > (p.bill_above ?: 0.0)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (l.fileId != null) {
                    Text(if (l.fileType == "application/pdf") "📄 Bill attached" else "🖼 Bill attached", color = E_GREEN, fontWeight = FontWeight.SemiBold, fontSize = 13.sp,
                        modifier = Modifier.weight(1f).clickable { openBill(ctx, scope, l.fileId, l.fileType) })
                    TextButton(onClick = { lines[i] = l.copy(fileId = null, fileType = null) }) { Text("Remove") }
                } else {
                    Text(if (needBill) "Bill needed" else "Bill (optional)", color = if (needBill) E_RED else MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, modifier = Modifier.weight(1f))
                    OutlinedButton(onClick = { takePhoto(i) }, enabled = busy == null) { Text("📷 Photo") }
                    OutlinedButton(onClick = { billFor = i; picker.launch(arrayOf("image/*", "application/pdf")) }, enabled = busy == null) { Text("📎 File") }
                }
            }
        }
    }
    ECard {
        OutlinedButton(onClick = { lines.add(ExpDraftLine(lines.lastOrNull()?.date ?: eToday(), "travel")) }, modifier = Modifier.fillMaxWidth(), enabled = lines.size < 40) { Text("+ Add another expense") }
        Row {
            Text("Total", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            Text(eRs(lines.sumOf { lineAmount(it) }), fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
        }
        busy?.let { Text(it, fontSize = 13.sp) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { save(false) }, enabled = busy == null, modifier = Modifier.weight(1f)) { Text("Save draft") }
            Button(onClick = { save(true) }, enabled = busy == null, modifier = Modifier.weight(1f)) { Text("Send for approval") }
        }
    }
}

/* ---------------- my company items ---------------- */

@Composable
private fun MyAssets(items: List<HrAssetIssue>?, onChanged: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    if (items.isNullOrEmpty()) return
    val out = items.filter { it.returned_on == null }
    ECard {
        Text("📦 Company items with me", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        EMuted("Return phones, laptops, tools and ID cards to HR when you leave. Uniform and safety gear are yours to use.")
        if (out.isEmpty()) EMuted("Nothing with you right now.")
        out.forEachIndexed { i, a ->
            if (i > 0) HorizontalDivider()
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(a.name + if (a.qty > 1) " × ${a.qty}" else "", fontWeight = FontWeight.SemiBold)
                    EMuted(listOfNotNull(a.asset_code, a.serial_no, "since ${eDay(a.issued_on)}", a.due_back?.let { "return by ${eDay(it)}" }).joinToString(" · "))
                }
                if (a.ack_at == null) Button(onClick = {
                    scope.launch { runCatching { Api.hrAssetAck(a.id) }.onSuccess { onChanged() }.onFailure { Toast.makeText(ctx, it.message, Toast.LENGTH_LONG).show() } }
                }) { Text("I got it") } else EPill("Confirmed", E_GREEN)
            }
        }
        val back = items.filter { it.returned_on != null }
        if (back.isNotEmpty()) EMuted("Returned: " + back.joinToString(", ") { "${it.name} (${eDay(it.returned_on)})" })
    }
}
