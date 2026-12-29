package com.jmsocean.shifting.ui.job

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.jmsocean.shifting.data.remote.AvailColour
import com.jmsocean.shifting.data.remote.Availability
import com.jmsocean.shifting.ui.common.FlowBar
import com.jmsocean.shifting.ui.common.Swatch
import com.jmsocean.shifting.ui.common.locationText
import com.jmsocean.shifting.ui.common.packText
import com.jmsocean.shifting.ui.common.qty
import com.jmsocean.shifting.ui.theme.status

/** One colour to pick: what is ready in pieces and packs, and where the rest is. */
@Composable
fun ColourPick(a: Availability, c: AvailColour, selected: Boolean, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Surface(
        Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onClick),
        shape = MaterialTheme.shapes.medium,
        color = if (selected) cs.primaryContainer else cs.surface,
        contentColor = if (selected) cs.onPrimaryContainer else cs.onSurface,
        border = BorderStroke(if (selected) 2.dp else 1.dp, if (selected) cs.primary else cs.outlineVariant)
    ) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                if (selected) Icons.Default.CheckCircle else Icons.Default.RadioButtonUnchecked, null, Modifier.size(22.dp),
                tint = if (selected) cs.primary else cs.outline
            )
            Spacer(Modifier.width(10.dp))
            ColourLines(a, c, Modifier.weight(1f))
        }
    }
}

@Composable
private fun ColourLines(a: Availability, c: AvailColour, modifier: Modifier = Modifier) {
    val ready = a.colourMax(c)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Swatch(c.colour)
            Spacer(Modifier.width(8.dp))
            Text(c.colour.ifBlank { "No colour" }, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(8.dp))
            Text(
                if (ready > 0) "${qty(ready)} ready" else if (c.produced <= 0) "Not produced" else if (c.produced - c.shifted > 0) "Waiting QC" else "All shifted",
                style = MaterialTheme.typography.titleSmall,
                color = if (ready > 0) status.ready else MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        FlowBar(c.produced, c.shifted, ready, height = 6.dp)
        val packs = packText(ready, a.sfgStd, a.packName)
        Text(
            listOf(packs, "produced ${qty(c.produced)}", "shifted ${qty(c.shifted)}").filter { it.isNotBlank() }.joinToString(" · "),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        if (c.byLocation.isNotEmpty()) Text("Gone to: ${locationText(c.byLocation)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** Every colour of a job, to read (not to pick). Older shifts without a colour get their own line. */
@Composable
fun ColourBreakdown(a: Availability) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        a.colours.forEachIndexed { i, c ->
            if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            ColourLines(a, c)
        }
        if (a.unassignedShifted > 0) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Text(
                "${qty(a.unassignedShifted)} pcs were shifted earlier without a colour" +
                    if (a.unassignedByLocation.isEmpty()) "." else ": ${locationText(a.unassignedByLocation)}.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}
