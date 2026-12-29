package com.jmsocean.store.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Login
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.*
import com.jmsocean.store.print.PrintFrom
import com.jmsocean.store.print.PrintRow
import com.jmsocean.store.ui.theme.status
import kotlinx.coroutines.launch

/** What the person looked for; stays when an item is opened and closed. */
class ItemsFilter { var q by mutableStateOf(""); var state by mutableStateOf<StockState?>(null) }

/** The stock list. With [onPick] it is the search for a list being entered. */
@Composable
fun ItemsScreen(nav: Nav, f: ItemsFilter, title: String = "Items", onPick: ((Item) -> Unit)? = null) {
    val app = StoreApp.instance
    val scope = rememberCoroutineScope()
    val s by app.repo.stock.collectAsStateWithLifecycle()
    val factory by app.repo.factory.collectAsStateWithLifecycle()
    val rows = remember(s.rows, f.q, f.state) { s.search(f.q).filter { x -> (f.state == null || x.state == f.state) && (x.active || x.stock != 0.0 || f.q.isNotBlank()) } }
    Column(Modifier.fillMaxSize()) {
        Band(title, "${factory?.name.orEmpty()}, ${num(rows.size.toDouble())} items", onBack = if (onPick != null) nav::back else null, onRefresh = { scope.launch { app.repo.refresh() } }, refreshing = s.loading, onProfile = if (onPick == null) nav::me else null) {
            SearchBox(f.q, { f.q = it }, "Code, name, size, location or product", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp))
        }
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Choice("All", f.state == null, { f.state = null })
            StockState.entries.forEach { st -> Choice(st.label, f.state == st, { f.state = st }) }
        }
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            s.error?.let { e -> item { LoadError(e, { scope.launch { app.repo.refresh() } }, if (s.loaded) "the last" else null) } }
            if (!s.loaded && s.loading) item { Skeleton() }
            items(rows, key = { it.id }) { x -> ItemRow(x) { if (onPick != null) onPick(x) else nav.item(x.id) } }
            if (s.loaded && rows.isEmpty()) item { EmptyNote("Nothing found", "Try a part of the code or name.") }
        }
    }
}

/** One item with everything about it; a scan opens this screen. */
@Composable
fun ItemScreen(nav: Nav, id: Int, labelNo: String) {
    val app = StoreApp.instance
    val scope = rememberCoroutineScope()
    val s by app.repo.stock.collectAsStateWithLifecycle()
    val me by app.repo.me.collectAsStateWithLifecycle()
    val rights = me?.me?.rights ?: Rights()
    val all by app.repo.all.collectAsStateWithLifecycle()
    val listed = s.byId[id]
    // All stock also shows items that are switched off and lie only in another factory: the list of this factory leaves them out
    val x = listed ?: if (s.loaded) all.byId[id]?.nothingHere() else null
    var page by remember(id) { mutableStateOf<ItemPage?>(null) }
    var label by remember(labelNo) { mutableStateOf<LabelInfo?>(null) }
    var labelError by remember(labelNo) { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var open by remember { mutableStateOf<Move?>(null) }
    var place by remember { mutableStateOf(false) }
    var move by remember { mutableStateOf(false) }

    suspend fun load() {
        loading = true
        try { page = app.repo.item(id); error = null } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; error = e.message } finally { loading = false }
    }
    LaunchedEffect(id, s.rows) { load() } // again after every entry
    LaunchedEffect(labelNo) {
        if (labelNo.isNotBlank()) try { label = app.repo.label(labelNo) } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; labelError = e.message }
    }
    if (x == null) {
        Column(Modifier.fillMaxSize()) { Band("Item", "", onBack = nav::back); if (s.loaded) EmptyNote("Item not found", "It is not in the item master of this server.") else Skeleton(2) }
        return
    }
    val here = page?.places?.firstOrNull { it.factory_id == app.repo.factory.value?.id }
    fun start(t: Kind) {
        app.put(t, x, labelNo.isNotBlank(), labelNo)
        nav.entry(t)
    }
    fun print() {
        val inwards = page?.moves.orEmpty().filter { it.move_type == MoveType.IN && !it.cancelled }.take(20).map { PrintFrom(it.id, listOf(it.slip_no, day(it.move_date), num(it.qty), it.or_jr_no.ifBlank { "no OR" }).joinToString(", ")) }
        app.desk.open(listOf(PrintRow(x.id, x.item_code, x.name, inwards + PrintFrom(null, "Stock without an inward entry"))))
        nav.labels()
    }

    Column(Modifier.fillMaxSize()) {
        Band(x.item_code, listOf(x.type, app.repo.factory.collectAsState().value?.name.orEmpty()).filter { it.isNotBlank() }.joinToString(", "), onBack = nav::back, onRefresh = { scope.launch { app.repo.refresh() } }, refreshing = loading || s.loading)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(x.name, style = MaterialTheme.typography.titleMedium)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(num(here?.stock ?: x.stock), style = MaterialTheme.typography.displaySmall)
                            Text(" ${x.uom}", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            StateTag(x.state)
                        }
                        if (listed == null) Text("Switched off, no stock in this factory.", style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            if (listed != null) item {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    EntryButtons(rights, { it.label }) { start(it) }
                    if (rights.label) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (rights.adjust) BigButton(Icons.Default.Checklist, "Count", status.inward, Modifier.weight(1f)) { start(Kind.COUNT) }
                        BigButton(Icons.Default.Print, "Label", MaterialTheme.colorScheme.onSurface, Modifier.weight(1f)) { print() }
                    }
                }
            }
            if (listed != null || page?.places?.any { it.factory_id != here?.factory_id && it.stock != 0.0 } == true) item {
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        x.lies.forEach { Row(Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                            Text(it.name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                            Text("${num(it.q)} ${x.uom}", style = MaterialTheme.typography.titleMedium)
                        } }
                        if (listed != null) {
                            Fact(if (s.located) "Usual place" else "Location", x.bin.orEmpty().ifBlank { "Not set" })
                            Fact("Minimum", if (x.min_qty == null) "Not set" else num(x.min_qty))
                            Fact("30 days", "${num(x.used30)} issued")
                        }
                        page?.places?.filter { it.factory_id != here?.factory_id && it.stock != 0.0 }?.forEach { p ->
                            Fact(p.name, "${num(p.stock)} ${x.uom}" + p.split.filter { it.l != null }.joinToString("") { "\n${it.name} ${num(it.q)}" })
                        }
                        if (rights.move && s.located && x.lies.any { it.q > 0 }) Quiet("Move stock", { move = true }, icon = Icons.Default.SwapHoriz)
                    }
                }
            }
            if (labelNo.isNotBlank()) item {
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        SectionTitle("Label $labelNo")
                        val l = label
                        when {
                            l == null -> Text(labelError ?: "Reading the label", style = MaterialTheme.typography.bodyMedium)
                            else -> {
                                if (l.item_id != id) Text("This label was printed for another item. Check it.", color = status.stop, style = MaterialTheme.typography.titleSmall)
                                if (l.cancelled) Text("The inward of this label was cancelled.", color = status.stop, style = MaterialTheme.typography.titleSmall)
                                Fact("OR", l.or_jr_no.ifBlank { "No OR number" }); Fact("Job card", l.job_card_no)
                                Fact("Put in", l.location)
                                val m = page?.moves?.firstOrNull { it.slip_no == l.slip_no && it.move_type == MoveType.IN }
                                Fact("Product", m?.product_name.orEmpty()); Fact("Party", m?.client_name.orEmpty())
                                Fact("Inward", listOf(l.slip_no, day(m?.move_date), m?.party.orEmpty()).filter { it.isNotBlank() }.joinToString(", "))
                                Fact("Printed", "${clock(l.printed_at)}, ${l.printed_by}")
                            }
                        }
                    }
                }
            }
            error?.let { e -> item { LoadError(e, { scope.launch { load() } }, if (page != null) "the last" else null) } }
            item {
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        SectionTitle("Details")
                        page?.item?.let { i -> Fact("Spec", i.spec); Fact("Category", i.category) }
                        Fact("Size", x.size); Fact("Weight", if (x.weight_kg == null) "" else "${num(x.weight_kg)} kg")
                        page?.item?.let { i -> Fact("BF / BS", listOf(i.bf, i.bs).filter { it.isNotBlank() }.joinToString(" / ")) }
                        Fact("Vendor", listOf(x.vendor1, x.vendor2).filter { it.isNotBlank() }.joinToString(", "))
                        Fact("Used for", x.used_for.joinToString("\n"))
                        if (rights.label && listed != null) Quiet("Change location and minimum", { place = true }, icon = Icons.Default.Edit)
                    }
                }
            }
            val moves = page?.moves.orEmpty()
            item { SectionTitle("Record", Modifier.padding(top = 6.dp), if (page == null) null else "${moves.size} entries") }
            if (page == null && loading) item { Skeleton(2) }
            items(moves, key = { it.id }) { m -> MoveRow(m, showItem = false) { open = m.copy(item_code = x.item_code, name = x.name, uom = x.uom, item_id = x.id) } }
            if (page != null && moves.isEmpty()) item { EmptyNote("No entry yet", "The first inward or count will show here.") }
        }
    }
    open?.let { m -> MoveSheet(nav, m, { open = null }) }
    if (place) PlaceDialog(x, s) { place = false }
    if (move) MoveStockDialog(x, s) { move = false }
}

@Composable
private fun PlaceDialog(x: Item, s: StockList, onClose: () -> Unit) {
    var bin by remember { mutableStateOf(x.bin.orEmpty()) }
    var loc by remember { mutableStateOf(x.place_id.orEmpty()) }
    var min by remember { mutableStateOf(x.min_qty?.let { num(it).replace(",", "") }.orEmpty()) }
    SaveDialog("${x.item_code} in ${StoreApp.instance.repo.factory.collectAsState().value?.name}", "Save", onClose, { min.isBlank() || readQty(min) != null }, { StoreApp.instance.repo.run { setPlace(x.id, if (s.located) loc else null, bin, min); refresh() } }) { on ->
        if (s.located) LocationField("Usual location", loc, listOf(Spot("", "Not set", 0.0)) + s.active.map { Spot(it.id, it.name, x.at(it.id)) }, { loc = it }, on, x.uom)
        else Field("Location", bin, { bin = it }, enabled = on, max = 30, caps = true)
        Field("Minimum stock (${x.uom})", min, { min = it }, enabled = on, number = true, max = 11)
        Text("JMS shows the item as low at this stock. Leave it empty for no minimum.", style = MaterialTheme.typography.bodySmall)
    }
}

/** A small form: stays open with the reason when the server refuses. */
@Composable
fun SaveDialog(title: String, button: String, onClose: () -> Unit, ready: () -> Boolean, save: suspend () -> Unit, body: @Composable ColumnScope.(Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    // fills the window: a dialog that wraps text fields measures itself again and again
    Dialog({ if (!busy) onClose() }, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(Modifier.fillMaxSize().systemBarsPadding().imePadding().padding(20.dp), contentAlignment = Alignment.Center) {
            Panel {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(title, style = MaterialTheme.typography.titleLarge)
                    body(!busy)
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.titleSmall) }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Quiet("Close", onClose, Modifier.weight(1f), enabled = !busy)
                        Button({
                            scope.launch { busy = true; error = null; try { save(); onClose() } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; error = e.message } finally { busy = false } }
                        }, Modifier.weight(1f).heightIn(min = 48.dp), enabled = ready() && !busy, shape = MaterialTheme.shapes.medium) { Text(button) }
                    }
                }
            }
        }
    }
}
