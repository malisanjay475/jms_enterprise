package com.jmsocean.store.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Job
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
    /** Location: null = not chosen yet, "" = the stock that has no location. */
    var loc by mutableStateOf<String?>(null)
    /** Chosen by hand: the location of the label does not change it any more. */
    var locByHand = false
    /** The server has said what the label stands for. Saving waits for it: the order must not get lost. */
    var labelRead by mutableStateOf(label.isEmpty())
    var lookup: Job? = null
}

/** A location that can be chosen, with the stock of the item in it. */
data class Spot(val id: String, val name: String, val qty: Double)

data class Done(val slip: String, val items: Int)

/** An inward, outward, reinward, scrap or count being entered. */
class Draft(val kind: Kind) {
    val type = kind.type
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
    fun add(x: Item, scanned: Boolean, label: String, prefix: String, s: StockList): DraftLine {
        done = null
        problem = null
        // but for an inward every label is its own line until its order is known
        val own = if (type == MoveType.OUT || kind == Kind.BACK) label else ""
        lines.firstOrNull { it.item == x.id && (own.isEmpty() || it.label == own) }?.let { return it }
        val l = DraftLine(x.id, scanned, own)
        if (kind == Kind.IN) {
            // the outer and the inner box of one order come together: take the same order when the product uses this item
            val last = lines.firstOrNull()
            val o = last?.order
            if (o != null && x.used_for.any { codeKey(it.substringBefore(' ')) == codeKey(o.product_code) }) { l.orNo = o.or_jr_no.removePrefix(prefix); l.jobCard = last.jobCard }
            if (party.isBlank() && !partySet) party = x.vendor1
        }
        l.loc = firstLoc(x, s)
        lines.add(0, l)
        return l
    }

    /** Where the item can go, or be taken from: id and text. Stock without a location can be issued, counted or moved, never added to. */
    fun places(x: Item, s: StockList): List<Spot> {
        val none = x.at("")
        val list = s.active.filter { type != MoveType.OUT || x.at(it.id) > 0 }.map { Spot(it.id, it.name, x.at(it.id)) }
        return if (type == MoveType.IN || none == 0.0) list else list + Spot("", NO_LOCATION, none)
    }

    /** The location a new line starts with. A count starts empty: the person says which rack was counted. */
    fun firstLoc(x: Item, s: StockList): String? {
        if (!s.located) return null
        val may = places(x, s)
        may.singleOrNull()?.let { return it.id }
        if (type == MoveType.COUNT) return null
        val most = may.filter { it.qty > 0 }.maxByOrNull { it.qty }?.id
        val usual = x.place_id?.takeIf { p -> may.any { it.id == p } }
        if (type == MoveType.OUT) return usual ?: most
        return usual ?: most ?: lines.firstNotNullOfOrNull { l -> l.loc?.takeIf { p -> may.any { it.id == p } } }
    }

    /** Stock now where line [l] goes. Null: its location is not chosen yet. */
    fun now(l: DraftLine, x: Item, s: StockList): Double? = if (!s.located) x.stock else l.loc?.let { x.at(it) }

    /** The same after this list; an item can be on two lines, for two orders. */
    fun after(l: DraftLine, x: Item, s: StockList): Double? {
        val now = now(l, x, s) ?: return null
        val q = lines.filter { it.item == x.id && (!s.located || it.loc == l.loc) }.mapNotNull { readQty(it.qty) }
        if (q.isEmpty()) return null
        return round3(when (type) { MoveType.IN -> now + q.sum(); MoveType.OUT -> now - q.sum(); MoveType.COUNT -> q.sum() - now })
    }
}
