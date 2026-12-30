package com.jmsocean.store

import com.jmsocean.store.data.Scan
import com.jmsocean.store.data.day
import com.jmsocean.store.data.num
import com.jmsocean.store.data.readQty
import org.junit.Assert.*
import org.junit.Test

/** What is read from a label, and how numbers and days are written. */
class LabelTest {
    @Test fun `texts and codes`() {
        assertEquals(Scan("PM-02613", "SL-F1-000012"), Scan.read(" pm-02613 sl-f1-000012\n"))
        assertEquals(Scan("PM-02613", ""), Scan.read("PM-02613"))
        assertEquals("12,34,567.5", num(1234567.5)); assertEquals("-20", num(-20.0)); assertEquals("0", num(0.0)); assertEquals("999", num(999.0)); assertEquals("1,000", num(1000.0))
        assertEquals(1250.5, readQty("1,250.5")!!, 0.0); assertNull(readQty("1.2345")); assertNull(readQty("")); assertNull(readQty("-1"))
        assertEquals("28-12-2026", day("2026-12-28"))
    }
}
