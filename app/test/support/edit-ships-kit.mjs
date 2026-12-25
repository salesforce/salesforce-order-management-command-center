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
// What the service-edit-ships*.test.mjs files share: Edit open on the sample org (service/demo.js), whose store taxes
// Colorado at two rates and ships Ground free there, taxes nothing in Oregon, and doesn't deliver outside the United States;
// the Sun hoodie from its search; and the page's parts, found as a person finds them. Every action is recorded as it goes
// through hooks.j, and the store is asked FAST after a change (store-asks.mjs), so settle() waits for its answers, not a clock.
import { installDom } from "./fake-dom.mjs";
import { fast, counted, until, idle, calls } from "./store-asks.mjs";

export const dom = installDom();
const { S, hooks } = await import("../../public/service-center/ui.js");
const { productSearch } = await import("../../public/service-center/panel-kit.js");
const { renderWork, openPanel, closePanel, availableActions } = await import("../../public/service-center/order.js");
const { addProduct } = await import("../../public/service-center/change.js");
const { createDemo } = await import("../../public/service-center/demo.js");
fast();

export const AVERY = 'DACC00000000001', DENVER_RATES = [0.029, 0.0481];
export const CO = { name: 'Avery Chen', street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' };
export const OR = { name: 'Avery Chen', street: '1120 NW Couch St', city: 'Portland', state: 'OR', postalCode: '97209', country: 'US' };
export const ON = { name: 'Avery Chen', street: '290 Bremner Blvd', city: 'Toronto', state: 'ON', postalCode: 'M5V 3L9', country: 'CA' };
export const r2 = (n) => Math.round(n * 100) / 100;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
// A change, then the draw that asks the store, and the wait until it has answered.
export const settle = async () => { const p = S.panel; drawn(); await idle(p); drawn(); };
export const done = () => { closePanel(); S.order = null; };
export const sum = (xs) => r2(xs.reduce((s, x) => s + x.amount, 0));

// Edit open on Avery's first sample order from a Lightning B2C store with a line of 2 and no bundle (as
// service-store-tax.test.mjs opens one), its reason set. `before(submit, line, order)` changes the order first through a
// submitted change order, and the order is read again. `slow` holds an action's answer by op, or a read's by the start of its
// URL, in ms; `fail` makes an op's next N calls fail. `urls` is every URL asked, `open` the carts the store has made and not
// yet deleted, and `overlaps` each cart made while another was open. `pick(d)` takes another of her B2C orders instead, and
// `tweak(d)` changes what was read. `body(b)` changes an action before the sample org gets it, and `reply(url, r)` what the
// org answers, for a store that behaves otherwise.
export async function editB2C({ before = null, slow = {}, fail = {}, pick = null, tweak = () => {}, body = (b) => b, reply = (url, r) => r } = {}) {
  const demo = createDemo({ latency: false }), ops = [], urls = [], built = [], open = new Set(), overlaps = [];
  hooks.j = counted(async (url, opts) => {
    const b = opts?.method === 'POST' ? JSON.parse(opts.body) : null, makes = b?.op === 'cart.build' || b?.op === 'reprice.start';
    urls.push(url);
    if (b) ops.push(b);
    if (b && fail[b.op] > 0) { fail[b.op]--; throw new Error('The store is busy: try again in a moment.'); }
    if (makes && open.size) overlaps.push([b.op, ...open]);
    const held = b ? slow[b.op] : Object.entries(slow).find(([k]) => k.startsWith('/') && url.startsWith(k))?.[1];
    if (held) await wait(held);
    const r = reply(url, await demo.route(url, b ? { ...opts, body: JSON.stringify(body(b)) } : opts));
    if (b?.op === 'cart.build') built.push(r.cartId);
    if (makes && r.cartId) open.add(r.cartId);
    if (b?.op === 'cart.discard') open.delete(b.cartId);
    return r;
  });
  Object.assign(hooks, { render: () => {}, go: () => {}, inOrg: false, apiAccess: false });
  const svc = await demo.route(`/api/service/customer/${AVERY}`);
  S.cust = { id: AVERY, svc, err: {} };
  const act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  for (const o of svc.orders) {
    let d = await demo.route(`/api/cs/order/${o.Id}`);
    const two = d.lines.find((l) => l.editable && l.qty > 1 && !l.bundleId);
    if (d.store?.type !== 'B2C' || !availableActions(d).order.includes('edit') || (pick ? !pick(d) : d.bundles.length || !two)) continue;
    if (before) {
      await before((x) => act({ op: 'change.submit', orderSummaryId: d.order.Id, reason: d.reasons[0], confirm: true, ...x }), two, d);
      d = await demo.route(`/api/cs/order/${o.Id}`);
    }
    tweak(d);
    S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit');
    S.panel.f.reason = d.reasons[0];
    return { demo, d, p: S.panel, L: two && d.lines.find((l) => l.id === two.id), ops, urls, built, open, overlaps, act };
  }
  throw new Error('no B2C sample order to edit');
}
// The store's search for `text` in the panel, once it has answered (and asked the results' stock).
export async function search(p, d, text) {
  const was = p.f.presults;
  productSearch(p, d, text);
  await until(() => p.f.presults !== was && !calls(), `the search for ${text}`);
}
// The Sun hoodie from the store's search, added to the ship-to `where`.
export async function hoodie(p, d, where) {
  p.f.searchIn = where;
  await search(p, d, 'hoodie');
  addProduct(p.f.presults.find((x) => x.name === 'Sun hoodie'), where);
  return p.f.add.find((a) => a.name === 'Sun hoodie');
}
export const goodwill = (submit, l) => submit({ newAdjustments: [{ lineId: l.id, name: 'Goodwill', amount: 2 }] });
export const methodId = (d, name) => d.deliveryMethods.find((m) => m.name === name).id;
export const adjustPolicy = (d, maxAmount) => ({ ...d, policy: { adjust: { kind: 'adjust', name: 'Agents', enforce: 'block', maxAmount } }, discounted: { total: 0, adjustments: 0, prices: 0 } });

// ---------- the cards (service/ship-cards.js) ----------
// A new ship-to's card: its address (typed, or a saved one), the store's answer for it (its methods and fees, when it
// arrives, why not), a table with Edit's columns (what's added to it, what moves there, its delivery charge), and its subtotal.
export const cardsOf = (els) => els.filter((e) => e.tagName === 'SECTION' && e.classList.contains('shipcard') && e.classList.contains('new'));
export const card1 = () => cardsOf(drawn())[0];
// A field by its visible label (textField: the <label> it sits in), or by its aria-label.
export const inputIn = (el, label) => el.all().find((e) => e.tagName === 'LABEL' && e.children[0]?.textContent === label)?.all().find((e) => e.tagName === 'INPUT');
export const labelled = (el, tag, label) => el.all().find((e) => e.tagName === tag && e.getAttribute('aria-label') === label);
export const buttonIn = (el, text) => el.all().find((e) => e.tagName === 'BUTTON' && e.textContent.includes(text));
export const type = (input, v) => input.listeners.input[0]({ target: { value: v } });
export const choose = (sel, v) => sel.listeners.change[0]({ target: { value: v } });
export const chargeRow = (card) => card.all().find((e) => e.tagName === 'TR' && e.classList.contains('charge'));
// What the person sees focused once the page is drawn again: the first data-key (or #work) focusKey() asked for that the
// page, drawn after `run`, has. Null when none of what it asked for is there.
export function focusOf(run) {
  const was = document.querySelector;
  let key = null;
  document.querySelector = (sel) => {
    const m = /^\[data-key="(.+)"\]$/.exec(sel), want = m ? m[1] : sel === '#work' ? '#work' : null;
    if (!want || (want !== '#work' && !drawn().some((e) => e.dataset?.key === want))) return null;
    return { focus: () => { key ??= want; } };
  };
  try { run(); } finally { document.querySelector = was; }
  return key;
}
export const addAnother = () => drawn().find((e) => e.tagName === 'BUTTON' && e.dataset?.key === 'addship').listeners.click[0]();
// The customer's saved addresses, once read (ship-tos.js customerAddresses).
export const addresses = () => until(() => S.cust?.addr && !calls(), 'the saved addresses');
// A new ship-to at the saved Denver address, with the Sun hoodie, once the store has answered.
export async function denver(opts) {
  const run = await editB2C(opts);
  await addresses();
  addAnother();
  const s = run.p.f.newShips[0];
  choose(labelled(card1(), 'SELECT', 'Use a saved address'), S.cust.addr.list.find((a) => a.street === '1600 Glenarm Pl').ref);
  const a = await hoodie(run.p, run.d, 'g1');
  await settle();
  return { ...run, s, a };
}

// ---------- when each card's items arrive ----------
export const ownCards = () => drawn().filter((e) => e.tagName === 'SECTION' && e.classList.contains('shipcard') && !e.classList.contains('new'));
export const ownCard = () => ownCards()[0];
export const deliveries = (urls) => urls.filter((u) => u.startsWith('/api/cs/delivery/'));
export const skusOf = (u) => new URLSearchParams(u.split('?')[1]).get('skus');
// What a delivery group has still to ship, by SKU, as `sku:quantity` (`qty(l)` a line's, else what's still to ship of it).
export const stillThere = (d, g, qty = (l) => l.cancelable) => {
  const by = new Map();
  for (const l of d.lines) if ((l.groupId ?? d.groups[0].id) === g.id && l.sku && qty(l) > 0) by.set(l.sku, (by.get(l.sku) || 0) + qty(l));
  return [...by].map(([sku, n]) => `${sku}:${n}`).sort();
};
export const NO_DATE = 'No delivery date: None of the setup’s locations offers this method.';
