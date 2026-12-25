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
// Edit's lines (change.js, CHANGE_PANELS.edit), laid out as New order lays its lines out (oobo.js products()): Product, Qty,
// Price, Discounts, Tax, They pay, every amount that can change a field in its row, with "was" under it once it moved. A row
// with several tax lines or discounts shows their sum and opens into a row for each under it (x.taxOpen, x.discOpen); a new
// discount or tax line is a row under its line too. What each tax line comes to is edit-extras.js extraChanges()'s (c.want,
// and c.fresh for an added product's), so what's on screen is what's sent. The delivery charge is a row like a line.
// change.js keeps the panel's state and request, and hands over its parts as `kit`: { cartOf, taxView, addProduct, switchAdded,
// addedNote, qtyOf, shipStatus, ask }; taxView works the whole edit out once a draw (editCards), for every card, the new ship-tos'
// (ship-cards.js) too. A line or charge a warehouse has can't change (Order Management refuses it), so its row shows its
// discounts and tax as text, with nothing to add.
// The lines go in a card for each ship-to (editCards), with the order's totals under the cards (editTotals). Every card shows
// when its items arrive: an order's own from Order Management's estimate, a new ship-to's (ship-cards.js) from its checkout.
import { h, money, num, pill, r2, ratePct, rerender, focusKey } from './ui.js';
import { t } from './i18n.js';
import { field, select, textField, intOr, numOr, unconfirm, optionSelects, taxSum, productSearch, productResults, hitBlock, makeAt, pricingCell, isStoreRounding } from './panel-kit.js';
import { canAddMoney, typedDiscounts } from './edit-extras.js';
import { movedOf, groupPick } from './ship-tos.js';
import { lineRate, taxLineRate, taxedLinesIn, rowTaxLines } from './edit-tax.js';
import { bundleNote } from './bundle-kit.js';
import { linesTable, linesBar, groupName } from './lines-table.js';

// The cells' small parts, which the new ship-tos' cards (ship-cards.js) share.
export const typed = (v) => v != null && v !== '';
export const dash = () => h('span', { class: 'muted' }, '—');
export const fixed = (v) => (v == null ? '' : Number(v).toFixed(2));
const sumTax = (ls) => (ls || []).reduce((s, x) => s + (x.amount || 0), 0);
export const was = (now, then) => (Math.abs((now || 0) - (then || 0)) >= 0.005 ? t('order.was', { amount: money(then) }) : null);
// What goes under a field: its facts that apply, on one line.
export const under = (...xs) => { const s = xs.filter(Boolean); return s.length ? h('div', { class: 'muted small' }, s.join(' · ')) : null; };
// The rate under a new line's tax: its tax lines' together, when each has one (a percent).
export const rateOf = (lines) => { const rs = (lines || []).map((x) => x.rate); return rs.length && rs.every((r) => r != null) ? ratePct(r2(rs.reduce((s, r) => s + r, 0))) : null; };
// The ✕ on a new row hands focus back to the button that opened it, once the page is drawn again (ui.js focusKey).
export { focusKey };
// A product added in a card (its search, or "Add more"): the quantity of the row it's on, new or already there, takes focus
// next (kit.addProduct says which). The row's key, or null when it can't be added.
export const addIn = (kit, where) => (x) => { const a = kit.addProduct(x, where); return a ? `nq:${a.productId}` : null; };
// The delivery group a line, charge or added product is in: its own, else the order's first.
const groupIn = (d, x) => x.groupId || d.groups?.[0]?.id || null;
// "+ Add a discount", "+ Add a tax": its key is the new row's first field's, so focus goes on into that field.
const addButton = (key, text, label, add) => h('div', h('button', { type: 'button', class: 'link small eadd', 'aria-label': label, data: { key },
  onclick: () => { add(); unconfirm(); rerender(); } }, h('span', { 'aria-hidden': 'true' }, '+ '), text));
// The button that opens a row's tax lines or discounts into rows of their own; it says how many, and names its line.
export function opener(x, which, l, n, text, name) {
  const open = !!x[which]?.[l.id];
  return h('div', h('button', { type: 'button', class: 'link small etog', 'aria-expanded': String(open), 'aria-label': t(name, { n, name: l.name }), data: { key: `${which}:${l.id}` },
    onclick: () => { x[which] = { ...x[which], [l.id]: !open }; rerender(); } }, t(text, { n }), h('span', { 'aria-hidden': 'true' }, open ? ' ▴' : ' ▾')));
}

// ---------- Discounts ----------
// A row's discounts, each with its line: a line's or a charge's own, a bundle's on all its lines.
const discountsOf = (mine) => mine.flatMap((l) => (l.adjustments || []).map((a) => ({ a, l })));
// What a discount goes as when nothing is typed for it: what's left of it once its line's items moving to a new ship-to take
// their shares (ship-tos.js moveOff, `p.taxView.c.moveOff`), else as it is.
const planOff = (p, a) => { const mo = p.taxView?.c?.moveOff || {}; return r2(a.id in mo ? mo[a.id] : -a.amount); };
const offOf = (p, a) => { const x = p.f.x; return typed(x.adj[a.id]) ? r2(numOr(x.adj[a.id], -a.amount)) : planOff(p, a); };
// One discount's amount off: a field while its line can still change (a line a warehouse has keeps its adjustments). Cleared,
// the discount goes as it would with nothing typed, which its placeholder shows.
const discField = (p, a, dl, label) => { const x = p.f.x;
  return dl.editable ? [field({ key: `ad:${a.id}`, value: x.adj[a.id] ?? fixed(planOff(p, a)), step: '0.01', placeholder: fixed(planOff(p, a)), label, set: (v) => { x.adj[a.id] = v; } }),
    under(was(offOf(p, a), -a.amount))] : money(-a.amount); };
function discCell(o, p, l, mine, ed, b) {
  const x = p.f.x, ds = discountsOf(mine);
  const add = ed && canAddMoney(o, l, 'discount') && !x.newAdj.some((a) => a.lineId === l.id)
    ? addButton(`dn:${l.id}`, t('editView.addDiscount'), t('editExtras.addDiscount', { line: l.name }), () => { x.newAdj.push({ lineId: l.id, name: '', amount: '', note: '' }); }) : null;
  // A bundle with several priced lines takes a discount on all of them, which Adjust price shares out.
  const via = ed && b && !canAddMoney(o, l, 'discount') ? h('div', { class: 'muted small' }, t('editExtras.viaAdjust')) : null;
  if (!ds.length) return h('td', dash(), add, via);
  if (ds.length === 1) return h('td', discField(p, ds[0].a, ds[0].l, t('editView.discountOn', { name: l.name })), add, via);
  const now = r2(ds.reduce((s, { a }) => s + offOf(p, a), 0)), then = r2(ds.reduce((s, { a }) => s - a.amount, 0));
  return h('td', h('span', money(now)), under(was(now, then)), opener(x, 'discOpen', l, ds.length, 'editView.nDiscounts', 'editView.discountsOn'), add, via);
}
function discRows(o, p, l, mine) {
  const x = p.f.x, ds = discountsOf(mine), rows = storeRoundingRows(p, mine);
  if (ds.length > 1 && x.discOpen?.[l.id]) for (const { a, l: dl } of ds) rows.push(h('tr', { class: 'esub' },
    h('td', h('span', { class: 'nm' }, a.name || a.cause || t('editExtras.adjustment')), dl !== l ? h('span', { class: 'muted small' }, ` · ${dl.name}`) : null), h('td', { colspan: '2' }),
    h('td', discField(p, a, dl, a.name ? t('editExtras.amountOffFor', { name: a.name, line: dl.name }) : t('editExtras.amountOffForAdj', { line: dl.name }))), h('td', { colspan: '2' })));
  for (const a of x.newAdj.filter((y) => y.lineId === l.id)) rows.push(h('tr', { class: 'esub added' },
    h('td', h('input', { type: 'text', maxlength: '255', value: a.name, placeholder: t('editExtras.goodwillExample'), 'aria-label': t('editExtras.newDiscountName', { line: l.name }), data: { key: `dn:${l.id}` },
      oninput: (e) => { a.name = e.target.value; unconfirm(); rerender(); } })),
    h('td', { colspan: '2' }, h('input', { type: 'text', maxlength: '255', value: a.note, placeholder: t('editView.noteOptional'), 'aria-label': t('editView.newDiscountNote', { line: l.name }), data: { key: `dno:${l.id}` },
      oninput: (e) => { a.note = e.target.value; unconfirm(); rerender(); } })),
    h('td', field({ key: `da:${l.id}`, value: a.amount, step: '0.01', placeholder: '0.00', label: t('editExtras.amountOff', { line: l.name }), set: (v) => { a.amount = v; } })),
    h('td', { colspan: '2' }, h('button', { type: 'button', class: 'ghost tiny', 'aria-label': t('editExtras.removeDiscount'), data: { key: `dx:${l.id}` },
      onclick: () => { x.newAdj = x.newAdj.filter((y) => y !== a); unconfirm(); rerender(); focusKey(`dn:${l.id}`); } }, '✕'))));
  return rows;
}

function storeRoundingRows(p, lines) {
  const rounding = p.taxView.c.pricing.rounding;
  return lines.filter((l) => rounding.has(l.id)).map((l) => h('tr', { class: 'esub added' },
    h('td', { colspan: '3' }, t('editView.storeRounding')), h('td', money(rounding.get(l.id))), h('td', { colspan: '2' })));
}

// ---------- Tax ----------
// What a tax line comes to after the edit: what's typed for it, else what extraChanges plans (c.want), else what it is now.
const taxNow = (x, c, tl) => (typed(x.tax[tl.id]) ? numOr(x.tax[tl.id], tl.amount) : c.want[tl.id] ?? tl.amount);
// What goes when nothing is typed for it, which a cleared field shows as its placeholder.
const taxPlanned = (c, tl) => fixed(c.want[tl.id] ?? tl.amount);
const taxShown = (x, c, tl) => x.tax[tl.id] ?? taxPlanned(c, tl);
// The rate under a row's tax: its line's (lineRate), or a bundle's when its taxed lines share one.
function rowRate(tls) {
  const rs = [...new Set([...new Set(tls.map((y) => y.l))].map(lineRate).filter((r) => r != null))];
  return rs.length === 1 ? ratePct(rs[0]) : null;
}
// A row's tax: a field for its tax line, or for the sum of several, while it can change (`ed`); a line or charge a warehouse
// has keeps its tax lines, so its row shows what they come to and their rate as text, and no "+ Add a tax".
function taxCell(o, p, l, ed) {
  const x = p.f.x, c = p.taxView.c, tls = rowTaxLines(o, l), fr = c.fresh.find((y) => y.key === l.id), label = t('editView.taxOn', { name: l.name });
  if (!ed) return h('td', tls.length ? [h('span', money(r2(tls.reduce((s, { tl }) => s + (tl.amount || 0), 0)))), under(rowRate(tls)),
    tls.length > 1 ? opener(x, 'taxOpen', l, tls.length, 'editView.nTaxLines', 'editView.taxLinesOn') : null] : dash());
  const add = canAddMoney(o, l, 'tax') && !fr && !x.newTax.some((y) => y.lineId === l.id)
    ? addButton(`tn:${l.id}`, t('editView.addTax'), t('editExtras.addTax', { line: l.name }), () => { x.newTax.push({ lineId: l.id, name: '', rate: '', amount: '' }); }) : null;
  // A line with none, which the store taxed: the new tax line it brings.
  if (!tls.length) return fr ? h('td', field({ key: `sn:${l.id}`, value: x.storeNew[l.id] ?? fixed(fr.amount), step: '0.01', placeholder: fixed(fr.store), label, set: (v) => { x.storeNew[l.id] = v; } }), under(was(fr.amount, 0)))
    : h('td', dash(), add);
  if (tls.length === 1) {
    const { tl } = tls[0];
    return h('td', field({ key: `ta:${tl.id}`, value: taxShown(x, c, tl), step: '0.01', placeholder: taxPlanned(c, tl), label, set: (v) => { x.tax[tl.id] = v; } }), under(rowRate(tls), was(taxNow(x, c, tl), tl.amount)), add);
  }
  const now = r2(tls.reduce((s, { tl }) => s + taxNow(x, c, tl), 0)), then = r2(tls.reduce((s, { tl }) => s + (tl.amount || 0), 0));
  // A sum its tax lines can't come to goes nowhere (extraMissing refuses it): the row says what they come to.
  const off = c.sumsOff?.find((y) => y.id === l.id);
  return h('td', field({ key: `ts:${l.id}`, value: x.taxSum[l.id] ?? fixed(now), step: '0.01', placeholder: fixed(now), label, set: (v) => { x.taxSum[l.id] = v; } }),
    under(rowRate(tls), off ? null : was(now, then)), off ? h('div', { class: 'warn small' }, t('editView.sumOff', { amount: money(off.lines) })) : null,
    opener(x, 'taxOpen', l, tls.length, 'editView.nTaxLines', 'editView.taxLinesOn'), add);
}
// A tax line's rate, beside its amount: what's typed, else its own rate read as edit-tax.js reads it.
const rateField = (key, value, label, set, placeholder = null) => h('span', { class: 'erate' }, h('span', { class: 'muted small' }, t('editExtras.rate')),
  field({ key, value, step: '0.01', placeholder, label, set }), h('span', { class: 'muted small' }, '%'));
// A row's tax lines, each in a row of its own once opened: its rate and amount, each a field while the row can change (`ed`),
// else as text; then the new ones.
function taxRows(o, p, l, ed) {
  const x = p.f.x, c = p.taxView.c, tls = rowTaxLines(o, l), rows = [];
  if (tls.length > 1 && x.taxOpen?.[l.id]) for (const { tl, l: tll } of tls) rows.push(h('tr', { class: 'esub' },
    h('td', h('span', { class: 'nm' }, tl.name || t('common.tax')), tll !== l ? h('span', { class: 'muted small' }, ` · ${tll.name}`) : null),
    h('td', { colspan: '3', class: 'r' }, !ed ? h('span', { class: 'muted small' }, ratePct(taxLineRate(tll, tl)))
      : rateField(`tr:${tl.id}`, x.rate[tl.id] ?? String(taxLineRate(tll, tl) ?? ''), tl.name ? t('editView.rateOn', { tax: tl.name, name: tll.name }) : t('editExtras.rateOfTax', { line: tll.name }),
        (v) => { x.rate[tl.id] = v; })),
    h('td', !ed ? money(tl.amount) : [field({ key: `ta:${tl.id}`, value: taxShown(x, c, tl), step: '0.01', placeholder: taxPlanned(c, tl), label: tl.name ? t('editExtras.amountOf', { tax: tl.name, line: tll.name }) : t('editExtras.amountOfTax', { line: tll.name }),
      set: (v) => { x.tax[tl.id] = v; } }), under(was(taxNow(x, c, tl), tl.amount))]), h('td')));
  if (!ed) return rows;
  for (const tx of x.newTax.filter((y) => y.lineId === l.id)) rows.push(h('tr', { class: 'esub added' },
    h('td', h('input', { type: 'text', maxlength: '255', value: tx.name, placeholder: t('editExtras.cityTaxExample'), 'aria-label': t('editExtras.newTaxName', { line: l.name }), data: { key: `tn:${l.id}` },
      oninput: (e) => { tx.name = e.target.value; unconfirm(); rerender(); } })),
    h('td', { colspan: '3', class: 'r' }, rateField(`tnr:${l.id}`, tx.rate, t('editExtras.newTaxRate', { line: l.name }), (v) => { tx.rate = v; }, '—')),
    h('td', field({ key: `tna:${l.id}`, value: tx.amount, step: '0.01', placeholder: '0.00', label: t('editExtras.newTaxAmount', { line: l.name }), set: (v) => { tx.amount = v; } })),
    h('td', h('button', { type: 'button', class: 'ghost tiny', 'aria-label': t('editExtras.removeTax'), data: { key: `tx:${l.id}` },
      onclick: () => { x.newTax = x.newTax.filter((y) => y !== tx); unconfirm(); rerender(); focusKey(`tn:${l.id}`); } }, '✕'))));
  return rows;
}

// ---------- They pay ----------
// What a row's lines come to after the edit: each line's amount as the request sends it, less its discounts (as typed, else
// what a move leaves of them, and the new ones), plus its tax (taxView's), against what they come to now.
function paysCell(p, mine) {
  const v = p.taxView, x = p.f.x;
  let now = 0, then = 0;
  for (const l of mine) {
    const { off, added } = typedDiscounts(x, l), disc = (l.adjustments || []).reduce((s, a) => s + (a.id in off ? off[a.id] : planOff(p, a)), 0) + added;
    now += Math.max(0, (v.after.get(l.id) ?? l.lineAmount ?? 0) - disc - (v.c.pricing.rounding.get(l.id) ?? 0)) + (v.line.get(l.id) ?? 0);
    then += (l.adjusted ?? l.lineAmount ?? 0) + sumTax(l.taxLines);
  }
  return h('td', h('b', { class: 'pays' }, money(r2(now))), under(was(r2(now), r2(then))));
}

// The edit worked out once a draw, for every row of every card (kit.taxView): the request, what edit-extras.js made of it,
// each changed line's amount after it, and the store's price cart while it's the edit's (kit.cartOf), which every row reads.
function planDraw(kit, d, p) {
  const v = kit.taxView(p, d);
  const cart = kit.cartOf(p, d);
  const priced = cart && { ...cart, prices: { ...cart.prices } };
  for (const [id, price] of v.c.pricing.kept) priced.prices[id] = { ...priced.prices[id], unit: price.unitPrice };
  p.taxView = { ...v, after: new Map(v.body.lines.map((y) => [y.id, y.lineAmount])), cart: priced };
  return p.taxView;
}
// The columns linesTable() takes (lines-table.js), reading the plan editCards() works out (p.taxView). With "Reprice in store"
// (`store`), the prices are the store's cart's (p.taxView.cart, kit.cartOf's: only while it's the edit's as it is now); until it
// is (`pending`: being priced, or changed since), a row's store price and what they pay wait for it (pricingCell), never the
// cart's before.
const pendingOf = (p, cart) => p.f.pricing === 'cart' && !cart;
export function editCols(kit) {
  return {
    head: (base, d, p) => [base[0], t('common.qty'), p.f.pricing === 'cart' ? t('order.storePrice') : t('editView.price'), t('editExtras.discounts'), t('common.tax'), t('editView.theyPay')],
    // What stays on the line: the quantity asked for, less what moves to new ship-tos (which takes its share of the price).
    // A bundle is one row, its main line's: it changes only while all of it is still Ordered, its parts change with it, and
    // its Discounts, Tax and They pay are all of its lines'.
    row(d, p, l, { name, qtyCell, b, byId, span }) {
      const f = p.f, cart = p.taxView.cart, pending = pendingOf(p, cart), ed = b ? b.editable : l.editable, mine = b ? b.lines.map((id) => byId.get(id)).filter(Boolean) : [l];
      const q = kit.qtyOf(f)(l), cp = cart?.prices?.[l.id], going = Math.min(movedOf(p, d)[l.id] || 0, q);
      const qty = h('td', ed ? [field({ key: `q:${l.id}`, value: f.qty[l.id] ?? l.qty, label: t('order.quantityOf', { name: l.name }), set: (v) => { f.qty[l.id] = v; } }),
        q === 0 && l.qty > 0 ? h('div', { class: 'warn small' }, t('order.comesOff')) : going > 0 ? h('div', { class: 'muted small' }, t('order.toOtherShipTo', { n: going })) : null]
        : [qtyCell, h('div', pill(l.status)), l.productId && l.qty > 0 ? h('div', h('button', { class: 'link small', title: t('order.warehouseHasLine'), data: { key: `more:${l.id}` },
          onclick: () => focusKey(addIn(kit, l.groupId)({ productId: l.productId, name: l.name, code: l.sku || l.code, price: l.unitPrice, listPrice: l.listPrice, ...(b && { bundle: 'ok' }) })) }, t('order.addMore'))) : null]);
      const price = h('td', !ed ? money(l.unitPrice) : pending ? pricingCell() : cart ? (cp ? h('span', money(cp.unit), Math.abs(cp.unit - l.unitPrice) >= 0.005 ? h('span', { class: cp.unit < l.unitPrice ? 'good small' : 'warn small' }, ` ${t('order.was', { amount: money(l.unitPrice) })}`) : null) : dash())
        : field({ key: `p:${l.id}`, value: f.price[l.id] ?? l.unitPrice, min: 0, step: '0.01', label: t('order.unitPriceOf', { name: l.name }), set: (v) => { f.price[l.id] = v; } }));
      const rows = [h('tr', { class: !ed ? 'locked' : null }, name, qty, price, discCell(d, p, l, mine, ed, b), taxCell(d, p, l, ed), ed && pending ? h('td', pricingCell()) : paysCell(p, mine)), ...discRows(d, p, l, mine), ...taxRows(d, p, l, ed)];
      if (!b) return rows;
      const parts = b.parts.map((pt) => { const pl = byId.get(pt.id); return `${num(pt.per == null ? (q === 0 ? 0 : pl?.qty ?? 0) : q * pt.per)} ${pt.name}`; }).join(', ');
      return [...rows, bundleNote(ed ? t('order.partsChange', { parts }) : t('order.warehouseHasBundle'), span, !ed)];
    },
    // The products added, then the delivery charge: its price can change while it's still Ordered (waive shipping, say), and it
    // takes a discount and its own tax as a line does. An added product's tax is what follows its ship-to's rate, or the
    // store's (c.fresh); where the lines there share no rate, a note asks for it. In a ship-to's card (`group`), only its own.
    // A product added to a new ship-to (`a.ship`) is in that ship-to's card (`ship`, its ref: ship-cards.js), never one of the
    // order's; a new ship-to's card has no charge of the order's. With "Reprice in store", a charge's price is its ship-to's
    // checkout's fee for its method (c.fees) unless one is typed, with "was" when it moved.
    more(d, p, { group = null, ship = null } = {}) {
      const f = p.f, x = f.x, v = p.taxView, cart = v.cart, pending = pendingOf(p, cart), rows = [], mine = (y) => !ship && (group == null || groupIn(d, y) === group);
      for (const a of f.add.filter((y) => (ship ? y.ship === ship : !y.ship && mine(y)))) {
        const key = `new:${a.productId}`, cp = cart?.prices?.[key], amt = cp ? cp.amount : r2(intOr(a.quantity, 0) * numOr(a.unitPrice, 0)), note = kit.addedNote(a);
        // "Type the tax": where nothing says what it is (no tax of the store's, none followed) and its ship-to's lines have tax;
        // in a new ship-to, where the store gave none and the order has tax on its lines (ship-tos.js shipParts' `ask`).
        const fr = v.c.fresh.find((y) => y.key === key), ask = fr ? !!fr.ask : !typed(x.storeNew[key]) && taxedLinesIn(d, groupIn(d, a)) > 0;
        rows.push(h('tr', { class: 'added' },
          h('td', h('b', a.family || a.name), ' ', h('span', { class: 'pill run' }, t('order.new')), h('div', { class: 'muted small' }, t('order.newLine', { code: a.sku || a.code || '' })),
            optionSelects(a, (name, value) => kit.switchAdded(p, a, name, value), `nv:${a.uid}`), note ? h('div', { class: a.partsError ? 'err-inline small' : 'muted small' }, note) : null),
          h('td', field({ key: `nq:${a.productId}`, value: a.quantity, label: t('order.quantityOf', { name: a.name }), set: (y) => { a.quantity = y; } })),
          h('td', pending ? pricingCell() : cart ? (cp ? money(cp.unit) : dash()) : field({ key: `np:${a.productId}`, value: a.unitPrice, min: 0, step: '0.01', label: t('order.unitPriceOf', { name: a.name }), set: (y) => { a.unitPrice = y; } })),
          h('td', addedStoreRounding(v.body, a)),
          h('td', field({ key: `sn:${key}`, value: x.storeNew[key] ?? (fr ? fixed(fr.amount) : ''), step: '0.01', placeholder: fr ? fixed(fr.store) : '0.00', label: t('editView.taxOn', { name: a.name }), set: (y) => { x.storeNew[key] = y; } }),
            ask ? h('div', { class: 'muted small' }, fr?.ask ? t('editShip.typeTax') : t('editView.typeTax')) : under(a.ship || fr?.lines ? rateOf(fr?.lines) : fr?.how === 'rate' && fr.rate != null ? ratePct(fr.rate) : null)),
          h('td', h('b', { class: 'pays' }, money(r2(amt + (v.added.get(a.productId) ?? 0)))), ' ', h('button', { class: 'ghost tiny', title: t('order.removeLine'), 'aria-label': t('order.removeName', { name: a.name }),
            onclick: () => { f.add = f.add.filter((y) => y !== a); unconfirm(); rerender(); focusKey(`pq:${a.ship ?? groupIn(d, a) ?? ''}`, 'pq'); } }, '✕'))));
      }
      for (const c of (d.charges || []).filter((y) => mine(y) && (y.editable || (y.adjusted ?? y.lineAmount) > 0))) {
        const fee = v.c.fees?.[c.id], unit = typed(f.price[c.id]) ? numOr(f.price[c.id], c.unitPrice) : fee ?? c.unitPrice;
        rows.push(h('tr', { class: ['charge', !c.editable && 'locked'] }, h('td', h('b', c.name), h('div', { class: 'muted small' }, t('editExtras.deliveryCharge'))),
          h('td', num(c.qty), !c.editable ? h('div', pill(c.status)) : null),
          h('td', c.editable ? [field({ key: `p:${c.id}`, value: f.price[c.id] ?? (fee != null ? fixed(fee) : c.unitPrice), step: '0.01', placeholder: fee != null ? fixed(fee) : null, label: t('order.priceOf', { name: c.name }), set: (y) => { f.price[c.id] = y; } }),
            under(was(unit, c.unitPrice))] : money(c.unitPrice)),
          discCell(d, p, c, [c], c.editable, null), taxCell(d, p, c, c.editable), paysCell(p, [c])), ...discRows(d, p, c, [c]), ...taxRows(d, p, c, c.editable)); // its fee, with Reprice in store, is its ship-to's checkout's (c.fees)
      }
      return rows;
    },
  };
}

function addedStoreRounding(body, a) {
  const line = body.add.find((x) => x.productId === a.productId && (x.newGroup ?? null) === (a.ship ?? null));
  const off = line?.adjustments?.find(isStoreRounding);
  return off ? money(off.amount) : dash();
}

// ---------- what the rows come to ----------
// Each line's, charge's and new line's figures after the edit, from the request `b` (change.js editChanges), as its row shows
// them: its amount, what comes off it (its discounts as sent, a new line's own too, never more than the amount: They pay
// stops at 0), its tax (its tax lines as sent, and the new ones) and its delivery group (a new ship-to's ref for one going there).
function figures(d, b) {
  const byId = (xs) => new Map((xs || []).map((x) => [x.id, x])), lines = byId(b.lines), taxes = byId(b.taxes), adjs = byId(b.adjustments);
  const on = (xs, l) => (xs || []).filter((x) => x.lineId === l.id).reduce((s, x) => s + (x.amount || 0), 0);
  const of = (l, charge) => {
    const amount = lines.get(l.id)?.lineAmount ?? l.lineAmount ?? 0;
    const off = (l.adjustments || []).reduce((s, a) => s + (adjs.get(a.id)?.amount ?? -a.amount), 0) + on(b.newAdjustments, l);
    const tax = (l.taxLines || []).reduce((s, tl) => s + (taxes.get(tl.id)?.amount ?? tl.amount ?? 0), 0) + on(b.newTaxes, l);
    return { group: groupIn(d, l), charge, amount, off: Math.min(off, Math.max(amount, 0)), tax };
  };
  return [...d.lines.map((l) => of(l, false)), ...(d.charges || []).map((c) => of(c, true)),
    ...(b.add || []).map((a) => ({ group: a.newGroup ?? groupIn(d, a), charge: a.kind === 'charge', amount: a.lineAmount ?? 0,
      off: Math.min((a.adjustments || []).reduce((s, x) => s + (x.amount || 0), 0), Math.max(a.lineAmount ?? 0, 0)), tax: taxSum(a.tax) }))];
}
const pays = (xs) => r2(xs.reduce((s, x) => s + x.amount - x.off + x.tax, 0));
// What one card's rows come to, from the request `b`: a delivery group's (null: every row, for an order with none), or a new
// ship-to's by its ref.
export const cardTotal = (d, b, group) => pays(figures(d, b).filter((x) => group == null || x.group === group));

// The order's totals under the cards, from the request `b` and the same figures the rows show: its products and shipping at
// their amounts, the discounts on them, the tax, and the total they come to. Each is [label, amount, class].
export function editTotals(d, p, b) {
  const xs = figures(d, b), sum = (pick, k) => r2(xs.filter(pick).reduce((s, x) => s + x[k], 0)), any = () => true;
  const products = sum((x) => !x.charge, 'amount'), shipping = sum((x) => x.charge, 'amount'), off = sum(any, 'off'), tax = sum(any, 'tax');
  return [[t('common.products'), products], [t('editExtras.discounts'), off, 'off'], [t('common.shipping'), shipping], [t('common.tax'), tax],
    [t('common.total'), r2(products - off + shipping + tax), 'total']];
}
// The totals as a table: the total with what it was, about how much the edit moves it (against the same figures with nothing
// changed), and that Preview gives Order Management's own figure.
export function editTotalsTable(d, p, b) {
  const rows = editTotals(d, p, b), total = rows.at(-1)[1], by = r2(total - editTotals(d, p, {}).at(-1)[1]), grand = Number(d.order?.GrandTotalAmount);
  const cell = (v, cls) => (cls === 'off' ? money(v >= 0.005 ? -v : 0) : cls === 'total' ? [h('b', money(v)), Number.isFinite(grand) ? under(was(v, grand)) : null] : money(v));
  return h('div', { class: 'etotals' }, h('table', { class: 'lm' }, h('tbody', rows.map(([label, v, cls]) => h('tr', { class: cls || null }, h('td', label), h('td', cell(v, cls)))))),
    h('p', { class: 'small' }, h('b', Math.abs(by) < 0.005 ? t('editView.changeBy.none') : t(by > 0 ? 'editView.changeBy.more' : 'editView.changeBy.less', { amount: money(Math.abs(by)) })),
      ' ', h('span', { class: 'muted' }, t('editView.untilPreview'))));
}

// ---------- a card for each ship-to ----------
// A delivery group's address as typed into its card: what it is now, to change.
const addressOf = (g) => ({ name: g.name || '', street: g.street || '', city: g.city || '', state: g.state || '', postalCode: g.postalCode || '', country: g.country || '' });
const addressLine = (g) => [g.street, g.city, [g.state, g.postalCode].filter(Boolean).join(' '), g.country].filter(Boolean).join(', ');
// A card's head: the ship-to's name, its address with Change (its fields open below, f.ships) or Keep this address, and its
// delivery method (f.methods), then what the store says about it (kit.shipStatus, ship-cards.js). With "Reprice in store",
// once its checkout has answered for it as it is now, the methods are the store's, with their fees, and the one chosen is the
// one the change order sends (ship-tos.js groupPick); when the store offers neither the method picked nor its own, its own
// is first, as it is (no fee: it keeps its charge), until one of the store's is picked. Else the org's methods. Each field
// keeps its own key, so typing in one card keeps focus there.
export const methodLabel = (m) => (m.fee > 0 ? t('editShip.methodFee', { name: m.name, fee: money(m.fee) }) : t('editShip.methodFree', { name: m.name }));
function shipHead(d, p, g, kit) {
  const f = p.f, ship = g.id ? f.ships?.[g.id] : null, addr = addressLine(g), pick = g.id ? groupPick(p, d, g, kit.qtyOf(f)) : null;
  const toggle = g.id ? h('button', { type: 'button', class: 'ghost tiny', data: { key: `addr:${g.id}` },
    onclick: () => { if (ship) delete f.ships[g.id]; else (f.ships ||= {})[g.id] = addressOf(g); unconfirm(); rerender(); } }, ship ? t('editView.keepAddress') : t('editView.changeAddress')) : null;
  const own = [g.methodId, (d.deliveryMethods || []).find((m) => m.id === g.methodId)?.name ?? g.method ?? g.methodId];
  // With "Reprice in store", a ship-to with no method of its own and none picked sends none, so none is shown chosen.
  const options = pick ? [...(pick.method ? [] : g.methodId ? [own] : [['', t('common.choose')]]), ...pick.methods.map((m) => [m.id, methodLabel(m)])]
    : [...(g.methodId ? [] : [['', t('common.choose')]]), ...(d.deliveryMethods || []).map((m) => [m.id, m.name])];
  const method = g.id && (pick || d.deliveryMethods?.length) ? h('label', { class: 'fld' }, h('span', t('common.deliveryMethod')),
    select(`method:${g.id}`, pick ? pick.method?.id ?? g.methodId ?? '' : f.methods?.[g.id] || g.methodId || '', options, t('common.deliveryMethod'), (v) => { (f.methods ||= {})[g.id] = v; })) : null;
  // Its heading takes focus from script (a new ship-to's card removed after it, ship-cards.js), so it's keyed too.
  return [h('div', { class: 'sc-head' }, h('div', { class: 'sc-who' }, h('h5', { tabindex: '-1', data: { key: `sch:${g.id ?? ''}` } }, g.name || t('order.deliveryGroup')),
    h('div', { class: 'row' }, addr ? h('span', { class: 'muted' }, addr) : null, toggle)), method),
    g.id ? kit.shipStatus?.(d, p, g.id, kit) ?? null : null,
    ship ? h('div', { class: 'addr' }, [['name', t('common.name')], ['street', t('common.street')], ['city', t('common.city')], ['state', t('common.state')], ['postalCode', t('common.postalCode')], ['country', t('common.country')]]
      .map(([k, tx]) => textField(`ship:${g.id}:${k}`, ship[k], tx, (v) => { ship[k] = v; }, { grow: k === 'street' }))) : null];
}
// Edit's lines in a card for each delivery group, in the order's order, under the big order's one search (linesBar), which
// filters every card: each card's head, its lines, added products and delivery charge (each card paging on its own),
// "+ Add a product", which opens the product search in this card (f.searchIn; what's added goes to this ship-to), and its
// subtotal: what its rows come to. The edit is worked out once for all of them (planDraw). The new ship-tos' cards come
// after these (ship-cards.js newShipCards).
export function editCards(d, p, kit) {
  const f = p.f, cols = editCols(kit), gs = d.groups?.length ? d.groups : [{ id: null }];
  planDraw(kit, d, p);
  // Where the search is open: the card that asked for it, else the first, for a search Agentforce filled in.
  const at = f.searchIn ?? (f.pq || f.presults ? gs[0].id ?? '' : undefined);
  return [...linesBar(d, p, cols), ...gs.map((g) => {
    const key = g.id ?? '';
    const add = at === key ? productResults(p, { search: (text) => productSearch(p, d, text), block: (x) => hitBlock(d, x), make: makeAt(d), add: addIn(kit, g.id) })
      : h('div', h('button', { type: 'button', class: 'link small sc-add', data: { key: `pq:${key}` }, onclick: () => { f.searchIn = key; rerender(); focusKey('pq'); } },
        h('span', { 'aria-hidden': 'true' }, '+ '), t('panelKit.addProduct')));
    return h('section', { class: 'card shipcard', 'aria-label': t('editView.shipTo', { name: groupName(d, g.id) }) }, shipHead(d, p, g, kit),
      linesTable(d, p, cols, { group: g.id, bar: false }), add,
      h('div', { class: 'sc-sub' }, h('span', t('editView.subtotal')), h('b', money(cardTotal(d, p.taxView.body, g.id)))));
  })].filter(Boolean);
}
