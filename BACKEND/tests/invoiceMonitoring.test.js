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

describe('invoice reader: words with their place (photos)', () => {
  const R = require('../PUBLIC/assets/invoice-reader.js');
  // [x, y, text]: one entry is a run of words with normal spaces, letters about 12 wide and 24 high
  const page = (list) => list.flatMap(([x, y, text]) => {
    let at = x;
    return text.split(' ').map((t) => { const w = { t, x0: at, x1: at + t.length * 12, y0: y, y1: y + 24, c: 90 }; at = w.x1 + 10; return w; });
  });
  // the layout of a Tally invoice with made-up parties: every value stands under its label
  const HEAD = [
    [500, 0, 'TAX INVOICE'],
    [0, 40, 'SHREE PACKAGING'], [700, 30, 'Invoice No.'], [1100, 30, 'Dated'],
    [0, 80, 'GSTIN/UIN: 27AAPFU0939F1ZV'], [700, 64, '290'], [1100, 64, '23-Dec-26'],
    [0, 150, 'Buyer (Bill to)'], [700, 150, "Buyer's Order No."], [1100, 150, 'Dated'],
    [0, 184, 'OUR FACTORY LTD'], [700, 184, '3125, 3135'], [1100, 184, '18-Dec-26, 18-Dec-26'],
    [0, 220, 'GSTIN/UIN : 29AAGCB7383J1Z4'], [1100, 220, 'Motor Vehicle No.'], [1100, 254, 'Gj-15-Ax-0704']
  ];
  const BODY = [
    [40, 400, 'Description of Goods'], [500, 400, 'HSN/SAC'], [700, 400, 'Quantity'], [900, 400, 'Rate'], [1200, 400, 'Amount'],
    [0, 450, '1'], [40, 450, 'FOAM ROLLER BOX'], [500, 450, '39211900'], [700, 450, '600 pcs'], [900, 450, '2.00 pcs'], [1200, 450, '1,200.00'],
    [0, 520, '2'], [40, 520, 'FOAM SHEET'], [500, 520, '39211900'], [700, 520, '28,000 pcs'], [900, 520, '065 pcs'], [1200, 520, '18,200.00'],
    [1200, 580, '19,400.00'], [300, 620, 'Output CGST @ 9%'], [1200, 620, '1,746.00'], [300, 660, 'Output SGST @ 9%'], [1200, 660, '1,746.00'],
    [600, 740, 'Total'], [700, 740, '28,600 pcs'], [1200, 740, '22,892.00'],
    [0, 780, 'Amount Chargeable (in words)'], [0, 820, 'INR Twenty Two Thousand Eight Hundred Ninety Two Only'],
    [400, 880, 'Total'], [600, 880, '19,400.00'], [800, 880, '1,746.00'], [1000, 880, '1,746.00'], [1200, 880, '3,492.00'],
    [0, 920, 'Tax Amount (in words) : INR Three Thousand Four Hundred Ninety Two Only']
  ];
  test('takes every value from under its label; the total is not the tax total', () => {
    const { fields, items, doubt } = R.parseWords(page(HEAD.concat(BODY)), []);
    expect(fields).toMatchObject({
      vendor_name: 'SHREE PACKAGING', vendor_gstin: '27AAPFU0939F1ZV', buyer_gstin: '29AAGCB7383J1Z4', invoice_no: '290', invoice_date: '2026-12-23',
      po_no: '3125, 3135', vehicle_no: 'GJ15AX0704', total: 22892, taxable: 19400, cgst: 1746, sgst: 1746
    });
    expect(items).toMatchObject([{ description: 'FOAM ROLLER BOX', qty: 600, rate: 2, amount: 1200 }, { description: 'FOAM SHEET', qty: 28000, rate: 0.65, amount: 18200 }]);
    expect(doubt).toEqual([]);
  });
  test('a spoiled Invoice label is found by its place, and marked as not sure', () => {
    const w = page(HEAD.concat(BODY)).filter((x) => !(x.t === 'Invoice' && x.y0 === 30));
    const { fields, doubt } = R.parseWords(w, []);
    expect(fields.invoice_no).toBe('290');
    expect(doubt).toContain('invoice_no');
  });
  test('looks that disagree are marked as not sure', () => {
    const r = R.parseWords(page(HEAD.concat(BODY)), [], { po_no: ['3126, 3136', '3128, 3138', '3125, 3136'], vehicle_no: ['Gj-15-Ax-0704', 'G}15-Ax-0704'] });
    expect(r.doubt).toEqual(['po_no']);
  });
  test('a total that nothing confirms is marked, a rupee sign read as 2 is put right', () => {
    const wrong = BODY.map((x) => (x[2] === '22,892.00' ? [x[0], x[1], '222,892.00'] : x)).filter((x) => !/words|INR/.test(x[2]));
    expect(R.parseWords(page(HEAD.concat(wrong)), []).fields.total).toBe(22892);
    const alone = R.parseWords(page(HEAD.concat([[0, 740, 'Grand Total'], [1200, 740, '298,943.00']])), []);
    expect(alone.fields.total).toBe(298943);
    expect(alone.doubt).toContain('total');
  });
  test('vehicle numbers and amounts in words', () => {
    expect(R.vehicleNo('Gj 5-Ax-0704')).toBeNull(); // a lost digit is not a number
    expect(R.vehicleNo('DL 3C AB 1234')).toBe('DL3CAB1234');
    expect(R.vehicleNo('GJI5AV0458')).toBe('GJ15AV0458');
    expect(R.wordsToNumber('INR Twenty Two Thousand Eight Hundred Ninety Two Only')).toBe(22892);
    expect(R.wordsToNumber('Rupees Two Lakh Ninety One Thousand Nine Hundred Ninety One and Fifty Paise Only')).toBe(291991.5);
    expect(R.wordsToNumber('Rupees One Hundred Eighteen and Paise Twenty Five Only')).toBe(118.25);
    expect(R.wordsToNumber('Ninety Eight Thousdnd Nine Hundred Forty Three Only')).toBe(98943);
    expect(R.parseDate('22-Doc-26')).toBe('2026-12-22');
  });
  test('the seller GSTIN is not taken from the Buyer block', () => {
    const w = page(HEAD.concat(BODY).filter((x) => !/27AAP/.test(x[2])));
    const { fields } = R.parseWords(w, []);
    expect(fields.vendor_gstin).toBeUndefined();
    expect(fields.buyer_gstin).toBe('29AAGCB7383J1Z4');
  });
  const CHARGES = [
    [900, 500, 'Taxable Value'], [1200, 500, '100.00'], [900, 540, 'CGST 9%'], [1200, 540, '9.00'], [900, 580, 'SGST 9%'], [1200, 580, '9.00'],
    [900, 620, 'Sub Total'], [1200, 620, '118.00'], [900, 660, 'Freight'], [1200, 660, '10.00'], [900, 700, 'Grand Total'], [1200, 700, '128.00']
  ];
  test('a total with freight is not replaced by the subtotal that adds up', () => {
    const withWords = R.parseWords(page(HEAD.concat(CHARGES, [[0, 760, 'Rupees One Hundred Twenty Eight Only']])), []);
    expect(withWords.fields).toMatchObject({ total: 128, taxable: 100, cgst: 9, sgst: 9, freight: 10 });
    expect(withWords.doubt).not.toContain('total');
    const without = R.parseWords(page(HEAD.concat(CHARGES)), []);
    expect(without.fields.total).toBe(128);
    expect(without.doubt).toContain('total');
  });
  test('seller and buyer GSTIN side by side are both kept', () => {
    const rows = [[0, 40, 'SHREE PACKAGING'], [0, 80, 'GSTIN: 27AAPFU0939F1ZV'], [800, 80, 'GSTIN: 29AAGCB7383J1Z4']];
    expect(R.parseWords(page(rows), ['29AAGCB7383J1Z4']).fields).toMatchObject({ vendor_gstin: '27AAPFU0939F1ZV', buyer_gstin: '29AAGCB7383J1Z4' });
    expect(R.parseWords(page(rows), []).fields).toMatchObject({ vendor_gstin: '27AAPFU0939F1ZV', buyer_gstin: '29AAGCB7383J1Z4' });
  });
  test('a lost decimal point in the grand total is put right', () => {
    const rows = [[900, 500, 'Taxable Value'], [1200, 500, '1,000.00'], [900, 540, 'CGST 9%'], [1200, 540, '90.00'], [900, 580, 'SGST 9%'], [1200, 580, '90.00'], [900, 700, 'Grand Total']];
    for (const read of ['118000', '1,18000', '21,180.00']) expect(R.parseWords(page(HEAD.concat(rows, [[1200, 700, read]])), []).fields.total).toBe(1180);
    expect(R.parseWords(page(HEAD.concat(rows, [[1200, 700, '2118000']])), []).doubt).toContain('total'); // two misreads at once: not sure
  });
  test('two GST rates: the group that adds up does not replace the printed values', () => {
    const rows = [
      [600, 440, 'Total of 5% items'], [1200, 440, '2,100.00'], [600, 470, 'Total of 18% items'], [1200, 470, '1,180.00'],
      [900, 500, 'Taxable Value'], [1200, 500, '3,000.00'], [900, 540, 'CGST'], [1200, 540, '140.00'], [900, 580, 'SGST'], [1200, 580, '140.00'],
      [900, 700, 'Grand Total'], [1200, 700, '3,280.00'], [0, 760, 'Rupees Three Thousand Two Hundred Eighty Only']
    ];
    expect(R.parseWords(page(HEAD.concat(rows)), []).fields).toMatchObject({ total: 3280, taxable: 3000, cgst: 140, sgst: 140 });
    expect(R.parseWords(page(HEAD.concat(rows.slice(0, -1))), []).fields.total).toBe(3280);
  });
});

describe('vendor lookup when an invoice is saved', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/modules/invoices/registerInvoiceRoutes.js'), 'utf8');
  test('works with both vendors tables (mobile on the live database, phone on a new install)', () => {
    expect(src).toMatch(/SELECT v\.\* FROM vendors v/);
    expect(src).toMatch(/v\.mobile \|\| v\.phone/);
  });
  test('never passes on PAN or bank details of a vendor', () => {
    expect(src).toMatch(/all\.map\(\(v\) => \(\{ id: v\.id, vendor_name: v\.vendor_name, gst_no: v\.gst_no, address: v\.address, phone: /);
    expect(src).not.toMatch(/bank_|pan_no/);
  });
  test('no SQL error is hidden: it would abort the transaction that saves the invoice', () => {
    expect(src).not.toMatch(/catch\(\(\) => \(\{ rows: \[\] \}\)\)/);
  });
});

describe('invoice reader: table lines go, letters stay', () => {
  const R = require('../PUBLIC/assets/invoice-reader.js');
  // rows of upright strokes (like l, 1, I) with a bar, and one table line down the page
  const page = (letter) => {
    const w = 1200, h = 900, f = new Uint8ClampedArray(w * h).fill(255);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 15; c++) for (let y = 0; y < letter; y++) for (let x = 0; x < (y < 4 ? 12 : 4); x++) f[(40 + r * letter * 2 + y) * w + 60 + c * 60 + x] = 0;
    for (let y = 0; y < h; y++) f[y * w + 1100] = 0;
    return { f, w, h, dark: () => f.reduce((n, v) => n + (v < 150 ? 1 : 0), 0) };
  };
  test.each([12, 24, 60])('letters of %i px', (letter) => {
    const p = page(letter);
    const size = R.letterHeight(p.f.map((v) => (v < 128 ? 1 : 0)), p.w, p.h);
    expect(size).toBe(letter);
    const before = p.dark();
    R.dropLines(p.f, p.w, p.h, size);
    expect(p.dark()).toBe(before - p.h); // only the table line is gone
  });
});

describe('dashboard charts', () => {
  const { chartPeriod } = require('../src/modules/invoices/invoiceCore');
  const C = require('../PUBLIC/assets/invoice-charts.js');
  test('period, column width and the same number of days before', () => {
    expect(chartPeriod('2026-12-01', '2026-12-26')).toEqual({ from: '2026-12-01', to: '2026-12-26', days: 26, step: 'day', prev_from: '2026-11-05', prev_to: '2026-11-30' });
    expect(chartPeriod('2026-10-01', '2026-12-26').step).toBe('week');
    expect(chartPeriod('2026-01-01', '2026-12-26').step).toBe('month');
  });
  test('wrong, turned round or very long dates still give a small answer', () => {
    expect(chartPeriod('x', '', '2026-12-26')).toMatchObject({ from: '2026-12-01', to: '2026-12-26' });
    expect(chartPeriod('2026-12-20', '2026-12-10')).toMatchObject({ from: '2026-12-01', to: '2026-12-10' });
    expect(chartPeriod('1900-01-01', '2026-12-26').days).toBe(1096);
    expect(chartPeriod(['2026-12-01', 'x'], ['2026-12-10'], '2026-12-26')).toMatchObject({ from: '2026-12-01', to: '2026-12-10' });
  });
  test('pie: one arc per part that has something, together the whole circle', () => {
    const svg = C.donut([{ label: 'Store', n: 3, color: '#111' }, { label: 'Dock', n: 0, color: '#222' }, { label: 'H.O.', n: 1, color: '#333' }], { unit: 'open' });
    const arcs = [...svg.matchAll(/class="arc"[^>]*stroke-dasharray="([\d.]+)/g)].map((m) => Number(m[1]));
    expect(arcs).toHaveLength(2);
    expect(arcs[0] + arcs[1] + 6).toBeCloseTo(2 * Math.PI * 82, 1);
    expect(svg).toContain('>4</text>');
  });
  test('names from invoices cannot add HTML', () => {
    const bad = '<img src=x onerror=alert(1)>"';
    const html = C.bars([{ label: bad, text: '1', tip: bad, go: bad, parts: [{ v: 1, color: '#111' }] }]) + C.columns([{ label: bad, v: [1], tip: bad }], [{ name: bad, color: '#111' }], { name: bad }) + C.legend([{ name: bad, color: '#111' }]);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('"">');
  });
  test('count axis has whole steps', () => {
    expect([0, 1, 4, 5, 8, 21, 180].map(C.niceMax)).toEqual([4, 4, 4, 8, 8, 40, 200]);
  });
});
