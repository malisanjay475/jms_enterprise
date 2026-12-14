'use strict';

// Logs every request that took longer than SLOW_REQUEST_MS (default 3000 ms) as one
// console line: "[slow] 4321ms GET /api/dpr/summary-matrix?... 200 (worker 0)".
// The access log (morgan "combined") has no response time, so until now there was no
// way to tell which page/API is slow on a given server without a profiler. Docker/PM2
// capture console output, so `docker logs <app> | grep "\[slow\]"` lists the offenders.
//
// Long-lived streams (Server-Sent Events) are skipped: they stay open by design.
// SLOW_REQUEST_MS=0 turns the log off.

const DEFAULT_SLOW_MS = 3000;

function readThreshold(env = process.env) {
  const raw = env.SLOW_REQUEST_MS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_SLOW_MS;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_SLOW_MS;
}

function createSlowRequestLogger({ thresholdMs = readThreshold(), log = console.warn } = {}) {
  const worker = process.env.NODE_APP_INSTANCE !== undefined ? ` (worker ${process.env.NODE_APP_INSTANCE})` : '';
  return function slowRequestLogger(req, res, next) {
    if (!thresholdMs) return next();
    const start = process.hrtime.bigint();
    res.once('finish', () => {
      const ms = Number((process.hrtime.bigint() - start) / 1000000n);
      if (ms < thresholdMs) return;
      const type = String(res.getHeader('Content-Type') || '');
      if (type.includes('text/event-stream')) return;
      const url = String(req.originalUrl || req.url || '').slice(0, 300);
      log(`[slow] ${ms}ms ${req.method} ${url} ${res.statusCode}${worker}`);
    });
    next();
  };
}

module.exports = { createSlowRequestLogger, readThreshold, DEFAULT_SLOW_MS };
