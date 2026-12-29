package com.jmsocean.shifting.data.remote

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/**
 * The JMS API wraps every response as { ok, error?, data }. `data` varies per
 * endpoint, so it stays a raw JsonElement and the repository maps it (numbers
 * arrive as JSON numbers or as strings from Postgres NUMERIC, so mapping by hand
 * is safer than strict data classes).
 */
@Serializable
data class ApiEnvelope(
    val ok: Boolean = false,
    val error: String? = null,
    val data: JsonElement? = null,
    /** /api/shifting/line-team: lines still without a saved shift team. */
    val required: List<String>? = null
)

@Serializable
data class LoginRequest(
    val username: String,
    val password: String,
    // App-access check on the server: the user needs the Shifting Supervisor App.
    val requested_app: String = "shifting_supervisor_app"
)

@Serializable
data class ManualEntryRequest(
    val planId: String,
    val quantity: Int,
    val toLocation: String,
    val machine: String? = null,
    val weightKg: Double? = null,
    // Colour of the shifted material (a colour produced on the job). Older servers ignore it.
    val colour: String? = null
)

@Serializable
data class CloseShiftingRequest(
    val planId: String,
    val reason: String? = null,
    /** true puts a closed job back on the list. */
    val reopen: Boolean = false
)

@Serializable
data class LineTeamRequest(
    val line: String,
    val dpr_date: String,
    val shift: String,
    val supervisor: String,
    val incharge: String
)

@Serializable
data class AppVersion(
    val versionCode: Int = 0,
    val versionName: String = "",
    val apk: String = "",          // filename under /qc-app/shifting/
    val notes: String? = null
)

// ── UI models (mapped by ShiftingRepository) ─────────────────────────────────

/**
 * Where a job / colour stands for shifting (server `shift_state`). Ready first: the list
 * is sorted by [rank]. UNKNOWN = an older server that does not send it (no badge).
 */
enum class ShiftState(val label: String, val rank: Int) {
    READY("Ready to shift", 0),
    PARTLY("Partly ready", 1),
    WAITING_QC("Waiting for QC", 2),
    SHIFTED("All shifted", 3),
    NOT_PRODUCED("Not produced", 4),
    UNKNOWN("", 5);

    companion object {
        fun from(v: String): ShiftState = entries.firstOrNull { it.name.equals(v.trim(), ignoreCase = true) } ?: UNKNOWN
    }
}

/** Shifting of a PPC-completed job closed by hand (leftover that will never be shifted). */
data class ShiftClosure(val leftoverQty: Double, val reason: String, val closedBy: String, val closedAt: String)

/** One machine on the Floor board (GET /api/shifting/machine-board). */
data class BoardMachine(
    val machine: String,
    val line: String,
    /** QC approved and not yet shifted (shop-floor balance when QC verification is off). */
    val approvedQty: Double,
    val onFloorQty: Double,
    val jobs: Int,
    val runningItem: String,
    val onHold: Boolean,
    /** Job the Open button lands on: most approved qty, running first. */
    val bestPlanId: String,
    /** The machine's jobs of the last days (board `job_list`). */
    val jobList: List<BoardJob> = emptyList()
) {
    /** Jobs with material still on the shop floor: QC-ready first, then partly ready, then waiting for QC. */
    val pendingJobs: List<BoardJob>
        get() = jobList.filter { it.pending || it.onFloor > 0 }
            .sortedWith(compareBy({ it.shiftState.rank }, { !it.isRunning }, { -it.approved }))
}

/** One job on the Floor board, with its SFG std and colour-wise ready qty. */
data class BoardJob(
    val planId: String,
    val planCode: String,
    val status: String,
    val orderNo: String,
    val jcNo: String,
    val clientName: String,
    val itemName: String,
    val mouldName: String,
    val planQty: Double,
    val produced: Double,
    val verified: Double,
    val shifted: Double,
    val onFloor: Double,
    /** QC approved and not yet shifted (shop-floor balance when QC verification is off). */
    val approved: Double,
    val onHold: Boolean,
    val pending: Boolean,
    val sfgStd: Double,
    val sfgPackType: String,
    val sfgBagSize: String,
    val colours: List<BoardColour>,
    val unassignedShifted: Double,
    val shiftState: ShiftState = ShiftState.UNKNOWN,
    val ppcCompleted: Boolean = false
) {
    val isRunning: Boolean get() = status.equals("running", ignoreCase = true)
    val hasSfgStd: Boolean get() = sfgStd > 0
    val packName: String get() = sfgPackType.ifBlank { "pack" }
    val title: String get() = itemName.ifBlank { mouldName }.ifBlank { "—" }

    fun matches(q: String): Boolean =
        listOf(itemName, mouldName, orderNo, jcNo, clientName, planCode).any { it.contains(q, ignoreCase = true) }
}

data class BoardColour(
    val colour: String,
    val produced: Double,
    val ready: Double,
    val state: ShiftState = ShiftState.UNKNOWN,
    val shifted: Double = 0.0
)

/** One job's availability, colour-wise (GET /api/shifting/availability). */
data class Availability(
    val planId: String,
    val planCode: String,
    val machine: String,
    val status: String,
    val orderNo: String,
    val jcNo: String,
    val clientName: String,
    val itemName: String,
    val mouldName: String,
    val planQty: Double,
    val unitWeightKg: Double,
    val verificationEnforced: Boolean,
    val produced: Double,
    val verified: Double,
    val notVerified: Double,
    val shifted: Double,
    val ready: Double,
    val holdQty: Double,
    val holdCount: Int,
    val holdReasons: List<String>,
    val colours: List<AvailColour>,
    /** Shifted qty per destination (whole job). */
    val byLocation: List<LocQty> = emptyList(),
    val recent: List<AvailEntry> = emptyList(),
    /** Shifted with no colour (older manual shifts): counted for the job, shown on its own row. */
    val unassignedShifted: Double = 0.0,
    val unassignedByLocation: List<LocQty> = emptyList(),
    /** SFG standard from Mould Master: pcs per pack (0 = not set → manual shift blocked). */
    val sfgStd: Double = 0.0,
    /** Pack name as written in Mould Master's SFG Bag Type (LD bag / Crate / Woven bag …). */
    val sfgPackType: String = "",
    val sfgBagSize: String = "",
    val shiftState: ShiftState = ShiftState.UNKNOWN,
    val ppcCompleted: Boolean = false,
    /** Set when its shifting was closed by hand; null = open. */
    val closure: ShiftClosure? = null
) {
    val hasSfgStd: Boolean get() = sfgStd > 0
    val packName: String get() = sfgPackType.ifBlank { "pack" }

    val maxShiftQty: Double get() = if (verificationEnforced) ready else (produced - shifted).coerceAtLeast(0.0)

    /** Colours with production on this job — manually shifted material is one of these. */
    val shiftColours: List<AvailColour> get() = colours.filter { it.colour.isNotBlank() && it.produced > 0 }

    fun colourNamed(name: String): AvailColour? =
        if (name.isBlank()) null else shiftColours.firstOrNull { it.colour.equals(name.trim(), ignoreCase = true) }

    /** Most of one colour that can be shifted — never more than the whole job allows. */
    fun colourMax(c: AvailColour): Double {
        val own = if (verificationEnforced) c.ready else c.produced - c.shifted
        return minOf(own, maxShiftQty).coerceAtLeast(0.0)
    }

    /** Colour to preselect: the previous pick if still produced, else the job's only colour. */
    fun defaultColour(previous: String): String =
        colourNamed(previous)?.colour ?: shiftColours.singleOrNull()?.colour.orEmpty()
}

data class AvailColour(
    val colour: String,
    val planQty: Double,
    val produced: Double,
    val verified: Double,
    val notVerified: Double,
    val shifted: Double,
    val ready: Double,
    val byLocation: List<LocQty> = emptyList(),
    val state: ShiftState = ShiftState.UNKNOWN
)

data class LocQty(val location: String, val qty: Double)

data class AvailEntry(
    val id: String,
    val manual: Boolean,
    val qty: Double,
    val kg: Double,
    val location: String,
    val colour: String,
    val by: String,
    val at: String
)

data class ShiftEntry(
    val id: String,
    val machine: String,
    val itemName: String,
    val colour: String,
    val quantity: Double,
    val weightKg: Double,
    val toLocation: String,
    val shiftedBy: String,
    val createdAt: String,
    val planId: String = "",
    val orderNo: String = "",
    val jcNo: String = "",
    val clientName: String = ""
)

data class ShiftSummary(
    val from: String,
    val to: String,
    val shift: String,
    val qty: Double,
    val kg: Double,
    val entries: Int,
    val byMachine: List<SummaryRow>,
    val bySupervisor: List<SummaryRow>,
    val byLocation: List<SummaryRow>
)

/** Shifting Supervisor + Incharge saved for one line in the current shift. */
data class LineTeam(
    val line: String,
    val supervisor: String,
    val incharge: String
) {
    val done: Boolean get() = supervisor.isNotBlank() && incharge.isNotBlank()
}

data class LineTeamStatus(
    val teams: List<LineTeam>,
    /** Lines still missing a team; the app stays locked until this is empty. */
    val required: List<String>
)

data class SummaryRow(
    val title: String,
    val subtitle: String,
    val qty: Double,
    val kg: Double,
    val count: Int
)
