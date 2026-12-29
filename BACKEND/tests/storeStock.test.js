'use strict';

const core = require('../src/modules/store/storeCore');
const imp = require('../src/modules/store/storeImport');
const { findGuard } = require('../src/app/routeGuards');
const { RIGHTS } = require('../src/modules/access/rightsRegistry');

const HEAD = ['SrNO', 'BOMItemCode', 'BOMItemName', 'BOMType', 'BOMQuantity', 'RMItemType', 'RMItemCode', 'RMItemName/Process', 'RMItemUOM', 'RMItemQuantity', 'BF', 'BS', 'Weight',
  'Length', 'Width', 'Height', 'Size Unit (if written)', 'Specification ', 'Vendor 1 (Primary)', 'Vendor 2 (Backup)', 'Monthly RM Boxes'];
const row = (o) => HEAD.map((h) => (o[h] === undefined ? null : o[h]));
const box = (o) => row({ BOMItemCode: '0015', BOMItemName: 'Mug', BOMType: 'General Trade', BOMQuantity: 432, RMItemType: 'Corrugated Boxes', RMItemCode: 'PM-1',
  'RMItemName/Process': 'CORRUGATED 7 PLY OUTER BOX - 30X21X23', RMItemUOM: 'pcs', RMItemQuantity: 1, Weight: 3.2, Length: 30, Width: 21, Height: 23, 'Monthly RM Boxes': 10, ...o });

describe('Corrugated Master Excel', () => {
  test('one item per code, products listed and the monthly need added up', () => {
    const { items } = imp.readRows([HEAD, box({}), box({ BOMItemCode: '0016', 'Monthly RM Boxes': 2.5, 'Vendor 1 (Primary)': 'APS' }), box({ RMItemCode: 'pm-2 ' })]);
    expect(items.map((x) => x.item_code)).toEqual(['PM-1', 'PM-2']);
    expect(items[0]).toMatchObject({ monthly_qty: 12.5, vendor1: 'APS', box_type: 'Outer', ply: 7, size_unit: 'inch' });
    expect(items[0].products).toHaveLength(2);
  });
  test('the same row twice counts once, TOTAL and empty rows are left out', () => {
    const r = imp.readRows([HEAD, box({}), box({}), row({ 'RMItemName/Process': 'TOTAL (ALL PARTIES)' }), row({})]);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].monthly_qty).toBe(10);
  });
  test('sizes over 70 are millimetres even when the unit is blank', () => {
    expect(imp.unitOf(null, [935, 645, 530])).toBe('mm');
    expect(imp.unitOf(null, [52, 50, null])).toBe('inch');
    expect(imp.unitOf('mm', [30, 20, 10])).toBe('mm');
  });
  test('another Excel is refused', () => {
    expect(() => imp.readRows([['a', 'b'], [1, 2]])).toThrow(/Corrugated Master/);
  });
  test('items without a code get a temporary one, and keep it on the next upload', () => {
    const { items } = imp.readRows([HEAD, box({ RMItemCode: null }), box({ RMItemCode: null, BOMItemCode: '9' })]);
    const p = imp.plan(items, []);
    expect(p.add).toHaveLength(1);
    expect(p.add[0]).toMatchObject({ item_code: 'STK-0001', temp_code: true });
    const saved = { ...p.add[0], id: 1, alt_codes: [] };
    expect(imp.plan(items, [saved])).toMatchObject({ add: [], update: [], same: 1 });
    // later the sheet has the real code: same item, no second one
    const later = imp.plan(imp.readRows([HEAD, box({ RMItemCode: 'PM-77' }), box({ RMItemCode: 'PM-77', BOMItemCode: '9' })]).items, [saved]);
    expect(later).toMatchObject({ add: [], coded: 1 });
    expect(later.update[0].newCode).toBe('PM-77');
  });
  test('numbers from the database (text, other key order) do not look like a change', () => {
    const { items } = imp.readRows([HEAD, box({})]);
    const p = items[0].products[0];
    const old = { ...items[0], id: 5, alt_codes: [], weight_kg: '3.200', monthly_qty: '10', products: [{ monthly: p.monthly, per: p.per, pack: p.pack, customer: p.customer, name: p.name, code: p.code }] };
    expect(imp.plan(items, [old]).same).toBe(1);
    expect(imp.plan(items, [{ ...old, vendor1: 'X' }]).update[0].fields).toEqual(['vendor1']);
  });
});

describe('entries', () => {
  test('quantity', () => {
    expect(core.readQty('1,250')).toBe(1250);
    expect(core.readQty('0', { zero: true })).toBe(0);
    ['', '-5', '0', 'abc', '1e9', '1.2345'].forEach((v) => expect(() => core.readQty(v)).toThrow());
  });
  test('date: not in the future, not older than a month', () => {
    expect(core.readDay('', '2026-12-27')).toBe('2026-12-27');
    expect(core.readDay('2026-12-01', '2026-12-27')).toBe('2026-12-01');
    ['2026-12-28', '2026-10-01', '2026-02-30', 'x'].forEach((d) => expect(() => core.readDay(d, '2026-12-27')).toThrow());
  });
  test('who may cancel', () => {
    const a = (r) => ({ username: 'Ravi', factory_ids: [1], rights: { inward: true, ...r } });
    const m = { factory_id: 1, move_type: 'IN', created_by: 'ravi', created_at: '2026-12-27T05:00:00Z' };
    expect(core.mayVoid(a(), m, '2026-12-27')).toBe(true);
    expect(core.mayVoid(a(), m, '2026-12-28')).toBe(false);
    expect(core.mayVoid(a(), { ...m, created_by: 'other' }, '2026-12-27')).toBe(false);
    expect(core.mayVoid(a(), { ...m, move_type: 'OUT' }, '2026-12-27')).toBe(false);
    expect(core.mayVoid(a({ adjust: true }), { ...m, created_by: 'other' }, '2026-12-28')).toBe(true);
    expect(core.mayVoid(a({ adjust: true }), { ...m, factory_id: 2 }, '2026-12-27')).toBe(false);
    expect(core.mayVoid(a({ adjust: true }), { ...m, voided_at: new Date() }, '2026-12-27')).toBe(false);
  });
});

test('API needs a session, and nobody gets a store right by role', () => {
  expect(findGuard('GET', '/api/store/stock')).toBeTruthy();
  expect(findGuard('POST', '/api/store/moves')).toBeTruthy();
  const keys = Object.values(core.RIGHTS);
  const defs = RIGHTS.filter((r) => keys.includes(r.key));
  expect(defs).toHaveLength(keys.length);
  defs.forEach((d) => expect(d.roles).toEqual([]));
});

describe('OR numbers', () => {
  const orders = require('../src/modules/store/storeOrders');
  const o = { or_jr_no: 'JR/JGUI/2627/4993', product_code: '15', product_name: 'Mug', client_name: 'General Trade', jr_qty: 1000, job_cards: ['JC/JGUI/2627/1', 'JC/JGUI/2627/2'] };
  test('the year starts in April', () => {
    expect(orders.yearCode('2026-12-28')).toBe('2627');
    expect(orders.yearCode('2027-03-31')).toBe('2627');
    expect(orders.yearCode('2027-04-01')).toBe('2728');
  });
  test('four digits, another year or the whole number', () => {
    const p = { prefix: 'JR/JGUI/2627/', plants: ['JG', 'JGUI'] };
    expect(orders.candidates('5392', p)).toEqual(['JR/JGUI/2627/5392']);
    expect(orders.candidates('92', p)[0]).toBe('JR/JGUI/2627/0092');
    expect(orders.candidates('2526/123', p)).toEqual(['JR/JG/2526/0123', 'JR/JG/2526/123', 'JR/JGUI/2526/0123', 'JR/JGUI/2526/123']);
    expect(orders.candidates(' jr/jp/2627/0757 ', p)[0]).toBe('JR/JP/2627/0757');
    ['', 'abc', "1' OR 1=1", '12345678'].forEach((v) => expect(() => orders.candidates(v, p)).toThrow());
    expect(() => orders.candidates('5392', { prefix: '', plants: [] })).toThrow(/whole OR number/);
  });
  test('more than one job card must be chosen', () => {
    expect(() => orders.orderColumns(o, '')).toThrow(/2 job cards/);
    expect(() => orders.orderColumns(o, 'JC/OTHER')).toThrow(/not a job card/);
    expect(orders.orderColumns(o, 'jc/jgui/2627/2').job_card_no).toBe('JC/JGUI/2627/2');
    expect(orders.orderColumns({ ...o, job_cards: [] }, '').job_card_no).toBe('');
  });
  test('boxes needed: cartons are rounded up, the customer line comes first', () => {
    const p = (customer, pack, per) => ({ code: '0015', customer, pack, per });
    expect(orders.boxNeed([p('General Trade', 432, 1)], o)).toEqual({ used: true, need: 3 });
    expect(orders.boxNeed([p('General Trade', 432, 4), p('DMart', 100, 1)], o)).toEqual({ used: true, need: 12 });
    expect(orders.boxNeed([p('DMart', 100, 1), p('Metro', 50, 1)], o)).toEqual({ used: true, need: null });
    expect(orders.boxNeed([{ ...p('General Trade', 432, 1), code: '99' }], o)).toEqual({ used: false, need: null });
  });
});

test('the label shows the fields in the order the store asked for, and no size or weight', () => {
  const ctx = { font: '', measureText: (t) => ({ width: t.length * 60 }) };
  const window = {};
  const document = { createElement: (t) => (t === 'canvas' ? { getContext: () => ctx } : {}) };
  function QRCode(box, o) { QRCode.text = o.text; this._oQRCode = { getModuleCount: () => 21, isDark: () => true }; }
  QRCode.CorrectLevel = { M: 0 };
  const src = require('fs').readFileSync(require('path').join(__dirname, '../PUBLIC/assets/store-label.js'), 'utf8');
  new Function('window', 'document', 'QRCode', src)(window, document, QRCode);
  const html = window.StoreLabel.label({ item_code: 'PM-1', name: 'BOX <A>', spec: '7 PLY', or_jr_no: 'JR/U/2627/1', job_card_no: 'JC/U/2627/2', jc_date: '2026-12-26', product_name: 'Mug', party_type: 'General Trade',
    vendor: 'V', inward_date: '2026-12-28', label_no: 'SL-000001', printed_at: '2026-12-28T08:00:58Z', size: '30 x 20', type: 'Outer', weight_kg: 3.2, bf: '18', bs: '12' });
  expect(QRCode.text).toBe('PM-1 SL-000001');
  expect([...html.matchAll(/<small>(.*?)<\/small><b[^>]*>(.*?)<\/b>/g)].map((m) => `${m[1]}: ${m[2]}`)).toEqual(['Item code: PM-1', 'Item name: BOX &lt;A&gt;', 'Specification: 7 PLY', 'OR number | JC number: JR/U/2627/1 | JC/U/2627/2', 'JC date: 26-12-2026',
    'Product name: Mug', 'Party type: General Trade', 'Vendor: V', 'Inward date: 28-12-2026', 'Printed: 28-12-2026 13:30:58']);
});

describe('direct printing on the label printer', () => {
  const net = require('net');
  const printer = require('../src/modules/store/storePrinter');
  const { drawLabel, qrText } = require('../src/modules/store/storeLabelImage');
  const x = { item_code: 'PM-1', name: 'BOX', spec: 'B+C & 5 PLY <2>', label_no: 'SL-000001', printed_at: '2026-12-28T08:00:58Z' };
  const cut = Buffer.from('\r\nPRINT 1,1\r\n');

  test('the printer name is read from its SNMP answer', () => {
    const answer = (name) => Buffer.concat([Buffer.from('302902010004067075626c6963a21c02040a0b0c0d020100020100300e300c06082b06010201010100', 'hex'), Buffer.from([4, name.length]), Buffer.from(name)]);
    expect(printer.readName(answer('MH341 Version: A2.15.104 EZD'))).toBe('MH341 Version: A2.15.104 EZD');
    expect(printer.readName(Buffer.from('nonsense'))).toBeNull();
  });
  test('settings stay in the range of the printer', () => {
    expect(printer.cleanSettings({ dpi: 7, density: 99, speed: 'x', gap: -1 })).toEqual({ dpi: 300, turned: true, flip: false, gap: 0, density: 15, speed: 3, across: 0, along: 0 });
  });
  test('the label is 150 x 100 mm with its frame, turned for the 100 mm roll', async () => {
    expect(qrText(x)).toBe('PM-1 SL-000001');
    const page = await drawLabel(x, 8);
    expect([page.w, page.h]).toEqual([1200, 800]);
    expect(page.data[400 * 1200 + 24]).toBe(0); // left line
    expect(page.data[400 * 1200 + 8]).toBe(255); // margin
    const job = printer.toTspl(page, printer.cleanSettings({ dpi: 203 }));
    const head = 'CLS\r\nBITMAP 0,0,100,1200,0,';
    expect(job.subarray(0, head.length).toString('latin1')).toBe(head);
    expect(job.length).toBe(head.length + 100 * 1200 + cut.length);
    // the left line of the label is the first line across the roll
    expect(job[head.length + 24 * 100 + 50]).toBe(0);
    expect(job[head.length + 8 * 100 + 50]).toBe(255);
    expect(printer.setup(printer.cleanSettings({ dpi: 203 })).toString()).toMatch(/^SIZE 100 mm,150 mm\r\nGAP 3 mm,0 mm\r\n/);
  });
  test('a label without a vendor has an empty vendor box, not a dash', async () => {
    const ink = async (vendor) => { const p = await drawLabel({ ...x, vendor }, 8); let n = 0; for (let r = 87 * 8; r < 95 * 8; r++) for (let c = 5 * 8; c < 62 * 8; c++) if (p.data[r * p.w + c] < 128) n += 1; return n; };
    expect(await ink('')).toBe(0);
    expect(await ink('SAMPLE')).toBeGreaterThan(100);
  });
  /** What the server processes share: the job table and the lock of the printer. */
  const sharedDb = () => {
    const rows = []; let holder = null; const seen = { locks: 0 };
    const live = (r) => !r.done && r.alive !== false;
    const query = (who) => async (sql, v = []) => {
      const out = (list) => ({ rows: list });
      if (/^CREATE|^DELETE/.test(sql)) return out([]);
      if (sql.includes('pg_try_advisory_lock')) { const ok = !holder; if (ok) { holder = who; seen.locks += 1; } return out([{ ok }]); }
      if (sql.includes('pg_advisory_unlock')) { if (holder === who) holder = null; return out([]); }
      if (sql.startsWith('INSERT')) { rows.push({ id: v[0], seq: rows.length + 1, factory_id: v[1], address: v[2], total: v[4], text: v[5], printed: 0, done: false, error: '', stop: false }); return out([{ seq: rows.length }]); }
      if (sql.includes('COUNT(*)')) return out([{ n: rows.filter((r) => r.address === v[0] && live(r)).length }]);
      if (sql.includes('SELECT 1 FROM')) return out(rows.filter((r) => r.address === v[0] && live(r) && (v[1] === undefined || r.seq < v[1])).slice(0, 1));
      const r = rows.find((j) => j.id === v[0]);
      if (sql.includes('SET stop = true')) { if (v[1].includes(r.factory_id)) r.stop = true; return out([]); }
      if (sql.includes('SET printed = $2, text')) { Object.assign(r, { printed: v[1], text: v[2] }); return out([{ stop: r.stop }]); }
      if (sql.includes('SET printed = $2, error')) { Object.assign(r, { printed: v[1], error: v[2], text: '', done: true }); return out([]); }
      if (sql.includes('SELECT id, total')) return out(r && v[1].includes(r.factory_id) && (r.done || live(r)) ? [{ ...r }] : []);
      throw new Error(`not expected: ${sql}`);
    };
    const pool = () => ({ query: query(null), connect: async () => { const me = {}; return { query: query(me), on() {}, removeListener() {}, release() {} }; } });
    return { rows, pool, seen };
  };
  const otherProcess = () => { let m; jest.isolateModules(() => { m = require('../src/modules/store/storePrinter'); }); return m; };

  test('several server processes: one line for the printer, one connection, every job known and stopped everywhere', async () => {
    let state = 0x20; let got = 0; let open = 0; let most = 0; let slow = false;
    const s = net.createServer((c) => {
      let b = Buffer.alloc(0);
      open += 1; most = Math.max(most, open);
      c.on('error', () => {}); c.on('end', () => { open -= 1; });
      c.on('data', (d) => {
        if (d.length === 3 && d[0] === 0x1b) { c.write(Buffer.from([state])); return; }
        b = Buffer.concat([b, d]);
        for (let i = b.indexOf(cut); i >= 0; i = b.indexOf(cut)) { got += 1; b = b.subarray(i + cut.length); if (slow) state = 0x20; }
      });
    });
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
    const db = sharedDb(), one = printer, two = otherProcess(), p1 = db.pool(), p2 = db.pool();
    expect(two).not.toBe(one);
    const p = { host: '127.0.0.1', port: s.address().port, settings: printer.cleanSettings({ dpi: 203 }) };
    const six = Array.from({ length: 6 }, (_, i) => ({ ...x, label_no: `SL-00000${i}` }));
    const a = await one.start(p1, p, 1, six, 'me', { pollMs: 10 });
    const b = await two.start(p2, p, 1, six.slice(0, 2), 'you', { pollMs: 10 });
    const c = await one.start(p1, p, 1, six, 'you', { pollMs: 10 });
    expect(b.text).toBe('Waiting for other labels');
    // the label dialog of another person does not connect to a printer at work
    expect(await two.stateOf(p2, p)).toMatchObject({ busy: true });
    // each process answers for the jobs of the other one, only to people of that factory
    expect(await two.jobOf(p2, a.id, [1])).toMatchObject({ id: a.id, total: 6 });
    expect(await two.jobOf(p2, a.id, [2])).toBeNull();
    expect(await two.jobOf(p2, 'x', [1])).toBeNull();
    await two.jobOf(p2, c.id, [1], true);
    setTimeout(() => { state = 0; }, 300);
    await a.promise;
    expect([got, a.printed, a.error, b.printed]).toEqual([6, 6, '', 0]);
    await Promise.all([b.promise, c.promise]);
    expect([got, b.printed, b.error, c.printed, c.error]).toEqual([8, 2, '', 0, 'Stopped.']);
    expect(await two.jobOf(p2, a.id, [1])).toMatchObject({ done: true, printed: 6, error: '' });
    expect(await one.stateOf(p1, p)).toMatchObject({ ok: true });
    // stopped while labels are in the printer: they are waited for and counted, the rest is not sent
    slow = true;
    const d = await one.start(p1, p, 1, six, 'me', { pollMs: 10 });
    while (got < 13) await new Promise((ok) => setTimeout(ok, 10));
    await two.jobOf(p2, d.id, [1], true);
    setTimeout(() => { slow = false; state = 0; }, 900);
    await d.promise;
    expect([got, d.printed, d.error]).toEqual([13, 5, 'Stopped.']);
    state = 0x04;
    const out = await two.start(p2, p, 1, six, 'me', { pollMs: 10 });
    await out.promise;
    expect([got, out.printed, out.error]).toEqual([13, 0, 'Out of labels']);
    expect(most).toBe(1);
    // a process that died: its job is not known any more, and it does not hold up the line
    db.rows.push({ id: '11111111-1111-4111-8111-111111111111', seq: 99, factory_id: 1, address: `${p.host}:${p.port}`, done: false, alive: false });
    expect(await one.jobOf(p1, '11111111-1111-4111-8111-111111111111', [1])).toBeNull();
    state = 0;
    expect(await one.stateOf(p1, p)).toMatchObject({ ok: true });
    await new Promise((ok) => s.close(ok));
  });
});

describe('locations', () => {
  const places = require('../src/modules/store/storeLocations');
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', OFF = '33333333-3333-4333-8333-333333333333';
  /** A database with these locations, where one item has `lies` ({ location or '': qty }). */
  const db = (locs, lies = {}) => ({
    query: async (sql, p) => (sql.includes('FROM store_locations') ? { rows: locs } : { rows: [{ total: Object.values(lies).reduce((t, q) => t + q, 0), here: lies[p[2] || ''] || 0 }] })
  });
  const LOCS = [{ id: A, factory_id: 1, name: 'Rack 10', active: true }, { id: B, factory_id: 1, name: 'Rack 2', active: true }, { id: OFF, factory_id: 1, name: 'Old', active: false }];

  test('several names in one box, each once', () => {
    expect(places.readNames(' Rack A-1, rack a-1;Rack A-2\n')).toEqual(['Rack A-1', 'Rack A-2']);
    expect(() => places.readNames(' , ')).toThrow('Enter the name');
    expect(() => places.readNames('no location')).toThrow('another name');
    expect(() => places.readNames('x'.repeat(31))).toThrow('at most 30');
  });
  test('Rack 2 comes before Rack 10', async () => {
    expect((await places.list(db(LOCS), [1])).map((l) => l.name)).toEqual(['Old', 'Rack 2', 'Rack 10']);
  });
  test('a factory without locations works as before', async () => {
    const d = db([], { '': 50 }), b = await places.book(d, 1);
    expect(b.used).toBe(false);
    expect(await places.placeOf(d, b, 1, 'OUT', { item_id: 1, place: undefined }, 'PM-1')).toEqual({ place: null, stock: 50 });
  });
  test('with locations every entry needs one, and an outward takes only what lies there', async () => {
    const d = db(LOCS, { [A]: 30, '': 20 }), b = await places.book(d, 1);
    const at = (type, place) => places.placeOf(d, b, 1, type, { item_id: 1, place }, 'PM-1');
    await expect(at('IN', undefined)).rejects.toThrow('update the JMS Store app');
    await expect(at('IN', null)).rejects.toThrow('choose the location');
    await expect(at('IN', OFF)).rejects.toThrow('switched off');
    expect(await at('IN', B)).toEqual({ place: B, stock: 0 });
    expect(await at('OUT', A)).toEqual({ place: A, stock: 30 });
    expect(await at('OUT', null)).toEqual({ place: null, stock: 20 });
    expect(() => b.read('44444444-4444-4444-8444-444444444444')).toThrow('not found');
    expect([b.read(undefined), b.read(''), b.read(A.toUpperCase())]).toEqual([undefined, null, A]);
  });
  test('moved stock is known by its slip, and only creating locations needs the new right', () => {
    expect(core.isTransfer({ slip_no: 'SM-00001' })).toBe(true);
    expect(core.isTransfer({ slip_no: 'SC-00001' })).toBe(false);
    expect(RIGHTS['store.location'] || Object.values(RIGHTS).find((r) => r.key === 'store.location')).toBeTruthy();
  });
});
