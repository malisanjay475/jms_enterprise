import AppKit
import SwiftUI

// Visitors in JMS Chat for Mac: my visitors, approvals, today's register, one visit, book a visit.
// Same screens and rules as android_chat/.../ui/VisitorsScreen.kt and the web app's
// BACKEND/PUBLIC/assets/chat-visitors.js; the server (/api/chat/visitors/*) checks every action.

// MARK: - Models

struct VmMe {
    var username = ""
    var isAdmin = false
    var isSecurity = false
    var isApprover = false
    var bookFactories: [Int] = []
    /** Super Admin, Admin, CFO, visitor admins, "All visitors (view only)": All visitors + Dashboard */
    var seesAll = false
}

extension VmMe: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        username = c.v("username", "")
        isAdmin = c.v("is_admin", false)
        isSecurity = c.v("is_security", false)
        isApprover = c.v("is_approver", false)
        bookFactories = c.v("book_factories", [Int]())
        seesAll = c.v("sees_all", false)
    }
}

struct VmFactory: Identifiable {
    var id = 0
    var name = ""
}

extension VmFactory: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        id = c.v("id", 0)
        name = c.v("name", "")
    }
}

struct VmMeReply {
    var me = VmMe()
    var factories: [VmFactory] = []
    var defaultFactory: Int?
    /** factory id (as text) -> departments that have approvers */
    var departments: [String: [String]] = [:]
    var purposes: [String] = []
}

extension VmMeReply: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        me = c.v("me", VmMe())
        factories = c.v("factories", [VmFactory]())
        defaultFactory = c.o("default_factory")
        departments = c.v("departments", [String: [String]]())
        purposes = c.v("purposes", [String]())
    }
}

struct VmCan {
    var approve = false, reject = false, noteRequired = false, cancel = false
    var checkin = false, checkout = false, share = false
}

extension VmCan: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        approve = c.v("approve", false)
        reject = c.v("reject", false)
        noteRequired = c.v("note_required", false)
        cancel = c.v("cancel", false)
        checkin = c.v("checkin", false)
        checkout = c.v("checkout", false)
        share = c.v("share", false)
    }
}

struct VmVisit: Identifiable {
    var id = 0
    var visitNo = ""
    var factoryId = 0
    var kind = "walkin"
    var status = ""
    var statusLabel = ""
    var visitorName = ""
    var mobile = ""
    var company = ""
    var comingFrom = ""
    var purpose = ""
    var hostUsername: String?
    var hostName = ""
    var department = ""
    var peopleCount = 1
    var vehicleNo = ""
    var items = ""
    var idType: String?
    var idLast4: String?
    var hasPhoto = false
    var atGate = false
    var visitDate = ""
    var timeFrom: String?
    var timeTo: String?
    var note: String?
    var createdBy = ""
    var decidedBy: String?
    var decidedAt: String?
    var decidedNote: String?
    var checkinAt: String?
    var checkinBy: String?
    var checkoutAt: String?
    var blocked = false
    var blockReason: String?
    var factoryName = ""
    var gateName = ""
    var overstay = false
    var can = VmCan()
    /** /visit.html?p=… when this person may share the visitor's link */
    var passPath: String?
    /** numbered physical visitor passes given at check-in (one per person) */
    var passes: [Int] = []
}

extension VmVisit: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        id = c.v("id", 0)
        visitNo = c.v("visit_no", "")
        factoryId = c.v("factory_id", 0)
        kind = c.v("kind", "walkin")
        status = c.v("status", "")
        statusLabel = c.v("status_label", "")
        visitorName = c.v("visitor_name", "")
        mobile = c.s("mobile") ?? ""
        company = c.v("company", "")
        comingFrom = c.v("coming_from", "")
        purpose = c.v("purpose", "")
        hostUsername = c.o("host_username")
        hostName = c.v("host_name", "")
        department = c.v("department", "")
        peopleCount = c.v("people_count", 1)
        vehicleNo = c.v("vehicle_no", "")
        items = c.v("items", "")
        idType = c.o("id_type")
        idLast4 = c.s("id_last4")
        hasPhoto = c.v("has_photo", false)
        atGate = c.v("at_gate", false)
        visitDate = String((c.s("visit_date") ?? "").prefix(10))
        timeFrom = c.o("time_from")
        timeTo = c.o("time_to")
        note = c.o("note")
        createdBy = c.v("created_by", "")
        decidedBy = c.o("decided_by")
        decidedAt = c.o("decided_at")
        decidedNote = c.o("decided_note")
        checkinAt = c.o("checkin_at")
        checkinBy = c.o("checkin_by")
        checkoutAt = c.o("checkout_at")
        blocked = c.v("blocked", false)
        blockReason = c.o("block_reason")
        factoryName = c.v("factory_name", "")
        gateName = c.v("gate_name", "")
        overstay = c.v("overstay", false)
        can = c.v("can", VmCan())
        passPath = c.o("pass_path")
        passes = c.v("passes", [Int]())
    }
}

struct VmPassUsed: Decodable {
    var no = 0
    var visitorName = ""
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        no = c.v("no", 0)
        visitorName = c.v("visitor_name", "")
    }
}

/** For the check-in sheet: the gate's numbered passes and which are with visitors inside. */
struct VmPassesReply: Decodable {
    var total = 0
    var used: [VmPassUsed] = []
    var people = 1
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        total = c.v("total", 0)
        used = c.v("used", [VmPassUsed]())
        people = c.v("people", 1)
    }
}

struct VmListReply {
    var rows: [VmVisit] = []
    var names: [String: String] = [:]
}

extension VmListReply: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        rows = c.v("rows", [VmVisit]())
        names = c.v("names", [String: String]())
    }
}

/** One day or month of the dashboard graphs (key = YYYY-MM-DD or YYYY-MM). */
struct VmStatBar: Identifiable {
    var key = ""
    var visits = 0
    var came = 0
    var people = 0
    var id: String { key }
}

struct VmStats {
    var day = ""
    var visits = 0, came = 0, people = 0, inside = 0, waiting = 0, expected = 0, left = 0, rejected = 0
    var month = VmStatBar()
    var days: [VmStatBar] = []
    var months: [VmStatBar] = []
}

private struct VmStatRow: Decodable {
    var bar: VmStatBar
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        let k: String = c.v("day", "")
        bar = VmStatBar(key: k.isEmpty ? c.v("month", "") : k, visits: c.v("visits", 0), came: c.v("came", 0), people: c.v("people", 0))
    }
}

private struct VmStatToday: Decodable {
    var t = VmStats()
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        t.day = c.v("day", ""); t.visits = c.v("visits", 0); t.came = c.v("came", 0); t.people = c.v("people", 0)
        t.inside = c.v("inside", 0); t.waiting = c.v("waiting", 0); t.expected = c.v("expected", 0)
        t.left = c.v("left", 0); t.rejected = c.v("rejected", 0)
    }
}

extension VmStats: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        if let t: VmStatToday = c.o("today") { self = t.t }
        if let m: VmStatRow = c.o("month") { month = m.bar }
        days = c.v("days", [VmStatRow]()).map(\.bar)
        months = c.v("months", [VmStatRow]()).map(\.bar)
    }
}

struct VmEvent: Identifiable {
    var id = UUID()
    var kind = ""
    var toValue: String?
    var note: String?
    var byUser = ""
    var createdAt: String?
}

extension VmEvent: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        kind = c.v("kind", "")
        toValue = c.o("to_value")
        note = c.o("note")
        byUser = c.v("by_user", "")
        createdAt = c.o("created_at")
    }
}

struct VmDetailReply {
    var visit = VmVisit()
    var events: [VmEvent] = []
    var pastVisits = 0
    var names: [String: String] = [:]
}

extension VmDetailReply: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        visit = c.v("visit", VmVisit())
        events = c.v("events", [VmEvent]())
        pastVisits = c.v("past_visits", 0)
        names = c.v("names", [String: String]())
    }
}

struct VmUser: Identifiable {
    var username = ""
    var id: String { username }
}

extension VmUser: Decodable {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        username = c.v("username", "")
    }
}

private struct VmUsersReply: Decodable {
    var users: [VmUser] = []
    var names: [String: String] = [:]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        users = c.v("users", [VmUser]())
        names = c.v("names", [String: String]())
    }
}

private struct VmPhotoReply: Decodable {
    var photo: String?
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        photo = c.o("photo")
    }
}

struct VmBooked {
    var visitNo = ""
    var status = ""
}

private struct VmBookReply: Decodable {
    var visit = VmBooked()
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: JK.self)
        let v = try? c.nestedContainer(keyedBy: JK.self, forKey: JK("visit"))
        visit = VmBooked(visitNo: v?.v("visit_no", "") ?? "", status: v?.v("status", "") ?? "")
    }
}

// MARK: - API (/api/chat/visitors/*, BACKEND/src/modules/visitors/registerVisitorRoutes.js)

extension Api {
    static func vmMe() async throws -> VmMeReply { try await get("/api/chat/visitors/me") }

    static func vmVisits(_ view: String, day: String? = nil, q: String = "", from: String? = nil, to: String? = nil) async throws -> VmListReply {
        var path = "/api/chat/visitors/visits?view=" + enc(view)
        if let day { path += "&from=\(day)&to=\(day)&q=" + enc(q) }
        else if let from, let to { path += "&from=\(from)&to=\(to)&q=" + enc(q) }
        return try await get(path)
    }

    static func vmStats() async throws -> VmStats { try await get("/api/chat/visitors/stats") }

    static func vmVisit(_ ref: String) async throws -> VmDetailReply { try await get("/api/chat/visitors/visits/" + enc(ref)) }

    static func vmPhoto(_ ref: String) async throws -> String? {
        (try await get("/api/chat/visitors/visits/" + enc(ref) + "/photo") as VmPhotoReply).photo
    }

    static func vmPasses(_ ref: String) async throws -> VmPassesReply { try await get("/api/chat/visitors/visits/" + enc(ref) + "/passes") }

    static func vmCheckin(_ ref: String, people: Int, passes: [Int]) async throws {
        try await call("POST", "/api/chat/visitors/visits/" + enc(ref) + "/action", json: ["action": "checkin", "people": people, "passes": passes])
    }

    static func vmAction(_ ref: String, _ action: String, note: String) async throws {
        let n: Any = note.isEmpty ? NSNull() : note
        try await call("POST", "/api/chat/visitors/visits/" + enc(ref) + "/action", json: ["action": action, "note": n])
    }

    static func vmUsers(_ q: String) async throws -> ([VmUser], [String: String]) {
        let r: VmUsersReply = try await get("/api/chat/visitors/users?q=" + enc(q))
        return (r.users, r.names)
    }

    static func vmBook(_ body: [String: Any]) async throws -> VmBooked {
        (try await send("POST", "/api/chat/visitors/visits", body) as VmBookReply).visit
    }
}

// MARK: - Helpers (India time, whatever the Mac's zone is)

private let vmIST = TimeZone(identifier: "Asia/Kolkata") ?? .current
private func vmFormatter(_ f: String) -> DateFormatter {
    let d = DateFormatter()
    d.locale = Locale(identifier: "en_US_POSIX")
    d.timeZone = vmIST
    d.dateFormat = f
    return d
}
private let vmYMD = vmFormatter("yyyy-MM-dd")
private let vmTime = vmFormatter("h:mm a")
private let vmStampF = vmFormatter("d MMM, h:mm a")
private let vmDayF = vmFormatter("EEE, d MMM")
/** Times picked on this Mac: its own clock, as the user sees them. */
private let vmHM: DateFormatter = {
    let d = DateFormatter()
    d.locale = Locale(identifier: "en_US_POSIX")
    d.dateFormat = "HH:mm"
    return d
}()

private func vmToday() -> String { vmYMD.string(from: Date()) }
private func vmAddDays(_ ymd: String, _ n: Int) -> String {
    guard let d = vmYMD.date(from: ymd) else { return ymd }
    return vmYMD.string(from: d.addingTimeInterval(Double(n) * 86400))
}
/** last day of a YYYY-MM month */
private func vmMonthEnd(_ ym: String) -> String {
    let p = ym.split(separator: "-").compactMap { Int($0) }
    guard p.count == 2 else { return ym + "-28" }
    let days = [31, (p[0] % 4 == 0 && (p[0] % 100 != 0 || p[0] % 400 == 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][max(0, min(11, p[1] - 1))]
    return String(format: "%@-%02d", ym, days)
}
private func vmDay(_ ymd: String) -> String {
    let t = vmToday()
    if ymd == t { return "Today" }
    if ymd == vmAddDays(t, 1) { return "Tomorrow" }
    if ymd == vmAddDays(t, -1) { return "Yesterday" }
    return vmYMD.date(from: ymd).map { vmDayF.string(from: $0) } ?? ymd
}
private func vmT12(_ iso: String?) -> String { iso?.parsedDate.map { vmTime.string(from: $0).lowercased() } ?? "" }
private func vmStamp(_ iso: String?) -> String { iso?.parsedDate.map { vmStampF.string(from: $0).replacingOccurrences(of: "AM", with: "am").replacingOccurrences(of: "PM", with: "pm") } ?? "" }
private func vmWhen(_ v: VmVisit) -> String {
    var s = vmDay(v.visitDate)
    if let f = v.timeFrom, !f.isEmpty { s += " " + f + ((v.timeTo ?? "").isEmpty ? "" : "–" + (v.timeTo ?? "")) }
    return s
}
private func vmStatusColor(_ s: String) -> Color {
    switch s {
    case "booked", "pending": return Color(hex: 0xB45309)
    case "approved": return Color(hex: 0x15803D)
    case "inside": return Color(hex: 0x1D4ED8)
    case "left": return Color(hex: 0x475569)
    case "rejected", "cancelled": return Color(hex: 0xB91C1C)
    default: return Color(hex: 0x64748B)
    }
}
private let vmEventLabel: [String: String] = [
    "booked": "Booked", "auto_approved": "Booked and approved", "submitted": "Sent from the gate",
    "details": "Visitor filled the form", "escalated": "Sent to department approvers", "approved": "Approved",
    "rejected": "Rejected", "cancelled": "Cancelled", "checked_in": "Checked in", "checked_out": "Checked out", "status": "Status"
]
private let vmRed = Color(hex: 0xB91C1C)
private let vmOk = Color(hex: 0x15803D)

private let visitRefPattern = try? NSRegularExpression(pattern: #"Visitor Desk · (VIS-(?:F\d+-)?\d+)\b"#)
/** The visit number at the end of a "Visitor Desk" chat message, if any. */
func visitRefIn(_ body: String) -> String? {
    let ns = body as NSString
    guard let m = visitRefPattern?.firstMatch(in: body, range: NSRange(location: 0, length: ns.length)), m.numberOfRanges > 1 else { return nil }
    return ns.substring(with: m.range(at: 1))
}

private func vmPhotoImage(_ data: String?) -> NSImage? {
    guard let data, let comma = data.range(of: "base64,") else { return nil }
    guard let bytes = Data(base64Encoded: String(data[comma.upperBound...]), options: .ignoreUnknownCharacters) else { return nil }
    return NSImage(data: bytes)
}

private func vmShareURL(_ v: VmVisit) -> String? {
    guard let p = v.passPath, !p.isEmpty else { return nil }
    return p.lowercased().hasPrefix("http") ? p : Api.base + p
}

private func vmShareText(_ v: VmVisit, _ url: String) -> String {
    let day = vmYMD.date(from: v.visitDate).map { vmDayF.string(from: $0) } ?? v.visitDate
    let at = (v.timeFrom ?? "").isEmpty ? "" : " at " + (v.timeFrom ?? "")
    return "Your visit to \(v.factoryName.isEmpty ? "our factory" : v.factoryName) on \(day)\(at) is booked. "
        + "Open this link to fill your details and get your gate pass: \(url)"
}

private struct VmPill: View {
    let text: String
    let color: Color
    var body: some View {
        Text(text).font(.caption2.bold()).foregroundStyle(color).lineLimit(1)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(0.13)))
    }
}

// MARK: - Model

enum VmPane: Equatable { case empty, visit(String), book }

struct VmTab: Identifiable {
    let id: String
    let label: String
}

private struct VmInfo: Identifiable {
    let id: String
    let value: String
}

@MainActor
final class VisitorsModel: ObservableObject {
    @Published var meta: VmMeReply?
    @Published var failed: String?
    @Published var view = "mine"
    @Published var rows: [VmVisit]?
    @Published var names: [String: String] = [:]
    @Published var waiting = 0
    @Published var query = ""
    @Published var pane: VmPane = .empty
    @Published var detail: VmDetailReply?
    @Published var photo: NSImage?
    @Published var detailError: String?
    @Published var listError: String?
    @Published var toast: String?
    /** All visitors: a range chip, or a day / month picked on a dashboard graph */
    @Published var allRange = "30"
    @Published var allPick: (String, String)?
    @Published var stats: VmStats?
    @Published var statsError: String?

    private var listTask: Task<Void, Never>?

    var canBook: Bool { !(meta?.me.bookFactories.isEmpty ?? true) }
    var tabs: [VmTab] {
        var t = [VmTab(id: "mine", label: "My visitors")]
        let me = meta?.me
        // Approvals: only people who decide visits, or when something waits for them (a walk-in for the host)
        if me?.isApprover == true || me?.isAdmin == true || waiting > 0 {
            t.append(VmTab(id: "approvals", label: waiting > 0 ? "Approvals (\(waiting))" : "Approvals"))
        }
        if let me, me.isSecurity || me.isApprover || me.isAdmin { t.append(VmTab(id: "register", label: "Today")) }
        if me?.seesAll == true {
            t.append(VmTab(id: "dash", label: "Dashboard"))
            t.append(VmTab(id: "all", label: "All visitors"))
        }
        return t
    }

    var allDates: (String, String) {
        if let p = allPick { return p }
        let t = vmToday()
        switch allRange {
        case "today": return (t, t)
        case "7": return (vmAddDays(t, -6), t)
        case "month": return (String(t.prefix(8)) + "01", vmMonthEnd(String(t.prefix(7))))
        case "last":
            let first = String(t.prefix(8)) + "01", prev = vmAddDays(first, -1)
            return (String(prev.prefix(8)) + "01", prev)
        default: return (vmAddDays(t, -29), t)
        }
    }

    func loadStats() {
        Task {
            do { stats = try await Api.vmStats(); statsError = nil }
            catch { statsError = error.localizedDescription }
        }
    }

    /** a dashboard bar: that day, or that whole month, in All visitors */
    func pick(_ key: String) {
        allPick = key.count == 7 ? (key + "-01", vmMonthEnd(key)) : (key, key)
        view = "all"
        query = ""
        rows = nil
        reloadList()
    }

    func setRange(_ k: String) {
        allRange = k
        allPick = nil
        rows = nil
        reloadList()
    }

    func start(open ref: String?) async {
        if meta == nil {
            do { meta = try await Api.vmMe() } catch { failed = error.localizedDescription; return }
        }
        if let ref { openVisit(ref) }
        reloadList()
    }

    func nm(_ u: String?) -> String {
        guard let u, !u.isEmpty else { return "" }
        if u == "visitor" { return "visitor" }
        if u == "system" { return "System" }
        return names[u] ?? detail?.names[u] ?? u
    }

    func reloadList(debounce: Bool = false) {
        listTask?.cancel()
        let v = view, q = query.trimmingCharacters(in: .whitespaces), range = allDates
        if v == "dash" { loadStats(); return }
        listTask = Task {
            if debounce { try? await Task.sleep(nanoseconds: 350_000_000) }
            if Task.isCancelled { return }
            do {
                let r: VmListReply
                if v == "all" { r = try await Api.vmVisits(v, q: q, from: range.0, to: range.1) }
                else { r = try await Api.vmVisits(v, day: v == "register" ? vmToday() : nil, q: q) }
                if Task.isCancelled || v != view { return }
                rows = r.rows
                names.merge(r.names) { _, n in n }
                listError = nil
                if v == "approvals" { waiting = r.rows.count }
            } catch {
                if Task.isCancelled { return }
                rows = []
                listError = error.localizedDescription
            }
            if v != "approvals", let a = try? await Api.vmVisits("approvals") { waiting = a.rows.count }
        }
    }

    func setView(_ v: String) {
        guard v != view else { return }
        view = v
        query = ""
        rows = nil
        reloadList()
    }

    func openVisit(_ ref: String) {
        if case .visit(let cur) = pane, cur == ref, detail != nil {} else { detail = nil; photo = nil }
        pane = .visit(ref)
        detailError = nil
        Task {
            do {
                let r = try await Api.vmVisit(ref)
                guard pane == .visit(ref) else { return }
                detail = r
                if r.visit.hasPhoto, photo == nil {
                    let p = try? await Api.vmPhoto(ref)
                    if pane == .visit(ref) { photo = vmPhotoImage(p ?? nil) }
                }
            } catch {
                if pane == .visit(ref) { detailError = error.localizedDescription }
            }
        }
    }

    func refreshAll() {
        reloadList()
        if case .visit(let ref) = pane { openVisit(ref) }
    }

    func done(_ message: String, ref: String) {
        say(message)
        reloadList()
        if case .visit(let cur) = pane, cur == ref { openVisit(ref) }
    }

    func say(_ message: String) {
        toast = message
        Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if toast == message { toast = nil }
        }
    }
}

// MARK: - Window

/** Opened from the toolbar, the Chat menu or "Open visit" under a Visitor Desk message. */
struct VisitorsSheet: View {
    @EnvironmentObject private var app: AppState
    @Environment(\.dismiss) private var dismiss
    @StateObject private var model = VisitorsModel()
    @State private var acting: VmActing?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "person.text.rectangle").foregroundStyle(Color.accentGreen)
                Text("Visitors").font(.title3.bold())
                Spacer()
                if model.canBook {
                    Button { model.pane = .book } label: { Label("Book a visit", systemImage: "plus") }
                }
                Button { model.refreshAll() } label: { Image(systemName: "arrow.clockwise") }
                    .help("Refresh")
                Button("Close") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            .padding()
            Divider()
            if let f = model.failed {
                Text(f).foregroundStyle(.red).padding(30).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.meta == nil {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.view == "dash" {
                VStack(spacing: 0) {
                    VmTabPicker(model: model).frame(maxWidth: 640)
                    VisitorsDashboard(model: model)
                }
            } else {
                HStack(spacing: 0) {
                    VisitorsList(model: model, acting: $acting)
                        .frame(width: 380)
                    Divider()
                    Group {
                        switch model.pane {
                        case .empty:
                            VStack(spacing: 10) {
                                Image(systemName: "person.text.rectangle").font(.system(size: 46)).foregroundStyle(.tertiary)
                                Text("Pick a visitor to see the details.").foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                        case .visit:
                            VisitDetailView(model: model, acting: $acting)
                        case .book:
                            if let meta = model.meta {
                                VisitBookForm(model: model, meta: meta)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .frame(width: 1000, height: 680)
        .overlay(alignment: .bottom) {
            if let t = model.toast {
                Text(t).padding(.horizontal, 16).padding(.vertical, 9)
                    .background(Capsule().fill(Color.black.opacity(0.85)))
                    .foregroundStyle(.white)
                    .padding(.bottom, 22)
                    .transition(.opacity)
            }
        }
        .sheet(item: $acting) { a in
            VisitActionSheet(acting: a) { message in
                acting = nil
                model.done(message, ref: a.visit.visitNo)
            }
        }
        .task {
            let ref = app.visitRef
            app.visitRef = nil
            await model.start(open: ref)
        }
        .onDisappear { app.refreshVisitorsWaiting() }
    }
}

struct VmActing: Identifiable {
    let visit: VmVisit
    let action: String
    var id: String { visit.visitNo + action }
}

private struct VisitorsList: View {
    @ObservedObject var model: VisitorsModel
    @Binding var acting: VmActing?

    var body: some View {
        VStack(spacing: 0) {
            VmTabPicker(model: model)
            if model.view == "all" {
                HStack(spacing: 6) {
                    ForEach(vmRangeChips) { c in
                        Button(c.label) { model.setRange(c.id) }
                            .buttonStyle(.bordered)
                            .tint(model.allPick == nil && model.allRange == c.id ? Color.accentGreen : nil)
                            .controlSize(.small)
                    }
                }
                .padding(.horizontal, 10)
                Text(vmRangeText(model.allDates)).font(.caption).foregroundStyle(.secondary).padding(.top, 4).padding(.bottom, 4)
            }
            if model.view == "register" || model.view == "all" {
                TextField("Search name, mobile, company, VIS…", text: $model.query)
                    .textFieldStyle(.roundedBorder)
                    .padding(.horizontal, 10)
                    .padding(.bottom, 8)
                    .onChange(of: model.query) { _ in model.reloadList(debounce: true) }
            }
            if let e = model.listError {
                ErrorBanner(text: e) { model.listError = nil }
            }
            if let rows = model.rows {
                if rows.isEmpty {
                    Text(emptyText).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(24)
                    Spacer()
                } else {
                    List(rows) { v in
                        VisitRow(v: v, host: v.hostName.isEmpty ? model.nm(v.hostUsername) : v.hostName,
                                 selected: model.pane == .visit(v.visitNo), acting: $acting)
                            .contentShape(Rectangle())
                            .onTapGesture { model.openVisit(v.visitNo) }
                    }
                    .listStyle(.inset)
                }
            } else {
                ProgressView().padding(30)
                Spacer()
            }
        }
    }

    private var emptyText: String {
        switch model.view {
        case "mine":
            return model.canBook ? "No visitors in the last 30 days. Use Book a visit to add one."
                : "No visitors for you in the last 30 days. When someone comes to meet you, you can approve them here."
        case "approvals": return "Nobody is waiting for your approval. ✅"
        case "all": return "No visitors in this period."
        default: return "No visitors today yet."
        }
    }
}

private struct VisitRow: View {
    let v: VmVisit
    let host: String
    let selected: Bool
    @Binding var acting: VmActing?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(v.visitorName).font(.body.weight(.semibold))
                    Text([v.visitNo, v.company, v.kind == "walkin" ? "Walk-in" : ""].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(.secondary)
                    Text([v.purpose, v.department, host.isEmpty ? "" : "Meeting " + host].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.callout).lineLimit(1)
                    Text(vmWhen(v) + (v.checkinAt != nil ? " · in " + vmT12(v.checkinAt) : "") + (v.checkoutAt != nil ? " · out " + vmT12(v.checkoutAt) : "")
                         + (v.peopleCount > 1 ? " · \(v.peopleCount) people" : ""))
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 6)
                VStack(alignment: .trailing, spacing: 3) {
                    VmPill(text: v.statusLabel.isEmpty ? v.status : v.statusLabel, color: vmStatusColor(v.status))
                    if v.overstay { VmPill(text: "Overstay", color: vmRed) }
                    if v.blocked { VmPill(text: "Blocklist", color: vmRed) }
                }
            }
            if v.status == "inside" && !v.passes.isEmpty { VmPassChips(list: v.passes) }
            let c = v.can
            if c.approve || c.checkin || c.checkout {
                HStack(spacing: 8) {
                    if c.approve { Button("✓ Approve") { acting = VmActing(visit: v, action: "approve") }.tint(vmOk).buttonStyle(.borderedProminent) }
                    if c.reject { Button("✕ Reject") { acting = VmActing(visit: v, action: "reject") }.foregroundStyle(vmRed) }
                    if c.checkin { Button("→ Check in · give pass") { acting = VmActing(visit: v, action: "checkin") }.tint(vmOk).buttonStyle(.borderedProminent) }
                    if c.checkout { Button("← Check out" + (v.passes.isEmpty ? "" : " · take pass " + v.passes.map(String.init).joined(separator: ", "))) { acting = VmActing(visit: v, action: "checkout") }.tint(vmOut).buttonStyle(.borderedProminent) }
                }
                .controlSize(.small)
                .padding(.top, 3)
            }
        }
        .padding(.vertical, 5)
        .padding(.leading, 6)
        .overlay(alignment: .leading) {
            if selected { RoundedRectangle(cornerRadius: 2).fill(Color.accentGreen).frame(width: 3) }
        }
    }
}

// MARK: - One visit

private struct VisitDetailView: View {
    @ObservedObject var model: VisitorsModel
    @Binding var acting: VmActing?

    var body: some View {
        if let e = model.detailError {
            Text(e).foregroundStyle(.red).padding(30).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let r = model.detail {
            content(r)
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func content(_ r: VmDetailReply) -> some View {
        let v = r.visit, c = v.can
        let pairs: [(String, String)] = [
            ("Mobile", v.mobile), ("Company", v.company), ("Coming from", v.comingFrom), ("Purpose", v.purpose),
            ("Department", v.department), ("Host", v.hostName.isEmpty ? model.nm(v.hostUsername) : v.hostName), ("When", vmWhen(v)),
            ("Factory", v.factoryName + (v.gateName.isEmpty ? "" : " · " + v.gateName)),
            ("People", v.peopleCount > 1 ? String(v.peopleCount) : ""), ("Vehicle", v.vehicleNo), ("Items", v.items),
            ("ID", v.idType.map { "\($0) ••\(v.idLast4 ?? "")" } ?? ""),
            ("Decided", v.decidedAt.map { vmStamp($0) + " by " + model.nm(v.decidedBy) + ((v.decidedNote ?? "").isEmpty ? "" : " · " + (v.decidedNote ?? "")) } ?? ""),
            ("Checked in", v.checkinAt.map { vmT12($0) + " by " + model.nm(v.checkinBy) } ?? ""),
            ("Checked out", vmT12(v.checkoutAt)),
            ("Visitor pass", v.passes.isEmpty ? "" : v.passes.map(String.init).joined(separator: ", ") + (v.status == "inside" ? "" : " (returned)")),
            ("Note", v.note ?? "")
        ]
        let info = pairs.filter { !$0.1.isEmpty }.map { VmInfo(id: $0.0, value: $0.1) }
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 14) {
                    Group {
                        if let p = model.photo {
                            Image(nsImage: p).resizable().aspectRatio(contentMode: .fill)
                        } else {
                            ZStack {
                                colorFor(v.visitorName)
                                Text(initials(v.visitorName.isEmpty ? "?" : v.visitorName)).font(.system(size: 28, weight: .semibold)).foregroundStyle(.white)
                            }
                        }
                    }
                    .frame(width: 84, height: 84)
                    .clipShape(Circle())
                    VStack(alignment: .leading, spacing: 4) {
                        Text(v.visitorName).font(.title2.bold())
                        Text(v.kind == "booked" ? "Booked by " + model.nm(v.createdBy) : "Walk-in (" + (v.atGate ? "at the gate" : "poster link") + ")")
                            .foregroundStyle(.secondary)
                        HStack(spacing: 6) {
                            VmPill(text: v.statusLabel.isEmpty ? v.status : v.statusLabel, color: vmStatusColor(v.status))
                            if v.overstay { VmPill(text: "Overstay", color: vmRed) }
                            if v.blocked { VmPill(text: "Mobile on blocklist", color: vmRed) }
                        }
                        if v.blocked, let br = v.blockReason, !br.isEmpty {
                            Text("Blocklist: " + br).font(.callout.weight(.semibold)).foregroundStyle(vmRed)
                        }
                    }
                    Spacer()
                    Text(v.visitNo).font(.headline.monospaced()).foregroundStyle(.secondary)
                }
                if r.pastVisits > 0 {
                    Text("\(r.pastVisits) earlier visit\(r.pastVisits > 1 ? "s" : "")").font(.caption).foregroundStyle(.secondary)
                }
                HStack(spacing: 8) {
                    if c.approve { Button("✓ Approve") { acting = VmActing(visit: v, action: "approve") }.tint(vmOk).buttonStyle(.borderedProminent) }
                    if c.reject { Button("✕ Reject") { acting = VmActing(visit: v, action: "reject") }.foregroundStyle(vmRed) }
                    if c.checkin { Button("→ Check in · give pass") { acting = VmActing(visit: v, action: "checkin") }.tint(vmOk).buttonStyle(.borderedProminent) }
                    if c.checkout { Button("← Check out" + (v.passes.isEmpty ? "" : " · take pass " + v.passes.map(String.init).joined(separator: ", "))) { acting = VmActing(visit: v, action: "checkout") }.tint(vmOut).buttonStyle(.borderedProminent) }
                    if !v.mobile.isEmpty {
                        Button { copy(v.mobile); model.say("Mobile copied") } label: { Label("Copy mobile", systemImage: "phone") }
                    }
                    if c.cancel { Button("Cancel visit") { acting = VmActing(visit: v, action: "cancel") }.foregroundStyle(vmRed) }
                }
                Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 5) {
                    ForEach(info) { row in
                        GridRow {
                            Text(row.id).foregroundStyle(.secondary)
                            Text(row.value).fontWeight(.medium).textSelection(.enabled)
                        }
                    }
                }
                .font(.callout)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 10).fill(Color.secondary.opacity(0.08)))
                if c.share, let url = vmShareURL(v) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Visitor's link").font(.headline)
                        Text("Send it to the visitor: they add their photo before coming, and the pass opens on the day.")
                            .font(.caption).foregroundStyle(.secondary)
                        HStack(spacing: 8) {
                            Button {
                                let digits = String(v.mobile.filter(\.isNumber).suffix(10))
                                var allowed = CharacterSet.alphanumerics
                                allowed.insert(charactersIn: "-._~")
                                let text = vmShareText(v, url).addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
                                if let u = URL(string: "https://wa.me/91\(digits)?text=\(text)") { NSWorkspace.shared.open(u) }
                            } label: { Label("WhatsApp", systemImage: "paperplane.fill") }
                                .tint(Color.accentGreen).buttonStyle(.borderedProminent)
                            Button { copy(vmShareText(v, url)); model.say("Link copied") } label: { Label("Copy link", systemImage: "doc.on.doc") }
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 10).fill(Color.blue.opacity(0.08)))
                }
                Text("History").font(.headline)
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(r.events) { e in
                        VStack(alignment: .leading, spacing: 1) {
                            Text((vmEventLabel[e.kind] ?? e.kind) + (e.kind == "status" && !(e.toValue ?? "").isEmpty ? " → " + (e.toValue ?? "") : ""))
                                .font(.callout.weight(.semibold))
                            Text(model.nm(e.byUser) + " · " + vmStamp(e.createdAt)).font(.caption).foregroundStyle(.secondary)
                            if let n = e.note, !n.isEmpty { Text(n).font(.callout) }
                        }
                    }
                    if r.events.isEmpty { Text("Nothing yet.").foregroundStyle(.secondary) }
                }
            }
            .padding(20)
        }
    }

    private func copy(_ s: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
    }
}

// MARK: - Approve / reject / cancel / check-in / check-out

private struct VisitActionSheet: View {
    let acting: VmActing
    var onDone: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var busy = false
    @State private var error: String?

    private var v: VmVisit { acting.visit }
    private var needNote: Bool { acting.action == "approve" && v.can.noteRequired }
    private var red: Bool { acting.action == "reject" || acting.action == "cancel" }

    var body: some View {
        if acting.action == "checkin" {
            VmCheckinSheet(v: v, onDone: onDone)
        } else if acting.action == "checkout" {
            VmCheckoutSheet(v: v, onDone: onDone)
        } else {
            noteBody
        }
    }

    private var noteBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.title3.bold())
            if v.blocked {
                Text("⚠ This mobile is on the visitor blocklist" + ((v.blockReason ?? "").isEmpty ? "" : ": " + (v.blockReason ?? "")) + ".")
                    .font(.callout.weight(.semibold)).foregroundStyle(vmRed)
            }
            if needNote && !v.blocked {
                Text("You are not the host or an approver of \(v.department). Write how the host confirmed.").font(.callout)
            }
            Text(label).font(.caption).foregroundStyle(.secondary)
            TextEditor(text: $note)
                .font(.body)
                .frame(height: 70)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.secondary.opacity(0.3)))
                .onChange(of: note) { n in if n.count > 500 { note = String(n.prefix(500)) } }
            if let error { Text(error).font(.caption).foregroundStyle(vmRed) }
            HStack {
                Spacer()
                Button("Back") { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
                Button(goLabel) { go() }
                    .keyboardShortcut(.defaultAction)
                    .tint(red ? vmRed : vmOk)
                    .buttonStyle(.borderedProminent)
                    .disabled(busy)
            }
        }
        .padding(20)
        .frame(width: 420)
    }

    private var title: String {
        switch acting.action {
        case "approve": return "Approve \(v.visitorName)?"
        case "reject": return "Reject \(v.visitorName)?"
        case "cancel": return "Cancel this visit?"
        case "checkin": return "Check in \(v.visitorName)?"
        default: return "Check out \(v.visitorName)?"
        }
    }

    private var label: String {
        if needNote && v.blocked { return "Why you allow this visitor *" }
        if needNote { return "How it was confirmed *" }
        return acting.action == "reject" ? "Reason (the host is told)" : "Note (optional)"
    }

    private var goLabel: String {
        ["approve": "Approve", "reject": "Reject", "cancel": "Cancel visit", "checkin": "Check in"][acting.action] ?? "Check out"
    }

    private func go() {
        let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if needNote && n.isEmpty { error = v.blocked ? "Write why you allow this visitor." : "Write how the host confirmed."; return }
        busy = true
        Task {
            do {
                try await Api.vmAction(v.visitNo, acting.action, note: n)
                let done = ["approve": "Approved", "reject": "Rejected", "cancel": "Cancelled", "checkin": "Checked in"][acting.action] ?? "Checked out"
                onDone(done)
            } catch {
                busy = false
                self.error = error.localizedDescription
            }
        }
    }
}

// MARK: - Book a visit

private struct VisitBookForm: View {
    @ObservedObject var model: VisitorsModel
    let meta: VmMeReply

    @State private var factory: Int = 0
    @State private var dept = ""
    @State private var name = ""
    @State private var mobile = ""
    @State private var company = ""
    @State private var from = ""
    @State private var purpose = "Meeting"
    @State private var host: String?
    @State private var hostLabel = ""
    @State private var hostQuery = ""
    @State private var hostHits: [VmUser] = []
    @State private var hostNames: [String: String] = [:]
    @State private var day = Date()
    @State private var withTime = false
    @State private var tFrom = Calendar.current.date(bySettingHour: 10, minute: 0, second: 0, of: Date()) ?? Date()
    @State private var tTo = Calendar.current.date(bySettingHour: 11, minute: 0, second: 0, of: Date()) ?? Date()
    @State private var people = 1
    @State private var vehicle = ""
    @State private var note = ""
    @State private var busy = false
    @State private var error: String?
    @State private var searchTask: Task<Void, Never>?

    private var facs: [VmFactory] { meta.factories.filter { meta.me.bookFactories.contains($0.id) } }
    private var depts: [String] { meta.departments[String(factory)] ?? [] }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Book a visit").font(.title2.bold())
                if facs.isEmpty {
                    Text("You cannot book visits yet. Ask a visitor admin to add you as a booker (JMS → Visitors → Settings).")
                } else {
                    form
                }
            }
            .padding(20)
            .frame(maxWidth: 560, alignment: .leading)
        }
        .onAppear {
            if factory == 0 {
                factory = meta.defaultFactory.flatMap { meta.me.bookFactories.contains($0) ? $0 : nil } ?? facs.first?.id ?? 0
            }
        }
    }

    @ViewBuilder
    private var form: some View {
        Group { formTop }
        Group { formBottom }
    }

    @ViewBuilder
    private var formTop: some View {
        if facs.count > 1 {
            Picker("Factory *", selection: $factory) {
                ForEach(facs) { f in Text(f.name).tag(f.id) }
            }
            .onChange(of: factory) { _ in dept = "" }
        }
        if depts.isEmpty {
            Text("No departments are set up for this factory yet. A visitor admin adds them on the website under Visitors → Settings.")
                .font(.callout).foregroundStyle(vmRed)
        } else {
            Picker("Department *", selection: $dept) {
                Text("Choose…").tag("")
                ForEach(depts, id: \.self) { Text($0).tag($0) }
            }
        }
        TextField("Visitor name *", text: $name)
        TextField("Visitor mobile *", text: $mobile)
        HStack {
            TextField("Company", text: $company)
            TextField("Coming from (city)", text: $from)
        }
        Picker("Purpose", selection: $purpose) {
            ForEach(meta.purposes.isEmpty ? ["Meeting"] : meta.purposes, id: \.self) { Text($0).tag($0) }
        }
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Who they meet:").foregroundStyle(.secondary)
                Text(host == nil ? "Me (\(meta.me.username.isEmpty ? (Session.username ?? "") : meta.me.username))" : hostLabel).fontWeight(.medium)
                if host != nil { Button("Me") { host = nil; hostLabel = "" }.controlSize(.small) }
            }
            TextField("Someone else? Search staff", text: $hostQuery)
                .onChange(of: hostQuery) { q in search(q) }
            if !hostHits.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(hostHits) { u in
                        let n = hostNames[u.username]
                        Button {
                            host = u.username
                            hostLabel = n ?? u.username
                            hostQuery = ""
                            hostHits = []
                        } label: {
                            Text(n != nil && n != u.username ? "\(n ?? "") (\(u.username))" : u.username)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.vertical, 6).padding(.horizontal, 8)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        Divider()
                    }
                }
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.08)))
            }
        }
    }

    @ViewBuilder
    private var formBottom: some View {
        DatePicker("Date", selection: $day, in: Calendar.current.startOfDay(for: Date())...Date().addingTimeInterval(90 * 86400), displayedComponents: .date)
        Toggle("Set a time", isOn: $withTime)
        if withTime {
            HStack {
                DatePicker("From", selection: $tFrom, displayedComponents: .hourAndMinute)
                DatePicker("To", selection: $tTo, displayedComponents: .hourAndMinute)
            }
        }
        HStack {
            Stepper("People: \(people)", value: $people, in: 1...99)
            TextField("Vehicle no.", text: $vehicle)
                .onChange(of: vehicle) { v in let u = String(v.uppercased().prefix(20)); if u != v { vehicle = u } }
        }
        Text("Note for approver / security").font(.caption).foregroundStyle(.secondary)
        TextEditor(text: $note)
            .frame(height: 64)
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.secondary.opacity(0.3)))
        if let error { Text(error).foregroundStyle(vmRed) }
        HStack {
            Button("Cancel") { model.pane = .empty }
            Spacer()
            Button(busy ? "Booking…" : "Book visit") { book() }
                .tint(Color.accentGreen)
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(busy)
        }
        Text("If you approve visitors for this department, the visit is approved at once. Otherwise the department approver is asked in JMS Chat.")
            .font(.caption).foregroundStyle(.secondary)
    }

    private func search(_ q: String) {
        searchTask?.cancel()
        let s = q.trimmingCharacters(in: .whitespaces)
        if s.count < 2 { hostHits = []; return }
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if Task.isCancelled { return }
            if let r = try? await Api.vmUsers(s), !Task.isCancelled {
                hostHits = Array(r.0.prefix(8))
                hostNames.merge(r.1) { _, n in n }
            }
        }
    }

    private func book() {
        let digits = mobile.filter(\.isNumber)
        let n = name.trimmingCharacters(in: .whitespaces)
        let f = vmHM.string(from: tFrom), t = vmHM.string(from: tTo)
        if dept.isEmpty { error = "Choose the department."; return }
        if n.count < 2 { error = "Enter the visitor's name."; return }
        if digits.count < 10 { error = "Enter the visitor's 10-digit mobile."; return }
        if withTime && t <= f { error = "The end time must be after the start time."; return }
        error = nil
        busy = true
        // the picked calendar day, written in India time
        let c = Calendar.current.dateComponents([.year, .month, .day], from: day)
        let ymd = String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
        var body: [String: Any] = [
            "factory_id": factory, "department": dept, "visitor_name": n, "mobile": mobile.trimmingCharacters(in: .whitespaces),
            "company": company.trimmingCharacters(in: .whitespaces), "coming_from": from.trimmingCharacters(in: .whitespaces),
            "purpose": purpose, "visit_date": ymd, "people_count": people,
            "vehicle_no": vehicle.trimmingCharacters(in: .whitespaces), "note": note.trimmingCharacters(in: .whitespacesAndNewlines)
        ]
        body["host_username"] = host ?? NSNull()
        body["time_from"] = withTime ? f : NSNull()
        body["time_to"] = withTime ? t : NSNull()
        Task {
            do {
                let v = try await Api.vmBook(body)
                model.say(v.status == "approved" ? "✅ \(v.visitNo) booked and approved" : "📅 \(v.visitNo) booked, waiting approval")
                model.setView("mine")
                model.reloadList()
                if !v.visitNo.isEmpty { model.openVisit(v.visitNo) } else { model.pane = .empty }
            } catch {
                busy = false
                self.error = error.localizedDescription
            }
        }
    }
}

// MARK: - Approve / Reject under a Visitor Desk chat message

/** Visits shown under chat messages, by number (shared by every message row). */
@MainActor private enum VmChatCache {
    static var visits: [String: (at: Date, visit: VmVisit)] = [:]
}

/**
 * Under a Visitor Desk message: the visit's status and, only for people the server lets
 * decide (can.approve / can.reject), Approve and Reject. The server checks again on every
 * action, so nobody else can approve.
 */
struct VisitChatCard: View {
    let ref: String
    @EnvironmentObject private var app: AppState
    @State private var visit: VmVisit?
    @State private var acting: VmActing?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let v = visit {
                HStack(spacing: 6) {
                    VmPill(text: v.statusLabel.isEmpty ? v.status : v.statusLabel, color: vmStatusColor(v.status))
                    if let by = v.decidedBy, ["approved", "rejected", "inside", "left"].contains(v.status) {
                        Text("by \(by)").font(.caption).foregroundStyle(.secondary)
                    }
                }
                if v.can.approve || v.can.reject {
                    HStack(spacing: 8) {
                        if v.can.approve {
                            Button("Approve") { acting = VmActing(visit: v, action: "approve") }
                                .buttonStyle(.borderedProminent).tint(vmOk)
                        }
                        if v.can.reject {
                            Button("Reject") { acting = VmActing(visit: v, action: "reject") }
                                .buttonStyle(.bordered).tint(vmRed)
                        }
                    }
                }
            }
            Button("🪪 Open visit \(ref)") { app.openVisitors(ref) }
                .buttonStyle(.link)
                .font(.callout.weight(.semibold))
        }
        .task(id: ref) { await load(fresh: false) }
        .sheet(item: $acting) { a in
            VisitActionSheet(acting: a) { _ in
                acting = nil
                Task {
                    await load(fresh: true)
                    app.refreshVisitorsWaiting()
                }
            }
        }
    }

    private func load(fresh: Bool) async {
        if !fresh, let c = VmChatCache.visits[ref], Date().timeIntervalSince(c.at) < 30 {
            visit = c.visit
            return
        }
        if let r = try? await Api.vmVisit(ref) {
            VmChatCache.visits[ref] = (Date(), r.visit)
            visit = r.visit
        }
    }
}

// MARK: - Dashboard (Super Admin, Admin, CFO, visitor admins)

private struct VmTabPicker: View {
    @ObservedObject var model: VisitorsModel
    var body: some View {
        Picker("", selection: Binding(get: { model.view }, set: { model.setView($0) })) {
            ForEach(model.tabs) { t in Text(t.label).tag(t.id) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .padding(10)
    }
}

private let vmRangeChips = [VmTab(id: "today", label: "Today"), VmTab(id: "7", label: "7 days"), VmTab(id: "30", label: "30 days"),
                            VmTab(id: "month", label: "This month"), VmTab(id: "last", label: "Last month")]
private let vmMon3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
private let vmBarVisits = Color(hex: 0x93C5FD)
private let vmBarCame = Color(hex: 0x2563EB)

private func vmRangeText(_ r: (String, String)) -> String {
    r.0 == r.1 ? vmDay(r.0) : vmDay(r.0) + " – " + vmDay(r.1)
}

/** Grouped bars (light = visits, dark = came in); click a bar for that day / month. */
private struct VmBars: View {
    let bars: [VmStatBar]
    let label: (VmStatBar, Int) -> String
    let onPick: (String) -> Void

    var body: some View {
        let top = max(1, bars.map { max($0.visits, $0.came) }.max() ?? 1)
        let every = max(1, (bars.count + 11) / 12)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(bars.indices, id: \.self) { i in
                    barView(i, top: top, every: every)
                }
            }
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 2).fill(vmBarVisits).frame(width: 10, height: 10)
                Text("Visits").font(.caption)
                RoundedRectangle(cornerRadius: 2).fill(vmBarCame).frame(width: 10, height: 10).padding(.leading, 8)
                Text("Came in · highest \(top)").font(.caption)
            }
        }
    }

    private func barView(_ i: Int, top: Int, every: Int) -> some View {
        let b = bars[i]
        return VStack(spacing: 3) {
                        HStack(alignment: .bottom, spacing: 1) {
                            RoundedRectangle(cornerRadius: 2).fill(vmBarVisits)
                                .frame(height: max(b.visits > 0 ? 2 : 0, 140 * CGFloat(b.visits) / CGFloat(top)))
                            RoundedRectangle(cornerRadius: 2).fill(vmBarCame)
                                .frame(height: max(b.came > 0 ? 2 : 0, 140 * CGFloat(b.came) / CGFloat(top)))
                        }
                        .frame(height: 140, alignment: .bottom)
                        Text(i % every == 0 || i == bars.count - 1 ? label(b, i) : " ")
                            .font(.system(size: 9)).foregroundStyle(.secondary).lineLimit(1).fixedSize()
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                    .onTapGesture { onPick(b.key) }
                    .help("\(label(b, 0)): \(b.visits) visits, \(b.came) came in")
    }
}

private struct VmTile: View {
    let value: Int
    let label: String
    var sub = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(value)").font(.system(size: 24, weight: .bold)).foregroundStyle(Color.accentGreen)
            Text(label).font(.callout.weight(.semibold))
            if !sub.isEmpty { Text(sub).font(.caption).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 12).fill(Color.secondary.opacity(0.08)))
    }
}

/** Today, this month, day-wise (30 days) and month-wise (12 months). */
private struct VisitorsDashboard: View {
    @ObservedObject var model: VisitorsModel

    var body: some View {
        Group {
            if let s = model.stats {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        head("Today · " + vmDay(s.day))
                        HStack(spacing: 8) {
                            VmTile(value: s.came, label: "Came in today", sub: "\(s.people) people")
                            VmTile(value: s.inside, label: "Inside now")
                            VmTile(value: s.left, label: "Left today")
                            VmTile(value: s.expected, label: "Expected", sub: "approved, not come yet")
                            VmTile(value: s.waiting, label: "Waiting approval")
                            VmTile(value: s.visits, label: "Visits for today", sub: s.rejected > 0 ? "\(s.rejected) rejected" : "")
                        }
                        head("This month · " + monthName(s.month.key))
                        HStack(spacing: 8) {
                            VmTile(value: s.month.came, label: "Came in", sub: "\(s.month.people) people")
                            VmTile(value: s.month.visits, label: "Visits")
                            Spacer().frame(maxWidth: .infinity)
                            Spacer().frame(maxWidth: .infinity)
                        }
                        head("Day-wise · last 30 days")
                        VmBars(bars: s.days, label: { b, i in dayLabel(b.key, first: i == 0) }) { model.pick($0) }
                        Text("Click a day to see its visitors. Came in = by the day they checked in.").font(.caption).foregroundStyle(.secondary)
                        head("Month-wise · last 12 months")
                        VmBars(bars: s.months, label: { b, i in monthLabel(b.key, first: i == 0) }) { model.pick($0) }
                        Text("Click a month to see its visitors.").font(.caption).foregroundStyle(.secondary)
                    }
                    .padding(16)
                }
            } else if let e = model.statsError {
                Text(e).foregroundStyle(.red).padding(30).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { if model.stats == nil { model.loadStats() } }
    }

    private func head(_ t: String) -> some View {
        Text(t.uppercased()).font(.caption.weight(.bold)).foregroundStyle(.secondary).padding(.top, 8)
    }
    private func monthName(_ ym: String) -> String {
        let p = ym.split(separator: "-").compactMap { Int($0) }
        guard p.count == 2 else { return ym }
        return vmMon3[max(0, min(11, p[1] - 1))] + " \(p[0])"
    }
    private func dayLabel(_ ymd: String, first: Bool) -> String {
        let p = ymd.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return ymd }
        return p[2] == 1 || first ? "\(p[2]) " + vmMon3[max(0, min(11, p[1] - 1))] : "\(p[2])"
    }
    private func monthLabel(_ ym: String, first: Bool) -> String {
        let p = ym.split(separator: "-").compactMap { Int($0) }
        guard p.count == 2 else { return ym }
        return vmMon3[max(0, min(11, p[1] - 1))] + (p[1] == 1 || first ? " \(p[0] % 100)" : "")
    }
}

// MARK: - Visitor passes (check in / check out)

private let vmPassBlue = Color(hex: 0x4F46E5)
private let vmOut = Color(hex: 0xC2410C)

/** Pass numbers as small blue squares. */
private struct VmPassChips: View {
    let list: [Int]
    var big = false
    var body: some View {
        HStack(spacing: 5) {
            ForEach(list, id: \.self) { n in
                Text("\(n)")
                    .font(.system(size: big ? 20 : 12, weight: .heavy))
                    .foregroundStyle(.white)
                    .frame(minWidth: big ? 46 : 26, minHeight: big ? 46 : 22)
                    .background(RoundedRectangle(cornerRadius: big ? 11 : 6).fill(vmPassBlue))
            }
        }
    }
}

/** Check in: how many people came, then click the number of each pass handed over. */
private struct VmCheckinSheet: View {
    let v: VmVisit
    var onDone: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var info: VmPassesReply?
    @State private var head = 1
    @State private var sel: [Int] = []
    @State private var busy = false
    @State private var error: String?

    private var total: Int { info?.total ?? 0 }
    private var usedBy: [Int: String] {
        var m: [Int: String] = [:]
        for u in info?.used ?? [] { m[u.no] = u.visitorName }
        return m
    }
    private var free: Int { total - usedBy.count }
    private var ok: Bool { info != nil && (total == 0 || sel.count == head) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("→ Check in \(v.visitorName)").font(.title3.bold())
            if v.blocked {
                Text("⚠ This mobile is on the visitor blocklist. Check with the host first.")
                    .font(.callout.weight(.semibold)).foregroundStyle(vmRed)
            }
            if let info {
                Text("1  How many people came in?").font(.headline)
                HStack(spacing: 12) {
                    Button { less() } label: { Text("−").font(.title2.bold()).frame(width: 30) }
                    Text("\(head)").font(.system(size: 28, weight: .heavy)).frame(minWidth: 40)
                    Button { more() } label: { Text("+").font(.title2.bold()).frame(width: 30) }
                    if info.people > 1 { Text("Booked for \(info.people)").font(.caption).foregroundStyle(.secondary) }
                }
                .controlSize(.large)
                if total > 0 {
                    Text("2  Click the pass number you give each person · \(sel.count) of \(head)")
                        .font(.headline)
                        .foregroundStyle(sel.count == head ? vmOk : Color.primary)
                    Text("\(free) of \(total) passes free · faded = with someone inside")
                        .font(.caption).foregroundStyle(.secondary)
                    LazyVGrid(columns: Array(repeating: GridItem(.fixed(48), spacing: 6), count: 8), spacing: 6) {
                        ForEach(1...max(1, total), id: \.self) { no in passButton(no) }
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
            if let error { Text(error).font(.caption).foregroundStyle(vmRed) }
            HStack {
                Spacer()
                Button("Back") { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
                Button(goLabel) { go() }
                    .keyboardShortcut(.defaultAction)
                    .tint(vmOk)
                    .buttonStyle(.borderedProminent)
                    .disabled(!ok || busy)
            }
        }
        .padding(20)
        .frame(width: 460)
        .task { await load() }
    }

    private func load() async {
        do {
            let r = try await Api.vmPasses(v.visitNo)
            info = r
            head = max(1, min(50, r.people))
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func less() {
        guard head > 1 else { return }
        head -= 1
        if sel.count > head { sel = Array(sel.prefix(head)) }
    }

    private func more() {
        if head < 50 && (total == 0 || head < free) { head += 1 } else { error = "Only \(free) passes are free." }
    }

    private func tap(_ no: Int) {
        error = nil
        if sel.contains(no) { sel.removeAll { $0 == no } }
        else if sel.count < head { sel = (sel + [no]).sorted() }
        else if head == 1 { sel = [no] }
        else { error = "\(head) passes picked. Click one to free it, or + for one more person." }
    }

    private func passButton(_ no: Int) -> some View {
        let taken = usedBy[no] != nil
        let on = sel.contains(no)
        let fg: Color = on ? .white : (taken ? Color.secondary.opacity(0.5) : .primary)
        let bg: Color = on ? vmPassBlue : Color.secondary.opacity(taken ? 0.05 : 0.12)
        return Button { tap(no) } label: {
            Text("\(no)")
                .font(.system(size: 17, weight: .heavy))
                .frame(width: 48, height: 42)
                .foregroundStyle(fg)
                .background(RoundedRectangle(cornerRadius: 10).fill(bg))
        }
        .buttonStyle(.plain)
        .disabled(taken)
        .help(taken ? "With \(usedBy[no] ?? "a visitor") inside" : "Pass \(no)")
    }

    private var goLabel: String {
        if total == 0 { return "Check in" }
        if ok { return "Check in · pass " + sel.map(String.init).joined(separator: ", ") }
        return "Pick \(head - sel.count) more"
    }

    private func go() {
        busy = true
        Task {
            do {
                try await Api.vmCheckin(v.visitNo, people: head, passes: sel)
                onDone(sel.isEmpty ? "Checked in" : "Checked in · pass " + sel.map(String.init).joined(separator: ", "))
            } catch {
                busy = false
                self.error = error.localizedDescription
            }
        }
    }
}

/** Check out: take back the numbered passes. */
private struct VmCheckoutSheet: View {
    let v: VmVisit
    var onDone: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var error: String?

    private var passText: String { v.passes.map(String.init).joined(separator: ", ") }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("← Check out \(v.visitorName)").font(.title3.bold())
            Text(subtitle).font(.callout).foregroundStyle(.secondary)
            if v.passes.isEmpty {
                Text("No visitor pass was given at check-in.").font(.callout)
            } else {
                Text(v.passes.count > 1 ? "Take back these \(v.passes.count) visitor passes" : "Take back this visitor pass").font(.headline)
                VmPassChips(list: v.passes, big: true)
            }
            if let error { Text(error).font(.caption).foregroundStyle(vmRed) }
            HStack {
                Spacer()
                Button("Back") { dismiss() }.keyboardShortcut(.cancelAction).disabled(busy)
                Button(v.passes.isEmpty ? "Check out" : "Passes collected · check out") { go() }
                    .keyboardShortcut(.defaultAction)
                    .tint(vmOut)
                    .buttonStyle(.borderedProminent)
                    .disabled(busy)
            }
        }
        .padding(20)
        .frame(width: 420)
    }

    private var subtitle: String {
        var t = v.visitNo
        if v.checkinAt != nil { t += " · in since " + vmT12(v.checkinAt) }
        if v.peopleCount > 1 { t += " · \(v.peopleCount) people" }
        return t
    }

    private func go() {
        busy = true
        Task {
            do {
                try await Api.vmAction(v.visitNo, "checkout", note: "")
                onDone(v.passes.isEmpty ? "Checked out" : "Checked out · pass \(passText) back")
            } catch {
                busy = false
                self.error = error.localizedDescription
            }
        }
    }
}
