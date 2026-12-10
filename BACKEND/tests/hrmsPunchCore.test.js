'use strict';

const p = require('../src/modules/hrms/punchCore');

// Factory gate (roughly Dungra, Vapi)
const GATE = { id: 1, name: 'Unit 1 gate', lat: 20.3900, lng: 72.9300, radius_m: 150 };
// ~0.001 deg latitude = ~111 m
const north = (m) => GATE.lat + m / 111195;

describe('punch: distance and geofence', () => {
  test('distance in metres', () => {
    expect(p.distanceM(GATE.lat, GATE.lng, north(500), GATE.lng)).toBeGreaterThan(495);
    expect(p.distanceM(GATE.lat, GATE.lng, north(500), GATE.lng)).toBeLessThan(505);
    expect(p.distanceM(GATE.lat, GATE.lng, GATE.lat, GATE.lng)).toBe(0);
  });

  test('inside the circle', () => {
    const r = p.checkFix({ lat: north(100), lng: GATE.lng, accuracy: 15 }, [GATE]);
    expect(r).toMatchObject({ ok: true, inside: true, location: { id: 1 } });
  });

  test('just outside, but GPS error covers it', () => {
    const r = p.checkFix({ lat: north(180), lng: GATE.lng, accuracy: 40 }, [GATE]);
    expect(r.inside).toBe(true);
  });

  test('grace is capped', () => {
    const r = p.checkFix({ lat: north(260), lng: GATE.lng, accuracy: 95 }, [GATE], { accuracy_grace_m: 50 });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/110 m outside Unit 1 gate/);
  });

  test('far away refused, in km', () => {
    const r = p.checkFix({ lat: north(5000), lng: GATE.lng, accuracy: 10 }, [GATE]);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/4\.8 km outside/);
  });

  test('flag rule accepts outside punches for review', () => {
    const r = p.checkFix({ lat: north(5000), lng: GATE.lng, accuracy: 10 }, [GATE], { outside_rule: 'flag' });
    expect(r).toMatchObject({ ok: true, inside: false });
  });

  test('nearest of many locations', () => {
    const other = { id: 2, name: 'Unit 2', lat: north(3000), lng: GATE.lng, radius_m: 100 };
    expect(p.checkFix({ lat: north(3050), lng: GATE.lng, accuracy: 10 }, [GATE, other]).location.id).toBe(2);
  });

  test('bad accuracy, fake GPS, no location, no setup', () => {
    expect(p.checkFix({ lat: GATE.lat, lng: GATE.lng, accuracy: 300 }, [GATE]).reason).toMatch(/not accurate/);
    expect(p.checkFix({ lat: GATE.lat, lng: GATE.lng, accuracy: 5, mocked: true }, [GATE]).reason).toMatch(/fake-location/);
    expect(p.checkFix({ lat: null, lng: 1 }, [GATE]).ok).toBe(false);
    expect(p.checkFix({ lat: GATE.lat, lng: GATE.lng, accuracy: 5 }, []).reason).toMatch(/No work location/);
  });
});

describe('punch: selfie', () => {
  const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
  test('jpeg accepted', () => {
    expect(p.parseSelfie(jpeg)).toMatchObject({ type: 'image/jpeg' });
  });
  test('wrong signature or too big refused', () => {
    expect(p.parseSelfie('data:image/jpeg;base64,' + Buffer.from('hello').toString('base64'))).toBeNull();
    expect(p.parseSelfie(jpeg, 3)).toBeNull();
    expect(p.parseSelfie('data:text/html;base64,AAAA')).toBeNull();
  });
});

describe('punch: device data', () => {
  test('IST time to epoch', () => {
    expect(new Date(p.istToMs('2026-12-10 09:00:00')).toISOString()).toBe('2026-12-10T03:30:00.000Z');
    expect(p.istToMs('2026-13-10 09:00')).toBeNull();
    expect(p.istToMs('junk')).toBeNull();
  });

  test('ADMS ATTLOG lines', () => {
    const r = p.parseAttlog('101\t2026-12-10 08:58:12\t0\t1\t0\t0\n0102\t2026-12-10 09:01:00\t0\t15\n\nbad line\n');
    expect(r.punches).toHaveLength(2);
    expect(r.punches[1]).toMatchObject({ pin: '0102', verify: '15' });
    expect(r.bad).toBe(1);
  });

  test('ADMS handshake reply', () => {
    const t = p.admsOptions('CQZ7231');
    expect(t).toMatch(/^GET OPTION FROM: CQZ7231\n/);
    expect(t).toMatch(/TimeZone=5\.5/);
  });

  test('PIN normalised', () => {
    expect(p.normPin('000101')).toBe('101');
    expect(p.normPin(' PR-101 ')).toBe('pr-101');
  });

  test('serial check', () => {
    expect(p.validSerial('CQZ7231-A')).toBe(true);
    expect(p.validSerial('a b')).toBe(false);
    expect(p.validSerial('x')).toBe(false);
  });

  test('JSON push', () => {
    const r = p.parseJsonPunches({ punches: [{ pin: '101', time: '2026-12-10 09:00:00' }, { code: 'PR-1', ts: 1765337400000 }, { pin: '', time: 'x' }] });
    expect(r.punches).toHaveLength(2);
    expect(r.bad).toBe(1);
  });

  test('plausible time window', () => {
    const now = Date.UTC(2026, 11, 10);
    expect(p.plausibleTime(now - 86400000, now)).toBe(true);
    expect(p.plausibleTime(now + 3600000, now)).toBe(false);
    expect(p.plausibleTime(now - 90 * 86400000, now)).toBe(false);
  });
});
