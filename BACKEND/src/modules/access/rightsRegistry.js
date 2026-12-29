'use strict';

// Every "special right" in JMS: a power that used to be hard-coded to role names.
// User Management shows this list, so any right can be given to (or taken from)
// any person or role without touching code.
//
// To add a new right: add one entry here and call hasRight(user, '<key>') where the
// power is checked (server) or JPSMS.auth.hasRight('<key>') (browser). It shows up in
// User Management by itself.
//
// `roles` are the roles that get the right when nobody has ticked or unticked it
// (exactly the old hard-coded lists, so nothing changes on day one). Role names are
// compared "plain": lower case, letters and digits only (sr__ppc_manager = srppcmanager).
// `rolePattern` (optional) matches plain role codes by RegExp.
// `matchLabel` lets the role's label match too (e.g. a custom role labelled "JMS Supervisor").
// Admin has every right by default unless `admin: false`. Superadmin always has every right.

const PPC = ['srppcmanager', 'seniorppcmanager', 'ppcmanager', 'ppcassmanager', 'ppcasstmanager', 'ppcassistantmanager'];
const PPC_APPROVAL = [...PPC, 'planningmanager', 'planningassmanager', 'planningassistantmanager'];
const MOULDING_MGR = ['mouldingmanager', 'mouldingassmanager', 'mouldingassistantmanager',
  'moldingmanager', 'moldingassmanager', 'moldingassistantmanager'];
const QUALITY_HEAD = ['quality', 'qualityassmanager'];

// NPD sheet departments. Each one is a special right "Edit <dept> columns"; the NPD
// module reads this list, so a person (or role) ticked for a department can edit
// that department's columns. Defaults are the old hard-coded department roles.
const NPD_HO_PATTERN = '^salescoord.*ho$';
const NPD_QC = ['quality', 'qchod', 'qualityhod', 'qualityassmanager', 'qualityasstmanager', 'qcassmanager'];
const NPD_DEPTS = [
  { name: 'Tool Room', key: 'npd.cols_toolroom', roles: ['toolroommanager'] },
  { name: 'Moulding', key: 'npd.cols_moulding', roles: ['mouldingmanager'] },
  { name: 'Planning', key: 'npd.cols_planning', roles: ['srppcmanager', 'ppcmanager', 'ppcassmanager'] },
  { name: 'PPC team', key: 'npd.cols_ppc_team', roles: ['planner'], rolePattern: 'ppc|^planning' },
  { name: 'QC', key: 'npd.cols_qc', roles: NPD_QC },
  { name: 'Packing', key: 'npd.cols_packing', roles: [], rolePattern: 'packing' },
  { name: 'Purchase', key: 'npd.cols_purchase', roles: [], rolePattern: 'purchase' },
  { name: 'Production', key: 'npd.cols_production', roles: ['mouldingmanager'] },
  { name: 'W/H', key: 'npd.cols_wh', roles: ['dispatchmanager', 'dispatchexecutive'] },
  { name: 'HO', key: 'npd.cols_ho', roles: [], rolePattern: NPD_HO_PATTERN }
];
const npdDeptLabel = (d) => (d.name === 'HO' ? 'H.O' : d.name);

const RIGHT_GROUPS = [
  { id: 'dpr', label: 'DPR' },
  { id: 'planning', label: 'Planning' },
  { id: 'masters', label: 'Masters · Mould verification' },
  { id: 'quality', label: 'Quality' },
  { id: 'shifting', label: 'Shifting' },
  { id: 'maintenance', label: 'Maintenance' },
  { id: 'npd', label: 'NPD' },
  { id: 'npd_cols', label: 'NPD · columns a person can edit' },
  { id: 'hr', label: 'HR' },
  { id: 'kra', label: 'KRA (online check list)' },
  { id: 'invoice', label: 'Invoice Monitoring' },
  { id: 'store', label: 'Store Stock' },
  { id: 'smartops', label: 'Smart Ops' }
];

const RIGHTS = [
  // DPR
  { key: 'dpr.delete_entry', group: 'dpr', label: 'Delete DPR entries',
    desc: 'Delete hourly DPR entries, quick entries and setup entries.',
    roles: ['planner', 'ppcassmanager', 'ppcmanager', 'srppcmanager', 'jmssupervisor'], matchLabel: true },
  { key: 'dpr.delete_row', group: 'dpr', label: 'Delete DPR row (Supervisor app)',
    desc: 'Delete a DPR row from the Moulding Supervisor app.', roles: ['supervisor'] },
  { key: 'dpr.backdate', group: 'dpr', label: 'Enter DPR for past dates / any slot',
    desc: 'Fill DPR hours for earlier dates and any time slot.',
    roles: ['srppcmanager', 'ppcmanager', 'ppcassmanager', 'planner'] },
  { key: 'dpr.job_active_review', group: 'dpr', label: 'Review Job Active Requests',
    desc: 'Approve or reject Job Active Requests.', roles: ['jmssupervisor'], matchLabel: true },
  { key: 'dpr.one_page_edit', group: 'dpr', label: 'Edit One Page Report',
    desc: 'Edit the manual figures on the One Page Report.', roles: ['planner'], matchLabel: true },
  { key: 'dpr.std_label_print', group: 'dpr', label: 'Print STD labels',
    desc: 'Print, reprint and remove the QC labels waiting in DPR > Print STD Label.', roles: ['jmssupervisor'], matchLabel: true },
  { key: 'dpr.sfg_std_confirm', group: 'dpr', label: 'Confirm SFG STD changes',
    desc: 'Confirm or reject the STD SFG Qty entered by supervisors (DPR > Print STD Label > SFG STD). Confirming changes Mould Master.', roles: ['jmssupervisor'], matchLabel: true },

  // Planning
  { key: 'planning.delete_plan', group: 'planning', label: 'Delete plans',
    desc: 'Permanently delete a plan from Master Plan.', roles: ['ppcassmanager', 'ppcmanager', 'srppcmanager'] },
  { key: 'planning.create_priority', group: 'planning', label: 'Create priority schedule',
    desc: 'Create and change the priority schedule.',
    roles: ['ppcassmanager', 'ppcmanager', 'srppcmanager', 'hrmanager', 'generalmanager'] },
  { key: 'planning.extra_qty', group: 'planning', label: 'Grant Extra Qty',
    desc: 'Allow production above the order quantity for a colour.', roles: ['srppcmanager', 'seniorppcmanager'] },
  { key: 'planning.order_hold', group: 'planning', label: 'Hold / release orders',
    desc: 'Use the Hold button on the Excel View Timeline.', roles: ['ppcassmanager', 'ppcasstmanager', 'ppcmanager', 'srppcmanager'], matchLabel: true },
  { key: 'planning.approve_ppc', group: 'planning', label: 'Plan approval – PPC check',
    desc: 'Approve plans at the PPC stage and get its notifications.', roles: PPC_APPROVAL },
  { key: 'planning.approve_moulding', group: 'planning', label: 'Plan approval – Moulding check',
    desc: 'Approve plans at the Moulding stage and get its notifications.', roles: MOULDING_MGR },
  { key: 'planning.restore_completed', group: 'planning', label: 'Restore completed plans',
    desc: 'Use the Restore button on Completed Plans to put a plan back on the board.',
    roles: ['planner', 'srppcmanager', 'ppcmanager', 'ppcassmanager'] },
  { key: 'planning.labels_over_plan', group: 'planning', label: 'Print labels past the plan qty',
    desc: 'Print more identification labels than the plan qty allows (a reason is asked and kept in the Label Log).',
    roles: PPC },
  { key: 'planning.order_wip', group: 'planning', label: 'Use WIP stock in plans',
    desc: 'WIP button in Create Plan, and recording WIP stock used for a plan on the Order Tracker.', roles: [], rolePattern: 'ppc|plan', matchLabel: true },

  // Masters - mould verification steps
  { key: 'masters.verify_ppc', group: 'masters', label: 'Mould verify – PPC Check', roles: ['srppcmanager', 'ppcmanager', 'ppcassmanager'] },
  { key: 'masters.verify_quality', group: 'masters', label: 'Mould verify – Quality Check', roles: QUALITY_HEAD },
  { key: 'masters.verify_moulding', group: 'masters', label: 'Mould verify – Moulding Check', roles: ['mouldingmanager', 'mouldingassmanager'] },
  { key: 'masters.verify_toolroom', group: 'masters', label: 'Mould verify – Tool Room Check', roles: ['toolroommanager'] },
  { key: 'masters.verify_gm', group: 'masters', label: 'Mould verify – General Manager Approve', roles: ['generalmanager'], labelContains: 'general manager' },
  { key: 'masters.verify_nkb', group: 'masters', label: 'Mould verify – NKB Authorise', roles: [] },

  // Quality
  { key: 'quality.fpa_approve', group: 'quality', label: 'Approve / reject FPA', roles: QUALITY_HEAD },
  { key: 'quality.delete_entry', group: 'quality', label: 'Delete QC entries', roles: [...QUALITY_HEAD, 'qualityexecutive'] },
  { key: 'quality.delete_fpa_photo', group: 'quality', label: 'Delete FPA photos', roles: ['quality', 'qualitymanager'] },
  { key: 'quality.release_hold', group: 'quality', label: 'Release QC hold (Moulding side)', roles: MOULDING_MGR },
  { key: 'quality.verify_hold_release', group: 'quality', label: 'Verify a QC hold release (Quality side)',
    roles: ['quality', 'qualitymanager', 'qualitysupervisor', 'qcsupervisor', 'qualityassmanager'] },
  { key: 'quality.memo_moulding', group: 'quality', label: 'MEMO – accept / solve / deviation (Moulding side)',
    desc: 'Receive MEMOs raised by QC and accept, solve or run them under deviation.', roles: ['mouldingmanager', 'mouldingassmanager'] },
  { key: 'quality.memo_see_all', group: 'quality', label: 'MEMO – see all MEMOs (Quality side)',
    roles: ['quality', 'qualitymanager', 'qualitysupervisor', 'qcsupervisor'] },

  // Shifting
  { key: 'shifting.close_job', group: 'shifting', label: 'Close shifting jobs',
    roles: ['shiftingsupervisor', 'planner', 'ppcassmanager', 'ppcassistantmanager', 'ppcmanager', 'srppcmanager'] },

  // Maintenance
  { key: 'maintenance.manage_machine', group: 'maintenance', label: 'Manage machine maintenance tickets',
    desc: 'Acknowledge, start, hand over and close machine tickets, and get their alerts.', roles: ['maintenancemanager', 'maintenancetech'] },
  { key: 'maintenance.manage_mould', group: 'maintenance', label: 'Manage mould maintenance tickets',
    desc: 'Acknowledge, start, hand over and close mould tickets, and get their alerts.', roles: ['toolroommanager', 'maintenancetech'] },
  { key: 'maintenance.alerts', group: 'maintenance', label: 'Get all maintenance alerts',
    roles: ['srppcmanager', 'ppcmanager', 'ppcassmanager', 'planner'] },

  // NPD
  { key: 'npd.sheet_edit', group: 'npd', label: 'Run the NPD sheet',
    desc: 'Add products and moulds, name, status, remarks and files.', roles: ['ppcassmanager', 'ppcmanager', 'srppcmanager'], matchLabel: true },
  { key: 'npd.add_items', group: 'npd', label: 'Add NPD products & moulds only',
    desc: 'Add new products and child moulds (no stage, status, remark or delete rights).', roles: [], rolePattern: 'salescoord', matchLabel: true },
  { key: 'npd.files', group: 'npd', label: 'Upload NPD trial reports & images',
    desc: 'Upload and remove trial reports and product images after trial.', roles: NPD_QC, matchLabel: true },
  { key: 'npd.ho_work', group: 'npd', label: 'NPD H.O work (factory, trial colours, all products)',
    desc: 'Set the factory and trial colours, and see every product.', roles: [], rolePattern: NPD_HO_PATTERN, matchLabel: true },
  ...NPD_DEPTS.map((d) => ({ key: d.key, group: 'npd_cols', label: `Edit ${npdDeptLabel(d)} columns`,
    desc: `Edit the ${npdDeptLabel(d)} columns of the NPD sheet.`, roles: d.roles, rolePattern: d.rolePattern, matchLabel: true })),

  // HR
  { key: 'hr.manage', group: 'hr', label: 'HR Manager (full HRMS)',
    desc: 'Attendance, leave, payroll, exit, recruitment, punch devices, contract labour, expenses, KRA and interview panel for everyone.',
    roles: ['hrmanager'] },

  // KRA online (kra.html). The reviewer / approver named on a person's KRA can already
  // review / approve that person; these rights cover everyone at once.
  { key: 'kra.manage', group: 'kra', label: 'Manage KRA templates and assign KRA',
    desc: 'Make and change KRA templates, and give a KRA (with reviewer and approver) to people.', roles: ['hrmanager'] },
  { key: 'kra.view_all', group: 'kra', label: "See everyone's KRA",
    desc: 'See the KRA sheets, scores and filling calendar of every person.', roles: ['hrmanager'] },
  { key: 'kra.review_all', group: 'kra', label: "Review anyone's KRA",
    desc: 'Approve or return KRA entries and give behaviour stars for any person, not only the people assigned to you.', roles: [] },
  { key: 'kra.approve_all', group: 'kra', label: "Approve anyone's KRA month",
    desc: 'Give the final approval of the month for any person.', roles: [] },

  // Invoice Monitoring (invoice_monitoring.html). No default roles: each department's people
  // are ticked by name or role template, for the factories the person has.
  { key: 'invoice.gate', group: 'invoice', label: 'Gate inward (Security)',
    desc: 'Photograph new invoices, send trucks to a dock and pass the signed invoice to Store.', roles: [] },
  { key: 'invoice.dock', group: 'invoice', label: 'Dock unloading',
    desc: 'Receive trucks on the dock, record the count and mark Unloaded.', roles: [] },
  { key: 'invoice.store', group: 'invoice', label: 'Store verify',
    desc: 'Receive invoices, enter received quantities and pass to Purchase.', roles: [] },
  { key: 'invoice.purchase', group: 'invoice', label: 'Purchase verify',
    desc: 'Check invoices against the purchase order, pass to Commercial or return.', roles: [] },
  { key: 'invoice.commercial', group: 'invoice', label: 'Commercial authorise',
    desc: 'Add the GRN, authorise, and send invoices to H.O. or return them.', roles: [] },
  { key: 'invoice.ho', group: 'invoice', label: 'H.O. accept',
    desc: 'See invoices sent to H.O., then accept or return them.', roles: [] },
  { key: 'invoice.view_all', group: 'invoice', label: 'View all invoices and reports',
    desc: 'See every invoice and report of their factories, change nothing.', roles: [] },
  { key: 'invoice.admin', group: 'invoice', label: 'Invoice admin',
    desc: 'Docks, time limits, cancelling an invoice, and acting for any department.', roles: [] },

  // Store Stock (store_stock.html). No default roles: store people are ticked by name or role
  // template, for the factories the person has. Any one of them opens the page.
  { key: 'store.view', group: 'store', label: 'See store stock and reports',
    desc: 'See the stock, the entries of every item and the reports, change nothing.', roles: [] },
  { key: 'store.inward', group: 'store', label: 'Inward entry',
    desc: 'Add material that came in, and set the usual location and minimum stock of an item.', roles: [] },
  { key: 'store.outward', group: 'store', label: 'Outward entry',
    desc: 'Issue material from the store.', roles: [] },
  { key: 'store.adjust', group: 'store', label: 'Count and correct',
    desc: 'Enter opening stock and stock counts, and cancel any entry. Without it a person can cancel only their own entries of the same day.', roles: [] },
  { key: 'store.master', group: 'store', label: 'Item master',
    desc: 'Add and change items and upload the master Excel (main server only).', roles: [] },
  { key: 'store.location', group: 'store', label: 'Create locations',
    desc: 'Add, rename and switch off the locations (racks) of the store.', roles: [] },

  // Smart Ops (smartops.jmsocean.cloud), opened from the menu on the main server. What the
  // person may do there is set in Smart Ops, on the user their JMS username is linked to.
  { key: 'smartops.open', group: 'smartops', label: 'Open Smart Ops',
    desc: 'Show Smart Ops in the menu and open it already signed in (main server only). Link the person in Smart Ops > User Management too.', roles: [] }
];

// Admin-only and Superadmin-only actions. They are fixed for safety (backups, data wipes,
// user and factory administration) and are shown in User Management for information.
const FIXED_ACTIONS = [
  { label: 'Download / restore the whole database', who: 'superadmin' },
  { label: 'Create factories, geofence, rename a login username', who: 'superadmin' },
  { label: 'ERP sync and ERP auto-sync', who: 'superadmin' },
  { label: 'Superadmin plan edit, DPR set-qty', who: 'superadmin' },
  { label: 'Backups, legacy-login report, sync reset', who: 'admin' },
  { label: 'DPR edit, clear hourly / setup data', who: 'admin' },
  { label: 'Recover deleted plans, restore order completion', who: 'admin' },
  { label: 'WIP adjust, mould active / inactive, OR-JR remarks', who: 'admin' },
  { label: 'Create and change roles and role templates', who: 'admin' },
  { label: 'Wipe / reset data', who: 'admin or the "Wipe / Reset Data" tick' }
];

module.exports = { RIGHTS, RIGHT_GROUPS, FIXED_ACTIONS, NPD_DEPTS };
