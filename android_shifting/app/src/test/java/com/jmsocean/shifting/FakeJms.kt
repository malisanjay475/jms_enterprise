package com.jmsocean.shifting

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.json.JSONArray
import org.json.JSONObject
import java.time.OffsetDateTime
import java.util.Collections

/** A small JMS server with made-up jobs. Shifts are booked, so screens show them afterwards. */
class FakeJms {
    data class Col(val name: String, val plan: Int, val produced: Int, val verified: Int, var shifted: Int)
    class Job(
        val id: String, val machine: String, val line: String, val order: String, val jc: String, val client: String,
        val item: String, val mould: String, val std: Int, val pack: String, val status: String, val cols: List<Col>,
        val hold: Boolean = false, val ppc: Boolean = false, val gram: Double = 38.0
    ) {
        val produced get() = cols.sumOf { it.produced }
        val verified get() = cols.sumOf { it.verified }
        val shifted get() = cols.sumOf { it.shifted }
        fun ready(c: Col) = if (hold) 0 else (c.verified - c.shifted).coerceAtLeast(0)
        val ready get() = cols.sumOf { ready(it) }
        fun state(p: Int, r: Int, s: Int) = when { p <= 0 -> "NOT_PRODUCED"; p - s <= 0 -> "SHIFTED"; r <= 0 -> "WAITING_QC"; r < p - s -> "PARTLY"; else -> "READY" }
    }
    class Entry(val id: Int, val job: Job, val colour: String, val qty: Int, val kg: Double, val to: String, val by: String, val label: Int, val total: Int, val at: String)

    private fun ago(min: Long) = OffsetDateTime.now().minusMinutes(min).toString()

    val jobs = listOf(
        Job("101", "HYD-350-1", "Line 1", "OR/26-27/2210", "JC-8841", "Sunrise Retail", "Storage Basket Large", "Basket L 2 cav", 50, "LD Bag", "Running",
            listOf(Col("Royal Blue", 6000, 4120, 3600, 1800), Col("Black", 6000, 2400, 1178, 0), Col("Cherry Red", 3000, 0, 0, 0))),
        Job("102", "HYD-350-2", "Line 1", "OR/26-27/2198", "JC-8827", "Meera Traders", "Dust Pan Deluxe With Long Handle Grip Set", "Dust Pan", 0, "", "Running",
            listOf(Col("Green", 4000, 1500, 900, 200))),
        Job("103", "OM-250-10", "Line 2", "OR/26-27/2187", "JC-8802", "Homeline", "Bathroom Stool", "Stool 2 cav", 12, "Crate", "Running",
            listOf(Col("Ivory", 900, 640, 0, 120)), hold = true, gram = 720.0),
        Job("104", "OM-250-11", "Line 2", "OR/26-27/2150", "JC-8790", "Homeline", "Soap Case", "Soap Case 8 cav", 250, "Woven Bag", "Completed",
            listOf(Col("Pink", 10000, 10000, 10000, 9760)), ppc = true, gram = 14.0),
        Job("105", "AKAR-160-3", "Line 3", "OR/26-27/2230", "JC-8850", "City Mart", "Mug 1.5 L", "Mug 1.5", 40, "LD Bag", "Running",
            listOf(Col("Yellow", 5000, 800, 0, 0)))
    )
    val entries: MutableList<Entry> = Collections.synchronizedList(mutableListOf())
    val manualPosts: MutableList<JSONObject> = Collections.synchronizedList(mutableListOf())
    val teams = mutableMapOf<String, Pair<String, String>>()
    var lines = "Line 1, Line 2"
    /** Books the next save but drops the connection before answering. */
    @Volatile var loseNextReply = false
    /** Everything fails, as when the phone leaves the Wi-Fi. */
    @Volatile var offline = false
    @Volatile var expired = false

    private val server = MockWebServer()

    fun start(): String {
        entries += Entry(1, jobs[0], "Royal Blue", 1800, 68.4, "Assembly Hall", "ramesh", 6, 6, ago(1))
        entries += Entry(2, jobs[3], "Pink", 9760, 136.6, "Packing Floor 1", "sunil", 0, 0, ago(2))
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = answer(request)
        }
        server.start()
        return server.url("/").toString()
    }

    fun stop() = server.shutdown()

    private fun json(o: JSONObject, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(o.toString())
    private fun ok(data: Any?) = json(JSONObject().put("ok", true).put("data", data ?: JSONObject.NULL))
    private fun no(msg: String, code: Int = 409) = json(JSONObject().put("ok", false).put("error", msg), code)
    private fun dropped() = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)

    private fun answer(r: RecordedRequest): MockResponse {
        if (offline) return dropped()
        val url = r.requestUrl!!
        val body by lazy { JSONObject(r.body.readUtf8()) }
        if (expired && url.encodedPath != "/api/login") return no("Please log in again.", 401)
        return when (url.encodedPath) {
            "/api/login" -> if (body.getString("password") == "test") {
                expired = false
                ok(JSONObject().put("username", body.getString("username")).put("line", lines)).setHeader("Set-Cookie", "jms_session=abc; Path=/; Max-Age=86400")
            } else no("Wrong username or password", 401)
            "/api/shifting/locations" -> ok(JSONArray(listOf("Assembly Hall", "Packing Floor 1", "Packing Floor 2", "SFG Store")))
            "/api/shifting/line-team" -> if (r.method == "POST") {
                Thread.sleep(300) // a real save is not instant
                teams[body.getString("line")] = body.getString("supervisor") to body.getString("incharge"); ok(null)
            } else {
                val l = lines.split(",").map { it.trim() }
                json(JSONObject().put("ok", true).put("required", JSONArray(l.filter { it !in teams })).put("data", JSONArray(l.map {
                    JSONObject().put("line", it).put("supervisor", teams[it]?.first ?: "").put("incharge", teams[it]?.second ?: "")
                })))
            }
            "/api/shifting/machine-board" -> ok(board())
            "/api/shifting/availability" -> jobs.firstOrNull { it.id == url.queryParameter("plan_id") }?.let { ok(availability(it)) } ?: no("Job not found", 404)
            "/api/shifting/entry" -> {
                manualPosts += body
                val j = jobs.first { it.id == body.getString("planId") }
                book(j, body.optString("colour"), body.getInt("quantity"), body.optDouble("weightKg", 0.0), body.getString("toLocation"))
                lost(ok(JSONObject().put("id", entries.size)))
            }
            "/api/shifting/logs" -> ok(JSONArray(entries.sortedByDescending { it.id }.map { e ->
                JSONObject().put("id", e.id).put("machine", e.job.machine).put("item_name", e.job.item).put("colour", e.colour).put("quantity", e.qty)
                    .put("weight_kg", e.kg).put("to_location", e.to).put("shifted_by", e.by).put("created_at", e.at).put("label_no", e.label).put("total_labels", e.total)
                    .put("plan_id", e.job.id).put("order_no", e.job.order).put("jc_no", e.job.jc).put("client_name", e.job.client)
            }))
            "/api/shifting/shift-report" -> ok(report())
            else -> MockResponse().setResponseCode(404)
        }
    }

    private fun lost(r: MockResponse): MockResponse = if (loseNextReply) { loseNextReply = false; dropped() } else r

    private fun book(j: Job, colour: String, qty: Int, kg: Double, to: String) {
        (j.cols.firstOrNull { it.name == colour } ?: j.cols.first()).shifted += qty
        entries += Entry(entries.size + 1, j, colour, qty, kg, to, "ramesh", 0, 0, ago(0))
    }

    private fun places(j: Job, colour: String?) = JSONArray(entries.filter { it.job === j && (colour == null || it.colour == colour) }.groupBy { it.to }
        .map { (l, e) -> JSONObject().put("location", l).put("qty", e.sumOf { it.qty }) })

    private fun board() = JSONArray(jobs.map { j ->
        JSONObject().put("machine", j.machine).put("line", j.line).put("approved_qty", j.ready).put("on_floor_qty", j.produced - j.shifted).put("jobs", 1)
            .put("running_item", j.item).put("on_hold", j.hold).put("best_plan_id", j.id)
            .put("job_list", JSONArray(listOf(JSONObject().put("plan_id", j.id).put("plan_code", "PLN-${j.id}").put("status", j.status).put("order_no", j.order)
                .put("jc_no", j.jc).put("client_name", j.client).put("item_name", j.item).put("mould_name", j.mould).put("plan_qty", j.cols.sumOf { it.plan })
                .put("produced", j.produced).put("verified", j.verified).put("shifted", j.shifted).put("on_floor", j.produced - j.shifted).put("approved", j.ready)
                .put("on_hold", j.hold).put("pending", j.produced > j.shifted).put("sfg_std", j.std).put("sfg_pack_type", j.pack).put("ppc_completed", j.ppc)
                .put("shift_state", j.state(j.produced, j.ready, j.shifted))
                .put("colours", JSONArray(j.cols.map { c -> JSONObject().put("colour", c.name).put("produced", c.produced).put("ready", j.ready(c)).put("shifted", c.shifted).put("shift_state", j.state(c.produced, j.ready(c), c.shifted)) })))))
    } + JSONObject().put("machine", "AKAR-160-4").put("line", "Line 3").put("jobs", 0).put("job_list", JSONArray()))

    private fun availability(j: Job): JSONObject = JSONObject().put("plan_id", j.id).put("plan_code", "PLN-${j.id}").put("machine", j.machine).put("status", j.status)
        .put("order_no", j.order).put("jc_no", j.jc).put("client_name", j.client).put("item_name", j.item).put("mould_name", j.mould)
        .put("plan_qty", j.cols.sumOf { it.plan }).put("unit_weight_kg", j.gram / 1000).put("verification_enforced", true)
        .put("sfg_std", j.std).put("sfg_pack_type", j.pack).put("sfg_bag_size", if (j.std > 0) "24 x 36" else "").put("ppc_completed", j.ppc)
        .put("shift_state", j.state(j.produced, j.ready, j.shifted))
        .put("hold", if (j.hold) JSONObject().put("qty", 520).put("count", 1).put("reasons", JSONArray(listOf("Flow mark on seat"))) else JSONObject.NULL)
        .put("totals", JSONObject().put("produced", j.produced).put("verified", j.verified).put("not_verified", j.produced - j.verified).put("shifted", j.shifted).put("ready", j.ready).put("by_location", places(j, null)))
        .put("colours", JSONArray(j.cols.map { c -> JSONObject().put("colour", c.name).put("plan_qty", c.plan).put("produced", c.produced).put("verified", c.verified)
            .put("not_verified", c.produced - c.verified).put("shifted", c.shifted).put("ready", j.ready(c)).put("by_location", places(j, c.name)).put("shift_state", j.state(c.produced, j.ready(c), c.shifted)) }))
        .put("recent", JSONArray(entries.filter { it.job === j }.sortedByDescending { it.id }.map { e -> JSONObject().put("id", e.id).put("qty", e.qty).put("kg", e.kg)
            .put("location", e.to).put("colour", e.colour).put("by", e.by).put("mode", if (e.label > 0) "SCAN" else "MANUAL").put("label", if (e.label > 0) "${e.label}/${e.total}" else "").put("at", e.at) }))

    private fun report(): JSONObject {
        fun rows(k: (Entry) -> String) = entries.groupBy(k).entries.sortedByDescending { e -> e.value.sumOf { it.qty } }
        return JSONObject()
            .put("totals", JSONObject().put("qty", entries.sumOf { it.qty }).put("kg", entries.sumOf { it.kg }).put("entries", entries.size).put("labels", entries.count { it.label > 0 }).put("manual", entries.count { it.label == 0 }))
            .put("summary", JSONArray(listOf(JSONObject().put("by_location", JSONObject(rows { it.to }.associate { (l, e) -> l to e.sumOf { it.qty } })))))
            .put("by_supervisor", JSONArray(rows { it.by }.map { (u, e) -> JSONObject().put("supervisor", u).put("qty", e.sumOf { it.qty }).put("labels", e.count { it.label > 0 }).put("entries", e.size) }))
            .put("by_machine", JSONArray(entries.map { e -> JSONObject().put("machine", e.job.machine).put("item_name", e.job.item).put("colour", e.colour).put("location", e.to).put("qty", e.qty).put("entries", 1) }))
    }
}
