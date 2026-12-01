/* JMS Chat — My attendance (web / desktop). Same data as the Android app:
   /api/chat/attendance (chatAttendance.js). window.JMSAttendance.open() shows it full screen. */
(function () {
  'use strict';
  if (window.JMSAttendance) return;

  var API = '/api/chat/attendance';
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var LABEL = { present: 'Present', half: 'Half day', absent: 'Absent', leave: 'Paid leave' };
  var root = null, month = null, data = null;

  function css() {
    if (document.getElementById('jat-css')) return;
    var s = document.createElement('style');
    s.id = 'jat-css';
    s.textContent = [
      '#jat{--bg:#f2f2f7;--card:#fff;--tx:#111b21;--mu:#667781;--bd:#e9edef;--hd:#008069;--p:#22a06b;--h:#e2a000;--a:#e5484d;--o:#8d99a6;--gd:#25d366;',
      'position:fixed;inset:0;z-index:2147481000;background:var(--bg);color:var(--tx);display:flex;flex-direction:column;font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
      'html.jc-dark #jat{--bg:#0b141a;--card:#1f2c34;--tx:#e9edef;--mu:#8696a0;--bd:#2a3942;--hd:#202c33}',
      '#jat .hd{background:var(--hd);color:#fff;display:flex;align-items:center;gap:8px;padding:10px 12px;flex:none}',
      '#jat .hd h1{font-size:18px;font-weight:600;margin:0;flex:1}',
      '#jat .ib{background:none;border:0;color:inherit;font-size:20px;width:40px;height:40px;border-radius:50%;cursor:pointer}',
      '#jat .ib:hover{background:rgba(255,255,255,.12)}',
      '#jat .bd{flex:1;overflow:auto;padding:14px}',
      '#jat .wrap{max-width:980px;margin:0 auto;display:grid;grid-template-columns:1fr;gap:12px}',
      '@media(min-width:900px){#jat .wrap{grid-template-columns:360px 1fr;align-items:start}#jat .side{position:sticky;top:0}}',
      '#jat .card{background:var(--card);border-radius:18px;padding:14px;margin-bottom:12px}',
      '#jat .t{font-weight:700;font-size:16px}#jat .mu{color:var(--mu);font-size:13px}',
      '#jat .qb{display:flex;gap:8px;margin-top:10px}#jat .qb button{flex:1;border:0;border-radius:20px;color:#fff;font-weight:600;padding:9px 4px;cursor:pointer}',
      '#jat .ring{width:96px;height:96px;border-radius:50%;display:grid;place-items:center;flex:none}',
      '#jat .ring>div{width:76px;height:76px;border-radius:50%;background:var(--card);display:grid;place-items:center;text-align:center}',
      '#jat .ring b{font-size:20px;display:block}#jat .ring small{font-size:10px;color:var(--mu)}',
      '#jat .dash{display:flex;gap:16px;align-items:center}',
      '#jat .tiles{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-top:12px}',
      '#jat .tile{border-radius:12px;padding:8px 2px;text-align:center}#jat .tile b{font-size:18px;display:block}#jat .tile span{font-size:10px;color:var(--mu)}',
      '#jat .mn{display:flex;align-items:center;margin-bottom:8px}#jat .mn .t{flex:1;text-align:center;font-size:18px}',
      '#jat .mn .ib{color:var(--tx)}#jat .mn .ib:hover{background:var(--bd)}#jat .mn .ib:disabled{opacity:.3;cursor:default}',
      '#jat .cal{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}',
      '#jat .dw{text-align:center;font-size:12px;font-weight:600;color:var(--mu);padding-bottom:4px}#jat .dw.off{color:var(--o)}',
      '#jat .day{aspect-ratio:1;border-radius:10px;border:0;background:transparent;color:var(--tx);font:inherit;font-weight:500;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;max-height:64px;width:100%}',
      '#jat .day:hover:not(:disabled){outline:1px solid var(--bd)}#jat .day:disabled{opacity:.3;cursor:default}',
      '#jat .day small{font-size:9px;line-height:1}#jat .day.today{box-shadow:inset 0 0 0 2px var(--gd);font-weight:700}',
      '#jat .day.off{background:rgba(141,153,166,.18);color:var(--o)}',
      '#jat .day.present{background:var(--p);color:#fff}#jat .day.half{background:var(--h);color:#fff}#jat .day.absent{background:var(--a);color:#fff}#jat .day.leave{background:#6e56cf;color:#fff}',
      '#jat .lg{display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;font-size:11px;color:var(--mu)}#jat .lg i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px;vertical-align:-1px}',
      '#jat .log{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--bd);cursor:pointer}#jat .log .dot{width:10px;height:10px;border-radius:50%;flex:none}',
      '#jat .err{color:var(--a);padding:24px}',
      '#jat-dlg{position:fixed;inset:0;z-index:2147481500;background:rgba(0,0,0,.45);display:grid;place-items:center;padding:16px}',
      '#jat-dlg .box{background:var(--card,#fff);color:var(--tx,#111b21);border-radius:20px;padding:20px;width:100%;max-width:380px;font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
      'html.jc-dark #jat-dlg .box{--card:#233138;--tx:#e9edef;--mu:#8696a0;--bd:#3b4a54}',
      '#jat-dlg h3{margin:0 0 12px;font-size:17px}#jat-dlg label{display:block;font-size:12px;color:var(--mu,#667781);margin:10px 0 4px}',
      '#jat-dlg .chips{display:flex;gap:6px;flex-wrap:wrap}#jat-dlg .chip{border:1px solid var(--bd,#d1d7db);background:none;color:inherit;border-radius:16px;padding:6px 12px;cursor:pointer;font:inherit}',
      '#jat-dlg .chip.on{color:#fff;border-color:transparent}',
      '#jat-dlg input{width:100%;box-sizing:border-box;border:1px solid var(--bd,#d1d7db);background:transparent;color:inherit;border-radius:10px;padding:8px;font:inherit}',
      '#jat-dlg .two{display:flex;gap:8px}#jat-dlg .two>div{flex:1}',
      '#jat-dlg .row{display:flex;gap:8px;justify-content:flex-end;margin-top:16px}#jat-dlg .row button{border:0;border-radius:18px;padding:8px 16px;cursor:pointer;font:inherit;font-weight:600}',
      '#jat-dlg .ok{background:#008069;color:#fff}#jat-dlg .no{background:transparent;color:inherit}#jat-dlg .rm{background:transparent;color:#e5484d;margin-right:auto}'
    ].join('\n');
    document.head.appendChild(s);
  }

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
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function hours(min) { if (!min) return '0h'; return Math.floor(min / 60) + 'h' + (min % 60 ? ' ' + (min % 60) + 'm' : ''); }
  function days(p, h) { var v = p + h / 2; return v % 1 ? v.toFixed(1) : String(v); }
  function dateLabel(s, long) {
    var d = new Date(s + 'T00:00:00');
    return d.toLocaleDateString('en-GB', long ? { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' });
  }
  function nowHm() { var d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function color(st) { return st === 'present' ? '#22a06b' : st === 'half' ? '#e2a000' : st === 'absent' ? '#e5484d' : st === 'leave' ? '#6e56cf' : ''; }

  function load() {
    var body = root.querySelector('.bd');
    req('GET', API + '?month=' + month).then(function (j) { data = j; render(); })
      .catch(function (e) { body.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
  }

  function render() {
    var d = data, s = d.summary, today = d.today;
    var off = d.weekly_off || [];
    var byDay = {};
    d.records.forEach(function (r) { byDay[r.day] = r; });
    var tr = null;
    var y = Number(month.slice(0, 4)), m = Number(month.slice(5));
    var tdow = new Date(today + 'T00:00:00').getDay();
    // today's record may be in another month: only shown when viewing this month
    if (today.slice(0, 7) === month) tr = byDay[today];
    var todayLine = tr ? '<span style="color:' + color(tr.status) + '">' + LABEL[tr.status] + (tr.in_time ? ' · in ' + tr.in_time : '') + (tr.out_time ? ' · out ' + tr.out_time : '') + '</span>'
      : (today.slice(0, 7) !== month ? 'Go to this month to see today' : off.indexOf(tdow) >= 0 ? 'Weekly off — mark only if you worked' : 'Not marked yet');

    var pct = s.percent == null ? null : s.percent;
    var h = '<div class="wrap"><div class="side">' +
      '<div class="card"><div class="t">Today · ' + esc(dateLabel(today)) + '</div><div class="mu">' + todayLine + '</div>' +
      '<div class="qb"><button data-q="present" style="background:#22a06b">Present</button><button data-q="half" style="background:#e2a000">Half day</button><button data-q="absent" style="background:#e5484d">Absent</button><button data-q="leave" style="background:#6e56cf">Paid leave</button></div></div>' +
      '<div class="card"><div class="dash"><div class="ring" style="background:conic-gradient(#22a06b ' + (pct || 0) * 3.6 + 'deg, rgba(128,128,128,.15) 0)"><div><span><b>' + (pct == null ? '—' : pct + '%') + '</b><small>attendance</small></span></div></div>' +
      '<div><div class="t">' + days(s.present, s.half) + ' days worked</div>' +
      '<div class="mu">' + hours(s.minutes) + ' logged' + (s.present + s.half > 0 && s.minutes > 0 ? ' · avg ' + hours(Math.round(s.minutes / (s.present + s.half))) + '/day' : '') + '</div>' +
      '<div class="mu">🔥 ' + d.streak + '-day streak</div>' +
      '<div class="mu">' + days(d.year.present, d.year.half) + ' days worked · ' + (d.year.leave || 0) + ' paid leave in ' + y + '</div></div></div>' +
      '<div class="tiles">' + tile('Present', s.present, '#22a06b') + tile('Half', s.half, '#e2a000') + tile('Absent', s.absent, '#e5484d') + tile('Leave', s.leave || 0, '#6e56cf') + tile('Off', s.off, '#8d99a6') + tile('Unmarked', s.unmarked, '#667781') + '</div></div>' +
      '</div><div>' +
      '<div class="card"><div class="mn"><button class="ib" data-mv="-1" aria-label="Previous month"><i class="bi bi-chevron-left"></i></button><div class="t">' + MON[m - 1] + ' ' + y + '</div>' +
      '<button class="ib" data-mv="1" aria-label="Next month"' + (month >= today.slice(0, 7) ? ' disabled' : '') + '><i class="bi bi-chevron-right"></i></button></div><div class="cal">';
    DOW.forEach(function (n, i) { h += '<div class="dw' + (off.indexOf(i) >= 0 ? ' off' : '') + '">' + n + '</div>'; });
    var lead = new Date(y, m - 1, 1).getDay(), last = new Date(y, m, 0).getDate();
    for (var i = 0; i < lead; i++) h += '<div></div>';
    for (var dd = 1; dd <= last; dd++) {
      var key = ymd(y, m, dd), r = byDay[key], isOff = off.indexOf(new Date(y, m - 1, dd).getDay()) >= 0;
      var cls = 'day' + (r ? ' ' + r.status : isOff ? ' off' : '') + (key === today ? ' today' : '');
      var tag = r && r.status === 'half' ? '½' : r && r.status === 'leave' ? 'PL' : !r && isOff ? 'off' : '';
      var tip = r ? LABEL[r.status] + (r.in_time ? ' · ' + r.in_time + '–' + (r.out_time || '') : '') + (r.note ? ' · ' + r.note : '') : '';
      h += '<button class="' + cls + '" data-d="' + key + '"' + (key > today ? ' disabled' : '') + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + dd + (tag ? '<small>' + tag + '</small>' : '') + '</button>';
    }
    h += '</div><div class="lg"><span><i style="background:#22a06b"></i>Present</span><span><i style="background:#e2a000"></i>Half day</span><span><i style="background:#e5484d"></i>Absent</span><span><i style="background:#6e56cf"></i>Paid leave</span><span><i style="background:#8d99a6"></i>Weekly off</span><span>Click a day to mark it</span></div></div>';
    if (d.records.length) {
      h += '<div class="card"><div class="t" style="margin-bottom:4px">Log</div>';
      d.records.slice().sort(function (a, b) { return a.day < b.day ? 1 : -1; }).forEach(function (r) {
        var extra = [r.in_time ? 'in ' + r.in_time : '', r.out_time ? 'out ' + r.out_time : '', r.note || ''].filter(Boolean).join(' · ');
        h += '<div class="log" data-d="' + r.day + '"><span class="dot" style="background:' + color(r.status) + '"></span><div style="flex:1"><div>' + esc(dateLabel(r.day)) + ' · ' + LABEL[r.status] + '</div>' +
          (extra ? '<div class="mu">' + esc(extra) + '</div>' : '') + '</div>' + (r.minutes ? '<b>' + hours(r.minutes) + '</b>' : '') + '</div>';
      });
      h += '</div>';
    }
    h += '</div></div>';
    var body = root.querySelector('.bd');
    body.innerHTML = h;
    body.querySelectorAll('[data-q]').forEach(function (b) { b.onclick = function () { mark(today, b.getAttribute('data-q')); }; });
    body.querySelectorAll('[data-d]').forEach(function (b) { b.onclick = function () { mark(b.getAttribute('data-d')); }; });
    body.querySelectorAll('[data-mv]').forEach(function (b) {
      b.onclick = function () {
        var dt = new Date(y, m - 1 + Number(b.getAttribute('data-mv')), 1);
        month = dt.getFullYear() + '-' + pad(dt.getMonth() + 1); load();
      };
    });
  }
  function tile(l, n, c) { return '<div class="tile" style="background:' + c + '1f"><b style="color:' + c + '">' + n + '</b><span>' + l + '</span></div>'; }

  function dlg(html) {
    var bg = document.createElement('div');
    bg.id = 'jat-dlg';
    bg.innerHTML = '<div class="box" role="dialog" aria-modal="true">' + html + '</div>';
    bg.addEventListener('click', function (e) { if (e.target === bg) bg.remove(); });
    document.body.appendChild(bg);
    return bg;
  }

  function mark(day, preset) {
    var rec = null;
    if (data) data.records.forEach(function (r) { if (r.day === day) rec = r; });
    var isToday = data && day === data.today;
    var st = preset || (rec && rec.status) || 'present';
    var bg = dlg('<h3>' + esc(dateLabel(day, true)) + '</h3><div class="chips">' +
      ['present', 'half', 'absent', 'leave'].map(function (k) { return '<button class="chip" data-s="' + k + '">' + LABEL[k] + '</button>'; }).join('') + '</div>' +
      '<div class="tm two"><div><label>In time</label><input type="time" id="jatIn"></div><div><label>Out time</label><input type="time" id="jatOut"></div></div>' +
      '<label>Note (optional)</label><input id="jatNote" maxlength="300">' +
      '<div class="row">' + (rec ? '<button class="rm" id="jatRm">Remove</button>' : '') + '<button class="no" id="jatNo">Cancel</button><button class="ok" id="jatOk">Save</button></div>');
    var q = function (s) { return bg.querySelector(s); };
    q('#jatIn').value = (rec && rec.in_time) || (isToday && !rec ? nowHm() : '');
    q('#jatOut').value = (rec && rec.out_time) || '';
    q('#jatNote').value = (rec && rec.note) || '';
    function paint() {
      bg.querySelectorAll('.chip').forEach(function (c) {
        var on = c.getAttribute('data-s') === st;
        c.classList.toggle('on', on); c.style.background = on ? color(st) : '';
      });
      q('.tm').style.display = st === 'absent' || st === 'leave' ? 'none' : '';
    }
    bg.querySelectorAll('.chip').forEach(function (c) { c.onclick = function () { st = c.getAttribute('data-s'); paint(); }; });
    paint();
    q('#jatNo').onclick = function () { bg.remove(); };
    q('#jatOk').onclick = function () {
      req('POST', API, { day: day, status: st, in_time: q('#jatIn').value || null, out_time: q('#jatOut').value || null, note: q('#jatNote').value })
        .then(function () { bg.remove(); load(); }).catch(function (e) { alert(e.message); });
    };
    if (rec) q('#jatRm').onclick = function () {
      req('DELETE', API + '/' + day).then(function () { bg.remove(); load(); }).catch(function (e) { alert(e.message); });
    };
    setTimeout(function () { q('#jatOk').focus(); }, 0);
  }

  function weeklyOff() {
    var sel = (data && data.weekly_off || [0]).slice();
    var bg = dlg('<h3>Weekly off</h3><div style="font-size:13px;opacity:.75">Pick up to 3 days. They show grey and don\'t count as unmarked.</div><div class="chips" style="margin-top:12px">' +
      DOW.map(function (n, i) { return '<button class="chip" data-w="' + i + '">' + n + '</button>'; }).join('') + '</div>' +
      '<div class="row"><button class="no" id="jatNo">Cancel</button><button class="ok" id="jatOk">Save</button></div>');
    function paint() {
      bg.querySelectorAll('[data-w]').forEach(function (c) {
        var on = sel.indexOf(Number(c.getAttribute('data-w'))) >= 0;
        c.classList.toggle('on', on); c.style.background = on ? '#8d99a6' : '';
      });
    }
    bg.querySelectorAll('[data-w]').forEach(function (c) {
      c.onclick = function () {
        var i = Number(c.getAttribute('data-w')), at = sel.indexOf(i);
        if (at >= 0) sel.splice(at, 1); else if (sel.length < 3) sel.push(i);
        paint();
      };
    });
    paint();
    bg.querySelector('#jatNo').onclick = function () { bg.remove(); };
    bg.querySelector('#jatOk').onclick = function () {
      req('POST', API + '/settings', { weekly_off: sel }).then(function () { bg.remove(); load(); }).catch(function (e) { alert(e.message); });
    };
  }

  function close() { if (root) { root.remove(); root = null; } document.removeEventListener('keydown', onKey); }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    var d = document.getElementById('jat-dlg');
    if (d) d.remove(); else close();
  }

  function open() {
    css();
    if (root) return;
    var t = new Date();
    month = t.getFullYear() + '-' + pad(t.getMonth() + 1);
    root = document.createElement('div');
    root.id = 'jat';
    root.innerHTML = '<div class="hd"><button class="ib" id="jatBack" aria-label="Back"><i class="bi bi-arrow-left"></i></button><h1>My attendance</h1>' +
      '<button class="ib" id="jatOff" title="Weekly off" aria-label="Weekly off"><i class="bi bi-gear"></i></button></div><div class="bd"><div class="mu" style="padding:24px">Loading…</div></div>';
    document.body.appendChild(root);
    root.querySelector('#jatBack').onclick = close;
    root.querySelector('#jatOff').onclick = weeklyOff;
    document.addEventListener('keydown', onKey);
    load();
  }

  window.JMSAttendance = { open: open, close: close };
})();
