package com.jmsocean.shifting.ui.root

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import com.jmsocean.shifting.BuildConfig
import com.jmsocean.shifting.data.FactoryServer
import com.jmsocean.shifting.data.SessionStore
import com.jmsocean.shifting.data.UpdateState

/** Who is logged in, the shift team, app update and log out. Opened from the person icon. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MeSheet(session: SessionStore, update: UpdateState, onTeam: () -> Unit, onCheckUpdate: () -> Unit, onLogout: () -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surface) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 12.dp)) {
            Column(Modifier.padding(horizontal = 24.dp, vertical = 8.dp)) {
                Text(session.username.ifBlank { "Not logged in" }, style = MaterialTheme.typography.headlineSmall)
                Text(
                    listOf(FactoryServer.current.label, session.line.ifBlank { "all lines" }).joinToString(" · "),
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Action(Icons.Default.Groups, "Shift team", "Supervisor and incharge of each line", onTeam)
            Action(
                Icons.Default.SystemUpdate, "Check for update",
                when {
                    update.checking -> "Checking…"
                    update.available != null -> "Version ${update.available.versionName} is ready to install"
                    update.note != null -> update.note
                    else -> "This phone has version ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"
                }, onCheckUpdate
            )
            Action(Icons.AutoMirrored.Filled.ExitToApp, "Log out", "The next shift logs in with their own name", onLogout)
        }
    }
}

@Composable
private fun Action(icon: ImageVector, title: String, text: String, onClick: () -> Unit) {
    Surface(onClick = onClick, color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.heightIn(min = 64.dp).padding(horizontal = 24.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(18.dp))
            Column {
                Text(title, style = MaterialTheme.typography.titleMedium)
                Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** Update strip above the bottom bar, on every screen. */
@Composable
fun UpdateBar(u: UpdateState, onInstall: () -> Unit, onLater: () -> Unit) {
    val v = u.available ?: return
    if (u.hidden) return
    Surface(color = MaterialTheme.colorScheme.primaryContainer, contentColor = MaterialTheme.colorScheme.onPrimaryContainer) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Column(Modifier.weight(1f)) {
                Text("New version ${v.versionName}", style = MaterialTheme.typography.titleSmall)
                Text(u.error ?: if (u.downloading) "Downloading…" else "Takes about a minute", style = MaterialTheme.typography.bodySmall)
            }
            if (u.downloading) CircularProgressIndicator(Modifier.padding(12.dp).size(22.dp), strokeWidth = 2.dp)
            else {
                TextButton(onClick = onLater, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onPrimaryContainer)) { Text("Later") }
                Button(onClick = onInstall, shape = MaterialTheme.shapes.medium) { Text("Update") }
            }
        }
    }
}
