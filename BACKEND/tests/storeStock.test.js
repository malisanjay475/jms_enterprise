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
  test('waits for a busy printer, prints every label once, stops with a clear count', async () => {
    let state = 0x20; let got = 0;
    const s = net.createServer((c) => {
      let b = Buffer.alloc(0);
      c.on('error', () => {});
      c.on('data', (d) => {
        if (d.length === 3 && d[0] === 0x1b) { c.write(Buffer.from([state])); return; }
        b = Buffer.concat([b, d]);
        for (let i = b.indexOf(cut); i >= 0; i = b.indexOf(cut)) { got += 1; b = b.subarray(i + cut.length); }
      });
    });
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
    const p = { host: '127.0.0.1', port: s.address().port, settings: printer.cleanSettings({ dpi: 203 }) };
    const six = Array.from({ length: 6 }, (_, i) => ({ ...x, label_no: `SL-00000${i}` }));
    const a = printer.start(p, 1, six, 'me', { pollMs: 10 });
    // a second person waits for the first, and can stop while waiting; nobody opens a second connection
    const b = printer.start(p, 1, six.slice(0, 2), 'you', { pollMs: 10 });
    const c = printer.start(p, 1, six, 'you', { pollMs: 10 });
    expect(b.job.text).toBe('Waiting for other labels');
    expect(await printer.stateOf(p)).toMatchObject({ busy: true });
    c.job.stop = true;
    expect(printer.jobOf(a.job.id, [2])).toBeNull();
    setTimeout(() => { state = 0; }, 300);
    await a.job.promise;
    expect([got, a.job.printed, a.job.error, b.job.printed]).toEqual([6, 6, '', 0]);
    await Promise.all([b.job.promise, c.job.promise]);
    expect([got, b.job.printed, b.job.error, c.job.printed, c.job.error]).toEqual([8, 2, '', 0, 'Stopped.']);
    expect(await printer.stateOf(p)).toMatchObject({ ok: true });
    state = 0x04;
    const out = printer.start(p, 1, six, 'me', { pollMs: 10 });
    await out.job.promise;
    expect([got, out.job.printed, out.job.error]).toEqual([8, 0, 'Out of labels']);
    await new Promise((ok) => s.close(ok));
  });
});
