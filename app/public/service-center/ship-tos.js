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
// Edit's new ship-tos: each is a new delivery group (a change order's `newGroups` entry, `g1`, `g2`, …) with its own address,
// what moves there from the order's lines (each comes off its line and goes in as a new line there, at the line's unit price,
// with its share of the line's discounts) and the products added to it (`a.ship` is its ref, with no `groupId`). A new
// ship-to is priced through the store's checkout for its address whatever Edit's pricing mode (ship-checkout.js askShip): it's
// the only way to know its delivery methods and fees, and the store's tax there. So every draw of Edit asks the store again
// (askShips, a moment after the changes stop) for each new ship-to that has a complete address and a product, one ship-to at a
// time, into p.checkouts[ref], keyed by its address and products (shipKey): an answer for another address or other products
// is never used (checkoutOf), and Preview stays off until the store has answered for the ship-to as it is now (shipMissing).
// shipParts() is what they send: the new groups, the moved lines, the delivery charge (the chosen method's fee, on its own
// charge product, with a discount on it rather than a lower fee, so the discount policy counts it), and each new line's tax:
// what's typed, else the store's rates on it, else (an untaxed checkout) a moved item at its own line's rate. A bundle never
// moves (it can be added to a new ship-to where the store sells bundles). change.js puts it all in Edit's change order.
// With "Reprice in store" (Edit's pricing 'cart'), the order's own ship-tos go through the checkout too, keyed by their
// delivery group's Id: askShips() first prices the whole order in one cart (change.js hands it the pricing, `price`), then
// asks each ship-to's checkout, so prices come from the whole order's cart and rates, methods and fees from each ship-to's.
// Whatever the pricing mode, the same run asks when each of the order's own ship-tos' items arrive (estWanted: Order
// Management's estimate by order and delivery group, into p.est), keyed by its method and what ships there.
import { S, j, r2, num, problem, handOff, rerender } from './ui.js';
import { t } from './i18n.js';
import { intOr, numOr, dropCart, taxSum, storeRounding, isStoreRounding } from './panel-kit.js';
import { SHIP_WAIT, askShip, askLater, contactOf, orderEstimate } from './ship-checkout.js';
import { taxAt, spreadTax, moveShare, lineRate, discountTax } from './edit-tax.js';
import { typedDiscounts } from './edit-extras.js';
import { groupName } from './lines-table.js';
import { ID, sameId } from './routes.js';

// The most new ship-tos one edit takes.
export const SHIP_MAX = 5;
export const isShipRef = (v) => typeof v === 'string' && /^g\d{1,3}$/.test(v);
const typed = (v) => v != null && v !== '';
const shipOf = (p, ref) => (p.f?.newShips || []).find((s) => s.ref === ref) || null;
// A new ship-to's name on screen and in Preview's reasons: New ship-to 1, 2, … in the order they were added.
export const shipTitle = (p, ref) => t('editShip.title', { n: (p.f?.newShips || []).findIndex((s) => s.ref === ref) + 1 });
// Where an added product is: its new ship-to, else its delivery group (the order's first when it names none).
export const addedWhere = (p, d, a) => (a.ship ? shipTitle(p, a.ship) : groupName(d, a.groupId || d.groups?.[0]?.id || null));

// A new ship-to: the order's first ship-to's name and country, the rest for the agent to type or pick (a saved address).
// NewShip = { ref, ship: { name, street, city, state, postalCode, country }, from: the saved address's ref it was filled from
// (null once typed in), move: line Id → how many go there (as typed), methodId: the method picked (null: the store's pick),
// want: { id, name } of a method Agentforce asked for (the org's Id and name for it), disc: a discount on its delivery charge (as
// typed) }. Null once there are SHIP_MAX.
export function addShip(p, d) {
  const f = p.f, g = d.groups?.[0] || {};
  f.newShips ||= [];
  if (f.newShips.length >= SHIP_MAX) return null;
  f.shipSeq = (f.shipSeq || 0) + 1;
  const s = { ref: `g${f.shipSeq}`, ship: { name: g.name || '', street: '', city: '', state: '', postalCode: '', country: g.country || '' }, from: null, move: {}, methodId: null, want: null, disc: '' };
  f.newShips.push(s);
  p.confirm = false;
  return s;
}
// Remove: the ship-to goes with what was typed for it; what moved there stays on its lines, and the products added to it go.
// Its checkout, if it's out, stops at its next step (askShips' still()), and what was last asked for goes too, so the next
// draw asks for the ship-tos as they are now.
export function removeShip(p, d, ref) {
  const f = p.f, x = f.x, gone = new Set((f.add || []).filter((a) => a.ship === ref).map((a) => `new:${a.productId}`));
  f.newShips = (f.newShips || []).filter((s) => s.ref !== ref);
  f.add = (f.add || []).filter((a) => a.ship !== ref);
  for (const k of Object.keys(x.storeNew || {})) if (k.startsWith(`move:${ref}:`) || k === `charge:${ref}` || gone.has(k)) delete x.storeNew[k];
  if (p.checkouts) delete p.checkouts[ref];
  p.asked = null;
  if (f.searchIn === ref) f.searchIn = null;
  p.confirm = false;
}

// ---------- what moves ----------
// Each move: a line that can still change, outside a bundle (a bundle stays whole on its ship-to), q of it to a new ship-to.
export function movesOf(p, d) {
  const out = [];
  for (const s of p.f?.newShips || []) for (const [id, v] of Object.entries(s.move || {})) {
    const l = d.lines.find((y) => y.id === id), q = intOr(v, 0);
    if (l && l.editable && !l.bundleId && q > 0) out.push({ ref: s.ref, line: l, q });
  }
  return out;
}
// How many of each line go to new ship-tos.
export function movedOf(p, d) {
  const out = {};
  for (const m of movesOf(p, d)) out[m.line.id] = (out[m.line.id] || 0) + m.q;
  return out;
}
// How many each move takes of a line.
const qsOf = (p, d, l) => movesOf(p, d).filter((m) => m.line === l).map((m) => m.q);
// What a line's moves (`qs` of the `asked` units) leave of each of its discounts that they take a share of, by discount Id:
// what its Discounts field shows while nothing is typed there.
function leftOf(l, qs, asked) {
  const out = {};
  if (!(asked > 0)) return out;
  for (const a of l.adjustments || []) {
    const owed = -(a.amount || 0);
    let left = owed;
    for (const q of qs) { const sh = moveShare(l, asked, Math.min(q, asked)); if (a.id in sh.off) left = r2(left - (owed - sh.off[a.id])); }
    if (Math.abs(left - owed) >= 0.005) out[a.id] = r2(Math.max(0, left));
  }
  return out;
}
// A discount typed on a line stays as typed, and nothing of the line's discounts moves: a new one, or an amount that isn't
// what its field shows with nothing typed (what the moves leave of it, `left`, else what it is). Typing the amount shown
// again changes nothing.
function typedOn(x, l, left) {
  if (typedDiscounts(x, l).added > 0) return true;
  return (l.adjustments || []).some((a) => {
    const v = x.adj?.[a.id], shown = a.id in left ? left[a.id] : -(a.amount || 0);
    return typed(v) && Math.abs(numOr(v, shown) - shown) >= 0.005;
  });
}
// What one move takes of its line's discounts (edit-tax.js moveShare), on the quantity asked for the line.
function sharesOf(p, d, l, q, asked, repriced) {
  if (!(asked > 0) || typedOn(p.f.x, l, leftOf(l, qsOf(p, d, l), asked))) return [];
  const discounts = l.adjustments || [], units = Math.min(q, asked);
  const moved = moveShare({ adjustments: discounts.filter((a) => !isStoreRounding(a)) }, asked, units).moved;
  if (!repriced) {
    const old = moveShare({ adjustments: discounts.filter(isStoreRounding) }, asked, units);
    for (const a of old.moved) moved.push(...storeRounding(a.amount));
  }
  return moved;
}
// Each discount's new amount off once its moves take their shares, for every line with a move and no discount typed on it:
// what edit-extras.js sends as the discount's update, and what the line's tax follows.
export function moveOff(p, d, qtyOf) {
  const x = p.f.x, out = {}, by = new Map();
  for (const m of movesOf(p, d)) by.set(m.line, [...(by.get(m.line) || []), m.q]);
  for (const [l, qs] of by) {
    const left = leftOf(l, qs, qtyOf(l));
    if (!typedOn(x, l, left)) Object.assign(out, left);
  }
  return out;
}

// ---------- what a ship-to's checkout is for ----------
const isPart = (l) => !!l.bundleId && l.bundleId !== l.id;
const firstGroup = (d) => d.groups?.[0]?.id ?? null;
// The products a ship-to's checkout prices, by product: for a new ship-to the products added to it and what moves there; for
// one of the order's delivery groups, its lines that can still change at their new quantities less what moves away (a bundle
// by its own product: the store adds its parts), and the products added to it.
export function shipProducts(p, d, ref, qtyOf) {
  const f = p.f, by = new Map(), put = (id, q) => { if (id && q > 0) by.set(id, (by.get(id) || 0) + q); };
  if (isShipRef(ref)) {
    for (const a of f.add || []) if (a.ship === ref) put(a.productId, intOr(a.quantity, 0));
    for (const m of movesOf(p, d)) if (m.ref === ref) put(m.line.productId, m.q);
  } else {
    const away = movedOf(p, d);
    for (const l of d.lines) if (l.editable && !isPart(l) && (l.groupId ?? firstGroup(d)) === ref) put(l.productId, qtyOf(l) - (away[l.id] || 0));
    for (const a of f.add || []) if (!a.ship && (a.groupId || firstGroup(d)) === ref) put(a.productId, intOr(a.quantity, 0));
  }
  return [...by].map(([productId, quantity]) => ({ productId, quantity }));
}
// What a ship-to's checkout stands for: its address (street, city, state, postal code and country, trimmed and in lower case:
// the name doesn't change what the store says) and its products with their quantities.
export function shipKey(a, products) {
  const s = (v) => String(v ?? '').trim().toLowerCase();
  return JSON.stringify([[a?.street, a?.city, a?.state, a?.postalCode, a?.country].map(s),
    [...products].map((x) => [x.productId, Number(x.quantity)]).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))]);
}
// What the store's checkout needs of an address, in its card's order (the state can be left empty), and whether it has it.
export const NEEDS = ['name', 'street', 'city', 'postalCode', 'country'];
export const complete = (a) => NEEDS.every((k) => String(a?.[k] ?? '').trim());
// An order's own ship-to's address, for its checkout: as changed on its card (f.ships), else its delivery group's.
const groupAddress = (p, g) => p.f?.ships?.[g.id] || { name: g.name || '', street: g.street || '', city: g.city || '', state: g.state || '', postalCode: g.postalCode || '', country: g.country || '' };
// Every ship-to the store can be asked about: a complete address (a postal code too: the store's tax depends on it) and a
// product. Each with its key, its products (named, so a product the store won't sell is said by name), its address and the
// method the agent picked or Agentforce asked for, which the checkout sends again where it's offered. The new ship-tos always;
// with "Reprice in store", the order's own after them (by delivery group Id, at the method on its card, else its own).
export function shipWanted(p, d, qtyOf) {
  const names = new Map([...d.lines.map((l) => [l.productId, l.name]), ...(p.f?.add || []).map((a) => [a.productId, a.name])]);
  const named = (products) => products.map((x) => ({ ...x, name: names.get(x.productId) || null }));
  const news = (p.f?.newShips || []).flatMap((s) => {
    const products = shipProducts(p, d, s.ref, qtyOf);
    if (!complete(s.ship) || !products.length) return [];
    return [{ ref: s.ref, key: shipKey(s.ship, products), products: named(products), address: { ...s.ship }, method: s.methodId ? { id: s.methodId } : s.want || null }];
  });
  if (p.f?.pricing !== 'cart') return news;
  return [...news, ...(d.groups || []).filter((g) => g.id).flatMap((g) => {
    const products = shipProducts(p, d, g.id, qtyOf), address = groupAddress(p, g), m = p.f.methods?.[g.id] || g.methodId;
    if (!complete(address) || !products.length) return [];
    return [{ ref: g.id, key: shipKey(address, products), products: named(products), address: { ...address }, method: m ? { id: m } : null }];
  })];
}
const keyNow = (p, d, ref, qtyOf) => shipWanted(p, d, qtyOf).find((w) => w.ref === ref)?.key ?? null;
// The store's answer for a ship-to as it is now, or null: none yet, being asked, or for another address or other products.
export function checkoutOf(p, d, ref, qtyOf) {
  const c = p.checkouts?.[ref];
  return c && !c.busy && c.key === keyNow(p, d, ref, qtyOf) ? c : null;
}
// The method one of the order's own ship-tos goes by once its checkout has answered for it as it is now: null before that, or
// with prices kept; else { methods: the store's, method: the one picked on its card where the store offers it, else its own
// where offered (with the store's fee for it), else null, kept: the one picked (else its own) when the store doesn't offer it,
// as { id, name } }. A ship-to nobody touched never changes by itself: when the store offers neither, `method` is null and it
// keeps its own method at its own charge, and nothing is sent for it; a method of the store's goes only once it's picked on
// its card. The card shows this (edit-view.js shipHead, ship-cards.js shipStatus), and the change order sends it (change.js),
// so what's shown is what's sent.
export function groupPick(p, d, g, qtyOf) {
  const facts = g?.id ? checkoutOf(p, d, g.id, qtyOf) : null, ms = facts?.methods || [];
  if (!ms.length) return null;
  const want = p.f?.methods?.[g.id] || g.methodId, method = ms.find((m) => m.id === want) || ms.find((m) => m.id === g.methodId) || null;
  const kept = want && !ms.some((m) => m.id === want) ? { id: want, name: (d.deliveryMethods || []).find((m) => m.id === want)?.name ?? (want === g.methodId ? g.method : null) ?? want } : null;
  return { methods: ms, method, kept };
}
// Picking another method after the checkout sends nothing: its fee is the checkout's, and its charge is taxed at the rates
// the store put on the checkout's charge. A checkout at a method that ships free has no charge to tax, though, so when the
// method picked since has a fee and the store taxed the rest, it can't say how the charge is taxed: the store is asked again
// at that method. It's known once the store had a charge to tax (its own pick has a fee) and taxed none: it doesn't tax
// shipping. And once the store was asked at that method (`c.askedAt`) it has said all it will, even if it kept its own pick.
const chargeUnknown = (s, c) => {
  if (!s || !c || c.busy || c.error || !c.rates?.taxed || c.rates.charge?.length) return false;
  const m = methodOf(s, c), own = (c.methods || []).find((x) => x.id === c.selected);
  return !!m && m.id !== c.selected && m.fee > 0 && !(own?.fee > 0) && !(c.askedAt || []).includes(m.id);
};

// ---------- when the order's own ship-tos' items arrive ----------
// Each of the order's own ship-tos says when its items arrive (ship-cards.js shipStatus), whatever Edit's pricing mode: Order
// Management's Estimate Delivery Date by order and delivery group (ship-checkout.js orderEstimate: the server reads the
// address, so none goes in a URL), at the method on its card, else its own. askShips' run asks it, one ship-to at a time, into
// p.est[groupId] = { key, busy }, then { key, est, missing, note }, keyed by the method and the SKUs sent: an answer for
// another method or other items is never shown (estimateOf). A new ship-to's arrival is its checkout's (askShip's `est`).
const SKU_RE = /^[\w.-]{1,80}$/; // the SKUs the estimate's route takes (om-core-commerce.js)
// Each line's quantity as the edit asks for it: a bundle's parts follow its main line, as change.js editPlan sends them.
function askedOf(p, d, qtyOf) {
  const f = p.f, byId = new Map(d.lines.map((l) => [l.id, l])), forced = {};
  for (const b of (d.bundles || []).filter((y) => y.editable && typed(f.qty?.[y.id]) && byId.has(y.id))) {
    const k = qtyOf(byId.get(b.id));
    for (const pt of b.parts) forced[pt.id] = pt.per == null ? (k === 0 ? 0 : byId.get(pt.id)?.qty ?? 0) : k * pt.per;
  }
  return (l) => forced[l.id] ?? qtyOf(l);
}
// What one of the order's delivery groups has to ship, by SKU, and whether the edit changes it: each line still to ship there
// (a line that can change by its quantity asked for, less what moves to new ship-tos; another as it is), and each product added
// there with a SKU. `refused`: how many SKUs shipping there the route refuses (sent, they'd fail the whole estimate).
function shipsThere(p, d, g, qtyOf) {
  const asked = askedOf(p, d, qtyOf), away = movedOf(p, d), first = firstGroup(d), by = new Map(), refused = new Set();
  const put = (sku, q) => { if (!sku || !(q > 0)) return; if (SKU_RE.test(sku)) by.set(sku, (by.get(sku) || 0) + q); else refused.add(sku); };
  let changed = false;
  for (const l of d.lines) {
    if ((l.groupId ?? first) !== g.id) continue;
    const delta = l.editable ? asked(l) - l.qty - (away[l.id] || 0) : 0;
    if (delta) changed = true;
    put(l.sku, Math.max(0, (l.cancelable ?? 0) + delta));
  }
  for (const a of p.f?.add || []) if (!a.ship && (a.groupId || first) === g.id) { changed = true; put(a.sku, intOr(a.quantity, 0)); }
  return { changed, skus: [...by].map(([sku, quantity]) => ({ sku, quantity })), refused: refused.size };
}
// What one of the order's own ship-tos' (its delivery group `g`'s) arrival is asked for: { ref: its Id, methodId, skus, left,
// key }. The method is the one the change order sends (change.js editPlan): with "Reprice in store", once its checkout has
// answered, groupPick's (the one picked where the store offers it, else its own); else the one picked on its card, else its
// own. `skus` (at most 50) only when the edit changes what ships there, or the order has other ship-tos, since without them
// the server takes everything on the order still to ship; else null. `left`: how many SKUs shipping there the estimate leaves
// out, those the route refuses and any past the 50th (0 when the server reads them itself). Null when it isn't asked: its
// address is changed on its card (the estimate would be the old address's), it has no method, or nothing is still to ship
// there.
export function estWanted(p, d, g, qtyOf) {
  if (!g?.id || p.f?.ships?.[g.id]) return null;
  const pick = groupPick(p, d, g, qtyOf), methodId = pick ? pick.method?.id ?? g.methodId : p.f?.methods?.[g.id] || g.methodId;
  if (!ID.test(methodId || '')) return null;
  const { changed, skus, refused } = shipsThere(p, d, g, qtyOf);
  if (!skus.length) return null;
  const send = changed || (d.groups || []).filter((x) => x.id).length > 1, sent = send ? skus.slice(0, 50) : null;
  return { ref: g.id, methodId, skus: sent, left: send ? refused + skus.length - sent.length : 0, key: JSON.stringify([methodId, sent && sent.map((x) => [x.sku, x.quantity])]) };
}
// One of the order's own ship-tos' arrival as it is now, with how many SKUs it leaves out (`left`), or null: not asked, being
// asked, or for another method or other items.
export function estimateOf(p, d, g, qtyOf) {
  const w = estWanted(p, d, g, qtyOf), x = w ? p.est?.[w.ref] : null;
  return x && !x.busy && x.key === w.key ? { ...x, left: w.left } : null;
}
const estsWanted = (p, d, qtyOf) => (d.groups || []).map((g) => estWanted(p, d, g, qtyOf)).filter(Boolean);

// ---------- asking the store ----------
// The customer's saved addresses and past ship-tos (csAddresses), read once a visit into S.cust.addr = { list, contact } (or
// { error }): the new ship-to cards offer them, and a B2C Commerce store's checkout takes the contact, as New order sends it.
const ADDR = new WeakMap();
export function customerAddresses(c = S.cust) {
  if (!c?.id) return Promise.resolve(null);
  if (!ADDR.has(c)) ADDR.set(c, j(`/api/cs/addresses/${c.id}`).then((r) => { c.addr = { list: r?.addresses || [], contact: contactOf(r?.contact) }; },
    (e) => { c.addr = { error: problem(e) }; }).then(() => { rerender(); return c.addr; }));
  return ADDR.get(c);
}
const needsAnswer = (answer, key) => !answer || answer.busy || answer.key !== key;
const canAskStore = (p, d) => !!d.store?.id && !(p.agentPricingPending && p.f.newShips?.length);
// Called by every draw of Edit: when what's wanted isn't what was last asked for (p.asked), the store is asked again `ms`
// after the changes stop (askLater; at once for "Reprice in store" chosen or "Reprice again"). `price`, with "Reprice in
// store", is the whole order's pricing: { key(): what the price cart stands for now (change.js cartKey), run(step): price it
// (panel-kit.js priceInStore) }; it's asked again whenever its key isn't the price cart's (p.cart). Nothing but that is asked
// of the store inside Salesforce without API access (a new ship-to's card hands off), and nothing on an order with no web
// store. The order's own ship-tos' arrivals (estWanted) are asked either way: they're Order Management's, not the store's.
export function askShips(p, d, qtyOf, price = null, ms = SHIP_WAIT) {
  if (!p?.f || !d) return;
  const store = canAskStore(p, d), pricing = store ? price : null, ests = estsWanted(p, d, qtyOf);
  if (!store && !ests.length) return;
  const want = store && !handOff('shipto', d) ? shipWanted(p, d, qtyOf) : [], again = (w) => chargeUnknown(shipOf(p, w.ref), p.checkouts?.[w.ref]), priceKey = pricing?.key() ?? null;
  const key = JSON.stringify([priceKey, want.map((w) => [w.ref, w.key, again(w) ? w.method?.id ?? null : null]), ests.map((e) => [e.ref, e.key])]);
  if (p.asked === key) return;
  p.asked = key;
  const repricing = !!pricing && needsAnswer(p.cart, priceKey);
  const estimating = ests.some((e) => needsAnswer(p.est?.[e.ref], e.key));
  if (repricing || estimating || want.some((w) => needsAnswer(p.checkouts?.[w.ref], w.key) || again(w))) {
    askLater(p, () => askAll(p, d, qtyOf, pricing), ms);
  }
}
// The price cart, once it's read and nothing more is asked with it: deleted (it stays in p.cart, `gone`, for its prices).
function letGoPrice(p, d) {
  if (p.cart?.id && !p.cart.gone && !p.cart.busy) { dropCart(p, d, p.cart.id); p.cart.gone = true; }
}
const dropping = (p) => Promise.all([...(p.dropping || [])]);
// The whole order's price cart for "Reprice in store", unless p.cart is already the edit's as it is now: the last one is
// deleted first, and nothing else is out while this one is priced (its steps go in p.cart.step, for pricingCard). An error
// stays in p.cart with the key it was for, so it isn't asked again until something changes or "Reprice again". False when
// the ask stopped on the way (its cart is deleted) or the edit changed while it was priced (its cart is deleted at once, and
// the next ask prices it again): nothing more is asked in this one.
async function priced(p, d, price, ok) {
  const key = price.key();
  if (p.cart?.key === key && !p.cart.busy) return true;
  letGoPrice(p, d);
  const c = p.cart = { busy: true, step: 'cart' }, mine = () => S.panel === p && p.cart === c;
  rerender();
  await dropping(p); // the panel's earlier carts go first: one cart at a time for the customer
  if (!ok()) { if (mine()) p.cart = null; return false; }
  const step = (s) => { if (p.cart === c && c.step !== s) { c.step = s; rerender(); } };
  let r;
  try { r = await price.run(step); } catch (e) {
    if (!ok()) { if (mine()) p.cart = null; return false; }
    p.cart = { id: null, error: problem(e), key };
    rerender();
    return true;
  }
  if (!ok() || !mine()) { dropCart(p, d, r.id); if (mine()) p.cart = null; return false; }
  p.cart = { ...r, key };
  if (price.key() !== key) { letGoPrice(p, d); return false; }
  rerender();
  return true;
}
// The order's one ship-to when the whole order goes there (one delivery group, and nothing in a new ship-to): its checkout can
// be the price cart itself. Null otherwise: then each ship-to's checkout is a cart of its own.
const soloOf = (p, d, qtyOf) => ((d.groups || []).length === 1 && d.groups[0].id && !(p.f.newShips || []).some((s) => shipProducts(p, d, s.ref, qtyOf).length) ? d.groups[0].id : null);
// The order's own ship-tos' arrivals, each not yet answered for what it's asked for now (estWanted): one read each, no cart.
// What it learnt is kept only while the run (`ok`) and the ship-to's key still hold.
async function arrivals(p, d, qtyOf, ok) {
  for (const g of d.groups || []) {
    if (!ok()) return;
    const w = estWanted(p, d, g, qtyOf), had = w ? p.est?.[w.ref] : null;
    if (!w || (had && had.key === w.key && !had.busy)) continue;
    const mine = { key: w.key, busy: true };
    (p.est ||= {})[w.ref] = mine;
    const x = await orderEstimate(d, w.ref, w.methodId, w.skus);
    if (ok() && p.est?.[w.ref] === mine && estWanted(p, d, g, qtyOf)?.key === w.key) { p.est[w.ref] = { key: w.key, ...x }; rerender(); }
  }
}
// One ship-to at a time, after the price cart with "Reprice in store" (`price`): once that's read it goes through the checkout
// of the order's one ship-to (soloOf), or it's deleted before a ship-to's cart is built, so the customer has one cart at a
// time. A ship-to already answered for its key isn't asked again; one still marked busy is (its ask stopped). An ask stops at
// its next step when its ship-to changes or is removed, or the panel lets go of its carts (discardCart drops p.shipRun), and
// what it learnt is dropped: only an answer for the ship-to's key as it is now goes in p.checkouts. Then the order's own
// ship-tos' arrivals (nothing but them on an order with no web store), so they never hold up what Preview waits for. A run
// that stops on the way leaves them to the next, which the change that stopped it asks for.
async function askAll(p, d, qtyOf, price = null) {
  const run = {};
  p.shipRun = run;
  const ok = () => S.panel === p && p.shipRun === run;
  if (!canAskStore(p, d)) return arrivals(p, d, qtyOf, ok);
  if (price && !(await priced(p, d, price, ok))) return;
  if (!ok()) return;
  if (d.store.type === 'B2CE') await customerAddresses(S.cust);
  const at = { storeId: d.store.id, accountId: d.order.AccountId, type: d.store.type }, solo = price ? soloOf(p, d, qtyOf) : null;
  at.currencyIsoCode = d.order.CurrencyIsoCode;
  for (const w of handOff('shipto', d) ? [] : shipWanted(p, d, qtyOf)) {
    if (!ok()) return;
    const had = p.checkouts?.[w.ref];
    if (had && had.key === w.key && !had.busy && !chargeUnknown(shipOf(p, w.ref), had)) continue;
    const cart = p.cart, own = solo && w.ref === solo && cart?.id && !cart.gone && !cart.busy && cart.key === price.key() ? cart.id : null;
    if (own) cart.gone = true; // its checkout deletes it once it's read
    else letGoPrice(p, d);
    // The methods the store has been asked at for this key, whatever it answered (chargeUnknown).
    const askedAt = [...new Set([...(had?.key === w.key ? had.askedAt || [] : []), ...(w.method?.id ? [w.method.id] : [])])];
    const mine = { key: w.key, busy: true, askedAt };
    (p.checkouts ||= {})[w.ref] = mine;
    rerender();
    const facts = await askShip(at, { cartId: own, products: w.products, address: w.address, contact: S.cust?.addr?.contact || null, method: w.method, p,
      still: () => ok() && keyNow(p, d, w.ref, qtyOf) === w.key });
    if (facts && ok() && p.checkouts?.[w.ref] === mine && keyNow(p, d, w.ref, qtyOf) === w.key) p.checkouts[w.ref] = { key: w.key, askedAt, ...facts };
    rerender();
  }
  if (ok()) letGoPrice(p, d);
  await arrivals(p, d, qtyOf, ok);
}

// ---------- what they send ----------
// The delivery charge a new ship-to's method has no product of its own for: the order's first delivery group's charge, else
// any of its charges.
const chargeOf = (o) => (o.charges || []).find((c) => c.productId && c.groupId === o.groups?.[0]?.id) || (o.charges || []).find((c) => c.productId) || null;
// The product a method's fee goes on: the method's own charge product, else that charge's. Without one, nothing is charged.
export const chargeProduct = (d, m) => (m ? (d.deliveryMethods || []).find((y) => y.id === m.id)?.productId : null) ?? chargeOf(d)?.productId ?? null;
// A method with a fee and no product to charge it on: nothing is charged for it, so no discount on it goes either.
export const chargeless = (d, m) => !!m && r2(m.fee ?? 0) > 0 && !chargeProduct(d, m);
// The method a new ship-to goes by: the one picked, where the store offers it, else the store's own pick, else its first.
// Its card shows this one (ship-cards.js), so what's shown is what's sent.
export function methodOf(s, facts) {
  const ms = facts?.methods || [];
  return ms.find((m) => m.id === s.methodId) || ms.find((m) => m.id === facts?.selected) || ms[0] || null;
}
// A new line's tax lines as the gate takes them: one as an object, several as a list, none not at all.
const sentTax = (lines) => { const ls = (lines || []).filter((x) => Math.abs(x.amount) >= 0.005); return ls.length === 1 ? { tax: ls[0] } : ls.length ? { tax: ls } : {}; };
// What's typed for a new line's tax, over the tax lines it would have had: spread over several by their amounts (spreadTax),
// else one tax line, without a rate (a typed amount no longer says what it is).
function typedTax(lines, v, name) {
  const total = r2(numOr(v, 0));
  if (lines.length > 1) return spreadTax(lines, total);
  const nm = lines[0]?.name ?? name;
  return [{ ...(nm && { name: nm }), amount: total }];
}
// A moved item where the store gave no tax: its own line's rate on what it comes to, named as the line's tax line is.
function ownTax(l, net) {
  const rate = lineRate(l), own = (l.taxLines || []).filter((tl) => !discountTax(l, tl));
  return rate ? [{ ...(own.length === 1 && own[0].name && { name: own[0].name }), rate, amount: r2(net * rate / 100) }] : [];
}
// What the new ship-tos send, in the gate's change order shape (om-actions.js changeInput), for each new ship-to with a
// product: `newGroups` ({ ref, methodId, address }), and in `add` each move (at unitOf(line), with its share of the line's
// discounts, `adjustments`) and the delivery charge when the chosen method's fee is above 0 (a discount typed on it,
// `s.disc`, as its own `adjustments`). The products added to a new ship-to are change.js's to send (they're Edit's added
// products), with their tax from `fresh`. `fresh` is what each new line's Tax cell shows: { key: move:<ref>:<lineId>,
// charge:<ref> or new:<productId>, ref, lineId or added (its line, or its entry of f.add), name, lines (its tax lines), amount
// (theirs together), store (before anything typed), how: 'store' (the checkout's rates, none where it gave none), 'rate' (a
// moved item's own line's rate: an untaxed checkout) or 'typed', and ask: true for an added product's or the charge's where the
// checkout answered untaxed, on an order with tax on its lines, and nothing is typed (its Tax cell says "type the tax") }.
// unitOf(l) is the unit price Edit uses for a line; qtyOf(l) the quantity asked for it; amountOf(a) an added
// product's amount (its quantity at its price, unless given); `name` the name the order's tax lines share (taxNameOf).
export function shipParts(p, d, pricing) {
  const out = { newGroups: [], add: [], fresh: [] }, moves = movesOf(p, d);
  const taxedOrder = d.lines.some((l) => (l.taxLines || []).some((tl) => Math.abs(tl.amount || 0) >= 0.005));
  const name = pricing.name ?? null, put = shipTaxRecorder(out, p.f.x?.storeNew || {}, name);
  for (const s of p.f.newShips || []) {
    const mine = moves.filter((m) => m.ref === s.ref), added = (p.f.add || []).filter((a) => a.ship === s.ref);
    if (!mine.length && !added.length) continue;
    const { rates, m, ask, group } = pricedShipGroup(p, d, s, pricing.qtyOf, taxedOrder);
    out.newGroups.push(group);
    out.add.push(...mine.map((move) => movedShipLine(p, d, move, pricing, rates, put)));
    for (const a of added) addedShipTax(a, pricing, rates, put, s.ref, ask);
    const charge = shipCharge(d, s, m, rates, put, name, ask);
    if (charge) out.add.push(charge);
  }
  return out;
}

function pricedShipGroup(p, d, s, qtyOf, taxedOrder) {
  const facts = checkoutOf(p, d, s.ref, qtyOf), rates = facts?.rates?.taxed ? facts.rates : null, m = methodOf(s, facts);
  const ask = !!facts?.methods?.length && !rates && taxedOrder;
  return { rates, m, ask, group: { ref: s.ref, methodId: m?.id ?? s.methodId ?? null, address: { ...s.ship } } };
}

// The tax the row shows and sends, including a typed override or a prompt for missing tax.
function shipTaxRecorder(out, storeNew, name) {
  return (key, store, how, extra = {}, ask = false) => {
    const v = storeNew[key], lines = typed(v) ? typedTax(store, v, name) : store;
    out.fresh.push({ key, name, lines, amount: taxSum(lines), store: taxSum(store), how: typed(v) ? 'typed' : how, ...(ask && !typed(v) && { ask: true }), ...extra });
    return lines;
  };
}

function movedShipLine(p, d, { line: l, q, ref }, pricing, rates, put) {
  const price = pricing.movePrices?.get(`${ref}:${l.id}`), unit = price?.unitPrice ?? r2(pricing.unitOf(l)), amount = r2(q * unit);
  const moved = sharesOf(p, d, l, q, pricing.qtyOf(l), !!price).concat(storeRounding(price?.rounding));
  const net = Math.max(0, r2(amount - moved.reduce((a, y) => a + y.amount, 0)));
  const tax = put(`move:${ref}:${l.id}`, rates ? taxAt(rates.products[l.productId] || [], net, pricing.name) : ownTax(l, net), rates ? 'store' : 'rate', { lineId: l.id, ref });
  return { productId: l.productId, name: l.name, newGroup: ref, quantity: q, unitPrice: unit, listPrice: l.listPrice ?? unit, lineAmount: amount,
    ...(moved.length && { adjustments: moved }), ...sentTax(tax) };
}

function addedShipTax(a, pricing, rates, put, ref, ask) {
  const net = pricing.amountOf ? pricing.amountOf(a) : r2(intOr(a.quantity, 0) * numOr(a.unitPrice, 0));
  put(`new:${a.productId}`, rates ? taxAt(rates.products[a.productId] || [], net, pricing.name) : [], 'store', { added: a, ref }, ask);
}

function shipCharge(d, s, m, rates, put, name, ask) {
  const fee = r2(m?.fee ?? 0), productId = chargeProduct(d, m);
  if (!(fee > 0 && productId)) return null;
  const dm = (d.deliveryMethods || []).find((y) => y.id === m.id), c = chargeOf(d);
  const disc = Math.max(0, r2(numOr(s.disc, 0))), net = Math.max(0, r2(fee - disc));
  const tax = put(`charge:${s.ref}`, rates ? taxAt(rates.charge, net, name) : [], 'store', { ref: s.ref }, ask);
  return { kind: 'charge', productId, name: dm?.productName ?? c?.name ?? m.name, newGroup: s.ref, quantity: 1, unitPrice: fee, listPrice: fee, lineAmount: fee,
    ...(disc > 0 && { adjustments: [{ name: 'Discount', amount: disc }] }), ...sentTax(tax) };
}

// ---------- why Preview is off ----------
// What one new ship-to still needs before Preview, or null: { kind, text }, the first of, in order:
//   discountOver  a discount on its delivery above the fee (none goes for a method with no charge product: chargeless);
//   needsAddress, needsProduct;
//   handOff       inside Salesforce without API access (the card hands off);
//   noStore       no web store to ask;
//   waiting       not asked yet; asking: being asked (both say it's asking);
//   stale         asked before the last change to its address or products;
//   methodChanged another method picked since, whose charge the store is asked about again (chargeUnknown);
//   authorize     its checkout needed OM Service Console's API access;
//   failed        its checkout failed;
//   noDelivery    no delivery method there (in the checkout's own words where it has them).
// Preview (shipMissing), its card (ship-cards.js) and Agentforce (shipStates) all read this one, so they never disagree. The
// order's own ship-tos have the same reasons from groupReason(), from the checkout on (askedReason).
const sayer = (name) => (kind, key, vars = {}) => ({ kind, text: t(key, { name, ...vars }) });
// What the store has said for a ship-to (its checkout, p.checkouts[ref]) about what it's asked for now (`key`): waiting,
// asking, stale, methodChanged (a new ship-to `s` only), authorize, failed or noDelivery, else null.
function askedReason(p, ref, key, s, say) {
  const c = p.checkouts?.[ref];
  if (!c) return say('waiting', 'editShip.asking');
  if (c.busy && c.key === key) return say('asking', 'editShip.asking');
  if (c.key !== key) return say('stale', 'editShip.pricedBefore');
  if (s && chargeUnknown(s, c)) return say('methodChanged', 'editShip.pricedBefore');
  if (c.authorize) return say('authorize', 'editShip.needsAccess');
  if (c.error) return say('failed', 'editShip.failed', { error: c.error });
  if (!c.methods?.length) return c.errors?.length ? say('noDelivery', 'editShip.noDelivery', { errors: c.errors.join(' ') }) : say('noDelivery', 'editShip.noMethod');
  return null;
}
export function shipReason(p, d, s, qtyOf) {
  const say = sayer(shipTitle(p, s.ref)), m = methodOf(s, checkoutOf(p, d, s.ref, qtyOf));
  if (m && !chargeless(d, m) && r2(numOr(s.disc, 0)) > r2(m.fee || 0) + 0.005) return say('discountOver', 'editShip.discountOver');
  if (!complete(s.ship)) return say('needsAddress', 'editShip.needsAddress');
  const products = shipProducts(p, d, s.ref, qtyOf);
  if (!products.length) return say('needsProduct', 'editShip.needsProduct');
  if (handOff('shipto', d)) return say('handOff', 'editShip.needsAccess');
  if (!d.store?.id) return say('noStore', 'editShip.noStore');
  return askedReason(p, s.ref, shipKey(s.ship, products), s, say);
}
// The reasons that are the store still being asked: they keep Preview off for any ship-to, and say "asking" to Agentforce.
const ASKING = new Set(['waiting', 'asking', 'stale', 'methodChanged']);
// The same reasons for one of the order's own ship-tos (its delivery group `g`) with "Reprice in store", where its checkout
// gives the tax, methods and fees there: needsAddress, handOff, noStore, then its checkout's (askedReason). Null with prices
// kept, when nothing that can change ships there, or once the store has answered. Only ASKING keeps Preview off: a checkout
// that couldn't run or failed leaves its lines' tax to the store's cart, else their own rate, and its card says why.
export function groupReason(p, d, g, qtyOf) {
  if (p.f?.pricing !== 'cart' || !g?.id) return null;
  const products = shipProducts(p, d, g.id, qtyOf), address = groupAddress(p, g), say = sayer(groupName(d, g.id));
  if (!products.length) return null;
  if (!complete(address)) return say('needsAddress', 'editShip.needsAddress');
  if (handOff('shipto', d)) return say('handOff', 'editShip.needsAccess');
  if (!d.store?.id) return say('noStore', 'editShip.noStore');
  return askedReason(p, g.id, shipKey(address, products), null, say);
}
// The first thing the ship-tos still need, with the ship-to it's about (`ref`: a new ship-to's, a delivery group's Id, or null
// for a line): more moved from a line than it has; then any new ship-to's discount above its delivery fee; then each new
// ship-to's reason, in their order; then, with "Reprice in store", an order's own ship-to the store is still being asked about.
export function shipBlocker(p, d, qtyOf) {
  const moved = movedOf(p, d);
  for (const l of d.lines) if (moved[l.id] > qtyOf(l)) return { ref: null, kind: 'onlyOnOrder', text: t('editExtras.onlyOnOrder', { count: num(qtyOf(l)), name: l.name }) };
  const rs = (p.f?.newShips || []).map((s) => { const r = shipReason(p, d, s, qtyOf); return r && { ref: s.ref, ...r }; });
  const mine = rs.find((r) => r?.kind === 'discountOver') || rs.find(Boolean);
  if (mine) return mine;
  for (const g of d.groups || []) { const r = groupReason(p, d, g, qtyOf); if (r && ASKING.has(r.kind)) return { ref: g.id, ...r }; }
  return null;
}
// Why Preview is off for the ship-tos, or null.
export const shipMissing = (p, d, qtyOf) => shipBlocker(p, d, qtyOf)?.text ?? null;

// ---------- a saved address, by reference ----------
// A new ship-to takes one of the customer's addresses (customerAddresses, csAddresses' entries) only by the reference that
// names it: exactly 'account:shipping' or 'account:billing', or an Id (15 or 18 characters) that is an entry's `ref` or one of
// its `refs` (the entries kept once as the same address: a saved address, the account's, a past ship-to). Anything else (an
// address written out, an object, an Id that isn't one of theirs) is null: Agentforce never writes an address (agent-fill.js).
export const isAddressRef = (ref) => typeof ref === 'string' && (ref === 'account:shipping' || ref === 'account:billing' || ID.test(ref));
export function addressByRef(list, ref) {
  if (!isAddressRef(ref) || !Array.isArray(list)) return null;
  const same = ID.test(ref) ? (x) => typeof x === 'string' && sameId(x, ref) : (x) => x === ref;
  return list.find((a) => a && [a.ref, ...(Array.isArray(a.refs) ? a.refs : [])].some(same)) || null;
}
// A new ship-to at that address: its street, city, state, postal code and country from the record, and `from` its ref. The
// name stays the ship-to's own (the order's ship-to's, or what was typed).
const ADDRESS = ['street', 'city', 'state', 'postalCode', 'country'];
export function useSaved(s, a) {
  for (const k of ADDRESS) s.ship[k] = a[k] ?? '';
  s.from = a.ref;
}
// The new ship-tos Agentforce named an address for before the customer's addresses were read (agent-fill.js applyFill: its
// reference waits in `from`, the address still empty), once they are: each is filled in from its record, or, when it isn't
// one of theirs, left for the person to type, with a note in p.notes. A card typed in since keeps what was typed, and keeps
// `from` only when it's one of theirs. `list` null: they couldn't be read, so each waiting reference is let go, with a note
// that says so (it isn't Agentforce's doing).
export function resolveShipRefs(p, list) {
  const note = (key, s) => { p.notes = [...(p.notes || []), t(key, { name: shipTitle(p, s.ref) })]; };
  for (const s of p?.f?.newShips || []) {
    if (!s.from) continue;
    const a = list ? addressByRef(list, s.from) : null;
    if (ADDRESS.slice(0, 4).some((k) => String(s.ship?.[k] ?? '').trim())) { if (!a) s.from = null; continue; }
    if (a) useSaved(s, a);
    else { s.from = null; note(list ? 'agentFill.addressByRef' : 'agentFill.addressesUnread', s); }
  }
}
// What Agentforce is told about each new ship-to (agent.js): the saved address it was filled from (`from`, its ref), else whether
// its address is complete; how many items move there and how many are added; and the store's checkout for it as it is now,
// from the reason Preview reads (shipReason): 'asking' (ASKING: about to be asked, being asked, priced before its last change
// or asked again at another method; the store is asked by itself a moment after a change), 'priced' (taxed), 'untaxed',
// 'failed' (an error, no API access, or no delivery method there) or 'none' (nothing to ask the store with: no complete
// address or product yet, no web store, or inside Salesforce without API access, where its card hands off).
const STORE_OF = { ...Object.fromEntries([...ASKING].map((k) => [k, 'asking'])), authorize: 'failed', failed: 'failed', noDelivery: 'failed' };
export function shipStates(p, d) {
  const f = p?.f, qtyOf = (l) => intOr(f.qty?.[l.id], l.qty), moves = movesOf(p, d);
  return (f?.newShips || []).map((s) => {
    const r = shipReason(p, d, s, qtyOf), c = p.checkouts?.[s.ref];
    const store = !r || r.kind === 'discountOver' ? (c?.rates?.taxed ? 'priced' : 'untaxed') : STORE_OF[r.kind] || 'none';
    return { ref: s.ref, from: s.from || null, complete: complete(s.ship), moved: moves.filter((m) => m.ref === s.ref).reduce((n, m) => n + m.q, 0),
      added: (f.add || []).filter((a) => a.ship === s.ref).reduce((n, a) => n + intOr(a.quantity, 0), 0), store };
  });
}
