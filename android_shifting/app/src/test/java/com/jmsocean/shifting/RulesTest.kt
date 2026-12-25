package com.jmsocean.shifting

import com.jmsocean.shifting.data.ShiftClock
import com.jmsocean.shifting.data.remote.BoardMachine
import com.jmsocean.shifting.ui.common.Amount
import com.jmsocean.shifting.ui.floor.onLines
import com.jmsocean.shifting.ui.floor.parseLines
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalDateTime

class RulesTest {
    private val d = LocalDate.of(2026, 12, 25)

    @Test fun `night after midnight belongs to the day before`() {
        assertEquals(ShiftClock.Slot(d.minusDays(1), "Night"), ShiftClock.current(LocalDateTime.of(2026, 12, 25, 7, 59)))
        assertEquals(ShiftClock.Slot(d, "Day"), ShiftClock.current(LocalDateTime.of(2026, 12, 25, 8, 0)))
        assertEquals(ShiftClock.Slot(d, "Day"), ShiftClock.current(LocalDateTime.of(2026, 12, 25, 19, 59)))
        assertEquals(ShiftClock.Slot(d, "Night"), ShiftClock.current(LocalDateTime.of(2026, 12, 25, 20, 0)))
        assertEquals(ShiftClock.Slot(d, "Night"), ShiftClock.slotOf("2026-12-25T19:00:00Z")) // 00:30 IST on the 26th
    }

    @Test fun `packs, pieces and kg fill each other`() {
        val a = Amount().typePacks("10", 50.0, 0.038)
        assertEquals(500, a.count)
        assertEquals(19.0, a.weight!!, 0.001)
        assertEquals(500, Amount().typeKg("19", 50.0, 0.038).count)
        assertEquals(0, Amount().typePcs("", 50.0, 0.038).count)
    }

    @Test fun `own lines`() {
        fun m(line: String, name: String) = BoardMachine(name, line, 0.0, 0.0, 0, "", false, "", emptyList())
        assertEquals(listOf("Line 1", "Line 2"), parseLines("Line 1, Line 2"))
        assertTrue(parseLines("All").isEmpty())
        assertTrue(m("Line 2", "OM-1").onLines(listOf("line 2")))
        assertFalse(m("Line 12", "OM-1").onLines(listOf("Line 1")))
    }
}
