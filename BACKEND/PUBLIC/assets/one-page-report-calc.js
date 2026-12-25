/* One Page Report: the automatic blocks other than kg.
   Pure functions, shared by one_page_report.html and tests/onePageReportCalc.test.js. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OPRCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const SLOTS = ['07-08', '08-09', '09-10', '10-11', '11-12', '12-01', '01-02', '02-03', '03-04', '04-05', '05-06', '06-07'];
  const SHIFTS = ['Day', 'Night'];
  const OTHER = 'O';

  /* Supervisors often type a reason instead of picking the code. Only clear wording is moved
     to its code; anything else stays "Other". Used for hours and reasons, never for kg. */
  function classify(text) {
    const t = String(text || '').toLowerCase().replace(/\s+/g, ' ');
    if (/no plan|pla+n+ing (pending|over)|plan complete/.test(t)) return '13';
    if (/m[ea][nm] ?p[ao]w[ae]r|mainpaw?er|\bm\/ ?p ?sh/.test(t)) return '1';
    if (/n[oa]z+[a-z]*|runner/.test(t)) return '6';
    if (/power (trip|fail|cut)|pre[ -]?heat/.test(t)) return '8';
    if (/cra[in]+e? /.test(t)) return '12';
    if (/tri(y)?al/.test(t)) return '11';
    if (/m(ou|o|olu)u?l?d? ?change|mould (loading|start ?up)/.test(t)) return '2';
    if (/\b(mould|mold|molud)\b.*(maint|problem|repair|tool ?room|reinstall)/.test(t)) return '7';
    if (/mat(e)?ri?al (issue|problem|short|not )|metrial (issue|problem|short|not )/.test(t)) return '4';
    if (/cont(r)?ol[a-z]* |barr?el|heater|heating problem|hydraulic|oil leak|robot (problem|fail|maint)/.test(t)) return '5';
    if (/colou?r (clean|change)/.test(t)) return '9';
    return OTHER;
  }

  const list = v => (v ? (Array.isArray(v) ? v : [v]).filter(Boolean) : []);
  /* Every downtime line of the day: { machine, s, slot, code, text, min, mould }.
     A reason is capped at 60 minutes per machine-hour (colours of one hour repeat it). */
  function downtimeRows(date, day, night) {
    const out = [];
    [day, night].forEach((res, s) => {
      const dd = (((res && res.data) || {}).dates || {})[date] || {};
      Object.entries(dd.entries || {}).forEach(([machine, slots]) => {
        const setups = (dd.setups || []).filter(x => x.machine === machine);
        SLOTS.forEach((sl, slot) => {
          const seen = {};
          list(slots[sl]).forEach(e => {
            const b = e.downtime_breakup;
            if (!b || typeof b !== 'object') return;
            const st = setups.find(x => String(x.plan_id) === String(e.plan_id));
            Object.entries(b).forEach(([k, v]) => {
              let min = Number(v) || 0;
              if (min <= 0) return;
              const typed = /^\d+$/.test(k) ? '' : k.replace(/^OTHER_?/, '').trim();
              const code = /^\d+$/.test(k) ? k : classify(typed);
              const key = code + '|' + typed.toLowerCase();
              min = Math.min(min, 60 - (seen[key] || 0));
              if (min <= 0) return;
              seen[key] = (seen[key] || 0) + min;
              out.push({ machine, s, slot, code, text: typed, min, mould: e.mould_name || (st && st.mould_name) || '' });
            });
          });
        });
      });
    });
    return out;
  }

  /* Total hours per code, largest first. */
  function byReason(rows) {
    const o = {};
    rows.forEach(r => { o[r.code] = (o[r.code] || 0) + r.min / 60; });
    return Object.entries(o).map(([code, h]) => ({ code, h })).sort((a, b) => b.h - a.h);
  }

  /* Breakdowns of minHours or more. A machine fault follows the machine even if the mould
     was changed during the day; a mould fault follows the mould on that machine. */
  function breakdowns(rows, code, minHours) {
    const o = {};
    rows.filter(r => r.code === code).forEach(r => {
      const k = code === '7' ? r.machine + '|' + r.mould : r.machine;
      const x = o[k] || (o[k] = { machine: r.machine, moulds: [], texts: [], h: 0 });
      x.h += r.min / 60;
      if (r.mould && !x.moulds.includes(r.mould)) x.moulds.push(r.mould);
      if (r.text && !x.texts.some(t => t.toLowerCase() === r.text.toLowerCase())) x.texts.push(r.text);
    });
    return Object.values(o).filter(x => x.h >= minHours - 1e-9);
  }

  /* Closed in DPR Settings for that shift? Same match as the DPR page: whole factory,
     building ("E") or line ("E -L1"). */
  function isClosed(closures, machine, s) {
    return (closures || []).some(c => {
      if (c.shift && c.shift !== 'Both' && c.shift !== SHIFTS[s]) return false;
      const p = String(c.plant || '').trim();
      return p === 'All' || p === String(machine.building || '').trim() || p === String(machine.line || '').trim();
    });
  }

  /* Per machine and shift: 'closed' | 'future' | 'ran' | 'stopped' (+ why).
     made(machine, s) = { pcs } or null when there is no DPR entry. */
  function machineStates({ machines, closures, done, made, rows, planOn }) {
    const out = [];
    machines.forEach(m => [0, 1].forEach(s => {
      const x = made(m.name, s);
      if (x && x.pcs > 0) return out.push({ m, s, st: 'ran' });
      if (isClosed(closures, m, s)) return out.push({ m, s, st: 'closed' });
      if (!done[s]) return out.push({ m, s, st: 'future' });
      let why;
      if (x) {
        const top = byReason(rows.filter(r => r.machine === m.name && r.s === s))[0];
        why = top ? top.code : 'NOPROD';
      } else why = planOn && !planOn(m.name) ? '13' : 'NOENTRY';
      out.push({ m, s, st: 'stopped', why });
    }));
    return out;
  }

  return { SLOTS, classify, downtimeRows, byReason, breakdowns, isClosed, machineStates };
});
