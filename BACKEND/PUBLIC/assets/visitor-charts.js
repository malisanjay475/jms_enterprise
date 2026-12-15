/*
 * Visitor graphs (plain SVG, no library): used by visitors.html (Dashboard + Reports)
 * and the JMS Chat web app (chat-visitors.js).
 *
 *   VisitorCharts.bars(items, opts) -> SVG string
 *     items: [{ label: 'Mon 2', title: 'Mon 2 Dec', a: 5, b: 3, key: '2026-12-02' }]
 *       a = visits (light bar), b = came in (dark bar)
 *     opts: { aName, bName, aColor, bColor, height, every }  (every = label every n bars)
 *   VisitorCharts.legend(opts) -> HTML string
 *
 * Bars carry data-key, so a page can open that day / month on click.
 */
(function () {
    'use strict';
    var esc = function (s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    };
    /* top of the axis: 4 equal whole-number steps of 1, 2, 5 x 10^k */
    function niceMax(v) {
        var raw = Math.max(1, v / 4), p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p;
        var step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
        return Math.max(1, Math.round(step)) * 4;
    }
    function bars(items, o) {
        o = o || {};
        var aName = o.aName || 'Visits', bName = o.bName || 'Came in';
        var aC = o.aColor || '#93c5fd', bC = o.bColor || '#2563eb';
        var H = o.height || 190, padL = 30, padB = 22, padT = 8, n = Math.max(1, items.length);
        var slot = Math.max(14, Math.min(48, Math.floor(900 / n))), W = padL + slot * n + 6;
        var max = niceMax(Math.max(1, Math.max.apply(null, items.map(function (x) { return Math.max(x.a || 0, x.b || 0); }))));
        var y = function (v) { return padT + (H - padT - padB) * (1 - v / max); };
        var every = o.every || Math.max(1, Math.ceil(n / 12));
        var g = [];
        for (var t = 0; t <= 4; t++) {
            var v = max * t / 4, yy = y(v).toFixed(1);
            g.push('<line x1="' + padL + '" x2="' + W + '" y1="' + yy + '" y2="' + yy + '" stroke="currentColor" stroke-opacity="' + (t ? '.12' : '.35') + '"/>' +
                '<text x="' + (padL - 4) + '" y="' + (+yy + 3.5) + '" text-anchor="end" font-size="10" fill="currentColor" fill-opacity=".6">' + Math.round(v) + '</text>');
        }
        items.forEach(function (x, i) {
            var x0 = padL + i * slot, bw = Math.max(3, (slot - 6) / 2);
            var ya = y(x.a || 0), yb = y(x.b || 0), base = y(0);
            g.push('<g class="vc-bar" data-key="' + esc(x.key || '') + '" style="cursor:' + (x.key ? 'pointer' : 'default') + '">' +
                '<title>' + esc(x.title || x.label) + ': ' + (x.a || 0) + ' ' + esc(aName.toLowerCase()) + ', ' + (x.b || 0) + ' ' + esc(bName.toLowerCase()) + '</title>' +
                '<rect x="' + x0 + '" y="' + padT + '" width="' + slot + '" height="' + (H - padT - padB) + '" fill="transparent"/>' +
                '<rect x="' + (x0 + 2) + '" y="' + ya.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(0, base - ya).toFixed(1) + '" rx="2" fill="' + aC + '"/>' +
                '<rect x="' + (x0 + 2 + bw + 1) + '" y="' + yb.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(0, base - yb).toFixed(1) + '" rx="2" fill="' + bC + '"/>' +
                ((i % every === 0 || i === n - 1) ? '<text x="' + (x0 + slot / 2) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="10" fill="currentColor" fill-opacity=".7">' + esc(x.label) + '</text>' : '') +
                '</g>');
        });
        return '<svg class="vc" viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:' + Math.max(W, 320) + 'px;display:block;font-family:inherit" role="img" aria-label="' + esc(aName) + ' and ' + esc(bName) + '">' + g.join('') + '</svg>';
    }
    function legend(o) {
        o = o || {};
        var dot = function (c) { return '<i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:' + c + ';margin:0 5px 0 12px;vertical-align:-1px"></i>'; };
        return '<div class="vc-legend" style="font-size:12px;opacity:.85;margin:2px 0 6px">' + dot(o.aColor || '#93c5fd') + esc(o.aName || 'Visits') + dot(o.bColor || '#2563eb') + esc(o.bName || 'Came in') + '</div>';
    }
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    /* rows from /stats days -> chart items */
    function dayItems(days) {
        return days.map(function (d) {
            var x = new Date(d.day + 'T00:00:00Z');
            return { key: d.day, label: x.getUTCDate() + (x.getUTCDate() === 1 || d === days[0] ? ' ' + MON[x.getUTCMonth()] : ''), title: WD[x.getUTCDay()] + ' ' + x.getUTCDate() + ' ' + MON[x.getUTCMonth()], a: d.visits, b: d.came };
        });
    }
    function monthItems(months) {
        return months.map(function (m) {
            var p = m.month.split('-');
            return { key: m.month, label: MON[+p[1] - 1] + (p[1] === '01' || m === months[0] ? ' ' + p[0].slice(2) : ''), title: MON[+p[1] - 1] + ' ' + p[0], a: m.visits, b: m.came };
        });
    }
    window.VisitorCharts = { bars: bars, legend: legend, dayItems: dayItems, monthItems: monthItems, MON: MON };
})();
