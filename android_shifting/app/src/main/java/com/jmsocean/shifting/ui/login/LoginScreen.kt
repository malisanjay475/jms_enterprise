package com.jmsocean.shifting.ui.login

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jmsocean.shifting.BuildConfig
import com.jmsocean.shifting.R
import com.jmsocean.shifting.ShiftingApp
import com.jmsocean.shifting.data.Factory
import com.jmsocean.shifting.data.FactoryServer
import com.jmsocean.shifting.ui.common.Choice
import com.jmsocean.shifting.ui.common.MainButton
import com.jmsocean.shifting.ui.common.Notice
import com.jmsocean.shifting.ui.common.NoticePanel
import com.jmsocean.shifting.ui.theme.status
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class LoginUiState(
    val username: String = "", val password: String = "", val factory: Factory? = FactoryServer.selected,
    /** "Finding the server…" while working; null = idle. */
    val step: String? = null, val error: String? = null, val success: Boolean = false
)

class LoginViewModel : ViewModel() {
    private val app = ShiftingApp.instance
    private val _state = MutableStateFlow(LoginUiState(username = app.session.lastUsername))
    val state: StateFlow<LoginUiState> = _state.asStateFlow()

    fun onUsername(v: String) = _state.update { it.copy(username = v, error = null) }
    fun onPassword(v: String) = _state.update { it.copy(password = v, error = null) }

    /** Switches the server. The login and the last Send to belong to the old factory. */
    fun onFactory(f: Factory) {
        if (_state.value.step != null || f == FactoryServer.selected) return
        if (f != FactoryServer.current) {
            app.repository.logout()
            app.session.lastLocation = ""
        }
        FactoryServer.select(f)
        _state.update { it.copy(factory = f, error = null) }
    }

    /** Factory servers do not check the phone's location, so login no longer waits for GPS. */
    fun login() {
        val s = _state.value
        val f = s.factory
        if (s.step != null) return
        if (f == null) return fail("Pick your factory first.")
        if (s.username.isBlank() || s.password.isBlank()) return fail("Enter your username and password.")
        _state.update { it.copy(error = null, step = "Finding the ${f.label} server…") }
        viewModelScope.launch {
            if (!FactoryServer.findServer()) {
                return@launch fail("Can't reach the ${f.label} server. Connect the phone to that factory's Wi-Fi and try again.")
            }
            _state.update { it.copy(step = "Logging in…") }
            app.repository.login(s.username.trim(), s.password)
                .onSuccess { _state.update { it.copy(step = null, password = "", success = true) } }
                .onFailure { e -> fail(e.message ?: "Login failed.") }
        }
    }

    private fun fail(msg: String) = _state.update { it.copy(step = null, error = msg) }
}

@Composable
fun LoginScreen(onLoggedIn: () -> Unit, vm: LoginViewModel = viewModel()) {
    val s by vm.state.collectAsStateWithLifecycle()
    val focus = LocalFocusManager.current
    var show by remember { mutableStateOf(false) }
    LaunchedEffect(s.success) { if (s.success) onLoggedIn() }

    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        Surface(color = status.band, contentColor = status.onBand, modifier = Modifier.fillMaxWidth()) {
            Row(Modifier.statusBarsPadding().padding(horizontal = 20.dp, vertical = 28.dp), verticalAlignment = Alignment.CenterVertically) {
                Surface(shape = MaterialTheme.shapes.large, color = Color.White) {
                    Image(painterResource(R.drawable.jms_logo), contentDescription = "JMS", modifier = Modifier.padding(6.dp).size(56.dp))
                }
                Spacer(Modifier.width(16.dp))
                Column {
                    Text("Shifting", style = MaterialTheme.typography.headlineMedium)
                    Text("Log in with your JMS username", style = MaterialTheme.typography.bodyMedium, color = status.onBandSoft)
                }
            }
        }
        Column(Modifier.fillMaxWidth().padding(16.dp).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            s.error?.let { NoticePanel(Notice(false, it)) }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Factory", style = MaterialTheme.typography.titleSmall)
                Factory.entries.forEach { f -> Choice(f.label, s.factory == f, { vm.onFactory(f) }, Modifier.fillMaxWidth()) }
            }
            OutlinedTextField(
                s.username, vm::onUsername, label = { Text("Username") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, imeAction = ImeAction.Next)
            )
            OutlinedTextField(
                s.password, vm::onPassword, label = { Text("Password") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                trailingIcon = { IconButton(onClick = { show = !show }) { Icon(if (show) Icons.Default.VisibilityOff else Icons.Default.Visibility, contentDescription = if (show) "Hide password" else "Show password") } },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { focus.clearFocus(); vm.login() })
            )
            MainButton(s.step ?: "Log in", { focus.clearFocus(); vm.login() }, busy = s.step != null)
            Text(
                "The phone must be on the factory Wi-Fi. App ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}
