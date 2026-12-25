package com.jmsocean.shifting.ui.floor

import com.jmsocean.shifting.data.remote.BoardJob
import com.jmsocean.shifting.data.remote.BoardMachine

enum class FloorFilter(val label: String) {
    READY("Ready"), FLOOR("On floor"), NO_STD("No SFG std"), ALL("All machines")
}

/** One machine with the jobs the filter shows under it. */
data class FloorRow(val machine: BoardMachine, val jobs: List<BoardJob>)
data class FloorSection(val line: String, val rows: List<FloorRow>) {
    val ready: Double = rows.sumOf { r -> r.jobs.sumOf { it.approved } }
}

data class FloorView(
    val sections: List<FloorSection> = emptyList(),
    val counts: Map<FloorFilter, Int> = emptyMap(),
    val lines: List<String> = emptyList(),
    /** The user has own lines, and the board has machines on them. */
    val hasMyLines: Boolean = false,
    val readyPcs: Double = 0.0,
    val readyMachines: Int = 0
)

/**
 * The user's own lines from the login ("Line 1, Line 2", or a machine prefix), read the way
 * the server does for the shift team. Empty = every line.
 */
fun parseLines(access: String): List<String> =
    access.split(',').map { it.trim() }.filter { it.isNotEmpty() }.let { p -> if (p.any { it.equals("all", true) }) emptyList() else p }

fun BoardMachine.onLines(mine: List<String>): Boolean =
    mine.isEmpty() || mine.any { line.equals(it, ignoreCase = true) || machine.startsWith(it, ignoreCase = true) }

/** Builds the list. Machines stay in the server's order (Line, then machine number). */
fun buildFloor(
    board: List<BoardMachine>, filter: FloorFilter, search: String, line: String, myLinesOnly: Boolean, lineAccess: String
): FloorView {
    val mine = parseLines(lineAccess)
    val hasMine = mine.isNotEmpty() && board.any { it.onLines(mine) }
    val lines = board.map { it.line }.filter { it.isNotBlank() }.distinct()
    val scope = board.filter { m ->
        when {
            line.isNotBlank() -> m.line == line
            myLinesOnly && hasMine -> m.onLines(mine)
            else -> true
        }
    }
    val q = search.trim()
    fun jobs(m: BoardMachine, f: FloorFilter): List<BoardJob> {
        val base = when (f) {
            FloorFilter.READY -> m.pendingJobs.filter { it.approved > 0 }
            FloorFilter.FLOOR, FloorFilter.ALL -> m.pendingJobs
            FloorFilter.NO_STD -> m.pendingJobs.filter { !it.hasSfgStd }
        }
        return if (q.isEmpty() || m.machine.contains(q, true)) base else base.filter { it.matches(q) }
    }
    val sections = LinkedHashMap<String, MutableList<FloorRow>>()
    scope.forEach { m ->
        val list = jobs(m, filter)
        val keepEmpty = filter == FloorFilter.ALL && (q.isEmpty() || m.machine.contains(q, true))
        if (list.isNotEmpty() || keepEmpty) sections.getOrPut(m.line) { mutableListOf() }.add(FloorRow(m, list))
    }
    return FloorView(
        sections = sections.map { (l, rows) -> FloorSection(l, rows) },
        counts = FloorFilter.entries.associateWith { f -> if (f == FloorFilter.ALL) scope.size else scope.sumOf { jobs(it, f).size } },
        lines = lines, hasMyLines = hasMine,
        readyPcs = scope.sumOf { it.approvedQty }, readyMachines = scope.count { it.approvedQty > 0 }
    )
}
