/* WIP stock used in a plan (Create Plan > WIP button).
   The plan qty everywhere is what the machine has to make; the pieces taken from WIP stock
   are kept beside it (planWipQty / plan_wip_qty, and wipQty on each colour).
   Loaded before the page scripts on every page that shows a plan qty. */
(function () {
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const fmt = (v) => num(v).toLocaleString('en-IN');

  /** Small "+1,000 WIP" tag to put next to a plan qty; '' when the plan used no WIP. */
  window.jmsWipTag = function (qty) {
    if (!(num(qty) > 0)) return '';
    return ` <span class="jms-wip-tag" title="${fmt(qty)} pcs taken from WIP stock, not in the plan qty" style="display:inline-block;background:#ccfbf1;color:#115e59;border:1px solid #5eead4;border-radius:999px;padding:0 .5em;font-size:.82em;line-height:1.5;font-weight:800;white-space:nowrap">+${fmt(qty)} WIP</span>`;
  };

  /** WIP pieces of a plan's colours, by colour name in capitals. */
  window.jmsWipByColour = function (colourDetails) {
    let list = colourDetails;
    if (typeof list === 'string') { try { list = JSON.parse(list); } catch (_e) { list = []; } }
    const out = new Map();
    (Array.isArray(list) ? list : []).forEach((c) => {
      const w = num(c && c.wipQty);
      if (!(w > 0)) return;
      const k = String(c.colourName || c.itemColour || c.colour || '').trim().toUpperCase();
      out.set(k, (out.get(k) || 0) + w);
    });
    return out;
  };

  /**
   * Split a WIP total over the colour rows. rows: [{ plan, stock }].
   * Colours that have WIP stock are used first (never more than their stock or their plan);
   * only what the stock does not cover goes over the other pieces, by plan qty.
   */
  window.jmsSplitWip = function (total, rows) {
    const plans = rows.map((r) => Math.max(0, Math.floor(num(r.plan))));
    let left = Math.min(Math.max(0, Math.floor(num(total))), plans.reduce((a, b) => a + b, 0));
    const out = plans.map(() => 0);
    const share = (caps) => {
      const sum = caps.reduce((a, b) => a + b, 0);
      const take = Math.min(left, sum);
      if (!(take > 0)) return;
      const raw = caps.map((c) => take * c / sum);
      const part = raw.map(Math.floor);
      let rest = take - part.reduce((a, b) => a + b, 0);
      raw.map((r, i) => ({ i, f: r - part[i] })).sort((a, b) => b.f - a.f).forEach(({ i }) => {
        if (rest > 0 && part[i] < caps[i]) { part[i] += 1; rest -= 1; }
      });
      part.forEach((p, i) => { out[i] += p; });
      left -= take;
    };
    share(plans.map((p, i) => Math.min(p, Math.max(0, Math.floor(num(rows[i].stock))))));
    share(plans.map((p, i) => p - out[i]));
    return out;
  };
})();
