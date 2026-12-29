# Changelog

All notable changes to JMS Enterprise are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries are grouped by change type. Under `[Unreleased]`, add your change in the right group as
part of your PR. On release, the `[Unreleased]` items move under the new version heading.

> Note: historical machine-readable release data also lives in `RELEASE_MANIFEST.json` and the
> per-release changelog used by the deploy tooling. This file is the human-readable summary.

## [1.276.0] - 2026-12-16

### Added
- **NPD column rights** (`rightsRegistry.js` `NPD_DEPTS`, group "NPD · columns a person can edit"): one special right per NPD department (`npd.cols_toolroom`, `npd.cols_moulding`, `npd.cols_planning`, `npd.cols_ppc_team`, `npd.cols_qc`, `npd.cols_packing`, `npd.cols_purchase`, `npd.cols_production`, `npd.cols_wh`, `npd.cols_ho`). `registerNpdRoutes.js` `roleDepts()` now reads these rights instead of the hard-coded `DEPT_ROLES` lists, and each right's description lists the columns it opens. Defaults are the old department roles, so nobody's access changes on upgrade.
- **More NPD rights**: `npd.add_items` (was the Sales Co-ordinator role pattern), `npd.files` (was QC roles), `npd.ho_work` (was the Sales Co-ordinator H.O pattern: factory, trial colours, see every product).
- **`planning.restore_completed`**: the Restore button on Completed Plans was a browser-only role check (Planner, PPC managers, superadmin); it is now a right, also checked on `POST /api/planning/restore-plan`. Admin gets it too.

## [1.275.0] - 2026-12-15

### Added
- **Access Center in User Management** (`users.html`, rewritten): tabs Users (search, role and status filters), Roles (editable role templates) and Who can do what (users x special rights matrix with the source of each answer, CSV/Excel export). The user editor has Login & role, Factories, Apps & pages, Actions and Special rights sections, Copy access from a user and Reset to role.
- **Special rights registry** (`src/modules/access/rightsRegistry.js`): 31 rights in 8 groups (DPR, Planning, Masters mould verification, Quality, Shifting, Maintenance, NPD, HR) replacing every hard-coded role list in the server. Each right keeps the old role list as its default, so nobody loses or gains access on upgrade.
- **Access engine** (`src/modules/access/accessEngine.js`): answer order is Superadmin (always yes) -> the person's own Allow/Deny (`users.permissions.__rights`) -> role template (`roles.permissions.__rights`) -> Admin (yes) -> the old default role list. Users and roles are cached in memory, refreshed every 60 s and on every save.
- **Per-page ticks** (`permissions.__pages`): every `PUBLIC/*.html` page is found on disk and can be allowed or blocked per person or per role; an allowed page also opens for the Supervisor / QC Supervisor / Shifting Supervisor app roles and shows in the side menu.
- APIs: `GET /api/access/me` (any login), `GET /api/access/catalog` and `/api/access/report` (user managers), `POST /api/access/roles/save|delete` (Admin, main server only). `roles` gets `permissions`, `description`, `is_active`, `updated_at`; roles `hr_manager`, `employee`, `jms_supervisor` are added if missing.
- Browser: `JPSMS.auth.hasRight(key, fallback)`, `JPSMS.auth.loadAccess()`; DPR, Quality, FPA, Maintenance, Planning, Masters, Supervisor app, Excel View and HR Interview pages use it.

### Changed
- Server checks moved to rights: DPR delete / row delete / back-date, plan delete, create priority, Extra Qty, order hold, Order Tracker WIP, PPC and Moulding approval, the six mould verification steps, QC hold release and verify, FPA approve, QC entry and FPA photo delete, QC memo actions, shifting close, maintenance manage / alerts, One Page Report edit, Job Active review, NPD sheet edit, all HRMS modules, KRA Performance, Interview Panel and interview file downloads.
- A user manager who is not an Admin cannot give a special right they do not have themselves.

### Known limits
- QC / FPA notifications are still sent to roles, not to people with the right.
- With several PM2 workers, a change can take up to 60 s to reach the other workers.

## [1.274.1] - 2026-12-15

### Security
- User Management (`/api/users/save|delete|password`, and the unused `/api/admin/users/*` copies): only an Admin or Superadmin can create, change, reset or delete an Admin, or give the Admin role; only a Superadmin can do it for a Superadmin. A user manager who is not an Admin cannot change their own role or rights. Rules live in `src/app/userAccessGuards.js`.
- `POST /api/roles/create` needs Admin (was: anyone with User Management access).
- KRA Performance employee form (`/api/hr-performance/employees`): needs a verified login (it trusted the `X-User-Name` header), never sets or changes `users.role_code` (HR could make anyone Admin or Superadmin), and cannot change or delete an Admin / Superadmin login unless the actor is one.

### Fixed
- Saving an employee in KRA Performance no longer resets their role to Employee / HR Manager / Admin and no longer wipes their other factory access.

## [1.270.2] - 2026-12-15

### Security
- Admin and superadmin web sessions last 12 hours (sliding) instead of 7 days; `AUTH_ADMIN_SESSION_TTL_HOURS` overrides it (168 = old behaviour). Other roles and chat-app sessions are unchanged.
- `docker-compose.vps-v1-isolated.yml` passes `AUTH_REQUIRE_SESSION`, `AUTH_SESSION_TTL_HOURS`, `AUTH_ADMIN_SESSION_TTL_HOURS` and `ASSEMBLY_DEVICE_KEY` from the server `.env` (all default empty = unchanged).

## [1.270.1] - 2026-12-15

### Security
- MAIN's sync API (`/api/sync/push`, `/api/sync/push-deletions`) ignores `users`, `roles` and `vendor_users` rows and deletions, like `user_factories`. These tables are authored on MAIN only; LOCALs never send them.
- Sync, device and machine-ingest keys are compared in constant time (`src/utils/safeKeyEqual.js`).
- `/api/debug/*`, `/api/dpr/debug` and `/api/planning/debug-jc-link` need an Admin session (`routeGuards.js`). No page calls them.

## [1.268.2] - 2026-12-14

### Fixed
- Scanner alerts flapped every minute ("Factory server not reporting" / "reporting again"): MAIN runs 4 PM2 workers and each kept the factory's last push in memory. Pushes are now stored in `assembly_device_snapshots` and every worker reads it; back-online messages are sent only by the worker that clears the alert.

## [1.267.2] - 2026-12-13

### Changed
- Scanner offline / back-online and factory-server alerts go out only 09:00-17:00 IST (`ASSEMBLY_ALERT_HOURS`, default `9-17`). Outages that began before opening are not announced at 09:00.

## [1.262.1] - 2026-12-13

### Fixed
- Scanner offline alerts no longer fire when only the factory server link drops (deploys, auto-updates): per-scanner alerts use the scanner's own silence as last reported by its factory server.
- A factory server silent for 15 min sends one "Factory server not reporting" message (and a "reporting again" one), not one per scanner.

## [1.260.1] - 2026-12-11

### Fixed
- Scanner Devices page called `/api/api/...` (the API helper already adds `/api`), so it showed "API route not found".

## [1.260.0] - 2026-12-11

### Added
- Packing > Scanner Devices (`scanner_devices.html`): live list of ESP32 table scanners (device ID/MAC, table, assembly station, factory, signal, firmware, last scan, saved scans, restarts) with an offline banner and alert sound; Assign sets a scanner's table (MAIN only, like packing masters).
- `src/modules/packing/assemblyDevices.js`: presence by MAC, `POST /api/assembly/device-config` (device key) so boards learn their table from JMS, `POST /api/assembly/devices/assign`, `assembly_devices` + `assembly_device_alerts` tables.
- LOCAL servers push scanner status to MAIN every 30 s (`POST /api/sync/assembly-devices`, SYNC_API_KEY); MAIN returns the table assignments. A factory that stops pushing shows its scanners offline.
- Offline alert: a scanner silent for 5 min sends a JMS bell + JMS Chat message (sender "JMS Scanners") to that factory's packing users and admins, or to `ASSEMBLY_DEVICE_ALERT_USERS`; a "back online" message follows.

## [1.243.0] - 2026-12-07

### Added
- Packing: ESP32 table scanners send a heartbeat (`POST /api/assembly/device-heartbeat`, device key like device-scan); `GET /api/assembly/devices` lists them and the Scanning Dashboard shows a Scanners row (green online / red offline after 90 s).

## [Unreleased]

### 1.269.2 - CI: block the staging-only Order vs Sales demo on main
- New `scripts/check-no-staging-demo.sh`: fails when `BACKEND/src/modules/orderSalesDemo/`, `registerOrderSalesDemoRoutes` in `registerRoutes.js` or the `/order-sales-chart` menu item in `app.js` is in the tree, and prints the fix (`git show 437f8fdc --format= | git apply --index`).
- `pr-backend-ci.yml` runs it on PRs to `main` only (develop/staging keeps the demo); `publish-v1-app.yml` runs it in production-validate-backend, so a push to main that still has the demo never builds or deploys.

### 1.269.1 - Visitor pass check-in: two fixes
- `chat-visitors.js`: the free-pass limit only stops the + button; − always works (a booking for 5 with 2 passes free could not be brought down to 2).
- `visitor_gate.html`: the check-in dialog loads `/visits/:id/passes` for the visit's own factory instead of the board's passes (a scanned visit can be from another factory). "· give pass" on the button only for visits of the board's factory.

### 1.269.0 - Visitors: numbered visitor passes at the gate, new gate screen (app 3.21.0, Mac app 1.4.0)
- `vm_settings.pass_count` (default 20, 0 = off) and `vm_visits.pass_nos` (e.g. `3,7`; both sync like the other visitor columns). A pass is in use while its visit is `inside`.
- Check-in takes `people` (actual headcount, saved to `people_count`) and `passes`; `passProblem()` needs one pass per person, within 1..pass_count, not held by a visitor inside (advisory lock per factory). Events say "Pass 3, 7" / "Pass 3, 7 returned".
- New `GET /visits/:ref/passes` (security only) for the check-in pickers; `/gate/board` returns `passes: { total, used }`; visits carry `passes`.
- `visitor_gate.html` restyled (gradient header, icon tiles, "passes free" tile with who-has-which board, bigger cards), step check-in dialog (people stepper + pass grid) and check-out dialog (passes to take back). Badge prints the pass number.
- JMS Chat web (`chat-visitors.js`), Android (`CheckinDialog`/`CheckoutDialog`, 3.21.0) and Mac (`VmCheckinSheet`/`VmCheckoutSheet`, 1.4.0): same pickers and plainer action buttons.
- Settings: "Numbered visitor passes at the gate"; Visitors register Excel gets a Visitor pass column.

### 1.268.1 - Visitors dashboard: two count fixes
- `buildStats`: `today.left` counts every visit with `checkout_at` on today's IST day (overnight visitors were missed because it only looked at today's check-ins).
- `/visits?view=all`: for a viewer without all-factory access, the factory filter is now in the SQL before `LIMIT 1000` (it was applied after, so newer visits at other factories could fill the 1,000 and leave the list empty).

### 1.268.0 - Visitors: dashboard, All visitors, day / month graphs (app 3.20.0, Mac app 1.3.0)
- Who sees all: JMS superadmin/admin, any role code containing `cfo`, visitor admins, and the new `vm_people` kind `viewer` ("All visitors (view only)" in Settings). `makeActor` adds `seesAll(f)`, `anySeesAll`, `allFactoriesView`; `canSee` allows them (view only, no approve).
- API: `/visits?view=all` (default last 30 days) and new `/stats` (today, this month, 30 days, 12 months; "came" by IST check-in day) via pure `buildStats`; `/me` returns `sees_all` + `all_factories`; reports open to see-all people.
- Main `visitors.html`: Dashboard + All visitors tabs, Approvals only for approvers/admins or when something waits, day-wise and month-wise graphs in Reports (shared SVG `assets/visitor-charts.js`), Last 12 months range.
- JMS Chat web (`chat-visitors.js`), Android (`VisitorsScreen.kt`, 3.20.0) and Mac (`VisitorsView.swift`, 1.3.0): same tabs, dashboard tiles + bar graphs (tap a bar → All visitors for that day/month), All visitors range chips + search.

### 1.266.0 - Visitor photos upload again; approve in JMS Chat (app 3.19.0, Mac app 1.2.0)
- Cause of the photo failure: `visit.html` and `visitor_gate.html` loaded the picked file through `URL.createObjectURL()` into an `<img>`; the site CSP `img-src` has no `blob:`, so it was always blocked. New `PUBLIC/assets/visitor-photo.js` (`window.shrinkPhoto`) reads the file with `createImageBitmap()` (or a `data:` URL), keeps EXIF orientation, shrinks it under the 250 KB limit and explains HEIC files. CSP unchanged.
- `visit.html`: "Choose from gallery" beside Take photo, "Preparing photo…" while it works, errors shown on the form.
- Approve in chat: under each `Visitor Desk · VIS-…` message the web chat (`chat-visitors.js`), Android (`VisitChatCard`, app 3.19.0) and Mac (`VisitChatCard`, 1.2.0) show the status and, when the visit's `can.approve` / `can.reject` allow it, Approve / Reject (same note rules as the Visitors screen). No server change: `/api/chat/visitors/visits/:ref/action` already refuses anyone else.

### 1.265.1 - Visitors: pick anyone from the staff list
- `PUBLIC/visitors.html`: new staff picker for the Settings username boxes (approvers, bookers, security, visitor admins) and the Book a visit host box. It loads all active staff once, filters by name or username as you type, works with the arrow keys and Enter, and floats over the page so cards do not clip it. `autocomplete="off"` stops the browser's "Saved data" list covering it.
- `src/modules/visitors/registerVisitorRoutes.js`: `/users` with no search text returns every active user (up to 3000) instead of 30; with search text, up to 50.

### 1.265.0 - Visitors in JMS Chat on iPhone, desktop and Mac (Mac app 1.1.0)
- `PUBLIC/assets/chat-visitors.js` (new): `window.JMSVisitors` for the web / iPhone home-screen chat app: list (My visitors / Approvals / Today with search), visit details (photo, info, history, visitor's link via WhatsApp / share / copy), approve / reject / cancel / check-in / check-out with the required note rules, Book a visit; two panes on wide screens, dark mode. Adds "Open visit" under `Visitor Desk · VIS-…` messages. Uses `/api/chat/visitors/*`, no server change.
- `PUBLIC/chat_app.html`: loads it; Visitors on the desktop side bar (with the waiting count, refreshed every 2 minutes) and on the iPhone You page.
- `mac_chat` 1.1.0: `UI/VisitorsView.swift` (models, API, list / detail / action / booking), toolbar button with badge, Chat > Visitors (⌥⌘V), "Open visit" in `MessageRow`.

### 1.264.0 - Visitor management: factory LOCAL copy for internet outages (app 3.18.2)
- `services/sync.service.js`: syncs `vm_settings`, `vm_gates`, `vm_people`, `vm_approvers`, `vm_blocklist` (MAIN-only writers) and `vm_visits` / `vm_visit_events` (sync_id) / `vm_visit_photos` (visit_sync_id) both ways. `VM_VISIT_UPSERT_RULE`: a check-in / check-out beats an older-status copy (e.g. MAIN's day-end no_show) and a visit never goes back from inside / left. `FIRST_FULL_PULL_GROUPS`: one-time pull from 1970 of the visitor tables on each LOCAL. Photos move 10 per push and 40 per pull page. Schema marker `2026-12-13-visitors-v29`.
- `visitorCore.js`: `sync_id` on visits and events, `visit_sync_id` + `factory_id` on events with triggers that re-point `visit_id` on each server, photos moved to `vm_visit_photos`, `vm_settings.local_url`, `vm_blocklist.updated_at`; LOCAL visit numbers `VIS-F<factory>-0001`; `visitNoFrom`, `savePhoto`, `photoOf`, `mainUrl`, `syncState`, `cleanLocalUrl`.
- `registerVisitorRoutes.js`: staff routes work on a LOCAL; settings, gates, people, approvers and blocklist writes refused there; pass links on a LOCAL point at MAIN; `POST /api/visitors/gate/walkin`; security may search staff.
- `visitorNotify.js`: no booked / submitted / escalated message once the visit is no longer waiting; the guard is not told about his own check-in.
- `visitor_gate.html`: Add walk-in form, factory-server banner with last sync, Gate QR hidden on a LOCAL, link to the factory server after two failed refreshes. `visitors.html`: factory-server notice, read-only settings on a LOCAL, factory server address setting.
- `android_chat` 3.18.2: Visitor Desk links also match `VIS-F1-0001`.

### 1.263.0 - Visitor management phase 3: badge, reports, blocklist (app 3.18.1)
- New `BACKEND/PUBLIC/assets/visitor-badge.js`: 100x70 mm print badge (photo, host, department, valid till, people, vehicle, QR of the visit number).
- `visitor_gate.html`: Badge button for approved / inside visits, auto-print on check-in when `vm_settings.print_badge` is on, red blocklist strip with reason, confirm before checking in a blocklisted visitor.
- `visitors.html`: Reports tab for visitor admins (tiles, by day / department / host / hour, frequent companies, overstays, multi-sheet Excel), Print badge in visit details, "Print a visitor badge at check-in" setting, blocklist reason and required reason on approve, booking warning toast.
- `visitorCore.js`: `overstayMinutes` and `buildReport`; approving a blocklisted visit always needs a note. Schema adds `vm_settings.print_badge`.
- `registerVisitorRoutes.js`: `GET /api/visitors/reports` (admins, max 366 days), `block_reason` on visits, bookings for blocklisted mobiles wait for approval and return a warning.
- `android_chat` 3.18.1: `block_reason` shown in visit details and the approve dialog.

### 1.262.0 - Visitor management phase 2: JMS Chat app (3.18.0)
- `android_chat`: new `ui/VisitorsScreen.kt` with `VisitorsScreen` (My visitors / Approvals with count / Today register with search for security, approvers and visitor admins), `VisitScreen` (details, photo, approve / reject / cancel / check-in / check-out, call, visitor's link by WhatsApp or share) and `VisitBookScreen` (book a visit; host search, date and time pickers).
- Reached from the chat list menu and the You tab; "Visitor Desk" chat messages get an Open visit link (`LocalOpenVisit` provided in `MainActivity`).
- Uses the phase 1 API on `/api/chat/visitors/*` (bookings from the app are stored with source `app`). No server or database change.
- Rollback: revert the PR; the website and the phase 1 API are unaffected.

### 1.261.0 - Visitor management phase 1: gate QR form, approvals, gate screen
- New `src/modules/visitors/` (`visitorCore.js` rules, `visitorNotify.js` worker, `registerVisitorRoutes.js`); 16 unit tests in `tests/visitors.test.js`. MAIN server only: on LOCAL every visitor route answers 400.
- Public (no login, rate-limited per IP and per mobile): `/api/visit/gate/:code`, `/api/visit/hosts`, `/api/visit/lookup`, `/api/visit/submit`, `/api/visit/status/:token`; added to `PUBLIC_API` in `sessionPolicy.js`. Hosts are returned as an encrypted key, never the username.
- Staff: `/api/visitors/*` (session guard in `routeGuards.js`) and the same handlers on `/api/chat/visitors/*` for JMS Chat.
- Pages: `PUBLIC/visit.html` (visitor's phone form + live pass), `PUBLIC/visitor_gate.html` (security gate screen), `PUBLIC/visitors.html` (my visitors, approvals, register with Excel, settings). New Visitors menu group in `app.js`.
- Rules: walk-in approved by the person to meet, department approvers told after 10 min (per factory); booking by an approver of the department is approved at once; security may approve only when the factory setting is on, with a note. Poster QR and a daily-changing gate-screen QR.
- Worker (advisory lock, every minute): escalation, end of day expired / did not come, JMS Chat DM from "Visitor Desk" + bell. `VISITOR_WORKER=0` turns it off.
- New MAIN-only tables, **not synced**: `vm_secret`, `vm_settings`, `vm_gates`, `vm_people`, `vm_approvers`, `vm_visits`, `vm_visit_events`, `vm_notify_done`, `vm_blocklist`.
- Rollback: revert the PR. The new tables are standalone and can be left in place.

### 1.259.0 - HRMS phase 7: expense claims and company assets (staging only)
- New `src/modules/hrms/expenseCore.js` (pure rules, 13 unit tests in `tests/hrmsExpenseCore.test.js`) and `hrmsExpense.js` (routes on `/api/hrms/expenses/*`, `/api/hrms/assets/*`, self routes also on `/api/chat/hr/*`).
- Expense claims: lines by type (travel, own vehicle km x rate, fuel, food, hotel, phone, purchase, other), bill photo / PDF per line (private), limit and "bill needed above" per type, higher limits per grade band, claim within N days, duplicate warning.
- Flow: draft -> reporting manager -> HR (HR can also act at the manager step; nobody approves their own). Approvers may lower a line, not raise it. HR picks "pay with salary" (a `reimbursement` row in `hr_payroll_adjustments` for the first payroll month that is not locked) or "pay separately" (then record payment). A payroll month marked paid marks its claims paid. HR can take an approval back while that payroll month is still draft.
- Payslip: `payrollCore` adds `reimbursement` adjustments to take-home pay only (not gross, PF, ESIC, PT or TDS); the payslip shows them as "Expenses paid back". Payroll page cannot delete them.
- Company assets: register (AST-0001), returnable items issued one at a time, consumables (uniform, safety gear) by quantity from stock; employee confirms in JMS Chat; take back with condition; lost / damaged can be recovered from salary (payroll deduction, value depreciated over the item life).
- Exit clearance: "Company assets returned" cannot be ticked while anything is still out; the exit page lists it. `registerHrmsExitRoutes` returns `setAssetsCheck`.
- New MAIN-only tables, **not synced**: `hr_expense_settings`, `hr_expense_claims`, `hr_expense_lines`, `hr_expense_files`, `hr_expense_history`, `hr_assets`, `hr_asset_issues`.
- Page `PUBLIC/hr_expenses.html` (HR > Expenses & Assets). JMS Chat 3.17.0: My HR > Expenses tab (claims with camera / file bills, approvals, my company items) and expenses on the payslip.
- Rollback: revert the PR. The new tables are standalone; reimbursement rows in `hr_payroll_adjustments` would then show as nothing (unknown kind is skipped).

### 1.258.0 - HRMS phase 6: contract labour (staging only)
- New `src/modules/hrms/contractCore.js` (pure rules, 12 unit tests in `tests/hrmsContractCore.test.js`) and `hrmsContract.js` (routes on `/api/hrms/contract/*`, website only, HR only).
- Contractors (PAN / GSTIN checks, PF / ESIC codes, CLRA licence with end date and max workers, contract period, own service charge / TDS); alerts for expired or ending licences, more workers than the licence allows, missing codes.
- Contract workers (code CW-0001, skill, daily wage, PF / ESIC, UAN / ESIC no, bank, photo, Aadhaar last 4 digits only, under-18 refused); gate pass with photo (print, renew), left / blocked.
- Muster (P / H / PH / WO / L / A + OT) with a paint grid and "mark everyone present"; phase 5 biometric machines now also take contract workers' punches (PIN or worker code) and fill the muster (4 h+ = P, less = H), never over a hand mark or a locked month. `registerHrmsPunchRoutes` returns `setContractHook`.
- Wages: daily wage x paid days, OT at 2x, PF capped at 15,000, ESIC (employee share waived at 176/day or less), PT from Payroll setup, minimum wage per skill warned, advance over half the wage warned. Bill: cost + service charge + GST (on charge or whole bill) - TDS 194C. Lock (admin-only unlock), record payment with PF / ESIC challans; overview flags late wages and missing / short challans.
- CLRA registers as CSV: Form XII contractors, XIII workmen, XVI muster roll, XVII wages.
- New MAIN-only tables, **not synced**: `hr_contract_settings`, `hr_contractors`, `hr_contract_workers`, `hr_contract_muster`, `hr_contract_punches`, `hr_contract_wage_runs`, `hr_contract_wage_lines`.
- Page `PUBLIC/hr_contract.html` (HR > Contract Labour).
- Rollback: revert the PR. The new tables are standalone and can stay.

### 1.257.0 - HRMS phase 5: phone punch and biometric machines (staging only)
- New `src/modules/hrms/punchCore.js` (pure rules, 17 unit tests in `tests/hrmsPunchCore.test.js`) and `hrmsPunch.js` (routes). Punches land in the phase 2 `hr_punches` table (sources `mobile` and `device`), so attendance, leave and payroll pick them up unchanged.
- Phone punch from JMS Chat (`/api/chat/hr/punch`, also `/api/hrms/punch`): GPS fix must fall inside an HR work location circle (GPS error allowed up to a set limit), fake-location fixes and poor fixes are refused, selfie (JPEG/PNG/WebP, max 400 KB, stored private, seen only by the employee and HR), 2-minute gap. HR can choose "flag" instead of "refuse" for outside punches and accept / reject them.
- Biometric machines: eSSL / ZKTeco cloud (ADMS) push on `/iclock/cdata` (only registered serials; unknown serials are listed for HR to add), and a JSON push on `/api/hrms/device/punches` with a per-device key (stored hashed, added to `PUBLIC_API` in `sessionPolicy.js` because it checks its own key). Machine PIN matches the employee code, or a PIN HR maps; unmatched punches wait and are added when the PIN is mapped. Re-sent punches are not doubled.
- Factory LAN machines can push over plain HTTP to the LOCAL server: it keeps them in `hr_device_outbox` and relays them to MAIN every 30 s on `/api/sync/hrms/device-punches` (sync key).
- New MAIN-only tables, **not synced**: `hr_punch_settings`, `hr_work_locations`, `hr_mobile_punch_users`, `hr_punch_meta`, `hr_devices`, `hr_device_seen`, `hr_punch_pins`, `hr_device_unmatched`; LOCAL only: `hr_device_outbox`.
- Page `PUBLIC/hr_punch.html` (HR > Punch & Devices: phone punches with selfies, work locations, biometric machines, rules). JMS Chat 3.16.0: My HR > Punch tab.
- Rollback: revert the PR. The new tables are standalone and can stay.

### 1.256.0 - HRMS phase 4: Exit & settlement, gratuity, bonus, recruitment (staging only)
- New `src/modules/hrms/exitCore.js` (pure rules, 19 unit tests in `tests/hrmsExitCore.test.js`), `hrmsExit.js` and `hrmsRecruit.js` (routes, website only, HR only).
- New MAIN-only tables, **not synced** (a LOCAL refuses writes): `hr_exit_settings`, `hr_separations` (open -> settled -> paid, or cancelled; one active exit per employee), `hr_bonus_runs`, `hr_bonus_lines`, `hr_openings`, `hr_candidates`, `hr_candidate_events`.
- Rules: gratuity 15/26 x last Basic + DA x years (part year over 6 months counts), after 5 years (none needed on death / disablement), cap 20 lakh; bonus for Basic + DA up to 21,000 and 30+ days, wage capped at 7,000 a month, 8.33% to 20%, minimum 100; leave encashment (Basic + DA) / 26 per day of EL balance; short notice recovered (resignation) or paid (termination) at gross / 30 a day unless waived. TDS on the settlement is not worked out; add it as an "other amount".
- Final month salary uses the payroll engine on attendance up to the last working day. Approve is refused before the last working day. Payroll skips a month already paid inside a settled / paid exit (`registerHrmsPayrollRoutes` now returns helpers and a `setSettledSkip` hook; attendance now also returns `balances`). Paid closes the employee (inactive) and their advances.
- Pages `PUBLIC/hr_exit.html` (HR > Exit & Settlement: Exits, Gratuity, Bonus, Setup) and `PUBLIC/hr_recruit.html` (HR > Recruitment: candidate board, Openings, Summary).
- Rollback: revert the PR. The new tables are standalone and can stay.

### 1.255.0 - HRMS phase 3: Payroll (staging only)
- New `src/modules/hrms/payrollCore.js` (pure rules, 31 unit tests in `tests/hrmsPayrollCore.test.js`) and `hrmsPayroll.js` (routes). Employee routes on `/api/hrms/*` and `/api/chat/hr/*` (my payslips, one payslip, my salary); everything else is website-only and HR only. Salary is never shown to reporting managers. Unlock is admin / superadmin only and never after "paid".
- New MAIN-only tables, **not synced** (a LOCAL refuses writes): `hr_payroll_settings`, `hr_salary_structures` (effective-dated history), `hr_payroll_adjustments`, `hr_advances`, `hr_advance_recoveries`, `hr_payroll_runs` (draft -> locked -> paid), `hr_payroll_lines` (statutory columns + full payslip JSON frozen at lock).
- `registerHrmsAttendanceRoutes` now returns `{ ready, buildFor, employees }`, so payroll takes paid days from the attendance builder (absent, LWP and late cut reduce pay; joiners / leavers pro-rata on the full month).
- Rules: earnings pro-rata on calendar days (daily-rated: weekly offs not worked are unpaid, holidays paid); OT = 2 x (Basic + DA) / 26 / 8 per hour; PF 12% on Basic + DA (or all-but-HRA) capped at 15,000, EPS 8.33% max 1,250 and none from age 58, EDLI / admin 0.5%; ESIC 0.75% / 3.25% when fixed gross <= 21,000, rounded up, no employee share at <= 176 a day; PT by state slab (Gujarat default: 200 from 12,000; Maharashtra preset incl. February extra); LWF Gujarat 6 + 12 in June and December; TDS FY 2025-26 new / old regime with 87A rebate and marginal relief, 4% cess, spread over the remaining months (surcharge not handled); advance EMI never takes net below zero. Minimum wage per skill is optional and only warns.
- Page `PUBLIC/hr_payroll.html` (menu HR > Payroll): Run payroll (process, lock, unlock, paid, statutory totals, register, payslip print), Salaries, Adjustments, Advances, Setup, My payslips. Exports: register CSV, bank CSV, PF ECR 2.0 text, ESIC CSV, PT / LWF CSV.
- JMS Chat app 3.15.0: My HR > Payslips (list, payslip detail, my salary).
- Rollback: revert the PR. The new tables are standalone and can stay.

### 1.254.0 - HRMS phase 2: Attendance & Leave (staging only)
- New `src/modules/hrms/attendanceCore.js` (pure rules, unit-tested in `tests/hrmsAttendanceCore.test.js`) and `hrmsAttendance.js` (routes on `/api/hrms/*` and `/api/chat/hr/*`; setup, punch import, overrides, holidays, leave types / adjust / year opening / comp-off and the muster CSV are website-only, HR only).
- New MAIN-only tables, **not synced** (a LOCAL refuses writes): `hr_shifts`, `hr_attendance_assign`, `hr_attendance_policy`, `hr_holidays`, `hr_punches` (unique user + time, so a re-import skips duplicates), `hr_attendance_overrides`, `hr_regularizations`, `hr_leave_types`, `hr_leave_requests`, `hr_leave_ledger` (unique ref, so year opening and comp-off credits can be re-run).
- Attendance is worked out on the fly from punches, leave, holidays and overrides (nothing stored per day). Session = punches within 15 h of the first; work day = nearest shift start (night shift belongs to the day it started). Worked time minus break after 5 h; P >= full day, HD >= half day, else A; single punch = MP. Late after start + grace; every N late marks (default 3) cut half a day; OT in 30-min blocks above the shift; WO / holiday worked earns comp-off.
- Leave: EL per Factories Act s.79 (1 per 20 days worked, only after 240 days; carry forward up to 30), CL / SL 7 a year pro-rata for joiners, CO earned, ML 182 days (women), LWP unpaid. Manager / HR approve; notifications as "JMS HR" Chat message + bell.
- Page `PUBLIC/hr_attendance.html` (menu HR > Attendance & Leave): My attendance, Leave, Approvals, Muster, Punches (HR), Setup (HR).
- JMS Chat app 3.14.0: My HR gets Attendance (calendar, ask correction), Leave (balances, apply, cancel, holidays) and Approvals tabs; team member screen gets Attendance.
- Rollback: revert the PR. The new tables are standalone and can stay.

### 1.253.0 - HRMS phase 1: People & KRA (goals, appraisal, employee record, JMS Chat "My HR")
- New module `src/modules/hrms/` (`hrmsCore.js` pure rules + `registerHrmsRoutes.js`). APIs on `/api/hrms/*` (website) and `/api/chat/hr/*` (JMS Chat app), same handlers; HR-only actions (appraisal final / reopen, employee list, statutory details) are website-only. Access: self, reporting manager (from `hr_employee_profiles.manager_user_id`), HR (admin, superadmin, hr_manager).
- New MAIN-only tables, **not synced** (so PAN / bank never reach factory PCs; a LOCAL refuses writes): `hr_employee_details` (DOJ, DOB, employment type, skill, UAN, ESIC IP, PAN, Aadhaar last 4 only, bank, emergency, exit), `hr_kra_goals` (period goals, weightage total 100, max 15, direction higher / lower / yes-no, achievement capped at 120%), `hr_appraisals` (open -> self_done -> manager_done -> final; final freezes the score), `hr_activity` (audit trail; KYC saves log field names only).
- KRA score = 70% goals + 30% daily checklist (existing `hr_kra_daily_entries`); grades A+ >= 90, A >= 80, B >= 65, C >= 50, D. Notifications to the employee / manager / HR as a JMS Chat message from "JMS HR" + bell row, from MAIN only.
- Extras in `src/modules/hrms/hrmsExtras.js` (same two route bases): org chart (`GET org`), employee documents (`hr_employee_documents`, file in a BYTEA column, PDF / JPEG / PNG checked by file signature, max 4 MB, 60 per employee; employee + HR only, HR verifies, a verified file can be removed only by HR), continuous feedback (`hr_feedback`: praise from anyone, suggestion / concern / one-on-one from manager or HR, optional private), potential 1-3 per period (`hr_talent_review`) for the 9-box. Same MAIN-only / not-synced rule. `registerHrmsRoutes` now returns `{ notify }` so feedback is sent as "JMS HR" too.
- `PUBLIC/hr_performance.html` rebuilt as "People & KRA" (existing `/api/hr-performance/*` APIs for employees, templates, assignments and reports are unchanged).
  New tabs: 9-box & bell curve (HR + managers) and Org chart (everyone); employee drawer gets Feedback and Documents (HR); My KRA gets "Feedback for me" and "My documents"; manager review gets the potential rating.
- JMS Chat app 3.13.0: "🎯 My HR" in the menu and You tab (today's checklist, goals with progress entry, appraisal self review, my record masked, feedback + give praise, my documents upload / open, team list + manager review with potential + feedback).
- Rollback: revert the PR. The new tables are standalone and can stay.

### 1.252.0 - IT Helpdesk (tickets, IT tasks, JMS Chat notifications, IT Head tracking)
- New module `src/modules/itHelpdesk/` and page `PUBLIC/it_helpdesk.html` (menu "IT Helpdesk", no app permission needed). APIs on `/api/it/*` (website session) and `/api/chat/it/*` (JMS Chat app session), same handlers.
- Tickets: IT-00001 on MAIN, IT-F<factory>-0001 on a LOCAL. Category, user-picked priority with SLA (Critical 2 h, High 4 h, Medium 1 day, Low 3 days), photo (small JPEG data URL, so it syncs with the row), status Open -> Assigned -> In Progress -> Waiting on User -> Resolved -> Closed (+ reopen within 7 days, cancel, auto-close 3 days after fix), rating, full history in `it_ticket_events`, internal notes hidden from the user.
- IT team list `it_team` (managed on the page by the IT Head; superadmins always count as IT Head). IT Head gives tasks (kind 'task') with due time; dashboard per person (open, overdue, fixed, tasks done, SLA %, fix time, rating, reopened, actions), day-wise and 12-month tables, category / priority / factory, activity drill-down, Excel export.
- Notifications from MAIN only (`itHelpdeskNotify.js`, advisory lock): JMS Chat message from "IT Helpdesk" in a direct chat (push via the normal chat path) + bell row (type 'IT'); overdue alert once per due time to the assignee and IT Heads. MAIN-only state tables `it_notify_done`, `it_overdue_done`; `IT_HELPDESK_WORKER=0` turns the worker off.
- Sync: `it_team` (MAIN-only writer, id key, in LOCAL_NO_PUSH_TABLES), `it_tickets` / `it_ticket_events` (sync_id, both ways, factory_id); SYNC_SCHEMA_READY_VERSION bumped. Rollback: revert the PR; the new tables are standalone and can stay.
- JMS Chat app 3.12.0: "🛠 IT Help" in the menu and the You tab: list (my tickets; IT queue / my work / tasks for IT), raise with photo, ticket detail with actions, history and comments.

### 1.245.2 - PDF Tools on LOCAL servers + OCR language data
- **LOCAL auto-update skipped shipped libraries.** MAIN's file manifest (`collectManifest`) and the LOCAL agent both dropped every `*.min.js` / `*.min.css` / `*.gz` / `*.br` by name, as "derived". So the PDF Tools libraries in `assets/vendor/pdf-tools/` (`pdf-lib.min.js`, `pdf.min.js`, `pdf.worker.min.js`, `jszip.min.js`, `mammoth.browser.min.js`, `ocr/*.min.js`) never reached LOCAL servers, and `pdf_tools.html` stayed blank there (seen on 192.168.1.173, v1.239.0).
- New `src/local-servers/derivedAssets.js`: such a file is derived only when its source is next to it (`app.min.js` beside `app.js`, `x.js.gz` beside `x.js`); `.map` and `.precompress-manifest.json` always are. The KAN-81 restart-loop guard still holds, because files LOCAL builds for itself are still never sent. A real-tree check: all 7 vendor `.min.js` files are now in the manifest, and no `.gz`/`.br` with its source next to it is.
- **OCR language data was never committed.** `.gitignore` drops `BACKEND/PUBLIC/**/*.gz`, which also caught `vendor/pdf-tools/ocr/lang/{eng,hin}.traineddata.gz`, so OCR PDF got a 404 on MAIN too. Those two files now have a gitignore exception and are committed (4.3 MB).
- LOCAL servers pick this up in two update rounds: the first brings the new agent code, and the second brings the vendor files.

### 1.241.2 - Factory Transfers: Job Card from the sending factory
- resolvePlanJobCard(plan, factoryId): for plan_board.source_factory_id set, search that factory's OR-JR rows first, then the plan's own factory. Used by the job-card-approvals list, detail and approve action, print-jc-plans and the new-plan approval notification.
- Approval list/detail OR-JR client/product/remarks and mould_planning_report colours read the sending factory; the list returns transfer_from (tag on the row).
- job-card-print reads jc_details, OR-JR header, orders and mould_planning_report from the sending factory for a transfer plan.
- OR-JR import auto-link also links transfer plans whose source_factory_id is the importing factory.

### 1.241.1 - PDF Tools: cleaner tool list
- Home grid redone so every card is the same size: icon and name on one line, then a description held to two lines (all descriptions shortened to fit; the full text is in the tooltip). The SOON label sits in the card corner. Cards are 229×113 px in 6 columns at 1909 px, 4 columns at 1366, 1 column on phones, with nothing cut off and no sideways scroll.
- Category chips show tool counts, section headings have a colour dot, a count and a rule, the search box has an icon and focus ring, and the page is up to 1480 px wide (was 1320).
- Phones: app.css sets every h1-h3 to `1.5rem !important` under 768 px, which made the section labels huge. PDF Tools now keeps its own heading sizes there.
- Sidebar: "OCR PDF (scan to text)" is now "OCR PDF" so it fits on one line.

### 1.241.0 - PDF Tools: PDF to PDF/A
- **PDF to PDF/A** is no longer "Soon". It makes PDF/A-2b (ISO 19005-2, level B) in the browser, in one of two ways:
  - **Kept as it is**, when every font is embedded and no CMYK colour is used. Scripts, page and document actions, attached files, video/sound/attachment notes, XFA, transfer functions and LZW compression are removed or fixed, notes are set to print, and objects nothing points to are dropped.
  - **Picture pages**, for anything else or when the user chooses it. Each page is redrawn as a JPEG, with the pdf.js text laid over it as invisible text (no font embedding is needed for invisible text in PDF/A-2), so the file stays searchable.
- Both ways add an sRGB OutputIntent, XMP metadata that matches the Info dictionary, a file ID and a PDF 1.7 header.
- `PUBLIC/assets/vendor/pdf-tools/srgb.icc` is our own ICC v2 sRGB profile, made by `BACKEND/scripts/make-srgb-icc.js` from the published sRGB numbers. Windows' colour system (mscms `IsColorProfileValid`) accepts it.
- Checked with our own rule checker (not veraPDF; there is no Java here). The checker covers the header and binary line, ID, encryption, XMP/pdfaid and Info match, OutputIntent and ICC, embedded fonts for drawn text, CMYK, actions and JavaScript, annotation flags and appearances, TR/TR2, Interpolate, and LZW/Crypt/external streams.

### 1.240.0 - PDF Tools: PowerPoint to PDF
- **PowerPoint to PDF** is no longer "Soon". The .pptx is drawn in the browser with pptx-preview 1.0.7 (ISC, vendored as `PUBLIC/assets/vendor/pdf-tools/pptx-preview.umd.js`, loaded only when the tool runs). Slides go one per page, at the slide's own size, through the same "Save as PDF" print window as Word to PDF, so text stays real text. Options: leave out hidden slides, and pick slides by number.
- `[Content_Types].xml` entries for parts that are missing from the zip are dropped before drawing. pptxgenjs files have one (including our own PDF to PowerPoint output), and without the fix the renderer loses every slide.
- No server or LibreOffice is needed, so it works the same on MAIN and LOCAL. Animations, video, SmartArt and some effects are not kept.

### 1.239.0 - PDF Tools: OCR PDF
- New **OCR PDF** tool (PDF Tools > OCR PDF): reads the text in scanned PDFs and photos with tesseract.js in the browser (English and Hindi) and returns a searchable PDF (invisible text layer over each page, placed and stretched to the scanned words) plus a .txt. Pages that already have text are skipped.
- Vendored in `PUBLIC/assets/vendor/pdf-tools/ocr/` (~12 MB: engine, LSTM cores with and without SIMD, eng + hin best_int data). Loaded only when OCR runs; the browser then caches the language data.
- CSP: `'wasm-unsafe-eval'` added to `script-src` (lets pages compile WebAssembly only; still no `eval`). Rollback: remove that line in `registerCoreMiddleware.js` (OCR then stops working, nothing else changes).

### 1.238.1 - PDF Tools: works under the app's security policy
- Image thumbnails (Merge / JPG to PDF / Scan) use data: pictures instead of blob:, which the app CSP blocks.
- Edit / Sign save signatures, drawings and images without `fetch()` of a data: URL (blocked by `connect-src`), so they no longer fail on the real server.
- pdf.js runs with `isEvalSupported: false` (no `'unsafe-eval'` in the CSP).

### 1.238.0 - PDF Tools (our own iLovePDF)
- New **PDF Tools** menu (`pdf_tools.html`, every logged-in user, MAIN and LOCAL). 29 tools that work inside the browser, so files are never uploaded and LOCAL needs no internet: Merge, Split, Remove / Extract pages, Organize (drag, rotate, delete, blank page), Scan to PDF (phone camera), Compress, Repair, JPG / Word / Excel / HTML to PDF, PDF to JPG / Word / PowerPoint / Excel / Markdown, Rotate, Page numbers, Watermark, Crop, Edit (text, box, highlight, white-out, line, draw, image), PDF Forms, Unlock, Protect (AES-256), Sign (draw / type / upload), Redact (search + boxes, removed for good), Compare (picture + text changes).
- Shown as "Soon": OCR, PowerPoint to PDF, PDF/A, AI Summarizer, Translate (need server software or an outside service).
- Libraries vendored in `PUBLIC/assets/vendor/pdf-tools/` (@cantoo/pdf-lib 2.11.1, pdf.js 3.11.174 legacy, mammoth, pptxgenjs, jszip). `POST /api/pdf-tools/protect` encrypts on the server only when the page is plain http (LOCAL by IP has no Web Crypto); backend dependency `@cantoo/pdf-lib` added.

### 1.237.6 - Supervisor: Queue / DPR / Recent bar no longer disappears
- On phones the bottom tab bar was hidden whenever a dropdown had focus (it was treated as "keyboard open"). On Android the Machine dropdown keeps focus after a pick, so the bar stayed gone. Now only text/number fields hide it, and it comes back when the keyboard is closed with Back.

### 1.237.5 - Supervisor: stopped plans no longer show as "Planned"
- Supervisor > Recent > All Jobs labels Stopped plans as **Stopped** (they were shown as Planned).
- `/api/planning/machine-jobs` matches status case-insensitively, also hides Cancelled, and hides Stopped plans with a broken start date before 2020 (they never appear on the Machine Timeline). Example: PLN-2627-0665 (JR/JGUI/2627/1243, start 1999) on B -L1-OMEGA-350-5.

### 1.237.2 - One Page Report loads faster
- `one_page_report.html`: today, yesterday and the masters load in parallel (they were loaded one after another). Machines and a slim mould std list (~280 KB instead of the 2.4 MB `/masters/moulds`) are cached in localStorage for 6 h (Refresh button reloads them). A finished past day's production summary is cached, so yesterday needs no request after the first load. The 5-minute auto refresh runs quietly and only fetches today's DPR. `team-range` calls dropped (not used on this page).
- Production summary is first on the page. Efficiency = Net ÷ Estimated (achievable target), shown in the header. Remark inputs have a minimum width.

### Changed
- DPR Compliance Summary: JMS Supervisor can now delete DPR entries (v1.237.1).

### 1.237.0 - One Page Report
- New page `one_page_report.html` (DPR menu > One Page Report), the daily "ONE PAGE REPORT UNIT x" sheet. AUTO blocks are worked out in the browser from the same APIs and maths as Daily Report (Detailed) (calc / loader code copied unchanged): production summary for the date and the day before (Estimated = achievable target kg, gross / net / rejection kg, Efficiency = good / achievable), major mould (downtime code 7) and machine (code 5) breakdowns of 2 h or more, material shortage hours (code 4), machines not running per line and shift (no DPR entry, or entries with no production; remark from the main downtime reason or No plan), moulds planned (Running on the board) but with no production.
- Typed fields and remark overrides: `GET/POST /api/one-page-report` (`src/modules/onePageReport`), table `one_page_report_manual` (factory_id, report_date, data JSONB). Saving needs a signed-in Planner, Admin or Superadmin and one factory selected. The table syncs LOCAL <-> MAIN by (factory_id, report_date); sync schema version `2026-12-02-one-page-report-v26`.

### 1.236.1 - DPR allows only the plan's colours
- `POST /api/dpr/submit` quick-action continuity: hours auto-filled after a downtime entry (`SYSTEM-AUTOFILL`) now get a colour of that row's plan (`resolveDowntimeColour`: kept if it is a plan colour, else the last produced plan colour, else the plan's first colour). Before, the last row's colour was copied as is, so one downtime hour saved with the previous job's colour spread it over the whole shift (e.g. Infra Blue / RK Blue on order JR/JGUI/2627/4549, plan only SPM Grey).
- Order parts view (`orderParts.js`): a colour with no requirement and nothing made or rejected is no longer listed.
- Allowed colours only: `POST /api/dpr/submit` now refuses a production entry whose colour is not one of the plan's colours (before, an unplanned colour was saved as chosen), and `POST /api/dpr/edit` refuses changing an entry to a non-plan colour. Plans without colours are unchanged. Colour names are compared ignoring extra spaces (`SPM  Grey` = `SPM Grey`).
- Supervisor app shows only plan colours: `GET /api/job/colors` no longer falls back to job-card colours (loose `4255-*` mould match) when the plan exists but has no colours; the job review colour list (`_rvParseColours`) drops a non-plan colour with 0 produced. `supervisor.html` script cache key `mob7`.

### 1.235.1 - Incremental uploads backup
- `scripts/vps-backup-to-cloud.sh`: each run now rsyncs only new/changed uploaded files from the app's uploads volume into `uploads-mirror/` (never deletes) instead of tarring all ~18 GB of uploads every 6 hours.
- A full uploads tar is made only every `FULL_ARCHIVE_DAYS` (default 7), built from the mirror, and only that one is sent to Google Drive; `KEEP_UPLOAD_TARS` default 2 -> 1. Frees ~18 GB on the VPS and cuts daily 18 GB Drive uploads to weekly.

### 1.233.1 - Billing label: bigger font; Label Printer app 1.3.0 prints rotated by default
- Label text bigger (values 18pt, heading 30pt, carton 26pt) with fixed row heights; long text shrinks only as needed so a label always fits one 150 x 100 mm page.
- App 1.3.0: the orientation that prints correctly on the TSC (rotated page) is now the default, shown as "TSC label 150 x 100 mm (normal)".

### 1.232.2 - Label Printer app 1.2.0: print preview, landscape
- In the JMS Label Printer app, Print opens the app's own print preview (labels shown exactly as printed, choose printer, Landscape 150 x 100 mm by default, Rotated option) and prints silently to the chosen printer. Print to TSC button and its history reprint removed. Browsers unchanged.

### 1.231.2 - Label Printer app: only Print to TSC
- Billing Barcode inside the JMS Label Printer app hides the browser Print button and the history browser reprint (Windows print window has no preview there and is not the TSC path); Print to TSC + Download PRN stay, with a hint to choose the TSC printer. Normal browsers unchanged.

### 1.231.1 - JMS Label Printer 1.1.0: factory server + location
- App 1.1.0: first start asks Main JMS or Factory server (LOCAL, e.g. 192.168.1.20:3000); App > Change server. Updates always come from Main.
- App allows location for the chosen JMS server (no prompt) and uses the Windows location service, so the Main sign-in location check works (Electron default lookup failed).
- Billing Barcode on a factory server links the app download to Main (LOCAL has no installer feed).

### 1.231.0 - Billing Barcode data syncs MAIN <-> factory LOCAL servers
- billing_barcode_master (natural key barcode_no + po_no), billing_barcode_prints (sync_id, append-only) and billing_barcode_settings (PRN template, key) now sync both ways like Order Hold, no factory_id, so every server has the same master, history and template.
- Master edits / removals travel by updated_at (removed rows stay active=FALSE). Print history keeps master_id only as a local reference.

### 1.230.1 - Billing label: PO No editable at print, carton as 1/136
- Billing Barcode: PO No. is an input on the print page (prefilled from the master); the typed PO prints on the labels and is saved in Print History. The master is not changed.
- Carton prints as one value 1/136 (no vertical line between number and total) on screen, browser Print, PRN and Print to TSC.

### 1.230.0 - JMS Label Printer desktop app
- New Windows app LABEL_PRINTER_APP (Electron): opens the MAIN JMS Billing Barcode page (live master data, signed-in session kept), and sends the PRN straight to the chosen TSC printer as RAW (winspool via PowerShell), no print window.
- Billing Barcode page: inside the app shows a printer picker + Print to TSC (history type "TSC direct", reprint to TSC); in a normal browser shows a Download JMS Label Printer link once the app is published.
- Self-update: the app reads /qc-app/labelprinter/version.json and installs a newer build silently. New feed app=labelprinter on /api/qc-app/publish (.exe only for that feed, .apk only for the phone feeds).
- New workflow build-label-printer.yml: on push to main (LABEL_PRINTER_APP changes) builds the installer and publishes it to the MAIN feed. Bump version + versionCode in LABEL_PRINTER_APP/package.json for each app release.

### 1.229.4 - Job Active Request page layout
- job_active_requests.html: full-width layout (was a centred 1500px column), wider card columns, medium-screen layout; Running now says Same job is still running when it matches Running when asked.

### 1.229.3 - Fix: Job Active Request page stuck on Loading
- job_active_requests.html: a line break inside the Approve & Start confirm text broke the whole page script, so the side menu never drew and the list stayed on Loading... Fixed; count badges get darker text for contrast.

### 1.229.2 - Billing label: VENDOR NAME spelling
- Billing Barcode label (screen, Print and PRN) now prints VENDOR NAME instead of VENDER NAME.

### 1.229.1 - Billing label size wording
- Billing Barcode texts (changelog, Printing Master hint, code comments) now say 150 x 100 mm landscape, which is what the label prints. No behaviour change.

### 1.229.0 - Billing Barcode (carton labels for the TSC printer)
- New menu Billing Barcode after Purchase, with Billing Barcode and Billing Printing Master.
- Billing Printing Master (billing_barcode_master.html): rows with the customer sheet columns (Client, Vendor, PO No, ASN No, Item, Barcode No, MRP, Pack Qty), add / edit / remove, Excel upload + Excel format download, optional PRN (TSPL) template with {CLIENT} {BARCODE} {CARTON} ... fields.
- Billing Barcode (billing_barcode.html): enter the Barcode No, data comes from the master, enter No. of Cartons; prints 150 x 100 mm (landscape) labels 1/N ... N/N (browser print to the TSC driver, or Download PRN). Optional From / To for a part reprint. Print history with reprint.
- New module src/modules/billingBarcode, tables billing_barcode_master / _prints / _settings (per server, not synced).

### 1.228.0 - Job Active Request
- Moulding Supervisor app (supervisor.html, also in the mobile app): Request Active button on every waiting job, with a reason; shows pending / approved / rejected on the job and lets the requester cancel.
- New page DPR > Job Active Request (job_active_requests.html): who asked, when, which job, reason, what was running then and now; superadmin, admin and JMS Supervisor approve / reject with a note. Approve starts the job like Planning Board Start: other Running plan on that machine (same factory) -> Stopped, requested plan -> Running, both in plan_audit_logs (user '<name> (Job Active Request)'). The P1-P4 order gate is not applied.
- New module src/modules/jobActiveRequest: table job_active_requests (sync_id, factory_id, syncs MAIN <-> LOCAL); GET/POST /api/job-active-requests, POST /api/job-active-requests/:syncId/decide and /cancel. Every call needs a signed-in session.

### 1.227.0 - Paid leave in My attendance
- New status Paid leave (purple, PL) in JMS Chat My attendance: Android app 3.8.0 and desktop / web. Today button, day dialog, Leave tile, year paid-leave total.
- chatAttendance.js accepts status 'leave' (no in/out time); paid leave is not counted in attendance % and does not break the streak.

### 1.226.2 - Fix: desktop My attendance opened behind the chat
- chat-attendance.js z-index raised above the chat panes (below the lock and splash screens), so the side-bar button visibly opens it.

### 1.226.1 - My attendance on desktop / web chat
- New PUBLIC/assets/chat-attendance.js (window.JMSAttendance.open()): today buttons, dashboard, month calendar, in/out time + note, weekly off; same /api/chat/attendance data as the Android app.
- chat_app.html: My attendance on the desktop side rail and on the You page.

### 1.226.0 - JMS Chat personal attendance tracker
- JMS Chat app (Android 3.7.0): You > My attendance. Mark Present / Half day / Absent with in / out time and a note on a month calendar, set weekly off days, and see a dashboard (attendance %, days, hours worked, streak, year totals).
- New chatAttendance.js: GET/POST /api/chat/attendance, DELETE /api/chat/attendance/:day, POST /api/chat/attendance/settings; tables chat_attendance and chat_attendance_settings (own rows only, not synced, separate from HR attendance).

### 1.225.0 - Factory Transfers page
- New PUBLIC/plan_transfers.html (menu Planning Board > Factory Transfers): open-order moulds of the selected factory that another factory's Mould Master has (same family rule as the mould card strip), balance per mould from /api/planning/orders/:orderNo/details, Send popup and the Incoming / Sent lists from plan-transfers.js.
- GET /api/plan-transfers/moulds; plan-transfers.js exposes openSend(order, rows, data, onDone) and mountPanel(el, which).

### 1.224.0 - Dashboard shows Plant off
- /api/machines/live-status also returns plant_off (planning_plant_off setting) and closed_machines (closed_plants for the shift).
- Dashboard shows off machines in grey as Plant off, adds a banner, count and filter; running share is of machines meant to work.

### 1.223.0 - Dashboard shows moulding machines only
- Machine grid, floor card and live feed load /machines?process=Moulding and drop live rows from other processes.
- KPI tiles row removed from the Dashboard.

### 1.222.2 - Running machines show as Running again
- /api/machines/live-status compared entry_type to 'MAIN' exactly, but DPR saves 'Main', so every producing machine showed as Idle. Compare without case.

### 1.222.1 - Dashboard video shows a real moulding machine
- Hero video and poster replaced with a modern injection moulding machine and operator (watermark removed, 657 KB).

### 1.222.0 - Dashboard comes alive
- Hero plays a running-machine video on desktop; phones get the photo with a slow pan; reduced-motion users get the still photo.
- New "Live floor activity" feed and "Updated ... ago" label with a refresh button.

### Changed
- Dashboard daytime (v1.221.0): index.html moves to a light theme. The 3D machine view and the vendored three.js (assets/vendor/cdnjs/three.js) are removed. The night photo is replaced by a daytime factory photo (assets/images/dashboard-factory-day.jpg, Gemini image cropped so its sparkle mark is gone) behind the greeting, with a Floor right now card (running %, running / stopped / idle / no entry). Machine tiles use a status dot and tint instead of a side stripe; the live chip no longer pulses. KPI tiles: good qty, stopped, pending orders, DPR entries.

### Changed
- Dashboard redesign (v1.220.0): index.html rebuilt as a dark control room. Live 3D injection moulding machine (three.js r128 vendored at PUBLIC/assets/vendor/cdnjs/three.js/r128, drag to rotate, clamp cycles while the floor runs, tower lamp from live status, paused when hidden or off screen, reduced-motion aware); Gemini-made factory photo behind the greeting (assets/images/dashboard-factory.jpg); KPI tiles; machine grid from /api/machines (Line then machine order) + /api/machines/live-status with filters; Needs attention (stopped, manpower short, no DPR entry, unread notifications); modules filtered by JPSMS.auth.canAccessApp and ordered by role, with search; 60 s refresh.

### Fixed
- Dashboard KPIs (v1.220.0): /api/dashboard/kpis returns top-level production / pending_orders / dpr_24h, but index.html read res.data, so the tiles could show 0; both shapes are read now.

### Changed
- Dashboard greeting (v1.219.0): index.html hero is now a glass card on a deep ocean gradient with floating orbs, a gentle 3D tilt that follows the mouse (off for touch and reduced-motion), an initials avatar ring and a shining name. The three filler cards on the right are replaced by a live stage: an isometric moulding machine plus machines running, good qty today and pending orders from /api/dashboard/kpis (links to Planning, DPR, Order Tracker). The right panel now shows on desktop too (it was hidden at 1221px and wider).

### Added
- Factory Transfers gaps (v1.215.0): Order Tracker loadOrders takes the start / finish of transfer plans from the running factory's machine queue (queueSchedule per other factory, keyed by the ' @ <factory>' plan id). reconcileTransferPlans() puts a PLANNED transfer whose plan is gone (deleted, or status CANCELLED / REJECTED / DELETED) back to ACCEPTED, clearing plan_id / machine and setting plan_transfers.plan_removed_at / plan_removed_note (new columns); it runs after /api/planning/delete of a transfer plan and before the transfer APIs read or write. The receiving factory may now reject (give back) an ACCEPTED transfer.

### Fixed
- Order detail popup (v1.214.0): /api/orders/detail summed dpr_hourly by plan_id alone, so another factory's plan with the same plan id added to the made qty; it now matches the plan's factory and skips deleted entries.

### Added
- Factory Transfers phase 3 (v1.214.0): Order Tracker (order, orders, parts, tonnage) counts plans another factory runs for this factory's order (plan_board.source_factory_id = viewed factory) and the dpr_hourly entries made on them there; their plan id and machine carry ' @ <factory>' so they never meet a same-numbered plan of the viewed factory. /api/orders/detail and /api/planning/orders/:orderNo/history include transfer plans (factory_name, transfer_from / transfer_at). Send takes colourDetails (must add up to the qty; planTransfer.normaliseColourSplit), saved on plan_transfers.colour_details and put on the plan at assign (scaled to a part plan, scaleColourSplit). /api/dpr/summary-matrix entries return transfer_from; Daily Report and Daily Report (Detailed) tag those machines.
- Factory Transfers (v1.213.0): a factory sends part of an order's qty to another factory whose Mould Master has the mould; that factory accepts or rejects (with a reason) and assigns its own machine. New MAIN-only table plan_transfers (WAITING -> ACCEPTED -> PLANNED, or REJECTED / CANCELLED); plan_board.source_factory_id + transfer_id (sync with the plan). WAITING / ACCEPTED qty is reserved in the sending factory's order balance (getPlanningOrderMouldBundle); once planned, the plan row counts. APIs: GET /api/plan-transfers/order/:orderNo, POST /api/plan-transfers, GET /api/plan-transfers?box=incoming|sent, POST /api/plan-transfers/:id/accept|reject|cancel, GET /api/plan-transfers/:id/machines; /api/planning/create takes transferId (receiving factory only, accepted only, qty <= transferred qty, skips the order sequence check done at send). Planners (planner / PPC / planning roles), admin and superadmin only; refused on LOCAL servers. UI: PUBLIC/assets/plan-transfers.js (Create Plan "Also in" strip + Send, Transfers panel, Assign machine); "Transfer from <factory>" tag on Excel View and Machine Timeline cards (board API returns transferFromFactory). Rules in src/modules/planning/planTransfer.js.

### Changed
- Daily Report (Detailed) (v1.211.1): no text below 11px; the .58/.66/.68rem labels (hero field label, tab count, KPI labels, table headings, rings, Day/Night bars) and the 9/10px Chart.js labels now use 11px.

### Added
- Daily Report (Detailed) (v1.211.0): new PUBLIC/dpr_daily_report_detail.html (menu DPR > Daily Report (Detailed)); dpr_daily_report.html is unchanged. Same APIs (summary-matrix Day + Night, masters/machines, change-counts, shift/team-range) plus masters/moulds. Kg worked out per mould run (std pcs/hr = 3600 / std cycle x std cavities, Mould Master std weight or setup actual by option); entries whose plan has no DPR setup use the plan mould's Mould Master std (by mould_no, then name), else the machine's first setup. Full capacity = run hours + finished hours with no entry, so on today's date only finished hours count. Planned = Full - DPR not filled - No plan (option); Achievable = Planned - std mould change (machine load + unload min) - optional 5%; losses: change-over overrun, downtime (all codes but 2 and 13), speed (signed), rejection; they add up to Planned - Good. OEE = Good / Planned. Tabs: Overview, Lines, Machines (24-hour strip, filters, machine drawer hour by hour), Downtime, Quality, Change-overs, Data checks. CSV export per machine-shift.
- Table scanners on the scanning page (v1.192.0): /api/assembly/device-scan now tags its live events with the packing table code and source 'device' (recordAssemblyScan takes opts {table, source}; the scan event and WRONG_BARCODE alert carry them; the UNKNOWN_BARCODE alert also carries station). scanning.html / scanning_list.html (js/production_scanning.js) listen on /api/assembly/events and log device scans in the station card ("Table B9 · <ean> · OK n/plan" or "WRONG (reason)"), update Done and flash the card. Station cards show the plan's tables. Live log only on the server the scanner posts to (the factory LOCAL server); MAIN gets the synced count.

### Fixed
- Packing tables (v1.188.1, CodeQL loop-bound injection): parseCodes reads at most 240 array entries / 2000 characters and stops at 60 tables.
- Packing dispatch / handover (v1.187.1, CodeRabbit on #2123): dispatch close needs invoice_no; another party's carton needs supervisor PIN + reason (packing_boxes.dispatch_override_by / _reason, printed on the slip, cleared on undo). Scan, undo, close and slip edit re-read the slip under a per-slip xact lock (withSlip); handover undo and box void take the label lock and re-check state (409 when received / dispatched / voided meanwhile); stock and dispatch reports scope to LOCAL_FACTORY_ID on a factory server; summary takes ?slip=<id> and both pages let you pick another person's open slip (reopen opens it); Packed Stock detail ignores stale responses.
- Packing plan end_time (v1.185.0): assembly.html sent end_time as a UTC ISO string into a naive TIMESTAMP, so it was stored 5.5 h early; start and end are now sent as IST wall-clock. Board and late check fall back to start + working minutes for older plans whose end is not after the start.
- Packing reports (v1.182.1): job working time takes gaps per station (any job) and gives each to the later scan's job; page ignores responses of superseded requests; hourly keeps hours whose average rounds to 0; wrong-scan lock totals follow the party filter and the request factory (X-Factory-ID) where the lock has one.

### Added
- Packing day close and lost time (v1.191.0): new src/modules/packing/registerPackingDayCloseRoutes.js + packingDayClose.js. packing_loss_reasons (MAIN-only, id key; seeded with No moulded stock, No packing material, Short crew, Scanner / power, Quality hold, Plan too high, Other (needs a note); GET/POST /api/packing/loss-reasons, Packing Masters "Lost time reasons" tab) and packing_day_closes (one per factory + station + day; plan / packed / short / lost minutes, lines and stoppages JSONB with reasons, CLOSED / REOPENED, reopen count and reason; sync_id, LOCAL -> MAIN). GET /api/packing/day-close?station=&day= (draft: each plan's qty prorated to the day by 09:00-17:00 working minutes, overtime-only plans not in the day plan; good scans on the day; stoppages = more than 10 minutes with no good scan while a plan was due, or to 17:00 while a plan still had work left), POST /api/packing/day-close (every short plan and stoppage needs a reason), POST /day-close/reopen (supervisor PIN + reason), GET /day-close/day (all stations), GET /day-close/open (earlier days not closed, last 3 days). Packing Plan board: Close day button and a per-station tag (PUBLIC/assets/packing-dayclose.js). Live screen: "not closed" alerts. Packing Reports: new "losttime" type. Nothing is carried forward. Sync schema v21.
- Packing crew (v1.190.0): new src/modules/packing/registerPackingCrewRoutes.js + packingCrew.js. packing_workers (packers list: name, badge_no, contractor; MAIN-only, id key; POST /api/packing/workers, /workers/import Excel/CSV) and packing_crew (who is on which station: start_at / end_at, work_date; sync_id, LOCAL -> MAIN; GET /api/packing/crew, POST /crew/assign {worker_id, station, at?}, /crew/remove, /crew/copy-yesterday). A packer has one open row; an open row stops at 17:00 of its day. Shared crew editor PUBLIC/assets/packing-crew.js on assembly.html (Crew button) and scan_station.html (Crew n / std chip). Live screen: crew n of std persons, standard speed scaled to the crew (std x crew / std persons), short-crew alert. Packing reports: new "packers" type, a station's good scans per clock hour shared among the packers on it by their minutes; hours 09:00-17:00 only; vs std = pieces x cycle s x std persons / time on station. Sync schema v20.
- Packing live screen (v1.189.0): new PUBLIC/packing_live.html (menu Packing > Live Screen, ?tv=1 TV mode without the menu, 30 s refresh) and GET /api/packing/live (registerPackingFloorRoutes.js + new src/modules/packing/packingLive.js). Read only. Station status LOCKED / OFF_SHIFT / IDLE (no good scan > 10 working minutes) / RUNNING / NOT_STARTED / NO_PLAN; "on track for 17:00" = packed today + each running station's last-15-min speed (standard speed when just started) x working minutes left, capped at what is left on its plans; store figures (labelled not received, > 24 h, stock > stock_alert_days) and today's closed dispatch slips; needs-action alerts. Old scanning_dashboard.html is now "Dashboard (old)" in the menu.
- Order Tracker packing to dispatch (v1.188.0): new src/modules/orderTracker/packingProgress.js reads assembly_plans / assembly_scans / packing_boxes / packing_handovers / packing_dispatches (each guarded by to_regclass) per job card: packed, labelled, reached store, in store, loading (open slip), dispatched (closed slip), dates, plans and slip lists. An order with packing data is complete only when dispatched >= order qty (verdict DISPATCH / LATE / DONE "Dispatched"); the open list keeps moulded-but-not-dispatched orders. Gap flags: moulded not packed > 2 shift days (09:00-17:00, only moulding after packing went live), labelled and not received > 24 h, in store > stock_alert_days. order_tracker.html: "Packing to dispatch" section and a line per order row.
- Packing station tables (v1.187.0): new packing_tables (station_name, code, sort_order, is_active, label, scanner_config, persons, note; MAIN-only, id key), seeded once per station from the owner list (A 13, B1 14, C1 13, D 13, D1 Cleanmax DC1-7, E1 3, F1 1, Online SF1-15; packing_stations.tables_seeded). assembly_plans.tables holds the tables a plan runs on ("A1,A2"); the plan stays on its station. GET/PUT /api/packing/tables, PUT /api/packing/tables/:id (details + scanner, one scanner per table), GET /api/packing/station-jobs (open job cards of the station with planned and balance). A table scanner is mirrored to assembly_lines as "<station>/<code>"; /api/assembly/active adds one alias row per plan table (is_table_alias) so the bridge maps it, and device-scan resolves such lines; the old scanning pages skip alias rows; the station screen shows its tables' scans. Plan form: station jobs list, table chips (busy warning), total / planned / day qty / balance tiles; day qty = what the tables pack until 17:00, capped at the balance; duration divides by the table count. Packing Settings: Station Tables & Scanners section. Packing Masters: tables per station. Station rename moves tables and their scanner lines. Sync schema v19.
- Packing stock and dispatch (v1.186.0): new packing_dispatches (slip DS<f>-NNNN, party, vehicle_no, invoice_no, OPEN / CLOSED, sync_id, LOCAL -> MAIN) and packing_settings (stock_alert_days, default 30, MAIN-only, id key); packing_boxes gets dispatch_sync_id, dispatched_at, dispatched_by. GET /api/packing/stock, /api/packing/stock/detail, GET/PUT /api/packing/settings, GET /api/packing/dispatch/summary, POST /api/packing/dispatch/slips, PUT/GET /api/packing/dispatch/slips/:id, POST .../scan (refuses not received, already dispatched, voided, box in carton, other party), .../undo, .../close, .../reopen (supervisor PIN + reason; PIN check shared with handover as verifySupervisorPin). New packing_stock.html and packing_dispatch.html (A4 slip). Box void refuses received or dispatched labels; handover undo refuses a dispatched label. Packing Masters: stock age days setting. Packing Reports: Packed stock and Dispatch tabs. Second page-access map now lists packing_handover.html (was missing). Sync schema v18.
- Packing day shift (v1.185.0): new PUBLIC/assets/packing-shift.js (09:00-17:00; snap, addWork, workBetween). Packing Plan board shows the shift hours (wider only for plans outside them, greyed OT); plan end = start + working minutes, rolling to 09:00 next day; behind-plan and finish estimates use working minutes; station screen finish time too.
- Packing store handover (v1.184.0): new packing_handovers (slip HO<f>-NNNN, OPEN / CLOSED, sync_id, LOCAL -> MAIN); packing_boxes gets boxes_per_carton, handover_sync_id, received_at / received_by, rejected_at / rejected_by / reject_reason. GET /api/packing/handover/summary, POST /api/packing/handover/slips, GET /api/packing/handover/slips/:id, POST .../scan (refuses unknown, voided, already received, box in or waiting for a carton; loose boxes only for items with no carton size), .../undo, .../close, .../reopen (supervisor PIN + reason, 5 wrong PINs a minute), POST /api/packing/handover/reject (reason; stays on the waiting list). New packing_handover.html (A4 slip print). Station screen returns waiting_store. Packing Reports: Store handover tab. Sync schema v17.
- Packing box and carton labels (v1.183.0): new packing_boxes (BOX / CARTON / OPENING rows, sync_id, LOCAL -> MAIN, plan_id re-pointed from plan_sync_id after pull) and packing_label_reprints. /api/assembly/scan saves a box when the good-scan count fills pcs_per_box (item packing standard via the job card) and a carton when boxes_per_carton loose boxes exist; a job with a box's worth packed before its first box row gets an OPENING row (no back-dated labels). POST /api/packing/boxes/claim (station screen claims unprinted labels, FOR UPDATE SKIP LOCKED), GET /api/packing/boxes, POST /api/packing/boxes/:id/print, /reprint (reason, logged), /void (reason; a carton frees its boxes), POST /api/packing/plans/:id/close-box; /finish closes the part box and carton. scan_station.html box and carton tiles, 100 x 50 mm labels (JsBarcode CODE128) printed through the browser, Box list. packing_stations.auto_print_labels (Packing Masters). Packing Reports: Boxes and labels tab; Jobs gets boxes, cartons, not in a box. Sync schema v16.
- Packing reports (v1.182.0): new packing_reports.html (Packing menu, linked from reports.html) on GET /api/packing/reports/:type (daily, jobs, jobcards, hourly, wrong; from/to max 92 days, station, party) and /:type/export.xlsx. Read-only over assembly_plans, assembly_scans, packing_item_standards, or_jr_report and packing_lock_events; days and hours in IST. Idle = gap over 10 min between good scans of a station; working = first-last scan minus idle; efficiency = packed x station cycle seconds (standard via the job card item) / working; over-packed above 110% of plan qty. New index ix_assembly_scans_ts. No new tables.
- Packing board and station scanning (v1.181.0): assembly.html board rebuilt on GET /api/packing/board (station rows, plans touching the day with packed qty, 15-min rate, standard pcs/hr and pcs/box from the item packing standard via the job card, totals, job cards of the last 45 days with a standard and no plan; click or drag to plan). New scan_station.html (GET /api/packing/station-screen; keyboard-wedge, bridge COM and bridge-owned IP scanners; SSE + 15 s poll). POST /api/packing/plans/:id/start (other RUNNING plan on the station -> DONE if qty packed else PLANNED) and /finish (status DONE, assembly_plans.finished_at/finished_by). Wrong-barcode lock: packing_lock_events (sync_id, replicates) opened by /api/assembly/scan only when the factory has a packing_supervisor_pins row (MAIN-only, id, scrypt-hashed 4-6 digit PIN, set in Packing Settings); scans on a locked station are refused until POST /api/packing/unlock. /api/assembly/active drops DONE plans and plans older than 14 days; /api/assembly/plan rejects a start more than 7 days back or 400 days ahead unless unchanged. Saving a station's scanner mirrors it to assembly_lines (the bridge's source); copying an old table's scanner clears it there. Old scanning pages stay in the menu marked (old). Sync schema v15.
- Packing plan auto-fill (v1.180.0): assembly.html plan form fetches a job card (GET /api/packing/jobcard, OR-JR report by job card or JR no.) and fills item, party, qty = JR qty minus other packing plans, EAN (Packing Masters, else ERP Variant Master party_item_barcode by our code + party group, else last plan for item + party), station / cycle / persons from the item packing standard, duration = qty x cycle / 60. Board rows come from active packing stations; tables of existing plans stay as extra rows (falls back to Table B1-B14 when no station exists). Packing Masters gets Fill EAN from ERP (POST /api/packing/standards/fill-ean, MAIN only, fills empty EANs only). assembly_plans schema unchanged.
- Packing Masters (v1.179.0): new packing_masters.html (Packing menu). Stations master (`packing_stations`) and item packing standard (`packing_item_standards`: item + party group + station, cycle time in seconds per piece for the whole station, persons, pcs/hour, EAN, pcs per box, boxes per carton, carton type). Excel import of the ERP StoreMachineOutPut sheet with preview before commit; rows without a station are kept as "No station", odd values (persons 0 or over 40, cycle over 100 s, one code with two names) are marked Check, rows edited on the page are never overwritten, and stations in the file are created. Edited on MAIN only (masters edit right, one factory selected); both tables pull to LOCAL by id (sync schema v14). Excel export. /api/packing/*.
- NPD Tracker (v1.178.1): stage remarks optional (an empty remark keeps the stage's last remark); Remarks column and Excel export show one line per row, every department in sheet order with its latest stage remark: (Tool Room)…- (Moulding)…- (Planning)…; "Launch date by H.O" renamed Launch Date.
- NPD Tracker (v1.178.0): each stage has a level. Mould stages (mould received, trials, RM & colour, pilot run, QC approval, job card dates, mass moulding) are filled per child mould and the product row shows their roll-up; all other stages are filled once on the product row (the server rejects the wrong row). Mass production printing / tufting split into mass_printing + mass_tufting; packaging renamed Packing. Excel export gets a Level column. One-time MAIN migration (server_config NPD_LEVELS_V1) copies old printing values to tufting and lifts product stages from moulds to the product row.
- JMS Chat (v1.177.0, Android chat 3.6.0): superadmin-only blue tick. Contact info has "Give / Remove blue tick" for a superadmin (PUT /api/chat/verified/:username); the tick shows beside the name in the chat list, header, group sender names, people list and Contact info. Stored on chat_profiles (verified, verified_by, verified_at), set on MAIN (a LOCAL forwards it) and pulled to factory LOCALs with the profiles.
- QC app (v1.176.0, app 1.10.0): QC Inspection has a "Machine Stop" option per hour slot. QC picks a stop reason (+ optional remarks) and the slot is saved as filled with status "Machine Stop", so it no longer shows as missing. DPR QC popups and the job QC table show it as ⛔ Machine Stop with the reason.
- Users (v1.175.0): superadmin can change any user's login name from Edit User. Server checks superadmin, format and uniqueness; renaming yourself signs you out. Old records keep the old name.

### Changed
- NPD Tracker (v1.174.3): removed the Main Product / Child Mould column; child moulds show their number in the Sr column (e.g. 20.1, 20.2).

### Added
- NPD Tracker (v1.174.0): Factory column after Product Name (H.O / admin picks from the factory master, stored as `npd_products.factory`); Status column and status filter tiles restored; Product Code column moved before Product Name; Actual dispatch date now edited by W/H & Dispatch only (Planning removed). Excel export carries Factory.

### Changed
- NPD Tracker (v1.165.1): Main Product / Child Mould column (main row highlighted, child moulds under one merged cell); headers Product Name and Product Code / Mould Code.

### Added
- NPD Tracker (v1.165.0): a new product needs at least one child mould (add form has mould rows); Product code column for products and moulds; Colour details for trials (H.O, admin only) picked from a list; "Final mould received" Complete asks for and shows who received it; new stages Final sample approval from HO, OR - JR making in ERP by Warehouse (W/H), Launch date by H.O (date) and Post card making by H.O. Renamed: Final QC approved after testing, OR making in ERP by H.O. Excel export carries the new columns.

### Changed
- ERP Item / Variant / Party / Rate Master (v1.164.1) open inside masters.html in the same table format as the other ERP masters (pager, search, Cols); the separate erp_masters.html page is removed. Copy / Excel / Print / Export all show only with the Masters Print right (admins always), and the API refuses more than one screen page (500 rows) without it.

### Added
- Masters > ERP Item / Variant / Party / Rate Master (v1.164.0): read-only copies of the four ERP masters, pulled from Smart Ops (not the ERP) every 5 minutes on MAIN by changed rows only (cursor + 15-minute overlap, upsert by Smart Ops id). Paged search / sort, last synced + status, admin Sync now, Excel export of all rows. New tables via migration 017; needs SMARTOPS_URL / SMARTOPS_USER / SMARTOPS_PASS in the server .env (kept across deploys), otherwise the sync stays off.
- Quality > Setup STD vs Actual report (v1.163.0): STD vs actual cycle time, weight, cavity and runner weight from the QC app one-time setup, machine-wise in Compliance Summary order, with mould no./name, QC person from the Shift Team, "Not filled" rows, Excel export.
- QC Android app: STD cycle time and STD weight chips on Job Queue cards (v1.163.0).

### Fixed
- DPR Daily Report: Mould / Colour / Job change counts use one shared server rule (A>B>A counts 2, colour change inside an hour, Day/Night boundary) (v1.163.0).
- QC Android app: QC HOD approval remark shown on approved FPA (v1.163.0).

- JMS Chat Android app 3.5.2: a WhatsApp-style card on top of the chat list appears only while something stops messages from arriving with the app closed - notifications turned off, or the phone may stop the app in the background (battery optimisation, common on Xiaomi / Oppo / Vivo / Realme). One tap opens the right setting; "Check all" opens the full notification check in Profile; "Later" hides it for 3 days.

- JMS Chat notifications work more like WhatsApp (server v1.162.3, Android 3.5.2): reading a chat on another device (desktop or web) clears its notification on the phone; stacked messages in a notification are kept even after the app was closed or swiped away; when several chats have new messages they are bundled under one "JMS Chat" summary.

### Changed
- NPD Tracker (v1.162.2): Sales Co-ordinator can add NPD products and child moulds (Add Product, + Mould) but cannot change stages, status, remarks or files, or delete.

### Fixed
- JMS Chat profile photos missing in the Android app for anyone whose name has a space: the app put "First+Last" in the photo address, and "+" is a space only in query strings. The server (v1.162.1) now reads "+" in a name as a space, so photos show in today's app too; the Android app 3.5.1 encodes names correctly and shows your own photo in the bottom bar and the You tab.
- JMS Chat Android app 3.5.1: "Contact info" showed only a bare name for people with a space in their name (the same "+" problem made the profile request fail); it now shows the full WhatsApp-style info like the desktop app. Tapping a chat's photo in the list opens its contact / group info.

### Added
- JMS Chat Android app 3.5.0: the WhatsApp-style floating bottom bar (Chats with unread count, Calls, Starred, You) and a "You" tab with profile, Starred messages, My tasks, Approvals, Chat folders, My devices and Sign out - like the web / iPhone app.
- JMS Chat phone app (v1.161.0): a floating bottom bar like WhatsApp on iPhone - Chats (unread count), Starred, Tasks, Approvals (if you have any) and You (your photo). It hides while a chat is open. The new "You" page shows your photo, name and about, with Starred messages, My tasks, Approvals, Linked devices, Profile, Notifications and sound, App lock, Appearance (System / Dark / Light), Install app and Sign out. The header no longer repeats those buttons on phones.

### Added
- JMS Chat desktop (v1.160.1): hovering a message shows the ▾ options arrow (no need to know right-click) and a ☺ react button beside it, like WhatsApp Desktop. The react button opens a bar of quick reactions with "+" for more; the options menu has a "React" entry too.

### Changed
- JMS Chat (v1.160.0): no more automatic groups - the factory "All staff" and line / department groups are no longer created or kept in sync (CHAT_AUTO_GROUPS=1 turns it back on; existing groups stay as they are). Only admins and superadmins can create groups: the "New group" button is shown only to them and the server refuses others.

### Fixed
- JMS Chat welcome (v1.159.1): people got the welcome several times, because the factory (LOCAL) servers also ran the welcome job (the server type is known only after start-up). The job now checks the server type on every run. The welcome is now a direct chat from "JMS ✓" (no group). Only the welcome viewers (CHAT_WELCOME_VIEWERS, default "Sanjay,Hitesh Joshi,admin,Earth Patel", exact usernames) are in these chats to read them and answer replies; other superadmins are not. Existing copies are tidied: each person keeps one chat (the oldest, turned into the direct chat) and everyone leaves the extra copies, so they vanish from every chat list.

### Added
- JMS Chat welcome (v1.159.0): every active user gets one welcome message from the verified "JMS ✓" sender ("🙏 Namaste <name>! Welcome to JMS Chat ... reply here and the JMS Team will help you"). Existing users are greeted once after this release (25 per minute); new users within a minute of being created / approved. It opens a "JMS Team · <name>" group with the person and the superadmins (archived for the superadmins), so replies reach the JMS Team. chat_welcome remembers who was greeted.

### Changed
- JMS Chat (v1.158.1): JMS Bot no longer posts "Escalated" reminders (or pushes) into groups; new team groups get no automated note. Deleted messages are no longer shown in chats.

### Fixed
- JMS Chat voice calls need a microphone: the caller's microphone is checked before a call is placed (clear message if none / blocked); a device without one declines an incoming call at once instead of ringing; if the microphone fails on answer the caller is told (declined) instead of waiting on "Connecting...".

### Added
- JMS Chat (v1.158.0): WhatsApp-style message menu - right-click (desktop) or the arrow: Reply, Reply privately and Message <person> (groups), Star, Pin, Forward, Copy, Info / Edit (own), Make task, ticket, translate, Delete, Select messages. On the desktop app it opens as a compact popover beside the message. "Select messages" picks several messages to copy, star, forward or delete together. Group admins can now delete anyone's message in their group; it then reads "This message was deleted by admin <name>". The desktop / home-screen app updates itself to a new release (checked every 10 minutes, applied when nobody is typing). People with no JMS app access (chat sign-ups) land on the chat app instead of the JMS home page.

### Fixed
- JMS Chat app: Esc no longer leaves a blank screen (it clears the search, closes the open chat or ends message selection). Opening a new chat from a person found in search no longer says "You are no longer in that group".

### Added
- JMS Chat (v1.157.0): superadmins get "Clear all messages" in Group info - deletes every message in the group for everyone (after a confirm), notes it in the group and records it in the chat audit log. Superadmins could already delete any single message.

### Changed
- JMS Chat "<Factory> – All staff" groups get no automated messages any more (v1.156.1): no QC hold / release or machine stop / restart alerts, no shift summaries and no welcome note. The groups and their members are still kept in sync.

### Added
- JMS Chat desktop app (chat_app.html, v1.156.0): on wide windows a WhatsApp-Desktop-style layout - left icon rail (Chats, Starred, My tasks, Approvals, New chat, New group, Install app, Dark theme, App lock, Shortcuts, Sign out), a roomier chat list with search icon and selected / hover states, light chat headers, a patterned chat background, wider bubbles and a welcome pane with shortcuts. Every chat button uses Bootstrap line icons instead of emoji (phone too). Dark theme (Ctrl+Shift+D, remembered). App lock: a 4-6 digit PIN kept on this device (salted SHA-256), asked when the app opens and after 1 / 5 / 15 / 30 / 60 minutes idle or hidden; Ctrl+L locks; "Forgot PIN" signs out. Shortcuts: Ctrl+K search, Ctrl+Alt+N new chat, Ctrl+Shift+N new group, Alt+Up/Down previous / next chat, Esc closes the chat, Ctrl+/ list. "Install as a desktop app" in Chrome / Edge; unread count on the taskbar / dock badge.

### Fixed
- JMS Chat app opening slowly with a spinner on every refresh: the chat code was only fetched after a separate /api/version request, and nothing was drawn until /api/chat/me and /api/chat/conversations had both answered. The app now loads the chat code at once (re-checking the version alongside and reloading once after a release), draws the last-known chat list from this device immediately and shows each chat's recent messages from this device while the newest are fetched (cache: 300 chats, 40 messages for 15 chats, per user, cleared on sign out). Offline at start, the saved chats stay on screen and the app retries.

### Changed
- NPD Tracker (v1.155.1): Moulding Manager also edits the Production column (Mass production - printing / tufting); Dispatch Manager edits the W/H columns (Finish goods receiving, Actual dispatch date).

### Added
- JMS Chat sign-up in the Android app (app 3.4.0, v1.155.1): the sign-in screen opens on "Join JMS Chat" the first time (name, mobile, designation, department, HOD name); a sent request shows a waiting screen that asks GET /api/chat-app/signup/status every 15 s; once approved it shows "You're approved! Your username is …" and sets the first password (POST /api/chat-app/set-password with the phone's request token, or the request's mobile number on another phone), then opens the chat; a rejected request is forgotten and the form shows again. Sign-in also asks for a first password when the server answers set_password. The web menu has "JMS Chat · Users" (chat_users.html) as a sub-menu under User Management for admins and superadmins. No server API changes.

### Added
- JMS Chat sign-up (v1.155.0): new src/modules/chat/chatSignup.js (MAIN only). The chat app (chat_app.html) opens on a "Join JMS Chat" form the first time on a phone: name, mobile, designation, department and HOD name. POST /api/chat-app/signup stores the request in chat_signups (only a hash of the phone's request token; one waiting request per mobile; 40 requests / hour per address). Admins and superadmins get a live "New sign-up request" toast and a "🙋 N sign-up requests waiting · Review" bar in the chat list; GET /api/chat/signups, POST /api/chat/signups/:id/approve (username editable, defaults to the name or name + last 4 of the mobile; optional factory) and /reject. Approve creates a users row with role chat_user, no password and no JMS permissions (About line = designation · department). The app checks GET /api/chat-app/signup/status every 15 s while waiting, then shows "You're approved! Your username is …" and asks for a password; POST /api/chat-app/set-password needs the request token from that phone or the request's mobile number, then signs in. /api/chat-app/login answers set_password for such an account until the password is set. Rejected requests are quietly forgotten by the app. /api/chat/me also returns isAdmin. New page chat_users.html ("JMS Chat Users & Requests" button on User Management; admins and superadmins): sign-up requests filtered by pending / approved / rejected with who decided and when, approve / reject there too; People with online / last seen, where they use chat (Android app, Mac app, iPhone, browser), last device and IP, and how they joined (sign-up approved by whom and when); Devices with first used, signed in, last seen, IP and sign out / block / approve. Backed by new GET /api/chat/admin/people. The Mac app's sign-ins are now recorded as platform mac-app instead of android-app. Rollback: redeploy 1.154.3; the chat_signups table and chat_user accounts can stay.

### Fixed
- JMS Chat on phones: the chat list only filled about 80% of the screen width (a desktop rule .jc-app .jc-side{min-width:320px} beat the phone rule); it fills the screen again.

### Fixed
- Planning Board machine cards (v1.161.1): flipped Machines-view cards now compute Balance and Done % as plan qty − DPR produced (same as Master Plan / View full details), instead of the stored plan_board.bal_qty that only updates on plan edit.
- NPD Tracker (v1.154.3): Purchase users can now edit the Purchase column ("Packing material follow up & receiving"). Any role whose code or name contains "purchase" gets it.

### Added
- JMS Chat phase E (v1.162.0): group voice calls (up to 8, WebRTC mesh, Join notification, call line in the group) and push-to-talk walkie-talkie clips that play by themselves; Android app 3.4.0. Needs TURN for mobile↔mobile on cellular.
- Compliance job flow (v1.154.2): GET /api/shifting/job-flow plus flow strips on every Compliance Summary machine cell and DPR job popup. Existing qc_verifications sync_id replication on MAIN is preserved.
- NPD Tracker (npd.html, v1.154.0): stage editing by role (Admin / Superadmin all columns; Tool Room, Moulding, Planning, QC and Packing roles only their own columns), only Superadmin deletes, child moulds under each product with the same columns, completion date shown on Complete stages, and a mandatory remark on every stage change.
- Page smoke test (v1.153.4): new BACKEND/scripts/smoke-pages.js opens every PUBLIC/*.html page in a real browser (playwright-core, or the copy bundled with the global @playwright/cli) and reports JS errors, console errors, failed / 4xx-5xx same-origin requests and login redirects; read-only, exit code 1 on any FAIL. Options --base, --state (logged-in storage state), --only, --shots.

### Fixed
- Purchase > Vendors (purchase_vendors.html, v1.153.4): the page's whole script failed to parse ("Invalid or unexpected token") because the vendor-login alert had real line breaks inside a quoted string, so nothing on the page worked; it now uses \n escapes.
- Raw Material Jobwise (raw_material_jobwise.html, v1.153.4): every call went to /api/api/rm/... (404 "API route not found") because api.request already adds /api; the five calls now pass /rm/... .
- Barcode Printer (barcode_printer.html, v1.153.4): Bootstrap 5.3.0 CSS and JsBarcode 3.11.5 were referenced under /assets/vendor/jsdelivr/.../dist/ but never committed (the root .gitignore drops every dist/ folder; 404 served as HTML), so the page had no styling and could not draw barcodes; both files are now vendored outside dist/ (bootstrap@5.3.0/bootstrap.min.css, jsbarcode@3.11.5/JsBarcode.all.min.js).
- DPR Daily Report (dpr_daily_report.html, v1.153.4): the chartjs-plugin-datalabels vendor file had no .js extension and was served as application/octet-stream, which the browser refused to run; moved to chartjs-plugin-datalabels@2.0.0/chartjs-plugin-datalabels.min.js.
- Job Summary (job_summary.html, v1.153.4): the order search box and mould list called /api/planning/element-view and /details, which never existed (404). New routes in registerLegacyRoutes.js: GET /api/planning/element-view (order numbers from mould_planning_summary + plan_board, factory-scoped, max 5000) and GET /api/planning/element-view/details?or_jr_no= (that order's moulds). Read-only.

- JMS Chat phase D (v1.151.0): new src/modules/chat/chatSecure.js - chat_conv_settings (disappear_seconds, protected; PUT /api/chat/conversations/:id/security; one-worker purge every minute of messages sent since it was turned on), protected chats block download / forward server-side and set FLAG_SECURE in the app, chat_devices (chat-app login registers a device; JWT did claim; auth.js setChatTokenCheck refuses signed-out / blocked devices; GET /api/chat/devices, POST /:id/signout, /signout-others incl. old tokens via chat_signout; admin GET/POST /api/chat/admin/devices, superadmin PUT /api/chat/admin/device-approval = CHAT_DEVICE_APPROVAL), FCM tokens tied to the device and dropped on sign-out, chat_folders (GET/POST/PUT/DELETE /api/chat/folders). Web widget v=12 + app 3.3.0.
- JMS Chat phase C (v1.150.0): line/department groups, @team mentions, shift handover, check-in, translation, voice-to-text (app 3.2.0)
- JMS Chat phase B (v1.149.0): new src/modules/chat/chatBot.js - POST /api/chat/command (/dpr, /job, /order, /help; answer posted by 'JMS Bot', meta.bot), POST /api/chat/maintenance (same maintenance_tickets row, number and manager notifications via app.locals.jmsMaintenance set in the legacy module; status changes posted back to the chat by a one-worker job), GET /api/chat/approvals and POST /api/chat/approvals/:id/action (the existing job-card approval route called internally with a session for that user; only global-access or admin users), POST /api/chat/messages/:id/ack (chat_alert_acks), escalation of unacknowledged JMS Alerts holds / stops (meta.alert) to factory managers after 30 min and superadmins after 60 min, shift summary to each factory group at 08:05 / 20:05 IST. Messages carry bot and alert (acked_by, escalated). Web and app 3.1.0: '/' commands from the message box, ✋ I'm on it, Raise maintenance ticket, ✅ Approvals list.
- JMS Chat phase A (v1.148.0): new src/modules/chat/chatWork.js - polls (meta.poll, chat_poll_votes, POST /api/chat/messages/:id/vote, tallies in decorate), pinned messages (chat_pins, max 3, group admins / superadmin; GET /api/chat/conversations/:id/pins, POST|DELETE /api/chat/messages/:id/pin), tasks (chat_todos; POST /api/chat/todos, GET, POST /:id/done; system lines in the chat; push to the assignee; reminders every 4 h once due), scheduled messages (chat_scheduled; POST/GET/DELETE /api/chat/scheduled; sent by a one-worker job every 30 s), quiet hours (chat_user_settings, GET/PUT /api/chat/settings, IST). POST /api/chat/messages takes urgent / announcement (group admins) / poll into chat_messages.meta; messages carry urgent, announcement, scheduled, poll. Push: urgent passes mute and quiet hours and is titled '⚠ URGENT'; quiet hours drop pushes except @mentions. Web: ➕ menu (Poll, Announcement, Urgent, Schedule), poll cards, 📢 / ⚠ bubbles, pinned bar, Make task / Pin in the message menu, 📋 My tasks, 🌙 quiet hours. App 3.0.0: the same, urgent notification channel with alarm sound.
- JMS Chat look (v1.147.0): app 2.9.0 - dotted chat wallpaper drawn in code (chatWallpaper), softer raised bubbles with a hairline edge, slide/fade screen transitions, animated typing dots in the chat header, calmer typography; web full-window chat - teal gradient header bars, dotted chat background, softer bubble shadows, rounded search and message box, hover states, thin scrollbars (rules scoped to .jc-app, so the floating widget on other pages is unchanged); widget cache key v=11. No server changes.
- Planning > Create Plan > Colour Wise Mould Plan (v1.145.0): lists every mould of the family instead of hiding used ones; each used mould is badged Running on <machine> / Already Planned / In Queue / Dropped (active plans of the selected order matched by mould code). No API changes.

### Fixed
- Planning contrast (v1.153.4): planning.html `.btn.primary` now sets white text (it inherited the dark page colour) on #2563eb to #1d4ed8; Confirm button #3b82f6 to #2563eb; Complete Production Plan white on #15803d; text #94a3b8 to #5b6b80, #16a34a to #15803d, #0284c7 to #0369a1 (icons unchanged). All pairs pass WCAG AA 4.5:1.
- JMS Chat (v1.149.1): chatBot.runCommand parses '/cmd arg' without a backtracking regex and on a 200-character cap (CodeQL js/polynomial-redos, high, introduced in v1.149.0).
- JMS Chat on iPhone (chat_app.html): the screen shook / flashed when tapping the message box - the keyboard handler moved the chat and scrolled the page back on every scroll event, fighting Safari's own pan; it now follows the visible area once per animation frame and never scrolls the page. WhatsApp-style phone look in the app: green top bars with white icons, larger chat rows with avatars and dividers, rounded search, beige chat background, larger bubbles, rounded message box with round attach / send buttons; long-press a message opens its menu as a bottom sheet (own messages) or replies (others); no grey tap flash. No API changes.

### Fixed
- JMS Chat on iPhone (chat_app.html, Safari / Add to Home Screen): the login page's bare button / input / label styles leaked into the chat, so every chat button became full-width with big padding (broken headers, conversation pushed sideways); they are now scoped to the login form. The chat widget is loaded with the server version (/api/version) instead of a fixed ?v=1.133.0, which the service worker kept serving from cache, so home-screen apps ran an old chat; sw.js CACHE_VERSION bumped to drop it. The chat now follows the visible area (visualViewport) so the message box stays above the iPhone keyboard, keeps clear of the home indicator (safe-area insets), and fields are 16 px so Safari no longer zooms in. Status bar no longer translucent over the page; Safari shows an "Add to Home Screen" hint and the home-screen app a "Turn on notifications" button; a tapped push notification on iPhone opens the chat app instead of full JMS; the manifest lists real 192 / 512 / maskable icons. No API changes.

### Added
- JMS Chat app 2.8.0 (v1.143.0): app lock - AppLock (salted PBKDF2 hash of a 4-digit passcode, per phone), locks on cold start and when the app was in the background longer than the chosen time (default 1 minute; Immediately / 1 / 5 / 30 minutes), full-screen passcode pad over everything with fingerprint unlock (androidx.biometric, MainActivity is now a FragmentActivity), Profile > App lock (on / off, change passcode, auto-lock time, fingerprint), 'Forgot passcode? Sign out' and sign-out clears the lock. No server changes.
- JMS Chat (v1.142.0): superadmins are treated as admin of every group in groupFor (rename, add, remove, make / remove admin) even when not a member, and may delete any message (DELETE /api/chat/messages/:id; editing stays the author's own). New POST /api/chat/groups/:id/members/:username/admin { admin } for group admins and superadmins (system line in the group). Web: group info opens for superadmins on any group (also from All chats), ★ / ☆ make / remove admin, 'Delete for everyone (superadmin)' on others' messages, ⬇ Download under photos, videos, voice notes and PDFs (?download=1). App 2.7.0: Session.isSuperadmin from /api/chat/me; superadmin group tools and delete; Make / Remove group admin; ⬇ Download under photos, videos and voice notes.
- JMS Chat web parity (v1.141.0): JMS menu entry 'JMS Chat' (MENU_CONFIG, opens chat_app.html full window; with a JMS session no chat login is needed and ⌂ goes back to JMS). chat-widget.js: profile photos in avatars, last seen in the header, All / Unread / Groups chips, Archived section and right-click Pin / Archive, ⭐ starred view, message menu on every message with a reaction bar, Forward (up to 5 chats), Star, Info (read / delivered with times), reaction chips, 'Forwarded' label, and browser voice calls (WebRTC with the same /api/chat/calls set-up, ringing overlay, mute, hang up) shown for direct chats on MAIN. chatCalls.js tells an open web page about incoming / ended calls through the live stream (pg_notify t='call'). Wider list pane in full window; widget cache key v=10.
- JMS Chat for Mac: new mac_chat/ - a native SwiftUI macOS app (macOS 13+, universal Apple silicon + Intel), the twin of android_chat/. Same chat-only sign-in and Bearer token (kept in the Keychain), chat list with unread / pin / archive / mute / filters, conversations with ticks, replies, reactions, star, forward, info, edit / delete, typing, last seen, live updates over /api/chat/stream, photos and files by 📎 / drag and drop / paste (max 10 MB), link cards with work status, new chat / group, group admin, profile photo and About, starred messages, macOS notifications with Reply / Mark as read and a Dock unread badge. Built into an ad-hoc signed .dmg by .github/workflows/mac-chat-app.yml (macOS runner). No server changes; voice calls stay Android-only for now.

### Fixed
- Deploy (v1.136.3): the 21-Oct production deploy stopped with "no running db container found" because the FCM_SERVICE_ACCOUNT secret was the raw (multi-line) Firebase JSON, which broke .env so docker compose could not read it. scripts/vps-safe-deploy.sh now normalises the push keys before writing .env (normalize_push_keys): raw JSON is base64-encoded (chatFcm.js reads JSON or base64), wrapped base64 is joined, a lone "{" left in a broken .env is dropped with a warning, and VAPID keys lose line breaks. Rollback: revert the script; set the secret as one-line base64.

### Fixed
- JMS Chat push (v1.136.2): scripts/vps-safe-deploy.sh rewrote .env from a fixed list on every deploy, so FCM_SERVICE_ACCOUNT (and the VAPID Web Push keys) added on the VPS were dropped by the next deploy and push never reached phones. The deploy now writes FCM_SERVICE_ACCOUNT / VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT, taken from GitHub secrets of the same names (publish-v1-app.yml, deploy-vps-docker-isolated.yml) or, when a secret is empty, kept from the current .env. FCM pushes carry the recipient's total unread (app badge); collapse_key dropped so no message is folded away. New GET /api/chat/fcm/status and POST /api/chat/fcm/test; startup logs whether app push is ON. Android app 2.2.0: Profile > Notifications checklist (app built with push, server push, phone registered, permission, battery exemption) with fix buttons and Send test notification; badge icon on message notifications; notifications cleared when nothing is unread.

### Added
- JMS Chat app 2.6.0 (v1.140.0): smaller APK (arm64-v8a + armeabi-v7a only; the x86 emulator builds of WebRTC/Media3 are dropped), core-splashscreen start-up screen, redesigned login (logo, icons, remembered last username, clearer errors, version), bottom tabs Chats / Calls with an unread-chats badge, call log from GET /api/chat/calls (in / out / missed, duration, tap to call back), All / Unread / Groups filter chips, swipe right to reply, jump-to-latest button with a new-message count, links and phone numbers in messages open the browser / dialler. No server changes.
- JMS Chat voice calls (v1.139.0): new src/modules/chat/chatCalls.js (MAIN only) - chat_calls (ringing / accepted / ended / declined / missed, 45 s ring timeout, busy check) and chat_call_signals (WebRTC offer / answer / ICE, read by polling GET /api/chat/calls/:id/signals?after=, so it works across PM2 workers and for a callee whose app was closed); POST /api/chat/calls, /:id/accept|decline|end|signal, GET /:id, GET /api/chat/calls (log); FCM data pushes 'call' (wakes the callee) and 'call_end'; ICE = Google STUN plus TURN with coturn REST credentials when TURN_URLS and TURN_SECRET are set; each call leaves a system line in the direct chat (duration, missed, declined). Android app 2.5.0: io.getstream stream-webrtc-android audio calls (CallEngine), full-screen CallActivity over the lock screen with answer / decline / mute / speaker / timer, insistent ringing notification with Answer / Decline, microphone foreground service with Hang up, 📞 in direct-chat headers.
- JMS Chat media (v1.138.0): attachmentType accepts MP4 with a video track as kind 'video' (video/mp4, same 10 MB limit, since factory LOCAL sync is capped at 10 MB); '🎥 Video' labels in push, bell, previews and the web widget, which plays videos inline and lets you pick video/mp4. Android app 2.4.0: 📎 opens Gallery / Camera / Document; Gallery picks up to 10 photos and videos (PickMultipleVisualMedia), photos shrunk as before, videos compressed to 480p H.264 ~1 Mbit/s with Media3 Transformer before upload (refused if still over 10 MB), video tile with play button and a full-screen ExoPlayer that streams with the chat session header.
- JMS Chat phase 7 (v1.137.0): new src/modules/chat/chatExtras.js - chat_reactions (one emoji per person per message, POST /api/chat/messages/:id/react, live 'reaction' events via pg_notify), chat_stars (POST /api/chat/messages/:id/star, GET /api/chat/starred), chat_user_prefs (POST /api/chat/conversations/:id/pin|archive; max 3 pinned; conversations carry pinned/archived and pinned sort first), GET /api/chat/messages/:id/info (read / delivered / pending with times), POST /api/chat/forward (text, links and files copied into up to 5 chats, meta.forwarded). Messages carry reactions, starred and forwarded; /api/chat/search takes ?conversation=. New src/modules/chat/chatAuto.js (MAIN, one worker by advisory lock, CHAT_AUTO_GROUPS=0 to switch off): one '<Factory> – All staff' group per active factory kept equal to the factory's active users every 10 min (superadmins as admins), and every minute new QC holds, QC releases, machine stops and restarts are posted there by 'JMS Alerts' (first run only records the position). Extras tables are not synced to LOCAL; auto groups and alert messages are (normal chat tables). Android app 2.3.0: reaction bar and chips, forward sheet, star, message info, link cards with Start work / Mark done, search in chat, starred screen, pin / archive with an Archived section, group admin (rename, add, remove, leave).
- JMS Chat profiles, presence and media (v1.136.0): new src/modules/chat/chatProfiles.js - chat_profiles (About line, profile photo sniffed as an image, max 5 MB, stored under the private chat upload folder avatars/) with GET/PUT /api/chat/profile, GET /api/chat/profile/:username, POST/DELETE /api/chat/profile/photo and GET /api/chat/avatars/:username; chat_presence.last_seen_at touched when a live stream opens, on its 20 s heartbeat and when it closes, so online = a stream on this worker OR a touch in the last 50 s (works across PM2 workers); /api/chat/users, /api/chat/conversations (peer, photo_v, last_seen_at) and message member_roles carry photo and last seen. FCM sends to all devices in parallel. attachmentType accepts phone voice notes recorded as plain MP4 when every track handler is a sound track (any video track is refused). Android app 2.1.0: profile screen (photo from camera or gallery, About, sign out), photos in avatars everywhere, last seen in chat headers, contact and group info screens, camera button, hold-to-record voice notes (Opus/Ogg on Android 10+, AAC/MP4 before) with a player, edit (15 min) and delete for everyone, mute 8 h / 1 week / always, photos shrunk to 1600 px JPEG before sending, sender photo on notifications. Profiles and presence are not synced to factory LOCAL servers. Rollback: redeploy the previous version; the two new tables can stay.
- JMS Chat native Android app (v1.134.0): android_chat/ rewritten from a WebView into a native Kotlin/Compose app (login, chat list with unread badges and search, conversations with WhatsApp-style bubbles, date chips, read ticks, replies, photos (Coil, Bearer auth) and files (DownloadManager), retry of failed sends, typing, new chat and new group, live updates over /api/chat/stream). Push: Firebase Cloud Messaging, initialised from BuildConfig (FCM_APP_ID / FCM_API_KEY / FCM_PROJECT_ID / FCM_SENDER_ID CI secrets; no google-services.json); data-only messages from the new src/modules/chat/chatFcm.js (HTTP v1, service-account key from FCM_SERVICE_ACCOUNT env, MAIN only, empty = off; tokens in chat_fcm_devices via POST /api/chat/fcm/register|unregister, dead tokens deleted); chatNotify sends each new message to Web Push and FCM (same mute / @mention rules); MessagingStyle notifications per chat with Reply and Mark as read. Self-update: new app=chat feed (/qc-app/chat/) on /api/qc-app/publish; the workflow auto-publishes on main once MAIN runs >= 1.134.0. /api/chat-app/login now also returns the token for the native Bearer header. Rollback: redeploy 1.133.0; chat_fcm_devices can stay.
- JMS Chat app (v1.133.0): everyone talks on MAIN. New chat-only sign-in POST /api/chat-app/login (src/modules/chat/chatAppAuth.js) for any active user: no MAIN geofence, no global access, same lockout. It issues a `typ: chat` session (cookie jms_chat_session) that auth.js accepts ONLY on /api/chat/*; everywhere else it counts as no session, so full JMS on MAIN stays global-only. New chat_app.html (full-screen chat, login, iPhone Add to Home Screen via chat-app.webmanifest); chat-widget.js app mode (always open, no floating buttons, ✕ = Sign out). New Android app android_chat/ (WebView of chat_app.html on https://jmsocean.cloud, file picker, downloads, Back, unread notifications every 15 min while closed) built by .github/workflows/android-chat-apk.yml.
- QC Hold release flow (v1.132.0): only Moulding Manager / Moulding Ass. Manager (and admin/superadmin) can Release a QC hold. A released hold then waits for Quality to Verify or Not verify; Not verified puts it back ON HOLD for Moulding with the QC reason. New "QC verify" filter and KPI on the Hold tab, verify columns in the Excel, new POST /api/qc/holds/:id/verify; release now checks the user's role on the server.
- Planning order popup (v1.131.0): completed plans now show their JC number (plan_board.job_card_no, else label print log by plan, else OR-JR report) with JC date, plan window, actual DPR run dates, rejects and planner; the JC opens the drill-down. /api/planning/orders/:orderNo/history returns the extra fields.

### Fixed
- DPR quick-action auto-fill (v1.132.1): with no single factory selected, /api/dpr/auto-fill-ongoing carried every unit's Mould Change / Maintenance hours forward but saved the fill-in rows as factory 1, so another unit's plan code landed on an unrelated factory-1 plan (e.g. Linea Dark Grey 0-qty rows under PLN-2627-7029). Fill-in rows now keep the factory of the entry they continue. Shifting availability (Manual Entry popup, machine board, manual shift check) also ignores DPR rows whose order differs from the plan's order.
- Shifting Manual Entry (v1.131.2): colour-wise Plan / Balance showed "—" because plan colour_details store the colour as `colourName`, which buildShiftColourSummary did not read (it fell back to item-code short names). It now reads colourName / colour_name / colorName, and planned colours not yet produced are listed too.
- Shifting Manual Entry (v1.131.1): the job popup now shows plan-wise quantities — a Plan vs Produced bar (balance to produce / excess), Plan and Balance columns per colour with a Total row, and the plan qty on each job tab. /api/shifting/machine-board jobs carry plan_qty.
- Chat (v1.130.2): a shared link opened the page with ?jmsChatTarget=<id> and the parameter stayed in the address bar, so every refresh showed the "Shared by …" banner again. The widget now removes it with history.replaceState once the link is handled (after any factory-switch reload); the page's own query and hash are kept. package-lock.json root version brought in line (was 1.126.0).

### Changed
- Joy AI (v1.130.1): the Joy AI chat box is temporarily hidden on every page (JOY_AI_ENABLED = false at the top of BACKEND/PUBLIC/assets/ai-chat.js). Set it back to true to restore it.

### Added
- Chat (v1.130.0): Share to chat and replies (src/modules/chat/chatShare.js). A 🔗 button next to the chat button (and right-click / long-press on rows, cards and tiles; Shift+right-click keeps the browser menu) enters mark mode: click the problem or share the whole page. The link records the page URL (same-origin relative only: no absolute, protocol-relative, javascript: or /api/ links; checked on the server), page title, active factory, a locator (id / data-* keys / CSS path / text / codes like M-07) and an excerpt. The compose sheet picks people and groups (POST /api/chat/share, up to 20 targets), a note and Normal/Urgent priority; it sends kind=link messages with chat_messages.meta. Link cards show page, factory, excerpt, status (Open / In progress / Done) and Urgent. Opening one switches factory on the main site when the user may see it (localStorage factory scope; denied or other-factory-server cases are explained), keeps the chat open, finds the marked element even if the page loads its data late, highlights it with a pulse and shows a banner with Start work / Mark done (POST /api/chat/tasks/:id, which posts a system line replying to the shared message). Status lives in chat_tasks (sync_id derived from the message, last write wins), replicated by the chat sync and pushed live as task events. Replies: reply_to_sync_id on text and file messages (must be in the same chat), quoted block in bubbles (tap to jump and flash, "Original message deleted"), ↩ on hover, Reply in the menu, swipe right on touch; a reply to your message notifies you even in a muted chat (bell, push and pop-up). Search also matches shared page titles; retention empties link meta; exports show shared links. Screenshots of the marked area are not included (no capture library in the app). Image viewer: tapping a chat photo opens it full screen over a dark backdrop (closes on backdrop click/tap, Esc, ✕ or the phone Back button via a pushed history entry); zoom 1x-5x with wheel, pinch, + / - / fit buttons and double-click/double-tap (fit <-> 2.5x); drag to pan when zoomed (a click that ends a drag, pinch or swipe never closes); header with sender, time and download; arrows / swipe / keyboard step through the chat's photos; spinner while loading; focus kept inside the viewer and returned on close.

### Added
- Chat (v1.129.0): JMS Chat, phase 6 - hardening and rollout. Kill switch and staged rollout (src/modules/chat/chatGate.js): CHAT_ENABLED (off = widget hidden, every /api/chat/* answers 404 CHAT_DISABLED, open streams close at the next heartbeat) and CHAT_FACTORIES ("all" or factory ids; users whose home or assigned factory is listed, everyone on a listed factory LOCAL; superadmins always, to test). Set in Settings > Chat (GET/PUT /api/admin/chat-settings, superadmin, MAIN only, audit-logged); env CHAT_ENABLED / CHAT_FACTORIES (passed in docker-compose.vps-v1-isolated.yml) override it; factory LOCALs follow MAIN through the chat sync pull. Load-test script BACKEND/scripts/chat-load-test.js (forked workers, SSE users, steady send rate, refuses port 5432). Live events keep working when a worker loses its LISTEN connection: a 2-second polling fallback from the last id snapshot, without duplicates.
### Changed
- Chat (v1.129.0): unread count reads chat by chat through the (conversation_sync_id, server_ts) index instead of scanning every message (54 ms -> 1 ms at 300k messages); superadmin list cached for 30 s for live events; no attachment lookup for text messages; superadmin copies of messages only refresh the open All-chats list (at most every 3 s) and log list_all at most once per 10 minutes. At 200 users / 1,000 messages a minute on 2 workers with 300k messages of history: send p95 949 ms -> 21 ms, pool queue peak 66 -> 4.
- nginx (v1.129.0): SSE locations for /api/chat/stream and /api/events (no buffering or gzip, 1 h timeouts, HTTP/1.1 keepalive); vps-blue-green.conf duplicate timeouts removed and client IP headers repeated in location /. Production uses Traefik, which does not buffer SSE.

### Added
- Chat (v1.128.0): JMS Chat, phase 5 - superadmin console and retention (src/modules/chat/chatAdmin.js). chat_admin.html (menu "Chat Console", superadmins only; every /api/chat/admin/* route checks superadmin): filter chats by person, site (main / factory, from the message factory_id), date range (IST days) and text; open any chat read-only with system lines; banner says views are logged. Export one chat or a filtered range to Excel or CSV (GET /api/chat/admin/export; text cells only, CSV formula cells made text, max 100,000 messages, a filter is required). Audit log viewer: chat_audit_views (new details JSONB with filters / row counts) for console views, searches, exports, file opens, the chat-panel superadmin views and retention changes. First-open notice in the chat panel: "Messages may be reviewed by administrators". Retention: server_config CHAT_RETENTION_DAYS (default 730, 30-3650, set in settings.html, MAIN only); a daily job on MAIN (one worker, advisory lock) soft-purges messages older than that (body emptied, purged_at set, row kept), which replicates to every LOCAL through the chat sync; each server then deletes its own copies of purged attachment files (file_removed_at, local bookkeeping); old CHAT bell lines are emptied. Purged messages show as "Removed after the retention period", cannot be edited, and their files return 410. Rollback: redeploy v1.127.0; columns and the setting can stay (purged text cannot be restored).

### Added
- Chat (v1.127.0): JMS Chat, phase 4 - notifications (src/modules/chat/chatNotify.js). Bell: trigger chat_message_notify keeps ONE row per user and chat in notifications (type CHAT, newest message, link /index.html?chat=<id>), flipped back to unread by each new message and marked read by POST /api/chat/read; its sync_id comes from user + chat, so MAIN and LOCAL copies are one row in the general sync. Mute: POST /api/chat/conversations/:id/mute (8h / 1w / always / off) on chat_members.muted_until (syncs with the chat); a muted chat makes no bell row, push, pop-up or sound unless the message @mentions you or says @all / @everyone (chat_mentions(), whole word). Web Push for closed tabs with web-push + VAPID, MAIN only (factory LOCALs are plain HTTP): keys from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT (env only, passed in docker-compose.vps-v1-isolated.yml, documented in env.vps-v1.example; empty = push off); subscriptions in chat_push_subscriptions (MAIN-local, expired ones dropped on 404/410); one worker sends (advisory lock), so a message is pushed once, including messages synced in from a factory. Service worker: PUBLIC/sw-chat.js (push + notification click), imported by the existing /sw.js since one scope can hold one worker. Widget: 🔔 menu (turn on desktop notifications, sound on/off), mute menu, 🔕 in the chat list, @ autocomplete and highlighted mentions in groups, background-tab pop-ups (one per chat via tag), ?chat=<id> opens that chat. Rollback: redeploy v1.126.0; the new column, table and trigger can stay (drop trigger trg_chat_messages_bell to stop bell rows).
### Security
- Notifications page (v1.127.0): title, message, type and sender were inserted as HTML, so a notification carrying markup (now possible from chat text) could run script. They are escaped now.

### Added
- Chat (v1.126.0): JMS Chat, phase 3 - chat replicates between MAIN and every factory LOCAL in seconds (src/modules/chat/chatSync.js), separate from the 5-minute general sync. Every chat row carries sync_seq (one sequence, stamped by trigger) as a cursor that never ties or goes back; one LOCAL worker (advisory lock) pushes its changes to MAIN at once after a local write and pulls MAIN changes every 3 s (POST /api/sync/chat/push, GET /api/sync/chat/pull, sync key). Rows applied from MAIN get no sync_seq, so nothing echoes back. Upserts by sync_id: newer updated_at wins; last_read_at / last_message_at only move forward; receipt times keep the first value. Direct chats, members and receipts get a sync_id derived from their natural key so two servers creating the same chat agree; a one-time migration (chat_sync_state ids_v1) rewrites phase 1/2 rows, and a clash on the natural key adopts the incoming id. Attachment files: the LOCAL that received one pushes it to MAIN (POST /api/sync/chat/file, retried each cycle, tracked in chat_file_pushed); a server missing a file fetches it from MAIN when it is opened (else a 503 "still on its way"). Typing and online dots stay per server. Rollback: redeploy v1.125.0; the extra columns, triggers and tables can stay (the triggers only stamp sync_seq and send NOTIFY).
### Fixed
- Chat (v1.126.0): with PM2 in cluster mode, a live chat event only reached users whose stream sat on the same worker that handled the write. Live events now go through PostgreSQL NOTIFY (trigger chat_notify), and every worker relays them to its own streams, for local writes and synced rows alike. Chat schema creation is serialised with an advisory lock, so workers starting together no longer collide on CREATE EXTENSION / CREATE TABLE.

### Added
- Chat (v1.125.0): JMS Chat, phase 2. Group chats (create with the 👥 button, rename by any member, add / remove people by group admins, leave; when the last admin leaves the longest-standing member becomes admin; joins, renames and leaves show as system lines; sender names in group bubbles). Attachments via POST /api/chat/attachments (multer, 10 MB, kept in memory until checked): only images (JPEG/PNG/GIF/WebP), PDF, .xlsx (no macro workbooks) and audio (MP3/OGG/WAV/M4A/WebM voice), decided by the file's real bytes, never its name or MIME type; saved under PUBLIC/uploads/chat (on the uploads volume) but blocked for static serving, handed out only by GET /api/chat/files/:id after a membership check (superadmin opens are logged). Per-message delivered / read receipts in the new chat_receipts table (sent / delivered / read ticks; group ticks show who has read). Typing indicator over the existing SSE stream. Message search (GET /api/chat/search) with a pg_trgm GIN index (skipped with a warning if the extension cannot be created). Edit within 15 minutes and delete for everyone (soft delete: the row stays, its text and file are hidden). New tables chat_attachments / chat_receipts link by sync_id and carry factory_id like phase 1. Attachment files are not in the LOCAL<->MAIN upload sync yet (phase 3). Rollback: redeploy v1.124.0; the new tables and uploads/chat can stay.
- Chat (v1.124.0): JMS Chat, phase 1. A green chat button (bottom-right, above the AI assistant) on every page opens a WhatsApp-style panel: one-to-one chats with anyone in JMS, live delivery (SSE at /api/chat/stream), unread badge and tab-title count, toast + sound for new messages, sent / read ticks, date dividers, older-message paging, phone layout. Needs a login session. Superadmins get an "All chats (admin)" tab that is read-only; every such view is logged in chat_audit_views. New tables chat_conversations / chat_members / chat_messages / chat_audit_views are linked by sync_id and carry factory_id, ready for LOCAL<->MAIN sync in phase 3 (not synced yet: each server has its own chats for now). Rollback: remove the loader at the end of assets/app.js; the tables can stay.

### Changed
- Reports (v1.121.0): redesigned the Reports page. Report types are now grouped cards (Production, Planning, Machines & People, Stock) with a one-line description each; quick date presets (Today, Yesterday, This week, Last 7 days, This month, Last month); a loading state on Generate. Results get a title with factory / period / row count, summary KPI tiles, sticky table headers, right-aligned Indian-format numbers, a totals row (follows the search box), All-rows paging, and Excel / CSV / Print-PDF buttons (Excel keeps numbers as numbers and includes the totals; print shows every row in landscape). Machine dropdowns follow the standard Line-then-machine-number order. All report APIs and calculations are unchanged.
- Login (v1.120.2): redesigned sign-in page. One compact card with the logo header on every screen size, with a brand-coloured strip on top. Adds a Caps Lock warning, a spinner while signing in, a clear error box (empty fields are highlighted), password-manager friendly autocomplete, auto-focus on the right field, and keyboard/screen-reader labels. Login logic, Remember me, factory picker and redirects are unchanged.

### Fixed
- Reports (v1.121.0): default and Machine Date-Wise History dates were computed in UTC, so before 05:30 IST the page pre-filled yesterday as "today". Dates now use local time.
- NPD (v1.120.1): factory LOCAL servers did not receive NPD products created before v1.120.0 (a LOCAL pulls only rows changed since its last pull). MAIN now marks the existing NPD rows changed once (server_config NPD_SYNC_RESEND_V1), so every LOCAL pulls the full list on its next cycle.

### Added
- NPD (v1.120.0): NPD Tracker syncs both ways between MAIN and the factory LOCAL servers. Products, stages, status, remarks, trial reports and images added, edited or deleted on either side reach the other (LOCAL changes are pushed at once; MAIN changes arrive on the next pull, about 5 min). Rows are keyed by sync_id and files link to their product by product_sync_id. MAIN settles Sr No clashes (a product arriving with a number already in use gets the next free one, which syncs back). NPD trial reports (PDF / Word / Excel) may now travel in the upload sync, only in uploads/npd.

### Added
- NPD (v1.119.2): Export Excel button on the NPD Tracker. Downloads the products shown (status tile + search) with every stage colour coded like the page, real dates, status, remarks, trial report / image counts and last update; header frozen, filters on.

### Added
- NPD (v1.119.1): full screen viewer on the same page. Product images (thumbnail or gallery) open full size with zoom (buttons, mouse wheel, pinch, double-click), drag to move, rotate, fit / 1:1 and previous / next. PDF trial reports open inside the page; Word / Excel reports offer a download.

### Added
- NPD (v1.118.1): product image thumbnail in the Product column (latest photo after trial, placeholder when none; click opens the trial report / images window).

### Changed
- NPD (v1.117.1): Sr No is given automatically when a product is added (next number after the highest one); it is no longer typed in or edited.

### Fixed
- NPD (v1.115.1): NPD Tracker now shows the app sidebar and header like every other page.

### Added
- NPD (v1.115.0): new **NPD** menu with the NPD Tracker (`npd.html`), built from the NPD tracking sheet. One row per new
  product with every launch stage (mould received → trials → QC → packing / BOM / ERP → mass production → costing →
  launch). Stage cells are Pending (blue), In Progress (yellow), Complete (green) or N/A (red); planned job card
  start / completion, launch and dispatch are dates. Overall status dropdown (Hold / Launched / Delayed / On Schedule /
  Cancelled) with filter tiles, remarks, trial report upload and product images after trial. Everyone with access can
  view; only PPC Ass. Manager, PPC Manager and Sr. PPC Manager (and admins) can add, edit, upload or delete.

### Changed
- Docs (v1.112.3): CLAUDE.md documents the `production` environment approval step before the production deploy runs.

### Changed
- Planning (v1.112.1): deactivated moulds are no longer offered in the order mould list or the alternative-mould
  picker. Moulds that already have a plan still show. DPR follows automatically (its moulds come from plans).

### Added
- Mould Master (v1.112.0): Admin / Superadmin can deactivate (and re-activate) a mould with the toggle in the
  Actions column. Deactivated moulds are hidden from the Mould Master list for all other roles; admins still see
  them with an INACTIVE badge. Logged in mould history.

### Fixed
- Order Tracker (v1.110.2): consumption ratio from plan_board, then moulds master, then ERP BOM (JR/JGUI/2627/3903 showed
  ×240 and an end date in 2045); ratio mismatch / implausible ratio warnings; sets-per-day pace tiles; per-mould
  cycle / cavity / std / live / needed rate; machine advice capped to free machines; journey labels no longer overlap.

### Added
- Order Tracker (v1.110.0): verdict (on time / at risk / late), current process and per-job-card process stages from
  the OR-JR stage fields + shifted qty, suggestions from the live machine board, mould sequence cards with qty.
  Closed-short moulds detected; order/JC expected end only when every open mould is scheduled (else earliest end).

### Fixed
- VPS backup disk growth (v1.107.1): deploy safety dumps in `.deploy/backups` are pruned to the newest 5
  per environment (`KEEP_DEPLOY_BACKUPS`); `vps-cron-setup.sh` no longer installs the 02:05 uploads
  tarball job that duplicated the 6-hourly `scheduled-backup.yml` archive, and removes its leftovers;
  `KEEP_UPLOAD_TARS` default 4 → 2.

### Added
- Order Tracker (v1.109.0): dates for everything. Order journey band, All dates table (order / job cards / moulds /
  machine plans: planned, actual, expected, must-start, early/late), job card completion + forecast per mould
  (first in, first out by job card date), planned/actual/forecast timeline, job card x mould grid with dates.

### Added
- Order Tracker (v1.108.0): start plan per order: mould start sequence, started / expected start (from the machine queue),
  must-start-by (target minus hours needed), on-time state; timeline with must-start markers; page redesigned
  (full-page order view, fixes the cut-off drawer). Machine board is now buildMachineBoard() shared by both views.

### Added
- Order Tracker (v1.107.0): new order_tracker.html + /api/order-tracker/{orders,order,machines}. Order wise
  (complete sets via mould consumption ratio, bottleneck mould, job card wise sets, expected end
  from live rate) and machine wise (running job, queue, machine free time).

### Changed
- Planning (v1.103.1): the Planner role can now use Restore on the Complete Production Plan list
  (previously superadmin and PPC managers only).

### Fixed
- Scheduled backup (v1.101.5): every run since 28-Sep failed at the 60-min SSH timeout. The DB dump reached
  Google Drive each time, but the per-file uploads mirror (3.4 GB, throttled, no time limit) never
  finished. Carried over from #1675: each Drive step is time-boxed (DB 20m, daily archive 25m, files
  mirror 15m soft cutoff that continues next run), thumbnail folders are skipped, larger Drive chunks,
  fewer retries, real deletes instead of Drive trash, SSH timeout 90m. The run now fails (and emails)
  only when the DB dump misses Drive. The log warns while the shared rclone client ID is in use
  (fix: docs/OPS-SETUP.md section 1b). Rollback: revert this PR.

### Security
- Internal code maps no longer public (v1.101.3): `api-inventory.json` (every route with source file and
  line), `graphify-graph.json` (1 MB code graph) and their viewer `graph-view.html` moved from
  `BACKEND/PUBLIC` to `docs/code-map/` (`deploy_graphify_docker.ps1` updated). The server answers 404
  for those paths, because the LOCAL updater never deletes old files from factory servers.
  `analyze.html` and `joy.html` are real modules and stay. Rollback: revert this PR.

### Fixed
- Version 1.101.4: LOCAL servers no longer duplicate dpr_hourly rows on sync. When the incoming
  row's global_id is unknown but this server holds the same entry (natural key + identical
  created_at) under another global_id, sync re-keys that row instead of inserting a copy (copies
  doubled Produced and made Machine Timeline balances negative). New
  `BACKEND/scripts/cleanup-dpr-hourly-sync-duplicates.js` removes existing copies on a LOCAL
  (dry run by default; `--apply` backs up, verifies every removed row is unknown to MAIN, then
  deletes).

### Changed
- Version 1.101.2: unique version for the release carrying the Timeline Excel IST fix and the npm
  audit fix (both had been numbered 1.101.1).

### Security
- Dependencies (v1.101.1): `npm audit fix` — `proxy-addr` 2.0.8 (critical: IP spoofing through
  IPv4-mapped IPv6 trust subnets; matters for TRUST_PROXY, rate limit and login lockout keys),
  `brace-expansion` 1.1.21 / 2.1.7 / 5.0.12 (high), plus non-breaking patch bumps (e.g. sharp 0.35.5).
  Left: `sprintf-js` (moderate) via `mammoth` → `argparse` — only mammoth's CLI uses it; the fix needs a
  breaking `--force`. Rollback: revert this PR.

### Security
- Route guard bypass (v1.100.9): Express matched routes case-insensitively and answered HEAD with
  the GET handler, while the hard locks in `routeGuards.js` only matched lower-case GET paths. So
  `/API/admin/backup` (whole-DB download), `/API/admin/users/create` (new admin account),
  `/API/admin/restore` etc. ran with no login on MAIN, staging and factory servers. The guard now
  matches the lower-cased path and treats HEAD as GET, and `createApp` enables case-sensitive routing.
  Also guarded (no client calls them without a session): `GET /api/users`, `/api/activity/monitor`,
  `/api/hr/operators|history|download-operators` (login), `/api/admin/fix-sync-schema` (admin).
  Rollback: revert this PR.

### Changed
- QC late grace (v1.100.8): a 2-hour QC check is "late" only when saved more than 60 min after
  its slot ends (was 15) — DPR Compliance (Process QC) and `/api/qc/compliance` (QC app).


### Added
- Sync QC verifications (v1.100.7): `qc_verifications` joins sync (`sync_id` key). It and `qc_holds` get
  `dpr_global_id` (= `dpr_hourly.global_id`); trigger `qc_link_dpr_entry` re-points `dpr_entry_id` to the
  receiving server's own `dpr_hourly` row (ids differ between servers). The factory LOCAL backfills
  `dpr_global_id` for existing rows on boot. Reads match by entry id OR global id; the hour-level
  fallback is only for rows with neither. The no-entry unique index becomes `uq_qcv_slot_noentry2`.
  `dpr_hourly.global_id` is now created on a fresh DB too (same definition as existing servers).
  Rollback: remove `qc_verifications` from SYNC_ALL; the added columns/trigger are harmless.


### Fixed
- QC Compliance two jobs (v1.100.6): a slot QC checked under one job of a machine is no longer
  counted as Missed on the other job's row (one check per machine per slot).


### Changed
- QC check time (v1.100.5): DPR Compliance (Process QC) 2-hour check cells show the IST time
  the check was saved (`entered_at`) under OK / Not OK.


### Added
- Delete QC entries (v1.100.4): new `POST /api/qc/entry/delete` `{ kind: slot | setup | verify, id }`
  for roles quality (QC HOD), quality_ass__manager, quality_executive, admin, superadmin (checked
  server-side from the user's role). Delete buttons in the QC 2-hour check popup, the QC One-time
  Setup card (per half) and the DPR entry popup (QC verification). Slot / setup deletes sync through
  `sync_deletions`; verifications live on the factory server only. `/api/qc/summary-matrix` slots and
  `/api/dpr/summary-matrix` entries now include the row id (`id`, `qc_verify_id`).


### Changed
- QC Compliance job cell (v1.100.3): DPR Compliance (Process QC) Machine / Job cell matches
  Moulding: date + shift chips, MC / CC chips, OR | JC, client, mould name, Plan | Bal.
  `/api/qc/summary-matrix` `plans` now also cover orders QC checked in the range and carry
  `plan_qty`, `balance_qty`, `client_name`, `status`; `dprRunning` carries `cc` / `mc` counts.


### Fixed
- FPA per machine (v1.100.2, QC app 1.8.2): the QC app looked up FPA by plan on any machine,
  so a job moved to another machine showed the old machine's FPA as done while the DPR job
  details (machine-scoped) showed none. The app now checks the job's machine (`/api/qc/job-checks`
  `machine`), and says where the old FPA was when only another machine has one. The DPR job
  details panel shows that other-machine FPA, marked, instead of "No FPA images saved".


### Fixed
- QC app One-time Setup 2nd half (v1.100.1, QC app 1.8.1): the app never sent `setup_period`, so
  the server saved every setup as period 1 and a "2nd half" save overwrote the 1st half. The app
  now sends `setup_period`, loads `setups` per half, ticks saved halves, and defaults to 2nd half
  when only the 1st is saved. Setups already overwritten cannot be recovered.


### Added
- FPA follows a moved job (v1.100.0, QC app 1.8.0): `/api/planning/move` copies the plan's
  latest done FPA (`qc_job_checks`, matched by plan_id or order + mould) to the target machine
  as Pending (or resets the job's existing row there), sets new `fpa_transferred_from` /
  `fpa_transferred_from_id`, and notifies FPA approvers; honours the FPA auto-approve window.
  `/api/qc/fpa/list` and `/api/qc/fpa/status` return it; fpa.html and the QC app show
  "Job moved from M-x". Only adds columns; a failed copy never blocks the move.


### Added
- QC Compliance Summary setups + jobs (v1.99.0): DPR Compliance (Process QC) shows Setup 1 /
  Setup 2 (time, who, out-of-STD flags: weight 5%, cycle 10%, cavity exact) per job, one row
  per job card on the machine in the shift (each job owns its slots until the next starts), and
  "Not running" when the machine has no running plan, DPR entry or QC data.
  `/api/qc/summary-matrix` adds `dprRunning` (machines with DPR entries per date/shift).


### Added
- QC hold photos + per-entry QC marks (v1.98.0, QC app 1.7.0): `qc_holds` gains `image_urls`
  (JSONB) and `dpr_entry_id`; `POST /api/qc/hold` also takes multipart with up to 4 `hold_images`.
  `qc_verifications.status` can be `Rejected` or `Deviation` via `status_override` (the app sent
  Deviation before but the server saved Verified). `/api/dpr/summary-matrix` entries carry the
  entry's own hold + photos; the DPR Compliance cell shows hold / rejected / deviation / qty
  changed / verified marks. Quality holds list shows photos. Only adds columns; rollback = older
  code ignores them.


### Added
- QC verify per DPR entry (v1.97.0, QC app 1.6.0): an hour with a main + colour-change entry
  is verified entry by entry. `qc_verifications` is now unique per `dpr_entry_id` (the old
  one-per-hour key is dropped; rows with no entry keep a partial hour key). `/api/qc/verify/pending`
  returns `colour`, `entries_in_hour`, `entry_no`; `/api/qc/verify/submit` takes an optional
  `dpr_entry_id`; new `/api/qc/verify/submit-batch` ("Verify both"). DPR Compliance Summary and
  shifting availability read the entry's own verification. Rollback: older code keeps working on
  the new table except that its one-per-hour `ON CONFLICT` has no matching key; recreate
  `UNIQUE(machine, dpr_date, shift, hour_slot)` after deleting duplicate-hour rows to roll back.


### Fixed
- DPR Compliance Summary, multi-mould orders (v1.96.1): mould rows were de-duplicated by
  `order_no` alone, so a second mould of the same order on a machine/shift (e.g. TOP + HOOK of
  JR/JGUI/2627/3901, BODY + INNER BODY of JR/JGUI/2627/2703) was dropped and its hours hidden.
  Rows and hourly cells now match on order + plan (fallback: mould code, then name) through one
  shared `sameJob` / `rowOwnsEntry` rule; `/api/dpr/summary-matrix` entries now include `plan_id`.

### Added
- Job details show shifting everywhere (v1.96.0): `/api/shifting/availability` adds shifted
  qty per location (job + colour), the latest 15 entries, and lookup by `order_no` (+`machine`).
  New shared `assets/job-shifting-panel.js` ("Production · QC · Shifting") in the DPR / QC
  Compliance job-details modal (dpr.html) and the Shifting Supervisor job modal.

### Added
- Shifting: produced + QC-verified only (v1.95.0): `shiftingAvailabilityMap` (DPR good qty,
  QC-verified share per machine/date/shift/hour from `qc_verifications`, shifted, ready),
  `GET /api/shifting/availability?plan_id` (job info, party, totals, colour-wise, holds).
  `scan-entry` / `entry` refuse NOT PRODUCED and more than the verified-ready qty
  (verification enforced only where recent `qc_verifications` exist, i.e. factory LOCAL).
  `scan-label` returns colour produced/verified/ready + `block_code`/`block_message`;
  `/api/shifting/jobs` adds verified, not verified, ready, hold and client.

### Added
- Shifting v2 backend + web (v1.94.0):
  - `shifting_line_teams` (Shifting Supervisor + Incharge per line/date/shift) with
    `GET/POST /api/shifting/line-team`; replicates LOCAL -> MAIN like `qc_line_teams`
    (sync schema v10).
  - `unit_weight_kg` (Mould Master `std_wt_kg`, kg per piece) on `/api/shifting/scan-label`
    and `/api/shifting/jobs`; jobs fall back to the machine master line.
  - `POST /api/shifting/entry` saves an optional `weightKg`.
  - `GET /api/shifting/compliance?date&shift`: per line team, per machine pcs/kg per 2-hour
    slot with entries, DPR production per slot, running-job shop-floor balance.
  - DPR Compliance Summary: new Process "Shifting" (dpr-script-1.js).

### Fixed
- Shifting APK auto-publish (v1.93.2): `android-shifting-apk.yml` now waits (up to 25 min) for
  MAIN to report version >= 1.93.1 before publishing. On the 1.93.1 release the publish reached the
  old server first, which ignored `app=shifting` and overwrote the QC feed (restored by re-runs).

### Added
- Shifting app update feed (v1.93.1): `POST /api/qc-app/publish` takes `app=shifting` to publish
  the native Shifting APK to `PUBLIC/qc-app/shifting/` (`jms-shifting.apk` + `version.json`),
  inside the existing qc-app volume. Default `app=qc` keeps the QC feed unchanged.

### Performance
- Order Master (v1.91.2): `/api/masters/orders` builds the excluded OR/JR set once
  (`order_excluded` CTE) instead of two per-order NOT EXISTS scans, counts plans and required
  moulds once per order (LATERAL) instead of 5 correlated subqueries, and drops the unused
  `planned_details` JSON. Factory-1 local: 466 ms -> 94 ms, 3.4 MB -> 2.8 MB (156 KB gzip), same
  rows and plan status. Count cards filter the cached response instead of refetching.

### Changed
- Orders auto-complete (v1.91.0): when every OR-JR row of an order is Completed (or a mix of
  Completed/Cancelled), `syncOrderCompletionConfirmations` sets the order to `Completed` directly
  (history action `AUTO_COMPLETED`) instead of flagging it for confirmation. The planning gate
  (fully planned + job cards linked) no longer holds completed orders on the board. Orders
  already waiting for confirmation are completed on the next sync. The OR-JR fetch also skips
  `Complete` / `Canceled` / `Cancel` spellings. Order Master drops the Status Change and
  Confirmation columns, the hourglass, and Confirm All.
  Rollback: revert the PR; orders set Completed by `AUTO_COMPLETED` can be found in
  `order_completion_history`.

### Changed
- Order Master (v1.90.1): "Job card overdue" card replaced by "Job card not created" (orders with
  no job_card_no); the red "late" job card date highlight is removed.

### Added
- Order Master row detail drawer (v1.90.0): `GET /api/orders/detail?order_no=` returns the order's
  required moulds (mould_planning_summary), plans (plan_board) and DPR good/reject per plan
  (dpr_hourly), factory-scoped and read-only. The eye button opens it instead of the old modal.
- Order Master redesign (v1.89.0): count cards (open / not planned / partial / fully planned /
  job card overdue) that act as quick filters, a mould plan progress bar, red "Not Planned"
  status, and late job card dates highlighted. Client-side only; no API change.

### Fixed
- Order Master / OR-JR Status showed another plant's orders (JR/JP in Dungra) (v1.88.1). The ERP
  import trusted the ERP factoryID over the OR/JR plant code; the plant code now wins when it maps
  to a known factory. Both pages hide mis-filed rows (`?include_other_factory=1` shows them), and
  `BACKEND/scripts/fix_misfiled_factory_orders.js` moves existing rows (dry run by default, writes
  a backup JSON, `--rollback <file>` restores).
- Local servers missed new orders from MAIN (v1.76.9). A long MAIN transaction (ERP import)
  committed after the local pull watermark had passed its updated_at, so those rows were never
  pulled. Pulls now re-check the last 20 minutes (`SYNC_PULL_OVERLAP_MINUTES`); re-pulled rows
  are no-ops.

### Added
- Enterprise engineering docs: README, CONTRIBUTING, CODE_OF_CONDUCT, ARCHITECTURE, ROADMAP.
- `docs/` guides: GIT_WORKFLOW, GITHUB_SETTINGS, ENGINEERING_GUIDE, CODE_REVIEW_GUIDELINES,
  COMMIT_CONVENTION, JIRA_WORKFLOW, PROJECT_WORKFLOW, FOLDER_STRUCTURE, TESTING.
- GitHub issue templates (Bug, Feature, Task, Refactor, Documentation) + config.
- Quality tooling: `.editorconfig`, Prettier, ESLint (advisory, scoped), `.vscode` settings.
- `quality.yml` CI workflow (advisory format/lint on PRs).

### Changed
- (none)

### Fixed
- (none)

---

## [1.3.0] — Previous release

Baseline before the enterprise-workflow documentation effort. Backend at `1.3.0`
(`BACKEND/package.json`). See git history and `RELEASE_MANIFEST.json` for prior details.

[Unreleased]: https://github.com/malisanjay475/jms_enterprise/compare/main...develop
