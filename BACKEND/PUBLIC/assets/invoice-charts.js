/*
 * Charts of the Invoice Monitoring dashboard: plain SVG / HTML, no library.
 *   donut(items, { total, unit })          items: { k, label, n, color, tip }
 *   columns(items, series)                 items: { label, title, v: [..] }, series: [{ name, color }]; axis(v), left: axis text and its room
 *   bars(items, { fmt })                   items: { k, label, parts: [{ v, color, name }], text, tip }
 *   legend(series)
 * Every mark carries data-tip (read by the page's one tooltip, on hover and on keyboard focus).
 * A mark or row with `go` gets data-go, so the page can open the list behind it.
 */
(function (root) {
  'use strict';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const attrs = (x) => `data-tip="${esc(x.tip || '')}"${x.go ? ` data-go="${esc(x.go)}"` : ''}`;

  /** Top of a count axis: 4 equal whole steps of 1, 2 or 5 x 10^n. */
  function niceMax(v) {
    const raw = Math.max(1, v / 4);
    const p = 10 ** Math.floor(Math.log10(raw));
    const n = raw / p;
    return Math.round((n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p) * 4;
  }

  function donut(items, o = {}) {
    const all = items.reduce((s, x) => s + x.n, 0);
    const size = 220, r = 82, w = 34, c = size / 2, round = 2 * Math.PI * r;
    const used = items.filter((x) => x.n > 0);
    const gap = used.length > 1 ? 3 : 0;
    let at = 0;
    const arcs = used.map((x) => {
      const len = (x.n / all) * round;
      const s = `<circle class="arc" cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${x.color}" stroke-width="${w}" stroke-dasharray="${Math.max(1, len - gap).toFixed(2)} ${round.toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}" transform="rotate(-90 ${c} ${c})" ${attrs(x)}/>`;
      at += len;
      return s;
    }).join('');
    const label = `${o.name || 'Share'}: ${used.map((x) => `${x.label} ${x.n}`).join(', ') || 'none'}`;
    return `<svg class="donut" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label)}"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="#e8eff3" stroke-width="${all ? 0 : w}"/>${arcs}
      <text x="${c}" y="${c + 6}" text-anchor="middle" class="dn">${esc(o.total == null ? all : o.total)}</text><text x="${c}" y="${c + 28}" text-anchor="middle" class="du">${esc(o.unit || '')}</text></svg>`;
  }

  function columns(items, series, o = {}) {
    // drawn at the width it is shown at, so the text keeps its size on a phone
    const W = Math.max(280, o.width || 640), H = o.height || 270, L = o.left || 34, B = 26, T = 10, n = Math.max(1, items.length);
    const slot = (W - L - 4) / n;
    const max = niceMax(Math.max(1, ...items.flatMap((x) => x.v)));
    const y = (v) => T + (H - T - B) * (1 - v / max);
    const bw = Math.min(20, Math.max(2, (slot * 0.72 - 2) / series.length));
    const every = Math.max(1, Math.ceil(n / Math.floor((W - L) / 54)));
    const grid = [0, 1, 2, 3, 4].map((t) => {
      const v = (max * t) / 4;
      return `<line x1="${L}" x2="${W}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="${t ? 'gl' : 'bl'}"/><text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" class="ax">${o.axis ? o.axis(v) : v}</text>`;
    }).join('');
    const cols = items.map((x, i) => {
      const x0 = L + i * slot;
      const start = x0 + (slot - (bw * series.length + 2 * (series.length - 1))) / 2;
      const marks = x.v.map((v, k) => {
        if (!v) return '';
        const l = start + k * (bw + 2), top = y(v), h = y(0) - top, q = Math.min(4, bw / 2, h);
        return `<path d="M${l.toFixed(1)} ${y(0).toFixed(1)}v${-(h - q).toFixed(1)}q0 ${-q} ${q} ${-q}h${(bw - 2 * q).toFixed(1)}q${q} 0 ${q} ${q}v${(h - q).toFixed(1)}z" fill="${series[k].color}"/>`;
      }).join('');
      return `<g class="col" tabindex="0" ${attrs(x)}><rect x="${x0.toFixed(1)}" y="${T}" width="${slot.toFixed(1)}" height="${H - T - B}" class="hit"/>${marks}</g>${i % every === 0 ? `<text x="${(x0 + slot / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="ax">${esc(x.label)}</text>` : ''}`;
    }).join('');
    return `<svg class="columns" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="group" aria-label="${esc(o.name || '')}">${grid}${cols}</svg>`;
  }

  function bars(items, o = {}) {
    const max = Math.max(1e-9, ...items.map((x) => x.parts.reduce((s, p) => s + p.v, 0)));
    return `<div class="hb ${o.wide ? 'wide' : ''}">${items.map((x) => {
      const tag = x.go ? 'button' : 'div';
      return `<${tag} class="hr" ${x.go ? 'type="button"' : 'tabindex="0"'} ${attrs(x)}><span class="hl">${x.dot ? `<i class="dot" style="background:${x.dot}"></i>` : ''}<span>${esc(x.label)}</span></span>
        <span class="ht">${x.parts.filter((p) => p.v > 0).map((p) => `<i style="width:${Math.max(0.6, (p.v / max) * 100).toFixed(2)}%;background:${p.color}"></i>`).join('')}</span><span class="hv">${esc(x.text)}</span></${tag}>`;
    }).join('')}</div>`;
  }

  const legend = (series) => `<div class="lg">${series.map((s) => `<span><i class="dot" style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;

  const api = { donut, columns, bars, legend, niceMax };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.InvoiceCharts = api;
})(typeof window === 'undefined' ? globalThis : window);
