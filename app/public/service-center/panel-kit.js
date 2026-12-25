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
// What the order page's action panels share: the inputs (a number field and a select that drop the confirmation when they
// change), the store's cart while it prices, stock at a location, product search, and the panels' own estimates where Order
// Management has no preview. The panels themselves are change.js (Edit, Cancel, Adjust), returns.js, exchange.js,
// fulfillment.js and money.js.
import { S, hooks, h, j, act, money, num, r2, sleep, problem, authFail, unsure, FULL_APP, recLink, rerender, focusKey } from './ui.js';
import { keyOf, submitOf } from './submit-rule.js';
import { lineThumb, picture } from './order-view.js';
import { BUNDLE_WHY } from '../shared/data/om-bundles.js';
import { t, locale } from './i18n.js';

export const intOr = (v, d) => (v === '' || v == null || !Number.isFinite(Number(v)) ? d : Math.trunc(Number(v)));
export const numOr = (v, d) => (v === '' || v == null || !Number.isFinite(Number(v)) ? d : Number(v));
// Any change to an input drops the customer's agreement: the preview no longer matches what's typed. The open action is the order
// page's panel or a record page's (record-actions.js); these controls serve both.
export const unconfirm = () => { if (S.panel) S.panel.confirm = false; if (S.rec?.act) S.rec.act.confirm = false; };

// Preview and Submit, the same steps for the order page's panels (order.js) and a record page's actions (record-actions.js),
// under submit-rule.js. A preview drops the tick and keeps the inputs it was made for; `current()` says the action is still
// the open one when the answer comes, and `keep(r)` is what it keeps of the answer.
export async function runPreview(x, b, { current, keep = (r) => ({ raw: r }) }) {
  x.busy = 'preview'; x.error = null; x.confirm = false; rerender();
  try { const r = await act(b); if (current()) x.preview = { key: keyOf(b), ...keep(r) }; }
  catch (e) { x.error = problem(e); x.preview = null; }
  x.busy = false; rerender();
}
// The caller has checked canSubmit() and its own rules. `done(r)` takes the answer; `failed(e)` is the action's own clean-up;
// `reload()` reads the order or record again after a failure, and `unsureText` says so when Salesforce didn't answer.
export async function runSubmit(x, b, { done, failed = null, reload, unsureText }) {
  x.busy = 'submit'; x.error = null; rerender();
  const approvalToken = x.preview?.raw?.approvalToken;
  try { await done(await act({ ...submitOf(b), ...(approvalToken && { approvalToken }) })); }
  catch (e) {
    x.error = problem(e);
    failed?.(e);
    // With no answer (a timeout, a dropped connection) the change may still have gone through. Never offer the same submit
    // again: drop the preview and the confirmation, and read it again, so the next preview starts from what's there now.
    x.preview = null; x.confirm = false;
    if (unsure(e)) x.error = unsureText;
    if (!authFail(e)) await reload();
  }
  x.busy = false; rerender();
}

// A number field that writes to the form and drops the confirmation when it changes (the preview no longer matches). It's a
// text input with a numeric keypad: a number input reports "" for a half-typed "1." and the re-render would wipe it.
// A whole number gets − and + beside it (a stepper), from `min` up to `max` when the panel knows how many a line allows.
export function field({ key, value, step = '1', placeholder, label, set, min = 0, max = null }) {
  const input = h('input', { type: 'text', inputmode: step === '1' ? 'numeric' : 'decimal', autocomplete: 'off', class: 'num', value: String(value ?? ''), placeholder, 'aria-label': label, data: { key },
    oninput: (e) => { set(e.target.value.replace(step === '1' ? /[^\d]/g : /[^\d.]/g, '')); unconfirm(); rerender(); } });
  if (step !== '1') return input;
  const n = intOr(value, 0), to = (v) => () => { set(String(v)); unconfirm(); rerender(); };
  return h('span', { class: 'stepper' },
    h('button', { type: 'button', class: 'st-b', tabindex: '-1', 'aria-label': t('panelKit.oneFewer', { label }), disabled: n <= min, onclick: to(Math.max(min, n - 1)) }, '−'), input,
    h('button', { type: 'button', class: 'st-b', tabindex: '-1', 'aria-label': t('panelKit.oneMore', { label }), disabled: max != null && n >= max, onclick: to(max != null ? Math.min(max, n + 1) : n + 1) }, '+'));
}
// A product in a panel's table: its picture (the order page's, order-view.js), its name and a line under it. `x` is an order
// line, or a fulfillment or return order's line (found on the order by its orderItemSummaryId).
export function itemCell(x, sub = null, name = null) {
  const lines = S.order?.data?.lines || [], l = x?.productId ? x : lines.find((y) => y.id === (x?.orderItemSummaryId || x?.id)) || null;
  return h('td', h('div', { class: 'pline' }, lineThumb(l, x?.name), h('div', name || h('b', x?.name || t('common.item')), sub ? h('div', { class: 'muted small' }, sub) : null)));
}
export const select = (key, value, options, label, set) => h('select', { 'aria-label': label, data: { key }, onchange: (e) => { set(e.target.value); unconfirm(); rerender(); } },
  options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
// Keyed by its label, so the redraw after a change gives it focus back (keepFocus in ui.js).
export const check = (label, checked, set) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked, data: { key: `chk:${label}` }, onchange: (e) => { set(e.target.checked); unconfirm(); rerender(); } }), ` ${label}`);
export const textField = (key, value, label, set, { placeholder = '', grow = false, max = 255 } = {}) => h('label', { class: ['fld', grow && 'grow'] }, h('span', label),
  h('input', { type: 'text', maxlength: String(max), value: value ?? '', placeholder, data: { key }, oninput: (e) => { set(e.target.value); unconfirm(); rerender(); } }));
// The reasons an action offers (cancel, edit, adjust or return), from the order's change reasons (om-reads.js reasonsFor).
export const reasonsOf = (d, action) => d.reasonsFor?.[action] || d.reasons;
// A reason picker over one picklist: [value, label] pairs, starting with "Choose…".
export const reasonPicker = (key, value, values, label, set) => h('label', { class: 'fld' }, h('span', label), select(key, value, [['', t('panelKit.chooseReason')], ...values.map((r) => [r, r])], label, set));

// The store's cart while it prices: read again until its pricing finishes (or ten seconds pass).
export async function pollCart(id, op) {
  let c = null;
  for (let i = 0; i < 10; i++) {
    c = await j(`/api/cs/cart/${id}${op ? `?op=${op}` : ''}`);
    const st = c.pricing?.status;
    if (!op || !st || /complete|done|success|unknown/i.test(st)) return { cart: c, done: true };
    if (/error|fail|cancel/i.test(st)) throw new Error(c.pricing.error || t('panelKit.cantPriceCart'));
    await sleep(1000);
  }
  return { cart: c, done: false };
}

// ---------- the store's prices ----------
// The order as its store would price it today, with the quantities and added products asked for (Edit's and Swap's
// "Reprice through the cart"), with its promotions, and its tax where the store's cart has it. A Lightning store gets a copy
// of the order (orderToCartAction), brought to those quantities.
// Where the store won't copy it ("You can't buy for account …", as a demo org answers for a B2C Commerce store always, and for
// its Lightning stores too), or the copy isn't available (inside Salesforce: it has no Apex method), the cart is built from the lines, as New order builds one (`how` says which). Each order line and
// added product is paired with its cart item once, and a price is used only when that item holds the quantity asked for; the
// rest are listed in `mismatch` (a B2C Commerce basket can hold more than was added).
// qty: order line Id → quantity (a line not named keeps its own; 0 leaves it out). add: [{ productId, quantity }].
// step(key) says where it's got to, for pricingCard(): 'cart' (the copy, or the cart built from the lines), 'items' (the copy
// brought to the quantities and products asked for), 'price' (the store's pricing run).
// A bundle goes into the cart by its own product: the store adds its parts (under it, ParentCartItemId), which keep their own
// prices on the order. An order with a bundle is priced from its lines, never from a copy of the order.
const isPart = (l) => !!l.bundleId && l.bundleId !== l.id;
export function storePricingCurrency(currency) {
  if (currency == null) return null;
  if (new Intl.NumberFormat(locale(), { style: 'currency', currency }).resolvedOptions().maximumFractionDigits !== 2) {
    throw new Error(t('panelKit.repriceCurrencyPrecision', { currency }));
  }
  return currency;
}

export function checkStoreCartCurrency(currency, result) {
  const actual = result.cart?.CurrencyIsoCode ?? result.breakdown?.currency;
  if (currency && actual !== currency) throw new Error(t('panelKit.repriceCurrencyMismatch', { currency }));
}

export async function priceInStore(d, { qty = {}, add = [], old = null, step = () => {} } = {}) {
  const currencyIsoCode = storePricingCurrency(d.order.CurrencyIsoCode);
  const scope = { storeId: d.store?.id, accountId: d.order.AccountId, ...(currencyIsoCode && { currencyIsoCode }) };
  const want = quantitiesToPrice(d.lines, qty, add);
  if (old) await act({ op: 'cart.discard', ...scope, cartId: old }).catch(() => null);
  const { pair, pairs } = cartItemPairing();
  step('cart');
  const copy = await copyForPricing(d);
  const result = copy ? await repriceCopy(copy, d, want, add, scope, step, pair) : await priceFromLines(d, want, add, scope, step, pair);
  return { ...result, ...pricesFromCart(d, result.data, want, pairs), how: copy ? 'copy' : 'lines' };
}

const originalCartLines = (lines) => lines.filter((x) => x.qty > 0 && !isPart(x));

function quantitiesToPrice(lines, qty, add) {
  const want = {};
  for (const l of originalCartLines(lines)) {
    const q = qty[l.id] ?? l.qty;
    if (q > 0) want[l.id] = q;
  }
  for (const a of add) want[`new:${a.productId}`] = a.quantity;
  return want;
}

function cartItemPairing() {
  const pairs = {}, used = new Set();
  function pair(cart, key, productId) {
    const it = cart.items.find((i) => i.Product2Id === productId && !i.ParentCartItemId && !used.has(i.Id));
    if (!it) return it;
    used.add(it.Id);
    pairs[key] = it.Id;
    return it;
  }
  return { pair, pairs };
}

async function copyForPricing(d) {
  if (d.store?.type === 'B2CE' || d.bundles?.length) return null;
  try {
    return await act({ op: 'reprice.start', orderSummaryId: d.order.Id });
  } catch (e) {
    if (!/can.t buy for account|isn.t available inside Salesforce/i.test(e?.message || '')) throw e;
    return null;
  }
}

async function priceFromLines(d, want, add, scope, step, pair) {
  const byProduct = new Map();
  const addQuantity = (id, q) => byProduct.set(id, (byProduct.get(id) || 0) + q);
  for (const l of d.lines) if (want[l.id]) addQuantity(l.productId, want[l.id]);
  for (const a of add) addQuantity(a.productId, a.quantity);
  const r = await act({ op: 'cart.build', ...scope, lines: [...byProduct].map(([productId, quantity]) => ({ productId, quantity })) });
  const id = r.cartId;
  // Where the store's pricing run is unavailable, the cart stays untaxed and each changed line follows its own rate.
  step('price');
  const pr = await act({ op: 'cart.price', ...scope, cartId: id }).catch(() => ({}));
  const { cart, done } = await readOrderPricingCart(id, pr.pricingOp || null, scope);
  for (const l of d.lines) if (want[l.id]) pair(cart, l.id, l.productId);
  pairNewItems(cart, add, pair);
  return { id, data: cart, done, failed: r.failed || [], unadded: null };
}

function pairNewItems(cart, added, pair) {
  for (const a of added) pair(cart, `new:${a.productId}`, a.productId);
}

async function readOrderPricingCart(id, op, scope) {
  try {
    const result = await pollCart(id, op);
    checkStoreCartCurrency(scope.currencyIsoCode, result.cart);
    return result;
  } catch (error) {
    await act({ op: 'cart.discard', ...scope, cartId: id }).catch(() => null);
    throw error;
  }
}

async function repriceCopy(copy, d, want, add, scope, step, pair) {
  const id = copy.cartId, unadded = copy.unadded;
  const { cart, done } = await readOrderPricingCart(id, copy.pricingOp, scope);
  // The copy keeps unchanged items, including products the edit removes. A cart update can't set quantity to zero.
  const items = copyQuantityChanges(d.lines, cart, want, pair);
  if (!items.length && !add.length) return { id, data: cart, done, failed: [], unadded };
  step('items');
  const u = await act({ op: 'cart.update', ...scope, cartId: id, items, add });
  step('price');
  const priced = await readOrderPricingCart(id, u.pricingOp, scope);
  pairNewItems(priced.cart, add, pair);
  return { id, data: priced.cart, done: priced.done, failed: u.failed || [], unadded };
}

function copyQuantityChanges(lines, cart, want, pair) {
  const items = [];
  for (const l of originalCartLines(lines)) {
    const it = pair(cart, l.id, l.productId), quantity = want[l.id];
    if (it && quantity && Number(it.Quantity) !== quantity) items.push({ cartItemId: it.Id, quantity });
  }
  return items;
}

function pricesFromCart(d, cart, want, pairs) {
  // A store keeps one cart item per product, so more of a product already on the order (Edit's "Add more") comes back in the
  // line's item: one item holding everything asked for that product is shared out by quantity.
  // Each price: `unit` and `amount` after the store's promotions; `sales` and `subtotal` before them, and `promos`, each by
  // name, as positive amounts off (`off` in all). `tax` is the store's tax on the item (its CartTax rows, cartBreakdown), once
  // the cart is taxed at all (`taxed`): a Lightning store's cart may be taxed only at checkout, and then the store gave no tax
  // (null), not $0.
  const prices = {}, mismatch = [], productOf = (key) => (key.startsWith('new:') ? key.slice(4) : d.lines.find((l) => l.id === key)?.productId);
  const rows = new Map((cart.breakdown?.lines || []).map((x) => [x.id, x])), taxed = [...rows.values()].some((x) => x.tax?.length);
  const allocated = new Map();
  for (const [key, q] of Object.entries(want)) {
    const it = pricedCartItem(cart.items, key, want, pairs, productOf);
    if (!it) {
      mismatch.push(key);
      continue;
    }
    const before = allocated.get(it.Id) ?? 0;
    allocated.set(it.Id, before + q);
    prices[key] = cartPriceShare(it, rows.get(it.Id), taxed, before, q);
  }
  return { prices, mismatch, taxed };
}

function pricedCartItem(items, key, want, pairs, productOf) {
  const paired = items.find((i) => i.Id === pairs[key]);
  if (paired && Number(paired.Quantity) === want[key]) return paired;
  const product = productOf(key);
  const same = Object.keys(want).filter((k) => productOf(k) === product);
  if (same.length < 2) return null;
  const all = same.reduce((n, k) => n + want[k], 0);
  const matches = items.filter((i) => i.Product2Id === product && !i.ParentCartItemId);
  return matches.length === 1 && Number(matches[0].Quantity) === all ? matches[0] : null;
}

// Successive quantities partition the store's total without losing or duplicating its last cent.
export function priceShare(value, n, before, q) {
  const cents = Math.round(value * 100);
  return (Math.round(cents * (before + q) / n) - Math.round(cents * before / n)) / 100;
}

// Order Management takes cent-priced units and a separate adjustment. Rounding the unit up
// gives a nonnegative adjustment even when, for example, the store charges $10 for three.
export function storeLinePrice(amount, quantity) {
  const cents = Math.round(amount * 100);
  const unit = quantity > 0 ? Math.ceil(cents / quantity) : 0;
  return { unitPrice: unit / 100, lineAmount: unit * quantity / 100, rounding: (unit * quantity - cents) / 100 };
}

// The description identifies this adjustment across UI languages on a later reprice.
const roundingNote = 'om-service-center:store-price-rounding';
export const isStoreRounding = (a) => a.note === roundingNote;
export const storeRounding = (amount) => amount > 0 ? [{ name: t('editView.storeRounding'), note: roundingNote, amount }] : [];

function cartPriceShare(it, row, taxed, before, q) {
  const n = Number(it.Quantity), share = (value) => priceShare(value, n, before, q);
  const net = it.TotalPriceAfterAllAdjustments ?? it.TotalPrice ?? (it.UnitAdjustedPrice ?? it.SalesPrice ?? 0) * n;
  const gross = it.TotalPrice ?? (it.SalesPrice != null ? it.SalesPrice * n : net);
  // Allocate the discount too: independently rounding gross and net can turn a discount into a surcharge.
  const amount = share(net), discount = share(r2(gross) - r2(net)), subtotal = r2(amount + discount);
  const promos = [...(row?.promotions || []), ...(row?.orderShare || [])]
    .map((y) => ({ name: y.name, amount: share(-y.amount) })).filter((y) => y.amount >= 0.005);
  return { unit: storeLinePrice(amount, q).unitPrice, amount, list: it.ListPrice ?? null, sales: storeLinePrice(subtotal, q).unitPrice, subtotal, off: Math.max(0, discount),
    promos, item: it.Id, tax: taxed ? share((row?.tax || []).reduce((s, x) => s + (Number(x.amount) || 0), 0)) : null };
}
// While the store prices (Edit's and Swap's Reprice, Exchange's replacements): where it's got to, each step done, under way
// or still to come (priceInStore's `step`), with the prices waiting in the table where they'll go (pricingCell). `steps` are
// [key, label] in order; `at` the key under way. The card answers the button that started it, so it goes beside that.
export function pricingCard({ store, steps, at }) {
  const i = Math.max(0, steps.findIndex(([k]) => k === at));
  return h('div', { class: 'pricing', role: 'status' },
    h('p', { class: 'pricing-h' }, store ? t('panelKit.pricing.in', { store }) : t('panelKit.pricing.inStore')),
    h('p', { class: 'muted small' }, t('panelKit.pricing.wait')),
    h('ol', steps.map(([, label], n) => {
      const st = n < i ? 'done' : n === i ? 'now' : 'next';
      return h('li', { class: st === 'done' ? 'done' : null, 'aria-current': st === 'now' ? 'step' : null },
        h('span', { class: 'mk', 'aria-hidden': 'true' }, st === 'done' ? '✓' : st === 'now' ? h('span', { class: 'spin' }) : null), label);
    })));
}
export const pricingCell = () => h('span', { class: 'sk pricing-sk', 'aria-hidden': 'true' });
// The button that has the store price: while it does, it turns, says so, and a click does nothing, but it stays enabled, so
// the focus it had comes back after each redraw (keepFocus, by its key) instead of dropping to the page.
export const pricingButton = ({ key, busy, disabled = false, onclick }, label) => h('button', { class: busy ? 'busy' : null, data: { key },
  disabled: !busy && disabled, 'aria-disabled': busy ? 'true' : null, onclick: () => (busy ? null : onclick()) },
  busy ? [h('span', { class: 'spin', 'aria-hidden': 'true' }), t('panelKit.pricing.busy')] : label);

// ---------- the store's tax ----------
// A change order never works tax out again (docs/gotchas/order-management.md): a line's tax lines change only when the change
// order says so. When the store's cart priced an edit or a swap and taxed it, its tax goes on the order: each line's tax lines
// are brought to the store's tax for it, shared by their amounts (all of it on the first when they're all $0), and a line
// with none gets one. taxLinesTo(l, total) is that, as the change order's `taxes` (Update) and `newTaxes` (New) entries.
export function taxLinesTo(l, total, name = null) {
  const ls = l.taxLines || [], now = ls.reduce((s, x) => s + (x.amount || 0), 0);
  if (!ls.length) return total >= 0.005 ? { taxes: [], newTaxes: [{ lineId: l.id, ...(name && { name }), amount: r2(total) }] } : { taxes: [], newTaxes: [] };
  let left = r2(total);
  const amounts = ls.map((x, i) => { const a = i === ls.length - 1 ? left : now > 0.005 ? r2(total * (x.amount || 0) / now) : i === 0 ? r2(total) : 0; left = r2(left - a); return a; });
  return { taxes: ls.map((x, i) => ({ id: x.id, amount: amounts[i] })).filter((x, i) => Math.abs(x.amount - (ls[i].amount || 0)) >= 0.005), newTaxes: [] };
}
// The sum of one tax line's or a list's amounts (a new line's tax is either).
export const taxSum = (tax) => r2([].concat(tax || []).reduce((s, x) => s + (Number(x?.amount) || 0), 0));
// Whether a change order's request changes tax lines (or adds a new line with its tax): its preview then can't say tax is unchanged.
export const sendsTax = (b) => !!(b?.taxes?.length || b?.newTaxes?.length || [].concat(b?.add || []).some((a) => a?.tax));
// The name a new tax line takes: the one the order's tax lines share most, else none (the gate names it Tax).
export function taxNameOf(d) {
  const n = new Map();
  for (const l of [...d.lines, ...(d.charges || [])]) for (const x of l.taxLines || []) if (x.name) n.set(x.name, (n.get(x.name) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
// What the store's tax note says under a priced edit: the store's tax against what the order has for the same lines, or that
// the store's cart wasn't taxed (each changed line's tax then follows its own rate).
export function storeTaxNote(cart, now, next) {
  if (!cart?.prices || cart.busy || cart.error) return null;
  if (!cart.taxed) return t('panelKit.storeTax.none');
  return Math.abs(next - now) < 0.005 ? t('panelKit.storeTax.same', { amount: money(next) }) : t('panelKit.storeTax.changed', { amount: money(next), was: money(now) });
}
// The temporary carts are the store's, not the customer's. A ship-to's checkout (ship-checkout.js) holds its cart in the panel
// while it's out (`p.carts`) and drops it as soon as it's read; dropping deletes it (best effort). `d` is the order, or the
// checkout's { storeId, accountId }. The answer is a promise that never fails, settled once the store has answered the delete;
// until then it's in `p.dropping`, so the panel's next cart waits for it (one cart at a time per customer).
export function holdCart(p, id) { if (p && id) (p.carts ||= new Set()).add(id); }
export function dropCart(p, d, id) {
  if (!id || !d) return Promise.resolve(null);
  p?.carts?.delete(id);
  const done = act({ op: 'cart.discard', storeId: d.store?.id ?? d.storeId, accountId: d.order?.AccountId ?? d.accountId, cartId: id })
    .then(() => null, () => null).finally(() => p?.dropping?.delete(done));
  if (p) (p.dropping ||= new Set()).add(done);
  return done;
}
// When the agent is done with the open panel's carts (it closes, is filled in again, submits, or its pricing changes): nothing
// more is asked (`p.askTimer`, `p.askAgain`), every cart it holds is deleted, and so is its price cart (`p.cart`), unless that
// one was deleted once read (`gone`). Edit's new ship-tos' asks in progress stop at their next step (`p.shipRun`), and while
// the panel stays open its next draw asks the store about them again (`p.asked`: ship-tos.js askShips).
export function discardCart(p = S.panel, d = S.order?.data) {
  if (!p) return;
  if (p.askTimer) { clearTimeout(p.askTimer); p.askTimer = null; }
  if (p.askAgain) p.askAgain = null;
  if (p.shipRun) p.shipRun = null;
  if (p.asked != null) p.asked = null;
  if (!d?.store) return;
  const out = new Set(p.carts || []);
  if (p.cart?.id && !p.cart.gone) out.add(p.cart.id);
  for (const id of out) dropCart(p, d, id);
  if (p.cart?.id) p.cart = null;
}

// ---------- where a fulfillment order comes from ----------
// The location picker, with each line's stock from Omnichannel Inventory (read-only). The panel's form keeps the pick in
// f.locationId. Stock is read for every location at once (one call per set of SKUs), so the agent can compare them in
// stockGrid() before picking, and picking one reads nothing more. Where items can go from different places (Fulfil, Move),
// an item's own pick is f.locs[its key]; without one it goes from f.locationId ("Same as above").
export function locationOf(d, id) { return (d.locations || []).find((l) => l.id === id) || null; }
const locName = (l) => `${l.name}${l.type ? ` (${l.type})` : ''}`;
export function locationPicker(d, p, { exclude = null, label = t('panelKit.shipFrom') } = {}) {
  const f = p.f, list = (d.locations || []).filter((l) => l.id !== exclude);
  if (!list.length) return h('p', { class: 'muted small' }, t('panelKit.noLocation'));
  return h('label', { class: 'fld' }, h('span', label), select('loc', f.locationId || '', [['', t('panelKit.chooseLocation')], ...list.map((l) => [l.id, locName(l)])], label, (v) => { f.locationId = v; loadStock(d, p); }));
}
// Where one item goes: its own pick, else the panel's.
export const placeOf = (p, key) => p.f.locs?.[key] || p.f.locationId || '';
// What a request's line carries for it: the location and its fulfillment type.
export const placed = (d, p, key) => { const id = placeOf(p, key); return { locationId: id, locationType: locationOf(d, id)?.foType || '' }; };
// One item's own location, in its row.
export function itemLocation(d, p, key, { exclude = null, label }) {
  const f = p.f, list = (d.locations || []).filter((l) => l.id !== exclude);
  return select(`loc:${key}`, f.locs?.[key] || '', [['', t('panelKit.sameAsAbove')], ...list.map((l) => [l.id, locName(l)])], label, (v) => {
    const { [key]: _, ...rest } = f.locs || {};
    f.locs = v ? { ...rest, [key]: v } : rest; });
}
export function loadStock(d, p) {
  const locs = (d.locations || []).map((l) => l.id).slice(0, 100), skus = [...new Set(d.lines.map((l) => l.sku).filter(Boolean))], key = `${locs.join(',')}|${skus.join(',')}`;
  if (!locs.length || !d.store?.id || !skus.length) { p.stock = null; return; }
  if (p.stock?.key === key) return;
  p.stock = { key, busy: true };
  j(`/api/cs/availability?${new URLSearchParams({ store: d.store.id, skus: skus.join(','), locations: locs.join(',') })}`)
    .then((r) => { if (p.stock?.key === key) p.stock = { key, ...r }; }).catch((e) => { if (p.stock?.key === key) p.stock = { key, error: problem(e) }; }).finally(rerender);
}
// The stock read, or a phrase saying why there's none yet (null when there's nothing to say).
function stockNote(s) {
  if (s.busy) return h('span', { class: 'muted small' }, t('panelKit.checkingStock'));
  // Inside Salesforce the stock lookup (Omnichannel Inventory's Connect API) can't run: the full app shows it.
  if (s.error && hooks.inOrg) return h('a', { class: 'muted small', href: FULL_APP + location.hash, target: '_blank', rel: 'noopener' }, t('panelKit.stockInFullApp'));
  if (s.error || s.available === false) return h('span', { class: 'muted small' }, s.error || s.note || t('panelKit.stockUnknown'));
  return null;
}
const stockAt = (p, locId) => p.stock?.byLocation?.[locId] || null;
// One line's stock at a location (the chosen one unless given), as a short phrase (or null when there's nothing to say yet).
export function stockText(p, l, want = 0, locId = p.f.locationId) {
  const s = p.stock;
  if (!s || !locId) return null;
  const note = stockNote(s);
  if (note) return note;
  const x = stockAt(p, locId)?.[l.sku];
  if (!x?.known) return h('span', { class: 'muted small' }, s.unknown?.includes(locId) ? t('panelKit.unknownLocation') : t('panelKit.notStocked'));
  return h('span', { class: x.qty >= Math.max(want, 1) ? 'good small' : 'warn small' }, t('panelKit.availableThere', { qty: x.qty }));
}
// Stock at every location, one row each and a column per product, so the agent can see where the items are before choosing.
// wants: [[order line, quantity, where it goes]]; a cell is good when it covers its quantity. A location says what it's short
// of, by name. "Choose" sends everything from that location (an item's own pick goes).
export function stockGrid(d, p, wants, { exclude = null } = {}) {
  const s = p.stock, lines = wants.filter(([l]) => l?.sku);
  if (!s || !lines.length) return null;
  const note = stockNote(s);
  if (note) return h('p', { class: 'small' }, note);
  const has = (locId, l, q) => { const x = stockAt(p, locId)?.[l.sku]; return x?.known && x.qty >= Math.max(q, 1); };
  const lacks = (locId) => [...new Set(lines.filter(([l, q]) => !has(locId, l, q)).map(([l]) => l.name))];
  const locs = (d.locations || []).filter((l) => l.id !== exclude).map((l) => ({ ...l, short: lacks(l.id), here: lines.filter((w) => (w[2] ?? p.f.locationId) === l.id).length }))
    .sort((a, b) => a.short.length - b.short.length || a.name.localeCompare(b.name));
  if (!locs.length) return null;
  const cell = (locId, l, q) => { const x = stockAt(p, locId)?.[l.sku];
    return h('td', { class: 'r' }, x?.known ? h('span', { class: x.qty >= Math.max(q, 1) ? 'good' : 'warn' }, num(x.qty)) : h('span', { class: 'muted' }, '—')); };
  const pick = (loc) => () => { p.f.locationId = loc.id; if (p.f.locs) p.f.locs = {}; unconfirm(); rerender(); };
  return h('div', { class: 'card tablecard stockgrid' }, h('table', { class: 'lines' },
    h('caption', { class: 'muted small' }, s.dimension === 'availableToFulfill' ? t('panelKit.stockGrid.fulfill') : t('panelKit.stockGrid.order')),
    h('thead', h('tr', h('th', t('panelKit.location')), lines.map(([l]) => h('th', { class: 'r', title: l.name }, l.name)), h('th', t('panelKit.hasEverything')), h('th', ''))),
    h('tbody', locs.map((loc) => h('tr', { class: loc.here ? 'picked' : null },
      h('td', loc.name, loc.type ? h('span', { class: 'muted small' }, ` ${loc.type}`) : null), lines.map(([l, q]) => cell(loc.id, l, q)),
      h('td', s.unknown?.includes(loc.id) ? h('span', { class: 'muted small' }, t('panelKit.notInOci')) : !loc.short.length ? h('span', { class: 'good' }, t('common.yes'))
        : h('span', { class: 'warn' }, loc.short.length > 3 ? t('panelKit.short', { n: loc.short.length }) : t('panelKit.shortOf', { names: loc.short.join(', ') }))),
      // A button either way (keyed, so focus stays on it when the grid redraws): "Chosen" once everything goes from there.
      h('td', loc.here && loc.here < lines.length ? h('span', { class: 'muted small' }, t('panelKit.chosenFor', { n: loc.here }), ' ') : null,
        h('button', { class: 'ghost', data: { key: `grid:${loc.id}` }, onclick: pick(loc) }, loc.here === lines.length ? t('panelKit.chosen') : t('panelKit.choose'))))))));
}

// What each item's location can't cover, as a row for a panel's "What happens" (null while there's nothing to say). Order
// Management makes the fulfillment order either way; the location just can't ship it until stock arrives.
// picks: [[order line Id, quantity, where it goes (the chosen location unless given)]].
export function stockRow(p, d, picks) {
  const s = p.stock;
  if (!s?.byLocation || s.busy || s.error || s.available === false) return null;
  const short = picks.map(([id, q, loc]) => [d.lines.find((l) => l.id === id), q, stockAt(p, loc || p.f.locationId)])
    .filter(([l, q, at]) => at && l?.sku && q > 0 && !(at[l.sku]?.known && at[l.sku].qty >= q));
  return short.length ? [t('panelKit.stock'), h('span', { class: 'warn' }, t('panelKit.notEnough', { names: short.map(([l]) => l.name).join(', ') }))] : null;
}

// ---------- the panels' own estimates ----------
// What returning or cancelling some of a line gives back, from the line's own amounts: its share of the line after
// adjustments, and of its tax. Order Management's preview, where there is one, is the real number.
export function estimate(d, picks) {
  let amount = 0, tax = 0;
  for (const [lineId, q] of picks) {
    const l = d.lines.find((x) => x.id === lineId);
    if (!l || !q || !l.qty) continue;
    amount += ((l.adjusted ?? l.lineAmount ?? 0) / l.qty) * q;
    tax += ((l.tax ?? 0) / l.qty) * q;
  }
  return { amount: r2(amount), tax: r2(tax), total: r2(amount + tax) };
}
export const estimateRows = (e, what = t('panelKit.refundToCustomer')) => [[what, [h('b', { class: 'good' }, money(e.total)), e.tax >= 0.005 ? h('span', { class: 'muted' }, t('panelKit.inclTax', { tax: money(e.tax) })) : null]]];

// ---------- stock beside a product ----------
// Omnichannel Inventory for the products on screen (csAvailability in om-core-commerce.js): the store's inventory source, else
// its delivery setup's location group, or (New order) the group the agent picks. Each SKU is asked once per group, and while
// it's being asked it isn't asked again; `still()` says whether the screen still wants the answer.
export const newStock = (groupId = null, groups = []) => ({ groupId, at: null, groups, dimension: null, bySku: {}, note: null, seq: 0 });
export const skusOf = (xs) => xs.flatMap((x) => [x.sku || x.code, ...(x.variants || []).map((v) => v.sku), ...(x.parts || []).map((p) => p.sku)]);
export async function askStock(st, store, skus, still) {
  const want = [...new Set(skus.filter(Boolean))].filter((k) => !(k in st.bySku));
  if (!want.length && st.at) return;
  const mine = ++st.seq;
  for (const k of want) st.bySku[k] = null; // asked
  try {
    const r = await j(`/api/cs/availability?${new URLSearchParams({ store, skus: want.join(','), ...(st.groupId && { group: st.groupId }) })}`);
    if (!still() || mine < st.seq - 5) { for (const k of want) if (st.bySku[k] === null) delete st.bySku[k]; return; } // too late: ask again next time
    Object.assign(st, { at: r.at, groups: r.groups || [], dimension: r.dimension, note: r.available === false || !r.at ? r.note : null });
    Object.assign(st.bySku, r.bySku || {});
  } catch (e) { for (const k of want) delete st.bySku[k]; if (still()) st.note = t('panelKit.stock.unavailable', { error: e.message }); }
  rerender();
}
// A bundle is as available as its scarcest part: each part's stock over how many come in one.
function kitStock(st, l) {
  const xs = (l.parts || []).map((p) => ({ x: p.sku && st.bySku[p.sku], per: p.quantity || 1 }));
  if (!xs.length || xs.some(({ x }) => !x)) return null;
  if (xs.some(({ x }) => !x.known)) return { known: false };
  return { known: true, qty: Math.min(...xs.map(({ x, per }) => Math.floor(x.qty / per))), next: null };
}
// What a product's stock says, or null while it's unknown: `want` is how many the line asks for.
export function stockBadge(st, sku, want, l = null) {
  const x = l?.parts?.length ? kitStock(st, l) : sku && st.bySku[sku];
  if (!x) return null;
  if (!x.known) return h('span', { class: 'stock unstocked' }, t('panelKit.stock.notStockedIn', { where: st.at?.name || t('panelKit.stock.thisLocation') }));
  const due = x.next ? { more: x.next.qty, date: new Date(x.next.date).toLocaleDateString(locale(), { month: 'short', day: 'numeric' }) } : null;
  if (x.qty <= 0) return h('span', { class: 'stock out' }, due ? t('panelKit.stock.outOfStockDue', due) : t('panelKit.stock.outOfStock'));
  if (want && want > x.qty) return h('span', { class: 'stock low' }, due ? t('panelKit.stock.onlyAvailableDue', { qty: x.qty, ...due }) : t('panelKit.stock.onlyAvailable', { qty: x.qty }));
  return h('span', { class: ['stock', x.qty < 10 ? 'low' : 'ok'] }, t(st.dimension === 'availableToFulfill' ? 'panelKit.stock.readyToShip' : 'panelKit.stock.available', { qty: x.qty }));
}

// ---------- product search ----------
// Order Management's product search in the order's store (its SalesStoreId), as the order's customer: the search Order on
// Behalf Of's product picker makes (csProducts in om-core-commerce.js), with the customer's prices and a variation family as
// one product with options. Edit's added products, Swap's replacement and Exchange's replacements all come from it. Only an
// order without a web store searches its own price book. `pnote` says when the store's catalog stood in for the search.
const inStore = (d) => (d.store?.id && d.store.type && d.order.AccountId ? { store: d.store.id, account: d.order.AccountId } : null);
let pqTimer = null;
export function productSearch(p, d, text) {
  p.f.pq = text; clearTimeout(pqTimer);
  if (text.trim().length < 2) { p.f.presults = null; p.f.pnote = null; return rerender(); }
  pqTimer = setTimeout(async () => {
    const where = inStore(d) || (d.order.Pricebook2Id ? { pricebook: d.order.Pricebook2Id } : {});
    try {
      const r = await j(`/api/cs/products?${new URLSearchParams({ q: text.trim(), ...where })}`);
      if (S.panel !== p || p.f.pq !== text) return;
      p.f.presults = r.list; p.f.pnote = r.note || null; rerender();
      // Stock follows the results, from the store searched; a price-book search has no store to ask.
      const skus = skusOf(r.list || []).filter(Boolean);
      if (where.store && skus.length) { const st = (p.f.stock ||= newStock()); askStock(st, where.store, skus, () => S.panel === p && p.f.stock === st); }
    }
    catch (e) { if (S.panel === p) { p.f.presults = []; p.error = problem(e); rerender(); } }
  }, 250);
}
// Why a search hit can't be added: the store won't sell it to the customer, or Salesforce has no product for it to put in a
// cart. A bundle (or a set) Order on Behalf Of can't sell here says why (om-core-commerce.js markBundles); in a B2C Commerce
// store none can, whatever the search said (the store's type may not have been readable there).
export const whyNot = (x, s) => (x.error ? t('oobo.notSold', { error: x.error }) : x.bundle && s?.type === 'B2CE' ? BUNDLE_WHY.b2ce : x.bundle && x.bundle !== 'ok' ? x.why : x.productId ? null
  : t(s?.type === 'B2CE' ? 'oobo.noProductB2ce' : 'oobo.noProduct'));
// A B2C Commerce product Salesforce has no product for (whyNot's noProductB2ce) shows in a search as any other product, with
// its stock and price, and a click makes its products in the background and adds it (makeProducts): `s` is the store searched.
// Only where nothing can make them does it say why it can't be added.
export const makeable = (x, s) => s?.type === 'B2CE' && !x.productId && !x.error && !x.bundle && typeof x.sku === 'string' && !!x.sku;
// Where a search hit's products are made: the order's store and customer, in a B2C Commerce store (productResults' `make`).
export const makeAt = (d) => (d?.store?.type === 'B2CE' && inStore(d) ? { store: d.store, at: inStore(d) } : null);
// The click: product.create makes a Salesforce product for each SKU of the hit's family that has none (om-actions.js), and
// the hit takes their Ids, its own and each variant's. A family starts at a variant it can be ordered as, at that variant's
// price. `add(y)` then adds it as any other hit, while `still()`. `x.making` keeps a second click from sending it again, and
// `x.makeError` says why it didn't work.
export async function makeProducts(x, at, still, add) {
  if (x.making) return;
  x.making = true; x.makeError = null; rerender();
  try {
    const r = await act({ op: 'product.create', store: at.store, account: at.account, sku: x.sku, confirm: true });
    const ids = new Map(Object.entries(r.existing || {}).map(([k, v]) => [k.toLowerCase(), v]));
    for (const c of r.created || []) if (c.productId) ids.set(c.sku.toLowerCase(), c.productId);
    const idOf = (sku) => (sku ? ids.get(sku.toLowerCase()) || null : null);
    const variants = (x.variants || []).map((v) => ({ ...v, productId: v.productId || idOf(v.sku) }));
    const orderable = (v) => Object.entries(v.values || {}).every(([k, val]) => x.options?.find((o) => o.name === k)?.values.find((z) => z.value === val)?.orderable !== false);
    const v = variants.length ? variants.find((y) => y.sku === x.sku && y.productId && orderable(y)) || variants.find((y) => y.productId && orderable(y)) || variants.find((y) => y.productId) : null;
    const y = { ...x, variants, productId: variants.length ? v?.productId ?? null : idOf(x.sku), making: false, makeError: null,
      ...(v && { sku: v.sku, price: v.price ?? x.price, listPrice: v.listPrice ?? null }) };
    if (!y.productId) throw new Error(t('panelKit.madeNone'));
    if (still()) add(y);
  } catch (e) { x.makeError = problem(e); }
  finally { x.making = false; if (still()) rerender(); }
}
// What a hit whose products are being made says under its name in place of its stock: that it's being added, or why it
// couldn't be. Null otherwise.
export const makeNote = (x) => (x.making ? h('span', { class: 'muted small', role: 'status' }, t('panelKit.adding'))
  : x.makeError ? h('span', { class: 'err-inline small', role: 'alert' }, t('panelKit.cantAdd', { error: x.makeError })) : null);
// A variation's price, or the range of its options' prices: those it can be ordered as, when it can be ordered as any.
export function priceRange(x) {
  const vs = x.variants || [], had = vs.filter((v) => v.productId);
  const ps = (had.length ? had : vs).map((v) => v.price).filter((p) => p > 0), lo = Math.min(...ps), hi = Math.max(...ps);
  return ps.length > 1 && lo !== hi ? `${money(lo)}–${money(hi)}` : money(x.price);
}
// The variant another option leads to: the one with the line's other values, else any with that value. Only a variant
// Salesforce has a product for: a cart takes products by their Salesforce Id, and B2C Commerce sells variants it has none for.
export function optionVariant(l, name, value) {
  const want = { ...l.values, [name]: value }, had = l.variants.filter((v) => v.productId);
  return had.find((v) => Object.entries(want).every(([k, x]) => v.values[k] === x)) || had.find((v) => v.values[name] === value) || null;
}
// A variation's options on its line, one dropdown each (Order on Behalf Of's variant change): `pick(name, value)` makes the line
// another variant. An option it can't be ordered as can't be chosen. `key` keeps focus on the dropdown as the page redraws.
export function optionSelects(l, pick, key = null) {
  if (!l.options?.length || !(l.variants?.length > 1)) return null;
  return h('div', { class: 'opts' }, l.options.map((a) => h('label', { class: 'opt' }, h('span', { class: 'muted small' }, a.name),
    h('select', { 'aria-label': t('oobo.optionOf', { name: a.name, line: l.name }), ...(key && { data: { key: `${key}:${a.name}` } }), onchange: (e) => pick(a.name, e.target.value) },
      a.values.map((v) => h('option', { value: v.value, selected: l.values[a.name] === v.value, disabled: !v.orderable || !optionVariant(l, a.name, v.value) }, v.label))))));
}
// A hit Edit or Swap adds, as a variation: its family's name, options and variants, and the values of the variant it is. Null
// for a product that isn't one. The search names a family by whichever of its products it found, so a variant's own name (the
// one its order line takes) comes from its details: nameVariant.
export function variationOf(x) {
  if (!x.variants?.length) return null;
  return { family: x.parentName || x.name, options: x.options || [], variants: x.variants, values: x.variants.find((v) => v.productId === x.productId)?.values || {} };
}
let named = 0;
// The variant's own name from Order Management's details for the store and customer, as Order on Behalf Of reads them.
// `naming` is set until they answer; when they can't be read, the family's name with its option values stands in.
export function nameVariant(d, a) {
  if (!a.variants) return;
  const at = inStore(d), ask = ++named, id = a.productId;
  const fallback = () => [a.family, ...a.options.map((o) => o.values.find((v) => v.value === a.values[o.name])?.label ?? a.values[o.name])].filter(Boolean).join(', ');
  a.naming = ask;
  (at ? j(`/api/cs/product/${encodeURIComponent(id)}?${new URLSearchParams(at)}`).then((r) => r?.name || null) : Promise.resolve(null)).catch(() => null)
    .then((name) => { if (a.naming !== ask || a.productId !== id) return; a.naming = null; a.name = name || fallback(); unconfirm(); rerender(); });
}
// Another option of a variation picked in Edit or Swap: the line becomes that variant (its product, SKU and store price), and
// takes its name. Returns the variant, or null when nothing changed.
export function pickVariant(d, a, name, value) {
  const v = optionVariant(a, name, value);
  if (!v || v.productId === a.productId) return null;
  Object.assign(a, { productId: v.productId, sku: v.sku, values: v.values });
  nameVariant(d, a);
  return v;
}
// What a hit says under its name: its SKU, and a variation's options with their values.
export const hitFacts = (x) => [x.sku || x.code, ...(x.variants?.length > 1 ? x.options || [] : []).map((a) => t('oobo.optionValues', { name: a.name, values: a.values.map((v) => v.label).join(', ') }))].filter(Boolean).join('. ');
// Why a hit can't be added to this order (whyNot, then bundleBlock), or null. `d` may be just `{ store }` (a cart's).
export const hitBlock = (d, x) => whyNot(x, d?.store) || bundleBlock(d, x);
// Why a search hit that's a bundle (or a set) can't be added here, or null: the hit's own reason (configurable, a set, a B2C
// Commerce store's), else the order's (`d`, when there is one): its store is a B2C Commerce one, or its org is before API 68.
export function bundleBlock(d, x) {
  if (!x?.bundle) return null;
  if (x.bundle !== 'ok') return x.why || t('panelKit.cantOrder');
  if (d?.store?.type === 'B2CE') return BUNDLE_WHY.b2ce;
  if (d && d.addBundle === false) return BUNDLE_WHY.api;
  return null;
}
// A bundle product's parts, as a change order adds them (/api/cs/bundle, its catalog components): read once a visit.
const PARTS = new Map();
export function bundleParts(productId) {
  if (!PARTS.has(productId)) PARTS.set(productId, j(`/api/cs/bundle/${productId}`).then((r) => r.parts || []).catch((e) => { PARTS.delete(productId); throw e; }));
  return PARTS.get(productId);
}
// The search box and its hits as New order shows them: picture, the family's name, SKU and options, the customer's price (a
// range for a family) with the list price struck through. `pick.block(x)` says why a hit can't be picked (hitBlock); it's
// shown, greyed, with the reason. With `pick.make` (makeAt), a B2C Commerce product Salesforce has no product for is shown as
// any other, and a click makes its products and adds it (makeable, makeProducts).
// An added hit is gone from the page, so focus goes on to the field `pick.add(x)` returns the data-key of (the quantity of the
// row it's on), else back to the search. Each hit is keyed, so a redraw while it has focus gives it back; while its products
// are made it does nothing but stays enabled, as pricingButton does, so it keeps focus.
export function productResults(p, pick, label = t('panelKit.addProduct')) {
  const f = p.f, done = (x) => { const next = pick.add(x); f.pq = ''; f.presults = null; unconfirm(); rerender(); focusKey(next, 'pq'); };
  return h('div', { class: 'addline' },
    h('label', { class: 'fld grow' }, h('span', label), h('input', { type: 'search', placeholder: t('panelKit.searchPlaceholder'), value: f.pq || '', data: { key: 'pq' }, autocomplete: 'off', oninput: (e) => pick.search(e.target.value) })),
    f.presults ? h('ul', { class: 'presults', role: 'listbox', 'aria-label': label }, f.presults.length ? f.presults.map((x, i) => { const no = pick.block?.(x) || null, mk = !!no && !!pick.make && makeable(x, pick.make.store), shut = !!no && !mk;
      return h('li', h('button', { class: ['presult', shut && 'unsold'], data: { key: `hit:${x.productId || x.sku || i}` }, disabled: shut, 'aria-disabled': x.making ? 'true' : null, 'aria-busy': x.making ? 'true' : null,
        onclick: () => { if (mk) return makeProducts(x, pick.make.at, () => S.panel === p, done); if (no) return; done(x); } },
        picture(x.image), h('span', { class: 'pr-main' }, h('b', x.parentName || x.name), h('span', { class: 'muted small' }, hitFacts(x)),
          makeNote(x) || (shut ? h('span', { class: 'err-inline small' }, no) : f.stock ? stockBadge(f.stock, x.sku, null, x.bundle === 'ok' ? x : null) : null)),
        h('span', { class: 'price' }, shut ? '' : priceRange(x), !shut && x.listPrice > x.price ? h('s', { class: 'muted small' }, money(x.listPrice)) : null))); })
      : h('li', { class: 'muted' }, t('panelKit.noMatch'))) : null,
    f.pnote ? h('p', { class: 'muted small' }, f.pnote) : null,
    f.presults?.length && f.stock?.note ? h('p', { class: 'muted small' }, f.stock.note) : null);
}

// ---------- results ----------
// `amount` is what was refunded (money.js refundedAmount leaves the store credit out); without one, the row says only that it started.
export const refundRow = (r, amount = null) => (r ? [t('common.refund'), r.started ? h('span', { class: 'good' }, amount > 0.005 ? t('panelKit.refundStartedAmount', { amount: money(amount) }) : t('panelKit.refundStarted'))
  : h('span', { class: 'err-inline' }, t('panelKit.refundFailed', { error: r.error, next: refundNext(r) }))] : null);
// What to do about a refund that didn't start, by what it was for: Finish a refund finishes a credit memo, and only that; excess
// funds (or a change that made no memo) are refunded from the order in Salesforce.
export function refundNext(r) {
  const memo = !!r?.creditMemoId, excess = Number(r?.excessFundsAmount) > 0;
  if (memo && excess) return t('panelKit.next.both');
  return memo ? t('panelKit.next.memo') : t('panelKit.next.order');
}
// What went on the customer's account as store credit, or why it didn't: a credit that failed must be seen. `where` is what
// was submitted (its credit type). Each payment credit made opens on its own page.
export function creditRow(c, where = null) {
  if (!c) return null;
  const type = where?.credits?.[0]?.creditType;
  const said = c.amount != null ? (type ? t('panelKit.credit.amountType', { amount: money(c.amount), type }) : t('panelKit.credit.amount', { amount: money(c.amount) }))
    : type ? t('panelKit.credit.madeType', { type }) : t('panelKit.credit.made');
  return [t('panelKit.credit.label'), c.started ? h('span', h('span', { class: 'good' }, said),
    (c.paymentCreditIds || []).map((id) => [' · ', recLink('PaymentCredit', id, t('panelKit.credit.link'))]))
    : h('span', { class: 'err-inline' }, t('panelKit.credit.failed', { error: c.error }))];
}
export const memoRow = (m) => (m ? [t('common.creditMemo'), m.id || h('span', { class: 'err-inline' }, t('panelKit.memoFailed', { error: m.error }))] : null);
