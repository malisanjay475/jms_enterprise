/* ESP32 scanner presence: one pill per table device, green = reporting,
   red = no heartbeat for 90 s. Needs #devBar and #devList on the page. */
(function () {
    const bar = document.getElementById('devBar');
    const list = document.getElementById('devList');
    if (!bar || !list) return;
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const ago = (s) => s < 60 ? s + 's' : s < 3600 ? Math.round(s / 60) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd';
    const signal = (r) => r == null ? '' : r >= -67 ? 'good' : r >= -75 ? 'ok' : 'weak';

    async function load() {
        try {
            const r = await fetch('/api/assembly/devices', { credentials: 'same-origin' });
            if (!r.ok) return;
            const d = await r.json();
            const devs = (d && d.devices) || [];
            bar.hidden = !devs.length;
            list.innerHTML = devs.map((x) => {
                const name = 'Table ' + esc(x.code);
                const tip = [x.table_id, x.ip && 'IP ' + x.ip, x.rssi != null && 'Signal ' + x.rssi + ' dBm (' + signal(x.rssi) + ')',
                    x.fw != null && 'Firmware v' + x.fw, 'Last seen ' + ago(x.seen_ago_s) + ' ago'].filter(Boolean).join(' · ');
                const sub = x.online
                    ? (x.rssi != null ? signal(x.rssi) + ' signal' : 'online') + (x.fw != null ? ' · v' + esc(x.fw) : '')
                    : 'offline ' + ago(x.seen_ago_s);
                return `<span class="dev-pill ${x.online ? 'on' : 'off'}" title="${esc(tip)}"><i aria-hidden="true"></i>${name} <small>${sub}</small></span>`;
            }).join('');
        } catch (e) { /* keep last view */ }
    }
    load();
    setInterval(load, 15000);
})();
