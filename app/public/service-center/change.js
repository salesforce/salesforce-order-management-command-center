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
// The order page's change panels: Edit (one change order: quantities, prices, the delivery charge, added products, the
// ship-to, each line's tax lines and discounts, and new ship-tos), Cancel (what hasn't shipped, the Cancel Item flow) and
// Adjust (a discount, the Discount Item flow). Each is a set of functions order.js calls (see PANELS there), and each works
// in the order's lines table (lines-table.js), with the columns it adds: Edit's are edit-view.js's, in a card for each
// ship-to. Edit's state is kept here per ship-to (f.ships: an address changed on a card, f.methods: its delivery method,
// f.searchIn: the card whose product search is open, f.newShips: the new ship-tos); the change it sends is edit-extras.js's
// extraChanges for the order's own lines and ship-tos.js's shipParts for the new ship-tos, and the tax that follows an edit
// is edit-tax.js's. With "Reprice in store" the order's own ship-tos are checked out too (ship-tos.js askShips), and every card
// shows when its items arrive. The calls themselves are om-actions.js.
import { S, h, money, num, problem, r2, moneyRows, rowsTable, rerender } from './ui.js';
import { payAfter } from './pay.js';
import { t } from './i18n.js';
import { field, select, reasonsOf, intOr, numOr, priceInStore, hitBlock, variationOf, nameVariant, pickVariant, optionVariant, discardCart, creditRow, refundRow, bundleParts,
  taxNameOf, storeTaxNote, sendsTax, taxSum, pricingCard, pricingButton, priceShare, storeLinePrice, storeRounding, isStoreRounding } from './panel-kit.js';
import { refundedAmount } from './money.js';
import { initExtras, extraChanges, extraMissing, groupOf, typedDiscounts } from './edit-extras.js';
import { movesOf, movedOf, moveOff, shipParts, shipBlocker, askShips, checkoutOf, groupPick, isShipRef, addedWhere, customerAddresses } from './ship-tos.js';
import { taxAt } from './edit-tax.js';
import { editCards, editTotalsTable } from './edit-view.js';
import { newShipCards, addShipButton, shipStatus } from './ship-cards.js';
import { picksOf, overUnits, goesWith, spreadPicks, bundleNote, comesWith } from './bundle-kit.js';
import { linesTable, lv, capOf, isPart } from './lines-table.js';

// The reason every change takes, from the order's change reasons that the action offers.
const reasonField = (d, f, action) => h('label', { class: 'fld' }, h('span', t('common.reason')),
  select('reason', f.reason, [['', t('order.chooseReason')], ...reasonsOf(d, action).map((r) => [r, r])], t('common.reason'), (v) => { f.reason = v; }));
// What Order Management did: the change order (and a discount's credit memo), the store credit and the refund, then the
// order's totals as they are now.
function changed(k, r, d, rows) {
  const refund = refundRow(r.refund, refundedAmount(k, r)); // the store credit part isn't refunded
  if (r.credit) rows.push(creditRow(r.credit, r.where));
  if (refund) rows.push(refund);
  return h('div', h('p', t('order.updated', { number: d.order.OrderNumber })), rowsTable([...rows, ...moneyRows(k, r.balances, null).filter(([, , id]) => !['newTotal', 'noRefund', 'tax'].includes(id))]),
    payAfter(d));
}
// Each previews as Order Management's own preview: the order's total, by how much, and the refund.
const previewed = (k) => (d, p, raw) => moneyRows(k, raw.preview, Number(d.order.GrandTotalAmount));

// ---------- Cancel: choosing lines on a big order ----------
// Cancel adds a checkbox on each line, one in the header for every line the search finds, shift-click for a run of lines,
// and a filter for what can be cancelled or is selected.
export const CANCEL_MAX = 2000; // the most lines one cancel takes: om-actions.js refuses more (a test keeps the two equal)
const picked = (f, l) => intOr(f.qty[l.id], 0) > 0;
// Checking a line cancels all it can (the quantity can then be lowered); shift-click does the same to every line between it and
// the one clicked before, among those the search shows.
function pick(f, ls, on) { const d = S.order.data; for (const l of ls) { const n = capOf(d, l, 'cancelable'); if (on && n > 0 && !picked(f, l)) f.qty[l.id] = n; else if (!on) delete f.qty[l.id]; } S.panel.confirm = false; }
function toggle(all, i, e) {
  const v = lv(), l = all[i], a = e.shiftKey && v.anchor ? all.findIndex((x) => x.id === v.anchor) : -1;
  pick(S.panel.f, a >= 0 ? all.slice(Math.min(a, i), Math.max(a, i) + 1) : [l], !picked(S.panel.f, l));
  v.anchor = l.id; rerender();
}
// What's selected so far, kept in view while the agent scrolls: lines, units, about how much, and the selection's own buttons.
function pickedBar(d, p, all) {
  const f = p.f, v = lv(), sel = d.lines.filter((l) => picked(f, l)), open = all.filter((l) => capOf(d, l, 'cancelable') > 0), narrowed = all.length !== d.lines.filter((l) => !isPart(l)).length;
  const units = sel.reduce((s, l) => s + intOr(f.qty[l.id], 0), 0), byId = new Map(d.lines.map((l) => [l.id, l]));
  const about = picksOf(d, f.qty, 'cancelable').reduce((s, x) => { const l = byId.get(x.id); return l?.qty ? s + ((l.adjusted ?? l.lineAmount ?? 0) + (l.tax ?? 0)) / l.qty * x.quantity : s; }, 0);
  return h('div', { class: ['lsel', sel.length > CANCEL_MAX && 'over'], role: 'status' },
    sel.length ? [h('b', t('order.selectedSummary', { lines: t('order.pickLines', { n: sel.length }), units: t('order.pickUnits', { n: units }) })), h('span', { class: 'muted' }, t('order.aboutWithTax', { amount: money(r2(about)) }))]
      : h('span', { class: 'muted' }, t('order.tickLines')),
    sel.length > CANCEL_MAX ? h('span', { class: 'warn' }, t('order.cancelTakes', { max: CANCEL_MAX })) : null,
    narrowed && open.some((l) => !picked(f, l)) ? h('button', { class: 'ghost tiny', onclick: () => { pick(f, open, true); rerender(); } }, t('order.selectFound', { n: open.length })) : null,
    narrowed && v.show === 'all' && open.some((l) => picked(f, l)) ? h('button', { class: 'ghost tiny', onclick: () => { pick(f, open, false); rerender(); } }, t('order.unselectFound')) : null,
    sel.length ? h('button', { class: 'ghost tiny', onclick: () => { pick(f, d.lines, false); rerender(); } }, t('order.clearSelection')) : null);
}
const CANCEL_COLS = {
  show: (d, p, l) => { const s = lv().show; return s === 'all' || (s === 'open' ? capOf(d, l, 'cancelable') > 0 : picked(p.f, l)); },
  tools: () => { const v = lv(), seg = (x, tx) => h('button', { class: v.show === x ? 'on' : null, 'aria-pressed': String(v.show === x), onclick: () => { v.show = x; v.page = 0; rerender(); } }, tx);
    return h('div', { class: 'seg', role: 'group', 'aria-label': t('order.show') }, seg('all', t('order.all')), seg('open', t('order.canCancel')), seg('picked', t('order.selected'))); },
  above: pickedBar,
  head(base, d, p, all) {
    const f = p.f, open = all.filter((l) => l.cancelable > 0), on = open.filter((l) => picked(f, l)).length;
    const box = h('input', { type: 'checkbox', checked: open.length > 0 && on === open.length, disabled: !open.length, data: { key: 'sall' },
      'aria-label': all.length === d.lines.length ? t('order.selectEvery') : t('order.selectEveryFound'), onclick: () => { pick(f, open, on < open.length); rerender(); } });
    box.indeterminate = on > 0 && on < open.length;
    return [box, ...base, t('order.canCancel'), t('common.cancel')];
  },
  row(d, p, l, { b, base, all, i, span }) {
    const f = p.f, n = capOf(d, l, 'cancelable'), cells = base();
    cells.unshift(h('td', { class: 'tg' }, n > 0 ? h('input', { type: 'checkbox', checked: picked(f, l), data: { key: `s:${l.id}` }, 'aria-label': t('order.selectName', { name: l.name }), onclick: (e) => toggle(all, i, e) }) : null));
    cells.push(h('td', num(n)), h('td', n > 0 ? field({ key: `c:${l.id}`, value: f.qty[l.id] ?? '', min: 0, max: n, placeholder: '0', label: t('order.cancelHowMany', { name: l.name }), set: (x) => { f.qty[l.id] = x; } }) : h('span', { class: 'muted' }, '—')));
    const row = h('tr', { class: [picked(f, l) && 'picked', b && !n && 'locked'] }, cells);
    return b ? [row, bundleNote(n > 0 ? goesWith(d, b, Math.max(1, Math.min(n, intOr(f.qty[l.id], 1))), 'cancelable', t('order.cancelsWithIt')) : b.why.cancelable || t('order.nothingCancelled'), span, !n)] : row;
  },
};

// ---------- Adjust ----------
const ADJUST_COLS = {
  head: (base, d, p) => [...base, p.f.kind === 'percent' ? t('order.discountPct') : p.f.withTax ? t('order.discountInclTax') : t('editExtras.discount'), t('order.after')],
  row(d, p, l, { amount, b, byId, base, span }) {
    const f = p.f, cells = base(), v = numOr(f.value[l.id], 0), off = f.kind === 'percent' ? r2(amount * Math.min(v, 100) / 100) : v;
    cells.push(h('td', amount > 0 && l.qty > 0 ? field({ key: `a:${l.id}`, value: f.value[l.id] ?? '', min: 0, step: f.kind === 'percent' ? '1' : '0.01', placeholder: '0', label: t('order.discountOn', { name: l.name }), set: (x) => { f.value[l.id] = x; } }) : h('span', { class: 'muted' }, '—')),
      h('td', v > 0 ? money(r2(amount - off)) : h('span', { class: 'muted' }, '—')));
    // A bundle's discount goes on each of its lines that has a price, by their amounts.
    if (b && b.priced.length > 1) return [h('tr', cells), bundleNote(t('order.sharedOver', { names: b.priced.map((x) => byId.get(x)?.name).filter(Boolean).join(t('order.and')) }), span)];
    return h('tr', cells);
  },
};

// ---------- Edit ----------
// What the edit would change, as one change order: lines whose quantity or price moved (0 takes a line off), the delivery
// charge's price, added products (each to its card's ship-to), each ship-to whose address or delivery method changed,
// edit-extras.js's tax lines and discounts, and ship-tos.js's new ship-tos (what moves there, their charges and tax).
const qtyOf = (f) => (l) => intOr(f.qty[l.id], l.qty);
// The store's tax and fees with "Reprice in store", once the whole order's price cart is the edit's as it is now (cartOf): null
// with prices kept, or while it's priced again. Each of the order's own ship-tos has its own checkout (ship-tos.js askShips),
// whose rates (fractions) go on the price cart's amounts, so prices and tax never disagree:
//   tax(l)   an edited line's tax for what stays on it (its store amount × (asked − moved) / asked; what moves to a new ship-to
//            is taxed there, ship-tos.js shipParts): at its ship-to's rates for its product when that checkout taxed it, else
//            the price cart's own tax for it by the same share (a B2C Commerce cart is taxed as it's priced), else null (its
//            tax follows its own rate); 0 for a line coming off;
//   added(a) an added product's tax lines in one of the order's own ship-tos, the same way; null for one in a new ship-to;
//   charge(c, base) a delivery charge's tax on `base` (what it comes to after the edit, less its discounts), at its ship-to's
//            checkout's rates for its charge where that checkout taxed one, else null (its tax follows its own rate);
//   fee(g)   that ship-to's fee for the method it goes by (ship-tos.js groupPick), or null: before its checkout answered, or
//            when the store offers neither the method picked nor its own (it keeps its own charge);
//   taxed    whether the store gave any tax: the price cart was taxed, or one of the ship-tos' checkouts as it is now.
// edit-extras.js storePlan() puts the tax on the order's tax lines; editPlan() puts the fee on the ship-to's charge. `cart` is
// cartOf()'s, worked out once by the caller.
function storeOf(p, o, cart = cartOf(p, o)) {
  if (!cart?.prices) return null;
  const cp = cart.prices, asked = qtyOf(p.f), moved = movedOf(p, o), name = taxNameOf(o), first = o.groups?.[0]?.id ?? null, byGroup = new Map();
  // Each ship-to's rates once a draw: its checkout as it is now, when it taxed anything.
  const ratesOf = (gid) => { if (!byGroup.has(gid)) { const c = gid ? checkoutOf(p, o, gid, asked) : null; byGroup.set(gid, c?.rates?.taxed ? c.rates : null); } return byGroup.get(gid); };
  const own = (x, qty, kept = qty) => cartTaxShare(cart, x, qty, kept);
  return {
    name,
    tax: (l) => retainedStoreTax(l, { asked, cp, moved, ratesOf, first, name, own }),
    added(a) {
      const x = a.ship ? null : cp[`new:${a.productId}`];
      if (!x) return null;
      const r = ratesOf(a.groupId || first), v = r ? null : own(x, 1);
      return r ? taxAt(r.products[a.productId] || [], x.amount, name) : v == null ? null : [{ ...(name && { name }), amount: v }];
    },
    charge(c, base) { const r = ratesOf(c.groupId ?? first); return r?.charge?.length ? taxSum(taxAt(r.charge, base, name)) : null; },
    fee(gid) { const g = (o.groups || []).find((y) => y.id === gid); return g ? groupPick(p, o, g, asked)?.method?.fee ?? null : null; },
    taxed: !!cart.taxed || (o.groups || []).some((g) => g.id && ratesOf(g.id)),
  };
}

function cartTaxShare(cart, price, qty, kept) {
  return cart.taxed && price?.tax != null ? priceShare(price.tax, qty, 0, kept) : null;
}

function retainedStoreTax(l, { asked, cp, moved, ratesOf, first, name, own }) {
  const q = asked(l), price = cp[l.id];
  if (q === 0) return 0;
  if (!price) return null;
  const kept = q - Math.min(moved[l.id] || 0, q), rates = ratesOf(l.groupId ?? first);
  return rates ? taxSum(taxAt(rates.products[l.productId] || [], priceShare(price.amount, q, 0, kept), name)) : own(price, q, kept);
}

// An added product's tax: the tax lines its Tax cell shows, as edit-extras.js extraChanges' `fresh` (the store's, or what's
// typed spread over them) and ship-tos.js shipParts' (one added to a new ship-to) have them: one tax line, or a list of them;
// else what's typed for it, else its ship-to's rate. A typed amount goes without the rate, which no longer says what it is.
function addedTax(p, c, o, a) {
  const key = `new:${a.productId}`, v = p.f.x.storeNew[key], fr = c.fresh.find((y) => y.key === key), name = fr?.name ?? taxNameOf(o);
  if (a.ship || fr?.lines) { const ls = (fr?.lines || []).filter((y) => Math.abs(y.amount) >= 0.005); return ls.length === 1 ? ls[0] : ls.length ? ls : null; }
  if (v != null && v !== '') return { amount: r2(numOr(v, 0)), ...(name && { name }) };
  return fr ? { amount: fr.amount, ...(fr.name && { name: fr.name }), ...(fr.how === 'rate' && fr.rate != null && { rate: fr.rate }) } : null;
}
// Edit's request, and what edit-extras.js and ship-tos.js made of it (`c`, which each row's Tax cell shows; `c.ships` is the
// new ship-tos'). Each line's, charge's and added product's state after the edit (`next`: its amount and its discounts) comes
// from the same quantities, prices and moves the request sends, so a changed line's tax follows it where the store gave none
// (edit-extras.js followPlan), and a line that gives a share of its discounts to a new ship-to follows them down.
function editPlan(p, o) {
  const f = p.f, fresh = cartOf(p, o), g = groupOf(o), store = storeOf(p, o, fresh);
  const cp = f.pricing === 'cart' ? fresh?.prices || {} : {};
  const moved = movedOf(p, o), mo = moveOff(p, o, qtyOf(f)), state = new Map();
  const pricing = allocatedStorePrices(p, o, cp, moved, mo);
  const unitOf = (l) => pricing.kept.get(l.id)?.unitPrice ?? numOr(f.price[l.id], l.unitPrice);
  const remember = (l, changed, amount) => rememberEditedLine(state, f.x, mo, l, changed, amount, pricing.rounding.get(l.id));
  const fees = pricedDeliveryFees(o, g, store);
  const lines = [...editedProducts(o, f, unitOf, moved, remember, pricing.kept), ...editedCharges(o.charges, f.price, fees, remember)];
  const addedPrice = (a) => cp[`new:${a.productId}`];
  const amountOf = (a) => addedAmount(a, addedPrice(a));
  for (const a of f.add) state.set(a, { lineAmount: amountOf(a) });
  const xc = extraChanges(p, o, unitOf, store, (l) => state.get(l) ?? null, { off: mo });
  const ships = shipParts(p, o, { unitOf, qtyOf: qtyOf(f), name: taxNameOf(o), amountOf, movePrices: pricing.moves });
  const c = { ...xc, fresh: [...xc.fresh, ...ships.fresh], ships, moveOff: mo, fees, storeTaxed: !!store?.taxed, pricing };
  const add = [...f.add.map((a) => editedAdd(a, addedPrice(a), g, addedTax(p, c, o, a))), ...ships.add];
  const groups = editedGroups(p, o);
  const parts = { newGroups: ships.newGroups, taxes: c.taxes, newTaxes: c.newTaxes, adjustments: c.adjustments, newAdjustments: c.newAdjustments };
  const more = Object.fromEntries(Object.entries(parts).filter(([, v]) => v.length));
  return { body: { lines, add, groups, ...more }, c };
}

// Track the edited amount and the discounts typed or apportioned to this line.
function rememberEditedLine(state, x, movedOff, line, changed, amount, rounding = 0) {
  const { off: typedOff, added } = typedDiscounts(x, line);
  const moved = Object.fromEntries((line.adjustments || []).filter((a) => a.id in movedOff).map((a) => [a.id, movedOff[a.id]]));
  const off = { ...moved, ...typedOff };
  if (changed || added + rounding > 0 || Object.keys(off).length) {
    state.set(line, { lineAmount: changed ? amount : line.lineAmount ?? amount, off, added: r2(added + rounding), rounding });
  }
}

// Replace a previous store rounding adjustment on a reprice, including when the new
// amount divides evenly or the entire line moves. Other discounts keep their own shares.
function reconcileStoreRounding(l, amount, off, rounding) {
  const prior = (l.adjustments || []).filter(isStoreRounding);
  if (!prior.length && amount > 0) rounding.set(l.id, amount);
  for (const [i, a] of prior.entries()) {
    const next = i === 0 ? amount : 0;
    delete off[a.id];
    if (Math.abs(a.amount + next) >= 0.005) off[a.id] = next;
  }
}

function allocatedStorePrices(p, o, cp, moved, off) {
  const kept = new Map(), moves = new Map(), rounding = new Map(), asked = qtyOf(p.f), all = movesOf(p, o);
  for (const l of o.lines.filter((y) => y.editable && cp[y.id])) {
    const total = cp[l.id].amount, qty = asked(l);
    if (qty <= 0) continue;
    const here = Math.max(0, qty - (moved[l.id] || 0)), price = storeLinePrice(priceShare(total, qty, 0, here), here);
    kept.set(l.id, price);
    reconcileStoreRounding(l, price.rounding, off, rounding);
    let before = here;
    for (const m of all.filter((m) => m.line === l)) {
      moves.set(`${m.ref}:${l.id}`, storeLinePrice(priceShare(total, qty, before, m.q), m.q));
      before += m.q;
    }
  }
  return { kept, moves, rounding };
}

function bundleQuantities(o, f) {
  // A bundle's quantity changes whole: its parts follow its main line, each its share (a Constant part stays as it is, and
  // goes with the last of the bundle). Its parts keep their own prices.
  const forced = {}, byId = new Map(o.lines.map((l) => [l.id, l]));
  for (const b of (o.bundles || []).filter((y) => y.editable && f.qty[y.id] != null && f.qty[y.id] !== '')) {
    const k = intOr(f.qty[b.id], byId.get(b.id).qty);
    for (const pt of b.parts) forced[pt.id] = partQuantity(pt, k, byId);
  }
  return forced;
}

function partQuantity(part, mainQuantity, byId) {
  if (part.per != null) return mainQuantity * part.per;
  return mainQuantity === 0 ? 0 : byId.get(part.id).qty;
}

function editedProducts(o, f, unitOf, moved, remember, storePrices) {
  const forced = bundleQuantities(o, f), quantity = qtyOf(f), lines = [];
  for (const l of o.lines.filter((y) => y.editable)) {
    const asked = forced[l.id] ?? quantity(l), q = asked - (moved[l.id] || 0);
    const unit = unitOf(l), amount = r2(q * unit);
    const changed = editedProductChanged(l, q, unit, amount, storePrices.has(l.id));
    if (changed) lines.push({ id: l.id, quantity: q, unitPrice: r2(unit), lineAmount: amount });
    remember(l, changed, amount);
  }
  return lines;
}

function editedProductChanged(line, quantity, unit, amount, repriced) {
  // An untouched inline line can already carry a store promotion in its original amount.
  return quantity !== line.qty || Math.abs(unit - (line.unitPrice ?? 0)) >= 0.005 || (repriced && Math.abs(amount - (line.lineAmount ?? 0)) >= 0.005);
}

function pricedDeliveryFees(o, g, store) {
  // The delivery charge (waiving shipping, say): the price typed, else, with "Reprice in store", its ship-to's checkout's fee
  // for the method it goes by (`fees`, on the ship-to's first charge that can still change), else its own. A ship-to with no
  // charge line gets none: the gate adds a charge only with a new ship-to.
  const fees = {};
  for (const gr of store ? o.groups || [] : []) {
    const c0 = (o.charges || []).find((y) => y.editable && (y.groupId ?? g?.id) === gr.id), fee = c0 ? store.fee(gr.id) : null;
    if (fee != null) fees[c0.id] = r2(fee);
  }
  return fees;
}

function editedCharges(charges, prices, fees, remember) {
  const lines = [];
  for (const c of (charges || []).filter((y) => y.editable)) {
    const typed = prices[c.id] != null && prices[c.id] !== '';
    const unit = typed ? numOr(prices[c.id], c.unitPrice) : fees[c.id] ?? c.unitPrice;
    const q = c.qty || 1, amount = r2(q * unit);
    const changed = Math.abs(unit - (c.unitPrice ?? 0)) >= 0.005;
    if (changed) lines.push({ id: c.id, quantity: q, unitPrice: r2(unit), lineAmount: amount });
    remember(c, changed, amount);
  }
  return lines;
}

const addedAmount = (a, price) => price ? price.amount : r2(intOr(a.quantity, 0) * numOr(a.unitPrice, 0));

// The gate ties an added product's tax and bundle parts to its new line by reference.
function editedAdd(a, price, group, tax) {
  const q = intOr(a.quantity, 0), unit = r2(numOr(a.unitPrice, 0));
  const tuple = price ? storeLinePrice(price.amount, q) : { unitPrice: unit, lineAmount: r2(unit * q) };
  const adjustments = storeRounding(tuple.rounding);
  return { productId: a.productId, name: a.name, ...(a.ship ? { newGroup: a.ship } : { groupId: a.groupId || group?.id }),
    quantity: q, unitPrice: tuple.unitPrice, listPrice: price?.list ?? a.listPrice ?? unit, lineAmount: tuple.lineAmount, ...(adjustments.length && { adjustments }),
    ...(a.parts && { parts: a.parts }), ...(taxSum(tax) >= 0.005 && { tax }) };
}

function editedGroups(p, o) {
  // Each ship-to whose card changed its address (f.ships) or its delivery method (f.methods; with "Reprice in store", once its
  // checkout has answered, the one its card shows: ship-tos.js groupPick, which is its own when the store offers neither), in
  // the order's order.
  const f = p.f;
  return (o.groups || []).flatMap((y) => {
    const pick = groupPick(p, o, y, qtyOf(f)), ship = f.ships?.[y.id], m = pick ? pick.method?.id : f.methods?.[y.id], moveMethod = !!m && m !== y.methodId;
    return ship || moveMethod ? [{ id: y.id, ...(ship && { address: ship }), ...(moveMethod && { methodId: m }) }] : [];
  });
}
const editChanges = (p, o) => editPlan(p, o).body;
// The most parts one change order takes: om-actions.js refuses more (CHANGE_PARTS_MAX; a test keeps the two equal). An edit's
// parts, counted as the gate counts them: each changed line and ship-to, each added line (a bundle's parts each a line, and a
// relationship each), its tax line and discounts, and each tax line and discount changed or added. Followed tax adds a tax
// line for each line that changes, so about 50 changed lines reach it.
export const EDIT_MAX = 100;
export function editParts(b) {
  const n = (k) => (Array.isArray(b[k]) ? b[k].length : 0);
  const added = (b.add || []).reduce((s, a) => s + 1 + 2 * (a.parts?.length || 0) + [].concat(a.tax || []).length + (a.adjustments?.length || 0), 0);
  return n('lines') + added + n('groups') + n('newGroups') + n('taxes') + n('newTaxes') + n('adjustments') + n('newAdjustments');
}

// Repricing through the cart ("Reprice in store"): the store's prices for the edit (priceInStore) in one cart for the whole
// order, each line at the edited quantity and each added product, every ship-to's (new ones' too); each ship-to's tax,
// methods and fees from its own checkout (ship-tos.js askShips). The temporary carts are the store's, not the customer's,
// one at a time, each deleted as soon as it's read. It asks by itself: choosing it, and a moment after each change.
const cartKey = (p, o) => JSON.stringify([o.lines.filter((l) => l.editable).map((l) => intOr(p.f.qty[l.id], l.qty)), p.f.add.map((a) => [a.productId, intOr(a.quantity, 0)])]);
// What askShips() prices the order with, while "Reprice in store" is chosen: its key now, and the pricing itself.
const pricer = (p, o) => (p.f.pricing === 'cart' && o.can?.reprice ? {
  key: () => cartKey(p, o),
  run: (step) => priceInStore(o, { qty: Object.fromEntries(o.lines.filter((l) => l.editable).map((l) => [l.id, intOr(p.f.qty[l.id], l.qty)])),
    add: p.f.add.map((a) => ({ productId: a.productId, quantity: intOr(a.quantity, 1) })), step }),
} : null);
// The store asked about the edit as it is now, at once (Reprice in store chosen, or Reprice again).
const askNow = (p, o) => {
  p.agentPricingPending = false;
  askShips(p, o, qtyOf(p.f), pricer(p, o), 0);
};
// "Reprice again": everything asked again now. What's out stops and every cart the panel holds is deleted first (discardCart),
// and what each ship-to's checkout said goes, so each is asked again after the order is priced.
function repriceNow() {
  const p = S.panel, o = S.order.data;
  discardCart(p, o);
  p.cart = null; p.checkouts = {};
  askNow(p, o);
  rerender();
}

// Adding products: what an added bundle's line says under it: what comes with it, while its parts load, or why it can't be added.
export const addedNote = (a) => (!a.bundle ? null : a.partsError || (a.parts ? comesWith(a.parts) : t('order.gettingComesWith')));
// A product from the store's search (productSearch), or more of one already on the order ("Add more" on a line a warehouse
// has: a change order can't change that line, so the extra goes in as a new line, in the line's own delivery group).
// A variation keeps its options, so its size or colour can be changed on the new line as on a new order's (switchAdded); its
// line's name is its variant's own (nameVariant).
// A bundle comes with its parts, read from the catalog (bundleParts) before it can be previewed. Edit adds a bundle's parts at
// $0, as a cart-bought bundle's are, so one with a part priced on its own is added from New order instead.
// `where` is the card it's added in: a delivery group's Id (null: the order's first), or a new ship-to's ref (ship-tos.js:
// then `ship` is that ref, and there's no groupId). A product goes on an edit once: one already added anywhere says where.
// A ref no longer among the new ship-tos (its card was removed) adds nothing, rather than putting it in another card.
// Returns the added line the product is on (the new one, or the one it was already on), or null when it can't be added.
let added = 0;
export function addProduct(x, where = null) {
  const p = S.panel, d = S.order.data, no = hitBlock(d, x);
  if (no) { p.error = no; rerender(); return null; }
  const had = p.f.add.find((a) => a.productId === x.productId);
  if (had) { p.error = t('editShip.alreadyAdded', { name: had.name, where: addedWhere(p, d, had) }); rerender(); return had; }
  const ship = isShipRef(where) ? where : null;
  if (ship && !(p.f.newShips || []).some((s) => s.ref === ship)) { p.error = t('editShip.shipGone', { name: x.name }); rerender(); return null; }
  const a = { uid: ++added, productId: x.productId, name: x.name, code: x.code ?? null, sku: x.sku ?? null, quantity: 1, unitPrice: x.price ?? 0, listPrice: x.listPrice ?? x.price ?? 0,
    groupId: ship ? null : where, ...(ship && { ship }), ...variationOf(x), ...(x.bundle === 'ok' && { bundle: true, parts: null }) };
  p.f.add.push(a);
  nameVariant(d, a);
  if (a.bundle) bundleParts(x.productId).then((parts) => {
    if (!parts.length) a.partsError = t('order.noParts', { name: x.name });
    else if (parts.some((pt) => !pt.included)) a.partsError = t('order.partsPriced', { name: x.name });
    a.parts = parts.map(({ sku, ...pt }) => pt); rerender();
  }).catch((e) => { a.partsError = t('order.cantReadParts', { name: x.name, error: problem(e) }); rerender(); });
  p.f.pq = ''; p.f.presults = null; p.confirm = false; rerender();
  return a;
}
// Another option of an added variation: it becomes that variant, at the store's price for it. When that variant is already
// added to the same ship-to, the two become one line; added to another, the switch is refused as adding it again would be,
// so nothing moves to another ship-to. Where an added product is: its new ship-to's ref, else its delivery group.
const placeOf = (d, a) => a.ship || a.groupId || d.groups?.[0]?.id || null;
function switchAdded(p, a, name, value) {
  const d = S.order.data, other = p.f.add.find((y) => y !== a && y.productId === optionVariant(a, name, value)?.productId);
  if (other && placeOf(d, other) !== placeOf(d, a)) { p.error = t('editShip.alreadyAdded', { name: other.name, where: addedWhere(p, d, other) }); return rerender(); }
  if (other) { other.quantity = String(intOr(other.quantity, 0) + intOr(a.quantity, 0)); p.f.add = p.f.add.filter((y) => y !== a); }
  else { const v = pickVariant(d, a, name, value); if (v?.price != null) Object.assign(a, { unitPrice: v.price, listPrice: v.listPrice ?? v.price }); }
  p.confirm = false; rerender();
}

// The price cart with "Reprice in store", only while it's the edit's as it is now (its key), so a store price from before a
// change is never shown or sent: null with prices kept, while it's priced, and from a change until it's priced again.
const cartOf = (p, o = S.order?.data) => (p.f.pricing === 'cart' && p.cart && !p.cart.busy && o && p.cart.key === cartKey(p, o) ? p.cart : null);
// The edit as its rows show it (editPlan): what each line's and charge's tax comes to (every tax line as the change order
// leaves it: the store's amount, what follows its line, or what's typed in its row, and the new ones), each added product's,
// and the products' tax before and after; with the request (`body`) and what edit-extras.js made of it (`c`).
const sumTax = (ls) => (ls || []).reduce((s, x) => s + (x.amount || 0), 0);
function taxView(p, o) {
  const { body, c } = editPlan(p, o), set = new Map(c.taxes.map((x) => [x.id, x.amount])), line = new Map(), all = [...o.lines, ...(o.charges || [])];
  for (const l of all) line.set(l.id, r2((l.taxLines || []).reduce((s, x) => s + (set.get(x.id) ?? x.amount ?? 0), 0) + sumTax(c.newTaxes.filter((x) => x.lineId === l.id))));
  const added = new Map(p.f.add.map((a) => [a.productId, taxSum(addedTax(p, c, o, a))])), moved = c.ships.add.filter((a) => a.kind !== 'charge').reduce((s, a) => s + taxSum(a.tax), 0);
  const now = r2(o.lines.reduce((s, l) => s + sumTax(l.taxLines), 0)), next = r2(o.lines.reduce((s, l) => s + line.get(l.id), 0) + [...added.values()].reduce((s, v) => s + v, 0) + moved);
  return { line, added, now, next, body, c };
}
function editControls(c, d, p) {
  const f = p.f, out = [];
  out.push(h('div', { class: 'seg', role: 'group', 'aria-label': t('order.pricing') }, [['inline', t('order.keepPrices')], ['cart', t('order.repriceThroughCart')]].map(([v, tx]) =>
    h('button', { class: f.pricing === v ? 'on' : null, 'aria-pressed': String(f.pricing === v), disabled: v === 'cart' && !d.can.reprice,
      title: v === 'cart' ? (d.can.reprice ? t('order.repriceTitle') : t('order.repriceNeeds')) : t('order.keepTitle'),
      onclick: () => { f.pricing = v; if (v === 'inline') discardCart(); else askNow(p, d); rerender(); } }, tx))));
  if (f.pricing === 'cart') out.push(pricingButton({ key: 'reprice', busy: !!p.cart?.busy, onclick: repriceNow }, p.cart?.prices ? t('order.repriceAgain') : t('order.repriceInStore')),
    p.cart?.busy ? pricingCard({ store: d.store?.name, at: p.cart.step, steps: [['cart', t('panelKit.pricing.cart')], ['items', t('order.priceStep.items')], ['price', t('panelKit.pricing.price')]] }) : null);
  return out;
}
// What the store said about tax: the order's tax as the store works it out (from each ship-to's checkout, else the price
// cart's own), or that it gave none, so each changed line's tax follows its own rate; either way any of it can be typed over in
// its row. `p.taxView` is this draw's (editCards).
function taxNote(p, cart) {
  const v = p.taxView, s = storeTaxNote({ ...cart, taxed: !!v.c.storeTaxed }, v.now, v.next);
  return s ? `${s} ${t('order.cart.taxUnder')} ` : '';
}
function editCartNote(cart, p, d) {
  if (!cart) return null;
  if (cart.error) return h('div', { class: 'err' }, t('order.cart.error', { error: cart.error }));

  const source = cart.how === 'lines' ? t('order.cart.pricesFromLines', { id: cart.id }) : t('order.cart.pricesFrom', { id: cart.id });
  const missingNames = () => cart.mismatch.map((key) => {
    const item = key.startsWith('new:') ? p.f.add.find((product) => `new:${product.productId}` === key) : d.lines.find((line) => line.id === key);
    return item?.name || key;
  }).join(', ');
  return h('div', { class: 'note' },
    `${source} `,
    cart.unadded ? `${t('order.cart.unadded', { list: cart.unadded })} ` : '',
    cart.failed?.length ? `${t('order.cart.failed', { n: String(cart.failed.length), errors: cart.failed.map((x) => x.error).join('; ') })} ` : '',
    cart.mismatch?.length ? `${t('order.cart.mismatch', { names: missingNames() })} ` : '',
    !cart.done ? `${t('order.cart.stillPricing')} ` : '',
    taxNote(p, cart),
    t('order.cart.deleted'));
}

// Draw the ship-tos, edit totals, and the current store pricing. Agentforce proposals that add a
// ship-to wait for the person's pricing click before kicking off checkout (ship-tos.js askShips).
function editExtras(d, p) {
  const f = p.f, cart = cartOf(p, d);
  askShips(p, d, qtyOf(f), pricer(p, d));
  const cards = [...editCards(d, p, kit), ...newShipCards(d, p, kit), addShipButton(d, p)];
  const priceProposed = p.agentPricingPending && f.newShips?.length
    ? h('button', { type: 'button', class: 'chip', onclick: () => { askNow(p, d); rerender(); } }, t('agent.priceProposedEdit'))
    : null;
  const cartNote = editCartNote(cart, p, d);
  return h('div', { class: 'extras' }, priceProposed, cards, editTotalsTable(d, p, p.taxView.body), cartNote);
}

// What edit-view.js and ship-cards.js draw Edit's lines with. `ask` asks the store again about the edit as it is now.
const kit = { cartOf, taxView, addProduct, switchAdded, addedNote, qtyOf, shipStatus, ask: (p, d) => askShips(p, d, qtyOf(p.f), pricer(p, d)) };

// ---------- the panels ----------
// `again`: once one is done, another of the same can be made from the done card. `alwaysOpens`: the form opens even where
// `can` says there's nothing to take (by its address, or another after the last), its lines table showing why each line can't.
export const CHANGE_PANELS = {
  edit: {
    scope: 'order', get label() { return t('order.kind.edit.label'); }, get verb() { return t('order.kind.edit.verb'); }, can: (d) => !!d.can?.edit, get why() { return t('order.why.edit'); },
    get what() { return t('order.kind.edit.what'); }, again: true, alwaysOpens: true,
    // Per ship-to, by delivery group: `ships` its address being changed, `methods` its delivery method; `searchIn` the card
    // whose product search is open; `newShips` the new ship-tos (ship-tos.js), `shipSeq` the last one's number. The
    // customer's saved addresses are read for them (and for a B2C Commerce checkout's contact).
    init: () => { customerAddresses(S.cust);
      return { reason: '', pricing: 'inline', qty: {}, price: {}, add: [], ships: {}, methods: {}, searchIn: null, newShips: [], shipSeq: 0, pq: '', presults: null, x: initExtras() }; },
    request: (p, d) => ({ op: 'change.preview', orderSummaryId: d.order.Id, reason: p.f.reason, ...editChanges(p, d) }),
    missing(p, d, b) {
      const f = p.f;
      if (f.add.some((a) => !(intOr(a.quantity, 0) >= 1) || a.unitPrice === '' || !(numOr(a.unitPrice, -1) >= 0))) return t('order.missing.addedNeeds');
      const kit = f.add.find((a) => a.bundle && (a.partsError || !a.parts));
      if (kit) return kit.partsError || t('order.missing.gettingParts', { name: kit.name });
      const naming = f.add.find((a) => a.naming);
      if (naming) return t('order.missing.gettingDetails', { name: naming.family || naming.name });
      if (Object.values(f.ships || {}).some((s) => !s.street || !s.city || !s.country)) return t('order.missing.shipToNeeds');
      // The new ship-tos first (what's still to do there), then the order's own ship-tos the store is still being asked about,
      // once the whole order's price cart is the edit's (ship-tos.js shipBlocker: a delivery group's Id as its ref).
      const ship = shipBlocker(p, d, qtyOf(f));
      if (ship && (ship.ref == null || isShipRef(ship.ref))) return ship.text;
      const extra = extraMissing(p, d, qtyOf(f), editPlan(p, d).c);
      if (extra) return extra;
      if (f.pricing === 'cart' && (!p.cart || p.cart.busy)) return t('order.missing.pricing');
      if (f.pricing === 'cart' && p.cart.key !== cartKey(p, d)) return t('order.missing.qtyChanged');
      if (f.pricing === 'cart' && !p.cart.prices) return t('order.missing.repriceFirst');
      if (f.pricing === 'cart' && !p.cart.done) return t('order.missing.stillPricing');
      if (f.pricing === 'cart' && (p.cart.failed?.length || p.cart.mismatch?.length)) return t('order.missing.cartMismatch');
      if (ship) return ship.text;
      if (!['lines', 'add', 'groups', 'newGroups', 'taxes', 'newTaxes', 'adjustments', 'newAdjustments'].some((key) => b[key]?.length)) return t('order.missing.changeSomething');
      if (editParts(b) > EDIT_MAX) return t('order.missing.editMax', { max: EDIT_MAX, n: editParts(b) });
      return f.reason ? null : t('order.missing.reason');
    },
    controls: (c, d, p) => [reasonField(d, p.f, 'edit'), ...editControls(c, d, p)],
    table: () => null, // the lines are in the ship-tos' cards (editExtras)
    extras: (d, p) => editExtras(d, p),
    money: (d, p, raw) => moneyRows('edit', raw.preview, Number(d.order.GrandTotalAmount), { taxSent: sendsTax(editChanges(p, d)) }),
    result: (r, d) => changed('edit', r, d, [[t('common.changeOrder'), r.changeOrderId || '—']]),
  },

  // A bundle is picked by its main line and sends all of its lines (bundle-kit.js).
  cancel: {
    scope: 'order', get label() { return t('order.kind.cancel.label'); }, get verb() { return t('order.kind.cancel.verb'); }, can: (d) => !!d.can?.cancel, get why() { return t('order.why.cancel'); },
    get what() { return t('order.kind.cancel.what'); }, again: true, alwaysOpens: true,
    init: () => ({ reason: '', qty: {}, shipping: false }),
    request: (p, d) => ({ op: 'cancel.preview', orderSummaryId: d.order.Id, reason: p.f.reason, shippingReduction: p.f.shipping, lines: picksOf(d, p.f.qty, 'cancelable') }),
    missing(p, d, b) {
      if (!b.lines.length) return t('order.missing.cancelQty');
      if (b.lines.length > CANCEL_MAX) return t('order.missing.cancelMax', { max: CANCEL_MAX, n: b.lines.length });
      const over = overUnits(d, p.f.qty, 'cancelable', 'bundleKit.atMost.cancelled');
      if (over) return over;
      return p.f.reason ? null : t('order.missing.reason');
    },
    controls: (c, d, p) => { const f = p.f;
      return [reasonField(d, f, 'cancel'), h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.shipping, onchange: (e) => { f.shipping = e.target.checked; p.confirm = false; rerender(); } }), ` ${t('order.refundDelivery')}`),
        h('button', { class: 'ghost', onclick: () => { for (const l of d.lines) if (l.cancelable > 0) f.qty[l.id] = l.cancelable; rerender(); } }, t('order.cancelEverything'))]; },
    table: (d, p) => linesTable(d, p, CANCEL_COLS),
    money: previewed('cancel'),
    result: (r, d) => changed('cancel', r, d, [[t('common.changeOrder'), r.changeOrderId || '—']]),
  },

  // A discount on a bundle goes on its priced lines, by their amounts.
  adjust: {
    scope: 'order', get label() { return t('order.kind.adjust.label'); }, get verb() { return t('order.kind.adjust.verb'); }, can: (d) => !!d.can?.adjust, get why() { return t('order.why.adjust'); },
    get what() { return t('order.kind.adjust.what'); }, again: true, alwaysOpens: true,
    init: () => ({ reason: '', kind: 'amount', withTax: false, value: {}, note: '' }),
    request: (p, d) => ({ op: 'adjust.preview', orderSummaryId: d.order.Id, reason: p.f.reason, description: p.f.note.trim(), kind: p.f.kind, withTax: p.f.kind === 'amount' && p.f.withTax,
      lines: spreadPicks(d, Object.fromEntries(Object.entries(p.f.value).map(([k, v]) => [k, numOr(v, 0)])), p.f.kind === 'percent' ? 'percent' : 'amount') }),
    missing(p, d, b) {
      if (!b.lines.length) return t('order.missing.discountLine');
      for (const x of b.lines) {
        const l = d.lines.find((y) => y.id === x.id), base = l.adjusted ?? l.lineAmount ?? 0;
        if (p.f.kind === 'percent' && x.value > 100) return t('order.missing.discountMax');
        if (p.f.kind === 'amount' && !p.f.withTax && x.value > base + 0.005) return t('order.missing.discountOver', { name: l.name, amount: money(base) });
      }
      return p.f.reason ? null : t('order.missing.reason');
    },
    controls: (c, d, p) => { const f = p.f;
      return [reasonField(d, f, 'adjust'), h('div', { class: 'seg', role: 'group', 'aria-label': t('order.discountBy') }, [['amount', t('common.amount')], ['percent', t('order.percent')]].map(([v, tx]) =>
        h('button', { class: f.kind === v ? 'on' : null, 'aria-pressed': String(f.kind === v), onclick: () => { f.kind = v; f.value = {}; rerender(); } }, tx))),
        f.kind === 'amount' ? h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: f.withTax, onchange: (e) => { f.withTax = e.target.checked; rerender(); } }), ` ${t('order.amountsIncludeTax')}`) : null,
        h('label', { class: 'fld grow' }, h('span', t('order.noteOptional')), h('input', { type: 'text', maxlength: '255', value: f.note, data: { key: 'note' }, placeholder: t('order.noteExample'), oninput: (e) => { f.note = e.target.value; rerender(); } }))]; },
    table: (d, p) => linesTable(d, p, ADJUST_COLS),
    money: previewed('adjust'),
    result(r, d) {
      const rows = [[t('common.changeOrder'), r.changeOrderIds?.post || r.changeOrderIds?.in || r.changeOrderIds?.pre || '—']];
      if (r.creditMemo) rows.push([t('common.creditMemo'), r.creditMemo.id || h('span', { class: 'err-inline' }, t('order.notCreated', { error: r.creditMemo.error }))]);
      return changed('adjust', r, d, rows);
    },
  },
};
