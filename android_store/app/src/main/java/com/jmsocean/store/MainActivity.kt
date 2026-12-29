package com.jmsocean.store

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.jmsocean.store.data.*
import com.jmsocean.store.ui.*
import com.jmsocean.store.ui.theme.StoreTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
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
            override fun scan(type: MoveType?) = c.navigate("scan?type=${type?.name.orEmpty()}") { launchSingleTop = true }
            override fun item(id: Int, label: String) = c.navigate("item/$id?label=$label") { launchSingleTop = true }
            override fun entry(type: MoveType) = c.navigate("entry/${type.name}") { launchSingleTop = true }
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

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background, contentWindowInsets = WindowInsets(0),
        bottomBar = {
            if (route in setOf("home", "items", "entries")) NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                NavigationBarItem(route == "home", { top("home") }, { Icon(Icons.Default.Home, null) }, label = { Text("Home") })
                NavigationBarItem(route == "items", { top("items") }, { Icon(Icons.Default.Inventory2, null) }, label = { Text("Items") })
                NavigationBarItem(false, { nav.scan() }, { Icon(Icons.Default.QrCodeScanner, null) }, label = { Text("Scan") })
                NavigationBarItem(route == "entries", { top("entries") }, { Icon(Icons.AutoMirrored.Filled.List, null) }, label = { Text("Entries") })
            }
        }
    ) { pad ->
        Box(Modifier.fillMaxSize().padding(bottom = pad.calculateBottomPadding())) {
            NavHost(c, "home") {
                composable("home") { HomeScreen(nav) }
                composable("items") { ItemsScreen(nav, items) }
                composable("entries") { EntriesScreen(nav, entries) }
                composable("scan?type={type}") { e ->
                    val type = e.arguments?.getString("type").orEmpty().let { t -> MoveType.entries.firstOrNull { it.name == t } }
                    ScanScreen(nav, type) { x, label ->
                        c.popBackStack()
                        if (type == null) nav.item(x.id, label) else app.put(type, x, true, label)
                    }
                }
                composable("item/{id}?label={label}") { e -> ItemScreen(nav, e.arguments?.getString("id")?.toIntOrNull() ?: 0, e.arguments?.getString("label").orEmpty()) }
                composable("entry/{type}") { e ->
                    val type = MoveType.valueOf(e.arguments?.getString("type") ?: "IN")
                    EntryScreen(nav, type) { c.navigate("pick/${type.name}") }
                }
                composable("pick/{type}") { e ->
                    val type = MoveType.valueOf(e.arguments?.getString("type") ?: "IN")
                    ItemsScreen(nav, remember { ItemsFilter() }, "Choose an item") { x -> app.put(type, x, false, ""); c.popBackStack() }
                }
                composable("all") { AllStockScreen(nav, all) }
                composable("locations") { LocationsScreen(nav) { loc -> nav.allStock(); all.loc = loc } }
                composable("labels") { LabelsScreen(nav) }
                composable("printer") { PrinterScreen(nav) }
            }
        }
    }
    if (sheet) MeSheet(update, list.size > 1, { sheet = false; switching = true }, { sheet = false; nav.printer() }, { sheet = false; nav.locations() }, { scope.launch { UpdateManager.check(byHand = true) } }, { sheet = false; onLogout() }, { sheet = false })
}
