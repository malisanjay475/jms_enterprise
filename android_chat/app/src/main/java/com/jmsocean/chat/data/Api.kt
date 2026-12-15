package com.jmsocean.chat.data

import com.jmsocean.chat.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit

class ApiError(message: String, val status: Int = 0) : IOException(message)

/** The MAIN server's chat API. Every call sends the chat session as a Bearer token. */
object Api {
    val base: String = BuildConfig.BASE_URL.trimEnd('/')

    val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false; isLenient = true }
    private val JSON = "application/json".toMediaType()

    /** Emits when the server says the session is gone (401): the app shows Login. */
    private val _signedOut = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val signedOut = _signedOut.asSharedFlow()

    private val auth = Interceptor { chain ->
        val b = chain.request().newBuilder()
        Session.token?.let { b.header("Authorization", "Bearer $it") }
        b.header("User-Agent", "JMSChatApp/${BuildConfig.VERSION_NAME} (Android)")
        chain.proceed(b.build())
    }

    val client: OkHttpClient = OkHttpClient.Builder()
        .addInterceptor(auth)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    /** For the live stream: no read timeout (the server sends a heartbeat every 20 s). */
    val streamClient: OkHttpClient = client.newBuilder().readTimeout(0, TimeUnit.SECONDS).build()

    private suspend fun call(method: String, path: String, body: RequestBody? = null): String = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(base + path).method(method, body).build()
        client.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (resp.code == 401 && Session.signedIn) {
                Session.clear()
                _signedOut.tryEmit(Unit)
            }
            if (!resp.isSuccessful) {
                val msg = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
                throw ApiError(msg ?: "Server error (${resp.code})", resp.code)
            }
            text
        }
    }

    private suspend inline fun <reified T> get(path: String): T = json.decodeFromString(call("GET", path))
    private suspend inline fun <reified T> post(path: String, body: JsonObject): T =
        json.decodeFromString(call("POST", path, body.toString().toRequestBody(JSON)))

    // ---- sign-in ----
    suspend fun login(username: String, password: String): LoginReply {
        val body = buildJsonObject {
            put("username", username); put("password", password)
            put("device_id", Session.deviceId())
            put("device_name", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim().take(60))
        }
        return try {
            // publicCall: a 409 { set_password: true } must reach the screen, not just its message.
            json.decodeFromString(publicCall("POST", "/api/chat-app/login", body.toString().toRequestBody(JSON)))
        } catch (e: IOException) {
            LoginReply(ok = false, error = e.message)
        }
    }

    suspend fun logout() { runCatching { call("POST", "/api/chat-app/logout", "{}".toRequestBody(JSON)) } }

    /**
     * Delete my account (password asked again). publicCall, not call(): a wrong password is a
     * 401 here and must show its message, not sign the user out.
     */
    suspend fun deleteAccount(password: String): DeleteAccountReply = try {
        json.decodeFromString(publicCall("POST", "/api/chat/account/delete",
            buildJsonObject { put("password", password) }.toString().toRequestBody(JSON)))
    } catch (e: ApiError) {
        DeleteAccountReply(error = e.message)
    } catch (e: IOException) {
        DeleteAccountReply(error = "No connection. Check your internet and try again.")
    } catch (e: Exception) {
        DeleteAccountReply(error = "Could not delete the account. Please try again.")
    }

    // ---- sign-up (no session yet; chatSignup.js) ----
    /** Like call(), but an error answer is returned too: its JSON says what to do next. */
    private suspend fun publicCall(method: String, path: String, body: RequestBody? = null): String = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(base + path).method(method, body).build()
        client.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful && runCatching { json.parseToJsonElement(text).jsonObject }.isFailure) {
                throw ApiError("Server error (${resp.code})", resp.code)
            }
            text
        }
    }

    suspend fun signup(name: String, mobile: String, designation: String, department: String, hod: String): SignupReply = try {
        val body = buildJsonObject {
            put("name", name); put("mobile", mobile); put("designation", designation)
            put("department", department); put("hod_name", hod)
        }
        json.decodeFromString(publicCall("POST", "/api/chat-app/signup", body.toString().toRequestBody(JSON)))
    } catch (e: IOException) {
        SignupReply(error = "No connection. Check your internet and try again.")
    }

    suspend fun signupStatus(token: String): SignupStatus? = runCatching {
        json.decodeFromString<SignupStatus>(
            publicCall("GET", "/api/chat-app/signup/status?token=" + java.net.URLEncoder.encode(token, "UTF-8"))
        )
    }.getOrNull()

    /** First password of an approved account; signs in like login(). Needs the request token or the mobile. */
    suspend fun setPassword(username: String, password: String, token: String?, mobile: String?): LoginReply = try {
        val body = buildJsonObject {
            put("username", username); put("password", password)
            if (token != null) put("token", token)
            if (mobile != null) put("mobile", mobile)
            put("device_id", Session.deviceId())
            put("device_name", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim().take(60))
        }
        json.decodeFromString(publicCall("POST", "/api/chat-app/set-password", body.toString().toRequestBody(JSON)))
    } catch (e: IOException) {
        LoginReply(error = "No connection. Check your internet and try again.")
    }

    // ---- chat ----
    suspend fun me(): Me = get("/api/chat/me")
    suspend fun users(): List<ChatUser> = get<UsersReply>("/api/chat/users").users
    suspend fun conversations(): List<Conversation> = get<ConversationsReply>("/api/chat/conversations").conversations
    suspend fun unread(): Int = get<UnreadReply>("/api/chat/unread").unread

    suspend fun messages(convId: String, before: String? = null): MessagesReply =
        get("/api/chat/conversations/$convId/messages" + (before?.let { "?before=" + java.net.URLEncoder.encode(it, "UTF-8") } ?: ""))

    suspend fun openDirect(username: String): Conversation =
        post<ConversationReply>("/api/chat/conversations", buildJsonObject { put("username", username) }).conversation
            ?: throw ApiError("Could not open the chat.")

    suspend fun createGroup(title: String, members: List<String>): Conversation =
        post<ConversationReply>("/api/chat/groups", buildJsonObject {
            put("title", title)
            putJsonArray("members") { members.forEach { add(it) } }
        }).conversation ?: throw ApiError("Could not create the group.")

    suspend fun send(convId: String, text: String, replyTo: String?, syncId: String = UUID.randomUUID().toString()): Message =
        post<MessageReply>("/api/chat/messages", buildJsonObject {
            put("conversation_sync_id", convId)
            put("body", text)
            put("sync_id", syncId)
            put("client_ts", Instant.now().toString())
            if (replyTo != null) put("reply_to_sync_id", replyTo)
        }).message ?: throw ApiError("Message not sent.")

    suspend fun sendFile(convId: String, file: File, fileName: String, mime: String, caption: String, replyTo: String?, syncId: String,
                         ptt: Boolean = false): Message {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("conversation_sync_id", convId)
            .addFormDataPart("sync_id", syncId)
            .addFormDataPart("body", caption)
            .apply { if (ptt) addFormDataPart("ptt", "1") }
            .apply { if (replyTo != null) addFormDataPart("reply_to_sync_id", replyTo) }
            .addFormDataPart("file", fileName, file.asRequestBodyCompat(mime))
            .build()
        return json.decodeFromString<MessageReply>(call("POST", "/api/chat/attachments", form)).message
            ?: throw ApiError("File not sent.")
    }

    suspend fun markRead(convId: String) {
        runCatching { call("POST", "/api/chat/read", buildJsonObject { put("conversation_sync_id", convId) }.toString().toRequestBody(JSON)) }
    }

    suspend fun typing(convId: String) {
        runCatching { call("POST", "/api/chat/typing", buildJsonObject { put("conversation_sync_id", convId) }.toString().toRequestBody(JSON)) }
    }

    suspend fun registerPush(token: String) {
        runCatching {
            call("POST", "/api/chat/fcm/register", buildJsonObject {
                put("token", token); put("app_version", BuildConfig.VERSION_NAME)
            }.toString().toRequestBody(JSON))
        }
    }

    suspend fun unregisterPush(token: String) {
        runCatching { call("POST", "/api/chat/fcm/unregister", buildJsonObject { put("token", token) }.toString().toRequestBody(JSON)) }
    }

    suspend fun pushStatus(): PushStatus = get("/api/chat/fcm/status")

    // ---- team: handover, check-in, translate, voice-to-text ----
    suspend fun handover(convId: String, running: String, problems: String, pendingQc: String, notes: String): Message =
        json.decodeFromString<MessageReply>(call("POST", "/api/chat/handover", jsonBody("conversation_sync_id" to convId,
            "running" to running, "problems" to problems, "pending_qc" to pendingQc, "notes" to notes))).message ?: throw ApiError("Not posted.")
    suspend fun checkin(convId: String, lat: Double, lng: Double, acc: Float): Message =
        json.decodeFromString<MessageReply>(call("POST", "/api/chat/checkin", jsonBody("conversation_sync_id" to convId,
            "lat" to lat, "lng" to lng, "acc" to acc))).message ?: throw ApiError("Not posted.")
    suspend fun translate(messageId: String, to: String): String =
        json.decodeFromString<TextReply>(call("POST", "/api/chat/messages/$messageId/translate", jsonBody("to" to to))).text
    suspend fun transcribe(messageId: String): String =
        json.decodeFromString<TextReply>(call("POST", "/api/chat/messages/$messageId/transcribe", "{}".toRequestBody(JSON))).text

    // ---- JMS Bot ----
    suspend fun command(convId: String, text: String): Message =
        json.decodeFromString<MessageReply>(call("POST", "/api/chat/command", jsonBody("conversation_sync_id" to convId, "text" to text))).message
            ?: throw ApiError("No answer.")
    suspend fun ack(messageId: String): AckReply = json.decodeFromString(call("POST", "/api/chat/messages/$messageId/ack", "{}".toRequestBody(JSON)))
    suspend fun raiseTicket(convId: String, messageId: String?, machine: String, problem: String, priority: String): TicketRef =
        json.decodeFromString<TicketReply>(call("POST", "/api/chat/maintenance", jsonBody("conversation_sync_id" to convId,
            "message_sync_id" to messageId, "machine" to machine, "problem" to problem, "priority" to priority))).ticket ?: TicketRef()
    suspend fun approvals(): ApprovalsReply = get("/api/chat/approvals")
    suspend fun approvalAction(id: Int, action: String, remarks: String) {
        call("POST", "/api/chat/approvals/$id/action", jsonBody("action" to action, "remarks" to remarks))
    }

    // ---- urgent / announcement / poll ----
    suspend fun sendSpecial(convId: String, text: String, urgent: Boolean = false, announcement: Boolean = false,
                            poll: Triple<String, List<String>, Boolean>? = null): Message =
        post<MessageReply>("/api/chat/messages", buildJsonObject {
            put("conversation_sync_id", convId)
            put("body", text)
            put("sync_id", UUID.randomUUID().toString())
            put("client_ts", Instant.now().toString())
            if (urgent) put("urgent", true)
            if (announcement) put("announcement", true)
            if (poll != null) put("poll", buildJsonObject {
                put("question", poll.first)
                putJsonArray("options") { poll.second.forEach { add(it) } }
                put("multi", poll.third)
            })
        }).message ?: throw ApiError("Message not sent.")

    suspend fun vote(messageId: String, options: List<Int>): Message =
        json.decodeFromString<MessageReply>(call("POST", "/api/chat/messages/$messageId/vote", jsonBody("options" to options))).message
            ?: throw ApiError("Vote not saved.")

    suspend fun pins(convId: String): List<Message> = get<PinsReply>("/api/chat/conversations/$convId/pins").pins
    suspend fun pinMessage(messageId: String, on: Boolean) { call(if (on) "POST" else "DELETE", "/api/chat/messages/$messageId/pin", if (on) "{}".toRequestBody(JSON) else null) }

    // ---- tasks ----
    suspend fun createTodo(convId: String, messageId: String?, title: String, assignee: String, dueAt: String?) {
        call("POST", "/api/chat/todos", jsonBody("conversation_sync_id" to convId, "message_sync_id" to messageId,
            "title" to title, "assignee" to assignee, "due_at" to dueAt))
    }
    suspend fun todos(): List<Todo> = get<TodosReply>("/api/chat/todos").todos
    suspend fun todoDone(id: String, done: Boolean) { call("POST", "/api/chat/todos/$id/done", jsonBody("done" to done)) }

    // ---- scheduled ----
    suspend fun schedule(convId: String, text: String, sendAt: String) {
        call("POST", "/api/chat/scheduled", jsonBody("conversation_sync_id" to convId, "body" to text, "send_at" to sendAt))
    }

    // ---- quiet hours ----
    suspend fun chatSettings(): ChatSettings = get("/api/chat/settings")
    suspend fun saveQuiet(from: String, to: String): ChatSettings =
        json.decodeFromString(call("PUT", "/api/chat/settings", jsonBody("quiet_from" to from, "quiet_to" to to)))

    // ---- IT Helpdesk ----
    suspend fun itMe(): ItMeReply = get("/api/chat/it/me")
    suspend fun itTickets(view: String, status: String): ItListReply = get("/api/chat/it/tickets?view=$view&status=$status")
    suspend fun itTicket(ref: String): ItDetailReply = get("/api/chat/it/tickets/${java.net.URLEncoder.encode(ref, "UTF-8")}")
    suspend fun itRaise(title: String, description: String, category: String, priority: String, location: String, contact: String, photo: String?): TicketRef =
        json.decodeFromString<TicketReply>(call("POST", "/api/chat/it/tickets", jsonBody("title" to title, "description" to description,
            "category" to category, "priority" to priority, "location" to location, "contact" to contact, "photo" to photo))).ticket ?: TicketRef()
    suspend fun itAction(ref: String, vararg kv: Pair<String, Any?>) {
        call("POST", "/api/chat/it/tickets/${java.net.URLEncoder.encode(ref, "UTF-8")}/action", jsonBody(*kv))
    }
    suspend fun itComment(ref: String, text: String, photo: String?, internal: Boolean) {
        call("POST", "/api/chat/it/tickets/${java.net.URLEncoder.encode(ref, "UTF-8")}/comment", jsonBody("text" to text, "photo" to photo, "internal" to internal))
    }

    // ---- Visitors (gate visitors: book, approve, today at the gate) ----
    private fun enc(v: String) = java.net.URLEncoder.encode(v, "UTF-8")
    suspend fun vmMe(): VmMeReply = get("/api/chat/visitors/me")
    suspend fun vmVisits(view: String, from: String = "", to: String = "", status: String = "", q: String = "",
                         page: Int = 1, history: Boolean = false, factory: Int? = null): VmListReply =
        get("/api/chat/visitors/visits?view=${enc(view)}&from=${enc(from)}&to=${enc(to)}&status=${enc(status)}&q=${enc(q)}" +
            if (view == "all") "&page=$page&size=25&history=${if (history) 1 else 0}&factory=${factory ?: ""}" else "")
    suspend fun vmVisit(ref: String): VmDetailReply = get("/api/chat/visitors/visits/${enc(ref)}")
    suspend fun vmStats(): VmStatsReply = get("/api/chat/visitors/stats")
    suspend fun vmPhoto(ref: String): String? = get<VmPhotoReply>("/api/chat/visitors/visits/${enc(ref)}/photo").photo
    suspend fun vmAction(ref: String, action: String, note: String = "") {
        call("POST", "/api/chat/visitors/visits/${enc(ref)}/action", jsonBody("action" to action, "note" to note.ifBlank { null }))
    }
    suspend fun vmUsers(q: String): VmUsersReply = get("/api/chat/visitors/users?q=${enc(q)}")
    suspend fun vmPasses(ref: String): VmPassesReply = get("/api/chat/visitors/visits/${enc(ref)}/passes")
    suspend fun vmCheckin(ref: String, people: Int, passes: List<Int>) {
        call("POST", "/api/chat/visitors/visits/${enc(ref)}/action", jsonBody("action" to "checkin", "people" to people, "passes" to passes))
    }
    suspend fun vmBook(vararg kv: Pair<String, Any?>): VmBooked =
        json.decodeFromString<VmBookReply>(call("POST", "/api/chat/visitors/visits", jsonBody(*kv))).visit

    // ---- My HR (KRA goals, daily checklist, appraisal) ----
    private fun q(v: String) = java.net.URLEncoder.encode(v, "UTF-8")
    suspend fun hrMe(): HrMeReply = get("/api/chat/hr/me")
    suspend fun hrChecklist(user: Int?, date: String): HrChecklistReply =
        get("/api/chat/hr/checklist?date=${q(date)}${user?.let { "&user=$it" } ?: ""}")
    suspend fun hrSaveChecklist(user: Int?, date: String, entries: List<Triple<Int, String, String>>): HrChecklistReply {
        val body = buildJsonObject {
            if (user != null) put("user", user)
            put("date", date)
            putJsonArray("entries") {
                entries.forEach { (id, status, remarks) ->
                    add(buildJsonObject { put("assignment_item_id", id); put("status", status); put("remarks", remarks) })
                }
            }
        }
        return post("/api/chat/hr/checklist", body)
    }
    suspend fun hrGoals(user: Int?, period: String): HrPeriodReply =
        get("/api/chat/hr/goals?period=${q(period)}${user?.let { "&user=$it" } ?: ""}")
    suspend fun hrAppraisal(user: Int?, period: String): HrPeriodReply =
        get("/api/chat/hr/appraisal?period=${q(period)}${user?.let { "&user=$it" } ?: ""}")
    suspend fun hrGoalActual(id: Int, actual: Double?, comment: String): HrPeriodReply =
        json.decodeFromString(call("POST", "/api/chat/hr/goals/$id/actual", jsonBody("actual_value" to actual, "comment" to comment)))
    suspend fun hrGoalReview(id: Int, score: Double?, comment: String): HrPeriodReply =
        json.decodeFromString(call("POST", "/api/chat/hr/goals/$id/review", jsonBody("manager_score" to score, "comment" to comment)))
    suspend fun hrSelfReview(period: String, rating: Int, comment: String): HrPeriodReply =
        json.decodeFromString(call("POST", "/api/chat/hr/appraisal/self", jsonBody("period" to period, "self_rating" to rating, "self_comment" to comment)))
    suspend fun hrManagerReview(user: Int, period: String, rating: Int, comment: String, strengths: String, improve: String): HrPeriodReply =
        json.decodeFromString(call("POST", "/api/chat/hr/appraisal/manager", jsonBody("user" to user, "period" to period, "manager_rating" to rating,
            "manager_comment" to comment, "strengths" to strengths, "improvements" to improve)))
    suspend fun hrTeam(period: String): HrTeamReply = get("/api/chat/hr/team?period=${q(period)}")
    suspend fun hrOrg(): HrOrgReply = get("/api/chat/hr/org")
    suspend fun hrFeedback(user: Int?): HrFeedbackReply = get("/api/chat/hr/feedback${user?.let { "?user=$it" } ?: ""}")
    suspend fun hrGiveFeedback(user: Int, kind: String, text: String, private: Boolean): HrFeedbackReply =
        json.decodeFromString(call("POST", "/api/chat/hr/feedback", jsonBody("user" to user, "kind" to kind, "text" to text, "private" to private)))
    suspend fun hrDocuments(): HrDocsReply = get("/api/chat/hr/documents")
    suspend fun hrUploadDocument(type: String, title: String, fileName: String, dataUrl: String): HrDocsReply =
        json.decodeFromString(call("POST", "/api/chat/hr/documents", jsonBody("doc_type" to type, "title" to title, "file_name" to fileName, "data" to dataUrl)))
    suspend fun hrDeleteDocument(id: Int): HrDocsReply = json.decodeFromString(call("POST", "/api/chat/hr/documents/$id/delete", jsonBody()))
    /* attendance + leave (HRMS phase 2) */
    suspend fun hrAttendance(user: Int?, month: String): HrAttMonth =
        get("/api/chat/hr/attendance/month?month=${q(month)}${user?.let { "&user=$it" } ?: ""}")
    suspend fun hrRegularize(day: String, kind: String, inTime: String?, outTime: String?, odHalf: Boolean, reason: String): HrOkReply =
        json.decodeFromString(call("POST", "/api/chat/hr/attendance/regularize",
            jsonBody("day" to day, "kind" to kind, "in_time" to inTime, "out_time" to outTime, "od_half" to odHalf, "reason" to reason)))
    suspend fun hrRegularizations(scope: String): HrRegularizationsReply = get("/api/chat/hr/regularizations?scope=${q(scope)}")
    suspend fun hrDecideRegularization(id: Int, approve: Boolean, note: String?): HrOkReply =
        json.decodeFromString(call("POST", "/api/chat/hr/regularizations/$id/decide", jsonBody("approve" to approve, "note" to note)))
    suspend fun hrCancelRegularization(id: Int): HrOkReply = json.decodeFromString(call("POST", "/api/chat/hr/regularizations/$id/cancel", jsonBody()))
    suspend fun hrLeaveBalances(year: Int): HrLeaveBalancesReply = get("/api/chat/hr/leave/balances?year=$year")
    suspend fun hrLeaveRequests(scope: String, year: Int? = null): HrLeaveRequestsReply =
        get("/api/chat/hr/leave/requests?scope=${q(scope)}${year?.let { "&year=$it" } ?: ""}")
    suspend fun hrApplyLeave(code: String, from: String, to: String, half: String, reason: String): HrOkReply =
        json.decodeFromString(call("POST", "/api/chat/hr/leave/apply",
            jsonBody("leave_code" to code, "from_day" to from, "to_day" to to, "half" to half, "reason" to reason)))
    suspend fun hrDecideLeave(id: Int, approve: Boolean, note: String?): HrOkReply =
        json.decodeFromString(call("POST", "/api/chat/hr/leave/requests/$id/decide", jsonBody("approve" to approve, "note" to note)))
    suspend fun hrCancelLeave(id: Int): HrOkReply = json.decodeFromString(call("POST", "/api/chat/hr/leave/requests/$id/cancel", jsonBody()))
    suspend fun hrApprovalsCount(): HrApprovalsCount = get("/api/chat/hr/approvals/count")
    suspend fun hrHolidays(year: Int): HrHolidaysReply = get("/api/chat/hr/holidays?year=$year")
    /* payslips (HRMS phase 3) */
    suspend fun hrPayslips(): HrPayslipsReply = get("/api/chat/hr/payroll/payslips")
    suspend fun hrPayslip(month: String): HrPayslip = get("/api/chat/hr/payroll/payslip?month=${q(month)}")
    suspend fun hrPunchStatus(): HrPunchStatus = get("/api/chat/hr/punch/status")
    suspend fun hrPunch(lat: Double, lng: Double, accuracy: Double, mocked: Boolean, selfie: String?): HrPunchStatus =
        json.decodeFromString(call("POST", "/api/chat/hr/punch", jsonBody("lat" to lat, "lng" to lng, "accuracy" to accuracy, "mocked" to mocked,
            "selfie" to selfie, "app_version" to BuildConfig.VERSION_NAME)))
    suspend fun hrMySalary(): HrMySalaryReply = get("/api/chat/hr/payroll/my-salary")

    // ---- expense claims and company assets (phase 7) ----
    suspend fun hrExpMy(): HrExpMy = get("/api/chat/hr/expenses/my")
    suspend fun hrExpApprovals(): HrExpApprovals = get("/api/chat/hr/expenses/approvals")
    suspend fun hrExpClaim(id: Int): HrExpDetail = get("/api/chat/hr/expenses/claim/$id")
    suspend fun hrExpSave(id: Int?, title: String, lines: List<ExpDraftLine>): HrExpSaveReply = post("/api/chat/hr/expenses/claim", buildJsonObject {
        if (id != null) put("id", id)
        put("title", title)
        putJsonArray("lines") {
            lines.forEach { l ->
                add(buildJsonObject {
                    put("date", l.date); put("category", l.category); put("description", l.description)
                    put("from_place", l.from); put("to_place", l.to)
                    l.amount.toDoubleOrNull()?.let { put("amount", it) }
                    l.km.toDoubleOrNull()?.let { put("km", it) }
                    put("vehicle", l.vehicle)
                    l.fileId?.let { put("file_id", it) }
                })
            }
        }
    })
    suspend fun hrExpSubmit(id: Int): HrExpStatus = json.decodeFromString(call("POST", "/api/chat/hr/expenses/claim/$id/submit", jsonBody()))
    suspend fun hrExpWithdraw(id: Int): HrExpStatus = json.decodeFromString(call("POST", "/api/chat/hr/expenses/claim/$id/withdraw", jsonBody()))
    suspend fun hrExpDelete(id: Int): HrExpStatus = json.decodeFromString(call("POST", "/api/chat/hr/expenses/claim/$id/delete", jsonBody()))
    suspend fun hrExpDecide(id: Int, approve: Boolean, cuts: Map<Int, Double>, note: String, payVia: String?): HrExpStatus =
        post("/api/chat/hr/expenses/claim/$id/decide", buildJsonObject {
            put("action", if (approve) "approve" else "reject")
            put("note", note)
            payVia?.let { put("pay_via", it) }
            put("cuts", buildJsonObject { cuts.forEach { (k, v) -> put(k.toString(), v) } })
        })
    suspend fun hrExpReceipt(dataUrl: String): HrReceiptReply = json.decodeFromString(call("POST", "/api/chat/hr/expenses/receipt", jsonBody("data" to dataUrl)))
    suspend fun hrAssetsMy(): HrAssetsMy = get("/api/chat/hr/assets/my")
    suspend fun hrAssetAck(id: Int): HrExpStatus = json.decodeFromString(call("POST", "/api/chat/hr/assets/issues/$id/ack", jsonBody()))

    /** Downloads a bill into cacheDir/hrdocs (emptied first) so a viewer app can open it. */
    suspend fun hrExpBillFile(ctx: android.content.Context, fileId: Int, mime: String?): File = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(base + "/api/chat/hr/expenses/receipt/$fileId").build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw ApiError("Could not open the bill (${resp.code})", resp.code)
            val dir = File(ctx.cacheDir, "hrdocs").apply { mkdirs() }
            dir.listFiles()?.forEach { it.delete() }
            val ext = when (mime) { "application/pdf" -> "pdf"; "image/png" -> "png"; "image/webp" -> "webp"; else -> "jpg" }
            val f = File(dir, "bill-$fileId.$ext")
            f.outputStream().use { out -> resp.body?.byteStream()?.copyTo(out) ?: throw ApiError("Empty file", resp.code) }
            f
        }
    }
    suspend fun hrPotential(period: String): HrPotentialReply = get("/api/chat/hr/potential?period=${q(period)}")
    suspend fun hrSetPotential(user: Int, period: String, potential: Int): HrPotentialReply =
        json.decodeFromString(call("POST", "/api/chat/hr/potential", jsonBody("user" to user, "period" to period, "potential" to potential)))

    /** Downloads one of my HR documents into cacheDir/hrdocs (emptied first) so a viewer app can open it. */
    suspend fun hrDocumentFile(ctx: android.content.Context, d: HrDoc): File = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(base + "/api/chat/hr/documents/${d.id}/file").build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw ApiError("Could not open the file (${resp.code})", resp.code)
            val dir = File(ctx.cacheDir, "hrdocs").apply { mkdirs() }
            dir.listFiles()?.forEach { it.delete() }
            val f = File(dir, d.file_name.ifBlank { "document" })
            f.outputStream().use { out -> resp.body?.byteStream()?.copyTo(out) ?: throw ApiError("Empty file", resp.code) }
            f
        }
    }

    private fun jsonBody(vararg kv: Pair<String, Any?>) = buildJsonObject {
        kv.forEach { (k, v) ->
            when (v) {
                null -> Unit
                is Boolean -> put(k, v)
                is Number -> put(k, v)
                is List<*> -> putJsonArray(k) { v.forEach { if (it is Number) add(it) else add(it.toString()) } }
                else -> put(k, v.toString())
            }
        }
    }.toString().toRequestBody(JSON)

    // ---- personal attendance ----
    suspend fun attendance(month: String): AttendanceReply = get("/api/chat/attendance?month=$month")
    suspend fun markAttendance(day: String, status: String, inTime: String?, outTime: String?, note: String) {
        call("POST", "/api/chat/attendance", jsonBody("day" to day, "status" to status, "in_time" to inTime, "out_time" to outTime, "note" to note))
    }
    suspend fun clearAttendance(day: String) { call("DELETE", "/api/chat/attendance/$day") }
    suspend fun saveWeeklyOff(days: List<Int>) { call("POST", "/api/chat/attendance/settings", jsonBody("weekly_off" to days)) }

    // ---- reactions, stars, info, forward ----
    suspend fun react(messageId: String, emoji: String): List<Reaction> =
        json.decodeFromString<ReactReply>(call("POST", "/api/chat/messages/$messageId/react", jsonBody("emoji" to emoji))).reactions

    suspend fun star(messageId: String, on: Boolean) { call("POST", "/api/chat/messages/$messageId/star", jsonBody("on" to on)) }
    suspend fun starred(): List<FoundMessage> = get<FoundReply>("/api/chat/starred").results
    suspend fun messageInfo(messageId: String): MessageInfo = get("/api/chat/messages/$messageId/info")

    suspend fun forward(messageId: String, to: List<String>): List<Message> =
        json.decodeFromString<ForwardReply>(call("POST", "/api/chat/forward", jsonBody("message_sync_id" to messageId, "to" to to))).messages

    suspend fun search(q: String, conversation: String? = null): List<FoundMessage> =
        get<FoundReply>("/api/chat/search?q=" + java.net.URLEncoder.encode(q, "UTF-8") +
            (conversation?.let { "&conversation=$it" } ?: "")).results

    // ---- voice calls ----
    suspend fun startCall(to: String): CallReply =
        json.decodeFromString(call("POST", "/api/chat/calls", jsonBody("to" to to)))

    /** accept / decline / end. accept also returns the ICE servers. */
    suspend fun callAction(id: String, action: String): CallReply =
        json.decodeFromString(call("POST", "/api/chat/calls/$id/$action", "{}".toRequestBody(JSON)))

    suspend fun callSignal(id: String, kind: String, data: String) {
        call("POST", "/api/chat/calls/$id/signal", jsonBody("kind" to kind, "data" to data))
    }

    suspend fun callSignals(id: String, after: Long): CallSignalsReply = get("/api/chat/calls/$id/signals?after=$after")

    suspend fun callLog(): List<CallInfo> = get<CallLogReply>("/api/chat/calls").calls

    // ---- group calls (start or join) ----
    suspend fun joinGroupCall(convId: String): GroupCallReply =
        json.decodeFromString(call("POST", "/api/chat/groups/$convId/call", "{}".toRequestBody(JSON)))

    suspend fun roomSignal(roomId: String, to: String, kind: String, data: String) {
        call("POST", "/api/chat/rooms/$roomId/signal", jsonBody("to" to to, "kind" to kind, "data" to data))
    }

    suspend fun roomPoll(roomId: String, after: Long): RoomPoll = get("/api/chat/rooms/$roomId/poll?after=$after")
    suspend fun leaveRoom(roomId: String) { call("POST", "/api/chat/rooms/$roomId/leave", "{}".toRequestBody(JSON)) }
    suspend fun activeRooms(): List<ActiveRoom> = get<ActiveRoomsReply>("/api/chat/rooms/active").rooms

    // ---- pin / archive ----
    suspend fun pin(convId: String, on: Boolean) { call("POST", "/api/chat/conversations/$convId/pin", jsonBody("on" to on)) }
    suspend fun archive(convId: String, on: Boolean) { call("POST", "/api/chat/conversations/$convId/archive", jsonBody("on" to on)) }

    // ---- security: per-chat settings, devices, folders ----
    suspend fun setSecurity(convId: String, disappearSeconds: Int, protected: Boolean) {
        call("PUT", "/api/chat/conversations/$convId/security", jsonBody("disappear_seconds" to disappearSeconds, "protected" to protected))
    }
    suspend fun devices(): List<Device> = get<DevicesReply>("/api/chat/devices").devices
    suspend fun signOutDevice(id: String) { call("POST", "/api/chat/devices/$id/signout", "{}".toRequestBody(JSON)) }
    suspend fun signOutOthers(): Int =
        json.decodeFromString<SignOutReply>(call("POST", "/api/chat/devices/signout-others", "{}".toRequestBody(JSON))).signed_out
    suspend fun folders(): List<ChatFolder> = get<FoldersReply>("/api/chat/folders").folders
    suspend fun createFolder(name: String) { call("POST", "/api/chat/folders", jsonBody("name" to name)) }
    suspend fun setFolderChats(id: String, conversations: List<String>) {
        call("PUT", "/api/chat/folders/$id", jsonBody("conversations" to conversations))
    }
    suspend fun deleteFolder(id: String) { call("DELETE", "/api/chat/folders/$id") }

    // ---- groups ----
    suspend fun renameGroup(convId: String, title: String) { call("PATCH", "/api/chat/groups/$convId", jsonBody("title" to title)) }
    suspend fun addMembers(convId: String, users: List<String>) { call("POST", "/api/chat/groups/$convId/members", jsonBody("members" to users)) }
    suspend fun removeMember(convId: String, user: String) {
        call("DELETE", "/api/chat/groups/$convId/members/" + pathSeg(user))
    }
    suspend fun setGroupAdmin(convId: String, user: String, admin: Boolean) {
        call("POST", "/api/chat/groups/$convId/members/" + pathSeg(user) + "/admin", jsonBody("admin" to admin))
    }
    suspend fun leaveGroup(convId: String) { call("POST", "/api/chat/groups/$convId/leave", "{}".toRequestBody(JSON)) }

    // ---- shared JMS work (link cards) ----
    suspend fun setTask(messageId: String, status: String): TaskStatus =
        json.decodeFromString<TaskReply>(call("POST", "/api/chat/tasks/$messageId", jsonBody("status" to status))).task ?: TaskStatus(status)

    /** Ask the server to push a test notification to my phones. Throws with the reason. */
    suspend fun pushTest() { call("POST", "/api/chat/fcm/test", "{}".toRequestBody(JSON)) }

    /** A name in a URL path: URLEncoder writes a space as "+", which means a space only in query strings. */
    fun pathSeg(s: String): String = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    fun fileUrl(attachmentId: String) = "$base/api/chat/files/$attachmentId"

    /** Profile photo URL; null when the user has none. `v` changes with each new photo. */
    fun avatarUrl(username: String, v: String?) =
        v?.let { "$base/api/chat/avatars/${pathSeg(username)}?v=$it" }

    // ---- profiles ----
    suspend fun myProfile(): Profile = get<ProfileReply>("/api/chat/profile").profile ?: Profile()
    suspend fun profileOf(username: String): Profile =
        get<ProfileReply>("/api/chat/profile/" + pathSeg(username)).profile ?: Profile(username = username)

    suspend fun saveAbout(about: String): Profile = withContext(Dispatchers.IO) {
        json.decodeFromString<ProfileReply>(call("PUT", "/api/chat/profile", buildJsonObject { put("about", about) }.toString().toRequestBody(JSON))).profile ?: Profile()
    }

    /** Ask for a new name; returns the profile and the server's note (e.g. "Sent for approval"). */
    suspend fun saveName(name: String): ProfileReply =
        json.decodeFromString(call("PUT", "/api/chat/profile", jsonBody("name" to name)))

    suspend fun shared(username: String): SharedReply =
        get("/api/chat/profile/" + pathSeg(username) + "/shared")

    suspend fun saveWork(designation: String, department: String): Profile =
        json.decodeFromString<ProfileReply>(call("PUT", "/api/chat/profile", jsonBody("designation" to designation, "department" to department))).profile ?: Profile()

    suspend fun cancelName(): Profile = json.decodeFromString<ProfileReply>(call("DELETE", "/api/chat/profile/name")).profile ?: Profile()

    // ---- name approvals (admin / superadmin) ----
    suspend fun nameRequests(): NameRequestsReply = get("/api/chat/name-requests")
    suspend fun decideName(username: String, approve: Boolean, note: String = "") {
        call("POST", "/api/chat/name-requests/" + pathSeg(username),
            jsonBody("action" to (if (approve) "approve" else "reject"), "note" to note))
    }

    // ---- blue tick (superadmin) ----
    suspend fun setVerified(username: String, verified: Boolean) {
        call("PUT", "/api/chat/verified/" + pathSeg(username), jsonBody("verified" to verified))
    }

    suspend fun uploadPhoto(file: File, mime: String): Profile {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("photo", file.name, file.asRequestBodyCompat(mime)).build()
        return json.decodeFromString<ProfileReply>(call("POST", "/api/chat/profile/photo", form)).profile ?: Profile()
    }

    suspend fun removePhoto(): Profile = json.decodeFromString<ProfileReply>(call("DELETE", "/api/chat/profile/photo")).profile ?: Profile()

    // ---- edit / delete / mute ----
    suspend fun editMessage(id: String, body: String): Message =
        json.decodeFromString<MessageReply>(call("PATCH", "/api/chat/messages/$id", buildJsonObject { put("body", body) }.toString().toRequestBody(JSON))).message
            ?: throw ApiError("Not edited.")

    suspend fun deleteMessage(id: String): Message =
        json.decodeFromString<MessageReply>(call("DELETE", "/api/chat/messages/$id")).message ?: throw ApiError("Not deleted.")

    // ---- block and report (chatSafety.js) ----
    suspend fun block(username: String) { call("POST", "/api/chat/blocks", jsonBody("username" to username)) }
    suspend fun unblock(username: String) {
        call("DELETE", "/api/chat/blocks/" + java.net.URLEncoder.encode(username, "UTF-8").replace("+", "%20"))
    }
    suspend fun report(username: String, messageId: String?, reason: String, details: String, block: Boolean): ReportReply =
        json.decodeFromString(call("POST", "/api/chat/report", jsonBody(
            "username" to username, "message_sync_id" to messageId, "reason" to reason,
            "details" to details.ifBlank { null }, "block" to block
        )))

    /** how: 8h, 1w, always or off. */
    suspend fun mute(convId: String, how: String) {
        call("POST", "/api/chat/conversations/$convId/mute", buildJsonObject { put("for", how) }.toString().toRequestBody(JSON))
    }

    // ---- self-update feed (static, no session needed) ----
    suspend fun appVersion(): AppVersion? = runCatching {
        withContext(Dispatchers.IO) {
            client.newCall(Request.Builder().url("$base/qc-app/chat/version.json?t=${System.currentTimeMillis()}").build())
                .execute().use { r -> if (r.isSuccessful) json.decodeFromString<AppVersion>(r.body!!.string()) else null }
        }
    }.getOrNull()

    fun downloadTo(url: String, dest: File): Boolean {
        client.newCall(Request.Builder().url(url).build()).execute().use { r ->
            if (!r.isSuccessful) return false
            dest.outputStream().use { out -> r.body!!.byteStream().copyTo(out) }
        }
        return true
    }
}

private fun File.asRequestBodyCompat(mime: String): RequestBody {
    val type = mime.toMediaType()
    val bytes = readBytes()
    return bytes.toRequestBody(type)
}
