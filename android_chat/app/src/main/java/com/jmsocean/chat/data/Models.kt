package com.jmsocean.chat.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Shapes of the /api/chat/* answers (src/modules/chat/registerChatRoutes.js). Unknown
// fields are ignored, missing ones fall back to the defaults.

@Serializable
data class LoginReply(
    val ok: Boolean = false,
    val error: String? = null,
    val username: String? = null,
    val token: String? = null,
    /** Approved through sign-up and no password yet: ask for one (chatSignup.js). */
    val set_password: Boolean = false,
    /** set-password: this phone has no request token, ask for the request's mobile number. */
    val need_mobile: Boolean = false
)

/**
 * POST /api/chat/account/delete (chatAccount.js): deleted = a chat-only account is gone;
 * requested = a JMS work login, the admins were asked to close it.
 */
@Serializable
data class DeleteAccountReply(
    val ok: Boolean = false,
    val error: String? = null,
    val deleted: Boolean = false,
    val requested: Boolean = false,
    val message: String? = null
)

/** POST /api/chat-app/signup: the token stays on this phone to follow the request. */
@Serializable
data class SignupReply(val ok: Boolean = false, val error: String? = null, val token: String? = null)

/** GET /api/chat-app/signup/status: pending / approved / rejected / unknown. */
@Serializable
data class SignupStatus(
    val ok: Boolean = false,
    val status: String = "unknown",
    val name: String? = null,
    val username: String? = null,
    val password_set: Boolean = false
)

@Serializable
data class Me(val ok: Boolean = false, val username: String = "", val isSuperadmin: Boolean = false)

@Serializable
data class ChatUser(
    val username: String,
    val display_name: String = "",
    val role: String = "",
    val line: String = "",
    val online: Boolean = false,
    val about: String = "",
    val photo_v: String? = null,
    val last_seen_at: String? = null,
    val verified: Boolean = false
)

@Serializable
data class UsersReply(val users: List<ChatUser> = emptyList())

@Serializable
data class Conversation(
    val sync_id: String,
    val type: String = "direct",
    val title: String? = null,
    val members: List<String> = emptyList(),
    val my_role: String? = null,
    val muted_until: String? = null,
    val online: Boolean = false,
    val last_message_at: String? = null,
    val last_body: String? = null,
    val last_sender: String? = null,
    val last_sender_name: String? = null,
    val unread: Int = 0,
    val pinned: Boolean = false,
    val archived: Boolean = false,
    val peer: String? = null,
    val photo_v: String? = null,
    val last_seen_at: String? = null,
    val disappear_seconds: Int = 0,
    val protected: Boolean = false,
    /** Blue tick given by a superadmin (direct chats: the other person). */
    val verified: Boolean = false
) {
    val isGroup get() = type == "group"
    val name get() = title ?: "Chat"
}

@Serializable
data class Device(
    val id: String, val name: String? = null, val platform: String? = null, val approved: Boolean = true,
    val signed_in: Boolean = false, val last_seen_at: String? = null, val current: Boolean = false
)

@Serializable
data class DevicesReply(val devices: List<Device> = emptyList())

@Serializable
data class SignOutReply(val signed_out: Int = 0)

@Serializable
data class ChatFolder(val id: String, val name: String = "", val conversations: List<String> = emptyList())

@Serializable
data class FoldersReply(val folders: List<ChatFolder> = emptyList())

@Serializable
data class ConversationsReply(val conversations: List<Conversation> = emptyList())

@Serializable
data class ConversationReply(val conversation: Conversation? = null)

@Serializable
data class Attachment(val sync_id: String, val kind: String = "", val mime: String = "", val file_name: String = "", val size: Long = 0)

@Serializable
data class ReplyQuote(val sync_id: String = "", val sender: String = "", val kind: String = "text", val text: String = "", val deleted: Boolean = false, val image: String? = null, val sender_name: String = "")

@Serializable
data class Message(
    val sync_id: String,
    val conversation_sync_id: String,
    val sender: String = "",
    /** Approved display name of the sender (login name until one is approved). */
    val sender_name: String = "",
    val body: String = "",
    val kind: String = "text",
    val server_ts: String? = null,
    val edited_at: String? = null,
    val deleted: Boolean = false,
    val purged: Boolean = false,
    val reply_to_sync_id: String? = null,
    val reply_to: ReplyQuote? = null,
    val attachment: Attachment? = null,
    val delivered_to: List<String>? = null,
    val read_by: List<String>? = null,
    val forwarded: Boolean = false,
    val urgent: Boolean = false,
    val announcement: Boolean = false,
    val scheduled: Boolean = false,
    val poll: Poll? = null,
    val bot: Boolean = false,
    /** 📻 walkie-talkie clip: plays by itself */
    val ptt: Boolean = false,
    val alert: AlertInfo? = null,
    val reactions: List<Reaction>? = null,
    val starred: Boolean = false,
    /** Shared JMS page (kind = link): title, url, excerpt, factory_name, priority. */
    val link: kotlinx.serialization.json.JsonObject? = null,
    /** Work status of a shared link: open / in_progress / done. */
    val task: TaskStatus? = null,
    // local only: sending / failed
    val pending: Boolean = false,
    val failed: Boolean = false
)

@Serializable
data class TextReply(val text: String = "")

@Serializable
data class AlertInfo(val kind: String = "", val acked_by: String? = null, val acked_at: String? = null, val escalated: Int = 0)

@Serializable
data class AckReply(val acked_by: String? = null, val acked_at: String? = null)

@Serializable
data class ApprovalItem(
    val id: Int,
    val plan_id: String? = null,
    val job_card_no: String? = null,
    val machine: String? = null,
    val order_no: String? = null,
    val item_name: String? = null,
    val product_name: String? = null,
    val approval_stage_label: String? = null,
    val can_approve: Boolean? = null
)

@Serializable
data class ApprovalsReply(val allowed: Boolean = false, val items: List<ApprovalItem> = emptyList())

@Serializable
data class TicketRef(val sync_id: String = "", val ticket_no: String = "")

@Serializable
data class TicketReply(val ticket: TicketRef? = null)

@Serializable
data class PollOption(val text: String, val votes: Int = 0, val voters: List<String> = emptyList())

@Serializable
data class Poll(val question: String = "", val multi: Boolean = false, val total: Int = 0, val mine: List<Int> = emptyList(), val options: List<PollOption> = emptyList())

@Serializable
data class Todo(
    val id: String,
    val conversation_sync_id: String,
    val title: String = "",
    val assignee: String = "",
    val created_by: String = "",
    val due_at: String? = null,
    val done_at: String? = null,
    val conv_title: String? = null
)

@Serializable
data class TodosReply(val todos: List<Todo> = emptyList())

@Serializable
data class PinsReply(val pins: List<Message> = emptyList())

@Serializable
data class ChatSettings(val quiet_from: String = "", val quiet_to: String = "")

@Serializable
data class Reaction(val emoji: String, val users: List<String> = emptyList())

@Serializable
data class TaskStatus(val status: String = "open", val by: String? = null)

@Serializable
data class Receipt(val username: String, val at: String? = null)

@Serializable
data class MessageInfo(
    val sent_at: String? = null,
    val read: List<Receipt> = emptyList(),
    val delivered: List<Receipt> = emptyList(),
    val pending: List<Receipt> = emptyList()
)

@Serializable
data class FoundMessage(val message: Message, val conversation_title: String = "")

@Serializable
data class FoundReply(val results: List<FoundMessage> = emptyList())

@Serializable
data class TaskReply(val task: TaskStatus? = null)

@Serializable
data class ReactReply(val reactions: List<Reaction> = emptyList())

@Serializable
data class ForwardReply(val messages: List<Message> = emptyList())

@Serializable
data class MessagesReply(
    val messages: List<Message> = emptyList(),
    val has_more: Boolean = false,
    val type: String = "direct",
    val title: String? = null,
    val members: List<String> = emptyList(),
    val my_role: String? = null,
    val member_roles: List<Member> = emptyList(),
    /** one-to-one chats: I blocked them / they blocked me (chatSafety.js) */
    val blocked_by_me: Boolean = false,
    val blocked_me: Boolean = false
)

@Serializable
data class ReportReply(val ok: Boolean = false, val id: Long = 0, val blocked: Boolean = false, val message: String = "")

@Serializable
data class Member(val username: String, val display_name: String = "", val role: String? = null, val online: Boolean = false, val last_seen_at: String? = null, val photo_v: String? = null)

@Serializable
data class Profile(
    val username: String = "",
    val role: String = "",
    val line: String = "",
    val about: String = "",
    val photo_v: String? = null,
    val last_seen_at: String? = null,
    val online: Boolean = false,
    val designation: String = "",
    val department: String = "",
    /** From the chat sign-up form (only for me and admins). */
    val mobile: String? = null,
    /** Name others see (approved); the login name until one is approved. */
    val display_name: String = "",
    /** Waiting for an admin (only for me and admins). */
    val pending_name: String? = null,
    val pending_at: String? = null,
    /** Why my last request was rejected. */
    val name_note: String? = null,
    /** Earlier names (admins only). */
    val name_history: List<NameChange> = emptyList(),
    /** The viewer is an admin / superadmin (sees login and earlier names). */
    val admin_view: Boolean = false,
    val can_approve_names: Boolean = false,
    val name_requests: Int = 0,
    /** Blue tick given by a superadmin. */
    val verified: Boolean = false,
    /** The viewer is a superadmin and may give / take the blue tick. */
    val can_verify: Boolean = false
) {
    val shownName: String get() = display_name.ifBlank { username }
}

@Serializable
data class SharedFile(val sync_id: String, val kind: String = "", val mime: String = "", val file_name: String = "", val size: Long = 0)

@Serializable
data class CommonGroup(val sync_id: String, val title: String? = null, val members: Int = 0)

@Serializable
data class SharedLink(val sync_id: String, val title: String? = null, val url: String = "")

/** Contact info extras: media and shared JMS pages in our direct chat, groups in common. */
@Serializable
data class SharedReply(
    val media: List<SharedFile> = emptyList(),
    val links: List<SharedLink> = emptyList(),
    val groups: List<CommonGroup> = emptyList()
)

@Serializable
data class NameChange(
    val username: String = "",
    val old_name: String? = null,
    val new_name: String = "",
    val status: String = "",
    val reviewed_by: String? = null,
    val note: String? = null,
    val at: String? = null
)

@Serializable
data class NameRequest(
    val username: String,
    val role: String = "",
    val line: String = "",
    val current_name: String = "",
    val requested_name: String = "",
    val requested_at: String? = null,
    val photo_v: String? = null,
    /** Other people already shown with this name (warn before approving a look-alike). */
    val same_name: List<String> = emptyList()
)

@Serializable
data class NameRequestsReply(val requests: List<NameRequest> = emptyList(), val recent: List<NameChange> = emptyList())

@Serializable
data class ProfileReply(val profile: Profile? = null, val message: String = "")

@Serializable
data class MessageReply(val message: Message? = null)

@Serializable
data class UnreadReply(val unread: Int = 0)

@Serializable
data class PushDevice(val app_version: String? = null, val created_at: String? = null, val last_ok_at: String? = null, val failures: Int = 0)

@Serializable
data class PushStatus(val server: Boolean = false, val devices: List<PushDevice> = emptyList())

@Serializable
data class IceServerConfig(val urls: List<String> = emptyList(), val username: String? = null, val credential: String? = null)

@Serializable
data class CallInfo(
    val id: String,
    val caller: String = "",
    val callee: String = "",
    val status: String = "",
    val peer: String = "",
    val incoming: Boolean = false,
    val created_at: String? = null,
    val answered_at: String? = null,
    val ended_at: String? = null
)

@Serializable
data class CallLogReply(val calls: List<CallInfo> = emptyList())

@Serializable
data class CallReply(val call: CallInfo, val ice: List<IceServerConfig> = emptyList(), val ring_seconds: Int = 45)

@Serializable
data class CallSignal(val seq: Long, val kind: String, val data: String)

// ---- phase E: group calls ----
@Serializable
data class RoomInfo(val id: String, val conversation_sync_id: String = "", val title: String = "", val started_at: String? = null)

@Serializable
data class RoomPerson(val username: String, val joined_at: String = "")

@Serializable
data class GroupCallReply(
    val started: Boolean = false,
    val room: RoomInfo,
    val me: RoomPerson,
    val participants: List<RoomPerson> = emptyList(),
    val ice: List<IceServerConfig> = emptyList()
)

@Serializable
data class RoomSignal(val seq: Long, val from: String, val kind: String, val data: String)

@Serializable
data class RoomPoll(val status: String = "", val participants: List<RoomPerson> = emptyList(), val signals: List<RoomSignal> = emptyList())

@Serializable
data class ActiveRoom(val id: String, val conversation_sync_id: String, val started_by: String = "", val people: Int = 0, val joined: Boolean = false)

@Serializable
data class ActiveRoomsReply(val rooms: List<ActiveRoom> = emptyList())

@Serializable
data class CallSignalsReply(val status: String = "", val signals: List<CallSignal> = emptyList())

@Serializable
data class AppVersion(val versionCode: Int = 0, val versionName: String = "", val apk: String = "", val notes: String = "")

/** One event from /api/chat/stream. */
@Serializable
data class LiveEvent(
    val type: String = "",
    val message: Message? = null,
    val conversation_sync_id: String? = null,
    val username: String? = null,
    val kind: String? = null,
    val message_sync_ids: List<String>? = null,
    val message_sync_id: String? = null,
    val reactions: List<Reaction>? = null,
    val status: String? = null,
    val by: String? = null,
    val adminCopy: Boolean = false,
    // type "call" / "call_end" (voice calls, from chatCalls.js liveCall)
    val call_id: String? = null,
    val caller: String? = null,
    val reason: String? = null
)

// ---- personal attendance (chatAttendance.js) ----
@Serializable
data class AttendanceRecord(
    val day: String = "",
    /** present | half | absent | leave (paid leave) */
    val status: String = "",
    val in_time: String? = null,
    val out_time: String? = null,
    val note: String? = null,
    val minutes: Int = 0
)

@Serializable
data class AttendanceSummary(
    val present: Int = 0, val half: Int = 0, val absent: Int = 0, val leave: Int = 0, val off: Int = 0,
    val unmarked: Int = 0, val working_days: Int = 0, val minutes: Int = 0, val percent: Double? = null
)

@Serializable
data class AttendanceYear(val present: Int = 0, val half: Int = 0, val absent: Int = 0, val leave: Int = 0)

@Serializable
data class AttendanceReply(
    val month: String = "",
    val today: String = "",
    /** 0 = Sunday … 6 = Saturday */
    val weekly_off: List<Int> = listOf(0),
    val records: List<AttendanceRecord> = emptyList(),
    val summary: AttendanceSummary = AttendanceSummary(),
    val streak: Int = 0,
    val year: AttendanceYear = AttendanceYear()
)

// ---- IT Helpdesk (/api/chat/it/*, src/modules/itHelpdesk) ----
@Serializable
data class ItMe(val username: String = "", val is_it: Boolean = false, val is_head: Boolean = false, val superadmin: Boolean = false)

@Serializable
data class ItPriority(val code: String = "", val label: String = "", val sla_hours: Int = 0)

@Serializable
data class ItTeamMember(val username: String = "", val role: String = "member", val skills: String = "", val open: Int = 0, val overdue: Int = 0)

@Serializable
data class ItMeReply(
    val me: ItMe = ItMe(),
    val team: List<ItTeamMember> = emptyList(),
    val categories: List<String> = emptyList(),
    val priorities: List<ItPriority> = emptyList()
)

@Serializable
data class ItTicket(
    val sync_id: String = "",
    val ticket_no: String = "",
    val kind: String = "ticket",
    val title: String = "",
    val description: String = "",
    val category: String = "",
    val priority: String = "medium",
    val priority_label: String = "",
    val status: String = "open",
    val status_label: String = "",
    val raised_by: String = "",
    val location: String = "",
    val contact: String = "",
    val assigned_to: String? = null,
    val assigned_by: String? = null,
    val due_at: String? = null,
    val created_at: String? = null,
    val resolved_at: String? = null,
    val resolved_by: String? = null,
    val resolution: String? = null,
    val factory_name: String = "",
    val overdue: Boolean = false,
    val sla_met: Boolean? = null,
    val rating: Int? = null,
    val reopen_count: Int = 0,
    val comments: Int = 0,
    val has_photo: Boolean = false
)

@Serializable
data class ItListReply(val rows: List<ItTicket> = emptyList(), val names: Map<String, String> = emptyMap())

@Serializable
data class ItEvent(
    val sync_id: String = "",
    val kind: String = "",
    val from_value: String? = null,
    val to_value: String? = null,
    val note: String? = null,
    val attachment: String? = null,
    val internal: Boolean = false,
    val by_user: String = "",
    val created_at: String? = null
)

@Serializable
data class ItCan(
    val take: Boolean = false, val assign: Boolean = false, val start: Boolean = false, val wait: Boolean = false,
    val resolve: Boolean = false, val close: Boolean = false, val reopen: Boolean = false, val cancel: Boolean = false,
    val priority: Boolean = false, val category: Boolean = false, val rate: Boolean = false,
    val comment: Boolean = false, val internal: Boolean = false
)

@Serializable
data class ItDetailReply(
    val ticket: ItTicket = ItTicket(),
    val events: List<ItEvent> = emptyList(),
    val names: Map<String, String> = emptyMap(),
    val can: ItCan = ItCan()
)

// ---- Visitors (/api/chat/visitors/*, src/modules/visitors) ----
@Serializable
data class VmMe(
    val username: String = "", val superadmin: Boolean = false,
    val is_admin: Boolean = false, val is_security: Boolean = false, val is_booker: Boolean = false, val is_approver: Boolean = false,
    val admin_factories: List<Int> = emptyList(), val security_factories: List<Int> = emptyList(), val book_factories: List<Int> = emptyList(),
    /** Super Admin, Admin, CFO, visitor admins, "All visitors (view only)": All visitors + Dashboard */
    val sees_all: Boolean = false, val all_factories: List<Int> = emptyList()
)

@Serializable
data class VmPassUsed(val no: Int = 0, val visit_no: String = "", val visitor_name: String = "")

/** For the check-in dialog: the gate's numbered passes and which are with visitors inside. */
@Serializable
data class VmPassesReply(val total: Int = 0, val used: List<VmPassUsed> = emptyList(), val people: Int = 1, val visit_no: String = "")

@Serializable
data class VmStatToday(
    val day: String = "", val visits: Int = 0, val came: Int = 0, val people: Int = 0, val inside: Int = 0,
    val waiting: Int = 0, val expected: Int = 0, val left: Int = 0, val rejected: Int = 0
)

@Serializable
data class VmStatDay(val day: String = "", val visits: Int = 0, val came: Int = 0, val people: Int = 0)

@Serializable
data class VmStatMonth(val month: String = "", val visits: Int = 0, val came: Int = 0, val people: Int = 0)

@Serializable
data class VmStatsReply(
    val today: VmStatToday = VmStatToday(),
    val month: VmStatMonth = VmStatMonth(),
    val days: List<VmStatDay> = emptyList(),
    val months: List<VmStatMonth> = emptyList()
)

@Serializable
data class VmFactory(val id: Int = 0, val name: String = "")

@Serializable
data class VmMeReply(
    val me: VmMe = VmMe(),
    val factories: List<VmFactory> = emptyList(),
    val default_factory: Int? = null,
    /** factory id (as text) -> departments that have approvers */
    val departments: Map<String, List<String>> = emptyMap(),
    val purposes: List<String> = emptyList(),
    val today: String = ""
)

@Serializable
data class VmCan(
    val approve: Boolean = false, val reject: Boolean = false, val note_required: Boolean = false, val cancel: Boolean = false,
    val checkin: Boolean = false, val checkout: Boolean = false, val share: Boolean = false
)

@Serializable
data class VmVisit(
    val id: Int = 0,
    val visit_no: String = "",
    val factory_id: Int = 0,
    val kind: String = "walkin",
    val source: String = "",
    val status: String = "",
    val status_label: String = "",
    val visitor_name: String = "",
    val mobile: String = "",
    val company: String = "",
    val coming_from: String = "",
    val purpose: String = "",
    val host_username: String? = null,
    val host_name: String = "",
    val department: String = "",
    val people_count: Int = 1,
    val vehicle_no: String = "",
    val items: String = "",
    val id_type: String? = null,
    val id_last4: String? = null,
    val has_photo: Boolean = false,
    val details_done: Boolean = false,
    val at_gate: Boolean = false,
    val visit_date: String = "",
    val time_from: String? = null,
    val time_to: String? = null,
    val note: String? = null,
    val created_by: String = "",
    val decided_by: String? = null,
    val decided_at: String? = null,
    val decided_note: String? = null,
    val checkin_at: String? = null,
    val checkin_by: String? = null,
    val checkout_at: String? = null,
    val checkout_by: String? = null,
    val escalated_at: String? = null,
    val blocked: Boolean = false,
    /** why this mobile is on the visitor blocklist (only when blocked) */
    val block_reason: String? = null,
    val created_at: String? = null,
    val factory_name: String = "",
    val gate_name: String = "",
    val overstay: Boolean = false,
    val can: VmCan = VmCan(),
    /** /visit.html?p=… when this person may share the visitor's link */
    val pass_path: String? = null,
    val repeat_visit: Boolean = false, val duplicate_inside: Boolean = false,
    /** numbered physical visitor passes given at check-in (one per person) */
    val passes: List<Int> = emptyList()
)

@Serializable
data class VmCounts(val total: Int = 0, val inside: Int = 0, val waiting: Int = 0, val overdue_count: Int = 0)

@Serializable
data class VmListReply(val counts: VmCounts? = null, val rows: List<VmVisit> = emptyList(), val names: Map<String, String> = emptyMap())

@Serializable
data class VmEvent(
    val kind: String = "", val from_value: String? = null, val to_value: String? = null,
    val note: String? = null, val by_user: String = "", val created_at: String? = null
)

@Serializable
data class VmDetailReply(
    val visit: VmVisit = VmVisit(),
    val events: List<VmEvent> = emptyList(),
    val past_visits: Int = 0,
    val names: Map<String, String> = emptyMap()
)

@Serializable
data class VmPhotoReply(val photo: String? = null)

@Serializable
data class VmUser(val username: String = "", val role_code: String? = null)

@Serializable
data class VmUsersReply(val users: List<VmUser> = emptyList(), val names: Map<String, String> = emptyMap())

@Serializable
data class VmBooked(val id: Int = 0, val visit_no: String = "", val status: String = "", val pass_path: String? = null)

@Serializable
data class VmBookReply(val visit: VmBooked = VmBooked())

// ---- My HR (/api/chat/hr/*, src/modules/hrms/registerHrmsRoutes.js) ----

@Serializable
data class HrMe(
    val username: String = "",
    val user_id: Int = 0,
    val is_hr: Boolean = false,
    val team_count: Int = 0,
    val has_profile: Boolean = false,
    val name: String? = null,
    val code: String? = null,
    val department: String? = null,
    val designation: String? = null,
    val manager_name: String? = null,
    val factory_name: String? = null,
    val phone: String? = null,
    val email: String? = null,
    val service: String? = null
)

/** PAN, bank account and Aadhaar come masked from the server. */
@Serializable
data class HrDetails(
    val date_of_joining: String? = null,
    val employment_type: String? = null,
    val worker_skill: String? = null,
    val shift_name: String? = null,
    val uan: String? = null,
    val esic_ip_no: String? = null,
    val pan: String? = null,
    val aadhaar_last4: String? = null,
    val bank_name: String? = null,
    val bank_account: String? = null,
    val bank_ifsc: String? = null
)

@Serializable
data class HrCheckItem(
    val assignment_item_id: Int = 0,
    val template_name: String? = null,
    val category: String? = null,
    val key_area: String? = null,
    val responsibility: String? = null,
    val measurement: String? = null,
    val target_value: String? = null,
    val marks: Double = 0.0,
    val status: String? = null,
    val remarks: String = "",
    val score: Double = 0.0
)

@Serializable
data class HrChecklist(
    val date: String = "",
    val items: List<HrCheckItem> = emptyList(),
    val score: Double = 0.0,
    val possible: Double = 0.0,
    val marked: Int = 0,
    val total: Int = 0,
    val percent: Double? = null
)

@Serializable
data class HrGoal(
    val id: Int = 0,
    val period_key: String = "",
    val period_label: String? = null,
    val title: String = "",
    val description: String? = null,
    val measure: String? = null,
    val unit: String? = null,
    val direction: String = "higher",
    val target_value: Double? = null,
    val weightage: Double = 0.0,
    val actual_value: Double? = null,
    val self_comment: String? = null,
    val manager_score: Double? = null,
    val manager_comment: String? = null,
    val achievement: Double? = null
)

@Serializable
data class HrGoalsInfo(val count: Int = 0, val entered: Int = 0, val total_weight: Double = 0.0, val percent: Double? = null)

@Serializable
data class HrScore(
    val goals: HrGoalsInfo = HrGoalsInfo(),
    val goals_pct: Double? = null,
    val daily_pct: Double? = null,
    val days_updated: Int = 0,
    @SerialName("final") val total: Double? = null,
    val grade: String = "-",
    val grade_label: String = "",
    val frozen: Boolean = false
)

@Serializable
data class HrPeriod(val key: String = "", val type: String = "month", val label: String = "")

@Serializable
data class HrAppraisal(
    val status: String = "open",
    val status_label: String = "",
    val self_rating: Int? = null,
    val self_comment: String? = null,
    val manager_user: String? = null,
    val manager_rating: Int? = null,
    val manager_comment: String? = null,
    val strengths: String? = null,
    val improvements: String? = null,
    val hr_comment: String? = null
)

@Serializable
data class HrSummary(
    val period: HrPeriod = HrPeriod(),
    val goals: List<HrGoal> = emptyList(),
    val score: HrScore = HrScore(),
    val appraisal: HrAppraisal = HrAppraisal()
)

@Serializable
data class HrHistoryRow(
    val period: String = "",
    val label: String = "",
    val daily_pct: Double? = null,
    val goals_pct: Double? = null,
    @SerialName("final") val total: Double? = null,
    val grade: String = "-",
    val appraisal: String = "open"
)

@Serializable
data class HrMeReply(
    val me: HrMe = HrMe(),
    val details: HrDetails? = null,
    val today: HrChecklist? = null,
    val month: HrSummary? = null,
    val goals: List<HrGoal> = emptyList(),
    val history: List<HrHistoryRow> = emptyList()
)

@Serializable
data class HrBrief(val user_id: Int = 0, val name: String = "", val code: String? = null, val department: String? = null, val designation: String? = null)

@Serializable
data class HrCan(
    val edit_sheet: Boolean = false,
    val enter_actual: Boolean = false,
    val review: Boolean = false,
    val self: Boolean = false,
    val manager: Boolean = false
)

/** Answer of /goals and /appraisal: the same summary plus what this user may do. */
@Serializable
data class HrPeriodReply(
    val employee: HrBrief? = null,
    val period: HrPeriod = HrPeriod(),
    val goals: List<HrGoal> = emptyList(),
    val score: HrScore = HrScore(),
    val appraisal: HrAppraisal = HrAppraisal(),
    val can: HrCan = HrCan()
)

@Serializable
data class HrChecklistReply(val checklist: HrChecklist = HrChecklist())

@Serializable
data class HrTeamRow(
    val user_id: Int = 0,
    val employee_code: String = "",
    val full_name: String = "",
    val department: String? = null,
    val designation: String? = null,
    val daily_pct: Double? = null,
    val goals_pct: Double? = null,
    @SerialName("final") val total: Double? = null,
    val grade: String = "-",
    val goal_count: Int = 0,
    val goals_entered: Int = 0,
    val appraisal: String = "open",
    val appraisal_label: String = "",
    val today_updated: Boolean = false
)

@Serializable
data class HrTeamSummary(val employees: Int = 0, val average: Double? = null, val no_goals: Int = 0, val updated_today: Int = 0)

@Serializable
data class HrTeamReply(val period: HrPeriod = HrPeriod(), val rows: List<HrTeamRow> = emptyList(), val summary: HrTeamSummary = HrTeamSummary())

// ---- My HR extras: org chart, feedback, documents, potential (src/modules/hrms/hrmsExtras.js) ----

@Serializable
data class HrOrgRow(
    val user_id: Int = 0,
    val name: String = "",
    val designation: String? = null,
    val department: String? = null,
    val manager_user_id: Int? = null,
    val username: String = "",
    val factory_name: String? = null,
    val reports: Int = 0
)

@Serializable
data class HrOrgReply(val rows: List<HrOrgRow> = emptyList())

@Serializable
data class HrFeedback(
    val id: Int = 0,
    val from_user: String = "",
    val from_name: String? = null,
    val kind: String = "praise",
    val kind_label: String = "",
    val body: String = "",
    val is_private: Boolean = false,
    val created_at: String? = null
)

@Serializable
data class HrFeedbackCan(val give: Boolean = false, val coach: Boolean = false)

/** A colleague's praise comes back as just { sent: true } (they may not read the list). */
@Serializable
data class HrFeedbackReply(val rows: List<HrFeedback>? = null, val can: HrFeedbackCan = HrFeedbackCan(), val sent: Boolean = false)

@Serializable
data class HrDoc(
    val id: Int = 0,
    val doc_type: String = "",
    val doc_label: String = "",
    val title: String? = null,
    val file_name: String = "",
    val mime: String = "",
    val size_bytes: Long = 0,
    val uploaded_by: String? = null,
    val verified_by: String? = null,
    val verified_at: String? = null,
    val created_at: String? = null
)

@Serializable
data class HrDocType(val code: String = "", val label: String = "")

@Serializable
data class HrDocCan(val upload: Boolean = false, val verify: Boolean = false)

@Serializable
data class HrDocsReply(val rows: List<HrDoc> = emptyList(), val types: List<HrDocType> = emptyList(), val can: HrDocCan = HrDocCan())

@Serializable
data class HrPotential(val user_id: Int = 0, val potential: Int = 0, val note: String? = null)

@Serializable
data class HrPotentialReply(val rows: List<HrPotential> = emptyList())

/* ---------- HRMS phase 2: attendance and leave ---------- */

@Serializable
data class HrAttDay(
    val day: String = "",
    val status: String = "",
    val label: String = "",
    val code: String = "",
    val present: Double = 0.0,
    val absent: Double = 0.0,
    val leave: Double = 0.0,
    val leave_code: String? = null,
    @SerialName("in") val inTime: String? = null,
    @SerialName("out") val outTime: String? = null,
    val worked_minutes: Int = 0,
    val late_minutes: Int = 0,
    val early_minutes: Int = 0,
    val ot_minutes: Int = 0,
    val shift: String? = null,
    val holiday: String? = null,
    val override: HrAttOverride? = null
)

@Serializable
data class HrAttOverride(val status: String? = null, val in_time: String? = null, val out_time: String? = null, val reason: String? = null, val source: String? = null)

@Serializable
data class HrAttSummary(
    val present: Double = 0.0,
    val absent: Double = 0.0,
    val half_days: Int = 0,
    val paid_leave: Double = 0.0,
    val unpaid_leave: Double = 0.0,
    val weekly_off: Int = 0,
    val holidays: Int = 0,
    val missed_punch: Int = 0,
    val late_marks: Int = 0,
    val late_cut: Double = 0.0,
    val ot_minutes: Int = 0,
    val worked_minutes: Int = 0,
    val comp_off_earned: Double = 0.0,
    val calendar_days: Int = 0,
    val payable_days: Double = 0.0,
    val attendance_pct: Double? = null
)

@Serializable
data class HrAttEmployee(val user_id: Int = 0, val employee_code: String = "", val full_name: String = "", val department: String? = null, val designation: String? = null)

@Serializable
data class HrAttCan(val lead: Boolean = false, val hr: Boolean = false, val self: Boolean = false)

@Serializable
data class HrRegularization(
    val id: Int = 0,
    val day: String = "",
    val kind: String = "",
    val in_time: String? = null,
    val out_time: String? = null,
    val od_half: Boolean = false,
    val reason: String = "",
    val status: String = "",
    val decided_by: String? = null,
    val decision_note: String? = null,
    val full_name: String? = null,
    val employee_code: String? = null,
    val department: String? = null,
    val created_at: String? = null
)

@Serializable
data class HrAttMonth(
    val month: String = "",
    val today: String = "",
    val employee: HrAttEmployee = HrAttEmployee(),
    val can: HrAttCan = HrAttCan(),
    val shift: String = "AUTO",
    val weekly_off: List<Int> = emptyList(),
    val days: List<HrAttDay> = emptyList(),
    val summary: HrAttSummary = HrAttSummary(),
    val regularizations: List<HrRegularization> = emptyList()
)

@Serializable
data class HrLeaveBalance(
    val code: String = "",
    val name: String = "",
    val paid: Boolean = true,
    val balance_check: Boolean = true,
    val allow_half: Boolean = true,
    val credited: Double = 0.0,
    val adjusted: Double = 0.0,
    val taken: Double = 0.0,
    val balance: Double = 0.0,
    val pending: Double = 0.0,
    val available: Double? = null
)

@Serializable
data class HrLeaveBalancesReply(val year: Int = 0, val balances: List<HrLeaveBalance> = emptyList())

@Serializable
data class HrLeaveRequest(
    val id: Int = 0,
    val leave_code: String = "",
    val leave_name: String? = null,
    val from_day: String = "",
    val to_day: String = "",
    val half: String = "none",
    val days: Double = 0.0,
    val reason: String = "",
    val status: String = "",
    val decided_by: String? = null,
    val decision_note: String? = null,
    val full_name: String? = null,
    val employee_code: String? = null,
    val department: String? = null,
    val created_at: String? = null
)

@Serializable
data class HrLeaveRequestsReply(val rows: List<HrLeaveRequest> = emptyList())

@Serializable
data class HrRegularizationsReply(val rows: List<HrRegularization> = emptyList())

@Serializable
data class HrApprovalsCount(val leave: Int = 0, val corrections: Int = 0)

@Serializable
data class HrHoliday(val id: Int = 0, val day: String = "", val name: String = "", val kind: String = "")

@Serializable
data class HrHolidaysReply(val year: Int = 0, val rows: List<HrHoliday> = emptyList())

@Serializable
data class HrOkReply(val ok: Boolean = false, val id: Int = 0, val days: Double = 0.0)

/* ---------- HRMS phase 3: payslips ---------- */

@Serializable
data class HrPayslipRow(val month: String = "", val label: String = "", val status: String = "", val paid_on: String? = null,
    val gross: Double = 0.0, val deductions: Double = 0.0, val net: Double = 0.0, val paid_days: Double = 0.0)

@Serializable
data class HrPayslipsReply(val rows: List<HrPayslipRow> = emptyList())

@Serializable
data class HrPayLine(val key: String = "", val label: String = "", val amount: Double = 0.0, val fixed: Double? = null)

@Serializable
data class HrPayslipEmployee(val employee_code: String? = null, val full_name: String? = null, val designation: String? = null, val department: String? = null,
    val uan: String? = null, val esic_ip_no: String? = null, val bank: String? = null, val account: String? = null, val pan: String? = null)

@Serializable
data class HrPayYtd(val gross: Double = 0.0, val tds: Double = 0.0, val pf: Double = 0.0, val net: Double = 0.0)

@Serializable
data class HrPayslip(
    val month: String = "", val label: String = "", val status: String = "", val paid_on: String? = null, val fy: String = "",
    val employee: HrPayslipEmployee = HrPayslipEmployee(), val calendar_days: Int = 0, val pay_type: String = "monthly", val paid_units: Double = 0.0,
    val paid_days: Double = 0.0, val lop_days: Double = 0.0, val ot_hours: Double = 0.0,
    val earnings: List<HrPayLine> = emptyList(), val deductions: List<HrPayLine> = emptyList(), val employer: List<HrPayLine> = emptyList(),
    val gross: Double = 0.0, val total_deductions: Double = 0.0, val net: Double = 0.0, val net_words: String = "", val ytd: HrPayYtd = HrPayYtd(),
    val reimbursements: List<HrPayLine> = emptyList()
)

@Serializable
data class HrSalaryComponent(val label: String = "", val amount: Double = 0.0)

@Serializable
data class HrMySalaryStructure(val effective_from: String = "", val pay_type: String = "monthly", val daily_rate: Double = 0.0, val fixed_gross: Double = 0.0,
    val tax_regime: String = "new", val components: List<HrSalaryComponent> = emptyList())

@Serializable
data class HrMySalaryEstimate(val gross: Double = 0.0, val net: Double = 0.0, val ctc_year: Double = 0.0, val deductions: List<HrPayLine> = emptyList())

@Serializable
data class HrMySalaryReply(val structure: HrMySalaryStructure? = null, val estimate: HrMySalaryEstimate? = null)

/* ---------- HRMS phase 5: phone punch ---------- */

@Serializable
data class HrPunchRow(val id: Int = 0, val time: String = "", val source: String = "", val meta_id: Int? = null,
    val location: String? = null, val inside: Boolean? = null, val review: String? = null)

@Serializable
data class HrPunchSettings(val selfie_required: Boolean = true, val max_accuracy_m: Double = 100.0, val outside_rule: String = "refuse")

@Serializable
data class HrWorkLocation(val id: Int = 0, val name: String = "", val lat: Double = 0.0, val lng: Double = 0.0, val radius_m: Int = 150)

@Serializable
data class HrPunched(val time: String = "", val location: String? = null, val inside: Boolean = true, val note: String? = null)

@Serializable
data class HrPunchStatus(val allowed: Boolean = false, val reason: String? = null, val today: List<HrPunchRow> = emptyList(), val next: String = "in",
    val settings: HrPunchSettings = HrPunchSettings(), val locations: List<HrWorkLocation> = emptyList(), val punched: HrPunched? = null)

/* ---------- HRMS phase 7: expense claims and company assets ---------- */
@Serializable
data class HrExpPolicy(val category: String = "", val label: String = "", val limit: Double = 0.0, val bill_above: Double? = null, val km: Boolean = false)

@Serializable
data class HrKmRate(val two_wheeler: Double = 0.0, val four_wheeler: Double = 0.0)

@Serializable
data class HrExpEmp(val name: String = "", val employee_code: String? = null, val department: String? = null)

@Serializable
data class HrExpClaim(
    val id: Int = 0, val claim_no: String = "", val title: String? = null, val status: String = "", val status_label: String = "",
    val total: Double = 0.0, val approved_total: Double? = null, val warnings: List<String> = emptyList(), val submitted_at: String? = null,
    val pay_via: String? = null, val pay_month: String? = null, val paid_on: String? = null, val paid_ref: String? = null,
    val rejected_by: String? = null, val reject_reason: String? = null, val lines_count: Int? = null, val employee: HrExpEmp? = null
)

@Serializable
data class HrExpTotals(val pending: Double = 0.0, val to_be_paid: Double = 0.0, val paid: Double = 0.0)

@Serializable
data class HrExpMy(
    val claims: List<HrExpClaim> = emptyList(), val to_approve: Int = 0, val is_hr: Boolean = false, val totals: HrExpTotals = HrExpTotals(),
    val categories: List<HrExpPolicy> = emptyList(), val km_rate: HrKmRate = HrKmRate(), val max_age_days: Int = 60, val max_claim: Double = 0.0
)

@Serializable
data class HrExpLine(
    val id: Int = 0, val line_no: Int = 0, val date: String = "", val category: String = "", val category_label: String = "", val description: String? = null,
    val from_place: String? = null, val to_place: String? = null, val km: Double? = null, val vehicle: String? = null,
    val amount: Double = 0.0, val approved: Double? = null, val file_id: Int? = null, val file_type: String? = null
)

@Serializable
data class HrExpHistory(val actor: String? = null, val action: String = "", val note: String? = null, val at: String? = null)

@Serializable
data class HrExpEmployee(val user_id: Int = 0, val name: String = "", val employee_code: String? = null, val department: String? = null,
    val designation: String? = null, val grade_band: String? = null)

@Serializable
data class HrExpDetail(
    val claim: HrExpClaim = HrExpClaim(), val lines: List<HrExpLine> = emptyList(), val history: List<HrExpHistory> = emptyList(),
    val employee: HrExpEmployee = HrExpEmployee(), val can_act: String? = null, val mine: Boolean = false, val policy: List<HrExpPolicy> = emptyList()
)

@Serializable
data class HrExpSaveReply(val ok: Boolean = false, val id: Int = 0, val total: Double = 0.0, val errors: List<String> = emptyList(), val warnings: List<String> = emptyList())

@Serializable
data class HrExpApprovals(val claims: List<HrExpClaim> = emptyList(), val is_hr: Boolean = false)

@Serializable
data class HrExpStatus(val ok: Boolean = false, val status: String? = null)

@Serializable
data class HrReceiptReply(val ok: Boolean = false, val file_id: Int = 0, val type: String = "")

@Serializable
data class HrAssetIssue(
    val id: Int = 0, val asset_code: String = "", val name: String = "", val category_label: String = "", val serial_no: String? = null, val qty: Int = 1,
    val returnable: Boolean = true, val issued_on: String? = null, val due_back: String? = null, val ack_at: String? = null, val returned_on: String? = null,
    val return_condition: String? = null, val recovery: Double? = null, val note: String? = null
)

@Serializable
data class HrAssetsMy(val issues: List<HrAssetIssue> = emptyList())

/** One expense line being written in the app (not yet saved). */
data class ExpDraftLine(
    val date: String, val category: String, val description: String = "", val amount: String = "", val km: String = "", val vehicle: String = "two_wheeler",
    val from: String = "", val to: String = "", val fileId: Int? = null, val fileType: String? = null
)
