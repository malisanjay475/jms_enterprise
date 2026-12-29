package com.jmsocean.store.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient

enum class MoveType(val label: String) { IN("Inward"), OUT("Outward"), COUNT("Stock count") }

const val BACK_FROM = "Reinward from "
const val SCRAPPED = "Damaged / scrap"
/** What a person enters. For the server goods that come back are an inward and scrap is an outward, told apart by the party. */
enum class Kind(val type: MoveType, val label: String, val qtyLabel: String) {
    IN(MoveType.IN, "Inward", "Quantity in"), OUT(MoveType.OUT, "Outward", "Quantity out"), BACK(MoveType.IN, "Reinward", "Quantity back"),
    SCRAP(MoveType.OUT, "Scrap", "Quantity scrapped"), COUNT(MoveType.COUNT, "Stock count", "Counted")
}

@Serializable data class Rights(val view: Boolean = false, val inward: Boolean = false, val outward: Boolean = false, val adjust: Boolean = false, val master: Boolean = false, val location: Boolean = false) {
    fun may(t: MoveType) = when (t) { MoveType.IN -> inward; MoveType.OUT -> outward; MoveType.COUNT -> adjust }
    val label get() = inward || adjust || master
    val move get() = inward || outward || adjust
}
@Serializable data class Person(val username: String = "", val rights: Rights = Rights())
@Serializable data class Factory(val id: Int, val name: String = "", val or_prefix: String = "")
@Serializable data class Me(val me: Person = Person(), val factories: List<Factory> = emptyList(), val local: Boolean = false, val back_days: Int = 31,
    /** This server prints on the label printer of the factory itself. */
    val direct: Boolean = false
)

enum class StockState(val label: String) { OK("In stock"), LOW("Low"), OUT("Out of stock"), NEW("No entry yet") }

const val NO_LOCATION = "No location"
/** A rack, shelf or floor place of one factory. */
@Serializable data class Location(val id: String, val factory_id: Int = 0, val name: String = "", val active: Boolean = true)
/** What lies in one location ([l] null: entered before there were locations). */
@Serializable data class Split(val f: Int = 0, val l: String? = null, val name: String = "", val q: Double = 0.0) { val loc get() = l.orEmpty() }

/** One item with its stock, from /api/store/stock. */
@Serializable data class Item(
    val id: Int, val item_code: String, val alt_codes: List<String> = emptyList(), val name: String = "", val box_type: String = "", val ply: Double? = null, val uom: String = "pcs",
    val size_l: Double? = null, val size_w: Double? = null, val size_h: Double? = null, val size_unit: String = "", val weight_kg: Double? = null,
    val vendor1: String = "", val vendor2: String = "", val monthly_qty: Double = 0.0, val active: Boolean = true,
    val stock: Double = 0.0, val entries: Int = 0, val used30: Double = 0.0, val last_day: String? = null, val bin: String? = null, val min_qty: Double? = null, val used_for: List<String> = emptyList(),
    val place_id: String? = null, val split: List<Split> = emptyList(),
    /** The split with names, filled in the phone; empty while the factory has no locations. */
    @Transient val lies: List<Split> = emptyList()
) {
    fun at(loc: String): Double = round3(split.filter { it.loc == loc }.sumOf { it.q })
    /** An item of All stock as a factory sees it that has none of it. */
    fun nothingHere() = copy(stock = 0.0, used30 = 0.0, last_day = null, bin = null, min_qty = null, place_id = null, split = emptyList(), lies = emptyList())
    val where: String get() = if (lies.isEmpty()) bin.orEmpty() else lies.joinToString(", ") { "${it.name} ${num(it.q)}" }
    val state: StockState get() = when {
        entries == 0 -> StockState.NEW
        stock <= 0 -> StockState.OUT
        min_qty != null && stock <= min_qty -> StockState.LOW
        else -> StockState.OK
    }
    val size: String get() = if (size_l == null) "" else listOfNotNull(size_l, size_w, size_h).joinToString(" x ") { num(it) } + " $size_unit"
    val type: String get() = listOf(box_type, ply?.let { "${num(it)} ply" }.orEmpty()).filter { it.isNotBlank() }.joinToString(", ")
    val find: String by lazy { "$item_code ${alt_codes.joinToString(" ")} $name $size ${bin.orEmpty()} ${lies.joinToString(" ") { it.name }} ${used_for.joinToString(" ")}".lowercase() }
}

@Serializable data class Product(val code: String? = "", val name: String? = "", val customer: String? = "", val pack: Double? = null, val per: Double? = null)
@Serializable data class ItemFull(
    val id: Int, val item_code: String, val name: String = "", val spec: String = "", val bf: String = "", val bs: String = "", val uom: String = "pcs", val category: String = "", val products: List<Product> = emptyList()
)
@Serializable data class Place(val factory_id: Int, val name: String = "", val bin: String = "", val min_qty: Double? = null, val stock: Double = 0.0, val split: List<Split> = emptyList())
@Serializable data class ItemPage(val item: ItemFull, val places: List<Place> = emptyList(), val moves: List<Move> = emptyList())

@Serializable data class Move(
    val id: Int, val slip_no: String = "", val factory_id: Int = 0, val item_id: Int = 0, val move_type: MoveType = MoveType.IN, val qty: Double = 0.0, val counted_qty: Double? = null,
    val move_date: String = "", val party: String = "", val ref_no: String = "", val order_no: String = "", val person: String = "", val note: String = "",
    val or_jr_no: String = "", val job_card_no: String = "", val product_name: String = "", val client_name: String = "", val label_no: String = "", val labels: Int = 0,
    val voided_at: String? = null, val voided_by: String? = null, val void_reason: String? = null, val created_by: String = "", val created_at: String = "",
    val item_code: String = "", val name: String = "", val uom: String = "", val can_void: Boolean = false, val balance: Double? = null,
    val location: String = "", val transfer: Boolean = false
) {
    val amount: String get() = if (move_type == MoveType.COUNT && !transfer) "Counted ${num(counted_qty)}" else (if (qty > 0) "+" else "-") + num(kotlin.math.abs(qty))
    val kind: String get() = if (transfer) "Moved" else sort.label
    val sort: Kind get() = when { move_type == MoveType.IN && party.startsWith(BACK_FROM) -> Kind.BACK; move_type == MoveType.OUT && party == SCRAPPED -> Kind.SCRAP; else -> Kind.valueOf(move_type.name) }
    val about: String get() = listOf(if (location.isBlank() || transfer) "" else if (move_type == MoveType.OUT) "From $location" else "In $location", party, ref_no, order_no, person, note).filter { it.isNotBlank() }.joinToString(", ")
    val cancelled get() = voided_at != null
}
@Serializable data class Total(val count: Int = 0, val qty_in: Double = 0.0, val qty_out: Double = 0.0)
@Serializable data class MovePage(val rows: List<Move> = emptyList(), val total: Total = Total())

/** An order of OR-JR Status. */
@Serializable data class Order(
    val or_jr_no: String, val product_code: String = "", val product_name: String = "", val client_name: String = "", val jr_qty: Double = 0.0,
    val job_cards: List<String> = emptyList(), val closed: Boolean = false, val used: Boolean? = null, val need: Double? = null, val received: Double = 0.0
)
@Serializable data class OrderAnswer(val order: Order)

/** What a scanned label number stands for. */
@Serializable data class LabelInfo(
    val label_no: String, val item_id: Int = 0, val printed_at: String = "", val printed_by: String = "", val slip_no: String = "", val or_jr_no: String = "", val job_card_no: String = "", val cancelled: Boolean = false,
    val location_id: String? = null, val location: String = ""
)
@Serializable data class LabelInfoAnswer(val label: LabelInfo)

/** One label to print. */
@Serializable data class Label(
    val item_code: String, val name: String = "", val spec: String = "", val or_jr_no: String = "", val job_card_no: String = "", val jc_date: String = "",
    val product_name: String = "", val party_type: String = "", val vendor: String = "", val inward_date: String = "", val label_no: String = "", val printed_at: String = ""
) {
    /** "<item code> <label number>": the item is known even before the label has synced. */
    val qr: String get() = if (label_no.isBlank()) item_code else "$item_code $label_no"
}
@Serializable data class Labels(val labels: List<Label> = emptyList())

/** The label printer of the factory: the factory server prints on it, for every phone and PC. */
@Serializable data class FactoryPrinter(val host: String = "")
@Serializable data class PrinterSays(val ok: Boolean = false, val busy: Boolean = false, val text: String = "")
@Serializable data class FactoryPrinterAnswer(val printer: FactoryPrinter? = null, val state: PrinterSays? = null)
@Serializable data class ServerPrint(val id: String, val total: Int = 0, val printed: Int = 0, val text: String = "", val done: Boolean = false, val error: String = "")
@Serializable data class ServerPrintAnswer(val job: ServerPrint)

@Serializable data class Day(val day: String, val qty_in: Double = 0.0, val qty_out: Double = 0.0)
@Serializable data class TopItem(val id: Int, val item_code: String = "", val name: String = "", val qty: Double = 0.0)
@Serializable data class Summary(val days: List<Day> = emptyList(), val top: List<TopItem> = emptyList())
@Serializable data class Saved(val slip_no: String = "", val stock: Double? = null)

@Serializable data class AppVersion(val versionCode: Int = 0, val versionName: String = "", val apk: String = "", val size: Long = 0, val sha256: String = "")

/** Item and label number in a scanned code; an old label holds the item code only. */
data class Scan(val item: String, val label: String) {
    companion object {
        fun read(text: String): Scan {
            val p = text.trim().uppercase().split(Regex("\\s+"))
            return Scan(p.getOrElse(0) { "" }, p.getOrElse(1) { "" }.takeIf { it.startsWith("SL-") }.orEmpty())
        }
    }
}
