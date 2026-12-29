package com.jmsocean.store.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.time.LocalDate
import java.util.UUID

/** One item of a list being entered. */
class DraftLine(val item: Int, val scanned: Boolean, val label: String = "") {
    val syncId: String = UUID.randomUUID().toString()
    var qty by mutableStateOf("")
    /** What was typed: usually the last 4 digits. Empty = no order. */
    var orNo by mutableStateOf("")
    var order by mutableStateOf<Order?>(null)
    var jobCard by mutableStateOf("")
    var orError by mutableStateOf<String?>(null)
    var looking by mutableStateOf(false)
}

data class Done(val slip: String, val items: Int)

/** An inward, outward or count being entered. */
class Draft(val type: MoveType) {
    val lines = mutableStateListOf<DraftLine>()
    var party by mutableStateOf("")
    /** A person chose the party; blank is a transfer. */
    var partySet by mutableStateOf(false)
    var challan by mutableStateOf("")
    var po by mutableStateOf("")
    var person by mutableStateOf("")
    var note by mutableStateOf("")
    var date: LocalDate by mutableStateOf(today())
    /** Sent, but no answer came: nothing may change until the server has said whether it is saved. */
    var unsure by mutableStateOf(false)
    var saving by mutableStateOf(false)
    var problem by mutableStateOf<String?>(null)
    /** The slip saved last, until the next item is added. */
    var done by mutableStateOf<Done?>(null)
    val locked get() = saving || unsure

    fun clear() {
        lines.clear(); party = ""; partySet = false; challan = ""; po = ""; person = ""; note = ""; date = today(); unsure = false; saving = false; problem = null; done = null
    }

    /** Adds the item (or finds its line) and returns the line. */
    fun add(x: Item, scanned: Boolean, label: String = "", prefix: String = ""): DraftLine {
        done = null
        problem = null
        // for an outward every label is its own line until its order is known
        val own = if (type == MoveType.OUT) label else ""
        lines.firstOrNull { it.item == x.id && (own.isEmpty() || it.label == own) }?.let { return it }
        val l = DraftLine(x.id, scanned, own)
        if (type == MoveType.IN) {
            // the outer and the inner box of one order come together: take the same order when the product uses this item
            val last = lines.firstOrNull()
            val o = last?.order
            if (o != null && x.used_for.any { codeKey(it.substringBefore(' ')) == codeKey(o.product_code) }) { l.orNo = o.or_jr_no.removePrefix(prefix); l.jobCard = last.jobCard }
            if (party.isBlank() && !partySet) party = x.vendor1
        }
        lines.add(0, l)
        return l
    }

    /** Stock of the item after this list; an item can be on two lines, for two orders. */
    fun after(x: Item): Double? {
        val q = lines.filter { it.item == x.id }.mapNotNull { readQty(it.qty) }
        if (q.isEmpty()) return null
        return round3(when (type) { MoveType.IN -> x.stock + q.sum(); MoveType.OUT -> x.stock - q.sum(); MoveType.COUNT -> q.sum() - x.stock })
    }
}
