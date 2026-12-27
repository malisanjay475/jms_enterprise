/* QR bin cards of Store Stock: builds the cards and prints them from the page (no pop-up window). */
(function (root) {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /** page: CSS @page size; per: cards on one page; quiet: printed on label stickers, no frame. */
  const SIZES = {
    a6: { label: 'Big card, 4 on one A4 page', page: 'A4 portrait', margin: '6mm', per: 4 },
    a7: { label: 'Small card, 8 on one A4 page', page: 'A4 portrait', margin: '6mm', per: 8 },
    lb: { label: 'Sticker 100 x 50 mm (label printer)', page: '100mm 50mm', margin: '0', per: 1 }
  };
  /** The QR code holds the item code only, so every scanner can read it. Drawn as SVG: sharp at any size. */
  function qr(text) {
    const box = document.createElement('div');
    const code = new QRCode(box, { text, width: 64, height: 64, correctLevel: QRCode.CorrectLevel.M })._oQRCode;
    const n = code.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (code.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
    return `<svg class="qr" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR code ${esc(text)}"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }
  const size = (x) => (x.size_l == null ? '' : `${[x.size_l, x.size_w, x.size_h].filter((v) => v != null).join(' x ')} ${x.size_unit}`);
  function card(x, kind, factory) {
    const facts = [['Size', size(x)], ['Type', [x.box_type, x.ply ? `${x.ply} ply` : ''].filter(Boolean).join(', ')], ['Weight', kind !== 'a7' && x.weight_kg ? `${x.weight_kg} kg` : ''],
      ['Vendor', [x.vendor1, x.vendor2].filter(Boolean).join(' / ')], ['Minimum', x.min_qty == null ? '' : `${x.min_qty} ${x.uom}`]].filter(([, v]) => v);
    return `<div class="bc ${kind}"><div class="bc-top"><b>${kind === 'lb' ? esc(x.item_code) : 'BIN CARD'}</b><span>${esc(factory || '')}</span></div>
      <div class="bc-main">${qr(x.item_code)}<div class="bc-side">${kind === 'lb' ? '' : `<div class="bc-code">${esc(x.item_code)}</div>`}<div class="bc-bin"><small>Bin</small><b>${esc(x.bin || '')}</b></div>
        ${kind === 'a6' ? '' : `<div class="bc-name">${esc(x.name)}</div>`}</div></div>
      ${kind === 'a6' ? `<div class="bc-name">${esc(x.name)}</div>` : ''}${kind === 'lb' ? '' : `<dl>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`}</div>`;
  }
  /** Print the items; copies of one card come one after the other. */
  function print(items, kind, { factory = '', copies = 1 } = {}) {
    const s = SIZES[kind];
    const all = items.flatMap((x) => { const h = card(x, kind, factory); return Array.from({ length: copies }, () => h); });
    let html = '';
    for (let i = 0; i < all.length; i += s.per) html += `<div class="sheet ${kind}">${all.slice(i, i + s.per).join('')}</div>`;
    const host = document.getElementById('ss-print');
    host.innerHTML = `<style>@page { size: ${s.page}; margin: ${s.margin}; }</style>${html}`;
    const done = () => { host.innerHTML = ''; window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
  }
  root.StoreCards = { SIZES, card, print, qr, size };
})(window);
