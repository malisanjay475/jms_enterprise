package com.jmsocean.store.ui

import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.Factory
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Print
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.jmsocean.store.scan.Newland
import com.jmsocean.store.scan.Scanner
import com.jmsocean.store.BuildConfig
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.Servers
import com.jmsocean.store.data.UpdateState

/** Who is logged in, the factory, the printer, app update and log out. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MeSheet(update: UpdateState, canSwitch: Boolean, onFactory: () -> Unit, onPrinter: () -> Unit, onLocations: () -> Unit, onCheckUpdate: () -> Unit, onLogout: () -> Unit, onDismiss: () -> Unit) {
    val app = StoreApp.instance
    LaunchedEffect(Unit) { app.desk.findShared() }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surface) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 12.dp)) {
            Column(Modifier.padding(horizontal = 24.dp, vertical = 8.dp)) {
                Text(app.session.username, style = MaterialTheme.typography.headlineSmall)
                Text("Connected to ${Servers.selected?.label.orEmpty()}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            val open = app.repo.waiting?.let { "First finish the ${it.type.label.lowercase()}: press Save again" }
            if (canSwitch) Action(Icons.Default.Factory, "Factory", open ?: app.repo.factory.collectAsState().value?.name.orEmpty(), onFactory, open == null)
            if (app.repo.me.collectAsState().value?.me?.rights?.location == true) Action(Icons.Default.Place, "Locations", app.repo.stock.collectAsState().value.active.size.let { n -> if (n == 0) "Create racks and places to choose from" else "$n in ${app.repo.factory.collectAsState().value?.name.orEmpty()}" }, onLocations)
            Action(Icons.Default.Print, "Label printer", app.desk.shared?.let { "Factory printer ${app.desk.host}" } ?: app.desk.host.ifBlank { "Not set up yet" }, onPrinter)
            val ctx = LocalContext.current
            Action(Icons.Default.QrCodeScanner, "Test the scanner", if (Scanner.looking.collectAsState().value) "Point at a label" else Scanner.said.collectAsState().value.ifBlank { "${Build.MANUFACTURER} ${Build.MODEL}, nothing read yet" }, { Newland.scan(ctx) })
            Action(Icons.Default.SystemUpdate, "Check for update", when {
                update.checking -> "Checking"
                update.available != null -> "Version ${update.available.versionName} is ready to install"
                update.note != null -> update.note
                else -> "This phone has version ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})"
            }, onCheckUpdate)
            Action(Icons.AutoMirrored.Filled.ExitToApp, "Log out", open ?: "The next person logs in with their own name", onLogout, open == null)
        }
    }
}

@Composable
private fun Action(icon: ImageVector, title: String, text: String, onClick: () -> Unit, enabled: Boolean = true) {
    Surface(onClick = onClick, enabled = enabled, color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxWidth()) {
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
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("New version ${v.versionName}", style = MaterialTheme.typography.titleSmall)
                Text(u.error ?: if (u.downloading) "Downloading" else "Takes about a minute", style = MaterialTheme.typography.bodySmall)
            }
            if (u.downloading) CircularProgressIndicator(Modifier.padding(12.dp).size(22.dp), strokeWidth = 2.dp)
            else {
                TextButton(onLater, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onPrimaryContainer)) { Text("Later") }
                Button(onInstall, shape = MaterialTheme.shapes.medium) { Text("Update") }
            }
        }
    }
}
