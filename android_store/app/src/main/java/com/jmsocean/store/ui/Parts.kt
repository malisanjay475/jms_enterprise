package com.jmsocean.store.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Login
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.jmsocean.store.data.*
import com.jmsocean.store.ui.theme.status

/** Screens the app can open. */
interface Nav {
    fun back()
    fun item(id: Int, label: String = "")
    fun entry(kind: Kind)
    fun items(state: StockState?)
    /** All items of all factories. */
    fun allStock()
    fun locations()
    fun me()
}

@Composable
fun StateTag(s: StockState) = when (s) {
    StockState.OK -> Tag(s.label, status.readySoft, status.onReadySoft)
    StockState.LOW -> Tag(s.label, status.waitingSoft, status.onWaitingSoft)
    StockState.OUT -> Tag(s.label, status.stopSoft, status.onStopSoft)
    StockState.NEW -> NeutralTag(s.label)
}

@Composable
fun TypeTag(m: Move) = when {
    m.cancelled -> Tag("Cancelled", status.stopSoft, status.onStopSoft)
    m.transfer -> NeutralTag("Moved")
    m.move_type == MoveType.IN -> Tag(m.kind, status.readySoft, status.onReadySoft)
    m.move_type == MoveType.OUT -> Tag(m.kind, status.outwardSoft, status.onOutwardSoft)
    else -> NeutralTag("Count")
}

@Composable
fun ItemRow(x: Item, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(x.item_code, style = MaterialTheme.typography.titleMedium)
                Text(x.name, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val more = listOf(x.where.takeIf { it.isNotBlank() }, x.min_qty?.let { "Minimum ${num(it)}" }, if (x.active) null else "Switched off").filterNotNull().joinToString(", ")
                if (more.isNotEmpty()) Text(more, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(12.dp))
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(num(x.stock), style = MaterialTheme.typography.titleLarge)
                StateTag(x.state)
            }
        }
    }
}

@Composable
fun MoveRow(m: Move, showItem: Boolean, onClick: () -> Unit) {
    val soft = MaterialTheme.colorScheme.onSurfaceVariant
    Surface(onClick = onClick, shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                TypeTag(m)
                Text("  ${m.slip_no}, ${day(m.move_date)}", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = soft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(m.amount, style = MaterialTheme.typography.titleMedium, color = if (m.cancelled) soft else MaterialTheme.colorScheme.onSurface)
            }
            if (showItem) {
                Text(m.item_code, style = MaterialTheme.typography.titleSmall)
                Text(m.name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (m.or_jr_no.isNotBlank()) Text(listOf(m.or_jr_no, m.product_name).filter { it.isNotBlank() }.joinToString(", "), style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(listOf(m.about, "by ${m.created_by}", if (!showItem && m.balance != null) "stock after ${num(m.balance)}" else "").filter { it.isNotBlank() }.joinToString(", "), style = MaterialTheme.typography.bodySmall, color = soft, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun Field(label: String, value: String, onChange: (String) -> Unit, modifier: Modifier = Modifier.fillMaxWidth(), enabled: Boolean = true, number: Boolean = false, max: Int = 120, prefix: String = "", error: Boolean = false, caps: Boolean = false, digits: Boolean = false) {
    OutlinedTextField(
        value, { if (it.length <= max) onChange(it) }, modifier, enabled = enabled, singleLine = true, isError = error, label = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        prefix = if (prefix.isBlank()) null else ({ Text(prefix) }),
        keyboardOptions = KeyboardOptions(capitalization = if (caps) KeyboardCapitalization.Characters else KeyboardCapitalization.Sentences, autoCorrectEnabled = !caps, keyboardType = if (number) KeyboardType.Decimal else if (digits) KeyboardType.Phone else KeyboardType.Text)
    )
}

@Composable
fun SearchBox(value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier) {
    TextField(
        value, onChange, modifier.fillMaxWidth(), singleLine = true, placeholder = { Text(hint, maxLines = 1, overflow = TextOverflow.Ellipsis) }, leadingIcon = { Icon(Icons.Default.Search, null) },
        trailingIcon = if (value.isEmpty()) null else ({ IconButton({ onChange("") }) { Icon(Icons.Default.Close, "Clear the search") } }), shape = MaterialTheme.shapes.medium,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
        colors = status.let {
            TextFieldDefaults.colors(
                focusedContainerColor = it.bandField, unfocusedContainerColor = it.bandField, focusedTextColor = it.onBand, unfocusedTextColor = it.onBand, cursorColor = it.onBand,
                focusedPlaceholderColor = it.onBandSoft, unfocusedPlaceholderColor = it.onBandSoft, focusedLeadingIconColor = it.onBandSoft, unfocusedLeadingIconColor = it.onBandSoft,
                focusedTrailingIconColor = it.onBand, unfocusedTrailingIconColor = it.onBand, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent
            )
        }
    )
}

/** Runs only while the app is in front, from the start every time it comes back. */
@Composable
fun WhileInFront(block: suspend () -> Unit) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) { owner.repeatOnLifecycle(Lifecycle.State.RESUMED) { block() } }
}

/** Icon above text: the actions of a screen. */
@Composable
fun BigButton(icon: ImageVector, text: String, color: Color, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Surface(onClick = onClick, modifier = modifier, shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
        Column(Modifier.padding(horizontal = 4.dp, vertical = 14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(icon, null, Modifier.size(28.dp), tint = color)
            Spacer(Modifier.height(6.dp))
            Text(text, style = MaterialTheme.typography.labelLarge, maxLines = 1)
        }
    }
}

/** The buttons a person may use for an item: two in a row, so they can be hit with gloves. */
@Composable
fun EntryButtons(rights: Rights, text: @Composable (Kind) -> String, onClick: (Kind) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
    listOf(Kind.IN, Kind.OUT, Kind.BACK, Kind.SCRAP).filter { rights.may(it.type) }.chunked(2).forEach { row ->
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            row.forEach { k ->
                val (icon, color) = when (k) {
                    Kind.IN -> Icons.AutoMirrored.Filled.Login to status.ready
                    Kind.OUT -> Icons.AutoMirrored.Filled.Logout to status.outward
                    Kind.BACK -> Icons.AutoMirrored.Filled.Undo to status.inward
                    else -> Icons.Default.DeleteSweep to status.stop
                }
                BigButton(icon, text(k), color, Modifier.weight(1f)) { onClick(k) }
            }
        }
    }
}

@Composable
fun Quiet(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, enabled: Boolean = true) {
    OutlinedButton(onClick, modifier.heightIn(min = 48.dp), enabled = enabled, shape = MaterialTheme.shapes.medium, contentPadding = PaddingValues(horizontal = 14.dp)) {
        if (icon != null) { Icon(icon, null, Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)) }
        Text(text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
