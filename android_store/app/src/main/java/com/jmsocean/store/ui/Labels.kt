package com.jmsocean.store.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Print
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.Label
import com.jmsocean.store.data.SaveFeedback
import com.jmsocean.store.data.today
import com.jmsocean.store.print.*
import kotlinx.coroutines.launch
import java.time.OffsetDateTime

/** Choose how many labels, see one, print. */
@Composable
fun LabelsScreen(nav: Nav) {
    val app = StoreApp.instance
    val desk = app.desk
    val ctx = LocalContext.current
    LaunchedEffect(Unit) { desk.findShared() }
    LaunchedEffect(desk.rows.map { it.from.move to (it.count > 0) }, desk.vendor) { if (!desk.vendor.isNullOrEmpty()) kotlinx.coroutines.delay(300); desk.loadPreview() }
    LaunchedEffect(desk.finished) { if (desk.finished) SaveFeedback.success(ctx) }
    LaunchedEffect(desk.error) { if (desk.error != null && desk.made.isNotEmpty()) SaveFeedback.error(ctx) }

    Column(Modifier.fillMaxSize()) {
        Band("Print labels", if (desk.shared != null) "Factory printer ${desk.host}" else if (desk.ready) "Printer ${desk.host}" else if (desk.asked) "No printer set up yet" else "Looking for the printer", onBack = nav::back)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (desk.finished) item { NoticePanel(Notice(true, "${desk.made.size} label${if (desk.made.size > 1) "s" else ""} sent to the printer.")) }
            desk.error?.let { e -> item { NoticePanel(Notice(false, if (desk.sent in 1 until desk.made.size) "$e ${desk.sent} of ${desk.made.size} labels were sent." else e)) } }
            desk.shared?.state?.let { s -> if (!s.ok && !desk.working && !desk.finished && desk.error == null) item { NoticePanel(Notice(s.busy, s.text)) } }
            if (desk.working) item {
                Panel { Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (desk.made.isEmpty()) desk.text else "${desk.text}, ${desk.sent} of ${desk.made.size}", style = MaterialTheme.typography.titleMedium)
                    LinearProgressIndicator({ if (desk.made.isEmpty()) 0f else desk.sent.toFloat() / desk.made.size }, Modifier.fillMaxWidth())
                } }
            }
            (desk.made.firstOrNull() ?: desk.preview)?.let { l -> item { LabelPicture(l) } }
            if (desk.made.isEmpty()) item {
                val stock by app.repo.stock.collectAsState()
                Panel { Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    PartyPick("Vendor on the label", desk.vendor ?: if (desk.rows.size == 1) desk.preview?.vendor.orEmpty() else "As on each entry", stock.vendors, !desk.working) { desk.vendor = it }
                } }
            }
            if (desk.made.isEmpty()) items(desk.rows) { r ->
                Panel {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(r.code, style = MaterialTheme.typography.titleMedium)
                                Text(r.name, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                            FilledTonalIconButton({ if (r.count > 0) r.count-- }, enabled = !desk.working) { Icon(Icons.Default.Remove, "One label less for ${r.code}") }
                            OutlinedTextField(if (r.count == 0) "" else "${r.count}", { v -> if (v.length <= 3 && v.all(Char::isDigit)) r.count = (v.toIntOrNull() ?: 0).coerceAtMost(PrintDesk.MAX) }, Modifier.width(72.dp), enabled = !desk.working, singleLine = true,
                                textStyle = MaterialTheme.typography.titleMedium.copy(textAlign = androidx.compose.ui.text.style.TextAlign.Center), keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number))
                            FilledTonalIconButton({ if (r.count < PrintDesk.MAX) r.count++ }, enabled = !desk.working) { Icon(Icons.Default.Add, "One label more for ${r.code}") }
                        }
                        if (r.choices.size == 1) Text(r.from.text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        else FromChoice(r, !desk.working)
                    }
                }
            }
            if (desk.made.isNotEmpty() && !desk.working) {
                item { SectionTitle("Labels", trailing = "Print again only what did not come out") }
                items(desk.made, key = { it.label_no }) { l ->
                    Panel { Row(Modifier.padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(l.label_no, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        Text(l.item_code, style = MaterialTheme.typography.bodySmall)
                        TextButton({ desk.again(l) }) { Text("Again") }
                    } }
                }
            }
        }
        ActionBar(Modifier.navigationBarsPadding()) {
            val rest = desk.made.size - desk.sent
            when {
                desk.working -> Quiet(if (desk.stopping) "Stopping" else "Stop", desk::stop, Modifier.fillMaxWidth())
                desk.finished -> MainButton("Done", nav::back)
                !desk.ready -> MainButton("Set up the printer", nav::printer, enabled = desk.asked)
                desk.made.isNotEmpty() -> MainButton("Print the other $rest", desk::print, enabled = rest > 0)
                else -> MainButton(if (desk.total > PrintDesk.MAX) "At most ${PrintDesk.MAX} at one time" else "Print ${desk.total} label${if (desk.total == 1) "" else "s"}", desk::print, enabled = desk.total in 1..PrintDesk.MAX)
            }
            if (!desk.working && !desk.finished) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                if (desk.ready && desk.shared == null) TextButton(nav::printer) { Text("Printer settings") }
                TextButton({ desk.printWithAndroid(ctx) }, enabled = desk.total in 1..PrintDesk.MAX) { Text("Other printer (Android)") }
            }
        }
    }
}

/** Choose a party: "Select" leaves it blank (a transfer), a party of the item master, or another name. */
@Composable
fun PartyPick(label: String, value: String, names: List<String>, on: Boolean, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    var other by remember { mutableStateOf(false) }
    Text(label, style = MaterialTheme.typography.titleSmall)
    Box {
        Quiet(if (other) "Other, type the name" else value.ifBlank { "Select" }, { open = true }, Modifier.fillMaxWidth(), enabled = on)
        DropdownMenu(open, { open = false }, Modifier.heightIn(max = 420.dp)) {
            fun pick(v: String, typed: Boolean = false) { other = typed; open = false; onPick(v) }
            DropdownMenuItem({ Text("Select (blank, for transfer)") }, { pick("") })
            names.forEach { n -> DropdownMenuItem({ Text(n) }, { pick(n) }) }
            DropdownMenuItem({ Text("Other, type the name") }, { pick("", true) })
        }
    }
    if (other) Field("Name of the party", value, onPick, enabled = on, max = 120)
}

@Composable
private fun FromChoice(r: PrintRow, on: Boolean) {
    var open by remember { mutableStateOf(false) }
    Box {
        Quiet(r.from.text, { open = true }, Modifier.fillMaxWidth(), enabled = on)
        DropdownMenu(open, { open = false }) { r.choices.forEach { c -> DropdownMenuItem({ Text(c.text) }, { r.from = c; open = false }) } }
    }
}

@Composable
fun LabelPicture(l: Label) {
    val img = remember(l) { LabelArt.bitmap(l, 6).asImageBitmap() }
    Image(img, "Label of ${l.item_code}", Modifier.fillMaxWidth().aspectRatio(1.5f).border(1.dp, Color(0xFF7D929C)))
}

/** Where the labels are printed. Kept on this phone. */
@Composable
fun PrinterScreen(nav: Nav) {
    val app = StoreApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var p by remember { mutableStateOf(app.session.printer) }
    var host by remember { mutableStateOf(p.host) }
    var found by remember { mutableStateOf<List<FoundPrinter>?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf<Notice?>(null) }
    LaunchedEffect(Unit) { app.desk.findShared() }
    fun set(n: PrinterSettings) { p = n; app.session.printer = n }
    fun work(what: String, block: suspend () -> Notice?) {
        if (busy != null) return
        busy = what; note = null
        scope.launch { try { note = block() } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; note = Notice(false, e.message ?: "It did not work.") } finally { busy = null } }
    }
    fun check(h: String) {
        val clean = LabelPrinter.cleanHost(h)
        if (clean == null) { note = Notice(false, "Type the address like 192.168.1.50. It must be in the factory network."); return }
        host = clean
        // kept only when it is a label printer
        work("Asking the printer") { val n = p.copy(host = clean); LabelPrinter.state(ctx, n).let { set(n); Notice(!it.trouble, "$clean: ${it.text}") } }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        Band("Label printer", if (p.ready) p.host else "TSC printer on the same Wi-Fi", onBack = nav::back)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            app.desk.shared?.let { item { NoticePanel(Notice(true, "Labels print on the factory printer ${app.desk.host}. Nothing has to be set on this phone. The settings below are only used without a factory printer.")) } }
            note?.let { item { NoticePanel(it) } }
            busy?.let { item { Panel { Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { Text(it); LinearProgressIndicator(Modifier.fillMaxWidth()) } } } }
            item {
                Panel { Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle("Printer")
                    Quiet("Find the printer", { work("Looking in this Wi-Fi") { val f = LabelPrinter.find(ctx); found = f; if (f.isEmpty()) Notice(false, "No label printer found. Is it on, and on the same Wi-Fi as this phone?") else null } }, Modifier.fillMaxWidth(), Icons.Default.Search, busy == null)
                    found?.forEach { f -> Choice(listOf(f.host, f.model).filter { it.isNotBlank() }.joinToString("  "), p.host == f.host, { check(f.host) }, Modifier.fillMaxWidth()) }
                    Field("Or type its IP address", host, { host = it.trim() }, max = 15, digits = true)
                    Quiet("Connect", { check(host) }, Modifier.fillMaxWidth(), enabled = busy == null && host.isNotBlank())
                } }
            }
            item {
                Panel { Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle("Print quality of the printer")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { listOf(203, 300, 600).forEach { d -> Choice("$d dpi", p.dpi == d, { set(p.copy(dpi = d)) }) } }
                    Text("The printed label is too small or cut off? Choose another dpi.", style = MaterialTheme.typography.bodySmall)
                    SectionTitle("Label roll")
                    Choice("100 mm wide, 150 mm long", p.turned, { set(p.copy(turned = true)) }, Modifier.fillMaxWidth())
                    Choice("150 mm wide, 100 mm long", !p.turned, { set(p.copy(turned = false)) }, Modifier.fillMaxWidth())
                    Row(verticalAlignment = Alignment.CenterVertically) { Text("Print the other way up", Modifier.weight(1f)); Switch(p.flip, { set(p.copy(flip = it)) }) }
                } }
            }
            item {
                Panel { Column(Modifier.padding(16.dp)) {
                    SectionTitle("Fine setting")
                    Step("Space between labels", p.gap, "mm", 0.5, 0.0..20.0) { set(p.copy(gap = it)) }
                    Step("Darkness", p.density.toDouble(), "", 1.0, 0.0..15.0) { set(p.copy(density = it.toInt())) }
                    Step("Speed", p.speed.toDouble(), "", 1.0, 2.0..6.0) { set(p.copy(speed = it.toInt())) }
                    Step("Move across the roll", p.right, "mm", 0.5, -10.0..10.0) { set(p.copy(right = it)) }
                    Step("Move along the roll", p.down, "mm", 0.5, -10.0..10.0) { set(p.copy(down = it)) }
                    Quiet("Measure the labels in the printer", { work("Measuring") { LabelPrinter.measure(ctx, p); Notice(true, "The printer moves a few labels and measures the space between them.") } }, Modifier.fillMaxWidth(), enabled = p.ready && busy == null)
                } }
            }
        }
        ActionBar(Modifier.navigationBarsPadding()) {
            MainButton("Print a test label", { work("Printing") { LabelPrinter.print(ctx, p, listOf(testLabel())) { _, _ -> }; Notice(true, "The test label was sent.") } }, enabled = p.ready && busy == null)
        }
    }
}

private fun testLabel() = Label("TEST", "Test label of the JMS Store app", "Check that all four lines around the label are printed and the QR code opens in the app.", "JR/TEST/0000/0000", "JC/TEST/0000/0000", today().toString(), "Product name", "Party type", "Vendor", today().toString(), "TEST", OffsetDateTime.now().toString())

@Composable
private fun Step(label: String, v: Double, unit: String, by: Double, range: ClosedFloatingPointRange<Double>, onChange: (Double) -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    IconButton({ onChange((v - by).coerceIn(range)) }) { Icon(Icons.Default.Remove, "$label less") }
    Text("${com.jmsocean.store.data.num(v)} $unit".trim(), Modifier.widthIn(min = 56.dp), style = MaterialTheme.typography.titleSmall, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    IconButton({ onChange((v + by).coerceIn(range)) }) { Icon(Icons.Default.Add, "$label more") }
}
