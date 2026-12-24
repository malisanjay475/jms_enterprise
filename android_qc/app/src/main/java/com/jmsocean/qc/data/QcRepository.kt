package com.jmsocean.qc.data

import com.jmsocean.qc.data.remote.ApiEnvelope
import com.jmsocean.qc.data.remote.LoginRequest
import com.jmsocean.qc.data.remote.Network
import com.jmsocean.qc.data.remote.QueueJob
import com.jmsocean.qc.data.remote.SessionData
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import com.jmsocean.qc.data.remote.MemoStep
import com.jmsocean.qc.data.remote.RaisedMemo
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import com.jmsocean.qc.data.remote.ColourBalance
import com.jmsocean.qc.data.remote.ComplianceGrid
import com.jmsocean.qc.data.remote.ComplianceLine
import com.jmsocean.qc.data.remote.ComplianceRow
import com.jmsocean.qc.data.remote.FpaStatus
import com.jmsocean.qc.data.remote.Kpis
import com.jmsocean.qc.data.remote.MaterialIssue
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/** Single source of truth for the UI. Wraps the API + session. */
class QcRepository(private val session: SessionStore) {

    private val api get() = Network.api
    private val json: Json get() = Network.json

    /** The job the supervisor tapped FPA/QC on — carries context between screens. */
    var activeJob: QueueJob? = null

    /**
     * Send a JSON write; if the network is unreachable, persist it to the
     * offline queue so it syncs later. Server-side validation errors still fail.
     */
    private suspend fun <T> submitOrQueue(
        path: String,
        serializer: KSerializer<T>,
        obj: T,
        label: String
    ): Result<Unit> {
        val bodyJson = json.encodeToString(serializer, obj)
        return try {
            val env = api.postJson(path, bodyJson.toRequestBody("application/json".toMediaTypeOrNull()))
            if (env.ok) Result.success(Unit) else Result.failure(Exception(env.error ?: "Failed"))
        } catch (_: IOException) {
            OfflineQueue.enqueue(path, bodyJson, label)
            SyncManager.refreshCount()
            Result.success(Unit)   // queued — will sync when back online
        } catch (e: Exception) {
            Result.failure(e)      // server reachable but errored (e.g. HTTP 4xx)
        }
    }

    suspend fun login(
        username: String,
        password: String,
        geo: Geo? = null
    ): Result<SessionData> = runCatching {
        val resp = api.login(
            LoginRequest(
                username = username,
                password = password,
                geo_lat = geo?.lat,
                geo_lng = geo?.lng,
                geo_acc = geo?.acc
            )
        )
        // Parse both success and error bodies so the server's real message
        // (geofence / app-access / wrong password) reaches the user.
        val env: ApiEnvelope = resp.body()
            ?: resp.errorBody()?.string()?.takeIf { it.isNotBlank() }
                ?.let { runCatching { json.decodeFromString(ApiEnvelope.serializer(), it) }.getOrNull() }
            ?: error("Server error (HTTP ${resp.code()})")

        if (!env.ok) error(env.error ?: "Login failed (HTTP ${resp.code()})")

        val data = env.data?.let { json.decodeFromJsonElement(SessionData.serializer(), it) }
            ?: SessionData(username = username, line = "")
        session.username = data.username.ifBlank { username }
        session.line = data.line
        data
    }

    // ── What the app already loaded, shown at once while a fresh copy is fetched ──

    private class Kept<T>(val value: T, val at: Long = System.currentTimeMillis()) {
        fun isFresh(ms: Long) = System.currentTimeMillis() - at in 0..ms
    }

    private val keptQueues = ConcurrentHashMap<String, Kept<List<QueueJob>>>()
    @Volatile private var keptMachines: Pair<String, Kept<List<String>>>? = null

    /** A saved list belongs to one factory, one login and its lines. */
    private fun scopeKey() = "${FactoryServer.current.name}|${session.username}|${session.line}"

    fun lastMachines(): List<String> {
        val key = scopeKey()
        return keptMachines?.takeIf { it.first == key }?.second?.value ?: session.savedMachines(key)
    }

    /** Jobs seen on [machine] in the last 10 minutes; null when there are none kept. */
    fun lastQueue(machine: String): List<QueueJob>? =
        keptQueues["${scopeKey()}|$machine"]?.takeIf { it.isFresh(10 * 60_000L) }?.value

    /** Turning a reply into rows is done off the screen thread, so scrolling never stops for it. */
    private suspend fun <T> offScreen(block: () -> T): T = withContext(Dispatchers.Default) { block() }

    /** The list rarely changes: screens share one copy for 10 minutes unless [fresh] is asked. */
    suspend fun machines(fresh: Boolean = false): Result<List<String>> {
        val key = scopeKey()
        if (!fresh) keptMachines?.takeIf { it.first == key && it.second.isFresh(10 * 60_000L) }
            ?.let { return Result.success(it.second.value) }
        return fetchMachines().onSuccess {
            if (it.isNotEmpty()) {
                keptMachines = key to Kept(it)
                session.saveMachines(key, it)
            }
        }
    }

    /** Machines can arrive as bare strings or objects — handle both. */
    private suspend fun fetchMachines(): Result<List<String>> = runCatching {
        val env = api.machines(line = session.line)
        if (!env.ok) error(env.error ?: "Could not load machines")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        arr.mapNotNull { el ->
            when (el) {
                is JsonPrimitive -> el.contentOrNull
                else -> {
                    val o = el.jsonObject
                    (o["machine"] ?: o["machine_name"] ?: o["name"])
                        ?.jsonPrimitive?.contentOrNull
                }
            }
        }.filter { it.isNotBlank() }
            .distinct() // keep the server order: Line from the machine master, then machine number
    }

    suspend fun queue(machine: String): Result<List<QueueJob>> = runCatching {
        val key = "${scopeKey()}|$machine"
        val env = api.queue(line = session.line, machine = machine)
        if (!env.ok) error(env.error ?: "Could not load queue")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        offScreen { arr.map { json.decodeFromJsonElement(QueueJob.serializer(), it) } }
            .also { keptQueues[key] = Kept(it) }
    }

    /**
     * FPA status keyed on planId (falls back to job card). Reads qc_job_checks
     * via /api/qc/job-checks and looks for a row with fpa_status='Done', so it
     * works even when the job has no job-card number.
     */
    suspend fun fpaStatusFull(planId: String, jobCardNo: String, machine: String = ""): Result<FpaStatus> = runCatching {
        if (planId.isBlank() && jobCardNo.isBlank()) return@runCatching FpaStatus(ok = true, done = false)
        // FPA is per job AND machine: a job moved to another machine needs its own FPA there.
        // One request brings the job's rows of every machine, newest first.
        suspend fun rowsOn(m: String?): List<kotlinx.serialization.json.JsonObject> {
            val env = if (planId.isNotBlank()) api.jobChecks(planId = planId, machine = m, limit = 100)
                else api.jobChecks(jobCardNo = jobCardNo, machine = m, limit = 100)
            if (!env.ok) error(env.error ?: "Status check failed")
            return (env.data as? JsonArray ?: JsonArray(emptyList())).map { it.jsonObject }
        }
        fun isDone(row: kotlinx.serialization.json.JsonObject) =
            row["fpa_status"]?.jsonPrimitive?.contentOrNull?.equals("Done", ignoreCase = true) == true
        val rows = rowsOn(null)
        val doneRows = rows.filter { isDone(it) }
        val doneRow = doneRows.firstOrNull {
            machine.isBlank() || it["machine"]?.jsonPrimitive?.contentOrNull == machine
        } ?: (
            // A full page can hide this machine's older row behind newer ones of other machines.
            if (machine.isNotBlank() && rows.size >= 100) rowsOn(machine).firstOrNull { isDone(it) } else null
        ) ?: run {
            val other = doneRows.firstOrNull()
            return@runCatching FpaStatus(
                ok = true, done = false, submitted = false,
                other_machine = other?.get("machine")?.jsonPrimitive?.contentOrNull,
                done_at = other?.get("fpa_done_at")?.jsonPrimitive?.contentOrNull
            )
        }
        // Honor the approval workflow: an FPA row exists (submitted), but it only counts as
        // "done" (locked) once it has been APPROVED. Pending/Rejected keep the form usable.
        val approval = doneRow["fpa_approval_status"]?.jsonPrimitive?.contentOrNull ?: "Approved"
        FpaStatus(
            ok = true,
            done = approval.equals("Approved", ignoreCase = true),
            submitted = true,
            approval_status = approval,
            reject_reason = doneRow["fpa_reject_reason"]?.jsonPrimitive?.contentOrNull,
            reviewed_by = doneRow["fpa_reviewed_by"]?.jsonPrimitive?.contentOrNull,
            approve_remark = doneRow["fpa_approve_remark"]?.jsonPrimitive?.contentOrNull,
            done_by = doneRow["fpa_done_by"]?.jsonPrimitive?.contentOrNull,
            done_at = doneRow["fpa_done_at"]?.jsonPrimitive?.contentOrNull,
            form_url = doneRow["fpa_form_url"]?.jsonPrimitive?.contentOrNull,
            product_images = doneRow["product_images"]
        )
    }

    /** Convenience boolean form used by the QC-entry FPA gate. */
    suspend fun fpaStatus(planId: String, jobCardNo: String, machine: String = ""): Result<Boolean> =
        fpaStatusFull(planId, jobCardNo, machine).map { it.ok && it.done }

    /**
     * Submit FPA with the physical-form photo + product reference photos.
     * Field names mirror the web multipart body exactly.
     */
    suspend fun submitFpa(
        job: QueueJob,
        formImage: File,
        productImages: List<File>,
        remarks: String,
        machine: String
    ): Result<Unit> = runCatching {
        val sessionJson = buildJsonObject {
            put("username", session.username)
            put("line", session.line)
        }.toString()

        fun text(v: String): RequestBody =
            v.toRequestBody("text/plain".toMediaTypeOrNull())

        val fields = mapOf(
            "session" to text(sessionJson),
            "date" to text(Ist.productionDate()),
            "shift" to text(Ist.productionShift()),
            "hour_slot" to text(""),
            "line" to text(session.line),
            "machine" to text(machine),
            "plan_id" to text(job.PlanID ?: ""),
            "job_card_no" to text(job.JobCardNo ?: ""),
            "order_no" to text(job.orderNumber),
            "item_name" to text(job.productName),
            "mould_name" to text(job.Mould ?: ""),
            "remarks" to text(remarks),
            "supervisor" to text(session.username)
        )

        suspend fun part(field: String, file: File, maxEdge: Int): MultipartBody.Part {
            val small = PhotoShrink.shrink(file, maxEdge)
            return MultipartBody.Part.createFormData(field, small.name, small.asRequestBody("image/jpeg".toMediaTypeOrNull()))
        }

        val env = api.submitFpa(
            fields = fields,
            formImage = part("fpa_form_image", formImage, PhotoShrink.FORM_EDGE),
            productImages = productImages.map { part("fpa_product_images", it, PhotoShrink.PHOTO_EDGE) }
        )
        if (!env.ok) error(env.error ?: "Upload failed")
    }

    // ── Verify + Hold ───────────────────────────────────────────────────────

    private fun sessionRef() =
        com.jmsocean.qc.data.remote.SessionRef(session.username, session.line)

    suspend fun verifyPending(
        machine: String,
        date: String,
        shift: String
    ): Result<List<com.jmsocean.qc.data.remote.VerifySlot>> = runCatching {
        val env = api.verifyPending(machine = machine, date = date, shift = shift)
        if (!env.ok) error(env.error ?: "Could not load slots")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        offScreen { arr.map { json.decodeFromJsonElement(com.jmsocean.qc.data.remote.VerifySlot.serializer(), it) } }
    }

    suspend fun verifySubmit(
        machine: String,
        date: String,
        shift: String,
        hourSlot: String,
        good: Int,
        reject: Int,
        remarks: String,
        statusOverride: String? = null,
        dprEntryId: Int? = null
    ): Result<Unit> = submitOrQueue(
        "api/qc/verify/submit",
        com.jmsocean.qc.data.remote.VerifySubmitRequest.serializer(),
        com.jmsocean.qc.data.remote.VerifySubmitRequest(
            session = sessionRef(),
            machine = machine,
            dpr_date = date,
            shift = shift,
            hour_slot = hourSlot,
            qc_good_qty = good,
            qc_reject_qty = reject,
            remarks = remarks,
            status_override = statusOverride,
            dpr_entry_id = dprEntryId
        ),
        if (statusOverride != null) "Deviation $machine $hourSlot" else "Verify $machine $hourSlot"
    )

    /** "Verify both": every entry of one hour in a single call. */
    suspend fun verifySubmitBatch(
        items: List<com.jmsocean.qc.data.remote.VerifyBatchItem>
    ): Result<Unit> = submitOrQueue(
        "api/qc/verify/submit-batch",
        com.jmsocean.qc.data.remote.VerifyBatchRequest.serializer(),
        com.jmsocean.qc.data.remote.VerifyBatchRequest(session = sessionRef(), items = items),
        "Verify ${items.firstOrNull()?.machine ?: ""} ${items.firstOrNull()?.hour_slot ?: ""} (${items.size} entries)"
    )

    /** Labels for a checked entry. Not kept offline: the answer says what was queued. */
    suspend fun labelPrint(
        req: com.jmsocean.qc.data.remote.LabelPrintRequest
    ): Result<JsonElement?> = runCatching {
        val body = json.encodeToString(com.jmsocean.qc.data.remote.LabelPrintRequest.serializer(), req)
        val env = api.postJson("api/qc/labels/print", body.toRequestBody("application/json".toMediaTypeOrNull()))
        if (!env.ok) error(env.error ?: "Label print failed")
        env.data
    }

    fun labelSession() = sessionRef()

    suspend fun placeHold(
        machine: String,
        date: String,
        shift: String,
        slot: String,
        jobCardNo: String,
        qtyOnHold: Int?,
        reason: String,
        remarks: String,
        dprEntryId: Int? = null,
        photos: List<File> = emptyList(),
        holdType: String = "HOLD"
    ): Result<Unit> = if (photos.isNotEmpty()) placeHoldWithPhotos(
        machine, date, shift, slot, jobCardNo, qtyOnHold, reason, remarks, dprEntryId, photos, holdType
    ) else submitOrQueue(
        "api/qc/hold",
        com.jmsocean.qc.data.remote.HoldRequest.serializer(),
        com.jmsocean.qc.data.remote.HoldRequest(
            session = sessionRef(),
            machine = machine,
            dpr_date = date,
            shift = shift,
            slot = slot,
            job_card_no = jobCardNo,
            qty_on_hold = qtyOnHold,
            reason = reason,
            remarks = remarks,
            dpr_entry_id = dprEntryId,
            hold_type = holdType
        ),
        "${if (holdType == "REWORK") "Rework" else "Hold"} $machine $slot"
    )

    /** A hold with photos goes straight to the server; the offline queue holds JSON only. */
    private suspend fun placeHoldWithPhotos(
        machine: String, date: String, shift: String, slot: String, jobCardNo: String,
        qtyOnHold: Int?, reason: String, remarks: String, dprEntryId: Int?, photos: List<File>,
        holdType: String = "HOLD"
    ): Result<Unit> = try {
        val sessionJson = buildJsonObject {
            put("username", session.username)
            put("line", session.line)
        }.toString()
        fun text(v: String): RequestBody = v.toRequestBody("text/plain".toMediaTypeOrNull())
        val fields = mapOf(
            "session" to text(sessionJson),
            "machine" to text(machine),
            "dpr_date" to text(date),
            "shift" to text(shift),
            "slot" to text(slot),
            "job_card_no" to text(jobCardNo),
            "qty_on_hold" to text(qtyOnHold?.toString() ?: ""),
            "reason" to text(reason),
            "remarks" to text(remarks),
            "dpr_entry_id" to text(dprEntryId?.toString() ?: ""),
            "hold_type" to text(holdType)
        )
        val parts = photos.take(4).map { PhotoShrink.shrink(it) }.map {
            MultipartBody.Part.createFormData("hold_images", it.name, it.asRequestBody("image/jpeg".toMediaTypeOrNull()))
        }
        val env = api.placeHoldWithPhotos(fields, parts)
        if (env.ok) Result.success(Unit) else Result.failure(Exception(env.error ?: "Hold failed"))
    } catch (_: IOException) {
        Result.failure(Exception("No network. A hold with photos needs a connection: try again, or save it without photos."))
    } catch (e: Exception) {
        Result.failure(Exception(serverErr(e)))
    }

    // ── Issues ──────────────────────────────────────────────────────────────

    /** Pull the real {ok,error} message out of a non-2xx response body. */
    private fun serverErr(e: Throwable): String {
        if (e is retrofit2.HttpException) {
            val body = runCatching { e.response()?.errorBody()?.string() }.getOrNull()
            val msg = body?.takeIf { it.isNotBlank() }?.let {
                runCatching { json.decodeFromString(ApiEnvelope.serializer(), it).error }.getOrNull()
            }
            return msg ?: "Server error (HTTP ${e.code()})"
        }
        return e.message ?: "Failed"
    }

    suspend fun issues(machine: String, status: String?): Result<List<MaterialIssue>> = try {
        val env = api.materialIssues(machine.ifBlank { null }, status)
        if (!env.ok) throw Exception(env.error ?: "Could not load issues")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        Result.success(arr.map { json.decodeFromJsonElement(MaterialIssue.serializer(), it) })
    } catch (e: Exception) {
        Result.failure(Exception(serverErr(e)))
    }

    suspend fun createIssue(
        machine: String,
        description: String,
        severity: String,
        assignedRole: String,
        assignedName: String,
        jobCardNo: String
    ): Result<Unit> = runCatching {
        fun text(v: String): RequestBody = v.toRequestBody("text/plain".toMediaTypeOrNull())
        val sessionJson = buildJsonObject {
            put("username", session.username); put("line", session.line)
        }.toString()
        val env = api.createIssue(
            mapOf(
                "session" to text(sessionJson),
                "machine" to text(machine),
                "issue_description" to text(description),
                "severity" to text(severity),
                "assigned_to_role" to text(assignedRole),
                "assigned_to_name" to text(assignedName),
                "job_card_no" to text(jobCardNo)
            )
        )
        if (!env.ok) error(env.error ?: "Could not raise issue")
    }

    // ── Raised Memo ───────────────────────────────────────────────────────────

    /** Moulding people (moulding_manager / moulding_ass_manager) of this factory. */
    suspend fun factoryPeople(): Result<List<com.jmsocean.qc.data.remote.FactoryPerson>> = try {
        val env = api.factoryPeople()
        if (!env.ok) throw Exception(env.error ?: "Could not load people")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        Result.success(arr.map { json.decodeFromJsonElement(com.jmsocean.qc.data.remote.FactoryPerson.serializer(), it) })
    } catch (e: Exception) {
        Result.failure(Exception(serverErr(e)))
    }

    /** Memos raised on a machine (all statuses), newest first, with their progress. */
    suspend fun memos(machine: String): Result<List<RaisedMemo>> = try {
        val env = api.memos(machine)
        if (!env.ok) throw Exception(env.error ?: "Could not load memos")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull ?: ""
        Result.success(arr.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val steps = (o["action_history"] as? JsonArray)?.mapNotNull { h ->
                val ho = h as? JsonObject ?: return@mapNotNull null
                MemoStep(ho.str("action"), ho.str("by"), ho.str("at"), ho.str("notes"))
            } ?: emptyList()
            RaisedMemo(
                memoNo = o.str("memo_no"),
                planId = o.str("plan_id"),
                description = o.str("issue_description"),
                severity = o.str("severity"),
                status = o.str("status"),
                createdBy = o.str("created_by"),
                createdAt = o.str("created_at"),
                mentioned = o.str("mentioned_name"),
                mediaCount = (o["media_urls"] as? JsonArray)?.size ?: 0,
                steps = steps
            )
        })
    } catch (e: Exception) {
        Result.failure(Exception(serverErr(e)))
    }

    /** Raise a memo to Moulding with job context, multi-media and an @mention. */
    suspend fun createMemo(
        machine: String,
        job: QueueJob?,
        description: String,
        severity: String,
        remarks: String,
        mentionedName: String,
        mentionedRole: String,
        images: List<File>,
        video: File?
    ): Result<String> = try {
        fun text(v: String): RequestBody = v.toRequestBody("text/plain".toMediaTypeOrNull())
        val sessionJson = buildJsonObject {
            put("username", session.username); put("line", session.line)
        }.toString()
        val descFull = if (remarks.isBlank()) description else "$description\n\nRemarks: $remarks"
        val fields = buildMap {
            put("session", text(sessionJson))
            put("machine", text(machine))
            put("issue_description", text(descFull))
            put("severity", text(severity))
            put("shift", text(Ist.productionShift()))
            put("report_date", text(Ist.productionDate()))
            job?.let {
                put("job_card_no", text(it.JobCardNo ?: ""))
                put("plan_id", text(it.PlanID ?: ""))
                put("order_no", text(it.orderNumber))
                put("mould_name", text(it.Mould ?: ""))
            }
            if (mentionedName.isNotBlank()) {
                put("mentioned_name", text(mentionedName))
                put("mentioned_role", text(mentionedRole))
            }
        }
        fun part(f: File, mime: String): MultipartBody.Part =
            MultipartBody.Part.createFormData("media_files", f.name, f.asRequestBody(mime.toMediaTypeOrNull()))
        val parts = buildList {
            images.forEach { add(part(PhotoShrink.shrink(it), "image/jpeg")) }
            video?.let { add(part(it, "video/mp4")) }
        }
        val env = api.createMemo(fields, parts)
        if (!env.ok) throw Exception(env.error ?: "Could not raise memo")
        val memoNo = (env.data as? JsonObject)?.get("memo_no")?.jsonPrimitive?.contentOrNull ?: ""
        Result.success(memoNo)
    } catch (e: Exception) {
        Result.failure(Exception(serverErr(e)))
    }

    // ── Dashboard ───────────────────────────────────────────────────────────

    suspend fun dashboardKpis(date: String?, machine: String): Result<Kpis> = runCatching {
        val env = api.dashboardKpis(date, machine.ifBlank { null })
        if (!env.ok) error(env.error ?: "Could not load KPIs")
        val o = env.data as? JsonObject ?: JsonObject(emptyMap())
        fun num(k: String): Int =
            o[k]?.jsonPrimitive?.contentOrNull?.toDoubleOrNull()?.toInt() ?: 0
        Kpis(
            production = num("production"),
            accepted = num("accepted"),
            rejected = num("rejected"),
            rejectionRate = o["rejection_rate"]?.jsonPrimitive?.contentOrNull ?: "0",
            activeIssues = num("active_issues"),
            fpaDone = num("fpa_done"),
            activeHolds = num("active_holds"),
            heldMachines = num("held_machines")
        )
    }

    // ── QC hourly filling (DPR submit) ──────────────────────────────────────

    suspend fun submitDpr(
        job: QueueJob,
        date: String,
        shift: String,
        hourSlot: String,
        shots: Int,
        rejectQty: Int,
        downtimeMin: Int,
        colour: String,
        remarks: String,
        rejectBreakup: String,
        downtimeBreakup: String
    ): Result<Unit> {
        val good = (shots - rejectQty).coerceAtLeast(0)
        // Mirror the web form: fold Color / Rej[…] / DT[…] breakdowns into Remarks.
        val breakdowns = buildList {
            if (colour.isNotBlank()) add("Color=$colour")
            if (rejectBreakup.isNotBlank()) add("Rej[$rejectBreakup]")
            if (downtimeBreakup.isNotBlank()) add("DT[$downtimeBreakup]")
        }
        val fullRemarks = when {
            breakdowns.isEmpty() -> remarks
            remarks.isNotBlank() -> remarks + " | " + breakdowns.joinToString(" | ")
            else -> breakdowns.joinToString(" | ")
        }
        return submitOrQueue(
            "api/dpr/submit",
            com.jmsocean.qc.data.remote.DprSubmitRequest.serializer(),
            com.jmsocean.qc.data.remote.DprSubmitRequest(
                session = sessionRef(),
                entry = com.jmsocean.qc.data.remote.DprEntry(
                    date = date, shift = shift, hourSlot = hourSlot,
                    shots = shots, goodQty = good, rejectQty = rejectQty,
                    downtimeMin = downtimeMin, remarks = fullRemarks,
                    planId = job.PlanID ?: "", machine = job.Machine ?: session.machine,
                    orderNo = job.orderNumber, mouldNo = job.mouldForEntry,
                    jobCardNo = job.JobCardNo ?: "", colour = colour,
                    rejectBreakup = rejectBreakup,
                    downtimeBreakup = downtimeBreakup
                )
            ),
            "QC $hourSlot"
        )
    }

    // ── Colour produced / pending balance ───────────────────────────────────

    suspend fun colourBalance(planId: String): Result<List<ColourBalance>> = runCatching {
        if (planId.isBlank()) return@runCatching emptyList()
        val env = api.colourBalance(planId)
        if (!env.ok) error(env.error ?: "Could not load colour balance")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        arr.map { json.decodeFromJsonElement(ColourBalance.serializer(), it) }
    }

    // ── QC job setup (STD vs Act, twice per shift) ──────────────────────────

    /** One saved setup period (the Act values a user entered). */
    data class SavedSetup(val actWeight: String, val actCycleTime: String, val actCavity: String, val by: String?)

    /** STD (from mould master) + both setup periods for a job/shift. */
    data class JobSetupData(
        val stdWeight: String,
        val stdCycleTime: String,
        val stdCavity: String,
        val period1: SavedSetup?,
        val period2: SavedSetup?
    )

    private fun JsonObject.str(key: String): String {
        val v = this[key] ?: return ""
        return (v as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull ?: ""
    }
    private fun parseSetup(el: JsonElement?): SavedSetup? {
        val o = el as? JsonObject ?: return null
        return SavedSetup(o.str("act_weight"), o.str("act_cycle_time"), o.str("act_cavity"), o.str("setup_by").ifBlank { null })
    }

    // ── Online QC Report (2-hour slot Visual / Colour / Function-Fitment) ────

    suspend fun onlineReport(
        machine: String, date: String, shift: String
    ): Result<com.jmsocean.qc.data.remote.OnlineReportResponse> = runCatching {
        val r = api.onlineReport(machine, date, shift)
        if (!r.ok) error(r.error ?: "Could not load QC report")
        r
    }

    /** Upsert one slot's checks. Only include a check's fields when its status is set. */
    suspend fun saveOnlineSlot(
        machine: String, date: String, shift: String, slot: String,
        job: com.jmsocean.qc.data.remote.OnlineJob?,
        visualStatus: String?, visualProblem: String, visualRemarks: String,
        colourStatus: String?, colourProblem: String, colourRemarks: String,
        ffStatus: String?, ffProblem: String
    ): Result<Unit> = runCatching {
        val fields = mutableMapOf(
            "session" to json.encodeToString(
                com.jmsocean.qc.data.remote.SessionRef.serializer(), sessionRef()
            ),
            "machine" to machine,
            "dpr_date" to date,
            "shift" to shift,
            "slot" to slot,
            "job_card_no" to (job?.job_card_no ?: ""),
            "order_no" to (job?.order_no ?: ""),
            "item_name" to (job?.item_name ?: ""),
            "mould_name" to (job?.mould_name ?: "")
        )
        if (visualStatus != null) {
            fields["visual_status"] = visualStatus
            fields["visual_problem"] = visualProblem
            fields["visual_remarks"] = visualRemarks
        }
        if (colourStatus != null) {
            fields["colour_status"] = colourStatus
            fields["colour_problem"] = colourProblem
            fields["colour_remarks"] = colourRemarks
        }
        if (ffStatus != null) {
            fields["ff_status"] = ffStatus
            fields["ff_problem"] = ffProblem
        }
        val env = api.saveOnlineSlot(fields)
        if (!env.ok) error(env.error ?: "Save failed")
    }

    // ── Compliance grid ─────────────────────────────────────────────────────

    suspend fun compliance(date: String, shift: String, machine: String?): Result<ComplianceGrid> = runCatching {
        val env = api.compliance(date, shift, machine?.ifBlank { null })
        if (!env.ok) error(env.error ?: "Could not load compliance")
        val obj = env.data as? JsonObject ?: JsonObject(emptyMap())
        val slots = (obj["slots"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull } ?: emptyList()
        val linesObj = obj["lines"] as? JsonObject ?: JsonObject(emptyMap())
        val lines = linesObj.entries.map { (lineName, arr) ->
            val rows = (arr as? JsonArray)?.mapNotNull { rowEl ->
                val ro = rowEl as? JsonObject ?: return@mapNotNull null
                val machineName = ro["machine"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                val slotsObj = ro["slots"] as? JsonObject ?: JsonObject(emptyMap())
                val cells = slots.associateWith { s ->
                    when (val cell = slotsObj[s]) {
                        is JsonObject -> cell["status"]?.jsonPrimitive?.contentOrNull ?: "MISSING"
                        is JsonPrimitive -> cell.contentOrNull ?: "MISSING"
                        else -> "PENDING"
                    }
                }
                ComplianceRow(
                    machineName, cells,
                    qcSupervisor = ro["qc_supervisor"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    qcIncharge = ro["qc_incharge"]?.jsonPrimitive?.contentOrNull.orEmpty()
                )
            } ?: emptyList()
            ComplianceLine(lineName, rows)
        }.sortedWith { a, b -> naturalMachineComparator.compare(a.name, b.name) }
        ComplianceGrid(slots, lines)
    }

    // ── Recent QC slot entries ──────────────────────────────────────────────

    suspend fun recentSlots(machine: String): Result<List<com.jmsocean.qc.data.remote.RecentSlot>> = runCatching {
        if (machine.isBlank()) return@runCatching emptyList()
        val env = api.recentSlots(machine)
        if (!env.ok) error(env.error ?: "Could not load recent entries")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        offScreen { arr.map { json.decodeFromJsonElement(com.jmsocean.qc.data.remote.RecentSlot.serializer(), it) } }
    }

    // ── QC job setup (STD vs Actual) ────────────────────────────────────────

    suspend fun jobSetup(
        jobCardNo: String, date: String, shift: String, machine: String, mouldName: String
    ): Result<com.jmsocean.qc.data.remote.JobSetupResponse> = runCatching {
        api.jobSetup(jobCardNo, date, shift, machine, mouldName)
    }

    suspend fun saveJobSetup(
        jobCardNo: String, machine: String, date: String, shift: String,
        stdWeight: Double?, actWeight: Double?,
        stdCT: Double?, actCT: Double?,
        stdCavity: Int?, actCavity: Int?,
        stdRunner: Double? = null, actRunner: Double? = null,
        setupPeriod: Int = 1
    ): Result<Unit> = runCatching {
        val env = api.saveJobSetup(
            com.jmsocean.qc.data.remote.JobSetupSaveRequest(
                session = sessionRef(), job_card_no = jobCardNo, machine = machine,
                dpr_date = date, shift = shift,
                std_weight = stdWeight, act_weight = actWeight,
                std_cycle_time = stdCT, act_cycle_time = actCT,
                std_cavity = stdCavity, act_cavity = actCavity,
                std_runner_weight = stdRunner, act_runner_weight = actRunner,
                setup_period = setupPeriod
            )
        )
        if (!env.ok) error(env.error ?: "Setup save failed")
    }

    // ── QC slot process check (Visual / Colour / Function-Fitment) ──────────

    suspend fun submitSlotCheck(
        machine: String, date: String, shift: String, slot: String,
        job: com.jmsocean.qc.data.remote.QueueJob, colour: String? = null,
        visualStatus: String?, visualProblem: String?, visualRemarks: String?,
        colourStatus: String?, colourProblem: String?, colourRemarks: String?,
        ffStatus: String?, ffProblem: String?, ffPhoto: File?
    ): Result<Unit> = runCatching {
        fun text(v: String): RequestBody = v.toRequestBody("text/plain".toMediaTypeOrNull())
        val sessionJson = buildJsonObject {
            put("username", session.username); put("line", session.line)
        }.toString()
        val fields = buildMap {
            put("session", text(sessionJson))
            put("machine", text(machine))
            put("dpr_date", text(date))
            put("shift", text(shift))
            put("slot", text(slot))
            put("job_card_no", text(job.JobCardNo ?: ""))
            put("order_no", text(job.orderNumber))
            put("item_name", text(job.productName))
            put("mould_name", text(job.Mould ?: ""))
            colour?.let { put("colour", text(it)) }
            visualStatus?.let { put("visual_status", text(it)) }
            visualProblem?.let { put("visual_problem", text(it)) }
            visualRemarks?.let { put("visual_remarks", text(it)) }
            colourStatus?.let { put("colour_status", text(it)) }
            colourProblem?.let { put("colour_problem", text(it)) }
            colourRemarks?.let { put("colour_remarks", text(it)) }
            ffStatus?.let { put("ff_status", text(it)) }
            ffProblem?.let { put("ff_problem", text(it)) }
        }
        val photoPart = ffPhoto?.let { PhotoShrink.shrink(it) }?.let {
            MultipartBody.Part.createFormData("ff_photo", it.name, it.asRequestBody("image/jpeg".toMediaTypeOrNull()))
        }
        val env = api.submitSlotCheck(fields, photoPart)
        if (!env.ok) error(env.error ?: "Slot check failed")
    }

    // ── QC compliance summary (same data as the web DPR Compliance, Process = QC) ──

    suspend fun qcSummary(date: String, shift: String): Result<com.jmsocean.qc.data.remote.QcMatrix> = runCatching {
        val r = api.qcSummaryMatrix(date, date, shift)
        if (!r.ok) error(r.error ?: "Could not load QC compliance")
        r.data ?: com.jmsocean.qc.data.remote.QcMatrix()
    }

    // ── QC line team ────────────────────────────────────────────────────────

    /** Team of each of the user's lines for date/shift + the lines still missing one. */
    suspend fun lineTeam(date: String, shift: String): Result<com.jmsocean.qc.data.remote.LineTeamResponse> = runCatching {
        val r = try {
            api.lineTeam(date, shift, session.line)
        } catch (e: retrofit2.HttpException) {
            // Server not updated yet (no line-team API) → don't lock the app.
            if (e.code() == 404) return@runCatching com.jmsocean.qc.data.remote.LineTeamResponse(ok = true)
            throw e
        }
        if (!r.ok) error(r.error ?: "Could not load QC shift team")
        r
    }

    suspend fun saveLineTeam(line: String, date: String, shift: String, supervisor: String, incharge: String): Result<Unit> = runCatching {
        val env = api.saveLineTeam(
            com.jmsocean.qc.data.remote.LineTeamSaveRequest(
                session = sessionRef(), line = line, dpr_date = date, shift = shift,
                qc_supervisor = supervisor, qc_incharge = incharge
            )
        )
        if (!env.ok) error(env.error ?: "Could not save QC shift team")
    }

    // ── QC shift team ───────────────────────────────────────────────────────

    suspend fun shiftTeam(machine: String, date: String, shift: String): Result<List<com.jmsocean.qc.data.remote.ShiftTeamMember>> = runCatching {
        val env = api.shiftTeam(machine, date, shift)
        if (!env.ok) error(env.error ?: "Could not load shift team")
        val arr = env.data as? JsonArray ?: JsonArray(emptyList())
        arr.map { json.decodeFromJsonElement(com.jmsocean.qc.data.remote.ShiftTeamMember.serializer(), it) }
    }

    suspend fun addShiftTeam(machine: String, date: String, shift: String, role: String, name: String): Result<Unit> = runCatching {
        val env = api.addShiftTeam(
            com.jmsocean.qc.data.remote.ShiftTeamAddRequest(
                session = sessionRef(), machine = machine, dpr_date = date, shift = shift,
                role = role, employee_name = name
            )
        )
        if (!env.ok) error(env.error ?: "Could not save shift team")
    }

    fun logout() {
        session.clear()
        keptMachines = null
        keptQueues.clear()
        Network.cookieJar.clear()
        activeJob = null
    }
}
