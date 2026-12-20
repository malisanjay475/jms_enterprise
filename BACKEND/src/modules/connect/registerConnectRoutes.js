'use strict';

/**
 * JMS Connect routes (PUBLIC/connect.html; later the JMS Chat apps and the Windows app).
 *
 * The same handlers answer two paths:
 *    /api/connect/...       the website (JMS session)
 *    /api/chat/connect/...  the JMS Chat apps (chat session)
 * Everything runs on MAIN only: a factory LOCAL answers with the MAIN address.
 *
 * Rights (User Access Center): connect.host starts / schedules meetings (everyone by
 * default), connect.view_all sees every meeting in the session log (admins by default).
 * Joining needs no right: anyone signed in with the link, or for an "invited only"
 * meeting the host and the people invited.
 */

const crypto = require('crypto');
const core = require('./connectCore');
const accessEngine = require('../access/accessEngine');
const { sendServerError } = require('../../app/httpErrors');

const SENDER = 'JMS Connect';
const MAIN_URL = 'https://jmsocean.cloud';

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (m) => new HttpError(400, m);

function isLocal() {
  try { return require('../chat/chatSync').isLocal(); } catch (_) { return String(process.env.SERVER_TYPE || '').toUpperCase() === 'LOCAL'; }
}

function iceServers(username) {
  try { return require('../chat/chatCalls').iceServers(username); } catch (_) { return [{ urls: 'stun:stun.l.google.com:19302' }]; }
}

function istText(d) {
  if (!d) return '';
  const x = new Date(new Date(d).getTime() + 330 * 60000);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()];
  let h = x.getUTCHours();
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${x.getUTCDate()} ${mon}, ${h}:${String(x.getUTCMinutes()).padStart(2, '0')} ${ap}`;
}

// ---------------- invites: JMS bell + a JMS Chat message from "JMS Connect" ----------------
let chatOk = null;
async function hasChat(pool) {
  if (chatOk === null) {
    const { rows: [r] } = await pool.query("SELECT to_regclass('public.chat_messages') IS NOT NULL AND to_regclass('public.chat_members') IS NOT NULL AS ok");
    chatOk = !!(r && r.ok);
  }
  return chatOk;
}

async function chatDm(pool, username, text, code) {
  if (!(await hasChat(pool))) return;
  const chatSync = require('../chat/chatSync');
  const MEMBER_ID = chatSync.deterministicIdSql('chat-member', '$1::uuid', 'LOWER($2::text)');
  const key = `jms-connect|${core.lower(username)}`;
  let { rows: [c] } = await pool.query(
    `INSERT INTO chat_conversations (type, dm_key, title, created_by, last_message_at)
     VALUES ('direct', $1, $2, $2, NOW()) ON CONFLICT DO NOTHING RETURNING sync_id`, [key, SENDER]
  );
  if (!c) ({ rows: [c] } = await pool.query('SELECT sync_id FROM chat_conversations WHERE dm_key = $1 LIMIT 1', [key]));
  if (!c) return;
  for (const u of [username, SENDER]) {
    await pool.query(
      `INSERT INTO chat_members (sync_id, conversation_sync_id, username, role)
       VALUES (${MEMBER_ID}, $1, $2, 'member')
       ON CONFLICT (conversation_sync_id, (LOWER(username)))
       DO UPDATE SET left_at = NULL, updated_at = NOW() WHERE chat_members.left_at IS NOT NULL`,
      [c.sync_id, u]
    );
  }
  const { rows: [m] } = await pool.query(
    `INSERT INTO chat_messages (conversation_sync_id, sender, body, kind, meta)
     VALUES ($1, $2, $3, 'text', $4) RETURNING server_ts`,
    [c.sync_id, SENDER, text, JSON.stringify({ verified: true, bot: true, connect_code: code })]
  );
  await pool.query('UPDATE chat_conversations SET last_message_at = $2 WHERE sync_id = $1', [c.sync_id, m.server_ts]);
}

async function invite(pool, meeting, by, usernames) {
  const link = `${MAIN_URL}/connect.html?m=${meeting.code}`;
  const when = meeting.scheduled_for ? `on ${istText(meeting.scheduled_for)}` : 'now';
  const what = meeting.kind === 'share' ? 'to see their screen' : `to the meeting "${meeting.title}"`;
  const text = `${by} invited you ${what} ${when}.\nJoin: ${link}\nCode: ${meeting.code}`;
  const added = [];
  for (const u of usernames) {
    const { rows } = await pool.query(
      `INSERT INTO connect_invites (meeting_id, username, invited_by) VALUES ($1, $2, $3)
       ON CONFLICT (meeting_id, LOWER(username)) DO NOTHING RETURNING username`, [meeting.id, u, by]
    );
    if (!rows.length) continue;
    added.push(u);
    await pool.query(
      `INSERT INTO notifications (target_user, type, title, message, link, is_read, created_by)
       VALUES ($1, 'CONNECT', $2, $3, $4, FALSE, $5)`,
      [u, `JMS Connect · ${meeting.title}`.slice(0, 200), text.slice(0, 500), `/connect.html?m=${meeting.code}`, by]
    ).catch((err) => console.warn('[connect] bell:', err.message));
    await chatDm(pool, u, text, meeting.code).catch((err) => console.warn('[connect] chat:', err.message));
  }
  return added;
}

// ---------------- handlers ----------------
function registerConnectRoutes(app, pool) {
  const ready = () => core.ensureSchema(pool);

  function actorOf(req) {
    const a = req.auth;
    if (!a || !a.username) throw new HttpError(401, 'Please sign in again');
    const user = { username: a.username, role: a.role, permissions: a.permissions };
    return {
      username: a.username,
      canHost: accessEngine.hasRight(user, 'connect.host'),
      canViewAll: accessEngine.hasRight(user, 'connect.view_all')
    };
  }

  async function names(usernames) {
    const list = [...new Set(usernames.filter(Boolean).map(String))];
    const out = {};
    if (!list.length) return out;
    try {
      const m = await require('../chat/chatProfiles').lookup(pool, list);
      list.forEach((u) => { const p = m.get(u.toLowerCase()); if (p && p.display_name) out[u] = p.display_name; });
    } catch (_) { /* chat profiles not present */ }
    return out;
  }

  async function activeUsers(usernames) {
    if (!usernames.length) return [];
    const { rows } = await pool.query(
      `SELECT username FROM users WHERE LOWER(username) = ANY($1::text[]) AND COALESCE(is_active, TRUE)`,
      [usernames.map(core.lower)]
    );
    return rows.map((r) => r.username);
  }

  async function meetingOf(req, a) {
    const code = core.normCode(req.params.code);
    if (!code) throw new HttpError(404, 'Meeting not found. Check the code.');
    const { rows: [m] } = await pool.query('SELECT * FROM connect_meetings WHERE code = $1', [code]);
    if (!m) throw new HttpError(404, 'Meeting not found. Check the code.');
    if (!(await core.mayJoin(pool, m, a.username, a.canViewAll))) {
      throw new HttpError(403, 'This meeting is for invited people only. Ask the host to invite you.');
    }
    return m;
  }

  async function mustBeIn(m, a) {
    const { rows: [x] } = await pool.query(
      'SELECT 1 FROM connect_members WHERE meeting_id = $1 AND LOWER(username) = LOWER($2) AND left_at IS NULL', [m.id, a.username]
    );
    if (!x) throw new HttpError(409, m.closed_at ? 'This meeting has ended.' : 'You are not in this meeting.', { left: true, closed: !!m.closed_at });
  }

  const isHost = (m, a) => core.lower(m.host) === core.lower(a.username);

  function meetingView(m, extra = {}) {
    return {
      code: m.code, title: m.title, kind: m.kind, access: m.access, host: m.host,
      created_at: m.created_at, scheduled_for: m.scheduled_for, duration_min: m.duration_min,
      first_started_at: m.first_started_at, last_active_at: m.last_active_at,
      closed_at: m.closed_at, close_reason: m.close_reason, ...extra
    };
  }

  const H = {
    async me(a) {
      return { me: { username: a.username, can_host: a.canHost, can_view_all: a.canViewAll }, max: core.MAX_PEOPLE };
    },

    async people(a, q) {
      const s = core.clean(q.q, 60).toLowerCase();
      const { rows } = await pool.query(
        `SELECT username FROM users WHERE COALESCE(is_active, TRUE) AND LOWER(username) <> LOWER($1) ORDER BY LOWER(username) LIMIT 3000`,
        [a.username]
      );
      const n = await names(rows.map((r) => r.username));
      const all = rows.map((r) => ({ username: r.username, name: n[r.username] || r.username }));
      const hit = s ? all.filter((p) => p.username.toLowerCase().includes(s) || p.name.toLowerCase().includes(s)) : all;
      return { people: hit.slice(0, 40) };
    },

    async create(a, b) {
      if (!a.canHost) throw new HttpError(403, 'You do not have the right to start meetings. Ask an admin (User Access Center → JMS Connect).');
      const kind = b.kind === 'share' ? 'share' : 'meeting';
      const access = b.access === 'invited' ? 'invited' : 'jms';
      const title = core.clean(b.title, 120) || (kind === 'share' ? `${a.username}'s screen` : `${a.username}'s meeting`);
      let scheduled = null;
      if (b.scheduled_for) {
        const d = new Date(b.scheduled_for);
        if (Number.isNaN(d.getTime())) throw bad('Pick a valid date and time.');
        if (d.getTime() < Date.now() - 10 * 60000) throw bad('That time is already past.');
        if (d.getTime() > Date.now() + 180 * 86400000) throw bad('Schedule at most 6 months ahead.');
        scheduled = d.toISOString();
      }
      const duration = b.duration_min ? Math.min(600, Math.max(5, Number.parseInt(b.duration_min, 10) || 0)) || null : null;
      let m = null;
      for (let i = 0; i < 5 && !m; i++) {
        ({ rows: [m] } = await pool.query(
          `INSERT INTO connect_meetings (id, code, title, kind, access, host, scheduled_for, duration_min)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (code) DO NOTHING RETURNING *`,
          [crypto.randomUUID(), core.makeCode(), title, kind, access, a.username, scheduled, duration]
        ));
      }
      if (!m) throw new Error('could not make a meeting code');
      const wanted = Array.isArray(b.invite) ? b.invite.map((u) => core.clean(u, 80)).filter(Boolean).slice(0, 100) : [];
      const users = (await activeUsers(wanted)).filter((u) => core.lower(u) !== core.lower(a.username));
      const invited = users.length ? await invite(pool, m, a.username, users) : [];
      return { meeting: meetingView(m), invited };
    },

    async list(a) {
      await core.sweep(pool);
      const { rows } = await pool.query(
        `SELECT m.*,
                (SELECT COUNT(*)::int FROM connect_members x WHERE x.meeting_id = m.id AND x.left_at IS NULL) AS people_now
           FROM connect_meetings m
          WHERE m.closed_at IS NULL
            AND (LOWER(m.host) = LOWER($1)
                 OR EXISTS (SELECT 1 FROM connect_invites i WHERE i.meeting_id = m.id AND LOWER(i.username) = LOWER($1)))
            AND (m.scheduled_for IS NULL OR m.scheduled_for > NOW() - INTERVAL '1 day'
                 OR EXISTS (SELECT 1 FROM connect_members x WHERE x.meeting_id = m.id AND x.left_at IS NULL))
          ORDER BY (EXISTS (SELECT 1 FROM connect_members x WHERE x.meeting_id = m.id AND x.left_at IS NULL)) DESC,
                   COALESCE(m.scheduled_for, m.created_at) ASC
          LIMIT 100`, [a.username]
      );
      // instant meetings nobody used for a day drop off this list (the link still works)
      const keep = rows.filter((m) => m.people_now > 0 || m.scheduled_for
        || new Date(m.last_active_at || m.created_at).getTime() > Date.now() - 86400000);
      const n = await names(keep.map((m) => m.host));
      return { meetings: keep.map((m) => meetingView(m, { people_now: m.people_now, host_name: n[m.host] || m.host, is_host: isHost(m, a) })) };
    },

    async info(a, req) {
      const m = await meetingOf(req, a);
      const list = await core.participants(pool, m.id);
      const { rows: inv } = await pool.query('SELECT username FROM connect_invites WHERE meeting_id = $1 ORDER BY invited_at', [m.id]);
      const n = await names([m.host, ...list.map((p) => p.username), ...inv.map((r) => r.username)]);
      return {
        meeting: meetingView(m, { is_host: isHost(m, a), people_now: list.length, full: list.length >= core.MAX_PEOPLE }),
        participants: list.map((p) => ({ username: p.username, name: n[p.username] || p.username })),
        invited: isHost(m, a) ? inv.map((r) => ({ username: r.username, name: n[r.username] || r.username })) : undefined,
        names: n
      };
    },

    async addInvites(a, req) {
      const m = await meetingOf(req, a);
      if (!isHost(m, a)) throw new HttpError(403, 'Only the host can invite people.');
      if (m.closed_at) throw bad('This meeting has ended.');
      const wanted = Array.isArray(req.body.users) ? req.body.users.map((u) => core.clean(u, 80)).filter(Boolean).slice(0, 100) : [];
      const users = (await activeUsers(wanted)).filter((u) => core.lower(u) !== core.lower(a.username));
      return { invited: await invite(pool, m, a.username, users) };
    },

    async join(a, req) {
      const m = await meetingOf(req, a);
      if (m.closed_at) throw new HttpError(410, m.close_reason === 'cancelled' ? 'The host cancelled this meeting.' : 'This meeting has ended.');
      await core.sweep(pool);
      const b = req.body || {};
      const inNow = await core.participants(pool, m.id);
      const already = inNow.some((p) => core.lower(p.username) === core.lower(a.username));
      if (!already && inNow.length >= core.MAX_PEOPLE) throw new HttpError(409, `This meeting is full (${core.MAX_PEOPLE} people).`);
      const ua = core.clean(req.headers['user-agent'], 300);
      let logId = null;
      if (!already) {
        ({ rows: [{ id: logId }] } = await pool.query(
          'INSERT INTO connect_log (meeting_id, username, user_agent) VALUES ($1, $2, $3) RETURNING id', [m.id, a.username, ua]
        ));
      }
      // (re)join: a fresh joined_at tells the others to connect to me again
      const { rows: [mine] } = await pool.query(
        `INSERT INTO connect_members (meeting_id, username, mic, cam, log_id) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (meeting_id, LOWER(username)) DO UPDATE
           SET joined_at = CASE WHEN connect_members.left_at IS NULL THEN connect_members.joined_at ELSE NOW() END,
               left_at = NULL, seen_at = NOW(), mic = EXCLUDED.mic, cam = EXCLUDED.cam, sharing = FALSE, hand = FALSE,
               log_id = COALESCE(EXCLUDED.log_id, connect_members.log_id)
         RETURNING joined_at`, [m.id, a.username, b.mic === true, b.cam === true, logId]
      );
      const list = await core.participants(pool, m.id);
      await pool.query(
        `UPDATE connect_meetings SET first_started_at = COALESCE(first_started_at, NOW()), last_active_at = NOW(),
                peak = GREATEST(peak, $2) WHERE id = $1`, [m.id, list.length]
      );
      const { rows: [last] } = await pool.query('SELECT COALESCE(MAX(seq), 0) AS seq FROM connect_signals WHERE meeting_id = $1', [m.id]);
      const n = await names([m.host, ...list.map((p) => p.username)]);
      return {
        meeting: meetingView(m, { is_host: isHost(m, a) }),
        me: { username: a.username, joined_at: mine.joined_at },
        participants: list, names: n, ice: iceServers(a.username), max: core.MAX_PEOPLE,
        // signals older than this join belong to an earlier visit
        seq: Number(last.seq)
      };
    },

    async signal(a, req) {
      const m = await meetingOf(req, a);
      await mustBeIn(m, a);
      const b = req.body || {};
      const kind = String(b.kind || '');
      const to = core.clean(b.to, 80);
      const data = typeof b.data === 'string' ? b.data : JSON.stringify(b.data == null ? null : b.data);
      if (!['offer', 'answer', 'ice'].includes(kind) || !to) throw bad('Bad signal.');
      if (data.length > core.MAX_SIGNAL) throw new HttpError(413, 'Signal too big.');
      const { rows: [s] } = await pool.query(
        'INSERT INTO connect_signals (meeting_id, from_user, to_user, kind, data) VALUES ($1, $2, $3, $4, $5) RETURNING seq',
        [m.id, a.username, to, kind, data]
      );
      return { seq: Number(s.seq) };
    },

    async poll(a, req) {
      const m = await meetingOf(req, a);
      if (!m.closed_at) {
        await pool.query('UPDATE connect_members SET seen_at = NOW() WHERE meeting_id = $1 AND LOWER(username) = LOWER($2) AND left_at IS NULL', [m.id, a.username]);
        await core.sweep(pool);
      }
      const { rows: [me] } = await pool.query(
        'SELECT left_at FROM connect_members WHERE meeting_id = $1 AND LOWER(username) = LOWER($2)', [m.id, a.username]
      );
      const after = Number.parseInt(String(req.query.after || '0'), 10) || 0;
      const chatAfter = Number.parseInt(String(req.query.chat_after || '0'), 10) || 0;
      const { rows: signals } = await pool.query(
        `SELECT seq, from_user, kind, data FROM connect_signals
          WHERE meeting_id = $1 AND LOWER(to_user) = LOWER($2) AND seq > $3 ORDER BY seq LIMIT 200`,
        [m.id, a.username, after]
      );
      const { rows: chat } = await pool.query(
        `SELECT id, username, body, created_at FROM connect_messages
          WHERE meeting_id = $1 AND id > $2 ORDER BY id LIMIT 200`, [m.id, chatAfter]
      );
      await pool.query('UPDATE connect_meetings SET last_active_at = NOW() WHERE id = $1 AND closed_at IS NULL', [m.id]);
      const list = await core.participants(pool, m.id);
      return {
        status: m.closed_at ? 'ended' : (me && !me.left_at ? 'live' : 'out'),
        participants: list,
        signals: signals.map((s) => ({ seq: Number(s.seq), from: s.from_user, kind: s.kind, data: s.data })),
        chat: chat.map((c) => ({ id: Number(c.id), username: c.username, body: c.body, at: c.created_at }))
      };
    },

    async state(a, req) {
      const m = await meetingOf(req, a);
      await mustBeIn(m, a);
      const b = req.body || {};
      const sets = [];
      const vals = [m.id, a.username];
      for (const k of ['mic', 'cam', 'sharing', 'hand']) {
        if (typeof b[k] === 'boolean') { vals.push(b[k]); sets.push(`${k} = $${vals.length}`); }
      }
      if (!sets.length) return {};
      const { rows: [r] } = await pool.query(
        `UPDATE connect_members SET ${sets.join(', ')}, seen_at = NOW()
          WHERE meeting_id = $1 AND LOWER(username) = LOWER($2) AND left_at IS NULL RETURNING log_id`, vals
      );
      if (b.sharing === true && r && r.log_id) await pool.query('UPDATE connect_log SET shared_screen = TRUE WHERE id = $1', [r.log_id]);
      return {};
    },

    async chat(a, req) {
      const m = await meetingOf(req, a);
      await mustBeIn(m, a);
      const body = String((req.body || {}).body || '').replace(/\r/g, '').trim().slice(0, core.MAX_CHAT);
      if (!body) throw bad('Type a message.');
      const { rows: [c] } = await pool.query(
        'INSERT INTO connect_messages (meeting_id, username, body) VALUES ($1, $2, $3) RETURNING id', [m.id, a.username, body]
      );
      return { id: Number(c.id) };
    },

    async leave(a, req) {
      const m = await meetingOf(req, a);
      await core.takeOut(pool, m.id, a.username);
      return {};
    },

    async remove(a, req) {
      const m = await meetingOf(req, a);
      if (!isHost(m, a)) throw new HttpError(403, 'Only the host can remove people.');
      const who = core.clean((req.body || {}).username, 80);
      if (!who || core.lower(who) === core.lower(a.username)) throw bad('Pick someone to remove.');
      await core.takeOut(pool, m.id, who);
      return {};
    },

    // Host: end for everyone (meeting started) or cancel (scheduled, not started).
    async end(a, req) {
      const m = await meetingOf(req, a);
      if (!isHost(m, a)) throw new HttpError(403, 'Only the host can end the meeting for everyone.');
      if (m.closed_at) return {};
      const reason = m.first_started_at ? 'ended' : 'cancelled';
      await pool.query(`UPDATE connect_meetings SET closed_at = NOW(), closed_by = $2, close_reason = $3 WHERE id = $1`, [m.id, a.username, reason]);
      const list = await core.participants(pool, m.id);
      for (const p of list) await core.takeOut(pool, m.id, p.username);
      return { reason };
    },

    // Session log: my meetings (hosted or joined); everyone's with connect.view_all.
    async history(a, q) {
      const all = q.all === '1' && a.canViewAll;
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q.from || '')) ? q.from : null;
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q.to || '')) ? q.to : null;
      const params = [a.username];
      let where = all ? 'TRUE' : `(LOWER(m.host) = LOWER($1) OR EXISTS (SELECT 1 FROM connect_log z WHERE z.meeting_id = m.id AND LOWER(z.username) = LOWER($1)))`;
      if (from) { params.push(from); where += ` AND m.first_started_at >= ($${params.length}::date - INTERVAL '330 minutes')`; }
      if (to) { params.push(to); where += ` AND m.first_started_at < ($${params.length}::date + INTERVAL '1 day' - INTERVAL '330 minutes')`; }
      const { rows: meetings } = await pool.query(
        `SELECT m.* FROM connect_meetings m WHERE m.first_started_at IS NOT NULL AND ${where}
          ORDER BY m.first_started_at DESC LIMIT 200`, params
      );
      const ids = meetings.map((m) => m.id);
      const { rows: logs } = ids.length ? await pool.query(
        `SELECT meeting_id, username, joined_at, left_at, shared_screen FROM connect_log
          WHERE meeting_id = ANY($1::uuid[]) ORDER BY joined_at`, [ids]
      ) : { rows: [] };
      const n = await names([...meetings.map((m) => m.host), ...logs.map((l) => l.username)]);
      const byMeeting = new Map();
      for (const l of logs) {
        if (!byMeeting.has(l.meeting_id)) byMeeting.set(l.meeting_id, []);
        byMeeting.get(l.meeting_id).push({
          username: l.username, name: n[l.username] || l.username, joined_at: l.joined_at, left_at: l.left_at,
          seconds: Math.max(0, Math.round(((l.left_at ? new Date(l.left_at) : new Date()) - new Date(l.joined_at)) / 1000)),
          shared_screen: l.shared_screen
        });
      }
      return {
        all,
        meetings: meetings.map((m) => {
          const joins = byMeeting.get(m.id) || [];
          const end = joins.reduce((t, j) => Math.max(t, j.left_at ? new Date(j.left_at).getTime() : Date.now()), 0);
          return meetingView(m, {
            host_name: n[m.host] || m.host, joins,
            people: new Set(joins.map((j) => core.lower(j.username))).size,
            seconds: end ? Math.max(0, Math.round((end - new Date(m.first_started_at).getTime()) / 1000)) : 0
          });
        })
      };
    }
  };

  function wrap(fn) {
    return async (req, res) => {
      try {
        if (isLocal()) {
          return res.status(400).json({ ok: false, local: true, main_url: MAIN_URL,
            error: 'JMS Connect works on the main JMS server. Open it on jmsocean.cloud.' });
        }
        const a = actorOf(req);
        await ready();
        const out = await fn(a, req);
        res.json({ ok: true, ...out });
      } catch (err) {
        if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message, ...(err.extra || {}) });
        sendServerError(res, err);
      }
    };
  }

  for (const base of ['/api/connect', '/api/chat/connect']) {
    app.get(`${base}/me`, wrap((a) => H.me(a)));
    app.get(`${base}/people`, wrap((a, req) => H.people(a, req.query || {})));
    app.get(`${base}/meetings`, wrap((a) => H.list(a)));
    app.post(`${base}/meetings`, wrap((a, req) => H.create(a, req.body || {})));
    app.get(`${base}/history`, wrap((a, req) => H.history(a, req.query || {})));
    app.get(`${base}/meetings/:code`, wrap((a, req) => H.info(a, req)));
    app.post(`${base}/meetings/:code/invite`, wrap((a, req) => H.addInvites(a, req)));
    app.post(`${base}/meetings/:code/join`, wrap((a, req) => H.join(a, req)));
    app.post(`${base}/meetings/:code/signal`, wrap((a, req) => H.signal(a, req)));
    app.get(`${base}/meetings/:code/poll`, wrap((a, req) => H.poll(a, req)));
    app.post(`${base}/meetings/:code/state`, wrap((a, req) => H.state(a, req)));
    app.post(`${base}/meetings/:code/chat`, wrap((a, req) => H.chat(a, req)));
    app.post(`${base}/meetings/:code/leave`, wrap((a, req) => H.leave(a, req)));
    app.post(`${base}/meetings/:code/remove`, wrap((a, req) => H.remove(a, req)));
    app.post(`${base}/meetings/:code/end`, wrap((a, req) => H.end(a, req)));
  }

  if (!isLocal()) {
    let ok = false;
    ready().then(() => { ok = true; }).catch((err) => console.warn('[connect] schema:', err.message));
    const cleanup = setInterval(() => {
      if (!ok) return;
      pool.query(`DELETE FROM connect_signals WHERE created_at < NOW() - INTERVAL '1 day'`).catch(() => {});
      core.sweep(pool).catch(() => {});
    }, 60 * 1000);
    if (cleanup.unref) cleanup.unref();
  }
}

module.exports = { registerConnectRoutes };
