package com.jmsocean.store.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.*
import com.jmsocean.store.scan.Newland
import com.jmsocean.store.scan.Scanner
import com.jmsocean.store.print.PrintFrom
import com.jmsocean.store.print.PrintRow
import com.jmsocean.store.ui.theme.status
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneOffset

private val BACK_CHOICES = listOf("Packing", "Moulding", "Assembly", "Dispatch", "Customer", "Other factory")
private val ISSUE_TO = listOf("Packing", "Dispatch", "Moulding", "Assembly", "Other factory", "Return to vendor", "Damaged / scrap")

/** Inward, outward, reinward, scrap or stock count: the items, then the paper. A scan adds its item. */
@Composable
fun EntryScreen(nav: Nav, kind: Kind, onSearch: () -> Unit) {
    val type = kind.type
    val app = StoreApp.instance
    val ctx = LocalContext.current
    val focus = LocalFocusManager.current
    val d = app.repo.drafts.getValue(kind)
    val s by app.repo.stock.collectAsStateWithLifecycle()
    val me by app.repo.me.collectAsStateWithLifecycle()
    val factory by app.repo.factory.collectAsStateWithLifecycle()
    var more by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val on = !d.locked

    fun save() {
        focus.clearFocus()
        app.scope.launch {
            app.repo.submit(d)
            if (d.done != null) { SaveFeedback.success(ctx); app.repo.refresh() } else SaveFeedback.error(ctx)
        }
    }
    fun printSlip(slip: String) {
        app.scope.launch {
            try {
                val rows = app.repo.moves(slip, MoveType.IN, today().minusDays((me?.back_days ?: 31).toLong()).toString(), today().toString()).rows.filter { it.slip_no == slip && !it.cancelled }.reversed()
                if (rows.isEmpty()) { error = "The slip was not found."; return@launch }
                if (app.desk.open(rows.map { m -> PrintRow(m.item_id, m.item_code, m.name, listOf(PrintFrom(m.id, "${num(m.qty)} ${m.uom}, ${m.or_jr_no.ifBlank { "no OR number" }}"))) })) nav.labels() else error = "Labels are still being printed."
            } catch (e: Exception) { error = e.message }
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        Band(kind.label, factory?.name.orEmpty(), onBack = nav::back)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            d.done?.let { x ->
                item(key = "done") {
                    NoticePanel(Notice(true, "${x.items} item${if (x.items > 1) "s" else ""} saved.", x.slip)) {
                        if (kind == Kind.IN && me?.me?.rights?.label == true) {
                            Spacer(Modifier.height(10.dp))
                            Button({ printSlip(x.slip) }, colors = ButtonDefaults.buttonColors(containerColor = androidx.compose.ui.graphics.Color.White, contentColor = status.okPanel)) { Icon(Icons.Default.Print, null); Spacer(Modifier.width(8.dp)); Text("Print its labels") }
                        }
                    }
                }
            }
            item(key = "add") {
                val looking by Scanner.looking.collectAsStateWithLifecycle()
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button({ focus.clearFocus(); Newland.scan(ctx) }, Modifier.weight(1f).heightIn(min = 52.dp), enabled = on, shape = MaterialTheme.shapes.medium) { Icon(Icons.Default.QrCodeScanner, null); Spacer(Modifier.width(8.dp)); Text(if (looking) "Scanning" else "Scan", style = MaterialTheme.typography.titleMedium) }
                    Quiet("Search", onSearch, Modifier.weight(1f).heightIn(min = 52.dp), Icons.Default.Search, on)
                }
            }
            if (d.lines.isEmpty() && d.done == null) item(key = "empty") {
                EmptyNote("Choose the first item", if (type == MoveType.COUNT) "Then write what is on the rack now. JMS corrects the stock to it." else "Scan its label or search for it. Every item adds one line.")
            }
            itemsIndexed(d.lines, key = { _, l -> l.syncId }) { i, l -> s.byId[l.item]?.let { LineCard(d, l, it, s, on, first = i == 0) } }
            if (d.lines.isNotEmpty()) item(key = "head") {
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (type != MoveType.COUNT) {
                            if (kind == Kind.IN) PartyPick("Vendor / received from", d.party, s.vendors, on) { d.party = it; d.partySet = true; d.problem = null }
                            else if (kind != Kind.SCRAP) {
                                Field(if (kind == Kind.BACK) "Comes back from" else "Issued to", d.party, { d.party = it; d.problem = null }, enabled = on)
                                if (on) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) { (if (kind == Kind.BACK) BACK_CHOICES else ISSUE_TO).forEach { n -> Choice(n, d.party == n, { d.party = n; d.problem = null }) } }
                            }
                            if (kind == Kind.IN) Field("Challan / invoice no", d.challan, { d.challan = it }, enabled = on, max = 60) else if (kind != Kind.SCRAP) Field(if (kind == Kind.BACK) "Brought by" else "Taken by", d.person, { d.person = it }, enabled = on, max = 80)
                        }
                        if (more || kind == Kind.COUNT || kind == Kind.SCRAP) {
                            if (kind == Kind.IN) { Field("PO no", d.po, { d.po = it }, enabled = on, max = 60); Field("Vehicle / brought by", d.person, { d.person = it }, enabled = on, max = 80) }
                            Field(if (kind == Kind.SCRAP) "Reason" else "Remark", d.note, { d.note = it }, enabled = on, max = 300)
                        }
                        if (type != MoveType.COUNT) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            DayButton(d.date, me?.back_days ?: 31, on) { d.date = it }
                            if (!more && kind != Kind.SCRAP) TextButton({ more = true }, Modifier.heightIn(min = 48.dp)) { Text(if (kind == Kind.IN) "PO, vehicle, remark" else "Remark") }
                        }
                    }
                }
            }
        }
        val problem = d.problem ?: error
        if (d.lines.isNotEmpty() || problem != null) ActionBar(Modifier.navigationBarsPadding()) {
            problem?.let { NoticePanel(Notice(false, it), Modifier.padding(bottom = if (d.lines.isEmpty()) 0.dp else 10.dp)) }
            if (d.lines.isNotEmpty()) MainButton(if (d.saving) "Saving" else if (d.unsure) "Save again" else "Save ${kind.label.lowercase()}, ${d.lines.size} item${if (d.lines.size > 1) "s" else ""}", ::save, busy = d.saving)
        }
    }
}

@Composable
private fun LineCard(d: Draft, l: DraftLine, x: Item, s: StockList, on: Boolean, first: Boolean) {
    val type = d.type
    val now = d.now(l, x, s)
    val after = d.after(l, x, s)
    val wrong = type == MoveType.OUT && after != null && after < 0
    Panel {
        Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(x.item_code, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                IconButton({ d.lines.remove(l); d.problem = null }, enabled = on) { Icon(Icons.Default.Delete, "Remove ${x.item_code}") }
            }
            Column(Modifier.padding(end = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(x.name, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val where = listOf(x.bin.orEmpty().let { if (it.isBlank()) "" else "Usual location $it" }, l.label.let { if (it.isBlank()) "" else "Label $it" }).filter { it.isNotBlank() }.joinToString(", ")
                if (where.isNotEmpty()) Text(where, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (!l.labelRead) Text("Reading the label", style = MaterialTheme.typography.bodySmall)
                if (s.located) LocationField(
                    when (type) { MoveType.IN -> "Put in"; MoveType.OUT -> "Taken from"; MoveType.COUNT -> "Counted in" }, l.loc, d.places(x, s), { l.loc = it; l.locByHand = true; d.problem = null }, on, x.uom
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Field("${d.kind.qtyLabel} (${x.uom})", l.qty, { v -> if (v.all { it.isDigit() || it == '.' }) { l.qty = v; d.problem = null } }, Modifier.weight(1f), on, number = true, max = 11, error = wrong)
                    Small(if (s.located && now != null) "There now" else "In stock", num(now ?: x.stock))
                    Small(if (wrong) "Not enough" else if (type == MoveType.COUNT) "Difference" else "After", if (after == null) "" else (if (type == MoveType.COUNT && after > 0) "+" else "") + num(after), wrong)
                }
                if (type != MoveType.COUNT) OrderField(l, x.uom, on)
                val more = if (type == MoveType.IN && first && l.order != null) "another OR" else ""
                val place = if (s.located && l.loc != null && d.places(x, s).size > 1) "another location" else ""
                if (on && (more + place).isNotEmpty()) TextButton({ d.lines.add(d.lines.indexOf(l) + 1, DraftLine(x.id, false)) }) {
                    Text(when (type) { MoveType.IN -> "Same item for "; MoveType.OUT -> "Same item from "; MoveType.COUNT -> "Same item in " } + listOf(more, place).filter { it.isNotEmpty() }.joinToString(" or "))
                }
            }
        }
    }
}

@Composable
private fun Small(label: String, value: String, bad: Boolean = false) = Column(Modifier.widthIn(min = 64.dp)) {
    val c = if (bad) status.stop else MaterialTheme.colorScheme.onSurface
    Text(label, style = MaterialTheme.typography.bodySmall, color = if (bad) c else MaterialTheme.colorScheme.onSurfaceVariant)
    Text(value.ifBlank { "-" }, style = MaterialTheme.typography.titleMedium, color = c)
}

/** The OR number (never compulsory) and what JMS knows about it. */
@Composable
fun OrderField(l: DraftLine, uom: String, on: Boolean) {
    val app = StoreApp.instance
    val prefix = app.repo.factory.collectAsStateWithLifecycle().value?.or_prefix.orEmpty()
    LaunchedEffect(l.orNo) { if (l.order == null && Regex("\\d{4}$").containsMatchIn(l.orNo)) { delay(350); app.repo.look(l) } }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Field("OR number (optional)", l.orNo, { l.orNo = it.trim(); l.order = null; l.jobCard = ""; l.orError = null }, enabled = on, max = 40, prefix = if (l.orNo.contains('/')) "" else prefix, digits = true, error = l.orError != null)
        val o = l.order
        when {
            l.orError != null -> Text(l.orError.orEmpty(), color = status.stop, style = MaterialTheme.typography.bodySmall)
            l.looking && o == null -> Text("Looking in OR-JR Status", style = MaterialTheme.typography.bodySmall)
            o != null -> {
                Text(o.product_name, style = MaterialTheme.typography.titleSmall)
                Text("${o.client_name}, ${num(o.jr_qty)} pcs", style = MaterialTheme.typography.bodySmall)
                if (o.need != null) Text("Needs ${num(o.need)} $uom" + if (o.received > 0) ", ${num(o.received)} already received" else "", style = MaterialTheme.typography.bodySmall)
                if (o.closed) Text("This OR is closed.", color = status.stop, style = MaterialTheme.typography.titleSmall)
                if (o.used == false) Text("The item master does not list this item for this product. Check the number.", color = status.stop, style = MaterialTheme.typography.titleSmall)
                if (o.job_cards.size > 1) {
                    Text("Choose the job card", style = MaterialTheme.typography.titleSmall)
                    o.job_cards.forEach { j -> Choice(j, l.jobCard == j, { if (on) l.jobCard = j }, Modifier.fillMaxWidth()) }
                } else Text(o.job_cards.firstOrNull() ?: "No job card yet", style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DayButton(date: LocalDate, back: Int, on: Boolean, onPick: (LocalDate) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Quiet(if (date == today()) "Today" else day(date.toString()), { open = true }, icon = Icons.Default.CalendarMonth, enabled = on)
    if (!open) return
    val ms = { x: LocalDate -> x.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli() }
    val state = rememberDatePickerState(ms(date), selectableDates = object : SelectableDates {
        override fun isSelectableDate(utcTimeMillis: Long) = utcTimeMillis <= ms(today()) && utcTimeMillis >= ms(today().minusDays(back.toLong()))
    })
    DatePickerDialog({ open = false }, { TextButton({ state.selectedDateMillis?.let { onPick(LocalDate.ofEpochDay(it / 86_400_000)) }; open = false }) { Text("Choose") } }) { DatePicker(state) }
}
