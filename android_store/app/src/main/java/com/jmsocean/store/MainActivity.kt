package com.jmsocean.store

import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.jmsocean.store.data.*
import com.jmsocean.store.scan.Newland
import com.jmsocean.store.scan.ScanKeys
import com.jmsocean.store.scan.ScanMessages
import com.jmsocean.store.scan.Scanner
import com.jmsocean.store.ui.*
import com.jmsocean.store.ui.theme.StoreTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val keys = ScanKeys(Scanner::got) { super.dispatchKeyEvent(it) }
    // not under an open window of the app: what is being entered there must not disappear
    private val messages = ScanMessages { if (hasWindowFocus()) Scanner.got(it) else { Scanner.looking.value = false; Scanner.said.value = it.trim() } }

    @android.annotation.SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = keys.key(event) || super.dispatchKeyEvent(event)
    override fun onStart() { super.onStart(); messages.start(this) }
    override fun onResume() { super.onResume(); Newland.sendToApp(this) }
    override fun onPause() { Newland.typeAgain(this); Scanner.looking.value = false; super.onPause() }
    override fun onStop() { unregisterReceiver(messages); super.onStop() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { StoreTheme { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { Root() } } }
    }
}

@Composable
private fun Root() {
    val app = StoreApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var inside by remember { mutableStateOf(app.session.loggedIn) }
    var note by remember { mutableStateOf<String?>(null) }
    val update by UpdateManager.state.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) { app.repo.expired.collect { if (inside) { app.repo.expire(); note = "Your login has expired. Please log in again."; inside = false } } }
    // every time the app comes to the front the stock is read again
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { scope.launch { if (inside) app.repo.refresh() }; scope.launch { if (Servers.selected != null) UpdateManager.check() } }

    // and while it stays in front the numbers follow what others enter
    if (inside) WhileInFront { while (true) { delay(FOLLOW_MS); app.repo.follow() } }

    if (!inside) { LoginScreen(note) { note = null; inside = true; scope.launch { app.repo.refresh() } }; return }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) { Main({ app.repo.logout(); note = null; inside = false }) }
        UpdateBar(update, { app.scope.launch { UpdateManager.install(ctx.applicationContext) } }, UpdateManager::later)
    }
}

@Composable
private fun Main(onLogout: () -> Unit) {
    val app = StoreApp.instance
    val c = rememberNavController()
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val me by app.repo.me.collectAsStateWithLifecycle()
    val factory by app.repo.factory.collectAsStateWithLifecycle()
    val update by UpdateManager.state.collectAsStateWithLifecycle()
    val items = remember { ItemsFilter() }
    val entries = remember { EntriesFilter() }
    val all = remember { AllFilter() }
    var sheet by remember { mutableStateOf(false) }
    var switching by remember { mutableStateOf(false) }
    val route = c.currentBackStackEntryAsState().value?.destination?.route
    LaunchedEffect(Unit) { NetworkWatcher.onNetworkBack(this) { if (app.repo.stock.value.error != null) scope.launch { app.repo.refresh() } } }

    fun top(r: String) = c.navigate(r) { popUpTo("home") { saveState = true }; launchSingleTop = true; restoreState = true }
    val nav = remember(c) {
        object : Nav {
            override fun back() { if (!c.popBackStack()) top("home") }
            override fun item(id: Int, label: String) = c.navigate("item/$id?label=$label") { launchSingleTop = true }
            override fun entry(kind: Kind) = c.navigate("entry/${kind.name}") { launchSingleTop = true }
            override fun items(state: StockState?) { items.q = ""; items.state = state; top("items") }
            override fun allStock() { all.q = ""; all.loc = ""; c.navigate("all") { launchSingleTop = true } }
            override fun locations() = c.navigate("locations") { launchSingleTop = true }
            override fun labels() = c.navigate("labels") { launchSingleTop = true }
            override fun printer() = c.navigate("printer") { launchSingleTop = true }
            override fun me() { sheet = true }
        }
    }
    val list = me?.factories.orEmpty()
    if (list.isNotEmpty() && (factory == null || switching)) {
        FactoryScreen(list) { f -> switching = false; app.repo.choose(f); scope.launch { app.repo.refresh() } }
        return
    }

    var scanNote by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(scanNote) { if (scanNote != null) { delay(5000); scanNote = null } }
    /** The built-in scanner works on every screen: on a list the item is added, everywhere else it opens. */
    suspend fun scanned(text: String) {
        val scan = Scan.read(text)
        scanNote = null
        var x = app.repo.stock.value.of(scan)
        if (x == null) { app.repo.refresh(); x = app.repo.stock.value.of(scan) } // perhaps it was added a moment ago
        if (x == null) { SaveFeedback.error(ctx); scanNote = app.repo.stock.value.error ?: "${scan.item.take(40)} is not in the item master."; return }
        val at = c.currentBackStackEntry
        val on = at?.destination?.route.orEmpty()
        val kind = if (on == "entry/{type}" || on == "pick/{type}") Kind.valueOf(at?.arguments?.getString("type") ?: "IN") else null
        if (kind != null && app.repo.drafts.getValue(kind).locked) { SaveFeedback.error(ctx); scanNote = "First finish saving this list."; return }
        SaveFeedback.success(ctx)
        if (on.startsWith("item/") || on.startsWith("pick/")) c.popBackStack()
        if (kind != null) app.put(kind, x, true, scan.label) else nav.item(x.id, scan.label)
    }
    LaunchedEffect(Unit) { Scanner.codes.collect { scanned(it) } }
    val looking by Scanner.looking.collectAsStateWithLifecycle()
    LaunchedEffect(looking) {
        if (looking) { scanNote = null; delay(Newland.SECONDS * 1000L + 2000); Scanner.looking.value = false; scanNote = "The scanner did not answer. Press the scanner button at the side of the phone." }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background, contentWindowInsets = WindowInsets(0),
        bottomBar = {
            if (route in setOf("home", "items", "entries")) NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                NavigationBarItem(route == "home", { top("home") }, { Icon(Icons.Default.Home, null) }, label = { Text("Home") })
                NavigationBarItem(route == "items", { top("items") }, { Icon(Icons.Default.Inventory2, null) }, label = { Text("Items") })
                NavigationBarItem(route == "entries", { top("entries") }, { Icon(Icons.AutoMirrored.Filled.List, null) }, label = { Text("Entries") })
            }
        }
    ) { pad ->
        Column(Modifier.fillMaxSize().padding(bottom = pad.calculateBottomPadding())) {
            Box(Modifier.weight(1f)) {
            NavHost(c, "home") {
                composable("home") { HomeScreen(nav) }
                composable("items") { ItemsScreen(nav, items) }
                composable("entries") { EntriesScreen(nav, entries) }
                composable("item/{id}?label={label}") { e -> ItemScreen(nav, e.arguments?.getString("id")?.toIntOrNull() ?: 0, e.arguments?.getString("label").orEmpty()) }
                composable("entry/{type}") { e ->
                    val kind = Kind.valueOf(e.arguments?.getString("type") ?: "IN")
                    EntryScreen(nav, kind) { c.navigate("pick/${kind.name}") }
                }
                composable("pick/{type}") { e ->
                    val kind = Kind.valueOf(e.arguments?.getString("type") ?: "IN")
                    ItemsScreen(nav, remember { ItemsFilter() }, "Choose an item") { x -> app.put(kind, x, false, ""); c.popBackStack() }
                }
                composable("all") { AllStockScreen(nav, all) }
                composable("locations") { LocationsScreen(nav) { loc -> nav.allStock(); all.loc = loc } }
                composable("labels") { LabelsScreen(nav) }
                composable("printer") { PrinterScreen(nav) }
            }
            }
            scanNote?.let { NoticePanel(Notice(false, it), Modifier.padding(12.dp).navigationBarsPadding()) }
        }
    }
    if (sheet) MeSheet(update, list.size > 1, { sheet = false; switching = true }, { sheet = false; nav.printer() }, { sheet = false; nav.locations() }, { scope.launch { UpdateManager.check(byHand = true) } }, { sheet = false; onLogout() }, { sheet = false })
}
