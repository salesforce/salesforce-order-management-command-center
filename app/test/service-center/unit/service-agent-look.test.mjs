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
// Agentforce's lookups (agent-look.js) and approval cards: stock, delivery dates and where it ships from, and the store's products,
// all through read routes; the ship-to stays on the server; and a card's Submit is the panel's own, gated the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";
import { parseDirectives } from "../../../public/service-center/agent-fill.js";
import { lookup, summary, FOLLOW_UP } from "../../../public/service-center/agent-look.js";
import { context, lastLook, followUp } from "../../../public/service-center/agent.js";
import { demoReply } from "../../../public/service-center/agent-demo.js";
import { contextFacts } from "../../../public/shared/agent/agent-panel.js";
import { approval, moneyRowsFor } from "../../../public/service-center/order.js";
import { S, hooks } from "../../../public/service-center/ui.js";
import { createDemo } from "../../../public/service-center/demo.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');

test('a look step comes out of the reply like the others', () => {
  const r = parseDirectives('Checking. [[som:look {"what":"delivery","items":["Headlamp 400"]}]] [[som:look {"what":"products","q":"daypack"}]]');
  assert.deepEqual(r.items.map((x) => [x.kind, x.label]), [['look', 'Check delivery'], ['look', 'Look up “daypack”']]);
  assert.equal(r.text, 'Checking.');
});

test('an order’s delivery estimate goes to its own store and ship-to, and the ship-to never travels in the URL', async () => {
  const OS = id18('1Os', 1), WS = id18('0ZE', 1), UPS = id18('2Dm', 1);
  const schema = {
    OrderSummary: [...f('Id'), ref('SalesStoreId', 'SalesStore', 'WebStore')],
    OrderDeliveryGroupSummary: [...f('Id', 'DeliverToCountry', 'DeliverToState', 'DeliverToCity', 'DeliverToPostalCode'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
    OrderItemSummary: [...f('Id', 'TypeCode', 'QuantityAvailableToCancel'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('Product2Id', 'Product2', 'Product2')], Product2: [...f('Id', 'StockKeepingUnit')],
    DeliveryEstimationSetup: [...f('Id', 'Name', 'ExternalReference', 'IsEnabled'), ref('ChannelId', 'Channel', 'SalesChannel', 'WebStore')],
    OrderDeliveryMethod: [...f('Id', 'Name'), ref('ShippingCarrierMethodId', 'ShippingCarrierMethod', 'ShippingCarrierMethod')], CartItem: [...f('Id')], CartDeliveryGroup: [...f('Id')],
    WebStore: [...f('Id', 'Name')], Location: [...f('Id', 'Name', 'ExternalReference')] };
  const day = (d) => ({ min: `2026-10-${d}T23:00:00`, max: `2026-10-${d}T23:00:00` });
  const o = fakeOrg({ schema, objects: Object.keys(schema), queries: [
    [/FROM OrderSummary WHERE Id/, [{ Id: OS, SalesStoreId: WS }]],
    [/FROM OrderDeliveryGroupSummary WHERE OrderSummaryId/, [{ Id: id18('0ag', 1), DeliverToCountry: 'US', DeliverToState: 'TX', DeliverToCity: 'Austin', DeliverToPostalCode: '78704' }]],
    [/FROM OrderItemSummary WHERE OrderSummaryId/, [{ TypeCode: 'Product', QuantityAvailableToCancel: 2, Product2: { StockKeepingUnit: 'A' } }, { TypeCode: 'Charge', QuantityAvailableToCancel: 1, Product2: { StockKeepingUnit: 'SHIP' } }]],
    [/FROM DeliveryEstimationSetup WHERE IsEnabled = true/, [{ Name: 'Alpine', ExternalReference: 'alpine', IsEnabled: true, ChannelId: WS }]], [/FROM WebStore WHERE Id/, [{ Name: 'Alpine' }]],
    [/FROM OrderDeliveryMethod WHERE Id IN/, [{ Id: UPS, ShippingCarrierMethod: { ExternalReference: '002', ShippingCarrier: { ExternalReference: 'ups' } } }]],
    [/FROM Location WHERE ExternalReference IN/, [{ Name: 'Reno NV Warehouse', ExternalReference: 'W001' }]]],
    posts: [[/estimate-date$/, () => ({ deliveryEstimates: [{ deliveryEstimateGroup: [{ location: 'W001', productDeliveryEstimations: [{ stockKeepingUnit: 'A', quantity: 2 }],
      shippingMethods: [{ shippingCarrier: 'ups', shippingCarrierMethod: '002', estimatedDeliveryDate: day(28), estimatedShipDate: { min: '2026-10-26T19:00:00' } }] }] }] })]] });
  const r = await o.core.route(`/api/cs/delivery/${OS}?methods=${UPS}`);
  assert.equal(r.estimates[UPS].shipments[0].name, 'Reno NV Warehouse');
  assert.deepEqual(r.skus, [{ sku: 'A', quantity: 2 }], 'what’s still to ship, not the delivery charge');
  assert.deepEqual(o.bodies[0].deliveryAddress, { country: 'US', state: 'TX', city: 'Austin', postalCode: '78704' });
  assert.deepEqual(o.bodies[0].products, [{ stockKeepingUnit: 'A', quantity: 2 }]);
  const asked = await o.core.route(`/api/cs/delivery/${OS}?methods=${UPS}&skus=B-1:3`);
  assert.deepEqual(asked.skus, [{ sku: 'B-1', quantity: 3 }], 'a replacement’s SKU, asked for');
  for (const bad of [`/api/cs/delivery/x?methods=${UPS}`, `/api/cs/delivery/${OS}`, `/api/cs/delivery/${OS}?methods=${UPS}&skus=A`, `/api/cs/delivery/${OS}?methods=${UPS}&skus=A';--:1`])
    await assert.rejects(o.core.route(bad), /Bad input/, bad);
});

// The sample customer, with an order open as the page would have it.
async function open(status) {
  const demo = createDemo({ latency: false }), acc = demo.customers()[0].accountId, svc = await demo.route(`/api/service/customer/${acc}`);
  const id = svc.orders.find((o) => status.test(o.Status)).Id, d = await demo.route(`/api/cs/order/${id}`);
  hooks.j = (url, opts) => demo.route(url, opts);
  Object.assign(S, { cust: { id: acc, svc, err: {} }, order: { id, data: d, view: 'details' }, panel: null });
  return { demo, d };
}

test('delivery: each method’s dates to the ship-to, the soonest, and where it ships from', async () => {
  const { d } = await open(/waiting/i), r = await lookup({ what: 'delivery' });
  assert.equal(r.order, d.order.OrderNumber);
  assert.equal(r.best, '2-Day Express');
  assert.deepEqual(r.from, ['Dallas DC']);
  assert.ok(r.methods.find((x) => x.name === 'Overnight').why, 'a method no location offers says why');
  assert.deepEqual(r.methods.map((x) => [x.name, x.mine]), [['2-Day Express', true], ['Ground', false], ['Overnight', false]], 'the order’s own method, then by arrival, then none');
  assert.match(summary(r), /^Last delivery lookup to the order's ship-to: 2-Day Express \(the order's method\) arrives \d{4}-\d\d-\d\d to .*; no estimate for Overnight\. Closest location: Dallas DC$/);
  const one = await lookup({ what: 'delivery', items: ['Headlamp 400'], method: 'ground' });
  assert.deepEqual([one.items.map((x) => x.name), one.methods.map((x) => x.name)], [['Headlamp 400'], ['Ground']]);
});

test('delivery: one row per method name, the order’s own first, and the ones with no estimate last', async () => {
  // As in a demo org: two methods called Ground, and the order's isn't linked to a carrier while the other is.
  const m = (n, name) => ({ id: id18('2Dm', n), name }), plan = (day, location) => ({ from: `2026-10-${day}T23:00:00`, to: `2026-10-${day}T23:00:00`, shipBy: '2026-10-27T20:00:00', shipments: [{ location, name: `Store ${location}`, skus: [{ sku: 'A', quantity: 1 }], from: `2026-10-${day}T23:00:00`, to: `2026-10-${day}T23:00:00` }] });
  const methods = [m(1, '2-Day Express'), m(2, 'Express'), m(3, 'Ground'), m(4, 'Ground'), m(5, 'Overnight'), m(6, 'USPS'), m(7, 'USPS')], unlinked = 'It isn’t linked to a shipping carrier method.';
  const d = { order: { Id: id18('1Os', 9), OrderNumber: '00027006', AccountId: id18('001', 9) }, store: { id: id18('0ZE', 9), name: 'Alpine' }, lines: [{ name: 'Tea', sku: 'A', qty: 1, cancelable: 1 }],
    groups: [{ id: id18('0ag', 9), method: 'Ground', methodId: methods[3].id }], deliveryMethods: methods };
  const urls = [];
  hooks.j = async (url) => { urls.push(url); return { skus: [{ sku: 'A', quantity: 1 }], note: null,
    estimates: { [methods[0].id]: plan(29, '0051'), [methods[2].id]: plan(30, '0051'), [methods[4].id]: plan(28, '0064') },
    missing: { [methods[1].id]: unlinked, [methods[3].id]: unlinked, [methods[5].id]: unlinked, [methods[6].id]: 'No location in the setup’s location group can ship these products.' } }; };
  Object.assign(S, { cust: { id: d.order.AccountId, svc: { orders: [] }, err: {} }, order: { id: d.order.Id, data: d, view: 'details' }, panel: null });
  const r = await lookup({ what: 'delivery' });
  assert.match(urls[0], new RegExp(`group=${d.groups[0].id}`), 'the estimate is for the ship-to whose method it names');
  assert.deepEqual(r.methods.map((x) => [x.name, x.mine, !!x.est]), [['Ground', true, true], ['Overnight', false, true], ['2-Day Express', false, true], ['Express', false, false], ['USPS', false, false]]);
  assert.equal(r.methods.find((x) => x.name === 'USPS').why, unlinked, 'the first of two with no estimate');
  assert.deepEqual([r.best, r.from], ['Overnight', ['Store 0064']]);
  assert.match(summary(r), /: Ground \(the order's method\) arrives 2026-10-30 to 2026-10-30 from Store 0051; Overnight arrives .*; no estimate for Express, USPS\. Closest location: Store 0064$/);
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('stock: each location’s count of each item, and which have everything', async () => {
  await open(/waiting/i);
  const r = await lookup({ what: 'stock', items: ['the headlamp'] });
  assert.deepEqual(r.items.map((x) => x.name), ['Headlamp 400']);
  assert.ok(r.rows.length > 1 && r.rows.some((x) => x.all));
  assert.match(summary(r), /^Last stock lookup \(Headlamp 400\): .*has all/);
  assert.match((await lookup({ what: 'stock', items: ['a tent'] })).error, /No item/);
});

test('products: the order’s store, with stock; nothing personal in what goes on to the agent', async () => {
  await open(/fulfilled/i);
  const r = await lookup({ what: 'products', q: 'daypack' });
  assert.ok(r.products.length >= 1);
  assert.ok(r.products.every((x) => x.productId && x.name && 'image' in x));
  assert.match(summary(r), /^Last product lookup "daypack": Ridge 28L daypack/);
  assert.match((await lookup({ what: 'products', q: 'x' })).error, /What product/);
  assert.match((await lookup({ what: 'weather' })).error, /isn’t something/);
});

test('an approval card shows only the panel Agentforce filled, and its Submit sends nothing until the preview matches and is ticked', async () => {
  const { d } = await open(/waiting/i), sent = [];
  const j0 = hooks.j; hooks.j = (url, opts) => { if (/\/api\/cs\/action/.test(url)) sent.push(JSON.parse(opts.body)); return j0(url, opts); };
  const line = d.lines.find((l) => l.cancelable > 0);
  S.panel = { kind: 'cancel', target: null, orderId: d.order.Id, fillId: 'step1', f: { reason: 'Other', qty: { [line.id]: '1' }, shipping: false }, preview: null, confirm: false, busy: false };
  assert.equal(approval('step2'), null, 'another step’s card');
  const a = approval('step1');
  assert.deepEqual([a.fresh, a.need, a.label], [false, null, 'Cancel items']);
  a.submit();
  S.panel.confirm = true; approval('step1').submit();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(sent, [], 'no preview yet, so nothing is submitted, ticked or not');
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('an approval card shows where the money goes, as the panel does', () => {
  const d = { payments: [{ Id: 'DOP1', Method: 'Visa - 4242', AuthorizationAmount: 50, CapturedAmount: 50, RefundedAmount: 0, AvailableToRefundAmount: 50 }] };
  const p = { kind: 'cancel', preview: { raw: { preview: { grandTotal: 12, excess: 12, refundable: 0, required: 0, tax: 0 } } } };
  const rows = moneyRowsFor(p, d, p.preview.raw, null, {}), labels = rows.map(([k]) => String(k));
  assert.ok(labels.some((k) => /\$12\.00 back to Visa - 4242/.test(k)), labels.join(' | '));
  assert.ok(rows.every(([k, v]) => typeof k === 'string' && typeof v === 'string'), 'plain text, as the card shows it');
  assert.deepEqual(moneyRowsFor({ kind: 'focreate', preview: { raw: { preview: {} } } }, d, { preview: {} }, null, {}), [], 'an action that moves no money adds nothing');
});

// ---------- pickup: stores near the customer ----------
const pickupUrls = async (fn) => { const urls = [], j0 = hooks.j; hooks.j = (url, opts) => { urls.push(url); return j0(url, opts); }; try { return { r: await fn(), urls }; } finally { hooks.j = j0; } };

test('a lookup only accepts the open order or a known order for its customer', async () => {
  const { d } = await open(/waiting/i);
  const { r, urls } = await pickupUrls(() => lookup({ what: 'pickup', order: 'DOS000000999999' }));
  assert.ok(r.error);
  assert.deepEqual(urls, []);
  const other = await pickupUrls(() => lookup({ what: 'pickup', order: d.order.Id, customer: 'DACC00000099999' }));
  assert.ok(other.r.error);
  assert.deepEqual(other.urls, []);
});

test('pickup asks the server by Id and sends no address', async () => {
  const { d } = await open(/waiting/i);
  const { r, urls } = await pickupUrls(() => lookup({ what: 'pickup' }));
  const asked = urls.filter((u) => u.startsWith('/api/cs/pickup?'));
  assert.equal(asked.length, 1);
  const q = new URLSearchParams(asked[0].split('?')[1]);
  assert.equal(q.get('account'), d.order.AccountId);
  assert.equal(q.get('order'), d.order.Id);
  assert.ok(q.get('skus'));
  for (const k of ['postal', 'country', 'city', 'state', 'street']) assert.equal(q.get(k), null, k);
  assert.equal(r.what, 'pickup');
  assert.ok(r.stores.length >= 2);
  assert.ok(r.best, 'one sample store has everything');
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('an address from Agentforce is ignored, one typed in the card is sent', async () => {
  await open(/waiting/i);
  const fromAgent = await pickupUrls(() => lookup({ what: 'pickup', postal: '10001', country: 'US' }));
  assert.equal(new URLSearchParams(fromAgent.urls.find((u) => u.startsWith('/api/cs/pickup?')).split('?')[1]).get('postal'), null);
  const typed = await pickupUrls(() => lookup({ what: 'pickup' }, { postal: '10001', country: 'US' }));
  const q = new URLSearchParams(typed.urls.find((u) => u.startsWith('/api/cs/pickup?')).split('?')[1]);
  assert.deepEqual([q.get('postal'), q.get('country')], ['10001', 'US']);
  assert.deepEqual(typed.r.typed, { postal: '10001', country: 'US' });
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('pickup skips items without a SKU', async () => {
  const { d } = await open(/waiting/i);
  const line = d.lines.find((l) => l.cancelable > 0);
  S.order.data = { ...d, lines: [{ ...line, sku: null, name: 'Gift wrap' }, ...d.lines.filter((l) => l !== line)] };
  const { r, urls } = await pickupUrls(() => lookup({ what: 'pickup', items: ['Gift wrap', d.lines.find((l) => l !== line && l.sku).name] }));
  assert.ok(r.notes.some((n) => /Gift wrap/.test(n)), r.notes.join(' | '));
  assert.ok(!/Gift/.test(urls.find((u) => u.startsWith('/api/cs/pickup?'))));
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('the pickup summary carries stores, never the address', async () => {
  const { d } = await open(/waiting/i);
  const r = await lookup({ what: 'pickup' }, { postal: '10001', country: 'US' }), text = summary(r);
  for (const s of r.stores) assert.ok(text.includes(s.name), s.name);
  assert.match(text, /^Last pickup lookup near a postal code the agent typed: .* mi, /);
  assert.match(text, /Has it all: /);
  const g = d.groups[0], rest = r.stores.reduce((x, st) => x.split(st.name).join(''), text); // store names may name a city
  for (const v of [g.city, g.state, g.postalCode, g.street, '10001'].filter(Boolean)) assert.ok(!rest.includes(v), v);
  assert.match(summary(await lookup({ what: 'pickup' })), /^Last pickup lookup near the order's ship-to: /);
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('the pickup step’s button says what it does', () => {
  assert.equal(parseDirectives('x [[som:look {"what":"pickup"}]]').items[0].label, 'Find pickup nearby');
});

// ---------- suggest: what they bought, and what's like it ----------
test('suggestions come from the customer and their store, with stock', async () => {
  const { d } = await open(/waiting/i);
  const { r, urls } = await pickupUrls(() => lookup({ what: 'suggest' }));
  const asked = urls.filter((u) => u.startsWith('/api/cs/similar/'));
  assert.deepEqual(asked, [`/api/cs/similar/${d.order.AccountId}?store=${d.store.id}`]);
  assert.ok(r.bought.length >= 1, 'the sample customer bought something');
  assert.ok(r.suggestions.length >= 1 && r.suggestions.length <= 6);
  assert.ok(r.suggestions.every((x) => x.because && 'stock' in x));
  const stock = urls.filter((u) => u.startsWith('/api/cs/availability?'));
  assert.equal(stock.length, 1);
  assert.deepEqual(new URLSearchParams(stock[0].split('?')[1]).get('skus').split(',').sort(), r.suggestions.map((x) => x.sku).sort());
  const boughtIds = new Set(r.bought.map((x) => x.productId));
  assert.ok(r.suggestions.every((x) => !boughtIds.has(x.productId)), 'nothing they bought');
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('the suggestions summary names products, not people', async () => {
  const { demo, d } = await open(/waiting/i);
  const r = await lookup({ what: 'suggest' }), text = summary(r);
  assert.match(text, /^Last suggestions for the customer: bought .+; similar in .+: .+ SKU .+, like .+/);
  const c = demo.customers().find((x) => x.accountId === d.order.AccountId) || {};
  for (const v of [c.name, c.email, c.city, c.street, c.zip].filter(Boolean)) assert.ok(!text.includes(v), v);
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('the suggestions step’s button says what it does', () => {
  assert.equal(parseDirectives('x [[som:look {"what":"suggest"}]]').items[0].label, 'Suggest similar');
});

// ---------- after review: what Agentforce actually gets ----------
test('a lookup’s whole summary reaches Agentforce, not its first 160 characters', async () => {
  await open(/waiting/i);
  for (const spec of [{ what: 'pickup' }, { what: 'suggest' }]) {
    const r = await lookup(spec);
    S.agentLook = lastLook(S.cust.id, r);
    const sent = contextFacts(context()).join(' ');
    const names = spec.what === 'pickup' ? r.stores.map((x) => x.name) : r.suggestions.map((x) => x.name);
    for (const n of names) assert.ok(sent.includes(n), `${spec.what}: ${n}`);
    if (spec.what === 'pickup') assert.match(sent, /Has it all: /);
  }
  Object.assign(S, { cust: null, order: null, panel: null, agentLook: null });
});

test('a lookup that fails or hands off leaves no earlier answer for Agentforce to repeat', () => {
  assert.equal(lastLook('001', { error: 'nope' }), null);
  assert.equal(lastLook('001', { what: 'pickup', handOff: true }), null);
  assert.deepEqual(lastLook('001', { what: 'stock', items: [{ name: 'A' }], rows: [] }), { customer: '001', text: 'Last stock lookup (A): ' });
});

test('routing: why a fulfillment order went where it did, by Id through a read route, and its summary for Agentforce', async () => {
  const { demo, d } = await open(/waiting/i), fo = d.fulfillment[0], urls = [], j0 = hooks.j;
  hooks.j = (url, opts) => { urls.push(url); return j0(url, opts); };
  const r = await lookup({ what: 'routing' });
  hooks.j = j0;
  assert.deepEqual(urls, [`/api/cs/routing/${fo.id}`], 'the only fulfillment order, by Id');
  assert.equal(r.fo, fo.number);
  assert.equal(r.location, fo.location);
  assert.ok(r.found && r.rules.length && r.lines.every((x) => x.sku && x.filled === x.requested));
  assert.match(summary(r), new RegExp(`^Last routing lookup for fulfillment order ${fo.number}: ${fo.location} won \\(The highest scoring single location\\); score 178\\.1; filled \\d+ of \\d+; rules: Fulfillment Cost 96, `));
  assert.equal((await lookup({ what: 'routing', target: fo.number })).fo, fo.number, 'by its number too');
  assert.match((await lookup({ what: 'routing', target: 'FO-1' })).error, /FO-1/);
  // An order with no fulfillment order yet has nothing routed; a missing explanation says so, with why.
  assert.match((await lookup({ what: 'routing', order: (await demo.route(`/api/service/customer/${S.cust.id}`)).orders.find((o) => /approved/i.test(o.Status))?.Id })).error || 'no approved order', /no fulfillment order|no approved order/);
  const none = { what: 'routing', fo: 'FO-9', location: 'Reno DC', found: false, rules: [], lines: [], note: 'It was assigned by hand, or routed before the org explained routing.' };
  assert.equal(summary(none), 'Last routing lookup for fulfillment order FO-9 (at Reno DC): no routing explanation. It was assigned by hand, or routed before the org explained routing.');
  Object.assign(S, { cust: null, order: null, panel: null });
});

// In-org the routing explanation goes through the agent's API access (the relay's named credential), as pickup does.
test('routing in-org before the agent allows API access: the card hands off, asks nothing, and tells Agentforce nothing', async () => {
  const { d } = await open(/waiting/i), fo = d.fulfillment[0], urls = [], j0 = hooks.j, was = { inOrg: hooks.inOrg, apiAccess: hooks.apiAccess };
  hooks.j = (url, opts) => { urls.push(url); return j0(url, opts); };
  Object.assign(hooks, { inOrg: true, apiAccess: false });
  const r = await lookup({ what: 'routing' });
  assert.deepEqual(r, { what: 'routing', handOff: true, fo: fo.number });
  assert.deepEqual(urls, [], 'nothing is read until the agent allows access');
  // Allowed, then revoked (or the token couldn't be refreshed): the read's authorize error hands off too.
  hooks.apiAccess = true;
  hooks.j = (url, opts) => { urls.push(url); return url.startsWith('/api/cs/routing/') ? Promise.reject(Object.assign(new Error('Allow OM Service Console to work as you first'), { authorize: true })) : j0(url, opts); };
  assert.deepEqual(await lookup({ what: 'routing' }), { what: 'routing', handOff: true, fo: fo.number });
  assert.deepEqual(urls, [`/api/cs/routing/${fo.id}`]);
  // Any other failure is still the lookup's own.
  hooks.j = (url, opts) => (url.startsWith('/api/cs/routing/') ? Promise.reject(new Error('Bad Id')) : j0(url, opts));
  await assert.rejects(lookup({ what: 'routing' }), /Bad Id/);
  assert.equal(summary(r), null);
  assert.equal(lastLook('001', r), null);
  assert.equal(followUp({ kind: 'look', result: r }), null);
  hooks.j = j0;
  Object.assign(hooks, was);
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('a lookup that found something goes back to Agentforce once; one that failed or handed off doesn’t', async () => {
  await open(/waiting/i);
  const r = await lookup({ what: 'stock' });
  assert.equal(followUp({ kind: 'look', result: r }), FOLLOW_UP);
  assert.equal(followUp({ kind: 'look', result: { error: 'nope' } }), null);
  assert.equal(followUp({ kind: 'look', result: { what: 'pickup', handOff: true } }), null);
  assert.equal(followUp({ kind: 'go', spec: { to: 'orders' } }), null);
  assert.equal(followUp({ kind: 'fill', spec: { action: 'cancel' } }), null);
  // The sample agent answers it from the Last lookup lines the context carries, and writes no step.
  S.agentLook = lastLook(S.cust.id, r);
  const reply = demoReply(FOLLOW_UP, context());
  assert.match(reply.text, /^Here's what that tells us: .*has all/);
  assert.doesNotMatch(reply.text, /\[\[som:/);
  Object.assign(S, { cust: null, order: null, panel: null, agentLook: null });
});

test('the routing step’s button says what it does', () => {
  assert.deepEqual(parseDirectives('[[som:look {"what":"routing","target":"FO-1"}]]').items.map((x) => x.label), ['Why it went there']);
});

test('itemsOf: no list means every SKU line (just the cancelable ones when open); a list resolves by name or SKU, else notes why', async () => {
  const { itemsOf } = await import("../../../public/service-center/agent-look.js");
  const d = { lines: [{ name: 'Headlamp 400', sku: 'HL-400', qty: 2, cancelable: 0 }, { name: 'Daypack', sku: 'DP-1', qty: 1, cancelable: 1 }, { name: 'Gift', qty: 1 }] };
  assert.deepEqual(itemsOf(d, {}, []), [{ name: 'Headlamp 400', sku: 'HL-400', quantity: 2 }, { name: 'Daypack', sku: 'DP-1', quantity: 1 }]);
  assert.deepEqual(itemsOf(d, {}, [], { open: true }), [{ name: 'Daypack', sku: 'DP-1', quantity: 1 }]);
  const notes = [];
  const got = itemsOf(d, { items: ['Headlamp 400', { sku: 'NEW-9', quantity: 3 }, 'zzz'] }, notes);
  assert.deepEqual(got, [{ name: 'Headlamp 400', sku: 'HL-400', quantity: 1 }, { name: 'NEW-9', sku: 'NEW-9', quantity: 3 }]);
  assert.equal(notes.length, 1);
});
