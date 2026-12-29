package com.jmsocean.store.print

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.jmsocean.store.data.Label
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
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
    @Suppress("DEPRECATION")
    private fun wifi(ctx: Context): Network? {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        return cm?.allNetworks?.firstOrNull { n ->
            cm.getNetworkCapabilities(n)?.let { it.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || it.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) } == true
        }
    }
    private fun socket(ctx: Context): Socket = runCatching { wifi(ctx)?.socketFactory?.createSocket() }.getOrNull() ?: Socket()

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

    /** A label printer that is there but takes no connection is still at the job before: wait a little. */
    private fun reopen(ctx: Context, p: PrinterSettings): Socket {
        repeat(4) { try { return open(ctx, p.host, p.port, 3000) } catch (_: PrinterError) { Thread.sleep(1000) } }
        throw PrinterError("The printer ${p.host} is busy with other labels. Try again in a moment.")
    }

    /**
     * Opens the printer and asks its state. An office printer prints whatever it is sent on paper, so a
     * printer with another name gets nothing, and one that does not answer the state question gets no label.
     */
    private fun connect(ctx: Context, p: PrinterSettings): Pair<Socket, Tspl.State> {
        val name = names(ctx, listOf(p.host))[p.host]
        if (name != null && !isLabelPrinter(name)) throw PrinterError("${p.host} is not a TSC label printer. Nothing was sent to it.")
        val s = if (name == null) open(ctx, p.host, p.port) else reopen(ctx, p)
        try {
            repeat(if (name != null) 3 else 1) { ask(s)?.let { return s to Tspl.state(it) } }
            throw PrinterError("${p.host} does not answer like a TSC label printer. No label was sent to it.")
        } catch (e: Exception) { runCatching { s.close() }; throw e }
    }

    suspend fun state(ctx: Context, p: PrinterSettings): Tspl.State = withContext(Dispatchers.IO) {
        connect(ctx, p).let { (s, st) -> s.close(); st }
    }

    /**
     * Prints the labels one after the other. [onState] hears how many were sent and what the printer
     * says; when labels run out it waits, and goes on by itself after a new roll is in.
     */
    suspend fun print(ctx: Context, p: PrinterSettings, labels: List<Label>, onState: (sent: Int, text: String) -> Unit) = withContext(Dispatchers.IO) {
        var sent = 0
        try {
            val (socket, st) = connect(ctx, p)
            socket.use { s ->
                if (st.trouble) throw PrinterError("${st.text}.")
                if (!st.idle) wait(s, untilIdle = true) { onState(0, it) } // labels of someone else
                val out = s.getOutputStream()
                out.write(Tspl.setup(p))
                for (l in labels) {
                    coroutineContext.ensureActive()
                    val data = Tspl.label(LabelArt.bitmap(l, p.dots), p)
                    out.write(data); out.flush()
                    sent += 1
                    onState(sent, "Printing")
                    wait(s, untilIdle = false) { onState(sent, it) }
                }
                wait(s, untilIdle = true) { onState(sent, it) }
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
        connect(ctx, p).first.use { s -> s.getOutputStream().apply { write(Tspl.measure(p)); flush() }; delay(1000) }
    }

    /**
     * Asks every address of the phone's own network for its name. No print connection is opened: a label
     * printer takes one at a time, so that would disturb a printer that is at work.
     */
    suspend fun find(ctx: Context): List<FoundPrinter> = withContext(Dispatchers.IO) {
        val mine = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }.filterIsInstance<Inet4Address>().filter { it.isSiteLocalAddress }.map { it.hostAddress.orEmpty().substringBeforeLast('.') }.distinct().take(3)
        names(ctx, mine.flatMap { net -> (1..254).map { "$net.$it" } }).filterValues(::isLabelPrinter)
            .map { (host, name) -> FoundPrinter(host, name.substringBefore(" Version")) }.sortedBy { it.host.substringAfterLast('.').toInt() }
    }

    // SNMP "get sysDescr", community public: the only question that no printer prints on paper
    private val ASK_NAME = "302902010004067075626c6963a01c02040a0b0c0d020100020100300e300c06082b060102010101000500".chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    private val NAME_AT = ASK_NAME.copyOfRange(ASK_NAME.size - 12, ASK_NAME.size - 2)
    internal var namePort = 161

    fun isLabelPrinter(name: String) = Regex("\\b(EZD|TSC)\\b", RegexOption.IGNORE_CASE).containsMatchIn(name)

    /** What printers call themselves. Asked up to 3 times: a label printer misses a question right after a connection. */
    private fun names(ctx: Context, hosts: List<String>): Map<String, String> {
        val names = mutableMapOf<String, String>()
        runCatching {
            DatagramSocket().use { s ->
                wifi(ctx)?.let { n -> runCatching { n.bindSocket(s) } }
                val start = System.nanoTime()
                fun ms() = (System.nanoTime() - start) / 1_000_000
                for (round in 1..3) {
                    for (h in hosts - names.keys) runCatching { s.send(DatagramPacket(ASK_NAME, ASK_NAME.size, InetAddress.getByName(h), namePort)) }
                    while (names.size < hosts.size) {
                        val left = round * 900 - ms()
                        if (left <= 0) break
                        s.soTimeout = left.toInt()
                        val d = DatagramPacket(ByteArray(1500), 1500)
                        try { s.receive(d) } catch (_: IOException) { continue }
                        val from = d.address.hostAddress.orEmpty()
                        if (from in hosts) readName(d.data, d.length)?.let { names[from] = it }
                    }
                }
            }
        }
        return names
    }

    /** The text after the number that was asked for, or null when this is not the answer. */
    internal fun readName(b: ByteArray, size: Int): String? {
        val at = (0..size - NAME_AT.size - 2).firstOrNull { i -> NAME_AT.indices.all { b[i + it] == NAME_AT[it] } } ?: return null
        val v = at + NAME_AT.size
        if (b[v].toInt() != 4) return null
        val len = b[v + 1].toInt() and 0xff
        val from = v + 2 + if (len >= 0x80) len and 0x7f else 0
        return if (from > size) null else String(b, from, size - from, Charsets.ISO_8859_1).replace(Regex("[^ -~]+"), " ").trim().take(60)
    }

    /** Only an address inside a factory network: labels never go to the internet. */
    fun cleanHost(v: String): String? {
        val o = v.trim().split(".").map { it.toIntOrNull() ?: return null }
        if (o.size != 4 || o.any { it !in 0..255 }) return null
        return v.trim().takeIf { o[0] == 10 || (o[0] == 172 && o[1] in 16..31) || (o[0] == 192 && o[1] == 168) }
    }
}
