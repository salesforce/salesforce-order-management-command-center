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
// The order page's exchange panels: Swap (an item that hasn't shipped, for another: the Even Exchange flow, as one change order)
// and Exchange (shipped items for replacements: Exchanges with RMA, a return order plus an exchange order from a cart in the
// order's store). The calls are om-actions-returns.js; the replacements' cart is built and priced with the cart actions.
// Part 3: the Coming back and Going out cards (exchange-view.js, over exchange-figures.js's pure figures) show each product's price
// and tax, and a raise the person agreed goes on the exchange order right after placing, with its payment (exchange-raise.js).
import { S, h, act, money, num, rowsTable, moneyRows, r2, problem, rerender, ratePct } from './ui.js';
import { payAfter, payForm, payRequest, payMissing, cardStep, clearCard, onText } from './pay.js';
// An exchange whose replacements cost more at the store's prices takes the difference on a card, inside its submit
// (om-actions-returns.js), as the org's own flow does. The card step shows once a preview says so (atPlacing); a card on file
// goes with every preview, so one is enough. What the agent's changes add is taken after placing, never before Submit.
const canPay = (d) => !!d.payGateway || !!d.cards?.length;
const owes = (d, p) => !!p.preview?.raw && EXCHANGE_PANELS.exchange.atPlacing(d, p, p.preview.raw).required > 0.005;
import { t } from './i18n.js';
import { field, itemCell, select, check, reasonPicker, reasonsOf, textField, intOr, numOr, pollCart, priceInStore, pricingCard, pricingCell, pricingButton, productSearch, productResults, hitBlock, makeAt, variationOf, nameVariant, pickVariant, optionSelects, refundRow, creditRow, bundleParts,
  taxNameOf, sendsTax, dropCart, storeLinePrice, storeRounding, isStoreRounding, storePricingCurrency, checkStoreCartCurrency } from './panel-kit.js';
import { lineRate, taxAt, spreadTax } from './edit-tax.js';
import { askShip, orderEstimate } from './ship-checkout.js';
import { changeReasonFor, returnValue } from './returns.js';
import { opener } from './edit-view.js';
import { unitsOf, picksOf, overUnits } from './bundle-kit.js';
import { expandBundle } from '../shared/data/om-bundles.js';
import { hashOf } from './routes.js';
import { goingDown, cartKey, freshBreakdown, goingOut, changesOf, lowered } from './exchange-figures.js';
import { comingBackCard, goingOutCard } from './exchange-view.js';
import { readOrder, reasonOf, raiseAfter, raiseRows, raisePay } from './exchange-raise.js';

// ---------- the replacements' cart ----------
// Pricing them (again) takes the store's figures back over any price or tax typed (f.chg), so what's typed is always over
// the store's prices as they are now. Once the cart is done, it asks when they'd arrive (arrivalOf).
export async function priceReplacements(d, p) {
  const f = p.f, key = cartKey(f), old = p.cart?.id;
  f.chg = {};
  const c = p.cart = { busy: true, key, step: 'cart' }; rerender();
  let id = null;
  try {
    const currencyIsoCode = storePricingCurrency(d.order.CurrencyIsoCode);
    const scope = { storeId: d.store.id, accountId: d.order.AccountId };
    const built = await act({ op: 'cart.build', ...scope, exchangeOrderSummaryId: d.order.Id, ...(currencyIsoCode && { currencyIsoCode }), guest: d.store.type === 'B2C', ...(old && { replaceCartId: old }),
      lines: f.repl.map((x) => ({ productId: x.productId, quantity: intOr(x.quantity, 1) })) });
    id = built.cartId;
    if (p.cart === c) { c.step = 'price'; rerender(); }
    const { cart, done } = await readReplacementCart(d, scope, id, currencyIsoCode);
    if (S.panel !== p || p.cart !== c) { await dropCart(p, d, id); return; }
    p.cart = { id, key, data: cart, done, failed: built.failed || [], mismatch: replacementMismatches(cart, f.repl) };
  } catch (e) {
    await dropCart(p, d, id ?? old);
    if (p.cart !== c) return;
    p.cart = { id: null, key, error: problem(e) };
  }
  p.confirm = false; rerender();
  if (p.cart?.done && S.panel === p) await arrivalOf(d, p, key);
}

async function readReplacementCart(d, scope, id, currencyIsoCode) {
  const pr = await act({ op: 'cart.price', ...scope, cartId: id });
  // Inside Salesforce, only that run taxes a B2C Commerce cart: without it the replacements would go untaxed.
  if (pr.authorize && d.store.type === 'B2CE') throw Object.assign(new Error(pr.authorize), { authorize: true });
  const result = await pollCart(id, pr.pricingOp);
  checkStoreCartCurrency(currencyIsoCode, result.cart);
  return result;
}

// A B2C Commerce basket is one per customer and can hold more than was asked for. Its bundle parts come with the main item.
function replacementMismatches(cart, replacements) {
  const held = new Map(), asked = new Map(replacements.map((x) => [x.productId, intOr(x.quantity, 1)]));
  for (const it of cart.items.filter((i) => (!i.Type || i.Type === 'Product') && !i.ParentCartItemId)) held.set(it.Product2Id, (held.get(it.Product2Id) || 0) + Number(it.Quantity));
  return [...new Set([...held.keys(), ...asked.keys()])].filter((id) => held.get(id) !== asked.get(id))
    .map((id) => ({ name: replacements.find((x) => x.productId === id)?.name || cart.items.find((i) => i.Product2Id === id)?.Name || t('exchange.aProduct'), want: asked.get(id) || 0, got: held.get(id) || 0 }));
}
// When the replacements would arrive at the order's ship-to by its delivery method: Order Management's estimate for the
// order's first delivery group (ship-checkout.js orderEstimate, which never throws: a failure is its note), for the cart's
// products, a bundle as its parts (a line another is part of isn't stock). Kept with the replacements it's for (p.est.key).
// With no method on the ship-to, nothing is asked.
async function arrivalOf(d, p, key) {
  const g = d.groups?.[0], ls = p.cart?.data?.breakdown?.lines || [];
  const skus = ls.filter((x) => x.sku && x.quantity > 0 && !ls.some((y) => y.partOf === x.id)).map((x) => ({ sku: x.sku, quantity: x.quantity }));
  if (!g?.methodId || !skus.length) return;
  const r = await orderEstimate(d, g.id, g.methodId, skus);
  if (S.panel === p && p.cart?.key === key) { p.est = { key, r }; rerender(); }
}
const cartTotal = (p) => Number(p.cart?.data?.breakdown?.totals?.total ?? p.cart?.data?.cart?.GrandTotalAmount ?? 0);
// What the exchange comes to once the agent's changes go on: what comes back is worth (Order Management's figure, from the
// preview's `raw`), what the replacements cost as the store priced them (the cart's total, as the gate is told it), what the
// changes add (goingOut's `raise`) and the cost after them. `diff` is what's left over after the changes; below 0, what
// they'd owe.
function sides(p, raw) {
  const worth = returnValue(raw?.preview), cost = cartTotal(p), raise = goingOut(freshBreakdown(p), p.f).raise, after = r2(cost + raise);
  return { worth, cost, raise, after, diff: r2(worth - after) };
}
// A price or tax typed over the store's that isn't an amount (an empty field is the store's).
const notAmount = (v) => v != null && String(v).trim() !== '' && !(numOr(v, -1) >= 0);

// ---------- a few cents over ----------
// The return's tax and the cart's tax round separately, so an even exchange can come out a cent or two over. Up to this much,
// it's placed, and then the cents come off the exchange order (om-actions-returns.js allows the same).
const ROUNDING = 0.05;
// After the exchange: a discount with tax for the cents, on the exchange order's biggest line, through Adjust. It's previewed
// first, and submitted only when the preview takes off exactly that. The exchange stands whatever happens here. `read` is the
// exchange order as the raise before it read it (null when it couldn't be read), so it isn't read again.
async function takeOffRounding(r, d, read) {
  const amount = r.rounding;
  if (!(amount > 0)) return r;
  const didnt = (error) => ({ ...r, roundingDone: { ok: false, amount, error } });
  if (!r.exchangeOrderId) return didnt(t('exchange.rounding.noOrder'));
  const x = read !== undefined ? read : await readOrder(r.exchangeOrderId); // the order may take a moment to read
  const size = (l) => l.adjusted ?? l.lineAmount ?? 0;
  const line = x?.lines.filter((l) => size(l) > amount).sort((a, b) => size(b) - size(a))[0];
  if (!line) return didnt(t('exchange.rounding.unread'));
  const b = { exchangeOrderId: r.exchangeOrderId, lineId: line.id, amount, reason: reasonOf(x, d) };
  try {
    const pv = await act({ op: 'rounding.preview', ...b });
    if (Math.abs((pv.preview?.grandTotal ?? 0) - amount) >= 0.005) return didnt(t('exchange.rounding.tookOff', { took: money(pv.preview?.grandTotal), amount: money(amount) }));
    await act({ op: 'rounding.submit', ...b, confirm: true, ...(pv.approvalToken && { approvalToken: pv.approvalToken }) });
    return { ...r, roundingDone: { ok: true, amount } };
  } catch (e) { return didnt(problem(e)); }
}

// ---------- a swap at the store's price ----------
// The order as it will be after the swap, priced by its store: the swapped line down by what's swapped, the replacement added.
const swapKey = (f) => JSON.stringify([f.lineId, intOr(f.qty, 0), f.add?.productId || null]);
const storePrice = (p) => (p.f.pricing === 'cart' && p.cart?.key === swapKey(p.f) && p.f.add ? p.cart.prices?.[`new:${p.f.add.productId}`] || null : null);
// What the store's checkout says about the swapped line's ship-to (its group's address and method), run on the price cart:
// { rates } (askShip's), or { error } in words. Null when the panel let go meanwhile (the cart is deleted either way).
async function shipTax(d, p, l, r) {
  const g = d.groups.find((x) => x.id === l.groupId) || d.groups[0];
  if (!g?.street || !g.city || !g.country) { await dropCart(p, { storeId: d.store.id, accountId: d.order.AccountId }, r.id); return { error: t('exchange.swap.noShipTo') }; }
  const at = { storeId: d.store.id, accountId: d.order.AccountId, type: d.store.type, currencyIsoCode: d.order.CurrencyIsoCode };
  const a = await askShip(at, { cartId: r.id, p, still: () => S.panel === p, method: g.methodId ? { id: g.methodId, name: g.method } : null,
    address: { name: g.name || '', street: g.street, city: g.city, state: g.state || '', postalCode: g.postalCode || '', country: g.country } });
  return a?.error ? { error: a.error } : a && !a.rates.taxed && a.errors.length ? { ...a, error: a.errors.join(' ') } : a;
}
// Pricing it again takes the store's discounts and tax back, over anything typed in. The cart before is deleted first
// (priceInStore's `old`), unless the checkout deleted it once read (`gone`); either way it's gone, so a pricing that fails
// keeps no cart.
async function priceSwap(d, p) {
  const f = p.f, l = d.lines.find((x) => x.id === f.lineId), q = intOr(f.qty, 0), key = swapKey(f), old = p.cart?.gone ? null : p.cart?.id;
  if (!l || !f.add || q < 1) return;
  const c = p.cart = { busy: true, key, step: 'cart' }; rerender();
  const step = (s) => { if (p.cart === c && c.step !== s) { c.step = s; rerender(); } };
  try {
    const r = await priceInStore(d, { old, qty: { [l.id]: Math.max(0, l.qty - q) }, add: [{ productId: f.add.productId, quantity: q }], step });
    if (S.panel !== p) { act({ op: 'cart.discard', storeId: d.store?.id, accountId: d.order.AccountId, cartId: r.id }).catch(() => null); return; }
    // A Lightning store's cart is often untaxed until checkout: its tax comes from the checkout at the swapped line's ship-to.
    // The price cart is the one checked out, and is deleted once read, so nothing of it is left for the panel to drop (`gone`).
    const cp = r.prices[`new:${f.add.productId}`], ship = cp && cp.tax == null && d.store?.type !== 'B2CE' ? await shipTax(d, p, l, r) : undefined;
    if (ship === null) return;
    p.cart = { ...r, key, ...(ship && { ship, gone: true }) }; f.disc = null; f.tax = null;
  } catch (e) { p.cart = { id: null, key, error: problem(e) }; }
  p.confirm = false; rerender();
}

// ---------- tax and discounts, in line with each item ----------
// A change order leaves a line's tax lines and discounts as they are, and gives a new line none, so the swap sends them: each
// of the swapped lines' own goes down by its share of what's swapped, and the replacement gets its own. Those are the
// store's where it priced the swap (its promotions, and its tax where its cart has some); else the item's discounts move
// over and its tax rate carries. Either can be typed over (f.disc, f.tax). What stays of the item keeps its share of its
// tax and discounts, at the price it keeps (the store doesn't reprice it).
const moved = (xs) => xs.filter((x) => Math.abs(x.was - x.amount) >= 0.005).map(({ id, amount }) => ({ id, amount }));
// Keep price transfers the original rounding adjustment so the next store quote can replace its share.
function replacementPromotions(cartPrice, adjustments) {
  if (cartPrice) return cartPrice.promos;
  return adjustments.flatMap((a) => {
    const amount = r2(a.was - a.amount);
    if (amount <= 0) return [];
    return [{ name: a.name || 'Discount', amount, ...(isStoreRounding(a) && { note: a.note }) }];
  });
}

function replacementDiscounts(promos, amount, typed) {
  if (amount < 0.005) return [];
  const sum = promos.reduce((s, a) => s + a.amount, 0);
  if (!typed && Math.abs(sum - amount) < 0.005) return promos.map((a) => ({ ...a, name: a.name || 'Discount' }));
  const name = promos.map((a) => a.name).filter(Boolean).join('; ').slice(0, 80);
  return [{ name: name || 'Discount', amount: r2(amount) }];
}
// The replacement: its unit price and amount before discounts, its discounts and tax (`how` the tax came: the store's, at the
// item's rate, or typed), and the lines it brings: one tax line (the gate's `tax` on it), named as the item's are, else as the
// order's, and its discounts. Null while the store hasn't priced a swap at its price. Discount names a discount where nothing
// else does: it's a record's name, not a word on the screen.
function replacement(d, p, dn) {
  const f = p.f, cart = f.pricing === 'cart', cp = storePrice(p), q = intOr(f.qty, 0);
  if (!f.add || (cart && !cp)) return null;
  const unit = cart ? cp.sales : numOr(f.price, 0), gross = cart ? cp.subtotal : r2(q * unit);
  const promos = replacementPromotions(cp, dn.adjustments);
  const disc = f.disc != null ? numOr(f.disc, 0) : cart ? cp.off : dn.disc;
  const own = dn.taxes.filter((x) => x.was > 0), taxName = own[0]?.name || taxNameOf(d);
  // A cart the store left untaxed was checked out at the ship-to (shipTax): its rates for the item, on what the store charges.
  const rates = cart && cp.tax == null ? p.cart.ship?.rates?.products?.[f.add.productId] : null, shipLines = rates?.length ? taxAt(rates, cp.amount, taxName) : [];
  const base = dn.gross - dn.disc, how = f.tax != null ? 'typed' : cart && (cp.tax != null || shipLines.length) ? 'store' : 'rate';
  const tax = how === 'typed' ? numOr(f.tax, 0) : how === 'store' ? cp.tax ?? r2(shipLines.reduce((s, x) => s + x.amount, 0)) : base > 0 ? r2((dn.tax * Math.max(0, gross - disc)) / base) : dn.tax;
  const adjustments = replacementDiscounts(promos, disc, f.disc != null);
  // One tax line, or the list when the store gave several (a typed sum is spread over them).
  // A typed amount over one tax line goes without its rate, which no longer says what it is (as Edit's typedTax sends it).
  const typedOne = (x) => ({ ...(x.name && { name: x.name }), amount: r2(tax) });
  const lines = shipLines.length > 1 ? (how === 'typed' ? spreadTax(shipLines, tax) : shipLines) : shipLines.length ? [how === 'typed' ? typedOne(shipLines[0]) : shipLines[0]] : null;
  const taxLine = tax < 0.005 ? null : lines ? (lines.length > 1 ? lines : lines[0]) : { amount: r2(tax), ...(taxName && { name: taxName }), ...(how === 'rate' && own.length === 1 && own[0].rate != null && { rate: own[0].rate }) };
  return { unit: r2(unit), gross, list: cart ? cp.list ?? r2(unit) : f.add.listPrice ?? r2(unit), promos, disc: r2(disc), tax: r2(tax), how, total: r2(gross - disc + tax), adjustments, taxLine, taxLines: lines && lines.length > 1 ? lines : null };
}
// What each row of the table and the preview say: the lines going down, what comes off them, and the replacement.
function swapOf(p, d) {
  const f = p.f, l = d.lines.find((x) => x.id === f.lineId), q = intOr(f.qty, 0), b = bundleAt(d, f.lineId);
  const byId = new Map(d.lines.map((x) => [x.id, x])), down = (x) => ({ id: x.id, quantity: x.quantity, from: byId.get(x.id)?.qty ?? 0, unitPrice: byId.get(x.id)?.unitPrice ?? 0 });
  const lines = b ? { lines: expandBundle(b, byId, q, 'cancelable').map(down) } : { line: { id: f.lineId, quantity: q, from: l?.qty ?? 0, unitPrice: l?.unitPrice ?? 0 } };
  const dn = goingDown(d, lines);
  return { l, q, lines, dn, r: replacement(d, p, dn) };
}

function replacementPrice(r, quantity, pricing) {
  if (!r) return { unitPrice: 0, lineAmount: 0 };
  const price = pricing === 'cart' ? storeLinePrice(r.gross, quantity) : { unitPrice: r.unit, lineAmount: r.gross };
  const adjustments = [...r.adjustments, ...storeRounding(price.rounding)];
  return { unitPrice: price.unitPrice, lineAmount: price.lineAmount, ...(adjustments.length && { adjustments }) };
}

function replacementDiscountRoom(line) {
  return r2(line.lineAmount - (line.adjustments?.find(isStoreRounding)?.amount ?? 0));
}

function swapDiscountCell(f, r, q, name, wait, dash, own) {
  if (wait) return pricingCell();
  if (!r) return dash;
  const names = f.disc == null ? r.promos.map((x) => x.name).filter(Boolean).join(', ') : null;
  const field = own('sd', f.disc ?? r.disc.toFixed(2), t('exchange.swap.discountOn', { name }), (v) => { f.disc = v; }, names);
  const rounding = f.pricing === 'cart' ? storeLinePrice(r.gross, q).rounding : 0;
  return [field, rounding ? h('div', { class: 'muted small' }, t('editView.storeRounding'), ' ', money(rounding)) : null];
}

function missingSwapAmounts(f, add) {
  if (f.disc != null && !(numOr(f.disc, -1) >= 0)) return t('exchange.swap.needDiscount');
  const room = replacementDiscountRoom(add);
  if (f.disc != null && numOr(f.disc, 0) > room + 0.005) return t('exchange.swap.discountOver', { amount: money(room) });
  if (f.tax != null && !(numOr(f.tax, -1) >= 0)) return t('exchange.swap.needTax');
  return !f.reason ? t('exchange.chooseReason') : null;
}

const bundleAt = (d, id) => (d.bundles || []).find((b) => b.id === id) || null;
// Another option of the replacement: it becomes that variant, at the store's price for it. With no item chosen yet, the price
// to keep is the variant's; once one is, it stays the item's (an even swap).
function switchSwap(d, p, name, value) {
  const v = pickVariant(d, p.f.add, name, value);
  if (!v) return;
  if (v.price != null) Object.assign(p.f.add, { price: v.price, listPrice: v.listPrice ?? null });
  p.f.disc = null; p.f.tax = null;
  if (!d.lines.some((y) => y.id === p.f.lineId)) p.f.price = String(v.price ?? 0);
  p.confirm = false; rerender();
}

export const EXCHANGE_PANELS = {
  swap: {
    get detailsFirst() { return t('exchange.swap.detailsFirst'); },
    get chooseLabel() { return t('exchange.swap.chooseLabel'); },
    scope: 'order', get label() { return t('exchange.swap.label'); }, get verb() { return t('exchange.swap.verb'); }, can: (d) => !!d.can.edit && d.lines.some((l) => l.editable && l.qty > 0), get why() { return t('exchange.swap.why'); },
    get what() { return t('exchange.swap.what'); },
    init: () => ({ reason: '', lineId: '', qty: '', add: null, price: '', disc: null, tax: null, pq: '', presults: null, pricing: 'inline', overrideCancel: false }),
    // A bundle goes down whole (`lines`, each of its lines by its share); the replacement may be a bundle too, with its parts.
    // Tax and discounts go with each item (swapOf): the swapped lines' own down by their share, the replacement's on it.
    // Past a Block cancel window, the agent's override goes with it (the tick on the policy note, order.js).
    request(p, d) {
      const f = p.f, { l, q, lines, dn, r } = swapOf(p, d), taxes = moved(dn.taxes), adjustments = moved(dn.adjustments);
      return { op: 'swap.preview', orderSummaryId: d.order.Id, reason: f.reason, ...lines, ...(taxes.length && { taxes }), ...(adjustments.length && { adjustments }),
        add: f.add ? { productId: f.add.productId, name: f.add.name, groupId: l?.groupId || d.groups[0]?.id, quantity: q, ...replacementPrice(r, q, f.pricing), listPrice: r?.list ?? 0,
          ...(f.add.parts && { parts: f.add.parts }), ...(r?.taxLine && { tax: r.taxLine }) } : null,
        ...(f.overrideCancel && { overrideCancel: true }) };
    },
    missing(p, d, b) {
      const l = d.lines.find((x) => x.id === p.f.lineId), kit = bundleAt(d, p.f.lineId), cap = kit ? kit.cancelable : l?.cancelable ?? 0, q = (b.line || b.lines?.[0])?.quantity ?? 0;
      if (!l) return t('exchange.swap.chooseItem');
      if (!(q >= 1) || q > cap) return kit && !cap && kit.why.cancelable ? kit.why.cancelable : t('exchange.swap.range', { max: cap, name: l.name });
      if (!b.add) return t('exchange.swap.searchReplacement');
      if (p.f.add.bundle && (p.f.add.partsError || !p.f.add.parts)) return p.f.add.partsError || t('exchange.swap.gettingParts', { name: p.f.add.name });
      if (p.f.add.naming) return t('exchange.swap.gettingDetails', { name: p.f.add.family || p.f.add.name });
      if (p.f.pricing === 'cart') {
        if (p.cart?.busy) return t('exchange.swap.pricing');
        if (p.cart?.error) return t('exchange.swap.cantPrice', { error: p.cart.error });
        if (!p.cart?.prices) return t('exchange.swap.priceIt');
        if (p.cart.key !== swapKey(p.f)) return t('exchange.swap.changed');
        if (!p.cart.done) return t('exchange.swap.notFinished');
        if (p.cart.failed?.length) return t('exchange.swap.wontSell', { errors: p.cart.failed.map((x) => x.error).join('; ') });
        if (!storePrice(p)) return t('exchange.swap.qtyMismatch');
      } else if (p.f.price === '' || !(numOr(p.f.price, -1) >= 0)) return t('exchange.swap.needPrice');
      return missingSwapAmounts(p.f, b.add);
    },
    controls(c, d, p) {
      const f = p.f, swappable = unitsOf(d).map((u) => (u.kind === 'bundle' ? (u.bundle.editable && u.bundle.cancelable > 0 ? { ...u.main, cancelable: u.bundle.cancelable } : null) : u.line.editable && u.line.cancelable > 0 ? u.line : null)).filter(Boolean);
      const fresh = () => { f.disc = null; f.tax = null; }; // a new item, quantity or pricing: its discounts and tax follow again
      return [reasonPicker('reason', f.reason, reasonsOf(d, 'edit'), t('common.reason'), (v) => { f.reason = v; }),
        h('label', { class: 'fld' }, h('span', t('exchange.swap.swap')), select('line', f.lineId, [['', t('exchange.swap.chooseAnItem')], ...swappable.map((l) => [l.id, t('exchange.swap.option', { name: l.name, qty: l.cancelable, price: money(l.unitPrice) })])], t('exchange.swap.itemToSwap'),
          (v) => { f.lineId = v; const l = d.lines.find((x) => x.id === v); f.qty = l ? String(l.cancelable) : ''; if (l && f.add) f.price = String(l.unitPrice); fresh(); })),
        h('label', { class: 'fld' }, h('span', t('exchange.swap.howMany')), field({ key: 'sq', value: f.qty, label: t('exchange.swap.howManyToSwap'), set: (v) => { f.qty = v; fresh(); } })),
        h('div', { class: 'seg', role: 'group', 'aria-label': t('exchange.swap.replacementPrice') }, [['inline', 'exchange.swap.keepPrice'], ['cart', 'exchange.storePrice']].map(([v, key]) =>
          h('button', { class: f.pricing === v ? 'on' : null, 'aria-pressed': String(f.pricing === v), disabled: v === 'cart' && !d.can.reprice,
            title: v === 'cart' ? (d.can.reprice ? t('exchange.swap.storePriceTitle') : t('exchange.swap.needsStore')) : t('exchange.swap.keepPriceTitle'),
            onclick: () => { f.pricing = v; fresh(); p.confirm = false; rerender(); } }, t(key)))),
        f.pricing === 'cart' ? pricingButton({ key: 'priceSwap', busy: !!p.cart?.busy, disabled: !f.add || !f.lineId, onclick: () => priceSwap(d, p) }, p.cart?.prices ? t('exchange.swap.priceAgain') : t('exchange.swap.priceInStore')) : null,
        f.pricing === 'cart' && p.cart?.busy ? pricingCard({ store: d.store?.name, at: p.cart.step, steps: [['cart', t('panelKit.pricing.cart')], ['items', t('exchange.swap.priceStep')], ['price', t('panelKit.pricing.price')]] }) : null];
    },
    // Each item on a row of its own, as New order lays its lines out: its price, its discounts and its tax, then what it comes
    // to. The swapped item's come off with it; the replacement's can be typed over.
    table(d, p) {
      const f = p.f, { l, q, dn, r } = swapOf(p, d), cart = f.pricing === 'cart', cp = storePrice(p), dash = h('span', { class: 'muted' }, '—');
      const wait = cart && !!f.add && !!p.cart?.busy; // the store is pricing the replacement: its figures go where they'll land
      const amt = (v) => (v >= 0.005 ? money(v) : dash), name = f.add?.name || '';
      // The rate under a tax: the item's own where the replacement's tax follows it (a rounded figure would read 8.24%), else what its tax comes to.
      const rate = (pct) => (pct == null ? null : h('div', { class: 'muted small' }, ratePct(pct))), taxes = dn.taxes.filter((x) => x.was > 0 || x.amount > 0);
      const comes = r && r.gross - r.disc > 0.005 ? Math.round((r.tax / (r.gross - r.disc)) * 100 * 100) / 100 : null, rrate = r && (r.how === 'rate' && l ? lineRate(l) : comes);
      const subs = l && taxes.length > 1 && f.taxOpen?.[l.id] ? taxes.map((x) => h('tr', { class: 'esub' }, h('td'), h('td', h('span', { class: 'nm' }, x.name || t('common.tax'))), h('td', { colspan: '3' }),
        h('td', { class: 'r' }, amt(r2(x.was - x.amount))), h('td'))) : [];
      const newSubs = r?.taxLines && f.taxOpen?.[`new:${f.add.productId}`] ? r.taxLines.map((x) => h('tr', { class: 'esub' }, h('td'), h('td', h('span', { class: 'nm' }, x.name || t('common.tax')), h('span', { class: 'muted small' }, ` ${ratePct(x.rate)}`)), h('td', { colspan: '3' }),
        h('td', { class: 'r' }, amt(x.amount)), h('td'))) : [];
      const own = (key, value, label, set, note) => [field({ key, value, step: '0.01', label, set }), note ? h('div', { class: 'muted small' }, note) : null];
      return h('div', { class: 'card tablecard' }, h('table', { class: 'lines' },
        h('thead', h('tr', h('th', ''), h('th', t('common.product')), h('th', t('common.qty')), h('th', { class: 'r' }, t('common.unitPrice')), h('th', { class: 'r' }, t('exchange.swap.discounts')),
          h('th', { class: 'r' }, t('common.tax')), h('th', { class: 'r' }, t('common.total')))),
        h('tbody', h('tr', h('td', h('span', { class: 'pill' }, t('exchange.swap.cancelledPill'))), l ? itemCell(l) : h('td', h('span', { class: 'muted' }, t('exchange.swap.chooseTheItem'))), h('td', l ? num(q) : '—'),
          h('td', { class: 'r' }, l ? money(l.unitPrice) : '—'), h('td', { class: 'r' }, l ? amt(-dn.disc) : '—'), h('td', { class: 'r' }, l ? [amt(dn.tax), rate(lineRate(l)), taxes.length > 1 ? opener(f, 'taxOpen', l, taxes.length, 'editView.nTaxLines', 'editView.taxLinesOn') : null] : '—'),
          h('td', { class: 'r' }, l ? money(r2(dn.gross - dn.disc + dn.tax)) : '—')), ...subs,
          h('tr', { class: 'added' }, h('td', h('span', { class: 'pill run' }, t('exchange.swap.newPill'))), h('td', f.add ? [h('b', f.add.family || f.add.name), h('div', { class: 'muted small' }, f.add.sku || f.add.code || ''),
            optionSelects(f.add, (name, value) => switchSwap(d, p, name, value), 'sv')] : h('span', { class: 'muted' }, t('exchange.swap.searchBelow'))),
            h('td', l ? num(q) : '—'),
            h('td', { class: 'r' }, !f.add ? '—' : cart ? (cp ? h('span', money(cp.sales), l && Math.abs(cp.sales - l.unitPrice) >= 0.005 ? h('span', { class: 'muted small' }, t('exchange.swap.itemWas', { price: money(l.unitPrice) })) : null) : wait ? pricingCell() : dash)
              : field({ key: 'sp', value: f.price, step: '0.01', label: t('exchange.swap.replacementUnitPrice'), set: (v) => { f.price = v; } })),
            h('td', { class: 'r' }, swapDiscountCell(f, r, q, name, wait, dash, own)),
            h('td', { class: 'r' }, wait ? pricingCell() : !r ? dash : [own('st', f.tax ?? r.tax.toFixed(2), t('exchange.swap.taxOn', { name }), (v) => { f.tax = v; },
              [rrate == null ? null : ratePct(rrate), r.how === 'store' ? t('exchange.swap.taxAtStore') : r.how === 'rate' && l ? (cart ? t('exchange.swap.taxNoStore', { name: l.name }) : t('exchange.swap.taxAtRate', { name: l.name })) : null].filter(Boolean).join(' · ') || null),
              r.taxLines ? opener(f, 'taxOpen', { id: `new:${f.add.productId}`, name }, r.taxLines.length, 'editView.nTaxLines', 'editView.taxLinesOn') : null,
              cart && r.how !== 'store' && p.cart?.ship?.error ? h('div', { class: 'muted small' }, t('exchange.swap.checkoutFailed', { error: p.cart.ship.error })) : null]),
            h('td', { class: 'r' }, wait ? pricingCell() : r ? h('b', money(r.total)) : dash)), ...newSubs)));
    },
    // The replacement comes from Order Management's search in the order's store (productSearch). A variation keeps its options,
    // so its size or colour can be changed on the New row (switchSwap), and takes its variant's own name (nameVariant).
    extras: (d, p) => productResults(p, { search: (text) => productSearch(p, d, text), block: (x) => hitBlock(d, x), make: makeAt(d),
      add: (x) => { const a = { ...x, ...variationOf(x), ...(x.bundle === 'ok' && { bundle: true, parts: null }) }; p.f.add = a; p.f.disc = null; p.f.tax = null; const l = d.lines.find((y) => y.id === p.f.lineId); p.f.price = String(l ? l.unitPrice : x.price ?? 0);
        nameVariant(d, a);
        if (a.bundle) bundleParts(x.productId).then((parts) => { if (parts.some((pt) => !pt.included)) a.partsError = t('exchange.swap.partsPriced', { name: x.name }); a.parts = parts.map(({ sku, ...pt }) => pt); rerender(); })
          .catch((e) => { a.partsError = t('exchange.swap.partsUnread', { name: x.name, error: problem(e) }); rerender(); }); } }, t('exchange.swap.theReplacement')),
    // What moves with the items. Edit's "tax unchanged" shows only when the swap sends no tax line (sendsTax).
    money(d, p, raw, tx, b = EXCHANGE_PANELS.swap.request(p, d)) {
      const { l, dn, r } = swapOf(p, d), rows = moneyRows('edit', raw.preview, Number(d.order.GrandTotalAmount), { taxSent: sendsTax(b) });
      const v = (off, on) => ({ off: money(off), item: l?.name || '', on: money(on), name: p.f.add?.name || '' });
      const moves = (label, off, on) => (off < 0.005 && on < 0.005 ? [] : [[label, off < 0.005 ? t('exchange.swap.movesOn', v(off, on)) : on < 0.005 ? t('exchange.swap.movesOff', v(off, on)) : t('exchange.swap.moves', v(off, on))]]);
      return [...rows, ...moves(t('exchange.swap.discounts'), dn.disc, r?.disc ?? 0), ...moves(t('common.tax'), dn.tax, r?.tax ?? 0)];
    },
    result: (r, d) => h('div', h('p', t('exchange.swap.done', { no: d.order.OrderNumber })), rowsTable([[t('common.changeOrder'), r.changeOrderId || '—'], creditRow(r.credit, r.where), refundRow(r.refund, r.refund?.excessFundsAmount ?? null)].filter(Boolean)),
      payAfter(d)),
  },

  exchange: {
    scope: 'order', get label() { return t('exchange.label'); }, get verb() { return t('exchange.verb'); }, can: (d) => d.can.exchange,
    get why() { return t('exchange.why'); },
    get what() { return t('exchange.what'); },
    init: (d) => ({ reason: '', note: '', qty: {}, shipping: false, repl: [], chg: {}, pq: '', presults: null, pay: payForm(d) }),
    // The replacements as the store priced them are part of what's previewed, so changing one needs another preview. So are
    // the agent's changes over the store's prices (`changes`, exchange-figures.js changesOf) and what they add (`raise`): the
    // exchange is placed at the store's prices, and the changes go on the exchange order right after.
    request(p, d) {
      const out = goingOut(freshBreakdown(p), p.f), changes = changesOf(out);
      return { op: 'exchange.preview', orderSummaryId: d.order.Id, storeId: d.store?.id, accountId: d.order.AccountId, cartId: p.cart?.id || '', replacements: p.cart?.key || '', reason: p.f.reason, changeReason: changeReasonFor(d, p.f.reason),
        note: p.f.note.trim(), shippingReduction: p.f.shipping, lines: picksOf(d, p.f.qty, 'returnable'), // a bundle comes back whole
        ...(p.cart?.data && { cartTotal: cartTotal(p) }), // what the preview tells the customer they'd pay is checked against this at submit
        ...(changes.length && { changes, raise: out.raise }),
        ...(canPay(d) && p.f.pay && (owes(d, p) || p.f.pay.use?.startsWith('card:')) && { pay: { use: payRequest(p.f.pay, d, 0).use } }) };
    },
    missing(p, d, b) {
      const big = overUnits(d, p.f.qty, 'returnable', 'bundleKit.atMost.returned');
      if (big) return big;
      if (!b.lines.length) return t('exchange.chooseBack');
      if (!p.f.repl.length) return t('exchange.addReplacements');
      if (p.f.repl.some((x) => !(intOr(x.quantity, 0) >= 1))) return t('exchange.needQty');
      if (p.cart?.busy) return t('exchange.pricing');
      if (!p.cart?.data) return t('exchange.priceThem');
      if (p.cart.key !== cartKey(p.f)) return t('exchange.changed');
      if (!p.cart.done) return t('exchange.notFinished');
      if (p.cart.failed?.length) return t('exchange.wontSell', { n: p.cart.failed.length, errors: p.cart.failed.map((x) => x.error).join('; ') });
      if (p.cart.mismatch?.length) return t('exchange.mismatch', { items: p.cart.mismatch.map((x) => t('exchange.mismatchItem', { name: x.name, got: String(x.got), want: String(x.want) })).join('; ') });
      // What's typed over the store's prices: an amount, and never below the store's (lowering waits).
      const out = goingOut(freshBreakdown(p), p.f);
      for (const x of out.rows) {
        const c = p.f.chg?.[x.productId] || {};
        if (notAmount(c.price)) return t('exchange.needPriceOf', { name: x.name });
        if (notAmount(c.tax)) return t('exchange.needTaxOf', { name: x.name });
      }
      const low = lowered(out);
      if (low) return low.what === 'price' ? t('exchange.lowerPrice', { name: low.name, price: money(low.store) }) : t('exchange.lowerTax', { name: low.name, amount: money(low.store) });
      if (owes(d, p) && canPay(d)) { const m = payMissing(p.f.pay, d); if (m) return m; }
      return !p.f.reason ? t('exchange.chooseReturnReason') : null;
    },
    controls: (c, d, p) => [reasonPicker('reason', p.f.reason, d.returnReasons, t('exchange.returnReason'), (v) => { p.f.reason = v; }), check(t('exchange.refundDelivery'), p.f.shipping, (v) => { p.f.shipping = v; }),
      textField('note', p.f.note, t('exchange.noteOptional'), (v) => { p.f.note = v; }, { grow: true }),
      owes(d, p) && canPay(d) ? cardStep(c, d, p.f.pay) : null],
    // What comes back and what goes out, each in a card of its own (exchange-view.js). Coming back's total is Order
    // Management's while the preview is fresh: the frame (order.js) passes its answer, `raw`, only then.
    table: (d, p, tx, raw) => comingBackCard(d, p, raw?.preview ?? null),
    extras(d, p) {
      const f = p.f, c = p.cart, fresh = c?.data && c.key === cartKey(f);
      return h('div', { class: 'extras' },
        productResults(p, { search: (text) => productSearch(p, d, text), block: (x) => hitBlock({ store: d.store }, x), make: makeAt(d), add: (x) => { if (!f.repl.some((y) => y.productId === x.productId)) f.repl.push({ productId: x.productId, name: x.name, sku: x.sku, quantity: 1 }); return `rq:${x.productId}`; } }, d.store?.name ? t('exchange.replacementsFrom', { store: d.store.name }) : t('exchange.replacementsFromStore')),
        goingOutCard(d, p),
        f.repl.length ? h('div', { class: 'row' }, pricingButton({ key: 'priceRepl', busy: !!c?.busy, onclick: () => priceReplacements(d, p) }, fresh ? t('exchange.priceAgain') : t('exchange.priceInStore')),
          c?.busy ? null : c?.error ? h('span', { class: 'err-inline' }, c.error) : c?.id ? h('span', { class: 'muted small' }, t('exchange.cartDeleted')) : null) : null,
        f.repl.length && c?.busy ? pricingCard({ store: d.store?.name, at: c.step, steps: [['cart', t('exchange.priceStep')], ['price', t('panelKit.pricing.price')]] }) : null);
    },
    // What comes back is worth, what the replacements cost, what the agent's changes add and what they cost after them, then
    // what's left over, tax rounding (only with no changes: a raise is never "nothing owed") or what they'd owe.
    money(d, p, raw) {
      const { worth, cost, raise, after, diff } = sides(p, raw);
      return [[t('exchange.worth'), money(worth)], [t('exchange.cost'), money(cost)],
        ...(raise > 0 ? [[t('exchange.yourChanges'), [h('b', `+${money(raise)}`), h('div', { class: 'muted small' }, t('exchange.changesNote'))]], [t('exchange.costAfter'), money(after)]] : []),
        diff >= -0.005 ? [t('exchange.leftOver'), [h('b', { class: 'good' }, money(Math.max(0, diff))), diff > 0.005 ? h('span', { class: 'muted' }, t('exchange.refundedOnReceipt')) : null]]
          : !(raise > 0) && -diff <= ROUNDING + 0.005 ? [t('exchange.taxRounding'), h('span', t('exchange.roundingOver', { amount: money(-diff) }))]
          : [t('exchange.theyOwe'), h('b', { class: 'warn' }, money(-diff))]];
    },
    // Whatever stopped an exchange, its cart was dropped with what it made: the replacements are priced again from scratch. A
    // declined card keeps the cart for another card; its number and CVV go either way.
    afterError: (p, e) => { clearCard(p.f?.pay); p.preview = null; if (!e?.declined) p.cart = null; },
    // Where the money goes, once the agent's changes go on: what's left over, or what more they'd need (past tax rounding; past
    // a cent once the changes add something, as what they add isn't rounding). The money block shows these, and so does
    // Agentforce's approval card (moneyRowsFor in order.js).
    bal(d, p, raw) {
      const { raise, diff } = sides(p, raw);
      return { refundable: Math.max(0, diff), required: -diff > (raise > 0 ? 0.005 : ROUNDING + 0.005) ? -diff : 0, raise };
    },
    // What the exchange order is placed with: the replacements at the store's prices. This is what Order Management holds on
    // the card at placing, and all the card step asks before Submit (owes()).
    atPlacing: (d, p, raw) => { const diff = r2(returnValue(raw?.preview) - cartTotal(p)); return { required: -diff > ROUNDING + 0.005 ? -diff : 0 }; },
    // Replacements that cost more are paid for on a card; where the store can't take one and there's none on file, it stops
    // here: at the store's prices, or once the agent's changes leave something owed.
    block(d, p, raw) {
      const x = EXCHANGE_PANELS.exchange;
      if (canPay(d)) return null;
      if (x.atPlacing(d, p, raw).required > 0.005) return t('exchange.cantPay');
      const b = x.bal(d, p, raw);
      return b.raise > 0 && b.required > 0.005 ? t('exchange.cantPayRaise') : null;
    },
    // Right after it's placed: the agent's changes go on the exchange order (exchange-raise.js). With a raise that lands, the
    // rounding cents aren't taken off on their own: they're part of what the customer was told, and the raise's figure has
    // them. Only when it doesn't land does the rounding step run, and not after a raise with no answer, which may have landed.
    // Neither throws: the exchange stands whatever happens. The rounding step takes the exchange order as the raise read it.
    async after(r, d, b) {
      if (!b?.changes?.length) return takeOffRounding(r, d);
      const seen = {}, x = await raiseAfter(r, d, b, seen);
      return !x.raiseDone.ok && !x.raiseDone.unsure ? takeOffRounding(x, d, seen.order) : x;
    },
    result: (r, d) => h('div', h('p', t('exchange.placed')),
      rowsTable([[t('common.returnOrder'), r.returnOrderId ? h('a', { href: hashOf.record(d.order.AccountId, 'ReturnOrder', r.returnOrderId) }, t('exchange.openIt')) : '—'],
        creditRow(r.credit, r.where),
        [t('exchange.exchangeOrder'), r.exchangeOrderId ? h('a', { href: hashOf.order(d.order.AccountId, r.exchangeOrderId) }, r.exchangeOrderNumber ? t('exchange.orderNo', { no: r.exchangeOrderNumber }) : t('exchange.openIt')) : '—'],
        ...raiseRows(r, d),
        ...(r.returnOrderLive && !r.returnOrderLive.ok ? [[t('exchange.returnOrderStatus'), h('span', { class: 'err-inline' }, t('exchange.stillPending', { error: r.returnOrderLive.error }))]] : []),
        [t('exchange.stock'), r.reservation === 'FULL' ? t('exchange.held') : t('exchange.notHeld')],
        ...(r.paid ? [[t('common.payment'), t('pay.held', { amount: money(r.paid.amount), on: onText(r.paid.on) })]] : []),
        ...(r.roundingDone ? [[t('exchange.taxRounding'), r.roundingDone.ok ? t('exchange.roundingTaken', { amount: money(r.roundingDone.amount) })
          : h('span', { class: 'err-inline' }, t('exchange.roundingOwed', { amount: money(r.roundingDone.amount), error: r.roundingDone.error }))]] : [])].filter(Boolean)),
      // What the raise left owed, taken on a card now or later (exchange-raise.js raisePay): nothing without one.
      payAfter(d, raisePay(r, d))),
  },
};
