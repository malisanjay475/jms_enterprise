package com.jmsocean.chat

import android.Manifest
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.AppVersion
import com.jmsocean.chat.data.Live
import com.jmsocean.chat.data.PlayUpdate
import com.jmsocean.chat.data.Session
import com.jmsocean.chat.data.Updater
import com.jmsocean.chat.push.Notifier
import com.jmsocean.chat.push.Push
import com.jmsocean.chat.ui.ChatListScreen
import com.jmsocean.chat.ui.ConversationScreen
import com.jmsocean.chat.ui.InfoScreen
import com.jmsocean.chat.ui.ProfileScreen
import com.jmsocean.chat.ui.StarredScreen
import com.jmsocean.chat.ui.JmsChatTheme
import com.jmsocean.chat.ui.LoginScreen
import com.jmsocean.chat.ui.NewChatScreen
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

class MainActivity : androidx.fragment.app.FragmentActivity() {
    /** Chat to open from a tapped notification. */
    private val openFromIntent = MutableStateFlow<String?>(null)

    private val askNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }
    // Google Play's own update sheet (Play build only; the result needs no handling).
    private val playUpdateSheet = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        openFromIntent.value = intent?.getStringExtra(Notifier.EXTRA_CONV)
        com.jmsocean.chat.data.CrashNote.showIfAny(this)

        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) askNotify.launch(Manifest.permission.POST_NOTIFICATIONS)

        if (Session.signedIn) lifecycleScope.launch {
            Push.register()
            runCatching { Api.me() }.onSuccess { Session.isSuperadmin = it.isSuperadmin }
        }

        setContent {
            JmsChatTheme {
                val nav = rememberNavController()
                val scope = rememberCoroutineScope()
                var update by remember { mutableStateOf<AppVersion?>(null) }
                var updating by remember { mutableStateOf(false) }

                LaunchedEffect(Unit) { update = Updater.check() }
                // Play build: Google Play has a newer version / has finished downloading it.
                // (re-checked in onResume, so it also works after being offline or in the background)
                val playUpdate by PlayUpdate.offerUpdate.collectAsState()
                val playRestart by PlayUpdate.offerRestart.collectAsState()
                LaunchedEffect(Unit) {
                    Api.signedOut.collect {
                        Live.stop()
                        nav.navigate("login") { popUpTo(0) }
                        Toast.makeText(this@MainActivity, "Please sign in again.", Toast.LENGTH_LONG).show()
                    }
                }
                LaunchedEffect(Unit) {
                    openFromIntent.collect { id ->
                        if (id != null && Session.signedIn) {
                            nav.navigate("chat/$id") { popUpTo("list") }
                            openFromIntent.value = null
                        }
                    }
                }

                // Android 14+: calls over the lock screen need "full-screen notifications"; ask once.
                var askFullScreen by remember {
                    mutableStateOf(Session.signedIn && com.jmsocean.chat.call.CallNotifications.needsFullScreenPermission(this@MainActivity) &&
                        !getSharedPreferences("jms_calls", MODE_PRIVATE).getBoolean("fsi_asked", false))
                }
                if (askFullScreen) {
                    fun done() {
                        getSharedPreferences("jms_calls", MODE_PRIVATE).edit().putBoolean("fsi_asked", true).apply()
                        askFullScreen = false
                    }
                    AlertDialog(
                        onDismissRequest = { done() },
                        title = { Text("Show calls on the lock screen") },
                        text = { Text("So that a JMS Chat call rings full screen like a phone call, allow \"full-screen notifications\" for JMS Chat on the next screen.") },
                        confirmButton = { TextButton(onClick = { done(); com.jmsocean.chat.call.CallNotifications.openFullScreenSettings(this@MainActivity) }) { Text("Allow") } },
                        dismissButton = { TextButton(onClick = { done() }) { Text("Not now") } }
                    )
                }

                androidx.compose.foundation.layout.Column(androidx.compose.ui.Modifier.fillMaxSize()) {
                com.jmsocean.chat.call.CallReturnBar()
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.weight(1f).fillMaxWidth()) {
                // "Open visit" under Visitor Desk chat messages
                androidx.compose.runtime.CompositionLocalProvider(com.jmsocean.chat.ui.LocalOpenVisit provides { no: String -> nav.navigate("visitors/v/$no") }) {
                NavHost(
                    nav, startDestination = if (Session.signedIn) "list" else "login",
                    enterTransition = { androidx.compose.animation.slideInHorizontally(androidx.compose.animation.core.tween(260)) { it / 3 } + androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(260)) },
                    exitTransition = { androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(180)) },
                    popEnterTransition = { androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(220)) },
                    popExitTransition = { androidx.compose.animation.slideOutHorizontally(androidx.compose.animation.core.tween(240)) { it / 3 } + androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(240)) }
                ) {
                    composable("login") {
                        LoginScreen(onSignedIn = {
                            Live.start()
                            scope.launch {
                                Push.register()
                                runCatching { Api.me() }.onSuccess { Session.isSuperadmin = it.isSuperadmin }
                            }
                            nav.navigate("list") { popUpTo(0) }
                        })
                    }
                    composable("list") {
                        ChatListScreen(
                            onOpen = { nav.navigate("chat/$it") },
                            onNewChat = { nav.navigate("new") },
                            onNewGroup = { nav.navigate("group") },
                            onSignOut = { signOut(nav) },
                            onProfile = { nav.navigate("profile") },
                            onStarred = { nav.navigate("starred") },
                            onTasks = { nav.navigate("tasks") },
                            onAttendance = { nav.navigate("attendance") },
                            onApprovals = { nav.navigate("approvals") },
                            onItHelp = { nav.navigate("ithelp") },
                            onVisitors = { nav.navigate("visitors") },
                            onMyHr = { nav.navigate("myhr") },
                            onInfo = { nav.navigate("info/$it") }
                        )
                    }
                    composable("new") {
                        NewChatScreen(group = false, onBack = { nav.popBackStack() }, onNewGroup = { nav.navigate("group") },
                            onOpen = { id -> nav.navigate("chat/$id") { popUpTo("list") } })
                    }
                    composable("group") {
                        NewChatScreen(group = true, onBack = { nav.popBackStack() }, onNewGroup = {},
                            onOpen = { id -> nav.navigate("chat/$id") { popUpTo("list") } })
                    }
                    composable("chat/{id}") { entry ->
                        val id = entry.arguments?.getString("id") ?: return@composable
                        ConversationScreen(
                            id,
                            onBack = { if (!nav.popBackStack("list", false)) nav.navigate("list") { popUpTo(0) } },
                            onInfo = { nav.navigate("info/$id") }
                        )
                    }
                    composable("info/{id}") { entry ->
                        val id = entry.arguments?.getString("id") ?: return@composable
                        InfoScreen(id, onBack = { nav.popBackStack() }, onLeft = { nav.navigate("list") { popUpTo(0) } }, onMessage = { user ->
                            scope.launch {
                                runCatching { Api.openDirect(user) }
                                    .onSuccess { c -> nav.navigate("chat/${c.sync_id}") { popUpTo("list") } }
                                    .onFailure { Toast.makeText(this@MainActivity, it.message, Toast.LENGTH_LONG).show() }
                            }
                        }, onOpenChat = { cid -> nav.navigate("chat/$cid") { popUpTo("list") } })
                    }
                    composable("attendance") { com.jmsocean.chat.ui.AttendanceScreen(onBack = { nav.popBackStack() }) }
                    composable("approvals") { com.jmsocean.chat.ui.ApprovalsScreen(onBack = { nav.popBackStack() }) }
                    // IT Helpdesk: my tickets / IT queue, raise a ticket, one ticket
                    composable("ithelp") {
                        com.jmsocean.chat.ui.ItHelpScreen(onBack = { nav.popBackStack() }, onOpen = { no -> nav.navigate("ithelp/t/$no") },
                            onRaise = { nav.navigate("ithelp/new") })
                    }
                    composable("ithelp/new") {
                        com.jmsocean.chat.ui.ItRaiseScreen(onBack = { nav.popBackStack() },
                            onDone = { no -> nav.navigate("ithelp/t/$no") { popUpTo("ithelp") } })
                    }
                    composable("ithelp/t/{no}") { entry ->
                        val no = entry.arguments?.getString("no") ?: return@composable
                        com.jmsocean.chat.ui.ItTicketScreen(no, onBack = { nav.popBackStack() })
                    }
                    // Visitors: my visitors / approvals / today, book a visit, one visit
                    composable("visitors") {
                        com.jmsocean.chat.ui.VisitorsScreen(onBack = { nav.popBackStack() }, onOpen = { no -> nav.navigate("visitors/v/$no") },
                            onBook = { nav.navigate("visitors/new") })
                    }
                    composable("visitors/new") {
                        com.jmsocean.chat.ui.VisitBookScreen(onBack = { nav.popBackStack() },
                            onDone = { no -> nav.navigate("visitors/v/$no") { popUpTo("visitors") } })
                    }
                    composable("visitors/v/{no}") { entry ->
                        val no = entry.arguments?.getString("no") ?: return@composable
                        com.jmsocean.chat.ui.VisitScreen(no, onBack = { nav.popBackStack() })
                    }
                    // My HR: KRA checklist, goals, appraisal, my record; managers also see their team
                    composable("myhr") {
                        com.jmsocean.chat.ui.MyHrScreen(onBack = { nav.popBackStack() },
                            onMember = { id, name -> nav.navigate("myhr/m/$id/${android.net.Uri.encode(name)}") })
                    }
                    composable("myhr/m/{id}/{name}") { entry ->
                        val id = entry.arguments?.getString("id")?.toIntOrNull() ?: return@composable
                        com.jmsocean.chat.ui.HrMemberScreen(id, entry.arguments?.getString("name") ?: "Team member", onBack = { nav.popBackStack() })
                    }
                    composable("tasks") {
                        com.jmsocean.chat.ui.TasksScreen(onBack = { nav.popBackStack() }, onOpen = { id -> nav.navigate("chat/$id") })
                    }
                    composable("starred") {
                        StarredScreen(onBack = { nav.popBackStack() }, onOpen = { id -> nav.navigate("chat/$id") })
                    }
                    composable("profile") {
                        ProfileScreen(
                            onBack = { nav.popBackStack() }, onSignOut = { signOut(nav) }, onNameRequests = { nav.navigate("names") },
                            onAccountDeleted = { signOut(nav, server = false) }
                        )
                    }
                    composable("names") { com.jmsocean.chat.ui.NameRequestsScreen(onBack = { nav.popBackStack() }) }
                }
                } // CompositionLocalProvider
                } // Box
                } // Column (call bar + screens)

                val locked by com.jmsocean.chat.data.AppLock.locked.collectAsState()
                if (locked && Session.signedIn) {
                    androidx.activity.compose.BackHandler { moveTaskToBack(true) }
                    com.jmsocean.chat.ui.LockScreen(
                        mode = "unlock",
                        onDone = {},
                        onSignOut = { com.jmsocean.chat.data.AppLock.disable(); signOut(nav) }
                    )
                }

                com.jmsocean.chat.ui.BrandSplash()

                update?.let { v ->
                    AlertDialog(
                        onDismissRequest = { if (!updating) update = null },
                        title = { Text("Update available") },
                        text = { Text("JMS Chat ${v.versionName} is ready." + if (v.notes.isNotBlank()) "\n\n${v.notes}" else "") },
                        confirmButton = {
                            TextButton(enabled = !updating, onClick = {
                                updating = true
                                scope.launch {
                                    val apk = Updater.download(this@MainActivity, v)
                                    updating = false
                                    if (apk != null) {
                                        update = null
                                        Updater.install(this@MainActivity, apk)
                                    } else Toast.makeText(this@MainActivity, "Download failed. Try again later.", Toast.LENGTH_LONG).show()
                                }
                            }) { Text(if (updating) "Downloading…" else "Update") }
                        },
                        dismissButton = { if (!updating) TextButton(onClick = { update = null }) { Text("Later") } }
                    )
                }

                if (playUpdate && !playRestart) {
                    AlertDialog(
                        onDismissRequest = { PlayUpdate.later() },
                        title = { Text("Update available") },
                        text = { Text("A new version of JMS Chat is available on Google Play with new features and fixes. It downloads in the background while you keep chatting.") },
                        confirmButton = {
                            TextButton(onClick = {
                                if (!PlayUpdate.start(playUpdateSheet))
                                    Toast.makeText(this@MainActivity, "Open Play Store to update JMS Chat.", Toast.LENGTH_LONG).show()
                            }) { Text("Update") }
                        },
                        dismissButton = { TextButton(onClick = { PlayUpdate.later() }) { Text("Later") } }
                    )
                }
                if (playRestart) {
                    AlertDialog(
                        onDismissRequest = { PlayUpdate.laterRestart() },
                        title = { Text("Update ready") },
                        text = { Text("The new version of JMS Chat has downloaded. Restart the app to finish (takes a few seconds).") },
                        confirmButton = {
                            TextButton(onClick = {
                                PlayUpdate.complete {
                                    Toast.makeText(this@MainActivity, "Could not finish the update. Open Play Store and update JMS Chat there.", Toast.LENGTH_LONG).show()
                                }
                            }) { Text("Restart") }
                        },
                        dismissButton = { TextButton(onClick = { PlayUpdate.laterRestart() }) { Text("Later") } }
                    )
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // Play build: is there a newer version / a downloaded one waiting for Restart?
        lifecycleScope.launch { PlayUpdate.refresh(this@MainActivity) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.getStringExtra(Notifier.EXTRA_CONV)?.let { openFromIntent.value = it }
    }

    /** server = false: the account was just deleted, its token no longer works; only clear this phone. */
    private fun signOut(nav: NavHostController, server: Boolean = true) {
        lifecycleScope.launch {
            if (server) {
                Push.unregister()
                Api.logout()
            }
            Live.stop()
            Session.clear()
            com.jmsocean.chat.data.AppLock.disable()
            Notifier.clearAll(this@MainActivity)
            nav.navigate("login") { popUpTo(0) }
        }
    }
}
