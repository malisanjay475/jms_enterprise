'use strict';

const { safeKeyEqual } = require('../../utils/safeKeyEqual');

/**
 * ESP32 table scanners: who they are, which table they serve, are they alive.
 *
 *  * Boards talk to their factory server (LOCAL): heartbeat every 30 s, scans,
 *    and on boot "which table am I?" (device-config, by Wi-Fi MAC).
 *  * Live presence is kept in memory on that server. A LOCAL pushes its list to
 *    MAIN every 30 s (/api/sync/assembly-devices, SYNC_API_KEY), so jmsocean.cloud
 *    sees every factory's scanners. A factory that stops pushing shows all its
 *    scanners offline ("factory server not reporting").
 *  * Which table a board serves (assembly_devices, by MAC) is kept on MAIN, like
 *    the other packing masters, and handed back to the LOCAL in the push reply.
 *  * MAIN watches every board: offline for ALERT_MS -> JMS bell + JMS Chat message
 *    to the packing people of that factory (or ASSEMBLY_DEVICE_ALERT_USERS), and
 *    again when it comes back.
 */

const OFFLINE_MS = 90 * 1000;          // no heartbeat for this long = offline
const ALERT_MS = 5 * 60 * 1000;        // board silent this long = alert
const FACTORY_ALERT_MS = 15 * 60 * 1000; // factory server silent this long = one factory alert

// Alerts only during working hours (factory time, IST). Owner: 09:00-17:00, nothing after 5 pm.
// Override with ASSEMBLY_ALERT_HOURS="9-17".
function alertWindow(now = Date.now()) {
  const m = String(process.env.ASSEMBLY_ALERT_HOURS || '9-17').match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  const from = m ? Number(m[1]) : 9, to = m ? Number(m[2]) : 17;
  const ist = new Date(now + 330 * 60 * 1000);                 // UTC+5:30
  const minsNow = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const open = minsNow >= from * 60 && minsNow < to * 60;
  return { open, sinceOpenS: open ? (minsNow - from * 60) * 60 + ist.getUTCSeconds() : 0 };
}
const PUSH_EVERY_MS = 30 * 1000;       // LOCAL -> MAIN
const WATCH_EVERY_MS = 60 * 1000;      // MAIN alert check
const SENDER = 'JMS Scanners';

const normMac = (v) => {
  const m = String(v || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  return m.length === 12 ? m.match(/../g).join(':') : '';
};
const num = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const txt = (v, n) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, n));

module.exports = function registerAssemblyDevices({
  app, pool, isLocalServer, getRequestUsername, sendServerError, splitTableLine, normalizeFactoryId
}) {
  const LOCAL = isLocalServer();
  const myFactory = () => normalizeFactoryId(process.env.LOCAL_FACTORY_ID) || 1;

  // key -> device (key = MAC, or "T:<table>" for an old board that sends no MAC)
  const live = new Map();
  // MAIN: factory_id -> { received_at, devices: [...] } pushed by each LOCAL
  const remote = new Map();

  // ---------------- schema ----------------
  let schema = null;
  function ensureSchema() {
    if (!schema) {
      schema = pool.query(`
        CREATE TABLE IF NOT EXISTS assembly_devices (
          mac TEXT PRIMARY KEY,
          factory_id INTEGER,
          table_id TEXT,
          name TEXT NOT NULL DEFAULT '',
          updated_by TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE assembly_devices ADD COLUMN IF NOT EXISTS factory_id INTEGER;
        CREATE TABLE IF NOT EXISTS assembly_device_alerts (
          mac TEXT PRIMARY KEY,
          alerted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        -- Last push from each factory server. MAIN runs several worker processes and a
        -- push lands on only one of them, so every worker reads this shared copy.
        CREATE TABLE IF NOT EXISTS assembly_device_snapshots (
          factory_id INTEGER PRIMARY KEY,
          received_ms BIGINT NOT NULL,
          devices JSONB NOT NULL DEFAULT '[]'::jsonb
        );
      `).catch((e) => { schema = null; throw e; });
    }
    return schema;
  }

  function deviceKeyOk(req, res) {
    const deviceKey = process.env.ASSEMBLY_DEVICE_KEY;
    if (!deviceKey) return true;
    const provided = req.get('x-device-key') || (req.body && req.body.key);
    if (safeKeyEqual(provided, deviceKey)) return true;
    res.status(401).json({ ok: false, error: 'Unauthorized device' });
    return false;
  }
  const loggedIn = (req) => !!(req.auth || getRequestUsername(req));

  // ---------------- presence ----------------
  function touch(table_id, req, info = {}) {
    const id = String(table_id || '').trim();
    const mac = normMac(info.mac);
    const key = mac || (id ? 'T:' + id : '');
    if (!key) return;
    if (mac && id && live.has('T:' + id)) live.delete('T:' + id);
    const prev = live.get(key) || {};
    const now = Date.now();
    live.set(key, {
      mac: mac || prev.mac || null,
      table_id: id || prev.table_id || null,
      ip: String(info.ip || prev.ip || (req && req.ip) || '').replace(/^::ffff:/, '').slice(0, 45),
      rssi: num(info.rssi) ?? prev.rssi ?? null,
      fw: num(info.fw) ?? prev.fw ?? null,
      uptime_s: num(info.uptime_s) ?? prev.uptime_s ?? null,
      queue: num(info.queue) ?? prev.queue ?? 0,
      resets: num(info.resets) ?? prev.resets ?? null,
      reset_reason: txt(info.reset_reason, 40) ?? prev.reset_reason ?? null,
      wifi: txt(info.wifi, 40) ?? prev.wifi ?? null,
      last_scan_at: info.scan ? now : (prev.last_scan_at || null),
      scans: (prev.scans || 0) + (info.scan ? 1 : 0),
      queued_scans: (prev.queued_scans || 0) + (info.scan && info.queued ? 1 : 0),
      first_seen: prev.first_seen || now,
      last_seen: now
    });
    if (live.size > 300) live.delete(live.keys().next().value);
  }

  // Live list of this server's own boards, as plain rows (ages, not timestamps).
  function ownRows() {
    const now = Date.now();
    return [...live.values()].map((d) => ({
      ...d,
      seen_ago_s: Math.round((now - d.last_seen) / 1000),
      last_scan_ago_s: d.last_scan_at ? Math.round((now - d.last_scan_at) / 1000) : null,
      online_since_s: Math.round((now - d.first_seen) / 1000)
    }));
  }

  // Every board this server knows: its own + (MAIN) each factory's last push,
  // joined with the table list. Ages are as of now.
  // MAIN: refresh `remote` from the shared table (newest copy wins).
  async function loadRemote() {
    if (LOCAL) return;
    const rows = (await pool.query('SELECT factory_id, received_ms, devices FROM assembly_device_snapshots')).rows;
    for (const r of rows) {
      const fid = Number(r.factory_id);
      const ms = Number(r.received_ms);
      const mine = remote.get(fid);
      if (!mine || ms > mine.received_at) remote.set(fid, { received_at: ms, devices: Array.isArray(r.devices) ? r.devices : [] });
    }
  }

  async function allDevices() {
    await ensureSchema();
    await loadRemote();
    const now = Date.now();
    const map = (await pool.query('SELECT mac, factory_id, table_id, name FROM assembly_devices')).rows;
    const byMac = new Map(map.map((r) => [r.mac, r]));
    const rows = [];
    const ownFactory = LOCAL ? myFactory() : null;
    for (const d of ownRows()) rows.push({ ...d, factory_id: ownFactory, source: 'this server', stale_s: 0 });
    if (!LOCAL) {
      for (const [fid, snap] of remote) {
        const lag = Math.round((now - snap.received_at) / 1000);
        for (const d of snap.devices) {
          rows.push({
            ...d,
            factory_id: fid,
            source: 'factory server',
            stale_s: lag,
            board_ago_s: d.seen_ago_s ?? null,   // as the factory last saw it
            seen_ago_s: d.seen_ago_s == null ? null : d.seen_ago_s + lag,
            last_scan_ago_s: d.last_scan_ago_s == null ? null : d.last_scan_ago_s + lag
          });
        }
      }
    }
    // One row per board: newest report wins.
    const best = new Map();
    for (const r of rows) {
      const k = r.mac || 'T:' + r.table_id;
      const o = best.get(k);
      if (!o || (r.seen_ago_s ?? 1e9) < (o.seen_ago_s ?? 1e9)) best.set(k, r);
    }
    // Boards on the table list that have not reported since this server started.
    for (const m of map) {
      if (!best.has(m.mac)) best.set(m.mac, { mac: m.mac, factory_id: m.factory_id, table_id: m.table_id, seen_ago_s: null, never: true });
    }
    let factories = new Map();
    try {
      factories = new Map((await pool.query('SELECT id, name FROM factories')).rows.map((f) => [Number(f.id), f.name]));
    } catch (e) { /* older DB */ }
    return [...best.values()].map((d) => {
      const m = d.mac ? byMac.get(d.mac) : null;
      const table_id = (m && m.table_id) || d.table_id || null;
      const tl = splitTableLine(table_id);
      const fid = (m && m.factory_id) || d.factory_id || null;
      const seenMs = d.seen_ago_s == null ? null : d.seen_ago_s * 1000;
      // A silent factory server (restart, update, internet) is not the board's fault:
      // only alert per board on what the factory itself last saw.
      const factorySilent = (d.stale_s || 0) > OFFLINE_MS / 1000;
      const boardMs = d.board_ago_s != null ? d.board_ago_s * 1000 : seenMs;
      const online = seenMs !== null && seenMs < OFFLINE_MS;
      let why = null;
      if (!online) {
        if (d.never) why = 'not reported since the server started';
        else if (d.stale_s > OFFLINE_MS / 1000) why = 'factory server not reporting';
        else why = 'no heartbeat';
      }
      return {
        mac: d.mac || null,
        factory_id: fid,
        factory_name: fid ? (factories.get(Number(fid)) || `Factory ${fid}`) : null,
        table_id,
        assigned: !!(m && m.table_id),
        name: (m && m.name) || '',
        station: tl ? tl.station : null,
        code: tl ? tl.code : null,
        ip: d.ip || null,
        wifi: d.wifi || null,
        rssi: d.rssi ?? null,
        fw: d.fw ?? null,
        uptime_s: d.uptime_s ?? null,
        queue: d.queue ?? 0,
        resets: d.resets ?? null,
        reset_reason: d.reset_reason || null,
        scans: d.scans || 0,
        queued_scans: d.queued_scans || 0,
        last_scan_ago_s: d.last_scan_ago_s ?? null,
        seen_ago_s: d.seen_ago_s ?? null,
        online,
        alert: !factorySilent && boardMs !== null && boardMs >= ALERT_MS,
        factory_silent: factorySilent,
        offline_reason: why,
        source: d.source || null
      };
    }).sort((x, y) => (Number(x.factory_id) || 0) - (Number(y.factory_id) || 0)
      || String(x.station || '~').localeCompare(String(y.station || '~'))
      || String(x.code || '~').localeCompare(String(y.code || '~'), undefined, { numeric: true }));
  }

  // ---------------- device routes (device key) ----------------
  app.post('/api/assembly/device-heartbeat', (req, res) => {
    if (!deviceKeyOk(req, res)) return;
    const body = req.body || {};
    const table_id = String(body.table_id || '').trim();
    if (!table_id && !normMac(body.mac)) return res.status(400).json({ ok: false, error: 'table_id or mac required' });
    touch(table_id, req, body);
    res.json({ ok: true });
  });

  // The board asks which table it serves. table_id null = not assigned yet
  // (the board then keeps the table it was built with).
  app.post('/api/assembly/device-config', async (req, res) => {
    try {
      if (!deviceKeyOk(req, res)) return;
      const mac = normMac(req.body && req.body.mac);
      if (!mac) return res.status(400).json({ ok: false, error: 'mac required' });
      await ensureSchema();
      const r = await pool.query('SELECT table_id, name FROM assembly_devices WHERE mac = $1', [mac]);
      const row = r.rows[0] || null;
      touch((row && row.table_id) || (req.body && req.body.table_id), req, req.body || {});
      res.json({ ok: true, mac, table_id: row ? row.table_id : null, name: row ? row.name : '' });
    } catch (e) { sendServerError(res, e); }
  });

  // ---------------- people routes (login) ----------------
  app.get('/api/assembly/devices', async (req, res) => {
    try {
      if (!loggedIn(req)) return res.status(401).json({ ok: false, error: 'Please log in again.' });
      const fid = normalizeFactoryId(req.query.factory_id);
      let devices = await allDevices();
      if (fid) devices = devices.filter((d) => Number(d.factory_id) === fid);
      const factories = LOCAL ? [] : [...remote.entries()].map(([id, s]) => ({
        factory_id: id, last_push_s: Math.round((Date.now() - s.received_at) / 1000)
      }));
      res.json({
        ok: true,
        server: LOCAL ? 'LOCAL' : 'MAIN',
        can_assign: !LOCAL,
        offline_after_s: OFFLINE_MS / 1000,
        alert_after_s: ALERT_MS / 1000,
        key_required: !!process.env.ASSEMBLY_DEVICE_KEY,
        factories,
        devices
      });
    } catch (e) { sendServerError(res, e); }
  });

  // Set which table a board serves (or clear it). MAIN only, like packing masters.
  app.post('/api/assembly/devices/assign', async (req, res) => {
    try {
      if (!loggedIn(req)) return res.status(401).json({ ok: false, error: 'Please log in again.' });
      if (LOCAL) return res.status(403).json({ ok: false, error: 'Assign scanners on the MAIN server (jmsocean.cloud). It reaches this factory within a minute.' });
      const b = req.body || {};
      const mac = normMac(b.mac);
      if (!mac) return res.status(400).json({ ok: false, error: 'mac required' });
      const table_id = String(b.table_id || '').trim().slice(0, 200) || null;
      if (table_id && !splitTableLine(table_id)) return res.status(400).json({ ok: false, error: 'Pick a table ("<station>/<table>").' });
      const factory_id = normalizeFactoryId(b.factory_id) || null;
      const name = String(b.name || '').trim().slice(0, 60);
      await ensureSchema();
      if (table_id) {
        await pool.query(
          `UPDATE assembly_devices SET table_id = NULL, updated_at = NOW()
            WHERE table_id = $1 AND mac <> $2 AND factory_id IS NOT DISTINCT FROM $3`, [table_id, mac, factory_id]);
      }
      await pool.query(`
        INSERT INTO assembly_devices (mac, factory_id, table_id, name, updated_by, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (mac) DO UPDATE SET factory_id = COALESCE(EXCLUDED.factory_id, assembly_devices.factory_id),
          table_id = EXCLUDED.table_id, name = EXCLUDED.name, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [mac, factory_id, table_id, name, getRequestUsername(req) || null]);
      res.json({ ok: true, mac, table_id });
    } catch (e) { sendServerError(res, e); }
  });

  // ---------------- LOCAL -> MAIN ----------------
  function syncKeyOk(req) {
    const k = String(process.env.SYNC_API_KEY || '');
    if (!k) return false;
    const got = String(req.get('x-sync-key') || req.get('x-sync-api-key') || '');
    const crypto = require('crypto');
    const a = Buffer.from(got), b = Buffer.from(k);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  app.post('/api/sync/assembly-devices', async (req, res) => {
    try {
      if (!syncKeyOk(req)) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      if (LOCAL) return res.status(400).json({ ok: false, error: 'MAIN only' });
      const fid = normalizeFactoryId(req.body && req.body.factory_id);
      if (!fid) return res.status(400).json({ ok: false, error: 'factory_id required' });
      const list = Array.isArray(req.body.devices) ? req.body.devices.slice(0, 300) : [];
      remote.set(fid, {
        received_at: Date.now(),
        devices: list.map((d) => ({
          mac: normMac(d.mac) || null,
          table_id: txt(d.table_id, 200),
          ip: txt(d.ip, 45), wifi: txt(d.wifi, 40),
          rssi: num(d.rssi), fw: num(d.fw), uptime_s: num(d.uptime_s), queue: num(d.queue) || 0,
          resets: num(d.resets), reset_reason: txt(d.reset_reason, 40),
          scans: num(d.scans) || 0, queued_scans: num(d.queued_scans) || 0,
          seen_ago_s: num(d.seen_ago_s), last_scan_ago_s: num(d.last_scan_ago_s)
        })).filter((d) => d.mac || d.table_id)
      });
      await ensureSchema();
      const snap = remote.get(fid);
      await pool.query(`INSERT INTO assembly_device_snapshots (factory_id, received_ms, devices) VALUES ($1, $2, $3::jsonb)
        ON CONFLICT (factory_id) DO UPDATE SET received_ms = GREATEST(assembly_device_snapshots.received_ms, EXCLUDED.received_ms),
          devices = CASE WHEN EXCLUDED.received_ms >= assembly_device_snapshots.received_ms THEN EXCLUDED.devices ELSE assembly_device_snapshots.devices END`,
        [fid, snap.received_at, JSON.stringify(snap.devices)]);
      // A board first seen at this factory belongs to it.
      for (const d of remote.get(fid).devices) {
        if (d.mac) {
          await pool.query(
            `INSERT INTO assembly_devices (mac, factory_id) VALUES ($1, $2)
             ON CONFLICT (mac) DO UPDATE SET factory_id = COALESCE(assembly_devices.factory_id, EXCLUDED.factory_id)`, [d.mac, fid]);
        }
      }
      const map = (await pool.query(
        'SELECT mac, table_id, name FROM assembly_devices WHERE factory_id = $1', [fid])).rows;
      res.json({ ok: true, mappings: map });
    } catch (e) { sendServerError(res, e); }
  });

  async function pushToMain() {
    const mainUrl = String(process.env.MAIN_SERVER_URL || '').trim().replace(/\/$/, '');
    const syncKey = String(process.env.SYNC_API_KEY || '').trim();
    if (!mainUrl || !syncKey) return;
    try {
      const r = await fetch(`${mainUrl}/api/sync/assembly-devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sync-key': syncKey },
        body: JSON.stringify({ factory_id: myFactory(), devices: ownRows() }),
        signal: AbortSignal.timeout(15000)
      });
      if (!r.ok) return;
      const j = await r.json();
      if (!j || !Array.isArray(j.mappings)) return;
      // MAIN's table list is the truth for this factory.
      await ensureSchema();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM assembly_devices');
        for (const m of j.mappings) {
          const mac = normMac(m.mac);
          if (!mac) continue;
          await client.query(
            'INSERT INTO assembly_devices (mac, factory_id, table_id, name, updated_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (mac) DO NOTHING',
            [mac, myFactory(), txt(m.table_id, 200), String(m.name || '').slice(0, 60), 'MAIN']);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }
    } catch (e) {
      if (!pushToMain.warned) { console.warn('[Scanners] push to MAIN failed:', e.message); pushToMain.warned = true; }
    }
  }

  // ---------------- MAIN: offline alerts ----------------
  async function recipients(fid) {
    const fixed = String(process.env.ASSEMBLY_DEVICE_ALERT_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (fixed.length) return fixed;
    const r = await pool.query(`
      SELECT username FROM users
       WHERE is_active IS NOT FALSE
         AND ( (permissions->'__apps'->>'packing') = 'true'
            OR (permissions->'app_access'->>'packing') = 'true'
            OR LOWER(COALESCE(role_code, '')) IN ('admin', 'superadmin') )
         AND ($1::int IS NULL OR factory_id IS NULL OR factory_id = $1 OR global_access IS TRUE)`, [fid || null]);
    return r.rows.map((x) => x.username);
  }

  let chatOk = null;
  async function chatDm(username, text) {
    if (chatOk === null) {
      const { rows: [r] } = await pool.query("SELECT to_regclass('public.chat_messages') IS NOT NULL AND to_regclass('public.chat_members') IS NOT NULL AS ok");
      chatOk = !!(r && r.ok);
    }
    if (!chatOk) return;
    const chatSync = require('../chat/chatSync');
    const MEMBER_ID = chatSync.deterministicIdSql('chat-member', '$1::uuid', 'LOWER($2::text)');
    const key = `jms-scanners|${String(username).toLowerCase()}`;
    let { rows: [c] } = await pool.query(
      `INSERT INTO chat_conversations (type, dm_key, title, created_by, last_message_at)
       VALUES ('direct', $1, $2, $2, NOW()) ON CONFLICT DO NOTHING RETURNING sync_id`, [key, SENDER]);
    if (!c) ({ rows: [c] } = await pool.query('SELECT sync_id FROM chat_conversations WHERE dm_key = $1 LIMIT 1', [key]));
    if (!c) return;
    for (const u of [username, SENDER]) {
      await pool.query(
        `INSERT INTO chat_members (sync_id, conversation_sync_id, username, role)
         VALUES (${MEMBER_ID}, $1, $2, 'member')
         ON CONFLICT (conversation_sync_id, (LOWER(username)))
         DO UPDATE SET left_at = NULL, updated_at = NOW() WHERE chat_members.left_at IS NOT NULL`, [c.sync_id, u]);
    }
    const { rows: [m] } = await pool.query(
      `INSERT INTO chat_messages (conversation_sync_id, sender, body, kind, meta)
       VALUES ($1, $2, $3, 'text', $4) RETURNING server_ts`,
      [c.sync_id, SENDER, text, JSON.stringify({ verified: true, bot: true })]);
    await pool.query('UPDATE chat_conversations SET last_message_at = $2 WHERE sync_id = $1', [c.sync_id, m.server_ts]);
  }

  async function tell(fid, title, text) {
    const users = [...new Set((await recipients(fid)).map((u) => String(u)))];
    for (const u of users) {
      await pool.query(
        `INSERT INTO notifications (target_user, type, title, message, link, is_read, created_by)
         VALUES ($1, 'packing', $2, $3, '/scanner_devices.html', FALSE, $4)`,
        [u, title, text.slice(0, 500), SENDER]).catch((e) => console.warn('[Scanners] bell:', e.message));
      await chatDm(u, `${title}\n${text}`).catch((e) => console.warn('[Scanners] chat:', e.message));
    }
    return users.length;
  }

  const label = (d) => `${d.code ? 'Table ' + d.code : 'Scanner ' + (d.mac || '?')}${d.station ? ' · ' + d.station : ''}${d.factory_name ? ' · ' + d.factory_name : ''}`;
  const mins = (s) => (s < 3600 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h');

  let watching = false;
  async function watch() {
    if (watching) return;
    watching = true;
    try {
      await ensureSchema();
      const alerted = new Map((await pool.query('SELECT mac, alerted_at FROM assembly_device_alerts')).rows.map((r) => [r.mac, r]));
      const win = alertWindow();
      const devices = await allDevices();
      // One message per factory server that stops reporting, not one per scanner.
      if (!LOCAL) {
        const names = new Map(devices.map((d) => [Number(d.factory_id), d.factory_name]));
        for (const [fid, snap] of remote) {
          const key = 'FACTORY:' + fid;
          const silent = Date.now() - snap.received_at;
          const n = snap.devices.length;
          const fname = names.get(Number(fid)) || `Factory ${fid}`;
          if (silent >= FACTORY_ALERT_MS && n && !alerted.has(key) && win.open && silent / 1000 <= win.sinceOpenS + FACTORY_ALERT_MS / 1000) {
            const ins = await pool.query('INSERT INTO assembly_device_alerts (mac) VALUES ($1) ON CONFLICT DO NOTHING RETURNING mac', [key]);
            if (ins.rowCount) await tell(fid, `Factory server not reporting: ${fname}`,
              `No scanner status from the factory server for ${mins(Math.round(silent / 1000))}. Its ${n} scanner(s) keep saving scans and send them when it is back. Check the factory server PC and its internet.`);
          } else if (silent < OFFLINE_MS && alerted.has(key)) {
            const del = await pool.query('DELETE FROM assembly_device_alerts WHERE mac = $1 RETURNING mac', [key]);
            if (del.rowCount && win.open) await tell(fid, `Factory server reporting again: ${fname}`, `Scanner status is coming in again (${n} scanner(s)).`);
          }
        }
      }
      for (const d of devices) {
        if (!d.mac || (!d.assigned && !d.table_id)) continue;   // unassigned test boards stay quiet
        // Outside hours: stay quiet. In hours: only outages that started after opening
        // (boards switched off overnight do not all alert at 9:00).
        if (d.alert && !alerted.has(d.mac) && win.open && (d.seen_ago_s ?? 1e9) <= win.sinceOpenS + ALERT_MS / 1000) {
          const ins = await pool.query('INSERT INTO assembly_device_alerts (mac) VALUES ($1) ON CONFLICT DO NOTHING RETURNING mac', [d.mac]);
          if (ins.rowCount) {
            await tell(d.factory_id, `Scanner OFFLINE: ${label(d)}`,
              `No signal for ${mins(d.seen_ago_s)} (${d.offline_reason || 'no heartbeat'}). Last IP ${d.ip || '-'}, Wi-Fi ${d.wifi || '-'}. Check power and Wi-Fi at the table.`);
          }
        } else if (d.online && alerted.has(d.mac) && !d.factory_silent) {
          const del = await pool.query('DELETE FROM assembly_device_alerts WHERE mac = $1 RETURNING mac', [d.mac]);
          if (del.rowCount && win.open) await tell(d.factory_id, `Scanner back ONLINE: ${label(d)}`,
            `Reporting again${d.queued_scans ? `, ${d.queued_scans} saved scans sent` : ''}. Signal ${d.rssi ?? '-'} dBm, firmware v${d.fw ?? '-'}.`);
        }
      }
    } catch (e) {
      console.warn('[Scanners] watch failed:', e.message);
    } finally { watching = false; }
  }

  if (process.env.NODE_ENV !== 'test') {
    if (LOCAL) setInterval(pushToMain, PUSH_EVERY_MS).unref();
    else setTimeout(() => setInterval(watch, WATCH_EVERY_MS).unref(), 2 * 60 * 1000).unref(); // let factories report first
  }

  return { touch, allDevices, pushToMain, watch, _live: live, _remote: remote };
};

module.exports.normMac = normMac;
module.exports.alertWindow = alertWindow;
