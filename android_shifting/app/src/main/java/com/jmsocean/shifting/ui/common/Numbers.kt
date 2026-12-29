package com.jmsocean.shifting.ui.common

import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToInt

private val inFormat: NumberFormat get() = NumberFormat.getNumberInstance(Locale("en", "IN"))

/** 12,480 (Indian grouping, whole pieces). */
fun qty(v: Double): String = inFormat.apply { maximumFractionDigits = 0 }.format(v)
fun qty(v: Int): String = qty(v.toDouble())

fun kg(v: Double): String = inFormat.apply { maximumFractionDigits = 3 }.format(v)

fun plural(n: Int, one: String, many: String = one + "s"): String = "${qty(n)} ${if (n == 1) one else many}"

/** kg text for a piece count at the mould's standard weight; blank when it has none. */
fun kgForQty(qty: Int, unitWeightKg: Double): String =
    if (unitWeightKg <= 0 || qty <= 0) "" else String.format(Locale.US, "%.3f", qty * unitWeightKg).trimEnd('0').trimEnd('.')

/** Pieces for a weight, rounded to the nearest piece. */
fun qtyForKg(kg: Double, unitWeightKg: Double): Int =
    if (unitWeightKg <= 0 || kg <= 0) 0 else (kg / unitWeightKg).roundToInt()

/** Full packs in a quantity at the SFG std (pcs per pack). */
fun packsForQty(qty: Int, std: Double): Int = if (std <= 0 || qty <= 0) 0 else (qty / std).toInt()

/** "276 LD bag + 8 pcs": a quantity in SFG packs; blank without a std. */
fun packText(pcs: Double, std: Double, packName: String): String {
    if (std <= 0 || pcs <= 0) return ""
    val full = (pcs / std).toInt()
    val loose = (pcs - full * std).roundToInt()
    if (full == 0) return "Less than 1 $packName"
    return "${qty(full)} $packName" + if (loose > 0) " + ${qty(loose)} pcs" else ""
}

fun cleanDecimal(v: String): String {
    val c = v.filter { it.isDigit() || it == '.' }.take(9)
    return if (c.count { it == '.' } > 1) c.substring(0, c.lastIndexOf('.')) else c
}

/** Packs, pieces and kg of one entry. Typing in one fills the other two. */
data class Amount(val packs: String = "", val pcs: String = "", val kg: String = "") {
    val count: Int get() = pcs.toIntOrNull() ?: 0
    val weight: Double? get() = kg.toDoubleOrNull()?.takeIf { it > 0 }

    companion object {
        private fun packs(q: Int, std: Double) = packsForQty(q, std).takeIf { it > 0 }?.toString().orEmpty()

        fun ofPcs(q: Int, std: Double, unit: Double) =
            Amount(packs(q, std), q.takeIf { it > 0 }?.toString().orEmpty(), kgForQty(q, unit))
    }

    fun typePcs(v: String, std: Double, unit: Double): Amount {
        val clean = v.filter(Char::isDigit).take(7)
        val q = clean.toIntOrNull() ?: 0
        return Amount(packs(q, std), clean, if (unit > 0) kgForQty(q, unit) else kg)
    }

    fun typePacks(v: String, std: Double, unit: Double): Amount {
        val clean = v.filter(Char::isDigit).take(5)
        val q = ((clean.toIntOrNull() ?: 0) * std).toInt()
        return Amount(clean, q.takeIf { it > 0 }?.toString().orEmpty(), if (unit > 0) kgForQty(q, unit) else kg)
    }

    /** kg changes the pieces only when the mould has a standard weight. */
    fun typeKg(v: String, std: Double, unit: Double): Amount {
        val clean = cleanDecimal(v)
        if (unit <= 0) return copy(kg = clean)
        val q = qtyForKg(clean.toDoubleOrNull() ?: 0.0, unit)
        return Amount(packs(q, std), q.takeIf { it > 0 }?.toString().orEmpty(), clean)
    }
}

/** Heading for a server refusal ("NOT PRODUCED: …", "QC HOLD …"); blank for ordinary errors. */
fun blockTitle(message: String): String = when {
    message.startsWith("NOT PRODUCED", ignoreCase = true) -> "NOT PRODUCED"
    message.startsWith("NOT QC VERIFIED", ignoreCase = true) -> "NOT QC VERIFIED"
    message.startsWith("QC HOLD", ignoreCase = true) -> "QC HOLD"
    message.startsWith("SFG STD NOT SET", ignoreCase = true) -> "SFG STD NOT SET"
    message.contains("already shifted", ignoreCase = true) && !message.contains("only", ignoreCase = true) -> "ALREADY SHIFTED"
    else -> ""
}

/** The message without the heading it starts with. */
fun blockText(message: String): String =
    if (blockTitle(message).isBlank()) message else message.substringAfter(": ", message).replaceFirstChar { it.uppercase() }
