package com.jmsocean.store.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Print
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.*
import com.jmsocean.store.print.PrintFrom
import com.jmsocean.store.print.PrintRow
import com.jmsocean.store.ui.theme.status
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class EntriesFilter { var q by mutableStateOf(""); var type by mutableStateOf<MoveType?>(null); var days by mutableIntStateOf(7) }

/** All entries of the factory. */
@Composable
fun EntriesScreen(nav: Nav, f: EntriesFilter) {
    val app = StoreApp.instance
    val scope = rememberCoroutineScope()
    val factory by app.repo.factory.collectAsStateWithLifecycle()
    val stock by app.repo.stock.collectAsStateWithLifecycle()
    var rows by remember { mutableStateOf<List<Move>?>(null) }
    var total by remember { mutableStateOf(Total()) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    var open by remember { mutableStateOf<Move?>(null) }
    val from = today().minusDays(f.days - 1L).toString()

    suspend fun load(more: Boolean) {
        busy = true
        try {
            val p = app.repo.moves(f.q.trim(), f.type, from, today().toString(), if (more) rows.orEmpty().size else 0)
            rows = if (more) (rows.orEmpty() + p.rows).distinctBy { it.id } else p.rows
            total = p.total; error = null
        } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; error = e.message } finally { busy = false }
    }
    LaunchedEffect(f.q, f.type, f.days, factory, again, stock.rows) { if (f.q.isNotBlank()) delay(350); load(false) }

    Column(Modifier.fillMaxSize()) {
        Band("Entries", "${factory?.name.orEmpty()}, ${num(total.count.toDouble())} entries", onRefresh = { again++ }, refreshing = busy, onProfile = nav::me) {
            SearchBox(f.q, { f.q = it }, "Item, slip, OR, vendor or label number", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp))
        }
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(1 to "Today", 7 to "7 days", 30 to "30 days", 366 to "1 year").forEach { (d, t) -> Choice(t, f.days == d, { f.days = d }) }
        }
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Choice("All entries", f.type == null, { f.type = null })
            MoveType.entries.forEach { t -> Choice(t.label, f.type == t, { f.type = t }) }
        }
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            error?.let { e -> item { LoadError(e, { again++ }, if (rows != null) "the last" else null) } }
            val list = rows
            if (list == null) { if (error == null) item { Skeleton() }; return@LazyColumn }
            if (list.isNotEmpty()) item { Text("In ${num(total.qty_in)}, out ${num(total.qty_out)}", style = MaterialTheme.typography.titleSmall) }
            items(list, key = { it.id }) { m -> MoveRow(m, showItem = true) { open = m } }
            if (list.isEmpty()) item { EmptyNote("No entries", "Nothing was entered in this time.") }
            if (list.size < total.count) item { Quiet("Show more", { scope.launch { load(true) } }, Modifier.fillMaxWidth(), enabled = !busy) }
        }
    }
    open?.let { m -> MoveSheet(nav, m) { open = null } }
}

/** One entry with everything written on it, and what can still be done. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MoveSheet(nav: Nav, m: Move, onClose: () -> Unit) {
    val app = StoreApp.instance
    val me by app.repo.me.collectAsStateWithLifecycle()
    val rights = me?.me?.rights ?: Rights()
    var cancel by remember { mutableStateOf(false) }
    var order by remember { mutableStateOf(false) }
    if (!cancel && !order) ModalBottomSheet(onClose, containerColor = MaterialTheme.colorScheme.surface, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).navigationBarsPadding().padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("${m.kind} ${m.slip_no}", style = MaterialTheme.typography.headlineSmall)
            Text("${m.item_code}  ${m.name}", style = MaterialTheme.typography.bodyMedium)
            if (m.cancelled) Text("Cancelled by ${m.voided_by}: ${m.void_reason}", color = status.stop, style = MaterialTheme.typography.titleSmall)
            Fact("Quantity", "${m.amount} ${m.uom}" + if (m.move_type == MoveType.COUNT && !m.transfer) ", stock corrected by ${if (m.qty > 0) "+" else ""}${num(m.qty)}" else "")
            Fact("Location", m.location)
            Fact("Date", day(m.move_date))
            Fact(if (m.transfer) "Move" else if (m.sort == Kind.IN) "Vendor" else if (m.sort == Kind.OUT) "Issued to" else "Entry", m.party)
            Fact("Challan", m.ref_no); Fact("PO no", m.order_no); Fact(if (m.move_type == MoveType.IN) "Brought by" else "Taken by", m.person); Fact("Remark", m.note)
            Fact("OR", m.or_jr_no); Fact("Job card", m.job_card_no); Fact("Product", m.product_name); Fact("Party", m.client_name)
            Fact("Label", m.label_no); Fact("Labels", if (m.labels > 0) "${m.labels} printed" else "")
            Fact("Entered", "${clock(m.created_at)}, ${m.created_by}")
            Spacer(Modifier.height(6.dp))
            val w = Modifier.fillMaxWidth()
            Quiet("Open the item", { onClose(); nav.item(m.item_id) }, w, Icons.Default.Inventory2)
            if (m.move_type == MoveType.IN && !m.cancelled && rights.label) Quiet("Print labels", {
                app.desk.open(listOf(PrintRow(m.item_id, m.item_code, m.name, listOf(PrintFrom(m.id, listOf(m.slip_no, day(m.move_date), num(m.qty), m.or_jr_no.ifBlank { "no OR" }).joinToString(", "))))))
                onClose(); nav.labels()
            }, w, Icons.Default.Print)
            if (m.move_type != MoveType.COUNT && !m.cancelled && (m.can_void || (m.or_jr_no.isBlank() && (rights.may(m.move_type) || rights.adjust)))) Quiet(if (m.or_jr_no.isBlank()) "Add the OR number" else "Correct the OR number", { order = true }, w, Icons.Default.Edit)
            if (m.can_void && !m.cancelled) Quiet("Cancel this entry", { cancel = true }, w, Icons.Default.Block)
        }
    }
    if (cancel) {
        var why by remember { mutableStateOf("") }
        SaveDialog("Cancel ${m.slip_no}?", "Cancel it", { cancel = false }, { why.trim().length >= 3 }, { app.repo.cancel(m.id, why.trim()); app.scope.launch { app.repo.refresh() }; onClose() }) { on ->
            Text("The entry stays in the record, marked as cancelled, and the stock is corrected.")
            Field("Why?", why, { why = it }, enabled = on, max = 200)
        }
    }
    if (order) {
        val l = remember { DraftLine(m.item_id, false) }
        SaveDialog("OR number of ${m.slip_no}", "Save", { order = false }, { l.order.let { it != null && (it.job_cards.size < 2 || l.jobCard.isNotBlank()) } }, {
            app.repo.setOrder(m.id, l.order!!.or_jr_no, l.jobCard); app.scope.launch { app.repo.refresh() }; onClose()
        }) { on ->
            OrderField(l, m.uom, on)
            if (m.labels > 0) Text("Labels already printed keep the old number. Print new ones after this.", style = MaterialTheme.typography.bodySmall)
        }
    }
}
