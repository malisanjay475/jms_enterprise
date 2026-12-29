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
    val loading: Boolean = false, val loaded: Boolean = false, val error: String? = null,
    val locations: List<Location> = emptyList(), val stamp: String = ""
) {
    /** The parties of the item master, to choose from. */
    val vendors: List<String> by lazy { rows.flatMap { listOf(it.vendor1, it.vendor2) }.filter { it.isNotBlank() }.distinct().sorted() }
    /** Locations that can be chosen. None: the factory works without locations. */
    val active: List<Location> = locations.filter { it.active }
    val located get() = active.isNotEmpty()
    fun name(loc: String): String = if (loc.isEmpty()) NO_LOCATION else locations.firstOrNull { it.id == loc }?.name ?: "Unknown location"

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
    private val _all = MutableStateFlow(StockList())
    /** Every item in all factories of the person. */
    val all: StateFlow<StockList> = _all.asStateFlow()
    /** Goes up when a login ends: what was asked before is not shown after. */
    private var logins = 0
    private val _factory = MutableStateFlow<Factory?>(null)
    /** Entries, stock and labels are always of one factory. */
    val factory: StateFlow<Factory?> = _factory.asStateFlow()

    /** Lists being entered. They stay while the person looks at other screens. */
    val drafts = Kind.entries.associateWith { Draft(it) }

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

    /** The login ran out: lists being entered stay for when the same person logs in again. The next person may see other factories. */
    fun expire() {
        logins++; _all.value = StockList()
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

    /** Reads the list. Null: nothing changed since [old]. */
    private suspend fun read(factory: Int?, old: StockList?): StockList? {
        val a = guarded { json.decodeFromJsonElement<StockAnswer>(Network.get("api/store/stock", "factory" to factory, "since" to old?.stamp)) }
        if (a.same) return null
        val names = a.locations.associate { it.id to it.name }
        val with = a.locations.mapTo(HashSet()) { it.factory_id }
        val rows = a.rows.map { x -> x.copy(lies = x.split.filter { it.f in with }.map { it.copy(name = if (it.l == null) NO_LOCATION else names[it.l] ?: "Unknown location") }) }
        // a code used today wins over the same text as an earlier code of another item
        val codes = HashMap<String, Item>(rows.size * 2)
        rows.forEach { x -> x.alt_codes.forEach { codes[it] = x } }
        rows.forEach { codes[it.item_code] = it }
        return StockList(rows, rows.associateBy { it.id }, codes, loaded = true, locations = a.locations, stamp = a.stamp)
    }

    /** All factories together. [quiet]: only asks if something changed, and says nothing when there is no connection. */
    suspend fun refreshAll(quiet: Boolean = false) {
        val old = _all.value; val mine = logins
        if (old.loading) return
        if (!quiet || !old.loaded) _all.update { it.copy(loading = true, error = null) }
        try {
            val new = read(null, old.takeIf { it.loaded })
            if (mine == logins) _all.update { new ?: it.copy(loading = false, error = null) }
        } catch (e: Exception) {
            if (mine == logins) _all.update { it.copy(loading = false, error = if (quiet && it.loaded) it.error else e.message ?: "Could not load the stock.") }
            if (e is kotlinx.coroutines.CancellationException) throw e
        }
    }

    /** The stock on screen follows what others enter. Nothing is shown when it can not ask: the next turn tries again. */
    suspend fun follow() {
        val old = _stock.value
        val f = fid
        if (!old.loaded || old.loading || old.stamp.isEmpty() || f == null) return
        val new = try { read(f, old) } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; null } ?: return
        if (f == fid && _stock.value === old) _stock.value = new
    }

    /** Loads the person and the item list; the old list stays on screen when it fails. */
    suspend fun refresh() {
        if (_stock.value.loading) return
        _stock.update { it.copy(loading = true, error = null) }
        try {
            if (_me.value == null) loadMe()
            val f = fid
            if (f == null) { _stock.update { it.copy(loading = false) }; return }
            val new = read(f, null)
            if (f != fid || new == null) { _stock.update { it.copy(loading = false) }; return }
            _stock.value = new
        } catch (e: Exception) {
            _stock.update { it.copy(loading = false, error = e.message ?: "Could not load the items.") }
            if (e is kotlinx.coroutines.CancellationException) throw e
        }
    }
    @kotlinx.serialization.Serializable private data class StockAnswer(
        val rows: List<Item> = emptyList(), val locations: List<Location> = emptyList(), val stamp: String = "", val same: Boolean = false
    )

    suspend fun item(id: Int): ItemPage = get("items/$id", "factory" to fid)
    suspend fun label(no: String): LabelInfo = get<LabelInfoAnswer>("labels/${android.net.Uri.encode(no)}").label
    suspend fun order(no: String, item: Int?, factory: Int? = fid): Order = get<OrderAnswer>("or", "factory" to factory, "no" to no, "item" to item).order
    suspend fun moves(q: String, type: MoveType?, from: String, to: String, offset: Int = 0, item: Int? = null): MovePage =
        get("moves", "factory" to fid, "q" to q, "type" to type?.name, "from" to from, "to" to to, "offset" to offset.takeIf { it > 0 }, "item" to item)
    suspend fun summary(): Summary = get("summary", "factory" to fid, "from" to today().minusDays(29), "to" to today())

    suspend fun cancel(move: Int, reason: String): Saved = post("moves/$move/void", buildJsonObject { put("reason", reason) })
    suspend fun setOrder(move: Int, or: String, jc: String) { post<JsonObject>("moves/$move/or", buildJsonObject { put("or_no", or); put("job_card_no", jc) }) }
    /** [loc]: the usual location, or null while the factory has none and [bin] is only a text. */
    suspend fun setPlace(item: Int, loc: String?, bin: String, min: String) {
        post<JsonObject>("items/$item/place", buildJsonObject { put("factory_id", fid); if (loc != null) put("location_id", loc) else put("bin", bin); put("min_qty", min) })
    }
    /** New ones (several with commas), or with [id] a new name or switched on or off. */
    suspend fun saveLocation(name: String, id: String? = null, active: Boolean = true) {
        post<JsonObject>("locations", buildJsonObject { put("factory_id", fid); put("name", name.trim()); if (id != null) { put("id", id); put("active", active) } })
    }
    /** Stock from one location to another. [syncId] is made once per form: pressing again after no answer moves it once. */
    suspend fun transfer(syncId: String, item: Int, from: String, to: String, qty: String, note: String): Saved = post("transfer", buildJsonObject {
        put("sync_id", syncId); put("factory_id", fid); put("item_id", item); put("from", from); put("to", to); put("qty", qty.trim()); put("note", note.trim())
    })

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
    suspend fun stopPrint(id: String): ServerPrint = post<ServerPrintAnswer>("print/$id/stop", buildJsonObject {}).job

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

    /** Outward, reinward or scrap by label: the order and the location come from the inward the label was printed for. */
    suspend fun orderOfLabel(d: Draft, l: DraftLine) {
        val i = try { label(l.label) } catch (e: Offline) { return } catch (e: SessionExpired) { return } catch (_: ServerError) { null } // not synced yet: go on without
        l.labelRead = true
        if (l !in d.lines || d.unsure) return
        val s = _stock.value
        // '' = an inward without a location
        val at = i?.takeIf { it.slip_no.isNotEmpty() }?.let { it.location_id.orEmpty() }
        if (at != null && !l.locByHand && s.located && (at.isEmpty() || s.active.any { it.id == at }) && (if (d.type == MoveType.IN) at.isNotEmpty() else (s.byId[l.item]?.at(at) ?: 0.0) > 0)) l.loc = at
        if (l.orNo.isNotBlank()) return
        val or = i?.or_jr_no.orEmpty(); val jc = i?.job_card_no.orEmpty()
        // two labels of the same box and order are one line
        val twin = d.lines.firstOrNull { k -> k !== l && k.item == l.item && k.loc == l.loc && k.order?.or_jr_no.orEmpty() == or && !(k.orNo.isNotBlank() && k.order == null) && (jc.isEmpty() || k.jobCard == jc || k.jobCard.isEmpty()) }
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
            // the answer about a scanned label may still be on its way; without it the outward would lose its order
            if (!d.unsure) for (l in d.lines.toList()) {
                l.lookup?.join()
                if (!l.labelRead && l in d.lines) orderOfLabel(d, l)
                if (!l.labelRead && l in d.lines) { d.problem = "Label ${l.label} could not be read. Check the Wi-Fi and press Save again."; return }
            }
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
        if (_stock.value.located) d.lines.firstOrNull { it.loc == null }?.let { return "Choose the location of ${codeOf(it)}." }
        if (d.kind == Kind.OUT && d.party.isBlank()) return "Enter who it is issued to."
        if (d.kind == Kind.BACK && d.party.isBlank()) return "Enter where it comes back from."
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
        if (d.type != MoveType.COUNT) { put("move_date", d.date.toString()); put("party", when (d.kind) { Kind.BACK -> BACK_FROM + d.party.trim(); Kind.SCRAP -> SCRAPPED; else -> d.party.trim() }); put("ref_no", d.challan.trim()); put("order_no", d.po.trim()); put("person", d.person.trim()) }
        put("note", d.note.trim())
        putJsonArray("lines") {
            d.lines.forEach { l ->
                addJsonObject {
                    put("sync_id", l.syncId); put("item_id", l.item); put("qty", l.qty.replace(",", "").trim()); put("scanned", l.scanned); put("label_no", l.label)
                    put("or_no", l.order?.or_jr_no.orEmpty()); put("job_card_no", l.jobCard)
                    if (_stock.value.located && l.loc != null) put("location_id", l.loc)
                }
            }
        }
    })
}

data class LabelLine(val item: Int, val move: Int?, val count: Int, /** null: as on the entry or the item; blank: none, a transfer. */ val vendor: String? = null)
