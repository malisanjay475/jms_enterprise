package com.jmsocean.store.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Login
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.*
import com.jmsocean.store.ui.theme.status
import kotlinx.coroutines.launch

@Composable
fun HomeScreen(nav: Nav) {
    val app = StoreApp.instance
    val scope = rememberCoroutineScope()
    val me by app.repo.me.collectAsStateWithLifecycle()
    val factory by app.repo.factory.collectAsStateWithLifecycle()
    val s by app.repo.stock.collectAsStateWithLifecycle()
    var sum by remember { mutableStateOf<Summary?>(null) }
    val rights = me?.me?.rights ?: Rights()
    LaunchedEffect(factory, s.rows) { if (s.loaded) sum = runCatching { app.repo.summary() }.getOrNull() ?: sum }

    Column(Modifier.fillMaxSize()) {
        Band("Store Stock", "${factory?.name.orEmpty()}, ${me?.me?.username.orEmpty()}", onRefresh = { scope.launch { app.repo.refresh() } }, refreshing = s.loading, onProfile = nav::me)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            s.error?.let { e -> item { LoadError(e, { scope.launch { app.repo.refresh() } }, if (s.loaded) "the last" else null) } }
            item {
                Surface(onClick = { nav.scan() }, shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.primary, modifier = Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(20.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.QrCodeScanner, null, Modifier.size(44.dp))
                        Spacer(Modifier.width(16.dp))
                        Column {
                            Text("Scan label", style = MaterialTheme.typography.headlineSmall)
                            Text("Opens the item with its stock", style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }
            if (rights.inward || rights.outward || rights.adjust) item {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (rights.inward) BigButton(Icons.AutoMirrored.Filled.Login, label(MoveType.IN), status.ready, Modifier.weight(1f)) { nav.entry(MoveType.IN) }
                    if (rights.outward) BigButton(Icons.AutoMirrored.Filled.Logout, label(MoveType.OUT), status.outward, Modifier.weight(1f)) { nav.entry(MoveType.OUT) }
                    if (rights.adjust) BigButton(Icons.Default.Checklist, label(MoveType.COUNT), status.inward, Modifier.weight(1f)) { nav.entry(MoveType.COUNT) }
                }
            }
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    BigButton(Icons.Default.Inventory, "All stock", MaterialTheme.colorScheme.primary, Modifier.weight(1f)) { nav.allStock() }
                    if (rights.location) BigButton(Icons.Default.Place, "Locations", MaterialTheme.colorScheme.primary, Modifier.weight(1f)) { nav.locations() }
                    BigButton(Icons.Default.Settings, "Settings", MaterialTheme.colorScheme.onSurfaceVariant, Modifier.weight(1f)) { nav.me() }
                }
            }
            if (!s.loaded) { if (s.loading) item { Skeleton(3) }; return@LazyColumn }
            item {
                val n = s.rows.filter { it.active || it.stock != 0.0 }.groupingBy { it.state }.eachCount()
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    StockState.entries.filter { it != StockState.NEW }.forEach { st -> Figure(num((n[st] ?: 0).toDouble()), st.label, Modifier.weight(1f)) { nav.items(st) } }
                }
            }
            sum?.let { x ->
                val today = x.days.lastOrNull()
                item {
                    Panel {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row { Text("", Modifier.weight(1f)); listOf("Inward", "Outward").forEach { Text(it, Modifier.width(96.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) } }
                            Totals("Today", today?.qty_in, today?.qty_out)
                            Totals("Last 30 days", x.days.sumOf { it.qty_in }, x.days.sumOf { it.qty_out })
                        }
                    }
                }
            }
            val low = s.rows.filter { it.active && (it.state == StockState.LOW || (it.state == StockState.OUT && it.min_qty != null)) }.sortedBy { it.stock }
            if (low.isNotEmpty()) {
                item { SectionTitle("To order", Modifier.padding(top = 6.dp), "${low.size} below minimum") }
                items(low.take(8), key = { it.id }) { x -> ItemRow(x) { nav.item(x.id) } }
            }
            if (s.rows.isEmpty()) item { EmptyNote("No items yet", "Upload the item master on the Store Stock page of JMS.") }
        }
    }
}

/** A list that is being entered shows how many items it holds. */
@Composable
private fun label(t: MoveType): String {
    val n = StoreApp.instance.repo.drafts.getValue(t).lines.size
    val name = if (t == MoveType.COUNT) "Count" else t.label
    return if (n == 0) name else "$name ($n)"
}

@Composable
private fun Figure(value: String, label: String, modifier: Modifier, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface, modifier = modifier) {
        Column(Modifier.padding(14.dp)) {
            Text(value, style = MaterialTheme.typography.headlineSmall)
            Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        }
    }
}

@Composable
private fun Totals(label: String, qIn: Double?, qOut: Double?) = Row {
    Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    Text(num(qIn ?: 0.0), Modifier.width(96.dp), style = MaterialTheme.typography.titleMedium)
    Text(num(qOut ?: 0.0), Modifier.width(96.dp), style = MaterialTheme.typography.titleMedium)
}

@Composable
fun FactoryScreen(list: List<Factory>, onPick: (Factory) -> Unit) {
    Column(Modifier.fillMaxSize()) {
        Band("Which factory?", "Stock and entries are shown for one factory")
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) { list.forEach { f -> Choice(f.name, false, { onPick(f) }, Modifier.fillMaxWidth()) } }
    }
}
