package com.jmsocean.store

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.Collections

/** A small JMS server with made-up boxes. Entries are booked, so screens show them afterwards. */
class FakeStore {
    class Box(val id: Int, val code: String, val name: String, var stock: Double, val min: Double?, val bin: String, val used: String)
    class Entry(val id: Int, val slip: String, val type: String, val item: Int, val qty: Double, val counted: Double?, val party: String, val or: String, val jc: String, val label: String, var why: String? = null)

    val boxes = listOf(
        Box(1, "PM-02613", "CORRUGATED 7 PLY OUTER BOX - SAMPLE MUG 1000", 480.0, 200.0, "A-12", "10001 Sample Mug 1000"),
        Box(2, "PM-02614", "CORRUGATED 3 PLY INNER BOX - SAMPLE MUG 1000", 90.0, 300.0, "A-13", "10001 Sample Mug 1000"),
        Box(3, "PM-05910", "CORRUGATED 5 PLY OUTER BOX - SAMPLE BUCKET 16 L", 0.0, null, "", "10002 Sample Bucket 16 L")
    )
    val entries: MutableList<Entry> = Collections.synchronizedList(mutableListOf())
    val posts: MutableList<JSONObject> = Collections.synchronizedList(mutableListOf())
    private val seen = HashMap<String, String>()
    var labels = 130
    /** Locations of unit 1: id to name. Stock per box and location; what is left of the stock has none. */
    val places = LinkedHashMap<String, String>()
    val off = HashSet<String>()
    val lies = HashMap<Pair<Int, String>, Double>()
    /** Stock of the boxes in unit 2. */
    val unit2 = HashMap<Int, Double>()
    /** Boxes switched off in the item master: listed only where they have stock. */
    val boxOff = HashSet<Int>()
    /** The answer about a label takes this long. */
    @Volatile var slowLabel = 0L
    @Volatile var labelPlace: String? = null
    @Volatile var stockAsked = 0
    private fun loose(b: Box) = b.stock - lies.filterKeys { it.first == b.id }.values.sum()
    private fun split(b: Box, all: Boolean) = arr(places.keys.mapNotNull { l -> lies[b.id to l]?.takeIf { it != 0.0 }?.let { JSONObject().put("f", 1).put("l", l).put("name", places[l]).put("q", it) } } +
        listOfNotNull(loose(b).takeIf { it != 0.0 }?.let { JSONObject().put("f", 1).put("l", JSONObject.NULL).put("name", "No location").put("q", it) }, unit2[b.id]?.takeIf { all }?.let { JSONObject().put("f", 2).put("l", JSONObject.NULL).put("q", it) }))
    var rights = listOf("view", "inward", "outward", "adjust", "master")
    var factories = 1
    /** Books the next save but drops the connection before answering, this many times. */
    @Volatile var loseReplies = 0
    /** Books the save, but a proxy answers with its own error page. */
    @Volatile var badGateway = 0
    @Volatile var expired = false
    private val today = LocalDate.now(ZoneId.of("Asia/Kolkata")).toString()
    private val server = MockWebServer()

    fun start(): String {
        entries += Entry(1, "IN-000001", "IN", 1, 500.0, null, "SAMPLE PACKAGING", "JR/JGUI/2627/9001", "JC/JGUI/2627/8001", "")
        entries += Entry(2, "OUT-000001", "OUT", 1, -20.0, null, "Packing", "JR/JGUI/2627/9001", "JC/JGUI/2627/8001", "SL-000130")
        server.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) = runCatching { answer(request) }.getOrElse { fail(500, "$it") } }
        server.start()
        return server.url("/").toString()
    }
    fun stop() = server.shutdown()

    private fun ok(o: JSONObject) = MockResponse().setHeader("Content-Type", "application/json").setBody(o.put("ok", true).toString())
    private fun fail(code: Int, msg: String) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(JSONObject().put("ok", false).put("error", msg).toString())
    private fun arr(l: Iterable<Any>) = JSONArray().also { a -> l.forEach { a.put(it) } }

    private fun move(e: Entry): JSONObject {
        val b = boxes.first { it.id == e.item }
        return JSONObject().put("id", e.id).put("slip_no", e.slip).put("factory_id", 1).put("item_id", e.item).put("move_type", e.type).put("qty", e.qty).put("counted_qty", e.counted ?: JSONObject.NULL)
            .put("move_date", today).put("party", e.party).put("or_jr_no", e.or).put("job_card_no", e.jc).put("product_name", if (e.or.isBlank()) "" else "Sample Mug 1000 Plain").put("client_name", if (e.or.isBlank()) "" else "General Trade")
            .put("label_no", e.label).put("labels", 0).put("voided_at", if (e.why == null) JSONObject.NULL else OffsetDateTime.now().toString()).put("voided_by", "ramesh").put("void_reason", e.why ?: JSONObject.NULL)
            .put("created_by", "ramesh").put("created_at", OffsetDateTime.now().toString()).put("item_code", b.code).put("name", b.name).put("uom", "pcs").put("can_void", e.why == null).put("balance", b.stock)
    }

    /** A factory server that prints on the printer of the factory. */
    @Volatile var direct = false
    /** The labels the server was asked to print, one list per job. */
    val serverPrints: MutableList<List<String>> = Collections.synchronizedList(mutableListOf())
    @Volatile var stopAfter = -1
    @Volatile var printStopped = false
    /** Labels that came out before the stop, which the phone has not heard yet. */
    @Volatile var doneAtStop = 0
    /** The answer with the stock of all factories takes this long. */
    @Volatile var slowAll = 0L
    /** The server has the print order, its answer takes this long (ms). */
    @Volatile var printDelay = 0L
    private var polls = 0
    private fun job(): JSONObject {
        val n = serverPrints.last().size
        val broken = stopAfter in 0 until n && polls > 1
        val done = broken || printStopped || (polls > 2 && stopAfter != 99)
        return JSONObject().put("id", "job${serverPrints.size}").put("total", n).put("printed", if (broken) stopAfter else if (printStopped) doneAtStop else if (done) n else 0).put("text", if (polls == 0) "Waiting for other labels" else "Printing").put("done", done)
            .put("error", if (broken) "Out of labels" else if (printStopped && doneAtStop < n) "Stopped." else "")
    }

    private fun answer(r: RecordedRequest): MockResponse {
        val url = r.requestUrl!!
        val path = url.encodedPath
        val body = if (r.method == "POST") JSONObject(r.body.readUtf8()) else JSONObject()
        if (path == "/api/login") {
            if (body.getString("password") != "test") return ok(JSONObject()).setBody("""{"ok":false,"error":"Invalid username or password"}""")
            expired = false
            return ok(JSONObject().put("data", JSONObject().put("username", "ramesh"))).addHeader("Set-Cookie", "jms_session=abc; Path=/; HttpOnly; Max-Age=86400")
        }
        if (!path.startsWith("/api/store")) return MockResponse().setResponseCode(404)
        if (expired || r.getHeader("Cookie")?.contains("jms_session=abc") != true) return fail(401, "Please log in again.")
        val p = path.removePrefix("/api/store/")
        return when {
            p == "me" -> ok(JSONObject().put("direct", direct).put("me", JSONObject().put("username", "ramesh").put("rights", JSONObject().also { o -> rights.forEach { o.put(it, true) } })).put("back_days", 31)
                .put("factories", arr((1..factories).map { JSONObject().put("id", it).put("name", if (it == 1) "Sample Unit 1" else "Sample Unit $it").put("or_prefix", "JR/JGUI/2627/") })))
            p == "stock" -> { stockAsked++; val all = url.queryParameter("factory") == null; if (all) Thread.sleep(slowAll)
                val stamp = "s" + listOf(boxes.map { it.stock }, lies, places, off, unit2, entries.size, all).hashCode()
                if (url.queryParameter("since") == stamp) return ok(JSONObject().put("same", true).put("stamp", stamp))
                ok(JSONObject().put("stamp", stamp).put("locations", arr(places.map { (k, v) -> JSONObject().put("id", k).put("factory_id", 1).put("name", v).put("active", k !in off) })).put("rows", arr(boxes.filter { it.id !in boxOff || it.stock + (if (all) unit2[it.id] ?: 0.0 else 0.0) != 0.0 }.map { b ->
                JSONObject().put("id", b.id).put("item_code", b.code).put("alt_codes", arr(if (b.id == 3) listOf("BOX-16L") else emptyList())).put("name", b.name).put("box_type", "Outer").put("ply", 7).put("uom", "pcs")
                    .put("size_l", 30.5).put("size_w", 21.5).put("size_h", 23).put("size_unit", "inch").put("weight_kg", 3.207).put("vendor1", "SAMPLE PACKAGING").put("vendor2", "OTHER BOXES").put("active", b.id !in boxOff)
                    .put("split", split(b, all)).put("stock", b.stock + if (all) unit2[b.id] ?: 0.0 else 0.0).put("entries", entries.count { it.item == b.id } + if (b.id == 2) 1 else 0).put("used30", 20).put("last_day", JSONObject.NULL).put("bin", b.bin).put("min_qty", b.min ?: JSONObject.NULL).put("used_for", arr(listOf(b.used)))
            }))) }
            p == "summary" -> ok(JSONObject().put("days", arr(listOf(JSONObject().put("day", today).put("qty_in", entries.filter { it.type == "IN" }.sumOf { it.qty }).put("qty_out", -entries.filter { it.type == "OUT" }.sumOf { it.qty })))).put("top", JSONArray()))
            p.startsWith("items/") && p.endsWith("/place") -> { posts += body; ok(JSONObject()) }
            p.startsWith("items/") -> {
                val b = boxes.first { it.id == p.removePrefix("items/").toInt() }
                ok(JSONObject().put("item", JSONObject().put("id", b.id).put("item_code", b.code).put("name", b.name).put("spec", "7 PLY, 150 GSM KRAFT").put("bf", "18").put("bs", "12.96").put("category", "Corrugated").put("products", JSONArray()))
                    .put("places", arr(listOfNotNull(JSONObject().put("factory_id", 1).put("name", "Sample Unit 1").put("bin", b.bin).put("stock", b.stock).put("split", split(b, false)),
                        if (factories > 1) JSONObject().put("factory_id", 2).put("name", "Sample Unit 2").put("stock", unit2[b.id] ?: 0.0) else null))).put("moves", arr(entries.filter { it.item == b.id }.reversed().map(::move))))
            }
            p == "or" -> when (val no = url.queryParameter("no")!!.substringAfterLast('/')) {
                "9001", "9002" -> ok(JSONObject().put("order", JSONObject().put("or_jr_no", "JR/JGUI/2627/$no").put("product_code", "10001").put("product_name", "Sample Mug 1000 Plain").put("client_name", "General Trade").put("jr_qty", 12000)
                    .put("job_cards", arr(if (no == "9001") listOf("JC/JGUI/2627/8001") else listOf("JC/JGUI/2627/8002", "JC/JGUI/2627/8003"))).put("closed", false).put("used", true).put("need", 1000).put("received", 500)))
                else -> fail(404, "JR/JGUI/2627/$no is not in OR-JR Status. Check the number.")
            }
            p.startsWith("labels/") -> if (slowLabel.also { Thread.sleep(it) } < 0) fail(500, "") else if (!p.endsWith("SL-000130")) fail(404, "This label is not known here.") else ok(JSONObject().put("label", JSONObject().put("label_no", "SL-000130").put("item_id", 1).put("printed_at", OffsetDateTime.now().toString())
                .put("printed_by", "ramesh").put("slip_no", "IN-000001").put("or_jr_no", "JR/JGUI/2627/9001").put("job_card_no", "JC/JGUI/2627/8001").put("cancelled", false).put("location_id", labelPlace ?: JSONObject.NULL).put("location", places[labelPlace].orEmpty())))
            p == "printer" -> ok(JSONObject().put("printer", JSONObject().put("host", "192.168.1.50").put("port", 9100)).put("state", JSONObject().put("ok", true).put("text", "Ready")))
            p == "print" -> { serverPrints += body.getJSONArray("label_nos").let { a -> (0 until a.length()).map { a.getString(it) } }; polls = 0; Thread.sleep(printDelay); ok(JSONObject().put("job", job())) }
            p.startsWith("print/") -> { if (p.endsWith("/stop")) printStopped = true else polls++; ok(JSONObject().put("job", job())) }
            p == "labels" -> {
                val list = body.getJSONArray("list")
                val out = mutableListOf<JSONObject>()
                for (i in 0 until list.length()) {
                    val l = list.getJSONObject(i)
                    val b = boxes.first { it.id == l.getInt("item_id") }
                    val e = entries.firstOrNull { it.id == l.optInt("move_id") }
                    repeat(if (body.getBoolean("preview")) 1 else l.getInt("count")) {
                        out += JSONObject().put("item_code", b.code).put("name", b.name).put("spec", "7 PLY, 150 GSM KRAFT").put("or_jr_no", e?.or.orEmpty()).put("job_card_no", e?.jc.orEmpty()).put("jc_date", if (e?.jc.isNullOrEmpty()) "" else "2026-12-26")
                            .put("product_name", if (e?.or.isNullOrEmpty()) "" else "Sample Mug 1000 Plain").put("party_type", if (e?.or.isNullOrEmpty()) "" else "General Trade").put("vendor", if (l.has("vendor")) l.getString("vendor") else "SAMPLE PACKAGING").put("inward_date", today)
                            .put("label_no", if (body.getBoolean("preview")) "" else "SL-%06d".format(++labels)).put("printed_at", OffsetDateTime.now().toString())
                    }
                }
                if (!body.getBoolean("preview")) posts += body
                ok(JSONObject().put("labels", arr(out)))
            }
            p == "moves" && r.method == "GET" -> {
                val q = url.queryParameter("q").orEmpty(); val t = url.queryParameter("type")
                val rows = entries.reversed().filter { e -> (t == null || e.type == t) && (q.isEmpty() || "${e.slip} ${e.or} ${boxes.first { it.id == e.item }.code}".contains(q, true)) }
                ok(JSONObject().put("rows", arr(rows.map(::move))).put("total", JSONObject().put("count", rows.size).put("qty_in", rows.filter { it.type == "IN" }.sumOf { it.qty }).put("qty_out", -rows.filter { it.type == "OUT" }.sumOf { it.qty })))
            }
            p == "moves" -> save(body)
            p == "locations" -> { posts += body
                val id = body.optString("id")
                if (id.isNotEmpty()) { if (!body.getBoolean("active") && lies.any { it.key.second == id && it.value != 0.0 }) return fail(409, "${places[id]} still has stock. Move it first."); places[id] = body.getString("name"); if (body.getBoolean("active")) off -= id else off += id }
                else body.getString("name").split(",").map { it.trim() }.forEach { n -> if (n in places.values) return fail(409, "$n is already there."); places["id-$n"] = n }
                ok(JSONObject())
            }
            p == "transfer" -> { posts += body
                val b = body.getInt("item_id"); val q = body.getString("qty").toDouble()
                if (body.getString("from").isNotEmpty()) lies.merge(b to body.getString("from"), -q, Double::plus)
                lies.merge(b to body.getString("to"), q, Double::plus)
                ok(JSONObject().put("slip_no", "SM-00001"))
            }
            p.endsWith("/void") -> { val e = entries.first { it.id == p.split("/")[1].toInt() }; e.why = body.getString("reason"); boxes.first { it.id == e.item }.stock -= e.qty; ok(JSONObject().put("stock", 0)) }
            p.endsWith("/or") -> { posts += body; ok(JSONObject().put("or_jr_no", body.getString("or_no"))) }
            else -> fail(404, "Unknown $p")
        }
    }

    private fun save(b: JSONObject): MockResponse {
        posts += b
        val lines = b.getJSONArray("lines")
        val type = b.getString("type")
        val known = seen[lines.getJSONObject(0).getString("sync_id")]
        val slip = known ?: "$type-%06d".format(entries.size + 1)
        if (known == null) for (i in 0 until lines.length()) {
            val l = lines.getJSONObject(i)
            val box = boxes.first { it.id == l.getInt("item_id") }
            val q = l.getString("qty").toDouble()
            if (type == "OUT" && q > box.stock) return fail(409, "${box.code}: only ${box.stock.toInt()} pcs in stock, ${q.toInt()} asked.")
            val signed = when (type) { "IN" -> q; "OUT" -> -q; else -> q - box.stock }
            box.stock += signed
            if (l.optString("location_id").isNotEmpty()) lies.merge(box.id to l.getString("location_id"), signed, Double::plus)
            entries += Entry(entries.size + 1, slip, type, box.id, signed, if (type == "COUNT") q else null, b.optString("party"), l.optString("or_no"), l.optString("job_card_no"), l.optString("label_no"))
            seen[l.getString("sync_id")] = slip
        }
        if (badGateway > 0) { badGateway--; return MockResponse().setResponseCode(502).setBody("<html>Bad Gateway</html>") }
        if (loseReplies > 0) { loseReplies--; return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) }
        return ok(JSONObject().put("slip_no", slip).put("lines", lines.length()).put("already", known != null))
    }
}
