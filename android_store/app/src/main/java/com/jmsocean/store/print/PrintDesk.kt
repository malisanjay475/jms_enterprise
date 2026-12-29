package com.jmsocean.store.print

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.jmsocean.store.data.Label
import com.jmsocean.store.data.LabelLine
import com.jmsocean.store.data.Session
import com.jmsocean.store.data.StoreRepo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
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
    /** Labels that have their number now. They are printed with it, also when it is tried again. */
    var made by mutableStateOf<List<Label>>(emptyList()); private set
    var sent by mutableIntStateOf(0); private set
    var working by mutableStateOf(false); private set
    var text by mutableStateOf(""); private set
    var error by mutableStateOf<String?>(null); private set
    var finished by mutableStateOf(false); private set
    private var job: Job? = null

    val total get() = rows.sumOf { it.count }

    /** False while labels are still being printed. */
    fun open(list: List<PrintRow>): Boolean {
        if (working) return false
        rows.clear(); rows.addAll(list)
        preview = null; made = emptyList(); sent = 0; text = ""; error = null; finished = false
        return true
    }

    suspend fun loadPreview() {
        val r = rows.firstOrNull { it.count > 0 } ?: rows.firstOrNull() ?: return
        val f = repo.factory.value ?: return
        try { preview = repo.labels(f.id, listOf(LabelLine(r.item, r.from.move, 1)), preview = true).firstOrNull(); if (!working) error = null } catch (e: Exception) { if (e is CancellationException) throw e; error = e.message }
    }

    /** Numbers the labels on the server and prints them; after a stop it goes on with the rest. */
    fun print() = run { p -> LabelPrinter.print(ctx, p, made.drop(sent), offset(sent)) ; sent = made.size; finished = true }

    /** Only for a label that did not come out of the printer. */
    fun again(l: Label) = run { p -> LabelPrinter.print(ctx, p, listOf(l)) { _, t -> text = t } }

    /** Through Android printing, for a printer that is not a TSC. */
    fun printWithAndroid(activity: Context) {
        if (working) return
        job = scope.launch { guard { number(); AndroidPrint.print(activity, made); finished = true; sent = made.size } }
    }

    fun stop() { job?.cancel() }

    private fun offset(before: Int): (Int, String) -> Unit = { n, t -> sent = before + n; text = t }
    private suspend fun number() {
        if (made.isNotEmpty()) return
        val f = repo.factory.value ?: return
        text = "Getting label numbers"
        made = repo.labels(f.id, rows.filter { it.count > 0 }.map { LabelLine(it.item, it.from.move, it.count) }, preview = false)
    }
    private fun run(block: suspend (PrinterSettings) -> Unit) {
        if (working) return
        val p = session.printer
        if (!p.ready) { error = "Set up the label printer first."; return }
        job = scope.launch { guard { number(); text = "Connecting to the printer"; block(p) } }
    }
    private suspend fun guard(block: suspend () -> Unit) {
        working = true; error = null
        try { block() } catch (e: CancellationException) { error = "Stopped. Labels already sent can still come out."; throw e } catch (e: Exception) { error = e.message ?: "Printing failed." } finally { working = false; text = "" }
    }
}
