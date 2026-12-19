-- Passkey (WebAuthn / FIDO2) sign-in: an extra, opt-in way to log in. See
-- src/modules/passkeys/registerPasskeyRoutes.js. Password login is unchanged.
--
-- user_passkeys: one row per registered passkey. Only the PUBLIC key is stored; the
-- private key never leaves the user's phone / PC / security key.
-- webauthn_challenges: single-use challenges (5 minutes), consumed with DELETE ...
-- RETURNING, so a captured response cannot be replayed and any PM2 worker can finish
-- a ceremony another worker started.
--
-- Neither table is a sync table (they are not in services/sync.service.js SYNC_ALL):
-- passkeys are bound to the website's domain (MAIN, HTTPS). LOCAL factory servers run
-- plain HTTP on LAN IPs where browsers do not offer WebAuthn at all.
-- No foreign key to users: this migration can run before the legacy users schema
-- exists on a fresh database. Login joins users and requires an active account.
-- Additive only. Rollback: DROP TABLE user_passkeys, webauthn_challenges;

CREATE TABLE IF NOT EXISTS user_passkeys (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL,
  username      TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,          -- base64url
  public_key    BYTEA NOT NULL,                -- COSE public key
  counter       BIGINT NOT NULL DEFAULT 0,
  transports    TEXT[] NOT NULL DEFAULT '{}',
  user_handle   TEXT NOT NULL,                 -- base64url WebAuthn user.id (same for all of a user's passkeys)
  device_type   TEXT,                          -- singleDevice | multiDevice
  backed_up     BOOLEAN NOT NULL DEFAULT FALSE,
  aaguid        TEXT,
  name          TEXT NOT NULL DEFAULT 'Passkey',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_user_passkeys_user_id ON user_passkeys (user_id);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  challenge  TEXT PRIMARY KEY,                 -- base64url
  purpose    TEXT NOT NULL,                    -- 'register' | 'login'
  user_id    INTEGER,                          -- registration: the logged-in user
  user_handle TEXT,                            -- registration: the WebAuthn user.id offered
  username   TEXT,                             -- login: the username typed (optional)
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires_at ON webauthn_challenges (expires_at);
