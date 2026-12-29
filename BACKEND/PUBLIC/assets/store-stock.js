/* Store Stock page (store_stock.html). API: /api/store. Label: store-label.js. Charts: invoice-charts.js */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t) => JPSMS.toast(m, t);
  const api = (url, opt) => JPSMS.api.request('/store' + url, Object.assign({ skipLoader: true }, opt));
  const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body || {}), silentError: true }); // busy() shows the message
  const num = (v) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 }));
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const day = (s) => (s ? s.split('-').reverse().join('-') : '');
  const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '');
  const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
  const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const size = (x) => StoreLabel.size(x);
  // crypto.randomUUID is missing on http pages (factory servers), getRandomValues is not
  const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
  const IN = '#0b63b5', OUT = '#dd5f16';

  const TYPES = {
    IN: { tab: 'in', label: 'Inward', right: 'inward', qty: 'Quantity in' },
    OUT: { tab: 'out', label: 'Outward', right: 'outward', qty: 'Quantity out' },
    COUNT: { tab: 'count', label: 'Stock count', right: 'adjust', qty: 'Counted' }
  };
  const ISSUE_TO = ['Packing', 'Dispatch', 'Moulding', 'Assembly', 'Other factory', 'Return to vendor', 'Damaged / scrap'];
  const S = {
    meta: null, tab: '', factory: '', rows: [], byId: new Map(), byCode: new Map(), req: 0,
    f: { q: '', state: 'all', type: '', vendor: '', shown: 100 }, e: { q: '', type: '', from: '', to: '' }, st: { from: '', to: '', q: '' },
    locs: [], stamp: '', all: null, a: { q: '', loc: '', shown: 100 },
    draft: { IN: null, OUT: null, COUNT: null }
  };
  const R = () => S.meta.me.rights;
  const facName = (id) => (S.meta.factories.find((f) => String(f.id) === String(id)) || {}).name || '';
  const qs = (o = {}) => { const p = new URLSearchParams(); Object.entries({ factory: S.factory, ...o }).forEach(([k, v]) => { if (v !== '' && v != null) p.set(k, v); }); return p.toString() ? `?${p}` : ''; };
  async function busy(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (e) { toast(e.message, 'error'); return undefined; } finally { if (btn) btn.disabled = false; }
  }

  // ---------------- the item list, kept in the page: search and scan need no waiting ----------------
  async function loadStock() {
    useStock(await api('/stock' + qs()));
  }
  function useStock({ rows, locations, stamp }) {
    S.rows = rows; S.locs = locations; S.stamp = stamp;
    S.byId = new Map(rows.map((x) => [x.id, x]));
    S.byCode = new Map();
    rows.forEach((x) => (x.alt_codes || []).forEach((c) => S.byCode.set(c, x)));
    rows.forEach((x) => {
      S.byCode.set(x.item_code, x);
      x.find = `${x.item_code} ${(x.alt_codes || []).join(' ')} ${x.name} ${size(x)} ${x.bin || ''} ${x.split.map((k) => (k.l ? locName(k.l) : '')).join(' ')} ${x.used_for.join(' ')}`.toLowerCase();
      x.state = !x.entries ? 'new' : x.stock <= 0 ? 'out' : x.min_qty != null && x.stock <= x.min_qty ? 'low' : 'ok';
    });
  }
  // ---------------- locations: where the stock lies ----------------
  const NONE = 'No location';
  const locName = (id, locs = S.locs) => (id ? (locs.find((l) => l.id === id) || {}).name || 'Unknown location' : NONE);
  /** Locations that can be chosen in the factory of the entry. None: the factory works without locations. */
  const locsOf = (factory) => S.locs.filter((l) => l.active && String(l.factory_id) === String(factory));
  const lies = (x, loc) => x.split.filter((s) => (s.l || '') === loc && (!entryFactory() || String(s.f) === entryFactory())).reduce((t, s) => r3(t + s.q), 0);
  const splitText = (list, u = '') => list.map((s) => `<span class="nb">${esc(s.name)} <b>${num(s.q)}</b>${u ? ` ${esc(u)}` : ''}</span>`).join(', ');
  const byScan = (v) => S.byCode.get(StoreLabel.read(v).item);
  function search(q, rows = S.rows) {
    const w = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!w.length) return rows;
    const hit = rows.filter((x) => w.every((k) => x.find.includes(k)));
    const lead = w[0];
    // an item found by its own code or name comes before one found by a product that uses it
    const rank = (x) => (x.item_code.toLowerCase().includes(lead) ? 0 : x.name.toLowerCase().includes(lead) ? 1 : 2);
    return hit.map((x) => [rank(x), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  }
  const STATE = { ok: 'In stock', low: 'Low', out: 'Out of stock', new: 'No entry yet' };
  const chip = (x) => `<span class="ss-st ${x.state}">${STATE[x.state]}</span>`;

  // ---------------- tabs ----------------
  function tabs() {
    const r = R(), t = [['dashboard', 'Dashboard', 'bi-speedometer2']];
    if (r.inward) t.push(['in', 'Inward', 'bi-box-arrow-in-down']);
    if (r.outward) t.push(['out', 'Outward', 'bi-box-arrow-up']);
    if (r.adjust) t.push(['count', 'Stock count', 'bi-clipboard-check']);
    t.push(['all', 'All stock', 'bi-boxes'], ['stock', 'All items', 'bi-table'], ['entries', 'All entries', 'bi-journal-text'], ['statement', 'Statement', 'bi-bar-chart-line']);
    if (r.location) t.push(['locations', 'Locations', 'bi-geo-alt']);
    if (r.master || r.adjust) t.push(['master', 'Item master', 'bi-file-earmark-excel']);
    return t;
  }
  const VIEWS = { dashboard: drawDashboard, in: () => drawEntry('IN'), out: () => drawEntry('OUT'), count: () => drawEntry('COUNT'), all: drawAll, stock: drawStock, locations: drawLocations, entries: drawEntries, statement: drawStatement, master: drawMaster };
  function go(tab) {
    if (!tabs().some(([k]) => k === tab)) tab = 'dashboard';
    S.tab = tab;
    if (location.hash !== '#' + tab) history.replaceState(null, '', location.pathname + '#' + tab);
    $('tabs').innerHTML = tabs().map(([k, l, i]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}" aria-pressed="${S.tab === k}"><i class="bi ${i}"></i>${l}</button>`).join('');
    const on = $('tabs').querySelector('.on');
    $('tabs').scrollLeft = on.offsetLeft - $('tabs').offsetLeft - 40;
    draw();
  }
  async function draw() {
    const n = ++S.req;
    tip(null);
    S.live = null;
    try { await VIEWS[S.tab](() => n === S.req); } catch (e) { if (n === S.req) $('view').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
  }
  async function refresh() { await loadStock(); await draw(); }
  /** The stock lists stay up to date by themselves while they are open. */
  const LIVE_MS = 15000;
  async function live() {
    if (document.hidden || !['all', 'stock'].includes(S.tab) || !S.live) return;
    const n = S.req, all = S.tab === 'all', factory = S.factory;
    const r = await api('/stock' + (all ? `?since=${S.all.stamp}` : qs({ since: S.stamp })), { silentError: true }).catch(() => null); // no connection: the next turn tries again
    if (!r || r.same || n !== S.req || factory !== S.factory) return;
    if (all) S.all = r; else useStock(r);
    S.live();
  }
  const more = (left) => (left > 0 ? `<div class="more"><button class="btn" id="bMore">Show ${Math.min(left, 100)} more of ${num(left)}</button></div>` : '');
  /** Redraw a list while the person types, without losing the search box. */
  function typing(input, fn) { let t; input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(fn, 160); }); }

  // ---------------- dashboard ----------------
  async function drawDashboard(ok) {
    const to = today();
    const s = await api('/summary' + qs({ from: plus(to, -29), to }));
    if (!ok()) return;
    const live = S.rows.filter((x) => x.active), n = (k) => live.filter((x) => x.state === k).length;
    const inStock = live.filter((x) => x.stock > 0);
    const kg = inStock.reduce((t, x) => t + x.stock * (x.weight_kg || 0), 0);
    const t = s.days[s.days.length - 1] || { qty_in: 0, qty_out: 0 };
    const one = S.factory || S.meta.factories.length === 1;
    const noMin = live.filter((x) => x.min_qty == null).length;
    const buy = live.filter((x) => (x.state === 'low' || x.state === 'out')).sort((a, b) => b.monthly_qty - a.monthly_qty);
    const wide = $('view').clientWidth;
    const w = Math.round((matchMedia('(max-width: 1180px)').matches ? wide : (wide - 18) * 7 / 12) - 50);
    const C = InvoiceCharts, FLOW = [{ name: 'Inward', color: IN }, { name: 'Outward', color: OUT }];
    const any = s.days.some((d) => d.qty_in || d.qty_out);
    const short = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' });
    const out = s.party.filter((p) => p.move_type === 'OUT').slice(0, 8);
    const none = '<div class="empty">Nothing in the last 30 days.</div>';
    $('view').innerHTML = `
      ${live.length ? '' : `<div class="card empty"><i class="bi bi-file-earmark-excel"></i><b>No items yet</b>${R().master ? 'Upload the Corrugated Master Excel to begin. <p><button class="btn pri" data-tab="master">Open Item master</button></p>' : 'The item master has not been uploaded yet.'}</div>`}
      <div class="kpi">
        <button data-state="in"><span>Items in stock</span><b>${num(inStock.length)}</b><small>of ${num(live.length)} items</small></button>
        <div><span>Pieces in stock</span><b>${num(r3(inStock.reduce((a, x) => a + x.stock, 0)))}</b><small>${num(Math.round(kg))} kg of board</small></div>
        <button data-go="IN"><span>Inward today</span><b>${num(t.qty_in)}</b><small>pieces</small></button>
        <button data-go="OUT"><span>Outward today</span><b>${num(t.qty_out)}</b><small>pieces</small></button>
        <button data-state="low" class="${n('low') ? 'bad' : ''}"><span>Low stock</span><b>${one ? num(n('low')) : '-'}</b><small>${!one ? 'choose one factory' : noMin ? `${num(noMin)} items have no minimum` : 'at or under the minimum'}</small></button>
        <button data-state="out" class="${n('out') ? 'bad' : ''}"><span>Out of stock</span><b>${num(n('out'))}</b><small>${num(n('new'))} without an entry</small></button>
      </div>
      <div class="two"><section class="card"><div class="ch"><h2>Inward and outward, last 30 days</h2>${C.legend(FLOW)}</div>${any ? C.columns(s.days.map((d) => ({ label: short(d.day), v: [d.qty_in, d.qty_out], tip: `${num(d.qty_in)} in, ${num(d.qty_out)} out|${short(d.day)}` })), FLOW, { width: w, left: 50, axis: (v) => (v >= 1000 ? `${num(v / 1000)}k` : v), name: 'Pieces in and out per day' }) : none}</section>
      <section class="card"><h2>Issued to</h2>${out.length ? C.bars(out.map((p) => ({ label: p.party, parts: [{ v: p.qty, color: OUT }], text: num(p.qty), tip: `${num(p.qty)} pieces|${p.party}` }))) : none}</section></div>
      <div class="two"><section class="card"><h2>To buy: low or out of stock</h2>${buy.length ? `<div class="tw"><table class="sg st"><thead><tr><th>Item</th><th class="n">Stock</th><th class="n">Minimum</th><th class="n">Monthly</th><th>Vendor</th></tr></thead><tbody>${buy.slice(0, 12).map((x) => `<tr data-item="${x.id}"><td class="nm"><b>${esc(x.item_code)}</b><small>${esc(x.name)}</small></td><td class="n" data-l="Stock">${num(x.stock)}</td><td class="n" data-l="Minimum">${num(x.min_qty) || '-'}</td><td class="n" data-l="Monthly need">${num(Math.ceil(x.monthly_qty))}</td><td>${esc(x.vendor1)}</td></tr>`).join('')}</tbody></table></div>${buy.length > 12 ? `<p><button class="lnk" data-state="${n('low') ? 'low' : 'out'}">See all ${num(buy.length)}</button></p>` : ''}` : '<div class="empty">Nothing is low.</div>'}</section>
      <section class="card"><h2>Most issued items</h2>${s.top.length ? C.bars(s.top.map((x) => ({ label: `${x.item_code} ${x.name}`, parts: [{ v: x.qty, color: OUT }], text: num(x.qty), tip: `${num(x.qty)} pieces|${x.item_code} ${x.name}`, go: `item:${x.id}` }))) : none}</section></div>`;
  }

  // ---------------- all stock: every factory and location together ----------------
  async function drawAll(ok) {
    const f = S.a;
    S.all = await api('/stock');
    if (!ok()) return;
    const facs = S.meta.factories;
    $('view').innerHTML = `<div class="kpi all" id="aSum"></div><div class="bar"><div class="find"><i class="bi bi-search"></i><input class="inp" id="aq" value="${esc(f.q)}" placeholder="Search item code, name, size, location or product" aria-label="Search"></div>
        <select class="inp" id="aLoc" aria-label="Location"></select><button class="btn" id="bXls"><i class="bi bi-file-earmark-excel"></i> Excel</button></div><div class="card" id="list"></div>`;
    const list = () => {
      const { rows: all, locations } = S.all, many = facs.length > 1;
      const key = (s) => s.l || `none:${s.f}`;
      const opts = facs.map((c) => [c, [...locations.filter((l) => l.factory_id === c.id).map((l) => [l.id, l.name + (l.active ? '' : ' (off)')]), [`none:${c.id}`, NONE]]]);
      $('aLoc').innerHTML = `<option value="">All locations</option>${opts.map(([c, o]) => `<optgroup label="${esc(c.name)}">${o.map(([k, l]) => `<option value="${k}" ${k === f.loc ? 'selected' : ''}>${esc(l)}</option>`).join('')}</optgroup>`).join('')}`;
      all.forEach((x) => { x.find = x.find || `${x.item_code} ${(x.alt_codes || []).join(' ')} ${x.name} ${size(x)} ${x.split.map((k) => (k.l ? locName(k.l, locations) : '')).join(' ')} ${x.used_for.join(' ')}`.toLowerCase(); });
      // with a location chosen only the stock in it counts
      const rows = search(f.q, all).map((x) => { const split = f.loc ? x.split.filter((s) => key(s) === f.loc) : x.split; return { x, split, q: r3(split.reduce((t, s) => t + s.q, 0)) }; }).filter((r) => (f.loc ? r.split.length : r.x.active || r.q))
        .sort((p, r) => (f.q ? 0 : (r.q !== 0) - (p.q !== 0))); // what is in stock comes first
      const sum = (g) => r3(rows.reduce((t, r) => t + g(r), 0)), inFac = (r, id) => r3(r.split.filter((s) => s.f === id).reduce((t, s) => t + s.q, 0));
      $('aSum').innerHTML = `<div><span>Total stock</span><b>${num(sum((r) => r.q))}</b><small>pieces, ${num(Math.round(sum((r) => r.q * (r.x.weight_kg || 0))))} kg</small></div><div><span>Items in stock</span><b>${num(rows.filter((r) => r.q > 0).length)}</b><small>of ${num(rows.length)} items</small></div>${many ? facs.map((c) => `<div><span>${esc(c.name)}</span><b>${num(sum((r) => inFac(r, c.id)))}</b><small>pieces</small></div>`).join('') : ''}`;
      $('list').innerHTML = rows.length ? `<div class="mut">Every item of ${many ? 'all your factories' : esc(facs[0].name)}. Updates by itself.</div><div class="tw"><table class="sg st"><thead><tr><th>Item</th><th class="n">Total</th>${many ? facs.map((c) => `<th class="n">${esc(c.name)}</th>`).join('') : ''}<th>Where it is</th></tr></thead><tbody>${rows.slice(0, f.shown).map(({ x, split, q }) => `<tr data-item="${x.id}"><td class="nm"><button class="lnk">${esc(x.item_code)}</button><small>${esc(x.name)}</small></td><td class="n x2"><b>${num(q)}</b> ${esc(x.uom)}</td>${many ? facs.map((c) => `<td class="n" data-l="${esc(c.name)}">${num(inFac({ split }, c.id)) === '0' ? '<span class="mut">0</span>' : num(inFac({ split }, c.id))}</td>`).join('') : ''}<td class="w nl">${facs.map((c) => { const s = split.filter((k) => k.f === c.id).map((k) => ({ name: locName(k.l, locations), q: k.q })); return s.length && locations.some((l) => l.factory_id === c.id) ? `<small>${many ? `${esc(c.name)}: ` : ''}${splitText(s)}</small>` : ''; }).join('')}</td></tr>`).join('')}</tbody></table></div>${more(rows.length - f.shown)}` : '<div class="empty"><i class="bi bi-search"></i><b>No stock found</b>Try fewer words, or another location.</div>';
      const m = $('bMore'); if (m) m.onclick = () => { f.shown += 100; list(); };
    };
    typing($('aq'), () => { f.q = $('aq').value.trim(); f.shown = 100; list(); });
    $('aLoc').onchange = (e) => { f.loc = e.target.value; f.shown = 100; list(); };
    $('bXls').onclick = () => { location.href = '/api/store/export/locations'; };
    S.live = list;
    list();
  }

  // ---------------- all items ----------------
  const STATES = { all: 'All', in: 'In stock', low: 'Low', out: 'Out of stock', new: 'No entry yet', nomin: 'No minimum' };
  const inState = (x, k) => k === 'all' || (k === 'in' ? x.stock > 0 : k === 'nomin' ? x.min_qty == null && x.active : x.state === k);
  const statesNow = () => Object.entries(STATES).filter(([k]) => k !== 'nomin' || entryFactory());
  const uniq = (list) => [...new Set(list.filter(Boolean))].sort();
  const optList = (list, v, all) => `<option value="">${all}</option>${list.map((x) => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  const cover = (x) => { const d = x.used30 > 0 ? x.used30 / 30 : 0; return d && x.stock > 0 ? `${num(Math.floor(x.stock / d))} days` : ''; };
  /** Its places; without any stock the usual one. */
  const whereOf = (x) => { const s = x.split.filter((k) => k.l || S.locs.length); return s.length && entryFactory() ? splitText(s.map((k) => ({ name: locName(k.l), q: k.q }))) : esc(x.bin || ''); };
  function drawStock() {
    const f = S.f;
    $('view').innerHTML = `<div class="bar"><div class="find"><i class="bi bi-search"></i><input class="inp" id="fq" value="${esc(f.q)}" placeholder="Search item code, name, size, location or product" aria-label="Search"></div>
        <select class="inp" id="fType" aria-label="Type">${optList(uniq(S.rows.map((x) => x.box_type)), f.type, 'All types')}</select>
        <select class="inp" id="fVen" aria-label="Vendor">${optList(uniq(S.rows.map((x) => x.vendor1)), f.vendor, 'All vendors')}</select>
        <button class="btn" id="bXls"><i class="bi bi-file-earmark-excel"></i> Excel</button></div>
      <div class="bar chips" id="fState"></div><div class="card" id="list"></div>`;
    const list = () => {
      const base = search(f.q).filter((x) => (!f.type || x.box_type === f.type) && (!f.vendor || x.vendor1 === f.vendor));
      const rows = base.filter((x) => inState(x, f.state));
      if (f.state === 'nomin' && !entryFactory()) f.state = 'all';
      const hint = f.state === 'nomin' && (R().adjust || R().master) ? '<div class="note">Items without a minimum are never shown as low. <button class="lnk" data-tab="master">Set it for all from the monthly need</button>, or open an item to set its own.</div>' : '';
      $('fState').innerHTML = statesNow().map(([k, l]) => `<button data-st="${k}" aria-pressed="${f.state === k}">${l}<b>${num(base.filter((x) => inState(x, k)).length)}</b></button>`).join('');
      $('list').innerHTML = rows.length ? `${hint}<div class="tw"><table class="sg st"><thead><tr><th>Code</th><th class="n">Stock</th><th>Item</th><th>Where it is</th><th class="n">Minimum</th><th class="n">Lasts</th><th>Last entry</th><th></th></tr></thead><tbody>${rows.slice(0, f.shown).map((x) => `<tr data-item="${x.id}"><td class="cd"><button class="lnk">${esc(x.item_code)}</button></td><td class="n x2"><b>${num(x.stock)}</b> ${esc(x.uom)}</td><td class="nm">${esc(x.name)}<small>${esc([x.box_type, x.ply ? `${x.ply} ply` : '', x.vendor1].filter(Boolean).join(', '))}</small></td><td data-l="Where">${whereOf(x)}</td><td class="n" data-l="Minimum">${x.min_qty == null ? '<span class="mut">Not set</span>' : num(x.min_qty)}</td><td class="n" data-l="Lasts">${cover(x)}</td><td class="cd2" data-l="Last entry">${day(x.last_day)}</td><td>${chip(x)}${x.active ? '' : ' <span class="ss-st void">Off</span>'}</td></tr>`).join('')}</tbody></table></div>${more(rows.length - f.shown)}` : '<div class="empty"><i class="bi bi-search"></i><b>No item found</b>Try fewer words, or another filter.</div>';
      const m = $('bMore'); if (m) m.onclick = () => { f.shown += 100; list(); };
    };
    const set = (k, v) => { f[k] = v; f.shown = 100; list(); };
    typing($('fq'), () => set('q', $('fq').value.trim()));
    $('fType').onchange = (e) => set('type', e.target.value);
    $('fVen').onchange = (e) => set('vendor', e.target.value);
    $('fState').onclick = (e) => { const b = e.target.closest('[data-st]'); if (b) set('state', b.dataset.st); };
    $('bXls').onclick = () => { location.href = '/api/store/export/stock' + qs(); };
    S.live = list;
    list();
  }

  // ---------------- one item ----------------
  const kind = (m) => (m.transfer ? '<span class="ss-st">Moved</span>' : `<span class="ss-st ${m.move_type}">${TYPES[m.move_type].label}</span>`);
  const MOVE = (m, u) => (m.move_type === 'COUNT' && !m.transfer ? `Counted ${num(m.counted_qty)}` : `${m.qty > 0 ? '+' : '-'}${num(Math.abs(m.qty))}`) + (u ? ` ${u}` : '');
  const about = (m) => [m.location && !m.transfer ? `${m.move_type === 'OUT' ? 'From' : 'In'} ${m.location}` : '', m.party, m.ref_no, m.order_no, m.person, m.note].filter(Boolean).join(', ');
  const voided = (m) => (m.voided_at ? `<small>Cancelled by ${esc(m.voided_by)}: ${esc(m.void_reason)}</small>` : '');
  const mayOr = (m) => m.move_type !== 'COUNT' && !m.voided_at && (m.or_jr_no ? m.can_void : R()[TYPES[m.move_type].right] || R().adjust);
  /** The order of an entry, and the links to set it and to print labels. */
  const orderOf = (m) => (m.or_jr_no ? `<small><b>${esc(m.or_jr_no)}</b>${m.job_card_no ? `, ${esc(m.job_card_no)}` : ', no job card yet'}</small><small>${esc([m.product_name, m.client_name].filter(Boolean).join(', '))}</small>` : '') + (m.label_no ? `<small>Label ${esc(m.label_no)}</small>` : '');
  const links = (m) => [mayOr(m) ? `<button class="lnk" data-or="${m.id}">${m.or_jr_no ? 'Change OR' : 'Add OR'}</button>` : '', m.move_type === 'IN' && !m.voided_at && mayLabel() ? `<button class="lnk" data-lab="${m.id}">Label${m.labels ? ` (${m.labels} printed)` : ''}</button>` : '', m.can_void ? `<button class="lnk" data-void="${m.id}">Cancel</button>` : ''].filter(Boolean).join('<br>');
  async function openItem(id, label) {
    const r = await busy(null, () => api(`/items/${id}` + qs()));
    if (!r) return;
    const x = r.item, L = S.byId.get(x.id) || {};
    const one = S.factory || (S.meta.factories.length === 1 ? S.meta.factories[0].id : '');
    const meta = [['Size', size(x)], ['Type', [x.box_type, x.ply ? `${x.ply} ply` : ''].filter(Boolean).join(', ')], ['Weight', x.weight_kg ? `${num(x.weight_kg)} kg` : ''], ['BF / BS', [x.bf, x.bs].filter(Boolean).join(' / ')],
      ['Vendor 1', x.vendor1], ['Vendor 2', x.vendor2], ['Monthly need', x.monthly_qty ? `${num(Math.ceil(x.monthly_qty))} ${x.uom}` : ''], ['Specification', x.spec], ['Machine', x.machine_note], ['Earlier code', x.alt_codes.join(', ')]].filter(([, v]) => v);
    const mayPlace = R().inward || R().adjust || R().master;
    $('md').innerHTML = `<div class="mh"><div><div class="mut">${esc(x.item_code)}${x.temp_code ? ' (temporary code, no ERP code in the Excel)' : ''}</div><h2 id="mdT">${esc(x.name)}</h2>${L.id ? chip(L) : ''}</div><button class="ico" id="mdX" aria-label="Close"><i class="bi bi-x-lg"></i></button></div>
      <div id="mdL"></div><div class="fst">${r.places.map((p) => `<div><span class="mut">${esc(p.name)}</span><b>${num(p.stock)} <small>${esc(x.uom)}</small></b>${p.split.length && (p.split.length > 1 || p.split[0].l) ? `<ul class="at">${p.split.map((s) => `<li><span>${esc(s.name)}</span><b>${num(s.q)}</b></li>`).join('')}</ul>` : ''}<div class="mut">Usual location ${esc(p.bin) || 'not set'}, minimum ${p.min_qty == null ? 'not set' : num(p.min_qty)}</div>${mayPlace ? `<button class="lnk" data-place="${p.factory_id}">Change location and minimum</button>` : ''}${mayMove() && p.split.some((s) => s.q > 0) && locsOf(p.factory_id).length ? `<br><button class="lnk" data-shift="${p.factory_id}">Move stock to another location</button>` : ''}</div>`).join('')}</div>
      <div class="ss-acts">${Object.entries(TYPES).filter(([, t]) => R()[t.right]).map(([k, t]) => `<button class="btn ${k === 'COUNT' ? '' : 'pri'}" data-add="${k}">${t.label}</button>`).join('')}${mayLabel() ? '<button class="btn" id="mdP"><i class="bi bi-printer"></i> Print label</button>' : ''}${R().master && !S.meta.local ? '<button class="btn" id="mdE"><i class="bi bi-pencil"></i> Change item</button>' : ''}</div>
      <dl class="meta">${meta.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      ${x.products.length ? `<details><summary>Used for ${x.products.length} product${x.products.length > 1 ? 's' : ''}</summary><div class="tw"><table class="sg"><thead><tr><th>Product</th><th>Customer</th><th class="n">Pcs in box</th><th class="n">Per box</th><th class="n">Monthly</th></tr></thead><tbody>${x.products.map((p) => `<tr><td>${esc(p.code)} ${esc(p.name)}</td><td>${esc(p.customer)}</td><td class="n">${num(p.pack)}</td><td class="n">${num(p.per)}</td><td class="n">${num(p.monthly)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      <h3>All entries of this item</h3>${r.moves.length ? `<div class="tw"><table class="sg st"><thead><tr><th>Date</th><th>Entry</th><th class="n">Quantity</th><th class="n">Balance</th><th>Details</th><th>By</th><th></th></tr></thead><tbody>${r.moves.map((m) => `<tr class="${m.voided_at ? 'void' : ''}"><td>${day(m.move_date)}<small>${esc(m.slip_no)}</small></td><td>${kind(m)}</td><td class="n">${MOVE(m)}</td><td class="n" data-l="Balance">${m.voided_at ? '' : num(m.balance)}</td><td class="w nl">${esc(about(m))}${orderOf(m)}${r.places.length > 1 && !S.factory ? `<small>${esc(facName(m.factory_id))}</small>` : ''}${voided(m)}</td><td>${esc(m.created_by)}<small>${when(m.created_at)}</small></td><td class="nl">${links(m)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mut">No entry yet.</p>'}`;
    const o = $('ovl');
    if (!o.classList.contains('on')) S.back = document.activeElement;
    o.classList.add('on'); o.scrollTop = 0;
    $('mdX').onclick = closeItem; $('mdX').focus();
    if ($('mdP')) $('mdP').onclick = () => itemLabels(x, r.moves, one);
    if (label) {
      api(`/labels/${encodeURIComponent(label)}`, { silentError: true }).then(({ label: l }) => `<b>${esc(l.label_no)}</b>${l.cancelled ? ', the inward of this label is cancelled' : ''}${l.slip_no ? `, ${esc(l.slip_no)}` : ', stock without an inward entry'}${l.or_jr_no ? `, ${esc(l.or_jr_no)}` : ''}${l.job_card_no ? `, ${esc(l.job_card_no)}` : ''}${l.location ? `, put in ${esc(l.location)}` : ''}. Printed ${when(l.printed_at)} by ${esc(l.printed_by)}.`, (e) => `<b>${esc(label)}</b>: ${esc(e.message)}`)
        .then((h) => { if ($('mdL')) $('mdL').innerHTML = `<div class="note">${h}</div>`; });
    }
    if ($('mdE')) $('mdE').onclick = () => editItem(x);
    $('md').onclick = (e) => {
      const add = e.target.closest('[data-add]'), pl = e.target.closest('[data-place]'), sh = e.target.closest('[data-shift]'), v = e.target.closest('[data-void]'), or = e.target.closest('[data-or]'), lab = e.target.closest('[data-lab]');
      const mv = (id) => r.moves.find((m) => String(m.id) === id);
      if (or) orForm(mv(or.dataset.or), x, () => openItem(x.id));
      if (lab) labelForm([labelRow(mv(lab.dataset.lab), x)]);
      if (add) { closeItem(); go(TYPES[add.dataset.add].tab); addLine(add.dataset.add, S.byId.get(x.id), false); }
      if (pl) placeForm(x, r.places.find((p) => String(p.factory_id) === pl.dataset.place));
      if (sh) moveForm(x, r.places.find((p) => String(p.factory_id) === sh.dataset.shift));
      if (v) voidForm(r.moves.find((m) => String(m.id) === v.dataset.void), () => openItem(x.id));
    };
  }
  function closeItem() { $('ovl').classList.remove('on'); if (S.back && document.contains(S.back)) S.back.focus(); }

  function ask(title, body, label, save) {
    const from = document.activeElement;
    $('askMd').innerHTML = `<form id="askF" novalidate><h2 id="askT">${esc(title)}</h2>${body}<div class="ss-foot"><button type="button" class="btn" id="askX">Close</button><button class="btn pri" id="askOk">${esc(label)}</button></div></form>`;
    const close = () => { $('ask').classList.remove('on'); if (document.contains(from)) from.focus(); };
    $('askX').onclick = close;
    $('askF').onsubmit = async (e) => { e.preventDefault(); if (await busy($('askOk'), () => save(Object.fromEntries(new FormData($('askF')))))) close(); };
    $('ask').classList.add('on');
    const first = $('askF').querySelector('input:not([type=hidden]), select');
    if (first) first.focus();
  }
  const fld = (name, label, v, extra = '', cls = '') => `<div class="fld ${cls}"><label for="k_${name}">${label}</label><input class="inp" id="k_${name}" name="${name}" value="${esc(v)}" autocomplete="off" ${extra}></div>`;
  const sel = (name, label, list, v) => `<div class="fld"><label for="k_${name}">${label}</label><select class="inp" id="k_${name}" name="${name}">${list.map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  /** Choose a party: "Select" leaves it blank (a transfer), a party of the item master, or another name. keep: an option for the party already known. */
  const parties = () => uniq(S.rows.flatMap((x) => [x.vendor1, x.vendor2]));
  const partyBox = (id, label, v, keep) => { const list = uniq([...parties(), v]); return `<div class="fld"><label for="${id}">${label}</label><select class="inp" id="${id}">
      <option value="">Select (blank, for transfer)</option>${keep ? `<option value="keep" selected>${esc(keep)}</option>` : ''}${list.map((p) => `<option value="=${esc(p)}" ${p === v ? 'selected' : ''}>${esc(p)}</option>`).join('')}<option value="other">Other, type the name</option></select>
      <input class="inp" id="${id}T" maxlength="120" autocomplete="off" placeholder="Name of the party" aria-label="Name of the party" style="display:none;margin-top:8px"></div>`; };
  function bindParty(id, set) {
    const s = $(id), t = $(`${id}T`);
    s.onchange = () => { const o = s.value === 'other'; t.style.display = o ? '' : 'none'; if (o) t.focus(); set(o ? t.value.trim() : s.value === 'keep' ? undefined : s.value.slice(1)); };
    typing(t, () => { if (s.value === 'other') set(t.value.trim()); });
    t.onchange = s.onchange;
  }
  function placeForm(x, p) {
    const half = x.monthly_qty ? Math.ceil(x.monthly_qty / 2) : 0;
    const locs = locsOf(p.factory_id);
    const where = locs.length ? sel('location_id', 'Usual location', [['', 'Not set'], ...locs.map((l) => [l.id, l.name])], p.place_id || '') : fld('bin', 'Bin / rack', p.bin, 'maxlength="30"');
    ask(`${x.item_code} in ${p.name}`, `<div class="ss-grid">${where}${fld('min_qty', `Minimum stock (${esc(x.uom)})`, p.min_qty == null ? '' : p.min_qty, 'inputmode="decimal"')}</div>${half ? `<p class="mut">15 days of the monthly need is ${num(half)}.</p>` : ''}`, 'Save', async (v) => {
      await post(`/items/${x.id}/place`, { ...v, factory_id: p.factory_id });
      toast('Saved', 'success'); await refresh(); openItem(x.id); return true;
    });
  }
  const mayMove = () => R().inward || R().outward || R().adjust;
  /** Take stock from one location to another; the total stays the same. */
  function moveForm(x, p) {
    const id = uuid(), from = p.split.filter((s) => s.q > 0);
    ask(`Move ${x.item_code} in ${p.name}`, `<p class="mut">${esc(x.name)}</p><div class="ss-grid">${sel('from', 'From', from.map((s) => [s.l || '', `${s.name}: ${num(s.q)} ${x.uom}`]), '')}${sel('to', 'To', [['', 'Choose'], ...locsOf(p.factory_id).map((l) => [l.id, l.name])], '')}${fld('qty', `Quantity (${esc(x.uom)})`, from[0].q, 'inputmode="decimal"')}${fld('note', 'Remark', '', 'maxlength="300"')}</div>`, 'Move', async (v) => {
      if (!v.to) throw new Error('Choose where it goes.');
      const r = await post('/transfer', { ...v, qty: v.qty.replace(/,/g, ''), sync_id: id, factory_id: p.factory_id, item_id: x.id });
      toast(`${r.slip_no}: moved`, 'success'); await refresh(); openItem(x.id); return true;
    });
    $('k_from').onchange = () => { const s = from.find((k) => (k.l || '') === $('k_from').value); $('k_qty').value = s.q; };
  }
  function voidForm(m, then) {
    ask(`Cancel ${m.slip_no}: ${MOVE(m)}`, `<p class="mut">The entry stays in the record, marked as cancelled, and the stock is corrected.</p>${fld('reason', 'Why?', '', 'maxlength="200"')}`, 'Cancel the entry', async (v) => {
      await post(`/moves/${m.id}/void`, v);
      toast('Entry cancelled', 'success'); await loadStock(); await draw(); if (then) then(); return true;
    });
    $('askX').textContent = 'Keep it';
  }

  // ---------------- OR number ----------------
  const prefixOf = (factory) => (S.meta.factories.find((f) => String(f.id) === String(factory)) || {}).or_prefix || '';
  const orBox = (v, factory, id = '') => `<div class="orn"><span>${esc(prefixOf(factory)) || 'OR'}</span><input class="inp or" ${id ? `id="${id}"` : ''} value="${esc(v)}" autocomplete="off" spellcheck="false" maxlength="40" placeholder="Optional" aria-label="OR number, last 4 digits, optional"></div>`;
  /** What the OR stands for, with the job card to choose when there is more than one. */
  function orText(o, jc, uom) {
    const jcs = o.job_cards.length > 1 ? `<select class="inp" data-jc aria-label="Job card"><option value="">Choose the job card</option>${o.job_cards.map((j) => `<option ${j === jc ? 'selected' : ''}>${esc(j)}</option>`).join('')}</select>` : esc(o.job_cards[0] || 'no job card yet');
    const need = o.need ? `Needs ${num(o.need)} ${esc(uom)}${o.received ? `, ${num(o.received)} already received` : ''}. ` : '';
    return `<b>${esc(o.product_name)}</b>, ${esc(o.client_name)}, ${num(o.jr_qty)} pcs<br>${esc(o.or_jr_no)}, ${jcs}${o.closed ? ', <span class="bad">closed</span>' : ''}<br>${need}${o.used === false ? '<span class="bad">The item master does not list this item for this product. Check the number.</span>' : ''}`;
  }
  const findOr = (no, factory, item) => api('/or' + qs({ factory, no, item }), { silentError: true });
  function orForm(m, x, then) {
    let o = null, jc = '', asked = '';
    ask(`OR number of ${m.slip_no}`, `<p class="mut">${esc(x.item_code)} ${esc(x.name)}</p>${orBox('', m.factory_id, 'orF')}<div class="ori" id="orI" role="status" style="margin-top:12px"></div>${m.labels ? '<p class="mut">Labels already printed keep the old number. Print new ones after this.</p>' : ''}`, 'Save', async () => {
      if (asked !== $('orF').value.trim() || !o) await look();
      if (!o) return false;
      if (o.job_cards.length > 1 && !jc) throw new Error('Choose the job card.');
      await post(`/moves/${m.id}/or`, { or_no: o.or_jr_no, job_card_no: jc });
      toast('OR number saved', 'success'); await draw(); if (then) then(); return true;
    });
    const look = async () => {
      const v = $('orF').value.trim(); asked = v; o = null; jc = '';
      if (!v) { $('orI').textContent = ''; return; }
      try { const r = await findOr(v, m.factory_id, m.item_id); if (asked !== v) return; o = r.order; $('orI').innerHTML = orText(o, '', x.uom); } catch (e) { if (asked === v) $('orI').innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
    };
    typing($('orF'), () => { if ($('orF') && $('orF').value.trim().length >= 4) look(); });
    $('orI').onchange = (e) => { if (e.target.matches('[data-jc]')) jc = e.target.value; };
    $('orF').focus();
  }

  // ---------------- inward / outward / count ----------------
  const newDraft = () => ({ head: { move_date: today() }, lines: [] });
  const draftOf = (t) => (S.draft[t] = S.draft[t] || newDraft());
  /** The factory an entry is made for. */
  const entryFactory = () => S.factory || (S.meta.factories.length === 1 ? String(S.meta.factories[0].id) : '');
  const dirty = () => Object.values(S.draft).some((d) => d && d.lines.length);

  function drawEntry(type) {
    const T = TYPES[type], d = draftOf(type), h = d.head;
    if (!entryFactory()) {
      $('view').innerHTML = `<div class="card empty"><i class="bi bi-building"></i><b>Which factory?</b>${T.label} is entered for one factory. <p class="ss-acts" style="justify-content:center;margin-top:14px">${S.meta.factories.map((f) => `<button class="btn" data-fac="${f.id}">${esc(f.name)}</button>`).join('')}</p></div>`;
      return;
    }
    if (d.lines.length) d.lines.forEach((l) => { if (l.loc === undefined) l.loc = firstLoc(type, S.byId.get(l.item_id)); });
    const f = (k, l, extra = '') => fld(k, l, h[k] || '', extra);
    const form = type === 'COUNT'
      ? `<p class="mut">Write what is on the rack now. JMS corrects the stock ${locsOf(entryFactory()).length ? 'of that location ' : ''}to it. Use this for the opening stock too.</p>${f('note', 'Remark', 'maxlength="300"')}`
      : `${type === 'IN' ? partyBox('inParty', 'Vendor / received from', h.party || '') : f('party', 'Issued to *', 'list="dlParty" maxlength="120"')}
        ${type === 'IN' ? f('ref_no', 'Challan / invoice no', 'maxlength="60"') + f('order_no', 'PO no', 'maxlength="60"') + f('person', 'Vehicle / brought by', 'maxlength="80"') : f('person', 'Taken by', 'maxlength="80"')}
        ${fld('move_date', 'Date', h.move_date, `type="date" max="${today()}" min="${plus(today(), -S.meta.back_days)}"`)}${f('note', 'Remark', 'maxlength="300"')}`;
    $('view').innerHTML = `${S.done && S.done.type === type ? `<div class="note good"><b>${esc(S.done.slip)}</b> saved: ${S.done.n} item${S.done.n > 1 ? 's' : ''}. <button class="lnk" data-slip="${esc(S.done.slip)}">See the slip</button>${type === 'IN' && mayLabel() ? ` or <button class="lnk" data-sliplab="${esc(S.done.slip)}">print its labels</button>` : ''}</div>` : ''}
      <div class="entry"><section class="card"><h2>${T.label}, ${esc(facName(entryFactory()))}</h2>
        <div class="scan"><div class="find"><i class="bi bi-qr-code-scan"></i><input class="inp" id="scan" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Scan the label, or type code / name / product" aria-label="Scan or search an item"><div class="sug" id="sug" hidden></div></div><button class="btn" id="bCam" aria-label="Scan with the camera"><i class="bi bi-camera"></i><span>Camera</span></button></div>
        <div id="lines"></div></section>
      <section class="card side"><form id="head">${form}</form><datalist id="dlParty">${ISSUE_TO.map((p) => `<option value="${esc(p)}">`).join('')}</datalist><button class="btn pri save" id="bSave">Save</button></section></div>`;
    S.done = null;
    $('head').oninput = (e) => { if (e.target.name) h[e.target.name] = e.target.value; };
    $('head').onsubmit = (e) => e.preventDefault();
    if (type === 'IN') bindParty('inParty', (v) => { h.party = v; d.partySet = true; });
    picker($('scan'), $('sug'), (x, scanned, label) => addLine(type, x, scanned, label));
    $('bCam').onclick = () => camera((x, label) => addLine(type, x, true, label));
    $('bSave').onclick = () => save(type);
    const lineOf = (el) => { const b = el.closest('[data-line]'); return b && d.lines.find((l) => l.sync_id === b.dataset.line); };
    $('lines').onclick = (e) => {
      const l = lineOf(e.target);
      if (!l) return;
      if (e.target.closest('.rm')) { d.lines = d.lines.filter((k) => k !== l); drawLines(type); $('scan').focus(); }
      if (e.target.closest('.two-or')) { const k = newLine(l.item_id, false); if (locsOf(entryFactory()).length) k.loc = undefined; d.lines.splice(d.lines.indexOf(l) + 1, 0, k); drawLines(type); focusQty(k); }
    };
    $('lines').oninput = (e) => {
      const l = lineOf(e.target);
      if (e.target.matches('.q')) { l.qty = e.target.value; after(type); }
      if (e.target.matches('.or')) {
        l.or_no = e.target.value.trim(); l.order = null; l.job_card_no = ''; l.err = ''; orInfo(l);
        clearTimeout(l.timer);
        if (/\d{4}$/.test(l.or_no)) l.timer = setTimeout(() => lookOr(l), 300);
      }
    };
    $('lines').onchange = (e) => { const l = lineOf(e.target); if (e.target.matches('[data-jc]')) l.job_card_no = e.target.value; if (e.target.matches('.loc')) { l.loc = e.target.value === '?' ? undefined : e.target.value; l.own = true; after(type); } if (e.target.matches('.or') && l && !l.order) lookOr(l); };
    $('lines').onkeydown = (e) => {
      const isQ = e.target.matches('.q');
      if (e.key !== 'Enter' || !(isQ || e.target.matches('.or'))) return;
      e.preventDefault();
      // the next label was scanned while the cursor was still in a box of this line: "50PM-02613 SL-000012"
      const l = lineOf(e.target), v = e.target.value.trim();
      const m = /^([\d.,]*)([a-z].*)$/i.exec(v), x = m && !/^JR\//i.test(v) && byScan(m[2]);
      if (m && (isQ || x)) {
        clearTimeout(l.timer);
        e.target.value = m[1];
        if (isQ) { l.qty = m[1]; after(type); } else { l.or_no = m[1]; l.order = null; if (m[1]) lookOr(l); else orInfo(l); }
        if (x) addLine(type, x, true, StoreLabel.read(m[2]).label); else toast(`${m[2]} is not in the item master`, 'error');
        return;
      }
      if (isQ && type === 'IN' && !l.or_no) e.target.closest('[data-line]').querySelector('.or').focus(); else $('scan').focus();
    };
    drawLines(type);
    if (matchMedia('(hover: hover)').matches) $('scan').focus(); // on a phone this would open the keyboard
  }
  const newLine = (item_id, scanned, label_no = '') => ({ item_id, qty: '', sync_id: uuid(), scanned: !!scanned, label_no, or_no: '', order: null, job_card_no: '', err: '' });
  /** Where a line can go, or be taken from: [[id or '', text]]. Stock that has no location yet can be issued, counted or moved, not added to. */
  function places(type, x) {
    const none = lies(x, '');
    const list = locsOf(entryFactory()).filter((l) => type !== 'OUT' || lies(x, l.id) > 0).map((l) => [l.id, type === 'OUT' ? `${l.name}: ${num(lies(x, l.id))}` : l.name]);
    return type === 'IN' || !none ? list : [...list, ['', type === 'OUT' ? `${NONE}: ${num(none)}` : NONE]];
  }
  /** The location a new line starts with. A count starts empty: the person says which rack they counted. */
  function firstLoc(type, x) {
    const locs = locsOf(entryFactory());
    if (!locs.length || !x) return undefined;
    const may = places(type, x).map((p) => p[0]);
    if (may.length === 1) return may[0];
    if (type === 'COUNT') return undefined;
    const most = [...x.split].sort((a, b) => b.q - a.q).map((s) => s.l || '').find((l) => may.includes(l) && lies(x, l) > 0);
    if (type === 'OUT') return may.includes(x.place_id) ? x.place_id : most;
    const last = draftOf(type).lines.find((l) => l.loc);
    return [x.place_id, most, last && last.loc].find((l) => l && may.includes(l));
  }
  const lineEl = (l) => document.querySelector(`[data-line="${l.sync_id}"]`);
  const focusQty = (l) => { const el = lineEl(l); if (el) { const q = el.querySelector('.q'); q.focus(); q.select(); } };
  function drawLines(type) {
    const d = draftOf(type), T = TYPES[type], fac = entryFactory(), locs = locsOf(fac);
    const pick = (l, x) => (locs.length ? `<label class="lcb"><small>${type === 'OUT' ? 'Taken from' : type === 'IN' ? 'Put in' : 'Counted in'}</small><select class="inp loc"><option value="?">${places(type, x).length ? 'Choose the location' : 'No stock in any location'}</option>${places(type, x).map(([k, t]) => `<option value="${k}" ${k === l.loc ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>` : '');
    $('lines').innerHTML = d.lines.length ? d.lines.map((l) => {
      const x = S.byId.get(l.item_id);
      return `<div class="line" data-line="${l.sync_id}"><div class="t"><div class="c">${esc(x.item_code)}</div>${esc(x.name)}${x.bin ? `<small>Usual location ${esc(x.bin)}</small>` : ''}${l.label_no ? `<small>Label ${esc(l.label_no)}</small>` : ''}</div><div class="v stk"></div>
        <div class="qb"><small>${T.qty} (${esc(x.uom)})</small><input class="inp q" inputmode="decimal" autocomplete="off" value="${esc(l.qty)}" aria-label="${T.qty} of ${esc(x.item_code)}"></div><div class="v aft"></div><button class="ico rm" aria-label="Remove ${esc(x.item_code)}"><i class="bi bi-trash"></i></button>
        ${type === 'COUNT' ? (locs.length ? `<div class="orb">${pick(l, x)}<button class="lnk two-or">Same item in another location</button></div>` : '') : `<div class="orb">${pick(l, x)}${orBox(l.or_no, fac)}<div class="ori" role="status"></div>${type === 'IN' || locs.length ? `<button class="lnk two-or">Same item for another OR${locs.length ? ' or location' : ''}</button>` : ''}</div>`}</div>`;
    }).join('') : '<div class="empty"><i class="bi bi-upc-scan"></i><b>Choose the first item</b>Scan its label or search for it. Every item adds one line.</div>';
    after(type);
    if (type !== 'COUNT') d.lines.forEach(orInfo);
    $('bSave').textContent = d.lines.length ? `Save ${TYPES[type].label.toLowerCase()}, ${d.lines.length} item${d.lines.length > 1 ? 's' : ''}` : 'Save';
    $('bSave').disabled = !d.lines.length;
  }
  function orInfo(l) {
    const el = lineEl(l), box = el && el.querySelector('.ori');
    if (!box) return;
    box.innerHTML = l.err ? `<span class="bad">${esc(l.err)}</span>` : l.order ? orText(l.order, l.job_card_no, S.byId.get(l.item_id).uom) : l.wait ? 'Looking in OR-JR Status' : '';
  }
  async function lookOr(l) {
    const no = l.or_no;
    if (!no || l.order) return;
    l.wait = true; l.err = ''; orInfo(l);
    try {
      const { order } = await findOr(no, entryFactory(), l.item_id);
      if (l.or_no === no) { l.order = order; if (!order.job_cards.includes(l.job_card_no)) l.job_card_no = ''; }
    } catch (e) { if (l.or_no === no) l.err = e.message; }
    l.wait = false; orInfo(l);
  }
  const qtyOf = (v) => { const s = String(v).replace(/,/g, '').trim(); return /^\d+(\.\d{1,3})?$/.test(s) ? Number(s) : null; };
  /** Stock after the slip, in the location of the line: an item can be on two lines, for two orders or locations. */
  function after(type) {
    const { lines } = draftOf(type), sum = new Map(), used = locsOf(entryFactory()).length > 0;
    const key = (l) => `${l.item_id}|${used ? l.loc : ''}`;
    lines.forEach((l) => sum.set(key(l), r3((sum.get(key(l)) || 0) + (qtyOf(l.qty) || 0))));
    lines.forEach((l) => {
      const el = lineEl(l);
      if (!el) return;
      const x = S.byId.get(l.item_id), q = sum.get(key(l)), box = el.querySelector('.aft');
      const has = !used ? x.stock : l.loc === undefined ? null : lies(x, l.loc);
      el.querySelector('.stk').innerHTML = `<small>${has == null ? 'In stock' : used ? `In ${esc(locName(l.loc))}` : 'In stock'}</small><b>${num(has == null ? x.stock : has)}</b>`;
      const v = qtyOf(l.qty) == null || has == null ? null : r3(type === 'IN' ? has + q : type === 'OUT' ? has - q : q - has);
      const wrong = type === 'OUT' && v != null && v < 0;
      box.innerHTML = v == null ? '' : `<small>${wrong ? 'Not enough' : type === 'COUNT' ? 'Difference' : 'After'}</small><b>${type === 'COUNT' && v > 0 ? '+' : ''}${num(v)}</b>`;
      box.classList.toggle('bad', wrong || (type === 'COUNT' && v < 0));
      el.querySelector('.q').classList.toggle('err', wrong);
    });
  }
  const codeKey = (v) => String(v || '').trim().toUpperCase().replace(/^0+(?=.)/, '');
  function addLine(type, x, scanned, label = '') {
    if (!x) return;
    const d = draftOf(type);
    const fromLabel = type === 'OUT' && label;
    let l = d.lines.find((k) => k.item_id === x.id && (!fromLabel || k.label_no === label));
    if (!l) {
      l = newLine(x.id, scanned, type === 'OUT' ? label : '');
      // outer and inner box of one order come together: the next item takes the same OR when its product uses it
      const last = d.lines[0];
      if (type === 'IN' && last && last.order && x.used_for.some((u) => codeKey(u.split(' ')[0]) === codeKey(last.order.product_code))) { l.or_no = last.order.or_jr_no.replace(prefixOf(entryFactory()), ''); l.job_card_no = last.job_card_no; }
      l.loc = firstLoc(type, x);
      d.lines.unshift(l);
    }
    // the vendor of the first item, until a person chooses; "Select" stays blank
    if (type === 'IN' && !d.partySet && !d.head.party && x.vendor1) { d.head.party = x.vendor1; if ($('inParty')) $('inParty').value = `=${x.vendor1}`; }
    if (!$('lines')) return; // the factory is not chosen yet: the line waits in the draft
    drawLines(type);
    focusQty(l);
    if (l.or_no && !l.order) lookOr(l);
    if (fromLabel && !l.or_no) l.asked = labelOrder(type, l);
  }
  /** Outward by label: the order and the location come from the inward the label was printed for. False: no answer. */
  async function labelOrder(type, l) {
    const r = await api(`/labels/${encodeURIComponent(l.label_no)}`, { silentError: true }).catch(() => null); // printed on a server that has not synced: go on without the order
    const d = draftOf(type);
    if (!d.lines.includes(l) || l.or_no) return true;
    const or = r ? r.label.or_jr_no : '', jc = r ? r.label.job_card_no : '';
    // take it from where the material of this label was put, while some is there; '' = an inward without a location
    const at = r && r.label.slip_no ? r.label.location_id || '' : null, locs = locsOf(entryFactory());
    if (at != null && !l.own && locs.length && (!at || locs.some((k) => k.id === at)) && lies(S.byId.get(l.item_id), at) > 0) { l.loc = at; if (lineEl(l)) { lineEl(l).querySelector('.loc').value = at; after(type); } }
    // two labels of the same box and order are one line
    const twin = d.lines.find((k) => k !== l && k.item_id === l.item_id && k.loc === l.loc && (k.order ? k.order.or_jr_no : '') === or && !(k.or_no && !k.order) && (!jc || k.job_card_no === jc || !k.job_card_no));
    if (twin && !l.qty) { d.lines = d.lines.filter((k) => k !== l); if (lineEl(twin)) { drawLines(type); focusQty(twin); } return true; }
    if (!or) return !!r;
    l.or_no = or.replace(prefixOf(entryFactory()), ''); l.job_card_no = jc;
    if (lineEl(l)) { lineEl(l).querySelector('.or').value = l.or_no; lookOr(l); }
    return true;
  }
  async function save(type) {
    const d = draftOf(type);
    const miss = d.lines.find((l) => { const q = qtyOf(l.qty); return q == null || (!q && type !== 'COUNT'); });
    if (miss) { toast(`Enter the quantity of ${S.byId.get(miss.item_id).item_code}`, 'error'); focusQty(miss); return; }
    const used = locsOf(entryFactory()).length > 0;
    const noLoc = used && d.lines.find((l) => l.loc === undefined);
    if (noLoc) { toast(`Choose the location of ${S.byId.get(noLoc.item_id).item_code}`, 'error'); lineEl(noLoc).querySelector('.loc').focus(); return; }
    if (type === 'IN' && $('inParty').value === 'other' && !d.head.party) { toast('Type the name of the party, or choose Select for a transfer', 'error'); $('inPartyT').focus(); return; }
    if (type === 'OUT' && !String(d.head.party || '').trim()) { toast('Enter who it is issued to', 'error'); document.querySelector('#head [name=party]').focus(); return; }
    if (type !== 'COUNT') {
      const orEl = (l) => { const el = lineEl(l); if (el) el.querySelector(l.order ? '[data-jc]' : '.or').focus(); };
      // the answer about a scanned label may still be on its way; without it the outward would lose its order
      const read = await busy($('bSave'), async () => { await Promise.all(d.lines.map(async (l) => { if (l.asked && !(await l.asked)) l.asked = labelOrder(type, l); return l.asked; })); await Promise.all(d.lines.map(lookOr)); return true; });
      if (!read || !d.lines.length) return;
      const wrong = d.lines.find((l) => l.or_no && !l.order);
      if (wrong) { toast(wrong.err || 'Check the OR number', 'error'); orEl(wrong); return; }
      const noJc = d.lines.find((l) => l.order && l.order.job_cards.length > 1 && !l.job_card_no);
      if (noJc) { toast(`Choose the job card of ${noJc.order.or_jr_no}`, 'error'); orEl(noJc); return; }
    }
    const r = await busy($('bSave'), () => post('/moves', { ...d.head, type, factory_id: entryFactory(), lines: d.lines.map((l) => ({ sync_id: l.sync_id, item_id: l.item_id, qty: String(l.qty).replace(/,/g, '').trim(), scanned: l.scanned, label_no: l.label_no, or_no: l.order ? l.order.or_jr_no : '', job_card_no: l.job_card_no, location_id: used ? l.loc : undefined })) }));
    if (!r) return;
    S.done = { type, slip: r.slip_no, n: d.lines.length };
    S.draft[type] = newDraft();
    toast(`${r.slip_no} saved`, 'success');
    await refresh();
    if (type === 'IN' && mayLabel()) slipLabels(r.slip_no);
  }

  /** Search box with suggestions; a scanner types the code and presses Enter. */
  function picker(input, box, pick) {
    let hits = [], at = 0;
    const hide = () => { box.hidden = true; };
    const drawBox = () => {
      box.innerHTML = hits.length ? hits.map((x, i) => `<button type="button" data-i="${i}" class="${i === at ? 'on' : ''}"><span><b>${esc(x.item_code)}</b> ${esc(x.name)}</span><span>${num(x.stock)} ${esc(x.uom)}</span>${x.bin ? `<small>${esc(x.bin)}</small>` : ''}</button>`).join('') : '<div>No item found.</div>';
      box.hidden = false;
    };
    const take = (x, scanned, label) => { input.value = ''; hits = []; hide(); pick(x, scanned, label); };
    input.addEventListener('input', () => { const q = input.value.trim(); if (q.length < 2) { hits = []; hide(); return; } hits = search(q).filter((x) => x.active).slice(0, 8); at = 0; drawBox(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { hide(); return; }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; drawBox(); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      const exact = byScan(q);
      if (exact) { take(exact, true, StoreLabel.read(q).label); return; }
      // read again here: a scanner is faster than the list
      const now = search(q).filter((x) => x.active);
      const x = hits[at] || now[0];
      if (x && now.includes(x)) take(x, false); else { toast(`${q} is not in the item master`, 'error'); input.select(); }
    });
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) take(hits[b.dataset.i], false); });
    input.addEventListener('blur', () => setTimeout(hide, 150));
  }

  // ---------------- camera ----------------
  const libs = {};
  const script = (src) => (libs[src] = libs[src] || new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => { delete libs[src]; no(new Error('The scanner could not be loaded.')); }; document.head.append(s); }));
  /** The QR text in a photo, or ''. Not Html5Qrcode.scanFile: that opens a blob: image, which the page's CSP refuses. */
  async function readPhoto(file) {
    await script('/assets/vendor/jsqr/jsQR.js');
    const im = await createImageBitmap(file), cv = document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
    for (const [part, max] of [[1, 1000], [1, 1800], [0.6, 1000], [0.35, 900]]) {
      const w = im.width * part, h = im.height * part, k = Math.min(1, max / Math.max(w, h));
      cv.width = Math.round(w * k); cv.height = Math.round(h * k);
      g.drawImage(im, (im.width - w) / 2, (im.height - h) / 2, w, h, 0, 0, cv.width, cv.height);
      const hit = jsQR(g.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height);
      if (hit && hit.data) return hit.data;
    }
    return '';
  }
  async function camera(pick) {
    // Browsers open the live camera only on https. On a factory server (http) a photo of the label is read instead.
    const live = window.isSecureContext && navigator.mediaDevices;
    $('camMd').innerHTML = `<h2>Scan the label</h2>${live ? '<div id="camBox"></div>' : ''}<p class="mut" id="camMsg" role="status">${live ? 'Hold the QR code inside the frame.' : 'Take a photo of the QR code on the label.'}</p>
      <div class="ss-foot"><button class="btn" id="camX">Close</button><label class="btn ${live ? '' : 'pri'}"><i class="bi bi-camera"></i> Take a photo<input type="file" id="camF" accept="image/*" capture="environment" hidden></label></div>`;
    $('cam').classList.add('on');
    let reader = null, open = true, running = false;
    const stop = async () => { open = false; $('cam').classList.remove('on'); if (running) { running = false; await reader.stop().catch(() => {}); } };
    const got = async (text) => {
      if (!open) return;
      const x = byScan(text);
      if (!x) { $('camMsg').textContent = `${String(text).slice(0, 40)} is not in the item master.`; return; }
      if (navigator.vibrate) navigator.vibrate(60);
      await stop(); pick(x, StoreLabel.read(text).label);
    };
    $('camX').onclick = stop; S.camStop = stop;
    $('camF').onchange = async () => {
      const file = $('camF').files[0];
      if (!file) return;
      $('camF').value = '';
      if (running) { running = false; await reader.stop().catch(() => {}); }
      $('camMsg').textContent = 'Reading the photo';
      const text = await readPhoto(file).catch(() => '');
      if (text) await got(text); else $('camMsg').textContent = 'No QR code found in the photo. Go closer and try again.';
    };
    if (!live) return;
    try {
      await script('/assets/html5-qrcode.min.js');
      if (!open) return;
      reader = new Html5Qrcode('camBox');
      await reader.start({ facingMode: 'environment' }, { fps: 12, qrbox: (w, h) => { const s = Math.floor(Math.min(w, h) * 0.72); return { width: s, height: s }; } }, got, () => {});
      running = true;
      if (!open) { running = false; await reader.stop().catch(() => {}); }
    } catch (_) { $('camMsg').textContent = 'The camera could not be opened. Allow it in the browser, or take a photo.'; }
  }

  // ---------------- all entries ----------------
  const dates = (o) => `<input class="inp" type="date" id="dFrom" value="${o.from}" max="${today()}" aria-label="From"><input class="inp" type="date" id="dTo" value="${o.to}" max="${today()}" aria-label="To">`;
  async function drawEntries(ok) {
    const e = S.e;
    if (!e.from) { e.to = today(); e.from = plus(e.to, -29); }
    $('view').innerHTML = `<div class="bar"><div class="find"><i class="bi bi-search"></i><input class="inp" id="eq" value="${esc(e.q)}" placeholder="Search slip, item, OR, JC, product, vendor, location or label" aria-label="Search"></div>${dates(e)}
        <select class="inp" id="eType" aria-label="Entry">${[['', 'All entries'], ...Object.entries(TYPES).map(([k, t]) => [k, t.label])].map(([k, l]) => `<option value="${k}" ${k === e.type ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="btn" id="bXls"><i class="bi bi-file-earmark-excel"></i> Excel</button></div><div class="card" id="list"></div>`;
    let rows = [], n = 0;
    const load = async (add) => {
      const mine = ++n;
      const r = await api('/moves' + qs({ ...e, offset: add ? rows.length : '' }));
      if (mine !== n || !ok()) return;
      rows = add ? rows.concat(r.rows) : r.rows;
      const left = r.total.count - rows.length;
      $('list').innerHTML = rows.length ? `<div class="mut">${num(r.total.count)} entries, ${num(r.total.qty_in)} in, ${num(r.total.qty_out)} out</div><div class="tw"><table class="sg st"><thead><tr><th>Date</th><th>Entry</th><th>Item</th><th class="n">Quantity</th><th>Details</th><th>By</th><th></th></tr></thead><tbody>${rows.map((m) => `<tr class="${m.voided_at ? 'void' : ''}"><td>${day(m.move_date)}<small>${esc(m.slip_no)}</small></td><td>${kind(m)}</td><td class="nm"><button class="lnk" data-open="${m.item_id}">${esc(m.item_code)}</button><small>${esc(m.name)}</small></td><td class="n"><b>${MOVE(m)}</b> ${esc(m.uom)}</td><td class="w nl">${esc(about(m))}${orderOf(m)}${S.meta.factories.length > 1 && !S.factory ? `<small>${esc(facName(m.factory_id))}</small>` : ''}${voided(m)}</td><td>${esc(m.created_by)}<small>${when(m.created_at)}</small></td><td class="nl">${links(m)}</td></tr>`).join('')}</tbody></table></div>${left > 0 ? `<div class="more"><button class="btn" id="bMore">Show more (${num(left)} left)</button></div>` : ''}` : '<div class="empty"><i class="bi bi-journal"></i><b>No entries</b>Nothing matches these dates and words.</div>';
      if ($('bMore')) $('bMore').onclick = (ev) => busy(ev.target, () => load(true));
    };
    const again = () => busy(null, () => load());
    typing($('eq'), () => { e.q = $('eq').value.trim(); again(); });
    $('eType').onchange = (ev) => { e.type = ev.target.value; again(); };
    $('dFrom').onchange = (ev) => { if (ev.target.value) { e.from = ev.target.value; again(); } };
    $('dTo').onchange = (ev) => { if (ev.target.value) { e.to = ev.target.value; again(); } };
    $('bXls').onclick = () => { location.href = '/api/store/export/moves' + qs(e); };
    $('list').onclick = (ev) => { const b = ev.target.closest('[data-void], [data-or], [data-lab]');
      if (!b) return;
      const m = rows.find((k) => String(k.id) === (b.dataset.void || b.dataset.or || b.dataset.lab));
      if (b.dataset.void) voidForm(m); else if (b.dataset.or) orForm(m, m); else labelForm([labelRow(m, m)]);
    };
    await load();
  }

  // ---------------- statement ----------------
  async function drawStatement(ok) {
    const e = S.st;
    if (!e.from) { e.to = today(); e.from = `${e.to.slice(0, 7)}-01`; }
    const r = await api('/statement' + qs({ from: e.from, to: e.to }));
    if (!ok()) return;
    $('view').innerHTML = `<div class="bar"><div class="find"><i class="bi bi-search"></i><input class="inp" id="tq" value="${esc(e.q)}" placeholder="Search item" aria-label="Search"></div>${dates(e)}<button class="btn" id="bXls"><i class="bi bi-file-earmark-excel"></i> Excel</button></div><div class="card" id="list"></div>`;
    let shown = 100;
    const list = () => {
      const w = e.q.toLowerCase().split(/\s+/).filter(Boolean);
      const rows = r.rows.filter((x) => w.every((k) => `${x.item_code} ${x.name}`.toLowerCase().includes(k)));
      const sum = (k) => num(r3(rows.reduce((t, x) => t + x[k], 0)));
      const cells = (g) => ['opening', 'qty_in', 'qty_out', 'adj', 'closing'].map((k, i) => `<td class="n" data-l="${['Opening', 'In', 'Out', 'Correction', 'Closing'][i]}">${g(k)}</td>`).join('');
      $('list').innerHTML = rows.length ? `<div class="tw"><table class="sg st"><thead><tr><th>Item</th><th class="n">Opening</th><th class="n">Inward</th><th class="n">Outward</th><th class="n">Correction</th><th class="n">Closing</th></tr></thead><tbody><tr><td class="nm"><b>Total of ${num(rows.length)} items</b></td>${cells((k) => `<b>${sum(k)}</b>`)}</tr>${rows.slice(0, shown).map((x) => `<tr data-item="${x.id}"><td class="nm"><b>${esc(x.item_code)}</b><small>${esc(x.name)}</small></td>${cells((k) => num(x[k]))}</tr>`).join('')}</tbody></table></div>${more(rows.length - shown)}` : '<div class="empty"><i class="bi bi-journal"></i><b>No stock movement</b>Items show here after their first entry.</div>';
      if ($('bMore')) $('bMore').onclick = () => { shown += 100; list(); };
    };
    typing($('tq'), () => { e.q = $('tq').value.trim(); list(); });
    $('dFrom').onchange = (ev) => { if (ev.target.value) { e.from = ev.target.value; draw(); } };
    $('dTo').onchange = (ev) => { if (ev.target.value) { e.to = ev.target.value; draw(); } };
    $('bXls').onclick = () => { location.href = '/api/store/export/statement' + qs({ from: e.from, to: e.to }); };
    list();
  }

  // ---------------- labels ----------------
  const mayLabel = () => R().inward || R().adjust || R().master;
  /**
   * Print labels. rows: [{ item_id, item_code, name, factory_id, move_id, info }], one line each.
   * choose: other inward entries of the one item, to pick from.
   */
  function labelForm(rows, choose) {
    let n = 0, vendor; // undefined: as on the entry or the item
    const list = (one) => rows.map((r, i) => ({ item_id: r.item_id, move_id: r.move_id, vendor, count: one ? 1 : Number($(`lb${i}`).value || 0) }));
    ask('Print labels, 150 x 100 mm', `${choose ? `<div class="fld"><label for="lbMv">For which inward?</label><select class="inp" id="lbMv">${choose.map((c, i) => `<option value="${i}">${esc(c.text)}</option>`).join('')}</select></div>` : ''}
      ${rows.map((r, i) => `<div class="lbl"><div><b>${esc(r.item_code)}</b> ${esc(r.name)}<small>${esc(r.info || '')}</small></div><div><small><label for="lb${i}">Labels</label></small><input class="inp" id="lb${i}" type="number" inputmode="numeric" min="0" max="200" value="1"></div></div>`).join('')}
      ${partyBox('lbVen', 'Vendor on the label', '', 'As on each entry')}<div class="pv" id="lbPv"></div><p class="mut">Every label gets its own number. To replace a lost label, print a new one.</p><div class="note" id="lbPr"></div>`, 'Print', async () => {
      if (choice().value === 'ask') { printerForm(factory, () => labelForm(rows, choose)); return false; }
      if ($('lbVen').value === 'other' && !$('lbVenT').value.trim()) throw new Error('Type the name of the party, or choose Select to leave it blank.');
      if ($('lbVen').value === 'other') vendor = $('lbVenT').value.trim();
      const { labels } = await post('/labels', { factory_id: factory, list: list() });
      const straight = choice().value === 'direct';
      setTimeout(() => { if (straight) printDirect(factory, labels); else StoreLabel.print(labels); if (S.tab === 'entries') draw(); }, 50);
      return true;
    });
    let factory = rows[0].factory_id;
    const choice = () => $('askF').querySelector('[name=pr]:checked') || { value: 'browser' };
    const note = () => printerNote(factory, () => labelForm(rows, choose));
    note();
    const preview = async () => {
      const mine = ++n;
      const r = await busy(null, () => post('/labels', { preview: true, factory_id: rows[0].factory_id, list: [list(true)[Math.max(0, rows.findIndex((r) => r.or))]] }));
      const pv = $('lbPv');
      if (!r || !pv || mine !== n) return;
      if (vendor === undefined && rows.length === 1) { // show the party that is known already
        const v = r.labels[0].vendor, k = $('lbVen').querySelector('[value=keep]');
        k.textContent = v || 'As on the entry'; k.hidden = !v; [...$('lbVen').options].forEach((o) => { if (o.value[0] === '=') o.hidden = o.value === `=${v}`; }); $('lbVen').value = v ? 'keep' : '';
      }
      pv.innerHTML = `<div>${StoreLabel.label(r.labels[0])}</div>`;
      const el = pv.firstChild.firstChild, k = Math.min(1, (pv.clientWidth - 24) / el.offsetWidth);
      pv.firstChild.style.transform = `scale(${k})`; pv.firstChild.style.width = `${el.offsetWidth}px`; pv.style.height = `${el.offsetHeight * k + 24}px`;
    };
    if (choose) $('lbMv').onchange = () => { Object.assign(rows[0], choose[Number($('lbMv').value)]); if (rows[0].factory_id !== factory) { factory = rows[0].factory_id; note(); } preview(); };
    bindParty('lbVen', (v) => { vendor = v; preview(); });
    const q = $('lb0'); q.focus(); q.select();
    preview();
  }
  // ---------------- direct printing: factory server -> label printer, no print window ----------------
  const mayPrinter = () => R().adjust || R().master;
  /** Where to print. The choice is kept in this browser. */
  async function printerNote(factory, again) {
    const el = $('lbPr'), old = localStorage.getItem('store_print') || '';
    const opt = (v, text, on) => `<label class="pick"><input type="radio" name="pr" value="${v}" ${on ? 'checked' : ''}> <span>${text}</span></label>`;
    if (!S.meta.direct) { el.innerHTML = 'The print window of this computer opens. To print directly on the label printer, open JMS on the factory server.'; return; }
    el.textContent = 'Asking the label printer';
    el.dataset.factory = factory;
    const r = await api('/printer' + qs({ factory }), { silentError: true }).catch((e) => ({ error: e.message }));
    if ($('lbPr') !== el || el.dataset.factory !== String(factory)) return; // closed, or another factory chosen meanwhile
    const p = r.printer, bad = r.error || (p && r.state && !r.state.ok && !r.state.busy ? r.state.text : '');
    const direct = !!p && old !== 'browser';
    el.innerHTML = `<b>Print on</b>${p ? opt('direct', `Label printer ${esc(p.host)}, <span class="${bad ? 'bad' : ''}">${esc(bad || (r.state && r.state.text) || 'Ready')}</span>`, direct) : r.error ? `<p class="bad">${esc(r.error)}</p>` : mayPrinter() ? opt('ask', 'Label printer, not set yet', false) : ''}
      ${opt('browser', 'Print window of this computer', !direct)}${p && mayPrinter() ? '<button type="button" class="lnk" id="lbSet">Printer settings</button>' : ''}`;
    const name = () => { $('askOk').textContent = $('askF').querySelector('[name=pr]:checked').value === 'ask' ? 'Set the printer' : 'Print'; };
    el.onchange = (e) => { if (e.target.value !== 'ask') localStorage.setItem('store_print', e.target.value); name(); };
    if ($('lbSet')) $('lbSet').onclick = () => printerForm(factory, again);
    name();
  }

  /** Sends numbered labels to the printer and shows how far it is. Trying again uses the same numbers. */
  async function printDirect(factory, labels) {
    const word = (n) => `${n} label${n === 1 ? '' : 's'}`;
    const box = (body, foot) => { $('askMd').innerHTML = `<h2 id="askT">Print ${word(labels.length)}</h2>${body}<div class="ss-foot">${foot}</div>`; $('ask').classList.add('on'); };
    const close = () => $('ask').classList.remove('on');
    const failed = (msg, left) => {
      box(`<div class="note warn" role="alert"><b>${esc(msg)}</b>${left.length < labels.length ? `<br>${labels.length - left.length} of ${labels.length} are printed.` : ''}<br>Look which labels came out: ${esc(left[0].label_no)}${left.length > 1 ? ` to ${esc(left[left.length - 1].label_no)}` : ''} may be missing.</div>`,
        `<button class="btn" id="pdX">Close</button><button class="btn" id="pdB">Use the print window</button><button class="btn pri" id="pdA">Print ${left.length < labels.length ? 'the other ' : ''}${left.length} again</button>`);
      $('pdX').onclick = close; $('pdB').onclick = () => { close(); StoreLabel.print(left); }; $('pdA').onclick = () => printDirect(factory, left);
    };
    box('<div role="status"><p id="pdT">Connecting to the printer</p><progress id="pdP" max="1" value="0"></progress></div>', '<button class="btn" id="pdS" disabled>Stop</button>');
    let job;
    try { ({ job } = await post('/print', { factory_id: factory, label_nos: labels.map((l) => l.label_no) })); } catch (e) { failed(e.message, labels); return; }
    $('pdS').disabled = false;
    $('pdS').onclick = () => { $('pdS').disabled = true; post(`/print/${job.id}/stop`).catch(() => {}); };
    let miss = 0;
    while (!job.done) {
      if ($('pdT')) { $('pdT').textContent = `${job.text}, ${job.printed} of ${job.total}`; $('pdP').value = job.printed / job.total; }
      await new Promise((ok) => setTimeout(ok, 700));
      try { ({ job } = await api(`/print/${job.id}`, { silentError: true })); miss = 0; } catch (e) { miss += 1; if (miss > 8 || /restarted/.test(e.message)) { failed(e.message, labels.slice(job.printed)); return; } }
    }
    if (job.error) { failed(job.error, labels.slice(job.printed)); return; }
    close(); toast(`${word(job.total)} printed`, 'success');
  }

  /** The label printer of a factory: address, roll and fine setting. */
  async function printerForm(factory, then) {
    const r = await busy(null, () => api('/printer' + qs({ factory }), { silentError: true }));
    if (!r) return;
    const s = r.settings, nr = (k, l, step, min, max) => fld(k, l, s[k], `type="number" step="${step}" min="${min}" max="${max}"`);
    ask(`Label printer, ${facName(factory)}`, `<div class="ss-grid">${fld('host', 'IP address of the printer', r.printer ? r.printer.host : '', 'inputmode="decimal" placeholder="192.168.1.50"')}
        <div class="fld"><label>&nbsp;</label><button type="button" class="btn" id="prF"><i class="bi bi-search"></i> Find printers</button></div></div><div id="prL" class="ss-acts" role="status"></div>
      <div class="ss-grid">${sel('dpi', 'Printer type', [[203, '203 dpi'], [300, '300 dpi'], [600, '600 dpi']], s.dpi)}${sel('turned', 'Label roll', [['1', '100 mm wide, 150 mm long'], ['0', '150 mm wide, 100 mm long']], s.turned ? '1' : '0')}
      ${sel('flip', 'Direction', [['0', 'Normal'], ['1', 'Other way up']], s.flip ? '1' : '0')}${nr('gap', 'Space between labels (mm)', 0.5, 0, 20)}${nr('density', 'Darkness (0 to 15)', 1, 0, 15)}${nr('speed', 'Speed (2 to 6)', 1, 2, 6)}
      ${nr('across', 'Move across the roll (mm)', 0.5, -10, 10)}${nr('along', 'Move along the roll (mm)', 0.5, -10, 10)}</div>
      <p class="mut">Print is too small or cut off? Choose another dpi. Labels drift? Press Measure labels.</p>
      <div class="ss-acts"><button type="button" class="btn" id="prT">Print a test label</button><button type="button" class="btn" id="prM">Measure labels</button></div>`, 'Save', async () => {
      const x = await send(''); toast(`Saved. Printer: ${x.state.text}`, x.state.ok || x.state.busy ? 'success' : 'error'); localStorage.setItem('store_print', 'direct');
      setTimeout(then, 50); return true;
    });
    const send = (what) => { const v = Object.fromEntries(new FormData($('askF'))); return post('/printer', { factory_id: factory, host: v.host, what, settings: { ...v, turned: v.turned === '1', flip: v.flip === '1' } }); };
    $('prT').onclick = () => busy($('prT'), async () => {
      let { job } = await send('test');
      while (!job.done) { await new Promise((ok) => setTimeout(ok, 600)); ({ job } = await api(`/print/${job.id}`, { silentError: true })); }
      if (job.error) throw new Error(job.error);
      toast('Test label printed', 'success');
    });
    $('prM').onclick = () => busy($('prM'), async () => { await send('measure'); toast('The printer measured the labels', 'success'); });
    $('prF').onclick = () => busy($('prF'), async () => {
      $('prL').textContent = 'Looking in the factory network, about 3 seconds';
      const { found } = await api('/printer/find' + qs({ factory }), { silentError: true }).catch((e) => { $('prL').textContent = ''; throw e; });
      if (!$('prL')) return;
      $('prL').innerHTML = found.length ? found.map((h) => `<button type="button" class="btn" data-h="${esc(h.host)}">${esc(h.host)}${h.name ? `<small>${esc(h.name)}</small>` : ''}</button>`).join('') : 'No label printer found. Is it on and connected to the factory network? You can also type its address.';
      $('prL').onclick = (e) => { const h = e.target.closest('[data-h]'); if (h) $('k_host').value = h.dataset.h; };
    });
  }

  const labelRow = (m, x) => ({ item_id: m.item_id, item_code: x.item_code, name: x.name, factory_id: m.factory_id, move_id: m.id, or: m.or_jr_no, info: [m.slip_no, day(m.move_date), `${num(m.qty)} ${x.uom}`, m.or_jr_no || 'no OR number'].join(', ') });
  /** The labels of a slip just saved. */
  async function slipLabels(slip) {
    const r = await busy(null, () => api('/moves' + qs({ factory: entryFactory(), q: slip, type: 'IN', from: plus(today(), -S.meta.back_days), to: today() })));
    const rows = r ? r.rows.filter((m) => m.slip_no === slip && !m.voided_at).reverse() : [];
    if (rows.length) labelForm(rows.map((m) => labelRow(m, m)));
  }
  function itemLabels(x, moves, one) {
    const NONE = { move_id: null, factory_id: one, info: '', text: 'Stock without an inward entry' };
    const list = moves.filter((m) => m.move_type === 'IN' && !m.voided_at).slice(0, 50).map((m) => { const r = labelRow(m, x); return { move_id: r.move_id, factory_id: r.factory_id, text: r.info, info: '' }; });
    if (one) list.push(NONE);
    if (!list.length) { toast('Choose one factory first', 'error'); return; }
    labelForm([{ item_id: x.id, item_code: x.item_code, name: x.name, ...list[0] }], list);
  }

  // ---------------- locations ----------------
  function drawLocations() {
    const fac = entryFactory();
    if (!fac) {
      $('view').innerHTML = `<div class="card empty"><i class="bi bi-building"></i><b>Which factory?</b>Every factory has its own locations. <p class="ss-acts" style="justify-content:center;margin-top:14px">${S.meta.factories.map((f) => `<button class="btn" data-fac="${f.id}">${esc(f.name)}</button>`).join('')}</p></div>`;
      return;
    }
    const mine = S.locs.filter((l) => String(l.factory_id) === fac);
    const has = (id) => { const r = S.rows.filter((x) => lies(x, id)); return { n: r.length, q: r3(r.reduce((t, x) => t + lies(x, id), 0)) }; };
    const none = has('');
    $('view').innerHTML = `<section class="card"><h2>Locations of ${esc(facName(fac))}</h2><p class="mut">Racks, shelves or floor places. Once there is one, every inward, outward and count asks for the location.</p>
        <form id="lF" class="ss-acts"><label for="lN" class="vh">New location</label><input class="inp" id="lN" autocomplete="off" placeholder="Rack A-1, Rack A-2, Rack B-1" style="flex:1 1 280px"><button class="btn pri"><i class="bi bi-plus-lg"></i> Add</button></form><p class="mut">Put a comma between the names to add several.</p></section>
      ${mine.length && none.n ? `<div class="note warn"><b>${num(none.q)}</b> pieces of ${num(none.n)} item${none.n > 1 ? 's have' : ' has'} no location yet. <button class="lnk" data-at="none:${esc(fac)}">See the items</button>, open one and choose "Move stock to another location".</div>` : ''}
      <section class="card">${mine.length ? `<div class="tw"><table class="sg st"><thead><tr><th>Location</th><th class="n">Items</th><th class="n">Pieces</th><th></th><th></th></tr></thead><tbody>${mine.map((l) => { const h = has(l.id); return `<tr><td class="nm"><button class="lnk" data-at="${l.id}">${esc(l.name)}</button></td><td class="n" data-l="Items">${num(h.n)}</td><td class="n" data-l="Pieces">${num(h.q)}</td><td>${l.active ? '' : '<span class="ss-st void">Off</span>'}</td><td class="nl"><button class="lnk" data-ren="${l.id}">Rename</button> &nbsp; <button class="lnk" data-off="${l.id}">${l.active ? 'Switch off' : 'Switch on'}</button></td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty"><i class="bi bi-geo-alt"></i><b>No location yet</b>Add the first one above.</div>'}</section>`;
    const send = async (body, msg) => { await post('/locations', { factory_id: fac, ...body }); toast(msg, 'success'); await refresh(); return true; };
    $('lF').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, () => send({ name: $('lN').value }, 'Added')); };
    $('view').onclick = (e) => {
      if (S.tab !== 'locations') return;
      const b = e.target.closest('[data-at], [data-ren], [data-off]');
      if (!b) return;
      if (b.dataset.at) { S.a = { q: '', loc: b.dataset.at, shown: 100 }; go('all'); return; }
      const l = mine.find((k) => k.id === (b.dataset.ren || b.dataset.off));
      if (b.dataset.off) busy(b, () => send({ id: l.id, name: l.name, active: !l.active }, l.active ? 'Switched off' : 'Switched on'));
      else ask(`Rename ${l.name}`, fld('name', 'New name', l.name, 'maxlength="30"') + '<p class="mut">All entries of this location show the new name.</p>', 'Save', (v) => send({ id: l.id, name: v.name, active: l.active }, 'Saved'));
    };
  }

  // ---------------- item master ----------------
  function drawMaster() {
    const main = R().master && !S.meta.local, fac = entryFactory();
    $('view').innerHTML = `${R().master && S.meta.local ? '<div class="note warn">Items are added and changed on the main JMS server. They come to this factory server with the next sync.</div>' : ''}
      ${main ? `<section class="card"><h2>Master Excel</h2><p class="mut">Choose the Corrugated Master file. JMS makes one item per RMItemCode and shows you the result before it saves. Stock, bins and entries are never touched.</p><div class="ss-acts"><label class="btn pri"><i class="bi bi-file-earmark-excel"></i> Choose Excel file<input type="file" id="xF" accept=".xlsx,.xls" hidden></label><button class="btn" id="bAdd"><i class="bi bi-plus-lg"></i> Add one item</button></div><div id="xR"></div></section>` : ''}
      ${R().adjust || R().master ? `<section class="card"><h2>Minimum stock</h2><p class="mut">Set a minimum for every item of ${esc(fac ? facName(fac) : 'one factory')} that has none, from the monthly need in the Excel. The Excel need is for all factories together, so correct it per item where a factory uses less.</p>${fac ? '<form id="mF" class="ss-acts"><label for="mD">Days of stock to keep</label><input class="inp" id="mD" type="number" min="1" max="90" value="15" style="width:100px"><button class="btn">Set the minimums</button></form>' : '<div class="note warn">Choose one factory above.</div>'}</section>` : ''}`;
    if ($('bAdd')) $('bAdd').onclick = () => editItem(null);
    if ($('mF')) $('mF').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const r = await post('/minimums', { factory_id: fac, days: Number($('mD').value) }); toast(`Minimum set for ${num(r.changed)} items`, 'success'); await loadStock(); }); };
    if (!$('xF')) return;
    let file = null;
    const send = (save) => { const fd = new FormData(); fd.append('save', save ? '1' : '0'); fd.append('file', file); return api('/import', { method: 'POST', body: fd }); };
    $('xF').onchange = async () => {
      file = $('xF').files[0]; $('xF').value = '';
      if (!file) return;
      $('xR').innerHTML = '<p class="mut">Reading the file</p>';
      const r = await busy(null, () => send(false));
      if (!r) { $('xR').innerHTML = ''; return; }
      const nothing = !r.add && !r.update;
      $('xR').innerHTML = `<div class="note"><b>${esc(file.name)}</b>: ${num(r.rows)} rows, ${num(r.items)} different items. <b>${num(r.add)}</b> new, <b>${num(r.update)}</b> changed, ${num(r.same)} already the same.${r.coded ? ` ${num(r.coded)} temporary codes get their real code.` : ''}</div>
        ${r.temp.length ? `<details><summary>${num(r.temp.length)} items have no RMItemCode: they get a temporary code</summary><table class="sg"><tbody>${r.temp.map((x) => `<tr><td class="cd">${esc(x.item_code)}</td><td>${esc(x.name)}</td></tr>`).join('')}</tbody></table></details>` : ''}
        ${r.changes.length ? `<details><summary>Changed items</summary><table class="sg"><tbody>${r.changes.map((x) => `<tr><td class="cd">${esc(x.item_code)}</td><td>${esc(x.name)}<small>${esc(x.fields.join(', ').replace(/_/g, ' '))}</small></td></tr>`).join('')}</tbody></table>${r.update > r.changes.length ? `<p class="mut">The first ${r.changes.length} are shown.</p>` : ''}</details>` : ''}
        ${r.notes.length ? `<details><summary>${num(r.notes.length)} remarks about the file</summary><ul>${r.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
        <div class="ss-acts" style="margin-top:12px"><button class="btn pri" id="xOk" ${nothing ? 'disabled' : ''}>${nothing ? 'Nothing to save' : 'Save to the item master'}</button></div>`;
      $('xOk').onclick = (e) => busy(e.target, async () => { const s = await send(true); toast(`${num(s.add)} items added, ${num(s.update)} changed`, 'success'); await loadStock(); $('xR').innerHTML = `<div class="note" role="status">Saved: ${num(s.add)} added, ${num(s.update)} changed.</div>`; });
    };
  }
  function editItem(x) {
    const v = x || { uom: 'pcs', size_unit: 'inch', box_type: 'Outer', active: true, item_code: '', name: '' };
    const kinds = uniq(['Outer', 'Inner', 'Liner', 'Partition', 'Tray', 'Box', 'Other', v.box_type, ...S.rows.map((k) => k.box_type)]).map((k) => [k, k]);
    const n = (k, l) => fld(k, l, v[k] == null ? '' : v[k], 'inputmode="decimal"');
    ask(x ? `Change ${x.item_code}` : 'New item', `<div class="ss-grid">${fld('item_code', 'Item code', v.item_code, 'maxlength="60"')}${sel('box_type', 'Type', kinds, v.box_type)}${fld('name', 'Item name', v.name, 'maxlength="300"', 'wide')}
      ${n('size_l', 'Length')}${n('size_w', 'Width')}${n('size_h', 'Height')}${sel('size_unit', 'Size in', [['inch', 'inch'], ['mm', 'mm'], ['cm', 'cm']], v.size_unit)}${n('ply', 'Ply')}${n('weight_kg', 'Weight (kg)')}${fld('bf', 'BF', v.bf || '', 'maxlength="20"')}${fld('bs', 'BS', v.bs || '', 'maxlength="20"')}${fld('uom', 'Unit', v.uom, 'maxlength="15"')}${n('monthly_qty', 'Monthly need')}
      ${fld('vendor1', 'Vendor 1', v.vendor1 || '', 'maxlength="80"')}${fld('vendor2', 'Vendor 2', v.vendor2 || '', 'maxlength="80"')}${fld('category', 'Group', v.category || '', 'maxlength="80"')}${sel('active', 'Item is', [['1', 'In use'], ['0', 'Switched off']], v.active ? '1' : '0')}${fld('spec', 'Specification', v.spec || '', 'maxlength="300"', 'wide')}</div>
      ${x ? '<p class="mut">If you change the code, labels printed with the old code still scan.</p>' : ''}`, 'Save', async (f) => {
      const r = await post('/items', { ...f, active: f.active === '1', id: x ? x.id : undefined });
      toast('Saved', 'success'); await refresh(); openItem(r.id); return true;
    });
  }

  // ---------------- one tooltip for the charts ----------------
  function tip(el, e) {
    const t = $('tip');
    if (!el || !el.dataset.tip) { t.hidden = true; return; }
    const [a, b] = el.dataset.tip.split('|');
    t.innerHTML = `<b>${esc(a)}</b>${esc(b || '')}`;
    t.hidden = false;
    const r = el.getBoundingClientRect(), x = e && e.clientX ? e.clientX : r.left + r.width / 2, y = e && e.clientY ? e.clientY : r.top;
    t.style.left = `${Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, x - t.offsetWidth / 2))}px`;
    t.style.top = `${Math.max(8, y - t.offsetHeight - 14)}px`;
  }

  // ---------------- start ----------------
  $('tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) go(b.dataset.tab); };
  $('view').addEventListener('click', (e) => {
    const hit = (s) => e.target.closest(s);
    const tab = hit('[data-tab]'), st = hit('[data-state]'), g = hit('[data-go]'), fac = hit('[data-fac]'), open = hit('[data-open]'), row = hit('tr[data-item]'), slip = hit('[data-slip]'), lab = hit('[data-sliplab]');
    if (tab) go(tab.dataset.tab);
    else if (st) { S.f = { q: '', state: st.dataset.state, type: '', vendor: '', shown: 100 }; go('stock'); }
    else if (g) { const v = g.dataset.go; if (v.startsWith('item:')) openItem(v.slice(5)); else { S.e = { q: '', type: v, from: today(), to: today() }; go('entries'); } }
    else if (fac) { $('fac').value = fac.dataset.fac; $('fac').onchange(); }
    else if (lab) slipLabels(lab.dataset.sliplab);
    else if (slip) { S.e = { q: slip.dataset.slip, type: '', from: plus(today(), -S.meta.back_days), to: today() }; go('entries'); }
    else if (open) openItem(open.dataset.open);
    else if (row) openItem(row.dataset.item);
  });
  ['mousemove', 'focusin'].forEach((k) => $('view').addEventListener(k, (e) => tip(e.target.closest && e.target.closest('[data-tip]'), e)));
  $('view').addEventListener('mouseleave', () => tip(null));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('cam').classList.contains('on')) S.camStop(); else if ($('ask').classList.contains('on')) $('askX').click(); else if ($('ovl').classList.contains('on')) closeItem();
  });
  window.addEventListener('beforeunload', (e) => { if (dirty()) e.preventDefault(); });
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (S.meta && h && h !== S.tab) { closeItem(); go(h); } });

  async function boot() {
    JPSMS.renderShell();
    document.body.append($('ovl'), $('ask'), $('cam'), $('tip'), $('ss-print'));
    try { S.meta = await api('/me'); } catch (e) { $('view').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; $('bScan').hidden = true; return; }
    if (!S.meta.factories.length) { $('view').innerHTML = '<div class="card empty">No factory is assigned to you. Ask the administrator.</div>'; return; }
    if (S.meta.factories.length > 1) {
      const cur = localStorage.getItem('jpsms_factory_id');
      S.factory = S.meta.factories.some((f) => String(f.id) === cur) ? cur : '';
      $('fac').innerHTML = `<option value="">All factories</option>${S.meta.factories.map((f) => `<option value="${f.id}" ${String(f.id) === S.factory ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}`;
      $('fac').hidden = false;
      $('fac').onchange = () => {
        if (dirty() && S.factory && !confirm('The list you are entering is not saved. Change the factory and clear it?')) { $('fac').value = S.factory; return; }
        if (S.factory) S.draft = { IN: null, OUT: null, COUNT: null };
        S.factory = $('fac').value;
        busy(null, refresh);
      };
    }
    $('bRefresh').onclick = (e) => busy(e.currentTarget, refresh);
    $('bScan').onclick = () => camera((x, label) => { const t = Object.entries(TYPES).find(([, v]) => v.tab === S.tab); if (t && $('lines')) addLine(t[0], x, true, label); else openItem(x.id, label); });
    try { await loadStock(); } catch (e) { $('view').innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
    go(location.hash.slice(1) || 'dashboard');
    setInterval(live, LIVE_MS);
    document.addEventListener('visibilitychange', live);
  }
  boot();
})();
