'use strict';

// Joyo KRA Check List (Excel): S.No, KRA, Frequency, Target, Marks, Type, day columns 1..31,
// Total, Remarks, then section totals and Prepared / Checked / Approved By.

const ExcelJS = require('exceljs');

const NAVY = 'FF0F2A4A';
const BAND = 'FFE8EEF7';
const thin = { style: 'thin', color: { argb: 'FF94A3B8' } };
const box = { top: thin, left: thin, bottom: thin, right: thin };
const TYPE_LABEL = { count: 'Count', percent: '%', auto: 'AUTO', manager: 'Manager', file: 'File', check: 'Check', behaviour: 'Daily' };
const SECTION_LABEL = { A: 'A', B: 'B', C: 'C. Daily Activities' };
const fmtDate = (d) => {
  if (!d) return '';
  const x = new Date(new Date(d).getTime() + 330 * 60000);
  return `${String(x.getUTCDate()).padStart(2, '0')}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${x.getUTCFullYear()}`;
};

async function buildWorkbook(sheet) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'JMS';
  const a = sheet.assignment;
  const days = [];
  for (let d = new Date(`${sheet.month_start}T00:00:00Z`); d.toISOString().slice(0, 10) <= sheet.month_end; d.setUTCDate(d.getUTCDate() + 1)) {
    days.push({ iso: d.toISOString().slice(0, 10), n: d.getUTCDate(), sun: d.getUTCDay() === 0 });
  }
  const ws = wb.addWorksheet(`KRA ${sheet.month}`, {
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } }
  });
  const lastCol = 6 + days.length + 2;
  ws.columns = [
    { width: 6 }, { width: 38 }, { width: 10 }, { width: 16 }, { width: 7 }, { width: 9 },
    ...days.map(() => ({ width: 4.2 })), { width: 8 }, { width: 34 }
  ];

  const title = (r, text, size, bold = true) => {
    ws.mergeCells(r, 1, r, lastCol);
    const c = ws.getCell(r, 1);
    c.value = text;
    c.font = { size, bold, color: { argb: NAVY } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
  };
  title(1, 'JOYO PLASTICS', 16);
  title(2, 'KRA CHECK LIST', 12);
  const monthName = new Date(`${sheet.month_start}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  title(3, `Month: ${monthName}`, 11, false);

  const meta = [
    ['Name', a.full_name, 'Employee Code', a.employee_code || '-', 'Designation', a.role_title || a.designation || '-'],
    ['Department', a.department || '-', 'Reviewer', a.reviewer_name || '-', 'Approver', a.approver_name || '-'],
    ['KRA template', `${a.template_code || ''} · ${a.template_name || ''}`, 'Status', statusText(sheet), 'Filled on time', sheet.fill_rate === null ? '-' : `${sheet.fill_rate}%`]
  ];
  const span = Math.floor((lastCol - 6) / 3);
  meta.forEach((m, i) => {
    const r = 5 + i;
    const blocks = [[1, 2], [3, 6], [7, 7 + span], [8 + span, 8 + 2 * span], [9 + 2 * span, 9 + 2 * span + 1], [10 + 2 * span + 1, lastCol]];
    blocks.forEach(([c1, c2], j) => {
      if (c2 > c1) ws.mergeCells(r, c1, r, c2);
      const c = ws.getCell(r, c1);
      c.value = m[j];
      c.font = { bold: j % 2 === 0, size: 9 };
      c.alignment = { vertical: 'middle', wrapText: true };
      for (let k = c1; k <= c2; k++) ws.getCell(r, k).border = box;
      if (j % 2 === 0) for (let k = c1; k <= c2; k++) ws.getCell(r, k).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BAND } };
    });
  });

  const hr = 9;
  const heads = ['S.No', 'KRA / Measurement', 'Frequency', 'Target', 'Marks', 'Type', ...days.map((d) => d.n), 'Total', 'Remarks'];
  heads.forEach((h, i) => {
    const c = ws.getCell(hr, i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 9 };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = box;
  });
  ws.getRow(hr).height = 22;
  days.forEach((d, i) => {
    if (d.sun) ws.getCell(hr, 7 + i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF64748B' } };
  });

  let r = hr + 1;
  let lastSection = null;
  for (const row of sheet.rows) {
    const it = row.item;
    const sec = it.section || '-';
    if (sec !== lastSection) {
      lastSection = sec;
      ws.mergeCells(r, 1, r, lastCol);
      const c = ws.getCell(r, 1);
      const s = sheet.sections[sec] || {};
      c.value = `${it.category && sec !== 'C' ? it.category : SECTION_LABEL[sec] || sec}   (${s.marks || 0} marks)`;
      c.font = { bold: true, size: 10, color: { argb: NAVY } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BAND } };
      c.border = box;
      r += 1;
    }
    const vals = [
      it.sno || '', `${it.key_area}${it.measurement ? `\n${it.measurement}` : ''}`, cap(it.frequency), it.target_text || '',
      it.marks, TYPE_LABEL[it.input_type] || it.input_type,
      ...days.map((d) => (row.days[d.iso] ? row.days[d.iso].text : '')),
      row.marks_got, row.note || (row.pending ? `${row.pending} waiting for review` : '')
    ];
    vals.forEach((v, i) => {
      const c = ws.getCell(r, i + 1);
      c.value = v;
      c.border = box;
      c.font = { size: 9 };
      c.alignment = { vertical: 'middle', wrapText: i === 1 || i === vals.length - 1, horizontal: i >= 4 && i < vals.length - 1 ? 'center' : 'left' };
      if (i >= 6 && i < 6 + days.length) {
        const st = row.days[days[i - 6].iso]?.state;
        if (days[i - 6].sun) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        if (st === 'missed') c.font = { size: 9, color: { argb: 'FFDC2626' }, bold: true };
        if (st === 'waiting' || st === 'pending') c.font = { size: 9, color: { argb: 'FFB45309' } };
      }
    });
    ws.getCell(r, 6 + days.length + 1).font = { size: 9, bold: true };
    ws.getRow(r).height = it.measurement ? 26 : 16;
    r += 1;
  }

  // totals
  r += 1;
  const addTotal = (label, got, of, bold) => {
    ws.mergeCells(r, 1, r, 4);
    ws.getCell(r, 1).value = label;
    ws.getCell(r, 5).value = of;
    ws.getCell(r, 6 + days.length + 1).value = got;
    for (const col of [1, 5, 6 + days.length + 1]) {
      const c = ws.getCell(r, col);
      c.font = { bold, size: 10, color: { argb: NAVY } };
      c.border = box;
      c.alignment = { horizontal: col === 1 ? 'right' : 'center' };
    }
    r += 1;
  };
  for (const [sec, s] of Object.entries(sheet.sections)) addTotal(`Section ${SECTION_LABEL[sec] || sec} total`, s.got, s.marks, false);
  addTotal('GRAND TOTAL', sheet.total, sheet.total_marks, true);
  if (!sheet.final) {
    ws.mergeCells(r, 1, r, lastCol);
    ws.getCell(r, 1).value = `Month not over: marks so far ${sheet.total} out of ${sheet.possible} possible up to ${sheet.cutoff}.`;
    ws.getCell(r, 1).font = { italic: true, size: 9, color: { argb: 'FFB45309' } };
    r += 1;
  }

  // signatures
  r += 2;
  const res = sheet.result || {};
  const sig = [
    ['PREPARED BY', a.full_name, ''],
    ['CHECKED BY', a.reviewer_name || '', res.reviewed_at ? `Reviewed ${fmtDate(res.reviewed_at)}` : ''],
    ['APPROVED BY', a.approver_name || '', res.state === 'approved' && res.approved_at ? `Approved ${fmtDate(res.approved_at)}` : '']
  ];
  const w = Math.floor(lastCol / 3);
  sig.forEach((s, i) => {
    const c1 = 1 + i * w;
    const c2 = i === 2 ? lastCol : c1 + w - 1;
    for (let k = 0; k < 3; k++) {
      ws.mergeCells(r + k, c1, r + k, c2);
      const c = ws.getCell(r + k, c1);
      c.value = s[k];
      c.alignment = { horizontal: 'center' };
      c.font = { bold: k === 0, size: k === 0 ? 10 : 9 };
    }
    for (let k = c1; k <= c2; k++) ws.getCell(r + 1, k).border = { top: thin };
  });

  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: hr }];
  return wb.xlsx.writeBuffer();
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
function statusText(sheet) {
  const st = sheet.result?.state || 'open';
  if (st === 'approved') return 'Approved';
  if (st === 'reviewed') return 'Reviewed, waiting for approval';
  return sheet.final ? 'Waiting for review' : 'In progress';
}

module.exports = { buildWorkbook };
