package com.jmsocean.shifting.ui.common

import androidx.compose.ui.platform.LocalDensity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.HourglassTop
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.jmsocean.shifting.data.remote.LocQty
import com.jmsocean.shifting.data.remote.ShiftState
import com.jmsocean.shifting.ui.theme.status

/** Top band of every screen: title, one line of context, and the person / reload actions. */
@Composable
fun Band(
    title: String,
    subtitle: String,
    onBack: (() -> Unit)? = null,
    onRefresh: (() -> Unit)? = null,
    refreshing: Boolean = false,
    onProfile: (() -> Unit)? = null,
    below: @Composable (() -> Unit)? = null
) {
    val c = status
    Surface(color = c.band, contentColor = c.onBand) {
        Column(Modifier.statusBarsPadding().fillMaxWidth()) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = if (onBack == null) 16.dp else 4.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (onBack != null) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
                }
                Column(Modifier.weight(1f)) {
                    Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(subtitle, style = MaterialTheme.typography.bodySmall, color = c.onBandSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (onRefresh != null) {
                    IconButton(onClick = onRefresh, enabled = !refreshing) {
                        if (refreshing) CircularProgressIndicator(Modifier.size(20.dp), color = c.onBand, strokeWidth = 2.dp)
                        else Icon(Icons.Default.Refresh, contentDescription = "Reload", tint = c.onBand)
                    }
                }
                if (onProfile != null) {
                    IconButton(onClick = onProfile) { Icon(Icons.Default.AccountCircle, contentDescription = "Me and settings", Modifier.size(28.dp)) }
                }
            }
            below?.invoke()
        }
    }
}

/** White block on the grey page. */
@Composable
fun Panel(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface, content = content)
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier, trailing: String? = null) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        if (trailing != null) Text(trailing, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun Tag(text: String, background: Color, content: Color, icon: ImageVector? = null) {
    Row(
        Modifier.background(background, MaterialTheme.shapes.extraSmall).padding(horizontal = 7.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(14.dp), tint = content)
            Spacer(Modifier.width(4.dp))
        }
        Text(text, style = MaterialTheme.typography.labelMedium, color = content, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable fun HoldTag() = Tag("QC HOLD", status.stopSoft, status.onStopSoft, Icons.Default.Block)
@Composable fun NoStdTag() = Tag("SFG std not set", status.stopSoft, status.onStopSoft)
@Composable fun NeutralTag(text: String) = Tag(text, MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.colorScheme.onSurfaceVariant)

/** Running / PPC completed / other plan status. */
@Composable
fun PlanTag(running: Boolean, ppcCompleted: Boolean, status: String) = when {
    running -> Tag("Running", MaterialTheme.colorScheme.primaryContainer, MaterialTheme.colorScheme.onPrimaryContainer)
    ppcCompleted -> NeutralTag("PPC completed")
    else -> NeutralTag(status.lowercase().replaceFirstChar { it.uppercase() }.ifBlank { "Closed" })
}

/** Where a job or colour stands; nothing for an older server that does not send it. */
@Composable
fun StateTag(state: ShiftState) {
    val c = status
    when (state) {
        ShiftState.READY -> Tag(state.label, c.readySoft, c.onReadySoft, Icons.Default.CheckCircle)
        ShiftState.PARTLY -> Tag(state.label, c.readySoft, c.onReadySoft)
        ShiftState.WAITING_QC -> Tag(state.label, c.waitingSoft, c.onWaitingSoft, Icons.Default.HourglassTop)
        ShiftState.SHIFTED, ShiftState.NOT_PRODUCED -> NeutralTag(state.label)
        ShiftState.UNKNOWN -> Unit
    }
}

/** Dot in the material's own colour; a dashed-looking empty ring when the name is not a colour. */
@Composable
fun Swatch(name: String, size: Dp = 16.dp) {
    val m = remember(name) { materialColour(name) }
    Box(
        Modifier.size(size).clip(CircleShape)
            .background(m ?: MaterialTheme.colorScheme.surfaceVariant)
            .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.7f), CircleShape)
    )
}

/**
 * Where the produced pieces are now: shifted, ready to shift, waiting for QC.
 * The same bar is used for a machine's job, a whole job and one colour.
 */
@Composable
fun FlowBar(produced: Double, shifted: Double, ready: Double, modifier: Modifier = Modifier, height: Dp = 8.dp) {
    val c = status
    val total = maxOf(produced, shifted + ready, 1.0)
    val s = shifted.coerceAtLeast(0.0)
    val r = ready.coerceAtLeast(0.0)
    val w = (produced - s - r).coerceAtLeast(0.0)
    Row(
        modifier.fillMaxWidth().height(height).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant)
            .clearAndSetSemantics { contentDescription = "Produced ${qty(produced)}: shifted ${qty(s)}, ready ${qty(r)}, waiting for QC ${qty(w)}" }
    ) {
        listOf(s to c.shifted, r to c.ready, w to c.waiting).forEach { (v, col) ->
            val f = (v / total).toFloat()
            if (f > 0.004f) Box(Modifier.weight(f).fillMaxHeight().background(col))
        }
        val rest = 1f - ((s + r + w) / total).toFloat()
        if (rest > 0.004f) Spacer(Modifier.weight(rest))
    }
}

/** The numbers behind a [FlowBar], keyed by the same colours. */
@Composable
fun FlowLegend(produced: Double, shifted: Double, ready: Double, enforced: Boolean = true) {
    val c = status
    val waiting = if (enforced) "Waiting QC" else "On floor"
    val left = (produced - shifted - ready).coerceAtLeast(0.0)
    val gap = Arrangement.spacedBy(12.dp)
    // Large text: two rows, so no word is cut off.
    if (LocalDensity.current.fontScale > 1.15f) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = gap) { FlowStat("Shifted", shifted, c.shifted); FlowStat("Ready", ready, c.ready) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = gap) { FlowStat(waiting, left, c.waiting); FlowStat("Produced", produced, null) }
    } else Row(Modifier.fillMaxWidth(), horizontalArrangement = gap) {
        FlowStat("Shifted", shifted, c.shifted)
        FlowStat("Ready", ready, c.ready)
        FlowStat(waiting, left, c.waiting)
        FlowStat("Produced", produced, null)
    }
}

@Composable
private fun RowScope.FlowStat(label: String, value: Double, dot: Color?) {
    Column(Modifier.weight(1f)) {
        Text(qty(value), style = MaterialTheme.typography.titleMedium, maxLines = 1)
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (dot != null) {
                Box(Modifier.size(8.dp).background(dot, CircleShape))
                Spacer(Modifier.width(4.dp))
            }
            Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** "Kachigam 1,200 · Packing 300" */
fun locationText(list: List<LocQty>): String = list.joinToString(" · ") { "${it.location} ${qty(it.qty)}" }

/** Label on the left, value on the right side of the same line. */
@Composable
fun Fact(label: String, value: String) {
    if (value.isBlank()) return
    Row(Modifier.fillMaxWidth()) {
        Text(label, Modifier.width(86.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
    }
}

data class Notice(val ok: Boolean, val text: String, val title: String = "")

/** Result of a save. Refusals carry a heading that can be read at arm's length. */
@Composable
fun NoticePanel(n: Notice, modifier: Modifier = Modifier, action: @Composable (() -> Unit)? = null) {
    val c = status
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.large, color = if (n.ok) c.okPanel else c.stopPanel, contentColor = Color.White) {
        Row(Modifier.padding(16.dp)) {
            Icon(
                if (n.ok) Icons.Default.CheckCircle else if (n.title.isNotBlank()) Icons.Default.Block else Icons.Default.ErrorOutline,
                null, Modifier.size(if (n.title.isNotBlank()) 34.dp else 24.dp)
            )
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                if (n.title.isNotBlank()) Text(n.title, style = MaterialTheme.typography.headlineMedium)
                Text(n.text, style = if (n.title.isBlank()) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyLarge)
                action?.invoke()
            }
        }
    }
}

/** Load failure. With [stale] numbers still on screen it is a quiet line, not a wall. */
@Composable
fun LoadError(message: String, onRetry: () -> Unit, stale: String? = null) {
    Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = status.waitingSoft, contentColor = status.onWaitingSoft) {
        Row(Modifier.padding(start = 14.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Default.CloudOff, null, Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                if (stale != null) Text("Showing $stale numbers", style = MaterialTheme.typography.titleSmall)
                Text(message, style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = onRetry, colors = ButtonDefaults.textButtonColors(contentColor = status.onWaitingSoft)) { Text("Retry") }
        }
    }
}

@Composable
fun EmptyNote(title: String, text: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Spacer(Modifier.height(4.dp))
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}

/** Grey blocks in the shape of the list while the first load runs. */
@Composable
fun Skeleton(rows: Int = 4) {
    Column(Modifier.fillMaxWidth().semantics { contentDescription = "Loading" }, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        repeat(rows) {
            Panel {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Bone(0.45f, 18.dp); Bone(0.8f, 14.dp); Bone(1f, 8.dp); Bone(0.6f, 14.dp)
                }
            }
        }
    }
}

@Composable
private fun Bone(width: Float, height: Dp) =
    Box(Modifier.fillMaxWidth(width).height(height).background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.extraSmall))

@Composable
fun BusyLine(show: Boolean) {
    AnimatedVisibility(show) { LinearProgressIndicator(Modifier.fillMaxWidth()) }
}

/** The one main action of a screen. */
@Composable
fun MainButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, busy: Boolean = false) {
    Button(
        onClick = onClick, enabled = enabled && !busy, shape = MaterialTheme.shapes.medium,
        modifier = modifier.fillMaxWidth().heightIn(min = 56.dp),
        colors = ButtonDefaults.buttonColors(
            disabledContainerColor = MaterialTheme.colorScheme.surfaceVariant,
            disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant
        )
    ) {
        if (busy) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.width(10.dp))
        }
        Text(text, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** Bar pinned above the keyboard / system bar, holding the main button. */
@Composable
fun ActionBar(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surface, shadowElevation = 8.dp) {
        Column(modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)) { content() }
    }
}
