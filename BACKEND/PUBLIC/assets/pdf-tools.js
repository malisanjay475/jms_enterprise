/* PDF Tools (pdf_tools.html) - our own versions of the iLovePDF tool set.
 *
 * Everything runs in the browser: pdf-lib (window.PDFLib, the @cantoo fork that can
 * encrypt / decrypt) writes PDFs, pdf.js (window.pdfjsLib) reads and draws pages, JSZip
 * packs several outputs into one download. Word / PowerPoint / Excel helpers are loaded
 * only when a tool needs them. Nothing is uploaded, except Protect PDF on a plain-http
 * page (no Web Crypto there), which asks POST /api/pdf-tools/protect to encrypt instead.
 *
 * Layout: helpers -> tool catalogue (TOOLS) -> shared UI pieces (file picker, page
 * thumbnails, result) -> one function per tool -> page editor (Edit / Sign / Redact) -> boot.
 */
(function () {
  'use strict';

  const VENDOR = '/assets/vendor/pdf-tools/';
  const { PDFDocument, StandardFonts, rgb, degrees } = window.PDFLib;
  const pdfjsLib = window.pdfjsLib;
  pdfjsLib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.js';
  // isEvalSupported off: the app CSP has no 'unsafe-eval', so pdf.js should not even try new Function()
  const PDFJS_OPTS = { cMapUrl: VENDOR + 'cmaps/', cMapPacked: true, standardFontDataUrl: VENDOR + 'standard_fonts/', isEvalSupported: false };

  /* ------------------------------------------------------------------ helpers */
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const baseName = (name) => String(name || 'file').replace(/\.[^.]+$/, '');
  const fmtSize = (b) => b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const A4 = [595.28, 841.89];
  const LETTER = [612, 792];

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[data-src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src; s.dataset.src = src;
      s.onload = () => resolve(); s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }
  const needXlsx = () => window.XLSX ? Promise.resolve() : loadScript('/assets/vendor/jsdelivr/xlsx@0.18.5/xlsx.full.min.js');
  const needMammoth = () => window.mammoth ? Promise.resolve() : loadScript(VENDOR + 'mammoth.browser.min.js');
  const needPptx = () => window.PptxGenJS ? Promise.resolve() : loadScript(VENDOR + 'pptxgen.bundle.js');
  const needPptxPreview = () => window.pptxPreview ? Promise.resolve() : loadScript(VENDOR + 'pptx-preview.umd.js?v=2');
  const needOcr = () => window.Tesseract ? Promise.resolve() : loadScript(VENDOR + 'ocr/tesseract.min.js');

  const readBytes = (file) => file.arrayBuffer().then((b) => new Uint8Array(b));
  const readDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  const readText = (file) => file.text();
  /** data: URL -> bytes without fetch() (the app CSP has no data: in connect-src). */
  function dataUrlBytes(url) { const b = atob(String(url).split(',')[1] || ''); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  const isPdf = (f) => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name);
  const isImage = (f) => /^image\//i.test(f.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name);

  function blobOf(bytes, type = 'application/pdf') { return bytes instanceof Blob ? bytes : new Blob([bytes], { type }); }
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  /** "1-3, 5, 8-" -> zero-based page indexes (in the order typed). Empty -> all pages. */
  function parseRanges(text, count) {
    const s = String(text || '').trim();
    if (!s) return Array.from({ length: count }, (_, i) => i);
    const out = [];
    for (const part of s.split(/[,;]+/)) {
      const p = part.trim(); if (!p) continue;
      const m = p.match(/^(\d*)\s*-\s*(\d*)$/);
      let a, b;
      if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : count; }
      else if (/^\d+$/.test(p)) { a = b = +p; }
      else throw new Error(`"${p}" is not a page number or range (use e.g. 1-3, 5, 8-)`);
      if (a < 1 || b < 1 || a > count || b > count) throw new Error(`Page ${Math.max(a, b)} does not exist - this PDF has ${count} pages`);
      if (a <= b) for (let i = a; i <= b; i++) out.push(i - 1); else for (let i = a; i >= b; i--) out.push(i - 1);
    }
    return out;
  }
  /** Same, but keeps each comma-separated group apart: "1-3,4-6" -> [[0,1,2],[3,4,5]] */
  function parseRangeGroups(text, count) {
    return String(text || '').split(/[,;]+/).map((p) => p.trim()).filter(Boolean).map((p) => parseRanges(p, count));
  }

  /* -------- opening PDFs (pdf-lib for writing, pdf.js for drawing); passwords asked once */
  const passwords = new WeakMap(); // File -> password that opened it
  async function libDoc(file, bytes) {
    bytes = bytes || await readBytes(file);
    try { return await PDFDocument.load(bytes, { updateMetadata: false }); }
    catch (e) {
      if (!/encrypt/i.test(String(e && e.message))) throw new Error(`${file.name}: this file is damaged or is not a PDF (${e.message}). Try Repair PDF.`);
    }
    // Encrypted: an owner-only password opens with "", else ask the user.
    const tries = [passwords.get(file), ''].filter((p) => p != null);
    for (const pw of tries) { try { const d = await PDFDocument.load(bytes, { password: pw, updateMetadata: false }); passwords.set(file, pw); return d; } catch (_) { /* next */ } }
    for (;;) {
      const pw = window.prompt(`"${file.name}" is password protected. Enter its password:`);
      if (pw == null) throw new Error(`${file.name}: password needed`);
      try { const d = await PDFDocument.load(bytes, { password: pw, updateMetadata: false }); passwords.set(file, pw); return d; }
      catch (_) { alert('Wrong password, try again.'); }
    }
  }
  async function jsDoc(file, bytes) {
    bytes = bytes || await readBytes(file);
    const open = (password) => pdfjsLib.getDocument({ data: bytes.slice(), password, ...PDFJS_OPTS }).promise;
    try { return await open(passwords.get(file)); }
    catch (e) {
      if (e && e.name === 'PasswordException') {
        for (;;) {
          const pw = window.prompt(`"${file.name}" is password protected. Enter its password:`);
          if (pw == null) throw new Error(`${file.name}: password needed`);
          try { const d = await open(pw); passwords.set(file, pw); return d; } catch (_) { alert('Wrong password, try again.'); }
        }
      }
      throw new Error(`${file.name}: could not read this PDF (${e.message})`);
    }
  }

  /** Draw page n (1-based) of a pdf.js doc on a new canvas. */
  async function renderPage(doc, n, scale, opts = {}) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale, rotation: ((page.rotate || 0) + (opts.extraRotate || 0)) % 360 });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width)); c.height = Math.max(1, Math.round(vp.height));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp, intent: opts.intent || 'display' }).promise;
    page.cleanup();
    return c;
  }
  const canvasBlob = (c, type = 'image/jpeg', q = 0.9) => new Promise((r) => c.toBlob(r, type, q));
  async function canvasBytes(c, type, q) { return new Uint8Array(await (await canvasBlob(c, type, q)).arrayBuffer()); }

  /** Any image file -> { bytes, type: 'jpg'|'png', w, h } that pdf-lib can embed. */
  async function imageForPdf(file, opts = {}) {
    const url = await readDataUrl(file);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(file.name + ': not a readable image')); i.src = url; });
    const plainJpg = /jpe?g$/i.test(file.type) && !opts.filter;
    const plainPng = /png$/i.test(file.type) && !opts.filter;
    if (plainJpg || plainPng) return { bytes: await readBytes(file), type: plainJpg ? 'jpg' : 'png', w: img.naturalWidth, h: img.naturalHeight };
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0);
    if (opts.filter) applyScanFilter(c, opts.filter);
    return { bytes: await canvasBytes(c, 'image/jpeg', 0.88), type: 'jpg', w: c.width, h: c.height };
  }
  function applyScanFilter(c, filter) {
    const ctx = c.getContext('2d'); const d = ctx.getImageData(0, 0, c.width, c.height); const p = d.data;
    for (let i = 0; i < p.length; i += 4) {
      const g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
      let v = g;
      if (filter === 'bw') v = g > 150 ? 255 : (g < 90 ? 0 : (g - 90) * 4.25);
      else if (filter === 'enhance') { v = null; for (let k = 0; k < 3; k++) p[i + k] = Math.max(0, Math.min(255, (p[i + k] - 128) * 1.35 + 150)); }
      if (v != null) p[i] = p[i + 1] = p[i + 2] = v;
    }
    ctx.putImageData(d, 0, 0);
  }

  /** Text for a pdf-lib standard font; falls back to an image when it has non-Latin letters. */
  function winAnsiSafe(text) { return /^[\x20-\x7E -ÿ\n\r\t]*$/.test(text); }
  function textImage(text, sizePx, color, bold) {
    const c = document.createElement('canvas'); const ctx = c.getContext('2d'); const scale = 3;
    const font = `${bold ? '700 ' : ''}${sizePx * scale}px "Noto Sans", Arial, sans-serif`;
    ctx.font = font;
    const lines = String(text).split('\n');
    const w = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));
    const lh = sizePx * scale * 1.15;
    c.width = Math.ceil(w) + 4; c.height = Math.ceil(lh * lines.length) + 4;
    ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'top';
    lines.forEach((l, i) => ctx.fillText(l, 2, 2 + i * lh));
    return { canvas: c, w: c.width / scale, h: c.height / scale };
  }
  function hexRgb(hex) { const m = String(hex || '#000000').replace('#', ''); const n = parseInt(m.length === 3 ? m.split('').map((x) => x + x).join('') : m, 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); }

  async function zipBlob(files) { // files: [{name, data}]
    const zip = new window.JSZip();
    const used = new Set();
    for (const f of files) {
      let n = f.name, k = 2;
      while (used.has(n)) n = f.name.replace(/(\.[^.]+)?$/, ` (${k++})$1`);
      used.add(n); zip.file(n, f.data);
    }
    return zip.generateAsync({ type: 'blob' });
  }
  /** Save a pdf-lib doc to bytes, compact. */
  const savePdf = (doc) => doc.save({ useObjectStreams: true });

  /* --------------------------------------------------------------- catalogue */
  const CATS = [
    { id: 'organize', label: 'Organize PDF', color: '#e5322d' },
    { id: 'optimize', label: 'Optimize PDF', color: '#2e9e4f' },
    { id: 'to', label: 'Convert to PDF', color: '#d68910' },
    { id: 'from', label: 'Convert from PDF', color: '#2f6fd6' },
    { id: 'edit', label: 'Edit PDF', color: '#8a3fd1' },
    { id: 'security', label: 'PDF Security', color: '#16697a' },
    { id: 'smart', label: 'PDF Intelligence', color: '#b03a7a' }
  ];
  const T = (id, cat, name, icon, desc, extra) => Object.assign({ id, cat, name, icon, desc }, extra || {});
  const TOOLS = [
    T('merge', 'organize', 'Merge PDF', 'bi-union', 'Join several PDFs into one, in your order.'),
    T('split', 'organize', 'Split PDF', 'bi-scissors', 'Cut a PDF by page ranges or every N pages.'),
    T('remove', 'organize', 'Remove pages', 'bi-file-earmark-minus', 'Delete the pages you do not need.'),
    T('extract', 'organize', 'Extract pages', 'bi-file-earmark-arrow-up', 'Copy chosen pages into a new PDF.'),
    T('organize', 'organize', 'Organize PDF', 'bi-grid-3x3-gap', 'Reorder, rotate, delete or add pages.'),
    T('scan', 'organize', 'Scan to PDF', 'bi-camera', 'Turn phone camera photos into a PDF.'),
    T('compress', 'optimize', 'Compress PDF', 'bi-file-zip', 'Make the file smaller for WhatsApp and email.'),
    T('repair', 'optimize', 'Repair PDF', 'bi-bandaid', 'Rebuild a damaged PDF so it opens again.'),
    T('ocr', 'optimize', 'OCR PDF', 'bi-fonts', 'Make scanned PDFs searchable and copyable.'),
    T('jpg2pdf', 'to', 'JPG to PDF', 'bi-file-earmark-image', 'Turn photos and images into a PDF.'),
    T('word2pdf', 'to', 'Word to PDF', 'bi-file-earmark-word', 'Convert a .docx document to PDF.'),
    T('ppt2pdf', 'to', 'PowerPoint to PDF', 'bi-file-earmark-slides', 'Convert .pptx slides to PDF, one per page.'),
    T('excel2pdf', 'to', 'Excel to PDF', 'bi-file-earmark-excel', 'Convert spreadsheet sheets to PDF.'),
    T('html2pdf', 'to', 'HTML to PDF', 'bi-filetype-html', 'Turn a web page or HTML into a PDF.'),
    T('pdf2jpg', 'from', 'PDF to JPG', 'bi-images', 'Save every page as a JPG or PNG picture.'),
    T('pdf2word', 'from', 'PDF to Word', 'bi-file-earmark-word', 'Get the text out into an editable .docx.'),
    T('pdf2ppt', 'from', 'PDF to PowerPoint', 'bi-file-earmark-slides', 'Make a .pptx with one slide per page.'),
    T('pdf2excel', 'from', 'PDF to Excel', 'bi-file-earmark-spreadsheet', 'Pull tables out into an .xlsx sheet.'),
    T('pdf2md', 'from', 'PDF to Markdown', 'bi-markdown', 'Get the text as Markdown, with headings and lists.'),
    T('pdfa', 'from', 'PDF to PDF/A', 'bi-archive', 'Long-term archive PDF that portals ask for.'),
    T('rotate', 'edit', 'Rotate PDF', 'bi-arrow-clockwise', 'Turn all pages or only some of them.'),
    T('pagenumbers', 'edit', 'Page numbers', 'bi-123', 'Add page numbers in your position and style.'),
    T('watermark', 'edit', 'Watermark', 'bi-droplet-half', 'Stamp text or a logo over the pages.'),
    T('crop', 'edit', 'Crop PDF', 'bi-crop', 'Cut away margins or keep only one area.'),
    T('edit', 'edit', 'Edit PDF', 'bi-pencil-square', 'Add text, shapes, highlights, images or drawing.'),
    T('forms', 'edit', 'PDF Forms', 'bi-ui-checks', 'Fill in the fields of a fillable PDF.'),
    T('unlock', 'security', 'Unlock PDF', 'bi-unlock', 'Remove the password from a PDF.'),
    T('protect', 'security', 'Protect PDF', 'bi-lock', 'Add a password and block printing or copying.'),
    T('sign', 'security', 'Sign PDF', 'bi-pen', 'Draw, type or upload your signature.'),
    T('redact', 'security', 'Redact PDF', 'bi-eraser-fill', 'Black out text and pictures for good.'),
    T('compare', 'security', 'Compare PDF', 'bi-layout-split', 'See what changed between two versions.'),
    T('summarize', 'smart', 'AI Summarizer', 'bi-stars', 'Short summary of a long PDF.', { soon: 'Needs the AI service and would send the file outside the factory - waiting for approval.' }),
    T('translate', 'smart', 'Translate PDF', 'bi-translate', 'Translate a PDF and keep its layout.', { soon: 'Needs an online translation service - waiting for approval.' })
  ];
  const TOOL = Object.fromEntries(TOOLS.map((t) => [t.id, t]));
  const catOf = (t) => CATS.find((c) => c.id === t.cat);

  /* --------------------------------------------------------------- home grid */
  let activeCat = 'all';
  function renderHome() {
    const q = $('#q').value.trim().toLowerCase();
    const count = (cat) => TOOLS.filter((t) => cat === 'all' || t.cat === cat).length;
    $('#cats').innerHTML = [{ id: 'all', label: 'All' }].concat(CATS).map((c) => `<button class="chip${activeCat === c.id ? ' on' : ''}" data-cat="${c.id}">${esc(c.label)}<span class="n">${count(c.id)}</span></button>`).join('');
    const html = CATS.filter((c) => activeCat === 'all' || activeCat === c.id).map((c) => {
      const items = TOOLS.filter((t) => t.cat === c.id && (!q || (t.name + ' ' + t.desc).toLowerCase().includes(q)));
      if (!items.length) return '';
      return `<section class="catsec"><h2><span class="dot" style="background:${c.color}"></span>${esc(c.label)} <small>${items.length} tool${items.length > 1 ? 's' : ''}</small></h2><div class="grid">${items.map((t) => `
        <button class="tool${t.soon ? ' off' : ''}" data-tool="${t.id}" title="${esc(t.soon ? 'Coming soon: ' + t.soon : t.desc)}"${t.soon ? ' aria-disabled="true"' : ''}>
          <div class="top"><div class="ic" style="background:${c.color}"><i class="bi ${t.icon}"></i></div><b>${esc(t.name)}</b></div>
          <span class="d">${esc(t.desc)}</span>${t.soon ? '<span class="soon">SOON</span>' : ''}
        </button>`).join('')}</div></section>`;
    }).join('');
    $('#list').innerHTML = html || '<div class="empty"><i class="bi bi-search" style="font-size:26px"></i><div style="margin-top:6px">No tool matches your search.</div></div>';
  }

  /* ---------------------------------------------------------------- routing */
  function route() {
    const id = (location.hash || '').replace('#', '');
    const t = TOOL[id];
    if (!t || t.soon) {
      const cat = new URLSearchParams(location.search).get('cat');
      if (cat && CATS.some((c) => c.id === cat)) activeCat = cat;
      $('#home').hidden = false; $('#view').hidden = true; $('#view').innerHTML = '';
      renderHome();
      return;
    }
    $('#home').hidden = true; $('#view').hidden = false;
    openTool(t);
  }

  function openTool(t) {
    const c = catOf(t);
    const v = $('#view');
    v.innerHTML = `
      <button class="back" id="back"><i class="bi bi-arrow-left"></i> All PDF tools</button>
      <div class="head"><div class="grow"><h1><i class="bi ${t.icon}" style="color:${c.color}"></i> ${esc(t.name)}</h1><div class="sub">${esc(t.desc)}</div></div></div>
      <div class="tv"><div class="panel" id="main"></div><div class="panel side" id="side"></div></div>`;
    $('#back').onclick = () => { location.hash = ''; };
    document.title = t.name + ' · PDF Tools · JMS OCEAN';
    const ctx = makeCtx(t);
    Promise.resolve().then(() => RUN[t.id](ctx)).catch((e) => ctx.fail(e));
  }

  /* ------------------------------------------------------ shared UI pieces */
  function makeCtx(tool) {
    const main = $('#main'), side = $('#side');
    const ctx = {
      tool, main, side,
      fail(e) { console.error(e); const box = h(`<div class="err"><i class="bi bi-exclamation-triangle"></i> ${esc(e && e.message ? e.message : e)}</div>`); side.querySelectorAll('.err').forEach((x) => x.remove()); side.appendChild(box); ctx.busy(false); },
      clearErr() { side.querySelectorAll('.err').forEach((x) => x.remove()); },
      busy(on, label) {
        const b = side.querySelector('.go');
        if (b) { b.disabled = !!on; if (on) { b.dataset.t = b.dataset.t || b.innerHTML; b.innerHTML = `<i class="bi bi-hourglass-split"></i> ${esc(label || 'Working…')}`; } else if (b.dataset.t) b.innerHTML = b.dataset.t; }
        let p = side.querySelector('.prog');
        if (on && !p) { p = h('<div class="prog"><div></div></div>'); side.appendChild(p); }
        if (!on && p) p.remove();
      },
      progress(frac) { const p = side.querySelector('.prog > div'); if (p) p.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%'; },
      /** Build the right-hand options panel. body = html; go = button label; onGo = async fn */
      sidePanel(body, go, onGo) {
        side.innerHTML = `<h3>Options</h3>${body}<button class="btn pri go">${go}</button>`;
        side.querySelector('.go').onclick = async () => {
          ctx.clearErr(); ctx.busy(true);
          try { await onGo(); } catch (e) { ctx.fail(e); return; }
          ctx.busy(false);
        };
      },
      /** Show the finished file(s). outs: [{name, blob}] ; zipName when several */
      result(outs, opts = {}) {
        const total = outs.reduce((s, o) => s + o.blob.size, 0);
        const many = outs.length > 1;
        main.innerHTML = `<div class="result"><i class="bi bi-check-circle-fill big"></i>
          <h2>${esc(opts.title || 'Done!')}</h2>
          <div class="muted">${esc(opts.detail || (many ? `${outs.length} files · ${fmtSize(total)}` : `${outs[0].name} · ${fmtSize(total)}`))}</div>
          ${opts.extraHtml || ''}
          <div class="dl"></div></div>`;
        const dl = main.querySelector('.dl');
        const btn = (label, cls, fn) => { const b = h(`<button class="btn ${cls}">${label}</button>`); b.onclick = fn; dl.appendChild(b); return b; };
        if (many && opts.noZip) {
          outs.forEach((o, i) => btn(`<i class="bi bi-download"></i> ${esc(o.name)}`, i === 0 ? 'pri' : '', () => download(o.blob, o.name)));
        } else if (many) {
          btn(`<i class="bi bi-download"></i> Download all (.zip)`, 'pri', async () => download(await zipBlob(outs.map((o) => ({ name: o.name, data: o.blob }))), opts.zipName || 'pdf-tools.zip'));
          if (outs.length <= 12) outs.forEach((o) => btn(`<i class="bi bi-file-earmark"></i> ${esc(o.name)}`, 'sm', () => download(o.blob, o.name)));
        } else {
          btn(`<i class="bi bi-download"></i> Download ${esc(outs[0].name)}`, 'pri', () => download(outs[0].blob, outs[0].name));
          if (/pdf/.test(outs[0].blob.type)) btn('<i class="bi bi-eye"></i> Open', '', () => window.open(URL.createObjectURL(outs[0].blob), '_blank'));
        }
        btn('<i class="bi bi-arrow-counterclockwise"></i> Start again', '', () => openTool(tool));
        side.querySelectorAll('.go').forEach((b) => { b.disabled = true; });
        if (!opts.noAutoDownload && !many) download(outs[0].blob, outs[0].name);
      }
    };
    return ctx;
  }

  /** Drop zone + list of picked files. Calls onChange(files) whenever the list changes. */
  function filePicker(ctx, opts) {
    const { accept = '.pdf,application/pdf', multiple = false, label = 'Select PDF file', note = '', capture = false, onChange, listThumbs = true } = opts;
    let files = [];
    const wrap = h(`<div>
      <div class="drop" tabindex="0"><i class="bi bi-cloud-arrow-up"></i><b>${esc(label)}</b><span class="muted">or drop ${multiple ? 'files' : 'a file'} here</span>
      ${note ? `<div class="muted" style="margin-top:6px;font-size:12px">${note}</div>` : ''}</div>
      <input type="file" hidden accept="${esc(accept)}" ${multiple ? 'multiple' : ''} ${capture ? 'capture="environment"' : ''}>
      <div class="flist" style="margin-top:10px"></div></div>`);
    const input = wrap.querySelector('input'), drop = wrap.querySelector('.drop'), list = wrap.querySelector('.flist');
    const accepts = (f) => accept.split(',').some((a) => { a = a.trim().toLowerCase(); if (!a) return false; if (a.startsWith('.')) return f.name.toLowerCase().endsWith(a); if (a.endsWith('/*')) return (f.type || '').startsWith(a.slice(0, -1)); return f.type === a; });
    const add = (fl) => {
      const ok = Array.from(fl).filter(accepts);
      if (!ok.length && fl.length) { ctx.fail(new Error('That file type is not used by this tool.')); return; }
      ctx.clearErr();
      files = multiple ? files.concat(ok) : ok.slice(0, 1);
      draw(); onChange && onChange(files.slice());
    };
    drop.onclick = () => input.click();
    drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
    input.onchange = () => { add(input.files); input.value = ''; };
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => add(e.dataTransfer.files));
    function draw() {
      drop.classList.toggle('mini', files.length > 0);
      drop.querySelector('b').textContent = files.length ? (multiple ? 'Add more files' : 'Change file') : label;
      list.innerHTML = '';
      files.forEach((f, i) => {
        const row = h(`<div class="fitem"><span class="thumb"></span><div class="nm">${esc(f.name)}<small>${fmtSize(f.size)}</small></div>
          ${multiple ? `<button class="btn sm" data-a="up" title="Move up" ${i === 0 ? 'disabled' : ''}><i class="bi bi-arrow-up"></i></button><button class="btn sm" data-a="down" title="Move down" ${i === files.length - 1 ? 'disabled' : ''}><i class="bi bi-arrow-down"></i></button>` : ''}
          <button class="btn sm" data-a="x" title="Remove"><i class="bi bi-x-lg"></i></button></div>`);
        row.onclick = (e) => {
          const a = e.target.closest('button')?.dataset.a; if (!a) return;
          if (a === 'x') files.splice(i, 1);
          if (a === 'up') [files[i - 1], files[i]] = [files[i], files[i - 1]];
          if (a === 'down') [files[i + 1], files[i]] = [files[i], files[i + 1]];
          draw(); onChange && onChange(files.slice());
        };
        list.appendChild(row);
        if (listThumbs) fileThumb(f).then((el) => { if (el) row.querySelector('.thumb').replaceWith(el); }).catch(() => {});
      });
    }
    ctx.main.appendChild(wrap);
    return { get files() { return files.slice(); }, el: wrap, add };
  }
  const thumbCache = new WeakMap();
  async function fileThumb(f) {
    if (thumbCache.has(f)) return thumbCache.get(f).cloneNode();
    let img = null;
    if (isImage(f)) { img = new Image(); img.src = await readDataUrl(f); } // data: - the app CSP allows data: images, not blob:
    else if (isPdf(f)) {
      if (f.size > 40 * 1048576) return null;
      try { const d = await pdfjsLib.getDocument({ data: await readBytes(f), password: passwords.get(f), ...PDFJS_OPTS }).promise; const c = await renderPage(d, 1, 0.25); img = new Image(); img.src = c.toDataURL('image/jpeg', 0.7); d.destroy(); } catch (_) { return null; }
    }
    if (img) thumbCache.set(f, img);
    return img ? img.cloneNode() : null;
  }

  /** Thumbnails of every page of one PDF. mode: 'select' | 'organize'. Returns a controller. */
  async function pageGrid(ctx, file, opts = {}) {
    const doc = await jsDoc(file);
    const n = doc.numPages;
    const grid = h('<div class="thumbs"></div>');
    const info = h(`<div class="muted" style="margin:10px 0 6px">${esc(file.name)} · ${n} page${n > 1 ? 's' : ''}${opts.hint ? ' · ' + esc(opts.hint) : ''}</div>`);
    const into = opts.into || ctx.main; into.innerHTML = ''; into.appendChild(info); into.appendChild(grid);
    const pages = []; // {idx, rot, sel, del, el, blank}
    for (let i = 0; i < n; i++) {
      const el = h(`<div class="th" data-i="${i}"><img alt=""><div class="no">Page ${i + 1}</div></div>`);
      grid.appendChild(el);
      pages.push({ idx: i, rot: 0, sel: false, el, src: file });
    }
    const scale = n > 60 ? 0.18 : 0.3;
    (async () => {
      for (let i = 0; i < n; i++) {
        try { const c = await renderPage(doc, i + 1, scale); pages[i].el.querySelector('img').src = c.toDataURL('image/jpeg', 0.7); } catch (_) { /* leave empty */ }
        if (i % 8 === 7) await sleep(0);
      }
    })();
    const ctl = { doc, pages, grid, count: n, onChange: null };
    grid.addEventListener('click', (e) => {
      const th = e.target.closest('.th'); if (!th) return;
      const p = pages.find((x) => x.el === th); if (!p) return;
      const act = e.target.closest('button')?.dataset.a;
      if (act === 'rot') { p.rot = (p.rot + 90) % 360; th.querySelector('img').style.transform = `rotate(${p.rot}deg)`; }
      else if (act === 'del') { p.del = !p.del; th.classList.toggle('del', p.del); }
      else if (opts.selectable) { p.sel = !p.sel; th.classList.toggle(opts.selClass || 'sel', p.sel); }
      ctl.onChange && ctl.onChange();
    });
    ctl.setSelected = (idxs) => { const s = new Set(idxs); pages.forEach((p) => { p.sel = s.has(p.idx); p.el.classList.toggle(opts.selClass || 'sel', p.sel); }); };
    ctl.selected = () => pages.filter((p) => p.sel).map((p) => p.idx);
    return ctl;
  }

  /* ================================================================= TOOLS */
  const RUN = {};

  /* ---- Merge */
  RUN.merge = (ctx) => {
    const fp = filePicker(ctx, { multiple: true, label: 'Select PDF files', note: 'Use the arrows to set the order. Images (JPG/PNG) can be added too.', accept: '.pdf,application/pdf,image/*' });
    ctx.sidePanel(`<div class="note info">Files are joined top to bottom.</div>
      <label class="chk"><input type="checkbox" id="o-bm" checked> Blank page between files with odd page counts (for double-sided printing)</label>`, 'Merge PDF <i class="bi bi-arrow-right"></i>', async () => {
      const files = fp.files;
      if (files.length < 2) throw new Error('Pick at least two files to merge.');
      const out = await PDFDocument.create();
      const pad = $('#o-bm').checked;
      for (let i = 0; i < files.length; i++) {
        const f = files[i]; ctx.progress(i / files.length);
        if (isImage(f)) { await addImagePage(out, f, { size: 'fit', margin: 0 }); }
        else { const src = await libDoc(f); const pages = await out.copyPages(src, src.getPageIndices()); pages.forEach((p) => out.addPage(p)); }
        if (pad && i < files.length - 1 && out.getPageCount() % 2 === 1) { const last = out.getPage(out.getPageCount() - 1); out.addPage([last.getWidth(), last.getHeight()]); }
      }
      ctx.result([{ name: 'merged.pdf', blob: blobOf(await savePdf(out)) }], { detail: `${files.length} files · ${out.getPageCount()} pages` });
    });
  };
  async function addImagePage(doc, file, o = {}) {
    const im = await imageForPdf(file, { filter: o.filter });
    const emb = im.type === 'png' ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
    let pw, ph;
    const m = o.margin || 0;
    if (o.size === 'a4' || o.size === 'letter') {
      [pw, ph] = o.size === 'a4' ? A4 : LETTER;
      const land = o.orient === 'landscape' || (o.orient === 'auto' && im.w > im.h);
      if (land) [pw, ph] = [ph, pw];
    } else { pw = im.w * 0.75 + 2 * m; ph = im.h * 0.75 + 2 * m; } // 96 dpi px -> pt
    const page = doc.addPage([pw, ph]);
    const s = Math.min((pw - 2 * m) / im.w, (ph - 2 * m) / im.h);
    const w = im.w * s, hgt = im.h * s;
    page.drawImage(emb, { x: (pw - w) / 2, y: (ph - hgt) / 2, width: w, height: hgt });
    return page;
  }

  /* ---- Split */
  RUN.split = (ctx) => {
    const area = h('<div></div>');
    const fp = filePicker(ctx, { onChange: async (fs) => { area.innerHTML = ''; if (fs[0]) await pageGrid(ctx, fs[0], { hint: 'preview', into: area }).catch((e) => ctx.fail(e)); } });
    ctx.main.appendChild(area);
    ctx.sidePanel(`
      <div class="fld"><label class="l">Split mode</label><div class="seg" id="o-mode">
        <button class="btn sm on" data-v="ranges">Custom ranges</button><button class="btn sm" data-v="every">Every N pages</button><button class="btn sm" data-v="all">Every page</button></div></div>
      <div class="fld" id="f-ranges"><label class="l">Ranges</label><input type="text" id="o-ranges" placeholder="1-3, 4-6, 7-">
        <div class="hint">Each comma part becomes one PDF.</div></div>
      <div class="fld" id="f-every" hidden><label class="l">Pages per file</label><input type="number" id="o-every" value="2" min="1"></div>
      <label class="chk"><input type="checkbox" id="o-one"> Put the ranges together in one PDF</label>`, 'Split PDF <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const src = await libDoc(f); const n = src.getPageCount();
      const mode = ctx.side.querySelector('#o-mode .on').dataset.v;
      let groups;
      if (mode === 'all') groups = Array.from({ length: n }, (_, i) => [i]);
      else if (mode === 'every') { const k = Math.max(1, +$('#o-every').value || 1); groups = []; for (let i = 0; i < n; i += k) groups.push(Array.from({ length: Math.min(k, n - i) }, (_, j) => i + j)); }
      else { groups = parseRangeGroups($('#o-ranges').value, n); if (!groups.length) throw new Error('Type the page ranges, e.g. 1-3, 4-6'); }
      if ($('#o-one').checked) groups = [groups.flat()];
      const outs = [];
      for (let g = 0; g < groups.length; g++) {
        ctx.progress(g / groups.length);
        const d = await PDFDocument.create();
        (await d.copyPages(src, groups[g])).forEach((p) => d.addPage(p));
        const lbl = groups[g].length === 1 ? `p${groups[g][0] + 1}` : `p${groups[g][0] + 1}-${groups[g][groups[g].length - 1] + 1}`;
        outs.push({ name: `${baseName(f.name)}_${groups.length === 1 && $('#o-one').checked ? 'selected' : lbl}.pdf`, blob: blobOf(await savePdf(d)) });
      }
      ctx.result(outs, { zipName: baseName(f.name) + '_split.zip' });
    });
    segment(ctx.side.querySelector('#o-mode'), (v) => { $('#f-ranges').hidden = v !== 'ranges'; $('#f-every').hidden = v !== 'every'; });
  };
  function segment(el, onPick) {
    el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; el.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); onPick && onPick(b.dataset.v); });
  }
  const segVal = (el) => el.querySelector('.on')?.dataset.v;

  /* ---- Remove / Extract pages (click thumbnails or type ranges) */
  function pickPagesTool(ctx, kind) {
    let grid = null;
    const isRemove = kind === 'remove';
    const area = h('<div></div>');
    filePicker(ctx, { onChange: async (fs) => { area.innerHTML = ''; grid = null; if (fs[0]) { try { grid = await pageGrid(ctx, fs[0], { into: area, selectable: true, selClass: isRemove ? 'del' : 'sel', hint: isRemove ? 'click the pages to delete' : 'click the pages to take out' }); grid.onChange = () => { $('#o-pages').value = toRanges(grid.selected()); }; } catch (e) { ctx.fail(e); } } } });
    ctx.main.appendChild(area);
    ctx.sidePanel(`
      <div class="fld"><label class="l">Pages to ${isRemove ? 'remove' : 'extract'}</label><input type="text" id="o-pages" placeholder="e.g. 2, 5-7">
        <div class="hint">Click thumbnails or type page numbers.</div></div>
      ${isRemove ? '' : '<label class="chk"><input type="checkbox" id="o-sep"> Each page as its own PDF</label>'}`,
    `${isRemove ? 'Remove' : 'Extract'} pages <i class="bi bi-arrow-right"></i>`, async () => {
      if (!grid) throw new Error('Pick a PDF first.');
      const f = grid.pages[0].src; const src = await libDoc(f); const n = src.getPageCount();
      const chosen = $('#o-pages').value.trim() ? parseRanges($('#o-pages').value, n) : [];
      if (!chosen.length) throw new Error('Choose at least one page.');
      const set = new Set(chosen);
      if (isRemove) {
        const keep = src.getPageIndices().filter((i) => !set.has(i));
        if (!keep.length) throw new Error('You cannot remove every page.');
        const d = await PDFDocument.create(); (await d.copyPages(src, keep)).forEach((p) => d.addPage(p));
        ctx.result([{ name: baseName(f.name) + '_removed.pdf', blob: blobOf(await savePdf(d)) }], { detail: `${set.size} page(s) removed · ${keep.length} left` });
      } else {
        const order = [...set].sort((a, b) => a - b);
        if ($('#o-sep').checked) {
          const outs = [];
          for (const i of order) { const d = await PDFDocument.create(); d.addPage((await d.copyPages(src, [i]))[0]); outs.push({ name: `${baseName(f.name)}_p${i + 1}.pdf`, blob: blobOf(await savePdf(d)) }); }
          ctx.result(outs, { zipName: baseName(f.name) + '_pages.zip' });
        } else {
          const d = await PDFDocument.create(); (await d.copyPages(src, order)).forEach((p) => d.addPage(p));
          ctx.result([{ name: baseName(f.name) + '_extract.pdf', blob: blobOf(await savePdf(d)) }], { detail: `${order.length} page(s)` });
        }
      }
    });
    $('#o-pages').addEventListener('input', () => { if (!grid) return; try { grid.setSelected(parseRanges($('#o-pages').value, grid.count)); } catch (_) { /* typing */ } });
  }
  function toRanges(idxs) {
    const s = [...idxs].sort((a, b) => a - b); const out = [];
    for (let i = 0; i < s.length; i++) { let j = i; while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++; out.push(i === j ? `${s[i] + 1}` : `${s[i] + 1}-${s[j] + 1}`); i = j; }
    return out.join(', ');
  }
  RUN.remove = (ctx) => pickPagesTool(ctx, 'remove');
  RUN.extract = (ctx) => pickPagesTool(ctx, 'extract');

  /* ---- Organize: drag to reorder, rotate, delete, add blank pages, add more files */
  RUN.organize = (ctx) => {
    const order = []; // {src: File, idx, rot, del, blank, el}
    const grid = h('<div class="thumbs" style="margin-top:12px"></div>');
    const fp = filePicker(ctx, { multiple: true, label: 'Select PDF file(s)', listThumbs: false, note: 'Pages of every file are added at the end. Drag pages to reorder.', onChange: async (fs) => {
      // add only new files
      const known = new Set(order.map((o) => o.src));
      for (const f of fs) {
        if (known.has(f)) continue;
        try {
          const d = await jsDoc(f);
          for (let i = 0; i < d.numPages; i++) {
            const it = { src: f, idx: i, rot: 0, del: false, el: null };
            order.push(it); it.el = cell(it); grid.appendChild(it.el);
            renderPage(d, i + 1, 0.28).then((c) => { it.el.querySelector('img').src = c.toDataURL('image/jpeg', 0.7); });
          }
        } catch (e) { ctx.fail(e); }
      }
      renumber();
    } });
    fp.el.querySelector('.flist').hidden = true;
    ctx.main.appendChild(grid);
    let dragging = null;
    function cell(it) {
      const el = h(`<div class="th" draggable="true"><div class="acts"><button data-a="rot" title="Rotate"><i class="bi bi-arrow-clockwise"></i></button><button data-a="blank" title="Insert blank page after"><i class="bi bi-file-earmark-plus"></i></button><button data-a="del" title="Delete / undo"><i class="bi bi-trash"></i></button></div><img alt=""><div class="no"></div></div>`);
      if (it.blank) { el.querySelector('img').replaceWith(h('<div style="height:140px;display:grid;place-items:center;color:#9bb;border:1px dashed #cdd">blank</div>')); }
      el.addEventListener('click', (e) => {
        const a = e.target.closest('button')?.dataset.a; if (!a) return;
        if (a === 'rot') { it.rot = (it.rot + 90) % 360; const im = el.querySelector('img'); if (im) im.style.transform = `rotate(${it.rot}deg)`; }
        if (a === 'del') { it.del = !it.del; el.classList.toggle('del', it.del); }
        if (a === 'blank') { const b = { blank: true, rot: 0, del: false }; b.el = cell(b); order.splice(order.indexOf(it) + 1, 0, b); el.after(b.el); renumber(); }
      });
      el.addEventListener('dragstart', () => { dragging = it; el.classList.add('drag'); });
      el.addEventListener('dragend', () => { el.classList.remove('drag'); dragging = null; renumber(); });
      el.addEventListener('dragover', (e) => {
        e.preventDefault(); if (!dragging || dragging === it) return;
        const r = el.getBoundingClientRect(); const after = e.clientX > r.left + r.width / 2;
        order.splice(order.indexOf(dragging), 1);
        order.splice(order.indexOf(it) + (after ? 1 : 0), 0, dragging);
        if (after) el.after(dragging.el); else el.before(dragging.el);
      });
      return el;
    }
    function renumber() { const multi = new Set(order.filter((o) => o.src).map((o) => o.src)).size > 1; order.forEach((o, i) => { o.el.querySelector('.no').textContent = o.blank ? `${i + 1} · blank` : `${i + 1}${multi ? ' · ' + baseName(o.src.name).slice(0, 12) + ' p' + (o.idx + 1) : ' · was p' + (o.idx + 1)}`; }); }
    ctx.sidePanel(`<div class="note info">Hover a page for rotate, blank page and delete buttons. Drag pages to change the order.</div>`, 'Save PDF <i class="bi bi-arrow-right"></i>', async () => {
      const live = order.filter((o) => !o.del);
      if (!live.length) throw new Error('There are no pages left.');
      const out = await PDFDocument.create(); const cache = new Map();
      let lastSize = A4;
      for (const o of live) {
        if (o.blank) { const p = out.addPage(lastSize); if (o.rot) p.setRotation(degrees(o.rot)); continue; }
        if (!cache.has(o.src)) cache.set(o.src, await libDoc(o.src));
        const [p] = await out.copyPages(cache.get(o.src), [o.idx]);
        out.addPage(p);
        if (o.rot) p.setRotation(degrees((p.getRotation().angle + o.rot) % 360));
        lastSize = [p.getWidth(), p.getHeight()];
      }
      const first = order.find((o) => o.src)?.src;
      ctx.result([{ name: baseName(first ? first.name : 'organized') + '_organized.pdf', blob: blobOf(await savePdf(out)) }], { detail: `${live.length} pages` });
    });
  };

  /* ---- Scan to PDF (phone camera) */
  RUN.scan = (ctx) => {
    const fp = filePicker(ctx, { multiple: true, accept: 'image/*', capture: true, label: 'Take photo / pick images', note: 'On a phone this opens the camera. Tap again for the next page.' });
    ctx.sidePanel(`
      <div class="fld"><label class="l">Look</label><div class="seg" id="o-f"><button class="btn sm on" data-v="">Colour</button><button class="btn sm" data-v="enhance">Bright</button><button class="btn sm" data-v="gray">Grey</button><button class="btn sm" data-v="bw">Black &amp; white</button></div></div>
      <div class="fld"><label class="l">Page size</label><select id="o-size"><option value="a4">A4</option><option value="fit">Same as photo</option><option value="letter">Letter</option></select></div>`, 'Make PDF <i class="bi bi-arrow-right"></i>', async () => {
      const files = fp.files; if (!files.length) throw new Error('Take or pick at least one photo.');
      const out = await PDFDocument.create(); const filter = segVal($('#o-f')) || null;
      for (let i = 0; i < files.length; i++) { ctx.progress(i / files.length); await addImagePage(out, files[i], { size: $('#o-size').value, orient: 'auto', margin: 0, filter }); }
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      ctx.result([{ name: `scan_${stamp}.pdf`, blob: blobOf(await savePdf(out)) }], { detail: `${files.length} page(s)` });
    });
    segment($('#o-f'));
  };

  /* ---- JPG to PDF */
  RUN.jpg2pdf = (ctx) => {
    const fp = filePicker(ctx, { multiple: true, accept: 'image/*,.jpg,.jpeg,.png,.webp,.gif,.bmp', label: 'Select images' });
    ctx.sidePanel(`
      <div class="fld"><label class="l">Page orientation</label><div class="seg" id="o-or"><button class="btn sm on" data-v="auto">Auto</button><button class="btn sm" data-v="portrait">Portrait</button><button class="btn sm" data-v="landscape">Landscape</button></div></div>
      <div class="fld"><label class="l">Page size</label><select id="o-size"><option value="a4">A4</option><option value="letter">US Letter</option><option value="fit">Same as image</option></select></div>
      <div class="fld"><label class="l">Margin</label><div class="seg" id="o-m"><button class="btn sm on" data-v="0">None</button><button class="btn sm" data-v="20">Small</button><button class="btn sm" data-v="45">Big</button></div></div>
      <label class="chk"><input type="checkbox" id="o-one" checked> Put all images in one PDF</label>`, 'Convert to PDF <i class="bi bi-arrow-right"></i>', async () => {
      const files = fp.files; if (!files.length) throw new Error('Pick at least one image.');
      const opt = { size: $('#o-size').value, orient: segVal($('#o-or')), margin: +segVal($('#o-m')) };
      if ($('#o-one').checked) {
        const out = await PDFDocument.create();
        for (let i = 0; i < files.length; i++) { ctx.progress(i / files.length); await addImagePage(out, files[i], opt); }
        ctx.result([{ name: (files.length === 1 ? baseName(files[0].name) : 'images') + '.pdf', blob: blobOf(await savePdf(out)) }]);
      } else {
        const outs = [];
        for (let i = 0; i < files.length; i++) { ctx.progress(i / files.length); const out = await PDFDocument.create(); await addImagePage(out, files[i], opt); outs.push({ name: baseName(files[i].name) + '.pdf', blob: blobOf(await savePdf(out)) }); }
        ctx.result(outs, { zipName: 'images_pdf.zip' });
      }
    });
    ['#o-or', '#o-m'].forEach((s) => segment($(s)));
  };

  /* ---- Compress: re-save compactly, or redraw pages as JPEG at lower resolution */
  RUN.compress = (ctx) => {
    const fp = filePicker(ctx, { multiple: true });
    ctx.sidePanel(`
      <div class="fld"><label class="l">Compression level</label>
        <label class="chk"><input type="radio" name="lvl" value="low"> <span><b>Light</b> - no quality loss, text stays selectable</span></label>
        <label class="chk"><input type="radio" name="lvl" value="rec" checked> <span><b>Recommended</b> - good quality, much smaller</span></label>
        <label class="chk"><input type="radio" name="lvl" value="ext"> <span><b>Extreme</b> - smallest, lower quality</span></label>
        <label class="chk"><input type="checkbox" id="o-gray"> Black &amp; white (grey) pages</label></div>
      <div class="note">Recommended and Extreme turn each page into a picture, so text can no longer be selected or searched. If the result is not smaller, the original is kept.</div>`, 'Compress PDF <i class="bi bi-arrow-right"></i>', async () => {
      const files = fp.files; if (!files.length) throw new Error('Pick a PDF first.');
      const lvl = ctx.side.querySelector('input[name=lvl]:checked').value;
      const outs = []; let before = 0, after = 0;
      for (let fi = 0; fi < files.length; fi++) {
        const f = files[fi]; before += f.size;
        let bytes;
        if (lvl === 'low') { const d = await libDoc(f); bytes = await savePdf(d); }
        else {
          const dpi = lvl === 'rec' ? 120 : 80, q = lvl === 'rec' ? 0.72 : 0.5;
          bytes = await rasterize(f, { dpi, quality: q, gray: $('#o-gray').checked, progress: (x) => ctx.progress((fi + x) / files.length) });
        }
        const keep = bytes.length >= f.size;
        const blob = keep ? f : blobOf(bytes);
        after += blob.size;
        outs.push({ name: baseName(f.name) + (keep ? '.pdf' : '_compressed.pdf'), blob });
      }
      const pct = before ? Math.round((1 - after / before) * 100) : 0;
      ctx.result(outs, { title: pct > 0 ? `Your PDF is ${pct}% smaller` : 'Already as small as it gets', detail: `${fmtSize(before)} → ${fmtSize(after)}`, zipName: 'compressed.zip' });
    });
  };
  /** Rebuild a PDF from page pictures. pageFilter(i) false = copy the page as it is. paint(ctx2d, i, scale) draws extra on the picture. */
  async function rasterize(file, o) {
    const js = await jsDoc(file); const n = js.numPages;
    const out = await PDFDocument.create();
    const lib = o.pageFilter ? await libDoc(file) : null;
    for (let i = 1; i <= n; i++) {
      o.progress && o.progress((i - 1) / n);
      if (o.pageFilter && !o.pageFilter(i - 1)) { const [p] = await out.copyPages(lib, [i - 1]); out.addPage(p); continue; }
      const page = await js.getPage(i);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = o.dpi / 72;
      const c = await renderPage(js, i, scale, { intent: 'print' });
      if (o.paint) o.paint(c.getContext('2d'), i - 1, scale);
      if (o.gray) applyScanFilter(c, 'gray');
      const img = await out.embedJpg(await canvasBytes(c, 'image/jpeg', o.quality));
      const p = out.addPage([vp1.width, vp1.height]);
      p.drawImage(img, { x: 0, y: 0, width: vp1.width, height: vp1.height });
      if (i % 4 === 0) await sleep(0);
    }
    js.destroy();
    return savePdf(out);
  }

  /* ---- OCR PDF: read the words on scanned pages (tesseract.js, runs in the browser) and lay
         them over the page as invisible text, so the PDF can be searched and copied. Needs
         'wasm-unsafe-eval' in the app CSP (registerCoreMiddleware.js). */
  const OCR_LANGS = [['eng', 'English'], ['hin', 'Hindi (हिन्दी)']];
  async function ocrWorker(langs, onProgress) {
    await needOcr();
    const abs = (p) => new URL(VENDOR + p, location.href).href;
    return window.Tesseract.createWorker(langs.join('+'), 1, {
      workerPath: abs('ocr/worker.min.js'),
      corePath: abs('ocr/core'),
      langPath: abs('ocr/lang'),
      gzip: true,
      workerBlobURL: false, // a blob: worker is blocked by the app CSP
      logger: (m) => onProgress && onProgress(m)
    });
  }
  /** Tesseract result -> [{text, x0, y0, x1, y1, conf}] (pixels of the picture it read) */
  function ocrWords(data) {
    const out = [];
    (data.blocks || []).forEach((b) => (b.paragraphs || []).forEach((p) => (p.lines || []).forEach((l) => (l.words || []).forEach((w) => {
      const t = String(w.text || '').trim();
      if (t) out.push({ text: t, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, conf: w.confidence, lineY1: l.bbox.y1 });
    }))));
    return out;
  }
  /** Draw invisible, selectable words over a pdf-lib page. scale = picture px per visible pt. */
  function addTextLayer(page, font, words, scale) {
    const L = window.PDFLib;
    const key = page.node.newFontDictionary(font.name, font.ref);
    const cb = page.getCropBox();
    const ops = [L.pushGraphicsState(), L.beginText(), L.setTextRenderingMode(L.TextRenderingMode.Invisible)];
    let n = 0;
    for (const w of words) {
      if (w.conf < 25) continue;
      // standard fonts cover Latin only; other scripts stay in the .txt output
      const text = w.text.replace(/[^\x20-\x7E -ÿ]/g, '');
      if (!text.trim()) continue;
      const vx = w.x0 / scale, vw = (w.x1 - w.x0) / scale, vh = (w.y1 - w.y0) / scale;
      const base = (w.lineY1 || w.y1) / scale; // line bottom = baseline area
      const size = Math.max(3, Math.min(200, vh * 1.05));
      const natural = font.widthOfTextAtSize(text, size);
      if (!natural || vw <= 0) continue;
      const at = visToPdf(page, vx, base - vh * 0.12);
      const a = at.rotate.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      let enc; try { enc = font.encodeText(text); } catch (_) { continue; }
      ops.push(
        L.setFontAndSize(key, size),
        L.setCharacterSqueeze(Math.max(10, Math.min(400, vw / natural * 100))),
        L.setTextMatrix(c, s, -s, c, at.x + cb.x, at.y + cb.y),
        L.showText(enc)
      );
      n++;
    }
    ops.push(L.endText(), L.popGraphicsState());
    if (n) page.pushOperators(...ops);
    return n;
  }
  RUN.ocr = (ctx) => {
    const fp = filePicker(ctx, { multiple: true, accept: '.pdf,application/pdf,image/*', label: 'Select scanned PDF or photos', note: 'Photos are joined into one PDF, in the order shown.' });
    ctx.sidePanel(`
      <div class="fld"><label class="l">Language of the document</label>${OCR_LANGS.map(([k, n], i) => `<label class="chk"><input type="checkbox" name="ocr-lang" value="${k}" ${i === 0 ? 'checked' : ''}> ${esc(n)}</label>`).join('')}</div>
      <div class="fld"><label class="l">Reading quality</label><select id="o-dpi"><option value="200">Normal (faster)</option><option value="300" selected>High (small print)</option></select></div>
      <label class="chk"><input type="checkbox" id="o-skip" checked> Skip pages that already have text</label>
      <div class="note info">Reading happens on this computer: about 5-20 seconds a page. The first time, ~6 MB of reading data is loaded and then kept by the browser. Hindi words go into the text file; the search layer in the PDF holds English letters and numbers.</div>
      <div class="muted" id="o-stage" style="font-size:12px;margin-top:6px"></div>`, 'OCR PDF <i class="bi bi-arrow-right"></i>', async () => {
      const files = fp.files; if (!files.length) throw new Error('Pick a scanned PDF or photos first.');
      const langs = [...ctx.side.querySelectorAll('input[name=ocr-lang]:checked')].map((x) => x.value);
      if (!langs.length) throw new Error('Tick at least one language.');
      const stage = (t) => { const el = $('#o-stage'); if (el) el.textContent = t; };
      // 1. one PDF to work on (photos -> pages)
      let src, srcFile;
      const pdfs = files.filter(isPdf), imgs = files.filter(isImage);
      if (pdfs.length > 1 || (pdfs.length && imgs.length)) throw new Error('Pick one PDF, or only photos.');
      if (pdfs.length) { srcFile = pdfs[0]; src = await libDoc(srcFile); }
      else { src = await PDFDocument.create(); for (const f of imgs) await addImagePage(src, f, { size: 'fit', margin: 0 }); srcFile = new File([await src.save()], baseName(imgs[0].name) + '.pdf', { type: 'application/pdf' }); }
      const js = await jsDoc(srcFile, new Uint8Array(await srcFile.arrayBuffer()));
      const n = js.numPages; const dpi = +$('#o-dpi').value; const scale = dpi / 72;
      // 2. start the reader
      let pageNo = 0;
      stage('Loading the reading engine…');
      const worker = await ocrWorker(langs, (m) => {
        if (m.status === 'recognizing text') ctx.progress((pageNo - 1 + (m.progress || 0)) / n);
        else if (/load/i.test(m.status || '')) stage(m.status.replace(/^./, (c) => c.toUpperCase()) + '…');
      });
      const out = src; const font = await out.embedFont(StandardFonts.Helvetica);
      const texts = []; let done = 0, skipped = 0, words = 0;
      try {
        for (let i = 1; i <= n; i++) {
          pageNo = i;
          if ($('#o-skip').checked) {
            const tc = await (await js.getPage(i)).getTextContent();
            const have = tc.items.map((x) => x.str).join('').replace(/\s/g, '').length;
            if (have > 20) { skipped++; texts.push(`--- Page ${i} (already had text) ---\n` + tc.items.map((x) => x.str).join(' ')); continue; }
          }
          stage(`Reading page ${i} of ${n}…`);
          const c = await renderPage(js, i, scale, { intent: 'print' });
          const r = await worker.recognize(c, {}, { text: true, blocks: true });
          texts.push(`--- Page ${i} ---\n` + String(r.data.text || '').trim());
          words += addTextLayer(out.getPage(i - 1), font, ocrWords(r.data), scale);
          done++;
          c.width = c.height = 0;
        }
      } finally { await worker.terminate().catch(() => {}); }
      stage('');
      if (!done) throw new Error(skipped ? 'Every page already has text - this PDF is searchable already.' : 'No pages were read.');
      const txt = texts.join('\n\n') + '\n';
      const name = baseName(srcFile.name);
      ctx.result([
        { name: name + '_ocr.pdf', blob: blobOf(await savePdf(out)) },
        { name: name + '_text.txt', blob: new Blob([txt], { type: 'text/plain;charset=utf-8' }) }
      ], {
        title: 'Text found!', noZip: true, detail: `${done} page(s) read · ${words} words made searchable${skipped ? ` · ${skipped} page(s) already had text` : ''}`, zipName: name + '_ocr.zip',
        extraHtml: `<textarea readonly style="width:100%;min-height:260px;margin-top:12px;border:1px solid var(--line);border-radius:8px;padding:8px;font-size:12.5px">${esc(txt)}</textarea>`
      });
    });
  };

  /* ---- PDF to PDF/A (PDF/A-2b, ISO 19005-2 level B). Two ways:
         keep  - the file itself is cleaned (no scripts, attachments, outside links...) and gets
                 an sRGB colour profile (OutputIntent), XMP metadata and a file ID. Only when
                 every font is embedded and no CMYK colour is used; otherwise:
         picture - each page is redrawn as a picture, with the page text laid over it as
                 invisible text (allowed without embedding: PDF/A-2 only needs embedded fonts
                 for text that is drawn).
         The colour profile is our own sRGB file, made by BACKEND/scripts/make-srgb-icc.js. */
  let srgbIcc = null;
  async function needSrgb() {
    if (!srgbIcc) { const r = await fetch(VENDOR + 'srgb.icc'); if (!r.ok) throw new Error('The colour profile could not be loaded (HTTP ' + r.status + ').'); srgbIcc = new Uint8Array(await r.arrayBuffer()); }
    return srgbIcc;
  }
  const PDFA_BAD_ANNOTS = new Set(['Sound', 'Movie', 'Screen', 'FileAttachment', '3D', 'RichMedia', 'TrapNet', 'PrinterMark']);
  const PDFA_OK_ACTIONS = new Set(['GoTo', 'GoToR', 'GoToE', 'Thread', 'URI', 'Named', 'SubmitForm']);
  /** Clean a pdf-lib doc for PDF/A-2b. Returns { blockers: [reason], fixed: [what] }; with
      blockers the file must go the picture way. */
  async function pdfaPrepare(doc) {
    const L = window.PDFLib; const N = L.PDFName.of; const ctx = doc.context;
    const blockers = new Set(); const fixed = new Set();
    const nm = (v) => (v instanceof L.PDFName ? v.decodeText() : null);
    const get = (d, k) => (d ? ctx.lookup(d.get(N(k))) : undefined);
    const del = (d, k, why) => { if (d && d.has(N(k))) { d.delete(N(k)); if (why) fixed.add(why); } };
    const filters = (d) => { const f = get(d, 'Filter'); return f instanceof L.PDFArray ? f.asArray().map((x) => nm(ctx.lookup(x))) : [nm(f)].filter(Boolean); };
    const badFonts = new Set(); let cmyk = false;
    const hasCmykName = (o, depth = 0) => {
      if (depth > 6 || !o) return false;
      if (o instanceof L.PDFName) return o.decodeText() === 'DeviceCMYK' || o.decodeText() === 'CMYK';
      if (o instanceof L.PDFArray) return o.asArray().some((x) => hasCmykName(x, depth + 1));
      if (o instanceof L.PDFDict) return [...o.entries()].some(([k, v]) => k.decodeText() !== 'Alternate' && hasCmykName(v, depth + 1));
      return false;
    };
    const cleanAction = (d, key) => {
      const a = get(d, key);
      if (a instanceof L.PDFDict && !PDFA_OK_ACTIONS.has(nm(get(a, 'S')))) { d.delete(N(key)); fixed.add('scripts and other actions removed'); }
    };
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      const d = obj instanceof L.PDFDict ? obj : (obj instanceof L.PDFStream ? obj.dict : null);
      if (!d) continue;
      const type = nm(get(d, 'Type')), sub = nm(get(d, 'Subtype'));
      if (type === 'Font' || (!type && /^(Type1|MMType1|TrueType|CIDFontType[02])$/.test(sub || '') && d.has(N('BaseFont')))) {
        if (sub !== 'Type3' && sub !== 'Type0') {
          const fd = get(d, 'FontDescriptor');
          if (!(fd instanceof L.PDFDict) || !['FontFile', 'FontFile2', 'FontFile3'].some((k) => fd.has(N(k)))) badFonts.add(nm(get(d, 'BaseFont')) || 'unnamed');
        }
      }
      if (type === 'Annot' || (!type && d.has(N('Rect')) && sub && d.has(N('P')))) {
        if (PDFA_BAD_ANNOTS.has(sub)) continue; // removed from the pages below
        const f = get(d, 'F'); let flags = f instanceof L.PDFNumber ? f.asNumber() : 0;
        const want = (flags | 4) & ~(1 | 2 | 32 | 256);
        if (sub !== 'Popup' && want !== flags) { d.set(N('F'), L.PDFNumber.of(want)); fixed.add('notes and fields set to print'); }
        cleanAction(d, 'A'); del(d, 'AA', 'scripts and other actions removed');
        const ap = get(d, 'AP');
        if (ap instanceof L.PDFDict) { del(ap, 'D'); del(ap, 'R'); }
        const rect = get(d, 'Rect'); const r = rect instanceof L.PDFArray ? rect.asArray().map((x) => (ctx.lookup(x) || {}).asNumber?.() || 0) : [0, 0, 0, 0];
        const visible = Math.abs(r[2] - r[0]) > 0 && Math.abs(r[3] - r[1]) > 0;
        if (!(ap instanceof L.PDFDict) && visible && sub !== 'Popup' && sub !== 'Link') blockers.add('form fields or notes without a drawn look');
      }
      if (type === 'Action' || (d.has(N('S')) && d.has(N('JS')))) { /* reachable actions are cut at their owners */ }
      if (type === 'ExtGState' || d.has(N('TR')) || d.has(N('TR2'))) {
        del(d, 'TR', 'transfer functions removed');
        const tr2 = get(d, 'TR2'); if (tr2 && nm(tr2) !== 'Default') { d.set(N('TR2'), N('Default')); fixed.add('transfer functions removed'); }
      }
      if (sub === 'Image') {
        const ip = get(d, 'Interpolate'); if (ip && ip.asBoolean && ip.asBoolean()) { d.set(N('Interpolate'), L.PDFBool.False); fixed.add('image smoothing flag removed'); }
        del(d, 'Alternates'); del(d, 'OPI');
      }
      if (sub === 'Form') { del(d, 'OPI'); if (nm(get(d, 'Subtype2')) === 'PS') blockers.add('PostScript content'); }
      if (sub === 'PS') blockers.add('PostScript content');
      if (obj instanceof L.PDFStream) {
        if (d.has(N('F')) && (type !== 'Annot')) blockers.add('content kept in outside files');
        const fl = filters(d);
        if (fl.includes('Crypt')) blockers.add('encrypted parts');
        if (fl.includes('LZWDecode') && obj instanceof L.PDFRawStream) {
          const raw = L.decodePDFRawStream(obj).decode();
          const extra = {}; for (const [k, v] of d.entries()) if (!['Filter', 'DecodeParms', 'Length'].includes(k.decodeText())) extra[k.decodeText()] = v;
          ctx.assign(ref, ctx.flateStream(raw, extra)); fixed.add('old LZW compression replaced');
        }
        // DeviceCMYK set in page / form content (k, K operators or inline images)
        if (!cmyk && (sub === 'Form' || (!type && !sub && !d.has(N('Length1')) && !d.has(N('N'))))) {
          try {
            const txt = new TextDecoder('latin1').decode(obj instanceof L.PDFRawStream ? L.decodePDFRawStream(obj).decode() : obj.getContents());
            if (/(^|[\s\]>)])(-?[\d.]+\s+){4}[kK](?=[\s\[</(]|$)/.test(txt) || /\/CS\s*\/(DeviceCMYK|CMYK)\b/.test(txt)) cmyk = true;
          } catch (_) { /* not decodable: not content */ }
        }
      }
      if (!cmyk && (type === 'XObject' || sub === 'Image' || d.has(N('ColorSpace')))) { if (hasCmykName(get(d, 'ColorSpace'))) cmyk = true; }
    }
    if (badFonts.size) blockers.add('fonts not embedded (' + [...badFonts].slice(0, 4).join(', ') + (badFonts.size > 4 ? '…' : '') + ')');
    if (cmyk) blockers.add('CMYK (print) colours');

    // pages: remove media / attachment notes and page actions
    doc.getPages().forEach((p) => {
      del(p.node, 'AA', 'scripts and other actions removed'); del(p.node, 'PresSteps');
      const annots = p.node.Annots();
      if (annots) {
        for (let i = annots.size() - 1; i >= 0; i--) {
          const a = ctx.lookup(annots.get(i));
          if (a instanceof L.PDFDict && PDFA_BAD_ANNOTS.has(nm(get(a, 'Subtype')))) { annots.remove(i); fixed.add('video, sound and attachment notes removed'); }
        }
      }
    });
    // catalog
    const cat = doc.catalog;
    del(cat, 'AA', 'scripts and other actions removed'); cleanAction(cat, 'OpenAction');
    del(cat, 'Requirements'); del(cat, 'NeedsRendering'); del(cat, 'Collection');
    const ver = nm(get(cat, 'Version')); if (ver && parseFloat(ver) > 1.7) del(cat, 'Version');
    const names = get(cat, 'Names');
    if (names instanceof L.PDFDict) { del(names, 'JavaScript', 'scripts and other actions removed'); del(names, 'EmbeddedFiles', 'attached files removed'); }
    del(cat, 'AF', 'attached files removed');
    const form = get(cat, 'AcroForm');
    if (form instanceof L.PDFDict) { del(form, 'XFA', 'XFA form data removed'); del(form, 'NeedAppearances'); }
    const ocp = get(cat, 'OCProperties');
    if (ocp instanceof L.PDFDict) {
      const cfgs = [get(ocp, 'D')]; const more = get(ocp, 'Configs'); if (more instanceof L.PDFArray) more.asArray().forEach((x) => cfgs.push(ctx.lookup(x)));
      cfgs.forEach((c, i) => { if (c instanceof L.PDFDict) { del(c, 'AS'); if (!c.has(N('Name'))) c.set(N('Name'), L.PDFString.of(i ? 'Layers ' + i : 'Default')); } });
    }
    delete ctx.trailerInfo.Encrypt;
    return { blockers: [...blockers], fixed: [...fixed] };
  }
  /** Colour profile, XMP and ID: the parts every PDF/A file needs. */
  async function pdfaStamp(doc) {
    const L = window.PDFLib; const N = L.PDFName.of; const ctx = doc.context; const cat = doc.catalog;
    await doc.flush(); // embed pending fonts / pictures now, so the clean-up below sees them
    const icc = ctx.register(ctx.flateStream(await needSrgb(), { N: 3 }));
    const intent = ctx.obj({ Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: L.PDFString.of('sRGB IEC61966-2.1'), Info: L.PDFString.of('sRGB IEC61966-2.1'), RegistryName: L.PDFString.of('http://www.color.org'), DestOutputProfile: icc });
    cat.set(N('OutputIntents'), ctx.obj([intent]));
    // Info and XMP must say the same thing
    const info = { title: doc.getTitle(), author: doc.getAuthor(), subject: doc.getSubject(), keywords: doc.getKeywords(), creator: doc.getCreator() };
    let created; try { created = doc.getCreationDate(); } catch (_) { created = null; }
    const now = new Date(); now.setMilliseconds(0);
    if (!created || isNaN(created)) created = now; created = new Date(Math.floor(created.getTime() / 1000) * 1000);
    const infoDict = ctx.lookup(ctx.trailerInfo.Info);
    if (infoDict instanceof L.PDFDict) for (const k of [...infoDict.keys()]) if (!['Title', 'Author', 'Subject', 'Keywords', 'Creator'].includes(k.decodeText())) infoDict.delete(k);
    for (const [k, set] of [['title', 'setTitle'], ['author', 'setAuthor'], ['subject', 'setSubject'], ['keywords', 'setKeywords'], ['creator', 'setCreator']]) {
      if (info[k]) doc[set](k === 'keywords' ? [info[k]] : info[k]); // setKeywords joins an array with spaces
    }
    doc.setProducer('JMS PDF Tools'); doc.setCreationDate(created); doc.setModificationDate(now);
    if (info.keywords) info.keywords = doc.getKeywords();
    const x = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
    const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const xmp = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
   <pdfaid:part>2</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
   <dc:format>application/pdf</dc:format>
${info.title ? `   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${x(info.title)}</rdf:li></rdf:Alt></dc:title>\n` : ''}${info.author ? `   <dc:creator><rdf:Seq><rdf:li>${x(info.author)}</rdf:li></rdf:Seq></dc:creator>\n` : ''}${info.subject ? `   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${x(info.subject)}</rdf:li></rdf:Alt></dc:description>\n` : ''}${info.keywords ? `   <pdf:Keywords>${x(info.keywords)}</pdf:Keywords>\n` : ''}${info.creator ? `   <xmp:CreatorTool>${x(info.creator)}</xmp:CreatorTool>\n` : ''}   <pdf:Producer>JMS PDF Tools</pdf:Producer>
   <xmp:CreateDate>${iso(created)}</xmp:CreateDate>
   <xmp:ModifyDate>${iso(now)}</xmp:ModifyDate>
   <xmp:MetadataDate>${iso(now)}</xmp:MetadataDate>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
    const meta = ctx.register(ctx.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' }));
    cat.set(N('Metadata'), meta);
    const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    ctx.trailerInfo.ID = ctx.obj([L.PDFHexString.of(hex), L.PDFHexString.of(hex)]);
    ctx.header = L.PDFHeader.forVersion(1, 7);
    // pdf-lib writes every object it holds; drop the ones nothing points to any more
    // (removed scripts, attachments, notes), so they are not in the file at all.
    const seen = new Set(); const todo = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter(Boolean);
    while (todo.length) {
      const o = todo.pop();
      if (o instanceof L.PDFRef) { const k = o.toString(); if (seen.has(k)) continue; seen.add(k); todo.push(ctx.lookup(o)); }
      else if (o instanceof L.PDFDict) { for (const [, v] of o.entries()) todo.push(v); }
      else if (o instanceof L.PDFStream) todo.push(o.dict);
      else if (o instanceof L.PDFArray) todo.push(...o.asArray());
    }
    for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) ctx.delete(ref);
  }
  /** pdf.js text items -> invisible text over a picture page (rotation of the page included). */
  function addPdfjsTextLayer(page, font, items, vp) {
    const L = window.PDFLib; const Util = window.pdfjsLib.Util;
    const key = page.node.newFontDictionary(font.name, font.ref);
    const H = vp.height; const ops = [L.pushGraphicsState(), L.beginText(), L.setTextRenderingMode(L.TextRenderingMode.Invisible)];
    let n = 0;
    for (const it of items) {
      const text = String(it.str || '').replace(/[^\x20-\x7E -ÿ]/g, '');
      if (!text.trim()) continue;
      const m = Util.transform([1, 0, 0, -1, 0, H], Util.transform(vp.transform, it.transform)); // page space, y up
      const size = Math.hypot(m[2], m[3]); if (!(size > 0.5)) continue;
      const along = Math.hypot(m[0], m[1]) || size;
      const natural = font.widthOfTextAtSize(text, size); if (!natural) continue;
      const width = (it.width || 0) * (vp.scale || 1) || natural;
      let enc; try { enc = font.encodeText(text); } catch (_) { continue; }
      ops.push(L.setFontAndSize(key, size), L.setCharacterSqueeze(Math.max(10, Math.min(400, width / natural * 100))),
        L.setTextMatrix(m[0] / along, m[1] / along, m[2] / size, m[3] / size, m[4], m[5]), L.showText(enc));
      n++;
    }
    ops.push(L.endText(), L.popGraphicsState());
    if (n) page.pushOperators(...ops);
    return n;
  }
  async function pdfaPictures(file, o) {
    const js = await jsDoc(file); const n = js.numPages;
    const out = await PDFDocument.create({ updateMetadata: false });
    const font = o.text ? await out.embedFont(StandardFonts.Helvetica) : null;
    for (let i = 1; i <= n; i++) {
      o.progress && o.progress((i - 1) / n);
      const page = await js.getPage(i);
      const vp = page.getViewport({ scale: 1, rotation: page.rotate || 0 });
      const c = await renderPage(js, i, o.dpi / 72, { intent: 'print' });
      const img = await out.embedJpg(await canvasBytes(c, 'image/jpeg', o.quality));
      c.width = c.height = 0;
      const p = out.addPage([vp.width, vp.height]);
      p.drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
      if (font) addPdfjsTextLayer(p, font, (await page.getTextContent()).items, vp);
      page.cleanup();
      if (i % 4 === 0) await sleep(0);
    }
    js.destroy();
    return out;
  }
  RUN.pdfa = (ctx) => {
    const fp = filePicker(ctx, { multiple: true });
    ctx.sidePanel(`
      <div class="fld"><label class="l">How</label>
        <label class="chk"><input type="radio" name="pa-how" value="auto" checked> <span><b>Automatic</b> - keep the PDF as it is when it can be archived, otherwise picture pages</span></label>
        <label class="chk"><input type="radio" name="pa-how" value="pic"> <span><b>Always picture pages</b> - every page redrawn; works for any PDF</span></label></div>
      <div class="fld"><label class="l">Picture quality</label><select id="pa-dpi"><option value="150">Normal (150 dpi)</option><option value="200" selected>Good (200 dpi)</option><option value="300">High (300 dpi)</option></select></div>
      <label class="chk"><input type="checkbox" id="pa-text" checked> Keep text searchable on picture pages</label>
      <div class="note info">Makes <b>PDF/A-2b</b>, the archive format that court, tax and tender portals ask for: colours and fonts are stored inside the file, and scripts, attachments and links to outside files are removed.</div>`, 'Convert to PDF/A <i class="bi bi-arrow-right"></i>', async () => {
      const files = fp.files; if (!files.length) throw new Error('Pick a PDF first.');
      const how = ctx.side.querySelector('input[name=pa-how]:checked').value;
      const dpi = +$('#pa-dpi').value; const text = $('#pa-text').checked;
      const outs = []; const notes = [];
      for (let fi = 0; fi < files.length; fi++) {
        const f = files[fi];
        const prog = (x) => ctx.progress((fi + x) / files.length);
        let doc = null; let why = [];
        if (how === 'auto') {
          doc = await libDoc(f);
          const r = await pdfaPrepare(doc);
          if (r.blockers.length) { why = r.blockers; doc = null; }
          else notes.push({ name: f.name, how: 'kept as it is', detail: r.fixed });
        }
        if (!doc) {
          doc = await pdfaPictures(f, { dpi, quality: dpi >= 300 ? 0.85 : 0.8, text, progress: prog });
          notes.push({ name: f.name, how: 'picture pages', detail: why.length ? ['because of: ' + why.join('; ')] : [] });
        }
        await pdfaStamp(doc);
        outs.push({ name: baseName(f.name) + '_pdfa.pdf', blob: blobOf(await doc.save({ useObjectStreams: true, updateFieldAppearances: false })) });
        prog(1);
      }
      const list = notes.map((n) => `<li><b>${esc(n.name)}</b>: ${esc(n.how)}${n.detail.length ? ' - ' + esc(n.detail.join(', ')) : ''}</li>`).join('');
      ctx.result(outs, { title: 'Your PDF/A is ready', detail: `PDF/A-2b · ${outs.length} file${outs.length > 1 ? 's' : ''}`, zipName: 'pdfa.zip', extraHtml: `<ul class="muted" style="text-align:left;max-width:640px;margin:10px auto 0;font-size:12.5px">${list}</ul>` });
    });
  };

  /* ---- Repair */
  RUN.repair = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`<div class="note info">First the file structure is rebuilt (text kept). If that fails, every page that can still be read is redrawn into a new PDF.</div>`, 'Repair PDF <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const bytes = await readBytes(f);
      try {
        const d = await PDFDocument.load(bytes, { ignoreEncryption: true, throwOnInvalidObject: false, updateMetadata: false });
        if (d.getPageCount() > 0) { ctx.result([{ name: baseName(f.name) + '_repaired.pdf', blob: blobOf(await savePdf(d)) }], { detail: `Structure rebuilt · ${d.getPageCount()} pages` }); return; }
      } catch (_) { /* fall through to redraw */ }
      const out = await rasterize(f, { dpi: 150, quality: 0.85, progress: ctx.progress });
      ctx.result([{ name: baseName(f.name) + '_repaired.pdf', blob: blobOf(out) }], { detail: 'Pages redrawn from what could be read' });
    });
  };

  /* ---- Word / Excel / HTML to PDF: draw the content as HTML, then the browser's own
         "Save as PDF" makes a real (text) PDF. */
  function printPreview(title, html, opts = {}) {
    const m = h(`<div class="pt-modal"><div class="box"><div class="bar"><b>${esc(title)}</b>
      <span class="muted" style="font-size:12px">In the print window choose <b>Save as PDF</b> as the printer.</span>
      <button class="btn pri" id="pp-print" style="border:0;border-radius:8px;padding:7px 14px;background:#e5322d;color:#fff;font-weight:700;cursor:pointer"><i class="bi bi-file-earmark-pdf"></i> Save as PDF</button>
      <button id="pp-x" style="border:1px solid #d5e2eb;border-radius:8px;padding:7px 12px;background:#fff;cursor:pointer">Close</button></div><iframe></iframe></div></div>`);
    document.body.appendChild(m);
    const fr = m.querySelector('iframe');
    const page = `@page{size:${opts.pageRule || `${opts.pageSize || 'A4'} ${opts.landscape ? 'landscape' : 'portrait'}`};margin:${opts.margin || '14mm'}}`;
    fr.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><base target="_blank"><style>${page}
      body{font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:11pt;color:#000;margin:0;padding:0}
      @media screen{body{background:#f1f1f1;padding:18px}.doc{background:#fff;max-width:${opts.landscape ? '1100px' : '800px'};margin:0 auto;padding:40px;box-shadow:0 1px 6px rgba(0,0,0,.2)}}
      img{max-width:100%} table{border-collapse:collapse} ${opts.css || ''}</style></head><body><div class="doc">${html}</div></body></html>`;
    if (opts.fitWidth) { // screen preview only: shrink wide pages (slides) to the window; print keeps full size
      fr.onload = () => { const d = fr.contentDocument; if (!d) return; const st = d.createElement('style'); st.textContent = `@media screen{.doc{zoom:${Math.min(1, (fr.clientWidth - 40) / opts.fitWidth).toFixed(3)}}}`; d.head.appendChild(st); };
    }
    m.querySelector('#pp-x').onclick = () => m.remove();
    m.querySelector('#pp-print').onclick = () => { fr.contentWindow.focus(); fr.contentWindow.print(); };
  }
  RUN.word2pdf = (ctx) => {
    const fp = filePicker(ctx, { accept: '.docx', label: 'Select Word file (.docx)', note: 'Old .doc files: open in Word and Save As .docx first.' });
    ctx.sidePanel(`<div class="fld"><label class="l">Page</label><select id="o-ps"><option>A4</option><option>Letter</option></select></div>
      <div class="note info">Text, headings, lists, tables and pictures are kept. Exact Word page layout (headers, columns, text boxes) may differ.</div>`, 'Convert to PDF <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a .docx file first.');
      await needMammoth();
      const r = await window.mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() });
      printPreview(baseName(f.name), r.value, { pageSize: $('#o-ps').value, css: 'table td,table th{border:1px solid #999;padding:4px 6px} p{margin:0 0 8pt}' });
    });
  };
  /* ---- PowerPoint to PDF: pptx-preview draws each slide as HTML/SVG at its real size,
         then the slides go one per page through the same "Save as PDF" print window. */
  /** Some .pptx files (pptxgenjs ones, so also our own PDF to PowerPoint) list parts in
      [Content_Types].xml that are not in the zip; pptx-preview then drops every slide. */
  async function cleanPptx(buf) {
    const z = await window.JSZip.loadAsync(buf);
    const f = z.file('[Content_Types].xml');
    if (!f) throw new Error('This is not a PowerPoint (.pptx) file.');
    const ct = await f.async('string');
    const fixed = ct.replace(/<Override\b[^>]*PartName="\/([^"]+)"[^>]*\/>/g, (m, part) => (z.files[part] ? m : ''));
    let cx = 9144000, cy = 5143500; // 16:9 when the size is missing
    const pres = z.file('ppt/presentation.xml');
    if (pres) {
      const m = (await pres.async('string')).match(/<p:sldSz\b[^>]*>/);
      if (m) { cx = +((m[0].match(/\bcx="(\d+)"/) || [])[1]) || cx; cy = +((m[0].match(/\bcy="(\d+)"/) || [])[1]) || cy; }
    }
    if (fixed !== ct) z.file('[Content_Types].xml', fixed);
    return { buf: fixed !== ct ? await z.generateAsync({ type: 'arraybuffer' }) : buf, wPx: Math.round(cx / 9525), hPx: Math.round(cy / 9525) };
  }
  RUN.ppt2pdf = (ctx) => {
    const fp = filePicker(ctx, { accept: '.pptx,.ppsx,.potx', label: 'Select PowerPoint file (.pptx)', note: 'Old .ppt files: open in PowerPoint and Save As .pptx first.' });
    ctx.sidePanel(`<div class="fld"><label class="l">Slides</label><input type="text" id="o-rg" placeholder="All - or e.g. 1-5, 8"></div>
      <label class="chk"><input type="checkbox" id="o-hid" checked> Leave out hidden slides</label>
      <div class="note info">Slides are drawn here in the browser: text, shapes, tables, pictures and charts. Animations, video, SmartArt and some effects are not kept. Check the preview before saving.</div>`, 'Convert to PDF <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a .pptx file first.');
      if (!/\.(pptx|ppsx|potx)$/i.test(f.name)) throw new Error('Only .pptx files can be read. Open a .ppt file in PowerPoint and Save As .pptx first.');
      ctx.busy(true, 'Reading slides…');
      await needPptxPreview();
      let info;
      try { info = await cleanPptx(await f.arrayBuffer()); } catch (e) { throw new Error('This file could not be opened as a .pptx (' + e.message + ').'); }
      const host = document.createElement('div');
      host.style.cssText = `position:fixed;left:-${info.wPx + 200}px;top:0;width:${info.wPx}px;visibility:hidden`;
      document.body.appendChild(host);
      try {
        const pres = await window.pptxPreview.init(host, { width: info.wPx, mode: 'list' }).preview(info.buf);
        await sleep(300); // charts finish drawing
        let slides = [...host.querySelectorAll('.pptx-preview-slide-wrapper')];
        if (!slides.length) throw new Error('No slides could be drawn from this file.');
        const meta = (pres && pres.slides) || [];
        const isHidden = (sl) => { const a = sl && sl.source && sl.source['p:sld'] && sl.source['p:sld'].attrs; return !!a && (a.show === '0' || a.show === 'false'); };
        const keep = slides.map((el, i) => ({ el, n: i + 1, hidden: isHidden(meta[i]) }));
        let pick = keep;
        if ($('#o-hid').checked) pick = pick.filter((s) => !s.hidden);
        const rg = $('#o-rg').value.trim();
        if (rg) {
          let want;
          try { want = new Set(parseRanges(rg, slides.length)); } catch (e) { throw new Error(e.message.replace(/PDF/g, 'file').replace(/[Pp]age/g, (w) => (w[0] === 'P' ? 'Slide' : 'slide'))); }
          pick = pick.filter((s) => want.has(s.n - 1));
        }
        if (!pick.length) throw new Error('No slides left to print - check the slide numbers.');
        const html = pick.map((s) => { s.el.style.margin = '0'; return s.el.outerHTML; }).join('');
        const wIn = (info.wPx / 96).toFixed(4), hIn = (info.hPx / 96).toFixed(4);
        printPreview(baseName(f.name), html, {
          pageRule: `${wIn}in ${hIn}in`, margin: '0', fitWidth: info.wPx,
          css: `body{-webkit-print-color-adjust:exact;print-color-adjust:exact}
            .doc{padding:0!important;max-width:none!important;background:none!important;box-shadow:none!important}
            .pptx-preview-slide-wrapper{break-after:page;page-break-after:always;overflow:hidden}
            .pptx-preview-slide-wrapper:last-child{break-after:auto;page-break-after:auto}
            @media screen{.pptx-preview-slide-wrapper{margin:0 auto 14px!important;box-shadow:0 1px 6px rgba(0,0,0,.25)}}`,
        });
      } finally { host.remove(); }
    });
  };
  RUN.excel2pdf = (ctx) => {
    let wb = null;
    const fp = filePicker(ctx, { accept: '.xlsx,.xls,.xlsm,.csv,.ods', label: 'Select Excel file', onChange: async (fs) => {
      wb = null; const box = $('#o-sheets'); box.innerHTML = '';
      if (!fs[0]) return;
      await needXlsx();
      wb = window.XLSX.read(await fs[0].arrayBuffer(), { type: 'array', cellStyles: true });
      box.innerHTML = wb.SheetNames.map((n, i) => `<label class="chk"><input type="checkbox" value="${esc(n)}" ${i === 0 ? 'checked' : ''}> ${esc(n)}</label>`).join('');
    } });
    ctx.sidePanel(`<div class="fld"><label class="l">Sheets</label><div id="o-sheets" class="muted">Pick a file first</div></div>
      <div class="fld"><label class="l">Orientation</label><div class="seg" id="o-or"><button class="btn sm on" data-v="landscape">Landscape</button><button class="btn sm" data-v="portrait">Portrait</button></div></div>
      <label class="chk"><input type="checkbox" id="o-grid" checked> Grid lines</label>`, 'Convert to PDF <i class="bi bi-arrow-right"></i>', async () => {
      if (!wb) throw new Error('Pick an Excel file first.');
      const names = [...ctx.side.querySelectorAll('#o-sheets input:checked')].map((x) => x.value);
      if (!names.length) throw new Error('Tick at least one sheet.');
      const html = names.map((n, i) => `<h3 style="font-size:12pt;margin:0 0 6px">${esc(n)}</h3>${window.XLSX.utils.sheet_to_html(wb.Sheets[n], { header: '', footer: '' }).replace(/^[\s\S]*?<table/i, '<table').replace(/<\/table>[\s\S]*$/i, '</table>')}${i < names.length - 1 ? '<div style="page-break-after:always"></div>' : ''}`).join('');
      const grid = $('#o-grid').checked ? 'td,th{border:1px solid #999}' : 'td,th{border:0}';
      printPreview(baseName(fp.files[0].name), html, { landscape: segVal($('#o-or')) === 'landscape', margin: '8mm', css: `table{font-size:9pt;width:auto} td,th{padding:2px 5px;white-space:nowrap} ${grid}` });
    });
    segment($('#o-or'));
  };
  RUN.html2pdf = (ctx) => {
    ctx.main.innerHTML = `<div class="fld"><label class="l">Web page address</label><div class="row"><input type="text" id="o-url" placeholder="http://… (pages of this JMS server work best)" style="flex:3;border:1px solid var(--line);border-radius:8px;padding:7px 9px"><button class="btn blue" id="o-fetch" style="flex:0 0 auto">Load</button></div>
      <div class="hint muted" style="font-size:11.5px;margin-top:4px">Other websites usually block being read from here - then open the page and press Ctrl+P → Save as PDF.</div></div>
      <div class="fld"><label class="l">…or paste HTML / pick an .html file</label><textarea id="o-html" style="width:100%;min-height:260px;border:1px solid var(--line);border-radius:8px;padding:8px;font-family:Consolas,monospace;font-size:12px" placeholder="<h1>Hello</h1>"></textarea></div>`;
    const fp = filePicker(ctx, { accept: '.html,.htm', label: 'Select .html file', listThumbs: false, onChange: async (fs) => { if (fs[0]) $('#o-html').value = await readText(fs[0]); } });
    ctx.main.appendChild(fp.el);
    $('#o-fetch').onclick = async () => {
      ctx.clearErr();
      const u = $('#o-url').value.trim(); if (!u) return;
      try { const r = await fetch(u, { credentials: 'same-origin' }); if (!r.ok) throw new Error('HTTP ' + r.status); let t = await r.text(); t = t.replace(/<head([^>]*)>/i, `<head$1><base href="${esc(new URL(u, location.href).href)}">`); $('#o-html').value = t; }
      catch (e) { ctx.fail(new Error('That page could not be read from here (' + e.message + '). Open it in the browser and press Ctrl+P → Save as PDF.')); }
    };
    ctx.sidePanel(`<div class="fld"><label class="l">Orientation</label><div class="seg" id="o-or"><button class="btn sm on" data-v="portrait">Portrait</button><button class="btn sm" data-v="landscape">Landscape</button></div></div>
      <div class="fld"><label class="l">Margin</label><select id="o-mg"><option value="14mm">Normal</option><option value="6mm">Small</option><option value="0">None</option></select></div>`, 'Convert to PDF <i class="bi bi-arrow-right"></i>', async () => {
      const html = $('#o-html').value.trim(); if (!html) throw new Error('Load a page or paste some HTML first.');
      const body = /<body[\s>]/i.test(html) ? html.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '') : html;
      const head = (html.match(/<head[^>]*>([\s\S]*?)<\/head>/i) || [])[1] || '';
      const styles = (head.match(/<style[\s\S]*?<\/style>|<link[^>]+stylesheet[^>]*>|<base[^>]*>/gi) || []).join('');
      printPreview('HTML to PDF', styles + body, { landscape: segVal($('#o-or')) === 'landscape', margin: $('#o-mg').value });
    });
    segment($('#o-or'));
  };

  /* ---- PDF to JPG */
  RUN.pdf2jpg = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`
      <div class="fld"><label class="l">Picture type</label><div class="seg" id="o-t"><button class="btn sm on" data-v="jpg">JPG</button><button class="btn sm" data-v="png">PNG</button></div></div>
      <div class="fld"><label class="l">Quality</label><select id="o-dpi"><option value="96">Normal (96 dpi)</option><option value="150" selected>High (150 dpi)</option><option value="220">Very high (220 dpi)</option><option value="300">Print (300 dpi)</option></select></div>
      <div class="fld"><label class="l">Pages</label><input type="text" id="o-pages" placeholder="All pages, or e.g. 1-3, 5"></div>`, 'Convert to images <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const d = await jsDoc(f); const idx = parseRanges($('#o-pages').value, d.numPages);
      const t = segVal($('#o-t')); const outs = [];
      for (let k = 0; k < idx.length; k++) {
        ctx.progress(k / idx.length);
        const c = await renderPage(d, idx[k] + 1, +$('#o-dpi').value / 72);
        outs.push({ name: `${baseName(f.name)}_page${idx[k] + 1}.${t}`, blob: await canvasBlob(c, t === 'png' ? 'image/png' : 'image/jpeg', 0.9) });
        await sleep(0);
      }
      ctx.result(outs, { zipName: baseName(f.name) + '_images.zip', noAutoDownload: outs.length > 1 });
    });
    segment($('#o-t'));
  };

  /* ---- reading text out of PDF pages (used by Word / Excel / Markdown / Compare) */
  /** -> [{ items:[{str,x,y,w,h}], lines:[{y,h,items,text}] , width, height }] in top-down coordinates */
  async function pageTexts(doc, progress) {
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      progress && progress((i - 1) / doc.numPages);
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items = tc.items.filter((it) => it.str && it.str.trim() !== '' || it.str === ' ').map((it) => {
        const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
        const hgt = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
        return { str: it.str, x, y, w: it.width, h: hgt };
      }).filter((it) => it.str.trim());
      items.sort((a, b) => (a.y - b.y) || (a.x - b.x));
      const lines = [];
      for (const it of items) {
        const ln = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, Math.min(l.h, it.h) * 0.45));
        if (ln) { ln.items.push(it); ln.h = Math.max(ln.h, it.h); } else lines.push({ y: it.y, h: it.h, items: [it] });
      }
      lines.sort((a, b) => a.y - b.y);
      lines.forEach((l) => {
        l.items.sort((a, b) => a.x - b.x);
        let t = '', end = null;
        l.items.forEach((it) => { if (end != null && it.x - end > it.h * 0.25 && !t.endsWith(' ') && !it.str.startsWith(' ')) t += ' '; t += it.str; end = it.x + it.w; });
        l.text = t.replace(/\s+/g, ' ').trim();
      });
      out.push({ items, lines: lines.filter((l) => l.text), width: vp.width, height: vp.height });
      page.cleanup();
    }
    return out;
  }
  /** lines -> paragraphs [{text, size}] by vertical gaps */
  function paragraphs(lines) {
    const paras = []; let cur = null, prev = null;
    for (const l of lines) {
      const gap = prev ? l.y - prev.y : 0;
      const newPara = !cur || gap > prev.h * 1.75 || Math.abs(l.h - prev.h) > 1.5 || /^([•\-–*]|\d+[.)])\s/.test(l.text);
      if (newPara) { cur = { text: l.text, size: l.h }; paras.push(cur); }
      else cur.text += (cur.text.endsWith('-') ? '' : ' ') + l.text;
      prev = l;
    }
    return paras;
  }
  const median = (arr) => { if (!arr.length) return 10; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const xmlEsc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

  /* ---- PDF to Word (.docx built by hand: text, headings, page breaks) */
  RUN.pdf2word = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`<div class="note info">Text, headings (by size) and paragraphs are taken out so you can edit them. Pictures and exact layout are not kept. Scanned PDFs have no text - run <a href="#ocr">OCR PDF</a> first.</div>
      <label class="chk"><input type="checkbox" id="o-pb" checked> New page in Word for each PDF page</label>`, 'Convert to Word <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const pages = await pageTexts(await jsDoc(f), ctx.progress);
      const body = median(pages.flatMap((p) => p.lines.map((l) => l.h)));
      if (!pages.some((p) => p.lines.length)) throw new Error('No text found - this looks like a scanned PDF (pictures only). Run OCR PDF on it first.');
      const run = (t, sz, b) => `<w:r><w:rPr>${b ? '<w:b/>' : ''}<w:sz w:val="${Math.round(Math.min(72, Math.max(8, sz)) * 2)}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(t)}</w:t></w:r>`;
      let xml = '';
      pages.forEach((p, pi) => {
        paragraphs(p.lines).forEach((para) => {
          const heading = para.size > body * 1.25 && para.text.length < 140;
          const sz = heading ? Math.round(para.size * 0.9) : 11;
          xml += `<w:p><w:pPr><w:spacing w:after="${heading ? 120 : 80}"/></w:pPr>${run(para.text, sz, heading)}</w:p>`;
        });
        if ($('#o-pb').checked && pi < pages.length - 1) xml += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
      });
      const zip = new window.JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${xml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
      const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      ctx.result([{ name: baseName(f.name) + '.docx', blob }], { detail: `${pages.length} pages of text` });
    });
  };

  /* ---- PDF to PowerPoint (one picture slide per page) */
  RUN.pdf2ppt = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`<div class="note info">Each page becomes one slide (as a sharp picture), sized to the page. Add your own text boxes on top in PowerPoint.</div>
      <div class="fld"><label class="l">Quality</label><select id="o-dpi"><option value="110">Normal</option><option value="160" selected>High</option><option value="220">Very high</option></select></div>`, 'Convert to PowerPoint <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      await needPptx();
      const d = await jsDoc(f);
      const p1 = (await d.getPage(1)).getViewport({ scale: 1 });
      const W = 10, H = +(10 * p1.height / p1.width).toFixed(3);
      const pptx = new window.PptxGenJS();
      pptx.defineLayout({ name: 'PDF', width: W, height: H }); pptx.layout = 'PDF';
      for (let i = 1; i <= d.numPages; i++) {
        ctx.progress((i - 1) / d.numPages);
        const c = await renderPage(d, i, +$('#o-dpi').value / 72);
        const s = pptx.addSlide();
        const r = Math.min(W / c.width, H / c.height); const w = c.width * r, hh = c.height * r;
        s.addImage({ data: c.toDataURL('image/jpeg', 0.88), x: (W - w) / 2, y: (H - hh) / 2, w, h: hh });
      }
      const blob = await pptx.write({ outputType: 'blob' });
      ctx.result([{ name: baseName(f.name) + '.pptx', blob }], { detail: `${d.numPages} slides` });
    });
  };

  /* ---- PDF to Excel: text placed into rows / columns by its position */
  RUN.pdf2excel = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`<div class="fld"><label class="l">Sheets</label><div class="seg" id="o-sh"><button class="btn sm on" data-v="page">One sheet per page</button><button class="btn sm" data-v="one">All in one sheet</button></div></div>
      <label class="chk"><input type="checkbox" id="o-num" checked> Turn numbers like 1,234.50 into real numbers</label>
      <div class="note info">Works best on PDFs made by a computer (ERP / Excel exports). Scanned PDFs have no text.</div>`, 'Convert to Excel <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      await needXlsx();
      const pages = await pageTexts(await jsDoc(f), ctx.progress);
      if (!pages.some((p) => p.lines.length)) throw new Error('No text found - this looks like a scanned PDF. Run OCR PDF on it first.');
      const num = $('#o-num').checked;
      const toCell = (s) => { if (!num) return s; const t = s.replace(/,/g, ''); return /^-?\d+(\.\d+)?$/.test(t) && t.length < 16 ? +t : s; };
      const wb = window.XLSX.utils.book_new();
      const tables = pages.map((p) => tableOf(p).map((r) => r.map(toCell)));
      if (segVal($('#o-sh')) === 'one') {
        const rows = []; tables.forEach((t, i) => { if (i) rows.push([]); rows.push(...t); });
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(rows), 'PDF');
      } else tables.forEach((t, i) => window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(t.length ? t : [['(no text on this page)']]), `Page ${i + 1}`));
      const bytes = window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      ctx.result([{ name: baseName(f.name) + '.xlsx', blob: new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) }], { detail: `${pages.length} page(s)` });
    });
    segment($('#o-sh'));
  };
  /** One page's text -> rows of cells. Column edges come from where text starts across all lines. */
  function tableOf(p) {
    // split each line into cells at big horizontal gaps
    const rows = p.lines.map((l) => {
      const cells = []; let cur = null, end = null;
      l.items.forEach((it) => {
        if (!cur || it.x - end > Math.max(6, it.h * 0.9)) { cur = { x: it.x, text: it.str }; cells.push(cur); }
        else cur.text += (it.x - end > it.h * 0.2 ? ' ' : '') + it.str;
        end = it.x + it.w;
      });
      cells.forEach((c) => { c.text = c.text.replace(/\s+/g, ' ').trim(); });
      return cells;
    });
    // column starts: cluster cell x positions
    const xs = rows.flat().map((c) => c.x).sort((a, b) => a - b);
    const cols = [];
    xs.forEach((x) => { const c = cols.find((k) => Math.abs(k.x - x) < 14); if (c) { c.n++; c.x = c.x + (x - c.x) / c.n; } else cols.push({ x, n: 1 }); });
    cols.sort((a, b) => a.x - b.x);
    const colOf = (x) => { let best = 0, d = Infinity; cols.forEach((c, i) => { const dd = Math.abs(c.x - x); if (dd < d) { d = dd; best = i; } }); return best; };
    return rows.map((cells) => { const r = new Array(cols.length).fill(''); cells.forEach((c) => { const i = colOf(c.x); r[i] = r[i] ? r[i] + ' ' + c.text : c.text; }); while (r.length && r[r.length - 1] === '') r.pop(); return r; });
  }

  /* ---- PDF to Markdown */
  RUN.pdf2md = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`<div class="note info">Bigger text becomes # headings, bullets and numbered lines become lists.</div>
      <label class="chk"><input type="checkbox" id="o-pg"> Mark where each page starts</label>`, 'Convert to Markdown <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const pages = await pageTexts(await jsDoc(f), ctx.progress);
      if (!pages.some((p) => p.lines.length)) throw new Error('No text found - this looks like a scanned PDF. Run OCR PDF on it first.');
      const body = median(pages.flatMap((p) => p.lines.map((l) => l.h)));
      let md = '';
      pages.forEach((p, i) => {
        if ($('#o-pg').checked) md += `\n<!-- page ${i + 1} -->\n\n`;
        paragraphs(p.lines).forEach((para) => {
          const t = para.text;
          if (para.size > body * 1.6 && t.length < 120) md += `# ${t}\n\n`;
          else if (para.size > body * 1.25 && t.length < 140) md += `## ${t}\n\n`;
          else if (/^[•\-–*]\s/.test(t)) md += `- ${t.replace(/^[•\-–*]\s+/, '')}\n`;
          else if (/^\d+[.)]\s/.test(t)) md += `${t.replace(/^(\d+)[.)]\s+/, '$1. ')}\n`;
          else md += `${t}\n\n`;
        });
      });
      md = md.replace(/\n{3,}/g, '\n\n').trim() + '\n';
      const blob = new Blob([md], { type: 'text/markdown' });
      ctx.result([{ name: baseName(f.name) + '.md', blob }], { noAutoDownload: true, extraHtml: `<textarea readonly style="width:100%;min-height:300px;margin-top:12px;border:1px solid var(--line);border-radius:8px;padding:8px;font-family:Consolas,monospace;font-size:12px">${esc(md)}</textarea>` });
      const cp = h('<button class="btn"><i class="bi bi-clipboard"></i> Copy</button>'); cp.onclick = () => navigator.clipboard?.writeText(md).then(() => { cp.innerHTML = '<i class="bi bi-check"></i> Copied'; }); ctx.main.querySelector('.dl').prepend(cp);
    });
  };

  /* ---- Rotate */
  RUN.rotate = (ctx) => {
    const fp = filePicker(ctx, { multiple: true });
    ctx.sidePanel(`<div class="fld"><label class="l">Turn</label><div class="seg" id="o-a"><button class="btn sm on" data-v="90"><i class="bi bi-arrow-clockwise"></i> Right</button><button class="btn sm" data-v="270"><i class="bi bi-arrow-counterclockwise"></i> Left</button><button class="btn sm" data-v="180">Upside down</button></div></div>
      <div class="fld"><label class="l">Pages</label><input type="text" id="o-pages" placeholder="All pages, or e.g. 2, 4-6"></div>
      <div class="fld"><label class="l">Only</label><select id="o-only"><option value="">All of these pages</option><option value="p">Portrait pages</option><option value="l">Landscape pages</option></select></div>`, 'Rotate PDF <i class="bi bi-arrow-right"></i>', async () => {
      const files = fp.files; if (!files.length) throw new Error('Pick a PDF first.');
      const add = +segVal($('#o-a')); const only = $('#o-only').value; const outs = [];
      for (const f of files) {
        const d = await libDoc(f);
        for (const i of new Set(parseRanges($('#o-pages').value, d.getPageCount()))) {
          const p = d.getPage(i); const cur = p.getRotation().angle;
          const land = (cur % 180 === 0) ? p.getWidth() > p.getHeight() : p.getHeight() > p.getWidth();
          if (only === 'p' && land) continue; if (only === 'l' && !land) continue;
          p.setRotation(degrees((cur + add) % 360));
        }
        outs.push({ name: baseName(f.name) + '_rotated.pdf', blob: blobOf(await savePdf(d)) });
      }
      ctx.result(outs, { zipName: 'rotated.zip' });
    });
    segment($('#o-a'));
  };

  /** Where to put a box of size w x h on a page, given a 3x3 position like 'bc' (bottom centre). Works on rotated pages too. */
  function placeOnPage(page, pos, w, hgt, margin) {
    const { width: W, height: H } = page.getSize(); const rot = page.getRotation().angle % 360;
    // visible width/height
    const vw = rot % 180 ? H : W, vh = rot % 180 ? W : H;
    const v = pos[0], hz = pos[1];
    const vx = hz === 'l' ? margin : hz === 'r' ? vw - margin - w : (vw - w) / 2;
    const vyTop = v === 't' ? margin : v === 'b' ? vh - margin - hgt : (vh - hgt) / 2; // from visible top
    // visible (top-left origin) -> PDF user space, plus the rotation to apply to the drawing
    const vb = vyTop + hgt; // visible bottom of the box, from top
    if (rot === 90) return { x: vb, y: vx, rotate: degrees(90) };
    if (rot === 180) return { x: W - vx, y: vb, rotate: degrees(180) };
    if (rot === 270) return { x: W - vb, y: H - vx, rotate: degrees(270) };
    return { x: vx, y: vh - vb, rotate: degrees(0) };
  }
  const visibleSize = (page) => { const { width: W, height: H } = page.getSize(); return page.getRotation().angle % 180 ? { w: H, h: W } : { w: W, h: H }; };
  function posGrid(id, def) {
    const cells = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
    return `<div id="${id}" style="display:grid;grid-template-columns:repeat(3,34px);gap:4px">${cells.map((c) => `<button type="button" class="btn sm${c === def ? ' on' : ''}" data-v="${c}" style="height:28px" title="${c}">${c === def ? '●' : '·'}</button>`).join('')}</div>`;
  }
  function wirePos(el) { segment(el, () => el.querySelectorAll('button').forEach((b) => { b.textContent = b.classList.contains('on') ? '●' : '·'; })); }

  /* ---- Page numbers */
  RUN.pagenumbers = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`
      <div class="fld"><label class="l">Position</label>${posGrid('o-pos', 'bc')}</div>
      <div class="fld"><label class="l">Text</label><select id="o-fmt"><option value="{n}">1</option><option value="Page {n}">Page 1</option><option value="Page {n} of {total}">Page 1 of 9</option><option value="{n} / {total}">1 / 9</option><option value="- {n} -">- 1 -</option></select></div>
      <div class="row fld"><div><label class="l">First number</label><input type="number" id="o-start" value="1"></div><div><label class="l">Size</label><input type="number" id="o-size" value="11" min="6" max="48"></div></div>
      <div class="row fld"><div><label class="l">Margin (pt)</label><input type="number" id="o-mg" value="24"></div><div><label class="l">Colour</label><input type="color" id="o-col" value="#000000" style="width:100%;height:32px"></div></div>
      <div class="fld"><label class="l">Pages to number</label><input type="text" id="o-pages" placeholder="All, or e.g. 2-"></div>
      <label class="chk"><input type="checkbox" id="o-bold"> Bold</label>`, 'Add page numbers <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const d = await libDoc(f); const font = await d.embedFont($('#o-bold').checked ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
      const idx = parseRanges($('#o-pages').value, d.getPageCount());
      const size = +$('#o-size').value || 11, pos = segVal($('#o-pos')), mg = +$('#o-mg').value || 0, color = hexRgb($('#o-col').value);
      let n = +$('#o-start').value || 1; const total = idx.length + n - 1;
      for (const i of idx) {
        const p = d.getPage(i); const text = $('#o-fmt').value.replace('{n}', n).replace('{total}', total);
        const w = font.widthOfTextAtSize(text, size);
        const at = placeOnPage(p, pos, w, size, mg);
        p.drawText(text, { x: at.x, y: at.y + (at.rotate.angle ? 0 : size * 0.22), size, font, color, rotate: at.rotate });
        n++;
      }
      ctx.result([{ name: baseName(f.name) + '_numbered.pdf', blob: blobOf(await savePdf(d)) }]);
    });
    wirePos($('#o-pos'));
  };

  /* ---- Watermark */
  RUN.watermark = (ctx) => {
    const fp = filePicker(ctx, {});
    let logo = null;
    ctx.sidePanel(`
      <div class="fld"><label class="l">Type</label><div class="seg" id="o-k"><button class="btn sm on" data-v="text">Text</button><button class="btn sm" data-v="image">Image / logo</button></div></div>
      <div id="w-text"><div class="fld"><label class="l">Text</label><input type="text" id="o-t" value="CONFIDENTIAL"></div>
        <div class="row fld"><div><label class="l">Size</label><input type="number" id="o-size" value="60"></div><div><label class="l">Colour</label><input type="color" id="o-col" value="#e5322d" style="width:100%;height:32px"></div></div>
        <label class="chk"><input type="checkbox" id="o-bold" checked> Bold</label></div>
      <div id="w-img" hidden><div class="fld"><label class="l">Image</label><input type="file" id="o-img" accept="image/png,image/jpeg"></div>
        <div class="fld"><label class="l">Width (% of page)</label><input type="number" id="o-iw" value="40" min="5" max="100"></div></div>
      <div class="fld"><label class="l">Position</label>${posGrid('o-pos', 'mc')}<label class="chk"><input type="checkbox" id="o-tile"> Repeat over the whole page</label></div>
      <div class="row fld"><div><label class="l">See-through</label><select id="o-op"><option value="0.15">85%</option><option value="0.3" selected>70%</option><option value="0.5">50%</option><option value="1">None</option></select></div>
        <div><label class="l">Turn</label><select id="o-rot"><option value="0">0°</option><option value="45" selected>45°</option><option value="90">90°</option><option value="-45">-45°</option></select></div></div>
      <div class="fld"><label class="l">Pages</label><input type="text" id="o-pages" placeholder="All pages"></div>`, 'Add watermark <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const d = await libDoc(f); const kind = segVal($('#o-k')); const op = +$('#o-op').value; const rot = +$('#o-rot').value; const tile = $('#o-tile').checked; const pos = segVal($('#o-pos'));
      let font, text, size, color, img, embedText = null;
      if (kind === 'text') {
        text = $('#o-t').value || 'WATERMARK'; size = +$('#o-size').value || 60; color = $('#o-col').value;
        if (winAnsiSafe(text)) font = await d.embedFont($('#o-bold').checked ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
        else { const ti = textImage(text, size, color, $('#o-bold').checked); embedText = { img: await d.embedPng(await canvasBytes(ti.canvas, 'image/png')), w: ti.w, h: ti.h }; }
      } else {
        if (!logo) throw new Error('Pick the image for the watermark.');
        const im = await imageForPdf(logo); img = im.type === 'png' ? await d.embedPng(im.bytes) : await d.embedJpg(im.bytes);
      }
      for (const i of new Set(parseRanges($('#o-pages').value, d.getPageCount()))) {
        const p = d.getPage(i); const vs = visibleSize(p);
        let w, hh;
        if (kind === 'text') { if (font) { w = font.widthOfTextAtSize(text, size); hh = size; } else { w = embedText.w; hh = embedText.h; } }
        else { w = vs.w * (+$('#o-iw').value || 40) / 100; hh = w * img.height / img.width; }
        const spots = [];
        if (tile) { const sx = w + 80, sy = hh + 90; for (let y = 20; y < vs.h; y += sy) for (let x = ((y / sy) % 2) * sx / 2 - sx / 2; x < vs.w; x += sx) spots.push([x, y]); }
        else spots.push(null);
        for (const s of spots) {
          let at;
          if (s) { at = visToPdf(p, s[0], s[1] + hh); } else at = placeOnPage(p, pos, w, hh, 30);
          // rotate around the box centre
          const a = (at.rotate.angle + rot) * Math.PI / 180; const r0 = at.rotate.angle * Math.PI / 180;
          const cx = at.x + (w / 2) * Math.cos(r0) - (hh / 2) * Math.sin(r0), cy = at.y + (w / 2) * Math.sin(r0) + (hh / 2) * Math.cos(r0);
          const x = cx - (w / 2) * Math.cos(a) + (hh / 2) * Math.sin(a), y = cy - (w / 2) * Math.sin(a) - (hh / 2) * Math.cos(a);
          const ro = degrees(at.rotate.angle + rot);
          if (kind === 'text' && font) p.drawText(text, { x, y, size, font, color: hexRgb(color), opacity: op, rotate: ro });
          else p.drawImage(kind === 'text' ? embedText.img : img, { x, y, width: w, height: hh, opacity: op, rotate: ro });
        }
      }
      ctx.result([{ name: baseName(f.name) + '_watermark.pdf', blob: blobOf(await savePdf(d)) }]);
    });
    segment($('#o-k'), (v) => { $('#w-text').hidden = v !== 'text'; $('#w-img').hidden = v !== 'image'; });
    wirePos($('#o-pos'));
    $('#o-img').onchange = (e) => { logo = e.target.files[0] || null; };
  }
  /** visible point (from top-left) -> PDF point + rotation for that page */
  function visToPdf(page, vx, vyBottomFromTop) {
    const { width: W, height: H } = page.getSize(); const rot = page.getRotation().angle % 360; const vb = vyBottomFromTop;
    const vh = rot % 180 ? W : H;
    if (rot === 90) return { x: vb, y: vx, rotate: degrees(90) };
    if (rot === 180) return { x: W - vx, y: vb, rotate: degrees(180) };
    if (rot === 270) return { x: W - vb, y: H - vx, rotate: degrees(270) };
    return { x: vx, y: vh - vb, rotate: degrees(0) };
  }

  /* ---- Crop: drag a box on page 1 (or any page), apply to chosen pages */
  RUN.crop = (ctx) => {
    let doc = null, file = null, pageNo = 1, box = null, canvas = null, scale = 1;
    const area = h('<div style="margin-top:12px"></div>');
    filePicker(ctx, { onChange: async (fs) => { file = fs[0] || null; area.innerHTML = ''; box = null; if (!file) return; try { doc = await jsDoc(file); pageNo = 1; await draw(); } catch (e) { ctx.fail(e); } } });
    ctx.main.appendChild(area);
    async function draw() {
      const page = await doc.getPage(pageNo); const vp = page.getViewport({ scale: 1 });
      scale = Math.min(1.6, (area.clientWidth || 700) / vp.width);
      canvas = await renderPage(doc, pageNo, scale);
      area.innerHTML = `<div class="row" style="margin-bottom:8px;flex-wrap:wrap"><span class="muted" style="flex:2">Drag on the page to mark the area to keep.</span>
        <button class="btn sm" id="c-prev" ${pageNo <= 1 ? 'disabled' : ''}><i class="bi bi-chevron-left"></i></button><b style="flex:0 0 auto">Page ${pageNo} / ${doc.numPages}</b><button class="btn sm" id="c-next" ${pageNo >= doc.numPages ? 'disabled' : ''}><i class="bi bi-chevron-right"></i></button></div>`;
      const wrap = h('<div class="cropwrap"></div>'); wrap.appendChild(canvas); area.appendChild(wrap);
      canvas.style.width = canvas.width + 'px';
      $('#c-prev').onclick = () => { pageNo--; draw(); }; $('#c-next').onclick = () => { pageNo++; draw(); };
      const bx = h('<div class="cropbox" hidden></div>'); wrap.appendChild(bx);
      const show = () => { if (!box) { bx.hidden = true; return; } bx.hidden = false; Object.assign(bx.style, { left: box.x * scale + 'px', top: box.y * scale + 'px', width: box.w * scale + 'px', height: box.h * scale + 'px' }); };
      show();
      let start = null;
      wrap.onpointerdown = (e) => { const r = canvas.getBoundingClientRect(); const k = canvas.width / r.width; start = { x: (e.clientX - r.left) * k / scale, y: (e.clientY - r.top) * k / scale, k, r }; wrap.setPointerCapture(e.pointerId); };
      wrap.onpointermove = (e) => { if (!start) return; const x = Math.max(0, Math.min(vp.width, (e.clientX - start.r.left) * start.k / scale)), y = Math.max(0, Math.min(vp.height, (e.clientY - start.r.top) * start.k / scale)); box = { x: Math.min(x, start.x), y: Math.min(y, start.y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) }; show(); };
      wrap.onpointerup = () => { start = null; if (box && (box.w < 5 || box.h < 5)) { box = null; show(); } };
      ctx.pageVp = vp;
    }
    ctx.sidePanel(`<div class="fld"><label class="l">Apply to</label><select id="o-ap"><option value="all">All pages</option><option value="this">Only the page shown</option></select></div>
      <div class="note info">The area is kept at the same place on every page. Content outside is hidden (cropped), not deleted - use Redact to remove things for good.</div>`, 'Crop PDF <i class="bi bi-arrow-right"></i>', async () => {
      if (!file) throw new Error('Pick a PDF first.'); if (!box) throw new Error('Drag on the page to mark the area to keep.');
      const d = await libDoc(file);
      const idx = $('#o-ap').value === 'this' ? [pageNo - 1] : d.getPageIndices();
      const ref = ctx.pageVp; // visible size of the page the box was drawn on
      for (const i of idx) {
        const p = d.getPage(i); const vs = visibleSize(p);
        // same relative box on pages of other sizes
        const bx = { x: box.x / ref.width * vs.w, y: box.y / ref.height * vs.h, w: box.w / ref.width * vs.w, h: box.h / ref.height * vs.h };
        const a = visToPdf(p, bx.x, bx.y + bx.h), b = visToPdf(p, bx.x + bx.w, bx.y);
        const cb = p.getCropBox(); // offset of the visible area
        const x1 = Math.min(a.x, b.x) + cb.x, y1 = Math.min(a.y, b.y) + cb.y, x2 = Math.max(a.x, b.x) + cb.x, y2 = Math.max(a.y, b.y) + cb.y;
        p.setCropBox(x1, y1, x2 - x1, y2 - y1); p.setMediaBox(x1, y1, x2 - x1, y2 - y1);
      }
      ctx.result([{ name: baseName(file.name) + '_cropped.pdf', blob: blobOf(await savePdf(d)) }]);
    });
  };

  /* ---- PDF Forms: list fields, fill, optional flatten */
  // pdf-lib.min.js renames its classes, so tell field kinds apart with instanceof
  function fieldType(fl) {
    const L = window.PDFLib;
    if (fl instanceof L.PDFTextField) return 'PDFTextField';
    if (fl instanceof L.PDFCheckBox) return 'PDFCheckBox';
    if (fl instanceof L.PDFDropdown) return 'PDFDropdown';
    if (fl instanceof L.PDFOptionList) return 'PDFOptionList';
    if (fl instanceof L.PDFRadioGroup) return 'PDFRadioGroup';
    if (fl instanceof L.PDFSignature) return 'PDFSignature';
    if (fl instanceof L.PDFButton) return 'PDFButton';
    return 'PDFField';
  }
  RUN.forms = (ctx) => {
    let file = null, doc = null, fields = [];
    const box = h('<div style="margin-top:12px"></div>');
    filePicker(ctx, { onChange: async (fs) => {
      file = fs[0] || null; box.innerHTML = ''; fields = [];
      if (!file) return;
      try {
        doc = await libDoc(file); const form = doc.getForm(); fields = form.getFields();
        if (!fields.length) { box.innerHTML = '<div class="note">This PDF has no fillable form fields. Use <a href="#edit">Edit PDF</a> to type text on it instead.</div>'; return; }
        box.innerHTML = `<table class="tbl"><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody></tbody></table>`;
        const tb = box.querySelector('tbody');
        fields.forEach((fl, i) => {
          const type = fieldType(fl); const name = fl.getName();
          let input = '';
          try {
            if (type === 'PDFTextField') input = `<input type="text" data-i="${i}" value="${esc(fl.getText() || '')}" style="width:100%;border:1px solid var(--line);border-radius:6px;padding:4px 6px">`;
            else if (type === 'PDFCheckBox') input = `<input type="checkbox" data-i="${i}" ${fl.isChecked() ? 'checked' : ''}>`;
            else if (type === 'PDFDropdown' || type === 'PDFOptionList') { const sel = fl.getSelected(); input = `<select data-i="${i}" style="width:100%"><option value=""></option>${fl.getOptions().map((o) => `<option ${sel.includes(o) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`; }
            else if (type === 'PDFRadioGroup') { const sel = fl.getSelected(); input = `<select data-i="${i}" style="width:100%"><option value=""></option>${fl.getOptions().map((o) => `<option ${sel === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`; }
            else input = `<span class="muted">${esc(type.replace('PDF', ''))} - not editable here</span>`;
          } catch (_) { input = '<span class="muted">cannot read</span>'; }
          tb.appendChild(h(`<tr><td>${esc(name)}</td><td>${input}</td></tr>`));
        });
      } catch (e) { ctx.fail(e); }
    } });
    ctx.main.appendChild(box);
    ctx.sidePanel(`<label class="chk"><input type="checkbox" id="o-flat"> Lock the answers (flatten - fields can no longer be changed)</label>`, 'Save filled PDF <i class="bi bi-arrow-right"></i>', async () => {
      if (!doc || !fields.length) throw new Error('Pick a PDF that has form fields.');
      box.querySelectorAll('[data-i]').forEach((el) => {
        const fl = fields[+el.dataset.i]; const type = fieldType(fl);
        if (type === 'PDFTextField') fl.setText(el.value);
        else if (type === 'PDFCheckBox') { if (el.checked) fl.check(); else fl.uncheck(); }
        else if (type === 'PDFDropdown' || type === 'PDFOptionList') { if (el.value) fl.select(el.value); else fl.clear(); }
        else if (type === 'PDFRadioGroup') { if (el.value) fl.select(el.value); else fl.clear(); }
      });
      const form = doc.getForm();
      try { form.updateFieldAppearances(await doc.embedFont(StandardFonts.Helvetica)); } catch (_) { /* non-Latin text keeps the default look */ }
      if ($('#o-flat').checked) form.flatten();
      ctx.result([{ name: baseName(file.name) + '_filled.pdf', blob: blobOf(await savePdf(doc)) }]);
    });
  };

  /* ---- Unlock */
  RUN.unlock = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`<div class="fld"><label class="l">Password</label><input type="password" id="o-pw" placeholder="Leave empty if it opens without one" autocomplete="off"></div>
      <div class="note info">Only unlock files you are allowed to. If the PDF opens without a password (it only blocks printing / copying), leave the box empty.</div>`, 'Unlock PDF <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const bytes = await readBytes(f); let d;
      const pw = $('#o-pw').value;
      try { d = await PDFDocument.load(bytes, { password: pw, updateMetadata: false }); }
      catch (e) {
        try { d = await PDFDocument.load(bytes, { updateMetadata: false }); if (d.isEncrypted) throw e; }
        catch (_) { throw new Error(pw ? 'Wrong password.' : 'This PDF needs its password - type it in the box.'); }
      }
      ctx.result([{ name: baseName(f.name) + '_unlocked.pdf', blob: blobOf(await d.save({ useObjectStreams: true })) }], { detail: 'Password removed' });
    });
  };

  /* ---- Protect (encrypt). In the browser when Web Crypto is there (https / localhost), else on the server. */
  RUN.protect = (ctx) => {
    const fp = filePicker(ctx, {});
    ctx.sidePanel(`<div class="fld"><label class="l">Password to open</label><input type="password" id="o-pw" autocomplete="new-password"></div>
      <div class="fld"><label class="l">Repeat password</label><input type="password" id="o-pw2" autocomplete="new-password"></div>
      <div class="fld"><label class="l">Allow people with the password to</label>
        <label class="chk"><input type="checkbox" id="o-print" checked> Print</label>
        <label class="chk"><input type="checkbox" id="o-copy" checked> Copy text</label>
        <label class="chk"><input type="checkbox" id="o-mod"> Change the document</label></div>
      <div class="note info">AES-256 encryption. Keep the password safe - it cannot be recovered.</div>`, 'Protect PDF <i class="bi bi-arrow-right"></i>', async () => {
      const f = fp.files[0]; if (!f) throw new Error('Pick a PDF first.');
      const pw = $('#o-pw').value; if (pw.length < 4) throw new Error('Use a password of at least 4 characters.');
      if (pw !== $('#o-pw2').value) throw new Error('The two passwords are not the same.');
      const perms = { printing: $('#o-print').checked ? 'highResolution' : false, copying: $('#o-copy').checked, modifying: $('#o-mod').checked, annotating: $('#o-mod').checked, fillingForms: true, contentAccessibility: true, documentAssembly: $('#o-mod').checked };
      let bytes;
      if (window.crypto && window.crypto.subtle && window.isSecureContext) {
        const d = await libDoc(f);
        // owner password: random, so the limits cannot be lifted with the open password
        const owner = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('');
        await d.encrypt({ userPassword: pw, ownerPassword: owner, permissions: perms });
        bytes = await d.save({ useObjectStreams: false });
      } else {
        const src = await libDoc(f); const plain = await src.save();
        const token = localStorage.getItem('token') || '';
        const u = JSON.parse(localStorage.getItem('user') || '{}');
        const r = await fetch('/api/pdf-tools/protect', { method: 'POST', body: plain, headers: { 'Content-Type': 'application/pdf', 'X-Pdf-Password': b64(pw), 'X-Pdf-Permissions': b64(JSON.stringify(perms)), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(u.username ? { 'X-User-Name': u.username } : {}) } });
        if (!r.ok) { let m = 'HTTP ' + r.status; try { m = (await r.json()).error || m; } catch (_) { /* not json */ } throw new Error('Server could not protect the file: ' + m); }
        bytes = new Uint8Array(await r.arrayBuffer());
      }
      ctx.result([{ name: baseName(f.name) + '_protected.pdf', blob: blobOf(bytes) }], { detail: 'Password added' });
    });
  };
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));

  /* ---- Compare: page pictures side by side + a red picture of the differences + text changes */
  RUN.compare = (ctx) => {
    ctx.main.innerHTML = '<div class="row" style="align-items:flex-start;gap:12px"><div id="cA"></div><div id="cB"></div></div><div id="cOut" style="margin-top:14px"></div>';
    const mk = (id, label) => { const sub = makeCtx(ctx.tool); sub.main = $(id); return filePicker(sub, { label }); };
    const a = mk('#cA', 'Old version (PDF)'), b = mk('#cB', 'New version (PDF)');
    let A = null, B = null, pageNo = 1, texts = null;
    ctx.sidePanel(`<div class="fld"><label class="l">Sensitivity</label><select id="o-th"><option value="24">Normal</option><option value="8">High (small changes)</option><option value="60">Low (big changes only)</option></select></div>`, 'Compare <i class="bi bi-arrow-right"></i>', async () => {
      if (!a.files[0] || !b.files[0]) throw new Error('Pick both PDFs.');
      A = await jsDoc(a.files[0]); B = await jsDoc(b.files[0]); pageNo = 1;
      const ta = await pageTexts(A), tb = await pageTexts(B); texts = [ta, tb];
      await show();
    });
    async function show() {
      const out = $('#cOut'); const n = Math.max(A.numPages, B.numPages);
      out.innerHTML = `<div class="row" style="margin-bottom:8px"><b style="flex:2">Page ${pageNo} of ${n}${A.numPages !== B.numPages ? ` <span class="muted">(old has ${A.numPages}, new has ${B.numPages} pages)</span>` : ''}</b>
        <button class="btn sm" id="k-p" ${pageNo <= 1 ? 'disabled' : ''} style="flex:0 0 auto"><i class="bi bi-chevron-left"></i> Prev</button><button class="btn sm" id="k-n" ${pageNo >= n ? 'disabled' : ''} style="flex:0 0 auto">Next <i class="bi bi-chevron-right"></i></button></div>
        <div class="cmp"><figure><figcaption>Old</figcaption><div id="k-a"></div></figure><figure><figcaption>New</figcaption><div id="k-b"></div></figure><figure><figcaption>Differences (red)</figcaption><div id="k-d"></div></figure></div><div id="k-t" style="margin-top:12px"></div>`;
      $('#k-p').onclick = () => { pageNo--; show(); }; $('#k-n').onclick = () => { pageNo++; show(); };
      const s = 1.1;
      const ca = pageNo <= A.numPages ? await renderPage(A, pageNo, s) : null;
      const cb = pageNo <= B.numPages ? await renderPage(B, pageNo, s) : null;
      if (ca) $('#k-a').appendChild(ca); else $('#k-a').innerHTML = '<p class="muted">no page</p>';
      if (cb) $('#k-b').appendChild(cb); else $('#k-b').innerHTML = '<p class="muted">no page</p>';
      let changed = 0;
      if (ca && cb) {
        const w = Math.max(ca.width, cb.width), hh = Math.max(ca.height, cb.height);
        const d = document.createElement('canvas'); d.width = w; d.height = hh; const dx = d.getContext('2d');
        const get = (c) => { const t = document.createElement('canvas'); t.width = w; t.height = hh; const x = t.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, hh); x.drawImage(c, 0, 0); return x.getImageData(0, 0, w, hh); };
        const ia = get(ca), ib = get(cb), o = dx.createImageData(w, hh), th = +$('#o-th').value;
        for (let i = 0; i < ia.data.length; i += 4) {
          const diff = Math.abs(ia.data[i] - ib.data[i]) + Math.abs(ia.data[i + 1] - ib.data[i + 1]) + Math.abs(ia.data[i + 2] - ib.data[i + 2]);
          const g = (ib.data[i] + ib.data[i + 1] + ib.data[i + 2]) / 3;
          if (diff > th * 3) { o.data[i] = 229; o.data[i + 1] = 50; o.data[i + 2] = 45; changed++; } else { const v = 255 - (255 - g) * 0.3; o.data[i] = o.data[i + 1] = o.data[i + 2] = v; }
          o.data[i + 3] = 255;
        }
        dx.putImageData(o, 0, 0); $('#k-d').appendChild(d);
      } else $('#k-d').innerHTML = '<p class="muted">page only in one file</p>';
      // text changes (line level)
      const la = (texts[0][pageNo - 1]?.lines || []).map((l) => l.text), lb = (texts[1][pageNo - 1]?.lines || []).map((l) => l.text);
      const ops = lineDiff(la, lb).filter((x) => x.t !== '=');
      $('#k-t').innerHTML = `<b>${changed ? 'Picture differences found' : 'Pages look the same'}${ops.length ? ` · ${ops.length} text line(s) changed` : ''}</b>` +
        (ops.length ? `<table class="tbl" style="margin-top:6px">${ops.slice(0, 200).map((x) => `<tr class="${x.t === '-' ? 'diff-del' : 'diff-add'}"><td style="width:24px">${x.t === '-' ? '−' : '+'}</td><td>${esc(x.s)}</td></tr>`).join('')}</table>` : '');
    }
  };
  /** Simple LCS line diff. */
  function lineDiff(a, b) {
    if (a.length * b.length > 4e6) return [...a.map((s) => ({ t: '-', s })), ...b.map((s) => ({ t: '+', s }))];
    const n = a.length, m = b.length; const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < n && j < m) { if (a[i] === b[j]) { out.push({ t: '=', s: a[i] }); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: '-', s: a[i++] }); else out.push({ t: '+', s: b[j++] }); }
    while (i < n) out.push({ t: '-', s: a[i++] }); while (j < m) out.push({ t: '+', s: b[j++] });
    return out;
  }

  /* ================================================ page editor: Edit / Sign / Redact */
  RUN.edit = (ctx) => pageEditor(ctx, 'edit');
  RUN.sign = (ctx) => pageEditor(ctx, 'sign');
  RUN.redact = (ctx) => pageEditor(ctx, 'redact');

  function pageEditor(ctx, mode) {
    const TOOLSETS = {
      edit: [['select', 'bi-cursor', 'Select'], ['text', 'bi-fonts', 'Text'], ['rect', 'bi-square', 'Box'], ['whiteout', 'bi-eraser', 'White-out'], ['highlight', 'bi-highlighter', 'Highlight'], ['line', 'bi-slash-lg', 'Line'], ['draw', 'bi-brush', 'Draw'], ['image', 'bi-image', 'Image']],
      sign: [['select', 'bi-cursor', 'Select'], ['signature', 'bi-pen', 'Signature'], ['initials', 'bi-type', 'Initials'], ['date', 'bi-calendar-event', 'Date'], ['text', 'bi-fonts', 'Text']],
      redact: [['select', 'bi-cursor', 'Select'], ['redact', 'bi-square-fill', 'Black-out area'], ['redactpage', 'bi-file-earmark-x', 'Whole page']]
    };
    let file = null, doc = null, scale = 1.25, tool = mode === 'redact' ? 'redact' : (mode === 'sign' ? 'signature' : 'text');
    const items = []; // {id,page,type,x,y,w,h, text,size,color,bold, src, el}
    let sel = null, seq = 0, sigData = { signature: null, initials: null };
    const bar = h(`<div class="ed-tools" hidden>${TOOLSETS[mode].map(([id, ic, lb]) => `<button class="btn sm${id === tool ? ' on' : ''}" data-t="${id}"><i class="bi ${ic}"></i> ${lb}</button>`).join('')}
      <span style="flex:1"></span><button class="btn sm" data-z="-"><i class="bi bi-zoom-out"></i></button><button class="btn sm" data-z="+"><i class="bi bi-zoom-in"></i></button></div>`);
    const pagesBox = h('<div class="ed-pages" hidden></div>');
    const imgInput = h('<input type="file" accept="image/png,image/jpeg" hidden>');
    filePicker(ctx, { onChange: async (fs) => { file = fs[0] || null; items.length = 0; sel = null; if (!file) { bar.hidden = pagesBox.hidden = true; return; } try { doc = await jsDoc(file); await drawPages(); bar.hidden = pagesBox.hidden = false; if (mode === 'sign' && !sigData.signature) openSigPad('signature'); } catch (e) { ctx.fail(e); } } });
    ctx.main.append(bar, pagesBox, imgInput);
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.z) { scale = Math.max(0.5, Math.min(3, scale + (b.dataset.z === '+' ? 0.25 : -0.25))); drawPages(); return; }
      tool = b.dataset.t; bar.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('on', x === b));
      if ((tool === 'signature' || tool === 'initials') && !sigData[tool]) openSigPad(tool);
      if (tool === 'image') imgInput.click();
    });
    let pendingImage = null;
    imgInput.onchange = async () => { const f = imgInput.files[0]; imgInput.value = ''; if (!f) return; pendingImage = await readDataUrl(f); ctx.clearErr(); toast('Click on a page to place the image'); };

    async function drawPages() {
      pagesBox.innerHTML = '';
      for (let i = 1; i <= doc.numPages; i++) {
        const c = await renderPage(doc, i, scale);
        const pg = h(`<div class="ed-page" data-p="${i - 1}"><span class="pn">${i}</span><div class="ov"></div></div>`);
        pg.prepend(c); c.style.width = c.width + 'px'; c.style.height = c.height + 'px';
        pg.style.width = c.width + 'px'; pg.style.height = c.height + 'px';
        pagesBox.appendChild(pg); wirePage(pg, i - 1);
        if (i % 3 === 0) await sleep(0);
      }
      items.forEach((it) => mount(it));
    }
    function pageEl(p) { return pagesBox.querySelector(`.ed-page[data-p="${p}"]`); }
    function wirePage(pg, p) {
      const ov = pg.querySelector('.ov');
      let start = null, ghost = null, stroke = null;
      ov.addEventListener('pointerdown', (e) => {
        if (e.target !== ov) return;
        select(null);
        const r = ov.getBoundingClientRect(); const x = (e.clientX - r.left) / scale, y = (e.clientY - r.top) / scale;
        if (tool === 'select') return;
        if (['rect', 'whiteout', 'highlight', 'redact', 'line'].includes(tool)) {
          start = { x, y }; ghost = h('<div class="it" style="border:1px dashed #1c7ed6;background:rgba(28,126,214,.1)"></div>'); ov.appendChild(ghost); ov.setPointerCapture(e.pointerId); return;
        }
        if (tool === 'draw') { stroke = [[x, y]]; ghost = h(`<canvas class="drawing" width="${ov.clientWidth}" height="${ov.clientHeight}"></canvas>`); ov.appendChild(ghost); ov.setPointerCapture(e.pointerId); return; }
        if (tool === 'redactpage') { add({ page: p, type: 'redact', x: 0, y: 0, w: ov.clientWidth / scale, h: ov.clientHeight / scale }); return; }
        if (tool === 'text') { add({ page: p, type: 'text', x, y: y - 8, text: 'Type here', size: 14, color: '#000000', bold: false }, true); return; }
        if (tool === 'date') { add({ page: p, type: 'text', x, y: y - 8, text: new Date().toLocaleDateString('en-GB'), size: 12, color: '#000000' }); return; }
        if (tool === 'signature' || tool === 'initials') {
          const s = sigData[tool]; if (!s) { openSigPad(tool); return; }
          const w = tool === 'signature' ? 160 : 70; add({ page: p, type: 'image', x: x - w / 2, y: y - (w * s.h / s.w) / 2, w, h: w * s.h / s.w, src: s.url }); return;
        }
        if (tool === 'image') {
          if (!pendingImage) { imgInput.click(); return; }
          const im = new Image(); im.onload = () => { const w = Math.min(220, im.width); add({ page: p, type: 'image', x, y, w, h: w * im.height / im.width, src: pendingImage }); }; im.src = pendingImage; return;
        }
      });
      ov.addEventListener('pointermove', (e) => {
        const r = ov.getBoundingClientRect(); const x = (e.clientX - r.left) / scale, y = (e.clientY - r.top) / scale;
        if (start && ghost) { const b = { x: Math.min(x, start.x), y: Math.min(y, start.y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) }; Object.assign(ghost.style, { left: b.x * scale + 'px', top: b.y * scale + 'px', width: b.w * scale + 'px', height: b.h * scale + 'px' }); }
        if (stroke) { stroke.push([x, y]); const g = ghost.getContext('2d'); g.strokeStyle = drawColor(); g.lineWidth = 2.2 * scale; g.lineCap = g.lineJoin = 'round'; g.beginPath(); const a = stroke[stroke.length - 2]; g.moveTo(a[0] * scale, a[1] * scale); g.lineTo(x * scale, y * scale); g.stroke(); }
      });
      ov.addEventListener('pointerup', (e) => {
        const r = ov.getBoundingClientRect(); const x = (e.clientX - r.left) / scale, y = (e.clientY - r.top) / scale;
        if (start) {
          ghost.remove();
          if (tool === 'line') { if (Math.hypot(x - start.x, y - start.y) > 4) add({ page: p, type: 'line', x: Math.min(x, start.x), y: Math.min(y, start.y), w: Math.abs(x - start.x) || 1, h: Math.abs(y - start.y) || 1, flip: (x - start.x) * (y - start.y) < 0, color: drawColor() }); }
          else { const b = { x: Math.min(x, start.x), y: Math.min(y, start.y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) }; if (b.w > 3 && b.h > 3) add({ page: p, type: tool, ...b, color: tool === 'rect' ? drawColor() : undefined }); }
          start = ghost = null;
        }
        if (stroke) {
          ghost.remove();
          if (stroke.length > 1) {
            const xs = stroke.map((q) => q[0]), ys = stroke.map((q) => q[1]); const pad = 3;
            const bx = Math.min(...xs) - pad, by = Math.min(...ys) - pad, bw = Math.max(...xs) - bx + pad, bh = Math.max(...ys) - by + pad;
            const k = 3; const c = document.createElement('canvas'); c.width = Math.ceil(bw * k); c.height = Math.ceil(bh * k);
            const g = c.getContext('2d'); g.strokeStyle = drawColor(); g.lineWidth = 2.2 * k; g.lineCap = g.lineJoin = 'round'; g.beginPath();
            stroke.forEach(([sx, sy], i) => { const X = (sx - bx) * k, Y = (sy - by) * k; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); }); g.stroke();
            add({ page: p, type: 'image', x: bx, y: by, w: bw, h: bh, src: c.toDataURL('image/png') });
          }
          stroke = ghost = null;
        }
      });
    }
    function drawColor() { return ($('#e-col') && $('#e-col').value) || '#1c3faa'; }
    function add(it, focus) { it.id = ++seq; items.push(it); mount(it); select(it); if (focus && it.type === 'text') { const t = $('#e-text'); if (t) { t.focus(); t.select(); } } }
    function mount(it) {
      it.el && it.el.remove();
      const pg = pageEl(it.page); if (!pg) return;
      const el = h(`<div class="it ${esc(it.type)}"><span class="rs"></span></div>`);
      it.el = el; style(it); pg.querySelector('.ov').appendChild(el);
      let drag = null;
      el.addEventListener('pointerdown', (e) => {
        e.stopPropagation(); select(it);
        drag = { sx: e.clientX, sy: e.clientY, x: it.x, y: it.y, w: it.w, h: it.h, size: it.size, rs: e.target.classList.contains('rs') };
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointermove', (e) => {
        if (!drag) return; const dx = (e.clientX - drag.sx) / scale, dy = (e.clientY - drag.sy) / scale;
        if (drag.rs) {
          if (it.type === 'text') it.size = Math.max(5, Math.round(drag.size * (1 + dy / Math.max(10, drag.size * 1.2))));
          else { it.w = Math.max(6, drag.w + dx); it.h = (it.type === 'image') ? it.w * drag.h / drag.w : Math.max(4, drag.h + dy); }
        } else { it.x = drag.x + dx; it.y = drag.y + dy; }
        style(it);
      });
      el.addEventListener('pointerup', () => { drag = null; if (sel === it) sideProps(); });
      el.addEventListener('dblclick', () => { if (it.type === 'text') { const t = $('#e-text'); t && t.focus(); } });
    }
    function style(it) {
      const el = it.el; const s = scale;
      el.style.left = it.x * s + 'px'; el.style.top = it.y * s + 'px';
      el.querySelectorAll('img,svg,.tx').forEach((x) => x.remove());
      if (it.type === 'text') {
        el.style.width = el.style.height = ''; const tx = h('<span class="tx"></span>'); tx.textContent = it.text;
        Object.assign(tx.style, { fontSize: it.size * s + 'px', color: it.color, fontWeight: it.bold ? '700' : '400', fontFamily: 'Helvetica, Arial, sans-serif' }); el.prepend(tx);
      } else {
        el.style.width = it.w * s + 'px'; el.style.height = it.h * s + 'px';
        el.style.background = it.type === 'whiteout' ? '#fff' : it.type === 'highlight' ? 'rgba(255,230,0,.4)' : it.type === 'redact' ? '#000' : 'transparent';
        el.style.outline = it.type === 'rect' ? `${2 * s}px solid ${it.color}` : it.type === 'whiteout' ? '1px solid #ddd' : '';
        el.style.outlineOffset = it.type === 'rect' ? `-${2 * s}px` : '';
        if (it.type === 'image') { const im = document.createElement('img'); im.alt = ''; im.src = it.src; el.prepend(im); }
        if (it.type === 'line') el.prepend(h(`<svg width="100%" height="100%" viewBox="0 0 ${it.w} ${it.h}" preserveAspectRatio="none" style="display:block;overflow:visible"><line x1="0" y1="${it.flip ? it.h : 0}" x2="${it.w}" y2="${it.flip ? 0 : it.h}" stroke="${esc(it.color)}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`));
      }
    }
    function select(it) { sel = it; items.forEach((x) => x.el && x.el.classList.toggle('sel', x === it)); sideProps(); }
    document.addEventListener('keydown', (e) => { if (!sel || !document.contains(pagesBox)) return; if ((e.key === 'Delete' || e.key === 'Backspace') && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); remove(sel); } });
    function remove(it) { it.el && it.el.remove(); items.splice(items.indexOf(it), 1); select(null); }

    const intro = { edit: 'Pick a tool above the pages, then click (or drag) on the page. Drag things to move them; the blue corner resizes.', sign: 'Make your signature once, then click on the page where it goes. Drag to move, corner to resize.', redact: 'Drag boxes over what must disappear. Pages with black boxes are rebuilt as pictures, so the hidden text is really gone.' }[mode];
    ctx.sidePanel(`<div class="note info">${intro}</div><div id="e-props"></div>
      ${mode === 'edit' ? '<div class="fld"><label class="l">Pen / box colour</label><input type="color" id="e-col" value="#1c3faa" style="width:100%;height:32px"></div>' : ''}
      ${mode === 'sign' ? '<div class="row" style="margin-bottom:8px"><button class="btn sm" id="e-sig">Change signature</button><button class="btn sm" id="e-ini">Change initials</button></div>' : ''}
      ${mode === 'redact' ? '<div class="fld"><label class="l">Search and black out text</label><div class="row"><input type="text" id="e-find" placeholder="e.g. a phone number" style="flex:3"><button class="btn sm blue" id="e-findb" style="flex:0 0 auto">Find</button></div><div class="hint">Every match on every page gets a black box.</div></div>' : ''}`,
    `${mode === 'sign' ? 'Sign' : mode === 'redact' ? 'Redact' : 'Save'} PDF <i class="bi bi-arrow-right"></i>`, () => save());
    if (mode === 'sign') { $('#e-sig').onclick = () => openSigPad('signature'); $('#e-ini').onclick = () => openSigPad('initials'); }
    if (mode === 'redact') $('#e-findb').onclick = () => findRedact($('#e-find').value).catch((e) => ctx.fail(e));
    function sideProps() {
      const box = $('#e-props'); if (!box) return;
      if (!sel) { box.innerHTML = ''; return; }
      const it = sel;
      box.innerHTML = `<div class="panel" style="padding:10px;margin-bottom:10px;background:var(--soft)"><b style="font-size:12px">Selected: ${esc(it.type)}</b>
        ${it.type === 'text' ? `<div class="fld" style="margin-top:6px"><textarea id="e-text" style="min-height:60px;font-family:inherit;font-size:13px">${esc(it.text)}</textarea></div>
          <div class="row fld"><div><label class="l">Size</label><input type="number" id="e-size" value="${Number(it.size) || 12}" min="5" max="120"></div><div><label class="l">Colour</label><input type="color" id="e-tcol" value="${esc(it.color)}" style="width:100%;height:32px"></div></div>
          <label class="chk"><input type="checkbox" id="e-bold" ${it.bold ? 'checked' : ''}> Bold</label>` : ''}
        ${it.type === 'rect' || it.type === 'line' ? `<div class="fld"><label class="l">Colour</label><input type="color" id="e-tcol" value="${esc(it.color)}" style="width:100%;height:32px"></div>` : ''}
        <button class="btn sm" id="e-del" style="margin-top:4px"><i class="bi bi-trash"></i> Delete</button></div>`;
      const upd = () => { if ($('#e-text')) it.text = $('#e-text').value; if ($('#e-size')) it.size = +$('#e-size').value || 12; if ($('#e-tcol')) it.color = $('#e-tcol').value; if ($('#e-bold')) it.bold = $('#e-bold').checked; style(it); it.el.classList.add('sel'); };
      box.querySelectorAll('input,textarea').forEach((x) => x.addEventListener('input', upd));
      $('#e-del').onclick = () => remove(it);
    }
    function toast(msg) { const t = h(`<div class="note info">${esc(msg)}</div>`); ctx.side.prepend(t); setTimeout(() => t.remove(), 3500); }

    async function findRedact(q) {
      q = String(q || '').trim(); if (!q || !doc) return;
      let hits = 0; const ql = q.toLowerCase();
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i); const vp = page.getViewport({ scale: 1 }); const tc = await page.getTextContent();
        for (const it of tc.items) {
          const s = it.str || ''; let from = 0, k;
          while ((k = s.toLowerCase().indexOf(ql, from)) >= 0) {
            const hgt = Math.hypot(it.transform[2], it.transform[3]) || 10; const cw = s.length ? it.width / s.length : 0;
            const [x0, y0] = vp.convertToViewportPoint(it.transform[4] + cw * k, it.transform[5]);
            add({ page: i - 1, type: 'redact', x: x0 - 1, y: y0 - hgt * 0.95, w: cw * q.length + 2, h: hgt * 1.25 }); hits++; from = k + q.length;
          }
        }
      }
      select(null); toast(hits ? `${hits} match(es) blacked out - check them, then Redact.` : 'Not found (scanned pages cannot be searched - draw boxes by hand).');
    }

    function openSigPad(kind) {
      const m = h(`<div class="pt-modal"><div class="box" style="height:auto;width:min(560px,100%);padding:16px"><div class="pt" style="padding:0">
        <h3 style="margin:0 0 10px;font-size:16px">${kind === 'signature' ? 'Your signature' : 'Your initials'}</h3>
        <div class="seg" id="s-k" style="margin-bottom:10px"><button class="btn sm on" data-v="draw">Draw</button><button class="btn sm" data-v="type">Type</button><button class="btn sm" data-v="upload">Upload picture</button></div>
        <div id="s-draw"><canvas class="sigpad" width="1000" height="300"></canvas><div class="row" style="margin-top:6px"><input type="color" id="s-col" value="#0b2e8a" style="flex:0 0 46px;height:30px"><button class="btn sm" id="s-clr" style="flex:0 0 auto">Clear</button><span></span></div></div>
        <div id="s-type" hidden><input type="text" id="s-txt" placeholder="Your name" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:8px;font-size:15px">
          <div id="s-fonts" class="seg" style="margin-top:8px"></div></div>
        <div id="s-up" hidden><input type="file" id="s-file" accept="image/png,image/jpeg"><div class="hint muted" style="font-size:12px">A PNG with a clear background looks best. White is made see-through.</div></div>
        <div class="row" style="margin-top:14px;justify-content:flex-end"><span style="flex:3"></span><button class="btn" id="s-x">Cancel</button><button class="btn pri" id="s-ok">Use it</button></div></div></div></div>`);
      document.body.appendChild(m);
      const pad = m.querySelector('.sigpad'); const g = pad.getContext('2d'); let down = false, last = null, inked = false, kindNow = 'draw', font = 0, upload = null;
      const FONTS = ['"Segoe Script","Brush Script MT",cursive', '"Lucida Handwriting","Bradley Hand",cursive', 'Georgia,serif', '"Segoe UI",Arial,sans-serif'];
      m.querySelector('#s-fonts').innerHTML = FONTS.map((f, i) => `<button class="btn sm${i === 0 ? ' on' : ''}" data-v="${i}" style="font-family:${esc(f)};font-size:15px">Abc</button>`).join('');
      segment(m.querySelector('#s-fonts'), (v) => { font = +v; });
      segment(m.querySelector('#s-k'), (v) => { kindNow = v; m.querySelector('#s-draw').hidden = v !== 'draw'; m.querySelector('#s-type').hidden = v !== 'type'; m.querySelector('#s-up').hidden = v !== 'upload'; });
      const pt = (e) => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; };
      pad.onpointerdown = (e) => { down = true; last = pt(e); pad.setPointerCapture(e.pointerId); };
      pad.onpointermove = (e) => { if (!down) return; const p = pt(e); g.strokeStyle = m.querySelector('#s-col').value; g.lineWidth = 6; g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(...last); g.lineTo(...p); g.stroke(); last = p; inked = true; };
      pad.onpointerup = () => { down = false; };
      m.querySelector('#s-clr').onclick = () => { g.clearRect(0, 0, pad.width, pad.height); inked = false; };
      m.querySelector('#s-file').onchange = (e) => { upload = e.target.files[0] || null; };
      m.querySelector('#s-x').onclick = () => m.remove();
      m.querySelector('#s-ok').onclick = async () => {
        let c;
        if (kindNow === 'draw') { if (!inked) return; c = trim(pad); }
        else if (kindNow === 'type') {
          const t = m.querySelector('#s-txt').value.trim(); if (!t) return;
          c = document.createElement('canvas'); c.width = 1400; c.height = 300; const x = c.getContext('2d'); x.font = `110px ${FONTS[font]}`; x.fillStyle = m.querySelector('#s-col').value; x.textBaseline = 'middle'; x.fillText(t, 20, 150); c = trim(c);
        } else {
          if (!upload) return; const url = await readDataUrl(upload); const im = await new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = url; });
          c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
          const d = x.getImageData(0, 0, c.width, c.height); for (let i = 0; i < d.data.length; i += 4) if (d.data[i] > 235 && d.data[i + 1] > 235 && d.data[i + 2] > 235) d.data[i + 3] = 0; x.putImageData(d, 0, 0); c = trim(c);
        }
        sigData[kind] = { url: c.toDataURL('image/png'), w: c.width, h: c.height };
        m.remove(); tool = kind; bar.querySelectorAll('[data-t]').forEach((x) => x.classList.toggle('on', x.dataset.t === kind));
        toast('Now click on the page where it should go.');
      };
    }
    function trim(c) {
      const x = c.getContext('2d'); const d = x.getImageData(0, 0, c.width, c.height).data; let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
      for (let y = 0; y < c.height; y++) for (let X = 0; X < c.width; X++) if (d[(y * c.width + X) * 4 + 3] > 10) { if (X < x0) x0 = X; if (X > x1) x1 = X; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < x0) return c; const p = 8; x0 = Math.max(0, x0 - p); y0 = Math.max(0, y0 - p); x1 = Math.min(c.width - 1, x1 + p); y1 = Math.min(c.height - 1, y1 + p);
      const o = document.createElement('canvas'); o.width = x1 - x0 + 1; o.height = y1 - y0 + 1; o.getContext('2d').drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height); return o;
    }

    /** Write the items into the PDF. Item boxes are in visible-page points from the top-left. */
    async function save() {
      if (!file) throw new Error('Pick a PDF first.');
      if (!items.length) throw new Error(mode === 'redact' ? 'Draw at least one black box.' : 'Add something to the pages first.');
      if (mode === 'redact') {
        const byPage = new Map(); items.forEach((it) => { if (!byPage.has(it.page)) byPage.set(it.page, []); byPage.get(it.page).push(it); });
        const out = await rasterize(file, { dpi: 150, quality: 0.9, progress: ctx.progress, pageFilter: (i) => byPage.has(i),
          paint: (g, i, s) => { g.fillStyle = '#000'; byPage.get(i).forEach((it) => g.fillRect(it.x * s, it.y * s, it.w * s, it.h * s)); } });
        ctx.result([{ name: baseName(file.name) + '_redacted.pdf', blob: blobOf(out) }], { detail: `${items.length} area(s) on ${byPage.size} page(s) removed for good` });
        return;
      }
      const d = await libDoc(file);
      const fonts = {}; const fontFor = async (b) => (fonts[b] = fonts[b] || await d.embedFont(b ? StandardFonts.HelveticaBold : StandardFonts.Helvetica));
      const imgCache = new Map();
      for (const it of items) {
        const p = d.getPage(it.page); const cb = p.getCropBox();
        const at = (vx, vyb) => { const r = visToPdf(p, vx, vyb); return { x: r.x + cb.x, y: r.y + cb.y, rotate: r.rotate }; };
        if (it.type === 'text') {
          const lines = String(it.text).split('\n'); const lh = it.size * 1.15;
          if (winAnsiSafe(it.text)) {
            const font = await fontFor(!!it.bold);
            lines.forEach((ln, k) => { const a = at(it.x, it.y + lh * k + it.size * 0.93); p.drawText(ln, { x: a.x, y: a.y, size: it.size, font, color: hexRgb(it.color), rotate: a.rotate }); });
          } else {
            const ti = textImage(it.text, it.size, it.color, it.bold); const img = await d.embedPng(await canvasBytes(ti.canvas, 'image/png'));
            const a = at(it.x, it.y + ti.h); p.drawImage(img, { x: a.x, y: a.y, width: ti.w, height: ti.h, rotate: a.rotate });
          }
        } else if (it.type === 'image') {
          if (!imgCache.has(it.src)) { const raw = dataUrlBytes(it.src); imgCache.set(it.src, /^data:image\/png/i.test(it.src) ? await d.embedPng(raw) : await d.embedJpg(raw)); }
          const a = at(it.x, it.y + it.h); p.drawImage(imgCache.get(it.src), { x: a.x, y: a.y, width: it.w, height: it.h, rotate: a.rotate });
        } else if (it.type === 'line') {
          const s = at(it.x, it.flip ? it.y + it.h : it.y), e = at(it.x + it.w, it.flip ? it.y : it.y + it.h);
          p.drawLine({ start: { x: s.x, y: s.y }, end: { x: e.x, y: e.y }, thickness: 2, color: hexRgb(it.color) });
        } else {
          const a = at(it.x, it.y + it.h);
          const o = { x: a.x, y: a.y, width: it.w, height: it.h, rotate: a.rotate };
          if (it.type === 'rect') p.drawRectangle({ ...o, borderColor: hexRgb(it.color), borderWidth: 2 });
          if (it.type === 'whiteout') p.drawRectangle({ ...o, color: rgb(1, 1, 1) });
          if (it.type === 'highlight') p.drawRectangle({ ...o, color: rgb(1, 0.9, 0), opacity: 0.4 });
        }
      }
      ctx.result([{ name: baseName(file.name) + (mode === 'sign' ? '_signed.pdf' : '_edited.pdf'), blob: blobOf(await savePdf(d)) }]);
    }
  }

  /* -------------------------------------------------------------------- boot */
  function boot() {
    try { if (window.JPSMS && JPSMS.renderShell) JPSMS.renderShell('pdf_tools'); } catch (e) { console.error('renderShell:', e); }
    $('#q').addEventListener('input', renderHome);
    $('#cats').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; activeCat = b.dataset.cat; renderHome(); });
    $('#list').addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (!b) return; const t = TOOL[b.dataset.tool]; if (t.soon) { alert(t.name + ': ' + t.soon); return; } location.hash = t.id; });
    window.addEventListener('hashchange', route);
    route();
  }
  // exposed for tests in the browser console
  window.PDFTools = { parseRanges, parseRangeGroups, tableOf, lineDiff, TOOLS };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}());
