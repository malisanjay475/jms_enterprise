/*
 * Visitor badge / slip printing (Visitors module, used by visitor_gate.html and visitors.html).
 *
 *   VisitorBadge.print(visit, { photo, factory, host })
 *
 * Opens a print window with one badge, 100 x 70 mm (fits a label printer, and prints at the
 * top-left of A4). The QR holds the visit number, so the guard scans the badge to check the visitor out.
 * Needs qrcode.min.js (QRCode) on the page.
 */
(function () {
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    function dayText(d) {
        try {
            return new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
        } catch (_) { return d || ''; }
    }

    function qrData(text) {
        if (!window.QRCode) return '';
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(box);
        try {
            new window.QRCode(box, { text, width: 240, height: 240, correctLevel: window.QRCode.CorrectLevel.M });
            const c = box.querySelector('canvas');
            const img = box.querySelector('img');
            return c ? c.toDataURL('image/png') : (img ? img.src : '');
        } finally { box.remove(); }
    }

    function html(v, o) {
        const qr = qrData(v.visit_no);
        const valid = v.time_to ? `till ${v.time_to}` : 'today only';
        const isImg = (s) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(String(s || ''));
        const photo = isImg(o.photo) ? `<img class="ph" src="${esc(o.photo)}" alt="">` : '<div class="ph none">No photo</div>';
        const qrImg = isImg(qr) ? `<img class="qr" src="${esc(qr)}" alt="">` : '';
        return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Visitor badge · ${esc(v.visit_no)}</title><style>
            @page { size: 100mm 70mm; margin: 0; }
            * { box-sizing: border-box; }
            body { margin: 0; font-family: system-ui, "Segoe UI", Arial, sans-serif; color: #0f172a; }
            .b { width: 100mm; height: 70mm; padding: 3mm 4mm; display: flex; flex-direction: column; overflow: hidden; }
            .top { display: flex; justify-content: space-between; align-items: center; border-bottom: 0.6mm solid #0f172a; padding-bottom: 1.5mm; }
            .fac { font-weight: 800; font-size: 10pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 62mm; }
            .tag { background: #0f172a; color: #fff; font-weight: 900; letter-spacing: 1.5pt; font-size: 11pt; padding: 0.8mm 3mm; border-radius: 1mm; }
            .mid { display: flex; gap: 3mm; margin-top: 2.5mm; flex: 1; min-height: 0; }
            .ph { width: 22mm; height: 27mm; object-fit: cover; border: 0.3mm solid #94a3b8; border-radius: 1mm; flex: none; }
            .ph.none { display: flex; align-items: center; justify-content: center; font-size: 7pt; color: #64748b; }
            .who { flex: 1; min-width: 0; }
            .nm { font-size: 14pt; font-weight: 800; line-height: 1.1; word-break: break-word; }
            .co { font-size: 9pt; color: #334155; margin-top: 0.5mm; }
            .ln { font-size: 8.5pt; margin-top: 1.2mm; line-height: 1.25; }
            .ln b { font-weight: 700; }
            .qr { width: 22mm; height: 22mm; flex: none; align-self: flex-start; }
            .foot { display: flex; justify-content: space-between; align-items: flex-end; font-size: 7.5pt; color: #334155; border-top: 0.3mm dashed #94a3b8; padding-top: 1.2mm; }
            .no { font-family: Consolas, monospace; font-weight: 800; font-size: 11pt; color: #0f172a; }
        </style></head><body><div class="b">
            <div class="top"><div class="fac">${esc(o.factory || v.factory_name || '')}${v.gate_name ? ' · ' + esc(v.gate_name) : ''}</div><div class="tag">VISITOR</div></div>
            <div class="mid">${photo}
                <div class="who"><div class="nm">${esc(v.visitor_name)}</div>
                    ${v.company ? `<div class="co">${esc(v.company)}</div>` : ''}
                    <div class="ln">To meet <b>${esc(o.host || v.host_name || v.host_username || '-')}</b>${v.department ? ' · ' + esc(v.department) : ''}</div>
                    <div class="ln"><b>${esc(dayText(v.visit_date))}</b>, valid ${esc(valid)}${v.people_count > 1 ? ` · <b>${v.people_count} people</b>` : ''}</div>
                    ${v.vehicle_no ? `<div class="ln">Vehicle ${esc(v.vehicle_no)}</div>` : ''}
                    ${(v.passes || []).length ? `<div class="ln">Visitor pass <b>${esc(v.passes.join(', '))}</b></div>` : ''}
                </div>${qrImg}</div>
            <div class="foot"><span>Wear this badge inside. Return it at the gate when you leave.</span><span class="no">${esc(v.visit_no)}</span></div>
        </div><script>window.onload=function(){setTimeout(function(){window.print()},250)}<\/script></body></html>`;
    }

    window.VisitorBadge = {
        print(v, o = {}) {
            const w = window.open('', '_blank', 'width=520,height=420');
            if (!w) { alert('Allow pop-ups for this site to print the badge.'); return false; }
            w.document.write(html(v, o));
            w.document.close();
            return true;
        }
    };
})();
