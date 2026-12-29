/* The 150 x 100 mm label of Store Stock: builds it and prints it from the page (no pop-up window). */
(function (root) {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /** Drawn as SVG: sharp at any size. */
  function qr(text) {
    const box = document.createElement('div');
    const code = new QRCode(box, { text, width: 64, height: 64, correctLevel: QRCode.CorrectLevel.M })._oQRCode;
    const n = code.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (code.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
    return `<svg class="qr" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR code ${esc(text)}"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }
  /** The QR code holds "<item code> <label number>": unique, and the item is known even before a label has synced. */
  const code = (x) => (x.label_no ? `${x.item_code} ${x.label_no}` : x.item_code);
  function read(text) {
    const [item, label = ''] = String(text || '').trim().toUpperCase().split(/\s+/);
    return { item: item || '', label: /^SL-/.test(label) ? label : '' };
  }
  const size = (x) => (x.size_l == null ? '' : `${[x.size_l, x.size_w, x.size_h].filter((v) => v != null).join(' x ')} ${x.size_unit}`);
  const day = (s) => (s ? s.split('-').reverse().join('-') : '');
  const stamp = (d) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d)).map((x) => [x.type, x.value]));
    return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}:${p.second}`;
  };
  const ctx = document.createElement('canvas').getContext('2d');
  const em = (t) => { ctx.font = '700 100px Arial, Helvetica, sans-serif'; return ctx.measureText(t).width / 100; };
  /** The largest type (pt) that keeps a text inside w x h mm: names in the master go from 10 to 170 letters. */
  function pt(text, w, h, max, min) {
    const words = String(text || '').split(/\s+/).filter(Boolean).map(em), gap = em(' ');
    for (let p = max; p > min; p -= 0.5) {
      const mm = p * 0.3528, room = (w * 0.98) / mm;
      let lines = 1, x = 0;
      words.forEach((v) => { if (x && x + gap + v > room) { lines += 1; x = v; } else x += (x ? gap : 0) + v; });
      if (words.every((v) => v <= room) && lines * mm * 1.16 <= h) return p;
    }
    return min;
  }
  // a label without a vendor (a transfer) has that box empty
  const cell = (cls, label, v, w, h, max, min) => `<div class="${cls}"><small>${label}</small><b style="font-size:${pt(v, w, h, max, min)}pt">${esc(v) || (label === 'Vendor' ? '' : '-')}</b></div>`;
  /** The factory server (storeLabelImage.js) and the phone app (android_store, LabelArt.kt) draw the same label: when one changes, change the others. */
  function label(x) {
    return `<div class="sl"><div class="sl-top"><div class="sl-qr">${qr(code(x))}<span>${esc(x.label_no) || 'New number'}</span></div>
      <div class="sl-item">${cell('', 'Item code', x.item_code, 98, 8, 25, 12)}${cell('', 'Item name', x.name, 98, 13.2, 16, 7)}${cell('', 'Specification', x.spec, 98, 13.2, 13, 6)}</div></div>
      <div class="sl-row or">${cell('', 'OR number | JC number', [x.or_jr_no, x.job_card_no].filter(Boolean).join(' | '), 107, 9, 17, 8)}${cell('', 'JC date', day(x.jc_date), 28, 9, 15, 9)}</div>
      <div class="sl-row pr">${cell('', 'Product name', x.product_name, 91, 13, 15, 7)}${cell('', 'Party type', x.party_type, 44, 13, 15, 7)}</div>
      <div class="sl-row ve">${cell('', 'Vendor', x.vendor, 55, 9, 14, 7)}${cell('', 'Inward date', day(x.inward_date), 28, 9, 14, 8)}${cell('', 'Printed', stamp(x.printed_at), 47, 9, 12.5, 8)}</div></div>`;
  }
  function print(list) {
    const host = document.getElementById('ss-print');
    host.innerHTML = list.map((x) => `<div class="sheet">${label(x)}</div>`).join('');
    const done = () => { host.innerHTML = ''; window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
  }
  root.StoreLabel = { label, print, qr, read, size };
})(window);
