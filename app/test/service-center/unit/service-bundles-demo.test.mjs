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
// The sample org's bundles (service/demo.js, ?demo=1): bundle orders in each state, the gate's check on its actions, bundle
// products in the stores (refused in the B2C Commerce one), and a bundle in a cart bringing its parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { expandBundle } from "../../../public/shared/data/om-bundles.js";

const AVERY = 'DACC00000000001', SAM = 'DACC00000000003', CASEY = 'DACC00000000006';
const LIGHTNING = 'D0ZE00000000001', B2CE = 'D0ZE00000000003';
async function setup() {
  const demo = createDemo({ latency: false });
  const act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const read = (id) => demo.route(`/api/cs/order/${id}`);
  // The customer's orders with a bundle, read in full, by status.
  const kits = async (acc) => (await Promise.all((await demo.route(`/api/service/customer/${acc}`)).orders.map((o) => read(o.Id)))).filter((d) => d.bundles.length);
  return { demo, act, read, kits };
}
const kitOf = (d) => d.bundles.find((b) => b.name === 'Summit camp kit');

test('sample bundles read as bundles', async () => {
  const { kits } = await setup();
  const avery = await kits(AVERY), open = avery.find((d) => d.order.Status === 'Approved'), done = avery.find((d) => d.order.Status === 'Fulfilled');
  assert.deepEqual([kitOf(open).lines.length, kitOf(open).cancelable, kitOf(open).returnable], [6, 2, 0]);
  assert.deepEqual(kitOf(open).priced.length, 2, 'the kit and its chair');
  assert.equal(kitOf(done).returnable, 1);
  const [mixed] = await kits(SAM);
  assert.equal(mixed.bundles[0].cancelable, 0);
  assert.equal(mixed.bundles[0].why.cancelable, 'Its Insulated bottle 1L has shipped and its Ridge 28L daypack hasn’t.');
  assert.equal(mixed.can.cancel, false);
  const [casey] = await kits(CASEY);
  assert.deepEqual([casey.store.type, casey.addBundle, casey.can.reprice], ['B2CE', false, false]);
  assert.equal(open.addBundle, true);
  assert.ok(open.lines.filter((l) => l.bundleId).every((l) => l.bundleId === kitOf(open).id));
});

test('the demo refuses a split bundle as the gate does', async () => {
  const { kits, act } = await setup();
  const d = (await kits(AVERY)).find((x) => x.order.Status === 'Approved'), tent = d.lines.find((l) => l.name === 'Trailhead 2 tent');
  await assert.rejects(act({ op: 'cancel.preview', orderSummaryId: d.order.Id, reason: 'Other', lines: [{ id: tent.id, quantity: 1 }] }), /a bundle goes together/);
});

test('a whole-bundle cancel submits and the order reads one kit fewer', async () => {
  const { kits, act, read } = await setup();
  const d = (await kits(AVERY)).find((x) => x.order.Status === 'Approved'), kit = kitOf(d), byId = new Map(d.lines.map((l) => [l.id, l]));
  const lines = expandBundle(kit, byId, 1, 'cancelable');
  await act({ op: 'cancel.submit', orderSummaryId: d.order.Id, reason: 'Other', lines, confirm: true });
  const after = await read(d.order.Id);
  assert.equal(kitOf(after).cancelable, 1);
  assert.equal(after.lines.find((l) => l.name === 'Trail guide').cancelable, 1, 'the guide stays until the last kit');
});

test('the B2C Commerce store marks a bundle unsupported', async () => {
  const { demo } = await setup();
  const there = (await demo.route(`/api/cs/products?q=kit&store=${B2CE}&account=${CASEY}`)).list.find((x) => x.name === 'Trek day kit');
  assert.deepEqual([there.bundle, there.why], ['unsupported', 'Bundles can’t be ordered in a B2C Commerce store']);
  const here = (await demo.route(`/api/cs/products?q=kit&store=${LIGHTNING}&account=${AVERY}`)).list.find((x) => x.name === 'Summit camp kit');
  assert.deepEqual([here.kind, here.bundle, here.parts.length], ['Bundle', 'ok', 5]);
  const parts = await demo.route(`/api/cs/bundle/${here.productId}`);
  assert.deepEqual(parts.parts.map((x) => [x.name, x.quantity, x.scale, x.included]), [['Trailhead 2 tent', 1, 'Proportional', true], ['Ember stove', 1, 'Proportional', true],
    ['Fuel canister', 2, 'Proportional', true], ['Trail guide', 1, 'Constant', true], ['Camp chair', 1, 'Proportional', false]]);
});

test('a bundle in the cart brings its parts at $0', async () => {
  const { demo, act } = await setup();
  const kit = (await demo.route(`/api/cs/products?q=kit&store=${LIGHTNING}&account=${AVERY}`)).list.find((x) => x.name === 'Summit camp kit');
  const { cartId } = await act({ op: 'cart.build', storeId: LIGHTNING, accountId: AVERY, lines: [{ productId: kit.productId, quantity: 1 }] });
  const c = await demo.route(`/api/cs/cart/${cartId}`), parts = c.items.filter((i) => i.ParentCartItemId);
  assert.deepEqual(parts.map((i) => [i.Name, i.Quantity, i.TotalPrice]), [['Trailhead 2 tent', 1, 0], ['Ember stove', 1, 0], ['Fuel canister', 2, 0], ['Trail guide', 1, 0], ['Camp chair', 1, 35]]);
  assert.ok(parts.every((i) => i.ParentCartItemId === c.items[0].Id));
});

test('the sample order cards name a bundle once', async () => {
  const { demo } = await setup();
  const o = (await demo.route(`/api/service/customer/${AVERY}`)).orders.find((x) => x.items.some((i) => i.name === 'Summit camp kit') && x.Status === 'Approved');
  assert.deepEqual(o.items.map((i) => i.name), ['Summit camp kit', 'Merino tee']);
});
