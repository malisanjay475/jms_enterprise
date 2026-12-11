'use strict';

const x = require('../src/modules/hrms/hrmsExtras');

const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;

describe('hrmsExtras.decodeDocument', () => {
  test('accepts a real PDF / JPEG / PNG by its bytes', () => {
    expect(x.decodeDocument(dataUrl('application/pdf', Buffer.from('%PDF-1.7 test'))).mime).toBe('application/pdf');
    expect(x.decodeDocument(dataUrl('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]))).mime).toBe('image/jpeg');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect(x.decodeDocument(dataUrl('image/png', png)).mime).toBe('image/png');
  });

  test('trusts the bytes, not the label', () => {
    expect(() => x.decodeDocument(dataUrl('application/pdf', Buffer.from('<html>evil</html>')))).toThrow(/Only PDF, JPG or PNG/);
    expect(x.decodeDocument(dataUrl('image/png', Buffer.from('%PDF-1.4'))).mime).toBe('application/pdf');
  });

  test('rejects missing, empty and too-large files', () => {
    expect(() => x.decodeDocument('')).toThrow(/Attach the file/);
    expect(() => x.decodeDocument('data:application/pdf;base64,')).toThrow();
    const big = Buffer.alloc(x.MAX_DOC_BYTES + 1, 0x20);
    big.write('%PDF-', 0, 'latin1');
    expect(() => x.decodeDocument(dataUrl('application/pdf', big))).toThrow(/too large/);
  });
});

describe('hrmsExtras.safeFileName', () => {
  test('keeps a clean name and forces the real extension', () => {
    expect(x.safeFileName('Aadhaar front.jpeg', 'image/jpeg')).toBe('Aadhaar front.jpg');
    expect(x.safeFileName('../../etc/passwd', 'application/pdf')).toBe('.._.._etc_passwd.pdf');
    expect(x.safeFileName('a"b;c.exe', 'image/png')).toBe('a_b_c.png');
    expect(x.safeFileName('', 'application/pdf')).toBe('document.pdf');
  });
});

describe('hrmsExtras 9-box', () => {
  test('performance bands', () => {
    expect(x.performanceBand(null)).toBeNull();
    expect(x.performanceBand(40)).toBe(1);
    expect(x.performanceBand(64.99)).toBe(1);
    expect(x.performanceBand(65)).toBe(2);
    expect(x.performanceBand(84.99)).toBe(2);
    expect(x.performanceBand(85)).toBe(3);
  });

  test('cells and names', () => {
    expect(x.nineBoxCell(92, 3)).toEqual({ performance: 3, potential: 3, box: 3, label: 'Future leader' });
    expect(x.nineBoxCell(70, 2)).toMatchObject({ box: 5, label: 'Core employee' });
    expect(x.nineBoxCell(30, 1)).toMatchObject({ box: 7, label: 'Under-performer' });
    expect(x.nineBoxCell(null, 2)).toBeNull();
    expect(x.nineBoxCell(80, 4)).toBeNull();
  });
});

describe('hrmsExtras.bellCurve', () => {
  test('actual vs expected shares', () => {
    const b = x.bellCurve({ 'A+': 1, A: 2, B: 4, C: 2, D: 1, '-': 5 });
    expect(b.total).toBe(10);
    expect(b.rows.map((r) => r.actual_pct)).toEqual([10, 20, 40, 20, 10]);
    expect(b.rows.every((r) => r.gap === 0)).toBe(true);
  });

  test('shows a skew', () => {
    const b = x.bellCurve({ 'A+': 6, A: 4 });
    expect(b.rows[0]).toMatchObject({ grade: 'A+', count: 6, actual_pct: 60, expected_count: 1, gap: 5 });
    expect(b.rows[2]).toMatchObject({ grade: 'B', count: 0, gap: -4 });
  });

  test('empty team', () => {
    expect(x.bellCurve({}).total).toBe(0);
    expect(x.bellCurve(null).rows).toHaveLength(5);
  });
});
