
// TIMELINE PATCH v36 (Token Match & Debug)
// This script overrides the timeline logic and improves filtering with robust matching.

(function () {
    console.log('[TimelinePatch] Initializing v57 (Persist Line/Building Filter)...');

    // --- PERSIST LINE/BUILDING FILTER SELECTION (survives timeline refresh) ---
    // Keyed by current process so Moulding/Printing/etc. keep independent selections.
    const TL_FILTER_STORE_KEY = 'tl_filters_v1';
    const tlCurrentProcessKey = () => {
        try {
            return (typeof window.getPlanningProcessFilter === 'function')
                ? (window.getPlanningProcessFilter() || 'Moulding')
                : 'Moulding';
        } catch (_) { return 'Moulding'; }
    };
    window.tlSaveFilterSelection = function () {
        try {
            const store = JSON.parse(localStorage.getItem(TL_FILTER_STORE_KEY) || '{}');
            store[tlCurrentProcessKey()] = {
                bldg: (document.getElementById('filt-bldg')?.value) || '',
                line: (document.getElementById('filt-line')?.value) || ''
            };
            localStorage.setItem(TL_FILTER_STORE_KEY, JSON.stringify(store));
        } catch (_) { /* storage unavailable — ignore */ }
    };
    window.tlReadFilterSelection = function () {
        try {
            const store = JSON.parse(localStorage.getItem(TL_FILTER_STORE_KEY) || '{}');
            return store[tlCurrentProcessKey()] || { bldg: '', line: '' };
        } catch (_) { return { bldg: '', line: '' }; }
    };
    window.tlClearFilterSelection = function () {
        try {
            const store = JSON.parse(localStorage.getItem(TL_FILTER_STORE_KEY) || '{}');
            delete store[tlCurrentProcessKey()];
            localStorage.setItem(TL_FILTER_STORE_KEY, JSON.stringify(store));
        } catch (_) { /* ignore */ }
    };

    // --- SHARED: is a plan still awaiting PPC / Moulding approval? ---
    // PENDING (or NULL) => waiting on PPC (and then Moulding); PPC_APPROVED => waiting on Moulding.
    // APPROVED / REJECTED are not "pending". Shared by Machine Timeline & Excel View Timeline.
    window.tlIsApprovalPending = function (p) {
        const s = String((p && (p.jcApprovalStatus || p.jc_approval_status)) || 'PENDING').toUpperCase();
        return s === 'PENDING' || s === 'PPC_APPROVED';
    };

    // --- SHARED MACHINE SORT: Building → Line → Machine Number ---
    // Used by Machine Timeline, Excel View Timeline and the Change Machine picker
    // so every surface shows machines in the exact same perfect ascending series.
    window.tlMachineSort = function (a, b) {
        const norm = s => String(s == null ? '' : s).trim().toUpperCase();
        const cleanCode = m => {
            const c = norm(m && (m._finalCode || m.code || m.name || m.machine));
            return c.includes('>') ? c.split('>').pop().trim() : c;
        };
        // Building: blank / ? / NULL sort to the very end
        const bldg = m => {
            const v = norm(m && (m._finalBuilding || m.building));
            return (!v || v === '?' || v === 'NULL') ? '~~~' : v;
        };
        // Line number: pull the first integer out of "L1" / "Line 2" / "1"; blanks → Infinity (last)
        const lineNo = m => {
            const v = norm(m && (m._finalLine || m.line));
            if (!v || v === '?' || v === 'NULL') return Number.MAX_SAFE_INTEGER;
            const mt = v.match(/\d+/);
            return mt ? Number(mt[0]) : Number.MAX_SAFE_INTEGER - 1;
        };
        // Machine number: the LAST integer group of the clean code (HYD-350-1 → 1, OM-100-14 → 14)
        const machNo = m => {
            const nums = cleanCode(m).match(/\d+/g);
            return nums && nums.length ? Number(nums[nums.length - 1]) : Number.MAX_SAFE_INTEGER;
        };

        const bA = bldg(a), bB = bldg(b);
        if (bA !== bB) return bA.localeCompare(bB, undefined, { numeric: true, sensitivity: 'base' });

        const lA = lineNo(a), lB = lineNo(b);
        if (lA !== lB) return lA - lB;

        const nA = machNo(a), nB = machNo(b);
        if (nA !== nB) return nA - nB;

        // Final tie-break: natural compare of the clean code
        return cleanCode(a).localeCompare(cleanCode(b), undefined, { numeric: true, sensitivity: 'base' });
    };

    // Global client plan cache with 2-minute TTL
    window._planBoardCache = {
        data: null,
        timestamp: 0,
        ttl: 120000, // 2 minutes
        process: null
    };

    // CSS Injection (Timeline + Modal Styles)
    const style = document.createElement('style');
    style.innerHTML = `
        .timeline-track::-webkit-scrollbar { height: 8px; }
        .timeline-track::-webkit-scrollbar-track { background: #f8fafc; border-radius: 4px; }
        .timeline-track::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; border: 1px solid #f8fafc; }
        .timeline-track::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
        
        .timeline-card { transition: transform 0.2s, box-shadow 0.2s; cursor: pointer; } 
        .timeline-card:hover { transform: translateY(-3px); z-index: 20; box-shadow: 0 10px 20px -5px rgba(0, 0, 0, 0.15); }
        .timeline-card.dragging { opacity: 0.8; transform: scale(0.98); cursor: grabbing; }
        
        /* Blinking removed — steady red edge instead of a 2s flash that read
           as the Machine Timeline "refreshing" on its own. */
        .blink-urgent-border { border-left-color: #ef4444 !important; }
        
        /* Filter Bar - Perfect Styling */
        .mod-filter-group {
            display: flex; align-items: center; gap: 10px; width: 100%;
            background: #fff; padding: 10px 16px;
            border-radius: 12px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05), 0 2px 4px -1px rgba(0,0,0,0.03);
            border: 1px solid #e2e8f0; flex-wrap: wrap;
        }
        .mod-input-wrapper {
            flex: 1; min-width: 200px; display: flex; align-items: center; 
            background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; 
            padding: 0 10px; height: 38px; transition: border-color 0.2s, box-shadow 0.2s;
        }
        .mod-input-wrapper:focus-within { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1); background: #fff; }
        .mod-input { border: none; padding: 0 8px; flex: 1; outline: none; background: transparent; font-size: 0.9rem; color: #334155; }
        .mod-input::placeholder { color: #94a3b8; }
        
        .mod-select { 
            border: 1px solid #cbd5e1; padding: 0 32px 0 12px; border-radius: 8px; 
            height: 38px; font-size: 0.9rem; color: #334155; background-color: #fff;
            cursor: pointer; transition: all 0.2s; outline: none; appearance: none;
            background-image: url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 20 20'%3e%3cpath stroke='%236b7280' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.5' d='M6 8l4 4 4-4'/%3e%3c/svg%3e");
            background-position: right 0.5rem center; background-repeat: no-repeat; background-size: 1.5em 1.5em;
            min-width: 140px;
        }
        .mod-select:hover { border-color: #94a3b8; }
        .mod-select:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1); }
        
        .mod-btn-reset { 
            border: 1px solid #cbd5e1; padding: 0 16px; border-radius: 8px; height: 38px;
            background: #fff; color: #64748b; font-weight: 600; font-size: 0.9rem; cursor: pointer;
            transition: all 0.2s; display: flex; align-items: center; gap: 6px;
        }
        .mod-btn-reset:hover { background: #f1f5f9; color: #334155; border-color: #94a3b8; }
        .mod-btn-reset:active { transform: translateY(1px); }

        /* --- MODAL STYLES --- */
        .om-backdrop {
            position: fixed; top: 0; left: 0; width: 100%; height: 100%;
            background: rgba(15, 23, 42, 0.6); backdrop-filter: blur(4px);
            z-index: 9999; display: none; align-items: center; justify-content: center;
            opacity: 0; transition: opacity 0.3s ease;
        }
        .om-backdrop.active { opacity: 1; pointer-events: auto; }
        
        .om-content {
            background: #fff; width: 98%; max-width: 1440px; max-height: 95vh;
            border-radius: 16px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25);
            display: flex; flex-direction: column; overflow: hidden;
            transform: scale(0.95); transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
        }
        .om-backdrop.active .om-content { transform: scale(1); }

        .om-header {
            background: #0f172a; color: #fff; padding: 24px;
            text-align: center; position: relative;
            border-bottom: 5px solid #3b82f6;
        }
        .om-close {
            position: absolute; top: 16px; right: 20px;
            background: rgba(255,255,255,0.1); border: none; color: #fff;
            width: 32px; height: 32px; border-radius: 50%; font-size: 1.2rem; cursor: pointer;
            display: flex; align-items: center; justify-content: center; transition: background 0.2s;
        }
        .om-close:hover { background: rgba(255,255,255,0.2); }

        .om-body { padding: 24px; overflow-y: auto; background: #f8fafc; }
        
        .om-table-card {
            background: #fff; border-radius: 12px; border: 1px solid #e2e8f0;
            overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);
        }
        .om-table { width: 100%; border-collapse: collapse; }
        .om-table th {
            background: #f1f5f9; color: #475569; font-weight: 700; font-size: 0.85rem;
            text-transform: uppercase; padding: 12px 16px; text-align: left;
            border-bottom: 1px solid #e2e8f0;
        }
        .om-table td {
            padding: 12px 16px; border-bottom: 1px solid #f1f5f9;
            font-size: 0.9rem; color: #334155; vertical-align: middle;
        }
        .om-table tr:last-child td { border-bottom: none; }
        .om-table tr:hover td { background: #f8fafc; }
        .om-table tr.highlighted td { background-color: #fef08a !important; border-top: 1.5px solid #eab308; border-bottom: 1.5px solid #eab308; }
        .om-table tr.highlighted td:first-child { border-left: 5px solid #ca8a04; }
        
        .om-badge {
            padding: 4px 8px; border-radius: 6px; font-size: 0.75rem; font-weight: 700; text-transform: uppercase;
        }
        .om-badge.running { background: #dcfce7; color: #15803d; }
        .om-badge.stopped { background: #fee2e2; color: #991b1b; }
        .om-badge.planned { background: #f1f5f9; color: #475569; }
        .om-badge.completed { background: #dbeafe; color: #1e40af; }
        .om-badge.pending { background: #fff1f2; color: #be123c; border: 1px dashed #fda4af; }

        /* ── DRILL-DOWN PANEL ── */
        .dd-panel { animation: ddSlideIn 0.22s ease; }
        @keyframes ddSlideIn { from { opacity:0; transform:translateX(18px); } to { opacity:1; transform:none; } }

        .dd-breadcrumb { display:flex; align-items:center; gap:6px; font-size:0.82rem;
            color:#64748b; padding:10px 16px; background:#f1f5f9; border-bottom:1px solid #e2e8f0; flex-wrap:wrap; }
        .dd-breadcrumb span.sep { color:#cbd5e1; }
        .dd-breadcrumb .dd-crumb { cursor:pointer; color:#3b82f6; font-weight:600; }
        .dd-breadcrumb .dd-crumb:hover { text-decoration:underline; }
        .dd-breadcrumb .dd-crumb.active { color:#0f172a; font-weight:700; cursor:default; text-decoration:none; }

        .dd-summary-bar { display:flex; gap:0; background:#fff; border-bottom:1px solid #e2e8f0; }
        .dd-stat { flex:1; padding:10px 16px; text-align:center; border-right:1px solid #e2e8f0; }
        .dd-stat:last-child { border-right:none; }
        .dd-stat-label { font-size:0.7rem; font-weight:700; text-transform:uppercase; color:#94a3b8; margin-bottom:2px; }
        .dd-stat-val { font-size:1.15rem; font-weight:800; }

        .dd-table { width:100%; border-collapse:collapse; }
        .dd-table th { background:#f1f5f9; color:#475569; font-weight:700; font-size:0.78rem;
            text-transform:uppercase; padding:10px 14px; text-align:left; border-bottom:1px solid #e2e8f0; }
        .dd-table td { padding:10px 14px; border-bottom:1px solid #f8fafc; font-size:0.88rem; color:#334155; }
        .dd-table tr:last-child td { border-bottom:none; }
        .dd-table tr.clickable { cursor:pointer; }
        .dd-table tr.clickable:hover td { background:#eff6ff; }
        .dd-table .num { text-align:right; font-weight:700; font-variant-numeric:tabular-nums; }
        .dd-table .dim { color:#94a3b8; font-size:0.8rem; }

        .dd-colour-dot { display:inline-block; width:10px; height:10px; border-radius:50%;
            margin-right:6px; vertical-align:middle; }
        .dd-jc-link { font-family:monospace; font-weight:700; color:#2563eb; cursor:pointer;
            text-decoration:underline; text-underline-offset:2px; word-break:break-all; }
        .dd-jc-link:hover { color:#1d4ed8; }
        .dd-back-btn { display:inline-flex; align-items:center; gap:5px; padding:5px 12px;
            background:#f1f5f9; border:1px solid #cbd5e1; border-radius:6px; font-size:0.82rem;
            font-weight:600; color:#475569; cursor:pointer; transition:all 0.15s; }
        .dd-back-btn:hover { background:#e2e8f0; color:#0f172a; }

        .dd-empty { text-align:center; padding:32px 16px; color:#94a3b8; font-style:italic; font-size:0.9rem; }
        .dd-loading { text-align:center; padding:32px; color:#64748b; }
    `;
    document.head.appendChild(style);

    // --- 0. Modal Logic ---
    window.createOrderModal = function () {
        if (document.getElementById('orderDetailModal')) return;
        const modal = document.createElement('div');
        modal.id = 'orderDetailModal';
        modal.className = 'om-backdrop';
        modal.innerHTML = `
            <div class="om-content">
                <div class="om-header opv">
                    <button class="om-close" onclick="window.closeOrderModal()" aria-label="Close">&times;</button>
                    <div id="om-head">
                        <div id="om-product" class="opv-title">Product Name</div>
                        <div id="om-client" class="opv-client">Client Name</div>
                        <div class="opv-tags"><span class="opv-tag mono">Order <b id="om-orderno">#12345</b></span></div>
                    </div>
                </div>
                <!-- DRILL-DOWN AREA (replaces body when drilling in) -->
                <div id="om-dd-area" style="display:none; flex:1; overflow:hidden; display:none; flex-direction:column;">
                    <div id="om-dd-breadcrumb" class="dd-breadcrumb"></div>
                    <div id="om-dd-body" style="flex:1; overflow-y:auto; background:#f8fafc;"></div>
                </div>
                <!-- PLANS LIST (default view) -->
                <div id="om-plans-area" class="om-body">
                    <div id="om-parts" style="display:none"></div>
                    <div class="om-table-card" id="om-plain-card">
                        <table class="om-table">
                            <thead>
                                <tr>
                                    <th>Plan ID</th>
                                    <th>Mould / Sub Part</th>
                                    <th>Machine</th>
                                    <th>JC Number</th>
                                    <th>Status</th>
                                    <th style="text-align:right">Plan Qty</th>
                                    <th style="text-align:right">Produced</th>
                                    <th style="text-align:right">Bal</th>
                                    <th>Schedule (Start / End / Exp)</th>
                                </tr>
                            </thead>
                            <tbody id="om-tbody">
                                <!-- Rows -->
                            </tbody>
                        </table>
                    </div>
                    <!-- HISTORY SECTION: completed + dropped plans -->
                    <div id="om-history-area" style="padding:4px 4px 16px">
                        <button id="om-history-btn"
                            onclick="window.toggleOrderHistory()"
                            style="background:#f1f5f9;border:1px solid #e2e8f0;color:#94a3b8;padding:9px 16px;border-radius:8px;cursor:pointer;font-size:0.83rem;font-weight:600;width:100%;text-align:left;margin-top:8px;transition:all 0.2s;">
                            📋 Loading plan history…
                        </button>
                        <div id="om-history-body" style="display:none;margin-top:8px;"></div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    };

    // Helper: build and render merged plan rows (used by openOrderModal)
    function _omRenderRows(mergedList, orderNo, headerProd, headerClient) {
        if (mergedList.length === 0) {
            document.getElementById('om-tbody').innerHTML =
                '<tr><td colspan="9" style="text-align:center; padding:40px; color:#94a3b8;">' +
                '<div style="font-size:1.8rem;margin-bottom:8px">📋</div>' +
                '<div style="font-weight:700;color:#475569;margin-bottom:4px">No Plans Yet</div>' +
                '<div style="font-size:0.82rem">No production plans have been created for this order.</div>' +
                '</td></tr>';
            return;
        }
        document.getElementById('om-product').textContent = headerProd;
        document.getElementById('om-client').textContent  = headerClient;
        document.getElementById('om-orderno').textContent = orderNo;

        const fmt = (d) => d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-';
        const esc = (s) => (s || '').toString().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        // Strip legacy "BUILDING -L{LINE}>" prefix  e.g. "E -L1>HYD-350-1" → "HYD-350-1"
        const stripMach = (s) => { const t = String(s || '').trim(); return t.includes('>') ? t.split('>').pop().trim() : t; };

        document.getElementById('om-tbody').innerHTML = mergedList.map(item => {
            const cleanMachine = stripMach(item.machine);
            const st = (item.status || 'Pending').toLowerCase();
            const isPlanned = cleanMachine && cleanMachine !== '-' && st !== 'pending';

            const isHighlighted = item._planObj && (
                String(item._planObj.id) === String(window.lastClickedPlanId) ||
                String(item._planObj.planId) === String(window.lastClickedPlanId) ||
                String(item._planObj.plan_id) === String(window.lastClickedPlanId)
            );
            const rowClass = isHighlighted ? 'class="highlighted"' : '';

            let badgeClass = 'pending';
            if (st === 'running') badgeClass = 'running';
            else if (st === 'stopped') badgeClass = 'stopped';
            else if (st === 'completed') badgeClass = 'completed';
            else if (st === 'planned') badgeClass = 'planned';

            let datesHtml = '<span style="color:#cbd5e1">-</span>';
            if (item._planObj) {
                const p = item._planObj;
                let start = p.startDate ? new Date(p.startDate) : null;
                let end = p.endDate ? new Date(p.endDate) : null;
                let exp = null;
                if (p._rippledStartRaw) start = p._rippledStartRaw;
                if (p._rippledEndRaw)   end   = p._rippledEndRaw;
                if (p._rippledExpRaw)   exp   = p._rippledExpRaw;
                const sStr = start ? fmt(start) : '-';
                const eStr = end   ? fmt(end)   : '-';
                const xStr = exp   ? fmt(exp)   : '-';
                if (isPlanned) {
                    datesHtml = `<div style="display:grid;grid-template-columns:auto 1fr;gap:2px 8px;font-size:0.8rem;color:#64748b">
                        <div style="text-align:right;color:#94a3b8">Start:</div><div style="font-weight:600;color:#334155">${sStr}</div>
                        <div style="text-align:right;color:#94a3b8">End:</div><div style="font-weight:600;color:#334155">${eStr}</div>
                        ${exp ? `<div style="text-align:right;color:#2563eb;font-weight:700">Exp:</div><div style="font-weight:700;color:#2563eb">${xStr}</div>` : ''}
                    </div>`;
                }
            } else if (st === 'completed' && (item.completedBy || item.completedAt || item.completedInfo)) {
                // Completed plan — planned window, actual DPR run dates, rejects, who completed and when
                const c = item.completedInfo || {};
                const day = (d) => d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '-';
                const ran = c.first_date ? (c.first_date === c.last_date ? day(c.first_date) : `${day(c.first_date)} → ${day(c.last_date)}`) : '';
                const lbl = (t, col) => `<div style="text-align:right;color:${col || '#94a3b8'}">${t}</div>`;
                datesHtml = `<div style="display:grid;grid-template-columns:auto 1fr;gap:2px 8px;font-size:0.8rem">
                    ${c.start_date ? `${lbl('Plan:')}<div style="font-weight:600;color:#334155">${fmt(c.start_date)} → ${fmt(c.end_date)}</div>` : ''}
                    ${ran ? `${lbl('Ran:')}<div style="font-weight:600;color:#334155">${ran}${c.entries ? ` <span style="color:#94a3b8">(${c.entries} DPR)</span>` : ''}</div>` : ''}
                    ${Number(c.reject_qty) > 0 ? `${lbl('Rej:', '#dc2626')}<div style="font-weight:700;color:#dc2626">${Number(c.reject_qty).toLocaleString()}</div>` : ''}
                    ${lbl('By:', '#15803d')}<div style="font-weight:700;color:#15803d">${esc(item.completedBy || '–')}</div>
                    ${lbl('At:')}<div style="font-weight:600;color:#334155">${fmt(item.completedAt)}</div>
                    ${c.created_by ? `${lbl('Planned by:')}<div style="color:#475569">${esc(c.created_by)}</div>` : ''}
                </div>`;
            }

            const jc = item.jcNo || '-';
            let machDisplay = '';
            if (isPlanned && item._planObj) {
                machDisplay = `<div class="om-mach-click-badge"
                         onclick="window.openMachineSelector(event, '${item._planObj.id}', '${esc(cleanMachine)}', '${esc(item._planObj.primaryMachine || '')}', '${esc(item._planObj.secondaryMachine || '')}')"
                         style="display:inline-flex; align-items:center; gap:6px; cursor:pointer; background:#eff6ff; border:1px solid #bfdbfe; color:#1e40af; padding:4px 8px; border-radius:6px; font-weight:700; transition:all 0.2s;"
                         onmouseover="this.style.background='#dbeafe'; this.style.borderColor='#3b82f6';"
                         onmouseout="this.style.background='#eff6ff'; this.style.borderColor='#bfdbfe';">
                        <span>${esc(cleanMachine)}</span>
                        <i class="bi bi-chevron-down" style="font-size:0.75rem; color:#3b82f6;"></i>
                    </div>`;
            } else if (item._planObj) {
                machDisplay = `<div class="om-mach-click-badge"
                         onclick="window.openMachineSelector(event, '${item._planObj.id}', '', '${esc(item._planObj.primaryMachine || '')}', '${esc(item._planObj.secondaryMachine || '')}')"
                         style="display:inline-flex; align-items:center; gap:6px; cursor:pointer; background:#f8fafc; border:1px solid #cbd5e1; color:#64748b; padding:4px 8px; border-radius:6px; font-weight:500; font-style:italic; transition:all 0.2s;"
                         onmouseover="this.style.background='#f1f5f9'; this.style.borderColor='#94a3b8'; color:#475569;"
                         onmouseout="this.style.background='#f8fafc'; this.style.borderColor='#cbd5e1'; color:#64748b;">
                        <span>Unassigned</span>
                        <i class="bi bi-chevron-down" style="font-size:0.75rem; color:#94a3b8;"></i>
                    </div>`;
            } else if (cleanMachine && cleanMachine !== '-') {
                // Completed plan — show machine as plain text (no dropdown, can't re-assign)
                machDisplay = `<span style="font-weight:600;color:#334155">${esc(cleanMachine)}</span>`;
            } else {
                machDisplay = '<span style="color:#cbd5e1;font-style:italic">Unassigned</span>';
            }
            const jcClickable = jc && jc !== '-'
                ? `<span class="dd-jc-link" onclick="window.openJcDrilldown('${esc(jc)}','${esc(jc)}','${esc(item._planObj ? (item._planObj.planId || item._planObj.plan_id || '') : (item.completedPlanId || ''))}','${esc(item._planObj ? (item._planObj.orderNo || orderNo) : orderNo)}');event.stopPropagation();" title="Click to see colour/shift/hourly drill-down">${esc(jc)} <i class="bi bi-bar-chart-line-fill" style="font-size:.75rem"></i></span>`
                : '<span style="color:#cbd5e1">—</span>';
            const jcDate = item.completedInfo && item.completedInfo.job_card_date;
            const jcCell = jcClickable + (jc && jc !== '-' && jcDate
                ? `<div style="font-size:0.72rem;color:#94a3b8">${new Date(jcDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })}</div>` : '');

            const planIdText = esc(item._planObj ? (item._planObj.planId || item._planObj.plan_id || '-') : (item.completedPlanId || '-'));
            const completedRowStyle = st === 'completed' ? ' style="background:#f0fdf4;"' : '';
            return `<tr ${rowClass}${completedRowStyle} ${isHighlighted ? 'data-highlighted="true"' : ''}>
                <td style="font-family:monospace;font-size:0.78rem;font-weight:700;color:#7c3aed;white-space:nowrap">${planIdText}</td>
                <td><div style="font-weight:700;color:#334155">${esc(item.mouldName || '-')}</div>
                    <div style="font-size:0.8rem;color:#64748b;font-family:monospace">${esc(item.mouldNo)}</div></td>
                <td style="font-weight:600;color:#334155">${machDisplay}</td>
                <td>${jcCell}</td>
                <td><span class="om-badge ${badgeClass}">${esc(item.status || 'Pending')}</span></td>
                <td style="text-align:right;font-weight:700;color:#1e293b">${(item.planQty || 0).toLocaleString()}${window.jmsWipTag(item.wipQty)}</td>
                <td style="text-align:right;font-weight:700;color:#16a34a">${(item.producedQty || 0).toLocaleString()}${item.extraQty > 0 ? `<div style="font-size:0.72rem;color:#15803d;font-weight:700">+${Number(item.extraQty).toLocaleString()} extra</div>` : ''}</td>
                <td style="text-align:right;font-weight:700;color:${item.balQty > 0 ? '#f59e0b' : '#10b981'}">${(item.balQty || 0).toLocaleString()}</td>
                <td>${datesHtml}</td>
            </tr>`;
        }).join('');

        // Smoothly scroll the highlighted plan row into view
        setTimeout(() => {
            const highlightedRow = document.querySelector('#om-tbody tr[data-highlighted="true"]');
            if (highlightedRow) {
                highlightedRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 150);
    }

    window.openOrderModal = async function (orderNo, clickedPlanId) {
        window.createOrderModal();
        const modal = document.getElementById('orderDetailModal');
        _ddShowPlans(); // make sure plans area is visible, not drill-down

        window.lastClickedPlanId = clickedPlanId; // Track clicked plan for highlighting

        // Reset what a previous order left behind
        const seq = window._omSeq = (window._omSeq || 0) + 1;
        const isCurrent = () => seq === window._omSeq && modal.classList.contains('active');
        document.getElementById('om-parts').style.display = 'none';
        document.getElementById('om-plain-card').style.display = '';
        document.getElementById('om-head').innerHTML =
            '<div id="om-product" class="opv-title">Product Name</div><div id="om-client" class="opv-client">Client Name</div>' +
            '<div class="opv-tags"><span class="opv-tag mono">Order <b id="om-orderno"></b></span></div>';
        document.getElementById('om-orderno').textContent = orderNo;
        const histBtn = document.getElementById('om-history-btn');
        histBtn.style.display = '';
        histBtn.textContent = '📋 Loading plan history…';
        document.getElementById('om-history-body').style.display = 'none';

        modal.style.display = 'flex';
        void modal.offsetWidth;
        modal.classList.add('active');

        // ── STEP 1: Render immediately from cached allMasterPlans (0 ms wait) ──
        const allPlans   = window.allMasterPlans || [];
        const activePlans = allPlans.filter(p => p.orderNo === orderNo);

        let headerProd   = 'Product Name Not Available';
        let headerClient = 'Unknown Client';

        const mergedFromCache = activePlans.map(p => {
            if (headerProd   === 'Product Name Not Available' && p.productName) headerProd   = p.productName;
            if (headerClient === 'Unknown Client'             && p.clientName)  headerClient = p.clientName;
            return {
                isSummary: false,
                mouldName:   p.mouldName,
                mouldNo:     p.mouldNo,
                machine:     p.machine,
                jcNo:        p.jcNo || p.jc_no || p.job_card_no,
                status:      p.status,
                planQty:     p.planQty,
                wipQty:      p.planWipQty,
                balQty:      p.balQty,
                producedQty: p.producedQty,
                _planObj:    p
            };
        });

        if (mergedFromCache.length === 0) {
            document.getElementById('om-tbody').innerHTML =
                '<tr><td colspan="9" style="text-align:center;padding:30px;color:#94a3b8">No active plans for this order.</td></tr>';
        } else {
            _omRenderRows(mergedFromCache, orderNo, headerProd, headerClient);
        }

        // ── STEP 2+3: Fetch mould details AND history in parallel ──
        // Details fills in mould_no / plan_qty from ERP data.
        // History brings in completed + dropped plans so we can show proper status.
        try {
            const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
            // api.request adds /api and sends the factory and the sign-in; a plain fetch() does not
            const getJson = (url, ms) => Promise.race([
                api.request(url, { skipLoader: true, silentError: true }),
                new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))
            ]);
            const partsCall = getJson(`/order-tracker/parts?order_no=${encodeURIComponent(orderNo)}`, 15000)
                .then(r => {
                    if (!isCurrent() || !r || !r.ok || !r.data || !r.data.parts.length || typeof window.renderOrderParts !== 'function') return false;
                    const live = (window.allMasterPlans || []).filter(p => p.orderNo === orderNo);
                    const box = document.getElementById('om-parts');
                    window.renderOrderParts(document.getElementById('om-head'), box, r.data, {
                        clicked: clickedPlanId,
                        livePlan: id => live.find(p => String(p.planId || p.plan_id || '') === String(id)) || null
                    });
                    document.getElementById('om-plain-card').style.display = 'none';
                    box.style.display = '';
                    return true;
                })
                .catch(e => { console.warn('[OrderModal] part view not available:', e.message); return false; });

            // Fetch both in parallel
            const [detailsResult, historyResult] = await Promise.allSettled([
                getJson(`/planning/orders/${encodeURIComponent(orderNo)}/details`, 8000),
                getJson(`/planning/orders/${encodeURIComponent(orderNo)}/history`, 8000)
            ]);
            const partsShown = await partsCall;
            if (!isCurrent()) return;

            // Parse history first so we can merge into enriched rows
            let completedPlans = [];
            let droppedPlans   = [];
            if (historyResult.status === 'fulfilled' && historyResult.value && historyResult.value.ok) {
                try {
                    const hj = historyResult.value;
                    if (hj.ok) { completedPlans = hj.completed || []; droppedPlans = hj.dropped || []; }
                } catch (e) { /* ignore parse error */ }
            }

            // Parse details and build enriched list
            if (!partsShown && detailsResult.status === 'fulfilled' && detailsResult.value && detailsResult.value.ok) {
                const resJson = detailsResult.value;
                const summaryItems = (resJson && resJson.data) ? resJson.data : [];

                if (summaryItems.length > 0) {
                    const validSummary = summaryItems.find(s => s.product_name && s.product_name !== 'null');
                    if (validSummary) {
                        headerProd   = validSummary.product_name;
                        if (validSummary.client_name) headerClient = validSummary.client_name;
                    }

                    const enriched = summaryItems.map(s => {
                        const mouldNo   = (s.mould_no || s.mouldNo || '').trim();
                        const mouldName = (s.mould_name || s.mouldName || '').trim().toLowerCase();
                        // Active plan for this mould?
                        const ap = activePlans.find(p => (p.mouldNo || p.mould_no || '').trim() === mouldNo);
                        // Completed plan for this mould (match by mould_name since plan_board stores mould_name, not mould_no)
                        const cp = !ap ? completedPlans.find(c =>
                            (c.mould_name || '').trim().toLowerCase() === mouldName
                        ) : null;
                        if (headerProd   === 'Product Name Not Available' && ap && ap.productName) headerProd   = ap.productName;
                        if (headerClient === 'Unknown Client'             && ap && ap.clientName)  headerClient = ap.clientName;
                        return {
                            isSummary:    true,
                            mouldName:    s.mould_name || s.mouldName || (ap ? ap.mouldName : (cp ? cp.mould_name : 'Unknown Mould')),
                            mouldNo,
                            machine:      ap ? ap.machine : (cp ? cp.machine : '-'),
                            jcNo:         ap ? (ap.jcNo || ap.jc_no || ap.job_card_no) : (cp ? cp.job_card_no : (s.jc_no || null)),
                            status:       ap ? ap.status : (cp ? 'COMPLETED' : 'Pending'),
                            wipQty:       ap ? ap.planWipQty : (cp ? cp.plan_wip_qty : 0),
                            planQty:      s.plan_qty || s.qty || (ap ? ap.planQty : (cp ? cp.plan_qty : 0)),
                            balQty:       ap ? ap.balQty : (cp ? Number(cp.bal_qty || 0) : (s.plan_qty || s.qty || 0)),
                            producedQty:  ap ? ap.producedQty : (cp ? Number(cp.produced_qty || 0) : 0),
                            extraQty:     cp ? Number(cp.extra_qty || 0) : 0,
                            completedBy:  cp ? cp.completed_by : null,
                            completedAt:  cp ? cp.completed_at : null,
                            completedPlanId: cp ? (cp.plan_id || cp.id) : null,
                            completedInfo: cp || null,
                            _planObj:     ap
                        };
                    });

                    if (modal.classList.contains('active') &&
                        document.getElementById('om-orderno')?.textContent === orderNo) {
                        _omRenderRows(enriched, orderNo, headerProd, headerClient);
                    }
                }
            }

            // Update history toggle button
            if (modal.classList.contains('active')) {
                const total = completedPlans.length + droppedPlans.length;
                const btn = document.getElementById('om-history-btn');
                if (btn) {
                    btn.dataset.completed = JSON.stringify(completedPlans);
                    btn.dataset.dropped   = JSON.stringify(droppedPlans);
                    if (total === 0) {
                        btn.style.display = 'none';
                    } else {
                        btn.innerHTML = `📋 Show Plan History — <strong>${total}</strong> record${total !== 1 ? 's' : ''} &nbsp;<span style="color:#15803d">(${completedPlans.length} ✅ completed</span>&nbsp;<span style="color:#dc2626">${droppedPlans.length} 🔴 dropped)</span>`;
                        btn.style.color       = '#1e40af';
                        btn.style.borderColor = '#bfdbfe';
                        btn.style.background  = '#eff6ff';
                        btn.style.cursor      = 'pointer';
                    }
                }
            }
        } catch (e) {
            if (e.name !== 'AbortError') console.warn('[OrderModal] fetch failed:', e.message);
            const btn = document.getElementById('om-history-btn');
            if (btn) btn.style.display = 'none';
        }

        // Final: ensure header is set
        if (document.getElementById('om-product')?.textContent === 'Product Name') {
            document.getElementById('om-product').textContent = headerProd;
            document.getElementById('om-client').textContent  = headerClient;
            document.getElementById('om-orderno').textContent = orderNo;
        }

    };

    window.closeOrderModal = function () {
        const modal = document.getElementById('orderDetailModal');
        if (modal) {
            modal.classList.remove('active');
            window.lastClickedPlanId = null; // Clear highlight on close
            setTimeout(() => { modal.style.display = 'none'; window._ddHideDrill(); }, 300);
        }
    };

    // Toggle: show/hide plan history (completed + dropped)
    window.toggleOrderHistory = function () {
        const btn  = document.getElementById('om-history-btn');
        const body = document.getElementById('om-history-body');
        if (!btn || !body) return;

        const isOpen = body.style.display !== 'none';
        if (isOpen) {
            body.style.display = 'none';
            btn.innerHTML = btn.innerHTML.replace('▲ Hide', '📋 Show');
            return;
        }

        const completed = JSON.parse(btn.dataset.completed || '[]');
        const dropped   = JSON.parse(btn.dataset.dropped   || '[]');
        const fmt = (d) => d ? new Date(d).toLocaleString('en-GB', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '–';
        const esc = (s) => (s || '').toString().replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
        const stripMach = (s) => { const t = String(s||'').trim(); return t.includes('>') ? t.split('>').pop().trim() : t; };

        let html = '';

        if (completed.length > 0) {
            html += `<div style="font-size:0.8rem;font-weight:700;color:#15803d;padding:8px 0 4px;border-bottom:2px solid #bbf7d0;margin-bottom:8px">✅ COMPLETED PLANS (${completed.length})</div>
            <table style="width:100%;border-collapse:collapse;font-size:0.82rem;margin-bottom:12px">
                <thead><tr style="background:#f0fdf4;color:#166534">
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #bbf7d0;font-weight:700">Mould / Sub Part</th>
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #bbf7d0;font-weight:700">Machine</th>
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #bbf7d0;font-weight:700">JC Number</th>
                    <th style="padding:6px 8px;text-align:right;border-bottom:1px solid #bbf7d0;font-weight:700">Plan Qty</th>
                    <th style="padding:6px 8px;text-align:right;border-bottom:1px solid #bbf7d0;font-weight:700">Produced</th>
                    <th style="padding:6px 8px;text-align:right;border-bottom:1px solid #bbf7d0;font-weight:700">Bal</th>
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #bbf7d0;font-weight:700">Completed By</th>
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #bbf7d0;font-weight:700">Completed At</th>
                </tr></thead>
                <tbody>${completed.map(c => `<tr style="border-bottom:1px solid #f0fdf4">
                    <td style="padding:5px 8px"><div style="font-weight:600;color:#15803d">${esc(c.mould_name||'-')}</div><div style="font-size:0.75rem;color:#6b7280;font-family:monospace">${esc(c.mould_no||'')}</div></td>
                    <td style="padding:5px 8px;color:#334155;font-weight:600">${esc(stripMach(c.machine)||'–')}${c.transfer_at ? `<div style="font-size:0.72rem;color:#7c3aed">@ ${esc(c.transfer_at)}</div>` : ''}</td>
                    <td style="padding:5px 8px;font-family:monospace;color:#2563eb;font-weight:600;font-size:0.78rem">${esc(c.job_card_no||'—')}</td>
                    <td style="padding:5px 8px;text-align:right;font-weight:700;color:#334155">${Number(c.plan_qty||0).toLocaleString()}${window.jmsWipTag(c.plan_wip_qty)}</td>
                    <td style="padding:5px 8px;text-align:right;font-weight:700;color:#16a34a">${Number(c.produced_qty||0).toLocaleString()}${Number(c.extra_qty||0)>0?`<div style="font-size:0.7rem;color:#15803d;font-weight:700">+${Number(c.extra_qty).toLocaleString()} extra</div>`:''}</td>
                    <td style="padding:5px 8px;text-align:right;font-weight:700;color:${Number(c.bal_qty||0)>0?'#f59e0b':'#10b981'}">${Number(c.bal_qty||0).toLocaleString()}</td>
                    <td style="padding:5px 8px;color:#64748b">${esc(c.completed_by||'–')}</td>
                    <td style="padding:5px 8px;color:#64748b;white-space:nowrap">${fmt(c.completed_at)}</td>
                </tr>`).join('')}</tbody>
            </table>`;
        }

        if (dropped.length > 0) {
            html += `<div style="font-size:0.8rem;font-weight:700;color:#dc2626;padding:${completed.length > 0 ? '12' : '8'}px 0 4px;border-bottom:2px solid #fecaca;margin-bottom:8px">🔴 DROPPED PLANS (${dropped.length})</div>
            <table style="width:100%;border-collapse:collapse;font-size:0.82rem">
                <thead><tr style="background:#fef2f2;color:#991b1b">
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #fecaca;font-weight:700">Mould / Sub Part</th>
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #fecaca;font-weight:700">Remarks</th>
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #fecaca;font-weight:700">Dropped By</th>
                    <th style="padding:6px 8px;text-align:left;border-bottom:1px solid #fecaca;font-weight:700">Dropped At</th>
                </tr></thead>
                <tbody>${dropped.map(d => `<tr style="border-bottom:1px solid #fef2f2">
                    <td style="padding:5px 8px"><div style="font-weight:600;color:#dc2626">${esc(d.mould_name||'-')}</div><div style="font-size:0.75rem;color:#6b7280;font-family:monospace">${esc(d.mould_no||'')}</div></td>
                    <td style="padding:5px 8px;color:#7f1d1d;font-style:italic">${esc(d.remarks||'No remarks')}</td>
                    <td style="padding:5px 8px;color:#64748b">${esc(d.dropped_by||'User')}</td>
                    <td style="padding:5px 8px;color:#64748b;white-space:nowrap">${fmt(d.created_at)}</td>
                </tr>`).join('')}</tbody>
            </table>`;
        }

        if (!html) html = '<div style="color:#94a3b8;text-align:center;padding:20px;font-size:0.85rem">No completed or dropped plans for this order.</div>';

        body.innerHTML = html;
        body.style.display = '';
        btn.innerHTML = btn.innerHTML.replace('📋 Show', '▲ Hide');
    };

    /* ================================================================
       DRILL-DOWN LOGIC
       Level 1: Plans list (default modal view)
       Level 2: JC click → colour-wise Plan/Produce/Bal
       Level 3: Colour click → shift-wise totals
       Level 4: Shift click → hourly entries
    ================================================================ */
    window._ddState = { jcNo: '', planId: '', orderNo: '', data: null, colour: null, shift: null };
    const COLOUR_PALETTE = ['#3b82f6','#ef4444','#f59e0b','#10b981','#8b5cf6','#ec4899','#06b6d4','#84cc16','#f97316','#6366f1'];
    let _ddColourIndex = {};

    function _ddColour(name) {
        if (!_ddColourIndex[name]) {
            const keys = Object.keys(_ddColourIndex);
            _ddColourIndex[name] = COLOUR_PALETTE[keys.length % COLOUR_PALETTE.length];
        }
        return _ddColourIndex[name];
    }

    function _ddShowPlans() {
        document.getElementById('om-plans-area').style.display = '';
        const dd = document.getElementById('om-dd-area');
        dd.style.display = 'none';
    }
    window._ddHideDrill = _ddShowPlans;

    function _ddShowDrill() {
        document.getElementById('om-plans-area').style.display = 'none';
        const dd = document.getElementById('om-dd-area');
        dd.style.display = 'flex';
        dd.style.flexDirection = 'column';
        dd.style.flex = '1';
        dd.style.overflow = 'hidden';
    }

    function _ddN(n) { return Number(n || 0).toLocaleString(); }
    function _ddMins(m) {
        const v = Number(m || 0);
        if (!v) return '–';
        const h = Math.floor(v / 60), mi = v % 60;
        return h ? `${h}h ${mi}m` : `${mi}m`;
    }
    function _ddFmtDate(d) {
        if (!d) return '–';
        try { return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' }); } catch { return d; }
    }

    function _ddBreadcrumb(levels) {
        const el = document.getElementById('om-dd-breadcrumb');
        el.innerHTML = levels.map((l, i) => {
            const isLast = i === levels.length - 1;
            return (i > 0 ? '<span class="sep">›</span>' : '') +
                `<span class="dd-crumb ${isLast ? 'active' : ''}" ${!isLast ? `onclick="(${l.fn})()"` : ''}>${l.label}</span>`;
        }).join('');
    }

    /* Level 2: Colour-wise breakdown */
    window.openJcDrilldown = async function (jcLabel, jcNo, planId, orderNo) {
        _ddColourIndex = {};
        window._ddState = { jcNo: jcNo || jcLabel, planId, orderNo, data: null, colour: null, shift: null };
        _ddShowDrill();
        const body = document.getElementById('om-dd-body');
        body.innerHTML = `<div class="dd-loading"><i class="bi bi-arrow-repeat spin"></i> Loading production data…</div>`;
        _ddBreadcrumb([
            { label: '← All Plans', fn: 'window._ddHideDrill' },
            { label: `JC: ${jcLabel}`, fn: '' }
        ]);

        try {
            const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
            const qs = new URLSearchParams();
            if (planId) qs.set('planId', planId);
            if (orderNo) qs.set('orderNo', orderNo);
            const res = await api.get('/dpr/plan-drilldown?' + qs.toString());
            if (!res || !res.ok) throw new Error(res?.error || 'Failed');
            window._ddState.data = res.data;
            window._ddState.grants = await _eqaFetchGrants(planId || res.data?.planId);
            _ddRenderColours(res.data);
        } catch (e) {
            body.innerHTML = `<div class="dd-empty">Error: ${escHtml(e.message)}</div>`;
        }
    };

    /* ── Extra Qty Allowances (PPC override of 2% colour cap) ────────── */
    // Only Superadmin, Admin and Sr. PPC Manager may grant extra qty (keep in sync with canGrantExtraQty).
    const EQA_ROLES = ['superadmin', 'admin', 'sr_ppc_manager'];
    function _eqaUser() {
        try { return (window.JPSMS && window.JPSMS.auth.getUser()) || {}; } catch (_) { return {}; }
    }
    // Normalise like the server (normalizeApprovalRoleCode): roles created as
    // "Sr. PPC Manager" are stored as sr__ppc_manager.
    function _eqaRole() {
        return String(_eqaUser().role_code || '').toLowerCase().replace(/&/g, 'and')
            .replace(/[^a-z0-9]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    }
    function _eqaCanAllow() {
        const byRole = () => { const role = _eqaRole(); return EQA_ROLES.includes(role) || role === 'senior_ppc_manager'; };
        // Special right "planning.extra_qty" (User Management); the role list is the fallback.
        const auth = window.JPSMS && window.JPSMS.auth;
        return (auth && auth.hasRight) ? auth.hasRight('planning.extra_qty', byRole) : byRole();
    }
    // Only Admin / Superadmin may DELETE an allowance (removing it lowers the cap).
    function _eqaCanDelete() {
        const role = String(_eqaUser().role_code || '').toLowerCase();
        return role === 'admin' || role === 'superadmin';
    }
    // Soft-delete one grant, then refresh the modal + colour table.
    window._eqaDeleteGrant = async function (id, colourIdx) {
        if (!id) return;
        if (!confirm('Delete this extra-qty allowance? This lowers the colour cap by that amount.')) return;
        try {
            const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
            const res = await api.delete('/extra-qty/' + encodeURIComponent(id));
            if (!res || !res.ok) throw new Error(res?.error || 'Delete failed');
            const planId = window._ddState.data?.planId || window._ddState.planId;
            window._ddState.grants = await _eqaFetchGrants(planId);
            _ddRenderColours(window._ddState.data);
            // Re-open the modal so the updated history is visible immediately.
            if (typeof colourIdx === 'number') window.openExtraQtyModal(colourIdx);
        } catch (e) {
            alert(e.message || 'Delete failed');
        }
    };
    // Returns { COLOUR_UPPER: { extra, grants:[...] } }
    async function _eqaFetchGrants(planId) {
        if (!planId) return {};
        try {
            const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
            const fid = window._ddState.data?.factoryId; // the plan's own factory (plan IDs repeat per factory)
            const res = await api.get('/extra-qty?plan_id=' + encodeURIComponent(planId) + (fid ? '&factory_id=' + encodeURIComponent(fid) : ''));
            const map = {};
            (res && res.ok ? res.data : []).forEach(g => {
                const k = String(g.colour || '').trim().toUpperCase();
                if (!map[k]) map[k] = { extra: 0, grants: [] };
                map[k].extra += Number(g.extra_qty || 0);
                map[k].grants.push(g);
            });
            return map;
        } catch (_) { return {}; }
    }
    function _eqaEsc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g,
            c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    }

    window.openExtraQtyModal = function (colourIdx) {
        const colour = (window._ddColourLookup || [])[colourIdx];
        if (colour === undefined) return;
        const planId = window._ddState.data?.planId || window._ddState.planId;
        const cData = (window._ddState.data?.colours || []).find(c => c.colour === colour) || {};
        const g = (window._ddState.grants || {})[String(colour).trim().toUpperCase()] || { extra: 0, grants: [] };
        const cap = Math.floor(Number(cData.planQty || 0) * 1.02) + g.extra;

        let m = document.getElementById('eqa-modal');
        if (m) m.remove();
        m = document.createElement('div');
        m.id = 'eqa-modal';
        m.className = 'om-backdrop active';
        m.style.cssText = 'display:flex;z-index:100001';
        const canDelete = _eqaCanDelete();
        const histRows = g.grants.map(x =>
            `<tr><td>+${Number(x.extra_qty).toLocaleString()}</td>
                 <td>${_eqaEsc(x.allowed_by)} <span style="color:#94a3b8">(${_eqaEsc(x.allowed_role)})</span></td>
                 <td>${x.allowed_at ? new Date(x.allowed_at).toLocaleString('en-IN', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' }) : '–'}</td>
                 <td style="max-width:180px;word-wrap:break-word">${_eqaEsc(x.remarks)}</td>
                 ${canDelete ? `<td style="text-align:center"><button onclick="window._eqaDeleteGrant(${Number(x.id)}, ${colourIdx})" title="Delete this allowance"
                       style="border:1px solid #fecaca;background:#fef2f2;color:#dc2626;border-radius:6px;padding:3px 7px;font-size:0.72rem;font-weight:800;cursor:pointer;white-space:nowrap">
                       <i class="bi bi-trash"></i> Delete</button></td>` : ''}</tr>`).join('');
        m.innerHTML = `
          <div style="background:#fff;border-radius:14px;max-width:520px;width:94%;max-height:88vh;overflow:auto;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.3)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
              <div style="font-weight:800;font-size:1rem;color:#1e293b">
                <i class="bi bi-unlock-fill" style="color:#7c3aed"></i> Allow Extra Qty — ${_eqaEsc(colour)}
              </div>
              <button onclick="document.getElementById('eqa-modal').remove()" style="border:none;background:none;font-size:1.4rem;cursor:pointer;color:#64748b">&times;</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;font-size:0.78rem">
              <span style="background:#f5f3ff;color:#7c3aed;border:1px solid #c4b5fd;border-radius:6px;padding:3px 10px;font-weight:700;font-family:monospace">Plan: ${_eqaEsc(planId || '–')}</span>
              <span style="background:#f1f5f9;border-radius:6px;padding:3px 10px;font-weight:700">Plan Qty: ${Number(cData.planQty || 0).toLocaleString()}</span>
              <span style="background:#f0fdf4;color:#16a34a;border-radius:6px;padding:3px 10px;font-weight:700">Produced: ${Number(cData.producedQty || 0).toLocaleString()}</span>
              <span style="background:#fff7ed;color:#c2410c;border-radius:6px;padding:3px 10px;font-weight:700">Current Cap (102% + extra): ${cap.toLocaleString()}</span>
            </div>
            <label style="font-size:0.78rem;font-weight:700;color:#475569">Extra Qty to allow *</label>
            <input id="eqa-qty" type="number" min="1" inputmode="numeric" style="width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;margin:4px 0 10px;font-size:0.95rem" placeholder="e.g. 500">
            <label style="font-size:0.78rem;font-weight:700;color:#475569">Remarks — why is extra allowed? *</label>
            <textarea id="eqa-remarks" rows="3" style="width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;margin:4px 0 4px;font-size:0.88rem;resize:vertical" placeholder="e.g. Client approved 5% overrun on this order"></textarea>
            <div id="eqa-err" style="color:#dc2626;font-size:0.78rem;font-weight:700;min-height:18px"></div>
            <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:6px">
              <button onclick="document.getElementById('eqa-modal').remove()" style="padding:8px 16px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;font-weight:700;cursor:pointer">Cancel</button>
              <button id="eqa-save" style="padding:8px 18px;border-radius:8px;border:none;background:#7c3aed;color:#fff;font-weight:800;cursor:pointer">
                <i class="bi bi-check-lg"></i> Allow Extra
              </button>
            </div>
            ${g.grants.length ? `
            <div style="margin-top:14px;border-top:1px solid #e2e8f0;padding-top:10px">
              <div style="font-size:0.78rem;font-weight:800;color:#64748b;margin-bottom:6px">Previous allowances for this colour</div>
              <table class="dd-table" style="font-size:0.8rem"><thead><tr><th>Qty</th><th>Allowed By</th><th>When</th><th>Why</th>${canDelete ? '<th>Action</th>' : ''}</tr></thead>
              <tbody>${histRows}</tbody></table>
            </div>` : ''}
          </div>`;
        document.body.appendChild(m);
        m.addEventListener('click', e => { if (e.target === m) m.remove(); });

        document.getElementById('eqa-save').addEventListener('click', async () => {
            const qty = Math.floor(Number(document.getElementById('eqa-qty').value));
            const remarks = document.getElementById('eqa-remarks').value.trim();
            const err = document.getElementById('eqa-err');
            err.textContent = '';
            if (!Number.isFinite(qty) || qty <= 0) { err.textContent = 'Enter a positive extra qty.'; return; }
            if (!remarks) { err.textContent = 'Remarks are required — state why extra is allowed.'; return; }
            const btn = document.getElementById('eqa-save');
            btn.disabled = true; btn.textContent = 'Saving…';
            try {
                const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
                const res = await api.post('/extra-qty/allow', {
                    plan_id: planId, order_no: window._ddState.data?.orderNo, colour, extra_qty: qty, remarks,
                    session: { username: _eqaUser().username }
                });
                if (!res || !res.ok) throw new Error(res?.error || 'Failed');
                m.remove();
                // Refresh grants + re-render colour table so the new grant shows immediately
                window._ddState.grants = await _eqaFetchGrants(planId);
                _ddRenderColours(window._ddState.data);
            } catch (e2) {
                err.textContent = e2.message || 'Save failed';
                btn.disabled = false; btn.innerHTML = '<i class="bi bi-check-lg"></i> Allow Extra';
            }
        });
    };

    function _ddRenderColours(data) {
        const body = document.getElementById('om-dd-body');
        const { colours = [], planWipQty = 0, planQty = 0, producedQty = 0, balQty = 0, totalReject = 0, mouldName = '',
                planId = '', orderQty = 0 } = data;
        const jcLabel = window._ddState.jcNo;

        _ddBreadcrumb([
            { label: '← All Plans', fn: 'window._ddHideDrill' },
            { label: `JC: ${jcLabel}`, fn: '' }
        ]);

        const canAllow = _eqaCanAllow();
        // Pieces made over plan. Counted colour by colour, so one colour's extra never hides
        // another's balance; a plan without a full colour split is counted as a whole.
        const extraOf = c => (c.planQty > 0 ? Math.max(0, c.producedQty - c.planQty) : 0);
        const perColour = colours.length > 0
            && colours.every(c => c.planQty > 0 || !c.producedQty)
            && colours.reduce((s, c) => s + c.planQty, 0) === planQty;
        const totalExtra = perColour ? colours.reduce((s, c) => s + extraOf(c), 0) : (planQty > 0 ? Math.max(0, producedQty - planQty) : 0);
        const totalBal = perColour ? colours.reduce((s, c) => s + c.balQty, 0) : balQty;
        const balHtml = (bal, extra) => `${_ddN(bal)}${extra > 0 ? `<div style="font-size:0.75rem;font-weight:800;color:#2563eb;white-space:nowrap">+${_ddN(extra)} extra</div>` : ''}`;
        const grants = window._ddState.grants || {};
        let colourRows = '';
        if (colours.length === 0) {
            colourRows = `<tr><td colspan="${canAllow ? 8 : 7}" class="dd-empty">No colour plan or production entries found for this plan.</td></tr>`;
        } else {
            // Store colour names in a lookup so onclick uses an index — no string escaping needed
            window._ddColourLookup = colours.map(c => c.colour);
            colourRows = colours.map((c, i) => {
                const dotColor = _ddColour(c.colour);
                const pct = c.planQty > 0 ? Math.round((c.producedQty / c.planQty) * 100) : (c.producedQty > 0 ? 100 : 0);
                const bar = c.planQty > 0
                    ? `<div style="background:#e2e8f0;border-radius:3px;height:4px;margin-top:4px;overflow:hidden"><div style="width:${Math.min(pct,100)}%;height:4px;background:${dotColor};border-radius:3px"></div></div>`
                    : '';
                const g = grants[String(c.colour).trim().toUpperCase()];
                const extraCell = g && g.extra > 0
                    ? `<span title="${_eqaEsc(g.grants.map(x => '+' + x.extra_qty + ' by ' + x.allowed_by + ' — ' + x.remarks).join('\n'))}"
                             style="background:#f5f3ff;color:#7c3aed;border:1px solid #c4b5fd;border-radius:6px;padding:2px 8px;font-weight:800;font-size:0.75rem;white-space:nowrap">
                          +${_ddN(g.extra)} <span style="font-weight:600;color:#8b5cf6">by ${_eqaEsc(g.grants[0].allowed_by)}${g.grants.length > 1 ? ' +' + (g.grants.length - 1) : ''}</span>
                       </span>`
                    : '<span class="dim">–</span>';
                const allowBtn = canAllow
                    ? `<td class="num"><button data-eqa="${i}" title="Allow extra qty beyond the 2% cap"
                           style="border:1px solid #c4b5fd;background:#faf5ff;color:#7c3aed;border-radius:6px;padding:3px 8px;font-size:0.72rem;font-weight:800;cursor:pointer;white-space:nowrap">
                           <i class="bi bi-unlock"></i> Allow</button></td>`
                    : '';
                return `<tr class="clickable" data-cidx="${i}">
                    <td>
                        <span class="dd-colour-dot" style="background:${dotColor}"></span>
                        <strong>${c.colour}</strong>
                    </td>
                    <td class="num">${_ddN(c.planQty)}${window.jmsWipTag(c.wipQty)}</td>
                    <td class="num" style="color:#16a34a">${_ddN(c.producedQty)}${bar}</td>
                    <td class="num" style="color:${c.balQty > 0 ? '#f59e0b' : '#10b981'}">${balHtml(c.balQty, extraOf(c))}</td>
                    <td class="num" style="color:#2563eb">${extraOf(c) > 0 ? '+' + _ddN(extraOf(c)) : '<span class="dim">–</span>'}</td>
                    <td class="num dim">${pct}%</td>
                    <td class="num">${extraCell}</td>
                    ${allowBtn}
                </tr>`;
            }).join('');
        }

        body.innerHTML = `<div class="dd-panel">
            ${(planId || orderQty > 0) ? `
            <div style="padding:10px 16px 0;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                ${planId ? `<span style="font-family:monospace;font-size:0.78rem;font-weight:800;color:#7c3aed;background:#f5f3ff;padding:3px 10px;border-radius:6px;border:1px solid #c4b5fd;">Plan ID: ${planId}</span>` : ''}
                ${orderQty > 0 ? `<span style="font-size:0.78rem;font-weight:800;color:#0369a1;background:#e0f2fe;padding:3px 10px;border-radius:6px;border:1px solid #7dd3fc;">OR Qty: ${_ddN(orderQty)}</span>` : ''}
            </div>` : ''}
            <div class="dd-summary-bar">
                <div class="dd-stat"><div class="dd-stat-label">Plan Qty</div><div class="dd-stat-val" style="color:#1e293b">${_ddN(planQty)}${window.jmsWipTag(planWipQty)}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Produced</div><div class="dd-stat-val" style="color:#16a34a">${_ddN(producedQty)}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Balance</div><div class="dd-stat-val" style="color:${totalBal > 0 ? '#f59e0b' : '#10b981'}">${balHtml(totalBal, totalExtra)}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Extra Made</div><div class="dd-stat-val" style="color:${totalExtra > 0 ? '#2563eb' : '#94a3b8'}">${totalExtra > 0 ? '+' + _ddN(totalExtra) : '0'}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Rejection</div><div class="dd-stat-val" style="color:#ef4444">${_ddN(totalReject)}</div></div>
            </div>
            <div style="padding:16px">
                <div style="font-size:0.8rem;color:#64748b;margin-bottom:8px;font-weight:600">
                    <i class="bi bi-palette-fill" style="color:#8b5cf6;margin-right:4px"></i>
                    Click on a colour to see shift-wise breakdown
                </div>
                <div class="om-table-card">
                    <table class="dd-table">
                        <thead><tr>
                            <th>Colour</th><th class="num">Plan Qty</th>
                            <th class="num">Produced</th><th class="num">Balance</th><th class="num">Extra Made</th><th class="num">%</th>
                            <th class="num">Extra Allowed</th>${canAllow ? '<th class="num">PPC</th>' : ''}
                        </tr></thead>
                        <tbody>${colourRows}</tbody>
                    </table>
                </div>
            </div>
        </div>`;
        // Wire up colour row clicks via event delegation (avoids inline JS with user data)
        body.querySelectorAll('tr[data-cidx]').forEach(tr => {
            tr.addEventListener('click', () => {
                const idx = Number(tr.dataset.cidx);
                const col = (window._ddColourLookup || [])[idx];
                if (col !== undefined) window._ddOpenShifts(col);
            });
        });
        // Allow Extra buttons — stopPropagation so the row's shift drill-down doesn't open
        body.querySelectorAll('button[data-eqa]').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                window.openExtraQtyModal(Number(btn.dataset.eqa));
            });
        });
    }

    /* Level 3: Shift-wise totals for a colour */
    window._ddOpenShifts = function (colourName) {
        const data = window._ddState.data;
        if (!data) return;
        window._ddState.colour = colourName;
        const jcLabel = window._ddState.jcNo;
        const colourData = data.colours.find(c => c.colour === colourName);
        if (!colourData) return;

        _ddBreadcrumb([
            { label: '← All Plans',      fn: 'window._ddHideDrill' },
            { label: `JC: ${jcLabel}`,   fn: 'window._ddBackToColours' },
            { label: colourName,          fn: '' }
        ]);

        const { shifts = [] } = colourData;
        const dotColor = _ddColour(colourName);
        let shiftRows = '';

        if (shifts.length === 0) {
            shiftRows = `<tr><td colspan="5" class="dd-empty">No shift entries found.</td></tr>`;
        } else {
            shiftRows = shifts.map(s => {
                const shiftKey = `${s.shift}||${s.date}`;
                const dayNight = s.shift === 'Day'
                    ? `<span style="color:#f59e0b;font-weight:700">☀ Day</span>`
                    : `<span style="color:#6366f1;font-weight:700">🌙 Night</span>`;
                return `<tr class="clickable" data-shift="${s.shift}" data-date="${s.date}">
                    <td>${dayNight}</td>
                    <td>${_ddFmtDate(s.date)}</td>
                    <td class="num" style="color:#16a34a"><strong>${_ddN(s.goodQty)}</strong></td>
                    <td class="num" style="color:#ef4444">${_ddN(s.rejectQty)}</td>
                    <td class="num dim">${_ddMins(s.downtimeMin)}</td>
                </tr>`;
            }).join('');
        }

        const totalGood = shifts.reduce((s, r) => s + r.goodQty, 0);
        const totalRej  = shifts.reduce((s, r) => s + r.rejectQty, 0);
        const totalDt   = shifts.reduce((s, r) => s + r.downtimeMin, 0);

        const body = document.getElementById('om-dd-body');
        body.innerHTML = `<div class="dd-panel">
            <div class="dd-summary-bar">
                <div class="dd-stat">
                    <div class="dd-stat-label"><span class="dd-colour-dot" style="background:${dotColor}"></span>${colourName}</div>
                    <div class="dd-stat-val" style="color:#1e293b">${shifts.length} shift(s)</div>
                </div>
                <div class="dd-stat"><div class="dd-stat-label">Total Produced</div><div class="dd-stat-val" style="color:#16a34a">${_ddN(totalGood)}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Total Reject</div><div class="dd-stat-val" style="color:#ef4444">${_ddN(totalRej)}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Total Downtime</div><div class="dd-stat-val" style="color:#64748b">${_ddMins(totalDt)}</div></div>
            </div>
            <div style="padding:16px">
                <div style="font-size:0.8rem;color:#64748b;margin-bottom:8px;font-weight:600">
                    <i class="bi bi-calendar2-week-fill" style="color:#3b82f6;margin-right:4px"></i>
                    Click on a shift to see hourly entries
                </div>
                <div class="om-table-card">
                    <table class="dd-table">
                        <thead><tr>
                            <th>Shift</th><th>Date</th>
                            <th class="num">Good Qty</th><th class="num">Reject</th><th class="num">Downtime</th>
                        </tr></thead>
                        <tbody>${shiftRows}</tbody>
                    </table>
                </div>
            </div>
        </div>`;
        // Wire up shift row clicks via event delegation (data-shift and data-date are safe enum/date strings)
        const _cn = colourName; // captured in closure — never put user data in inline onclick
        body.querySelectorAll('tr[data-shift]').forEach(tr => {
            tr.addEventListener('click', () => window._ddOpenHourly(_cn, tr.dataset.shift, tr.dataset.date));
        });
    };
    window._ddBackToColours = function () { _ddRenderColours(window._ddState.data); };

    /* Level 4: Hourly entries for a colour + shift + date */
    window._ddOpenHourly = function (colourName, shift, date) {
        const data = window._ddState.data;
        if (!data) return;
        window._ddState.shift = { shift, date };
        const jcLabel = window._ddState.jcNo;
        const colourData = data.colours.find(c => c.colour === colourName);
        if (!colourData) return;
        const shiftData = colourData.shifts.find(s => s.shift === shift && s.date === date);
        if (!shiftData) return;

        _ddBreadcrumb([
            { label: '← All Plans',    fn: 'window._ddHideDrill' },
            { label: `JC: ${jcLabel}`, fn: 'window._ddBackToColours' },
            { label: colourName,       fn: `window._ddOpenShifts(window._ddState.colour)` },
            { label: `${shift} – ${_ddFmtDate(date)}`, fn: '' }
        ]);

        const entries = shiftData.entries || [];
        const dotColor = _ddColour(colourName);
        const dayNight = shift === 'Day'
            ? `<span style="color:#f59e0b;font-weight:700">☀ Day Shift</span>`
            : `<span style="color:#6366f1;font-weight:700">🌙 Night Shift</span>`;

        let rows = '';
        if (entries.length === 0) {
            rows = `<tr><td colspan="6" class="dd-empty">No hourly entries found.</td></tr>`;
        } else {
            rows = entries.map(e => {
                const timeStr = e.createdAt
                    ? new Date(e.createdAt).toLocaleTimeString('en-IN', { hour:'2-digit', minute:'2-digit' })
                    : '–';
                const etBadge = e.entryType && e.entryType !== 'MAIN'
                    ? `<span style="font-size:0.7rem;background:#fef3c7;color:#92400e;border-radius:3px;padding:1px 4px;margin-left:4px">${e.entryType}</span>`
                    : '';
                return `<tr>
                    <td><strong style="font-family:monospace">${e.hourSlot || '–'}</strong></td>
                    <td class="num" style="color:#16a34a;font-size:1rem"><strong>${_ddN(e.goodQty)}</strong></td>
                    <td class="num" style="color:#ef4444">${_ddN(e.rejectQty)}</td>
                    <td class="num dim">${_ddMins(e.downtimeMin)}</td>
                    <td style="font-size:0.82rem">${e.enteredBy || '–'}${etBadge}<br><span class="dim">${timeStr}</span></td>
                    <td style="font-size:0.8rem;color:#64748b;max-width:160px;word-wrap:break-word">${e.remarks || '–'}</td>
                </tr>`;
            }).join('');
        }

        const totalG = entries.reduce((s, e) => s + e.goodQty, 0);
        const totalR = entries.reduce((s, e) => s + e.rejectQty, 0);
        const totalD = entries.reduce((s, e) => s + e.downtimeMin, 0);

        const body = document.getElementById('om-dd-body');
        body.innerHTML = `<div class="dd-panel">
            <div class="dd-summary-bar">
                <div class="dd-stat">
                    <div class="dd-stat-label"><span class="dd-colour-dot" style="background:${dotColor}"></span>${colourName} · ${dayNight}</div>
                    <div class="dd-stat-val" style="color:#1e293b">${entries.length} hour slot(s)</div>
                </div>
                <div class="dd-stat"><div class="dd-stat-label">Total Good</div><div class="dd-stat-val" style="color:#16a34a">${_ddN(totalG)}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Total Reject</div><div class="dd-stat-val" style="color:#ef4444">${_ddN(totalR)}</div></div>
                <div class="dd-stat"><div class="dd-stat-label">Downtime</div><div class="dd-stat-val" style="color:#64748b">${_ddMins(totalD)}</div></div>
            </div>
            <div style="padding:16px">
                <div style="font-size:0.8rem;color:#64748b;margin-bottom:8px;font-weight:600">
                    <i class="bi bi-clock-history" style="color:#10b981;margin-right:4px"></i>
                    Hourly entries for ${colourName} — ${shift} Shift, ${_ddFmtDate(date)}
                </div>
                <div class="om-table-card">
                    <table class="dd-table">
                        <thead><tr>
                            <th>Hour Slot</th><th class="num">Good Qty</th>
                            <th class="num">Reject</th><th class="num">Downtime</th>
                            <th>Entered By</th><th>Remarks</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>
        </div>`;
    };

    // --- Helper for Actions (v55) ---
    window._tlMap = {};
    window._tlComplete = function (id) {
        try {
            const p = window._tlMap[id];
            if (!p) return alert('Plan data missing for id: ' + id);
            if (window.openCompletePlanModal) {
                // Pass null for jsonRow — openCompletePlanModal will look up from _tlMap directly.
                // This avoids JSON.stringify on plan objects that contain Date instances,
                // which throws RangeError if any date is Invalid (new Date(NaN)).
                window.openCompletePlanModal(id, null);
            } else {
                alert('Complete Modal not found');
            }
        } catch (e) {
            console.error(e);
            alert('Timeline complete error: ' + e.message);
        }
    };

    window._tlStart = async function (id) {
        // P1: JC Guard — Job Card must be linked before activating/starting a plan
        const plan = (window._tlMap && window._tlMap[id]) ||
                     (window.allMasterPlans || []).find(p => String(p.id) === String(id));
        if (plan) {
            const jcLinked = plan.jcNo || plan.jc_no || plan.job_card_no || '';
            const jcGiven  = plan.job_card_given;
            const jcApproval = String(plan.jcApprovalStatus || plan.jc_approval_status || 'PENDING').toUpperCase();
            if (!jcLinked || !jcGiven || jcApproval !== 'APPROVED') {
                const missing = !jcLinked ? 'Job Card number is not linked to this plan.'
                              : jcApproval !== 'APPROVED'
                                ? (jcApproval === 'PPC_APPROVED' ? 'Moulding approval is pending.'
                                   : jcApproval === 'REJECTED' ? 'this plan was REJECTED.'
                                   : 'PPC and Moulding approvals are pending.')
                              : 'Job Card has not been marked as "JC Given".';
                alert(`Cannot start plan — ${missing}\n\nLink a Job Card, complete PPC + Moulding approval, and mark JC Given before starting.`);
                return;
            }
        }

        if (!confirm('Start this plan now?')) return;
        try {
            const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
            const res = await api.post('/planning/run', { rowId: id });
            if (res && res.ok) {
                if (window.JPSMS && window.JPSMS.toast) window.JPSMS.toast('Plan started successfully!', 'success');
                if (typeof loadTimeline === 'function') loadTimeline();
                else if (typeof window.superLoadTimeline === 'function') window.superLoadTimeline();
            } else {
                alert(res?.error || 'Failed to start plan');
            }
        } catch (e) {
            console.error(e);
            alert('Error starting plan: ' + e.message);
        }
    };

    // --- 1. Render Logic (Renamed v53 - Forecast Support) ---
    window.superRenderTimelineRows = function (machines, cutoffTime) {
        window._tlMap = {}; // Reset Cache
        const con = document.getElementById('timelineContainer');
        con.style.cssText = 'display:flex; flex-direction:column; gap:12px; background:#f1f5f9; padding:8px 4px; margin-bottom:80px;';

        if (!machines || machines.length === 0) {
            con.innerHTML = '<div class="text-muted p-4 text-center" style="background:#fff; border-radius:8px; border:1px dashed #cbd5e1;">No machines match criteria</div>';
            return;
        }

        // Sort Machines — Building → Line → Machine Number (shared comparator)
        machines.sort(window.tlMachineSort);

        machines.forEach(m => {
            let mPlans = window.timelineGroups[m.code] || [];
            // Full queue snapshot (before any forecast cutoff) for an accurate load total
            const fullMPlans = mPlans.slice();
            mPlans.forEach(p => window._tlMap[p.id] = p);

            // --- FORECAST CLIP ---
            if (cutoffTime) {
                // Show plans that start before the cutoff.
                // Note: We keep "Running" plans even if they started long ago, because they are active now.
                // We basically just chop off the "Future" beyond the window.
                mPlans = mPlans.filter(p => {
                    const startInfo = p._rippledStartRaw ? p._rippledStartRaw.getTime() : 0;
                    return startInfo < cutoffTime; // Keep if it starts before the limit
                });
            }

            // --- PRIORITY VIEW CLIP ---
            // When Priority View is active, show ONLY plans that have a priority (P1-P4) assigned.
            // Non-priority plans are hidden entirely within each machine row.
            if (document.getElementById('filt-priority-view')?.checked) {
                mPlans = mPlans.filter(p => !!p.machinePriority);
            }

            // --- PENDING-APPROVAL VIEW CLIP ---
            // Show ONLY plans still awaiting PPC / Moulding approval (PENDING / PPC_APPROVED).
            if (document.getElementById('filt-approval-pending')?.checked) {
                mPlans = mPlans.filter(p => window.tlIsApprovalPending(p));
            }

            mPlans.sort((a, b) => {
                const isRunA = (a.status || '').toLowerCase() === 'running';
                const isRunB = (b.status || '').toLowerCase() === 'running';
                if (isRunA && !isRunB) return -1;
                if (!isRunA && isRunB) return 1;
                const priOrder = { P1: 1, P2: 2, P3: 3, P4: 4 };
                const priA = priOrder[a.machinePriority] || 999;
                const priB = priOrder[b.machinePriority] || 999;
                if (priA !== priB) return priA - priB;
                const seqDiff = (Number(a.seq || 0) - Number(b.seq || 0));
                if (seqDiff) return seqDiff;
                const startA = a.startDate ? new Date(a.startDate).getTime() : 0;
                const startB = b.startDate ? new Date(b.startDate).getTime() : 0;
                if (startA !== startB) return startA - startB;
                return Number(a.id || 0) - Number(b.id || 0);
            });

            // Push plans with BAL ≤ 0 (fully/over-produced) to the end.
            // Running plans are exempt so the active job always stays visible first.
            mPlans.sort((a, b) => {
                const aLast = (Number(a.balQty) || 0) <= 0 && (a.status || '').toLowerCase() !== 'running';
                const bLast = (Number(b.balQty) || 0) <= 0 && (b.status || '').toLowerCase() !== 'running';
                if (aLast !== bLast) return aLast ? 1 : -1;
                return 0;
            });

            window.timelineGroups[m.code] = mPlans;

            const formatLoadDuration = (ms) => {
                if (!Number.isFinite(ms) || ms <= 0) return '0m';
                const d = Math.floor(ms / 86400000);
                const h = Math.floor((ms % 86400000) / 3600000);
                const mi = Math.floor((ms % 3600000) / 60000);
                if (d > 0) return `${d}d ${h}h`;
                if (h > 0) return `${h}h ${mi}m`;
                return `${Math.max(1, mi)}m`;
            };

            // Load = time from NOW until the machine finishes its FULL queue.
            // Plans ripple contiguously from now, so load = (latest plan end) − now.
            // (Summing end−start would wrongly include the running plan's already-
            // elapsed time, overstating load vs the per-card "finishes in" badges.)
            const _nowLoadTs = Date.now();
            let _maxLoadEnd = 0;
            fullMPlans.forEach(p => {
                const end = p._rippledEndRaw ? p._rippledEndRaw.getTime() : 0;
                if (Number.isFinite(end) && end > _maxLoadEnd) _maxLoadEnd = end;
            });
            const totalLoadMs = _maxLoadEnd > _nowLoadTs ? (_maxLoadEnd - _nowLoadTs) : 0;
            const isOverloaded = totalLoadMs > (30 * 86400000); // more than 30 days of load

            // STD plan-time totals across the machine's full queue (independent of ripple/now).
            let _stdBalTotalMs = 0, _stdFullTotalMs = 0;
            fullMPlans.forEach(p => {
                if (Number.isFinite(p._stdBalMs)) _stdBalTotalMs += p._stdBalMs;
                if (Number.isFinite(p._stdTotalMs)) _stdFullTotalMs += p._stdTotalMs;
            });

            // ROW
            const row = document.createElement('div');
            row.className = 'timeline-row';
            row.style.background = '#fff';
            row.style.borderRadius = '8px';
            row.style.boxShadow = '0 1px 2px rgba(0,0,0,0.05)';
            row.style.border = '1px solid #e2e8f0';
            row.style.overflow = 'hidden';
            row.style.display = 'flex';
            row.style.alignItems = 'stretch';
            row.style.minHeight = '150px';

            // Superadmin detection — computed once per machine row, used in each card
            const _tlIsSuperAdmin = (() => {
              try { return String(window.JPSMS.auth.getUser().role_code||'').toLowerCase()==='superadmin'; }
              catch(_){return false;}
            })();

            const cardsHtml = mPlans.map((p, idx) => {
                const st = (p.status || '').toLowerCase();
                let leftBorder = '#94a3b8'; let bgTag = '#f1f5f9'; let txtTag = '#475569';
                if (st === 'running') { leftBorder = '#16a34a'; bgTag = '#dcfce7'; txtTag = '#15803d'; }
                else if (st === 'stopped') { leftBorder = '#ef4444'; bgTag = '#fee2e2'; txtTag = '#991b1b'; }
                else if (st === 'completed') { leftBorder = '#3b82f6'; bgTag = '#dbeafe'; txtTag = '#1e40af'; }

                let isMouldChange = idx > 0 && ((p.mouldNo || '') !== (mPlans[idx - 1].mouldNo || ''));
                let isUrgentChange = isMouldChange && p._rippledStartRaw && ((p._rippledStartRaw.getTime() - Date.now()) < 7200000 && (p._rippledStartRaw.getTime() - Date.now()) > 0);

                // P6: JC warning — mould change due in 24h on NEXT plan, but current plan has no JC given/linked
                const nextPlan = mPlans[idx + 1];
                const nextIsMouldChange = nextPlan && (nextPlan.mouldNo || '') !== (p.mouldNo || '');
                const nextChangeIn24h = nextIsMouldChange && nextPlan._rippledStartRaw &&
                    (nextPlan._rippledStartRaw.getTime() - Date.now()) <= 86400000 &&
                    (nextPlan._rippledStartRaw.getTime() - Date.now()) > 0;
                const hasNoJc = !p.job_card_given || !(p.jcNo || p.jc_no || p.job_card_no || '');
                const isJcWarning = nextChangeIn24h && hasNoJc;

                let timeBadge = '';
                if (p._rippledEndRaw) {
                    let msDiff = 0; let label = ''; let col = '#4f46e5';
                    if (st === 'running') {
                        // Running: show time remaining until Exp End (live balance-based)
                        msDiff = (p._rippledExpRaw || p._rippledEndRaw).getTime() - Date.now(); col = '#16a34a';
                        if (msDiff < 0) { msDiff = Math.abs(msDiff); col = '#ef4444'; label = 'OD '; }
                    } else {
                        // Queued: show full plan duration (End - Start)
                        if (p._rippledStartRaw) msDiff = p._rippledEndRaw.getTime() - p._rippledStartRaw.getTime();
                        col = '#3b82f6';
                    }
                    if (msDiff > 0 || label) {
                        const d = Math.floor(msDiff / 86400000), h = Math.floor((msDiff % 86400000) / 3600000), mi = Math.floor((msDiff % 3600000) / 60000);
                        if (d > 0) label += `${d}d ${h}h`; else if (h > 0) label += `${h}h ${mi}m`; else label += `${mi}m`;
                        timeBadge = `<div style="margin-top:auto; padding-top:4px; border-top:1px dashed #e2e8f0; display:flex; align-items:center; justify-content:center; gap:4px; color:${col}; font-weight:800; font-size:0.8rem;"><i class="bi bi-clock-fill" style="font-size:0.75rem"></i> ${label}</div>`;
                    }
                }

                const fmt = (d) => d ? d.toLocaleString('en-GB', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';
                const startStr = fmt(p._rippledStartRaw);
                const endStr = fmt(p._rippledEndRaw);
                const expStr = fmt(p._rippledExpRaw);

                const jcNo = p.jcNo || p.jc_no || p.job_card_no || p.jc_id || '';
                const formatNum = (n) => (n || 0).toLocaleString();
                const esc = (s) => (s || '').toString().replace(/&/g, '&amp;');
                const searchVal = (document.getElementById('filt-search')?.value || '').trim().toLowerCase();
                const isMatched = searchVal && (
                    (p.orderNo || '').toLowerCase().includes(searchVal) ||
                    (p.mouldName || '').toLowerCase().includes(searchVal) ||
                    (p.mouldNo || '').toLowerCase().includes(searchVal) ||
                    (p.clientName || '').toLowerCase().includes(searchVal) ||
                    ((p.jcNo || p.jc_no || p.job_card_no || p.jc_id || '').toLowerCase().includes(searchVal))
                );

                // P2: over-produced flag
                const isOverProduced = (p.balQty || 0) < 0;
                // Mould of this order on hold (Hold button): red striped card + ON HOLD reason.
                // Only this mould's cards; an old whole-order hold still covers every mould.
                const hold = (typeof window.etvHoldFor === 'function') ? window.etvHoldFor(p.orderNo, p.mouldNo || p.mould_no) : null;
                const canHold = !!(window._etvHoldPerm && window._etvHoldPerm.edit && p.orderNo);
                const holdAttr = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
                if (hold) leftBorder = '#dc2626';
                const cardBg = isMatched ? '#fef9c3' : hold ? 'repeating-linear-gradient(135deg, #fef2f2 0 8px, #fecaca 8px 16px)' : isOverProduced ? '#fff1f2' : (isMouldChange ? '#fff3e6' : '#ffffff');
                const cardBorder = isMatched ? '#eab308' : hold ? '#f87171' : isOverProduced ? '#fca5a5' : (isMouldChange ? '#fdba74' : '#e2e8f0');
                const cardShadow = isMatched ? '0 0 16px rgba(234, 179, 8, 0.75)' : isOverProduced ? '0 0 10px rgba(239,68,68,0.18)' : '0 1px 2px rgba(0,0,0,0.05)';
                const cardBorderWidth = isMatched ? '2.5px' : isOverProduced ? '2px' : '1px';

                return `
                   <div class="timeline-card ${isUrgentChange ? 'blink-urgent-border' : ''}"
                        draggable="true"
                        data-pid="${p.id}"
                        data-machine="${m.code}"
                        data-primary-machine="${esc(p.primaryMachine || '')}"
                        data-secondary-machine="${esc(p.secondaryMachine || '')}"
                        data-overproduced="${isOverProduced ? '1' : '0'}"
                        ondragstart="window.handleDragStart(event, this)"
                        ondragend="window.handleDragEnd(event, this)"
                        onclick="window.openOrderModal('${esc(p.orderNo)}', '${esc(p.id)}')"
                        style="
                           min-width: 225px; width: 225px; flex-shrink: 0;
                           background: ${cardBg};
                           border: ${cardBorderWidth} solid ${cardBorder};
                           border-radius: 6px;
                           border-left: 5px solid ${leftBorder}; 
                           box-shadow: ${cardShadow};
                           padding: 8px;
                           display: flex; flex-direction: column; gap: 4px;
                           position: relative; height: auto; 
                           transition: background 0.2s, border-color 0.2s, box-shadow 0.2s;
                        ">
                       <div class="tl-pos-badge" title="Position ${idx + 1} on this machine">${idx + 1}</div>
                       ${p.machinePriority ? `<div style="position:absolute;top:4px;right:4px;font-size:0.65rem;font-weight:900;padding:2px 6px;border-radius:4px;color:#fff;background:${'P1'===p.machinePriority?'#2563eb':'P2'===p.machinePriority?'#16a34a':'P3'===p.machinePriority?'#f59e0b':'#dc2626'};" title="${p.machinePriority}${(p.prioritySetBy && window.planWhoTip) ? ' set by ' + window.planWhoTip(p.prioritySetBy, p.prioritySetAt) : ''}">${p.machinePriority}</div>` : ''}
                       <div style="display:flex; justify-content:space-between; align-items:start;">
                          <div style="font-weight:800; color:#0f172a; font-size:0.9rem; line-height:1.1">${esc(p.orderNo || '-')}</div>
                          <div style="font-size:0.7rem; font-weight:700; text-transform:uppercase; background:${bgTag}; color:${txtTag}; padding:2px 5px; border-radius:4px; white-space:nowrap">${st}</div>
                       </div>
                       ${hold ? `<div class="tl-hold-badge" title="${hold.whole ? 'Whole order on hold (every mould)' : 'This mould on hold'}&#10;Reason: ${holdAttr(hold.reason)}&#10;By ${holdAttr(hold.updated_by || hold.held_by || '')}" style="display:block; font-size:0.72rem; font-weight:800; color:#fff; background:#b91c1c; border-radius:4px; padding:3px 6px; line-height:1.3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"><i class="bi bi-pause-circle-fill"></i> ${hold.whole ? 'ORDER ON HOLD' : 'ON HOLD'}: ${holdAttr(hold.reason)}</div>` : ''}
                       
                       ${p.transferFromFactory ? `<div class="tl-xfer-badge" title="Factory Transfer: this order belongs to ${esc(p.transferFromFactory)}" style="display:block; font-size:0.72rem; font-weight:800; color:#9a3412; background:#ffedd5; border:1px solid #fdba74; border-radius:4px; padding:2px 6px; line-height:1.3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"><i class="bi bi-arrow-left-right"></i> Transfer from ${esc(p.transferFromFactory)}</div>` : ''}
                       <div style="font-size:0.8rem; color:#64748b; font-weight:500; white-space:nowrap; overflow:hidden; text-overflow:ellipsis" title="${esc(p.clientName)}">
                          ${esc(p.clientName || 'Unknown')}
                       </div>

                       <div style="background:#f8fafc; border:1px solid #f1f5f9; border-radius:6px; padding:6px;">
                           <div style="font-weight:700; color:#334155; font-size:0.85rem; line-height:1.2; word-wrap:break-word; white-space:normal;" title="${esc(p.mouldName)}">${esc(p.mouldName)}</div>
                           <div style="display:flex; align-items:center; gap:6px; margin-top:2px;">
                              <span style="font-family:monospace; font-size:0.8rem; color:#475569; font-weight:700;">${esc(p.mouldNo)}</span>
                              ${isMouldChange ? `<span style="font-size:0.65rem; font-weight:800; color:#7c2d12; background:#fed7aa; padding:1px 5px; border-radius:3px; white-space:nowrap;">Mould Change</span>` : ''}
                           </div>
                       </div>

                       ${(() => {
                           // Plan approval badge — shown only while approval is incomplete.
                           // PENDING => waiting on both PPC & Moulding; PPC_APPROVED => Moulding only.
                           const _appr = String(p.jcApprovalStatus || p.jc_approval_status || 'PENDING').toUpperCase();
                           if (_appr !== 'PENDING' && _appr !== 'PPC_APPROVED') return '';
                           const _txt = _appr === 'PPC_APPROVED'
                               ? 'Pending Plan Approval From Moulding'
                               : 'Pending Plan Approval From PPC &amp; Moulding';
                           return `<div style="display:flex; align-items:center; gap:5px; background:#fef3c7; border:1px solid #fcd34d; border-radius:5px; padding:3px 6px; font-size:0.72rem; font-weight:800; color:#92400e; line-height:1.25;">
                               <i class="bi bi-hourglass-split" style="color:#d97706; font-size:0.8rem"></i>
                               ${_txt}
                           </div>`;
                       })()}

                       <div style="display:grid; grid-template-columns:1fr 1fr; gap:4px; font-size:0.8rem; color:#64748b; padding-bottom:4px; border-bottom:1px solid #f1f5f9;">
                          <div>Qty: <strong style="color:#1e293b">${formatNum(p.planQty)}</strong>${window.jmsWipTag(p.planWipQty)}</div>
                          <div>Bal: ${isOverProduced
                            ? `<strong style="color:#dc2626">${formatNum(p.balQty)}</strong> <span style="font-size:0.65rem;font-weight:800;background:#fee2e2;color:#dc2626;padding:1px 4px;border-radius:3px;letter-spacing:0.04em">OVER</span>`
                            : `<strong style="color:${p.balQty > 0 ? '#f59e0b' : '#10b981'}">${formatNum(p.balQty)}</strong>`}</div>
                          ${jcNo ? `<div style="grid-column:1/-1;" onclick="window.openJcDrilldown('${esc(jcNo)}','${esc(jcNo)}','${esc(p.planId||p.plan_id||'')}','${esc(p.orderNo||'')}'); event.stopPropagation();">JC: <span class="dd-jc-link" style="font-size:0.78rem">${esc(jcNo)} <i class="bi bi-bar-chart-line-fill" style="font-size:0.68rem"></i></span></div>` : ''}
                          ${isJcWarning ? `<div style="grid-column:1/-1;margin-top:2px;display:flex;align-items:center;gap:5px;background:#fef3c7;border:1px solid #fcd34d;border-radius:5px;padding:3px 6px;font-size:0.72rem;font-weight:800;color:#92400e;">
                            <i class="bi bi-exclamation-triangle-fill" style="color:#f59e0b;font-size:0.8rem"></i>
                            Mould change in &lt;24h — JC needed!
                          </div>` : ''}
                       </div>

                       <div style="display:grid; grid-template-columns:auto 1fr; gap:0px 6px; font-size:0.75rem; color:#64748b;">
                           <div style="color:#94a3b8; text-align:right">Start Date:</div> <div style="font-weight:600; color:#334155">${startStr}</div>
                           <div style="color:#94a3b8; text-align:right">End Date:</div> <div style="font-weight:600; color:#334155">${endStr}</div>
                           <div style="color:#2563eb; text-align:right; font-weight:700">Exp. Date:</div> <div style="font-weight:700; color:#2563eb">${expStr}</div>
                       </div>
                       ${p._stdMissing
                         ? `<div title="Cycle time${Number(p.cavity) > 0 ? '' : ' / cavity'} not set in the Mould Master for ${esc(p.mouldNo)} — dates use a 120s × 1 cav placeholder" style="display:flex; align-items:center; justify-content:center; gap:5px; font-size:0.75rem; font-weight:800; margin-top:auto; padding:3px 6px; border-radius:5px; background:#fee2e2; border:1px solid #fca5a5; color:#b91c1c;">
                           <i class="bi bi-exclamation-triangle-fill"></i> STD ${Number(p.cycleTime) > 0 ? 'cavity' : 'cycle time'} missing
                         </div>`
                         : `<div title="STD Total (purple) | STD Balance (green) — qty ÷ (3600/${Number(p.cycleTime)}s × ${Number(p.cavity)} cav = ${Math.round(p._stdPcsHr)} pcs/hr)" style="display:flex; align-items:center; justify-content:center; gap:8px; font-size:0.92rem; font-weight:800; margin-top:auto; padding-top:4px; border-top:1px dashed #e2e8f0;">
                           <span style="color:#7c3aed">${formatLoadDuration(p._stdTotalMs)}</span>
                           <span style="color:#cbd5e1; font-weight:700">|</span>
                           <span style="color:#16a34a">${formatLoadDuration(p._stdBalMs)}</span>
                         </div>`}

                       <!-- ACTIONS FOOTER -->
                       <div style="margin-top:auto; padding-top:6px; border-top:1px dashed #e2e8f0; display:flex; justify-content:space-between; align-items:center">
                           ${(() => {
                               // JC GATE — checkbox stays disabled until a JC is linked AND
                               // both PPC + Moulding have approved. Unchecking is always allowed.
                               const jcEligible = !!jcNo && String(p.jcApprovalStatus || p.jc_approval_status || 'PENDING').toUpperCase() === 'APPROVED';
                               const jcLocked = !p.job_card_given && !jcEligible;
                               const jcWho = (p.job_card_given && p.jcGivenBy && window.planWhoTip) ? 'JC Given by ' + window.planWhoTip(p.jcGivenBy, p.jcGivenAt) : '';
                               return `<label style="font-size:0.75rem; color:${jcLocked ? '#cbd5e1' : '#64748b'}; display:flex; align-items:center; gap:4px; cursor:${jcLocked ? 'not-allowed' : 'pointer'};" onclick="event.stopPropagation()" title="${jcLocked ? 'Link a Job Card and complete PPC + Moulding approval first' : (jcWho || 'Mark Job Card as Given')}">
                               <input type="checkbox" ${p.job_card_given ? 'checked' : ''} ${jcLocked ? 'disabled' : ''}
                                   onclick="window.updateJCStatus('${p.id}', this.checked, this); event.stopPropagation();"
                                   style="cursor:${jcLocked ? 'not-allowed' : 'pointer'}; width:14px; height:14px;">
                               JC Given
                           </label>`;
                           })()}
                           
                           <div style="display:flex; gap:6px;">
                               ${canHold ? `
                               <button class="btn icon mini tl-hold-btn"
                                   data-order="${holdAttr(p.orderNo)}" data-mould="${holdAttr(p.mouldNo || p.mould_no || '')}" data-mname="${holdAttr(p.mouldName || '')}"
                                   onclick="window.etvOpenHoldEl(this); event.stopPropagation();"
                                   title="${hold ? (hold.whole ? 'Whole order on hold — click to hold only this mould, edit or release' : 'This mould is on hold — click to edit the reason or release it') : 'Put only this mould of the order on hold'}"
                                   style="background:${hold ? '#b91c1c' : '#f8fafc'}; color:${hold ? '#fff' : '#475569'}; border:1px solid ${hold ? '#b91c1c' : '#cbd5e1'}; width:26px; height:26px; display:flex; align-items:center; justify-content:center; border-radius:4px; cursor:pointer;">
                                   <i class="bi bi-pause-circle${hold ? '-fill' : ''}" style="font-size:0.9rem"></i>
                               </button>` : ''}
                               ${_tlIsSuperAdmin ? `
                               <button class="btn icon mini"
                                   onclick="window.openFillDprModal('${esc(String(p.planId||p.plan_id||p.id))}','${esc(p.orderNo||'')}','${esc(m.code||'')}',${Number(p.planQty||0)}); event.stopPropagation();"
                                   title="Fill DPR (Superadmin)"
                                   style="background:#f5f3ff; color:#7c3aed; border:1px solid #ddd6fe; width:26px; height:26px; display:flex; align-items:center; justify-content:center; border-radius:4px; cursor:pointer;">
                                   <i class="bi bi-clipboard2-data-fill" style="font-size:0.85rem"></i>
                               </button>
                               <button class="btn icon mini"
                                   onclick="window.openEditPlanModal(${Number(p.id)},'${esc(String(p.planId||p.plan_id||''))}','${esc(p.orderNo||'')}','${esc(m.code||'')}'); event.stopPropagation();"
                                   title="Edit Plan (Superadmin)"
                                   style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; width:26px; height:26px; display:flex; align-items:center; justify-content:center; border-radius:4px; cursor:pointer;">
                                   <i class="bi bi-pencil-square" style="font-size:0.85rem"></i>
                               </button>` : ''}
                               ${st !== 'running' && st !== 'completed' ? `
                               <button class="btn icon mini"
                                   onclick="window._tlStart('${p.id}'); event.stopPropagation();"
                                   title="Start Plan"
                                   style="background:#eff6ff; color:#3b82f6; border:1px solid #bfdbfe; width:26px; height:26px; display:flex; align-items:center; justify-content:center; border-radius:4px; cursor:pointer;">
                                   <i class="bi bi-play-fill" style="font-size:1.2rem; margin-left:2px;"></i>
                               </button>
                               ` : ''}
                               <button class="btn icon mini"
                                   onclick="window._tlComplete('${p.id}'); event.stopPropagation();"
                                   title="Complete Plan"
                                   style="background:#f0fdf4; color:#16a34a; border:1px solid #bbf7d0; width:26px; height:26px; display:flex; align-items:center; justify-content:center; border-radius:4px; cursor:pointer;">
                                   <i class="bi bi-check-lg" style="font-size:1rem; font-weight:bold"></i>
                               </button>
                           </div>
                       </div>
                   </div>`;
            }).join('');

            const emptyHtml = mPlans.length === 0 ? '<div style="padding:20px; color:#cbd5e1; font-style:italic; font-size:0.9rem; align-self:center">No active plans in window</div>' : '';

            // V41: SIMPLIFIED RENDER
            const building = m._finalBuilding || '?';
            const line = m._finalLine || '?';

            const displayName = m.code.includes('>') ? m.code.split('>').pop().trim() : m.code;
            const match = m.code.match(/(\d+)$/);
            const machNum = match ? match[1] : m.code.slice(-2).replace(/\D/g, '');

            row.innerHTML = `
                 <div class="timeline-header" style="
                     background: #0f172a; color: white;
                     min-width: 110px; width: 110px;
                     display: flex; flex-direction: column; align-items: center; justify-content: center; 
                     text-align: center; gap: 4px; border-right: 4px solid #3b82f6; padding: 12px 6px;
                     flex-shrink: 0;
                 ">
                     <div style="font-size: 2.2rem; font-weight: 800; line-height: 1; color: #60a5fa;">${machNum}</div>
                     <div style="font-size: 0.95rem; font-weight: 700; color: #fff; line-height:1.1; word-wrap:break-word; max-width:100%">${displayName}</div>
                     <div style="font-size: 0.7rem; color: #94a3b8; font-weight: 600; text-transform: uppercase;">${line} • ${building}</div>
                     <div style="margin-top:4px; font-size: 0.7rem; font-weight: 800; color: #0f172a; background: #e2e8f0; padding: 2px 8px; border-radius: 12px;">${mPlans.length} PLANS${(() => { const zbc = mPlans.filter(p => (Number(p.balQty)||0) <= 0 && (p.status||'').toLowerCase() !== 'running').length; return zbc > 0 ? ` <span style="background:#fef3c7;color:#b45309;font-size:.6rem;font-weight:800;border-radius:999px;padding:1px 5px" title="${zbc} plan(s) with zero/negative balance — sorted to end">(${zbc})</span>` : ''; })()}</div>
                     <div title="Total queued run-time${isOverloaded ? ' — over 30 days of load' : ''}" style="font-size: 0.68rem; font-weight: 900; ${isOverloaded ? 'color:#fff; background:#dc2626; border:1px solid #fca5a5;' : 'color:#075985; background:#e0f2fe; border:1px solid #7dd3fc;'} padding: 2px 8px; border-radius: 12px;">LOAD ${formatLoadDuration(totalLoadMs)}</div>
                     <div title="Remaining plan time at STD rate (balance qty ÷ std) — full-qty STD total: ${formatLoadDuration(_stdFullTotalMs)}" style="font-size: 0.68rem; font-weight: 900; color:#6d28d9; background:#f5f3ff; border:1px solid #ddd6fe; padding: 2px 8px; border-radius: 12px;">PLAN (STD) ${formatLoadDuration(_stdBalTotalMs)}</div>
                     ${isOverloaded ? `<div title="This machine has more than 30 days of planned load" style="font-size:0.6rem; font-weight:900; color:#fff; background:#b91c1c; padding:2px 7px; border-radius:12px; letter-spacing:.02em;"><i class="bi bi-exclamation-triangle-fill"></i> 30+ DAYS</div>` : ''}
                 </div>

                 <div class="timeline-track" 
                      data-machine="${m.code}" 
                      style="display: flex; gap: 10px; overflow-x: auto; padding: 10px; align-items: stretch; background: #f8fafc; flex:1;"
                      ondragover="window.handleDragOver(event, this)" 
                      ondragleave="window.handleDragLeave(event, this)" 
                      ondrop="window.handleDrop(event, this)">
                     ${cardsHtml} ${emptyHtml}
                 </div>
               `;
            con.appendChild(row);
        });
    };

    // --- 2. Load Function ---
    // --- 2. Load Function (Renamed v50 - Super Isolation) ---
    window.superLoadTimeline = async function () {
        const con = document.getElementById('timelineContainer');
        const currentProcess = (typeof window.getPlanningProcessFilter === 'function')
            ? window.getPlanningProcessFilter()
            : 'Moulding';

        let stickyHeader = document.getElementById('timelineFilters');
        if (!stickyHeader) {
            stickyHeader = document.createElement('div'); stickyHeader.id = 'timelineFilters';
            stickyHeader.style.cssText = `position: sticky; top: 0; z-index: 100; margin: 0 0 10px 0; padding: 10px 0; background:#f1f5f9; box-shadow:0 4px 6px -4px rgba(0,0,0,0.05);`;
            stickyHeader.innerHTML = `
                <div class="mod-filter-group" style="width:100%">
                    <div class="mod-input-wrapper">
                        <i class="bi bi-search" style="color:#64748b; font-size:1rem; margin-right:8px;"></i>
                        <input type="text" id="filt-search" class="mod-input" placeholder="Search Machine, Order No, Mould, Client, JC..." onkeyup="window.superFilterTimeline()">
                    </div>
                    <div id="filt-process" style="display:flex; gap:8px; flex-wrap:wrap; min-width:340px;"></div>
                    <select id="filt-bldg" class="mod-select" onchange="window.superUpdateLineOptions()"><option value="">All Buildings</option></select>
                    <select id="filt-line" class="mod-select" onchange="window.superFilterTimeline()"><option value="">All Lines</option></select>
                    <select id="filt-status" class="mod-select" onchange="window.superFilterTimeline()">
                        <option value="">All Statuses</option>
                        <option value="Running">Running</option>
                        <option value="Stopped">Stopped</option>
                        <option value="Planned">Planned</option>
                        <option value="MouldChange">Mould Changed</option>
                        <option value="Hold">On Hold</option>
                    </select>
                    <select id="filt-forecast" class="mod-select" onchange="window.superFilterTimeline()" style="border-color:#f59e0b; color:#b45309; font-weight:700">
                         <option value="">Forecast: Off</option>
                         <option value="24">Next 24 Hours</option>
                         <option value="48">Next 48 Hours</option>
                         <option value="72">Next 72 Hours</option>
                    </select>
                    <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.82rem;font-weight:700;color:#dc2626;white-space:nowrap;border:1px solid #fca5a5;border-radius:6px;padding:4px 8px;background:#fff1f2;" title="Show only over-produced plans">
                        <input type="checkbox" id="filt-overproduced" onchange="window.superFilterTimeline()" style="cursor:pointer;accent-color:#dc2626;">
                        Over-produced
                    </label>
                    <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.82rem;font-weight:700;color:#7c3aed;white-space:nowrap;border:1px solid #c4b5fd;border-radius:6px;padding:4px 8px;background:#f5f3ff;" title="Show only machines with P1-P4 priority plans">
                        <input type="checkbox" id="filt-priority-view" onchange="window.superFilterTimeline()" style="cursor:pointer;accent-color:#7c3aed;">
                        Priority View
                    </label>
                    <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:0.82rem;font-weight:700;color:#b45309;white-space:nowrap;border:1px solid #fcd34d;border-radius:6px;padding:4px 8px;background:#fffbeb;" title="Show only plans awaiting PPC / Moulding approval">
                        <input type="checkbox" id="filt-approval-pending" onchange="window.superFilterTimeline()" style="cursor:pointer;accent-color:#d97706;">
                        Pending Approval
                    </label>

                    <button class="mod-btn-reset" onclick="window.switchView(null)" title="Dashboard" style="margin-right:4px">
                        <i class="bi bi-grid-1x2" style="font-size:1.1rem"></i>
                    </button>

                    <button class="mod-btn-reset" onclick="window.superResetTimelineFilters()" title="Reset Filters">
                        <i class="bi bi-arrow-counterclockwise" style="font-size:1.1rem"></i>
                    </button>

                    <button onclick="window.downloadTimelineExcel()" title="Download this timeline as an Excel file — one row per plan, grouped per machine, with a filter dropdown on every column" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.82rem;font-weight:700;color:#15803d;white-space:nowrap;border:1px solid #86efac;border-radius:6px;padding:6px 12px;background:#f0fdf4;">
                        <i class="bi bi-file-earmark-excel" style="font-size:1rem"></i> Download Excel
                    </button>

                    <button onclick="window.downloadTimelineTonnageExcel()" title="Download the load of ALL plans grouped by machine tonnage — tonnage summary, machine load and every plan (ignores the filters above)" style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.82rem;font-weight:700;color:#1d4ed8;white-space:nowrap;border:1px solid #93c5fd;border-radius:6px;padding:6px 12px;background:#eff6ff;">
                        <i class="bi bi-bar-chart-line" style="font-size:1rem"></i> Tonnage Load
                    </button>

                    <div id="filter-count" style="margin-left:auto; font-weight:700; color:#475569; font-size:0.9rem; background:#e2e8f0; padding:6px 14px; border-radius:20px;"></div>
                </div>`;
            if (con.parentNode) con.parentNode.insertBefore(stickyHeader, con);
        }

        const processFilter = document.getElementById('filt-process');
        if (processFilter) {
            processFilter.innerHTML = ['Moulding', 'Printing', 'Tuffting', 'Labour Job'].map(option => {
                const isActive = option === currentProcess;
                const style = isActive
                    ? 'background:linear-gradient(135deg,#0f8ea8,#024c81); color:#fff; border-color:transparent; box-shadow:0 12px 24px rgba(2,76,129,0.2);'
                    : 'background:#fff; color:#0f172a; border-color:rgba(148,163,184,0.35); box-shadow:0 8px 18px rgba(15,23,42,0.08);';
                return `<button type="button" data-process-option="${option}" style="min-width:104px; padding:12px 16px; border-radius:16px; border:1px solid; font-size:0.92rem; font-weight:800; ${style}">${option}</button>`;
            }).join('');
            Array.from(processFilter.querySelectorAll('[data-process-option]')).forEach(btn => {
                btn.onclick = () => window.setPlanningProcessFilter && window.setPlanningProcessFilter(btn.dataset.processOption);
            });
        }

        con.innerHTML = '<div style="padding:60px; text-align:center; color:#64748b"><div class="spinner-border text-primary spinner-border-sm"></div><div class="mt-2" style="font-size:0.9rem">Loading...</div></div>';
        try {
            const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
            
            // Dynamic cache invalidation wrapper for mutations
            if (api && typeof api.post === 'function' && !api.post._isCacheWrapped) {
                const originalPost = api.post;
                api.post = async function(url, ...args) {
                    if (url.includes('/planning/') || url.includes('/sync/')) {
                        console.log('[Cache] Plans updated via post. Invalidating timeline cache...', url);
                        window._planBoardCache.data = null;
                        window._planBoardCache.timestamp = 0;
                    }
                    return originalPost.call(this, url, ...args);
                };
                api.post._isCacheWrapped = true;
            }

            const processQuery = `process=${encodeURIComponent(currentProcess)}`;

            // Kick off the machines fetch up front so it runs in parallel with the
            // plan-board fetch below — they are independent. Previously these two
            // awaits ran back-to-back, adding a full extra round-trip to every load.
            const machinesPromise = api.get(`/masters/machines?${processQuery}`);
            // Order holds (planning-script-1.js / Excel View) — fetched alongside, never blocks the board.
            const holdsPromise = (typeof window.etvLoadHolds === 'function') ? window.etvLoadHolds() : null;

            // Serve from 2-minute client memory cache if valid
            const now = Date.now();
            let pRes;
            if (window._planBoardCache.data &&
                window._planBoardCache.process === currentProcess &&
                (now - window._planBoardCache.timestamp) < window._planBoardCache.ttl) {
                console.log('[Cache] Served timeline plan board from 2-minute memory cache.');
                pRes = window._planBoardCache.data;
            } else {
                console.log('[Cache] Plan board cache miss. Fetching fresh data...');
                pRes = await api.get(`/planning/board?${processQuery}`);
                window._planBoardCache.data = pRes;
                window._planBoardCache.timestamp = now;
                window._planBoardCache.process = currentProcess;
            }

            const mRes = await machinesPromise;
            if (holdsPromise) await holdsPromise;
            window.allMachines = ((mRes && mRes.data) ? mRes.data : []).map(machine => ({
                code: machine.machine,
                name: machine.machine,
                building: machine.building || machine.machine_process || currentProcess,
                line: machine.line || (machine.machine_process === 'Moulding' ? '1' : 'Machines'),
                machine_process: machine.machine_process || currentProcess,
                tonnage: machine.tonnage,
                is_active: machine.is_active !== false,
                status: machine.is_active === false ? 'off' : 'stopped'
            }));
            let plans = (pRes && pRes.data && pRes.data.plans) ? pRes.data.plans : [];

            // --- UNIFIED INFERENCE HELPER (v47) ---
            // Memoized: simplify() is called millions of times across 600+ plans ×
            // 140+ machine keys; caching the regex result is a large speed-up.
            const _simpCache = new Map();
            const simplify = (s) => {
                const raw = String(s || '');
                let v = _simpCache.get(raw);
                if (v === undefined) { v = raw.toUpperCase().replace(/[^A-Z0-9]/g, ''); _simpCache.set(raw, v); }
                return v;
            };
            const inferInfo = (rawCode) => {
                const parts = rawCode.split('>');
                const prefix = parts.length > 0 ? parts.join('>').trim() : '';
                let b = null, l = null;

                // 1. Analyze Prefix (e.g. "B - L1")
                if (prefix) {
                    const chunks = prefix.split(/[- >]+/); // Split by dash, space, or >
                    // Building: Single Letter A-F at start
                    if (chunks.length > 0 && ['A', 'B', 'C', 'D', 'E', 'F'].includes(chunks[0].toUpperCase())) {
                        b = chunks[0].toUpperCase();
                    }
                    // Line: Look for "L1", "Line1", "L-1"
                    // Strict Regex: Word Boundary, L, Optional Dash/Space, Digits, End Word
                    const lMatch = prefix.match(/\bL[-\s]?(\d+)\b/i) || prefix.match(/\bLine[-\s]?(\d+)\b/i);
                    if (lMatch) l = 'L' + lMatch[1];
                }

                // 2. Fallback
                const cleanName = parts.length > 1 ? parts.pop().trim() : rawCode;
                if (!b && /^[A-F][- ]/.test(rawCode)) b = rawCode.charAt(0).toUpperCase();

                return { b, l };
            };

            // --- STEP A: HEAL ---
            const mapCodeToInfo = {};
            window.allMachines.forEach(m => { mapCodeToInfo[m.code] = m; });

            // Precompute the longest-first sorted [key, simpleKey] pairs once, rather than
            // re-sorting all machine keys (and re-running simplify) for every plan. Rebuilt
            // automatically if a new machine code gets discovered mid-loop (map size grows).
            let _rmcPairs = null, _rmcLen = -1;
            const rmcPairs = () => {
                const len = Object.keys(mapCodeToInfo).length;
                if (_rmcPairs === null || len !== _rmcLen) {
                    _rmcPairs = Object.keys(mapCodeToInfo)
                        .map((k) => [k, simplify(k)])
                        .sort((a, b) => b[1].length - a[1].length);
                    _rmcLen = len;
                }
                return _rmcPairs;
            };

            const resolveMachineCode = (rawCode) => {
                const raw = String(rawCode || '').trim();
                if (!raw) return '';

                const parts = raw.split('>');
                const machineName = parts.length > 1 ? parts.pop().trim() : raw;
                const simpleRaw = simplify(raw);
                const simpleMachine = simplify(machineName);

                // Sorted longest-first so exact matches on longer codes (e.g. "C-L4-OM-100-14")
                // are tried before shorter ones ("C-L4-OM-100-1").
                const pairs = rmcPairs();

                // Pass 1: exact match only
                for (let i = 0; i < pairs.length; i += 1) {
                    const simpleKey = pairs[i][1];
                    if (!simpleKey) continue;
                    if (simpleKey === simpleRaw || simpleKey === simpleMachine) return pairs[i][0];
                }

                // Pass 2: endsWith fallback — handles "B-L1-HYD-350-1" stored as plan machine
                // where master only has "HYD-350-1". Uses endsWith (not includes) so
                // "CL4OM10014" never false-matches "CL4OM1001" (100-14 vs 100-1 bug).
                for (let i = 0; i < pairs.length; i += 1) {
                    const simpleKey = pairs[i][1];
                    if (!simpleKey || simpleKey.length <= 3 || simpleMachine.length <= 3) continue;
                    if (simpleMachine.endsWith(simpleKey) || simpleKey.endsWith(simpleMachine)) return pairs[i][0];
                }

                return '';
            };

            plans.forEach(p => {
                if (!p.machine || p.machine === '-') return;
                const raw = p.machine;
                const parts = raw.split('>');
                const machineName = parts.length > 1 ? parts.pop().trim() : raw;
                const simpleM = simplify(machineName);

                const resolvedCode = resolveMachineCode(raw);
                const known = resolvedCode ? mapCodeToInfo[resolvedCode] : null;
                const inferred = inferInfo(raw);
                if (known) {
                    if ((!known.building || known.building === '?' || known.building === 'null') && inferred.b) known.building = inferred.b;
                    if ((!known.line || known.line === '?' || known.line === 'null') && inferred.l) known.line = inferred.l;
                    p._timelineMachineCode = known.code;
                } else {
                    const newEntry = { code: machineName, building: inferred.b || '?', line: inferred.l || '?', machine_process: p.machineProcess || currentProcess, _isDiscovered: true };
                    window.allMachines.push(newEntry);
                    mapCodeToInfo[machineName] = newEntry;
                    p._timelineMachineCode = machineName;
                }
            });

            // --- STEP B: GROUP ---
            window.fullPlanDataset = JSON.parse(JSON.stringify(plans));
            plans = plans.filter(p => p.machine && p.machine.trim() !== '-');
            const byMach = {};
            plans.forEach(p => {
                const bucketCode = p._timelineMachineCode || resolveMachineCode(p.machine) || p.machine;
                p._timelineMachineCode = bucketCode;
                if (!byMach[bucketCode]) byMach[bucketCode] = [];
                byMach[bucketCode].push(p);
            });
            Object.keys(byMach).forEach(m => {
                byMach[m].sort((a, b) => {
                    const isRunA = (a.status || '').toUpperCase() === 'RUNNING';
                    const isRunB = (b.status || '').toUpperCase() === 'RUNNING';
                    if (isRunA && !isRunB) return -1;
                    if (!isRunA && isRunB) return 1;
                    // P1-P4 machine priority overrides seq — MUST match the card display
                    // sort (renderTimeline) and the Excel view ripple, or the dates chain
                    // in a different order than the cards are shown (KAN-25 follow-up).
                    const priOrder = { P1: 1, P2: 2, P3: 3, P4: 4 };
                    const priA = priOrder[a.machinePriority] || 999;
                    const priB = priOrder[b.machinePriority] || 999;
                    if (priA !== priB) return priA - priB;
                    const seqDiff = Number(a.seq || 0) - Number(b.seq || 0);
                    if (seqDiff) return seqDiff;
                    const startA = a.startDate ? new Date(a.startDate).getTime() : 0;
                    const startB = b.startDate ? new Date(b.startDate).getTime() : 0;
                    if (startA !== startB) return startA - startB;
                    return Number(a.id || 0) - Number(b.id || 0);
                });
                let cursor = Date.now();
                byMach[m].forEach((p, i) => {
                    const st = (p.status || '').toUpperCase(); const isRun = st === 'RUNNING';
                    // No STD cycle time / cavity in the mould master → the queue still needs a
                    // duration to chain the next plan, so 120s × 1 cav is used for the dates,
                    // but the card flags it as "STD missing" instead of showing those hours.
                    const hasCt = Number(p.cycleTime) > 0, hasCav = Number(p.cavity) > 0;
                    p._stdMissing = !hasCt || !hasCav;
                    const ct = hasCt ? Number(p.cycleTime) : 120; const cav = hasCav ? Number(p.cavity) : 1; const pcsHr = (3600 / ct) * cav;
                    p._stdPcsHr = pcsHr;
                    const qty = Number(p.planQty || 0); const bal = qty - Number(p.producedQty || 0);
                    p.balQty = bal; // P2: allow negative (over-produced)
                    // End Date = start + full planQty time (constant, never changes)
                    const durFull = (qty * 3600 * 1000) / pcsHr;
                    // Exp Date = based on remaining balQty (moves as production happens)
                    const durBal  = (Math.max(0, bal) * 3600 * 1000) / pcsHr;
                    let start, endFixed, endExp;
                    if (isRun) {
                        start    = p.firstDprEntry ? new Date(p.firstDprEntry).getTime() : (p.startDate ? new Date(p.startDate).getTime() : Date.now());
                        endFixed = start + durFull;          // fixed: start + total qty time
                        endExp   = Date.now() + durBal;      // live:  now + remaining bal time
                    } else {
                        start    = (i === 0) ? Date.now() : cursor;
                        endFixed = start + durFull;          // queued: start + full qty
                        endExp   = start + durBal;           // queued: same initially, shrinks as produced
                    }
                    p._rippledStartRaw = new Date(start);
                    p._rippledEndRaw   = new Date(endFixed); // End Date — constant
                    p._rippledExpRaw   = new Date(endExp);   // Exp Date — changes with production
                    p._stdTotalMs = durFull;                 // Total Plan Time as per STD (full qty)
                    p._stdBalMs   = durBal;                  // Plan Time as per Balance, STD rate
                    // Ripple the next plan from the Exp Date (balance-based, live), not the
                    // fixed STD End Date. A slow-running plan pushes its whole queue out to
                    // realistic times; the fixed End Date would chain queued plans from a
                    // standard-speed finish that may already be in the past (KAN-25).
                    cursor = endExp;
                });
            });
            window.allMasterPlans = plans; window.timelineGroups = byMach;
            window.timelineMachines = (window.allMachines || []).map(m => ({
                code: m.code,
                name: m.name || m.code,
                building: m.building,
                line: m.line,
                machine_process: m.machine_process,
                tonnage: m.tonnage,
                is_active: m.is_active,
                status: m.status,
                _isRegistered: true
            }));

            Object.keys(byMach).forEach(code => {
                if (!window.timelineMachines.some(m => m.code === code)) {
                    const inferred = inferInfo(code);
                    window.timelineMachines.push({
                        code,
                        name: code,
                        building: inferred.b || '?',
                        line: inferred.l || '?',
                        machine_process: currentProcess,
                        _isDiscovered: true
                    });
                }
            });

            // --- STEP C: FORCE-BIT ---
            window.timelineMachines.forEach(m => {
                const simpleM = simplify(m.code);
                const simpleClean = simplify(m.code.includes('>') ? m.code.split('>').pop() : m.code);

                // 1. Find Match in Master Data
                let info = (window.allMachines || []).find(x => {
                    const simpleX = simplify(x.code);
                    if (!simpleX) return false;
                    if (simpleX === simpleM) return true;
                    if (simpleX === simpleClean) return true;
                    if (simpleX.length > 3 && simpleM.length > 3) return simpleX.includes(simpleM) || simpleM.includes(simpleX);
                    return false;
                }) || {};

                // 2. Resolve Values (Prefer Master Data, Fallback to Inference)
                let b = (info.building && info.building !== 'null' && info.building !== '?') ? info.building : (m.building || info.machine_process || m.machine_process || '?');
                let l = (info.line && info.line !== 'null' && info.line !== '?') ? info.line : (m.line || (info.machine_process || m.machine_process ? 'Machines' : '?'));

                // 3. Last Resort Inference (v47)
                if (b === '?' || !b || l === '?' || !l) {
                    const inferred = inferInfo(m.code);
                    if (b === '?' || !b) b = inferred.b;
                    if (l === '?' || !l) l = inferred.l;
                }

                // 5. STAMP IT
                m._finalBuilding = String(b || '?').trim().toUpperCase();
                m._finalLine = String(l || '?').trim().toUpperCase();
            });

            // --- STEP D: DROPDOWNS ---
            const bldgs = new Set(), lines = new Set();
            window.timelineMachines.forEach(m => {
                if (m._finalBuilding && m._finalBuilding !== '?' && m._finalBuilding !== 'NULL') bldgs.add(m._finalBuilding);
                if (m._finalLine && m._finalLine !== '?' && m._finalLine !== 'NULL') lines.add(m._finalLine);
            });
            const bSel = document.getElementById('filt-bldg'), lSel = document.getElementById('filt-line');
            if (bSel) {
                bSel.innerHTML = currentProcess === 'Moulding' ? '<option value="">All Buildings</option>' : `<option value="">All ${currentProcess}</option>`;
                [...bldgs].sort().forEach(b => bSel.add(new Option(currentProcess === 'Moulding' ? ('Bldg ' + b) : b, b)));
            }
            if (lSel) {
                lSel.innerHTML = '<option value="">All Lines</option>';
                [...lines].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).forEach(l => lSel.add(new Option(l === 'MACHINES' ? 'Machines' : ('Line ' + l), l)));
            }

            // --- RESTORE PERSISTED LINE/BUILDING SELECTION (survives refresh) ---
            const saved = window.tlReadFilterSelection();
            let restored = false;
            if (bSel && saved.bldg && [...bldgs].includes(saved.bldg)) {
                bSel.value = saved.bldg;
                // Rebuild line options for the restored building before restoring the line.
                if (typeof window.superUpdateLineOptions === 'function') window.superUpdateLineOptions();
                restored = true;
            }
            if (lSel && saved.line) {
                const lineOpt = Array.from(lSel.options).some(o => o.value === saved.line);
                if (lineOpt) { lSel.value = saved.line; restored = true; }
            }

            con.innerHTML = '';
            if (restored) {
                // Apply the persisted filter (also refreshes the machine count).
                window.superFilterTimeline();
            } else {
                window.superRenderTimelineRows(window.timelineMachines);
                if (document.getElementById('filter-count')) document.getElementById('filter-count').textContent = window.timelineMachines.length + ' machines';
            }
        } catch (e) {
            console.error(e); con.innerHTML = '<div class="text-danger p-5">Error Loading: ' + escHtml(e.message) + '</div>';
        }
    };

    // --- DEBUG INSPECTOR (v47) ---
    window.showTimelineDebug = function () {
        const machines = window.timelineMachines || [];
        const report = machines.map(m =>
            `${m.code.padEnd(30)} | B: ${m._finalBuilding.padEnd(5)} | L: ${m._finalLine}`
        ).join('\n');

        const win = window.open('', 'Debug Info', 'width=600,height=800');
        win.document.write(`<pre style="font-family:monospace; font-size:12px; padding:20px;">${report}</pre>`);
        win.document.title = "Timeline Data Inspector (v47)";
    };

    window.superFilterTimeline = function () {
        const q = (document.getElementById('filt-search').value || '').toLowerCase();
        const b = document.getElementById('filt-bldg')?.value;
        const l = document.getElementById('filt-line')?.value;
        const s = document.getElementById('filt-status')?.value;
        const f = document.getElementById('filt-forecast')?.value; // "24", "48", etc.
        const overOnly = document.getElementById('filt-overproduced')?.checked;
        const priorityOnly = document.getElementById('filt-priority-view')?.checked;
        const approvalPendingOnly = document.getElementById('filt-approval-pending')?.checked;

        const norm = (v) => String(v || '').trim().toUpperCase();

        // Remember Line/Building selection so it survives a timeline refresh.
        if (typeof window.tlSaveFilterSelection === 'function') window.tlSaveFilterSelection();

        const now = Date.now();
        const cutoffTime = f ? (now + parseInt(f) * 3600000) : 0;

        console.log(`[SuperFilter] B: "${b}", L: "${l}", S: "${s}", Q: "${q}", Forecast: ${f} (${cutoffTime}), OverOnly: ${overOnly}`);

        const filtered = window.timelineMachines.filter(m => {
            const build = m._finalBuilding || '?';
            const line = m._finalLine || '?';

            if (b && build !== norm(b)) return false;
            if (l && line !== norm(l)) return false;

            const mPlans = window.timelineGroups[m.code] || [];

            if (overOnly && !mPlans.some(p => (p.balQty || 0) < 0)) return false;
            if (priorityOnly && !mPlans.some(p => p.machinePriority)) return false;
            if (approvalPendingOnly && !mPlans.some(p => window.tlIsApprovalPending(p))) return false;

            // --- FORECAST FILTER ---
            // If Forecast ON: Show machine ONLY if it has a Mould Change (or new plan) STARTING in [Now, Cutoff]
            if (cutoffTime > 0) {
                const hasChangeInWindow = mPlans.some((p, i) => {
                    // Must strictly be a plan starting in the future window
                    if (!p._rippledStartRaw) return false;
                    const start = p._rippledStartRaw.getTime();
                    if (start <= now || start >= cutoffTime) return false; // Not starting in window

                    // It is in window. Is it a mould change?
                    // If it's the very first plan in the list? Rare if filtered by "Running/Stopped" but theoretically yes.
                    // Generally check if mouldNo differs from previous.
                    if (i === 0) return true; // First plan starts in window -> New Job.
                    const prev = mPlans[i - 1];
                    return (p.mouldNo || '') !== (prev.mouldNo || '');
                });
                if (!hasChangeInWindow) return false;
            }

            if (s) {
                if (s === 'Running' && !mPlans.some(p => (p.status || '').toLowerCase() === 'running')) return false;
                if (s === 'Stopped' && mPlans.length > 0) return false;
                if (s === 'Planned' && mPlans.length === 0) return false;
                if (s === 'MouldChange' && !mPlans.some((p, i) => i > 0 && ((p.mouldNo || '') !== (mPlans[i - 1].mouldNo || '')))) return false;
                if (s === 'Hold' && !mPlans.some(p => window.etvHoldFor && window.etvHoldFor(p.orderNo, p.mouldNo || p.mould_no))) return false;
            }
            if (q) {
                if (m.code.toLowerCase().includes(q)) return true;
                if (!mPlans.some(p => ((p.orderNo || '').toLowerCase().includes(q) || (p.mouldName || '').toLowerCase().includes(q) || (p.mouldNo || '').toLowerCase().includes(q) || (p.clientName || '').toLowerCase().includes(q) || (p.jcNo || '' || p.job_card_no || '').toLowerCase().includes(q)))) return false;
            }
            return true;
        });

        // Use Super Renderer with Cutoff
        const con = document.getElementById('timelineContainer'); con.innerHTML = '';
        window.superRenderTimelineRows(filtered, cutoffTime);

        if (filtered.length === 0 && (b || l || f)) {
            con.innerHTML += `<div style="padding:15px; color:#64748b; font-size:0.9rem">Filtered 0 machines (Debug v53).<br>B:${escHtml(b)}, L:${escHtml(l)}, Forecast:${escHtml(f)}</div>`;
        }
        if (document.getElementById('filter-count')) document.getElementById('filter-count').textContent = filtered.length + ' machines';
    };

    window.superUpdateLineOptions = function () {
        const b = document.getElementById('filt-bldg').value;
        const lSel = document.getElementById('filt-line');
        const currentLine = lSel.value;
        lSel.innerHTML = '<option value="">All Lines</option>';

        const norm = (v) => String(v || '').trim().toUpperCase();
        const lines = new Set();
        (window.timelineMachines || []).forEach(m => {
            if (b && m._finalBuilding !== norm(b)) return;
            if (m._finalLine && m._finalLine !== '?' && m._finalLine !== 'NULL') lines.add(m._finalLine);
        });
        [...lines].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).forEach(l => {
            lSel.add(new Option(l === 'MACHINES' ? 'Machines' : ('Line ' + l), l));
        });
        if (currentLine && [...lines].includes(currentLine)) lSel.value = currentLine; else lSel.value = '';
        window.superFilterTimeline();
    };

    window.superResetTimelineFilters = function () {
        ['filt-search', 'filt-bldg', 'filt-line', 'filt-status', 'filt-forecast'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
        const overEl = document.getElementById('filt-overproduced'); if (overEl) overEl.checked = false;
        const apprEl = document.getElementById('filt-approval-pending'); if (apprEl) apprEl.checked = false;
        const prioEl = document.getElementById('filt-priority-view'); if (prioEl) prioEl.checked = false;
        if (typeof window.tlClearFilterSelection === 'function') window.tlClearFilterSelection();
        window.superUpdateLineOptions(); window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    // --- STUB LEGACY (Fix Init Error) ---
    window.loadTimeline = function () { console.log('Legacy loadTimeline suppressed by v51'); };

    // Auto-init (Using Super Name)
    if (new URLSearchParams(window.location.search).get('view') === 'timeline') setTimeout(() => { window.superLoadTimeline(); }, 200);

    // --- Interactive Machine Selector Modal ---
    // ── Machine Selector: INSTANT — uses data already loaded with the timeline.
    //    Primary/Secondary machines come from plan._planObj (already in memory).
    //    No API call, no loading delay.
    window.openMachineSelector = function(event, planId, currentMachine, primaryMachine, secondaryMachine) {
        event.stopPropagation();

        // Local HTML-escape (the outer `esc` consts are scoped to other functions).
        const esc = (s) => (s || '').toString().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

        // Build options from data already in memory — 0ms
        const norm = s => String(s||'').trim().toUpperCase();
        const currNorm = norm(currentMachine);
        const machines = [];

        const prim = String(primaryMachine||'').trim();
        if (prim) {
            machines.push({ machine: prim, type: 'Primary' });
        }
        if (secondaryMachine) {
            String(secondaryMachine).split(',').forEach(m => {
                const t = m.trim();
                if (t && norm(t) !== norm(prim)) {
                    machines.push({ machine: t, type: 'Secondary' });
                }
            });
        }
        // Always include current machine so user can see where it is now
        if (currNorm && !machines.some(m => norm(m.machine) === currNorm)) {
            machines.push({ machine: (currentMachine||'').trim(), type: 'Current' });
        }

        // STRICT matching — only show machines that exist in Machine Master.
        // Handles ANY stored format: "HYD-350-1", "B -L1>HYD-350-1", "B -L1-HYD-350-1", etc.
        const simplify = s => String(s||'').toUpperCase().replace(/[^A-Z0-9]/g, '');

        // Build Machine Master lookup: simplify(cleanCode) → allMachines entry
        const masterMap = {};
        (Array.isArray(window.allMachines) ? window.allMachines : []).forEach(m => {
            const key = simplify(m.code || m.name || m.machine || '');
            if (key) masterMap[key] = m;
        });

        // Find Machine Master entry for any stored machine format:
        //   "HYD-350-1"        → direct simplify  → "HYD3501"    → match ✓
        //   "B -L1>HYD-350-1"  → split on '>'     → "HYD3501"    → match ✓
        //   "B -L1-HYD-350-1"  → suffix fallback  → ends "HYD3501" → match ✓
        //   "E-L-1-OM-350-4"   → all three fail                   → null  ✓ (dropped)
        const findInMaster = (raw) => {
            if (!raw) return null;
            const s = String(raw).trim();
            const sim = simplify(s);
            // 1. Direct match (clean code stored, e.g. "HYD-350-1")
            if (masterMap[sim]) return masterMap[sim];
            // 2. After '>' (e.g. "B -L1>HYD-350-1")
            if (s.includes('>')) {
                const k = simplify(s.split('>').pop().trim());
                if (masterMap[k]) return masterMap[k];
            }
            // 3. Suffix match for any separator style (e.g. "B -L1-HYD-350-1")
            //    masterMap key must be ≥4 chars and a true suffix (not equal) of sim
            for (const [k, v] of Object.entries(masterMap)) {
                if (k.length >= 4 && sim.length > k.length && sim.endsWith(k)) return v;
            }
            return null;
        };

        // Tag every requested (primary/secondary/current) machine onto its master entry.
        const typeByKey = {};
        machines.forEach(opt => {
            const entry = findInMaster(opt.machine);
            if (entry) {
                const k = simplify(entry.code || entry.name || entry.machine || '');
                // Keep the strongest tag (Primary > Secondary > Current)
                if (!typeByKey[k] || opt.type === 'Primary') typeByKey[k] = opt.type;
            }
        });

        // P5: Only show machines mapped in Mould Master (Primary / Secondary / Current).
        // Do NOT fall back to showing all machines — an unmapped machine should not appear.
        const currentEntryTop = findInMaster(currentMachine);
        const currentKey = currentEntryTop ? simplify(currentEntryTop.code || currentEntryTop.name || currentEntryTop.machine || '') : simplify(currentMachine);

        const matchedMachines = (Array.isArray(window.allMachines) ? window.allMachines.slice() : [])
            .map(entry => {
                const k = simplify(entry.code || entry.name || entry.machine || '');
                let type = typeByKey[k] || 'Other';
                if (k && k === currentKey) type = 'Current';
                return { machine: entry.code || entry.name || entry.machine || '', type, _entry: entry, _key: k };
            })
            // Only show Primary, Secondary or Current — hide every unrelated machine
            .filter(o => o._key && o.type !== 'Other');

        // Sort the picker list into the same perfect series (building → line → number).
        matchedMachines.sort((a, b) => window.tlMachineSort(a._entry, b._entry));

        const modalId = 'pjdMachineSelectModal';
        let oldModal = document.getElementById(modalId);
        if (oldModal) oldModal.remove();

        let optHtml = '';
        if (!matchedMachines.length) {
            optHtml = `<div style="padding:20px;text-align:center;color:#94a3b8">
                <div style="font-size:2rem;margin-bottom:8px">⚙️</div>
                <div style="font-weight:700;color:#64748b;margin-bottom:4px">No machines mapped for this mould</div>
                <div style="font-size:0.85rem;color:#94a3b8">Go to Masters → Moulds and set Primary / Secondary machines for this mould, then reload the timeline.</div>
            </div>`;
        } else {
            optHtml = matchedMachines.map(opt => {
                // Display name and clean API name both come from the verified Machine Master entry
                const entry = opt._entry;
                const lineVal = String(entry.line || '').trim();
                const machVal = entry.code || entry.name || entry.machine || '';
                const startsWithLine = lineVal && machVal.replace(/\s+/g, '').toLowerCase().startsWith(lineVal.replace(/\s+/g, '').toLowerCase());
                const displayName = (lineVal && !machVal.includes('>') && !startsWithLine) ? lineVal + '>' + machVal : machVal;
                const cleanName   = entry.code || entry.name || entry.machine || '';
                const currentEntry = findInMaster(currentMachine);
                const currentClean = currentEntry ? (currentEntry.code || currentEntry.name || currentEntry.machine || '') : currentMachine;
                const isCurrent   = simplify(cleanName) === simplify(currentClean);
                const typeLC = (opt.type || '').toLowerCase();
                const badgeBg  = typeLC === 'primary' ? '#dcfce7' : typeLC === 'secondary' ? '#e0f2fe' : '#f1f5f9';
                const badgeTxt = typeLC === 'primary' ? '#15803d' : typeLC === 'secondary' ? '#0369a1'  : '#475569';
                const border   = isCurrent ? 'border:2px solid #3b82f6;background:#eff6ff' : 'border:1px solid #e2e8f0;background:#fff';
                const check    = isCurrent
                    ? '<i class="bi bi-check-circle-fill" style="color:#3b82f6;font-size:1.1rem;margin-left:auto"></i>'
                    : '<i class="bi bi-circle" style="color:#cbd5e1;font-size:1.1rem;margin-left:auto"></i>';
                const clickAttr = isCurrent ? '' :
                    `onclick="window.executeMachineChange('${planId}','${esc(cleanName)}','${modalId}')"`;
                const hover = isCurrent ? '' :
                    `onmouseover="this.style.borderColor='#93c5fd';this.style.background='#f8fafc'" onmouseout="this.style.borderColor='#e2e8f0';this.style.background='#fff'"`;
                return `<div ${clickAttr} ${hover}
                    style="display:flex;align-items:center;gap:12px;padding:12px 16px;border-radius:10px;${isCurrent?'cursor:default':'cursor:pointer'};margin-bottom:8px;transition:all 0.15s;${border}">
                    <div style="flex:1">
                        <div style="font-size:1.05rem;font-weight:800;color:#0f172a">${esc(displayName)}</div>
                        <div style="margin-top:3px">
                            <span style="font-size:0.72rem;font-weight:800;text-transform:uppercase;background:${badgeBg};color:${badgeTxt};padding:2px 7px;border-radius:4px">${esc(opt.type)}</span>
                            ${isCurrent ? ' <span style="font-size:0.75rem;color:#3b82f6;font-weight:700">— Current</span>' : ''}
                        </div>
                    </div>
                    ${check}
                </div>`;
            }).join('');
            optHtml = `<div style="color:#64748b;font-size:0.85rem;margin-bottom:12px;padding:8px 12px;background:#f8fafc;border-radius:8px;border:1px solid #e2e8f0">
                <i class="bi bi-info-circle" style="color:#3b82f6"></i>
                Select a machine — plan goes <strong>last</strong> on target machine with status <strong>Stopped</strong>.
            </div>
            <div style="max-height:340px;overflow-y:auto;padding:2px">${optHtml}</div>`;
        }

        const markup = `
            <div id="${modalId}" style="position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(15,23,42,0.45);z-index:999999;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px)">
                <div style="background:white;padding:28px 32px;border-radius:16px;width:460px;max-width:94%;box-shadow:0 25px 50px -12px rgba(0,0,0,0.3);display:flex;flex-direction:column;gap:18px;animation:popIn 0.2s cubic-bezier(0.175,0.885,0.32,1.275)">
                    <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #f1f5f9;padding-bottom:12px;">
                        <div style="font-weight:800;font-size:1.2rem;color:#0f172a;display:flex;align-items:center;gap:8px">
                            <i class="bi bi-cpu" style="color:#3b82f6"></i> Change Machine
                        </div>
                        <button onclick="document.getElementById('${modalId}').remove()" style="border:none;background:none;cursor:pointer;font-size:1.5rem;color:#64748b;font-weight:bold;line-height:1">&times;</button>
                    </div>
                    <div>${optHtml}</div>
                </div>
            </div>
            <style>@keyframes popIn{from{transform:scale(0.9);opacity:0}to{transform:scale(1);opacity:1}}</style>`;
        document.body.insertAdjacentHTML('beforeend', markup);
    };

    window.executeMachineChange = async function(planId, targetMachine, modalId) {
        const api = (window.JPSMS && window.JPSMS.api) ? window.JPSMS.api : window.api;
        if (!api) {
            alert('API client not found');
            return;
        }
        
        const modal = document.getElementById(modalId);
        const container = modal.querySelector('div');
        const originalContent = container.innerHTML;
        container.innerHTML = `
            <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; padding:40px; gap:16px;">
                <div class="spinner-border text-primary" role="status" style="width: 3rem; height: 3rem;"></div>
                <div style="font-weight:700; color:#0f172a; font-size:1.1rem;">Updating Machine...</div>
                <div style="color:#64748b; font-size:0.85rem;">Rescheduling plan to ${targetMachine}</div>
            </div>
        `;
        
        try {
            const res = await api.post('/planning/move', {
                rowId: planId,
                targetMachine: targetMachine
            });
            
            if (res && res.ok) {
                if (window.JPSMS && window.JPSMS.toast) {
                    window.JPSMS.toast('Machine updated successfully!', 'success');
                }
                modal.remove();
                
                window.closeOrderModal();
                
                if (typeof window.superLoadTimeline === 'function') {
                    window.superLoadTimeline();
                } else if (typeof window.loadTimeline === 'function') {
                    window.loadTimeline();
                } else {
                    window.location.reload();
                }
            } else {
                throw new Error(res?.error || 'Failed to change machine');
            }
        } catch(e) {
            console.error(e);
            alert('Error changing machine: ' + e.message);
            modal.innerHTML = originalContent;
        }
    };

})();
