package com.jmsocean.chat.call

import android.content.Intent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/**
 * Green bar at the top of the app while a call is going on and its screen is closed:
 * "Tap to return to call · 1:23". Like the bar in WhatsApp.
 */
@Composable
fun CallReturnBar() {
    val ctx = LocalContext.current
    val one by CallEngine.state.collectAsState()
    val group by GroupCallEngine.state.collectAsState()
    val inGroup = group.phase == GroupCallState.Phase.JOINING || group.phase == GroupCallState.Phase.LIVE
    val inCall = one.phase.let { it != CallState.Phase.IDLE && it != CallState.Phase.ENDED }
    val now = remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(inCall || inGroup) {
        while (inCall || inGroup) { now.longValue = System.currentTimeMillis(); delay(1000) }
    }
    fun clock(since: Long): String {
        val sec = ((now.longValue - since) / 1000).coerceAtLeast(0)
        return "%d:%02d".format(sec / 60, sec % 60)
    }
    val label = when {
        inGroup -> group.title.ifBlank { "Group call" } +
            if (group.phase == GroupCallState.Phase.LIVE && group.startedAt > 0) " · ${clock(group.startedAt)}" else " · joining…"
        inCall -> one.peer.ifBlank { "Call" } + when (one.phase) {
            CallState.Phase.ACTIVE -> " · ${clock(one.answeredAt)}"
            CallState.Phase.CALLING -> " · calling…"
            CallState.Phase.RINGING -> " · incoming call"
            else -> " · connecting…"
        }
        else -> ""
    }
    AnimatedVisibility(visible = inCall || inGroup) {
        Row(
            Modifier.fillMaxWidth().background(Color(0xFF00A884))
                .clickable {
                    val target = if (inGroup) GroupCallActivity::class.java else CallActivity::class.java
                    ctx.startActivity(Intent(ctx, target).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
                }
                .padding(horizontal = 16.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(Icons.Default.Call, null, tint = Color.White, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(10.dp))
            Text("Tap to return to call", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            Spacer(Modifier.width(8.dp))
            Text(label, color = Color.White.copy(alpha = 0.9f), fontSize = 13.sp, maxLines = 1)
        }
    }
}
