'use strict';

// AUTO KRA rows: the value comes from another JMS module, never from the employee.
// Each source: async (pool, ctx, from, to) -> { value, detail } or { value: null } when
// there is nothing to measure in the period (the reviewer then decides the marks).
// ctx = { userId, username, monthTotal(assignment, month) }.

/* Tickets of one helpdesk desk this person fixed in the period, and how many inside the SLA. */
async function deskSla(pool, ctx, from, to, desk) {
  const { rows: [ok] } = await pool.query("SELECT to_regclass('public.it_tickets') IS NOT NULL AS ok");
  if (!ok.ok) return { value: null, detail: { note: 'IT Helpdesk not installed' } };
  const { rows: [col] } = await pool.query(
    "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'it_tickets' AND column_name = 'desk') AS ok");
  const deskSql = col.ok ? "AND COALESCE(desk, 'it') = $4" : "AND $4 = 'it'";
  const { rows: [r] } = await pool.query(
    `SELECT COUNT(*)::int AS resolved,
            COUNT(*) FILTER (WHERE due_at IS NULL OR resolved_at <= due_at)::int AS in_sla
       FROM it_tickets
      WHERE kind = 'ticket'
        AND LOWER(COALESCE(resolved_by, assigned_to, '')) = LOWER($1)
        AND resolved_at IS NOT NULL
        AND (resolved_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date
        ${deskSql}`,
    [ctx.username, from, to, desk]
  );
  if (!r.resolved) return { value: null, detail: { resolved: 0, note: desk === 'software' ? 'No queries resolved' : 'No tickets resolved' } };
  return { value: Math.round((r.in_sla / r.resolved) * 10000) / 100, detail: { resolved: r.resolved, in_sla: r.in_sla } };
}

const SOURCES = {
  'it.sla_pct': {
    label: 'IT Helpdesk (IT desk): tickets resolved within SLA %',
    fn: (pool, ctx, from, to) => deskSla(pool, ctx, from, to, 'it')
  },
  'swq.sla_pct': {
    label: 'Software Queries desk: queries resolved within SLA %',
    fn: (pool, ctx, from, to) => deskSla(pool, ctx, from, to, 'software')
  },
  'team.avg_kra': {
    label: 'Average KRA score of the people I review %',
    async fn(pool, ctx, from) {
      const month = String(from).slice(0, 7);
      const { rows } = await pool.query(
        `SELECT a.id
           FROM hr_kra_assignments a
          WHERE a.kra_online AND COALESCE(a.is_active, TRUE)
            AND a.reviewer_user_id = $1 AND a.employee_user_id <> $1
            AND a.start_date <= ($2 || '-01')::date + INTERVAL '1 month' - INTERVAL '1 day'
            AND (a.end_date IS NULL OR a.end_date >= ($2 || '-01')::date)`,
        [ctx.userId, month]
      );
      if (!rows.length) return { value: null, detail: { note: 'Nobody to review' } };
      const scores = [];
      for (const r of rows) {
        const m = await ctx.monthTotal(r.id, month);
        if (m && m.possible > 0) scores.push({ assignment_id: r.id, pct: Math.round((m.total / m.possible) * 10000) / 100 });
      }
      if (!scores.length) return { value: null, detail: { note: 'No scores yet' } };
      const avg = scores.reduce((s, x) => s + x.pct, 0) / scores.length;
      return { value: Math.round(avg * 100) / 100, detail: { people: scores } };
    }
  }
};

async function autoValue(pool, source, ctx, from, to) {
  const s = SOURCES[source];
  if (!s) return { value: null, detail: { note: `Unknown source ${source}` } };
  try {
    return await s.fn(pool, ctx, from, to);
  } catch (err) {
    return { value: null, detail: { note: `Could not read: ${err.message}` } };
  }
}

const sourceList = () => Object.entries(SOURCES).map(([key, s]) => ({ key, label: s.label }));

module.exports = { SOURCES, autoValue, sourceList };
