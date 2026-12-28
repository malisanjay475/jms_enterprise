'use strict';

/**
 * OR numbers of Store Stock, read from OR-JR Status (or_jr_report). One OR has one product and
 * none, one or more job cards. The person types the last digits; the unit and the year in front
 * (JR/JGUI/2627/) come from the factory.
 */

const { HttpError, bad, clean, istToday } = require('./storeCore');

/** 2026-12-28 -> 2627: the year starts in April. */
function yearCode(day = istToday()) {
  const y = Number(day.slice(2, 4)) - (Number(day.slice(5, 7)) < 4 ? 1 : 0);
  return String(y).padStart(2, '0') + String(y + 1).padStart(2, '0');
}
const plantsOf = (codes) => String(codes || '').toUpperCase().split(',').map((s) => s.trim()).filter((s) => /^[A-Z0-9]{1,10}$/.test(s));

/** factory id -> { prefix, plants }. The prefix has the unit code of its newest OR of this year, else the last code in the factory master. */
async function prefixes(db, ids, day = istToday()) {
  const year = yearCode(day);
  const { rows } = await db.query(
    `SELECT f.id, f.plant_codes,
            (SELECT UPPER(split_part(TRIM(r.or_jr_no), '/', 2)) FROM or_jr_report r
              WHERE r.factory_id = f.id AND TRIM(r.or_jr_no) LIKE 'JR/%/' || $2 || '/%' AND COALESCE(r.is_deleted, FALSE) = FALSE
                AND UPPER(split_part(TRIM(r.or_jr_no), '/', 2)) = ANY(string_to_array(REPLACE(UPPER(COALESCE(f.plant_codes, '')), ' ', ''), ','))
              ORDER BY r.or_jr_date DESC NULLS LAST LIMIT 1) AS plant
       FROM factories f WHERE f.id = ANY($1)`, [ids, year]
  );
  return new Map(rows.map((r) => {
    const plants = plantsOf(r.plant_codes);
    const plant = r.plant || plants[plants.length - 1];
    return [r.id, { prefix: plant ? `JR/${plant}/${year}/` : '', plants }];
  }));
}

/**
 * What the person typed -> the OR numbers it can mean.
 * "5392" with the prefix; "2526/123" for another year, when the
 * unit can have had another code (JG is now JGUI); or the whole number.
 */
function candidates(typed, { prefix, plants }) {
  const s = clean(typed, 60).toUpperCase().replace(/\s+/g, '').replace(/^\/+|\/+$/g, '');
  const both = (head, no) => [...new Set([no.padStart(4, '0'), no.replace(/^0+(?=.)/, ''), no])].map((x) => head + x);
  let m = /^JR\/([A-Z0-9]{1,10})\/(\d{4})\/(\d{1,6})$/.exec(s);
  if (m) return both(`JR/${m[1]}/${m[2]}/`, m[3]);
  m = /^(\d{4})\/(\d{1,6})$/.exec(s);
  if (m && plants.length) return plants.flatMap((p) => both(`JR/${p}/${m[1]}/`, m[2]));
  if (/^\d{1,6}$/.test(s)) {
    if (!prefix) throw bad('This factory has no unit code. Type the whole OR number, like JR/JGUI/2627/5392.');
    return both(prefix, s);
  }
  throw bad('Type the last 4 digits of the OR number.');
}

const isClosed = (r) => r.is_closed === true || /^(CLOSE|CLOSED|YES)$/i.test(String(r.jr_close || '').trim());

async function findOrder(db, typed, unit) {
  const list = candidates(typed, unit);
  const { rows } = await db.query(
    `SELECT TRIM(or_jr_no) AS or_jr_no, TRIM(COALESCE(job_card_no, '')) AS job_card_no, TRIM(COALESCE(item_code, '')) AS product_code,
            TRIM(COALESCE(product_name, '')) AS product_name, TRIM(COALESCE(client_name, '')) AS client_name, jr_qty::float8 AS jr_qty,
            to_char(or_jr_date, 'YYYY-MM-DD') AS or_jr_date, jr_close, is_closed
       FROM or_jr_report WHERE TRIM(or_jr_no) = ANY($1) AND COALESCE(is_deleted, FALSE) = FALSE
      ORDER BY (TRIM(COALESCE(product_name, '')) = ''), job_card_no`, [list]
  );
  if (!rows.length) throw new HttpError(404, `${list[0]} is not in OR-JR Status. Check the number. For another year type it like 2526/0123.`);
  const found = [...new Set(rows.map((r) => r.or_jr_no))];
  if (found.length > 1) throw bad(`${found.join(' and ')} both exist: type the whole number.`);
  const o = rows[0];
  const mine = rows.filter((r) => r.or_jr_no === o.or_jr_no);
  return {
    or_jr_no: o.or_jr_no, product_code: o.product_code, product_name: o.product_name, client_name: o.client_name, or_jr_date: o.or_jr_date,
    // the order quantity is written on every job card row of the OR
    jr_qty: Math.max(0, ...mine.map((r) => r.jr_qty || 0)),
    job_cards: [...new Set(mine.map((r) => r.job_card_no).filter(Boolean))],
    closed: mine.every(isClosed)
  };
}

/** The columns an entry keeps of its OR. More than one job card: the person chooses. */
function orderColumns(o, jobCard) {
  const jc = clean(jobCard, 60).toUpperCase();
  const hit = o.job_cards.find((x) => x.toUpperCase() === jc);
  if (jc && !hit) throw bad(`${jobCard} is not a job card of ${o.or_jr_no}.`);
  if (!jc && o.job_cards.length > 1) throw bad(`${o.or_jr_no} has ${o.job_cards.length} job cards: choose one.`);
  return { or_jr_no: o.or_jr_no, job_card_no: hit || o.job_cards[0] || '', product_code: o.product_code, product_name: o.product_name, client_name: o.client_name };
}

const codeKey = (v) => String(v == null ? '' : v).trim().toUpperCase().replace(/^0+(?=.)/, '');
/**
 * Does the master use this box for the product, and how many does the order need?
 * products: store_items.products (pack = pieces in one carton, per = boxes of this item per carton).
 */
function boxNeed(products, o) {
  const rows = (products || []).filter((p) => codeKey(p.code) === codeKey(o.product_code));
  if (!rows.length) return { used: false, need: null };
  const mine = rows.filter((p) => String(p.customer || '').trim().toLowerCase() === o.client_name.toLowerCase());
  const needs = new Set((mine.length ? mine : rows).map((p) => (p.pack > 0 && p.per > 0 && o.jr_qty > 0 ? Math.ceil(o.jr_qty / p.pack) * p.per : null)));
  // different packings and no line for this customer: no number is better than a wrong one
  return { used: true, need: needs.size === 1 ? [...needs][0] : null };
}

module.exports = { yearCode, prefixes, candidates, findOrder, orderColumns, boxNeed, codeKey };
