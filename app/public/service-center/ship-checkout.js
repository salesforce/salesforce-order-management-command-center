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
// The store's checkout for one ship-to: what the store says about one address and one set of products (its delivery methods
// with their fees, the tax on each product and on the charge, and when each method arrives). Commerce works tax and shipping
// out only in a checkout, so askShip() makes one temporary cart in the store (built and priced, unless the caller gives one),
// checks it out at the address, reads the cart again for its line-by-line breakdown, asks for the estimates by cart (no
// address goes in a URL), and deletes the cart whatever happened. Nothing is paid or placed: checkout.pay and checkout.place
// are New order's, never here. One cart at a time per panel: a B2C Commerce basket is one per customer, and two carts open at
// once for the same customer can merge (docs/gotchas/commerce.md), so askLater() runs one ask at a time, an ask answers only
// once its cart's delete has, and a cart is built only once the panel's earlier ones are deleted.
// New order (oobo.js) shares the checkout's steps: untilReady(), settled() and keptMethod(), and the contact it sends (contactOf).
import { S, act, j, sleep, problem, rerender } from './ui.js';
import { pollCart, holdCart, dropCart, storePricingCurrency, checkStoreCartCurrency } from './panel-kit.js';
import { storeRates } from './edit-tax.js';
import { t } from './i18n.js';

// How long after the last change the store is asked again.
export const SHIP_WAIT = 800;
// The longest askLater() waits, whatever it's asked to: tests shorten it (shipWait(5)) instead of sleeping SHIP_WAIT after
// every change. The page never sets it.
let waitAtMost = Infinity;
export function shipWait(ms = Infinity) { waitAtMost = ms; }

// `at` is the store and the customer: { storeId, accountId }.
const ids = (at) => ({ storeId: at.storeId, accountId: at.accountId });
// A checkout answers while the store is still working (shipping, tax): it's read again until it's done.
export async function untilReady(at, view) {
  for (let i = 0; view.working && i < 15; i++) { await sleep(1000); view = await act({ op: 'checkout.get', ...ids(at), checkoutId: view.checkoutId }); }
  return view;
}
// The store works out delivery methods, shipping and tax after an address arrives, and can answer before it has.
export async function settled(at, view) {
  for (let i = 0; i < 10 && !view.groups[0]?.methods?.length && !view.errors.length; i++) {
    await sleep(800); view = await untilReady(at, await act({ op: 'checkout.get', ...ids(at), checkoutId: view.checkoutId }));
  }
  return view;
}
// A new cart or address gets the store's default delivery method, so the agent's choice is sent again where it's still
// offered: by Id first (a Lightning store's checkout names a method by its CartDeliveryGroupMethod's name, which can differ
// from the org's OrderDeliveryMethod name for the same Id), else by name (as in another checkout).
export function keptMethod(view, want) {
  const g = view?.groups?.[0], ms = g?.methods || [];
  const m = want && ((want.id && ms.find((x) => x.id === want.id)) || ms.find((x) => want.name && x.name === want.name));
  return m && m.id !== g.selected ? m.id : null;
}
// The customer's contact for a B2C Commerce checkout (its contactInfo), from csAddresses' `contact`: a first and last name
// (split from the account's name when the contact has none), email and phone. New order fills its contact fields from it.
export function contactOf(c) {
  c ||= {};
  const [first, ...rest] = String(c.name || '').trim().split(/\s+/);
  return { firstName: c.firstName || (c.lastName ? '' : first || ''), lastName: c.lastName || rest.join(' ') || first || '', email: c.email || '', phone: c.phone || '' };
}

// What the store said for one ship-to, or null when the ask stopped on the way: `still()` turned false (the panel closed, or
// the ship-to changed), or the panel let go of the cart (discardCart: a fill, a submit, Keep prices). It stops at the step
// that answered, and nothing it learnt is kept.
// at: { storeId, accountId, type } (the store's type: a B2C Commerce store, 'B2CE', takes the customer's contact as New
// order sends it). products: [{ productId, quantity, name }], for the cart it builds; `cartId` checks out a cart the caller
// has already priced instead. method: { id, name } the agent wants, sent again where offered. `p` is the panel the cart is
// out for: it holds the cart while it's out (holdCart), so closing the panel deletes it at once (discardCart).
// The answer: { methods: [{ id, name, fee }], selected, rates (storeRates() of the breakdown: fractions), errors (the
// checkout's own words, as when the store doesn't deliver there), est, estMissing, estNote (by method Id) }, or { error } when
// a call failed or the store wouldn't take a product (a quote without it would be another order's), with `authorize` when it
// needs OM Service Console's API access inside Salesforce. It answers once the cart's delete has.
export async function askShip(at, { cartId = null, products, address, contact = null, method = null, still = () => true, p = null }) {
  const who = ids(at);
  let id = cartId;
  const stop = () => !still() || !!(p && id && !p.carts?.has(id));
  if (id) holdCart(p, id);
  try {
    if (stop()) return null;
    const currencyIsoCode = storePricingCurrency(at.currencyIsoCode);
    if (!id) {
      await dropping(p); // the panel's earlier carts go first: one cart at a time for the customer
      if (stop()) return null;
      const r = await buildShipCart(who, products, currencyIsoCode);
      id = r.cartId;
      holdCart(p, id);
      if (stop()) return null;
      if (r.failed?.length) {
        const names = r.failed.map((x) => products.find((y) => y.productId === x.productId)?.name || x.productId).join(', ');
        return { error: t('shipCheckout.wontSell', { names, errors: r.failed.map((x) => x.error).join('; ') }) };
      }
      // The store prices each item as it goes in, and taxes a B2C Commerce cart only in its pricing run. Inside Salesforce
      // before API access, the run says so, and the checkout couldn't run either.
      const pr = await act({ op: 'cart.price', ...who, cartId: id }).catch(() => ({}));
      if (pr.authorize) throw Object.assign(new Error(pr.authorize), { authorize: true });
      if (stop()) return null;
      await pollCart(id, pr.pricingOp || null);
      if (stop()) return null;
    }
    let v = await untilReady(at, await act({ op: 'checkout.start', ...who, cartId: id }));
    if (stop()) return null;
    v = await settled(at, await untilReady(at, await act({ op: 'checkout.update', ...who, checkoutId: v.checkoutId, address: { ...address }, ...(at.type === 'B2CE' && contact && { contact: { ...contact } }) })));
    if (stop()) return null;
    const keep = keptMethod(v, method);
    if (keep) { v = await untilReady(at, await act({ op: 'checkout.update', ...who, checkoutId: v.checkoutId, deliveryMethodId: keep })); if (stop()) return null; }
    // Tax and shipping are on the cart once the checkout has the address and the method: its breakdown has each line's rates.
    const cart = await j(`/api/cs/cart/${id}`);
    if (stop()) return null;
    checkStoreCartCurrency(currencyIsoCode, cart);
    const g = v.groups[0] || {}, methods = (g.methods || []).map((m) => ({ id: m.id, name: m.name, fee: m.fee }));
    const facts = { methods, selected: g.selected ?? keep ?? null, rates: storeRates(cart.breakdown), errors: v.errors || [], est: {}, estMissing: {}, estNote: null };
    // Delivery estimates by cart: the server reads its ship-to. Without them, a method shows its fee only, and the note says why.
    if (methods.length) {
      try {
        const r = await j(`/api/cs/estimates?${new URLSearchParams({ cart: id, store: at.storeId, methods: methods.slice(0, 20).map((m) => m.id).join(',') })}`);
        Object.assign(facts, { est: r.estimates || {}, estMissing: r.missing || {}, estNote: r.note || null });
      } catch (e) { facts.estNote = e.message; }
      if (stop()) return null;
    }
    return facts;
  } catch (e) {
    if (stop()) return null;
    return { error: problem(e), ...(e?.authorize && { authorize: true }) };
  } finally {
    // Deleted as soon as it's read, and answered once the store has deleted it. One the panel let go of first is being
    // deleted already (discardCart): that's waited for instead.
    if (id && (!p || p.carts?.has(id))) await dropCart(p, at, id);
    else await dropping(p);
  }
}

function buildShipCart(who, products, currencyIsoCode) {
  const lines = products.map((x) => ({ productId: x.productId, quantity: Number(x.quantity) }));
  return act({ op: 'cart.build', ...who, ...(currencyIsoCode && { currencyIsoCode }), lines });
}
// The panel's carts still being deleted (dropCart).
const dropping = (p) => Promise.all([...(p?.dropping || [])]);

// When one of the order's own ship-tos' items arrive by one delivery method: Order Management's Estimate Delivery Date by
// order and delivery group (GET /api/cs/delivery/:order, om-core's csOrderEstimates), so the server reads the address and
// none goes in a URL. `skus` ([{ sku, quantity }], at most 50 sent) are what ships there; without them the server takes what's
// still to ship on the order. The answer: { est (the method's plan, for oobo.js estimateText), missing (why the method has
// none), note (why there's none at all, a failed call's words included) }. It never throws: no date is never an error.
export async function orderEstimate(d, groupId, methodId, skus = null) {
  const list = (skus || []).slice(0, 50);
  try {
    const r = await j(`/api/cs/delivery/${d.order.Id}?${new URLSearchParams({ group: groupId, methods: methodId, ...(list.length && { skus: list.map((x) => `${x.sku}:${x.quantity}`).join(',') }) })}`);
    return { est: r?.estimates?.[methodId] || null, missing: r?.missing?.[methodId] || null, note: r?.note || null };
  } catch (e) { return { est: null, missing: null, note: problem(e) }; }
}

// Ask the store a moment after the changes stop: `run()` once nothing has changed for `ms`, one run at a time per panel. A
// change while one runs runs it again once it's done (the latest `run`), and nothing runs once the panel isn't the open one
// or has let go of its carts (discardCart clears what's pending). A run answers its own errors (askShip does); one that
// throws anyway is said on the panel, and what's queued still runs.
export function askLater(p, run, ms = SHIP_WAIT) {
  clearTimeout(p.askTimer);
  p.askTimer = setTimeout(() => { p.askTimer = null; ask(p, run); }, Math.min(ms, waitAtMost));
}
async function ask(p, run) {
  if (S.panel !== p) return;
  if (p.asking) { p.askAgain = run; return; }
  p.asking = true;
  try {
    for (let next = run; next && S.panel === p; next = p.askAgain) {
      p.askAgain = null;
      try { await next(); } catch (e) { if (S.panel === p) { p.error = problem(e); rerender(); } }
    }
  } finally { p.asking = false; p.askAgain = null; }
}
