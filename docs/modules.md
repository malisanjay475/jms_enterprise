# Modules — What Each Part Is & Why

> One row per module: what it does, why it exists, its UI page, and its API endpoints.
> API logic (unless noted) lives in `BACKEND/src/legacy/registerLegacyRoutes.js`.

---

## Production & Planning (the core)

### Planning
- **What:** Schedules which job runs on which machine, in which shift.
- **Why:** The factory can't produce without a plan; this is the entry point of every job.
- **UI:** `planning.html`
- **Key API:** `/api/planning/board`, `/api/planning/priority`, `/api/planning/machine-priority`, `/api/planning/machine-jobs`, `/api/planning/set-jc`, `/api/planning/switch-priority-job`
- ⚠️ `/api/planning/board` uses `DISTINCT ON (pb.id)` to prevent a double-render from duplicate machine-master rows — **never remove it**.

### DPR (Daily Production Report)
- **What:** Records actual daily output per machine — the heartbeat of the shop floor.
- **Why:** Turns the plan into measured reality; feeds every downstream report.
- **UI:** `dpr.html`, `dpr_daily_report.html`
- **Key API:** `/api/dpr/submit`, `/api/dpr/edit`, `/api/dpr/delete`, `/api/dpr/recent`, `/api/dpr/dashboard-matrix`, `/api/dpr/used-slots`, `/api/dpr/plan-drilldown`, `/api/dpr/job-summary`, `/api/std-actual/save`
- **Assets:** `BACKEND/PUBLIC/assets/app.js`

### Supervisor / Production Dashboard
- **What:** Real-time shop-floor overview for supervisors.
- **Why:** Lets supervisors see machine status live without digging into DPR.
- **UI:** `supervisor.html`, `production_dashboard.html`, `activity-monitor.html`
- **Key API:** `/api/machines/status`, `/api/machines/live-status`

---

## Quality

### Quality Control
- **What:** Inspect batches, pass/reject, record QC reports.
- **Why:** Gates defective product before it moves downstream.
- **UI:** `Quality.html`, `QCSupervisor.html`
- **Key API:** `/api/qc/reports`, `/api/qc/*`

---

## Post-production flow

### Assembly / Grinding
- **What:** Tracks secondary operations after moulding.
- **UI:** `assembly.html`, `grinding.html`
- **Key API:** `/api/assembly/grid`

### Shifting / WIP
- **What:** Moves work-in-progress between physical locations; barcode-driven.
- **Why:** Keeps an accurate map of where every batch physically is.
- **UI:** `shifting_supervisor.html` (scanner app), `shifting_reports.html` (Live Production / Reconciliation), `shifting_summary.html`, `shifting_shift_report.html` (shift-wise report + Excel), `shifting_logs.html`, `wip.html`, `wip_supervisor.html`, `scanning.html`. `shifting.html` is retired and redirects to `shifting_reports.html?view=live`.
- **Locations:** destinations come from the `shifting_locations` master (Masters → Shifting Locations), kept per factory and edited on MAIN only; LOCAL pulls them by sync and uses the built-in list until they arrive. Shift entries must use an active location.
- **Key API:** `/api/shifting/dashboard`, `/api/shifting/jobs`, `/api/shifting/matrix`, `/api/shifting/entry`, `/api/shifting/scan-entry`, `/api/shifting/scan-label`, `/api/shifting/logs`, `/api/shifting/locations` (GET; POST/PUT/DELETE on MAIN), `/api/shifting/shift-report` (+ `.xlsx`), `/api/job/complete`

---

## Master data & admin

### Masters
- **What:** Config for products, moulds, machines, clients. Also hosts ERP live-proxy reports (JR Status/Summary/Details).
- **Why:** Everything else references this reference data.
- **UI:** `masters.html`
- **Key API:** `/api/machines`, `/api/masters/moulds`

### Users / Roles / Access
- **What:** Authentication, users, roles, permissions, factories.
- **Why:** Multi-factory, role-gated access control.
- **UI:** `users.html`, `login.html`, `settings.html`
- **Key API:** `/api/login`, `/api/users`, `/api/users/save`, `/api/roles`, `/api/user/access`, `/api/factories`
- ⚠️ Superadmin features gate on `role_code==='superadmin' OR username==='superadmin'` (the seed account's role_code is `admin`).

---

## HR & Purchasing

### HR
- **What:** Employee management, performance, interview panel.
- **Why:** Workforce side of the ERP; feeds labour into production.
- **UI:** `hr.html`, `hr_new.html`, `hr_performance.html`, `hr_interview_panel.html`
- **Code:** modular — `BACKEND/src/modules/hrPerformance/`, `BACKEND/src/modules/interviewPanel/`
- **Key API:** `/api/hr/*`

### Purchasing
- **What:** Purchase orders, vendors, GRN (goods receipt).
- **UI:** `purchase_orders.html`, `purchase_vendors.html`, `purchase_grn.html`
- **Code:** `BACKEND/routes/vendor.routes.js`

---

## Reports & sync

### Reports
- **UI:** `reports.html`, `job_summary.html`, `analyze.html` (code map viewer: `docs/code-map/graph-view.html`, not served)
- **Key API:** `/api/reports/jms-plan` (in `src/app/registerRoutes.js`), ERP proxy in `BACKEND/routes/erp.routes.js`

### Sync (LOCAL ↔ MAIN)
- **What:** Pushes LOCAL factory data up to the MAIN production server.
- **Why:** Keeps the factory running offline, then reconciles.
- **UI:** `sync_monitor.html`
- **Key API:** `/api/sync/push-uploads`, `/api/sync/force-full-push`, `/api/admin/sync/reset-pull`

---

## Product map

- **What:** The job spine and the role workspaces. This is the contract later module extractions follow. It does not replace the shop-floor pages.
- **Why:** The plant already runs requirement → plan → run → quality → move → dispatch. The map names that flow once, so new screens stop inventing a second one.
- **UI:** `workspace.html` (also linked from the home dashboard and the Dashboard menu)
- **API:** `GET /api/platform/map` (read-only, no database)
- **Code:** `BACKEND/src/modules/platform/productMap.js`
- **Rule:** `plan_id` + `factory_id` is the job. A quantity is typed once, on the floor. Reports only read it. LOCAL/MAIN sync stays on natural keys and tombstones.

Floor logins (moulding supervisor, QC supervisor, shifting supervisor) still open their phone portals. The workspace is the office map of the same modules.

---

## Infrastructure surfaces (not HTML)

| Surface | Folder | Purpose |
|---------|--------|---------|
| Scanner Bridge | `CLIENT_BRIDGE/` | WebSocket bridge (:8999) for barcode scanners — **scanner tasks only** |
| QC Android | `android_qc/` | Native QC app against `/api/qc` |
| Shifting Android | `android_shifting/` | Native shifting app against `/api/shifting` |
| Store Android | `android_store/` | Native Store Stock app against `/api/store`; prints labels straight to a TSC printer |
| Chat Android / Mac | `android_chat/`, `mac_chat/` | Chat clients against `/api/chat` |
| Mobile shell | `MOBILE_APP/` | Capacitor wrapper around the HTML app |
| Flutter demo | `ios_app_demo/` | Abandoned placeholder. Not a product surface. |
| Desktop app | `DESKTOP_APP/` | Windows tray that runs the LOCAL backend |
| LOCAL provisioning | `BACKEND/src/local-servers/` | Builds the install package for a new factory LOCAL server |
| Deploy/ops | `scripts/`, `.github/workflows/` | CI/CD and ops |
