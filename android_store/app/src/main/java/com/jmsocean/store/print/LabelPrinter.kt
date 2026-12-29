package com.jmsocean.store.print

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.jmsocean.store.data.Label
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import kotlin.coroutines.coroutineContext

/** Printing stopped after [sent] labels went to the printer. */
class PrintStopped(message: String, val sent: Int) : Exception(message)
/** Trouble with the printer in words for the person. */
class PrinterError(message: String) : IOException(message)

data class FoundPrinter(val host: String, val model: String)

/**
 * Prints straight from the phone to a TSC printer on the same Wi-Fi (raw TCP, port 9100).
 * No computer and no driver is needed, and it works for the main server and for a factory server.
 */
object LabelPrinter {
    private const val LOST = "The connection to the printer was lost."

    /** On a Wi-Fi without internet Android sends traffic over mobile data: bind to the Wi-Fi. */
    private fun socket(ctx: Context): Socket {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        @Suppress("DEPRECATION")
        val wifi = cm?.allNetworks?.firstOrNull { n ->
            cm.getNetworkCapabilities(n)?.let { it.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || it.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) } == true
        }
        return runCatching { wifi?.socketFactory?.createSocket() }.getOrNull() ?: Socket()
    }

    private fun open(ctx: Context, host: String, port: Int, ms: Int = 5000): Socket {
        val s = socket(ctx)
        try { s.connect(InetSocketAddress(host, port), ms) } catch (e: Exception) {
            runCatching { s.close() }
            throw PrinterError("The printer $host does not answer. Is it on, and is the phone on the same Wi-Fi?")
        }
        s.tcpNoDelay = true
        return s
    }

    /** The state byte, or null when the printer does not answer in time. */
    private fun ask(s: Socket, ms: Int = 2000): Int? {
        while (s.getInputStream().available() > 0) s.getInputStream().read()
        s.getOutputStream().apply { write(Tspl.ASK_STATE); flush() }
        s.soTimeout = ms
        return try { s.getInputStream().read().takeIf { it >= 0 } ?: throw PrinterError(LOST) } catch (_: SocketTimeoutException) { null }
    }

    suspend fun state(ctx: Context, p: PrinterSettings): Tspl.State = withContext(Dispatchers.IO) {
        open(ctx, p.host, p.port, 4000).use { s -> ask(s)?.let(Tspl::state) ?: Tspl.State("Connected", false, true) }
    }

    /**
     * Prints the labels one after the other. [onState] hears how many were sent and what the printer
     * says; when labels run out it waits, and goes on by itself after a new roll is in.
     */
    suspend fun print(ctx: Context, p: PrinterSettings, labels: List<Label>, onState: (sent: Int, text: String) -> Unit) = withContext(Dispatchers.IO) {
        var sent = 0
        try {
            open(ctx, p.host, p.port).use { s ->
                val first = ask(s)
                val st = first?.let(Tspl::state)
                if (st != null && st.trouble) throw PrinterError("${st.text}.")
                val out = s.getOutputStream()
                out.write(Tspl.setup(p))
                for (l in labels) {
                    coroutineContext.ensureActive()
                    val data = Tspl.label(LabelArt.bitmap(l, p.dots), p)
                    out.write(data); out.flush()
                    sent += 1
                    onState(sent, "Printing")
                    if (first != null) wait(s, untilIdle = false) { onState(sent, it) } else delay(300)
                }
                if (first != null) wait(s, untilIdle = true) { onState(sent, it) } else delay(1500)
            }
        } catch (e: IOException) { throw PrintStopped((e as? PrinterError)?.message ?: LOST, sent) }
    }

    /** Waits while the printer has trouble (and, at the end, until it stands still). */
    private suspend fun wait(s: Socket, untilIdle: Boolean, say: (String) -> Unit) {
        var heard = System.currentTimeMillis()
        var idle = 0
        while (true) {
            coroutineContext.ensureActive()
            val b = ask(s)
            if (b == null) {
                if (System.currentTimeMillis() - heard > 45_000) throw PrinterError("The printer stopped answering.")
                continue
            }
            heard = System.currentTimeMillis()
            val st = Tspl.state(b)
            say(st.text)
            idle = if (st.idle) idle + 1 else 0
            if (if (untilIdle) idle >= 2 else !st.trouble) return
            delay(400)
        }
    }

    /** Lets the printer measure the space between the labels: needed after another kind of roll was in. */
    suspend fun measure(ctx: Context, p: PrinterSettings) = withContext(Dispatchers.IO) {
        open(ctx, p.host, p.port).use { s -> s.getOutputStream().apply { write(Tspl.measure(p)); flush() }; delay(1000) }
    }

    /** Looks at every address of the phone's own network for a printer. */
    suspend fun find(ctx: Context): List<FoundPrinter> = withContext(Dispatchers.IO) {
        val mine = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }.filterIsInstance<Inet4Address>().filter { it.isSiteLocalAddress }.map { it.hostAddress.orEmpty().substringBeforeLast('.') }.distinct().take(3)
        val gate = Semaphore(48)
        coroutineScope {
            mine.flatMap { net -> (1..254).map { "$net.$it" } }.map { host ->
                async { gate.withPermit { runCatching { open(ctx, host, 9100, 700).use { s -> FoundPrinter(host, model(s)) } }.getOrNull() } }
            }.awaitAll().filterNotNull()
        }
    }

    /** "MH341" from a TSC printer, empty for another printer. */
    private fun model(s: Socket): String = runCatching {
        s.getOutputStream().apply { write("~!T\r\n".toByteArray()); flush() }
        s.soTimeout = 900
        val b = ByteArray(64)
        val n = s.getInputStream().read(b)
        if (n <= 0) "" else String(b, 0, n, Charsets.US_ASCII).filter { it.isLetterOrDigit() || it in "- _." }.trim()
    }.getOrDefault("")

    /** Only an address inside a factory network: labels never go to the internet. */
    fun cleanHost(v: String): String? {
        val o = v.trim().split(".").map { it.toIntOrNull() ?: return null }
        if (o.size != 4 || o.any { it !in 0..255 }) return null
        return v.trim().takeIf { o[0] == 10 || (o[0] == 172 && o[1] in 16..31) || (o[0] == 192 && o[1] == 168) }
    }
}
