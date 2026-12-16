'use strict';

const core = require('./visitorCore');

// Only called for the opt-in, factory-authorized All visitors view.
async function directory(pool, q, ids, columns) {
  const args = [ids];
  const param = value => { args.push(value); return '$' + args.length; };
  const conditions = ['v.factory_id = ANY($1::int[])'];
  const today = core.istToday();
  if (q.history !== '1') {
    const from = core.DAY_RE.test(q.from) ? q.from : today;
    const to = core.DAY_RE.test(q.to) ? q.to : today;
    conditions.push('v.visit_date BETWEEN ' + param(from) + '::date AND ' + param(to) + '::date');
  }
  if (/^\d+$/.test(q.factory)) conditions.push('v.factory_id = ' + param(q.factory));
  if (['booked', 'walkin'].includes(q.kind)) conditions.push('v.kind = ' + param(q.kind));
  if (q.mobile) conditions.push('v.mobile = ' + param(core.clean(q.mobile, 30)));
  const fields = {
    q: ['visit_no','visitor_name','mobile','company','host_name','host_username','department','vehicle_no','purpose'],
    host: ['host_name','host_username'], company: ['company'], department: ['department'], purpose: ['purpose']
  };
  for (const [key, names] of Object.entries(fields)) {
    const value = core.clean(q[key], 80).replace(/[%_\\]/g, '');
    if (!value) continue;
    const pattern = param('%' + value + '%');
    conditions.push('(' + names.map(name => 'v.' + name + ' ILIKE ' + pattern).join(' OR ') + ')');
  }
  if (q.gate) conditions.push('EXISTS (SELECT 1 FROM vm_gates g WHERE g.id=v.gate_id AND g.name ILIKE ' + param('%' + core.clean(q.gate,80) + '%') + ')');
  if (/^\d+$/.test(q.pass)) conditions.push(param(String(Number(q.pass))) + " = ANY(string_to_array(v.pass_nos, ','))");
  const prior = `v.mobile <> '' AND EXISTS (SELECT 1 FROM vm_visits h WHERE h.mobile=v.mobile
    AND h.factory_id=ANY($1::int[]) AND h.checkin_at IS NOT NULL AND (h.visit_date,h.id)<(v.visit_date,v.id))`;
  if (q.frequency === 'repeat') conditions.push(prior);
  if (q.frequency === 'first') conditions.push('NOT (' + prior + ')');
  const day = param(today);
  const time = param(core.istNow());
  const filters = {
    waiting: "status IN ('booked','pending')", overdue: 'overdue', passes: "status='inside' AND pass_nos<>''",
    upcoming: "visit_date >= " + day + " AND status IN ('approved','booked')"
  };
  const selected = core.STATUSES.includes(q.status) ? 'status=' + param(q.status)
    : Object.hasOwn(filters, q.status) ? filters[q.status] : 'TRUE';
  const sort = { date:'visit_date', name:'visitor_name', company:'company', host:'host_name', status:'status', entry:'checkin_at', exit:'checkout_at' };
  const order = Object.hasOwn(sort,q.sort) ? sort[q.sort] : 'visit_date';
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const size = [25,50,100,200].includes(+q.size) ? +q.size : 50;
  const page = Number.isSafeInteger(+q.page) && +q.page > 0 ? +q.page : 1;
  // One snapshot for totals and page, including empty pages. Only decorate page rows.
  const { rows } = await pool.query(`WITH base AS (
    SELECT v.id,v.factory_id,v.visit_date,v.status,v.pass_nos,v.${order} AS sort_value,
      v.status='inside' AND (v.visit_date < ${day}::date OR (v.visit_date = ${day}::date
        AND v.time_to ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND v.time_to < ${time})) AS overdue
    FROM vm_visits v WHERE ${conditions.join(' AND ')}
  ), summary AS (
    SELECT count(*)::int AS visits, count(*) FILTER (WHERE ${selected})::int AS total,
      count(*) FILTER (WHERE status='inside')::int AS inside,
      count(*) FILTER (WHERE ${filters.waiting})::int AS waiting,
      count(*) FILTER (WHERE status='approved')::int AS approved,
      count(*) FILTER (WHERE status='left')::int AS left_count,
      count(*) FILTER (WHERE overdue)::int AS overdue_count,
      count(*) FILTER (WHERE ${filters.passes})::int AS passes
    FROM base
  ), chosen AS (
    SELECT id,sort_value FROM base WHERE ${selected}
    ORDER BY sort_value ${dir} NULLS LAST,id ${dir} LIMIT ${size} OFFSET ${param((page-1)*size)}
  )
  SELECT to_jsonb(summary) AS counts, ${columns},v.pass_token, (${prior}) AS repeat_visit,
    (v.status='inside' AND v.mobile<>'' AND EXISTS (SELECT 1 FROM vm_visits h WHERE h.mobile=v.mobile
      AND h.factory_id=ANY($1::int[]) AND h.status='inside' AND h.id<>v.id)) AS duplicate_inside
  FROM summary LEFT JOIN chosen c ON TRUE LEFT JOIN vm_visits v ON v.id=c.id
  ORDER BY c.sort_value ${dir} NULLS LAST,c.id ${dir}`, args);
  const counts = rows[0].counts;
  return { counts, page, size, rows: rows.filter(r => r.id != null).map(({ counts, ...row }) => row) };
}

module.exports = { directory };
