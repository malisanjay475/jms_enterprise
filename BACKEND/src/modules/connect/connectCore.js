'use strict';

// JMS Connect, phase 1: meetings and screen share in the browser (MAIN only).
//
// A meeting has a Meet-style code (abc-defg-hij) and a link /connect.html?m=<code>.
// Up to MAX_PEOPLE people; audio, camera and screen go over a WebRTC mesh (every
// browser talks to every other one), through the coturn relay of JMS Chat calls when
// a direct path fails. Signals (offer / answer / ICE) are addressed to one person and
// picked up by polling .../poll, which also returns who is in, their mic / camera /
// screen / hand state and the meeting chat, and keeps me "seen". Someone not seen for
// STALE_SECONDS is taken out.
//
// Who offers: in each pair, the one who joined LATER (same time: the larger username),
// exactly like JMS Chat group calls. A rejoin gets a new joined_at, so both sides start
// that connection again.
//
// The meeting stays open while its link is in use; it closes when the host ends it for
// everyone, cancels it, or after CLOSE_AFTER_DAYS without use. connect_log keeps one row
// per join (who, when, how long): that is the session log.

const crypto = require('crypto');

const MAX_PEOPLE = 8;
const STALE_SECONDS = 25;
const MAX_SIGNAL = 16 * 1024;
const MAX_CHAT = 1000;
const CLOSE_AFTER_DAYS = 30;
const CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const LETTERS = 'abcdefghijkmnopqrstuvwxyz'; // no "l" (looks like 1 / I)

const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
const clean = (s, max = 200) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function makeCode() {
  const pick = (n) => Array.from(crypto.randomBytes(n), (b) => LETTERS[b % LETTERS.length]).join('');
  return `${pick(3)}-${pick(4)}-${pick(3)}`;
}

/** "abc defg hij", "ABC-DEFG-HIJ", a full link ... -> "abc-defg-hij" (or '' if not a code). */
function normCode(v) {
  let s = String(v == null ? '' : v).trim();
  const m = s.match(/[?&]m=([A-Za-z-\s]+)/);
  if (m) s = m[1];
  s = s.toLowerCase().replace(/[^a-z]/g, '');
  if (s.length !== 10) return '';
  const code = `${s.slice(0, 3)}-${s.slice(3, 7)}-${s.slice(7)}`;
  return CODE_RE.test(code) ? code : '';
}

let schemaReady = null;
function ensureSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(`
      -- one multi-statement query runs as one transaction: the lock ends with it
      SELECT pg_advisory_xact_lock(hashtext('jms_connect_schema'));
      CREATE TABLE IF NOT EXISTS connect_meetings (
        id UUID PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'meeting',
        access TEXT NOT NULL DEFAULT 'jms',
        host TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        scheduled_for TIMESTAMPTZ,
        duration_min INT,
        first_started_at TIMESTAMPTZ,
        last_active_at TIMESTAMPTZ,
        peak INT NOT NULL DEFAULT 0,
        closed_at TIMESTAMPTZ,
        closed_by TEXT,
        close_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_connect_meetings_host ON connect_meetings (LOWER(host), created_at DESC);
      CREATE TABLE IF NOT EXISTS connect_invites (
        meeting_id UUID NOT NULL,
        username TEXT NOT NULL,
        invited_by TEXT NOT NULL,
        invited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_invites ON connect_invites (meeting_id, LOWER(username));
      CREATE INDEX IF NOT EXISTS idx_connect_invites_user ON connect_invites (LOWER(username));
      CREATE TABLE IF NOT EXISTS connect_members (
        meeting_id UUID NOT NULL,
        username TEXT NOT NULL,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        left_at TIMESTAMPTZ,
        mic BOOLEAN NOT NULL DEFAULT FALSE,
        cam BOOLEAN NOT NULL DEFAULT FALSE,
        sharing BOOLEAN NOT NULL DEFAULT FALSE,
        hand BOOLEAN NOT NULL DEFAULT FALSE,
        log_id BIGINT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_connect_members ON connect_members (meeting_id, LOWER(username));
      CREATE TABLE IF NOT EXISTS connect_log (
        id BIGSERIAL PRIMARY KEY,
        meeting_id UUID NOT NULL,
        username TEXT NOT NULL,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        left_at TIMESTAMPTZ,
        shared_screen BOOLEAN NOT NULL DEFAULT FALSE,
        user_agent TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_connect_log_meeting ON connect_log (meeting_id, joined_at);
      CREATE INDEX IF NOT EXISTS idx_connect_log_user ON connect_log (LOWER(username), joined_at DESC);
      CREATE TABLE IF NOT EXISTS connect_signals (
        seq BIGSERIAL PRIMARY KEY,
        meeting_id UUID NOT NULL,
        from_user TEXT NOT NULL,
        to_user TEXT NOT NULL,
        kind TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_connect_signals_to ON connect_signals (meeting_id, LOWER(to_user), seq);
      CREATE TABLE IF NOT EXISTS connect_messages (
        id BIGSERIAL PRIMARY KEY,
        meeting_id UUID NOT NULL,
        username TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_connect_messages_meeting ON connect_messages (meeting_id, id);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

/** People in the meeting now, in join order (the order every browser uses). */
async function participants(pool, meetingId) {
  const { rows } = await pool.query(
    `SELECT username, joined_at, mic, cam, sharing, hand FROM connect_members
      WHERE meeting_id = $1 AND left_at IS NULL ORDER BY joined_at, LOWER(username)`, [meetingId]
  );
  return rows;
}

/** Take out people not seen lately (closes their log row); close long-unused meetings. */
async function sweep(pool) {
  await pool.query(
    `WITH gone AS (
       UPDATE connect_members SET left_at = NOW(), sharing = FALSE, hand = FALSE
        WHERE left_at IS NULL AND seen_at < NOW() - make_interval(secs => $1)
        RETURNING log_id, seen_at)
     UPDATE connect_log l SET left_at = g.seen_at FROM gone g WHERE l.id = g.log_id AND l.left_at IS NULL`,
    [STALE_SECONDS]
  );
  await pool.query(
    `UPDATE connect_meetings m SET closed_at = NOW(), close_reason = 'unused'
      WHERE closed_at IS NULL
        AND GREATEST(m.created_at, COALESCE(m.scheduled_for, m.created_at), COALESCE(m.last_active_at, m.created_at))
            < NOW() - make_interval(days => $1)
        AND NOT EXISTS (SELECT 1 FROM connect_members x WHERE x.meeting_id = m.id AND x.left_at IS NULL)`,
    [CLOSE_AFTER_DAYS]
  );
}

/** Take one person out (leave / removed / host ended). */
async function takeOut(pool, meetingId, username) {
  const { rows } = await pool.query(
    `UPDATE connect_members SET left_at = NOW(), sharing = FALSE, hand = FALSE
      WHERE meeting_id = $1 AND LOWER(username) = LOWER($2) AND left_at IS NULL RETURNING log_id`,
    [meetingId, username]
  );
  for (const r of rows) {
    if (r.log_id) await pool.query('UPDATE connect_log SET left_at = NOW() WHERE id = $1 AND left_at IS NULL', [r.log_id]);
  }
  return rows.length > 0;
}

async function isInvited(pool, meetingId, username) {
  const { rows } = await pool.query(
    'SELECT 1 FROM connect_invites WHERE meeting_id = $1 AND LOWER(username) = LOWER($2)', [meetingId, username]
  );
  return rows.length > 0;
}

/** May this person open / join the meeting? */
async function mayJoin(pool, meeting, username, canViewAll) {
  if (lower(meeting.host) === lower(username)) return true;
  if (meeting.access !== 'invited') return true; // anyone signed in to JMS with the link
  if (await isInvited(pool, meeting.id, username)) return true;
  return Boolean(canViewAll);
}

module.exports = {
  MAX_PEOPLE, STALE_SECONDS, MAX_SIGNAL, MAX_CHAT, CLOSE_AFTER_DAYS, CODE_RE,
  lower, clean, makeCode, normCode, ensureSchema, participants, sweep, takeOut, isInvited, mayJoin
};
