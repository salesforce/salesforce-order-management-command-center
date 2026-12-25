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
// New order on behalf of the customer (the org's Order on Behalf Of flow) on one screen: products on the left, and on the
// right everything that turns them into an order (store, ship-to, delivery, payment, totals, Place order). The agent only
// picks; the app does the rest as things change. The store prices the cart a moment after the products change, and once
// there's a priced cart and a ship-to the checkout starts by itself, takes the address and offers the store's delivery
// methods (with an estimate where the org has one set up). Anything that can't work for this customer is said up front.
import { S, hooks, h, mount, j, act, money, num, problem, unsure, sleep, toast, rowsTable, handOff, handOffCard, shell, weekday, rerender, onKey, focusKey } from './ui.js';
import { refreshCustomer } from './customer.js';
import { comesWith } from './bundle-kit.js';
import { whyNot, makeable, makeProducts, makeNote, priceRange, optionVariant, optionSelects, hitFacts, newStock, askStock, stockBadge as stockOf, skusOf } from './panel-kit.js';
import { hashOf } from './routes.js';
import { untilReady, settled, keptMethod, contactOf } from './ship-checkout.js';
import { t, locale } from './i18n.js';

// A new cart or address gets the store's default delivery method, so the agent's choice is sent again where it's still
// offered (ship-checkout.js keptMethod).
export { keptMethod };

const blankAddress = () => ({ name: '', street: '', city: '', state: '', postalCode: '', country: 'US' });
const blankCard = () => ({ holder: '', number: '', month: '', year: '', cvv: '' });

export function openNew(acc) {
  if (handOff('new')) { if (S.oobo && !S.oobo.away) closeNew(); S.oobo = { acc, away: true }; return; } // inside Salesforce, until API access is allowed
  if (S.oobo?.acc === acc && !S.oobo.placed && !S.oobo.away) return;
  S.oobo = { acc, stores: null, addresses: null, err: null, storeId: null, chosen: false, ownerId: '', lines: [], pq: '', presults: null, cart: null,
    shipSel: 0, ship: blankAddress(), co: null, est: null, card: blankCard(), billSame: true, bill: blankAddress(), confirm: false, placing: false, placed: null,
    error: null, uncertain: null, timer: null, running: false, again: false, searchNote: null, details: new Map(), open: new Set(), method: null, last: null, lastRows: null, folded: new Set(), focus: null,
    stock: newStock(), contact: { firstName: '', lastName: '', email: '', phone: '' }, pay: 'card', expires: '24h', link: null, creating: false, askDisable: false };
  load(S.oobo);
}
// A Pay Now link was made for the cart, or is being made, or may have been (an answer that never came, until a read settles
// it): the cart is what the customer pays, so nothing on the order changes and nothing drops it.
const held = (o) => !!(o.link || o.creating);
// What a held order can't change: a disabled fieldset turns its controls off and leaves the rest (its lines, prices, the
// address) on screen and read out, as `inert` wouldn't. Its box is the section's own (.lock in index.html).
const lock = (o, ...kids) => h('fieldset', { class: 'lock', disabled: held(o) }, ...kids);
// Leaving drops the cart (the store keeps abandoned carts otherwise), unless a link holds it.
export function closeNew() {
  const o = S.oobo;
  if (o) clearTimeout(o.timer);
  if (o?.cart?.id && !o.placed && !held(o)) act({ op: 'cart.discard', storeId: o.storeId, accountId: o.acc, cartId: o.cart.id }).catch(() => null);
  S.oobo = null;
}
async function load(o) {
  try {
    const [st, ad] = await Promise.all([j(`/api/cs/stores?account=${o.acc}`), j(`/api/cs/addresses/${o.acc}`).catch(() => ({ addresses: [] }))]);
    if (S.oobo !== o) return;
    o.stores = st; o.addresses = ad.addresses || [];
    o.contact = contactOf(ad.contact);
    const def = o.addresses.findIndex((a) => a.isDefault);
    pickAddress(o, o.addresses.length ? Math.max(0, def) : 'new');
  } catch (e) { if (S.oobo === o) o.err = problem(e); }
  hooks.render();
  if (S.oobo === o && !o.err && store(o)) stock(o, []);
}

// ---------- which stores can take this order ----------
// A Lightning store needs a price book; a B2CE store (a B2C Commerce site) prices in B2C Commerce. A business account orders
// through a B2B store where it's a buyer (Commerce won't make it a guest buyer); a person orders in a B2C or B2CE store, or a
// B2B store they already buy in. A Lightning store also needs its site Live: Commerce won't make a cart in one that's down.
// A B2C Commerce store has no switch in the org, so one that took no order in 12 months is left out, unless it's theirs.
const business = () => S.cust?.svc?.account?.IsPersonAccount === false || S.cust?.acct?.account?.IsPersonAccount === false;
export function offeredStores(st, biz) {
  return st.stores.filter((s) => (s.pricebooks.length || s.type === 'B2CE') && s.live !== false && (s.ordered !== false || s.id === st.recent)
    && (biz ? s.type === 'B2B' && (s.member || !!st.buyer) : s.type !== 'B2B' || s.member))
    .sort((a, b) => Number(b.id === st.recent) - Number(a.id === st.recent) || Number(b.member) - Number(a.member) || a.name.localeCompare(b.name));
}
const usable = (o) => offeredStores(o.stores, business());
// The store they last ordered in, else one they buy in, else the first that can work. The agent's own pick always stays.
function store(o) {
  const list = usable(o);
  if (!o.chosen || !list.some((s) => s.id === o.storeId)) o.storeId = list[0]?.id ?? null;
  return list.find((s) => s.id === o.storeId) || null;
}
const needOwner = (o) => store(o)?.type === 'B2B' && o.stores.users.length > 0;
// A B2CE order goes to B2C Commerce for a contact (the flow's billing contact), and the flow registers no guest buyer there.
const external = (o) => store(o)?.type === 'B2CE';
// A store with a payment gateway takes the card itself (Commerce won't place an order without an authorization there);
// one without is paid outside the app.
const payByCard = (o) => !!store(o)?.payment && !linkMode(o);
// A store with Pay Now on can send the customer a link to pay on instead (paylink.create); the agent chooses which.
const linkOffered = (o) => !!store(o)?.payLink;
export const usesPayNow = (store, choice) => !!store?.payLink && (!store.payment || choice === 'link');
const linkMode = (o) => usesPayNow(store(o), o.pay);
const EXPIRY = { '24h': 'oobo.linkExpires24h', '3d': 'oobo.linkExpires3d', '7d': 'oobo.linkExpires7d' };

// ---------- what has to happen next, done automatically ----------
const cartKey = (o) => JSON.stringify([o.storeId, o.ownerId, o.lines.map((l) => [l.productId, Number(l.quantity) || 0])]);
const linesOk = (o) => o.lines.length && o.lines.every((l) => Number(l.quantity) >= 1);
const cartFresh = (o) => !!o.cart?.id && o.cart.key === cartKey(o) && !o.cart.busy;
const addrKey = (o) => JSON.stringify([o.ship, external(o) ? o.contact : null]);
const shipReady = (o) => !!(o.ship.street.trim() && o.ship.city.trim() && o.ship.country.trim() && o.ship.postalCode.trim()) && (!external(o) || contactOk(o));
const contactOk = (o) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.contact.email.trim()) && !!o.contact.lastName.trim();
// Products the store wouldn't put in the cart (not in its catalog, or not this customer's to buy), by product Id.
const refused = (o) => new Map(cartFresh(o) ? (o.cart.failed || []).map((f) => [f.productId, f.error]) : []);
const addrDone = (o) => !!o.co?.data && o.co.cartId === o.cart?.id && o.co.addressKey === addrKey(o);
function later(o, ms = 700) { clearTimeout(o.timer); o.timer = setTimeout(() => run(o), ms); }
// One step at a time; a change made while a step runs is picked up when it finishes.
async function run(o) {
  if (o.running) { o.again = true; return; }
  o.running = true;
  try { do { o.again = false; await next(o); } while (o.again && S.oobo === o); }
  finally { o.running = false; }
}
async function next(o) {
  if (S.oobo !== o || o.placing || o.placed || !store(o) || (needOwner(o) && !o.ownerId)) return;
  if (!linesOk(o)) return;
  if (!cartFresh(o)) { if (o.cart?.error && o.cart.key === cartKey(o)) return; await buildCart(o); if (!cartFresh(o)) return; }
  if (refused(o).size) return; // the order would go without them: the agent removes them first
  if (shipReady(o) && !addrDone(o) && !o.co?.busy && !(o.co?.error && o.co.addressKey === addrKey(o) && o.co.cartId === o.cart.id)) await useAddress(o);
}

let pqTimer = null;
function search(o, text) {
  o.pq = text; clearTimeout(pqTimer);
  if (text.trim().length < 2) { o.presults = null; return rerender(); }
  pqTimer = setTimeout(async () => {
    try { const r = await j(`/api/cs/products?${new URLSearchParams({ q: text.trim(), store: o.storeId, account: o.acc })}`); if (S.oobo === o && o.pq === text) { o.presults = r.list; o.searchNote = r.note || null; rerender(); stock(o, skusOf(r.list)); } }
    catch (e) { if (S.oobo === o) { o.error = problem(e); rerender(); } }
  }, 250);
}
function changed(o, ms) { resetCheckout(o); rerender(); later(o, ms); }
// The SKUs on screen: each product's, and every option's of a variation.
// Returns the line it's on (a new one, or the one it was already on, with one more), or null when it can't be added.
function addLine(o, x) {
  if (x.error || !x.productId || held(o)) return null;
  const l = o.lines.find((y) => y.productId === x.productId);
  if (l) l.quantity = String(fit(o, l, (Number(l.quantity) || 0) + step(o, l)));
  else {
    const y = { productId: x.productId, name: x.parentName || x.name, sku: x.sku || x.code, price: x.price, listPrice: x.listPrice ?? null, image: x.image ?? null, quantity: '1',
      rule: x.rule ?? null, options: x.options || [], variants: x.variants || [], values: (x.variants || []).find((v) => v.productId === x.productId)?.values || {},
      parts: x.bundle === 'ok' ? x.parts || [] : null }; // a bundle: the store adds its parts to the cart under it
    y.quantity = String(fit(o, y, 1));
    o.lines.push(y);
  }
  o.pq = ''; o.presults = null; changed(o, 600); stock(o, skusOf([x]));
  // Rows from the catalog fallback don't carry the purchase quantity rule: the details do.
  if (!('rule' in x)) minFromDetails(o, x.productId);
  return l || o.lines.at(-1);
}
// An added hit is gone from the page, so focus goes on to its line's quantity (as productResults in panel-kit.js does).
const addHit = (o, x) => { const l = addLine(o, x); if (l) focusKey(`ol:${l.productId}`); };
function minFromDetails(o, id) {
  details(o, id).then(() => { const y = o.lines.find((z) => z.productId === id), r = o.details.get(id)?.data?.rule;
    if (y && r?.min > Number(y.quantity)) { y.quantity = String(fit(o, y, r.min)); changed(o, 300); } });
}
// Another option of a variation (Order on Behalf Of's variant change, optionVariant): the line becomes that variant, at its price and rule.
function pickOption(o, l, name, value) {
  const v = optionVariant(l, name, value);
  if (!v || v.productId === l.productId || held(o)) return;
  const other = o.lines.find((y) => y !== l && y.productId === v.productId);
  if (other) { other.quantity = String(fit(o, other, (Number(other.quantity) || 0) + (Number(l.quantity) || 0))); o.lines = o.lines.filter((y) => y !== l); }
  else { Object.assign(l, { productId: v.productId, sku: v.sku, price: v.price, listPrice: v.listPrice, values: v.values, rule: null }); minFromDetails(o, v.productId); }
  changed(o); stock(o, [v.sku]);
}
// How many they may buy, from the store's purchase quantity rule when it has one.
const ruleOf = (o, l) => l.rule || o.details.get(l.productId)?.data?.rule || null;
const step = (o, l) => ruleOf(o, l)?.step || 1;
function fit(o, l, q) {
  const r = ruleOf(o, l) || {}, min = r.min || 1, max = r.max || 9999, s = r.step || 1;
  return Math.max(min, Math.min(max, min + Math.round((q - min) / s) * s));
}
const setQty = (o, l, q) => { if (held(o)) return; l.quantity = String(fit(o, l, q)); changed(o); };
// Omnichannel Inventory for the products on screen (askStock in panel-kit.js, shared with every product search), from the
// store's inventory source or the location group the agent picks here.
function stock(o, skus) { const st = o.stock; return askStock(st, o.storeId, skus, () => S.oobo === o && o.stock === st); }
function stockFrom(o, id) {
  o.stock = newStock(id || null, o.stock.groups);
  rerender(); stock(o, skusOf([...o.lines, ...(o.presults || [])]));
}
const stockBadge = (o, sku, want, l = null) => stockOf(o.stock, sku, want, l);

// The product as the store shows it to this customer (csProduct in om-core-commerce.js), loaded once per product.
async function details(o, id) {
  if (o.details.has(id)) return o.details.get(id).promise;
  const d = { loading: true };
  d.promise = j(`/api/cs/product/${id}?${new URLSearchParams({ store: o.storeId, account: o.acc })}`).then((r) => { d.data = r; }, (e) => { d.error = e.message; }).finally(() => { d.loading = false; if (S.oobo === o) rerender(); });
  o.details.set(id, d);
  return d.promise;
}
function toggleDetails(o, l) { if (o.open.has(l.productId)) o.open.delete(l.productId); else { o.open.add(l.productId); details(o, l.productId); } rerender(); }
function removeLine(o, l) {
  if (held(o)) return;
  o.lines = o.lines.filter((x) => x !== l);
  if (!o.lines.length && o.cart?.id) { act({ op: 'cart.discard', storeId: o.storeId, accountId: o.acc, cartId: o.cart.id }).catch(() => null); o.cart = null; o.last = null; o.lastRows = null; }
  changed(o);
}
function chooseStore(o, id) {
  if (held(o)) return;
  if (o.cart?.id) act({ op: 'cart.discard', storeId: o.storeId, accountId: o.acc, cartId: o.cart.id }).catch(() => null);
  Object.assign(o, { storeId: id, chosen: true, ownerId: '', lines: [], presults: null, cart: null, method: null, last: null, lastRows: null, folded: new Set(), focus: null, card: blankCard(), uncertain: null, error: null, searchNote: null, details: new Map(), open: new Set(),
    stock: newStock() });
  resetCheckout(o); rerender(); stock(o, []);
}
function pickAddress(o, i) {
  o.shipSel = i;
  const a = o.addresses[i];
  o.ship = a ? { name: a.name || '', street: a.street || '', city: a.city || '', state: a.state || '', postalCode: a.postalCode || '', country: a.country || 'US' } : blankAddress();
  o.confirm = false;
}
// A different cart needs a new checkout. An address change keeps the checkout and sends it the new address.
function resetCheckout(o) { o.co = null; o.est = null; o.estMissing = null; o.estNote = null; o.confirm = false; }

async function pollCart(o, id) {
  for (let i = 0; i < 6; i++) {
    const c = await j(`/api/cs/cart/${id}`);
    if (c.items.length || i === 5) return c;
    await sleep(800);
  }
}
async function buildCart(o) {
  const key = cartKey(o), prev = o.cart?.id;
  o.cart = { busy: true, key }; o.error = null; resetCheckout(o); rerender();
  try {
    const r = await act({ op: 'cart.build', storeId: o.storeId, accountId: o.acc, ownerId: o.ownerId || undefined, guest: !external(o) && !o.stores.buyer && !o.ownerId,
      replaceCartId: prev || undefined, lines: o.lines.map((l) => ({ productId: l.productId, quantity: Number(l.quantity) })) });
    const data = await pollCart(o, r.cartId);
    if (S.oobo !== o) return;
    o.cart = { id: r.cartId, data, key, failed: r.failed || [] };
  } catch (e) { if (S.oobo === o) o.cart = { error: problem(e), key }; }
  rerender();
  if (S.oobo === o) landFocus(o);
}

// The checkout's steps (waiting while the store works, and until it has methods for the address) are ship-checkout.js's, for
// this store and customer.
const coAt = (o) => ({ storeId: o.storeId, accountId: o.acc });
// The address goes in as it was when it was sent, and the checkout remembers its cart. An answer that arrives after the
// cart, the address or the screen changed is dropped, so the screen never shows a checkout it isn't.
async function useAddress(o) {
  const ship = { ...o.ship }, contact = external(o) ? { ...o.contact } : undefined, key = addrKey(o), cartId = o.cart.id, prev = o.co?.cartId === cartId ? o.co : null;
  const mine = o.co = { ...(prev || {}), cartId, busy: true, error: null, addressKey: prev?.addressKey ?? null };
  const stale = () => S.oobo !== o || o.co !== mine || o.cart?.id !== cartId;
  rerender();
  try {
    let v = prev?.data?.checkoutId ? prev.data : await untilReady(coAt(o), await act({ op: 'checkout.start', storeId: o.storeId, accountId: o.acc, cartId }));
    if (stale()) return;
    mine.data = v;
    v = await settled(coAt(o), await untilReady(coAt(o), await act({ op: 'checkout.update', storeId: o.storeId, accountId: o.acc, checkoutId: v.checkoutId, address: ship, contact })));
    if (stale()) return;
    const keep = keptMethod(v, o.method);
    if (keep) { v = await untilReady(coAt(o), await act({ op: 'checkout.update', storeId: o.storeId, accountId: o.acc, checkoutId: v.checkoutId, deliveryMethodId: keep })); if (stale()) return; }
    o.co = { data: v, cartId, addressKey: key, methodId: keep || (v.groups[0]?.selected ?? null) };
    estimates(o, o.co); recart(o, cartId);
  } catch (e) { if (!stale()) o.co = { ...mine, busy: false, error: problem(e), addressKey: key }; }
  rerender();
  if (S.oobo === o) landFocus(o);
  if (S.oobo === o && addrKey(o) !== key) later(o, 300); // the address changed while it was being sent
}
// Tax and shipping are written onto the cart once the checkout has the address and the method, so the line-by-line
// breakdown (csCart's breakdown, cartBreakdown in om-core-commerce.js) reads the cart again then.
async function recart(o, cartId) {
  try { const c = await j(`/api/cs/cart/${cartId}`); if (S.oobo === o && o.cart?.id === cartId) { o.cart.data = c; rerender(); } } catch { /* the totals from the checkout still stand */ }
}
// What the store's cart holds against what the agent entered: another quantity, or a product they didn't add (a B2C
// Commerce basket left from another screen for the same customer can bring its products along). Refused products are
// told about on their own line.
// A bundle's parts came with it, so only what was entered (the cart's own items, not its parts) is compared.
export function cartMismatch(lines, bd) {
  if (!bd?.lines) return [];
  const got = new Map(), own = bd.lines.filter((x) => !x.partOf);
  for (const x of own) got.set(x.productId, (got.get(x.productId) || 0) + x.quantity);
  const out = lines.filter((l) => got.has(l.productId) && got.get(l.productId) !== Number(l.quantity)).map((l) => ({ name: l.name, want: Number(l.quantity), got: got.get(l.productId) }));
  for (const x of own) if (!lines.some((l) => l.productId === x.productId)) out.push({ name: x.name, want: 0, got: x.quantity });
  return out;
}
// A line's promotions as rows of their own under it: its own first, then its share of each promotion on the order, with
// that promotion's total (of) and how big a part of it this line got (share). Shipping's promotions are shipping's.
export function promoRows(line, order = [], level = null) {
  if (level === 'shipping') return (line.promotions || []).map((x) => ({ ...x, level: 'shipping' }));
  return [...(line.promotions || []).map((x) => ({ ...x, level: 'item' })),
    ...(line.orderShare || []).map((x) => { const o = order.find((p) => p.name === x.name);
      return { ...x, level: 'order', code: o?.code ?? null, of: o?.amount ?? null, share: o?.amount ? Math.round(x.amount / o.amount * 10000) / 10000 : null }; })];
}
// Each promotion on the whole order, with the lines it reached (all of them, or some, as a promotion on outerwear).
export function orderSpread(bd) {
  if (!bd?.order) return [];
  return bd.order.map((p) => { const lines = bd.lines.filter((l) => (l.orderShare || []).some((x) => x.name === p.name)).map((l) => l.name);
    return { ...p, lines, all: lines.length > 0 && lines.length === bd.lines.length }; });
}
// The order under the lines, as a receipt: products at their prices (with what that is below list), the item promotions,
// the promotions on the whole order (where { kind: 'order' } is), shipping (with the fee it would have been when a
// promotion takes it), tax (at its rate when there's one) and the total.
export function receiptRows(bd) {
  if (!bd?.totals) return [];
  const tt = bd.totals, rates = [...new Set([...bd.lines, ...bd.shipping].flatMap((l) => l.tax || []).map((x) => x.rate))];
  return [{ kind: 'products', label: t('oobo.productsAtPrices'), note: tt.savings > 0 ? t('oobo.belowList', { amount: money(tt.savings) }) : null, amount: tt.products },
    ...(tt.promotions ? [{ kind: 'item', label: t('oobo.promotionsOnItems'), amount: tt.promotions }] : []),
    ...(bd.order?.length ? [{ kind: 'order' }] : []),
    ...(bd.shipping.length ? [{ kind: 'shipping', label: t('common.shipping'), was: tt.shippingPromotions ? tt.shippingFee : null, amount: tt.shipping }] : []),
    { kind: 'tax', label: rates.length === 1 && rates[0] != null ? t('oobo.taxAt', { rate: String(Math.round(rates[0] * 10000) / 100) }) : t('common.tax'), amount: tt.tax },
    { kind: 'total', label: t('common.total'), amount: tt.total }];
}
// What the customer saves: below list, and every promotion on items, the order and shipping.
export function savedOf(bd) {
  const tt = bd?.totals;
  return tt ? Math.round((tt.savings - tt.promotions - tt.orderPromotions - tt.shippingPromotions) * 100) / 100 : 0;
}
// How many promotions touch the order, each once however many lines it reached.
export function promoCount(bd) {
  return bd ? new Set([...bd.lines.flatMap((l) => [...l.promotions, ...l.orderShare]), ...bd.shipping.flatMap((x) => x.promotions)].map((x) => x.name)).size : 0;
}
// The order's totals from the breakdown, top to bottom, so they add up: list price and savings when the store's prices
// are lower, products, each product promotion by name, each order-level promotion (with its coupon code), shipping and its
// promotions, tax, total.
export function totalsRows(bd) {
  const tt = bd.totals, byName = (ps) => [...ps.reduce((m, x) => m.set(x.name, (m.get(x.name) || 0) + x.amount), new Map())].map(([n, a]) => [n, Math.round(a * 100) / 100, 'good']);
  return [...(tt.savings > 0 ? [[t('oobo.listPrice'), tt.list], [t('oobo.savings'), -tt.savings, 'good']] : []), [t('common.products'), tt.products], ...byName(bd.lines.flatMap((l) => l.promotions)),
    ...(bd.order || []).map((x) => [x.code ? t('oobo.onOrderCode', { name: x.name, code: x.code }) : t('oobo.onOrder', { name: x.name }), x.amount, 'good']),
    [t('common.shipping'), tt.shippingFee], ...byName(bd.shipping.flatMap((x) => x.promotions)), [t('common.tax'), tt.tax], [t('common.total'), tt.total, 'total']];
}
// A redraw that swaps the control the person used (radios for a busy note, Retry for the radios) drops focus to <body>.
// Whoever started it names where focus goes back; the step that finishes lands it, if nothing else has taken it.
const refocus = (o, ...keys) => { o.refocus = keys; };
function landFocus(o) {
  const keys = o.refocus; o.refocus = null;
  if (!keys || document.activeElement !== document.body) return;
  const methods = [...document.getElementsByName('method')];
  (focusKey(...keys) || methods.find((x) => x.checked) || methods[0] || document.querySelector('#work'))?.focus();
}
async function chooseMethod(o, id) {
  const mine = o.co, cartId = o.cart?.id;
  o.method = { id, name: mine.data?.groups[0]?.methods?.find((m) => m.id === id)?.name ?? null };
  mine.busy = true; mine.error = null; o.confirm = false; rerender();
  const stale = () => S.oobo !== o || o.co !== mine || o.cart?.id !== cartId;
  try { const v = await untilReady(coAt(o), await act({ op: 'checkout.update', storeId: o.storeId, accountId: o.acc, checkoutId: mine.data.checkoutId, deliveryMethodId: id })); if (!stale()) { Object.assign(mine, { data: v, methodId: id }); recart(o, cartId); } }
  catch (e) { if (!stale()) mine.error = problem(e); }
  mine.busy = false; rerender();
  // The busy redraw removed the radios, so focus fell to <body>: back to the chosen method, or to Retry when it failed.
  if (!stale()) { refocus(o, `method:${id}`, 'co:retry'); landFocus(o); }
}
// Delivery estimates from Order Management's Estimate Delivery Date API (csEstimates in om-core-commerce.js), where the org has
// Delivery Estimations set up. Without them, a method shows its fee only, and the note says why.
async function estimates(o, co) {
  const ids = (co.data.groups[0]?.methods || []).map((m) => m.id);
  if (!ids.length) return;
  try { const r = await j(`/api/cs/estimates?${new URLSearchParams({ cart: co.cartId, store: o.storeId, methods: ids.join(',') })}`); if (S.oobo === o && o.co === co) { o.est = r.estimates || {}; o.estMissing = r.missing || {}; o.estNote = r.note || null; rerender(); } }
  catch (e) { if (S.oobo === o && o.co === co) { o.estNote = e.message; rerender(); } }
}
// The API's dates carry no time zone; only the day is shown.
const dayOf = (s) => weekday(String(s).slice(0, 10));
// One method's estimate (csEstimates in om-core-commerce.js, the plan where everything arrives soonest): when it arrives, and when and
// where it ships from; when it splits, each shipment with what's in it.
export function estimateText(e, nameOf = () => null, day = dayOf) {
  if (!e?.from) return null;
  const span = (a, b) => (day(a) === day(b || a) ? day(a) : t('oobo.dateTo', { a: day(a), b: day(b) })), ships = e.shipments || [], where = (x) => x.name || x.location;
  if (ships.length < 2) {
    const ships0 = ships[0] && where(ships[0]), by = e.shipBy && day(e.shipBy);
    return { main: t('oobo.arrives', { span: span(e.from, e.to) }), detail: [by && ships0 ? t('oobo.shipsFrom', { day: by, where: ships0 }) : by ? t('oobo.ships', { day: by }) : ships0 ? t('oobo.fromWhere', { where: ships0 }) : null].filter(Boolean) };
  }
  return { main: t('oobo.arrivesInShipments', { span: span(e.from, e.to), n: ships.length }),
    detail: ships.map((x) => t('oobo.shipmentDetail', { items: x.skus.map((sk) => nameOf(sk.sku) || sk.sku).join(', '), where: where(x), span: span(x.from, x.to) })) };
}

async function place(o) {
  if (!o.confirm || o.placing || o.uncertain || o.co?.cartId !== o.cart?.id) return;
  o.placing = true; o.error = null; rerender();
  let stage = 'place';
  try {
    const id = o.co.data.checkoutId;
    const { total, currency } = o.co.data.totals;
    const approval = { checkoutId: id, total, currency, confirm: true };
    if (payByCard(o) && !o.co.paid) {
      stage = 'pay';
      const r = await act({ op: 'checkout.pay', storeId: o.storeId, accountId: o.acc, ...approval, card: o.card, billing: o.billSame ? o.ship : o.bill });
      o.co.paid = { last4: r.last4 };
      o.card = blankCard(); // card details aren't kept once the gateway has them
    }
    stage = 'place';
    const r = await act({ op: 'checkout.place', storeId: o.storeId, accountId: o.acc, ...approval });
    o.placed = { ref: r.orderReferenceNumber, summary: null, waiting: true, total, currency };
    toast(r.orderReferenceNumber ? t('oobo.orderPlacedRef', { ref: r.orderReferenceNumber }) : t('oobo.orderPlaced'));
    rerender();
    watch(o);
  } catch (e) {
    o.error = problem(e); o.confirm = false;
    // No answer means the card may be authorized, or the order placed, already. Don't offer the same click again until the
    // agent has checked.
    if (unsure(e)) { o.uncertain = stage; if (stage === 'place') refreshCustomer(); }
  }
  o.placing = false; rerender();
}
// A Pay Now link for the cart as it stands (the gate reads the cart's total itself and refuses if it moved). The cart stays
// until the customer pays or the link is disabled or runs out, so nothing on the order changes meanwhile.
async function createLink(o) {
  if (!o.confirm || o.placing || held(o) || o.co?.cartId !== o.cart?.id) return;
  o.placing = true; o.creating = true; o.error = null; rerender();
  try {
    const r = await act({ op: 'paylink.create', storeId: o.storeId, accountId: o.acc, cartId: o.cart.id, checkoutId: o.co.data.checkoutId, expires: o.expires,
      total: o.co.data.totals.total, currency: o.co.data.totals.currency, confirm: true });
    return linkMade(o, r.link);
  } catch (e) {
    o.confirm = false;
    // No answer doesn't mean no link: the order stays held (o.creating) until the customer's links say whether there is one.
    if (unsure(e)) return settleLink(o);
    o.error = /total changed/i.test(e.message) ? t('oobo.linkRepriced') : problem(e);
  }
  o.creating = false; o.placing = false; rerender();
}
function linkMade(o, link) {
  o.link = link; o.creating = false; o.linkUnsure = false; o.askDisable = false;
  toast(t('oobo.linkReady'));
  o.placing = false; rerender(); focusKey('link:url');
  return watchLink(o);
}
// After a create with no answer: the customer's links, as watchLink paces it, until an active link on this cart shows (the
// one made). None yet doesn't mean none: the create may still be committing, so the order stays held for as long as the
// agent is here (o.linkUnsure says so); starting over leaves this cart, and any link on it, as they are.
async function settleLink(o) {
  const cart = o.cart.id, from = Date.now();
  while (S.oobo === o && o.creating) {
    const r = await j(`/api/cs/paylinks/${o.acc}`).catch(() => null);
    if (S.oobo !== o) return;
    const found = (r?.links || []).find((l) => l.cartId === cart && l.status === 'Active');
    if (found) return linkMade(o, await j(`/api/cs/paylink/${found.id}`).catch(() => found));
    if (!o.linkUnsure) { o.linkUnsure = true; o.placing = false; rerender(); }
    await sleep(Date.now() - from < 120e3 ? 5000 : 30000);
  }
}
// Every 5 seconds for the first 2 minutes (the customer is likely paying now), then every 30, until the link isn't active.
async function watchLink(o) {
  const link = o.link, from = Date.now();
  while (S.oobo === o && o.link === link && link.status === 'Active') {
    await sleep(Date.now() - from < 120e3 ? 5000 : 30000);
    if (S.oobo !== o || o.link !== link) return;
    const r = await j(`/api/cs/paylink/${link.id}`).catch(() => null);
    if (r?.url && !link.url) { link.url = r.url; rerender(); }
    if (r?.status && r.status !== link.status) { link.status = r.status; if (/paid|complet/i.test(r.status)) refreshCustomer(); rerender(); }
  }
}
async function disableLink(o) {
  const link = o.link;
  o.placing = true; o.error = null; rerender();
  try { await act({ op: 'paylink.disable', linkId: link.id }); o.link = null; o.confirm = false; o.askDisable = false; toast(t('oobo.linkDisabled')); }
  catch (e) { o.error = problem(e); }
  o.placing = false; rerender();
}
// Starts a new order, once the link has ended; an active link has to be disabled first, as the customer may be paying on it.
// (The cart of a paid link is kept, and an expired or disabled one is dropped.)
function startOver(o) { if (o.link?.status === 'Active') return; S.oobo = null; if (o.cart?.id && o.link?.status !== 'Paid' && !o.creating) act({ op: 'cart.discard', storeId: o.storeId, accountId: o.acc, cartId: o.cart.id }).catch(() => null); openNew(o.acc); hooks.render(); }
// The org's flows create the Order Summary a moment after the order; wait for it so the agent can open it.
async function watch(o) {
  for (let i = 0; i < 15 && S.oobo === o && o.placed.ref; i++) {
    const r = await j(`/api/cs/placed?ref=${encodeURIComponent(o.placed.ref)}`).catch(() => null);
    if (r?.summary) { o.placed.summary = r.summary; break; }
    await sleep(2000);
  }
  o.placed.waiting = false;
  refreshCustomer();
  rerender();
}

// ---------- rendering ----------
const field = (key, value, label, set, attrs = {}) => h('label', { class: ['fld', attrs.grow && 'grow'] }, h('span', label),
  h('input', { type: attrs.type || 'text', value: value ?? '', data: { key }, autocomplete: attrs.autocomplete || 'off', inputmode: attrs.inputmode, maxlength: attrs.maxlength, placeholder: attrs.placeholder,
    oninput: (e) => { set(e.target.value); rerender(); } }));
const busy = (text) => h('p', { class: 'muted small busy-line', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), text);

export function renderNew(el) {
  const o = S.oobo, who = custName() || t('oobo.thisCustomer');
  const head = h('div', { class: 'ws-head' }, h('button', { class: 'ghost', onclick: () => hooks.go(hashOf.customer(o.acc)) }, t('oobo.backArrow')),
    h('div', { class: 'ws-title' }, h('h2', t('oobo.newOrder')), h('span', { class: 'muted' }, t('oobo.forWho', { who }))));
  const wrap = (...kids) => mount(el, h('section', { class: 'ws oobo' }, head, kids));
  if (o.away) return wrap(handOffCard('new', t('oobo.newOrder'), hashOf.newOrder(o.acc)));
  if (o.err) return wrap(h('div', { class: 'err' }, o.err));
  if (!o.stores) return wrap(h('div', { class: 'card' }, h('div', { class: 'sk line w40' }), h('div', { class: 'sk line' })));
  if (o.placed) return wrap(placedCard(o));
  const s = store(o);
  if (!o.stores.available || !s) return wrap(h('div', { class: 'card empty' }, h('p', h('b', t('oobo.noStore'))),
    h('p', { class: 'muted' }, business() ? t('oobo.noStoreBusiness')
      : t('oobo.noStorePerson'))));
  wrap(o.error ? h('div', { class: 'err', role: 'alert' }, o.error) : null,
    h('div', { class: 'compose' }, products(o, s), summary(o, s)));
}

// ---------- left: what they're ordering ----------
const custName = () => S.cust?.svc?.account?.Name || S.cust?.acct?.account?.Name || null;
// An image that won't load (inside Salesforce the page loads images only from the org's CSP Trusted Sites) leaves the
// placeholder, not a broken icon.
const noThumb = () => h('span', { class: 'thumb none', 'aria-hidden': 'true' });
const thumb = (url, alt = '') => (url ? h('img', { class: 'thumb', src: url, alt, loading: 'lazy', onerror: (e) => e.target.replaceWith(noThumb()) }) : noThumb());
// Why a search result can't be added is whyNot (panel-kit.js), which Edit, Swap and Exchange share. A B2C Commerce product
// Salesforce has no product for is shown as any other, and a click makes its products first (makeable, makeProducts).
function products(o, s) {
  const items = o.cart?.data?.items?.filter((i) => !i.Type || i.Type === 'Product') || [], priced = cartFresh(o), no = refused(o), miss = priced ? cartMismatch(o.lines, o.cart.data.breakdown) : [];
  const bd = priced ? o.cart.data.breakdown : null;
  const priceOf = (l) => items.find((i) => i.Product2Id === l.productId && !i.ParentCartItemId), bdOf = (l) => bd?.lines.find((x) => x.productId === l.productId && !x.partOf) || null;
  // A bundle's parts with a price of their own (an add-on) come under it, so what's on screen adds up to the cart's total.
  const pricedParts = (b) => (b ? bd.lines.filter((x) => x.partOf === b.id && lineTotal(x) > 0) : []);
  return h('section', { class: 'card picks-pane', 'aria-label': t('common.products') },
    h('h3', { class: 'pn-h' }, h('span', { class: 'pn-n', 'aria-hidden': 'true' }, '1'), t('oobo.chooseProducts')),
    lock(o, h('div', { class: 'addline' },
      h('label', { class: 'fld grow' }, h('span', t('oobo.addProductsFrom', { store: s.name })), h('input', { type: 'search', value: o.pq, data: { key: 'oq' }, placeholder: t('oobo.searchPlaceholder'), autocomplete: 'off', oninput: (e) => search(o, e.target.value) })),
      o.presults ? h('ul', { class: 'presults', role: 'listbox', 'aria-label': t('oobo.addProductsFrom', { store: s.name }) }, o.presults.length ? o.presults.map((x, i) => { const why = whyNot(x, s), mk = !!why && makeable(x, s), shut = !!why && !mk;
        // Keyed, and enabled while its products are made, so a redraw gives it its focus back (as productResults' hits are).
        return h('li', h('button', { class: ['presult', shut && 'unsold'], data: { key: `hit:${x.productId || x.sku || i}` }, disabled: shut, 'aria-disabled': x.making ? 'true' : null, 'aria-busy': x.making ? 'true' : null,
          onclick: () => (mk ? makeProducts(x, { store: o.storeId, account: o.acc }, () => S.oobo === o && o.storeId === s.id, (y) => addHit(o, y)) : addHit(o, x)) },
          thumb(x.image), h('span', { class: 'pr-main' }, h('b', x.parentName || x.name),
            h('span', { class: 'muted small' }, hitFacts(x)),
            makeNote(x) || (shut ? h('span', { class: 'err-inline small' }, why) : stockBadge(o, x.sku, null, x.bundle === 'ok' ? x : null))),
          h('span', { class: 'price' }, shut ? '' : priceRange(x), !shut && x.listPrice > x.price ? h('s', { class: 'muted small' }, money(x.listPrice)) : null))); }) : h('li', { class: 'muted' }, t('oobo.noMatch'))) : null),
    o.searchNote ? h('p', { class: 'muted small' }, o.searchNote) : null,
    o.lines.length ? tableBar(o, bd) : null,
    o.lines.length ? h('div', { class: 'lwrap' }, h('table', { class: ['lines', 'priced', o.focus && 'focused'] }, h('thead', h('tr', h('th', { class: 'tg' }), h('th', t('oobo.line')), h('th', t('common.qty')), h('th', { class: 'r' }, t('oobo.price')),
        h('th', { class: 'r' }, t('oobo.discounts')), h('th', { class: 'r c-tax' }, t('common.tax')), h('th', { class: 'r' }, t('oobo.theyPay')))),
      h('tbody', [...o.lines.flatMap((l) => {
        const p = priced ? priceOf(l) : null, unit = p?.SalesPrice ?? p?.ListPrice ?? l.price, amount = p ? p.TotalPriceAfterAllAdjustments ?? p.TotalPrice : unit * (Number(l.quantity) || 0);
        const promo = Number(p?.TotalPromoAdjustmentAmount || p?.TotalAdjustmentAmount || 0), d = o.details.get(l.productId), r = ruleOf(o, l), isOpen = o.open.has(l.productId), why = no.get(l.productId), b = bdOf(l);
        const rows = b ? promoRows(b, bd?.order) : [], shown = rows.length && !o.folded.has(l.productId), off = b ? sumAmt([...b.promotions, ...b.orderShare]) : promo, tax = b ? sumAmt(b.tax) : 0;
        return [h('tr', { class: ['lrow', why && 'refused'] },
          h('td', { class: 'tg' }, rows.length ? foldButton(o, l.productId, shown, l.name) : null),
          h('td', h('div', { class: 'pline' }, thumb(l.image || d?.data?.image, l.name), h('div', h('b', l.name), !shown && rows.length ? h('span', { class: 'count' }, t('oobo.nPromotions', { n: rows.length })) : null,
            h('div', { class: 'muted small' }, [l.sku, r && t('oobo.buy', { rule: [r.min > 1 && t('oobo.atLeast', { n: String(r.min) }), r.step > 1 && t('oobo.inSteps', { n: String(r.step) }), r.max && t('oobo.upTo', { n: String(r.max) })].filter(Boolean).join(', ') })].filter(Boolean).join('. ')),
            optionPicker(o, l), l.parts?.length ? h('div', { class: 'muted small' }, comesWith(l.parts)) : null,
            stockBadge(o, l.sku, Number(l.quantity), l),
            h('button', { class: 'link small', 'aria-expanded': String(isOpen), onclick: () => toggleDetails(o, l) }, isOpen ? t('oobo.hideDetails') : t('common.details'))))),
          h('td', h('div', { class: 'stepper' },
            h('button', { type: 'button', class: 'st-b', 'aria-label': t('oobo.fewer', { name: l.name }), disabled: Number(l.quantity) <= (r?.min || 1), onclick: () => setQty(o, l, Number(l.quantity) - step(o, l)) }, '−'),
            h('input', { type: 'text', inputmode: 'numeric', class: 'num', value: l.quantity, data: { key: `ol:${l.productId}` }, 'aria-label': t('oobo.quantityOf', { name: l.name }),
              oninput: (e) => { l.quantity = e.target.value.replace(/\D/g, ''); changed(o, 900); }, onchange: (e) => setQty(o, l, Number(e.target.value) || 1) }),
            h('button', { type: 'button', class: 'st-b', 'aria-label': t('oobo.more', { name: l.name }), disabled: !!r?.max && Number(l.quantity) >= r.max, onclick: () => setQty(o, l, Number(l.quantity) + step(o, l)) }, '+')),
            h('button', { class: 'link small rm', 'aria-label': t('oobo.removeName', { name: l.name }), onclick: () => removeLine(o, l) }, t('oobo.remove'))),
          h('td', { class: 'r' }, b?.list ? [h('s', { class: 'was' }, money(b.list)), ' '] : null, money(unit), !p ? h('div', { class: 'muted small' }, t('oobo.listPriceLower')) : null),
          h('td', { class: 'r' }, off ? money(off) : h('span', { class: 'muted' }, '—')),
          h('td', { class: 'r c-tax' }, taxCell(b)),
          h('td', { class: 'r' }, h('b', { class: 'pays' }, money(b ? lineTotal(b) : amount)), tax ? h('div', { class: 'muted small narrow-tax' }, t('oobo.inclTax', { amount: money(tax) })) : null)),
          ...(shown ? rows.map((x) => promoRow(o, x, l.name)) : []),
          ...pricedParts(b).map((x) => h('tr', { class: 'lpart' }, h('td', { class: 'tg' }), h('td', h('span', { class: 'muted' }, t('oobo.withLine', { name: x.name, line: l.name }))), h('td', num(x.quantity)),
            h('td', { class: 'r' }, money(x.unit)), h('td', { class: 'r' }, sumAmt([...x.promotions, ...x.orderShare]) ? money(sumAmt([...x.promotions, ...x.orderShare])) : h('span', { class: 'muted' }, '—')),
            h('td', { class: 'r c-tax' }, taxCell(x)), h('td', { class: 'r' }, money(lineTotal(x))))),
          why ? h('tr', { class: 'refused-why' }, h('td', { colspan: '7' }, h('span', { class: 'err-inline small' }, t('oobo.wontSell', { why })))) : null,
          isOpen ? h('tr', { class: 'pdetail' }, h('td', { colspan: '7' }, productDetail(d, l))) : null];
      }), ...shipLines(o, priced)]),
      receiptFoot(o, bd))) : h('div', { class: 'empty' }, h('p', t('oobo.searchToStart'))),
    bd && o.lines.length ? say(o, bd) : null,
    miss.length ? h('div', { class: 'err', role: 'alert' }, t('oobo.cartDiffers', { items: miss.map((x) => t('oobo.cartDiffersItem', { name: x.name, got: String(x.got), want: String(x.want) })).join('; ') }),
      h('div', { class: 'row' }, h('button', { onclick: () => { o.cart = { id: o.cart.id, key: null }; changed(o, 0); } }, t('oobo.rebuildCart')))) : null,
    o.cart?.busy ? busy(t('oobo.pricing', { store: s.name })) : null,
    o.cart?.error ? h('div', { class: 'err' }, t('oobo.cantPrice', { error: o.cart.error }), h('div', { class: 'row' }, h('button', { data: { key: 'cart:retry' }, onclick: () => { refocus(o, 'cart:retry'); o.cart = null; run(o); } }, t('common.tryAgain')))) : null,
    priced && !no.size ? h('p', { class: 'muted small' }, t('oobo.pricesFrom', { store: s.name })) : null));
}
// Each line's promotions are rows under it (promoRows), edged in their level's color: green for the item's own, violet for
// its share of a promotion on the whole order (with how big a part it got), blue for shipping's. A line lists only what
// touched it, so the table grows down, however many promotions there are. The order's promotions sit once in the
// footer, each with the lines it reached; picking one there, or any share above, lights up every share of it.
const sumAmt = (xs) => Math.round(xs.reduce((a, x) => a + x.amount, 0) * 100) / 100;
const lineTotal = (b) => Math.round((b.total + sumAmt(b.tax)) * 100) / 100;
function taxCell(b) {
  if (!b?.tax?.length) return h('span', { class: 'muted', title: b ? t('oobo.noTaxLine') : t('oobo.onceCartPriced') }, '—');
  return h('span', { title: b.tax.map((x) => (x.rate != null ? t('oobo.taxAmountAt', { amount: money(x.amount), rate: String(Math.round(x.rate * 10000) / 100) }) : money(x.amount))).join(', ') }, money(sumAmt(b.tax)));
}
const focusOn = (o, name) => () => { o.focus = o.focus === name ? null : name; rerender(); };
function foldButton(o, id, shown, name) {
  return h('button', { class: 'fold', 'aria-expanded': String(!!shown), 'aria-label': t(shown ? 'oobo.hidePromos' : 'oobo.showPromos', { name }), onclick: () => { shown ? o.folded.add(id) : o.folded.delete(id); rerender(); } }, h('i'));
}
function promoRow(o, x, lineName) {
  const why = x.level === 'item' ? t('oobo.onThisItem') : x.level === 'shipping' ? t('oobo.onShipping') : x.share != null ? t('oobo.itsShareOf', { amount: money(-x.of), pct: String(Math.round(x.share * 100)) }) : t('oobo.itsShare');
  const go = focusOn(o, x.name);
  return h('tr', { class: ['sub', x.level, o.focus === x.name && 'lit'], tabindex: '0', onclick: go, onkeydown: onKey(go), 'aria-label': t('oobo.promoOnLine', { name: x.name, line: lineName, amount: money(x.amount) }) },
    h('td', { class: 'tg' }), h('td', { colspan: '3' }, h('span', { class: 'nm' }, x.code ? [h('span', { class: 'code' }, x.code), ' '] : null, x.name), h('span', { class: 'why' }, why)),
    h('td', { class: 'r' }, x.level === 'order' && x.share != null ? h('span', { class: 'part', 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.min(100, x.share * 100)}%` } })) : null, h('span', { class: `off-${x.level}` }, money(x.amount))),
    h('td', { class: 'c-tax' }), h('td'));
}
// Above the lines: how many items and promotions, fold every line to its totals or open them all, and what each color means.
function tableBar(o, bd) {
  const ids = [...o.lines.map((l) => l.productId), 'ship'], n = promoCount(bd);
  const keys = bd ? [bd.lines.some((l) => l.promotions.length) && ['item', t('oobo.legendItem')], bd.order?.length && ['order', t('oobo.legendOrder')], bd.shipping.some((x) => x.promotions.length) && ['shipping', t('common.shipping')]].filter(Boolean) : [];
  return h('div', { class: 'lbar' },
    h('span', { class: 'muted' }, bd ? t('oobo.itemsAndPromos', { items: t('common.nItems', { n: o.lines.length }), promos: t('oobo.nPromotions', { n }) }) : t('common.nItems', { n: o.lines.length })),
    n ? [h('button', { class: 'link', onclick: () => { o.folded = new Set(); rerender(); } }, t('oobo.showEvery')),
      h('button', { class: 'link', onclick: () => { o.folded = new Set(ids); rerender(); } }, t('oobo.onlyLines'))] : null,
    keys.length ? h('span', { class: 'legend', 'aria-label': t('oobo.colors') }, keys.map(([k, label]) => h('span', h('i', { class: `k-${k}` }), label))) : null);
}
// Under the lines, the order as a receipt (receiptRows), its promotions on the whole order in it once each, with the lines
// each reached. The amounts line up under what they pay.
function receiptFoot(o, bd) {
  const rows = receiptRows(bd);
  if (!rows.length) return null;
  const row = (cls, label, note, amount) => h('tr', { class: cls }, h('td', { class: 'tg' }), h('td', { colspan: '2' }, label), h('td', { class: 'r', colspan: '2' }, note ? h('span', { class: 'muted' }, note) : null),
    h('td', { class: 'c-tax' }), h('td', { class: 'r' }, amount));
  return h('tfoot', rows.flatMap((r) => {
    if (r.kind === 'products') return row('first', r.label, r.note, money(r.amount));
    if (r.kind === 'item') return row(null, r.label, null, h('span', { class: 'off-item' }, money(r.amount)));
    if (r.kind === 'shipping') return row(null, r.label, null, r.was != null ? [h('s', { class: 'was' }, money(r.was)), ' ', money(r.amount)] : money(r.amount));
    if (r.kind === 'total') return row('total', r.label, null, money(r.amount));
    if (r.kind !== 'order') return row(null, r.label, null, money(r.amount));
    return [h('tr', { class: 'ohd' }, h('td', { class: 'tg' }), h('td', { colspan: '6' }, t('oobo.wholeOrderSpread'))),
      ...orderSpread(bd).map((p) => { const go = focusOn(o, p.name);
        return h('tr', { class: ['op', o.focus === p.name && 'lit'], tabindex: '0', onclick: go, onkeydown: onKey(go) },
          h('td', { class: 'tg' }), h('td', { colspan: '4' }, h('span', { class: 'nm' }, p.code ? [h('span', { class: 'code' }, p.code), ' '] : null, h('b', p.name)),
            h('span', { class: 'why' }, p.all ? t('oobo.spreadAll', { n: p.lines.length }) : p.lines.length ? t('oobo.spreadOver', { lines: p.lines.join(', ') }) : t('oobo.onTheOrder'))),
          h('td', { class: 'c-tax' }), h('td', { class: 'r' }, h('span', { class: 'off-order' }, money(p.amount)))); })];
  }));
}
// Under the table, in a sentence: what they save, or what the picked promotion on the order took and how it was shared.
function say(o, bd) {
  const p = o.focus && orderSpread(bd).find((x) => x.name === o.focus), saved = savedOf(bd);
  const text = p ? t(p.code ? 'oobo.sayPromoCode' : 'oobo.sayPromo', { code: p.code, name: p.name, amount: money(-p.amount) })
    : [saved > 0 && t('oobo.saves', { who: custName() || t('oobo.theCustomer'), amount: money(saved) }), bd.order?.length && t('oobo.pickPromo')].filter(Boolean).join(' ');
  return text ? h('p', { class: 'say', 'aria-live': 'polite' }, text) : null;
}
// Shipping as the cart holds it (a charge line, once the checkout has a delivery method): its fee, tax and what it comes
// to, with its promotions as rows under it.
function shipLines(o, priced) {
  const bd = priced ? o.cart.data.breakdown : null, method = o.co?.data?.groups?.[0]?.methods?.find((m) => m.id === o.co.methodId)?.name;
  return (bd?.shipping || []).flatMap((x) => { const rows = promoRows(x, [], 'shipping'), shown = rows.length && !o.folded.has('ship');
    return [h('tr', { class: 'lrow shipline' },
      h('td', { class: 'tg' }, rows.length ? foldButton(o, 'ship', shown, t('oobo.shippingName')) : null),
      h('td', h('div', { class: 'pline' }, h('span', { class: 'thumb none', 'aria-hidden': 'true' }), h('div', h('b', t('common.shipping')), !shown && rows.length ? h('span', { class: 'count' }, t('oobo.nPromotions', { n: rows.length })) : null, h('div', { class: 'muted small' }, method || x.name)))),
      h('td'), h('td', { class: 'r' }, money(x.fee)), h('td', { class: 'r' }, rows.length ? money(sumAmt(rows)) : h('span', { class: 'muted' }, '—')), h('td', { class: 'r c-tax' }, taxCell(x)), h('td', { class: 'r' }, h('b', money(lineTotal(x))))),
      ...(shown ? rows.map((r) => promoRow(o, r, t('oobo.shippingName'))) : [])]; });
}
const optionPicker = (o, l) => optionSelects(l, (name, value) => pickOption(o, l, name, value));
function productDetail(d, l) {
  if (!d || d.loading) return h('div', { class: 'sk line w60' });
  if (d.error) return h('p', { class: 'muted small' }, t('oobo.detailsUnavailable', { error: d.error }));
  const x = d.data;
  return h('div', { class: 'pd' }, x.image ? h('img', { class: 'pd-img', src: x.image, alt: x.imageAlt || x.name || l.name, loading: 'lazy', onerror: (e) => e.target.remove() }) : null,
    h('div', { class: 'pd-main' },
      x.category?.length ? h('p', { class: 'muted small' }, x.category.join(' › ')) : null,
      x.description ? h('p', x.description) : h('p', { class: 'muted' }, t('oobo.noDescription')),
      rowsTable([[t('oobo.theirPrice'), x.price?.unit != null ? money(x.price.unit) : '—'], ...(x.price?.list != null && x.price.list !== x.price.unit ? [[t('oobo.listPrice'), money(x.price.list)]] : []),
        ...(x.rule ? [[t('oobo.theyCanBuy'), [x.rule.min && t('oobo.atLeast', { n: String(x.rule.min) }), x.rule.step > 1 && t('oobo.inStepsOf', { n: String(x.rule.step) }), x.rule.max && t('oobo.upTo', { n: String(x.rule.max) })].filter(Boolean).join(', ') || t('oobo.anyAmount')]] : []),
        [t('oobo.sku'), x.sku || l.sku || '—'],
        ...(x.variants?.length > 1 ? x.variants.map((v) => [Object.values(v.values).join(', ') || v.sku, t('oobo.priceSku', { price: v.price ? money(v.price) : '—', sku: v.sku })]) : [])])));
}

// ---------- right: turning it into an order ----------
// The checkout's totals, else the cart's. While the store re-prices, the last checkout totals stay up, marked as updating,
// rather than blinking out and back; Place order still waits for the new ones.
export function shownTotals({ t: tt, cart, last, working }) {
  if (tt) return { kind: 'checkout', t: tt, stale: false };
  if (working && last) return { kind: 'checkout', t: last, stale: true };
  return cart ? { kind: 'cart', cart, stale: false } : { kind: 'none', stale: false };
}
export const checkoutAmount = (amount, currency) => money(amount, currency ?? undefined);
const stepH = (n, label) => h('h3', { class: 'pn-h' }, h('span', { class: 'pn-n', 'aria-hidden': 'true' }, String(n)), label);
function summary(o, s) {
  const list = usable(o), co = o.co?.data && o.co.cartId === o.cart?.id ? o.co.data : null, done = addrDone(o) && !o.co?.busy, method = done && o.co.methodId;
  const card = payByCard(o), cardOk = !card || o.co?.paid || (o.card.holder && o.card.number && o.card.month && o.card.year && o.card.cvv && (o.billSame || (o.bill.street && o.bill.city)));
  // Totals count only once the checkout has this address and method; until then the last ones show, as updating.
  const tot = done ? co?.totals : null, cart = o.cart?.data?.cart, errs = co?.errors || [];
  if (tot) o.last = tot;
  const working = linesOk(o) && !(needOwner(o) && !o.ownerId) && !o.cart?.error && !o.co?.error && !refused(o).size && (!cartFresh(o) || (shipReady(o) && !done));
  const shown = shownTotals({ tot: tot, cart, last: o.last, working }), offered = co?.groups[0]?.methods || [], bd = o.cart?.data?.breakdown;
  const money = (value) => checkoutAmount(value, shown.t?.currency);
  // The line-by-line totals once the cart has caught up with the checkout (the same total); the checkout's own until then.
  const rows = shown.kind === 'checkout' && !shown.stale && bd && bd.totals.total === shown.t.total ? totalsRows(bd) : null;
  if (rows) o.lastRows = rows;
  const gone = done && o.method && o.co.methodId !== o.method.id && !offered.some((m) => m.id === o.method.id || (o.method.name && m.name === o.method.name));
  // What still stands between the agent and Place order, in the order they'd do it.
  const todo = [!o.lines.length && t('oobo.todoAdd'), needOwner(o) && !o.ownerId && t('oobo.todoWho'), o.lines.length && !cartFresh(o) && t('oobo.todoPrices'),
    refused(o).size && t('oobo.todoRemove'), cartFresh(o) && cartMismatch(o.lines, o.cart?.data?.breakdown).length && t('oobo.todoRebuild'),
    external(o) && !contactOk(o) && t('oobo.todoContact'), !shipReady(o) && t('oobo.todoShip'), shipReady(o) && cartFresh(o) && !refused(o).size && !done && t('oobo.todoDelivery'), done && !method && t('oobo.todoMethod'),
    errs.length && t('oobo.todoCheckout'), !cardOk && t('oobo.todoCard')].filter(Boolean);
  const ready = !todo.length && !!tot;
  return h('aside', { class: 'card sum', 'aria-label': t('common.order') },
    h('section', stepH(2, t('common.store')), lock(o,
      list.length > 1 ? h('select', { 'aria-label': t('common.store'), onchange: (e) => chooseStore(o, e.target.value) },
        list.map((x) => h('option', { value: x.id, selected: x.id === s.id }, t(x.member ? 'oobo.storeOptionMember' : 'oobo.storeOption', { name: x.name, type: x.type || t('oobo.storeFallback') })))) : h('p', h('b', s.name), h('span', { class: 'muted' }, ` ${s.type || ''}`)),
      needOwner(o) ? h('label', { class: 'fld' }, h('span', t('oobo.orderFor')), h('select', { 'aria-label': t('oobo.buyerUser'), onchange: (e) => { o.ownerId = e.target.value; changed(o, 0); } },
        [h('option', { value: '' }, t('oobo.chooseBuyer')), ...o.stores.users.map((u) => h('option', { value: u.id, selected: u.id === o.ownerId }, `${u.name} (${u.username})`))])) : null,
      h('p', { class: 'muted small' }, s.type === 'B2CE' ? t('oobo.b2ceNote')
        : o.stores.buyer || s.member ? t('oobo.alreadyBuy') : t('oobo.guestBuyer')),
      o.stock.groups.length ? h('label', { class: 'fld' }, h('span', t('oobo.checkStockIn')), h('select', { 'aria-label': t('oobo.checkStockIn'), onchange: (e) => stockFrom(o, e.target.value) },
        [!o.stock.at ? h('option', { value: '' }, t('oobo.chooseLocationGroup')) : null, ...o.stock.groups.map((g) => h('option', { value: g.id, selected: g.id === o.stock.at?.id }, g.name))])) : null,
      o.stock.at && o.stock.at.from !== 'chosen' ? h('p', { class: 'muted small' }, t(o.stock.at.from === 'store' ? 'oobo.oiFromStore' : 'oobo.oiFromSetup')) : null,
      o.stock.note ? h('p', { class: 'muted small' }, o.stock.note) : null)),
    h('section', stepH(3, t('oobo.shipTo')), lock(o, shipTo(o), external(o) ? contactFields(o) : null)),
    h('section', stepH(4, t('oobo.delivery')), lock(o,
      !cartFresh(o) || !shipReady(o) ? h('p', { class: 'muted small' }, t('oobo.deliveryWait'))
        : o.co?.busy ? busy(t('oobo.gettingDelivery'))
        : o.co?.error ? h('div', { class: 'err' }, o.co.error, h('div', { class: 'row' }, h('button', { data: { key: 'co:retry' }, onclick: () => { refocus(o, 'co:retry'); o.co = null; run(o); } }, t('common.tryAgain'))))
        : co && done ? (co.groups[0]?.methods || []).length ? h('div', { class: 'methods', role: 'radiogroup', 'aria-label': t('common.deliveryMethod') }, co.groups[0].methods.map((m) => h('label', { class: ['addr-opt', o.co.methodId === m.id && 'on'] },
            h('input', { type: 'radio', name: 'method', data: { key: `method:${m.id}` }, checked: o.co.methodId === m.id, disabled: o.co.busy, onchange: () => chooseMethod(o, m.id) }),
            methodMain(o, m), h('span', { class: 'fee' }, money(m.fee))))) : h('p', { class: 'muted' }, t('oobo.noDelivery'))
          : null,
      gone ? h('p', { class: 'muted small' }, t('oobo.methodGone', { name: o.method.name || t('oobo.theMethod') })) : null,
      done && o.estNote && !Object.keys(o.est || {}).length && !Object.keys(o.estMissing || {}).length ? h('p', { class: 'muted small' }, t('oobo.noEstimate', { note: o.estNote })) : null,
      errs.length ? h('div', { class: 'err' }, errs.join(' ')) : null)),
    h('section', stepH(5, t('common.payment')), payment(o, card)),
    h('section', { class: ['totals', shown.stale && 'stale'], 'aria-busy': String(shown.stale) },
      rowsTable((rows || (shown.stale && o.lastRows)) ? (rows || o.lastRows).map(([k, v, kind]) => [k, kind === 'total' ? h('b', money(v)) : kind === 'good' ? h('span', { class: 'good' }, money(v)) : money(v)])
        : shown.kind === 'checkout' ? [[t('common.products'), money(shown.t.products)], [t('common.shipping'), money(shown.t.charges)], [t('common.tax'), money(shown.t.tax)], [t('common.total'), h('b', money(shown.t.total))]]
        : shown.kind === 'cart' ? [[t('common.products'), money(cart.TotalProductAmount)], ...(Number(cart.TotalPromoAdjustmentAmount || 0) ? [[t('oobo.promotions'), h('span', { class: 'good' }, money(cart.TotalPromoAdjustmentAmount))]] : []), [t('oobo.shippingAndTax'), h('span', { class: 'muted' }, t('oobo.onceKnowsShip'))]]
        : [[t('common.total'), h('span', { class: 'muted' }, '—')]]),
      shown.stale ? h('p', { class: 'muted small', role: 'status' }, t('oobo.updatingTotals')) : null),
    o.uncertain ? h('div', { class: 'err', role: 'alert' }, o.uncertain === 'pay'
      ? t('oobo.payUnsure')
      : t('oobo.placeUnsure'),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', onchange: (e) => { if (e.target.checked) { o.uncertain = null; rerender(); } } }), ' ', t('oobo.iChecked'))) : null,
    o.linkUnsure ? h('div', { class: 'err', role: 'alert' }, t('oobo.linkUnsure')) : null,
    // The footer, as every action's: what's next (or the customer's agreement), then the main button.
    h('div', { class: 'pv-foot oo-foot' },
      o.link || o.linkUnsure ? h('p', { class: 'muted small' }, t('oobo.linkLocked'))
        : ready ? h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: o.confirm, onchange: (e) => { o.confirm = e.target.checked; rerender(); } }), ' ', t(linkMode(o) ? 'oobo.linkOnce' : 'oobo.confirmed', { total: money(tot.total) }))
        : h('p', { class: 'muted small todo' }, t('oobo.next', { step: todo[0] || t('oobo.todoWorking') })),
      o.link ? (o.link.status === 'Active' ? null : h('button', { class: 'big', onclick: () => startOver(o) }, t('oobo.startOver')))
        : o.linkUnsure ? h('button', { class: 'big', onclick: () => startOver(o) }, t('oobo.startOver'))
        : h('button', { class: 'primary big place', disabled: !ready || !o.confirm || o.placing || !!o.uncertain, onclick: () => (linkMode(o) ? createLink(o) : place(o)) },
          o.placing ? t(linkMode(o) ? 'oobo.creatingLink' : 'oobo.placing') : tot && ready ? t(linkMode(o) ? 'oobo.createLinkTotal' : 'oobo.placeOrderTotal', { total: money(tot.total) }) : t(linkMode(o) ? 'oobo.createLink' : 'oobo.placeOrder'))));
}

// A delivery method: its name, when it arrives and from where (or why there's no date), and its carrier.
function methodMain(o, m) {
  const names = new Map(o.lines.flatMap((l) => [[l.sku, l.name], ...(l.variants || []).map((v) => [v.sku, l.name])]));
  const est = estimateText(o.est?.[m.id], (sku) => names.get(sku)), why = !est && o.estMissing?.[m.id];
  return h('span', { class: 'm-main' }, h('b', m.name), h('span', { class: 'muted small' }, [est?.main, m.carrier].filter(Boolean).join('. ')),
    (est?.detail || []).map((d) => h('span', { class: 'muted small' }, d)), why ? h('span', { class: 'muted small' }, t('oobo.noDate', { why })) : null);
}
function shipTo(o) {
  const opts = o.addresses || [];
  const pick = (i) => { pickAddress(o, i); if (i !== 'new') refocus(o, `shipto:${i}`); rerender(); later(o, 200); };
  return [
    opts.length ? h('div', { class: 'addrs', role: 'radiogroup', 'aria-label': t('oobo.shipTo') }, [...opts.map((a, i) => h('label', { class: ['addr-opt', o.shipSel === i && 'on'] },
      h('input', { type: 'radio', name: 'shipto', data: { key: `shipto:${i}` }, checked: o.shipSel === i, onchange: () => pick(i) }),
      h('span', h('b', a.source || t('oobo.saved')), a.isDefault ? h('span', { class: 'muted' }, t('oobo.defaultSuffix')) : null, h('br'), [a.street, [a.city, a.state].filter(Boolean).join(', '), a.postalCode].filter(Boolean).join(', ')))),
      h('label', { class: ['addr-opt', o.shipSel === 'new' && 'on'] }, h('input', { type: 'radio', name: 'shipto', data: { key: 'shipto:new' }, checked: o.shipSel === 'new', onchange: () => pick('new') }), h('span', h('b', t('oobo.somewhereElse'))))]) : null,
    o.shipSel === 'new' ? h('div', { class: 'addr' }, [['name', t('common.name')], ['street', t('common.street')], ['city', t('common.city')], ['state', t('common.state')], ['postalCode', t('common.postalCode')], ['country', t('common.country')]].map(([k, label]) =>
      field(`ship:${k}`, o.ship[k], label, (v) => { o.ship[k] = v; o.confirm = false; later(o, 1200); }, { grow: k === 'street' }))) : null];
}

// B2C Commerce takes the order for this contact (the checkout's contactInfo), filled in from the account.
function contactFields(o) {
  const set = (k) => (v) => { o.contact[k] = v; o.confirm = false; later(o, 1200); };
  return [h('p', { class: 'muted small' }, t('oobo.contactFor')),
    h('div', { class: 'addr' }, field('ct:firstName', o.contact.firstName, t('oobo.firstName'), set('firstName')), field('ct:lastName', o.contact.lastName, t('oobo.lastName'), set('lastName')),
      field('ct:email', o.contact.email, t('common.email'), set('email'), { grow: true, type: 'email' }), field('ct:phone', o.contact.phone, t('common.phone'), set('phone'), { inputmode: 'tel' }))];
}
function payment(o, card) {
  if (!store(o)?.payment) return linkOffered(o)
    ? [h('p', { class: 'muted small' }, t('oobo.payLinkNote')), linkPanel(o)]
    : h('p', { class: 'muted small' }, t('oobo.noGateway'));
  if (!linkOffered(o)) return cardForm(o);
  const choose = (v) => () => { if (held(o)) return; o.pay = v; o.confirm = false; rerender(); };
  return [h('div', { class: 'addrs', role: 'radiogroup', 'aria-label': t('oobo.payHow') }, ['card', 'link'].map((v) => h('label', { class: ['addr-opt', o.pay === v && 'on'] },
      h('input', { type: 'radio', name: 'payhow', data: { key: `payhow:${v}` }, checked: o.pay === v, disabled: held(o) || !!o.co?.paid, onchange: choose(v) }),
      h('span', h('b', t(v === 'card' ? 'oobo.payCard' : 'oobo.payLink')), h('br'), h('span', { class: 'muted small' }, t(v === 'card' ? 'oobo.payCardNote' : 'oobo.payLinkNote')))))),
    card ? cardForm(o) : linkPanel(o)];
}
// Before the link is made, how long it lasts; after, the link itself, to copy and send, with what the customer has done with it.
function linkPanel(o) {
  const l = o.link;
  if (!l) return h('label', { class: 'fld' }, h('span', t('oobo.linkExpires')),
    h('select', { 'aria-label': t('oobo.linkExpires'), disabled: held(o), onchange: (e) => { o.expires = e.target.value; o.confirm = false; rerender(); } },
      Object.entries(EXPIRY).map(([v, key]) => h('option', { value: v, selected: v === o.expires }, t(key)))));
  const url = l.url ? new URL(l.url, location.href).href : '', active = l.status === 'Active', paid = /paid|complet/i.test(l.status || '');
  const copy = async () => { try { await navigator.clipboard.writeText(url); toast(t('oobo.linkCopied')); } catch { focusKey('link:url'); document.querySelector('[data-key="link:url"]')?.select(); } };
  return h('div', { class: 'paylink' },
    h('label', { class: 'fld grow' }, h('span', t('oobo.linkAddress', { number: l.number || '' })), h('input', { type: 'text', readonly: true, value: url, data: { key: 'link:url' }, onfocus: (e) => e.target.select() })),
    h('p', { class: 'muted small', role: 'status' }, paid ? t('oobo.linkPaid') : active ? t('oobo.linkWaiting', { when: new Date(l.expires).toLocaleString(locale()) }) : t('oobo.linkEnded', { status: l.status || '' })),
    h('div', { class: 'row' }, active && url ? h('button', { onclick: copy }, t('oobo.copyLink')) : null,
      active && !o.askDisable ? h('button', { class: 'ghost', disabled: o.placing, onclick: () => { o.askDisable = true; rerender(); } }, t('oobo.disableLink')) : null),
    active && o.askDisable ? h('div', { class: 'err', role: 'alert' }, t('oobo.disableLinkAsk'), h('div', { class: 'row' },
      h('button', { disabled: o.placing, onclick: () => disableLink(o) }, t('oobo.disableLink')), h('button', { class: 'ghost', onclick: () => { o.askDisable = false; rerender(); } }, t('common.cancel')))) : null);
}
function cardForm(o) {
  if (o.co?.paid) return h('p', t('oobo.cardAuthorized', { last4: o.co.paid.last4 }));
  return [
    h('div', { class: 'addr' }, field('card:holder', o.card.holder, t('oobo.nameOnCard'), (v) => { o.card.holder = v; }, { grow: true }),
      field('card:number', o.card.number, t('oobo.cardNumber'), (v) => { o.card.number = v.replace(/[^\d ]/g, ''); }, { inputmode: 'numeric', maxlength: '23', grow: true })),
    h('div', { class: 'addr' }, field('card:month', o.card.month, t('oobo.mm'), (v) => { o.card.month = v.replace(/\D/g, ''); }, { inputmode: 'numeric', maxlength: '2' }),
      field('card:year', o.card.year, t('oobo.yyyy'), (v) => { o.card.year = v.replace(/\D/g, ''); }, { inputmode: 'numeric', maxlength: '4' }),
      field('card:cvv', o.card.cvv, t('oobo.cvv'), (v) => { o.card.cvv = v.replace(/\D/g, ''); }, { inputmode: 'numeric', maxlength: '4', type: 'password' })),
    h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: o.billSame, onchange: (e) => { o.billSame = e.target.checked; rerender(); } }), ' ', t('oobo.billingSame')),
    !o.billSame ? h('div', { class: 'addr' }, [['street', t('common.street')], ['city', t('common.city')], ['state', t('common.state')], ['postalCode', t('common.postalCode')], ['country', t('common.country')]].map(([k, label]) => field(`bill:${k}`, o.bill[k], label, (v) => { o.bill[k] = v; }, { grow: k === 'street' }))) : null,
    h('p', { class: 'muted small' }, t('oobo.cardNote'))];
}

function placedCard(o) {
  const p = o.placed, base = p.summary ? hashOf.order(o.acc, p.summary.Id) : null;
  return shell({ title: p.total != null ? t('oobo.orderPlacedTotal', { total: checkoutAmount(p.total, p.currency) }) : t('oobo.orderPlaced'), tone: 'done', body: [rowsTable([[t('oobo.reference'), p.ref || '—'], [t('common.order'), base ? h('span', t('oobo.openOrder', { order: h('a', { href: base }, t('oobo.openOrderNumber', { number: p.summary.OrderNumber })), activity: h('a', { href: `${base}/activity` }, t('oobo.activity')), timeline: h('a', { href: `${base}/timeline` }, t('oobo.timeline')) }))
      : p.waiting ? h('span', { class: 'muted' }, t('oobo.waitingOrder')) : h('span', { class: 'muted' }, t('oobo.notCreated'))]])],
    foot: [h('span', { class: 'spacer' }), h('button', { class: 'ghost', onclick: () => { S.oobo = null; openNew(o.acc); hooks.render(); } }, t('oobo.startAnother')), h('button', { class: 'primary', onclick: () => hooks.go(hashOf.customer(o.acc)) }, t('oobo.backToTheirPage'))] });
}
