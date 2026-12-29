'use strict';
/**
 * WIP stock taken at Create Plan.
 *
 * The planner enters the full qty of the mould (say 5,000) and how many of those pieces
 * are already lying in WIP stock (say 1,000). The machine then only has to make the rest:
 *   plan_board.plan_qty     = 4,000  what the machine makes: labels, balance, DPR cap,
 *                                    machine hours all work from this
 *   plan_board.plan_wip_qty = 1,000  covered from WIP stock
 * The order is covered for plan_qty + plan_wip_qty = 5,000 (PLAN_COVER_SQL).
 * colour_details rows follow the same rule: planQty is what the machine makes, wipQty is
 * what came from WIP.
 *
 * Not the same as plan_board.wip_qty (Take from WIP stock in the order popup): that is
 * recorded on a plan that already exists and sits INSIDE plan_qty.
 */

const num = (v) => {
  const n = Number(v == null ? 0 : String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const fmt = (n) => num(n).toLocaleString('en-IN');
const key = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().toUpperCase();

/** Pieces of the order a plan covers: machine qty + pieces from WIP stock. */
const PLAN_COVER_SQL = (alias) => `(COALESCE(${alias}.plan_qty, 0) + COALESCE(${alias}.plan_wip_qty, 0))`;

function badQty(message) {
  return Object.assign(new Error(message), { status: 400 });
}

/** Whole pieces, 0 or more; anything else is an input error. */
function wholeQty(value, label) {
  if (value == null || value === '') return 0;
  const n = Number(String(value).replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw badQty(`WIP Qty${label} must be a whole number, 0 or more.`);
  }
  return n;
}

/**
 * @param plan { planQty, wipQty, colourDetails: [{ colourName, planQty, wipQty }] } with
 *             planQty = the FULL qty (WIP included), on the plan and on every colour.
 * @returns { totalQty, wipQty, machineQty, colourDetails, fullyWip }; colourDetails is a new
 *          list with planQty reduced to the machine qty. Without WIP nothing is changed.
 */
function applyPlanWip(plan) {
  const totalQty = Math.max(0, num(plan && plan.planQty));
  const colours = Array.isArray(plan && plan.colourDetails) ? plan.colourDetails : [];
  const colourWip = colours.map((c) => wholeQty(c && c.wipQty, c && c.colourName ? ` for ${c.colourName}` : ''));
  const colourSum = colourWip.reduce((s, w) => s + w, 0);
  const headWip = wholeQty(plan && plan.wipQty, '');

  if (!colourSum && !headWip) {
    return { totalQty, wipQty: 0, machineQty: totalQty, colourDetails: colours, fullyWip: false };
  }
  /* the colour rows decide; a total that disagrees with them would leave the plan and its
     colours with different quantities */
  if (colours.length && headWip && headWip !== colourSum) {
    throw badQty(`WIP Qty ${fmt(headWip)} does not match the colour rows (${fmt(colourSum)}).`);
  }
  const wipQty = colours.length ? colourSum : headWip;
  colours.forEach((c, i) => {
    if (colourWip[i] > num(c.planQty)) {
      throw badQty(`WIP Qty ${fmt(colourWip[i])} is more than the Plan Qty ${fmt(c.planQty)} for ${c.colourName || 'a colour'}.`);
    }
  });
  if (wipQty > totalQty) throw badQty(`WIP Qty ${fmt(wipQty)} is more than the Plan Qty ${fmt(totalQty)}.`);

  const machineQty = totalQty - wipQty;
  return {
    totalQty,
    wipQty,
    machineQty,
    colourDetails: colours.map((c, i) => (colourWip[i] > 0
      ? { ...c, planQty: num(c.planQty) - colourWip[i], wipQty: colourWip[i] }
      : c)),
    fullyWip: machineQty === 0
  };
}

/** Colour rows coming back from an edit screen that does not know wipQty keep the saved one. */
function keepColourWip(rows, savedRows) {
  const saved = (Array.isArray(savedRows) ? savedRows : []).filter((c) => num(c && c.wipQty) > 0);
  if (!saved.length || !Array.isArray(rows)) return rows;
  const used = new Set();
  return rows.map((row) => {
    if (row.wipQty != null) return row;
    const i = saved.findIndex((s, at) => !used.has(at) && key(s.colourName) === key(row.colourName)
      && (!key(s.itemCode) || !key(row.itemCode) || key(s.itemCode) === key(row.itemCode)));
    if (i < 0) return row;
    used.add(i);
    return { ...row, wipQty: num(saved[i].wipQty) };
  });
}

/** True for a colour made of WIP stock only: nothing to mould, no labels to print. */
function isWipOnly(row) {
  return num(row && (row.wipQty != null ? row.wipQty : row.wip_qty)) > 0
    && num(row && (row.planQty != null ? row.planQty : row.plan_qty)) <= 0;
}

module.exports = { PLAN_COVER_SQL, applyPlanWip, keepColourWip, isWipOnly };
