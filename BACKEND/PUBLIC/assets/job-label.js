/*
  * Identification label (50 x 50 mm, one per SFG bag) - one look for every place that
 * prints it: Planning Board > Print Label (QC PENDING) and the QC label PC
 * (qc_label_station.html: QC OK / QC HOLD / QC REJECT from the QC app).
 * No QR (owner, 18-Dec-2026): the status box at the bottom is the big part.
 * 19-Dec-2026 (owner): no "IDENTIFICATION LABEL" title, machine number bigger, all text bigger.
 * 24-Dec-2026 (owner): production date above the shift.
 * 26-Dec-2026 (owner): JMS entry person, QC person and print time in one thin line; Mould No small.
 *
 * The factory server draws the same label for direct printing (src/modules/jobLabels/
 * labelImage.js): change both.
 *
 * window.JmsJobLabel.documentHtml(labels, { autoPrint }) -> a full HTML page, one
 * label per 50 x 50 mm page. Labels come from the server (issueJobLabels).
 */
(function () {
  'use strict';

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const STATUS_CLASS = {
    'QC OK': 'st-ok',
    'QC HOLD': 'st-hold',
    'QC REWORK': 'st-rework',
    'QC REJECT': 'st-reject',
    'QC PENDING': 'st-pending'
  };

  const CSS = `
    @page { size: 50mm 50mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body { width: 50mm; margin: 0; padding: 0; background: #fff; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .label-sheet { width: 50mm; height: 50mm; position: relative; page-break-after: always; break-after: page; overflow: hidden; }
    .label-sheet:last-child { page-break-after: auto; break-after: auto; }
    .label { position: absolute; top: 1mm; left: 1mm; width: 48mm; height: 48mm; border: 1.3px solid #000; background: #fff; overflow: hidden;
      display: grid; grid-template-rows: 6.6mm 4.2mm 6.8mm 4.2mm 3.2mm 4.2mm 7mm 1fr; }
    .label.dated { grid-template-rows: 6.6mm 4.2mm 6.8mm 4.2mm 3.2mm 4.2mm 9mm 1fr; }
    .label.named { grid-template-rows: 6.6mm 4.2mm 6.8mm 4.2mm 3.2mm 4.2mm 7mm 3.2mm 1fr; }
    .label.dated.named { grid-template-rows: 6.6mm 4.2mm 6.8mm 4.2mm 3.2mm 4.2mm 9mm 3.2mm 1fr; }
    .row { display: grid; grid-template-columns: 14.8mm 1fr; border-bottom: 1px solid #000; min-height: 0; }
    .row > div { min-width: 0; padding: 0 .5mm; display: flex; align-items: center; overflow: hidden; }
    .k { border-right: 1px solid #000; font-size: 7.4px; font-weight: 900; white-space: nowrap; }
    .v { font-size: 9px; font-weight: 900; line-height: 1; white-space: nowrap; }
    .v.big { font-size: 15px; }
    .row.mc .k { font-size: 8.4px; }
    .v.wrap { white-space: normal; overflow-wrap: anywhere; line-height: 1.05; font-size: 8.6px; }
    .row.mno .k { font-size: 6.2px; }
    .row.mno .v { font-size: 7px; }
    .names { display: grid; border-bottom: 1px solid #000; min-height: 0; }
    .names > div { min-width: 0; padding: 0 .4mm; border-right: 1px solid #000; display: flex; align-items: center; overflow: hidden; }
    .names > div:last-child { border-right: 0; }
    .names .v { flex: 1; min-width: 0; text-align: center; font-size: 8.6px; }
    .info { display: grid; grid-template-columns: 1fr 1.25fr 1fr; border-bottom: 1px solid #000; min-height: 0; }
    .info > div { min-width: 0; border-right: 1px solid #000; display: flex; flex-direction: column; justify-content: center; align-items: center; overflow: hidden; padding: 0 .3mm; }
    .info > div:last-child { border-right: 0; }
    .info .ik { font-size: 6.6px; font-weight: 900; line-height: 1; white-space: nowrap; }
    .info .iv { font-size: 11px; font-weight: 900; line-height: 1.05; white-space: nowrap; }
    .info .iv.small { font-size: 8.6px; }
    .info .iv.date { font-size: 10.5px; margin: .3mm 0; }
    .status { display: flex; align-items: center; justify-content: center; min-height: 0; font-weight: 900; white-space: nowrap; letter-spacing: .3px; line-height: 1; }
    .st-ok { font-size: 7.4mm; }
    /* v1.288.0: HOLD prints black like REJECT (owner); REWORK has the double frame. */
    .st-hold { font-size: 6.6mm; background: #000; color: #fff; }
    .st-rework { font-size: 5.6mm; margin: .7mm; border: 1.1mm double #000; }
    .dated .st-rework { font-size: 5.1mm; margin: .4mm; }
    .st-reject { font-size: 5.6mm; background: #000; color: #fff; }
    .st-pending { font-size: 5mm; }
    .named .st-ok, .named .st-hold, .named .st-reject { font-size: 5.6mm; }
    .named .st-rework { font-size: 4.6mm; margin: .4mm; border: .5mm solid #000; }
    /* Separator: printed before each machine's labels (Print STD Label page). */
    .label.sep { grid-template-rows: 8mm 14mm 13mm 1fr; text-align: center; }
    .sep > div { min-width: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 0 1mm; font-weight: 900; line-height: 1; white-space: nowrap; }
    .sep .st { background: #000; color: #fff; font-size: 3.6mm; letter-spacing: .4px; }
    .sep .sl { font-size: 9mm; }
    .sep .sm { font-size: 6mm; border-top: 1px solid #000; border-bottom: 1px solid #000; }
    .sep .sn { font-size: 5mm; }
  `;

  function separatorHtml(l) {
    const n = Number(l.labels) || 0;
    return `
      <section class="label sep">
        <div class="st">NEXT MACHINE</div>
        <div class="v sl">${esc(l.line || '-')}</div>
        <div class="v sm">${esc(l.machine_name)}</div>
        <div class="sn">${n} LABEL${n === 1 ? '' : 'S'}</div>
      </section>`;
  }

  function cardHtml(l) {
    if (l.separator) return separatorHtml(l);
    const status = String(l.qc_status || 'QC PENDING').toUpperCase();
    const cls = STATUS_CLASS[status] || 'st-pending';
    const shift = String(l.shift_text || '').trim();
    // Production (DPR) date of QC labels, DD-MM-YYYY; Planning Board labels have none.
    const date = String(l.label_date || '').trim();
    // Qty cell: a full box shows the SFG std; pieces carried from the last check show as
    // new + carried (28+4); a part box shows its own qty.
    const carry = Number(l.carry_in) || 0;
    const qty = Number(l.label_qty) || 0;
    let qtyCell = `<span class="ik">SFG std</span><span class="iv">${esc(l.sfg_std_packing)}</span>`;
    if (carry > 0 && qty > carry) qtyCell = `<span class="ik">Qty${l.part_box ? ' (part)' : ''}</span><span class="iv small">${esc(qty - carry)}+${esc(carry)}</span>`;
    else if (l.part_box) qtyCell = `<span class="ik">Qty (part)</span><span class="iv">${esc(qty)}</span>`;
    // Who and when (QC labels, added when they are taken for printing). Widths follow the text.
    const who = l.print_time ? [`JMS: ${l.entry_by}`, `QC: ${l.qc_by}`, `Print ${l.print_time}`] : null;
    const names = who ? `
        <div class="names" style="grid-template-columns:${who.map((t) => `minmax(0,${t.length + 2}fr)`).join(' ')}">${who.map((t) => `<div><div class="v">${esc(t)}</div></div>`).join('')}</div>` : '';
    return `
      <section class="label${date ? ' dated' : ''}${who ? ' named' : ''}">
        <div class="row mc"><div class="k">M/C No:-</div><div class="v big">${esc(l.machine_name)}</div></div>
        <div class="row"><div class="k">Job No:-</div><div class="v">${esc(l.jc_no || l.plan_id)}</div></div>
        <div class="row"><div class="k">Item Name</div><div class="v wrap">${esc(l.item_name)}</div></div>
        <div class="row"><div class="k">Mould Name</div><div class="v">${esc(l.mould_name)}</div></div>
        <div class="row mno"><div class="k">Mould :-</div><div class="v">${esc(l.mould_no || l.mould_name)}</div></div>
        <div class="row"><div class="k">Color :-</div><div class="v">${esc(l.colour)}</div></div>
        <div class="info">
          <div>${qtyCell}</div>
          <div><span class="ik">${date ? 'Date / Shift' : 'Shift'}</span>${date ? `<span class="iv date">${esc(date)}</span>` : ''}<span class="iv small">${esc(shift)}</span></div>
          <div><span class="ik">Label</span><span class="iv${String(l.label_no).length + String(l.total_labels).length > 6 ? ' small' : ''}">${esc(l.label_no)}/${esc(l.total_labels)}</span></div>
        </div>${names}
        <div class="status ${cls}">${esc(status)}</div>
      </section>`;
  }

  function documentHtml(labels, opts) {
    const o = opts || {};
    const list = Array.isArray(labels) ? labels : [];
    const title = esc(o.title || (list[0] && (list[0].jc_no || list[0].plan_id)) || 'Labels');
    const pages = list.map((l) => `<div class="label-sheet">${cardHtml(l)}</div>`).join('');
    const print = o.autoPrint
      ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print();},300);});<\/script>'
      : '';
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Labels - ${title}</title><style>${CSS}</style></head><body>${pages}${print}</body></html>`;
  }

  // Shrink any text that does not fit its cell (long machine / item / mould names).
  // Run on the document the labels were written into, before printing.
  function fit(doc) {
    const d = doc || document;
    const view = d.defaultView || window;
    d.querySelectorAll('.label .v, .label .iv, .label .status').forEach((el) => {
      const wraps = el.classList.contains('wrap');
      let f = parseFloat(view.getComputedStyle(el).fontSize);
      let i = 0;
      const over = () => el.scrollWidth > el.clientWidth + 1 || (wraps && el.scrollHeight > el.clientHeight + 1);
      while (i++ < 40 && f > 4.5 && over()) { f -= 0.4; el.style.fontSize = f + 'px'; }
    });
  }

  window.JmsJobLabel = { cardHtml, documentHtml, fit, css: CSS };
})();
