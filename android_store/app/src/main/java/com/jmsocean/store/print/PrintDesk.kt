package com.jmsocean.store.print

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.jmsocean.store.data.Label
import com.jmsocean.store.data.FactoryPrinterAnswer
import com.jmsocean.store.data.LabelLine
import com.jmsocean.store.data.Offline
import com.jmsocean.store.data.ServerError
import com.jmsocean.store.data.Session
import com.jmsocean.store.data.StoreRepo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What a label is printed for: an inward entry, or stock without one. */
data class PrintFrom(val move: Int?, val text: String)

class PrintRow(val item: Int, val code: String, val name: String, val choices: List<PrintFrom>) {
    var from by mutableStateOf(choices.first())
    var count by mutableIntStateOf(1)
}

/** The labels being chosen and printed. Lives as long as the app, so printing goes on in the background. */
class PrintDesk(private val ctx: Context, private val repo: StoreRepo, private val session: Session, private val scope: CoroutineScope) {
    companion object { const val MAX = 200 }

    val rows = mutableStateListOf<PrintRow>()
    var preview by mutableStateOf<Label?>(null); private set
    /** The party on the labels: null = as on the entry or the item, blank = none (a transfer). */
    var vendor by mutableStateOf<String?>(null)
    /** Labels that have their number now. They are printed with it, also when it is tried again. */
    var made by mutableStateOf<List<Label>>(emptyList()); private set
    var sent by mutableIntStateOf(0); private set
    var working by mutableStateOf(false); private set
    var text by mutableStateOf(""); private set
    var error by mutableStateOf<String?>(null); private set
    var finished by mutableStateOf(false); private set
    /** The printer of the factory. The factory server prints on it, so this phone needs no printer of its own. */
    var shared by mutableStateOf<FactoryPrinterAnswer?>(null); private set
    /** The server has said whether the factory has a printer. */
    var asked by mutableStateOf(false); private set
    val host get() = shared?.printer?.host ?: session.printer.host
    val ready get() = host.isNotBlank()
    private var job: Job? = null
    /** The factory server is printing. It is asked to stop, and then waited for. */
    private var onServer = false
    var stopping by mutableStateOf(false); private set

    val total get() = rows.sumOf { it.count }

    /** False while labels are still being printed. */
    fun open(list: List<PrintRow>): Boolean {
        if (working) return false
        rows.clear(); rows.addAll(list)
        preview = null; vendor = null; made = emptyList(); sent = 0; text = ""; error = null; finished = false
        return true
    }

    suspend fun findShared() {
        try { shared = repo.factoryPrinter(); asked = true } catch (e: Exception) { if (e is CancellationException) throw e; asked = true } // the known one stays
    }

    suspend fun loadPreview() {
        val r = rows.firstOrNull { it.count > 0 } ?: rows.firstOrNull() ?: return
        val f = repo.factory.value ?: return
        try { preview = repo.labels(f.id, listOf(LabelLine(r.item, r.from.move, 1, vendor)), preview = true).firstOrNull(); if (!working) error = null } catch (e: Exception) { if (e is CancellationException) throw e; error = e.message }
    }

    /** Numbers the labels on the server and prints them; after a stop it goes on with the rest. */
    fun print() = run { send(made.drop(sent), offset(sent)); sent = made.size; finished = true }

    /** Only for a label that did not come out of the printer. */
    fun again(l: Label) = run { send(listOf(l)) { _, t -> text = t } }

    /** Through Android printing, for a printer that is not a TSC. */
    fun printWithAndroid(activity: Context) {
        if (working) return
        job = scope.launch { guard { number(); AndroidPrint.print(activity, made); finished = true; sent = made.size } }
    }

    fun stop() { if (onServer) { stopping = true; text = "Stopping" } else job?.cancel() }

    private fun offset(before: Int): (Int, String) -> Unit = { n, t -> sent = before + n; text = t }
    private suspend fun number() {
        if (made.isNotEmpty()) return
        val f = repo.factory.value ?: return
        text = "Getting label numbers"
        made = repo.labels(f.id, rows.filter { it.count > 0 }.map { LabelLine(it.item, it.from.move, it.count, vendor) }, preview = false)
    }
    private fun run(block: suspend () -> Unit) {
        if (working) return
        if (!ready) { error = "Set up the label printer first."; return }
        job = scope.launch { guard { number(); text = "Connecting to the printer"; block() } }
    }
    private suspend fun send(labels: List<Label>, onState: (Int, String) -> Unit) {
        if (shared == null) LabelPrinter.print(ctx, session.printer, labels, onState) else sendToServer(labels, onState)
    }

    /** The factory server has one line for all phones and PCs; here only its progress is shown. After Stop it says how many came out, so the rest is known. */
    private suspend fun sendToServer(labels: List<Label>, onState: (Int, String) -> Unit) {
        val f = repo.factory.value ?: return
        val look = "Look which labels came out before you print again."
        stopping = false; onServer = true
        try {
            var j = try { repo.printOnServer(f.id, labels.map { it.label_no }) } catch (_: Offline) { throw PrinterError("No answer from the server. $look") }
            var lost = 0
            while (!j.done) {
                onState(j.printed, if (stopping) "Stopping" else j.text)
                if (!stopping || lost > 0) delay(700)
                try { j = if (stopping) repo.stopPrint(j.id).also { if (!it.done) delay(300) } else repo.printState(j.id); lost = 0 } catch (_: Offline) { if (++lost > 4) throw PrinterError("No answer from the server while printing. $look") } catch (e: ServerError) { throw PrinterError(e.message.orEmpty()) }
            }
            onState(j.printed, "Printing")
            if (j.error.isNotEmpty()) throw PrinterError("${j.error.trimEnd('.')}.")
        } finally { onServer = false; stopping = false }
    }
    private suspend fun guard(block: suspend () -> Unit) {
        working = true; error = null
        try { block() } catch (e: CancellationException) { error = "Stopped. Labels already sent can still come out."; throw e } catch (e: Exception) { error = e.message ?: "Printing failed." } finally { working = false; text = "" }
    }
}
