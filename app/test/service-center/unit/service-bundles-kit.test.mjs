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
// The service page's bundle helper (service/bundle-kit.js): an order's lines as units (a bundle is one), what a panel's picks
// send for them, what's said about what goes with a bundle, and a discount spread over a bundle's priced lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { unitsOf, unitMax, picksOf, overUnits, goesWith, spreadPicks } from "../../../public/service-center/bundle-kit.js";

const AVERY = 'DACC00000000001', SAM = 'DACC00000000003';
async function kitOrder(acc, status) {
  const demo = createDemo({ latency: false }), read = (id) => demo.route(`/api/cs/order/${id}`);
  const all = await Promise.all((await demo.route(`/api/service/customer/${acc}`)).orders.map((o) => read(o.Id)));
  return all.find((d) => d.bundles.length && d.order.Status === status);
}
const by = (d, name) => d.lines.find((l) => l.name === name).id;

test('an order’s lines as units: a bundle is one, its parts aren’t on their own', async () => {
  const d = await kitOrder(AVERY, 'Approved'), K = by(d, 'Summit camp kit');
  const us = unitsOf(d);
  assert.deepEqual(us.map((u) => (u.kind === 'bundle' ? ['bundle', u.main.id, u.parts.length] : ['line', u.line.name])), [['bundle', K, 5], ['line', 'Merino tee']]);
  assert.deepEqual([unitMax(d, us[0], 'cancelable'), unitMax(d, us[1], 'cancelable')], [2, 1]);
});

test('picks send a bundle’s lines', async () => {
  const d = await kitOrder(AVERY, 'Approved'), K = by(d, 'Summit camp kit'), tee = by(d, 'Merino tee');
  assert.deepEqual(picksOf(d, { [K]: '1', [tee]: '0' }, 'cancelable').map((x) => [d.lines.find((l) => l.id === x.id).name, x.quantity]),
    [['Summit camp kit', 1], ['Trailhead 2 tent', 1], ['Ember stove', 1], ['Fuel canister', 2], ['Camp chair', 1]]);
  assert.deepEqual(picksOf(d, { [tee]: 1 }, 'cancelable'), [{ id: tee, quantity: 1 }]);
  assert.equal(picksOf(d, { [by(d, 'Trailhead 2 tent')]: 1 }, 'cancelable').length, 0, 'a part on its own is never picked');
});

test('what’s too many, and why a bundle can’t go', async () => {
  const d = await kitOrder(AVERY, 'Approved'), K = by(d, 'Summit camp kit');
  assert.equal(overUnits(d, { [K]: 3 }, 'cancelable', 'bundleKit.atMost.cancelled'), 'At most 2 of Summit camp kit can be cancelled.');
  assert.equal(overUnits(d, { [K]: 2 }, 'cancelable', 'bundleKit.atMost.cancelled'), null);
  const m = await kitOrder(SAM, 'Waiting to Fulfill'), M = by(m, 'Trek day kit');
  assert.equal(overUnits(m, { [M]: 1 }, 'cancelable', 'bundleKit.atMost.cancelled'), 'Its Insulated bottle 1L has shipped and its Ridge 28L daypack hasn’t.');
});

test('what goes with a bundle, and what stays until the last of it', async () => {
  const d = await kitOrder(AVERY, 'Approved'), kit = d.bundles[0];
  assert.equal(goesWith(d, kit, 1, 'cancelable', 'Cancels with it'), 'Cancels with it: 1 Trailhead 2 tent, 1 Ember stove, 2 Fuel canister, 1 Camp chair. The Trail guide stays until the last Summit camp kit goes.');
  assert.equal(goesWith(d, kit, 2, 'cancelable', 'Cancels with it'), 'Cancels with it: 2 Trailhead 2 tent, 2 Ember stove, 4 Fuel canister, 1 Trail guide, 2 Camp chair.');
});

test('a discount on a bundle goes on its priced lines', async () => {
  const d = await kitOrder(AVERY, 'Approved'), K = by(d, 'Summit camp kit'), C = by(d, 'Camp chair'), tee = by(d, 'Merino tee');
  assert.deepEqual(spreadPicks(d, { [K]: '10', [tee]: '5' }, 'amount'), [{ id: K, value: 8.77 }, { id: C, value: 1.23 }, { id: tee, value: 5 }]);
  assert.deepEqual(spreadPicks(d, { [K]: 10 }, 'percent'), [{ id: K, value: 10 }, { id: C, value: 10 }]);
});

// ---------- the Items card ----------
test('the items card nests parts and totals the kit', async () => {
  const { itemRows, lineMoney } = await import("../../../public/service-center/order-view.js");
  const d = await kitOrder(AVERY, 'Approved'), rows = itemRows(d), named = (n) => d.lines.find((l) => l.name === n);
  assert.deepEqual(rows.map((r) => r.kind), ['line', 'part', 'part', 'part', 'part', 'part', 'kit', 'line']);
  assert.equal(rows[0].bundle.id, named('Summit camp kit').id);
  assert.deepEqual(rows.filter((r) => r.kind === 'part' && r.included).map((r) => [r.line.name, r.money]), [['Trailhead 2 tent', null], ['Ember stove', null], ['Fuel canister', null], ['Trail guide', null]]);
  assert.deepEqual(rows.find((r) => r.line?.name === 'Camp chair').money, lineMoney(named('Camp chair')));
  const withTax = (l) => (l.adjusted ?? l.lineAmount) + l.taxLines.reduce((s, t) => s + t.amount, 0);
  assert.equal(rows.find((r) => r.kind === 'kit').total, Math.round((withTax(named('Summit camp kit')) + withTax(named('Camp chair'))) * 100) / 100);
  assert.equal(rows.at(-1).line.name, 'Merino tee');
  assert.equal(rows.at(-1).bundle, undefined);
});
