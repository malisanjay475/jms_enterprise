'use strict';

const path = require('path');
const registerLegacyRoutes = require('../legacy/registerLegacyRoutes');
const { getFactoryId } = require('./requestContext');
const sseManager = require('./sseManager');
const { createAuthMiddleware } = require('./auth');
const { routeGuardMiddleware } = require('./routeGuards');
const { enrollOnlyGate } = require('./twoFactor');
const { createPrivateUploadGuard, canonicalRequestPath } = require('./uploadSafety');
const { apiLimiter } = require('./registerCoreMiddleware');
const { createReadinessCheck } = require('./healthCheck');
const legacyAuthUsage = require('./legacyAuthUsage');
const { requireSessionMiddleware, sessionRequired } = require('./sessionPolicy');
const { sendServerError } = require('./httpErrors');

// ---------------------------------------------------------------------------
// SSE helpers
// ---------------------------------------------------------------------------

/** Map an API path to a frontend module name, or null to suppress broadcast. */
function ssePathToModule(reqPath) {
  if (/^\/api\/planning/.test(reqPath))                                     return 'planning';
  if (/^\/api\/(dpr|job|shifting|std-actual|rm)/.test(reqPath))             return 'dpr';
  if (/^\/api\/wip/.test(reqPath))                                           return 'dpr';
  if (/^\/api\/qc/.test(reqPath))                                            return 'qc';
  if (/^\/api\/(machines|moulds)|^\/(api\/)?upload/.test(reqPath))          return 'masters';
  if (/^\/api\/hr/.test(reqPath))                                            return 'hr';
  if (/^\/api\/assembly/.test(reqPath))                                      return 'assembly';
  return null;
}

/**
 * Middleware: after any successful POST/PUT/DELETE/PATCH response, broadcast
 * a lightweight "refresh" event to all connected SSE clients so that other
 * open tabs can reload the affected module without a manual page refresh.
 */
function sseBroadcastMiddleware(req, res, next) {
  if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) return next();
  const module = ssePathToModule(req.path);
  if (!module) return next();

  const origJson = res.json.bind(res);
  res.json = function (body) {
    // Only broadcast when the handler reports success (ok: true or no ok field)
    if (body && body.ok !== false) {
      sseManager.broadcast({ type: 'refresh', module, path: req.path, ts: Date.now() });
    }
    return origJson(body);
  };
  next();
}

const RETIRED_PUBLIC_FILES = new Set(['/api-inventory.json', '/graphify-graph.json', '/graph-view.html']);

function blockRetiredPublicFiles(req, res, next) {
  const p = canonicalRequestPath(req.path);
  if (p !== null && RETIRED_PUBLIC_FILES.has(p.replace(/\/+$/, ''))) {
    return res.status(404).type('text/plain').send('Not found');
  }
  return next();
}

const _pkg = (() => {
  try { return require(path.join(__dirname, '../../package.json')); } catch { return {}; }
})();
const APP_VERSION = process.env.APP_VERSION || _pkg.version || '0.0.0';

let _jmsPlanSchemaPromise = null;
async function ensureJmsPlanReportSchema(query) {
  if (_jmsPlanSchemaPromise) return _jmsPlanSchemaPromise;
  _jmsPlanSchemaPromise = _doEnsureJmsPlanReportSchema(query);
  return _jmsPlanSchemaPromise;
}
async function _doEnsureJmsPlanReportSchema(query) {
  const planBoardColumns = [
    ['mould_code', 'VARCHAR(255)'],
    ['our_code', 'TEXT'],
    ['batch_no', 'INTEGER'],
    ['batch_qty', 'NUMERIC'],
    ['mould_item_qty', 'NUMERIC'],
    ['consumption_ratio_qty', 'NUMERIC'],
    ['colour_details', 'JSONB'],
    ['created_by', 'TEXT'],
    ['created_at', 'TIMESTAMPTZ DEFAULT NOW()'],
    ['job_card_given', 'BOOLEAN DEFAULT false'],
    ['jc_given_by', 'TEXT'],
    ['jc_given_at', 'TIMESTAMPTZ'],
    ['priority_set_by', 'TEXT'],
    ['priority_set_at', 'TIMESTAMPTZ'],
    ['factory_id', 'INTEGER']
  ];
  for (const [name, typeSql] of planBoardColumns) {
    await query(`ALTER TABLE plan_board ADD COLUMN IF NOT EXISTS ${name} ${typeSql}`);
  }

  const mouldReportColumns = [
    ['or_jr_date', 'TEXT'],
    ['bom_type', 'TEXT'],
    ['product_name', 'TEXT'],
    ['jr_qty', 'TEXT'],
    ['uom', 'TEXT'],
    ['mould_no', 'TEXT'],
    ['mould_name', 'TEXT'],
    ['mould_item_qty', 'TEXT'],
    ['tonnage', 'TEXT'],
    ['cycle_time', 'TEXT'],
    ['cavity', 'TEXT'],
    ['factory_id', 'INTEGER']
  ];
  for (const [name, typeSql] of mouldReportColumns) {
    await query(`ALTER TABLE mould_planning_report ADD COLUMN IF NOT EXISTS ${name} ${typeSql}`);
  }

  const orJrColumns = [
    ['or_jr_date', 'DATE'],
    ['client_name', 'TEXT'],
    ['product_name', 'TEXT'],
    ['jr_qty', 'INTEGER'],
    ['uom', 'TEXT'],
    ['factory_id', 'INTEGER']
  ];
  for (const [name, typeSql] of orJrColumns) {
    await query(`ALTER TABLE or_jr_report ADD COLUMN IF NOT EXISTS ${name} ${typeSql}`);
  }
}

function registerJmsPlanReportRoute(app, pool) {
  app.get('/api/reports/jms-plan', async (req, res) => {
    const query = async (text, params) => {
      const result = await pool.query(text, params);
      return result.rows;
    };

    try {
      await ensureJmsPlanReportSchema(query);
      const requestFactoryId = getFactoryId(req);
      const from = String(req.query.from || '').trim();
      const to = String(req.query.to || '').trim();
      const rows = await query(`
        SELECT
          pb.order_no AS "orJrNo",
          COALESCE(mpr.or_jr_date::text, ojr.or_jr_date::text, '') AS "jrDate",
          COALESCE(pb.our_code, '') AS "ourCode",
          COALESCE(mpr.bom_type, ojr.client_name, '') AS "bomType",
          COALESCE(mpr.product_name, ojr.product_name, pb.item_name, '') AS "jrItemName",
          COALESCE(NULLIF(mpr.jr_qty, ''), ojr.jr_qty::text, '') AS "jrQty",
          COALESCE(mpr.uom, ojr.uom, '') AS "uom",
          COALESCE(pb.created_at::date::text, pb.start_date::date::text, CURRENT_DATE::text) AS "planDate",
          pb.plan_qty AS "planQty",
          COALESCE(pb.plan_wip_qty, 0)::float8 AS "planWipQty",
          COALESCE(pb.mould_code, mpr.mould_no, '') AS "mouldNo",
          COALESCE(pb.mould_name, mpr.mould_name, '') AS "mould",
          COALESCE(pb.mould_item_qty::text, mpr.mould_item_qty, '') AS "mouldItemQty",
          COALESCE(mpr.tonnage, m.tonnage::text, '') AS "tonnage",
          pb.machine AS "machine",
          COALESCE(mpr.cycle_time, m.cycle_time::text, '') AS "cycleTime",
          COALESCE(mpr.cavity, m.no_of_cav::text, '') AS "cavity",
          pb.batch_no AS "batchNo",
          pb.batch_qty AS "batchQty",
          pb.consumption_ratio_qty AS "consumptionRatioQty",
          COALESCE(pb.created_by, 'System') AS "createdBy",
          pb.created_at AS "timestamp"
        FROM plan_board pb
        LEFT JOIN LATERAL (
          SELECT *
          FROM mould_planning_report mpr0
          WHERE TRIM(COALESCE(mpr0.or_jr_no, '')) = TRIM(COALESCE(pb.order_no, ''))
            AND (
              TRIM(COALESCE(mpr0.mould_no, '')) = TRIM(COALESCE(pb.mould_code, ''))
              OR TRIM(COALESCE(mpr0.mould_name, '')) = TRIM(COALESCE(pb.mould_name, ''))
            )
            AND ($3::int IS NULL OR mpr0.factory_id = $3 OR mpr0.factory_id IS NULL)
          ORDER BY mpr0.id DESC
          LIMIT 1
        ) mpr ON true
        LEFT JOIN LATERAL (
          SELECT *
          FROM or_jr_report ojr0
          WHERE TRIM(COALESCE(ojr0.or_jr_no, '')) = TRIM(COALESCE(pb.order_no, ''))
            AND ($3::int IS NULL OR ojr0.factory_id = $3 OR ojr0.factory_id IS NULL)
          ORDER BY ojr0.id DESC
          LIMIT 1
        ) ojr ON true
        LEFT JOIN moulds m ON TRIM(COALESCE(m.mould_number, '')) = TRIM(COALESCE(pb.mould_code, ''))
        WHERE COALESCE(pb.our_code, '') <> ''
          AND ($1::date IS NULL OR COALESCE(pb.created_at::date, pb.start_date::date, CURRENT_DATE) >= $1::date)
          AND ($2::date IS NULL OR COALESCE(pb.created_at::date, pb.start_date::date, CURRENT_DATE) <= $2::date)
        ORDER BY pb.created_at DESC NULLS LAST, pb.our_code DESC, pb.batch_no DESC, pb.id DESC
      `, [from || null, to || null, requestFactoryId]);

      res.json({ ok: true, data: rows });
    } catch (e) {
      console.error('/api/reports/jms-plan', e);
      sendServerError(res, e);
    }
  });
}

function registerRoutes(app, deps) {
  const { config, pool, services } = deps;

  // Verify the login session on every API call (sets req.auth and replaces the
  // client-sent X-User-Name with the verified user), then hard-lock the dangerous
  // endpoints. Both must run before any route below.
  app.use('/api', createAuthMiddleware(pool));
  // A 2FA enrollment-only session (TWOFA_REQUIRED_ROLES) opens nothing but the 2FA setup.
  app.use('/api', enrollOnlyGate);
  // Off unless AUTH_REQUIRE_SESSION=1 (sessionPolicy.js): then non-public API calls need a session.
  app.use('/api', requireSessionMiddleware);
  // General API rate limit, keyed on the verified user (or client IP) — needs req.auth.
  app.use('/api/', apiLimiter);
  app.use(routeGuardMiddleware);
  // Private upload folders (resumes) need a session with the right role. Root-mounted
  // and registered before the legacy static handlers, which serve all of PUBLIC.
  app.use(createPrivateUploadGuard(createAuthMiddleware(pool)));
  // Internal code maps (every route + source file/line) moved to docs/code-map/. The
  // LOCAL updater copies files but never deletes, so factory servers still hold the
  // old PUBLIC copies — refuse them here.
  app.use(blockRetiredPublicFiles);

  // -----------------------------------------------------------------------
  // SSE: register broadcast middleware early so it covers all routes below
  // -----------------------------------------------------------------------
  app.use(sseBroadcastMiddleware);

  // SSE endpoint — clients connect here to receive live-update push events
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // prevent Nginx from buffering SSE
    res.flushHeaders();
    // Send an initial connected event so the client knows the stream is live
    res.write('data: {"type":"connected"}\n\n');
    sseManager.addClient(res);
    // Heartbeat every 20 s keeps the connection alive through idle periods
    // and prevents proxies / load-balancers from closing it due to inactivity.
    const hb = setInterval(() => {
      try { res.write(': hb\n\n'); } catch (_e) { clearInterval(hb); }
    }, 20000);
    req.on('close', () => clearInterval(hb));
  });

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      service: 'jms-backend',
      status: 'healthy',
      env: config.nodeEnv
    });
  });

  // Does this browser hold a valid login session (the HttpOnly cookie)? Pages that
  // remember a user in localStorage but have no session send them to log in once,
  // so every request carries a verified identity (step towards requiring login).
  app.get('/api/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      authenticated: Boolean(req.auth),
      username: req.auth ? req.auth.username : null,
      // Only with a 2FA enrollment-only session (TWOFA_REQUIRED_ROLES).
      ...(req.auth && req.auth.twofaEnrollOnly ? { twofa_enroll_required: true } : {})
    });
  });

  app.get('/api/version', (req, res) => {
    res.json({
      version: APP_VERSION,
      gitSha: process.env.APP_GIT_SHA || null,
      buildDate: process.env.APP_BUILD_DATE || null,
      serverType: process.env.SERVER_TYPE || 'MAIN',
    });
  });

  // Readiness: 503 when the database can't be reached (see healthCheck.js). The DB
  // host/name/port used to be returned here to anyone; they are no longer exposed.
  const checkReadiness = createReadinessCheck(pool);
  const readinessHandler = async (req, res) => {
    const result = await checkReadiness();
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.ok ? 200 : 503).json({ ...result, service: 'jms-backend', status: result.ok ? 'ready' : 'db_unavailable' });
  };
  app.get('/api/health', readinessHandler);
  app.get('/health/ready', readinessHandler);

  // Admin report: requests that still identify the user only by header/body (no login
  // session). Evidence for when login can be required everywhere (legacyAuthUsage.js).
  app.get('/api/admin/legacy-auth-usage', async (req, res) => {
    try {
      await legacyAuthUsage.flush();
      res.json({ ok: true, sessionRequired: sessionRequired(), ...(await legacyAuthUsage.getReport(pool, { days: req.query.days })) });
    } catch (e) {
      console.error('/api/admin/legacy-auth-usage', e);
      res.status(500).json({ ok: false, error: 'Could not load the report' });
    }
  });

  app.use('/api/erp', services.erpRoutes);
  app.use('/api/local-servers', services.localServerService.router);
  // Key-guarded sync-staleness alert (polled by scheduled GitHub Action).
  const { createSyncAlertRoute } = require('../local-servers/syncAlertRoute');
  app.use('/api/sync-alert', createSyncAlertRoute(pool));
  app.use('/api/vendor', services.vendorRoutes);
  app.use('/api/sync', services.syncService.router);
  app.use('/api/update', services.updaterService.router);
  registerJmsPlanReportRoute(app, pool);

  // Machine data (Modbus TCP ingestion + per-machine config)
  const { registerMachineDataRoutes } = require('../modules/machineData/registerMachineDataRoutes');
  registerMachineDataRoutes(app, pool);

  // Chat (WhatsApp-style messages between users; chat-widget.js on every page)
  const { registerChatRoutes } = require('../modules/chat/registerChatRoutes');
  registerChatRoutes(app, pool);

  // Pulse (machine-wise live job tracker behind PUBLIC/pulse.html)
  const { registerPulseRoutes } = require('../modules/pulse/registerPulseRoutes');
  registerPulseRoutes(app, pool);

  // Order Tracker (order wise / machine wise progress behind PUBLIC/order_tracker.html)
  const { registerOrderTrackerRoutes } = require('../modules/orderTracker/registerOrderTrackerRoutes');
  registerOrderTrackerRoutes(app, pool);

  // NPD Tracker (new product development stages behind PUBLIC/npd.html)
  const { registerNpdRoutes } = require('../modules/npd/registerNpdRoutes');
  registerNpdRoutes(app, pool);

  // Order Hold (Hold button on the Planning Excel View Timeline)
  const { registerOrderHoldRoutes } = require('../modules/orderHold/registerOrderHoldRoutes');
  registerOrderHoldRoutes(app, pool);
  // IT Helpdesk (tickets + IT tasks behind PUBLIC/it_helpdesk.html and the JMS Chat app)
  const { registerItHelpdeskRoutes } = require('../modules/itHelpdesk/registerItHelpdeskRoutes');
  registerItHelpdeskRoutes(app, pool);
  // KRA online (KRA check list: fill, review, approve, Joyo Excel; MAIN only)
  const { registerKraRoutes } = require('../modules/kra/registerKraRoutes');
  registerKraRoutes(app, pool);
  // Visitor management (gate QR form, approvals, security gate screen; MAIN only)
  const { registerVisitorRoutes } = require('../modules/visitors/registerVisitorRoutes');
  registerVisitorRoutes(app, pool);
  // Invoice Monitoring (inward invoices from the gate to H.O.; MAIN only)
  const { registerInvoiceRoutes } = require('../modules/invoices/registerInvoiceRoutes');
  registerInvoiceRoutes(app, pool);
  // Store Stock (item master, QR bin cards, inward / outward / count; MAIN and LOCAL)
  const { registerStoreRoutes } = require('../modules/store/registerStoreRoutes');
  registerStoreRoutes(app, pool);
  // HRMS phase 1: employee details, KRA goals + appraisal, "My HR" for the JMS Chat app
  const { registerHrmsRoutes } = require('../modules/hrms/registerHrmsRoutes');
  const hrms = registerHrmsRoutes(app, pool);
  // HRMS extras: org chart, employee documents, continuous feedback, potential (9-box)
  const { registerHrmsExtrasRoutes } = require('../modules/hrms/hrmsExtras');
  registerHrmsExtrasRoutes(app, pool, { notify: hrms.notify });
  // HRMS phase 2: attendance (punches, shifts, holidays, corrections) and leave
  const { registerHrmsAttendanceRoutes } = require('../modules/hrms/hrmsAttendance');
  const hrmsAttendance = registerHrmsAttendanceRoutes(app, pool, { notify: hrms.notify });
  // HRMS phase 3: payroll (salary, PF / ESIC / PT / LWF / TDS, payslips)
  const { registerHrmsPayrollRoutes } = require('../modules/hrms/hrmsPayroll');
  const hrmsPayroll = registerHrmsPayrollRoutes(app, pool, { notify: hrms.notify, attendance: hrmsAttendance });
  // HRMS phase 4: exit / full & final, gratuity, bonus, and recruitment (MAIN only, not synced).
  const { registerHrmsExitRoutes } = require('../modules/hrms/hrmsExit');
  const hrmsExit = registerHrmsExitRoutes(app, pool, { notify: hrms.notify, attendance: hrmsAttendance, payroll: hrmsPayroll });
  const { registerHrmsRecruitRoutes } = require('../modules/hrms/hrmsRecruit');
  registerHrmsRecruitRoutes(app, pool);
  // HRMS phase 5: phone punch (GPS + selfie) and biometric devices (eSSL / ZKTeco ADMS on /iclock, JSON push).
  const { registerHrmsPunchRoutes } = require('../modules/hrms/hrmsPunch');
  const hrmsPunch = registerHrmsPunchRoutes(app, pool, { attendance: hrmsAttendance });
  // HRMS phase 6: contract labour (contractors, workers, gate pass, muster, wages, contractor bill, CLRA registers).
  const { registerHrmsContractRoutes } = require('../modules/hrms/hrmsContract');
  registerHrmsContractRoutes(app, pool, { payroll: hrmsPayroll, punch: hrmsPunch });

  const { registerHrmsExpenseRoutes } = require('../modules/hrms/hrmsExpense');
  registerHrmsExpenseRoutes(app, pool, { notify: hrms.notify, payroll: hrmsPayroll, exit: hrmsExit });
  // Access Center: special rights, role templates and page access for User Management.
  const { registerAccessRoutes } = require('../modules/access/registerAccessRoutes');
  registerAccessRoutes(app, pool, { isMainServer: () => String(process.env.SERVER_TYPE || '').toUpperCase() !== 'LOCAL' });
  const { registerOnePageReportRoutes } = require('../modules/onePageReport/registerOnePageReportRoutes');
  registerOnePageReportRoutes(app, pool);

  // PDF Tools (PUBLIC/pdf_tools.html) - server fallback for Protect PDF on plain-http pages
  const { registerPdfToolsRoutes } = require('../modules/pdfTools/registerPdfToolsRoutes');
  registerPdfToolsRoutes(app);

  // Job Active Request (Request Active on the supervisor app queue; DPR > Job Active Request)
  const { registerJobActiveRequestRoutes } = require('../modules/jobActiveRequest/registerJobActiveRequestRoutes');
  registerJobActiveRequestRoutes(app, pool);

  // Billing Barcode (Purchase menu: carton labels for the TSC printer + Billing Printing Master)
  const { registerBillingBarcodeRoutes } = require('../modules/billingBarcode/registerBillingBarcodeRoutes');
  registerBillingBarcodeRoutes(app, pool);

  // Packing Masters (stations + item packing standard behind PUBLIC/packing_masters.html)
  const { registerPackingMasterRoutes } = require('../modules/packing/registerPackingMasterRoutes');
  registerPackingMasterRoutes(app, pool);
  const { registerPackingFloorRoutes } = require('../modules/packing/registerPackingFloorRoutes');
  registerPackingFloorRoutes(app, pool);
  const { registerPackingReportRoutes } = require('../modules/packing/registerPackingReportRoutes');
  registerPackingReportRoutes(app, pool);
  const { registerPackingBoxRoutes } = require('../modules/packing/registerPackingBoxRoutes');
  registerPackingBoxRoutes(app, pool);
  const { registerPackingHandoverRoutes } = require('../modules/packing/registerPackingHandoverRoutes');
  registerPackingHandoverRoutes(app, pool);
  const { registerPackingDispatchRoutes } = require('../modules/packing/registerPackingDispatchRoutes');
  registerPackingDispatchRoutes(app, pool);
  const { registerPackingTableRoutes } = require('../modules/packing/registerPackingTableRoutes');
  registerPackingTableRoutes(app, pool);
  const { registerPackingCrewRoutes } = require('../modules/packing/registerPackingCrewRoutes');
  registerPackingCrewRoutes(app, pool);
  const { registerPackingDayCloseRoutes } = require('../modules/packing/registerPackingDayCloseRoutes');
  registerPackingDayCloseRoutes(app, pool);
  const { registerPackingTableDayRoutes } = require('../modules/packing/registerPackingTableDayRoutes');
  registerPackingTableDayRoutes(app, pool);

  // ERP Masters copied from Smart Ops (Masters page ERP types; sync runs on MAIN)
  const { registerErpMastersRoutes } = require('../modules/erpMasters/registerErpMastersRoutes');
  registerErpMastersRoutes(app, pool);

  // Open Smart Ops from the menu, already signed in (MAIN only)
  const { registerSmartopsRoutes } = require('../modules/smartops/registerSmartopsRoutes');
  registerSmartopsRoutes(app, { isMainServer: () => String(process.env.SERVER_TYPE || '').toUpperCase() !== 'LOCAL' });

  // Product map: the job spine and role workspaces. Read-only, no database.
  const { registerPlatformRoutes } = require('../modules/platform/registerPlatformRoutes');
  registerPlatformRoutes(app);

  // Temporary Superadmin-only demo page: /order-sales-chart (sample data, no database).
  const { registerOrderSalesDemoRoutes } = require('../modules/orderSalesDemo/registerOrderSalesDemoRoutes');
  registerOrderSalesDemoRoutes(app, pool);

  return registerLegacyRoutes({ app, pool, config, services });
}

module.exports = registerRoutes;
module.exports.blockRetiredPublicFiles = blockRetiredPublicFiles;
