'use strict';

const core = require('../src/modules/invoices/invoiceCore');
const reader = require('../PUBLIC/assets/invoice-reader');
const { findGuard } = require('../src/app/routeGuards');
const { PRIVATE_UPLOAD_DIRS } = require('../src/app/uploadSafety');

const actor = (rights, factories = [1]) => ({ username: 'u', factory_ids: factories, rights: { gate: false, dock: false, store: false, purchase: false, commercial: false, ho: false, view_all: false, admin: false, ...rights } });
const inv = (o) => ({ factory_id: 1, status: 'new', received: true, holder: 'gate', authorised_at: null, ...o });
const on = (a, i) => Object.entries(core.allowed(a, i)).filter(([, v]) => v).map(([k]) => k).sort();

describe('who may do what', () => {
  test('each department acts only on its own status', () => {
    const own = { gate: ['new', 'unloaded'], dock: ['at_dock'], store: ['store'], purchase: ['purchase'], commercial: ['commercial'], ho: ['ho'] };
    for (const [d, list] of Object.entries(own)) {
      for (const s of core.OPEN) {
        const expected = list.includes(s) || (d === 'gate' && s === 'at_dock'); // Security stands in for a dock without a phone
        expect([d, s, core.actsFor(actor({ [d]: true }), inv({ status: s }))]).toEqual([d, s, expected]);
      }
    }
  });
  test('nothing can be verified before the paper is received', () => {
    expect(on(actor({ store: true }), inv({ status: 'store', received: false }))).toEqual(['add_file', 'receive', 'remark']);
    expect(on(actor({ store: true }), inv({ status: 'store' }))).toEqual(['add_file', 'edit', 'edit_received', 'pass_purchase', 'remark']);
    expect(on(actor({ purchase: true }), inv({ status: 'purchase', received: false }))).not.toContain('return');
  });
  test('Commercial must authorise before sending to H.O.', () => {
    const c = actor({ commercial: true });
    expect(on(c, inv({ status: 'commercial' }))).toContain('authorise');
    expect(on(c, inv({ status: 'commercial' }))).not.toContain('send_ho');
    expect(on(c, inv({ status: 'commercial', authorised_at: new Date() }))).toContain('send_ho');
  });
  test('view all changes nothing, another factory sees nothing', () => {
    expect(on(actor({ view_all: true }), inv())).toEqual([]);
    expect(core.maySee(actor({ admin: true }, [2]), inv())).toBe(false);
    expect(on(actor({ admin: true }, [2]), inv())).toEqual([]);
  });
  test('H.O. alone sees only what was sent to it', () => {
    const h = actor({ ho: true });
    expect(core.maySee(h, inv({ status: 'purchase' }))).toBe(false);
    expect(core.maySee(h, inv({ status: 'ho' }))).toBe(true);
    expect(core.maySee(h, inv({ status: 'completed' }))).toBe(true);
  });
  test('Security has at-dock work in its queue, H.O. loses sight of what it returns', () => {
    const who = (...r) => ({ factory_ids: [1], rights: Object.fromEntries(r.map((k) => [k, true])) });
    expect(core.queueDepts(who('gate'))).toEqual(['gate', 'dock']);
    expect(core.queueDepts(who('dock'))).toEqual(['dock']);
    expect(core.queueDepts(who('ho'))).toEqual(['ho']);
    expect(core.queueDepts(who('admin'))).toEqual(core.DEPT_KEYS);
    expect(core.maySee(who('ho'), { factory_id: 1, status: 'commercial' })).toBe(false);
  });
  test('Security cancels only a New invoice; a finished one is locked for everybody', () => {
    expect(core.allowed(actor({ gate: true }), inv()).cancel).toBe(true);
    expect(core.allowed(actor({ gate: true }), inv({ status: 'unloaded' })).cancel).toBe(false);
    expect(core.allowed(actor({ admin: true }), inv({ status: 'store' })).cancel).toBe(true);
    expect(on(actor({ admin: true }), inv({ status: 'completed' }))).toEqual([]);
  });
  test('paper on its way still counts against the sender', () => {
    expect(core.holderOf(inv({ status: 'purchase', received: false, holder: 'store' }))).toBe('store');
    expect(core.holderOf(inv({ status: 'purchase', received: true, holder: 'store' }))).toBe('purchase');
  });
  test('API needs a session and the files are not public', () => {
    expect(findGuard('GET', '/api/invoices/files/x')).toBeTruthy();
    expect(PRIVATE_UPLOAD_DIRS.find((d) => d.prefix === '/uploads/invoices/').roles.size).toBe(0);
  });
});

describe('time limits (IST, 09:00-18:00, Sunday off)', () => {
  const s = core.DEFAULT_SETTINGS;
  const at = (x) => new Date(`${x}:00+05:30`);
  test('4 working hours run over the night', () => {
    expect(core.dueAt('store', at('2026-12-23T16:00'), s)).toEqual(at('2026-12-24T11:00'));
  });
  test('one working day over a Sunday', () => {
    expect(core.dueAt('purchase', at('2026-12-26T15:00'), s)).toEqual(at('2026-12-28T15:00'));
  });
  test('gate limits use all hours, 0 = no limit', () => {
    expect(core.dueAt('new', at('2026-12-23T23:50'), s)).toEqual(at('2026-12-24T00:05'));
    expect(core.dueAt('new', new Date(), { ...s, limits: { new: { n: 0, unit: 'min' } } })).toBeNull();
  });
});

describe('invoice rules', () => {
  test('financial year, vendor and number keys', () => {
    expect(core.finYear('2026-03-31')).toBe('2025-26');
    expect(core.finYear('2026-04-01')).toBe('2026-27');
    expect(core.nameKey('M/s. ABC Polymers Private Limited')).toBe(core.nameKey('ABC POLYMERS PVT. LTD.'));
    expect(core.invoiceKey('INV/26-27/0012')).toBe(core.invoiceKey('inv 26-27 0012'));
  });
  test('GSTIN check digit', () => {
    expect(core.gstinOk('27AAPFU0939F1ZV')).toBe(true);
    expect(core.gstinOk('27AAPFU0939F1ZW')).toBe(false);
  });
  test('items + tax against the total', () => {
    const x = { total: '1180.00', cgst: '90', sgst: '90' };
    expect(core.totalsCheck(x, [{ amount: '600' }, { amount: '400' }]).ok).toBe(true);
    expect(core.totalsCheck(x, [{ amount: '600' }, { amount: '300' }])).toMatchObject({ ok: false, diff: -100 });
    expect(core.totalsCheck(x, [])).toBeNull();
  });
  test('Store needs every received quantity, and a remark for a difference', () => {
    expect(core.storeProblems([])).toMatch(/Add the items/);
    expect(core.storeProblems([{ line_no: 1, qty: '10', received_qty: null }])).toMatch(/item 1/);
    expect(core.storeProblems([{ line_no: 2, qty: '10', received_qty: '8', remark: '' }])).toMatch(/remark.*item 2/);
    expect(core.storeProblems([{ line_no: 2, qty: '10', received_qty: '8', remark: '2 bags torn' }])).toBeNull();
  });
  test('a web page renamed to .jpg is refused', () => {
    expect(core.sniff(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(core.sniff(Buffer.from('%PDF-1.7 something')).mime).toBe('application/pdf');
  });
});

describe('invoice reader', () => {
  const TALLY = `Tax Invoice (ORIGINAL FOR RECIPIENT)
SHREE POLYMERS PVT LTD
Plot 14, GIDC, Vapi, Gujarat 396195
GSTIN/UIN: 27AAPFU0939F1ZV
Invoice No. Dated
SP/26-27/0417 21-Dec-26
Buyer's Order No. PO-5521
Buyer (Bill to)
OUR FACTORY LTD
GSTIN/UIN : 29AAGCB7383J1Z4
Motor Vehicle No. GJ 15 AT 4821
1 PP Granules H110MA 39021000 2,500.000 KGS 98.50 KGS 2,46,250.00
2 HDPE Bags 39232100 100 NOS 12.00 NOS 1,200.00
Taxable Value 2,47,450.00
CGST 9% 22,270.50
SGST 9% 22,270.50
Round Off 0.00
Grand Total Rs 2,91,991.00
Amount Chargeable (in words) INR Two Lakh Ninety One Thousand`;
  test('reads a printed Tally invoice', () => {
    const { fields, items } = reader.parseText(TALLY, ['29AAGCB7383J1Z4']);
    expect(fields).toMatchObject({
      vendor_name: 'SHREE POLYMERS PVT LTD', vendor_gstin: '27AAPFU0939F1ZV', buyer_gstin: '29AAGCB7383J1Z4', invoice_no: 'SP/26-27/0417',
      invoice_date: '2026-12-21', po_no: 'PO-5521', vehicle_no: 'GJ15AT4821', taxable: 247450, cgst: 22270.5, sgst: 22270.5, total: 291991
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ description: 'PP Granules H110MA', hsn: '39021000', qty: 2500, rate: 98.5, amount: 246250, unit: 'KGS' });
  });
  test('repairs letters and digits mixed up in a GSTIN, never invents one', () => {
    expect(reader.fixGstin('27AAPFUO939F1ZV')).toBe('27AAPFU0939F1ZV');
    expect(reader.fixGstin('27AAPFU0938F1ZV')).toBeNull();
  });
  test('Indian dates', () => {
    expect(reader.parseDate('05/04/2026')).toBe('2026-04-05');
    expect(reader.parseDate('5 Apr 26')).toBe('2026-04-05');
    expect(reader.parseDate('31/02/2026')).toBeNull();
  });
  test('GST e-invoice QR', () => {
    const data = JSON.stringify({ SellerGstin: '27AAPFU0939F1ZV', BuyerGstin: '29AAGCB7383J1Z4', DocNo: 'A/12', DocTyp: 'INV', DocDt: '21/12/2026', TotInvVal: 1180.5, ItemCnt: 3, Irn: 'ab' });
    const jwt = `x.${Buffer.from(JSON.stringify({ data, iss: 'NIC' })).toString('base64url')}.y`;
    expect(reader.parseQr(jwt)).toMatchObject({ itemCount: 3, fields: { invoice_no: 'A/12', invoice_date: '2026-12-21', total: 1180.5 } });
    expect(reader.parseQr('upi://pay?pa=x@bank')).toBeNull();
  });
  test('empty text gives nothing', () => {
    expect(reader.parseText('', []).fields).toEqual({});
  });
});

test('reader: two-column invoice keeps vendor and invoice number apart', () => {
  const R = require('../PUBLIC/assets/invoice-reader.js');
  const { fields, items } = R.parseText([
    'Tax Invoice',
    'SHREE POLYMERS PVT LTD                                Invoice No.',
    'Plot 14, GIDC, Vapi, Gujarat 396195                                  SP/26-27/0431',
    'GSTIN/UIN: 27AAPFU0939F1ZV                                Dated',
    '21-Dec-26',
    "Buyer's Order No.",
    'Buyer (Bill to)                                                 PO-5521',
    '1 PP Granules H110MA          39021000 2,500.000 KGS 98.50       2,46,250.00'
  ].join('\n'), []);
  expect(fields).toMatchObject({ vendor_name: 'SHREE POLYMERS PVT LTD', invoice_no: 'SP/26-27/0431', invoice_date: '2026-12-21', po_no: 'PO-5521' });
  expect(items).toHaveLength(1);
});
