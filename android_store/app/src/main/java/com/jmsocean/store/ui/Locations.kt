package com.jmsocean.store.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.*
import com.jmsocean.store.ui.theme.status
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.UUID

/** Shows the chosen location and opens the list of them. [value] null: nothing chosen yet. */
@Composable
fun LocationField(label: String, value: String?, spots: List<Spot>, onPick: (String) -> Unit, on: Boolean = true, uom: String = "", modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val now = spots.firstOrNull { it.id == value }
    val cs = MaterialTheme.colorScheme
    Surface({ open = true }, modifier.fillMaxWidth(), on, MaterialTheme.shapes.medium, cs.surface, border = BorderStroke(1.dp, if (now == null) status.stop else cs.outline)) {
        Row(Modifier.heightIn(min = 56.dp).padding(start = 14.dp, end = 10.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.Place, null, tint = if (now == null) status.stop else cs.primary)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(label, style = MaterialTheme.typography.bodySmall, color = cs.onSurfaceVariant)
                Text(now?.name ?: if (spots.isEmpty()) "No stock in any location" else "Choose the location", style = MaterialTheme.typography.titleMedium, color = if (now == null) status.stop else cs.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Icon(Icons.Default.ArrowDropDown, null)
        }
    }
    if (open) PickDialog(label, spots, value, uom, { open = false }) { onPick(it); open = false }
}

@Composable
private fun PickDialog(title: String, spots: List<Spot>, value: String?, uom: String, onClose: () -> Unit, onPick: (String) -> Unit) {
    var q by remember { mutableStateOf("") }
    // fills the window, as SaveDialog does
    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Box(Modifier.fillMaxSize().systemBarsPadding().imePadding().padding(20.dp), contentAlignment = Alignment.Center) {
            Panel {
                Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(title, style = MaterialTheme.typography.titleLarge)
                    if (spots.size > 8) Field("Search", q, { q = it }, max = 30)
                    val list = spots.filter { it.name.contains(q.trim(), ignoreCase = true) }
                    LazyColumn(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(list, key = { it.id }) { s -> SpotRow(s, s.id == value, uom) { onPick(s.id) } }
                        if (list.isEmpty()) item { Text("No location found.", style = MaterialTheme.typography.bodyMedium) }
                    }
                    Quiet("Close", onClose, Modifier.fillMaxWidth())
                }
            }
        }
    }
}

@Composable
private fun SpotRow(s: Spot, selected: Boolean, uom: String, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Surface(
        Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onClick), MaterialTheme.shapes.medium, if (selected) cs.primary else cs.surface,
        if (selected) cs.onPrimary else cs.onSurface, border = if (selected) null else BorderStroke(1.dp, cs.outline)
    ) {
        Row(Modifier.heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(s.name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (s.qty != 0.0) Text("${num(s.qty)} $uom".trim(), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** Takes stock of one item to another location of the same factory; the total stays the same. */
@Composable
fun MoveStockDialog(x: Item, s: StockList, onClose: () -> Unit) {
    val app = StoreApp.instance
    val id = remember { UUID.randomUUID().toString() } // pressing again after no answer moves it once
    val spots = remember { x.lies.filter { it.q > 0 }.map { Spot(it.loc, it.name, it.q) } }
    var from by remember { mutableStateOf(spots.singleOrNull()?.id) }
    var to by remember { mutableStateOf<String?>(null) }
    var qty by remember { mutableStateOf(spots.singleOrNull()?.let { num(it.qty).replace(",", "") }.orEmpty()) }
    var note by remember { mutableStateOf("") }
    val has = spots.firstOrNull { it.id == from }?.qty ?: 0.0
    val q = readQty(qty)
    SaveDialog("Move ${x.item_code}", "Move", onClose, { from != null && to != null && from != to && q != null && q > 0 && q <= has }, { app.repo.transfer(id, x.id, from!!, to!!, qty, note); app.scope.launch { app.repo.refresh() } }) { on ->
        LocationField("From", from, spots, { from = it; qty = num(spots.first { s -> s.id == it }.qty).replace(",", ""); if (to == it) to = null }, on, x.uom)
        LocationField("To", to, s.active.filter { it.id != from }.map { Spot(it.id, it.name, x.at(it.id)) }, { to = it }, on, x.uom)
        Field("Quantity (${x.uom})", qty, { qty = it }, enabled = on, number = true, max = 11, error = q != null && q > has)
        if (q != null && q > has) Text("Only ${num(has)} ${x.uom} there.", color = status.stop, style = MaterialTheme.typography.titleSmall)
        Field("Remark", note, { note = it }, enabled = on, max = 300)
    }
}

class AllFilter { var q by mutableStateOf(""); var loc by mutableStateOf(""); var inStock by mutableStateOf(false) }
/** How often an open stock list asks if something changed. */
const val FOLLOW_MS = 15_000L

/** Every item of every factory of the person: total, and what lies where. */
@Composable
fun AllStockScreen(nav: Nav, f: AllFilter) {
    val app = StoreApp.instance
    val scope = rememberCoroutineScope()
    val s by app.repo.all.collectAsStateWithLifecycle()
    val me by app.repo.me.collectAsStateWithLifecycle()
    val factories = me?.factories.orEmpty()
    val many = factories.size > 1
    WhileInFront { app.repo.refreshAll(); while (true) { delay(FOLLOW_MS); app.repo.refreshAll(quiet = true) } }

    val here = { t: Split -> f.loc.isEmpty() || (t.l ?: "none:${t.f}") == f.loc }
    // with a location chosen only the stock in it counts; what is in stock comes first
    val rows = remember(s.rows, f.q, f.loc, f.inStock) {
        s.search(f.q).map { x -> x to round3(x.split.filter(here).sumOf { it.q }) }
            .filter { (x, q) -> if (f.loc.isNotEmpty()) x.split.any(here) else if (f.inStock) q != 0.0 else x.active || q != 0.0 || f.q.isNotBlank() }
            .let { l -> if (f.q.isBlank()) l.sortedBy { it.second == 0.0 } else l }
    }
    val spots = remember(s.locations, factories) {
        val name = { id: Int, t: String -> if (many) "${factories.firstOrNull { it.id == id }?.name.orEmpty()}, $t" else t }
        listOf(Spot("", "All locations", 0.0)) + factories.filter { c -> s.locations.any { it.factory_id == c.id } }
            .flatMap { c -> s.locations.filter { it.factory_id == c.id }.map { Spot(it.id, name(c.id, it.name), 0.0) } + Spot("none:${c.id}", name(c.id, NO_LOCATION), 0.0) }
    }
    Column(Modifier.fillMaxSize()) {
        Band("All stock", "${num(rows.size.toDouble())} items, updates by itself", onBack = nav::back, onRefresh = { scope.launch { app.repo.refreshAll() } }, refreshing = s.loading) {
            SearchBox(f.q, { f.q = it }, "Code, name, size, location or product", Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp))
        }
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            s.error?.let { e -> item { LoadError(e, { scope.launch { app.repo.refreshAll() } }, if (s.loaded) "the last" else null) } }
            if (!s.loaded) { if (s.loading) item { Skeleton() }; return@LazyColumn }
            item {
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("Total stock", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(num(round3(rows.sumOf { it.second })), style = MaterialTheme.typography.displaySmall)
                        Text("${num(rows.count { it.second > 0 }.toDouble())} items in stock, ${num(Math.round(rows.sumOf { (x, q) -> q * (x.weight_kg ?: 0.0) }).toDouble())} kg", style = MaterialTheme.typography.bodyMedium)
                        if (many) factories.forEach { c -> Row {
                            Text(c.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                            Text(num(round3(rows.sumOf { (x, _) -> x.split.filter { it.f == c.id && here(it) }.sumOf { it.q } })), style = MaterialTheme.typography.titleMedium)
                        } }
                    }
                }
            }
            if (spots.size > 1) item { LocationField("Location", f.loc, spots, { f.loc = it }) }
            if (f.loc.isEmpty()) item {
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) { Choice("All items", !f.inStock, { f.inStock = false }); Choice("In stock", f.inStock, { f.inStock = true }) }
            }
            items(rows, key = { it.first.id }) { (x, q) ->
                Surface({ nav.item(x.id) }, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row {
                            Column(Modifier.weight(1f)) {
                                Text(x.item_code, style = MaterialTheme.typography.titleMedium)
                                Text(x.name, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                            Spacer(Modifier.width(12.dp))
                            Column(horizontalAlignment = Alignment.End) { Text(num(q), style = MaterialTheme.typography.titleLarge); Text(x.uom, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                        factories.forEach { c ->
                            val at = x.split.filter { it.f == c.id && here(it) }
                            val lies = x.lies.filter { it.f == c.id && here(it) }.joinToString(", ") { "${it.name} ${num(it.q)}" }
                            val text = if (many) c.name + " " + num(round3(at.sumOf { it.q })) + (if (lies.isEmpty()) "" else ": $lies") else lies
                            if (at.isNotEmpty() && text.isNotEmpty()) Text(text, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
            if (rows.isEmpty()) item { EmptyNote("Nothing found", "Try a part of the code or name, or another location.") }
        }
    }
}

/** Settings > Locations: the racks, shelves and floor places of the factory. */
@Composable
fun LocationsScreen(nav: Nav, onOpen: (String) -> Unit) {
    val app = StoreApp.instance
    val scope = rememberCoroutineScope()
    val s by app.repo.stock.collectAsStateWithLifecycle()
    val factory by app.repo.factory.collectAsStateWithLifecycle()
    var name by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var edit by remember { mutableStateOf<Location?>(null) }
    fun add() = scope.launch {
        busy = true; error = null
        try { app.repo.saveLocation(name); name = ""; app.repo.refresh() } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; error = e.message } finally { busy = false }
    }
    val held = remember(s.rows) { s.rows.flatMap { it.split }.groupBy { it.loc }.mapValues { (_, l) -> l.size to round3(l.sumOf { it.q }) } }
    Column(Modifier.fillMaxSize().imePadding()) {
        Band("Locations", factory?.name.orEmpty(), onBack = nav::back, onRefresh = { scope.launch { app.repo.refresh() } }, refreshing = s.loading)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            s.error?.let { e -> item { LoadError(e, { scope.launch { app.repo.refresh() } }, if (s.loaded) "the last" else null) } }
            item {
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Racks, shelves or floor places. Once there is one, every inward, outward and count asks for the location.", style = MaterialTheme.typography.bodyMedium)
                        Field("New location", name, { name = it; error = null }, enabled = !busy, max = 300, error = error != null)
                        Text(error ?: "Several at once: Rack A-1, Rack A-2", color = if (error == null) MaterialTheme.colorScheme.onSurfaceVariant else status.stop, style = MaterialTheme.typography.bodySmall)
                        MainButton("Add location", { add() }, enabled = name.isNotBlank(), busy = busy)
                    }
                }
            }
            if (!s.loaded) { if (s.loading) item { Skeleton(2) }; return@LazyColumn }
            val none = held[""]
            if (s.locations.isNotEmpty() && none != null) item { PlaceRow(NO_LOCATION, none, "Open an item and press Move stock", true, { onOpen("none:${factory?.id}") }, null) }
            items(s.locations, key = { it.id }) { l -> PlaceRow(l.name, held[l.id], if (l.active) "" else "Switched off", l.active, { onOpen(l.id) }) { edit = l } }
            if (s.locations.isEmpty()) item { EmptyNote("No location yet", "Add the first one above.") }
        }
    }
    edit?.let { l -> EditLocation(l) { edit = null } }
}

@Composable
private fun PlaceRow(name: String, held: Pair<Int, Double>?, note: String, active: Boolean, onOpen: () -> Unit, onEdit: (() -> Unit)?) {
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    Surface(onOpen, Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
        Row(Modifier.heightIn(min = 64.dp).padding(start = 14.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(name, style = MaterialTheme.typography.titleMedium, color = if (active) MaterialTheme.colorScheme.onSurface else soft)
                Text(listOf(if (held == null) "Empty" else "${num(held.second)} pieces, ${held.first} item${if (held.first == 1) "" else "s"}", note).filter { it.isNotEmpty() }.joinToString(". "), style = MaterialTheme.typography.bodySmall, color = soft)
            }
            if (onEdit != null) IconButton(onEdit) { Icon(Icons.Default.Edit, "Change $name") }
        }
    }
}

@Composable
private fun EditLocation(l: Location, onClose: () -> Unit) {
    val app = StoreApp.instance
    var name by remember { mutableStateOf(l.name) }
    var active by remember { mutableStateOf(l.active) }
    SaveDialog("Change ${l.name}", "Save", onClose, { name.isNotBlank() && (name.trim() != l.name || active != l.active) }, { app.repo.saveLocation(name, l.id, active); app.scope.launch { app.repo.refresh() } }) { on ->
        Field("Name", name, { name = it }, enabled = on, max = 30)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Choice("In use", active, { if (on) active = true }); Choice("Switched off", !active, { if (on) active = false }) }
        Text("All old entries show the new name. A location can be switched off only when it is empty.", style = MaterialTheme.typography.bodySmall)
    }
}
