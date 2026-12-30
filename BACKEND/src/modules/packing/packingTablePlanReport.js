'use strict';

/**
 * Table plan report (owner's "TODAY PLANING REPORT" sheet, 9-Dec-2026): for each day, every
 * table of every packing station with what was planned on it.
 *
 * One row per plan per day it runs on (a plan rolling over days shows on each day), one row
 * per table marked No plan / WIP stock packing, and one "Not planned" row for a table with
 * neither. Columns follow the owner's sample: date, line (table), packing area (station),
 * job card, item code, item, party, planning qty, manpower, packing qty, balance, target,
 * remarks.
 *   planning qty = the plan's qty
 *   packing qty  = good scans of the plan on the day
 *   finish qty   = the qty typed when the job was finished (its scans if none was typed), on the
 *                  row of the day it was finished
 *   balance      = plan qty - good scans up to the end of the day; from the finish day on,
 *                  plan qty - finish qty
 *   target       = the part of the plan's qty due on the day (its working minutes that day,
 *                  09:00-17:00 less lunch, over all its working minutes)
 *   manpower     = the plan's manpower, else the packing standard's persons
 */

const XLSX = require('xlsx');
const dc = require('./packingDayClose');

const MAX_DAYS = 31;
const KEY_SQL = (col) => `UPPER(REGEXP_REPLACE(TRIM(COALESCE(${col}, '')), '^0+(?=.)', ''))`;
const num = (v) => Number(v) || 0;
const low = (v) => String(v ?? '').trim().toLowerCase();
const up = (v) => String(v ?? '').trim().toUpperCase();
const tablesOf = (p) => String(p.tables || '').split(',').map(x => x.trim()).filter(Boolean);

const COLUMNS = [
  { key: 'day', label: 'Date', type: 'date' },
  { key: 'line', label: 'Line No' },
  { key: 'station', label: 'Packing Area' },
  { key: 'job_card_no', label: 'Job Card No' },
  { key: 'item_code', label: 'Item Code' },
  { key: 'item', label: 'Item Name' },
  { key: 'party', label: 'Party Name' },
  { key: 'plan_qty', label: 'Planning Qty', type: 'int' },
  { key: 'persons', label: 'Man Power', type: 'int' },
  { key: 'packed', label: 'Packing Qty', type: 'int' },
  { key: 'finish_qty', label: 'Finish Qty', type: 'int' },
  { key: 'balance', label: 'Balance Qty', type: 'int' },
  { key: 'target', label: 'Target', type: 'int' },
  { key: 'remarks', label: 'Remarks' },
  { key: 'status', label: 'Status', type: 'status' }
];

function daysOf(from, to) {
  const out = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z') && out.length < MAX_DAYS; t += 86400e3) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * The report rows, no database.
 * days:      ['YYYY-MM-DD', ...]
 * stations:  [{ name, code, sort_order }] in board order
 * tables:    [{ station_name, code, sort_order }]
 * plans:     [{ id, table_id, tables, job_card_no, item_code, item_name, client_name, plan_qty, persons, std_persons,
 *              machine (remarks), start_local, end_local, duration_min, status, finish_qty, finish_day }]
 * scans:     Map plan id -> Map day -> good scans that day
 * entries:   [{ day, station_name, table_code, kind, reason, persons, item_name, note }]
 * closes:    Map 'day|station lower' -> day-close remarks
 */
function buildRows({ days, stations, tables, plans, scans, entries, closes, nowMs = Date.now() }) {
  const rows = [];
  const today = dc.istToday(nowMs);
  for (const day of days) {
    const b = dc.dayBounds(day);
    for (const st of stations) {
      const stPlans = plans.filter(p => low(p.table_id) === low(st.name));
      const stTables = tables.filter(t => low(t.station_name) === low(st.name));
      const known = new Set(stTables.map(t => up(t.code)));
      /* the day-close remarks go on the station's first row of the day only */
      let dayRemark = (closes && closes.get(`${day}|${low(st.name)}`)) || '';
      const takeDayRemark = () => { const r = dayRemark ? `Day: ${dayRemark}` : ''; dayRemark = ''; return r; };
      const area = st.code || st.name;
      const used = new Set();
      const planRow = (p, line) => {
        const byDay = scans.get(Number(p.id)) || new Map();
        let upto = 0;
        for (const [d, n] of byDay) if (d <= day) upto += n;
        const packed = num(byDay.get(day));
        const target = dc.planDayQty(p, b);
        const done = p.status === 'DONE' && p.finish_day;
        const typed = p.finish_qty !== null && p.finish_qty !== undefined;
        const finishedToday = Boolean(done) && p.finish_day === day;
        /* a job on two tables has a row on each: the finish qty stands on the first one only, so totals count it once */
        const made = done && day >= p.finish_day && typed ? num(p.finish_qty) : null;
        const finishQty = finishedToday && !used.has(Number(p.id)) ? (made === null ? upto || null : made) : null;
        /* a job finished before or after its planned days still shows on the day it was finished */
        if (!target && !packed && finishQty === null) return null;
        const balance = Math.max(0, num(p.plan_qty) - (made === null ? upto : made));
        const persons = num(p.persons) || num(p.std_persons) || null;
        return {
          day, line, station: area, station_name: st.name, job_card_no: p.job_card_no || '', item_code: p.item_code || '',
          item: p.item_name || '', party: p.client_name || '', plan_qty: num(p.plan_qty), persons,
          packed, finish_qty: finishQty, balance, target,
          remarks: [p.machine, takeDayRemark()].map(x => String(x || '').trim()).filter(Boolean).join(' · '),
          status: balance <= 0 ? 'done' : made !== null ? 'short' : packed > 0 ? (packed >= target ? 'on target' : 'short') : (day > today ? 'planned' : 'not packed'),
          kind: 'PLAN', plan_id: Number(p.id)
        };
      };
      /* plans on each table of the station, in table order */
      for (const t of stTables) {
        const onTable = stPlans.filter(p => tablesOf(p).some(c => up(c) === up(t.code)));
        const got = onTable.map(p => planRow(p, t.code)).filter(Boolean);
        got.forEach(r => used.add(r.plan_id));
        const e = (entries || []).find(x => x.day === day && low(x.station_name) === low(st.name) && up(x.table_code) === up(t.code));
        rows.push(...got);
        if (e) {
          /* "Other" shows what was written, like the owner's sheet ("PLANT E") */
          const other = e.kind !== 'WIP' && e.reason === 'Other' && e.note;
          rows.push({
            day, line: t.code, station: area, station_name: st.name, job_card_no: '', item_code: '',
            item: e.kind === 'WIP' ? (e.item_name ? `WIP STOCK PACKING · ${e.item_name}` : 'WIP STOCK PACKING') : up(other ? e.note : e.reason),
            party: '', plan_qty: null, persons: e.kind === 'WIP' ? num(e.persons) || null : null, packed: null, finish_qty: null, balance: null, target: null,
            remarks: [other ? '' : e.note, takeDayRemark()].map(x => String(x || '').trim()).filter(Boolean).join(' · '),
            status: e.kind === 'WIP' ? 'wip' : 'no plan', kind: e.kind
          });
        } else if (!got.length) {
          rows.push({
            day, line: t.code, station: area, station_name: st.name, job_card_no: '', item_code: '', item: '', party: '',
            plan_qty: null, persons: null, packed: null, finish_qty: null, balance: null, target: null, remarks: takeDayRemark(),
            status: 'not planned', kind: 'EMPTY'
          });
        }
      }
      /* plans with no table, or on a table no longer in the list */
      for (const p of stPlans) {
        if (used.has(Number(p.id))) continue;
        const tb = tablesOf(p).filter(c => !known.has(up(c)) || !stTables.length);
        if (tablesOf(p).length && !tb.length) continue;
        const r = planRow(p, tb.join(', ') || '—');
        if (r) rows.push(r);
      }
    }
  }
  return rows;
}

function totalsOf(rows) {
  const plans = rows.filter(r => r.kind === 'PLAN');
  return {
    persons: rows.reduce((s, r) => s + num(r.persons), 0),
    target: plans.reduce((s, r) => s + num(r.target), 0),
    packed: plans.reduce((s, r) => s + num(r.packed), 0),
    finished: plans.reduce((s, r) => s + num(r.finish_qty), 0),
    plans: plans.length,
    no_plan: rows.filter(r => r.kind === 'NO_PLAN').length,
    wip: rows.filter(r => r.kind === 'WIP').length,
    empty: rows.filter(r => r.kind === 'EMPTY').length
  };
}

async function exists(pool, name) {
  const r = await pool.query('SELECT to_regclass($1) AS t', [`public.${name}`]);
  return Boolean(r.rows[0].t);
}

/* Database read + buildRows. f = { from, to, station }, fid = factory or null. */
async function tablePlanReport(pool, f, t) {
  if (f.days > MAX_DAYS) { const e = new Error(`Pick at most ${MAX_DAYS} days for the table plan.`); e.status = 400; throw e; }
  const fid = require('./registerPackingDispatchRoutes').serverFactoryId() || t.factoryId || null;
  const days = daysOf(f.from, f.to);
  const stations = (await pool.query(`
    SELECT name, code, sort_order FROM packing_stations
     WHERE is_active AND ($1::int IS NULL OR factory_id = $1) AND ($2::text IS NULL OR LOWER(name) = LOWER($2))
     ORDER BY sort_order, name`, [fid, f.station])).rows;
  const names = stations.map(s => s.name.toLowerCase());
  const tables = await exists(pool, 'packing_tables') ? (await pool.query(`
    SELECT station_name, code, sort_order FROM packing_tables
     WHERE is_active AND LOWER(station_name) = ANY($1::text[]) AND ($2::int IS NULL OR factory_id = $2)
     ORDER BY sort_order, code`, [names, fid])).rows : [];
  const hasJr = await exists(pool, 'or_jr_report');
  const jrJoin = hasJr ? `
      LEFT JOIN LATERAL (
        SELECT item_code FROM or_jr_report j
         WHERE NULLIF(TRIM(COALESCE(p.job_card_no, '')), '') IS NOT NULL
           AND (UPPER(TRIM(j.job_card_no)) = UPPER(TRIM(p.job_card_no)) OR UPPER(TRIM(j.or_jr_no)) = UPPER(TRIM(p.job_card_no)))
           AND COALESCE(j.is_deleted, FALSE) = FALSE
         LIMIT 1
      ) jr ON TRUE` : 'LEFT JOIN LATERAL (SELECT NULL::text AS item_code) jr ON TRUE';
  const plans = names.length ? (await pool.query(`
    SELECT p.id, p.table_id, COALESCE(p.tables, '') AS tables, p.job_card_no, p.item_name, p.client_name, p.plan_qty,
           p.persons, p.machine, p.duration_min, UPPER(COALESCE(NULLIF(TRIM(p.status), ''), 'PLANNED')) AS status,
           to_char(p.start_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS start_local,
           to_char(p.end_time, 'YYYY-MM-DD"T"HH24:MI:SS') AS end_local,
           p.finish_qty, to_char(p.finished_at, 'YYYY-MM-DD') AS finish_day,
           jr.item_code, st.persons AS std_persons
      FROM assembly_plans p
      ${jrJoin}
      LEFT JOIN LATERAL (
        SELECT s.persons FROM packing_item_standards s
         WHERE s.is_active AND jr.item_code IS NOT NULL AND s.item_key = ${KEY_SQL('jr.item_code')}
           AND LOWER(s.station_name) = LOWER(p.table_id)
         ORDER BY (LOWER(s.party_group) = LOWER(COALESCE(p.client_name, ''))) DESC
         LIMIT 1
      ) st ON TRUE
     WHERE LOWER(p.table_id) = ANY($1::text[])
       AND ($4::int IS NULL OR p.factory_id IS NULL OR p.factory_id = $4)
       AND UPPER(COALESCE(p.status, '')) NOT IN ('ARCHIVED', 'CANCELLED')
       AND ((p.start_time < ($3::date + 1) AND (COALESCE(p.end_time, p.start_time) >= $2::date
            OR (UPPER(COALESCE(p.status, '')) IN ('RUNNING', 'DONE') AND p.start_time >= $2::date - 7)))
            OR (UPPER(COALESCE(p.status, '')) = 'DONE' AND p.finished_at >= $2::date AND p.finished_at < $3::date + 1))
     ORDER BY p.start_time, p.id
     LIMIT 3000`, [names, f.from, f.to, fid])).rows : [];
  const scans = new Map();
  if (plans.length) {
    const r = await pool.query(`
      SELECT plan_id, to_char(("timestamp" AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d, COUNT(*)::int AS n
        FROM assembly_scans
       WHERE plan_id = ANY($1::int[]) AND is_match AND "timestamp" < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
       GROUP BY 1, 2`, [plans.map(p => Number(p.id)), f.to]);
    for (const x of r.rows) {
      const id = Number(x.plan_id);
      if (!scans.has(id)) scans.set(id, new Map());
      scans.get(id).set(x.d, x.n);
    }
  }
  const entries = await exists(pool, 'packing_table_days') ? (await pool.query(`
    SELECT DISTINCT ON (day, LOWER(station_name), UPPER(table_code)) to_char(day, 'YYYY-MM-DD') AS day, station_name, table_code,
           kind, reason, persons, item_name, note
      FROM packing_table_days
     WHERE NOT is_deleted AND day BETWEEN $1::date AND $2::date AND LOWER(station_name) = ANY($3::text[])
       AND ($4::int IS NULL OR factory_id = $4)
     ORDER BY day, LOWER(station_name), UPPER(table_code), updated_at DESC`, [f.from, f.to, names, fid])).rows : [];
  const closes = new Map();
  if (await exists(pool, 'packing_day_closes')) {
    const r = await pool.query(`
      SELECT DISTINCT ON (day, LOWER(station_name)) to_char(day, 'YYYY-MM-DD') AS day, LOWER(station_name) AS st, COALESCE(remarks, '') AS remarks
        FROM packing_day_closes
       WHERE day BETWEEN $1::date AND $2::date AND LOWER(station_name) = ANY($3::text[]) AND ($4::int IS NULL OR factory_id = $4)
       ORDER BY day, LOWER(station_name), updated_at DESC`, [f.from, f.to, names, fid]);
    for (const x of r.rows) if (x.remarks) closes.set(`${x.day}|${x.st}`, x.remarks);
  }
  const rows = buildRows({ days, stations, tables, plans, scans, entries, closes });
  const tot = totalsOf(rows);
  return {
    columns: COLUMNS,
    rows,
    note: 'Every table of every station, day by day. Planning qty = the plan\'s qty; Packing qty = good scans that day; Finish Qty = the qty entered when the job was finished, on that day (its scans if none was entered; a job on several tables shows it on its first table); Balance = plan qty less everything packed up to that day, or less the finish qty once the job is finished; Target = the part of the plan due that day (09:00-17:00, lunch 12:30-13:00 off); Man power = the plan\'s manpower, else the packing standard. Remarks = the plan\'s remarks and the day-close remarks.',
    summary: [
      { label: 'Plans', value: tot.plans, type: 'int' },
      { label: 'Man power', value: tot.persons, type: 'int' },
      { label: 'Target', value: tot.target, type: 'int' },
      { label: 'Packed', value: tot.packed, type: 'int' },
      { label: 'Finish qty', value: tot.finished, type: 'int' },
      { label: 'No plan tables', value: tot.no_plan, type: 'int' },
      { label: 'WIP stock tables', value: tot.wip, type: 'int' },
      { label: 'Not planned', value: tot.empty, type: 'int' }
    ]
  };
}

/* The Excel sheet laid out like the owner's sample: a title row per day, the header, the rows, a total row. */
function tablePlanWorkbook(report, f) {
  const head = COLUMNS.filter(c => c.key !== 'status').map(c => c.label.toUpperCase());
  const keys = COLUMNS.filter(c => c.key !== 'status').map(c => c.key);
  const aoa = [];
  const merges = [];
  const days = [...new Set(report.rows.map(r => r.day))];
  const dayText = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/ /g, '-');
  for (const d of days) {
    if (aoa.length) aoa.push([]);
    merges.push({ s: { r: aoa.length, c: 0 }, e: { r: aoa.length, c: head.length - 1 } });
    aoa.push([`TABLE PLANNING REPORT (${dayText(d)})`]);
    aoa.push(head);
    const list = report.rows.filter(r => r.day === d);
    for (const r of list) {
      aoa.push(keys.map(k => {
        if (k === 'day') return dayText(r.day);
        if (k === 'item' && r.kind === 'EMPTY') return 'NOT PLANNED';
        const v = r[k];
        return v === null || v === undefined ? '' : v;
      }));
    }
    const t = totalsOf(list);
    const total = keys.map(() => '');
    total[0] = 'TOTAL :-';
    total[keys.indexOf('persons')] = t.persons;
    total[keys.indexOf('packed')] = t.packed;
    total[keys.indexOf('finish_qty')] = t.finished;
    total[keys.indexOf('target')] = t.target;
    aoa.push(total);
  }
  if (!aoa.length) aoa.push(['Nothing planned in this period.']);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = merges;
  ws['!cols'] = keys.map(k => ({ wch: { item: 44, party: 24, job_card_no: 20, remarks: 36, station: 16, day: 12 }[k] || 11 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Table plan');
  return { wb, filename: `packing-table-plan-${f.from}-to-${f.to}.xlsx` };
}

module.exports = { tablePlanReport, tablePlanWorkbook, buildRows, totalsOf, daysOf, COLUMNS, MAX_DAYS };
