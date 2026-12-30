/**
 * Finish a packing job: asks for the finished qty (Packing Plan and station screen).
 *
 *   const qty = await PackFinish.ask(plan, { edit, note });   // whole number, or null when cancelled
 *
 * plan: { item_name, job_card_no, plan_qty, scanned_qty, finish_qty }
 */
(function () {
    'use strict';
    const fmt = (v) => (Number(v) || 0).toLocaleString('en-IN');
    const CSS = `
        .pf-wrap { position: fixed; inset: 0; z-index: 3200; background: rgba(8, 38, 58, .55); display: flex; align-items: center; justify-content: center; padding: 16px; }
        .pf-box { background: #fff; color: #17384c; border-radius: 14px; width: min(420px, 100%); max-height: calc(100dvh - 32px); overflow: auto; padding: 18px 20px; box-shadow: 0 18px 44px rgba(8, 38, 58, .3); font-variant-numeric: tabular-nums; }
        .pf-box h2 { font-size: 1.15rem; margin: 0 0 4px; }
        .pf-sub { margin: 0 0 14px; font-size: .88rem; color: #4a6474; overflow-wrap: anywhere; }
        .pf-figs { display: flex; gap: 28px; margin: 0 0 14px; }
        .pf-figs dt { font-size: .8rem; color: #4a6474; font-weight: 500; }
        .pf-figs dd { margin: 0; font-size: 1.3rem; font-weight: 700; }
        .pf-box label { display: block; font-weight: 600; font-size: .9rem; margin-bottom: 6px; }
        .pf-box input { width: 100%; box-sizing: border-box; min-height: 52px; font-size: 1.5rem; font-weight: 700; padding: 6px 12px; border: 1px solid #9db4c1; border-radius: 10px; color: #17384c; background: #fff; }
        .pf-box input:focus-visible { outline: 2px solid #0891b2; outline-offset: 2px; }
        .pf-msg { min-height: 1.4em; margin: 8px 0 0; font-size: .9rem; font-weight: 600; color: #0b7a53; }
        .pf-msg.warn { color: #92400e; } .pf-msg.bad { color: #b91c1c; }
        .pf-note { margin: 6px 0 0; font-size: .85rem; color: #4a6474; }
        .pf-act { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
        .pf-act .btn { min-height: 44px; }
        @media (max-width: 480px) { .pf-act .btn { flex: 1; } }`;

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    /* What the typed text says against the plan: { qty (null when not valid), text, cls } */
    function check(raw, plan) {
        const s = String(raw).trim();
        if (!s) return { qty: null, text: '', cls: '' };
        if (/^\d{8,}$/.test(s)) return { qty: null, text: 'That looks like a barcode. Type the finished qty.', cls: 'bad' };
        if (!/^\d{1,7}$/.test(s)) return { qty: null, text: 'Enter a whole number, 0 or more.', cls: 'bad' };
        const qty = Number(s), want = Number(plan.plan_qty) || 0;
        if (!want) return { qty, text: '', cls: '' };
        if (qty === want) return { qty, text: 'Same as the plan', cls: '' };
        return qty < want
            ? { qty, text: `${fmt(want - qty)} less than the plan`, cls: 'warn' }
            : { qty, text: `${fmt(qty - want)} more than the plan`, cls: 'warn' };
    }

    let open = null;

    function ask(plan, { edit = false, note = '' } = {}) {
        if (open) return Promise.resolve(null);
        if (!document.getElementById('pfCss')) {
            const st = el('style', '', CSS); st.id = 'pfCss'; document.head.appendChild(st);
        }
        const back = document.activeElement;
        const wrap = el('div', 'pf-wrap');
        const box = el('form', 'pf-box');
        box.noValidate = true;
        box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'pfTitle');
        const h = el('h2', '', edit ? 'Finished qty' : 'Finish this job'); h.id = 'pfTitle';
        const sub = el('p', 'pf-sub', [plan.item_name, plan.job_card_no].filter(Boolean).join(' · '));
        const figs = el('dl', 'pf-figs');
        const fig = (k, v) => { const d = el('div'); d.append(el('dt', '', k), el('dd', '', fmt(v))); figs.appendChild(d); };
        fig('Plan qty', plan.plan_qty);
        fig('Scanned', plan.scanned_qty);
        const label = el('label', '', 'Finished qty (pcs)'); label.htmlFor = 'pfQty';
        const input = el('input'); input.id = 'pfQty'; input.type = 'text'; input.inputMode = 'numeric'; input.autocomplete = 'off'; input.maxLength = 20;
        input.setAttribute('aria-describedby', 'pfMsg');
        const start = (edit ? plan.finish_qty : null) ?? (Number(plan.scanned_qty) || '');
        input.value = String(start);
        const msg = el('p', 'pf-msg'); msg.id = 'pfMsg'; msg.setAttribute('role', 'status');
        const act = el('div', 'pf-act');
        const no = el('button', 'btn btn-outline', 'Cancel'); no.type = 'button';
        const yes = el('button', 'btn btn-primary', edit ? 'Save qty' : 'Finish job'); yes.type = 'submit';
        act.append(no, yes);
        box.append(h, sub, figs, label, input, msg);
        if (note) box.appendChild(el('p', 'pf-note', note));
        box.appendChild(act);
        wrap.appendChild(box);

        return new Promise(resolve => {
            const show = () => { const c = check(input.value, plan); msg.textContent = c.text; msg.className = 'pf-msg ' + c.cls; return c; };
            const close = (v) => {
                document.removeEventListener('keydown', keys, true);
                wrap.remove(); open = null;
                if (back && document.contains(back)) back.focus({ preventScroll: true });
                resolve(v);
            };
            /* first in line, so Escape and Tab do not reach the form behind */
            const keys = (e) => {
                if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(null); }
                else if (e.key === 'Tab') {
                    e.stopImmediatePropagation();
                    const f = [input, no, yes], i = f.indexOf(document.activeElement);
                    e.preventDefault();
                    f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
                }
            };
            input.addEventListener('input', show);
            no.addEventListener('click', () => close(null));
            box.addEventListener('submit', e => {
                e.preventDefault();
                const c = show();
                if (c.qty === null) {
                    if (!c.text) { msg.textContent = 'Enter the finished qty.'; msg.className = 'pf-msg bad'; }
                    input.focus();
                    return;
                }
                close(c.qty);
            });
            document.addEventListener('keydown', keys, true);
            open = wrap;
            document.body.appendChild(wrap);
            show();
            input.focus(); input.select();
        });
    }

    window.PackFinish = { ask, check };
})();
