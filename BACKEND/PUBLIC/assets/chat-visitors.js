/* JMS Chat: Visitors (web / iPhone / desktop). Same screens and data as the Android app
   (VisitorsScreen.kt): my visitors, approvals, today's register, one visit, book a visit.
   API: /api/chat/visitors/* (registerVisitorRoutes.js); the server checks every action.
   window.JMSVisitors.open()         shows the list full screen
   window.JMSVisitors.open('VIS-12') opens one visit
   window.JMSVisitors.waiting()      resolves to the number waiting for my approval */
(function () {
  'use strict';
  if (window.JMSVisitors) return;

  var API = '/api/chat/visitors';
  var EV = {
    booked: 'Booked', auto_approved: 'Booked and approved', submitted: 'Sent from the gate', details: 'Visitor filled the form',
    escalated: 'Sent to department approvers', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled',
    checked_in: 'Checked in', checked_out: 'Checked out', status: 'Status'
  };
  var COLOR = { booked: '#b45309', pending: '#b45309', approved: '#15803d', inside: '#1d4ed8', left: '#475569', rejected: '#b91c1c', cancelled: '#b91c1c' };
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var root = null, meta = null, view = 'mine', rows = null, names = {}, waitingN = 0, query = '', openRef = null, qTimer = null, seq = 0;
  var allRange = '30', allFrom = '', allTo = ''; // All visitors: chip, or a day / month picked on a graph

  function css() {
    if (document.getElementById('jvm-css')) return;
    var s = document.createElement('style');
    s.id = 'jvm-css';
    s.textContent = [
      '#jvm{--bg:#f2f2f7;--card:#fff;--tx:#111b21;--mu:#667781;--bd:#e9edef;--hd:#008069;--gr:#00a884;--rd:#b91c1c;--ok:#15803d;',
      'position:fixed;inset:0;z-index:2147481000;background:var(--bg);color:var(--tx);display:flex;flex-direction:column;font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
      'html.jc-dark #jvm{--bg:#0b141a;--card:#1f2c34;--tx:#e9edef;--mu:#8696a0;--bd:#2a3942;--hd:#202c33}',
      '#jvm .hd{background:var(--hd);color:#fff;display:flex;align-items:center;gap:6px;padding:calc(8px + env(safe-area-inset-top)) 10px 8px;flex:none}',
      '#jvm .hd h1{font-size:18px;font-weight:600;margin:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '#jvm .ib{background:none;border:0;color:inherit;font-size:20px;width:40px;height:40px;border-radius:50%;cursor:pointer;flex:none}',
      '#jvm .ib:hover{background:rgba(255,255,255,.12)}',
      '#jvm .tabs{display:flex;gap:4px;background:var(--hd);padding:0 8px;flex:none;overflow-x:auto}',
      '#jvm .tabs button{background:none;border:0;color:rgba(255,255,255,.75);font:inherit;font-weight:600;padding:10px 12px;border-bottom:3px solid transparent;cursor:pointer;white-space:nowrap}',
      '#jvm .tabs button.on{color:#fff;border-bottom-color:#fff}',
      '#jvm .main{flex:1;display:flex;min-height:0}',
      '#jvm .list{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding-bottom:calc(90px + env(safe-area-inset-bottom))}',
      '#jvm .det{display:none;flex:1;overflow:auto;-webkit-overflow-scrolling:touch;background:var(--bg)}',
      '#jvm.one .list,#jvm.one .tabs{display:none}#jvm.one .det{display:block}',
      '@media(min-width:900px){#jvm .list{flex:0 0 420px;border-right:1px solid var(--bd);background:var(--card)}#jvm .det{display:block}',
      '#jvm.one .list{display:block}#jvm.one .tabs{display:flex}}',
      '#jvm .back-one{display:none}',
      '#jvm .srch{padding:8px 12px}#jvm .srch input{width:100%;box-sizing:border-box;border:1px solid var(--bd);background:var(--card);color:inherit;border-radius:20px;padding:9px 14px;font:inherit;font-size:16px}',
      '#jvm .it{padding:11px 14px;border-bottom:1px solid var(--bd);cursor:pointer;background:var(--card)}#jvm .it:hover{filter:brightness(.98)}#jvm .it.sel{box-shadow:inset 4px 0 0 var(--gr)}',
      '#jvm .it .r1{display:flex;gap:8px;align-items:flex-start}#jvm .it .nm{font-weight:600;font-size:16px;flex:1}',
      '#jvm .mu{color:var(--mu);font-size:12.5px}#jvm .one-l{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px}',
      '#jvm .pills{display:flex;flex-direction:column;align-items:flex-end;gap:4px}#jvm .pills.h{flex-direction:row;flex-wrap:wrap;align-items:center}',
      '#jvm .pill{font-size:11px;font-weight:700;border-radius:20px;padding:2px 8px;white-space:nowrap}',
      '#jvm .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}',
      '#jvm .btn{border:0;border-radius:18px;padding:8px 16px;font:inherit;font-weight:600;cursor:pointer;background:var(--ok);color:#fff;text-decoration:none;display:inline-block}',
      '#jvm .btn.ol{background:transparent;color:inherit;box-shadow:inset 0 0 0 1px var(--bd)}#jvm .btn.rd{background:transparent;color:var(--rd);box-shadow:inset 0 0 0 1px var(--bd)}',
      '#jvm .btn.tx{background:transparent;color:var(--rd)}#jvm .btn.gr{background:var(--gr)}#jvm .btn:disabled{opacity:.5;cursor:default}',
      '#jvm .empty{padding:28px 20px;color:var(--mu);text-align:center}#jvm .err{padding:24px;color:var(--rd)}',
      '#jvm.dash .list{flex:1 1 auto!important;max-width:none}#jvm.dash .det{display:none!important}#jvm.dash .fab{display:none}',
      '#jvm .chips{display:flex;gap:6px;padding:8px 12px 0;overflow-x:auto}#jvm .chips button{flex:none;border:1px solid var(--bd);background:var(--card);color:inherit;border-radius:16px;padding:5px 12px;font:inherit;font-size:13px;cursor:pointer}',
      '#jvm .chips button.on{background:var(--gr);border-color:var(--gr);color:#fff}#jvm .rng{padding:6px 14px 0;font-size:12.5px;color:var(--mu)}',
      '#jvm .dsh{padding:12px 12px 24px;max-width:980px;margin:0 auto}#jvm .dsh h4{margin:14px 2px 6px;font-size:12px;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}',
      '#jvm .tls{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}#jvm .tl{background:var(--card);border:1px solid var(--bd);border-radius:14px;padding:10px 12px}',
      '#jvm .tl b{display:block;font-size:24px;font-weight:800;color:var(--gr);font-variant-numeric:tabular-nums}#jvm .tl span{font-size:12.5px;font-weight:600}#jvm .tl small{display:block;color:var(--mu);font-size:11.5px}',
      '#jvm .chc{background:var(--card);border:1px solid var(--bd);border-radius:14px;padding:10px 12px;margin-top:10px;overflow-x:auto}#jvm .chc h5{margin:0 0 2px;font-size:14px}#jvm .chc .mu{margin-top:4px}',
      '#jvm .bar{height:3px;background:linear-gradient(90deg,transparent,var(--gr),transparent);background-size:200% 100%;animation:jvmbar 1s linear infinite}',
      '@keyframes jvmbar{from{background-position:200% 0}to{background-position:-200% 0}}',
      '#jvm .fab{position:absolute;right:calc(18px + env(safe-area-inset-right));bottom:calc(22px + env(safe-area-inset-bottom));width:56px;height:56px;border-radius:18px;border:0;background:var(--gr);color:#fff;font-size:26px;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer;z-index:2}',
      '@media(min-width:900px){#jvm .fab{left:350px;right:auto}}#jvm.one .fab{display:none}@media(min-width:900px){#jvm.one .fab{display:block}}',
      '#jvm .pane{max-width:720px;margin:0 auto;padding:16px 16px calc(40px + env(safe-area-inset-bottom))}',
      '#jvm .card{background:var(--card);border-radius:16px;padding:14px;margin-bottom:12px}',
      '#jvm .who{display:flex;gap:14px;align-items:center}#jvm .ph{width:76px;height:76px;border-radius:50%;flex:none;background:var(--gr);color:#fff;display:grid;place-items:center;font-size:26px;font-weight:700;overflow:hidden}',
      '#jvm .ph img{width:100%;height:100%;object-fit:cover;cursor:zoom-in}#jvm .who h2{margin:0;font-size:20px}',
      '#jvm dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}#jvm dt{color:var(--mu);font-size:13px}#jvm dd{margin:0;font-size:13.5px;font-weight:500;overflow-wrap:anywhere}',
      '#jvm .blk{color:var(--rd);font-weight:600;font-size:13px;margin-top:6px}',
      '#jvm .share{background:rgba(14,165,233,.1)}#jvm h3{margin:0 0 6px;font-size:15px}',
      '#jvm .ev{padding:7px 0;border-top:1px solid var(--bd)}#jvm .ev:first-of-type{border-top:0}#jvm .ev b{font-size:14px}',
      '#jvm .f label{display:block;font-weight:600;margin:14px 0 6px;font-size:13.5px}',
      '#jvm .f input,#jvm .f textarea,#jvm .f select{width:100%;box-sizing:border-box;border:1px solid var(--bd);background:var(--card);color:inherit;border-radius:10px;padding:10px;font:inherit;font-size:16px}',
      '#jvm .f textarea{min-height:80px;resize:vertical}#jvm .f .two{display:flex;gap:8px}#jvm .f .two>*{flex:1;min-width:0}',
      '#jvm .chips{display:flex;gap:6px;flex-wrap:wrap}#jvm .chip{border:1px solid var(--bd);background:var(--card);color:inherit;border-radius:16px;padding:7px 13px;cursor:pointer;font:inherit}',
      '#jvm .chip.on{background:var(--gr);border-color:var(--gr);color:#fff}',
      '#jvm .hits{border:1px solid var(--bd);border-radius:10px;margin-top:4px;background:var(--card);overflow:hidden}#jvm .hits div{padding:10px 12px;cursor:pointer;border-top:1px solid var(--bd)}#jvm .hits div:first-child{border-top:0}',
      '#jvm .hits div:hover{background:var(--bg)}#jvm .host{display:flex;align-items:center;gap:8px}#jvm .host b{flex:1}',
      '#jvm .note{color:var(--mu);font-size:12.5px;margin-top:10px}',
      '#jvm-dlg{position:fixed;inset:0;z-index:2147481500;background:rgba(0,0,0,.45);display:grid;place-items:center;padding:16px}',
      '#jvm-dlg .box{background:#fff;color:#111b21;border-radius:20px;padding:20px;width:100%;max-width:400px;box-sizing:border-box;font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
      'html.jc-dark #jvm-dlg .box{background:#233138;color:#e9edef}',
      '#jvm-dlg h3{margin:0 0 10px;font-size:17px}#jvm-dlg p{margin:0 0 8px;font-size:13px}#jvm-dlg .blk{color:#b91c1c;font-weight:600}',
      '#jvm-dlg label{display:block;font-size:12px;opacity:.75;margin:8px 0 4px}',
      '#jvm-dlg textarea{width:100%;box-sizing:border-box;border:1px solid #d1d7db;background:transparent;color:inherit;border-radius:10px;padding:8px;font:inherit;font-size:16px;min-height:70px}',
      '#jvm-dlg .row{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}#jvm-dlg .row button{border:0;border-radius:18px;padding:8px 16px;cursor:pointer;font:inherit;font-weight:600;background:transparent;color:inherit}',
      '#jvm-dlg .row .go{background:#15803d;color:#fff}#jvm-dlg .row .go.red{background:#b91c1c}#jvm-dlg .row .go.or{background:#c2410c}#jvm-dlg .row .go:disabled{opacity:.45;cursor:default}#jvm-dlg .msg{color:#b91c1c;font-size:12.5px;min-height:16px;margin-top:6px}',
      '#jvm-dlg .box.wide{max-width:460px;max-height:92vh;overflow:auto}#jvm-dlg .mu{opacity:.7;font-size:12.5px;margin:0 0 6px}',
      '#jvm-dlg .stp{font-weight:700;font-size:14px;margin:12px 0 6px;display:flex;gap:8px;align-items:center}#jvm-dlg .stp .n{width:22px;height:22px;border-radius:50%;background:#111b21;color:#fff;display:grid;place-items:center;font-size:12px}',
      'html.jc-dark #jvm-dlg .stp .n{background:#e9edef;color:#111b21}#jvm-dlg .ok2{color:#15803d}',
      '#jvm-dlg .hc{display:flex;align-items:center;gap:12px}#jvm-dlg .hc button{width:46px;height:46px;border-radius:14px;border:1px solid #d1d7db;background:transparent;color:inherit;font-size:24px;font-weight:700;cursor:pointer}',
      '#jvm-dlg .hc output{min-width:44px;text-align:center;font-size:28px;font-weight:800}',
      '#jvm-dlg .pg{display:grid;grid-template-columns:repeat(5,1fr);gap:7px}#jvm-dlg .pg button{height:48px;border-radius:12px;border:1.5px solid #d1d7db;background:transparent;color:inherit;font-size:18px;font-weight:800;cursor:pointer;position:relative}',
      '#jvm-dlg .pg button.on{background:#4f46e5;border-color:#4f46e5;color:#fff}#jvm-dlg .pg button:disabled{opacity:.35;border-style:dashed;cursor:not-allowed}',
      '#jvm .pc,#jvm-dlg .pc{display:inline-grid;place-items:center;min-width:26px;height:26px;padding:0 5px;border-radius:7px;background:#4f46e5;color:#fff;font-weight:800;font-size:13px;margin-right:4px}',
      '#jvm-dlg .pc.lg{min-width:46px;height:46px;font-size:20px;border-radius:11px}',
      '#jvm .btn.ci{background:#15803d}#jvm .btn.co{background:#c2410c}#jvm .btn.ap{background:#15803d}',
      '#jvm-zoom{position:fixed;inset:0;z-index:2147481600;background:rgba(0,0,0,.85);display:grid;place-items:center;cursor:zoom-out}#jvm-zoom img{max-width:94vw;max-height:94vh;border-radius:10px}',
      '#jvm-toast{position:fixed;left:50%;bottom:calc(30px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:2147481700;background:#111b21;color:#fff;padding:10px 18px;border-radius:20px;font:14px system-ui,-apple-system,sans-serif;max-width:90vw}',
      '.jc-bub .jvm-link{display:block;width:fit-content;margin-top:6px;color:#027eb5;font-weight:600;cursor:pointer;text-decoration:none}',
      '.jc-bub .jvm-card{display:block;margin-top:6px}.jc-bub .jvm-card .pill{font-size:11px;font-weight:700;border-radius:20px;padding:2px 8px;white-space:nowrap}',
      '.jc-bub .jvm-card .by{font-size:12px;opacity:.7;margin-left:6px}.jc-bub .jvm-card .btns{display:flex;gap:8px;margin-top:6px}',
      '.jc-bub .jvm-card button{border:0;border-radius:18px;padding:6px 16px;font:inherit;font-weight:600;cursor:pointer}',
      '.jc-bub .jvm-card .ok{background:#15803d;color:#fff}.jc-bub .jvm-card .no{background:transparent;color:#b91c1c;box-shadow:inset 0 0 0 1px #b91c1c}'
    ].join('\n');
    document.head.appendChild(s);
  }

  // ---------- helpers ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function req(method, url, body) {
    return fetch(url, {
      method: method, credentials: 'same-origin', cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.ok === false) throw new Error(j.error || ('Server error (' + r.status + ')'));
        return j;
      });
    });
  }
  function enc(s) { return encodeURIComponent(s == null ? '' : s); }
  function toast(t) {
    var old = document.getElementById('jvm-toast'); if (old) old.remove();
    var d = document.createElement('div'); d.id = 'jvm-toast'; d.textContent = t; document.body.appendChild(d);
    setTimeout(function () { d.remove(); }, 3200);
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // India time, whatever the device clock zone is
  function istNow() { return new Date(Date.now() + (330 + new Date().getTimezoneOffset()) * 60000); }
  function ymdOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return ymdOf(istNow()); }
  function addDays(s, n) { var d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymdOf(d); }
  function dayLabel(s) {
    if (!s) return '';
    s = String(s).slice(0, 10);
    var t = today();
    if (s === t) return 'Today';
    if (s === addDays(t, 1)) return 'Tomorrow';
    if (s === addDays(t, -1)) return 'Yesterday';
    var d = new Date(s + 'T00:00:00');
    return isNaN(d) ? s : DOW[d.getDay()] + ', ' + d.getDate() + ' ' + MON[d.getMonth()];
  }
  function istParts(iso) {
    var d = new Date(iso); if (isNaN(d)) return null;
    return new Date(d.getTime() + (330 + d.getTimezoneOffset()) * 60000);
  }
  function t12(iso) {
    var d = iso && istParts(iso); if (!d) return '';
    var h = d.getHours(), m = d.getMinutes();
    return (h % 12 || 12) + ':' + pad(m) + ' ' + (h < 12 ? 'am' : 'pm');
  }
  function stamp(iso) { var d = iso && istParts(iso); return d ? d.getDate() + ' ' + MON[d.getMonth()] + ', ' + t12(iso) : ''; }
  function whenText(v) {
    var s = dayLabel(v.visit_date);
    if (v.time_from) s += ' ' + v.time_from + (v.time_to ? '–' + v.time_to : '');
    return s;
  }
  function nm(u, nmap) {
    if (!u) return '';
    if (u === 'visitor') return 'visitor';
    if (u === 'system') return 'System';
    return (nmap || names)[u] || u;
  }
  function pill(text, color) { return '<span class="pill" style="color:' + color + ';background:' + color + '1f">' + esc(text) + '</span>'; }
  function statusPills(v, long) {
    var h = pill(v.status_label || v.status, COLOR[v.status] || '#64748b');
    if (v.overstay) h += pill('Overstay', '#dc2626');
    if (v.blocked) h += pill(long ? 'Mobile on blocklist' : 'Blocklist', '#dc2626');
    return h;
  }
  function passChips(list, lg) {
    return (list || []).map(function (n) { return '<span class="pc' + (lg ? ' lg' : '') + '">' + esc(n) + '</span>'; }).join('');
  }
  /** The buttons a person may press, said plainly. */
  function actButtons(v, ref) {
    var c = v.can || {}, h = '', ps = v.passes || [];
    if (c.approve) h += '<button class="btn ap" data-a="act" data-x="approve" data-ref="' + ref + '">✓ Approve</button>';
    if (c.reject) h += '<button class="btn rd" data-a="act" data-x="reject" data-ref="' + ref + '">✕ Reject</button>';
    if (c.checkin) h += '<button class="btn ci" data-a="act" data-x="checkin" data-ref="' + ref + '">→ Check in · give pass</button>';
    if (c.checkout) h += '<button class="btn co" data-a="act" data-x="checkout" data-ref="' + ref + '">← Check out' + (ps.length ? ' · take pass ' + esc(ps.join(', ')) : '') + '</button>';
    return h;
  }
  function initials(n) { return String(n || '?').trim().split(/\s+/).slice(0, 2).map(function (w) { return w[0] || ''; }).join('').toUpperCase() || '?'; }
  function passUrl(v) { if (!v.pass_path) return null; return /^https?:/i.test(v.pass_path) ? v.pass_path : location.origin + v.pass_path; }
  function shareText(v, url) {
    var d = new Date(String(v.visit_date).slice(0, 10) + 'T00:00:00');
    var day = isNaN(d) ? v.visit_date : DOW[d.getDay()] + ', ' + d.getDate() + ' ' + MON[d.getMonth()];
    return 'Your visit to ' + (v.factory_name || 'our factory') + ' on ' + day + (v.time_from ? ' at ' + v.time_from : '') +
      ' is booked. Open this link to fill your details and get your gate pass: ' + url;
  }

  // ---------- shell ----------
  function build() {
    css();
    root = document.createElement('div');
    root.id = 'jvm';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Visitors');
    root.innerHTML =
      '<div class="hd"><button class="ib" data-a="close" aria-label="Back" title="Back"><i class="bi bi-arrow-left"></i></button>' +
      '<h1>Visitors</h1><button class="ib" data-a="reload" aria-label="Refresh" title="Refresh"><i class="bi bi-arrow-clockwise"></i></button></div>' +
      '<div class="tabs" role="tablist"></div><div class="main"><div class="list"></div><div class="det"></div></div>';
    root.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(root);
  }
  function close() {
    if (!root) return;
    document.removeEventListener('keydown', onKey);
    root.remove(); root = null; openRef = null; rows = null;
  }
  function onKey(e) {
    if (e.key !== 'Escape' || !root || document.getElementById('jvm-dlg') || document.getElementById('jvm-zoom')) return;
    if (root.classList.contains('one') && window.innerWidth < 900) showList(); else close();
  }
  function onClick(e) {
    var t = e.target.closest('[data-a]');
    if (!t || !root.contains(t)) return;
    var a = t.getAttribute('data-a'), ref = t.getAttribute('data-ref');
    if (a === 'close') { if (root.classList.contains('one') && window.innerWidth < 900) showList(); else close(); }
    else if (a === 'reload') { loadList(); if (openRef) openVisit(openRef); }
    else if (a === 'tab') { view = t.getAttribute('data-v'); query = ''; rows = null; renderTabs(); loadList(); }
    else if (a === 'rng') { allRange = t.getAttribute('data-v'); allFrom = allTo = ''; rows = null; loadList(); }
    else if (a === 'bar') { pickBar(t.getAttribute('data-key')); }
    else if (a === 'open') openVisit(ref);
    else if (a === 'act') { e.stopPropagation(); act(findRow(ref) || (detail && detail.visit), t.getAttribute('data-x')); }
    else if (a === 'book') bookForm();
  }
  function findRow(ref) { return (rows || []).filter(function (r) { return r.visit_no === ref; })[0]; }
  function $l() { return root.querySelector('.list'); }
  function $d() { return root.querySelector('.det'); }
  function showList() { root.classList.remove('one'); openRef = null; detail = null; renderDetailEmpty(); markSel(); }

  function canBook() { return !!(meta && meta.me && meta.me.book_factories && meta.me.book_factories.length); }
  function tabs() {
    var me = (meta && meta.me) || {}, t = [['mine', 'My visitors']];
    // Approvals: only people who decide visits (approvers, visitor admins), or when something waits for them (a walk-in for the host)
    if (me.is_approver || me.is_admin || waitingN) t.push(['approvals', 'Approvals' + (waitingN ? ' (' + waitingN + ')' : '')]);
    if (me.is_security || me.is_approver || me.is_admin) t.push(['register', 'Today']);
    // Super Admin, Admin, CFO, visitor admins and the "All visitors (view only)" list
    if (me.sees_all) t.push(['dash', 'Dashboard'], ['all', 'All visitors']);
    return t;
  }
  function renderTabs() {
    root.classList.toggle('dash', view === 'dash');
    var el = root.querySelector('.tabs');
    el.innerHTML = tabs().map(function (x) {
      return '<button role="tab" data-a="tab" data-v="' + x[0] + '" class="' + (x[0] === view ? 'on' : '') + '" aria-selected="' + (x[0] === view) + '">' + esc(x[1]) + '</button>';
    }).join('');
    var fab = root.querySelector('.fab');
    if (canBook() && !fab) {
      fab = document.createElement('button');
      fab.className = 'fab'; fab.setAttribute('data-a', 'book'); fab.setAttribute('aria-label', 'Book a visit'); fab.title = 'Book a visit';
      fab.innerHTML = '<i class="bi bi-plus-lg"></i>';
      root.querySelector('.main').appendChild(fab);
    }
  }

  // ---------- list ----------
  function allDates() {
    var t = today();
    if (allFrom) return [allFrom, allTo || allFrom];
    if (allRange === 'today') return [t, t];
    if (allRange === '7') return [addDays(t, -6), t];
    if (allRange === 'month') { var me0 = new Date(+t.slice(0, 4), +t.slice(5, 7), 0); return [t.slice(0, 8) + '01', ymdOf(me0)]; } // whole month: bookings ahead too
    if (allRange === 'last') { var d = new Date(t.slice(0, 8) + '01T00:00:00'); d.setDate(0); var e = ymdOf(d); return [e.slice(0, 8) + '01', e]; }
    return [addDays(t, -29), t];
  }
  function loadList() {
    if (!root || !meta) return;
    if (view === 'dash') return loadDash();
    var my = ++seq, el = $l();
    var chips = '';
    if (view === 'all') {
      var dd = allDates();
      chips = '<div class="chips">' + [['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['month', 'This month'], ['last', 'Last month']].map(function (c) {
        return '<button data-a="rng" data-v="' + c[0] + '" class="' + (!allFrom && allRange === c[0] ? 'on' : '') + '">' + c[1] + '</button>';
      }).join('') + '</div><div class="rng">' + esc(dayLabel(dd[0]) + (dd[1] !== dd[0] ? ' – ' + dayLabel(dd[1]) : '')) + '</div>';
    }
    var head = view === 'register' || view === 'all'
      ? chips + '<div class="srch"><input type="search" placeholder="Search name, mobile, company, VIS…" value="' + esc(query) + '" aria-label="Search visitors"></div>' : '';
    if (rows == null || !el.querySelector('.srch')) el.innerHTML = head + '<div class="bar"></div>';
    var inp = el.querySelector('.srch input');
    if (inp && !inp._jvm) {
      inp._jvm = 1;
      inp.addEventListener('input', function () {
        query = inp.value.slice(0, 60);
        clearTimeout(qTimer); qTimer = setTimeout(loadList, 350);
      });
    }
    var t = today();
    var url = API + '/visits?view=' + enc(view) + (view === 'register' ? '&from=' + t + '&to=' + t + '&q=' + enc(query.trim()) : '');
    if (view === 'all') { var ad = allDates(); url = API + '/visits?view=all&from=' + ad[0] + '&to=' + ad[1] + '&q=' + enc(query.trim()); }
    req('GET', url).then(function (d) {
      if (!root || my !== seq) return;
      rows = d.rows || [];
      Object.assign(names, d.names || {});
      if (view === 'approvals') { waitingN = rows.length; renderTabs(); }
      renderList();
    }).catch(function (e) {
      if (!root || my !== seq) return;
      rows = [];
      renderList(e.message);
    });
    if (view !== 'approvals') countWaiting();
  }
  function countWaiting() {
    return req('GET', API + '/visits?view=approvals').then(function (d) {
      waitingN = (d.rows || []).length;
      if (root) renderTabs();
      return waitingN;
    }).catch(function () { return waitingN; });
  }
  function renderList(err) {
    var el = $l(), srch = el.querySelector('.srch');
    // keep the search box and the All visitors date chips; replace the rest
    Array.prototype.slice.call(el.children).forEach(function (c) { if (c !== srch && !c.classList.contains('chips') && !c.classList.contains('rng')) c.remove(); });
    var box = document.createElement('div');
    if (err) box.innerHTML = '<div class="err">' + esc(err) + '</div>';
    else if (!rows.length) {
      box.innerHTML = '<div class="empty">' + esc(view === 'mine'
        ? (canBook() ? 'No visitors in the last 30 days. Tap + to book a visit.' : 'No visitors for you in the last 30 days. When someone comes to meet you, you can approve them here.')
        : view === 'approvals' ? 'Nobody is waiting for your approval. ✅' : view === 'all' ? 'No visitors in this period.' : 'No visitors today yet.') + '</div>';
    } else {
      box.innerHTML = rows.map(function (v) {
        var c = v.can || {};
        var line2 = [v.visit_no, v.company, v.kind === 'walkin' ? 'Walk-in' : ''].filter(Boolean).join(' · ');
        var host = v.host_name || nm(v.host_username);
        var line3 = [v.purpose, v.department, host ? 'Meeting ' + host : ''].filter(Boolean).join(' · ');
        var line4 = whenText(v) + (v.checkin_at ? ' · in ' + t12(v.checkin_at) : '') + (v.checkout_at ? ' · out ' + t12(v.checkout_at) : '') +
          (v.people_count > 1 ? ' · ' + v.people_count + ' people' : '');
        var acts = '';
        acts += actButtons(v, esc(v.visit_no));
        return '<div class="it" data-a="open" data-ref="' + esc(v.visit_no) + '" tabindex="0">' +
          '<div class="r1"><div style="flex:1;min-width:0"><div class="nm">' + esc(v.visitor_name) + '</div>' +
          '<div class="mu">' + esc(line2) + '</div><div class="one-l">' + esc(line3) + '</div><div class="mu">' + esc(line4) + '</div>' +
          (v.status === 'inside' && (v.passes || []).length ? '<div style="margin-top:4px" title="Visitor pass">' + passChips(v.passes) + '</div>' : '') + '</div>' +
          '<div class="pills">' + statusPills(v) + '</div></div>' + (acts ? '<div class="acts">' + acts + '</div>' : '') + '</div>';
      }).join('');
    }
    el.appendChild(box);
    markSel();
  }
  function markSel() {
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll('.it'), function (n) { n.classList.toggle('sel', n.getAttribute('data-ref') === openRef); });
  }

  // ---------- dashboard (Super Admin, Admin, CFO, visitor admins) ----------
  function loadDash() {
    var my = ++seq, el = $l();
    el.innerHTML = '<div class="bar"></div>';
    req('GET', API + '/stats').then(function (r) {
      if (!root || my !== seq || view !== 'dash') return;
      var t = r.today, mo = r.month, C = window.VisitorCharts;
      var tile = function (v, l, s) { return '<div class="tl"><b>' + esc(v) + '</b><span>' + esc(l) + '</span>' + (s ? '<small>' + esc(s) + '</small>' : '') + '</div>'; };
      var p = mo.month.split('-');
      var chart = function (title, items, hint) {
        return '<div class="chc"><h5>' + esc(title) + '</h5>' + (C ? C.legend() + C.bars(items) : '') + '<div class="mu">' + esc(hint) + '</div></div>';
      };
      var td = new Date(t.day + 'T00:00:00');
      el.innerHTML = '<div class="dsh"><h4>Today · ' + esc(DOW[td.getDay()] + ', ' + td.getDate() + ' ' + MON[td.getMonth()]) + '</h4><div class="tls">' +
        tile(t.came, 'Came in today', t.people + ' people') + tile(t.inside, 'Inside now') + tile(t.left, 'Left today') +
        tile(t.expected, 'Expected', 'approved, not come yet') + tile(t.waiting, 'Waiting approval') + tile(t.visits, 'Visits for today', t.rejected ? t.rejected + ' rejected' : '') +
        '</div><h4>This month · ' + MON[+p[1] - 1] + ' ' + p[0] + '</h4><div class="tls">' + tile(mo.came, 'Came in', mo.people + ' people') + tile(mo.visits, 'Visits') + '</div>' +
        (C ? chart('Day-wise · last 30 days', C.dayItems(r.days), 'Tap a day to see its visitors.') + chart('Month-wise · last 12 months', C.monthItems(r.months), 'Tap a month to see its visitors.') : '') +
        '</div>';
      Array.prototype.forEach.call(el.querySelectorAll('.vc-bar[data-key]'), function (g) { g.setAttribute('data-a', 'bar'); });
    }).catch(function (e) { if (root && my === seq) el.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
  }
  /* a day or month bar opens All visitors for it */
  function pickBar(k) {
    if (!k) return;
    if (k.length === 7) {
      var y = +k.slice(0, 4), m = +k.slice(5, 7);
      allFrom = k + '-01'; allTo = ymdOf(new Date(y, m, 0)); // whole month, as the graph counts it
    } else { allFrom = allTo = k; }
    view = 'all'; query = ''; rows = null; renderTabs(); loadList();
  }

  // ---------- one visit ----------
  var detail = null;
  function renderDetailEmpty() {
    $d().innerHTML = '<div class="empty" style="padding-top:80px"><i class="bi bi-person-badge" style="font-size:42px;opacity:.4"></i><br>Pick a visitor to see the details.</div>';
  }
  function openVisit(ref) {
    if (!root) return;
    openRef = ref;
    root.classList.add('one');
    markSel();
    var el = $d();
    if (!detail || detail.visit.visit_no !== ref) el.innerHTML = '<div class="bar"></div>';
    req('GET', API + '/visits/' + enc(ref)).then(function (r) {
      if (!root || openRef !== ref) return;
      detail = r;
      renderDetail(r);
      if (r.visit.has_photo) req('GET', API + '/visits/' + enc(ref) + '/photo').then(function (p) {
        var ph = root && root.querySelector('.det .ph');
        if (!ph || !p.photo || openRef !== ref) return;
        ph.innerHTML = '<img alt="Visitor photo">';
        ph.firstChild.src = p.photo;
        ph.firstChild.addEventListener('click', function () {
          var z = document.createElement('div'); z.id = 'jvm-zoom'; z.innerHTML = '<img alt="Visitor photo">'; z.firstChild.src = p.photo;
          z.addEventListener('click', function () { z.remove(); }); document.body.appendChild(z);
        });
      }).catch(function () { });
    }).catch(function (e) {
      if (!root || openRef !== ref) return;
      el.innerHTML = '<div class="hd" style="background:none;color:inherit"><button class="ib back-one" data-a="close" aria-label="Back"><i class="bi bi-arrow-left"></i></button></div><div class="err">' + esc(e.message) + '</div>';
    });
  }
  function renderDetail(r) {
    var v = r.visit, c = v.can || {}, nmap = Object.assign({}, names, r.names || {});
    var info = [
      ['Mobile', v.mobile], ['Company', v.company], ['Coming from', v.coming_from], ['Purpose', v.purpose], ['Department', v.department],
      ['Host', v.host_name || nm(v.host_username, nmap)], ['When', whenText(v)],
      ['Factory', (v.factory_name || '') + (v.gate_name ? ' · ' + v.gate_name : '')],
      ['People', v.people_count > 1 ? String(v.people_count) : ''], ['Vehicle', v.vehicle_no], ['Items', v.items],
      ['ID', v.id_type ? v.id_type + ' ••' + (v.id_last4 || '') : ''],
      ['Decided', v.decided_at ? stamp(v.decided_at) + ' by ' + nm(v.decided_by, nmap) + (v.decided_note ? ' · ' + v.decided_note : '') : ''],
      ['Checked in', v.checkin_at ? t12(v.checkin_at) + ' by ' + nm(v.checkin_by, nmap) : ''],
      ['Checked out', v.checkout_at ? t12(v.checkout_at) : ''],
      ['Visitor pass', (v.passes || []).length ? v.passes.join(', ') + (v.status === 'inside' ? '' : ' (returned)') : ''], ['Note', v.note]
    ].filter(function (x) { return x[1]; });
    var ref = esc(v.visit_no);
    var acts = '';
    acts += actButtons(v, ref);
    if (v.mobile) acts += '<a class="btn ol" href="tel:' + esc(String(v.mobile).replace(/[^\d+]/g, '')) + '"><i class="bi bi-telephone"></i> Call</a>';
    if (c.cancel) acts += '<button class="btn tx" data-a="act" data-x="cancel" data-ref="' + ref + '">Cancel visit</button>';
    var url = c.share ? passUrl(v) : null;
    var share = '';
    if (url) {
      var wa = 'https://wa.me/91' + String(v.mobile || '').replace(/\D/g, '').slice(-10) + '?text=' + encodeURIComponent(shareText(v, url));
      share = '<div class="card share"><h3>Visitor\'s link</h3><div class="mu">Send it to the visitor: they add their photo before coming, and the pass opens on the day.</div>' +
        '<div class="acts"><a class="btn gr" target="_blank" rel="noopener" href="' + esc(wa) + '"><i class="bi bi-whatsapp"></i> WhatsApp</a>' +
        '<button class="btn ol" id="jvmCopy"><i class="bi bi-copy"></i> ' + (navigator.share ? 'Share…' : 'Copy link') + '</button></div></div>';
    }
    var hist = (r.events || []).map(function (e) {
      return '<div class="ev"><b>' + esc((EV[e.kind] || e.kind) + (e.kind === 'status' && e.to_value ? ' → ' + e.to_value : '')) + '</b>' +
        '<div class="mu">' + esc(nm(e.by_user, nmap) + ' · ' + stamp(e.created_at)) + '</div>' + (e.note ? '<div>' + esc(e.note) + '</div>' : '') + '</div>';
    }).join('');
    $d().innerHTML =
      '<div class="pane">' +
      '<div style="display:flex;align-items:center;gap:6px;margin:-6px 0 8px"><button class="ib back-one" data-a="close" aria-label="Back to the list" style="color:inherit"><i class="bi bi-arrow-left"></i></button>' +
      '<b style="font-size:16px">' + ref + '</b></div>' +
      '<div class="card"><div class="who"><div class="ph">' + esc(initials(v.visitor_name)) + '</div><div style="min-width:0">' +
      '<h2>' + esc(v.visitor_name) + '</h2><div class="mu">' + esc(v.kind === 'booked' ? 'Booked by ' + nm(v.created_by, nmap) : 'Walk-in (' + (v.at_gate ? 'at the gate' : 'poster link') + ')') + '</div>' +
      '<div class="pills h" style="margin-top:6px">' + statusPills(v, true) + '</div>' +
      (v.blocked && v.block_reason ? '<div class="blk">Blocklist: ' + esc(v.block_reason) + '</div>' : '') +
      '</div></div>' +
      (r.past_visits > 0 ? '<div class="mu" style="margin-top:8px">' + r.past_visits + ' earlier visit' + (r.past_visits > 1 ? 's' : '') + '</div>' : '') +
      (acts ? '<div class="acts" style="margin-top:12px">' + acts + '</div>' : '') + '</div>' +
      '<div class="card"><dl>' + info.map(function (x) { return '<dt>' + esc(x[0]) + '</dt><dd>' + esc(x[1]) + '</dd>'; }).join('') + '</dl></div>' +
      share +
      '<div class="card"><h3>History</h3>' + (hist || '<div class="mu">Nothing yet.</div>') + '</div></div>';
    var cp = document.getElementById('jvmCopy');
    if (cp) cp.addEventListener('click', function () {
      var text = shareText(v, url);
      if (navigator.share) { navigator.share({ title: 'Visitor pass', text: text }).catch(function () { }); return; }
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast('Link copied'); }, function () { prompt('Copy the visitor\'s link', text); });
    });
  }

  // ---------- approve / reject / cancel / check-in / check-out ----------
  function act(v, action, after) {
    if (!v) return;
    if (action === 'checkin') return checkin(v, after);
    if (action === 'checkout') return checkout(v, after);
    var needNote = action === 'approve' && v.can && v.can.note_required;
    var title = { approve: 'Approve ' + v.visitor_name + '?', reject: 'Reject ' + v.visitor_name + '?', cancel: 'Cancel this visit?', checkin: 'Check in ' + v.visitor_name + '?', checkout: 'Check out ' + v.visitor_name + '?' }[action];
    var label = needNote && v.blocked ? 'Why you allow this visitor *' : needNote ? 'How it was confirmed *' : action === 'reject' ? 'Reason (the host is told)' : 'Note (optional)';
    var go = { approve: 'Approve', reject: 'Reject', cancel: 'Cancel visit', checkin: 'Check in', checkout: 'Check out' }[action];
    var bg = document.createElement('div');
    bg.id = 'jvm-dlg';
    bg.innerHTML = '<div class="box" role="dialog" aria-modal="true"><h3>' + esc(title) + '</h3>' +
      (v.blocked ? '<p class="blk">⚠ This mobile is on the visitor blocklist' + (v.block_reason ? ': ' + esc(v.block_reason) : '') + '.</p>' : '') +
      (needNote && !v.blocked ? '<p>You are not the host or an approver of ' + esc(v.department) + '. Write how the host confirmed.</p>' : '') +
      '<label for="jvmNote">' + esc(label) + '</label><textarea id="jvmNote" maxlength="500"></textarea><div class="msg"></div>' +
      '<div class="row"><button type="button" data-k="no">Back</button><button type="button" class="go' + (action === 'reject' || action === 'cancel' ? ' red' : '') + '" data-k="go">' + esc(go) + '</button></div></div>';
    function shut() { bg.remove(); document.removeEventListener('keydown', escKey, true); }
    function escKey(e) { if (e.key === 'Escape') { e.stopPropagation(); shut(); } }
    document.addEventListener('keydown', escKey, true);
    bg.addEventListener('click', function (e) {
      if (e.target === bg || (e.target.closest('[data-k]') && e.target.closest('[data-k]').getAttribute('data-k') === 'no')) { shut(); return; }
      var b = e.target.closest('[data-k="go"]'); if (!b) return;
      var note = bg.querySelector('textarea').value.trim();
      if (needNote && !note) { bg.querySelector('.msg').textContent = v.blocked ? 'Write why you allow this visitor.' : 'Write how the host confirmed.'; return; }
      b.disabled = true;
      req('POST', API + '/visits/' + enc(v.visit_no) + '/action', { action: action, note: note || null }).then(function () {
        shut();
        if (after) after();
        toast({ approve: 'Approved', reject: 'Rejected', cancel: 'Cancelled', checkin: 'Checked in', checkout: 'Checked out' }[action]);
        loadList();
        if (openRef === v.visit_no) openVisit(v.visit_no);
      }).catch(function (e2) { b.disabled = false; bg.querySelector('.msg').textContent = e2.message; });
    });
    document.body.appendChild(bg);
    bg.querySelector('textarea').focus();
  }

  function doneAct(v, action, after, text) {
    if (after) after();
    toast(text);
    loadList();
    if (openRef === v.visit_no) openVisit(v.visit_no);
  }
  function dialog(html) {
    var bg = document.createElement('div');
    bg.id = 'jvm-dlg';
    bg.innerHTML = '<div class="box wide" role="dialog" aria-modal="true">' + html + '</div>';
    function shut() { bg.remove(); document.removeEventListener('keydown', escKey, true); }
    function escKey(e) { if (e.key === 'Escape') { e.stopPropagation(); shut(); } }
    document.addEventListener('keydown', escKey, true);
    bg.addEventListener('click', function (e) {
      if (e.target === bg || (e.target.closest('[data-k]') && e.target.closest('[data-k]').getAttribute('data-k') === 'no')) shut();
    });
    document.body.appendChild(bg);
    bg.shut = shut;
    return bg;
  }
  // check in: how many came, and one numbered visitor pass for each person
  function checkin(v, after) {
    req('GET', API + '/visits/' + enc(v.visit_no) + '/passes').then(function (p) {
      var total = p.total || 0, by = {}, head = Math.max(1, p.people || 1), sel = [];
      (p.used || []).forEach(function (u) { by[u.no] = u; });
      var free = total - (p.used || []).length;
      var grid = '';
      for (var i = 1; i <= total; i++) {
        grid += by[i] ? '<button type="button" disabled title="' + esc(by[i].visitor_name) + '">' + i + '</button>' : '<button type="button" data-no="' + i + '">' + i + '</button>';
      }
      var bg = dialog('<h3>→ Check in ' + esc(v.visitor_name) + '</h3>' +
        (v.blocked ? '<p class="blk">⚠ This mobile is on the visitor blocklist' + (v.block_reason ? ': ' + esc(v.block_reason) : '') + '. Check with the host first.</p>' : '') +
        '<div class="stp"><span class="n">1</span> How many people came in?</div>' +
        '<div class="hc"><button type="button" data-h="-1" aria-label="One less">−</button><output>' + head + '</output><button type="button" data-h="1" aria-label="One more">+</button>' +
        (p.people > 1 ? '<span class="mu">Booked for ' + p.people + '</span>' : '') + '</div>' +
        (total ? '<div class="stp"><span class="n">2</span> Tap the pass number you give each person <span class="pk"></span></div>' +
          '<p class="mu">' + free + ' of ' + total + ' passes free · faded = with someone inside</p><div class="pg">' + grid + '</div>' : '') +
        '<div class="msg"></div><div class="row"><button type="button" data-k="no">Back</button><button type="button" class="go" data-k="go"></button></div>');
      function draw() {
        bg.querySelector('output').textContent = head;
        bg.querySelectorAll('.pg [data-no]').forEach(function (b) { b.classList.toggle('on', sel.indexOf(+b.getAttribute('data-no')) >= 0); });
        var ok = !total || sel.length === head;
        var pk = bg.querySelector('.pk');
        if (pk) { pk.textContent = '· ' + sel.length + ' of ' + head; pk.className = 'pk' + (ok ? ' ok2' : ''); }
        var go = bg.querySelector('[data-k="go"]');
        go.disabled = !ok;
        go.textContent = !total ? 'Check in' : ok ? 'Check in · pass ' + sel.join(', ') : 'Pick ' + (head - sel.length) + ' more pass' + (head - sel.length > 1 ? 'es' : '');
      }
      bg.addEventListener('click', function (e) {
        var h = e.target.closest('[data-h]');
        if (h) {
          var n = head + (+h.getAttribute('data-h'));
          // the free-pass limit only stops +: the guard can always bring a big booking down to who really came
          if (n >= 1 && n <= 50 && (n < head || !total || n <= free)) { head = n; if (sel.length > head) sel = sel.slice(0, head); draw(); }
          else if (total && n > free) bg.querySelector('.msg').textContent = 'Only ' + free + ' passes are free.';
          return;
        }
        var b = e.target.closest('.pg [data-no]');
        if (b) {
          var no = +b.getAttribute('data-no');
          bg.querySelector('.msg').textContent = '';
          if (sel.indexOf(no) >= 0) sel = sel.filter(function (x) { return x !== no; });
          else if (sel.length < head) sel = sel.concat([no]).sort(function (x, y) { return x - y; });
          else if (head === 1) sel = [no];
          else bg.querySelector('.msg').textContent = head + ' passes picked. Tap one to free it, or + for one more person.';
          draw();
          return;
        }
        var go = e.target.closest('[data-k="go"]');
        if (!go || go.disabled) return;
        go.disabled = true;
        req('POST', API + '/visits/' + enc(v.visit_no) + '/action', { action: 'checkin', people: head, passes: sel }).then(function () {
          bg.shut();
          doneAct(v, 'checkin', after, sel.length ? 'Checked in · pass ' + sel.join(', ') : 'Checked in');
        }).catch(function (e2) { go.disabled = false; bg.querySelector('.msg').textContent = e2.message; });
      });
      draw();
    }).catch(function (e) { toast(e.message); });
  }
  function checkout(v, after) {
    var back = v.passes || [];
    var bg = dialog('<h3>← Check out ' + esc(v.visitor_name) + '</h3>' +
      '<p class="mu">' + esc(v.visit_no) + (v.checkin_at ? ' · in since ' + esc(t12(v.checkin_at)) : '') + (v.people_count > 1 ? ' · ' + v.people_count + ' people' : '') + '</p>' +
      (back.length ? '<div class="stp">Take back ' + (back.length > 1 ? 'these ' + back.length + ' visitor passes' : 'this visitor pass') + '</div><div>' + passChips(back, true) + '</div>'
        : '<p class="mu">No visitor pass was given at check-in.</p>') +
      '<div class="msg"></div><div class="row"><button type="button" data-k="no">Back</button><button type="button" class="go or" data-k="go">' + (back.length ? 'Passes collected · check out' : 'Check out') + '</button></div>');
    bg.addEventListener('click', function (e) {
      var go = e.target.closest('[data-k="go"]');
      if (!go || go.disabled) return;
      go.disabled = true;
      req('POST', API + '/visits/' + enc(v.visit_no) + '/action', { action: 'checkout' }).then(function () {
        bg.shut();
        doneAct(v, 'checkout', after, back.length ? 'Checked out · pass ' + back.join(', ') + ' back' : 'Checked out');
      }).catch(function (e2) { go.disabled = false; bg.querySelector('.msg').textContent = e2.message; });
    });
  }

  // ---------- book a visit ----------
  function bookForm() {
    if (!root || !meta) return;
    openRef = null; markSel();
    root.classList.add('one');
    var m = meta, facs = (m.factories || []).filter(function (f) { return m.me.book_factories.indexOf(f.id) >= 0; });
    var el = $d();
    var st = {
      factory: (m.default_factory && m.me.book_factories.indexOf(m.default_factory) >= 0) ? m.default_factory : (facs[0] && facs[0].id),
      dept: '', purpose: 'Meeting', host: null, hostName: '', day: today()
    };
    var backBar = '<div style="display:flex;align-items:center;gap:6px;margin:-6px 0 8px"><button class="ib back-one" data-a="close" aria-label="Back" style="color:inherit"><i class="bi bi-arrow-left"></i></button><b style="font-size:16px">Book a visit</b></div>';
    if (!facs.length) {
      el.innerHTML = '<div class="pane">' + backBar + '<div class="card">You cannot book visits yet. Ask a visitor admin to add you as a booker (JMS → Visitors → Settings).</div></div>';
      return;
    }
    var me = { username: (m.me && m.me.username) || ((window.JMSChatUI && window.JMSChatUI.me && window.JMSChatUI.me()) || {}).username || '' };
    el.innerHTML = '<div class="pane f">' + backBar + '<div class="card">' +
      (facs.length > 1 ? '<label>Factory *</label><div class="chips" id="jvbFac"></div>' : '') +
      '<label>Department *</label><div class="chips" id="jvbDept"></div>' +
      '<label for="jvbName">Visitor name *</label><input id="jvbName" maxlength="80" autocomplete="off">' +
      '<label for="jvbMob">Visitor mobile *</label><input id="jvbMob" type="tel" inputmode="tel" maxlength="16" autocomplete="off">' +
      '<div class="two"><div><label for="jvbCo">Company</label><input id="jvbCo" maxlength="100"></div><div><label for="jvbFrom">Coming from (city)</label><input id="jvbFrom" maxlength="100"></div></div>' +
      '<label>Purpose</label><div class="chips" id="jvbPur"></div>' +
      '<label>Who they meet</label><div class="host"><b id="jvbHost"></b><button type="button" class="btn ol" id="jvbMe" style="display:none">Me</button></div>' +
      '<input id="jvbHostQ" placeholder="Someone else? Search staff" maxlength="60" autocomplete="off" style="margin-top:6px"><div class="hits" id="jvbHits" style="display:none"></div>' +
      '<label>Date and time</label><div class="chips" id="jvbDay"></div>' +
      '<div class="two" style="margin-top:8px"><div><label for="jvbT1" style="margin-top:0">From time</label><input id="jvbT1" type="time"></div><div><label for="jvbT2" style="margin-top:0">To time</label><input id="jvbT2" type="time"></div></div>' +
      '<div class="two"><div style="flex:1"><label for="jvbPpl">People</label><input id="jvbPpl" type="number" min="1" max="99" value="1"></div><div style="flex:2"><label for="jvbVeh">Vehicle no.</label><input id="jvbVeh" maxlength="20"></div></div>' +
      '<label for="jvbNote">Note for approver / security</label><textarea id="jvbNote" maxlength="500"></textarea>' +
      '<div class="msg" id="jvbMsg" style="color:var(--rd);margin-top:10px;min-height:18px"></div>' +
      '<button type="button" class="btn gr" id="jvbGo" style="width:100%;padding:12px;font-size:15px;margin-top:4px">Book visit</button>' +
      '<div class="note">If you approve visitors for this department, the visit is approved at once. Otherwise the department approver is asked in JMS Chat.</div>' +
      '</div></div>';
    var q = function (id) { return document.getElementById(id); };
    function chips(id, list, cur, onPick) {
      var box = q(id); if (!box) return;
      box.innerHTML = list.map(function (x) { return '<button type="button" class="chip' + (x[0] === cur ? ' on' : '') + '" data-v="' + esc(x[0]) + '">' + esc(x[1]) + '</button>'; }).join('');
      box.onclick = function (e) { var b = e.target.closest('.chip'); if (b) onPick(b.getAttribute('data-v')); };
    }
    function drawFac() { chips('jvbFac', facs.map(function (f) { return [String(f.id), f.name]; }), String(st.factory), function (v) { st.factory = Number(v); st.dept = ''; drawFac(); drawDept(); }); }
    function drawDept() {
      var d = (m.departments || {})[String(st.factory)] || [];
      if (!d.length) { q('jvbDept').innerHTML = '<span class="mu" style="color:var(--rd)">No departments are set up for this factory yet. A visitor admin adds them on the website under Visitors → Settings.</span>'; return; }
      chips('jvbDept', d.map(function (x) { return [x, x]; }), st.dept, function (v) { st.dept = v; drawDept(); });
    }
    function drawPur() { chips('jvbPur', (m.purposes || ['Meeting']).map(function (x) { return [x, x]; }), st.purpose, function (v) { st.purpose = v; drawPur(); }); }
    function drawHost() {
      q('jvbHost').textContent = st.host ? (st.hostName || st.host) : 'Me (' + (me.username || '') + ')';
      q('jvbMe').style.display = st.host ? '' : 'none';
    }
    function drawDay() {
      var t = today(), t1 = addDays(t, 1), later = st.day > t1;
      var box = q('jvbDay');
      box.innerHTML = '<button type="button" class="chip' + (st.day === t ? ' on' : '') + '" data-v="' + esc(t) + '">Today</button>' +
        '<button type="button" class="chip' + (st.day === t1 ? ' on' : '') + '" data-v="' + esc(t1) + '">Tomorrow</button>' +
        '<label class="chip' + (later ? ' on' : '') + '" style="position:relative;margin:0;font-weight:400;font-size:inherit">' + esc(later ? dayLabel(st.day) : 'Pick date…') +
        '<input type="date" min="' + esc(t) + '" max="' + esc(addDays(t, 90)) + '" value="' + esc(st.day) + '" style="position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;padding:0;border:0" aria-label="Pick a date"></label>';
      box.onclick = function (e) { var b = e.target.closest('button.chip'); if (b) { st.day = b.getAttribute('data-v'); drawDay(); } };
      var di = box.querySelector('input[type=date]');
      di.addEventListener('change', function () { if (/^\d{4}-\d{2}-\d{2}$/.test(di.value)) { st.day = di.value; drawDay(); } });
    }
    drawFac(); drawDept(); drawPur(); drawHost(); drawDay();
    q('jvbMe').onclick = function () { st.host = null; st.hostName = ''; drawHost(); };
    var hostT = null, hostSeq = 0;
    q('jvbHostQ').addEventListener('input', function () {
      var s = this.value.trim(), my = ++hostSeq, hits = q('jvbHits');
      clearTimeout(hostT);
      if (s.length < 2) { hits.style.display = 'none'; return; }
      hostT = setTimeout(function () {
        req('GET', API + '/users?q=' + enc(s)).then(function (d) {
          if (my !== hostSeq || !q('jvbHits')) return;
          var nmap = d.names || {}, list = (d.users || []).slice(0, 8);
          if (!list.length) { hits.style.display = 'none'; return; }
          hits.innerHTML = list.map(function (u) {
            var n = nmap[u.username];
            return '<div data-u="' + esc(u.username) + '" data-n="' + esc(n || u.username) + '">' + esc(n && n !== u.username ? n + ' (' + u.username + ')' : u.username) + '</div>';
          }).join('');
          hits.style.display = '';
        }).catch(function () { });
      }, 300);
    });
    q('jvbHits').addEventListener('click', function (e) {
      var d = e.target.closest('[data-u]'); if (!d) return;
      st.host = d.getAttribute('data-u'); st.hostName = d.getAttribute('data-n');
      q('jvbHostQ').value = ''; this.style.display = 'none'; drawHost();
    });
    q('jvbVeh').addEventListener('input', function () { this.value = this.value.toUpperCase(); });
    q('jvbName').focus();
    q('jvbGo').addEventListener('click', function () {
      var btn = this, msg = q('jvbMsg');
      var name = q('jvbName').value.trim(), mobile = q('jvbMob').value.trim(), digits = mobile.replace(/\D/g, '');
      var t1 = q('jvbT1').value, t2 = q('jvbT2').value;
      var err = !st.dept ? 'Choose the department.' : name.length < 2 ? 'Enter the visitor\'s name.' : digits.length < 10 ? 'Enter the visitor\'s 10-digit mobile.'
        : (t1 && t2 && t2 <= t1) ? 'The end time must be after the start time.' : '';
      if (err) { msg.textContent = err; return; }
      msg.textContent = '';
      btn.disabled = true; btn.textContent = 'Booking…';
      req('POST', API + '/visits', {
        factory_id: st.factory, department: st.dept, visitor_name: name, mobile: mobile,
        company: q('jvbCo').value.trim(), coming_from: q('jvbFrom').value.trim(), purpose: st.purpose, host_username: st.host,
        visit_date: st.day, time_from: t1 || null, time_to: t2 || null,
        people_count: parseInt(q('jvbPpl').value, 10) || 1, vehicle_no: q('jvbVeh').value.trim(), note: q('jvbNote').value.trim()
      }).then(function (d) {
        var v = d.visit || {};
        toast(v.status === 'approved' ? '✅ ' + v.visit_no + ' booked and approved' : '📅 ' + v.visit_no + ' booked, waiting approval');
        view = 'mine'; rows = null; renderTabs(); loadList();
        if (v.visit_no) openVisit(v.visit_no);
      }).catch(function (e) { btn.disabled = false; btn.textContent = 'Book visit'; msg.textContent = e.message; });
    });
  }

  // ---------- open ----------
  function open(ref) {
    if (!root) build();
    var start = function () {
      renderTabs();
      if (ref) { openVisit(String(ref)); loadList(); }
      else { renderDetailEmpty(); loadList(); }
    };
    if (meta) { start(); return; }
    $l().innerHTML = '<div class="bar"></div>';
    renderDetailEmpty();
    req('GET', API + '/me').then(function (m) { meta = m; if (root) start(); }).catch(function (e) {
      if (root) $l().innerHTML = '<div class="err">' + esc(e.message) + '</div>';
    });
  }

  // "Visitor Desk · VIS-…" chat messages get an "Open visit" link
  var REF = /Visitor Desk · (VIS-(?:F\d+-)?\d+)\b/;
  function linkMessages(node) {
    var list = node.matches && node.matches('.jc-bub') ? [node] : (node.querySelectorAll ? node.querySelectorAll('.jc-bub') : []);
    Array.prototype.forEach.call(list, function (b) {
      if (b.querySelector('.jvm-link')) return;
      // the message text without the time label (it sits right after the visit number)
      var text = Array.prototype.map.call(b.childNodes, function (n) {
        return n.nodeType === 1 && n.matches('.jc-meta, .jc-time, .jc-rx, .jvm-link') ? ' ' : n.textContent;
      }).join('');
      var m = REF.exec(text); if (!m) return;
      var a = document.createElement('a');
      a.className = 'jvm-link'; a.href = '#'; a.textContent = '🪪 Open visit ' + m[1];
      a.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); open(m[1]); });
      var card = document.createElement('span');
      card.className = 'jvm-card';
      var tm = b.querySelector('.jc-meta, .jc-time');
      if (tm && tm.parentNode === b) { b.insertBefore(card, tm); b.insertBefore(a, tm); } else { b.appendChild(card); b.appendChild(a); }
      drawCard(card, m[1]);
    });
  }

  /*
   * Under a Visitor Desk message: the visit's status and, only for people the server lets
   * decide (can.approve / can.reject), Approve and Reject. The server checks again on
   * every action, so nobody else can approve.
   */
  var cardCache = {}; // ref -> { at, p: Promise<visit> }
  function visitFor(ref, fresh) {
    var c = cardCache[ref];
    if (!fresh && c && Date.now() - c.at < 30000) return c.p;
    var p = req('GET', API + '/visits/' + enc(ref)).then(function (r) { return r.visit; });
    cardCache[ref] = { at: Date.now(), p: p };
    p.catch(function () { delete cardCache[ref]; });
    return p;
  }
  function drawCard(card, ref, fresh) {
    css();
    visitFor(ref, fresh).then(function (v) {
      if (!v) return;
      var col = COLOR[v.status] || '#64748b';
      var decided = v.decided_by && ['approved', 'rejected', 'inside', 'left'].indexOf(v.status) >= 0;
      card.innerHTML = '<span class="pill" style="color:' + col + ';background:' + col + '1f">' + esc(v.status_label || v.status) + '</span>' +
        (decided ? '<span class="by">by ' + esc(v.decided_by) + '</span>' : '') +
        ((v.can && (v.can.approve || v.can.reject)) ? '<span class="btns">' +
          (v.can.approve ? '<button type="button" class="ok" data-x="approve">Approve</button>' : '') +
          (v.can.reject ? '<button type="button" class="no" data-x="reject">Reject</button>' : '') + '</span>' : '');
      card.onclick = function (e) {
        var bt = e.target.closest('[data-x]'); if (!bt) return;
        e.preventDefault(); e.stopPropagation();
        act(v, bt.getAttribute('data-x'), function () {
          // every message about this visit shows the new state
          delete cardCache[ref];
          document.querySelectorAll('.jc-bub .jvm-card').forEach(function (c2) { if (c2.getAttribute('data-ref') === ref) drawCard(c2, ref, true); });
        });
      };
    }).catch(function () { card.innerHTML = ''; });
    card.setAttribute('data-ref', ref);
  }
  function watch() {
    linkMessages(document.body);
    new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) {
        var add = list[i].addedNodes;
        for (var j = 0; j < add.length; j++) if (add[j].nodeType === 1 && !(root && root.contains(add[j]))) linkMessages(add[j]);
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();

  window.JMSVisitors = {
    open: open,
    close: close,
    waiting: function () { return countWaiting(); }
  };
})();
