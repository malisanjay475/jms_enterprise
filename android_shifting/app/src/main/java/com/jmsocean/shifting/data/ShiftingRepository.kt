package com.jmsocean.shifting.data

import com.jmsocean.shifting.data.remote.ApiEnvelope
import com.jmsocean.shifting.data.remote.AvailColour
import com.jmsocean.shifting.data.remote.AvailEntry
import com.jmsocean.shifting.data.remote.LocQty
import com.jmsocean.shifting.data.remote.Availability
import com.jmsocean.shifting.data.remote.BoardColour
import com.jmsocean.shifting.data.remote.BoardJob
import com.jmsocean.shifting.data.remote.CloseShiftingRequest
import com.jmsocean.shifting.data.remote.LineTeam
import com.jmsocean.shifting.data.remote.LineTeamRequest
import com.jmsocean.shifting.data.remote.LineTeamStatus
import com.jmsocean.shifting.data.remote.ShiftClosure
import com.jmsocean.shifting.data.remote.ShiftState
import com.jmsocean.shifting.data.remote.LoginRequest
import com.jmsocean.shifting.data.remote.BoardMachine
import com.jmsocean.shifting.data.remote.ManualEntryRequest
import com.jmsocean.shifting.data.remote.Network
import com.jmsocean.shifting.data.remote.ShiftEntry
import com.jmsocean.shifting.data.remote.ShiftSummary
import com.jmsocean.shifting.data.remote.SummaryRow
import com.jmsocean.shifting.data.remote.ApiService
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import retrofit2.Response
import java.io.IOException

/** Thrown when the server says the login session is gone (HTTP 401). */
class SessionExpiredException(message: String) : Exception(message)

/** The save request was sent but no answer came, and the server cannot be asked either. */
class UnconfirmedSaveException(message: String) : Exception(message)

/** Single source of truth for the screens: wraps the API + session. */
class ShiftingRepository(private val session: SessionStore) {

    private val api get() = Network.api
    private val json get() = Network.json

    /** Machines and jobs of the Floor screen, shared so every screen shows the same numbers. */
    val board = BoardStore(::machineBoard)

    private val _sessionExpired = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    /** Emits when any call gets a 401, so the app can send the user back to login. */
    val sessionExpired: SharedFlow<Unit> = _sessionExpired.asSharedFlow()

    /**
     * Runs a call and returns `data`, or throws with the server's own message.
     * 4xx/5xx bodies are parsed too, so the shifter sees "QC HOLD on …" rather than "HTTP 409".
     */
    private suspend fun call(retriable: Boolean = true, block: suspend (ApiService) -> Response<ApiEnvelope>): JsonElement? {
        val resp = block(if (retriable) api else Network.writeApi)
        val env: ApiEnvelope? = resp.body()
            ?: resp.errorBody()?.string()?.takeIf { it.isNotBlank() }
                ?.let { runCatching { json.decodeFromString(ApiEnvelope.serializer(), it) }.getOrNull() }
        if (resp.code() == 401) {
            _sessionExpired.tryEmit(Unit)
            throw SessionExpiredException(env?.error ?: "Your login has expired. Please log in again.")
        }
        if (env == null) error("Server error (HTTP ${resp.code()})")
        if (!resp.isSuccessful || !env.ok) error(env.error ?: "Request failed (HTTP ${resp.code()})")
        return env.data
    }

    // ── Auth ────────────────────────────────────────────────────────────────

    suspend fun login(username: String, password: String): Result<Unit> = runCatching {
        val data = call {
            api.login(
                LoginRequest(username = username, password = password)
            )
        } as? JsonObject
        session.username = data?.str("username").orEmpty().ifBlank { username }
        session.lastUsername = session.username
        session.line = data?.str("line").orEmpty()
    }

    fun logout() {
        Network.cookieJar.clear()
        session.clearLogin()
        board.clear()
    }

    // ── Locations ───────────────────────────────────────────────────────────

    suspend fun locations(): Result<List<String>> = runCatching {
        (call { api.locations() } as? JsonArray).orEmpty()
            .mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim() }
            .filter { it.isNotBlank() }
    }

    // ── Floor board ─────────────────────────────────────────────────────────

    /** Every machine in the standard order (Line, then machine number) with its QC-approved qty. */
    suspend fun machineBoard(days: Int = 3): Result<List<BoardMachine>> = runCatching {
        (call { api.machineBoard(days) } as? JsonArray).orEmpty()
            .mapNotNull { it as? JsonObject }
            .map { o ->
                BoardMachine(
                    machine = o.str("machine"),
                    line = o.str("line"),
                    approvedQty = o.num("approved_qty"),
                    onFloorQty = o.num("on_floor_qty"),
                    jobs = o.num("jobs").toInt(),
                    runningItem = o.str("running_item"),
                    onHold = o.bool("on_hold"),
                    bestPlanId = o.str("best_plan_id"),
                    jobList = o.arr("job_list").map { j ->
                        BoardJob(
                            planId = j.str("plan_id"),
                            planCode = j.str("plan_code"),
                            status = j.str("status"),
                            orderNo = j.str("order_no"),
                            jcNo = j.str("jc_no"),
                            clientName = j.str("client_name"),
                            itemName = j.str("item_name"),
                            mouldName = j.str("mould_name"),
                            planQty = j.num("plan_qty"),
                            produced = j.num("produced"),
                            verified = j.num("verified"),
                            shifted = j.num("shifted"),
                            onFloor = j.num("on_floor"),
                            approved = j.num("approved"),
                            onHold = j.bool("on_hold"),
                            pending = j.bool("pending"),
                            sfgStd = j.num("sfg_std"),
                            sfgPackType = j.str("sfg_pack_type"),
                            sfgBagSize = j.str("sfg_bag_size"),
                            colours = j.arr("colours").map { it.toBoardColour() },
                            unassignedShifted = j.num("unassigned_shifted"),
                            shiftState = ShiftState.from(j.str("shift_state")),
                            ppcCompleted = j.bool("ppc_completed")
                        )
                    }
                )
            }
    }

    suspend fun availability(planId: String): Result<Availability> = runCatching {
        val o = call { api.availability(planId) } as? JsonObject ?: error("Job not found.")
        val t = o["totals"] as? JsonObject ?: JsonObject(emptyMap())
        val h = o["hold"] as? JsonObject
        Availability(
            planId = o.str("plan_id"), planCode = o.str("plan_code"), machine = o.str("machine"),
            status = o.str("status"), orderNo = o.str("order_no"), jcNo = o.str("jc_no"),
            clientName = o.str("client_name"), itemName = o.str("item_name"), mouldName = o.str("mould_name"),
            planQty = o.num("plan_qty"), unitWeightKg = o.num("unit_weight_kg"),
            verificationEnforced = o.bool("verification_enforced"),
            produced = t.num("produced"), verified = t.num("verified"), notVerified = t.num("not_verified"),
            shifted = t.num("shifted"), ready = t.num("ready"),
            holdQty = h?.num("qty") ?: 0.0, holdCount = h?.num("count")?.toInt() ?: 0,
            holdReasons = (h?.get("reasons") as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
            colours = o.arr("colours").map { c ->
                AvailColour(
                    colour = c.str("colour"), planQty = c.num("plan_qty"), produced = c.num("produced"),
                    verified = c.num("verified"), notVerified = c.num("not_verified"),
                    shifted = c.num("shifted"), ready = c.num("ready"),
                    byLocation = c.arr("by_location").map { LocQty(it.str("location"), it.num("qty")) },
                    state = ShiftState.from(c.str("shift_state"))
                )
            },
            shiftState = ShiftState.from(o.str("shift_state")),
            ppcCompleted = o.bool("ppc_completed"),
            closure = (o["shifting_closure"] as? JsonObject)?.let {
                ShiftClosure(it.num("leftover_qty"), it.str("reason"), it.str("closed_by"), it.str("closed_at"))
            },
            byLocation = t.arr("by_location").map { LocQty(it.str("location"), it.num("qty")) },
            unassignedShifted = (o["unassigned"] as? JsonObject)?.num("shifted") ?: 0.0,
            sfgStd = o.num("sfg_std"), sfgPackType = o.str("sfg_pack_type"), sfgBagSize = o.str("sfg_bag_size"),
            unassignedByLocation = (o["unassigned"] as? JsonObject)?.arr("by_location").orEmpty()
                .map { LocQty(it.str("location"), it.num("qty")) },
            recent = o.arr("recent").map {
                AvailEntry(
                    id = it.str("id"), manual = it.str("mode").equals("MANUAL", ignoreCase = true),
                    qty = it.num("qty"), kg = it.num("kg"), location = it.str("location"), colour = it.str("colour"),
                    by = it.str("by"), at = it.str("at")
                )
            }
        )
    }

    /**
     * Shift entry of a job. A second send would be booked twice, so when the reply is lost
     * the job is read again: true saves are reported as saved, and only an entry that is
     * really missing may be sent again. [before] is the job as shown when Shift was pressed.
     */
    suspend fun manualShift(
        before: Availability, quantity: Int, toLocation: String, weightKg: Double? = null, colour: String? = null
    ): Result<Unit> = runCatching {
        try {
            call(retriable = false) {
                it.manualEntry(
                    ManualEntryRequest(
                        planId = before.planId, quantity = quantity, toLocation = toLocation, machine = before.machine,
                        weightKg = weightKg, colour = colour?.takeIf { c -> c.isNotBlank() }
                    )
                )
            }
        } catch (e: IOException) {
            delay(CONFIRM_DELAY_MS)
            when (wasSaved(before, quantity, toLocation)) {
                true -> Unit
                false -> error("Wi-Fi dropped and the shift was not saved. Press Shift again.")
                null -> throw UnconfirmedSaveException("Wi-Fi dropped before the server answered, so this shift may already be saved.")
            }
        }
        Unit
    }

    /** Did this manual shift reach the server? null = the server still cannot be reached. */
    suspend fun wasSaved(before: Availability, quantity: Int, toLocation: String): Boolean? =
        availability(before.planId).getOrNull()?.let { findSaved(before, it, quantity, toLocation, session.username) }

    /** Close (or with [reopen], re-open) shifting of a PPC-completed job. */
    suspend fun closeShifting(planId: String, reason: String?, reopen: Boolean = false): Result<Unit> = runCatching {
        call { api.closeShifting(CloseShiftingRequest(planId = planId, reason = reason?.takeIf { it.isNotBlank() }, reopen = reopen)) }
        Unit
    }

    private fun JsonObject.toBoardColour() = BoardColour(
        colour = str("colour"), produced = num("produced"), ready = num("ready"),
        state = ShiftState.from(str("shift_state")), shifted = num("shifted")
    )

    // ── Shift team (Shifting Supervisor + Incharge per line) ────────────────

    suspend fun lineTeam(date: String, shift: String): Result<LineTeamStatus> = runCatching {
        var required: List<String> = emptyList()
        var missingOnServer = false
        val data = call {
            api.lineTeam(date = date, shift = shift, lineAccess = session.line).also { r ->
                required = r.body()?.required.orEmpty()
                missingOnServer = r.code() == 404
            }.let { r ->
                // A factory server not yet on 1.94.0 has no shift-team endpoint: don't lock
                // the app over it (the team is asked for once the server is updated).
                if (missingOnServer) Response.success(ApiEnvelope(ok = true)) else r
            }
        }
        val teams = (data as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }.map {
            LineTeam(line = it.str("line"), supervisor = it.str("supervisor"), incharge = it.str("incharge"))
        }
        LineTeamStatus(teams = teams, required = required)
    }

    suspend fun saveLineTeam(line: String, date: String, shift: String, supervisor: String, incharge: String): Result<Unit> = runCatching {
        call { api.saveLineTeam(LineTeamRequest(line = line, dpr_date = date, shift = shift, supervisor = supervisor, incharge = incharge)) }
        Unit
    }

    // ── Recent + summary ────────────────────────────────────────────────────

    suspend fun recent(limit: Int = 300): Result<List<ShiftEntry>> = runCatching {
        (call { api.logs(limit) } as? JsonArray).orEmpty()
            .mapNotNull { it as? JsonObject }
            .map { it.toShiftEntry() }
    }

    suspend fun summary(date: String, shift: String): Result<ShiftSummary> = runCatching {
        val o = call { api.shiftReport(from = date, to = date, shift = shift) } as? JsonObject ?: error("No report data.")
        val t = o["totals"] as? JsonObject ?: JsonObject(emptyMap())
        val byLocation = mutableMapOf<String, Double>()
        o.arr("summary").forEach { s ->
            (s["by_location"] as? JsonObject)?.forEach { (loc, v) ->
                byLocation[loc] = (byLocation[loc] ?: 0.0) + ((v as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull() ?: 0.0)
            }
        }
        ShiftSummary(
            from = date, to = date, shift = shift,
            qty = t.num("qty"), kg = t.num("kg"),
            entries = t.num("entries").toInt(),
            byMachine = o.arr("by_machine").map { r ->
                SummaryRow(
                    title = r.str("machine"),
                    subtitle = listOf(r.str("item_name"), r.str("colour"), r.str("location").let { if (it.isBlank()) "" else "to $it" })
                        .filter { it.isNotBlank() }.joinToString(" · "),
                    qty = r.num("qty"), kg = r.num("kg"), count = r.num("entries").toInt()
                )
            },
            bySupervisor = o.arr("by_supervisor").map { r ->
                SummaryRow(
                    title = r.str("supervisor"), subtitle = "",
                    qty = r.num("qty"), kg = r.num("kg"), count = r.num("entries").toInt()
                )
            },
            byLocation = byLocation.entries
                .sortedByDescending { it.value }
                .map { (loc, q) -> SummaryRow(title = loc, subtitle = "", qty = q, kg = 0.0, count = 0) }
        )
    }

    private fun JsonElement.toShiftEntry(machineFallback: String = ""): ShiftEntry {
        val o = this as? JsonObject ?: JsonObject(emptyMap())
        return ShiftEntry(
            id = o.str("id"),
            machine = o.str("machine").ifBlank { o.str("machine_code") }.ifBlank { machineFallback },
            itemName = o.str("item_name"),
            colour = o.str("colour"),
            quantity = o.num("quantity"),
            weightKg = o.num("weight_kg"),
            toLocation = o.str("to_location"),
            shiftedBy = o.str("shifted_by"),
            createdAt = o.str("created_at"),
            planId = o.str("plan_id"),
            orderNo = o.str("order_no"),
            jcNo = o.str("jc_no"),
            clientName = o.str("client_name")
        )
    }
}

private const val CONFIRM_DELAY_MS = 1500L

/** The new entry of [user] that matches a manual shift whose reply was lost. */
internal fun findSaved(before: Availability, now: Availability, quantity: Int, toLocation: String, user: String): Boolean {
    val known = before.recent.mapTo(HashSet()) { it.id }
    return now.recent.any {
        it.id !in known && it.manual && it.qty.toInt() == quantity &&
            it.location.equals(toLocation, ignoreCase = true) && it.by.equals(user, ignoreCase = true)
    }
}

// ── Tolerant JSON readers (numbers may be JSON numbers or numeric strings) ────

internal fun JsonObject.str(key: String): String {
    val v = this[key] ?: return ""
    if (v is JsonNull) return ""
    return (v as? JsonPrimitive)?.contentOrNull?.trim() ?: ""
}

internal fun JsonObject.numOrNull(key: String): Double? {
    val p = this[key] as? JsonPrimitive ?: return null
    if (p is JsonNull) return null
    return p.doubleOrNull ?: p.contentOrNull?.trim()?.toDoubleOrNull()
}

internal fun JsonObject.num(key: String): Double = numOrNull(key) ?: 0.0

internal fun JsonObject.bool(key: String): Boolean {
    val p = this[key] as? JsonPrimitive ?: return false
    return p.booleanOrNull ?: (p.contentOrNull == "true")
}

internal fun JsonObject.arr(key: String): List<JsonObject> =
    (this[key] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
