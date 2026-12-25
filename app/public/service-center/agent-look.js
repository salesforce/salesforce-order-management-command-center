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
// Agentforce's lookups in OM Service Console: what the agent can't read with its own actions, asked through the page's read routes and
// shown as a card under its answer. A reply ends with [[som:look {"what": …}]]:
//   products  the order's store, as the customer sees it: name, picture, price and stock (Order Management's search and details)
//   stock     how many of the items each location can ship now (Omnichannel Inventory)
//   delivery  when the items would arrive at the order's ship-to, and the location each ships from (Delivery Estimation, which
//             picks the plan where everything arrives soonest: the nearest location that has it all)
//   pickup    the stores near the customer that can hand the items over: distance, pickup time, order-by cutoff and stock
//             (Order Management's pickup estimate, from the order's ship-to or the address on file, read on the server)
//   suggest   what the customer bought, and products like it in the store, with stock (Order Management's search)
//   routing   why Order Management sent a fulfillment order where it did: the location that won, why, its score, each rule's
//             share and how much of each item it could fill (its routing explanation)
// Everything is a GET to the page's read routes; the ship-to never leaves the server. A postal code reaches the pickup read
// only from the card's own field (lookup's `typed`), never from Agentforce's step. lookup() returns data (the tests run it against
// the sample org), lookCard() draws it, and summary() is what goes into the next question's context. Once a lookup that ran
// on arrival has found something, FOLLOW_UP goes to Agentforce (agent.js), so it answers from the summary at once.
import { S, hooks, h, money, num, date, dateTimeZone, handOff, handOffParts } from './ui.js';
import { findLine, findTarget } from './agent-fill.js';
import { estimateText } from './oobo.js';
import { picture } from './order-view.js';
import { ID, sameId } from './routes.js';
import { t, locale } from './i18n.js';

const short = (v, n = 60) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
export const LOOKS = ['products', 'stock', 'delivery', 'pickup', 'suggest', 'routing'];

// The order a lookup works from: the open one, else the customer's newest. Its store answers the questions.
async function orderFor(spec) {
  const acc = S.cust;
  if (!acc || spec.customer != null && !sameId(spec.customer, acc.id)) return null;
  const id = spec.order ?? (S.order?.data ? S.order.id : acc.svc?.orders?.[0]?.Id);
  if (!sameId(S.order?.id, id) && !(acc.svc?.orders || []).some((o) => sameId(o.Id, id))) return null;
  const d = sameId(S.order?.data?.order.Id, id) ? S.order.data : await hooks.j(`/api/cs/order/${id}`);
  return S.cust === acc && sameId(d?.order?.AccountId, acc.id) ? d : null;
}
// Every line of the order that has a SKU, as { name, sku, quantity }: just the ones that can still be cancelled when `open`.
const allItems = (d, open) => d.lines.filter((l) => l.sku && (!open || l.cancelable > 0)).map((l) => ({ name: l.name, sku: l.sku, quantity: open ? l.cancelable : l.qty || 1 }));
// One item asked about: a line of the order by name or SKU, else a SKU as given (from a product search), else null with why in `notes`.
function itemFor(x, d, notes) {
  const ref = typeof x === 'object' ? x?.item ?? x?.sku : x, quantity = Number(typeof x === 'object' ? x?.quantity : 1) || 1;
  const got = findLine(d.lines, ref);
  if (got.line?.sku) return { name: got.line.name, sku: got.line.sku, quantity };
  if (/^[\w.-]{1,80}$/.test(String(ref || '')) && /\d|-/.test(String(ref))) return { name: String(ref), sku: String(ref), quantity };
  notes.push(got.error || t('agentLook.noSku', { ref: short(ref, 40) }));
  return null;
}
// The items asked about, as { name, sku, quantity }: lines of the order by name or SKU, or SKUs as given.
export function itemsOf(d, spec, notes, { open = false } = {}) {
  const list = Array.isArray(spec.items) ? spec.items : [];
  if (!list.length) return allItems(d, open);
  return list.map((x) => itemFor(x, d, notes)).filter(Boolean);
}

// typed: { postal, country } from the pickup card's field, the only way a postal code reaches a lookup.
export async function lookup(spec, typed = null) {
  const what = spec?.what;
  if (!LOOKS.includes(what)) return { error: t('agentLook.notLookup', { what: short(what, 30) }) };
  const d = await orderFor(spec).catch(() => null);
  if (!d) return { error: t('agentLook.openOrderFirst') };
  const store = d.store?.id, account = d.order.AccountId, notes = [];
  if (what === 'pickup') return pickup(d, spec, typed, notes);
  if (what === 'suggest') return suggest(d);
  if (what === 'routing') return routing(d, spec);
  if (!store && what !== 'delivery') return { error: t('agentLook.noStore') };
  if (what === 'products') {
    const q = short(spec.q, 80);
    if (q.length < 2) return { error: t('agentLook.whatProduct') };
    const r = await hooks.j(`/api/cs/products?${new URLSearchParams({ q, store, account })}`);
    const hits = (r.list || []).filter((x) => x.productId && !x.error).slice(0, Math.min(Number(spec.limit) || 4, 6));
    const [details, stock] = await Promise.all([
      Promise.all(hits.map((x) => hooks.j(`/api/cs/product/${x.productId}?${new URLSearchParams({ store, account })}`).catch(() => null))),
      hits.some((x) => x.sku) ? hooks.j(`/api/cs/availability?${new URLSearchParams({ store, skus: hits.map((x) => x.sku).filter(Boolean).join(',') })}`).catch(() => null) : null]);
    return { what, q, store: d.store.name, note: r.note || null, products: hits.map((x, i) => ({ productId: x.productId, name: x.parentName || x.name, sku: x.sku || x.code || null,
      price: [details[i]?.price, x.price].find((v) => v != null && v !== '' && Number.isFinite(Number(v))) ?? null, image: details[i]?.image || null, alt: details[i]?.imageAlt || null, stock: x.sku ? stock?.bySku?.[x.sku] || null : null })), stockAt: stock?.at?.name || null };
  }
  if (what === 'stock') {
    const items = itemsOf(d, spec, notes), locs = (d.locations || []).slice(0, 100);
    if (!items.length) return { error: notes.join(' ') || t('agentLook.whichItems') };
    if (!locs.length) return { error: t('agentLook.noLocation') };
    const r = await hooks.j(`/api/cs/availability?${new URLSearchParams({ store, skus: items.map((x) => x.sku).join(','), locations: locs.map((l) => l.id).join(',') })}`);
    const rows = locs.filter((l) => r.byLocation?.[l.id]).map((l) => ({ name: l.name, type: l.type, qty: items.map((x) => r.byLocation[l.id][x.sku]?.known ? r.byLocation[l.id][x.sku].qty ?? 0 : null) }));
    rows.forEach((x) => { x.all = items.every((it, i) => (x.qty[i] ?? 0) >= it.quantity); });
    return { what, items, rows, notes, note: r.note || null };
  }
  const items = itemsOf(d, spec, notes, { open: true }), group = d.groups?.[0] || null, key = (v) => short(v).toLowerCase();
  const methods = (spec.method ? (d.deliveryMethods || []).filter((m) => key(m.name).includes(key(spec.method))) : d.deliveryMethods || []).slice(0, 20);
  if (!methods.length) return { error: spec.method ? t('agentLook.noMethod', { method: short(spec.method, 30) }) : t('agentLook.noMethods') };
  const skus = Array.isArray(spec.items) && spec.items.length ? items : [];
  if (Array.isArray(spec.items) && spec.items.length && !items.length) return { error: notes.join(' ') || t('agentLook.whichItems') };
  const r = await hooks.j(`/api/cs/delivery/${d.order.Id}?${new URLSearchParams({ methods: methods.map((m) => m.id).join(','), ...(group?.id && { group: group.id }), ...(skus.length && { skus: skus.map((x) => `${x.sku}:${x.quantity}`).join(',') }) })}`);
  const names = new Map([...d.lines.map((l) => [l.sku, l.name]), ...items.map((x) => [x.sku, x.name])]);
  // One row per name: a store can have two methods called Ground, only one of them linked to a carrier, and nobody can tell
  // them apart on screen. The row keeps the soonest estimate under that name. The order's own method (its ship-to's) comes
  // first, then the rest by when they arrive; those with no estimate go last, in the store's order.
  const soon = (a, b) => String(a.est.to).localeCompare(String(b.est.to)), rows = new Map();
  for (const m of methods) {
    const x = { name: m.name, est: r.estimates?.[m.id] || null, why: r.missing?.[m.id] || null, mine: !!group?.method && key(m.name) === key(group.method) }, was = rows.get(key(m.name));
    if ((x.est || x.why) && (!was || (x.est && (!was.est || soon(x, was) < 0)))) rows.set(key(m.name), x);
  }
  const list = [...rows.values()].sort((a, b) => b.mine - a.mine || !a.est - !b.est || (a.est ? soon(a, b) : 0));
  const best = list.filter((x) => x.est).sort(soon)[0] || null;
  return { what, order: d.order.OrderNumber, items: (r.skus || items).map((x) => ({ name: names.get(x.sku) || x.sku, sku: x.sku, quantity: x.quantity })), methods: list, best: best?.name || null,
    from: best ? [...new Set(best.est.shipments.map((x) => x.name || x.location))] : [], notes, note: r.note || null, nameOf: (sku) => names.get(sku) || null };
}

// Pickup: what's still to ship (else every line), by SKU, to the stores near the customer. The order is named only when it's
// the one on screen (or Agentforce named it), so its ship-to is where the search starts; otherwise the server starts from the
// customer's latest ship-to or the address on file. In-org it goes through the agent's API access, so without it the card
// is the same hand-off New order shows.
async function pickup(d, spec, typed, notes) {
  let items = itemsOf(d, spec, notes, { open: true });
  if (!items.length && !(Array.isArray(spec.items) && spec.items.length)) items = itemsOf(d, spec, notes);
  if (!items.length) return { error: notes.join(' ') || t('agentLook.whichItems') };
  if (handOff('pickup')) return { what: 'pickup', handOff: true, items, notes };
  const named = ID.test(spec?.order || '') || (S.order?.id === d.order.Id && !!S.order.data);
  const said = typed?.postal ? { postal: String(typed.postal).trim(), country: typed.country ? String(typed.country) : null } : null;
  const q = new URLSearchParams({ account: d.order.AccountId, ...(named && { order: d.order.Id }), skus: items.map((x) => `${x.sku}:${x.quantity}`).join(','),
    ...(said && { postal: said.postal, ...(said.country && { country: said.country }) }) });
  let r;
  try { r = await hooks.j(`/api/cs/pickup?${q}`); } catch (e) { if (e?.authorize) return { what: 'pickup', handOff: true, items, notes }; throw e; }
  const stores = r.stores || [];
  return { what: 'pickup', items, stores, best: stores.find((s) => s.all)?.name || null, from: r.from || null, radius: r.radius, unit: r.unit, country: r.country || null,
    typed: said, needPostal: !!r.needPostal, needCountry: !!r.needCountry, note: r.note || null, notes };
}

// Routing: one fulfillment order of the order, named by its number or Id, else the one open on its record page, else the
// order's only one. In-org it goes through the agent's API access, as pickup does, so without it the card hands off.
async function routing(d, spec) {
  const fos = (d.fulfillment || []).filter((f) => !f.reship), rec = S.rec?.data?.obj === 'FulfillmentOrder' ? S.rec.id : null;
  const got = findTarget(fos, spec.target ?? spec.fulfillmentOrder ?? rec);
  if (got.error) return { error: fos.length ? got.error : t('agentLook.routing.noFo') };
  const fo = got.target.number || got.target.id;
  if (handOff('routing')) return { what: 'routing', handOff: true, fo };
  let r;
  try { r = await hooks.j(`/api/cs/routing/${got.target.id}`); } catch (e) { if (e?.authorize) return { what: 'routing', handOff: true, fo }; throw e; }
  const x = r.routing;
  return { what: 'routing', fo, location: x?.location || got.target.location || null, found: !!x, why: x?.whyTip || x?.why || null, score: x?.score ?? null, filled: x?.filled || null,
    rules: (x?.rules || []).slice(0, 8).map((y) => ({ label: short(y.label, 50), score: Number(y.score) || 0, override: !!y.isOverride })), lines: (x?.lines || []).slice(0, 12).map((y) => ({ sku: short(y.sku, 40), filled: y.filled, requested: y.requested })),
    note: r.note || null };
}

// Suggestions: the customer's purchases and what's like them, from the store the lookup works in (the open order's, else
// their newest order's), each with that store's stock.
async function suggest(d) {
  const store = d.store?.id, r = await hooks.j(`/api/cs/similar/${d.order.AccountId}${store ? `?store=${store}` : ''}`);
  const list = r.suggestions || [], skus = list.map((x) => x.sku).filter(Boolean), at = r.store?.id || store;
  const stock = skus.length && at ? await hooks.j(`/api/cs/availability?${new URLSearchParams({ store: at, skus: skus.join(',') })}`).catch(() => null) : null;
  return { what: 'suggest', store: r.store?.name || d.store?.name || null, bought: (r.bought || []).slice(0, 5),
    suggestions: list.map((x) => ({ ...x, stock: x.sku ? stock?.bySku?.[x.sku] || null : null })), note: r.note || null };
}

// i18n:agent-english begin (what the agent reads stays English; test/i18n-packs.test.mjs skips it)
// What the page tells Agentforce once a lookup that ran on arrival has found something: its answer is in the context's "Last …"
// lines, so the reply can use it (and fill in what it settles) without another lookup.
export const FOLLOW_UP = 'The lookup has run, and what it found is in the Last lookup lines below. Answer my question from it in one or two sentences, naming the figures that matter. If it settles a change that is open, add that fill step. Write no lookup step.';
// What the next question carries about the last lookup: product names, location names, dates. Nothing personal.
export function summary(r) {
  if (!r || r.error || r.handOff) return null;
  if (r.what === 'routing') {
    if (!r.found) return `Last routing lookup for fulfillment order ${r.fo}${r.location ? ` (at ${r.location})` : ''}: no routing explanation${r.note ? `. ${r.note}` : ''}`;
    return `Last routing lookup for fulfillment order ${r.fo}: ${r.location || 'its location'} won${r.why ? ` (${r.why.replace(/\.$/, '')})` : ''}${r.score != null ? `; score ${r.score}` : ''}${r.filled ? `; filled ${r.filled}` : ''}${r.rules.length ? `; rules: ${r.rules.map((x) => `${x.label} ${x.score}${x.override ? ' (override)' : ''}`).join(', ')}` : ''}${r.lines.length ? `; items: ${r.lines.map((x) => `${x.sku} ${x.filled} of ${x.requested}`).join(', ')}` : ''}`;
  }
  if (r.what === 'products') return `Last product lookup "${r.q}": ${r.products.map((x) => `${x.name}${x.sku ? ` SKU ${x.sku}` : ''}${x.price != null ? ` ${money(x.price)}` : ''}${x.stock?.known ? `, ${x.stock.qty} in stock` : ''}`).join('; ') || 'nothing found'}`;
  if (r.what === 'pickup') {
    const where = r.typed ? 'a postal code the agent typed' : { order: "the order's ship-to", latest: 'their latest ship-to', saved: 'a saved address', account: "the account's address" }[r.from?.kind] || 'the address on file';
    if (!r.stores.length) return `Last pickup lookup near ${where}: ${r.needPostal ? 'no postal code to search from' : r.needCountry ? 'no country Order Management can read, so nothing was searched' : `no pickup store within ${r.radius} ${r.unit}`}`;
    const at = (v) => `${String(v).slice(0, 16).replace('T', ' ')} UTC`;
    return `Last pickup lookup near ${where}: ${r.stores.map((s) => `${s.name} ${s.distance} ${s.unit}, ${s.pickupFrom ? `pick up from ${at(s.pickupFrom)}` : 'nothing to pick up'}${s.orderBy ? `, order by ${at(s.orderBy)}` : ''}, ${r.items.map((x) => `${x.sku} ${s.items?.[x.sku] ?? 0}`).join(' ')}`).join('; ')}; ${r.best ? `Has it all: ${r.best}` : `None of the ${r.stores.length} stores found has all of it`}`;
  }
  if (r.what === 'suggest') return `Last suggestions for the customer: bought ${r.bought.map((x) => `${x.name}${x.sku ? ` SKU ${x.sku}` : ''}`).join(', ') || 'nothing yet'}; similar in ${r.store || 'the store'}: ${r.suggestions.map((x) => `${x.name}${x.sku ? ` SKU ${x.sku}` : ''}${x.price != null ? ` ${money(x.price)}` : ''}${x.stock?.known ? `, ${x.stock.qty} in stock` : ''}, like ${x.because}`).join('; ') || 'nothing they haven’t bought'}`;
  if (r.what === 'stock') return `Last stock lookup (${r.items.map((x) => x.name).join(', ')}): ${r.rows.map((x) => `${x.name} ${x.qty.map((n) => n ?? '?').join('/')}${x.all ? ' has all' : ''}`).join('; ')}`;
  const name = (x) => `${x.name}${x.mine ? " (the order's method)" : ''}`, rest = r.methods.filter((x) => !x.est && !x.mine);
  return `Last delivery lookup to the order's ship-to: ${[...r.methods.filter((x) => x.est || x.mine).map((x) => (x.est ? `${name(x)} arrives ${x.est.from.slice(0, 10)} to ${x.est.to.slice(0, 10)} from ${[...new Set(x.est.shipments.map((s) => s.name || s.location))].join(' and ')}` : `${name(x)} has no estimate`)),
    ...(rest.length ? [`no estimate for ${rest.map((x) => x.name).join(', ')}`] : [])].join('; ') || 'no estimate'}${r.from.length ? `. Closest location: ${r.from.join(' and ')}` : ''}`;
}
// i18n:agent-english end

// ---------- the card under Agentforce's answer ----------
// Delivery: the answer first (the closest location), then the methods that have an estimate and the order's own; the
// methods with none fold into one line, grouped by why. A row that ships from the closest location doesn't name it again.
// Whether the folded line is open is kept on the result, which outlives the chat's redraws.
function deliveryBody(r) {
  const shown = r.methods.filter((x) => x.est || x.mine), rest = r.methods.filter((x) => !x.est && !x.mine);
  const why = [...rest.reduce((m, x) => m.set(x.why, [...(m.get(x.why) || []), x.name]), new Map())];
  const there = (e) => r.from.length === 1 && e.shipments.length === 1 && (e.shipments[0].name || e.shipments[0].location) === r.from[0];
  return h('div', r.from.length ? h('p', t('agentLook.closest', { n: r.from.length, from: h('b', r.from.join(t('agentLook.and'))) })) : null,
    shown.map((x) => { const tx = x.est && estimateText(there(x.est) ? { ...x.est, shipments: [] } : x.est, r.nameOf);
      return h('div', { class: ['look-method', x.name === r.best && 'best'] }, h('b', x.name), x.mine ? h('span', { class: 'muted small' }, t('agentLook.theirMethod')) : null,
        x.name === r.best ? h('span', { class: 'good small' }, t('agentLook.soonest')) : null,
        tx ? [h('div', tx.main), tx.detail.map((dl) => h('div', { class: 'muted small' }, dl))] : h('div', { class: 'muted small' }, x.why)); }),
    rest.length ? h('details', { class: 'look-more', open: !!r.open, ontoggle: (e) => { r.open = e.currentTarget.open; } }, h('summary', { class: 'small' }, t('agentLook.noEstimateFor', { n: rest.length })),
      why.map(([w, list]) => h('p', { class: 'muted small' }, t('agentLook.noEstimateWhy', { names: list.join(', '), why: w })))) : null);
}
// Pickup: the answer first (the nearest store with everything), then every store found, by distance, with each item's count;
// where the search started; and a postal code to search near instead, which only the person types.
const NEAR = { order: 'agentLook.pickup.nearOrder', latest: 'agentLook.pickup.nearLatest', saved: 'agentLook.pickup.nearSaved', account: 'agentLook.pickup.nearAccount' };
const COUNTRIES = ['US', 'CA', 'GB', 'IE', 'DE', 'FR', 'ES', 'IT', 'NL', 'AU', 'MX'];
const regionName = (c) => { try { return new Intl.DisplayNames([locale()], { type: 'region' }).of(c) || c; } catch { return c; } };
function pickupBody(r, search) {
  const dist = (s) => t('agentLook.pickup.distance', { n: num(s.distance), unit: s.unit });
  const best = r.best && r.stores.find((s) => s.name === r.best), place = [r.from?.city, r.from?.state].filter(Boolean).join(', ');
  const answer = best ? t('agentLook.pickup.hasAll', { store: h('b', best.name), distance: dist(best) })
    : r.stores.length ? t('agentLook.pickup.noneHasAll', { n: r.stores.length, radius: r.radius, unit: r.unit })
    : r.needPostal ? t('agentLook.pickup.needPostal') : r.needCountry ? t('agentLook.pickup.needCountry') : t('agentLook.pickup.noStores', { radius: r.radius, unit: r.unit });
  const where = r.typed ? t('agentLook.pickup.nearTyped', { postal: r.typed.postal }) : r.from && Object.hasOwn(NEAR, r.from.kind) && place ? t(NEAR[r.from.kind], { place }) : r.from ? t('agentLook.pickup.nearOnFile') : null;
  const country = r.typed?.country || r.country || 'US';
  return h('div', h('p', answer),
    r.stores.length ? h('table', { class: 'look-table' }, h('thead', h('tr', h('th', { scope: 'col' }, t('agentLook.pickup.store')), h('th', { scope: 'col' }, t('agentLook.pickup.away')),
      r.items.map((x) => h('th', { scope: 'col' }, short(x.name, 24))))),
      h('tbody', r.stores.map((s) => h('tr', { class: s.all ? 'all' : null }, h('td', s.name, s.all ? h('span', { class: 'good small' }, t('agentLook.hasItAll')) : null,
        h('div', { class: 'muted small' }, !s.pickupFrom ? t('agentLook.pickup.nothing') : s.orderBy ? t('agentLook.pickup.ready', { from: dateTimeZone(s.pickupFrom), by: dateTimeZone(s.orderBy) }) : t('agentLook.pickup.readyFrom', { from: dateTimeZone(s.pickupFrom) }))),
        h('td', dist(s)), r.items.map((x) => h('td', num(s.items?.[x.sku] ?? 0))))))) : null,
    where ? h('p', { class: 'muted small' }, where) : null,
    search ? h('form', { class: 'look-near', onsubmit: (e) => { e.preventDefault(); const f = e.currentTarget, postal = f.elements.postal.value.trim(); if (postal && !r.busy) search(postal, f.elements.country.value); } },
      h('label', { class: 'fld' }, h('span', t('agentLook.pickup.postal')), h('input', { name: 'postal', autocomplete: 'postal-code', maxlength: '10', required: true, value: r.typed?.postal || '' })),
      h('label', { class: 'fld' }, h('span', t('agentLook.pickup.country')), h('select', { name: 'country' }, COUNTRIES.map((c) => h('option', { value: c, selected: c === country }, regionName(c))))),
      h('button', { type: 'submit', disabled: !!r.busy }, r.busy ? t('agentLook.pickup.searching') : t('agentLook.pickup.search'))) : null);
}
const stockText = (s) => (!s ? null : !s.known ? t('agentLook.notStocked') : s.qty > 0 ? t('agentLook.inStock', { n: s.qty }) : s.next ? t('agentLook.outDue', { n: s.next.qty, date: new Date(s.next.date).toLocaleDateString(locale(), { month: 'short', day: 'numeric' }) }) : t('agentLook.outOfStock'));
// Suggestions: what they bought (newest first), then what's like it, as the products card shows a product.
function suggestBody(r) {
  return h('div',
    h('h5', t('agentLook.suggest.bought')),
    r.bought.length ? h('ul', { class: 'look-bought' }, r.bought.map((x) => h('li', h('b', x.name), h('span', { class: 'muted small' }, [x.sku, x.at ? date(x.at) : null, t('agentLook.suggest.times', { n: x.quantity })].filter(Boolean).join(' · ')))))
      : h('p', { class: 'muted small' }, t('agentLook.suggest.boughtNothing')),
    h('h5', t('agentLook.suggest.similarIn', { store: r.store || t('agentLook.theStoreCap') })),
    r.suggestions.length ? h('ul', { class: 'look-products' }, r.suggestions.map((x) => h('li', picture(x.image, x.name),
      h('div', h('b', x.name), h('div', { class: 'muted small' }, [x.sku, x.price != null ? money(x.price) : null].filter(Boolean).join(' · ')),
        x.stock ? h('div', { class: ['small', x.stock.known && x.stock.qty > 0 ? 'good' : 'warn'] }, stockText(x.stock)) : null,
        h('div', { class: 'muted small' }, t('agentLook.suggest.like', { name: x.because }))))))
      : h('p', { class: 'muted small' }, t('agentLook.suggest.none')));
}
// Routing: the answer first (the location that won, and why), then each rule's share of its score and what it could fill.
function routingBody(r) {
  if (!r.found) return h('div', h('p', r.location ? t('agentLook.routing.noneAt', { location: h('b', r.location) }) : t('agentLook.routing.none')));
  return h('div', h('p', r.why ? t('agentLook.routing.wonWhy', { location: h('b', r.location || t('agentLook.routing.itsLocation')), why: r.why }) : t('agentLook.routing.won', { location: h('b', r.location || t('agentLook.routing.itsLocation')) })),
    r.score != null || r.filled ? h('p', { class: 'muted small' }, [r.score != null ? t('agentLook.routing.score', { score: num(r.score) }) : null, r.filled ? t('agentLook.routing.filled', { filled: r.filled }) : null].filter(Boolean).join(' · ')) : null,
    r.rules.length ? h('table', { class: 'look-table' }, h('thead', h('tr', h('th', { scope: 'col' }, t('agentLook.routing.rule')), h('th', { scope: 'col' }, t('agentLook.routing.points')))),
      h('tbody', r.rules.map((x) => h('tr', h('td', x.label, x.override ? h('span', { class: 'muted small' }, t('agentLook.routing.override')) : null), h('td', num(x.score)))))) : null,
    r.lines.length ? h('table', { class: 'look-table' }, h('thead', h('tr', h('th', { scope: 'col' }, t('agentLook.routing.sku')), h('th', { scope: 'col' }, t('agentLook.routing.filledCol')), h('th', { scope: 'col' }, t('agentLook.routing.requested')))),
      h('tbody', r.lines.map((x) => h('tr', h('td', x.sku), h('td', num(x.filled)), h('td', num(x.requested)))))) : null);
}
// search(postal, country): the pickup card's "Search near", which agent.js runs and draws again.
export function lookCard(r, { search = null } = {}) {
  if (r.error) return h('div', { class: 'look-card' }, h('p', { class: 'muted small' }, r.error));
  // Pickup and routing in-org before the agent allows API access: why, and how to allow it.
  if (r.handOff) {
    const x = handOffParts(r.what, location.hash || '');
    return h('div', { class: 'look-card' }, h('h4', r.what === 'routing' ? t('agentLook.routing.title', { fo: r.fo }) : t('agentLook.pickup.title')), h('p', x.what), x.body, h('div', { class: 'pv-foot' }, x.foot));
  }
  const foot = [...(r.notes || []), r.note].filter(Boolean);
  const body = r.what === 'pickup' ? pickupBody(r, search) : r.what === 'suggest' ? suggestBody(r) : r.what === 'routing' ? routingBody(r) : r.what === 'products'
    ? (r.products.length ? h('ul', { class: 'look-products' }, r.products.map((x) => h('li', picture(x.image, x.alt || x.name),
      h('div', h('b', x.name), h('div', { class: 'muted small' }, [x.sku, x.price != null ? money(x.price) : null].filter(Boolean).join(' · ')),
        x.stock ? h('div', { class: ['small', x.stock.known && x.stock.qty > 0 ? 'good' : 'warn'] }, stockText(x.stock)) : null))))
      : h('p', { class: 'muted small' }, t('agentLook.nothingMatches', { store: r.store || t('agentLook.theStore'), q: r.q })))
    : r.what === 'stock'
      ? (r.rows.length ? h('table', { class: 'look-table' }, h('thead', h('tr', h('th', t('agentLook.location')), r.items.map((x) => h('th', short(x.name, 24))))),
        h('tbody', [...r.rows].sort((a, b) => Number(b.all) - Number(a.all)).map((x) => h('tr', { class: x.all ? 'all' : null }, h('td', x.name, x.all ? h('span', { class: 'good small' }, t('agentLook.hasItAll')) : null),
          x.qty.map((n) => h('td', n == null ? '—' : num(n)))))))
        : h('p', { class: 'muted small' }, t('agentLook.noStockReported')))
      : deliveryBody(r);
  const title = r.what === 'routing' ? t('agentLook.routing.title', { fo: r.fo }) : r.what === 'pickup' ? t('agentLook.pickup.title') : r.what === 'suggest' ? t('agentLook.suggest.title') : r.what === 'products' ? t('agentLook.productsTitle', { store: r.store || t('agentLook.theStoreCap'), q: r.q }) : r.what === 'stock' ? t('agentLook.stockTitle') : t('agentLook.deliveryTitle', { order: r.order });
  return h('div', { class: 'look-card' }, h('h4', { tabindex: '-1' }, title), body, foot.length ? h('p', { class: 'muted small' }, foot.join(' ')) : null);
}
