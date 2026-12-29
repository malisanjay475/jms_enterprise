package com.jmsocean.shifting.data

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flow
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * Factory shift rules (same as DPR / the server): Day 08:00–20:00, Night
 * 20:00–08:00, and a Night entry after midnight belongs to the previous date.
 * Always computed in IST, whatever time zone the phone is set to.
 */
object ShiftClock {
    val IST: ZoneId = ZoneId.of("Asia/Kolkata")

    data class Slot(val date: LocalDate, val shift: String) {
        val dateText: String get() = date.toString()
    }

    fun current(now: LocalDateTime = LocalDateTime.now(IST)): Slot {
        val hour = now.hour
        val shift = if (hour in 8..19) "Day" else "Night"
        val date = if (hour < 8) now.toLocalDate().minusDays(1) else now.toLocalDate()
        return Slot(date, shift)
    }

    /** The running shift, re-checked every 20 s so 08:00 / 20:00 is noticed while the app is open. */
    fun ticker(): Flow<Slot> = flow {
        while (true) {
            emit(current())
            delay(20_000)
        }
    }.distinctUntilChanged()

    private fun parse(raw: String): LocalDateTime? = runCatching {
        OffsetDateTime.parse(raw).atZoneSameInstant(IST).toLocalDateTime()
    }.recoverCatching { LocalDateTime.parse(raw.removeSuffix("Z")) }.getOrNull()

    /** Shift a server timestamp falls in; null when it cannot be read. */
    fun slotOf(raw: String): Slot? = parse(raw)?.let { current(it) }

    private val clockFmt = DateTimeFormatter.ofPattern("HH:mm")
    fun clock(raw: String): String = parse(raw)?.format(clockFmt) ?: raw
    fun nowClock(): String = LocalDateTime.now(IST).format(clockFmt)

    private val shortDay = DateTimeFormatter.ofPattern("EEE dd MMM")
    fun shortDate(date: LocalDate): String = date.format(shortDay)

    private val timeFmt = DateTimeFormatter.ofPattern("dd MMM, HH:mm")
    private val dayFmt = DateTimeFormatter.ofPattern("EEE dd MMM yyyy")

    fun prettyDate(date: LocalDate): String = date.format(dayFmt)

    /** Server timestamps arrive as ISO strings (UTC "Z" or with offset); show them in IST. */
    fun prettyTime(raw: String): String = parse(raw)?.format(timeFmt) ?: raw
}
