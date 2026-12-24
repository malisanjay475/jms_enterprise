/* Invoice Monitoring page (invoice_monitoring.html). API: /api/invoices. Reader: invoice-reader.js */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t) => JPSMS.toast(m, t);
  const api = (url, opt) => JPSMS.api.request('/invoices' + url, Object.assign({ skipLoader: true }, opt));
  const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body || {}) });
  const S = { meta: null, tab: '', factory: '', f: { from: '', to: '', status: 'open', dept: '', only: '', q: '' }, rep: {}, open: null, req: 0, nw: null };

  const money = (v) => (v == null || v === '' ? '-' : '₹' + Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const short = (v) => { v = Number(v) || 0; return v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : v >= 1e5 ? `₹${(v / 1e5).toFixed(2)} L` : '₹' + Math.round(v).toLocaleString('en-IN'); };
  const qty = (v) => (v == null || v === '' ? '' : String(Number(v)));
  const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '-');
  const day = (s) => (s ? s.split('-').reverse().join('-') : '-');
  const mins = (n) => (n < 60 ? `${Math.max(0, Math.round(n))} min` : n < 1440 ? `${Math.floor(n / 60)} h ${Math.round(n % 60)} min` : `${Math.floor(n / 1440)} d ${Math.floor((n % 1440) / 60)} h`);
  const dueText = (x) => (!x.due_at ? '' : x.late ? `Late by ${since(x.due_at)}` : `Due ${when(x.due_at)}`);
  const since = (d) => mins((Date.now() - new Date(d)) / 60000);
  const st = (k) => (S.meta.statuses[k] || { label: k });
  const dept = (k) => S.meta.depts[k] || '';
  const R = () => S.meta.me.rights;
  const withFactory = (qs) => { if (S.factory) qs.set('factory', S.factory); return qs.toString() ? '?' + qs : ''; };
  const facName = (id) => (S.meta.factories.find((f) => f.id === id) || {}).name || '';
  const opts = (o, v) => Object.entries(o).map(([k, l]) => `<option value="${esc(k)}" ${String(v) === k ? 'selected' : ''}>${esc(l)}</option>`).join('');
  /** Run something from a button: no double click, errors as a message. */
  async function busy(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (e) { toast(e.message, 'error'); return undefined; } finally { if (btn) btn.disabled = false; }
  }

  // ---------------- tabs ----------------
  const works = () => ['gate', 'dock', 'store', 'purchase', 'commercial', 'ho', 'admin'].some((k) => R()[k]);
  function tabs() {
    const r = R(), t = [];
    t.push([works() ? 'queue' : 'dashboard', 'Home']); // one page: the person's queue and where every invoice is
    if (r.gate || r.admin) t.push(['new', 'New inward']);
    if (r.gate || r.dock || r.admin || r.view_all) t.push(['docks', 'Dock board']);
    t.push(['register', 'All invoices']);
    if (r.view_all || r.admin) t.push(['reports', 'Reports']);
    if (r.admin) t.push(['settings', 'Settings']);
    return t;
  }
  function drawTabs() {
    $('tabs').innerHTML = tabs().filter(([k]) => k !== 'new').map(([k, l]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}" aria-pressed="${S.tab === k}">${l}</button>`).join('');
  }
  const VIEWS = { queue: loadHome, new: drawNew, docks: loadDocks, dashboard: loadHome, register: loadRegister, reports: loadReports, settings: loadSettings };
  function go(tab) {
    if (tab === 'queue' || tab === 'dashboard' || !tabs().some(([k]) => k === tab)) tab = tabs()[0][0];
    if (S.tab === 'new' && tab !== 'new' && S.nw && S.nw.docs.length && !confirm('This invoice is not saved yet. Leave it?')) { history.replaceState(null, '', '#new'); return; }
    if (tab !== S.tab) S.nw = null;
    S.tab = tab;
    if (location.hash !== '#' + tab) history.replaceState(null, '', location.pathname + '#' + tab);
    drawTabs();
    $('view').innerHTML = tab === 'new' ? '' : '<div class="empty">Loading…</div>';
    load();
  }
  async function load() {
    const n = ++S.req;
    try { await VIEWS[S.tab](() => n === S.req); } catch (e) { if (n === S.req) $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }

  // ---------------- lists ----------------
  const MAIN = { new: 'Send to dock', at_dock: 'Mark unloaded', unloaded: 'Pass to Store', store: 'Verify material', purchase: 'Verify', commercial: 'Authorise', ho: 'Accept' };
  function badges(x) {
    return `${x.returned ? '<span class="badge returned">Returned</span>' : ''}${x.late ? '<span class="badge late">Late</span>' : ''}${x.doc_type === 'challan' ? '<span class="badge ch">Challan</span>' : ''}${x.shortage ? '<span class="badge returned">Shortage</span>' : ''}`;
  }
  function row(x, action, note) {
    const more = [x.inv_no, x.vehicle_no, x.dock_name && x.status === 'at_dock' ? x.dock_name : '', S.meta.factories.length > 1 && !S.factory ? facName(x.factory_id) : ''].filter(Boolean);
    return `<div class="iv" data-id="${x.id}" tabindex="0" role="button">
      <div><span class="vn">${esc(x.vendor_name)}</span>${badges({ ...x, late: false })}<div class="t2">${esc(more.join(', '))}</div></div>
      <div class="amt">${money(x.total)}</div>
      <div class="due ${x.late ? 'late' : ''}">${esc(note || dueText(x))}</div>
      <div class="go">${action || ''}</div>
      ${x.returned ? `<div class="why">Returned by ${esc(x.returned_by)}: ${esc(x.return_reason)}</div>` : ''}</div>`;
  }
  function queueHtml(rows) {
    const onWay = (x) => !x.received && x.status !== 'unloaded';
    const coming = rows.filter(onWay);
    let h = '';
    Object.keys(S.meta.statuses).forEach((k) => {
      const l = rows.filter((x) => x.status === k && !onWay(x));
      if (l.length) h += `<div class="sec">${esc(st(k).label)} (${l.length})</div>${l.map((x) => row(x, `<span class="btn">${esc(MAIN[k])}</span>`)).join('')}`;
    });
    if (coming.length) {
      h += `<div class="sec">On the way to you (${coming.length}): tap Received when the paper is in your hand</div>${coming.map((x) => row(x, x.status === 'ho' ? '<span class="btn">Check and accept</span>' : `<button class="btn" data-rcv="${x.id}" data-st="${x.status}">Received</button>`)).join('')}`;
    }
    return `<section class="card work"><h2>Waiting for you</h2>${h || '<div class="mut" style="padding-bottom:14px">Nothing is waiting for you.</div>'}</section>`;
  }
  /** Home: the person's queue, the way from the gate to H.O., and what is late elsewhere. */
  async function loadHome(ok) {
    const qs = withFactory(new URLSearchParams());
    const [q, r] = await Promise.all([works() ? api('/queue' + qs) : null, api('/dashboard' + (qs ? qs + '&' : '?') + 'elsewhere=1')]);
    if (!ok()) return;
    const by = Object.fromEntries(r.depts.map((d) => [d.dept, d]));
    const total = r.depts.reduce((n, d) => n + d.n, 0);
    const late = r.late;
    const flow = Object.entries(S.meta.depts).map(([k, l]) => {
      const d = by[k] || { n: 0, amount: 0, late: 0 };
      return `<button class="dept ${d.late ? 'late' : ''} ${q && q.depts.includes(k) ? 'mine' : ''}" data-dept="${k}"><span>${esc(l)}</span><b>${d.n}</b><small class="m">${short(d.amount)}</small>${d.late ? `<small class="old lt">${d.late} late</small>` : `<small class="old">${d.n ? `Oldest ${since(d.oldest)}` : 'Nothing held'}</small>`}</button>`;
    }).join('');
    $('view').innerHTML = `<div class="home ${q ? '' : 'solo'}">
      <section class="route"><div class="rh"><h2>${total} invoice${total === 1 ? '' : 's'} between the gate and H.O.</h2><span>Today: ${r.today.came_in} came in, ${r.today.completed} completed. This month: ${r.today.completed_month} completed</span></div><div class="flow">${flow}</div></section>
      ${q ? queueHtml(q.rows) : ''}
      <section class="side"><h2 class="h">${q ? 'Late in other departments' : 'Late invoices'}</h2>${late.length ? `<ul class="lates">${late.map((x) => `<li><button data-id="${x.id}"><span><b>${esc(x.vendor_name)}</b><small>${esc(st(x.status).label)}, ${esc(x.inv_no)}</small></span><em>${since(x.due_at)}</em></button></li>`).join('')}</ul>` : `<div class="mut">No invoice is late${q ? ' in other departments' : ''}.</div>`}</section></div>`;
  }
  async function loadRegister(ok) {
    if (!$('fQ')) {
      const statuses = Object.assign({ '': 'All statuses', open: 'All open' }, Object.fromEntries(Object.entries(S.meta.statuses).map(([k, v]) => [k, v.label])));
      $('view').innerHTML = `<div class="bar"><input class="inp" id="fQ" aria-label="Search" placeholder="Search vendor, invoice, JMS no, vehicle, PO, GRN" value="${esc(S.f.q)}" style="flex:1 1 240px">
        <select class="inp" id="fStatus" aria-label="Status">${opts(statuses, S.f.status)}</select>
        <select class="inp" id="fDept" aria-label="Held by">${opts(Object.assign({ '': 'Held by anyone' }, S.meta.depts), S.f.dept)}</select>
        <select class="inp" id="fOnly" aria-label="Show">${opts({ '': 'Everything', late: 'Late', returned: 'Returned', shortage: 'Shortage / damage', challan: 'Challans' }, S.f.only)}</select>
        <input class="inp" type="date" id="fFrom" aria-label="From date" value="${esc(S.f.from)}"><input class="inp" type="date" id="fTo" aria-label="To date" value="${esc(S.f.to)}">
        <button class="btn" id="bXls"><i class="bi bi-file-earmark-excel"></i> Excel</button></div><div id="list"></div>`;
      [['fStatus', 'status'], ['fDept', 'dept'], ['fOnly', 'only'], ['fFrom', 'from'], ['fTo', 'to']].forEach(([id, k]) => { $(id).onchange = () => { S.f[k] = $(id).value; load(); }; });
      $('fQ').oninput = () => { clearTimeout(S.qt); S.qt = setTimeout(() => { S.f.q = $('fQ') ? $('fQ').value : S.f.q; if (S.tab === 'register') load(); }, 350); };
      $('bXls').onclick = () => { window.location.href = '/api/invoices/export.xlsx' + withFactory(filters()); };
    }
    const r = await api('/list' + withFactory(filters()));
    if (!ok() || !$('list')) return;
    $('list').innerHTML = !r.rows.length ? '<div class="empty">No invoice matches.</div>'
      : `<div class="sum"><span><b>${r.sum.n}</b> invoices</span><span><b>${money(r.sum.amount)}</b></span>${r.sum.n > r.rows.length ? `<span>Showing the newest ${r.rows.length}. Excel has all of them.</span>` : ''}</div>
      <div class="card tw reg"><table class="g"><thead><tr><th>JMS no</th><th>Vendor</th><th>Invoice</th><th>Date</th><th class="n">Amount</th><th>Status</th><th>Held by</th><th>Since</th><th>GRN</th></tr></thead><tbody>
      ${r.rows.map((x) => `<tr data-id="${x.id}" tabindex="0"><td class="no">${esc(x.inv_no)}</td><td class="vn">${esc(x.vendor_name)}</td><td class="ino">${esc(x.invoice_no)}</td><td class="dtm x">${day(x.invoice_date)}</td><td class="n">${money(x.total)}</td>
        <td class="stt">${esc(st(x.status).label)} ${badges(x)}</td><td class="x">${x.holder_dept ? esc(dept(x.holder_dept)) : ''}${x.holder_dept && !x.received ? ' <span class="badge way">On the way</span>' : ''}</td><td class="dtm x">${when(x.status_since)}</td><td class="x">${esc(x.grn_nos)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  const filters = () => { const q = new URLSearchParams(); Object.entries(S.f).forEach(([k, v]) => { if (v) q.set(k, v); }); return q; };

  async function loadDocks(ok) {
    const r = await api('/docks' + withFactory(new URLSearchParams()));
    if (!ok()) return;
    const waiting = r.trucks.filter((x) => x.status === 'new');
    const docks = r.docks.filter((d) => d.active);
    $('view').innerHTML = `${docks.length ? `<div class="docks">${docks.map((d) => {
      const on = r.trucks.filter((x) => x.dock_id === d.id && x.status === 'at_dock');
      return `<div class="dk ${on.length ? '' : 'free'}"><h3>${esc(d.name)} <span class="badge ${on.length ? '' : 'completed'}">${on.length ? 'Busy' : 'Free'}</span></h3>
        ${S.meta.factories.length > 1 && !S.factory ? `<div class="mut">${esc(facName(d.factory_id))}</div>` : ''}
        ${on.length ? `<div class="veh">${esc(on[0].vehicle_no)}</div><div class="mut">On the dock for ${since(on[0].status_since)}</div>${on.map((x) => `<button class="lnk" data-id="${x.id}">${esc(x.inv_no)} · ${esc(x.vendor_name)}</button>`).join('')}` : ''}</div>`;
    }).join('')}</div>` : `<div class="empty">No dock is set up yet. ${R().admin ? 'Add the docks in Settings.' : 'Ask the Invoice admin to add the docks.'}</div>`}
      <div class="sec">Trucks waiting (${waiting.length})</div>${waiting.length ? `<div class="card">${waiting.map((x) => row(x, R().gate || R().admin ? '<span class="btn">Send to dock</span>' : '')).join('')}</div>` : '<div class="mut">No truck is waiting.</div>'}`;
  }

  // ---------------- new inward ----------------
  const NF = [['vendor_name', 'Vendor name *'], ['vendor_gstin', 'Vendor GSTIN'], ['invoice_no', 'Invoice number *'], ['invoice_date', 'Invoice date *', 'date'], ['total', 'Grand total *', 'num'],
    ['vehicle_no', 'Vehicle number *'], ['driver_name', 'Driver name'], ['driver_mobile', 'Driver mobile', 'tel']];
  const NM = [['po_no', 'PO number'], ['eway_no', 'E-way bill number'], ['buyer_gstin', 'Buyer GSTIN'], ['taxable', 'Taxable value', 'num'], ['cgst', 'CGST', 'num'], ['sgst', 'SGST', 'num'], ['igst', 'IGST', 'num'],
    ['freight', 'Freight', 'num'], ['round_off', 'Round-off', 'num'], ['irn', 'IRN'], ['gate', 'Gate']];
  const field = ([k, l, t], v, p = 'n_') => `<div class="fld"><label for="${p}${k}">${l}</label><input class="inp" id="${p}${k}" data-k="${k}" ${t === 'date' ? 'type="date"' : t === 'num' ? 'inputmode="decimal"' : t === 'tel' ? 'type="tel" maxlength="13"' : ''} value="${esc(v)}" autocomplete="off"></div>`;

  function drawNew(ok, keep) {
    if (S.nw && !keep) return;
    const k = keep || {};
    S.nw = { docs: [], items: [], read: null, touched: new Set(Object.keys(k)), run: 0 };
    $('view').innerHTML = `<form class="nw" id="nwF" novalidate>
      <div class="card"><h2>1. Photo of the invoice</h2>
        <div class="pick"><button type="button" class="btn pri big" id="bCam"><i class="bi bi-camera"></i> Take photo</button><button type="button" class="btn big" id="bFile"><i class="bi bi-upload"></i> Choose photo or PDF</button></div>
        <input type="file" id="iCam" accept="image/*" capture="environment" hidden><input type="file" id="iFile" accept="image/jpeg,image/png,image/webp,application/pdf" multiple hidden>
        <div class="mut" style="margin-top:8px">Every page, flat and in good light. Reading is done on this device; the invoice is not sent to any outside service.</div>
        <div class="shots" id="shots"></div><div id="rd" role="status"></div></div>
      <div class="card"><h2>2. Check the details against the paper</h2><div id="nwNote"></div>
        <div class="grid">${S.meta.factories.length > 1 ? `<div class="fld"><label for="n_fac">Factory *</label><select class="inp" id="n_fac"><option value="">Choose</option>${S.meta.factories.map((f) => `<option value="${f.id}" ${String(k.factory_id || S.factory) === String(f.id) ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>` : ''}
          <div class="fld"><label for="n_type">Paper</label><select class="inp" id="n_type"><option value="invoice">Invoice</option><option value="challan">Delivery challan only</option></select></div>
          ${NF.map((f) => field(f, k[f[0]] || '')).join('')}</div>
        <details><summary>More details</summary><div class="grid">${NM.map((f) => field(f, k[f[0]] || '')).join('')}</div></details>
        <div id="nwItems" class="mut"></div>
        <div class="foot"><button class="btn ok big" id="bSave" type="submit"><i class="bi bi-check2"></i> Save invoice</button></div></div></form>`;
    $('bCam').onclick = () => $('iCam').click();
    $('bFile').onclick = () => $('iFile').click();
    ['iCam', 'iFile'].forEach((id) => { $(id).onchange = async () => { const l = [...$(id).files]; $(id).value = ''; await addDocs(l); }; });
    $('nwF').addEventListener('input', (e) => { const f = e.target.dataset.k; if (f) { S.nw.touched.add(f); e.target.classList.remove('unsure', 'doubt'); } });
    $('nwF').addEventListener('change', (e) => { if (['vendor_name', 'vendor_gstin', 'invoice_no', 'invoice_date', 'buyer_gstin'].includes(e.target.dataset.k) || ['n_fac', 'n_type'].includes(e.target.id)) checkNew(); });
    $('shots').addEventListener('click', (e) => { const b = e.target.closest('[data-del]'); if (b) { S.nw.docs.splice(+b.dataset.del, 1); drawShots(); } });
    $('nwF').addEventListener('submit', (e) => { e.preventDefault(); saveNew(); });
  }
  function drawShots() {
    const box = $('shots');
    box.innerHTML = '';
    S.nw.docs.forEach((d, i) => {
      const el = document.createElement('div');
      el.className = 'shot';
      el.appendChild(d.pages[0]);
      el.insertAdjacentHTML('beforeend', `<button type="button" data-del="${i}" aria-label="Remove ${esc(d.name)}"><i class="bi bi-x-lg"></i></button>${d.blurred ? '<small>Looks blurred. Take it again.</small>' : ''}`);
      box.appendChild(el);
    });
  }
  async function addDocs(list) {
    const nw = S.nw;
    for (const f of list) {
      if (nw.docs.length >= 10) { toast('At most 10 pages.', 'error'); break; }
      try { nw.docs.push(await InvoiceReader.prepare(f)); } catch (e) { toast(e.message, 'error'); }
    }
    if (S.nw !== nw || !$('shots')) return;
    drawShots();
    if (nw.docs.length) readDocs();
  }
  async function readDocs() {
    const nw = S.nw, run = ++nw.run;
    const live = () => S.nw === nw && nw.run === run && $('rd');
    $('rd').innerHTML = '<div class="note"><span id="rdS">Reading…</span><progress id="rdP" max="1" value="0"></progress></div>';
    const s = S.meta.settings[$('n_fac') ? $('n_fac').value : S.meta.factories[0].id];
    const own = s ? s.own_gstins : [].concat(...Object.values(S.meta.settings).map((x) => x.own_gstins));
    let r;
    try {
      r = await InvoiceReader.read(nw.docs, { own, onStage: (t) => { if (live()) $('rdS').textContent = t; }, onProgress: (p) => { if (live()) $('rdP').value = p; } });
    } catch (e) { if (live()) $('rd').innerHTML = `<div class="note warn">${esc(e.message)} Type the main details and continue.</div>`; return; }
    if (!live()) return;
    nw.read = r; nw.items = r.items;
    Object.entries(r.fields).forEach(([k, v]) => {
      const el = $('n_' + k);
      if (!el || nw.touched.has(k)) return;
      el.value = v; el.classList.toggle('unsure', r.unsure.includes(k)); el.classList.toggle('doubt', r.doubt.includes(k));
    });
    const got = Object.keys(r.fields).length;
    const named = (l) => l.map((k) => (document.querySelector(`label[for="n_${k}"]`) || { textContent: k }).textContent.replace(/\s*\*$/, '')).join(', ');
    const missing = ['vendor_name', 'invoice_no', 'invoice_date', 'total'].filter((k) => !r.fields[k] && !nw.touched.has(k));
    $('rd').innerHTML = r.readBy === 'qr' ? '<div class="note good">The GST QR code was read. Vendor GSTIN, number, date and total are exact.</div>'
      : got ? '<div class="note warn">The details were read automatically. Check every marked box against the paper.' + (r.doubt.length ? ` <b>Not sure about: ${esc(named(r.doubt))}.</b>` : '') + (missing.length ? ` Not read: ${esc(named(missing))}. A closer photo of only the paper reads better.` : '') + '</div>'
        : '<div class="note warn">Nothing could be read. Take the photo once more, or type the main details and continue.</div>';
    $('nwItems').textContent = r.items.length ? `${r.items.length} item line${r.items.length > 1 ? 's' : ''} read${r.itemCount ? ` of ${r.itemCount}` : ''}. Store checks and corrects them.` : 'No item lines were read. Store will enter them.';
    checkNew();
  }
  /** Vendor Master match, duplicate and wrong-buyer warnings while the form is open. */
  async function checkNew() {
    const nw = S.nw, v = (k) => $('n_' + k).value.trim();
    const notes = [];
    try {
      if (v('vendor_gstin') && !InvoiceReader.gstinOk(v('vendor_gstin').toUpperCase().replace(/[^A-Z0-9]/g, ''))) notes.push(['warn', 'The vendor GSTIN is not correct. Check it against the paper.']);
      if (v('vendor_name') || v('vendor_gstin')) {
        const m = (await api('/vendor-match?' + new URLSearchParams({ gstin: v('vendor_gstin'), name: v('vendor_name') }))).vendor;
        if (S.nw !== nw || !$('nwNote')) return;
        if (m) {
          if (!nw.touched.has('vendor_name')) { $('n_vendor_name').value = m.vendor_name; $('n_vendor_name').classList.remove('unsure', 'doubt'); }
          nw.vendor = m;
        } else { nw.vendor = null; notes.push(['', 'New vendor: not in the Vendor Master yet. Purchase will see this.']); }
      }
      if (v('invoice_no') && v('invoice_date') && (v('vendor_name') || v('vendor_gstin'))) {
        const d = (await api('/duplicate?' + new URLSearchParams({ invoice_no: v('invoice_no'), invoice_date: v('invoice_date'), vendor_name: v('vendor_name'), vendor_gstin: v('vendor_gstin'), doc_type: $('n_type').value }))).duplicate;
        if (S.nw !== nw || !$('nwNote')) return;
        if (d) notes.push(['bad', `${d.message} Stop the truck and call Purchase.`, d.id]);
      }
      const fid = $('n_fac') ? $('n_fac').value : S.meta.factories[0].id;
      const own = (S.meta.settings[fid] || { own_gstins: [] }).own_gstins;
      const buyer = v('buyer_gstin').toUpperCase();
      if (own.length && buyer && !own.includes(buyer)) notes.push(['bad', `This invoice is addressed to GSTIN ${buyer}, which is not this factory. Check before unloading.`]);
    } catch (e) { notes.push(['warn', e.message]); }
    if (S.nw === nw && $('nwNote')) $('nwNote').innerHTML = notes.map(([c, t, id]) => `<div class="note ${c}">${esc(t)}${id ? ` <button type="button" class="lnk" data-id="${id}">Open it</button>` : ''}</div>`).join('');
  }
  async function saveNew() {
    const nw = S.nw;
    if (!nw.docs.length) { toast('Take a photo of the invoice first.', 'error'); return; }
    const d = { factory_id: $('n_fac') ? $('n_fac').value : S.meta.factories[0].id, doc_type: $('n_type').value, items: nw.items, read_by: nw.read ? nw.read.readBy : 'typed', read_text: nw.read ? nw.read.text : '' };
    NF.concat(NM).forEach(([k]) => { d[k] = $('n_' + k).value.trim(); });
    if (nw.vendor) { d.vendor_address = nw.vendor.address || ''; d.vendor_phone = nw.vendor.phone || ''; }
    const fd = new FormData();
    fd.append('data', JSON.stringify(d));
    nw.docs.forEach((x) => fd.append('files', x.file, x.name));
    const r = await busy($('bSave'), () => api('/inward', { method: 'POST', body: fd }));
    if (!r) return;
    S.nw = { docs: [], run: nw.run + 1 };
    $('view').innerHTML = `<div class="card done"><div class="mut">Saved. Stamp the paper and write this number on it:</div><div class="bigno">${esc(r.inv_no)}</div>
      <div class="acts"><button class="btn ok big" data-id="${r.id}"><i class="bi bi-truck"></i> Send to dock</button><button class="btn big" id="bSame">Another invoice, same truck</button><button class="btn big" id="bNext">New truck</button></div></div>`;
    $('bSame').onclick = () => { S.nw = null; drawNew(null, { factory_id: d.factory_id, vehicle_no: d.vehicle_no, driver_name: d.driver_name, driver_mobile: d.driver_mobile, gate: d.gate }); };
    $('bNext').onclick = () => { S.nw = null; drawNew(null, { factory_id: d.factory_id, gate: d.gate }); };
  }

  // ---------------- one invoice ----------------
  const TRAVEL = ['new', 'at_dock', 'unloaded', 'store', 'purchase', 'commercial', 'ho', 'completed'];
  const BTN = {
    receive: ['Received', 'bi-check2', 'ok'], send_dock: ['Send to dock', 'bi-truck', 'ok'], unload: ['Mark unloaded', 'bi-box-seam', 'ok'], pass_store: ['Pass to Store', 'bi-arrow-right', 'ok'],
    pass_purchase: ['Verify and pass to Purchase', 'bi-arrow-right', 'ok'], pass_commercial: ['Verify and pass to Commercial', 'bi-arrow-right', 'ok'], authorise: ['Add GRN and authorise', 'bi-patch-check', 'ok'],
    send_ho: ['Sent to H.O.', 'bi-send', 'ok'], accept: ['Accept', 'bi-check2-all', 'ok']
  };
  async function openInv(id) {
    const r = await busy(null, () => api('/' + encodeURIComponent(id)));
    if (r) drawInv(r);
  }
  function closeInv() {
    if (S.dirty && !confirm('Your changes to the items are not saved. Close anyway?')) return;
    S.dirty = false; S.open = null;
    $('ovl').classList.remove('on');
    if (new URLSearchParams(location.search).has('i')) history.replaceState(null, '', location.pathname + location.hash);
    if (S.tab !== 'new') load();
    if (S.back && document.contains(S.back)) S.back.focus();
  }
  function drawInv(r) {
    if (!$('ovl').classList.contains('on')) S.back = document.activeElement;
    S.open = r; S.dirty = false;
    const x = r.invoice, can = r.can, at = TRAVEL.indexOf(x.status);
    const main = Object.keys(BTN).filter((k) => can[k] && !(k === 'receive' && ['unloaded', 'ho'].includes(x.status)));
    const meta = (list) => `<dl class="meta">${list.filter(([, v]) => v).map(([l, v]) => `<div><dt>${l}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
    const acts = main.length || can.return || can.cancel || can.remark;
    const holder = x.holder_dept ? `Held by ${dept(x.holder_dept)}${x.received ? '' : `, on the way to ${dept(x.next_dept)}`} · ${since(x.status_since)}` : x.status === 'cancelled' ? `Cancelled: ${x.cancel_reason || ''}` : `Completed ${when(x.completed_at)}`;
    $('md').innerHTML = `<div class="mh"><div class="dh"><div><h2 id="mdT">${esc(x.vendor_name)}</h2><div class="mut">${esc(x.inv_no)}, ${x.doc_type === 'challan' ? 'challan' : 'invoice'} ${esc(x.invoice_no)}</div><div class="mut">${esc(holder)} ${badges(x)}</div></div><div class="tot">${money(x.total)}</div><button class="btn" id="mdX" aria-label="Close"><i class="bi bi-x-lg"></i></button></div>
      ${x.status === 'cancelled' ? '' : `<ol class="steps">${TRAVEL.map((s, i) => `<li class="${i < at || x.status === 'completed' ? 'past' : i === at ? 'now' : ''}">${esc(st(s).label)}</li>`).join('')}</ol>`}</div>
      <div class="mb ${acts ? 'act' : ''}">
      ${x.returned ? `<div class="note bad">Returned by ${esc(x.returned_by)}: ${esc(x.return_reason)}</div>` : ''}
      ${acts ? `<div class="mainact acts">${main.map((k) => `<button class="btn big ${BTN[k][2]}" data-act="${k}"><i class="bi ${BTN[k][1]}"></i> ${BTN[k][0]}</button>`).join('')}
        ${can.return ? '<button class="btn danger" data-act="return"><i class="bi bi-arrow-return-left"></i> Return</button>' : ''}${can.remark ? '<button class="btn" data-act="remark"><i class="bi bi-chat-left-text"></i> Remark</button>' : ''}${can.cancel ? '<button class="btn danger" data-act="cancel">Cancel invoice</button>' : ''}</div>` : ''}
      <div class="dt"><div class="pics"><div class="acts" style="margin-bottom:10px">${can.add_file ? `<select class="inp" id="fKind" aria-label="What is the file">${opts(S.meta.file_kinds, { unloaded: 'signed', at_dock: 'damage', store: 'damage', commercial: 'grn' }[x.status] || 'other')}</select><button class="btn" id="bAdd"><i class="bi bi-camera"></i> Add photo or PDF</button><input type="file" id="iAdd" accept="image/*,application/pdf" multiple hidden>` : ''}</div>
        ${r.files.map((f) => `<figure><div data-file="${f.id}" data-mime="${esc(f.mime)}">${f.mime === 'application/pdf' ? '<div class="note">Opening the PDF…</div>' : `<a href="/api/invoices/files/${f.id}" target="_blank" rel="noopener"><img loading="lazy" src="/api/invoices/files/${f.id}" alt="${esc(S.meta.file_kinds[f.kind])}"></a>`}</div>
          <figcaption><span><b>${esc(S.meta.file_kinds[f.kind])}</b> · ${esc(f.added_by)}, ${when(f.created_at)}</span><a href="/api/invoices/files/${f.id}?download=1">Download</a></figcaption></figure>`).join('')}</div>
      <div><div class="card"><h3 class="dh" style="margin-bottom:8px"><span>Details</span>${can.edit || can.edit_gate ? '<button class="btn sm" id="bEdit"><i class="bi bi-pencil"></i> Correct</button>' : ''}</h3>
        ${r.totals && !r.totals.ok ? `<div class="note warn">Items and tax come to ${money(r.totals.sum)}, but the total is ${money(x.total)} (difference ${money(Math.abs(r.totals.diff))}).</div>` : ''}
        ${x.vendor_id ? '' : '<div class="note">This vendor is not in the Vendor Master yet.</div>'}
        ${meta([[x.doc_type === 'challan' ? 'Challan no' : 'Invoice no', x.invoice_no], ['Date', day(x.invoice_date)], ['Total', money(x.total)], ['Vendor GSTIN', x.vendor_gstin], ['Vendor phone', x.vendor_phone], ['Vendor address', x.vendor_address], ['PO', x.po_no || x.po_reason], ['Challan no', x.challan_no],
    ['Taxable', x.taxable && money(x.taxable)], ['CGST', x.cgst && money(x.cgst)], ['SGST', x.sgst && money(x.sgst)], ['IGST', x.igst && money(x.igst)], ['Freight', x.freight && money(x.freight)], ['Round-off', x.round_off && money(x.round_off)], ['Buyer', x.buyer_name], ['Buyer GSTIN', x.buyer_gstin], ['E-way bill', x.eway_no], ['IRN', x.irn],
    ['Factory', facName(x.factory_id)], ['Gate', x.gate], ['Vehicle', x.vehicle_no], ['Driver', [x.driver_name, x.driver_mobile].filter(Boolean).join(', ')], ['Time in', when(x.time_in)], ['Time out', x.time_out && when(x.time_out)], ['Dock', x.dock_name], ['Count', x.count_result && S.meta.count_results[x.count_result]], ['Count remark', x.count_note],
    ['GRN', x.grn_nos], ['Authorised', x.authorised_at && `${x.authorised_by}, ${when(x.authorised_at)}`], ['Sent with', x.sent_with]])}</div>
        <div class="card"><h3>Items</h3><div id="items"></div></div>
        <div class="card"><h3>History</h3><ul class="hist">${r.events.map(ev).join('')}</ul></div></div></div></div>`;
    drawItems(r.items);
    $('mdX').onclick = closeInv;
    if ($('bEdit')) $('bEdit').onclick = editInv;
    if ($('bAdd')) { $('bAdd').onclick = () => $('iAdd').click(); $('iAdd').onchange = () => addFiles([...$('iAdd').files], $('fKind').value, $('bAdd')); }
    $('ovl').classList.add('on');
    const now = $('md').querySelector('.steps .now');
    if (now) now.parentElement.scrollLeft = now.offsetLeft - 16; // a phone shows only a part of the steps
    drawPdfs();
  }
  function ev(e) {
    const who = `<div class="w">${esc(e.by_user)}, ${when(e.created_at)}</div>`;
    const T = {
      created: () => 'Entered at the gate', received: () => `Received by ${dept(e.to_value)}`, moved: () => `${st(e.from_value).label} → ${st(e.to_value).label}`, returned: () => `Returned to ${st(e.to_value).label.replace('With ', '')}`,
      cancelled: () => 'Cancelled', changed: () => `${e.from_value} → ${e.to_value}`, file: () => `Added ${S.meta.file_kinds[e.to_value] || 'file'}`, authorised: () => `Authorised, GRN ${e.to_value}`, remark: () => 'Remark'
    };
    return `<li>${esc((T[e.kind] || (() => e.kind))())}${e.note ? `: ${esc(e.note)}` : ''}${who}</li>`;
  }
  async function drawPdfs() {
    for (const el of document.querySelectorAll('#md [data-mime="application/pdf"]')) {
      const id = el.dataset.file;
      try {
        const res = await fetch('/api/invoices/files/' + id, { credentials: 'same-origin' });
        if (!res.ok) throw new Error();
        const p = await InvoiceReader.pdfPages(new Uint8Array(await res.arrayBuffer()), 5, 1100);
        el.replaceChildren(...p.pages);
        if (p.count > 5) el.insertAdjacentHTML('beforeend', `<div class="mut">First 5 of ${p.count} pages. Download to see all.</div>`);
      } catch (_) { el.innerHTML = '<div class="note warn">The PDF could not be shown. Use Download.</div>'; }
    }
  }
  async function addFiles(list, kind, btn) {
    if (!list.length) return null;
    return busy(btn, async () => {
      const fd = new FormData();
      fd.append('kind', kind);
      for (const f of list) { const d = await InvoiceReader.prepare(f); fd.append('files', d.file, d.name); }
      const r = await api(`/${S.open.invoice.id}/files`, { method: 'POST', body: fd });
      const typed = S.dirty ? readItems() : null; // a photo must not lose quantities typed just before
      drawInv(r);
      if (typed) { drawItems(typed); S.dirty = true; }
      toast('Added');
      return r;
    });
  }

  // items: [key, label, class, is a number]
  const COLS = [['description', 'Description', 'd w2'], ['qty', 'Invoice qty', 'n', 1], ['received_qty', 'Received qty', 'n', 1], ['remark', 'Remark', 'd w2'], ['unit', 'Unit', ''], ['item_code', 'Code', ''], ['hsn', 'HSN', ''], ['rate', 'Rate', 'n', 1], ['discount', 'Discount', 'n', 1], ['tax_pct', 'Tax %', 'n', 1], ['amount', 'Amount', 'n', 1]];
  function drawItems(items) {
    const can = S.open.can;
    const editable = (k) => (k === 'received_qty' ? can.edit_received : k === 'remark' ? can.edit || can.edit_received : can.edit);
    const any = can.edit || can.edit_received;
    const cell = (it, [k, l, c, n]) => {
      const v = n ? qty(it[k]) : it[k] || '';
      const cls = c.replace('d ', '');
      return `<td class="${cls}" data-l="${l}">${editable(k) ? `<input class="inp ${c.startsWith('d') ? 'd' : ''}" data-c="${k}" aria-label="${l}" ${n ? 'inputmode="decimal"' : ''} value="${esc(v)}">` : esc(v)}</td>`;
    };
    $('items').innerHTML = `${items.length ? `<div class="tw"><table class="g it"><thead><tr>${COLS.map(([, l, c]) => `<th class="${c.includes('n') && !c.includes('d') ? 'n' : ''}">${l}</th>`).join('')}${can.edit ? '<th></th>' : ''}</tr></thead><tbody>
      ${items.map((it) => `<tr data-item="${Number(it.id) || ''}">${COLS.map((c) => cell(it, c)).join('')}${can.edit ? '<td class="w2"><button class="btn sm danger" data-rm aria-label="Remove item"><i class="bi bi-trash"></i></button></td>' : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="mut">No items yet.</div>'}
      ${any ? `<div class="acts" style="margin-top:10px">${can.edit ? '<button class="btn sm" id="itAdd"><i class="bi bi-plus-lg"></i> Add item</button>' : ''}${can.edit_received && items.length ? '<button class="btn sm" id="itAll">Received = invoice qty</button>' : ''}<button class="btn pri sm" id="itSave">Save items</button></div>` : ''}`;
    S.items = items;
    $('items').oninput = () => { S.dirty = true; };
    $('items').onclick = (e) => { const b = e.target.closest('[data-rm]'); if (b) { const l = readItems(); l.splice([...$('items').querySelectorAll('tbody tr')].indexOf(b.closest('tr')), 1); drawItems(l); S.dirty = true; } };
    if ($('itAdd')) $('itAdd').onclick = () => { drawItems(readItems().concat({})); S.dirty = true; };
    if ($('itAll')) $('itAll').onclick = () => { drawItems(readItems().map((i) => ({ ...i, received_qty: i.received_qty == null || i.received_qty === '' ? i.qty : i.received_qty }))); S.dirty = true; };
    if ($('itSave')) $('itSave').onclick = () => saveItems($('itSave'));
  }
  function readItems() {
    return [...$('items').querySelectorAll('tbody tr')].map((tr, i) => {
      const o = { ...S.items[i], id: tr.dataset.item ? Number(tr.dataset.item) : null };
      tr.querySelectorAll('[data-c]').forEach((el) => { o[el.dataset.c] = el.value.trim(); });
      return o;
    });
  }
  async function saveItems(btn) {
    const r = await busy(btn, () => post(`/${S.open.invoice.id}/edit`, { items: readItems() }));
    if (r) { drawInv(r); toast('Items saved'); }
    return r;
  }

  // ---------------- dialogs ----------------
  /** Small form over the invoice. save(form values) returns true to close. */
  function ask(title, body, label, save, cls = 'ok') {
    const from = document.activeElement;
    $('askMd').innerHTML = `<form id="askF" novalidate><h2 id="askT">${esc(title)}</h2>${body}<div class="foot"><button type="button" class="btn" id="askX">Close</button><button class="btn ${cls}" id="askOk">${esc(label)}</button></div></form>`;
    const close = () => { $('ask').classList.remove('on'); if (document.contains(from)) from.focus(); };
    S.askClose = close;
    $('askX').onclick = close;
    $('askF').onsubmit = async (e) => {
      e.preventDefault();
      const v = {};
      $('askF').querySelectorAll('[name]').forEach((el) => { if (el.type === 'checkbox') v[el.name] = el.checked; else if (el.type !== 'radio' || el.checked) v[el.name] = el.value.trim(); });
      if (await busy($('askOk'), () => save(v))) close();
    };
    $('ask').classList.add('on');
    const first = $('askF').querySelector('input:not([type=file]), select, textarea');
    if (first) first.focus();
  }
  const area = (n, l, v = '') => `<div class="fld" style="margin-top:12px"><label for="q_${n}">${l}</label><textarea class="inp" id="q_${n}" name="${n}">${esc(v)}</textarea></div>`;
  const line = (n, l, v = '') => `<div class="fld" style="margin-top:12px"><label for="q_${n}">${l}</label><input class="inp" id="q_${n}" name="${n}" value="${esc(v)}" autocomplete="off"></div>`;
  const tick = (n, l) => `<label class="chk"><input type="checkbox" name="${n}"><span>${l}</span></label>`;
  async function act(action, body, x = S.open.invoice) {
    try {
      const r = await post(`/${x.id}/action`, { action, from: x.status, ...body });
      if (r.closed && S.open) { S.dirty = false; closeInv(); } else if (S.open) drawInv(r); else load();
      const n = r.invoice;
      toast(action === 'receive' ? `${n.inv_no} received` : ['remark', 'authorise'].includes(action) ? 'Saved' : `${n.inv_no}: ${st(n.status).label}`);
      return true;
    } catch (e) {
      if (/already|refreshed|cannot do this now/.test(e.message) && S.open) { const r = await api('/' + x.id).catch(() => null); if (r) drawInv(r); }
      throw e;
    }
  }
  const DO = {
    receive: () => act('receive'),
    remark: () => ask('Remark', area('note', 'Remark'), 'Save', (v) => act('remark', v)),
    return: () => ask('Return the invoice', `<div class="mut" style="margin-top:6px">It goes back one department.</div>${area('reason', 'Reason *')}`, 'Return', (v) => act('return', v), 'danger'),
    cancel: () => ask('Cancel the invoice', `<div class="mut" style="margin-top:6px">For a refused truck or a wrong entry. This cannot be undone.</div>${area('reason', 'Reason *')}`, 'Cancel invoice', (v) => act('cancel', v), 'danger'),
    async send_dock() {
      const x = S.open.invoice;
      const r = await api('/docks?factory=' + x.factory_id);
      const free = r.docks.filter((d) => d.active && !r.trucks.some((t) => t.status === 'at_dock' && t.dock_id === d.id && t.vehicle_no !== x.vehicle_no));
      if (!free.length) { ask('Send to dock', `<div class="note warn">${r.docks.some((d) => d.active) ? 'No dock is free. The truck waits, and the invoice stays New.' : 'No dock is set up yet. The Invoice admin adds docks in Settings.'}</div>`, 'OK', () => true); return; }
      ask('Send to dock', `<div class="fld" style="margin-top:12px"><label for="q_dock_id">Free dock *</label><select class="inp" id="q_dock_id" name="dock_id">${free.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>${tick('stamped', `Inward stamp is on the paper, with ${esc(x.inv_no)} written on it`)}`, 'Send to dock', (v) => act('send_dock', v));
    },
    unload: () => ask('Mark unloaded', `<div class="fld" style="margin-top:12px"><label for="q_count_result">Count against the invoice *</label><select class="inp" id="q_count_result" name="count_result"><option value="">Choose</option>${opts(S.meta.count_results)}</select></div>${area('count_note', 'What is short, excess or damaged')}${tick('signed', 'I signed the invoice and gave the driver the receiving copy')}`, 'Mark unloaded', (v) => act('unload', v)),
    pass_store() {
      const has = S.open.files.some((f) => f.kind === 'signed');
      if (has) { ask('Pass to Store', '<div class="note">The time out is recorded now. Hand the paper to the Store Manager.</div>', 'Pass to Store', () => act('pass_store')); return; }
      ask('Pass to Store', '<div class="note">Check the dock supervisor\'s signature, then photograph the signed invoice.</div><div class="fld"><label for="q_sf">Photo of the signed invoice *</label><input class="inp" type="file" id="q_sf" accept="image/*,application/pdf" capture="environment"></div>', 'Pass to Store', async () => {
        const f = [...$('q_sf').files];
        if (!f.length) throw new Error('Take the photo first.');
        return (await addFiles(f, 'signed')) && act('pass_store');
      });
    },
    async pass_purchase() {
      if (S.dirty && !(await saveItems())) return;
      ask('Verify and pass to Purchase', `<div class="note">The received quantity of every item is checked, and the paper is signed.</div>${area('note', 'Remark')}`, 'Pass to Purchase', (v) => act('pass_purchase', v));
    },
    async pass_commercial() {
      if (S.dirty && !(await saveItems())) return;
      const x = S.open.invoice;
      ask('Verify and pass to Commercial', `${line('po_no', 'PO number', x.po_no)}${line('po_reason', 'If there is no PO, the reason', x.po_reason)}${area('note', x.shortage ? 'What was agreed with the vendor' : 'Remark')}${tick('checked', 'Vendor, item, rate, tax and terms are checked, and the paper is signed')}`, 'Pass to Commercial', (v) => act('pass_commercial', v));
    },
    authorise() {
      const has = S.open.files.some((f) => f.kind === 'grn');
      ask('Add GRN and authorise', `${line('grn_nos', 'GRN number from the ERP * (more than one: separate with commas)', S.open.invoice.grn_nos)}<div class="fld" style="margin-top:12px"><label for="q_gf">GRN copy ${has ? '(already added; choose only to add another)' : '*'}</label><input class="inp" type="file" id="q_gf" accept="image/*,application/pdf"></div><div class="note">Your name and the time are recorded as the authorisation. The paper must be signed too.</div>`, 'Authorise', async (v) => {
        if (!v.grn_nos) throw new Error('Enter the GRN number from the ERP.');
        const f = [...$('q_gf').files];
        if (!f.length && !S.open.files.some((y) => y.kind === 'grn')) throw new Error('Choose the GRN copy.');
        if (f.length && !(await addFiles(f, 'grn'))) return false;
        $('q_gf').value = '';
        return act('authorise', v);
      });
    },
    send_ho: () => ask('Sent to H.O.', `<div class="note">Attach the printed GRN copy to the signed invoice.</div>${line('sent_with', 'Courier or person carrying it *')}`, 'Sent to H.O.', (v) => act('send_ho', v)),
    accept: () => ask('Accept the invoice', tick('in_hand', 'The signed invoice and the GRN copy are in my hand'), 'Accept', (v) => act('accept', v))
  };
  function editInv() {
    const { invoice: x, can } = S.open;
    const head = [['vendor_name', 'Vendor name'], ['vendor_gstin', 'Vendor GSTIN'], ['invoice_no', x.doc_type === 'challan' ? 'Challan number' : 'Invoice number'], ['invoice_date', 'Date', 'date'], ['total', 'Grand total', 'num'], ['vendor_phone', 'Vendor phone'], ['vendor_address', 'Vendor address'], ['buyer_name', 'Buyer']].concat(NM.filter(([k]) => k !== 'gate'));
    const gate = [['gate', 'Gate'], ['vehicle_no', 'Vehicle number'], ['driver_name', 'Driver name'], ['driver_mobile', 'Driver mobile', 'tel']];
    const list = (can.edit ? head : []).concat(can.edit_gate ? gate : []);
    const val = (k, t) => (t === 'num' ? qty(x[k]) : x[k] || '');
    ask('Correct the details', `${can.edit && x.doc_type === 'challan' ? tick('to_invoice', 'The invoice has come: enter its number, date and total below') : ''}<div class="grid" style="margin-top:12px">${list.map((f) => field(f, val(f[0], f[2]), 'e_')).join('')}</div>`, 'Save', async (v) => {
      const b = {};
      list.forEach(([k, , t]) => { const y = $('e_' + k).value.trim(); if (y !== String(val(k, t))) b[k] = y; });
      if (v.to_invoice) b.doc_type = 'invoice';
      if (!Object.keys(b).length) return true;
      const typed = S.dirty ? readItems() : null;
      drawInv(await post(`/${x.id}/edit`, b));
      if (typed) { drawItems(typed); S.dirty = true; }
      toast('Saved');
      return true;
    });
  }

  // ---------------- reports ----------------
  async function loadReports(ok) {
    const q = new URLSearchParams();
    if (S.rep.from) q.set('from', S.rep.from);
    if (S.rep.to) q.set('to', S.rep.to);
    const r = await api('/reports' + withFactory(q));
    if (!ok()) return;
    S.rep = { from: r.from, to: r.to };
    const h = (v) => (v == null ? '-' : mins(Number(v) * 60));
    const by = Object.fromEntries(r.stages.map((s) => [s.status, s]));
    $('view').innerHTML = `<div class="bar"><input class="inp" type="date" id="rF" aria-label="From date" value="${r.from}"><input class="inp" type="date" id="rT" aria-label="To date" value="${r.to}"><span class="mut">Invoices that came in between these dates</span></div>
      <div class="sum"><span>Invoices <b>${r.sum.n}</b></span><span>Amount <b>${short(r.sum.amount)}</b></span><span>Completed <b>${r.sum.completed}</b></span><span>Gate to H.O. on average <b>${r.sum.avg_days == null ? '-' : Number(r.sum.avg_days).toFixed(1) + ' days'}</b></span><span>Returned at least once <b>${r.sum.returned}</b></span><span>Shortage or damage <b>${r.sum.shortage}</b></span></div>
      <div class="card"><h2>Time in each status</h2><div class="tw"><table class="g"><thead><tr><th>Status</th><th>Department</th><th class="n">Invoices</th><th class="n">Average</th><th class="n">Longest</th></tr></thead><tbody>${Object.entries(S.meta.statuses).filter(([, s]) => s.dept).map(([k, s]) => `<tr><td>${esc(s.label)}</td><td>${esc(dept(s.dept))}</td><td class="n">${by[k] ? by[k].n : 0}</td><td class="n">${h(by[k] && by[k].avg_h)}</td><td class="n">${h(by[k] && by[k].max_h)}</td></tr>`).join('')}</tbody></table></div><div class="mut" style="margin-top:8px">All hours, nights and holidays included. Open invoices count up to now.</div></div>
      <div class="card"><h2>Vendors</h2><div class="tw"><table class="g"><thead><tr><th>Vendor</th><th class="n">Invoices</th><th class="n">Amount</th><th class="n">Completed</th><th class="n">Shortage or damage</th></tr></thead><tbody>${r.vendors.map((v) => `<tr><td>${esc(v.vendor_name)}</td><td class="n">${v.n}</td><td class="n">${money(v.amount)}</td><td class="n">${v.completed}</td><td class="n">${v.shortage}</td></tr>`).join('') || '<tr><td colspan="5">No invoices.</td></tr>'}</tbody></table></div></div>
      <div class="card"><h2>Shortage and damage</h2><div class="tw"><table class="g"><thead><tr><th>JMS no</th><th>Vendor</th><th>Invoice</th><th>Dock count</th><th>Remarks</th></tr></thead><tbody>${r.shortages.map((x) => `<tr data-id="${x.id}" tabindex="0"><td class="no">${esc(x.inv_no)}</td><td>${esc(x.vendor_name)}</td><td>${esc(x.invoice_no)}</td><td>${esc(S.meta.count_results[x.count_result] || '')}</td><td>${esc([x.count_note, x.item_notes].filter(Boolean).join('; '))}</td></tr>`).join('') || '<tr><td colspan="5">None.</td></tr>'}</tbody></table></div></div>`;
    $('rF').onchange = () => { S.rep.from = $('rF').value; load(); };
    $('rT').onchange = () => { S.rep.to = $('rT').value; load(); };
  }

  // ---------------- settings ----------------
  async function loadSettings(ok) {
    const f = Number(S.factory) || S.meta.factories[0].id;
    const r = await api('/docks?factory=' + f);
    if (!ok()) return;
    const s = S.meta.settings[f];
    const U = { min: 'minutes', whour: 'working hours', wday: 'working days' };
    $('view').innerHTML = `${S.meta.factories.length > 1 ? `<div class="note">Settings of <b>${esc(facName(f))}</b>. Choose another factory at the top.</div>` : ''}
      <div class="card"><h2>Docks</h2><div class="tw"><table class="g dks"><tbody>${r.docks.map((d) => `<tr><td><input class="inp" aria-label="Dock name" data-dn="${d.id}" value="${esc(d.name)}"></td><td><label class="chk" style="margin:8px 0"><input type="checkbox" data-da="${d.id}" ${d.active ? 'checked' : ''}> In use</label></td><td><button class="btn sm" data-ds="${d.id}">Save</button></td></tr>`).join('')}</tbody></table></div>
        <form class="acts" id="dF" style="margin-top:10px"><input class="inp" id="dN" placeholder="New dock name" aria-label="New dock name"><button class="btn pri"><i class="bi bi-plus-lg"></i> Add dock</button></form></div>
      <form class="card" id="sF"><h2>Time limits</h2><div class="mut" style="margin-bottom:10px">After the limit an invoice shows Late and the department is told. After twice the limit, the Invoice admins are told too. 0 means no limit.</div>
        <div class="grid">${Object.entries(S.meta.statuses).filter(([, x]) => x.dept).map(([k, x]) => { const l = s.limits[k] || x.limit; return `<div class="fld"><span class="l">${esc(x.label)}</span><div style="display:flex;gap:6px"><input class="inp" style="width:84px" inputmode="decimal" aria-label="${esc(x.label)} limit" data-ln="${k}" value="${l.n}"><select class="inp" aria-label="${esc(x.label)} unit" data-lu="${k}">${opts(U, l.unit)}</select></div></div>`; }).join('')}</div>
        <h2 style="margin-top:18px">Working time</h2><div class="grid"><div class="fld"><label for="wS">Day starts</label><input class="inp" type="time" id="wS" value="${esc(s.work_start)}"></div><div class="fld"><label for="wE">Day ends</label><input class="inp" type="time" id="wE" value="${esc(s.work_end)}"></div>
          <div class="fld"><label for="wO">Weekly off</label><select class="inp" id="wO">${[['-1', 'None'], ['0', 'Sunday'], ['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday'], ['4', 'Thursday'], ['5', 'Friday'], ['6', 'Saturday']].map(([k, l]) => `<option value="${k}" ${String(s.weekly_off) === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="fld wide"><label for="wG">Our own GSTINs (one per line)</label><textarea class="inp" id="wG">${esc(s.own_gstins.join('\n'))}</textarea><span class="mut">Used to tell the buyer from the vendor, and to warn when an invoice is addressed to someone else.</span></div></div>
        <div class="foot"><button class="btn pri" id="sOk">Save settings</button></div></form>`;
    const dock = (btn, b) => busy(btn, async () => { await post('/docks', { factory_id: f, ...b }); toast('Saved'); load(); });
    $('dF').onsubmit = (e) => { e.preventDefault(); dock(e.submitter, { name: $('dN').value }); };
    $('view').querySelectorAll('[data-ds]').forEach((b) => { b.onclick = () => { const q = (a) => document.querySelector(`[${a}="${b.dataset.ds}"]`); dock(b, { id: b.dataset.ds, name: q('data-dn').value, active: q('data-da').checked }); }; });
    $('sF').onsubmit = (e) => {
      e.preventDefault();
      const limits = {};
      $('sF').querySelectorAll('[data-ln]').forEach((el) => { limits[el.dataset.ln] = { n: Number(el.value), unit: $('sF').querySelector(`[data-lu="${el.dataset.ln}"]`).value }; });
      busy($('sOk'), async () => {
        const x = await post('/settings', { factory_id: f, limits, work_start: $('wS').value, work_end: $('wE').value, weekly_off: Number($('wO').value), own_gstins: $('wG').value.split(/[\s,]+/) });
        S.meta.settings[f] = x.settings;
        toast('Settings saved');
      });
    };
  }

  // ---------------- start ----------------
  document.addEventListener('click', (e) => {
    const t = e.target;
    const rcv = t.closest('[data-rcv]');
    if (rcv) { e.stopPropagation(); busy(rcv, () => act('receive', {}, { id: rcv.dataset.rcv, status: rcv.dataset.st })); return; }
    const a = t.closest('#md [data-act]');
    if (a) { busy(a, async () => DO[a.dataset.act]()); return; }
    const tab = t.closest('#tabs [data-tab]');
    if (tab) { if (tab.dataset.tab !== S.tab) go(tab.dataset.tab); return; }
    const d = t.closest('.dept[data-dept]');
    if (d) { S.f = { from: '', to: '', status: 'open', dept: d.dataset.dept, only: '', q: '' }; go('register'); return; }
    const o = t.closest('#view [data-id]');
    if (o) openInv(o.dataset.id);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if ($('ask').classList.contains('on')) S.askClose(); else if ($('ovl').classList.contains('on')) closeInv(); }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.iv[data-id], tr[data-id]')) { e.preventDefault(); openInv(e.target.dataset.id); }
  });
  window.addEventListener('beforeunload', (e) => { if (S.dirty || (S.nw && S.nw.docs.length)) e.preventDefault(); });
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (S.meta && h && h !== S.tab) go(h); });

  async function boot() {
    JPSMS.renderShell();
    document.body.append($('ovl'), $('ask'));
    try { S.meta = await api('/me'); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (!S.meta.factories.length) { $('view').innerHTML = '<div class="empty">No factory is assigned to you. Ask the administrator.</div>'; return; }
    if (S.meta.factories.length > 1) {
      const cur = localStorage.getItem('jpsms_factory_id');
      S.factory = S.meta.factories.some((f) => String(f.id) === cur) ? cur : '';
      $('fac').innerHTML = `<option value="">All factories</option>${S.meta.factories.map((f) => `<option value="${f.id}" ${String(f.id) === S.factory ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}`;
      $('fac').hidden = false;
      $('fac').onchange = () => { S.factory = $('fac').value; if (S.tab !== 'new') load(); };
    }
    $('bNew').hidden = !(R().gate || R().admin);
    $('bNew').onclick = () => { if (S.tab !== 'new') go('new'); };
    $('bRefresh').onclick = () => { if (S.tab !== 'new') load(); };
    const i = new URLSearchParams(location.search).get('i'); // before go(), which clears it from the address
    go(location.hash.slice(1) || tabs()[0][0]);
    if (i) openInv(i);
    setInterval(() => { if (!document.hidden && ['queue', 'dashboard', 'docks'].includes(S.tab) && !$('ovl').classList.contains('on')) load(); }, 30000);
  }
  boot();
})();
