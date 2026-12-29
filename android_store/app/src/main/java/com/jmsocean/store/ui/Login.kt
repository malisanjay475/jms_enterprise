package com.jmsocean.store.ui

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import com.jmsocean.store.BuildConfig
import com.jmsocean.store.R
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.*
import com.jmsocean.store.ui.theme.status
import kotlinx.coroutines.launch

@Composable
fun LoginScreen(note: String?, onLoggedIn: () -> Unit) {
    val app = StoreApp.instance
    val ctx = LocalContext.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    var server by remember { mutableStateOf(Servers.selected) }
    var name by rememberSaveable { mutableStateOf(app.session.lastUsername) }
    var password by remember { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    var step by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf(note) }

    fun send() {
        val s = server ?: return
        scope.launch {
            try {
                step = "Finding the server"
                if (!Servers.find()) { error = if (s == Server.MAIN) "Can't reach the main server. Check the internet of the phone." else "Can't reach the ${s.label} server. Connect the phone to that factory's Wi-Fi."; return@launch }
                val at = if (s == Server.MAIN) { step = "Finding your location"; PhoneLocation.now(ctx) } else null
                step = "Logging in"
                app.repo.login(name.trim(), password, at?.latitude, at?.longitude, at?.accuracy?.toDouble())
                password = ""
                onLoggedIn()
            } catch (e: ServerError) { error = e.message } catch (e: Offline) { error = e.message } finally { step = null }
        }
    }
    val askLocation = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { send() }
    fun login() {
        focus.clearFocus()
        error = when { server == null -> "Choose the server first."; name.isBlank() || password.isBlank() -> "Enter your username and password."; else -> null }
        if (error != null || step != null) return
        if (server == Server.MAIN && !PhoneLocation.allowed(ctx)) askLocation.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) else send()
    }

    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        Surface(color = status.band, contentColor = status.onBand, modifier = Modifier.fillMaxWidth()) {
            Row(Modifier.statusBarsPadding().padding(horizontal = 20.dp, vertical = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                Surface(shape = MaterialTheme.shapes.large, color = Color.White) { Image(painterResource(R.drawable.jms_logo), contentDescription = "JMS", modifier = Modifier.padding(6.dp).size(56.dp)) }
                Spacer(Modifier.width(16.dp))
                Column {
                    Text("Store Stock", style = MaterialTheme.typography.headlineMedium)
                    Text("Log in with your JMS username", style = MaterialTheme.typography.bodyMedium, color = status.onBandSoft)
                }
            }
        }
        Column(Modifier.fillMaxWidth().padding(16.dp).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            error?.let { NoticePanel(Notice(false, it)) }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Connect to", style = MaterialTheme.typography.titleSmall)
                Server.entries.forEach { s ->
                    Choice(s.label, server == s, { if (step == null) { if (s != Servers.selected) { app.repo.logout(); Servers.select(s) }; server = s; error = null } }, Modifier.fillMaxWidth())
                }
                server?.let { Text(it.hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            OutlinedTextField(name, { name = it }, label = { Text("Username") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, imeAction = ImeAction.Next))
            OutlinedTextField(password, { password = it }, label = { Text("Password") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                trailingIcon = { IconButton(onClick = { show = !show }) { Icon(if (show) Icons.Default.VisibilityOff else Icons.Default.Visibility, if (show) "Hide password" else "Show password") } },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { login() }))
            MainButton(step ?: "Log in", ::login, busy = step != null)
            Text("App ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
