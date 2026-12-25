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
// Edit's change plan on the order's own lines. extraChanges() works out everything Edit sends beyond the quantities and
// prices: each tax line's new amount, new tax lines, each discount's new amount and new discounts. A tax line's amount is, in
// this order: what's typed for it (an amount, else a rate), the sum typed on its row spread over its tax lines, the store's
// tax where the store taxed the line, else what follows from the line's own rate (edit-tax.js). A discount's is what's typed
// for it, else what's left of it once the items moving to a new ship-to take their shares (ship-tos.js moveOff). The new
// ship-tos themselves (their delivery groups, what moves there, their charges and the products added to them) are
// ship-tos.js's. edit-view.js shows the tax lines and discounts in each line's row and sub-rows (and takes what's typed
// there); change.js asks for the changes. (Ship elsewhere is gone: new ship-tos, ship-tos.js and ship-cards.js, replaced it.)
import { money, r2 } from './ui.js';
import { t } from './i18n.js';
import { intOr, numOr, taxLinesTo, taxSum, storeRounding } from './panel-kit.js';
import { followTax, taxLineRate, addedTax, rowTaxLines, spreadTax } from './edit-tax.js';

// What's typed, by Id: x.tax a tax line's amount, x.rate its rate (a percent), x.taxSum the sum of a row's tax lines (by the
// row's line: edit-tax.js rowTaxLines), x.storeNew a new tax line's amount (by line Id, or new:<product>; a new ship-to's
// move:<ref>:<lineId> and charge:<ref>, ship-tos.js shipParts), x.adj a discount's amount off; x.newTax and x.newAdj the new
// ones. x.taxOpen and x.discOpen say which rows of edit-view.js show their tax lines and discounts.
export const initExtras = () => ({ open: {}, tax: {}, rate: {}, taxSum: {}, taxOpen: {}, discOpen: {}, newTax: [], storeNew: {}, adj: {}, newAdj: [] });
// The lines that take discounts: product lines, and delivery charges the order has or can still change.
const discountLines = (o) => [...o.lines, ...(o.charges || []).filter((c) => c.editable || c.adjustments?.length)];
// What's typed on a line's discounts, once (extraChanges sends it, change.js's tax follows it): `off` is each existing discount
// that changed, as its new amount off, and `added` the sum of the new ones.
export function typedDiscounts(x, l) {
  const off = {};
  for (const a of l.adjustments || []) { const v = x.adj[a.id]; if (v != null && v !== '' && Math.abs(numOr(v, -a.amount) + a.amount) >= 0.005) off[a.id] = r2(numOr(v, 0)); }
  return { off, added: r2(x.newAdj.filter((a) => a.lineId === l.id).reduce((s, a) => s + r2(numOr(a.amount, 0)), 0)) };
}
// What a line's discounts come to after the edit: each as typed, else what a move leaves of it (`moved`: ship-tos.js
// moveOff), else as it is, and the new ones.
const allOff = (x, l, moved = {}) => { const { off, added } = typedDiscounts(x, l);
  return r2((l.adjustments || []).reduce((s, a) => s + (a.id in off ? off[a.id] : a.id in moved ? moved[a.id] : -a.amount), 0) + added); };
// The lines and charges whose tax lines Edit can change: a line or charge a warehouse has keeps its tax lines (Order Management
// refuses a tax line update on a line on a fulfillment order), whatever is typed for it.
const allLines = (o) => [...o.lines, ...(o.charges || []).filter((c) => c.taxLines?.length)].filter((l) => l.editable);
// The new tax lines typed (x.newTax) on lines and charges that can still change.
const newTaxesOf = (o, x) => { const ok = new Set([...o.lines, ...(o.charges || [])].filter((l) => l.editable).map((l) => l.id)); return x.newTax.filter((tx) => ok.has(tx.lineId)); };
// The order's first delivery group: where an added product goes unless it names its own (the card it was added in) or goes to
// a new ship-to (`a.ship`: ship-tos.js).
export const groupOf = (o) => o.groups[0];

// ---------- the store's tax ----------
// When Edit is priced through the store ("Reprice in store"), `store` (change.js storeOf) has the store's tax for what stays
// on each edited line (tax(l): at its ship-to's checkout's rates, else the price cart's own; null where the store gave none;
// what moves to a new ship-to is taxed where it goes, ship-tos.js shipParts) and each added product's tax lines (added(a)).
// storePlan() is what that does to the order's tax lines: each line's spread over its tax lines (taxLinesTo), a new tax line
// where it has none, and each added product's tax lines (one added to a new ship-to is taxed there). A delivery charge whose
// ship-to's checkout taxed its charge (charge(c, base)) is taxed the same way, on what it comes to after the edit (`next`,
// else as it is) less its discounts. `taxed` holds the lines and charges the store gave a tax for; every other one's tax
// follows its own rate (followPlan).
// What the agent types in a line's row wins: x.tax for a tax line, x.storeNew for a new line's (by line Id, or new:<product>:
// spread over the store's tax lines when it gave several, else one tax line without a rate).
const typed = (v) => v != null && v !== '';
export function storePlan(p, o, store, next = null) {
  const x = p.f.x, want = {}, fresh = [], taxed = new Set();
  if (!store) return { want, fresh, taxed };
  const base = (c) => Math.max(0, r2((next?.(c)?.lineAmount ?? c.lineAmount ?? 0) - allOff(x, c)));
  const products = o.lines.filter((y) => y.editable && !(y.bundleId && y.bundleId !== y.id)), charges = (o.charges || []).filter((y) => y.editable);
  for (const l of [...products, ...charges]) {
    const keep = charges.includes(l) ? store.charge?.(l, base(l)) ?? null : store.tax(l);
    if (keep == null) continue;
    taxed.add(l.id);
    const plan = taxLinesTo(l, keep, store.name);
    for (const t of plan.taxes) want[t.id] = t.amount;
    // The agent's own new tax line on it stands instead of the store's.
    for (const t of plan.newTaxes) if (!x.newTax.some((y) => y.lineId === l.id)) fresh.push({ key: l.id, line: l, name: store.name, store: t.amount, amount: typed(x.storeNew[l.id]) ? r2(numOr(x.storeNew[l.id], 0)) : t.amount });
  }
  for (const a of (p.f.add || []).filter((y) => !y.ship)) {
    const ls = store.added(a);
    if (ls == null) continue;
    const key = `new:${a.productId}`, v = x.storeNew[key], nm = ls[0]?.name ?? store.name;
    const lines = !typed(v) ? ls : ls.length > 1 ? spreadTax(ls, r2(numOr(v, 0))) : [{ ...(nm && { name: nm }), amount: r2(numOr(v, 0)) }];
    fresh.push({ key, added: a, name: store.name, lines, store: taxSum(ls), amount: taxSum(lines), how: typed(v) ? 'typed' : 'store' });
  }
  return { want, fresh, taxed };
}
// ---------- the tax that follows ----------
// A change order never works tax out again, so where the store gave no tax (prices kept, or an untaxed cart), each tax line of
// a line or charge the edit changes follows it at its own rate (edit-tax.js followTax): `next(l)` is that line's state after
// the edit, { lineAmount, off, added } (null: unchanged), and for an added product (an entry of p.f.add) its { lineAmount }.
// An added product takes the rate its ship-to's lines share (none when they don't share one); one added to a new ship-to is
// taxed there (ship-tos.js shipParts).
function followPlan(p, o, next, plan) {
  const x = p.f.x, want = {}, fresh = [];
  if (!next) return { want, fresh };
  for (const l of allLines(o)) {
    const n = plan.taxed.has(l.id) ? null : next(l);
    if (n) for (const tl of followTax(l, n)) want[tl.id] = tl.amount;
  }
  for (const a of (p.f.add || []).filter((y) => !y.ship)) {
    const key = `new:${a.productId}`;
    if (plan.fresh.some((f) => f.key === key)) continue; // the store's
    const net = next(a)?.lineAmount ?? r2(intOr(a.quantity, 0) * numOr(a.unitPrice, 0)), r = addedTax(o, a.groupId || groupOf(o)?.id, net);
    if (r) fresh.push({ key, added: a, name: r.name, rate: r.rate, store: r.amount, amount: typed(x.storeNew[key]) ? r2(numOr(x.storeNew[key], 0)) : r.amount, how: 'rate' });
  }
  return { want, fresh };
}

// ---------- what's typed on a row ----------
// A rate typed for a tax line, as a percent, when it isn't the one it has (read as edit-tax.js reads it); else null.
function rateTyped(x, l, tl) {
  const v = typed(x.rate[tl.id]) ? numOr(x.rate[tl.id], null) : null, now = taxLineRate(l, tl) ?? tl.rate;
  return v == null || (now != null && Math.abs(v - now) < 0.00005) ? null : v;
}
// A tax line with a rate typed and no amount: its amount follows at that rate, on what it's on after the edit (`next`, else
// as it is now).
function ratedPlan(p, o, next) {
  const x = p.f.x, rated = {};
  for (const l of allLines(o)) {
    const rates = Object.fromEntries((l.taxLines || []).filter((tl) => !typed(x.tax[tl.id])).map((tl) => [tl.id, rateTyped(x, l, tl)]).filter(([, v]) => v != null));
    if (!Object.keys(rates).length) continue;
    const n = next?.(l) ?? { lineAmount: l.lineAmount ?? r2((l.qty || 0) * (l.unitPrice || 0)) };
    for (const tl of followTax(l, n, rates)) if (tl.id in rates) rated[tl.id] = tl.amount;
  }
  return rated;
}
// A sum typed on a row with several tax lines: what's left of it after the ones typed on their own, spread over the others
// by their amounts (taxLinesTo). A sum they can't come to (every one typed on its own to another total, or those typed come
// to more than it) holds nothing: it's in `off`, for extraMissing() to refuse and the row to say what they come to, and the
// others go as they would without it.
function summedPlan(p, o, rated) {
  const x = p.f.x, summed = {}, off = [];
  for (const [id, v] of Object.entries(x.taxSum || {})) {
    if (!typed(v)) continue;
    const l = [...o.lines, ...(o.charges || [])].find((y) => y.id === id), all = l ? rowTaxLines(o, l).filter((y) => y.l.editable) : [];
    if (all.length < 2) continue;
    const tls = all.map((y) => y.tl), own = tls.filter((tl) => typed(x.tax[tl.id]) || tl.id in rated), rest = tls.filter((tl) => !own.includes(tl));
    const now = tls.reduce((s, tl) => s + (tl.amount || 0), 0), mine = own.reduce((s, tl) => s + (typed(x.tax[tl.id]) ? numOr(x.tax[tl.id], tl.amount) : rated[tl.id]), 0);
    const sum = r2(numOr(v, now)), left = r2(sum - mine);
    if (rest.length ? left <= -0.005 : Math.abs(left) >= 0.005) { off.push({ id, name: l.name, sum, tls }); continue; }
    const spread = new Map(taxLinesTo({ id, taxLines: rest }, left).taxes.map((y) => [y.id, y.amount]));
    for (const tl of rest) summed[tl.id] = spread.get(tl.id) ?? tl.amount;
  }
  return { summed, off };
}

// What these change, in the gate's change order shape (om-actions.js changeInput). `store` is the store's tax (storePlan),
// or null; `next` is each line's state after the edit (followPlan), or null. `moves` is what the new ship-tos take off the
// lines (ship-tos.js): `off`, each discount's amount off once they've taken their shares, which goes as the discount's
// update unless one is typed on the line (what moves is taxed where it goes, so `store` has the tax for what stays). Each tax
// line's amount is then what's typed for it (its amount, else its rate: ratedPlan), else its share of the sum typed on its row
// (summedPlan), else the store's, else what follows: `want`, by tax line, is all of these but the typed amounts. `fresh` is
// each new tax line the store brings and each added product's tax, the store's (its `lines`) or at its ship-to's rate (`how:
// 'rate'`); change.js puts the added products' on their new lines.
export function extraChanges(p, o, unitOf, store = null, next = null, moves = {}) {
  const x = p.f.x, out = { taxes: [], newTaxes: [], adjustments: [], newAdjustments: [], fresh: [] }, off = moves.off || {};
  const plan = storePlan(p, o, store, next), follow = followPlan(p, o, next, plan), rated = ratedPlan(p, o, next), sums = summedPlan(p, o, rated);
  const want = { ...follow.want, ...plan.want, ...sums.summed, ...rated };
  for (const l of allLines(o)) for (const tx of l.taxLines || []) {
    const amount = typed(x.tax[tx.id]) ? x.tax[tx.id] : want[tx.id], rate = rateTyped(x, l, tx);
    if ((amount != null && amount !== '' && Math.abs(numOr(amount, tx.amount) - tx.amount) >= 0.005) || rate != null)
      out.taxes.push({ id: tx.id, amount: r2(numOr(amount, tx.amount)), ...(rate != null && { rate }) });
  }
  for (const tx of newTaxesOf(o, x)) out.newTaxes.push({ lineId: tx.lineId, name: tx.name.trim(), ...(typed(tx.rate) && { rate: numOr(tx.rate, 0) }), amount: r2(numOr(tx.amount, 0)) });
  for (const f of plan.fresh) if (f.line && f.amount >= 0.005) out.newTaxes.push({ lineId: f.line.id, ...(f.name && { name: f.name }), amount: f.amount });
  out.fresh = [...plan.fresh, ...follow.fresh]; out.want = want;
  // Each row whose typed sum doesn't hold, with what its tax lines come to instead.
  out.sumsOff = sums.off.map(({ id, name, sum, tls }) => ({ id, name, sum, lines: r2(tls.reduce((s, tl) => s + (typed(x.tax[tl.id]) ? numOr(x.tax[tl.id], tl.amount) : want[tl.id] ?? tl.amount), 0)) }));
  // A discount typed wins; else what a move leaves of it.
  for (const l of discountLines(o)) {
    const mine = typedDiscounts(x, l).off;
    for (const a of l.adjustments || []) if (a.id in mine || a.id in off) out.adjustments.push({ id: a.id, amount: a.id in mine ? mine[a.id] : off[a.id] });
  }
  for (const a of x.newAdj) out.newAdjustments.push({ lineId: a.lineId, name: a.name.trim(), amount: r2(numOr(a.amount, 0)), ...(a.note.trim() && { note: a.note.trim() }) });
  finishDiscounts(out, o, x, next, moves);
  return out;
}

function finishDiscounts(out, o, x, next, { off = {} }) {
  // Each line or charge still on the order whose discounts come to more than it does after the edit (`next`, else as it is),
  // which extraMissing() refuses as Adjust does: They pay and its tax would go below 0. A line taken off (to 0) isn't one.
  out.over = [];
  for (const l of discountLines(o).filter((l) => l.editable)) {
    const state = next?.(l), rounding = state?.rounding ?? 0;
    out.newAdjustments.push(...storeRounding(rounding).map((a) => ({ lineId: l.id, ...a })));
    const amount = state?.lineAmount ?? l.lineAmount ?? r2((l.qty || 0) * (l.unitPrice || 0));
    const totalOff = r2(allOff(x, l, off) + rounding);
    if (amount > 0 && totalOff > amount + 0.005) out.over.push({ id: l.id, name: l.name, amount, off: totalOff });
  }
}

// Why the request isn't complete yet, for these changes; null when it is. `c` is what extraChanges() made of them. What the
// new ship-tos still need is ship-tos.js shipMissing's.
export function extraMissing(p, o, qtyOf, c = null) {
  const x = p.f.x, off = c?.sumsOff?.[0];
  if (off) return t('editExtras.sumOff', { name: off.name, amount: money(off.lines), sum: money(off.sum) });
  if (newTaxesOf(o, x).some((tx) => !tx.name.trim() || tx.amount === '' || !(numOr(tx.amount, -1) >= 0))) return t('editExtras.newTaxNeeds');
  if (x.newAdj.some((a) => !a.name.trim() || !(numOr(a.amount, 0) > 0))) return t('editExtras.newDiscountNeeds');
  for (const l of discountLines(o)) for (const a of l.adjustments || []) if (x.adj[a.id] != null && x.adj[a.id] !== '' && !(numOr(x.adj[a.id], -1) >= 0)) return a.name ? t('editExtras.giveAmount', { name: a.name }) : t('editExtras.giveDiscountAmount');
  const over = c?.over?.[0];
  if (over) return t('order.missing.discountOver', { name: over.name, amount: money(over.amount) });
  return null;
}

// Whether Edit offers a new discount or tax line on a line: no tax line on a line or charge a warehouse has (Order Management
// refuses a tax line update on a line on a fulfillment order, so Edit adds none there either) and no discount on a charge it
// has; else any line outside a bundle; a bundle's priced line for tax; and a discount only on a bundle whose one priced line
// it is. A bundle with several priced lines takes its discount through Adjust price, which shares it over them. edit-view.js
// offers neither on a row that can't change. The gate's bundle check (om-bundles.js change()) refuses the same bundle cases;
// it doesn't know which lines a warehouse has.
export function canAddMoney(o, l, kind) {
  if (!l.editable && (kind === 'tax' || (o.charges || []).some((c) => c.id === l.id))) return false;
  const b = l.bundleId ? (o.bundles || []).find((x) => x.id === l.bundleId) : null;
  if (!b) return true;
  return b.priced.includes(l.id) && (kind === 'tax' || b.priced.length === 1);
}
