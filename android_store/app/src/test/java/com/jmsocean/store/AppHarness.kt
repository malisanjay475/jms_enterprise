package com.jmsocean.store

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.os.SystemClock
import android.view.KeyCharacterMap
import android.view.KeyEvent
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.platform.ViewRootForTest
import androidx.test.core.app.ActivityScenario
import com.jmsocean.store.data.Server
import com.jmsocean.store.data.Network
import com.jmsocean.store.data.Servers
import com.jmsocean.store.scan.Scanner
import kotlinx.coroutines.job
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import java.io.File
import java.net.InetAddress
import java.time.Duration

/** List prefetching waits for a clock that stands still in Robolectric, and never ends. */
@Implements(className = "androidx.compose.foundation.lazy.layout.AndroidPrefetchScheduler", isInAndroidSdk = false)
class NoPrefetch {
    @Implementation fun run() = Unit
}

/** Drives the real app against [FakeStore] the way a store person does. Pictures go to build/screens. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w393dp-h851dp-420dpi", shadows = [NoPrefetch::class], instrumentedPackages = ["androidx.compose.foundation.lazy.layout"])
abstract class AppHarness {
    /**
     * Runs what the closed app still has waiting. Compose's own dispatcher outlives a test: if Robolectric throws away a message it
     * waits for, it never posts another one, and every later test in this process hangs at the first screen.
     */
    @get:Rule(order = -10) val drained = object : ExternalResource() {
        override fun after() {
            val end = System.currentTimeMillis() + 5_000
            do { Thread.sleep(10); shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(50)) }
            while (StoreApp.instance.scope.coroutineContext.job.children.any() && System.currentTimeMillis() < end)
        }
    }
    @get:Rule val rule = createEmptyComposeRule()
    protected val fake = FakeStore()
    protected lateinit var app: ActivityScenario<MainActivity>

    @Before fun start() {
        // a name with two addresses, of which only the first answers: after a lost answer OkHttp starts with the other one
        Servers.testUrl = fake.start().replace(Regex("//[^:/]+"), "//jms.test")
        Network.addresses = { listOf(InetAddress.getByName("127.0.0.1"), InetAddress.getByName("::1")) }
        Servers.select(Server.DUNGRA)
        Scanner.forget()
    }

    @After fun stop() {
        if (::app.isInitialized) app.close()
        fake.stop()
        Servers.testUrl = null
    }

    // ── helpers ──
    protected fun settle(ms: Long = 50) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(ms) // waits inside a screen (while typing) follow this clock
    }

    protected fun until(what: String, ok: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (true) {
            settle()
            if (runCatching(ok).getOrDefault(false)) return
            if (System.currentTimeMillis() > end) { shot("FAILED-" + what.filter { it.isLetterOrDigit() }.take(30)); throw AssertionError("Not seen: $what\n" + texts()) }
            Thread.sleep(10)
        }
    }

    protected fun texts() = rule.onAllNodes(SemanticsMatcher("text") { it.config.getOrNull(SemanticsProperties.Text) != null }).fetchSemanticsNodes()
        .joinToString(" | ") { n -> n.config[SemanticsProperties.Text].joinToString { it.text } }

    protected fun has(t: String) = rule.onAllNodes(hasText(t, substring = true)).fetchSemanticsNodes().isNotEmpty()
    protected fun see(t: String) = until(t) { has(t) }
    protected fun gone(t: String) = until("gone $t") { !has(t) }
    protected fun button(t: String): SemanticsNodeInteraction = rule.onAllNodes(hasText(t, substring = true) and hasClickAction()).onFirst()
    protected fun tap(t: String, scroll: Boolean = false) {
        until("button $t") { rule.onAllNodes(hasText(t, substring = true) and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
        val b = button(t)
        if (scroll) b.performScrollTo()
        b.assertIsEnabled().performClick()
        settle()
    }
    /** A bottom bar tab (its name can also be part of other text). */
    protected fun tab(name: String) {
        rule.onNode(hasText(name) and hasClickAction() and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)).performClick()
        settle()
    }
    protected fun field(label: String) = rule.onAllNodes(hasSetTextAction() and hasText(label, substring = true)).onFirst()

    protected fun shot(name: String) {
        settle(400)
        val nodes = rule.onAllNodes(isRoot())
        val views = nodes.fetchSemanticsNodes().map { (it.root as ViewRootForTest).view.rootView }.distinct()
        val base = views.first()
        val bmp = Bitmap.createBitmap(base.width, base.height, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        views.forEachIndexed { i, v ->
            if (i > 0) { c.drawColor(0x66000000); val at = IntArray(2); v.getLocationOnScreen(at); c.save(); c.translate(at[0].toFloat(), at[1].toFloat()) }
            v.draw(c)
            if (i > 0) c.restore()
        }
        val dir = File(System.getProperty("user.dir"), "build/screens").apply { mkdirs() }
        File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    protected fun open() {
        app = ActivityScenario.launch(MainActivity::class.java)
    }

    protected fun login() {
        open()
        see("Log in with your JMS username")
        field("Username").performTextReplacement("ramesh")
        field("Password").performTextReplacement("test")
        rule.onAllNodes(hasText("Log in") and hasClickAction()).onLast().performScrollTo().performClick()
    }

    protected fun loginReady() {
        login()
        see("Last 30 days")
    }

    /** Presses the scanner button on a label: the scanner types the code, [gap] ms between two keys, then Enter. */
    protected fun scan(code: String, gap: Long = 5, enter: Boolean = true) {
        app.onActivity { a ->
            var at = SystemClock.uptimeMillis()
            fun send(e: KeyEvent) { at += gap; a.dispatchKeyEvent(KeyEvent.changeTimeRepeat(e, at, 0)) }
            KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(code.toCharArray()).forEach(::send)
            if (enter) { send(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER)); send(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER)) }
        }
        settle(150)
    }
    protected fun scrollTo(t: String) = rule.onAllNodes(hasScrollToNodeAction()).onLast().performScrollToNode(hasText(t, substring = true))
}
