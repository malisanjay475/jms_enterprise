'use strict';

// Where passkeys (WebAuthn) work, and for which site.
//
// A passkey is bound to a "relying party ID" (the site's domain) and the browser only
// offers WebAuthn on a secure page (HTTPS, or http://localhost). So:
//   - MAIN (https://<domain>): set WEBAUTHN_RP_ID=<domain> and
//     WEBAUTHN_ORIGINS=https://<domain>[,https://other-allowed-origin]. Without them the
//     server uses the request's host and logs a warning once.
//   - LOCAL factory servers on http://<LAN IP>: WebAuthn cannot work there (no HTTPS, and
//     an IP address is never a valid RP ID). /api/passkey-login/status answers
//     enabled:false and the login page keeps the button hidden.
// PASSKEYS_ENABLED=0 turns the feature off everywhere (rollback switch).

const net = require('net');
const { URL } = require('url');

const OFF_VALUES = new Set(['0', 'false', 'off', 'no']);
const DEFAULT_RP_NAME = 'JMS OCEAN';

let warnedDerived = false;
let lib; // undefined = not tried yet, null = not installed

/** @simplewebauthn/server, loaded on first use so a server without it still boots. */
function loadWebAuthnLib() {
  if (lib === undefined) {
    try {
      lib = require('@simplewebauthn/server');
    } catch (err) {
      lib = null;
      console.warn(
        '[Passkeys] @simplewebauthn/server is not installed; passkey sign-in is off:',
        err.message
      );
    }
  }
  return lib;
}

function normalizeOrigin(value) {
  try {
    const u = new URL(String(value).trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function parseOrigins(raw) {
  return String(raw || '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);
}

function requestHostname(req) {
  return String(req.hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
}

/** { rpId, rpName, origins, derived } for this request. */
function resolveRelyingParty(req, env = process.env) {
  const rpName = String(env.WEBAUTHN_RP_NAME || '').trim() || DEFAULT_RP_NAME;
  const configuredId = String(env.WEBAUTHN_RP_ID || '')
    .trim()
    .toLowerCase();
  const configuredOrigins = parseOrigins(env.WEBAUTHN_ORIGINS);

  if (configuredId) {
    return {
      rpId: configuredId,
      rpName,
      origins: configuredOrigins.length ? configuredOrigins : [`https://${configuredId}`],
      derived: false,
    };
  }

  // Derived from the request. req.protocol / req.host honour X-Forwarded-* only when
  // `trust proxy` is set (createApp: MAIN trusts one hop, LOCAL none).
  const rpId = requestHostname(req);
  const origin = normalizeOrigin(`${req.protocol}://${req.host}`);
  if (!warnedDerived) {
    warnedDerived = true;
    console.warn(
      `[Passkeys] WEBAUTHN_RP_ID is not set; using the request host "${rpId}". Set WEBAUTHN_RP_ID and WEBAUTHN_ORIGINS on MAIN.`
    );
  }
  return {
    rpId,
    rpName,
    origins: configuredOrigins.length ? configuredOrigins : origin ? [origin] : [],
    derived: true,
  };
}

function isLocalhost(host) {
  return host === 'localhost' || host.endsWith('.localhost');
}

/**
 * Can this request use passkeys? { enabled: true, rp } or { enabled: false, reason }.
 * reason: disabled | unavailable | ip-host | insecure | host-mismatch
 */
function passkeyAvailability(req, env = process.env) {
  if (
    OFF_VALUES.has(
      String(env.PASSKEYS_ENABLED || '')
        .trim()
        .toLowerCase()
    )
  ) {
    return { enabled: false, reason: 'disabled' };
  }
  if (!loadWebAuthnLib()) return { enabled: false, reason: 'unavailable' };

  const host = requestHostname(req);
  if (!host || net.isIP(host)) return { enabled: false, reason: 'ip-host' };

  const rp = resolveRelyingParty(req, env);
  if (!rp.rpId || net.isIP(rp.rpId) || !rp.origins.length)
    return { enabled: false, reason: 'ip-host' };
  // The page's host must be the RP ID or a subdomain of it, or the browser refuses.
  if (host !== rp.rpId && !host.endsWith(`.${rp.rpId}`))
    return { enabled: false, reason: 'host-mismatch' };
  if (req.protocol !== 'https' && !isLocalhost(host)) return { enabled: false, reason: 'insecure' };

  return { enabled: true, rp };
}

module.exports = {
  loadWebAuthnLib,
  resolveRelyingParty,
  passkeyAvailability,
  parseOrigins,
  __test: {
    reset() {
      warnedDerived = false;
      lib = undefined;
    },
  },
};
