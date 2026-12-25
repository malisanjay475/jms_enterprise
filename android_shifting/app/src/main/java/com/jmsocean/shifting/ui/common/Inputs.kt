package com.jmsocean.shifting.ui.common

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** A big either/or button (destination, colour, line). */
@Composable
fun Choice(text: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val cs = MaterialTheme.colorScheme
    Surface(
        modifier.selectable(selected = selected, role = Role.RadioButton, onClick = onClick),
        shape = MaterialTheme.shapes.medium,
        color = if (selected) cs.primary else cs.surface,
        contentColor = if (selected) cs.onPrimary else cs.onSurface,
        border = if (selected) null else BorderStroke(1.dp, cs.outline)
    ) {
        Row(Modifier.heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            if (selected) {
                Icon(Icons.Default.Check, null, Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
            }
            Text(text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * Send To. Few destinations are all shown as buttons; many go in a sheet.
 * Nothing is picked for the shifter: only the last place they used is remembered.
 */
@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
fun SendTo(locations: List<String>, selected: String, error: String?, onSelect: (String) -> Unit, onRetry: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Send to", style = MaterialTheme.typography.titleSmall)
        when {
            locations.isEmpty() && error != null -> LoadError(error, onRetry)
            locations.isEmpty() -> Text("Loading destinations…", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            locations.size <= 8 -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                locations.forEach { l -> Choice(l, l.equals(selected, ignoreCase = true), { onSelect(l) }) }
            }
            else -> {
                var open by remember { mutableStateOf(false) }
                Surface(
                    onClick = { open = true }, shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline), modifier = Modifier.fillMaxWidth()
                ) {
                    Row(Modifier.heightIn(min = 52.dp).padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(selected.ifBlank { "Pick a destination" }, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                        Icon(Icons.Default.KeyboardArrowDown, null)
                    }
                }
                if (open) ModalBottomSheet(onDismissRequest = { open = false }, containerColor = MaterialTheme.colorScheme.surface) {
                    Text("Send to", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), style = MaterialTheme.typography.titleLarge)
                    LazyColumn {
                        items(locations) { l ->
                            val on = l.equals(selected, ignoreCase = true)
                            Row(
                                Modifier.fillMaxWidth().selectable(on, role = Role.RadioButton) { onSelect(l); open = false }
                                    .heightIn(min = 56.dp).padding(horizontal = 20.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(l, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.Bold else null)
                                if (on) Icon(Icons.Default.Check, null, tint = MaterialTheme.colorScheme.primary)
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * How much is moving: packs with − / + (when the mould has an SFG std), pieces and kg.
 * All three fill each other; "All" takes everything that may be shifted.
 */
@Composable
fun AmountFields(
    amount: Amount, std: Double, packName: String, unitWeightKg: Double, max: Int,
    onChange: (Amount) -> Unit, allLabel: String = "All ${qty(max)}"
) {
    val focus = LocalFocusManager.current
    val done = KeyboardActions(onDone = { focus.clearFocus() })
    val over = amount.count > max
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("How much", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            if (max > 0) TextButton(onClick = { focus.clearFocus(); onChange(Amount.ofPcs(max, std, unitWeightKg)) }) { Text(allLabel) }
        }
        if (std > 0) {
            val packs = amount.packs.toIntOrNull() ?: 0
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilledTonalIconButton(
                    onClick = { onChange(amount.typePacks((packs - 1).coerceAtLeast(0).let { if (it == 0) "" else "$it" }, std, unitWeightKg)) },
                    enabled = packs > 0, modifier = Modifier.size(52.dp), shape = MaterialTheme.shapes.medium
                ) { Icon(Icons.Default.Remove, contentDescription = "One $packName less") }
                OutlinedTextField(
                    value = amount.packs, onValueChange = { onChange(amount.typePacks(it, std, unitWeightKg)) },
                    label = { Text("${packName.replaceFirstChar { it.uppercase() }} of ${qty(std)} pcs", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    singleLine = true, textStyle = MaterialTheme.typography.titleLarge,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done), keyboardActions = done,
                    modifier = Modifier.weight(1f)
                )
                FilledTonalIconButton(
                    onClick = { onChange(amount.typePacks("${packs + 1}", std, unitWeightKg)) },
                    enabled = (packs + 1) * std <= max, modifier = Modifier.size(52.dp), shape = MaterialTheme.shapes.medium
                ) { Icon(Icons.Default.Add, contentDescription = "One $packName more") }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = amount.pcs, onValueChange = { onChange(amount.typePcs(it, std, unitWeightKg)) },
                label = { Text("Pieces") }, singleLine = true, isError = over, textStyle = MaterialTheme.typography.titleLarge,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done), keyboardActions = done,
                modifier = Modifier.weight(1f)
            )
            OutlinedTextField(
                value = amount.kg, onValueChange = { onChange(amount.typeKg(it, std, unitWeightKg)) },
                label = { Text(if (unitWeightKg > 0) "Kg" else "Kg (optional)") }, singleLine = true, textStyle = MaterialTheme.typography.titleLarge,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Done), keyboardActions = done,
                modifier = Modifier.weight(1f)
            )
        }
        val hint = when {
            over -> "Only ${qty(max)} pcs can be shifted now."
            amount.count > 0 && std > 0 -> "= ${packText(amount.count.toDouble(), std, packName)}"
            unitWeightKg > 0 -> "1 piece = ${kg(unitWeightKg * 1000)} g"
            else -> "This mould has no standard weight, so kg does not fill pieces."
        }
        Text(
            hint, style = if (over) MaterialTheme.typography.titleSmall else MaterialTheme.typography.bodySmall,
            color = if (over) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
fun SearchField(value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier) {
    val focus = LocalFocusManager.current
    OutlinedTextField(
        value = value, onValueChange = { onChange(it.take(40)) }, singleLine = true,
        placeholder = { Text(hint, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = { Icon(Icons.Default.Search, null) },
        trailingIcon = { if (value.isNotEmpty()) IconButton(onClick = { onChange("") }) { Icon(Icons.Default.Close, contentDescription = "Clear search") } },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        shape = MaterialTheme.shapes.medium, modifier = modifier.fillMaxWidth()
    )
}
