'use strict';

const crypto = require('crypto');

/**
 * Compare a caller-supplied secret (sync key, device key, ...) with the expected one in
 * constant time, so response timing does not reveal how many leading characters matched.
 * A length mismatch returns false straight away (only the key's length can leak, not its
 * content); equal-length inputs go through crypto.timingSafeEqual.
 * Returns false when the expected key is empty: an unset key never authenticates.
 */
function safeKeyEqual(provided, expected) {
  const want = String(expected || '');
  if (!want) return false;
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(want, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = { safeKeyEqual };
