package com.jmsocean.shifting

import android.graphics.Color as AndroidColor
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.PrecisionManufacturing
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.jmsocean.shifting.data.ShiftClock
import com.jmsocean.shifting.data.UpdateManager
import com.jmsocean.shifting.data.remote.Network
import com.jmsocean.shifting.ui.floor.FloorScreen
import com.jmsocean.shifting.ui.history.HistoryScreen
import com.jmsocean.shifting.ui.job.JobScreen
import com.jmsocean.shifting.ui.login.LoginScreen
import com.jmsocean.shifting.ui.report.ReportScreen
import com.jmsocean.shifting.ui.root.MeSheet
import com.jmsocean.shifting.ui.root.UpdateBar
import com.jmsocean.shifting.ui.team.TeamScreen
import com.jmsocean.shifting.ui.team.TeamViewModel
import com.jmsocean.shifting.ui.theme.ShiftingTheme
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // The top band is dark in both themes, so the status bar icons are always light.
        enableEdgeToEdge(statusBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT))
        super.onCreate(savedInstanceState)
        setContent {
            ShiftingTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { ShiftingRoot() } }
        }
    }
}

private object Routes {
    const val LOGIN = "login"
    const val MACHINES = "machines"
    const val HISTORY = "history"
    const val REPORT = "report"
    const val TEAM = "team"
    const val JOB = "job/{planId}"
    fun job(planId: String) = "job/${android.net.Uri.encode(planId)}"
}

private data class Tab(val route: String, val label: String, val icon: ImageVector)

private val tabs = listOf(
    Tab(Routes.MACHINES, "Machines", Icons.Default.PrecisionManufacturing),
    Tab(Routes.HISTORY, "History", Icons.Default.History),
    Tab(Routes.REPORT, "Report", Icons.Default.BarChart)
)

@Composable
fun ShiftingRoot() {
    val nav = rememberNavController()
    val app = ShiftingApp.instance
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    val backStack by nav.currentBackStackEntryAsState()
    val current = backStack?.destination?.route
    val loggedIn = current != null && current != Routes.LOGIN
    val slot by remember { ShiftClock.ticker() }.collectAsStateWithLifecycle(ShiftClock.current())
    val update by UpdateManager.state.collectAsStateWithLifecycle()
    var me by remember { mutableStateOf(false) }
    var askLogout by remember { mutableStateOf(false) }

    // Shift team gate: nothing is reachable until the Shifting Supervisor and Incharge of the
    // user's lines are saved for the running shift. At 08:00 / 20:00 it locks again, also
    // while the app stays open.
    val teamVm: TeamViewModel = viewModel()
    val team by teamVm.state.collectAsStateWithLifecycle()
    LaunchedEffect(loggedIn, slot) { if (loggedIn) teamVm.onShift(slot) else teamVm.reset() }
    val gated = loggedIn && !team.unlocked

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { scope.launch { UpdateManager.check() } }

    // Logged in = a remembered user AND a live server session cookie.
    val start = remember { if (app.session.isLoggedIn && Network.cookieJar.hasSession(Network.apiHost)) Routes.MACHINES else Routes.LOGIN }

    fun logout() {
        me = false
        askLogout = false
        app.repository.logout()
        nav.navigate(Routes.LOGIN) { popUpTo(0) { inclusive = true } }
    }

    // Any 401 from the server: back to the login screen.
    LaunchedEffect(Unit) {
        app.repository.sessionExpired.collect { if (nav.currentDestination?.route != Routes.LOGIN) logout() }
    }

    val onTab = tabs.any { it.route == current }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0),
        bottomBar = {
            Column(if (onTab && !gated) Modifier else Modifier.navigationBarsPadding()) {
                if (current != Routes.JOB) UpdateBar(update, onInstall = { scope.launch { UpdateManager.install(ctx) } }, onLater = UpdateManager::later)
                if (onTab && !gated) NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                    tabs.forEach { t ->
                        NavigationBarItem(
                            selected = current == t.route, icon = { Icon(t.icon, null) }, label = { Text(t.label) },
                            onClick = {
                                if (current != t.route) nav.navigate(t.route) {
                                    popUpTo(Routes.MACHINES) { saveState = true }
                                    launchSingleTop = true
                                    restoreState = true
                                }
                            }
                        )
                    }
                }
            }
        }
    ) { pad ->
        Box(Modifier.padding(pad).consumeWindowInsets(pad).fillMaxSize()) {
            NavHost(nav, startDestination = start) {
                composable(Routes.LOGIN) { LoginScreen(onLoggedIn = { nav.navigate(Routes.MACHINES) { popUpTo(0) { inclusive = true } } }) }
                composable(Routes.MACHINES) { FloorScreen(onProfile = { me = true }, onOpenJob = { nav.navigate(Routes.job(it)) }) }
                composable(Routes.HISTORY) { HistoryScreen(slot, onProfile = { me = true }) }
                composable(Routes.REPORT) { ReportScreen(slot, onProfile = { me = true }) }
                composable(Routes.TEAM) { TeamScreen(teamVm, gate = false, onBack = { nav.popBackStack() }) }
                composable(Routes.JOB, arguments = listOf(navArgument("planId") { type = NavType.StringType })) { JobScreen(onBack = { nav.popBackStack() }) }
            }
            // Covers whatever is open, so a half-filled form is still there after the team is saved.
            if (gated) {
                BackHandler { (ctx as? ComponentActivity)?.moveTaskToBack(true) }
                TeamScreen(teamVm, gate = true, onLogout = { askLogout = true })
            }
        }
    }

    if (me) MeSheet(
        app.session, update,
        onTeam = { me = false; nav.navigate(Routes.TEAM) { launchSingleTop = true } },
        onCheckUpdate = { scope.launch { UpdateManager.check(byHand = true) } },
        onLogout = { me = false; askLogout = true }, onDismiss = { me = false }
    )
    if (askLogout) AlertDialog(
        onDismissRequest = { askLogout = false },
        title = { Text("Log out ${app.session.username}?") },
        text = { Text("Saved shifts stay saved. Logging in again needs the factory Wi-Fi.") },
        confirmButton = { TextButton(onClick = { logout() }) { Text("Log out") } },
        dismissButton = { TextButton(onClick = { askLogout = false }) { Text("Stay") } }
    )
}
