package com.jmsocean.shifting.ui.history

import com.jmsocean.shifting.data.ShiftClock
import com.jmsocean.shifting.data.remote.ShiftEntry

/** Shifting of one job in the listed entries, colour by colour. */
data class JobGroup(
    val key: String, val itemName: String, val refs: String, val machines: String,
    val colours: List<ColourTotal>, val qty: Double, val kg: Double, val entries: Int, val lastAt: String
)

data class ColourTotal(val colour: String, val qty: Double, val places: String)

fun filterEntries(all: List<ShiftEntry>, thisShift: Boolean, mine: Boolean, user: String, search: String, now: ShiftClock.Slot): List<ShiftEntry> {
    val q = search.trim()
    return all.filter { e ->
        (!thisShift || ShiftClock.slotOf(e.createdAt) == now) &&
            (!mine || e.shiftedBy.equals(user, ignoreCase = true)) &&
            (q.isEmpty() || listOf(e.machine, e.itemName, e.colour, e.orderNo, e.jcNo, e.clientName, e.toLocation, e.shiftedBy).any { it.contains(q, ignoreCase = true) })
    }
}

fun groupByJob(list: List<ShiftEntry>): List<JobGroup> = list
    .groupBy { e -> e.planId.ifBlank { "${e.orderNo}|${e.itemName}" } }
    .map { (key, l) ->
        fun first(f: (ShiftEntry) -> String) = l.firstNotNullOfOrNull { f(it).ifBlank { null } }.orEmpty()
        JobGroup(
            key = key, itemName = first { it.itemName },
            refs = listOf(first { it.orderNo }, first { it.jcNo }, first { it.clientName }).filter { it.isNotBlank() }.joinToString(" · "),
            machines = l.map { it.machine }.filter { it.isNotBlank() }.distinct().joinToString(", "),
            colours = l.groupBy { it.colour }.map { (c, x) ->
                ColourTotal(c, x.sumOf { it.quantity }, x.map { it.toLocation }.filter { it.isNotBlank() }.distinct().joinToString(", "))
            }.sortedByDescending { it.qty },
            qty = l.sumOf { it.quantity }, kg = l.sumOf { it.weightKg }, entries = l.size, lastAt = l.first().createdAt
        )
    }
