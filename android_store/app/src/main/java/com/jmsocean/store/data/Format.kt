package com.jmsocean.store.data

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val IST: ZoneId = ZoneId.of("Asia/Kolkata")
private val CLOCK = DateTimeFormatter.ofPattern("d MMM, h:mm a", Locale.ENGLISH)
private val STAMP = DateTimeFormatter.ofPattern("dd-MM-yyyy HH:mm:ss", Locale.ENGLISH)

/** 1234567.5 -> 12,34,567.5 (Indian grouping, at most 3 decimals). */
fun num(v: Double?): String {
    if (v == null) return ""
    val s = BigDecimal(v).setScale(3, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
    val neg = s.startsWith("-")
    val (whole, dec) = s.removePrefix("-").split(".").let { it[0] to it.getOrNull(1) }
    val head = whole.dropLast(3)
    val text = if (head.isEmpty()) whole else head.reversed().chunked(2).joinToString(",").reversed() + "," + whole.takeLast(3)
    return (if (neg && s != "-0") "-" else "") + text + if (dec != null) ".$dec" else ""
}
fun round3(v: Double): Double = BigDecimal(v).setScale(3, RoundingMode.HALF_UP).toDouble()

/** What a person typed as a quantity; null when it is not a number the server takes. */
fun readQty(s: String): Double? = s.replace(",", "").trim().takeIf { Regex("\\d{1,7}(\\.\\d{1,3})?").matches(it) }?.toDouble()

fun today(): LocalDate = LocalDate.now(IST)
/** 2026-12-28 -> 28-12-2026 */
fun day(s: String?): String = s.orEmpty().split("-").let { if (it.size == 3) it.reversed().joinToString("-") else s.orEmpty() }
private fun at(s: String) = runCatching { OffsetDateTime.parse(s).atZoneSameInstant(IST) }.getOrElse { Instant.now().atZone(IST) }
fun clock(s: String): String = if (s.isBlank()) "" else CLOCK.format(at(s))
fun stamp(s: String): String = STAMP.format(at(s))
fun codeKey(s: String?): String = s.orEmpty().trim().uppercase().trimStart('0').ifEmpty { "0" }
