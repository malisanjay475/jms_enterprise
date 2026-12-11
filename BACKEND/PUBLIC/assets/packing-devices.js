/* Scanning Dashboard: one pill per ESP32 table scanner (green online / red offline),
   a red line when any has been offline past the alert time, and a link to the
   full Scanner Devices page. Needs #devBar and #devList on the page. */
(function () {
    const bar = document.getElementById('devBar');
    const list = document.getElementById('devList');
    if (!bar || !list) return;
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const ago = (s) => s == null ? '—' : s < 60 ? s + 's' : s < 3600 ? Math.round(s / 60) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd';
    const signal = (r) => r == null ? '' : r >= -67 ? 'good' : r >= -75 ? 'ok' : 'weak';

    async function load() {
        try {
            const r = await fetch('/api/assembly/devices', { credentials: 'same-origin' });
            if (!r.ok) return;
            const d = await r.json();
            const devs = (d && d.devices) || [];
            bar.hidden = !devs.length;
            const down = devs.filter((x) => x.alert);
            list.innerHTML = devs.map((x) => {
                const name = x.code ? 'Table ' + esc(x.code) : 'New scanner';
                const tip = [x.mac && 'ID ' + x.mac, x.station, x.ip && 'IP ' + x.ip, x.rssi != null && 'Signal ' + x.rssi + ' dBm',
                    x.fw != null && 'Firmware v' + x.fw, x.seen_ago_s != null && 'Last seen ' + ago(x.seen_ago_s) + ' ago',
                    x.last_scan_ago_s != null && 'Last scan ' + ago(x.last_scan_ago_s) + ' ago', x.offline_reason].filter(Boolean).join(' · ');
                let sub;
                if (x.online) sub = (x.rssi != null ? signal(x.rssi) + ' signal' : 'online') + (Number(x.queue) ? ' · ' + x.queue + ' saved' : '');
                else sub = x.seen_ago_s == null ? 'not reporting' : 'offline ' + ago(x.seen_ago_s);
                return `<a class="dev-pill ${x.online ? 'on' : 'off'}" href="scanner_devices.html" title="${esc(tip)}"><i aria-hidden="true"></i>${name} <small>${esc(sub)}</small></a>`;
            }).join('') + (down.length ? `<a class="dev-pill off" href="scanner_devices.html"><i aria-hidden="true"></i>${down.length} offline over ${Math.round((d.alert_after_s || 300) / 60)} min <small>open Scanner Devices</small></a>` : '');
        } catch (e) { /* keep last view */ }
    }
    load();
    setInterval(load, 15000);
})();
