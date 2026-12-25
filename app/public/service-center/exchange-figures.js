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
// Exchange's figures: what each side of an exchange comes to, tax and discounts with each product. Pure: it reads the order
// (csOrder's shape), the panel's inputs and the replacements' cart breakdown (cartBreakdown in om-core-commerce.js), and sends
// nothing.
//  - Coming back: each unit picked (a free line, or a bundle whole) with its share of the line's discounts and tax, which
//    goingDown() works out: what leaves with the quantity, the rest staying as it is.
//  - Going out: each replacement as the store priced it (its unit price, promotions and tax), then the agent's changes over it,
//    f.chg[productId] = { price?, tax? } as typed. A price typed over the store's keeps the store's discount, and the tax
//    follows at the store's rate on what's left (how: 'rate'), unless a tax is typed (how: 'typed'). What's typed is taken
//    to the cent. `raise` is what the change adds to the cost, and `changesOf` is the same as the write gate takes it.
// Lowering waits: nothing here lowers anything. `lowered()` only finds a figure typed below the store's, for the panel to refuse.
import { r2 } from './ui.js';
import { lineRate } from './edit-tax.js';
import { unitsOf, unitMax } from './bundle-kit.js';
import { expandBundle } from '../shared/data/om-bundles.js';
import { intOr, numOr } from './panel-kit.js';

// What comes off each line going down (the request's `line`, or a bundle's `lines`): every tax line and discount at what it keeps.
export function goingDown(d, b) {
  const taxes = [], adjustments = [];
  let gross = 0;
  for (const x of b.lines || [b.line]) {
    const l = d.lines.find((y) => y.id === x?.id), from = Number(x?.from) || 0, q = Math.min(Number(x?.quantity) || 0, from);
    if (!l || !(q > 0)) continue;
    const keep = (v) => r2((v * (from - q)) / from);
    gross += q * (Number(l.unitPrice) || 0);
    for (const tl of l.taxLines || []) taxes.push({ id: tl.id, name: tl.name, rate: tl.rate, was: tl.amount, amount: keep(tl.amount) });
    for (const a of (l.adjustments || []).filter((y) => y.amount < 0)) adjustments.push({ id: a.id, name: a.name, note: a.note, was: -a.amount, amount: keep(-a.amount) });
  }
  const off = (xs) => r2(xs.reduce((s, x) => s + x.was - x.amount, 0));
  return { taxes, adjustments, gross: r2(gross), tax: off(taxes), disc: off(adjustments) };
}

// What the replacements' price cart stands for: the same products and quantities.
export const cartKey = (f) => JSON.stringify(f.repl.map((x) => [x.productId, intOr(x.quantity, 0)]));
// The cart's breakdown, but only while the cart is the one for what's entered now.
export const freshBreakdown = (p) => (p.cart?.data?.breakdown && p.cart.key === cartKey(p.f) ? p.cart.data.breakdown : null);

// ---------- coming back ----------
// One row per unit (a bundle is one, under its main line's Id) with what `qty` of it comes to: before discounts, its discounts
// and its tax, and `rate` (a percent, or null) of its main line.
export function comingBack(d, qty) {
  const byId = new Map(d.lines.map((l) => [l.id, l]));
  const rows = unitsOf(d).map((u) => {
    const main = u.kind === 'bundle' ? u.main : u.line, id = main.id, k = intOr(qty[id], 0), max = unitMax(d, u, 'returnable');
    const base = { id, name: u.kind === 'bundle' ? u.bundle.name : main.name, max, qty: k, unit: Number(main.unitPrice) || 0, rate: lineRate(main) };
    if (!(k > 0)) return { ...base, gross: 0, disc: 0, tax: 0, worth: 0 };
    const picked = u.kind === 'bundle' ? expandBundle(u.bundle, byId, k, 'returnable') : [{ id, quantity: k }];
    const dn = goingDown(d, { lines: picked.map((x) => ({ id: x.id, quantity: x.quantity, from: byId.get(x.id)?.qty ?? 0 })) });
    return { ...base, gross: dn.gross, disc: dn.disc, tax: dn.tax, worth: r2(dn.gross - dn.disc + dn.tax) };
  });
  return { rows, worth: r2(rows.reduce((s, x) => s + x.worth, 0)) };
}

// ---------- going out ----------
const sumOf = (xs) => xs.reduce((s, x) => s + (Number(x) || 0), 0);
const typed = (v) => (v == null || String(v).trim() === '' ? null : numOr(v, null));
export function goingOut(bd, f) {
  const rows = f.repl.map((x) => {
    const productId = x.productId, name = x.name, sku = x.sku ?? null, line = bd?.lines?.find((y) => y.productId === productId && !y.partOf);
    if (!line) return { productId, name, sku, qty: intOr(x.quantity, 0), priced: false, store: null, unit: 0, gross: 0, tax: 0, how: 'none', total: 0, raise: 0 };
    const qty = Number(line.quantity) || 0, unitS = Number(line.unit) || 0, taxRows = line.tax || [];
    const promos = [...(line.promotions || []), ...(line.orderShare || [])];
    const store = { unit: unitS, gross: r2(Number(line.subtotal) || 0), disc: r2(-sumOf(promos.map((y) => y.amount))), promos: promos.map((y) => y.name),
      tax: r2(sumOf(taxRows.map((y) => y.amount))),
      rate: taxRows.length && taxRows.every((y) => typeof y.rate === 'number') ? Math.round(sumOf(taxRows.map((y) => y.rate)) * 100 * 1e4) / 1e4 : null };
    // What's typed counts in cents, as the gate takes it, so every figure shown and sent is one it agrees.
    const chg = f.chg?.[productId] || {}, cents = (v) => (v == null ? null : r2(v)), tp = cents(typed(chg.price)), tt = cents(typed(chg.tax));
    const unit = tp ?? unitS, gross = r2(unit * qty), moved = Math.abs(unit - unitS) >= 0.005;
    const base = store.gross - store.disc;
    let how, tax;
    if (tt != null) { how = 'typed'; tax = tt; }
    else if (!moved) { how = store.tax > 0 ? 'store' : 'none'; tax = store.tax; }
    else if (store.tax > 0) { how = 'rate'; tax = base > 0 ? r2((store.tax * Math.max(0, gross - store.disc)) / base) : store.tax; }
    else { how = 'none'; tax = 0; }
    return { productId, name, sku, qty, priced: true, store, unit, gross, tax, how, total: r2(gross - store.disc + tax), raise: r2((unit - unitS) * qty + (tax - store.tax)) };
  });
  const cost = bd?.totals ? Number(bd.totals.total) || 0 : 0, raise = r2(sumOf(rows.map((x) => x.raise)));
  return { rows, cost, raise, after: r2(cost + raise) };
}

// The gate's `changes`: each priced row whose unit price or tax differs from the store's.
export const changesOf = (out) => out.rows.filter((x) => x.priced && (Math.abs(x.unit - x.store.unit) >= 0.005 || Math.abs(x.tax - x.store.tax) >= 0.005))
  .map((x) => ({ productId: x.productId, quantity: x.qty, fromUnit: x.store.unit, unitPrice: x.unit, fromTax: x.store.tax, tax: x.tax }));

// The first row typed below the store's figure (its price, else a tax typed), or null.
export function lowered(out) {
  for (const x of out.rows) {
    if (!x.priced) continue;
    if (x.unit < x.store.unit - 0.005) return { name: x.name, what: 'price', store: x.store.unit };
    if (x.how === 'typed' && x.tax < x.store.tax - 0.005) return { name: x.name, what: 'tax', store: x.store.tax };
  }
  return null;
}
