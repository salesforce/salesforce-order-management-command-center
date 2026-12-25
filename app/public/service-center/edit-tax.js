/*
 * Copyright (c) 2026, Salesforce, Inc.
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
// Edit's tax: what each tax line becomes when a line's price, quantity or discounts change. An Order Management change order
// never works tax out again, so a tax line would keep its old amount on a new price. This module decides the new amounts from
// the tax line's own rate, and says which rate an added product takes from the lines around it. Pure: it reads the order's
// lines as csOrder shapes them, imports nothing and sends nothing. A tax line's rate is kept as a percent on some orders
// (8.25) and as a fraction on others (0.08), so it is read as the one that gives the tax line's amount back on what it is on
// now; if neither does, the rate is its amount over that base. A tax line on nothing now has no rate that can be checked and
// stays as it is. A negative tax line keeps its sign.
const r2 = (n) => Math.round(Number(n) * 100) / 100;

const owed = (a) => -(a.amount || 0); // a discount's amount off, positive
const off0 = (l, id) => owed((l.adjustments || []).find((a) => a.id === id) || { amount: 0 });
// What the line's discounts come to, each at its amount in `off` (a discount's new amount off) else as it is.
const allOff = (l, off = {}) => (l.adjustments || []).reduce((s, a) => s + (a.id in off ? off[a.id] : owed(a)), 0);
// A discount's own tax line ("Product Adjustment Tax", negative): tied to its discount by adjustmentId, or, where the tie
// can't be read (an org that hides OrderItemAdjustmentLineSummaryId), a negative tax line on a line that has discounts, which
// is then on what they all come to. A negative one on a line with no discount is the line's own.
const loose = (l, tl) => !tl.adjustmentId && (tl.amount || 0) < 0 && (l.adjustments || []).length > 0;
export const discountTax = (l, tl) => !!tl.adjustmentId || loose(l, tl);
const hasDiscountTax = (l) => (l.taxLines || []).some((x) => discountTax(l, x));
// What a tax line is on now: its discount's amount off (all the discounts' for a loose one), else the line (before discounts
// when the line has a discount's own tax line, else after).
const baseNow = (l, tl) => (tl.adjustmentId ? off0(l, tl.adjustmentId) : loose(l, tl) ? allOff(l) : hasDiscountTax(l) ? l.lineAmount : (l.adjusted ?? l.lineAmount));
const sign = (tl) => ((tl.amount || 0) < 0 ? -1 : 1);
// The tax line's rate as a fraction, or null when it can't be known. It's the size of the rate: its sign is the amount's.
function fraction(tl, base) {
  if (!base) return null;
  const want = r2(Math.abs(tl.amount));
  for (const c of [typeof tl.rate === 'number' ? tl.rate / 100 : null, typeof tl.rate === 'number' ? tl.rate : null]) if (c != null && r2(c * base) === want) return c;
  return Math.abs(tl.amount) / base;
}

// `rates` (tax line Id to a percent) are rates typed for some of the line's tax lines: those follow at that rate instead.
// What a line's own tax lines are on never goes below 0 (a discount above its line taxes nothing).
export function followTax(l, next, rates = {}) {
  const zero = !next.lineAmount, off = next.off || {};
  const discounts = allOff(l, off), before = hasDiscountTax(l), added = next.added || 0;
  return (l.taxLines || []).map((tl) => {
    if (zero) return { id: tl.id, amount: 0 };
    const f = tl.id in rates ? rates[tl.id] / 100 : fraction(tl, baseNow(l, tl));
    if (f == null) return { id: tl.id, amount: tl.amount };
    if (discountTax(l, tl)) {
      const to = !tl.adjustmentId ? discounts : tl.adjustmentId in off ? off[tl.adjustmentId] : off0(l, tl.adjustmentId);
      return { id: tl.id, amount: -r2(f * to) || 0 };
    }
    return { id: tl.id, amount: sign(tl) * r2(f * Math.max(0, before ? next.lineAmount - added : next.lineAmount - discounts - added)) || 0 };
  });
}

// A tax line's own rate in percent, read the same way; null when it can't be known.
export function taxLineRate(l, tl) {
  const f = fraction(tl, baseNow(l, tl));
  return f == null ? null : Math.round(f * 100 * 1e4) / 1e4;
}
// A line's rate in percent: the sum of its own (non-discount) tax lines' known rates, a negative one's taken off.
export function lineRate(l) {
  let sum = null;
  for (const tl of l.taxLines || []) {
    if (discountTax(l, tl)) continue;
    const f = fraction(tl, baseNow(l, tl));
    if (f != null) sum = (sum || 0) + sign(tl) * f;
  }
  return sum == null ? null : Math.round(sum * 100 * 1e4) / 1e4;
}

// The tax lines one row of Edit's table holds (edit-view.js), each with its line: a line's or a charge's own, and a bundle's
// (the row of its main line, `l`) on its priced lines and any other of its lines that has tax. A sum typed on the row
// (edit-extras.js x.taxSum) is spread over them; Agentforce's tax for a line (agent-fill.js) goes on them the same way.
export function rowTaxLines(o, l) {
  const b = l.bundleId === l.id ? (o.bundles || []).find((x) => x.id === l.id) : null;
  if (!b) return (l.taxLines || []).map((tl) => ({ tl, l }));
  const byId = new Map(o.lines.map((y) => [y.id, y]));
  return b.lines.map((id) => byId.get(id)).filter((y) => y && (b.priced.includes(y.id) || (y.taxLines || []).some((tl) => Math.abs(tl.amount || 0) >= 0.005)))
    .flatMap((y) => (y.taxLines || []).map((tl) => ({ tl, l: y })));
}

const inGroup = (o, groupId) => (o.lines || []).filter((l) => (l.groupId ?? o.groups?.[0]?.id) === groupId);
export const taxedLinesIn = (o, groupId) => inGroup(o, groupId).filter((l) => (l.taxLines || []).length > 0).length;

// The rate every taxed product line in a group shares, named as the tax lines most often are; null when they differ.
export function sharedRate(o, groupId) {
  const rated = inGroup(o, groupId).map((l) => ({ l, r: lineRate(l) })).filter((x) => x.r != null);
  if (!rated.length || rated.some((x) => Math.abs(x.r - rated[0].r) > 0.0001)) return null;
  const n = new Map();
  for (const { l } of rated) for (const x of l.taxLines) if (!discountTax(l, x) && x.name) n.set(x.name, (n.get(x.name) || 0) + 1);
  return { name: [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null, rate: rated[0].r };
}

// An added product's one tax line: the group's shared rate on its net amount.
export function addedTax(o, groupId, net) {
  const s = sharedRate(o, groupId);
  return s ? { name: s.name, rate: s.rate, amount: r2(net * s.rate / 100) } : null;
}

// The store's own tax, read from its checkout (a cart breakdown) for a product or a charge moved to a new ship-to. Rates are
// fractions here (the breakdown's 0.0825); a tax line on an order and the gate's rate are percents (8.25), which taxAt gives.
// What each product line is taxed at, in the breakdown's order, and the first shipping line's; a rate the breakdown leaves
// null is its amount over the line's total (none when that is 0), and a bundle's parts (partOf) are left out.
export function storeRates(bd) {
  const rates = (tax, total) => (tax || []).map((x) => (typeof x.rate === 'number' ? x.rate : total ? (x.amount || 0) / total : null)).filter((x) => x != null);
  const products = {};
  for (const l of bd?.lines || []) {
    if (l.partOf) continue;
    const rs = rates(l.tax, l.total);
    if (rs.length) products[l.productId] = rs;
  }
  const charge = rates(bd?.shipping?.[0]?.tax, bd?.shipping?.[0]?.total);
  return { products, charge, taxed: Object.keys(products).length > 0 || charge.length > 0 };
}

// One tax line per rate on an amount: the rate in percent to 4 places, each amount rounded on its own, lines under $0.005
// dropped, and `name` on each when given.
export function taxAt(rates, amount, name = null) {
  return (rates || []).map((f) => ({ ...(name ? { name } : {}), rate: Math.round(f * 100 * 1e4) / 1e4, amount: r2(f * amount) })).filter((x) => Math.abs(x.amount) >= 0.005);
}

// A sum typed for several tax lines, shared by their amounts: the last takes the rounding, and where they're all 0 the first
// takes all of it.
export function spreadTax(lines, total) {
  const sum = r2(lines.reduce((s, x) => s + (x.amount || 0), 0));
  let left = r2(total);
  return lines.map((x, i) => {
    const amount = i === lines.length - 1 ? left : sum ? r2(total * (x.amount || 0) / sum) : i === 0 ? r2(total) : 0;
    left = r2(left - amount);
    return { ...x, amount };
  });
}

// What `q` of the `asked` units of a line take with them of its discounts: each discount's share (named as it is, else
// 'Discount') and the amount off it keeps on the line. Shares under $0.005 are left out.
export function moveShare(l, asked, q) {
  const off = {}, moved = [];
  for (const a of l.adjustments || []) {
    const share = r2(owed(a) * q / asked);
    if (share < 0.005) continue;
    off[a.id] = r2(owed(a) - share);
    moved.push({ name: a.name || 'Discount', amount: share });
  }
  return { off, moved };
}
