'use strict';

const crypto = require('crypto');

/**
 * Compare a caller-supplied secret (sync key, device key, ...) with the expected one in
 * constant time, so response timing does not reveal how many leading characters matched.
 * Both values are hashed first so inputs of different lengths still compare in fixed time.
 * Returns false when the expected key is empty: an unset key never authenticates.
 */
function safeKeyEqual(provided, expected) {
  const want = String(expected || '');
  if (!want) return false;
  if (typeof provided !== 'string' || !provided) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { safeKeyEqual };
