/*
 * Table day status on the packing plan board (assembly.html): mark a table "No plan" with a
 * reason, or "WIP stock packing" with its manpower, for one day.
 *   PackTableDay.load(day)              -> { entries, reasons }
 *   PackTableDay.find(entries, station, table)
 *   PackTableDay.open({ day, station, table, label, entry, reasons, onChange })
 * Needs JPSMS (app.js).
 */
(function (g) {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const low = (v) => String(v ?? '').trim().toLowerCase();
    const api = (url, opts = {}) => JPSMS.api.request(url, { skipLoader: true, silentError: true, ...opts });
    const REASONS = ['Table close', 'No manpower', 'No moulded stock', 'No packing material', 'Manpower shifted', 'Other'];
    let box = null;

    function ensureCss() {
        if (document.getElementById('ptdCss')) return;
        const st = document.createElement('style');
        st.id = 'ptdCss';
        st.textContent = `
            .ptd-back { position: fixed; inset: 0; background: rgba(15,23,42,.45); display: flex; align-items: center; justify-content: center; z-index: 1300; padding: 16px; }
            .ptd-box { background: #fff; border-radius: 12px; width: min(440px, 100%); max-height: calc(100vh - 32px); overflow: auto; box-shadow: 0 20px 50px rgba(15,23,42,.25); }
            .ptd-top { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px; border-bottom: 1px solid #e2e8f0; }
            .ptd-top h3 { margin: 0; font-size: 1rem; }
            .ptd-top small { display: block; color: #64748b; font-weight: 400; font-size: .8rem; margin-top: 2px; }
            .ptd-x { border: 0; background: none; font-size: 1.1rem; cursor: pointer; color: #475569; padding: 4px 8px; }
            .ptd-body { padding: 14px 16px; display: grid; gap: 12px; }
            .ptd-kinds { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
            .ptd-kind { border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 10px; background: #fff; text-align: left; cursor: pointer; font: inherit; }
            .ptd-kind b { display: block; font-size: .9rem; }
            .ptd-kind small { color: #64748b; font-size: .76rem; }
            .ptd-kind[aria-pressed="true"] { border-color: #2563eb; background: #eff6ff; }
            .ptd-lbl { display: block; font-size: .78rem; font-weight: 600; color: #475569; margin-bottom: 4px; }
            .ptd-foot { display: flex; gap: 8px; justify-content: flex-end; padding: 12px 16px; border-top: 1px solid #e2e8f0; flex-wrap: wrap; }
            .ptd-foot .ptd-del { margin-right: auto; color: #b42318; }
        `;
        document.head.appendChild(st);
    }

    async function load(day) {
        try {
            const res = await api(`/packing/table-days?date=${encodeURIComponent(day)}&days=1`);
            return { entries: res.data || [], reasons: res.reasons || REASONS };
        } catch (_) { return { entries: [], reasons: REASONS }; }
    }

    const find = (entries, station, table) => (entries || []).find(e => low(e.station_name) === low(station) && low(e.table_code) === low(table)) || null;

    function close() { if (box) { box.remove(); box = null; } }

    function open(o) {
        ensureCss();
        close();
        const e = o.entry || null;
        const st = { kind: e ? e.kind : 'NO_PLAN', busy: false };
        const reasons = o.reasons && o.reasons.length ? o.reasons : REASONS;
        box = document.createElement('div');
        box.className = 'ptd-back';
        const dayText = new Date(o.day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });
        box.innerHTML = `<div class="ptd-box" role="dialog" aria-modal="true" aria-label="Table ${esc(o.table)} on ${esc(dayText)}">
            <div class="ptd-top"><h3>Table ${esc(o.table)}<small>${esc(o.label || o.station)} · ${esc(dayText)}</small></h3><button type="button" class="ptd-x" data-x="1" aria-label="Close"><i class="bi bi-x-lg"></i></button></div>
            <div class="ptd-body">
                <div class="ptd-kinds" role="group" aria-label="What the table does">
                    <button type="button" class="ptd-kind" data-kind="NO_PLAN"><b><i class="bi bi-slash-circle"></i> No plan</b><small>Table not used today, give the reason</small></button>
                    <button type="button" class="ptd-kind" data-kind="WIP"><b><i class="bi bi-box-seam"></i> WIP stock packing</b><small>Packing WIP stock, no job card</small></button>
                </div>
                <div data-for="NO_PLAN"><label class="ptd-lbl" for="ptdReason">Reason</label>
                    <select id="ptdReason" class="form-control"><option value="">Choose…</option>${reasons.map(r => `<option${e && e.reason === r ? ' selected' : ''}>${esc(r)}</option>`).join('')}</select></div>
                <div data-for="WIP"><label class="ptd-lbl" for="ptdPersons">Manpower</label>
                    <input id="ptdPersons" type="number" min="1" max="99" class="form-control" value="${esc(e && e.persons ? e.persons : '')}"></div>
                <div data-for="WIP"><label class="ptd-lbl" for="ptdItem">Item (optional)</label>
                    <input id="ptdItem" class="form-control" maxlength="160" value="${esc(e ? e.item_name : '')}" placeholder="What WIP stock is packed"></div>
                <div><label class="ptd-lbl" for="ptdNote">Note <span id="ptdNoteNeed" style="font-weight:400;color:#64748b">(optional)</span></label>
                    <input id="ptdNote" class="form-control" maxlength="200" value="${esc(e ? e.note : '')}"></div>
            </div>
            <div class="ptd-foot">
                ${e ? '<button type="button" class="btn btn-outline ptd-del" data-del="1"><i class="bi bi-trash"></i> Remove</button>' : ''}
                <button type="button" class="btn btn-outline" data-x="1">Cancel</button>
                <button type="button" class="btn btn-primary" data-save="1"><i class="bi bi-check2"></i> Save</button>
            </div></div>`;
        document.body.appendChild(box);
        const $q = (s) => box.querySelector(s);

        function show() {
            box.querySelectorAll('[data-kind]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.kind === st.kind)));
            box.querySelectorAll('[data-for]').forEach(d => { d.hidden = d.dataset.for !== st.kind; });
            $q('#ptdNoteNeed').textContent = st.kind === 'NO_PLAN' && $q('#ptdReason').value === 'Other' ? '(needed)' : '(optional)';
        }

        async function save() {
            if (st.busy) return;
            const body = {
                day: o.day, station: o.station, table: o.table, kind: st.kind,
                reason: $q('#ptdReason').value, persons: $q('#ptdPersons').value, item_name: $q('#ptdItem').value.trim(), note: $q('#ptdNote').value.trim()
            };
            if (st.kind === 'NO_PLAN' && !body.reason) return JPSMS.toast('Choose why the table has no plan', 'error');
            if (st.kind === 'NO_PLAN' && body.reason === 'Other' && body.note.length < 3) return JPSMS.toast('Write the reason in the note', 'error');
            if (st.kind === 'WIP' && !(Number(body.persons) > 0)) return JPSMS.toast('Enter the manpower', 'error');
            st.busy = true;
            try {
                const res = await api('/packing/table-days', { method: 'POST', body: JSON.stringify(body) });
                if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not save');
                JPSMS.toast(`Table ${o.table}: ${st.kind === 'WIP' ? 'WIP stock packing' : 'no plan'} saved`, 'success');
                close();
                if (o.onChange) o.onChange();
            } catch (err) { st.busy = false; JPSMS.toast(err.message || 'Could not save', 'error'); }
        }

        async function remove() {
            if (st.busy || !e) return;
            if (!confirm(`Remove "${e.kind === 'WIP' ? 'WIP stock packing' : 'No plan'}" from table ${o.table}?`)) return;
            st.busy = true;
            try {
                const res = await api(`/packing/table-days/${encodeURIComponent(e.sync_id)}`, { method: 'DELETE' });
                if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not remove');
                close();
                if (o.onChange) o.onChange();
            } catch (err) { st.busy = false; JPSMS.toast(err.message || 'Could not remove', 'error'); }
        }

        box.addEventListener('click', ev => {
            const t = ev.target;
            if (t === box || t.closest('[data-x]')) return close();
            const k = t.closest('[data-kind]');
            if (k) { st.kind = k.dataset.kind; return show(); }
            if (t.closest('[data-save]')) return save();
            if (t.closest('[data-del]')) return remove();
        });
        box.addEventListener('change', ev => { if (ev.target.id === 'ptdReason') show(); });
        box.addEventListener('keydown', ev => { if (ev.key === 'Escape') close(); });
        show();
        (st.kind === 'WIP' ? $q('#ptdPersons') : $q('#ptdReason')).focus();
    }

    g.PackTableDay = { load, find, open, close, REASONS };
})(window);
