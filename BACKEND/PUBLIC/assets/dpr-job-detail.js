/*
 * DPR job popup: one job, whole life (all dates, all machines it ran on).
 * Sections, in this order, each one folds open and shut (choice is remembered):
 *   dates, setup, photos, FPA, progress, what needs attention (shut by default),
 *   machine time, production chart, reasons, colours, shifting.
 * Photos, FPA and the QC half of Setup are filled by loadJobQCEvidence (dpr-script-2.js)
 * through window.jdFill. Calculations: dpr-job-analysis.js.
 * Data: /api/analyze/order and /api/shifting/availability.
 * Uses dprEsc / dprNumber / dprFmtQty / dprFmtDate from dpr-script-2.js.
 */
(function () {
    'use strict';
    const A = window.DprJobAnalysis;
    const esc = dprEsc, qty = dprFmtQty, num = dprNumber;
    const state = { token: 0, data: null, ship: null, shipError: '', details: {}, view: 'hour', colour: '' };
    const $ = (id) => document.getElementById(id);
    const pct = (f, d) => (f === null || f === undefined) ? '–' : (f * 100).toFixed(d === undefined ? 1 : d) + '%';
    const key = (v) => String(v || '').trim().toLowerCase();
    const dayMon = (d) => new Date(String(d).split('T')[0] + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    const stamp = (ts) => new Date(ts).toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    const span = (h) => h >= 48 ? `${(h / 24).toFixed(1)} days` : `${h.toFixed(1)} hrs`;
    const days = (n) => n === null || n === undefined ? '–' : n === 0 ? 'Same day' : `${n} day${Math.abs(n) === 1 ? '' : 's'}`;
    const val = (v, unit) => (v === null || v === undefined || v === '' || Number(v) === 0) ? '–' : `${v}${unit || ''}`;
    const isDone = (st) => ['COMPLETED', 'CLOSED'].includes(String(st || '').trim().toUpperCase());

    // ── Sections ─────────────────────────────────────────────────────────────
    const SECTIONS = [
        ['dates', 'Dates', 'bi-calendar3'],
        ['setup', 'Setup', 'bi-sliders'],
        ['photos', 'Photos', 'bi-images'],
        ['fpa', 'First piece approval (FPA)', 'bi-patch-check'],
        ['progress', 'Production progress', 'bi-speedometer2'],
        ['attention', 'What needs attention', 'bi-exclamation-triangle'],
        ['time', 'Where the machine time went', 'bi-pie-chart'],
        ['trend', 'Production chart', 'bi-bar-chart'],
        ['reasons', 'Downtime and reject reasons', 'bi-list-ol'],
        ['colours', 'Colours', 'bi-palette'],
        ['shifting', 'Shifting', 'bi-truck']
    ];
    const SHUT_BY_DEFAULT = ['attention'];
    const OPEN_KEY = 'jms.dprJobDetail.open';
    function openPrefs() { try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') || {}; } catch (_) { return {}; } }
    function saveOpen(k, open) { try { const p = openPrefs(); p[k] = open; localStorage.setItem(OPEN_KEY, JSON.stringify(p)); } catch (_) { /* private mode */ } }
    const isOpen = (k, prefs) => (k in prefs ? !!prefs[k] : !SHUT_BY_DEFAULT.includes(k));

    function skeleton() {
        const prefs = openPrefs();
        $('jdMain').innerHTML = SECTIONS.map(([k, title, icon]) => `
            <details class="jd-sec" id="jdSec-${k}" data-k="${k}"${isOpen(k, prefs) ? ' open' : ''}${['dates', 'setup', 'photos', 'fpa'].includes(k) ? '' : ' hidden'}>
                <summary><span class="jd-ic"><i class="bi ${icon}"></i></span><h4>${title}</h4><span class="jd-sum" id="jdS-${k}"></span><i class="bi bi-chevron-down jd-chev" aria-hidden="true"></i></summary>
                <div class="jd-sec-body" id="jdB-${k}">${k === 'setup'
                    ? '<div id="jdSetupDpr"><div class="jd-note">Loading job…</div></div><div id="jdQcSetup"><div class="jd-note">Loading QC setup…</div></div>'
                    : ['dates', 'photos', 'fpa'].includes(k) ? '<div class="jd-note">Loading…</div>' : ''}</div>
            </details>`).join('');
        $('jdMain').querySelectorAll('.jd-sec').forEach((el) => el.addEventListener('toggle', () => { saveOpen(el.dataset.k, el.open); syncAllBtn(); }));
        syncAllBtn();
    }

    /** Fill a section body (html '' hides the section) and its folded-header summary. */
    function fill(k, html, sum, tone) {
        const sec = $('jdSec-' + k);
        if (!sec) return;
        if (html !== undefined && html !== null) { $('jdB-' + k).innerHTML = html; sec.hidden = !html; }
        setSum(k, sum, tone);
    }
    function setSum(k, text, tone) {
        const s = $('jdS-' + k);
        if (!s) return;
        s.textContent = text || '';
        s.className = 'jd-sum' + (tone ? ' ' + tone : '');
    }

    function syncAllBtn() {
        const btn = $('jdAllBtn');
        if (!btn) return;
        const secs = [...document.querySelectorAll('#jdMain .jd-sec:not([hidden])')];
        const anyShut = secs.some((s) => !s.open);
        btn.innerHTML = anyShut ? '<i class="bi bi-arrows-expand"></i> Open all' : '<i class="bi bi-arrows-collapse"></i> Close all';
        btn.dataset.open = anyShut ? '1' : '0';
    }
    function jdToggleAll() {
        const open = $('jdAllBtn').dataset.open === '1';
        document.querySelectorAll('#jdMain .jd-sec').forEach((s) => { s.open = open; });
    }

    // ── Open / close ─────────────────────────────────────────────────────────
    function showJobDetails(details, orderNo) {
        if (!details || Object.keys(details).length === 0) {
            if (orderNo) alert('Details not available for this job.');
            return;
        }
        const d = details;
        Object.assign(state, { token: state.token + 1, data: null, ship: null, shipError: '', details: d, view: '', colour: '' });

        // Delete Setup allowed for admin/superadmin + planner, ppc_ass_manager, ppc_manager.
        const del = $('btnDeleteSetup');
        const canDel = !!(window.canDeleteDprEntry && window.canDeleteDprEntry()) && d.id;
        del.style.display = canDel ? '' : 'none';
        window.currentSetupId = canDel ? d.id : null;

        renderHeader({}, d, orderNo);
        $('jdStatus').innerHTML = '';
        $('jdBar').innerHTML = '';
        skeleton();
        $('jdBody').scrollTop = 0;
        $('jobDetailModal').style.display = 'flex';
        loadJobQCEvidence(d);
        load(d, d.order_no || orderNo || '', state.token);
    }

    function closeJobModal() {
        state.token += 1; // answers still on the way belong to a closed popup
        $('jobDetailModal').style.display = 'none';
        closeJobImage();
    }

    async function load(d, orderNo, token) {
        const planId = d.plan_id || d.PlanID || '';
        const qs = new URLSearchParams({ mode: 'overall' });
        // A plan moved to another machine keeps its plan id, so the machine is only needed
        // when there is no plan id; filtering by it hid what the first machine made.
        if (planId) qs.set('planId', planId);
        else if (d.machine) qs.set('machine', d.machine);
        const sq = new URLSearchParams();
        if (planId) sq.set('plan_id', planId);
        else { sq.set('order_no', orderNo); if (d.machine) sq.set('machine', d.machine); }

        const shipReq = window.JPSMS.api.get(`/shifting/availability?${sq}`)
            .then((r) => { if (!r || !r.ok) throw new Error((r && r.error) || 'not available'); return r.data || {}; });
        shipReq.catch(() => {}); // handled below; no unhandled rejection if the job itself fails
        try {
            if (!orderNo) throw new Error('This job has no order number.');
            const ans = await window.JPSMS.api.get(`/analyze/order/${encodeURIComponent(orderNo)}?${qs}`);
            if (token !== state.token) return;
            if (!ans || !ans.ok || !ans.data) throw new Error((ans && ans.error) || 'No data.');
            state.data = ans.data;
        } catch (e) {
            if (token !== state.token) return;
            fill('dates', `<div class="jd-error">Job details could not be loaded: ${esc(e.message || e)}</div>`);
            $('jdSetupDpr').innerHTML = '';
            return;
        }
        renderAll(); // production first; QC and shifting figures fill in when they arrive
        try { const s = await shipReq; if (token !== state.token) return; state.ship = s; }
        catch (e) { if (token !== state.token) return; state.shipError = String(e.message || e); }
        renderAll();
    }

    // ── Header ───────────────────────────────────────────────────────────────
    function renderHeader(info, d, orderNo) {
        const title = info.product_name || info.item_name || d.product_name || d.item_name || info.mould_name || d.mould_name || '-';
        $('jdTitle').textContent = title;
        const mould = info.mould_name || d.mould_name || '';
        const items = [
            ['OR', info.order_no || d.order_no || orderNo],
            ['JC', info.job_card_no || d.job_card_no],
            ['Machine', info.machine || d.machine],
            ['Mould', key(mould) === key(title) ? '' : mould],
            ['Client', info.client_name || d.client_name]
        ].filter((x) => x[1]);
        $('jdMeta').innerHTML = items.map(([l, v]) => `<span>${l} <b>${esc(v)}</b></span>`).join('');
    }

    function renderStatus(m) {
        const st = String(m.info.status || '').trim().toUpperCase();
        let cls = 'idle', text = st ? st.charAt(0) + st.slice(1).toLowerCase() : 'Unknown';
        if (isDone(st)) cls = 'done';
        else if (st === 'RUNNING') cls = 'run';
        else if (/STOP|HOLD|CANCEL|REJECT/.test(st)) cls = 'bad';
        let extra = '';
        if (m.extra > 0) extra = `<span class="jd-status over">${qty(m.extra)} extra</span>`;
        else if (m.plan > 0 && m.balance === 0 && cls === 'run') extra = '<span class="jd-status done">Plan made</span>';
        $('jdStatus').innerHTML = `<span class="jd-status ${cls}">${esc(text)}</span>${extra}`;
        // Slim progress line under the title, so the key figure stays in view.
        const f = m.plan > 0 ? Math.min(1, m.good / m.plan) : 0;
        $('jdBar').innerHTML = m.plan > 0 ? `<span class="jd-track"><i class="c-good" style="width:${(f * 100).toFixed(1)}%"></i></span>
            <span><b>${qty(m.good)}</b> of ${qty(m.plan)} made · ${m.balance > 0 ? `<b class="warn">${qty(m.balance)}</b> left` : '<b class="good">plan made</b>'}</span>` : '';
    }

    // ── Everything ───────────────────────────────────────────────────────────
    function model() {
        const data = state.data, info = { ...(data.info || {}) }, d = state.details;
        // Older plans can miss the setup on the backend answer; the clicked row has it.
        info.std_cycle = info.std_cycle || d.std_cycle_time || d.std_cycle;
        info.std_weight = info.std_weight || d.std_weight;
        info.std_cavity = info.std_cavity || d.std_cavity || d.cavity;
        info.act_cycle = info.act_cycle || d.act_cycle || d.cycle_act;
        info.act_weight = info.act_weight || d.act_weight || d.article_act;
        info.act_cavity = info.act_cavity || d.act_cavity || d.cavity_act;
        info.std_manpower = info.std_manpower || d.std_manpower;
        info.act_manpower = info.act_manpower || d.act_manpower;
        info.act_pcshr = info.act_pcshr || d.pcshr_act;
        const t = data.totals || {};
        const plan = num(info.plan_qty) || num(t.plan), good = num(t.good), rej = num(t.rej);
        const hours = A.hourly(data.logs), target = A.targetPerHour(info);
        const use = A.timeUse(hours, target);
        const b = A.balance(data.colour_stats, plan, good);
        return { data, info, plan, good, rej, balance: b.left, extra: b.extra, hours, target, use, fc: A.forecast(hours, b.left, target, Date.now()) };
    }

    function renderAll() {
        const m = model();
        renderHeader(m.info, state.details);
        renderStatus(m);
        if (!state.view) state.view = m.hours.length > 48 ? 'shift' : 'hour';

        renderDates(m);
        renderSetup(m);
        fill('progress', progressHtml(m), `${qty(m.good)} of ${qty(m.plan)} · ${m.balance > 0 ? qty(m.balance) + ' left' : 'plan made'}${num(m.info.plan_wip_qty) > 0 ? ` · ${qty(m.info.plan_wip_qty)} from WIP stock` : ''}`, m.balance > 0 ? '' : 'good');
        renderFindings(m);
        const u = m.use;
        fill('time', timeHtml(m), u.oee !== null ? `OEE ${pct(u.oee, 0)} · running ${pct(u.availability, 0)}` : `${qty(u.hours)} hours`, u.oee !== null && u.oee < 0.6 ? 'warn' : '');
        fill('trend', '<div id="jdTrend"></div>', m.hours.length ? `${qty(m.hours.length)} hours · ${A.byShift(m.hours).length} shifts` : 'No production yet');
        renderTrend(m);
        const dtTotal = Object.values(m.data.downtime_stats || {}).reduce((a, v) => a + num(v), 0);
        fill('reasons', `<div class="jd-two">${reasonsHtml('Downtime', m.data.downtime_stats, 'min', 'down', m)}${reasonsHtml('Rejects', m.data.rejection_stats, 'pcs', 'rej', m)}</div>`,
            `Stopped ${qty(dtTotal)} min · ${qty(m.rej)} rejected`, dtTotal > 0 || m.rej > 0 ? 'warn' : '');
        const nCol = Object.keys(m.data.colour_stats || {}).length;
        fill('colours', coloursHtml(m), nCol ? `${nCol} colour${nCol === 1 ? '' : 's'}` : '');
        const t = state.ship && state.ship.totals;
        fill('shifting', shiftingHtml(), t ? `${qty(t.shifted)} shifted · ${qty(t.ready)} ready` : '');
        syncAllBtn();
    }

    // ── 1. Dates ─────────────────────────────────────────────────────────────
    function renderDates(m) {
        const done = isDone(m.info.status);
        const tl = A.timeline({ lifecycle: m.data.lifecycle, hours: m.hours, done, finishTs: m.fc && m.fc.finish });
        const year = new Date().getFullYear();
        const node = (s) => {
            const d = s.at;
            const big = d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + (d.getFullYear() !== year ? ' ' + d.getFullYear() : '') : '–';
            const small = d ? d.toLocaleDateString('en-GB', { weekday: 'short' }) + (s.time ? ' · ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }) : '') : 'not yet';
            const gap = s.gap === null ? '' : `<em class="jd-gap ${s.gap > 2 ? 'long' : ''}">${s.gap === 0 ? 'same day' : (s.gap > 0 ? '+' : '') + days(s.gap).toLowerCase()}</em>`;
            return `<li class="${d ? 'on' : ''} ${s.future ? 'future' : ''} ${s.key === 'last' && done ? 'end' : ''}">${gap}<i></i><span>${s.label}</span><b>${big}</b><small>${small}</small></li>`;
        };
        const machines = [...new Set(m.hours.map((h) => h.machine).filter(Boolean))];
        const tile = (l, v, n, cls) => `<div class="${cls || ''}"><span>${l}</span><b>${v}</b><em>${n || ''}</em></div>`;
        const lead = tl.leadDays === null ? '–' : days(tl.leadDays);
        const html = `<ol class="jd-tl">${tl.steps.map(node).join('')}</ol>
            <div class="jd-tiles">
                ${tile('Order to first production', days(tl.orderToStart), tl.orderToStart === null ? 'not started' : 'waiting before the machine started', tl.orderToStart > 3 ? 'warn' : '')}
                ${tile('Production run', tl.runHours === null ? '–' : span(tl.runHours), `${qty(m.use.hours)} hours with a DPR entry`)}
                ${tile(done ? 'Order to finish' : 'Order to expected finish', lead, done ? 'total lead time' : m.fc && m.fc.finish ? 'at the current pace' : 'no finish time yet')}
                ${tile('Machines', qty(machines.length || 1), machines.length > 1 ? machines.map((x) => `${esc(x)} (${qty(m.hours.filter((h) => h.machine === x).reduce((a, h) => a + h.good, 0))})`).join(', ') : esc(machines[0] || m.info.machine || state.details.machine || ''))}
            </div>
            ${forecastHtml(m)}`;
        const or = tl.steps[0].at, end = tl.steps[tl.steps.length - 1];
        const fmt = (d) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
        const sum = [or ? `OR ${fmt(or)}` : '', end.at ? `${done ? 'finished' : 'finish'} ${fmt(end.at)}` : (done ? '' : 'no finish time')].filter(Boolean).join(' → ');
        fill('dates', html, sum, !done && (!m.fc || !m.fc.finish) && m.balance > 0 ? 'warn' : '');
    }

    function forecastHtml(m) {
        const st = String(m.info.status || '').toUpperCase(), fc = m.fc;
        if (isDone(st) || !fc) {
            const last = m.hours.length ? m.hours[m.hours.length - 1].ts : 0;
            return last && (m.balance <= 0 || isDone(st))
                ? `<div class="jd-finish done"><div><span>Last production</span><b>${stamp(last)}</b></div><p>${m.balance > 0 ? `Closed with ${qty(m.balance)} pcs not made.` : 'The planned quantity is made.'}</p></div>` : '';
        }
        if (!fc.paceHours) return `<div class="jd-finish"><div><span>Not started</span><b>${fc.bestHours ? `Needs ${span(fc.bestHours)} at STD` : 'No production yet'}</b></div><p></p></div>`;
        const live = st === 'RUNNING' && fc.silentHours < 4;
        const late = fc.hoursLeft === null || (fc.bestHours && fc.hoursLeft > fc.bestHours * 1.3);
        if (!live) {
            return `<div class="jd-finish late"><div><span>No finish time</span><b>Last entry ${stamp(fc.lastTs)}</b></div>
                <p>${qty(m.balance)} pcs left.${fc.bestHours ? ` Needs ${span(fc.bestHours)} at STD` : ''}${fc.hoursLeft ? `, ${span(fc.hoursLeft)} at its last pace.` : '.'}</p></div>`;
        }
        if (fc.finish === null) return `<div class="jd-finish late"><div><span>No finish time</span><b>No good pieces in the last ${fc.paceHours} hours</b></div><p>${qty(m.balance)} pcs left.${fc.bestHours ? ` Needs ${span(fc.bestHours)} at STD.` : ''}</p></div>`;
        return `<div class="jd-finish ${late ? 'late' : ''}">
            <div><span>Expected finish</span><b>${stamp(fc.finish)}</b></div>
            <p>${span(fc.hoursLeft)} left at ${qty(Math.round(fc.pace))} pcs/hr (last ${fc.paceHours} hours, stops included).${fc.bestFinish ? ` At STD ${qty(Math.round(m.target))} pcs/hr it would finish ${stamp(fc.bestFinish)}.` : ''}</p></div>`;
    }

    // ── 2. Setup (the QC half is filled by loadJobQCEvidence into #jdQcSetup) ─
    function renderSetup(m) {
        const i = m.info, off = [];
        const row = (label, std, act, unit, badIf) => {
            const s = num(std), a = num(act), d = s > 0 && a > 0 ? (a - s) / s : null;
            const bad = d !== null && badIf(d);
            if (bad) off.push(`${label} ${d > 0 ? '+' : '−'}${pct(Math.abs(d), 0)}`);
            return `<tr><td>${label}</td><td class="r">${esc(val(std, unit))}</td><td class="r"><b>${esc(val(act, unit))}</b></td><td class="r ${bad ? 'bad' : d !== null ? 'good' : ''}">${d === null ? '–' : Math.abs(d) < 0.0005 ? 'same' : (d > 0 ? '+' : '−') + pct(Math.abs(d))}</td></tr>`;
        };
        const stdHr = m.target ? Math.round(m.target) : 0;
        $('jdSetupDpr').innerHTML = `<div class="jd-sub">DPR setup <span class="jd-note">entered by the supervisor</span></div>
            <table class="jd-table jd-setup">
            <thead><tr><th></th><th class="r">STD</th><th class="r">Actual</th><th class="r">Difference</th></tr></thead><tbody>
            ${row('Cycle time', i.std_cycle, i.act_cycle, ' s', (d) => d > 0.1)}
            ${row('Part weight', i.std_weight, i.act_weight, ' kg', (d) => Math.abs(d) >= 0.02)}
            ${row('Cavities', i.std_cavity, i.act_cavity, '', (d) => d < 0)}
            ${row('Pcs / hr', stdHr || '', i.act_pcshr, '', (d) => d < -0.1)}
            ${row('Manpower', i.std_manpower, i.act_manpower, '', (d) => d > 0)}
            </tbody></table>`;
        setSum('setup', off.length ? off.join(' · ') : 'Within STD', off.length ? 'bad' : 'good');
    }

    // ── 5. Progress ──────────────────────────────────────────────────────────
    function progressHtml(m) {
        const s = state.ship, t = s && s.totals;
        const f = m.plan > 0 ? m.good / m.plan : 0;
        const base = Math.max(m.plan, m.good, 1);
        const row = (label, v, cls, note, noteCls) => `<div class="jd-flow-row">
            <span class="jd-flow-label">${label}</span>
            <span class="jd-track"><i class="${cls}" style="width:${Math.min(100, (num(v) / base) * 100).toFixed(1)}%"></i></span>
            <b>${qty(v)}</b><span class="jd-flow-note ${noteCls || ''}">${note}</span></div>`;
        const blank = (label) => `<div class="jd-flow-row"><span class="jd-flow-label">${label}</span><span class="jd-track"></span><b>–</b><span class="jd-flow-note">${state.shipError ? 'not available' : 'loading…'}</span></div>`;
        const left = (m.balance > 0 ? `${qty(m.balance)} to make` : 'plan made') + (m.extra > 0 ? `, ${qty(m.extra)} extra` : '');
        let flow = row('Produced', m.good, 'c-good', left, m.balance > 0 ? 'warn' : '');
        if (t) {
            const enforcedNote = s.verification_enforced ? '' : ' (factory server has the full figure)';
            flow += row('QC verified', t.verified, 'c-qc', (t.not_verified > 0 ? `${qty(t.not_verified)} waiting for QC` : 'all checked') + enforcedNote, t.not_verified > 0 ? 'warn' : '');
            flow += row('Shifted', t.shifted, 'c-ship', t.ready > 0 ? `${qty(t.ready)} ready to shift` : 'nothing waiting', t.ready > 0 ? 'warn' : '');
        } else flow += blank('QC verified') + blank('Shifted');

        const orq = num(m.info.or_qty);
        const facts = [
            ['Plan', qty(m.plan) + window.jmsWipTag(m.info.plan_wip_qty), orq && orq !== m.plan ? `of OR ${qty(orq)}` : 'pieces'],
            ['Produced', qty(m.good), pct(f) + ' of plan', 'good'],
            ['Balance', qty(m.balance), m.extra > 0 ? `+${qty(m.extra)} extra made` : m.balance === 0 ? 'done' : pct(m.plan > 0 ? m.balance / m.plan : 0) + ' left', m.balance > 0 ? 'warn' : 'good'],
            ['Reject', qty(m.rej), pct(m.good + m.rej > 0 ? m.rej / (m.good + m.rej) : 0) + ' of all made', m.rej > 0 ? 'bad' : ''],
            ['On shop floor', t ? qty(Math.max(num(t.produced) - num(t.shifted), 0)) : '–', 'made, not shifted']
        ];
        const hold = s && s.hold;
        return `${hold ? `<div class="jd-hold"><i class="bi bi-octagon-fill"></i> QC hold on ${esc(s.machine)}${hold.qty > 0 ? ` (${qty(hold.qty)} pcs)` : ''}: ${esc((hold.reasons || []).join('; ') || 'no reason given')}</div>` : ''}
            <div class="jd-tiles jd-tiles-5">${facts.map(([l, v, n, c]) => `<div class="${c || ''}"><span>${l}</span><b>${v}</b><em>${n}</em></div>`).join('')}</div>
            <div class="jd-flow">${flow}</div>`;
    }

    // ── 6. What needs attention ──────────────────────────────────────────────
    function renderFindings(m) {
        if (!m.hours.length) { fill('attention', ''); return; }
        const list = A.findings({ info: m.info, hours: m.hours, use: m.use, target: m.target, rejStats: m.data.rejection_stats, dtStats: m.data.downtime_stats });
        const icon = { bad: 'bi-exclamation-octagon-fill', warn: 'bi-exclamation-triangle-fill', info: 'bi-info-circle-fill' };
        const bad = list.filter((f) => f.level === 'bad').length, warn = list.filter((f) => f.level === 'warn').length;
        const sum = list.length ? [bad ? `${bad} serious` : '', warn ? `${warn} to watch` : '', !bad && !warn ? `${list.length} note${list.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') : 'Nothing unusual';
        fill('attention', list.length ? `<ul class="jd-find">${list.map((f) => `<li class="${f.level}"><i class="bi ${icon[f.level]}"></i><div><b>${esc(f.title)}</b><p>${esc(f.text)}</p></div></li>`).join('')}</ul>`
            : '<div class="jd-note">Nothing unusual. Reject, downtime, speed and weight are within limits.</div>', sum, bad ? 'bad' : warn ? 'warn' : 'good');
    }

    // ── 7. Machine time ──────────────────────────────────────────────────────
    function timeHtml(m) {
        const u = m.use;
        if (!u.hours) return '';
        const tile = (l, v, n) => `<div><span>${l}</span><b>${v}</b><em>${n}</em></div>`;
        const tiles = `<div class="jd-tiles jd-tiles-5">
            ${tile('OEE', pct(u.oee, 0), u.oee === null ? 'no STD cycle' : 'good pcs against STD')}
            ${tile('Running time', pct(u.availability, 0), `${u.runHours.toFixed(1)} of ${qty(u.hours)} hrs`)}
            ${tile('Speed', pct(u.speed, 0), m.target ? `STD ${qty(Math.round(m.target))} pcs/hr` : 'no STD cycle')}
            ${tile('Quality', pct(u.quality, 0), `${qty(u.good)} good of ${qty(u.good + u.rej)}`)}
            ${tile('Good pcs/hr', qty(Math.round(u.goodPerHour)), 'average, stops included')}
        </div>`;
        let bar = '';
        if (u.parts) {
            const parts = [['Good pieces', u.parts.good, 'c-good'], ['Rejected pieces', u.parts.reject, 'c-rej'], ['Slow running', u.parts.slow, 'c-slow'], ['Stopped', u.parts.down, 'c-down']];
            bar = `<div class="jd-timebar" role="img" aria-label="${parts.map((p) => `${p[0]} ${p[1].toFixed(1)} hours`).join(', ')}">
                ${parts.map(([l, h, c]) => h > 0 ? `<i class="${c}" style="flex:${h.toFixed(3)}" title="${l}: ${h.toFixed(1)} hrs"></i>` : '').join('')}</div>
                <div class="jd-legend">${parts.map(([l, h, c]) => `<span><i class="${c}"></i>${l} <b>${h.toFixed(1)} h</b> ${pct(h / u.hours, 0)}</span>`).join('')}</div>`;
        }
        return `<div class="jd-note jd-mb">${qty(u.hours)} hours with a DPR entry</div>${bar}${tiles}`;
    }

    // ── 8. Production chart ──────────────────────────────────────────────────
    function renderTrend(m) {
        const box = $('jdTrend');
        if (!box) return;
        if (!m.hours.length) { box.innerHTML = '<div class="jd-note">No production entered yet.</div>'; return; }
        const shiftView = state.view === 'shift';
        const all = shiftView ? A.byShift(m.hours) : m.hours;
        const MAX = 48, list = all.slice(-MAX);
        const W = 1000, L = 44, R = 10, T = 18, PH = 170, GAP = 12, DH = 44, X = 34;
        const H = T + PH + GAP + DH + X;
        const step = (W - L - R) / list.length, bw = Math.min(34, step * 0.66);
        const max = Math.max(1, ...list.map((b) => Math.max(b.good + b.rej, m.target * b.hours))) * 1.06;
        const y = (v) => T + PH - (v / max) * PH, dTop = T + PH + GAP, base = dTop + DH;
        const cx = (i) => L + i * step + step / 2;
        const labelEvery = Math.ceil(list.length / (shiftView ? 16 : 18));
        let g = '';
        [0, 0.5, 1].forEach((f) => {
            const v = (max / 1.06) * f;
            g += `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="grid"></line><text x="${L - 6}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end">${qty(Math.round(v))}</text>`;
        });
        g += `<line x1="${L}" x2="${W - R}" y1="${base}" y2="${base}" class="grid"></line><text x="${L - 6}" y="${dTop + DH / 2 + 3}" text-anchor="end">Stop</text>`;
        let last = '';
        list.forEach((b, i) => {
            const x = cx(i) - bw / 2, dayKey = b.date + (shiftView ? '' : b.shift);
            if (dayKey !== last) {
                last = dayKey;
                const lx = L + i * step;
                g += `<line x1="${lx.toFixed(1)}" x2="${lx.toFixed(1)}" y1="${T}" y2="${base + 4}" class="day"></line><text x="${(lx + 3).toFixed(1)}" y="${H - 4}" class="strong">${dayMon(b.date)}${shiftView ? '' : ' ' + esc(b.shift)}</text>`;
            }
            const gh = (b.good / max) * PH, rh = (b.rej / max) * PH, dh = (b.dt / (60 * b.hours)) * DH;
            const name = shiftView ? `${dayMon(b.date)} ${b.shift} (${b.hours} hrs)` : `${dayMon(b.date)} ${b.shift} ${b.slot}`;
            const tip = `${name}\nGood ${qty(b.good)}${m.target ? ` (${pct(b.good / (m.target * b.hours), 0)} of STD)` : ''}\nReject ${qty(b.rej)}${b.good + b.rej ? ` (${pct(b.rej / (b.good + b.rej))})` : ''}\nStopped ${qty(b.dt)} min`;
            g += `<g class="bar"><title>${esc(tip)}</title><rect class="hit" x="${(L + i * step).toFixed(1)}" y="${T}" width="${step.toFixed(1)}" height="${base - T}"></rect>`
                + `<rect class="f-good" x="${x.toFixed(1)}" y="${(T + PH - gh).toFixed(1)}" width="${bw.toFixed(1)}" height="${gh.toFixed(1)}"></rect>`
                + (rh > 0 ? `<rect class="f-rej" x="${x.toFixed(1)}" y="${(T + PH - gh - rh - 1).toFixed(1)}" width="${bw.toFixed(1)}" height="${rh.toFixed(1)}"></rect>` : '')
                + (dh > 0 ? `<rect class="f-down" x="${x.toFixed(1)}" y="${(base - dh).toFixed(1)}" width="${bw.toFixed(1)}" height="${dh.toFixed(1)}"></rect>` : '')
                + (m.target && shiftView ? `<line class="std" x1="${(x - 2).toFixed(1)}" x2="${(x + bw + 2).toFixed(1)}" y1="${y(m.target * b.hours).toFixed(1)}" y2="${y(m.target * b.hours).toFixed(1)}"></line>` : '')
                + '</g>';
            if (i % labelEvery === 0) g += `<text x="${cx(i).toFixed(1)}" y="${base + 15}" text-anchor="middle">${esc(shiftView ? b.shift : b.slot)}</text>`;
        });
        if (m.target && !shiftView) g += `<line class="std" x1="${L}" x2="${W - R}" y1="${y(m.target).toFixed(1)}" y2="${y(m.target).toFixed(1)}"></line><text x="${W - R}" y="${(y(m.target) - 4).toFixed(1)}" text-anchor="end" class="stdt">STD ${qty(Math.round(m.target))}/hr</text>`;

        const shifts = A.byShift(m.hours).reverse();
        box.innerHTML = `<div class="jd-head">
                <div class="jd-legend jd-legend-top"><span><i class="c-good"></i>Good</span><span><i class="c-rej"></i>Reject</span><span><i class="c-down"></i>Stopped time</span>${m.target ? '<span><i class="c-std"></i>STD</span>' : ''}</div>
                <div class="jd-seg" role="group" aria-label="Chart view">
                    <button type="button" class="${shiftView ? '' : 'on'}" onclick="jdView('hour')">Hour by hour</button>
                    <button type="button" class="${shiftView ? 'on' : ''}" onclick="jdView('shift')">Shift by shift</button>
                </div></div>
            <div class="jd-scroll"><svg class="jd-chart" viewBox="0 0 ${W} ${H}">${g}</svg></div>
            ${all.length > MAX ? `<div class="jd-note">Last ${MAX} of ${all.length} ${shiftView ? 'shifts' : 'hours'}.</div>` : ''}
            <details class="jd-more"><summary>Shift table (${shifts.length})</summary><div class="jd-scroll"><table class="jd-table">
                <thead><tr><th>Shift</th><th class="r">Hours</th><th class="r">Good</th><th class="r">Pcs/hr</th>${m.target ? '<th class="r">Of STD</th>' : ''}<th class="r">Reject</th><th class="r">Reject %</th><th class="r">Stopped</th></tr></thead>
                <tbody>${shifts.map((s) => `<tr><td>${dayMon(s.date)} ${esc(s.shift)}</td><td class="r">${s.hours}</td><td class="r"><b>${qty(s.good)}</b></td><td class="r">${qty(Math.round(s.good / s.hours))}</td>${m.target ? `<td class="r">${pct(s.good / (m.target * s.hours), 0)}</td>` : ''}<td class="r">${qty(s.rej)}</td><td class="r">${pct(s.good + s.rej ? s.rej / (s.good + s.rej) : 0)}</td><td class="r">${qty(s.dt)} min</td></tr>`).join('')}</tbody></table></div></details>`;
    }
    function jdView(v) { state.view = v; if (state.data) renderTrend(model()); }

    // ── 9. Reasons ───────────────────────────────────────────────────────────
    function reasonsHtml(title, stats, unit, cls, m) {
        const rows = Object.entries(stats || {}).map(([r, v]) => ({ r, v: num(v) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
        const total = rows.reduce((a, x) => a + x.v, 0), top = rows.length ? rows[0].v : 1;
        const lost = cls === 'down' && m.target ? `, about ${qty(Math.round((total / 60) * m.target))} pcs` : '';
        return `<div class="jd-panel"><div class="jd-head"><div class="jd-sub">${title}</div><span class="jd-note">${rows.length ? `${qty(total)} ${unit}${lost}` : ''}</span></div>
            ${rows.length ? rows.map((x) => `<div class="jd-reason"><div><span>${esc(x.r)}</span><b>${qty(x.v)} <em>${pct(x.v / total, 0)}</em></b></div><span class="jd-track"><i class="c-${cls}" style="width:${((x.v / top) * 100).toFixed(1)}%"></i></span></div>`).join('')
                : '<div class="jd-note">None entered.</div>'}</div>`;
    }

    // ── 10. Colours (production + QC + shifting in one table) ────────────────
    function coloursHtml(m) {
        const s = state.ship, stats = m.data.colour_stats || {};
        const ship = new Map((s && s.colours || []).map((c) => [key(c.colour), c]));
        const rows = Object.keys(stats).map((c) => ({ name: c, ...stats[c], s: ship.get(key(c)) }));
        /* pieces taken from WIP stock at Create Plan; a colour made of WIP only has no plan row */
        const wip = window.jmsWipByColour(m.info.colour_details);
        const has = new Set(rows.map((r) => key(r.name)));
        (Array.isArray(m.info.colour_details) ? m.info.colour_details : []).forEach((c) => {
            const name = c.colourName || '';
            if (num(c.wipQty) > 0 && !has.has(key(name))) { has.add(key(name)); rows.push({ name, s: ship.get(key(name)) }); }
        });
        const wipTag = (name) => window.jmsWipTag(wip.get(String(name || '').trim().toUpperCase()));
        rows.sort((a, b) => num(b.plan_qty) - num(a.plan_qty) || num(b.good_qty) - num(a.good_qty));
        const bal = (n) => n > 0 ? `<b class="warn">${qty(n)}</b>` : n === 0 ? '<b class="good">Done</b>' : `<b class="over">${qty(-n)} extra</b>`;
        const cell = (c, f, cls) => c ? `<td class="r ${c[f] > 0 && cls ? cls : ''}">${qty(c[f])}</td>` : '<td class="r">–</td>';
        const t = s && s.totals;
        const un = s && s.unassigned && num(s.unassigned.shifted) > 0;
        return `<div class="jd-note jd-mb">Click a produced figure for its hour-by-hour entries</div>
            <div class="jd-scroll"><table class="jd-table">
                <thead><tr><th>Colour</th><th class="r">Plan</th><th class="r">Produced</th><th class="r">Balance</th><th class="r">Reject</th><th class="r">QC verified</th><th class="r">Waiting QC</th><th class="r">Shifted</th><th class="r">Ready to shift</th></tr></thead>
                <tbody>${rows.length ? rows.map((r) => {
                    const p = num(r.plan_qty), g = num(r.good_qty), j = num(r.rej_qty);
                    return `<tr><td><b>${esc(r.name)}</b></td><td class="r">${p ? qty(p) : '–'}${wipTag(r.name)}</td>
                        <td class="r"><button type="button" class="jd-link" data-c="${esc(r.name)}" onclick="openColourHistory(this.dataset.c)">${qty(g)}</button>${p ? `<span class="jd-track sm"><i class="c-good" style="width:${Math.min(100, (g / p) * 100).toFixed(1)}%"></i></span>` : ''}</td>
                        <td class="r">${p ? bal(p - g) : '–'}</td><td class="r ${j > 0 ? 'bad' : ''}">${qty(j)}${j > 0 ? ` <em>${pct(j / (g + j))}</em>` : ''}</td>
                        ${cell(r.s, 'verified')}${cell(r.s, 'not_verified', 'warn')}${cell(r.s, 'shifted')}${cell(r.s, 'ready', 'warn')}</tr>`;
                }).join('') : '<tr><td colspan="9" class="jd-note">No production entered yet.</td></tr>'}
                ${un ? `<tr><td>No colour (manual shift)</td><td colspan="6"></td><td class="r">${qty(s.unassigned.shifted)}</td><td></td></tr>` : ''}</tbody>
                ${rows.length > 1 || un ? `<tfoot><tr><td>Total</td><td class="r">${qty(m.plan)}${window.jmsWipTag(m.info.plan_wip_qty)}</td><td class="r">${qty(m.good)}</td><td class="r">${bal(m.balance > 0 ? m.balance : -m.extra)}${m.balance > 0 && m.extra > 0 ? ` <em>+${qty(m.extra)} extra</em>` : ''}</td><td class="r">${qty(m.rej)}</td><td class="r">${t ? qty(t.verified) : '–'}</td><td class="r">${t ? qty(t.not_verified) : '–'}</td><td class="r">${t ? qty(t.shifted) : '–'}</td><td class="r">${t ? qty(t.ready) : '–'}</td></tr></tfoot>` : ''}
            </table></div>${historyHtml()}`;
    }

    function historyHtml() {
        const c = state.colour;
        if (!c) return '<div id="jdHistory"></div>';
        const rows = ((state.data.history || {})[c] || []).slice()
            .sort((a, b) => A.slotEnd(b.date, b.shift, b.hour_slot) - A.slotEnd(a.date, a.shift, a.hour_slot));
        return `<div id="jdHistory" class="jd-history"><div class="jd-head"><div class="jd-sub">${esc(c)}: entries</div><button type="button" class="jd-btn" onclick="closeColourHistory()">Hide</button></div>
            ${rows.length ? `<div class="jd-scroll jd-tall"><table class="jd-table"><thead><tr><th>Date</th><th>Shift</th><th>Hour</th><th>Machine</th><th class="r">Good</th><th class="r">Reject</th><th class="r">Stopped</th><th>Entered by</th></tr></thead>
            <tbody>${rows.map((r) => `<tr><td>${esc(dprFmtDate(r.date))}</td><td>${esc(r.shift || '-')}</td><td>${esc(r.hour_slot || '-')}</td><td>${esc(r.machine || '-')}</td><td class="r"><b>${qty(r.good)}</b></td><td class="r ${num(r.reject) > 0 ? 'bad' : ''}">${qty(r.reject)}</td><td class="r">${qty(r.downtime)} min</td><td>${esc(r.by || '-')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="jd-note">No entries for this colour.</div>'}</div>`;
    }
    function swapHistory() {
        const el = $('jdHistory');
        if (el && state.data) { el.outerHTML = historyHtml(); if (state.colour) $('jdHistory').scrollIntoView({ block: 'nearest' }); }
    }
    function openColourHistory(colour) { state.colour = colour; swapHistory(); }
    function closeColourHistory() { state.colour = ''; swapHistory(); }

    // ── 11. Shifting ─────────────────────────────────────────────────────────
    function shiftingHtml() {
        const s = state.ship;
        if (!s) return state.shipError ? `<div class="jd-error">QC and shifting figures could not be loaded: ${esc(state.shipError)}</div>` : '';
        const loc = (s.totals && s.totals.by_location) || [], recent = s.recent || [];
        if (!loc.length && !recent.length) return '';
        return `${loc.length ? `<div class="jd-chips">${loc.map((l) => `<span>${esc(l.location)} <b>${qty(l.qty)}</b></span>`).join('')}</div>` : ''}
            ${recent.length ? `<details class="jd-more"><summary>Latest entries (${recent.length})</summary><div class="jd-scroll"><table class="jd-table"><thead><tr><th>When</th><th>Colour</th><th>To</th><th>Label</th><th>By</th><th class="r">Pcs</th><th class="r">Kg</th></tr></thead><tbody>
            ${recent.map((r) => `<tr><td>${r.at ? stamp(r.at) : '–'}</td><td>${esc(r.colour || 'Manual')}</td><td>${esc(r.location)}</td><td>${esc(r.label || 'Manual')}</td><td>${esc(r.by)}</td><td class="r"><b>${qty(r.qty)}</b></td><td class="r">${r.kg ? num(r.kg).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '–'}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;
    }

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || $('jobDetailModal').style.display === 'none') return;
        if ($('modalJobImageViewer').style.display !== 'none') closeJobImage(); else closeJobModal();
    });

    Object.assign(window, { showJobDetails, closeJobModal, jdView, jdToggleAll, openColourHistory, closeColourHistory, jdFill: fill, jdSum: setSum });
})();
