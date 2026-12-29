package com.jmsocean.store.data

import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** The item list with stock, held in the phone: search and scan need no waiting. */
data class StockList(
    val rows: List<Item> = emptyList(), val byId: Map<Int, Item> = emptyMap(), val byCode: Map<String, Item> = emptyMap(),
    val loading: Boolean = false, val loaded: Boolean = false, val error: String? = null
) {
    /** The parties of the item master, to choose from. */
    val vendors: List<String> by lazy { rows.flatMap { listOf(it.vendor1, it.vendor2) }.filter { it.isNotBlank() }.distinct().sorted() }
    fun of(scan: Scan): Item? = byCode[scan.item]

    fun search(q: String): List<Item> {
        val w = q.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }
        if (w.isEmpty()) return rows
        // the code first, then the name
        return rows.filter { x -> w.all { it in x.find } }.sortedBy { x ->
            val c = x.item_code.lowercase()
            when { c == w[0] -> 0; c.startsWith(w[0]) || c.endsWith(w[0]) -> 1; x.name.lowercase().contains(w[0]) -> 2; else -> 3 }
        }
    }
}

/** All calls to /api/store and the data the screens share. */
class StoreRepo(private val session: Session) {
    private val json = Network.json
    val expired = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    private val _me = MutableStateFlow<Me?>(null)
    val me: StateFlow<Me?> = _me.asStateFlow()
    private val _stock = MutableStateFlow(StockList())
    val stock: StateFlow<StockList> = _stock.asStateFlow()
    private val _factory = MutableStateFlow<Factory?>(null)
    /** Entries, stock and labels are always of one factory. */
    val factory: StateFlow<Factory?> = _factory.asStateFlow()

    /** Lists being entered. They stay while the person looks at other screens. */
    val drafts = MoveType.entries.associateWith { Draft(it) }

    /** A list that is being saved, or that may be saved: leaving the factory now would lose its ids, and it could be entered twice. */
    val waiting: Draft? get() = drafts.values.firstOrNull { it.locked }

    private suspend fun <T> guarded(block: suspend () -> T): T = try { block() } catch (e: SessionExpired) { expired.tryEmit(Unit); throw e }
    private suspend inline fun <reified T> get(path: String, vararg q: Pair<String, Any?>): T = guarded { json.decodeFromJsonElement<T>(Network.get("api/store/$path", *q)) }
    private suspend inline fun <reified T> post(path: String, body: JsonElement): T = guarded { json.decodeFromJsonElement<T>(Network.post("api/store/$path", body)) }
    private val fid get() = _factory.value?.id

    suspend fun login(username: String, password: String, lat: Double?, lng: Double?, acc: Double?) {
        val o = try {
            Network.post("api/login", buildJsonObject {
                put("username", username); put("password", password)
                if (lat != null && lng != null) { put("geo_lat", lat); put("geo_lng", lng); put("geo_acc", acc ?: 0.0) }
            })
        } catch (e: SessionExpired) { throw ServerError(e.message.orEmpty(), 401) }
        val name = ((o["data"] as? JsonObject)?.get("username") as? JsonPrimitive)?.contentOrNull ?: username
        try { loadMe() } catch (e: Exception) { Network.cookieJar.clear(); throw e } // for example: no Store Stock right yet
        if (name != session.lastUsername) drafts.values.forEach { it.clear() }
        session.username = name
        session.lastUsername = name
    }

    /** The login ran out: lists being entered stay for when the same person logs in again. */
    fun expire() {
        Network.cookieJar.clear()
        session.clearLogin()
        _me.value = null
    }

    fun logout() {
        expire()
        _factory.value = null; _stock.value = StockList()
        drafts.values.forEach { it.clear() }
    }

    suspend fun loadMe() {
        val m: Me = get("me")
        if (m.factories.isEmpty()) throw ServerError("No factory is assigned to you. Ask the administrator.", 403)
        _me.value = m
        val old = _factory.value?.id
        _factory.value = m.factories.firstOrNull { it.id == (old ?: session.factoryId) } ?: m.factories.singleOrNull()
        if (old != null && old != _factory.value?.id) { _stock.value = StockList(); drafts.values.forEach { it.clear() } }
    }

    fun choose(f: Factory) {
        if (f.id == _factory.value?.id || waiting != null) return
        session.factoryId = f.id
        _factory.value = f
        _stock.value = StockList()
        drafts.values.forEach { it.clear() }
    }

    /** Loads the person and the item list; the old list stays on screen when it fails. */
    suspend fun refresh() {
        if (_stock.value.loading) return
        _stock.update { it.copy(loading = true, error = null) }
        try {
            if (_me.value == null) loadMe()
            val f = fid
            if (f == null) { _stock.update { it.copy(loading = false) }; return }
            val rows = guarded { json.decodeFromJsonElement<Rows>(Network.get("api/store/stock", "factory" to f)) }.rows
            if (f != fid) { _stock.update { it.copy(loading = false) }; return }
            // a code used today wins over the same text as an earlier code of another item
            val codes = HashMap<String, Item>(rows.size * 2)
            rows.forEach { x -> x.alt_codes.forEach { codes[it] = x } }
            rows.forEach { codes[it.item_code] = it }
            _stock.value = StockList(rows, rows.associateBy { it.id }, codes, loaded = true)
        } catch (e: Exception) {
            _stock.update { it.copy(loading = false, error = e.message ?: "Could not load the items.") }
            if (e is kotlinx.coroutines.CancellationException) throw e
        }
    }
    @kotlinx.serialization.Serializable private data class Rows(val rows: List<Item> = emptyList())

    suspend fun item(id: Int): ItemPage = get("items/$id", "factory" to fid)
    suspend fun label(no: String): LabelInfo = get<LabelInfoAnswer>("labels/${android.net.Uri.encode(no)}").label
    suspend fun order(no: String, item: Int?, factory: Int? = fid): Order = get<OrderAnswer>("or", "factory" to factory, "no" to no, "item" to item).order
    suspend fun moves(q: String, type: MoveType?, from: String, to: String, offset: Int = 0, item: Int? = null): MovePage =
        get("moves", "factory" to fid, "q" to q, "type" to type?.name, "from" to from, "to" to to, "offset" to offset.takeIf { it > 0 }, "item" to item)
    suspend fun summary(): Summary = get("summary", "factory" to fid, "from" to today().minusDays(29), "to" to today())

    suspend fun cancel(move: Int, reason: String): Saved = post("moves/$move/void", buildJsonObject { put("reason", reason) })
    suspend fun setOrder(move: Int, or: String, jc: String) { post<JsonObject>("moves/$move/or", buildJsonObject { put("or_no", or); put("job_card_no", jc) }) }
    suspend fun setPlace(item: Int, bin: String, min: String) {
        post<JsonObject>("items/$item/place", buildJsonObject { put("factory_id", fid); put("bin", bin); put("min_qty", min) })
    }

    /** Preview: one label without a number, nothing is saved. Otherwise every label gets its own number. */
    suspend fun labels(factory: Int, list: List<LabelLine>, preview: Boolean): List<Label> = post<Labels>("labels", buildJsonObject {
        put("factory_id", factory); put("preview", preview)
        putJsonArray("list") { list.forEach { l -> addJsonObject { put("item_id", l.item); put("move_id", l.move); put("count", l.count); l.vendor?.let { v -> put("vendor", v.trim()) } } } }
    }).labels

    /** The printer of the factory, or null: this server has none, or cannot reach one. */
    suspend fun factoryPrinter(): FactoryPrinterAnswer? = if (_me.value?.direct != true) null else get<FactoryPrinterAnswer>("printer", "factory" to fid).takeIf { it.printer != null }
    /** The factory server prints labels that have their number. */
    suspend fun printOnServer(factory: Int, nos: List<String>): ServerPrint = post<ServerPrintAnswer>("print", buildJsonObject {
        put("factory_id", factory); putJsonArray("label_nos") { nos.forEach { add(it) } }
    }).job
    suspend fun printState(id: String): ServerPrint = get<ServerPrintAnswer>("print/$id").job
    suspend fun stopPrint(id: String) { post<ServerPrintAnswer>("print/$id/stop", buildJsonObject {}) }

    /** Reads the order of a line in OR-JR Status. */
    suspend fun look(l: DraftLine) {
        val no = l.orNo.trim()
        if (no.isEmpty() || l.order != null) return
        l.looking = true; l.orError = null
        try {
            val o = order(no, l.item)
            if (l.orNo.trim() == no) { l.order = o; if (l.jobCard !in o.job_cards) l.jobCard = o.job_cards.singleOrNull().orEmpty() }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            if (l.orNo.trim() == no) l.orError = e.message
        } finally { l.looking = false }
    }

    /** Outward by label: the order comes from the inward the label was printed for. */
    suspend fun orderOfLabel(d: Draft, l: DraftLine) {
        val i = try { label(l.label) } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; null } // not synced yet: go on without
        if (l !in d.lines || l.orNo.isNotBlank() || d.locked) return
        val or = i?.or_jr_no.orEmpty(); val jc = i?.job_card_no.orEmpty()
        // two labels of the same box and order are one line
        val twin = d.lines.firstOrNull { k -> k !== l && k.item == l.item && k.order?.or_jr_no.orEmpty() == or && !(k.orNo.isNotBlank() && k.order == null) && (jc.isEmpty() || k.jobCard == jc || k.jobCard.isEmpty()) }
        if (twin != null && l.qty.isBlank()) { d.lines.remove(l); return }
        if (or.isEmpty()) return
        l.orNo = or.removePrefix(_factory.value?.or_prefix.orEmpty()); l.jobCard = jc
        look(l)
    }

    /** Checks the list, saves it, and says in the draft what happened. */
    suspend fun submit(d: Draft) {
        if (d.saving || d.lines.isEmpty()) return
        d.problem = check(d)
        if (d.problem != null) return
        d.saving = true
        try {
            if (d.type != MoveType.COUNT) {
                d.lines.toList().forEach { look(it) }
                d.problem = checkOrders(d)
                if (d.problem != null) return
            }
            val r = try { save(d) } catch (_: Offline) { d.unsure = true; kotlinx.coroutines.delay(1500); save(d) } // the server knows the list again by its ids
            val n = d.lines.size
            d.clear()
            d.done = Done(r.slip_no, n)
        } catch (e: Offline) {
            d.unsure = true
            d.problem = "No answer from the server. The list may be saved already. Press Save again when the Wi-Fi is back: it can not be saved twice."
        } catch (e: ServerError) {
            if (e.code < 500) d.unsure = false // refused, so it is certain that nothing was saved
            d.problem = e.message
        } catch (e: SessionExpired) { d.problem = e.message } finally { d.saving = false }
    }

    private fun check(d: Draft): String? {
        val miss = d.lines.firstOrNull { l -> readQty(l.qty).let { it == null || (it == 0.0 && d.type != MoveType.COUNT) } }
        if (miss != null) return "Enter the quantity of ${codeOf(miss)}."
        if (d.type == MoveType.OUT && d.party.isBlank()) return "Enter who it is issued to."
        return null
    }
    private fun checkOrders(d: Draft): String? {
        d.lines.firstOrNull { it.orNo.isNotBlank() && it.order == null }?.let { return "${codeOf(it)}: ${it.orError ?: "check the OR number."}" }
        d.lines.firstOrNull { l -> (l.order?.job_cards?.size ?: 0) > 1 && l.jobCard.isBlank() }?.let { return "${codeOf(it)}: choose the job card." }
        return null
    }
    private fun codeOf(l: DraftLine) = _stock.value.byId[l.item]?.item_code.orEmpty()

    /** Every line has its own id, made in the phone: sending the same list twice saves it once. */
    suspend fun save(d: Draft): Saved = post("moves", buildJsonObject {
        put("type", d.type.name); put("factory_id", fid)
        if (d.type != MoveType.COUNT) { put("move_date", d.date.toString()); put("party", d.party.trim()); put("ref_no", d.challan.trim()); put("order_no", d.po.trim()); put("person", d.person.trim()) }
        put("note", d.note.trim())
        putJsonArray("lines") {
            d.lines.forEach { l ->
                addJsonObject {
                    put("sync_id", l.syncId); put("item_id", l.item); put("qty", l.qty.replace(",", "").trim()); put("scanned", l.scanned); put("label_no", l.label)
                    put("or_no", l.order?.or_jr_no.orEmpty()); put("job_card_no", l.jobCard)
                }
            }
        }
    })
}

data class LabelLine(val item: Int, val move: Int?, val count: Int, /** null: as on the entry or the item; blank: none, a transfer. */ val vendor: String? = null)
