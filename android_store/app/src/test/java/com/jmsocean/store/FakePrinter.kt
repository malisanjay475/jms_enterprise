package com.jmsocean.store

import java.io.ByteArrayOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** A TSC printer: answers the state question and turns every BITMAP it gets into dots again. */
class FakePrinter(name: String? = "TSC MH341", private val office: Boolean = false) {
    class Print(val setup: String, val wb: Int, val h: Int, val bits: ByteArray) {
        fun black(x: Int, y: Int) = (bits[y * wb + (x shr 3)].toInt() shr (7 - (x and 7))) and 1 == 0
    }
    val prints: MutableList<Print> = Collections.synchronizedList(mutableListOf())
    @Volatile var state = 0
    /** Cuts the connection after this many labels. */
    @Volatile var cutAfter = Int.MAX_VALUE
    private val s = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    val port get() = s.localPort
    /** Everything that came over the printer connection. */
    val got = AtomicInteger()
    private val snmp = DatagramSocket(0, InetAddress.getByName("127.0.0.1"))

    init {
        com.jmsocean.store.print.LabelPrinter.namePort = snmp.localPort
        thread(isDaemon = true) {
            while (!snmp.isClosed) try {
                val d = DatagramPacket(ByteArray(500), 500); snmp.receive(d)
                if (name != null) (d.data.copyOf(d.length - 2) + byteArrayOf(4, name.length.toByte()) + name.toByteArray()).let { snmp.send(DatagramPacket(it, it.size, d.socketAddress)) }
            } catch (_: SocketException) { }
        }
        thread(isDaemon = true) {
            while (!s.isClosed) try {
                s.accept().use { c ->
                    val i = c.getInputStream().buffered(); val o = c.getOutputStream()
                    var setup = ""
                    val line = ByteArrayOutputStream()
                    while (true) {
                        val b = i.read()
                        if (b < 0) break
                        got.incrementAndGet()
                        if (office) continue
                        if (b == 0x1b) { i.read(); i.read(); o.write(state); o.flush(); continue }
                        line.write(b)
                        val t = line.toString("ISO-8859-1")
                        val m = Regex("^BITMAP 0,0,(\\d+),(\\d+),0,$").find(t)
                        if (m != null) {
                            val (wb, h) = m.destructured
                            val bits = ByteArray(wb.toInt() * h.toInt()); var n = 0
                            while (n < bits.size) { val k = i.read(bits, n, bits.size - n); if (k < 0) break; n += k }
                            prints += Print(setup, wb.toInt(), h.toInt(), bits)
                            line.reset()
                        } else if (t.endsWith("\r\n")) {
                            if (t.trim() !in listOf("", "CLS") && !t.startsWith("PRINT")) setup += t
                            line.reset()
                            if (t.startsWith("PRINT") && prints.size >= cutAfter) { cutAfter = Int.MAX_VALUE; break }
                        }
                    }
                }
            } catch (_: SocketException) { }
        }
    }
    fun stop() { s.close(); snmp.close() }
}
