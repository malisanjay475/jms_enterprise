'use strict';

/**
 * NPD Tracker - PUBLIC/npd.html.
 *
 * New Product Development tracking sheet: one row per new product, one cell
 * per launch stage (mould received -> trials -> QC -> packing -> ERP -> mass
 * production -> price -> launch). Each stage cell is Pending / In Progress /
 * Complete / N/A; a few stages are dates. Every product carries an overall
 * status (Hold / Launched / Delayed / On Schedule / Ready To Launch / Cancelled), remarks, the
 * trial reports and the product photos taken after the trial.
 *
 * Everyone who can open the page can view the products of their own factories
 * (user_factories; superadmin and unmapped global / admin users see every
 * factory). Admin / superadmin edit every stage and delete products and child
 * moulds. PPC managers add
 * products and child moulds, set name / status / remarks and upload files.
 * Sales Co-ordinator only adds products and child moulds.
 * Department roles (DEPT_ROLES) edit only their department's stages
 * (STAGES[].depts), on products and child moulds alike.
 *
 * Every new product needs at least one child mould. Products and moulds carry
 * a product code; the colours for trials are picked by HO (admin). Marking
 * "Final mould received" complete also records who received the mould.
 *
 * A product can have child moulds: rows with parent_sync_id = the product's
 * sync_id, tracked through the same stages and shown under their product.
 * Every stage change needs a remark; stage_info[key] keeps the latest remark,
 * who changed it and when, and the date the stage was completed.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { getRequestUsername } = require('../../app/requestContext');
const { sendServerError } = require('../../app/httpErrors');
const accessEngine = require('../access/accessEngine');

/* Admin / superadmin edit everything and delete products / moulds.
   PPC managers also run the sheet itself (add products and moulds, name,
   status, remarks, files). */
const ADMIN_ROLES = new Set(['admin', 'superadmin']);
const SHEET_ROLES = new Set(['ppcassmanager', 'ppcmanager', 'srppcmanager']);
/* Sales Co-ordinator only adds new products and child moulds (no stage, status,
   remarks, file or delete rights). Matched loosely: 'sales_coordinator',
   'Sales Co-ordinator', 'Sales Coord.' all normalise to contain 'salescoord'. */
const ADD_ONLY_ROLE = /salescoord/;
/* Sales Co-ordinator H.O also does the H.O work: H.O stages, factory and the
   colours for trials ('sales_coordinator_ho', 'Sales Co-ordinator H.O'). */
const HO_ROLE = /^salescoord.*ho$/;

/* Department roles, matched on the role code or its label with everything but
   letters / digits removed (so 'sr__ppc_manager' and 'Sr. PPC Manager' are the
   same); a RegExp entry matches any role containing it (Purchase roles are
   created in Settings with varying names). Production (printing / tufting) is
   run by Moulding; W/H & Dispatch is the Dispatch Manager and Dispatch Executive; Packing is every packing role (Packing Manager, Packing Executive, ...). HO stages are admin and Sales Co-ordinator H.O. */
const DEPT_ROLES = {
  'Tool Room': ['toolroommanager'],
  Moulding: ['mouldingmanager'],
  Planning: ['srppcmanager', 'ppcmanager', 'ppcassmanager'],
  /* the whole PPC team (any PPC / Planning role, and Planner): used only where a
     stage names it, today RM & colour finalization */
  'PPC team': [/ppc/, /^planning/, 'planner'],
  /* 'quality' is the QC HOD role; Quality Ass. Manager is 'quality_ass__manager' */
  QC: ['quality', 'qchod', 'qualityhod', 'qualityassmanager', 'qualityasstmanager', 'qcassmanager'],
  Packing: [/packing/],
  Purchase: [/purchase/],
  Production: ['mouldingmanager'],
  'W/H': ['dispatchmanager', 'dispatchexecutive'],
  HO: [HO_ROLE]
};
const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const userKeys = u => [norm(u && u.role_code), norm(u && u.role_label)].filter(Boolean);
function roleDepts(u) {
  const keys = userKeys(u);
  return Object.keys(DEPT_ROLES).filter(d => DEPT_ROLES[d].some(k =>
    k instanceof RegExp ? keys.some(x => k.test(x)) : keys.includes(k)));
}

/* Columns of the NPD tracking sheet, in sheet order. type 'status' cells hold a
   stage state, type 'date' cells hold a YYYY-MM-DD date, type 'text' cells a short
   typed value (OR - JR number). Keep in sync with npd.html. */
const STAGES = [
  { key: 'mould_received', level: 'mould', type: 'status', group: 'Mould & Trial', label: 'Final mould received @ factory (Tool Room)', depts: ['Tool Room'] },
  { key: 'mould_trials', level: 'mould', type: 'status', group: 'Mould & Trial', label: 'Product mould final trials @ factory (Moulding)', depts: ['Moulding'] },
  { key: 'rm_colour', level: 'mould', type: 'status', group: 'Mould & Trial', label: 'RM & colour finalization (Planning / Moulding)', depts: ['Planning', 'Moulding', 'PPC team'] },
  { key: 'samples_ho', level: 'product', type: 'status', group: 'Mould & Trial', label: 'Final samples sent to HO for approval & photo shoot (QC)', depts: ['QC'] },
  { key: 'sample_approval_ho', level: 'product', type: 'status', group: 'Mould & Trial', label: 'Final sample approval from HO (HO)', depts: ['HO'] },
  { key: 'pilot_drop_test', level: 'product', type: 'status', group: 'Mould & Trial', label: 'Pilot run & drop test @ factory (Moulding / QC)', depts: ['Moulding', 'QC'] },
  { key: 'qc_approval_ho', level: 'product', type: 'status', group: 'Mould & Trial', label: 'Final QC approved after testing (QC)', depts: ['QC'] },
  { key: 'packing_material', level: 'product', type: 'status', group: 'Packing, BOM & ERP', label: 'Packing material finalization (Packing)', depts: ['Packing'] },
  { key: 'bom_approval', level: 'product', type: 'status', group: 'Packing, BOM & ERP', label: 'Product BOM finalization / approval (Planning)', depts: ['Planning'] },
  { key: 'packing_receiving', level: 'product', type: 'status', group: 'Packing, BOM & ERP', label: 'Packing material follow up & receiving @ factory (Purchase)', depts: ['Purchase'] },
  { key: 'or_jr_erp', level: 'product', type: 'status', group: 'Packing, BOM & ERP', label: 'OR making in ERP by H.O (HO)', depts: ['HO'] },
  { key: 'or_jr_erp_wh', level: 'product', type: 'status', group: 'Packing, BOM & ERP', label: 'OR - JR making in ERP by Warehouse (W/H)', depts: ['W/H'] },
  { key: 'or_jr_number', level: 'product', type: 'text', group: 'Packing, BOM & ERP', label: 'OR - JR Number (Planning)', depts: ['Planning', 'PPC team'] },
  { key: 'production_planning', level: 'product', type: 'status', group: 'Packing, BOM & ERP', label: 'Production planning as per OR-JR ERP (Planning)', depts: ['Planning'] },
  { key: 'jc_start_date', level: 'mould', type: 'date', group: 'Packing, BOM & ERP', label: 'Planned job card start date (Planning)', depts: ['Planning'] },
  { key: 'jc_end_date', level: 'mould', type: 'date', group: 'Packing, BOM & ERP', label: 'Planned job card completion date (Planning)', depts: ['Planning'] },
  { key: 'launch_date', level: 'product', type: 'date', group: 'Packing, BOM & ERP', label: 'Launch date finalization by Planning (Planning)', depts: ['Planning'] },
  { key: 'launch_date_ho', level: 'product', type: 'date', group: 'Packing, BOM & ERP', label: 'Launch Date (HO)', depts: ['HO'] },
  { key: 'mass_moulding', level: 'mould', type: 'status', group: 'Mass Production', label: 'Mass production - moulding (Moulding)', depts: ['Moulding'] },
  { key: 'mass_printing', level: 'product', type: 'status', group: 'Mass Production', label: 'Mass production - printing (Production)', depts: ['Production'] },
  { key: 'mass_tufting', level: 'product', type: 'status', group: 'Mass Production', label: 'Mass production - tufting (Production)', depts: ['Production'] },
  { key: 'mass_packaging', level: 'product', type: 'status', group: 'Mass Production', label: 'Mass production - packing (Packing)', depts: ['Packing'] },
  { key: 'fg_receiving', level: 'product', type: 'status', group: 'Mass Production', label: 'Finish goods receiving (W/H)', depts: ['W/H'] },
  { key: 'ex_factory_cost', level: 'product', type: 'status', group: 'Costing & Launch', label: 'Ex factory cost finalization (Planning)', depts: ['Planning'] },
  { key: 'price_final', level: 'product', type: 'status', group: 'Costing & Launch', label: 'Price finalization (HO)', depts: ['HO'] },
  { key: 'post_card_receiving', level: 'product', type: 'status', group: 'Costing & Launch', label: 'Final post card follow up & receiving by Planning (W/H & Dispatch)', depts: ['W/H'] },
  { key: 'post_card_making_ho', level: 'product', type: 'status', group: 'Costing & Launch', label: 'Post card making by H.O (HO)', depts: ['HO'] },
  { key: 'post_card_posting', level: 'product', type: 'status', group: 'Costing & Launch', label: 'Posting post card in new product launch group (W/H & Dispatch)', depts: ['W/H'] },
  { key: 'dispatch_date', level: 'product', type: 'date', group: 'Costing & Launch', label: 'Actual dispatch date (W/H & Dispatch)', depts: ['W/H'] }
];
/* Excel export: same words and colours as the page (Blue pending, Yellow in
   progress, Green complete, Red N/A) */
const STATE_STYLE = {
  pending: { text: 'Pending', fill: 'FFDBEAFE', font: 'FF1D4ED8' },
  in_progress: { text: 'In Progress', fill: 'FFFEF3C7', font: 'FFA16207' },
  complete: { text: 'Complete', fill: 'FFDCFCE7', font: 'FF15803D' },
  na: { text: 'N/A', fill: 'FFFEE2E2', font: 'FFB91C1C' }
};
const STATUS_STYLE = {
  Hold: { fill: 'FFF1F5F9', font: 'FF475569' },
  Launched: { fill: 'FFDCFCE7', font: 'FF15803D' },
  Delayed: { fill: 'FFFEE2E2', font: 'FFB91C1C' },
  'On Schedule': { fill: 'FFDBEAFE', font: 'FF1D4ED8' },
  'Ready To Launch': { fill: 'FFEDE9FE', font: 'FF6D28D9' },
  Cancelled: { fill: 'FFE5E7EB', font: 'FF374151' }
};
/* level: 'mould' stages are worked on each child mould and the product row
   shows their roll-up; 'product' stages are worked once on the product row. */
const STAGE_LEVEL = new Map(STAGES.map(s => [s.key, s.level]));
/* Product-row value of a mould stage, from its child moulds. Status: N/A when
   every mould is N/A, Complete when every mould is Complete or N/A, In Progress
   once any mould has started, else Pending. Dates: earliest start, latest end. */
function rollupStage(key, moulds) {
  const vals = (moulds || []).map(m => (m.stages || {})[key]);
  if (STAGE_TYPE.get(key) === 'date') {
    const d = vals.filter(isDate).sort();
    if (!d.length) return '';
    return key === 'jc_start_date' ? d[0] : d[d.length - 1];
  }
  const st = vals.map(v => STAGE_STATES.has(v) ? v : 'pending');
  if (!st.length) return 'pending';
  if (st.every(v => v === 'na')) return 'na';
  if (st.every(v => v === 'complete' || v === 'na')) return 'complete';
  if (st.some(v => v !== 'pending')) return 'in_progress';
  return 'pending';
}
const STAGE_TYPE = new Map(STAGES.map(s => [s.key, s.type]));
/* Remarks column: one line per row, every department in sheet order with its
   latest stage remark: "(Planning)P-1, check WIP stock- (Moulding)- (QC)ok".
   A stage's remark counts for its first department. */
const deptName = d => (d === 'HO' ? 'H.O' : d);
const REMARK_DEPTS = [...new Set(STAGES.map(s => s.depts[0]))];
function remarkLine(stageInfo) {
  const si = stageInfo || {};
  return REMARK_DEPTS.map(d => {
    const latest = STAGES.filter(s => s.depts[0] === d && si[s.key] && si[s.key].remarks)
      .map(s => si[s.key]).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0];
    return `(${deptName(d)})${latest ? latest.remarks : ''}`;
  }).join('- ');
}
const STAGE_STATES = new Set(['pending', 'in_progress', 'complete', 'na']);
/* stage whose completion also records who received it */
const RECEIVED_BY_STAGE = 'mould_received';
const PRODUCT_STATUSES = new Set(['', 'Hold', 'Launched', 'Delayed', 'On Schedule', 'Ready To Launch', 'Cancelled']);
/* only the main product is launched: a child mould cannot be set to Launched, and
   one saved earlier counts as no status (the stored value is left alone) */
const rowStatus = r => (r.parent_sync_id && r.status === 'Launched' ? '' : r.status || '');

const isNpdAdmin = u => !!u && ADMIN_ROLES.has(norm(u.role_code));
const isNpdHo = u => isNpdAdmin(u) || (!!u && userKeys(u).some(k => HO_ROLE.test(k)));
const isNpdSuperadmin = u => !!u && norm(u.role_code) === 'superadmin';
// Special right "npd.sheet_edit" in User Management (default: PPC roles, admin).
const canEditSheet = u => isNpdAdmin(u) || (!!u && accessEngine.hasRight(u, 'npd.sheet_edit'));
const canAddItems = u => canEditSheet(u) || (!!u && userKeys(u).some(k => ADD_ONLY_ROLE.test(k)));
/* trial reports and product images after trial are uploaded (and removed) by QC; admin too */
const canManageFiles = u => isNpdAdmin(u) || roleDepts(u).includes('QC');
const editableStageKeys = u => {
  if (!u) return [];
  if (isNpdAdmin(u)) return STAGES.map(s => s.key);
  const d = roleDepts(u);
  return STAGES.filter(s => s.depts.some(x => d.includes(x))).map(s => s.key);
};

const uploadRoot = path.join(__dirname, '../../../PUBLIC/uploads/npd');
fs.mkdirSync(uploadRoot, { recursive: true });

const REPORT_EXT = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.jpg', '.jpeg', '.png', '.webp']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadRoot,
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      cb(null, `npd-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    }
  }),
  limits: { fileSize: 20 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const allowed = req.params.kind === 'image' ? IMAGE_EXT : REPORT_EXT;
    cb(null, allowed.has(ext));
  }
});

const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const clean = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);
/* colours for trials: comma separated, each trimmed, no repeats */
const cleanColours = v => [...new Set((Array.isArray(v) ? v : String(v || '').split(','))
  .map(c => clean(c, 40)).filter(Boolean))].slice(0, 30).join(', ');
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/* Keep only known stage keys with valid values. */
function cleanStages(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [k, v] of Object.entries(input)) {
    const type = STAGE_TYPE.get(k);
    if (type === 'status' && STAGE_STATES.has(v)) out[k] = v;
    else if (type === 'date' && (v === '' || v === null)) out[k] = '';
    else if (type === 'date' && isDate(v)) out[k] = v;
    else if (type === 'text' && (v === null || typeof v === 'string' || typeof v === 'number')) out[k] = clean(v, 100);
  }
  return out;
}

function removeFile(filePath) {
  const full = path.join(uploadRoot, path.basename(String(filePath || '')));
  fs.promises.unlink(full).catch(() => {});
}

/* NPD replicates between MAIN and every LOCAL (services/sync.service.js), so rows
   are identified by sync_id, never the per-server serial id: a file links to its
   product by product_sync_id. sync.service calls this before its schema sweep so
   the tables exist (with their sync triggers) even where NPD was never opened. */
async function ensureNpdSchema(pool) {
  /* one string = one implicit transaction, so the lock holds until the end and
     several workers starting together don't race on CREATE / ALTER */
  await pool.query(`
    SELECT pg_advisory_xact_lock(hashtext('npd_schema'));
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE TABLE IF NOT EXISTS npd_products (
      id SERIAL PRIMARY KEY,
      sr_no TEXT,
      product_name TEXT NOT NULL,
      stages JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS npd_files (
      id SERIAL PRIMARY KEY,
      product_id INTEGER,
      kind TEXT NOT NULL,
      file_path TEXT NOT NULL,
      original_name TEXT,
      uploaded_by TEXT,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE npd_products ADD COLUMN IF NOT EXISTS sync_id UUID DEFAULT gen_random_uuid();
    UPDATE npd_products SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_npd_products ON npd_products(sync_id);
    ALTER TABLE npd_files ADD COLUMN IF NOT EXISTS sync_id UUID DEFAULT gen_random_uuid();
    ALTER TABLE npd_files ADD COLUMN IF NOT EXISTS product_sync_id UUID;
    ALTER TABLE npd_files ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    UPDATE npd_files SET sync_id = gen_random_uuid() WHERE sync_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_id_npd_files ON npd_files(sync_id);
    /* v1.115 linked files by the serial product_id with a cascading FK: fill the
       sync link once, then drop the FK (a file can arrive before its product) */
    UPDATE npd_files f SET product_sync_id = p.sync_id
      FROM npd_products p WHERE f.product_sync_id IS NULL AND f.product_id = p.id;
    ALTER TABLE npd_files DROP CONSTRAINT IF EXISTS npd_files_product_id_fkey;
    ALTER TABLE npd_files ALTER COLUMN product_id DROP NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_npd_files_product_sync ON npd_files(product_sync_id);
    /* child moulds point at their product; stage_info = per stage remark / completion date */
    ALTER TABLE npd_products ADD COLUMN IF NOT EXISTS parent_sync_id UUID;
    ALTER TABLE npd_products ADD COLUMN IF NOT EXISTS stage_info JSONB NOT NULL DEFAULT '{}'::jsonb;
    CREATE INDEX IF NOT EXISTS idx_npd_products_parent ON npd_products(parent_sync_id);
    ALTER TABLE npd_products ADD COLUMN IF NOT EXISTS product_code TEXT NOT NULL DEFAULT '';
    ALTER TABLE npd_products ADD COLUMN IF NOT EXISTS trial_colours TEXT NOT NULL DEFAULT '';
      ALTER TABLE npd_products ADD COLUMN IF NOT EXISTS factory TEXT NOT NULL DEFAULT '';

    /* Sr No: MAIN and a LOCAL can both hand out the same next number while apart.
       MAIN decides: a row arriving with a number another product already has gets
       the next free one, and updated_at moves so the new number syncs back out. */
    CREATE OR REPLACE FUNCTION npd_unique_sr_no() RETURNS trigger AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('npd_sr_no'));
      IF NEW.sr_no IS NOT NULL AND EXISTS (
           SELECT 1 FROM npd_products
            WHERE sr_no = NEW.sr_no AND sync_id IS DISTINCT FROM NEW.sync_id) THEN
        NEW.sr_no := (SELECT (COALESCE(MAX(NULLIF(regexp_replace(sr_no, '[^0-9]', '', 'g'), '')::bigint), 0) + 1)::text
                        FROM npd_products);
        NEW.updated_at := NOW();
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS trg_npd_unique_sr_no ON npd_products;
    ${String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL' ? '' : `
    CREATE TRIGGER trg_npd_unique_sr_no BEFORE INSERT OR UPDATE OF sr_no ON npd_products
      FOR EACH ROW EXECUTE FUNCTION npd_unique_sr_no();
    /* duplicates already here: the oldest keeps its number, the others are renumbered */
    UPDATE npd_products p SET sr_no = p.sr_no
     WHERE EXISTS (SELECT 1 FROM npd_products o WHERE o.sr_no = p.sr_no AND o.id < p.id);
    /* A LOCAL pulls only rows changed since its last pull (one watermark for all
       tables), so products made before NPD joined sync never reached it. Mark them
       changed once; every LOCAL then pulls the whole list on its next cycle. */
    CREATE TABLE IF NOT EXISTS server_config (key TEXT PRIMARY KEY, value TEXT);
    DO $$
    BEGIN
      INSERT INTO server_config (key, value) VALUES ('NPD_SYNC_RESEND_V1', NOW()::text);
      UPDATE npd_products SET updated_at = NOW();
      UPDATE npd_files SET updated_at = NOW();
    EXCEPTION WHEN unique_violation THEN NULL; /* already done */
    END $$;`}
  `);
}

/* One-time data move for the Product / Mould split (MAIN only, so it runs once
   and syncs out): the old combined printing / tufting stage is copied to the
   new tufting stage, and every product stage worked on the moulds so far is
   copied up to its product row (roll-up rule) when the product has no value. */
async function migrateNpdLevels(pool) {
  if (String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL') return;
  await pool.query('CREATE TABLE IF NOT EXISTS server_config (key TEXT PRIMARY KEY, value TEXT)');
  const flag = await pool.query(
    `INSERT INTO server_config (key, value) VALUES ('NPD_LEVELS_V1', NOW()::text)
     ON CONFLICT (key) DO NOTHING RETURNING key`);
  if (!flag.rowCount) return;
  await pool.query(`UPDATE npd_products
     SET stages = stages || jsonb_build_object('mass_tufting', stages->'mass_printing'),
         stage_info = CASE WHEN stage_info ? 'mass_printing'
           THEN stage_info || jsonb_build_object('mass_tufting', stage_info->'mass_printing') ELSE stage_info END,
         updated_at = NOW()
   WHERE stages ? 'mass_printing' AND NOT stages ? 'mass_tufting'`);
  const all = (await pool.query('SELECT id, sync_id, parent_sync_id, stages FROM npd_products')).rows;
  const productKeys = STAGES.filter(s => s.level === 'product').map(s => s.key);
  for (const p of all.filter(r => !r.parent_sync_id)) {
    const kids = all.filter(c => String(c.parent_sync_id) === String(p.sync_id));
    const add = {};
    for (const k of productKeys) {
      if ((p.stages || {})[k] !== undefined) continue;
      if (!kids.some(c => (c.stages || {})[k] !== undefined)) continue;
      add[k] = rollupStage(k, kids);
    }
    if (Object.keys(add).length) {
      await pool.query('UPDATE npd_products SET stages = stages || $1::jsonb, updated_at = NOW() WHERE id = $2',
        [JSON.stringify(add), p.id]);
    }
  }
}

/* One-time data move (MAIN only, syncs out) for a stage moved from the child
   moulds to the product row. A product with no value of its own gets its
   moulds' roll-up and the latest mould remark; the moulds keep theirs. */
async function moveStageToProduct(pool, key, flagKey) {
  if (String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL') return;
  await pool.query('CREATE TABLE IF NOT EXISTS server_config (key TEXT PRIMARY KEY, value TEXT)');
  const flag = await pool.query(
    `INSERT INTO server_config (key, value) VALUES ($1, NOW()::text)
     ON CONFLICT (key) DO NOTHING RETURNING key`, [flagKey]);
  if (!flag.rowCount) return;
  const all = (await pool.query('SELECT id, sync_id, parent_sync_id, stages, stage_info FROM npd_products')).rows;
  for (const p of all.filter(r => !r.parent_sync_id)) {
    if ((p.stages || {})[key] !== undefined) continue;
    const kids = all.filter(c => String(c.parent_sync_id) === String(p.sync_id));
    if (!kids.some(c => (c.stages || {})[key] !== undefined)) continue;
    const info = kids.map(c => (c.stage_info || {})[key]).filter(Boolean)
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0];
    await pool.query(
      'UPDATE npd_products SET stages = stages || $1::jsonb, stage_info = stage_info || $2::jsonb, updated_at = NOW() WHERE id = $3',
      [JSON.stringify({ [key]: rollupStage(key, kids) }), JSON.stringify(info ? { [key]: info } : {}), p.id]);
  }
}
/* Pilot run & drop test: product wise since v1.193.0 (QC HOD / Quality Ass. Manager) */
const migrateNpdPilotToProduct = pool => moveStageToProduct(pool, 'pilot_drop_test', 'NPD_PILOT_PRODUCT_V1');
/* Final QC approved after testing: product wise since v1.210.1 */
const migrateNpdQcApprovalToProduct = pool => moveStageToProduct(pool, 'qc_approval_ho', 'NPD_QC_APPROVAL_PRODUCT_V1');

/* Factories a user may see in NPD, by name. Superadmin, and a global or admin
   user with no factory ticked, see every factory (all = true). */
async function npdFactoryScope(pool, u) {
  if (!u) return { all: false, names: [] };
  const active = async () => (await pool.query('SELECT name FROM factories WHERE COALESCE(is_active, TRUE) ORDER BY id')).rows.map(r => r.name);
  if (isNpdSuperadmin(u)) return { all: true, names: await active() };
  const mine = (await pool.query(
    `SELECT f.name FROM factories f JOIN user_factories uf ON uf.factory_id = f.id
      WHERE uf.user_id = $1 AND COALESCE(f.is_active, TRUE) ORDER BY f.id`, [u.id])).rows.map(r => r.name);
  if (!mine.length && (u.global_access === true || isNpdAdmin(u))) return { all: true, names: await active() };
  return { all: false, names: mine };
}
const facKey = v => String(v || '').trim().toLowerCase();
/* Product blocks (product + its child moulds) a user may see. A block belongs
   to every factory set on the product or one of its moulds. A block with no
   factory yet is seen by all-factory users, H.O (who sets the factory) and
   whoever added it. `only` narrows to one factory name. */
function scopeProducts(rows, scope, u, only) {
  const allowed = new Set((scope.names || []).map(facKey));
  const want = only ? facKey(only) : '';
  const kids = new Map();
  rows.forEach(r => {
    if (!r.parent_sync_id) return;
    const k = String(r.parent_sync_id);
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(r);
  });
  const out = [];
  rows.filter(r => !r.parent_sync_id).forEach(p => {
    const block = [p, ...(kids.get(String(p.sync_id)) || [])];
    const facs = [...new Set(block.map(r => facKey(r.factory)).filter(Boolean))];
    const ok = facs.length
      ? facs.some(f => (scope.all || allowed.has(f)) && (!want || f === want))
      : !want && (scope.all || isNpdHo(u) || (!!u && p.created_by === u.username));
    if (ok) out.push(...block);
  });
  return out;
}

/* Sr No for a list: place of each product in the chosen factory's list, 1, 2, 3 ...
   with no gaps. All factories: grouped by the product's factory (else its first
   mould's) in factory master order, numbered straight through. Returns the
   products in that order and Map(id -> number). Same rule as npd.html. */
function npdSerials(rows, facNames, factory) {
  const parents = rows.filter(r => !r.parent_sync_id).sort((a, b) => a.id - b.id);
  let list = parents;
  if (!factory && (facNames || []).length > 1) {
    const kids = new Map();
    rows.forEach(r => { if (r.parent_sync_id) { const k = String(r.parent_sync_id); if (!kids.has(k)) kids.set(k, []); kids.get(k).push(r); } });
    const home = p => p.factory || ((kids.get(String(p.sync_id)) || []).find(k => k.factory) || {}).factory || '';
    const order = f => { const i = facNames.findIndex(n => facKey(n) === facKey(f)); return i < 0 ? (f ? facNames.length : facNames.length + 1) : i; };
    list = parents.map((p, i) => ({ p, i, o: order(home(p)) })).sort((a, b) => a.o - b.o || a.i - b.i).map(x => x.p);
  }
  return { list, sr: new Map(list.map((p, i) => [p.id, i + 1])) };
}

/* One-time (MAIN only; users sync out to the factories): every Dispatch Manager /
   Dispatch Executive user whose app list leaves NPD out gets NPD ticked, so they
   can open the tracker and fill the W/H & Dispatch stages. Matched on the role
   code or the role name, letters and digits only. Users with no app list already
   see every app and are left alone. */
const NPD_ACCESS_ROLES = ['dispatchmanager', 'dispatchexecutive'];
async function grantNpdAccessToDispatch(pool) {
  const norm = sql => `lower(regexp_replace(COALESCE(${sql}, ''), '[^a-zA-Z0-9]', '', 'g'))`;
  return grantNpdAccess(pool, 'NPD_DISPATCH_ACCESS_V1', 'dispatch',
    `(${norm('x.role_code')} = ANY($1) OR ${norm('ro.label')} = ANY($1))`, [NPD_ACCESS_ROLES]);
}
/* Same one-time grant for every packing role (code or name containing "packing"). */
async function grantNpdAccessToPacking(pool) {
  const norm = sql => `lower(regexp_replace(COALESCE(${sql}, ''), '[^a-zA-Z0-9]', '', 'g'))`;
  return grantNpdAccess(pool, 'NPD_PACKING_ACCESS_V1', 'packing',
    `(${norm('x.role_code')} LIKE '%packing%' OR ${norm('ro.label')} LIKE '%packing%')`, []);
}
async function grantNpdAccess(pool, flagKey, who, matchSql, params) {
  if (String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL') return [];
  await pool.query('CREATE TABLE IF NOT EXISTS server_config (key TEXT PRIMARY KEY, value TEXT)');
  const flag = await pool.query(
    `INSERT INTO server_config (key, value) VALUES ($1, NOW()::text)
     ON CONFLICT (key) DO NOTHING RETURNING key`, [flagKey]);
  if (!flag.rowCount) return [];
  const r = await pool.query(
    `UPDATE users u
        SET permissions = CASE
              WHEN jsonb_typeof(u.permissions->'__apps') = 'object'
                THEN jsonb_set(u.permissions, '{__apps,npd}', 'true'::jsonb)
              ELSE jsonb_set(u.permissions, '{app_access,npd}', 'true'::jsonb) END,
            updated_at = NOW()
       FROM (SELECT x.id FROM users x LEFT JOIN roles ro ON ro.code = x.role_code
              WHERE ${matchSql}) m
      WHERE u.id = m.id
        AND (jsonb_typeof(u.permissions->'__apps') = 'object' AND (u.permissions->'__apps'->'npd') IS DISTINCT FROM 'true'::jsonb
          OR jsonb_typeof(u.permissions->'__apps') IS DISTINCT FROM 'object'
             AND jsonb_typeof(u.permissions->'app_access') = 'object' AND (u.permissions->'app_access'->'npd') IS DISTINCT FROM 'true'::jsonb)
      RETURNING u.username`, params);
  if (r.rowCount) console.log(`[NPD] NPD access given to ${who} users: ${r.rows.map(x => x.username).join(', ')}`);
  return r.rows.map(x => x.username);
}

function registerNpdRoutes(app, pool) {
  let ready = null;
  function ensureTables() {
    if (!ready) ready = ensureNpdSchema(pool).then(() => migrateNpdLevels(pool)).then(() => migrateNpdPilotToProduct(pool)).then(() => migrateNpdQcApprovalToProduct(pool)).catch(err => { ready = null; throw err; });
    return ready;
  }
  /* MAIN: give the dispatch users NPD access soon after start, not only when someone opens NPD */
  if (String(process.env.SERVER_TYPE || '').toUpperCase() !== 'LOCAL' && process.env.NODE_ENV !== 'test') {
    setTimeout(() => grantNpdAccessToDispatch(pool).catch(err => console.warn('[NPD] dispatch access:', err.message))
      .then(() => grantNpdAccessToPacking(pool)).catch(err => console.warn('[NPD] packing access:', err.message)), 20000).unref();
  }
  /* LOCAL: send the change to MAIN now instead of waiting for the next cycle */
  const pushNow = () => {
    if (String(process.env.SERVER_TYPE || '').toUpperCase() !== 'LOCAL') return;
    try { require('../../../services/sync.service').triggerSync(); } catch (_) { /* sync not loaded */ }
  };

  async function sessionUser(req) {
    const username = getRequestUsername(req);
    if (!username) return null;
    const r = await pool.query(
      `SELECT u.id, u.username, u.role_code, u.global_access, r.label AS role_label
         FROM users u LEFT JOIN roles r ON r.code = u.role_code
        WHERE u.username = $1 LIMIT 1`, [username]);
    return r.rows[0] || null;
  }
  const isAdmin = isNpdAdmin;
  const canEdit = canEditSheet;
  /* stage keys this user may change */
  const editableStages = editableStageKeys;

  async function requireEditor(req, res) {
    const u = await sessionUser(req);
    if (!u) { res.status(401).json({ ok: false, error: 'Unauthorized' }); return null; }
    if (!canEdit(u)) { res.status(403).json({ ok: false, error: 'Only admin and PPC managers can do this in NPD' }); return null; }
    return u;
  }
  async function requireFileManager(req, res) {
    const u = await sessionUser(req);
    if (!u) { res.status(401).json({ ok: false, error: 'Unauthorized' }); return null; }
    if (!canManageFiles(u)) { res.status(403).json({ ok: false, error: 'Only admin and QC can upload trial reports and images in NPD' }); return null; }
    return u;
  }
  async function requireAdder(req, res) {
    const u = await sessionUser(req);
    if (!u) { res.status(401).json({ ok: false, error: 'Unauthorized' }); return null; }
    if (!canAddItems(u)) { res.status(403).json({ ok: false, error: 'Only admin, PPC managers and Sales Co-ordinator can add NPD products' }); return null; }
    return u;
  }

  app.get('/api/npd/products', async (req, res) => {
    try {
      await ensureTables();
      const u = await sessionUser(req);
      const [products, files, scope] = await Promise.all([
        pool.query('SELECT * FROM npd_products ORDER BY id'),
        pool.query('SELECT id, product_sync_id, kind, file_path, original_name, uploaded_by, uploaded_at FROM npd_files ORDER BY uploaded_at, id'),
        npdFactoryScope(pool, u)
      ]);
      const master = !isNpdHo(u) ? [] : scope.all ? scope.names
        : (await pool.query('SELECT name FROM factories WHERE COALESCE(is_active, TRUE) ORDER BY id')).rows.map(r => r.name);
      const byProduct = new Map();
      files.rows.forEach(f => {
        const k = String(f.product_sync_id);
        if (!byProduct.has(k)) byProduct.set(k, []);
        byProduct.get(k).push({ ...f, url: `/uploads/npd/${path.basename(f.file_path)}` });
      });
      res.json({
        ok: true,
        can_edit: canEdit(u),
        can_add: canAddItems(u),
        can_delete: isAdmin(u),
        can_files: canManageFiles(u),
        can_colours: isNpdHo(u),
        editable_stages: editableStages(u),
        departments: u ? (isAdmin(u) ? ['All'] : roleDepts(u)) : [],
        /* factories this user may switch between; all = every factory */
        factories: scope.names,
        all_factories: scope.all,
        /* factory master for H.O's Factory column (saves the page a second call) */
        factory_master: master,
        data: scopeProducts(products.rows, scope, u).map(p => ({ ...p, files: byProduct.get(String(p.sync_id)) || [] }))
      });
    } catch (err) { sendServerError(res, err); }
  });

  /* Excel copy of the tracker, colour coded like the page. Takes the page's
     filters: status ('' = all, 'No status' = blank) and q (product / Sr No search). */
  app.get('/api/npd/export.xlsx', async (req, res) => {
    try {
      await ensureTables();
      const u = await sessionUser(req);
      if (!u) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const status = clean(req.query.status, 40);
      const factory = clean(req.query.factory, 120);
      const q = clean(req.query.q, 100).toLowerCase();
      const [all, files, scope] = await Promise.all([
        pool.query('SELECT * FROM npd_products ORDER BY id'),
        pool.query('SELECT product_sync_id, kind, COUNT(*)::int AS n FROM npd_files GROUP BY product_sync_id, kind'),
        npdFactoryScope(pool, u)
      ]);
      const products = { rows: scopeProducts(all.rows, scope, u, factory) };
      const count = new Map(files.rows.map(f => [`${f.product_sync_id}:${f.kind}`, f.n]));
      const { list: ordered, sr } = npdSerials(products.rows, scope.names, factory);
      const parents = ordered.filter(p =>
        (!status || (p.status || 'No status') === status) &&
        (!q || String(sr.get(p.id)) === q || [p, ...products.rows.filter(c => String(c.parent_sync_id) === String(p.sync_id))]
          .some(x => `${x.product_name} ${x.product_code || ''}`.toLowerCase().includes(q))));
      /* moulds are numbered under their product: 3.1, 3.2 ... */
      const srOf = new Map();
      parents.forEach(p => {
        srOf.set(p.id, sr.get(p.id));
        products.rows.filter(c => String(c.parent_sync_id) === String(p.sync_id)).forEach((c, i) => srOf.set(c.id, `${sr.get(p.id)}.${i + 1}`));
      });
      /* each product followed by its child moulds */
      const rows = parents.flatMap(p => [p, ...products.rows.filter(c => String(c.parent_sync_id) === String(p.sync_id))]);

      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      wb.creator = 'JMS';
      const ws = wb.addWorksheet('NPD Tracker', { views: [{ state: 'frozen', xSplit: 6, ySplit: 3 }] });
      const S0 = 7; /* first stage column */
      const head = ['Sr No', 'Level', 'Product / Mould', 'Factory (HO)', 'Product code', 'Colour details for trials (HO)', ...STAGES.map(s => s.label), 'Status', 'Remarks', 'Trial reports', 'Images', 'Last updated by', 'Last updated'];
      const last = head.length;
      const thin = { style: 'thin', color: { argb: 'FFCBD5E1' } };
      const border = { top: thin, left: thin, bottom: thin, right: thin };
      const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

      ws.mergeCells(1, 1, 1, last);
      const title = ws.getCell(1, 1);
      title.value = `NPD Tracker - exported ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}` +
        (factory ? ` - factory: ${factory}` : '') + (status ? ` - status: ${status === 'No status' ? 'Pending' : status}` : '') + (q ? ` - search: ${q}` : '');
      title.font = { bold: true, size: 14 };

      /* row 2: stage group bands over their columns */
      for (let c = 0; c < STAGES.length;) {
        let e = c;
        while (e + 1 < STAGES.length && STAGES[e + 1].group === STAGES[c].group) e++;
        ws.mergeCells(2, c + S0, 2, e + S0);
        const g = ws.getCell(2, c + S0);
        g.value = STAGES[c].group.toUpperCase();
        g.font = { bold: true, color: { argb: 'FF334155' } };
        g.alignment = { horizontal: 'center' };
        g.fill = fill('FFE2E8F0');
        c = e + 1;
      }
      const hr = ws.getRow(3);
      hr.values = head;
      hr.height = 60;
      hr.eachCell(c => {
        c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = fill('FF0F172A');
        c.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
        c.border = border;
      });

      rows.forEach(p => {
        const isMould = !!p.parent_sync_id;
        const kids = isMould ? [] : products.rows.filter(c => String(c.parent_sync_id) === String(p.sync_id));
        /* product row: mould stages are the roll-up of its moulds */
        const st = { ...(p.stages || {}) };
        if (!isMould) STAGES.forEach(s => { if (s.level === 'mould') st[s.key] = rollupStage(s.key, kids); });
        const info = p.stage_info || {};
        /* stage that does not belong to this row's level: left blank and greyed */
        const off = s => s.level !== (isMould ? 'mould' : 'product');
        const vals = [srOf.get(p.id), isMould ? 'Mould' : 'Product',
          p.parent_sync_id ? `   ↳ Mould: ${p.product_name}` : p.product_name, p.factory || '', p.product_code || '', p.trial_colours || ''];
        STAGES.forEach(s => {
          const v = st[s.key];
          if (off(s)) vals.push(null);
          else if (s.type === 'date') vals.push(v ? new Date(v + 'T00:00:00Z') : null);
          else if (s.type === 'text') vals.push(v || '');
          else {
            const done = v === 'complete' && info[s.key] && info[s.key].completed_on;
            const rb = s.key === RECEIVED_BY_STAGE && v === 'complete' && info[s.key] && info[s.key].received_by;
            vals.push((STATE_STYLE[v] || STATE_STYLE.pending).text + (done ? ` (${done})` : '') + (rb ? ` - by ${rb}` : ''));
          }
        });
        vals.push(rowStatus(p), [remarkLine(p.stage_info), p.remarks].filter(Boolean).join('\n'), count.get(`${p.sync_id}:report`) || 0, count.get(`${p.sync_id}:image`) || 0,
          p.updated_by || '', p.updated_at ? new Date(p.updated_at) : null);
        const r = ws.addRow(vals);
        r.eachCell({ includeEmpty: true }, (c, col) => {
          c.border = border;
          c.alignment = { vertical: 'middle', wrapText: col === 3 || col === 6 || col === STAGES.length + S0 + 1 };
          const s = STAGES[col - S0];
          if (s && off(s)) {
            c.fill = fill('FFE5E7EB');
          } else if (s && s.type === 'status') {
            const k = STATE_STYLE[st[s.key]] || STATE_STYLE.pending;
            c.fill = fill(k.fill);
            c.font = { bold: true, color: { argb: k.font } };
            c.alignment = { horizontal: 'center', vertical: 'middle' };
          } else if (s && s.type === 'text') {
            c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
          } else if (s) {
            c.numFmt = 'dd-mmm-yy';
            c.alignment = { horizontal: 'center', vertical: 'middle' };
          }
        });
        STAGES.forEach((s, i) => {
          if (off(s)) return;
          const rm = (p.stage_info || {})[s.key];
          if (rm && rm.remarks) r.getCell(i + S0).note = `${rm.remarks}${rm.by ? ` - ${rm.by}` : ''}`;
        });
        r.getCell(3).font = { bold: !p.parent_sync_id, italic: !!p.parent_sync_id };
        const ps = STATUS_STYLE[rowStatus(p)];
        if (ps) {
          const c = r.getCell(STAGES.length + S0);
          c.fill = fill(ps.fill);
          c.font = { bold: true, color: { argb: ps.font } };
        }
        r.getCell(last).numFmt = 'dd-mmm-yy hh:mm';
      });

      ws.getColumn(1).width = 7;
      ws.getColumn(2).width = 10;
      ws.getColumn(3).width = 34;
      ws.getColumn(4).width = 14;
      ws.getColumn(5).width = 16;
      ws.getColumn(6).width = 22;
      STAGES.forEach((s, i) => { ws.getColumn(i + S0).width = s.type === 'date' ? 13 : 15; });
      ws.getColumn(STAGES.length + S0).width = 14;
      ws.getColumn(STAGES.length + S0 + 1).width = 40;
      [STAGES.length + S0 + 2, STAGES.length + S0 + 3].forEach(c => { ws.getColumn(c).width = 10; });
      ws.getColumn(last - 1).width = 16;
      ws.getColumn(last).width = 17;
      if (rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + rows.length, column: last } };

      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="NPD_Tracker_${day}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (err) { sendServerError(res, err); }
  });

  app.post('/api/npd/products', async (req, res) => {
    try {
      await ensureTables();
      const u = await requireAdder(req, res);
      if (!u) return;
      const name = clean(req.body?.product_name, 300);
      if (!name) return res.status(400).json({ ok: false, error: 'Product name is required' });
      const status = clean(req.body?.status, 40);
      const code = clean(req.body?.product_code, 60);
      /* factory picked in the page's factory switch: kept for H.O, or when it is one of the user's factories */
      let factory = clean(req.body?.factory, 120);
      if (factory && !isNpdHo(u)) {
        const scope = await npdFactoryScope(pool, u);
        if (!scope.all && !scope.names.some(n => facKey(n) === facKey(factory))) factory = '';
      }
      /* child mould of an existing product: no Sr No of its own */
      const parentId = parseInt(req.body?.parent_id, 10);
      if (parentId) {
        const par = await pool.query('SELECT sync_id, parent_sync_id FROM npd_products WHERE id = $1', [parentId]);
        if (!par.rows.length || par.rows[0].parent_sync_id) return res.status(400).json({ ok: false, error: 'Parent product not found' });
        const c = await pool.query(
          `INSERT INTO npd_products (sr_no, product_name, product_code, parent_sync_id, created_by, updated_by)
           VALUES (NULL, $1, $2, $3, $4, $4) RETURNING *`, [name, code, par.rows[0].sync_id, u.username]);
        pushNow();
        return res.json({ ok: true, data: { ...c.rows[0], files: [] } });
      }
      /* a new product needs at least one child mould: [{ name, code }] (plain names still accepted) */
      const moulds = (Array.isArray(req.body?.moulds) ? req.body.moulds : [])
        .map(m => (m && typeof m === 'object') ? { name: clean(m.name, 300), code: clean(m.code, 60) } : { name: clean(m, 300), code: '' })
        .filter(m => m.name).slice(0, 50);
      if (!moulds.length) return res.status(400).json({ ok: false, error: 'Add at least one child mould - a product cannot be created without a mould' });
      /* Sr No is automatic: one more than the highest number used so far. */
      const r = await pool.query(
        `INSERT INTO npd_products (sr_no, product_name, product_code, trial_colours, stages, status, remarks, created_by, updated_by, factory)
         VALUES ((SELECT (COALESCE(MAX(NULLIF(regexp_replace(sr_no, '[^0-9]', '', 'g'), '')::bigint), 0) + 1)::text
                    FROM npd_products),
                 $1, $2, $3, $4, $5, $6, $7, $7, $8) RETURNING *`,
        [name, code, isNpdHo(u) ? cleanColours(req.body?.trial_colours) : '', JSON.stringify(cleanStages(req.body?.stages)),
          PRODUCT_STATUSES.has(status) ? status : '', clean(req.body?.remarks, 2000), u.username, factory]
      );
      const out = [{ ...r.rows[0], files: [] }];
      for (const m of moulds) {
        const c = await pool.query(
          `INSERT INTO npd_products (sr_no, product_name, product_code, parent_sync_id, created_by, updated_by)
           VALUES (NULL, $1, $2, $3, $4, $4) RETURNING *`, [m.name, m.code, r.rows[0].sync_id, u.username]);
        out.push({ ...c.rows[0], files: [] });
      }
      pushNow();
      res.json({ ok: true, data: out[0], children: out.slice(1) });
    } catch (err) { sendServerError(res, err); }
  });

  /* Partial update: any of product_name, product_code, status, remarks,
     trial_colours (admin = HO only), stages (merged).
     Sheet owners may send anything; department users only stages of their
     department. Every stage in the body needs a remark in stage_remarks. */
  app.put('/api/npd/products/:id', async (req, res) => {
    try {
      await ensureTables();
      const u = await sessionUser(req);
      if (!u) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const id = parseInt(req.params.id, 10);
      const b = req.body || {};
      const owner = canEdit(u);
      if (!owner && (b.product_name !== undefined || b.product_code !== undefined || b.status !== undefined || b.remarks !== undefined)) {
        return res.status(403).json({ ok: false, error: 'Only admin and PPC managers can change product name, code, status or remarks' });
      }
      if (b.factory !== undefined && !isNpdHo(u)) {
        return res.status(403).json({ ok: false, error: 'Only H.O (admin) can set the factory' });
      }
      if (b.trial_colours !== undefined && !isNpdHo(u)) {
        return res.status(403).json({ ok: false, error: 'Only H.O (admin) can set the colours for trials' });
      }
      let stageInfo = null;
      if (b.stages !== undefined) {
        const allowed = new Set(editableStages(u));
        const keys = Object.keys(b.stages || {});
        if (!keys.length) return res.status(400).json({ ok: false, error: 'Nothing to update' });
        const denied = keys.find(k => !allowed.has(k));
        if (denied) {
          const s = STAGES.find(x => x.key === denied);
          return res.status(403).json({ ok: false, error: `You cannot edit "${s ? s.label : denied}" - only ${s ? s.depts.join(' / ') : 'its department'} can` });
        }
        /* a remark is optional; without one the stage keeps its last remark */
        const remarks = b.stage_remarks || {};
        const cur = await pool.query('SELECT stages, stage_info, parent_sync_id FROM npd_products WHERE id = $1', [id]);
        if (!cur.rows.length) return res.status(404).json({ ok: false, error: 'Product not found' });
        const rowLevel = cur.rows[0].parent_sync_id ? 'mould' : 'product';
        const wrong = keys.find(k => STAGE_LEVEL.get(k) !== rowLevel);
        if (wrong) {
          const s = STAGES.find(x => x.key === wrong);
          return res.status(400).json({ ok: false, error: `"${s ? s.label : wrong}" is filled on the ${rowLevel === 'mould' ? 'main product' : 'child mould'} row` });
        }
        const cleaned = cleanStages(b.stages);
        if (Object.keys(cleaned).length !== keys.length) return res.status(400).json({ ok: false, error: 'Invalid stage value' });
        const receivedBy = clean(b.received_by, 100);
        if (cleaned[RECEIVED_BY_STAGE] === 'complete' && !receivedBy) {
          return res.status(400).json({ ok: false, error: 'Enter the name of who received the mould' });
        }
        stageInfo = {};
        const prevInfo = cur.rows[0].stage_info || {};
        const prevStages = cur.rows[0].stages || {};
        const now = new Date().toISOString();
        for (const k of keys) {
          const old = prevInfo[k] || {};
          const v = cleaned[k];
          let completedOn = old.completed_on || null;
          if (STAGE_TYPE.get(k) === 'status') {
            if (v !== 'complete') completedOn = null;
            else if (prevStages[k] !== 'complete' || !completedOn) completedOn = todayIST();
          }
          stageInfo[k] = { remarks: clean(remarks[k], 1000) || old.remarks || '', by: u.username, at: now, completed_on: completedOn };
          if (k === RECEIVED_BY_STAGE && v === 'complete') stageInfo[k].received_by = receivedBy;
        }
      }
      const sets = [];
      const vals = [];
      const add = (sql, v) => { vals.push(v); sets.push(sql.replace('?', '$' + vals.length)); };
      if (b.product_name !== undefined) {
        const name = clean(b.product_name, 300);
        if (!name) return res.status(400).json({ ok: false, error: 'Product name is required' });
        add('product_name = ?', name);
      }
      if (b.product_code !== undefined) add('product_code = ?', clean(b.product_code, 60));
      if (b.trial_colours !== undefined) add('trial_colours = ?', cleanColours(b.trial_colours));
      if (b.factory !== undefined) add('factory = ?', clean(b.factory, 120));
      if (b.status !== undefined) {
        if (!PRODUCT_STATUSES.has(b.status)) return res.status(400).json({ ok: false, error: 'Invalid status' });
        if (b.status === 'Launched') {
          const row = await pool.query('SELECT parent_sync_id FROM npd_products WHERE id = $1', [id]);
          if (row.rows[0] && row.rows[0].parent_sync_id) return res.status(400).json({ ok: false, error: 'Launched is set on the main product, not on a child mould' });
        }
        add('status = ?', b.status);
      }
      if (b.remarks !== undefined) add('remarks = ?', clean(b.remarks, 2000));
      if (b.stages !== undefined) {
        add('stages = stages || ?::jsonb', JSON.stringify(cleanStages(b.stages)));
        add('stage_info = stage_info || ?::jsonb', JSON.stringify(stageInfo));
      }
      if (!sets.length) return res.status(400).json({ ok: false, error: 'Nothing to update' });
      add('updated_by = ?', u.username);
      vals.push(id);
      const r = await pool.query(
        `UPDATE npd_products SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length} RETURNING *`, vals);
      if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Product not found' });
      pushNow();
      res.json({ ok: true, data: r.rows[0] });
    } catch (err) { sendServerError(res, err); }
  });

  app.delete('/api/npd/products/:id', async (req, res) => {
    try {
      await ensureTables();
      const u = await sessionUser(req);
      if (!u) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      if (!isAdmin(u)) return res.status(403).json({ ok: false, error: 'Only admin can delete NPD products and child moulds' });
      const id = parseInt(req.params.id, 10);
      const r = await pool.query('DELETE FROM npd_products WHERE id = $1 RETURNING sync_id', [id]);
      if (!r.rowCount) return res.status(404).json({ ok: false, error: 'Product not found' });
      /* its child moulds go with it */
      const kids = await pool.query('DELETE FROM npd_products WHERE parent_sync_id = $1 RETURNING sync_id', [r.rows[0].sync_id]);
      const gone = [r.rows[0].sync_id, ...kids.rows.map(k => k.sync_id)];
      /* row by row (not a cascade) so each file's deletion is recorded for sync too */
      const files = await pool.query('DELETE FROM npd_files WHERE product_sync_id = ANY($1::uuid[]) RETURNING file_path', [gone]);
      files.rows.forEach(f => removeFile(f.file_path));
      pushNow();
      res.json({ ok: true });
    } catch (err) { sendServerError(res, err); }
  });

  /* kind = report (trial report) | image (product photo after trial).
     The role check runs before multer so a non-editor's file never touches disk. */
  app.post('/api/npd/products/:id/files/:kind', async (req, res, next) => {
    try {
      await ensureTables();
      if (!['report', 'image'].includes(req.params.kind)) return res.status(400).json({ ok: false, error: 'Unknown file kind' });
      const u = await requireFileManager(req, res);
      if (!u) return;
      req.npdUser = u;
      next();
    } catch (err) { sendServerError(res, err); }
  }, upload.array('files', 10), async (req, res) => {
    const saved = req.files || [];
    try {
      const id = parseInt(req.params.id, 10);
      if (!saved.length) return res.status(400).json({ ok: false, error: 'No file, or file type not allowed' });
      const exists = await pool.query('SELECT sync_id FROM npd_products WHERE id = $1', [id]);
      if (!exists.rows.length) {
        saved.forEach(f => removeFile(f.filename));
        return res.status(404).json({ ok: false, error: 'Product not found' });
      }
      const out = [];
      for (const f of saved) {
        const r = await pool.query(
          `INSERT INTO npd_files (product_id, product_sync_id, kind, file_path, original_name, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, product_sync_id, kind, file_path, original_name, uploaded_by, uploaded_at`,
          [id, exists.rows[0].sync_id, req.params.kind, f.filename, clean(f.originalname, 255), req.npdUser.username]);
        out.push({ ...r.rows[0], url: `/uploads/npd/${f.filename}` });
      }
      /* LOCAL: the file itself goes to MAIN right away (the 30-min upload sweep is the fallback) */
      const pushFile = app.locals && app.locals.pushUploadFileToMain;
      if (typeof pushFile === 'function') {
        saved.forEach(f => pushFile('npd', f.filename).catch(e => console.warn('[NPD] file push failed:', e.message)));
      }
      pushNow();
      res.json({ ok: true, data: out });
    } catch (err) {
      saved.forEach(f => removeFile(f.filename));
      sendServerError(res, err);
    }
  });

  app.delete('/api/npd/files/:fileId', async (req, res) => {
    try {
      await ensureTables();
      const u = await requireFileManager(req, res);
      if (!u) return;
      const r = await pool.query('DELETE FROM npd_files WHERE id = $1 RETURNING file_path', [parseInt(req.params.fileId, 10)]);
      if (!r.rows.length) return res.status(404).json({ ok: false, error: 'File not found' });
      removeFile(r.rows[0].file_path);
      pushNow();
      res.json({ ok: true });
    } catch (err) { sendServerError(res, err); }
  });
}

module.exports = {
  registerNpdRoutes,
  ensureNpdSchema,
  STAGES,
  STAGE_LEVEL,
  rollupStage,
  remarkLine,
  migrateNpdLevels,
  migrateNpdPilotToProduct,
  migrateNpdQcApprovalToProduct,
  scopeProducts,
  DEPT_ROLES,
  ADMIN_ROLES,
  SHEET_ROLES,
  STAGE_STATES,
  PRODUCT_STATUSES,
  rowStatus,
  npdSerials,
  grantNpdAccessToDispatch,
  grantNpdAccessToPacking,
  cleanStages,
  cleanColours,
  roleDepts,
  norm,
  editableStageKeys,
  canEditSheet,
  canManageFiles,
  canAddItems,
  isNpdAdmin,
  isNpdSuperadmin
};
