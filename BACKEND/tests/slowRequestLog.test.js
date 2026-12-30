'use strict';

const { EventEmitter } = require('events');
const { createSlowRequestLogger, readThreshold, DEFAULT_SLOW_MS } = require('../src/app/slowRequestLog');

function fakeRes(contentType) {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.getHeader = (name) => (String(name).toLowerCase() === 'content-type' ? contentType : undefined);
  return res;
}

function run(mw, { contentType = 'application/json', elapsedMs = 0, url = '/api/x?y=1' } = {}) {
  const req = { method: 'GET', originalUrl: url };
  const res = fakeRes(contentType);
  const realHr = process.hrtime.bigint;
  let now = 0n;
  process.hrtime.bigint = () => now;
  try {
    let nexted = false;
    mw(req, res, () => { nexted = true; });
    now = BigInt(elapsedMs) * 1000000n;
    res.emit('finish');
    return nexted;
  } finally {
    process.hrtime.bigint = realHr;
  }
}

describe('slow request log', () => {
  it('logs a request at or over the threshold', () => {
    const lines = [];
    const mw = createSlowRequestLogger({ thresholdMs: 1000, log: (l) => lines.push(l) });
    expect(run(mw, { elapsedMs: 1500 })).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[slow\] 1500ms GET \/api\/x\?y=1 200/);
  });

  it('stays quiet for fast requests and for event streams', () => {
    const lines = [];
    const mw = createSlowRequestLogger({ thresholdMs: 1000, log: (l) => lines.push(l) });
    run(mw, { elapsedMs: 999 });
    run(mw, { elapsedMs: 60000, contentType: 'text/event-stream' });
    expect(lines).toEqual([]);
  });

  it('threshold 0 turns it off', () => {
    const lines = [];
    const mw = createSlowRequestLogger({ thresholdMs: 0, log: (l) => lines.push(l) });
    expect(run(mw, { elapsedMs: 99999 })).toBe(true);
    expect(lines).toEqual([]);
  });

  it('reads SLOW_REQUEST_MS with a safe default', () => {
    expect(readThreshold({})).toBe(DEFAULT_SLOW_MS);
    expect(readThreshold({ SLOW_REQUEST_MS: '500' })).toBe(500);
    expect(readThreshold({ SLOW_REQUEST_MS: '0' })).toBe(0);
    expect(readThreshold({ SLOW_REQUEST_MS: 'abc' })).toBe(DEFAULT_SLOW_MS);
  });
});
