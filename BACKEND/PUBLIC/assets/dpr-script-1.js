        function dprEscHtml(value) {
            return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
        }

        // Strip "LINE>" prefix from machine codes — e.g. "C -L1>C-L1-OM-660-1" → "C-L1-OM-660-1"
        function stripMachPfx(s) {
            const t = String(s || '').trim();
            return t.includes('>') ? t.split('>').pop().trim() : t;
        }

        // --- STALE MACHINE ALERT UI (3h no production) ---
        // Banner at the top of the summary + pulsing row highlight + a floating toast that
        // follows the user while stale rows scroll through the viewport, showing the
        // machine's colour-wise production so far.
        let dprStaleObserver = null;

        function dprStaleColourTable(colours) {
            const rows = Object.entries(colours || {});
            if (!rows.length) return '<div style="color:#94a3b8; font-style:italic; font-size:0.75rem">No colour-wise production logged yet this shift.</div>';
            return `
                <table style="width:100%; border-collapse:collapse; font-size:0.74rem; margin-top:6px">
                    <thead>
                        <tr style="color:#64748b; text-transform:uppercase; font-size:0.62rem; font-weight:800">
                            <th style="text-align:left; padding:3px 4px; border-bottom:1px solid #f1f5f9">Colour</th>
                            <th style="text-align:right; padding:3px 4px; border-bottom:1px solid #f1f5f9">Produced</th>
                            <th style="text-align:right; padding:3px 4px; border-bottom:1px solid #f1f5f9">Reject</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(([c, v]) => `
                        <tr>
                            <td style="padding:3px 4px; font-weight:800; color:#334155">${dprEscHtml(c)}</td>
                            <td style="padding:3px 4px; text-align:right; font-weight:900; color:#15803d">${Number(v.good || 0).toLocaleString('en-IN')}</td>
                            <td style="padding:3px 4px; text-align:right; font-weight:800; color:#dc2626">${Number(v.rej || 0).toLocaleString('en-IN')}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>`;
        }

        function dprStaleToastEl() {
            let toast = document.getElementById('dprStaleToast');
            if (!toast) {
                toast = document.createElement('div');
                toast.id = 'dprStaleToast';
                document.body.appendChild(toast);
            }
            return toast;
        }

        function dprShowStaleToast(info) {
            if (sessionStorage.getItem('dprStaleToastHidden') === '1') return;
            const toast = dprStaleToastEl();
            toast.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px">
                    <div style="min-width:0">
                        <div style="font-weight:900; color:#b91c1c; font-size:0.82rem"><i class="bi bi-exclamation-triangle-fill"></i> ${dprEscHtml(stripMachPfx(info.machine))}</div>
                        <div style="color:#7f1d1d; font-weight:700; font-size:0.72rem; margin-top:1px">No production entry for the last ${info.silentHrs >= 3 ? info.silentHrs : 3} hrs (${info.shift} shift)</div>
                    </div>
                    <button onclick="this.closest('#dprStaleToast').style.display='none'; sessionStorage.setItem('dprStaleToastHidden','1')" title="Hide for this session" style="border:0; background:#fee2e2; color:#b91c1c; border-radius:8px; font-weight:900; cursor:pointer; padding:2px 8px; flex:0 0 auto">×</button>
                </div>
                <div style="font-size:0.62rem; color:#94a3b8; font-weight:800; text-transform:uppercase; margin-top:8px">Colour-wise (this shift)</div>
                ${dprStaleColourTable(info.colours)}
            `;
            toast.style.display = 'block';
        }

        function renderStaleMachineAlerts(container, staleMachines, opts) {
            const noBanner = !!(opts && opts.noBanner);
            // Cleanup previous render
            if (dprStaleObserver) { dprStaleObserver.disconnect(); dprStaleObserver = null; }
            const oldToast = document.getElementById('dprStaleToast');
            if (oldToast) oldToast.style.display = 'none';
            const oldBanner = document.getElementById('dprStaleBanner');
            if (oldBanner) oldBanner.remove();
            if (!container || !Array.isArray(staleMachines) || !staleMachines.length) return;

            const byMachine = {};
            staleMachines.forEach(s => { byMachine[s.machine] = s; });

            // 1. Row highlight + badge on each stale machine's sticky cell
            const staleCells = [];
            staleMachines.forEach(s => {
                const cell = container.querySelector(`td[data-dpr-machine="${(window.CSS && CSS.escape) ? CSS.escape(s.machine) : s.machine}"][data-dpr-shift="${s.shift}"][data-dpr-date="${s.date}"]`);
                if (!cell) return;
                cell.classList.add('stale-3h-cell');
                const labelDiv = cell.querySelector('div');
                if (labelDiv && !labelDiv.querySelector('.stale-3h-badge')) {
                    labelDiv.insertAdjacentHTML('beforeend', `<span class="stale-3h-badge" title="Missing slots: ${dprEscHtml(s.missing.join(', '))}"><i class="bi bi-hourglass-split"></i> 3h NO ENTRY</span>`);
                }
                staleCells.push({ cell, info: s });
            });

            // 2. Alert banner at the very top of the summary (skipped when the
            //    caller supplies its own banner, e.g. the Stopped-machines alert).
            if (noBanner) return;
            const chips = staleMachines.map((s, i) => `<button data-stale-idx="${i}" style="border:1px solid #fecaca; background:#fff; color:#b91c1c; border-radius:999px; padding:3px 12px; font-weight:900; font-size:0.75rem; cursor:pointer; white-space:nowrap">${dprEscHtml(stripMachPfx(s.machine))} · ${s.silentHrs}h</button>`).join('');
            const banner = document.createElement('div');
            banner.id = 'dprStaleBanner';
            banner.style.cssText = 'background:#fef2f2; border:1px solid #fecaca; border-left:6px solid #dc2626; border-radius:12px; padding:12px 16px; margin-bottom:16px; box-shadow:0 4px 10px rgba(220,38,38,0.08)';
            banner.innerHTML = `
                <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap">
                    <span style="font-weight:900; color:#b91c1c; font-size:0.9rem"><i class="bi bi-exclamation-triangle-fill"></i> ${staleMachines.length} machine${staleMachines.length === 1 ? ' has' : 's have'} NO production entry for the last 3+ hours</span>
                    <div style="display:flex; gap:6px; flex-wrap:wrap">${chips}</div>
                </div>`;
            container.prepend(banner);
            banner.querySelectorAll('[data-stale-idx]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const s = staleMachines[Number(btn.dataset.staleIdx)];
                    const target = staleCells.find(c => c.info === s);
                    if (target) {
                        target.cell.closest('tr')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        dprShowStaleToast(s);
                    }
                });
            });

            // 3. Scroll-follow toast: while a stale row is visible in the viewport, show its
            //    colour-wise info; hide when none are visible.
            if ('IntersectionObserver' in window && staleCells.length) {
                const visible = new Map();
                dprStaleObserver = new IntersectionObserver((entriesList) => {
                    entriesList.forEach(en => {
                        const match = staleCells.find(c => c.cell === en.target);
                        if (!match) return;
                        if (en.isIntersecting) visible.set(match.info.machine, match.info);
                        else visible.delete(match.info.machine);
                    });
                    if (visible.size) {
                        dprShowStaleToast(visible.values().next().value);
                    } else {
                        const toast = document.getElementById('dprStaleToast');
                        if (toast) toast.style.display = 'none';
                    }
                }, { threshold: 0.3 });
                staleCells.forEach(c => dprStaleObserver.observe(c.cell));
            }
        }

        // --- MACHINE STOPPED (no production > 2h, any reason) ALERT ---
        // A machine that holds an active plan but has produced nothing (good=0 &
        // shots=0) for over two hours is "stopped" — including stoppages carried over
        // from a previous day. Backend: GET /api/dpr/stopped-machines.
        async function dprRenderStoppedBanner(container) {
            const old = document.getElementById('dprStoppedBanner');
            if (old) old.remove();
            if (!container) return;
            try {
                const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
                // Scope the banner to the Factory dropdown too, so it matches the matrix below.
                const bannerFactory = document.getElementById('s-factory')?.value || '';
                const res = await api.get(`/dpr/stopped-machines?factory_id=${encodeURIComponent(bannerFactory || 'all')}`);
                const list = (res && res.ok && Array.isArray(res.data)) ? res.data : [];
                window.__dprStoppedMachines = list;
                if (!list.length) return;
                const carried = list.filter(s => s.carried).length;
                const banner = document.createElement('div');
                banner.id = 'dprStoppedBanner';
                banner.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;background:#fef2f2;border:1px solid #fca5a5;border-left:5px solid #dc2626;border-radius:12px;padding:10px 14px;margin-bottom:14px';
                banner.innerHTML = `
                    <span style="font-weight:900;color:#b91c1c;font-size:0.9rem">
                      <i class="bi bi-exclamation-octagon-fill"></i>
                      ${list.length} machine${list.length === 1 ? '' : 's'} STOPPED — no production for 2 hr+${carried ? ` <span style="font-weight:700;color:#9a3412">(${carried} since a previous day)</span>` : ''}
                    </span>
                    <button id="dprStoppedViewBtn" style="border:1px solid #dc2626;background:#dc2626;color:#fff;border-radius:8px;padding:5px 14px;font-weight:800;font-size:0.78rem;cursor:pointer;white-space:nowrap">
                      <i class="bi bi-list-ul"></i> View stopped machines
                    </button>`;
                banner.querySelector('#dprStoppedViewBtn').onclick = () => dprShowStoppedModal(list);
                container.prepend(banner);
            } catch (e) { console.warn('Stopped-machine banner failed (non-fatal):', e); }
        }

        function dprShowStoppedModal(list) {
            const esc = (typeof dprEscHtml === 'function') ? dprEscHtml : (s => String(s == null ? '' : s));
            const strip = (typeof stripMachPfx === 'function') ? stripMachPfx : (s => s);
            const fmtSince = iso => {
                if (!iso) return '—';
                const d = new Date(iso); if (isNaN(d.getTime())) return '—';
                const p = n => String(n).padStart(2, '0');
                return `${p(d.getDate())}-${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]} ${p(d.getHours())}:${p(d.getMinutes())}`;
            };
            const dur = s => (s.silentHrs >= 1 ? s.silentHrs + 'h' : (s.silentMin || 0) + 'm');
            const rows = list.map((s, i) => `
                <tr${s.carried ? ' style="background:#fff7ed"' : ''}>
                  <td style="border:1px solid #e2e8f0;padding:6px 10px;text-align:center">${i + 1}</td>
                  <td style="border:1px solid #e2e8f0;padding:6px 10px;font-weight:700">${esc(strip(s.machine))}</td>
                  <td style="border:1px solid #e2e8f0;padding:6px 10px">${esc(s.mould || '-')}</td>
                  <td style="border:1px solid #e2e8f0;padding:6px 10px;text-align:center">${fmtSince(s.stoppedSince)}${s.carried ? ' <span style="font-size:0.62rem;font-weight:800;color:#9a3412;background:#ffedd5;border-radius:6px;padding:1px 5px">PREV DAY</span>' : ''}</td>
                  <td style="border:1px solid #e2e8f0;padding:6px 10px;text-align:center;font-weight:800;color:#b91c1c">${dur(s)}</td>
                  <td style="border:1px solid #e2e8f0;padding:6px 10px;color:#9a3412;font-weight:700">${esc(s.reason || '-')}</td>
                </tr>`).join('');
            const host = document.createElement('div');
            host.id = 'dprStoppedModal';
            host.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px';
            host.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:820px;width:100%;max-height:88vh;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.3)">
                <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid #e2e8f0;position:sticky;top:0;background:#fff">
                  <h3 style="margin:0;font-size:1rem;font-weight:800;color:#b91c1c"><i class="bi bi-exclamation-octagon-fill"></i> Stopped Machines — no production 2 hr+ (${list.length})</h3>
                  <button onclick="document.getElementById('dprStoppedModal').remove()" style="background:none;border:none;font-size:1.4rem;cursor:pointer;line-height:1">&times;</button>
                </div>
                <div style="padding:14px 18px">
                  <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:flex-end;margin-bottom:12px;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px">
                    <span style="font-size:0.74rem;font-weight:700;color:#475569;margin-right:auto"><i class="bi bi-file-earmark-excel" style="color:#166534"></i> Download machine-wise downtime report</span>
                    <input id="dprDtDate" type="date" value="${new Date().toISOString().slice(0,10)}" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:0.78rem">
                    <select id="dprDtShift" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:0.78rem">
                      <option value="Full">Full Day</option>
                      <option value="Day">Day</option>
                      <option value="Night">Night</option>
                    </select>
                    <button onclick="window.dprDownloadDowntimeReport()" style="border:1px solid #166534;background:#166534;color:#fff;border-radius:7px;padding:5px 12px;font-weight:800;font-size:0.76rem;cursor:pointer;white-space:nowrap"><i class="bi bi-download"></i> Excel</button>
                  </div>
                  <div style="overflow-x:auto">
                    <table style="width:100%;border-collapse:collapse;font-size:.82rem">
                      <thead><tr style="background:#b91c1c;color:#fff">
                        <th style="border:1px solid #e2e8f0;padding:6px 10px">#</th>
                        <th style="border:1px solid #e2e8f0;padding:6px 10px;text-align:left">Machine</th>
                        <th style="border:1px solid #e2e8f0;padding:6px 10px;text-align:left">Running Plan</th>
                        <th style="border:1px solid #e2e8f0;padding:6px 10px">Stopped Since</th>
                        <th style="border:1px solid #e2e8f0;padding:6px 10px">Duration</th>
                        <th style="border:1px solid #e2e8f0;padding:6px 10px;text-align:left">Reason (Why)</th>
                      </tr></thead>
                      <tbody>${rows}</tbody>
                    </table>
                  </div>
                  <div style="margin-top:10px;font-size:0.72rem;color:#64748b">"Stopped" = the machine has an active plan but recorded no production (0 pcs) for over two hours, for any reason. Rows shaded orange carried over from a previous day.</div>
                </div></div>`;
            host.addEventListener('click', e => { if (e.target === host) host.remove(); });
            document.body.appendChild(host);
        }

        // Download the machine-wise downtime Excel report for the chosen date + shift.
        // Server-generated xlsx (ExcelJS); sends auth + factory headers like the other
        // report downloads. Columns: Machine, Running Plan, Total Time, Available Time,
        // Downtime, Reason — for every machine holding an active plan.
        window.dprDownloadDowntimeReport = async function () {
            const date = (document.getElementById('dprDtDate') || {}).value || new Date().toISOString().slice(0, 10);
            const shift = (document.getElementById('dprDtShift') || {}).value || 'Full';
            let factoryId = '';
            try { factoryId = localStorage.getItem('jpsms_factory_id') || ''; } catch (_) {}
            const url = `/api/reports/machine-downtime.xlsx?date=${encodeURIComponent(date)}&shift=${encodeURIComponent(shift)}${factoryId ? `&factory_id=${encodeURIComponent(factoryId)}` : ''}`;
            const headers = {};
            try {
                const token = localStorage.getItem('token');
                if (token) headers['Authorization'] = `Bearer ${token}`;
                const u = JSON.parse(localStorage.getItem('user') || '{}');
                if (u && u.username) headers['X-User-Name'] = u.username;
                if (factoryId) headers['X-Factory-ID'] = factoryId;
            } catch (_) {}
            try {
                if (window.JPSMS && JPSMS.toast) JPSMS.toast('Preparing Excel…', 'info');
                const res = await fetch(url, { headers });
                if (!res.ok) throw new Error(`Download failed (${res.status})`);
                const blob = await res.blob();
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = `Machine_Downtime_${date}_${shift}.xlsx`;
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(() => URL.revokeObjectURL(a.href), 4000);
            } catch (e) {
                if (window.JPSMS && JPSMS.toast) JPSMS.toast(e.message || 'Excel download failed', 'error');
                else alert(e.message || 'Excel download failed');
            }
        };

        // --- CODE MAPPINGS ---
        const REJECTION_CODES = {
            'A': 'Short Shot',
            'B': 'Shrinkage',
            'C': 'Silver / Color Streak',
            'D': 'Flow Line / Weld Line',
            'E': 'Fitment Issue',
            'F': 'Dent / Air Trap',
            'G': 'Warpage',
            'H': 'Black Dot / Water Mark',
            'I': 'Startup Rejection',
            'J': 'Bottom Cracking',
            'K': 'Scratches',
            'L': 'Overlap',
            'M': 'Punching Issue'
        };
        const DOWNTIME_CODES = {
            '1': 'Manpower Shortage',
            '2': 'Mould Change',
            '3': 'Accessories Issue',
            '4': 'No Material',
            '5': 'Machine Maintenance',
            '6': 'Nozzle Blockage',
            '7': 'Mould Problem',
            '8': 'Power / Heater Failure',
            '9': 'Color Change',
            '10': 'Process Setting',
            '11': 'Mould Trial',
            '12': 'Crane / Loading'
        };
        // Quick-action reasons: icon + colors per entry_type (single source of truth
        // for override cells, in-slot downtime badges and the legend). Lives in
        // machine-status-meta.js so the Planning Machine Grid shows the same reasons;
        // the inline copy is only a fallback if that file fails to load.
        const QUICK_ACTION_META = window.JMS_QUICK_ACTION_META || {
            Maintenance:      { label: 'Machine Maintenance', short: 'M/C Maint',   code: 'M/C',     icon: 'bi-tools',                 color: '#713f12', bg: '#fde047', bd: '#eab308' },
            ManPowerShortage: { label: 'Manpower Shortage',   short: 'MP Short',    code: 'MP',      icon: 'bi-person-slash',          color: '#b91c1c', bg: '#fee2e2', bd: '#fca5a5' },
            NoPlan:           { label: 'No Plan',             short: 'No Plan',     code: 'No Plan', icon: 'bi-calendar-x',            color: '#e11d48', bg: '#fff1f2', bd: '#fda4af' },
            MouldMaintenance: { label: 'Mould Maintenance',   short: 'Mould Maint', code: 'Mould',   icon: 'bi-wrench-adjustable',     color: '#a16207', bg: '#fefce8', bd: '#fde047' },
            MouldTrial:       { label: 'Mould Trial',         short: 'Trial',       code: 'Trial',   icon: 'bi-clipboard2-pulse',      color: '#7c3aed', bg: '#f5f3ff', bd: '#ddd6fe' },
            PowerCut:         { label: 'Power Cut',           short: 'Power Cut',   code: 'Power',   icon: 'bi-lightning-charge-fill', color: '#1e40af', bg: '#eff6ff', bd: '#bfdbfe' },
            MouldChangeover:  { label: 'Mould Changeover',    short: 'Mould C/O',   code: 'C/O',     icon: 'bi-arrow-repeat',          color: '#b91c1c', bg: '#fee2e2', bd: '#fca5a5' }
        };
        // downtime_breakup reason code → QUICK_ACTION_META key
        const QUICK_ACTION_BY_CODE = { '1': 'ManPowerShortage', '2': 'MouldChangeover', '5': 'Maintenance', '7': 'MouldMaintenance', '8': 'PowerCut', '11': 'MouldTrial', '13': 'NoPlan' };
        // activeOverrideStatus display string → QUICK_ACTION_META key (status strings drive
        // the carry-forward logic and must stay unchanged; this maps them to visuals)
        const QUICK_ACTION_BY_STATUS = {
            '🏭 Machine Maintenance': 'Maintenance',
            'Man Power Shortage':     'ManPowerShortage',
            'NO PLAN':                'NoPlan',
            'MOULD MAINT':            'MouldMaintenance',
            'MOULD TRIAL':            'MouldTrial',
            '⚡ POWER CUT':           'PowerCut',
            'Mould Changeover':       'MouldChangeover'
        };

        // --- DETAIL MODAL LOGIC ---
        // QC mark on a Compliance Summary cell: H hold, ✕ rejected, ◆ deviation, ⚠ qty changed, ✓ verified.
        window.qcMarkHtml = function (entry) {
            const st = entry.qc_verify_status;
            let icon, color, title;
            if (entry.qc_hold) { icon = 'bi-pause-circle-fill'; color = '#d97706'; title = 'QC Hold'; }
            else if (st === 'Rejected') { icon = 'bi-x-circle-fill'; color = '#dc2626'; title = 'Rejected by QC'; }
            else if (st === 'Deviation') { icon = 'bi-exclamation-diamond-fill'; color = '#7c3aed'; title = 'QC Deviation'; }
            else if (st === 'Discrepancy') { icon = 'bi-exclamation-triangle-fill'; color = '#ea580c'; title = 'QC changed qty'; }
            else if (entry.qc_verified) { icon = 'bi-patch-check-fill'; color = '#16a34a'; title = 'QC Verified'; }
            else return '';
            return `<span title="${title} — tap for details" aria-label="${title}" style="margin-left:auto;color:${color};font-size:0.88rem;line-height:1;flex:0 0 auto"><i class="bi ${icon}"></i></span>`;
        };

        // QC Setup vs STD (mould master): weight ±5%, cycle time ±10%, cavity exact, runner weight ±5%.
        window.qcSetupProblems = function (st) {
            const n = v => (v === null || v === undefined || v === '' || isNaN(Number(v))) ? null : Number(v);
            const off = (std, act, tol) => { const a = n(act), b = n(std); return a !== null && b !== null && b > 0 && Math.abs(a - b) / b > tol; };
            const out = [];
            if (off(st.std_weight, st.act_weight, 0.05)) out.push('Wt');
            if (off(st.std_cycle_time, st.act_cycle_time, 0.10)) out.push('Cycle');
            if (n(st.std_cavity) !== null && n(st.act_cavity) !== null && n(st.std_cavity) !== n(st.act_cavity)) out.push('Cavity');
            if (off(st.std_runner_weight, st.act_runner_weight, 0.05)) out.push('Runner');
            return out;
        };

        window.showEntryDetails = (entry) => {
            const e = typeof entry === 'string' ? JSON.parse(decodeURIComponent(entry)) : entry;
            const content = document.getElementById('modal-details-content');

            let html = `
                <div style="margin-bottom:20px; text-align:center">
                    <div style="font-size:0.9rem; color:#64748b; font-weight:600">${e.mould_no || '-'} / ${e.colour || '-'}</div>
                    <div style="font-size:1.2rem; margin-top:5px">
                        <span style="font-weight:700; color:#16a34a">${e.good_qty} OK</span>
                        ${e.reject_qty > 0 ? `<span style="margin:0 10px; color:#cbd5e1">|</span><span style="font-weight:700; color:#ef4444">${e.reject_qty} Rej</span>` : ''}
                        ${e.downtime_min > 0 ? `<span style="margin:0 10px; color:#cbd5e1">|</span><span style="font-weight:700; color:#db2777">${(e.downtime_min / 60).toFixed(1)}h DT</span>` : ''}
                    </div>
                </div>
            `;

            // QC Verification (Verified / Qty changed / Rejected / Deviation / Hold) + who / when / remarks
            if (e.qc_verified || e.qc_hold) {
                const fmtWhen = e.qc_verified_at ? new Date(e.qc_verified_at).toLocaleString() : '';
                let badge, bg, bc, fg;
                if (e.qc_hold) { badge = '⏸ On Hold'; bg = '#fffbeb'; bc = '#fde68a'; fg = '#b45309'; }
                else if (e.qc_verify_status === 'Rejected') { badge = '✘ Rejected by QC'; bg = '#fff1f2'; bc = '#fecaca'; fg = '#be123c'; }
                else if (e.qc_verify_status === 'Deviation') { badge = '◆ Deviation'; bg = '#f5f3ff'; bc = '#ddd6fe'; fg = '#6d28d9'; }
                else if (e.qc_verify_status === 'Discrepancy') { badge = '⚠ QC changed qty'; bg = '#fff7ed'; bc = '#fed7aa'; fg = '#c2410c'; }
                else { badge = '✔ QC Verified'; bg = '#ecfdf5'; bc = '#a7f3d0'; fg = '#047857'; }
                const holdPics = (Array.isArray(e.qc_hold_images) ? e.qc_hold_images : [])
                    .filter(u => /^\/uploads\/qc-images\/[A-Za-z0-9._-]+$/.test(String(u)));
                html += `<div style="margin-top:16px;padding:10px 12px;background:${bg};border:1px solid ${bc};border-radius:8px">
                    <div style="font-weight:800;color:${fg}">${badge}</div>
                    ${(e.qc_verified_by || fmtWhen) ? `<div style="font-size:0.82rem;color:#475569;margin-top:3px">By <b>${e.qc_verified_by || '—'}</b>${fmtWhen ? ' · ' + fmtWhen : ''}</div>` : ''}
                    ${e.qc_verify_status === 'Discrepancy' ? `<div style="font-size:0.82rem;color:#475569;margin-top:3px">QC qty: <b>${e.qc_good_qty ?? '—'}</b> good / <b>${e.qc_reject_qty ?? '—'}</b> rej (supervisor: ${e.good_qty} / ${e.reject_qty || 0})</div>` : ''}
                    ${e.qc_hold_reason ? `<div style="font-size:0.82rem;color:#475569;margin-top:3px">Hold reason: <b>${e.qc_hold_reason}</b>${e.qc_hold_qty ? ` · Qty <b>${e.qc_hold_qty}</b>` : ''}${e.qc_hold_by ? ` · by <b>${e.qc_hold_by}</b>` : ''}</div>` : ''}
                    ${holdPics.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${holdPics.map(u => `<a href="${u}" target="_blank" rel="noopener"><img src="/api/qc/thumb?src=${encodeURIComponent(u)}&w=200" alt="Hold photo" style="width:72px;height:72px;object-fit:cover;border-radius:6px;border:1px solid ${bc}"></a>`).join('')}</div>` : ''}
                    ${e.qc_remarks ? `<div style="font-size:0.82rem;color:#334155;margin-top:5px;padding-top:5px;border-top:1px dashed ${bc}"><b>QC remarks:</b> ${e.qc_remarks}</div>` : ''}
                    ${(e.qc_verify_id && window.canDeleteQcEntry && window.canDeleteQcEntry()) ? `<div style="text-align:right;margin-top:8px"><button type="button" onclick="deleteQcEntry('verify', ${Number(e.qc_verify_id)}, 'verification', () => { const m = document.getElementById('modal-details'); if (m) m.style.display = 'none'; })" style="border:1px solid #fca5a5;background:#fef2f2;color:#b91c1c;border-radius:8px;padding:4px 10px;font-size:0.8rem;font-weight:700;cursor:pointer"><i class="bi bi-trash"></i> Delete QC verification</button></div>` : ''}
                </div>`;
            }

            // Rejection Reasons
            const rejMap = typeof e.reject_breakup === 'object' ? e.reject_breakup : {};
            if (Object.keys(rejMap).length > 0) {
                html += `<h6 style="font-weight:700; border-bottom:2px solid #fecaca; padding-bottom:5px; margin-top:20px; color:#991b1b">Rejection Reasons</h6>
                 <table style="width:100%; font-size:0.9rem; margin-top:10px">`;
                Object.entries(rejMap).forEach(([k, v]) => {
                    const name = REJECTION_CODES[k] || k;
                    if (v > 0) html += `<tr><td style="padding:4px; color:#475569"><span style="font-weight:600; color:#ef4444; margin-right:6px"></span>${name}</td><td style="padding:4px; text-align:right; font-weight:700; color:#ef4444">${v}</td></tr>`;
                });
                html += `</table>`;
            } else if (e.reject_qty > 0) {
                html += `<div style="padding:10px; background:#fff1f2; color:#be123c; border-radius:6px; margin-top:10px; font-size:0.9rem">Rejections recorded but no reasons specified.</div>`;
            }

            // Downtime Reasons
            const dtMap = typeof e.downtime_breakup === 'object' ? e.downtime_breakup : {};
            if (Object.keys(dtMap).length > 0) {
                html += `<h6 style="font-weight:700; border-bottom:2px solid #fbcfe8; padding-bottom:5px; margin-top:20px; color:#831843">Downtime Reasons</h6>
                 <table style="width:100%; font-size:0.9rem; margin-top:10px">`;
                Object.entries(dtMap).forEach(([k, v]) => {
                    const name = DOWNTIME_CODES[k] || k;
                    if (v > 0) html += `<tr><td style="padding:4px; color:#475569"><span style="font-weight:600; color:#db2777; margin-right:6px"></span>${name}</td><td style="padding:4px; text-align:right; font-weight:700; color:#db2777">${v}m</td></tr>`;
                });
                html += `</table>`;
            } else if (e.downtime_min > 0) {
                html += `<div style="padding:10px; background:#fdf2f8; color:#be185d; border-radius:6px; margin-top:10px; font-size:0.9rem">Downtime recorded but no reasons specified.</div>`;
            }

            content.innerHTML = html;
            document.getElementById('modal-details').style.display = 'flex';
        };

        window.showSummaryDetails = (machine, shift, line, totalGood, totalRej, totalDt, totalAutoDt, stdPcs, aggRejReasons, aggDtReasons) => {
            // Decode if strings
            const rReasons = typeof aggRejReasons === 'string' ? JSON.parse(decodeURIComponent(aggRejReasons)) : aggRejReasons;
            const dReasons = typeof aggDtReasons === 'string' ? JSON.parse(decodeURIComponent(aggDtReasons)) : aggDtReasons;

            const content = document.getElementById('modal-details-content');
            let html = `
                <div style="margin-bottom:20px; text-align:center">
                    <div style="font-size:0.9rem; color:#64748b; font-weight:600">${line} - ${stripMachPfx(machine)} (${shift})</div>
                    <div style="font-size:1.4rem; margin-top:5px; font-weight:800; color:#0f172a">Summary Breakdown</div>
                    
                    <div style="display:flex; justify-content:center; gap:20px; margin-top:15px; flex-wrap:wrap">
                        <div style="text-align:center">
                            <div style="font-size:0.75rem; color:#64748b; text-transform:uppercase">Production</div>
                            <div style="font-size:1.2rem; font-weight:700; color:#16a34a">${totalGood}</div>
                            <div style="font-size:0.75rem; color:#64748b">STD: <b>${stdPcs}</b></div>
                        </div>
                        <div style="text-align:center">
                            <div style="font-size:0.75rem; color:#64748b; text-transform:uppercase">Rejection</div>
                            <div style="font-size:1.2rem; font-weight:700; color:#ef4444">${totalRej}</div>
                        </div>
                        <div style="text-align:center">
                            <div style="font-size:0.75rem; color:#64748b; text-transform:uppercase">Downtime</div>
                            <div style="font-size:1.2rem; font-weight:700; color:#db2777">${(totalDt / 60).toFixed(1)} Hrs</div>
                        </div>
                         <div style="text-align:center">
                            <div style="font-size:0.75rem; color:#be185d; text-transform:uppercase">Auto DT</div>
                            <div style="font-size:1.2rem; font-weight:700; color:#be185d">${Math.round(totalAutoDt)}m</div>
                        </div>
                    </div>
                </div>
             `;

            // Aggregated Rejections
            if (Object.keys(rReasons).length > 0) {
                // Sort
                const sorted = Object.entries(rReasons).sort((a, b) => b[1] - a[1]);
                html += `<h6 style="font-weight:700; border-bottom:2px solid #fecaca; padding-bottom:5px; margin-top:20px; color:#991b1b">Top Rejection Reasons</h6>
                 <table style="width:100%; font-size:0.9rem; margin-top:10px">`;
                sorted.forEach(([k, v]) => {
                    const name = REJECTION_CODES[k] || k;
                    html += `<tr><td style="padding:4px; color:#475569"><span style="font-weight:600; color:#ef4444; margin-right:6px"></span>${name}</td><td style="padding:4px; text-align:right; font-weight:700; color:#ef4444">${v}</td></tr>`;
                });
                html += `</table>`;
            }

            // Aggregated Downtime
            if (Object.keys(dReasons).length > 0) {
                const sorted = Object.entries(dReasons).sort((a, b) => b[1] - a[1]);
                html += `<h6 style="font-weight:700; border-bottom:2px solid #fbcfe8; padding-bottom:5px; margin-top:20px; color:#831843">Top Downtime Reasons</h6>
                 <table style="width:100%; font-size:0.9rem; margin-top:10px">`;
                sorted.forEach(([k, v]) => {
                    const name = DOWNTIME_CODES[k] || k;
                    html += `<tr><td style="padding:4px; color:#475569"><span style="font-weight:600; color:#db2777; margin-right:6px"></span>${name}</td><td style="padding:4px; text-align:right; font-weight:700; color:#db2777">${v}m</td></tr>`;
                });
                html += `</table>`;
            } else if (totalDt > 0) {
                html += `<div style="padding:10px; background:#fdf2f8; color:#be185d; border-radius:6px; margin-top:10px; font-size:0.9rem">Total downtime recorded but no reasons available.</div>`;
            }

            content.innerHTML = html;
            document.getElementById('modal-details').style.display = 'flex';
        };

        // [FIX] IST-safe "today" helper — toISOString() always returns UTC, which is one
        // calendar day BEHIND IST between midnight IST (18:30 UTC) and 05:30 IST (00:00 UTC).
        // Using local-time getters ensures the correct IST date even at night-shift hours.
        function localToday() {
            const d = new Date();
            return d.getFullYear() + '-'
                + String(d.getMonth() + 1).padStart(2, '0') + '-'
                + String(d.getDate()).padStart(2, '0');
        }

        document.addEventListener('DOMContentLoaded', () => {
            const J = window.JPSMS;
            if (J && J.auth) {
                try { J.auth.requireAuth(); } catch (e) { }
            }
            if (J && J.renderShell) {
                J.renderShell('dpr');
            }

            // Handle View Params
            const params = new URLSearchParams(window.location.search);
            const view = params.get('view') || 'summary';
            const card = document.querySelector('.card');
            const title = document.querySelector('.page-title');

            if (view === 'hourly') {
                title.textContent = 'DPR Hourly Report';

                // FILTER BAR — use local-time date (NOT toISOString which is UTC)
                const today = localToday();
                card.innerHTML = `
                  <div style="display:flex; flex-wrap:wrap; gap:10px; margin-bottom:15px; align-items:flex-end; padding:15px; background:#f8fafc; border-radius:8px; border:1px solid #e2e8f0">
                    <div>
                      <label style="display:block; font-size:0.75rem; font-weight:600; color:#64748b; margin-bottom:4px">Date</label>
                      <input type="date" id="f-date" class="form-control" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px" value="${today}">
                    </div>
                    <div>
                      <label style="display:block; font-size:0.75rem; font-weight:600; color:#64748b; margin-bottom:4px">Shift</label>
                      <select id="f-shift" class="form-control" style="padding:7px; border:1px solid #cbd5e1; border-radius:4px; min-width:100px">
                         <option value="">All</option>
                         <option value="Day">Day</option>
                         <option value="Night">Night</option>
                      </select>
                    </div>
                    <div>
                      <label style="display:block; font-size:0.75rem; font-weight:600; color:#64748b; margin-bottom:4px">Line</label>
                      <select id="f-line" class="form-control" style="padding:7px; border:1px solid #cbd5e1; border-radius:4px; min-width:120px">
                         <option value="">All Lines</option>
                         <option value="B -L1">B -L1</option>
                         <option value="B -L2">B -L2</option>
                         <option value="B -L3">B -L3</option>
                         <option value="B -L4">B -L4</option>
                         <option value="B -L5">B -L5</option>
                         <option value="B -L6">B -L6</option>
                      </select>
                    </div>
                    <div style="display:flex; gap:10px">
                      <button id="btn-apply" class="btn btn-primary" style="padding:7px 15px; background:#3b82f6; color:white; border:none; border-radius:4px; font-weight:600; cursor:pointer">Apply Filter</button>
                      <button id="btn-clear" class="btn btn-outline" style="padding:7px 15px; background:white; color:#64748b; border:1px solid #cbd5e1; border-radius:4px; font-weight:600; cursor:pointer">Clear</button>
                      <button id="btn-clear-all" class="btn" style="padding:7px 15px; background:#ef4444; color:white; border:none; border-radius:4px; font-weight:600; cursor:pointer">Clear All Data (Admin)</button>
                    </div>
                  </div>
                  <div id="hourly-table-container">
                    <div style="padding:20px; text-align:center; color:#64748b"><i class="bi bi-arrow-repeat spin"></i> Loading hourly report...</div>
                  </div>
                `;

                const loadHourly = () => {
                    const date = document.getElementById('f-date').value;
                    const shift = document.getElementById('f-shift').value;
                    const line = document.getElementById('f-line').value;
                    const container = document.getElementById('hourly-table-container');

                    container.innerHTML = `<div style="padding:20px; text-align:center; color:#64748b"><i class="bi bi-arrow-repeat spin"></i> Loading data...</div>`;

                    let q = '/dpr/hourly?';
                    if (date) q += `date=${encodeURIComponent(date)}&`;
                    if (shift) q += `shift=${encodeURIComponent(shift)}&`;
                    if (line) q += `line=${encodeURIComponent(line)}&`;

                    J.api.get(q).then(res => {
                        if (!res.ok || !res.data) throw new Error(res.error || 'No data');
                        const list = res.data;

                        // define columns header
                        const headers = [
                            'Date', 'Shift', 'Line', 'Machine',
                            'Product Name', 'Mould Name', 'MouldNo', 'Colour',
                            'HourSlot', 'JobCardNo', 'OrderNo', 'ItemCode', 'PlanID', 'Name',
                            'ActWeight', 'ActualCavity', 'Shots', 'GoodQty', 'RejectQty', 'DowntimeMin', 'Entry Person', 'Remarks', 'EntryType', 'CreatedAt', 'EnteredAt',
                            // DT
                            'DT 1 - Manpower', 'DT 2 - Mould Change', 'DT 3 - Accessories', 'DT 4 - Material', 'DT 5 - M/C Maint',
                            'DT 6 - Nozzle', 'DT 7 - Mould Prob', 'DT 8 - Power/Heat', 'DT 9 - Color Change', 'DT 10 - Process', 'DT 11 - Trial', 'DT 12 - Crane',
                            'DowntimeBreakup',
                            // REJ
                            'REJ A - Short', 'REJ B - Shrinkage', 'REJ C - Silver/Color', 'REJ D - Flow/Weld', 'REJ E - Fitment', 'REJ F - Dent/Air', 'REJ G - Warpage',
                            'REJ H - Black/Water', 'REJ I - Startup', 'REJ J - Bottom', 'REJ K - Scratch', 'REJ L - Over Lap', 'REJ M - Punching',
                            'RejectBreakup'
                        ];

                        const isAdmin = (J.auth.isAdminLike ? J.auth.isAdminLike(J.auth.getUser()) : J.auth.getUser().role_code === 'admin');
                        if (isAdmin) headers.unshift('Action');

                        let html = `
                        <div style="margin-bottom:12px; font-weight:700; color:#475569; font-size:0.88rem; display:flex; align-items:center; gap:8px">
                            <span style="background:#e0f2fe; color:#0369a1; padding:4px 10px; border-radius:99px; font-size:0.75rem; font-weight:800">${list.length}</span>
                            <span>Total Hourly Entries Found</span>
                        </div>
                        <div style="overflow-x:auto; max-height:80vh">
                        <table class="table" style="width:100%; border-collapse:collapse; font-size:0.75rem; white-space:nowrap">
                        <thead style="background:#f1f5f9; text-transform:uppercase; color:#64748b; font-weight:700; position:sticky; top:0; z-index:10">
                            <tr>
                            ${headers.map((h, i) => `<th style="padding:8px; border-bottom:2px solid #e2e8f0; border-right:1px solid #e2e8f0; background:#f1f5f9">${h} <span style="font-size:0.65rem; opacity:0.5">${i + 1}</span></th>`).join('')}
                            </tr>
                        </thead>
                        <tbody>`;

                        const parseMap = (val) => {
                            const map = {};
                            if (!val) return map;

                            // 1. Handle Object (JSONB from DB)
                            if (typeof val === 'object') {
                                Object.keys(val).forEach(k => {
                                    map[k] = val[k];
                                });
                                return map;
                            }

                            // 2. Handle String (Legacy "Code:Qty|...")
                            String(val).split('|').forEach(p => {
                                const [k, v] = p.split(':');
                                if (k && v) map[k.trim()] = v;
                            });
                            return map;
                        };

                        if (!list.length) {
                            html += `<tr><td colspan="${headers.length}" style="padding:20px; text-align:center">No records found for selected filters.</td></tr>`;
                        } else {
                            list.forEach(r => {
                                const dtMap = parseMap(r.downtime_breakup);
                                const rejMap = parseMap(r.reject_breakup);

                                // Helper to show raw breakup text
                                const fmtBreakup = (b) => {
                                    if (!b) return '';
                                    if (typeof b === 'object') return JSON.stringify(b);
                                    return b;
                                };

                                html += `
                                <tr style="border-bottom:1px solid #e2e8f0; hover:background:#f8fafc">
                                ${isAdmin ? `<td style="padding:6px; border-right:1px solid #f1f5f9; text-align:center"><button class="btn btn-sm btn-outline" onclick='openDprEdit(${JSON.stringify(r)})' title="Edit (Admin)"><i class="bi bi-pencil"></i></button></td>` : ''}
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.dpr_date || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.shift || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.line || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; font-weight:600">${r.machine || '-'}</td>
                                
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.product_name || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.mould_name || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.mould_no || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.colour || '-'}</td>
                                
                                <td style="padding:6px; border-right:1px solid #f1f5f9; font-weight:600">${r.hour_slot || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.job_card_no || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; font-family:monospace">${r.order_no || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.item_code || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; color:#94a3b8">${r.plan_id || '-'}</td>
                                
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.user_name || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${r.act_weight || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${r.actual_cavity || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${r.shots || 0}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right; font-weight:600; color:#10b981">${r.good_qty || 0}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right; color:#ef4444">${r.reject_qty || 0}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right; color:#f59e0b">${r.downtime_min || 0}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.supervisor || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; max-width:150px; overflow:hidden; text-overflow:ellipsis" title="${r.remarks || ''}">${r.remarks || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9">${r.entry_type || '-'}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; color:#94a3b8">${new Date(r.created_at).toLocaleString()}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; color:#94a3b8">${r.entered_at ? new Date(r.entered_at).toLocaleString() : '-'}</td>

                                <!-- DT 1-12 -->
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['1'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['2'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['3'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['4'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['5'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['6'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['7'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['8'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['9'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['10'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['11'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${dtMap['12'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; font-size:0.7rem; color:#94a3b8">${fmtBreakup(r.downtime_breakup)}</td>
                                
                                <!-- REJ A-M -->
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['A'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['B'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['C'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['D'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['E'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['F'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['G'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['H'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['I'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['J'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['K'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['L'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; text-align:right">${rejMap['M'] || ''}</td>
                                <td style="padding:6px; border-right:1px solid #f1f5f9; font-size:0.7rem; color:#94a3b8">${fmtBreakup(r.reject_breakup)}</td>
                                </tr>`;
                            });
                        }

                        html += `</tbody></table></div>`;
                        container.innerHTML = html;
                    }).catch(err => {
                        container.innerHTML = `<div style="padding:20px; text-align:center; color:#ef4444">Error loading data: ${escHtml(err.message)}</div>`;
                    });
                };

                // Bind Events
                document.getElementById('btn-apply').onclick = loadHourly;
                document.getElementById('btn-clear').onclick = () => {
                    document.getElementById('f-date').value = '';
                    document.getElementById('f-shift').value = '';
                    document.getElementById('f-line').value = '';
                    loadHourly();
                };

                document.getElementById('btn-clear-all').onclick = () => {
                    if (!confirm('DANGER: This will delete ALL HOURLY entries permanently.\nAre you sure you want to proceed?')) return;
                    if (!confirm('Double Check: Are you absolutely sure? This cannot be undone.')) return;

                    J.api.post('/dpr/hourly/clear', { session: J.auth.session }).then(res => {
                        if (res.ok) { alert('All data cleared.'); loadHourly(); }
                        else { alert('Error: ' + (res.error || 'Failed')); }
                    });
                };

                // Initial Load (active by default)
                // Security: Hide Clear All if not admin
                const u = J.auth.getUser();
                if (!(J.auth.isAdminLike ? J.auth.isAdminLike(u) : u.role_code === 'admin')) {
                    const btn = document.getElementById('btn-clear-all');
                    if (btn) btn.style.display = 'none';
                }

                loadHourly();
            } else if (view === 'summary') {
                title.textContent = 'DPR Compliance Summary';

                // Reuse Filter UI — use local-time date (NOT toISOString which is UTC)
                const today = localToday();
                const nowMins = new Date().getHours() * 60 + new Date().getMinutes(); // browser local time (IST on factory devices)
                // Auto-detect shift: factory handover at 08:10 AM / 08:10 PM
                const defaultShift = (nowMins >= 1210 || nowMins < 490) ? 'Night' : 'Day';
                const DPR_PROCESS_OPTIONS = ['Moulding', 'Printing', 'Tuffting', 'Labour Job', 'QC', 'Shifting'];
                let dprProcess = localStorage.getItem('jpsms_dpr_process') || 'Moulding';

                card.innerHTML = `
                  <div class="dpr-v2-head">
                    <div class="dpr-v2-sub" id="dpr-v2-sub"><span class="dpr-chip">Loading…</span></div>
                  </div>
                  <div id="sticky-dpr-filter" class="dpr-v2-filter" style="position:relative; z-index:60; margin-bottom:15px; padding:12px 14px; background:#f8fafc; border-radius:8px; border:1px solid #e2e8f0; box-shadow:0 1px 3px rgba(0,0,0,0.1)">
                    <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:flex-end">
                      <div>
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">Search</label>
                        <div style="position:relative; display:inline-flex; align-items:center">
                          <i class="bi bi-search" style="position:absolute; left:9px; color:#94a3b8; font-size:0.8rem; pointer-events:none"></i>
                          <input id="s-search" type="text" placeholder="Machine, OR, client…" style="padding:6px 8px 6px 26px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.8rem; outline:none; width:170px">
                          <span id="s-search-count" style="position:absolute; right:8px; font-size:0.66rem; color:#94a3b8; white-space:nowrap; pointer-events:none"></span>
                        </div>
                      </div>
                      <div>
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">Quick date</label>
                        <span class="dpr-seg dpr-quick" role="group" aria-label="Quick date"><button type="button" data-dpr-day="0">Today</button><button type="button" data-dpr-day="-1">Yesterday</button></span>
                      </div>
                      <div>
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">From</label>
                        <input type="date" id="s-date" class="form-control" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.8rem" value="${today}">
                      </div>
                      <div class="dpr-more">
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">To</label>
                        <input type="date" id="s-date-to" class="form-control" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.8rem" value="${today}">
                      </div>
                      <div class="dpr-more">
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">Process</label>
                        <select id="s-process-sel" class="form-control" style="padding:6px 7px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.8rem; min-width:110px">
                          ${DPR_PROCESS_OPTIONS.map(o => `<option value="${o}" ${o === dprProcess ? 'selected' : ''}>${o}</option>`).join('')}
                        </select>
                      </div>
                      <div>
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">Shift</label>
                        <select id="s-shift" class="form-control" style="padding:6px 7px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.8rem; min-width:90px">
                           <option value="Day">Day</option>
                           <option value="Night">Night</option>
                           <option value="Both">Both (24h)</option>
                        </select>
                      </div>
                      <div class="dpr-more">
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">Factory</label>
                        <select id="s-factory" class="form-control" style="padding:6px 7px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.8rem; min-width:95px; max-width:130px">
                          <option value="">All</option>
                        </select>
                      </div>
                      <div style="position:relative">
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">Line</label>
                        <button type="button" id="s-line-btn" class="form-control" style="padding:6px 9px; border:1px solid #cbd5e1; border-radius:4px; min-width:120px; text-align:left; background:#fff; cursor:pointer; font-size:0.8rem; display:flex; justify-content:space-between; align-items:center; gap:6px">
                          <span id="s-line-label">All Lines</span><span style="color:#94a3b8">▾</span>
                        </button>
                        <div id="s-line-menu" style="display:none; position:absolute; z-index:1000; top:100%; left:0; margin-top:4px; background:#fff; border:1px solid #cbd5e1; border-radius:6px; box-shadow:0 6px 18px rgba(0,0,0,0.15); max-height:280px; overflow:auto; min-width:200px; padding:6px 4px"></div>
                      </div>
                      <div>
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px">View</label>
                        <select id="s-eff-filter" class="form-control" style="padding:6px 7px; border:1px solid #cbd5e1; border-radius:4px; font-size:0.8rem; min-width:130px">
                          <option value="">All</option>
                          <option value="ShowAll">Show All (by EFF)</option>
                          <option value="AbovePlan">🔴 Above Plan Qty</option>
                          <option value="Pending">⚠️ Pending Entries</option>
                          <option value="LowEff">Low EFF</option>
                          <option value="LowOee">Low OEE</option>
                          <option value="MouldChange">Mould Change</option>
                          <option value="PlanChangeOver">Plan Change Over (≤20% left)</option>
                          <option value="ManPowerShortage">🚷 MP Shortage</option>
                          <option value="MouldMaintenance">🔧 Mould Maintenance</option>
                          <option value="PowerCut">⚡ Power Cut</option>
                          <option value="NoPlan">📅 No Plan</option>
                          <option value="MachineMaintenance">🛠️ Machine Maintenance</option>
                          <option value="MouldTrial">🧪 Mould Trial</option>
                          <option value="Stopped">⛔ Machine Stopped</option>
                        </select>
                      </div>
                      <div id="s-stop-hrs-wrap" class="dpr-more-keep" style="display:none">
                        <label style="display:block; font-size:0.7rem; font-weight:600; color:#64748b; margin-bottom:3px" title="No production (0 pcs) for at least this long, for any reason except Power Cut">Stopped for</label>
                        <select id="s-stop-hrs" class="form-control" style="padding:6px 7px; border:1px solid #fca5a5; border-radius:4px; font-size:0.8rem; min-width:90px; color:#b91c1c; font-weight:700">
                          <option value="2">2 hours +</option>
                          <option value="3" selected>3 hours +</option>
                          <option value="4">4 hours +</option>
                          <option value="5">5 hours +</option>
                        </select>
                      </div>
                      <div style="display:flex; gap:8px; align-items:center">
                        <button id="btn-s-apply" class="btn btn-primary" style="padding:7px 15px; background:#3b82f6; color:white; border:none; border-radius:4px; font-weight:600; cursor:pointer; font-size:0.82rem">Apply</button>
                        <span id="dpr-machine-count" style="font-size:0.75rem; font-weight:700; color:#0369a1; background:#e0f2fe; border:1px solid #bae6fd; padding:4px 10px; border-radius:99px; white-space:nowrap"></span>
                      </div>
                      <div style="margin-left:auto; text-align:right; font-size:0.72rem; color:#64748b; align-self:center; display:flex; gap:9px; flex-wrap:wrap; justify-content:flex-end">
                          <span><span style="display:inline-block; width:11px; height:11px; background:#22c55e; margin-right:3px; vertical-align:middle; border-radius:3px"></span>Filled</span>
                          <span><span style="display:inline-block; width:11px; height:11px; background:#facc15; margin-right:3px; vertical-align:middle; border-radius:3px"></span>Late</span>
                          <span><span style="display:inline-block; width:11px; height:11px; background:#ef4444; margin-right:3px; vertical-align:middle; border-radius:3px"></span>Missing</span>
                          <span><span style="display:inline-block; width:11px; height:11px; background:#e2e8f0; margin-right:3px; vertical-align:middle; border-radius:3px"></span>Future</span>
                      </div>
                    </div>
                  </div>
                  <div id="summary-container" data-no-motion>
                    <div style="padding:20px; text-align:center; color:#64748b"><i class="bi bi-arrow-repeat spin"></i> Loading summary map...</div>
                  </div>
                `;

                // Set default shift
                document.getElementById('s-shift').value = defaultShift;

                // ---- Multi-select Line Filter (checkbox dropdown) ----
                // selLines = [] means "All Lines"; otherwise the list of chosen line keys.
                let selLines = [];
                const dprLineBtn = document.getElementById('s-line-btn');
                const dprLineMenu = document.getElementById('s-line-menu');
                const dprLineLabel = document.getElementById('s-line-label');
                const updateLineLabel = () => {
                    if (!dprLineLabel) return;
                    dprLineLabel.textContent = !selLines.length
                        ? 'All Lines'
                        : (selLines.length === 1 ? selLines[0] : `${selLines.length} lines`);
                };
                // Rebuild the checkbox list from the current set of line keys. Called by
                // loadSummary once the machine list (and thus the real lines) is known.
                const renderLineMenu = (lineKeys) => {
                    if (!dprLineMenu) return;
                    // Drop any previously-selected lines that no longer exist.
                    selLines = selLines.filter(l => lineKeys.includes(l));
                    const allChecked = selLines.length === 0;
                    const rows = lineKeys.map(lk => {
                        const checked = selLines.includes(lk) ? 'checked' : '';
                        return `<label style="display:flex; align-items:center; gap:8px; padding:5px 8px; font-size:0.82rem; cursor:pointer; border-radius:4px" onmouseover="this.style.background='#f1f5f9'" onmouseout="this.style.background='transparent'">
                                  <input type="checkbox" class="s-line-cb" value="${String(lk).replace(/"/g,'&quot;')}" ${checked} style="cursor:pointer"> ${lk}
                                </label>`;
                    }).join('');
                    dprLineMenu.innerHTML = `
                        <label style="display:flex; align-items:center; gap:8px; padding:5px 8px; font-size:0.82rem; font-weight:700; cursor:pointer; border-bottom:1px solid #e2e8f0; margin-bottom:2px">
                          <input type="checkbox" id="s-line-all" ${allChecked ? 'checked' : ''} style="cursor:pointer"> All Lines
                        </label>
                        ${rows}`;
                    const allCb = dprLineMenu.querySelector('#s-line-all');
                    const itemCbs = Array.from(dprLineMenu.querySelectorAll('.s-line-cb'));
                    // Tick lines, then press Apply — selection is NOT applied live.
                    const syncFromItems = () => {
                        selLines = itemCbs.filter(cb => cb.checked).map(cb => cb.value);
                        if (allCb) allCb.checked = selLines.length === 0;
                        updateLineLabel();
                    };
                    if (allCb) allCb.onchange = () => {
                        if (allCb.checked) { itemCbs.forEach(cb => cb.checked = false); selLines = []; }
                        else { allCb.checked = true; } // can't uncheck "All" directly; pick a line to narrow
                        updateLineLabel();
                    };
                    itemCbs.forEach(cb => cb.onchange = syncFromItems);
                    updateLineLabel();
                };
                if (dprLineBtn) dprLineBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (dprLineMenu) dprLineMenu.style.display = dprLineMenu.style.display === 'none' ? 'block' : 'none';
                };
                // Close the menu on outside click (filtering already applied on each toggle).
                document.addEventListener('click', (e) => {
                    if (!dprLineMenu || dprLineMenu.style.display === 'none') return;
                    if (dprLineMenu.contains(e.target) || (dprLineBtn && dprLineBtn.contains(e.target))) return;
                    dprLineMenu.style.display = 'none';
                });

                // Process is a compact dropdown; loadSummary reads it when Apply is clicked.
                const dprProcessSel = document.getElementById('s-process-sel');
                if (dprProcessSel) dprProcessSel.value = dprProcess;

                // ---- Labour DPR Summary ----
                let _labourDprPartyId = '';
                const loadLabourDprSummary = async (container, fromDate, toDate, shiftMode) => {
                    const esc = dprEscHtml;
                    container.innerHTML = `<div style="padding:40px;text-align:center;color:#64748b"><i class="bi bi-arrow-repeat spin" style="font-size:2rem;display:block;margin-bottom:10px"></i> Loading Labour DPR...</div>`;

                    // Load parties first if dropdown not ready
                    let parties = [];
                    try {
                        const pr = await J.api.get('/labour-parties');
                        parties = (pr.data || []).filter(p => p.is_active);
                    } catch(e) { /* ignore */ }

                    // Build static shell (no dynamic data in innerHTML to avoid XSS flagging)
                    container.innerHTML = `
                      <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:16px;margin-bottom:16px;display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap">
                        <div>
                          <label style="font-size:0.75rem;font-weight:700;color:#92400e;display:block;margin-bottom:4px">Labour Party</label>
                          <select id="lj-dpr-party" style="padding:7px 10px;border:1px solid #fde68a;border-radius:6px;min-width:180px;background:#fff;font-weight:700">
                            <option value="">— Select Party —</option>
                          </select>
                        </div>
                        <button id="lj-dpr-load" style="padding:8px 18px;background:#b45309;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:700">
                          <i class="bi bi-search"></i> Load
                        </button>
                        <button id="lj-dpr-add" style="padding:8px 18px;background:#0284c7;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:700">
                          <i class="bi bi-plus-lg"></i> Add Entry
                        </button>
                      </div>
                      <div id="lj-dpr-grid" style="overflow-x:auto"></div>
                      <!-- Labour DPR Entry Modal -->
                      <div id="ljDprModal" style="display:none;position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.5);z-index:9000;align-items:center;justify-content:center">
                        <div style="background:#fff;padding:24px;border-radius:12px;width:460px;max-width:92%;border-top:4px solid #b45309;max-height:90vh;overflow-y:auto">
                          <div style="font-weight:800;color:#92400e;margin-bottom:16px"><i class="bi bi-people-fill"></i> Labour Job DPR Entry</div>
                          <input type="hidden" id="lj-entry-id">
                          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px">
                            <div>
                              <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Date</label>
                              <input type="date" id="lj-e-date" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box" value="${esc(fromDate)}">
                            </div>
                            <div>
                              <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Shift</label>
                              <select id="lj-e-shift" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box">
                                <option value="Day">Day</option>
                                <option value="Night">Night</option>
                              </select>
                            </div>
                          </div>
                          <div style="margin-bottom:12px">
                            <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Machine</label>
                            <select id="lj-e-machine" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box">
                              <option value="">— Select Machine —</option>
                            </select>
                          </div>
                          <div style="margin-bottom:12px">
                            <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Colour</label>
                            <select id="lj-e-colour" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box">
                              <option value="">— Select Machine First —</option>
                            </select>
                          </div>
                          <div id="lj-colour-info" style="display:none;background:#fef3c7;border:1px solid #fde68a;border-radius:8px;padding:10px 14px;margin-bottom:12px">
                            <div style="display:flex;gap:24px">
                              <div>
                                <div style="font-size:0.7rem;font-weight:700;color:#92400e;margin-bottom:2px">PLAN QTY</div>
                                <div id="lj-plan-qty-disp" style="font-size:1.25rem;font-weight:800;color:#92400e">0</div>
                              </div>
                              <div>
                                <div style="font-size:0.7rem;font-weight:700;color:#0369a1;margin-bottom:2px">BAL QTY</div>
                                <div id="lj-bal-qty-disp" style="font-size:1.25rem;font-weight:800;color:#0369a1">0</div>
                              </div>
                            </div>
                          </div>
                          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px">
                            <div>
                              <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Produced Qty</label>
                              <input type="number" id="lj-e-good" min="0" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box" value="0">
                            </div>
                            <div>
                              <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Reject Qty</label>
                              <input type="number" id="lj-e-reject" min="0" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box" value="0">
                            </div>
                          </div>
                          <div style="margin-bottom:12px">
                            <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Reject Reason</label>
                            <input type="text" id="lj-e-reason" placeholder="Reason (optional)" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box">
                          </div>
                          <div style="margin-bottom:16px">
                            <label style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px">Remarks</label>
                            <input type="text" id="lj-e-remarks" placeholder="Remarks (optional)" style="width:100%;padding:7px;border:1px solid #e2e8f0;border-radius:6px;box-sizing:border-box">
                          </div>
                          <div style="display:flex;gap:10px;justify-content:flex-end">
                            <button id="lj-e-cancel" style="padding:7px 14px;border:1px solid #e2e8f0;background:#fff;border-radius:6px;cursor:pointer">Cancel</button>
                            <button id="lj-e-save" style="padding:7px 18px;background:#b45309;color:#fff;border:none;border-radius:6px;font-weight:700;cursor:pointer">Save</button>
                          </div>
                        </div>
                      </div>
                    `;

                    const partySelect = document.getElementById('lj-dpr-party');
                    // Populate party options via DOM (avoids XSS-through-dom CodeQL flag)
                    parties.forEach(p => {
                        const opt = document.createElement('option');
                        opt.value = String(p.id);
                        opt.textContent = p.party_name;
                        if (String(p.id) === String(_labourDprPartyId)) opt.selected = true;
                        partySelect.appendChild(opt);
                    });
                    const gridEl = document.getElementById('lj-dpr-grid');
                    const modal = document.getElementById('ljDprModal');

                    // Per-colour plan data fetched when machine is chosen
                    let _colourPlanData = [];

                    const _updateBalDisplay = () => {
                        const colourSel = document.getElementById('lj-e-colour');
                        const infoEl = document.getElementById('lj-colour-info');
                        const planDisp = document.getElementById('lj-plan-qty-disp');
                        const balDisp = document.getElementById('lj-bal-qty-disp');
                        if (!colourSel || !infoEl) return;
                        const chosen = _colourPlanData.find(c => c.colour === colourSel.value);
                        if (chosen) {
                            const entered = parseFloat(document.getElementById('lj-e-good')?.value || 0) || 0;
                            const newBal = Math.max(0, chosen.bal_qty - entered);
                            if (planDisp) planDisp.textContent = String(chosen.plan_qty);
                            if (balDisp) balDisp.textContent = String(newBal);
                            infoEl.style.display = 'block';
                        } else {
                            infoEl.style.display = 'none';
                        }
                    };

                    const loadGrid = async () => {
                        const pId = partySelect?.value || '';
                        _labourDprPartyId = pId;
                        if (!pId) { gridEl.innerHTML = '<div style="color:#94a3b8;padding:20px">Select a party to view DPR entries.</div>'; return; }
                        gridEl.innerHTML = '<div style="padding:20px;color:#64748b">Loading...</div>';
                        try {
                            const params = new URLSearchParams({ from: fromDate, to: toDate, party_id: pId });
                            if (shiftMode !== 'Both') params.set('shift', shiftMode);
                            const res = await J.api.get(`/dpr/labour?${params}`);
                            const entries = res.data || [];
                            if (!entries.length) { gridEl.innerHTML = '<div style="padding:20px;color:#94a3b8">No entries found for selected dates/party.</div>'; return; }
                            const tbody = document.createElement('tbody');
                            entries.forEach(e => {
                                const tr = document.createElement('tr');
                                tr.style.cssText = 'border-bottom:1px solid #fef3c7';
                                const shiftBg = e.shift === 'Night' ? '#1e293b' : '#fef9c3';
                                const shiftColor = e.shift === 'Night' ? '#fff' : '#92400e';
                                const rejectColor = Number(e.reject_qty) > 0 ? '#dc2626' : '#94a3b8';
                                const cellDefs = [
                                    { text: e.dpr_date ? new Date(e.dpr_date).toLocaleDateString('en-GB') : '-', style: 'padding:7px 8px' },
                                    { html: `<span style="background:${shiftBg};color:${shiftColor};padding:2px 8px;border-radius:12px;font-size:0.7rem;font-weight:700">${esc(e.shift||'-')}</span>`, style: 'padding:7px 8px' },
                                    { text: e.machine || '-', style: 'padding:7px 8px;font-weight:700' },
                                    { text: e.colour || '-', style: 'padding:7px 8px' },
                                    { text: String(e.good_qty || 0), style: 'padding:7px 8px;text-align:right;font-weight:800;color:#15803d' },
                                    { text: String(e.reject_qty || 0), style: `padding:7px 8px;text-align:right;font-weight:800;color:${rejectColor}` },
                                    { text: e.reject_reason || '', style: 'padding:7px 8px;color:#64748b;font-size:0.76rem' },
                                    { text: e.remarks || '', style: 'padding:7px 8px;color:#64748b;font-size:0.76rem' }
                                ];
                                cellDefs.forEach(c => {
                                    const td = document.createElement('td');
                                    td.style.cssText = c.style || '';
                                    if (c.html) td.innerHTML = c.html; else td.textContent = c.text;
                                    tr.appendChild(td);
                                });
                                const delTd = document.createElement('td');
                                delTd.style.cssText = 'padding:7px 8px';
                                const delBtn = document.createElement('button');
                                delBtn.dataset.entryId = String(e.id);
                                delBtn.className = 'lj-dpr-del-btn';
                                delBtn.style.cssText = 'background:#fee2e2;color:#dc2626;border:none;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:0.72rem';
                                delBtn.innerHTML = '<i class="bi bi-trash"></i>';
                                delTd.appendChild(delBtn);
                                tr.appendChild(delTd);
                                tbody.appendChild(tr);
                            });
                            const table = document.createElement('table');
                            table.style.cssText = 'width:100%;border-collapse:collapse;font-size:0.82rem';
                            table.innerHTML = `<thead style="background:#fef3c7"><tr>
                                <th style="padding:8px;text-align:left;border-bottom:2px solid #fde68a">Date</th>
                                <th style="padding:8px;text-align:left;border-bottom:2px solid #fde68a">Shift</th>
                                <th style="padding:8px;text-align:left;border-bottom:2px solid #fde68a">Machine</th>
                                <th style="padding:8px;text-align:left;border-bottom:2px solid #fde68a">Colour</th>
                                <th style="padding:8px;text-align:right;border-bottom:2px solid #fde68a">Produced</th>
                                <th style="padding:8px;text-align:right;border-bottom:2px solid #fde68a">Reject</th>
                                <th style="padding:8px;text-align:left;border-bottom:2px solid #fde68a">Reason</th>
                                <th style="padding:8px;text-align:left;border-bottom:2px solid #fde68a">Remarks</th>
                                <th style="padding:8px;border-bottom:2px solid #fde68a"></th>
                              </tr></thead>`;
                            table.appendChild(tbody);
                            gridEl.innerHTML = '';
                            gridEl.appendChild(table);
                        } catch(err) { gridEl.innerHTML = `<div style="color:#dc2626;padding:20px">Error: ${esc(err.message)}</div>`; }
                    };

                    // Delegated delete handler — avoids inline onclick with API data (CodeQL safe)
                    gridEl.addEventListener('click', (ev) => {
                        const btn = ev.target.closest('.lj-dpr-del-btn');
                        if (btn) window.ljDprDelete(Number(btn.dataset.entryId));
                    });

                    document.getElementById('lj-dpr-load')?.addEventListener('click', loadGrid);

                    const populateMachines = async (pId) => {
                        const machSel = document.getElementById('lj-e-machine');
                        if (!machSel || !pId) return;
                        machSel.innerHTML = '<option value="">— Loading... —</option>';
                        try {
                            const res = await J.api.get(`/labour-parties/${pId}/machines`);
                            machSel.innerHTML = '<option value="">— Select Machine —</option>';
                            (res.data || []).forEach(m => {
                                const opt = document.createElement('option');
                                opt.value = m.machine;
                                opt.textContent = m.machine;
                                machSel.appendChild(opt);
                            });
                        } catch(e) {
                            machSel.innerHTML = '<option value="">— Failed to load —</option>';
                        }
                        // Reset colour dropdown whenever machine list refreshes
                        const colourSel = document.getElementById('lj-e-colour');
                        if (colourSel) colourSel.innerHTML = '<option value="">— Select Machine First —</option>';
                        _colourPlanData = [];
                        _updateBalDisplay();
                    };

                    const populateColours = async (machine) => {
                        const colourSel = document.getElementById('lj-e-colour');
                        if (!colourSel) return;
                        _colourPlanData = [];
                        _updateBalDisplay();
                        if (!machine) {
                            colourSel.innerHTML = '<option value="">— Select Machine First —</option>';
                            return;
                        }
                        colourSel.innerHTML = '<option value="">— Loading colours... —</option>';
                        try {
                            const res = await J.api.get(`/dpr/labour/machine-plan?machine=${encodeURIComponent(machine)}`);
                            const data = res.data || [];
                            _colourPlanData = data;
                            colourSel.innerHTML = '<option value="">— Select Colour —</option>';
                            data.forEach(c => {
                                const opt = document.createElement('option');
                                opt.value = c.colour;
                                opt.textContent = `${c.colour}  (Plan: ${c.plan_qty}  |  Bal: ${c.bal_qty})`;
                                colourSel.appendChild(opt);
                            });
                            if (!data.length) colourSel.innerHTML = '<option value="">— No active plans for this machine —</option>';
                        } catch(e) {
                            colourSel.innerHTML = '<option value="">— Error loading plans —</option>';
                        }
                        _updateBalDisplay();
                    };

                    document.getElementById('lj-e-machine')?.addEventListener('change', (ev) => {
                        populateColours(ev.target.value);
                    });
                    document.getElementById('lj-e-colour')?.addEventListener('change', _updateBalDisplay);
                    document.getElementById('lj-e-good')?.addEventListener('input', _updateBalDisplay);

                    document.getElementById('lj-e-cancel')?.addEventListener('click', () => {
                        if (modal) modal.style.display = 'none';
                    });

                    document.getElementById('lj-dpr-add')?.addEventListener('click', async () => {
                        const pId = partySelect?.value || '';
                        document.getElementById('lj-entry-id').value = '';
                        document.getElementById('lj-e-date').value = fromDate;
                        document.getElementById('lj-e-shift').value = shiftMode !== 'Both' ? shiftMode : 'Day';
                        document.getElementById('lj-e-good').value = '0';
                        document.getElementById('lj-e-reject').value = '0';
                        document.getElementById('lj-e-reason').value = '';
                        document.getElementById('lj-e-remarks').value = '';
                        await populateMachines(pId);
                        if (modal) modal.style.display = 'flex';
                    });

                    document.getElementById('lj-e-save')?.addEventListener('click', async () => {
                        const pId = partySelect?.value || '';
                        if (!pId) { alert('Select a party first'); return; }
                        const machine = document.getElementById('lj-e-machine').value;
                        if (!machine) { alert('Select a machine'); return; }
                        const colour = document.getElementById('lj-e-colour').value;
                        const planEntry = _colourPlanData.find(c => c.colour === colour);
                        const body = {
                            dpr_date: document.getElementById('lj-e-date').value,
                            shift: document.getElementById('lj-e-shift').value,
                            machine,
                            party_id: parseInt(pId, 10),
                            colour: colour || null,
                            plan_id: planEntry ? planEntry.plan_id : null,
                            order_no: planEntry ? planEntry.order_no : null,
                            good_qty: parseFloat(document.getElementById('lj-e-good').value) || 0,
                            reject_qty: parseFloat(document.getElementById('lj-e-reject').value) || 0,
                            reject_reason: document.getElementById('lj-e-reason').value,
                            remarks: document.getElementById('lj-e-remarks').value
                        };
                        try {
                            const entryId = document.getElementById('lj-entry-id').value;
                            let res;
                            if (entryId) {
                                res = await J.api.request(`/dpr/labour/${entryId}`, { method: 'PUT', body: JSON.stringify(body) });
                            } else {
                                res = await J.api.post('/dpr/labour', body);
                            }
                            if (!res.ok) throw new Error(res.error || 'Failed to save');
                            if (modal) modal.style.display = 'none';
                            await loadGrid();
                        } catch(err) { alert('Error: ' + err.message); }
                    });

                    window.ljDprDelete = async (id) => {
                        if (!confirm('Delete this entry?')) return;
                        try {
                            const res = await J.api.request(`/dpr/labour/${id}`, { method: 'DELETE' });
                            if (!res.ok) throw new Error(res.error || 'Failed');
                            await loadGrid();
                        } catch(err) { alert('Error: ' + err.message); }
                    };

                    // Auto-load if party already selected
                    if (_labourDprPartyId) await loadGrid();
                };
                // ---- End Labour DPR Summary ----

                // ---- QC DPR Summary (Process = QC) ----
                // Same layout as the Moulding Compliance Summary (plant total bar, date banner,
                // sticky column header, one card per line with the shift team strip, one block
                // per machine) but filled from the QC app: six 2-hour checks per shift, the QC
                // One-time Setup, FPA, memos and holds, and the QC team saved per line.
                const loadQcDprSummary = async (container, fromDateIn, toDateIn, shiftModeIn) => {
                    const esc = dprEscHtml;
                    // Inputs come from the filter bar: keep only a fixed shift name and
                    // dates rebuilt from numbers, so nothing typed reaches the HTML.
                    const shiftMode = shiftModeIn === 'Both' ? 'Both' : shiftModeIn === 'Night' ? 'Night' : 'Day';
                    const isoDay = v => {
                        const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
                        return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) : localToday();
                    };
                    const fromDate = isoDay(fromDateIn);
                    const toDate = isoDay(toDateIn || fromDateIn);
                    const selectedFactory = document.getElementById('s-factory')?.value || '';
                    container.innerHTML = `<div style="padding:40px; text-align:center; color:#64748b"><i class="bi bi-arrow-repeat spin" style="font-size:2rem;display:block;margin-bottom:10px"></i> Loading QC Matrix...</div>`;
                    let res, memoRes;
                    try {
                        [res, memoRes] = await Promise.all([
                            J.api.get(`/qc/summary-matrix?fromDate=${fromDate}&toDate=${toDate}&shift=${encodeURIComponent(shiftMode)}&factory_id=${encodeURIComponent(selectedFactory || 'all')}`),
                            J.api.get('/qc/memos/active-by-machine').catch(() => ({ ok: false, data: [] }))
                        ]);
                    } catch (e) {
                        container.innerHTML = `<div style="padding:40px; text-align:center; color:#b91c1c">QC summary could not be loaded: ${esc(e.message || e)}</div>`;
                        return;
                    }
                    if (!res || !res.ok) {
                        container.innerHTML = `<div style="padding:40px; text-align:center; color:#b91c1c">${esc((res && res.error) || 'QC summary could not be loaded')}</div>`;
                        return;
                    }
                    const D = res.data || {};
                    const SL = D.slotLabels || ['08-10', '10-12', '12-02', '02-04', '04-06', '06-08'];
                    const shifts = shiftMode === 'Both' ? ['Day', 'Night'] : shiftMode === 'Night' ? ['Night'] : ['Day'];
                    const memoBy = {};
                    ((memoRes && memoRes.ok && memoRes.data) || []).forEach(mo => { if (mo && mo.machine) (memoBy[mo.machine] = memoBy[mo.machine] || []).push(mo); });

                    // Dates in range (oldest → newest, like Moulding).
                    const dates = [];
                    for (let d = new Date(fromDate + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= toDate; d.setUTCDate(d.getUTCDate() + 1)) dates.push(d.toISOString().slice(0, 10));

                    // Lines → machines, honouring the Line filter.
                    const allLines = [];
                    const lines = {};
                    (D.machines || []).forEach(m => {
                        if (!lines[m.line]) { lines[m.line] = []; allLines.push(m.line); }
                        lines[m.line].push(m.machine);
                    });
                    renderLineMenu(allLines);
                    const shownLines = selLines.length ? allLines.filter(l => selLines.includes(l)) : allLines;

                    const key = (...a) => a.join('|');
                    const slotsBy = {};
                    (D.slots || []).forEach(r => { (slotsBy[key(r.date, r.shift, r.machine, r.slot)] = slotsBy[key(r.date, r.shift, r.machine, r.slot)] || []).push(r); });
                    const setupsBy = {};
                    (D.setups || []).forEach(r => { (setupsBy[key(r.date, r.shift, r.machine)] = setupsBy[key(r.date, r.shift, r.machine)] || []).push(r); });
                    const fpaBy = {};
                    (D.fpa || []).forEach(r => { (fpaBy[key(r.date, r.shift, r.machine)] = fpaBy[key(r.date, r.shift, r.machine)] || []).push(r); });
                    const planBy = {};
                    // D.plans = running plans + plans of orders QC checked. planBy = the machine's running plan.
                    (D.plans || []).forEach(p => { if (p.machine && String(p.status || '').toUpperCase() === 'RUNNING' && !planBy[p.machine]) planBy[p.machine] = p; });
                    // Plan for a job row (plan qty / balance / client): same order, prefer same machine, then same job card.
                    const planFor = (orderNo, machine, jc) => {
                        const list = (D.plans || []).filter(p => orderNo && String(p.order_no || '').trim() === String(orderNo).trim());
                        return list.find(p => p.machine === machine && (!jc || !p.job_card_no || p.job_card_no === jc))
                            || list.find(p => p.machine === machine) || list.find(p => jc && p.job_card_no === jc) || list[0] || null;
                    };
                    const holdActive = {};
                    (D.holds || []).forEach(h => { if (h.status === 'ACTIVE' && !holdActive[h.machine]) holdActive[h.machine] = h; });
                    const normLine = s => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
                    const teamOf = (date, sh, line) => {
                        const t = (D.teams || []).find(x => x.date === date && x.shift === sh && normLine(x.line) === normLine(line));
                        if (t && (t.qc_supervisor || t.qc_incharge)) return { sup: t.qc_supervisor || '', inc: t.qc_incharge || '', by: t.saved_by || '' };
                        // Older per-machine names for this line's machines (latest wins).
                        const ms = new Set(lines[line] || []);
                        let sup = '', inc = '';
                        (D.machineTeams || []).forEach(x => {
                            if (x.date !== date || x.shift !== sh || !ms.has(x.machine) || !String(x.employee_name || '').trim()) return;
                            const role = String(x.role || '').toLowerCase();
                            if (role.includes('incharge')) inc = x.employee_name; else if (role.includes('supervisor')) sup = x.employee_name;
                        });
                        return (sup || inc) ? { sup, inc, by: '' } : null;
                    };

                    const isBad = v => /not\s*ok/i.test(String(v || ''));
                    const entryBad = e => isBad(e.visual_status) || isBad(e.colour_status) || isBad(e.ff_status);
                    const slotStart = (date, sh, i) => Date.parse(`${date}T${sh === 'Night' ? '20' : '08'}:00:00+05:30`) + i * 7200000;
                    const now = Date.now();
                    // Slot state for one job's checks in that slot (a machine can run two jobs in a shift).
                    const slotStateOf = (list, date, sh, i) => {
                        const start = slotStart(date, sh, i), end = start + 7200000;
                        if (list.length) {
                            const e = list[0];
                            const late = e.entered_at && (Date.parse(e.entered_at) - end) > 60 * 60000; // 60-min grace after the slot ends
                            return { kind: entryBad(e) ? 'bad' : 'ok', e, late };
                        }
                        if (now > end) return { kind: 'miss' };
                        if (now >= start) return { kind: 'due' };
                        return { kind: 'future' };
                    };
                    const dprRun = new Map((D.dprRunning || []).map(r => [key(r.date, r.shift, r.machine), r]));

                    // Slot header label with AM/PM for a single shift (both shifts → plain hours).
                    const slotLabel = (s, i) => {
                        if (shiftMode === 'Both') return s.replace('-', '–');
                        const [a, b] = s.split('-');
                        const day = shiftMode === 'Day';
                        const st = ((i <= 1) === day) ? 'AM' : 'PM';
                        const en = i === 1 ? (st === 'AM' ? 'PM' : 'AM') : st;
                        return `${a} ${st}–${b} ${en}`;
                    };

                    // Rows for the slot popup; cells pass an index into _qcSlotKeys.
                    window._qcSummarySlots = slotsBy;
                    window._qcSlotKeys = [];

                    let grand = { due: 0, done: 0, bad: 0, miss: 0, setupDone: 0, setupDue: 0, fpaPend: 0, machines: 0 };
                    let body = '';
                    let machineCount = 0;

                    dates.forEach(date => {
                        body += `<div class="dpr-date-banner" style="position:sticky; z-index:46; background:#0f172a; color:white; padding:12px 20px; font-weight:800; border-radius:12px; margin:40px 0 20px 0; font-size:1.2rem; display:flex; justify-content:space-between; align-items:center; box-shadow:0 10px 15px -3px rgba(0,0,0,0.1)">
                                <span><i class="bi bi-calendar3" style="margin-right:10px"></i>Compliance Summary for ${new Date(date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
                                <span style="font-size:0.9rem; opacity:0.8">QC • ${esc(shiftMode)} Shift</span>
                            </div>
                            <div class="date-section-header" style="position:sticky; z-index:45; top:130px; margin-bottom:0; box-shadow:0 1px 2px rgba(0,0,0,0.05); background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px 8px 0 0; overflow:hidden">
                                <table style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">
                                    <colgroup><col style="width:220px; min-width:220px"><col style="width:86px; min-width:86px"><col style="width:86px; min-width:86px">${SL.map(() => '<col style="width:130px; min-width:130px">').join('')}<col style="width:140px; min-width:140px"></colgroup>
                                    <thead><tr>
                                        <th style="padding:12px; text-align:left; border-bottom:1px solid #e2e8f0; background:#f8fafc; font-weight:600; color:#475569; border-right:1px solid #e2e8f0">Machine / Job</th>
                                        <th style="padding:10px 4px; border-bottom:1px solid #e2e8f0; background:#f8fafc; font-weight:600; color:#475569; border-right:1px solid #e2e8f0">Setup 1<div style="font-size:0.65rem; font-weight:500">shift start</div></th>
                                        <th style="padding:10px 4px; border-bottom:1px solid #e2e8f0; background:#f8fafc; font-weight:600; color:#475569; border-right:1px solid #e2e8f0">Setup 2<div style="font-size:0.65rem; font-weight:500">mid-shift</div></th>
                                        ${SL.map((s, i) => `<th style="padding:10px; border-bottom:1px solid #e2e8f0; background:#f8fafc; font-weight:600; color:#475569; font-size:0.75rem; border-right:1px solid #e2e8f0">${esc(slotLabel(s, i))}</th>`).join('')}
                                        <th style="padding:10px; border-bottom:1px solid #e2e8f0; background:#f0f9ff; font-weight:700; color:#0369a1; border-left:2px solid #e2e8f0">Summary</th>
                                    </tr></thead>
                                </table>
                            </div>`;

                        shownLines.forEach(line => {
                            const ms = lines[line] || [];
                            let lDue = 0, lDone = 0, lBad = 0, lMiss = 0, lSetupDone = 0, lSetupDue = 0, lFpaPend = 0, lHold = 0, lMemo = 0;
                            let rowsHtml = '';

                            ms.forEach(machine => {
                                const plan = planBy[machine] || null;
                                let mHtml = '';
                                let search = [machine, line, plan && plan.item_name, plan && plan.mould_name, plan && plan.order_no].filter(Boolean).join(' ').toLowerCase();
                                shifts.forEach((sh, sIdx) => {
                                    const setups = setupsBy[key(date, sh, machine)] || [];
                                    const slotLists = SL.map(s => slotsBy[key(date, sh, machine, s)] || []);
                                    const active = !!plan || dprRun.has(key(date, sh, machine)) || setups.length > 0 || slotLists.some(l => l.length);
                                    // Machine label like Moulding: name + date + shift chips, then MC / CC chips.
                                    const shC = sh === 'Day' ? '#f59e0b' : '#6366f1';
                                    const dLbl = new Date(date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
                                    const label = `${esc(machine)} <span style="color:#334155; font-size:0.7rem; background:#e2e8f0; padding:1px 5px; border-radius:4px; margin-left:4px">${esc(dLbl)}</span>`
                                        + ` <span style="color:${shC}; font-size:0.7rem; background:${shC}15; padding:1px 4px; border-radius:4px; margin-left:3px">${esc(sh)}</span>`;
                                    const run = dprRun.get(key(date, sh, machine)) || {};
                                    const chip = (bg, bd, col, icon, text, tip) =>
                                        `<span title="${tip}" style="display:inline-flex; align-items:center; gap:3px; background:${bg}; border:1px solid ${bd}; color:${col}; font-size:0.62rem; font-weight:800; padding:1px 7px; border-radius:10px; white-space:nowrap"><i class="bi ${icon}"></i>${text}</span>`;
                                    const chips = [];
                                    if (run.mc > 0) chips.push(chip('#fef3c7', '#fde68a', '#b45309', 'bi-tools', `MC ×${run.mc}`, 'Mould Change done on this machine'));
                                    if (run.cc > 0) chips.push(chip('#fff7ed', '#fed7aa', '#c2410c', 'bi-palette-fill', `CC ×${run.cc}`, 'Colour Change done on this machine'));
                                    const chipsHtml = chips.length ? `<div style="display:flex; gap:4px; flex-wrap:wrap; margin:0 0 5px">${chips.join('')}</div>` : '';
                                    const machineTd = (sub) => `<td data-dpr-machine="${esc(machine)}" data-dpr-shift="${esc(sh)}" data-dpr-date="${esc(date)}" style="padding:6px 8px; text-align:left; border-right:1px solid #f1f5f9; border-bottom:1px solid #e2e8f0; background:#fff; vertical-align:middle">
                                            <div style="font-size:0.75rem; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; margin-bottom:6px; color:#64748b; display:flex; align-items:center; flex-wrap:wrap">${sub ? '<span style="color:#94a3b8">↳ next job</span>' : label}</div>${sub ? '' : chipsHtml}`;
                                    if (!active) {
                                        mHtml += `<tr style="${sIdx === 0 ? 'border-top:2px solid #cbd5e1' : ''}">
                                            ${machineTd(false)}</td>
                                            <td colspan="${SL.length + 3}" style="padding:6px 8px; border-bottom:1px solid #e2e8f0; background:#f8fafc; color:#94a3b8; font-weight:700; font-size:0.78rem; text-align:left">Not running</td>
                                        </tr>`;
                                        return;
                                    }

                                    // Jobs this shift = every job card with a QC Setup or QC check, in the order
                                    // they started. A second job on the machine gets its own row, like a
                                    // multi-mould order in Moulding. Rows without a job card fold into the first job.
                                    // Each job's first slot: its first QC check, or the slot its Setup was saved in.
                                    const startOf = {};
                                    const seen = (jc, i) => { const k = String(jc || '').trim(); if (k && !(startOf[k] <= i)) startOf[k] = i; };
                                    slotLists.forEach((l, i) => l.forEach(e => seen(e.job_card_no, i)));
                                    setups.forEach(st => {
                                        const t = Date.parse(st.setup_at || '');
                                        const i = isNaN(t) ? 0 : Math.max(0, Math.min(SL.length - 1, Math.floor((t - slotStart(date, sh, 0)) / 7200000)));
                                        seen(st.job_card_no, i);
                                    });
                                    const jobKeys = Object.keys(startOf).sort((a, b) => startOf[a] - startOf[b]);
                                    const rowJobs = jobKeys.length ? jobKeys : [''];
                                    // Job j owns slots from its start until the next job starts (the first job from slot 0).
                                    const ownsSlot = (jIdx, i) => (jIdx === 0 || i >= startOf[rowJobs[jIdx]])
                                        && (jIdx === rowJobs.length - 1 || i < startOf[rowJobs[jIdx + 1]]);
                                    const owns = (jk, jIdx, jc) => { const k = String(jc || '').trim(); return k === jk || (!k && jIdx === 0); };

                                    rowJobs.forEach((jk, jIdx) => {
                                        const jSetups = setups.filter(st => owns(jk, jIdx, st.job_card_no));
                                        const jLists = slotLists.map(l => l.filter(e => owns(jk, jIdx, e.job_card_no)));
                                        const firstEntry = jLists.map(l => l[0]).find(Boolean) || {};
                                        // The running plan is the machine's current job → the last row.
                                        const rowPlan = jIdx === rowJobs.length - 1 ? plan : null;
                                        const job = {
                                            machine, order_no: firstEntry.order_no || (rowPlan && rowPlan.order_no) || '',
                                            job_card_no: jk || firstEntry.job_card_no || (jSetups[0] && jSetups[0].job_card_no) || '',
                                            item_name: firstEntry.item_name || (rowPlan && rowPlan.item_name) || '',
                                            mould_name: firstEntry.mould_name || (rowPlan && rowPlan.mould_name) || '',
                                            plan_id: rowPlan ? rowPlan.plan_id : '',
                                            _row_date: date, _row_shift: sh
                                        };
                                        const pl = planFor(job.order_no, machine, job.job_card_no) || rowPlan;
                                        if (pl) {
                                            if (!job.plan_id) job.plan_id = pl.plan_id || '';
                                            if (!job.mould_name) job.mould_name = pl.mould_name || '';
                                            if (!job.item_name) job.item_name = pl.item_name || '';
                                            job.client_name = pl.client_name || '';
                                            job.plan_qty = Number(pl.plan_qty || 0);
                                            job.balance_qty = Number(pl.balance_qty ?? job.plan_qty);
                                            job.plan_wip_qty = Number(pl.plan_wip_qty || 0);
                                        }
                                        if (job.item_name) search += ' ' + String(job.item_name).toLowerCase();
                                        if (job.job_card_no) search += ' ' + String(job.job_card_no).toLowerCase();

                                        let rDue = 0, rDone = 0;
                                        const cells = SL.map((s, i) => {
                                            const st = slotStateOf(jLists[i], date, sh, i);
                                            const base = 'padding:6px 4px; border-right:1px solid #f1f5f9; border-bottom:1px solid #e2e8f0; vertical-align:middle; font-size:0.78rem; font-weight:700';
                                            const arg = window._qcSlotKeys.push([date, sh, machine, s]) - 1;
                                            if (st.kind === 'ok' || st.kind === 'bad') {
                                                rDue++; rDone++; lDue++; lDone++;
                                                if (st.kind === 'bad') lBad++;
                                                const who = esc(st.e.entered_by || '');
                                                // Time QC saved the check (IST), shown under OK / Not OK.
                                                const at = st.e.entered_at ? new Date(st.e.entered_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : '';
                                                const sub = `${at ? `<div style="font-size:0.65rem; color:#475569; font-weight:600">${esc(at)}</div>` : ''}${st.late ? '<div style="font-size:0.65rem; color:#b45309">late</div>' : ''}`;
                                                return st.kind === 'ok'
                                                    ? `<td style="${base}; background:#ecfdf5; color:#047857; cursor:pointer" onclick="qcShowSlot(${arg})" title="${who}">✔ OK${sub}</td>`
                                                    : `<td style="${base}; background:#fef2f2; color:#b91c1c; cursor:pointer" onclick="qcShowSlot(${arg})" title="${who}">✘ Not OK${sub}</td>`;
                                            }
                                            // Slots outside this job's run on the machine are not counted for it, and
                                            // neither is a slot QC already checked under another job of this machine
                                            // (one check per machine per slot is enough — not Missed).
                                            if (!ownsSlot(jIdx, i) || slotLists[i].length) return `<td style="${base}; color:#cbd5e1">·</td>`;
                                            if (st.kind === 'miss') { rDue++; lDue++; lMiss++; return `<td style="${base}; background:#fff1f2; color:#e11d48">Missed</td>`; }
                                            if (st.kind === 'due') return `<td style="${base}; background:#fffbeb; color:#b45309">Due</td>`;
                                            return `<td style="${base}; color:#cbd5e1">—</td>`;
                                        }).join('');

                                        const periods = new Set(jSetups.map(st => Number(st.setup_period) || 1));
                                        lSetupDue += 2; lSetupDone += Math.min(2, periods.size);
                                        const setupTd = p => {
                                            const st = jSetups.filter(x => (Number(x.setup_period) || 1) === p)
                                                .sort((a, b) => Date.parse(b.setup_at || 0) - Date.parse(a.setup_at || 0))[0];
                                            const td = 'padding:4px; border-right:1px solid #e2e8f0; border-bottom:1px solid #e2e8f0; vertical-align:middle; font-size:0.72rem; line-height:1.25';
                                            if (!st) return `<td style="${td}"></td>`;
                                            const bad = qcSetupProblems(st);
                                            const when = st.setup_at ? new Date(st.setup_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
                                            return `<td style="${td}; background:${bad.length ? '#fef2f2' : '#ecfdf5'}; color:${bad.length ? '#b91c1c' : '#047857'}" title="${esc(bad.length ? 'Out of STD: ' + bad.join(', ') : 'Within STD')}">
                                                <div style="font-weight:800">${bad.length ? '✘' : '✔'} ${esc(when)}</div>
                                                <div style="font-weight:600; color:#475569; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">${esc(st.setup_by || '')}</div>
                                                ${bad.length ? `<div style="font-weight:700">${esc(bad.join(' · '))}</div>` : ''}
                                            </td>`;
                                        };

                                        const fpaAll = fpaBy[key(date, sh, machine)] || [];
                                        const fpa = jk ? fpaAll.filter(f => String(f.job_card_no || '').trim() === jk) : fpaAll;
                                        const fpaTag = !fpa.length ? '' : fpa.some(f => f.fpa_approval_status === 'Rejected') ? '<span style="color:#b91c1c">FPA rejected</span>'
                                            : fpa.some(f => f.fpa_approval_status === 'Pending') ? (lFpaPend++, '<span style="color:#b45309">FPA pending</span>') : '<span style="color:#047857">FPA ok</span>';
                                        const first = jIdx === 0;
                                        const memos = first ? (memoBy[machine] || []) : [];
                                        if (sIdx === 0 && memos.length) lMemo += memos.length;
                                        const hold = first ? holdActive[machine] : null;
                                        if (sIdx === 0 && hold) lHold++;
                                        const summary = `<div style="font-weight:800; color:${rDue && rDone < rDue ? '#dc2626' : '#16a34a'}">${rDue ? `${rDone}/${rDue} done` : '—'}</div>
                                            <div style="font-size:0.7rem; font-weight:700">${fpaTag}</div>
                                            ${memos.length ? `<div style="font-size:0.7rem; font-weight:700; color:#b91c1c">${memos.length} open memo${memos.length > 1 ? 's' : ''}</div>` : ''}
                                            ${hold ? '<div style="font-size:0.7rem; font-weight:800; color:#fff; background:#dc2626; border-radius:4px; padding:1px 4px; display:inline-block">ON HOLD</div>' : ''}`;

                                        const jobHtml = (job.item_name || job.mould_name || job.job_card_no)
                                            ? `<div style="cursor:pointer" onclick='showJobDetails(${JSON.stringify(job).replace(/'/g, "&apos;")}, "${esc(job.order_no)}")'>
                                                  ${(job.order_no || job.job_card_no) ? `<div style="font-size:0.75rem; color:#0ea5e9; font-weight:700">${esc(job.order_no || '')}${job.job_card_no ? `${job.order_no ? ' | ' : ''}<span style="color:#64748b">${esc(job.job_card_no)}</span>` : ''}</div>` : ''}
                                                  ${job.client_name ? `<div style="font-size:0.7rem; color:#475569; font-weight:600; margin-bottom:2px">${esc(job.client_name)}</div>` : ''}
                                                  <div style="font-size:0.85rem; font-weight:700; color:#1e293b; line-height:1.3; margin-top:2px">${esc(job.mould_name || job.item_name || '')}</div>
                                                  ${job.plan_qty > 0 ? `<div style="font-size:0.72rem; font-weight:700; margin-top:2px">
                                                      <span style="color:#0f172a">Plan: ${job.plan_qty.toLocaleString('en-IN')}</span>${window.jmsWipTag(job.plan_wip_qty)}
                                                      <span style="color:#cbd5e1"> | </span>
                                                      <span class="${job.balance_qty <= 0 ? 'bal-blink' : ''}" style="color:${job.balance_qty <= 0 ? '#dc2626' : '#16a34a'}">Bal: ${job.balance_qty.toLocaleString('en-IN')}</span>
                                                  </div>` : ''}
                                               </div>`
                                            : '<div style="font-size:0.8rem; color:#94a3b8; font-style:italic">No running plan</div>';
                                        mHtml += `<tr style="${sIdx === 0 && first ? 'border-top:2px solid #cbd5e1' : ''}${first ? '' : '; background:#fbfdff'}">
                                            ${machineTd(!first)}${jobHtml}
                                            </td>
                                            ${setupTd(1)}${setupTd(2).replace('border-right:1px solid #e2e8f0', 'border-right:2px solid #e2e8f0')}
                                            ${cells}
                                            <td style="padding:6px 8px; text-align:left; border-left:2px solid #e2e8f0; border-bottom:1px solid #e2e8f0; background:#f8fbff; vertical-align:middle; font-size:0.78rem">${summary}</td>
                                        </tr>`;
                                    });
                                });
                                machineCount++;
                                rowsHtml += `<tbody class="mm-machine" data-search="${esc(search)}">${mHtml}</tbody>`;
                            });

                            grand.due += lDue; grand.done += lDone; grand.bad += lBad; grand.miss += lMiss;
                            grand.setupDone += lSetupDone; grand.setupDue += lSetupDue; grand.fpaPend += lFpaPend;

                            const teamStrip = shifts.map(sh => {
                                const t = teamOf(date, sh, line);
                                const pre = shiftMode === 'Both' ? `<b>${sh}:</b> ` : '';
                                return t
                                    ? `${pre}QC Supervisor: <b>${esc(t.sup || '-')}</b>&nbsp;|&nbsp;QC Incharge: <b>${esc(t.inc || '-')}</b>${t.by ? `&nbsp;|&nbsp;Entered by: <b>${esc(t.by)}</b>` : ''}`
                                    : `${pre}<span style="color:#ef4444; font-style:italic">QC Shift Personnel Not Entered</span>`;
                            }).join('&nbsp;&nbsp;•&nbsp;&nbsp;');
                            const pct = lDue ? Math.round(lDone * 100 / lDue) : 0;
                            const chip = (c, html) => `<div style="font-weight:700; color:${c}; font-size:0.9rem; border-left:1px solid #cbd5e1; padding-left:12px">${html}</div>`;
                            body += `<div class="dpr-line-card"><div style="margin-bottom:24px; background:white; border:1px solid #cbd5e1; border-radius:0 0 12px 12px; overflow:hidden; box-shadow:0 4px 6px -1px rgba(0,0,0,0.05); margin-top:-1px">
                                <div style="padding:8px 20px; background:#f1f5f9; border-bottom:1px solid #e2e8f0; border-top:1px solid #e2e8f0">
                                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px">
                                        <span style="font-weight:700; color:#0f172a; font-size:1rem">${esc(line)}</span>
                                        <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap">
                                            <div style="font-weight:700; color:${lDue && lDone < lDue ? '#dc2626' : '#16a34a'}; font-size:0.9rem">Filled: ${lDue ? pct + '%' : '—'}</div>
                                            ${chip('#e11d48', `Missed: ${lMiss}`)}
                                            ${chip('#b91c1c', `Not OK: ${lBad}`)}
                                            ${chip('#1d4ed8', `Setup: ${lSetupDone}/${lSetupDue}`)}
                                            ${chip('#b45309', `FPA pend: ${lFpaPend}`)}
                                            ${chip('#64748b', `Memo: ${lMemo} · Hold: ${lHold}`)}
                                        </div>
                                    </div>
                                    <div style="margin-top:2px; font-size:0.75rem; color:#475569">${teamStrip}</div>
                                </div>
                                <div style="overflow-x:auto">
                                    <table style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">
                                        <colgroup><col style="width:220px; min-width:220px"><col style="width:86px; min-width:86px"><col style="width:86px; min-width:86px">${SL.map(() => '<col style="width:130px; min-width:130px">').join('')}<col style="width:140px; min-width:140px"></colgroup>
                                        ${rowsHtml}
                                    </table>
                                </div>
                            </div></div>`;
                        });
                    });

                    const gPct = grand.due ? Math.round(grand.done * 100 / grand.due) : 0;
                    const stat = (label, val, c) => `<div style="text-align:right"><div style="font-size:0.75rem; font-weight:600; color:${c}; text-transform:uppercase">${label}</div><div style="font-size:1.4rem; font-weight:800; color:${c}">${val}</div></div><div style="height:40px; border-right:1px solid #e2e8f0"></div>`;
                    const top = `<div id="sticky-plant-total" style="position:relative; z-index:1; background:white; border:1px solid #cbd5e1; border-radius:12px; padding:15px; margin-bottom:20px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px">
                            <div style="font-size:1.1rem; font-weight:700; color:#0f172a">
                                QC Total (${new Date(fromDate).toLocaleDateString('en-GB')}${toDate !== fromDate ? ' – ' + new Date(toDate).toLocaleDateString('en-GB') : ''})
                                <span style="font-size:0.8rem; font-weight:400; color:#64748b; margin-left:8px">2-hour checks from the QC app</span>
                            </div>
                            <div style="display:flex; gap:20px; flex-wrap:wrap; row-gap:12px; justify-content:flex-end; align-items:center">
                                ${stat('Filled', grand.due ? gPct + '%' : '—', grand.due && grand.done < grand.due ? '#dc2626' : '#16a34a')}
                                ${stat('Checks done', `${grand.done}/${grand.due}`, '#0f172a')}
                                ${stat('Missed', grand.miss, '#e11d48')}
                                ${stat('Not OK', grand.bad, '#b91c1c')}
                                ${stat('Setup', `${grand.setupDone}/${grand.setupDue}`, '#1d4ed8')}
                                <div style="text-align:right"><div style="font-size:0.75rem; font-weight:600; color:#b45309; text-transform:uppercase">FPA pending</div><div style="font-size:1.4rem; font-weight:800; color:#b45309">${grand.fpaPend}</div></div>
                            </div>
                        </div>`;

                    container.innerHTML = machineCount ? top + body
                        : '<div style="padding:60px; text-align:center; color:#94a3b8; background:white; border-radius:8px; border:1px dashed #cbd5e1">No Active Machines Found.</div>';
                    window._dprMachineCount = shownLines.reduce((n, l) => n + (lines[l] || []).length, 0);
                    try { if (window.applyDprSearch) window.applyDprSearch(); } catch (_) {}
                    const banners = container.querySelectorAll('.dpr-date-banner');
                    const bh = banners.length ? banners[0].offsetHeight : 0;
                    banners.forEach(b => { b.style.top = '0px'; });
                    container.querySelectorAll('.date-section-header').forEach(h => { h.style.top = bh + 'px'; });
                };

                // Popup with one QC 2-hour check (visual / colour / function-fitment).
                window.qcShowSlot = (idx) => {
                    const esc = dprEscHtml;
                    const [date, sh, machine, slot] = (window._qcSlotKeys || [])[idx] || [];
                    if (!machine) return;
                    const list = (window._qcSummarySlots || {})[[date, sh, machine, slot].join('|')] || [];
                    const st = (s, p, rm) => !s ? '<span style="color:#94a3b8">Not checked</span>'
                        : /machine\s*stop/i.test(s) ? `<b style="color:#b45309">⛔ Machine Stop</b>${p ? ' — ' + esc(p) : ''}${rm ? `<div style="color:#64748b; font-size:0.8rem">${esc(rm)}</div>` : ''}`
                        : /not\s*ok/i.test(s) ? `<b style="color:#b91c1c">Not OK</b>${p ? ' — ' + esc(p) : ''}${rm ? `<div style="color:#64748b; font-size:0.8rem">${esc(rm)}</div>` : ''}`
                        : '<b style="color:#047857">OK</b>';
                    const when = t => t ? new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
                    const ov = document.createElement('div');
                    ov.style.cssText = 'position:fixed; inset:0; background:rgba(15,23,42,0.45); z-index:2000; display:flex; align-items:center; justify-content:center; padding:16px';
                    ov.onclick = e => { if (e.target === ov) ov.remove(); };
                    ov.innerHTML = `<div style="background:#fff; border-radius:12px; max-width:460px; width:100%; padding:18px 20px; max-height:85vh; overflow:auto">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px">
                            <b style="font-size:1rem; color:#0f172a">${esc(machine)} · ${esc(slot)} · ${esc(sh)}</b>
                            <button type="button" style="border:1px solid #cbd5e1; background:#fff; border-radius:8px; padding:4px 10px; cursor:pointer" onclick="this.closest('[data-qc-pop]').remove()">Close</button>
                        </div>
                        ${list.map(r => `<table style="width:100%; font-size:0.85rem; border-collapse:collapse">
                            ${[['Product', esc(r.item_name || '—')], ['Mould', esc(r.mould_name || '—')], ['Job card', esc(r.job_card_no || '—')], ['Colour', esc(r.colour || '—')],
                               ['Visual', st(r.visual_status, r.visual_problem, r.visual_remarks)], ['Colour check', st(r.colour_status, r.colour_problem, r.colour_remarks)],
                               ['Function / Fit', st(r.ff_status, r.ff_problem, '') + (r.ff_photo_url ? ` · <a href="${esc(r.ff_photo_url)}" target="_blank" rel="noopener">photo</a>` : '')],
                               ['Entered by', `${esc(r.entered_by || '—')} · ${esc(when(r.entered_at))}`]]
                              .map(([k, v]) => `<tr style="border-top:1px solid #f1f5f9"><td style="padding:5px 8px 5px 0; color:#64748b; width:110px">${k}</td><td style="padding:5px 0">${v}</td></tr>`).join('')}
                        </table>
                        ${(r.id && window.canDeleteQcEntry && window.canDeleteQcEntry()) ? `<div style="text-align:right; margin-top:8px"><button type="button" onclick="deleteQcEntry('slot', ${Number(r.id)}, '2-hour check')" style="border:1px solid #fca5a5; background:#fef2f2; color:#b91c1c; border-radius:8px; padding:4px 10px; font-size:0.8rem; font-weight:700; cursor:pointer"><i class="bi bi-trash"></i> Delete this check</button></div>` : ''}`).join('<hr style="border:none; border-top:1px dashed #e2e8f0">') || '<div style="color:#64748b">No check saved.</div>'}
                    </div>`;
                    ov.setAttribute('data-qc-pop', '1');
                    document.body.appendChild(ov);
                };
                // ---- End QC DPR Summary ----

                // ---- Shifting DPR Summary (Process = Shifting) ----
                // Same layout as the QC summary, filled from /api/shifting/compliance: per
                // line the Shifting team, per machine the pcs/kg shifted in each 2-hour slot
                // (green), slots where the machine produced but nothing was shifted (red),
                // and the running job's shop-floor balance.
                const loadShiftingDprSummary = async (container, fromDateIn, toDateIn, shiftModeIn) => {
                    const esc = dprEscHtml;
                    const shiftMode = shiftModeIn === 'Both' ? 'Both' : shiftModeIn === 'Night' ? 'Night' : 'Day';
                    const isoDay = v => {
                        const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
                        return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) : localToday();
                    };
                    const fromDate = isoDay(fromDateIn);
                    const toDate = isoDay(toDateIn || fromDateIn);
                    const dates = [];
                    for (let d = new Date(fromDate + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= toDate && dates.length < 31; d.setUTCDate(d.getUTCDate() + 1)) dates.push(d.toISOString().slice(0, 10));
                    const shifts = shiftMode === 'Both' ? ['Day', 'Night'] : [shiftMode];
                    container.innerHTML = `<div style="padding:40px; text-align:center; color:#64748b"><i class="bi bi-arrow-repeat spin" style="font-size:2rem;display:block;margin-bottom:10px"></i> Loading Shifting Matrix...</div>`;

                    let results;
                    try {
                        results = await Promise.all(dates.flatMap(date => shifts.map(sh =>
                            J.api.get(`/shifting/compliance?date=${date}&shift=${sh}`).then(r => ({ date, sh, r })))));
                    } catch (e) {
                        container.innerHTML = `<div style="padding:40px; text-align:center; color:#b91c1c">Shifting summary could not be loaded: ${esc(e.message || e)}</div>`;
                        return;
                    }
                    const bad = results.find(x => !x.r || !x.r.ok);
                    if (bad) {
                        container.innerHTML = `<div style="padding:40px; text-align:center; color:#b91c1c">${esc((bad.r && bad.r.error) || 'Shifting summary could not be loaded')}</div>`;
                        return;
                    }

                    const allLines = [];
                    results.forEach(x => (x.r.data || []).forEach(l => { if (!allLines.includes(l.line)) allLines.push(l.line); }));
                    renderLineMenu(allLines);
                    const shownLines = selLines.length ? allLines.filter(l => selLines.includes(l)) : allLines;
                    const fmt = n => Math.round(Number(n) || 0).toLocaleString('en-IN');
                    const fmtKg = n => { const v = Math.round((Number(n) || 0) * 10) / 10; return v ? v.toLocaleString('en-IN') : ''; };
                    const slotStart = (date, sh, i) => Date.parse(`${date}T${sh === 'Night' ? '20' : '08'}:00:00+05:30`) + i * 7200000;
                    const now = Date.now();

                    window._shiftSlotEntries = [];
                    const grand = { qty: 0, kg: 0, floor: 0, entries: 0, missed: 0 };
                    let body = '';
                    let machineCount = 0;

                    dates.forEach(date => {
                        const perShift = shifts.map(sh => results.find(x => x.date === date && x.sh === sh).r);
                        const SL = perShift[0].slots || [];
                        body += `<div class="dpr-date-banner" style="position:sticky; z-index:46; background:#0f172a; color:white; padding:12px 20px; font-weight:800; border-radius:12px; margin:40px 0 20px 0; font-size:1.2rem; display:flex; justify-content:space-between; align-items:center; box-shadow:0 10px 15px -3px rgba(0,0,0,0.1)">
                                <span><i class="bi bi-calendar3" style="margin-right:10px"></i>Compliance Summary for ${new Date(date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
                                <span style="font-size:0.9rem; opacity:0.8">Shifting • ${esc(shiftMode)} Shift</span>
                            </div>
                            <div class="date-section-header" style="position:sticky; z-index:45; top:130px; margin-bottom:0; background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px 8px 0 0; overflow:hidden">
                                <table style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">
                                    <colgroup><col style="width:220px; min-width:220px">${SL.map(() => '<col style="width:120px; min-width:120px">').join('')}<col style="width:150px; min-width:150px"></colgroup>
                                    <thead><tr>
                                        <th style="padding:12px; text-align:left; background:#f8fafc; font-weight:600; color:#475569; border-right:1px solid #e2e8f0">Machine / Job</th>
                                        ${SL.map((s, i) => `<th style="padding:10px; background:#f8fafc; font-weight:600; color:#475569; font-size:0.75rem; border-right:1px solid #e2e8f0">${esc(shiftMode === 'Both' ? 'Slot ' + (i + 1) : s.replace('-', '–'))}</th>`).join('')}
                                        <th style="padding:10px; background:#f0f9ff; font-weight:700; color:#0369a1; border-left:2px solid #e2e8f0">Summary</th>
                                    </tr></thead>
                                </table>
                            </div>`;

                        shownLines.forEach(line => {
                            let lQty = 0, lKg = 0, lFloor = 0, lMissed = 0, rowsHtml = '';
                            const machines = [];
                            perShift.forEach(r => ((r.data || []).find(l => l.line === line) || { machines: [] }).machines.forEach(m => { if (!machines.includes(m.machine)) machines.push(m.machine); }));
                            if (!machines.length) return;

                            machines.forEach(machine => {
                                let mHtml = '', search = [machine, line].join(' ').toLowerCase();
                                shifts.forEach((sh, sIdx) => {
                                    const r = perShift[sIdx];
                                    const SLs = r.slots || [];
                                    const m = ((r.data || []).find(l => l.line === line) || { machines: [] }).machines.find(x => x.machine === machine);
                                    if (!m) return;
                                    if (m.job) search += ' ' + String(m.job).toLowerCase();
                                    const cells = (m.slots || []).map((sl, i) => {
                                        const base = 'padding:6px 4px; border-right:1px solid #f1f5f9; border-bottom:1px solid #e2e8f0; vertical-align:middle; font-size:0.78rem; font-weight:700';
                                        const ended = now > slotStart(date, sh, i) + 7200000;
                                        if (sl.count) {
                                            const arg = window._shiftSlotEntries.push({ machine, date, sh, slot: SLs[i], entries: sl.entries || [] }) - 1;
                                            return `<td style="${base}; background:#ecfdf5; color:#047857; cursor:pointer" onclick="shiftingShowSlot(${arg})">${fmt(sl.qty)} pcs${sl.kg ? `<div style="font-size:0.68rem; font-weight:600">${fmtKg(sl.kg)} kg</div>` : ''}<div style="font-size:0.66rem; color:#64748b; font-weight:600">${esc(sl.last)}${sl.count > 1 ? ` · ${sl.count} entries` : ''}</div></td>`;
                                        }
                                        if (sl.produced > 0 && ended) { lMissed++; return `<td style="${base}; background:#fff1f2; color:#e11d48" title="Produced ${fmt(sl.produced)} pcs, nothing shifted">Not shifted<div style="font-size:0.66rem; font-weight:600">made ${fmt(sl.produced)}</div></td>`; }
                                        if (sl.produced > 0) return `<td style="${base}; background:#fffbeb; color:#b45309">Due<div style="font-size:0.66rem; font-weight:600">made ${fmt(sl.produced)}</div></td>`;
                                        return `<td style="${base}; color:#cbd5e1">—</td>`;
                                    }).join('');
                                    lQty += m.shifted_qty; lKg += m.shifted_kg;
                                    if (sIdx === 0) lFloor += m.on_floor;
                                    let label = esc(machine);
                                    if (shiftMode === 'Both') {
                                        const c = sh === 'Day' ? '#f59e0b' : '#6366f1';
                                        label += ` <span style="color:${c}; font-size:0.7rem; background:${c}15; padding:1px 4px; border-radius:4px; margin-left:4px">${sh}</span>`;
                                    }
                                    const summary = `<div style="font-weight:800; color:#0f172a">${fmt(m.shifted_qty)} pcs${m.shifted_kg ? ` · ${fmtKg(m.shifted_kg)} kg` : ''}</div>
                                        <div style="font-size:0.7rem; color:#64748b">Made ${fmt(m.produced_qty)} this shift</div>
                                        ${m.on_floor ? `<div style="font-size:0.72rem; font-weight:700; color:#b45309">On floor ${fmt(m.on_floor)}</div>` : ''}`;
                                    mHtml += `<tr style="${sIdx === 0 ? 'border-top:2px solid #cbd5e1' : ''}">
                                        <td data-dpr-machine="${esc(machine)}" data-dpr-shift="${esc(sh)}" data-dpr-date="${esc(date)}" style="padding:6px 8px; text-align:left; border-right:1px solid #f1f5f9; border-bottom:1px solid #e2e8f0; background:#fff; vertical-align:middle">
                                            <div style="font-size:0.75rem; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; margin-bottom:4px; color:#64748b">${label}</div>
                                            ${m.job ? `<div style="font-size:0.85rem; font-weight:700; color:#1e293b; line-height:1.3">${esc(m.job)}</div>` : '<div style="font-size:0.8rem; color:#94a3b8; font-style:italic">No running plan</div>'}
                                        </td>
                                        ${cells}
                                        <td style="padding:6px 8px; text-align:left; border-left:2px solid #e2e8f0; border-bottom:1px solid #e2e8f0; background:#f8fbff; vertical-align:middle; font-size:0.78rem">${summary}</td>
                                    </tr>`;
                                });
                                if (!mHtml) return;
                                machineCount++;
                                rowsHtml += `<tbody class="mm-machine" data-search="${esc(search)}">${mHtml}</tbody>`;
                            });

                            grand.qty += lQty; grand.kg += lKg; grand.floor += lFloor; grand.missed += lMissed;
                            const teamStrip = shifts.map((sh, sIdx) => {
                                const t = ((perShift[sIdx].data || []).find(l => l.line === line) || {}).team;
                                const pre = shiftMode === 'Both' ? `<b>${sh}:</b> ` : '';
                                return t
                                    ? `${pre}Shifting Supervisor: <b>${esc(t.supervisor || '-')}</b>&nbsp;|&nbsp;Shifting Incharge: <b>${esc(t.incharge || '-')}</b>${t.saved_by ? `&nbsp;|&nbsp;Entered by: <b>${esc(t.saved_by)}</b>` : ''}`
                                    : `${pre}<span style="color:#ef4444; font-style:italic">Shifting Team Not Entered</span>`;
                            }).join('&nbsp;&nbsp;•&nbsp;&nbsp;');
                            const chip = (c, html) => `<div style="font-weight:700; color:${c}; font-size:0.9rem; border-left:1px solid #cbd5e1; padding-left:12px">${html}</div>`;
                            body += `<div class="dpr-line-card"><div style="margin-bottom:24px; background:white; border:1px solid #cbd5e1; border-radius:0 0 12px 12px; overflow:hidden; box-shadow:0 4px 6px -1px rgba(0,0,0,0.05); margin-top:-1px">
                                <div style="padding:8px 20px; background:#f1f5f9; border-bottom:1px solid #e2e8f0; border-top:1px solid #e2e8f0">
                                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px">
                                        <span style="font-weight:700; color:#0f172a; font-size:1rem">${esc(line)}</span>
                                        <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap">
                                            <div style="font-weight:700; color:#047857; font-size:0.9rem">Shifted: ${fmt(lQty)} pcs${lKg ? ` · ${fmtKg(lKg)} kg` : ''}</div>
                                            ${chip('#b45309', `On floor: ${fmt(lFloor)}`)}
                                            ${chip('#e11d48', `Not shifted slots: ${lMissed}`)}
                                        </div>
                                    </div>
                                    <div style="margin-top:2px; font-size:0.75rem; color:#475569">${teamStrip}</div>
                                </div>
                                <div style="overflow-x:auto">
                                    <table style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">
                                        <colgroup><col style="width:220px; min-width:220px">${SL.map(() => '<col style="width:120px; min-width:120px">').join('')}<col style="width:150px; min-width:150px"></colgroup>
                                        ${rowsHtml}
                                    </table>
                                </div>
                            </div></div>`;
                        });
                        perShift.forEach(r => { grand.entries += (r.totals && r.totals.entries) || 0; });
                    });

                    const stat = (label, val, c) => `<div style="text-align:right"><div style="font-size:0.75rem; font-weight:600; color:${c}; text-transform:uppercase">${label}</div><div style="font-size:1.4rem; font-weight:800; color:${c}">${val}</div></div><div style="height:40px; border-right:1px solid #e2e8f0"></div>`;
                    const top = `<div id="sticky-plant-total" style="position:relative; z-index:1; background:white; border:1px solid #cbd5e1; border-radius:12px; padding:15px; margin-bottom:20px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px">
                            <div style="font-size:1.1rem; font-weight:700; color:#0f172a">
                                Shifting Total (${new Date(fromDate).toLocaleDateString('en-GB')}${toDate !== fromDate ? ' – ' + new Date(toDate).toLocaleDateString('en-GB') : ''})
                                <span style="font-size:0.8rem; font-weight:400; color:#64748b; margin-left:8px">from the Shifting app, in 2-hour slots</span>
                            </div>
                            <div style="display:flex; gap:20px; flex-wrap:wrap; row-gap:12px; justify-content:flex-end; align-items:center">
                                ${stat('Shifted pcs', fmt(grand.qty), '#047857')}
                                ${stat('Shifted kg', fmtKg(grand.kg) || '0', '#0f172a')}
                                ${stat('Entries', fmt(grand.entries), '#1d4ed8')}
                                ${stat('Not shifted slots', grand.missed, '#e11d48')}
                                <div style="text-align:right"><div style="font-size:0.75rem; font-weight:600; color:#b45309; text-transform:uppercase">On floor (running jobs)</div><div style="font-size:1.4rem; font-weight:800; color:#b45309">${fmt(grand.floor)}</div></div>
                            </div>
                        </div>`;

                    container.innerHTML = machineCount ? top + body
                        : '<div style="padding:60px; text-align:center; color:#94a3b8; background:white; border-radius:8px; border:1px dashed #cbd5e1">No machines produced or shifted in this period.</div>';
                    window._dprMachineCount = machineCount;
                    try { if (window.applyDprSearch) window.applyDprSearch(); } catch (_) {}
                    const banners = container.querySelectorAll('.dpr-date-banner');
                    const bh = banners.length ? banners[0].offsetHeight : 0;
                    banners.forEach(b => { b.style.top = '0px'; });
                    container.querySelectorAll('.date-section-header').forEach(h => { h.style.top = bh + 'px'; });
                };

                // Popup with every shifting entry of one machine in one 2-hour slot.
                window.shiftingShowSlot = (idx) => {
                    const esc = dprEscHtml;
                    const s = (window._shiftSlotEntries || [])[idx];
                    if (!s) return;
                    const ov = document.createElement('div');
                    ov.style.cssText = 'position:fixed; inset:0; background:rgba(15,23,42,0.45); z-index:2000; display:flex; align-items:center; justify-content:center; padding:16px';
                    ov.onclick = e => { if (e.target === ov) ov.remove(); };
                    const rows = s.entries.map(e => `<tr style="border-top:1px solid #f1f5f9">
                            <td style="padding:6px 6px 6px 0">${esc(e.time)}</td>
                            <td style="padding:6px; font-weight:700">${Math.round(e.qty).toLocaleString('en-IN')}</td>
                            <td style="padding:6px">${e.kg ? esc(String(Math.round(e.kg * 1000) / 1000)) : '—'}</td>
                            <td style="padding:6px">${esc(e.location || '—')}</td>
                            <td style="padding:6px">${esc(e.label ? 'Label ' + e.label : 'Manual')}${e.colour ? ' · ' + esc(e.colour) : ''}</td>
                            <td style="padding:6px">${esc(e.by || '—')}</td>
                        </tr>`).join('');
                    ov.innerHTML = `<div data-shift-pop="1" style="background:#fff; border-radius:12px; max-width:640px; width:100%; padding:18px 20px; max-height:85vh; overflow:auto">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px">
                            <b style="font-size:1rem; color:#0f172a">${esc(s.machine)} · ${esc(s.slot)} · ${esc(s.sh)} · ${esc(s.date)}</b>
                            <button type="button" style="border:1px solid #cbd5e1; background:#fff; border-radius:8px; padding:4px 10px; cursor:pointer">Close</button>
                        </div>
                        <table style="width:100%; font-size:0.85rem; border-collapse:collapse; text-align:left">
                            <tr style="color:#64748b"><th style="padding:4px 6px 4px 0">Time</th><th style="padding:4px 6px">Pcs</th><th style="padding:4px 6px">Kg</th><th style="padding:4px 6px">Sent to</th><th style="padding:4px 6px">Label</th><th style="padding:4px 6px">By</th></tr>
                            ${rows}
                        </table>
                    </div>`;
                    ov.querySelector('button').onclick = () => ov.remove();
                    document.body.appendChild(ov);
                };
                // ---- End Shifting DPR Summary ----


                let dprLoadSeq = 0; // a newer load makes the older one's answer stale
                const dprFilterState = () => JSON.stringify(['s-date', 's-date-to', 's-process-sel', 's-shift', 's-factory', 's-eff-filter', 's-stop-hrs']
                    .map(id => document.getElementById(id)?.value || '').concat(selLines));
                let dprAppliedState = '';
                const dprDayStr = (offset) => {
                    const [y, m, d] = localToday().split('-').map(Number);
                    return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
                };
                // Filters load only on Apply: mark the button while a changed filter is waiting.
                const dprMarkPending = () => {
                    const btn = document.getElementById('btn-s-apply');
                    if (btn) {
                        const pending = dprFilterState() !== dprAppliedState;
                        btn.classList.toggle('is-pending', pending);
                        btn.title = pending ? 'Filters changed - click Apply to load' : '';
                    }
                    // Today / Yesterday is lit when both dates are that day.
                    const f = document.getElementById('s-date')?.value, t = document.getElementById('s-date-to')?.value || f;
                    document.querySelectorAll('[data-dpr-day]').forEach(b => {
                        const on = f === t && f === dprDayStr(Number(b.dataset.dprDay));
                        b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
                    });
                };
                // Cells keep only a number; the record is looked up when a cell is clicked
                // (copying every record into the HTML made the page slow). A copy is handed out.
                let dprRefs = [];
                const dprKeep = (obj) => dprRefs.push(obj) - 1;
                window.dprRef = (i) => JSON.parse(JSON.stringify(dprRefs[i] || {}));
                const dprTimeFmt = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
                const dprDayFmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' });
                const loadSummary = async () => {
                    const loadSeq = ++dprLoadSeq;
                    dprProcess = document.getElementById('s-process-sel')?.value || dprProcess;
                    localStorage.setItem('jpsms_dpr_process', dprProcess);
                    dprAppliedState = dprFilterState();
                    dprMarkPending();
                    let fromDate = document.getElementById('s-date').value;
                    let toDate = document.getElementById('s-date-to')?.value || fromDate;
                    // Tolerate a reversed range — swap so From is always the earlier day.
                    if (toDate && fromDate && toDate < fromDate) { const t = fromDate; fromDate = toDate; toDate = t; }
                    const shiftMode = document.getElementById('s-shift').value; // 'Day', 'Night', 'Both'
                    window.__dprLastLoad = Date.now();
                    const dprSub = document.getElementById('dpr-v2-sub');
                    if (dprSub) {
                        const fmt = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
                        dprSub.innerHTML = `<span class="dpr-chip"><i class="bi bi-calendar3"></i>${fmt(fromDate)}${toDate && toDate !== fromDate ? ' – ' + fmt(toDate) : ''}</span>`
                            + `<span class="dpr-chip"><i class="bi ${shiftMode === 'Night' ? 'bi-moon-stars' : shiftMode === 'Both' ? 'bi-clock' : 'bi-sun'}"></i>${shiftMode === 'Both' ? 'Day + Night' : shiftMode + ' shift'}</span>`
                            + `<span class="dpr-chip"><i class="bi bi-gear"></i>${dprEscHtml(dprProcess || 'Moulding')}</span>`
                            + `<span class="dpr-chip is-quiet"><i class="bi bi-arrow-clockwise"></i>Updated ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>`;
                    }
                    const container = document.getElementById('summary-container');
                    const selectedFactory = document.getElementById('s-factory')?.value || '';

                    // ---- Labour Job DPR: separate path ----
                    if (dprProcess === 'Labour Job') {
                        await loadLabourDprSummary(container, fromDate, toDate, shiftMode);
                        return;
                    }

                    // ---- Shifting: 2-hour slots from the Shifting app ----
                    if (dprProcess === 'Shifting') {
                        localStorage.setItem('jpsms_dpr_process', dprProcess);
                        await loadShiftingDprSummary(container, fromDate, toDate, shiftMode);
                        return;
                    }

                    // ---- QC: Moulding-style summary from QC app data ----
                    if (dprProcess === 'QC') {
                        localStorage.setItem('jpsms_dpr_process', dprProcess);
                        await loadQcDprSummary(container, fromDate, toDate, shiftMode);
                        return;
                    }

                    const processQuery = `&process=${encodeURIComponent(dprProcess)}`;
                    // Factory dropdown must scope the SERVER query, not just the client-side
                    // machine-list filter. Without this, changing Factory left the summary
                    // matrix scoped by the x-factory-id header (the user's home factory), so
                    // other units showed 0. Backend honours ?factory_id via resolveReportFactoryId
                    // ('all' -> every factory the request may see; LOCAL boxes stay pinned).
                    const factoryQuery = `&factory_id=${encodeURIComponent(selectedFactory || 'all')}`;
                    const selectedLines = selLines.slice(); // [] = all lines
                    const groupBy = 'machine'; // Compliance Summary is always machine-wise now
                    const filterMode = document.getElementById('s-eff-filter')?.value || '';
                    const stopHrsWrap = document.getElementById('s-stop-hrs-wrap');
                    if (stopHrsWrap) stopHrsWrap.style.display = filterMode === 'Stopped' ? '' : 'none';

                    // "⛔ Machine Stopped N hours +": machines stopped RIGHT NOW (active plan, 0 pcs
                    // for N h+, any reason) from /api/dpr/stopped-machines — Power Cut left out.
                    const stopHrs = Number(document.getElementById('s-stop-hrs')?.value) || 3;
                    const stopKey = s => String(s || '').toUpperCase().replace(/>/g, '-').replace(/\s+/g, ' ').trim();
                    let stoppedNow = null; // Map stopKey(machine) → stopped item
                    if (filterMode === 'Stopped') {
                        stoppedNow = new Map();
                        try {
                            const sr = await J.api.get(`/dpr/stopped-machines?minutes=${stopHrs * 60}&factory_id=${encodeURIComponent(selectedFactory || 'all')}`);
                            ((sr && sr.ok && sr.data) || []).filter(s => !s.powerCut).forEach(s => stoppedNow.set(stopKey(s.machine), s));
                        } catch (e) { console.warn('Stopped-machine filter failed:', e); }
                        if (loadSeq !== dprLoadSeq) return;
                    }
                    const stoppedLabel = `⛔ Machine Stopped ${stopHrs} hours + (now, excl. Power Cut)`;

                    localStorage.setItem('jpsms_dpr_process', dprProcess);

                    container.innerHTML = `<div style="padding:40px; text-align:center; color:#64748b"><i class="bi bi-arrow-repeat spin" style="font-size:2rem;display:block;margin-bottom:10px"></i> Loading Matrix...</div>`;

                    // P4: Auto-fill elapsed quick-action slots. It only ever writes to the
                    // CURRENT/today shift, so skip it entirely for past date ranges (huge
                    // speed-up), and never block the matrix load on it (fire-and-forget).
                    const _today = localToday();
                    if (fromDate <= _today && _today <= toDate) {
                        J.api.post('/dpr/auto-fill-ongoing', {}).catch(() => {});
                    }

                    // Prepare Requests based on Shift Mode
                    const promises = [];
                    // Machine list follows the Factory dropdown, not the login unit — otherwise
                    // picking another factory filtered its machines out and showed 0 machines.
                    const scopedMachinesPromise = J.api.request(`/masters/machines?process=${encodeURIComponent(dprProcess)}`,
                        { headers: { 'X-Factory-ID': selectedFactory || 'all' } });
                    // Open machine maintenance tickets → chip on the machine's summary cell
                    // (remarks + "Available by" ETA) so everyone sees it's down & when it returns.
                    const maintPromise = J.api.get('/maintenance/tickets?open=1&type=machine').catch(() => ({ ok: false, data: [] }));
                    // Open QC memos (not solved) → clickable chip on the machine's summary cell.
                    // Carries into the next shift until Moulding solves it.
                    const memoPromise = J.api.get('/qc/memos/active-by-machine').catch(() => ({ ok: false, data: [] }));
                    if (shiftMode === 'Both') {
                        promises.push(J.api.get(`/dpr/summary-matrix?fromDate=${fromDate}&toDate=${toDate}&shift=Day${processQuery}${factoryQuery}`));
                        promises.push(J.api.get(`/dpr/summary-matrix?fromDate=${fromDate}&toDate=${toDate}&shift=Night${processQuery}${factoryQuery}`));
                        promises.push(J.api.get(`/shift/team-range?fromDate=${fromDate}&toDate=${toDate}&shift=Day`));
                        promises.push(J.api.get(`/shift/team-range?fromDate=${fromDate}&toDate=${toDate}&shift=Night`));
                    } else if (shiftMode === 'Day') {
                        promises.push(J.api.get(`/dpr/summary-matrix?fromDate=${fromDate}&toDate=${toDate}&shift=Day${processQuery}${factoryQuery}`));
                        promises.push(Promise.resolve({ ok: true, data: { dates: {} } }));
                        promises.push(J.api.get(`/shift/team-range?fromDate=${fromDate}&toDate=${toDate}&shift=Day`));
                        promises.push(Promise.resolve({ ok: true, data: {} }));
                    } else { // Night
                        promises.push(Promise.resolve({ ok: true, data: { dates: {} } }));
                        promises.push(J.api.get(`/dpr/summary-matrix?fromDate=${fromDate}&toDate=${toDate}&shift=Night${processQuery}${factoryQuery}`));
                        promises.push(Promise.resolve({ ok: true, data: {} }));
                        promises.push(J.api.get(`/shift/team-range?fromDate=${fromDate}&toDate=${toDate}&shift=Night`));
                    }

                    Promise.all([...promises, scopedMachinesPromise, maintPromise, memoPromise]).then(([resDayMat, resNightMat, resDayTeam, resNightTeam, scopedMachinesRes, maintRes, memoRes]) => {
                        if (loadSeq !== dprLoadSeq) return;
                        // Error Check
                        dprRefs = [];
                        if (!resDayMat.ok) throw new Error(resDayMat.error || 'Day Fetch Failed');
                        if (!resNightMat.ok) throw new Error(resNightMat.error || 'Night Fetch Failed');

                        // Map of open maintenance tickets by machine (latest wins).
                        const maintByMachine = {};
                        ((maintRes && maintRes.ok && maintRes.data) || []).forEach(t => {
                            if (t && t.machine) maintByMachine[String(t.machine)] = t;
                        });
                        window._dprMaintByMachine = maintByMachine;

                        // Map of open (not-solved) memos by machine → chip on the summary cell.
                        const memoByMachine = {};
                        ((memoRes && memoRes.ok && memoRes.data) || []).forEach(mo => {
                            if (mo && mo.machine) (memoByMachine[String(mo.machine)] = memoByMachine[String(mo.machine)] || []).push(mo);
                        });
                        window._dprMemoByMachine = memoByMachine;

                        let scopedMachinesList = scopedMachinesRes.data || [];
                        if (selectedFactory) {
                            scopedMachinesList = scopedMachinesList.filter(m => String(m.factory_id) === String(selectedFactory));
                        }
                        const allowedMachines = new Set(scopedMachinesList.map(machine => machine.machine));
                        // Machine Master load + unload time (minutes) → STD mould-changeover time per machine.
                        const loadUnloadMap = {};
                        scopedMachinesList.forEach(mm => { loadUnloadMap[mm.machine] = (parseFloat(mm.mould_load_time) || 0) + (parseFloat(mm.mould_unload_time) || 0); });
                        const filterMatrixResponse = (matrixRes) => {
                            const matrixData = matrixRes.data || {};
                            const filteredDates = {};
                            Object.entries(matrixData.dates || {}).forEach(([dateKey, dateValue]) => {
                                const nextEntries = {};
                                Object.entries(dateValue.entries || {}).forEach(([machine, value]) => {
                                    if (allowedMachines.has(machine)) nextEntries[machine] = value;
                                });
                                const nextMaintenance = {};
                                Object.entries(dateValue.maintenance || {}).forEach(([machine, value]) => {
                                    if (allowedMachines.has(machine)) nextMaintenance[machine] = value;
                                });
                                filteredDates[dateKey] = {
                                    ...dateValue,
                                    entries: nextEntries,
                                    maintenance: nextMaintenance,
                                    setups: (dateValue.setups || []).filter(setup => allowedMachines.has(setup.machine))
                                };
                            });

                            return {
                                ...matrixRes,
                                data: {
                                    ...matrixData,
                                    machines: (matrixData.machines || []).filter(machine => allowedMachines.has(machine.machine)),
                                    dates: filteredDates
                                }
                            };
                        };

                        resDayMat = filterMatrixResponse(resDayMat);
                        resNightMat = filterMatrixResponse(resNightMat);

                        const machines = (resDayMat.data.machines && resDayMat.data.machines.length) ? resDayMat.data.machines : (resNightMat.data.machines || []);
                        const dayDatesMap = resDayMat.data.dates || {};
                        const nightDatesMap = resNightMat.data.dates || {};
                        const dayTeamsByDate = resDayTeam.data || {};
                        const nightTeamsByDate = resNightTeam.data || {};
                        
                        const dayClosed = resDayMat.data.closedPlants || [];
                        const nightClosed = resNightMat.data.closedPlants || [];

                        // Ascending (oldest → newest) so a range reads 04 → 05, Day before Night.
                        const allDates = Array.from(new Set([...Object.keys(dayDatesMap), ...Object.keys(nightDatesMap)])).sort();

                        // One render block per (date × shift). For "Both" this splits each day
                        // into a Day block then a Night block; otherwise one block per day.
                        const renderPasses = [];
                        allDates.forEach(d => {
                            if (shiftMode === 'Both') { renderPasses.push({ date: d, shift: 'Day' }); renderPasses.push({ date: d, shift: 'Night' }); }
                            else { renderPasses.push({ date: d, shift: shiftMode }); }
                        });

                        // Populate Lines dropdown from machine data
                        const allLineKeys = new Set();
                        (machines || []).forEach(m => allLineKeys.add(m.line || m.building || m.machine_process || 'General'));
                        // Rebuild the checkbox list only when the menu is closed/empty, so an
                        // immediate re-filter (triggered from an open menu) doesn't clobber it.
                        if (!dprLineMenu || dprLineMenu.style.display === 'none' || !dprLineMenu.children.length) {
                            renderLineMenu(Array.from(allLineKeys).sort());
                        }

                        if (allDates.length === 0) {
                            container.innerHTML = '<div style="padding:40px; text-align:center; color:#64748b">No data found for this range.</div>';
                            return;
                        }

                        let masterHtml = '';
                        // Entries counters — computed AFTER allDates loop from raw API data (see below)
                        let grandTotalOpenSlots = 0;
                        let grandTotalFilledSlots = 0;

                        // 1. Render Global Plant Total Section (Visible once at top)
                        // Main row reads as a waterfall: target → estimated → achievable → actual → loss.
                        masterHtml += `
                            <div id="sticky-plant-total" class="dpr-pt">
                                <div class="dpr-pt-head">
                                    <strong>Plant total</strong>
                                    <span>${new Date(fromDate).toLocaleDateString('en-GB')}${toDate && toDate !== fromDate ? ' – ' + new Date(toDate).toLocaleDateString('en-GB') : ''} · ${dprEscHtml(shiftMode === 'Both' ? 'Day + Night' : shiftMode + ' shift')}</span>
                                </div>
                                <div class="dpr-pt-row">
                                    <div class="dpr-pt-tile t-target" title="Planned Target for the selected shift: std rate × piece weight × the hours each running machine was active, summed machine-wise."><span class="dpr-pt-label">Planned target</span><span class="dpr-pt-value"><span id="grand-total-plantarget">0.00</span> <small>kg</small></span></div>
                                    <div class="dpr-pt-tile t-est" title="Planned Estimated = Planned Target − Std Mould Changeover (mould changes × machine load + unload time × rate)."><span class="dpr-pt-label">Planned estimated</span><span class="dpr-pt-value"><span id="grand-total-planest">0.00</span> <small>kg</small></span></div>
                                    <div class="dpr-pt-tile t-ach" title="Planned Achievable Target = Planned Estimated − 5% allowance."><span class="dpr-pt-label">Plan achievable</span><span class="dpr-pt-value"><span id="grand-total-planach">0.00</span> <small>kg</small></span></div>
                                    <div class="dpr-pt-tile t-gross" title="Gross Production = Good + Rejection (Overall Tonnage)."><span class="dpr-pt-label">Gross production</span><span class="dpr-pt-value"><span id="grand-total-overall">0.00</span> <small>kg</small></span></div>
                                    <div class="dpr-pt-tile t-good" title="Good Production = Gross − Rejection."><span class="dpr-pt-label">Good production</span><span class="dpr-pt-value"><span id="grand-total-tonnage">0.00</span> <small>kg</small></span></div>
                                    <div class="dpr-pt-tile t-rej"><span class="dpr-pt-label">Rejection</span><span class="dpr-pt-value"><span id="grand-total-rej">0.00</span> <small>kg</small></span></div>
                                    <div class="dpr-pt-tile t-loss" title="Downtime Loss = Planned Achievable Target − Gross Production. Output lost to all stoppages plus running below rated speed."><span class="dpr-pt-label">Downtime loss</span><span class="dpr-pt-value"><span id="grand-total-dtloss">0.00</span> <small>kg</small></span></div>
                                </div>
                                <div class="dpr-pt-row dpr-pt-row2">
                                    <div class="dpr-pt-tile t-oee" title="OEE (Scheduled Time)"><span class="dpr-pt-label">OEE</span><span class="dpr-pt-value"><span id="grand-total-eff">0.0</span> <small>%</small></span></div>
                                    <div class="dpr-pt-tile t-eff" title="EFF (Net Run Time after Downtime)"><span class="dpr-pt-label">EFF</span><span class="dpr-pt-value"><span id="grand-total-effnet">0.0</span> <small>%</small></span></div>
                                    <div class="dpr-pt-tile t-dt"><span class="dpr-pt-label">Downtime</span><span class="dpr-pt-value"><span id="grand-total-dt">0.0</span> <small>hrs</small></span></div>
                                    <div class="dpr-pt-tile t-adt" title="Auto Calculated Downtime"><span class="dpr-pt-label">Auto DT</span><span class="dpr-pt-value"><span id="grand-total-autodt">0.0</span> <small>hrs</small></span></div>
                                    <div class="dpr-pt-tile t-chg"><span class="dpr-pt-label">Changes</span><span class="dpr-pt-value dpr-pt-chg"><span title="Mould Changes">MC <b id="grand-total-mc">0</b></span><span title="Colour Changes">CC <b id="grand-total-cc">0</b></span><span title="Job Changes">JC <b id="grand-total-jc">0</b></span></span></div>
                                    <div class="dpr-pt-tile t-ent" title="Filled Entries / Total Open Slots (non-future)"><span class="dpr-pt-label">Entries</span><span class="dpr-pt-value"><span id="grand-total-entries-filled">–</span> <small>/ <span id="grand-total-entries-total">–</span> · <span id="grand-total-entries-pct">–%</span></small></span><div class="dpr-pt-bar"><div id="grand-total-entries-bar"></div></div></div>
                                </div>
                            </div>
                        `;

                        // Reset global tonnages for fresh calc
                        window.lineTheTonnages = {};

                        // Hoist Accumulators to be Line-Level but Cross-Date
                        const lineAccumulators = {};

                        // Machine-wise grouping: collect each machine's rows across every
                        // (date × shift) pass, then emit them grouped by machine after the loop.
                        // Date-wise (default) keeps the original per-pass block rendering.
                        const mmMode = groupBy === 'machine';
                        const mmOrder = [];          // line names in first-seen order
                        const mmHeader = {};         // lineName -> line header + <table><tbody> open
                        const dprLineSupervisor = {}; // lineName -> production supervisor (scorecards)
                        const mmRows = {};           // lineName -> machine -> [rowHtml, ...] (pass order)
                        let mmStickyHeader = '';     // the column header, emitted once
                        let mmMachineCount = 0;      // machines shown after View/Line filters

                        renderPasses.forEach(({ date, shift: passShift }) => {
                            // Force this block to a single shift so each (date × shift) renders
                            // as its own labelled section (shadows the outer shiftMode).
                            const shiftMode = passShift;
                            const dayData = dayDatesMap[date] || { entries: {}, maintenance: {}, setups: [] };
                            const nightData = nightDatesMap[date] || { entries: {}, maintenance: {}, setups: [] };
                            const dayTeam = dayTeamsByDate[date] || [];
                            const nightTeam = nightTeamsByDate[date] || [];

                            const dateDayClosed = dayClosed.filter(c => (c.dpr_date_str || c.dpr_date || '').startsWith(date));
                            const dateNightClosed = nightClosed.filter(c => (c.dpr_date_str || c.dpr_date || '').startsWith(date));

                            if (!mmMode) masterHtml += `<div class="dpr-date-banner" style="position:sticky; z-index:46; background:#0f172a; color:white; padding:12px 20px; font-weight:800; border-radius:12px; margin:40px 0 20px 0; font-size:1.2rem; display:flex; justify-content:space-between; align-items:center; box-shadow:0 10px 15px -3px rgba(0,0,0,0.1)">
                                <span><i class="bi bi-calendar3" style="margin-right:10px"></i>Compliance Summary for ${new Date(date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span>
                                <span style="font-size:0.9rem; opacity:0.8">${dprEscHtml(dprProcess)} • ${dprEscHtml(shiftMode)} Shift</span>
                            </div>`;

                            const machineMap = new Map();
                            machines.forEach(m => machineMap.set(m.machine, m));

                            const lines = {};
                            Array.from(machineMap.values()).forEach(m => {
                                const lineKey = (m.line || m.building || m.machine_process || 'General');
                                if (!lines[lineKey]) lines[lineKey] = [];
                                lines[lineKey].push(m.machine);
                            });

                        // SORT MACHINES (Natural Order by Suffix: M-1, M-2, M-10)
                        const extractIndex = (str) => {
                            const match = str.match(/-(\d+)$/);
                            return match ? parseInt(match[1]) : 999999;
                        };

                        Object.keys(lines).forEach(k => {
                            lines[k].sort((a, b) => {
                                const idxA = extractIndex(a);
                                const idxB = extractIndex(b);
                                if (idxA !== idxB && idxA !== 999999 && idxB !== 999999) return idxA - idxB;
                                return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
                            });
                        });

                        // Apply line filter — keep only the selected line(s); [] = all lines
                        if (selectedLines.length) {
                            Object.keys(lines).forEach(k => {
                                if (!selectedLines.includes(k)) delete lines[k];
                            });
                        }

                        // Standard Slots (12 cols)
                        // Standard Slots (12 cols) - Shift starts 07:00
                        const slots = ['07-08', '08-09', '09-10', '10-11', '11-12', '12-01', '01-02', '02-03', '03-04', '04-05', '05-06', '06-07'];

                        // Map shift teams by line key for easy lookup
                        const teamMap = {};
                        const teamDayMap = {}; dayTeam.forEach(t => teamDayMap[t.line] = t);
                        const teamNightMap = {}; nightTeam.forEach(t => teamNightMap[t.line] = t);

                        if (shiftMode === 'Night') {
                            Object.assign(teamMap, teamNightMap);
                        } else if (shiftMode === 'Day') {
                            Object.assign(teamMap, teamDayMap);
                        } else {
                            // Merge Day & Night for "Both"
                            const allKeys = new Set([...Object.keys(teamDayMap), ...Object.keys(teamNightMap)]);
                            allKeys.forEach(k => {
                                const d = teamDayMap[k];
                                const n = teamNightMap[k];
                                if (d && !n) { teamMap[k] = d; }
                                else if (!d && n) { teamMap[k] = n; }
                                else if (d && n) {
                                    teamMap[k] = { ...d };
                                    const merge = (f) => { if (n[f] && d[f] !== n[f]) teamMap[k][f] = `${d[f]} (D) / ${n[f]} (N)`; };
                                    merge('entry_person');
                                    merge('prod_supervisor');
                                    merge('qc_supervisor');
                                    merge('engineer');
                                }
                            });
                        }

                        // Normalized lookup: strip spaces/dashes/underscores + lowercase
                        // so saved keys like "FL1" match master line values like "F -L1".
                        const normLineKey = (s) => String(s || '').toLowerCase().replace(/[\s\-_]/g, '');
                        const teamMapNorm = {};
                        Object.keys(teamMap).forEach(k => {
                            const nk = normLineKey(k);
                            if (nk && !teamMapNorm[nk]) teamMapNorm[nk] = teamMap[k];
                        });

                        // Helper to determine Slot End Time
                        const getSlotEnd = (slotKey, dateStr, rowShift) => {
                            let rawSlot = slotKey;
                            let h = 0;
                            // Standard End-Hour Mapping (Day basis)
                            switch (rawSlot) {
                                case '07-08': h = 8; break;
                                case '08-09': h = 9; break;
                                case '09-10': h = 10; break;
                                case '10-11': h = 11; break;
                                case '11-12': h = 12; break;
                                case '12-01': h = 13; break;
                                case '01-02': h = 14; break;
                                case '02-03': h = 15; break;
                                case '03-04': h = 16; break;
                                case '04-05': h = 17; break;
                                case '05-06': h = 18; break;
                                case '06-07': h = 19; break;
                            }

                            let baseDate = new Date(dateStr);
                            baseDate.setHours(0, 0, 0, 0);

                            if (rowShift === 'Day') {
                                baseDate.setHours(h, 0, 0, 0);
                            } else {
                                // Night Logic (Starts 7pm/19:00)
                                let realH = 0;
                                let addDay = 0;

                                if (rawSlot === '07-08') { realH = 20; }  // 7 PM - 8 PM same day (first slot of Night)
                                else if (rawSlot === '08-09') { realH = 21; }
                                else if (rawSlot === '09-10') { realH = 22; }
                                else if (rawSlot === '10-11') { realH = 23; }
                                else if (rawSlot === '11-12') { realH = 0; addDay = 1; }
                                else if (rawSlot === '12-01') { realH = 1; addDay = 1; }
                                else if (rawSlot === '01-02') { realH = 2; addDay = 1; }
                                else if (rawSlot === '02-03') { realH = 3; addDay = 1; }
                                else if (rawSlot === '03-04') { realH = 4; addDay = 1; }
                                else if (rawSlot === '04-05') { realH = 5; addDay = 1; }
                                else if (rawSlot === '05-06') { realH = 6; addDay = 1; }
                                else if (rawSlot === '06-07') { realH = 7; addDay = 1; }

                                baseDate.setDate(baseDate.getDate() + addDay);
                                baseDate.setHours(realH, 0, 0, 0);
                            }
                            return baseDate.getTime();
                        };

                            // --- GLOBAL STICKY HEADER PER DATE ---
                            const _stickyHeaderHtml = `
                                <div class="date-section-header" style="position:sticky; z-index:45; top:130px; margin-bottom:0; box-shadow:0 1px 2px rgba(0,0,0,0.05); background:#f8fafc; border-bottom:1px solid #e2e8f0; border:1px solid #cbd5e1; border-radius:8px 8px 0 0; overflow:hidden">
                                    <table class="dpr-grid" style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">
                                        <colgroup>
                                            <col style="width:230px">
                                            <col style="width:50px">
                                            ${slots.map(() => '<col style="width:78px">').join('')}
                                            <col style="width:172px">
                                        </colgroup>
                                        <thead>
                                            <tr>
                                                <th style="position:sticky; left:0; z-index:6; padding:12px; text-align:left; border-bottom:1px solid #e2e8f0; background:#f8fafc; font-weight:600; color:#475569; border-right:1px solid #e2e8f0">Machine / Mould</th>
                                                <th class="dpr-std-cell" style="position:sticky; left:230px; z-index:6; padding:10px 4px; border-bottom:1px solid #e2e8f0; background:#f8fafc; font-weight:600; color:#475569; border-right:1px solid #e2e8f0;text-align:center"><div style="line-height:1.3"><div>STD</div><div style="font-size:0.6rem;color:#cbd5e1">───</div><div style="color:#16a34a">ACT</div></div></th>
                                                ${slots.map(s => `<th style="padding:10px; border-bottom:1px solid #e2e8f0; background:#f8fafc; min-width:65px; font-weight:600; color:#475569; font-size:0.75rem; text-align:center; border-right:1px solid #e2e8f0">${s}</th>`).join('')}
                                                <th style="padding:10px; border-bottom:1px solid #e2e8f0; background:#f0f9ff; min-width:140px; font-weight:700; color:#0369a1; border-left:2px solid #e2e8f0">Summary</th>
                                            </tr>
                                        </thead>
                                    </table>
                                </div>
                            `;
                            // Machine-wise: emit the column header once (after the loop). Date-wise: per date block.
                            if (mmMode) { mmStickyHeader = _stickyHeaderHtml; } else { masterHtml += _stickyHeaderHtml; }

                        // Machine-wise grouping keeps the line→machine structure, so the flat
                        // View-Filter rendering is disabled while grouping by machine.
                        const flatMode = !!filterMode && !mmMode;
                        const lineBuffer = [];
                        const globalMachineBuffer = [];

                        Object.keys(lines).forEach(lineName => {
                            let lineInnerHtml = '';
                            if (!lineAccumulators[lineName]) {
                                lineAccumulators[lineName] = { 
                                    tonnage: 0, rejTonnage: 0, goodPcs: 0, estPcs: 0, 
                                    dt: 0, autoDt: 0, cc: 0, mc: 0, jc: 0 
                                };
                            }
                            const acc = lineAccumulators[lineName];
                            
                            let lineTotalTonnage = 0, lineTotalRejTonnage = 0, lineTotalGoodPcs = 0, lineTotalEstPcs = 0, lineTotalEstPcsNet = 0;
                            let lineTotalPredKg = 0, lineTotalPredQty = 0;
                            let lineTotalPlannedKg = 0, lineTotalChangeoverKg = 0, lineTotalCapacityKg = 0; // Planned Target @shift, Std changeover, full-shift Capacity (Kg)
                            let lineTotalDt = 0, lineTotalAutoDt = 0, lineTotalCC = 0, lineTotalMC = 0, lineTotalJC = 0;

                            // Shift Team Display
                            let team = teamMap[lineName];
                            if (!team) {
                                // Fallback 1: Try matching prefix (e.g. "B -L1" -> "B")
                                const prefix = lineName.split(' -')[0].trim();
                                team = teamMap[prefix];
                            }
                            if (!team) {
                                // Fallback 2: Normalized match (ignore spaces/dashes/case)
                                team = teamMapNorm[normLineKey(lineName)]
                                    || teamMapNorm[normLineKey(lineName.split(' -')[0])]
                                    || {};
                            }

                            // Auto-Calc Manager
                            let mgr = '-';
                            if (lineName.startsWith('B') || lineName.startsWith('F')) mgr = 'Ratnakar Behra';
                            else if (lineName.startsWith('C') || lineName.startsWith('E')) mgr = 'Ratnakar Behra';

                            if (team.prod_supervisor) dprLineSupervisor[lineName] = team.prod_supervisor;
                            const teamInfo = team.entry_person ?
                                `Entry Person: <b>${team.entry_person}</b>&nbsp;|&nbsp;` +
                                `Prodn Supervisor: <b>${team.prod_supervisor || '-'}</b>&nbsp;|&nbsp;` +
                                `QC Supervisor: <b>${team.qc_supervisor || '-'}</b>&nbsp;|&nbsp;` +
                                `Engineer: <b>${team.engineer || '-'}</b>&nbsp;|&nbsp;` +
                                `Prodn Manager: <b>${mgr}</b>`
                                : '<span style="color:#ef4444; font-style:italic">Shift Personnel Not Entered</span>';

                            lineInnerHtml += `
                                <div style="margin-bottom:24px; background:white; border:1px solid #cbd5e1; border-radius:0 0 12px 12px; overflow:hidden; box-shadow:0 4px 6px -1px rgba(0,0,0,0.05); margin-top:-1px">
                                    <div style="padding:8px 20px; background:#f1f5f9; border-bottom:1px solid #e2e8f0; border-top:1px solid #e2e8f0">
                                        <div class="dpr-lt">
                                            <div class="dpr-lt-name">${lineName}</div>
                                            <div class="dpr-lt-row">
                                                <div class="dpr-pt-tile t-target"><span class="dpr-pt-label">Target</span><span class="dpr-pt-value"><span id="line-total-plantarget-${lineName.replace(/\s/g, '')}">0.00</span> <small>kg</small></span></div>
                                                <div class="dpr-pt-tile t-est"><span class="dpr-pt-label">Estimated</span><span class="dpr-pt-value"><span id="line-total-planest-${lineName.replace(/\s/g, '')}">0.00</span> <small>kg</small></span></div>
                                                <div class="dpr-pt-tile t-ach"><span class="dpr-pt-label">Achievable</span><span class="dpr-pt-value"><span id="line-total-planach-${lineName.replace(/\s/g, '')}">0.00</span> <small>kg</small></span></div>
                                                <div class="dpr-pt-tile t-gross"><span class="dpr-pt-label">Gross</span><span class="dpr-pt-value"><span id="line-total-overall-${lineName.replace(/\s/g, '')}">0.00</span> <small>kg</small></span></div>
                                                <div class="dpr-pt-tile t-good"><span class="dpr-pt-label">Good</span><span class="dpr-pt-value"><span id="line-total-tonnage-${lineName.replace(/\s/g, '')}">0.00</span> <small>kg</small></span></div>
                                                <div class="dpr-pt-tile t-rej"><span class="dpr-pt-label">Rejection</span><span class="dpr-pt-value"><span id="line-total-rej-${lineName.replace(/\s/g, '')}">0.00</span> <small>kg</small></span></div>
                                                <div class="dpr-pt-tile t-loss" title="Plan achievable − Gross production"><span class="dpr-pt-label">DT loss</span><span class="dpr-pt-value"><span id="line-total-dtloss-${lineName.replace(/\s/g, '')}">0.00</span> <small>kg</small></span></div>
                                            </div>
                                            <div class="dpr-lt-row dpr-lt-row2">
                                                <div class="dpr-pt-tile t-oee" title="OEE (Scheduled Time)"><span class="dpr-pt-label">OEE</span><span class="dpr-pt-value"><span id="line-total-eff-${lineName.replace(/\s/g, '')}">0.0</span> <small>%</small></span></div>
                                                <div class="dpr-pt-tile t-eff" title="EFF (Net Run Time after Downtime)"><span class="dpr-pt-label">EFF</span><span class="dpr-pt-value"><span id="line-total-effnet-${lineName.replace(/\s/g, '')}">0.0</span> <small>%</small></span></div>
                                                <div class="dpr-pt-tile t-dt"><span class="dpr-pt-label">DT</span><span class="dpr-pt-value"><span id="line-total-dt-${lineName.replace(/\s/g, '')}">0.0</span> <small>hrs</small></span></div>
                                                <div class="dpr-pt-tile t-adt" title="Auto Calculated Downtime"><span class="dpr-pt-label">Auto DT</span><span class="dpr-pt-value"><span id="line-total-autodt-${lineName.replace(/\s/g, '')}">0</span> <small>min</small></span></div>
                                                <div class="dpr-pt-tile t-chg"><span class="dpr-pt-label">Changes</span><span class="dpr-pt-value dpr-pt-chg"><span title="Mould Change">MC <b id="line-total-mc-${lineName.replace(/\s/g, '')}">0</b></span><span title="Colour Change">CC <b id="line-total-cc-${lineName.replace(/\s/g, '')}">0</b></span><span title="Job Change">JC <b id="line-total-jc-${lineName.replace(/\s/g, '')}">0</b></span></span></div>
                                            </div>
                                        </div>
                                        <div style="margin-top:2px; font-size:0.75rem; color:#475569;">
                                            ${teamInfo}
                                        </div>
                                    </div>
                                    <div style="overflow-x:auto">
                                        <table class="dpr-grid" style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">
                                            <colgroup>
                                                <col style="width:230px">
                                                    <col style="width:50px">
                                                        ${slots.map(() => '<col style="width:78px">').join('')}
                                                        <col style="width:172px">
                                                        </colgroup>
                                                        <tbody>
                                                            `;

                            const machineBuffer = [];
                            lines[lineName].forEach(machine => {
                                let machineRowHtml = ''; // Shadow inner HTML for buffering
                                let machineGood = 0, machineEst = 0, machineEstNet = 0;
                                let machineCapRate = 0; // best (std rate × piece wt) across this machine's planned moulds → full-shift capacity
                                const machineEntryTypes = new Set(); // track special entry_types for View Filter
                                let machineMissingSlots = 0; // count of past unfilled slots (for Pending filter)
                                let machineOpenSlots = 0;    // past (non-future) slots, for the line scorecard
                                let machineLateSlots = 0;    // slots with an entry made 45+ min late
                                const machineSlotOpen = new Array(12).fill(0); // per-hour counts for the hour strips
                                const machineSlotMiss = new Array(12).fill(0);
                                const machineSlotLate = new Array(12).fill(0);
                                let machineClosedBy = '';    // plant / line closed for this shift (Settings → Plant closure)
                                let machineBalComplete = false; // true when any mould's plan is met/exceeded (bal <= 0) → blink
                                let machinePlanNearDone = false; // true when any mould has <= 20% qty left to produce (Plan Change Over filter)
                                // Determine Shifts for this Machine Row(s)
                                const shiftsToRender = (shiftMode === 'Both') ? ['Day', 'Night'] : [shiftMode];

                                shiftsToRender.forEach(rowShift => {
                                    // Per-shift-row change counters for the machine label badge strip (MC / CC / JC)
                                    let rowShiftCC = 0, rowShiftMC = 0, machineJC = 0;
                                    // Select Data Source
                                    const source = (rowShift === 'Day') ? dayData : nightData;
                                    const rowEntries = source.entries || {};
                                    const rowSetups = source.setups || [];
                                    const rowMaint = source.maintenance || {};
                                    const rowClosed = (rowShift === 'Day') ? dateDayClosed : dateNightClosed;

                                    const mData = {};
                                    const rawMachineData = rowEntries[machine] || {};
                                    Object.keys(rawMachineData).forEach(rawSlot => {
                                        let cleanSlot = rawSlot;
                                        if (cleanSlot.includes('|')) cleanSlot = cleanSlot.split('|').pop();
                                        if (!mData[cleanSlot]) mData[cleanSlot] = [];
                                        mData[cleanSlot] = mData[cleanSlot].concat(rawMachineData[rawSlot]);
                                    });

                                    // Change-event counts for this machine + shift, counted ONCE per event
                                    // (not per downtime hour). A change spanning several hours is a single
                                    // event; separate changes each count. (DPR Compliance accuracy fix.)
                                    //  MC = mould changeover: a contiguous block of Mould-Change downtime
                                    //       (code 2) OR a quick-action Mould Change / Changeover entry.
                                    //  CC = colour change: a ColourChange entry OR a contiguous block of
                                    //       Colour-Change downtime (code 9).
                                    //  JC = job change: distinct orders/jobs that actually produced, minus 1
                                    //       (setup-only moulds and mould-name spelling variants excluded).
                                    {
                                        let prevMc = false, prevCc = false;
                                        const jobKeys = new Set();
                                        slots.forEach(slotName => {
                                            const list = mData[slotName] || [];
                                            let mcActive = false, ccActive = false;
                                            list.forEach(e => {
                                                const dt = e.downtime_breakup || {};
                                                const et = e.entry_type || '';
                                                if ((Number(dt['2']) || 0) > 0 || et === 'MouldChange' || et === 'MouldChangeover') mcActive = true;
                                                if (et === 'ColourChange' || (Number(dt['9']) || 0) > 0) ccActive = true;
                                                const produced = (Number(e.good_qty) || 0) > 0 || (Number(e.shots) || 0) > 0;
                                                if (produced) {
                                                    const job = (e.order_no && String(e.order_no).trim())
                                                        || (e.mould_no && String(e.mould_no).trim().toUpperCase())
                                                        || (e.mould_name && String(e.mould_name).trim().toUpperCase());
                                                    if (job) jobKeys.add(job);
                                                }
                                            });
                                            if (mcActive && !prevMc) rowShiftMC++;
                                            if (ccActive && !prevCc) rowShiftCC++;
                                            prevMc = mcActive;
                                            prevCc = ccActive;
                                        });
                                        lineTotalMC += rowShiftMC;
                                        lineTotalCC += rowShiftCC;
                                        machineJC = Math.max(0, jobKeys.size - 1);
                                    }

                                    // --- 1. Identify Distinct Moulds FIRST (v57 Deduplication) ---
                                    const distinctMoulds = [];
                                    const mouldsWithStrongRows = new Set(); // Tracks Mould Codes that have a "Strong" (Order-based) row
                                    const nameToCode = {};
                                    const orderToCode = {};
                                    const sanitize = (str) => (str || '').toString().toLowerCase().trim().replace(/\s+/g, ' ');

                                    // Pre-scan Setups to build Name->Code map
                                    const machineSetups = rowSetups.filter(s => s.machine === machine);
                                    machineSetups.forEach(s => {
                                        if (s.mould_name && s.mould_no) {
                                            nameToCode[sanitize(s.mould_name)] = s.mould_no.trim();
                                        } if (s.order_no && s.mould_no) orderToCode[sanitize(s.order_no)] = s.mould_no.trim();
                                    });
                                    // Scan Entries
                                    slots.forEach(s => {
                                        const list = (mData[s]) ? (Array.isArray(mData[s]) ? mData[s] : [mData[s]]) : [];
                                        list.forEach(e => {
                                            if (e.mould_name && e.mould_no) nameToCode[sanitize(e.mould_name)] = e.mould_no.trim();
                                            if (e.order_no && e.mould_no) orderToCode[sanitize(e.order_no)] = e.mould_no.trim();
                                        });
                                    });

                                    // One order can carry several moulds (multi-component orders, e.g. TOP + HOOK
                                    // under one JR). A row is the same job only when the order matches AND the
                                    // plan (or, failing that, the mould) matches — order alone hid the 2nd mould.
                                    const sameJob = (m, order, planId, code, name) => {
                                        if ((m.order_no || '').trim().toLowerCase() !== (order || '').trim().toLowerCase()) return false;
                                        const mPlan = String(m.plan_id || '').trim(), ePlan = String(planId || '').trim();
                                        if (mPlan && ePlan) return mPlan === ePlan;
                                        const mCode = (m.code || '').trim().toLowerCase(), eCode = (code || '').trim().toLowerCase();
                                        if (mCode && eCode) return mCode === eCode;
                                        const mName = (m.name || '').trim().toLowerCase(), eName = (name || '').trim().toLowerCase();
                                        if (mName && eName) return mName === eName;
                                        return true;
                                    };

                                    // Does hourly entry `e` belong to mould row `m`? Same rule as sameJob: an
                                    // entry with an order may only land on that order's row, and within one
                                    // order on the row of its own plan/mould — never on a sibling mould's row.
                                    const rowOwnsEntry = (m, e) => {
                                        if (!m || m.is_dummy || !e) return false;
                                        let eNo = (e.mould_no || '').trim();
                                        const eName = (e.mould_name || '').trim();
                                        if (!eNo && eName && nameToCode[eName]) eNo = nameToCode[eName];
                                        const mOrder = (m.order_no || '').trim().toLowerCase(), eOrder = (e.order_no || '').trim().toLowerCase();
                                        if (mOrder && eOrder) return sameJob(m, e.order_no.trim(), e.plan_id, eNo, eName);
                                        const mCode = (m.code || '').trim().toLowerCase(), mName = (m.name || '').trim().toLowerCase();
                                        if (mCode && eNo && mCode === eNo.toLowerCase()) return true;
                                        if (mName && eName && mName === eName.toLowerCase()) return true;
                                        return false;
                                    };

                                    const addMould = (mName, mNo, std, startTime, orderNo, endTime, fullDetails) => {
                                        let code = (mNo || '').trim();
                                        let name = (mName || '').trim();
                                        let order = (orderNo || '').trim();

                                        if (!code && name && nameToCode[sanitize(name)]) code = nameToCode[sanitize(name)];
                                        if (!code && order && orderToCode[sanitize(order)]) code = orderToCode[sanitize(order)];
                                        if (code && name) nameToCode[sanitize(name)] = code;

                                        // Strict Deduplication Keys
                                        // Strong Key: Order No
                                        // Weak Key: Mould Code
                                        const strongKey = order ? order.toLowerCase() : null;
                                        const weakKey = code ? code.toLowerCase() : (name ? name.toLowerCase() : null);

                                        if (!strongKey && !weakKey) return;

                                        // Deduplication Logic
                                        if (strongKey) {
                                            // STRONG ROW (Has Order)
                                            // 1. Check if we already have this Order
                                            const existingStrong = distinctMoulds.find(m => sameJob(m, order, (fullDetails || {}).plan_id, code, name));
                                            if (existingStrong) return; // Already have this Order Row

                                            // 2. RETROACTIVE CLEANUP: Did we add a "Weak" row for this same Mould earlier?
                                            // If so, REMOVE IT. The Strong Row supercedes it.
                                            if (weakKey) {
                                                const weakIdx = distinctMoulds.findIndex(m => !m.order_no && ((m.code || '').toLowerCase() === weakKey || (m.name || '').toLowerCase() === weakKey));
                                                if (weakIdx !== -1) {
                                                    distinctMoulds.splice(weakIdx, 1); // Delete the Orphan
                                                }
                                                mouldsWithStrongRows.add(weakKey); // Mark as Strong
                                            }

                                            // Proceed to add Strong Row
                                        } else {
                                            // WEAK ROW (No Order, just Mould)
                                            // 1. Check if this Mould already has a Strong Row?
                                            if (weakKey && mouldsWithStrongRows.has(weakKey)) return; // Skip Orphan, we have a Parent

                                            // 2. Check if we already have a Weak Row for this Mould?
                                            const existingWeak = distinctMoulds.find(m => !m.order_no && ((m.code || '').toLowerCase() === weakKey || (m.name || '').toLowerCase() === weakKey));
                                            if (existingWeak) return; // Already have this Mould Row
                                        }

                                        // STD pcs/hr — prefer Mould Master (std cycle × std cavity). Fall back
                                        // to the supervisor's one-time setup (its own cycle, then its recorded
                                        // pcs/hr) so STD never shows 0 when the Mould-Master cycle can't be
                                        // resolved (mould_code/name mismatch) but a valid setup exists.
                                        const d = fullDetails || {};
                                        let finalStd = 0;
                                        const _mmCt = parseFloat(d.std_cycle_time || 0);
                                        const _mmCav = parseFloat(d.std_cavity || 0);
                                        if (_mmCt > 0) finalStd = Math.round((3600 / _mmCt) * (_mmCav > 0 ? _mmCav : 1));
                                        if (!finalStd) {
                                            const _suCt = parseFloat(d.cycle_act || 0);
                                            const _suCav = parseFloat(d.act_cavity || d.cavity_act || 0);
                                            if (_suCt > 0) finalStd = Math.round((3600 / _suCt) * (_suCav > 0 ? _suCav : 1));
                                        }
                                        if (!finalStd && d.pcshr_act) finalStd = parseFloat(d.pcshr_act);
                                        if (!finalStd && std) finalStd = parseFloat(std);

                                        // STD pcs/hr from Mould Master (std cavity)
                                        // ACT pcs/hr from supervisor's one-time setup (cavity_act in std_actual)
                                        let stdCavPcsHr = 0; // STD — based on mould master std cavity
                                        let actCavPcsHr = 0; // ACT — based on supervisor's actual cavity
                                        const _ct = parseFloat(d.std_cycle_time || 0);
                                        const _stdCav = parseFloat(d.std_cavity || 0);
                                        const _actCav = parseFloat(d.act_cavity || 0);
                                        if (_ct > 0) {
                                            if (_stdCav > 0) stdCavPcsHr = Math.round((3600 / _ct) * _stdCav);
                                            if (_actCav > 0) actCavPcsHr = Math.round((3600 / _ct) * _actCav);
                                        }

                                        if (!d.article_act) {
                                            d.article_act = d.act_weight || d.std_weight || 0;
                                        }

                                        // Track First Activity Time for Sorting
                                        let activityTs = startTime ? new Date(startTime).getTime() : 9999999999999;
                                        // If no setup time, check if we passed a log entry with created_at
                                        if (d.created_at && (!startTime || activityTs > new Date(d.created_at).getTime())) {
                                            activityTs = new Date(d.created_at).getTime();
                                        }

                                        distinctMoulds.push({
                                            name: name || code, code, std: finalStd,
                                            plan_id: d.plan_id || null,
                                            stdCavPcsHr, actCavPcsHr,
                                            start_time: startTime, order_no: order, end_time: endTime,
                                            first_activity_ts: activityTs,
                                            first_slot: 99, // Default to far future
                                            details: d
                                        });
                                    };

                                    // Sources: Setups & Logs
                                    machineSetups.forEach(s => addMould(s.mould_name, s.mould_no, s.std_pcs_hr, s.created_at, s.order_no, s.end_time, s));
                                    slots.forEach((s, sIdx) => {
                                        const list = mData[s] || [];
                                        list.forEach(e => {
                                            if (e && (e.mould_name || e.mould_no || e.order_no)) {
                                                addMould(e.mould_name, e.mould_no, e.std_pcs_hr, null, e.order_no, null, e);
                                                // Find back the mould and update first_slot
                                                const m = distinctMoulds.find(mx => (mx.order_no && sameJob(mx, e.order_no, e.plan_id, e.mould_no, e.mould_name)) || (!mx.order_no && (mx.code === e.mould_no || mx.name === e.mould_name)));
                                                if (m && m.first_slot > sIdx) m.first_slot = sIdx;
                                            }
                                        });
                                    });

                                    // Sort Moulds Chronologically (By first slot appearance, then by timestamp)
                                    distinctMoulds.sort((a, b) => {
                                        if (a.first_slot !== b.first_slot) return a.first_slot - b.first_slot;
                                        return a.first_activity_ts - b.first_activity_ts;
                                    });

                                    if (distinctMoulds.length === 0) {
                                        distinctMoulds.push({ name: '', code: '', std: '', start_time: null, is_dummy: true });
                                    }

                                    // Count JC — machineJC (distinct producing jobs − 1) is computed in the
                                    // per-shift change-event block above. realMoulds is still used for rendering.
                                    const realMoulds = distinctMoulds.filter(m => !m.is_dummy);
                                    lineTotalJC += machineJC;

                                    const firstMould = distinctMoulds[0] || {};

                                    // [NEW] Plant/Line Closure Check for UI
                                    const mObj = machines.find(ma => ma.machine === machine) || {};
                                    const building = mObj.building || mObj.machine_process || '';
                                    const machineLine = mObj.line || mObj.building || mObj.machine_process || '';
                                    const closure = rowClosed.find(c => (!c.shift || c.shift === 'Both' || c.shift === rowShift) && (c.plant === building || c.plant === machineLine || c.plant === 'All'));
                                    if (closure) machineClosedBy = closure.plant === 'All' ? 'Factory' : closure.plant;

                                    // [NEW] Machine-wise JC Highlight Detection (Trigger on 1 or more Job Changes)
                                    const isHighJC = (machineJC >= 1);

                                    distinctMoulds.forEach((m, mIdx) => {
                                        const isFirstMouldInMachine = (mIdx === 0);
                                        const mouldStartTs = m.start_time ? new Date(m.start_time).getTime() : 0;
                                        const rowWeight = parseFloat(m.details?.article_act || m.details?.std_weight || 0);

                                        // Start Row

                                        let machineHtml = '';
                                        if (isFirstMouldInMachine) {
                                            let label = stripMachPfx(machine);
                                            if (mmMode) {
                                                // Machine-wise: every row is one date+shift, so label it with both.
                                                const badgeColor = (rowShift === 'Day') ? '#f59e0b' : '#6366f1';
                                                const dLbl = dprDayFmt.format(new Date(date));
                                                label += ` <span style="color:#334155; font-size:0.7rem; background:#e2e8f0; padding:1px 5px; border-radius:4px; margin-left:4px">${dLbl}</span>`;
                                                label += ` <span style="color:${badgeColor}; font-size:0.7rem; background:${badgeColor}15; padding:1px 4px; border-radius:4px; margin-left:3px">${rowShift}</span>`;
                                            } else if (shiftMode === 'Both') {
                                                const badgeColor = (rowShift === 'Day') ? '#f59e0b' : '#6366f1';
                                                label += ` <span style="color:${badgeColor}; font-size:0.7rem; background:${badgeColor}15; padding:1px 4px; border-radius:4px; margin-left:4px">${rowShift}</span>`;
                                            }
                                            
                                            // Change badges (MC / CC / JC) are injected after the shift row is
                                            // fully counted — see the CHGBADGES placeholder replacement below.
                                            machineHtml = `<div style="font-size:0.75rem; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; margin-bottom:6px; color:#64748b; display:flex; align-items:center; flex-wrap:wrap">${label}</div><!--CHGBADGES-${rowShift}-->`;
                                        }

                                        // Mould Name Display (Condensed)
                                        // Render Row Header with Extended Details
                                        const d = m.details || {};

                                         // Build JC/Client/Order HTML
                                         const dateStr = allDates.length > 1 ? `<span style="color:#64748b; font-weight:600; font-size:0.7rem">${new Date(date).toLocaleDateString('en-GB', {day:'2-digit', month:'short'})}</span> | ` : '';
                                         const ordHtml = (m.order_no && !m.is_dummy) ? `<div style="font-size:0.75rem; color:#0ea5e9; font-weight:700;">${dateStr}${m.order_no}${d.job_card_no ? ` | <span style="color:#64748b">${d.job_card_no}</span>` : ''}</div>` : '';
                                         const cliHtml = d.client_name ? `<div style="font-size:0.7rem; color:#475569; font-weight:600; margin-bottom:2px">${d.client_name}</div>` : '';

                                        const nameHtml = !m.is_dummy ? `<div style="font-size:0.85rem; font-weight:700; color:#1e293b; line-height:1.3; margin-top:2px">${m.name}</div>` : `<div style="font-size:0.8rem; color:#94a3b8">-</div>`;

                                        // Plan Qty | Bal Qty (cumulative balance from backend). Machine blinks red when plan met/exceeded (bal <= 0).
                                        const _planQ = Number(d.plan_qty || 0);
                                        const _balQ  = Number(d.balance_qty ?? _planQ);
                                        const _balDone = (!m.is_dummy && _planQ > 0 && _balQ <= 0);
                                        if (_balDone) machineBalComplete = true;
                                        // Plan Change Over: <= 20% of plan qty still left to produce (and not yet complete)
                                        if (!m.is_dummy && _planQ > 0 && _balQ > 0 && (_balQ / _planQ) <= 0.20) machinePlanNearDone = true;
                                        const planBalHtml = (!m.is_dummy && _planQ > 0)
                                            ? `<div style="font-size:0.72rem; font-weight:700; margin-top:2px">
                                                   <span style="color:#0f172a">Plan: ${_planQ.toLocaleString('en-IN')}</span>
                                                   <span style="color:#cbd5e1"> | </span>
                                                   <span class="${_balDone ? 'bal-blink' : ''}" style="color:${_balDone ? '#dc2626' : '#16a34a'}">Bal: ${_balQ.toLocaleString('en-IN')}</span>
                                               </div>`
                                            : '';

                                        let mouldDisplay = `
                                             <div style="cursor:pointer" onclick='showJobDetails(dprRef(${dprKeep({ ...d, _row_date: date, _row_shift: rowShift })}), "${m.order_no || ''}")'>
                                                 <div style="display:flex; flex-direction:column; gap:0px">
                                                     ${ordHtml}
                                                     ${cliHtml}
                                                 </div>
                                                 ${nameHtml}
                                                 ${planBalHtml}
                                             </div>
                                        `;

                                        let stdDisplay = '';
                                        if (m.is_dummy) {
                                            stdDisplay = '<div style="font-size:0.9rem; color:#94a3b8; text-align:center">-</div>';
                                        } else {
                                            const _stdVal = m.stdCavPcsHr || m.std || '-';
                                            const _actVal = m.actCavPcsHr || m.std || '-';
                                            // Compare resolved display values so color always matches what's shown
                                            const _actDiff = (Number(_actVal) > 0 && Number(_stdVal) > 0 && Number(_actVal) < Number(_stdVal));
                                            const _actColor = _actDiff ? '#dc2626' : '#16a34a';
                                            const _cavInfo = (m.details.std_cavity && m.details.act_cavity)
                                                ? `<div style="font-size:0.65rem;font-weight:700;color:#475569;line-height:1.2">${m.details.std_cavity}c / ${m.details.act_cavity}c</div>`
                                                : '';
                                            stdDisplay = `<div style="text-align:center;line-height:1.25">
                                                <div style="font-size:0.95rem;font-weight:800;color:#0f172a">${_stdVal}</div>
                                                <div style="font-size:0.6rem;color:#cbd5e1;letter-spacing:1px">───</div>
                                                <div style="font-size:0.85rem;font-weight:700;color:${_actColor}">${_actVal}</div>
                                                ${_cavInfo}
                                            </div>`;
                                        }

                                        const jcColor = (machineJC >= 2) ? '#ef4444' : '#6366f1';
                                        const cellBg = isHighJC ? ((machineJC >= 2) ? '#fef2f2' : '#f5f7ff') : 'white';
                                        const borderLeft = isHighJC && isFirstMouldInMachine ? `border-left:8px solid ${jcColor};` : '';

                                        machineRowHtml += `<tr style="${isFirstMouldInMachine ? 'border-top:2px solid #cbd5e1' : ''}">
                                                                <td ${isFirstMouldInMachine ? `data-dpr-machine="${dprEscHtml(machine)}" data-dpr-shift="${rowShift}" data-dpr-date="${date}"` : ''} style="padding:6px 8px; text-align:left; border-right:1px solid #f1f5f9; border-bottom:1px solid #e2e8f0; background:${cellBg}; ${borderLeft} position:sticky; left:0; z-index:5; vertical-align:top">${machineHtml}${mouldDisplay}<!--ROWCLEAR--></td>
                                                                <td class="dpr-std-cell" style="padding:6px 4px; text-align:center; border-right:2px solid #e2e8f0; border-bottom:1px solid #e2e8f0; background:#fff; position:sticky; left:230px; z-index:5; vertical-align:middle">${stdDisplay}</td>`;
                                        // C. Slots Iteration
                                        let activeOverrideStatus = '';
                                        let skipRemainingSlots = false;
                                        let rowQuickIds = []; // quick-action entry ids in this machine row (for superadmin row-clear)

                                        // Identify Active Mould Index for each slot to handle Transitions & Blocking Perfectly
                                        const activeMouldBySlot = Array(slots.length).fill(0);
                                        let currentActiveIdx = 0;
                                        slots.forEach((s, sIdx) => {
                                            const list = mData[s] || [];
                                            const foundMouldIdx = distinctMoulds.findIndex(m => list.some(e => rowOwnsEntry(m, e)));
                                            if (foundMouldIdx !== -1) currentActiveIdx = foundMouldIdx;
                                            activeMouldBySlot[sIdx] = currentActiveIdx;
                                        });

                                        slots.forEach((s, idx) => {
                                            if (skipRemainingSlots) return;
                                            
                                            const sEnd = getSlotEnd(s, date, rowShift);
                                            const now = new Date().getTime();
                                            const currentSlotStart = sEnd - 3600000;
                                            const isFuture = (now < currentSlotStart);
                                            if (sEnd < now && mIdx === 0 && !closure) { machineOpenSlots++; machineSlotOpen[idx]++; }
                                            let slotCountedLate = false;

                                            let bg = '#ffffff';
                                            let border = '1px solid #f1f5f9';
                                            let content = '';

                                            let slotEntries = mData[s] || [];
                                            if (isFuture) slotEntries = []; // STRICT GATE: No entries for future slots

                                            const list = Array.isArray(slotEntries) ? slotEntries : (slotEntries ? [slotEntries] : []);

                                            // Find Entries (plural)
                                            let entries = list.filter(e => rowOwnsEntry(m, e));

                                            // Fallback for First Line matching loose entries
                                            if (entries.length === 0 && isFirstMouldInMachine) {
                                                entries = list.filter(e => !e.mould_no && !e.mould_name && !e.order_no);
                                            }

                                            // 1. Detect OVERRIDES in this slot
                                            let overrideTriggeredThisSlot = false;
                                            let overrideEntryId = null; // id of the quick-action entry in this slot (for superadmin delete)
                                            let overrideEntryDt = 0;    // downtime minutes of the covering quick-action entry
                                            let overrideEntryGood = 0;  // good qty of the covering quick-action entry
                                            // Only a TRUE Quick Action (spEntry) carries forward over later empty slots.
                                            // A manual Main entry that merely carries a downtime reason shows in its OWN
                                            // slot only and must NOT paint the rest of the shift.
                                            let overrideCarriesForward = false;

                                             // Check purely special Entry Types (Quick Actions)
                                             const spEntry = list.find(e => ['Maintenance', 'MouldChange', 'MouldChangeover', 'ManPowerShortage', 'MouldMaintenance', 'NoPlan', 'MouldTrial', 'PowerCut'].includes(e.entry_type));

                                             if (spEntry) {
                                                 machineEntryTypes.add(spEntry.entry_type); // collect for View Filter
                                                 overrideEntryDt = Number(spEntry.downtime_min) || 0;
                                                 overrideEntryGood = Number(spEntry.good_qty) || 0;
                                                 if (spEntry.entry_type === 'Maintenance') activeOverrideStatus = '🏭 Machine Maintenance';
                                                 else if (spEntry.entry_type.includes('MouldChange')) activeOverrideStatus = 'Mould Changeover';
                                                 else if (spEntry.entry_type === 'ManPowerShortage') activeOverrideStatus = 'Man Power Shortage';
                                                 else if (spEntry.entry_type === 'MouldMaintenance') activeOverrideStatus = 'MOULD MAINT';
                                                 else if (spEntry.entry_type === 'NoPlan') activeOverrideStatus = 'NO PLAN';
                                                 else if (spEntry.entry_type === 'MouldTrial') activeOverrideStatus = 'MOULD TRIAL';
                                                 else if (spEntry.entry_type === 'PowerCut') activeOverrideStatus = '⚡ POWER CUT';
                                                 overrideEntryId = spEntry.id || null;
                                                 overrideTriggeredThisSlot = true;
                                                 overrideCarriesForward = true; // real Quick Action → continues over empty slots
                                             } else {
                                                // Check manually entered Main types where downtime is >= 45m and 0 production
                                                const dEntry = entries.find(e => e.entry_type === 'Main' && Number(e.downtime_min) >= 45 && Number(e.good_qty || 0) === 0);
                                                if (dEntry) {
                                                    const brk = typeof dEntry.downtime_breakup === 'string' ? {} : (dEntry.downtime_breakup || {});
                                                    overrideEntryDt = Number(dEntry.downtime_min) || 0;
                                                    overrideEntryGood = Number(dEntry.good_qty) || 0;
                                                     // NOTE: also register in machineEntryTypes so the View Filter catches
                                                     // machines whose override came via downtime_breakup on a Main entry (not a quick-action entry_type)
                                                     if (brk['1']) { activeOverrideStatus = 'Man Power Shortage'; overrideTriggeredThisSlot = true; overrideEntryId = dEntry.id || null; machineEntryTypes.add('ManPowerShortage'); }
                                                     else if (brk['2']) { activeOverrideStatus = 'Mould Changeover'; overrideTriggeredThisSlot = true; overrideEntryId = dEntry.id || null; machineEntryTypes.add('MouldChangeover'); }
                                                     else if (brk['5']) { activeOverrideStatus = '🏭 Machine Maintenance'; overrideTriggeredThisSlot = true; overrideEntryId = dEntry.id || null; machineEntryTypes.add('Maintenance'); }
                                                     else if (brk['7']) { activeOverrideStatus = 'MOULD MAINT'; overrideTriggeredThisSlot = true; overrideEntryId = dEntry.id || null; machineEntryTypes.add('MouldMaintenance'); }
                                                     else if (brk['8']) { activeOverrideStatus = '⚡ POWER CUT'; overrideTriggeredThisSlot = true; overrideEntryId = dEntry.id || null; machineEntryTypes.add('PowerCut'); }
                                                     else if (brk['11']) { activeOverrideStatus = 'MOULD TRIAL'; overrideTriggeredThisSlot = true; overrideEntryId = dEntry.id || null; machineEntryTypes.add('MouldTrial'); }
                                                     else if (brk['13']) { activeOverrideStatus = 'NO PLAN'; overrideTriggeredThisSlot = true; overrideEntryId = dEntry.id || null; machineEntryTypes.add('NoPlan'); }
                                                 }
                                             }

                                            // 2. Detect REAL PRODUCTION to reset override (MACHINE WIDE)
                                            // Strong Reset: Reset if there's any good qty, shots, or Main entry with < 45m downtime on ANY order for this machine
                                            let hasMachineProduction = list.some(e => Number(e.good_qty || 0) > 0 || Number(e.shots || 0) > 0 || (e.entry_type === 'Main' && Number(e.downtime_min || 0) < 45) || e.entry_type === 'ColourChange');
                                            // Also reset if a DIFFERENT job has any entry (manual or production) on this machine in this slot.
                                            // This stops Mould Changeover from Job 1 carrying forward into slots where Job 2 has taken over the machine.
                                            const mOrder = (m.order_no || '').trim().toLowerCase();
                                            const hasDifferentJobEntry = mOrder && list.some(e => {
                                                const eOrder = (e.order_no || '').trim().toLowerCase();
                                                return eOrder && eOrder !== mOrder;
                                            });
                                            // ALSO stop the carry when this slot has its OWN entry.
                                            // A quick action (e.g. Man Power Shortage) only "continues" over EMPTY slots.
                                            // The moment the operator records ANY entry for this machine in a later slot,
                                            // the continuation must end — even if that manual entry has 0 production —
                                            // otherwise the carried override paints over the real entry for the rest of the shift.
                                            const hasOwnEntryThisSlot = list.length > 0;
                                            if ((hasMachineProduction || hasDifferentJobEntry || hasOwnEntryThisSlot) && !overrideTriggeredThisSlot) {
                                                activeOverrideStatus = ''; // Reset for the whole machine!
                                            }

                                            // Determine time boundaries to see if slot is eligible for auto-fill
                                            // sEnd, now, isFuture are already declared at top of loop
                                            const sStart = sEnd - 3600000; 

                                            // 3. RENDER THE SLOT
                                            if (mIdx === 0 && activeOverrideStatus && (!hasMachineProduction) && (!isFuture || overrideTriggeredThisSlot)) {
                                                // If an override is active, NO real production on machine blocking it, and it's NOT a future slot, draw Box

                                                 const ovMeta = QUICK_ACTION_META[QUICK_ACTION_BY_STATUS[activeOverrideStatus]];
                                                 if (ovMeta) {
                                                     bg = ovMeta.bg; border = `1px solid ${ovMeta.bd}`;
                                                     content = `<div style="color:${ovMeta.color}; font-weight:800; font-size:0.66rem; line-height:1.15; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px; height:100%; text-align:center; letter-spacing:0.2px"><span style="width:22px; height:22px; border-radius:50%; background:#fff; border:2px solid ${ovMeta.color}; display:inline-flex; align-items:center; justify-content:center; box-shadow:0 1px 2px rgba(0,0,0,0.15)"><i class="bi ${ovMeta.icon}" style="font-size:0.78rem; line-height:1; color:${ovMeta.color}"></i></span><span style="text-transform:uppercase">${ovMeta.label}</span></div>`;
                                                 }
                                                 else { bg = '#fee2e2'; border = '1px solid #fca5a5'; content = `<div style="color:#b91c1c; font-weight:700; font-size:0.75rem; line-height:1.1; display:flex; align-items:center; justify-content:center; height:100%; text-align:center">${activeOverrideStatus}</div>`; }

                                                 // Per-cell delete (×) for this quick-action entry.
                                                 // Allowed: admin/superadmin + planner, ppc_ass_manager, ppc_manager.
                                                 if (overrideEntryId) rowQuickIds.push(overrideEntryId);
                                                 if (overrideEntryId && window.canDeleteDprEntry && window.canDeleteDprEntry()) {
                                                     content += `<button title="Delete this quick-action entry" onclick="event.stopPropagation(); deleteQuickEntry(${overrideEntryId}, this)" style="position:absolute; top:1px; right:1px; width:16px; height:16px; line-height:14px; padding:0; border:none; border-radius:50%; background:rgba(0,0,0,0.35); color:#fff; font-size:0.7rem; font-weight:800; cursor:pointer; z-index:5">×</button>`;
                                                 }

                                                 // Full-hour badge: quick-action logged for the whole hour (60 min) with 0 production
                                                 if (overrideTriggeredThisSlot && overrideEntryDt >= 60 && overrideEntryGood === 0) {
                                                     content += `<span title="Full-hour quick action: 60 min downtime, 0 production in this slot" style="position:absolute; bottom:1px; left:1px; background:#b91c1c; color:#fff; font-size:0.55rem; font-weight:800; padding:0 4px; border-radius:6px; line-height:1.45; z-index:5; pointer-events:none">⛔ 60m</span>`;
                                                 }

                                            } else if (entries.length > 0) {
                                                // Updated: Iterate all entries to show stacked visual
                                                bg = '#ffffff'; // Default to white if multiple, or override below
                                                border = '1px solid #f1f5f9';

                                                content = '<div style="display:flex; flex-direction:column; width:100%; height:100%; border-radius:4px; overflow:hidden; border:1px solid #e2e8f0">';

                                                entries.forEach((entry, idx) => {
                                                    let isLate = false;
                                                    if (entry.created_at) {
                                                        const entryTime = new Date(entry.created_at).getTime();
                                                        const slotEndTime = getSlotEnd(s, date, rowShift);
                                                        // 45 minutes = 2700000 ms. If entered after this, mark Late.
                                                        if (slotEndTime > 0 && entryTime > (slotEndTime + 2700000)) isLate = true;
                                                    }
                                                    if (isLate && !slotCountedLate && mIdx === 0) { slotCountedLate = true; machineLateSlots++; machineSlotLate[idx]++; }

                                                    // Background: yellow for late entries, green for on-time
                                                    const blockBg = isLate ? '#fef9c3' : '#dcfce7';
                                                    // Good qty: always green (late entries still flagged via yellow bg)
                                                    const qtyColor = '#15803d';

                                                    // Divider between stacked entries
                                                    const separator = (idx < entries.length - 1) ? 'border-bottom:1px solid rgba(0,0,0,0.1);' : '';

                                                    const _esc = s => String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
                                                    const colName = _esc(entry.colour || '');
                                                    const isCC = (entry.entry_type === 'ColourChange');

                                                    const lineAccess = (entry.creator_line_access || '').toLowerCase();
                                                    const isAllAccess = lineAccess === 'all' || (entry.user_name || '').toLowerCase().includes('admin');

                                                    const isAuto = (entry.remarks || '').includes('[Auto-Filled]');

                                                    // DT display: auto-filled entries show "Auto DT: Xm"; manual entries get a
                                                    // half-split cell — production info on top, a full-width bottom strip in the
                                                    // dominant reason's colours (same sign-style strip as mixed quick-action
                                                    // slots). Non-quick-action reasons get a neutral slate strip.
                                                    const dtMins = Number(entry.downtime_min || 0);
                                                    const autoDtStr  = (isAuto  && dtMins > 0) ? `Auto DT: ${Math.round(dtMins)}m` : '';
                                                    let manualDtHtml = '';
                                                    if (!isAuto && dtMins > 0) {
                                                        const dtBrk = (entry.downtime_breakup && typeof entry.downtime_breakup === 'object') ? entry.downtime_breakup : {};
                                                        let domCode = null, domVal = 0;
                                                        Object.entries(dtBrk).forEach(([code, v]) => {
                                                            const mins = Number(v) || 0;
                                                            if (mins > domVal) { domVal = mins; domCode = code; }
                                                        });
                                                        const dtTip = _esc(Object.entries(dtBrk).map(([code, v]) => `${DOWNTIME_CODES[code] || code}: ${v}m`).join(', '));
                                                        const dtMeta = domCode && QUICK_ACTION_BY_CODE[domCode] ? QUICK_ACTION_META[QUICK_ACTION_BY_CODE[domCode]] : null;
                                                        const sBg   = dtMeta ? dtMeta.bg    : '#f1f5f9';
                                                        const sBd   = dtMeta ? dtMeta.bd    : '#cbd5e1';
                                                        const sFg   = dtMeta ? dtMeta.color : '#475569';
                                                        const sIcon = dtMeta ? dtMeta.icon  : 'bi-clock-history';
                                                        const sTxt  = `${Math.round(dtMins)}m ${dtMeta ? dtMeta.code : 'DT'}`;
                                                        // Negative margins cancel the entry's 3px/4px padding so the strip runs
                                                        // edge-to-edge; margin-top:auto pins it to the bottom of the entry block
                                                        manualDtHtml = `<div title="${dtTip || (dtMeta ? dtMeta.label : 'Downtime')}" style="flex:0 0 auto; margin:auto -4px -3px -4px; display:flex; align-items:center; justify-content:center; gap:3px; background:${sBg}; border-top:1px solid ${sBd}; color:${sFg}; font-weight:800; font-size:0.62rem; line-height:1.15; padding:2px 2px; text-align:center; min-height:17px"><span style="width:14px; height:14px; border-radius:50%; background:#fff; border:1.5px solid ${sFg}; display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto"><i class="bi ${sIcon}" style="font-size:0.55rem; line-height:1; color:${sFg}"></i></span><span style="min-width:0; overflow-wrap:anywhere; white-space:normal">${sTxt}</span></div>`;
                                                    }

                                                    const ppcBadge  = isAllAccess ? `<span style="font-size:0.58rem;color:#fff;background:#6366f1;padding:1px 3px;border-radius:2px;font-weight:700">PPC</span>` : '';
                                                    const autoBadge = isAuto      ? `<span style="font-size:0.58rem;color:#fff;background:#94a3b8;padding:1px 3px;border-radius:2px;font-weight:700" title="Auto-Filled">AUTO</span>` : '';
                                                    const ccBadge   = isCC        ? `<span style="font-size:0.58rem;color:#c2410c;background:#fff7ed;border:1px solid #ffedd5;padding:1px 3px;border-radius:2px;font-weight:700">CC</span>` : '';

                                                    const timeStr = entry.created_at ? dprTimeFmt.format(new Date(entry.created_at)) : '';

                                                    const rejQty = Number(entry.reject_qty || 0);

                                                    content += `
                                                        <div onclick='showEntryDetails(dprRef(${dprKeep(entry)}))' style="cursor:pointer;flex:1;min-width:0;width:100%;background:${blockBg};${separator}padding:3px 4px;display:flex;flex-direction:column;gap:2px;transition:background 0.2s" onmouseover="this.style.filter='brightness(0.94)'" onmouseout="this.style.filter='none'">

                                                            <div style="display:flex;flex-wrap:wrap;align-items:baseline;gap:3px;line-height:1;min-width:0">
                                                                <span style="font-weight:800;font-size:0.95rem;color:#15803d;line-height:1">${entry.good_qty}</span>
                                                                ${rejQty > 0 ? `<span style="font-size:0.78rem;color:#9ca3af;font-weight:600;line-height:1">|</span><span style="font-weight:800;font-size:0.85rem;color:#dc2626;line-height:1">${rejQty}</span>` : ''}
                                                                ${qcMarkHtml(entry)}
                                                            </div>

                                                            ${timeStr ? `<div style="font-size:0.62rem;color:#64748b;font-weight:600;line-height:1">${timeStr}</div>` : ''}

                                                            ${autoDtStr ? `<div style="font-size:0.68rem;color:#be185d;font-weight:600;line-height:1">${autoDtStr}</div>` : ''}

                                                            ${colName ? `<div style="font-size:0.68rem;color:#334155;font-weight:600;line-height:1.3;overflow:hidden;max-height:3.9em;width:100%;word-break:normal;overflow-wrap:anywhere;white-space:normal" title="${colName}">${colName}</div>` : ''}

                                                            ${(ccBadge || ppcBadge || autoBadge) ? `<div style="display:flex;gap:2px;flex-wrap:wrap">${ccBadge}${ppcBadge}${autoBadge}</div>` : ''}

                                                            ${manualDtHtml}

                                                        </div>
                                                    `;
                                                });

                                                // A quick action logged in the SAME hour as production doesn't paint the
                                                // cell (production wins) — split the cell: production on top, a bottom
                                                // half-strip with the reason icon + minutes so it reads at a glance
                                                if (spEntry) {
                                                    const spKey = spEntry.entry_type.includes('MouldChange') ? 'MouldChangeover' : spEntry.entry_type;
                                                    const spMeta = QUICK_ACTION_META[spKey];
                                                    if (spMeta) {
                                                        const spDt = Math.round(Number(spEntry.downtime_min) || 0);
                                                        content += `
                                                            <div title="${spMeta.label}${spDt > 0 ? ` — ${spDt} min downtime this hour` : ''}" style="flex:0 0 auto; display:flex; align-items:center; justify-content:center; gap:3px; background:${spMeta.bg}; border-top:1px solid ${spMeta.bd}; color:${spMeta.color}; font-weight:800; font-size:0.62rem; line-height:1.15; padding:2px 2px; text-align:center; min-height:17px">
                                                                <span style="width:14px; height:14px; border-radius:50%; background:#fff; border:1.5px solid ${spMeta.color}; display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto"><i class="bi ${spMeta.icon}" style="font-size:0.55rem; line-height:1; color:${spMeta.color}"></i></span>
                                                                <span style="min-width:0; overflow-wrap:anywhere; white-space:normal">${spDt > 0 ? spDt + 'm ' : ''}${spMeta.code}</span>
                                                            </div>`;
                                                    }
                                                }
                                                content += '</div>';

                                            } else {
                                                // 3. EMPTY SLOT LOGIC
                                                let showCross = false;
                                                let isBlocked = false;
                                                
                                                const isActiveForThisSlot = (mIdx === activeMouldBySlot[idx]);

                                                if (sEnd < now) {
                                                    if (isActiveForThisSlot) {
                                                        // Show red cross for past slots with no production and no Quick Action in THIS slot.
                                                        // A carry-forward activeOverrideStatus (from an earlier slot) must not suppress the cross —
                                                        // only an actual Quick Action entry triggered IN this slot does.
                                                        if (!hasMachineProduction && !overrideTriggeredThisSlot) {
                                                            if (mouldStartTs === 0 || sEnd > (mouldStartTs + 600000)) {
                                                                showCross = true;
                                                                if (!closure) { machineMissingSlots++; machineSlotMiss[idx]++; } // count for Pending filter; closed plant hours are not missing
                                                            }
                                                        }
                                                    } else {
                                                        // Not the active mould for this slot -> Blocked
                                                        isBlocked = true;
                                                    }
                                                }

                                                if (isBlocked) {
                                                    content = ``;
                                                    // Diagonal Hatch Pattern (Crossed Lines)
                                                    bg = 'repeating-linear-gradient(45deg, #f8fafc, #f8fafc 4px, #e2e8f0 4px, #e2e8f0 5px)'; 
                                                    border = '1px solid #f1f5f9';
                                                } else if (showCross) {
                                                    content = `<i class="bi bi-x-lg" style="color:#ef4444; font-size:1.2rem; font-weight:700"></i>`;
                                                    bg = '#fee2e2';
                                                    border = '1px solid #fca5a5';
                                                } else {
                                                    content = '<span style="color:#e2e8f0; font-size:1.5rem">·</span>';
                                                }
                                            } // End of EMPTY SLOT LOGIC
                                            
                                            // [NEW] Beautiful Plant Closure Banner
                                            if (closure) {
                                                let closedTitle = 'FACTORY EXPERIENCING SHUTDOWN';
                                                if (closure.plant !== 'All') {
                                                    closedTitle = closure.plant.includes('-') ? `LINE ${closure.plant} CLOSED` : `PLANT ${closure.plant} CLOSED`;
                                                }
                                                const banner = `
                                                    <div style="display:flex; align-items:center; justify-content:center; width:100%; height:100%; padding:6px 0;">
                                                        <div style="background: linear-gradient(90deg, rgba(254,242,242,0.8), rgba(254,226,226,0.95), rgba(254,242,242,0.8)); border:1px solid #fca5a5; border-radius:12px; padding:6px 20px; display:inline-flex; align-items:center; gap:14px; box-shadow: 0 4px 6px -1px rgba(239,68,68,0.1), inset 0 1px 0 rgba(255,255,255,0.5);">
                                                            <div style="background:linear-gradient(135deg, #ef4444, #b91c1c); color:white; width:34px; height:34px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:1.1rem; box-shadow: 0 2px 4px rgba(0,0,0,0.2); border: 2px solid #fecaca;">
                                                                <i class="bi bi-lock-fill"></i>
                                                            </div>
                                                            <div style="display:flex; flex-direction:column; align-items:flex-start; line-height:1.2;">
                                                                <span style="color:#991b1b; font-weight:800; font-size:0.95rem; letter-spacing:1px; text-transform:uppercase;">${closedTitle}</span>
                                                                <span style="color:#dc2626; font-weight:600; font-size:0.75rem; text-transform:uppercase;">${closure.remarks || 'RESTRICTED'}</span>
                                                            </div>
                                                        </div>
                                                    </div>
                                                `;
                                                machineRowHtml += `<td colspan="${slots.length}" style="padding:0; background:#fffaf9; border-bottom:1px solid #e2e8f0; border-right:2px solid #e2e8f0; vertical-align:middle; height:50px;">${banner}</td>`;
                                                skipRemainingSlots = true;
                                                return; // Skip rendering remaining slot tds
                                            }

                                            machineRowHtml += `<td data-mdmachine="${dprEscHtml(machine)}" data-mdslot="${dprEscHtml(s)}" style="position:relative; padding:3px; background:${bg}; border:${border}; border-bottom:1px solid #e2e8f0; vertical-align:top; height:44px; min-width:65px">${content}</td>`;

                                            // END-OF-SLOT: a manual-entry downtime (dEntry) shows in THIS slot only.
                                            // Clear the carry so it does NOT paint the remaining empty slots — only a
                                            // real Quick Action (overrideCarriesForward) keeps continuing forward.
                                            if (overrideTriggeredThisSlot && !overrideCarriesForward) {
                                                activeOverrideStatus = '';
                                            }
                                        });

                                        // D. Summary Column
                                        let sumStd = 0, sumGood = 0, sumRej = 0, sumDt = 0, sumAutoDt = 0;
                                        let sumShots = 0; // total injection shots this row — denominator for Avg CT (KAN-65)
                                        let rowElapsedActive = 0, rowFutureActive = 0; // active slot counts for shift-end prediction
                                        let sumTonnage = 0, sumRejTonnage = 0;
                                        let rowAggRej = {};
                                        let rowAggDt = {};
                                        let minSlotIdx = 999, maxSlotIdx = -1;
                                        let hasEntries = false;

                                        // Row Setup Weight Logic ...
                                        const mCode = (m.code || '').toLowerCase(), mName = (m.name || '').toLowerCase(), mOrder = (m.order_no || '').toLowerCase();
                                        // SEARCH IN ROW SETUPS
                                        // Exact plan first — sibling moulds of one order share order_no.
                                        let matchingSetup = m.plan_id ? rowSetups.find(s => s.machine === machine && String(s.plan_id || '') === String(m.plan_id)) : null;
                                        if (!matchingSetup) matchingSetup = rowSetups.find(s => {
                                            const sOrder = (s.order_no || '').trim().toLowerCase(), sCode = (s.mould_no || '').trim().toLowerCase(), sName = (s.mould_name || '').trim().toLowerCase();
                                            if (sOrder && mOrder && sOrder === mOrder) return (sCode && mCode && sCode === mCode) || (sName && mName && sName === mName);
                                            return false;
                                        });
                                        if (!matchingSetup) matchingSetup = rowSetups.find(s => {
                                            const sCode = (s.mould_no || '').trim().toLowerCase(), sName = (s.mould_name || '').trim().toLowerCase();
                                            return (sCode && mCode && sCode === mCode) || (sName && mName && sName === mName);
                                        });
                                        let rowSetupWeight = matchingSetup ? parseFloat(matchingSetup.article_act || 0) : 0;
                                        if (rowSetupWeight >= 10) rowSetupWeight = rowSetupWeight / 1000;

                                        if (!m.is_dummy) {
                                            let sumActiveOverride = ''; // Tracker for summary
                                            slots.forEach((s, idx) => {
                                                const sEnd = getSlotEnd(s, date, rowShift);
                                                const now = new Date().getTime();
                                                const currentSlotStart = sEnd - 3600000;
                                                const isFuture = (now < currentSlotStart);

                                                let slotEntries = mData[s];
                                                if (isFuture) slotEntries = []; // STRICT GATE: No entries for future slots

                                                const list = Array.isArray(slotEntries) ? slotEntries : (slotEntries ? [slotEntries] : []);
                                                // Find Entries (plural)
                                                let entries = list.filter(e => rowOwnsEntry(m, e));
                                                if (entries.length === 0 && isFirstMouldInMachine) entries = list.filter(e => !e.mould_no && !e.mould_name && !e.order_no);

                                                 // --- FEATURE: Auto-Fill Summary Integration ---
                                                 let hasOverrideThisSlot = false;
                                                 let sumOverrideCarries = false; // only true Quick Actions carry forward
                                                 const spEntry = list.find(e => ['Maintenance', 'MouldChange', 'MouldChangeover', 'ManPowerShortage', 'MouldMaintenance', 'NoPlan', 'MouldTrial', 'PowerCut'].includes(e.entry_type));
                                                 if (spEntry) {
                                                     if (spEntry.entry_type === 'Maintenance') sumActiveOverride = '🏭 Machine Maintenance';
                                                     else if (spEntry.entry_type.includes('MouldChange')) sumActiveOverride = 'Mould Changeover';
                                                     else if (spEntry.entry_type === 'ManPowerShortage') sumActiveOverride = 'Man Power Shortage';
                                                     else if (spEntry.entry_type === 'MouldMaintenance') sumActiveOverride = 'MOULD MAINT';
                                                     else if (spEntry.entry_type === 'NoPlan') sumActiveOverride = 'NO PLAN';
                                                     else if (spEntry.entry_type === 'MouldTrial') sumActiveOverride = 'MOULD TRIAL';
                                                     else if (spEntry.entry_type === 'PowerCut') sumActiveOverride = '⚡ POWER CUT';
                                                     hasOverrideThisSlot = true;
                                                     sumOverrideCarries = true; // real Quick Action → keeps counting over empty slots
                                                 } else {
                                                    const dEntry = entries.find(e => e.entry_type === 'Main' && Number(e.downtime_min) >= 45 && Number(e.good_qty || 0) === 0);
                                                    if (dEntry) {
                                                        const brk = typeof dEntry.downtime_breakup === 'string' ? {} : (dEntry.downtime_breakup || {});                                                         if (brk['1']) { sumActiveOverride = 'Man Power Shortage'; hasOverrideThisSlot = true; }
                                                         else if (brk['2']) { sumActiveOverride = 'Mould Changeover'; hasOverrideThisSlot = true; }
                                                         else if (brk['5']) { sumActiveOverride = '🏭 Machine Maintenance'; hasOverrideThisSlot = true; }
                                                         else if (brk['7']) { sumActiveOverride = 'MOULD MAINT'; hasOverrideThisSlot = true; }
                                                         else if (brk['8']) { sumActiveOverride = '⚡ POWER CUT'; hasOverrideThisSlot = true; }
                                                         else if (brk['11']) { sumActiveOverride = 'MOULD TRIAL'; hasOverrideThisSlot = true; }
                                                         else if (brk['13']) { sumActiveOverride = 'NO PLAN'; hasOverrideThisSlot = true; }
                                                     }
                                                 }

                                                // Reset tracker on real machine-wide production
                                                let hasMachineProd = list.some(e => Number(e.good_qty || 0) > 0 || Number(e.shots || 0) > 0 || (e.entry_type === 'Main' && Number(e.downtime_min || 0) < 45) || e.entry_type === 'ColourChange');
                                                // Also reset if a different job has any entry on this machine in this slot
                                                const sumMOrder = (m.order_no || '').trim().toLowerCase();
                                                const hasDiffJobEntry = sumMOrder && list.some(e => {
                                                    const eOrder = (e.order_no || '').trim().toLowerCase();
                                                    return eOrder && eOrder !== sumMOrder;
                                                });
                                                // Stop the carry once this slot has its OWN entry (even 0-production manual entry).
                                                const sumHasOwnEntryThisSlot = list.length > 0;
                                                if ((hasMachineProd || hasDiffJobEntry || sumHasOwnEntryThisSlot) && !hasOverrideThisSlot) sumActiveOverride = '';

                                                // sEnd, now, isFuture are already declared at top of loop
                                                const sStart = sEnd - 3600000;

                                                // Accumulate Downtime if Auto-Fill is active and valid for time
                                                // Avoid double-counting: Only add for the FIRST ROW of the machine (mIdx === 0)
                                                if (mIdx === 0 && sumActiveOverride && !hasMachineProd && !hasOverrideThisSlot && !isFuture) {
                                                    sumDt += 60;
                                                    // Also add to Aggregate for the Details popup
                                                    let rCode = '5'; // Default Maint
                                                    if (sumActiveOverride === 'Man Power Shortage') rCode = '1';
                                                    else if (sumActiveOverride === 'Mould Changeover') rCode = '2';
                                                    else if (sumActiveOverride === 'MOULD MAINT') rCode = '7';
                                                    else if (sumActiveOverride === '⚡ POWER CUT') rCode = '8';
                                                    else if (sumActiveOverride === 'MOULD TRIAL') rCode = '11';
                                                    else if (sumActiveOverride === 'NO PLAN') rCode = '13';
                                                     rowAggDt[rCode] = (rowAggDt[rCode] || 0) + 60;
                                                }

                                                let isForThisMould = false;
                                                let slotShots = 0;

                                                if (entries.length > 0) {
                                                    isForThisMould = true;
                                                    hasEntries = true;
                                                    if (idx < minSlotIdx) minSlotIdx = idx;
                                                    if (idx > maxSlotIdx) maxSlotIdx = idx;

                                                    let slotDt = 0;
                                                    entries.forEach(entry => {
                                                        const gQty = parseInt(entry.good_qty) || 0;
                                                        sumGood += gQty;
                                                        sumRej += parseInt(entry.reject_qty) || 0;
                                                        
                                                        const dt = parseInt(entry.downtime_min) || 0;
                                                        slotDt += dt;

                                                        // Slot Shots Accumulation
                                                        slotShots += (parseInt(entry.shots) || 0);
                                                        sumShots += (parseInt(entry.shots) || 0); // row total → Avg CT (KAN-65)

                                                        // MC/CC change events are counted once per event in the
                                                        // per-shift block above (not per downtime hour).

                                                        let entryWeight = 0;
                                                        if (entry.plan_id) {
                                                            const exactSetup = rowSetups.find(st => String(st.plan_id) === String(entry.plan_id));
                                                            if (exactSetup) {
                                                                entryWeight = parseFloat(exactSetup.article_act || 0);
                                                                if (entryWeight >= 10) entryWeight = entryWeight / 1000;
                                                            }
                                                        }
                                                        if (!entryWeight && rowSetupWeight > 0) entryWeight = rowSetupWeight;
                                                        // Real production: if no setup/actual weight was recorded, fall back
                                                        // to the mould-master STD weight so this production is still counted
                                                        // (was previously dropped, under-counting tonnage).
                                                        if (!entryWeight) {
                                                            let _sw = parseFloat(m.details?.std_weight || 0);
                                                            if (_sw >= 10) _sw = _sw / 1000;
                                                            if (_sw > 0) entryWeight = _sw;
                                                        }

                                                        if (gQty > 0 && entryWeight > 0) sumTonnage += (gQty * entryWeight);
                                                        const eRQty = parseInt(entry.reject_qty) || 0;
                                                        if (eRQty > 0 && entryWeight > 0) sumRejTonnage += (eRQty * entryWeight);

                                                        // Aggregation for Summary Modal
                                                        if (entry.reject_breakup && typeof entry.reject_breakup === 'object') {
                                                            Object.entries(entry.reject_breakup).forEach(([r, v]) => {
                                                                if (!rowAggRej[r]) rowAggRej[r] = 0;
                                                                rowAggRej[r] += Number(v);
                                                            });
                                                        }
                                                        if (entry.downtime_breakup && typeof entry.downtime_breakup === 'object') {
                                                            Object.entries(entry.downtime_breakup).forEach(([r, v]) => {
                                                                if (!rowAggDt[r]) rowAggDt[r] = 0;
                                                                rowAggDt[r] += Number(v);
                                                            });
                                                        }
                                                    });
                                                    // Cap Downtime at 60 per slot for machine total
                                                    sumDt += Math.min(60, slotDt);

                                                    // --- Auto Downtime Calculation Per Slot ---
                                                    // "if STD PCs is 60 and user enter total shots is 30... show 30 minutes Downtime"
                                                    // Formula: 60 - ((TotalPcs * 60) / StdPcsHr)
                                                    // Used Total Pcs (Good + Rej) as per user request ("total pcs means good + reject")
                                                    const stdPcsHr = parseFloat(m.std) || 0;
                                                    let slotTotalPcs = 0;
                                                    entries.forEach(e => {
                                                        slotTotalPcs += (parseInt(e.good_qty) || 0) + (parseInt(e.reject_qty) || 0);
                                                    });

                                                    if (stdPcsHr > 0 && slotTotalPcs > 0) {
                                                        const runMin = (slotTotalPcs / stdPcsHr) * 60;
                                                        const diff = 60 - runMin;
                                                        // Only add positive downtime (if runMin < 60)
                                                        if (diff > 0) sumAutoDt += diff;
                                                    }
                                                }

                                                // Std Calc: Add if slot is active and not future/maint/compl
                                                if (isForThisMould) {
                                                    const slotEndTime = getSlotEnd(s, date, rowShift);
                                                    const slotStartTs = slotEndTime - 3600000;
                                                    const now = new Date().getTime();
                                                    const mouldEndTs = m.end_time ? new Date(m.end_time).getTime() : 0;
                                                    let isFuture = (slotStartTs > now);
                                                    let isCompleted = (mouldEndTs > 0 && mouldEndTs < slotStartTs);

                                                    const getSlotStartTs = (dVal, sVal) => getSlotEnd(sVal, dVal, rowShift) - 3600000;
                                                    const mLogs = rowMaint[machine] || [];
                                                    let hasMaint = mLogs.some(log => {
                                                        const lStart = getSlotStartTs(log.start_date, log.start_slot);
                                                        let lEnd = 9999999999999;
                                                        if (!log.is_active && log.end_date && log.end_slot) lEnd = getSlotEnd(log.end_slot, log.end_date, rowShift);
                                                        const overlapStart = Math.max(slotStartTs, lStart);
                                                        const overlapEnd = Math.min(slotEndTime, lEnd);
                                                        return (overlapEnd > overlapStart);
                                                    });

                                                    if (!isFuture && !isCompleted && !hasMaint) {
                                                        sumStd += parseFloat(m.std || 0);
                                                        rowElapsedActive++;
                                                    } else if (isFuture && !isCompleted && !hasMaint) {
                                                        rowFutureActive++; // remaining runnable hours in this shift
                                                    }
                                                }

                                                // END-OF-SLOT: a manual-entry downtime counts only for its own slot.
                                                // Clear the carry so it does NOT keep adding 60 min DT to every later
                                                // empty slot — only a real Quick Action (sumOverrideCarries) continues.
                                                if (hasOverrideThisSlot && !sumOverrideCarries) sumActiveOverride = '';
                                            });
                                        }

                                        // Efficiency — OEE (gross scheduled time) and EFF (net run time after DT)
                                        let rowEff = 0, estPcs = 0;
                                        let rowEffNet = 0, estPcsNet = 0;
                                        let runTimeMins = 0; // net run time (avail − downtime); reused for Avg CT (KAN-65)
                                        if (hasEntries && maxSlotIdx >= minSlotIdx && !m.is_dummy) {
                                            const availSlots = maxSlotIdx - minSlotIdx + 1;
                                            const availMins = availSlots * 60;
                                            runTimeMins = Math.max(0, availMins - Math.min(sumDt, availMins));
                                            const std = parseFloat(m.std) || 0;
                                            if (std > 0) {
                                                // OEE = Good / (Std × Scheduled Hours)
                                                estPcs = Math.round(std * (availMins / 60.0));
                                                if (estPcs > 0) rowEff = (sumGood / estPcs) * 100;
                                                // EFF = Good / (Std × Net Run Hours)
                                                estPcsNet = Math.round(std * (runTimeMins / 60.0));
                                                if (estPcsNet > 0) rowEffNet = (sumGood / estPcsNet) * 100;
                                            }
                                        }

                                        // Summary cell variables
                                        const totalPcs = sumGood + sumRej;
                                        // Cycle Time (KAN-65): STD from mould master; Avg CT = net run time (s) ÷ shots.
                                        // Operators often don't record the `shots` field, so fall back to deriving
                                        // shots from produced pieces ÷ cavity (each shot makes `cavity` pieces) —
                                        // otherwise Avg CT shows "-" on machines that clearly ran.
                                        const stdCt = parseFloat(m.details?.std_cycle_time || 0);
                                        const ctCav = parseFloat(m.details?.act_cavity || m.details?.std_cavity || 0);
                                        const effShots = sumShots > 0 ? sumShots : ((totalPcs > 0 && ctCav > 0) ? (totalPcs / ctCav) : 0);
                                        const avgCt = (effShots > 0 && runTimeMins > 0) ? (runTimeMins * 60) / effShots : 0;
                                        const stdWeightRaw = parseFloat(m.details?.std_weight || 0);
                                        const stdWeightKg  = stdWeightRaw >= 10 ? stdWeightRaw / 1000 : stdWeightRaw;
                                        const wtStdGrams   = stdWeightKg > 0 ? Math.round(stdWeightKg * 1000) : 0;
                                        // Wt Act: prefer actual production (good tonnage ÷ good pieces), fallback to setup entry
                                        const wtActKgPerPcs = (sumGood > 0 && sumTonnage > 0) ? (sumTonnage / sumGood) : (rowSetupWeight > 0 ? rowSetupWeight : 0);
                                        const wtActGrams   = wtActKgPerPcs > 0 ? Math.round(wtActKgPerPcs * 1000) : 0;
                                        const totKg        = sumTonnage + sumRejTonnage;

                                        // ── Shift-end prediction (qty + tonnage) ──
                                        // Rate: actual pace so far (good/elapsed active hour) when we have data,
                                        // else the mould's STD pcs/hr. Predicted qty = produced so far + rate ×
                                        // remaining runnable hours (future slots minus maintenance/completed).
                                        // Predicted kg uses the actual per-piece weight, falling back to STD weight.
                                        // Only meaningful while the shift still has runnable hours —
                                        // for finished shifts prediction would just repeat the actuals.
                                        let predQty = 0, predKg = 0;
                                        if (!m.is_dummy && rowFutureActive > 0) {
                                            const stdRate  = parseFloat(m.std) || 0;
                                            const paceRate = rowElapsedActive > 0 ? (sumGood / rowElapsedActive) : 0;
                                            const rate     = paceRate > 0 ? paceRate : stdRate;
                                            predQty = Math.round(sumGood + rate * rowFutureActive);
                                            const predWt = wtActKgPerPcs > 0 ? wtActKgPerPcs : stdWeightKg;
                                            if (predWt > 0) predKg = predQty * predWt;
                                        }

                                        // Act weight vs Std weight: lighter than STD is a material saving
                                        // (green, down arrow), heavier is overweight (red, up arrow). Both
                                        // sides are already rounded to whole grams, so "same" is an exact
                                        // integer match and sub-gram noise can't flicker the arrow.
                                        let wtActHtml = wtActGrams > 0 ? wtActGrams + 'g' : '-';
                                        if (wtStdGrams > 0 && wtActGrams > 0) {
                                            if (wtActGrams < wtStdGrams) {
                                                wtActHtml = `<span style="color:#166534;font-weight:800" title="Under STD by ${wtStdGrams - wtActGrams}g">${wtActGrams}g &#8595;</span>`;
                                            } else if (wtActGrams > wtStdGrams) {
                                                wtActHtml = `<span style="color:#dc2626;font-weight:800" title="Over STD by ${wtActGrams - wtStdGrams}g">${wtActGrams}g &#8593;</span>`;
                                            }
                                        }

                                        const effColor     = rowEffNet >= 80 ? '#166534' : rowEffNet >= 60 ? '#b45309' : '#dc2626';
                                        const oeeColor     = rowEff    >= 80 ? '#166534' : rowEff    >= 60 ? '#b45309' : '#dc2626';

                                        // Manpower: STD (mould master) vs Actual (setup man_act).
                                        // MORE than STD → red (over-manned); LESS → green (saving); equal → neutral.
                                        const stdMp = parseFloat(m.details?.std_manpower || 0);
                                        const actMp = parseFloat(m.details?.act_manpower || 0);
                                        let mpActHtml = actMp > 0 ? String(actMp) : '-';
                                        if (stdMp > 0 && actMp > 0) {
                                            if (actMp > stdMp) {
                                                mpActHtml = `<span style="color:#dc2626;font-weight:800" title="Over STD manpower by ${actMp - stdMp}">${actMp} &#8593;</span>`;
                                            } else if (actMp < stdMp) {
                                                mpActHtml = `<span style="color:#166534;font-weight:800" title="Under STD manpower by ${stdMp - actMp}">${actMp} &#8595;</span>`;
                                            }
                                        }
                                        const mpHtml = (stdMp > 0 || actMp > 0)
                                            ? `<div style="color:#475569;font-weight:600" title="Manpower — STD (mould master) vs Actual (setup)">MP: ${stdMp > 0 ? stdMp : '-'} &#8594; ${mpActHtml}</div>`
                                            : '';

                                        const summaryClickScript = `showSummaryDetails('${stripMachPfx(machine)}', '${rowShift}', '${lineName}', ${sumGood}, ${sumRej}, ${sumDt}, ${sumAutoDt}, ${Math.round(sumStd)}, '${encodeURIComponent(JSON.stringify(rowAggRej))}', '${encodeURIComponent(JSON.stringify(rowAggDt))}')`;

                                        let summaryH = !m.is_dummy ? `<div style="text-align:left;cursor:pointer;font-size:0.72rem;line-height:1.32;padding:1px 0" onclick="${summaryClickScript}"><div style="font-weight:700;color:#0369a1">Std: ${Math.round(sumStd)}</div><div style="font-weight:800;color:#166534;font-size:0.8rem">${totalPcs}<span style="font-weight:500;color:#64748b;font-size:0.68rem"> (${sumGood} + ${sumRej})</span></div>${sumDt > 0 ? `<div style="color:#db2777;font-weight:700">${(sumDt / 60).toFixed(1)} Hrs DT</div>` : ''}${sumAutoDt > 0 ? `<div style="color:#be185d;font-weight:600">Auto DT: ${Math.round(sumAutoDt)}m</div>` : ''}${mpHtml}${(wtStdGrams > 0 || wtActGrams > 0) ? `<div style="color:#64748b;font-weight:600">Wt: ${wtStdGrams > 0 ? wtStdGrams + 'g' : '-'} → ${wtActHtml}</div>` : ''}${(stdCt > 0 || avgCt > 0) ? `<div style="color:#0d9488;font-weight:600" title="Cycle Time — STD (mould master) vs Avg CT = net run time ÷ shots (shots = recorded shots, else produced pcs ÷ cavity)">CT: ${stdCt > 0 ? stdCt + 's' : '-'} → ${avgCt > 0 ? `<span style="font-weight:800;color:${stdCt > 0 && avgCt > stdCt ? '#dc2626' : '#166534'}">${avgCt.toFixed(1)}s</span>` : '-'}</div>` : ''}<div style="font-weight:700;color:#7c3aed">Tot Kg: ${totKg.toFixed(1)}</div>${predQty > 0 ? `<div style="font-weight:700;color:#0891b2" title="Predicted by shift end — produced so far + current pace (or STD rate) × remaining runnable hours">Pred: ${predQty} pcs${predKg > 0 ? ` | ${predKg.toFixed(1)} Kg` : ''}</div>` : ''}${rowEffNet > 0 ? `<div style="font-weight:700;color:${effColor}" title="EFF (Net Run Time) — Est: ${estPcsNet} pcs">EFF :- ${rowEffNet.toFixed(1)} %</div>` : ''}${rowEff > 0 ? `<div style="font-weight:700;color:${oeeColor}" title="OEE (Scheduled Time) — Est: ${estPcs} pcs">OEE :- ${rowEff.toFixed(1)} %</div>` : ''}</div>` : '<span style="color:#94a3b8">-</span>';

                                        lineTotalTonnage += sumTonnage;
                                        lineTotalRejTonnage += sumRejTonnage;
                                        lineTotalPredKg += predKg;
                                        lineTotalPredQty += predQty;
                                        lineTotalGoodPcs += sumGood;
                                        lineTotalEstPcs += estPcs;
                                        lineTotalEstPcsNet += estPcsNet;
                                        lineTotalDt += sumDt;
                                        lineTotalAutoDt += sumAutoDt; // Accumulate Auto DT
                                        machineGood += sumGood;
                                        machineEst += estPcs;
                                        machineEstNet += estPcsNet;
                                        // Planned Target @shift (Kg) = std scheduled pieces × piece weight.
                                        // Std Mould Changeover (Kg) = mould changes × (load+unload min)/60 × std rate × piece weight.
                                        lineTotalPlannedKg += estPcs * stdWeightKg;
                                        lineTotalChangeoverKg += rowShiftMC * ((loadUnloadMap[machine] || 0) / 60) * (parseFloat(m.std) || 0) * stdWeightKg;
                                        // Capacity uses the machine's best planned mould at FULL shift hours,
                                        // so planned-but-idle machines still count toward plant potential.
                                        if (!m.is_dummy) machineCapRate = Math.max(machineCapRate, (parseFloat(m.std) || 0) * stdWeightKg);

                                        const _summaryBlink = (rowEff > 0 && rowEff < 85 && !m.is_dummy) ? ' blink-alert' : '';
                                        // Maintenance chip: if this machine has an OPEN ticket, show it's under
                                        // maintenance + the remarks + "Available by" ETA the maintenance team set.
                                        let _maintChip = '';
                                        try {
                                            const _mt = (window._dprMaintByMachine || {})[String(machine)];
                                            if (_mt) {
                                                const _eta = _mt.expected_ready_date
                                                    ? `Available by ${new Date(_mt.expected_ready_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}${_mt.expected_ready_time ? ' ' + String(_mt.expected_ready_time).slice(0, 5) : ''}`
                                                    : 'ETA not set';
                                                const _rm = dprEscHtml(_mt.problem_desc || 'Under maintenance');
                                                _maintChip = `<div title="${_rm}" style="margin-bottom:5px;padding:4px 7px;border-radius:6px;background:#fdf0dc;border:1px solid #f59e0b;line-height:1.25">
                                                    <div style="font-weight:800;color:#b45309;font-size:0.66rem;text-transform:uppercase;letter-spacing:.03em">🔧 Under Maintenance</div>
                                                    <div style="color:#92400e;font-weight:600;font-size:0.66rem">${_eta}</div>
                                                </div>`;
                                            }
                                        } catch (_e) {}
                                        // Memo chip: clickable pill per open QC memo on this machine.
                                        // Purple when running Under Deviation, amber otherwise.
                                        let _memoChip = '';
                                        try {
                                            const _mos = (window._dprMemoByMachine || {})[String(machine)] || [];
                                            if (_mos.length) {
                                                _memoChip = _mos.map(mo => {
                                                    const dev = mo.status === 'DEVIATION' || mo.deviation;
                                                    const bg = dev ? '#faf5ff' : '#fffbeb', bd = dev ? '#d8b4fe' : '#fcd34d', col = dev ? '#7e22ce' : '#b45309';
                                                    const label = dev ? 'Running Under Deviation' : (mo.status === 'ACCEPTED' ? 'Memo · Accepted' : 'Memo Raised');
                                                    const tip = dprEscHtml((mo.issue_description || '').slice(0, 120));
                                                    return `<div onclick="event.stopPropagation(); window.openDprMemo(${mo.id})" title="${tip}" style="cursor:pointer;margin-bottom:5px;padding:4px 7px;border-radius:6px;background:${bg};border:1px solid ${bd};line-height:1.25">
                                                        <div style="font-weight:800;color:${col};font-size:0.66rem;text-transform:uppercase;letter-spacing:.03em">📝 ${label}</div>
                                                        <div style="color:${col};font-weight:600;font-size:0.63rem">${dprEscHtml(mo.memo_no || '')} · ${dprEscHtml(mo.created_by || '')}</div>
                                                    </div>`;
                                                }).join('');
                                            }
                                        } catch (_e) {}
                                        machineRowHtml += `<td class="${_summaryBlink}" style="background:#f0f9ff; border-left:2px solid #e2e8f0; padding:10px; vertical-align:middle; border-bottom:1px solid #e2e8f0; vertical-align:top">${_maintChip}${_memoChip}${summaryH}</td></tr>`;

                                        // Row-level "clear quick entries" button (replaces this row's placeholder).
                                        // Allowed: admin/superadmin + planner, ppc_ass_manager, ppc_manager.
                                        const _uniqQuickIds = Array.from(new Set(rowQuickIds));
                                        const _canDelQuick = !!(window.canDeleteDprEntry && window.canDeleteDprEntry());
                                        const _rowClearBtn = (_uniqQuickIds.length && _canDelQuick)
                                            ? `<button title="Delete all quick-action entries in this row" onclick="event.stopPropagation(); clearRowQuickEntries([${_uniqQuickIds.join(',')}], this)" style="display:inline-block; margin-top:6px; padding:2px 8px; border:1px solid #fca5a5; border-radius:4px; background:#fef2f2; color:#b91c1c; font-size:0.6rem; font-weight:700; cursor:pointer">🗑 Clear ${_uniqQuickIds.length} quick</button>`
                                            : '';
                                        machineRowHtml = machineRowHtml.replace('<!--ROWCLEAR-->', _rowClearBtn);
                                    }); // End distinctMoulds loop (Rows)

                                    // Machine label badge strip: show visually that this machine did a
                                    // Mould Change / Colour Change / Job Change this shift.
                                    {
                                        const hadMcQuick = machineEntryTypes.has('MouldChange') || machineEntryTypes.has('MouldChangeover');
                                        const chgBadges = [];
                                        const _chip = (bg, bd, col, icon, text, tip) =>
                                            `<span title="${tip}" style="display:inline-flex; align-items:center; gap:3px; background:${bg}; border:1px solid ${bd}; color:${col}; font-size:0.62rem; font-weight:800; padding:1px 7px; border-radius:10px; white-space:nowrap"><i class="bi ${icon}"></i>${text}</span>`;
                                        if (rowShiftMC > 0 || hadMcQuick) {
                                            chgBadges.push(_chip('#fef3c7', '#fde68a', '#b45309', 'bi-tools', `MC${rowShiftMC > 0 ? ' ×' + rowShiftMC : ''}`, 'Mould Change done on this machine'));
                                        }
                                        if (rowShiftCC > 0) {
                                            chgBadges.push(_chip('#fff7ed', '#fed7aa', '#c2410c', 'bi-palette-fill', `CC ×${rowShiftCC}`, 'Colour Change done on this machine'));
                                        }
                                        if (machineJC >= 1) {
                                            const hot = machineJC >= 2;
                                            chgBadges.push(_chip(hot ? '#fee2e2' : '#e0e7ff', hot ? '#fecaca' : '#c7d2fe', hot ? '#ef4444' : '#4f46e5', 'bi-arrow-repeat', `JC ×${machineJC}`, 'Job Change: multiple jobs ran on this machine this shift'));
                                        }
                                        machineRowHtml = machineRowHtml.replace(`<!--CHGBADGES-${rowShift}-->`,
                                            chgBadges.length ? `<div style="display:flex; gap:4px; flex-wrap:wrap; margin:0 0 5px">${chgBadges.join('')}</div>` : '');
                                    }
                                }); // End shiftsToRender loop

                                // Full-shift capacity for this machine (best planned mould × shift hours).
                                // Full-shift capacity across ALL rendered shifts (Both = 24 h, not 12 h),
                                // so Capacity is a true ceiling ≥ Planned Target.
                                lineTotalCapacityKg += machineCapRate * slots.length * shiftsToRender.length;

                                // Push to Buffer
                                let mEff = (machineEstNet > 0) ? (machineGood / machineEstNet) * 100 : 0;
                                let mOee = (machineEst > 0) ? (machineGood / machineEst) * 100 : 0;

                                // Blink is now applied per-mould on the summary cell (see _summaryBlink above)
                                // Plan-complete blink is applied to ONLY the Bal Qty value (class "bal-blink"),
                                // not the whole machine row — see planBalHtml above.

                                if (flatMode) {
                                    globalMachineBuffer.push({ html: machineRowHtml, eff: mEff, oee: mOee, name: machine, entryTypes: machineEntryTypes, hasEntries: machineGood > 0 || machineEst > 0, missingSlots: machineMissingSlots, openSlots: machineOpenSlots, lateSlots: machineLateSlots, slotOpen: machineSlotOpen, slotMiss: machineSlotMiss, slotLate: machineSlotLate, closedBy: machineClosedBy, balComplete: machineBalComplete, planNearDone: machinePlanNearDone });
                                } else {
                                    machineBuffer.push({ html: machineRowHtml, eff: mEff, oee: mOee, name: machine, entryTypes: machineEntryTypes, hasEntries: machineGood > 0 || machineEst > 0, missingSlots: machineMissingSlots, openSlots: machineOpenSlots, lateSlots: machineLateSlots, slotOpen: machineSlotOpen, slotMiss: machineSlotMiss, slotLate: machineSlotLate, closedBy: machineClosedBy, balComplete: machineBalComplete, planNearDone: machinePlanNearDone });
                                }
                            }); // End machines loop

                            // Append to Line Inner HTML (always, even in flatMode — line totals still update)
                            if (mmMode) {
                                // Machine-wise: capture this line's header (open table + tbody) once,
                                // and stash each machine's row html across passes for grouped emission.
                                if (!mmRows[lineName]) { mmRows[lineName] = {}; mmOrder.push(lineName); mmHeader[lineName] = lineInnerHtml; }
                                machineBuffer.forEach(mb => {
                                    if (!mmRows[lineName][mb.name]) mmRows[lineName][mb.name] = [];
                                    mmRows[lineName][mb.name].push(mb); // {html, meta…} per pass
                                });
                            } else {
                                lineInnerHtml += machineBuffer.map(m => m.html).join('');
                                lineInnerHtml += `</tbody></table></div></div>`;
                            }

                            // Store Totals for this line (Accumulate across dates)
                            if (!window.lineTheTonnages[lineName]) {
                                window.lineTheTonnages[lineName] = { good: 0, rej: 0, effGood: 0, effEst: 0, netEst: 0, dt: 0, autoDt: 0, cc: 0, mc: 0, jc: 0 };
                            }
                            const t = window.lineTheTonnages[lineName];
                            t.good += lineTotalTonnage;
                            t.rej += lineTotalRejTonnage;
                            t.predKg  = (t.predKg  || 0) + lineTotalPredKg;
                            t.predQty = (t.predQty || 0) + lineTotalPredQty;
                            t.plannedKg    = (t.plannedKg    || 0) + lineTotalPlannedKg;
                            t.changeoverKg = (t.changeoverKg || 0) + lineTotalChangeoverKg;
                            t.capacityKg   = (t.capacityKg   || 0) + lineTotalCapacityKg;
                            t.effGood += lineTotalGoodPcs;
                            t.effEst += lineTotalEstPcs;
                            t.netEst  = (t.netEst || 0) + lineTotalEstPcsNet;
                            t.dt += lineTotalDt;
                            t.autoDt += lineTotalAutoDt;
                            t.cc += lineTotalCC;
                            t.mc += lineTotalMC;
                            t.jc += lineTotalJC;

                            // Update Line UI for THIS line (shows cumulative for all processed dates so far)
                            const lineId = lineName.replace(/\s/g, '');
                            const updateEl = (suffix, val, fixed = 2) => {
                                const el = document.getElementById(`line-total-${suffix}-${lineId}`);
                                if (el) el.textContent = typeof val === 'number' ? val.toFixed(fixed) : val;
                            };
                            updateEl('overall', t.good + t.rej);
                            {
                                // Same waterfall as Plant total: target → − changeover → estimated → −5% → achievable
                                const lTarget = t.plannedKg || 0;
                                const lEst = Math.max(0, lTarget - (t.changeoverKg || 0));
                                const lAch = lEst * 0.95;
                                updateEl('plantarget', lTarget);
                                updateEl('planest', lEst);
                                updateEl('planach', lAch);
                                updateEl('dtloss', Math.max(0, lAch - (t.good + t.rej)));
                            }
                            updateEl('tonnage', t.good);
                            updateEl('pred', t.predKg || 0);
                            updateEl('rej', t.rej);
                            updateEl('eff',    t.effEst > 0        ? (t.effGood / t.effEst        * 100) : 0, 1); // OEE
                            updateEl('effnet', (t.netEst || 0) > 0 ? (t.effGood / (t.netEst || 0) * 100) : 0, 1); // EFF
                            updateEl('dt', t.dt / 60, 1);
                            updateEl('autodt', t.autoDt, 0);
                            updateEl('mc', t.mc, 0);
                            updateEl('cc', t.cc, 0);
                            updateEl('jc', t.jc, 0);

                            // Capture for Line Sorting (only in normal mode)
                            let calcEff = (lineTotalEstPcs > 0) ? (lineTotalGoodPcs / lineTotalEstPcs) * 100 : 0;
                            if (!flatMode && !mmMode) {
                                lineBuffer.push({
                                    html: lineInnerHtml,
                                    name: lineName,
                                    eff: calcEff
                                });
                            }
                        }); // END lineName loop

                        if (flatMode) {
                            // Apply View Filter — keep only machines matching the selected filter
                            let filteredMachineBuffer = globalMachineBuffer;
                            if (filterMode === 'AbovePlan') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.balComplete === true);
                            } else if (filterMode === 'Pending') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.missingSlots > 0);
                            } else if (filterMode === 'LowEff') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.hasEntries && m.eff < 75);
                            } else if (filterMode === 'LowOee') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.hasEntries && m.oee < 75);
                            } else if (filterMode === 'MouldChange') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.entryTypes.has('MouldChange') || m.entryTypes.has('MouldChangeover'));
                            } else if (filterMode === 'PlanChangeOver') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.planNearDone === true);
                            } else if (filterMode === 'ManPowerShortage') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.entryTypes.has('ManPowerShortage'));
                            } else if (filterMode === 'MouldMaintenance') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.entryTypes.has('MouldMaintenance'));
                            } else if (filterMode === 'PowerCut') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.entryTypes.has('PowerCut'));
                            } else if (filterMode === 'NoPlan') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.entryTypes.has('NoPlan') || !m.hasEntries);
                            } else if (filterMode === 'MachineMaintenance') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.entryTypes.has('Maintenance'));
                            } else if (filterMode === 'MouldTrial') {
                                filteredMachineBuffer = globalMachineBuffer.filter(m => m.entryTypes.has('MouldTrial'));
                            }
                            // Sort: Pending → most missing slots first; all others → lowest EFF first
                            if (filterMode === 'Pending') {
                                filteredMachineBuffer.sort((a, b) => b.missingSlots - a.missingSlots);
                            } else if (filterMode === 'LowOee') {
                                filteredMachineBuffer.sort((a, b) => a.oee - b.oee);
                            } else {
                                filteredMachineBuffer.sort((a, b) => a.eff - b.eff);
                            }
                            // Filter result count banner
                            const _filterLabels = { ShowAll: 'Show All (by EFF)', AbovePlan: '🔴 Above Plan Qty', Pending: '⚠️ Pending Entries', LowEff: 'Low EFF', LowOee: 'Low OEE', MouldChange: 'Mould Change', PlanChangeOver: 'Plan Change Over (≤20% left)', ManPowerShortage: '🚷 MP Shortage', MouldMaintenance: '🔧 Mould Maintenance', PowerCut: '⚡ Power Cut', NoPlan: '📅 No Plan', MachineMaintenance: '🛠️ Machine Maintenance', MouldTrial: '🧪 Mould Trial' };
                            const _fCount = filteredMachineBuffer.length;
                            masterHtml += `
                                <div style="display:flex; align-items:center; gap:8px; padding:8px 14px; background:#0f172a; color:#fff; border-radius:12px 12px 0 0; font-size:0.8rem; font-weight:700; letter-spacing:.3px">
                                    <i class="bi bi-funnel-fill"></i>
                                    <span>${escHtml(_filterLabels[filterMode] || filterMode)}</span>
                                    <span style="margin-left:auto; background:${_fCount ? '#3b82f6' : '#64748b'}; padding:2px 10px; border-radius:12px; font-weight:800">${_fCount} machine${_fCount === 1 ? '' : 's'}</span>
                                </div>`;
                            masterHtml += `
                                <div style="margin-bottom:24px; background:white; border:1px solid #cbd5e1; border-radius:0 0 12px 12px; overflow:hidden; box-shadow:0 4px 6px -1px rgba(0,0,0,0.05); margin-top:-1px">
                                    <div style="overflow-x:auto">
                                        <table class="dpr-grid" style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">
                                            <colgroup>
                                                <col style="width:230px">
                                                <col style="width:50px">
                                                ${slots.map(() => '<col style="width:78px">').join('')}
                                                <col style="width:172px">
                                            </colgroup>
                                            <tbody>
                                                ${filteredMachineBuffer.map(m => {
                                                    if (filterMode === 'Pending' && m.missingSlots > 0) {
                                                        const badge = `<span style="display:inline-block;margin-left:6px;background:#ef4444;color:#fff;font-size:0.65rem;font-weight:800;padding:1px 6px;border-radius:10px;vertical-align:middle;white-space:nowrap">${m.missingSlots} missing</span>`;
                                                        return m.html.replace('<!--ROWCLEAR-->', badge);
                                                    }
                                                    return m.html;
                                                }).join('')}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            `;
                        } else if (!mmMode) {
                            // Normal mode: sort lines alphabetically
                            lineBuffer.sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
                            masterHtml += lineBuffer.map(x => x.html).join('');
                        }
                        }); // END renderPasses.forEach

                        // ---- Machine-wise emission: one table per line, rows grouped by machine ----
                        // Each machine shows its rows for every date+shift together (labelled per row),
                        // e.g. M-1 04 Day, M-1 04 Night, M-1 05 Day, M-1 05 Night, then M-2, …
                        if (mmMode && mmOrder.length) {
                            const dprDeckAt = masterHtml.length; // line scorecards go above the column header
                            let dprDeckHtml = '', dprOverviewHtml = '', dprInsightsHtml = '';
                            masterHtml += mmStickyHeader;
                            const extractIdx = (str) => { const m = String(str).match(/-(\d+)$/); return m ? parseInt(m[1]) : 999999; };
                            // View Filter: a machine passes if ANY of its date/shift passes matches.
                            const passesViewFilter = (rows, machine) => {
                                if (!filterMode || filterMode === 'ShowAll') return true;
                                if (filterMode === 'Stopped') return !!(stoppedNow && stoppedNow.has(stopKey(machine)));
                                return rows.some(r => {
                                    switch (filterMode) {
                                        case 'AbovePlan': return r.balComplete === true;
                                        case 'Pending': return r.missingSlots > 0;
                                        case 'LowEff': return r.hasEntries && r.eff < 75;
                                        case 'LowOee': return r.hasEntries && r.oee < 75;
                                        case 'MouldChange': return r.entryTypes.has('MouldChange') || r.entryTypes.has('MouldChangeover');
                                        case 'PlanChangeOver': return r.planNearDone === true;
                                        case 'ManPowerShortage': return r.entryTypes.has('ManPowerShortage');
                                        case 'MouldMaintenance': return r.entryTypes.has('MouldMaintenance');
                                        case 'PowerCut': return r.entryTypes.has('PowerCut');
                                        case 'NoPlan': return r.entryTypes.has('NoPlan') || !r.hasEntries;
                                        case 'MachineMaintenance': return r.entryTypes.has('Maintenance');
                                        case 'MouldTrial': return r.entryTypes.has('MouldTrial');
                                        default: return true;
                                    }
                                });
                            };
                            const mkSearchText = (machine, rowsHtml) => (machine + ' ' + rowsHtml.replace(/<[^>]+>/g, ' '))
                                .toLowerCase().replace(/\s+/g, ' ').replace(/"/g, '').trim();

                            if (filterMode) {
                                // ── View Filter selected → flat list across ALL lines, sorted by the
                                // relevant metric (Pending: most missing first; Low OEE: lowest OEE;
                                // everything else incl. "Show All (by EFF)": lowest EFF first). This
                                // restores the original flat-sorted behaviour of the View filter.
                                const flat = [];
                                mmOrder.forEach(lineName => {
                                    Object.keys(mmRows[lineName]).forEach(machine => {
                                        const passRows = mmRows[lineName][machine];
                                        if (!passesViewFilter(passRows, machine)) return;
                                        flat.push({
                                            machine,
                                            stopMin: (stoppedNow && stoppedNow.get(stopKey(machine)) || {}).silentMin || 0,
                                            rowsHtml: passRows.map(r => r.html).join(''),
                                            eff: Math.min(...passRows.map(r => r.eff || 0)),
                                            oee: Math.min(...passRows.map(r => r.oee || 0)),
                                            missingSlots: Math.max(...passRows.map(r => r.missingSlots || 0))
                                        });
                                    });
                                });
                                if (filterMode === 'Pending') flat.sort((a, b) => b.missingSlots - a.missingSlots);
                                else if (filterMode === 'LowOee') flat.sort((a, b) => a.oee - b.oee);
                                else if (filterMode === 'Stopped') flat.sort((a, b) => b.stopMin - a.stopMin); // longest stop first
                                else flat.sort((a, b) => a.eff - b.eff);
                                mmMachineCount = flat.length;

                                const filterLabels = { ShowAll: 'Show All (by EFF)', AbovePlan: '🔴 Above Plan Qty', Pending: '⚠️ Pending Entries', LowEff: 'Low EFF', LowOee: 'Low OEE', MouldChange: 'Mould Change', PlanChangeOver: 'Plan Change Over (≤20% left)', ManPowerShortage: '🚷 MP Shortage', MouldMaintenance: '🔧 Mould Maintenance', PowerCut: '⚡ Power Cut', NoPlan: '📅 No Plan', MachineMaintenance: '🛠️ Machine Maintenance', MouldTrial: '🧪 Mould Trial', Stopped: stoppedLabel };
                                let tbodies = '';
                                flat.forEach(f => { tbodies += `<tbody class="mm-machine" data-search="${mkSearchText(f.machine, f.rowsHtml)}">${f.rowsHtml}</tbody>`; });
                                const colgroup = `<colgroup><col style="width:230px"><col style="width:50px">${Array(12).fill('<col style="width:78px">').join('')}<col style="width:172px"></colgroup>`;
                                masterHtml += `<div class="dpr-line-card"><div style="margin-bottom:24px; background:white; border:1px solid #cbd5e1; border-radius:0 0 12px 12px; overflow:hidden; box-shadow:0 4px 6px -1px rgba(0,0,0,0.05); margin-top:-1px">
                                    <div style="display:flex; align-items:center; gap:8px; padding:8px 14px; background:#0f172a; color:#fff; font-size:0.8rem; font-weight:700; letter-spacing:.3px"><i class="bi bi-funnel-fill"></i><span>${filterLabels[filterMode] || filterMode}</span><span style="margin-left:auto; background:${flat.length ? '#3b82f6' : '#64748b'}; padding:2px 10px; border-radius:12px; font-weight:800">${flat.length} machine${flat.length === 1 ? '' : 's'}</span></div>
                                    <div style="overflow-x:auto"><table class="dpr-grid" style="width:100%; border-collapse:separate; border-spacing:0; font-size:0.8rem; text-align:center; table-layout:fixed">${colgroup}<tbody></tbody>${tbodies}</table></div></div></div>`;
                            } else {
                                // No View Filter → grouped machine-wise (one table per line).
                                const lineStats = [];
                                const dprClosedLines = dprGetClosedLines(); // lines start open; the set holds the ones the user closed
                                // Scorecard numbers for one line, from the per-machine counters above.
                                const dprLineStats = (lineName, rowsByMachine) => {
                                    let open = 0, missing = 0, late = 0, machinesN = 0, closedN = 0;
                                    const closedBy = new Set();
                                    const hOpen = new Array(12).fill(0), hMiss = new Array(12).fill(0), hLate = new Array(12).fill(0);
                                    const machineList = [];
                                    Object.entries(rowsByMachine).forEach(([machine, passRows]) => {
                                        machinesN++;
                                        let mMiss = 0, mLate = 0, mClosed = '';
                                        const mMissHours = new Set();
                                        passRows.forEach(r => {
                                            open += r.openSlots || 0; missing += r.missingSlots || 0; late += r.lateSlots || 0;
                                            mMiss += r.missingSlots || 0; mLate += r.lateSlots || 0; if (r.closedBy) mClosed = r.closedBy;
                                            (r.slotOpen || []).forEach((v, i) => { hOpen[i] += v; hMiss[i] += (r.slotMiss || [])[i] || 0; hLate[i] += (r.slotLate || [])[i] || 0; if ((r.slotMiss || [])[i]) mMissHours.add(i); });
                                        });
                                        if (mClosed) closedN++, closedBy.add(mClosed);
                                        machineList.push({ machine, lineName, missing: mMiss, late: mLate, closed: mClosed, missHours: Array.from(mMissHours).sort((a, b) => a - b).map(i => window.DPR_HOUR_SLOTS[i]) });
                                    });
                                    const t = (window.lineTheTonnages || {})[lineName] || {};
                                    const eff = (t.netEst || 0) > 0 ? (t.effGood / t.netEst * 100) : null;
                                    const filledPct = open > 0 ? Math.max(0, Math.round((open - missing) / open * 100)) : null;
                                    return { lineName, machinesN, open, missing, late, eff, filledPct, sup: dprLineSupervisor[lineName] || '',
                                        plantOff: machinesN > 0 && closedN === machinesN, offLabel: Array.from(closedBy).join(', '), closedN,
                                        slots: window.DPR_HOUR_SLOTS, hOpen, hMiss, hLate, machineList, goodKg: t.good || 0, rejKg: t.rej || 0, targetKg: t.plannedKg || 0, dtHrs: t.dt || 0 };
                                };
                                mmOrder.sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
                                mmOrder.forEach(lineName => {
                                    // Close the header's auto-opened (empty) tbody, then give each machine its
                                    // OWN tbody carrying searchable text (machine + its moulds/orders/clients).
                                    let html = mmHeader[lineName] + '</tbody>';
                                    const machs = Object.keys(mmRows[lineName]).sort((a, b) => {
                                        const ia = extractIdx(a), ib = extractIdx(b);
                                        if (ia !== ib && ia !== 999999 && ib !== 999999) return ia - ib;
                                        return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
                                    });
                                    machs.forEach(machine => {
                                        const passRows = mmRows[lineName][machine];
                                        mmMachineCount++;
                                        const rowsHtml = passRows.map(r => r.html).join('');
                                        html += `<tbody class="mm-machine" data-machine="${dprEscHtml(machine)}" data-search="${mkSearchText(machine, rowsHtml)}">${rowsHtml}</tbody>`;
                                    });
                                    html += `</table></div></div>`;
                                    const lineStat = dprLineStats(lineName, mmRows[lineName]);
                                    lineStats.push(lineStat);
                                    masterHtml += `<div class="dpr-line-card${dprClosedLines.has(lineName) ? ' is-collapsed' : ''}" data-line="${dprEscHtml(lineName)}"><button type="button" class="dpr-line-headbar"><i class="bi bi-chevron-down"></i><b>${dprEscHtml(lineName)}</b>${lineStat.plantOff ? `<span class="dpr-off-chip"><i class="bi bi-lock-fill"></i> Plant OFF</span>` : `<span class="dpr-lh-pct dpr-tone-${dprTone(lineStat.filledPct)}">${lineStat.filledPct == null ? '—' : lineStat.filledPct + '%'}</span>`}<span>${lineStat.missing} missing · ${lineStat.late} late${lineStat.sup ? ' · Sup. ' + dprEscHtml(lineStat.sup) : ''}</span>${dprHourStrip(lineStat.hOpen, lineStat.hMiss, lineStat.hLate, false, lineStat.plantOff)}</button>${html}</div>`;
                                });
                                const dprDeck = dprRenderLineDeck(lineStats);
                                dprDeckHtml = dprDeck.deck;
                                dprOverviewHtml = dprDeck.overview;
                                dprInsightsHtml = dprDeck.insights;
                            }
                            if (dprDeckHtml) masterHtml = masterHtml.slice(0, dprDeckAt) + dprInsightsHtml + dprDeckHtml + masterHtml.slice(dprDeckAt);
                            if (dprOverviewHtml) masterHtml = dprOverviewHtml + masterHtml; // score, then Plant total, then the folded sections
                        }

                        // ---- ENTRIES COUNT: Standalone calculation from raw API data ----
                        // Runs outside the rendering loop so it is never skipped or double-counted.
                        {
                            const _now = Date.now();
                            const _slots = ['07-08','08-09','09-10','10-11','11-12','12-01','01-02','02-03','03-04','04-05','05-06','06-07'];
                            const _shiftsForCount = (shiftMode === 'Both') ? ['Day','Night'] : [shiftMode];
                            // Slot end-hour tables (local browser time)
                            // Day shift 07:00-19:00, Night shift 19:00-07:00
                            const _dayEnd  = {'07-08':8,'08-09':9,'09-10':10,'10-11':11,'11-12':12,'12-01':13,'01-02':14,'02-03':15,'03-04':16,'04-05':17,'05-06':18,'06-07':19};
                            const _nightEnd = {'07-08':20,'08-09':21,'09-10':22,'10-11':23,'11-12':0,'12-01':1,'01-02':2,'02-03':3,'03-04':4,'04-05':5,'05-06':6,'06-07':7};
                            const _nightNextDay = new Set(['11-12','12-01','01-02','02-03','03-04','04-05','05-06','06-07']);
                            // All allowed machines (factory-filtered)
                            const _allMachines = (machines || []).map(m => m.machine).filter(m => allowedMachines.has(m));

                            // Quick-action detection — mirror the cell renderer so the count
                            // includes quick-action entries AND the slots they visually cover.
                            const _QUICK_TYPES = ['Maintenance','MouldChange','MouldChangeover','ManPowerShortage','MouldMaintenance','NoPlan','MouldTrial','PowerCut'];
                            const _QUICK_CODES = ['1','2','5','7','8','11','13'];
                            const _hasQuickCode = (e) => {
                                const brk = (e && e.downtime_breakup && typeof e.downtime_breakup === 'object') ? e.downtime_breakup : {};
                                return _QUICK_CODES.some(c => brk[c]);
                            };

                            _shiftsForCount.forEach(_shift => {
                                const _dmap = (_shift === 'Day') ? dayDatesMap : nightDatesMap;
                                allDates.forEach(_date => {
                                    const _entries = ((_dmap[_date] || {}).entries) || {};
                                    _allMachines.forEach(_machine => {
                                        const _raw = _entries[_machine] || {};
                                        // Normalise slot keys (strip "Day|" / "Night|" prefix)
                                        const _clean = {};
                                        Object.keys(_raw).forEach(k => {
                                            const ck = k.includes('|') ? k.split('|').pop() : k;
                                            if (!_clean[ck]) _clean[ck] = [];
                                            const v = _raw[k];
                                            _clean[ck] = _clean[ck].concat(Array.isArray(v) ? v : (v ? [v] : []));
                                        });
                                        // Carry quick-action override coverage across slots, in slot order,
                                        // exactly like the cell renderer (activeOverrideStatus is machine-wide).
                                        let _activeOverride = false;
                                        _slots.forEach(_slot => {
                                            const _list = (_clean[_slot] || []).filter(Boolean);
                                            // Update override coverage from THIS slot's entries
                                            const _sp = _list.find(e => _QUICK_TYPES.includes(e.entry_type));
                                            const _dn = _list.find(e => e.entry_type === 'Main' && Number(e.downtime_min) >= 45 && Number(e.good_qty || 0) === 0 && _hasQuickCode(e));
                                            const _trigger = !!(_sp || _dn);
                                            const _hasProd = _list.some(e => Number(e.good_qty || 0) > 0 || Number(e.shots || 0) > 0 || (e.entry_type === 'Main' && Number(e.downtime_min || 0) < 45) || e.entry_type === 'ColourChange');
                                            if (_trigger) _activeOverride = true;
                                            else if (_hasProd) _activeOverride = false;

                                            // Compute slot start timestamp in LOCAL time
                                            const endH = (_shift === 'Day') ? _dayEnd[_slot] : _nightEnd[_slot];
                                            const addDay = (_shift === 'Night' && _nightNextDay.has(_slot)) ? 1 : 0;
                                            const _d = new Date(_date);
                                            _d.setHours(endH, 0, 0, 0);
                                            if (addDay) _d.setDate(_d.getDate() + addDay);
                                            const sStart = _d.getTime() - 3600000;
                                            if (_now >= sStart) { // slot has opened
                                                grandTotalOpenSlots++;
                                                // Filled if it has a real entry OR is covered by an active quick-action override
                                                if (_list.length > 0 || _activeOverride) grandTotalFilledSlots++;
                                            }
                                        });
                                    });
                                });
                            });
                        }

                        if (!masterHtml) {
                            masterHtml = '<div style="padding:60px; text-align:center; color:#94a3b8; background:white; border-radius:8px; border:1px dashed #cbd5e1">No Active Machines Found.</div>';
                        }

                        container.innerHTML = masterHtml;
                        // Stopped filter: tag each machine with how long it has been stopped and why.
                        if (stoppedNow && stoppedNow.size) {
                            container.querySelectorAll('td[data-dpr-machine]').forEach(td => {
                                const s = stoppedNow.get(stopKey(td.getAttribute('data-dpr-machine')));
                                if (!s || td.querySelector('.dpr-stop-badge')) return;
                                const dur = s.silentHrs >= 1 ? `${s.silentHrs}h` : `${s.silentMin || 0}m`;
                                td.insertAdjacentHTML('beforeend', `<div class="dpr-stop-badge" style="margin-top:4px; display:inline-block; background:#fef2f2; color:#b91c1c; border:1px solid #fca5a5; border-radius:8px; padding:1px 7px; font-size:0.68rem; font-weight:800; white-space:normal">⛔ Stopped ${dur} · ${dprEscHtml(s.reason || '-')}</div>`);
                            });
                        }
                        // Total machines shown after View/Line filters (before Search narrows).
                        window._dprMachineCount = mmMachineCount;
                        // Re-apply the active search filter to the fresh DOM (also sets the count badge).
                        try { if (window.applyDprSearch) window.applyDprSearch(); } catch(_) {}

                        // ---- KAN-68: Freeze ONLY the date banner + hour-slot header ----
                        // Per request, the filter and plant-total bars now scroll away (position
                        // set to relative above). Only two bars stay frozen: the date banner sticks
                        // to the very top (top:0) and the hour-slot header stacks directly below it.
                        // Measure the banner height so the header sits flush under it at any width.
                        const adjustDprStickyOffsets = () => {
                            const banners  = container.querySelectorAll('.dpr-date-banner');
                            const headers  = container.querySelectorAll('.date-section-header');
                            banners.forEach(b => { b.style.top = '0px'; });
                            const bannerH  = banners.length ? banners[0].offsetHeight : 0;
                            headers.forEach(h => { h.style.top = bannerH + 'px'; });
                        };
                        adjustDprStickyOffsets();
                        // Re-measure after layout/fonts settle and whenever the viewport changes
                        // (the plant-total flex row wraps to a taller height on narrow screens).
                        requestAnimationFrame(adjustDprStickyOffsets);
                        if (window._dprStickyResizeHandler) window.removeEventListener('resize', window._dprStickyResizeHandler);
                        window._dprStickyResizeHandler = adjustDprStickyOffsets;
                        window.addEventListener('resize', window._dprStickyResizeHandler);

                        // ---- STALE MACHINE ALERT: no production entry in the last 3 elapsed hours ----
                        // Standalone pass over the raw data maps (mirrors the entries-count walk above),
                        // evaluated ONLY for the current DPR date + currently running shift — historical
                        // views render normally without alerts.
                        try {
                            const _now2 = new Date();
                            const _h = _now2.getHours();
                            const curShift = (_h >= 7 && _h < 19) ? 'Day' : 'Night';
                            const _dprDay = new Date(_now2);
                            if (curShift === 'Night' && _h < 7) _dprDay.setDate(_dprDay.getDate() - 1); // after midnight → night shift belongs to yesterday's DPR date
                            const curDateStr = `${_dprDay.getFullYear()}-${String(_dprDay.getMonth() + 1).padStart(2, '0')}-${String(_dprDay.getDate()).padStart(2, '0')}`;

                            const shiftVisible = (shiftMode === 'Both') || (shiftMode === curShift);
                            const staleMachines = [];

                            if (shiftVisible && allDates.includes(curDateStr)) {
                                const _slots2 = ['07-08','08-09','09-10','10-11','11-12','12-01','01-02','02-03','03-04','04-05','05-06','06-07'];
                                const _dayEnd2  = {'07-08':8,'08-09':9,'09-10':10,'10-11':11,'11-12':12,'12-01':13,'01-02':14,'02-03':15,'03-04':16,'04-05':17,'05-06':18,'06-07':19};
                                const _nightEnd2 = {'07-08':20,'08-09':21,'09-10':22,'10-11':23,'11-12':0,'12-01':1,'01-02':2,'02-03':3,'03-04':4,'04-05':5,'05-06':6,'06-07':7};
                                const _nightNext2 = new Set(['11-12','12-01','01-02','02-03','03-04','04-05','05-06','06-07']);
                                const _QUICK_TYPES2 = ['Maintenance','MouldChange','MouldChangeover','ManPowerShortage','MouldMaintenance','NoPlan','MouldTrial','PowerCut'];
                                const _QUICK_CODES2 = ['1','2','5','7','8','11','13'];
                                const _hasQuick2 = (e) => {
                                    const brk = (e && e.downtime_breakup && typeof e.downtime_breakup === 'object') ? e.downtime_breakup : {};
                                    return _QUICK_CODES2.some(c => brk[c]);
                                };

                                const _dmap = (curShift === 'Day') ? dayDatesMap : nightDatesMap;
                                const _entriesByMachine = ((_dmap[curDateStr] || {}).entries) || {};
                                const _closedRecs = ((curShift === 'Day') ? dayClosed : nightClosed)
                                    .filter(c => (c.dpr_date_str || c.dpr_date || '').startsWith(curDateStr));

                                (machines || []).filter(m => allowedMachines.has(m.machine)).forEach(mObj => {
                                    const machine = mObj.machine;
                                    const plant = mObj.building || mObj.machine_process || '';
                                    const mLine = mObj.line || mObj.building || mObj.machine_process || '';
                                    if (_closedRecs.some(c => c.plant === 'All' || c.plant === plant || c.plant === mLine)) return; // plant closed → not stale

                                    const _raw = _entriesByMachine[machine] || {};
                                    const _clean = {};
                                    Object.keys(_raw).forEach(k => {
                                        const ck = k.includes('|') ? k.split('|').pop() : k;
                                        if (!_clean[ck]) _clean[ck] = [];
                                        const v = _raw[k];
                                        _clean[ck] = _clean[ck].concat(Array.isArray(v) ? v : (v ? [v] : []));
                                    });

                                    let _override = false;
                                    let anyEntryEver = false;
                                    let lastCoveredEnd = 0;
                                    const pastSlotCovered = []; // {slot, covered, end} for fully elapsed slots
                                    const colourAgg = {};       // colour → { good, rej }

                                    _slots2.forEach(_slot => {
                                        const _list = (_clean[_slot] || []).filter(Boolean);
                                        const _sp = _list.find(e => _QUICK_TYPES2.includes(e.entry_type));
                                        const _dn = _list.find(e => e.entry_type === 'Main' && Number(e.downtime_min) >= 45 && Number(e.good_qty || 0) === 0 && _hasQuick2(e));
                                        const _hasProd = _list.some(e => Number(e.good_qty || 0) > 0 || Number(e.shots || 0) > 0 || (e.entry_type === 'Main' && Number(e.downtime_min || 0) < 45) || e.entry_type === 'ColourChange');
                                        if (_sp || _dn) _override = true;
                                        else if (_hasProd || _list.length > 0) _override = false;

                                        _list.forEach(e => {
                                            const col = String(e.colour || '').trim();
                                            if (!col) return;
                                            if (!colourAgg[col]) colourAgg[col] = { good: 0, rej: 0 };
                                            colourAgg[col].good += Number(e.good_qty || 0);
                                            colourAgg[col].rej += Number(e.reject_qty || 0);
                                        });

                                        const endH = (curShift === 'Day') ? _dayEnd2[_slot] : _nightEnd2[_slot];
                                        const addDay = (curShift === 'Night' && _nightNext2.has(_slot)) ? 1 : 0;
                                        const _d = new Date(curDateStr + 'T00:00:00');
                                        _d.setHours(endH, 0, 0, 0);
                                        if (addDay) _d.setDate(_d.getDate() + addDay);
                                        const sEnd = _d.getTime();

                                        if (sEnd <= _now2.getTime()) { // fully elapsed slot
                                            const covered = _list.length > 0 || _override;
                                            pastSlotCovered.push({ slot: _slot, covered, end: sEnd });
                                            if (covered) lastCoveredEnd = sEnd;
                                        }
                                        if (_list.length > 0) anyEntryEver = true;
                                    });

                                    // Stale = at least 3 elapsed slots AND the last 3 are all uncovered.
                                    // Machines with no entries at ALL this shift are skipped only if they also
                                    // had no earlier activity (idle/no-plan machines would spam the alert).
                                    if (pastSlotCovered.length >= 3) {
                                        const last3 = pastSlotCovered.slice(-3);
                                        if (last3.every(p => !p.covered) && anyEntryEver) {
                                            const silentSince = lastCoveredEnd || pastSlotCovered[0].end - 3600000;
                                            const silentHrs = Math.max(1, Math.round((_now2.getTime() - silentSince) / 3600000));
                                            staleMachines.push({ machine, shift: curShift, date: curDateStr, silentHrs, colours: colourAgg, missing: last3.map(p => p.slot) });
                                        }
                                    }
                                });
                            }

                            window.__dprStaleMachines = staleMachines;
                            // Keep the per-row highlight/badge for stale (no-entry) machines,
                            // but suppress its own banner — the single top banner is now the
                            // ">1h no-production, with reason (+carryover)" alert.
                            renderStaleMachineAlerts(container, staleMachines, { noBanner: true });
                            dprRenderStoppedBanner(container);
                        } catch (staleErr) {
                            console.warn('Stale-machine alert failed (non-fatal):', staleErr);
                        }

                        // --- DYNAMIC STICKY HEADER CALCULATION ---
                        // "Make It Perfect": Ensure elements stack precisely based on their real rendered height.
                        const recalcSticky = () => {
                            const filterEl = document.getElementById('sticky-dpr-filter');
                            const totalEl = document.getElementById('sticky-plant-total');
                            const globalHeader = document.getElementById('sticky-global-header');

                            if (filterEl && totalEl && globalHeader) {
                                // 1. Filter Height
                                const filterHeight = filterEl.getBoundingClientRect().height;

                                // 2. Position Plant Total
                                totalEl.style.top = filterHeight + 'px';

                                // 3. Position Global Header (below Plant Total)
                                const totalHeight = totalEl.getBoundingClientRect().height;
                                const headerTop = filterHeight + totalHeight;
                                globalHeader.style.top = headerTop + 'px';
                            }
                        };

                        // Run immediately after render
                        // Use requestAnimationFrame to ensure layout is computed
                        requestAnimationFrame(recalcSticky);
                        // Double tap to be safe against image loads/font shifts
                        setTimeout(recalcSticky, 100);

                        // Optional: Update on resize (Debounced ideally, but simple replace is fine for this context)
                        window.addEventListener('resize', recalcSticky);

                        // UPDATE TOTALS (Lines + Grand Total)
                        if (window.lineTheTonnages) {
                            let grandTotal = 0;
                            let grandTotalRej = 0;
                            let grandTotalGoodPcs = 0;
                            let grandTotalEstPcs = 0;
                            let grandTotalNetPcs  = 0;
                            let grandTotalPredKg  = 0;
                            let grandTotalPlannedKg = 0, grandTotalChangeoverKg = 0, grandTotalCapacityKg = 0;

                            Object.entries(window.lineTheTonnages).forEach(([name, data]) => {
                                const goodVal = (typeof data === 'number') ? data : (data.good || 0);
                                const rejVal = (data.rej || 0);
                                const eGood = (data.effGood || 0);
                                const eEst = (data.effEst || 0);
                                const eNet  = (data.netEst  || 0);

                                const elId = `line-total-tonnage-${name.replace(/\s/g, '')}`;
                                const el = document.getElementById(elId);
                                if (el) el.textContent = goodVal.toFixed(2);

                                const elOverallId = `line-total-overall-${name.replace(/\s/g, '')}`;
                                const elOverall = document.getElementById(elOverallId);
                                if (elOverall) elOverall.textContent = (goodVal + rejVal).toFixed(2);

                                const elRejId = `line-total-rej-${name.replace(/\s/g, '')}`;
                                const elRej = document.getElementById(elRejId);
                                if (elRej) elRej.textContent = rejVal.toFixed(2);

                                // OEE (scheduled time) — shown in line-total-eff span (label changed to "OEE")
                                const lineOee = (eEst > 0) ? ((eGood / eEst) * 100) : 0;
                                const elEffId = `line-total-eff-${name.replace(/\s/g, '')}`;
                                const elEff = document.getElementById(elEffId);
                                if (elEff) elEff.textContent = lineOee.toFixed(1);

                                // EFF (net run time = scheduled − downtime)
                                const lineEffNet = (eNet > 0) ? ((eGood / eNet) * 100) : 0;
                                const elEffNetId = `line-total-effnet-${name.replace(/\s/g, '')}`;
                                const elEffNet = document.getElementById(elEffNetId);
                                if (elEffNet) elEffNet.textContent = lineEffNet.toFixed(1);

                                grandTotalNetPcs += eNet;

                                const dtVal = (data.dt || 0);
                                const elDtId = `line-total-dt-${name.replace(/\s/g, '')}`;
                                const elDt = document.getElementById(elDtId);
                                if (elDt) elDt.textContent = (dtVal / 60).toFixed(1);

                                const elAutoDtId = `line-total-autodt-${name.replace(/\s/g, '')}`;
                                const elAutoDt = document.getElementById(elAutoDtId);
                                if (elAutoDt) elAutoDt.textContent = (data.autoDt || 0).toFixed(0); // Show minutes

                                // Update Line Counters
                                const elCC = document.getElementById(`line-total-cc-${name.replace(/\s/g, '')}`);
                                if (elCC) elCC.textContent = data.cc || 0;
                                const elMC = document.getElementById(`line-total-mc-${name.replace(/\s/g, '')}`);
                                if (elMC) elMC.textContent = data.mc || 0;
                                const elJC = document.getElementById(`line-total-jc-${name.replace(/\s/g, '')}`);
                                if (elJC) elJC.textContent = data.jc || 0;

                                // Predicted tonnage (shift-end) per line
                                const elPred = document.getElementById(`line-total-pred-${name.replace(/\s/g, '')}`);
                                if (elPred) elPred.textContent = (data.predKg || 0).toFixed(2);
                                {
                                    // Line waterfall, same formulas as Plant total (set here: the tiles exist only after render)
                                    const lid = name.replace(/\s/g, '');
                                    const lTarget = data.plannedKg || 0;
                                    const lEst = Math.max(0, lTarget - (data.changeoverKg || 0));
                                    const lAch = lEst * 0.95;
                                    const put = (sfx, v) => { const el = document.getElementById(`line-total-${sfx}-${lid}`); if (el) el.textContent = v.toFixed(2); };
                                    put('plantarget', lTarget); put('planest', lEst); put('planach', lAch);
                                    put('dtloss', Math.max(0, lAch - ((data.good || 0) + (data.rej || 0))));
                                }

                                grandTotal += goodVal;
                                grandTotalRej += rejVal;
                                grandTotalGoodPcs += eGood;
                                grandTotalEstPcs += eEst;
                                grandTotalPredKg += (data.predKg || 0);
                                grandTotalPlannedKg += (data.plannedKg || 0);
                                grandTotalChangeoverKg += (data.changeoverKg || 0);
                                grandTotalCapacityKg += (data.capacityKg || 0);
                            });

                            // Planned Target @shift → − Std Mould Changeover → Planned Estimated → −5% → Planned Achievable Target
                            const plannedTargetKg    = grandTotalPlannedKg;
                            const plannedEstimatedKg = Math.max(0, plannedTargetKg - grandTotalChangeoverKg);
                            const plannedAchievableKg = plannedEstimatedKg * 0.95;
                            const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
                            setTxt('grand-total-capacity',   grandTotalCapacityKg.toFixed(2));
                            setTxt('grand-total-plantarget', plannedTargetKg.toFixed(2));
                            setTxt('grand-total-planest',    plannedEstimatedKg.toFixed(2));
                            setTxt('grand-total-planach',    plannedAchievableKg.toFixed(2));

                            const gtOverallEl = document.getElementById('grand-total-overall');
                            if (gtOverallEl) gtOverallEl.textContent = (grandTotal + grandTotalRej).toFixed(2);

                            // Downtime Loss = Planned Achievable − Gross (residual of the waterfall)
                            const _grossKg = grandTotal + grandTotalRej;
                            setTxt('grand-total-dtloss', Math.max(0, plannedAchievableKg - _grossKg).toFixed(2));

                            const gtEl = document.getElementById('grand-total-tonnage');
                            if (gtEl) gtEl.textContent = grandTotal.toFixed(2);

                            const gtRejEl = document.getElementById('grand-total-rej');
                            if (gtRejEl) gtRejEl.textContent = grandTotalRej.toFixed(2);

                            const gtPredEl = document.getElementById('grand-total-pred');
                            if (gtPredEl) gtPredEl.textContent = grandTotalPredKg.toFixed(2);

                            // Counters Update
                            let gCC = 0, gMC = 0, gJC = 0;
                            Object.values(window.lineTheTonnages).forEach(d => {
                                gCC += (d.cc || 0); gMC += (d.mc || 0); gJC += (d.jc || 0);
                            });
                            document.getElementById('grand-total-cc').textContent = gCC;
                            document.getElementById('grand-total-mc').textContent = gMC;
                            document.getElementById('grand-total-jc').textContent = gJC;

                            // Counter Update Done.

                            // Overall OEE (scheduled time)
                            const gtEffEl = document.getElementById('grand-total-eff');
                            if (gtEffEl) {
                                const gOee = (grandTotalEstPcs > 0) ? ((grandTotalGoodPcs / grandTotalEstPcs) * 100) : 0;
                                gtEffEl.textContent = gOee.toFixed(1);
                            }

                            // Overall EFF (net run time)
                            const gtEffNetEl = document.getElementById('grand-total-effnet');
                            if (gtEffNetEl) {
                                const gEffNet = (grandTotalNetPcs > 0) ? ((grandTotalGoodPcs / grandTotalNetPcs) * 100) : 0;
                                gtEffNetEl.textContent = gEffNet.toFixed(1);
                            }

                            if (window.lineTheTonnages) {
                                let grandTotalDt = 0;
                                let grandTotalAutoDt = 0;
                                Object.values(window.lineTheTonnages).forEach(d => {
                                    grandTotalDt += (d.dt || 0);
                                    grandTotalAutoDt += (d.autoDt || 0);
                                });
                                const gtDtEl = document.getElementById('grand-total-dt');
                                if (gtDtEl) gtDtEl.textContent = (grandTotalDt / 60).toFixed(1);

                                const gtAutoDtEl = document.getElementById('grand-total-autodt');
                                if (gtAutoDtEl) gtAutoDtEl.textContent = (grandTotalAutoDt / 60).toFixed(1);
                            }

                            // --- UPDATE ENTRIES COUNT ---
                            const elEntFilled = document.getElementById('grand-total-entries-filled');
                            const elEntTotal  = document.getElementById('grand-total-entries-total');
                            const elEntBar    = document.getElementById('grand-total-entries-bar');
                            const elEntPct    = document.getElementById('grand-total-entries-pct');
                            if (elEntFilled && elEntTotal) {
                                const entPct = grandTotalOpenSlots > 0 ? Math.round((grandTotalFilledSlots / grandTotalOpenSlots) * 100) : 0;
                                const entColor = entPct >= 80 ? '#059669' : entPct >= 50 ? '#d97706' : '#dc2626';
                                elEntFilled.textContent = grandTotalFilledSlots;
                                elEntFilled.style.color = entColor;
                                elEntTotal.textContent  = grandTotalOpenSlots;
                                if (elEntBar) { elEntBar.style.width = entPct + '%'; elEntBar.style.background = entColor; }
                                if (elEntPct) { elEntPct.textContent = entPct + '%'; elEntPct.style.color = entColor; }
                            }
                            if (window.dprPaintPlant) window.dprPaintPlant();
                        }

                    }).catch(err => {
                        if (loadSeq !== dprLoadSeq) return;
                        console.error(err);
                        container.innerHTML = `<div style="padding:20px; text-align:center; color:#ef4444">Error: ${escHtml(err.message)}</div>`;
                    });
                };

                // Line scorecards (DPR compliance v2): worst line first, click to open its hourly grid.
                const DPR_CLOSED_KEY = 'dpr_closed_lines';
                window.DPR_HOUR_SLOTS = ['07-08', '08-09', '09-10', '10-11', '11-12', '12-01', '01-02', '02-03', '03-04', '04-05', '05-06', '06-07'];
                window.dprGetClosedLines = function () {
                    try { return new Set(JSON.parse(localStorage.getItem(DPR_CLOSED_KEY) || '[]')); } catch (_) { return new Set(); }
                };
                const dprSaveClosed = (set) => { try { localStorage.setItem(DPR_CLOSED_KEY, JSON.stringify(Array.from(set))); } catch (_) { /* private mode */ } };
                window.__dprFoldOpen = { insights: false, lines: false }; // folded on page load, kept across Apply
                const DPR_SORT_KEY = 'dpr_line_sort';
                window.dprGetSort = () => { try { return localStorage.getItem(DPR_SORT_KEY) || 'worst'; } catch (_) { return 'worst'; } };
                window.dprTone = (p) => p == null ? 'none' : p >= 95 ? 'good' : p >= 80 ? 'warn' : 'bad';
                const dprEsc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
                // One cell per hour, coloured by how many machines filled it; a dot marks late entries.
                window.dprHourStrip = function (open, miss, late, big, off) {
                    const slotsList = window.DPR_HOUR_SLOTS;
                    return `<span class="dpr-hs${big ? ' dpr-hs-big' : ''}">${slotsList.map((sl, i) => {
                        const o = (open || [])[i] || 0, m = (miss || [])[i] || 0, l = (late || [])[i] || 0;
                        const p = o ? Math.round((o - m) / o * 100) : null;
                        if (off) return `<i class="h-off" title="${sl}: plant off">${big ? `<b>${sl}</b><em>OFF</em>` : ''}</i>`;
                        const cls = p == null ? 'h-fut' : p >= 95 ? 'h-good' : p >= 80 ? 'h-warn' : 'h-bad';
                        return `<i class="${cls}${l ? ' h-late' : ''}" title="${sl}: ${p == null ? 'not due yet' : `${p}% filled · ${m} missing · ${l} late`}">${big ? `<b>${sl}</b><em>${p == null ? '·' : p + '%'}</em>` : ''}</i>`;
                    }).join('')}</span>`;
                };
                // Plant total: each production tile gets a bar against the planned target.
                window.dprPaintPlant = function () {
                    const num = (id) => parseFloat(String((document.getElementById(id) || {}).textContent || '').replace(/[^0-9.\-]/g, '')) || 0;
                    const target = num('grand-total-plantarget');
                    // Entries tile uses the same finished-hours count as the score ring, so both agree.
                    const d = window.__dprLastDeck;
                    if (d && d.tot && d.tot.open > 0) {
                        const f = d.tot.open - d.tot.miss, pct = Math.round(f / d.tot.open * 100);
                        const col = pct >= 80 ? '#059669' : pct >= 50 ? '#d97706' : '#dc2626';
                        const set = (id, v) => { const el = document.getElementById(id); if (el) { el.textContent = v; el.style.color = col; } };
                        set('grand-total-entries-filled', f); set('grand-total-entries-pct', pct + '%');
                        const tEl = document.getElementById('grand-total-entries-total'); if (tEl) tEl.textContent = d.tot.open;
                        const bar = document.getElementById('grand-total-entries-bar'); if (bar) { bar.style.width = pct + '%'; bar.style.background = col; }
                    }
                    [['grand-total-plantarget', 't-target'], ['grand-total-planest', 't-est'], ['grand-total-planach', 't-ach'], ['grand-total-overall', 't-gross'],
                     ['grand-total-tonnage', 't-good'], ['grand-total-rej', 't-rej'], ['grand-total-dtloss', 't-loss']].forEach(([id, cls]) => {
                        const tile = document.querySelector(`#sticky-plant-total .${cls}`);
                        if (!tile) return;
                        let wf = tile.querySelector('.dpr-wf');
                        if (!wf) { tile.insertAdjacentHTML('beforeend', '<span class="dpr-wf"><i></i></span><span class="dpr-wf-pct"></span>'); wf = tile.querySelector('.dpr-wf'); }
                        const pct = target > 0 ? num(id) / target * 100 : 0;
                        wf.firstChild.style.width = Math.max(0, Math.min(100, pct)).toFixed(1) + '%';
                        tile.querySelector('.dpr-wf-pct').textContent = target > 0 && cls !== 't-target' ? `${pct.toFixed(pct < 10 ? 1 : 0)}% of target` : (cls === 't-target' ? 'the plan' : '');
                    });
                };
                const dprRing = (pct, size) => {
                    const r = size / 2 - 7, c = 2 * Math.PI * r, p = pct == null ? 0 : Math.max(0, Math.min(100, pct));
                    return `<svg class="dpr-ring dpr-tone-${window.dprTone(pct)}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
                        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="dpr-ring-bg"/>
                        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="dpr-ring-fg" stroke-dasharray="${(c * p / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
                      </svg>`;
                };
                window.dprRenderLineDeck = function (stats) {
                    if (!stats || !stats.length) return { overview: '', insights: '', deck: '' };
                    const esc = dprEsc, strip = window.dprHourStrip, tone = window.dprTone;
                    const kg = (v) => Math.round(v || 0).toLocaleString('en-IN');
                    const sortMode = dprGetSort();
                    const byWorst = (a, b) => (a.plantOff - b.plantOff) || (a.filledPct == null ? 101 : a.filledPct) - (b.filledPct == null ? 101 : b.filledPct) || b.missing - a.missing;
                    const sorted = stats.slice().sort(sortMode === 'name' ? (a, b) => String(a.lineName).localeCompare(String(b.lineName), undefined, { numeric: true })
                        : sortMode === 'eff' ? (a, b) => (a.eff == null ? 999 : a.eff) - (b.eff == null ? 999 : b.eff) || byWorst(a, b)
                        : sortMode === 'late' ? (a, b) => b.late - a.late || byWorst(a, b) : byWorst);
                    const slotsList = window.DPR_HOUR_SLOTS;

                    const P = { open: slotsList.map(() => 0), miss: slotsList.map(() => 0), late: slotsList.map(() => 0) };
                    stats.forEach(st => slotsList.forEach((_, i) => { P.open[i] += st.hOpen[i]; P.miss[i] += st.hMiss[i]; P.late[i] += st.hLate[i]; }));
                    const tot = stats.reduce((a, st) => ({ open: a.open + st.open, miss: a.miss + st.missing, late: a.late + st.late }), { open: 0, miss: 0, late: 0 });
                    const filled = tot.open - tot.miss;
                    const filledPct = tot.open > 0 ? Math.max(0, Math.round(filled / tot.open * 100)) : null;
                    const onTime = filled > 0 ? Math.max(0, Math.round((filled - tot.late) / filled * 100)) : null;
                    let worstHour = null;
                    slotsList.forEach((sl, i) => { if (P.open[i] && P.miss[i] && (!worstHour || P.miss[i] / P.open[i] > worstHour.r)) worstHour = { sl, r: P.miss[i] / P.open[i], m: P.miss[i] }; });
                    const lateLine = stats.slice().sort((a, b) => b.late - a.late)[0];
                    const bestLine = stats.filter(st => st.filledPct != null).sort((a, b) => b.filledPct - a.filledPct || a.late - b.late)[0];
                    const allMachines = [].concat(...stats.map(st => st.machineList));
                    const worstMachines = allMachines.filter(m => m.missing > 0).sort((a, b) => b.missing - a.missing || b.late - a.late).slice(0, 8);
                    const clean = allMachines.filter(m => m.missing === 0 && m.late === 0).length;
                    const verdict = filledPct == null ? 'No hours due yet' : filledPct >= 95 ? 'On track' : filledPct >= 80 ? 'Needs a push' : 'Falling behind';

                    const notes = [
                        worstHour ? `<li><i class="bi bi-clock-history"></i><span>Most missed hour is <b>${worstHour.sl}</b>: ${Math.round(worstHour.r * 100)}% of machines have no entry.</span></li>` : '<li><i class="bi bi-check2-circle"></i><span>No missed hours so far.</span></li>',
                        lateLine && lateLine.late ? `<li><i class="bi bi-hourglass-split"></i><span><b>${esc(lateLine.lineName)}</b> has the most late entries (${lateLine.late}).</span></li>` : '',
                        bestLine ? `<li><i class="bi bi-trophy"></i><span>Best line: <b>${esc(bestLine.lineName)}</b> at ${bestLine.filledPct}% filled.</span></li>` : '',
                        stats.some(st => st.plantOff) ? `<li><i class="bi bi-lock-fill"></i><span>Plant OFF: <b>${esc(stats.filter(st => st.plantOff).map(st => st.lineName).join(', '))}</b> (not counted).</span></li>` : '',
                        `<li><i class="bi bi-cpu"></i><span><b>${clean}</b> of ${allMachines.length} machines have every hour filled on time.</span></li>`
                    ].join('');
                    const machinesHtml = worstMachines.length ? worstMachines.map(m => `
                        <button type="button" class="dpr-wm" data-line="${esc(m.lineName)}" data-machine="${esc(m.machine)}" title="Open ${esc(m.machine)}">
                          <span class="dpr-wm-name">${esc(m.machine)}<small>${m.missHours && m.missHours.length ? 'no entry ' + m.missHours.slice(0, 4).join(', ') + (m.missHours.length > 4 ? ' +' + (m.missHours.length - 4) : '') : ''}</small></span><span class="dpr-wm-miss">${m.missing} missing</span>${m.late ? `<span class="dpr-wm-late">${m.late} late</span>` : ''}<i class="bi bi-arrow-right-short"></i>
                        </button>`).join('') : '<div class="dpr-ins-empty"><i class="bi bi-check2-circle"></i> Every machine is up to date.</div>';

                    const overview = `
                      <section class="dpr-ov">
                        <div class="dpr-ov-card dpr-score dpr-tone-${tone(filledPct)}">
                          <div class="dpr-score-ring">${dprRing(filledPct, 132)}<div class="dpr-score-num"><b>${filledPct == null ? '—' : filledPct + '%'}</b><span>filled</span></div></div>
                          <div class="dpr-score-side">
                            <span class="dpr-score-verdict">${verdict}</span>
                            <dl>
                              <div><dt>On time</dt><dd>${onTime == null ? '—' : onTime + '%'}</dd></div>
                              <div><dt>Filled</dt><dd>${filled} <small>/ ${tot.open}</small></dd></div>
                              <div class="is-miss"><dt>Missing</dt><dd>${tot.miss}</dd></div>
                              <div class="is-late"><dt>Late</dt><dd>${tot.late}</dd></div>
                            </dl>
                          </div>
                        </div>
                        <div class="dpr-ov-card dpr-ov-hours"><div class="dpr-ins-title"><strong>Entries by hour</strong><span>whole plant · % of machines that filled the hour</span></div>${strip(P.open, P.miss, P.late, true)}
                          <div class="dpr-hs-legend"><span><i class="h-good"></i>95%+</span><span><i class="h-warn"></i>80–94%</span><span><i class="h-bad"></i>below 80%</span><span><i class="h-fut"></i>not due</span><span><i class="h-good h-late"></i>late entries</span></div></div>
                      </section>`;
                    const foldOpen = window.__dprFoldOpen;
                    const foldHead = (key, label, hint) => `<button type="button" class="dpr-fold-btn" data-dpr-fold="${key}" aria-expanded="${foldOpen[key] ? 'true' : 'false'}"><i class="bi bi-chevron-right"></i><strong>${label}</strong><span>${hint}</span></button>`;
                    const missN = allMachines.filter(m => m.missing > 0).length;
                    const insights = `
                      <section class="dpr-fold dpr-fold-ins${foldOpen.insights ? ' is-open' : ''}">
                        ${foldHead('insights', 'What stands out &amp; machines to chase', missN ? `${missN} machine${missN === 1 ? '' : 's'} with missing hours` : 'every machine is up to date')}
                        <div class="dpr-fold-body dpr-ins-grid">
                        <div class="dpr-ov-card dpr-ov-notes"><div class="dpr-ins-title"><strong>What stands out</strong></div><ul class="dpr-ins-list">${notes}</ul></div>
                        <div class="dpr-ov-card dpr-ov-chase"><div class="dpr-ins-title"><strong>Machines to chase</strong><span>most missing hours</span></div><div class="dpr-wm-list">${machinesHtml}</div></div>
                        </div>
                      </section>`;

                    const cards = sorted.map(st => {
                        const rejPct = st.goodKg + st.rejKg > 0 ? st.rejKg / (st.goodKg + st.rejKg) * 100 : null;
                        const vsTarget = st.targetKg > 0 ? Math.round((st.goodKg + st.rejKg) / st.targetKg * 100) : null;
                        return `
                        <button type="button" class="dpr-sc dpr-tone-${st.plantOff ? 'none' : tone(st.filledPct)}${st.plantOff ? ' is-off' : ''}" data-line="${esc(st.lineName)}" title="Open ${esc(st.lineName)}">
                          <span class="dpr-sc-top">
                            ${st.plantOff ? `<span class="dpr-sc-off"><i class="bi bi-lock-fill"></i><b>OFF</b></span>` : `<span class="dpr-sc-ring">${dprRing(st.filledPct, 52)}<b>${st.filledPct == null ? '—' : st.filledPct}</b></span>`}
                            <span class="dpr-sc-id"><b>${esc(st.lineName)}</b><span>${st.plantOff ? `Plant OFF · ${esc(st.offLabel)}` : `${st.machinesN} machines${st.closedN ? ` · ${st.closedN} off` : ''}${st.sup ? ' · ' + esc(st.sup) : ''}`}</span></span>
                          </span>
                          ${strip(st.hOpen, st.hMiss, st.hLate, false, st.plantOff)}
                          <span class="dpr-sc-stats">
                            <span><small>Missing</small><b class="${st.missing ? 'is-bad' : ''}">${st.missing}</b></span>
                            <span><small>Late</small><b class="${st.late ? 'is-warn' : ''}">${st.late}</b></span>
                            <span><small>EFF</small><b>${st.eff != null ? st.eff.toFixed(0) + '%' : '—'}</b></span>
                            <span><small>Rej</small><b class="${rejPct > 3 ? 'is-bad' : ''}">${rejPct != null ? rejPct.toFixed(1) + '%' : '—'}</b></span>
                          </span>
                          <span class="dpr-sc-kg">Good <b>${kg(st.goodKg)}</b> kg${vsTarget != null ? ` · <b>${vsTarget}%</b> of target` : ''}${st.dtHrs ? ` · DT <b>${st.dtHrs.toFixed(1)}</b> h` : ''}</span>
                        </button>`;
                    }).join('');
                    const deckHtml = `<section class="dpr-deck dpr-fold${foldOpen.lines ? ' is-open' : ''}"><div class="dpr-deck-head">${foldHead('lines', 'Lines', `${stats.length} line${stats.length === 1 ? '' : 's'}`)}<span class="dpr-v2-spacer"></span><span class="dpr-seg dpr-fold-body" role="group" aria-label="Sort lines">${[['worst', 'Worst filled'], ['late', 'Most late'], ['eff', 'Lowest EFF'], ['name', 'Name']].map(([k, l]) => `<button type="button" data-dpr-sort="${k}" class="${sortMode === k ? 'is-on' : ''}">${l}</button>`).join('')}</span><button type="button" class="dpr-v2-btn" data-dpr-flow aria-pressed="${document.body.classList.contains('dpr-show-flow')}" title="Show or hide Prod, QC and Shifting figures on every machine"><i class="bi bi-list-ul"></i> <span class="dpr-flow-off">Show details</span><span class="dpr-flow-on">Hide details</span></button><button type="button" class="dpr-v2-btn" data-dpr-lines="expand"><i class="bi bi-arrows-expand"></i> Open all</button><button type="button" class="dpr-v2-btn" data-dpr-lines="collapse"><i class="bi bi-arrows-collapse"></i> Close all</button></div><div class="dpr-deck-grid dpr-fold-body">${cards}</div></section>`;
                    window.__dprLastDeck = { stats, tot, filledPct, onTime, worstHour, worstMachines, bestLine };
                    return { overview, insights, deck: deckHtml };
                };
                const dprSetLineOpen = (card, open) => card.classList.toggle('is-collapsed', !open);
                document.addEventListener('click', (ev) => {
                    const wm = ev.target.closest && ev.target.closest('.dpr-wm');
                    if (wm) {
                        // "Machines to chase": open that line and jump to the machine
                        const card = Array.from(document.querySelectorAll('#summary-container .dpr-line-card[data-line]')).find(c => c.dataset.line === wm.dataset.line);
                        if (!card) return;
                        dprSetLineOpen(card, true);
                        const closedSet = window.dprGetClosedLines(); closedSet.delete(wm.dataset.line); dprSaveClosed(closedSet);
                        const row = Array.from(card.querySelectorAll('tbody.mm-machine[data-machine]')).find(t => t.dataset.machine === wm.dataset.machine) || card;
                        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        row.classList.add('dpr-flash'); setTimeout(() => row.classList.remove('dpr-flash'), 1800);
                        return;
                    }
                    const sc = ev.target.closest && ev.target.closest('.dpr-sc');
                    const all = ev.target.closest && ev.target.closest('[data-dpr-lines]');
                    const head = ev.target.closest && ev.target.closest('.dpr-line-card .dpr-line-headbar');
                    if (!sc && !all && !head) return;
                    const set = window.dprGetClosedLines();
                    const cards = Array.from(document.querySelectorAll('#summary-container .dpr-line-card[data-line]'));
                    if (all) {
                        const open = all.dataset.dprLines === 'expand';
                        cards.forEach(c => { dprSetLineOpen(c, open); if (open) set.delete(c.dataset.line); else set.add(c.dataset.line); });
                    } else {
                        const name = sc ? sc.dataset.line : head.closest('.dpr-line-card').dataset.line;
                        const card = cards.find(c => c.dataset.line === name);
                        if (!card) return;
                        const open = sc ? true : card.classList.contains('is-collapsed');
                        dprSetLineOpen(card, open);
                        if (open) set.delete(name); else set.add(name);
                        if (sc) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                    dprSaveClosed(set);
                });

                // Show/hide machine blocks by the top Search box (machine / OR / client).
                // AND-matches space-separated words; hides line cards left with no matches.
                window.applyDprSearch = function() {
                    const box = document.getElementById('s-search');
                    const cont = document.getElementById('summary-container');
                    if (!cont) return;
                    const q = (box ? box.value : '').toLowerCase().trim();
                    const words = q ? q.split(/\s+/) : [];
                    cont.classList.toggle('dpr-searching', words.length > 0);
                    const blocks = cont.querySelectorAll('tbody.mm-machine');
                    let shown = 0;
                    blocks.forEach(tb => {
                        const hay = tb.getAttribute('data-search') || '';
                        const match = !words.length || words.every(w => hay.indexOf(w) !== -1);
                        tb.style.display = match ? '' : 'none';
                        if (match) shown++;
                    });
                    // Hide a line card when none of its machines match (never touches the
                    // sticky column header, which lives outside .dpr-line-card).
                    cont.querySelectorAll('.dpr-line-card').forEach(card => {
                        const vis = card.querySelectorAll('tbody.mm-machine:not([style*="display: none"])').length;
                        card.style.display = (words.length && vis === 0) ? 'none' : '';
                    });
                    const cnt = document.getElementById('s-search-count');
                    if (cnt) cnt.textContent = words.length ? `${shown} machine${shown === 1 ? '' : 's'}` : '';
                    // Count badge: total shown (after View/Line filters), or matched/total while searching.
                    const total = window._dprMachineCount || 0;
                    const badge = document.getElementById('dpr-machine-count');
                    if (badge) badge.textContent = words.length ? `${shown} / ${total} machines` : `${total} machine${total === 1 ? '' : 's'}`;
                };

                document.getElementById('btn-s-apply').onclick = loadSummary;
                // Machine count and the colour key sit on the header row, so all filters fit on one line.
                (() => {
                    const head = document.querySelector('.dpr-v2-head'), cnt = document.getElementById('dpr-machine-count');
                    if (!head || !cnt) return;
                    const row = document.querySelector('#sticky-dpr-filter > div');
                    const legend = row && row.lastElementChild && !row.lastElementChild.contains(cnt) ? row.lastElementChild : null;
                    const right = document.createElement('div'); right.className = 'dpr-head-right';
                    right.appendChild(cnt); if (legend) right.appendChild(legend);
                    head.appendChild(right);
                })();
                // Changing a filter never loads by itself; only Apply (or Today / Yesterday) does.
                document.getElementById('sticky-dpr-filter')?.addEventListener('change', () => {
                    const stopWrap = document.getElementById('s-stop-hrs-wrap');
                    if (stopWrap) stopWrap.style.display = document.getElementById('s-eff-filter')?.value === 'Stopped' ? '' : 'none';
                    dprMarkPending();
                });
                document.querySelectorAll('[data-dpr-day]').forEach(b => b.addEventListener('click', () => {
                    const day = dprDayStr(Number(b.dataset.dprDay));
                    ['s-date', 's-date-to'].forEach(id => { const el = document.getElementById(id); if (el) el.value = day; });
                    loadSummary();
                }));
                // Insights and the Lines cards start folded; one click opens them.
                document.getElementById('summary-container')?.addEventListener('click', (ev) => {
                    const t = ev.target.closest && ev.target.closest('[data-dpr-fold]');
                    if (!t) return;
                    const open = t.getAttribute('aria-expanded') !== 'true';
                    window.__dprFoldOpen[t.dataset.dprFold] = open;
                    t.setAttribute('aria-expanded', String(open));
                    t.closest('.dpr-fold').classList.toggle('is-open', open);
                });
                // Machine details (Prod / QC / Shifting strip) start hidden; one click shows them on every machine.
                document.addEventListener('click', (ev) => {
                    const b = ev.target.closest && ev.target.closest('[data-dpr-flow]');
                    if (!b) return;
                    const on = document.body.classList.toggle('dpr-show-flow');
                    b.setAttribute('aria-pressed', String(on));
                    if (on && window.JMSJobShifting) window.JMSJobShifting.decorate(document.getElementById('summary-container'));
                });
                // Sort buttons on the Lines deck: re-order the cards in place, no reload.
                document.addEventListener('click', (ev) => {
                    const b = ev.target.closest && ev.target.closest('[data-dpr-sort]');
                    if (!b || !window.__dprLastDeck) return;
                    try { localStorage.setItem(DPR_SORT_KEY, b.dataset.dprSort); } catch (_) { /* private mode */ }
                    const deck = document.querySelector('#summary-container .dpr-deck');
                    const html = window.dprRenderLineDeck(window.__dprLastDeck.stats).deck;
                    if (deck && html) deck.outerHTML = html;
                });
                // The hour grid is scaled down to fit the window, so nothing is cut off. Below the
                // smallest readable scale it scrolls sideways; header and lines scroll together.
                const DPR_GRID_W = 1388, DPR_GRID_MIN = 0.68;
                const dprFitGrid = () => {
                    const c = document.getElementById('summary-container');
                    if (!c || !c.clientWidth) return;
                    const z = Math.max(DPR_GRID_MIN, Math.min(1, Math.floor((c.clientWidth - 4) / DPR_GRID_W * 1000) / 1000));
                    c.style.setProperty('--dpr-zoom', z);
                    c.classList.toggle('dpr-narrow', c.clientWidth < 760);
                    c.classList.toggle('dpr-hscroll', c.clientWidth < DPR_GRID_W * DPR_GRID_MIN + 4); // sideways scroll: keep every line rendered so all stay in step
                };
                dprFitGrid();
                {
                    const c = document.getElementById('summary-container');
                    if (c && window.ResizeObserver) new ResizeObserver(dprFitGrid).observe(c);
                    else window.addEventListener('resize', dprFitGrid);
                    const scrollers = () => Array.from(c.querySelectorAll('table[style*="table-layout:fixed"]'), t => t.parentElement); // app.js wraps tables, so use the real parent
                    if (c) c.addEventListener('scroll', (ev) => {
                        const src = ev.target;
                        if (!src.querySelector || !src.querySelector(':scope > table[style*="table-layout:fixed"]')) return;
                        scrollers().forEach(e => { if (e !== src && Math.abs(e.scrollLeft - src.scrollLeft) > 1) e.scrollLeft = src.scrollLeft; });
                    }, true);
                }
                // "/" jumps to the search box.
                document.addEventListener('keydown', (ev) => {
                    if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || /input|textarea|select/i.test((ev.target || {}).tagName || '')) return;
                    const inp = document.getElementById('s-search');
                    if (inp) { ev.preventDefault(); inp.focus(); inp.select(); }
                });
                // Live search over the rendered machine blocks (machine / OR / client).
                const dprSearchInput = document.getElementById('s-search');
                if (dprSearchInput) dprSearchInput.addEventListener('input', () => applyDprSearch());

                // Open on the user's login factory (not "All"); picking "All" in the
                // dropdown still shows every factory. Selected before the first load so the
                // summary never flashes all factories first.
                const loginFactoryId = (() => { try { return localStorage.getItem('jpsms_factory_id') || ''; } catch (_) { return ''; } })();
                const loginFactoryName = (() => { try { return localStorage.getItem('jpsms_factory_name') || ''; } catch (_) { return ''; } })();
                const sFactorySel = document.getElementById('s-factory');
                if (sFactorySel && /^\d+$/.test(loginFactoryId)) {
                    const opt = document.createElement('option');
                    opt.value = loginFactoryId;
                    opt.textContent = loginFactoryName || `Factory ${loginFactoryId}`;
                    sFactorySel.appendChild(opt);
                    sFactorySel.value = loginFactoryId;
                }

                // Load factories into the factory dropdown
                J.api.get('/factories').then(r => {
                    const sel = document.getElementById('s-factory');
                    if (!sel || !r.ok) return;
                    (r.data || []).forEach(f => {
                        const label = f.name + (f.location ? ` — ${f.location}` : '');
                        const existing = Array.from(sel.options).find(o => o.value === String(f.id));
                        if (existing) { existing.textContent = label; return; }
                        const opt = document.createElement('option');
                        opt.value = String(f.id);
                        opt.textContent = label;
                        sel.appendChild(opt);
                    });
                    // /factories returns only the units this login may see. "All" is kept
                    // only for users with all-factory rights (the server would collapse it to
                    // the home unit otherwise); everyone else picks one of their own units.
                    const canAll = r.can_select_all_factories === true || (J.auth.isAdminLike && J.auth.isAdminLike());
                    const allOpt = Array.from(sel.options).find(o => o.value === '');
                    if (!canAll && allOpt && (r.data || []).length) {
                        const wasAll = sel.value === '';
                        allOpt.remove();
                        if (wasAll) { sel.value = sel.options[0].value; loadSummary(); }
                    }
                }).catch(() => {});

                loadSummary();

            } else if (view === 'setup') {
                title.textContent = 'DPR Setup (Saved Entries)';
                card.innerHTML = `
                    <div style="display:flex; justify-content:flex-end; margin-bottom:10px">
                        <button id="btn-setup-clear" style="background:#ef4444; color:white; border:none; padding:8px 16px; border-radius:6px; font-weight:600; cursor:pointer">Clear All Data (Admin)</button>
                    </div>
                    <div id="setup-list" style="padding:20px; text-align:center; color:#64748b"><i class="bi bi-arrow-repeat spin"></i> Loading entries...</div>
                `;

                // Bind clear
                // Security: Hide Clear All if not admin
                const uSetup = J.auth.getUser();
                if (!(J.auth.isAdminLike ? J.auth.isAdminLike(uSetup) : uSetup.role_code === 'admin')) {
                    const btn = document.getElementById('btn-setup-clear');
                    if (btn) btn.style.display = 'none';
                }
                document.getElementById('btn-setup-clear').onclick = () => {
                    if (!confirm('DANGER: This will delete ALL SETUP entries permanently.\nAre you sure you want to proceed?')) return;

                    const user = J.auth.getUser();
                    J.api.post('/admin/clear-std-actual', { user: user.username }).then(res => {
                        if (res.ok) { alert('All setup data cleared.'); loadSetup(); }
                        else { alert('Error: ' + (res.error || 'Failed')); }
                    });
                };

                const loadSetup = () => {
                    const container = document.getElementById('setup-list');
                    J.api.get('/dpr/setup').then(res => {
                        if (!res.ok || !res.data) throw new Error(res.error || 'No data');
                        const list = res.data;
                        let html = `
                                            < div style="overflow-x:auto" >
                                                <table class="table" style="width:100%; border-collapse:collapse; font-size:0.8rem; white-space:nowrap">
                                                    <thead style="background:#f1f5f9; text-transform:uppercase; font-size:0.75rem; color:#64748b; font-weight:700">
                                                        <tr>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">PlanID</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">Shift</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">Line</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">Machine</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">OrderNo</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">MouldName</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0; text-align:right">Art.ACT</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0; text-align:right">Run.ACT</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0; text-align:right">Cav.ACT</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0; text-align:right">Cyc.ACT</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0; text-align:right">Pcs/Hr</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0; text-align:right">Man</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0; text-align:right">SfgQty</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">Operator Activities</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">EnteredBy</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">DprDate</th>
                                                            <th style="padding:10px; border-bottom:1px solid #e2e8f0">Timestamp</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>`;

                        list.forEach(r => {
                            html += `
                        <tr style="border-bottom:1px solid #e2e8f0; hover:background:#f8fafc">
                          <td style="padding:8px; color:#64748b">${r.plan_id || '-'}</td>
                          <td style="padding:8px">${r.shift || '-'}</td>
                          <td style="padding:8px">${r.line || '-'}</td>
                          <td style="padding:8px; font-weight:600; color:#334155">${r.machine || '-'}</td>
                          <td style="padding:8px; font-family:monospace">${r.order_no || '-'}</td>
                          <td style="padding:8px">${r.mould_name || '-'}</td>
                          <td style="padding:8px; text-align:right">${r.article_act || '-'}</td>
                          <td style="padding:8px; text-align:right">${r.runner_act || '-'}</td>
                          <td style="padding:8px; text-align:right">${r.cavity_act || '-'}</td>
                          <td style="padding:8px; text-align:right">${r.cycle_act || '-'}</td>
                          <td style="padding:8px; text-align:right; font-weight:600">${r.pcshr_act || '-'}</td>
                          <td style="padding:8px; text-align:right">${r.man_act || '-'}</td>
                          <td style="padding:8px; text-align:right">${r.sfgqty_act || '-'}</td>
                          <td style="padding:8px; max-width:200px; white-space:normal; font-size:0.75rem">${r.operator_activities || '-'}</td>
                          <td style="padding:8px">${r.entered_by || '-'}</td>
                          <td style="padding:8px">${r.dpr_date || '-'}</td>
                          <td style="padding:8px; color:#94a3b8; font-size:0.75rem">${new Date(r.created_at).toLocaleString()}</td>
                        </tr>`;
                        });

                        html += `</tbody></table></div > `;
                        container.innerHTML = html;
                    }).catch(err => {
                        container.innerHTML = `<div style="padding:20px; text-align:center; color:#ef4444">Error loading data: ${escHtml(err.message)}</div>`;
                    });
                };

                loadSetup();
            } else if (view === 'settings') {
                title.textContent = 'DPR Settings';
                renderSettings(card);
            }

            function renderSettings(container) {
                container.innerHTML = `
                    < div style = "padding:10px" >
                    <div style="margin-bottom:30px">
                      <h3 style="margin:0 0 10px; font-size:1.1rem">General Settings</h3>
                      <div style="display:flex; align-items:center; gap:10px; background:#f8fafc; padding:15px; border-radius:8px; border:1px solid #e2e8f0">
                         <div class="form-check form-switch">
                            <input class="form-check-input" type="checkbox" id="chkGeo" style="cursor:pointer; width:40px; height:20px">
                         </div>
                         <div>
                            <div style="font-weight:600">Enforce Geofence Constraints</div>
                            <div style="font-size:0.85rem; color:#64748b">If enabled, Supervisors must be within factory premises to submit DPR.</div>
                         </div>
                      </div>
                    </div>

                    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap:20px">
                        <div>
                            <h3 style="margin:0 0 10px; font-size:1.1rem">Rejection Reasons</h3>
                            <div style="display:flex; gap:8px; margin-bottom:10px">
                                <input id="txtRejCode" placeholder="Code" style="padding:8px; border:1px solid #cbd5e1; border-radius:6px; width:60px">
                                <input id="txtRej" placeholder="Reason" style="padding:8px; border:1px solid #cbd5e1; border-radius:6px; flex:1">
                                <button onclick="addReason('REJECTION')" style="background:#2563eb; color:white; border:none; padding:8px 16px; border-radius:6px; cursor:pointer">Add</button>
                            </div>
                            <ul id="listRej" style="list-style:none; padding:0; border:1px solid #e2e8f0; border-radius:8px; max-height:300px; overflow-y:auto"></ul>
                        </div>
                        <div>
                            <h3 style="margin:0 0 10px; font-size:1.1rem">Downtime Reasons</h3>
                            <div style="display:flex; gap:8px; margin-bottom:10px">
                                <input id="txtDownCode" placeholder="Code" style="padding:8px; border:1px solid #cbd5e1; border-radius:6px; width:60px">
                                <input id="txtDown" placeholder="Reason" style="padding:8px; border:1px solid #cbd5e1; border-radius:6px; flex:1">
                                <button onclick="addReason('DOWNTIME')" style="background:#2563eb; color:white; border:none; padding:8px 16px; border-radius:6px; cursor:pointer">Add</button>
                            </div>
                            <ul id="listDown" style="list-style:none; padding:0; border:1px solid #e2e8f0; border-radius:8px; max-height:300px; overflow-y:auto"></ul>
                        </div>
                        <div>
                            <h3 style="margin:0 0 10px; font-size:1.1rem">Operator Activities</h3>
                            <div style="display:flex; gap:8px; margin-bottom:10px">
                                <input id="txtOps" placeholder="Activity Name (e.g. Cleaning)" style="padding:8px; border:1px solid #cbd5e1; border-radius:6px; flex:1">
                                <button onclick="addReason('OPERATOR_ACTIVITY')" style="background:#2563eb; color:white; border:none; padding:8px 16px; border-radius:6px; cursor:pointer">Add</button>
                            </div>
                            <ul id="listOps" style="list-style:none; padding:0; border:1px solid #e2e8f0; border-radius:8px; max-height:300px; overflow-y:auto"></ul>
                        </div>
                    </div>
                  </div>
                        `;

                // Load Initial Data
                loadSettings();
                loadReasons();

                // Listeners
                document.getElementById('chkGeo').addEventListener('change', (e) => {
                    J.api.post('/settings', { key: 'geofence_enabled', value: e.target.checked });
                });
            }

            window.addReason = (type) => {
                let codeIn, reasonIn;

                if (type === 'OPERATOR_ACTIVITY') {
                    reasonIn = document.getElementById('txtOps');
                    codeIn = { value: '' }; // Mock
                } else {
                    codeIn = document.getElementById(type === 'REJECTION' ? 'txtRejCode' : 'txtDownCode');
                    reasonIn = document.getElementById(type === 'REJECTION' ? 'txtRej' : 'txtDown');
                }

                const code = codeIn.value ? codeIn.value.trim() : '';
                const reason = reasonIn.value.trim();

                if (!reason) return alert('Reason is required');

                window.JPSMS.api.post('/dpr/reasons', { type, code, reason }).then(res => {
                    if (res.ok) {
                        if (codeIn.tagName === 'INPUT') codeIn.value = '';
                        reasonIn.value = '';
                        loadReasons();
                    } else {
                        alert('Error: ' + (res.error || 'Unknown'));
                    }
                });
            };

            window.deleteReason = (id) => {
                if (!confirm('Remove this reason?')) return;
                window.JPSMS.api.delete(`/dpr/reasons/${id}`).then(loadReasons);
            };

            function loadSettings() {
                window.JPSMS.api.get('/settings').then(res => {
                    if (res.ok && res.data) {
                        document.getElementById('chkGeo').checked = (res.data.geofence_enabled === 'true');
                    }
                });
            }

            function loadReasons() {
                window.JPSMS.api.get('/dpr/reasons').then(res => {
                    if (res.ok && res.data) {
                        const rejList = document.getElementById('listRej');
                        const downList = document.getElementById('listDown');
                        const opsList = document.getElementById('listOps');

                        rejList.innerHTML = ''; downList.innerHTML = ''; if (opsList) opsList.innerHTML = '';

                        res.data.forEach(r => {
                            const li = document.createElement('li');
                            li.style.cssText = 'padding:8px 12px; border-bottom:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center';

                            const text = (r.code ? `<b>${r.code}</b> - ` : '') + r.reason;
                            li.innerHTML = `<span>${text}</span> <i class="bi bi-trash" style="color:#ef4444; cursor:pointer" onclick="deleteReason(${r.id})"></i>`;

                            if (r.type === 'REJECTION') rejList.appendChild(li);
                            else if (r.type === 'DOWNTIME') downList.appendChild(li);
                            else if (r.type === 'OPERATOR_ACTIVITY' && opsList) opsList.appendChild(li);
                        });
                    }
                });
            }
        });
        // --- ADMIN EDIT MODAL LOGIC ---
        let currentEditId = null;

        window.openDprEdit = function (r) {
            currentEditId = r.id;
            const modal = document.getElementById('dprEditModal');
            if (modal) modal.style.display = 'flex';

            const setVal = (id, v) => {
                const el = document.getElementById('e_' + id);
                if (el) el.value = (v !== null && v !== undefined) ? v : '';
            };

            setVal('machine', r.machine);
            setVal('product_name', r.product_name);
            setVal('mould_name', r.mould_name);
            setVal('colour', r.colour);

            setVal('act_weight', r.act_weight);
            setVal('actual_cavity', r.actual_cavity);
            setVal('shots', r.shots);

            setVal('good_qty', r.good_qty);
            setVal('reject_qty', r.reject_qty);
            setVal('downtime_min', r.downtime_min);

            setVal('supervisor', r.supervisor);
            setVal('remarks', r.remarks);
        };

        window.closeDprEdit = function () {
            document.getElementById('dprEditModal').style.display = 'none';
            currentEditId = null;
        };

        window.saveDprEdit = async function () {
            if (!currentEditId) return;
            const getVal = (id) => document.getElementById('e_' + id).value;

            const payload = {
                id: currentEditId,
                machine: getVal('machine'),
                product_name: getVal('product_name'),
                mould_name: getVal('mould_name'),
                colour: getVal('colour'),
                act_weight: (() => {
                    const v = parseFloat(getVal('act_weight'));
                    return (!isNaN(v) && v >= 10) ? (v / 1000) : getVal('act_weight');
                })(),
                actual_cavity: getVal('actual_cavity'),
                shots: getVal('shots'),
                good_qty: getVal('good_qty'),
                reject_qty: getVal('reject_qty'),
                downtime_min: getVal('downtime_min'),
                supervisor: getVal('supervisor'),
                remarks: getVal('remarks')
            };

            try {
                const res = await window.JPSMS.api.post('/api/dpr/update', payload);
                if (res.ok) {
                    alert('Entry Updated!');
                    closeDprEdit();
                    // Reload current view via click (hacky but safe)
                    const applyBtn = document.getElementById('btn-apply');
                    if (applyBtn) applyBtn.click();
                } else {
                    alert('Error: ' + res.error);
                }
            } catch (e) {
                alert('Request Failed: ' + e.message);
            }
        };