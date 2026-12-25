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
// Agentforce and bundles: the som context names a bundle once, with its parts, and a step that names a part fills its whole
// bundle, with a note; "all" takes each bundle's whole count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { S } from "../../../public/service-center/ui.js";
import { context } from "../../../public/service-center/agent.js";
import { applyFill } from "../../../public/service-center/agent-fill.js";

const AVERY = 'DACC00000000001';
async function kitOrder() {
  const demo = createDemo({ latency: false }), svc = await demo.route(`/api/service/customer/${AVERY}`);
  const all = await Promise.all(svc.orders.map((o) => demo.route(`/api/cs/order/${o.Id}`)));
  return { svc, d: all.find((x) => x.bundles.length && x.order.Status === 'Approved') };
}
const id = (d, name) => d.lines.find((l) => l.name === name).id;

test('Agentforce sees a bundle as one item, its parts named with it', async () => {
  const { svc, d } = await kitOrder();
  Object.assign(S, { cust: { id: AVERY, svc, err: {} }, order: { id: d.order.Id, data: d, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  const items = context().facts.filter((x) => x.startsWith('Item '));
  Object.assign(S, { cust: null, order: null });
  assert.deepEqual(items.map((x) => x.match(/^Item "([^"]+)"/)[1]), ['Summit camp kit', 'Merino tee']);
  assert.match(items[0], /a bundle with 1 Trailhead 2 tent, 1 Ember stove, 2 Fuel canister, 1 Trail guide \(once an order\), 1 Camp chair, each bundle/);
  assert.match(items[0], /can cancel 2, return 0/);
});

test('a step that names a part fills its whole bundle, with a note', async () => {
  const { d } = await kitOrder(), f = { reason: '', qty: {}, shipping: false };
  const notes = applyFill('cancel', f, { lines: [{ item: 'stove', quantity: 1 }] }, d);
  assert.deepEqual(f.qty, { [id(d, 'Summit camp kit')]: '1' });
  assert.deepEqual(notes, ['Ember stove is part of Summit camp kit: the whole Summit camp kit is included.']);
});

test('“all” takes each bundle’s whole count, never a part', async () => {
  const { d } = await kitOrder(), f = { reason: '', qty: {}, shipping: false };
  applyFill('cancel', f, { all: true }, d);
  assert.deepEqual(f.qty, { [id(d, 'Summit camp kit')]: '2', [id(d, 'Merino tee')]: '1' });
  const e = { reason: '', pricing: 'inline', qty: {}, price: {}, add: [], x: {} };
  applyFill('edit', e, { lines: [{ item: 'fuel canister', quantity: 1 }] }, d);
  assert.deepEqual(e.qty, { [id(d, 'Summit camp kit')]: '1' });
});

// A fulfillment order's bundle (its `bundles`) is one item too, by the line of its main: the panels key it that way.
async function orderOf(cust, pick) {
  const demo = createDemo({ latency: false }), svc = await demo.route(`/api/service/customer/${cust}`);
  return (await Promise.all(svc.orders.map((o) => demo.route(`/api/cs/order/${o.Id}`)))).find(pick);
}
test('a fulfillment order’s bundle is one item: a part named fills the whole bundle', async () => {
  const sam = await orderOf('DACC00000000003', (x) => x.bundles.length), fo = sam.fulfillment.find((x) => x.open), main = fo.lines.find((x) => x.name === 'Trek day kit').id;
  const f = { reason: '', qty: {}, shipping: false };
  const notes = applyFill('focancel', f, { lines: [{ item: 'bottle', quantity: 1 }] }, sam, fo);
  assert.deepEqual(f.qty, { [main]: '1' });
  assert.deepEqual(notes, ['Insulated bottle 1L is part of Trek day kit: the whole Trek day kit is included.']);
  const g = { reason: '', qty: {}, shipping: false };
  applyFill('focancel', g, { all: true }, sam, fo);
  assert.deepEqual(g.qty, { [main]: '1' });
  const done = await orderOf(AVERY, (x) => x.bundles.length && x.order.Status === 'Fulfilled'), closed = done.fulfillment.find((x) => x.closed);
  const r = { qty: {}, ship: {} };
  applyFill('reship', r, { lines: [{ item: 'fuel canister', quantity: 'all' }] }, done, closed);
  assert.deepEqual(r.qty, { [closed.lines.find((x) => x.name === 'Summit camp kit').id]: '1' });
});

test('Fulfil takes a bundle whole', async () => {
  const { d } = await kitOrder(), f = { qty: {}, locationId: '' };
  applyFill('focreate', f, { lines: [{ item: 'tent', quantity: 'all' }] }, d);
  assert.deepEqual(f.qty, { [id(d, 'Summit camp kit')]: '2' });
});

test('the sample Agentforce names a bundle, never one of its parts', async () => {
  const { demoReply } = await import("../../../public/service-center/agent-demo.js");
  const { svc, d } = await kitOrder();
  Object.assign(S, { cust: { id: AVERY, svc, err: {} }, order: { id: d.order.Id, data: d, view: 'details' }, panel: null, rec: null, oobo: null, tab: null });
  const brief = demoReply('Give me a brief on this order', {}).text, r = demoReply('cancel the stove', {}).text;
  Object.assign(S, { cust: null, order: null });
  assert.match(brief, /, 2 items\./);
  assert.match(r, /for Summit camp kit on order/);
  assert.deepEqual(JSON.parse(r.match(/\[\[som:fill (.*)\]\]/)[1]).lines, [{ item: 'Summit camp kit', quantity: 'all' }]);
});
